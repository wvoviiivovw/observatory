#pragma once

#include "common.hpp"
#include "conntrack.hpp"
#include "proc_net.hpp"

#include <atomic>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace sm {

struct AlertConfig {
    bool enabled{true};
    bool syslog_enabled{true};
    std::string webhook_url;
    bool wan_down{true};
    bool new_client{true};
    int doh_threshold{5};
    int rtt_threshold_ms{150};
    int ct_pct_threshold{80};
    int cooldown_sec{300};
};

struct AlertItem {
    uint64_t id{0};
    int64_t ts_ms{0};
    std::string rule;
    std::string severity;
    std::string title;
    std::string detail;
    std::string entity_key;
    bool acked{false};
};

/// Real-time anomaly & alert evaluator with hysteresis, per-entity cooldowns,
/// in-memory ring buffer, Linux syslog, and async HTTP/HTTPS webhook delivery.
class AlertEngine {
public:
    static constexpr size_t kMaxAlertHistory = 100;
    static constexpr size_t kMaxWebhookQueue = 32;
    static constexpr size_t kMaxKnownMacs = 2048;

    static bool is_valid_webhook_url(std::string_view url) noexcept;

    AlertEngine() = default;
    ~AlertEngine();

    AlertEngine(const AlertEngine&) = delete;
    AlertEngine& operator=(const AlertEngine&) = delete;

    void configure(const AlertConfig& cfg);
    AlertConfig config() const;

    void start();
    void stop();

    std::vector<AlertItem> evaluate(int64_t now_ms,
                                    const FastSnapshot& fast,
                                    const ConntrackSnapshot& ct,
                                    double wan_rtt_ms,
                                    int64_t wan_rtt_sample_ms = -1);

    std::optional<AlertItem> emit_external(int64_t now_ms,
                                           std::string rule,
                                           std::string severity,
                                           std::string title,
                                           std::string detail,
                                           std::string entity_key,
                                           bool bypass_cooldown = false);

    bool ack(uint64_t id);
    void clear();

    std::string build_alerts_json() const;
    size_t active_unacked_count() const;

private:
    struct WebhookTask {
        std::string url;
        std::string json_payload;
    };

    void webhook_worker(std::stop_token st);
    static void deliver_webhook(const std::string& url, const std::string& json_payload);

    mutable std::mutex mu_;
    AlertConfig cfg_;
    uint64_t next_id_{1};
    std::deque<AlertItem> alerts_;

    std::unordered_map<std::string, int64_t> last_fired_ms_;
    std::unordered_set<std::string> active_conditions_;
    std::unordered_map<std::string, bool> iface_was_up_;
    std::unordered_map<std::string, int> iface_down_streak_;
    int64_t last_rtt_sample_ms_{-1};
    int rtt_high_streak_{0};
    bool mac_baseline_done_{false};
    std::unordered_set<std::string> known_macs_;

    std::atomic<bool> running_{false};
    std::mutex wh_mu_;
    std::condition_variable_any wh_cv_;
    std::deque<WebhookTask> wh_queue_;
    std::jthread wh_thread_;
};

}  // namespace sm
