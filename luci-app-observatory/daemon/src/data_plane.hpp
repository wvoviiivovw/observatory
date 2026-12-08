#pragma once

#include "common.hpp"

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace sm {

struct CpuTickSnapshot {
    int id{-1};  // -1 for aggregate "cpu", >= 0 for "cpuN"
    uint64_t user{0};
    uint64_t nice{0};
    uint64_t system{0};
    uint64_t idle{0};
    uint64_t iowait{0};
    uint64_t irq{0};
    uint64_t softirq{0};
    uint64_t steal{0};
    uint64_t guest{0};
    uint64_t guest_nice{0};
    uint64_t total{0};
    bool valid{false};
};

struct CpuCoreStats {
    int id{0};
    double busy_pct{0.0};
    double softirq_pct{0.0};
};

struct CpuBreakdown {
    int cores{0};
    double busy_pct{0.0};
    double usr_pct{0.0};
    double sys_pct{0.0};
    double softirq_pct{0.0};
    double irq_pct{0.0};
    double iowait_pct{0.0};
    double max_core_busy_pct{0.0};
    int max_core_idx{0};
    std::vector<CpuCoreStats> per_core;
};

struct SoftnetCpuRaw {
    uint32_t processed{0};
    uint32_t dropped{0};
    uint32_t time_squeeze{0};
};

struct SoftnetStats {
    uint64_t processed_total{0};
    uint64_t dropped_total{0};
    uint64_t time_squeeze_total{0};
    uint64_t processed_delta{0};
    uint64_t dropped_delta{0};
    uint64_t time_squeeze_delta{0};
    double dropped_rate{0.0};
    double time_squeeze_rate{0.0};
};

struct ProcPidSample {
    int32_t pid{0};
    std::string comm;
    uint64_t utime{0};
    uint64_t stime{0};
    uint64_t starttime{0};
};

struct NetProcCpu {
    int32_t pid{0};
    std::string name;
    double cpu_pct{0.0};
    double cpu_total_pct{0.0};
};

struct NftCounterValue {
    uint64_t packets{0};
    uint64_t bytes{0};
    bool present{false};
};

struct TrubaNftCounters {
    bool valid{false};
    NftCounterValue proxy_new;
    NftCounterValue proxy_pkts;
    NftCounterValue fastpath_new;
    NftCounterValue fastpath_pkts;
    NftCounterValue fastpath_bypass;
    NftCounterValue proxy_output;
    NftCounterValue hit_fakeip;
    NftCounterValue hit_cidr;
    NftCounterValue hit_dyn;
    NftCounterValue hit_client;
    NftCounterValue hit_port;
    NftCounterValue sched_block;
};

struct TrubaUciMeta {
    std::string mode;
    bool enabled{false};
    bool truba_active{false};
    std::string intercept_mode;
    std::string intercept_scope;
    std::string dns_mode;
};

struct TrubaNetJsonMeta {
    bool present{false};
    std::string effective_scope;
    std::string dns_mode;
    std::string mode;
    bool has_fakeip{false};
    bool fakeip{false};
};

struct FastPathHits {
    uint64_t fakeip{0};
    uint64_t cidr{0};
    uint64_t dyn{0};
    uint64_t client{0};
    uint64_t port{0};
    uint64_t sched_block{0};
};

struct FastPathStats {
    bool available{false};
    bool truba_active{false};
    std::string intercept_mode;
    std::string intercept_scope;
    std::string effective_scope;
    std::string dns_mode;
    uint64_t tproxy_bytes_delta{0};
    uint64_t fastpath_bytes_delta{0};
    uint64_t wan_bytes_delta{0};
    uint64_t tproxy_pkts_delta{0};
    uint64_t fastpath_pkts_delta{0};
    uint64_t proxy_new_delta{0};
    uint64_t fastpath_new_delta{0};
    double fastpath_pct{0.0};
    double tproxy_pct{0.0};
    double tproxy_vs_wan_pct{0.0};
    FastPathHits hits;
};

struct DataPlaneHint {
    std::string id;
    std::string severity;  // "warn" | "err" | "info"
    std::string title;
    std::string detail;
};

struct DataPlaneHealth {
    CpuBreakdown cpu;
    SoftnetStats softnet;
    std::vector<NetProcCpu> top_net_procs;
    FastPathStats fastpath;
    std::vector<DataPlaneHint> hints;
};

class SoftnetTracker {
public:
    SoftnetStats update(const std::vector<SoftnetCpuRaw>& cur, double dt_sec);
    const SoftnetStats& cached() const noexcept { return last_; }
    void reset() noexcept;

private:
    bool initialized_{false};
    std::vector<SoftnetCpuRaw> prev_;
    uint64_t processed_total_{0};
    uint64_t dropped_total_{0};
    uint64_t time_squeeze_total_{0};
    SoftnetStats last_;
};

class NetProcTracker {
public:
    std::vector<NetProcCpu> update(const std::vector<ProcPidSample>& samples,
                                   int64_t now_mono_ms,
                                   int cores,
                                   long clk_tck = 0);
    const std::vector<NetProcCpu>& cached() const noexcept { return last_; }
    void reset() noexcept;

private:
    struct Key {
        int32_t pid{0};
        uint64_t starttime{0};
        bool operator==(const Key& o) const noexcept {
            return pid == o.pid && starttime == o.starttime;
        }
    };
    struct KeyHash {
        size_t operator()(const Key& k) const noexcept;
    };

    int64_t prev_mono_ms_{0};
    std::unordered_map<Key, uint64_t, KeyHash> prev_ticks_;
    std::vector<NetProcCpu> last_;
};

class FastPathTracker {
public:
    FastPathStats update(const std::optional<TrubaNftCounters>& cur_nft,
                         const TrubaUciMeta& uci_meta,
                         const TrubaNetJsonMeta& net_meta,
                         uint64_t cur_wan_bytes);
    const FastPathStats& cached() const noexcept { return last_; }
    void reset() noexcept;

private:
    bool has_prev_nft_{false};
    TrubaNftCounters prev_nft_;
    bool has_prev_wan_{false};
    uint64_t prev_wan_bytes_{0};
    FastPathStats last_;
};

// Pure parsing & computation helpers (exposed for unit tests)
bool parse_proc_stat_detailed(std::string_view content,
                              CpuTickSnapshot& total_out,
                              std::vector<CpuTickSnapshot>& cores_out);

CpuBreakdown compute_cpu_breakdown(const CpuTickSnapshot& prev_total,
                                   const std::vector<CpuTickSnapshot>& prev_cores,
                                   const CpuTickSnapshot& cur_total,
                                   const std::vector<CpuTickSnapshot>& cur_cores);

std::vector<SoftnetCpuRaw> parse_proc_softnet_stat(std::string_view content);

bool is_network_process_comm(std::string_view comm);
bool parse_proc_pid_stat(std::string_view content, ProcPidSample& out);
std::vector<ProcPidSample> scan_proc_net_samples();

bool parse_truba_nft_counters_json(std::string_view json_text, TrubaNftCounters& out);
TrubaUciMeta parse_uci_truba_dataplane_meta(std::string_view uci_text);
TrubaNetJsonMeta parse_truba_net_json(std::string_view json_text);

std::vector<DataPlaneHint> compute_data_plane_hints(const DataPlaneHealth& dp);
void write_data_plane_json(JsonWriter& w, const DataPlaneHealth& dp);

}  // namespace sm
