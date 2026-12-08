#include "proc_net.hpp"

#include <arpa/inet.h>
#include <dirent.h>
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <cctype>
#include <charconv>
#include <cstring>

namespace sm {

namespace {

bool path_exists(const std::string& p) {
    struct stat st{};
    return ::lstat(p.c_str(), &st) == 0;
}

std::string read_symlink_basename(const std::string& p) {
    char buf[512];
    ssize_t n = ::readlink(p.c_str(), buf, sizeof(buf) - 1);
    if (n <= 0) return {};
    buf[n] = '\0';
    std::string_view sv(buf, static_cast<size_t>(n));
    size_t sl = sv.rfind('/');
    if (sl != std::string_view::npos) sv.remove_prefix(sl + 1);
    return std::string(sv);
}

bool starts_with(std::string_view sv, std::string_view pfx) {
    return sv.size() >= pfx.size() && sv.substr(0, pfx.size()) == pfx;
}

bool parse_hex_u32(std::string_view sv, uint32_t& out) noexcept {
    if (sv.empty() || sv.size() > 8) return false;
    uint32_t v = 0;
    auto [ptr, ec] = std::from_chars(sv.data(), sv.data() + sv.size(), v, 16);
    if (ec != std::errc{} || ptr != sv.data() + sv.size()) return false;
    out = v;
    return true;
}

bool is_valid_ifname(std::string_view name) {
    if (name.empty() || name.size() > 32) return false;
    for (char c : name) {
        if (!std::isalnum(static_cast<unsigned char>(c)) && c != '_' && c != '-' && c != '.' && c != '@') {
            return false;
        }
    }
    return true;
}

std::string classify_iface_kind(std::string_view ifname,
                                bool is_bridge,
                                bool is_wifi,
                                bool is_dsa_conduit,
                                bool is_default_gw,
                                std::string_view master) {
    if (is_bridge) return "bridge";
    if (is_wifi) return "wifi_ap";
    if (is_dsa_conduit) return "virtual";
    std::string fn = to_lower_ascii(ifname);
    if (starts_with(fn, "wg") || starts_with(fn, "awg") || starts_with(fn, "warp") ||
        starts_with(fn, "amnezia") || starts_with(fn, "tun") || starts_with(fn, "tap") ||
        starts_with(fn, "sing") || starts_with(fn, "xray") || starts_with(fn, "ovpn") ||
        starts_with(fn, "tailscale") || starts_with(fn, "zt")) {
        return "vpn";
    }
    if (starts_with(fn, "pppoe") || starts_with(fn, "wan") || is_default_gw) {
        return "wan";
    }
    if (!master.empty()) {
        return "lan_port";
    }
    return "virtual";
}

std::string compute_iface_role(std::string_view kind, bool is_dsa_conduit) {
    if (is_dsa_conduit) return "dsa_conduit";
    if (kind == "bridge") return "bridge";
    if (kind == "wifi_ap") return "wifi_ap";
    if (kind == "wan") return "wan";
    if (kind == "vpn") return "vpn_uplink";
    if (kind == "lan_port") return "lan_port";
    return "virtual";
}

int role_sort_weight(std::string_view role, bool is_gw) {
    if (role == "wan" || is_gw) return 0;
    if (role == "vpn_uplink" || role == "vpn_server") return 1;
    if (role == "bridge") return 2;
    if (role == "wifi_ap") return 3;
    if (role == "lan_port") return 4;
    if (role == "dsa_conduit") return 6;
    return 5;
}

void detect_flow_offloading(bool& sw_out, bool& hw_out) {
    sw_out = false;
    hw_out = false;
    auto fw = read_file_to_string("/etc/config/firewall", 131072);
    if (!fw) return;
    size_t pos = 0;
    while (pos < fw->size()) {
        size_t eol = fw->find('\n', pos);
        if (eol == std::string::npos) eol = fw->size();
        std::string_view line = trim_sv(std::string_view(*fw).substr(pos, eol - pos));
        pos = eol + 1;
        if (line.empty() || line[0] == '#') continue;
        if (line.find("flow_offloading_hw") != std::string_view::npos &&
            (line.find("'1'") != std::string_view::npos || line.find("\"1\"") != std::string_view::npos ||
             line.find(" 1") != std::string_view::npos)) {
            hw_out = true;
            sw_out = true;
        } else if (line.find("flow_offloading") != std::string_view::npos &&
                   line.find("flow_offloading_hw") == std::string_view::npos &&
                   (line.find("'1'") != std::string_view::npos || line.find("\"1\"") != std::string_view::npos ||
                    line.find(" 1") != std::string_view::npos)) {
            sw_out = true;
        }
    }
}

std::string parse_openwrt_version() {
    auto rel = read_file_to_string("/etc/openwrt_release", 8192);
    if (!rel) return {};
    size_t pos = 0;
    while (pos < rel->size()) {
        size_t eol = rel->find('\n', pos);
        if (eol == std::string::npos) eol = rel->size();
        std::string_view line = trim_sv(std::string_view(*rel).substr(pos, eol - pos));
        pos = eol + 1;
        if (starts_with(line, "DISTRIB_DESCRIPTION=")) {
            line.remove_prefix(20);
            if (line.size() >= 2 && (line.front() == '\'' || line.front() == '"') &&
                line.back() == line.front()) {
                line = line.substr(1, line.size() - 2);
            }
            return std::string(line);
        }
    }
    return {};
}

}  // namespace

ProcNetCollector::ProcNetCollector(size_t ring_capacity) : ring_capacity_(ring_capacity) {}

bool ProcNetCollector::parse_proc_stat_cpu(std::string_view content, uint64_t& total_out, uint64_t& idle_out) {
    size_t eol = content.find('\n');
    std::string_view line = (eol == std::string_view::npos) ? content : content.substr(0, eol);
    if (!starts_with(line, "cpu")) return false;
    size_t i = 3;
    while (i < line.size() && (line[i] == ' ' || line[i] == '\t')) ++i;
    uint64_t vals[10]{};
    int count = 0;
    while (i < line.size() && count < 10) {
        size_t j = i;
        while (j < line.size() && line[j] >= '0' && line[j] <= '9') ++j;
        if (j > i) {
            auto v = parse_u64(line.substr(i, j - i));
            if (v) vals[count++] = *v;
        }
        i = j;
        while (i < line.size() && (line[i] == ' ' || line[i] == '\t')) ++i;
    }
    if (count < 4) return false;
    uint64_t sum = 0;
    for (int k = 0; k < count; ++k) sum += vals[k];
    uint64_t idle = vals[3] + (count > 4 ? vals[4] : 0);
    total_out = sum;
    idle_out = idle;
    return true;
}

void ProcNetCollector::parse_proc_meminfo(std::string_view content, uint64_t& total_kb, uint64_t& avail_kb, double& used_pct) {
    total_kb = 0;
    avail_kb = 0;
    uint64_t mem_free = 0;
    uint64_t buffers = 0;
    uint64_t cached = 0;
    bool has_avail = false;

    size_t pos = 0;
    while (pos < content.size()) {
        size_t eol = content.find('\n', pos);
        if (eol == std::string_view::npos) eol = content.size();
        std::string_view line = content.substr(pos, eol - pos);
        pos = eol + 1;

        size_t colon = line.find(':');
        if (colon == std::string_view::npos) continue;
        std::string_view key = line.substr(0, colon);
        std::string_view rest = trim_sv(line.substr(colon + 1));
        size_t sp = rest.find(' ');
        if (sp != std::string_view::npos) rest = rest.substr(0, sp);
        auto val = parse_u64(rest);
        if (!val) continue;

        if (key == "MemTotal") total_kb = *val;
        else if (key == "MemAvailable") {
            avail_kb = *val;
            has_avail = true;
        } else if (key == "MemFree") mem_free = *val;
        else if (key == "Buffers") buffers = *val;
        else if (key == "Cached") cached = *val;
    }

    if (!has_avail) avail_kb = mem_free + buffers + cached;
    if (avail_kb > total_kb) avail_kb = total_kb;
    if (total_kb > 0) {
        used_pct = static_cast<double>(total_kb - avail_kb) * 100.0 / static_cast<double>(total_kb);
    } else {
        used_pct = 0.0;
    }
}

std::unordered_set<std::string> ProcNetCollector::parse_proc_net_route_gws(std::string_view content) {
    std::unordered_set<std::string> gws;
    size_t pos = 0;
    bool first = true;
    while (pos < content.size()) {
        size_t eol = content.find('\n', pos);
        if (eol == std::string_view::npos) eol = content.size();
        std::string_view line = trim_sv(content.substr(pos, eol - pos));
        pos = eol + 1;
        if (first) {
            first = false;
            continue;
        }
        if (line.empty()) continue;
        // Columns: Iface Destination Gateway Flags RefCnt Use Metric Mask ...
        std::string_view cols[8];
        int ncol = 0;
        size_t p = 0;
        while (p < line.size() && ncol < 8) {
            while (p < line.size() && (line[p] == ' ' || line[p] == '\t')) ++p;
            if (p >= line.size()) break;
            size_t q = p;
            while (q < line.size() && line[q] != ' ' && line[q] != '\t') ++q;
            cols[ncol++] = line.substr(p, q - p);
            p = q;
        }
        if (ncol >= 8 && cols[1] == "00000000" && cols[7] == "00000000") {
            gws.emplace(cols[0]);
        }
    }
    return gws;
}

std::vector<Ipv4Subnet> ProcNetCollector::parse_proc_net_route_subnets(std::string_view content) {
    std::vector<Ipv4Subnet> subnets;
    size_t pos = 0;
    bool first = true;
    while (pos < content.size()) {
        size_t eol = content.find('\n', pos);
        if (eol == std::string_view::npos) eol = content.size();
        std::string_view line = trim_sv(content.substr(pos, eol - pos));
        pos = eol + 1;
        if (first) {
            first = false;
            continue;
        }
        if (line.empty()) continue;
        // Columns: Iface Destination Gateway Flags RefCnt Use Metric Mask ...
        std::string_view cols[8];
        int ncol = 0;
        size_t p = 0;
        while (p < line.size() && ncol < 8) {
            while (p < line.size() && (line[p] == ' ' || line[p] == '\t')) ++p;
            if (p >= line.size()) break;
            size_t q = p;
            while (q < line.size() && line[q] != ' ' && line[q] != '\t') ++q;
            cols[ncol++] = line.substr(p, q - p);
            p = q;
        }
        if (ncol >= 8 && cols[0] != "lo" && is_valid_ifname(cols[0]) &&
            cols[2] == "00000000" && cols[7] != "00000000") {
            uint32_t net_be = 0;
            uint32_t mask_be = 0;
            if (parse_hex_u32(cols[1], net_be) && parse_hex_u32(cols[7], mask_be) && mask_be != 0) {
                subnets.push_back(Ipv4Subnet{net_be & mask_be, mask_be, std::string(cols[0])});
            }
        }
    }
    return subnets;
}

std::optional<std::string> ProcNetCollector::match_subnet_iface(
    std::string_view ip, const std::vector<Ipv4Subnet>& subnets) {
    if (ip.empty() || ip.size() > 15 || ip.find(':') != std::string_view::npos || subnets.empty()) {
        return std::nullopt;
    }
    char buf[16];
    std::memcpy(buf, ip.data(), ip.size());
    buf[ip.size()] = '\0';
    struct in_addr addr {};
    if (::inet_pton(AF_INET, buf, &addr) != 1) return std::nullopt;

    std::optional<std::string> best;
    uint32_t best_mask = 0;
    for (const auto& sub : subnets) {
        if (sub.mask_be == 0) continue;
        if ((addr.s_addr & sub.mask_be) == (sub.net_be & sub.mask_be)) {
            uint32_t mh = ntohl(sub.mask_be);
            if (!best || mh >= best_mask) {
                best = sub.ifname;
                best_mask = mh;
            }
        }
    }
    return best;
}

std::unordered_set<std::string> ProcNetCollector::parse_proc_fib_trie_local(std::string_view content) {
    std::unordered_set<std::string> ips;
    std::string last_ip;
    size_t pos = 0;
    while (pos < content.size()) {
        size_t eol = content.find('\n', pos);
        if (eol == std::string_view::npos) eol = content.size();
        std::string_view line = trim_sv(content.substr(pos, eol - pos));
        pos = eol + 1;

        if (starts_with(line, "|-- ")) {
            std::string_view cand = trim_sv(line.substr(4));
            if (cand.find('/') == std::string_view::npos && is_valid_ipv4(cand)) {
                last_ip = std::string(cand);
            } else {
                last_ip.clear();
            }
        } else if (!last_ip.empty() && line.find("/32 host LOCAL") != std::string_view::npos) {
            ips.insert(last_ip);
        }
    }
    return ips;
}

std::unordered_set<std::string> ProcNetCollector::parse_proc_if_inet6(std::string_view content) {
    std::unordered_set<std::string> ips;
    size_t pos = 0;
    while (pos < content.size()) {
        size_t eol = content.find('\n', pos);
        if (eol == std::string_view::npos) eol = content.size();
        std::string_view line = trim_sv(content.substr(pos, eol - pos));
        pos = eol + 1;
        if (line.size() < 32) continue;
        std::string_view hex = line.substr(0, 32);
        struct in6_addr addr{};
        bool ok = true;
        for (int i = 0; i < 16; ++i) {
            auto hex_val = [](char c) -> int {
                if (c >= '0' && c <= '9') return c - '0';
                if (c >= 'a' && c <= 'f') return c - 'a' + 10;
                if (c >= 'A' && c <= 'F') return c - 'A' + 10;
                return -1;
            };
            int hi = hex_val(hex[static_cast<size_t>(i * 2)]);
            int lo = hex_val(hex[static_cast<size_t>(i * 2 + 1)]);
            if (hi < 0 || lo < 0) {
                ok = false;
                break;
            }
            addr.s6_addr[i] = static_cast<uint8_t>((hi << 4) | lo);
        }
        if (!ok) continue;
        char buf[INET6_ADDRSTRLEN]{};
        if (::inet_ntop(AF_INET6, &addr, buf, sizeof(buf))) {
            ips.emplace(buf);
        }
    }
    return ips;
}

void ProcNetCollector::refresh_static_meta_locked() {
    auto hn = read_trimmed_opt("/proc/sys/kernel/hostname");
    if (hn && !hn->empty()) cached_hostname_ = *hn;

    if (!immutable_meta_loaded_) {
        immutable_meta_loaded_ = true;
        auto mdl = read_trimmed_opt("/tmp/sysinfo/model");
        if (mdl && !mdl->empty()) {
            cached_model_ = *mdl;
        } else {
            auto dt = read_trimmed_opt("/proc/device-tree/model");
            if (dt && !dt->empty()) {
                while (!dt->empty() && dt->back() == '\0') dt->pop_back();
                cached_model_ = *dt;
            }
        }

        auto ver = parse_openwrt_version();
        if (!ver.empty()) cached_version_ = std::move(ver);
    }

    detect_flow_offloading(cached_flow_offloading_, cached_flow_offloading_hw_);

    static_ifaces_.clear();
    dsa_conduits_.clear();

    DIR* dir = ::opendir("/sys/class/net");
    if (dir) {
        struct dirent* ent = nullptr;
        while ((ent = ::readdir(dir)) != nullptr) {
            if (ent->d_name[0] == '.') continue;
            std::string ifname(ent->d_name);
            if (!is_valid_ifname(ifname)) continue;

            StaticIfaceMeta m;
            std::string base = "/sys/class/net/" + ifname;
            m.is_bridge = path_exists(base + "/bridge");
            m.is_wifi = path_exists(base + "/phy80211") || path_exists(base + "/wireless");
            m.master = read_symlink_basename(base + "/master");
            if (auto mac = read_trimmed_opt(base + "/address")) {
                m.mac = *mac;
            }
            if (path_exists(base + "/dsa")) {
                // On OpenWrt DSA devices, the master CPU conduit is often named in /dsa or eth0/eth1 with lower_ links
                dsa_conduits_.insert(ifname);
            }
            // Check lower_* DSA slave links pointing to eth* conduit
            DIR* idir = ::opendir(base.c_str());
            if (idir) {
                struct dirent* sub = nullptr;
                while ((sub = ::readdir(idir)) != nullptr) {
                    if (std::strncmp(sub->d_name, "lower_", 6) == 0 && path_exists(base + "/dsa")) {
                        dsa_conduits_.insert(sub->d_name + 6);
                    }
                }
                ::closedir(idir);
            }
            static_ifaces_[ifname] = std::move(m);
        }
        ::closedir(dir);
    }

    // Refine DSA conduit detection: if eth0/eth1 has DSA lower slaves pointing up to it (e.g. lan1/upper_eth0? Check upper_*)
    for (auto& [ifname, meta] : static_ifaces_) {
        if (dsa_conduits_.count(ifname)) {
            // Note: in sysfs, DSA ports like lan1/wan have /sys/class/net/lan1/dsa, and lower_eth0 or /sys/class/net/eth0/dsa/tagging
            if (path_exists("/sys/class/net/" + ifname + "/dsa/tagging")) {
                meta.is_dsa_conduit = true;
            }
        }
        std::string base = "/sys/class/net/" + ifname;
        if (ifname.rfind("eth", 0) == 0 && path_exists(base + "/dsa")) {
            meta.is_dsa_conduit = true;
        }
    }

    cached_gw_devs_.clear();
    cached_route_subnets_.clear();
    if (auto rt = read_file_to_string("/proc/net/route", 65536)) {
        cached_gw_devs_ = parse_proc_net_route_gws(*rt);
        cached_route_subnets_ = parse_proc_net_route_subnets(*rt);
    }
    cached_local_ips_.clear();
    if (auto fib = read_file_to_string("/proc/net/fib_trie", 262144)) {
        cached_local_ips_ = parse_proc_fib_trie_local(*fib);
    }
    if (auto v6 = read_file_to_string("/proc/net/if_inet6", 65536)) {
        auto s6 = parse_proc_if_inet6(*v6);
        cached_local_ips_.insert(s6.begin(), s6.end());
    }
    cached_local_ips_.insert("127.0.0.1");
    cached_local_ips_.insert("::1");
}

FastSnapshot ProcNetCollector::collect_fast(bool force_static_refresh, bool idle_mode) {
    FastSnapshot snap;
    snap.ts_ms = now_wall_ms();
    int64_t mono_ms = now_steady_ms();

    std::lock_guard<std::mutex> lk(mu_);

    if (!idle_mode && (force_static_refresh || last_static_refresh_ms_ == 0 || (mono_ms - last_static_refresh_ms_) >= 5000)) {
        refresh_static_meta_locked();
        last_static_refresh_ms_ = mono_ms;
    }

    double dt_sec = 0.0;
    bool had_prev = (prev_ts_ms_ > 0 && !prev_ifaces_.empty());
    if (prev_ts_ms_ > 0 && mono_ms > prev_ts_ms_) {
        dt_sec = static_cast<double>(mono_ms - prev_ts_ms_) / 1000.0;
    }
    const bool short_dt = (had_prev && dt_sec < 0.05);
    if (!short_dt) {
        prev_ts_ms_ = mono_ms;
    }
    snap.dt_sec = dt_sec;

    if (!had_prev) {
        rate_cache_ = CollectorRateCache{};
    }

    snap.router.hostname = cached_hostname_;
    snap.router.model = cached_model_;
    snap.router.openwrt_version = cached_version_;
    snap.router.flow_offloading = cached_flow_offloading_;
    snap.router.flow_offloading_hw = cached_flow_offloading_hw_;

    // CPU (total + per-core breakdown)
    if (short_dt) {
        if (rate_cache_.has_cpu_pct) {
            snap.router.cpu_pct = rate_cache_.cpu_pct;
        }
        if (rate_cache_.has_cpu_breakdown) {
            snap.data_plane.cpu = rate_cache_.cpu_breakdown;
        }
    } else {
        if (auto stat_s = read_file_to_string("/proc/stat", 32768)) {
            CpuTickSnapshot cur_total;
            std::vector<CpuTickSnapshot> cur_cores;
            if (parse_proc_stat_detailed(*stat_s, cur_total, cur_cores)) {
                CpuBreakdown bd = compute_cpu_breakdown(prev_cpu_total_, prev_cpu_cores_, cur_total, cur_cores);
                if (prev_cpu_total_.valid && cur_total.total > prev_cpu_total_.total) {
                    snap.router.cpu_pct = bd.busy_pct;
                    rate_cache_.cpu_pct = bd.busy_pct;
                    rate_cache_.has_cpu_pct = true;
                }
                rate_cache_.cpu_breakdown = bd;
                rate_cache_.has_cpu_breakdown = true;
                snap.data_plane.cpu = std::move(bd);
                prev_cpu_total_ = cur_total;
                prev_cpu_cores_ = std::move(cur_cores);
            }
        }
    }

    // Softnet (/proc/net/softnet_stat)
    if (short_dt) {
        snap.data_plane.softnet = softnet_tracker_.cached();
    } else {
        if (auto sn_s = read_file_to_string("/proc/net/softnet_stat", 16384)) {
            auto raw = parse_proc_softnet_stat(*sn_s);
            snap.data_plane.softnet = softnet_tracker_.update(raw, dt_sec);
        } else {
            snap.data_plane.softnet = softnet_tracker_.cached();
        }
    }

    // Top network CPU consumers (/proc/<pid>/stat, throttled >= 1000ms, skipped in idle_mode)
    if (!idle_mode && (last_net_proc_scan_ms_ == 0 || (mono_ms - last_net_proc_scan_ms_) >= 1000)) {
        auto samples = scan_proc_net_samples();
        const int ncores = (snap.data_plane.cpu.cores > 0) ? snap.data_plane.cpu.cores : 1;
        net_proc_tracker_.update(samples, mono_ms, ncores);
        last_net_proc_scan_ms_ = mono_ms;
    }
    snap.data_plane.top_net_procs = net_proc_tracker_.cached();
    snap.data_plane.fastpath = cached_fastpath_;
    snap.data_plane.hints = compute_data_plane_hints(snap.data_plane);

    // Memory
    if (auto mem_s = read_file_to_string("/proc/meminfo", 16384)) {
        parse_proc_meminfo(*mem_s, snap.router.mem_total_kb, snap.router.mem_avail_kb, snap.router.mem_used_pct);
    }

    // Uptime
    if (auto up_s = read_trimmed_opt("/proc/uptime")) {
        size_t sp = up_s->find(' ');
        std::string_view first = (sp == std::string_view::npos) ? *up_s : std::string_view(*up_s).substr(0, sp);
        if (auto f = parse_f64(first)) {
            snap.router.uptime = static_cast<uint64_t>(*f > 0 ? *f : 0);
        }
    }

    // Loadavg
    if (auto la_s = read_trimmed_opt("/proc/loadavg")) {
        // Take first 3 tokens
        int spaces = 0;
        size_t cut = la_s->size();
        for (size_t i = 0; i < la_s->size(); ++i) {
            if ((*la_s)[i] == ' ') {
                ++spaces;
                if (spaces == 3) {
                    cut = i;
                    break;
                }
            }
        }
        snap.router.load = la_s->substr(0, cut);
    }

    // Conntrack sysctl
    if (auto c = read_trimmed_opt("/proc/sys/net/netfilter/nf_conntrack_count")) {
        if (auto v = parse_u64(*c)) snap.router.conntrack_count = *v;
    }
    if (!idle_mode) {
        if (auto m = read_trimmed_opt("/proc/sys/net/netfilter/nf_conntrack_max")) {
            if (auto v = parse_u64(*m)) snap.router.conntrack_max = *v;
        }
        if (auto a = read_trimmed_opt("/proc/sys/net/netfilter/nf_conntrack_acct")) {
            if (auto v = parse_i64(*a)) snap.router.nf_conntrack_acct = static_cast<int>(*v);
        }

        // Copy 5s-cached local IPs from refresh_static_meta_locked()
        snap.local_ips = cached_local_ips_;
    }

    // Parse /proc/net/dev
    std::unordered_map<std::string, PrevIface> next_prev;
    std::unordered_map<std::string, CachedIfaceRates> next_rates;
    if (auto dev_s = read_file_to_string("/proc/net/dev", 131072)) {
        size_t pos = 0;
        int lineno = 0;
        while (pos < dev_s->size()) {
            size_t eol = dev_s->find('\n', pos);
            if (eol == std::string::npos) eol = dev_s->size();
            std::string_view line = std::string_view(*dev_s).substr(pos, eol - pos);
            pos = eol + 1;
            if (lineno++ < 2) continue;

            size_t colon = line.find(':');
            if (colon == std::string_view::npos) continue;
            std::string_view ifname_sv = trim_sv(line.substr(0, colon));
            if (ifname_sv == "lo" || !is_valid_ifname(ifname_sv)) continue;

            // Parse 16 numeric columns after colon
            uint64_t c[16]{};
            int n = 0;
            std::string_view rest = line.substr(colon + 1);
            size_t p = 0;
            while (p < rest.size() && n < 16) {
                while (p < rest.size() && (rest[p] == ' ' || rest[p] == '\t')) ++p;
                if (p >= rest.size()) break;
                size_t q = p;
                while (q < rest.size() && rest[q] >= '0' && rest[q] <= '9') ++q;
                if (q > p) {
                    if (auto v = parse_u64(rest.substr(p, q - p))) c[n] = *v;
                    ++n;
                }
                p = (q > p) ? q : (p + 1);
            }
            if (n < 12) continue;

            std::string ifname(ifname_sv);
            IfaceFastStats st;
            st.name = ifname;
            st.rx_bytes = c[0];
            st.rx_packets = c[1];
            st.rx_errors = c[2];
            st.rx_drops = c[3];
            st.tx_bytes = c[8];
            st.tx_packets = c[9];
            st.tx_errors = c[10];
            st.tx_drops = c[11];

            uint64_t total_errs = st.rx_errors + st.tx_errors;
            uint64_t total_drops = st.rx_drops + st.tx_drops;

            if (!short_dt) {
                next_prev[ifname] = PrevIface{st.rx_bytes, st.tx_bytes, st.rx_packets, st.tx_packets, total_errs, total_drops};

                auto it_prev = prev_ifaces_.find(ifname);
                if (it_prev != prev_ifaces_.end() && dt_sec >= 0.05) {
                    const auto& pr = it_prev->second;
                    uint64_t drx = (st.rx_bytes >= pr.rx_bytes) ? (st.rx_bytes - pr.rx_bytes) : 0;
                    uint64_t dtx = (st.tx_bytes >= pr.tx_bytes) ? (st.tx_bytes - pr.tx_bytes) : 0;
                    uint64_t drxp = (st.rx_packets >= pr.rx_packets) ? (st.rx_packets - pr.rx_packets) : 0;
                    uint64_t dtxp = (st.tx_packets >= pr.tx_packets) ? (st.tx_packets - pr.tx_packets) : 0;
                    st.err_delta = (total_errs >= pr.total_errs) ? (total_errs - pr.total_errs) : 0;
                    st.drop_delta = (total_drops >= pr.total_drops) ? (total_drops - pr.total_drops) : 0;

                    st.rx_bps = static_cast<double>(drx) / dt_sec;
                    st.tx_bps = static_cast<double>(dtx) / dt_sec;
                    st.rx_pps = static_cast<double>(drxp) / dt_sec;
                    st.tx_pps = static_cast<double>(dtxp) / dt_sec;
                    st.err_rate = static_cast<double>(st.err_delta) / dt_sec;
                    st.drop_rate = static_cast<double>(st.drop_delta) / dt_sec;
                    next_rates[ifname] = CachedIfaceRates{st.rx_bps, st.tx_bps, st.rx_pps, st.tx_pps, st.err_rate, st.drop_rate};
                }
            } else {
                auto rit = rate_cache_.ifaces.find(ifname);
                if (rit != rate_cache_.ifaces.end()) {
                    st.rx_bps = rit->second.rx_bps;
                    st.tx_bps = rit->second.tx_bps;
                    st.rx_pps = rit->second.rx_pps;
                    st.tx_pps = rit->second.tx_pps;
                    st.err_rate = rit->second.err_rate;
                    st.drop_rate = rit->second.drop_rate;
                }
            }

            if (!idle_mode) {
                if (auto op = read_trimmed_opt("/sys/class/net/" + ifname + "/operstate")) {
                    if (!op->empty()) st.state = *op;
                }
            }

            auto mit = static_ifaces_.find(ifname);
            bool is_bridge = (mit != static_ifaces_.end()) ? mit->second.is_bridge : false;
            bool is_wifi = (mit != static_ifaces_.end()) ? mit->second.is_wifi : false;
            bool is_conduit = (mit != static_ifaces_.end()) ? mit->second.is_dsa_conduit : false;
            if (mit != static_ifaces_.end()) {
                st.master = mit->second.master;
                st.mac = mit->second.mac;
            }
            st.is_dsa_conduit = is_conduit;
            st.is_default_gw = (cached_gw_devs_.count(ifname) > 0);
            st.kind = classify_iface_kind(ifname, is_bridge, is_wifi, is_conduit, st.is_default_gw, st.master);
            st.role = compute_iface_role(st.kind, is_conduit);

            if (!idle_mode) {
                if (st.role == "wan") {
                    snap.wan_ifaces.insert(ifname);
                } else if (st.role == "vpn_uplink" || st.role == "vpn_server") {
                    snap.vpn_ifaces.insert(ifname);
                }
            }

            snap.interfaces.push_back(std::move(st));
        }
    }

    if (!short_dt) {
        if (!next_prev.empty()) {
            prev_ifaces_ = std::move(next_prev);
        }
        rate_cache_.ifaces = std::move(next_rates);
    }

    if (!idle_mode && !cached_route_subnets_.empty()) {
        std::unordered_map<std::string, std::string_view> kind_by_name;
        kind_by_name.reserve(snap.interfaces.size());
        for (const auto& iface : snap.interfaces) {
            kind_by_name.emplace(iface.name, iface.kind);
        }
        for (const auto& sub : cached_route_subnets_) {
            auto kit = kind_by_name.find(sub.ifname);
            if (kit == kind_by_name.end()) continue;
            if (kit->second == "bridge" || kit->second == "lan_port" || kit->second == "wifi_ap") {
                snap.lan_subnets.push_back(sub);
            } else if (kit->second == "vpn") {
                snap.vpn_subnets.push_back(sub);
            } else if (kit->second == "wan") {
                snap.wan_subnets.push_back(sub);
            }
        }
    }

    std::sort(snap.interfaces.begin(), snap.interfaces.end(), [](const IfaceFastStats& a, const IfaceFastStats& b) {
        int wa = role_sort_weight(a.role, a.is_default_gw);
        int wb = role_sort_weight(b.role, b.is_default_gw);
        if (wa != wb) return wa < wb;
        double ta = a.rx_bps + a.tx_bps;
        double tb = b.rx_bps + b.tx_bps;
        if (ta != tb) return ta > tb;
        return a.name < b.name;
    });

    // Primary WAN interface (first active default-gw or wan interface)
    for (const auto& iface : snap.interfaces) {
        if (iface.is_dsa_conduit) continue;
        if (iface.is_default_gw || iface.role == "wan") {
            if (snap.wan_iface.empty()) {
                snap.wan_iface = iface.name;
                snap.wan_rx_bps = iface.rx_bps;
                snap.wan_tx_bps = iface.tx_bps;
            }
        } else if (iface.role == "vpn_uplink" || iface.role == "vpn_server") {
            snap.service_rx_bps += iface.rx_bps;
            snap.service_tx_bps += iface.tx_bps;
        }
    }
    if (snap.wan_iface.empty() && !snap.interfaces.empty()) {
        for (const auto& iface : snap.interfaces) {
            if (!iface.is_dsa_conduit && iface.role != "bridge") {
                snap.wan_iface = iface.name;
                snap.wan_rx_bps = iface.rx_bps;
                snap.wan_tx_bps = iface.tx_bps;
                break;
            }
        }
    }

    if (had_prev && (dt_sec >= 0.05 || (dt_sec > 0.02 && ring_.empty()))) {
        FastRingSample sample;
        sample.ts_ms = snap.ts_ms;
        sample.cpu_pct = snap.router.cpu_pct;
        sample.mem_used_pct = snap.router.mem_used_pct;
        sample.conntrack_count = snap.router.conntrack_count;
        sample.wan_rx_bps = snap.wan_rx_bps;
        sample.wan_tx_bps = snap.wan_tx_bps;
        sample.ifaces.reserve(std::min<size_t>(snap.interfaces.size(), 16));
        for (const auto& iface : snap.interfaces) {
            if (iface.is_dsa_conduit) continue;
            sample.ifaces.push_back({iface.name, {iface.rx_bps, iface.tx_bps}});
            if (sample.ifaces.size() >= 16) break;
        }
        ring_.push_back(std::move(sample));
        while (ring_.size() > ring_capacity_) {
            ring_.pop_front();
        }
    }

    return snap;
}

std::vector<FastRingSample> ProcNetCollector::get_ring() const {
    std::lock_guard<std::mutex> lk(mu_);
    return {ring_.begin(), ring_.end()};
}

void ProcNetCollector::set_fastpath_stats(FastPathStats fp) {
    std::lock_guard<std::mutex> lk(mu_);
    cached_fastpath_ = std::move(fp);
}

void ProcNetCollector::write_fast_json(JsonWriter& w, const FastSnapshot& snap,
                                       bool include_ring,
                                       const std::vector<FastRingSample>* ring) {
    w.begin_object();
    w.kv_int("timestamp_ms", snap.ts_ms);
    w.kv_string("wan_iface", snap.wan_iface);
    w.kv_double("wan_rx_bps", snap.wan_rx_bps, 1);
    w.kv_double("wan_tx_bps", snap.wan_tx_bps, 1);
    w.kv_double("service_rx_bps", snap.service_rx_bps, 1);
    w.kv_double("service_tx_bps", snap.service_tx_bps, 1);

    w.key("router");
    w.begin_object();
    w.kv_string("hostname", snap.router.hostname);
    w.kv_string("model", snap.router.model);
    w.kv_string("openwrt_version", snap.router.openwrt_version);
    w.kv_uint("uptime", snap.router.uptime);
    w.kv_string("load", snap.router.load);
    w.kv_double("cpu_pct", snap.router.cpu_pct, 1);
    w.kv_double("mem_used_pct", snap.router.mem_used_pct, 1);
    w.kv_uint("mem_total_kb", snap.router.mem_total_kb);
    w.kv_uint("mem_avail_kb", snap.router.mem_avail_kb);
    w.kv_uint("conntrack_count", snap.router.conntrack_count);
    w.kv_uint("conntrack_max", snap.router.conntrack_max);
    w.kv_int("nf_conntrack_acct", snap.router.nf_conntrack_acct);
    w.kv_bool("flow_offloading", snap.router.flow_offloading);
    w.kv_bool("flow_offloading_hw", snap.router.flow_offloading_hw);
    w.end_object();

    w.key("interfaces");
    w.begin_array();
    for (const auto& i : snap.interfaces) {
        w.begin_object();
        w.kv_string("name", i.name);
        w.kv_string("state", i.state);
        w.kv_string("kind", i.kind);
        w.kv_string("role", i.role);
        w.kv_string("master", i.master);
        w.kv_string("mac", i.mac);
        w.kv_bool("is_dsa_conduit", i.is_dsa_conduit);
        w.kv_bool("is_default_gw", i.is_default_gw);
        w.kv_double("rx_bps", i.rx_bps, 1);
        w.kv_double("tx_bps", i.tx_bps, 1);
        w.kv_double("rx_pps", i.rx_pps, 1);
        w.kv_double("tx_pps", i.tx_pps, 1);
        w.kv_double("err_rate", i.err_rate, 2);
        w.kv_double("drop_rate", i.drop_rate, 2);
        w.kv_uint("rx_bytes", i.rx_bytes);
        w.kv_uint("tx_bytes", i.tx_bytes);
        w.kv_uint("rx_packets", i.rx_packets);
        w.kv_uint("tx_packets", i.tx_packets);
        w.kv_uint("rx_errors", i.rx_errors);
        w.kv_uint("tx_errors", i.tx_errors);
        w.kv_uint("rx_drops", i.rx_drops);
        w.kv_uint("tx_drops", i.tx_drops);
        w.kv_uint("err_delta", i.err_delta);
        w.kv_uint("drop_delta", i.drop_delta);
        w.end_object();
    }
    w.end_array();

    w.key("data_plane");
    write_data_plane_json(w, snap.data_plane);

    if (include_ring && ring) {
        w.key("ring");
        w.begin_array();
        for (const auto& s : *ring) {
            w.begin_object();
            w.kv_int("ts_ms", s.ts_ms);
            w.kv_double("cpu_pct", s.cpu_pct, 1);
            w.kv_double("mem_used_pct", s.mem_used_pct, 1);
            w.kv_uint("conntrack_count", s.conntrack_count);
            w.kv_double("wan_rx_bps", s.wan_rx_bps, 1);
            w.kv_double("wan_tx_bps", s.wan_tx_bps, 1);
            w.key("ifaces");
            w.begin_object();
            for (const auto& [name, bps] : s.ifaces) {
                w.key(name);
                w.begin_array();
                w.value_double(bps.first, 1);
                w.value_double(bps.second, 1);
                w.end_array();
            }
            w.end_object();
            w.end_object();
        }
        w.end_array();
    }

    w.end_object();
}

}  // namespace sm
