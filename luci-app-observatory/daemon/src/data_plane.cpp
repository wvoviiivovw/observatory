#include "data_plane.hpp"

#include <dirent.h>
#include <unistd.h>

#include <algorithm>
#include <charconv>
#include <cmath>
#include <cstdio>

namespace sm {

namespace {

inline double clamp_pct(double v) noexcept {
    if (!std::isfinite(v) || v < 0.0) return 0.0;
    if (v > 100.0) return 100.0;
    return v;
}

inline uint64_t safe_u64_delta(uint64_t cur, uint64_t prev) noexcept {
    return (cur >= prev) ? (cur - prev) : cur;
}

inline uint64_t clamped_sub(uint64_t cur, uint64_t prev) noexcept {
    return (cur >= prev) ? (cur - prev) : 0;
}

std::string fmt_f1(double v) {
    if (!std::isfinite(v)) return "0.0";
    char buf[32];
    int n = std::snprintf(buf, sizeof(buf), "%.1f", v);
    if (n <= 0) return "0.0";
    return std::string(buf, std::min(static_cast<size_t>(n), sizeof(buf) - 1));
}

bool parse_hex_u32_dp(std::string_view sv, uint32_t& out) noexcept {
    if (sv.empty() || sv.size() > 8) return false;
    uint32_t v = 0;
    auto [ptr, ec] = std::from_chars(sv.data(), sv.data() + sv.size(), v, 16);
    if (ec != std::errc{} || ptr != sv.data() + sv.size()) return false;
    out = v;
    return true;
}

bool parse_cpu_tick_columns(std::string_view rest, CpuTickSnapshot& out) noexcept {
    uint64_t vals[10]{};
    int count = 0;
    size_t i = 0;
    while (i < rest.size() && count < 10) {
        while (i < rest.size() && (rest[i] == ' ' || rest[i] == '\t')) ++i;
        if (i >= rest.size()) break;
        size_t j = i;
        while (j < rest.size() && rest[j] >= '0' && rest[j] <= '9') ++j;
        if (j == i) break;
        auto v = parse_u64(rest.substr(i, j - i));
        if (!v) break;
        vals[count++] = *v;
        i = j;
    }
    if (count < 4) return false;
    out.user = vals[0];
    out.nice = vals[1];
    out.system = vals[2];
    out.idle = vals[3];
    out.iowait = vals[4];
    out.irq = vals[5];
    out.softirq = vals[6];
    out.steal = vals[7];
    out.guest = vals[8];
    out.guest_nice = vals[9];
    // Linux /proc/stat already includes guest in user and guest_nice in nice; sum only columns 0..7.
    uint64_t sum = 0;
    const int base_cols = std::min(count, 8);
    for (int k = 0; k < base_cols; ++k) sum += vals[k];
    out.total = sum;
    out.valid = true;
    return true;
}

size_t dp_skip_ws(std::string_view s, size_t pos) noexcept {
    while (pos < s.size() && (s[pos] == ' ' || s[pos] == '\t' || s[pos] == '\r' || s[pos] == '\n')) {
        ++pos;
    }
    return pos;
}

size_t dp_skip_json_string(std::string_view s, size_t pos) noexcept {
    if (pos >= s.size() || s[pos] != '"') return pos;
    ++pos;
    while (pos < s.size()) {
        if (s[pos] == '\\') {
            pos = (pos + 2 <= s.size()) ? (pos + 2) : s.size();
            continue;
        }
        if (s[pos] == '"') return pos + 1;
        ++pos;
    }
    return s.size();
}

size_t dp_skip_json_value(std::string_view s, size_t pos) noexcept {
    pos = dp_skip_ws(s, pos);
    if (pos >= s.size()) return pos;
    char c = s[pos];
    if (c == '"') return dp_skip_json_string(s, pos);
    if (c == '{' || c == '[') {
        int depth = 0;
        while (pos < s.size()) {
            if (s[pos] == '"') {
                pos = dp_skip_json_string(s, pos);
                continue;
            }
            if (s[pos] == '{' || s[pos] == '[') {
                ++depth;
            } else if (s[pos] == '}' || s[pos] == ']') {
                --depth;
                if (depth <= 0) return pos + 1;
            }
            ++pos;
        }
        return s.size();
    }
    while (pos < s.size() && s[pos] != ',' && s[pos] != '}' && s[pos] != ']' &&
           s[pos] != ' ' && s[pos] != '\t' && s[pos] != '\r' && s[pos] != '\n') {
        ++pos;
    }
    return pos;
}

std::string_view strip_uci_comment_dp(std::string_view raw) noexcept {
    bool in_sq = false;
    bool in_dq = false;
    for (size_t i = 0; i < raw.size(); ++i) {
        char c = raw[i];
        if (c == '\\' && in_dq && i + 1 < raw.size()) {
            ++i;
            continue;
        }
        if (c == '\'' && !in_dq) {
            in_sq = !in_sq;
        } else if (c == '"' && !in_sq) {
            in_dq = !in_dq;
        } else if (c == '#' && !in_sq && !in_dq) {
            return raw.substr(0, i);
        }
    }
    return raw;
}

std::string_view next_uci_tok(std::string_view& sv) noexcept {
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
}

long cached_clk_tck() noexcept {
    static const long kClk = []() {
        long v = ::sysconf(_SC_CLK_TCK);
        return (v > 0) ? v : 100L;
    }();
    return kClk;
}

}  // namespace

// ---- CPU Breakdown ---------------------------------------------------------

bool parse_proc_stat_detailed(std::string_view content,
                              CpuTickSnapshot& total_out,
                              std::vector<CpuTickSnapshot>& cores_out) {
    total_out = CpuTickSnapshot{};
    cores_out.clear();

    size_t pos = 0;
    while (pos < content.size()) {
        size_t eol = content.find('\n', pos);
        if (eol == std::string_view::npos) eol = content.size();
        std::string_view line = content.substr(pos, eol - pos);
        if (!line.empty() && line.back() == '\r') line.remove_suffix(1);
        pos = (eol < content.size()) ? (eol + 1) : eol;

        if (line.size() < 4 || line.substr(0, 3) != "cpu") continue;

        if (line[3] == ' ' || line[3] == '\t') {
            CpuTickSnapshot tot;
            tot.id = -1;
            if (parse_cpu_tick_columns(line.substr(4), tot)) {
                total_out = tot;
            }
        } else if (line[3] >= '0' && line[3] <= '9') {
            size_t j = 3;
            while (j < line.size() && line[j] >= '0' && line[j] <= '9') ++j;
            if (j >= line.size() || (line[j] != ' ' && line[j] != '\t')) continue;
            auto cid = parse_i64(line.substr(3, j - 3));
            if (!cid || *cid < 0 || *cid > 4096) continue;
            CpuTickSnapshot core;
            core.id = static_cast<int>(*cid);
            if (parse_cpu_tick_columns(line.substr(j + 1), core)) {
                cores_out.push_back(core);
            }
        }
    }

    std::sort(cores_out.begin(), cores_out.end(), [](const CpuTickSnapshot& a, const CpuTickSnapshot& b) {
        return a.id < b.id;
    });
    return total_out.valid;
}

CpuBreakdown compute_cpu_breakdown(const CpuTickSnapshot& prev_total,
                                   const std::vector<CpuTickSnapshot>& prev_cores,
                                   const CpuTickSnapshot& cur_total,
                                   const std::vector<CpuTickSnapshot>& cur_cores) {
    CpuBreakdown out;
    out.cores = static_cast<int>(cur_cores.size());

    if (prev_total.valid && cur_total.valid) {
        const uint64_t d_user = clamped_sub(cur_total.user, prev_total.user);
        const uint64_t d_nice = clamped_sub(cur_total.nice, prev_total.nice);
        const uint64_t d_sys = clamped_sub(cur_total.system, prev_total.system);
        const uint64_t d_idle = clamped_sub(cur_total.idle, prev_total.idle);
        const uint64_t d_iowait = clamped_sub(cur_total.iowait, prev_total.iowait);
        const uint64_t d_irq = clamped_sub(cur_total.irq, prev_total.irq);
        const uint64_t d_softirq = clamped_sub(cur_total.softirq, prev_total.softirq);
        const uint64_t d_steal = clamped_sub(cur_total.steal, prev_total.steal);
        const uint64_t dt = d_user + d_nice + d_sys + d_idle + d_iowait +
                            d_irq + d_softirq + d_steal;
        if (dt > 0) {
            const double dtd = static_cast<double>(dt);
            const uint64_t d_idle_all = std::min(dt, d_idle + d_iowait);
            out.busy_pct = clamp_pct(static_cast<double>(dt - d_idle_all) * 100.0 / dtd);
            out.usr_pct = clamp_pct(static_cast<double>(d_user + d_nice) * 100.0 / dtd);
            out.sys_pct = clamp_pct(static_cast<double>(d_sys) * 100.0 / dtd);
            out.softirq_pct = clamp_pct(static_cast<double>(d_softirq) * 100.0 / dtd);
            out.irq_pct = clamp_pct(static_cast<double>(d_irq) * 100.0 / dtd);
            out.iowait_pct = clamp_pct(static_cast<double>(d_iowait) * 100.0 / dtd);
        }
    }

    out.per_core.reserve(cur_cores.size());
    bool have_max = false;
    for (const auto& cc : cur_cores) {
        CpuCoreStats cs;
        cs.id = cc.id;
        for (const auto& pc : prev_cores) {
            if (pc.id == cc.id && pc.valid && cc.valid) {
                const uint64_t d_user = clamped_sub(cc.user, pc.user);
                const uint64_t d_nice = clamped_sub(cc.nice, pc.nice);
                const uint64_t d_sys = clamped_sub(cc.system, pc.system);
                const uint64_t d_idle = clamped_sub(cc.idle, pc.idle);
                const uint64_t d_iowait = clamped_sub(cc.iowait, pc.iowait);
                const uint64_t d_irq = clamped_sub(cc.irq, pc.irq);
                const uint64_t d_softirq = clamped_sub(cc.softirq, pc.softirq);
                const uint64_t d_steal = clamped_sub(cc.steal, pc.steal);
                const uint64_t dt = d_user + d_nice + d_sys + d_idle + d_iowait +
                                    d_irq + d_softirq + d_steal;
                if (dt > 0) {
                    const double dtd = static_cast<double>(dt);
                    const uint64_t d_idle_all = std::min(dt, d_idle + d_iowait);
                    cs.busy_pct = clamp_pct(static_cast<double>(dt - d_idle_all) * 100.0 / dtd);
                    cs.softirq_pct = clamp_pct(static_cast<double>(d_softirq) * 100.0 / dtd);
                }
                break;
            }
        }
        if (!have_max || cs.busy_pct > out.max_core_busy_pct) {
            out.max_core_busy_pct = cs.busy_pct;
            out.max_core_idx = cs.id;
            have_max = true;
        }
        out.per_core.push_back(cs);
    }

    return out;
}

// ---- Softnet Stats ---------------------------------------------------------

std::vector<SoftnetCpuRaw> parse_proc_softnet_stat(std::string_view content) {
    std::vector<SoftnetCpuRaw> rows;
    size_t pos = 0;
    while (pos < content.size()) {
        size_t eol = content.find('\n', pos);
        if (eol == std::string_view::npos) eol = content.size();
        std::string_view line = trim_sv(content.substr(pos, eol - pos));
        pos = (eol < content.size()) ? (eol + 1) : eol;
        if (line.empty()) continue;

        uint32_t cols[3]{};
        int n = 0;
        size_t p = 0;
        bool ok = true;
        while (p < line.size() && n < 3) {
            while (p < line.size() && (line[p] == ' ' || line[p] == '\t')) ++p;
            if (p >= line.size()) break;
            size_t q = p;
            while (q < line.size() && line[q] != ' ' && line[q] != '\t') ++q;
            if (!parse_hex_u32_dp(line.substr(p, q - p), cols[n])) {
                ok = false;
                break;
            }
            ++n;
            p = q;
        }
        if (ok && n == 3) {
            rows.push_back(SoftnetCpuRaw{cols[0], cols[1], cols[2]});
        }
    }
    return rows;
}

void SoftnetTracker::reset() noexcept {
    initialized_ = false;
    prev_.clear();
    processed_total_ = 0;
    dropped_total_ = 0;
    time_squeeze_total_ = 0;
    last_ = SoftnetStats{};
}

SoftnetStats SoftnetTracker::update(const std::vector<SoftnetCpuRaw>& cur, double dt_sec) {
    if (cur.empty()) return last_;

    if (!initialized_) {
        initialized_ = true;
        prev_ = cur;
        processed_total_ = 0;
        dropped_total_ = 0;
        time_squeeze_total_ = 0;
        for (const auto& r : cur) {
            processed_total_ += r.processed;
            dropped_total_ += r.dropped;
            time_squeeze_total_ += r.time_squeeze;
        }
        last_ = SoftnetStats{};
        last_.processed_total = processed_total_;
        last_.dropped_total = dropped_total_;
        last_.time_squeeze_total = time_squeeze_total_;
        return last_;
    }

    if (dt_sec < 0.05) {
        return last_;
    }

    uint64_t dp_sum = 0;
    uint64_t dd_sum = 0;
    uint64_t ds_sum = 0;
    for (size_t i = 0; i < cur.size(); ++i) {
        if (i < prev_.size()) {
            // Intentional unsigned 32-bit wrap-around subtraction
            const uint32_t dp = static_cast<uint32_t>(cur[i].processed - prev_[i].processed);
            const uint32_t dd = static_cast<uint32_t>(cur[i].dropped - prev_[i].dropped);
            const uint32_t ds = static_cast<uint32_t>(cur[i].time_squeeze - prev_[i].time_squeeze);
            dp_sum += dp;
            dd_sum += dd;
            ds_sum += ds;
        } else {
            dp_sum += cur[i].processed;
            dd_sum += cur[i].dropped;
            ds_sum += cur[i].time_squeeze;
        }
    }

    prev_ = cur;
    processed_total_ += dp_sum;
    dropped_total_ += dd_sum;
    time_squeeze_total_ += ds_sum;

    SoftnetStats out;
    out.processed_total = processed_total_;
    out.dropped_total = dropped_total_;
    out.time_squeeze_total = time_squeeze_total_;
    out.processed_delta = dp_sum;
    out.dropped_delta = dd_sum;
    out.time_squeeze_delta = ds_sum;
    out.dropped_rate = static_cast<double>(dd_sum) / dt_sec;
    out.time_squeeze_rate = static_cast<double>(ds_sum) / dt_sec;
    last_ = out;
    return out;
}

// ---- Top Network CPU Consumers ---------------------------------------------

bool is_network_process_comm(std::string_view comm) {
    if (comm.empty()) return false;
    std::string low = to_lower_ascii(comm);

    // Proxy engines (including 15-char truncated comm 'sing-box-extend', 'sing-box-tiny', 'podkop-engine')
    if (low.starts_with("sing-box") || low.starts_with("podkop-engine") ||
        low == "xray" || low == "mihomo" ||
        low == "clash" || low == "clash-meta" || low == "hysteria" ||
        low == "hysteria2" || low == "v2ray") {
        return true;
    }

    // Kernel NAPI / softirq
    if (low.starts_with("ksoftirqd/") || low.starts_with("napi/")) {
        return true;
    }

    // VPN / tunnels
    if (low.starts_with("wg-crypt") || low.starts_with("awg-crypt") ||
        low == "openvpn" || low == "tailscaled" || low == "zerotier-one" ||
        low == "pppd" || low.starts_with("tun")) {
        return true;
    }
    if (low == "wg" ||
        (low.starts_with("wg") && low.size() > 2 &&
         (low[2] == '-' || low[2] == '_' || low[2] == '/' ||
          (low[2] >= '0' && low[2] <= '9')))) {
        return true;
    }
    if (low == "awg" ||
        (low.starts_with("awg") && low.size() > 3 &&
         (low[3] == '-' || low[3] == '_' || low[3] == '/' ||
          (low[3] >= '0' && low[3] <= '9')))) {
        return true;
    }

    // Core router net
    if (low == "dnsmasq" || low == "observatory_d") {
        return true;
    }

    return false;
}

bool parse_proc_pid_stat(std::string_view content, ProcPidSample& out) {
    const size_t lp = content.find('(');
    const size_t rp = content.rfind(')');
    if (lp == std::string_view::npos || rp == std::string_view::npos || rp <= lp + 1 || lp == 0) {
        return false;
    }

    auto pid_v = parse_i64(trim_sv(content.substr(0, lp)));
    if (!pid_v || *pid_v <= 0 || *pid_v > 4194304) return false;

    std::string_view comm = content.substr(lp + 1, rp - lp - 1);
    std::string_view rest = content.substr(rp + 1);

    // Token index after ')':
    // 0: state (field 3), ..., 11: utime (field 14), 12: stime (field 15), ..., 19: starttime (field 22)
    std::optional<uint64_t> utime;
    std::optional<uint64_t> stime;
    std::optional<uint64_t> starttime;

    size_t p = 0;
    int idx = 0;
    while (p < rest.size() && idx <= 19) {
        while (p < rest.size() && (rest[p] == ' ' || rest[p] == '\t' || rest[p] == '\r' || rest[p] == '\n')) {
            ++p;
        }
        if (p >= rest.size()) break;
        size_t q = p;
        while (q < rest.size() && rest[q] != ' ' && rest[q] != '\t' && rest[q] != '\r' && rest[q] != '\n') {
            ++q;
        }
        std::string_view tok = rest.substr(p, q - p);
        if (idx == 11) {
            utime = parse_u64(tok);
        } else if (idx == 12) {
            stime = parse_u64(tok);
        } else if (idx == 19) {
            starttime = parse_u64(tok);
        }
        ++idx;
        p = q;
    }

    if (!utime || !stime || !starttime) return false;

    out.pid = static_cast<int32_t>(*pid_v);
    out.comm.assign(comm.data(), comm.size());
    out.utime = *utime;
    out.stime = *stime;
    out.starttime = *starttime;
    return true;
}

std::vector<ProcPidSample> scan_proc_net_samples() {
    std::vector<ProcPidSample> samples;
    DIR* dir = ::opendir("/proc");
    if (!dir) return samples;

    std::string buf;
    buf.reserve(512);
    char path[64];

    struct dirent* ent = nullptr;
    while ((ent = ::readdir(dir)) != nullptr) {
        const char* name = ent->d_name;
        if (name[0] < '1' || name[0] > '9') continue;
        bool all_digits = true;
        size_t len = 0;
        for (; name[len] != '\0'; ++len) {
            if (name[len] < '0' || name[len] > '9' || len >= 12) {
                all_digits = false;
                break;
            }
        }
        if (!all_digits) continue;

        int pn = std::snprintf(path, sizeof(path), "/proc/%s/stat", name);
        if (pn <= 0 || static_cast<size_t>(pn) >= sizeof(path)) continue;

        if (!read_file_to_string(path, buf, 1024)) continue;
        const size_t lp = buf.find('(');
        const size_t rp = buf.rfind(')');
        if (lp == std::string::npos || rp == std::string::npos || rp <= lp + 1) continue;
        std::string_view comm(buf.data() + lp + 1, rp - lp - 1);
        if (!is_network_process_comm(comm)) continue;

        ProcPidSample sample;
        if (parse_proc_pid_stat(buf, sample)) {
            samples.push_back(std::move(sample));
        }
    }

    ::closedir(dir);
    return samples;
}

size_t NetProcTracker::KeyHash::operator()(const Key& k) const noexcept {
    uint64_t h = (static_cast<uint64_t>(static_cast<uint32_t>(k.pid)) << 32) ^ k.starttime;
    h ^= (h >> 33);
    h *= 0xff51afd7ed558ccdULL;
    h ^= (h >> 33);
    return static_cast<size_t>(h);
}

void NetProcTracker::reset() noexcept {
    prev_mono_ms_ = 0;
    prev_ticks_.clear();
    last_.clear();
}

std::vector<NetProcCpu> NetProcTracker::update(const std::vector<ProcPidSample>& samples,
                                               int64_t now_mono_ms,
                                               int cores,
                                               long clk_tck) {
    const double dt_sec = (prev_mono_ms_ > 0 && now_mono_ms > prev_mono_ms_)
                              ? static_cast<double>(now_mono_ms - prev_mono_ms_) / 1000.0
                              : 0.0;
    if (prev_mono_ms_ > 0 && dt_sec < 0.05) {
        return last_;
    }

    const long tck = (clk_tck > 0) ? clk_tck : cached_clk_tck();
    const double dt_ticks = dt_sec * static_cast<double>(tck);
    const int norm_cores = std::max(1, cores);
    const double max_core_pct = static_cast<double>(norm_cores) * 100.0;

    std::unordered_map<Key, uint64_t, KeyHash> next_ticks;
    next_ticks.reserve(samples.size());
    std::vector<NetProcCpu> res;
    res.reserve(samples.size());

    for (const auto& s : samples) {
        if (!is_network_process_comm(s.comm)) continue;
        const Key key{s.pid, s.starttime};
        const uint64_t cur_ticks = s.utime + s.stime;
        next_ticks[key] = cur_ticks;

        double cpu_pct = 0.0;
        if (dt_ticks > 0.0) {
            auto it = prev_ticks_.find(key);
            if (it != prev_ticks_.end() && cur_ticks >= it->second) {
                const uint64_t d = cur_ticks - it->second;
                cpu_pct = (static_cast<double>(d) / dt_ticks) * 100.0;
                if (!std::isfinite(cpu_pct) || cpu_pct < 0.0) cpu_pct = 0.0;
                if (cpu_pct > max_core_pct) cpu_pct = max_core_pct;
            }
        }
        const double cpu_total_pct = clamp_pct(cpu_pct / static_cast<double>(norm_cores));
        res.push_back(NetProcCpu{s.pid, s.comm, cpu_pct, cpu_total_pct});
    }

    prev_ticks_ = std::move(next_ticks);
    prev_mono_ms_ = now_mono_ms;

    std::sort(res.begin(), res.end(), [](const NetProcCpu& a, const NetProcCpu& b) {
        if (a.cpu_pct != b.cpu_pct) return a.cpu_pct > b.cpu_pct;
        if (a.name != b.name) return a.name < b.name;
        return a.pid < b.pid;
    });
    if (res.size() > 8) res.resize(8);

    last_ = res;
    return res;
}

// ---- Fast Path vs TPROXY (nft counters + UCI + net.json) -------------------

bool parse_truba_nft_counters_json(std::string_view json_text, TrubaNftCounters& out) {
    out = TrubaNftCounters{};
    auto nft_arr_opt = json_extract_raw_field(json_text, "nftables");
    if (!nft_arr_opt) return false;

    std::string_view arr = *nft_arr_opt;
    size_t pos = dp_skip_ws(arr, 0);
    if (pos >= arr.size() || arr[pos] != '[') return false;
    ++pos;

    int matched = 0;
    while (pos < arr.size()) {
        pos = dp_skip_ws(arr, pos);
        if (pos >= arr.size() || arr[pos] == ']') break;
        if (arr[pos] == ',') {
            ++pos;
            continue;
        }
        const size_t elem_end = dp_skip_json_value(arr, pos);
        if (elem_end <= pos) break;
        std::string_view elem = trim_sv(arr.substr(pos, elem_end - pos));
        pos = elem_end;

        auto ctr_opt = json_extract_raw_field(elem, "counter");
        if (!ctr_opt) continue;

        auto tbl_opt = json_extract_string_field(*ctr_opt, "table");
        if (tbl_opt && !tbl_opt->empty() && *tbl_opt != "truba_proxy") continue;

        auto name_opt = json_extract_string_field(*ctr_opt, "name");
        if (!name_opt || name_opt->empty()) continue;

        uint64_t pkts = 0;
        uint64_t bytes = 0;
        if (auto p_raw = json_extract_raw_field(*ctr_opt, "packets")) {
            if (auto pv = parse_u64(*p_raw)) pkts = *pv;
        }
        if (auto b_raw = json_extract_raw_field(*ctr_opt, "bytes")) {
            if (auto bv = parse_u64(*b_raw)) bytes = *bv;
        }

        NftCounterValue* slot = nullptr;
        const std::string& nm = *name_opt;
        if (nm == "cnt_proxy_new") slot = &out.proxy_new;
        else if (nm == "cnt_proxy_pkts") slot = &out.proxy_pkts;
        else if (nm == "cnt_fastpath_new") slot = &out.fastpath_new;
        else if (nm == "cnt_fastpath_pkts") slot = &out.fastpath_pkts;
        else if (nm == "cnt_fastpath_bypass") slot = &out.fastpath_bypass;
        else if (nm == "cnt_proxy_output") slot = &out.proxy_output;
        else if (nm == "cnt_hit_fakeip") slot = &out.hit_fakeip;
        else if (nm == "cnt_hit_cidr") slot = &out.hit_cidr;
        else if (nm == "cnt_hit_dyn") slot = &out.hit_dyn;
        else if (nm == "cnt_hit_client") slot = &out.hit_client;
        else if (nm == "cnt_hit_port") slot = &out.hit_port;
        else if (nm == "cnt_sched_block") slot = &out.sched_block;

        if (slot) {
            slot->packets = pkts;
            slot->bytes = bytes;
            slot->present = true;
            ++matched;
        }
    }

    out.valid = (matched > 0);
    return out.valid;
}

TrubaUciMeta parse_uci_truba_dataplane_meta(std::string_view uci_text) {
    TrubaUciMeta meta;
    bool in_main = false;
    std::string enabled_raw;

    size_t pos = 0;
    while (pos < uci_text.size()) {
        size_t nl = uci_text.find('\n', pos);
        if (nl == std::string_view::npos) nl = uci_text.size();
        std::string_view line = trim_sv(strip_uci_comment_dp(uci_text.substr(pos, nl - pos)));
        pos = (nl < uci_text.size()) ? (nl + 1) : nl;
        if (line.empty()) continue;

        std::string_view rest = line;
        std::string_view kw = next_uci_tok(rest);
        if (kw == "config") {
            std::string_view sec_type = next_uci_tok(rest);
            std::string_view sec_name = next_uci_tok(rest);
            in_main = (sec_type == "main" && (sec_name.empty() || sec_name == "settings"));
        } else if (in_main && kw == "option") {
            std::string_view key = next_uci_tok(rest);
            std::string_view val = next_uci_tok(rest);
            if (key == "mode") meta.mode.assign(val.data(), val.size());
            else if (key == "enabled") enabled_raw.assign(val.data(), val.size());
            else if (key == "intercept_mode") meta.intercept_mode.assign(val.data(), val.size());
            else if (key == "intercept_scope") meta.intercept_scope.assign(val.data(), val.size());
            else if (key == "dns_mode") meta.dns_mode.assign(val.data(), val.size());
        }
    }

    const std::string en_low = to_lower_ascii(enabled_raw);
    meta.enabled = (en_low == "1" || en_low == "true" || en_low == "yes");
    meta.truba_active = meta.enabled && (meta.mode.empty() || meta.mode == "managed");
    return meta;
}

TrubaNetJsonMeta parse_truba_net_json(std::string_view json_text) {
    TrubaNetJsonMeta meta;
    json_text = trim_sv(json_text);
    if (json_text.empty() || json_text.front() != '{') return meta;

    meta.present = true;
    if (auto es = json_extract_string_field(json_text, "effective_scope")) {
        meta.effective_scope = std::move(*es);
    }
    if (auto dm = json_extract_string_field(json_text, "dns_mode")) {
        meta.dns_mode = std::move(*dm);
    }
    if (auto md = json_extract_string_field(json_text, "mode")) {
        meta.mode = std::move(*md);
    }
    if (auto fk = json_extract_raw_field(json_text, "fakeip")) {
        if (*fk == "true") {
            meta.has_fakeip = true;
            meta.fakeip = true;
        } else if (*fk == "false") {
            meta.has_fakeip = true;
            meta.fakeip = false;
        }
    }
    return meta;
}

void FastPathTracker::reset() noexcept {
    has_prev_nft_ = false;
    prev_nft_ = TrubaNftCounters{};
    has_prev_wan_ = false;
    prev_wan_bytes_ = 0;
    last_ = FastPathStats{};
}

FastPathStats FastPathTracker::update(const std::optional<TrubaNftCounters>& cur_nft,
                                      const TrubaUciMeta& uci_meta,
                                      const TrubaNetJsonMeta& net_meta,
                                      uint64_t cur_wan_bytes) {
    FastPathStats out;
    out.truba_active = uci_meta.truba_active;
    out.intercept_mode = !uci_meta.intercept_mode.empty() ? uci_meta.intercept_mode : net_meta.mode;
    out.intercept_scope = uci_meta.intercept_scope;
    out.effective_scope = !net_meta.effective_scope.empty() ? net_meta.effective_scope : uci_meta.intercept_scope;
    if (!net_meta.dns_mode.empty()) {
        out.dns_mode = net_meta.dns_mode;
    } else if (net_meta.has_fakeip) {
        out.dns_mode = net_meta.fakeip ? "fakeip" : "realip";
    } else {
        out.dns_mode = uci_meta.dns_mode;
    }

    if (!cur_nft || !cur_nft->valid) {
        out.available = false;
        out.wan_bytes_delta = has_prev_wan_ ? safe_u64_delta(cur_wan_bytes, prev_wan_bytes_) : 0;
        has_prev_nft_ = false;
        prev_wan_bytes_ = cur_wan_bytes;
        has_prev_wan_ = true;
        last_ = out;
        return out;
    }

    out.available = true;
    out.hits.fakeip = cur_nft->hit_fakeip.packets;
    out.hits.cidr = cur_nft->hit_cidr.packets;
    out.hits.dyn = cur_nft->hit_dyn.packets;
    out.hits.client = cur_nft->hit_client.packets;
    out.hits.port = cur_nft->hit_port.packets;
    out.hits.sched_block = cur_nft->sched_block.packets;

    if (!has_prev_nft_) {
        prev_nft_ = *cur_nft;
        has_prev_nft_ = true;
        prev_wan_bytes_ = cur_wan_bytes;
        has_prev_wan_ = true;
        last_ = out;
        return out;
    }

    const uint64_t d_proxy_pkts_b = safe_u64_delta(cur_nft->proxy_pkts.bytes, prev_nft_.proxy_pkts.bytes);
    const uint64_t d_proxy_out_b = safe_u64_delta(cur_nft->proxy_output.bytes, prev_nft_.proxy_output.bytes);
    const uint64_t d_fp_pkts_b = safe_u64_delta(cur_nft->fastpath_pkts.bytes, prev_nft_.fastpath_pkts.bytes);
    const uint64_t d_fp_bypass_b = safe_u64_delta(cur_nft->fastpath_bypass.bytes, prev_nft_.fastpath_bypass.bytes);

    const uint64_t d_proxy_pkts_p = safe_u64_delta(cur_nft->proxy_pkts.packets, prev_nft_.proxy_pkts.packets);
    const uint64_t d_proxy_out_p = safe_u64_delta(cur_nft->proxy_output.packets, prev_nft_.proxy_output.packets);
    const uint64_t d_fp_pkts_p = safe_u64_delta(cur_nft->fastpath_pkts.packets, prev_nft_.fastpath_pkts.packets);
    const uint64_t d_fp_bypass_p = safe_u64_delta(cur_nft->fastpath_bypass.packets, prev_nft_.fastpath_bypass.packets);

    out.tproxy_bytes_delta = d_proxy_pkts_b + d_proxy_out_b;
    out.fastpath_bytes_delta = d_fp_pkts_b + d_fp_bypass_b;
    out.tproxy_pkts_delta = d_proxy_pkts_p + d_proxy_out_p;
    out.fastpath_pkts_delta = d_fp_pkts_p + d_fp_bypass_p;
    out.proxy_new_delta = safe_u64_delta(cur_nft->proxy_new.packets, prev_nft_.proxy_new.packets);
    out.fastpath_new_delta = safe_u64_delta(cur_nft->fastpath_new.packets, prev_nft_.fastpath_new.packets);
    out.wan_bytes_delta = has_prev_wan_ ? safe_u64_delta(cur_wan_bytes, prev_wan_bytes_) : 0;

    out.tproxy_vs_wan_pct = (out.wan_bytes_delta > 0)
                                ? std::min(100.0, static_cast<double>(out.tproxy_bytes_delta) * 100.0 /
                                                      static_cast<double>(out.wan_bytes_delta))
                                : 0.0;

    if (out.tproxy_bytes_delta > 0 || out.fastpath_bytes_delta > 0) {
        const double total_b = static_cast<double>(out.tproxy_bytes_delta) +
                               static_cast<double>(out.fastpath_bytes_delta);
        out.fastpath_pct = clamp_pct(static_cast<double>(out.fastpath_bytes_delta) * 100.0 / total_b);
        out.tproxy_pct = clamp_pct(100.0 - out.fastpath_pct);
    } else if (out.wan_bytes_delta > 0) {
        out.tproxy_pct = clamp_pct(out.tproxy_vs_wan_pct);
        out.fastpath_pct = clamp_pct(100.0 - out.tproxy_pct);
    } else {
        out.fastpath_pct = 0.0;
        out.tproxy_pct = 0.0;
    }

    prev_nft_ = *cur_nft;
    prev_wan_bytes_ = cur_wan_bytes;
    has_prev_wan_ = true;
    last_ = out;
    return out;
}

// ---- Diagnostic Hints ------------------------------------------------------

std::vector<DataPlaneHint> compute_data_plane_hints(const DataPlaneHealth& dp) {
    std::vector<DataPlaneHint> hints;

    if (dp.softnet.dropped_delta > 0) {
        hints.push_back(DataPlaneHint{
            "softnet_dropped",
            "err",
            "Softnet packet drops detected",
            "+" + std::to_string(dp.softnet.dropped_delta) + " packets dropped in softnet backlog (total " +
                std::to_string(dp.softnet.dropped_total) +
                "). Raise net.core.netdev_max_backlog or offload direct traffic via Selective (Fast Path)."
        });
    }

    if (dp.softnet.time_squeeze_delta > 0 || dp.softnet.time_squeeze_rate >= 1.0) {
        hints.push_back(DataPlaneHint{
            "softnet_squeeze",
            "warn",
            "Softnet NAPI time_squeeze active",
            "+" + std::to_string(dp.softnet.time_squeeze_delta) + " NAPI budget exhaustions (" +
                fmt_f1(dp.softnet.time_squeeze_rate) +
                "/s). Check SoftIRQ load, IRQ affinity/RPS, or net.core.netdev_budget."
        });
    }

    if (dp.fastpath.truba_active &&
        (dp.fastpath.intercept_scope == "all" ||
         dp.fastpath.effective_scope == "all" ||
         dp.fastpath.effective_scope == "all_fallback")) {
        double singbox_cpu = 0.0;
        for (const auto& p : dp.top_net_procs) {
            const std::string low_name = to_lower_ascii(p.name);
            if ((low_name.starts_with("sing-box") || low_name.starts_with("podkop-engine")) &&
                p.cpu_pct > singbox_cpu) {
                singbox_cpu = p.cpu_pct;
            }
        }
        if (singbox_cpu > 70.0) {
            const bool is_fallback = (dp.fastpath.effective_scope == "all_fallback");
            const bool is_tun_auto = (dp.fastpath.intercept_mode == "tun_auto");
            std::string detail;
            if (is_fallback) {
                detail = "sing-box is using " + fmt_f1(singbox_cpu) +
                         "% of 1 core while effective_scope is all_fallback. Enable FakeIP DNS mode and Selective (Fast Path) to bypass direct traffic in nftables.";
            } else if (is_tun_auto) {
                detail = "sing-box is using " + fmt_f1(singbox_cpu) +
                         "% of 1 core under full TUN Auto Redirect interception (all). Switch to Selective with FakeIP so direct traffic bypasses sing-box in the kernel via route_address.";
            } else {
                detail = "sing-box is using " + fmt_f1(singbox_cpu) +
                         "% of 1 core with full interception (all). Enable Selective (Fast Path) to keep direct traffic in the kernel fast path.";
            }
            hints.push_back(DataPlaneHint{
                "singbox_high_cpu_all",
                "warn",
                "High sing-box CPU under full interception",
                std::move(detail)
            });
        }
    }

    if (dp.cpu.max_core_busy_pct >= 85.0 && dp.cpu.softirq_pct >= 35.0) {
        const char* sev = (dp.cpu.max_core_busy_pct >= 95.0 || dp.cpu.softirq_pct >= 60.0) ? "err" : "warn";
        hints.push_back(DataPlaneHint{
            "softirq_saturation",
            sev,
            "CPU SoftIRQ saturation",
            "Core #" + std::to_string(dp.cpu.max_core_idx) + " is at " +
                fmt_f1(dp.cpu.max_core_busy_pct) + "% busy with " +
                fmt_f1(dp.cpu.softirq_pct) +
                "% SoftIRQ. Check IRQ affinity / RPS or offload direct traffic via Selective (Fast Path)."
        });
    }

    return hints;
}

// ---- JSON Serialization ----------------------------------------------------

void write_data_plane_json(JsonWriter& w, const DataPlaneHealth& dp) {
    w.begin_object();

    w.key("cpu");
    w.begin_object();
    w.kv_int("cores", dp.cpu.cores);
    w.kv_double("busy_pct", dp.cpu.busy_pct, 1);
    w.kv_double("usr_pct", dp.cpu.usr_pct, 1);
    w.kv_double("sys_pct", dp.cpu.sys_pct, 1);
    w.kv_double("softirq_pct", dp.cpu.softirq_pct, 1);
    w.kv_double("irq_pct", dp.cpu.irq_pct, 1);
    w.kv_double("iowait_pct", dp.cpu.iowait_pct, 1);
    w.kv_double("max_core_busy_pct", dp.cpu.max_core_busy_pct, 1);
    w.kv_int("max_core_idx", dp.cpu.max_core_idx);
    w.key("per_core");
    w.begin_array();
    for (const auto& c : dp.cpu.per_core) {
        w.begin_object();
        w.kv_int("id", c.id);
        w.kv_double("busy_pct", c.busy_pct, 1);
        w.kv_double("softirq_pct", c.softirq_pct, 1);
        w.end_object();
    }
    w.end_array();
    w.end_object();

    w.key("softnet");
    w.begin_object();
    w.kv_uint("processed_total", dp.softnet.processed_total);
    w.kv_uint("dropped_total", dp.softnet.dropped_total);
    w.kv_uint("time_squeeze_total", dp.softnet.time_squeeze_total);
    w.kv_uint("processed_delta", dp.softnet.processed_delta);
    w.kv_uint("dropped_delta", dp.softnet.dropped_delta);
    w.kv_uint("time_squeeze_delta", dp.softnet.time_squeeze_delta);
    w.kv_double("dropped_rate", dp.softnet.dropped_rate, 2);
    w.kv_double("time_squeeze_rate", dp.softnet.time_squeeze_rate, 2);
    w.end_object();

    w.key("top_net_procs");
    w.begin_array();
    for (const auto& p : dp.top_net_procs) {
        w.begin_object();
        w.kv_int("pid", p.pid);
        w.kv_string("name", p.name);
        w.kv_double("cpu_pct", p.cpu_pct, 1);
        w.kv_double("cpu_total_pct", p.cpu_total_pct, 1);
        w.end_object();
    }
    w.end_array();

    w.key("fastpath");
    w.begin_object();
    w.kv_bool("available", dp.fastpath.available);
    w.kv_bool("truba_active", dp.fastpath.truba_active);
    w.kv_string("intercept_mode", dp.fastpath.intercept_mode);
    w.kv_string("intercept_scope", dp.fastpath.intercept_scope);
    w.kv_string("effective_scope", dp.fastpath.effective_scope);
    w.kv_string("dns_mode", dp.fastpath.dns_mode);
    w.kv_uint("tproxy_bytes_delta", dp.fastpath.tproxy_bytes_delta);
    w.kv_uint("fastpath_bytes_delta", dp.fastpath.fastpath_bytes_delta);
    w.kv_uint("wan_bytes_delta", dp.fastpath.wan_bytes_delta);
    w.kv_uint("tproxy_pkts_delta", dp.fastpath.tproxy_pkts_delta);
    w.kv_uint("fastpath_pkts_delta", dp.fastpath.fastpath_pkts_delta);
    w.kv_uint("proxy_new_delta", dp.fastpath.proxy_new_delta);
    w.kv_uint("fastpath_new_delta", dp.fastpath.fastpath_new_delta);
    w.kv_double("fastpath_pct", dp.fastpath.fastpath_pct, 1);
    w.kv_double("tproxy_pct", dp.fastpath.tproxy_pct, 1);
    w.kv_double("tproxy_vs_wan_pct", dp.fastpath.tproxy_vs_wan_pct, 1);
    w.key("hits");
    w.begin_object();
    w.kv_uint("fakeip", dp.fastpath.hits.fakeip);
    w.kv_uint("cidr", dp.fastpath.hits.cidr);
    w.kv_uint("dyn", dp.fastpath.hits.dyn);
    w.kv_uint("client", dp.fastpath.hits.client);
    w.kv_uint("port", dp.fastpath.hits.port);
    w.kv_uint("sched_block", dp.fastpath.hits.sched_block);
    w.end_object();
    w.end_object();

    w.key("hints");
    w.begin_array();
    for (const auto& h : dp.hints) {
        w.begin_object();
        w.kv_string("id", h.id);
        w.kv_string("severity", h.severity);
        w.kv_string("title", h.title);
        w.kv_string("detail", h.detail);
        w.end_object();
    }
    w.end_array();

    w.end_object();
}

}  // namespace sm
