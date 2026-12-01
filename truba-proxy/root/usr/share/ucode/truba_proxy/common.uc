'use strict';

import * as fs from 'fs';

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function now_ms() {
	let t = time();
	return int(t) * 1000;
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
	return match(d, /^[a-z0-9_*]([a-z0-9_.*-]*[a-z0-9_*])?$/) != null;
}

// Accepts array or comma/space/newline separated string; lowercases, dedups, drops invalid.
function normalize_domains_list(raw) {
	let items = [];
	if (type(raw) == 'array')
		items = raw;
	else if (type(raw) == 'string')
		items = split(replace(replace(replace(raw, '\n', ' '), ',', ' '), '\t', ' '), ' ');
	let seen = {};
	let out = [];
	for (let i = 0; i < length(items); i++) {
		if (type(items[i]) != 'string')
			continue;
		let d = lc(trim(items[i]));
		while (length(d) > 0 && substr(d, length(d) - 1) == '.')
			d = substr(d, 0, length(d) - 1);
		if (d == '' || !is_valid_domain(d) || seen[d])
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

export { now_ms, find_bin, run_cmd, run_cmd_status, sh_quote, read_trimmed, is_valid_ipv4, is_valid_ipv6, is_valid_ip, is_valid_cidr, is_valid_mac, is_valid_ifname, normalize_domains_list, normalize_ports_spec, content_unchanged, write_if_changed, read_memtotal_kb, is_low_ram_effective, url_decode, url_decode_plus, base64_decode };
