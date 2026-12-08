#pragma once

#include "common.hpp"

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <functional>
#include <mutex>
#include <stop_token>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace sm {

struct ProxyLogEntry {
	std::string ts;
	std::string level;
	std::string payload;
};

struct ProxyLiveSample {
	int64_t ts_ms{0};
	double dl_bps{0.0};
	double ul_bps{0.0};
	uint64_t total_dl_bytes{0};
	uint64_t total_ul_bytes{0};
	uint64_t active_connections{0};
};

/// Thread-safe Clash / Mihomo / Sing-box Control Plane API client.
/// Uses direct non-blocking POSIX sockets (http_local_request for numeric/localhost
/// and non-blocking socket HTTP fallback for local hostnames; zero curl subshells).
class ProxyApiClient {
public:
	enum class TrafficStreamStatus {
		Stopped,
		Unsupported,
		AuthError,
		Unavailable,
		StalledOrEnded
	};

	ProxyApiClient() = default;

	/// Override Clash API URL/host:port and secret. Empty url re-enables auto-discovery.
	/// Monitoring is enabled by default for backwards compatibility; disabling preserves URL/secret.
	void configure(std::string url_or_hostport, std::string secret, bool monitoring_enabled = true);

	/// Provide a verified reachable Clash API URL hint (and optional secret) discovered by ubus getProxyData.
	void set_discovered_hint(std::string_view api_url, std::string_view secret = {});
	uint64_t endpoint_epoch() const noexcept { return endpoint_epoch_.load(std::memory_order_acquire); }
	bool has_endpoint() const;
	bool monitoring_enabled() const;
	std::string configured_url() const;
	std::string configured_secret() const;

	// Control plane endpoints (schema_version: 2)
	std::string get_proxy_data_json(bool* ok_out = nullptr);
	std::string get_rules_json();
	std::string test_domain_json(std::string_view target, std::string_view qtype = "A");
	std::string get_providers_json();
	std::string update_provider_json(std::string_view kind, std::string_view name);
	std::string maintenance_json(std::string_view action);
	std::string close_batch_json(const std::vector<std::string>& ids);
	std::string get_logs_json(std::string_view level, size_t limit = 150);
	std::string collect_live_json(bool* ok_out = nullptr, bool include_ring = false);
	std::string build_live_ring_json();
	TrafficStreamStatus stream_traffic_live(std::stop_token st,
	                                        std::function<void(std::string&&)> on_sample_json,
	                                        std::function<bool()> keep_running = {});

	// Accelerated Clash action wrappers (compatible with tab_proxy.js / observatory.uc)
	std::string set_mode_json(std::string_view mode);
	std::string select_node_json(std::string_view group, std::string_view node);
	std::string test_delay_json(std::string_view name, std::string_view test_url, int timeout_ms);
	std::string close_conn_json(std::string_view id);

	struct ClientIdentity {
		std::string name;
		std::string mac;
	};
	struct ClientLookupPaths {
		std::string dhcp_leases{"/tmp/dhcp.leases"};
		std::string dhcp_config{"/etc/config/dhcp"};
		std::string odhcpd_hosts{"/tmp/hosts/odhcpd"};
		std::string etc_hosts{"/etc/hosts"};
		std::string proc_arp{"/proc/net/arp"};
		std::string kernel_hostname{"/proc/sys/kernel/hostname"};
	};

	// Utilities shared with collector / unit tests
	static std::unordered_map<std::string, ClientIdentity> load_client_lookup(const ClientLookupPaths& paths);
	static std::vector<std::string> parse_json_string_array_field(std::string_view json_body, std::string_view key);
	static bool match_cidr_v4(std::string_view ip, std::string_view cidr) noexcept;
	static bool match_cidr_v6(std::string_view ip, std::string_view cidr) noexcept;
	static std::string url_encode(std::string_view sv);
	static bool is_valid_conn_id(std::string_view id) noexcept;
	static bool is_valid_delay_test_url(std::string_view url) noexcept;

private:
	struct Endpoint {
		std::string host;
		uint16_t port{0};
		std::string secret;
		bool explicit_cfg{false};
	};

	Endpoint resolve_endpoint();
	std::unordered_map<std::string, ClientIdentity> get_client_lookup_cached();
	void invalidate_discovery();
	HttpLocalResponse request_clash(const Endpoint& ep, std::string_view method,
	                                std::string_view path, std::string_view json_body,
	                                int timeout_ms);
	std::vector<ProxyLogEntry> peek_clash_logs(const Endpoint& ep, std::string_view level,
	                                           int window_ms, bool& http_ok_out);
	static bool parse_connections_totals(std::string_view body, uint64_t& dl_tot,
	                                     uint64_t& ul_tot, uint64_t& active_conns);
	static std::string build_live_sample_json(const ProxyLiveSample& sample,
	                                          bool include_ring,
	                                          const std::deque<ProxyLiveSample>* ring);

	mutable std::mutex mu_;
	std::string cfg_url_;
	std::string cfg_secret_;
	bool cfg_monitoring_enabled_{true};
	std::string hint_host_;
	uint16_t hint_port_{0};
	std::string hint_secret_;
	std::string disc_host_;
	uint16_t disc_port_{0};
	std::string disc_secret_;
	int64_t last_discover_ms_{0};
	std::atomic<uint64_t> endpoint_epoch_{1};

	bool has_prev_live_{false};
	uint64_t prev_live_dl_{0};
	uint64_t prev_live_ul_{0};
	int64_t prev_live_ts_ms_{0};
	int64_t last_stream_sample_ms_{0};
	uint64_t live_total_dl_{0};
	uint64_t live_total_ul_{0};
	uint64_t live_active_conns_{0};
	std::deque<ProxyLiveSample> live_ring_;

	struct PrevConnBytes {
		uint64_t dl{0};
		uint64_t ul{0};
	};

	bool has_prev_data_{false};
	uint64_t prev_data_dl_{0};
	uint64_t prev_data_ul_{0};
	int64_t prev_data_ts_ms_{0};
	std::unordered_map<std::string, PrevConnBytes> prev_conns_;

	int64_t last_cli_lookup_ms_{0};
	std::unordered_map<std::string, ClientIdentity> cli_lookup_cache_;

	std::deque<ProxyLogEntry> log_ring_;
};

}  // namespace sm
