#pragma once

#include <cstdint>
#include <cstdio>
#include <cstring>
#include <optional>
#include <string>
#include <string_view>
#include <unistd.h>
#include <vector>

namespace sm {

/// Move-only RAII wrapper for POSIX file descriptors.
class UniqueFd {
public:
	UniqueFd() noexcept = default;
	explicit UniqueFd(int fd) noexcept : fd_(fd) {}
	~UniqueFd() noexcept { reset(); }

	UniqueFd(const UniqueFd&) = delete;
	UniqueFd& operator=(const UniqueFd&) = delete;

	UniqueFd(UniqueFd&& other) noexcept : fd_(other.fd_) { other.fd_ = -1; }
	UniqueFd& operator=(UniqueFd&& other) noexcept {
		if (this != &other) {
			reset();
			fd_ = other.fd_;
			other.fd_ = -1;
		}
		return *this;
	}

	void reset(int new_fd = -1) noexcept {
		if (fd_ >= 0) ::close(fd_);
		fd_ = new_fd;
	}

	[[nodiscard]] int get() const noexcept { return fd_; }
	[[nodiscard]] int release() noexcept {
		int out = fd_;
		fd_ = -1;
		return out;
	}
	[[nodiscard]] explicit operator bool() const noexcept { return fd_ >= 0; }

private:
	int fd_ = -1;
};

int64_t now_wall_ms() noexcept;
int64_t now_steady_ms() noexcept;
int64_t now_steady_us() noexcept;

/// Poll a single fd for events, retrying EINTR while preserving remaining timeout_ms.
int poll_fd_eintr(int fd, short events, int timeout_ms, short* revents_out = nullptr) noexcept;
bool has_crlf_or_nul(std::string_view sv) noexcept;

std::string_view trim_sv(std::string_view sv) noexcept;
std::string to_lower_ascii(std::string_view sv);
bool read_file_to_string(const char* path, std::string& out, size_t max_bytes = 4 * 1024 * 1024);
std::string read_trimmed_file(const char* path);
inline std::optional<std::string> read_file_to_string(const std::string& path, size_t max_bytes = 4 * 1024 * 1024) {
	std::string out;
	if (!read_file_to_string(path.c_str(), out, max_bytes)) return std::nullopt;
	return out;
}
inline std::optional<std::string> read_trimmed_opt(const std::string& path) {
	std::string out = read_trimmed_file(path.c_str());
	if (out.empty()) return std::nullopt;
	return out;
}

std::optional<uint64_t> parse_u64(std::string_view sv) noexcept;
std::optional<int64_t> parse_i64(std::string_view sv) noexcept;
std::optional<double> parse_f64(std::string_view sv) noexcept;

bool is_valid_ipv4(std::string_view sv) noexcept;
bool is_valid_ipv6(std::string_view sv) noexcept;
bool is_valid_ip(std::string_view sv) noexcept;
bool is_private_or_local_ip(std::string_view ip) noexcept;
bool is_fake_ip_cidr(std::string_view ip, std::string_view cidr) noexcept;
std::string normalize_ip(std::string_view ip);

struct HttpLocalResponse {
	int status = 0;
	std::string body;
	bool ok() const noexcept { return status >= 200 && status < 300; }
};

/// Numeric-IP-only non-blocking HTTP/1.1 GET (never triggers glibc NSS dlopen).
HttpLocalResponse http_local_request(std::string_view host_ip, uint16_t port, std::string_view method,
	std::string_view path, std::string_view bearer_token, std::string_view json_body, int timeout_ms);

struct CmdResult {
	int exit_code = -1;
	bool timed_out = false;
	std::string stdout_data;
};

/// Execute a binary directly without shell interpolation, enforcing timeout_ms.
CmdResult run_exec_capture(const std::vector<std::string>& argv, int timeout_ms, size_t max_bytes = 2 * 1024 * 1024);

/// Fast lightweight JSON builder writing into a preallocated buffer.
class JsonWriter {
public:
	explicit JsonWriter(size_t reserve_bytes = 8192) { buf_.reserve(reserve_bytes); }

	void begin_obj() { maybe_comma(); buf_.push_back('{'); need_comma_.push_back(false); }
	void end_obj() { buf_.push_back('}'); need_comma_.pop_back(); if (!need_comma_.empty()) need_comma_.back() = true; }
	void begin_arr() { maybe_comma(); buf_.push_back('['); need_comma_.push_back(false); }
	void end_arr() { buf_.push_back(']'); need_comma_.pop_back(); if (!need_comma_.empty()) need_comma_.back() = true; }

	void key(std::string_view k) {
		maybe_comma();
		write_escaped(k);
		buf_.push_back(':');
		if (!need_comma_.empty()) need_comma_.back() = false;
	}

	void val_null() { maybe_comma(); buf_.append("null"); mark_val(); }
	void val_bool(bool v) { maybe_comma(); buf_.append(v ? "true" : "false"); mark_val(); }
	void val_i64(int64_t v) {
		maybe_comma();
		char tmp[32];
		int n = std::snprintf(tmp, sizeof(tmp), "%lld", static_cast<long long>(v));
		if (n > 0) buf_.append(tmp, static_cast<size_t>(n));
		mark_val();
	}
	void val_u64(uint64_t v) {
		maybe_comma();
		char tmp[32];
		int n = std::snprintf(tmp, sizeof(tmp), "%llu", static_cast<unsigned long long>(v));
		if (n > 0) buf_.append(tmp, static_cast<size_t>(n));
		mark_val();
	}
	void val_f64(double v, int decimals = 2);
	void val_str(std::string_view s) { maybe_comma(); write_escaped(s); mark_val(); }
	void val_raw(std::string_view raw) { maybe_comma(); buf_.append(raw.empty() ? "null" : raw); mark_val(); }

	void kv_str(std::string_view k, std::string_view v) { key(k); val_str(v); }
	void kv_null(std::string_view k) { key(k); val_null(); }
	void kv_bool(std::string_view k, bool v) { key(k); val_bool(v); }
	void kv_i64(std::string_view k, int64_t v) { key(k); val_i64(v); }
	void kv_u64(std::string_view k, uint64_t v) { key(k); val_u64(v); }
	void kv_f64(std::string_view k, double v, int decimals = 2) { key(k); val_f64(v, decimals); }
	void kv_raw(std::string_view k, std::string_view raw) { key(k); val_raw(raw); }

	// Convenience aliases
	void begin_object() { begin_obj(); }
	void end_object() { end_obj(); }
	void begin_array() { begin_arr(); }
	void end_array() { end_arr(); }
	void value_string(std::string_view s) { val_str(s); }
	void value_double(double v, int d = 2) { val_f64(v, d); }
	void kv_string(std::string_view k, std::string_view v) { kv_str(k, v); }
	void kv_int(std::string_view k, int64_t v) { kv_i64(k, v); }
	void kv_uint(std::string_view k, uint64_t v) { kv_u64(k, v); }
	void kv_double(std::string_view k, double v, int d = 2) { kv_f64(k, v, d); }

	std::string take() {
		std::string out;
		out.swap(buf_);
		need_comma_.clear();
		return out;
	}
	std::string_view view() const noexcept { return buf_; }

private:
	std::string buf_;
	std::vector<bool> need_comma_;

	void maybe_comma() {
		if (!need_comma_.empty() && need_comma_.back())
			buf_.push_back(',');
	}
	void mark_val() {
		if (!need_comma_.empty()) need_comma_.back() = true;
	}
	void write_escaped(std::string_view s);
};

std::string json_escape_string(std::string_view s);

/// Extract a top-level string/number/bool/object field from JSON text cleanly.
std::optional<std::string> json_extract_raw_field(std::string_view json, std::string_view key);
std::optional<std::string> json_extract_string_field(std::string_view json, std::string_view key);
std::optional<int64_t> json_extract_int_field(std::string_view json, std::string_view key);

} // namespace sm
