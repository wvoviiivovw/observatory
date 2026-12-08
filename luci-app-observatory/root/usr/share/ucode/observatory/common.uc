'use strict';

import * as fs from 'fs';
import * as uci from 'uci';
import { CONTRACK_ACCT_PATH, S, SERVICE_PORTS, UCI_CONFIG_PATH } from 'observatory.state';
function now_ms() {
	let c = clock(true);
	if (type(c) == 'array' && length(c) >= 2)
		return (c[0] * 1000) + int(c[1] / 1000000);
	return time() * 1000;
}

function read_trimmed(path) {
	let content = fs.readfile(path);
	if (content == null)
		return null;
	return trim(content);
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

function ensure_uci_file() {
	if (!fs.access(UCI_CONFIG_PATH, 'r'))
		fs.writefile(UCI_CONFIG_PATH, "config global 'settings'\n\toption poll_ms '2000'\n\n");
}

function uci_err_msg(cur) {
	if (cur && type(cur.error) == 'function') {
		let e = cur.error();
		if (e) return '' + e;
	}
	if (type(uci.error) == 'function') {
		let e = uci.error();
		if (e) return '' + e;
	}
	return 'unknown error';
}

function is_valid_ipv4(ip) {
	if (type(ip) != 'string')
		return false;
	let m = match(ip, /^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$/);
	if (!m)
		return false;
	for (let i = 1; i <= 4; i++) {
		let n = int(m[i]);
		if (n < 0 || n > 255)
			return false;
	}
	return true;
}

function is_valid_ipv6(ip) {
	if (type(ip) != 'string')
		return false;
	if (match(ip, /^[0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){5}$/) != null)
		return false;
	if (index(ip, ':') < 0 || match(ip, /^[0-9a-fA-F:]+$/) == null)
		return false;
	return (index(ip, '::') >= 0 || length(split(ip, ':')) == 8);
}

function is_valid_ip(ip) {
	return is_valid_ipv4(ip) || is_valid_ipv6(ip);
}

function is_valid_mac(mac) {
	if (type(mac) != 'string')
		return false;
	return match(mac, /^[0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){5}$/) != null;
}

function is_valid_cidr(cidr) {
	if (type(cidr) != 'string')
		return false;
	let sl = index(cidr, '/');
	if (sl <= 0)
		return false;
	let net = substr(cidr, 0, sl);
	let pfx_str = substr(cidr, sl + 1);
	if (!match(pfx_str, /^[0-9]{1,3}$/))
		return false;
	let pfx = int(pfx_str);
	if (is_valid_ipv4(net))
		return pfx >= 0 && pfx <= 32;
	if (is_valid_ipv6(net))
		return pfx >= 0 && pfx <= 128;
	return false;
}

function is_valid_ifname(ifname) {
	if (type(ifname) != 'string' || ifname == '' || ifname == '.' || ifname == '..')
		return false;
	if (index(ifname, '..') >= 0)
		return false;
	return match(ifname, /^[a-zA-Z0-9._-]+$/) != null;
}

function normalize_domains_list(raw) {
	if (type(raw) != 'string')
		return [];
	let toks = split(trim(raw), /[,;\t\r\n ]+/);
	let out = [];
	let seen = {};
	for (let i = 0; i < length(toks) && length(out) < 200; i++) {
		let d = lc(trim(toks[i]));
		if (d == '') continue;
		if (substr(d, 0, 8) == 'https://') d = substr(d, 8);
		else if (substr(d, 0, 7) == 'http://') d = substr(d, 7);
		let sl = index(d, '/');
		if (sl >= 0) d = substr(d, 0, sl);
		let col = index(d, ':');
		if (col >= 0) d = substr(d, 0, col);
		if (substr(d, 0, 2) == '*.') d = substr(d, 2);
		while (length(d) > 0 && substr(d, 0, 1) == '.')
			d = substr(d, 1);
		while (length(d) > 0 && substr(d, length(d) - 1) == '.')
			d = substr(d, 0, length(d) - 1);
		if (d == '') continue;
		if (!match(d, /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/))
			continue;
		if (!exists(seen, d)) {
			seen[d] = true;
			push(out, d);
		}
	}
	return out;
}

function normalize_ports_list(raw) {
	if (type(raw) != 'string')
		return [];
	let toks = split(trim(raw), /[,;\t\r\n ]+/);
	let out = [];
	let seen = {};
	for (let i = 0; i < length(toks) && length(out) < 32; i++) {
		let tok = trim(toks[i]);
		if (tok == '') continue;
		let m = match(tok, /^([0-9]{1,5})(-([0-9]{1,5}))?$/);
		if (!m) continue;
		let p1 = int(m[1]);
		if (p1 < 1 || p1 > 65535) continue;
		let spec = '' + p1;
		if (m[3] && m[3] != '') {
			let p2 = int(m[3]);
			if (p2 < p1 || p2 > 65535) continue;
			if (p2 > p1) spec = p1 + '-' + p2;
		}
		if (!exists(seen, spec)) {
			seen[spec] = true;
			push(out, spec);
		}
	}
	return out;
}

function is_private_ip(ip) {
	if (!ip)
		return false;
	if (substr(ip, 0, 8) == '192.168.' || substr(ip, 0, 3) == '10.' || substr(ip, 0, 4) == '127.')
		return true;
	if (substr(ip, 0, 8) == '169.254.')
		return true;
	if (substr(ip, 0, 4) == '172.') {
		let m172 = match(ip, /^172\.([0-9]+)\./);
		if (m172) {
			let second = int(m172[1]);
			if (second >= 16 && second <= 31)
				return true;
		}
	}
	let lcip = lc(ip);
	if (lcip == '::1' || substr(lcip, 0, 4) == 'fe80' || substr(lcip, 0, 2) == 'fc' || substr(lcip, 0, 2) == 'fd')
		return true;
	return false;
}

function round1(val) {
	if (val == null || val < 0)
		return 0.0;
	return int(0.5 + (val * 10.0)) / 10.0;
}

function round2(val) {
	if (val == null || val < 0)
		return 0.0;
	return int(0.5 + (val * 100.0)) / 100.0;
}

function parse_float_2(s) {
	if (s == null)
		return null;
	let str = trim('' + s);
	let m = match(str, /^(-?[0-9]+)(\.([0-9]+))?$/);
	if (!m)
		return null;
	let neg = substr(str, 0, 1) == '-';
	let whole = int(m[1]);
	if (whole < 0) whole = -whole;
	let frac = 0.0;
	if (m[3] && m[3] != '') {
		let fs3 = substr(m[3] + '000', 0, 3);
		frac = int(fs3) / 1000.0;
	}
	let res = whole + frac;
	if (neg) res = -res;
	return int((res >= 0 ? 0.5 : -0.5) + (res * 100.0)) / 100.0;
}

function is_multicast_or_bcast(ip) {
	if (!ip || ip == '255.255.255.255')
		return true;
	let m = match(ip, /^([0-9]+)\./);
	if (m) {
		let o1 = int(m[1]);
		if (o1 >= 224 && o1 <= 239)
			return true;
		if (o1 == 0)
			return true;
	}
	let lcip = lc(ip);
	if (substr(lcip, 0, 2) == 'ff' || lcip == '::')
		return true;
	return false;
}

function is_doh_domain(dom) {
	if (!dom || type(dom) != 'string')
		return false;
	let d = lc(dom);
	if (index(d, 'dns.google') >= 0 ||
		index(d, 'cloudflare-dns.com') >= 0 ||
		index(d, 'dns.quad9.net') >= 0 ||
		index(d, 'quad9.net') >= 0 ||
		index(d, 'dns.adguard') >= 0 ||
		index(d, 'dns.nextdns.io') >= 0 ||
		index(d, 'doh.opendns.com') >= 0 ||
		index(d, 'dns.opendns.com') >= 0 ||
		index(d, 'freedns.controld.com') >= 0 ||
		index(d, 'dns.mullvad.net') >= 0 ||
		index(d, 'doh.cleanbrowsing.org') >= 0 ||
		index(d, 'doh.') >= 0)
		return true;
	return false;
}

function freq_to_channel(freq_mhz) {
	let f = int(freq_mhz || 0);
	if (f == 2484) return 14;
	if (f >= 2412 && f <= 2472) return int((f - 2407) / 5);
	if (f >= 4900 && f < 5900) return int((f - 5000) / 5);
	if (f >= 5955 && f <= 7115) return int((f - 5950) / 5);
	return null;
}

function read_sysfs_phy(ifname) {
	if (!ifname || !match(ifname, /^[a-zA-Z0-9._-]+$/))
		return null;
	let pname = read_trimmed('/sys/class/net/' + ifname + '/phy80211/name');
	if (pname && pname != '')
		return pname;
	if (type(fs.readlink) == 'function') {
		let rl = fs.readlink('/sys/class/net/' + ifname + '/phy80211');
		if (rl && rl != '') {
			let segs = split(rl, '/');
			for (let i = length(segs) - 1; i >= 0; i--) {
				if (segs[i] != '')
					return segs[i];
			}
		}
	}
	return null;
}

function is_neigh_alive(st) {
	return (st == 'REACHABLE' || st == 'STALE' || st == 'DELAY' || st == 'PROBE' || st == 'PERMANENT');
}

function parse_nud_state(parts) {
	if (!parts || length(parts) < 2)
		return 'NONE';
	for (let k = length(parts) - 1; k >= 1; k--) {
		let tok = uc(parts[k]);
		if (tok == 'REACHABLE' || tok == 'STALE' || tok == 'DELAY' || tok == 'PROBE' ||
			tok == 'FAILED' || tok == 'INCOMPLETE' || tok == 'NOARP' || tok == 'PERMANENT')
			return tok;
	}
	return 'NONE';
}

function split_host_port(addr) {
	if (!addr)
		return { ip: '', port: 0 };
	let m6 = match(addr, /^\[([^\]]+)\]:([0-9]+|\*)$/);
	if (m6)
		return { ip: m6[1], port: (m6[2] == '*') ? 0 : int(m6[2]) };
	let last_colon = -1;
	for (let i = length(addr) - 1; i >= 0; i--) {
		if (substr(addr, i, 1) == ':') {
			last_colon = i;
			break;
		}
	}
	if (last_colon < 0)
		return { ip: addr, port: 0 };
	let ip_part = substr(addr, 0, last_colon);
	let port_part = substr(addr, last_colon + 1);
	if (substr(ip_part, 0, 1) == '[' && substr(ip_part, length(ip_part) - 1, 1) == ']')
		ip_part = substr(ip_part, 1, length(ip_part) - 2);
	return { ip: ip_part, port: (port_part == '*') ? 0 : int(port_part) };
}

function validate_history_path(p) {
	if (type(p) != 'string')
		return false;
	if (length(p) < 6 || length(p) > 200)
		return false;
	if (index(p, '..') >= 0 || index(p, '//') >= 0)
		return false;
	if (substr(p, length(p) - 1) == '/')
		return false;
	if (!match(p, /^\/(tmp|etc|mnt|overlay)\/[a-zA-Z0-9._\/-]+$/))
		return false;
	return true;
}

function parent_dirname(p) {
	for (let i = length(p) - 1; i >= 0; i--) {
		if (substr(p, i, 1) == '/')
			return (i == 0) ? '/' : substr(p, 0, i);
	}
	return '';
}

function ensure_acct_enabled() {
	let val = read_trimmed(CONTRACK_ACCT_PATH);
	if (val == '1')
		return true;
	if (val == '0') {
		fs.writefile(CONTRACK_ACCT_PATH, '1\n');
		return read_trimmed(CONTRACK_ACCT_PATH) == '1';
	}
	return false;
}

function service_label(proto, dport) {
	let p = '' + dport;
	if (proto == 'udp' && p == '443')
		return 'QUIC';
	if (exists(SERVICE_PORTS, p))
		return SERVICE_PORTS[p];
	return uc(proto) + ':' + p;
}

function strip_dot(dom) {
	if (!dom || type(dom) != 'string')
		return dom;
	if (length(dom) > 1 && substr(dom, length(dom) - 1) == '.')
		return substr(dom, 0, length(dom) - 1);
	return dom;
}

function normalize_ip(ip) {
	if (!ip || type(ip) != 'string')
		return '';
	let s = trim(ip);
	if (substr(s, 0, 1) == '[' && substr(s, length(s) - 1) == ']')
		s = substr(s, 1, length(s) - 2);
	let pct = index(s, '%');
	if (pct > 0)
		s = substr(s, 0, pct);
	if (index(s, ':') < 0)
		return s;

	s = lc(s);
	let dbl = index(s, '::');
	let groups = [];
	if (dbl >= 0) {
		let left_s = substr(s, 0, dbl);
		let right_s = substr(s, dbl + 2);
		let left = (left_s != '') ? split(left_s, ':') : [];
		let right = (right_s != '') ? split(right_s, ':') : [];
		let missing = 8 - length(left) - length(right);
		if (missing < 0)
			return s;
		for (let i = 0; i < length(left); i++)
			push(groups, left[i]);
		for (let i = 0; i < missing; i++)
			push(groups, '0');
		for (let i = 0; i < length(right); i++)
			push(groups, right[i]);
	} else {
		groups = split(s, ':');
	}
	if (length(groups) != 8)
		return s;
	let nums = [];
	for (let i = 0; i < 8; i++)
		push(nums, hex(groups[i] || '0'));
	return sprintf('%04x:%04x:%04x:%04x:%04x:%04x:%04x:%04x',
		nums[0], nums[1], nums[2], nums[3], nums[4], nums[5], nums[6], nums[7]);
}

function lookup_map_ip(m, ip) {
	if (!m || !ip || ip == '')
		return null;
	if (exists(m, ip))
		return m[ip];
	let nip = normalize_ip(ip);
	return (nip != '' && exists(m, nip)) ? m[nip] : null;
}

function decode_hex_ipv4(hex_str) {
	if (length(hex_str) != 8)
		return hex_str;
	let b0 = hex(substr(hex_str, 0, 2));
	let b1 = hex(substr(hex_str, 2, 2));
	let b2 = hex(substr(hex_str, 4, 2));
	let b3 = hex(substr(hex_str, 6, 2));
	return sprintf('%d.%d.%d.%d', b3, b2, b1, b0);
}

function sh_single_quote(s) {
	return "'" + join("'\\''", split('' + s, "'")) + "'";
}

function sh_quote(s) {
	return sh_single_quote(s);
}

function get_uptime_ms() {
	return now_ms();
}

function decode_hex_ipv6(hex_str) {
	if (!hex_str || length(hex_str) != 32)
		return hex_str || '';
	let uh = uc(hex_str);
	if (uh == '00000000000000000000000000000000')
		return '::';
	if (uh == '00000000000000000000000001000000' || uh == '00000000000000000000000000000001')
		return '::1';
	if (substr(uh, 0, 16) == '0000000000000000' && (substr(uh, 16, 8) == 'FFFF0000' || substr(uh, 16, 8) == '0000FFFF'))
		return decode_hex_ipv4(substr(uh, 24, 8));
	let groups = [];
	for (let w = 0; w < 4; w++) {
		let word = substr(uh, w * 8, 8);
		push(groups, substr(word, 6, 2) + substr(word, 4, 2));
		push(groups, substr(word, 2, 2) + substr(word, 0, 2));
	}
	return normalize_ip(join(':', groups));
}

function uci_get_safe(cur, pkg, sec, opt) {
	if (!cur)
		return null;
	let v = null;
	try {
		v = cur.get(pkg, sec, opt);
	} catch (e) {
		v = null;
	}
	return v;
}

function read_observatory_proxy_settings() {
	ensure_uci_file();
	let cur = uci.cursor();
	let api_url = '';
	let secret = '';
	let monitoring_enabled = true;
	if (cur && cur.load('observatory')) {
		let u = uci_get_safe(cur, 'observatory', 'settings', 'clash_api_url');
		let s = uci_get_safe(cur, 'observatory', 'settings', 'clash_secret');
		let m = uci_get_safe(cur, 'observatory', 'settings', 'clash_monitor_enabled');
		if (u != null) api_url = trim('' + u);
		if (s != null) secret = trim('' + s);
		if (m != null) monitoring_enabled = (trim('' + m) != '0');
	}
	return {
		clash_api_url: api_url,
		clash_secret: secret,
		clash_monitor_enabled: monitoring_enabled ? '1' : '0',
		monitoring_enabled: monitoring_enabled
	};
}

function get_local_ips_cached() {
	let now_s = time();
	if (length(S.local_ips_cache.ips) > 0 && (now_s - S.local_ips_cache.ts) < 15)
		return S.local_ips_cache.ips;
	let lan_first = [];
	let others = [];
	let seen = {};
	let add_ip = function(ip, is_lan) {
		if (!ip || !is_valid_ipv4(ip) || substr(ip, 0, 4) == '127.' || substr(ip, 0, 8) == '169.254.')
			return;
		if (exists(seen, ip))
			return;
		seen[ip] = true;
		if (is_lan) push(lan_first, ip);
		else push(others, ip);
	};
	let is_excluded_dev = function(dev) {
		let ld = lc(dev || '');
		if (ld == '' || ld == 'lo')
			return true;
		return (substr(ld, 0, 3) == 'tun' || substr(ld, 0, 3) == 'tap' ||
			substr(ld, 0, 2) == 'wg' || substr(ld, 0, 3) == 'awg' ||
			substr(ld, 0, 4) == 'sing' || substr(ld, 0, 5) == 'clash' ||
			substr(ld, 0, 4) == 'meta' || substr(ld, 0, 4) == 'utun' ||
			substr(ld, 0, 9) == 'tailscale' || substr(ld, 0, 2) == 'zt' ||
			substr(ld, 0, 5) == 'pppoe' || substr(ld, 0, 3) == 'wan' ||
			substr(ld, 0, 4) == 'wwan' || substr(ld, 0, 3) == 'ifb' ||
			substr(ld, 0, 4) == 'veth' || substr(ld, 0, 6) == 'docker');
	};
	let cur = uci.cursor();
	if (cur && cur.load('network')) {
		let lan_ip = uci_get_safe(cur, 'network', 'lan', 'ipaddr');
		if (type(lan_ip) == 'array') {
			for (let i = 0; i < length(lan_ip); i++) {
				let s = trim('' + lan_ip[i]);
				let sl = index(s, '/');
				add_ip((sl > 0) ? substr(s, 0, sl) : s, true);
			}
		} else if (lan_ip) {
			let parts = split(trim('' + lan_ip), /[ \t]+/);
			for (let i = 0; i < length(parts); i++) {
				let sl = index(parts[i], '/');
				add_ip((sl > 0) ? substr(parts[i], 0, sl) : parts[i], true);
			}
		}
	}
	let ip_bin = find_bin(['/sbin/ip', '/usr/sbin/ip', '/bin/ip']);
	if (ip_bin) {
		let raw = run_cmd(ip_bin + ' -4 addr show 2>/dev/null');
		if (raw) {
			let lines = split(raw, '\n');
			let cur_dev = '';
			for (let i = 0; i < length(lines); i++) {
				let hm = match(lines[i], /^[0-9]+:[ \t]+([^:@ \t]+)/);
				if (hm) {
					cur_dev = hm[1];
					continue;
				}
				if (is_excluded_dev(cur_dev))
					continue;
				let am = match(trim(lines[i]), /^inet[ \t]+([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)/);
				if (am) {
					let ldev = lc(cur_dev);
					if (ldev == 'br-lan' || substr(ldev, 0, 3) == 'br-' || substr(ldev, 0, 3) == 'lan')
						add_ip(am[1], true);
					else if (substr(ldev, 0, 3) == 'eth' || substr(ldev, 0, 2) == 'en')
						add_ip(am[1], false);
				}
			}
		}
	}
	let out = [];
	for (let i = 0; i < length(lan_first); i++) push(out, lan_first[i]);
	if (length(out) == 0) {
		for (let i = 0; i < length(others); i++) push(out, others[i]);
	}
	S.local_ips_cache = { ts: now_s, ips: out };
	return out;
}

function get_router_hostname_lc() {
	let now_s = time();
	if (S.router_hostname_cache.name != null && (now_s - S.router_hostname_cache.ts) < 60)
		return S.router_hostname_cache.name;
	let hn = read_trimmed('/proc/sys/kernel/hostname');
	if (!hn || hn == '' || hn == '(none)') {
		let cur = uci.cursor();
		if (cur && cur.load('system')) {
			cur.foreach('system', 'system', function(s) {
				if ((!hn || hn == '') && s.hostname)
					hn = trim('' + s.hostname);
			});
		}
	}
	let res = lc(hn || 'openwrt');
	S.router_hostname_cache = { ts: now_s, name: res };
	return res;
}

function is_router_self_hostname(host) {
	let lh = lc(trim('' + (host || '')));
	if (lh == '')
		return false;
	if (substr(lh, 0, 1) == '[' && substr(lh, length(lh) - 1) == ']')
		lh = substr(lh, 1, length(lh) - 2);
	if (lh == '127.0.0.1' || lh == 'localhost' || lh == 'localhost.localdomain' ||
		lh == '::1' || lh == '0.0.0.0' || lh == '::' || lh == '*' ||
		lh == 'openwrt' || lh == 'openwrt.lan' || lh == 'router' || lh == 'router.lan')
		return true;
	let rhn = get_router_hostname_lc();
	if (rhn != '' && (lh == rhn || lh == (rhn + '.lan') || lh == (rhn + '.local')))
		return true;
	if (length(lh) > 4 && substr(lh, length(lh) - 4) == '.lan') {
		let base_lh = substr(lh, 0, length(lh) - 4);
		if (base_lh == rhn || base_lh == 'openwrt' || base_lh == 'router')
			return true;
	}
	return false;
}

function url_encode_component(s) {
	let str = (s == null) ? '' : ('' + s);
	let n = length(str);
	let out = [];
	for (let i = 0; i < n; i++) {
		let b = ord(str, i);
		if ((b >= 48 && b <= 57) || (b >= 65 && b <= 90) || (b >= 97 && b <= 122) ||
			b == 45 || b == 95 || b == 46 || b == 126) {
			push(out, substr(str, i, 1));
		} else {
			push(out, sprintf('%%%02X', b));
		}
	}
	return join('', out);
}

function parse_json_relaxed(raw) {
	if (!raw || type(raw) != 'string')
		return null;
	let t = trim(raw);
	if (t == '')
		return null;
	let parsed = null;
	try {
		parsed = json(t);
	} catch (e) {
		parsed = null;
	}
	if (type(parsed) == 'object' || type(parsed) == 'array')
		return parsed;

	let work = t;
	if (index(work, '//') >= 0 || index(work, '/*') >= 0) {
		let lines = split(work, '\n');
		let out_lines = [];
		let in_block = false;
		for (let i = 0; i < length(lines); i++) {
			let line = lines[i];
			let n = length(line);
			let chunks = [];
			let mark = 0;
			let p = 0;
			let in_str = false;
			while (p < n) {
				let c = ord(line, p);
				if (in_block) {
					if (c == 42 && (p + 1) < n && ord(line, p + 1) == 47) {
						in_block = false;
						p += 2;
						mark = p;
					} else {
						p++;
					}
				} else if (in_str) {
					if (c == 92) {
						p += 2;
					} else if (c == 34) {
						in_str = false;
						p++;
					} else {
						p++;
					}
				} else {
					if (c == 34) {
						in_str = true;
						p++;
					} else if (c == 47 && (p + 1) < n && ord(line, p + 1) == 47) {
						if (p > mark)
							push(chunks, substr(line, mark, p - mark));
						mark = n;
						p = n;
						break;
					} else if (c == 47 && (p + 1) < n && ord(line, p + 1) == 42) {
						if (p > mark)
							push(chunks, substr(line, mark, p - mark));
						in_block = true;
						p += 2;
						mark = p;
					} else {
						p++;
					}
				}
			}
			if (!in_block && mark < n)
				push(chunks, substr(line, mark, n - mark));
			push(out_lines, join('', chunks));
		}
		work = join('\n', out_lines);
		try {
			parsed = json(work);
		} catch (e) {
			parsed = null;
		}
		if (type(parsed) == 'object' || type(parsed) == 'array')
			return parsed;
	}

	let wn = length(work);
	let wchunks = [];
	let wmark = 0;
	let wp = 0;
	let win_str = false;
	while (wp < wn) {
		let c = ord(work, wp);
		if (win_str) {
			if (c == 92) {
				wp += 2;
			} else if (c == 34) {
				win_str = false;
				wp++;
			} else {
				wp++;
			}
		} else {
			if (c == 34) {
				win_str = true;
				wp++;
			} else if (c == 44) {
				let la = wp + 1;
				while (la < wn) {
					let lc_b = ord(work, la);
					if (lc_b == 32 || lc_b == 9 || lc_b == 10 || lc_b == 13)
						la++;
					else
						break;
				}
				if (la < wn && (ord(work, la) == 125 || ord(work, la) == 93)) {
					if (wp > wmark)
						push(wchunks, substr(work, wmark, wp - wmark));
					wmark = wp + 1;
				}
				wp++;
			} else {
				wp++;
			}
		}
	}
	if (wmark < wn)
		push(wchunks, substr(work, wmark, wn - wmark));
	let clean = join('', wchunks);
	try {
		parsed = json(clean);
	} catch (e) {
		parsed = null;
	}
	return (type(parsed) == 'object' || type(parsed) == 'array') ? parsed : null;
}

function parse_ipv4_octets(ip) {
	if (type(ip) != 'string')
		return null;
	let m = match(ip, /^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$/);
	if (!m)
		return null;
	let out = [];
	for (let i = 1; i <= 4; i++) {
		let n = int(m[i]);
		if (n < 0 || n > 255)
			return null;
		push(out, n);
	}
	return out;
}

function parse_ipv6_words(ip) {
	if (type(ip) != 'string' || index(ip, ':') < 0)
		return null;
	let nip = normalize_ip(ip);
	let parts = split(nip, ':');
	if (length(parts) != 8)
		return null;
	let out = [];
	for (let i = 0; i < 8; i++) {
		if (!match(parts[i], /^[0-9a-fA-F]{1,4}$/))
			return null;
		push(out, hex(parts[i]));
	}
	return out;
}

function ip_in_cidr(ip, cidr) {
	if (!ip || !cidr || type(cidr) != 'string')
		return false;
	let sl = index(cidr, '/');
	let net_str = (sl >= 0) ? substr(cidr, 0, sl) : cidr;
	let prefix = (sl >= 0) ? int(substr(cidr, sl + 1)) : -1;

	let ip4 = parse_ipv4_octets(ip);
	let net4 = parse_ipv4_octets(net_str);
	if (ip4 && net4) {
		if (prefix < 0) prefix = 32;
		if (prefix > 32) return false;
		if (prefix == 0) return true;
		let full = int(prefix / 8);
		let rem = prefix % 8;
		for (let i = 0; i < full; i++) {
			if (ip4[i] != net4[i])
				return false;
		}
		if (rem > 0) {
			let mask = (0xff << (8 - rem)) & 0xff;
			if ((ip4[full] & mask) != (net4[full] & mask))
				return false;
		}
		return true;
	}

	let ip6 = parse_ipv6_words(ip);
	let net6 = parse_ipv6_words(net_str);
	if (ip6 && net6) {
		if (prefix < 0) prefix = 128;
		if (prefix > 128) return false;
		if (prefix == 0) return true;
		let full = int(prefix / 16);
		let rem = prefix % 16;
		for (let i = 0; i < full; i++) {
			if (ip6[i] != net6[i])
				return false;
		}
		if (rem > 0) {
			let mask = (0xffff << (16 - rem)) & 0xffff;
			if ((ip6[full] & mask) != (net6[full] & mask))
				return false;
		}
		return true;
	}
	return false;
}

function ip_in_cidrs(ip, cidrs) {
	if (!ip || type(cidrs) != 'array')
		return false;
	for (let i = 0; i < length(cidrs); i++) {
		if (ip_in_cidr(ip, cidrs[i]))
			return true;
	}
	return false;
}

function is_fake_ip_addr(ip, fakeip_cidr) {
	if (!ip || ip == '')
		return false;
	if (ip_in_cidr(ip, '198.18.0.0/15'))
		return true;
	if (fakeip_cidr && fakeip_cidr != '' && fakeip_cidr != '198.18.0.0/15')
		return ip_in_cidr(ip, fakeip_cidr);
	return false;
}

function is_loopback_ip(ip) {
	if (!ip || trim('' + ip) == '')
		return false;
	let s = lc(trim('' + ip));
	if (s == '127.0.0.1' || s == '::1' || s == '::ffff:127.0.0.1' || substr(s, 0, 4) == '127.')
		return true;
	if (normalize_ip(s) == '0000:0000:0000:0000:0000:0000:0000:0001')
		return true;
	return false;
}

function is_self_ip(ip, router_ips) {
	if (!ip || trim('' + ip) == '')
		return true;
	if (is_loopback_ip(ip))
		return true;
	if (router_ips && lookup_map_ip(router_ips, ip) != null)
		return true;
	return false;
}

function get_active_dnsmasq_conf_dirs(use_fallback) {
	let dirs = [];
	let seen = {};
	let add_dir = function(d) {
		if (!d) return;
		d = trim('' + d);
		if (d == '' || exists(seen, d))
			return;
		seen[d] = true;
		push(dirs, d);
	};

	let var_etc = fs.lsdir('/var/etc');
	if (var_etc) {
		for (let i = 0; i < length(var_etc); i++) {
			let fn = var_etc[i];
			if (substr(fn, 0, 12) != 'dnsmasq.conf')
				continue;
			let raw = fs.readfile('/var/etc/' + fn);
			if (!raw) continue;
			let lines = split(raw, '\n');
			for (let j = 0; j < length(lines); j++) {
				let cm = match(trim(lines[j]), /^conf-dir=([^,]+)/);
				if (cm)
					add_dir(cm[1]);
			}
		}
	}

	let cur = uci.cursor();
	cur.foreach('dhcp', 'dnsmasq', function(s) {
		if (type(s.confdir) == 'array') {
			for (let i = 0; i < length(s.confdir); i++)
				add_dir(s.confdir[i]);
		} else if (s.confdir) {
			add_dir(s.confdir);
		}
		if (use_fallback && s['.name'])
			add_dir('/tmp/dnsmasq.' + s['.name'] + '.d');
	});

	if (use_fallback && length(dirs) == 0)
		add_dir('/tmp/dnsmasq.d');

	return dirs;
}

function read_small_conf(path) {
	let st = fs.stat(path);
	// Skip multi-megabyte adblock domain lists inside conf-dir
	if (!st || st.type != 'file' || st.size > 65536)
		return null;
	return fs.readfile(path);
}

function read_cpu_stat() {
	let raw = fs.readfile('/proc/stat');
	if (!raw)
		return null;
	let nl = index(raw, '\n');
	let first = trim(nl >= 0 ? substr(raw, 0, nl) : raw);
	if (substr(first, 0, 3) != 'cpu')
		return null;
	let cols = split(first, /[ \t]+/);
	if (length(cols) < 5 || cols[0] != 'cpu')
		return null;
	let total = 0;
	for (let i = 1; i < length(cols) && i <= 8; i++) {
		if (match(cols[i], /^[0-9]+$/))
			total += int(cols[i]);
	}
	let idle_val = match(cols[4], /^[0-9]+$/) ? int(cols[4]) : 0;
	let iowait_val = (length(cols) > 5 && match(cols[5], /^[0-9]+$/)) ? int(cols[5]) : 0;
	let idle = idle_val + iowait_val;
	if (total <= 0)
		return null;
	return { total: total, idle: idle };
}

function calc_cpu_pct(cur, prev) {
	if (!cur || !prev)
		return null;
	let dt = cur.total - prev.total;
	let di = cur.idle - prev.idle;
	if (dt <= 0)
		return null;
	if (di < 0) di = 0;
	if (di > dt) di = dt;
	let pct = ((dt - di) * 100.0) / dt;
	if (pct < 0.0) pct = 0.0;
	if (pct > 100.0) pct = 100.0;
	return round1(pct);
}

function parse_cpu_stat_cols(cols) {
	let user = (length(cols) > 1 && match(cols[1], /^[0-9]+$/)) ? int(cols[1]) : 0;
	let nice = (length(cols) > 2 && match(cols[2], /^[0-9]+$/)) ? int(cols[2]) : 0;
	let sys = (length(cols) > 3 && match(cols[3], /^[0-9]+$/)) ? int(cols[3]) : 0;
	let idle = (length(cols) > 4 && match(cols[4], /^[0-9]+$/)) ? int(cols[4]) : 0;
	let iowait = (length(cols) > 5 && match(cols[5], /^[0-9]+$/)) ? int(cols[5]) : 0;
	let irq = (length(cols) > 6 && match(cols[6], /^[0-9]+$/)) ? int(cols[6]) : 0;
	let softirq = (length(cols) > 7 && match(cols[7], /^[0-9]+$/)) ? int(cols[7]) : 0;
	let steal = (length(cols) > 8 && match(cols[8], /^[0-9]+$/)) ? int(cols[8]) : 0;
	let sum = user + nice + sys + idle + iowait + irq + softirq + steal;
	return {
		user: user,
		nice: nice,
		sys: sys,
		idle: idle,
		iowait: iowait,
		irq: irq,
		softirq: softirq,
		steal: steal,
		sum: sum
	};
}

function read_cpu_detail() {
	let raw = fs.readfile('/proc/stat');
	if (!raw)
		return null;
	let lines = split(raw, '\n');
	let total = null;
	let cores = {};
	for (let i = 0; i < length(lines); i++) {
		let line = trim(lines[i]);
		if (substr(line, 0, 3) != 'cpu')
			continue;
		let cols = split(line, /[ \t]+/);
		if (length(cols) < 5)
			continue;
		if (cols[0] == 'cpu') {
			total = parse_cpu_stat_cols(cols);
		} else {
			let cm = match(cols[0], /^cpu([0-9]+)$/);
			if (cm)
				cores[cm[1]] = parse_cpu_stat_cols(cols);
		}
	}
	if (!total || total.sum <= 0)
		return null;
	return { total: total, cores: cores };
}

function clamp_pct1(v) {
	if (v < 0.0) v = 0.0;
	if (v > 100.0) v = 100.0;
	return round1(v);
}

function calc_cpu_detail(prev, cur) {
	let core_keys = (cur && type(cur.cores) == 'object') ? keys(cur.cores) : [];
	sort(core_keys, function(a, b) { return int(a) - int(b); });
	let core_cnt = (length(core_keys) > 0) ? length(core_keys) : 1;

	if (!cur || !cur.total || !prev || !prev.total || cur.total.sum <= prev.total.sum) {
		let zero_cores = [];
		for (let i = 0; i < length(core_keys); i++)
			push(zero_cores, { id: int(core_keys[i]), busy_pct: 0.0, softirq_pct: 0.0 });
		return {
			cores: core_cnt,
			busy_pct: 0.0,
			usr_pct: 0.0,
			sys_pct: 0.0,
			softirq_pct: 0.0,
			irq_pct: 0.0,
			iowait_pct: 0.0,
			max_core_busy_pct: 0.0,
			max_core_idx: 0,
			per_core: zero_cores
		};
	}

	let ct = cur.total;
	let pt = prev.total;
	let dt = ct.sum - pt.sum;
	let d_user = ((ct.user - pt.user) > 0 ? (ct.user - pt.user) : 0) + ((ct.nice - pt.nice) > 0 ? (ct.nice - pt.nice) : 0);
	let d_sys = (ct.sys >= pt.sys) ? (ct.sys - pt.sys) : 0;
	let d_idle = (ct.idle >= pt.idle) ? (ct.idle - pt.idle) : 0;
	let d_iowait = (ct.iowait >= pt.iowait) ? (ct.iowait - pt.iowait) : 0;
	let d_irq = (ct.irq >= pt.irq) ? (ct.irq - pt.irq) : 0;
	let d_softirq = (ct.softirq >= pt.softirq) ? (ct.softirq - pt.softirq) : 0;

	let busy_ticks = dt - d_idle - d_iowait;
	if (busy_ticks < 0) busy_ticks = 0;
	if (busy_ticks > dt) busy_ticks = dt;

	let busy_pct = clamp_pct1((busy_ticks * 100.0) / dt);
	let usr_pct = clamp_pct1((d_user * 100.0) / dt);
	let sys_pct = clamp_pct1((d_sys * 100.0) / dt);
	let softirq_pct = clamp_pct1((d_softirq * 100.0) / dt);
	let irq_pct = clamp_pct1((d_irq * 100.0) / dt);
	let iowait_pct = clamp_pct1((d_iowait * 100.0) / dt);

	let per_core = [];
	let max_busy = -1.0;
	let max_idx = 0;
	let p_cores = (type(prev.cores) == 'object') ? prev.cores : {};

	for (let i = 0; i < length(core_keys); i++) {
		let ck = core_keys[i];
		let cid = int(ck);
		let cc = cur.cores[ck];
		let pc = exists(p_cores, ck) ? p_cores[ck] : null;
		let c_busy = 0.0;
		let c_siq = 0.0;
		if (cc && pc && cc.sum > pc.sum) {
			let c_dt = cc.sum - pc.sum;
			let cd_idle = (cc.idle >= pc.idle) ? (cc.idle - pc.idle) : 0;
			let cd_iow = (cc.iowait >= pc.iowait) ? (cc.iowait - pc.iowait) : 0;
			let cd_siq = (cc.softirq >= pc.softirq) ? (cc.softirq - pc.softirq) : 0;
			let cb_ticks = c_dt - cd_idle - cd_iow;
			if (cb_ticks < 0) cb_ticks = 0;
			if (cb_ticks > c_dt) cb_ticks = c_dt;
			c_busy = clamp_pct1((cb_ticks * 100.0) / c_dt);
			c_siq = clamp_pct1((cd_siq * 100.0) / c_dt);
		}
		if (c_busy > max_busy) {
			max_busy = c_busy;
			max_idx = cid;
		}
		push(per_core, {
			id: cid,
			busy_pct: c_busy,
			softirq_pct: c_siq
		});
	}
	if (max_busy < 0.0) {
		max_busy = busy_pct;
		max_idx = 0;
	}

	return {
		cores: core_cnt,
		busy_pct: busy_pct,
		usr_pct: usr_pct,
		sys_pct: sys_pct,
		softirq_pct: softirq_pct,
		irq_pct: irq_pct,
		iowait_pct: iowait_pct,
		max_core_busy_pct: max_busy,
		max_core_idx: max_idx,
		per_core: per_core
	};
}

function u32_wrap_delta(cur, prev) {
	let c = cur & 0xffffffff;
	let p = prev & 0xffffffff;
	return (c >= p) ? (c - p) : ((4294967296 - p) + c);
}

function read_softnet_stats() {
	let now_t = now_ms();
	if (S.prev_softnet && S.prev_softnet.last_result && S.prev_softnet.ts_ms > 0 &&
		(now_t - S.prev_softnet.ts_ms) >= 0 && (now_t - S.prev_softnet.ts_ms) < 50) {
		return S.prev_softnet.last_result;
	}
	let raw = fs.readfile('/proc/net/softnet_stat');
	let zero_res = {
		processed_total: 0,
		dropped_total: 0,
		time_squeeze_total: 0,
		processed_delta: 0,
		dropped_delta: 0,
		time_squeeze_delta: 0,
		dropped_rate: 0.0,
		time_squeeze_rate: 0.0
	};
	if (!raw)
		return zero_res;

	let lines = split(raw, '\n');
	let cur_cpus = [];
	let raw_proc_sum = 0;
	let raw_drop_sum = 0;
	let raw_squeeze_sum = 0;
	for (let i = 0; i < length(lines); i++) {
		let ln = trim(lines[i]);
		if (ln == '')
			continue;
		let cols = split(ln, /[ \t]+/);
		if (length(cols) < 3)
			continue;
		let p_val = hex(cols[0]) & 0xffffffff;
		let d_val = hex(cols[1]) & 0xffffffff;
		let s_val = hex(cols[2]) & 0xffffffff;
		push(cur_cpus, { processed: p_val, dropped: d_val, time_squeeze: s_val });
		raw_proc_sum += p_val;
		raw_drop_sum += d_val;
		raw_squeeze_sum += s_val;
	}
	if (length(cur_cpus) == 0)
		return zero_res;

	let proc_d = 0;
	let drop_d = 0;
	let squeeze_d = 0;
	let proc_tot = raw_proc_sum;
	let drop_tot = raw_drop_sum;
	let squeeze_tot = raw_squeeze_sum;
	let drop_rate = 0.0;
	let squeeze_rate = 0.0;

	if (S.prev_softnet && type(S.prev_softnet.cpus) == 'array' && length(S.prev_softnet.cpus) == length(cur_cpus)) {
		let prev_cpus = S.prev_softnet.cpus;
		for (let i = 0; i < length(cur_cpus); i++) {
			proc_d += u32_wrap_delta(cur_cpus[i].processed, prev_cpus[i].processed);
			drop_d += u32_wrap_delta(cur_cpus[i].dropped, prev_cpus[i].dropped);
			squeeze_d += u32_wrap_delta(cur_cpus[i].time_squeeze, prev_cpus[i].time_squeeze);
		}
		proc_tot = (S.prev_softnet.totals ? S.prev_softnet.totals.processed : raw_proc_sum) + proc_d;
		drop_tot = (S.prev_softnet.totals ? S.prev_softnet.totals.dropped : raw_drop_sum) + drop_d;
		squeeze_tot = (S.prev_softnet.totals ? S.prev_softnet.totals.time_squeeze : raw_squeeze_sum) + squeeze_d;
		let dt_sec = (S.prev_softnet.ts_ms > 0) ? ((now_t - S.prev_softnet.ts_ms) / 1000.0) : 0.0;
		if (dt_sec > 0.05) {
			drop_rate = round1(drop_d / dt_sec);
			squeeze_rate = round1(squeeze_d / dt_sec);
		}
	}

	let res = {
		processed_total: proc_tot,
		dropped_total: drop_tot,
		time_squeeze_total: squeeze_tot,
		processed_delta: proc_d,
		dropped_delta: drop_d,
		time_squeeze_delta: squeeze_d,
		dropped_rate: drop_rate,
		time_squeeze_rate: squeeze_rate
	};
	S.prev_softnet = {
		ts_ms: now_t,
		cpus: cur_cpus,
		totals: { processed: proc_tot, dropped: drop_tot, time_squeeze: squeeze_tot },
		last_result: res
	};
	return res;
}

function read_basic_sys_metrics() {
	let uptime_raw = read_trimmed('/proc/uptime');
	let uptime = 0;
	if (uptime_raw) {
		let up_parts = split(uptime_raw, ' ');
		uptime = int(up_parts[0]);
	}

	let load_raw = read_trimmed('/proc/loadavg');
	let load_1m = '0.00';
	if (load_raw) {
		let lp = split(load_raw, ' ');
		load_1m = lp[0] || '0.00';
	}

	let mem_raw = fs.readfile('/proc/meminfo');
	let mem_total = 0;
	let mem_avail = 0;
	if (mem_raw) {
		let mt = match(mem_raw, /MemTotal:[ \t]+([0-9]+)[ \t]+kB/);
		let ma = match(mem_raw, /MemAvailable:[ \t]+([0-9]+)[ \t]+kB/);
		if (mt) mem_total = int(mt[1]);
		if (ma) mem_avail = int(ma[1]);
	}
	let mem_used_pct = (mem_total > 0) ? int(((mem_total - mem_avail) * 100) / mem_total) : 0;

	let ct_count = int(read_trimmed('/proc/sys/net/netfilter/nf_conntrack_count') || '0');
	let ct_max = int(read_trimmed('/proc/sys/net/netfilter/nf_conntrack_max') || '16384');

	return {
		uptime: uptime,
		load: load_1m,
		mem_used_pct: mem_used_pct,
		conntrack_count: ct_count,
		conntrack_max: ct_max
	};
}

function classify_iface_kind(ifname, meta, gw_devs) {
	if (fs.stat('/sys/class/net/' + ifname + '/bridge') != null)
		return 'bridge';
	if (fs.stat('/sys/class/net/' + ifname + '/phy80211') != null || fs.stat('/sys/class/net/' + ifname + '/wireless') != null)
		return 'wifi_ap';
	if (meta && meta.is_dsa_conduit)
		return 'virtual';
	let z = meta ? lc(meta.zone || '') : '';
	let p = meta ? lc(meta.proto || '') : '';
	let l = meta ? lc(join(' ', meta.logical || [])) : '';
	let fn = lc(ifname);
	if (substr(fn, 0, 2) == 'wg' || substr(fn, 0, 3) == 'awg' || substr(fn, 0, 4) == 'warp' ||
		substr(fn, 0, 7) == 'amnezia' || substr(fn, 0, 3) == 'tun' || substr(fn, 0, 3) == 'tap' ||
		substr(fn, 0, 4) == 'sing' || substr(fn, 0, 4) == 'xray' || substr(fn, 0, 4) == 'ovpn' ||
		substr(fn, 0, 9) == 'tailscale' || substr(fn, 0, 2) == 'zt' ||
		p == 'wireguard' || p == 'amneziawg' || p == 'openvpn' ||
		index(z, 'vpn') >= 0 || index(z, 'awg') >= 0 || index(z, 'warp') >= 0 ||
		index(l, 'vpn') >= 0 || index(l, 'wg') >= 0 || index(l, 'awg') >= 0 || index(l, 'warp') >= 0)
		return 'vpn';
	if (substr(fn, 0, 5) == 'pppoe' || substr(fn, 0, 3) == 'wan' || p == 'pppoe' ||
		index(z, 'wan') >= 0 || exists(gw_devs, ifname))
		return 'wan';
	if (meta && meta.master)
		return 'lan_port';
	return 'virtual';
}

function compute_iface_role(ifname, kind, is_dsa_conduit, wg_by_dev) {
	if (is_dsa_conduit)
		return 'dsa_conduit';
	if (kind == 'bridge')
		return 'bridge';
	if (kind == 'wifi_ap')
		return 'wifi_ap';
	if (kind == 'wan')
		return 'wan';
	if (kind == 'vpn') {
		let wg = (wg_by_dev && exists(wg_by_dev, ifname)) ? wg_by_dev[ifname] : null;
		return (wg && wg.wg_role == 'server') ? 'vpn_server' : 'vpn_uplink';
	}
	if (kind == 'lan_port')
		return 'lan_port';
	return 'virtual';
}

function get_ip_client_lookup() {
	let map = {};
	let ensure_rec = function(ip) {
		if (!ip || !is_valid_ip(ip))
			return null;
		let nip = normalize_ip(ip);
		if (!exists(map, nip))
			map[nip] = { name: '', mac: '' };
		return map[nip];
	};

	let hostname = read_trimmed('/proc/sys/kernel/hostname') || 'OpenWrt';
	let local_ips = get_local_ips_cached();
	for (let i = 0; i < length(local_ips); i++) {
		let r = ensure_rec(local_ips[i]);
		if (r && r.name == '')
			r.name = hostname + ' (router)';
	}
	let lo4 = ensure_rec('127.0.0.1');
	if (lo4 && lo4.name == '')
		lo4.name = hostname + ' (router)';
	let lo6 = ensure_rec('::1');
	if (lo6 && lo6.name == '')
		lo6.name = hostname + ' (router)';

	let cur = uci.cursor();
	if (cur) {
		try {
			if (cur.load('dhcp')) {
				cur.foreach('dhcp', 'host', function(s) {
					let hname = (s.name != null) ? trim('' + s.name) : '';
					let hmac = '';
					if (type(s.mac) == 'array' && length(s.mac) > 0)
						hmac = uc(trim('' + s.mac[0]));
					else if (s.mac != null)
						hmac = uc(trim('' + s.mac));
					if (hmac == '*' || hmac == '00:00:00:00:00:00')
						hmac = '';
					let ips = (type(s.ip) == 'array') ? s.ip : (s.ip != null ? [s.ip] : []);
					for (let i = 0; i < length(ips); i++) {
						let r = ensure_rec(trim('' + ips[i]));
						if (!r) continue;
						if (hname != '' && r.name == '') r.name = hname;
						if (hmac != '' && r.mac == '') r.mac = hmac;
					}
				});
			}
		} catch (e) {}
	}

	let leases = fs.readfile('/tmp/dhcp.leases');
	if (leases) {
		let lines = split(leases, '\n');
		for (let i = 0; i < length(lines); i++) {
			let parts = split(trim(lines[i]), /[ \t]+/);
			if (length(parts) < 4) continue;
			let r = ensure_rec(trim(parts[2]));
			if (!r) continue;
			let lmac = uc(trim(parts[1]));
			let lname = trim(parts[3]);
			if (lmac != '' && lmac != '*' && lmac != '00:00:00:00:00:00')
				r.mac = lmac;
			if (lname != '' && lname != '*')
				r.name = lname;
		}
	}

	let odhcpd_raw = fs.readfile('/tmp/hosts/odhcpd');
	if (odhcpd_raw) {
		let lines = split(odhcpd_raw, '\n');
		for (let i = 0; i < length(lines); i++) {
			let line = trim(lines[i]);
			if (line == '' || substr(line, 0, 1) == '#') continue;
			let parts = split(line, /[ \t]+/);
			if (length(parts) < 2) continue;
			let r = ensure_rec(trim(parts[0]));
			if (!r) continue;
			let lname = trim(parts[1]);
			if (lname != '' && lname != '*' && r.name == '')
				r.name = lname;
		}
	}

	let arp_raw = fs.readfile('/proc/net/arp');
	if (arp_raw) {
		let lines = split(arp_raw, '\n');
		for (let i = 1; i < length(lines); i++) {
			let parts = split(trim(lines[i]), /[ \t]+/);
			if (length(parts) < 4) continue;
			let r = ensure_rec(trim(parts[0]));
			if (!r) continue;
			let amac = uc(trim(parts[3]));
			if (amac != '' && amac != '00:00:00:00:00:00' && r.mac == '')
				r.mac = amac;
		}
	}

	return map;
}

export { now_ms, read_trimmed, find_bin, run_cmd, ensure_uci_file, uci_err_msg, is_valid_ipv4, is_valid_ipv6, is_valid_ip, is_valid_mac, is_valid_cidr, is_valid_ifname, normalize_domains_list, normalize_ports_list, is_private_ip, round1, round2, parse_float_2, is_multicast_or_bcast, is_doh_domain, freq_to_channel, read_sysfs_phy, is_neigh_alive, parse_nud_state, split_host_port, validate_history_path, parent_dirname, ensure_acct_enabled, service_label, strip_dot, normalize_ip, lookup_map_ip, decode_hex_ipv4, sh_single_quote, sh_quote, get_uptime_ms, decode_hex_ipv6, uci_get_safe, read_observatory_proxy_settings, get_local_ips_cached, get_router_hostname_lc, is_router_self_hostname, url_encode_component, parse_json_relaxed, parse_ipv4_octets, parse_ipv6_words, ip_in_cidr, ip_in_cidrs, is_fake_ip_addr, is_loopback_ip, is_self_ip, get_active_dnsmasq_conf_dirs, read_small_conf, read_cpu_stat, calc_cpu_pct, read_cpu_detail, calc_cpu_detail, read_softnet_stats, read_basic_sys_metrics, classify_iface_kind, compute_iface_role, get_ip_client_lookup };
