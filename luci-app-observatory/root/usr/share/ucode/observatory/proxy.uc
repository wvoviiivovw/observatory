'use strict';

import * as fs from 'fs';
import * as uci from 'uci';
import { CLASH_PROBE_BACKOFF_MS, PROXY_META_CACHE_TTL_SEC, SCHEMA_VERSION, S } from 'observatory.state';
import { classify_iface_kind, decode_hex_ipv4, decode_hex_ipv6, find_bin, get_active_dnsmasq_conf_dirs, get_ip_client_lookup, get_local_ips_cached, get_uptime_ms, ip_in_cidr, is_fake_ip_addr, is_router_self_hostname, is_valid_ip, is_valid_ipv4, is_valid_ipv6, normalize_ip, now_ms, parse_json_relaxed, read_small_conf, read_observatory_proxy_settings, read_trimmed, run_cmd, sh_quote, split_host_port, strip_dot, url_encode_component } from 'observatory.common';
function extract_clash_ctrl_regex(raw) {
	let out = {
		clash_ctrl: null,
		clash_secret: null,
		external_ui: null,
		fakeip_cidr: null
	};
	if (!raw || type(raw) != 'string' || trim(raw) == '')
		return out;

	let ca_idx = index(raw, '"clash_api"');
	if (ca_idx < 0)
		ca_idx = index(raw, '"clash-api"');
	let search_buf = (ca_idx >= 0) ? substr(raw, ca_idx, 4096) : raw;

	let m_ctrl = match(search_buf, /"external[_-]controller"[ \t\r\n]*:[ \t\r\n]*"([^"]+)"/);
	if (!m_ctrl && ca_idx >= 0)
		m_ctrl = match(raw, /"external[_-]controller"[ \t\r\n]*:[ \t\r\n]*"([^"]+)"/);
	if (m_ctrl)
		out.clash_ctrl = trim(m_ctrl[1]);

	if (ca_idx >= 0) {
		let m_sec = match(search_buf, /"secret"[ \t\r\n]*:[ \t\r\n]*"([^"]*)"/);
		if (m_sec && trim(m_sec[1]) != '')
			out.clash_secret = trim(m_sec[1]);
	} else if (m_ctrl) {
		let ec_idx = index(raw, 'external_controller');
		if (ec_idx < 0) ec_idx = index(raw, 'external-controller');
		if (ec_idx >= 0) {
			let start_w = (ec_idx > 256) ? (ec_idx - 256) : 0;
			let m_sec2 = match(substr(raw, start_w, 1024), /"secret"[ \t\r\n]*:[ \t\r\n]*"([^"]*)"/);
			if (m_sec2 && trim(m_sec2[1]) != '')
				out.clash_secret = trim(m_sec2[1]);
		}
	}

	let m_ui = match(search_buf, /"external[_-]ui"[ \t\r\n]*:[ \t\r\n]*"([^"]+)"/);
	if (!m_ui && ca_idx >= 0)
		m_ui = match(raw, /"external[_-]ui"[ \t\r\n]*:[ \t\r\n]*"([^"]+)"/);
	if (m_ui)
		out.external_ui = trim(m_ui[1]);

	let m_fk = match(raw, /"inet4_range"[ \t\r\n]*:[ \t\r\n]*"([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+\/[0-9]+)"/);
	if (m_fk)
		out.fakeip_cidr = trim(m_fk[1]);

	if (out.clash_ctrl == null || out.clash_secret == null || out.external_ui == null || out.fakeip_cidr == null) {
		let lines = split(raw, '\n');
		for (let i = 0; i < length(lines); i++) {
			let tl = trim(lines[i]);
			if (tl == '' || substr(tl, 0, 1) == '#' || substr(tl, 0, 2) == '//')
				continue;
			if (out.clash_ctrl == null) {
				let cm = match(tl, /^external[-_]controller:[ \t]*['"]?([^'"# \t\r]+)['"]?/);
				if (cm) out.clash_ctrl = trim(cm[1]);
			}
			if (out.clash_secret == null) {
				let sm = match(tl, /^secret:[ \t]*['"]?([^'"#\r]+)['"]?/);
				if (sm && trim(sm[1]) != '') out.clash_secret = trim(sm[1]);
			}
			if (out.external_ui == null) {
				let um = match(tl, /^external[-_]ui:[ \t]*['"]?([^'"# \t\r]+)['"]?/);
				if (um) out.external_ui = trim(um[1]);
			}
			if (out.fakeip_cidr == null) {
				let fm = match(tl, /^fake-ip-range:[ \t]*['"]?([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+\/[0-9]+)['"]?/);
				if (fm) out.fakeip_cidr = trim(fm[1]);
			}
		}
	}
	return out;
}

function extract_url_host_port(url) {
	if (!url || type(url) != 'string')
		return { scheme: 'http', host: '', port: 9090 };
	let s = trim(url);
	let scheme = 'http';
	if (substr(lc(s), 0, 8) == 'https://') {
		scheme = 'https';
		s = substr(s, 8);
	} else if (substr(lc(s), 0, 7) == 'http://') {
		scheme = 'http';
		s = substr(s, 7);
	}
	let sl = index(s, '/');
	if (sl >= 0)
		s = substr(s, 0, sl);
	let sp = split_host_port(s);
	let port = (sp.port > 0 && sp.port <= 65535) ? sp.port : ((scheme == 'https') ? 443 : 9090);
	return { scheme: scheme, host: sp.ip, port: port };
}

function normalize_clash_url(addr) {
	if (addr == null)
		return '';
	let s = trim('' + addr);
	if (s == '')
		return '';
	while (length(s) > 0 && substr(s, length(s) - 1) == '/')
		s = substr(s, 0, length(s) - 1);
	let sl_ui = lc(s);
	if (length(sl_ui) >= 10 && substr(sl_ui, length(sl_ui) - 10) == '/zashboard')
		s = substr(s, 0, length(s) - 10);
	else if (length(sl_ui) >= 3 && substr(sl_ui, length(sl_ui) - 3) == '/ui')
		s = substr(s, 0, length(s) - 3);
	while (length(s) > 0 && substr(s, length(s) - 1) == '/')
		s = substr(s, 0, length(s) - 1);
	if (s == '')
		return '';

	let scheme = '';
	if (substr(lc(s), 0, 7) == 'http://') {
		scheme = 'http://';
		s = substr(s, 7);
	} else if (substr(lc(s), 0, 8) == 'https://') {
		scheme = 'https://';
		s = substr(s, 8);
	}
	if (substr(s, 0, 1) == ':')
		s = '127.0.0.1' + s;
	else if (substr(s, 0, 8) == '0.0.0.0:')
		s = '127.0.0.1:' + substr(s, 8);
	else if (substr(s, 0, 5) == '[::]:')
		s = '127.0.0.1:' + substr(s, 5);
	else if (substr(s, 0, 2) == '*:')
		s = '127.0.0.1:' + substr(s, 2);

	if (scheme == '')
		scheme = 'http://';
	return scheme + s;
}

function compute_clash_ui_url(api_url) {
	if (!api_url || trim('' + api_url) == '')
		return null;
	let norm = normalize_clash_url(api_url);
	if (norm == '')
		return null;
	let hp = extract_url_host_port(norm);
	let lhost = lc(hp.host || '');
	if (lhost == '' || lhost == '127.0.0.1' || lhost == 'localhost' || lhost == '::1' || lhost == '0.0.0.0') {
		let lips = get_local_ips_cached();
		if (length(lips) > 0)
			return hp.scheme + '://' + lips[0] + ':' + hp.port + '/ui/';
		return ':' + hp.port + '/ui/';
	}
	return norm + '/ui/';
}

function curl_clash_api(api_url, secret, method, path, body_json, timeout_s) {
	if (!read_observatory_proxy_settings().monitoring_enabled)
		return { ok: false, disabled: true, http_code: 0, data: null, raw: '', error: null };
	let base = normalize_clash_url(api_url);
	if (base == '' || match(base, /^https?:\/\/[^ \t\r\n]+$/) == null)
		return { ok: false, http_code: 0, data: null, raw: '', error: 'Invalid Clash API URL' };
	let m = uc(trim('' + (method || 'GET')));
	if (m != 'GET' && m != 'PATCH' && m != 'PUT' && m != 'DELETE' && m != 'POST')
		return { ok: false, http_code: 0, data: null, raw: '', error: 'Unsupported HTTP method: ' + m };
	let p = (path != null) ? ('' + path) : '/';
	if (p == '' || substr(p, 0, 1) != '/')
		p = '/' + p;
	if (match(p, /[\r\n]/) != null)
		return { ok: false, http_code: 0, data: null, raw: '', error: 'Invalid request path' };

	let sec = (secret != null) ? ('' + secret) : '';
	if (match(sec, /[\r\n]/) != null)
		sec = replace(sec, /[\r\n]/g, '');

	let body_str = null;
	if (body_json != null) {
		if (type(body_json) == 'object' || type(body_json) == 'array')
			body_str = sprintf('%J', body_json);
		else if (type(body_json) == 'string' && body_json != '')
			body_str = body_json;
	}

	let max_t = (timeout_s != null && timeout_s > 0) ? (timeout_s * 1.0) : 2.0;
	if (max_t < 1.0) max_t = 1.0;
	if (max_t > 20.0) max_t = 20.0;
	let int_t = int(max_t + 0.99);
	if (int_t < 2) int_t = 2;

	let full_url = base + p;
	let curl_bin = find_bin(['/usr/bin/curl', '/bin/curl', '/opt/bin/curl']);
	let ucf_bin = find_bin(['/bin/uclient-fetch', '/usr/bin/uclient-fetch']);
	let wget_bin = find_bin(['/usr/bin/wget', '/bin/wget']);

	let run_fetch_get_fallback = function(bin) {
		if (!bin || m != 'GET' || sec != '')
			return null;
		let fcmd = bin + ' -q -T ' + int_t + ' -O - ' + sh_quote(full_url) + ' 2>/dev/null';
		let fraw = run_cmd(fcmd);
		if (!fraw || trim(fraw) == '')
			return null;
		let fparsed = null;
		try { fparsed = json(trim(fraw)); } catch (e) { fparsed = null; }
		if (fparsed == null)
			return null;
		return { ok: true, http_code: 200, data: fparsed, raw: fraw, error: null };
	};

	if (curl_bin) {
		let hp_curl = extract_url_host_port(base);
		let use_v4 = (is_valid_ipv4(hp_curl.host) || (is_router_self_hostname(hp_curl.host) && index(hp_curl.host || '', ':') < 0));
		let cmd = curl_bin + ' -sS -X ' + m +
			(use_v4 ? ' -4' : '') +
			' --noproxy ' + sh_quote('*') +
			' -w "__HTTP:%{http_code}"' +
			' --connect-timeout 1' +
			' --max-time ' + int_t;
		let tmp_cfg = null;
		if (sec != '') {
			let esc_sec = replace(replace(sec, /\\/g, '\\\\'), /"/g, '\\"');
			let cfg_body = 'header = "Authorization: Bearer ' + esc_sec + '"\n';
			if (!S.curl_cfg_seq) S.curl_cfg_seq = 0;
			for (let attempt = 0; attempt < 5; attempt++) {
				S.curl_cfg_seq++;
				let cand = sprintf('/tmp/.obs_curl_%d_%d_%d.cfg', now_ms(), S.curl_cfg_seq, attempt);
				let cf = null;
				try { cf = fs.open(cand, 'wx', 384 /* 0600 */); } catch (e) { cf = null; }
				if (cf) {
					cf.write(cfg_body);
					cf.close();
					tmp_cfg = cand;
					break;
				}
			}
			if (!tmp_cfg)
				return { ok: false, http_code: 0, data: null, raw: '', error: 'failed to create temporary curl config' };
			cmd += ' -K ' + sh_quote(tmp_cfg);
		}
		if (body_str != null) {
			cmd += ' -H ' + sh_quote('Content-Type: application/json');
			cmd += ' -d ' + sh_quote(body_str);
		}
		cmd += ' ' + sh_quote(full_url) + ' 2>/dev/null';

		let raw = null;
		try {
			raw = run_cmd(cmd);
		} catch (e) {
			raw = null;
		}
		if (tmp_cfg != null) {
			try { fs.unlink(tmp_cfg); } catch (e) {}
		}
		let http_code = 0;
		let body_out = raw || '';

		if (raw != null) {
			let hidx = rindex(raw, '__HTTP:');
			if (hidx >= 0) {
				http_code = int(trim(substr(raw, hidx + 7)));
				body_out = substr(raw, 0, hidx);
				while (length(body_out) > 0) {
					let lc_end = substr(body_out, length(body_out) - 1, 1);
					if (lc_end == '\n' || lc_end == '\r')
						body_out = substr(body_out, 0, length(body_out) - 1);
					else
						break;
				}
			}
		}

		if (raw == null || http_code == 0) {
			if (m == 'GET' && sec == '') {
				let fb = run_fetch_get_fallback(ucf_bin) || run_fetch_get_fallback(wget_bin);
				if (fb != null)
					return fb;
			}
			return { ok: false, http_code: 0, data: null, raw: body_out, error: (raw == null) ? 'curl execution failed' : 'connection failed or timeout' };
		}

		if (http_code == 401 || http_code == 403)
			return { ok: false, http_code: http_code, data: null, raw: body_out, error: 'HTTP ' + http_code + ' unauthorized (check Clash API Secret)' };
		if (http_code < 200 || http_code >= 300) {
			let err_parsed = null;
			if (trim(body_out) != '') {
				try { err_parsed = json(trim(body_out)); } catch (e) { err_parsed = null; }
			}
			let emsg = (type(err_parsed) == 'object' && err_parsed.message)
				? ('' + err_parsed.message)
				: ('HTTP ' + http_code);
			return { ok: false, http_code: http_code, data: err_parsed, raw: body_out, error: emsg };
		}
		let parsed = null;
		if (trim(body_out) != '') {
			try { parsed = json(trim(body_out)); } catch (e) { parsed = null; }
		}
		return { ok: true, http_code: http_code, data: parsed, raw: body_out, error: null };
	}

	if (m == 'GET' && sec == '' && (ucf_bin || wget_bin)) {
		let fb = run_fetch_get_fallback(ucf_bin) || run_fetch_get_fallback(wget_bin);
		if (fb != null)
			return fb;
		return { ok: false, http_code: 0, data: null, raw: '', error: 'empty or invalid JSON response' };
	}
	if (sec != '')
		return { ok: false, http_code: 0, data: null, raw: '', error: 'curl binary is required when Clash API secret is configured' };
	if (m != 'GET')
		return { ok: false, http_code: 0, data: null, raw: '', error: 'curl binary is required for ' + m + ' requests' };
	return { ok: false, http_code: 0, data: null, raw: '', error: 'no HTTP client (curl/uclient-fetch/wget)' };
}

function build_clash_status(pinfo) {
	let p = pinfo || S.proxy_meta_cache.data;
	let cfg = read_observatory_proxy_settings();
	let api_url = S.clash_probe_status_cache.api_url || S.clash_working_url || ((p && p.clash_api_url) ? p.clash_api_url : null);
	if (!cfg.monitoring_enabled) {
		let manual_url = normalize_clash_url(cfg.clash_api_url);
		api_url = (manual_url != '') ? manual_url : null;
		return {
			detected: (p && p.detected) ? true : false,
			pkg: (p && p.package) ? p.package : null,
			engine: (p && p.engine) ? p.engine : null,
			api_url: api_url,
			ui_url: compute_clash_ui_url(api_url),
			reachable: false,
			auth_ok: null,
			error: null,
			monitoring_enabled: false,
			clash_monitor_enabled: '0'
		};
	}
	let ui_url = S.clash_probe_status_cache.ui_url || compute_clash_ui_url(api_url);
	return {
		detected: ((p && p.detected) || S.clash_probe_status_cache.reachable) ? true : false,
		pkg: (p && p.package) ? p.package : null,
		engine: (p && p.engine) ? p.engine : null,
		api_url: api_url,
		ui_url: ui_url,
		reachable: S.clash_probe_status_cache.reachable ? true : false,
		auth_ok: S.clash_probe_status_cache.auth_ok,
		error: S.clash_probe_status_cache.error,
		monitoring_enabled: true,
		clash_monitor_enabled: '1'
	};
}

function scan_listening_ports() {
	let cache_now = now_ms();
	if (S.listen_ports_cache.data != null && S.listen_ports_cache.ts > 0 &&
		(cache_now - S.listen_ports_cache.ts) >= 0 && (cache_now - S.listen_ports_cache.ts) < 5000)
		return S.listen_ports_cache.data;
	let ports = {};
	let bind_ips = {};
	let files = ['/proc/net/tcp', '/proc/net/tcp6'];
	for (let f = 0; f < length(files); f++) {
		let raw = fs.readfile(files[f]);
		if (!raw) continue;
		let lines = split(raw, '\n');
		for (let i = 1; i < length(lines); i++) {
			let line = trim(lines[i]);
			if (line == '') continue;
			if (index(line, ' 0A ') < 0 && index(line, '\t0A ') < 0)
				continue;
			let parts = split(line, /[ \t]+/);
			if (length(parts) < 4 || uc(parts[3]) != '0A')
				continue;
			let lp = split(parts[1], ':');
			if (length(lp) != 2) continue;
			let lport = hex(lp[1]);
			if (lport <= 0) continue;
			let pstr = '' + lport;
			ports[pstr] = true;
			let bip = '';
			if (length(lp[0]) == 8)
				bip = decode_hex_ipv4(lp[0]);
			else if (length(lp[0]) == 32)
				bip = decode_hex_ipv6(lp[0]);
			if (bip != '') {
				if (!exists(bind_ips, pstr))
					bind_ips[pstr] = [];
				if (index(bind_ips[pstr], bip) < 0)
					push(bind_ips[pstr], bip);
			}
		}
	}
	let out = { ports: ports, bind_ips: bind_ips };
	S.listen_ports_cache = { ts: now_ms(), data: out };
	return out;
}

function detect_proxy_dns_upstream(listen_map) {
	let extract_loopback = function(raw_srv) {
		if (!raw_srv) return null;
		let s = trim('' + raw_srv);
		if (s == '' || substr(s, 0, 1) == '#')
			return null;
		// Strip /domain/ prefix if present in server=/example.com/127.0.0.42
		if (substr(s, 0, 1) == '/') {
			let last_sl = -1;
			for (let i = length(s) - 1; i >= 0; i--) {
				if (substr(s, i, 1) == '/') {
					last_sl = i;
					break;
				}
			}
			if (last_sl >= 0)
				s = substr(s, last_sl + 1);
		}
		if (s == '') return null;
		let hash = index(s, '#');
		let ip = (hash >= 0) ? substr(s, 0, hash) : s;
		let port = (hash >= 0) ? substr(s, hash + 1) : '';
		if (ip == '127.0.0.1' && (port == '' || port == '53'))
			return null;
		if (substr(ip, 0, 4) == '127.' || ip == '::1')
			return (port != '' && port != '53') ? (ip + '#' + port) : ip;
		return null;
	};

	for (let i = length(S.dns_history) - 1; i >= 0 && i >= length(S.dns_history) - 80; i--) {
		let cand = extract_loopback(S.dns_history[i].upstream);
		if (cand)
			return cand;
	}

	let cur = uci.cursor();
	let found = null;
	cur.foreach('dhcp', 'dnsmasq', function(s) {
		if (found) return;
		if (type(s.server) == 'array') {
			for (let i = 0; i < length(s.server); i++) {
				let c = extract_loopback(s.server[i]);
				if (c) { found = c; return; }
			}
		} else if (s.server) {
			let c = extract_loopback(s.server);
			if (c) { found = c; return; }
		}
	});
	if (found) return found;

	let conf_files = [];
	let var_etc = fs.lsdir('/var/etc');
	if (var_etc) {
		for (let i = 0; i < length(var_etc); i++) {
			if (substr(var_etc[i], 0, 12) == 'dnsmasq.conf')
				push(conf_files, '/var/etc/' + var_etc[i]);
		}
	}
	let dirs = get_active_dnsmasq_conf_dirs(false);
	for (let i = 0; i < length(dirs); i++) {
		let d = dirs[i];
		let files = fs.lsdir(d);
		if (!files) continue;
		for (let j = 0; j < length(files); j++) {
			let fn = files[j];
			if (length(fn) > 5 && substr(fn, length(fn) - 5) == '.conf')
				push(conf_files, d + '/' + fn);
		}
	}
	for (let i = 0; i < length(conf_files); i++) {
		let raw = read_small_conf(conf_files[i]);
		if (!raw) continue;
		let lines = split(raw, '\n');
		for (let j = 0; j < length(lines); j++) {
			let m = match(trim(lines[j]), /^server=(.+)$/);
			if (m) {
				let c = extract_loopback(m[1]);
				if (c) return c;
			}
		}
	}

	let bind_ips_map = (type(listen_map) == 'object' && type(listen_map.bind_ips) == 'object') ? listen_map.bind_ips : {};
	if (exists(bind_ips_map, '53') && type(bind_ips_map['53']) == 'array') {
		let b53 = bind_ips_map['53'];
		for (let i = 0; i < length(b53); i++) {
			let bip = '' + b53[i];
			if (substr(bip, 0, 4) == '127.' && bip != '127.0.0.1')
				return bip;
		}
	}
	return null;
}

function inspect_proxy_uci_fallbacks() {
	let res = { clash_ctrl: null, clash_secret: null };
	let pkgs = ['truba_proxy', 'podkop', 'sing-box', 'homeproxy', 'nikki', 'openclash'];
	let cur = uci.cursor();
	if (!cur)
		return res;

	let inspect_sec = function(s) {
		if (type(s) != 'object')
			return;
		let url_keys = ['clash_api_listen', 'external_controller', 'external-controller', 'clash_api_url', 'api_listen', 'clash_ctrl', 'controller'];
		for (let i = 0; i < length(url_keys); i++) {
			let k = url_keys[i];
			if (res.clash_ctrl == null && exists(s, k) && s[k] != null && trim('' + s[k]) != '' && trim('' + s[k]) != '0')
				res.clash_ctrl = trim('' + s[k]);
		}
		let port_keys = ['clash_api_port', 'api_port', 'cn_port', 'external_controller_port', 'clash_port'];
		for (let i = 0; i < length(port_keys); i++) {
			let k = port_keys[i];
			if (res.clash_ctrl == null && exists(s, k) && s[k] != null) {
				let pt = int(s[k] || 0);
				if (pt > 0 && pt <= 65535)
					res.clash_ctrl = '127.0.0.1:' + pt;
			}
		}
		let sec_keys = ['clash_api_secret', 'clash_secret', 'api_secret', 'secret', 'dashboard_password'];
		for (let i = 0; i < length(sec_keys); i++) {
			let k = sec_keys[i];
			if (res.clash_secret == null && exists(s, k) && s[k] != null && trim('' + s[k]) != '')
				res.clash_secret = trim('' + s[k]);
		}
	};

	for (let p = 0; p < length(pkgs); p++) {
		let pkg_name = pkgs[p];
		try {
			if (!cur.load(pkg_name))
				continue;
			let all_s = null;
			try { all_s = cur.get_all(pkg_name); } catch (e2) { all_s = null; }
			if (type(all_s) == 'object') {
				let snames = keys(all_s);
				for (let j = 0; j < length(snames); j++)
					inspect_sec(all_s[snames[j]]);
			} else {
				try {
					cur.foreach(pkg_name, null, function(sec) {
						inspect_sec(sec);
					});
				} catch (e3) {}
			}
		} catch (e) {}
		if (res.clash_ctrl != null && res.clash_secret != null)
			break;
	}
	return res;
}

function detect_proxy_meta_cached(now_ts, listen_res) {
	let now_s = (now_ts != null && int(now_ts) > 0) ? int(now_ts) : time();
	if (S.proxy_meta_cache.data != null && (now_s - S.proxy_meta_cache.ts) < PROXY_META_CACHE_TTL_SEC) {
		let cached = S.proxy_meta_cache.data;
		let pids_ok = true;
		for (let i = 0; i < length(cached.pids); i++) {
			if (fs.stat('/proc/' + cached.pids[i]) == null) {
				pids_ok = false;
				break;
			}
		}
		if (pids_ok)
			return cached;
	}

	let engine = null;
	let pkg = null;
	let pids = [];
	let cfg_paths = [];
	let cfg_dirs = [];
	let cmdline_str = '';

	let add_cfg_file = function(fp) {
		if (!fp) return;
		let p = trim('' + fp);
		if (p != '' && index(cfg_paths, p) < 0)
			push(cfg_paths, p);
	};

	let add_cfg_dir = function(dp) {
		if (!dp) return;
		let d = trim('' + dp);
		while (length(d) > 1 && substr(d, length(d) - 1) == '/')
			d = substr(d, 0, length(d) - 1);
		if (d != '' && index(cfg_dirs, d) < 0)
			push(cfg_dirs, d);
	};

	let proc_entries = fs.lsdir('/proc');
	if (proc_entries) {
		for (let i = 0; i < length(proc_entries); i++) {
			let pid_s = proc_entries[i];
			if (!match(pid_s, /^[0-9]+$/))
				continue;
			let comm = lc(read_trimmed('/proc/' + pid_s + '/comm') || '');
			if (comm == '') continue;
			let eng_hit = null;
			if (comm == 'sing-box' || index(comm, 'sing-box') >= 0) eng_hit = 'sing-box';
			else if (comm == 'mihomo' || comm == 'clash-meta' || index(comm, 'mihomo') >= 0) eng_hit = 'mihomo';
			else if (comm == 'clash') eng_hit = 'clash';
			else if (comm == 'xray') eng_hit = 'xray';
			if (!eng_hit)
				continue;

			if (!engine || eng_hit == 'sing-box' || eng_hit == 'mihomo')
				engine = eng_hit;
			push(pids, int(pid_s));

			let cmd_raw = fs.readfile('/proc/' + pid_s + '/cmdline');
			if (cmd_raw) {
				let argv = [];
				let start_b = 0;
				let clen = length(cmd_raw);
				for (let b = 0; b <= clen; b++) {
					if (b == clen || ord(cmd_raw, b) == 0) {
						if (b > start_b)
							push(argv, substr(cmd_raw, start_b, b - start_b));
						start_b = b + 1;
					}
				}
				for (let j = 0; j < length(argv); j++) {
					let a = trim(argv[j]);
					if (a == '') continue;
					cmdline_str += ' ' + lc(a);
					if ((a == '-c' || a == '--config') && (j + 1) < length(argv)) {
						add_cfg_file(argv[j + 1]);
					} else if (substr(a, 0, 9) == '--config=') {
						add_cfg_file(substr(a, 9));
					} else if ((a == '-C' || a == '--config-directory' || a == '-D' || a == '--directory') && (j + 1) < length(argv)) {
						add_cfg_dir(argv[j + 1]);
					} else if (substr(a, 0, 19) == '--config-directory=') {
						add_cfg_dir(substr(a, 19));
					} else if (substr(a, 0, 12) == '--directory=') {
						add_cfg_dir(substr(a, 12));
					}
				}
			}
		}
	}

	if (index(cmdline_str, 'truba_proxy') >= 0) pkg = 'truba-proxy';
	else if (index(cmdline_str, 'podkop') >= 0) pkg = 'podkop';
	else if (index(cmdline_str, 'homeproxy') >= 0) pkg = 'homeproxy';
	else if (index(cmdline_str, 'openclash') >= 0) pkg = 'openclash';
	else if (index(cmdline_str, 'nikki') >= 0) pkg = 'nikki';
	else if (index(cmdline_str, 'passwall') >= 0) pkg = 'passwall';

	if (!pkg) {
		if (fs.stat('/etc/config/truba_proxy') != null && (fs.stat('/tmp/truba_proxy/config.json') != null || fs.stat('/var/run/truba_proxy.pid') != null || fs.stat('/tmp/truba_proxy/sing-box.pid') != null)) {
			pkg = 'truba-proxy';
		} else if (fs.stat('/etc/config/podkop') != null || fs.stat('/etc/init.d/podkop') != null || fs.stat('/etc/podkop') != null) {
			if (engine == 'sing-box' || fs.stat('/tmp/podkop') != null || fs.stat('/var/run/podkop') != null)
				pkg = 'podkop';
		} else if (fs.stat('/etc/config/homeproxy') != null && (engine == 'sing-box' || fs.stat('/var/run/homeproxy') != null)) {
			pkg = 'homeproxy';
		} else if (fs.stat('/etc/config/nikki') != null && (engine == 'mihomo' || fs.stat('/var/run/nikki') != null)) {
			pkg = 'nikki';
		} else if (fs.stat('/etc/config/openclash') != null && (engine != null || fs.stat('/var/run/openclash') != null)) {
			pkg = 'openclash';
		} else if (fs.stat('/etc/config/passwall') != null && (engine != null || fs.stat('/var/run/passwall') != null)) {
			pkg = 'passwall';
		}
	}

	let std_cfgs = [
		'/tmp/truba_proxy/config.json',
		'/etc/sing-box/config.json',
		'/var/etc/sing-box/config.json',
		'/tmp/sing-box/config.json',
		'/etc/podkop/config.json',
		'/tmp/podkop/config.json',
		'/var/etc/podkop/config.json',
		'/etc/homeproxy/sing-box.json',
		'/var/etc/homeproxy/sing-box-c.json',
		'/var/run/homeproxy/sing-box-c.json',
		'/etc/mihomo/config.yaml',
		'/etc/nikki/run/config.yaml',
		'/etc/openclash/config.yaml'
	];
	for (let i = 0; i < length(std_cfgs); i++)
		add_cfg_file(std_cfgs[i]);

	let std_dirs = [
		'/tmp/truba_proxy',
		'/etc/sing-box',
		'/etc/sing-box/conf.d',
		'/var/etc/sing-box',
		'/tmp/sing-box',
		'/var/run/sing-box',
		'/tmp/podkop',
		'/var/etc/podkop',
		'/var/run/podkop',
		'/etc/podkop',
		'/etc/homeproxy',
		'/var/etc/homeproxy',
		'/var/run/homeproxy',
		'/etc/nikki',
		'/etc/nikki/run',
		'/etc/openclash',
		'/etc/mihomo'
	];
	for (let i = 0; i < length(std_dirs); i++)
		add_cfg_dir(std_dirs[i]);

	for (let i = 0; i < length(cfg_dirs); i++) {
		let d = cfg_dirs[i];
		let dst = fs.stat(d);
		if (!dst || dst.type != 'directory')
			continue;
		let entries = fs.lsdir(d);
		if (!entries) continue;
		sort(entries);
		for (let j = 0; j < length(entries); j++) {
			let fn = entries[j];
			let lfn = lc(fn);
			let is_json = (length(lfn) > 5 && substr(lfn, length(lfn) - 5) == '.json');
			let is_yaml = (length(lfn) > 5 && substr(lfn, length(lfn) - 5) == '.yaml') ||
				(length(lfn) > 4 && substr(lfn, length(lfn) - 4) == '.yml');
			if (is_json || is_yaml)
				add_cfg_file(d + '/' + fn);
		}
	}

	let clash_ctrl = null;
	let clash_secret = null;
	let external_ui = null;
	let fakeip_cidr = '198.18.0.0/15';
	let cfg_dns_upstream = null;
	let scanned_count = 0;

	for (let i = 0; i < length(cfg_paths) && scanned_count < 32; i++) {
		let p = cfg_paths[i];
		let st = fs.stat(p);
		if (!st || st.type != 'file' || st.size <= 0)
			continue;
		scanned_count++;

		let raw = null;
		if (st.size <= 2097152) {
			raw = fs.readfile(p);
		} else {
			let fp = fs.open(p, 'r');
			if (fp) {
				raw = fp.read(262144);
				fp.close();
			}
		}
		if (!raw || trim(raw) == '')
			continue;

		let lp = lc(p);
		let tr = trim(raw);
		let is_json_like = (length(lp) > 5 && substr(lp, length(lp) - 5) == '.json') || substr(tr, 0, 1) == '{';

		if (st.size <= 2097152 && is_json_like) {
			let parsed = parse_json_relaxed(raw);
			if (type(parsed) == 'object') {
				let ca = null;
				if (type(parsed.experimental) == 'object' && type(parsed.experimental.clash_api) == 'object')
					ca = parsed.experimental.clash_api;
				else if (type(parsed.clash_api) == 'object')
					ca = parsed.clash_api;

				if (ca) {
					let ctrl_val = ca.external_controller || ca['external-controller'];
					if (ctrl_val != null && trim('' + ctrl_val) != '' && clash_ctrl == null)
						clash_ctrl = trim('' + ctrl_val);
					if (ca.secret != null && trim('' + ca.secret) != '' && clash_secret == null)
						clash_secret = trim('' + ca.secret);
					let ui_val = ca.external_ui || ca['external-ui'];
					if (ui_val != null && trim('' + ui_val) != '' && external_ui == null)
						external_ui = trim('' + ui_val);
				}

				if (clash_ctrl == null) {
					let top_ctrl = parsed.external_controller || parsed['external-controller'];
					if (top_ctrl != null && trim('' + top_ctrl) != '')
						clash_ctrl = trim('' + top_ctrl);
				}
				if (clash_secret == null && parsed.secret != null && trim('' + parsed.secret) != '')
					clash_secret = trim('' + parsed.secret);
				if (external_ui == null) {
					let top_ui = parsed.external_ui || parsed['external-ui'];
					if (top_ui != null && trim('' + top_ui) != '')
						external_ui = trim('' + top_ui);
				}

				if (type(parsed.dns) == 'object' && type(parsed.dns.fakeip) == 'object' && parsed.dns.fakeip.inet4_range)
					fakeip_cidr = '' + parsed.dns.fakeip.inet4_range;
				else if (parsed['fake-ip-range'])
					fakeip_cidr = '' + parsed['fake-ip-range'];

				if (type(parsed.inbounds) == 'array' && cfg_dns_upstream == null) {
					for (let k = 0; k < length(parsed.inbounds); k++) {
						let ib = parsed.inbounds[k];
						if (type(ib) == 'object' && (ib.type == 'direct' || ib.tag == 'dns-in') && ib.listen && substr('' + ib.listen, 0, 4) == '127.') {
							let lp_port = int(ib.listen_port || 53);
							cfg_dns_upstream = (lp_port != 53 && lp_port > 0) ? (ib.listen + '#' + lp_port) : ('' + ib.listen);
							break;
						}
					}
				}
			} else {
				let head_raw = (length(raw) > 262144) ? substr(raw, 0, 262144) : raw;
				let rx = extract_clash_ctrl_regex(head_raw);
				if (rx.clash_ctrl != null && clash_ctrl == null) clash_ctrl = rx.clash_ctrl;
				if (rx.clash_secret != null && clash_secret == null) clash_secret = rx.clash_secret;
				if (rx.external_ui != null && external_ui == null) external_ui = rx.external_ui;
				if (rx.fakeip_cidr != null) fakeip_cidr = rx.fakeip_cidr;
			}
		} else {
			let head_raw = (length(raw) > 262144) ? substr(raw, 0, 262144) : raw;
			let rx = extract_clash_ctrl_regex(head_raw);
			if (rx.clash_ctrl != null && clash_ctrl == null) clash_ctrl = rx.clash_ctrl;
			if (rx.clash_secret != null && clash_secret == null) clash_secret = rx.clash_secret;
			if (rx.external_ui != null && external_ui == null) external_ui = rx.external_ui;
			if (rx.fakeip_cidr != null) fakeip_cidr = rx.fakeip_cidr;
		}

		if (clash_ctrl != null && clash_secret != null && cfg_dns_upstream != null)
			break;
	}

	if (clash_ctrl == null || clash_secret == null) {
		let uci_fb = inspect_proxy_uci_fallbacks();
		if (clash_ctrl == null && uci_fb.clash_ctrl != null)
			clash_ctrl = uci_fb.clash_ctrl;
		if (clash_secret == null && uci_fb.clash_secret != null)
			clash_secret = uci_fb.clash_secret;
	}

	let manual_cfg = read_observatory_proxy_settings();
	let manual_url = normalize_clash_url(manual_cfg.clash_api_url);
	if (manual_cfg.clash_secret != '')
		clash_secret = manual_cfg.clash_secret;

	let local_ips = get_local_ips_cached();
	let bind_ips_map = (type(listen_res) == 'object' && type(listen_res.bind_ips) == 'object') ? listen_res.bind_ips : {};
	let clash_candidates = [];
	let push_cand = function(u) {
		let nu = normalize_clash_url(u);
		if (nu != '' && index(clash_candidates, nu) < 0)
			push(clash_candidates, nu);
	};
	let push_self_host_variants = function(hp, orig_url) {
		let pstr = '' + hp.port;
		if (exists(bind_ips_map, pstr) && type(bind_ips_map[pstr]) == 'array') {
			let bips = bind_ips_map[pstr];
			for (let j = 0; j < length(bips); j++) {
				let bip = '' + bips[j];
				if (bip != '0.0.0.0' && bip != '::' && bip != '*' && bip != '::1' && bip != '127.0.0.1') {
					let bu = (index(bip, ':') >= 0) ? (hp.scheme + '://[' + bip + ']:' + pstr) : (hp.scheme + '://' + bip + ':' + pstr);
					push_cand(bu);
				}
			}
		}
		for (let i = 0; i < length(local_ips); i++)
			push_cand(hp.scheme + '://' + local_ips[i] + ':' + pstr);
		push_cand(hp.scheme + '://127.0.0.1:' + pstr);
		if (orig_url != '')
			push_cand(orig_url);
	};

	// 1. Manual override from UCI
	let manual_hp_port = null;
	if (manual_url != '') {
		let mhp = extract_url_host_port(manual_url);
		manual_hp_port = '' + mhp.port;
		if (is_router_self_hostname(mhp.host))
			push_self_host_variants(mhp, manual_url);
		else
			push_cand(manual_url);
	}

	// 2. Detected controller from proxy config / UCI
	let ctrl_port = 9090;
	if (clash_ctrl != null && trim('' + clash_ctrl) != '') {
		let raw_ctrl = trim('' + clash_ctrl);
		let norm_ctrl = normalize_clash_url(raw_ctrl);
		if (norm_ctrl != '') {
			let hp = extract_url_host_port(norm_ctrl);
			ctrl_port = hp.port;
			let lraw = lc(raw_ctrl);
			let lhost = lc(hp.host || '');
			let is_wildcard = (substr(lraw, 0, 1) == ':' ||
				substr(lraw, 0, 8) == '0.0.0.0:' ||
				index(lraw, '//0.0.0.0:') >= 0 ||
				substr(lraw, 0, 5) == '[::]:' ||
				substr(lraw, 0, 2) == '*:' ||
				lhost == '0.0.0.0' || lhost == '::' || lhost == '*' || lhost == '');
			if (is_wildcard || is_router_self_hostname(lhost))
				push_self_host_variants(hp, is_wildcard ? '' : norm_ctrl);
			else
				push_cand(norm_ctrl);
		}
	}

	// 3. Non-wildcard bind IPs from listening ports scan + router LAN IPs + common fallback ports
	let scan_ports = [];
	let ctrl_port_s = '' + ctrl_port;
	push(scan_ports, ctrl_port_s);
	if (manual_hp_port != null && index(scan_ports, manual_hp_port) < 0) push(scan_ports, manual_hp_port);
	if (index(scan_ports, '9090') < 0) push(scan_ports, '9090');
	if (index(scan_ports, '9091') < 0) push(scan_ports, '9091');

	for (let sp = 0; sp < length(scan_ports); sp++) {
		let pstr = scan_ports[sp];
		if (!exists(bind_ips_map, pstr) || type(bind_ips_map[pstr]) != 'array')
			continue;
		let bips = bind_ips_map[pstr];
		for (let j = 0; j < length(bips); j++) {
			let bip = '' + bips[j];
			if (bip == '0.0.0.0' || bip == '::' || bip == '*') {
				for (let k = 0; k < length(local_ips); k++)
					push_cand('http://' + local_ips[k] + ':' + pstr);
				push_cand('http://127.0.0.1:' + pstr);
			} else if (bip != '::1') {
				let u = (index(bip, ':') >= 0) ? ('http://[' + bip + ']:' + pstr) : ('http://' + bip + ':' + pstr);
				push_cand(u);
			}
		}
	}

	for (let i = 0; i < length(local_ips); i++)
		push_cand('http://' + local_ips[i] + ':9090');
	push_cand('http://127.0.0.1:9090');
	push_cand('http://127.0.0.1:9091');
	push_cand('http://127.0.0.1:7890');

	let primary_url = (S.clash_working_url && index(clash_candidates, S.clash_working_url) >= 0)
		? S.clash_working_url
		: ((length(clash_candidates) > 0) ? clash_candidates[0] : 'http://127.0.0.1:9090');
	let primary_hp = extract_url_host_port(primary_url);

	let dns_upstream = detect_proxy_dns_upstream(listen_res) || cfg_dns_upstream;
	let detected = (engine != null || pkg != null || dns_upstream != null || manual_url != '' || clash_ctrl != null || S.clash_working_url != null);
	let name = '';
	if (engine && pkg) name = engine + ' (' + pkg + ')';
	else if (engine) name = engine;
	else if (pkg) name = pkg;
	else if (dns_upstream) name = 'local proxy';
	else if (manual_url != '') name = 'clash-api';

	let out = {
		detected: detected,
		name: name,
		engine: engine,
		package: pkg,
		pids: pids,
		clash_url: primary_url,
		clash_api_url: primary_url,
		clash_port: primary_hp.port,
		clash_candidates: clash_candidates,
		clash_secret: clash_secret,
		has_secret: (clash_secret != null && clash_secret != '') ? true : false,
		external_ui: external_ui,
		manual_clash_url: manual_url,
		dns_upstream: dns_upstream,
		fakeip_cidr: fakeip_cidr
	};
	S.proxy_meta_cache = { ts: now_s, data: out };
	return out;
}

function probe_clash_api(proxy_meta, arg2, arg3, arg4) {
	let listen_res = null;
	let now_ts = null;
	let force_probe = false;
	if (type(arg2) == 'int' || type(arg2) == 'double') {
		now_ts = int(arg2);
	} else if (type(arg2) == 'object') {
		listen_res = arg2;
	} else if (type(arg2) == 'bool') {
		force_probe = arg2;
	}
	if (type(arg3) == 'int' || type(arg3) == 'double') {
		now_ts = int(arg3);
	} else if (type(arg3) == 'bool') {
		force_probe = arg3;
	}
	if (type(arg4) == 'bool' && arg4)
		force_probe = true;

	let t_now = now_ms();
	let monitoring_cfg = read_observatory_proxy_settings();
	if (monitoring_cfg.monitoring_enabled && !force_probe && proxy_meta && S.clash_probe_result_cache.data != null && S.clash_probe_result_cache.ts_ms > 0 &&
		(t_now - S.clash_probe_result_cache.ts_ms) >= 0 && (t_now - S.clash_probe_result_cache.ts_ms) < 4000)
		return S.clash_probe_result_cache.data;

	if (!listen_res)
		listen_res = scan_listening_ports();
	if (now_ts == null || now_ts <= 0)
		now_ts = time();

	let ports_map = (type(listen_res) == 'object' && type(listen_res.ports) == 'object') ? listen_res.ports : (listen_res || {});
	let bind_ips_map = (type(listen_res) == 'object' && type(listen_res.bind_ips) == 'object') ? listen_res.bind_ips : {};

	let empty = {
		reachable: false,
		api_url: S.clash_working_url || (proxy_meta ? proxy_meta.clash_api_url : null),
		active_connections: 0,
		connections: [],
		by_flow: {},
		by_flow_noport: {},
		by_domain_ips: {},
		by_domain_outbound: {},
		by_domain_rule: {},
		by_domain_node: {},
		dest_ip_ports: {}
	};

	if (!monitoring_cfg.monitoring_enabled) {
		empty.monitoring_enabled = false;
		S.clash_working_url = null;
		S.clash_probe_result_cache = { ts_ms: 0, data: null };
		S.clash_backoff_until_ms = 0;
		S.clash_prev_conns = {};
		S.clash_prev_ts_ms = 0;
		S.clash_prev_totals = null;
		S.clash_last_full = null;
		S.clash_probe_status_cache = {
			ts: now_ts,
			api_url: (proxy_meta && proxy_meta.manual_clash_url) ? proxy_meta.manual_clash_url : null,
			ui_url: null,
			reachable: false,
			auth_ok: null,
			error: null
		};
		return empty;
	}

	if (!proxy_meta)
		return empty;

	if (!force_probe && t_now < S.clash_backoff_until_ms) {
		if (S.clash_probe_status_cache.auth_ok != false)
			S.clash_probe_status_cache.reachable = false;
		return empty;
	}

	let local_ips = get_local_ips_cached();
	let is_local_host = function(h) {
		if (is_router_self_hostname(h))
			return true;
		return (index(local_ips, h) >= 0);
	};

	let should_try_url = function(u, is_manual) {
		if (!u || u == '') return false;
		if (is_manual) return true;
		let hp = extract_url_host_port(u);
		if (!is_local_host(hp.host))
			return true;
		let pstr = '' + hp.port;
		if (length(keys(ports_map)) > 0 && !exists(ports_map, pstr))
			return false;
		if (exists(bind_ips_map, pstr) && type(bind_ips_map[pstr]) == 'array' && length(bind_ips_map[pstr]) > 0) {
			let bips = bind_ips_map[pstr];
			let has_wild = false;
			for (let i = 0; i < length(bips); i++) {
				if (bips[i] == '0.0.0.0' || bips[i] == '::' || bips[i] == '*') {
					has_wild = true;
					break;
				}
			}
			if (!has_wild) {
				if (is_valid_ipv4(hp.host) || is_valid_ipv6(hp.host)) {
					if (index(bips, hp.host) < 0)
						return false;
				}
			}
		}
		return true;
	};

	let try_urls = [];
	let manual_u = proxy_meta.manual_clash_url || '';
	if (S.clash_working_url && should_try_url(S.clash_working_url, (manual_u != '' && S.clash_working_url == manual_u)))
		push(try_urls, S.clash_working_url);

	let cands = (type(proxy_meta.clash_candidates) == 'array' && length(proxy_meta.clash_candidates) > 0)
		? proxy_meta.clash_candidates
		: [(proxy_meta.clash_api_url || 'http://127.0.0.1:9090')];

	for (let i = 0; i < length(cands); i++) {
		if (length(try_urls) >= 5)
			break;
		let cu = normalize_clash_url(cands[i]);
		if (cu == '' || index(try_urls, cu) >= 0)
			continue;
		if (should_try_url(cu, (manual_u != '' && cu == manual_u)))
			push(try_urls, cu);
	}

	if (length(try_urls) == 0) {
		let fallback_u = (manual_u != '') ? manual_u : (proxy_meta.clash_api_url || 'http://127.0.0.1:9090');
		let fallback_hp = extract_url_host_port(fallback_u);
		S.clash_working_url = null;
		S.clash_probe_result_cache = { ts_ms: 0, data: null };
		S.clash_backoff_until_ms = now_ms() + CLASH_PROBE_BACKOFF_MS;
		S.clash_probe_status_cache = {
			ts: now_ts,
			api_url: fallback_u,
			ui_url: compute_clash_ui_url(fallback_u),
			reachable: false,
			auth_ok: null,
			error: proxy_meta.detected ? ('Clash API port ' + fallback_hp.port + ' not listening') : null
		};
		return empty;
	}

	let preferred_display_url = (manual_u != '') ? manual_u : try_urls[0];
	let secret = (proxy_meta.clash_secret != null) ? ('' + proxy_meta.clash_secret) : '';
	let working = null;
	let parsed = null;
	let auth_err_resp = null;
	let last_err = null;

	for (let i = 0; i < length(try_urls); i++) {
		let cu = try_urls[i];
		let resp = curl_clash_api(cu, secret, 'GET', '/connections', null, 1.5);
		if (resp.ok && type(resp.data) == 'object' && type(resp.data.connections) == 'array') {
			working = cu;
			parsed = resp.data;
			break;
		}
		if (resp.http_code == 401 || resp.http_code == 403) {
			auth_err_resp = { url: cu, code: resp.http_code, error: resp.error };
			break;
		}
		if (resp.ok || resp.http_code == 200 || (i < 2 && resp.http_code == 0)) {
			let vresp = curl_clash_api(cu, secret, 'GET', '/version', null, 1.5);
			if (vresp.http_code == 401 || vresp.http_code == 403) {
				auth_err_resp = { url: cu, code: vresp.http_code, error: vresp.error };
				break;
			}
			if (vresp.ok && type(vresp.data) == 'object') {
				working = cu;
				if (vresp.data.version != null)
					S.clash_api_cache.version = '' + vresp.data.version;
				parsed = (type(resp.data) == 'object' && type(resp.data.connections) == 'array')
					? resp.data
					: { connections: [], downloadTotal: 0, uploadTotal: 0, memory: 0 };
				break;
			}
		}
		last_err = resp.error;
	}

	if (auth_err_resp != null) {
		S.clash_working_url = auth_err_resp.url;
		proxy_meta.clash_url = auth_err_resp.url;
		proxy_meta.clash_api_url = auth_err_resp.url;
		S.clash_probe_result_cache = { ts_ms: 0, data: null };
		S.clash_backoff_until_ms = now_ms() + CLASH_PROBE_BACKOFF_MS;
		S.clash_probe_status_cache = {
			ts: now_ts,
			api_url: auth_err_resp.url,
			ui_url: compute_clash_ui_url(auth_err_resp.url),
			reachable: true,
			auth_ok: false,
			error: auth_err_resp.error
		};
		return empty;
	}

	if (parsed == null || working == null) {
		S.clash_working_url = null;
		S.clash_probe_result_cache = { ts_ms: 0, data: null };
		S.clash_backoff_until_ms = now_ms() + CLASH_PROBE_BACKOFF_MS;
		S.clash_probe_status_cache = {
			ts: now_ts,
			api_url: preferred_display_url,
			ui_url: compute_clash_ui_url(preferred_display_url),
			reachable: false,
			auth_ok: null,
			error: last_err || 'Clash API unreachable'
		};
		return empty;
	}

	S.clash_working_url = working;
	proxy_meta.clash_url = working;
	proxy_meta.clash_api_url = working;
	let ui_url = compute_clash_ui_url(working);

	let cur_ms = get_uptime_ms();
	if (cur_ms <= 0)
		cur_ms = now_ts * 1000;
	let dt_ms = (S.clash_prev_ts_ms > 0) ? (cur_ms - S.clash_prev_ts_ms) : 0;
	let dt_s = (dt_ms > 50 && dt_ms <= 120000) ? (dt_ms / 1000.0) : 0;

	let conns = parsed.connections;
	let by_flow = {};
	let by_flow_noport = {};
	let by_domain_ips = {};
	let by_domain_outbound = {};
	let by_domain_rule = {};
	let by_domain_node = {};
	let dest_ip_ports = {};
	let fakeip_cidr = proxy_meta.fakeip_cidr || '198.18.0.0/15';
	let eng_lc = lc('' + (proxy_meta.engine || ''));
	let new_prev_conns = {};
	let rich_conns = [];
	let sum_dl_bps = 0;
	let sum_ul_bps = 0;

	for (let i = 0; i < length(conns); i++) {
		let c = conns[i];
		if (type(c) != 'object' || type(c.metadata) != 'object')
			continue;
		let m = c.metadata;
		let net = lc(trim('' + (m.network || 'tcp')));
		let conn_type = trim('' + (m.type || ''));
		let sip = trim('' + (m.sourceIP || ''));
		let sport = int(m.sourcePort || 0);
		let dip = trim('' + (m.destinationIP || ''));
		let dport = int(m.destinationPort || 0);
		let raw_host = strip_dot(trim('' + (m.host || '')));
		let sniff_host = strip_dot(trim('' + (m.sniffHost || '')));
		let host = (raw_host != '') ? raw_host : sniff_host;
		let proc_name = trim('' + (m.process || m.processPath || ''));
		let cid = (c.id != null && trim('' + c.id) != '')
			? trim('' + c.id)
			: (net + '|' + sip + '|' + sport + '|' + dip + '|' + dport);

		let chains = [];
		if (type(c.chains) == 'array') {
			for (let k = 0; k < length(c.chains); k++) {
				let ch = trim('' + c.chains[k]);
				if (ch != '') push(chains, ch);
			}
		}
		let chain_str = (length(chains) > 0) ? join(' -> ', chains) : null;
		let outbound = null;
		let final_node = null;
		if (length(chains) > 0) {
			if (eng_lc == 'mihomo' || eng_lc == 'clash') {
				final_node = chains[0];
				outbound = chains[length(chains) - 1];
			} else {
				outbound = chains[0];
				final_node = chains[length(chains) - 1];
			}
		}

		let rule_name = (c.rule != null && trim('' + c.rule) != '') ? trim('' + c.rule) : null;
		let rule_payload = (c.rulePayload != null && trim('' + c.rulePayload) != '') ? trim('' + c.rulePayload) : null;
		let clash_rule = rule_name ? (rule_payload ? (rule_name + ':' + rule_payload) : rule_name) : null;
		let clash_node = final_node || outbound;

		let ul_bytes = int(c.upload || 0);
		let dl_bytes = int(c.download || 0);
		let dl_bps = 0;
		let ul_bps = 0;
		if (dt_s > 0 && exists(S.clash_prev_conns, cid)) {
			let pc = S.clash_prev_conns[cid];
			let d_dl = dl_bytes - pc.dl;
			let d_ul = ul_bytes - pc.ul;
			if (d_dl > 0) dl_bps = int(d_dl / dt_s);
			if (d_ul > 0) ul_bps = int(d_ul / dt_s);
		}
		new_prev_conns[cid] = { dl: dl_bytes, ul: ul_bytes };
		sum_dl_bps += dl_bps;
		sum_ul_bps += ul_bps;

		let rec = {
			id: cid,
			net: net,
			network: net,
			type: conn_type,
			src_ip: sip,
			sport: sport,
			dest_ip: dip,
			dport: dport,
			host: host,
			chains: chains,
			chain_str: chain_str,
			outbound: outbound,
			final_node: final_node,
			clash_rule: clash_rule,
			clash_node: clash_node,
			upload: ul_bytes,
			download: dl_bytes,
			dl_bps: dl_bps,
			ul_bps: ul_bps,
			start: c.start || null,
			process: proc_name
		};

		push(rich_conns, {
			id: cid,
			src_ip: sip,
			src_port: sport,
			dst_ip: dip,
			dst_port: dport,
			host: host,
			sniff_host: sniff_host,
			network: net,
			type: conn_type,
			rule: rule_name,
			rule_payload: rule_payload,
			chains: chains,
			outbound: outbound,
			final_node: final_node,
			dl_bytes: dl_bytes,
			ul_bytes: ul_bytes,
			dl_bps: dl_bps,
			ul_bps: ul_bps,
			start: c.start || null,
			process: proc_name
		});

		if (sip != '' && sport > 0) {
			let nsip = normalize_ip(sip);
			if (dport > 0)
				by_flow[net + '|' + nsip + '|' + sport + '|' + dport] = rec;
			by_flow_noport[net + '|' + nsip + '|' + sport] = rec;
		}
		if (dip != '' && is_valid_ip(dip) && !is_fake_ip_addr(dip, fakeip_cidr)) {
			let ndip = normalize_ip(dip);
			if (dport > 0)
				dest_ip_ports[net + '|' + ndip + '|' + dport] = true;
			if (host != '') {
				let lch = lc(host);
				if (!exists(by_domain_ips, lch))
					by_domain_ips[lch] = [];
				if (index(by_domain_ips[lch], dip) < 0 && length(by_domain_ips[lch]) < 8)
					push(by_domain_ips[lch], dip);
			}
		}
		if (host != '') {
			let lch = lc(host);
			if (chain_str && !exists(by_domain_outbound, lch))
				by_domain_outbound[lch] = chain_str;
			if (clash_rule && !exists(by_domain_rule, lch))
				by_domain_rule[lch] = clash_rule;
			if (clash_node && !exists(by_domain_node, lch))
				by_domain_node[lch] = clash_node;
		}
	}

	let cur_tot_dl = int(parsed.downloadTotal || 0);
	let cur_tot_ul = int(parsed.uploadTotal || 0);
	let total_dl_bps = sum_dl_bps;
	let total_ul_bps = sum_ul_bps;
	if (dt_s > 0 && S.clash_prev_totals != null) {
		let d_tot_dl = cur_tot_dl - S.clash_prev_totals.dl;
		let d_tot_ul = cur_tot_ul - S.clash_prev_totals.ul;
		if (d_tot_dl > 0) {
			let tot_dl_rate = int(d_tot_dl / dt_s);
			if (tot_dl_rate > total_dl_bps) total_dl_bps = tot_dl_rate;
		}
		if (d_tot_ul > 0) {
			let tot_ul_rate = int(d_tot_ul / dt_s);
			if (tot_ul_rate > total_ul_bps) total_ul_bps = tot_ul_rate;
		}
	}
	S.clash_prev_totals = { dl: cur_tot_dl, ul: cur_tot_ul };
	S.clash_prev_conns = new_prev_conns;
	S.clash_prev_ts_ms = cur_ms;

	S.clash_last_full = {
		ts_ms: cur_ms,
		api_url: working,
		download_total: cur_tot_dl,
		upload_total: cur_tot_ul,
		total_dl_bps: total_dl_bps,
		total_ul_bps: total_ul_bps,
		memory_inuse: int(parsed.memory || 0),
		connections: rich_conns
	};
	S.clash_api_cache.ts_ms = cur_ms;
	S.clash_api_cache.data = S.clash_last_full;

	S.clash_probe_status_cache = {
		ts: now_ts,
		api_url: working,
		ui_url: ui_url,
		reachable: true,
		auth_ok: true,
		error: null
	};

	let clash_out = {
		reachable: true,
		api_url: working,
		active_connections: length(conns),
		connections: conns,
		by_flow: by_flow,
		by_flow_noport: by_flow_noport,
		by_domain_ips: by_domain_ips,
		by_domain_outbound: by_domain_outbound,
		by_domain_rule: by_domain_rule,
		by_domain_node: by_domain_node,
		dest_ip_ports: dest_ip_ports
	};
	S.clash_probe_result_cache = { ts_ms: now_ms(), data: clash_out };
	return clash_out;
}

function resolve_egress_from_chains(chains, meta, iface_kind_by_dev, wg_by_dev, default_wan_dev) {
	if (type(chains) != 'array' || length(chains) == 0)
		return null;
	let dev_meta = (meta && meta.dev_meta) ? meta.dev_meta : {};
	let all_devs = keys(dev_meta);
	let is_uplink_dev = function(d) {
		if (!d || d == '' || d == 'lo' || d == 'local')
			return false;
		let dm = exists(dev_meta, d) ? dev_meta[d] : null;
		if (dm && dm.is_dsa_conduit)
			return false;
		let k = (iface_kind_by_dev && exists(iface_kind_by_dev, d))
			? iface_kind_by_dev[d]
			: classify_iface_kind(d, dm, {});
		if (k == 'bridge' || k == 'lan_port' || k == 'wifi_ap')
			return false;
		let wg = (wg_by_dev && exists(wg_by_dev, d)) ? wg_by_dev[d] : null;
		if (wg && wg.wg_role == 'server')
			return false;
		return (k == 'wan' || k == 'vpn');
	};

	// Pass 1: exact interface match in chains
	for (let i = 0; i < length(chains); i++) {
		let tag = trim('' + chains[i]);
		if (exists(dev_meta, tag) && is_uplink_dev(tag))
			return tag;
		let ltag = lc(tag);
		for (let j = 0; j < length(all_devs); j++) {
			if (lc(all_devs[j]) == ltag && is_uplink_dev(all_devs[j]))
				return all_devs[j];
		}
	}

	// Pass 2: strip -out/_out or token/prefix match against known uplink devs
	for (let i = 0; i < length(chains); i++) {
		let ltag = lc(trim('' + chains[i]));
		let toks = split(ltag, /[^a-z0-9._-]+/);
		for (let t = 0; t < length(toks); t++) {
			let tok = toks[t];
			if (tok == '') continue;
			for (let j = 0; j < length(all_devs); j++) {
				let d = all_devs[j];
				let ld = lc(d);
				if (!is_uplink_dev(d)) continue;
				if (tok == ld || tok == (ld + '-out') || tok == (ld + '_out') ||
					substr(tok, 0, length(ld) + 1) == (ld + '-') ||
					substr(tok, 0, length(ld) + 1) == (ld + '_'))
					return d;
			}
		}
	}

	// Pass 3: keyword fallback (warp, awg, direct)
	for (let i = 0; i < length(chains); i++) {
		let ltag = lc(trim('' + chains[i]));
		if (index(ltag, 'warp') >= 0) {
			for (let j = 0; j < length(all_devs); j++) {
				if (substr(lc(all_devs[j]), 0, 4) == 'warp' && is_uplink_dev(all_devs[j]))
					return all_devs[j];
			}
		}
		if (index(ltag, 'awg') >= 0) {
			for (let j = 0; j < length(all_devs); j++) {
				if (substr(lc(all_devs[j]), 0, 3) == 'awg' && is_uplink_dev(all_devs[j]))
					return all_devs[j];
			}
		}
		if (ltag == 'direct' || ltag == 'direct-out' || ltag == 'bypass') {
			if (default_wan_dev && default_wan_dev != '')
				return default_wan_dev;
		}
	}
	return null;
}

function get_proxy_socket_5tuples(pids, sockets) {
	let set = {};
	let is_proxy_proc = function(pname) {
		if (!pname) return false;
		let lp = lc(pname);
		return (index(lp, 'sing-box') >= 0 || index(lp, 'mihomo') >= 0 ||
			lp == 'clash' || index(lp, 'clash-meta') >= 0 || lp == 'xray');
	};

	let used_ss = false;
	if (type(sockets) == 'array' && length(sockets) > 0) {
		for (let i = 0; i < length(sockets); i++) {
			let s = sockets[i];
			if (s.pid != null) used_ss = true;
			if (is_proxy_proc(s.process) || (s.pid != null && pids && index(pids, s.pid) >= 0)) {
				let k = s.proto + '|' + normalize_ip(s.local_ip) + '|' + s.local_port + '|' + normalize_ip(s.remote_ip) + '|' + s.remote_port;
				set[k] = true;
			}
		}
	}
	if ((used_ss && length(sockets) < 300) || !pids || length(pids) == 0)
		return set;

	// Fallback: map /proc/<pid>/fd socket inodes against /proc/net/{tcp,udp}
	let inodes = {};
	if (type(fs.readlink) == 'function') {
		for (let p = 0; p < length(pids); p++) {
			let fddir = '/proc/' + pids[p] + '/fd';
			let fds = fs.lsdir(fddir);
			if (!fds) continue;
			for (let i = 0; i < length(fds); i++) {
				if (fds[i] == '.' || fds[i] == '..') continue;
				let link = fs.readlink(fddir + '/' + fds[i]);
				if (!link) continue;
				let m = match(link, /^socket:\[([0-9]+)\]$/);
				if (m) inodes[m[1]] = true;
			}
		}
	}
	if (length(keys(inodes)) == 0)
		return set;

	let pfiles = [
		{ path: '/proc/net/tcp', proto: 'tcp', v6: false },
		{ path: '/proc/net/udp', proto: 'udp', v6: false },
		{ path: '/proc/net/tcp6', proto: 'tcp', v6: true },
		{ path: '/proc/net/udp6', proto: 'udp', v6: true }
	];
	for (let f = 0; f < length(pfiles); f++) {
		let raw = fs.readfile(pfiles[f].path);
		if (!raw) continue;
		let lines = split(raw, '\n');
		for (let i = 1; i < length(lines); i++) {
			let line = trim(lines[i]);
			if (line == '') continue;
			let parts = split(line, /[ \t]+/);
			if (length(parts) < 10) continue;
			let inode = parts[9];
			if (!exists(inodes, inode)) continue;
			let lp = split(parts[1], ':');
			let rp = split(parts[2], ':');
			if (length(lp) != 2 || length(rp) != 2) continue;
			let lip = '';
			let rip = '';
			if (pfiles[f].v6) {
				if (length(lp[0]) != 32 || length(rp[0]) != 32) continue;
				lip = decode_hex_ipv6(lp[0]);
				rip = decode_hex_ipv6(rp[0]);
			} else {
				if (length(lp[0]) != 8 || length(rp[0]) != 8) continue;
				lip = decode_hex_ipv4(lp[0]);
				rip = decode_hex_ipv4(rp[0]);
			}
			let lport = hex(lp[1]);
			let rport = hex(rp[1]);
			if (rip == '0.0.0.0' || rip == '::' || rport == 0) continue;
			set[pfiles[f].proto + '|' + normalize_ip(lip) + '|' + lport + '|' + normalize_ip(rip) + '|' + rport] = true;
		}
	}
	return set;
}

function get_active_clash_target(force_probe) {
	if (!read_observatory_proxy_settings().monitoring_enabled)
		return { ok: false, disabled: true, monitoring_enabled: false, error: null };
	let listen_res = scan_listening_ports();
	let pinfo = detect_proxy_meta_cached(null, listen_res);
	if (force_probe || !S.clash_working_url) {
		S.clash_backoff_until_ms = 0;
		probe_clash_api(pinfo, listen_res, null, !!force_probe);
	}
	let api_url = S.clash_working_url || ((S.clash_probe_status_cache.auth_ok == false) ? null : null);
	let secret = (pinfo && pinfo.clash_secret != null) ? ('' + pinfo.clash_secret) : '';
	if (!api_url) {
		let err = S.clash_probe_status_cache.error || 'Clash API is not reachable';
		return {
			ok: false,
			api_url: S.clash_probe_status_cache.api_url || (pinfo ? pinfo.clash_api_url : null),
			secret: secret,
			pinfo: pinfo,
			listen_res: listen_res,
			error: err
		};
	}
	return {
		ok: true,
		api_url: api_url,
		secret: secret,
		pinfo: pinfo,
		listen_res: listen_res,
		error: null
	};
}

function build_proxy_data() {
	let now_s = time();
	let listen_res = scan_listening_ports();
	let pinfo = detect_proxy_meta_cached(now_s, listen_res);
	S.clash_backoff_until_ms = 0;
	let cinfo = probe_clash_api(pinfo, listen_res, now_s, true);

	let resolved_api = S.clash_working_url || S.clash_probe_status_cache.api_url || (pinfo ? pinfo.clash_api_url : null);
	let resolved_ui = S.clash_probe_status_cache.ui_url || compute_clash_ui_url(resolved_api);
	let reachable = S.clash_probe_status_cache.reachable ? true : false;
	let auth_ok = S.clash_probe_status_cache.auth_ok;
	let has_secret = (pinfo && pinfo.clash_secret != null && pinfo.clash_secret != '') ? true : false;

	let status_obj = {
		detected: ((pinfo && pinfo.detected) || reachable) ? true : false,
		pkg: (pinfo && pinfo.package) ? pinfo.package : null,
		engine: (pinfo && pinfo.engine) ? pinfo.engine : null,
		api_url: resolved_api,
		ui_url: resolved_ui,
		reachable: reachable,
		auth_ok: auth_ok,
		error: S.clash_probe_status_cache.error,
		version: S.clash_api_cache.version,
		mode: null,
		has_secret: has_secret,
		monitoring_enabled: cinfo.monitoring_enabled !== false,
		clash_monitor_enabled: (cinfo.monitoring_enabled !== false) ? '1' : '0'
	};

	let summary_obj = {
		active_connections: 0,
		total_dl_bytes: 0,
		total_ul_bytes: 0,
		dl_bps: 0,
		ul_bps: 0,
		memory_inuse: 0
	};

	let groups = [];
	let nodes_delay = {};
	let out_conns = [];
	let by_client = [];
	let by_outbound = [];
	let by_rule = [];

	if (!cinfo.reachable || !resolved_api || auth_ok == false) {
		return {
			status: status_obj,
			summary: summary_obj,
			groups: groups,
			nodes_delay: nodes_delay,
			connections: out_conns,
			by_client: by_client,
			by_outbound: by_outbound,
			by_rule: by_rule
		};
	}

	let secret = (pinfo && pinfo.clash_secret != null) ? ('' + pinfo.clash_secret) : '';
	let px_resp = curl_clash_api(resolved_api, secret, 'GET', '/proxies', null, 1.2);
	let cfg_resp = curl_clash_api(resolved_api, secret, 'GET', '/configs', null, 1.0);
	if (S.clash_api_cache.version == null) {
		let ver_resp = curl_clash_api(resolved_api, secret, 'GET', '/version', null, 0.8);
		if (ver_resp.ok && type(ver_resp.data) == 'object') {
			let vstr = '' + (ver_resp.data.version || '');
			if (ver_resp.data.meta && vstr != '' && index(lc(vstr), 'mihomo') < 0)
				vstr = 'Mihomo ' + vstr;
			if (vstr != '') {
				S.clash_api_cache.version = vstr;
				status_obj.version = vstr;
			}
			if (status_obj.engine == null && ver_resp.data.meta)
				status_obj.engine = 'mihomo';
		}
	}

	if (cfg_resp.ok && type(cfg_resp.data) == 'object') {
		let mval = cfg_resp.data.mode;
		if (mval != null && trim('' + mval) != '')
			status_obj.mode = trim('' + mval);
	} else if (cfg_resp.http_code == 401 || cfg_resp.http_code == 403 || px_resp.http_code == 401 || px_resp.http_code == 403) {
		status_obj.auth_ok = false;
		status_obj.error = 'HTTP 401/403 unauthorized (check Clash API Secret)';
	}

	let group_names_map = {};
	let group_objs_by_name = {};
	let global_order = [];

	if (px_resp.ok && type(px_resp.data) == 'object' && type(px_resp.data.proxies) == 'object') {
		let proxies_map = px_resp.data.proxies;
		let pnames = keys(proxies_map);
		for (let i = 0; i < length(pnames); i++) {
			let pname = pnames[i];
			let pobj = proxies_map[pname];
			if (type(pobj) != 'object')
				continue;

			if (type(pobj.history) == 'array' && length(pobj.history) > 0) {
				let last_h = pobj.history[length(pobj.history) - 1];
				if (type(last_h) == 'object' && last_h.delay != null)
					nodes_delay[pname] = int(last_h.delay);
			}

			let ptype_lc = lc(trim('' + (pobj.type || '')));
			let has_all = (type(pobj.all) == 'array' && length(pobj.all) > 0);
			let is_group_type = (ptype_lc == 'selector' || ptype_lc == 'urltest' ||
				ptype_lc == 'fallback' || ptype_lc == 'loadbalance' ||
				(ptype_lc == 'direct' && has_all));
			if (has_all && is_group_type) {
				group_names_map[pname] = true;
				group_objs_by_name[pname] = pobj;
			}
		}

		if (exists(proxies_map, 'GLOBAL') && type(proxies_map['GLOBAL']) == 'object' && type(proxies_map['GLOBAL'].all) == 'array') {
			let gall = proxies_map['GLOBAL'].all;
			for (let i = 0; i < length(gall); i++) {
				let gn = '' + gall[i];
				if (gn != 'GLOBAL' && exists(group_names_map, gn) && index(global_order, gn) < 0)
					push(global_order, gn);
			}
		}

		let other_groups = [];
		let gnames = keys(group_names_map);
		for (let i = 0; i < length(gnames); i++) {
			let gn = gnames[i];
			if (gn != 'GLOBAL' && index(global_order, gn) < 0)
				push(other_groups, gn);
		}
		sort(other_groups);

		let ordered_groups = [];
		for (let i = 0; i < length(global_order); i++) push(ordered_groups, global_order[i]);
		for (let i = 0; i < length(other_groups); i++) push(ordered_groups, other_groups[i]);
		if (exists(group_names_map, 'GLOBAL'))
			push(ordered_groups, 'GLOBAL');

		for (let i = 0; i < length(ordered_groups); i++) {
			let gn = ordered_groups[i];
			let pobj = group_objs_by_name[gn];
			let gnow = (pobj.now != null) ? trim('' + pobj.now) : '';
			let all_list = [];
			for (let k = 0; k < length(pobj.all); k++)
				push(all_list, '' + pobj.all[k]);
			let hist_ms = null;
			if (gnow != '' && exists(nodes_delay, gnow))
				hist_ms = nodes_delay[gnow];
			else if (exists(nodes_delay, gn))
				hist_ms = nodes_delay[gn];
			push(groups, {
				name: gn,
				type: trim('' + (pobj.type || 'Selector')),
				now: gnow,
				all: all_list,
				history_delay_ms: hist_ms
			});
		}
	}

	let raw_conns = (S.clash_last_full && type(S.clash_last_full.connections) == 'array') ? S.clash_last_full.connections : [];
	let client_lookup = get_ip_client_lookup();

	let cli_acc = {};
	let out_acc = {};
	let rule_acc = {};

	for (let i = 0; i < length(raw_conns); i++) {
		let rc = raw_conns[i];
		let sip = trim('' + (rc.src_ip || ''));
		let nsip = (sip != '' && is_valid_ip(sip)) ? normalize_ip(sip) : sip;
		let cl = (nsip != '' && exists(client_lookup, nsip)) ? client_lookup[nsip] : null;
		let cname = (cl && cl.name != '') ? cl.name : ((sip != '') ? sip : 'unknown');
		let cmac = (cl && cl.mac != '') ? cl.mac : '';

		let chains = (type(rc.chains) == 'array') ? rc.chains : [];
		let outbound = rc.outbound;
		let final_node = rc.final_node;
		if (length(chains) >= 2 && length(keys(group_names_map)) > 0) {
			let first_is_grp = exists(group_names_map, chains[0]);
			let last_is_grp = exists(group_names_map, chains[length(chains) - 1]);
			if (first_is_grp && !last_is_grp) {
				outbound = chains[0];
				final_node = chains[length(chains) - 1];
			} else if (!first_is_grp && last_is_grp) {
				final_node = chains[0];
				outbound = chains[length(chains) - 1];
			}
		}

		let conn_obj = {
			id: rc.id,
			src_ip: sip,
			src_port: rc.src_port,
			client_name: cname,
			client_mac: cmac,
			dst_ip: rc.dst_ip,
			dst_port: rc.dst_port,
			host: rc.host,
			sniff_host: rc.sniff_host,
			network: rc.network,
			type: rc.type,
			rule: rc.rule,
			rule_payload: rc.rule_payload,
			chains: chains,
			outbound: outbound,
			final_node: final_node,
			dl_bytes: rc.dl_bytes,
			ul_bytes: rc.ul_bytes,
			dl_bps: rc.dl_bps,
			ul_bps: rc.ul_bps,
			start: rc.start,
			process: rc.process
		};
		push(out_conns, conn_obj);

		let ob_key = final_node || outbound || 'DIRECT';
		let c_key = (sip != '') ? sip : 'unknown';
		if (!exists(cli_acc, c_key)) {
			cli_acc[c_key] = {
				ip: c_key,
				name: cname,
				mac: cmac,
				active_conns: 0,
				dl_bps: 0,
				ul_bps: 0,
				dl_bytes: 0,
				ul_bytes: 0,
				_ob_cnt: {},
				_dom_w: {}
			};
		}
		let ca = cli_acc[c_key];
		ca.active_conns++;
		ca.dl_bps += conn_obj.dl_bps;
		ca.ul_bps += conn_obj.ul_bps;
		ca.dl_bytes += conn_obj.dl_bytes;
		ca.ul_bytes += conn_obj.ul_bytes;
		ca._ob_cnt[ob_key] = (ca._ob_cnt[ob_key] || 0) + 1;
		let dom_lbl = (conn_obj.host != '') ? conn_obj.host : (conn_obj.dst_ip || '');
		if (dom_lbl != '')
			ca._dom_w[dom_lbl] = (ca._dom_w[dom_lbl] || 0) + conn_obj.dl_bps + conn_obj.ul_bps + conn_obj.dl_bytes + conn_obj.ul_bytes + 1;

		if (!exists(out_acc, ob_key)) {
			out_acc[ob_key] = {
				name: ob_key,
				active_conns: 0,
				dl_bps: 0,
				ul_bps: 0,
				dl_bytes: 0,
				ul_bytes: 0
			};
		}
		let oa = out_acc[ob_key];
		oa.active_conns++;
		oa.dl_bps += conn_obj.dl_bps;
		oa.ul_bps += conn_obj.ul_bps;
		oa.dl_bytes += conn_obj.dl_bytes;
		oa.ul_bytes += conn_obj.ul_bytes;

		let r_key = conn_obj.rule
			? (conn_obj.rule_payload ? (conn_obj.rule + ':' + conn_obj.rule_payload) : conn_obj.rule)
			: 'MATCH';
		if (!exists(rule_acc, r_key)) {
			rule_acc[r_key] = {
				rule: r_key,
				active_conns: 0,
				dl_bps: 0,
				ul_bps: 0,
				dl_bytes: 0,
				ul_bytes: 0
			};
		}
		let ra = rule_acc[r_key];
		ra.active_conns++;
		ra.dl_bps += conn_obj.dl_bps;
		ra.ul_bps += conn_obj.ul_bps;
		ra.dl_bytes += conn_obj.dl_bytes;
		ra.ul_bytes += conn_obj.ul_bytes;
	}

	let cli_keys = keys(cli_acc);
	for (let i = 0; i < length(cli_keys); i++) {
		let ca = cli_acc[cli_keys[i]];
		let top_ob = '';
		let top_ob_cnt = -1;
		let obks = keys(ca._ob_cnt);
		for (let j = 0; j < length(obks); j++) {
			let k = obks[j];
			if (ca._ob_cnt[k] > top_ob_cnt) {
				top_ob_cnt = ca._ob_cnt[k];
				top_ob = k;
			}
		}
		let dom_list = [];
		let dks = keys(ca._dom_w);
		for (let j = 0; j < length(dks); j++)
			push(dom_list, { dom: dks[j], w: ca._dom_w[dks[j]] });
		sort(dom_list, function(a, b) { return b.w - a.w; });
		let top_doms = [];
		for (let j = 0; j < length(dom_list) && j < 5; j++)
			push(top_doms, dom_list[j].dom);

		push(by_client, {
			ip: ca.ip,
			name: ca.name,
			mac: ca.mac,
			active_conns: ca.active_conns,
			dl_bps: ca.dl_bps,
			ul_bps: ca.ul_bps,
			dl_bytes: ca.dl_bytes,
			ul_bytes: ca.ul_bytes,
			top_outbound: top_ob,
			top_domains: top_doms
		});
	}

	let cmp_traffic = function(a, b) {
		let sa = (a.dl_bps || 0) + (a.ul_bps || 0);
		let sb = (b.dl_bps || 0) + (b.ul_bps || 0);
		if (sb != sa) return sb - sa;
		return ((b.dl_bytes || 0) + (b.ul_bytes || 0)) - ((a.dl_bytes || 0) + (a.ul_bytes || 0));
	};

	sort(by_client, cmp_traffic);
	by_outbound = values(out_acc);
	sort(by_outbound, cmp_traffic);
	by_rule = values(rule_acc);
	sort(by_rule, cmp_traffic);

	if (S.clash_last_full) {
		summary_obj = {
			active_connections: length(out_conns),
			total_dl_bytes: S.clash_last_full.download_total,
			total_ul_bytes: S.clash_last_full.upload_total,
			dl_bps: S.clash_last_full.total_dl_bps,
			ul_bps: S.clash_last_full.total_ul_bps,
			memory_inuse: S.clash_last_full.memory_inuse
		};
	}

	return {
		status: status_obj,
		summary: summary_obj,
		groups: groups,
		nodes_delay: nodes_delay,
		connections: out_conns,
		by_client: by_client,
		by_outbound: by_outbound,
		by_rule: by_rule
	};
}

const PROXY_INIT_ALLOWLIST = [
	'podkop',
	'sing-box',
	'mihomo',
	'homeproxy',
	'nikki',
	'openclash',
	'passwall',
	'truba_proxy'
];

function has_ctrl_chars(s, reject_ws) {
	if (type(s) != 'string')
		return true;
	let n = length(s);
	for (let i = 0; i < n; i++) {
		let b = ord(s, i);
		if (b < 32 || b == 127)
			return true;
		if (reject_ws && b == 32)
			return true;
	}
	return false;
}

function get_proxy_rules() {
	let tgt = get_active_clash_target(true);
	if (!tgt.ok) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			error: tgt.error || 'Clash API is not reachable',
			rules: [],
			total: 0
		};
	}

	let resp = curl_clash_api(tgt.api_url, tgt.secret, 'GET', '/rules', null, 2.5);
	if (!resp.ok || type(resp.data) != 'object' || type(resp.data.rules) != 'array') {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			error: resp.error || 'Failed to fetch rules from Clash API',
			rules: [],
			total: 0
		};
	}

	let out_rules = [];
	let raw_rules = resp.data.rules;
	for (let i = 0; i < length(raw_rules); i++) {
		let r = raw_rules[i];
		if (type(r) != 'object')
			continue;
		push(out_rules, {
			idx: i,
			type: (r.type != null) ? trim('' + r.type) : '',
			payload: (r.payload != null) ? trim('' + r.payload) : '',
			proxy: (r.proxy != null) ? trim('' + r.proxy) : ''
		});
	}

	return {
		ok: true,
		schema_version: SCHEMA_VERSION,
		rules: out_rules,
		total: length(out_rules)
	};
}

function match_domain_suffix_val(dom, raw_suf) {
	let suf = lc(strip_dot(raw_suf));
	while (length(suf) > 0 && substr(suf, 0, 1) == '.')
		suf = substr(suf, 1);
	if (suf == '')
		return false;
	let suf_len = length(suf);
	let dom_len = length(dom);
	return (dom == suf) ||
		(dom_len > suf_len && substr(dom, dom_len - suf_len - 1) == ('.' + suf));
}

function extract_singbox_rule_tokens(payload, key) {
	let out = [];
	if (type(payload) != 'string' || payload == '')
		return out;
	let cond = payload;
	let arrow = index(cond, '=>');
	if (arrow >= 0)
		cond = trim(substr(cond, 0, arrow));
	if (cond == '')
		return out;
	let needle = key + '=';
	let nlen = length(needle);
	let clen = length(cond);
	let pos = 0;
	while (pos < clen) {
		let sub = substr(cond, pos);
		let rel = index(sub, needle);
		if (rel < 0)
			break;
		let idx = pos + rel;
		if (idx > 0) {
			let prev = substr(cond, idx - 1, 1);
			if (prev != ' ' && prev != '\t' && prev != '(' && prev != ',') {
				pos = idx + nlen;
				continue;
			}
		}
		let vstart = idx + nlen;
		if (vstart >= clen)
			break;
		if (substr(cond, vstart, 1) == '[') {
			let vtail = substr(cond, vstart + 1);
			let vend_rel = index(vtail, ']');
			if (vend_rel < 0)
				break;
			let inner = trim(substr(vtail, 0, vend_rel));
			if (inner != '') {
				let parts = split(replace(inner, ',', ' '), /[ \t]+/);
				for (let j = 0; j < length(parts); j++) {
					let tok = trim(parts[j]);
					if (tok != '')
						push(out, tok);
				}
			}
			pos = vstart + 1 + vend_rel + 1;
		} else {
			let tail = substr(cond, vstart);
			let m = match(tail, /^([^ \t\r\n\),]+)/);
			if (m && trim(m[1]) != '') {
				push(out, trim(m[1]));
				pos = vstart + length(m[1]);
			} else {
				pos = vstart + 1;
			}
		}
	}
	return out;
}

function strip_singbox_outer_parens(expr) {
	let s = trim(expr);
	while (length(s) >= 2 && substr(s, 0, 1) == '(' && substr(s, length(s) - 1, 1) == ')') {
		let depth = 0;
		let in_br = 0;
		let wraps = true;
		for (let i = 0; i < length(s); i++) {
			let ch = substr(s, i, 1);
			if (ch == '[') in_br++;
			else if (ch == ']' && in_br > 0) in_br--;
			else if (in_br == 0) {
				if (ch == '(') depth++;
				else if (ch == ')') {
					depth--;
					if (depth == 0 && i + 1 < length(s)) {
						wraps = false;
						break;
					}
				}
			}
		}
		if (!wraps)
			break;
		s = trim(substr(s, 1, length(s) - 2));
	}
	return s;
}

function split_singbox_top_level(expr, op) {
	let parts = [];
	let depth = 0;
	let in_br = 0;
	let start = 0;
	let olen = length(op);
	let elen = length(expr);
	for (let i = 0; i <= elen - olen; i++) {
		let ch = substr(expr, i, 1);
		if (ch == '[') in_br++;
		else if (ch == ']' && in_br > 0) in_br--;
		else if (in_br == 0) {
			if (ch == '(') depth++;
			else if (ch == ')' && depth > 0) depth--;
			else if (depth == 0 && substr(expr, i, olen) == op) {
				push(parts, trim(substr(expr, start, i - start)));
				i += olen - 1;
				start = i + 1;
			}
		}
	}
	if (length(parts) > 0) {
		push(parts, trim(substr(expr, start)));
	}
	return parts;
}

function eval_singbox_rule_expr(expr, target_dom, target_ip, target_is_ip, depth) {
	if (depth > 8)
		return 'unknown';
	let s = trim(expr);
	let arrow = index(s, '=>');
	if (arrow >= 0)
		s = trim(substr(s, 0, arrow));
	s = strip_singbox_outer_parens(s);
	if (s == '')
		return 'unknown';

	// Top-level OR (lowest precedence)
	let or_parts = split_singbox_top_level(s, '||');
	if (length(or_parts) > 1) {
		let all_false = true;
		for (let i = 0; i < length(or_parts); i++) {
			let r = eval_singbox_rule_expr(or_parts[i], target_dom, target_ip, target_is_ip, depth + 1);
			if (r == 'true')
				return 'true';
			if (r != 'false')
				all_false = false;
		}
		return all_false ? 'false' : 'unknown';
	}

	// Top-level AND
	let and_parts = split_singbox_top_level(s, '&&');
	if (length(and_parts) > 1) {
		let any_true = false;
		let has_ruleset = false;
		for (let i = 0; i < length(and_parts); i++) {
			let br = and_parts[i];
			if (length(extract_singbox_rule_tokens(br, 'rule_set')) > 0)
				has_ruleset = true;
			let r = eval_singbox_rule_expr(br, target_dom, target_ip, target_is_ip, depth + 1);
			if (r == 'false')
				return 'false';
			if (r == 'true')
				any_true = true;
		}
		if (has_ruleset)
			return 'unknown';
		return any_true ? 'true' : 'unknown';
	}

	// Negation !(...) or !clause
	if (substr(s, 0, 1) == '!') {
		let inner = eval_singbox_rule_expr(substr(s, 1), target_dom, target_ip, target_is_ip, depth + 1);
		if (inner == 'true')
			return 'false';
		if (inner == 'false')
			return 'true';
		return 'unknown';
	}

	// Atomic default clause: all present keys are implicitly ANDed, list values inside one key are ORed
	if (length(extract_singbox_rule_tokens(s, 'rule_set')) > 0)
		return 'unknown';

	let doms = extract_singbox_rule_tokens(s, 'domain');
	let sufs = extract_singbox_rule_tokens(s, 'domain_suffix');
	let kws = extract_singbox_rule_tokens(s, 'domain_keyword');
	let cidrs = extract_singbox_rule_tokens(s, 'ip_cidr');
	let has_any = false;

	if (length(doms) > 0) {
		has_any = true;
		if (target_is_ip || target_dom == '')
			return 'false';
		let ok = false;
		for (let j = 0; !ok && j < length(doms); j++) {
			if (target_dom == lc(strip_dot(doms[j])))
				ok = true;
		}
		if (!ok)
			return 'false';
	}
	if (length(sufs) > 0) {
		has_any = true;
		if (target_is_ip || target_dom == '')
			return 'false';
		let ok = false;
		for (let j = 0; !ok && j < length(sufs); j++) {
			if (match_domain_suffix_val(target_dom, sufs[j]))
				ok = true;
		}
		if (!ok)
			return 'false';
	}
	if (length(kws) > 0) {
		has_any = true;
		if (target_is_ip || target_dom == '')
			return 'false';
		let ok = false;
		for (let j = 0; !ok && j < length(kws); j++) {
			let kw = lc(kws[j]);
			if (kw != '' && index(target_dom, kw) >= 0)
				ok = true;
		}
		if (!ok)
			return 'false';
	}
	if (length(cidrs) > 0) {
		has_any = true;
		if (!target_is_ip)
			return 'false';
		let ok = false;
		for (let j = 0; !ok && j < length(cidrs); j++) {
			if (cidrs[j] != '' && ip_in_cidr(target_ip, cidrs[j]))
				ok = true;
		}
		if (!ok)
			return 'false';
	}
	return has_any ? 'true' : 'unknown';
}

function test_proxy_domain(target, qtype) {
	let t = (target != null) ? trim('' + target) : '';
	let qt_raw = (qtype != null) ? uc(trim('' + qtype)) : '';
	let qt = (qt_raw == '') ? 'A' : qt_raw;
	let empty_dns = {
		ok: false,
		answers: [],
		has_fake_ip: false,
		status: 'error',
		error: 'Not queried'
	};

	if (t == '' || has_ctrl_chars(t, true)) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			target: t,
			qtype: (qt == 'A' || qt == 'AAAA') ? qt : 'A',
			matched_rule: null,
			match_note: 'none',
			possible_rulesets: [],
			dns: empty_dns,
			error: 'Valid domain or IP target is required'
		};
	}
	if (qt != 'A' && qt != 'AAAA') {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			target: t,
			qtype: qt,
			matched_rule: null,
			match_note: 'none',
			possible_rulesets: [],
			dns: empty_dns,
			error: 'Invalid qtype: expected A or AAAA'
		};
	}

	let tgt = get_active_clash_target(true);
	if (!tgt.ok) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			target: t,
			qtype: qt,
			matched_rule: null,
			match_note: 'none',
			possible_rulesets: [],
			dns: {
				ok: false,
				answers: [],
				has_fake_ip: false,
				status: 'error',
				error: tgt.error || 'Clash API is not reachable'
			},
			error: tgt.error || 'Clash API is not reachable'
		};
	}

	let rresp = curl_clash_api(tgt.api_url, tgt.secret, 'GET', '/rules', null, 2.5);
	if (!rresp.ok || type(rresp.data) != 'object' || type(rresp.data.rules) != 'array') {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			target: t,
			qtype: qt,
			matched_rule: null,
			match_note: 'none',
			possible_rulesets: [],
			dns: empty_dns,
			error: rresp.error || 'Failed to fetch rules from Clash API'
		};
	}

	let target_is_ip = is_valid_ip(t);
	let target_dom = target_is_ip ? '' : lc(strip_dot(t));
	let matched_rule = null;
	let fallback_match_rule = null;
	let possible_rulesets = [];
	let seen_rulesets = {};
	let raw_rules = rresp.data.rules;

	for (let i = 0; i < length(raw_rules); i++) {
		let r = raw_rules[i];
		if (type(r) != 'object')
			continue;
		let rtype_orig = (r.type != null) ? trim('' + r.type) : '';
		let rtype_uc = uc(rtype_orig);
		let rpayload = (r.payload != null) ? trim('' + r.payload) : '';
		let rproxy = (r.proxy != null) ? trim('' + r.proxy) : '';
		let rule_obj = {
			idx: i,
			type: rtype_orig,
			payload: rpayload,
			proxy: rproxy
		};

		if (rtype_uc == 'RULE-SET' || rtype_uc == 'GEOSITE' || rtype_uc == 'GEOIP') {
			let rs_name = (rpayload != '') ? rpayload : rtype_orig;
			if (rs_name != '' && !exists(seen_rulesets, rs_name) && length(possible_rulesets) < 24) {
				seen_rulesets[rs_name] = true;
				push(possible_rulesets, rs_name);
			}
			continue;
		}

		let rproxy_lc = lc(rproxy);
		let rpayload_lc = lc(rpayload);
		let is_non_route_action = (rproxy_lc == 'sniff' || rproxy_lc == 'hijack-dns' ||
			index(rpayload_lc, '=> sniff') >= 0 || index(rpayload_lc, '=> hijack-dns') >= 0);

		if (rtype_uc == 'MATCH' || rtype_uc == 'FINAL' ||
			(!is_non_route_action && (rtype_uc == 'DEFAULT' || rtype_uc == 'LOGICAL' || rtype_uc == '') &&
			 (rpayload == '' || rpayload_lc == 'final' || match(rpayload, /^=>[ \t]*route\(/) != null))) {
			if (fallback_match_rule == null)
				fallback_match_rule = rule_obj;
			continue;
		}

		let hit = false;
		if (rtype_uc == 'DEFAULT' || rtype_uc == 'LOGICAL') {
			if (!is_non_route_action) {
				let ev = eval_singbox_rule_expr(rpayload, target_dom, t, target_is_ip, 0);
				if (ev == 'true') {
					hit = true;
				} else if (ev == 'unknown') {
					let rsets = extract_singbox_rule_tokens(rpayload, 'rule_set');
					for (let j = 0; j < length(rsets); j++) {
						let rs_label = (rproxy != '') ? (rsets[j] + ' -> ' + rproxy) : rsets[j];
						if (rs_label != '' && !exists(seen_rulesets, rs_label) && length(possible_rulesets) < 24) {
							seen_rulesets[rs_label] = true;
							push(possible_rulesets, rs_label);
						}
					}
				}
			}
		} else if (!target_is_ip && target_dom != '') {
			if (rtype_uc == 'DOMAIN') {
				hit = (target_dom == lc(strip_dot(rpayload)));
			} else if (rtype_uc == 'DOMAIN-SUFFIX') {
				hit = match_domain_suffix_val(target_dom, rpayload);
			} else if (rtype_uc == 'DOMAIN-KEYWORD') {
				let kw = lc(rpayload);
				if (kw != '')
					hit = (index(target_dom, kw) >= 0);
			}
		} else if (target_is_ip && (rtype_uc == 'IP-CIDR' || rtype_uc == 'IP-CIDR6')) {
			let cidr_str = rpayload;
			let cidx = index(cidr_str, ',');
			if (cidx >= 0)
				cidr_str = trim(substr(cidr_str, 0, cidx));
			if (cidr_str != '')
				hit = ip_in_cidr(t, cidr_str);
		}

		if (hit) {
			matched_rule = rule_obj;
			break;
		}
	}

	let match_note = 'none';
	if (matched_rule != null) {
		match_note = 'exact';
	} else if (fallback_match_rule != null) {
		matched_rule = fallback_match_rule;
		match_note = (length(possible_rulesets) > 0) ? 'ruleset_possible' : 'fallback_match';
	} else if (length(possible_rulesets) > 0) {
		match_note = 'ruleset_possible';
	}

	let fakeip_cidr = (tgt.pinfo && tgt.pinfo.fakeip_cidr) ? tgt.pinfo.fakeip_cidr : '198.18.0.0/15';
	let dns_res = {
		ok: false,
		answers: [],
		has_fake_ip: false,
		status: 'skipped',
		error: null
	};

	if (target_is_ip) {
		dns_res = {
			ok: false,
			answers: [],
			has_fake_ip: is_fake_ip_addr(t, fakeip_cidr),
			status: 'skipped_ip',
			error: null
		};
	} else {
		let dpath = '/dns/query?name=' + url_encode_component(target_dom) + '&type=' + url_encode_component(qt);
		let dresp = curl_clash_api(tgt.api_url, tgt.secret, 'GET', dpath, null, 2.5);
		if (dresp.ok && type(dresp.data) == 'object') {
			let raw_ans = (type(dresp.data.Answer) == 'array') ? dresp.data.Answer
				: ((type(dresp.data.answer) == 'array') ? dresp.data.answer : []);
			let answers = [];
			let has_fake = false;
			for (let i = 0; i < length(raw_ans); i++) {
				let item = raw_ans[i];
				let val = '';
				if (type(item) == 'object' && item.data != null)
					val = trim('' + item.data);
				else if (type(item) == 'string')
					val = trim(item);
				if (val == '')
					continue;
				push(answers, val);
				if (is_valid_ip(val) && is_fake_ip_addr(val, fakeip_cidr))
					has_fake = true;
			}
			let st_str = 'ok';
			if (dresp.data.Status != null && int(dresp.data.Status) != 0)
				st_str = 'rcode_' + int(dresp.data.Status);
			dns_res = {
				ok: true,
				answers: answers,
				has_fake_ip: has_fake,
				status: st_str,
				error: null
			};
		} else {
			let is_unsup = (dresp.http_code == 404 || dresp.http_code == 501 || dresp.http_code == 400);
			dns_res = {
				ok: false,
				answers: [],
				has_fake_ip: false,
				status: is_unsup ? 'unsupported' : 'error',
				error: dresp.error || ('HTTP ' + dresp.http_code)
			};
		}
	}

	return {
		ok: true,
		schema_version: SCHEMA_VERSION,
		target: t,
		qtype: qt,
		matched_rule: matched_rule,
		match_note: match_note,
		possible_rulesets: possible_rulesets,
		dns: dns_res
	};
}

function get_proxy_providers() {
	let tgt = get_active_clash_target(true);
	if (!tgt.ok) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			proxy_providers_supported: false,
			rule_providers_supported: false,
			proxy_providers: [],
			rule_providers: [],
			error: tgt.error || 'Clash API is not reachable'
		};
	}

	let p_resp = curl_clash_api(tgt.api_url, tgt.secret, 'GET', '/providers/proxies', null, 2.5);
	let r_resp = curl_clash_api(tgt.api_url, tgt.secret, 'GET', '/providers/rules', null, 2.5);

	if (p_resp.http_code == 401 || p_resp.http_code == 403 || r_resp.http_code == 401 || r_resp.http_code == 403) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			proxy_providers_supported: false,
			rule_providers_supported: false,
			proxy_providers: [],
			rule_providers: [],
			error: (p_resp.http_code == 401 || p_resp.http_code == 403) ? p_resp.error : r_resp.error
		};
	}

	let proxy_sup = (p_resp.ok && type(p_resp.data) == 'object' && type(p_resp.data.providers) == 'object');
	let rule_sup = (r_resp.ok && type(r_resp.data) == 'object' && type(r_resp.data.providers) == 'object');

	let proxy_providers = [];
	if (proxy_sup) {
		let pmap = p_resp.data.providers;
		let pnames = keys(pmap);
		sort(pnames);
		for (let i = 0; i < length(pnames); i++) {
			let k = pnames[i];
			let p = pmap[k];
			if (type(p) != 'object')
				continue;
			let sub_raw = (type(p.subscriptionInfo) == 'object') ? p.subscriptionInfo
				: ((type(p.subscription_info) == 'object') ? p.subscription_info : null);
			let sub_out = null;
			if (sub_raw != null) {
				let u_v = (sub_raw.Upload != null) ? sub_raw.Upload : ((sub_raw.upload != null) ? sub_raw.upload : 0);
				let d_v = (sub_raw.Download != null) ? sub_raw.Download : ((sub_raw.download != null) ? sub_raw.download : 0);
				let t_v = (sub_raw.Total != null) ? sub_raw.Total : ((sub_raw.total != null) ? sub_raw.total : 0);
				let e_v = (sub_raw.Expire != null) ? sub_raw.Expire : ((sub_raw.expire != null) ? sub_raw.expire : 0);
				sub_out = {
					upload: int(u_v),
					download: int(d_v),
					total: int(t_v),
					expire: int(e_v)
				};
			}
			let cnt = (type(p.proxies) == 'array') ? length(p.proxies) : int(p.count || 0);
			let upd = (p.updatedAt != null) ? ('' + p.updatedAt) : ((p.updated_at != null) ? ('' + p.updated_at) : null);
			push(proxy_providers, {
				name: (p.name != null && trim('' + p.name) != '') ? trim('' + p.name) : k,
				vehicle_type: '' + (p.vehicleType || p.vehicle_type || ''),
				count: cnt,
				updated_at: upd,
				subscription_info: sub_out
			});
		}
	}

	let rule_providers = [];
	if (rule_sup) {
		let rmap = r_resp.data.providers;
		let rnames = keys(rmap);
		sort(rnames);
		for (let i = 0; i < length(rnames); i++) {
			let k = rnames[i];
			let p = rmap[k];
			if (type(p) != 'object')
				continue;
			let rcnt = (p.ruleCount != null) ? int(p.ruleCount) : int(p.rule_count || 0);
			let upd = (p.updatedAt != null) ? ('' + p.updatedAt) : ((p.updated_at != null) ? ('' + p.updated_at) : null);
			push(rule_providers, {
				name: (p.name != null && trim('' + p.name) != '') ? trim('' + p.name) : k,
				vehicle_type: '' + (p.vehicleType || p.vehicle_type || ''),
				behavior: '' + (p.behavior || ''),
				rule_count: rcnt,
				updated_at: upd
			});
		}
	}

	return {
		ok: true,
		schema_version: SCHEMA_VERSION,
		proxy_providers_supported: proxy_sup,
		rule_providers_supported: rule_sup,
		proxy_providers: proxy_providers,
		rule_providers: rule_providers
	};
}

function update_proxy_provider(kind, name) {
	let k_raw = (kind != null) ? lc(trim('' + kind)) : '';
	let k = (k_raw == 'proxy') ? 'proxies' : ((k_raw == 'rule') ? 'rules' : k_raw);
	let n = (name != null) ? trim('' + name) : '';

	if (k != 'proxies' && k != 'rules') {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			kind: k_raw,
			name: n,
			updated: 0,
			failed: 0,
			message: 'Invalid provider kind: expected proxies or rules'
		};
	}
	if (n == '' || has_ctrl_chars(n, false)) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			kind: k,
			name: n,
			updated: 0,
			failed: 0,
			message: 'Valid provider name is required'
		};
	}

	let tgt = get_active_clash_target(true);
	if (!tgt.ok) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			kind: k,
			name: n,
			updated: 0,
			failed: 0,
			message: tgt.error || 'Clash API is not reachable'
		};
	}

	let updated = 0;
	let failed = 0;
	let last_err = null;

	if (n == 'all') {
		let lresp = curl_clash_api(tgt.api_url, tgt.secret, 'GET', '/providers/' + k, null, 2.5);
		if (!lresp.ok || type(lresp.data) != 'object' || type(lresp.data.providers) != 'object') {
			return {
				ok: false,
				schema_version: SCHEMA_VERSION,
				kind: k,
				name: 'all',
				updated: 0,
				failed: 0,
				message: lresp.error || 'Failed to fetch providers list'
			};
		}
		let pmap = lresp.data.providers;
		let pnames = keys(pmap);
		sort(pnames);
		for (let i = 0; i < length(pnames); i++) {
			let pname = pnames[i];
			let pobj = pmap[pname];
			if (type(pobj) != 'object')
				continue;
			let vt = lc(trim('' + (pobj.vehicleType || pobj.vehicle_type || '')));
			if (vt != 'http' && vt != 'url')
				continue;
			let target_name = (pobj.name != null && trim('' + pobj.name) != '') ? trim('' + pobj.name) : pname;
			let uresp = curl_clash_api(tgt.api_url, tgt.secret, 'PUT', '/providers/' + k + '/' + url_encode_component(target_name), null, 10.0);
			if (uresp.ok) {
				updated++;
			} else {
				failed++;
				last_err = uresp.error;
			}
		}
		S.clash_api_cache.ts_ms = 0;
		let msg = (updated == 0 && failed == 0)
			? ('No HTTP ' + k + ' providers to update')
			: sprintf('Updated %d %s provider(s)%s', updated, k, (failed > 0) ? sprintf(', %d failed (%s)', failed, last_err || 'error') : '');
		return {
			ok: (failed == 0 || updated > 0),
			schema_version: SCHEMA_VERSION,
			kind: k,
			name: 'all',
			updated: updated,
			failed: failed,
			message: msg
		};
	}

	let resp = curl_clash_api(tgt.api_url, tgt.secret, 'PUT', '/providers/' + k + '/' + url_encode_component(n), null, 10.0);
	S.clash_api_cache.ts_ms = 0;
	if (resp.ok)
		updated = 1;
	else
		failed = 1;
	return {
		ok: resp.ok ? true : false,
		schema_version: SCHEMA_VERSION,
		kind: k,
		name: n,
		updated: updated,
		failed: failed,
		message: resp.ok ? ('Updated provider ' + n) : (resp.error || ('Failed to update provider ' + n))
	};
}

function detect_proxy_init_service() {
	let pinfo = detect_proxy_meta_cached(null, null);
	let ordered = [];
	try {
		let cur = uci.cursor();
		if (cur && cur.get('truba_proxy', 'settings', 'mode') == 'managed' &&
			cur.get('truba_proxy', 'settings', 'enabled') == '1') {
			push(ordered, 'truba_proxy');
		}
	} catch (e) {}
	if (pinfo && pinfo.package) {
		let pkg_svc = (pinfo.package == 'truba-proxy') ? 'truba_proxy' : pinfo.package;
		if (index(PROXY_INIT_ALLOWLIST, pkg_svc) >= 0 && index(ordered, pkg_svc) < 0)
			push(ordered, pkg_svc);
	}
	if (pinfo && pinfo.engine && index(PROXY_INIT_ALLOWLIST, pinfo.engine) >= 0 && index(ordered, pinfo.engine) < 0)
		push(ordered, pinfo.engine);
	for (let i = 0; i < length(PROXY_INIT_ALLOWLIST); i++) {
		if (index(ordered, PROXY_INIT_ALLOWLIST[i]) < 0)
			push(ordered, PROXY_INIT_ALLOWLIST[i]);
	}
	for (let i = 0; i < length(ordered); i++) {
		let svc = ordered[i];
		if (fs.access('/etc/init.d/' + svc, 'x'))
			return svc;
	}
	return null;
}

function proxy_maintenance(action) {
	let act = (action != null) ? lc(trim('' + action)) : '';
	if (act != 'flush_fakeip' && act != 'flush_dns' && act != 'reload_config' && act != 'restart_service') {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			action: act,
			message: 'Invalid maintenance action: ' + act
		};
	}

	if (act == 'flush_fakeip' || act == 'flush_dns') {
		let tgt = get_active_clash_target(true);
		if (!tgt.ok) {
			return {
				ok: false,
				schema_version: SCHEMA_VERSION,
				action: act,
				message: tgt.error || 'Clash API is not reachable'
			};
		}
		let ep = (act == 'flush_fakeip') ? '/cache/fakeip/flush' : '/cache/dns/flush';
		let resp = curl_clash_api(tgt.api_url, tgt.secret, 'POST', ep, null, 3.0);
		S.clash_api_cache.ts_ms = 0;
		return {
			ok: resp.ok ? true : false,
			schema_version: SCHEMA_VERSION,
			action: act,
			message: resp.ok
				? ((act == 'flush_fakeip') ? 'FakeIP cache flushed' : 'Proxy DNS cache flushed')
				: (resp.error || ('Failed to execute ' + act))
		};
	}

	if (act == 'reload_config') {
		let tgt = get_active_clash_target(true);
		let api_err = null;
		if (tgt.ok) {
			let resp = curl_clash_api(tgt.api_url, tgt.secret, 'PUT', '/configs?force=true', {}, 5.0);
			if (resp.ok) {
				S.clash_api_cache.ts_ms = 0;
				S.proxy_meta_cache.ts = 0;
				return {
					ok: true,
					schema_version: SCHEMA_VERSION,
					action: act,
					message: 'Proxy configuration reloaded'
				};
			}
			api_err = resp.error;
		}
		let svc = detect_proxy_init_service();
		if (!svc) {
			return {
				ok: false,
				schema_version: SCHEMA_VERSION,
				action: act,
				message: api_err ? ('Config reload unsupported (' + api_err + ') and no proxy init script found') : 'No supported proxy init script found'
			};
		}
		let rc = system(['/etc/init.d/' + svc, 'reload']);
		S.clash_api_cache.ts_ms = 0;
		S.proxy_meta_cache.ts = 0;
		S.clash_probe_result_cache.ts_ms = 0;
		return {
			ok: (rc == 0),
			schema_version: SCHEMA_VERSION,
			action: act,
			message: (rc == 0) ? ('Reloaded proxy service ' + svc) : ('Failed to reload ' + svc + ' (exit ' + rc + ')')
		};
	}

	let svc = detect_proxy_init_service();
	if (!svc) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			action: act,
			message: 'No supported proxy init script found'
		};
	}
	let rc = system(['/etc/init.d/' + svc, 'restart']);
	S.clash_api_cache.ts_ms = 0;
	S.proxy_meta_cache.ts = 0;
	S.clash_probe_result_cache.ts_ms = 0;
	S.clash_working_url = null;
	return {
		ok: (rc == 0),
		schema_version: SCHEMA_VERSION,
		action: act,
		message: (rc == 0) ? ('Restarted proxy service ' + svc) : ('Failed to restart ' + svc + ' (exit ' + rc + ')')
	};
}

function close_proxy_conns(ids) {
	let raw_list = [];
	if (type(ids) == 'array') {
		raw_list = ids;
	} else if (type(ids) == 'string') {
		raw_list = split(ids, ',');
	}

	let valid_ids = [];
	let invalid_cnt = 0;
	let seen = {};
	for (let i = 0; i < length(raw_list); i++) {
		let cid = trim('' + (raw_list[i] || ''));
		if (cid == '')
			continue;
		if (match(cid, /^[A-Za-z0-9._-]+$/) == null) {
			invalid_cnt++;
			continue;
		}
		if (!exists(seen, cid) && length(valid_ids) < 200) {
			seen[cid] = true;
			push(valid_ids, cid);
		}
	}

	let total = length(valid_ids) + invalid_cnt;
	if (total == 0) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			closed: 0,
			failed: 0,
			total: 0,
			message: 'No connection IDs provided'
		};
	}

	let tgt = get_active_clash_target(true);
	if (!tgt.ok) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			closed: 0,
			failed: total,
			total: total,
			message: tgt.error || 'Clash API is not reachable'
		};
	}

	let closed = 0;
	let failed = invalid_cnt;
	let skipped = 0;
	let timed_out = false;
	let t_start = now_ms();
	for (let i = 0; i < length(valid_ids); i++) {
		if (i > 0 && (now_ms() - t_start) >= 8000) {
			timed_out = true;
			skipped = length(valid_ids) - i;
			break;
		}
		let resp = curl_clash_api(tgt.api_url, tgt.secret, 'DELETE', '/connections/' + url_encode_component(valid_ids[i]), null, 1.5);
		if (resp.ok)
			closed++;
		else
			failed++;
	}

	S.clash_api_cache.ts_ms = 0;
	let msg = timed_out
		? sprintf('Closed %d of %d proxy connection(s) (time budget reached, %d remaining)', closed, total, skipped)
		: sprintf('Closed %d of %d proxy connection(s)', closed, total);
	return {
		ok: (closed > 0 || (failed == 0 && !timed_out)),
		schema_version: SCHEMA_VERSION,
		closed: closed,
		failed: failed,
		skipped: skipped,
		timed_out: timed_out,
		total: total,
		message: msg
	};
}

function parse_logread_level(line_lc) {
	if (index(line_lc, '.err ') >= 0 || index(line_lc, '.crit ') >= 0 || index(line_lc, '.emerg ') >= 0 ||
		index(line_lc, 'error') >= 0 || index(line_lc, 'fatal') >= 0 || index(line_lc, 'panic') >= 0 ||
		match(line_lc, /(^|[^a-z])(err|eror)([^a-z]|$)/) != null)
		return 'error';
	if (index(line_lc, '.warn ') >= 0 || index(line_lc, 'warning') >= 0 ||
		match(line_lc, /(^|[^a-z])warn([^a-z]|$)/) != null)
		return 'warning';
	if (index(line_lc, '.debug ') >= 0 || match(line_lc, /(^|[^a-z])debug([^a-z]|$)/) != null)
		return 'debug';
	return 'info';
}

function get_proxy_logs(level, limit) {
	let lvl = (level != null) ? lc(trim('' + level)) : 'info';
	if (lvl == 'warn') lvl = 'warning';
	if (lvl != 'info' && lvl != 'warning' && lvl != 'error' && lvl != 'debug')
		lvl = 'info';

	let lim = int(limit || 150);
	if (lim < 10) lim = 10;
	if (lim > 200) lim = 200;

	let lr_bin = find_bin(['/sbin/logread', '/usr/sbin/logread', '/bin/logread', '/usr/bin/logread']);
	let raw = lr_bin
		? run_cmd(sh_quote(lr_bin) + " 2>/dev/null | grep -iE 'sing-box|mihomo|clash|podkop|homeproxy|nikki|truba_proxy|truba-proxy' 2>/dev/null | tail -n 400")
		: null;
	let matched_lines = [];

	if (raw && trim(raw) != '') {
		let raw_lines = split(raw, '\n');
		for (let i = 0; i < length(raw_lines); i++) {
			let line = trim(raw_lines[i]);
			if (line == '')
				continue;
			let lline = lc(line);
			if (index(lline, 'sing-box') < 0 && index(lline, 'mihomo') < 0 &&
				index(lline, 'clash') < 0 && index(lline, 'podkop') < 0 &&
				index(lline, 'homeproxy') < 0 && index(lline, 'nikki') < 0 &&
				index(lline, 'truba_proxy') < 0 && index(lline, 'truba-proxy') < 0)
				continue;

			let line_lvl = parse_logread_level(lline);
			if (lvl == 'error' && line_lvl != 'error')
				continue;
			if (lvl == 'warning' && line_lvl != 'warning' && line_lvl != 'error')
				continue;
			if (lvl == 'info' && line_lvl == 'debug')
				continue;

			let ts = '';
			let payload = line;
			let m_sys = match(line, /^([A-Za-z]{3}[ \t]+[A-Za-z]{3}[ \t]+[0-9]{1,2}[ \t]+[0-9]{2}:[0-9]{2}:[0-9]{2}[ \t]+[0-9]{4})[ \t]+(.+)$/);
			if (m_sys) {
				ts = m_sys[1];
				payload = m_sys[2];
			} else {
				let m_iso = match(line, /^([0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}[^ \t]*)[ \t]+(.+)$/);
				if (m_iso) {
					ts = m_iso[1];
					payload = m_iso[2];
				}
			}

			push(matched_lines, {
				ts: ts,
				level: line_lvl,
				payload: payload
			});
		}
	}

	let start_idx = (length(matched_lines) > lim) ? (length(matched_lines) - lim) : 0;
	let out_lines = [];
	for (let i = start_idx; i < length(matched_lines); i++)
		push(out_lines, matched_lines[i]);

	return {
		ok: true,
		schema_version: SCHEMA_VERSION,
		source: 'logread',
		level: lvl,
		lines: out_lines
	};
}

export { extract_clash_ctrl_regex, extract_url_host_port, normalize_clash_url, compute_clash_ui_url, curl_clash_api, build_clash_status, scan_listening_ports, detect_proxy_dns_upstream, inspect_proxy_uci_fallbacks, detect_proxy_meta_cached, probe_clash_api, resolve_egress_from_chains, get_proxy_socket_5tuples, get_active_clash_target, build_proxy_data, get_proxy_rules, test_proxy_domain, get_proxy_providers, update_proxy_provider, proxy_maintenance, close_proxy_conns, get_proxy_logs };
