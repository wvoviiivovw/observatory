#include "http_ws.hpp"

#include <algorithm>
#include <arpa/inet.h>
#include <array>
#include <cerrno>
#include <cstdio>
#include <cstring>
#include <deque>
#include <fcntl.h>
#include <limits.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <stdlib.h>
#include <sys/epoll.h>
#include <sys/eventfd.h>
#include <sys/socket.h>
#include <sys/stat.h>

namespace sm {

namespace {

// Self-contained RFC 3174 SHA-1 for WebSocket handshake (Sec-WebSocket-Accept).
std::array<uint8_t, 20> sha1_digest(std::string_view input) {
	uint32_t h[5] = { 0x67452301u, 0xEFCDAB89u, 0x98BADCFEu, 0x10325476u, 0xC3D2E1F0u };
	std::vector<uint8_t> msg(input.begin(), input.end());
	uint64_t bit_len = static_cast<uint64_t>(msg.size()) * 8ULL;
	msg.push_back(0x80);
	while ((msg.size() % 64) != 56) msg.push_back(0x00);
	for (int i = 7; i >= 0; --i)
		msg.push_back(static_cast<uint8_t>((bit_len >> (i * 8)) & 0xFF));

	auto rotl = [](uint32_t x, int n) -> uint32_t { return (x << n) | (x >> (32 - n)); };
	for (size_t off = 0; off < msg.size(); off += 64) {
		uint32_t w[80] {};
		for (int i = 0; i < 16; ++i) {
			w[i] = (static_cast<uint32_t>(msg[off + i * 4]) << 24) |
				   (static_cast<uint32_t>(msg[off + i * 4 + 1]) << 16) |
				   (static_cast<uint32_t>(msg[off + i * 4 + 2]) << 8) |
				   static_cast<uint32_t>(msg[off + i * 4 + 3]);
		}
		for (int i = 16; i < 80; ++i)
			w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);

		uint32_t a = h[0], b = h[1], c = h[2], d = h[3], e = h[4];
		for (int i = 0; i < 80; ++i) {
			uint32_t f = 0, k = 0;
			if (i < 20) { f = (b & c) | ((~b) & d); k = 0x5A827999u; }
			else if (i < 40) { f = b ^ c ^ d; k = 0x6ED9EBA1u; }
			else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDCu; }
			else { f = b ^ c ^ d; k = 0xCA62C1D6u; }
			uint32_t temp = rotl(a, 5) + f + e + k + w[i];
			e = d; d = c; c = rotl(b, 30); b = a; a = temp;
		}
		h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e;
	}
	std::array<uint8_t, 20> out {};
	for (int i = 0; i < 5; ++i) {
		out[i * 4 + 0] = static_cast<uint8_t>((h[i] >> 24) & 0xFF);
		out[i * 4 + 1] = static_cast<uint8_t>((h[i] >> 16) & 0xFF);
		out[i * 4 + 2] = static_cast<uint8_t>((h[i] >> 8) & 0xFF);
		out[i * 4 + 3] = static_cast<uint8_t>(h[i] & 0xFF);
	}
	return out;
}

std::string base64_encode(const uint8_t* data, size_t len) {
	static constexpr char tbl[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
	std::string out;
	out.reserve(((len + 2) / 3) * 4);
	for (size_t i = 0; i < len; i += 3) {
		uint32_t b = static_cast<uint32_t>(data[i]) << 16;
		if (i + 1 < len) b |= static_cast<uint32_t>(data[i + 1]) << 8;
		if (i + 2 < len) b |= static_cast<uint32_t>(data[i + 2]);
		out.push_back(tbl[(b >> 18) & 0x3F]);
		out.push_back(tbl[(b >> 12) & 0x3F]);
		out.push_back((i + 1 < len) ? tbl[(b >> 6) & 0x3F] : '=');
		out.push_back((i + 2 < len) ? tbl[b & 0x3F] : '=');
	}
	return out;
}

std::string make_ws_frame(uint8_t opcode, std::string_view payload) {
	std::string frame;
	frame.reserve(payload.size() + 10);
	frame.push_back(static_cast<char>(0x80u | (opcode & 0x0Fu)));
	size_t n = payload.size();
	if (n <= 125) {
		frame.push_back(static_cast<char>(n));
	} else if (n <= 65535) {
		frame.push_back(static_cast<char>(126));
		frame.push_back(static_cast<char>((n >> 8) & 0xFF));
		frame.push_back(static_cast<char>(n & 0xFF));
	} else {
		frame.push_back(static_cast<char>(127));
		uint64_t u = static_cast<uint64_t>(n);
		for (int i = 7; i >= 0; --i)
			frame.push_back(static_cast<char>((u >> (i * 8)) & 0xFF));
	}
	frame.append(payload);
	return frame;
}

std::string mime_type_for(std::string_view path) {
	auto ends = [&](std::string_view ext) {
		return path.size() >= ext.size() && path.substr(path.size() - ext.size()) == ext;
	};
	if (ends(".html")) return "text/html; charset=utf-8";
	if (ends(".css")) return "text/css; charset=utf-8";
	if (ends(".js")) return "application/javascript; charset=utf-8";
	if (ends(".json")) return "application/json; charset=utf-8";
	if (ends(".woff2")) return "font/woff2";
	if (ends(".svg")) return "image/svg+xml";
	if (ends(".png")) return "image/png";
	if (ends(".ico")) return "image/x-icon";
	return "application/octet-stream";
}

const char* status_phrase(int code) {
	switch (code) {
		case 200: return "OK";
		case 204: return "No Content";
		case 400: return "Bad Request";
		case 401: return "Unauthorized";
		case 403: return "Forbidden";
		case 404: return "Not Found";
		case 405: return "Method Not Allowed";
		case 413: return "Payload Too Large";
		case 429: return "Too Many Requests";
		case 500: return "Internal Server Error";
		case 502: return "Bad Gateway";
		case 503: return "Service Unavailable";
		case 504: return "Gateway Timeout";
		case 507: return "Insufficient Storage";
		default: return (code >= 200 && code < 300) ? "OK" : "Error";
	}
}

std::string sanitize_log_str(std::string_view sv) {
	std::string out;
	size_t n = std::min<size_t>(sv.size(), 128);
	out.reserve(n);
	for (size_t i = 0; i < n; ++i) {
		unsigned char ch = static_cast<unsigned char>(sv[i]);
		if (ch < 0x20 || ch == 0x7F) out.push_back('?');
		else out.push_back(static_cast<char>(ch));
	}
	return out;
}

bool is_all_digits(std::string_view sv) noexcept {
	if (sv.empty()) return false;
	for (char c : sv) {
		if (c < '0' || c > '9') return false;
	}
	return true;
}

bool has_ctrl_or_space(std::string_view sv) noexcept {
	for (unsigned char ch : sv) {
		if (ch <= 0x20 || ch == 0x7F) return true;
	}
	return false;
}

std::string extract_host_from_authority(std::string_view auth) {
	auth = trim_sv(auth);
	if (auth.empty() || has_ctrl_or_space(auth)) return {};
	if (auth.find('@') != std::string_view::npos) return {};

	if (auth.front() == '[') {
		size_t close = auth.find(']');
		if (close == std::string_view::npos || close <= 1) return {};
		std::string_view host = auth.substr(1, close - 1);
		std::string_view rest = auth.substr(close + 1);
		if (!rest.empty()) {
			if (rest.front() != ':' || !is_all_digits(rest.substr(1))) return {};
		}
		if (!is_valid_ipv6(host)) return {};
		return normalize_ip(host);
	}

	if (auth.find('[') != std::string_view::npos || auth.find(']') != std::string_view::npos) {
		return {};
	}

	size_t first_colon = auth.find(':');
	if (first_colon == std::string_view::npos) {
		return to_lower_ascii(auth);
	}
	size_t second_colon = auth.find(':', first_colon + 1);
	if (second_colon == std::string_view::npos) {
		std::string_view host = auth.substr(0, first_colon);
		std::string_view port = auth.substr(first_colon + 1);
		if (host.empty() || !is_all_digits(port)) return {};
		return to_lower_ascii(host);
	}
	// Multiple colons without brackets: accept only if valid bare IPv6 literal
	if (is_valid_ipv6(auth)) {
		return normalize_ip(auth);
	}
	return {};
}

std::string extract_origin_host(std::string_view origin) {
	origin = trim_sv(origin);
	if (origin.empty() || origin.size() >= 256 || has_ctrl_or_space(origin)) return {};
	size_t scheme_sep = origin.find("://");
	if (scheme_sep == std::string_view::npos) return {};
	std::string scheme = to_lower_ascii(origin.substr(0, scheme_sep));
	if (scheme != "http" && scheme != "https") return {};
	std::string_view rest = origin.substr(scheme_sep + 3);
	size_t end_auth = rest.find_first_of("/?#");
	std::string_view auth = (end_auth == std::string_view::npos) ? rest : rest.substr(0, end_auth);
	if (end_auth != std::string_view::npos && rest.substr(end_auth) != "/") {
		return {};
	}
	return extract_host_from_authority(auth);
}

bool is_loopback_host(std::string_view host) noexcept {
	return host == "127.0.0.1" || host == "localhost" || host == "::1" || host == "::ffff:127.0.0.1";
}

bool is_same_host_origin(std::string_view origin, std::string_view host_hdr) {
	std::string o_host = extract_origin_host(origin);
	std::string h_host = extract_host_from_authority(host_hdr);
	if (o_host.empty() || h_host.empty()) return false;
	if (o_host == h_host) return true;
	if (is_loopback_host(o_host) && is_loopback_host(h_host)) return true;
	return false;
}

} // namespace

uint8_t parse_ws_channel_mask(std::string_view arr_raw) noexcept {
	uint8_t mask = 0;
	size_t i = 0;
	while (i < arr_raw.size()) {
		if (arr_raw[i] != '"') {
			++i;
			continue;
		}
		size_t j = i + 1;
		while (j < arr_raw.size() && arr_raw[j] != '"') {
			if (arr_raw[j] == '\\' && j + 1 < arr_raw.size()) {
				j += 2;
			} else {
				++j;
			}
		}
		if (j >= arr_raw.size()) break;
		std::string_view item = arr_raw.substr(i + 1, j - i - 1);
		if (item == "fast") mask |= WS_CH_FAST;
		else if (item == "conntrack") mask |= WS_CH_CONNTRACK;
		else if (item == "dns") mask |= WS_CH_DNS;
		else if (item == "slow") mask |= WS_CH_SLOW;
		else if (item == "alerts") mask |= WS_CH_ALERTS;
		else if (item == "proxy") mask |= WS_CH_PROXY;
		else if (item == "all") mask |= WS_CH_ALL;
		i = j + 1;
	}
	return mask;
}

std::string HttpRequest::header(std::string_view lower_key) const {
	auto it = headers.find(std::string(lower_key));
	return (it != headers.end()) ? it->second : std::string();
}

std::string HttpRequest::cookie(std::string_view name) const {
	std::string raw = header("cookie");
	size_t pos = 0;
	while (pos < raw.size()) {
		size_t semi = raw.find(';', pos);
		std::string_view part = trim_sv(std::string_view(raw).substr(pos, (semi == std::string::npos) ? (raw.size() - pos) : (semi - pos)));
		size_t eq = part.find('=');
		if (eq != std::string_view::npos && trim_sv(part.substr(0, eq)) == name)
			return std::string(trim_sv(part.substr(eq + 1)));
		if (semi == std::string::npos) break;
		pos = semi + 1;
	}
	return {};
}

std::string HttpRequest::query_param(std::string_view name) const {
	size_t pos = 0;
	while (pos < query.size()) {
		size_t amp = query.find('&', pos);
		std::string_view part = std::string_view(query).substr(pos, (amp == std::string::npos) ? (query.size() - pos) : (amp - pos));
		size_t eq = part.find('=');
		if (eq != std::string_view::npos && part.substr(0, eq) == name)
			return std::string(part.substr(eq + 1));
		if (amp == std::string::npos) break;
		pos = amp + 1;
	}
	return {};
}

struct HttpWsServer::Conn {
	int fd = -1;
	uint64_t client_id = 0;
	bool is_ws = false;
	bool ws_can_write = false;
	bool pending_async = false;
	bool peer_eof = false;
	bool want_close_after_write = false;
	uint32_t epoll_events = 0;
	uint8_t channel_mask = WS_CH_ALL;
	int64_t last_activity_ms = 0;
	std::string remote_ip;
	std::string in_buf;
	size_t in_offset = 0;
	std::deque<std::shared_ptr<const std::string>> out_chunks;
	size_t out_offset = 0;
	size_t queued_bytes = 0;
	std::string ws_frag_buf;
	uint8_t ws_frag_opcode = 0;
};

struct HttpWsServer::WorkTask {
	enum class Kind { HttpApi, WsAuth };
	Kind kind = Kind::HttpApi;
	int fd = -1;
	uint64_t client_id = 0;
	HttpRequest req;
	std::string ws_key;
	std::string origin;
	std::string host;
	bool keep_alive = true;
};

struct HttpWsServer::WorkCompletion {
	WorkTask::Kind kind = WorkTask::Kind::HttpApi;
	int fd = -1;
	uint64_t client_id = 0;
	HttpResponse resp;
	bool ws_ok = false;
	bool ws_can_write = false;
	std::string ws_key;
	std::string origin;
	std::string host;
	bool keep_alive = true;
};

namespace {

void consume_in_buf(std::string& in_buf, size_t& in_offset, size_t n) {
	in_offset += n;
	if (in_offset >= in_buf.size()) {
		in_buf.clear();
		in_offset = 0;
	} else if (in_offset > 65536) {
		in_buf.erase(0, in_offset);
		in_offset = 0;
	}
}

void queue_shared_bytes(std::deque<std::shared_ptr<const std::string>>& out_chunks,
                        size_t& queued_bytes,
                        const std::shared_ptr<const std::string>& chunk) {
	if (!chunk || chunk->empty()) return;
	queued_bytes += chunk->size();
	out_chunks.push_back(chunk);
}

} // namespace

HttpWsServer::HttpWsServer(std::string bind_ip, uint16_t port, std::string www_root)
	: bind_ip_(std::move(bind_ip)), port_(port), www_root_(std::move(www_root)) {}

HttpWsServer::~HttpWsServer() {
	stop();
	{
		std::lock_guard<std::mutex> lk(ws_channels_mu_);
		ws_client_channels_.clear();
		ws_write_clients_.clear();
		active_ws_channels_.store(0, std::memory_order_release);
	}
	ws_count_.store(0, std::memory_order_release);
	for (auto& [fd, _] : conns_) {
		if (fd >= 0) ::close(fd);
	}
	conns_.clear();
}

void HttpWsServer::notify_wake() {
	if (wake_fd_) {
		uint64_t val = 1;
		ssize_t r = ::write(wake_fd_.get(), &val, sizeof(val));
		(void)r;
	}
}

void HttpWsServer::recompute_active_channels_locked() {
	uint8_t u = 0;
	for (const auto& [id, mask] : ws_client_channels_) {
		(void)id;
		u |= mask;
	}
	active_ws_channels_.store(u, std::memory_order_release);
}

void HttpWsServer::stop_and_join_workers() {
	std::lock_guard<std::mutex> jlk(join_mu_);
	{
		std::lock_guard<std::mutex> wlk(work_mu_);
		workers_stopping_ = true;
	}
	work_cv_.notify_all();
	for (auto& w : workers_) {
		w.request_stop();
	}
	const auto self_id = std::this_thread::get_id();
	for (const auto& w : workers_) {
		if (w.get_id() == self_id) return;
	}
	for (auto& w : workers_) {
		if (w.joinable()) w.join();
	}
	workers_.clear();
}

void HttpWsServer::worker_loop(std::stop_token st) {
	while (!st.stop_requested()) {
		WorkTask task;
		{
			std::unique_lock<std::mutex> lk(work_mu_);
			work_cv_.wait(lk, [this, &st]() {
				return workers_stopping_ || st.stop_requested() || !work_queue_.empty();
			});
			if (workers_stopping_ || st.stop_requested()) {
				break;
			}
			if (work_queue_.empty()) continue;
			task = std::move(work_queue_.front());
			work_queue_.pop_front();
		}

		if (stop_requested_.load(std::memory_order_acquire)) break;

		WorkCompletion comp;
		comp.kind = task.kind;
		comp.fd = task.fd;
		comp.client_id = task.client_id;
		comp.ws_key = std::move(task.ws_key);
		comp.origin = std::move(task.origin);
		comp.host = std::move(task.host);
		comp.keep_alive = task.keep_alive;

		if (task.kind == WorkTask::Kind::WsAuth) {
			WsAuthExCheck auth_ex_fn;
			WsAuthCheck auth_fn;
			{
				std::lock_guard<std::mutex> lk(cb_mu_);
				auth_ex_fn = ws_auth_ex_;
				auth_fn = ws_auth_;
			}
			if (auth_ex_fn) {
				WsAuthResult ar = auth_ex_fn(task.req);
				comp.ws_ok = ar.ok;
				comp.ws_can_write = ar.can_write;
			} else if (auth_fn) {
				comp.ws_ok = auth_fn(task.req);
				comp.ws_can_write = false;
			} else {
				comp.ws_ok = true;
				comp.ws_can_write = false;
			}
		} else {
			HttpHandler handler_fn;
			{
				std::lock_guard<std::mutex> lk(cb_mu_);
				handler_fn = http_handler_;
			}
			if (handler_fn) {
				comp.resp = handler_fn(task.req);
			} else {
				comp.resp = HttpResponse{404, "application/json; charset=utf-8", R"({"ok":false,"error":"not_found"})", {}};
			}
		}

		{
			std::lock_guard<std::mutex> dlk(done_mu_);
			done_queue_.push_back(std::move(comp));
		}
		notify_wake();
	}
}

bool HttpWsServer::start() {
	stop_requested_.store(false, std::memory_order_release);
	{
		std::lock_guard<std::mutex> wlk(work_mu_);
		workers_stopping_ = false;
	}

	int lfd = -1;
	const bool try_dualstack = (bind_ip_.empty() || bind_ip_ == "0.0.0.0" || bind_ip_ == "::");
	if (try_dualstack) {
		int fd6 = ::socket(AF_INET6, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
		if (fd6 >= 0) {
			int one = 1;
			int v6only = 0;
			::setsockopt(fd6, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
			if (::setsockopt(fd6, IPPROTO_IPV6, IPV6_V6ONLY, &v6only, sizeof(v6only)) == 0) {
				struct sockaddr_in6 sin6 {};
				sin6.sin6_family = AF_INET6;
				sin6.sin6_port = htons(port_);
				sin6.sin6_addr = in6addr_any;
				if (::bind(fd6, reinterpret_cast<struct sockaddr*>(&sin6), sizeof(sin6)) == 0) {
					lfd = fd6;
				}
			}
			if (lfd < 0) ::close(fd6);
		}
		if (lfd < 0) {
			int fd4 = ::socket(AF_INET, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
			if (fd4 >= 0) {
				int one = 1;
				::setsockopt(fd4, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
				struct sockaddr_in sin {};
				sin.sin_family = AF_INET;
				sin.sin_port = htons(port_);
				sin.sin_addr.s_addr = htonl(INADDR_ANY);
				if (::bind(fd4, reinterpret_cast<struct sockaddr*>(&sin), sizeof(sin)) == 0) {
					lfd = fd4;
				} else {
					::close(fd4);
				}
			}
		}
	} else {
		std::string ip_lit = bind_ip_;
		if (ip_lit.size() >= 2 && ip_lit.front() == '[' && ip_lit.back() == ']') {
			ip_lit = ip_lit.substr(1, ip_lit.size() - 2);
		}
		struct in_addr in4 {};
		struct in6_addr in6 {};
		if (::inet_pton(AF_INET, ip_lit.c_str(), &in4) == 1) {
			int fd4 = ::socket(AF_INET, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
			if (fd4 >= 0) {
				int one = 1;
				::setsockopt(fd4, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
				struct sockaddr_in sin {};
				sin.sin_family = AF_INET;
				sin.sin_port = htons(port_);
				sin.sin_addr = in4;
				if (::bind(fd4, reinterpret_cast<struct sockaddr*>(&sin), sizeof(sin)) == 0) {
					lfd = fd4;
				} else {
					::close(fd4);
				}
			}
		} else if (::inet_pton(AF_INET6, ip_lit.c_str(), &in6) == 1) {
			int fd6 = ::socket(AF_INET6, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
			if (fd6 >= 0) {
				int one = 1;
				int v6only = 1;
				::setsockopt(fd6, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
				::setsockopt(fd6, IPPROTO_IPV6, IPV6_V6ONLY, &v6only, sizeof(v6only));
				struct sockaddr_in6 sin6 {};
				sin6.sin6_family = AF_INET6;
				sin6.sin6_port = htons(port_);
				sin6.sin6_addr = in6;
				if (::bind(fd6, reinterpret_cast<struct sockaddr*>(&sin6), sizeof(sin6)) == 0) {
					lfd = fd6;
				} else {
					::close(fd6);
				}
			}
		}
	}

	if (lfd < 0) return false;
	listen_fd_.reset(lfd);

	struct sockaddr_storage ss {};
	socklen_t slen = sizeof(ss);
	if (::getsockname(lfd, reinterpret_cast<struct sockaddr*>(&ss), &slen) == 0) {
		if (ss.ss_family == AF_INET) {
			actual_port_ = ntohs(reinterpret_cast<const struct sockaddr_in*>(&ss)->sin_port);
		} else if (ss.ss_family == AF_INET6) {
			actual_port_ = ntohs(reinterpret_cast<const struct sockaddr_in6*>(&ss)->sin6_port);
		}
	}

	if (::listen(lfd, 64) != 0) {
		listen_fd_.reset();
		return false;
	}

	int ep = ::epoll_create1(EPOLL_CLOEXEC);
	if (ep < 0) {
		listen_fd_.reset();
		return false;
	}
	epoll_fd_.reset(ep);

	int evfd = ::eventfd(0, EFD_NONBLOCK | EFD_CLOEXEC);
	if (evfd < 0) {
		epoll_fd_.reset();
		listen_fd_.reset();
		return false;
	}
	wake_fd_.reset(evfd);

	struct epoll_event ev {};
	ev.events = EPOLLIN;
	ev.data.fd = lfd;
	if (::epoll_ctl(ep, EPOLL_CTL_ADD, lfd, &ev) != 0) {
		wake_fd_.reset();
		epoll_fd_.reset();
		listen_fd_.reset();
		return false;
	}

	ev.events = EPOLLIN;
	ev.data.fd = evfd;
	if (::epoll_ctl(ep, EPOLL_CTL_ADD, evfd, &ev) != 0) {
		wake_fd_.reset();
		epoll_fd_.reset();
		listen_fd_.reset();
		return false;
	}

	{
		std::lock_guard<std::mutex> jlk(join_mu_);
		if (workers_.empty()) {
			workers_.reserve(4);
			for (int i = 0; i < 4; ++i) {
				workers_.emplace_back([this](std::stop_token st) { worker_loop(st); });
			}
		}
	}

	return true;
}

void HttpWsServer::stop() {
	stop_requested_.store(true, std::memory_order_release);
	notify_wake();
	stop_and_join_workers();
}

void HttpWsServer::broadcast_channel(uint8_t channel_bit, std::string_view text) {
	if ((active_ws_channels_.load(std::memory_order_acquire) & channel_bit) == 0) return;
	auto frame = std::make_shared<const std::string>(make_ws_frame(0x1, text));
	{
		std::lock_guard<std::mutex> lk(out_mu_);
		if (out_queue_.size() > 64) {
			for (auto it = out_queue_.begin(); it != out_queue_.end(); ++it) {
				if (it->target_id == 0) {
					out_queue_.erase(it);
					break;
				}
			}
			if (out_queue_.size() > 256) out_queue_.pop_front();
		}
		out_queue_.push_back(OutMsg { 0, channel_bit, std::move(frame) });
	}
	notify_wake();
}

void HttpWsServer::broadcast_text(std::string_view text) {
	broadcast_channel(WS_CH_ALL, text);
}

void HttpWsServer::send_to_client(uint64_t client_id, std::string_view text) {
	if (client_id == 0) return;
	auto frame = std::make_shared<const std::string>(make_ws_frame(0x1, text));
	{
		std::lock_guard<std::mutex> lk(out_mu_);
		out_queue_.push_back(OutMsg { client_id, WS_CH_ALL, std::move(frame) });
	}
	notify_wake();
}

void HttpWsServer::set_client_channels(uint64_t client_id, uint8_t channel_mask) {
	if (client_id == 0) return;
	std::lock_guard<std::mutex> lk(ws_channels_mu_);
	auto it = ws_client_channels_.find(client_id);
	if (it == ws_client_channels_.end()) return;
	it->second = channel_mask;
	recompute_active_channels_locked();
	channels_dirty_.store(true, std::memory_order_release);
}

bool HttpWsServer::ws_client_can_write(uint64_t client_id) const {
	if (client_id == 0) return false;
	std::lock_guard<std::mutex> lk(ws_channels_mu_);
	return ws_write_clients_.contains(client_id);
}

uint8_t HttpWsServer::active_ws_channels() const noexcept {
	return active_ws_channels_.load(std::memory_order_acquire);
}

size_t HttpWsServer::ws_client_count() const {
	return ws_count_.load(std::memory_order_relaxed);
}

void HttpWsServer::run_loop() {
	struct epoll_event events[64];
	int64_t last_sweep_ms = now_steady_ms();
	while (!stop_requested_.load(std::memory_order_acquire)) {
		int n = ::epoll_wait(epoll_fd_.get(), events, 64, 500);
		if (n < 0) {
			if (errno == EINTR) continue;
			break;
		}
		for (int i = 0; i < n; ++i) {
			int fd = events[i].data.fd;
			if (fd == listen_fd_.get()) {
				accept_new();
			} else if (fd == wake_fd_.get()) {
				uint64_t tmp = 0;
				while (::read(wake_fd_.get(), &tmp, sizeof(tmp)) > 0) {}
				flush_completions();
				flush_out_queue();
			} else {
				handle_io(fd, events[i].events);
			}
		}
		flush_completions();
		flush_out_queue();
		int64_t now = now_steady_ms();
		if (now - last_sweep_ms >= 1000) {
			last_sweep_ms = now;
			sweep_idle_http_conns(now);
		}
	}
}

void HttpWsServer::sweep_idle_http_conns(int64_t now_ms) {
	std::vector<int> expired;
	for (const auto& [fd, c] : conns_) {
		if (!c.is_ws && !c.pending_async && c.last_activity_ms > 0 &&
		    (now_ms - c.last_activity_ms) >= kIdleHttpTimeoutMs) {
			expired.push_back(fd);
		}
	}
	for (int fd : expired) {
		close_conn(fd);
	}
}

void HttpWsServer::accept_new() {
	while (true) {
		struct sockaddr_storage peer {};
		socklen_t plen = sizeof(peer);
		int cfd = ::accept4(listen_fd_.get(), reinterpret_cast<struct sockaddr*>(&peer), &plen, SOCK_NONBLOCK | SOCK_CLOEXEC);
		if (cfd < 0) {
			if (errno == EAGAIN || errno == EWOULDBLOCK) break;
			if (errno == EINTR) continue;
			break;
		}
		if (conns_.size() >= kMaxConns) {
			static constexpr char kBusy[] =
				"HTTP/1.1 503 Service Unavailable\r\nContent-Type: text/plain\r\n"
				"Content-Length: 19\r\nConnection: close\r\n\r\nService Unavailable";
			ssize_t sr = ::send(cfd, kBusy, sizeof(kBusy) - 1, MSG_NOSIGNAL);
			(void)sr;
			::close(cfd);
			continue;
		}
		int one = 1;
		::setsockopt(cfd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));

		struct epoll_event ev {};
		ev.events = EPOLLIN | EPOLLRDHUP;
		ev.data.fd = cfd;
		if (::epoll_ctl(epoll_fd_.get(), EPOLL_CTL_ADD, cfd, &ev) != 0) {
			::close(cfd);
			continue;
		}
		Conn c;
		c.fd = cfd;
		c.client_id = next_client_id_++;
		c.epoll_events = ev.events;
		c.last_activity_ms = now_steady_ms();
		char ipbuf[INET6_ADDRSTRLEN]{};
		if (peer.ss_family == AF_INET) {
			const auto* s4 = reinterpret_cast<const struct sockaddr_in*>(&peer);
			if (::inet_ntop(AF_INET, &s4->sin_addr, ipbuf, sizeof(ipbuf))) {
				c.remote_ip = ipbuf;
			}
		} else if (peer.ss_family == AF_INET6) {
			const auto* s6 = reinterpret_cast<const struct sockaddr_in6*>(&peer);
			if (::inet_ntop(AF_INET6, &s6->sin6_addr, ipbuf, sizeof(ipbuf))) {
				std::string_view sv(ipbuf);
				if (sv.rfind("::ffff:", 0) == 0) {
					c.remote_ip = std::string(sv.substr(7));
				} else {
					c.remote_ip = normalize_ip(sv);
				}
			}
		}
		conns_.emplace(cfd, std::move(c));
	}
}

void HttpWsServer::update_epoll_events(Conn& c) {
	bool want_write = !c.out_chunks.empty();
	uint32_t want_events = want_write ? EPOLLOUT : 0u;
	if (!c.peer_eof) {
		want_events |= EPOLLIN | EPOLLRDHUP;
	}
	if (c.epoll_events == want_events) return;
	struct epoll_event ev {};
	ev.events = want_events;
	ev.data.fd = c.fd;
	::epoll_ctl(epoll_fd_.get(), EPOLL_CTL_MOD, c.fd, &ev);
	c.epoll_events = want_events;
}

void HttpWsServer::close_conn(int fd) {
	auto it = conns_.find(fd);
	if (it != conns_.end()) {
		if (it->second.is_ws) {
			{
				std::lock_guard<std::mutex> lk(ws_channels_mu_);
				ws_client_channels_.erase(it->second.client_id);
				ws_write_clients_.erase(it->second.client_id);
				recompute_active_channels_locked();
			}
			size_t cur = ws_count_.load(std::memory_order_relaxed);
			if (cur > 0) ws_count_.store(cur - 1, std::memory_order_relaxed);
		}
		conns_.erase(it);
	}
	::epoll_ctl(epoll_fd_.get(), EPOLL_CTL_DEL, fd, nullptr);
	::close(fd);
}

bool HttpWsServer::flush_conn_write(Conn& c) {
	while (!c.out_chunks.empty()) {
		const auto& front = c.out_chunks.front();
		if (!front || c.out_offset >= front->size()) {
			c.out_chunks.pop_front();
			c.out_offset = 0;
			continue;
		}
		ssize_t w = ::send(c.fd, front->data() + c.out_offset, front->size() - c.out_offset, MSG_NOSIGNAL);
		if (w > 0) {
			c.last_activity_ms = now_steady_ms();
			c.out_offset += static_cast<size_t>(w);
			c.queued_bytes = (c.queued_bytes >= static_cast<size_t>(w)) ? (c.queued_bytes - static_cast<size_t>(w)) : 0;
			if (c.out_offset >= front->size()) {
				c.out_chunks.pop_front();
				c.out_offset = 0;
			}
		} else if (w < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
			break;
		} else if (w < 0 && errno == EINTR) {
			continue;
		} else {
			return false;
		}
	}
	return true;
}

void HttpWsServer::complete_ws_upgrade(Conn& c, std::string_view ws_key, std::string_view host, bool can_write) {
	std::string concat = std::string(ws_key) + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
	auto digest = sha1_digest(concat);
	std::string accept_key = base64_encode(digest.data(), digest.size());

	std::string ack = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
		accept_key + "\r\n\r\n";
	auto ack_ptr = std::make_shared<const std::string>(std::move(ack));
	queue_shared_bytes(c.out_chunks, c.queued_bytes, ack_ptr);
	c.is_ws = true;
	c.ws_can_write = can_write;
	c.channel_mask = WS_CH_ALL;
	{
		std::lock_guard<std::mutex> lk(ws_channels_mu_);
		ws_client_channels_[c.client_id] = WS_CH_ALL;
		if (can_write) {
			ws_write_clients_.insert(c.client_id);
		}
		recompute_active_channels_locked();
	}
	ws_count_.fetch_add(1, std::memory_order_relaxed);
	std::fprintf(stderr, "[ws] connect client_id=%llu host=%s\n",
		static_cast<unsigned long long>(c.client_id), sanitize_log_str(host).c_str());

	WsConnectHandler on_conn;
	{
		std::lock_guard<std::mutex> lk(cb_mu_);
		on_conn = ws_on_connect_;
	}
	if (on_conn) on_conn(c.client_id);
}

void HttpWsServer::queue_http_response(Conn& c, const HttpResponse& resp, std::string_view origin,
	std::string_view host, bool is_cors_endpoint, bool keep_alive) {
	std::string cors_hdrs;
	if (is_cors_endpoint) {
		if (!origin.empty() && is_same_host_origin(origin, host)) {
			cors_hdrs = "Access-Control-Allow-Origin: " + std::string(origin) +
				"\r\nAccess-Control-Allow-Credentials: true"
				"\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS"
				"\r\nAccess-Control-Allow-Headers: Content-Type, X-Session-Id"
				"\r\nAccess-Control-Max-Age: 600\r\nVary: Origin\r\n";
		} else {
			cors_hdrs = "Vary: Origin\r\n";
		}
	}

	std::string raw_resp;
	raw_resp.reserve(384 + resp.body.size());
	raw_resp.append("HTTP/1.1 ");
	raw_resp.append(std::to_string(resp.status));
	raw_resp.push_back(' ');
	raw_resp.append(status_phrase(resp.status));
	raw_resp.append("\r\nContent-Type: ");
	raw_resp.append(resp.content_type);
	raw_resp.append("\r\nContent-Length: ");
	raw_resp.append(std::to_string(resp.body.size()));
	raw_resp.append("\r\nConnection: ");
	raw_resp.append(keep_alive ? "keep-alive" : "close");
	raw_resp.append("\r\nCache-Control: no-store\r\n");
	if (!cors_hdrs.empty()) raw_resp.append(cors_hdrs);
	if (!resp.extra_headers.empty()) raw_resp.append(resp.extra_headers);
	raw_resp.append("\r\n");
	raw_resp.append(resp.body);

	auto resp_ptr = std::make_shared<const std::string>(std::move(raw_resp));
	queue_shared_bytes(c.out_chunks, c.queued_bytes, resp_ptr);
}

void HttpWsServer::flush_completions() {
	std::deque<WorkCompletion> batch;
	{
		std::lock_guard<std::mutex> dlk(done_mu_);
		if (done_queue_.empty()) return;
		batch.swap(done_queue_);
	}

	for (auto& comp : batch) {
		auto it = conns_.find(comp.fd);
		if (it == conns_.end() || it->second.client_id != comp.client_id || it->second.is_ws) {
			continue; // Connection closed or recycled while async task was in-flight
		}
		Conn& c = it->second;
		c.pending_async = false;
		c.last_activity_ms = now_steady_ms();

		if (comp.kind == WorkTask::Kind::WsAuth) {
			if (!comp.ws_ok) {
				std::fprintf(stderr, "[ws] reject 401 client_id=%llu host=%s\n",
					static_cast<unsigned long long>(c.client_id), sanitize_log_str(comp.host).c_str());
				auto deny = std::make_shared<const std::string>(
					"HTTP/1.1 401 Unauthorized\r\nContent-Type: text/plain\r\nContent-Length: 12\r\nConnection: close\r\n\r\nUnauthorized");
				queue_shared_bytes(c.out_chunks, c.queued_bytes, deny);
				c.want_close_after_write = true;
			} else {
				complete_ws_upgrade(c, comp.ws_key, comp.host, comp.ws_can_write);
				if (c.in_buf.size() > c.in_offset) {
					if (!process_ws_conn(c)) {
						close_conn(comp.fd);
						continue;
					}
				}
				if (c.peer_eof) {
					if (c.out_chunks.empty()) {
						close_conn(comp.fd);
						continue;
					}
					c.want_close_after_write = true;
				}
			}
		} else {
			queue_http_response(c, comp.resp, comp.origin, comp.host, true, comp.keep_alive);
			if (!comp.keep_alive) {
				c.want_close_after_write = true;
			} else if (c.in_buf.size() > c.in_offset) {
				if (!process_http_conn(c)) {
					close_conn(comp.fd);
					continue;
				}
			}
			if (c.peer_eof && !c.pending_async) {
				if (c.out_chunks.empty()) {
					close_conn(comp.fd);
					continue;
				}
				c.want_close_after_write = true;
			}
		}

		it = conns_.find(comp.fd);
		if (it == conns_.end()) continue;
		Conn& c_ref = it->second;
		if (!flush_conn_write(c_ref)) {
			close_conn(comp.fd);
			continue;
		}
		if (c_ref.out_chunks.empty() && c_ref.want_close_after_write) {
			close_conn(comp.fd);
			continue;
		}
		update_epoll_events(c_ref);
	}
}

void HttpWsServer::flush_out_queue() {
	if (channels_dirty_.load(std::memory_order_acquire)) {
		std::lock_guard<std::mutex> lk(ws_channels_mu_);
		channels_dirty_.store(false, std::memory_order_release);
		for (auto& [fd, c] : conns_) {
			(void)fd;
			if (!c.is_ws) continue;
			auto it = ws_client_channels_.find(c.client_id);
			if (it != ws_client_channels_.end()) {
				c.channel_mask = it->second;
			}
		}
	}

	std::deque<OutMsg> batch;
	{
		std::lock_guard<std::mutex> lk(out_mu_);
		if (out_queue_.empty()) return;
		batch.swap(out_queue_);
	}

	std::vector<int> touched_fds;
	for (const auto& msg : batch) {
		if (!msg.frame) continue;
		for (auto& [fd, c] : conns_) {
			if (!c.is_ws) continue;
			if (msg.target_id != 0) {
				if (c.client_id != msg.target_id) continue;
			} else {
				if ((c.channel_mask & msg.channel_bit) == 0) continue;
			}
			// Backpressure cap: prevent slow WS client from consuming > 4MB RAM
			if (c.queued_bytes > 4 * 1024 * 1024) continue;
			queue_shared_bytes(c.out_chunks, c.queued_bytes, msg.frame);
			touched_fds.push_back(fd);
		}
	}

	if (!touched_fds.empty()) {
		std::sort(touched_fds.begin(), touched_fds.end());
		touched_fds.erase(std::unique(touched_fds.begin(), touched_fds.end()), touched_fds.end());
		for (int fd : touched_fds) {
			auto it = conns_.find(fd);
			if (it == conns_.end()) continue;
			Conn& c = it->second;
			if (!flush_conn_write(c)) {
				close_conn(fd);
				continue;
			}
			if (c.out_chunks.empty() && c.want_close_after_write) {
				close_conn(fd);
				continue;
			}
			update_epoll_events(c);
		}
	}
}

void HttpWsServer::handle_io(int fd, uint32_t events) {
	auto it = conns_.find(fd);
	if (it == conns_.end()) return;

	if (events & (EPOLLERR | EPOLLHUP)) {
		if (!(events & EPOLLIN)) {
			close_conn(fd);
			return;
		}
	}

	if ((events & EPOLLRDHUP) && !(events & EPOLLIN)) {
		Conn& c = it->second;
		c.peer_eof = true;
		if (c.is_ws) {
			if (c.out_chunks.empty()) {
				close_conn(fd);
				return;
			}
			c.want_close_after_write = true;
		} else if (!c.pending_async && c.out_chunks.empty()) {
			close_conn(fd);
			return;
		} else {
			update_epoll_events(c);
		}
	}

	if (events & EPOLLIN) {
		char buf[16384];
		bool closed = false;
		bool read_err = false;
		while (true) {
			ssize_t n = ::recv(fd, buf, sizeof(buf), 0);
			if (n > 0) {
				Conn& c = it->second;
				c.last_activity_ms = now_steady_ms();
				c.in_buf.append(buf, static_cast<size_t>(n));
				size_t max_in_buf = 2u * 1024u * 1024u;
				if (!c.is_ws) {
					std::string_view unread_hdr(c.in_buf.data() + c.in_offset,
						std::min<size_t>(c.in_buf.size() - c.in_offset, 64));
					if (unread_hdr.rfind("POST /api/proxy/geo/upload?", 0) == 0 ||
					    unread_hdr.rfind("POST /api/proxy/geo/upload ", 0) == 0) {
						max_in_buf = 128u * 1024u * 1024u + 65536u;
					}
				}
				if (c.in_buf.size() - c.in_offset > max_in_buf) {
					close_conn(fd);
					return;
				}
			} else if (n == 0) {
				closed = true;
				break;
			} else {
				if (errno == EAGAIN || errno == EWOULDBLOCK) break;
				if (errno == EINTR) continue;
				closed = true;
				read_err = true;
				break;
			}
		}
		if (read_err) {
			close_conn(fd);
			return;
		}
		if (closed) {
			it->second.peer_eof = true;
		}
		if (it->second.is_ws) {
			if (!process_ws_conn(it->second)) {
				close_conn(fd);
				return;
			}
		} else if (!it->second.pending_async) {
			if (!process_http_conn(it->second)) {
				close_conn(fd);
				return;
			}
		}
		it = conns_.find(fd);
		if (it == conns_.end()) return;
		if (it->second.peer_eof) {
			if (it->second.is_ws) {
				if (it->second.out_chunks.empty()) {
					close_conn(fd);
					return;
				}
				it->second.want_close_after_write = true;
			} else if (!it->second.pending_async && it->second.out_chunks.empty()) {
				close_conn(fd);
				return;
			}
		}
	}

	it = conns_.find(fd);
	if (it == conns_.end()) return;
	Conn& c = it->second;

	if (!flush_conn_write(c)) {
		close_conn(fd);
		return;
	}

	if (c.out_chunks.empty() && c.want_close_after_write) {
		close_conn(fd);
		return;
	}
	update_epoll_events(c);
}

bool HttpWsServer::process_http_conn(Conn& c) {
	while (!c.is_ws && !c.pending_async) {
		if (c.in_buf.size() <= c.in_offset) return true;
		std::string_view unread(c.in_buf.data() + c.in_offset, c.in_buf.size() - c.in_offset);
		size_t hdr_end = unread.find("\r\n\r\n");
		if (hdr_end == std::string_view::npos) return true;

		std::string_view hdr_sv = unread.substr(0, hdr_end);
		size_t line_end = hdr_sv.find("\r\n");
		std::string_view req_line = (line_end == std::string_view::npos) ? hdr_sv : hdr_sv.substr(0, line_end);

		size_t sp1 = req_line.find(' ');
		size_t sp2 = (sp1 != std::string_view::npos) ? req_line.find(' ', sp1 + 1) : std::string_view::npos;
		if (sp1 == std::string_view::npos || sp2 == std::string_view::npos) return false;

		HttpRequest req;
		req.method = std::string(req_line.substr(0, sp1));
		req.remote_ip = c.remote_ip;
		std::string_view target = req_line.substr(sp1 + 1, sp2 - sp1 - 1);
		size_t qm = target.find('?');
		req.path = std::string((qm == std::string_view::npos) ? target : target.substr(0, qm));
		if (qm != std::string_view::npos) req.query = std::string(target.substr(qm + 1));

		size_t pos = (line_end == std::string_view::npos) ? hdr_sv.size() : (line_end + 2);
		while (pos < hdr_sv.size()) {
			size_t next_nl = hdr_sv.find("\r\n", pos);
			std::string_view line = (next_nl == std::string_view::npos) ? hdr_sv.substr(pos) : hdr_sv.substr(pos, next_nl - pos);
			size_t col = line.find(':');
			if (col != std::string_view::npos) {
				std::string k = to_lower_ascii(trim_sv(line.substr(0, col)));
				std::string v = std::string(trim_sv(line.substr(col + 1)));
				req.headers[std::move(k)] = std::move(v);
			}
			if (next_nl == std::string_view::npos) break;
			pos = next_nl + 2;
		}

		size_t content_len = 0;
		if (auto cl_str = req.header("content-length"); !cl_str.empty()) {
			auto cl_opt = parse_u64(cl_str);
			const size_t max_body = (req.method == "POST" && req.path == "/api/proxy/geo/upload")
				? (128u * 1024u * 1024u)
				: (1024u * 1024u);
			if (!cl_opt || *cl_opt > max_body) return false;
			content_len = static_cast<size_t>(*cl_opt);
		}
		if (unread.size() < hdr_end + 4 + content_len) return true; // wait for body

		req.body = std::string(unread.substr(hdr_end + 4, content_len));
		consume_in_buf(c.in_buf, c.in_offset, hdr_end + 4 + content_len);

		std::string host = req.header("host");
		std::string origin = req.header("origin");

		// Check WebSocket upgrade on /ws
		std::string upgrade = to_lower_ascii(req.header("upgrade"));
		if (req.method == "GET" && req.path == "/ws" && upgrade == "websocket") {
			auto origin_it = req.headers.find("origin");
			if (origin_it != req.headers.end() && !is_same_host_origin(origin_it->second, host)) {
				std::fprintf(stderr, "[ws] reject 403 origin=%s host=%s\n",
					sanitize_log_str(origin_it->second).c_str(), sanitize_log_str(host).c_str());
				auto deny = std::make_shared<const std::string>(
					"HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nContent-Length: 9\r\nConnection: close\r\n\r\nForbidden");
				queue_shared_bytes(c.out_chunks, c.queued_bytes, deny);
				c.want_close_after_write = true;
				return true;
			}

			std::string ws_key = req.header("sec-websocket-key");
			if (ws_key.empty()) return false;

			bool has_ws_auth = false;
			{
				std::lock_guard<std::mutex> lk(cb_mu_);
				has_ws_auth = static_cast<bool>(ws_auth_ex_) || static_cast<bool>(ws_auth_);
			}
			if (has_ws_auth) {
				WorkTask task;
				task.kind = WorkTask::Kind::WsAuth;
				task.fd = c.fd;
				task.client_id = c.client_id;
				task.req = std::move(req);
				task.ws_key = std::move(ws_key);
				task.origin = std::move(origin);
				task.host = std::move(host);
				task.keep_alive = false;
				bool enqueued = false;
				{
					std::lock_guard<std::mutex> wlk(work_mu_);
					if (work_queue_.size() < kMaxWorkQueue) {
						work_queue_.push_back(std::move(task));
						enqueued = true;
					}
				}
				if (!enqueued) {
					auto busy = std::make_shared<const std::string>(
						"HTTP/1.1 503 Service Unavailable\r\nContent-Type: text/plain\r\nContent-Length: 19\r\nConnection: close\r\n\r\nService Unavailable");
					queue_shared_bytes(c.out_chunks, c.queued_bytes, busy);
					c.want_close_after_write = true;
					return true;
				}
				c.pending_async = true;
				work_cv_.notify_one();
				return true;
			}

			complete_ws_upgrade(c, ws_key, host, false);
			if (c.in_buf.size() > c.in_offset) {
				if (!process_ws_conn(c)) return false;
			}
			return true;
		}

		std::string conn_hdr = to_lower_ascii(req.header("connection"));
		bool keep_alive = (conn_hdr != "close");
		bool is_api = (req.path.rfind("/api/", 0) == 0);

		if (req.method == "OPTIONS") {
			HttpResponse resp;
			resp.status = 204;
			resp.content_type = "text/plain";
			queue_http_response(c, resp, origin, host, true, keep_alive);
			if (!keep_alive) {
				c.want_close_after_write = true;
				break;
			}
			continue;
		}

		if (is_api) {
			bool has_handler = false;
			{
				std::lock_guard<std::mutex> lk(cb_mu_);
				has_handler = static_cast<bool>(http_handler_);
			}
			if (has_handler) {
				WorkTask task;
				task.kind = WorkTask::Kind::HttpApi;
				task.fd = c.fd;
				task.client_id = c.client_id;
				task.req = std::move(req);
				task.origin = std::move(origin);
				task.host = std::move(host);
				task.keep_alive = keep_alive;
				bool enqueued = false;
				{
					std::lock_guard<std::mutex> wlk(work_mu_);
					if (work_queue_.size() < kMaxWorkQueue) {
						work_queue_.push_back(std::move(task));
						enqueued = true;
					}
				}
				if (!enqueued) {
					HttpResponse busy_resp{503, "application/json; charset=utf-8", R"({"ok":false,"error":"server_busy"})", {}};
					queue_http_response(c, busy_resp, task.origin, task.host, true, false);
					c.want_close_after_write = true;
					break;
				}
				c.pending_async = true;
				work_cv_.notify_one();
				return true;
			}
		}

		HttpResponse resp;
		if (req.method == "GET") {
			resp = serve_static(req.path);
		} else {
			resp.status = 405;
			resp.content_type = "text/plain";
			resp.body = "Method Not Allowed";
		}
		queue_http_response(c, resp, origin, host, is_api, keep_alive);
		if (!keep_alive) {
			c.want_close_after_write = true;
			break;
		}
	}
	return true;
}

bool HttpWsServer::process_ws_conn(Conn& c) {
	while (c.in_buf.size() > c.in_offset && (c.in_buf.size() - c.in_offset) >= 2) {
		const size_t avail = c.in_buf.size() - c.in_offset;
		const auto* d = reinterpret_cast<const uint8_t*>(c.in_buf.data() + c.in_offset);
		bool fin = (d[0] & 0x80) != 0;
		uint8_t opcode = d[0] & 0x0F;
		bool masked = (d[1] & 0x80) != 0;
		uint64_t plen = d[1] & 0x7F;
		size_t hdr_len = 2;
		if (plen == 126) {
			if (avail < 4) return true;
			plen = (static_cast<uint64_t>(d[2]) << 8) | d[3];
			hdr_len = 4;
		} else if (plen == 127) {
			if (avail < 10) return true;
			plen = 0;
			for (int i = 0; i < 8; ++i) plen = (plen << 8) | d[2 + i];
			hdr_len = 10;
		}
		if (plen > 1024 * 1024) return false;
		size_t mask_len = masked ? 4 : 0;
		size_t total_len = hdr_len + mask_len + static_cast<size_t>(plen);
		if (avail < total_len) return true;

		std::string payload;
		payload.resize(static_cast<size_t>(plen));
		if (masked) {
			const uint8_t* mask = d + hdr_len;
			const uint8_t* src = d + hdr_len + 4;
			for (size_t i = 0; i < plen; ++i)
				payload[i] = static_cast<char>(src[i] ^ mask[i & 3]);
		} else {
			std::memcpy(payload.data(), d + hdr_len, static_cast<size_t>(plen));
		}
		consume_in_buf(c.in_buf, c.in_offset, total_len);

		if (opcode == 0x8) { // Close
			auto close_frame = std::make_shared<const std::string>(make_ws_frame(0x8, ""));
			queue_shared_bytes(c.out_chunks, c.queued_bytes, close_frame);
			c.want_close_after_write = true;
			return true;
		}
		if (opcode == 0x9) { // Ping -> Pong
			auto pong = std::make_shared<const std::string>(make_ws_frame(0xA, payload));
			queue_shared_bytes(c.out_chunks, c.queued_bytes, pong);
			continue;
		}
		if (opcode == 0xA) continue; // Pong

		WsMessageHandler msg_fn;
		{
			std::lock_guard<std::mutex> lk(cb_mu_);
			msg_fn = ws_on_message_;
		}

		if (opcode == 0x1 || opcode == 0x2) {
			if (fin) {
				if (opcode == 0x1 && msg_fn) msg_fn(c.client_id, payload);
			} else {
				c.ws_frag_opcode = opcode;
				c.ws_frag_buf = std::move(payload);
			}
		} else if (opcode == 0x0) { // Continuation
			if (c.ws_frag_buf.size() + payload.size() > 1024 * 1024) return false;
			c.ws_frag_buf.append(payload);
			if (fin) {
				if (c.ws_frag_opcode == 0x1 && msg_fn) msg_fn(c.client_id, c.ws_frag_buf);
				c.ws_frag_buf.clear();
				c.ws_frag_opcode = 0;
			}
		}
	}
	return true;
}

HttpResponse HttpWsServer::serve_static(std::string_view rel_path) const {
	HttpResponse resp;
	if (www_root_.empty()) {
		resp.status = 404;
		resp.content_type = "text/plain";
		resp.body = "Not Found";
		return resp;
	}
	std::string target = (rel_path.empty() || rel_path == "/") ? "/index.html" : std::string(rel_path);
	if (target.find("..") != std::string::npos || target.find('\0') != std::string::npos) {
		resp.status = 403;
		resp.content_type = "text/plain";
		resp.body = "Forbidden";
		return resp;
	}

	static constexpr std::string_view kFontsPrefix = "/luci-static/resources/observatory/fonts/";
	std::string base_dir = www_root_;
	std::string rel_target = target;
	if (target.rfind(kFontsPrefix, 0) == 0) {
		std::string_view fname = std::string_view(target).substr(kFontsPrefix.size());
		if (fname.find('/') != std::string_view::npos ||
		    fname.find('\\') != std::string_view::npos ||
		    fname.find("..") != std::string_view::npos ||
		    fname.find('\0') != std::string_view::npos) {
			resp.status = 403;
			resp.content_type = "text/plain";
			resp.body = "Forbidden";
			return resp;
		}
		if (fname.empty() || fname == ".") {
			resp.status = 404;
			resp.content_type = "text/plain";
			resp.body = "Not Found";
			return resp;
		}
		char www_real[PATH_MAX] {};
		if (!::realpath(www_root_.c_str(), www_real)) {
			resp.status = 404;
			resp.content_type = "text/plain";
			resp.body = "Not Found";
			return resp;
		}
		std::string_view www_sv(www_real);
		size_t slash = www_sv.rfind('/');
		if (slash == std::string_view::npos) {
			resp.status = 404;
			resp.content_type = "text/plain";
			resp.body = "Not Found";
			return resp;
		}
		std::string parent_dir = (slash == 0) ? std::string() : std::string(www_sv.substr(0, slash));
		base_dir = parent_dir + "/luci-static/resources/observatory/fonts";
		rel_target = "/";
		rel_target.append(fname);
	}

	std::string full = base_dir;
	if (full.back() == '/' && rel_target.front() == '/') full.pop_back();
	full.append(rel_target);

	char root_real[PATH_MAX] {};
	char file_real[PATH_MAX] {};
	if (!::realpath(base_dir.c_str(), root_real) || !::realpath(full.c_str(), file_real)) {
		resp.status = 404;
		resp.content_type = "text/plain";
		resp.body = "Not Found";
		return resp;
	}
	size_t rlen = std::strlen(root_real);
	if (std::strncmp(file_real, root_real, rlen) != 0 ||
		(file_real[rlen] != '\0' && file_real[rlen] != '/')) {
		resp.status = 403;
		resp.content_type = "text/plain";
		resp.body = "Forbidden";
		return resp;
	}

	std::string content;
	if (!read_file_to_string(file_real, content, 4 * 1024 * 1024)) {
		resp.status = 404;
		resp.content_type = "text/plain";
		resp.body = "Not Found";
		return resp;
	}
	resp.status = 200;
	resp.content_type = mime_type_for(rel_target);
	resp.body = std::move(content);
	return resp;
}

} // namespace sm
