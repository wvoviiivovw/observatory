#pragma once

#include "common.hpp"
#include "data_plane.hpp"

#include <cstdint>
#include <deque>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace sm {

struct RouterSysStats {
    std::string hostname{"OpenWrt"};
    std::string model;
    std::string openwrt_version;
    uint64_t uptime{0};
    std::string load{"0.00 0.00 0.00"};
    double cpu_pct{0.0};
    double mem_used_pct{0.0};
    uint64_t mem_total_kb{0};
    uint64_t mem_avail_kb{0};
    uint64_t conntrack_count{0};
    uint64_t conntrack_max{0};
    int nf_conntrack_acct{-1};
    bool flow_offloading{false};
    bool flow_offloading_hw{false};
};

struct IfaceFastStats {
    std::string name;
    std::string state{"unknown"};
    std::string kind{"virtual"};
    std::string role{"virtual"};
    std::string master;
    std::string mac;
    bool is_dsa_conduit{false};
    bool is_default_gw{false};
    double rx_bps{0.0};
    double tx_bps{0.0};
    double rx_pps{0.0};
    double tx_pps{0.0};
    double err_rate{0.0};
    double drop_rate{0.0};
    uint64_t rx_bytes{0};
    uint64_t tx_bytes{0};
    uint64_t rx_packets{0};
    uint64_t tx_packets{0};
    uint64_t rx_errors{0};
    uint64_t tx_errors{0};
    uint64_t rx_drops{0};
    uint64_t tx_drops{0};
    uint64_t err_delta{0};
    uint64_t drop_delta{0};
};

struct FastRingSample {
    int64_t ts_ms{0};
    double cpu_pct{0.0};
    double mem_used_pct{0.0};
    uint64_t conntrack_count{0};
    double wan_rx_bps{0.0};
    double wan_tx_bps{0.0};
    std::vector<std::pair<std::string, std::pair<double, double>>> ifaces;
};

struct Ipv4Subnet {
    uint32_t net_be{0};
    uint32_t mask_be{0};
    std::string ifname;
};

struct FastSnapshot {
    int64_t ts_ms{0};
    double dt_sec{0.0};
    RouterSysStats router;
    std::vector<IfaceFastStats> interfaces;
    std::string wan_iface;
    double wan_rx_bps{0.0};
    double wan_tx_bps{0.0};
    double service_rx_bps{0.0};
    double service_tx_bps{0.0};
    std::unordered_set<std::string> local_ips;
    std::unordered_set<std::string> wan_ifaces;
    std::unordered_set<std::string> vpn_ifaces;
    std::vector<Ipv4Subnet> lan_subnets;
    std::vector<Ipv4Subnet> vpn_subnets;
    std::vector<Ipv4Subnet> wan_subnets;
    DataPlaneHealth data_plane;
};

class ProcNetCollector {
public:
    explicit ProcNetCollector(size_t ring_capacity = 180);

    FastSnapshot collect_fast(bool force_static_refresh = false, bool idle_mode = false);
    std::vector<FastRingSample> get_ring() const;
    void set_fastpath_stats(FastPathStats fp);

    // Pure parsing helpers (exposed for unit tests)
    static bool parse_proc_stat_cpu(std::string_view content, uint64_t& total_out, uint64_t& idle_out);
    static void parse_proc_meminfo(std::string_view content, uint64_t& total_kb, uint64_t& avail_kb, double& used_pct);
    static std::unordered_set<std::string> parse_proc_net_route_gws(std::string_view content);
    static std::vector<Ipv4Subnet> parse_proc_net_route_subnets(std::string_view content);
    static std::optional<std::string> match_subnet_iface(std::string_view ip, const std::vector<Ipv4Subnet>& subnets);
    static std::unordered_set<std::string> parse_proc_fib_trie_local(std::string_view content);
    static std::unordered_set<std::string> parse_proc_if_inet6(std::string_view content);

    static void write_fast_json(JsonWriter& w, const FastSnapshot& snap,
                                bool include_ring = false,
                                const std::vector<FastRingSample>* ring = nullptr);

private:
    struct PrevIface {
        uint64_t rx_bytes{0};
        uint64_t tx_bytes{0};
        uint64_t rx_packets{0};
        uint64_t tx_packets{0};
        uint64_t total_errs{0};
        uint64_t total_drops{0};
    };
    struct StaticIfaceMeta {
        std::string master;
        std::string mac;
        bool is_bridge{false};
        bool is_wifi{false};
        bool is_dsa_conduit{false};
        std::string uci_zone;
        std::string uci_proto;
    };
    struct CachedIfaceRates {
        double rx_bps{0.0};
        double tx_bps{0.0};
        double rx_pps{0.0};
        double tx_pps{0.0};
        double err_rate{0.0};
        double drop_rate{0.0};
    };
    struct CollectorRateCache {
        double cpu_pct{0.0};
        bool has_cpu_pct{false};
        CpuBreakdown cpu_breakdown;
        bool has_cpu_breakdown{false};
        std::unordered_map<std::string, CachedIfaceRates> ifaces;
    };

    void refresh_static_meta_locked();

    mutable std::mutex mu_;
    size_t ring_capacity_{180};
    int64_t prev_ts_ms_{0};
    int64_t last_static_refresh_ms_{0};
    CpuTickSnapshot prev_cpu_total_;
    std::vector<CpuTickSnapshot> prev_cpu_cores_;
    SoftnetTracker softnet_tracker_;
    NetProcTracker net_proc_tracker_;
    int64_t last_net_proc_scan_ms_{0};
    FastPathStats cached_fastpath_;
    std::unordered_map<std::string, PrevIface> prev_ifaces_;
    CollectorRateCache rate_cache_;
    std::deque<FastRingSample> ring_;

    // Cached static/semi-static metadata
    bool immutable_meta_loaded_{false};
    std::string cached_hostname_{"OpenWrt"};
    std::string cached_model_;
    std::string cached_version_;
    bool cached_flow_offloading_{false};
    bool cached_flow_offloading_hw_{false};
    std::unordered_map<std::string, StaticIfaceMeta> static_ifaces_;
    std::unordered_set<std::string> dsa_conduits_;
    std::unordered_set<std::string> cached_local_ips_;
    std::unordered_set<std::string> cached_gw_devs_;
    std::vector<Ipv4Subnet> cached_route_subnets_;
};

}  // namespace sm
