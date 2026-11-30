#pragma once

#include "common.hpp"
#include "conntrack.hpp"

#include <cstdint>
#include <mutex>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace sm {

/// Compact binary ring buffer for 5m (24h), 1h (7d), and 1d (90d) traffic history.
/// Persisted atomically (<path>.tmp + fsync + rename) every 900s or on forced flush.
class HistoryStore {
public:
    static constexpr size_t kMaxBuckets5m = 288;  // 24h at 5m
    static constexpr size_t kMaxBuckets1h = 168;  // 7d at 1h
    static constexpr size_t kMaxBuckets1d = 90;   // 90d at 1d
    static constexpr size_t kMaxBucketClients = 20;
    static constexpr size_t kMaxBucketUplinks = 12;
    static constexpr size_t kMaxBucketDomains = 25;
    static constexpr int64_t kFlushIntervalSec = 900;

    explicit HistoryStore(std::string path = "/tmp/observatory_history.bin");

    void set_path(std::string path);
    std::string path() const;

    bool load();
    void record_sample(int64_t now_sec,
                       uint64_t wan_rx_delta,
                       uint64_t wan_tx_delta,
                       const std::vector<ClientEntry>& clients,
                       const std::vector<ConntrackFlow>& flows);
    bool flush_if_due(int64_t now_sec, bool force = false);
    void clear();

    std::string build_history_json(std::string_view range, int64_t now_sec_override = 0) const;

private:
    struct BucketClient {
        std::string name;
        uint64_t rx{0};
        uint64_t tx{0};
    };
    struct BucketUplink {
        std::string kind{"wan"};
        uint64_t rx{0};
        uint64_t tx{0};
    };
    struct BucketTraffic {
        uint64_t rx{0};
        uint64_t tx{0};
    };
    struct HistoryBucket {
        int64_t ts{0};
        uint64_t rx_bytes{0};
        uint64_t tx_bytes{0};
        std::unordered_map<std::string, BucketClient> clients;
        std::unordered_map<std::string, BucketUplink> uplinks;
        std::unordered_map<std::string, BucketTraffic> domains;
    };
    struct PrevBytePair {
        uint64_t up{0};
        uint64_t down{0};
        int64_t last_seen_sec{0};
    };

    bool upsert_bucket_locked(
        std::vector<HistoryBucket>& series,
        int64_t width_sec,
        size_t max_buckets,
        int64_t now_sec,
        uint64_t rx_d,
        uint64_t tx_d,
        const std::unordered_map<std::string, BucketClient>& h_clients,
        const std::unordered_map<std::string, BucketUplink>& h_uplinks,
        const std::unordered_map<std::string, BucketTraffic>& h_domains);

    bool flush_unlocked(int64_t now_sec, bool force);

    mutable std::mutex mu_;
    std::string path_;
    std::vector<HistoryBucket> series_5m_;
    std::vector<HistoryBucket> series_1h_;
    std::vector<HistoryBucket> series_1d_;
    std::unordered_map<std::string, PrevBytePair> prev_flow_bytes_;
    std::unordered_map<std::string, PrevBytePair> prev_client_bytes_;
    bool dirty_{false};
    int64_t last_flush_sec_{0};
    int64_t last_sample_sec_{0};
    int64_t last_sample_mono_ms_{0};
};

}  // namespace sm
