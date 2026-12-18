'use strict';

import * as fs from 'fs';

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function read_trimmed(path) {
	let s = null;
	try { s = fs.readfile(path); } catch (e) { s = null; }
	if (s == null)
		return null;
	return trim(s);
}

function now_ms() {
	let up = read_trimmed('/proc/uptime');
	if (up) {
		let m = match(up, /^([0-9]+)\.([0-9]+)/);
		if (m)
			return int(m[1]) * 1000 + int(substr(m[2] + '000', 0, 3));
	}
	return int(time()) * 1000;
}

function find_bin(candidates) {
	for (let i = 0; i < length(candidates); i++) {
		if (fs.access(candidates[i], 'x'))
			return candidates[i];
	}
	return null;
}

function run_cmd(cmd) {
	let p = fs.popen(cmd, 'r');
	if (!p)
		return null;
	let out = p.read('all');
	p.close();
	return out;
}

// Runs cmd once and returns { rc, out } without spawning a second subprocess.
function run_cmd_capture(cmd) {
	let p = fs.popen(cmd, 'r');
	if (!p)
		return { rc: -1, out: '' };
	let out = p.read('all');
	let rc = p.close();
	return { rc: (rc == null ? -1 : rc), out: (out == null ? '' : out) };
}

// Returns exit status (0 = success); -1 when it could not be spawned.
function run_cmd_status(cmd) {
	let rc = system(cmd);
	if (rc == null)
		return -1;
	return rc;
}

function sh_quote(s) {
	s = '' + (s == null ? '' : s);
	return "'" + replace(s, "'", "'\\''") + "'";
}

// ---------- validators ----------

function is_valid_ipv4(s) {
	if (type(s) != 'string')
		return false;
	let m = match(s, /^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$/);
	if (!m)
		return false;
	for (let i = 1; i <= 4; i++) {
		if (int(m[i]) > 255)
			return false;
	}
	return true;
}

function is_valid_ipv6(s) {
	if (type(s) != 'string' || index(s, ':') < 0)
		return false;
	if (!match(s, /^[0-9a-fA-F:.]+$/))
		return false;
	if (index(s, ':::') >= 0)
		return false;
	let dbl = index(s, '::');
	if (dbl >= 0 && index(substr(s, dbl + 2), '::') >= 0)
		return false;
	let body = s;
	let groups = 0;
	let parts = split(body, ':');
	for (let i = 0; i < length(parts); i++) {
		let g = parts[i];
		if (g == '')
			continue;
		if (index(g, '.') >= 0) {
			if (i != length(parts) - 1 || !is_valid_ipv4(g))
				return false;
			groups += 2;
			continue;
		}
		if (!match(g, /^[0-9a-fA-F]{1,4}$/))
			return false;
		groups++;
	}
	if (dbl >= 0)
		return groups < 8;
	return groups == 8;
}

function is_valid_ip(s) {
	return is_valid_ipv4(s) || is_valid_ipv6(s);
}

function is_valid_cidr(s) {
	if (type(s) != 'string')
		return false;
	let sl = index(s, '/');
	if (sl < 0)
		return is_valid_ip(s);
	let ip = substr(s, 0, sl);
	let pfx = substr(s, sl + 1);
	if (!match(pfx, /^[0-9]{1,3}$/))
		return false;
	let n = int(pfx);
	if (is_valid_ipv4(ip))
		return n <= 32;
	if (is_valid_ipv6(ip))
		return n <= 128;
	return false;
}

function is_valid_mac(s) {
	return type(s) == 'string' && match(s, /^[0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){5}$/) != null;
}

function is_valid_ifname(s) {
	return type(s) == 'string' && length(s) > 0 && length(s) <= 15 &&
		match(s, /^[A-Za-z0-9_.@-]+$/) != null;
}

function is_valid_domain(d) {
	if (type(d) != 'string' || length(d) < 1 || length(d) > 253)
		return false;
	return match(d, /^\.?[a-z0-9_]([a-z0-9_.-]*[a-z0-9_])?$/) != null;
}

function normalize_domain_token(raw_tok) {
	if (type(raw_tok) != 'string')
		return null;
	let d = lc(trim(raw_tok));
	if (d == '')
		return null;
	// Map Cyrillic .рф / рф to punycode xn--p1ai
	d = replace(d, /рф$/g, 'xn--p1ai');
	while (length(d) > 0 && substr(d, length(d) - 1) == '.')
		d = substr(d, 0, length(d) - 1);
	if (d == '')
		return null;
	if (substr(d, 0, 5) == 'full:') {
		let fv = substr(d, 5);
		while (length(fv) > 0 && substr(fv, 0, 1) == '.')
			fv = substr(fv, 1);
		if (fv == '' || length(fv) > 253 || !match(fv, /^[a-z0-9_]([a-z0-9_.-]*[a-z0-9_])?$/))
			return null;
		return 'full:' + fv;
	}
	if (substr(d, 0, 8) == 'keyword:') {
		let kv = substr(d, 8);
		if (kv == '' || length(kv) > 128 || !match(kv, /^[a-z0-9_.-]+$/))
			return null;
		return 'keyword:' + kv;
	}
	let force_zone = false;
	if (substr(d, 0, 4) == 'tld:') {
		d = substr(d, 4);
		force_zone = true;
	} else if (substr(d, 0, 5) == 'zone:') {
		d = substr(d, 5);
		force_zone = true;
	} else if (substr(d, 0, 7) == 'domain:') {
		d = substr(d, 7);
	} else if (substr(d, 0, 7) == 'suffix:') {
		d = substr(d, 7);
	}
	let had_leading_dot = false;
	let had_wildcard = false;
	if (substr(d, 0, 2) == '*.') {
		d = substr(d, 2);
		had_wildcard = true;
	} else if (substr(d, 0, 2) == '+.') {
		d = substr(d, 2);
		had_wildcard = true;
	} else if (substr(d, 0, 1) == '.') {
		d = substr(d, 1);
		had_leading_dot = true;
	}
	while (length(d) > 0 && substr(d, 0, 1) == '.')
		d = substr(d, 1);
	while (length(d) > 0 && substr(d, length(d) - 1) == '.')
		d = substr(d, 0, length(d) - 1);
	if (d == '' || length(d) > 253 || !match(d, /^[a-z0-9_]([a-z0-9_.-]*[a-z0-9_])?$/))
		return null;
	let has_dot = (index(d, '.') >= 0);
	if (!has_dot) {
		// Single-label TLD zone (e.g. ru, us, com, xn--p1ai) -> canonical ".ru" / ".us"
		if (length(d) < 2 || match(d, /^[0-9]+$/))
			return null;
		return '.' + d;
	}
	if (force_zone || (had_leading_dot && !had_wildcard))
		return '.' + d;
	return d;
}

// Accepts array or comma/space/newline separated string; lowercases, normalizes TLD zones (.ru/.us/*.us/tld:ru/ru), dedups, drops invalid.
function normalize_domains_list(raw) {
	let items = [];
	if (type(raw) == 'array')
		items = raw;
	else if (type(raw) == 'string')
		items = split(replace(replace(replace(raw, '\n', ' '), ',', ' '), '\t', ' '), ' ');
	let seen = {};
	let out = [];
	for (let i = 0; i < length(items); i++) {
		let d = normalize_domain_token(items[i]);
		if (!d || seen[d])
			continue;
		seen[d] = true;
		push(out, d);
	}
	return out;
}

function normalize_ports_spec(raw) {
	let items = [];
	if (type(raw) == 'array')
		items = raw;
	else if (type(raw) == 'string')
		items = split(replace(replace(replace(raw, '\n', ' '), ',', ' '), '\t', ' '), ' ');
	else if (type(raw) == 'int')
		items = [raw];
	let res = { ports: [], port_ranges: [], invalid: [] };
	let seen = {};
	for (let i = 0; i < length(items); i++) {
		let it = trim('' + items[i]);
		if (it == '')
			continue;
		let m = match(it, /^([0-9]{1,5})$/);
		if (m) {
			let p = int(m[1]);
			if (p < 1 || p > 65535) {
				push(res.invalid, it);
				continue;
			}
			if (!seen['p' + p]) {
				seen['p' + p] = true;
				push(res.ports, p);
			}
			continue;
		}
		m = match(it, /^([0-9]{1,5})[-:]([0-9]{1,5})$/);
		if (m) {
			let a = int(m[1]);
			let b = int(m[2]);
			if (a < 1 || b > 65535 || a > b) {
				push(res.invalid, it);
				continue;
			}
			let key = a + ':' + b;
			if (!seen[key]) {
				seen[key] = true;
				push(res.port_ranges, key);
			}
			continue;
		}
		push(res.invalid, it);
	}
	return res;
}

// ---------- NAND-friendly writes ----------

function content_unchanged(path, new_str) {
	let cur = null;
	try { cur = fs.readfile(path); } catch (e) { cur = null; }
	return cur != null && cur == new_str;
}

function write_if_changed(path, new_str) {
	if (content_unchanged(path, new_str))
		return false;
	let tmp = path + '.tmp';
	let ok = null;
	try { ok = fs.writefile(tmp, new_str); } catch (e) { ok = null; }
	if (ok == null) {
		try { fs.unlink(tmp); } catch (e) {}
		return null;
	}
	let r = null;
	try { r = fs.rename(tmp, path); } catch (e) { r = null; }
	if (!r) {
		try { fs.unlink(tmp); } catch (e) {}
		return null;
	}
	return true;
}

function ensure_dir(path) {
	if (type(path) != 'string' || path == '')
		return;
	let parts = split(path, '/');
	let cur = '';
	for (let i = 0; i < length(parts); i++) {
		if (parts[i] == '')
			continue;
		cur += '/' + parts[i];
		try { fs.mkdir(cur); } catch (e) {}
	}
}

function free_kb_for_dir(dir) {
	let probe = (type(dir) == 'string' && dir != '') ? dir : '/';
	while (probe != '' && probe != '/' && !fs.access(probe, 'r')) {
		let sl = rindex(probe, '/');
		probe = sl > 0 ? substr(probe, 0, sl) : '/';
	}
	let out = run_cmd('df -k ' + sh_quote(probe) + ' 2>/dev/null') || '';
	let lines = split(trim(out), '\n');
	if (length(lines) < 2)
		return -1;
	let cols = split(trim(lines[length(lines) - 1]), /[ \t]+/);
	if (length(cols) >= 4 && match(cols[3], /^[0-9]+$/))
		return int(cols[3]);
	return -1;
}

function is_file_up_to_date(src, dst) {
	if (!src || !dst)
		return false;
	let st_s = null;
	let st_d = null;
	try { st_s = fs.stat(src); } catch (e) { st_s = null; }
	try { st_d = fs.stat(dst); } catch (e) { st_d = null; }
	if (!st_s || !st_d || !st_s.size || st_s.size <= 0)
		return false;
	return st_d.size == st_s.size && int(st_d.mtime || 0) >= int(st_s.mtime || 0);
}

function copy_file_stream_atomic(src, dst) {
	if (!src || !dst || src == dst)
		return false;
	let sl = rindex(dst, '/');
	if (sl > 0)
		ensure_dir(substr(dst, 0, sl));
	let tmp = dst + '.tmp';
	let fin = null;
	let fout = null;
	try {
		fin = fs.open(src, 'r');
		if (!fin)
			return false;
		fout = fs.open(tmp, 'w');
		if (!fout) {
			fin.close();
			return false;
		}
		while (true) {
			let chunk = fin.read(65536);
			if (chunk == null || length(chunk) == 0)
				break;
			let wr = fout.write(chunk);
			if (wr == null || wr < length(chunk)) {
				fin.close();
				fout.close();
				try { fs.unlink(tmp); } catch (e) {}
				return false;
			}
		}
		fin.close();
		fout.close();
		if (fs.rename(tmp, dst) == true)
			return true;
	} catch (e) {
		try { if (fin) fin.close(); } catch (e2) {}
		try { if (fout) fout.close(); } catch (e2) {}
	}
	try { fs.unlink(tmp); } catch (e) {}
	return false;
}

function stage_file_to_ram(persist_path, ram_path, min_free_ram_kb) {
	if (!persist_path || !ram_path || persist_path == ram_path)
		return { ok: fs.access(ram_path || persist_path, 'r') == true, path: ram_path || persist_path, staged: false };
	let st_p = null;
	try { st_p = fs.stat(persist_path); } catch (e) { st_p = null; }
	if (!st_p || !st_p.size || st_p.size <= 0)
		return { ok: false, path: ram_path, staged: false, error: 'persist_missing' };
	if (is_file_up_to_date(persist_path, ram_path))
		return { ok: true, path: ram_path, staged: true, skipped: true };
	let margin_kb = (min_free_ram_kb != null) ? int(min_free_ram_kb) : 8192;
	let need_kb = int((st_p.size + 1023) / 1024) + margin_kb;
	let sl = rindex(ram_path, '/');
	let ram_dir = sl > 0 ? substr(ram_path, 0, sl) : '/tmp';
	ensure_dir(ram_dir);
	let free_kb = free_kb_for_dir(ram_dir);
	if (free_kb >= 0 && free_kb < need_kb)
		return { ok: true, path: persist_path, staged: false, fallback_persist: true, warning: 'insufficient_ram_space' };
	if (copy_file_stream_atomic(persist_path, ram_path))
		return { ok: true, path: ram_path, staged: true };
	return { ok: true, path: persist_path, staged: false, fallback_persist: true, warning: 'ram_copy_failed' };
}

function persist_file_from_ram(ram_path, persist_path, min_free_flash_kb) {
	if (!ram_path || !persist_path || ram_path == persist_path)
		return { ok: false, skipped: true };
	let st_r = null;
	try { st_r = fs.stat(ram_path); } catch (e) { st_r = null; }
	if (!st_r || !st_r.size || st_r.size <= 0)
		return { ok: false, error: 'ram_missing' };
	if (is_file_up_to_date(ram_path, persist_path))
		return { ok: true, persisted: true, skipped: true };
	let margin_kb = (min_free_flash_kb != null) ? int(min_free_flash_kb) : 4096;
	let sl = rindex(persist_path, '/');
	let pdir = sl > 0 ? substr(persist_path, 0, sl) : '/etc';
	let free_kb = free_kb_for_dir(pdir);
	let need_kb = int((st_r.size + 1023) / 1024) + margin_kb;
	if (free_kb >= 0 && free_kb < need_kb)
		return { ok: false, persisted: false, error: 'insufficient_flash_space', free_kb: free_kb, need_kb: need_kb };
	ensure_dir(pdir);
	if (copy_file_stream_atomic(ram_path, persist_path))
		return { ok: true, persisted: true };
	return { ok: false, persisted: false, error: 'persist_copy_failed' };
}

// ---------- low RAM ----------

function read_memtotal_kb() {
	let s = null;
	try { s = fs.readfile('/proc/meminfo'); } catch (e) { s = null; }
	if (!s)
		return 0;
	let m = match(s, /MemTotal:[ \t]+([0-9]+)/);
	return m ? int(m[1]) : 0;
}

function is_low_ram_effective(cfg) {
	let mode = (cfg && cfg.low_ram_mode != null) ? '' + cfg.low_ram_mode : 'auto';
	if (mode == '1')
		return true;
	if (mode == 'auto') {
		let kb = read_memtotal_kb();
		return kb > 0 && kb <= 131072;
	}
	return false;
}

function resolve_effective_gomemlimit(cfg) {
	let raw = (cfg && cfg.gomemlimit != null) ? trim('' + cfg.gomemlimit) : '';
	let low = lc(raw);
	if (low == 'off' || low == '0' || low == 'none')
		return '';
	if (raw == '' || low == 'auto') {
		if (is_low_ram_effective(cfg))
			return '32MiB';
		let kb = read_memtotal_kb();
		if (kb > 0 && kb <= 524288)
			return '64MiB';
		return '96MiB';
	}
	return raw;
}

// ---------- decoders ----------

function url_decode(s) {
	if (type(s) != 'string')
		return '';
	s = replace(s, '+', ' ');
	let out = '';
	let n = length(s);
	let i = 0;
	while (i < n) {
		let c = substr(s, i, 1);
		if (c == '%' && i + 2 < n + 0 && match(substr(s, i + 1, 2), /^[0-9a-fA-F]{2}$/)) {
			out += chr(hexdec(substr(s, i + 1, 2)));
			i += 3;
		} else {
			out += c;
			i++;
		}
	}
	return out;
}

// url_decode variant that keeps '+' (for userinfo/paths)
function url_decode_plus(s) {
	if (type(s) != 'string')
		return '';
	let out = '';
	let n = length(s);
	let i = 0;
	while (i < n) {
		let c = substr(s, i, 1);
		if (c == '%' && i + 2 < n + 0 && match(substr(s, i + 1, 2), /^[0-9a-fA-F]{2}$/)) {
			out += chr(hexdec(substr(s, i + 1, 2)));
			i += 3;
		} else {
			out += c;
			i++;
		}
	}
	return out;
}

// Standard + URL-safe base64, padding optional, whitespace ignored. Returns null on invalid input.
function base64_decode(s) {
	if (type(s) != 'string')
		return null;
	s = replace(replace(replace(replace(s, '-', '+'), '_', '/'), '\n', ''), '\r', '');
	s = replace(replace(s, ' ', ''), '=', '');
	let n = length(s);
	if (n == 0)
		return '';
	if (n % 4 == 1)
		return null;
	let out = '';
	let acc = 0;
	let bits = 0;
	for (let i = 0; i < n; i++) {
		let v = index(B64_ALPHABET, substr(s, i, 1));
		if (v < 0)
			return null;
		acc = (acc * 64) + v;
		bits += 6;
		if (bits >= 8) {
			bits -= 8;
			let div = 1;
			for (let k = 0; k < bits; k++)
				div *= 2;
			let byte = int(acc / div);
			acc = acc - byte * div;
			out += chr(byte);
		}
	}
	return out;
}

function to_jsdelivr_url(url) {
	if (type(url) != 'string')
		return null;
	let m = match(url, /^https:\/\/raw\.githubusercontent\.com\/([^\/]+)\/([^\/]+)\/([^\/]+)\/(.+)$/);
	if (m)
		return 'https://cdn.jsdelivr.net/gh/' + m[1] + '/' + m[2] + '@' + m[3] + '/' + m[4];
	m = match(url, /^https:\/\/github\.com\/([^\/]+)\/([^\/]+)\/raw\/([^\/]+)\/(.+)$/);
	if (m)
		return 'https://cdn.jsdelivr.net/gh/' + m[1] + '/' + m[2] + '@' + m[3] + '/' + m[4];
	return null;
}

function is_github_url(url) {
	if (type(url) != 'string')
		return false;
	return match(url, /^https:\/\/(github\.com|raw\.githubusercontent\.com|objects\.githubusercontent\.com)\//) != null;
}

function http_error_code(rc, http_code) {
	http_code = int(http_code || 0);
	rc = int(rc || 0);
	if (http_code == 401)
		return 'http_401';
	if (http_code == 403)
		return 'http_403';
	if (http_code == 404)
		return 'http_404';
	if (http_code == 429)
		return 'http_429';
	if (http_code >= 500)
		return 'http_5xx';
	if (http_code >= 400)
		return 'http_' + http_code;
	if (rc == 6)
		return 'dns_error';
	if (rc == 7)
		return 'conn_refused';
	if (rc == 28)
		return 'timeout';
	if (rc == 35 || rc == 51 || rc == 58 || rc == 60)
		return 'ssl_error';
	if (rc == 0)
		return '';
	return 'curl_err_' + rc;
}

function http_error_detail(rc, http_code, raw) {
	let msg = trim(replace(raw || '', /__TRUBA_HTTP_CODE__:[0-9]{3}/g, ''));
	if (length(msg) > 240)
		msg = substr(msg, length(msg) - 240);
	let reason = '';
	if (http_code == 401)
		reason = 'HTTP 401 Unauthorized (неверный токен или требуется авторизация)';
	else if (http_code == 403)
		reason = 'HTTP 403 Forbidden (сервер отклонил запрос — проверьте ссылку, токен или User-Agent)';
	else if (http_code == 404)
		reason = 'HTTP 404 Not Found (подписка или ресурс не найден на сервере)';
	else if (http_code == 429)
		reason = 'HTTP 429 Too Many Requests (сервер временно ограничил частоту запросов)';
	else if (http_code >= 500)
		reason = 'HTTP ' + http_code + ' (ошибка на стороне удалённого сервера)';
	else if (http_code >= 400)
		reason = 'HTTP ' + http_code;
	else if (rc == 28)
		reason = 'Таймаут соединения (curl 28)';
	else if (rc == 6)
		reason = 'Ошибка DNS (curl 6): не удалось разрешить имя хоста';
	else if (rc == 7)
		reason = 'Не удалось подключиться к серверу (curl 7)';
	else if (rc == 35 || rc == 51 || rc == 58 || rc == 60)
		reason = 'Ошибка SSL/TLS (curl ' + rc + '): проблема сертификата или рукопожатия';
	else if (rc != 0)
		reason = 'curl exit ' + rc;
	if (reason != '' && msg != '')
		return reason + ': ' + msg;
	return reason != '' ? reason : (msg != '' ? msg : 'download failed');
}

function http_read_snippet(path) {
	let data = null;
	try {
		if (!fs.access(path, 'r'))
			return '';
		let f = fs.open(path, 'r');
		if (!f)
			return '';
		try { data = f.read(1024); } catch (e) { data = null; }
		try { f.close(); } catch (e) {}
	} catch (e) { data = null; }
	if (type(data) != 'string' || data == '')
		return '';
	let s = replace(data, /<[^>]+>/g, ' ');
	s = replace(s, /[ \t\r\n]+/g, ' ');
	s = trim(s);
	if (length(s) > 240)
		s = substr(s, 0, 240);
	return s;
}

function http_fetch_detailed(url, dest, opts) {
	let o = (type(opts) == 'object') ? opts : {};
	let tmp = dest + '.dl';
	let total_started = now_ms();
	let fast = (o.fast == true);
	let connect_timeout = fast ? 4 : 8;
	let max_time = fast ? 12 : 30;
	if (o.deadline_ms != null) {
		let left = int(o.deadline_ms) - now_ms();
		if (left <= 0)
			return {
				ok: false, path: tmp, http_code: 0, exit_code: 28,
				error_code: 'timeout', error_detail: 'timeout: preview time budget exhausted',
				response_snippet: '', attempts: [], attempts_summary: '', used_proxy: false,
				elapsed_ms: now_ms() - total_started
			};
		let remaining = int((left + 999) / 1000);
		if (remaining < max_time)
			max_time = remaining;
	}
	let ua = (type(o.user_agent) == 'string' && o.user_agent != '') ? o.user_agent : 'sing-box';
	let curl = find_bin(['/usr/bin/curl']);
	if (curl) {
		let plan = [];
		if (o.update_proxy == true) {
			push(plan, { ipv4: true, proxy: true });
			push(plan, { ipv4: false, proxy: true });
		}
		push(plan, { ipv4: true, proxy: false });
		push(plan, { ipv4: false, proxy: false });
		let attempts = [];
		let metas = [];
		let deadline_hit = false;
		for (let i = 0; i < length(plan); i++) {
			if (o.deadline_ms != null && now_ms() >= int(o.deadline_ms)) {
				deadline_hit = true;
				break;
			}
			let attempt = plan[i];
			let attempt_max_time = max_time;
			if (o.deadline_ms != null) {
				let left = int(o.deadline_ms) - now_ms();
				attempt_max_time = int((left + 999) / 1000);
				if (attempt_max_time < 1)
					attempt_max_time = 1;
			}
			let mode = (attempt.proxy ? 'proxy' : 'direct') + (attempt.ipv4 ? '/ipv4' : '/auto');
			let started_ms = now_ms();
			let cmd = sh_quote(curl) + (attempt.ipv4 ? ' -4' : '') +
				' -sSL --connect-timeout ' + connect_timeout + ' --max-time ' + attempt_max_time +
				' --speed-time 10 --speed-limit 512 -A ' + sh_quote(ua) +
				' -w __TRUBA_HTTP_CODE__:%{http_code}';
			if (attempt.proxy)
				cmd += ' -x socks5h://127.0.0.1:10809';
			if (o.header_path)
				cmd += ' -D ' + sh_quote(o.header_path);
			cmd += ' -o ' + sh_quote(tmp) + ' ' + sh_quote(url);
			let res = run_cmd_capture(cmd + ' 2>&1');
			let elapsed_ms = now_ms() - started_ms;
			let http_code = 0;
			let hm = match(res.out || '', /__TRUBA_HTTP_CODE__:([0-9]{3})/);
			if (hm)
				http_code = int(hm[1]);
			let ok = (res.rc == 0) && (http_code == 0 || (http_code >= 200 && http_code < 400));
			let error_code = ok ? '' : http_error_code(res.rc, http_code);
			let error_detail = ok ? '' : http_error_detail(res.rc, http_code, res.out);
			let snippet = '';
			if (!ok) {
				snippet = http_read_snippet(tmp);
				try { fs.unlink(tmp); } catch (e) {}
			}
			let rec = {
				mode: mode,
				http_code: http_code,
				exit_code: res.rc,
				error_code: error_code,
				error_detail: error_detail,
				elapsed_ms: elapsed_ms
			};
			push(attempts, rec);
			push(metas, {
				ipv4: attempt.ipv4,
				proxy: attempt.proxy,
				http_code: http_code,
				exit_code: res.rc,
				error_code: error_code,
				error_detail: error_detail,
				response_snippet: snippet
			});
			if (ok) {
				let summary_parts = [];
				for (let k = 0; k < length(attempts); k++) {
					let a = attempts[k];
					push(summary_parts, a.mode + ' -> ' + (a.http_code > 0 ? ('HTTP ' + a.http_code) : ('curl ' + a.exit_code)) + ' (' + a.elapsed_ms + 'ms)');
				}
				return {
					ok: true,
					path: tmp,
					http_code: http_code,
					exit_code: res.rc,
					error_code: '',
					error_detail: '',
					response_snippet: '',
					attempts: attempts,
					attempts_summary: join('; ', summary_parts),
					used_proxy: attempt.proxy,
					elapsed_ms: now_ms() - total_started
				};
			}
		}
		// All attempts failed (or deadline exhausted): pick the most informative failure.
		let summary_parts = [];
		for (let k = 0; k < length(attempts); k++) {
			let a = attempts[k];
			push(summary_parts, a.mode + ' -> ' + (a.http_code > 0 ? ('HTTP ' + a.http_code) : ('curl ' + a.exit_code)) + ' (' + a.elapsed_ms + 'ms)');
		}
		let pick = -1;
		// (1) HTTP >= 400: prefer the largest http_code, earliest on tie.
		for (let k = 0; k < length(metas); k++) {
			if (metas[k].http_code >= 400) {
				if (pick < 0 || metas[k].http_code > metas[pick].http_code)
					pick = k;
			}
		}
		if (pick < 0) {
			for (let k = 0; k < length(metas) && pick < 0; k++)
				if (metas[k].error_code == 'ssl_error')
					pick = k;
		}
		if (pick < 0) {
			for (let k = 0; k < length(metas) && pick < 0; k++)
				if (metas[k].error_code == 'timeout')
					pick = k;
		}
		if (pick < 0) {
			for (let k = 0; k < length(metas) && pick < 0; k++)
				if (metas[k].error_code == 'dns_error')
					pick = k;
		}
		if (pick < 0) {
			for (let k = 0; k < length(metas) && pick < 0; k++) {
				if (metas[k].ipv4 && !metas[k].proxy && metas[k].error_code != '')
					pick = k;
			}
		}
		if (pick < 0 && length(metas) > 0)
			pick = length(metas) - 1;
		if (pick < 0 || deadline_hit) {
			if (pick < 0 && deadline_hit)
				return {
					ok: false, path: tmp, http_code: 0, exit_code: 28,
					error_code: 'timeout', error_detail: 'timeout: preview time budget exhausted',
					response_snippet: '', attempts: attempts, attempts_summary: join('; ', summary_parts),
					used_proxy: false, elapsed_ms: now_ms() - total_started
				};
		}
		let sel = metas[pick];
		return {
			ok: false,
			path: tmp,
			http_code: sel.http_code,
			exit_code: sel.exit_code,
			error_code: sel.error_code,
			error_detail: sel.error_detail,
			response_snippet: sel.response_snippet,
			attempts: attempts,
			attempts_summary: join('; ', summary_parts),
			used_proxy: sel.proxy,
			elapsed_ms: now_ms() - total_started
		};
	}
	let res = run_cmd_capture('uclient-fetch -q -T ' + max_time + ' -O ' + sh_quote(tmp) + ' ' + sh_quote(url) + ' 2>&1');
	let ok = res.rc == 0;
	if (!ok)
		try { fs.unlink(tmp); } catch (e) {}
	return {
		ok: ok,
		path: tmp,
		http_code: 0,
		exit_code: res.rc,
		error_code: ok ? '' : http_error_code(res.rc, 0),
		error_detail: ok ? '' : (trim(res.out || 'uclient-fetch failed')),
		response_snippet: '',
		attempts: [],
		attempts_summary: '',
		used_proxy: false,
		elapsed_ms: now_ms() - total_started
	};
}

function expand_mirror_urls(url, mirror_url, g, alt_urls) {
	let out = [];
	let seen = {};
	let add = function(u) {
		if (type(u) != 'string')
			return;
		let t = trim(u);
		if (t == '' || seen[t])
			return;
		seen[t] = true;
		push(out, t);
	};
	let mode = (g && g.github_mirror_mode) ? g.github_mirror_mode : 'auto';
	let custom_pfx = (g && g.github_mirror_custom) ? trim(g.github_mirror_custom) : '';
	if (custom_pfx != '' && substr(custom_pfx, length(custom_pfx) - 1) != '/')
		custom_pfx += '/';
	let bases = [url];
	if (type(alt_urls) == 'array') {
		for (let i = 0; i < length(alt_urls); i++)
			push(bases, alt_urls[i]);
	}
	for (let bi = 0; bi < length(bases); bi++) {
		let base = bases[bi];
		let gh = is_github_url(base);
		let jsd = gh ? to_jsdelivr_url(base) : null;
		let ghp1 = gh ? ('https://ghfast.top/' + base) : null;
		let ghp2 = gh ? ('https://mirror.ghproxy.com/' + base) : null;
		let cust = (gh && custom_pfx != '') ? (custom_pfx + base) : null;
		if (mode == 'direct') {
			add(base);
			if (bi == 0) add(mirror_url);
		} else if (mode == 'jsdelivr') {
			add(jsd);
			if (bi == 0) add(mirror_url);
			add(base);
			add(ghp1);
		} else if (mode == 'ghproxy') {
			add(ghp1);
			add(ghp2);
			if (bi == 0) add(mirror_url);
			add(jsd);
			add(base);
		} else if (mode == 'custom') {
			add(cust);
			if (bi == 0) add(mirror_url);
			add(base);
			add(jsd);
		} else {
			add(base);
			if (bi == 0) add(mirror_url);
			add(jsd);
			add(ghp1);
			add(ghp2);
		}
	}
	return out;
}

// ---------- panel operation logs & active_op ----------

const PANEL_LOG_PATH = '/tmp/truba_proxy/panel.log';
const ACTIVE_OP_PATH = '/tmp/truba_proxy/active_op.json';
const PANEL_LOG_MAX = 400;

function format_log_time(ts) {
	let lt = null;
	try { lt = localtime(int(ts || time())); } catch (e) { lt = null; }
	if (type(lt) == 'object')
		return sprintf('%02d:%02d:%02d', int(lt.hour || 0), int(lt.min || 0), int(lt.sec || 0));
	return '' + int(ts || time());
}

function panel_log(op, stage, level, msg, detail) {
	ensure_dir('/tmp/truba_proxy');
	let ts = int(time());
	let lvl = (level == 'ok' || level == 'warn' || level == 'error') ? level : 'info';
	let det = (detail == null) ? '' : trim(replace('' + detail, /\x1b?\[[0-9;]+m/g, ''));
	if (length(det) > 4000)
		det = substr(det, length(det) - 4000);
	let entry = {
		ts: ts,
		time: format_log_time(ts),
		level: lvl,
		op: '' + (op || ''),
		stage: '' + (stage || ''),
		msg: '' + (msg || ''),
		detail: det
	};
	let line = sprintf('%J\n', entry);
	try {
		let f = fs.open(PANEL_LOG_PATH, 'a');
		if (f) {
			f.write(line);
			f.close();
		}
	} catch (e) {}
	// Ring-cap at PANEL_LOG_MAX lines when file grows beyond threshold
	let st = null;
	try { st = fs.stat(PANEL_LOG_PATH); } catch (e) { st = null; }
	if (st && st.size > 40960) {
		let raw = null;
		try { raw = fs.readfile(PANEL_LOG_PATH); } catch (e) { raw = null; }
		if (raw) {
			let lines = split(raw, '\n');
			let non_empty = [];
			for (let i = 0; i < length(lines); i++) {
				let l = trim(lines[i]);
				if (l != '')
					push(non_empty, l);
			}
			if (length(non_empty) > PANEL_LOG_MAX) {
				let kept = slice(non_empty, length(non_empty) - PANEL_LOG_MAX);
				let tmp = PANEL_LOG_PATH + '.tmp';
				try {
					fs.writefile(tmp, join('\n', kept) + '\n');
					fs.rename(tmp, PANEL_LOG_PATH);
				} catch (e) {
					try { fs.unlink(tmp); } catch (e2) {}
				}
			}
		}
	}
	return entry;
}

function read_panel_logs(limit) {
	let lim = int(limit || 150);
	if (lim < 1) lim = 1;
	if (lim > PANEL_LOG_MAX) lim = PANEL_LOG_MAX;
	let raw = null;
	try { raw = fs.readfile(PANEL_LOG_PATH); } catch (e) { raw = null; }
	if (!raw)
		return [];
	let lines = split(raw, '\n');
	let entries = [];
	for (let i = 0; i < length(lines); i++) {
		let l = trim(replace(lines[i], /\x1b?\[[0-9;]+m/g, ''));
		if (l == '')
			continue;
		let j = null;
		try { j = json(l); } catch (e) { j = null; }
		if (type(j) == 'object')
			push(entries, {
				ts: int(j.ts || 0),
				time: '' + (j.time || format_log_time(j.ts)),
				level: '' + (j.level || 'info'),
				op: '' + (j.op || ''),
				stage: '' + (j.stage || ''),
				msg: '' + (j.msg || ''),
				detail: '' + (j.detail || '')
			});
	}
	if (length(entries) > lim)
		entries = slice(entries, length(entries) - lim);
	return entries;
}

function clear_panel_logs() {
	try { fs.unlink(PANEL_LOG_PATH); } catch (e) {}
	return true;
}

function write_active_op(op, stage, message, progress, pid, started_at) {
	ensure_dir('/tmp/truba_proxy');
	let now_t = int(time());
	let obj = {
		running: true,
		op: '' + (op || ''),
		stage: '' + (stage || ''),
		message: '' + (message || ''),
		progress: int(progress || 0),
		pid: int(pid || 0),
		started_at: int(started_at || now_t),
		updated_at: now_t
	};
	let tmp = ACTIVE_OP_PATH + '.tmp';
	try {
		fs.writefile(tmp, sprintf('%J\n', obj));
		fs.rename(tmp, ACTIVE_OP_PATH);
	} catch (e) {
		try { fs.unlink(tmp); } catch (e2) {}
	}
	return obj;
}

function clear_active_op() {
	try { fs.unlink(ACTIVE_OP_PATH); } catch (e) {}
}

function read_active_op() {
	let raw = null;
	try { raw = fs.readfile(ACTIVE_OP_PATH); } catch (e) { raw = null; }
	if (!raw)
		return { running: false, op: '', stage: '', message: '', started_at: 0 };
	let j = null;
	try { j = json(raw); } catch (e) { j = null; }
	if (type(j) != 'object' || j.running != true)
		return { running: false, op: '', stage: '', message: '', started_at: 0 };
	let pid = int(j.pid || 0);
	let age = int(time()) - int(j.updated_at || j.started_at || 0);
	if ((pid > 0 && !fs.access('/proc/' + pid, 'r')) || (pid == 0 && age > 30) || age > 300) {
		clear_active_op();
		return { running: false, op: '', stage: '', message: '', started_at: 0 };
	}
	return {
		running: true,
		op: '' + (j.op || ''),
		stage: '' + (j.stage || ''),
		message: '' + (j.message || ''),
		progress: int(j.progress || 0),
		started_at: int(j.started_at || 0)
	};
}

function read_engine_logs(max_lines) {
	let lim = int(max_lines || 60);
	if (lim < 1) lim = 1;
	if (lim > 200) lim = 200;
	let raw = run_cmd('logread -l 180 2>/dev/null') || '';
	if (raw == '')
		return [];
	let lines = split(raw, '\n');
	let matched = [];
	for (let i = 0; i < length(lines); i++) {
		let l = trim(replace(lines[i], /\x1b?\[[0-9;]+m/g, ''));
		if (l == '')
			continue;
		let lo = lc(l);
		if (index(lo, 'truba_proxy') >= 0 || index(lo, 'sing-box') >= 0 ||
			index(lo, 'singtun') >= 0 || index(lo, 'tun-in') >= 0 ||
			index(lo, 'tproxy-in') >= 0 || index(lo, 'dns-in') >= 0 ||
			index(lo, 'clash-api') >= 0 || index(lo, 'podkop-engine') >= 0) {
			push(matched, l);
		}
	}
	if (length(matched) > lim)
		matched = slice(matched, length(matched) - lim);
	return matched;
}

// ---------- router clock & proxy access schedules ----------

const DOW_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function get_router_clock() {
	let tz = read_trimmed('/etc/TZ') || '';
	let date_bin = find_bin(['/bin/date', '/usr/bin/date']) || '/bin/date';
	let cmd = (tz != '' ? ('TZ=' + sh_quote(tz) + ' ') : '') + sh_quote(date_bin) + ' "+%Y %m %d %H %M %w" 2>/dev/null';
	let out = trim(run_cmd(cmd) || '');
	let m = match(out, /^([0-9]{4}) ([0-9]{2}) ([0-9]{2}) ([0-9]{2}) ([0-9]{2}) ([0-6])$/);
	let year = 0, month = 0, day = 0, hour = 0, min = 0, dow = 0;
	if (m) {
		year = int(m[1], 10);
		month = int(m[2], 10);
		day = int(m[3], 10);
		hour = int(m[4], 10);
		min = int(m[5], 10);
		dow = int(m[6], 10);
	} else {
		let lt = null;
		try { lt = localtime(int(time())); } catch (e) { lt = null; }
		if (type(lt) == 'object') {
			year = int(lt.year || 0);
			month = int(lt.mon || 0);
			day = int(lt.mday || 0);
			hour = int(lt.hour || 0);
			min = int(lt.min || 0);
			dow = int(lt.wday || 0) % 7;
		}
	}
	if (dow < 0 || dow > 6)
		dow = 0;
	return {
		year: year,
		month: month,
		day: day,
		hour: hour,
		min: min,
		cur_min: hour * 60 + min,
		dow: dow,
		day_key: DOW_KEYS[dow],
		hhmm: sprintf('%02d:%02d', hour, min),
		tz: tz
	};
}

function parse_hhmm_min(s) {
	if (type(s) != 'string')
		return -1;
	let m = match(trim(s), /^([01][0-9]|2[0-3]):([0-5][0-9])$/);
	if (!m)
		return -1;
	return int(m[1], 10) * 60 + int(m[2], 10);
}

function parse_days_set(raw) {
	let all_days = { sun: true, mon: true, tue: true, wed: true, thu: true, fri: true, sat: true };
	let items = [];
	if (type(raw) == 'array')
		items = raw;
	else if (type(raw) == 'string')
		items = split(replace(replace(replace(raw, '\n', ' '), ',', ' '), '\t', ' '), ' ');
	let set = {};
	let count = 0;
	for (let i = 0; i < length(items); i++) {
		let d = lc(trim('' + (items[i] || '')));
		if (d == '')
			continue;
		if (d == 'all' || d == '*')
			return all_days;
		if (all_days[d]) {
			set[d] = true;
			count++;
		}
	}
	return count > 0 ? set : all_days;
}

function eval_schedule_rule(rule, clock) {
	let clk = (type(clock) == 'object') ? clock : get_router_clock();
	let enabled = (rule != null && rule.enabled != '0' && rule.enabled !== false && rule.enabled !== 0);
	let start_min = parse_hhmm_min(rule ? rule.start_time : '');
	let end_min = parse_hhmm_min(rule ? rule.end_time : '');
	if (start_min < 0 || end_min < 0 || start_min == end_min) {
		return {
			enabled: enabled,
			in_window: false,
			active: false,
			state: !enabled ? 'disabled' : 'waiting'
		};
	}
	let days = parse_days_set(rule.days);
	let dow = int(clk.dow || 0);
	if (dow < 0 || dow > 6)
		dow = 0;
	let day_key = clk.day_key || DOW_KEYS[dow];
	let prev_day_key = DOW_KEYS[(dow + 6) % 7];
	let cur_min = (clk.cur_min != null) ? int(clk.cur_min) : (int(clk.hour || 0) * 60 + int(clk.min || 0));
	let in_window = false;
	if (start_min < end_min) {
		in_window = (days[day_key] == true) && (cur_min >= start_min && cur_min < end_min);
	} else {
		in_window = ((days[day_key] == true) && (cur_min >= start_min)) ||
			((days[prev_day_key] == true) && (cur_min < end_min));
	}
	let restriction_active = (rule && rule.mode == 'allow_only_in_window') ? !in_window : in_window;
	let active = enabled && restriction_active;
	return {
		enabled: enabled,
		in_window: in_window,
		active: active,
		state: !enabled ? 'disabled' : (restriction_active ? 'active' : 'waiting')
	};
}

export { now_ms, find_bin, run_cmd, run_cmd_status, run_cmd_capture, sh_quote, read_trimmed, is_valid_ipv4, is_valid_ipv6, is_valid_ip, is_valid_cidr, is_valid_mac, is_valid_ifname, normalize_domain_token, normalize_domains_list, normalize_ports_spec, content_unchanged, write_if_changed, ensure_dir, free_kb_for_dir, is_file_up_to_date, copy_file_stream_atomic, stage_file_to_ram, persist_file_from_ram, read_memtotal_kb, is_low_ram_effective, resolve_effective_gomemlimit, url_decode, url_decode_plus, base64_decode, http_error_code, http_fetch_detailed, expand_mirror_urls, PANEL_LOG_PATH, ACTIVE_OP_PATH, format_log_time, panel_log, read_panel_logs, clear_panel_logs, write_active_op, clear_active_op, read_active_op, read_engine_logs, DOW_KEYS, get_router_clock, eval_schedule_rule };
