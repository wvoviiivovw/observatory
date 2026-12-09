#include "proxy_api.hpp"

#include <arpa/inet.h>
#include <netdb.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include <algorithm>
#include <cctype>
#include <cerrno>
#include <charconv>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <map>
#include <thread>
#include <unordered_map>
#include <unordered_set>
#include <utility>

namespace sm {

namespace {

std::string to_upper_ascii(std::string_view sv) {
	std::string out(sv);
	for (char& ch : out) {
		if (ch >= 'a' && ch <= 'z') {
			ch = static_cast<char>(ch - 'a' + 'A');
		}
	}
	return out;
}

bool has_ctrl_chars(std::string_view sv) noexcept {
	for (unsigned char c : sv) {
		if (c < 0x20 || c == 0x7F) return true;
	}
	return false;
}

bool has_ctrl_or_ws(std::string_view sv) noexcept {
	for (unsigned char c : sv) {
		if (c <= 0x20 || c == 0x7F) return true;
	}
	return false;
}

std::string_view unquote_sv(std::string_view s) noexcept {
	if (s.size() >= 2 && ((s.front() == '\'' && s.back() == '\'') ||
	                      (s.front() == '"' && s.back() == '"'))) {
		return s.substr(1, s.size() - 2);
	}
	return s;
}

std::string_view strip_uci_comment(std::string_view raw) noexcept {
	bool in_squote = false;
	bool in_dquote = false;
	for (size_t i = 0; i < raw.size(); ++i) {
		char c = raw[i];
		if (c == '\\' && in_dquote && i + 1 < raw.size()) {
			++i;
			continue;
		}
		if (c == '\'' && !in_dquote) {
			in_squote = !in_squote;
		} else if (c == '"' && !in_squote) {
			in_dquote = !in_dquote;
		} else if (c == '#' && !in_squote && !in_dquote) {
			return raw.substr(0, i);
		}
	}
	return raw;
}

bool is_valid_hostname_chars(std::string_view h) noexcept {
	if (h.empty() || h.size() > 253) return false;
	for (unsigned char c : h) {
		if (!(std::isalnum(c) || c == '.' || c == '-' || c == '_')) return false;
	}
	return true;
}

bool parse_clash_url(std::string_view raw, std::string& host_out, uint16_t& port_out) {
	raw = trim_sv(raw);
	if (raw.empty() || raw.size() > 512 || has_ctrl_or_ws(raw)) return false;

	std::string low_prefix = to_lower_ascii(raw.substr(0, std::min<size_t>(raw.size(), 8)));
	if (low_prefix.rfind("http://", 0) == 0) {
		raw.remove_prefix(7);
	} else if (low_prefix.rfind("https://", 0) == 0) {
		// Plaintext socket client cannot speak TLS; reject https:// rather than silently downgrading.
		return false;
	} else if (raw.find("://") != std::string_view::npos) {
		return false;
	}

	size_t slash = raw.find('/');
	if (slash != std::string_view::npos) raw = raw.substr(0, slash);
	raw = trim_sv(raw);
	if (raw.empty() || raw.find('@') != std::string_view::npos) return false;

	std::string h;
	std::string p;
	if (raw.front() == '[') {
		size_t rb = raw.find(']');
		if (rb == std::string_view::npos || rb <= 1) return false;
		h = std::string(raw.substr(1, rb - 1));
		if (rb + 1 < raw.size()) {
			if (raw[rb + 1] != ':') return false;
			p = std::string(raw.substr(rb + 2));
			if (p.empty()) return false;
		}
	} else {
		size_t first_col = raw.find(':');
		size_t last_col = raw.rfind(':');
		if (first_col != std::string_view::npos && first_col == last_col) {
			h = std::string(raw.substr(0, last_col));
			p = std::string(raw.substr(last_col + 1));
			if (p.empty()) return false;
		} else {
			h = std::string(raw);
		}
	}

	if (h.empty() || h == "0.0.0.0" || h == "*" || h == "::") h = "127.0.0.1";
	if (!is_valid_ip(h) && !is_valid_hostname_chars(h)) return false;

	uint16_t port = 9090;
	if (!p.empty()) {
		auto pv = parse_u64(p);
		if (!pv || *pv == 0 || *pv > 65535) return false;
		port = static_cast<uint16_t>(*pv);
	}
	host_out = is_valid_ip(h) ? normalize_ip(h) : h;
	port_out = port;
	return true;
}

// ============================================================================
// Lightweight self-contained JSON parser (handles nested objects/arrays & \uXXXX)
// ============================================================================

struct JsonVal {
	enum class Kind { Null, Bool, Int, Double, String, Array, Object };

	Kind kind{Kind::Null};
	bool b_val{false};
	int64_t i_val{0};
	double d_val{0.0};
	std::string s_val;
	std::vector<JsonVal> arr;
	std::vector<std::pair<std::string, JsonVal>> obj;

	const JsonVal* get(std::string_view k) const noexcept {
		if (kind != Kind::Object) return nullptr;
		for (const auto& kv : obj) {
			if (kv.first == k) return &kv.second;
		}
		return nullptr;
	}

	const JsonVal* get_any(std::initializer_list<std::string_view> ks) const noexcept {
		for (std::string_view k : ks) {
			if (const JsonVal* v = get(k)) return v;
		}
		return nullptr;
	}

	std::string as_str(std::string_view def = {}) const {
		if (kind == Kind::String) return s_val;
		if (kind == Kind::Int) return std::to_string(i_val);
		if (kind == Kind::Bool) return b_val ? "true" : "false";
		return std::string(def);
	}

	int64_t as_i64(int64_t def = 0) const noexcept {
		if (kind == Kind::Int) return i_val;
		if (kind == Kind::Double && std::isfinite(d_val)) return static_cast<int64_t>(d_val);
		if (kind == Kind::String) {
			if (auto v = parse_i64(s_val)) return *v;
		}
		return def;
	}

	uint64_t as_u64(uint64_t def = 0) const noexcept {
		int64_t v = as_i64(-1);
		if (v < 0) return def;
		return static_cast<uint64_t>(v);
	}

	double as_f64(double def = 0.0) const noexcept {
		if (kind == Kind::Int) return static_cast<double>(i_val);
		if (kind == Kind::Double && std::isfinite(d_val)) return d_val;
		if (kind == Kind::String) {
			if (auto v = parse_f64(s_val)) return *v;
		}
		return def;
	}

	bool as_bool(bool def = false) const noexcept {
		if (kind == Kind::Bool) return b_val;
		if (kind == Kind::Int) return i_val != 0;
		return def;
	}
};

class JsonParser {
public:
	explicit JsonParser(std::string_view sv) noexcept : sv_(sv) {}

	bool parse(JsonVal& out) {
		skip_ws();
		if (!parse_val(out, 0)) return false;
		skip_ws();
		return pos_ == sv_.size();
	}

private:
	std::string_view sv_;
	size_t pos_{0};
	static constexpr int kMaxDepth = 32;

	void skip_ws() noexcept {
		while (pos_ < sv_.size()) {
			char c = sv_[pos_];
			if (c == ' ' || c == '\t' || c == '\r' || c == '\n') ++pos_;
			else break;
		}
	}

	bool parse_hex4(uint32_t& code_out) noexcept {
		if (pos_ + 4 > sv_.size()) return false;
		uint32_t v = 0;
		for (int i = 0; i < 4; ++i) {
			char c = sv_[pos_ + static_cast<size_t>(i)];
			uint32_t d = 0;
			if (c >= '0' && c <= '9') d = static_cast<uint32_t>(c - '0');
			else if (c >= 'a' && c <= 'f') d = static_cast<uint32_t>(c - 'a' + 10);
			else if (c >= 'A' && c <= 'F') d = static_cast<uint32_t>(c - 'A' + 10);
			else return false;
			v = (v << 4) | d;
		}
		pos_ += 4;
		code_out = v;
		return true;
	}

	static void append_utf8(std::string& out, uint32_t cp) {
		if (cp <= 0x7Fu) {
			out.push_back(static_cast<char>(cp));
		} else if (cp <= 0x7FFu) {
			out.push_back(static_cast<char>(0xC0u | (cp >> 6)));
			out.push_back(static_cast<char>(0x80u | (cp & 0x3Fu)));
		} else if (cp <= 0xFFFFu) {
			out.push_back(static_cast<char>(0xE0u | (cp >> 12)));
			out.push_back(static_cast<char>(0x80u | ((cp >> 6) & 0x3Fu)));
			out.push_back(static_cast<char>(0x80u | (cp & 0x3Fu)));
		} else if (cp <= 0x10FFFFu) {
			out.push_back(static_cast<char>(0xF0u | (cp >> 18)));
			out.push_back(static_cast<char>(0x80u | ((cp >> 12) & 0x3Fu)));
			out.push_back(static_cast<char>(0x80u | ((cp >> 6) & 0x3Fu)));
			out.push_back(static_cast<char>(0x80u | (cp & 0x3Fu)));
		}
	}

	bool parse_string(std::string& out) {
		if (pos_ >= sv_.size() || sv_[pos_] != '"') return false;
		++pos_;
		out.clear();
		while (pos_ < sv_.size()) {
			char c = sv_[pos_++];
			if (c == '"') return true;
			if (c == '\\') {
				if (pos_ >= sv_.size()) return false;
				char esc = sv_[pos_++];
				switch (esc) {
					case '"': out.push_back('"'); break;
					case '\\': out.push_back('\\'); break;
					case '/': out.push_back('/'); break;
					case 'b': out.push_back('\b'); break;
					case 'f': out.push_back('\f'); break;
					case 'n': out.push_back('\n'); break;
					case 'r': out.push_back('\r'); break;
					case 't': out.push_back('\t'); break;
					case 'u': {
						uint32_t cp = 0;
						if (!parse_hex4(cp)) return false;
						if (cp >= 0xD800u && cp <= 0xDBFFu &&
						    pos_ + 2 <= sv_.size() && sv_[pos_] == '\\' && sv_[pos_ + 1] == 'u') {
							size_t saved = pos_;
							pos_ += 2;
							uint32_t low = 0;
							if (parse_hex4(low) && low >= 0xDC00u && low <= 0xDFFFu) {
								cp = 0x10000u + (((cp - 0xD800u) << 10) | (low - 0xDC00u));
							} else {
								pos_ = saved;
							}
						}
						append_utf8(out, cp);
						break;
					}
					default:
						out.push_back(esc);
						break;
				}
			} else {
				out.push_back(c);
			}
		}
		return false;
	}

	bool parse_number(JsonVal& out) {
		size_t start = pos_;
		if (pos_ < sv_.size() && sv_[pos_] == '-') ++pos_;
		if (pos_ >= sv_.size() || !std::isdigit(static_cast<unsigned char>(sv_[pos_]))) return false;
		while (pos_ < sv_.size() && std::isdigit(static_cast<unsigned char>(sv_[pos_]))) ++pos_;
		bool is_float = false;
		if (pos_ < sv_.size() && sv_[pos_] == '.') {
			is_float = true;
			++pos_;
			if (pos_ >= sv_.size() || !std::isdigit(static_cast<unsigned char>(sv_[pos_]))) return false;
			while (pos_ < sv_.size() && std::isdigit(static_cast<unsigned char>(sv_[pos_]))) ++pos_;
		}
		if (pos_ < sv_.size() && (sv_[pos_] == 'e' || sv_[pos_] == 'E')) {
			is_float = true;
			++pos_;
			if (pos_ < sv_.size() && (sv_[pos_] == '+' || sv_[pos_] == '-')) ++pos_;
			if (pos_ >= sv_.size() || !std::isdigit(static_cast<unsigned char>(sv_[pos_]))) return false;
			while (pos_ < sv_.size() && std::isdigit(static_cast<unsigned char>(sv_[pos_]))) ++pos_;
		}
		std::string_view num_sv = sv_.substr(start, pos_ - start);
		if (!is_float) {
			if (auto iv = parse_i64(num_sv)) {
				out.kind = JsonVal::Kind::Int;
				out.i_val = *iv;
				return true;
			}
		}
		if (auto dv = parse_f64(num_sv)) {
			out.kind = JsonVal::Kind::Double;
			out.d_val = *dv;
			return true;
		}
		return false;
	}

	bool parse_val(JsonVal& out, int depth) {
		if (depth > kMaxDepth) return false;
		skip_ws();
		if (pos_ >= sv_.size()) return false;
		char c = sv_[pos_];
		if (c == '"') {
			out.kind = JsonVal::Kind::String;
			return parse_string(out.s_val);
		}
		if (c == '{') {
			out.kind = JsonVal::Kind::Object;
			++pos_;
			skip_ws();
			if (pos_ < sv_.size() && sv_[pos_] == '}') {
				++pos_;
				return true;
			}
			while (pos_ < sv_.size()) {
				skip_ws();
				std::string key;
				if (!parse_string(key)) return false;
				skip_ws();
				if (pos_ >= sv_.size() || sv_[pos_] != ':') return false;
				++pos_;
				JsonVal v;
				if (!parse_val(v, depth + 1)) return false;
				out.obj.emplace_back(std::move(key), std::move(v));
				skip_ws();
				if (pos_ >= sv_.size()) return false;
				if (sv_[pos_] == '}') {
					++pos_;
					return true;
				}
				if (sv_[pos_] != ',') return false;
				++pos_;
			}
			return false;
		}
		if (c == '[') {
			out.kind = JsonVal::Kind::Array;
			++pos_;
			skip_ws();
			if (pos_ < sv_.size() && sv_[pos_] == ']') {
				++pos_;
				return true;
			}
			while (pos_ < sv_.size()) {
				JsonVal v;
				if (!parse_val(v, depth + 1)) return false;
				out.arr.push_back(std::move(v));
				skip_ws();
				if (pos_ >= sv_.size()) return false;
				if (sv_[pos_] == ']') {
					++pos_;
					return true;
				}
				if (sv_[pos_] != ',') return false;
				++pos_;
			}
			return false;
		}
		if (sv_.substr(pos_, 4) == "true") {
			pos_ += 4;
			out.kind = JsonVal::Kind::Bool;
			out.b_val = true;
			return true;
		}
		if (sv_.substr(pos_, 5) == "false") {
			pos_ += 5;
			out.kind = JsonVal::Kind::Bool;
			out.b_val = false;
			return true;
		}
		if (sv_.substr(pos_, 4) == "null") {
			pos_ += 4;
			out.kind = JsonVal::Kind::Null;
			return true;
		}
		if (c == '-' || std::isdigit(static_cast<unsigned char>(c))) {
			return parse_number(out);
		}
		return false;
	}
};

bool parse_json(std::string_view sv, JsonVal& out) {
	JsonParser p(sv);
	return p.parse(out);
}

bool parse_connections_live_fast(std::string_view body, uint64_t& dl_tot, uint64_t& ul_tot, uint64_t& active_conns) {
	dl_tot = 0;
	ul_tot = 0;
	active_conns = 0;
	size_t i = 0;
	auto skip_ws = [&]() {
		while (i < body.size()) {
			char c = body[i];
			if (c == ' ' || c == '\t' || c == '\r' || c == '\n') ++i;
			else break;
		}
	};
	skip_ws();
	if (i >= body.size() || body[i] != '{') return false;

	int brace_depth = 0;
	int bracket_depth = 0;
	bool in_connections_arr = false;
	bool saw_dl = false;
	bool saw_ul = false;
	bool saw_conns = false;

	while (i < body.size()) {
		char c = body[i];
		if (c == '"') {
			size_t str_start = i + 1;
			bool has_escape = false;
			++i;
			while (i < body.size()) {
				char sc = body[i++];
				if (sc == '\\') {
					has_escape = true;
					if (i < body.size()) ++i;
				} else if (sc == '"') {
					break;
				}
			}
			size_t str_end = (i > 0 && body[i - 1] == '"') ? (i - 1) : body.size();
			if (!has_escape && brace_depth == 1 && bracket_depth == 0) {
				std::string_view key = body.substr(str_start, str_end - str_start);
				size_t save = i;
				skip_ws();
				if (i < body.size() && body[i] == ':') {
					++i;
					skip_ws();
					if (key == "downloadTotal") {
						size_t n0 = i;
						while (i < body.size() && std::isdigit(static_cast<unsigned char>(body[i]))) ++i;
						if (i > n0) {
							if (auto v = parse_u64(body.substr(n0, i - n0))) {
								dl_tot = *v;
								saw_dl = true;
								continue;
							}
						}
						return false;
					} else if (key == "uploadTotal") {
						size_t n0 = i;
						while (i < body.size() && std::isdigit(static_cast<unsigned char>(body[i]))) ++i;
						if (i > n0) {
							if (auto v = parse_u64(body.substr(n0, i - n0))) {
								ul_tot = *v;
								saw_ul = true;
								continue;
							}
						}
						return false;
					} else if (key == "connections") {
						if (i < body.size() && body[i] == '[') {
							in_connections_arr = true;
							bracket_depth = 1;
							saw_conns = true;
							++i;
							continue;
						} else if (body.substr(i).starts_with("null")) {
							active_conns = 0;
							saw_conns = true;
							i += 4;
							continue;
						}
						return false;
					} else {
						continue;
					}
				} else {
					i = save;
				}
			}
			continue;
		}
		if (c == '{') {
			++brace_depth;
			if (in_connections_arr && bracket_depth == 1 && brace_depth == 2) {
				++active_conns;
			}
		} else if (c == '}') {
			if (brace_depth > 0) --brace_depth;
		} else if (c == '[') {
			++bracket_depth;
		} else if (c == ']') {
			if (in_connections_arr && brace_depth == 1 && bracket_depth == 1) {
				in_connections_arr = false;
			}
			if (bracket_depth > 0) --bracket_depth;
		}
		++i;
	}
	return saw_dl && saw_ul && saw_conns;
}

// ============================================================================
// Discovery & local hostname HTTP helpers
// ============================================================================

std::string lookup_etc_hosts(std::string_view hostname) {
	auto raw = read_file_to_string("/etc/hosts", 65536);
	if (!raw) return {};
	std::string target_lc = to_lower_ascii(hostname);
	size_t pos = 0;
	while (pos < raw->size()) {
		size_t eol = raw->find('\n', pos);
		if (eol == std::string::npos) eol = raw->size();
		std::string_view line = std::string_view(*raw).substr(pos, eol - pos);
		pos = eol + 1;
		size_t hash = line.find('#');
		if (hash != std::string_view::npos) line = line.substr(0, hash);
		line = trim_sv(line);
		if (line.empty()) continue;

		size_t p = 0;
		auto next_tok = [&]() -> std::string_view {
			while (p < line.size() && (line[p] == ' ' || line[p] == '\t')) ++p;
			if (p >= line.size()) return {};
			size_t q = p;
			while (q < line.size() && line[q] != ' ' && line[q] != '\t') ++q;
			std::string_view tok = line.substr(p, q - p);
			p = q;
			return tok;
		};
		std::string_view ip = next_tok();
		if (ip.empty() || !is_valid_ip(ip)) continue;
		while (true) {
			std::string_view alias = next_tok();
			if (alias.empty()) break;
			if (to_lower_ascii(alias) == target_lc) return normalize_ip(ip);
		}
	}
	return {};
}

bool parse_hex_u32_tok(std::string_view sv, uint32_t& out) noexcept {
	if (sv.size() != 8) return false;
	uint32_t v = 0;
	auto [ptr, ec] = std::from_chars(sv.data(), sv.data() + sv.size(), v, 16);
	if (ec != std::errc{} || ptr != sv.data() + sv.size()) return false;
	out = v;
	return true;
}

std::string decode_proc_tcp_ip(std::string_view hex_ip, bool is_v6) {
	if (!is_v6) {
		uint32_t addr_be = 0;
		if (!parse_hex_u32_tok(hex_ip, addr_be)) return {};
		if (addr_be == 0) return "127.0.0.1";
		struct in_addr a4 {};
		a4.s_addr = addr_be;
		char buf[INET_ADDRSTRLEN]{};
		if (!::inet_ntop(AF_INET, &a4, buf, sizeof(buf))) return {};
		return std::string(buf);
	}

	if (hex_ip.size() != 32) return {};
	uint32_t words[4]{};
	for (int i = 0; i < 4; ++i) {
		if (!parse_hex_u32_tok(hex_ip.substr(static_cast<size_t>(i * 8), 8), words[i])) return {};
	}
	struct in6_addr a6 {};
	std::memcpy(&a6, words, sizeof(a6));
	if (IN6_IS_ADDR_UNSPECIFIED(&a6)) return "127.0.0.1";
	if (IN6_IS_ADDR_V4MAPPED(&a6)) {
		struct in_addr a4 {};
		std::memcpy(&a4.s_addr, &a6.s6_addr[12], 4);
		if (a4.s_addr == 0) return "127.0.0.1";
		char buf4[INET_ADDRSTRLEN]{};
		if (!::inet_ntop(AF_INET, &a4, buf4, sizeof(buf4))) return {};
		return std::string(buf4);
	}
	char buf6[INET6_ADDRSTRLEN]{};
	if (!::inet_ntop(AF_INET6, &a6, buf6, sizeof(buf6))) return {};
	return std::string(buf6);
}

std::vector<std::string> get_listening_hosts_for_port(uint16_t target_port) {
	std::vector<std::string> hosts;
	if (target_port == 0) return hosts;

	auto add_host = [&](std::string h) {
		if (h.empty()) return;
		if (std::find(hosts.begin(), hosts.end(), h) == hosts.end()) {
			hosts.push_back(std::move(h));
		}
	};

	struct ProcSource {
		const char* path;
		bool is_v6;
	};
	for (const ProcSource src : {ProcSource{"/proc/net/tcp", false}, ProcSource{"/proc/net/tcp6", true}}) {
		auto raw = read_file_to_string(src.path, 262144);
		if (!raw) continue;
		size_t pos = 0;
		bool first = true;
		while (pos < raw->size()) {
			size_t eol = raw->find('\n', pos);
			if (eol == std::string::npos) eol = raw->size();
			std::string_view line = trim_sv(std::string_view(*raw).substr(pos, eol - pos));
			pos = eol + 1;
			if (first) { first = false; continue; }
			if (line.empty()) continue;

			// Cols: sl local_address rem_address st ...
			size_t p = 0;
			auto next_tok = [&]() -> std::string_view {
				while (p < line.size() && (line[p] == ' ' || line[p] == '\t')) ++p;
				if (p >= line.size()) return {};
				size_t q = p;
				while (q < line.size() && line[q] != ' ' && line[q] != '\t') ++q;
				std::string_view t = line.substr(p, q - p);
				p = q;
				return t;
			};
			(void)next_tok();
			std::string_view local_addr = next_tok();
			(void)next_tok();
			std::string_view st = next_tok();
			if (st != "0A" && st != "0a") continue;
			size_t col = local_addr.find(':');
			if (col == std::string_view::npos) continue;
			unsigned long lp = 0;
			auto hex_port = local_addr.substr(col + 1);
			auto [ptr, ec] = std::from_chars(hex_port.data(), hex_port.data() + hex_port.size(), lp, 16);
			if (ec == std::errc{} && ptr == hex_port.data() + hex_port.size() && lp == target_port) {
				add_host(decode_proc_tcp_ip(local_addr.substr(0, col), src.is_v6));
			}
		}
	}

	auto rank = [](std::string_view h) -> int {
		if (h == "127.0.0.1") return 0;
		if (h.find(':') == std::string_view::npos) return 1;
		if (h == "::1") return 2;
		return 3;
	};
	std::stable_sort(hosts.begin(), hosts.end(), [&](const std::string& a, const std::string& b) {
		return rank(a) < rank(b);
	});
	return hosts;
}

bool find_listening_endpoint_proc(std::initializer_list<uint16_t> ports,
                                  std::string& host_out,
                                  uint16_t& port_out) {
	for (uint16_t port : ports) {
		auto hosts = get_listening_hosts_for_port(port);
		if (!hosts.empty()) {
			host_out = std::move(hosts.front());
			port_out = port;
			return true;
		}
	}
	return false;
}

std::string extract_uci_opt_val(std::string_view line, std::string_view& key_out) {
	std::string_view clean = trim_sv(strip_uci_comment(line));
	if (!clean.starts_with("option") || clean.size() <= 6 ||
	    (clean[6] != ' ' && clean[6] != '\t')) {
		key_out = {};
		return {};
	}
	std::string_view rest = trim_sv(clean.substr(6));
	size_t sp = rest.find_first_of(" \t");
	if (sp == std::string_view::npos) {
		key_out = {};
		return {};
	}
	key_out = unquote_sv(trim_sv(rest.substr(0, sp)));
	return std::string(unquote_sv(trim_sv(rest.substr(sp + 1))));
}

bool extract_clash_from_json_cfg(std::string_view raw, std::string& host_out,
                                 uint16_t& port_out, std::string& secret_out) {
	JsonVal root;
	if (!parse_json(raw, root) || root.kind != JsonVal::Kind::Object) return false;

	const JsonVal* ca = nullptr;
	if (const JsonVal* exp = root.get("experimental")) {
		ca = exp->get_any({"clash_api", "clash-api"});
	}
	if (!ca) ca = root.get_any({"clash_api", "clash-api"});

	std::string ctrl;
	std::string sec;
	if (ca && ca->kind == JsonVal::Kind::Object) {
		if (const JsonVal* v = ca->get_any({"external_controller", "external-controller"})) {
			ctrl = v->as_str();
		}
		if (const JsonVal* s = ca->get("secret")) {
			sec = s->as_str();
		}
	}
	if (ctrl.empty()) {
		if (const JsonVal* v = root.get_any({"external_controller", "external-controller"})) {
			ctrl = v->as_str();
		}
	}
	if (!ca && sec.empty()) {
		if (const JsonVal* s = root.get("secret")) {
			sec = s->as_str();
		}
	}
	if (!ctrl.empty() && parse_clash_url(ctrl, host_out, port_out)) {
		if (!sec.empty()) secret_out = sec;
		return true;
	}
	return false;
}

std::string decode_chunked_body(std::string_view body_raw) {
	std::string decoded;
	size_t pos = 0;
	while (pos < body_raw.size()) {
		size_t line_end = body_raw.find("\r\n", pos);
		if (line_end == std::string_view::npos) break;
		std::string len_str(body_raw.substr(pos, line_end - pos));
		size_t semi = len_str.find(';');
		if (semi != std::string::npos) len_str.resize(semi);
		unsigned long chunk_len = std::strtoul(len_str.c_str(), nullptr, 16);
		pos = line_end + 2;
		if (chunk_len == 0) break;
		size_t avail = std::min(static_cast<size_t>(chunk_len), body_raw.size() - pos);
		decoded.append(body_raw.data() + pos, avail);
		pos += avail;
		if (pos + 2 <= body_raw.size() && body_raw[pos] == '\r' && body_raw[pos + 1] == '\n') {
			pos += 2;
		}
	}
	return decoded;
}

HttpLocalResponse http_hostname_request(std::string_view host, uint16_t port, std::string_view method,
                                        std::string_view path, std::string_view bearer_token,
                                        std::string_view json_body, int timeout_ms) {
	HttpLocalResponse resp;
	if (host.empty() || port == 0) return resp;
	if (has_crlf_or_nul(bearer_token) || has_crlf_or_nul(method) || has_crlf_or_nul(path) || has_crlf_or_nul(host)) {
		return resp;
	}

	struct addrinfo hints {};
	hints.ai_family = AF_UNSPEC;
	hints.ai_socktype = SOCK_STREAM;
	struct addrinfo* res = nullptr;
	std::string host_s(host);
	std::string port_s = std::to_string(port);
	if (::getaddrinfo(host_s.c_str(), port_s.c_str(), &hints, &res) != 0 || !res) {
		return resp;
	}

	UniqueFd fd;
	const int64_t deadline = now_steady_ms() + timeout_ms;
	bool connected = false;
	for (struct addrinfo* p = res; p != nullptr; p = p->ai_next) {
		int rem = static_cast<int>(deadline - now_steady_ms());
		if (rem <= 0) break;
		UniqueFd cand(::socket(p->ai_family, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, p->ai_protocol));
		if (!cand) continue;
		int rc = ::connect(cand.get(), p->ai_addr, p->ai_addrlen);
		if (rc == 0) {
			fd = std::move(cand);
			connected = true;
			break;
		}
		if (errno != EINPROGRESS) continue;
		if (poll_fd_eintr(cand.get(), POLLOUT, rem) <= 0) continue;
		int so_err = 0;
		socklen_t elen = sizeof(so_err);
		if (::getsockopt(cand.get(), SOL_SOCKET, SO_ERROR, &so_err, &elen) == 0 && so_err == 0) {
			fd = std::move(cand);
			connected = true;
			break;
		}
	}
	::freeaddrinfo(res);
	if (!connected || !fd) return resp;

	std::string req;
	req.reserve(256 + json_body.size());
	req.append(method);
	req.push_back(' ');
	req.append(path.empty() ? "/" : path);
	req.append(" HTTP/1.1\r\nHost: ");
	req.append(host);
	req.push_back(':');
	req.append(port_s);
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
		if (poll_fd_eintr(fd.get(), POLLIN, rem) <= 0) break;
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
		if (auto st = parse_i64(hdr.substr(sp1 + 1, 3))) resp.status = static_cast<int>(*st);
	}
	std::string body_raw = raw.substr(hdr_end + 4);
	std::string low_hdr = to_lower_ascii(hdr);
	if (low_hdr.find("transfer-encoding: chunked") != std::string::npos) {
		resp.body = decode_chunked_body(body_raw);
	} else {
		resp.body = std::move(body_raw);
	}
	return resp;
}

std::string format_http_error(const HttpLocalResponse& r) {
	if (r.status == 0) return "Clash API unreachable";
	if (r.status == 401 || r.status == 403) {
		return "HTTP " + std::to_string(r.status) + " unauthorized (check Clash API Secret)";
	}
	JsonVal j;
	if (!r.body.empty() && parse_json(r.body, j)) {
		if (const JsonVal* m = j.get("message")) {
			std::string ms = m->as_str();
			if (!ms.empty()) return ms;
		}
		if (const JsonVal* e = j.get("error")) {
			std::string es = e->as_str();
			if (!es.empty()) return es;
		}
	}
	return "HTTP " + std::to_string(r.status);
}

std::string normalize_log_level(std::string_view lvl) {
	std::string low = to_lower_ascii(trim_sv(lvl));
	if (low == "warn") return "warning";
	if (low == "err") return "error";
	if (low == "debug" || low == "info" || low == "warning" || low == "error") return low;
	return "info";
}

int level_severity_rank(std::string_view lvl) noexcept {
	if (lvl == "debug") return 0;
	if (lvl == "info") return 1;
	if (lvl == "warning") return 2;
	if (lvl == "error") return 3;
	return 1;
}

std::string current_hhmmss() {
	std::time_t t = std::time(nullptr);
	struct tm tm_buf {};
	::localtime_r(&t, &tm_buf);
	char buf[16]{};
	std::snprintf(buf, sizeof(buf), "%02d:%02d:%02d", tm_buf.tm_hour, tm_buf.tm_min, tm_buf.tm_sec);
	return std::string(buf);
}

bool contains_ci(std::string_view hay_lc, std::string_view needle_lc) noexcept {
	return hay_lc.find(needle_lc) != std::string_view::npos;
}

std::string detect_init_service() {
	static constexpr const char* kAllowlist[] = {
		"truba_proxy", "podkop", "sing-box", "mihomo", "homeproxy", "nikki", "openclash", "passwall"
	};
	std::string first_exec;
	for (const char* svc : kAllowlist) {
		std::string script = std::string("/etc/init.d/") + svc;
		if (::access(script.c_str(), X_OK) != 0) continue;
		if (first_exec.empty()) first_exec = svc;
		auto chk = run_exec_capture({script, "running"}, 1000, 4096);
		if (!chk.timed_out && chk.exit_code == 0) {
			return std::string(svc);
		}
	}
	return first_exec;
}

std::string detect_init_service_fast() {
	static constexpr const char* kAllowlist[] = {
		"truba_proxy", "podkop", "sing-box", "mihomo", "homeproxy", "nikki", "openclash", "passwall"
	};
	for (const char* svc : kAllowlist) {
		std::string script = std::string("/etc/init.d/") + svc;
		if (::access(script.c_str(), X_OK) == 0) {
			return std::string(svc);
		}
	}
	return {};
}

std::string build_monitoring_disabled_json() {
	return R"({"ok":false,"schema_version":2,"monitoring_enabled":false,"clash_monitor_enabled":false,"status":"disabled","error":"Clash API monitoring is disabled","message":"Clash API monitoring is disabled"})";
}

bool is_ssrf_blocked_ipv4(uint32_t v, bool allow_fakeip = false) noexcept {
	const uint32_t o1 = (v >> 24) & 0xFFu;
	const uint32_t o2 = (v >> 16) & 0xFFu;
	if (o1 == 0) return true;                                // 0.0.0.0/8 unspecified
	if (o1 == 10) return true;                               // 10.0.0.0/8 RFC1918
	if (o1 == 100 && (o2 >= 64 && o2 <= 127)) return true;   // 100.64.0.0/10 CGNAT
	if (o1 == 127) return true;                              // 127.0.0.0/8 loopback
	if (o1 == 169 && o2 == 254) return true;                 // 169.254.0.0/16 link-local / metadata
	if (o1 == 172 && (o2 >= 16 && o2 <= 31)) return true;    // 172.16.0.0/12 RFC1918
	if (o1 == 192 && o2 == 168) return true;                 // 192.168.0.0/16 RFC1918
	if (!allow_fakeip && o1 == 198 && (o2 == 18 || o2 == 19)) return true; // 198.18.0.0/15 FakeIP / benchmark
	if (o1 >= 224) return true;                              // multicast / reserved / broadcast
	return false;
}

bool is_ssrf_blocked_ipv6(const struct in6_addr& a6, bool allow_fakeip = false) noexcept {
	bool all_zero_15 = true;
	for (int i = 0; i < 15; ++i) {
		if (a6.s6_addr[i] != 0) {
			all_zero_15 = false;
			break;
		}
	}
	if (all_zero_15 && (a6.s6_addr[15] == 0 || a6.s6_addr[15] == 1)) return true;  // :: and ::1
	if (a6.s6_addr[0] == 0xFE && (a6.s6_addr[1] & 0xC0) == 0x80) return true;     // fe80::/10
	bool is_fakeip_v6 = (a6.s6_addr[0] == 0xFC && a6.s6_addr[1] == 0x00 && (a6.s6_addr[2] & 0xC0) == 0x00); // fc00::/18 FakeIP
	if ((a6.s6_addr[0] & 0xFE) == 0xFC && !(allow_fakeip && is_fakeip_v6)) return true; // fc00::/7 ULA
	if (a6.s6_addr[0] == 0xFF) return true;                                       // ff00::/8 multicast
	bool is_v4mapped = true;
	for (int i = 0; i < 10; ++i) {
		if (a6.s6_addr[i] != 0) {
			is_v4mapped = false;
			break;
		}
	}
	if (is_v4mapped && a6.s6_addr[10] == 0xFF && a6.s6_addr[11] == 0xFF) {
		uint32_t v4 = (static_cast<uint32_t>(a6.s6_addr[12]) << 24) |
		              (static_cast<uint32_t>(a6.s6_addr[13]) << 16) |
		              (static_cast<uint32_t>(a6.s6_addr[14]) << 8) |
		              static_cast<uint32_t>(a6.s6_addr[15]);
		if (is_ssrf_blocked_ipv4(v4, allow_fakeip)) return true;
	}
	return false;
}

std::string extract_url_host_lower(std::string_view url) {
	url = trim_sv(url);
	std::string low_pfx = to_lower_ascii(url.substr(0, std::min<size_t>(url.size(), 8)));
	if (low_pfx.rfind("http://", 0) == 0) url.remove_prefix(7);
	else if (low_pfx.rfind("https://", 0) == 0) url.remove_prefix(8);
	else return {};
	size_t auth_end = url.find_first_of("/?#");
	std::string_view authority = (auth_end == std::string_view::npos) ? url : url.substr(0, auth_end);
	if (authority.empty()) return {};
	if (authority.front() == '[') {
		size_t rb = authority.find(']');
		if (rb == std::string_view::npos || rb <= 1) return {};
		return to_lower_ascii(authority.substr(1, rb - 1));
	}
	size_t col = authority.rfind(':');
	return to_lower_ascii((col == std::string_view::npos) ? authority : authority.substr(0, col));
}

bool delay_url_resolves_to_private(std::string_view url) {
	std::string h = extract_url_host_lower(url);
	if (h.empty() || is_valid_ipv4(h) || is_valid_ipv6(h)) return false;

	// Check /etc/hosts first (instant, no network)
	if (std::string mapped = lookup_etc_hosts(h); !mapped.empty()) {
		struct in_addr a4 {};
		struct in6_addr a6 {};
		if (::inet_pton(AF_INET, mapped.c_str(), &a4) == 1 && is_ssrf_blocked_ipv4(ntohl(a4.s_addr), true)) {
			return true;
		}
		if (::inet_pton(AF_INET6, mapped.c_str(), &a6) == 1 && is_ssrf_blocked_ipv6(a6, true)) {
			return true;
		}
	}

	// Best-effort DNS resolution check against loopback/RFC1918/link-local/ULA (allows 198.18.0.0/15 FakeIP)
	struct addrinfo hints {};
	hints.ai_family = AF_UNSPEC;
	hints.ai_socktype = SOCK_STREAM;
	struct addrinfo* res = nullptr;
	if (::getaddrinfo(h.c_str(), nullptr, &hints, &res) == 0 && res) {
		bool blocked = false;
		for (struct addrinfo* p = res; p; p = p->ai_next) {
			if (p->ai_family == AF_INET) {
				auto* sin = reinterpret_cast<const struct sockaddr_in*>(p->ai_addr);
				if (is_ssrf_blocked_ipv4(ntohl(sin->sin_addr.s_addr), true)) {
					blocked = true;
					break;
				}
			} else if (p->ai_family == AF_INET6) {
				auto* sin6 = reinterpret_cast<const struct sockaddr_in6*>(p->ai_addr);
				if (is_ssrf_blocked_ipv6(sin6->sin6_addr, true)) {
					blocked = true;
					break;
				}
			}
		}
		::freeaddrinfo(res);
		return blocked;
	}
	return false;
}

struct SingboxRuleMatch {
	bool matched{false};
	std::vector<std::string> rulesets;
};

void split_sb_values(std::string_view val_sv, std::vector<std::string>& out) {
	val_sv = trim_sv(val_sv);
	if (val_sv.size() >= 2 && val_sv.front() == '[' && val_sv.back() == ']') {
		val_sv = trim_sv(val_sv.substr(1, val_sv.size() - 2));
	}
	size_t p = 0;
	while (p < val_sv.size()) {
		while (p < val_sv.size() && (val_sv[p] == ' ' || val_sv[p] == '\t' || val_sv[p] == ',')) ++p;
		if (p >= val_sv.size()) break;
		size_t q = p;
		while (q < val_sv.size() && val_sv[q] != ' ' && val_sv[q] != '\t' && val_sv[q] != ',') ++q;
		std::string_view tok = unquote_sv(trim_sv(val_sv.substr(p, q - p)));
		if (!tok.empty()) out.emplace_back(tok);
		p = q;
	}
}

bool match_sb_domain_exact(std::string_view norm_target, std::string_view cand) {
	std::string c = to_lower_ascii(trim_sv(cand));
	while (c.size() > 1 && c.back() == '.') c.pop_back();
	return !c.empty() && norm_target == c;
}

bool match_sb_domain_suffix(std::string_view norm_target, std::string_view cand) {
	std::string c = to_lower_ascii(trim_sv(cand));
	while (c.size() > 1 && c.back() == '.') c.pop_back();
	if (!c.empty() && c.front() == '.') c.erase(0, 1);
	if (c.empty()) return false;
	return norm_target == c ||
	       (norm_target.size() > c.size() &&
	        norm_target.ends_with(c) &&
	        norm_target[norm_target.size() - c.size() - 1] == '.');
}

bool match_sb_domain_keyword(std::string_view norm_target, std::string_view cand) {
	std::string c = to_lower_ascii(trim_sv(cand));
	return !c.empty() && norm_target.find(c) != std::string_view::npos;
}

bool eval_singbox_clause(std::string_view key, std::string_view val, bool inverted,
                         std::string_view norm_target, bool is_v4, bool is_v6,
                         bool& is_target_clause_out, std::vector<std::string>& rulesets_out) {
	is_target_clause_out = false;
	std::string k = to_lower_ascii(trim_sv(key));
	std::vector<std::string> vals;
	split_sb_values(val, vals);

	if (k == "rule_set" || k == "rule-set") {
		if (!inverted) {
			for (const auto& rs : vals) {
				if (!rs.empty()) rulesets_out.push_back(rs);
			}
		}
		return false;
	}

	if (k == "domain") {
		is_target_clause_out = true;
		if (is_v4 || is_v6 || inverted) return false;
		for (const auto& v : vals) {
			if (match_sb_domain_exact(norm_target, v)) return true;
		}
		return false;
	}
	if (k == "domain_suffix" || k == "domain-suffix") {
		is_target_clause_out = true;
		if (is_v4 || is_v6 || inverted) return false;
		for (const auto& v : vals) {
			if (match_sb_domain_suffix(norm_target, v)) return true;
		}
		return false;
	}
	if (k == "domain_keyword" || k == "domain-keyword") {
		is_target_clause_out = true;
		if (is_v4 || is_v6 || inverted) return false;
		for (const auto& v : vals) {
			if (match_sb_domain_keyword(norm_target, v)) return true;
		}
		return false;
	}
	if (k == "ip_cidr" || k == "ip-cidr") {
		is_target_clause_out = true;
		if ((!is_v4 && !is_v6) || inverted) return false;
		for (const auto& v : vals) {
			if (is_v4 && ProxyApiClient::match_cidr_v4(norm_target, v)) return true;
			if (is_v6 && ProxyApiClient::match_cidr_v6(norm_target, v)) return true;
		}
		return false;
	}
	return false;
}

SingboxRuleMatch eval_singbox_payload(std::string_view payload, bool is_logical,
                                      std::string_view norm_target, bool is_v4, bool is_v6) {
	SingboxRuleMatch res;
	std::string_view sv = trim_sv(payload);
	if (sv.empty()) return res;
	// Do not falsely match top-level inverted logical rules like !(...)
	if (sv.front() == '!' && sv.size() > 1 && sv[1] == '(') return res;

	bool logical_or = false;
	if (is_logical) {
		if (sv.find("||") != std::string_view::npos && sv.find("&&") == std::string_view::npos) {
			logical_or = true;
		}
	}

	bool any_target_clause = false;
	bool any_matched = false;
	bool all_matched = true;

	size_t i = 0;
	while (i < sv.size()) {
		while (i < sv.size() && (sv[i] == ' ' || sv[i] == '\t' || sv[i] == '(' || sv[i] == ')' ||
		                         sv[i] == '&' || sv[i] == '|' || sv[i] == ',')) {
			++i;
		}
		if (i >= sv.size()) break;

		bool inv = false;
		if (sv[i] == '!') {
			inv = true;
			++i;
		}
		size_t kstart = i;
		while (i < sv.size() && (std::isalnum(static_cast<unsigned char>(sv[i])) || sv[i] == '_' || sv[i] == '-')) {
			++i;
		}
		if (i == kstart || i >= sv.size() || sv[i] != '=') {
			// Skip unrecognized token
			while (i < sv.size() && sv[i] != ' ' && sv[i] != '\t' && sv[i] != '(' && sv[i] != ')' &&
			       sv[i] != '&' && sv[i] != '|') {
				++i;
			}
			continue;
		}
		std::string_view key = sv.substr(kstart, i - kstart);
		++i;  // skip '='

		size_t vstart = i;
		if (i < sv.size() && sv[i] == '[') {
			++i;
			while (i < sv.size() && sv[i] != ']') ++i;
			if (i < sv.size() && sv[i] == ']') ++i;
		} else {
			while (i < sv.size() && sv[i] != ' ' && sv[i] != '\t' && sv[i] != ')' &&
			       sv[i] != '&' && sv[i] != '|') {
				++i;
			}
		}
		std::string_view val = sv.substr(vstart, i - vstart);

		bool is_target_clause = false;
		bool matched = eval_singbox_clause(key, val, inv, norm_target, is_v4, is_v6, is_target_clause, res.rulesets);
		if (is_target_clause) {
			any_target_clause = true;
			if (matched) any_matched = true;
			else all_matched = false;
		}
	}

	if (any_target_clause) {
		res.matched = logical_or ? any_matched : all_matched;
	}
	return res;
}

std::string rcode_to_status_str(int64_t rcode) {
	switch (rcode) {
		case 0: return "NOERROR";
		case 1: return "FORMERR";
		case 2: return "SERVFAIL";
		case 3: return "NXDOMAIN";
		case 4: return "NOTIMP";
		case 5: return "REFUSED";
		default: return "RCODE_" + std::to_string(rcode);
	}
}

struct ParsedRule {
	int idx{0};
	std::string type;
	std::string payload;
	std::string proxy;
};

void write_rule_obj(JsonWriter& w, const ParsedRule& r) {
	w.begin_object();
	w.kv_int("idx", r.idx);
	w.kv_string("type", r.type);
	w.kv_string("payload", r.payload);
	w.kv_string("proxy", r.proxy);
	w.end_object();
}

}  // namespace

void ProxyApiClient::configure(std::string url_or_hostport, std::string secret, bool monitoring_enabled) {
	std::lock_guard<std::mutex> lk(mu_);
	std::string next_url(trim_sv(url_or_hostport));
	std::string next_sec(trim_sv(secret));
	if (has_crlf_or_nul(next_sec)) {
		next_sec.clear();
	}
	const bool reconfigured = next_url != cfg_url_ || next_sec != cfg_secret_ ||
	                          cfg_monitoring_enabled_ != monitoring_enabled;
	if (reconfigured) {
		endpoint_epoch_.fetch_add(1, std::memory_order_release);
	}
	cfg_url_ = std::move(next_url);
	cfg_secret_ = std::move(next_sec);
	cfg_monitoring_enabled_ = monitoring_enabled;
	hint_host_.clear();
	hint_port_ = 0;
	hint_secret_.clear();
	disc_host_.clear();
	disc_port_ = 0;
	disc_secret_.clear();
	last_discover_ms_ = 0;
	last_stream_sample_ms_ = 0;
	has_prev_live_ = false;
	prev_live_dl_ = 0;
	prev_live_ul_ = 0;
	prev_live_ts_ms_ = 0;
	live_total_dl_ = 0;
	live_total_ul_ = 0;
	live_active_conns_ = 0;
	has_prev_data_ = false;
	prev_data_dl_ = 0;
	prev_data_ul_ = 0;
	prev_data_ts_ms_ = 0;
	if (reconfigured || !monitoring_enabled) live_ring_.clear();
}

void ProxyApiClient::set_discovered_hint(std::string_view api_url, std::string_view secret) {
	std::string h;
	uint16_t p = 0;
	if (!parse_clash_url(api_url, h, p) || h.empty() || p == 0) return;

	std::string clean_sec(trim_sv(secret));
	if (has_crlf_or_nul(clean_sec)) clean_sec.clear();

	std::lock_guard<std::mutex> lk(mu_);
	if (!cfg_monitoring_enabled_ || !cfg_url_.empty()) return;
	const bool changed = (hint_host_ != h || hint_port_ != p ||
	                      (!clean_sec.empty() && hint_secret_ != clean_sec));
	if (!changed) return;
	hint_host_ = std::move(h);
	hint_port_ = p;
	if (!clean_sec.empty()) hint_secret_ = std::move(clean_sec);
	if (disc_host_ != hint_host_ || disc_port_ != hint_port_ ||
	    (!hint_secret_.empty() && disc_secret_ != hint_secret_)) {
		last_discover_ms_ = 0;
		last_stream_sample_ms_ = 0;
		endpoint_epoch_.fetch_add(1, std::memory_order_release);
	}
}

void ProxyApiClient::invalidate_discovery() {
	std::lock_guard<std::mutex> lk(mu_);
	last_discover_ms_ = 0;
	hint_host_.clear();
	hint_port_ = 0;
	hint_secret_.clear();
}

bool ProxyApiClient::has_endpoint() const {
	std::lock_guard<std::mutex> lk(mu_);
	if (!cfg_monitoring_enabled_) return false;
	if (!cfg_url_.empty()) {
		std::string h;
		uint16_t p = 0;
		return parse_clash_url(cfg_url_, h, p);
	}
	return (!disc_host_.empty() && disc_port_ != 0) || (!hint_host_.empty() && hint_port_ != 0);
}

bool ProxyApiClient::monitoring_enabled() const {
	std::lock_guard<std::mutex> lk(mu_);
	return cfg_monitoring_enabled_;
}

std::string ProxyApiClient::configured_url() const {
	std::lock_guard<std::mutex> lk(mu_);
	return cfg_url_;
}

std::string ProxyApiClient::configured_secret() const {
	std::lock_guard<std::mutex> lk(mu_);
	return cfg_secret_;
}

ProxyApiClient::Endpoint ProxyApiClient::resolve_endpoint() {
	std::lock_guard<std::mutex> lk(mu_);
	if (!cfg_monitoring_enabled_) return Endpoint{};

	if (!cfg_url_.empty()) {
		Endpoint ep;
		if (parse_clash_url(cfg_url_, ep.host, ep.port)) {
			ep.secret = cfg_secret_;
			ep.explicit_cfg = true;
			return ep;
		}
		return Endpoint{};
	}

	int64_t now_ms = now_steady_ms();
	if (last_discover_ms_ != 0 && (now_ms - last_discover_ms_) < 15000 &&
	    !disc_host_.empty() && disc_port_ != 0) {
		Endpoint ep;
		ep.host = disc_host_;
		ep.port = disc_port_;
		ep.secret = !cfg_secret_.empty() ? cfg_secret_ : disc_secret_;
		ep.explicit_cfg = false;
		return ep;
	}

	disc_host_.clear();
	disc_port_ = 0;
	disc_secret_.clear();
	last_discover_ms_ = now_ms;

	// 1) /etc/config/observatory
	if (auto sm_uci = read_file_to_string("/etc/config/observatory", 32768)) {
		std::string uci_url, uci_sec;
		size_t pos = 0;
		while (pos < sm_uci->size()) {
			size_t eol = sm_uci->find('\n', pos);
			if (eol == std::string::npos) eol = sm_uci->size();
			std::string_view key;
			std::string val = extract_uci_opt_val(std::string_view(*sm_uci).substr(pos, eol - pos), key);
			pos = eol + 1;
			if (key == "clash_api_url") uci_url = std::move(val);
			else if (key == "clash_secret") uci_sec = std::move(val);
		}
		if (!uci_url.empty() && parse_clash_url(uci_url, disc_host_, disc_port_)) {
			disc_secret_ = !cfg_secret_.empty() ? cfg_secret_ : uci_sec;
			return Endpoint{disc_host_, disc_port_, disc_secret_, true};
		}
		if (!uci_sec.empty()) disc_secret_ = uci_sec;
	}

	std::string cand_host;
	uint16_t cand_port = 0;

	// 2) Probe local Truba / Mihomo / Nikki / OpenClash / Sing-box / Podkop / HomeProxy configs
	for (const char* path : {
	         "/tmp/truba_proxy/config.json",
	         "/etc/nikki/run/config.yaml",
	         "/etc/mihomo/config.yaml",
	         "/etc/openclash/config.yaml",
	         "/etc/sing-box/config.json",
	         "/var/etc/sing-box/config.json",
	         "/tmp/sing-box/config.json",
	         "/etc/podkop/config.json",
	         "/tmp/podkop/config.json",
	         "/var/etc/podkop/config.json",
	         "/etc/homeproxy/sing-box.json",
	         "/var/etc/homeproxy/sing-box-c.json",
	         "/var/run/homeproxy/sing-box-c.json",
	         "/var/etc/nikki/config.yaml",
	         "/var/etc/mihomo/config.yaml"}) {
		auto cfg = read_file_to_string(path, 262144);
		if (!cfg || cfg->empty()) continue;
		std::string cfg_host;
		uint16_t cfg_port = 0;
		std::string cfg_sec;
		if (extract_clash_from_json_cfg(*cfg, cfg_host, cfg_port, cfg_sec)) {
			if (disc_secret_.empty() && !cfg_sec.empty()) disc_secret_ = cfg_sec;
			if (cand_port == 0) {
				cand_host = std::move(cfg_host);
				cand_port = cfg_port;
			}
		} else {
			size_t pos = 0;
			while (pos < cfg->size()) {
				size_t eol = cfg->find('\n', pos);
				if (eol == std::string::npos) eol = cfg->size();
				std::string_view line = trim_sv(std::string_view(*cfg).substr(pos, eol - pos));
				pos = eol + 1;
				if (line.empty() || line[0] == '#') continue;
				if (cand_port == 0 &&
				    (line.starts_with("external-controller:") || line.starts_with("external_controller:"))) {
					size_t col = line.find(':');
					std::string_view val = unquote_sv(trim_sv(line.substr(col + 1)));
					(void)parse_clash_url(val, cand_host, cand_port);
				} else if (disc_secret_.empty() && line.starts_with("secret:")) {
					disc_secret_ = std::string(unquote_sv(trim_sv(line.substr(7))));
				}
			}
		}
		if (cand_port != 0 && (!disc_secret_.empty() || !cfg_secret_.empty())) break;
	}

	// 3) Check proxy package UCI configs (truba_proxy / podkop / sing-box / homeproxy / nikki / openclash)
	if (cand_port == 0 || (disc_secret_.empty() && cfg_secret_.empty())) {
		for (const char* uci_path : {
		         "/etc/config/truba_proxy",
		         "/etc/config/podkop",
		         "/etc/config/sing-box",
		         "/etc/config/homeproxy",
		         "/etc/config/nikki",
		         "/etc/config/openclash"}) {
			auto cfg = read_file_to_string(uci_path, 65536);
			if (!cfg) continue;
			std::string found_url, found_port, found_sec;
			size_t pos = 0;
			while (pos < cfg->size()) {
				size_t eol = cfg->find('\n', pos);
				if (eol == std::string::npos) eol = cfg->size();
				std::string_view key;
				std::string val = extract_uci_opt_val(std::string_view(*cfg).substr(pos, eol - pos), key);
				pos = eol + 1;
				if (key.empty() || val.empty()) continue;
				if (found_url.empty() &&
				    (key == "clash_api_listen" || key == "external_controller" || key == "external-controller" ||
				     key == "clash_api_url" || key == "api_listen" || key == "clash_ctrl")) {
					found_url = std::move(val);
				} else if (found_port.empty() &&
				           (key == "clash_api_port" || key == "api_port" || key == "cn_port" ||
				            key == "external_controller_port" || key == "clash_port")) {
					found_port = std::move(val);
				} else if (found_sec.empty() &&
				           (key == "clash_api_secret" || key == "clash_secret" ||
				            key == "api_secret" || key == "secret")) {
					found_sec = std::move(val);
				}
			}
			if (disc_secret_.empty() && !found_sec.empty()) disc_secret_ = found_sec;
			if (cand_port == 0) {
				if (!found_url.empty()) {
					(void)parse_clash_url(found_url, cand_host, cand_port);
				}
				if (cand_port == 0 && !found_port.empty()) {
					if (auto pv = parse_u64(found_port); pv && *pv > 0 && *pv <= 65535) {
						cand_host = "127.0.0.1";
						cand_port = static_cast<uint16_t>(*pv);
					}
				}
			}
			if (cand_port != 0 && (!disc_secret_.empty() || !cfg_secret_.empty())) break;
		}
	}

	// Prefer verified reachable hint discovered by ubus getProxyData if present
	if (!hint_host_.empty() && hint_port_ != 0) {
		disc_host_ = hint_host_;
		disc_port_ = hint_port_;
		if (disc_secret_.empty() && !hint_secret_.empty()) {
			disc_secret_ = hint_secret_;
		}
	} else if (!cand_host.empty() && cand_port != 0) {
		if (cand_host == "127.0.0.1") {
			auto listening = get_listening_hosts_for_port(cand_port);
			if (!listening.empty() &&
			    std::find(listening.begin(), listening.end(), "127.0.0.1") == listening.end()) {
				cand_host = listening.front();
			}
		}
		disc_host_ = std::move(cand_host);
		disc_port_ = cand_port;
	} else {
		// 4) Fallback: inspect /proc/net/tcp & /proc/net/tcp6 for actual bound IP on listening ports
		if (!find_listening_endpoint_proc({9090, 9091, 9092, 9999}, disc_host_, disc_port_)) {
			disc_host_ = "127.0.0.1";
			disc_port_ = 9090;
		}
	}

	if (has_crlf_or_nul(disc_secret_)) disc_secret_.clear();
	std::string eff_sec = !cfg_secret_.empty() ? cfg_secret_ : disc_secret_;
	return Endpoint{disc_host_, disc_port_, eff_sec, false};
}

HttpLocalResponse ProxyApiClient::request_clash(const Endpoint& ep, std::string_view method,
                                                std::string_view path, std::string_view json_body,
                                                int timeout_ms) {
	if (!monitoring_enabled() || ep.host.empty() || ep.port == 0) return HttpLocalResponse{};

	if (is_valid_ip(ep.host)) {
		return http_local_request(ep.host, ep.port, method, path, ep.secret, json_body, timeout_ms);
	}
	if (to_lower_ascii(ep.host) == "localhost") {
		auto r = http_local_request("127.0.0.1", ep.port, method, path, ep.secret, json_body, timeout_ms);
		if (r.status != 0) return r;
		return http_local_request("::1", ep.port, method, path, ep.secret, json_body, timeout_ms);
	}
	if (std::string mapped = lookup_etc_hosts(ep.host); !mapped.empty()) {
		return http_local_request(mapped, ep.port, method, path, ep.secret, json_body, timeout_ms);
	}
	return http_hostname_request(ep.host, ep.port, method, path, ep.secret, json_body, timeout_ms);
}

std::string ProxyApiClient::url_encode(std::string_view sv) {
	static constexpr char kHex[] = "0123456789ABCDEF";
	std::string out;
	out.reserve(sv.size() * 2);
	for (unsigned char c : sv) {
		if (std::isalnum(c) || c == '-' || c == '_' || c == '.' || c == '~') {
			out.push_back(static_cast<char>(c));
		} else {
			out.push_back('%');
			out.push_back(kHex[(c >> 4) & 0x0F]);
			out.push_back(kHex[c & 0x0F]);
		}
	}
	return out;
}

bool ProxyApiClient::is_valid_conn_id(std::string_view id) noexcept {
	if (id.empty() || id.size() > 128) return false;
	for (unsigned char c : id) {
		if (!(std::isalnum(c) || c == '.' || c == '_' || c == '-')) return false;
	}
	return true;
}

bool ProxyApiClient::is_valid_delay_test_url(std::string_view url) noexcept {
	url = trim_sv(url);
	if (url.empty() || url.size() > 512) return false;
	for (unsigned char c : url) {
		if (c <= 0x20 || c == 0x7F || c == '"' || c == '\'' || c == '`' || c == '\\') {
			return false;
		}
	}
	std::string low_pfx = to_lower_ascii(url.substr(0, std::min<size_t>(url.size(), 8)));
	if (low_pfx.rfind("http://", 0) == 0) {
		url.remove_prefix(7);
	} else if (low_pfx.rfind("https://", 0) == 0) {
		url.remove_prefix(8);
	} else {
		return false;
	}

	size_t auth_end = url.find_first_of("/?#");
	std::string_view authority = (auth_end == std::string_view::npos) ? url : url.substr(0, auth_end);
	if (authority.empty() || authority.find('@') != std::string_view::npos) return false;

	std::string host;
	std::string_view port_sv;
	if (authority.front() == '[') {
		size_t rb = authority.find(']');
		if (rb == std::string_view::npos || rb <= 1) return false;
		host = std::string(authority.substr(1, rb - 1));
		if (rb + 1 < authority.size()) {
			if (authority[rb + 1] != ':') return false;
			port_sv = authority.substr(rb + 2);
			if (port_sv.empty()) return false;
		}
	} else {
		size_t first_col = authority.find(':');
		size_t last_col = authority.rfind(':');
		if (first_col != std::string_view::npos) {
			if (first_col != last_col) return false;
			host = std::string(authority.substr(0, last_col));
			port_sv = authority.substr(last_col + 1);
			if (port_sv.empty()) return false;
		} else {
			host = std::string(authority);
		}
	}
	if (!port_sv.empty()) {
		auto pv = parse_u64(port_sv);
		if (!pv || *pv == 0 || *pv > 65535) return false;
	}
	if (host.empty() || host.size() > 253) return false;

	std::string h = to_lower_ascii(host);
	if (h == "localhost" || h.ends_with(".localhost") || h.ends_with(".local") || h.ends_with(".internal")) {
		return false;
	}

	if (is_valid_ipv4(h)) {
		struct in_addr a4 {};
		if (::inet_pton(AF_INET, h.c_str(), &a4) != 1) return false;
		if (is_ssrf_blocked_ipv4(ntohl(a4.s_addr))) return false;
		return true;
	}
	if (is_valid_ipv6(h)) {
		struct in6_addr a6 {};
		if (::inet_pton(AF_INET6, h.c_str(), &a6) != 1) return false;
		if (is_ssrf_blocked_ipv6(a6)) return false;
		return true;
	}

	// Hostname validation: must contain a dot (reject single-label local hostnames) and valid DNS chars
	if (h.find('.') == std::string::npos || h.front() == '.' || h.back() == '.' ||
	    h.front() == '-' || h.back() == '-') {
		return false;
	}
	for (unsigned char c : h) {
		if (!(std::isalnum(c) || c == '.' || c == '-')) return false;
	}
	return true;
}

bool ProxyApiClient::match_cidr_v4(std::string_view ip, std::string_view cidr) noexcept {
	size_t comma = cidr.find(',');
	if (comma != std::string_view::npos) cidr = cidr.substr(0, comma);
	cidr = trim_sv(cidr);
	if (ip.empty() || ip.size() > 15 || cidr.empty()) return false;

	size_t sl = cidr.find('/');
	std::string_view net_sv = (sl == std::string_view::npos) ? cidr : cidr.substr(0, sl);
	int prefix = 32;
	if (sl != std::string_view::npos) {
		auto p = parse_i64(cidr.substr(sl + 1));
		if (!p || *p < 0 || *p > 32) return false;
		prefix = static_cast<int>(*p);
	}
	if (net_sv.size() > 15) return false;

	char ip_b[16]{}, net_b[16]{};
	std::memcpy(ip_b, ip.data(), ip.size());
	std::memcpy(net_b, net_sv.data(), net_sv.size());
	struct in_addr a_ip {}, a_net {};
	if (::inet_pton(AF_INET, ip_b, &a_ip) != 1 || ::inet_pton(AF_INET, net_b, &a_net) != 1) {
		return false;
	}
	uint32_t mask = (prefix == 0) ? 0u : (0xFFFFFFFFu << (32 - prefix));
	return (ntohl(a_ip.s_addr) & mask) == (ntohl(a_net.s_addr) & mask);
}

bool ProxyApiClient::match_cidr_v6(std::string_view ip, std::string_view cidr) noexcept {
	size_t comma = cidr.find(',');
	if (comma != std::string_view::npos) cidr = cidr.substr(0, comma);
	cidr = trim_sv(cidr);
	if (ip.empty() || ip.size() > 45 || cidr.empty()) return false;

	size_t sl = cidr.find('/');
	std::string_view net_sv = (sl == std::string_view::npos) ? cidr : cidr.substr(0, sl);
	int prefix = 128;
	if (sl != std::string_view::npos) {
		auto p = parse_i64(cidr.substr(sl + 1));
		if (!p || *p < 0 || *p > 128) return false;
		prefix = static_cast<int>(*p);
	}
	if (net_sv.size() > 45) return false;

	char ip_b[48]{}, net_b[48]{};
	std::memcpy(ip_b, ip.data(), ip.size());
	std::memcpy(net_b, net_sv.data(), net_sv.size());
	struct in6_addr a_ip {}, a_net {};
	if (::inet_pton(AF_INET6, ip_b, &a_ip) != 1 || ::inet_pton(AF_INET6, net_b, &a_net) != 1) {
		return false;
	}
	int full_bytes = prefix / 8;
	int rem_bits = prefix % 8;
	for (int i = 0; i < full_bytes; ++i) {
		if (a_ip.s6_addr[i] != a_net.s6_addr[i]) return false;
	}
	if (rem_bits > 0) {
		uint8_t mask = static_cast<uint8_t>(0xFFu << (8 - rem_bits));
		if ((a_ip.s6_addr[full_bytes] & mask) != (a_net.s6_addr[full_bytes] & mask)) {
			return false;
		}
	}
	return true;
}

std::vector<std::string> ProxyApiClient::parse_json_string_array_field(std::string_view json_body, std::string_view key) {
	std::vector<std::string> out;
	JsonVal root;
	if (!parse_json(json_body, root) || root.kind != JsonVal::Kind::Object) return out;
	const JsonVal* arr = root.get(key);
	if (!arr) return out;
	if (arr->kind == JsonVal::Kind::Array) {
		out.reserve(std::min<size_t>(arr->arr.size(), 256));
		for (const auto& item : arr->arr) {
			if (item.kind == JsonVal::Kind::String && !item.s_val.empty()) {
				out.push_back(item.s_val);
			}
		}
	} else if (arr->kind == JsonVal::Kind::String && !arr->s_val.empty()) {
		size_t pos = 0;
		std::string_view sv(arr->s_val);
		while (pos < sv.size()) {
			size_t comma = sv.find(',', pos);
			std::string_view part = trim_sv((comma == std::string_view::npos) ? sv.substr(pos) : sv.substr(pos, comma - pos));
			if (!part.empty()) out.emplace_back(part);
			if (comma == std::string_view::npos) break;
			pos = comma + 1;
		}
	}
	return out;
}

std::unordered_map<std::string, ProxyApiClient::ClientIdentity> ProxyApiClient::load_client_lookup(
    const ClientLookupPaths& paths) {
	std::unordered_map<std::string, ClientIdentity> out;
	std::unordered_map<std::string, std::string> mac_to_name;

	auto is_special_mac = [](std::string_view mac) {
		return mac.empty() || mac == "*" || mac == "00:00:00:00:00:00" || mac == "ff:ff:ff:ff:ff:ff";
	};
	auto is_generic_local_host = [](std::string_view h) {
		std::string lc = to_lower_ascii(h);
		return lc == "localhost" || lc == "ip6-localhost" || lc == "ip6-loopback";
	};

	std::string router_hn = paths.kernel_hostname.empty() ? std::string{} : read_trimmed_file(paths.kernel_hostname.c_str());
	if (router_hn.empty()) router_hn = "OpenWrt";
	const std::string router_label = router_hn + " (router)";
	out["127.0.0.1"] = ClientIdentity{router_label, ""};
	out["::1"] = ClientIdentity{router_label, ""};

	// 1) /etc/config/dhcp static hosts
	if (!paths.dhcp_config.empty()) {
		if (auto dhcp = read_file_to_string(paths.dhcp_config, 131072)) {
			bool in_host = false;
			std::string cur_name;
			std::vector<std::string> cur_ips;
			std::vector<std::string> cur_macs;
			auto flush = [&]() {
				if (!in_host) return;
				std::string primary_mac;
				for (const auto& m : cur_macs) {
					std::string lm = to_lower_ascii(trim_sv(m));
					if (is_special_mac(lm)) continue;
					if (primary_mac.empty()) primary_mac = lm;
					if (!cur_name.empty()) mac_to_name[lm] = cur_name;
				}
				for (const auto& raw_ip : cur_ips) {
					std::string_view ip_sv = trim_sv(raw_ip);
					if (ip_sv.empty() || !is_valid_ip(ip_sv)) continue;
					std::string nip = normalize_ip(ip_sv);
					if (nip.empty()) continue;
					auto& rec = out[nip];
					if (!cur_name.empty() && rec.name.empty()) rec.name = cur_name;
					if (!primary_mac.empty() && rec.mac.empty()) rec.mac = primary_mac;
				}
				cur_name.clear();
				cur_ips.clear();
				cur_macs.clear();
			};
			size_t pos = 0;
			while (pos < dhcp->size()) {
				size_t eol = dhcp->find('\n', pos);
				if (eol == std::string::npos) eol = dhcp->size();
				std::string_view line = trim_sv(strip_uci_comment(std::string_view(*dhcp).substr(pos, eol - pos)));
				pos = eol + 1;
				if (line.empty()) continue;
				if (line.starts_with("config ")) {
					flush();
					in_host = (line.find("host") != std::string_view::npos);
					continue;
				}
				if (!in_host) continue;
				if (line.starts_with("option ") || line.starts_with("option\t")) {
					std::string_view k;
					std::string v = extract_uci_opt_val(line, k);
					if (k == "name" && !v.empty()) cur_name = std::move(v);
					else if (k == "ip" && !v.empty()) cur_ips.push_back(std::move(v));
					else if (k == "mac" && !v.empty()) cur_macs.push_back(std::move(v));
				} else if (line.starts_with("list ") || line.starts_with("list\t")) {
					std::string_view rest = trim_sv(line.substr(4));
					size_t sp = rest.find_first_of(" \t");
					if (sp != std::string_view::npos) {
						std::string_view k = unquote_sv(trim_sv(rest.substr(0, sp)));
						std::string v(unquote_sv(trim_sv(rest.substr(sp + 1))));
						if (k == "ip" && !v.empty()) cur_ips.push_back(std::move(v));
						else if (k == "mac" && !v.empty()) cur_macs.push_back(std::move(v));
					}
				}
			}
			flush();
		}
	}

	// 2) /tmp/dhcp.leases: "<expiry> <mac> <ip> <hostname> <clientid>"
	if (!paths.dhcp_leases.empty()) {
		if (auto leases = read_file_to_string(paths.dhcp_leases, 262144)) {
			size_t pos = 0;
			while (pos < leases->size()) {
				size_t eol = leases->find('\n', pos);
				if (eol == std::string::npos) eol = leases->size();
				std::string_view line = trim_sv(std::string_view(*leases).substr(pos, eol - pos));
				pos = eol + 1;
				if (line.empty()) continue;
				std::string_view cols[4];
				int ncol = 0;
				size_t p = 0;
				while (p < line.size() && ncol < 4) {
					while (p < line.size() && (line[p] == ' ' || line[p] == '\t')) ++p;
					if (p >= line.size()) break;
					size_t q = p;
					while (q < line.size() && line[q] != ' ' && line[q] != '\t') ++q;
					cols[ncol++] = line.substr(p, q - p);
					p = q;
				}
				if (ncol < 4) continue;
				std::string mac = to_lower_ascii(cols[1]);
				std::string_view ip_sv = cols[2];
				std::string host = (cols[3] == "*") ? "" : std::string(cols[3]);
				if (!is_special_mac(mac) && !host.empty()) mac_to_name[mac] = host;
				if (!is_valid_ip(ip_sv)) continue;
				std::string nip = normalize_ip(ip_sv);
				if (nip.empty()) continue;
				auto& rec = out[nip];
				if (!is_special_mac(mac)) rec.mac = mac;
				if (!host.empty()) rec.name = host;
			}
		}
	}

	// 3) /tmp/hosts/odhcpd: "<ip> <hostname>"
	if (!paths.odhcpd_hosts.empty()) {
		if (auto odh = read_file_to_string(paths.odhcpd_hosts, 131072)) {
			size_t pos = 0;
			while (pos < odh->size()) {
				size_t eol = odh->find('\n', pos);
				if (eol == std::string::npos) eol = odh->size();
				std::string_view line = trim_sv(strip_uci_comment(std::string_view(*odh).substr(pos, eol - pos)));
				pos = eol + 1;
				if (line.empty()) continue;
				size_t p = 0;
				while (p < line.size() && (line[p] == ' ' || line[p] == '\t')) ++p;
				size_t q = p;
				while (q < line.size() && line[q] != ' ' && line[q] != '\t') ++q;
				if (q <= p) continue;
				std::string_view ip_sv = line.substr(p, q - p);
				size_t h1 = q;
				while (h1 < line.size() && (line[h1] == ' ' || line[h1] == '\t')) ++h1;
				size_t h2 = h1;
				while (h2 < line.size() && line[h2] != ' ' && line[h2] != '\t') ++h2;
				if (h2 <= h1 || !is_valid_ip(ip_sv)) continue;
				std::string_view host = line.substr(h1, h2 - h1);
				if (host == "*") continue;
				std::string nip = normalize_ip(ip_sv);
				if (!nip.empty()) {
					auto& rec = out[nip];
					if (rec.name.empty()) rec.name = std::string(host);
				}
			}
		}
	}

	// 4) /etc/hosts fallback (skip generic localhost aliases)
	if (!paths.etc_hosts.empty()) {
		if (auto eh = read_file_to_string(paths.etc_hosts, 65536)) {
			size_t pos = 0;
			while (pos < eh->size()) {
				size_t eol = eh->find('\n', pos);
				if (eol == std::string::npos) eol = eh->size();
				std::string_view line = trim_sv(strip_uci_comment(std::string_view(*eh).substr(pos, eol - pos)));
				pos = eol + 1;
				if (line.empty()) continue;
				size_t p = 0;
				while (p < line.size() && (line[p] == ' ' || line[p] == '\t')) ++p;
				size_t q = p;
				while (q < line.size() && line[q] != ' ' && line[q] != '\t') ++q;
				if (q <= p) continue;
				std::string_view ip_sv = line.substr(p, q - p);
				if (!is_valid_ip(ip_sv)) continue;
				std::string nip = normalize_ip(ip_sv);
				if (nip.empty()) continue;
				size_t cur = q;
				while (cur < line.size()) {
					while (cur < line.size() && (line[cur] == ' ' || line[cur] == '\t')) ++cur;
					if (cur >= line.size()) break;
					size_t end = cur;
					while (end < line.size() && line[end] != ' ' && line[end] != '\t') ++end;
					std::string_view host = line.substr(cur, end - cur);
					cur = end;
					if (!host.empty() && !is_generic_local_host(host)) {
						auto& rec = out[nip];
						if (rec.name.empty()) rec.name = std::string(host);
						break;
					}
				}
			}
		}
	}

	// 5) /proc/net/arp: "<ip> 0x1 <flags> <mac> * <dev>" -> fill MAC & resolve MAC->name
	if (!paths.proc_arp.empty()) {
		if (auto arp = read_file_to_string(paths.proc_arp, 131072)) {
			size_t pos = 0;
			bool first = true;
			while (pos < arp->size()) {
				size_t eol = arp->find('\n', pos);
				if (eol == std::string::npos) eol = arp->size();
				std::string_view line = trim_sv(std::string_view(*arp).substr(pos, eol - pos));
				pos = eol + 1;
				if (first) {
					first = false;
					continue;
				}
				if (line.empty()) continue;
				std::string_view cols[6];
				int ncol = 0;
				size_t p = 0;
				while (p < line.size() && ncol < 6) {
					while (p < line.size() && (line[p] == ' ' || line[p] == '\t')) ++p;
					if (p >= line.size()) break;
					size_t q = p;
					while (q < line.size() && line[q] != ' ' && line[q] != '\t') ++q;
					cols[ncol++] = line.substr(p, q - p);
					p = q;
				}
				if (ncol < 4 || !is_valid_ip(cols[0])) continue;
				std::string_view flags = cols[2];
				std::string mac = to_lower_ascii(cols[3]);
				std::string_view dev = (ncol >= 6 && !cols[5].empty() && cols[5] != "*") ? cols[5] : std::string_view{};
				if (flags == "0x0" || is_special_mac(mac) || dev == "lo") continue;
				std::string nip = normalize_ip(cols[0]);
				if (nip.empty()) continue;
				auto& rec = out[nip];
				if (rec.mac.empty()) rec.mac = mac;
				if (rec.name.empty()) {
					auto mit = mac_to_name.find(mac);
					if (mit != mac_to_name.end()) rec.name = mit->second;
				}
			}
		}
	}

	return out;
}

std::unordered_map<std::string, ProxyApiClient::ClientIdentity> ProxyApiClient::get_client_lookup_cached() {
	const int64_t now_ms = now_steady_ms();
	{
		std::lock_guard<std::mutex> lk(mu_);
		if (last_cli_lookup_ms_ > 0 && (now_ms - last_cli_lookup_ms_) < 2500) {
			return cli_lookup_cache_;
		}
	}
	auto loaded = load_client_lookup(ClientLookupPaths{});
	{
		std::lock_guard<std::mutex> lk(mu_);
		cli_lookup_cache_ = loaded;
		last_cli_lookup_ms_ = now_ms;
	}
	return loaded;
}

std::string ProxyApiClient::get_proxy_data_json(bool* ok_out) {
	if (!monitoring_enabled()) {
		if (ok_out) *ok_out = false;
		return {};
	}
	Endpoint ep = resolve_endpoint();
	if (ep.host.empty() || ep.port == 0) {
		if (ok_out) *ok_out = false;
		return {};
	}

	auto conn_resp = request_clash(ep, "GET", "/connections", "", 1200);
	auto px_resp = request_clash(ep, "GET", "/proxies", "", 1200);
	auto cfg_resp = request_clash(ep, "GET", "/configs", "", 1000);
	auto ver_resp = request_clash(ep, "GET", "/version", "", 800);

	const bool all_unreachable = (conn_resp.status == 0 && px_resp.status == 0 &&
	                              cfg_resp.status == 0 && ver_resp.status == 0);
	if (all_unreachable) {
		invalidate_discovery();
		if (ok_out) *ok_out = false;
		return {};
	}

	const bool is_v6 = (ep.host.find(':') != std::string::npos);
	std::string api_url = "http://" + (is_v6 ? ("[" + ep.host + "]") : ep.host) + ":" + std::to_string(ep.port);
	std::string ui_url = api_url + "/ui";
	std::string pkg = detect_init_service_fast();
	std::string engine;
	std::string version;
	std::string mode;
	std::string err_msg;

	const bool auth_fail = (conn_resp.status == 401 || conn_resp.status == 403 ||
	                        px_resp.status == 401 || px_resp.status == 403 ||
	                        cfg_resp.status == 401 || cfg_resp.status == 403);
	const bool reachable = true;
	const bool auth_ok = !auth_fail;
	if (auth_fail) {
		err_msg = "HTTP 401/403 unauthorized (check Clash API Secret)";
	}

	if (ver_resp.ok()) {
		JsonVal vj;
		if (parse_json(ver_resp.body, vj) && vj.kind == JsonVal::Kind::Object) {
			if (const JsonVal* vv = vj.get("version")) version = vv->as_str();
			const JsonVal* mv = vj.get("meta");
			const bool is_meta = (mv && mv->as_bool(false));
			std::string vlc = to_lower_ascii(version);
			if (vlc.find("sing-box") != std::string::npos) {
				engine = "sing-box";
			} else if (is_meta) {
				engine = "mihomo";
				if (!version.empty() && vlc.find("mihomo") == std::string::npos) {
					version = "Mihomo " + version;
				}
			} else if (!version.empty()) {
				engine = "clash";
			}
		}
	}
	if (engine.empty() && (pkg == "truba_proxy" || pkg == "podkop" || pkg == "sing-box" || pkg == "homeproxy")) {
		engine = "sing-box";
	} else if (engine.empty() && (pkg == "mihomo" || pkg == "nikki")) {
		engine = "mihomo";
	}

	if (cfg_resp.ok()) {
		JsonVal cj;
		if (parse_json(cfg_resp.body, cj) && cj.kind == JsonVal::Kind::Object) {
			if (const JsonVal* mv = cj.get("mode")) mode = std::string(trim_sv(mv->as_str()));
		}
	}

	struct GroupItem {
		std::string name;
		std::string type;
		std::string now;
		std::vector<std::string> all;
		bool has_delay{false};
		int64_t delay_ms{0};
	};
	std::vector<GroupItem> groups;
	std::map<std::string, int64_t> nodes_delay;
	std::unordered_set<std::string> group_names_set;

	if (auth_ok && px_resp.ok()) {
		JsonVal pj;
		if (parse_json(px_resp.body, pj) && pj.kind == JsonVal::Kind::Object) {
			if (const JsonVal* pmap = pj.get("proxies"); pmap && pmap->kind == JsonVal::Kind::Object) {
				std::unordered_map<std::string, const JsonVal*> grp_objs;
				const JsonVal* global_obj = nullptr;
				for (const auto& [pname, pobj] : pmap->obj) {
					if (pobj.kind != JsonVal::Kind::Object) continue;
					if (pname == "GLOBAL") global_obj = &pobj;
					if (const JsonVal* hist = pobj.get("history"); hist && hist->kind == JsonVal::Kind::Array && !hist->arr.empty()) {
						const JsonVal& last_h = hist->arr.back();
						if (last_h.kind == JsonVal::Kind::Object) {
							if (const JsonVal* dv = last_h.get("delay")) {
								nodes_delay[pname] = dv->as_i64(0);
							}
						}
					}
					std::string ptype_lc;
					if (const JsonVal* tv = pobj.get("type")) ptype_lc = to_lower_ascii(trim_sv(tv->as_str()));
					const JsonVal* all_v = pobj.get("all");
					const bool has_all = (all_v && all_v->kind == JsonVal::Kind::Array && !all_v->arr.empty());
					const bool is_grp = (ptype_lc == "selector" || ptype_lc == "urltest" ||
					                     ptype_lc == "fallback" || ptype_lc == "loadbalance" ||
					                     (ptype_lc == "direct" && has_all));
					if (has_all && is_grp) {
						group_names_set.insert(pname);
						grp_objs[pname] = &pobj;
					}
				}

				std::vector<std::string> ordered;
				std::unordered_set<std::string> seen_ord;
				if (global_obj) {
					if (const JsonVal* gall = global_obj->get("all"); gall && gall->kind == JsonVal::Kind::Array) {
						for (const auto& gv : gall->arr) {
							std::string gn = gv.as_str();
							if (gn != "GLOBAL" && group_names_set.contains(gn) && seen_ord.insert(gn).second) {
								ordered.push_back(std::move(gn));
							}
						}
					}
				}
				std::vector<std::string> others;
				for (const auto& gn : group_names_set) {
					if (gn != "GLOBAL" && !seen_ord.contains(gn)) others.push_back(gn);
				}
				std::sort(others.begin(), others.end());
				for (auto& gn : others) ordered.push_back(std::move(gn));
				if (group_names_set.contains("GLOBAL")) ordered.push_back("GLOBAL");

				for (const auto& gn : ordered) {
					const JsonVal* pobj = grp_objs[gn];
					if (!pobj) continue;
					GroupItem gi;
					gi.name = gn;
					gi.type = pobj->get("type") ? std::string(trim_sv(pobj->get("type")->as_str("Selector"))) : "Selector";
					if (gi.type.empty()) gi.type = "Selector";
					if (const JsonVal* nv = pobj->get("now")) gi.now = std::string(trim_sv(nv->as_str()));
					if (const JsonVal* av = pobj->get("all"); av && av->kind == JsonVal::Kind::Array) {
						for (const auto& it : av->arr) gi.all.push_back(it.as_str());
					}
					if (!gi.now.empty()) {
						if (auto dit = nodes_delay.find(gi.now); dit != nodes_delay.end()) {
							gi.has_delay = true;
							gi.delay_ms = dit->second;
						}
					}
					if (!gi.has_delay) {
						if (auto dit = nodes_delay.find(gn); dit != nodes_delay.end()) {
							gi.has_delay = true;
							gi.delay_ms = dit->second;
						}
					}
					groups.push_back(std::move(gi));
				}
			}
		}
	}

	struct ConnOut {
		std::string id;
		std::string src_ip;
		std::string src_port;
		std::string client_name;
		std::string client_mac;
		std::string dst_ip;
		std::string dst_port;
		std::string host;
		std::string sniff_host;
		std::string network;
		std::string type;
		std::string rule;
		std::string rule_payload;
		std::vector<std::string> chains;
		std::string outbound;
		std::string final_node;
		uint64_t dl_bytes{0};
		uint64_t ul_bytes{0};
		double dl_bps{0.0};
		double ul_bps{0.0};
		std::string start;
		std::string process;
	};
	struct ClientAcc {
		std::string ip;
		std::string name;
		std::string mac;
		uint64_t active_conns{0};
		double dl_bps{0.0};
		double ul_bps{0.0};
		uint64_t dl_bytes{0};
		uint64_t ul_bytes{0};
		std::unordered_map<std::string, uint64_t> ob_cnt;
		std::unordered_map<std::string, double> dom_w;
	};
	struct BucketAcc {
		std::string key;
		uint64_t active_conns{0};
		double dl_bps{0.0};
		double ul_bps{0.0};
		uint64_t dl_bytes{0};
		uint64_t ul_bytes{0};
	};

	uint64_t total_dl = 0;
	uint64_t total_ul = 0;
	uint64_t memory_inuse = 0;
	double total_dl_bps = 0.0;
	double total_ul_bps = 0.0;
	std::vector<ConnOut> conns_out;
	std::unordered_map<std::string, ClientAcc> cli_map;
	std::unordered_map<std::string, BucketAcc> out_map;
	std::unordered_map<std::string, BucketAcc> rule_map;

	if (auth_ok && conn_resp.ok()) {
		const auto cli_lookup = get_client_lookup_cached();
		JsonVal cj;
		if (parse_json(conn_resp.body, cj) && cj.kind == JsonVal::Kind::Object) {
			if (const JsonVal* dv = cj.get("downloadTotal")) total_dl = dv->as_u64(0);
			if (const JsonVal* uv = cj.get("uploadTotal")) total_ul = uv->as_u64(0);
			if (const JsonVal* mv = cj.get("memory")) memory_inuse = mv->as_u64(0);

			const int64_t steady_now = now_steady_ms();
			double data_dt_sec = 0.0;
			std::unordered_map<std::string, PrevConnBytes> prev_conns_snap;
			{
				std::lock_guard<std::mutex> lk(mu_);
				if (has_prev_data_ && steady_now > prev_data_ts_ms_) {
					data_dt_sec = static_cast<double>(steady_now - prev_data_ts_ms_) / 1000.0;
				}
				prev_conns_snap = prev_conns_;
				if (last_stream_sample_ms_ > 0 && (steady_now - last_stream_sample_ms_) <= 3000 && !live_ring_.empty()) {
					total_dl_bps = live_ring_.back().dl_bps;
					total_ul_bps = live_ring_.back().ul_bps;
				} else if (data_dt_sec >= 0.05) {
					if (total_dl >= prev_data_dl_) total_dl_bps = static_cast<double>(total_dl - prev_data_dl_) / data_dt_sec;
					if (total_ul >= prev_data_ul_) total_ul_bps = static_cast<double>(total_ul - prev_data_ul_) / data_dt_sec;
				}
				prev_data_dl_ = total_dl;
				prev_data_ul_ = total_ul;
				prev_data_ts_ms_ = steady_now;
				has_prev_data_ = true;
			}

			std::unordered_map<std::string, PrevConnBytes> next_prev_conns;
			if (const JsonVal* carr = cj.get("connections"); carr && carr->kind == JsonVal::Kind::Array) {
				const size_t cap = std::min<size_t>(carr->arr.size(), 500);
				conns_out.reserve(cap);
				next_prev_conns.reserve(cap);
				for (size_t i = 0; i < cap; ++i) {
					const JsonVal& item = carr->arr[i];
					if (item.kind != JsonVal::Kind::Object) continue;
					ConnOut co;
					if (const JsonVal* v = item.get("id")) co.id = v->as_str();
					if (const JsonVal* v = item.get("download")) co.dl_bytes = v->as_u64(0);
					if (const JsonVal* v = item.get("upload")) co.ul_bytes = v->as_u64(0);
					if (!co.id.empty()) {
						if (data_dt_sec >= 0.05) {
							auto pit = prev_conns_snap.find(co.id);
							if (pit != prev_conns_snap.end()) {
								if (co.dl_bytes >= pit->second.dl) {
									co.dl_bps = static_cast<double>(co.dl_bytes - pit->second.dl) / data_dt_sec;
								}
								if (co.ul_bytes >= pit->second.ul) {
									co.ul_bps = static_cast<double>(co.ul_bytes - pit->second.ul) / data_dt_sec;
								}
							}
						}
						next_prev_conns[co.id] = PrevConnBytes{co.dl_bytes, co.ul_bytes};
					}
					if (const JsonVal* v = item.get("rule")) co.rule = v->as_str();
					if (const JsonVal* v = item.get("rulePayload")) co.rule_payload = v->as_str();
					if (const JsonVal* v = item.get("start")) co.start = v->as_str();
					if (const JsonVal* ch = item.get("chains"); ch && ch->kind == JsonVal::Kind::Array) {
						for (const auto& ce : ch->arr) co.chains.push_back(ce.as_str());
					}
					if (!co.chains.empty()) {
						co.final_node = co.chains.front();
						co.outbound = co.chains.back();
						if (co.chains.size() >= 2 && !group_names_set.empty()) {
							bool first_grp = group_names_set.contains(co.chains.front());
							bool last_grp = group_names_set.contains(co.chains.back());
							if (first_grp && !last_grp) {
								co.outbound = co.chains.front();
								co.final_node = co.chains.back();
							} else if (!first_grp && last_grp) {
								co.final_node = co.chains.front();
								co.outbound = co.chains.back();
							}
						}
					}
					if (const JsonVal* meta = item.get("metadata"); meta && meta->kind == JsonVal::Kind::Object) {
						if (const JsonVal* v = meta->get("sourceIP")) co.src_ip = v->as_str();
						if (const JsonVal* v = meta->get("sourcePort")) co.src_port = v->as_str();
						if (const JsonVal* v = meta->get("destinationIP")) co.dst_ip = v->as_str();
						if (const JsonVal* v = meta->get("destinationPort")) co.dst_port = v->as_str();
						if (const JsonVal* v = meta->get("host")) co.host = v->as_str();
						if (const JsonVal* v = meta->get("sniffHost")) co.sniff_host = v->as_str();
						if (const JsonVal* v = meta->get("network")) co.network = v->as_str();
						if (const JsonVal* v = meta->get("type")) co.type = v->as_str();
						if (const JsonVal* v = meta->get_any({"process", "processPath"})) co.process = v->as_str();
					}

					const std::string ob_key = !co.final_node.empty() ? co.final_node
					                         : (!co.outbound.empty() ? co.outbound : std::string("DIRECT"));
					const std::string c_key = !co.src_ip.empty() ? co.src_ip : std::string("unknown");
					std::string c_name = c_key;
					std::string c_mac;
					if (!co.src_ip.empty() && is_valid_ip(co.src_ip)) {
						std::string nip = normalize_ip(co.src_ip);
						auto cit = cli_lookup.find(nip);
						if (cit != cli_lookup.end()) {
							if (!cit->second.name.empty()) c_name = cit->second.name;
							if (!cit->second.mac.empty()) c_mac = cit->second.mac;
						}
					}
					co.client_name = c_name;
					co.client_mac = c_mac;
					auto& ca = cli_map[c_key];
					if (ca.ip.empty()) {
						ca.ip = c_key;
						ca.name = c_name;
						ca.mac = c_mac;
					} else {
						if ((ca.name.empty() || ca.name == ca.ip) && c_name != c_key) ca.name = c_name;
						if (ca.mac.empty() && !c_mac.empty()) ca.mac = c_mac;
					}
					++ca.active_conns;
					ca.dl_bytes += co.dl_bytes;
					ca.ul_bytes += co.ul_bytes;
					ca.dl_bps += co.dl_bps;
					ca.ul_bps += co.ul_bps;
					ca.ob_cnt[ob_key] += 1;
					std::string dom_lbl = !co.host.empty() ? co.host : co.dst_ip;
					if (!dom_lbl.empty()) {
						ca.dom_w[dom_lbl] += static_cast<double>(co.dl_bytes + co.ul_bytes + 1);
					}

					auto& oa = out_map[ob_key];
					if (oa.key.empty()) oa.key = ob_key;
					++oa.active_conns;
					oa.dl_bytes += co.dl_bytes;
					oa.ul_bytes += co.ul_bytes;
					oa.dl_bps += co.dl_bps;
					oa.ul_bps += co.ul_bps;

					std::string r_key = co.rule.empty()
						? std::string("MATCH")
						: (co.rule_payload.empty() ? co.rule : (co.rule + ":" + co.rule_payload));
					auto& ra = rule_map[r_key];
					if (ra.key.empty()) ra.key = r_key;
					++ra.active_conns;
					ra.dl_bytes += co.dl_bytes;
					ra.ul_bytes += co.ul_bytes;
					ra.dl_bps += co.dl_bps;
					ra.ul_bps += co.ul_bps;

					conns_out.push_back(std::move(co));
				}
			}
			{
				std::lock_guard<std::mutex> lk(mu_);
				prev_conns_ = std::move(next_prev_conns);
			}
		}
	}

	std::vector<ClientAcc> by_client;
	by_client.reserve(cli_map.size());
	for (auto& [_, v] : cli_map) by_client.push_back(std::move(v));
	std::sort(by_client.begin(), by_client.end(), [](const ClientAcc& a, const ClientAcc& b) {
		double sa = a.dl_bps + a.ul_bps, sb = b.dl_bps + b.ul_bps;
		if (sb != sa) return sb < sa;
		return (b.dl_bytes + b.ul_bytes) < (a.dl_bytes + a.ul_bytes);
	});

	std::vector<BucketAcc> by_outbound;
	by_outbound.reserve(out_map.size());
	for (auto& [_, v] : out_map) by_outbound.push_back(std::move(v));
	std::sort(by_outbound.begin(), by_outbound.end(), [](const BucketAcc& a, const BucketAcc& b) {
		double sa = a.dl_bps + a.ul_bps, sb = b.dl_bps + b.ul_bps;
		if (sb != sa) return sb < sa;
		return (b.dl_bytes + b.ul_bytes) < (a.dl_bytes + a.ul_bytes);
	});

	std::vector<BucketAcc> by_rule;
	by_rule.reserve(rule_map.size());
	for (auto& [_, v] : rule_map) by_rule.push_back(std::move(v));
	std::sort(by_rule.begin(), by_rule.end(), [](const BucketAcc& a, const BucketAcc& b) {
		double sa = a.dl_bps + a.ul_bps, sb = b.dl_bps + b.ul_bps;
		if (sb != sa) return sb < sa;
		return (b.dl_bytes + b.ul_bytes) < (a.dl_bytes + a.ul_bytes);
	});

	JsonWriter w(8192);
	w.begin_object();
	w.key("status");
	w.begin_object();
	w.kv_bool("detected", reachable);
	if (pkg.empty()) w.kv_null("pkg"); else w.kv_string("pkg", pkg);
	if (engine.empty()) w.kv_null("engine"); else w.kv_string("engine", engine);
	w.kv_string("api_url", api_url);
	w.kv_string("ui_url", ui_url);
	w.kv_bool("reachable", reachable);
	w.kv_bool("auth_ok", auth_ok);
	if (err_msg.empty()) w.kv_null("error"); else w.kv_string("error", err_msg);
	if (version.empty()) w.kv_null("version"); else w.kv_string("version", version);
	if (mode.empty()) w.kv_null("mode"); else w.kv_string("mode", mode);
	w.kv_bool("has_secret", !ep.secret.empty());
	w.kv_bool("monitoring_enabled", true);
	w.kv_string("clash_monitor_enabled", "1");
	w.end_object();

	w.key("summary");
	w.begin_object();
	w.kv_uint("active_connections", conns_out.size());
	w.kv_uint("total_dl_bytes", total_dl);
	w.kv_uint("total_ul_bytes", total_ul);
	w.kv_double("dl_bps", total_dl_bps, 1);
	w.kv_double("ul_bps", total_ul_bps, 1);
	w.kv_uint("memory_inuse", memory_inuse);
	w.end_object();

	w.key("groups");
	w.begin_array();
	for (const auto& g : groups) {
		w.begin_object();
		w.kv_string("name", g.name);
		w.kv_string("type", g.type);
		w.kv_string("now", g.now);
		w.key("all");
		w.begin_array();
		for (const auto& n : g.all) w.val_str(n);
		w.end_array();
		if (g.has_delay) w.kv_int("history_delay_ms", g.delay_ms);
		else w.kv_null("history_delay_ms");
		w.end_object();
	}
	w.end_array();

	w.key("nodes_delay");
	w.begin_object();
	for (const auto& [k, v] : nodes_delay) {
		w.kv_int(k, v);
	}
	w.end_object();

	w.key("connections");
	w.begin_array();
	for (const auto& c : conns_out) {
		w.begin_object();
		w.kv_string("id", c.id);
		w.kv_string("src_ip", c.src_ip);
		w.kv_string("src_port", c.src_port);
		w.kv_string("client_name", c.client_name.empty() ? (c.src_ip.empty() ? "unknown" : c.src_ip) : c.client_name);
		w.kv_string("client_mac", c.client_mac);
		w.kv_string("dst_ip", c.dst_ip);
		w.kv_string("dst_port", c.dst_port);
		w.kv_string("host", c.host);
		w.kv_string("sniff_host", c.sniff_host);
		w.kv_string("network", c.network);
		w.kv_string("type", c.type);
		w.kv_string("rule", c.rule);
		w.kv_string("rule_payload", c.rule_payload);
		w.key("chains");
		w.begin_array();
		for (const auto& ch : c.chains) w.val_str(ch);
		w.end_array();
		w.kv_string("outbound", c.outbound);
		w.kv_string("final_node", c.final_node);
		w.kv_uint("dl_bytes", c.dl_bytes);
		w.kv_uint("ul_bytes", c.ul_bytes);
		w.kv_double("dl_bps", c.dl_bps, 1);
		w.kv_double("ul_bps", c.ul_bps, 1);
		w.kv_string("start", c.start);
		w.kv_string("process", c.process);
		w.end_object();
	}
	w.end_array();

	w.key("by_client");
	w.begin_array();
	for (const auto& ca : by_client) {
		std::string top_ob;
		uint64_t best_cnt = 0;
		for (const auto& [ok_k, cnt] : ca.ob_cnt) {
			if (cnt > best_cnt) {
				best_cnt = cnt;
				top_ob = ok_k;
			}
		}
		std::vector<std::pair<std::string, double>> doms(ca.dom_w.begin(), ca.dom_w.end());
		std::sort(doms.begin(), doms.end(), [](const auto& a, const auto& b) { return b.second < a.second; });
		w.begin_object();
		w.kv_string("ip", ca.ip);
		w.kv_string("name", ca.name);
		w.kv_string("mac", ca.mac);
		w.kv_uint("active_conns", ca.active_conns);
		w.kv_double("dl_bps", ca.dl_bps, 1);
		w.kv_double("ul_bps", ca.ul_bps, 1);
		w.kv_uint("dl_bytes", ca.dl_bytes);
		w.kv_uint("ul_bytes", ca.ul_bytes);
		w.kv_string("top_outbound", top_ob);
		w.key("top_domains");
		w.begin_array();
		for (size_t i = 0; i < doms.size() && i < 5; ++i) w.val_str(doms[i].first);
		w.end_array();
		w.end_object();
	}
	w.end_array();

	w.key("by_outbound");
	w.begin_array();
	for (const auto& oa : by_outbound) {
		w.begin_object();
		w.kv_string("name", oa.key);
		w.kv_uint("active_conns", oa.active_conns);
		w.kv_double("dl_bps", oa.dl_bps, 1);
		w.kv_double("ul_bps", oa.ul_bps, 1);
		w.kv_uint("dl_bytes", oa.dl_bytes);
		w.kv_uint("ul_bytes", oa.ul_bytes);
		w.end_object();
	}
	w.end_array();

	w.key("by_rule");
	w.begin_array();
	for (const auto& ra : by_rule) {
		w.begin_object();
		w.kv_string("rule", ra.key);
		w.kv_uint("active_conns", ra.active_conns);
		w.kv_double("dl_bps", ra.dl_bps, 1);
		w.kv_double("ul_bps", ra.ul_bps, 1);
		w.kv_uint("dl_bytes", ra.dl_bytes);
		w.kv_uint("ul_bytes", ra.ul_bytes);
		w.end_object();
	}
	w.end_array();
	w.end_object();

	if (ok_out) *ok_out = true;
	return w.take();
}

std::string ProxyApiClient::get_rules_json() {
	if (!monitoring_enabled()) {
		JsonWriter w;
		w.begin_object();
		w.kv_bool("ok", false);
		w.kv_int("schema_version", 2);
		w.kv_bool("monitoring_enabled", false);
		w.kv_bool("clash_monitor_enabled", false);
		w.kv_string("status", "disabled");
		w.kv_string("error", "Clash monitoring is disabled");
		w.key("rules"); w.begin_array(); w.end_array();
		w.kv_int("total", 0);
		w.end_object();
		return w.take();
	}
	Endpoint ep = resolve_endpoint();
	auto resp = request_clash(ep, "GET", "/rules", "", 2500);
	if (!resp.ok()) {
		if (resp.status == 0) invalidate_discovery();
		JsonWriter w;
		w.begin_object();
		w.kv_bool("ok", false);
		w.kv_int("schema_version", 2);
		w.kv_string("error", format_http_error(resp));
		w.key("rules"); w.begin_array(); w.end_array();
		w.kv_int("total", 0);
		w.end_object();
		return w.take();
	}

	JsonVal root;
	if (!parse_json(resp.body, root) || root.kind != JsonVal::Kind::Object) {
		JsonWriter w;
		w.begin_object();
		w.kv_bool("ok", false);
		w.kv_int("schema_version", 2);
		w.kv_string("error", "Invalid JSON from Clash /rules");
		w.key("rules"); w.begin_array(); w.end_array();
		w.kv_int("total", 0);
		w.end_object();
		return w.take();
	}

	const JsonVal* arr = root.get("rules");
	JsonWriter w(16384);
	w.begin_object();
	w.kv_bool("ok", true);
	w.kv_int("schema_version", 2);
	w.key("rules");
	w.begin_array();
	int count = 0;
	if (arr && arr->kind == JsonVal::Kind::Array) {
		for (const auto& item : arr->arr) {
			if (item.kind != JsonVal::Kind::Object) continue;
			ParsedRule r;
			r.idx = count++;
			if (const JsonVal* v = item.get_any({"type", "rule"})) r.type = v->as_str();
			if (const JsonVal* v = item.get("payload")) r.payload = v->as_str();
			if (const JsonVal* v = item.get_any({"proxy", "outbound"})) r.proxy = v->as_str();
			write_rule_obj(w, r);
		}
	}
	w.end_array();
	w.kv_int("total", count);
	w.end_object();
	return w.take();
}

std::string ProxyApiClient::test_domain_json(std::string_view target_raw, std::string_view qtype_raw) {
	if (!monitoring_enabled()) {
		return build_monitoring_disabled_json();
	}
	std::string_view target = trim_sv(target_raw);
	std::string qtype = to_upper_ascii(trim_sv(qtype_raw));
	if (qtype.empty()) qtype = "A";

	auto make_err = [&](std::string_view err) {
		JsonWriter w;
		w.begin_object();
		w.kv_bool("ok", false);
		w.kv_int("schema_version", 2);
		w.kv_string("error", err);
		w.kv_string("target", target);
		w.kv_string("qtype", qtype);
		w.kv_null("matched_rule");
		w.kv_string("match_note", "none");
		w.key("possible_rulesets"); w.begin_array(); w.end_array();
		w.key("dns");
		w.begin_object();
		w.kv_bool("ok", false);
		w.key("answers"); w.begin_array(); w.end_array();
		w.kv_bool("has_fake_ip", false);
		w.kv_string("status", "error");
		w.kv_string("error", err);
		w.end_object();
		w.end_object();
		return w.take();
	};

	if (target.empty() || target.size() > 255 || has_ctrl_or_ws(target) ||
	    target.find('"') != std::string_view::npos || target.find('\'') != std::string_view::npos) {
		return make_err("Invalid target domain or IP");
	}
	if (qtype != "A" && qtype != "AAAA") {
		return make_err("Invalid qtype: expected A or AAAA");
	}

	Endpoint ep = resolve_endpoint();
	auto rules_resp = request_clash(ep, "GET", "/rules", "", 2500);
	if (!rules_resp.ok()) {
		if (rules_resp.status == 0) invalidate_discovery();
		return make_err(format_http_error(rules_resp));
	}

	JsonVal rules_root;
	if (!parse_json(rules_resp.body, rules_root) || rules_root.kind != JsonVal::Kind::Object) {
		return make_err("Invalid JSON from Clash /rules");
	}

	std::string norm_target = to_lower_ascii(target);
	const bool is_v4 = is_valid_ipv4(norm_target);
	const bool is_v6 = !is_v4 && is_valid_ipv6(norm_target);
	if (!is_v4 && !is_v6) {
		while (norm_target.size() > 1 && norm_target.back() == '.') norm_target.pop_back();
	}

	bool has_match = false;
	ParsedRule matched_rule;
	std::string match_note = "none";
	std::vector<std::string> possible_rulesets;

	auto add_possible_ruleset = [&](std::string_view name) {
		if (name.empty() || possible_rulesets.size() >= 12) return;
		for (const auto& existing : possible_rulesets) {
			if (existing == name) return;
		}
		possible_rulesets.emplace_back(name);
	};

	if (const JsonVal* arr = rules_root.get("rules"); arr && arr->kind == JsonVal::Kind::Array) {
		int idx = 0;
		for (const auto& item : arr->arr) {
			if (item.kind != JsonVal::Kind::Object) continue;
			ParsedRule r;
			r.idx = idx++;
			if (const JsonVal* v = item.get_any({"type", "rule"})) r.type = v->as_str();
			if (const JsonVal* v = item.get("payload")) r.payload = v->as_str();
			if (const JsonVal* v = item.get_any({"proxy", "outbound"})) r.proxy = v->as_str();

			std::string rtype_up = to_upper_ascii(trim_sv(r.type));
			std::string payload_lc = to_lower_ascii(trim_sv(r.payload));

			if (rtype_up == "RULE-SET" || rtype_up == "GEOSITE" || rtype_up == "GEOIP") {
				add_possible_ruleset(r.payload.empty() ? r.type : r.payload);
				continue;
			}

			if (rtype_up == "DOMAIN") {
				while (payload_lc.size() > 1 && payload_lc.back() == '.') payload_lc.pop_back();
				if (!is_v4 && !is_v6 && !payload_lc.empty() && norm_target == payload_lc) {
					matched_rule = std::move(r);
					has_match = true;
					match_note = "exact";
					break;
				}
			} else if (rtype_up == "DOMAIN-SUFFIX") {
				while (payload_lc.size() > 1 && payload_lc.back() == '.') payload_lc.pop_back();
				if (!payload_lc.empty() && payload_lc.front() == '.') payload_lc.erase(0, 1);
				if (!is_v4 && !is_v6 && !payload_lc.empty()) {
					if (norm_target == payload_lc ||
					    (norm_target.size() > payload_lc.size() &&
					     norm_target.ends_with(payload_lc) &&
					     norm_target[norm_target.size() - payload_lc.size() - 1] == '.')) {
						matched_rule = std::move(r);
						has_match = true;
						match_note = "exact";
						break;
					}
				}
			} else if (rtype_up == "DOMAIN-KEYWORD") {
				if (!is_v4 && !is_v6 && !payload_lc.empty() &&
				    norm_target.find(payload_lc) != std::string::npos) {
					matched_rule = std::move(r);
					has_match = true;
					match_note = "exact";
					break;
				}
			} else if (rtype_up == "IP-CIDR") {
				if (is_v4 && match_cidr_v4(norm_target, r.payload)) {
					matched_rule = std::move(r);
					has_match = true;
					match_note = "exact";
					break;
				}
			} else if (rtype_up == "IP-CIDR6") {
				if (is_v6 && match_cidr_v6(norm_target, r.payload)) {
					matched_rule = std::move(r);
					has_match = true;
					match_note = "exact";
					break;
				}
			} else if (rtype_up == "DEFAULT" || rtype_up == "LOGICAL") {
				auto sb = eval_singbox_payload(r.payload, rtype_up == "LOGICAL", norm_target, is_v4, is_v6);
				for (const auto& rs : sb.rulesets) {
					add_possible_ruleset(rs);
				}
				if (sb.matched) {
					matched_rule = std::move(r);
					has_match = true;
					match_note = "exact";
					break;
				}
			} else if (rtype_up == "MATCH" || rtype_up == "FINAL") {
				matched_rule = std::move(r);
				has_match = true;
				match_note = possible_rulesets.empty() ? "fallback_match" : "ruleset_possible";
				break;
			}
		}
	}

	if (!has_match && !possible_rulesets.empty()) {
		match_note = "ruleset_possible";
	}

	// Query Clash /dns/query?name=<urlenc>&type=<qtype> when target is a domain
	bool dns_ok = false;
	std::vector<std::string> dns_answers;
	bool has_fake_ip = false;
	std::string dns_status = "error";
	std::string dns_error;

	if (is_v4 || is_v6) {
		dns_status = "skipped_ip";
		has_fake_ip = is_v4 ? is_fake_ip_cidr(norm_target, "198.18.0.0/15")
		                    : match_cidr_v6(norm_target, "fc00::/18");
	} else {
		std::string dpath = "/dns/query?name=" + url_encode(norm_target) + "&type=" + qtype;
		auto dns_resp = request_clash(ep, "GET", dpath, "", 2000);
		if (dns_resp.status == 404 || dns_resp.status == 501 || dns_resp.status == 405) {
			dns_status = "unsupported";
			dns_error = "Clash /dns/query not supported";
		} else if (!dns_resp.ok()) {
			dns_status = "error";
			dns_error = format_http_error(dns_resp);
		} else {
			JsonVal djson;
			if (!parse_json(dns_resp.body, djson) || djson.kind != JsonVal::Kind::Object) {
				dns_status = "error";
				dns_error = "Invalid JSON from Clash /dns/query";
			} else {
				int64_t rcode = 0;
				if (const JsonVal* st = djson.get_any({"Status", "status"})) {
					if (st->kind == JsonVal::Kind::String) {
						dns_status = st->s_val;
					} else {
						rcode = st->as_i64(0);
						dns_status = rcode_to_status_str(rcode);
					}
				} else {
					dns_status = "NOERROR";
				}
				if (const JsonVal* ans = djson.get_any({"Answer", "answer"})) {
					if (ans->kind == JsonVal::Kind::Array) {
						for (const auto& entry : ans->arr) {
							std::string data;
							if (entry.kind == JsonVal::Kind::Object) {
								if (const JsonVal* dv = entry.get_any({"data", "Data"})) data = dv->as_str();
							} else if (entry.kind == JsonVal::Kind::String) {
								data = entry.s_val;
							}
							if (data.empty()) continue;
							if (is_fake_ip_cidr(data, "198.18.0.0/15") || match_cidr_v6(data, "fc00::/18")) {
								has_fake_ip = true;
							}
							dns_answers.push_back(std::move(data));
						}
					}
				}
				dns_ok = (rcode == 0 && (dns_status == "NOERROR" || !dns_answers.empty()));
			}
		}
	}

	JsonWriter w(2048);
	w.begin_object();
	w.kv_bool("ok", true);
	w.kv_int("schema_version", 2);
	w.kv_string("target", target);
	w.kv_string("qtype", qtype);
	w.key("matched_rule");
	if (has_match) write_rule_obj(w, matched_rule);
	else w.val_null();
	w.kv_string("match_note", match_note);
	w.key("possible_rulesets");
	w.begin_array();
	for (const auto& rs : possible_rulesets) w.val_str(rs);
	w.end_array();
	w.key("dns");
	w.begin_object();
	w.kv_bool("ok", dns_ok);
	w.key("answers");
	w.begin_array();
	for (const auto& a : dns_answers) w.val_str(a);
	w.end_array();
	w.kv_bool("has_fake_ip", has_fake_ip);
	w.kv_string("status", dns_status);
	w.kv_string("error", dns_error);
	w.end_object();
	w.end_object();
	return w.take();
}

std::string ProxyApiClient::get_providers_json() {
	if (!monitoring_enabled()) {
		JsonWriter w;
		w.begin_object();
		w.kv_bool("ok", false);
		w.kv_int("schema_version", 2);
		w.kv_bool("monitoring_enabled", false);
		w.kv_bool("clash_monitor_enabled", false);
		w.kv_string("status", "disabled");
		w.kv_string("error", "Clash monitoring is disabled");
		w.kv_bool("proxy_providers_supported", false);
		w.kv_bool("rule_providers_supported", false);
		w.key("proxy_providers"); w.begin_array(); w.end_array();
		w.key("rule_providers"); w.begin_array(); w.end_array();
		w.end_object();
		return w.take();
	}
	Endpoint ep = resolve_endpoint();
	auto px_resp = request_clash(ep, "GET", "/providers/proxies", "", 2200);
	auto rl_resp = request_clash(ep, "GET", "/providers/rules", "", 2200);

	const bool px_hard_fail = (px_resp.status == 0 || px_resp.status == 401 || px_resp.status == 403);
	const bool rl_hard_fail = (rl_resp.status == 0 || rl_resp.status == 401 || rl_resp.status == 403);
	if (px_hard_fail && rl_hard_fail) {
		if (px_resp.status == 0) invalidate_discovery();
		JsonWriter w;
		w.begin_object();
		w.kv_bool("ok", false);
		w.kv_int("schema_version", 2);
		w.kv_string("error", format_http_error(px_resp));
		w.kv_bool("proxy_providers_supported", false);
		w.kv_bool("rule_providers_supported", false);
		w.key("proxy_providers"); w.begin_array(); w.end_array();
		w.key("rule_providers"); w.begin_array(); w.end_array();
		w.end_object();
		return w.take();
	}

	struct ProxyProvItem {
		std::string name;
		std::string vehicle_type;
		int64_t count{0};
		std::string updated_at;
		bool has_sub{false};
		int64_t upload{0};
		int64_t download{0};
		int64_t total{0};
		int64_t expire{0};
	};
	struct RuleProvItem {
		std::string name;
		std::string vehicle_type;
		std::string behavior;
		int64_t rule_count{0};
		std::string updated_at;
	};

	bool px_supported = false;
	std::vector<ProxyProvItem> proxy_provs;
	if (px_resp.ok()) {
		JsonVal j;
		if (parse_json(px_resp.body, j) && j.kind == JsonVal::Kind::Object) {
			if (const JsonVal* provs = j.get("providers"); provs && provs->kind == JsonVal::Kind::Object) {
				px_supported = true;
				for (const auto& [k, pv] : provs->obj) {
					if (pv.kind != JsonVal::Kind::Object) continue;
					ProxyProvItem item;
					item.name = pv.get("name") ? pv.get("name")->as_str(k) : k;
					if (item.name.empty()) item.name = k;
					if (const JsonVal* vt = pv.get_any({"vehicleType", "vehicle_type"})) {
						item.vehicle_type = vt->as_str();
					}
					if (const JsonVal* arr = pv.get("proxies"); arr && arr->kind == JsonVal::Kind::Array) {
						item.count = static_cast<int64_t>(arr->arr.size());
					} else if (const JsonVal* cnt = pv.get("count")) {
						item.count = cnt->as_i64(0);
					}
					if (const JsonVal* upd = pv.get_any({"updatedAt", "updated_at"})) {
						item.updated_at = upd->as_str();
					}
					if (const JsonVal* sub = pv.get_any({"subscriptionInfo", "subscription_info"})) {
						if (sub->kind == JsonVal::Kind::Object && !sub->obj.empty()) {
							item.has_sub = true;
							if (const JsonVal* v = sub->get_any({"Upload", "upload"})) item.upload = v->as_i64(0);
							if (const JsonVal* v = sub->get_any({"Download", "download"})) item.download = v->as_i64(0);
							if (const JsonVal* v = sub->get_any({"Total", "total"})) item.total = v->as_i64(0);
							if (const JsonVal* v = sub->get_any({"Expire", "expire"})) item.expire = v->as_i64(0);
						}
					}
					proxy_provs.push_back(std::move(item));
				}
			}
		}
	}

	bool rl_supported = false;
	std::vector<RuleProvItem> rule_provs;
	if (rl_resp.ok()) {
		JsonVal j;
		if (parse_json(rl_resp.body, j) && j.kind == JsonVal::Kind::Object) {
			if (const JsonVal* provs = j.get("providers"); provs && provs->kind == JsonVal::Kind::Object) {
				rl_supported = true;
				for (const auto& [k, rv] : provs->obj) {
					if (rv.kind != JsonVal::Kind::Object) continue;
					RuleProvItem item;
					item.name = rv.get("name") ? rv.get("name")->as_str(k) : k;
					if (item.name.empty()) item.name = k;
					if (const JsonVal* vt = rv.get_any({"vehicleType", "vehicle_type"})) {
						item.vehicle_type = vt->as_str();
					}
					if (const JsonVal* beh = rv.get("behavior")) {
						item.behavior = beh->as_str();
					}
					if (const JsonVal* rc = rv.get_any({"ruleCount", "rule_count"})) {
						item.rule_count = rc->as_i64(0);
					}
					if (const JsonVal* upd = rv.get_any({"updatedAt", "updated_at"})) {
						item.updated_at = upd->as_str();
					}
					rule_provs.push_back(std::move(item));
				}
			}
		}
	}

	std::sort(proxy_provs.begin(), proxy_provs.end(), [](const auto& a, const auto& b) { return a.name < b.name; });
	std::sort(rule_provs.begin(), rule_provs.end(), [](const auto& a, const auto& b) { return a.name < b.name; });

	JsonWriter w(4096);
	w.begin_object();
	w.kv_bool("ok", true);
	w.kv_int("schema_version", 2);
	w.kv_bool("proxy_providers_supported", px_supported);
	w.kv_bool("rule_providers_supported", rl_supported);

	w.key("proxy_providers");
	w.begin_array();
	for (const auto& p : proxy_provs) {
		w.begin_object();
		w.kv_string("name", p.name);
		w.kv_string("vehicle_type", p.vehicle_type);
		w.kv_int("count", p.count);
		w.kv_string("updated_at", p.updated_at);
		w.key("subscription_info");
		if (p.has_sub) {
			w.begin_object();
			w.kv_int("upload", p.upload);
			w.kv_int("download", p.download);
			w.kv_int("total", p.total);
			w.kv_int("expire", p.expire);
			w.end_object();
		} else {
			w.val_null();
		}
		w.end_object();
	}
	w.end_array();

	w.key("rule_providers");
	w.begin_array();
	for (const auto& r : rule_provs) {
		w.begin_object();
		w.kv_string("name", r.name);
		w.kv_string("vehicle_type", r.vehicle_type);
		w.kv_string("behavior", r.behavior);
		w.kv_int("rule_count", r.rule_count);
		w.kv_string("updated_at", r.updated_at);
		w.end_object();
	}
	w.end_array();
	w.end_object();
	return w.take();
}

std::string ProxyApiClient::update_provider_json(std::string_view kind_raw, std::string_view name_raw) {
	if (!monitoring_enabled()) {
		return build_monitoring_disabled_json();
	}
	std::string kind = to_lower_ascii(trim_sv(kind_raw));
	if (kind == "proxy") kind = "proxies";
	else if (kind == "rule") kind = "rules";

	std::string_view name = trim_sv(name_raw);

	auto make_resp = [&](bool ok, int updated, int failed, std::string_view msg) {
		JsonWriter w;
		w.begin_object();
		w.kv_bool("ok", ok);
		w.kv_int("schema_version", 2);
		w.kv_string("kind", kind);
		w.kv_string("name", name);
		w.kv_int("updated", updated);
		w.kv_int("failed", failed);
		w.kv_string("message", msg);
		w.end_object();
		return w.take();
	};

	if (kind != "proxies" && kind != "rules") {
		return make_resp(false, 0, 0, "Invalid provider kind: expected proxies or rules");
	}
	if (name.empty() || name.size() > 256 || has_ctrl_chars(name)) {
		return make_resp(false, 0, 0, "Invalid provider name");
	}

	Endpoint ep = resolve_endpoint();
	if (name == "all") {
		auto list_resp = request_clash(ep, "GET", "/providers/" + kind, "", 2500);
		if (!list_resp.ok()) {
			if (list_resp.status == 0) invalidate_discovery();
			return make_resp(false, 0, 0, format_http_error(list_resp));
		}
		JsonVal j;
		if (!parse_json(list_resp.body, j) || j.kind != JsonVal::Kind::Object) {
			return make_resp(false, 0, 0, "Invalid JSON from Clash providers list");
		}
		const JsonVal* provs = j.get("providers");
		if (!provs || provs->kind != JsonVal::Kind::Object) {
			return make_resp(false, 0, 0, "No providers map in response");
		}
		std::vector<std::string> targets;
		for (const auto& [k, obj] : provs->obj) {
			if (obj.kind != JsonVal::Kind::Object) continue;
			std::string pname = obj.get("name") ? obj.get("name")->as_str(k) : k;
			if (pname.empty()) pname = k;
			std::string vt;
			if (const JsonVal* vtp = obj.get_any({"vehicleType", "vehicle_type"})) {
				vt = to_lower_ascii(vtp->as_str());
			}
			if (vt == "http" || vt == "url") {
				targets.push_back(std::move(pname));
			}
		}
		if (targets.empty()) {
			return make_resp(true, 0, 0, "No HTTP providers to update");
		}
		int updated = 0;
		int failed = 0;
		std::string last_err;
		for (const auto& t : targets) {
			std::string path = "/providers/" + kind + "/" + url_encode(t);
			auto uresp = request_clash(ep, "PUT", path, "", 8000);
			if (uresp.ok()) {
				++updated;
			} else {
				++failed;
				last_err = format_http_error(uresp);
			}
		}
		bool ok = (failed == 0 && updated > 0);
		std::string msg = ok
			? ("Updated " + std::to_string(updated) + " provider(s)")
			: ("Updated " + std::to_string(updated) + ", failed " + std::to_string(failed) +
			   (last_err.empty() ? "" : (": " + last_err)));
		return make_resp(ok, updated, failed, msg);
	}

	std::string path = "/providers/" + kind + "/" + url_encode(name);
	auto uresp = request_clash(ep, "PUT", path, "", 8000);
	if (!uresp.ok()) {
		if (uresp.status == 0) invalidate_discovery();
		return make_resp(false, 0, 1, format_http_error(uresp));
	}
	return make_resp(true, 1, 0, "Provider updated: " + std::string(name));
}

std::string ProxyApiClient::maintenance_json(std::string_view action_raw) {
	if (!monitoring_enabled()) {
		return build_monitoring_disabled_json();
	}
	std::string action = to_lower_ascii(trim_sv(action_raw));
	auto make_resp = [&](bool ok, std::string_view msg) {
		JsonWriter w;
		w.begin_object();
		w.kv_bool("ok", ok);
		w.kv_int("schema_version", 2);
		w.kv_string("action", action);
		w.kv_string("message", msg);
		w.end_object();
		return w.take();
	};

	if (action == "flush_fakeip") {
		Endpoint ep = resolve_endpoint();
		auto resp = request_clash(ep, "POST", "/cache/fakeip/flush", "", 3000);
		if (!resp.ok()) {
			if (resp.status == 0) invalidate_discovery();
			return make_resp(false, format_http_error(resp));
		}
		return make_resp(true, "FakeIP cache flushed");
	}

	if (action == "flush_dns") {
		Endpoint ep = resolve_endpoint();
		auto resp = request_clash(ep, "POST", "/cache/dns/flush", "", 3000);
		if (!resp.ok()) {
			if (resp.status == 0) invalidate_discovery();
			return make_resp(false, format_http_error(resp));
		}
		return make_resp(true, "Clash DNS cache flushed");
	}

	if (action == "reload_config") {
		Endpoint ep = resolve_endpoint();
		auto resp = request_clash(ep, "PUT", "/configs?force=true", "{}", 4000);
		if (resp.ok()) {
			invalidate_discovery();
			return make_resp(true, "Proxy config reloaded via Clash API");
		}
		if (resp.status == 401 || resp.status == 403) {
			return make_resp(false, format_http_error(resp));
		}
		std::string svc = detect_init_service();
		if (!svc.empty()) {
			auto res = run_exec_capture({"/etc/init.d/" + svc, "reload"}, 8000, 16384);
			if (!res.timed_out && res.exit_code == 0) {
				invalidate_discovery();
				return make_resp(true, "Reloaded " + svc + " service config");
			}
			return make_resp(false, res.timed_out
				? ("Timeout reloading " + svc)
				: ("Failed to reload " + svc + " (exit " + std::to_string(res.exit_code) + ")"));
		}
		return make_resp(false, format_http_error(resp));
	}

	if (action == "restart_service") {
		std::string svc = detect_init_service();
		if (svc.empty()) {
			return make_resp(false, "No supported proxy service init script found");
		}
		auto res = run_exec_capture({"/etc/init.d/" + svc, "restart"}, 12000, 16384);
		invalidate_discovery();
		if (!res.timed_out && res.exit_code == 0) {
			return make_resp(true, "Restarted " + svc + " service");
		}
		return make_resp(false, res.timed_out
			? ("Timeout restarting " + svc)
			: ("Failed to restart " + svc + " (exit " + std::to_string(res.exit_code) + ")"));
	}

	return make_resp(false, "Invalid maintenance action");
}

std::string ProxyApiClient::close_batch_json(const std::vector<std::string>& ids) {
	if (!monitoring_enabled()) {
		return build_monitoring_disabled_json();
	}
	const size_t total = std::min<size_t>(ids.size(), 200);
	auto make_resp = [&](bool ok, size_t closed, size_t failed, std::string_view msg) {
		JsonWriter w;
		w.begin_object();
		w.kv_bool("ok", ok);
		w.kv_int("schema_version", 2);
		w.kv_uint("closed", closed);
		w.kv_uint("failed", failed);
		w.kv_uint("total", total);
		w.kv_string("message", msg);
		w.end_object();
		return w.take();
	};

	if (total == 0) {
		return make_resp(false, 0, 0, "No connection IDs specified");
	}

	Endpoint ep = resolve_endpoint();
	size_t closed = 0;
	size_t failed = 0;
	std::string first_err;

	for (size_t i = 0; i < total; ++i) {
		std::string_view id = trim_sv(ids[i]);
		if (!is_valid_conn_id(id)) {
			++failed;
			if (first_err.empty()) first_err = "invalid connection ID";
			continue;
		}
		auto resp = request_clash(ep, "DELETE", "/connections/" + url_encode(id), "", 2000);
		if (resp.ok()) {
			++closed;
		} else {
			++failed;
			if (first_err.empty()) first_err = format_http_error(resp);
			if (resp.status == 0) {
				invalidate_discovery();
				failed += (total - i - 1);
				break;
			}
		}
	}

	bool ok = (closed > 0 || failed == 0);
	std::string msg = "Closed " + std::to_string(closed) + "/" + std::to_string(total) + " connections";
	if (!ok && !first_err.empty()) msg += ": " + first_err;
	return make_resp(ok, closed, failed, msg);
}

std::string ProxyApiClient::set_mode_json(std::string_view mode_raw) {
	if (!monitoring_enabled()) {
		return build_monitoring_disabled_json();
	}
	std::string mode = to_lower_ascii(trim_sv(mode_raw));
	auto make_resp = [&](bool ok, std::string_view status, std::string_view msg) {
		JsonWriter w;
		w.begin_object();
		w.kv_bool("ok", ok);
		w.kv_string("status", status);
		w.kv_int("schema_version", 2);
		w.kv_string("mode", mode);
		w.kv_string("message", msg);
		w.end_object();
		return w.take();
	};

	if (mode != "rule" && mode != "global" && mode != "direct") {
		return make_resp(false, "error", "Invalid mode: expected rule, global, or direct");
	}

	JsonWriter body;
	body.begin_object();
	body.kv_string("mode", mode);
	body.end_object();

	Endpoint ep = resolve_endpoint();
	auto resp = request_clash(ep, "PATCH", "/configs", body.view(), 2000);
	if (!resp.ok()) {
		if (resp.status == 0) invalidate_discovery();
		return make_resp(false, "error", format_http_error(resp));
	}
	return make_resp(true, "ok", "Proxy mode switched to " + mode);
}

std::string ProxyApiClient::select_node_json(std::string_view group_raw, std::string_view node_raw) {
	if (!monitoring_enabled()) {
		return build_monitoring_disabled_json();
	}
	std::string_view grp = trim_sv(group_raw);
	std::string_view node = trim_sv(node_raw);

	auto make_resp = [&](bool ok, std::string_view status, std::string_view msg) {
		JsonWriter w;
		w.begin_object();
		w.kv_bool("ok", ok);
		w.kv_string("status", status);
		w.kv_int("schema_version", 2);
		w.kv_string("group", grp);
		w.kv_string("node", node);
		w.kv_string("message", msg);
		w.end_object();
		return w.take();
	};

	if (grp.empty() || node.empty()) {
		return make_resp(false, "error", "Both group and node are required");
	}
	if (has_ctrl_chars(grp) || has_ctrl_chars(node)) {
		return make_resp(false, "error", "Invalid control characters in group or node name");
	}

	JsonWriter body;
	body.begin_object();
	body.kv_string("name", node);
	body.end_object();

	Endpoint ep = resolve_endpoint();
	auto resp = request_clash(ep, "PUT", "/proxies/" + url_encode(grp), body.view(), 2000);
	if (!resp.ok()) {
		if (resp.status == 0) invalidate_discovery();
		return make_resp(false, "error", format_http_error(resp));
	}
	return make_resp(true, "ok", std::string(grp) + " -> " + std::string(node));
}

std::string ProxyApiClient::test_delay_json(std::string_view name_raw, std::string_view url_raw, int timeout_ms) {
	if (!monitoring_enabled()) {
		return build_monitoring_disabled_json();
	}
	std::string_view name = trim_sv(name_raw);
	std::string_view test_url = trim_sv(url_raw);
	if (test_url.empty()) test_url = "https://www.gstatic.com/generate_204";
	if (timeout_ms <= 0) timeout_ms = 3000;
	if (timeout_ms < 500) timeout_ms = 500;
	if (timeout_ms > 10000) timeout_ms = 10000;

	auto make_resp = [&](bool ok, std::string_view status, int64_t delay, std::string_view msg) {
		JsonWriter w;
		w.begin_object();
		w.kv_bool("ok", ok);
		w.kv_string("status", status);
		w.kv_int("schema_version", 2);
		w.kv_string("name", name);
		w.kv_int("delay", delay);
		w.kv_string("message", msg);
		w.end_object();
		return w.take();
	};

	if (name.empty() || has_ctrl_chars(name)) {
		return make_resp(false, "error", 0, "Valid proxy/group name is required");
	}
	if (!is_valid_delay_test_url(test_url) || delay_url_resolves_to_private(test_url)) {
		return make_resp(false, "error", 0, "Invalid or disallowed delay test URL");
	}

	Endpoint ep = resolve_endpoint();
	std::string path = "/proxies/" + url_encode(name) +
	                   "/delay?url=" + url_encode(test_url) +
	                   "&timeout=" + std::to_string(timeout_ms);
	auto resp = request_clash(ep, "GET", path, "", timeout_ms + 2000);
	if (resp.status == 0 || resp.status == 401 || resp.status == 403) {
		if (resp.status == 0) invalidate_discovery();
		return make_resp(false, "error", 0, format_http_error(resp));
	}

	int64_t delay_ms = 0;
	if (resp.ok() && !resp.body.empty()) {
		JsonVal j;
		if (parse_json(resp.body, j) && j.kind == JsonVal::Kind::Object) {
			if (const JsonVal* d = j.get("delay")) delay_ms = std::max<int64_t>(0, d->as_i64(0));
		}
	}
	if (resp.ok() && delay_ms > 0) {
		return make_resp(true, "ok", delay_ms, std::to_string(delay_ms) + " ms");
	}
	return make_resp(true, "error", 0, resp.ok() ? "Delay test timed out" : format_http_error(resp));
}

std::string ProxyApiClient::close_conn_json(std::string_view id_raw) {
	if (!monitoring_enabled()) {
		return build_monitoring_disabled_json();
	}
	std::string_view cid = trim_sv(id_raw);
	bool is_all = (cid.empty() || cid == "all");

	auto make_resp = [&](bool ok, std::string_view status, std::string_view msg) {
		JsonWriter w;
		w.begin_object();
		w.kv_bool("ok", ok);
		w.kv_string("status", status);
		w.kv_int("schema_version", 2);
		w.kv_string("id", is_all ? "all" : cid);
		w.kv_string("message", msg);
		w.end_object();
		return w.take();
	};

	if (!is_all && !is_valid_conn_id(cid)) {
		return make_resp(false, "error", "Invalid connection ID");
	}

	Endpoint ep = resolve_endpoint();
	std::string path = is_all ? "/connections" : ("/connections/" + url_encode(cid));
	auto resp = request_clash(ep, "DELETE", path, "", 2000);
	if (!resp.ok()) {
		if (resp.status == 0) invalidate_discovery();
		return make_resp(false, "error", format_http_error(resp));
	}
	return make_resp(true, "ok", is_all ? "All proxy connections closed" : ("Closed connection " + std::string(cid)));
}

namespace {

UniqueFd connect_clash_ip(const std::string& target_ip, uint16_t port, int64_t deadline,
                          const std::function<bool()>& should_abort) {
	if (target_ip.empty() || port == 0) return {};
	int family = (target_ip.find(':') != std::string::npos) ? AF_INET6 : AF_INET;
	UniqueFd fd(::socket(family, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0));
	if (!fd) return {};

	struct sockaddr_storage ss {};
	socklen_t slen = 0;
	bool pton_ok = false;
	if (family == AF_INET) {
		auto* s4 = reinterpret_cast<struct sockaddr_in*>(&ss);
		s4->sin_family = AF_INET;
		s4->sin_port = htons(port);
		pton_ok = (::inet_pton(AF_INET, target_ip.c_str(), &s4->sin_addr) == 1);
		slen = sizeof(struct sockaddr_in);
	} else {
		auto* s6 = reinterpret_cast<struct sockaddr_in6*>(&ss);
		s6->sin6_family = AF_INET6;
		s6->sin6_port = htons(port);
		pton_ok = (::inet_pton(AF_INET6, target_ip.c_str(), &s6->sin6_addr) == 1);
		slen = sizeof(struct sockaddr_in6);
	}
	if (!pton_ok) return {};

	int rc = ::connect(fd.get(), reinterpret_cast<const struct sockaddr*>(&ss), slen);
	if (rc == 0) return fd;
	if (errno != EINPROGRESS) return {};

	while (true) {
		if (should_abort && should_abort()) return {};
		int rem = static_cast<int>(deadline - now_steady_ms());
		if (rem <= 0) return {};
		int slice = should_abort ? std::min(rem, 100) : rem;
		struct pollfd pfd { fd.get(), POLLOUT, 0 };
		int pr = ::poll(&pfd, 1, slice);
		if (pr < 0) {
			if (errno == EINTR) continue;
			return {};
		}
		if (pr == 0) {
			if (now_steady_ms() >= deadline) return {};
			continue;
		}
		int so_err = 0;
		socklen_t elen = sizeof(so_err);
		if (::getsockopt(fd.get(), SOL_SOCKET, SO_ERROR, &so_err, &elen) == 0 && so_err == 0) {
			return fd;
		}
		return {};
	}
}

UniqueFd connect_clash_socket(const std::string& host, uint16_t port, int timeout_ms,
                              const std::function<bool()>& should_abort = {}) {
	if (host.empty() || port == 0) return {};
	const int64_t deadline = now_steady_ms() + std::max(50, timeout_ms);

	if (is_valid_ip(host)) {
		return connect_clash_ip(host, port, deadline, should_abort);
	}
	if (to_lower_ascii(host) == "localhost") {
		if (auto fd4 = connect_clash_ip("127.0.0.1", port, deadline, should_abort)) return fd4;
		if (should_abort && should_abort()) return {};
		return connect_clash_ip("::1", port, deadline, should_abort);
	}
	if (std::string mapped = lookup_etc_hosts(host); !mapped.empty()) {
		return connect_clash_ip(mapped, port, deadline, should_abort);
	}

	struct addrinfo hints {};
	hints.ai_family = AF_UNSPEC;
	hints.ai_socktype = SOCK_STREAM;
	struct addrinfo* res = nullptr;
	std::string host_s(host);
	std::string port_s = std::to_string(port);
	if (::getaddrinfo(host_s.c_str(), port_s.c_str(), &hints, &res) != 0 || !res) {
		return {};
	}

	UniqueFd out;
	for (struct addrinfo* p = res; p != nullptr; p = p->ai_next) {
		if (should_abort && should_abort()) break;
		int rem = static_cast<int>(deadline - now_steady_ms());
		if (rem <= 0) break;
		UniqueFd cand(::socket(p->ai_family, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, p->ai_protocol));
		if (!cand) continue;
		int rc = ::connect(cand.get(), p->ai_addr, p->ai_addrlen);
		if (rc == 0) {
			out = std::move(cand);
			break;
		}
		if (errno != EINPROGRESS) continue;
		while (true) {
			if (should_abort && should_abort()) break;
			int rrem = static_cast<int>(deadline - now_steady_ms());
			if (rrem <= 0) break;
			int slice = should_abort ? std::min(rrem, 100) : rrem;
			struct pollfd pfd { cand.get(), POLLOUT, 0 };
			int pr = ::poll(&pfd, 1, slice);
			if (pr < 0 && errno == EINTR) continue;
			if (pr == 0) {
				if (now_steady_ms() >= deadline) break;
				continue;
			}
			if (pr > 0) {
				int so_err = 0;
				socklen_t elen = sizeof(so_err);
				if (::getsockopt(cand.get(), SOL_SOCKET, SO_ERROR, &so_err, &elen) == 0 && so_err == 0) {
					out = std::move(cand);
				}
			}
			break;
		}
		if (out) break;
	}
	::freeaddrinfo(res);
	return out;
}

std::string build_clash_get_req(std::string_view host, uint16_t port,
                                std::string_view path, std::string_view secret) {
	std::string req;
	req.reserve(256);
	req.append("GET ");
	req.append(path);
	req.append(" HTTP/1.1\r\nHost: ");
	if (host.find(':') != std::string_view::npos) {
		req.push_back('[');
		req.append(host);
		req.push_back(']');
	} else {
		req.append(host);
	}
	req.push_back(':');
	req.append(std::to_string(port));
	req.append("\r\nConnection: close\r\n");
	if (!secret.empty() && !has_crlf_or_nul(secret)) {
		req.append("Authorization: Bearer ");
		req.append(secret);
		req.append("\r\n");
	}
	req.append("\r\n");
	return req;
}

bool send_all_nonblock(int fd, std::string_view data, int64_t deadline,
                       const std::function<bool()>& should_abort = {}) {
	size_t sent = 0;
	while (sent < data.size()) {
		if (should_abort && should_abort()) return false;
		int rem = static_cast<int>(deadline - now_steady_ms());
		if (rem <= 0) return false;
		int slice = should_abort ? std::min(rem, 100) : rem;
		struct pollfd pfd { fd, POLLOUT, 0 };
		int pr = ::poll(&pfd, 1, slice);
		if (pr < 0) {
			if (errno == EINTR) continue;
			return false;
		}
		if (pr == 0) {
			if (now_steady_ms() >= deadline) return false;
			continue;
		}
		ssize_t w = ::send(fd, data.data() + sent, data.size() - sent, MSG_NOSIGNAL);
		if (w > 0) sent += static_cast<size_t>(w);
		else if (w < 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR)) continue;
		else return false;
	}
	return true;
}

}  // namespace

std::vector<ProxyLogEntry> ProxyApiClient::peek_clash_logs(const Endpoint& ep, std::string_view level,
                                                           int window_ms, bool& http_ok_out) {
	http_ok_out = false;
	std::vector<ProxyLogEntry> out;
	if (ep.host.empty() || ep.port == 0) return out;

	const int bounded_win = std::clamp(window_ms, 50, 250);
	const int64_t deadline = now_steady_ms() + bounded_win;
	UniqueFd fd = connect_clash_socket(ep.host, ep.port, bounded_win);
	if (!fd) return out;

	std::string req = build_clash_get_req(ep.host, ep.port,
	                                      "/logs?level=" + std::string(level), ep.secret);
	if (!send_all_nonblock(fd.get(), req, deadline)) return out;

	bool headers_parsed = false;
	bool is_chunked = false;
	enum class ChunkState { Size, Data, Crlf, Done };
	ChunkState cstate = ChunkState::Size;
	size_t chunk_rem = 0;

	std::string raw_in;
	std::string stream_lines;
	raw_in.reserve(16384);
	stream_lines.reserve(16384);

	auto consume_line = [&](std::string_view ln) {
		ln = trim_sv(ln);
		if (ln.empty() || out.size() >= 200) return;
		JsonVal j;
		if (parse_json(ln, j) && j.kind == JsonVal::Kind::Object) {
			ProxyLogEntry e;
			if (const JsonVal* ts = j.get_any({"time", "ts"})) e.ts = ts->as_str();
			if (e.ts.empty()) e.ts = current_hhmmss();
			std::string lvl = "info";
			if (const JsonVal* tp = j.get_any({"type", "level"})) lvl = normalize_log_level(tp->as_str());
			e.level = std::move(lvl);
			if (const JsonVal* pl = j.get_any({"payload", "msg", "message"})) e.payload = pl->as_str();
			if (e.payload.empty()) e.payload = std::string(ln);
			out.push_back(std::move(e));
		}
	};

	auto drain_lines = [&]() {
		size_t pos = 0;
		while (pos < stream_lines.size()) {
			size_t nl = stream_lines.find('\n', pos);
			if (nl == std::string::npos) break;
			consume_line(std::string_view(stream_lines).substr(pos, nl - pos));
			pos = nl + 1;
		}
		if (pos > 0) stream_lines.erase(0, pos);
	};

	auto feed_body_bytes = [&]() {
		if (!is_chunked) {
			stream_lines.append(raw_in);
			raw_in.clear();
			drain_lines();
			return;
		}
		while (!raw_in.empty() && cstate != ChunkState::Done) {
			if (cstate == ChunkState::Size) {
				size_t nl = raw_in.find("\r\n");
				if (nl == std::string::npos) break;
				std::string len_str = raw_in.substr(0, nl);
				size_t semi = len_str.find(';');
				if (semi != std::string::npos) len_str.resize(semi);
				unsigned long csz = std::strtoul(len_str.c_str(), nullptr, 16);
				raw_in.erase(0, nl + 2);
				if (csz == 0) {
					cstate = ChunkState::Done;
					break;
				}
				chunk_rem = static_cast<size_t>(csz);
				cstate = ChunkState::Data;
			} else if (cstate == ChunkState::Data) {
				size_t take = std::min(chunk_rem, raw_in.size());
				stream_lines.append(raw_in.data(), take);
				raw_in.erase(0, take);
				chunk_rem -= take;
				if (chunk_rem == 0) cstate = ChunkState::Crlf;
				drain_lines();
			} else if (cstate == ChunkState::Crlf) {
				if (raw_in.size() < 2) break;
				raw_in.erase(0, 2);
				cstate = ChunkState::Size;
			}
		}
	};

	char rbuf[8192];
	while (out.size() < 200) {
		int rem = static_cast<int>(deadline - now_steady_ms());
		if (rem <= 0) break;
		int wait_ms = (!out.empty() && headers_parsed) ? std::min(rem, 40) : rem;
		int pr = poll_fd_eintr(fd.get(), POLLIN, wait_ms);
		if (pr <= 0) break;

		bool got_eof = false;
		while (raw_in.size() < 262144) {
			ssize_t r = ::recv(fd.get(), rbuf, sizeof(rbuf), 0);
			if (r > 0) {
				raw_in.append(rbuf, static_cast<size_t>(r));
			} else if (r == 0) {
				got_eof = true;
				break;
			} else if (errno == EAGAIN || errno == EWOULDBLOCK) {
				break;
			} else if (errno == EINTR) {
				continue;
			} else {
				got_eof = true;
				break;
			}
		}

		if (!headers_parsed) {
			size_t hdr_end = raw_in.find("\r\n\r\n");
			if (hdr_end != std::string::npos) {
				std::string_view hdr(raw_in.data(), hdr_end);
				int status = 0;
				size_t sp1 = hdr.find(' ');
				if (sp1 != std::string_view::npos) {
					if (auto st = parse_i64(hdr.substr(sp1 + 1, 3))) status = static_cast<int>(*st);
				}
				if (status != 200) return out;
				http_ok_out = true;
				is_chunked = (to_lower_ascii(hdr).find("transfer-encoding: chunked") != std::string::npos);
				raw_in.erase(0, hdr_end + 4);
				headers_parsed = true;
			}
		}

		if (headers_parsed) {
			feed_body_bytes();
			if (cstate == ChunkState::Done) break;
		}
		if (got_eof) {
			if (headers_parsed && !stream_lines.empty()) {
				consume_line(stream_lines);
				stream_lines.clear();
			}
			break;
		}
	}
	return out;
}

std::string ProxyApiClient::get_logs_json(std::string_view level_raw, size_t limit) {
	if (!monitoring_enabled()) {
		JsonWriter w;
		w.begin_object();
		w.kv_bool("ok", false);
		w.kv_int("schema_version", 2);
		w.kv_bool("monitoring_enabled", false);
		w.kv_bool("clash_monitor_enabled", false);
		w.kv_string("status", "disabled");
		w.kv_string("error", "Clash API monitoring is disabled");
		w.kv_string("source", "");
		w.kv_string("level", normalize_log_level(level_raw));
		w.key("lines"); w.begin_array(); w.end_array();
		w.end_object();
		return w.take();
	}
	std::string level = normalize_log_level(level_raw);
	if (limit == 0) limit = 150;
	if (limit > 200) limit = 200;
	const int min_rank = level_severity_rank(level);

	Endpoint ep = resolve_endpoint();
	bool http_ok = false;
	auto peeked = peek_clash_logs(ep, level, 250, http_ok);

	std::vector<ProxyLogEntry> filtered;
	std::string source = "clash_api";

	if (http_ok) {
		std::lock_guard<std::mutex> lk(mu_);
		for (auto& item : peeked) {
			log_ring_.push_back(std::move(item));
			while (log_ring_.size() > 200) log_ring_.pop_front();
		}
		if (!log_ring_.empty()) {
			for (const auto& e : log_ring_) {
				if (level_severity_rank(e.level) >= min_rank) {
					filtered.push_back(e);
				}
			}
			if (filtered.size() > limit) {
				filtered.erase(filtered.begin(), filtered.end() - static_cast<ptrdiff_t>(limit));
			}
		}
	}

	if (!http_ok || (peeked.empty() && filtered.empty())) {
		source = "logread";
		filtered.clear();
		auto res = run_exec_capture(
			{"logread", "-e", "sing-box|mihomo|clash|podkop|homeproxy|nikki|truba_proxy|truba-proxy"},
			1500, 524288);
		if (res.timed_out || (res.exit_code != 0 && res.stdout_data.empty())) {
			res = run_exec_capture({"logread"}, 1500, 1048576);
		}
		if (!res.timed_out && !res.stdout_data.empty()) {
			size_t pos = 0;
			while (pos < res.stdout_data.size()) {
				size_t eol = res.stdout_data.find('\n', pos);
				if (eol == std::string::npos) eol = res.stdout_data.size();
				std::string_view line = trim_sv(std::string_view(res.stdout_data).substr(pos, eol - pos));
				pos = eol + 1;
				if (line.empty()) continue;

				std::string lc_line = to_lower_ascii(line);
				if (!contains_ci(lc_line, "sing-box") && !contains_ci(lc_line, "mihomo") &&
				    !contains_ci(lc_line, "clash") && !contains_ci(lc_line, "podkop") &&
				    !contains_ci(lc_line, "homeproxy") && !contains_ci(lc_line, "nikki") &&
				    !contains_ci(lc_line, "truba_proxy") && !contains_ci(lc_line, "truba-proxy")) {
					continue;
				}

				std::string entry_lvl = "info";
				if (contains_ci(lc_line, ".err") || contains_ci(lc_line, ".crit") ||
				    contains_ci(lc_line, ".alert") || contains_ci(lc_line, ".emerg") ||
				    contains_ci(lc_line, "error") || contains_ci(lc_line, "fatal") ||
				    contains_ci(lc_line, "panic")) {
					entry_lvl = "error";
				} else if (contains_ci(lc_line, ".warn") || contains_ci(lc_line, "warning") ||
				           contains_ci(lc_line, " warn")) {
					entry_lvl = "warning";
				} else if (contains_ci(lc_line, ".debug") || contains_ci(lc_line, "debug")) {
					entry_lvl = "debug";
				}

				if (level_severity_rank(entry_lvl) < min_rank) continue;

				// Extract HH:MM:SS if present in syslog prefix
				std::string ts;
				for (size_t i = 0; i + 8 <= std::min<size_t>(line.size(), 32); ++i) {
					if (std::isdigit(static_cast<unsigned char>(line[i])) &&
					    std::isdigit(static_cast<unsigned char>(line[i + 1])) &&
					    line[i + 2] == ':' &&
					    std::isdigit(static_cast<unsigned char>(line[i + 3])) &&
					    std::isdigit(static_cast<unsigned char>(line[i + 4])) &&
					    line[i + 5] == ':' &&
					    std::isdigit(static_cast<unsigned char>(line[i + 6])) &&
					    std::isdigit(static_cast<unsigned char>(line[i + 7]))) {
						ts = std::string(line.substr(i, 8));
						break;
					}
				}
				if (ts.empty()) ts = current_hhmmss();

				filtered.push_back(ProxyLogEntry{std::move(ts), std::move(entry_lvl), std::string(line)});
			}
			if (filtered.size() > limit) {
				filtered.erase(filtered.begin(), filtered.end() - static_cast<ptrdiff_t>(limit));
			}
		}
	}

	JsonWriter w(4096);
	w.begin_object();
	w.kv_bool("ok", true);
	w.kv_int("schema_version", 2);
	w.kv_string("source", source);
	w.kv_string("level", level);
	w.key("lines");
	w.begin_array();
	for (const auto& e : filtered) {
		w.begin_object();
		w.kv_string("ts", e.ts);
		w.kv_string("level", e.level);
		w.kv_string("payload", e.payload);
		w.end_object();
	}
	w.end_array();
	w.end_object();
	return w.take();
}

bool ProxyApiClient::parse_connections_totals(std::string_view body,
                                              uint64_t& dl_tot,
                                              uint64_t& ul_tot,
                                              uint64_t& active_conns) {
	if (parse_connections_live_fast(body, dl_tot, ul_tot, active_conns)) {
		if (dl_tot > 0 || ul_tot > 0 || active_conns == 0) {
			return true;
		}
		// Fall through to inspect per-connection upload/download if top-level totals were 0
	}

	JsonVal j;
	if (!parse_json(body, j) || j.kind != JsonVal::Kind::Object) return false;

	dl_tot = 0;
	ul_tot = 0;
	active_conns = 0;
	if (const JsonVal* dv = j.get("downloadTotal")) dl_tot = dv->as_u64(0);
	if (const JsonVal* uv = j.get("uploadTotal")) ul_tot = uv->as_u64(0);
	if (const JsonVal* cv = j.get("connections"); cv && cv->kind == JsonVal::Kind::Array) {
		active_conns = static_cast<uint64_t>(cv->arr.size());
		if (dl_tot == 0 && ul_tot == 0) {
			for (const auto& item : cv->arr) {
				if (item.kind != JsonVal::Kind::Object) continue;
				if (const JsonVal* cd = item.get("download")) dl_tot += cd->as_u64(0);
				if (const JsonVal* cu = item.get("upload")) ul_tot += cu->as_u64(0);
			}
		}
	}
	return true;
}

namespace {

std::string build_disabled_live_json(bool include_ring) {
	JsonWriter w(include_ring ? 512 : 384);
	w.begin_object();
	w.kv_string("type", "proxy_live");
	w.kv_int("schema_version", 2);
	w.kv_int("ts_ms", now_wall_ms());
	w.kv_double("dl_bps", 0.0, 1);
	w.kv_double("ul_bps", 0.0, 1);
	w.kv_uint("total_dl_bytes", 0);
	w.kv_uint("total_ul_bytes", 0);
	w.kv_uint("active_connections", 0);
	w.kv_bool("monitoring_enabled", false);
	w.kv_bool("clash_monitor_enabled", false);
	w.kv_string("status", "disabled");
	w.kv_bool("ok", false);
	if (include_ring) {
		w.key("ring");
		w.begin_array();
		w.end_array();
	}
	w.end_object();
	return w.take();
}

}  // namespace

std::string ProxyApiClient::build_live_sample_json(const ProxyLiveSample& sample,
                                                   bool include_ring,
                                                   const std::deque<ProxyLiveSample>* ring) {
	JsonWriter w(include_ring ? 2048 : 384);
	w.begin_object();
	w.kv_string("type", "proxy_live");
	w.kv_int("schema_version", 2);
	w.kv_int("ts_ms", sample.ts_ms);
	w.kv_double("dl_bps", sample.dl_bps, 1);
	w.kv_double("ul_bps", sample.ul_bps, 1);
	w.kv_uint("total_dl_bytes", sample.total_dl_bytes);
	w.kv_uint("total_ul_bytes", sample.total_ul_bytes);
	w.kv_uint("active_connections", sample.active_connections);
	w.kv_bool("monitoring_enabled", true);
	w.kv_bool("clash_monitor_enabled", true);
	w.kv_bool("ok", true);
	if (include_ring && ring) {
		w.key("ring");
		w.begin_array();
		for (const auto& s : *ring) {
			w.begin_object();
			w.kv_int("ts_ms", s.ts_ms);
			w.kv_double("dl_bps", s.dl_bps, 1);
			w.kv_double("ul_bps", s.ul_bps, 1);
			w.kv_uint("active_conns", s.active_connections);
			w.end_object();
		}
		w.end_array();
	}
	w.end_object();
	return w.take();
}

std::string ProxyApiClient::build_live_ring_json() {
	std::deque<ProxyLiveSample> ring_copy;
	{
		std::lock_guard<std::mutex> lk(mu_);
		if (!cfg_monitoring_enabled_) return build_disabled_live_json(true);
		if (live_ring_.empty()) return {};
		ring_copy = live_ring_;
	}
	return build_live_sample_json(ring_copy.back(), true, &ring_copy);
}

ProxyApiClient::TrafficStreamStatus ProxyApiClient::stream_traffic_live(
    std::stop_token st,
    std::function<void(std::string&&)> on_sample_json,
    std::function<bool()> keep_running) {
	if (!monitoring_enabled()) return TrafficStreamStatus::Stopped;
	Endpoint ep = resolve_endpoint();
	const uint64_t start_epoch = endpoint_epoch_.load(std::memory_order_acquire);
	auto should_abort = [&]() -> bool {
		if (st.stop_requested()) return true;
		if (!monitoring_enabled()) return true;
		if (keep_running && !keep_running()) return true;
		if (endpoint_epoch_.load(std::memory_order_acquire) != start_epoch) return true;
		return false;
	};

	if (should_abort()) return TrafficStreamStatus::Stopped;
	if (ep.host.empty() || ep.port == 0) return TrafficStreamStatus::Unavailable;

	UniqueFd fd = connect_clash_socket(ep.host, ep.port, 900, should_abort);
	if (!fd) {
		if (should_abort()) return TrafficStreamStatus::Stopped;
		invalidate_discovery();
		return TrafficStreamStatus::Unavailable;
	}

	std::string req = build_clash_get_req(ep.host, ep.port, "/traffic", ep.secret);
	if (!send_all_nonblock(fd.get(), req, now_steady_ms() + 900, should_abort)) {
		if (should_abort()) return TrafficStreamStatus::Stopped;
		invalidate_discovery();
		return TrafficStreamStatus::Unavailable;
	}

	bool headers_parsed = false;
	bool is_chunked = false;
	bool got_eof = false;
	std::string raw_in;
	raw_in.reserve(8192);
	char rbuf[8192];

	const int64_t hdr_deadline = now_steady_ms() + 1500;
	while (!headers_parsed) {
		if (should_abort()) return TrafficStreamStatus::Stopped;
		int rem = static_cast<int>(hdr_deadline - now_steady_ms());
		if (rem <= 0) {
			invalidate_discovery();
			return TrafficStreamStatus::Unavailable;
		}
		struct pollfd pfd { fd.get(), POLLIN, 0 };
		int pr = ::poll(&pfd, 1, std::min(rem, 150));
		if (pr < 0) {
			if (errno == EINTR) continue;
			invalidate_discovery();
			return TrafficStreamStatus::Unavailable;
		}
		if (pr == 0) continue;

		while (raw_in.size() < 32768) {
			ssize_t r = ::recv(fd.get(), rbuf, sizeof(rbuf), 0);
			if (r > 0) {
				raw_in.append(rbuf, static_cast<size_t>(r));
			} else if (r == 0) {
				got_eof = true;
				break;
			} else if (errno == EAGAIN || errno == EWOULDBLOCK) {
				break;
			} else if (errno == EINTR) {
				continue;
			} else {
				got_eof = true;
				break;
			}
		}

		size_t hdr_end = raw_in.find("\r\n\r\n");
		if (hdr_end != std::string::npos) {
			std::string_view hdr(raw_in.data(), hdr_end);
			int status = 0;
			size_t sp1 = hdr.find(' ');
			if (sp1 != std::string_view::npos) {
				if (auto code = parse_i64(hdr.substr(sp1 + 1, 3))) {
					status = static_cast<int>(*code);
				}
			}
			if (status == 401 || status == 403) return TrafficStreamStatus::AuthError;
			if (status == 404 || status == 405 || status == 501) return TrafficStreamStatus::Unsupported;
			if (status != 200) {
				if (status == 0) invalidate_discovery();
				return TrafficStreamStatus::Unavailable;
			}
			is_chunked = (to_lower_ascii(hdr).find("transfer-encoding: chunked") != std::string::npos);
			raw_in.erase(0, hdr_end + 4);
			headers_parsed = true;
			break;
		}
		if (got_eof) {
			invalidate_discovery();
			return TrafficStreamStatus::Unavailable;
		}
	}

	// Scoped background refresher for /connections metadata (active_connections & totals every ~3s)
	std::mutex meta_wake_mu;
	std::condition_variable_any meta_wake_cv;
	std::jthread meta_thr([this, ep, &meta_wake_mu, &meta_wake_cv](std::stop_token mst) {
		while (!mst.stop_requested()) {
			auto cresp = request_clash(ep, "GET", "/connections", "", 900);
			if (mst.stop_requested()) break;
			if (cresp.ok()) {
				uint64_t dl_tot = 0;
				uint64_t ul_tot = 0;
				uint64_t act = 0;
				if (parse_connections_totals(cresp.body, dl_tot, ul_tot, act)) {
					std::lock_guard<std::mutex> lk(mu_);
					if (!cfg_monitoring_enabled_) break;
					live_total_dl_ = dl_tot;
					live_total_ul_ = ul_tot;
					live_active_conns_ = act;
					prev_live_dl_ = dl_tot;
					prev_live_ul_ = ul_tot;
					prev_live_ts_ms_ = now_steady_ms();
					has_prev_live_ = true;
				}
			}
			std::unique_lock<std::mutex> mlk(meta_wake_mu);
			meta_wake_cv.wait_for(mlk, mst, std::chrono::seconds(3), [&mst]() {
				return mst.stop_requested();
			});
		}
	});

	enum class ChunkState { Size, Data, Crlf, Done };
	ChunkState cstate = ChunkState::Size;
	size_t chunk_rem = 0;
	std::string stream_lines;
	stream_lines.reserve(4096);
	int64_t last_sample_steady_ms = now_steady_ms();

	auto consume_line = [&](std::string_view ln) {
		ln = trim_sv(ln);
		if (ln.empty()) return;
		JsonVal j;
		if (!parse_json(ln, j) || j.kind != JsonVal::Kind::Object) return;
		const JsonVal* dv = j.get("down");
		const JsonVal* uv = j.get("up");
		if (!dv && !uv) return;

		double dl_bps = dv ? std::max(0.0, dv->as_f64(0.0)) : 0.0;
		double ul_bps = uv ? std::max(0.0, uv->as_f64(0.0)) : 0.0;
		const int64_t steady_now = now_steady_ms();
		const int64_t wall_now = now_wall_ms();
		last_sample_steady_ms = steady_now;

		ProxyLiveSample sample;
		{
			std::lock_guard<std::mutex> lk(mu_);
			if (!cfg_monitoring_enabled_) return;
			sample.ts_ms = wall_now;
			sample.dl_bps = dl_bps;
			sample.ul_bps = ul_bps;
			sample.total_dl_bytes = live_total_dl_;
			sample.total_ul_bytes = live_total_ul_;
			sample.active_connections = live_active_conns_;

			live_ring_.push_back(sample);
			while (live_ring_.size() > 60) {
				live_ring_.pop_front();
			}
			last_stream_sample_ms_ = steady_now;
		}

		if (on_sample_json) {
			on_sample_json(build_live_sample_json(sample, false, nullptr));
		}
	};

	auto drain_lines = [&]() {
		size_t pos = 0;
		while (pos < stream_lines.size()) {
			size_t nl = stream_lines.find('\n', pos);
			if (nl == std::string::npos) break;
			consume_line(std::string_view(stream_lines).substr(pos, nl - pos));
			pos = nl + 1;
		}
		if (pos > 0) stream_lines.erase(0, pos);
		if (stream_lines.size() > 65536) stream_lines.clear();
	};

	auto feed_body_bytes = [&]() {
		if (!is_chunked) {
			stream_lines.append(raw_in);
			raw_in.clear();
			drain_lines();
			return;
		}
		while (!raw_in.empty() && cstate != ChunkState::Done) {
			if (cstate == ChunkState::Size) {
				size_t nl = raw_in.find("\r\n");
				if (nl == std::string::npos) break;
				std::string len_str = raw_in.substr(0, nl);
				size_t semi = len_str.find(';');
				if (semi != std::string::npos) len_str.resize(semi);
				char* endp = nullptr;
				unsigned long csz = std::strtoul(len_str.c_str(), &endp, 16);
				raw_in.erase(0, nl + 2);
				if (endp == len_str.c_str() || csz == 0) {
					cstate = ChunkState::Done;
					break;
				}
				chunk_rem = static_cast<size_t>(csz);
				cstate = ChunkState::Data;
			} else if (cstate == ChunkState::Data) {
				size_t take = std::min(chunk_rem, raw_in.size());
				stream_lines.append(raw_in.data(), take);
				raw_in.erase(0, take);
				chunk_rem -= take;
				if (chunk_rem == 0) cstate = ChunkState::Crlf;
				drain_lines();
			} else if (cstate == ChunkState::Crlf) {
				if (raw_in.size() < 2) break;
				raw_in.erase(0, 2);
				cstate = ChunkState::Size;
			}
		}
	};

	while (true) {
		if (!raw_in.empty()) {
			feed_body_bytes();
		}
		if (cstate == ChunkState::Done || got_eof) {
			if (!stream_lines.empty()) {
				consume_line(stream_lines);
				stream_lines.clear();
			}
			return TrafficStreamStatus::StalledOrEnded;
		}
		if (should_abort()) return TrafficStreamStatus::Stopped;
		if ((now_steady_ms() - last_sample_steady_ms) > 3500) {
			return TrafficStreamStatus::StalledOrEnded;
		}

		struct pollfd pfd { fd.get(), POLLIN, 0 };
		int pr = ::poll(&pfd, 1, 500);
		if (should_abort()) return TrafficStreamStatus::Stopped;
		if (pr < 0) {
			if (errno == EINTR) continue;
			return TrafficStreamStatus::StalledOrEnded;
		}
		if (pr == 0) {
			if ((now_steady_ms() - last_sample_steady_ms) > 3500) {
				return TrafficStreamStatus::StalledOrEnded;
			}
			continue;
		}

		while (raw_in.size() < 262144) {
			ssize_t r = ::recv(fd.get(), rbuf, sizeof(rbuf), 0);
			if (r > 0) {
				raw_in.append(rbuf, static_cast<size_t>(r));
			} else if (r == 0) {
				got_eof = true;
				break;
			} else if (errno == EAGAIN || errno == EWOULDBLOCK) {
				break;
			} else if (errno == EINTR) {
				continue;
			} else {
				got_eof = true;
				break;
			}
		}
	}
}

std::string ProxyApiClient::collect_live_json(bool* ok_out, bool include_ring) {
	if (!monitoring_enabled()) {
		if (ok_out) *ok_out = false;
		return build_disabled_live_json(include_ring);
	}
	{
		ProxyLiveSample cached_sample;
		std::deque<ProxyLiveSample> ring_copy;
		bool use_cached = false;
		{
			std::lock_guard<std::mutex> lk(mu_);
			const int64_t steady_now = now_steady_ms();
			if (cfg_monitoring_enabled_ && last_stream_sample_ms_ > 0 &&
			    (steady_now - last_stream_sample_ms_) <= 1500 && !live_ring_.empty()) {
				cached_sample = live_ring_.back();
				if (include_ring) ring_copy = live_ring_;
				use_cached = true;
			}
		}
		if (use_cached) {
			if (ok_out) *ok_out = true;
			return build_live_sample_json(cached_sample, include_ring, include_ring ? &ring_copy : nullptr);
		}
	}

	Endpoint ep = resolve_endpoint();
	auto resp = request_clash(ep, "GET", "/connections", "", 900);
	const int64_t wall_ms = now_wall_ms();
	if (!resp.ok()) {
		if (resp.status == 0) invalidate_discovery();
		if (ok_out) *ok_out = false;
		JsonWriter w;
		w.begin_object();
		w.kv_string("type", "proxy_live");
		w.kv_int("schema_version", 2);
		w.kv_int("ts_ms", wall_ms);
		w.kv_double("dl_bps", 0.0, 1);
		w.kv_double("ul_bps", 0.0, 1);
		w.kv_uint("total_dl_bytes", 0);
		w.kv_uint("total_ul_bytes", 0);
		w.kv_uint("active_connections", 0);
		w.kv_bool("monitoring_enabled", true);
		w.kv_bool("clash_monitor_enabled", true);
		w.kv_bool("ok", false);
		w.kv_string("error", format_http_error(resp));
		w.end_object();
		return w.take();
	}

	uint64_t dl_tot = 0;
	uint64_t ul_tot = 0;
	uint64_t active_conns = 0;
	if (!parse_connections_totals(resp.body, dl_tot, ul_tot, active_conns)) {
		if (ok_out) *ok_out = false;
		JsonWriter w;
		w.begin_object();
		w.kv_string("type", "proxy_live");
		w.kv_int("schema_version", 2);
		w.kv_int("ts_ms", wall_ms);
		w.kv_double("dl_bps", 0.0, 1);
		w.kv_double("ul_bps", 0.0, 1);
		w.kv_uint("total_dl_bytes", 0);
		w.kv_uint("total_ul_bytes", 0);
		w.kv_uint("active_connections", 0);
		w.kv_bool("monitoring_enabled", true);
		w.kv_bool("clash_monitor_enabled", true);
		w.kv_bool("ok", false);
		w.kv_string("error", "Invalid JSON from Clash /connections");
		w.end_object();
		return w.take();
	}

	double dl_bps = 0.0;
	double ul_bps = 0.0;
	const int64_t steady_ms = now_steady_ms();
	ProxyLiveSample sample{wall_ms, dl_bps, ul_bps, dl_tot, ul_tot, active_conns};
	std::deque<ProxyLiveSample> ring_copy;
	{
		std::lock_guard<std::mutex> lk(mu_);
		if (!cfg_monitoring_enabled_) {
			if (ok_out) *ok_out = false;
			return build_disabled_live_json(include_ring);
		}
		if (has_prev_live_ && steady_ms > prev_live_ts_ms_) {
			double sec = static_cast<double>(steady_ms - prev_live_ts_ms_) / 1000.0;
			if (sec >= 0.02) {
				if (dl_tot >= prev_live_dl_) {
					dl_bps = static_cast<double>(dl_tot - prev_live_dl_) / sec;
				}
				if (ul_tot >= prev_live_ul_) {
					ul_bps = static_cast<double>(ul_tot - prev_live_ul_) / sec;
				}
			}
		}
		prev_live_dl_ = dl_tot;
		prev_live_ul_ = ul_tot;
		prev_live_ts_ms_ = steady_ms;
		has_prev_live_ = true;
		live_total_dl_ = dl_tot;
		live_total_ul_ = ul_tot;
		live_active_conns_ = active_conns;

		sample.dl_bps = dl_bps;
		sample.ul_bps = ul_bps;
		live_ring_.push_back(sample);
		while (live_ring_.size() > 60) {
			live_ring_.pop_front();
		}
		if (include_ring) {
			ring_copy = live_ring_;
		}
	}

	if (ok_out) *ok_out = true;
	return build_live_sample_json(sample, include_ring, include_ring ? &ring_copy : nullptr);
}

}  // namespace sm
