#pragma once

#include "common.hpp"

#include <cstdint>
#include <deque>
#include <mutex>
#include <optional>
#include <shared_mutex>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace sm {

struct DnsQueryEntry {
    uint64_t id{0};
    std::string serial;
    int64_t ts_sec{0};
    int64_t last_fwd_ts_sec{0};
    std::string time_str;
    int64_t query_ms_of_day{-1};
    bool query_has_subsec{false};
    int duration_ms{-1};  // -1 if unavailable
    bool duration_precise{false};
    bool duration_coarse{false};
    std::string client_ip;
    std::string qtype;
    std::string domain;
    std::string status{"PENDING"};  // PENDING, FORWARDED, CACHED, BLOCKED, NXDOMAIN, NODATA, SERVFAIL, REFUSED, TIMEOUT, RESOLVED, LOCAL
    std::vector<std::string> answers;
    std::vector<std::string> cname_chain;
    std::string upstream;
    std::vector<std::string> upstreams;
    bool is_self_client{false};
    bool is_local_noise{false};
    bool was_forwarded{false};
    bool is_synthetic_forward{false};
};

struct IpDnsRecord {
    std::string domain;
    std::string cname;
    std::string client_ip;
    std::string qtype;
    int64_t ts_sec{0};
};

struct DomainStat {
    std::string domain;
    uint64_t count{0};
    uint64_t blocked{0};
    uint64_t cached{0};
    int last_duration_ms{-1};
    int64_t last_ts_sec{0};
};

struct DnsTimelineBucket {
    int64_t ts{0};
    std::string time_str;
    uint64_t cached{0};
    uint64_t resolved{0};
    uint64_t blocked{0};
    uint64_t nodata{0};
    uint64_t error{0};
    uint64_t total{0};
};

struct DnsSnapshot {
    int64_t ts_ms{0};
    bool logging_enabled{false};
    std::string log_source;  // file path or "logread" or "none"
    bool has_subsec_timing{false};
    std::string dnsmasq_log_precision{"none"};  // "ms" | "1s" | "none"
    uint64_t total_queries{0};
    uint64_t queries_per_min{0};
    uint64_t noise_count{0};
    uint64_t unique_clients{0};
    size_t ip_map_size{0};
    uint64_t cached_queries{0};
    uint64_t forwarded_queries{0};
    uint64_t forwarded_count{0};
    uint64_t self_count{0};
    uint64_t blocked_queries{0};
    uint64_t nxdomain_queries{0};
    uint64_t nodata_queries{0};
    uint64_t servfail_queries{0};
    uint64_t refused_queries{0};
    uint64_t timeout_queries{0};
    uint64_t error_queries{0};  // servfail + refused + timeout
    uint64_t error_count{0};    // nxdomain + servfail + refused + timeout
    double cache_hit_pct{0.0};
    double avg_log_rtt_ms{-1.0};
    double median_log_rtt_ms{-1.0};
    double p95_log_rtt_ms{-1.0};
    size_t rtt_sample_count{0};
    std::string active_upstream;
    std::vector<std::string> configured_upstreams;
    std::vector<DnsQueryEntry> queries;
    std::vector<DomainStat> top_domains;
    std::vector<std::pair<std::string, uint64_t>> upstreams;
    std::vector<DnsTimelineBucket> timeline_buckets;
};

class DnsLogCollector {
public:
    DnsLogCollector();

    // Incremental update; safe to call every ~1s
    DnsSnapshot poll_and_snapshot(size_t max_queries = 150, size_t max_top_domains = 25,
                                    int64_t override_now_sec = 0,
                                    const std::unordered_set<std::string>& local_ips = {});

    // Force immediate re-discovery of dnsmasq log-queries/conf-dir config (e.g. after setConfig)
    void invalidate_config_cache();

    // Thread-safe lookup for Conntrack domain enrichment
    std::optional<IpDnsRecord> lookup_ip_dns(std::string_view ip) const;

    // Expose parser for unit tests
    void ingest_lines_for_test(std::string_view chunk, int64_t override_now_sec = 0);

    static void write_dns_json(JsonWriter& w, const DnsSnapshot& snap);

private:
    void discover_log_config_locked();
    void read_incremental_file_locked(const std::string& path);
    void ingest_lines_locked(std::string_view chunk, int64_t override_now_sec);
    void process_line_locked(std::string_view raw_line, int64_t current_ts, int now_sec_of_day);
    std::string resolve_cname_root_locked(std::string_view dom) const;
    void record_ip_dns_locked(std::string_view ip, std::string_view domain,
                              std::string_view cname, std::string_view client_ip,
                              std::string_view qtype, int64_t ts_sec);
    DnsQueryEntry* find_entry_locked(std::string_view serial, std::string_view dom,
                                     std::unordered_map<std::string, uint64_t>& pending_by_dom);

    mutable std::mutex mu_;
    mutable std::shared_mutex ip_map_mu_;

    // Log discovery & tail state
    int64_t last_config_check_ms_{0};
    bool logging_enabled_{false};
    std::string log_path_;
    std::string log_source_{"none"};
    std::vector<std::string> configured_upstreams_;
    uint64_t tail_dev_{0};
    uint64_t tail_ino_{0};
    uint64_t tail_offset_{0};
    std::string partial_line_;
    int64_t last_logread_ms_{0};
    std::string last_logread_line_;

    // Parsed state
    uint64_t seq_counter_{0};
    std::deque<DnsQueryEntry> history_;
    std::unordered_map<std::string, uint64_t> serial_to_hist_idx_;  // stores entry id, resolved via std::lower_bound
    std::unordered_map<std::string, std::string> cname_root_map_;
    std::unordered_map<std::string, IpDnsRecord> ip_dns_map_;
};

}  // namespace sm
