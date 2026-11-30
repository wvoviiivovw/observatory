#include "common.hpp"

#include <arpa/inet.h>
#include <cctype>
#include <cerrno>
#include <charconv>
#include <cmath>
#include <cstdlib>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>

extern char** environ;

namespace sm {

int64_t now_wall_ms() noexcept {
	struct timespec ts {};
	clock_gettime(CLOCK_REALTIME, &ts);
	return static_cast<int64_t>(ts.tv_sec) * 1000 + ts.tv_nsec / 1000000;
}

int64_t now_steady_ms() noexcept {
	struct timespec ts {};
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return static_cast<int64_t>(ts.tv_sec) * 1000 + ts.tv_nsec / 1000000;
}

int64_t now_steady_us() noexcept {
	struct timespec ts {};
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return static_cast<int64_t>(ts.tv_sec) * 1000000 + ts.tv_nsec / 1000;
}

int poll_fd_eintr(int fd, short events, int timeout_ms, short* revents_out) noexcept {
	int64_t deadline = (timeout_ms >= 0) ? (now_steady_ms() + timeout_ms) : -1;
	while (true) {
		int rem = timeout_ms;
		if (deadline >= 0) {
			rem = static_cast<int>(deadline - now_steady_ms());
			if (rem < 0) rem = 0;
		}
		struct pollfd pfd { fd, events, 0 };
		int pr = ::poll(&pfd, 1, rem);
		if (pr < 0 && errno == EINTR) {
			if (deadline >= 0 && now_steady_ms() >= deadline) {
				if (revents_out) *revents_out = 0;
				return 0;
			}
			continue;
		}
		if (revents_out) *revents_out = pfd.revents;
		return pr;
	}
}

bool has_crlf_or_nul(std::string_view sv) noexcept {
	for (char c : sv) {
		if (c == '\r' || c == '\n' || c == '\0') return true;
	}
	return false;
}

std::string_view trim_sv(std::string_view sv) noexcept {
	while (!sv.empty() && (sv.front() == ' ' || sv.front() == '\t' || sv.front() == '\r' || sv.front() == '\n'))
		sv.remove_prefix(1);
	while (!sv.empty() && (sv.back() == ' ' || sv.back() == '\t' || sv.back() == '\r' || sv.back() == '\n'))
		sv.remove_suffix(1);
	return sv;
}

std::string to_lower_ascii(std::string_view sv) {
	std::string out(sv);
	for (char& ch : out) {
		if (ch >= 'A' && ch <= 'Z')
			ch = static_cast<char>(ch - 'A' + 'a');
	}
	return out;
}

bool read_file_to_string(const char* path, std::string& out, size_t max_bytes) {
	out.clear();
	UniqueFd fd(::open(path, O_RDONLY | O_CLOEXEC));
	if (!fd) return false;
	char buf[16384];
	while (out.size() < max_bytes) {
		size_t want = std::min(sizeof(buf), max_bytes - out.size());
		ssize_t n = ::read(fd.get(), buf, want);
		if (n > 0) {
			out.append(buf, static_cast<size_t>(n));
		} else if (n == 0) {
			break;
		} else {
			if (errno == EINTR) continue;
			return false;
		}
	}
	return true;
}

std::string read_trimmed_file(const char* path) {
	std::string tmp;
	if (!read_file_to_string(path, tmp, 65536)) return {};
	return std::string(trim_sv(tmp));
}

std::optional<uint64_t> parse_u64(std::string_view sv) noexcept {
	sv = trim_sv(sv);
	if (sv.empty()) return std::nullopt;
	uint64_t val = 0;
	auto [ptr, ec] = std::from_chars(sv.data(), sv.data() + sv.size(), val);
	if (ec != std::errc{} || ptr != sv.data() + sv.size()) return std::nullopt;
	return val;
}

std::optional<int64_t> parse_i64(std::string_view sv) noexcept {
	sv = trim_sv(sv);
	if (sv.empty()) return std::nullopt;
	int64_t val = 0;
	auto [ptr, ec] = std::from_chars(sv.data(), sv.data() + sv.size(), val);
	if (ec != std::errc{} || ptr != sv.data() + sv.size()) return std::nullopt;
	return val;
}

std::optional<double> parse_f64(std::string_view sv) noexcept {
	sv = trim_sv(sv);
	if (sv.empty() || sv.size() > 63) return std::nullopt;
	char tmp[64];
	std::memcpy(tmp, sv.data(), sv.size());
	tmp[sv.size()] = '\0';
	char* end = nullptr;
	errno = 0;
	double v = std::strtod(tmp, &end);
	if (errno != 0 || end != tmp + sv.size() || !std::isfinite(v)) return std::nullopt;
	return v;
}

bool is_valid_ipv4(std::string_view sv) noexcept {
	if (sv.empty() || sv.size() > 15) return false;
	char buf[16];
	std::memcpy(buf, sv.data(), sv.size());
	buf[sv.size()] = '\0';
	struct in_addr a {};
	return ::inet_pton(AF_INET, buf, &a) == 1;
}

bool is_valid_ipv6(std::string_view sv) noexcept {
	if (sv.empty() || sv.size() > 45) return false;
	char buf[48];
	std::memcpy(buf, sv.data(), sv.size());
	buf[sv.size()] = '\0';
	struct in6_addr a {};
	return ::inet_pton(AF_INET6, buf, &a) == 1;
}

bool is_valid_ip(std::string_view sv) noexcept {
	return is_valid_ipv4(sv) || is_valid_ipv6(sv);
}

bool is_private_or_local_ip(std::string_view ip) noexcept {
	if (ip.empty()) return false;
	if (ip.find(':') == std::string_view::npos) {
		char buf[16];
		if (ip.size() > 15) return false;
		std::memcpy(buf, ip.data(), ip.size());
		buf[ip.size()] = '\0';
		struct in_addr a {};
		if (::inet_pton(AF_INET, buf, &a) != 1) return false;
		uint32_t v = ntohl(a.s_addr);
		if ((v >> 24) == 10) return true; // 10.0.0.0/8
		if ((v >> 24) == 127) return true; // 127.0.0.0/8
		if ((v >> 16) == 0xC0A8) return true; // 192.168.0.0/16
		if ((v >> 20) == 0xAC1) return true; // 172.16.0.0/12
		if ((v >> 16) == 0xA9FE) return true; // 169.254.0.0/16
		if ((v >> 22) == (0x6440 >> 6)) return true; // 100.64.0.0/10
		if (v == 0 || (v >> 28) >= 14) return true; // multicast/reserved
		return false;
	}
	std::string low = to_lower_ascii(ip);
	if (low == "::1" || low == "::") return true;
	if (low.rfind("fe80:", 0) == 0 || low.rfind("fc", 0) == 0 || low.rfind("fd", 0) == 0 || low.rfind("ff", 0) == 0)
		return true;
	return false;
}

bool is_fake_ip_cidr(std::string_view ip, std::string_view cidr) noexcept {
	if (ip.find(':') != std::string_view::npos) return false;
	if (cidr.empty()) cidr = "198.18.0.0/15";
	size_t sl = cidr.find('/');
	std::string_view net_sv = (sl == std::string_view::npos) ? cidr : cidr.substr(0, sl);
	int prefix = 32;
	if (sl != std::string_view::npos) {
		auto p = parse_i64(cidr.substr(sl + 1));
		if (!p || *p < 0 || *p > 32) return false;
		prefix = static_cast<int>(*p);
	}
	char ip_b[16], net_b[16];
	if (ip.size() > 15 || net_sv.size() > 15) return false;
	std::memcpy(ip_b, ip.data(), ip.size()); ip_b[ip.size()] = '\0';
	std::memcpy(net_b, net_sv.data(), net_sv.size()); net_b[net_sv.size()] = '\0';
	struct in_addr a_ip {}, a_net {};
	if (::inet_pton(AF_INET, ip_b, &a_ip) != 1 || ::inet_pton(AF_INET, net_b, &a_net) != 1)
		return false;
	uint32_t mask = (prefix == 0) ? 0u : (0xFFFFFFFFu << (32 - prefix));
	return (ntohl(a_ip.s_addr) & mask) == (ntohl(a_net.s_addr) & mask);
}

std::string normalize_ip(std::string_view ip) {
	if (ip.find(':') == std::string_view::npos) return std::string(ip);
	char buf[48];
	if (ip.size() > 45) return to_lower_ascii(ip);
	std::memcpy(buf, ip.data(), ip.size());
	buf[ip.size()] = '\0';
	struct in6_addr a {};
	if (::inet_pton(AF_INET6, buf, &a) != 1) return to_lower_ascii(ip);
	char out[INET6_ADDRSTRLEN];
	if (!::inet_ntop(AF_INET6, &a, out, sizeof(out))) return to_lower_ascii(ip);
	return std::string(out);
}

HttpLocalResponse http_local_request(std::string_view host_ip, uint16_t port, std::string_view method,
	std::string_view path, std::string_view bearer_token, std::string_view json_body, int timeout_ms) {
	HttpLocalResponse resp;
	if (host_ip.empty() || port == 0) return resp;
	if (has_crlf_or_nul(bearer_token) || has_crlf_or_nul(method) || has_crlf_or_nul(path)) return resp;

	int family = (host_ip.find(':') != std::string_view::npos) ? AF_INET6 : AF_INET;
	UniqueFd fd(::socket(family, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0));
	if (!fd) return resp;

	struct sockaddr_storage ss {};
	socklen_t slen = 0;
	if (family == AF_INET) {
		auto* sin = reinterpret_cast<struct sockaddr_in*>(&ss);
		sin->sin_family = AF_INET;
		sin->sin_port = htons(port);
		char b[16];
		if (host_ip.size() > 15) return resp;
		std::memcpy(b, host_ip.data(), host_ip.size());
		b[host_ip.size()] = '\0';
		if (::inet_pton(AF_INET, b, &sin->sin_addr) != 1) return resp;
		slen = sizeof(struct sockaddr_in);
	} else {
		auto* sin6 = reinterpret_cast<struct sockaddr_in6*>(&ss);
		sin6->sin6_family = AF_INET6;
		sin6->sin6_port = htons(port);
		char b[48];
		if (host_ip.size() > 45) return resp;
		std::memcpy(b, host_ip.data(), host_ip.size());
		b[host_ip.size()] = '\0';
		if (::inet_pton(AF_INET6, b, &sin6->sin6_addr) != 1) return resp;
		slen = sizeof(struct sockaddr_in6);
	}

	int64_t deadline = now_steady_ms() + timeout_ms;
	int rc = ::connect(fd.get(), reinterpret_cast<const struct sockaddr*>(&ss), slen);
	if (rc < 0) {
		if (errno != EINPROGRESS) return resp;
		int rem = static_cast<int>(deadline - now_steady_ms());
		if (rem <= 0) return resp;
		if (poll_fd_eintr(fd.get(), POLLOUT, rem) <= 0) return resp;
		int so_err = 0;
		socklen_t elen = sizeof(so_err);
		if (::getsockopt(fd.get(), SOL_SOCKET, SO_ERROR, &so_err, &elen) < 0 || so_err != 0) return resp;
	}

	std::string req;
	req.reserve(256 + json_body.size());
	req.append(method);
	req.push_back(' ');
	req.append(path.empty() ? "/" : path);
	req.append(" HTTP/1.1\r\nHost: ");
	if (family == AF_INET6) {
		req.push_back('[');
		req.append(host_ip);
		req.push_back(']');
	} else {
		req.append(host_ip);
	}
	req.push_back(':');
	req.append(std::to_string(port));
	req.append("\r\nConnection: close\r\n");
	if (!bearer_token.empty()) {
		req.append("Authorization: Bearer ");
		req.append(bearer_token);
		req.append("\r\n");
	}
	if (!json_body.empty()) {
		req.append("Content-Type: application/json\r\nContent-Length: ");
		req.append(std::to_string(json_body.size()));
		req.append("\r\n");
	}
	req.append("\r\n");
	if (!json_body.empty()) req.append(json_body);

	size_t sent = 0;
	while (sent < req.size()) {
		int rem = static_cast<int>(deadline - now_steady_ms());
		if (rem <= 0) return resp;
		if (poll_fd_eintr(fd.get(), POLLOUT, rem) <= 0) return resp;
		ssize_t w = ::send(fd.get(), req.data() + sent, req.size() - sent, MSG_NOSIGNAL);
		if (w > 0) sent += static_cast<size_t>(w);
		else if (w < 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR)) continue;
		else return resp;
	}

	std::string raw;
	raw.reserve(16384);
	char rbuf[16384];
	while (raw.size() < 2 * 1024 * 1024) {
		int rem = static_cast<int>(deadline - now_steady_ms());
		if (rem <= 0) break;
		int pr = poll_fd_eintr(fd.get(), POLLIN, rem);
		if (pr <= 0) break;
		ssize_t r = ::recv(fd.get(), rbuf, sizeof(rbuf), 0);
		if (r > 0) raw.append(rbuf, static_cast<size_t>(r));
		else if (r == 0) break;
		else if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) continue;
		else break;
	}

	size_t hdr_end = raw.find("\r\n\r\n");
	if (hdr_end == std::string::npos) return resp;
	std::string_view hdr(raw.data(), hdr_end);
	size_t sp1 = hdr.find(' ');
	if (sp1 != std::string_view::npos) {
		auto st = parse_i64(hdr.substr(sp1 + 1, 3));
		if (st) resp.status = static_cast<int>(*st);
	}
	std::string body_raw = raw.substr(hdr_end + 4);
	// Handle simple chunked transfer encoding if present
	std::string low_hdr = to_lower_ascii(hdr);
	if (low_hdr.find("transfer-encoding: chunked") != std::string::npos) {
		std::string decoded;
		size_t pos = 0;
		while (pos < body_raw.size()) {
			size_t line_end = body_raw.find("\r\n", pos);
			if (line_end == std::string::npos) break;
			std::string len_str = std::string(body_raw.substr(pos, line_end - pos));
			size_t semi = len_str.find(';');
			if (semi != std::string::npos) len_str.resize(semi);
			unsigned long chunk_len = std::strtoul(len_str.c_str(), nullptr, 16);
			pos = line_end + 2;
			if (chunk_len == 0) break;
			size_t avail = std::min(static_cast<size_t>(chunk_len), body_raw.size() - pos);
			decoded.append(body_raw.data() + pos, avail);
			pos += avail;
			if (pos + 2 <= body_raw.size() && body_raw[pos] == '\r' && body_raw[pos + 1] == '\n')
				pos += 2;
		}
		resp.body = std::move(decoded);
	} else {
		resp.body = std::move(body_raw);
	}
	return resp;
}

CmdResult run_exec_capture(const std::vector<std::string>& argv, int timeout_ms, size_t max_bytes) {
	CmdResult res;
	if (argv.empty() || argv[0].empty()) return res;

	// Resolve binary path, argv pointers, and envp strictly BEFORE ::fork().
	std::string exec_path;
	if (argv[0].find('/') != std::string::npos) {
		exec_path = argv[0];
	} else {
		auto try_dir = [&](std::string_view dir) -> bool {
			if (dir.empty()) return false;
			std::string cand;
			cand.reserve(dir.size() + 1 + argv[0].size());
			cand.append(dir);
			if (cand.back() != '/') cand.push_back('/');
			cand.append(argv[0]);
			struct stat st {};
			if (::stat(cand.c_str(), &st) == 0 && S_ISREG(st.st_mode) && ::access(cand.c_str(), X_OK) == 0) {
				exec_path = std::move(cand);
				return true;
			}
			return false;
		};
		bool found = false;
		const char* env_path = ::getenv("PATH");
		if (env_path && env_path[0] != '\0') {
			std::string_view pv(env_path);
			size_t pos = 0;
			while (pos <= pv.size()) {
				size_t col = pv.find(':', pos);
				std::string_view dir = (col == std::string_view::npos) ? pv.substr(pos) : pv.substr(pos, col - pos);
				if (try_dir(dir)) {
					found = true;
					break;
				}
				if (col == std::string::npos) break;
				pos = col + 1;
			}
		}
		if (!found) {
			static constexpr const char* kFallbackDirs[] = { "/usr/sbin", "/usr/bin", "/sbin", "/bin" };
			for (const char* dir : kFallbackDirs) {
				if (try_dir(dir)) {
					found = true;
					break;
				}
			}
		}
		if (!found) {
			exec_path = argv[0];
		}
	}

	std::vector<char*> c_args;
	c_args.reserve(argv.size() + 1);
	for (const auto& s : argv) {
		c_args.push_back(const_cast<char*>(s.c_str()));
	}
	c_args.push_back(nullptr);

	std::string default_path_env = "PATH=/usr/sbin:/usr/bin:/sbin:/bin";
	std::vector<char*> c_envp;
	const char* cur_path = ::getenv("PATH");
	const bool need_default_path = (!cur_path || cur_path[0] == '\0');
	if (environ) {
		for (char** p = environ; *p != nullptr; ++p) {
			if (need_default_path && std::strncmp(*p, "PATH=", 5) == 0) continue;
			c_envp.push_back(*p);
		}
	}
	if (need_default_path) {
		c_envp.push_back(default_path_env.data());
	}
	c_envp.push_back(nullptr);

	int pipe_fds[2] = { -1, -1 };
	if (::pipe2(pipe_fds, O_CLOEXEC) != 0) return res;
	UniqueFd read_fd(pipe_fds[0]);
	UniqueFd write_fd(pipe_fds[1]);
	{
		int fl = ::fcntl(read_fd.get(), F_GETFL, 0);
		if (fl >= 0) ::fcntl(read_fd.get(), F_SETFL, fl | O_NONBLOCK);
	}

	const int rfd = read_fd.get();
	const int wfd = write_fd.get();
	const char* exec_p = exec_path.c_str();
	char* const* child_argv = c_args.data();
	char* const* child_envp = c_envp.data();

	pid_t pid = ::fork();
	if (pid < 0) return res;

	if (pid == 0) {
		// Child process: strictly async-signal-safe syscalls only.
		if (rfd != wfd) ::close(rfd);
		if (wfd != STDOUT_FILENO) {
			while (::dup2(wfd, STDOUT_FILENO) < 0 && errno == EINTR) {}
			::close(wfd);
		} else {
			::fcntl(STDOUT_FILENO, F_SETFD, 0);
		}
		int devnull_in = ::open("/dev/null", O_RDONLY);
		if (devnull_in >= 0) {
			if (devnull_in != STDIN_FILENO) {
				while (::dup2(devnull_in, STDIN_FILENO) < 0 && errno == EINTR) {}
				::close(devnull_in);
			}
		}
		int devnull_err = ::open("/dev/null", O_WRONLY);
		if (devnull_err >= 0) {
			if (devnull_err != STDERR_FILENO) {
				while (::dup2(devnull_err, STDERR_FILENO) < 0 && errno == EINTR) {}
				::close(devnull_err);
			}
		}
		::execve(exec_p, child_argv, child_envp);
		::_exit(127);
	}

	write_fd.reset();
	int64_t deadline = now_steady_ms() + timeout_ms;
	char buf[16384];
	while (res.stdout_data.size() < max_bytes) {
		int rem = static_cast<int>(deadline - now_steady_ms());
		if (rem <= 0) {
			res.timed_out = true;
			::kill(pid, SIGKILL);
			break;
		}
		struct pollfd pfd { read_fd.get(), POLLIN, 0 };
		int pr = ::poll(&pfd, 1, rem);
		if (pr < 0) {
			if (errno == EINTR) continue;
			break;
		}
		if (pr == 0) {
			res.timed_out = true;
			::kill(pid, SIGKILL);
			break;
		}
		ssize_t n = ::read(read_fd.get(), buf, sizeof(buf));
		if (n > 0) {
			size_t add = std::min(static_cast<size_t>(n), max_bytes - res.stdout_data.size());
			res.stdout_data.append(buf, add);
		} else if (n == 0) {
			break;
		} else if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) {
			continue;
		} else {
			break;
		}
	}
	read_fd.reset();

	int status = 0;
	bool reaped = false;
	while (true) {
		pid_t wr = ::waitpid(pid, &status, WNOHANG);
		if (wr == pid) {
			reaped = true;
			break;
		}
		if (wr < 0) {
			if (errno == EINTR) continue;
			break;
		}
		int64_t rem = deadline - now_steady_ms();
		if (rem <= 0) {
			res.timed_out = true;
			::kill(pid, SIGKILL);
			while (::waitpid(pid, &status, 0) < 0 && errno == EINTR) {}
			reaped = true;
			break;
		}
		struct timespec ts { 0, std::min<int64_t>(rem, 10) * 1000000LL };
		::nanosleep(&ts, nullptr);
	}
	if (reaped && WIFEXITED(status)) res.exit_code = WEXITSTATUS(status);
	return res;
}

void JsonWriter::write_escaped(std::string_view s) {
	buf_.push_back('"');
	for (unsigned char c : s) {
		switch (c) {
			case '"': buf_.append("\\\""); break;
			case '\\': buf_.append("\\\\"); break;
			case '\b': buf_.append("\\b"); break;
			case '\f': buf_.append("\\f"); break;
			case '\n': buf_.append("\\n"); break;
			case '\r': buf_.append("\\r"); break;
			case '\t': buf_.append("\\t"); break;
			default:
				if (c < 0x20) {
					char hex[7];
					std::snprintf(hex, sizeof(hex), "\\u%04x", c);
					buf_.append(hex);
				} else {
					buf_.push_back(static_cast<char>(c));
				}
		}
	}
	buf_.push_back('"');
}

void JsonWriter::val_f64(double v, int decimals) {
	maybe_comma();
	if (!std::isfinite(v)) {
		buf_.append("null");
	} else {
		if (decimals < 0) decimals = 0;
		if (decimals > 12) decimals = 12;
		char tmp[64];
		int n = 0;
		if (std::fabs(v) >= 1e15) {
			n = std::snprintf(tmp, sizeof(tmp), "%.15g", v);
		} else {
			n = std::snprintf(tmp, sizeof(tmp), "%.*f", decimals, v);
		}
		if (n > 0) {
			size_t len = std::min(static_cast<size_t>(n), sizeof(tmp) - 1);
			buf_.append(tmp, len);
		} else {
			buf_.append("0");
		}
	}
	mark_val();
}

std::string json_escape_string(std::string_view s) {
	JsonWriter w(s.size() + 8);
	w.val_str(s);
	return w.take();
}

static size_t skip_ws(std::string_view s, size_t pos) {
	while (pos < s.size() && (s[pos] == ' ' || s[pos] == '\t' || s[pos] == '\r' || s[pos] == '\n'))
		++pos;
	return pos;
}

static size_t skip_json_string(std::string_view s, size_t pos) {
	if (pos >= s.size() || s[pos] != '"') return pos;
	++pos;
	while (pos < s.size()) {
		if (s[pos] == '\\') {
			pos += 2;
			continue;
		}
		if (s[pos] == '"') return pos + 1;
		++pos;
	}
	return s.size();
}

static size_t skip_json_value(std::string_view s, size_t pos) {
	pos = skip_ws(s, pos);
	if (pos >= s.size()) return pos;
	char c = s[pos];
	if (c == '"') return skip_json_string(s, pos);
	if (c == '{' || c == '[') {
		int depth = 0;
		while (pos < s.size()) {
			if (s[pos] == '"') {
				pos = skip_json_string(s, pos);
				continue;
			}
			if (s[pos] == '{' || s[pos] == '[') ++depth;
			else if (s[pos] == '}' || s[pos] == ']') {
				--depth;
				if (depth <= 0) return pos + 1;
			}
			++pos;
		}
		return s.size();
	}
	while (pos < s.size() && s[pos] != ',' && s[pos] != '}' && s[pos] != ']' &&
		   s[pos] != ' ' && s[pos] != '\t' && s[pos] != '\r' && s[pos] != '\n') {
		++pos;
	}
	return pos;
}

std::optional<std::string> json_extract_raw_field(std::string_view json, std::string_view key) {
	size_t pos = skip_ws(json, 0);
	if (pos >= json.size() || json[pos] != '{') return std::nullopt;
	++pos;
	while (pos < json.size()) {
		pos = skip_ws(json, pos);
		if (pos >= json.size() || json[pos] == '}') break;
		if (json[pos] == ',') { ++pos; continue; }
		if (json[pos] != '"') break;
		size_t kend = skip_json_string(json, pos);
		std::string_view cur_key = json.substr(pos + 1, (kend > pos + 1) ? (kend - pos - 2) : 0);
		pos = skip_ws(json, kend);
		if (pos >= json.size() || json[pos] != ':') break;
		pos = skip_ws(json, pos + 1);
		size_t vend = skip_json_value(json, pos);
		if (cur_key == key) {
			return std::string(trim_sv(json.substr(pos, vend - pos)));
		}
		pos = vend;
	}
	return std::nullopt;
}

std::optional<std::string> json_extract_string_field(std::string_view json, std::string_view key) {
	auto raw = json_extract_raw_field(json, key);
	if (!raw || raw->size() < 2 || raw->front() != '"' || raw->back() != '"') return std::nullopt;
	std::string out;
	out.reserve(raw->size() - 2);
	for (size_t i = 1; i + 1 < raw->size(); ++i) {
		char c = (*raw)[i];
		if (c == '\\' && i + 2 < raw->size()) {
			char n = (*raw)[++i];
			switch (n) {
				case '"': out.push_back('"'); break;
				case '\\': out.push_back('\\'); break;
				case '/': out.push_back('/'); break;
				case 'n': out.push_back('\n'); break;
				case 'r': out.push_back('\r'); break;
				case 't': out.push_back('\t'); break;
				default: out.push_back(n); break;
			}
		} else {
			out.push_back(c);
		}
	}
	return out;
}

std::optional<int64_t> json_extract_int_field(std::string_view json, std::string_view key) {
	auto raw = json_extract_raw_field(json, key);
	if (!raw) return std::nullopt;
	return parse_i64(*raw);
}

} // namespace sm
