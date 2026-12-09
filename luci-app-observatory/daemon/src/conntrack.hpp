#pragma once

#include "common.hpp"
#include "dns_log.hpp"
#include "proc_net.hpp"

#include <cstdint>
#include <mutex>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace sm {

class CtNetlinkMonitor;
class EbpfReader;
struct ClosedFlowEvent;
struct EbpfMacCounter;
struct EbpfSniEntry;

struct ConntrackFlow {
    std::string id;
    std::string l3{"ipv4"};
    std::string proto{"tcp"};
    std::string state;
    uint32_t timeout_sec{0};
    std::string orig_src;
    std::string orig_dst;
    uint16_t orig_sport{0};
    uint16_t orig_dport{0};
    std::string reply_src;
    std::string reply_dst;
    uint16_t reply_sport{0};
    uint16_t reply_dport{0};
    uint64_t up_bytes{0};
    uint64_t down_bytes{0};
    uint64_t up_packets{0};
    uint64_t down_packets{0};
    double up_bps{0.0};
    double down_bps{0.0};
    uint64_t mark{0};
    bool assured{false};
    bool unreplied{false};
    bool offloaded{false};
    bool is_management{false};
    bool is_local_service{false};
    bool is_underlay{false};
    bool is_ext_dns53{false};
    bool is_dot_doh{false};
    bool is_router_dns{false};
    bool is_clash_proxied{false};
    std::string client_ip;
    std::string client_name;
    std::string remote_ip;
    uint16_t remote_port{0};
    std::string domain;
    std::string service_name;
    std::string clash_id;
    std::string clash_chain;
    std::string proxy_chain;
    std::string clash_rule;
    std::string clash_process;
    std::string egress_dev;
    std::string underlay_for;
    std::string attr_source{"conntrack"};   // clash_api | dns_log | conntrack | fallback
    std::string attr_quality{"conntrack"};  // clash_api | conntrack | estimate
};

struct ClientEntry {
    std::string ip;
    std::string mac;
    std::string name;
    std::string dev;
    std::string entity_type{"lan"};  // "lan" | "vpn_peer" | "router"
    bool online{false};
    bool is_router{false};
    uint32_t active_flows{0};
    uint64_t up_bytes{0};
    uint64_t down_bytes{0};
    double up_bps{0.0};
    double down_bps{0.0};
    std::string attr_quality{"conntrack"};
    std::vector<std::string> top_domains;
};

struct ConntrackSummary {
    int64_t ts_ms{0};
    uint64_t total_flows{0};
    uint64_t tcp_flows{0};
    uint64_t udp_flows{0};
    uint64_t other_flows{0};
    uint64_t offloaded_flows{0};
    uint64_t mgmt_flows{0};
    uint64_t ext_dns53_flows{0};
    uint64_t dot_doh_flows{0};
    bool acct_enabled{true};
    bool ctnetlink_active{false};
    uint64_t ctnetlink_events{0};
    bool ebpf_active{false};
    bool clash_monitor_enabled{true};
    bool clash_connected{false};
    std::string clash_api_host;
    uint16_t clash_api_port{0};
    double clash_up_bps{0.0};
    double clash_down_bps{0.0};
    uint64_t clash_conns_count{0};
    // Separated KPI metrics
    double wan_transit_rx_bps{0.0};
    double wan_transit_tx_bps{0.0};
    uint64_t wan_transit_rx_bytes{0};
    uint64_t wan_transit_tx_bytes{0};
    double service_tunnel_rx_bps{0.0};
    double service_tunnel_tx_bps{0.0};
    uint64_t service_tunnel_rx_bytes{0};
    uint64_t service_tunnel_tx_bytes{0};
};

struct ConntrackSnapshot {
    ConntrackSummary summary;
    std::vector<ClientEntry> clients;
    std::vector<ConntrackFlow> flows;  // sorted by rate/bytes, capped for wire efficiency
};

class ConntrackCollector {
public:
    struct FlowPrev {
        uint64_t up_bytes{0};
        uint64_t down_bytes{0};
        int64_t last_seen_ms{0};
    };
    struct ClashConn {
        std::string id;
        std::string src_ip;
        std::string dst_ip;
        uint16_t src_port{0};
        uint16_t dst_port{0};
        std::string host;
        std::string network;
        std::string chain;
        std::string rule;
        std::string process;
        uint64_t upload{0};
        uint64_t download{0};
    };
    struct HostIdentity {
        std::string ip;
        std::string mac;
        std::string name;
        std::string arp_dev;
        bool online{false};
        bool from_dhcp{false};
    };
    struct TunnelEndpoint {
        std::string dev;
        std::string host;
        uint16_t port{0};
    };

    ConntrackCollector();

    void configure_clash(std::string url_or_hostport, std::string secret, bool monitoring_enabled = true);
    void set_discovered_hint(const std::string& url, const std::string& secret = "");
    void set_ctnetlink(CtNetlinkMonitor* mon);
    void set_ebpf_reader(EbpfReader* ebpf);

    ConntrackSnapshot collect(const FastSnapshot& fast,
                              const DnsLogCollector& dns,
                              size_t max_flows = 250);

    static void merge_netlink_and_ebpf(
        ConntrackSnapshot& snap,
        const FastSnapshot& fast,
        const DnsLogCollector& dns,
        const std::unordered_map<std::string, HostIdentity>& identities,
        const std::vector<TunnelEndpoint>& tunnel_endpoints,
        const std::vector<ClosedFlowEvent>& closed_events,
        const std::vector<EbpfMacCounter>& ebpf_macs,
        const std::vector<EbpfSniEntry>& ebpf_snis,
        double dt_sec,
        const std::unordered_map<std::string, FlowPrev>* prev_flows_snapshot = nullptr,
        std::unordered_map<std::string, FlowPrev>* prev_ebpf_macs_io = nullptr,
        size_t max_flows = 250);

    // Pure parsing & classification helpers exposed for unit tests
    static bool parse_nf_conntrack_line(std::string_view line, ConntrackFlow& out);
    static bool extract_clash_config_from_json(std::string_view json,
                                               std::string& host_out,
                                               uint16_t& port_out,
                                               std::string& secret_out);
    static std::vector<TunnelEndpoint> parse_uci_tunnel_endpoints(std::string_view content);
    static void classify_and_enrich_flow(
        ConntrackFlow& f,
        const FastSnapshot& fast,
        const std::unordered_map<std::string, HostIdentity>& identities,
        const std::vector<TunnelEndpoint>& tunnel_endpoints,
        const ClashConn* matched_cc,
        const DnsLogCollector* dns,
        ConntrackSummary* summary_opt = nullptr,
        std::string* client_entity_type_out = nullptr,
        std::string* client_dev_out = nullptr,
        bool* client_is_router_out = nullptr,
        bool* track_client_out = nullptr);
    static ConntrackSnapshot collect_with_inputs(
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
        std::unordered_map<std::string, FlowPrev>* prev_flows_io = nullptr,
        size_t max_flows = 250);

    static void write_conntrack_json(JsonWriter& w, const ConntrackSnapshot& snap);

private:
    struct FileStatSig {
        bool exists{false};
        int64_t mtime_sec{0};
        int64_t mtime_nsec{0};
        int64_t size{0};
        bool operator==(const FileStatSig&) const noexcept = default;
    };
    static FileStatSig stat_file_sig(const char* path);

    void discover_clash_config_locked();
    void refresh_tunnel_endpoints_locked(int64_t now_ms);
    void fetch_clash_connections_locked(int64_t now_ms,
                                        std::vector<ClashConn>& out,
                                        double& up_bps_out,
                                        double& down_bps_out);
    const std::unordered_map<std::string, HostIdentity>& load_client_identities_locked(int64_t now_ms);

    mutable std::mutex mu_;
    std::string cfg_clash_url_;
    std::string cfg_clash_secret_;
    bool cfg_clash_monitor_enabled_{true};
    std::string hint_clash_host_;
    uint16_t hint_clash_port_{0};
    std::string hint_clash_secret_;
    std::string clash_host_;
    uint16_t clash_port_{0};
    std::string clash_secret_;
    int64_t last_clash_discover_ms_{0};
    int64_t clash_fail_until_ms_{0};
    int64_t last_clash_ok_ms_{0};
    int64_t last_tunnel_refresh_ms_{0};
    std::vector<TunnelEndpoint> known_tunnel_endpoints_;
    int64_t prev_ct_ts_ms_{0};
    int64_t prev_clash_ts_ms_{0};
    uint64_t prev_clash_up_total_{0};
    uint64_t prev_clash_down_total_{0};
    std::unordered_map<std::string, FlowPrev> prev_flows_;
    std::unordered_map<std::string, FlowPrev> prev_ebpf_macs_;
    CtNetlinkMonitor* ctnetlink_{nullptr};
    EbpfReader* ebpf_{nullptr};

    FileStatSig dhcp_leases_sig_;
    FileStatSig dhcp_config_sig_;
    std::unordered_map<std::string, HostIdentity> cached_dhcp_by_ip_;
    std::unordered_map<std::string, std::string> cached_name_by_mac_;
    bool dhcp_cache_initialized_{false};
    int64_t last_arp_refresh_ms_{0};
    std::unordered_map<std::string, HostIdentity> cached_identities_;
};

}  // namespace sm
