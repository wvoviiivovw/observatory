'use strict';

import * as fs from 'fs';

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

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

function read_trimmed(path) {
	let s = null;
	try { s = fs.readfile(path); } catch (e) { s = null; }
	if (s == null)
		return null;
	return trim(s);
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

function expand_mirror_urls(url, mirror_url, g) {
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
	let gh = is_github_url(url);
	let jsd = gh ? to_jsdelivr_url(url) : null;
	let ghp1 = gh ? ('https://ghfast.top/' + url) : null;
	let ghp2 = gh ? ('https://mirror.ghproxy.com/' + url) : null;
	let cust = (gh && custom_pfx != '') ? (custom_pfx + url) : null;

	if (mode == 'direct') {
		add(url);
		add(mirror_url);
	} else if (mode == 'jsdelivr') {
		add(jsd);
		add(mirror_url);
		add(url);
		add(ghp1);
	} else if (mode == 'ghproxy') {
		add(ghp1);
		add(ghp2);
		add(mirror_url);
		add(jsd);
		add(url);
	} else if (mode == 'custom') {
		add(cust);
		add(mirror_url);
		add(url);
		add(jsd);
	} else {
		add(url);
		add(mirror_url);
		add(jsd);
		add(ghp1);
		add(ghp2);
	}
	return out;
}

export { now_ms, find_bin, run_cmd, run_cmd_status, run_cmd_capture, sh_quote, read_trimmed, is_valid_ipv4, is_valid_ipv6, is_valid_ip, is_valid_cidr, is_valid_mac, is_valid_ifname, normalize_domain_token, normalize_domains_list, normalize_ports_spec, content_unchanged, write_if_changed, ensure_dir, free_kb_for_dir, is_file_up_to_date, copy_file_stream_atomic, stage_file_to_ram, persist_file_from_ram, read_memtotal_kb, is_low_ram_effective, url_decode, url_decode_plus, base64_decode, expand_mirror_urls };
