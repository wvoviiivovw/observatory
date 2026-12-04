#include "cgi_bridge.hpp"
#include "common.hpp"

#include <arpa/inet.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <string_view>

namespace sm {

namespace {

std::string sanitize_hdr_val(const char* raw) {
	if (!raw) return {};
	std::string out;
	size_t n = std::strlen(raw);
	if (n > 2048) n = 2048;
	out.reserve(n);
	for (size_t i = 0; i < n; ++i) {
		char c = raw[i];
		if (c == '\r' || c == '\n' || c == '\0') continue;
		out.push_back(c);
	}
	return out;
}

std::string qs_param(std::string_view qs, std::string_view key) {
	size_t pos = 0;
	while (pos < qs.size()) {
		size_t amp = qs.find('&', pos);
		std::string_view part = (amp == std::string_view::npos) ? qs.substr(pos) : qs.substr(pos, amp - pos);
		size_t eq = part.find('=');
		if (eq != std::string_view::npos && part.substr(0, eq) == key)
			return std::string(part.substr(eq + 1));
		if (amp == std::string_view::npos) break;
		pos = amp + 1;
	}
	return {};
}

const char* status_reason(int status) {
	switch (status) {
		case 200: return "OK";
		case 204: return "No Content";
		case 400: return "Bad Request";
		case 401: return "Unauthorized";
		case 403: return "Forbidden";
		case 404: return "Not Found";
		case 405: return "Method Not Allowed";
		case 500: return "Internal Server Error";
		case 502: return "Bad Gateway";
		case 503: return "Service Unavailable";
		case 504: return "Gateway Timeout";
		default: return (status >= 200 && status < 300) ? "OK" : "Error";
	}
}

void write_cgi_error(int status, const char* msg) {
	std::printf("Status: %d %s\r\nContent-Type: application/json; charset=utf-8\r\nCache-Control: no-store\r\n\r\n{\"ok\":false,\"error\":\"%s\"}\n", status, status_reason(status), msg);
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

std::string resolve_lan_ipv4_from_uci() {
	auto net = read_file_to_string("/etc/config/network", 65536);
	if (!net) return "127.0.0.1";

	bool in_lan_iface = false;
	size_t pos = 0;
	while (pos < net->size()) {
		size_t eol = net->find('\n', pos);
		if (eol == std::string::npos) eol = net->size();
		std::string_view raw_line = std::string_view(*net).substr(pos, eol - pos);
		pos = eol + 1;

		std::string_view line = trim_sv(strip_uci_comment(raw_line));
		if (line.empty()) continue;

		if (line.starts_with("config") && line.size() > 6 && (line[6] == ' ' || line[6] == '\t')) {
			std::string_view rest = trim_sv(line.substr(6));
			size_t sp = rest.find_first_of(" \t");
			std::string_view stype = (sp == std::string_view::npos) ? rest : rest.substr(0, sp);
			std::string_view sname = (sp == std::string_view::npos) ? std::string_view{} : unquote_sv(trim_sv(rest.substr(sp + 1)));
			in_lan_iface = (unquote_sv(stype) == "interface" && sname == "lan");
			continue;
		}
		if (!in_lan_iface) continue;
		if (!line.starts_with("option") || line.size() <= 6 || (line[6] != ' ' && line[6] != '\t')) {
			continue;
		}
		std::string_view rest = trim_sv(line.substr(6));
		size_t sp = rest.find_first_of(" \t");
		if (sp == std::string_view::npos) continue;
		std::string_view key = unquote_sv(trim_sv(rest.substr(0, sp)));
		std::string_view val = unquote_sv(trim_sv(rest.substr(sp + 1)));
		if (key == "ipaddr") {
			size_t sl = val.find('/');
			if (sl != std::string_view::npos) val = val.substr(0, sl);
			val = trim_sv(val);
			if (is_valid_ipv4(val)) {
				return std::string(val);
			}
		}
	}
	return "127.0.0.1";
}

void read_uci_daemon_endpoint(std::string& host_out, uint16_t& port_out) {
	host_out = "127.0.0.1";
	port_out = 9095;
	auto cfg = read_file_to_string("/etc/config/observatory", 32768);
	if (!cfg) return;

	std::string bind_cfg;
	size_t pos = 0;
	while (pos < cfg->size()) {
		size_t eol = cfg->find('\n', pos);
		if (eol == std::string::npos) eol = cfg->size();
		std::string_view raw_line = std::string_view(*cfg).substr(pos, eol - pos);
		pos = eol + 1;

		std::string_view line = trim_sv(strip_uci_comment(raw_line));
		if (line.empty()) continue;
		if (!line.starts_with("option") || line.size() <= 6 || (line[6] != ' ' && line[6] != '\t')) {
			continue;
		}
		std::string_view rest = trim_sv(line.substr(6));
		size_t space_idx = rest.find_first_of(" \t");
		if (space_idx == std::string_view::npos) continue;

		std::string_view key = unquote_sv(trim_sv(rest.substr(0, space_idx)));
		std::string_view val = unquote_sv(trim_sv(rest.substr(space_idx + 1)));
		if (key == "daemon_port") {
			if (auto p = parse_i64(val); p && *p >= 1 && *p <= 65535) {
				port_out = static_cast<uint16_t>(*p);
			}
		} else if (key == "daemon_bind") {
			bind_cfg = std::string(val);
		}
	}

	if (bind_cfg.empty() || bind_cfg == "0.0.0.0" || bind_cfg == "::" || bind_cfg == "*") {
		host_out = "127.0.0.1";
	} else if (is_valid_ipv4(bind_cfg)) {
		host_out = bind_cfg;
	} else if (to_lower_ascii(bind_cfg) == "lan") {
		host_out = resolve_lan_ipv4_from_uci();
	} else {
		host_out = "127.0.0.1";
	}
}

}  // namespace

int run_cgi_bridge() {
	std::string daemon_host;
	uint16_t daemon_port = 9095;
	read_uci_daemon_endpoint(daemon_host, daemon_port);
	const char* qs_env = std::getenv("QUERY_STRING");
	std::string_view qs = qs_env ? qs_env : "";
	std::string ep = qs_param(qs, "ep");
	std::string method = "GET";
	std::string path;

	if (ep == "health") path = "/api/health";
	else if (ep == "fast") {
		path = "/api/luci/fast";
		if (qs_param(qs, "include_ring") == "1") path += "?include_ring=1";
	} else if (ep == "snapshot") path = "/api/luci/snapshot";
	else if (ep == "proxy") path = "/api/luci/proxy";
	else if (ep == "limits") path = "/api/luci/limits";
	else if (ep == "incidents") path = "/api/luci/incidents";
	else if (ep == "rpc") {
		method = "POST";
		path = "/api/rpc";
	} else if (ep == "ws_ticket") {
		method = "POST";
		path = "/api/ws-ticket";
	} else if (ep == "history") {
		path = "/api/history";
		std::string range = qs_param(qs, "range");
		if (range == "1h" || range == "24h" || range == "7d" || range == "30d") {
			path += "?range=" + range;
		}
	} else if (ep == "history_clear") {
		method = "POST";
		path = "/api/history/clear";
	} else if (ep == "alerts") {
		path = "/api/alerts";
	} else if (ep == "alerts_ack") {
		method = "POST";
		path = "/api/alerts/ack";
	} else if (ep == "alerts_clear") {
		method = "POST";
		path = "/api/alerts/clear";
	} else if (ep == "proxy_rules") {
		path = "/api/proxy/rules";
	} else if (ep == "proxy_test_domain") {
		method = "POST";
		path = "/api/proxy/test-domain";
	} else if (ep == "proxy_providers") {
		path = "/api/proxy/providers";
	} else if (ep == "proxy_provider_update") {
		method = "POST";
		path = "/api/proxy/provider/update";
	} else if (ep == "proxy_maintenance") {
		method = "POST";
		path = "/api/proxy/maintenance";
	} else if (ep == "proxy_close_batch") {
		method = "POST";
		path = "/api/proxy/close-batch";
	} else if (ep == "proxy_logs") {
		path = "/api/proxy/logs";
		std::string lvl = to_lower_ascii(qs_param(qs, "level"));
		if (lvl == "warn") lvl = "warning";
		else if (lvl == "err") lvl = "error";
		std::string lim_s = qs_param(qs, "limit");
		std::string q;
		if (lvl == "debug" || lvl == "info" || lvl == "warning" || lvl == "error") {
			q += "level=" + lvl;
		}
		if (!lim_s.empty()) {
			if (auto lim = parse_u64(lim_s); lim && *lim >= 1 && *lim <= 200) {
				if (!q.empty()) q.push_back('&');
				q += "limit=" + std::to_string(*lim);
			}
		}
		if (!q.empty()) path += "?" + q;
	} else if (ep == "proxy_live") {
		path = "/api/proxy/live";
		if (qs_param(qs, "include_ring") == "1") {
			path += "?include_ring=1";
		}
	} else if (ep == "proxy_mode") {
		method = "POST";
		path = "/api/proxy/mode";
	} else if (ep == "proxy_select") {
		method = "POST";
		path = "/api/proxy/select";
	} else if (ep == "proxy_delay") {
		method = "POST";
		path = "/api/proxy/delay";
	} else if (ep == "proxy_close") {
		method = "POST";
		path = "/api/proxy/close";
	} else if (ep == "proxy_geo_upload") {
		method = "POST";
		path = "/api/proxy/geo/upload";
		auto is_safe_tok = [](std::string_view sv) {
			if (sv.empty() || sv.size() > 96) return false;
			for (unsigned char c : sv) {
				if (!(std::isalnum(c) || c == '.' || c == '_' || c == '-')) return false;
			}
			return true;
		};
		std::string gname = qs_param(qs, "name");
		std::string gkind = qs_param(qs, "kind");
		std::string gstor = qs_param(qs, "storage");
		std::string q;
		if (is_safe_tok(gname)) q += "name=" + gname;
		if (is_safe_tok(gkind)) {
			if (!q.empty()) q.push_back('&');
			q += "kind=" + gkind;
		}
		if (is_safe_tok(gstor)) {
			if (!q.empty()) q.push_back('&');
			q += "storage=" + gstor;
		}
		if (!q.empty()) path += "?" + q;
	} else if (ep == "proxy_geo_inspect" || ep == "proxy_geo_preview" || ep == "proxy_geo_search") {
		if (ep == "proxy_geo_inspect") path = "/api/proxy/geo/inspect";
		else if (ep == "proxy_geo_preview") path = "/api/proxy/geo/preview";
		else path = "/api/proxy/geo/search";
		// Forward only percent-encoded-safe values; the daemon re-validates
		// (strict decode + geo path allowlist + realpath) exactly as for inspect.
		auto is_safe_qv = [](std::string_view sv, size_t max_len) {
			if (sv.empty() || sv.size() > max_len) return false;
			for (unsigned char c : sv) {
				if (!(std::isalnum(c) || c == '%' || c == '.' || c == '_' || c == '-' ||
				      c == '/' || c == '@' || c == '!' || c == ':' || c == '~' ||
				      c == '*' || c == '\'' || c == '(' || c == ')' || c == '+')) return false;
			}
			return true;
		};
		std::string q;
		auto add = [&q](const char* k, const std::string& v) {
			if (!q.empty()) q.push_back('&');
			q += k;
			q.push_back('=');
			q += v;
		};
		std::string gpath = qs_param(qs, "path");
		std::string gkind = qs_param(qs, "kind");
		if (is_safe_qv(gpath, 1536)) add("path", gpath);
		if (is_safe_qv(gkind, 16)) add("kind", gkind);
		if (ep == "proxy_geo_preview") {
			std::string gtag = qs_param(qs, "tag");
			std::string glim = qs_param(qs, "limit");
			if (is_safe_qv(gtag, 384)) add("tag", gtag);
			if (auto lim = parse_u64(glim); lim && *lim >= 1 && *lim <= 1000) add("limit", std::to_string(*lim));
		} else if (ep == "proxy_geo_search") {
			std::string gq = qs_param(qs, "q");
			std::string gmode = qs_param(qs, "mode");
			std::string gcase = qs_param(qs, "case");
			std::string glim = qs_param(qs, "limit");
			if (is_safe_qv(gq, 768)) add("q", gq);
			if (is_safe_qv(gmode, 16)) add("mode", gmode);
			if (gcase == "1" || gcase == "0" || gcase == "true" || gcase == "false") add("case", gcase);
			if (auto lim = parse_u64(glim); lim && *lim >= 1 && *lim <= 500) add("limit", std::to_string(*lim));
		}
		if (!q.empty()) path += "?" + q;
	} else {
		write_cgi_error(400, "invalid_endpoint");
		return 0;
	}

	std::string body;
	if (method == "POST") {
		const char* rm = std::getenv("REQUEST_METHOD");
		if (!rm || std::string_view(rm) != "POST") {
			write_cgi_error(405, "method_not_allowed");
			return 0;
		}
		const char* cl_env = std::getenv("CONTENT_LENGTH");
		if (cl_env && !trim_sv(cl_env).empty()) {
			auto cl = parse_u64(cl_env);
			uint64_t max_body = (ep == "proxy_geo_upload") ? (128ull * 1024ull * 1024ull) : 65536ull;
			if (!cl || *cl > max_body) {
				write_cgi_error(400, "invalid_content_length");
				return 0;
			}
			body.resize(static_cast<size_t>(*cl));
			size_t got = 0;
			while (got < body.size()) {
				size_t r = std::fread(body.data() + got, 1, body.size() - got, stdin);
				if (r == 0) break;
				got += r;
			}
			body.resize(got);
		}
	}

	UniqueFd fd(::socket(AF_INET, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0));
	if (!fd) {
		write_cgi_error(503, "socket_failed");
		return 0;
	}

	sockaddr_in sa{};
	sa.sin_family = AF_INET;
	sa.sin_port = htons(daemon_port);
	if (::inet_pton(AF_INET, daemon_host.c_str(), &sa.sin_addr) != 1) {
		::inet_pton(AF_INET, "127.0.0.1", &sa.sin_addr);
		daemon_host = "127.0.0.1";
	}

	int timeout_ms = 4000;
	if (ep == "proxy_geo_upload") {
		timeout_ms = 30000;
	} else if (ep == "rpc") {
		timeout_ms = 70000;
	} else if (ep == "proxy_maintenance" || ep == "proxy_provider_update" ||
	    ep == "proxy_delay" || ep == "proxy_close_batch") {
		timeout_ms = 15000;
	}
	int64_t deadline = now_steady_ms() + timeout_ms;
	int rc = ::connect(fd.get(), reinterpret_cast<sockaddr*>(&sa), sizeof(sa));
	if (rc < 0) {
		if (errno != EINPROGRESS) {
			write_cgi_error(503, "daemon_unreachable");
			return 0;
		}
		if (poll_fd_eintr(fd.get(), POLLOUT, 1500) <= 0) {
			write_cgi_error(503, "daemon_connect_timeout");
			return 0;
		}
		int so_err = 0;
		socklen_t elen = sizeof(so_err);
		if (::getsockopt(fd.get(), SOL_SOCKET, SO_ERROR, &so_err, &elen) < 0 || so_err != 0) {
			write_cgi_error(503, "daemon_unreachable");
			return 0;
		}
	}

	std::string req = method + " " + path + " HTTP/1.1\r\nHost: " + daemon_host + ":" + std::to_string(daemon_port) + "\r\nConnection: close\r\n";
	std::string sid = sanitize_hdr_val(std::getenv("HTTP_X_SESSION_ID"));
	std::string cookie = sanitize_hdr_val(std::getenv("HTTP_COOKIE"));
	if (!sid.empty()) req += "X-Session-Id: " + sid + "\r\n";
	if (!cookie.empty()) req += "Cookie: " + cookie + "\r\n";
	if (!body.empty()) {
		const char* ctype = (ep == "proxy_geo_upload") ? "application/octet-stream" : "application/json";
		req += std::string("Content-Type: ") + ctype + "\r\nContent-Length: " + std::to_string(body.size()) + "\r\n";
	} else if (method == "POST") {
		req += "Content-Length: 0\r\n";
	}
	req += "\r\n";
	req += body;

	size_t sent = 0;
	while (sent < req.size()) {
		int rem = static_cast<int>(deadline - now_steady_ms());
		if (rem <= 0) {
			write_cgi_error(504, "daemon_write_timeout");
			return 0;
		}
		if (poll_fd_eintr(fd.get(), POLLOUT, rem) <= 0) {
			write_cgi_error(504, "daemon_write_timeout");
			return 0;
		}
		ssize_t w = ::send(fd.get(), req.data() + sent, req.size() - sent, MSG_NOSIGNAL);
		if (w > 0) sent += static_cast<size_t>(w);
		else if (w < 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR)) continue;
		else {
			write_cgi_error(502, "daemon_write_error");
			return 0;
		}
	}

	std::string raw;
	raw.reserve(32768);
	char rbuf[16384];
	bool timed_out = false;
	bool got_eof = false;
	std::optional<size_t> expected_total;

	while (raw.size() < 4 * 1024 * 1024) {
		if (!expected_total) {
			size_t he = raw.find("\r\n\r\n");
			if (he != std::string::npos) {
				std::string low_hdr = to_lower_ascii(std::string_view(raw.data(), he));
				size_t cl_pos = low_hdr.find("content-length:");
				if (cl_pos != std::string::npos) {
					size_t val_start = cl_pos + 15;
					size_t val_end = low_hdr.find("\r\n", val_start);
					if (val_end == std::string::npos) val_end = low_hdr.size();
					if (auto cl_val = parse_u64(std::string_view(low_hdr).substr(val_start, val_end - val_start))) {
						expected_total = he + 4 + static_cast<size_t>(*cl_val);
					}
				}
			}
		}
		if (expected_total && raw.size() >= *expected_total) {
			break;
		}

		int rem = static_cast<int>(deadline - now_steady_ms());
		if (rem <= 0) {
			timed_out = true;
			break;
		}
		int pr = poll_fd_eintr(fd.get(), POLLIN, rem);
		if (pr == 0) {
			timed_out = true;
			break;
		}
		if (pr < 0) break;
		ssize_t r = ::recv(fd.get(), rbuf, sizeof(rbuf), 0);
		if (r > 0) raw.append(rbuf, static_cast<size_t>(r));
		else if (r == 0) {
			got_eof = true;
			break;
		} else if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) continue;
		else break;
	}

	if (timed_out) {
		write_cgi_error(504, "daemon_read_timeout");
		return 0;
	}

	size_t hdr_end = raw.find("\r\n\r\n");
	if (hdr_end == std::string::npos) {
		write_cgi_error(502, "bad_daemon_response");
		return 0;
	}
	std::string_view hdr(raw.data(), hdr_end);
	int status = 200;
	size_t sp1 = hdr.find(' ');
	if (sp1 != std::string_view::npos) {
		if (auto st = parse_i64(hdr.substr(sp1 + 1, 3))) status = static_cast<int>(*st);
	}
	std::string_view resp_body(raw.data() + hdr_end + 4, raw.size() - (hdr_end + 4));
	if (expected_total && raw.size() < *expected_total) {
		write_cgi_error(502, "incomplete_daemon_response");
		return 0;
	}
	(void)got_eof;

	std::printf("Status: %d %s\r\nContent-Type: application/json; charset=utf-8\r\nCache-Control: no-store\r\n\r\n", status, status_reason(status));
	if (!resp_body.empty()) {
		std::fwrite(resp_body.data(), 1, resp_body.size(), stdout);
	}
	std::fflush(stdout);
	return 0;
}

}  // namespace sm
