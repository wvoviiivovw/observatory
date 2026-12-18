#include "collector.hpp"

#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <unistd.h>

#include <algorithm>
#include <cctype>
#include <cerrno>
#include <chrono>
#include <climits>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <utility>

namespace sm {

namespace {

bool is_valid_ubus_sid(std::string_view s) {
    if (s.size() < 16 || s.size() > 64) return false;
    for (char c : s) {
        if (!std::isxdigit(static_cast<unsigned char>(c)) && c != '-' && c != '_') return false;
    }
    return true;
}

bool is_valid_username(std::string_view u) {
    if (u.empty() || u.size() > 64) return false;
    for (char c : u) {
        if (!std::isalnum(static_cast<unsigned char>(c)) && c != '_' && c != '-' && c != '.') return false;
    }
    return true;
}

std::string_view unquote_sv(std::string_view s) noexcept {
    if (s.size() >= 2 && ((s.front() == '\'' && s.back() == '\'') ||
                          (s.front() == '"' && s.back() == '"'))) {
        return s.substr(1, s.size() - 2);
    }
    return s;
}

// Strip comment starting with '#' outside quotes without any heap allocations
std::string_view strip_uci_comment(std::string_view raw) noexcept {
    bool in_squote = false;
    bool in_dquote = false;
    for (size_t i = 0; i < raw.size(); ++i) {
        char c = raw[i];
        if (c == '\\' && in_dquote && i + 1 < raw.size()) {
            ++i; // skip escaped char inside double quotes
            continue;
        }
        if (c == '\'' && !in_dquote) {
            in_squote = !in_squote;
        } else if (c == '"' && !in_squote) {
            in_dquote = !in_dquote;
        } else if (c == '#' && !in_squote && !in_dquote) {
            return raw.substr(0, i);
        }
    }
    return raw;
}

bool parse_bool_token(std::string_view val, bool& out) noexcept {
    val = unquote_sv(trim_sv(val));
    if (val == "1" || val == "true" || val == "yes" || val == "on") {
        out = true;
        return true;
    }
    if (val == "0" || val == "false" || val == "no" || val == "off") {
        out = false;
        return true;
    }
    return false;
}

std::string build_disabled_proxy_json(std::string_view api_url, bool has_secret) {
    JsonWriter w(2048);
    w.begin_object();
    w.key("status");
    w.begin_object();
    w.kv_bool("detected", false);
    w.kv_null("pkg");
    w.kv_null("engine");
    if (api_url.empty()) w.kv_null("api_url");
    else w.kv_string("api_url", api_url);
    w.kv_null("ui_url");
    w.kv_bool("reachable", false);
    w.kv_null("auth_ok");
    w.kv_null("error");
    w.kv_null("version");
    w.kv_null("mode");
    w.kv_bool("has_secret", has_secret);
    w.kv_bool("monitoring_enabled", false);
    w.kv_bool("clash_monitor_enabled", false);
    w.kv_string("status", "disabled");
    w.end_object();
    w.key("summary");
    w.begin_object();
    w.kv_uint("active_connections", 0);
    w.kv_uint("total_dl_bytes", 0);
    w.kv_uint("total_ul_bytes", 0);
    w.kv_double("dl_bps", 0.0, 1);
    w.kv_double("ul_bps", 0.0, 1);
    w.kv_uint("memory_inuse", 0);
    w.end_object();
    w.key("groups"); w.begin_array(); w.end_array();
    w.key("nodes_delay"); w.begin_object(); w.end_object();
    w.key("connections"); w.begin_array(); w.end_array();
    w.key("by_client"); w.begin_array(); w.end_array();
    w.key("by_outbound"); w.begin_array(); w.end_array();
    w.key("by_rule"); w.begin_array(); w.end_array();
    w.end_object();
    return w.take();
}

bool is_allowed_rpc_method(std::string_view m) {
    static const char* kAllowed[] = {
        "getStatus", "getFastStats", "getDnsLogs", "getSnapshot",
        "setConfig", "getHistory", "clearHistory", "killConnection",
        "clearDnsCache", "getProxyData", "setProxyMode", "selectProxyNode",
        "testProxyDelay", "closeProxyConn", "runOutageTriage", "getIncidents",
        "getSystemPackages", "installSystemPackages", "removeSystemPackages",
        "getFirewallData", "toggleFirewallRule",
        "saveFirewallZone", "toggleFirewallForwarding"
    };
    for (const char* a : kAllowed) {
        if (m == a) return true;
    }
    return false;
}

bool is_mutating_rpc_method(std::string_view m) {
    return m == "setConfig" || m == "clearHistory" || m == "killConnection" ||
           m == "clearDnsCache" || m == "setProxyMode" || m == "selectProxyNode" ||
           m == "closeProxyConn" || m == "runOutageTriage" ||
           m == "installSystemPackages" || m == "removeSystemPackages" || m == "toggleFirewallRule" ||
           m == "saveFirewallZone" || m == "toggleFirewallForwarding";
}

// Native UDP DNS A-record probe (zero external processes, strict numeric IP)
double probe_dns_udp(const std::string& server_ip, uint16_t port, const std::string& domain,
                     int timeout_ms, bool allow_nxdomain = false) {
    struct in_addr in4{};
    struct in6_addr in6{};
    int af = AF_INET;
    if (::inet_pton(AF_INET, server_ip.c_str(), &in4) == 1) {
        af = AF_INET;
    } else if (::inet_pton(AF_INET6, server_ip.c_str(), &in6) == 1) {
        af = AF_INET6;
    } else {
        return -1.0;
    }

    UniqueFd fd(::socket(af, SOCK_DGRAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0));
    if (!fd) return -1.0;

    uint8_t pkt[256]{};
    uint16_t txid = static_cast<uint16_t>(now_steady_us() & 0xFFFF);
    pkt[0] = static_cast<uint8_t>(txid >> 8);
    pkt[1] = static_cast<uint8_t>(txid & 0xFF);
    pkt[2] = 0x01;  // RD = 1
    pkt[3] = 0x00;
    pkt[4] = 0x00;
    pkt[5] = 0x01;  // QDCOUNT = 1

    size_t pos = 12;
    size_t start = 0;
    while (start < domain.size() && pos + 6 < sizeof(pkt)) {
        size_t dot = domain.find('.', start);
        if (dot == std::string::npos) dot = domain.size();
        size_t len = dot - start;
        if (len == 0 || len > 63 || pos + 1 + len >= sizeof(pkt) - 5) return -1.0;
        pkt[pos++] = static_cast<uint8_t>(len);
        std::memcpy(pkt + pos, domain.data() + start, len);
        pos += len;
        start = dot + 1;
    }
    pkt[pos++] = 0x00;  // root label
    pkt[pos++] = 0x00;
    pkt[pos++] = 0x01;  // QTYPE A
    pkt[pos++] = 0x00;
    pkt[pos++] = 0x01;  // QCLASS IN

    sockaddr_storage ss{};
    socklen_t slen = 0;
    if (af == AF_INET) {
        auto* s4 = reinterpret_cast<sockaddr_in*>(&ss);
        s4->sin_family = AF_INET;
        s4->sin_port = htons(port);
        s4->sin_addr = in4;
        slen = sizeof(sockaddr_in);
    } else {
        auto* s6 = reinterpret_cast<sockaddr_in6*>(&ss);
        s6->sin6_family = AF_INET6;
        s6->sin6_port = htons(port);
        s6->sin6_addr = in6;
        slen = sizeof(sockaddr_in6);
    }

    int64_t t0 = now_steady_us();
    ssize_t sent = ::sendto(fd.get(), pkt, pos, 0, reinterpret_cast<sockaddr*>(&ss), slen);
    if (sent != static_cast<ssize_t>(pos)) return -1.0;

    short revents = 0;
    int pr = poll_fd_eintr(fd.get(), POLLIN, timeout_ms, &revents);
    if (pr <= 0 || !(revents & POLLIN)) return -1.0;

    uint8_t resp[512]{};
    ssize_t recvd = ::recvfrom(fd.get(), resp, sizeof(resp), 0, nullptr, nullptr);
    int64_t t1 = now_steady_us();
    if (recvd < 12) return -1.0;
    if (resp[0] != pkt[0] || resp[1] != pkt[1]) return -1.0;
    if ((resp[2] & 0x80) == 0) return -1.0;
    uint8_t rcode = static_cast<uint8_t>(resp[3] & 0x0F);
    if (rcode != 0 && !(allow_nxdomain && rcode == 3)) return -1.0;
    return static_cast<double>(t1 - t0) / 1000.0;
}

double probe_icmp_ping_native(const std::string& ip, bool& socket_supported_out) {
    socket_supported_out = false;
    struct in_addr in4{};
    struct in6_addr in6{};
    bool is_v4 = (::inet_pton(AF_INET, ip.c_str(), &in4) == 1);
    bool is_v6 = (!is_v4 && ::inet_pton(AF_INET6, ip.c_str(), &in6) == 1);
    if (!is_v4 && !is_v6) return -1.0;

    int af = is_v4 ? AF_INET : AF_INET6;
    int proto = is_v4 ? static_cast<int>(IPPROTO_ICMP) : static_cast<int>(IPPROTO_ICMPV6);
    UniqueFd fd(::socket(af, SOCK_DGRAM | SOCK_NONBLOCK | SOCK_CLOEXEC, proto));
    if (!fd) {
        return -1.0;
    }
    socket_supported_out = true;

    uint16_t seq = static_cast<uint16_t>((now_steady_us() & 0xFFFF) | 1u);
    uint8_t pkt[16]{};
    pkt[0] = is_v4 ? 8 : 128;
    pkt[1] = 0;
    pkt[6] = static_cast<uint8_t>(seq >> 8);
    pkt[7] = static_cast<uint8_t>(seq & 0xFF);
    for (size_t i = 8; i < sizeof(pkt); ++i) {
        pkt[i] = static_cast<uint8_t>('A' + (i - 8));
    }
    if (is_v4) {
        uint32_t sum = 0;
        for (size_t i = 0; i < sizeof(pkt); i += 2) {
            sum += (static_cast<uint32_t>(pkt[i]) << 8) | pkt[i + 1];
        }
        while (sum >> 16) sum = (sum & 0xFFFFu) + (sum >> 16);
        uint16_t csum = static_cast<uint16_t>(~sum & 0xFFFFu);
        pkt[2] = static_cast<uint8_t>(csum >> 8);
        pkt[3] = static_cast<uint8_t>(csum & 0xFF);
    }

    sockaddr_storage ss{};
    socklen_t slen = 0;
    if (is_v4) {
        auto* s4 = reinterpret_cast<sockaddr_in*>(&ss);
        s4->sin_family = AF_INET;
        s4->sin_addr = in4;
        slen = sizeof(sockaddr_in);
    } else {
        auto* s6 = reinterpret_cast<sockaddr_in6*>(&ss);
        s6->sin6_family = AF_INET6;
        s6->sin6_addr = in6;
        slen = sizeof(sockaddr_in6);
    }

    int64_t t0 = now_steady_us();
    ssize_t sent = ::sendto(fd.get(), pkt, sizeof(pkt), 0, reinterpret_cast<sockaddr*>(&ss), slen);
    if (sent != static_cast<ssize_t>(sizeof(pkt))) return -1.0;

    int64_t deadline_ms = now_steady_ms() + 1000;
    const uint8_t expected_type = is_v4 ? 0 : 129;
    while (true) {
        int rem = static_cast<int>(deadline_ms - now_steady_ms());
        if (rem <= 0) return -1.0;
        struct pollfd pfd{fd.get(), POLLIN, 0};
        int pr = ::poll(&pfd, 1, rem);
        if (pr < 0) {
            if (errno == EINTR) continue;
            return -1.0;
        }
        if (pr == 0 || !(pfd.revents & POLLIN)) return -1.0;

        uint8_t resp[256]{};
        ssize_t recvd = ::recvfrom(fd.get(), resp, sizeof(resp), 0, nullptr, nullptr);
        int64_t t1 = now_steady_us();
        if (recvd < 0) {
            if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) continue;
            return -1.0;
        }
        if (recvd >= 8 && resp[0] == expected_type && resp[1] == 0 &&
            resp[6] == pkt[6] && resp[7] == pkt[7]) {
            return static_cast<double>(t1 - t0) / 1000.0;
        }
    }
}

double probe_icmp_ping(const std::string& ip) {
    if (!is_valid_ip(ip)) return -1.0;
    bool socket_supported = false;
    double native_rtt = probe_icmp_ping_native(ip, socket_supported);
    if (socket_supported) {
        return native_rtt;
    }

    auto res = run_exec_capture({"ping", "-c", "1", "-W", "1", ip}, 1500, 16384);
    if (res.exit_code != 0 || res.timed_out || res.stdout_data.empty()) return -1.0;
    size_t pos = res.stdout_data.find("time=");
    if (pos == std::string::npos) return -1.0;
    pos += 5;
    size_t end = pos;
    while (end < res.stdout_data.size() &&
           ((res.stdout_data[end] >= '0' && res.stdout_data[end] <= '9') || res.stdout_data[end] == '.')) {
        ++end;
    }
    if (end == pos) return -1.0;
    auto v = parse_f64(std::string_view(res.stdout_data).substr(pos, end - pos));
    return v ? *v : -1.0;
}

bool is_valid_json_object_output(const UbusCallResult& r, std::string_view& trimmed_out) {
    if (!r.ok || r.timed_out) return false;
    std::string_view sv = trim_sv(r.json_body);
    if (sv.size() < 2 || sv.front() != '{' || sv.back() != '}') return false;
    trimmed_out = sv;
    return true;
}

void log_auth_reject(std::string_view sid, std::string_view func, std::string_view reason) {
    char prefix[7]{};
    size_t n = std::min<size_t>(6, sid.size());
    for (size_t i = 0; i < n; ++i) {
        unsigned char c = static_cast<unsigned char>(sid[i]);
        prefix[i] = (std::isalnum(c) || c == '-' || c == '_') ? static_cast<char>(c) : '?';
    }
    std::fprintf(stderr, "[auth] reject sid=%s... func=%.*s reason=%.*s\n",
                 prefix,
                 static_cast<int>(func.size()), func.data(),
                 static_cast<int>(reason.size()), reason.data());
}

bool parse_upstream_host_port(std::string_view up, std::string& ip_out, uint16_t& port_out) {
    ip_out.clear();
    port_out = 53;
    up = trim_sv(up);
    if (up.empty()) return false;

    std::string_view host_sv = up;
    std::string_view port_sv;
    if (size_t hash = up.find('#'); hash != std::string_view::npos) {
        host_sv = trim_sv(up.substr(0, hash));
        port_sv = trim_sv(up.substr(hash + 1));
    } else if (up.front() == '[') {
        size_t rb = up.find(']');
        if (rb != std::string_view::npos) {
            host_sv = trim_sv(up.substr(1, rb - 1));
            if (rb + 1 < up.size() && up[rb + 1] == ':') {
                port_sv = trim_sv(up.substr(rb + 2));
            }
        }
    } else if (size_t colon = up.find(':'); colon != std::string_view::npos &&
                                          up.find(':', colon + 1) == std::string_view::npos) {
        host_sv = trim_sv(up.substr(0, colon));
        port_sv = trim_sv(up.substr(colon + 1));
    }

    if (host_sv.size() >= 2 && host_sv.front() == '[' && host_sv.back() == ']') {
        host_sv = host_sv.substr(1, host_sv.size() - 2);
    }
    if (!is_valid_ip(host_sv)) return false;
    if (!port_sv.empty()) {
        if (auto p = parse_u64(port_sv); p && *p >= 1 && *p <= 65535) {
            port_out = static_cast<uint16_t>(*p);
        }
    }
    ip_out = std::string(host_sv);
    return true;
}

std::string extract_first_ext_ipv4(std::string_view text) {
    for (size_t i = 0; i < text.size(); ++i) {
        if (text[i] < '0' || text[i] > '9') continue;
        size_t j = i;
        int dots = 0;
        while (j < text.size() && ((text[j] >= '0' && text[j] <= '9') || text[j] == '.')) {
            if (text[j] == '.') ++dots;
            ++j;
        }
        if (dots == 3) {
            std::string_view cand = text.substr(i, j - i);
            if (is_valid_ipv4(cand) && cand.rfind("127.", 0) != 0 && cand != "0.0.0.0") {
                return std::string(cand);
            }
        }
        i = j;
    }
    return {};
}

std::string find_external_dns_ip_for_probe() {
    if (auto uci_txt = read_file_to_string("/etc/config/truba_proxy", 65536)) {
        std::string srv_ip, rem_ip, boot_ip;
        size_t pos = 0;
        while (pos < uci_txt->size()) {
            size_t nl = uci_txt->find('\n', pos);
            if (nl == std::string::npos) nl = uci_txt->size();
            std::string_view line = trim_sv(strip_uci_comment(std::string_view(*uci_txt).substr(pos, nl - pos)));
            pos = (nl < uci_txt->size()) ? (nl + 1) : nl;
            if (line.empty()) continue;
            if ((line.starts_with("option ") || line.starts_with("option\t") ||
                 line.starts_with("list ") || line.starts_with("list\t"))) {
                size_t sp1 = line.find_first_of(" \t");
                if (sp1 == std::string_view::npos) continue;
                std::string_view rest = trim_sv(line.substr(sp1 + 1));
                size_t sp2 = rest.find_first_of(" \t");
                if (sp2 == std::string_view::npos) continue;
                std::string_view key = unquote_sv(trim_sv(rest.substr(0, sp2)));
                std::string_view val = trim_sv(rest.substr(sp2 + 1));
                if (key == "dns_servers" && srv_ip.empty()) {
                    srv_ip = extract_first_ext_ipv4(val);
                } else if (key == "remote_dns" && rem_ip.empty()) {
                    rem_ip = extract_first_ext_ipv4(val);
                } else if (key == "bootstrap_dns" && boot_ip.empty()) {
                    boot_ip = extract_first_ext_ipv4(val);
                }
            }
        }
        if (!srv_ip.empty()) return srv_ip;
        if (!rem_ip.empty()) return rem_ip;
        if (!boot_ip.empty()) return boot_ip;
    }

    for (const char* rf : {"/tmp/resolv.conf.d/resolv.conf.auto", "/tmp/resolv.conf.auto", "/etc/resolv.conf"}) {
        if (auto rtxt = read_file_to_string(rf, 16384)) {
            size_t pos = 0;
            while (pos < rtxt->size()) {
                size_t nl = rtxt->find('\n', pos);
                if (nl == std::string::npos) nl = rtxt->size();
                std::string_view line = trim_sv(std::string_view(*rtxt).substr(pos, nl - pos));
                pos = (nl < rtxt->size()) ? (nl + 1) : nl;
                if (line.starts_with("nameserver")) {
                    std::string ip = extract_first_ext_ipv4(line.substr(10));
                    if (!ip.empty()) return ip;
                }
            }
        }
    }
    return "1.1.1.1";
}

std::string json_escape_str(std::string_view s) {
    JsonWriter w;
    w.value_string(s);
    return w.take();
}

}  // namespace

PerfWindow::PerfWindow(size_t cap) : cap_(cap) {}

void PerfWindow::record(double ms) {
    std::lock_guard<std::mutex> lk(mu_);
    last_ = ms;
    samples_.push_back(ms);
    while (samples_.size() > cap_) samples_.pop_front();
}

void PerfWindow::reset() {
    std::lock_guard<std::mutex> lk(mu_);
    last_ = 0.0;
    samples_.clear();
}

PerfStatsSummary PerfWindow::stats() const {
    std::lock_guard<std::mutex> lk(mu_);
    PerfStatsSummary s;
    s.last_ms = last_;
    s.count = samples_.size();
    if (samples_.empty()) return s;
    std::vector<double> sorted(samples_.begin(), samples_.end());
    std::sort(sorted.begin(), sorted.end());
    s.p50_ms = sorted[sorted.size() / 2];
    size_t idx95 = (sorted.size() * 95) / 100;
    if (idx95 >= sorted.size()) idx95 = sorted.size() - 1;
    s.p95_ms = sorted[idx95];
    s.max_ms = sorted.back();
    return s;
}

void PerfWindow::write_json(JsonWriter& w) const {
    auto s = stats();
    w.begin_object();
    w.kv_double("last_ms", s.last_ms, 2);
    w.kv_double("p50_ms", s.p50_ms, 2);
    w.kv_double("p95_ms", s.p95_ms, 2);
    w.kv_double("max_ms", s.max_ms, 2);
    w.kv_uint("count", s.count);
    w.end_object();
}

std::string CollectorEngine::map_history_bin_path(std::string_view configured_path) {
    std::string_view p = trim_sv(configured_path);
    if (p.empty() || p.size() > 256 || p.find("..") != std::string_view::npos || p.find('\0') != std::string_view::npos) {
        return "/tmp/observatory_history.bin";
    }
    bool valid_prefix = (p.starts_with("/tmp/") || p.starts_with("/etc/") ||
                         p.starts_with("/mnt/") || p.starts_with("/overlay/"));
    if (!valid_prefix) {
        return "/tmp/observatory_history.bin";
    }
    if (p.ends_with(".json")) {
        return std::string(p.substr(0, p.size() - 5)) + ".bin";
    }
    if (p.ends_with(".bin")) {
        return std::string(p);
    }
    return std::string(p) + ".bin";
}

CollectorEngine::CollectorEngine(HttpWsServer& server)
    : server_(server), started_ms_(now_wall_ms()) {
    ct_.set_ctnetlink(&ctnetlink_);
    ct_.set_ebpf_reader(&ebpf_);
    load_uci_settings();
}

CollectorEngine::~CollectorEngine() {
    stop();
}

void CollectorEngine::load_uci_settings() {
    auto cfg = read_file_to_string("/etc/config/observatory", 32768);
    if (!cfg) return;

    AlertConfig ac = alerts_.config();
    std::string clash_url;
    std::string clash_secret;
    bool clash_monitor_enabled = true;
    size_t pos = 0;
    while (pos < cfg->size()) {
        size_t eol = cfg->find('\n', pos);
        if (eol == std::string::npos) eol = cfg->size();
        std::string_view raw_line = std::string_view(*cfg).substr(pos, eol - pos);
        pos = eol + 1;

        std::string_view line = trim_sv(strip_uci_comment(raw_line));
        if (line.empty()) continue;

        if (!line.starts_with("option") || line.size() <= 6 || (line[6] != ' ' && line[6] != '\t')) {
            continue;
        }

        std::string_view rest = trim_sv(line.substr(6));
        if (rest.empty()) continue;

        size_t space_idx = rest.find_first_of(" \t");
        if (space_idx == std::string_view::npos) continue;

        std::string_view key = unquote_sv(trim_sv(rest.substr(0, space_idx)));
        std::string_view val = unquote_sv(trim_sv(rest.substr(space_idx + 1)));

        if (key == "poll_ms") {
            if (auto v = parse_i64(val)) {
                set_poll_ms(static_cast<int>(*v));
            }
        } else if (key == "daemon_auth") {
            bool b = true;
            if (parse_bool_token(val, b)) {
                require_auth_.store(b, std::memory_order_release);
            }
        } else if (key == "history_path") {
            history_store_.set_path(map_history_bin_path(val));
        } else if (key == "alerts_enabled") {
            parse_bool_token(val, ac.enabled);
        } else if (key == "alert_syslog") {
            parse_bool_token(val, ac.syslog_enabled);
        } else if (key == "alert_webhook_url") {
            ac.webhook_url = std::string(val);
        } else if (key == "alert_wan_down") {
            parse_bool_token(val, ac.wan_down);
        } else if (key == "alert_new_client") {
            parse_bool_token(val, ac.new_client);
        } else if (key == "alert_doh_threshold") {
            if (auto v = parse_i64(val)) ac.doh_threshold = static_cast<int>(*v);
        } else if (key == "alert_rtt_ms") {
            if (auto v = parse_i64(val)) ac.rtt_threshold_ms = static_cast<int>(*v);
        } else if (key == "alert_ct_pct") {
            if (auto v = parse_i64(val)) ac.ct_pct_threshold = static_cast<int>(*v);
        } else if (key == "alert_cooldown_sec") {
            if (auto v = parse_i64(val)) ac.cooldown_sec = static_cast<int>(*v);
        } else if (key == "clash_api_url") {
            clash_url = std::string(val);
        } else if (key == "clash_secret") {
            clash_secret = std::string(val);
        } else if (key == "clash_monitor_enabled") {
            parse_bool_token(val, clash_monitor_enabled);
        }
    }
    alerts_.configure(ac);
    ct_.configure_clash(clash_url, clash_secret, clash_monitor_enabled);
    proxy_api_.configure(clash_url, clash_secret, clash_monitor_enabled);
}

void CollectorEngine::apply_set_config_json(std::string_view param_json) {
    if (auto pms = json_extract_int_field(param_json, "poll_ms")) {
        set_poll_ms(static_cast<int>(*pms));
    }
    auto cu = json_extract_string_field(param_json, "clash_api_url");
    auto cs = json_extract_string_field(param_json, "clash_secret");
    bool clear_secret = false;
    if (auto clr = json_extract_raw_field(param_json, "clear_clash_secret")) {
        parse_bool_token(*clr, clear_secret);
    }
    bool monitoring_enabled = proxy_api_.monitoring_enabled();
    bool monitoring_changed = false;
    if (auto raw = json_extract_raw_field(param_json, "clash_monitor_enabled")) {
        bool parsed = monitoring_enabled;
        if (parse_bool_token(*raw, parsed)) {
            monitoring_enabled = parsed;
            monitoring_changed = true;
        }
    }
    if (cu || cs || clear_secret || monitoring_changed) {
        std::string next_url = cu ? *cu : proxy_api_.configured_url();
        std::string next_sec = proxy_api_.configured_secret();
        if (clear_secret) {
            next_sec.clear();
        } else if (cs && !cs->empty()) {
            next_sec = *cs;
        }
        ct_.configure_clash(next_url, next_sec, monitoring_enabled);
        proxy_api_.configure(next_url, next_sec, monitoring_enabled);
        if (!monitoring_enabled) {
            std::lock_guard<std::mutex> lk(state_mu_);
            slow_proxy_json_ = build_disabled_proxy_json(next_url, !next_sec.empty());
            latest_slow_json_ = build_slow_json_locked(alerts_.active_unacked_count());
        }
        trigger_proxy_live_refresh();
        trigger_active_refresh();
        trigger_slow_refresh();
    }
    if (auto hp = json_extract_string_field(param_json, "history_path")) {
        history_store_.set_path(map_history_bin_path(*hp));
    }

    AlertConfig ac = alerts_.config();
    bool ac_changed = false;
    auto check_bool = [&](std::string_view field, bool& target) {
        if (auto raw = json_extract_raw_field(param_json, field)) {
            bool b = target;
            if (parse_bool_token(*raw, b)) {
                target = b;
                ac_changed = true;
            }
        }
    };
    check_bool("alerts_enabled", ac.enabled);
    check_bool("alert_syslog", ac.syslog_enabled);
    check_bool("alert_wan_down", ac.wan_down);
    check_bool("alert_new_client", ac.new_client);
    if (auto wh = json_extract_string_field(param_json, "alert_webhook_url")) {
        ac.webhook_url = *wh;
        ac_changed = true;
    }
    if (auto v = json_extract_int_field(param_json, "alert_doh_threshold")) {
        ac.doh_threshold = static_cast<int>(*v);
        ac_changed = true;
    }
    if (auto v = json_extract_int_field(param_json, "alert_rtt_ms")) {
        ac.rtt_threshold_ms = static_cast<int>(*v);
        ac_changed = true;
    }
    if (auto v = json_extract_int_field(param_json, "alert_ct_pct")) {
        ac.ct_pct_threshold = static_cast<int>(*v);
        ac_changed = true;
    }
    if (ac_changed) {
        alerts_.configure(ac);
    }
}

void CollectorEngine::set_poll_ms(int ms) {
    if (ms < 250) ms = 250;
    if (ms > 10000) ms = 10000;
    poll_ms_.store(ms, std::memory_order_release);
}

void CollectorEngine::register_routes() {
    server_.set_http_handler([this](const HttpRequest& req) -> HttpResponse {
        if (req.path == "/api/health") return handle_health(req);
        if (req.path == "/api/login") return handle_login(req);
        if (req.path == "/api/ws-ticket") return handle_ws_ticket(req);
        if (req.path == "/api/snapshot") return handle_snapshot(req);
        if (req.path == "/api/luci/fast") return handle_luci_fast(req);
        if (req.path == "/api/luci/snapshot") return handle_luci_snapshot(req);
        if (req.path == "/api/luci/proxy") return handle_luci_cached_json(req, "proxy");
        if (req.path == "/api/luci/incidents") return handle_luci_cached_json(req, "incidents");
        if (req.path == "/api/history") return handle_history(req);
        if (req.path == "/api/history/clear") return handle_history_clear(req);
        if (req.path == "/api/alerts") return handle_alerts(req);
        if (req.path == "/api/alerts/ack") return handle_alerts_ack(req);
        if (req.path == "/api/alerts/clear") return handle_alerts_clear(req);
        if (req.path == "/api/perf") return handle_perf(req);
        if (req.path == "/api/perf/reset") return handle_perf_reset(req);
        if (req.path == "/api/rpc") return handle_rpc(req);
        if (req.path == "/api/proxy/rules") return handle_proxy_rules(req);
        if (req.path == "/api/proxy/test-domain") return handle_proxy_test_domain(req);
        if (req.path == "/api/proxy/providers") return handle_proxy_providers(req);
        if (req.path == "/api/proxy/provider/update") return handle_proxy_provider_update(req);
        if (req.path == "/api/proxy/maintenance") return handle_proxy_maintenance(req);
        if (req.path == "/api/proxy/close-batch") return handle_proxy_close_batch(req);
        if (req.path == "/api/proxy/logs") return handle_proxy_logs(req);
        if (req.path == "/api/proxy/live") return handle_proxy_live(req);
        if (req.path == "/api/proxy/mode") return handle_proxy_mode(req);
        if (req.path == "/api/proxy/select") return handle_proxy_select(req);
        if (req.path == "/api/proxy/delay") return handle_proxy_delay(req);
        if (req.path == "/api/proxy/close") return handle_proxy_close(req);
        if (req.path == "/api/proxy/geo/upload") return handle_proxy_geo_upload(req);
        if (req.path == "/api/proxy/geo/inspect") return handle_proxy_geo_inspect(req);
        if (req.path == "/api/proxy/geo/preview") return handle_proxy_geo_preview(req);
        if (req.path == "/api/proxy/geo/search") return handle_proxy_geo_search(req);
        return HttpResponse{404, "application/json; charset=utf-8", R"({"ok":false,"error":"not_found"})", {}};
    });

    server_.set_ws_auth_ex([this](const HttpRequest& req) -> WsAuthResult {
        if (!require_auth_.load(std::memory_order_acquire)) {
            return WsAuthResult{true, true};
        }
        std::string ticket_raw = req.query_param("ticket");
        std::string_view ticket = trim_sv(unquote_sv(trim_sv(ticket_raw)));
        if (!ticket.empty()) {
            bool ticket_can_write = false;
            if (consume_ws_ticket(ticket, &ticket_can_write)) {
                return WsAuthResult{true, ticket_can_write};
            }
        }
        if (is_authorized(req, false, "setConfig")) {
            return WsAuthResult{true, true};
        }
        if (is_authorized(req, false)) {
            return WsAuthResult{true, false};
        }
        return WsAuthResult{false, false};
    });

    server_.set_ws_on_connect([this](uint64_t client_id) {
        server_.send_to_client(client_id, build_hello_json());
        trigger_active_refresh();
        trigger_slow_refresh();
    });

    server_.set_ws_on_message([this](uint64_t client_id, std::string_view msg) {
        if (auto cmd = json_extract_string_field(msg, "cmd")) {
            if (*cmd == "ping") {
                server_.send_to_client(client_id, R"({"type":"pong"})");
            } else if (*cmd == "subscribe") {
                if (auto ch_raw = json_extract_raw_field(msg, "channels")) {
                    if (!ch_raw->empty() && ch_raw->front() == '[') {
                        uint8_t mask = parse_ws_channel_mask(*ch_raw);
                        server_.set_client_channels(client_id, mask);
                        if ((mask & (WS_CH_CONNTRACK | WS_CH_DNS)) != 0) {
                            trigger_active_refresh();
                        }
                        if ((mask & WS_CH_PROXY) != 0) {
                            std::string ring_msg = proxy_api_.build_live_ring_json();
                            if (!ring_msg.empty()) {
                                server_.send_to_client(client_id, ring_msg);
                            }
                            trigger_proxy_live_refresh();
                        }
                    }
                }
            } else if (*cmd == "refresh_slow") {
                trigger_slow_refresh();
            } else if (*cmd == "set_poll_ms") {
                if (server_.ws_client_can_write(client_id)) {
                    if (auto v = json_extract_int_field(msg, "poll_ms")) {
                        set_poll_ms(static_cast<int>(*v));
                    }
                }
            }
        }
    });
}

void CollectorEngine::start() {
    if (running_.exchange(true)) return;
    register_routes();

    (void)ctnetlink_.start();
    (void)ebpf_.probe();
    (void)history_store_.load();
    alerts_.start();

    // Perform an immediate initial fast + ct/dns pass so first GET /api/snapshot is populated immediately
    {
        int64_t t0 = now_steady_us();
        auto fsnap = std::make_shared<FastSnapshot>(proc_.collect_fast(true));
        perf_fast_.record(static_cast<double>(now_steady_us() - t0) / 1000.0);
        auto ring = proc_.get_ring();
        JsonWriter fw;
        ProcNetCollector::write_fast_json(fw, *fsnap, true, &ring);

        int64_t td0 = now_steady_us();
        auto dsnap = dns_.poll_and_snapshot(150, 25, 0, fsnap->local_ips);
        perf_dns_.record(static_cast<double>(now_steady_us() - td0) / 1000.0);
        JsonWriter dw;
        DnsLogCollector::write_dns_json(dw, dsnap);

        int64_t tc0 = now_steady_us();
        auto csnap = ct_.collect(*fsnap, dns_);
        perf_ct_.record(static_cast<double>(now_steady_us() - tc0) / 1000.0);
        JsonWriter cw;
        ConntrackCollector::write_conntrack_json(cw, csnap);

        uint64_t rx_d = 0, tx_d = 0;
        compute_wan_byte_deltas(*fsnap, rx_d, tx_d);
        history_store_.record_sample(static_cast<int64_t>(std::time(nullptr)), rx_d, tx_d, csnap.clients, csnap.flows);
        (void)alerts_.evaluate(now_wall_ms(), *fsnap, csnap, -1.0);
        size_t unacked = alerts_.active_unacked_count();

        std::lock_guard<std::mutex> lk(state_mu_);
        latest_fast_ = fsnap;
        latest_fast_metrics_ = std::move(fsnap);
        latest_fast_json_ = fw.take();
        latest_dns_json_ = dw.take();
        latest_ct_json_ = cw.take();
        active_upstream_ = dsnap.active_upstream;
        latest_slow_json_ = build_slow_json_locked(unacked);
    }

    fast_thread_ = std::jthread([this](std::stop_token st) { run_fast_loop(st); });
    ct_dns_thread_ = std::jthread([this](std::stop_token st) { run_ct_dns_loop(st); });
    slow_thread_ = std::jthread([this](std::stop_token st) { run_slow_loop(st); });
    proxy_live_thread_ = std::jthread([this](std::stop_token st) { run_proxy_live_loop(st); });
}

void CollectorEngine::stop() {
    if (!running_.exchange(false)) return;
    if (fast_thread_.joinable()) {
        fast_thread_.request_stop();
        fast_wake_cv_.notify_all();
    }
    if (ct_dns_thread_.joinable()) {
        ct_dns_thread_.request_stop();
        ct_dns_wake_cv_.notify_all();
    }
    if (slow_thread_.joinable()) {
        slow_thread_.request_stop();
        slow_wake_cv_.notify_all();
    }
    if (proxy_live_thread_.joinable()) {
        proxy_live_thread_.request_stop();
        proxy_wake_cv_.notify_all();
    }
    // Flush history BEFORE waiting on slow/alert threads so procd 5s SIGTERM never loses data.
    (void)history_store_.flush_if_due(static_cast<int64_t>(std::time(nullptr)), true);

    if (fast_thread_.joinable()) fast_thread_.join();
    if (ct_dns_thread_.joinable()) ct_dns_thread_.join();
    if (slow_thread_.joinable()) slow_thread_.join();
    if (proxy_live_thread_.joinable()) proxy_live_thread_.join();
    if (watchdog_restart_thread_.joinable()) watchdog_restart_thread_.join();

    ctnetlink_.stop();
    alerts_.stop();
    (void)history_store_.flush_if_due(static_cast<int64_t>(std::time(nullptr)), true);
}

void CollectorEngine::trigger_slow_refresh() {
    {
        std::lock_guard<std::mutex> lk(slow_wake_mu_);
        slow_refresh_requested_ = true;
    }
    slow_wake_cv_.notify_one();
}

void CollectorEngine::trigger_active_refresh() {
    {
        std::lock_guard<std::mutex> lk(fast_wake_mu_);
        fast_refresh_requested_ = true;
    }
    fast_wake_cv_.notify_one();
    {
        std::lock_guard<std::mutex> lk(ct_dns_wake_mu_);
        ct_dns_refresh_requested_ = true;
    }
    ct_dns_wake_cv_.notify_one();
}

void CollectorEngine::trigger_proxy_live_refresh() {
    {
        std::lock_guard<std::mutex> lk(proxy_wake_mu_);
        proxy_refresh_requested_ = true;
    }
    proxy_wake_cv_.notify_one();
}

void CollectorEngine::mark_api_activity() {
    int64_t now = now_steady_ms();
    int64_t prev = last_api_activity_ms_.exchange(now, std::memory_order_relaxed);
    if (prev == 0 || (now - prev) > 25000) {
        trigger_active_refresh();
    }
}

void CollectorEngine::compute_wan_byte_deltas(const FastSnapshot& fast,
                                              uint64_t& rx_delta_out,
                                              uint64_t& tx_delta_out) {
    uint64_t cur_rx = 0;
    uint64_t cur_tx = 0;
    bool matched = false;
    for (const auto& iface : fast.interfaces) {
        if (iface.is_dsa_conduit) continue;
        bool is_wan = (fast.wan_ifaces.count(iface.name) > 0) ||
                      (iface.role == "wan") ||
                      (!fast.wan_iface.empty() && iface.name == fast.wan_iface);
        if (is_wan) {
            cur_rx += iface.rx_bytes;
            cur_tx += iface.tx_bytes;
            matched = true;
        }
    }
    if (!matched) {
        rx_delta_out = 0;
        tx_delta_out = 0;
        return;
    }

    std::lock_guard<std::mutex> lk(hist_delta_mu_);
    if (!has_prev_hist_wan_) {
        prev_hist_wan_rx_ = cur_rx;
        prev_hist_wan_tx_ = cur_tx;
        has_prev_hist_wan_ = true;
        rx_delta_out = 0;
        tx_delta_out = 0;
        return;
    }
    rx_delta_out = (cur_rx >= prev_hist_wan_rx_) ? (cur_rx - prev_hist_wan_rx_) : cur_rx;
    tx_delta_out = (cur_tx >= prev_hist_wan_tx_) ? (cur_tx - prev_hist_wan_tx_) : cur_tx;
    prev_hist_wan_rx_ = cur_rx;
    prev_hist_wan_tx_ = cur_tx;
}

void CollectorEngine::poll_truba_fastpath_stats(const FastSnapshot& fast) {
    TrubaUciMeta uci_meta;
    if (auto uci_s = read_file_to_string("/etc/config/truba_proxy", 65536)) {
        uci_meta = parse_uci_truba_dataplane_meta(*uci_s);
    }

    TrubaNetJsonMeta net_meta;
    if (auto net_s = read_file_to_string("/tmp/truba_proxy/net.json", 32768)) {
        net_meta = parse_truba_net_json(*net_s);
    }

    std::optional<TrubaNftCounters> nft_opt;
    if (uci_meta.truba_active || net_meta.present) {
        auto cmd = run_exec_capture(
            {"nft", "-j", "list", "counters", "table", "inet", "truba_proxy"},
            1500, 65536);
        if (!cmd.timed_out && cmd.exit_code == 0 && !cmd.stdout_data.empty()) {
            TrubaNftCounters parsed;
            if (parse_truba_nft_counters_json(cmd.stdout_data, parsed)) {
                nft_opt = parsed;
            }
        }
    }

    uint64_t cur_wan_bytes = 0;
    for (const auto& iface : fast.interfaces) {
        if (iface.is_dsa_conduit) continue;
        bool is_wan = (fast.wan_ifaces.count(iface.name) > 0) ||
                      (iface.role == "wan") ||
                      (!fast.wan_iface.empty() && iface.name == fast.wan_iface);
        if (is_wan) {
            cur_wan_bytes += iface.rx_bytes + iface.tx_bytes;
        }
    }

    FastPathStats fp = fastpath_tracker_.update(nft_opt, uci_meta, net_meta, cur_wan_bytes);
    proc_.set_fastpath_stats(std::move(fp));
}

void CollectorEngine::check_and_broadcast_alerts(int64_t now_ms,
                                                 const FastSnapshot& fast,
                                                 const ConntrackSnapshot& ct,
                                                 double wan_rtt_ms,
                                                 int64_t wan_rtt_sample_ms) {
    auto emitted = alerts_.evaluate(now_ms, fast, ct, wan_rtt_ms, wan_rtt_sample_ms);
    if (emitted.empty()) return;
    if ((server_.active_ws_channels() & WS_CH_ALERTS) == 0) return;

    JsonWriter w(1024);
    w.begin_object();
    w.kv_string("type", "alerts");
    w.kv_int("schema_version", 2);
    w.kv_int("ts_ms", now_ms);
    w.kv_uint("unacked", alerts_.active_unacked_count());
    w.key("alerts");
    w.begin_array();
    for (const auto& a : emitted) {
        w.begin_object();
        w.kv_uint("id", a.id);
        w.kv_int("ts_ms", a.ts_ms);
        w.kv_string("rule", a.rule);
        w.kv_string("severity", a.severity);
        w.kv_string("title", a.title);
        w.kv_string("detail", a.detail);
        w.kv_string("entity_key", a.entity_key);
        w.kv_bool("acked", a.acked);
        w.end_object();
    }
    w.end_array();
    w.end_object();
    server_.broadcast_channel(WS_CH_ALERTS, w.take());
}

void CollectorEngine::run_fast_loop(std::stop_token st) {
    while (!st.stop_requested()) {
        {
            std::lock_guard<std::mutex> flk(fast_wake_mu_);
            fast_refresh_requested_ = false;
        }

        int64_t now_s = now_steady_ms();
        int64_t last_http = last_api_activity_ms_.load(std::memory_order_relaxed);
        bool http_active = (last_http > 0) && ((now_s - last_http) <= 30000);
        bool idle_mode = (server_.ws_client_count() == 0) && !http_active;

        int period = idle_mode ? 2000 : poll_ms_.load(std::memory_order_acquire);
        auto sleep_until = std::chrono::steady_clock::now() + std::chrono::milliseconds(period);

        int64_t t0 = now_steady_us();
        auto fsnap = std::make_shared<FastSnapshot>(proc_.collect_fast(false, idle_mode));
        double elapsed_ms = static_cast<double>(now_steady_us() - t0) / 1000.0;

        if (!idle_mode) {
            perf_fast_.record(elapsed_ms);

            JsonWriter fw;
            ProcNetCollector::write_fast_json(fw, *fsnap, false, nullptr);
            std::string fast_json = fw.take();

            {
                std::lock_guard<std::mutex> lk(state_mu_);
                latest_fast_ = fsnap;
                latest_fast_metrics_ = std::move(fsnap);
                latest_fast_json_ = fast_json;
            }

            if ((server_.active_ws_channels() & WS_CH_FAST) != 0) {
                std::string frame;
                frame.reserve(fast_json.size() + 80);
                frame = R"({"type":"fast","schema_version":2,"data":)";
                frame += fast_json;
                frame += R"(,"perf":)";
                frame += build_perf_json();
                frame += "}";
                server_.broadcast_channel(WS_CH_FAST, frame);
            }
        } else {
            std::lock_guard<std::mutex> lk(state_mu_);
            latest_fast_metrics_ = fsnap;
            if (!latest_fast_) {
                latest_fast_ = std::move(fsnap);
            }
        }

        std::unique_lock<std::mutex> flk(fast_wake_mu_);
        fast_wake_cv_.wait_until(flk, st, sleep_until, [this]() {
            return fast_refresh_requested_;
        });
    }
}

void CollectorEngine::run_ct_dns_loop(std::stop_token st) {
    while (!st.stop_requested()) {
        {
            std::lock_guard<std::mutex> clk(ct_dns_wake_mu_);
            ct_dns_refresh_requested_ = false;
        }

        uint8_t ws_ch = server_.active_ws_channels();
        int64_t now_s = now_steady_ms();
        int64_t last_http = last_api_activity_ms_.load(std::memory_order_relaxed);
        bool http_active = (last_http > 0) && ((now_s - last_http) <= 30000);

        bool want_ct = ((ws_ch & WS_CH_CONNTRACK) != 0) || http_active;
        bool want_dns = ((ws_ch & WS_CH_DNS) != 0) || ((ws_ch & WS_CH_CONNTRACK) != 0) || http_active;
        bool want_fastpath = ((ws_ch & WS_CH_FAST) != 0) || (server_.ws_client_count() > 0) || http_active;
        bool idle_mode = (!want_ct && !want_dns);

        int period = idle_mode ? 2000 : std::max(1000, poll_ms_.load(std::memory_order_acquire));
        auto sleep_until = std::chrono::steady_clock::now() + std::chrono::milliseconds(period);

        std::shared_ptr<const FastSnapshot> fsnap;
        std::shared_ptr<const FastSnapshot> metrics_snap;
        {
            std::lock_guard<std::mutex> lk(state_mu_);
            fsnap = latest_fast_;
            metrics_snap = latest_fast_metrics_ ? latest_fast_metrics_ : latest_fast_;
        }

        if (fsnap) {
            if (want_fastpath && (last_fastpath_poll_ms_ == 0 || (now_s - last_fastpath_poll_ms_) >= 4000)) {
                last_fastpath_poll_ms_ = now_s;
                poll_truba_fastpath_stats(metrics_snap ? *metrics_snap : *fsnap);
                if (st.stop_requested()) break;
            }

            uint64_t wan_rx_d = 0;
            uint64_t wan_tx_d = 0;
            compute_wan_byte_deltas(metrics_snap ? *metrics_snap : *fsnap, wan_rx_d, wan_tx_d);
            int64_t now_sec = static_cast<int64_t>(std::time(nullptr));

            if (!idle_mode) {
                std::string dns_json;
                std::string new_upstream;
                bool ran_dns = false;
                if (want_dns) {
                    int64_t td0 = now_steady_us();
                    auto dsnap = dns_.poll_and_snapshot(150, 25, 0, fsnap->local_ips);
                    perf_dns_.record(static_cast<double>(now_steady_us() - td0) / 1000.0);

                    JsonWriter dw;
                    DnsLogCollector::write_dns_json(dw, dsnap);
                    dns_json = dw.take();
                    new_upstream = dsnap.active_upstream;
                    ran_dns = true;
                }

                std::string ct_json;
                ConntrackSnapshot csnap;
                bool ran_ct = false;
                if (want_ct) {
                    int64_t tc0 = now_steady_us();
                    csnap = ct_.collect(*fsnap, dns_);
                    perf_ct_.record(static_cast<double>(now_steady_us() - tc0) / 1000.0);

                    JsonWriter cw;
                    ConntrackCollector::write_conntrack_json(cw, csnap);
                    ct_json = cw.take();
                    ran_ct = true;
                }

                {
                    std::lock_guard<std::mutex> lk(state_mu_);
                    if (ran_dns) {
                        latest_dns_json_ = dns_json;
                        if (!new_upstream.empty()) {
                            active_upstream_ = new_upstream;
                        }
                    }
                    if (ran_ct) {
                        latest_ct_json_ = ct_json;
                    }
                }

                if (ran_ct) {
                    history_store_.record_sample(now_sec, wan_rx_d, wan_tx_d, csnap.clients, csnap.flows);
                    // Load sample timestamp first (release/acquire pairing) so a new
                    // timestamp always pairs with the matching RTT value.
                    int64_t rtt_sample_ms = latest_wan_rtt_sample_ms_.load(std::memory_order_acquire);
                    double wan_rtt_ms = latest_wan_rtt_ms_.load(std::memory_order_relaxed);
                    check_and_broadcast_alerts(now_wall_ms(), *fsnap, csnap,
                                               wan_rtt_ms, rtt_sample_ms);
                } else {
                    history_store_.record_sample(now_sec, wan_rx_d, wan_tx_d, {}, {});
                }

                uint8_t cur_ch = server_.active_ws_channels();
                if (ran_ct && (cur_ch & WS_CH_CONNTRACK) != 0) {
                    std::string ct_frame;
                    ct_frame.reserve(ct_json.size() + 48);
                    ct_frame = R"({"type":"conntrack","schema_version":2,"data":)";
                    ct_frame += ct_json;
                    ct_frame += "}";
                    server_.broadcast_channel(WS_CH_CONNTRACK, ct_frame);
                }

                if (ran_dns && (cur_ch & WS_CH_DNS) != 0) {
                    std::string dns_frame;
                    dns_frame.reserve(dns_json.size() + 48);
                    dns_frame = R"({"type":"dns","schema_version":2,"data":)";
                    dns_frame += dns_json;
                    dns_frame += "}";
                    server_.broadcast_channel(WS_CH_DNS, dns_frame);
                }
            } else {
                history_store_.record_sample(now_sec, wan_rx_d, wan_tx_d, {}, {});
            }

            (void)history_store_.flush_if_due(now_sec, false);
        }

        std::unique_lock<std::mutex> clk(ct_dns_wake_mu_);
        ct_dns_wake_cv_.wait_until(clk, st, sleep_until, [this]() {
            return ct_dns_refresh_requested_;
        });
    }
}

void CollectorEngine::run_proxy_live_loop(std::stop_token st) {
    int fail_streak = 0;
    int stall_streak = 0;
    int64_t traffic_retry_after_ms = 0;
    uint64_t last_ep_epoch = proxy_api_.endpoint_epoch();

    while (!st.stop_requested()) {
        {
            std::lock_guard<std::mutex> plk(proxy_wake_mu_);
            proxy_refresh_requested_ = false;
        }

        uint64_t cur_epoch = proxy_api_.endpoint_epoch();
        if (cur_epoch != last_ep_epoch) {
            last_ep_epoch = cur_epoch;
            traffic_retry_after_ms = 0;
            fail_streak = 0;
            stall_streak = 0;
        }

        auto need_stream = [this, &st]() -> bool {
            if (st.stop_requested() || !proxy_api_.monitoring_enabled()) return false;
            if ((server_.active_ws_channels() & WS_CH_PROXY) != 0) return true;
            int64_t now_s = now_steady_ms();
            int64_t last_http = last_proxy_live_http_ms_.load(std::memory_order_relaxed);
            return (last_http > 0) && ((now_s - last_http) <= 10000);
        };

        uint8_t ws_ch = server_.active_ws_channels();
        bool ws_proxy = (ws_ch & WS_CH_PROXY) != 0;
        bool ws_connected = (server_.ws_client_count() > 0);
        int64_t now_s = now_steady_ms();
        int64_t last_http = last_proxy_live_http_ms_.load(std::memory_order_relaxed);
        bool http_proxy = (last_http > 0) && ((now_s - last_http) <= 10000);

        bool ran_stream = false;
        bool stream_saw_sample = false;
        if (proxy_api_.monitoring_enabled() && (ws_proxy || http_proxy) && now_s >= traffic_retry_after_ms) {
            ran_stream = true;
            auto stream_rc = proxy_api_.stream_traffic_live(
                st,
                [this, &stream_saw_sample, &fail_streak, &stall_streak](std::string&& frame) {
                    stream_saw_sample = true;
                    fail_streak = 0;
                    stall_streak = 0;
                    if ((server_.active_ws_channels() & WS_CH_PROXY) != 0 && !frame.empty()) {
                        server_.broadcast_channel(WS_CH_PROXY, frame);
                    }
                },
                need_stream);

            if (st.stop_requested()) break;
            if (stream_rc == ProxyApiClient::TrafficStreamStatus::Unsupported) {
                traffic_retry_after_ms = now_steady_ms() + 30000;
            } else if (stream_rc == ProxyApiClient::TrafficStreamStatus::AuthError) {
                traffic_retry_after_ms = now_steady_ms() + 15000;
            } else if (stream_rc == ProxyApiClient::TrafficStreamStatus::Unavailable) {
                traffic_retry_after_ms = now_steady_ms() + 5000;
            } else if (stream_rc == ProxyApiClient::TrafficStreamStatus::StalledOrEnded) {
                if (!stream_saw_sample) {
                    if (++stall_streak >= 2) {
                        traffic_retry_after_ms = now_steady_ms() + 20000;
                    }
                } else {
                    stall_streak = 0;
                }
            }
        }

        // Re-check endpoint epoch and channel activity after stream returns
        cur_epoch = proxy_api_.endpoint_epoch();
        if (cur_epoch != last_ep_epoch) {
            last_ep_epoch = cur_epoch;
            traffic_retry_after_ms = 0;
            fail_streak = 0;
            stall_streak = 0;
        }
        ws_ch = server_.active_ws_channels();
        ws_proxy = (ws_ch & WS_CH_PROXY) != 0;
        ws_connected = (server_.ws_client_count() > 0);
        now_s = now_steady_ms();
        last_http = last_proxy_live_http_ms_.load(std::memory_order_relaxed);
        http_proxy = (last_http > 0) && ((now_s - last_http) <= 10000);

        if (proxy_api_.monitoring_enabled() && (ws_proxy || ws_connected) && !(ran_stream && stream_saw_sample)) {
            bool proxy_ok = false;
            std::string proxy_frame = proxy_api_.collect_live_json(&proxy_ok, false);
            if (proxy_ok) {
                fail_streak = 0;
                if ((server_.active_ws_channels() & WS_CH_PROXY) != 0 && !proxy_frame.empty()) {
                    server_.broadcast_channel(WS_CH_PROXY, proxy_frame);
                }
            } else {
                if (fail_streak < 10) ++fail_streak;
            }
        }

        int active_period = std::clamp(poll_ms_.load(std::memory_order_acquire), 500, 1000);
        int period = 5000;
        if (ws_proxy || http_proxy) {
            period = (fail_streak == 0) ? active_period : std::min(15000, 2000 * fail_streak);
        } else if (ws_connected) {
            period = (fail_streak == 0) ? 2000 : 30000;
        }
        auto sleep_until = std::chrono::steady_clock::now() + std::chrono::milliseconds(period);

        std::unique_lock<std::mutex> plk(proxy_wake_mu_);
        proxy_wake_cv_.wait_until(plk, st, sleep_until, [this]() {
            return proxy_refresh_requested_;
        });
    }
}

DnsProbeResult CollectorEngine::run_dns_and_icmp_probe(const std::string& active_upstream) {
    DnsProbeResult res;
    res.ts_ms = now_wall_ms();
    {
        std::time_t now_t = static_cast<std::time_t>(res.ts_ms / 1000);
        struct tm lt{};
        char tbuf[16]{};
        if (::localtime_r(&now_t, &lt) != nullptr) {
            std::snprintf(tbuf, sizeof(tbuf), "%02d:%02d:%02d", lt.tm_hour, lt.tm_min, lt.tm_sec);
        }
        res.time_str = tbuf;
    }

    res.local_rtt_ms = probe_dns_udp("127.0.0.1", 53, "one.one.one.one", 750);

    std::string up_ip;
    uint16_t up_port = 53;
    const bool has_up = parse_upstream_host_port(active_upstream, up_ip, up_port);
    const bool is_local = has_up && (up_ip.rfind("127.", 0) == 0 || up_ip == "::1");
    const std::string ext_ip = (has_up && !is_local) ? up_ip : find_external_dns_ip_for_probe();

    res.upstream_is_local = is_local;
    res.upstream_target = ext_ip;
    res.upstream_icmp_rtt_ms = probe_icmp_ping(ext_ip);

    const std::string unique_dom = "p" + std::to_string(now_steady_us()) + ".one.one.one.one";
    if (has_up && is_local && up_port != 53) {
        double rtt = probe_dns_udp(up_ip, up_port, unique_dom, 900, true);
        if (rtt >= 0.0) {
            res.probe_rtt_ms = rtt;
            res.probe_target = up_ip + ":" + std::to_string(up_port);
            res.probe_domain = unique_dom;
        } else {
            double ext_rtt = probe_dns_udp(ext_ip, 53, "one.one.one.one", 900, false);
            if (ext_rtt >= 0.0) {
                res.probe_rtt_ms = ext_rtt;
                res.probe_target = ext_ip + ":53";
                res.probe_domain = "one.one.one.one";
            } else {
                double loc_uncached = probe_dns_udp("127.0.0.1", 53, unique_dom, 750, true);
                res.probe_rtt_ms = (loc_uncached >= 0.0) ? loc_uncached : res.local_rtt_ms;
                res.probe_target = "127.0.0.1:53";
                res.probe_domain = (loc_uncached >= 0.0) ? unique_dom : "one.one.one.one";
            }
        }
    } else if (has_up && !is_local) {
        double rtt = probe_dns_udp(up_ip, up_port, unique_dom, 900, true);
        if (rtt >= 0.0) {
            res.probe_rtt_ms = rtt;
            res.probe_domain = unique_dom;
        } else {
            res.probe_rtt_ms = probe_dns_udp(up_ip, up_port, "one.one.one.one", 900, false);
            res.probe_domain = "one.one.one.one";
        }
        res.probe_target = up_ip + ":" + std::to_string(up_port);
    } else {
        double ext_rtt = probe_dns_udp(ext_ip, 53, unique_dom, 900, true);
        if (ext_rtt >= 0.0) {
            res.probe_rtt_ms = ext_rtt;
            res.probe_target = ext_ip + ":53";
            res.probe_domain = unique_dom;
        } else {
            double ext_rtt2 = probe_dns_udp(ext_ip, 53, "one.one.one.one", 900, false);
            if (ext_rtt2 >= 0.0) {
                res.probe_rtt_ms = ext_rtt2;
                res.probe_target = ext_ip + ":53";
                res.probe_domain = "one.one.one.one";
            } else {
                double loc_uncached = probe_dns_udp("127.0.0.1", 53, unique_dom, 750, true);
                res.probe_rtt_ms = (loc_uncached >= 0.0) ? loc_uncached : res.local_rtt_ms;
                res.probe_target = "127.0.0.1:53";
                res.probe_domain = (loc_uncached >= 0.0) ? unique_dom : "one.one.one.one";
            }
        }
    }
    res.probe_ok = (res.probe_rtt_ms >= 0.0);
    return res;
}

void CollectorEngine::run_slow_loop(std::stop_token st) {
    bool first = true;
    int cycle = 0;
    while (!st.stop_requested()) {
        bool forced = false;
        {
            std::lock_guard<std::mutex> wlk(slow_wake_mu_);
            forced = std::exchange(slow_refresh_requested_, false);
        }

        int64_t now_s = now_steady_ms();
        if (last_watchdog_check_ms_ == 0 || (now_s - last_watchdog_check_ms_) >= 20000) {
            last_watchdog_check_ms_ = now_s;
            run_truba_watchdog_tick(now_s);
        }
        int64_t last_http = last_api_activity_ms_.load(std::memory_order_relaxed);
        bool has_clients = (server_.ws_client_count() > 0) || (last_http > 0 && (now_s - last_http) < 45000);
        if (first || has_clients || forced) {
            bool pull_extras = first || forced || (cycle % 2 == 0);
            first = false;
            ++cycle;
            int64_t t0 = now_steady_us();

            std::string up;
            {
                std::lock_guard<std::mutex> lk(state_mu_);
                up = active_upstream_;
            }

            DnsProbeResult probe = run_dns_and_icmp_probe(up);
            double wan_rtt = (probe.upstream_icmp_rtt_ms >= 0.0) ? probe.upstream_icmp_rtt_ms : probe.probe_rtt_ms;
            latest_wan_rtt_ms_.store(wan_rtt, std::memory_order_relaxed);
            latest_wan_rtt_sample_ms_.store(now_wall_ms(), std::memory_order_release);

            static constexpr const char* kSnapParams =
                R"({"include_dns":false,"include_sockets":true,"include_topology":true,"include_conntrack":false,"skip_history":true})";
            auto snap_r = ubus_.call_detailed("luci.observatory", "getSnapshot", kSnapParams, 5500);
            if (st.stop_requested()) break;

            UbusCallResult proxy_r, inc_r;
            bool called_proxy_ubus = false;
            std::string direct_proxy_json;
            bool direct_proxy_ok = false;

            if (proxy_api_.monitoring_enabled()) {
                if (proxy_api_.has_endpoint()) {
                    direct_proxy_json = proxy_api_.get_proxy_data_json(&direct_proxy_ok);
                    if (st.stop_requested()) break;
                    if (!direct_proxy_ok) {
                        called_proxy_ubus = true;
                        proxy_r = ubus_.call_detailed("luci.observatory", "getProxyData", "{}", 3500);
                        if (st.stop_requested()) break;
                    }
                } else {
                    called_proxy_ubus = true;
                    proxy_r = ubus_.call_detailed("luci.observatory", "getProxyData", "{}", 3500);
                    if (st.stop_requested()) break;
                }
            }

            if (pull_extras) {
                inc_r = ubus_.call_detailed("luci.observatory", "getIncidents", "{}", 3500);
            }

            double elapsed_ms = static_cast<double>(now_steady_us() - t0) / 1000.0;
            perf_slow_.record(elapsed_ms);
            size_t unacked = alerts_.active_unacked_count();

            std::string discovered_proxy_url;
            std::string discovered_proxy_secret;
            if (called_proxy_ubus) {
                std::string_view valid_proxy;
                if (is_valid_json_object_output(proxy_r, valid_proxy)) {
                    if (auto st_obj = json_extract_raw_field(valid_proxy, "status")) {
                        auto reach = json_extract_raw_field(*st_obj, "reachable");
                        auto api_u = json_extract_string_field(*st_obj, "api_url");
                        if (reach && *reach == "true" && api_u && !api_u->empty()) {
                            discovered_proxy_url = *api_u;
                            if (auto sec = json_extract_string_field(*st_obj, "secret")) {
                                discovered_proxy_secret = *sec;
                            } else if (auto sec2 = json_extract_string_field(*st_obj, "api_secret")) {
                                discovered_proxy_secret = *sec2;
                            }
                        }
                    }
                }
            }

            std::string slow_json;
            {
                std::lock_guard<std::mutex> lk(state_mu_);
                latest_probe_ = probe;
                probe_history_.push_back(probe);
                while (probe_history_.size() > 24) {
                    probe_history_.pop_front();
                }
                std::string_view valid_json;
                if (is_valid_json_object_output(snap_r, valid_json)) {
                    slow_ubus_snapshot_json_.assign(valid_json.data(), valid_json.size());
                }
                if (!proxy_api_.monitoring_enabled()) {
                    slow_proxy_json_ = build_disabled_proxy_json(
                        proxy_api_.configured_url(), !proxy_api_.configured_secret().empty());
                } else if (direct_proxy_ok && !direct_proxy_json.empty()) {
                    slow_proxy_json_ = std::move(direct_proxy_json);
                } else if (called_proxy_ubus && is_valid_json_object_output(proxy_r, valid_json)) {
                    slow_proxy_json_.assign(valid_json.data(), valid_json.size());
                }
                if (pull_extras) {
                    if (is_valid_json_object_output(inc_r, valid_json)) {
                        slow_incidents_json_.assign(valid_json.data(), valid_json.size());
                    }
                }
                slow_json = build_slow_json_locked(unacked);
                latest_slow_json_ = slow_json;
            }

            if (!discovered_proxy_url.empty()) {
                uint64_t before_epoch = proxy_api_.endpoint_epoch();
                proxy_api_.set_discovered_hint(discovered_proxy_url, discovered_proxy_secret);
                ct_.set_discovered_hint(discovered_proxy_url, discovered_proxy_secret);
                if (proxy_api_.endpoint_epoch() != before_epoch) {
                    trigger_proxy_live_refresh();
                    trigger_active_refresh();
                }
            }

            if ((server_.active_ws_channels() & WS_CH_SLOW) != 0) {
                std::string frame;
                frame.reserve(slow_json.size() + 48);
                frame = R"({"type":"slow","schema_version":2,"data":)";
                frame += slow_json;
                frame += "}";
                server_.broadcast_channel(WS_CH_SLOW, frame);
            }
        }

        std::unique_lock<std::mutex> wlk(slow_wake_mu_);
        slow_wake_cv_.wait_for(wlk, st, std::chrono::seconds(15), [this]() {
            return slow_refresh_requested_;
        });
    }
}

void CollectorEngine::write_dns_probe_json_locked(JsonWriter& w) const {
    w.key("dns_probe");
    w.begin_object();
    w.kv_int("ts_ms", latest_probe_.ts_ms);
    w.kv_string("time_str", latest_probe_.time_str);
    w.kv_string("probe_target", latest_probe_.probe_target);
    w.kv_string("probe_domain", latest_probe_.probe_domain);
    w.kv_bool("probe_ok", latest_probe_.probe_ok);
    if (latest_probe_.probe_rtt_ms >= 0.0) w.kv_double("probe_rtt_ms", latest_probe_.probe_rtt_ms, 2);
    else w.kv_null("probe_rtt_ms");
    if (latest_probe_.local_rtt_ms >= 0.0) w.kv_double("local_rtt_ms", latest_probe_.local_rtt_ms, 2);
    else w.kv_null("local_rtt_ms");
    w.kv_string("upstream_target", latest_probe_.upstream_target);
    w.kv_bool("upstream_is_local", latest_probe_.upstream_is_local);
    if (latest_probe_.upstream_icmp_rtt_ms >= 0.0) {
        w.kv_double("upstream_icmp_rtt_ms", latest_probe_.upstream_icmp_rtt_ms, 2);
    } else {
        w.kv_null("upstream_icmp_rtt_ms");
    }
    w.key("latency_samples");
    w.begin_array();
    for (const auto& s : probe_history_) {
        w.begin_object();
        w.kv_int("ts", s.ts_ms / 1000);
        w.kv_int("ts_ms", s.ts_ms);
        w.kv_string("time_str", s.time_str);
        if (s.probe_rtt_ms >= 0.0) {
            w.kv_double("probe_dns_ms", s.probe_rtt_ms, 2);
            w.kv_double("upstream_ms", s.probe_rtt_ms, 2);
        } else {
            w.kv_null("probe_dns_ms");
            w.kv_null("upstream_ms");
        }
        if (s.upstream_icmp_rtt_ms >= 0.0) w.kv_double("upstream_ping_ms", s.upstream_icmp_rtt_ms, 2);
        else w.kv_null("upstream_ping_ms");
        if (s.local_rtt_ms >= 0.0) w.kv_double("local_ms", s.local_rtt_ms, 2);
        else w.kv_null("local_ms");
        w.kv_bool("upstream_is_local_proxy", s.upstream_is_local);
        w.end_object();
    }
    w.end_array();
    w.end_object();
}

std::string CollectorEngine::build_slow_json_locked(size_t unacked_alerts) const {
    JsonWriter w;
    w.begin_object();
    w.kv_int("schema_version", 2);
    w.kv_bool("ctnetlink_active", ctnetlink_.active());
    w.kv_uint("ctnetlink_events", ctnetlink_.events_received());
    w.kv_bool("ebpf_active", ebpf_.available());
    w.kv_string("ubus_backend", UbusClient::backend_name());
    w.kv_string("history_backend", "daemon_bin_ring");
    w.kv_uint("unacked_alerts", unacked_alerts);
    write_dns_probe_json_locked(w);
    w.kv_raw("ubus_snapshot", slow_ubus_snapshot_json_);
    if (proxy_api_.monitoring_enabled()) {
        w.kv_raw("proxy", slow_proxy_json_);
    } else {
        w.kv_raw("proxy", build_disabled_proxy_json(
            proxy_api_.configured_url(), !proxy_api_.configured_secret().empty()));
    }
    w.kv_raw("incidents", slow_incidents_json_);
    w.end_object();
    return w.take();
}

std::string CollectorEngine::build_perf_json() const {
    JsonWriter w;
    w.begin_object();
    w.kv_int("poll_ms", poll_ms_.load(std::memory_order_acquire));
    w.kv_uint("ws_clients", server_.ws_client_count());
    w.key("fast");
    perf_fast_.write_json(w);
    w.key("conntrack");
    perf_ct_.write_json(w);
    w.key("dns");
    perf_dns_.write_json(w);
    w.key("slow");
    perf_slow_.write_json(w);
    w.end_object();
    return w.take();
}

std::string CollectorEngine::build_hello_json() {
    auto ring = proc_.get_ring();
    std::string alerts_json = alerts_.build_alerts_json();
    size_t unacked = alerts_.active_unacked_count();
    std::lock_guard<std::mutex> lk(state_mu_);
    JsonWriter w;
    w.begin_object();
    w.kv_string("type", "hello");
    w.kv_int("schema_version", 2);
    w.kv_int("poll_ms", poll_ms_.load(std::memory_order_acquire));
    w.kv_bool("ctnetlink_active", ctnetlink_.active());
    w.kv_uint("ctnetlink_events", ctnetlink_.events_received());
    w.kv_bool("ebpf_active", ebpf_.available());
    w.kv_string("ubus_backend", UbusClient::backend_name());
    w.kv_string("history_backend", "daemon_bin_ring");
    w.kv_uint("unacked_alerts", unacked);
    if (latest_fast_) {
        w.key("fast");
        ProcNetCollector::write_fast_json(w, *latest_fast_, true, &ring);
    } else {
        w.kv_raw("fast", latest_fast_json_);
    }
    w.kv_raw("conntrack", latest_ct_json_);
    w.kv_raw("dns", latest_dns_json_);
    w.kv_raw("slow", latest_slow_json_);
    w.kv_raw("alerts", alerts_json);
    w.kv_raw("perf", build_perf_json());
    w.end_object();
    return w.take();
}

std::string CollectorEngine::extract_session_id(const HttpRequest& req) const {
    if (auto h = req.header("x-session-id"); !h.empty()) return std::string(h);
    if (auto q = req.query_param("session"); !q.empty()) return std::string(q);
    if (auto q2 = req.query_param("sid"); !q2.empty()) return std::string(q2);
    if (auto c1 = req.cookie("sysauth_https"); !c1.empty()) return std::string(c1);
    if (auto c2 = req.cookie("sysauth_http"); !c2.empty()) return std::string(c2);
    if (auto c3 = req.cookie("sysauth"); !c3.empty()) return std::string(c3);
    return {};
}

void CollectorEngine::cache_session_locked(const std::string& cache_key, int64_t ttl_ms) {
    int64_t now = now_steady_ms();
    for (auto it = session_cache_.begin(); it != session_cache_.end(); ) {
        if (it->second <= now) {
            it = session_cache_.erase(it);
        } else {
            ++it;
        }
    }
    if (!session_cache_.contains(cache_key) && session_cache_.size() >= 64) {
        auto oldest = std::ranges::min_element(session_cache_, [](const auto& a, const auto& b) {
            return a.second < b.second;
        });
        if (oldest != session_cache_.end()) {
            session_cache_.erase(oldest);
        }
    }
    session_cache_[cache_key] = now + ttl_ms;
}

bool CollectorEngine::verify_session_id(const std::string& sid, std::string_view write_func) {
    const bool is_write = !write_func.empty();
    const std::string_view func = is_write ? write_func : std::string_view("getSnapshot");

    if (!is_valid_ubus_sid(sid)) {
        log_auth_reject(sid, func, "invalid_sid");
        return false;
    }
    if (std::ranges::all_of(sid, [](char c) { return c == '0'; })) {
        log_auth_reject(sid, func, "anonymous_sid");
        return false;
    }

    std::string cache_key = sid + ":" + (is_write ? std::string(write_func) : std::string("r"));
    int64_t now = now_steady_ms();
    {
        std::lock_guard<std::mutex> lk(auth_mu_);
        auto it = session_cache_.find(cache_key);
        if (it != session_cache_.end() && it->second > now) return true;
    }

    // 1) Verify ubus session + ACL permission for luci.observatory.<func> via UbusClient
    std::string acc_payload = std::string(R"({"ubus_rpc_session":")") + sid +
        R"(","scope":"ubus","object":"luci.observatory","function":")" + std::string(func) + R"("})";
    auto ares = ubus_.call_detailed("session", "access", acc_payload, 2500);
    if (ares.ok) {
        auto acc_val = json_extract_raw_field(ares.json_body, "access");
        if (acc_val && *acc_val == "true") {
            std::lock_guard<std::mutex> lk(auth_mu_);
            cache_session_locked(cache_key, 15000);
            return true;
        }
        log_auth_reject(sid, func, "acl_denied");
        return false;
    }

    // Never allow filesystem or session.get fallbacks when write ACL is required.
    if (is_write) {
        log_auth_reject(sid, func, ares.timed_out ? "ubus_timeout" : "ubus_denied");
        return false;
    }

    // 2) Fallback to ubus session get ONLY for read-only when session.access method/object was not found
    if (ares.not_found) {
        std::string payload = std::string(R"({"ubus_rpc_session":")") + sid + R"("})";
        auto gres = ubus_.call_detailed("session", "get", payload, 2500);
        if (gres.ok && !gres.json_body.empty() &&
            gres.json_body.front() == '{' && gres.json_body.find("Not found") == std::string::npos) {
            std::lock_guard<std::mutex> lk(auth_mu_);
            cache_session_locked(cache_key, 15000);
            return true;
        }
    }

    // 3) Restricted read-only fallback for legacy LuCI filesystem session in /tmp/luci-sessions/<sid>
    struct stat dir_st{};
    if (::lstat("/tmp/luci-sessions", &dir_st) == 0 && S_ISDIR(dir_st.st_mode)) {
        const uid_t my_uid = ::geteuid();
        const bool dir_owner_ok = (dir_st.st_uid == 0 || dir_st.st_uid == my_uid);
        const bool dir_perm_ok = ((dir_st.st_mode & S_IWOTH) == 0) || ((dir_st.st_mode & S_ISVTX) != 0);
        if (dir_owner_ok && dir_perm_ok) {
            std::string fs_path = "/tmp/luci-sessions/" + sid;
            struct stat st{};
            if (::lstat(fs_path.c_str(), &st) == 0 && S_ISREG(st.st_mode)) {
                const bool file_owner_ok = (st.st_uid == 0 || st.st_uid == my_uid);
                const bool file_perm_ok = ((st.st_mode & S_IWOTH) == 0);
                time_t now_wall = ::time(nullptr);
                long age = static_cast<long>(now_wall - st.st_mtime);
                if (file_owner_ok && file_perm_ok && age >= -60 && age < 86400) {
                    std::lock_guard<std::mutex> lk(auth_mu_);
                    cache_session_locked(cache_key, 15000);
                    return true;
                }
            }
        }
    }

    log_auth_reject(sid, func, ares.timed_out ? "ubus_timeout" : "ubus_denied");
    return false;
}

std::string CollectorEngine::issue_ws_ticket(bool can_write) {
    uint8_t raw[16]{};
    UniqueFd fd(::open("/dev/urandom", O_RDONLY | O_CLOEXEC));
    if (!fd) return {};
    size_t got = 0;
    while (got < sizeof(raw)) {
        ssize_t n = ::read(fd.get(), raw + got, sizeof(raw) - got);
        if (n > 0) {
            got += static_cast<size_t>(n);
        } else if (n < 0 && errno == EINTR) {
            continue;
        } else {
            return {};
        }
    }
    static constexpr char kHex[] = "0123456789abcdef";
    std::string token;
    token.resize(32);
    for (size_t i = 0; i < sizeof(raw); ++i) {
        token[i * 2] = kHex[(raw[i] >> 4) & 0x0F];
        token[i * 2 + 1] = kHex[raw[i] & 0x0F];
    }

    int64_t now = now_steady_ms();
    std::lock_guard<std::mutex> lk(ticket_mu_);
    for (auto it = ws_tickets_.begin(); it != ws_tickets_.end(); ) {
        if (it->second.expiry_ms <= now) {
            it = ws_tickets_.erase(it);
        } else {
            ++it;
        }
    }
    if (ws_tickets_.size() >= 64) {
        auto oldest = std::ranges::min_element(ws_tickets_, [](const auto& a, const auto& b) {
            return a.second.expiry_ms < b.second.expiry_ms;
        });
        if (oldest != ws_tickets_.end()) {
            ws_tickets_.erase(oldest);
        }
    }
    ws_tickets_[token] = WsTicketEntry{now + 30000, can_write};
    return token;
}

bool CollectorEngine::consume_ws_ticket(std::string_view ticket, bool* can_write_out) {
    if (can_write_out) *can_write_out = false;
    if (ticket.size() != 32) return false;
    for (char c : ticket) {
        if (!std::isxdigit(static_cast<unsigned char>(c))) return false;
    }
    int64_t now = now_steady_ms();
    std::lock_guard<std::mutex> lk(ticket_mu_);
    auto it = ws_tickets_.find(std::string(ticket));
    if (it == ws_tickets_.end()) return false;
    bool valid = (it->second.expiry_ms > now);
    bool cw = it->second.can_write;
    ws_tickets_.erase(it);
    if (valid && can_write_out) *can_write_out = cw;
    return valid;
}

bool CollectorEngine::is_authorized(const HttpRequest& req, bool allow_ws_ticket, std::string_view write_func) {
    if (allow_ws_ticket) {
        std::string ticket_raw = req.query_param("ticket");
        std::string_view ticket = trim_sv(unquote_sv(trim_sv(ticket_raw)));
        if (!ticket.empty() && consume_ws_ticket(ticket)) return true;
    }
    if (!require_auth_.load(std::memory_order_acquire)) return true;
    auto test_cand = [this, write_func](std::string_view cand) -> bool {
        std::string_view clean = trim_sv(unquote_sv(trim_sv(cand)));
        return !clean.empty() && verify_session_id(std::string(clean), write_func);
    };
    if (test_cand(req.header("x-session-id"))) return true;
    if (test_cand(req.query_param("session"))) return true;
    if (test_cand(req.query_param("sid"))) return true;
    if (test_cand(req.cookie("sysauth_https"))) return true;
    if (test_cand(req.cookie("sysauth_http"))) return true;
    if (test_cand(req.cookie("sysauth"))) return true;
    return false;
}

HttpResponse CollectorEngine::handle_health(const HttpRequest& /*req*/) {
    JsonWriter w;
    w.begin_object();
    w.kv_bool("ok", true);
    w.kv_int("schema_version", 2);
    w.kv_string("daemon", "observatory_d");
    w.kv_string("version", "2.0-cpp");
    w.kv_int("uptime_ms", now_wall_ms() - started_ms_);
    w.kv_int("poll_ms", poll_ms_.load(std::memory_order_acquire));
    w.kv_uint("ws_clients", server_.ws_client_count());
    w.kv_bool("ctnetlink_active", ctnetlink_.active());
    w.kv_uint("ctnetlink_events", ctnetlink_.events_received());
    w.kv_bool("ebpf_active", ebpf_.available());
    w.kv_string("ubus_backend", UbusClient::backend_name());
    w.kv_string("history_backend", "daemon_bin_ring");
    w.kv_uint("unacked_alerts", alerts_.active_unacked_count());
    w.end_object();
    return HttpResponse{200, "application/json; charset=utf-8", w.take(), {}};
}

HttpResponse CollectorEngine::handle_login(const HttpRequest& req) {
    if (req.method != "POST") {
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }

    const std::string client_key = req.remote_ip.empty() ? std::string("unknown") : req.remote_ip;
    static constexpr int64_t kWindowMs = 60000;
    static constexpr size_t kMaxFails = 10;

    {
        int64_t now = now_steady_ms();
        std::lock_guard<std::mutex> lk(login_rl_mu_);
        auto it = login_failures_by_ip_.find(client_key);
        if (it != login_failures_by_ip_.end()) {
            while (!it->second.empty() && (now - it->second.front()) >= kWindowMs) {
                it->second.pop_front();
            }
            if (it->second.size() >= kMaxFails) {
                return HttpResponse{429, "application/json; charset=utf-8",
                                    R"({"ok":false,"error":"too_many_attempts"})", "Retry-After: 60\r\n"};
            }
        }
    }

    auto record_failure = [&]() {
        int64_t now = now_steady_ms();
        std::lock_guard<std::mutex> lk(login_rl_mu_);
        for (auto it = login_failures_by_ip_.begin(); it != login_failures_by_ip_.end(); ) {
            while (!it->second.empty() && (now - it->second.front()) >= kWindowMs) {
                it->second.pop_front();
            }
            if (it->second.empty() && it->first != client_key) {
                it = login_failures_by_ip_.erase(it);
            } else {
                ++it;
            }
        }
        if (!login_failures_by_ip_.contains(client_key) && login_failures_by_ip_.size() >= 256) {
            login_failures_by_ip_.erase(login_failures_by_ip_.begin());
        }
        login_failures_by_ip_[client_key].push_back(now);
    };

    auto user = json_extract_string_field(req.body, "username");
    auto pass = json_extract_string_field(req.body, "password");
    if (!user || !is_valid_username(*user) || !pass) {
        record_failure();
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_credentials_format"})", {}};
    }

    std::string arg = R"({"username":)" + json_escape_str(*user) + R"(,"password":)" + json_escape_str(*pass) + "}";
    auto res = ubus_.call_detailed("session", "login", arg, 3000);
    if (!res.ok) {
        record_failure();
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"auth_failed"})", {}};
    }
    auto sid = json_extract_string_field(res.json_body, "ubus_rpc_session");
    if (!sid || !is_valid_ubus_sid(*sid)) {
        record_failure();
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"auth_failed"})", {}};
    }

    {
        std::lock_guard<std::mutex> lk(login_rl_mu_);
        login_failures_by_ip_.erase(client_key);
    }

    JsonWriter w;
    w.begin_object();
    w.kv_bool("ok", true);
    w.kv_int("schema_version", 2);
    w.kv_string("sid", *sid);
    w.kv_string("username", *user);
    w.end_object();

    std::string extra = "Set-Cookie: sysauth_http=" + *sid + "; Path=/; HttpOnly; SameSite=Lax\r\n";
    return HttpResponse{200, "application/json; charset=utf-8", w.take(), std::move(extra)};
}

HttpResponse CollectorEngine::handle_ws_ticket(const HttpRequest& req) {
    if (!is_authorized(req, false)) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    if (req.method != "POST") {
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }
    mark_api_activity();
    const bool can_write = is_authorized(req, false, "setConfig");
    std::string ticket = issue_ws_ticket(can_write);
    if (ticket.empty()) {
        return HttpResponse{500, "application/json; charset=utf-8", R"({"ok":false,"error":"ticket_generation_failed"})", {}};
    }
    JsonWriter w;
    w.begin_object();
    w.kv_bool("ok", true);
    w.kv_int("schema_version", 2);
    w.kv_string("ticket", ticket);
    w.kv_int("ttl_ms", 30000);
    w.end_object();
    return HttpResponse{200, "application/json; charset=utf-8", w.take(), {}};
}

HttpResponse CollectorEngine::handle_snapshot(const HttpRequest& req) {
    if (!is_authorized(req, false)) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    mark_api_activity();
    auto ring = proc_.get_ring();
    size_t unacked = alerts_.active_unacked_count();
    std::lock_guard<std::mutex> lk(state_mu_);
    JsonWriter w;
    w.begin_object();
    w.kv_bool("ok", true);
    w.kv_int("schema_version", 2);
    w.kv_int("timestamp_ms", now_wall_ms());
    w.kv_int("poll_ms", poll_ms_.load(std::memory_order_acquire));
    w.kv_bool("ctnetlink_active", ctnetlink_.active());
    w.kv_uint("ctnetlink_events", ctnetlink_.events_received());
    w.kv_bool("ebpf_active", ebpf_.available());
    w.kv_string("ubus_backend", UbusClient::backend_name());
    w.kv_string("history_backend", "daemon_bin_ring");
    w.kv_uint("unacked_alerts", unacked);
    if (latest_fast_) {
        w.key("fast");
        ProcNetCollector::write_fast_json(w, *latest_fast_, true, &ring);
    } else {
        w.kv_raw("fast", latest_fast_json_);
    }
    w.kv_raw("conntrack", latest_ct_json_);
    w.kv_raw("dns", latest_dns_json_);
    w.kv_raw("slow", latest_slow_json_);
    w.kv_raw("perf", build_perf_json());
    w.end_object();
    return HttpResponse{200, "application/json; charset=utf-8", w.take(), {}};
}

HttpResponse CollectorEngine::handle_luci_fast(const HttpRequest& req) {
    if (!is_authorized(req, false)) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    mark_api_activity();
    int64_t t0 = now_steady_us();
    bool include_ring = (req.query_param("include_ring") == "1" || req.query_param("include_ring") == "true");
    std::vector<FastRingSample> ring;
    if (include_ring) ring = proc_.get_ring();

    std::shared_ptr<const FastSnapshot> snap;
    {
        std::lock_guard<std::mutex> lk(state_mu_);
        snap = latest_fast_;
    }
    if (!snap) {
        return HttpResponse{503, "application/json; charset=utf-8", R"({"ok":false,"error":"not_ready"})", {}};
    }

    JsonWriter w;
    w.begin_object();
    w.kv_int("schema_version", 2);
    w.kv_int("timestamp_ms", snap->ts_ms);
    w.key("router");
    w.begin_object();
    w.kv_uint("uptime", snap->router.uptime);
    w.kv_string("load", snap->router.load);
    w.kv_double("cpu_pct", snap->router.cpu_pct, 1);
    w.kv_double("mem_used_pct", snap->router.mem_used_pct, 1);
    w.kv_uint("conntrack_count", snap->router.conntrack_count);
    w.kv_uint("conntrack_max", snap->router.conntrack_max);
    w.end_object();

    w.key("interfaces");
    w.begin_array();
    for (const auto& i : snap->interfaces) {
        w.begin_object();
        w.kv_string("name", i.name);
        w.kv_string("state", i.state);
        w.kv_double("rx_bps", i.rx_bps, 1);
        w.kv_double("tx_bps", i.tx_bps, 1);
        w.kv_double("rx_pps", i.rx_pps, 1);
        w.kv_double("tx_pps", i.tx_pps, 1);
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
        w.kv_double("err_rate", i.err_rate, 2);
        w.kv_double("drop_rate", i.drop_rate, 2);
        w.end_object();
    }
    w.end_array();

    w.key("data_plane");
    write_data_plane_json(w, snap->data_plane);

    if (include_ring) {
        w.key("ring");
        w.begin_array();
        for (const auto& s : ring) {
            w.begin_object();
            w.kv_int("ts_ms", s.ts_ms);
            w.key("sys");
            w.begin_object();
            w.kv_double("cpu_pct", s.cpu_pct, 1);
            w.kv_double("mem_used_pct", s.mem_used_pct, 1);
            w.kv_uint("conntrack_count", s.conntrack_count);
            w.end_object();
            w.key("ifaces");
            w.begin_object();
            for (const auto& [ifn, bps] : s.ifaces) {
                w.key(ifn);
                w.begin_object();
                w.kv_double("rx_bps", bps.first, 1);
                w.kv_double("tx_bps", bps.second, 1);
                w.end_object();
            }
            w.end_object();
            w.end_object();
        }
        w.end_array();
    }

    double ms = static_cast<double>(now_steady_us() - t0) / 1000.0;
    w.key("perf");
    w.begin_object();
    w.kv_double("total_ms", ms, 2);
    w.kv_bool("daemon", true);
    w.end_object();
    w.end_object();
    return HttpResponse{200, "application/json; charset=utf-8", w.take(), {}};
}

HttpResponse CollectorEngine::handle_luci_snapshot(const HttpRequest& req) {
    if (!is_authorized(req, false)) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    mark_api_activity();
    int64_t t0 = now_steady_us();
    size_t unacked = alerts_.active_unacked_count();
    std::lock_guard<std::mutex> lk(state_mu_);
    JsonWriter w;
    w.begin_object();
    w.kv_bool("ok", true);
    w.kv_int("schema_version", 2);
    w.kv_int("timestamp_ms", now_wall_ms());
    w.kv_bool("ctnetlink_active", ctnetlink_.active());
    w.kv_uint("ctnetlink_events", ctnetlink_.events_received());
    w.kv_bool("ebpf_active", ebpf_.available());
    w.kv_string("ubus_backend", UbusClient::backend_name());
    w.kv_string("history_backend", "daemon_bin_ring");
    w.kv_uint("unacked_alerts", unacked);
    w.kv_raw("ubus_base", slow_ubus_snapshot_json_);
    w.kv_raw("fast", latest_fast_json_);
    w.kv_raw("conntrack", latest_ct_json_);
    w.kv_raw("dns", latest_dns_json_);
    write_dns_probe_json_locked(w);
    w.kv_raw("perf", build_perf_json());
    w.kv_double("serve_ms", static_cast<double>(now_steady_us() - t0) / 1000.0, 2);
    w.end_object();
    return HttpResponse{200, "application/json; charset=utf-8", w.take(), {}};
}

HttpResponse CollectorEngine::handle_luci_cached_json(const HttpRequest& req, const std::string& which) {
    if (!is_authorized(req, false)) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    mark_api_activity();
    std::lock_guard<std::mutex> lk(state_mu_);
    if (which == "proxy" && !proxy_api_.monitoring_enabled()) {
        return HttpResponse{200, "application/json; charset=utf-8",
                            build_disabled_proxy_json(
                                proxy_api_.configured_url(), !proxy_api_.configured_secret().empty()), {}};
    }
    const std::string* src = nullptr;
    if (which == "proxy") src = &slow_proxy_json_;
    else if (which == "incidents") src = &slow_incidents_json_;
    if (!src || *src == "null" || src->empty()) {
        return HttpResponse{503, "application/json; charset=utf-8", R"({"ok":false,"error":"warming_up"})", {}};
    }
    return HttpResponse{200, "application/json; charset=utf-8", *src, {}};
}

HttpResponse CollectorEngine::handle_history(const HttpRequest& req) {
    if (!is_authorized(req, false)) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    if (req.method != "GET") {
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }
    mark_api_activity();
    std::string range = req.query_param("range");
    if (range.empty()) range = "1h";
    return HttpResponse{200, "application/json; charset=utf-8", history_store_.build_history_json(range), {}};
}

HttpResponse CollectorEngine::handle_history_clear(const HttpRequest& req) {
    if (!is_authorized(req, false, "clearHistory")) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    if (req.method != "POST") {
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }
    mark_api_activity();
    history_store_.clear();
    return HttpResponse{200, "application/json; charset=utf-8", R"({"ok":true,"schema_version":2})", {}};
}

HttpResponse CollectorEngine::handle_alerts(const HttpRequest& req) {
    if (!is_authorized(req, false)) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    if (req.method != "GET") {
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }
    mark_api_activity();
    return HttpResponse{200, "application/json; charset=utf-8", alerts_.build_alerts_json(), {}};
}

HttpResponse CollectorEngine::handle_alerts_ack(const HttpRequest& req) {
    if (!is_authorized(req, false, "setConfig")) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    if (req.method != "POST") {
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }
    mark_api_activity();
    auto id_opt = json_extract_int_field(req.body, "id");
    if (!id_opt || *id_opt <= 0) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_alert_id"})", {}};
    }
    bool found = alerts_.ack(static_cast<uint64_t>(*id_opt));
    JsonWriter w;
    w.begin_object();
    w.kv_bool("ok", true);
    w.kv_int("schema_version", 2);
    w.kv_bool("found", found);
    w.kv_uint("id", static_cast<uint64_t>(*id_opt));
    w.kv_uint("unacked", alerts_.active_unacked_count());
    w.end_object();
    return HttpResponse{200, "application/json; charset=utf-8", w.take(), {}};
}

HttpResponse CollectorEngine::handle_alerts_clear(const HttpRequest& req) {
    if (!is_authorized(req, false, "setConfig")) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    if (req.method != "POST") {
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }
    mark_api_activity();
    alerts_.clear();
    return HttpResponse{200, "application/json; charset=utf-8", R"({"ok":true,"schema_version":2,"unacked":0})", {}};
}

HttpResponse CollectorEngine::handle_perf(const HttpRequest& req) {
    if (!is_authorized(req, false)) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    return HttpResponse{200, "application/json; charset=utf-8", build_perf_json(), {}};
}

HttpResponse CollectorEngine::handle_perf_reset(const HttpRequest& req) {
    if (!is_authorized(req, false, "setConfig")) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    if (req.method != "POST") {
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }
    perf_fast_.reset();
    perf_ct_.reset();
    perf_dns_.reset();
    perf_slow_.reset();
    return HttpResponse{200, "application/json; charset=utf-8", R"({"ok":true,"schema_version":2})", {}};
}

HttpResponse CollectorEngine::handle_rpc(const HttpRequest& req) {
    if (req.method != "POST") {
        if (!is_authorized(req, false)) {
            return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
        }
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }

    auto method = json_extract_string_field(req.body, "method");
    if (!method || !is_allowed_rpc_method(*method)) {
        if (!is_authorized(req, false)) {
            return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
        }
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_rpc_method"})", {}};
    }

    const bool is_write_acl = is_mutating_rpc_method(*method) || (*method == "testProxyDelay");
    std::string_view write_func = is_write_acl ? std::string_view(*method) : std::string_view{};
    if (!is_authorized(req, false, write_func)) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    mark_api_activity();
    auto params = json_extract_raw_field(req.body, "params");
    std::string param_json = (params && !params->empty() && (*params)[0] == '{') ? std::string(*params) : "{}";

    if (*method == "setConfig") {
        apply_set_config_json(param_json);
    } else if (*method == "clearHistory") {
        history_store_.clear();
    }

    if (*method == "getProxyData" && !proxy_api_.monitoring_enabled()) {
        JsonWriter w;
        w.begin_object();
        w.kv_bool("ok", true);
        w.kv_int("schema_version", 2);
        w.kv_raw("result", build_disabled_proxy_json(
            proxy_api_.configured_url(), !proxy_api_.configured_secret().empty()));
        w.end_object();
        return HttpResponse{200, "application/json; charset=utf-8", w.take(), {}};
    }

    const int rpc_timeout_ms = (*method == "installSystemPackages" || *method == "removeSystemPackages")
        ? 60000
        : ((*method == "toggleFirewallRule" || *method == "saveFirewallZone" || *method == "toggleFirewallForwarding") ? 15000 : 8000);
    auto res = ubus_.call_detailed("luci.observatory", *method, param_json, rpc_timeout_ms);
    if (!res.ok) {
        JsonWriter w;
        w.begin_object();
        w.kv_bool("ok", false);
        w.kv_string("error", res.timed_out ? "ubus_timeout" : "ubus_call_failed");
        w.kv_string("detail", res.json_body.empty() ? res.error : res.json_body);
        w.end_object();
        return HttpResponse{502, "application/json; charset=utf-8", w.take(), {}};
    }

    if (*method == "setConfig") {
        load_uci_settings();
        apply_set_config_json(param_json);
        dns_.invalidate_config_cache();
        std::unordered_set<std::string> cur_local_ips;
        if (auto fcur = proc_.collect_fast(false); !fcur.local_ips.empty()) {
            cur_local_ips = std::move(fcur.local_ips);
        }
        auto dsnap = dns_.poll_and_snapshot(150, 25, 0, cur_local_ips);
        JsonWriter dw;
        DnsLogCollector::write_dns_json(dw, dsnap);
        std::string fresh_dns = dw.take();
        {
            std::lock_guard<std::mutex> slk(state_mu_);
            latest_dns_json_ = fresh_dns;
            if (!dsnap.active_upstream.empty()) {
                active_upstream_ = dsnap.active_upstream;
            }
        }
        if ((server_.active_ws_channels() & WS_CH_DNS) != 0) {
            std::string dns_frame;
            dns_frame.reserve(fresh_dns.size() + 48);
            dns_frame = R"({"type":"dns","schema_version":2,"data":)";
            dns_frame += fresh_dns;
            dns_frame += "}";
            server_.broadcast_channel(WS_CH_DNS, dns_frame);
        }
    } else if (*method == "clearDnsCache") {
        dns_.invalidate_config_cache();
    }

    if (is_mutating_rpc_method(*method)) {
        trigger_slow_refresh();
    }

    std::string out = trim_sv(res.json_body).empty() ? "{}" : res.json_body;
    JsonWriter w;
    w.begin_object();
    w.kv_bool("ok", true);
    w.kv_int("schema_version", 2);
    w.kv_raw("result", out);
    w.end_object();
    return HttpResponse{200, "application/json; charset=utf-8", w.take(), {}};
}

HttpResponse CollectorEngine::handle_proxy_rules(const HttpRequest& req) {
    if (!is_authorized(req, false)) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    if (req.method != "GET") {
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }
    mark_api_activity();
    return HttpResponse{200, "application/json; charset=utf-8", proxy_api_.get_rules_json(), {}};
}

HttpResponse CollectorEngine::handle_proxy_test_domain(const HttpRequest& req) {
    if (!is_authorized(req, false)) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    if (req.method != "POST") {
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }
    mark_api_activity();
    auto target = json_extract_string_field(req.body, "target");
    if (!target || trim_sv(*target).empty()) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"schema_version":2,"error":"invalid_target"})", {}};
    }
    auto qtype = json_extract_string_field(req.body, "qtype");
    return HttpResponse{200, "application/json; charset=utf-8", proxy_api_.test_domain_json(*target, qtype ? *qtype : "A"), {}};
}

HttpResponse CollectorEngine::handle_proxy_providers(const HttpRequest& req) {
    if (!is_authorized(req, false)) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    if (req.method != "GET") {
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }
    mark_api_activity();
    return HttpResponse{200, "application/json; charset=utf-8", proxy_api_.get_providers_json(), {}};
}

HttpResponse CollectorEngine::handle_proxy_provider_update(const HttpRequest& req) {
    if (!is_authorized(req, false, "updateProxyProvider")) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    if (req.method != "POST") {
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }
    mark_api_activity();
    auto kind = json_extract_string_field(req.body, "kind");
    auto name = json_extract_string_field(req.body, "name");
    if (!kind || !name) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"schema_version":2,"error":"invalid_params"})", {}};
    }
    std::string body = proxy_api_.update_provider_json(*kind, *name);
    if (body.find("\"ok\":true") != std::string::npos) {
        trigger_slow_refresh();
    }
    return HttpResponse{200, "application/json; charset=utf-8", std::move(body), {}};
}

HttpResponse CollectorEngine::handle_proxy_maintenance(const HttpRequest& req) {
    if (!is_authorized(req, false, "proxyMaintenance")) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    if (req.method != "POST") {
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }
    mark_api_activity();
    auto action = json_extract_string_field(req.body, "action");
    if (!action || trim_sv(*action).empty()) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"schema_version":2,"error":"invalid_action"})", {}};
    }
    std::string body = proxy_api_.maintenance_json(*action);
    if (body.find("\"ok\":true") != std::string::npos) {
        trigger_slow_refresh();
    }
    return HttpResponse{200, "application/json; charset=utf-8", std::move(body), {}};
}

HttpResponse CollectorEngine::handle_proxy_close_batch(const HttpRequest& req) {
    if (!is_authorized(req, false, "closeProxyConn")) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    if (req.method != "POST") {
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }
    mark_api_activity();
    auto ids = ProxyApiClient::parse_json_string_array_field(req.body, "ids");
    if (ids.empty()) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"schema_version":2,"error":"invalid_ids"})", {}};
    }
    std::string body = proxy_api_.close_batch_json(ids);
    if (body.find("\"ok\":true") != std::string::npos) {
        trigger_slow_refresh();
    }
    return HttpResponse{200, "application/json; charset=utf-8", std::move(body), {}};
}

HttpResponse CollectorEngine::handle_proxy_logs(const HttpRequest& req) {
    if (!is_authorized(req, false)) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    if (req.method != "GET") {
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }
    mark_api_activity();
    std::string level = req.query_param("level");
    if (level.empty()) level = "info";
    size_t limit = 150;
    if (std::string lim_s = req.query_param("limit"); !lim_s.empty()) {
        if (auto lv = parse_u64(lim_s)) {
            limit = static_cast<size_t>(std::clamp<uint64_t>(*lv, 1, 200));
        }
    }
    return HttpResponse{200, "application/json; charset=utf-8", proxy_api_.get_logs_json(level, limit), {}};
}

HttpResponse CollectorEngine::handle_proxy_live(const HttpRequest& req) {
    if (!is_authorized(req, false)) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    if (req.method != "GET") {
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }
    mark_api_activity();
    int64_t now_s = now_steady_ms();
    int64_t prev_http = last_proxy_live_http_ms_.exchange(now_s, std::memory_order_relaxed);
    if (prev_http == 0 || (now_s - prev_http) > 10000) {
        trigger_proxy_live_refresh();
    }
    std::string inc_p = req.query_param("include_ring");
    bool include_ring = (inc_p == "1" || inc_p == "true");
    return HttpResponse{200, "application/json; charset=utf-8", proxy_api_.collect_live_json(nullptr, include_ring), {}};
}

HttpResponse CollectorEngine::handle_proxy_mode(const HttpRequest& req) {
    if (!is_authorized(req, false, "setProxyMode")) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    if (req.method != "POST") {
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }
    mark_api_activity();
    auto mode = json_extract_string_field(req.body, "mode");
    if (!mode) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"schema_version":2,"error":"invalid_mode"})", {}};
    }
    std::string body = proxy_api_.set_mode_json(*mode);
    if (body.find("\"status\":\"ok\"") != std::string::npos) {
        trigger_slow_refresh();
    }
    return HttpResponse{200, "application/json; charset=utf-8", std::move(body), {}};
}

HttpResponse CollectorEngine::handle_proxy_select(const HttpRequest& req) {
    if (!is_authorized(req, false, "selectProxyNode")) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    if (req.method != "POST") {
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }
    mark_api_activity();
    auto group = json_extract_string_field(req.body, "group");
    auto node = json_extract_string_field(req.body, "node");
    if (!group || !node) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"schema_version":2,"error":"invalid_params"})", {}};
    }
    std::string body = proxy_api_.select_node_json(*group, *node);
    if (body.find("\"status\":\"ok\"") != std::string::npos) {
        trigger_slow_refresh();
    }
    return HttpResponse{200, "application/json; charset=utf-8", std::move(body), {}};
}

HttpResponse CollectorEngine::handle_proxy_delay(const HttpRequest& req) {
    if (!is_authorized(req, false, "testProxyDelay")) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    if (req.method != "POST") {
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }
    mark_api_activity();
    auto name = json_extract_string_field(req.body, "name");
    if (!name) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"schema_version":2,"error":"invalid_name"})", {}};
    }
    auto url = json_extract_string_field(req.body, "url");
    int timeout_ms = 3000;
    if (auto tout = json_extract_int_field(req.body, "timeout")) {
        timeout_ms = static_cast<int>(*tout);
    } else if (auto tout_s = json_extract_string_field(req.body, "timeout")) {
        if (auto tv = parse_i64(*tout_s)) timeout_ms = static_cast<int>(*tv);
    }
    return HttpResponse{200, "application/json; charset=utf-8",
                        proxy_api_.test_delay_json(*name, url ? *url : "", timeout_ms), {}};
}

HttpResponse CollectorEngine::handle_proxy_close(const HttpRequest& req) {
    if (!is_authorized(req, false, "closeProxyConn")) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    if (req.method != "POST") {
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }
    mark_api_activity();
    auto id = json_extract_string_field(req.body, "id");
    std::string body = proxy_api_.close_conn_json(id ? *id : "");
    if (body.find("\"status\":\"ok\"") != std::string::npos) {
        trigger_slow_refresh();
    }
    return HttpResponse{200, "application/json; charset=utf-8", std::move(body), {}};
}

namespace {

bool percent_decode_strict(std::string_view in, std::string& out) {
    out.clear();
    out.reserve(in.size());
    auto hex_val = [](char c) -> int {
        if (c >= '0' && c <= '9') return c - '0';
        if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
        if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
        return -1;
    };
    for (size_t i = 0; i < in.size(); ++i) {
        char ch = in[i];
        if (ch == '\0') return false;
        if (ch == '%') {
            if (i + 2 >= in.size()) return false;
            int hi = hex_val(in[i + 1]);
            int lo = hex_val(in[i + 2]);
            if (hi < 0 || lo < 0) return false;
            unsigned char dec = static_cast<unsigned char>((hi << 4) | lo);
            if (dec == 0) return false;
            out.push_back(static_cast<char>(dec));
            i += 2;
        } else {
            out.push_back(ch);
        }
    }
    return true;
}

bool mkdir_p(const std::string& dir) {
    if (dir.empty()) return false;
    std::string cur;
    cur.reserve(dir.size());
    size_t pos = 0;
    if (dir[0] == '/') {
        cur.push_back('/');
        pos = 1;
    }
    while (pos <= dir.size()) {
        size_t sl = dir.find('/', pos);
        if (sl == std::string::npos) sl = dir.size();
        if (sl > pos) {
            if (!cur.empty() && cur.back() != '/') cur.push_back('/');
            cur.append(dir.data() + pos, sl - pos);
            struct stat st{};
            if (::stat(cur.c_str(), &st) != 0) {
                if (::mkdir(cur.c_str(), 0755) != 0 && errno != EEXIST) {
                    return false;
                }
            } else if (!S_ISDIR(st.st_mode)) {
                return false;
            }
        }
        if (sl == dir.size()) break;
        pos = sl + 1;
    }
    return true;
}

bool is_valid_geo_filename(std::string_view name, std::string& ext_lower_out) {
    ext_lower_out.clear();
    if (name.empty() || name.size() > 96) return false;
    if (name.find("..") != std::string_view::npos) return false;
    for (char c : name) {
        unsigned char uc = static_cast<unsigned char>(c);
        if (!(std::isalnum(uc) || c == '.' || c == '_' || c == '-')) return false;
    }
    size_t dot = name.rfind('.');
    if (dot == std::string_view::npos || dot == 0 || dot + 1 >= name.size()) return false;
    std::string ext = to_lower_ascii(name.substr(dot));
    if (ext != ".dat" && ext != ".srs" && ext != ".json" && ext != ".txt" && ext != ".lst") {
        return false;
    }
    ext_lower_out = std::move(ext);
    return true;
}

bool has_prefix_allowlisted(std::string_view p) {
    static constexpr std::string_view kPrefixes[] = {
        "/tmp/truba_proxy/geo/",
        "/etc/truba_proxy/geo/",
        "/etc/truba_proxy/lists/",
        "/etc/truba_proxy/rulesets/",
        "/mnt/",
    };
    for (std::string_view pre : kPrefixes) {
        if (p.rfind(pre, 0) == 0 && p.size() > pre.size()) return true;
    }
    return false;
}

std::string parse_uci_truba_option(std::string_view key_name) {
    std::string uci_text;
    if (!read_file_to_string("/etc/config/truba_proxy", uci_text, 65536)) return {};
    bool in_main = false;
    size_t pos = 0;
    while (pos < uci_text.size()) {
        size_t nl = uci_text.find('\n', pos);
        if (nl == std::string_view::npos) nl = uci_text.size();
        std::string_view line = trim_sv(std::string_view(uci_text).substr(pos, nl - pos));
        pos = (nl < uci_text.size()) ? (nl + 1) : nl;
        if (line.empty() || line.front() == '#') continue;
        auto next_tok = [](std::string_view& sv) -> std::string_view {
            sv = trim_sv(sv);
            if (sv.empty()) return {};
            if (sv.front() == '\'' || sv.front() == '"') {
                char q = sv.front();
                size_t end = sv.find(q, 1);
                if (end == std::string_view::npos) {
                    std::string_view r = sv.substr(1);
                    sv = {};
                    return r;
                }
                std::string_view r = sv.substr(1, end - 1);
                sv = sv.substr(end + 1);
                return r;
            }
            size_t sp = 0;
            while (sp < sv.size() && sv[sp] != ' ' && sv[sp] != '\t') ++sp;
            std::string_view r = sv.substr(0, sp);
            sv = sv.substr(sp);
            return r;
        };
        std::string_view rest = line;
        std::string_view kw = next_tok(rest);
        if (kw == "config") {
            std::string_view sec_type = next_tok(rest);
            std::string_view sec_name = next_tok(rest);
            in_main = (sec_type == "main" && (sec_name.empty() || sec_name == "settings"));
        } else if (in_main && kw == "option") {
            std::string_view k = next_tok(rest);
            std::string_view v = next_tok(rest);
            if (k == key_name) return std::string(v);
        }
    }
    return {};
}

bool check_fs_free_space(const std::string& target_dir, uint64_t payload_bytes, uint64_t margin_bytes) {
    struct statvfs stv{};
    std::string probe = target_dir.empty() ? "/" : target_dir;
    while (probe.size() > 1 && ::statvfs(probe.c_str(), &stv) != 0) {
        size_t sl = probe.rfind('/');
        if (sl == std::string::npos || sl == 0) {
            probe = "/";
            break;
        }
        probe.resize(sl);
    }
    if (::statvfs(probe.c_str(), &stv) != 0) return false;
    const uint64_t avail_bytes = static_cast<uint64_t>(stv.f_bavail) * static_cast<uint64_t>(stv.f_frsize);
    return avail_bytes >= payload_bytes + margin_bytes;
}

bool write_buffer_atomic(const std::string& dest_path, const std::string& body) {
    const std::string tmp_path = dest_path + ".tmp";
    FILE* f = std::fopen(tmp_path.c_str(), "wb");
    if (!f) return false;
    const bool written = body.empty() || (std::fwrite(body.data(), 1, body.size(), f) == body.size());
    const bool closed = (std::fclose(f) == 0);
    if (!written || !closed) {
        ::unlink(tmp_path.c_str());
        return false;
    }
    if (std::rename(tmp_path.c_str(), dest_path.c_str()) != 0) {
        ::unlink(tmp_path.c_str());
        return false;
    }
    return true;
}

std::string resolve_existing_geo_path(const std::string& resolved_path) {
    struct stat st_req{};
    const bool req_ok = (::stat(resolved_path.c_str(), &st_req) == 0 && st_req.st_size > 0);
    size_t sl = resolved_path.rfind('/');
    if (sl == std::string::npos || sl + 1 >= resolved_path.size()) return resolved_path;
    const std::string fname = resolved_path.substr(sl + 1);
    const std::string ram_cand = "/tmp/truba_proxy/geo/" + fname;
    const std::string flash_cand = "/etc/truba_proxy/geo/" + fname;
    if (req_ok) {
        if (resolved_path != ram_cand) {
            struct stat st_ram{};
            if (::stat(ram_cand.c_str(), &st_ram) == 0 && st_ram.st_size == st_req.st_size && st_ram.st_mtime >= st_req.st_mtime) {
                return ram_cand;
            }
        }
        return resolved_path;
    }
    struct stat st_alt{};
    if (resolved_path != ram_cand && ::stat(ram_cand.c_str(), &st_alt) == 0 && st_alt.st_size > 0) return ram_cand;
    if (resolved_path != flash_cand && ::stat(flash_cand.c_str(), &st_alt) == 0 && st_alt.st_size > 0) return flash_cand;
    return resolved_path;
}

bool is_allowlisted_geo_path(const std::string& path, std::string& resolved_out) {
    resolved_out.clear();
    if (path.empty() || path.size() > 512) return false;
    if (path.find('\0') != std::string::npos || path.find("..") != std::string::npos) return false;
    if (!has_prefix_allowlisted(path)) return false;

    char buf[PATH_MAX]{};
    if (::realpath(path.c_str(), buf) != nullptr) {
        std::string real_p(buf);
        if (!has_prefix_allowlisted(real_p)) return false;
        resolved_out = std::move(real_p);
        return true;
    }
    // If file does not exist yet, verify parent directory resolves inside allowlist
    size_t sl = path.rfind('/');
    if (sl == std::string::npos || sl == 0) return false;
    std::string parent = path.substr(0, sl);
    if (::realpath(parent.c_str(), buf) != nullptr) {
        std::string real_parent(buf);
        if (real_parent.empty() || real_parent.back() != '/') real_parent.push_back('/');
        std::string candidate = real_parent + path.substr(sl + 1);
        if (!has_prefix_allowlisted(candidate)) return false;
        resolved_out = std::move(candidate);
        return true;
    }
    return false;
}

}  // namespace

// ---- TrubaWatchdog ---------------------------------------------------------

bool TrubaWatchdog::parse_uci_watchdog_active(std::string_view uci_text) noexcept {
    bool in_main = false;
    std::string mode;
    std::string enabled;
    std::string watchdog_enabled;

    size_t pos = 0;
    while (pos < uci_text.size()) {
        size_t nl = uci_text.find('\n', pos);
        if (nl == std::string_view::npos) nl = uci_text.size();
        std::string_view line = trim_sv(uci_text.substr(pos, nl - pos));
        pos = (nl < uci_text.size()) ? (nl + 1) : nl;

        if (line.empty() || line.front() == '#') continue;

        auto next_tok = [](std::string_view& sv) -> std::string_view {
            sv = trim_sv(sv);
            if (sv.empty()) return {};
            if (sv.front() == '\'' || sv.front() == '"') {
                char q = sv.front();
                size_t end = sv.find(q, 1);
                if (end == std::string_view::npos) {
                    std::string_view r = sv.substr(1);
                    sv = {};
                    return r;
                }
                std::string_view r = sv.substr(1, end - 1);
                sv = sv.substr(end + 1);
                return r;
            }
            size_t sp = 0;
            while (sp < sv.size() && sv[sp] != ' ' && sv[sp] != '\t') ++sp;
            std::string_view r = sv.substr(0, sp);
            sv = sv.substr(sp);
            return r;
        };

        std::string_view rest = line;
        std::string_view kw = next_tok(rest);
        if (kw == "config") {
            std::string_view sec_type = next_tok(rest);
            std::string_view sec_name = next_tok(rest);
            in_main = (sec_type == "main" && (sec_name.empty() || sec_name == "settings"));
        } else if (in_main && kw == "option") {
            std::string_view key = next_tok(rest);
            std::string_view val = next_tok(rest);
            if (key == "mode") mode = std::string(val);
            else if (key == "enabled") enabled = std::string(val);
            else if (key == "watchdog_enabled") watchdog_enabled = std::string(val);
        }
    }
    return mode == "managed" && enabled == "1" && watchdog_enabled == "1";
}

pid_t TrubaWatchdog::read_pid_file(std::string_view path) noexcept {
    std::string content;
    if (!read_file_to_string(std::string(path).c_str(), content, 64)) return -1;
    auto v = parse_i64(trim_sv(content));
    if (!v || *v <= 1 || *v > 4194304) return -1;
    return static_cast<pid_t>(*v);
}

bool TrubaWatchdog::is_pid_alive(pid_t pid) noexcept {
    if (pid <= 1) return false;
    std::string stat_path = "/proc/" + std::to_string(static_cast<long long>(pid)) + "/stat";
    std::string stat_content;
    if (read_file_to_string(stat_path.c_str(), stat_content, 1024)) {
        size_t rparen = stat_content.rfind(')');
        if (rparen != std::string::npos && rparen + 2 < stat_content.size()) {
            char state = stat_content[rparen + 2];
            if (state == 'Z' || state == 'X' || state == 'x') return false;
        }
    }
    if (::kill(pid, 0) == 0) return true;
    return errno == EPERM;
}

void TrubaWatchdog::reset() noexcept {
    consecutive_failures_ = 0;
    alive_streak_ = 0;
    backoff_idx_ = 0;
    last_restart_ms_ = 0;
}

TrubaWatchdogDecision TrubaWatchdog::evaluate(int64_t now_s_ms, bool active, bool pid_alive) noexcept {
    if (!active) {
        reset();
        return TrubaWatchdogDecision{false, 0, kBackoffStepsMs[0]};
    }
    if (pid_alive) {
        consecutive_failures_ = 0;
        ++alive_streak_;
        if (alive_streak_ >= 2) {
            backoff_idx_ = 0;
            last_restart_ms_ = 0;
        }
        return TrubaWatchdogDecision{false, 0, kBackoffStepsMs[backoff_idx_]};
    }

    alive_streak_ = 0;
    ++consecutive_failures_;
    if (consecutive_failures_ < 2) {
        return TrubaWatchdogDecision{false, consecutive_failures_, kBackoffStepsMs[backoff_idx_]};
    }

    if (last_restart_ms_ == 0) {
        last_restart_ms_ = now_s_ms;
        backoff_idx_ = 0;
        return TrubaWatchdogDecision{true, consecutive_failures_, kBackoffStepsMs[backoff_idx_]};
    }

    const int64_t required_cooldown = kBackoffStepsMs[backoff_idx_];
    if (now_s_ms >= last_restart_ms_ && (now_s_ms - last_restart_ms_) >= required_cooldown) {
        last_restart_ms_ = now_s_ms;
        if (backoff_idx_ + 1 < 4) ++backoff_idx_;
        return TrubaWatchdogDecision{true, consecutive_failures_, kBackoffStepsMs[backoff_idx_]};
    }

    return TrubaWatchdogDecision{false, consecutive_failures_, required_cooldown};
}

void CollectorEngine::broadcast_alert_item(const AlertItem& item) {
    if ((server_.active_ws_channels() & WS_CH_ALERTS) == 0) return;
    JsonWriter w(512);
    w.begin_object();
    w.kv_string("type", "alerts");
    w.kv_int("schema_version", 2);
    w.kv_int("ts_ms", item.ts_ms);
    w.kv_uint("unacked", alerts_.active_unacked_count());
    w.key("alerts");
    w.begin_array();
    w.begin_object();
    w.kv_uint("id", item.id);
    w.kv_int("ts_ms", item.ts_ms);
    w.kv_string("rule", item.rule);
    w.kv_string("severity", item.severity);
    w.kv_string("title", item.title);
    w.kv_string("detail", item.detail);
    w.kv_string("entity_key", item.entity_key);
    w.kv_bool("acked", item.acked);
    w.end_object();
    w.end_array();
    w.end_object();
    server_.broadcast_channel(WS_CH_ALERTS, w.take());
}

void CollectorEngine::run_truba_watchdog_tick(int64_t now_s_ms) {
    std::string uci_text;
    const bool have_uci = read_file_to_string("/etc/config/truba_proxy", uci_text, 65536);
    const bool active = have_uci && TrubaWatchdog::parse_uci_watchdog_active(uci_text);
    if (!active) {
        (void)truba_watchdog_.evaluate(now_s_ms, false, false);
        return;
    }

    pid_t pid = TrubaWatchdog::read_pid_file("/tmp/truba_proxy/sing-box.pid");
    bool alive = (pid > 1) && TrubaWatchdog::is_pid_alive(pid);
    if (!alive) {
        pid_t alt_pid = TrubaWatchdog::read_pid_file("/var/run/truba_proxy.pid");
        if (alt_pid > 1 && TrubaWatchdog::is_pid_alive(alt_pid)) {
            alive = true;
        }
    }

    const TrubaWatchdogDecision dec = truba_watchdog_.evaluate(now_s_ms, true, alive);
    if (!dec.trigger_restart) return;

    char detail_buf[192];
    std::snprintf(detail_buf, sizeof(detail_buf),
                  "sing-box process not running (%d consecutive checks), triggering /etc/init.d/truba_proxy restart (next backoff %llds)",
                  dec.consecutive_failures, static_cast<long long>(dec.next_backoff_ms / 1000));
    if (auto emitted = alerts_.emit_external(now_wall_ms(),
                                             "truba_proxy_crash",
                                             "error",
                                             "truba-proxy / sing-box crashed",
                                             detail_buf,
                                             "truba_proxy",
                                             true)) {
        broadcast_alert_item(*emitted);
    }

    if (!watchdog_restart_inflight_.exchange(true, std::memory_order_acq_rel)) {
        if (watchdog_restart_thread_.joinable()) {
            watchdog_restart_thread_.join();
        }
        watchdog_restart_thread_ = std::jthread([this](std::stop_token /*st*/) {
            (void)run_exec_capture({"/etc/init.d/truba_proxy", "restart"}, 15000, 4096);
            watchdog_restart_inflight_.store(false, std::memory_order_release);
        });
    }
}

HttpResponse CollectorEngine::handle_proxy_geo_upload(const HttpRequest& req) {
    if (!is_authorized(req, false)) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    if (!is_authorized(req, false, "setConfig")) {
        return HttpResponse{403, "application/json; charset=utf-8", R"({"ok":false,"error":"forbidden"})", {}};
    }
    if (req.method != "POST") {
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }
    mark_api_activity();

    std::string name, kind_s, storage;
    if (!percent_decode_strict(req.query_param("name"), name)) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_filename"})", {}};
    }
    std::string ext_lower;
    if (!is_valid_geo_filename(name, ext_lower)) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_filename"})", {}};
    }

    std::string raw_kind = req.query_param("kind");
    if (raw_kind.empty()) {
        kind_s = "auto";
    } else if (!percent_decode_strict(raw_kind, kind_s)) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_kind"})", {}};
    }
    proxy_geo::GeoKind geo_kind = proxy_geo::GeoKind::Auto;
    if (!proxy_geo::parse_geo_kind(kind_s, geo_kind)) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_kind"})", {}};
    }

    std::string raw_storage = req.query_param("storage");
    if (raw_storage.empty()) {
        storage = "flash";
    } else if (!percent_decode_strict(raw_storage, storage)) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_storage"})", {}};
    }
    storage = to_lower_ascii(storage);
    const std::string ram_dir = "/tmp/truba_proxy/geo";
    std::string persist_dir;
    if (storage == "tmp") {
        persist_dir.clear();
    } else if (storage == "flash") {
        persist_dir = "/etc/truba_proxy/geo";
    } else if (storage == "custom") {
        std::string custom_dir;
        std::string raw_dir = req.query_param("dir");
        if (!raw_dir.empty()) {
            if (!percent_decode_strict(raw_dir, custom_dir)) {
                return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_custom_dir"})", {}};
            }
        } else {
            custom_dir = parse_uci_truba_option("geo_custom_dir");
        }
        while (custom_dir.size() > 1 && custom_dir.back() == '/') custom_dir.pop_back();
        if (custom_dir.empty() || custom_dir.find("..") != std::string::npos ||
            !has_prefix_allowlisted(custom_dir + "/" + name)) {
            return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_custom_dir"})", {}};
        }
        persist_dir = std::move(custom_dir);
    } else {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_storage"})", {}};
    }

    if (req.body.empty()) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"empty_body"})", {}};
    }
    if (req.body.size() > 128u * 1024u * 1024u) {
        return HttpResponse{413, "application/json; charset=utf-8", R"({"ok":false,"error":"payload_too_large"})", {}};
    }

    if (ext_lower == ".srs") {
        if (req.body.size() < 3 || req.body[0] != 'S' || req.body[1] != 'R' || req.body[2] != 'S') {
            return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_srs_file"})", {}};
        }
    }

    if (!persist_dir.empty()) {
        if (!check_fs_free_space(persist_dir, static_cast<uint64_t>(req.body.size()), 4u * 1024u * 1024u)) {
            return HttpResponse{507, "application/json; charset=utf-8",
                                R"({"ok":false,"error":"insufficient_flash_space"})", {}};
        }
    }

    if (!mkdir_p(ram_dir)) {
        return HttpResponse{500, "application/json; charset=utf-8", R"({"ok":false,"error":"mkdir_failed"})", {}};
    }

    // Write & validate in RAM tmpfs first so flash is never touched by corrupt uploads.
    const std::string ram_path = ram_dir + "/" + name;
    const std::string ram_tmp = ram_path + ".tmp";
    {
        FILE* f = std::fopen(ram_tmp.c_str(), "wb");
        if (!f) {
            return HttpResponse{500, "application/json; charset=utf-8", R"({"ok":false,"error":"write_failed"})", {}};
        }
        const bool written = std::fwrite(req.body.data(), 1, req.body.size(), f) == req.body.size();
        const bool closed = (std::fclose(f) == 0);
        if (!written || !closed) {
            ::unlink(ram_tmp.c_str());
            return HttpResponse{500, "application/json; charset=utf-8", R"({"ok":false,"error":"write_failed"})", {}};
        }
    }

    std::string inspect_json;
    if (ext_lower == ".dat") {
        inspect_json = proxy_geo::inspect_geo_file(ram_tmp, geo_kind);
        if (inspect_json.find("\"ok\":true") == std::string::npos) {
            ::unlink(ram_tmp.c_str());
            return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_geo_file"})", {}};
        }
    }

    std::string final_path = ram_path;
    bool persisted = false;
    bool ram_staged = false;
    if (!persist_dir.empty() && persist_dir != ram_dir) {
        if (!mkdir_p(persist_dir)) {
            ::unlink(ram_tmp.c_str());
            return HttpResponse{500, "application/json; charset=utf-8", R"({"ok":false,"error":"mkdir_failed"})", {}};
        }
        const std::string persist_path = persist_dir + "/" + name;
        if (!write_buffer_atomic(persist_path, req.body)) {
            ::unlink(ram_tmp.c_str());
            return HttpResponse{500, "application/json; charset=utf-8", R"({"ok":false,"error":"persist_write_failed"})", {}};
        }
        final_path = persist_path;
        persisted = true;
        if (ext_lower == ".dat") {
            // Keep large .dat files only on persistent storage (read-only) to avoid wasting RAM tmpfs.
            ::unlink(ram_tmp.c_str());
            ::unlink(ram_path.c_str());
            ram_staged = false;
        } else {
            if (std::rename(ram_tmp.c_str(), ram_path.c_str()) == 0) {
                ram_staged = true;
            } else {
                ::unlink(ram_tmp.c_str());
            }
        }
    } else {
        if (std::rename(ram_tmp.c_str(), ram_path.c_str()) != 0) {
            ::unlink(ram_tmp.c_str());
            return HttpResponse{500, "application/json; charset=utf-8", R"({"ok":false,"error":"rename_failed"})", {}};
        }
        ram_staged = true;
    }

    JsonWriter w(512);
    w.begin_object();
    w.kv_bool("ok", true);
    w.kv_string("path", final_path);
    w.kv_string("ram_path", ram_path);
    w.kv_bool("persisted", persisted);
    w.kv_bool("ram_staged", ram_staged);
    w.kv_uint("size", req.body.size());
    if (ext_lower == ".dat") {
        w.kv_raw("inspect", inspect_json);
    } else {
        w.kv_null("inspect");
    }
    w.end_object();
    return HttpResponse{200, "application/json; charset=utf-8", w.take(), {}};
}

HttpResponse CollectorEngine::handle_proxy_geo_inspect(const HttpRequest& req) {
    if (!is_authorized(req, false)) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    if (req.method != "GET") {
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }
    mark_api_activity();

    std::string path;
    if (!percent_decode_strict(req.query_param("path"), path)) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_path"})", {}};
    }
    std::string resolved_path;
    if (!is_allowlisted_geo_path(path, resolved_path)) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_path"})", {}};
    }

    std::string kind_s;
    std::string raw_kind = req.query_param("kind");
    if (raw_kind.empty()) {
        kind_s = "auto";
    } else if (!percent_decode_strict(raw_kind, kind_s)) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_kind"})", {}};
    }
    proxy_geo::GeoKind geo_kind = proxy_geo::GeoKind::Auto;
    if (!proxy_geo::parse_geo_kind(kind_s, geo_kind)) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_kind"})", {}};
    }

    const std::string eff_path = resolve_existing_geo_path(resolved_path);
    std::string res = proxy_geo::inspect_geo_file(eff_path, geo_kind);
    return HttpResponse{200, "application/json; charset=utf-8", std::move(res), {}};
}

HttpResponse CollectorEngine::handle_proxy_geo_preview(const HttpRequest& req) {
    if (!is_authorized(req, false)) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    if (req.method != "GET") {
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }
    mark_api_activity();

    std::string path;
    if (!percent_decode_strict(req.query_param("path"), path)) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_path"})", {}};
    }
    std::string resolved_path;
    if (!is_allowlisted_geo_path(path, resolved_path)) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_path"})", {}};
    }

    std::string kind_s;
    std::string raw_kind = req.query_param("kind");
    if (raw_kind.empty()) {
        kind_s = "auto";
    } else if (!percent_decode_strict(raw_kind, kind_s)) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_kind"})", {}};
    }
    proxy_geo::GeoKind geo_kind = proxy_geo::GeoKind::Auto;
    if (!proxy_geo::parse_geo_kind(kind_s, geo_kind)) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_kind"})", {}};
    }

    std::string tag;
    if (!percent_decode_strict(req.query_param("tag"), tag) || tag.empty() || tag.size() > 128) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_tag"})", {}};
    }
    for (char c : tag) {
        const unsigned char uc = static_cast<unsigned char>(c);
        if (!(std::isalnum(uc) || c == '_' || c == '-' || c == '.' || c == '@' || c == '!' || c == ':')) {
            return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_tag"})", {}};
        }
    }

    std::size_t limit = 200;
    std::string raw_limit = req.query_param("limit");
    if (!raw_limit.empty()) {
        auto lim = parse_u64(raw_limit);
        if (!lim || *lim < 1) {
            return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_limit"})", {}};
        }
        limit = *lim > proxy_geo::kMaxGeoPreviewLimit ? proxy_geo::kMaxGeoPreviewLimit
                                                      : static_cast<std::size_t>(*lim);
    }

    const std::string eff_path = resolve_existing_geo_path(resolved_path);
    std::string res = proxy_geo::preview_geo_tag(eff_path, geo_kind, tag, limit);
    return HttpResponse{200, "application/json; charset=utf-8", std::move(res), {}};
}

HttpResponse CollectorEngine::handle_proxy_geo_search(const HttpRequest& req) {
    if (!is_authorized(req, false)) {
        return HttpResponse{401, "application/json; charset=utf-8", R"({"ok":false,"error":"unauthorized"})", {}};
    }
    if (req.method != "GET") {
        return HttpResponse{405, "application/json; charset=utf-8", R"({"ok":false,"error":"method_not_allowed"})", {}};
    }
    mark_api_activity();

    std::string path;
    if (!percent_decode_strict(req.query_param("path"), path)) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_path"})", {}};
    }
    std::string resolved_path;
    if (!is_allowlisted_geo_path(path, resolved_path)) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_path"})", {}};
    }

    std::string kind_s;
    std::string raw_kind = req.query_param("kind");
    if (raw_kind.empty()) {
        kind_s = "auto";
    } else if (!percent_decode_strict(raw_kind, kind_s)) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_kind"})", {}};
    }
    proxy_geo::GeoKind geo_kind = proxy_geo::GeoKind::Auto;
    if (!proxy_geo::parse_geo_kind(kind_s, geo_kind)) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_kind"})", {}};
    }

    std::string query;
    if (!percent_decode_strict(req.query_param("q"), query) || query.empty() ||
        query.size() > proxy_geo::kMaxGeoSearchQueryBytes) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_query"})", {}};
    }

    std::string mode_s;
    std::string raw_mode = req.query_param("mode");
    if (raw_mode.empty()) {
        mode_s = "substring";
    } else if (!percent_decode_strict(raw_mode, mode_s)) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_mode"})", {}};
    }
    proxy_geo::SearchMode search_mode = proxy_geo::SearchMode::Substring;
    if (!proxy_geo::parse_search_mode(mode_s, search_mode)) {
        return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_mode"})", {}};
    }

    std::string raw_case = req.query_param("case");
    bool case_sensitive = (raw_case == "1" || raw_case == "true");

    std::size_t limit = 200;
    std::string raw_limit = req.query_param("limit");
    if (!raw_limit.empty()) {
        auto lim = parse_u64(raw_limit);
        if (!lim || *lim < 1) {
            return HttpResponse{400, "application/json; charset=utf-8", R"({"ok":false,"error":"invalid_limit"})", {}};
        }
        limit = *lim > proxy_geo::kMaxGeoSearchLimit ? proxy_geo::kMaxGeoSearchLimit
                                                     : static_cast<std::size_t>(*lim);
    }

    const std::string eff_path = resolve_existing_geo_path(resolved_path);
    std::string res = proxy_geo::search_geo_file(eff_path, geo_kind, query, search_mode,
                                                 case_sensitive, limit, 6000);
    return HttpResponse{200, "application/json; charset=utf-8", std::move(res), {}};
}

}  // namespace sm
