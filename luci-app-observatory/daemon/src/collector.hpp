#pragma once

#include "alerts.hpp"
#include "common.hpp"
#include "conntrack.hpp"
#include "ctnetlink.hpp"
#include "dns_log.hpp"
#include "ebpf_reader.hpp"
#include "history_store.hpp"
#include "http_ws.hpp"
#include "proc_net.hpp"
#include "proxy_api.hpp"
#include "proxy_geo.hpp"
#include "ubus_client.hpp"

#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <memory>
#include <mutex>
#include <string>
#include <string_view>
#include <thread>
#include <unordered_map>

namespace sm {

struct PerfStatsSummary {
    double last_ms{0.0};
    double p50_ms{0.0};
    double p95_ms{0.0};
    double max_ms{0.0};
    size_t count{0};
};

class PerfWindow {
public:
    explicit PerfWindow(size_t cap = 120);
    void record(double ms);
    void reset();
    PerfStatsSummary stats() const;
    void write_json(JsonWriter& w) const;

private:
    mutable std::mutex mu_;
    size_t cap_{120};
    std::deque<double> samples_;
    double last_{0.0};
};

struct DnsProbeResult {
    int64_t ts_ms{0};
    std::string time_str;
    std::string probe_target{"127.0.0.1:53"};
    std::string probe_domain{"one.one.one.one"};
    bool probe_ok{false};
    double probe_rtt_ms{-1.0};
    double local_rtt_ms{-1.0};
    std::string upstream_target;
    bool upstream_is_local{false};
    double upstream_icmp_rtt_ms{-1.0};
};

struct TrubaWatchdogDecision {
    bool trigger_restart{false};
    int consecutive_failures{0};
    int64_t next_backoff_ms{30000};
};

class TrubaWatchdog {
public:
    static constexpr int64_t kBackoffStepsMs[4] = {30000, 60000, 120000, 300000};

    static bool parse_uci_watchdog_active(std::string_view uci_text) noexcept;
    static bool is_pid_alive(pid_t pid) noexcept;
    static pid_t read_pid_file(std::string_view path) noexcept;

    TrubaWatchdogDecision evaluate(int64_t now_steady_ms, bool active, bool pid_alive) noexcept;

    int consecutive_failures() const noexcept { return consecutive_failures_; }
    size_t backoff_index() const noexcept { return backoff_idx_; }
    int64_t last_restart_ms() const noexcept { return last_restart_ms_; }
    void reset() noexcept;

private:
    int consecutive_failures_{0};
    int alive_streak_{0};
    size_t backoff_idx_{0};
    int64_t last_restart_ms_{0};
};

class CollectorEngine {
public:
    explicit CollectorEngine(HttpWsServer& server);
    ~CollectorEngine();

    CollectorEngine(const CollectorEngine&) = delete;
    CollectorEngine& operator=(const CollectorEngine&) = delete;

    void start();
    void stop();

    void register_routes();

    // Runtime settings
    int poll_ms() const { return poll_ms_.load(std::memory_order_acquire); }
    void set_poll_ms(int ms);
    void set_require_auth(bool req) { require_auth_.store(req, std::memory_order_release); }
    void apply_set_config_json(std::string_view param_json);

    HistoryStore& history_store() noexcept { return history_store_; }
    AlertEngine& alert_engine() noexcept { return alerts_; }
    CtNetlinkMonitor& ctnetlink() noexcept { return ctnetlink_; }
    EbpfReader& ebpf_reader() noexcept { return ebpf_; }
    ProxyApiClient& proxy_api() noexcept { return proxy_api_; }

    static std::string map_history_bin_path(std::string_view configured_path);

private:
    void run_fast_loop(std::stop_token st);
    void run_ct_dns_loop(std::stop_token st);
    void run_slow_loop(std::stop_token st);
    void run_proxy_live_loop(std::stop_token st);

    void trigger_slow_refresh();
    void trigger_active_refresh();
    void trigger_proxy_live_refresh();
    void mark_api_activity();
    void load_uci_settings();
    void check_and_broadcast_alerts(int64_t now_ms,
                                    const FastSnapshot& fast,
                                    const ConntrackSnapshot& ct,
                                    double wan_rtt_ms,
                                    int64_t wan_rtt_sample_ms = -1);
    void run_truba_watchdog_tick(int64_t now_s_ms);
    void broadcast_alert_item(const AlertItem& item);
    void compute_wan_byte_deltas(const FastSnapshot& fast, uint64_t& rx_delta_out, uint64_t& tx_delta_out);
    void poll_truba_fastpath_stats(const FastSnapshot& fast);

    // Auth helpers
    std::string extract_session_id(const HttpRequest& req) const;
    void cache_session_locked(const std::string& cache_key, int64_t ttl_ms);
    bool verify_session_id(const std::string& sid, std::string_view write_func = {});
    bool is_authorized(const HttpRequest& req, bool allow_ws_ticket = false, std::string_view write_func = {});
    std::string issue_ws_ticket(bool can_write);
    bool consume_ws_ticket(std::string_view ticket, bool* can_write_out = nullptr);

    // Handlers
    HttpResponse handle_health(const HttpRequest& req);
    HttpResponse handle_login(const HttpRequest& req);
    HttpResponse handle_ws_ticket(const HttpRequest& req);
    HttpResponse handle_snapshot(const HttpRequest& req);
    HttpResponse handle_luci_fast(const HttpRequest& req);
    HttpResponse handle_luci_snapshot(const HttpRequest& req);
    HttpResponse handle_luci_cached_json(const HttpRequest& req, const std::string& which);
    HttpResponse handle_history(const HttpRequest& req);
    HttpResponse handle_history_clear(const HttpRequest& req);
    HttpResponse handle_alerts(const HttpRequest& req);
    HttpResponse handle_alerts_ack(const HttpRequest& req);
    HttpResponse handle_alerts_clear(const HttpRequest& req);
    HttpResponse handle_perf(const HttpRequest& req);
    HttpResponse handle_perf_reset(const HttpRequest& req);
    HttpResponse handle_rpc(const HttpRequest& req);
    HttpResponse handle_proxy_rules(const HttpRequest& req);
    HttpResponse handle_proxy_test_domain(const HttpRequest& req);
    HttpResponse handle_proxy_providers(const HttpRequest& req);
    HttpResponse handle_proxy_provider_update(const HttpRequest& req);
    HttpResponse handle_proxy_maintenance(const HttpRequest& req);
    HttpResponse handle_proxy_close_batch(const HttpRequest& req);
    HttpResponse handle_proxy_logs(const HttpRequest& req);
    HttpResponse handle_proxy_live(const HttpRequest& req);
    HttpResponse handle_proxy_mode(const HttpRequest& req);
    HttpResponse handle_proxy_select(const HttpRequest& req);
    HttpResponse handle_proxy_delay(const HttpRequest& req);
    HttpResponse handle_proxy_close(const HttpRequest& req);
    HttpResponse handle_proxy_geo_upload(const HttpRequest& req);
    HttpResponse handle_proxy_geo_inspect(const HttpRequest& req);
    HttpResponse handle_proxy_geo_preview(const HttpRequest& req);
    HttpResponse handle_proxy_geo_search(const HttpRequest& req);

    // Native DNS + ICMP helpers (for 3-metric DNS RTT separation)
    DnsProbeResult run_dns_and_icmp_probe(const std::string& active_upstream);

    std::string build_perf_json() const;
    void write_dns_probe_json_locked(JsonWriter& w) const;
    std::string build_slow_json_locked(size_t unacked_alerts) const;
    std::string build_hello_json();

    HttpWsServer& server_;
    UbusClient ubus_;
    ProcNetCollector proc_;
    DnsLogCollector dns_;
    CtNetlinkMonitor ctnetlink_;
    EbpfReader ebpf_;
    ConntrackCollector ct_;
    ProxyApiClient proxy_api_;
    HistoryStore history_store_;
    AlertEngine alerts_;

    std::atomic<bool> running_{false};
    std::atomic<int> poll_ms_{1000};
    std::atomic<bool> require_auth_{true};
    std::atomic<int64_t> last_api_activity_ms_{0};
    std::atomic<int64_t> last_proxy_live_http_ms_{0};
    std::atomic<double> latest_wan_rtt_ms_{-1.0};
    std::atomic<int64_t> latest_wan_rtt_sample_ms_{0};
    int64_t started_ms_{0};

    // WAN byte delta tracking for HistoryStore
    std::mutex hist_delta_mu_;
    uint64_t prev_hist_wan_rx_{0};
    uint64_t prev_hist_wan_tx_{0};
    bool has_prev_hist_wan_{false};

    // Latest snapshots & serialized payloads
    mutable std::mutex state_mu_;
    std::shared_ptr<const FastSnapshot> latest_fast_;
    std::shared_ptr<const FastSnapshot> latest_fast_metrics_;
    std::string latest_fast_json_{"{}"};
    std::string latest_ct_json_{"{}"};
    std::string latest_dns_json_{"{}"};
    std::string active_upstream_;

    // Slow / ubus cached raw JSON sections
    std::string slow_ubus_snapshot_json_{"null"};
    std::string slow_proxy_json_{"null"};
    std::string slow_incidents_json_{"null"};
    DnsProbeResult latest_probe_;
    std::deque<DnsProbeResult> probe_history_;
    std::string latest_slow_json_{"{}"};

    // Perf histograms
    PerfWindow perf_fast_{120};
    PerfWindow perf_ct_{120};
    PerfWindow perf_dns_{120};
    PerfWindow perf_slow_{60};

    // Session cache (sid:r or sid:func -> expiry_steady_ms)
    std::mutex auth_mu_;
    std::unordered_map<std::string, int64_t> session_cache_;

    // Single-use WS ticket cache (token -> {expiry_steady_ms, can_write})
    struct WsTicketEntry {
        int64_t expiry_ms{0};
        bool can_write{false};
    };
    std::mutex ticket_mu_;
    std::unordered_map<std::string, WsTicketEntry> ws_tickets_;

    // Login brute-force sliding-window rate limiter (client_ip -> failure steady_ms deque)
    std::mutex login_rl_mu_;
    std::unordered_map<std::string, std::deque<int64_t>> login_failures_by_ip_;

    // Wakeups for fast / ct_dns / slow loops
    std::mutex fast_wake_mu_;
    std::condition_variable_any fast_wake_cv_;
    bool fast_refresh_requested_{false};

    std::mutex ct_dns_wake_mu_;
    std::condition_variable_any ct_dns_wake_cv_;
    bool ct_dns_refresh_requested_{false};

    std::mutex slow_wake_mu_;
    std::condition_variable_any slow_wake_cv_;
    bool slow_refresh_requested_{false};

    std::mutex proxy_wake_mu_;
    std::condition_variable_any proxy_wake_cv_;
    bool proxy_refresh_requested_{false};

    std::jthread fast_thread_;
    std::jthread ct_dns_thread_;
    std::jthread slow_thread_;
    std::jthread proxy_live_thread_;

    // truba-proxy watchdog state (accessed from slow_thread_ and joined on stop())
    TrubaWatchdog truba_watchdog_;
    int64_t last_watchdog_check_ms_{0};
    std::atomic<bool> watchdog_restart_inflight_{false};
    std::jthread watchdog_restart_thread_;

    // truba-proxy Fast Path nft counter tracker (accessed exclusively from ct_dns_thread_)
    FastPathTracker fastpath_tracker_;
    int64_t last_fastpath_poll_ms_{0};
};

}  // namespace sm
