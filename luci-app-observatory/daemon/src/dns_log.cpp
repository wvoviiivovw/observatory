#include "dns_log.hpp"

#include <dirent.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <cctype>
#include <ctime>
#include <unordered_set>

namespace sm {

namespace {

constexpr size_t kMaxDnsHistory = 600;
constexpr size_t kMaxIpDnsMap = 4096;
constexpr size_t kMaxCnameMap = 2048;

std::string strip_dot(std::string_view s) {
    s = trim_sv(s);
    while (!s.empty() && s.back() == '.') s.remove_suffix(1);
    return std::string(s);
}

bool starts_with(std::string_view sv, std::string_view pfx) {
    return sv.size() >= pfx.size() && sv.substr(0, pfx.size()) == pfx;
}

bool is_local_noise_query(std::string_view domain, std::string_view status) {
    if (status == "LOCAL") return true;
    std::string d = to_lower_ascii(trim_sv(domain));
    if (d == "localhost" || d == "localhost.localdomain") return true;
    if (d.size() > 10 && d.substr(d.size() - 10) == ".localhost") return true;
    if (d.size() > 22 && d.substr(d.size() - 22) == ".localhost.localdomain") return true;
    if (d == "127.in-addr.arpa" || d.find(".127.in-addr.arpa") != std::string::npos) return true;
    if (d == "1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.ip6.arpa" ||
        d == "0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.ip6.arpa") {
        return true;
    }
    return false;
}

bool parse_hhmmss_prefix(std::string_view prefix, std::string& time_str_out,
                         int64_t& ms_of_day_out, bool& has_subsec_out) {
    time_str_out.clear();
    ms_of_day_out = -1;
    has_subsec_out = false;
    for (size_t i = 0; i + 8 <= prefix.size(); ++i) {
        auto d = [&](size_t off) { return prefix[i + off] >= '0' && prefix[i + off] <= '9'; };
        if (d(0) && d(1) && prefix[i + 2] == ':' && d(3) && d(4) && prefix[i + 5] == ':' && d(6) && d(7)) {
            int hh = (prefix[i] - '0') * 10 + (prefix[i + 1] - '0');
            int mm = (prefix[i + 3] - '0') * 10 + (prefix[i + 4] - '0');
            int ss = (prefix[i + 6] - '0') * 10 + (prefix[i + 7] - '0');
            if (hh <= 23 && mm <= 59 && ss <= 59) {
                time_str_out = std::string(prefix.substr(i, 8));
                int64_t sub_ms = 0;
                if (i + 9 < prefix.size() && prefix[i + 8] == '.') {
                    int digits = 0;
                    int mult = 100;
                    size_t p = i + 9;
                    while (p < prefix.size() && prefix[p] >= '0' && prefix[p] <= '9' && digits < 3) {
                        sub_ms += (prefix[p] - '0') * mult;
                        mult /= 10;
                        ++digits;
                        ++p;
                    }
                    if (digits > 0) has_subsec_out = true;
                }
                ms_of_day_out = (static_cast<int64_t>(hh) * 3600 + mm * 60 + ss) * 1000 + sub_ms;
                return true;
            }
        }
    }
    return false;
}

void add_unique(std::vector<std::string>& vec, const std::string& v) {
    if (std::find(vec.begin(), vec.end(), v) == vec.end()) {
        vec.push_back(v);
    }
}

void add_unique_capped(std::vector<std::string>& vec, const std::string& v, size_t cap) {
    if (v.empty() || vec.size() >= cap) return;
    if (std::find(vec.begin(), vec.end(), v) == vec.end()) {
        vec.push_back(v);
    }
}

bool is_self_client_ip(std::string_view raw_ip, const std::unordered_set<std::string>& local_ips) {
    std::string ip = std::string(trim_sv(raw_ip));
    if (ip.empty()) return true;
    if (ip.size() >= 2 && ip.front() == '[' && ip.back() == ']') {
        ip = ip.substr(1, ip.size() - 2);
    }
    size_t pct = ip.find('%');
    if (pct != std::string::npos) ip.resize(pct);
    std::string low = to_lower_ascii(ip);
    if (low == "::1" || starts_with(low, "127.") || starts_with(low, "::ffff:127.")) return true;
    std::string norm = normalize_ip(low);
    if (norm == "::1" || starts_with(norm, "127.")) return true;
    if (local_ips.contains(ip) || local_ips.contains(low) || local_ips.contains(norm)) return true;
    for (const auto& lip : local_ips) {
        if (!lip.empty() && normalize_ip(lip) == norm) return true;
    }
    return false;
}

void scan_dnsmasq_conf_file(const std::string& path, bool& log_queries_on, std::string& log_facility_out,
                            std::vector<std::string>* conf_dirs_out = nullptr,
                            std::vector<std::string>* upstreams_out = nullptr) {
    auto s = read_file_to_string(path, 131072);
    if (!s) return;
    size_t pos = 0;
    while (pos < s->size()) {
        size_t eol = s->find('\n', pos);
        if (eol == std::string::npos) eol = s->size();
        std::string_view line = trim_sv(std::string_view(*s).substr(pos, eol - pos));
        pos = eol + 1;
        if (line.empty() || line[0] == '#') continue;
        if (line == "log-queries" || starts_with(line, "log-queries=") || starts_with(line, "log-queries ") ||
            starts_with(line, "log-queries\t")) {
            log_queries_on = true;
        } else if (starts_with(line, "log-facility=")) {
            std::string_view fac = trim_sv(line.substr(13));
            size_t hash = fac.find('#');
            if (hash != std::string_view::npos) fac = trim_sv(fac.substr(0, hash));
            if (!fac.empty() && fac.front() == '/' && fac != "-") {
                log_facility_out = std::string(fac);
            }
        } else if (conf_dirs_out && starts_with(line, "conf-dir=")) {
            std::string_view dir = trim_sv(line.substr(9));
            size_t comma = dir.find(',');
            if (comma != std::string_view::npos) dir = trim_sv(dir.substr(0, comma));
            size_t hash = dir.find('#');
            if (hash != std::string_view::npos) dir = trim_sv(dir.substr(0, hash));
            if (!dir.empty() && dir.front() == '/') {
                add_unique(*conf_dirs_out, std::string(dir));
            }
        } else if (upstreams_out && starts_with(line, "server=")) {
            std::string_view val = trim_sv(line.substr(7));
            if (!val.empty() && val.front() != '/') {
                // Strip optional @interface suffix or inline comment
                size_t sp = val.find_first_of(" \t");
                if (sp != std::string_view::npos) val = trim_sv(val.substr(0, sp));
                if (!val.empty()) {
                    add_unique_capped(*upstreams_out, std::string(val), 16);
                }
            }
        }
    }
}

std::string_view extract_uci_option_value(std::string_view line, std::string_view opt_name) {
    size_t pos = line.find(opt_name);
    if (pos == std::string_view::npos) return {};
    // Require whitespace before option name (e.g. "option logqueries '1'")
    if (pos > 0 && line[pos - 1] != ' ' && line[pos - 1] != '\t') return {};
    size_t after = pos + opt_name.size();
    if (after >= line.size() || (line[after] != ' ' && line[after] != '\t')) return {};
    std::string_view rest = trim_sv(line.substr(after));
    if (rest.empty()) return {};
    if (rest.front() == '\'' || rest.front() == '"') {
        char q = rest.front();
        size_t end_q = rest.find(q, 1);
        if (end_q != std::string_view::npos) {
            return trim_sv(rest.substr(1, end_q - 1));
        }
        return {};
    }
    size_t sp = rest.find_first_of(" \t#");
    if (sp != std::string_view::npos) rest = rest.substr(0, sp);
    return trim_sv(rest);
}

}  // namespace

DnsLogCollector::DnsLogCollector() = default;

void DnsLogCollector::invalidate_config_cache() {
    std::lock_guard<std::mutex> lk(mu_);
    last_config_check_ms_ = 0;
    last_logread_ms_ = 0;
    last_logread_line_.clear();
}

void DnsLogCollector::discover_log_config_locked() {
    bool lq = false;
    std::string fac;
    std::vector<std::string> conf_dirs;
    std::vector<std::string> cfg_upstreams;
    add_unique(conf_dirs, "/etc/dnsmasq.d");
    add_unique(conf_dirs, "/tmp/dnsmasq.d");

    // 0) /etc/config/truba_proxy configured DNS upstreams (if present)
    if (auto tp = read_file_to_string("/etc/config/truba_proxy", 131072)) {
        size_t pos = 0;
        while (pos < tp->size()) {
            size_t eol = tp->find('\n', pos);
            if (eol == std::string::npos) eol = tp->size();
            std::string_view line = trim_sv(std::string_view(*tp).substr(pos, eol - pos));
            pos = eol + 1;
            if (line.empty() || line[0] == '#') continue;
            for (const char* opt : {"remote_dns", "bootstrap_dns", "dns_servers", "direct_dns"}) {
                if (auto val = extract_uci_option_value(line, opt); !val.empty()) {
                    // Split comma/space separated servers if any
                    size_t p = 0;
                    while (p < val.size()) {
                        size_t sep = val.find_first_of(", \t", p);
                        if (sep == std::string_view::npos) sep = val.size();
                        std::string_view tok = trim_sv(val.substr(p, sep - p));
                        if (!tok.empty() && tok != "local" && tok != "system") {
                            add_unique_capped(cfg_upstreams, std::string(tok), 16);
                        }
                        p = sep + 1;
                    }
                }
            }
        }
    }

    // 1) /etc/config/dhcp quick scan (supports 'val', "val", and unquoted val)
    if (auto dhcp = read_file_to_string("/etc/config/dhcp", 131072)) {
        size_t pos = 0;
        while (pos < dhcp->size()) {
            size_t eol = dhcp->find('\n', pos);
            if (eol == std::string::npos) eol = dhcp->size();
            std::string_view line = trim_sv(std::string_view(*dhcp).substr(pos, eol - pos));
            pos = eol + 1;
            if (line.empty() || line[0] == '#') continue;
            if (auto val = extract_uci_option_value(line, "logqueries"); !val.empty()) {
                if (val == "1" || val == "extra" || val == "true") {
                    lq = true;
                }
            } else if (auto fval = extract_uci_option_value(line, "logfacility"); !fval.empty()) {
                if (fval.front() == '/' && fval != "-") {
                    fac = std::string(fval);
                }
            } else if (auto sval = extract_uci_option_value(line, "server"); !sval.empty()) {
                if (sval.front() != '/') {
                    add_unique_capped(cfg_upstreams, std::string(sval), 16);
                }
            }
        }
    }

    // 2) /var/etc/dnsmasq.conf* (also discovers active conf-dir=/tmp/dnsmasq.<cfgid>.d)
    if (DIR* d = ::opendir("/var/etc")) {
        struct dirent* ent = nullptr;
        while ((ent = ::readdir(d)) != nullptr) {
            if (std::string_view(ent->d_name).rfind("dnsmasq.conf", 0) == 0) {
                scan_dnsmasq_conf_file(std::string("/var/etc/") + ent->d_name, lq, fac, &conf_dirs, &cfg_upstreams);
            }
        }
        ::closedir(d);
    }

    // 3) Discover any /tmp/dnsmasq*.d directories (OpenWrt 24.10/25.12 per-instance drop-in dirs)
    if (DIR* td = ::opendir("/tmp")) {
        struct dirent* ent = nullptr;
        while ((ent = ::readdir(td)) != nullptr) {
            std::string_view fn(ent->d_name);
            if (starts_with(fn, "dnsmasq") && fn.size() > 2 && fn.substr(fn.size() - 2) == ".d") {
                add_unique(conf_dirs, std::string("/tmp/") + ent->d_name);
            }
        }
        ::closedir(td);
    }

    // 4) /etc/dnsmasq.conf & all discovered conf-dir directories (*.conf)
    scan_dnsmasq_conf_file("/etc/dnsmasq.conf", lq, fac, &conf_dirs, &cfg_upstreams);
    for (const auto& dir_path : conf_dirs) {
        if (DIR* d = ::opendir(dir_path.c_str())) {
            struct dirent* ent = nullptr;
            while ((ent = ::readdir(d)) != nullptr) {
                std::string_view fn(ent->d_name);
                if (fn.size() > 5 && fn.substr(fn.size() - 5) == ".conf") {
                    scan_dnsmasq_conf_file(dir_path + "/" + ent->d_name, lq, fac, nullptr, &cfg_upstreams);
                }
            }
            ::closedir(d);
        }
    }

    // 5) /tmp/resolv.conf.d/resolv.conf.auto & /etc/resolv.conf fallback
    for (const char* rpath : {"/tmp/resolv.conf.d/resolv.conf.auto", "/etc/resolv.conf"}) {
        if (auto rc = read_file_to_string(rpath, 16384)) {
            size_t pos = 0;
            while (pos < rc->size()) {
                size_t eol = rc->find('\n', pos);
                if (eol == std::string::npos) eol = rc->size();
                std::string_view line = trim_sv(std::string_view(*rc).substr(pos, eol - pos));
                pos = eol + 1;
                if (starts_with(line, "nameserver ")) {
                    std::string_view ns = trim_sv(line.substr(11));
                    size_t sp = ns.find_first_of(" \t#");
                    if (sp != std::string_view::npos) ns = trim_sv(ns.substr(0, sp));
                    if (!ns.empty() && ns != "127.0.0.1" && ns != "::1") {
                        add_unique_capped(cfg_upstreams, std::string(ns), 16);
                    }
                }
            }
        }
    }
    configured_upstreams_ = std::move(cfg_upstreams);

    logging_enabled_ = lq;
    if (!fac.empty()) {
        struct stat st{};
        if (::stat(fac.c_str(), &st) == 0) {
            log_path_ = fac;
            log_source_ = fac;
            return;
        }
    }
    for (const char* cand : {"/tmp/dnsmasq.log", "/var/log/dnsmasq.log"}) {
        struct stat st{};
        if (::stat(cand, &st) == 0 && st.st_size > 0) {
            log_path_ = cand;
            log_source_ = cand;
            return;
        }
    }
    log_path_.clear();
    log_source_ = logging_enabled_ ? "logread" : "none";
}

std::string DnsLogCollector::resolve_cname_root_locked(std::string_view dom) const {
    std::string cur = strip_dot(dom);
    for (int hop = 0; hop < 6; ++hop) {
        auto it = cname_root_map_.find(cur);
        if (it == cname_root_map_.end() || it->second.empty() || it->second == cur) break;
        cur = it->second;
    }
    return cur;
}

void DnsLogCollector::record_ip_dns_locked(std::string_view ip, std::string_view domain,
                                           std::string_view cname, std::string_view client_ip,
                                           std::string_view qtype, int64_t ts_sec) {
    if (ip.empty() || ip == "0.0.0.0" || ip == "::" || ip == "127.0.0.1" || ip == "::1" || ip[0] == '<') return;
    if (!is_valid_ip(ip)) return;
    std::string nip = normalize_ip(ip);
    if (nip.empty() || nip == "0.0.0.0" || nip == "::" || nip == "127.0.0.1" || nip == "::1") return;

    std::unique_lock<std::shared_mutex> lk(ip_map_mu_);
    ip_dns_map_[nip] = IpDnsRecord{
        std::string(domain),
        std::string(cname),
        std::string(client_ip),
        std::string(qtype),
        ts_sec,
    };
    if (ip_dns_map_.size() > kMaxIpDnsMap) {
        // Evict oldest ~256 entries
        std::vector<std::pair<int64_t, std::string>> order;
        order.reserve(ip_dns_map_.size());
        for (const auto& [k, rec] : ip_dns_map_) {
            order.emplace_back(rec.ts_sec, k);
        }
        size_t cut = ip_dns_map_.size() - kMaxIpDnsMap + 256;
        if (cut < order.size()) {
            std::nth_element(order.begin(), order.begin() + static_cast<ptrdiff_t>(cut), order.end(),
                             [](const auto& a, const auto& b) { return a.first < b.first; });
            for (size_t i = 0; i < cut; ++i) {
                ip_dns_map_.erase(order[i].second);
            }
        }
    }
}

DnsQueryEntry* DnsLogCollector::find_entry_locked(
    std::string_view serial,
    std::string_view dom,
    std::unordered_map<std::string, uint64_t>& pending_by_dom) {
    auto find_by_id = [&](uint64_t target_id) -> DnsQueryEntry* {
        if (history_.empty() || target_id < history_.front().id || target_id > history_.back().id) {
            return nullptr;
        }
        auto it = std::lower_bound(history_.begin(), history_.end(), target_id,
                                   [](const DnsQueryEntry& e, uint64_t id) { return e.id < id; });
        if (it != history_.end() && it->id == target_id) {
            return &(*it);
        }
        return nullptr;
    };

    if (!serial.empty()) {
        auto it = serial_to_hist_idx_.find(std::string(serial));
        if (it != serial_to_hist_idx_.end()) {
            if (DnsQueryEntry* hit = find_by_id(it->second)) return hit;
        }
    }
    std::string d = strip_dot(dom);
    std::string root = resolve_cname_root_locked(d);
    for (const std::string& cand : {root, d}) {
        auto pit = pending_by_dom.find(cand);
        if (pit != pending_by_dom.end()) {
            if (DnsQueryEntry* hit = find_by_id(pit->second)) return hit;
        }
    }
    size_t checked = 0;
    for (auto rit = history_.rbegin(); rit != history_.rend() && checked < 48; ++rit, ++checked) {
        if (rit->domain == root || rit->domain == d) return &(*rit);
    }
    return nullptr;
}

void DnsLogCollector::read_incremental_file_locked(const std::string& path) {
    UniqueFd fd(::open(path.c_str(), O_RDONLY | O_CLOEXEC));
    if (!fd) return;

    struct stat st{};
    if (::fstat(fd.get(), &st) != 0) return;

    uint64_t dev = static_cast<uint64_t>(st.st_dev);
    uint64_t ino = static_cast<uint64_t>(st.st_ino);
    uint64_t fsize = static_cast<uint64_t>(st.st_size > 0 ? st.st_size : 0);

    if (dev != tail_dev_ || ino != tail_ino_ || fsize < tail_offset_) {
        // File rotated or truncated
        tail_dev_ = dev;
        tail_ino_ = ino;
        tail_offset_ = 0;
        partial_line_.clear();
        // On initial open of a huge log, tail last ~512 KiB so startup stays instantaneous
        if (fsize > 512 * 1024) {
            tail_offset_ = fsize - 512 * 1024;
        }
    }

    if (fsize == tail_offset_) return;

    if (tail_offset_ > 0) {
        if (::lseek(fd.get(), static_cast<off_t>(tail_offset_), SEEK_SET) < 0) return;
    }

    std::string buf;
    uint64_t to_read = std::min<uint64_t>(fsize - tail_offset_, 2 * 1024 * 1024);
    buf.resize(partial_line_.size() + static_cast<size_t>(to_read));
    if (!partial_line_.empty()) {
        std::copy(partial_line_.begin(), partial_line_.end(), buf.begin());
    }
    size_t write_pos = partial_line_.size();
    size_t total_new = 0;
    while (total_new < static_cast<size_t>(to_read)) {
        ssize_t n = ::read(fd.get(), buf.data() + write_pos + total_new,
                           static_cast<size_t>(to_read) - total_new);
        if (n > 0) {
            total_new += static_cast<size_t>(n);
        } else if (n == 0) {
            break;
        } else if (errno == EINTR) {
            continue;
        } else {
            break;
        }
    }
    tail_offset_ += total_new;
    buf.resize(partial_line_.size() + total_new);
    partial_line_.clear();

    // Keep incomplete trailing line if file didn't end with '\n'
    size_t last_nl = buf.rfind('\n');
    if (last_nl == std::string::npos) {
        if (buf.size() < 8192) partial_line_ = std::move(buf);
        return;
    }
    if (last_nl + 1 < buf.size()) {
        partial_line_ = buf.substr(last_nl + 1);
        buf.resize(last_nl + 1);
    }

    std::time_t now_t = std::time(nullptr);
    struct tm lt{};
    ::localtime_r(&now_t, &lt);
    int now_sec_of_day = lt.tm_hour * 3600 + lt.tm_min * 60 + lt.tm_sec;

    ingest_lines_locked(buf, static_cast<int64_t>(now_t));
    (void)now_sec_of_day;
}

void DnsLogCollector::ingest_lines_for_test(std::string_view chunk, int64_t override_now_sec) {
    std::lock_guard<std::mutex> lk(mu_);
    ingest_lines_locked(chunk, override_now_sec);
}

void DnsLogCollector::ingest_lines_locked(std::string_view chunk, int64_t override_now_sec) {
    int64_t cur_ts = (override_now_sec > 0) ? override_now_sec : static_cast<int64_t>(std::time(nullptr));
    std::time_t tt = static_cast<std::time_t>(cur_ts);
    struct tm lt{};
    ::localtime_r(&tt, &lt);
    int now_sec_of_day = lt.tm_hour * 3600 + lt.tm_min * 60 + lt.tm_sec;

    std::unordered_map<std::string, uint64_t> pending_by_dom;

    size_t pos = 0;
    while (pos < chunk.size()) {
        size_t eol = chunk.find('\n', pos);
        if (eol == std::string_view::npos) eol = chunk.size();
        std::string_view line = trim_sv(chunk.substr(pos, eol - pos));
        pos = eol + 1;
        if (line.empty()) continue;

        // Locate "dnsmasq" token followed by optional "[pid]:"
        size_t dm_pos = line.find("dnsmasq");
        if (dm_pos == std::string_view::npos) continue;
        size_t after_dm = dm_pos + 7;
        if (after_dm < line.size() && line[after_dm] == '[') {
            size_t close_br = line.find(']', after_dm + 1);
            if (close_br == std::string_view::npos) continue;
            after_dm = close_br + 1;
        }
        if (after_dm >= line.size() || line[after_dm] != ':') continue;
        std::string_view prefix = line.substr(0, dm_pos);
        std::string_view body = trim_sv(line.substr(after_dm + 1));
        if (body.empty()) continue;

        std::string time_str;
        int64_t ms_of_day = -1;
        bool has_subsec = false;
        parse_hhmmss_prefix(prefix, time_str, ms_of_day, has_subsec);

        int64_t entry_ts = cur_ts;
        if (ms_of_day >= 0) {
            int line_sec = static_cast<int>(ms_of_day / 1000);
            int delta = now_sec_of_day - line_sec;
            if (delta < -60) delta += 86400;
            if (delta < 0) delta = 0;
            entry_ts = cur_ts - delta;
        }
        if (time_str.empty()) {
            char tbuf[16]{};
            std::snprintf(tbuf, sizeof(tbuf), "%02d:%02d:%02d", lt.tm_hour, lt.tm_min, lt.tm_sec);
            time_str = tbuf;
        }

        // Check log-queries=extra prefix: "<serial> <client_ip>/<port> <rest>"
        std::string_view serial;
        std::string_view extra_client;
        {
            size_t sp1 = body.find(' ');
            if (sp1 != std::string_view::npos && sp1 > 0 && sp1 <= 12) {
                std::string_view tok1 = body.substr(0, sp1);
                bool all_digits = true;
                for (char c : tok1) {
                    if (c < '0' || c > '9') {
                        all_digits = false;
                        break;
                    }
                }
                if (all_digits) {
                    std::string_view rest1 = trim_sv(body.substr(sp1 + 1));
                    size_t sp2 = rest1.find(' ');
                    if (sp2 != std::string_view::npos) {
                        std::string_view tok2 = rest1.substr(0, sp2);
                        size_t sl = tok2.find('/');
                        if (sl != std::string_view::npos && sl > 0) {
                            serial = tok1;
                            extra_client = tok2.substr(0, sl);
                            body = trim_sv(rest1.substr(sp2 + 1));
                        }
                    }
                }
            }
        }

        // 1) query[TYPE] <domain> from <client_ip>
        if (starts_with(body, "query[")) {
            size_t rbr = body.find(']');
            if (rbr != std::string_view::npos) {
                std::string_view qtype = body.substr(6, rbr - 6);
                std::string_view rest = trim_sv(body.substr(rbr + 1));
                size_t sp = rest.find(' ');
                if (sp != std::string_view::npos) {
                    std::string domain = strip_dot(rest.substr(0, sp));
                    std::string_view tail = trim_sv(rest.substr(sp + 1));
                    if (starts_with(tail, "from ")) {
                        std::string_view qclient = trim_sv(tail.substr(5));
                        std::string client_ip = std::string(!extra_client.empty() ? extra_client : qclient);

                        DnsQueryEntry e;
                        e.id = ++seq_counter_;
                        e.serial = std::string(serial);
                        e.ts_sec = entry_ts;
                        e.time_str = std::move(time_str);
                        e.query_ms_of_day = ms_of_day;
                        e.query_has_subsec = has_subsec;
                        e.client_ip = std::move(client_ip);
                        e.qtype = std::string(qtype);
                        e.domain = domain;
                        e.status = "PENDING";

                        history_.push_back(std::move(e));
                        while (history_.size() > kMaxDnsHistory) {
                            history_.pop_front();
                        }
                        if (!serial.empty()) {
                            serial_to_hist_idx_[std::string(serial)] = seq_counter_;
                            if (serial_to_hist_idx_.size() > kMaxDnsHistory * 2 && !history_.empty()) {
                                uint64_t min_id = history_.front().id;
                                for (auto it = serial_to_hist_idx_.begin(); it != serial_to_hist_idx_.end(); ) {
                                    if (it->second < min_id) {
                                        it = serial_to_hist_idx_.erase(it);
                                    } else {
                                        ++it;
                                    }
                                }
                            }
                        }
                        pending_by_dom[domain] = seq_counter_;
                    }
                }
            }
            continue;
        }

        auto apply_duration = [&](DnsQueryEntry* e) {
            if (!e || e->duration_ms >= 0) return;
            if (e->query_ms_of_day >= 0 && ms_of_day >= 0) {
                if (e->query_has_subsec && has_subsec) {
                    int64_t diff = ms_of_day - e->query_ms_of_day;
                    if (diff < -60000) diff += 86400000;
                    if (diff >= 0 && diff <= 30000) {
                        e->duration_ms = static_cast<int>(diff);
                        e->duration_precise = true;
                    }
                } else {
                    int64_t diff_s = (ms_of_day / 1000) - (e->query_ms_of_day / 1000);
                    if (diff_s < -60) diff_s += 86400;
                    // On 1-second syslog resolution, ignore 0..1s deltas to avoid false 0ms/1000ms spikes
                    if (diff_s >= 2 && diff_s <= 30) {
                        e->duration_ms = static_cast<int>(diff_s * 1000);
                        e->duration_coarse = true;
                    }
                }
            }
        };

        // 2) forwarded <domain> to <upstream>
        if (starts_with(body, "forwarded ")) {
            std::string_view rest = trim_sv(body.substr(10));
            size_t to_pos = rest.find(" to ");
            if (to_pos != std::string_view::npos) {
                std::string_view dom_sv = trim_sv(rest.substr(0, to_pos));
                std::string_view up_sv = trim_sv(rest.substr(to_pos + 4));
                size_t up_sp = up_sv.find_first_of(" \t");
                if (up_sp != std::string_view::npos) up_sv = up_sv.substr(0, up_sp);
                DnsQueryEntry* e = find_entry_locked(serial, dom_sv, pending_by_dom);
                if (e) {
                    e->was_forwarded = true;
                    e->upstream = std::string(up_sv);
                    add_unique_capped(e->upstreams, std::string(up_sv), 8);
                    e->last_fwd_ts_sec = entry_ts;
                    if (e->status == "PENDING" || e->status == "TIMEOUT") {
                        e->status = "FORWARDED";
                    }
                } else if (!dom_sv.empty() && !up_sv.empty()) {
                    // Orphan forwarded line (e.g. log rotation or dnsmasq internal query): record synthetic router->upstream entry
                    std::string dom_clean = strip_dot(dom_sv);
                    DnsQueryEntry syn;
                    syn.id = ++seq_counter_;
                    syn.serial = std::string(serial);
                    syn.ts_sec = entry_ts;
                    syn.last_fwd_ts_sec = entry_ts;
                    syn.time_str = std::move(time_str);
                    syn.query_ms_of_day = ms_of_day;
                    syn.query_has_subsec = has_subsec;
                    syn.client_ip = !extra_client.empty() ? std::string(extra_client) : std::string("127.0.0.1");
                    syn.is_self_client = true;
                    syn.was_forwarded = true;
                    syn.is_synthetic_forward = true;
                    syn.qtype = "FWD";
                    syn.domain = dom_clean;
                    syn.status = "FORWARDED";
                    syn.upstream = std::string(up_sv);
                    syn.upstreams.push_back(std::string(up_sv));
                    history_.push_back(std::move(syn));
                    while (history_.size() > kMaxDnsHistory) {
                        history_.pop_front();
                    }
                    if (!serial.empty()) {
                        serial_to_hist_idx_[std::string(serial)] = seq_counter_;
                    }
                    pending_by_dom[dom_clean] = seq_counter_;
                }
            }
            continue;
        }

        // 3) cached[-stale] / reply / config / /etc/hosts / /tmp/hosts* / DHCP: "<verb> <domain> is <answer>"
        bool is_cached = starts_with(body, "cached ");
        bool is_cached_stale = !is_cached && starts_with(body, "cached-stale ");
        bool is_reply = !is_cached && !is_cached_stale && starts_with(body, "reply ");
        bool is_local_src = !is_cached && !is_cached_stale && !is_reply &&
                            (starts_with(body, "config ") || starts_with(body, "/etc/hosts ") ||
                             starts_with(body, "/tmp/hosts") || starts_with(body, "DHCP "));

        if (is_cached || is_cached_stale || is_reply || is_local_src) {
            size_t first_sp = body.find_first_of(" \t");
            if (first_sp == std::string_view::npos) continue;
            std::string_view rest = trim_sv(body.substr(first_sp + 1));
            size_t is_pos = rest.find(" is ");
            if (is_pos != std::string_view::npos) {
                std::string dom = strip_dot(rest.substr(0, is_pos));
                std::string ans = strip_dot(rest.substr(is_pos + 4));
                size_t ans_sp = ans.find_first_of(" \t");
                if (ans_sp != std::string::npos) ans.resize(ans_sp);
                std::string ans_uc;
                ans_uc.reserve(ans.size());
                for (char c : ans) ans_uc.push_back(static_cast<char>(std::toupper(static_cast<unsigned char>(c))));

                DnsQueryEntry* e = find_entry_locked(serial, dom, pending_by_dom);
                if (!e && is_reply && dom == "error" &&
                    (starts_with(ans_uc, "SERVFAIL") || starts_with(ans_uc, "REFUSED"))) {
                    size_t checked = 0;
                    for (auto rit = history_.rbegin(); rit != history_.rend() && checked < 20; ++rit, ++checked) {
                        if ((rit->status == "FORWARDED" || rit->status == "PENDING") &&
                            (entry_ts - rit->ts_sec) <= 5) {
                            e = &(*rit);
                            break;
                        }
                    }
                }

                if (ans == "<CNAME>") {
                    if (e) {
                        if (is_cached || is_cached_stale) {
                            if (e->duration_ms < 0) e->duration_ms = 0;
                            if (e->upstream.empty()) e->upstream = "Local Cache";
                            if (e->status == "PENDING" || e->status == "FORWARDED" || e->status == "TIMEOUT") {
                                e->status = "CACHED";
                            }
                        } else if (is_reply) {
                            apply_duration(e);
                        }
                    }
                    continue;
                }

                if (e) {
                    if (is_cached || is_cached_stale) {
                        if (e->duration_ms < 0) e->duration_ms = 0;
                        if (e->upstream.empty()) e->upstream = "Local Cache";
                    } else if (is_local_src) {
                        if (e->duration_ms < 0) e->duration_ms = 0;
                        if (e->upstream.empty()) e->upstream = "Local Policy";
                    } else {
                        apply_duration(e);
                    }

                    if (is_local_src) {
                        if (ans == "0.0.0.0" || ans == "::" || starts_with(ans_uc, "NXDOMAIN")) {
                            e->status = "BLOCKED";
                            if (ans == "0.0.0.0" || ans == "::") add_unique(e->answers, ans);
                        } else if (starts_with(ans_uc, "NODATA")) {
                            e->status = "NODATA";
                        } else {
                            e->status = "LOCAL";
                            if (is_valid_ip(ans)) {
                                add_unique(e->answers, ans);
                                record_ip_dns_locked(ans, e->domain, (e->domain != dom ? dom : ""), e->client_ip, e->qtype, entry_ts);
                            }
                        }
                    } else if (ans == "0.0.0.0" || ans == "::") {
                        e->status = "BLOCKED";
                        add_unique(e->answers, ans);
                    } else if (starts_with(ans_uc, "NXDOMAIN")) {
                        e->status = "NXDOMAIN";
                    } else if (starts_with(ans_uc, "NODATA")) {
                        if (is_cached || is_cached_stale) {
                            if (e->status == "PENDING" || e->status == "FORWARDED" || e->status == "TIMEOUT") {
                                e->status = "NODATA";
                            }
                        } else {
                            if (e->answers.empty() && e->status != "CACHED") {
                                e->status = "NODATA";
                            }
                        }
                    } else if (starts_with(ans_uc, "SERVFAIL")) {
                        e->status = "SERVFAIL";
                    } else if (starts_with(ans_uc, "REFUSED")) {
                        e->status = "REFUSED";
                    } else if (is_valid_ip(ans)) {
                        e->status = is_reply ? "RESOLVED" : "CACHED";
                        add_unique(e->answers, ans);
                        std::string cname = (e->domain != dom) ? dom : "";
                        record_ip_dns_locked(ans, e->domain, cname, e->client_ip, e->qtype, entry_ts);
                    } else if (!ans.empty() && ans[0] == '<') {
                        e->status = is_reply ? "RESOLVED" : "CACHED";
                    } else if (!ans.empty() && ans != "#") {
                        if (is_cached || is_cached_stale) {
                            e->status = "CACHED";
                        }
                        if (e->qtype == "PTR" || e->qtype == "SRV" || e->qtype == "MX" || e->qtype == "NS") {
                            if (is_reply) e->status = "RESOLVED";
                            add_unique(e->answers, ans);
                        } else {
                            add_unique(e->cname_chain, ans);
                            if (cname_root_map_.size() >= kMaxCnameMap) cname_root_map_.clear();
                            cname_root_map_[ans] = e->domain;
                        }
                    }
                } else {
                    if (is_valid_ip(ans)) {
                        std::string root = resolve_cname_root_locked(dom);
                        record_ip_dns_locked(ans, root, (root != dom ? dom : ""), extra_client, "A", entry_ts);
                    } else if (!ans.empty() && ans[0] != '<' && !starts_with(ans_uc, "NXDOMAIN") &&
                               !starts_with(ans_uc, "NODATA") && !starts_with(ans_uc, "SERVFAIL") &&
                               !starts_with(ans_uc, "REFUSED") && ans != "#") {
                        std::string root = resolve_cname_root_locked(dom);
                        if (cname_root_map_.size() >= kMaxCnameMap) cname_root_map_.clear();
                        cname_root_map_[ans] = std::move(root);
                    }
                }
            }
            continue;
        }
    }
}

DnsSnapshot DnsLogCollector::poll_and_snapshot(size_t max_queries, size_t max_top_domains,
                                              int64_t override_now_sec,
                                              const std::unordered_set<std::string>& local_ips) {
    int64_t mono_ms = now_steady_ms();
    int64_t wall_ms = (override_now_sec > 0) ? (override_now_sec * 1000) : now_wall_ms();

    std::lock_guard<std::mutex> lk(mu_);

    if (last_config_check_ms_ == 0 || (mono_ms - last_config_check_ms_) >= 15000) {
        discover_log_config_locked();
        last_config_check_ms_ = mono_ms;
    }

    if (!log_path_.empty()) {
        read_incremental_file_locked(log_path_);
    } else if (logging_enabled_ && (last_logread_ms_ == 0 || (mono_ms - last_logread_ms_) >= 3000)) {
        last_logread_ms_ = mono_ms;
        auto res = run_exec_capture({"logread", "-l", "300", "-e", "dnsmasq"}, 1200, 512 * 1024);
        if (res.exit_code == 0 && !res.timed_out && !res.stdout_data.empty()) {
            // Find last seen line to avoid re-processing duplicate logread rows
            std::string_view sv(res.stdout_data);
            size_t start_pos = 0;
            if (!last_logread_line_.empty()) {
                size_t found = sv.rfind(last_logread_line_);
                if (found != std::string_view::npos) {
                    size_t nl = sv.find('\n', found);
                    start_pos = (nl != std::string_view::npos) ? (nl + 1) : sv.size();
                }
            }
            if (start_pos < sv.size()) {
                ingest_lines_locked(sv.substr(start_pos), wall_ms / 1000);
            }
            // Update watermark with last non-empty line
            size_t end = sv.size();
            while (end > 0 && (sv[end - 1] == '\n' || sv[end - 1] == '\r')) --end;
            if (end > 0) {
                size_t beg = sv.rfind('\n', end - 1);
                beg = (beg == std::string_view::npos) ? 0 : (beg + 1);
                last_logread_line_ = std::string(sv.substr(beg, end - beg));
            }
        }
    }

    DnsSnapshot snap;
    snap.ts_ms = wall_ms;
    snap.logging_enabled = logging_enabled_;
    snap.log_source = log_source_;
    snap.configured_upstreams = configured_upstreams_;
    {
        std::shared_lock<std::shared_mutex> ip_lk(ip_map_mu_);
        snap.ip_map_size = ip_dns_map_.size();
    }

    const int64_t now_sec = wall_ms / 1000;
    std::unordered_map<std::string, DomainStat> dom_agg;
    std::unordered_map<std::string, uint64_t> upstream_counts;
    std::unordered_set<std::string> unique_client_ips;
    std::vector<int> rtts;
    rtts.reserve(history_.size());
    int64_t min_non_noise_ts = now_sec - 240;
    bool have_non_noise_ts = false;

    for (auto& e : history_) {
        if (e.status == "PENDING" || e.status == "FORWARDED") {
            int64_t ref_ts = (e.last_fwd_ts_sec > 0) ? e.last_fwd_ts_sec : e.ts_sec;
            if (ref_ts > 0 && now_sec > ref_ts && (now_sec - ref_ts) > 5) {
                e.status = "TIMEOUT";
            }
        }
        e.is_self_client = e.is_synthetic_forward || is_self_client_ip(e.client_ip, local_ips);
        e.is_local_noise = is_local_noise_query(e.domain, e.status);
        if (e.is_local_noise) {
            ++snap.noise_count;
            continue;
        }
        if (e.was_forwarded) ++snap.forwarded_count;
        if (e.is_self_client) ++snap.self_count;
        if (e.ts_sec > 0 && (!have_non_noise_ts || e.ts_sec < min_non_noise_ts)) {
            min_non_noise_ts = e.ts_sec;
            have_non_noise_ts = true;
        }
        ++snap.total_queries;
        if (e.ts_sec > 0 && (now_sec - e.ts_sec) <= 60) {
            ++snap.queries_per_min;
        }
        if (!e.client_ip.empty()) {
            unique_client_ips.insert(e.client_ip);
        }

        if (e.status == "CACHED") ++snap.cached_queries;
        else if (e.status == "BLOCKED") ++snap.blocked_queries;
        else if (e.status == "NXDOMAIN") ++snap.nxdomain_queries;
        else if (e.status == "NODATA") ++snap.nodata_queries;
        else if (e.status == "SERVFAIL") ++snap.servfail_queries;
        else if (e.status == "REFUSED") ++snap.refused_queries;
        else if (e.status == "TIMEOUT") ++snap.timeout_queries;
        else if (e.status == "FORWARDED" || e.status == "RESOLVED" || e.status == "PENDING") ++snap.forwarded_queries;

        if (e.query_has_subsec || e.duration_precise) snap.has_subsec_timing = true;

        if (!e.upstream.empty() && e.upstream != "Local Cache" &&
            e.upstream != "Local Config" && e.upstream != "Local Policy") {
            ++upstream_counts[e.upstream];
        }
        if (e.duration_precise && e.duration_ms >= 0 &&
            (e.status == "RESOLVED" || e.status == "NXDOMAIN" || e.status == "NODATA" ||
             e.status == "SERVFAIL" || e.status == "REFUSED")) {
            rtts.push_back(e.duration_ms);
        }

        auto& ds = dom_agg[e.domain];
        ds.domain = e.domain;
        ++ds.count;
        if (e.status == "BLOCKED") ++ds.blocked;
        if (e.status == "CACHED") ++ds.cached;
        if (e.duration_ms >= 0) ds.last_duration_ms = e.duration_ms;
        if (e.ts_sec > ds.last_ts_sec) ds.last_ts_sec = e.ts_sec;
    }

    snap.unique_clients = unique_client_ips.size();
    snap.error_queries = snap.servfail_queries + snap.refused_queries + snap.timeout_queries;
    snap.error_count = snap.nxdomain_queries + snap.error_queries;
    snap.dnsmasq_log_precision = snap.has_subsec_timing ? "ms" : (snap.total_queries > 0 ? "1s" : "none");

    if (snap.total_queries > 0) {
        snap.cache_hit_pct = static_cast<double>(snap.cached_queries) * 100.0 / static_cast<double>(snap.total_queries);
    }

    if (!rtts.empty()) {
        std::sort(rtts.begin(), rtts.end());
        double sum = 0.0;
        for (int v : rtts) sum += static_cast<double>(v);
        const size_t n = rtts.size();
        snap.avg_log_rtt_ms = sum / static_cast<double>(n);
        if (n % 2 == 1) {
            snap.median_log_rtt_ms = static_cast<double>(rtts[n / 2]);
        } else {
            snap.median_log_rtt_ms = (static_cast<double>(rtts[n / 2 - 1]) + static_cast<double>(rtts[n / 2])) / 2.0;
        }
        size_t idx95 = (n * 95) / 100;
        if (idx95 >= n) idx95 = n - 1;
        snap.p95_log_rtt_ms = static_cast<double>(rtts[idx95]);
        snap.rtt_sample_count = n;
    }

    for (const auto& [up, cnt] : upstream_counts) {
        snap.upstreams.emplace_back(up, cnt);
    }
    std::sort(snap.upstreams.begin(), snap.upstreams.end(),
              [](const auto& a, const auto& b) { return a.second > b.second; });
    if (!snap.upstreams.empty()) snap.active_upstream = snap.upstreams.front().first;

    snap.top_domains.reserve(dom_agg.size());
    for (auto& [_, ds] : dom_agg) {
        snap.top_domains.push_back(std::move(ds));
    }
    std::sort(snap.top_domains.begin(), snap.top_domains.end(),
              [](const DomainStat& a, const DomainStat& b) { return a.count > b.count; });
    if (snap.top_domains.size() > max_top_domains) {
        snap.top_domains.resize(max_top_domains);
    }

    // Return newest queries first (keep is_local_noise rows so the UI noise toggle works under observatory_d)
    snap.queries.reserve(std::min(max_queries, history_.size()));
    for (auto rit = history_.rbegin(); rit != history_.rend() && snap.queries.size() < max_queries; ++rit) {
        snap.queries.push_back(*rit);
    }

    // Build 24 timeline_buckets over active non-noise query span (min span 240s, bw >= 10s)
    {
        constexpr int kNumBuckets = 24;
        int64_t span = now_sec - min_non_noise_ts;
        if (span < 240) span = 240;
        int64_t bw = (span + kNumBuckets - 1) / kNumBuckets;
        if (bw < 10) bw = 10;
        int64_t last_bts = now_sec - (now_sec % bw);
        int64_t first_bts = last_bts - (static_cast<int64_t>(kNumBuckets - 1) * bw);

        snap.timeline_buckets.resize(kNumBuckets);
        for (int k = 0; k < kNumBuckets; ++k) {
            int64_t bts = first_bts + static_cast<int64_t>(k) * bw;
            std::time_t btt = static_cast<std::time_t>(bts);
            struct tm blt{};
            char tbuf[24]{};
            if (::localtime_r(&btt, &blt) != nullptr) {
                if (bw >= 60) {
                    std::snprintf(tbuf, sizeof(tbuf), "%02d:%02d", blt.tm_hour, blt.tm_min);
                } else {
                    std::snprintf(tbuf, sizeof(tbuf), "%02d:%02d:%02d", blt.tm_hour, blt.tm_min, blt.tm_sec);
                }
            } else {
                std::snprintf(tbuf, sizeof(tbuf), "%lld", static_cast<long long>(bts));
            }
            snap.timeline_buckets[k].ts = bts;
            snap.timeline_buckets[k].time_str = tbuf;
        }

        for (const auto& e : history_) {
            if (is_local_noise_query(e.domain, e.status)) continue;
            int64_t ets = (e.ts_sec > 0) ? e.ts_sec : now_sec;
            int b_idx = 0;
            if (ets >= first_bts) {
                int64_t off = (ets - first_bts) / bw;
                b_idx = (off >= kNumBuckets) ? (kNumBuckets - 1) : static_cast<int>(off);
            }
            auto& b = snap.timeline_buckets[b_idx];
            ++b.total;
            if (e.status == "CACHED") ++b.cached;
            else if (e.status == "RESOLVED" || e.status == "FORWARDED" || e.status == "PENDING") ++b.resolved;
            else if (e.status == "BLOCKED") ++b.blocked;
            else if (e.status == "NODATA") ++b.nodata;
            else if (e.status == "NXDOMAIN" || e.status == "SERVFAIL" || e.status == "REFUSED" || e.status == "TIMEOUT") ++b.error;
        }
    }

    return snap;
}

std::optional<IpDnsRecord> DnsLogCollector::lookup_ip_dns(std::string_view ip) const {
    if (ip.empty()) return std::nullopt;
    std::string nip = normalize_ip(ip);
    std::shared_lock<std::shared_mutex> lk(ip_map_mu_);
    auto it = ip_dns_map_.find(nip);
    if (it != ip_dns_map_.end()) return it->second;
    auto it2 = ip_dns_map_.find(std::string(ip));
    if (it2 != ip_dns_map_.end()) return it2->second;
    return std::nullopt;
}

void DnsLogCollector::write_dns_json(JsonWriter& w, const DnsSnapshot& snap) {
    w.begin_object();
    w.kv_int("timestamp_ms", snap.ts_ms);
    w.kv_bool("logging_enabled", snap.logging_enabled);
    w.kv_string("log_source", snap.log_source);
    w.kv_bool("has_subsec_timing", snap.has_subsec_timing);
    w.kv_string("dnsmasq_log_precision", snap.dnsmasq_log_precision);
    w.kv_uint("total_queries", snap.total_queries);
    w.kv_uint("queries_per_min", snap.queries_per_min);
    w.kv_uint("noise_count", snap.noise_count);
    w.kv_uint("unique_clients", snap.unique_clients);
    w.kv_uint("ip_map_size", snap.ip_map_size);
    w.kv_uint("cached_queries", snap.cached_queries);
    w.kv_uint("forwarded_queries", snap.forwarded_queries);
    w.kv_uint("forwarded_count", snap.forwarded_count);
    w.kv_uint("self_count", snap.self_count);
    w.kv_uint("blocked_queries", snap.blocked_queries);
    w.kv_uint("nxdomain_queries", snap.nxdomain_queries);
    w.kv_uint("nodata_queries", snap.nodata_queries);
    w.kv_uint("servfail_queries", snap.servfail_queries);
    w.kv_uint("refused_queries", snap.refused_queries);
    w.kv_uint("timeout_queries", snap.timeout_queries);
    w.kv_uint("error_queries", snap.error_queries);
    w.kv_uint("error_count", snap.error_count);
    w.kv_double("cache_hit_pct", snap.cache_hit_pct, 1);
    if (snap.avg_log_rtt_ms >= 0.0) {
        w.kv_double("avg_log_rtt_ms", snap.avg_log_rtt_ms, 1);
        w.kv_double("median_log_rtt_ms", snap.median_log_rtt_ms, 1);
        w.kv_double("p95_log_rtt_ms", snap.p95_log_rtt_ms, 1);
    } else {
        w.kv_null("avg_log_rtt_ms");
        w.kv_null("median_log_rtt_ms");
        w.kv_null("p95_log_rtt_ms");
    }
    w.kv_uint("rtt_sample_count", snap.rtt_sample_count);
    w.kv_string("active_upstream", snap.active_upstream);

    w.key("configured_upstreams");
    w.begin_array();
    for (const auto& cu : snap.configured_upstreams) {
        w.value_string(cu);
    }
    w.end_array();

    w.key("upstreams");
    w.begin_array();
    for (const auto& [up, cnt] : snap.upstreams) {
        w.begin_object();
        w.kv_string("server", up);
        w.kv_uint("count", cnt);
        w.end_object();
    }
    w.end_array();

    w.key("top_domains");
    w.begin_array();
    for (const auto& d : snap.top_domains) {
        w.begin_object();
        w.kv_string("domain", d.domain);
        w.kv_uint("count", d.count);
        w.kv_uint("blocked", d.blocked);
        w.kv_uint("cached", d.cached);
        if (d.last_duration_ms >= 0) w.kv_int("last_duration_ms", d.last_duration_ms);
        else w.kv_null("last_duration_ms");
        w.kv_int("last_ts", d.last_ts_sec);
        w.end_object();
    }
    w.end_array();

    w.key("timeline_buckets");
    w.begin_array();
    for (const auto& b : snap.timeline_buckets) {
        w.begin_object();
        w.kv_int("ts", b.ts);
        w.kv_string("time_str", b.time_str);
        w.kv_uint("cached", b.cached);
        w.kv_uint("resolved", b.resolved);
        w.kv_uint("blocked", b.blocked);
        w.kv_uint("nodata", b.nodata);
        w.kv_uint("error", b.error);
        w.kv_uint("total", b.total);
        w.end_object();
    }
    w.end_array();

    w.key("queries");
    w.begin_array();
    for (const auto& q : snap.queries) {
        w.begin_object();
        w.kv_uint("id", q.id);
        w.kv_int("ts", q.ts_sec);
        w.kv_string("time", q.time_str);
        w.kv_string("time_str", q.time_str);
        w.kv_string("client_ip", q.client_ip);
        w.kv_bool("is_self_client", q.is_self_client);
        w.kv_bool("is_local_noise", q.is_local_noise);
        w.kv_bool("was_forwarded", q.was_forwarded);
        w.kv_bool("is_synthetic_forward", q.is_synthetic_forward);
        w.kv_string("qtype", q.qtype);
        w.kv_string("domain", q.domain);
        w.kv_string("status", q.status);
        w.kv_string("upstream", q.upstream);
        w.key("upstreams");
        w.begin_array();
        for (const auto& u : q.upstreams) w.value_string(u);
        w.end_array();
        if (q.duration_ms >= 0) w.kv_int("duration_ms", q.duration_ms);
        else w.kv_null("duration_ms");
        w.kv_bool("duration_precise", q.duration_precise);
        w.kv_bool("duration_coarse", q.duration_coarse);
        w.key("answers");
        w.begin_array();
        for (const auto& a : q.answers) w.value_string(a);
        w.end_array();
        w.key("cname_chain");
        w.begin_array();
        for (const auto& c : q.cname_chain) w.value_string(c);
        w.end_array();
        w.end_object();
    }
    w.end_array();
    w.end_object();
}

}  // namespace sm
