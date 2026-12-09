#include "conntrack.hpp"
#include "ctnetlink.hpp"
#include "ebpf_reader.hpp"

#include <arpa/inet.h>
#include <sys/stat.h>

#include <algorithm>
#include <cctype>
#include <charconv>
#include <cstdio>
#include <cstring>

namespace sm {

namespace {

bool starts_with(std::string_view sv, std::string_view pfx) {
    return sv.size() >= pfx.size() && sv.substr(0, pfx.size()) == pfx;
}

bool is_known_doh_ip(std::string_view ip) {
    return ip == "1.1.1.1" || ip == "1.0.0.1" || ip == "8.8.8.8" || ip == "8.8.4.4" ||
           ip == "9.9.9.9" || ip == "149.112.112.112" || ip == "94.140.14.14" || ip == "94.140.15.15" ||
           ip == "208.67.222.222" || ip == "208.67.220.220" || ip == "77.88.8.8" ||
           ip == "2606:4700:4700::1111" || ip == "2606:4700:4700::1001" ||
           ip == "2001:4860:4860::8888" || ip == "2001:4860:4860::8844" ||
           ip == "2620:fe::fe";
}

bool is_doh_domain(std::string_view dom) {
    if (dom.empty()) return false;
    std::string d = to_lower_ascii(dom);
    return d == "dns.google" || d == "cloudflare-dns.com" || d == "one.one.one.one" ||
           d == "dns.quad9.net" || d == "dns.adguard-dns.com" || d == "dns.adguard.com" ||
           d.find("doh.") == 0 || d.find(".doh.") != std::string::npos ||
           d == "mozilla.cloudflare-dns.com" || d == "dns.nextdns.io";
}

std::string lookup_service_name(std::string_view proto, uint16_t port) {
    switch (port) {
        case 22: return "SSH";
        case 53: return "DNS";
        case 80: return "HTTP";
        case 443: return (proto == "udp") ? "HTTP/3 QUIC" : "HTTPS";
        case 853: return "DoT";
        case 123: return "NTP";
        case 500:
        case 4500: return "IPsec";
        case 1194: return "OpenVPN";
        case 51820: return "WireGuard";
        case 9090: return "Clash API";
        case 9095: return "Observatory";
        case 3478:
        case 19302: return "STUN/WebRTC";
        case 5222:
        case 5228: return "Messaging";
        case 3389: return "RDP";
        default: return {};
    }
}

bool is_clash_ui_or_mgmt_port(uint16_t port) {
    return port == 80 || port == 443 || port == 22 || port == 9090 || port == 9095 || port == 8080;
}

bool parse_host_port_str(std::string_view raw, std::string& host_out, uint16_t& port_out) {
    raw = trim_sv(raw);
    if (raw.empty()) return false;
    if (starts_with(raw, "http://")) raw.remove_prefix(7);
    else if (starts_with(raw, "https://")) raw.remove_prefix(8);
    size_t slash = raw.find('/');
    if (slash != std::string_view::npos) raw = raw.substr(0, slash);
    raw = trim_sv(raw);
    if (raw.empty()) return false;

    std::string h;
    std::string p;
    if (raw.front() == '[') {
        size_t rb = raw.find(']');
        if (rb == std::string_view::npos) return false;
        h = std::string(raw.substr(1, rb - 1));
        if (rb + 1 < raw.size() && raw[rb + 1] == ':') {
            p = std::string(raw.substr(rb + 2));
        }
    } else {
        size_t colon = raw.rfind(':');
        if (colon != std::string_view::npos) {
            h = std::string(raw.substr(0, colon));
            p = std::string(raw.substr(colon + 1));
        } else {
            h = std::string(raw);
        }
    }
    if (h == "0.0.0.0" || h == "*" || h == "::" || to_lower_ascii(h) == "localhost") h = "127.0.0.1";
    if (!is_valid_ip(h)) return false;
    uint16_t port = 9090;
    if (!p.empty()) {
        auto pv = parse_u64(p);
        if (!pv || *pv == 0 || *pv > 65535) return false;
        port = static_cast<uint16_t>(*pv);
    }
    host_out = h;
    port_out = port;
    return true;
}

std::string extract_uci_opt_val_ct(std::string_view line, std::string_view& key_out) {
    // Strip '#' comments outside quotes
    bool in_sq = false, in_dq = false;
    for (size_t i = 0; i < line.size(); ++i) {
        char c = line[i];
        if (c == '\\' && in_dq && i + 1 < line.size()) { ++i; continue; }
        if (c == '\'' && !in_dq) in_sq = !in_sq;
        else if (c == '"' && !in_sq) in_dq = !in_dq;
        else if (c == '#' && !in_sq && !in_dq) {
            line = line.substr(0, i);
            break;
        }
    }
    line = trim_sv(line);
    if (!starts_with(line, "option") || line.size() <= 6 || (line[6] != ' ' && line[6] != '\t')) {
        key_out = {};
        return {};
    }
    std::string_view rest = trim_sv(line.substr(6));
    size_t sp = rest.find_first_of(" \t");
    if (sp == std::string_view::npos) {
        key_out = {};
        return {};
    }
    auto unq = [](std::string_view s) {
        s = trim_sv(s);
        if (s.size() >= 2 && ((s.front() == '\'' && s.back() == '\'') || (s.front() == '"' && s.back() == '"'))) {
            return s.substr(1, s.size() - 2);
        }
        return s;
    };
    key_out = unq(rest.substr(0, sp));
    return std::string(unq(rest.substr(sp + 1)));
}

std::string extract_quoted_uci_val(std::string_view line) {
    size_t q1 = line.find('\'');
    char q = '\'';
    if (q1 == std::string_view::npos) {
        q1 = line.find('"');
        q = '"';
    }
    if (q1 != std::string_view::npos) {
        size_t q2 = line.find(q, q1 + 1);
        if (q2 != std::string_view::npos && q2 > q1) {
            return std::string(trim_sv(line.substr(q1 + 1, q2 - q1 - 1)));
        }
    }
    size_t sp = line.rfind(' ');
    if (sp != std::string_view::npos) return std::string(trim_sv(line.substr(sp + 1)));
    return {};
}

// Fast recursive/bounded parser for Clash `/connections` JSON array.
// Avoids allocating DOM trees across hundreds of connections.
std::string_view find_matching_brace(std::string_view sv, size_t open_pos, char open_c, char close_c) {
    int depth = 0;
    bool in_str = false;
    for (size_t i = open_pos; i < sv.size(); ++i) {
        char c = sv[i];
        if (in_str) {
            if (c == '\\' && i + 1 < sv.size()) {
                ++i;
            } else if (c == '"') {
                in_str = false;
            }
            continue;
        }
        if (c == '"') in_str = true;
        else if (c == open_c) ++depth;
        else if (c == close_c) {
            --depth;
            if (depth == 0) return sv.substr(open_pos, i - open_pos + 1);
        }
    }
    return {};
}

enum class IpRole { External, Router, VpnPeer, Lan };

bool is_zero_or_bcast_mac(std::string_view mac) noexcept {
    if (mac.empty()) return true;
    return mac == "00:00:00:00:00:00" || mac == "ff:ff:ff:ff:ff:ff" || mac == "FF:FF:FF:FF:FF:FF";
}

bool is_non_client_special_ipv4_host(uint32_t v) noexcept {
    const uint32_t o1 = (v >> 24) & 0xFFu;
    const uint32_t o2 = (v >> 16) & 0xFFu;
    if (o1 == 0) return true;                             // 0.0.0.0/8 (unspecified)
    if (o1 == 127) return true;                           // 127.0.0.0/8 (loopback)
    if (o1 == 169 && o2 == 254) return true;              // 169.254.0.0/16 (link-local)
    if (o1 == 198 && (o2 == 18 || o2 == 19)) return true; // 198.18.0.0/15 (FakeIP / benchmark)
    if (o1 >= 224) return true;                           // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast (255.255.255.255)
    return false;
}

bool is_non_client_special_ip(std::string_view ip) noexcept {
    if (ip.empty()) return true;
    if (ip.find(':') == std::string_view::npos) {
        if (ip.size() > 15) return true;
        char buf[16];
        std::memcpy(buf, ip.data(), ip.size());
        buf[ip.size()] = '\0';
        struct in_addr a {};
        if (::inet_pton(AF_INET, buf, &a) != 1) return true;
        return is_non_client_special_ipv4_host(ntohl(a.s_addr));
    }
    if (ip.size() > 45) return true;
    char buf[48];
    std::memcpy(buf, ip.data(), ip.size());
    buf[ip.size()] = '\0';
    struct in6_addr a6 {};
    if (::inet_pton(AF_INET6, buf, &a6) != 1) return true;

    bool all_zero_15 = true;
    for (int i = 0; i < 15; ++i) {
        if (a6.s6_addr[i] != 0) {
            all_zero_15 = false;
            break;
        }
    }
    if (all_zero_15 && (a6.s6_addr[15] == 0 || a6.s6_addr[15] == 1)) return true; // :: and ::1
    if (a6.s6_addr[0] == 0xFE && (a6.s6_addr[1] & 0xC0) == 0x80) return true;    // fe80::/10 link-local
    if (a6.s6_addr[0] == 0xFF) return true;                                      // ff00::/8 multicast

    // IPv4-mapped IPv6 ::ffff:a.b.c.d
    bool is_v4mapped = true;
    for (int i = 0; i < 10; ++i) {
        if (a6.s6_addr[i] != 0) {
            is_v4mapped = false;
            break;
        }
    }
    if (is_v4mapped && a6.s6_addr[10] == 0xFF && a6.s6_addr[11] == 0xFF) {
        uint32_t v4 = (static_cast<uint32_t>(a6.s6_addr[12]) << 24) |
                      (static_cast<uint32_t>(a6.s6_addr[13]) << 16) |
                      (static_cast<uint32_t>(a6.s6_addr[14]) << 8) |
                      static_cast<uint32_t>(a6.s6_addr[15]);
        return is_non_client_special_ipv4_host(v4);
    }
    return false;
}

bool is_subnet_broadcast_or_net_ip(std::string_view ip, const FastSnapshot& fast) noexcept {
    if (ip.empty() || ip.size() > 15 || ip.find(':') != std::string_view::npos) return false;
    char buf[16];
    std::memcpy(buf, ip.data(), ip.size());
    buf[ip.size()] = '\0';
    struct in_addr a {};
    if (::inet_pton(AF_INET, buf, &a) != 1) return false;

    const uint32_t addr_h = ntohl(a.s_addr);
    auto check_list = [&](const std::vector<Ipv4Subnet>& subs) -> bool {
        for (const auto& sub : subs) {
            if (sub.mask_be == 0) continue;
            if ((a.s_addr & sub.mask_be) == (sub.net_be & sub.mask_be)) {
                const uint32_t host_mask = ~ntohl(sub.mask_be);
                if (host_mask >= 3) {  // prefix <= /30 has network & directed broadcast addresses
                    const uint32_t host_part = addr_h & host_mask;
                    if (host_part == 0 || host_part == host_mask) return true;
                }
            }
        }
        return false;
    };

    if (check_list(fast.lan_subnets) || check_list(fast.vpn_subnets) || check_list(fast.wan_subnets)) {
        return true;
    }
    if (fast.lan_subnets.empty()) {
        const uint32_t last_octet = addr_h & 0xFFu;
        if (last_octet == 0xFFu || last_octet == 0u) return true;
    }
    return false;
}

IpRole classify_ip_role(
    std::string_view ip,
    const FastSnapshot& fast,
    const std::unordered_map<std::string, ConntrackCollector::HostIdentity>& identities) {
    if (ip.empty()) return IpRole::External;
    std::string ip_str(ip);
    if (fast.local_ips.count(ip_str) > 0) return IpRole::Router;
    if (is_non_client_special_ip(ip) || is_subnet_broadcast_or_net_ip(ip, fast)) {
        return IpRole::External;
    }

    std::string arp_dev;
    bool from_dhcp = false;
    auto it = identities.find(ip_str);
    if (it != identities.end()) {
        arp_dev = it->second.arp_dev;
        from_dhcp = it->second.from_dhcp;
    }

    // WAN neighbors (e.g. ISP gateway on wan_ifaces) must never be classified as LAN clients.
    if (!arp_dev.empty() && fast.wan_ifaces.count(arp_dev) > 0) {
        return IpRole::External;
    }

    // Check VPN subnets and VPN ARP devs FIRST so VPN peers are never misclassified as LAN.
    if (ProcNetCollector::match_subnet_iface(ip, fast.vpn_subnets).has_value() ||
        (!arp_dev.empty() && fast.vpn_ifaces.count(arp_dev) > 0)) {
        return IpRole::VpnPeer;
    }

    bool non_wan_vpn_arp = !arp_dev.empty() &&
                           fast.wan_ifaces.count(arp_dev) == 0 &&
                           fast.vpn_ifaces.count(arp_dev) == 0;
    if (!fast.lan_subnets.empty()) {
        if (ProcNetCollector::match_subnet_iface(ip, fast.lan_subnets).has_value() ||
            from_dhcp || non_wan_vpn_arp) {
            return IpRole::Lan;
        }
    } else {
        bool is_wan_sub = ProcNetCollector::match_subnet_iface(ip, fast.wan_subnets).has_value();
        if (from_dhcp || non_wan_vpn_arp ||
            (!is_wan_sub && is_private_or_local_ip(ip) && !is_fake_ip_cidr(ip, "100.64.0.0/10"))) {
            return IpRole::Lan;
        }
    }
    return IpRole::External;
}

bool can_track_client_for_flow(
    const ConntrackFlow& f,
    IpRole client_role,
    const FastSnapshot& fast,
    const std::unordered_map<std::string, ConntrackCollector::HostIdentity>& identities) {
    if (f.client_ip.empty() || f.is_local_service || f.is_management) return false;
    if (client_role != IpRole::Lan && client_role != IpRole::VpnPeer) return false;
    if (is_non_client_special_ip(f.client_ip) || is_subnet_broadcast_or_net_ip(f.client_ip, fast)) {
        return false;
    }

    auto id_it = identities.find(f.client_ip);
    if (id_it != identities.end()) {
        const auto& hi = id_it->second;
        if (!hi.arp_dev.empty() && fast.wan_ifaces.count(hi.arp_dev) > 0) return false;
        if (hi.from_dhcp || hi.online || !is_zero_or_bcast_mac(hi.mac)) {
            return true;
        }
    }

    // Unseen IP (not in DHCP/ARP): never materialize phantom devices from unreplied probes/scans.
    if (f.unreplied) return false;
    if (!f.assured && f.down_packets == 0) return false;

    const bool in_lan = ProcNetCollector::match_subnet_iface(f.client_ip, fast.lan_subnets).has_value();
    const bool in_vpn = ProcNetCollector::match_subnet_iface(f.client_ip, fast.vpn_subnets).has_value();
    return in_lan || in_vpn;
}

std::string resolve_client_dev(
    std::string_view ip,
    IpRole role,
    const FastSnapshot& fast,
    const std::unordered_map<std::string, ConntrackCollector::HostIdentity>& identities) {
    auto it = identities.find(std::string(ip));
    if (it != identities.end() && !it->second.arp_dev.empty()) {
        return it->second.arp_dev;
    }
    if (role == IpRole::VpnPeer) {
        if (auto m = ProcNetCollector::match_subnet_iface(ip, fast.vpn_subnets)) return *m;
    } else if (role == IpRole::Lan) {
        if (auto m = ProcNetCollector::match_subnet_iface(ip, fast.lan_subnets)) return *m;
    }
    return {};
}

std::string match_iface_set(std::string_view tag, const std::unordered_set<std::string>& ifaces) {
    if (tag.empty() || ifaces.empty()) return {};
    std::string tag_s(tag);
    if (ifaces.count(tag_s) > 0) return tag_s;
    std::string low = to_lower_ascii(tag);
    for (const auto& iface : ifaces) {
        if (to_lower_ascii(iface) == low) return iface;
    }
    return {};
}

void append_u16(std::string& dst, uint16_t v) {
    char buf[8];
    auto [ptr, ec] = std::to_chars(buf, buf + sizeof(buf), v);
    if (ec == std::errc{}) dst.append(buf, ptr);
}

struct ClashTuple4 {
    std::string_view src;
    std::string_view dst;
    uint16_t sport{0};
    uint16_t dport{0};
    bool operator==(const ClashTuple4& o) const noexcept {
        return sport == o.sport && dport == o.dport && src == o.src && dst == o.dst;
    }
};

struct ClashTuple4Hash {
    size_t operator()(const ClashTuple4& k) const noexcept {
        size_t h = std::hash<std::string_view>{}(k.src);
        h ^= std::hash<std::string_view>{}(k.dst) + 0x9e3779b97f4a7c15ULL + (h << 6) + (h >> 2);
        h ^= (static_cast<size_t>(k.sport) << 16) | k.dport;
        return h;
    }
};

struct ClashTuple3 {
    std::string_view src;
    std::string_view dst;
    uint16_t dport{0};
    bool operator==(const ClashTuple3& o) const noexcept {
        return dport == o.dport && src == o.src && dst == o.dst;
    }
};

struct ClashTuple3Hash {
    size_t operator()(const ClashTuple3& k) const noexcept {
        size_t h = std::hash<std::string_view>{}(k.src);
        h ^= std::hash<std::string_view>{}(k.dst) + 0x9e3779b97f4a7c15ULL + (h << 6) + (h >> 2);
        h ^= k.dport;
        return h;
    }
};

}  // namespace

ConntrackCollector::FileStatSig ConntrackCollector::stat_file_sig(const char* path) {
    FileStatSig sig;
    struct stat st{};
    if (::stat(path, &st) == 0) {
        sig.exists = true;
        sig.mtime_sec = static_cast<int64_t>(st.st_mtim.tv_sec);
        sig.mtime_nsec = static_cast<int64_t>(st.st_mtim.tv_nsec);
        sig.size = static_cast<int64_t>(st.st_size);
    }
    return sig;
}

ConntrackCollector::ConntrackCollector() = default;

void ConntrackCollector::configure_clash(std::string url_or_hostport, std::string secret, bool monitoring_enabled) {
    std::lock_guard<std::mutex> lk(mu_);
    const bool reconfigured = cfg_clash_url_ != url_or_hostport || cfg_clash_secret_ != secret ||
                              cfg_clash_monitor_enabled_ != monitoring_enabled;
    cfg_clash_url_ = std::move(url_or_hostport);
    cfg_clash_secret_ = std::move(secret);
    cfg_clash_monitor_enabled_ = monitoring_enabled;
    hint_clash_host_.clear();
    hint_clash_port_ = 0;
    hint_clash_secret_.clear();
    last_clash_discover_ms_ = 0;
    clash_fail_until_ms_ = 0;
    if (reconfigured || !monitoring_enabled) {
        last_clash_ok_ms_ = 0;
        prev_clash_ts_ms_ = 0;
        prev_clash_up_total_ = 0;
        prev_clash_down_total_ = 0;
    }
    if (!monitoring_enabled) {
        clash_host_.clear();
        clash_port_ = 0;
        clash_secret_.clear();
    }
}

void ConntrackCollector::set_discovered_hint(const std::string& url, const std::string& secret) {
    std::string h;
    uint16_t p = 0;
    if (!parse_host_port_str(url, h, p) || h.empty() || p == 0) return;

    std::string clean_sec(trim_sv(secret));
    if (has_crlf_or_nul(clean_sec)) clean_sec.clear();

    std::lock_guard<std::mutex> lk(mu_);
    if (!cfg_clash_monitor_enabled_ || !cfg_clash_url_.empty()) return;

    const bool changed = (hint_clash_host_ != h) || (hint_clash_port_ != p) ||
                         (!clean_sec.empty() && hint_clash_secret_ != clean_sec);
    hint_clash_host_ = std::move(h);
    hint_clash_port_ = p;
    if (!clean_sec.empty()) hint_clash_secret_ = std::move(clean_sec);
    if (changed) {
        last_clash_discover_ms_ = 0;
        clash_fail_until_ms_ = 0;
    }
}

void ConntrackCollector::set_ctnetlink(CtNetlinkMonitor* mon) {
    std::lock_guard<std::mutex> lk(mu_);
    ctnetlink_ = mon;
}

void ConntrackCollector::set_ebpf_reader(EbpfReader* ebpf) {
    std::lock_guard<std::mutex> lk(mu_);
    ebpf_ = ebpf;
}

bool ConntrackCollector::parse_nf_conntrack_line(std::string_view line, ConntrackFlow& out) {
    line = trim_sv(line);
    if (line.empty()) return false;

    // Header tokens: l3 l3num proto protonum timeout [STATE] ...
    size_t p = 0;
    auto next_tok = [&]() -> std::string_view {
        while (p < line.size() && (line[p] == ' ' || line[p] == '\t')) ++p;
        if (p >= line.size()) return {};
        size_t q = p;
        while (q < line.size() && line[q] != ' ' && line[q] != '\t') ++q;
        std::string_view t = line.substr(p, q - p);
        p = q;
        return t;
    };

    std::string_view l3 = next_tok();
    std::string_view l3num = next_tok();
    std::string_view proto = next_tok();
    std::string_view protonum = next_tok();
    std::string_view timeout_sv = next_tok();
    (void)l3num;
    (void)protonum;
    if (l3.empty() || proto.empty() || timeout_sv.empty()) return false;

    out = ConntrackFlow{};
    out.l3 = std::string(l3);
    out.proto = std::string(proto);
    if (auto tv = parse_u64(timeout_sv)) out.timeout_sec = static_cast<uint32_t>(*tv);

    bool in_reply = false;
    bool seen_orig_src = false;
    bool seen_orig_bytes = false;

    while (p < line.size()) {
        std::string_view tok = next_tok();
        if (tok.empty()) break;

        if (tok[0] == '[') {
            if (tok == "[UNREPLIED]") {
                out.unreplied = true;
                in_reply = true;
            } else if (tok == "[ASSURED]") {
                out.assured = true;
            } else if (tok == "[OFFLOAD]") {
                out.offloaded = true;
            }
            continue;
        }

        size_t eq = tok.find('=');
        if (eq == std::string_view::npos) {
            if (out.state.empty()) out.state = std::string(tok);
            continue;
        }

        std::string_view k = tok.substr(0, eq);
        std::string_view v = tok.substr(eq + 1);

        if (k == "src") {
            if (!seen_orig_src) {
                out.orig_src = normalize_ip(v);
                seen_orig_src = true;
            } else {
                in_reply = true;
                out.reply_src = normalize_ip(v);
            }
        } else if (k == "dst") {
            if (!in_reply) out.orig_dst = normalize_ip(v);
            else out.reply_dst = normalize_ip(v);
        } else if (k == "sport") {
            if (auto pv = parse_u64(v)) {
                uint16_t pt = static_cast<uint16_t>(*pv);
                if (!in_reply) out.orig_sport = pt;
                else out.reply_sport = pt;
            }
        } else if (k == "dport") {
            if (auto pv = parse_u64(v)) {
                uint16_t pt = static_cast<uint16_t>(*pv);
                if (!in_reply) out.orig_dport = pt;
                else out.reply_dport = pt;
            }
        } else if (k == "packets") {
            if (auto pv = parse_u64(v)) {
                if (!in_reply) out.up_packets = *pv;
                else out.down_packets = *pv;
            }
        } else if (k == "bytes") {
            if (auto bv = parse_u64(v)) {
                if (!in_reply && !seen_orig_bytes) {
                    out.up_bytes = *bv;
                    seen_orig_bytes = true;
                } else {
                    out.down_bytes = *bv;
                }
            }
        } else if (k == "mark") {
            if (auto mv = parse_u64(v)) out.mark = *mv;
        }
    }

    if (out.orig_src.empty() || out.orig_dst.empty()) return false;

    out.id.reserve(64);
    out.id = out.proto;
    out.id.push_back(':');
    out.id.append(out.orig_src);
    out.id.push_back(':');
    append_u16(out.id, out.orig_sport);
    out.id.append("->");
    out.id.append(out.orig_dst);
    out.id.push_back(':');
    append_u16(out.id, out.orig_dport);
    return true;
}

bool ConntrackCollector::extract_clash_config_from_json(
    std::string_view json, std::string& host_out, uint16_t& port_out, std::string& secret_out) {
    std::string ca_obj;
    if (auto exp = json_extract_raw_field(json, "experimental")) {
        if (auto ca = json_extract_raw_field(*exp, "clash_api")) ca_obj = std::move(*ca);
        else if (auto ca2 = json_extract_raw_field(*exp, "clash-api")) ca_obj = std::move(*ca2);
    }
    if (ca_obj.empty()) {
        if (auto ca = json_extract_raw_field(json, "clash_api")) ca_obj = std::move(*ca);
        else if (auto ca2 = json_extract_raw_field(json, "clash-api")) ca_obj = std::move(*ca2);
    }
    if (!ca_obj.empty()) {
        auto ctrl = json_extract_string_field(ca_obj, "external_controller");
        if (!ctrl) ctrl = json_extract_string_field(ca_obj, "external-controller");
        if (ctrl && parse_host_port_str(*ctrl, host_out, port_out)) {
            if (auto s = json_extract_string_field(ca_obj, "secret")) {
                secret_out = *s;
            }
            return true;
        }
        return false;
    }
    auto ctrl = json_extract_string_field(json, "external_controller");
    if (!ctrl) ctrl = json_extract_string_field(json, "external-controller");
    if (ctrl && parse_host_port_str(*ctrl, host_out, port_out)) {
        if (auto s = json_extract_string_field(json, "secret")) {
            secret_out = *s;
        }
        return true;
    }
    return false;
}

void ConntrackCollector::discover_clash_config_locked() {
    clash_host_.clear();
    clash_port_ = 0;
    clash_secret_.clear();

    if (!cfg_clash_url_.empty()) {
        if (parse_host_port_str(cfg_clash_url_, clash_host_, clash_port_)) {
            clash_secret_ = cfg_clash_secret_;
            return;
        }
    }

    // Check /etc/config/observatory first
    if (auto sm_uci = read_file_to_string("/etc/config/observatory", 32768)) {
        std::string uci_url, uci_sec;
        size_t pos = 0;
        while (pos < sm_uci->size()) {
            size_t eol = sm_uci->find('\n', pos);
            if (eol == std::string::npos) eol = sm_uci->size();
            std::string_view key;
            std::string val = extract_uci_opt_val_ct(std::string_view(*sm_uci).substr(pos, eol - pos), key);
            pos = eol + 1;
            if (key == "clash_api_url") uci_url = std::move(val);
            else if (key == "clash_secret") uci_sec = std::move(val);
        }
        if (!uci_url.empty() && parse_host_port_str(uci_url, clash_host_, clash_port_)) {
            clash_secret_ = !cfg_clash_secret_.empty() ? cfg_clash_secret_ : uci_sec;
            return;
        }
        if (clash_secret_.empty()) clash_secret_ = uci_sec;
    }

    std::string cand_host;
    uint16_t cand_port = 0;

    // Auto-probe common local Truba / Mihomo / Nikki / OpenClash / Sing-box / Podkop / HomeProxy configs
    for (const char* path : {
             "/tmp/truba_proxy/config.json",
             "/etc/nikki/run/config.yaml",
             "/etc/mihomo/config.yaml",
             "/etc/openclash/config.yaml",
             "/etc/sing-box/config.json",
             "/var/etc/sing-box/config.json",
             "/etc/podkop/config.json",
             "/tmp/podkop/config.json",
             "/etc/homeproxy/sing-box.json",
             "/var/etc/nikki/config.yaml",
             "/var/etc/mihomo/config.yaml"}) {
        auto cfg = read_file_to_string(path, 262144);
        if (!cfg) continue;
        std::string j_host, j_sec;
        uint16_t j_port = 0;
        if (extract_clash_config_from_json(*cfg, j_host, j_port, j_sec)) {
            if (cand_port == 0) {
                cand_host = std::move(j_host);
                cand_port = j_port;
            }
            if (clash_secret_.empty() && !j_sec.empty()) clash_secret_ = std::move(j_sec);
        } else {
            size_t pos = 0;
            while (pos < cfg->size()) {
                size_t eol = cfg->find('\n', pos);
                if (eol == std::string::npos) eol = cfg->size();
                std::string_view line = trim_sv(std::string_view(*cfg).substr(pos, eol - pos));
                pos = eol + 1;
                if (line.empty() || line[0] == '#') continue;
                if (cand_port == 0 && (starts_with(line, "external-controller:") || starts_with(line, "external_controller:"))) {
                    size_t col = line.find(':');
                    std::string val = std::string(trim_sv(line.substr(col + 1)));
                    if (val.size() >= 2 && (val.front() == '\'' || val.front() == '"')) {
                        val = val.substr(1, val.size() - 2);
                    }
                    (void)parse_host_port_str(val, cand_host, cand_port);
                } else if (clash_secret_.empty() && starts_with(line, "secret:")) {
                    std::string val = std::string(trim_sv(line.substr(7)));
                    if (val.size() >= 2 && (val.front() == '\'' || val.front() == '"')) {
                        val = val.substr(1, val.size() - 2);
                    }
                    clash_secret_ = val;
                }
            }
        }
        if (cand_port != 0 && (!clash_secret_.empty() || !cfg_clash_secret_.empty())) break;
    }

    // Check UCI /etc/config/truba_proxy (clash_api_listen / clash_api_secret)
    if (cand_port == 0 || (clash_secret_.empty() && cfg_clash_secret_.empty())) {
        if (auto truba_uci = read_file_to_string("/etc/config/truba_proxy", 65536)) {
            std::string t_listen, t_sec;
            size_t pos = 0;
            while (pos < truba_uci->size()) {
                size_t eol = truba_uci->find('\n', pos);
                if (eol == std::string::npos) eol = truba_uci->size();
                std::string_view key;
                std::string val = extract_uci_opt_val_ct(std::string_view(*truba_uci).substr(pos, eol - pos), key);
                pos = eol + 1;
                if (key == "clash_api_listen" && t_listen.empty()) t_listen = std::move(val);
                else if (key == "clash_api_secret" && t_sec.empty()) t_sec = std::move(val);
            }
            if (cand_port == 0 && !t_listen.empty()) {
                (void)parse_host_port_str(t_listen, cand_host, cand_port);
            }
            if (clash_secret_.empty() && !t_sec.empty()) clash_secret_ = std::move(t_sec);
        }
    }

    // Prefer verified discovered hint if provided
    if (!hint_clash_host_.empty() && hint_clash_port_ != 0) {
        clash_host_ = hint_clash_host_;
        clash_port_ = hint_clash_port_;
        if (!cfg_clash_secret_.empty()) clash_secret_ = cfg_clash_secret_;
        else if (!hint_clash_secret_.empty()) clash_secret_ = hint_clash_secret_;
        return;
    }

    if (cand_port != 0 && !cand_host.empty()) {
        clash_host_ = std::move(cand_host);
        clash_port_ = cand_port;
        if (!cfg_clash_secret_.empty()) clash_secret_ = cfg_clash_secret_;
        return;
    }

    // Last resort: check common Clash port 9090 on localhost when nothing explicit found.
    // Only mark probeable at runtime with quick backoff.
    clash_host_ = "127.0.0.1";
    clash_port_ = 9090;
    if (!cfg_clash_secret_.empty()) clash_secret_ = cfg_clash_secret_;
}

void ConntrackCollector::fetch_clash_connections_locked(
    int64_t now_ms,
    std::vector<ClashConn>& out,
    double& up_bps_out,
    double& down_bps_out) {
    out.clear();
    up_bps_out = 0.0;
    down_bps_out = 0.0;

    if (!cfg_clash_monitor_enabled_) {
        clash_host_.clear();
        clash_port_ = 0;
        clash_secret_.clear();
        last_clash_ok_ms_ = 0;
        prev_clash_ts_ms_ = 0;
        prev_clash_up_total_ = 0;
        prev_clash_down_total_ = 0;
        return;
    }

    if (last_clash_discover_ms_ == 0 || (now_ms - last_clash_discover_ms_) >= 15000) {
        discover_clash_config_locked();
        last_clash_discover_ms_ = now_ms;
    }
    if (clash_host_.empty() || clash_port_ == 0) return;
    if (now_ms < clash_fail_until_ms_) return;

    auto resp = http_local_request(clash_host_, clash_port_, "GET", "/connections", clash_secret_, "", 350);
    if (!resp.ok()) {
        // Back off 10s if unreachable or unauthorized so fast loop stays sub-millisecond
        clash_fail_until_ms_ = now_ms + 10000;
        return;
    }
    last_clash_ok_ms_ = now_ms;
    clash_fail_until_ms_ = 0;

    const std::string& body = resp.body;
    if (auto up_tot = json_extract_int_field(body, "uploadTotal")) {
        if (auto down_tot = json_extract_int_field(body, "downloadTotal")) {
            uint64_t ut = static_cast<uint64_t>(std::max<int64_t>(0, *up_tot));
            uint64_t dt = static_cast<uint64_t>(std::max<int64_t>(0, *down_tot));
            if (prev_clash_ts_ms_ > 0 && now_ms > prev_clash_ts_ms_) {
                double sec = static_cast<double>(now_ms - prev_clash_ts_ms_) / 1000.0;
                if (sec > 0.05) {
                    if (ut >= prev_clash_up_total_) up_bps_out = static_cast<double>(ut - prev_clash_up_total_) / sec;
                    if (dt >= prev_clash_down_total_) down_bps_out = static_cast<double>(dt - prev_clash_down_total_) / sec;
                }
            }
            prev_clash_up_total_ = ut;
            prev_clash_down_total_ = dt;
            prev_clash_ts_ms_ = now_ms;
        }
    }

    auto raw_conns = json_extract_raw_field(body, "connections");
    if (!raw_conns || raw_conns->empty() || (*raw_conns)[0] != '[') return;
    std::string_view arr = *raw_conns;

    size_t i = 1;
    while (i < arr.size() && out.size() < 512) {
        while (i < arr.size() && arr[i] != '{') ++i;
        if (i >= arr.size()) break;
        std::string_view obj = find_matching_brace(arr, i, '{', '}');
        if (obj.empty()) break;
        i += obj.size();

        ClashConn c;
        if (auto id = json_extract_string_field(obj, "id")) c.id = *id;
        if (auto up = json_extract_int_field(obj, "upload")) c.upload = static_cast<uint64_t>(std::max<int64_t>(0, *up));
        if (auto dn = json_extract_int_field(obj, "download")) c.download = static_cast<uint64_t>(std::max<int64_t>(0, *dn));
        if (auto rule = json_extract_string_field(obj, "rule")) c.rule = *rule;
        if (auto chains = json_extract_raw_field(obj, "chains")) {
            // Grab first quoted string in chains array
            size_t q1 = chains->find('"');
            if (q1 != std::string_view::npos) {
                size_t q2 = chains->find('"', q1 + 1);
                if (q2 != std::string_view::npos) c.chain = std::string(chains->substr(q1 + 1, q2 - q1 - 1));
            }
        }
        if (auto meta = json_extract_raw_field(obj, "metadata")) {
            if (auto s = json_extract_string_field(*meta, "sourceIP")) c.src_ip = normalize_ip(*s);
            if (auto d = json_extract_string_field(*meta, "destinationIP")) c.dst_ip = normalize_ip(*d);
            if (auto sp = json_extract_string_field(*meta, "sourcePort")) {
                if (auto v = parse_u64(*sp)) c.src_port = static_cast<uint16_t>(*v);
            }
            if (auto dp = json_extract_string_field(*meta, "destinationPort")) {
                if (auto v = parse_u64(*dp)) c.dst_port = static_cast<uint16_t>(*v);
            }
            if (auto h = json_extract_string_field(*meta, "host")) c.host = *h;
            if (auto net = json_extract_string_field(*meta, "network")) c.network = *net;
            if (auto pr = json_extract_string_field(*meta, "process")) c.process = *pr;
        }
        if (!c.src_ip.empty() || !c.host.empty()) {
            out.push_back(std::move(c));
        }
    }
}

const std::unordered_map<std::string, ConntrackCollector::HostIdentity>&
ConntrackCollector::load_client_identities_locked(int64_t now_ms) {
    FileStatSig leases_sig = stat_file_sig("/tmp/dhcp.leases");
    FileStatSig cfg_sig = stat_file_sig("/etc/config/dhcp");
    bool dhcp_changed = !dhcp_cache_initialized_ ||
                        leases_sig != dhcp_leases_sig_ ||
                        cfg_sig != dhcp_config_sig_;

    if (dhcp_changed) {
        cached_dhcp_by_ip_.clear();
        cached_name_by_mac_.clear();

        // 1) /tmp/dhcp.leases: "<expiry> <mac> <ip> <hostname> <clientid>"
        if (leases_sig.exists) {
            if (auto leases = read_file_to_string("/tmp/dhcp.leases", 262144)) {
                size_t pos = 0;
                while (pos < leases->size()) {
                    size_t eol = leases->find('\n', pos);
                    if (eol == std::string::npos) eol = leases->size();
                    std::string_view line = trim_sv(std::string_view(*leases).substr(pos, eol - pos));
                    pos = eol + 1;
                    if (line.empty()) continue;
                    std::string_view cols[4];
                    int ncol = 0;
                    size_t p = 0;
                    while (p < line.size() && ncol < 4) {
                        while (p < line.size() && (line[p] == ' ' || line[p] == '\t')) ++p;
                        if (p >= line.size()) break;
                        size_t q = p;
                        while (q < line.size() && line[q] != ' ' && line[q] != '\t') ++q;
                        cols[ncol++] = line.substr(p, q - p);
                        p = q;
                    }
                    if (ncol >= 4) {
                        std::string mac = to_lower_ascii(cols[1]);
                        std::string ip = normalize_ip(cols[2]);
                        std::string host = (cols[3] == "*") ? "" : std::string(cols[3]);
                        if (!is_zero_or_bcast_mac(mac) && !host.empty()) cached_name_by_mac_[mac] = host;
                        if (!ip.empty() && !is_non_client_special_ip(ip)) {
                            auto& rec = cached_dhcp_by_ip_[ip];
                            rec.ip = ip;
                            rec.from_dhcp = true;
                            if (!is_zero_or_bcast_mac(mac)) rec.mac = mac;
                            if (!host.empty()) rec.name = host;
                        }
                    }
                }
            }
        }

        // 2) /etc/config/dhcp static hosts
        if (cfg_sig.exists) {
            if (auto dhcp = read_file_to_string("/etc/config/dhcp", 131072)) {
                bool in_host = false;
                std::string cur_name, cur_ip, cur_mac;
                auto flush = [&]() {
                    if (!in_host) return;
                    if (!cur_mac.empty() && !cur_name.empty()) {
                        cached_name_by_mac_[to_lower_ascii(cur_mac)] = cur_name;
                    }
                    if (!cur_ip.empty() && is_valid_ip(cur_ip)) {
                        std::string nip = normalize_ip(cur_ip);
                        if (!is_non_client_special_ip(nip)) {
                            auto& rec = cached_dhcp_by_ip_[nip];
                            rec.ip = std::move(nip);
                            rec.from_dhcp = true;
                            std::string lmac = to_lower_ascii(cur_mac);
                            if (!is_zero_or_bcast_mac(lmac)) rec.mac = std::move(lmac);
                            if (!cur_name.empty()) rec.name = cur_name;
                        }
                    }
                    cur_name.clear();
                    cur_ip.clear();
                    cur_mac.clear();
                };
                size_t pos = 0;
                while (pos < dhcp->size()) {
                    size_t eol = dhcp->find('\n', pos);
                    if (eol == std::string::npos) eol = dhcp->size();
                    std::string_view line = trim_sv(std::string_view(*dhcp).substr(pos, eol - pos));
                    pos = eol + 1;
                    if (line.empty() || line[0] == '#') continue;
                    if (starts_with(line, "config ")) {
                        flush();
                        in_host = (line.find("host") != std::string_view::npos);
                    } else if (in_host) {
                        if (line.find("option name ") != std::string_view::npos) cur_name = extract_quoted_uci_val(line);
                        else if (line.find("option ip ") != std::string_view::npos) cur_ip = extract_quoted_uci_val(line);
                        else if (line.find("option mac ") != std::string_view::npos || line.find("list mac ") != std::string_view::npos) {
                            if (cur_mac.empty()) cur_mac = extract_quoted_uci_val(line);
                        }
                    }
                }
                flush();
            }
        }

        dhcp_leases_sig_ = leases_sig;
        dhcp_config_sig_ = cfg_sig;
        dhcp_cache_initialized_ = true;
    }

    // 3) /proc/net/arp: "<ip> 0x1 0x2 <mac> * <dev>" (2s TTL)
    if (dhcp_changed || last_arp_refresh_ms_ == 0 || (now_ms - last_arp_refresh_ms_) >= 2000) {
        cached_identities_ = cached_dhcp_by_ip_;
        last_arp_refresh_ms_ = now_ms;

        if (auto arp = read_file_to_string("/proc/net/arp", 131072)) {
            size_t pos = 0;
            bool first = true;
            while (pos < arp->size()) {
                size_t eol = arp->find('\n', pos);
                if (eol == std::string::npos) eol = arp->size();
                std::string_view line = trim_sv(std::string_view(*arp).substr(pos, eol - pos));
                pos = eol + 1;
                if (first) {
                    first = false;
                    continue;
                }
                if (line.empty()) continue;
                std::string_view cols[6];
                int ncol = 0;
                size_t p = 0;
                while (p < line.size() && ncol < 6) {
                    while (p < line.size() && (line[p] == ' ' || line[p] == '\t')) ++p;
                    if (p >= line.size()) break;
                    size_t q = p;
                    while (q < line.size() && line[q] != ' ' && line[q] != '\t') ++q;
                    cols[ncol++] = line.substr(p, q - p);
                    p = q;
                }
                if (ncol >= 4 && is_valid_ip(cols[0])) {
                    std::string_view flags = cols[2];
                    std::string mac = to_lower_ascii(cols[3]);
                    std::string_view dev = (ncol >= 6 && !cols[5].empty() && cols[5] != "*") ? cols[5] : std::string_view{};
                    // Skip incomplete/failed ARP rows, zero/broadcast MACs, loopback, and non-client special IPs.
                    if (flags == "0x0" || is_zero_or_bcast_mac(mac) || dev == "lo") continue;
                    std::string ip = normalize_ip(cols[0]);
                    if (is_non_client_special_ip(ip)) continue;

                    auto& rec = cached_identities_[ip];
                    rec.ip = std::move(ip);
                    rec.mac = std::move(mac);
                    rec.online = true;
                    if (!dev.empty()) {
                        rec.arp_dev = std::string(dev);
                    }
                    if (rec.name.empty() && !rec.mac.empty()) {
                        auto it = cached_name_by_mac_.find(rec.mac);
                        if (it != cached_name_by_mac_.end()) rec.name = it->second;
                    }
                }
            }
        }
    }

    return cached_identities_;
}

std::vector<ConntrackCollector::TunnelEndpoint> ConntrackCollector::parse_uci_tunnel_endpoints(
    std::string_view content) {
    std::vector<TunnelEndpoint> out;
    std::string cur_dev;
    std::string cur_host;
    uint16_t cur_port = 0;
    bool in_tunnel_sec = false;

    auto flush = [&]() {
        if (in_tunnel_sec && !cur_dev.empty() && !cur_host.empty()) {
            std::string host = is_valid_ip(cur_host) ? normalize_ip(cur_host) : cur_host;
            out.push_back(TunnelEndpoint{cur_dev, std::move(host), cur_port});
        }
        in_tunnel_sec = false;
        cur_dev.clear();
        cur_host.clear();
        cur_port = 0;
    };

    size_t pos = 0;
    while (pos < content.size()) {
        size_t eol = content.find('\n', pos);
        if (eol == std::string_view::npos) eol = content.size();
        std::string_view line = trim_sv(content.substr(pos, eol - pos));
        pos = eol + 1;
        if (line.empty() || line[0] == '#') continue;

        if (starts_with(line, "config ")) {
            flush();
            std::string_view rest = trim_sv(line.substr(7));
            size_t sp = 0;
            while (sp < rest.size() && rest[sp] != ' ' && rest[sp] != '\t') ++sp;
            std::string_view stype = rest.substr(0, sp);
            if (stype.size() >= 2 &&
                ((stype.front() == '\'' && stype.back() == '\'') ||
                 (stype.front() == '"' && stype.back() == '"'))) {
                stype = stype.substr(1, stype.size() - 2);
            }
            if (starts_with(stype, "wireguard_") && stype.size() > 10) {
                in_tunnel_sec = true;
                cur_dev = std::string(stype.substr(10));
            } else if (starts_with(stype, "amneziawg_") && stype.size() > 10) {
                in_tunnel_sec = true;
                cur_dev = std::string(stype.substr(10));
            }
        } else if (in_tunnel_sec) {
            if (line.find("option endpoint_host ") != std::string_view::npos ||
                line.find("option endpoint_host\t") != std::string_view::npos) {
                cur_host = extract_quoted_uci_val(line);
            } else if (line.find("option endpoint_port ") != std::string_view::npos ||
                       line.find("option endpoint_port\t") != std::string_view::npos) {
                std::string pstr = extract_quoted_uci_val(line);
                if (auto pv = parse_u64(pstr)) {
                    if (*pv > 0 && *pv <= 65535) cur_port = static_cast<uint16_t>(*pv);
                }
            } else if (cur_dev.empty() &&
                       (line.find("option interface ") != std::string_view::npos ||
                        line.find("option interface\t") != std::string_view::npos)) {
                cur_dev = extract_quoted_uci_val(line);
            }
        }
    }
    flush();
    return out;
}

void ConntrackCollector::refresh_tunnel_endpoints_locked(int64_t now_ms) {
    if (last_tunnel_refresh_ms_ != 0 && (now_ms - last_tunnel_refresh_ms_) < 15000) {
        return;
    }
    last_tunnel_refresh_ms_ = now_ms;
    if (auto net = read_file_to_string("/etc/config/network", 131072)) {
        known_tunnel_endpoints_ = parse_uci_tunnel_endpoints(*net);
    } else {
        known_tunnel_endpoints_.clear();
    }
}

void ConntrackCollector::classify_and_enrich_flow(
    ConntrackFlow& f,
    const FastSnapshot& fast,
    const std::unordered_map<std::string, HostIdentity>& identities,
    const std::vector<TunnelEndpoint>& tunnel_endpoints,
    const ClashConn* matched_cc,
    const DnsLogCollector* dns,
    ConntrackSummary* summary_opt,
    std::string* client_entity_type_out,
    std::string* client_dev_out,
    bool* client_is_router_out,
    bool* track_client_out) {
    const IpRole src_role = classify_ip_role(f.orig_src, fast, identities);
    const IpRole dst_role = classify_ip_role(f.orig_dst, fast, identities);

    const bool src_is_router = (src_role == IpRole::Router);
    const bool dst_is_router = (dst_role == IpRole::Router);
    const bool src_is_vpn = (src_role == IpRole::VpnPeer);
    const bool dst_is_vpn = (dst_role == IpRole::VpnPeer);
    const bool src_is_lan = (src_role == IpRole::Lan);
    const bool dst_is_lan = (dst_role == IpRole::Lan);
    const bool src_is_client = src_is_lan || src_is_vpn;
    const bool dst_is_client = dst_is_lan || dst_is_vpn;
    const bool is_loopback = (f.orig_src == "127.0.0.1" || f.orig_dst == "127.0.0.1" ||
                              f.orig_src == "::1" || f.orig_dst == "::1");

    IpRole client_role = IpRole::External;
    if (src_is_client) {
        f.client_ip = f.orig_src;
        f.remote_ip = f.orig_dst;
        f.remote_port = f.orig_dport;
        client_role = src_role;
    } else if (dst_is_client) {
        f.client_ip = f.orig_dst;
        f.remote_ip = f.orig_src;
        f.remote_port = f.orig_sport;
        client_role = dst_role;
    } else if (src_is_router) {
        f.client_ip = f.orig_src;
        f.remote_ip = f.orig_dst;
        f.remote_port = f.orig_dport;
        client_role = IpRole::Router;
    } else {
        f.client_ip = f.orig_src;
        f.remote_ip = f.orig_dst;
        f.remote_port = f.orig_dport;
        client_role = src_role;
    }

    f.is_local_service = false;
    f.is_management = false;
    f.is_underlay = false;
    f.underlay_for.clear();
    f.egress_dev.clear();
    f.proxy_chain.clear();

    if (is_loopback) {
        f.is_local_service = true;
    } else if ((src_is_client && dst_is_router && is_clash_ui_or_mgmt_port(f.orig_dport)) ||
               (src_is_router && dst_is_client && is_clash_ui_or_mgmt_port(f.orig_sport))) {
        f.is_management = true;
        if (summary_opt) ++summary_opt->mgmt_flows;
    } else if (src_is_router && !dst_is_lan && !dst_is_vpn) {
        for (const auto& ep : tunnel_endpoints) {
            if (!ep.host.empty() && f.orig_dst == ep.host &&
                (ep.port == 0 || f.orig_dport == ep.port)) {
                f.is_underlay = true;
                f.underlay_for = ep.dev;
                break;
            }
        }
        if (!f.is_underlay && f.proto == "udp" && (f.orig_dport == 51820 || f.orig_dport == 1194)) {
            f.is_underlay = true;
        }
    }

    // Client identity lookup
    auto id_it = identities.find(f.client_ip);
    if (id_it != identities.end() && !id_it->second.name.empty()) {
        f.client_name = id_it->second.name;
    } else if (client_role == IpRole::Router && !f.client_ip.empty()) {
        f.client_name = fast.router.hostname + " (router)";
    } else {
        f.client_name = f.client_ip;
    }

    // Domain & Clash API attribution
    if (matched_cc) {
        f.is_clash_proxied = true;
        f.clash_id = matched_cc->id;
        f.clash_chain = matched_cc->chain;
        f.proxy_chain = matched_cc->chain;
        f.clash_rule = matched_cc->rule;
        f.clash_process = matched_cc->process;
        if (!matched_cc->host.empty()) f.domain = matched_cc->host;
        f.attr_source = "clash_api";
        f.attr_quality = "clash_api";
    } else if (dns) {
        if (auto rec = dns->lookup_ip_dns(f.remote_ip)) {
            f.domain = rec->domain;
            f.attr_source = "dns_log";
            f.attr_quality = is_fake_ip_cidr(f.remote_ip, "198.18.0.0/15") ? "estimate" : "conntrack";
        } else {
            f.attr_source = "conntrack";
            f.attr_quality = (is_fake_ip_cidr(f.remote_ip, "198.18.0.0/15") || dst_is_router) ? "estimate" : "conntrack";
        }
    } else {
        f.attr_source = "conntrack";
        f.attr_quality = (is_fake_ip_cidr(f.remote_ip, "198.18.0.0/15") || dst_is_router) ? "estimate" : "conntrack";
    }

    f.service_name = lookup_service_name(f.proto, f.remote_port);

    // Determine egress_dev without silently falling back to wan_iface when unknown.
    if (f.is_local_service || f.is_management || dst_is_router || (src_is_lan && dst_is_lan)) {
        f.egress_dev = "local";
    } else if (f.is_clash_proxied) {
        std::string matched = match_iface_set(f.proxy_chain, fast.vpn_ifaces);
        if (matched.empty()) matched = match_iface_set(f.proxy_chain, fast.wan_ifaces);
        if (!matched.empty()) {
            f.egress_dev = std::move(matched);
        } else {
            std::string low_chain = to_lower_ascii(f.proxy_chain);
            if (low_chain == "direct" || low_chain == "direct-out" || low_chain == "bypass") {
                if (!f.reply_dst.empty()) {
                    if (auto m = ProcNetCollector::match_subnet_iface(f.reply_dst, fast.wan_subnets)) {
                        f.egress_dev = *m;
                    } else if (auto m2 = ProcNetCollector::match_subnet_iface(f.reply_dst, fast.vpn_subnets)) {
                        f.egress_dev = *m2;
                    }
                }
                if (f.egress_dev.empty() && !fast.wan_iface.empty()) {
                    f.egress_dev = fast.wan_iface;
                }
            }
            // Otherwise leave egress_dev empty (unknown) rather than guessing fast.wan_iface.
        }
    } else if (f.is_underlay) {
        if (!f.reply_dst.empty()) {
            if (auto m = ProcNetCollector::match_subnet_iface(f.reply_dst, fast.wan_subnets)) {
                f.egress_dev = *m;
            }
        }
        if (f.egress_dev.empty() && !fast.wan_iface.empty()) {
            f.egress_dev = fast.wan_iface;
        }
    } else {
        if (!f.reply_dst.empty()) {
            if (auto m = ProcNetCollector::match_subnet_iface(f.reply_dst, fast.vpn_subnets)) {
                f.egress_dev = *m;
            } else if (auto m2 = ProcNetCollector::match_subnet_iface(f.reply_dst, fast.wan_subnets)) {
                f.egress_dev = *m2;
            }
        }
        if (f.egress_dev.empty()) {
            const size_t uplinks = fast.vpn_ifaces.size() + fast.wan_ifaces.size();
            if (uplinks <= 1 && !fast.wan_iface.empty()) {
                f.egress_dev = fast.wan_iface;
            }
        }
    }

    if (summary_opt) {
        // DNS bypass classification for LAN/VPN client transit flows
        if (src_is_client && !dst_is_router && !dst_is_lan && !dst_is_vpn && !f.is_management) {
            if (f.orig_dport == 53) {
                f.is_ext_dns53 = true;
                ++summary_opt->ext_dns53_flows;
            } else if (f.orig_dport == 853 ||
                       (f.orig_dport == 443 && (is_known_doh_ip(f.orig_dst) || is_doh_domain(f.domain)))) {
                f.is_dot_doh = true;
                ++summary_opt->dot_doh_flows;
            }
        }
        // Router-originated outbound queries to configured external DNS / DoT / DoQ / DoH servers
        if (src_is_router && !dst_is_router && !dst_is_lan && !dst_is_vpn && !f.is_management && !f.is_local_service) {
            std::string dst_low = to_lower_ascii(f.orig_dst);
            bool dst_lb = (dst_low == "::1" || starts_with(dst_low, "127.") || starts_with(dst_low, "::ffff:127."));
            if (!dst_lb && (f.orig_dport == 53 || f.orig_dport == 853 ||
                            (f.orig_dport == 443 && (is_known_doh_ip(f.orig_dst) || is_doh_domain(f.domain))))) {
                f.is_router_dns = true;
            }
        }

        // Separated KPI accumulation
        if (!f.is_management && !f.is_local_service) {
            if (f.is_underlay || src_is_router) {
                summary_opt->service_tunnel_rx_bps += f.down_bps;
                summary_opt->service_tunnel_tx_bps += f.up_bps;
                summary_opt->service_tunnel_rx_bytes += f.down_bytes;
                summary_opt->service_tunnel_tx_bytes += f.up_bytes;
            } else if (src_is_client && !dst_is_lan && !dst_is_vpn && !dst_is_router) {
                summary_opt->wan_transit_rx_bps += f.down_bps;
                summary_opt->wan_transit_tx_bps += f.up_bps;
                summary_opt->wan_transit_rx_bytes += f.down_bytes;
                summary_opt->wan_transit_tx_bytes += f.up_bytes;
            }
        }
    }

    if (client_entity_type_out) {
        if (client_role == IpRole::VpnPeer) *client_entity_type_out = "vpn_peer";
        else if (client_role == IpRole::Router) *client_entity_type_out = "router";
        else *client_entity_type_out = "lan";
    }
    if (client_dev_out) {
        *client_dev_out = resolve_client_dev(f.client_ip, client_role, fast, identities);
    }
    if (client_is_router_out) {
        *client_is_router_out = (client_role == IpRole::Router);
    }
    if (track_client_out) {
        *track_client_out = can_track_client_for_flow(f, client_role, fast, identities);
    }
}

ConntrackSnapshot ConntrackCollector::collect_with_inputs(
    std::string_view nf_conntrack_raw,
    const FastSnapshot& fast,
    const DnsLogCollector& dns,
    const std::unordered_map<std::string, HostIdentity>& identities,
    const std::vector<TunnelEndpoint>& tunnel_endpoints,
    const std::vector<ClashConn>& clash_conns,
    bool clash_connected,
    const std::string& clash_host,
    uint16_t clash_port,
    double clash_up_bps,
    double clash_down_bps,
    int64_t wall_ms,
    int64_t mono_ms,
    double dt_sec,
    std::unordered_map<std::string, FlowPrev>* prev_flows_io,
    size_t max_flows) {
    // Index Clash connections by tuple without per-flow string allocations
    std::unordered_map<ClashTuple4, const ClashConn*, ClashTuple4Hash> clash_by_tuple;
    std::unordered_map<ClashTuple3, const ClashConn*, ClashTuple3Hash> clash_by_3tuple;
    if (!clash_conns.empty()) {
        clash_by_tuple.reserve(clash_conns.size() * 2 + 16);
        clash_by_3tuple.reserve(clash_conns.size() * 2 + 16);
        for (const auto& cc : clash_conns) {
            if (!cc.src_ip.empty() && !cc.dst_ip.empty()) {
                clash_by_tuple[ClashTuple4{cc.src_ip, cc.dst_ip, cc.src_port, cc.dst_port}] = &cc;
                clash_by_3tuple[ClashTuple3{cc.src_ip, cc.dst_ip, cc.dst_port}] = &cc;
            }
        }
    }

    ConntrackSnapshot snap;
    snap.summary.ts_ms = wall_ms;
    snap.summary.acct_enabled = (fast.router.nf_conntrack_acct != 0);
    snap.summary.clash_connected = clash_connected;
    snap.summary.clash_api_host = clash_host;
    snap.summary.clash_api_port = clash_port;
    snap.summary.clash_up_bps = clash_up_bps;
    snap.summary.clash_down_bps = clash_down_bps;
    snap.summary.clash_conns_count = clash_conns.size();

    std::unordered_map<std::string, FlowPrev> next_prev;
    std::unordered_map<std::string, ClientEntry> clients_map;
    std::unordered_map<std::string, std::unordered_set<std::string>> client_domains;
    std::vector<ConntrackFlow> all_flows;

    // Seed clients with known LAN/VPN ARP/DHCP identities (never router, WAN neighbors, or special IPs)
    for (const auto& [ip, hi] : identities) {
        if (ip.empty() || is_non_client_special_ip(ip) || is_subnet_broadcast_or_net_ip(ip, fast)) continue;
        if (!hi.arp_dev.empty() && fast.wan_ifaces.count(hi.arp_dev) > 0) continue;
        if (!hi.from_dhcp && !hi.online && is_zero_or_bcast_mac(hi.mac)) continue;
        IpRole role = classify_ip_role(ip, fast, identities);
        if (role == IpRole::External || role == IpRole::Router) continue;
        auto& ce = clients_map[ip];
        ce.ip = ip;
        if (!is_zero_or_bcast_mac(hi.mac)) ce.mac = hi.mac;
        ce.name = hi.name.empty() ? ip : hi.name;
        ce.online = hi.online;
        ce.is_router = false;
        ce.entity_type = (role == IpRole::VpnPeer) ? "vpn_peer" : "lan";
        ce.dev = resolve_client_dev(ip, role, fast, identities);
    }

    if (!nf_conntrack_raw.empty()) {
        all_flows.reserve(2048);
        next_prev.reserve(2048);

        size_t pos = 0;
        while (pos < nf_conntrack_raw.size()) {
            size_t eol = nf_conntrack_raw.find('\n', pos);
            if (eol == std::string_view::npos) eol = nf_conntrack_raw.size();
            std::string_view line = nf_conntrack_raw.substr(pos, eol - pos);
            pos = eol + 1;
            if (line.empty()) continue;

            ConntrackFlow f;
            if (!parse_nf_conntrack_line(line, f)) continue;

            ++snap.summary.total_flows;
            if (f.proto == "tcp") ++snap.summary.tcp_flows;
            else if (f.proto == "udp") ++snap.summary.udp_flows;
            else ++snap.summary.other_flows;
            if (f.offloaded) ++snap.summary.offloaded_flows;

            next_prev[f.id] = FlowPrev{f.up_bytes, f.down_bytes, mono_ms};
            if (prev_flows_io && dt_sec > 0.05) {
                auto itp = prev_flows_io->find(f.id);
                if (itp != prev_flows_io->end()) {
                    uint64_t dup = (f.up_bytes >= itp->second.up_bytes) ? (f.up_bytes - itp->second.up_bytes) : 0;
                    uint64_t ddn = (f.down_bytes >= itp->second.down_bytes) ? (f.down_bytes - itp->second.down_bytes) : 0;
                    f.up_bps = static_cast<double>(dup) / dt_sec;
                    f.down_bps = static_cast<double>(ddn) / dt_sec;
                }
            }

            const ClashConn* matched_cc = nullptr;
            if (!clash_conns.empty()) {
                auto cit = clash_by_tuple.find(ClashTuple4{f.orig_src, f.orig_dst, f.orig_sport, f.orig_dport});
                if (cit != clash_by_tuple.end()) {
                    matched_cc = cit->second;
                } else {
                    auto c3 = clash_by_3tuple.find(ClashTuple3{f.orig_src, f.orig_dst, f.orig_dport});
                    if (c3 != clash_by_3tuple.end()) matched_cc = c3->second;
                }
            }

            std::string client_entity_type;
            std::string client_dev;
            bool client_is_router = false;
            bool track_client = false;
            classify_and_enrich_flow(
                f, fast, identities, tunnel_endpoints, matched_cc, &dns,
                &snap.summary, &client_entity_type, &client_dev, &client_is_router, &track_client);

            // Per-client aggregation (never router or phantom/unreplied IPs)
            if (track_client && !client_is_router) {
                auto& ce = clients_map[f.client_ip];
                if (ce.ip.empty()) {
                    ce.ip = f.client_ip;
                    auto id_it = identities.find(f.client_ip);
                    if (id_it != identities.end() && !is_zero_or_bcast_mac(id_it->second.mac)) {
                        ce.mac = id_it->second.mac;
                    }
                    ce.name = f.client_name;
                    ce.is_router = false;
                    ce.entity_type = client_entity_type;
                    ce.dev = client_dev;
                } else {
                    if (ce.entity_type.empty()) ce.entity_type = client_entity_type;
                    if (ce.dev.empty() && !client_dev.empty()) ce.dev = client_dev;
                }
                ce.online = true;
                ++ce.active_flows;
                ce.up_bytes += f.up_bytes;
                ce.down_bytes += f.down_bytes;
                ce.up_bps += f.up_bps;
                ce.down_bps += f.down_bps;
                if (f.attr_quality == "clash_api") ce.attr_quality = "clash_api";
                if (!f.domain.empty()) client_domains[f.client_ip].insert(f.domain);
            }

            all_flows.push_back(std::move(f));
        }
    }

    if (prev_flows_io) {
        *prev_flows_io = std::move(next_prev);
    }

    // Finalize clients sorted by total current bps desc, then bytes desc
    snap.clients.reserve(clients_map.size());
    for (auto& [ip, ce] : clients_map) {
        auto dit = client_domains.find(ip);
        if (dit != client_domains.end()) {
            size_t cnt = 0;
            for (const auto& d : dit->second) {
                ce.top_domains.push_back(d);
                if (++cnt >= 5) break;
            }
        }
        snap.clients.push_back(std::move(ce));
    }
    std::sort(snap.clients.begin(), snap.clients.end(), [](const ClientEntry& a, const ClientEntry& b) {
        double ra = a.up_bps + a.down_bps;
        double rb = b.up_bps + b.down_bps;
        if (ra != rb) return ra > rb;
        if (a.active_flows != b.active_flows) return a.active_flows > b.active_flows;
        return (a.up_bytes + a.down_bytes) > (b.up_bytes + b.down_bytes);
    });

    // Sort & cap flows
    auto flow_cmp = [](const ConntrackFlow& a, const ConntrackFlow& b) {
        if (a.is_management != b.is_management) return !a.is_management;
        double ra = a.up_bps + a.down_bps;
        double rb = b.up_bps + b.down_bps;
        if (ra != rb) return ra > rb;
        return (a.up_bytes + a.down_bytes) > (b.up_bytes + b.down_bytes);
    };
    if (all_flows.size() > max_flows) {
        std::partial_sort(all_flows.begin(),
                          all_flows.begin() + static_cast<ptrdiff_t>(max_flows),
                          all_flows.end(),
                          flow_cmp);
        all_flows.resize(max_flows);
    } else {
        std::sort(all_flows.begin(), all_flows.end(), flow_cmp);
    }
    snap.flows = std::move(all_flows);

    return snap;
}

void ConntrackCollector::merge_netlink_and_ebpf(
    ConntrackSnapshot& snap,
    const FastSnapshot& fast,
    const DnsLogCollector& dns,
    const std::unordered_map<std::string, HostIdentity>& identities,
    const std::vector<TunnelEndpoint>& tunnel_endpoints,
    const std::vector<ClosedFlowEvent>& closed_events,
    const std::vector<EbpfMacCounter>& ebpf_macs,
    const std::vector<EbpfSniEntry>& ebpf_snis,
    double dt_sec,
    const std::unordered_map<std::string, FlowPrev>* prev_flows_snapshot,
    std::unordered_map<std::string, FlowPrev>* prev_ebpf_macs_io,
    size_t max_flows) {
    // 1) Index eBPF SNI map if available
    std::unordered_map<ClashTuple3, std::string_view, ClashTuple3Hash> sni_by_tuple;
    if (!ebpf_snis.empty()) {
        sni_by_tuple.reserve(ebpf_snis.size() * 2 + 8);
        for (const auto& e : ebpf_snis) {
            if (!e.src_ip.empty() && !e.dst_ip.empty() && !e.sni.empty()) {
                sni_by_tuple[ClashTuple3{e.src_ip, e.dst_ip, e.dst_port}] = e.sni;
            }
        }
        for (auto& f : snap.flows) {
            if (!f.domain.empty()) continue;
            auto sit = sni_by_tuple.find(ClashTuple3{f.orig_src, f.orig_dst, f.orig_dport});
            if (sit == sni_by_tuple.end() && !f.client_ip.empty() && !f.remote_ip.empty()) {
                sit = sni_by_tuple.find(ClashTuple3{f.client_ip, f.remote_ip, f.remote_port});
            }
            if (sit != sni_by_tuple.end()) {
                f.domain = std::string(sit->second);
                f.attr_source = "ebpf_sni";
                if (f.remote_port == 443 && is_doh_domain(f.domain)) {
                    bool flow_is_router = (f.client_ip.empty() || fast.local_ips.empty())
                        ? false
                        : (std::find(fast.local_ips.begin(), fast.local_ips.end(), f.client_ip) != fast.local_ips.end());
                    if (flow_is_router) {
                        f.is_router_dns = true;
                    } else if (!f.is_dot_doh) {
                        f.is_dot_doh = true;
                        ++snap.summary.dot_doh_flows;
                    }
                }
            }
        }
    }

    // 2) Merge short-lived closed flows from CtNetlinkMonitor
    if (!closed_events.empty()) {
        std::unordered_map<std::string, size_t> client_idx;
        client_idx.reserve(snap.clients.size() + 16);
        for (size_t i = 0; i < snap.clients.size(); ++i) {
            client_idx[snap.clients[i].ip] = i;
        }
        std::unordered_set<std::string> active_ids;
        active_ids.reserve(snap.flows.size() + 16);
        for (const auto& f : snap.flows) {
            active_ids.insert(f.id);
        }

        bool appended_flow = false;
        for (const auto& ev : closed_events) {
            if (ev.orig_src.empty() || ev.orig_dst.empty()) continue;
            ConntrackFlow f;
            f.l3 = ev.l3.empty() ? "ipv4" : ev.l3;
            f.proto = ev.proto.empty() ? "tcp" : ev.proto;
            f.state = "CLOSED";
            f.orig_src = ev.orig_src;
            f.orig_dst = ev.orig_dst;
            f.orig_sport = ev.orig_sport;
            f.orig_dport = ev.orig_dport;
            f.reply_src = ev.reply_src;
            f.reply_dst = ev.reply_dst;
            f.reply_sport = ev.reply_sport;
            f.reply_dport = ev.reply_dport;
            f.up_bytes = ev.orig_bytes;
            f.down_bytes = ev.reply_bytes;
            f.up_packets = ev.orig_packets;
            f.down_packets = ev.reply_packets;
            f.mark = ev.mark;
            f.unreplied = (ev.reply_packets == 0 && ev.reply_bytes == 0);

            f.id.reserve(64);
            f.id = f.proto;
            f.id.push_back(':');
            f.id.append(f.orig_src);
            f.id.push_back(':');
            append_u16(f.id, f.orig_sport);
            f.id.append("->");
            f.id.append(f.orig_dst);
            f.id.push_back(':');
            append_u16(f.id, f.orig_dport);

            if (active_ids.contains(f.id)) continue;

            uint64_t dup = ev.orig_bytes;
            uint64_t ddn = ev.reply_bytes;
            if (prev_flows_snapshot) {
                auto pit = prev_flows_snapshot->find(f.id);
                if (pit != prev_flows_snapshot->end()) {
                    dup = (ev.orig_bytes >= pit->second.up_bytes) ? (ev.orig_bytes - pit->second.up_bytes) : ev.orig_bytes;
                    ddn = (ev.reply_bytes >= pit->second.down_bytes) ? (ev.reply_bytes - pit->second.down_bytes) : ev.reply_bytes;
                }
            }
            if (dt_sec > 0.05) {
                f.up_bps = static_cast<double>(dup) / dt_sec;
                f.down_bps = static_cast<double>(ddn) / dt_sec;
            }

            std::string client_entity_type;
            std::string client_dev;
            bool client_is_router = false;
            bool track_client = false;
            classify_and_enrich_flow(
                f, fast, identities, tunnel_endpoints, nullptr, &dns,
                &snap.summary, &client_entity_type, &client_dev, &client_is_router, &track_client);

            if (f.domain.empty() && !sni_by_tuple.empty()) {
                auto sit = sni_by_tuple.find(ClashTuple3{f.orig_src, f.orig_dst, f.orig_dport});
                if (sit != sni_by_tuple.end()) {
                    f.domain = std::string(sit->second);
                    f.attr_source = "ebpf_sni";
                    if (f.remote_port == 443 && is_doh_domain(f.domain)) {
                        if (client_is_router) {
                            f.is_router_dns = true;
                        } else if (!f.is_dot_doh) {
                            f.is_dot_doh = true;
                            ++snap.summary.dot_doh_flows;
                        }
                    }
                }
            }

            if (track_client && !client_is_router) {
                auto cit = client_idx.find(f.client_ip);
                if (cit == client_idx.end()) {
                    ClientEntry ce;
                    ce.ip = f.client_ip;
                    auto id_it = identities.find(f.client_ip);
                    if (id_it != identities.end() && !is_zero_or_bcast_mac(id_it->second.mac)) {
                        ce.mac = id_it->second.mac;
                    }
                    ce.name = f.client_name;
                    ce.is_router = false;
                    ce.entity_type = client_entity_type;
                    ce.dev = client_dev;
                    ce.online = true;
                    ce.up_bytes = f.up_bytes;
                    ce.down_bytes = f.down_bytes;
                    ce.up_bps = f.up_bps;
                    ce.down_bps = f.down_bps;
                    if (!f.domain.empty()) ce.top_domains.push_back(f.domain);
                    client_idx[ce.ip] = snap.clients.size();
                    snap.clients.push_back(std::move(ce));
                } else {
                    auto& ce = snap.clients[cit->second];
                    ce.online = true;
                    ce.up_bytes += f.up_bytes;
                    ce.down_bytes += f.down_bytes;
                    ce.up_bps += f.up_bps;
                    ce.down_bps += f.down_bps;
                    if (!f.domain.empty() && ce.top_domains.size() < 5 &&
                        std::find(ce.top_domains.begin(), ce.top_domains.end(), f.domain) == ce.top_domains.end()) {
                        ce.top_domains.push_back(f.domain);
                    }
                }
            }

            if (snap.flows.size() < max_flows || (f.up_bytes + f.down_bytes) > 0) {
                active_ids.insert(f.id);
                snap.flows.push_back(std::move(f));
                appended_flow = true;
            }
        }

        if (appended_flow) {
            auto flow_cmp = [](const ConntrackFlow& a, const ConntrackFlow& b) {
                if (a.is_management != b.is_management) return !a.is_management;
                double ra = a.up_bps + a.down_bps;
                double rb = b.up_bps + b.down_bps;
                if (ra != rb) return ra > rb;
                return (a.up_bytes + a.down_bytes) > (b.up_bytes + b.down_bytes);
            };
            if (snap.flows.size() > max_flows) {
                std::partial_sort(snap.flows.begin(),
                                  snap.flows.begin() + static_cast<ptrdiff_t>(max_flows),
                                  snap.flows.end(),
                                  flow_cmp);
                snap.flows.resize(max_flows);
            } else {
                std::sort(snap.flows.begin(), snap.flows.end(), flow_cmp);
            }
        }
    }

    // 3) Enrich clients with eBPF per-MAC byte/rate counters (handles flow-offloaded traffic)
    if (!ebpf_macs.empty()) {
        std::unordered_map<std::string, const EbpfMacCounter*> mac_map;
        mac_map.reserve(ebpf_macs.size() * 2 + 8);
        std::unordered_map<std::string, FlowPrev> next_ebpf_prev;
        next_ebpf_prev.reserve(ebpf_macs.size());

        for (const auto& mc : ebpf_macs) {
            std::string lm = to_lower_ascii(mc.mac);
            if (lm.empty()) continue;
            mac_map[lm] = &mc;
            next_ebpf_prev[lm] = FlowPrev{mc.tx_bytes, mc.rx_bytes, snap.summary.ts_ms};
        }

        for (auto& ce : snap.clients) {
            if (ce.mac.empty()) continue;
            std::string lm = to_lower_ascii(ce.mac);
            auto mit = mac_map.find(lm);
            if (mit == mac_map.end()) continue;
            const EbpfMacCounter* mc = mit->second;

            double e_up_bps = 0.0;
            double e_down_bps = 0.0;
            if (prev_ebpf_macs_io && dt_sec > 0.05) {
                auto pit = prev_ebpf_macs_io->find(lm);
                if (pit != prev_ebpf_macs_io->end()) {
                    uint64_t dup = (mc->tx_bytes >= pit->second.up_bytes) ? (mc->tx_bytes - pit->second.up_bytes) : 0;
                    uint64_t ddn = (mc->rx_bytes >= pit->second.down_bytes) ? (mc->rx_bytes - pit->second.down_bytes) : 0;
                    e_up_bps = static_cast<double>(dup) / dt_sec;
                    e_down_bps = static_cast<double>(ddn) / dt_sec;
                }
            }

            bool upgraded = false;
            if (mc->rx_bytes > ce.down_bytes) {
                ce.down_bytes = mc->rx_bytes;
                upgraded = true;
            }
            if (mc->tx_bytes > ce.up_bytes) {
                ce.up_bytes = mc->tx_bytes;
                upgraded = true;
            }
            if (e_down_bps > ce.down_bps) {
                ce.down_bps = e_down_bps;
                upgraded = true;
            }
            if (e_up_bps > ce.up_bps) {
                ce.up_bps = e_up_bps;
                upgraded = true;
            }
            if (upgraded && ce.attr_quality == "conntrack") {
                ce.attr_quality = "ebpf";
            }
        }

        if (prev_ebpf_macs_io) {
            *prev_ebpf_macs_io = std::move(next_ebpf_prev);
        }
    }

    if (!closed_events.empty() || !ebpf_macs.empty()) {
        std::sort(snap.clients.begin(), snap.clients.end(), [](const ClientEntry& a, const ClientEntry& b) {
            double ra = a.up_bps + a.down_bps;
            double rb = b.up_bps + b.down_bps;
            if (ra != rb) return ra > rb;
            if (a.active_flows != b.active_flows) return a.active_flows > b.active_flows;
            return (a.up_bytes + a.down_bytes) > (b.up_bytes + b.down_bytes);
        });
    }
}

ConntrackSnapshot ConntrackCollector::collect(const FastSnapshot& fast,
                                              const DnsLogCollector& dns,
                                              size_t max_flows) {
    int64_t mono_ms = now_steady_ms();
    int64_t wall_ms = now_wall_ms();

    std::vector<ClashConn> clash_conns;
    double clash_up_bps = 0.0;
    double clash_down_bps = 0.0;
    bool clash_connected = false;
    std::string clash_host;
    uint16_t clash_port = 0;
    std::vector<TunnelEndpoint> tunnel_endpoints;
    double dt_sec = 0.0;

    std::lock_guard<std::mutex> lk(mu_);
    const auto& identities = load_client_identities_locked(mono_ms);
    refresh_tunnel_endpoints_locked(mono_ms);
    tunnel_endpoints = known_tunnel_endpoints_;
    fetch_clash_connections_locked(mono_ms, clash_conns, clash_up_bps, clash_down_bps);
    const bool clash_monitor_enabled = cfg_clash_monitor_enabled_;
    if (clash_monitor_enabled) {
        clash_host = clash_host_;
        clash_port = clash_port_;
    }
    clash_connected = clash_monitor_enabled &&
                      last_clash_ok_ms_ > 0 &&
                      mono_ms >= clash_fail_until_ms_ &&
                      (mono_ms - last_clash_ok_ms_) < 15000;

    if (prev_ct_ts_ms_ > 0 && mono_ms > prev_ct_ts_ms_) {
        dt_sec = static_cast<double>(mono_ms - prev_ct_ts_ms_) / 1000.0;
    }
    prev_ct_ts_ms_ = mono_ms;

    std::vector<ClosedFlowEvent> closed_events;
    bool nl_active = false;
    uint64_t nl_events = 0;
    if (ctnetlink_) {
        nl_active = ctnetlink_->active();
        nl_events = ctnetlink_->events_received();
        if (nl_active) {
            closed_events = ctnetlink_->drain_recent_closed(wall_ms);
        }
    }

    std::unordered_map<std::string, FlowPrev> prev_snapshot;
    if (!closed_events.empty()) {
        prev_snapshot = prev_flows_;
    }

    std::vector<EbpfMacCounter> ebpf_macs;
    std::vector<EbpfSniEntry> ebpf_snis;
    bool ebpf_active = false;
    if (ebpf_) {
        if (!ebpf_->available()) ebpf_->maybe_probe();
        ebpf_active = ebpf_->available();
        if (ebpf_active) {
            ebpf_macs = ebpf_->read_mac_counters();
            ebpf_snis = ebpf_->read_sni_entries();
        }
    }

    std::string ct_raw_buf;
    if (auto ct_raw = read_file_to_string("/proc/net/nf_conntrack", 16 * 1024 * 1024)) {
        ct_raw_buf = std::move(*ct_raw);
    }

    auto snap = collect_with_inputs(
        ct_raw_buf, fast, dns, identities, tunnel_endpoints, clash_conns,
        clash_connected, clash_host, clash_port, clash_up_bps, clash_down_bps,
        wall_ms, mono_ms, dt_sec, &prev_flows_, max_flows);

    snap.summary.clash_monitor_enabled = clash_monitor_enabled;
    snap.summary.ctnetlink_active = nl_active;
    snap.summary.ctnetlink_events = nl_events;
    snap.summary.ebpf_active = ebpf_active;

    if (!closed_events.empty() || !ebpf_macs.empty() || !ebpf_snis.empty()) {
        merge_netlink_and_ebpf(snap, fast, dns, identities, tunnel_endpoints,
                               closed_events, ebpf_macs, ebpf_snis, dt_sec,
                               closed_events.empty() ? nullptr : &prev_snapshot,
                               &prev_ebpf_macs_, max_flows);
    }
    return snap;
}

void ConntrackCollector::write_conntrack_json(JsonWriter& w, const ConntrackSnapshot& snap) {
    w.begin_object();
    w.kv_int("schema_version", 2);

    w.key("summary");
    w.begin_object();
    w.kv_int("timestamp_ms", snap.summary.ts_ms);
    w.kv_uint("total_flows", snap.summary.total_flows);
    w.kv_uint("tcp_flows", snap.summary.tcp_flows);
    w.kv_uint("udp_flows", snap.summary.udp_flows);
    w.kv_uint("other_flows", snap.summary.other_flows);
    w.kv_uint("offloaded_flows", snap.summary.offloaded_flows);
    w.kv_uint("mgmt_flows", snap.summary.mgmt_flows);
    w.kv_uint("ext_dns53_flows", snap.summary.ext_dns53_flows);
    w.kv_uint("dot_doh_flows", snap.summary.dot_doh_flows);
    w.kv_bool("acct_enabled", snap.summary.acct_enabled);
    w.kv_bool("ctnetlink_active", snap.summary.ctnetlink_active);
    w.kv_uint("ctnetlink_events", snap.summary.ctnetlink_events);
    w.kv_bool("ebpf_active", snap.summary.ebpf_active);
    w.kv_bool("clash_monitor_enabled", snap.summary.clash_monitor_enabled);
    w.kv_bool("monitoring_enabled", snap.summary.clash_monitor_enabled);
    w.kv_bool("clash_connected", snap.summary.clash_connected);
    w.kv_string("clash_api_host", snap.summary.clash_api_host);
    w.kv_uint("clash_api_port", snap.summary.clash_api_port);
    w.kv_double("clash_up_bps", snap.summary.clash_up_bps, 1);
    w.kv_double("clash_down_bps", snap.summary.clash_down_bps, 1);
    w.kv_uint("clash_conns_count", snap.summary.clash_conns_count);
    w.kv_double("wan_transit_rx_bps", snap.summary.wan_transit_rx_bps, 1);
    w.kv_double("wan_transit_tx_bps", snap.summary.wan_transit_tx_bps, 1);
    w.kv_uint("wan_transit_rx_bytes", snap.summary.wan_transit_rx_bytes);
    w.kv_uint("wan_transit_tx_bytes", snap.summary.wan_transit_tx_bytes);
    w.kv_double("service_tunnel_rx_bps", snap.summary.service_tunnel_rx_bps, 1);
    w.kv_double("service_tunnel_tx_bps", snap.summary.service_tunnel_tx_bps, 1);
    w.kv_uint("service_tunnel_rx_bytes", snap.summary.service_tunnel_rx_bytes);
    w.kv_uint("service_tunnel_tx_bytes", snap.summary.service_tunnel_tx_bytes);
    w.end_object();

    w.key("clients");
    w.begin_array();
    for (const auto& c : snap.clients) {
        w.begin_object();
        w.kv_string("ip", c.ip);
        w.kv_string("mac", c.mac);
        w.kv_string("name", c.name);
        w.kv_string("dev", c.dev);
        w.kv_string("entity_type", c.entity_type);
        w.kv_bool("online", c.online);
        w.kv_bool("is_router", c.is_router);
        w.kv_uint("active_flows", c.active_flows);
        w.kv_uint("up_bytes", c.up_bytes);
        w.kv_uint("down_bytes", c.down_bytes);
        w.kv_double("up_bps", c.up_bps, 1);
        w.kv_double("down_bps", c.down_bps, 1);
        w.kv_string("attr_quality", c.attr_quality);
        w.key("top_domains");
        w.begin_array();
        for (const auto& d : c.top_domains) w.value_string(d);
        w.end_array();
        w.end_object();
    }
    w.end_array();

    w.key("connections");
    w.begin_array();
    for (const auto& f : snap.flows) {
        w.begin_object();
        w.kv_string("id", f.id);
        w.kv_string("l3", f.l3);
        w.kv_string("proto", f.proto);
        w.kv_string("state", f.state);
        w.kv_uint("timeout", f.timeout_sec);
        w.kv_string("orig_src", f.orig_src);
        w.kv_string("orig_dst", f.orig_dst);
        w.kv_uint("orig_sport", f.orig_sport);
        w.kv_uint("orig_dport", f.orig_dport);
        w.kv_string("reply_src", f.reply_src);
        w.kv_string("reply_dst", f.reply_dst);
        w.kv_string("client_ip", f.client_ip);
        w.kv_string("client_name", f.client_name);
        w.kv_string("remote_ip", f.remote_ip);
        w.kv_uint("remote_port", f.remote_port);
        w.kv_string("egress_dev", f.egress_dev);
        w.kv_uint("up_bytes", f.up_bytes);
        w.kv_uint("down_bytes", f.down_bytes);
        w.kv_uint("up_packets", f.up_packets);
        w.kv_uint("down_packets", f.down_packets);
        w.kv_double("up_bps", f.up_bps, 1);
        w.kv_double("down_bps", f.down_bps, 1);
        w.kv_uint("mark", f.mark);
        w.kv_bool("assured", f.assured);
        w.kv_bool("unreplied", f.unreplied);
        w.kv_bool("offloaded", f.offloaded);
        w.kv_bool("is_management", f.is_management);
        w.kv_bool("is_local_service", f.is_local_service);
        w.kv_bool("is_underlay", f.is_underlay);
        w.kv_string("underlay_for", f.underlay_for);
        w.kv_bool("is_ext_dns53", f.is_ext_dns53);
        w.kv_bool("is_dot_doh", f.is_dot_doh);
        w.kv_bool("is_router_dns", f.is_router_dns);
        w.kv_bool("is_clash_proxied", f.is_clash_proxied);
        w.kv_string("domain", f.domain);
        w.kv_string("service", f.service_name);
        w.kv_string("clash_id", f.clash_id);
        w.kv_string("clash_chain", f.clash_chain);
        w.kv_string("proxy_chain", f.proxy_chain);
        w.kv_string("clash_rule", f.clash_rule);
        w.kv_string("clash_process", f.clash_process);
        w.kv_string("attr_source", f.attr_source);
        w.kv_string("attr_quality", f.attr_quality);
        w.end_object();
    }
    w.end_array();

    w.end_object();
}

}  // namespace sm
