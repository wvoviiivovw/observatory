#pragma once

#include "common.hpp"

#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <string_view>
#include <thread>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace sm {

enum WsChannel : uint8_t {
	WS_CH_FAST      = 1u << 0,
	WS_CH_CONNTRACK = 1u << 1,
	WS_CH_DNS       = 1u << 2,
	WS_CH_SLOW      = 1u << 3,
	WS_CH_ALERTS    = 1u << 4,
	WS_CH_PROXY     = 1u << 5,
	WS_CH_ALL       = 0x3Fu,
};

uint8_t parse_ws_channel_mask(std::string_view arr_raw) noexcept;

struct HttpRequest {
	std::string method;
	std::string path;
	std::string query;
	std::string body;
	std::string remote_ip;
	std::unordered_map<std::string, std::string> headers; // lower-cased keys

	std::string header(std::string_view lower_key) const;
	std::string cookie(std::string_view name) const;
	std::string query_param(std::string_view name) const;
};

struct HttpResponse {
	int status = 200;
	std::string content_type = "application/json; charset=utf-8";
	std::string body;
	std::string extra_headers;
};

struct WsAuthResult {
	bool ok = false;
	bool can_write = false;
};

using HttpHandler = std::function<HttpResponse(const HttpRequest&)>;
using WsAuthCheck = std::function<bool(const HttpRequest&)>;
using WsAuthExCheck = std::function<WsAuthResult(const HttpRequest&)>;
using WsMessageHandler = std::function<void(uint64_t client_id, std::string_view text)>;
using WsConnectHandler = std::function<void(uint64_t client_id)>;

/// Non-blocking epoll HTTP/1.1 + RFC 6455 WebSocket server.
/// Thread-safety: broadcast_text / broadcast_channel / send_to_client /
/// set_client_channels / active_ws_channels may be called safely from any thread.
class HttpWsServer {
public:
	static constexpr size_t kMaxConns = 64;
	static constexpr size_t kMaxWorkQueue = 128;
	static constexpr int64_t kIdleHttpTimeoutMs = 30000;

	HttpWsServer(std::string bind_ip, uint16_t port, std::string www_root);
	~HttpWsServer();

	HttpWsServer(const HttpWsServer&) = delete;
	HttpWsServer& operator=(const HttpWsServer&) = delete;

	void set_http_handler(HttpHandler fn) { std::lock_guard<std::mutex> lk(cb_mu_); http_handler_ = std::move(fn); }
	void set_ws_auth(WsAuthCheck fn) { std::lock_guard<std::mutex> lk(cb_mu_); ws_auth_ = std::move(fn); }
	void set_ws_auth_ex(WsAuthExCheck fn) { std::lock_guard<std::mutex> lk(cb_mu_); ws_auth_ex_ = std::move(fn); }
	void set_ws_on_connect(WsConnectHandler fn) { std::lock_guard<std::mutex> lk(cb_mu_); ws_on_connect_ = std::move(fn); }
	void set_ws_on_message(WsMessageHandler fn) { std::lock_guard<std::mutex> lk(cb_mu_); ws_on_message_ = std::move(fn); }

	bool start();
	void run_loop();
	void stop();

	void broadcast_channel(uint8_t channel_bit, std::string_view text);
	void broadcast_text(std::string_view text);
	void send_to_client(uint64_t client_id, std::string_view text);
	void set_client_channels(uint64_t client_id, uint8_t channel_mask);
	bool ws_client_can_write(uint64_t client_id) const;
	uint8_t active_ws_channels() const noexcept;
	size_t ws_client_count() const;

	uint16_t bound_port() const noexcept { return actual_port_; }

private:
	struct Conn;
	struct WorkTask;
	struct WorkCompletion;

	std::string bind_ip_;
	uint16_t port_ = 9095;
	uint16_t actual_port_ = 0;
	std::string www_root_;

	UniqueFd listen_fd_;
	UniqueFd epoll_fd_;
	UniqueFd wake_fd_;
	std::atomic<bool> stop_requested_{false};

	mutable std::mutex cb_mu_;
	HttpHandler http_handler_;
	WsAuthCheck ws_auth_;
	WsAuthExCheck ws_auth_ex_;
	WsMessageHandler ws_on_message_;
	WsConnectHandler ws_on_connect_;

	mutable std::mutex out_mu_;
	struct OutMsg {
		uint64_t target_id = 0; // 0 = broadcast
		uint8_t channel_bit = WS_CH_ALL;
		std::shared_ptr<const std::string> frame;
	};
	std::deque<OutMsg> out_queue_;
	std::atomic<size_t> ws_count_{0};
	uint64_t next_client_id_ = 1;

	mutable std::mutex ws_channels_mu_;
	std::unordered_map<uint64_t, uint8_t> ws_client_channels_;
	std::unordered_set<uint64_t> ws_write_clients_;
	std::atomic<uint8_t> active_ws_channels_{0};
	std::atomic<bool> channels_dirty_{false};

	std::unordered_map<int, Conn> conns_;

	// Internal 4-thread worker pool for offloading ws_auth_ and /api/* handlers
	std::mutex work_mu_;
	std::condition_variable work_cv_;
	std::deque<WorkTask> work_queue_;
	bool workers_stopping_ = false;

	std::mutex done_mu_;
	std::deque<WorkCompletion> done_queue_;

	std::mutex join_mu_;
	std::vector<std::jthread> workers_;

	void accept_new();
	void handle_io(int fd, uint32_t events);
	void flush_completions();
	void flush_out_queue();
	bool flush_conn_write(Conn& c);
	void close_conn(int fd);
	void sweep_idle_http_conns(int64_t now_ms);
	void update_epoll_events(Conn& c);
	bool process_http_conn(Conn& c);
	bool process_ws_conn(Conn& c);
	void complete_ws_upgrade(Conn& c, std::string_view ws_key, std::string_view host, bool can_write);
	void queue_http_response(Conn& c, const HttpResponse& resp, std::string_view origin,
		std::string_view host, bool is_cors_endpoint, bool keep_alive);
	void worker_loop(std::stop_token st);
	void stop_and_join_workers();
	void notify_wake();
	void recompute_active_channels_locked();
	HttpResponse serve_static(std::string_view rel_path) const;
};

} // namespace sm
