'use strict';

import * as fs from 'fs';
import * as uci from 'uci';
import { find_bin, run_cmd, run_cmd_status, run_cmd_capture, sh_quote, read_trimmed, write_if_changed, ensure_dir, free_kb_for_dir, stage_file_to_ram, persist_file_from_ram, is_low_ram_effective, is_valid_ip, is_valid_ipv4, is_valid_ipv6, is_valid_cidr, is_valid_mac, is_valid_ifname, normalize_ports_spec, normalize_domain_token, normalize_domains_list, expand_mirror_urls, http_fetch_detailed, get_router_clock, eval_schedule_rule } from 'truba_proxy.common';
import { parse_proxy_uri } from 'truba_proxy.uri_parser';
import { as_list, merge_geo_assets, resolve_geo_dir, resolve_persist_geo_dir, resolve_persist_rs_dir, resolve_persist_subs_dir, RAM_GEO_DIR, SUBS_DIR } from 'truba_proxy.config';

// truba-proxy owns fwmark/ct mark bits 0..7 ONLY (mask 0x000000ff) and routing tables 100..119.
// Upper bits (8..31) belong to external services (e.g. observatory_qos owns 0x0fff0000) and must always be preserved via bitmasks.
export const MARK_MASK = '0x000000ff';
export const MARK_KEEP = '0xffffff00';
export const QOS_MARK_MASK = 0x0fff0000;
export const TPROXY_MARK = 1;
export const TUN_MARK = 2;
export const SINGBOX_MARK = 4;
// Disjoint single-bit marks for sing-box auto_redirect (also disjoint from legacy default reset mark 0x2025).
export const AUTO_REDIRECT_INPUT_MARK = 0x10;
export const AUTO_REDIRECT_OUTPUT_MARK = 0x40;
export const AUTO_REDIRECT_RESET_MARK = 0x80;
export const TPROXY_TABLE = 105;
export const TUN_TABLE = 106;
export const AUTO_REDIRECT_TABLE = 107;
export const AUTO_REDIRECT_RULE_INDEX = 9000;
export const AUTO_REDIRECT_FALLBACK_RULE_INDEX = 32768;
export const SINGBOX_NFT_TABLE = 'sing-box';
export const FW4_AUTO_REDIRECT_FILE = '/etc/nftables.d/0-sing-box-auto-redirect.nft';
export const TUN_AUTO_RS_TAG = 'rs_tun_auto_include';
export const DNS_PORT = 5300;
export const RUN_DIR = '/tmp/truba_proxy';
export const RS_DIR = '/tmp/truba_proxy/rulesets';
export const OBSERVATORY_D = '/usr/sbin/observatory_d';
const CATALOG_PATH = '/usr/share/truba-proxy/rulesets_catalog.json';
const MGMT_PORTS = [22, 53, 80, 443, 9090, 9095];
const RS_CACHE_TTL = 86400;

const DOH_V4 = ['1.1.1.1', '1.0.0.1', '8.8.8.8', '8.8.4.4', '9.9.9.9', '149.112.112.112', '94.140.14.14', '94.140.15.15', '208.67.222.222', '208.67.220.220', '76.76.2.0', '76.76.10.0'];
const DOH_V6 = ['2606:4700:4700::1111', '2606:4700:4700::1001', '2001:4860:4860::8888', '2001:4860:4860::8844', '2620:fe::fe', '2620:fe::9'];
const BYPASS_V4 = ['0.0.0.0/8', '10.0.0.0/8', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.168.0.0/16', '224.0.0.0/4', '240.0.0.0/4'];
const BYPASS_V6 = ['::1/128', 'fc00::/7', 'fe80::/10', 'ff00::/8'];
const BYPASS_V4_NONLAN = ['0.0.0.0/8', '127.0.0.0/8', '169.254.0.0/16', '224.0.0.0/4', '240.0.0.0/4'];
const BYPASS_V6_NONLAN = ['::1/128', 'fe80::/10', 'ff00::/8'];

// ---------- small helpers ----------

function uniq(arr) {
	let seen = {};
	let out = [];
	for (let i = 0; i < length(arr); i++) {
		let k = '' + arr[i];
		if (!seen[k]) {
			seen[k] = true;
			push(out, arr[i]);
		}
	}
	return out;
}

function concat(a, b) {
	let out = [];
	for (let i = 0; i < length(a); i++)
		push(out, a[i]);
	for (let i = 0; i < length(b); i++)
		push(out, b[i]);
	return out;
}

function to_json(o) {
	return sprintf('%.2J', o) + '\n';
}

function by_priority(a, b) {
	let pa = int(a.priority || 100);
	let pb = int(b.priority || 100);
	if (pa != pb)
		return pa - pb;
	return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
}

function is_on(v, def) {
	if (v == null || v == '')
		return def;
	return v == '1' || v == 'true' || v == true;
}

function read_json_file(path) {
	let s = null;
	try { s = fs.readfile(path); } catch (e) { s = null; }
	if (!s)
		return null;
	let j = null;
	try { j = json(s); } catch (e) { j = null; }
	return j;
}

function host_cidr(ip) {
	if (index(ip, '/') >= 0)
		return ip;
	return ip + (index(ip, ':') >= 0 ? '/128' : '/32');
}

function ipv4_in_cidr(ip, cidr) {
	let slash = index(cidr, '/');
	if (slash < 0)
		return ip == cidr;
	let network = substr(cidr, 0, slash);
	let prefix = substr(cidr, slash + 1);
	if (!is_valid_ipv4(ip) || !is_valid_ipv4(network) || !match(prefix, /^[0-9]{1,2}$/))
		return false;
	let bits = int(prefix);
	if (bits > 32)
		return false;
	let a = split(ip, '.');
	let n = split(network, '.');
	let masks = [0, 128, 192, 224, 240, 248, 252, 254];
	for (let i = 0; i < 4; i++) {
		let remaining = bits - i * 8;
		let mask = remaining >= 8 ? 255 : (remaining <= 0 ? 0 : masks[remaining]);
		if ((int(a[i]) & mask) != (int(n[i]) & mask))
			return false;
	}
	return true;
}

function parse_ipv6_words(ip) {
	if (!ip || index(ip, ':') < 0)
		return null;
	let s = lc(trim(ip));
	let dc = index(s, '::');
	let left = [], right = [];
	if (dc >= 0) {
		if (index(substr(s, dc + 2), '::') >= 0)
			return null;
		let ls = substr(s, 0, dc);
		let rs = substr(s, dc + 2);
		left = (ls != '') ? split(ls, ':') : [];
		right = (rs != '') ? split(rs, ':') : [];
		if (length(left) + length(right) > 8)
			return null;
	} else {
		left = split(s, ':');
		if (length(left) != 8)
			return null;
	}
	let words = [];
	for (let i = 0; i < length(left); i++) {
		if (!match(left[i], /^[0-9a-f]{1,4}$/)) return null;
		push(words, hex(left[i]));
	}
	if (dc >= 0) {
		let miss = 8 - length(left) - length(right);
		for (let i = 0; i < miss; i++)
			push(words, 0);
	}
	for (let i = 0; i < length(right); i++) {
		if (!match(right[i], /^[0-9a-f]{1,4}$/)) return null;
		push(words, hex(right[i]));
	}
	return length(words) == 8 ? words : null;
}

function cidr_contains_cidr(outer, inner) {
	if (!outer || !inner)
		return false;
	if (outer == inner)
		return true;
	let os = index(outer, '/'), is_ = index(inner, '/');
	let oip = (os >= 0) ? substr(outer, 0, os) : outer;
	let iip = (is_ >= 0) ? substr(inner, 0, is_) : inner;
	let is_v6 = (index(oip, ':') >= 0);
	if (is_v6 != (index(iip, ':') >= 0))
		return false;
	if (!is_v6) {
		let op = (os >= 0) ? int(substr(outer, os + 1)) : 32;
		let ip_ = (is_ >= 0) ? int(substr(inner, is_ + 1)) : 32;
		if (op < 0 || op > 32 || ip_ < op)
			return false;
		return ipv4_in_cidr(iip, oip + '/' + op);
	}
	let op = (os >= 0) ? int(substr(outer, os + 1)) : 128;
	let ip_ = (is_ >= 0) ? int(substr(inner, is_ + 1)) : 128;
	if (op < 0 || op > 128 || ip_ < op)
		return false;
	let ow = parse_ipv6_words(oip);
	let iw = parse_ipv6_words(iip);
	if (!ow || !iw)
		return false;
	for (let i = 0; i < 8; i++) {
		let rem = op - i * 16;
		if (rem <= 0)
			break;
		let mask = (rem >= 16) ? 65535 : ((65535 << (16 - rem)) & 65535);
		if ((ow[i] & mask) != (iw[i] & mask))
			return false;
	}
	return true;
}

// ---------- environment collection ----------

function collect_lan() {
	let lan = { ifnames: [], ips: [], cidrs: [] };
	let out = run_cmd('ubus call network.interface.lan status 2>/dev/null');
	let j = null;
	if (out) {
		try { j = json(trim(out)); } catch (e) { j = null; }
	}
	if (type(j) == 'object') {
		let dev = j.l3_device || j.device;
		if (dev)
			push(lan.ifnames, dev);
		let a4 = j['ipv4-address'] || [];
		for (let i = 0; i < length(a4); i++) {
			push(lan.ips, a4[i].address);
			let mask = int(a4[i].mask);
			push(lan.cidrs, a4[i].address + '/' + mask);
		}
		let a6 = j['ipv6-address'] || [];
		for (let i = 0; i < length(a6); i++)
			push(lan.ips, a6[i].address);
	}
	if (!length(lan.ifnames))
		push(lan.ifnames, 'br-lan');
	return lan;
}

function is_link_local_v6(ip) {
	return type(ip) == 'string' && match(lc(ip), /^fe[89ab][0-9a-f]:/) != null;
}

function inspect_dnsmasq() {
	let dm = find_bin(['/usr/sbin/dnsmasq', '/sbin/dnsmasq', '/usr/bin/dnsmasq']);
	if (!dm)
		return { found: false, path: '', version: '', has_nftset: false, has_ipset: false, compile_opts: '' };
	let out = run_cmd(sh_quote(dm) + ' --version 2>&1') || '';
	let lines = split(out, '\n');
	let ver = '';
	let opts = '';
	for (let i = 0; i < length(lines); i++) {
		let l = trim(lines[i]);
		if (ver == '' && match(l, /^Dnsmasq version /i)) {
			let vm = match(l, /version[ \t]+([0-9A-Za-z._-]+)/i);
			if (vm) ver = vm[1];
		}
		if (opts == '' && match(l, /^Compile time options:/i))
			opts = trim(replace(l, /^Compile time options:[ \t]*/i, ''));
	}
	let low = lc(opts != '' ? opts : out);
	let has_nft = (match(low, /(^|[ \t])no-nftset($|[ \t\r\n])/) == null) && (match(low, /(^|[ \t])nftset($|[ \t\r\n])/) != null);
	let has_ip = (match(low, /(^|[ \t])no-ipset($|[ \t\r\n])/) == null) && (match(low, /(^|[ \t])ipset($|[ \t\r\n])/) != null);
	return {
		found: true,
		path: dm,
		version: ver,
		has_nftset: has_nft,
		has_ipset: has_ip,
		compile_opts: opts
	};
}

function detect_dnsmasq_nftset() {
	return inspect_dnsmasq().has_nftset == true;
}

function collect_neighbors() {
	let map = {};
	let host_to_mac = {};
	let add = function(mac, ip) {
		if (!is_valid_mac(mac) || !is_valid_ip(ip))
			return;
		if (is_link_local_v6(ip))
			return;
		mac = lc(mac);
		if (!map[mac])
			map[mac] = [];
		let l = map[mac];
		for (let i = 0; i < length(l); i++) {
			if (l[i] == ip)
				return;
		}
		push(l, ip);
	};
	let reg_host = function(name, mac) {
		let h = lc(trim('' + (name || '')));
		if (h == '' || h == '*' || !is_valid_mac(mac))
			return;
		let lm = lc(mac);
		if (!host_to_mac[h])
			host_to_mac[h] = lm;
		let dot = index(h, '.');
		if (dot > 0) {
			let sh = substr(h, 0, dot);
			if (sh != '' && !host_to_mac[sh])
				host_to_mac[sh] = lm;
		}
	};
	let out = run_cmd('ip neigh show 2>/dev/null') || '';
	let lines = split(out, '\n');
	for (let i = 0; i < length(lines); i++) {
		let line = lines[i];
		if (match(line, /(^|[ \t])(FAILED|INCOMPLETE)($|[ \t])/))
			continue;
		let m = match(line, /^([0-9a-fA-F:.]+) .*lladdr ([0-9a-fA-F:]{17})/);
		if (m && is_valid_ip(m[1]))
			add(m[2], m[1]);
	}
	let leases = null;
	try { leases = fs.readfile('/tmp/dhcp.leases'); } catch (e) { leases = null; }
	if (leases) {
		let ll = split(leases, '\n');
		for (let i = 0; i < length(ll); i++) {
			let f = split(trim(ll[i]), ' ');
			if (length(f) >= 3 && is_valid_mac(f[1]) && is_valid_ipv4(f[2])) {
				add(f[1], f[2]);
				if (length(f) >= 4)
					reg_host(f[3], f[1]);
			}
		}
	}
	// Static DHCP leases from UCI dhcp.@host[]
	try {
		let dc = uci.cursor();
		let dall = dc.get_all('dhcp') || {};
		let dnames = keys(dall);
		for (let i = 0; i < length(dnames); i++) {
			let sec = dall[dnames[i]];
			if (!sec || sec['.type'] != 'host')
				continue;
			let macs = [];
			if (type(sec.mac) == 'array') {
				for (let k = 0; k < length(sec.mac); k++) {
					let parts = split(trim('' + sec.mac[k]), /[ \t,]+/);
					for (let p = 0; p < length(parts); p++) {
						if (is_valid_mac(parts[p]))
							push(macs, lc(parts[p]));
					}
				}
			} else if (type(sec.mac) == 'string') {
				let parts = split(trim(sec.mac), /[ \t,]+/);
				for (let p = 0; p < length(parts); p++) {
					if (is_valid_mac(parts[p]))
						push(macs, lc(parts[p]));
				}
			}
			let hip = (type(sec.ip) == 'string') ? trim(sec.ip) : '';
			let hname = (type(sec.name) == 'string') ? trim(sec.name) : '';
			for (let k = 0; k < length(macs); k++) {
				if (hip != '' && is_valid_ip(hip))
					add(macs[k], hip);
				if (hname != '')
					reg_host(hname, macs[k]);
			}
		}
	} catch (e) {}
	// Static MAC/IP or MAC/hostname mappings from /etc/ethers
	let ethers = null;
	try { ethers = fs.readfile('/etc/ethers'); } catch (e) { ethers = null; }
	if (ethers) {
		let el = split(ethers, '\n');
		for (let i = 0; i < length(el); i++) {
			let line = trim(replace(el[i], /#.*$/, ''));
			if (line == '')
				continue;
			let f = split(line, /[ \t]+/);
			if (length(f) >= 2 && is_valid_mac(f[0])) {
				if (is_valid_ip(f[1]))
					add(f[0], f[1]);
				else
					reg_host(f[1], f[0]);
			}
		}
	}
	// IPv6/IPv4 leases correlated via hostname from /tmp/hosts/odhcpd
	let odhcpd = null;
	try { odhcpd = fs.readfile('/tmp/hosts/odhcpd'); } catch (e) { odhcpd = null; }
	if (odhcpd) {
		let ol = split(odhcpd, '\n');
		for (let i = 0; i < length(ol); i++) {
			let line = trim(ol[i]);
			if (line == '' || substr(line, 0, 1) == '#')
				continue;
			let f = split(line, /[ \t]+/);
			if (length(f) < 2 || !is_valid_ip(f[0]) || is_link_local_v6(f[0]))
				continue;
			let ip = f[0];
			for (let k = 1; k < length(f); k++) {
				let hn = lc(trim(f[k]));
				if (hn == '')
					continue;
				let dot = index(hn, '.');
				let short_hn = (dot > 0) ? substr(hn, 0, dot) : hn;
				let mac = host_to_mac[hn] || host_to_mac[short_hn];
				if (mac) {
					add(mac, ip);
					break;
				}
			}
		}
	}
	return map;
}

function collect_resolv() {
	let out = [];
	let s = null;
	try { s = fs.readfile('/tmp/resolv.conf.auto'); } catch (e) { s = null; }
	if (!s) {
		try { s = fs.readfile('/etc/resolv.conf'); } catch (e) { s = null; }
	}
	let lines = split(s || '', '\n');
	for (let i = 0; i < length(lines); i++) {
		let m = match(trim(lines[i]), /^nameserver[ \t]+([0-9a-fA-F:.]+)/);
		if (m && is_valid_ip(m[1]) && substr(m[1], 0, 4) != '127.' && m[1] != '::1')
			push(out, m[1]);
	}
	return out;
}

function load_catalog() {
	let j = read_json_file(CATALOG_PATH);
	let map = {};
	if (type(j) == 'object' && type(j.items) == 'array') {
		for (let i = 0; i < length(j.items); i++)
			map[j.items[i].id] = j.items[i];
	}
	return map;
}

function load_sub_nodes(cfg) {
	let map = {};
	let persist_subs = resolve_persist_subs_dir(cfg.global || {});
	for (let i = 0; i < length(cfg.subscriptions); i++) {
		let id = cfg.subscriptions[i].id;
		let ram_p = SUBS_DIR + '/' + id + '.nodes.json';
		if (persist_subs && fs.access(persist_subs + '/' + id + '.nodes.json', 'r'))
			stage_file_to_ram(persist_subs + '/' + id + '.nodes.json', ram_p, 4096);
		let j = read_json_file(ram_p);
		if (type(j) != 'array' && persist_subs)
			j = read_json_file(persist_subs + '/' + id + '.nodes.json');
		map[id] = (type(j) == 'array') ? j : [];
	}
	return map;
}

function detect_ipv6_available() {
	if (!fs.access('/proc/net/if_inet6', 'r'))
		return false;
	let dis_all = read_trimmed('/proc/sys/net/ipv6/conf/all/disable_ipv6');
	if (dis_all == '1')
		return false;
	let dis_def = read_trimmed('/proc/sys/net/ipv6/conf/default/disable_ipv6');
	if (dis_def == '1')
		return false;
	let out = run_cmd('ip -6 addr show 2>/dev/null') || '';
	return index(out, 'inet6 ') >= 0;
}

function collect_router_ips() {
	let ips = [];
	let out = run_cmd('ip -o addr show 2>/dev/null') || '';
	let lines = split(out, '\n');
	for (let i = 0; i < length(lines); i++) {
		let m = match(lines[i], /[ \t]+inet6?[ \t]+([0-9a-fA-F:.]+)\//);
		if (m && is_valid_ip(m[1]))
			push(ips, m[1]);
	}
	return uniq(ips);
}

function gather_ctx(cfg, engine, low_ram) {
	let dm_info = inspect_dnsmasq();
	return {
		engine: engine || { found: false, version_family: '1.12+', features: {}, engine_variant: 'sing-box' },
		low_ram: low_ram == true,
		ipv6_available: detect_ipv6_available(),
		dnsmasq_info: dm_info,
		has_dnsmasq_nftset: dm_info.has_nftset == true,
		clock: get_router_clock(),
		router_ips: collect_router_ips(),
		lan: collect_lan(),
		neigh: collect_neighbors(),
		resolv: collect_resolv(),
		catalog: load_catalog(),
		sub_nodes: load_sub_nodes(cfg),
		rs: {}
	};
}

// ---------- rule-set paths / preparation ----------

function rs_tag_catalog(id) { return 'rs_' + id; }
function rs_tag_custom(id) { return 'cs_' + id; }

function sanitize_tag_part(s) {
	let out = replace(lc('' + (s || '')), /[^a-z0-9]+/g, '_');
	out = replace(out, /^_+|_+$/g, '');
	return out != '' ? out : 'x';
}

function djb2_hex(s) {
	let h = 5381;
	for (let i = 0; i < length(s); i++)
		h = ((h * 33) ^ ord(s, i)) & 0x7fffffff;
	return sprintf('%06x', h & 0xffffff);
}

function parse_geo_token(tok, default_kind) {
	if (type(tok) != 'string')
		return null;
	let t = trim(tok);
	let file = null;
	let kind = default_kind || 'geosite';
	let tag = null;
	let m = match(t, /^ext:([A-Za-z0-9_.-]+\.dat):([A-Za-z0-9_@!.:-]+)$/);
	if (m) {
		file = m[1];
		tag = m[2];
		let lf = lc(file);
		if (index(lf, 'geoip') >= 0)
			kind = 'geoip';
		else if (index(lf, 'geosite') >= 0)
			kind = 'geosite';
	} else {
		m = match(t, /^geosite:([A-Za-z0-9_@!.:-]+)$/);
		if (m) {
			file = 'geosite.dat';
			kind = 'geosite';
			tag = m[1];
		} else {
			m = match(t, /^geoip:([A-Za-z0-9_@!.:-]+)$/);
			if (m) {
				file = 'geoip.dat';
				kind = 'geoip';
				tag = m[1];
			}
		}
	}
	if (!file || !tag)
		return null;
	let base = 'gd_' + sanitize_tag_part(replace(file, /\.dat$/i, '')) + '_' + sanitize_tag_part(tag);
	if (length(base) > 40)
		base = substr(base, 0, 33) + '_' + djb2_hex(file + ':' + tag);
	return { file: file, kind: kind, tag: tag, rs_tag: base, raw: t };
}

function stage_persistent_assets(cfg) {
	let g = (cfg && cfg.global) ? cfg.global : {};
	let warnings = [];
	let geo_staged = 0;
	let geo_ram_freed = 0;
	let rs_staged = 0;
	let subs_staged = 0;
	ensure_dir(RUN_DIR);
	ensure_dir(RAM_GEO_DIR);
	ensure_dir(RS_DIR);
	ensure_dir(SUBS_DIR);

	// 1. Geo (.dat) assets stay on persistent storage (read-only during compile/inspect — zero RAM duplication).
	// Reclaim any legacy .dat duplicates left in RAM tmpfs, and only stage small non-.dat geo files (.srs/.lst/.txt/.json).
	let merged = merge_geo_assets(g, (cfg && cfg.geo_assets) ? cfg.geo_assets : []);
	for (let i = 0; i < length(merged); i++) {
		let a = merged[i];
		if (!a || !a.persist_path || a.persist_path == '' || !a.ram_path || a.persist_path == a.ram_path)
			continue;
		if (!fs.access(a.persist_path, 'r'))
			continue;
		if (match(a.ram_path, /\.dat$/i)) {
			if (fs.access(a.ram_path, 'r')) {
				try {
					if (fs.unlink(a.ram_path) == true)
						geo_ram_freed++;
				} catch (e) {}
			}
		}
	}
	let persist_geo = resolve_persist_geo_dir(g);
	if (persist_geo && persist_geo != RAM_GEO_DIR && fs.access(persist_geo, 'r')) {
		let entries = null;
		try { entries = fs.lsdir(persist_geo); } catch (e) { entries = null; }
		for (let i = 0; entries && i < length(entries); i++) {
			let fn = entries[i];
			if (match(fn, /\.dat$/i)) {
				let ram_dup = RAM_GEO_DIR + '/' + fn;
				if (fs.access(ram_dup, 'r')) {
					try {
						if (fs.unlink(ram_dup) == true)
							geo_ram_freed++;
					} catch (e) {}
				}
				continue;
			}
			if (!match(fn, /\.(srs|lst|txt|json)$/i))
				continue;
			let sr = stage_file_to_ram(persist_geo + '/' + fn, RAM_GEO_DIR + '/' + fn, 8192);
			if (sr.staged)
				geo_staged++;
		}
	}

	// 2. Stage persistent compiled/cached rule-sets (.srs / .list) into RAM
	let persist_rs = resolve_persist_rs_dir(g);
	if (persist_rs && persist_rs != RS_DIR && fs.access(persist_rs, 'r')) {
		let entries = null;
		try { entries = fs.lsdir(persist_rs); } catch (e) { entries = null; }
		for (let i = 0; entries && i < length(entries); i++) {
			let fn = entries[i];
			if (!match(fn, /\.(srs|list|json)$/i))
				continue;
			let sr = stage_file_to_ram(persist_rs + '/' + fn, RS_DIR + '/' + fn, 4096);
			if (sr.staged)
				rs_staged++;
			else if (sr.warning)
				push(warnings, 'ruleset ' + fn + ': ' + sr.warning);
		}
	}

	// 3. Stage persistent subscription caches into RAM
	let persist_subs = resolve_persist_subs_dir(g);
	if (persist_subs && persist_subs != SUBS_DIR && fs.access(persist_subs, 'r')) {
		let entries = null;
		try { entries = fs.lsdir(persist_subs); } catch (e) { entries = null; }
		for (let i = 0; entries && i < length(entries); i++) {
			let fn = entries[i];
			if (!match(fn, /\.(nodes|meta)\.json$/))
				continue;
			let sr = stage_file_to_ram(persist_subs + '/' + fn, SUBS_DIR + '/' + fn, 2048);
			if (sr.staged)
				subs_staged++;
		}
	}

	// 4. Restore FakeIP cache.db snapshot into RAM on cold boot (if RAM cache.db is absent)
	let ram_cache_db = RUN_DIR + '/cache.db';
	let persist_cache_db = '/etc/truba_proxy/cache.db';
	if (!fs.access(ram_cache_db, 'r') && fs.access(persist_cache_db, 'r')) {
		stage_file_to_ram(persist_cache_db, ram_cache_db, 2048);
	}

	return { ok: true, geo_staged: geo_staged, geo_ram_freed: geo_ram_freed, rs_staged: rs_staged, subs_staged: subs_staged, warnings: warnings };
}

function resolve_geo_file_path(cfg, filename) {
	let g = (cfg && cfg.global) ? cfg.global : {};
	let merged = merge_geo_assets(g, (cfg && cfg.geo_assets) ? cfg.geo_assets : []);
	let lf = lc(filename || '');
	for (let i = 0; i < length(merged); i++) {
		let a = merged[i];
		if (lc(a.filename || '') == lf || lc(a.name || '') == lf || lc(a.id || '') == lf) {
			if (a.persist_path && a.persist_path != '' && fs.access(a.persist_path, 'r'))
				return a.persist_path;
			if (a.ram_path && fs.access(a.ram_path, 'r'))
				return a.ram_path;
			return a.persist_path || a.local_path || a.ram_path;
		}
	}
	let persist_geo = resolve_persist_geo_dir(g);
	let ram_cand = RAM_GEO_DIR + '/' + filename;
	if (persist_geo && fs.access(persist_geo + '/' + filename, 'r'))
		return persist_geo + '/' + filename;
	if (fs.access(ram_cand, 'r'))
		return ram_cand;
	return resolve_geo_dir(g) + '/' + filename;
}

function default_rs(tag) {
	return { path: RS_DIR + '/' + tag + '.srs', format: 'binary' };
}

function local_format(path, fmt) {
	if (fmt == 'binary' || fmt == 'source')
		return fmt;
	return match(path, /\.json$/) ? 'source' : 'binary';
}

function rs_info(ctx, tag) {
	return (ctx.rs && ctx.rs[tag]) ? ctx.rs[tag] : default_rs(tag);
}

function singbox_bin(ctx) {
	return (ctx.engine && ctx.engine.path) ? ctx.engine.path : find_bin(['/usr/bin/sing-box-extended', '/usr/bin/podkop-engine', '/usr/bin/sing-box', '/usr/sbin/sing-box']);
}

const KNOWN_IP_RS_TAGS = {
	rs_private: true,
	rs_antifilter_ip: true,
	rs_rf_geoip_ru_whitelist: true,
	rs_sagernet_geoip_ru: true,
	rs_tachyon_cloudflare: true,
	rs_tachyon_cloudfront: true,
	rs_tachyon_hetzner: true,
	rs_tachyon_ovh: true,
	rs_tachyon_digitalocean: true,
	rs_tachyon_vps_clouds: true,
	rs_tachyon_et_spamhaus_block: true,
	rs_tachyon_hagezi_tif_ip_block: true,
	rs_tachyon_botnet_attackers_ip_block: true,
	rs_tachyon_geoip_ru: true,
	rs_tachyon_geoip_us: true,
	rs_tachyon_geoip_cn: true
};

function ruleset_has_ip(tag, ctx) {
	if (!tag || KNOWN_IP_RS_TAGS[tag] || substr(tag, 0, 9) == 'gd_geoip_' || substr(tag, 0, 11) == 'gd_rugeoip_')
		return true;
	let info = rs_info(ctx, tag);
	if (!info || !info.path)
		return false;
	let st = null;
	try { st = fs.stat(info.path); } catch (e) { st = null; }
	if (!st || !st.size)
		return false;
	if (info.format == 'source' || match(info.path, /\.json$/)) {
		let raw = null;
		try { raw = fs.readfile(info.path); } catch (e) { raw = null; }
		if (!raw)
			return false;
		return (index(raw, '"ip_cidr"') >= 0 || index(raw, '"source_ip_cidr"') >= 0);
	}
	let meta_path = info.path + '.dnsmeta';
	let stamp = '' + (st.mtime || 0) + ':' + (st.size || 0);
	let cached = read_trimmed(meta_path);
	if (cached) {
		let parts = split(cached, '=');
		if (length(parts) == 2 && parts[0] == stamp)
			return parts[1] == '1';
	}
	let sb = singbox_bin(ctx);
	if (!sb)
		return false;
	let rc = run_cmd_status(sh_quote(sb) + ' rule-set decompile --output /dev/stdout ' + sh_quote(info.path) + ' 2>/dev/null | grep -E \'"(ip_cidr|source_ip_cidr)"\' >/dev/null 2>&1');
	let has_ip = (rc == 0);
	if (!ctx.core_profile)
		try { fs.writefile(meta_path, stamp + '=' + (has_ip ? '1' : '0') + '\n'); } catch (e) {}
	return has_ip;
}

function filter_dns_rulesets(tags, ctx) {
	let out = [];
	for (let i = 0; i < length(tags); i++) {
		if (!ruleset_has_ip(tags[i], ctx))
			push(out, tags[i]);
	}
	return out;
}

function clean_nftset_domain(raw) {
	if (type(raw) != 'string')
		return null;
	let d = lc(trim(raw));
	if (d == '')
		return null;
	if (substr(d, 0, 5) == 'full:')
		d = substr(d, 5);
	else if (substr(d, 0, 8) == 'keyword:')
		return null;
	while (length(d) > 0 && substr(d, 0, 1) == '.')
		d = substr(d, 1);
	while (length(d) > 0 && substr(d, length(d) - 1) == '.')
		d = substr(d, 0, length(d) - 1);
	if (d == '' || length(d) > 253 || !match(d, /^[a-z0-9_]([a-z0-9_.-]*[a-z0-9_])?$/))
		return null;
	return d;
}

function rs_extract_push(field, val, mode, cap, state) {
	if (state.stopped)
		return;
	if (mode == 'cidrs') {
		if (field != 'ip_cidr')
			return;
		let c = trim('' + (val == null ? '' : val));
		if (c == '' || !is_valid_cidr(c) || state.seen[c])
			return;
		if (state.total >= cap) {
			state.capped = true;
			state.stopped = true;
			return;
		}
		state.seen[c] = true;
		state.total++;
		if (index(c, ':') >= 0)
			push(state.v6, c);
		else
			push(state.v4, c);
		return;
	}
	if (field == 'domain_keyword' || field == 'domain_regex') {
		let s = trim('' + (val == null ? '' : val));
		if (s != '') {
			state.has_unsupported = true;
			if (!state.unsupported_field) {
				state.unsupported_field = field;
				state.unsupported_sample = length(s) > 80 ? substr(s, 0, 80) : s;
			}
			state.stopped = true;
		}
		return;
	}
	if (field != 'domain' && field != 'domain_suffix')
		return;
	let d = clean_nftset_domain('' + (val == null ? '' : val));
	if (!d || state.seen[d])
		return;
	if (state.total >= cap) {
		state.over_cap = true;
		state.stopped = true;
		return;
	}
	state.seen[d] = true;
	state.total++;
	push(state.domains, d);
}

function rs_extract_from_json_rules(rules, mode, cap, state) {
	if (type(rules) != 'array' || state.stopped)
		return;
	let fields = (mode == 'cidrs') ? ['ip_cidr'] : ['domain_keyword', 'domain_regex', 'domain', 'domain_suffix'];
	for (let i = 0; i < length(rules) && !state.stopped; i++) {
		let r = rules[i];
		if (type(r) != 'object')
			continue;
		for (let fi = 0; fi < length(fields) && !state.stopped; fi++) {
			let fk = fields[fi];
			let val = r[fk];
			if (val == null)
				continue;
			let arr = (type(val) == 'array') ? val : [val];
			for (let k = 0; k < length(arr) && !state.stopped; k++)
				rs_extract_push(fk, arr[k], mode, cap, state);
		}
		if (type(r.rules) == 'array' && !state.stopped)
			rs_extract_from_json_rules(r.rules, mode, cap, state);
	}
}

function rs_extract_inline_array(field, inner, mode, cap, state) {
	let parts = split(inner, ',');
	for (let i = 0; i < length(parts) && !state.stopped; i++) {
		let tok = trim(parts[i]);
		if (length(tok) >= 2 && substr(tok, 0, 1) == '"' && substr(tok, length(tok) - 1) == '"')
			rs_extract_push(field, substr(tok, 1, length(tok) - 2), mode, cap, state);
	}
}

function rs_extract_from_stream(fp, mode, cap, state, drain_on_stop) {
	if (!fp)
		return;
	let want = (mode == 'cidrs')
		? { ip_cidr: true }
		: { domain: true, domain_suffix: true, domain_keyword: true, domain_regex: true };
	let want_keys = keys(want);
	let cur_field = '';
	let buf = '';
	let process_line = function(line) {
		if (state.stopped)
			return;
		let t = trim(line);
		if (t == '')
			return;
		if (cur_field != '') {
			if (substr(t, 0, 1) == ']') {
				cur_field = '';
				return;
			}
			if (substr(t, 0, 1) == '"') {
				let endq = index(substr(t, 1), '"');
				if (endq >= 0) {
					rs_extract_push(cur_field, substr(t, 1, endq), mode, cap, state);
					return;
				}
			}
			cur_field = '';
		}
		// Fast path for pretty-printed lines: "key": ...
		let km = match(t, /^"([a-z_]+)"[ \t]*:[ \t]*(.*)$/);
		if (km && want[km[1]]) {
			let fk = km[1];
			let rest = trim(km[2]);
			if (mode == 'domains' && (fk == 'domain_keyword' || fk == 'domain_regex')) {
				if (rest != '[]' && rest != '[],' && rest != '""' && rest != '"",') {
					state.has_unsupported = true;
					if (!state.unsupported_field) {
						state.unsupported_field = fk;
						let sm = match(rest, /"([^"]{1,80})"/);
						state.unsupported_sample = sm ? sm[1] : '';
					}
					state.stopped = true;
				}
				return;
			}
			if (substr(rest, 0, 1) == '[') {
				let rb = index(rest, ']');
				if (rb >= 0)
					rs_extract_inline_array(fk, substr(rest, 1, rb - 1), mode, cap, state);
				else
					cur_field = fk;
				return;
			}
			if (substr(rest, 0, 1) == '"') {
				let endq = index(substr(rest, 1), '"');
				if (endq >= 0)
					rs_extract_push(fk, substr(rest, 1, endq), mode, cap, state);
				return;
			}
			return;
		}
		// Compact single-line JSON fallback: scan for each wanted key
		for (let ki = 0; ki < length(want_keys) && !state.stopped; ki++) {
			let fk = want_keys[ki];
			let needle = '"' + fk + '":';
			if (index(t, needle) < 0)
				continue;
			let segs = split(t, needle);
			for (let si = 1; si < length(segs) && !state.stopped; si++) {
				let tail = trim(segs[si]);
				if (mode == 'domains' && (fk == 'domain_keyword' || fk == 'domain_regex')) {
					if (substr(tail, 0, 2) != '[]' && substr(tail, 0, 2) != '""') {
						state.has_unsupported = true;
						if (!state.unsupported_field) {
							state.unsupported_field = fk;
							let sm = match(tail, /"([^"]{1,80})"/);
							state.unsupported_sample = sm ? sm[1] : '';
						}
						state.stopped = true;
						break;
					}
					continue;
				}
				if (substr(tail, 0, 1) == '[') {
					let rb = index(tail, ']');
					if (rb >= 0)
						rs_extract_inline_array(fk, substr(tail, 1, rb - 1), mode, cap, state);
				} else if (substr(tail, 0, 1) == '"') {
					let endq = index(substr(tail, 1), '"');
					if (endq >= 0)
						rs_extract_push(fk, substr(tail, 1, endq), mode, cap, state);
				}
			}
		}
	};
	while (!state.stopped) {
		let chunk = fp.read(65536);
		if (chunk == null || length(chunk) == 0)
			break;
		let lines = split(buf + chunk, '\n');
		let last = length(lines) - 1;
		for (let i = 0; i < last && !state.stopped; i++)
			process_line(lines[i]);
		buf = lines[last];
	}
	if (!state.stopped && buf != '')
		process_line(buf);
	// If reading from a pipe (e.g. Go sing-box --output /dev/stdout which opens fd with O_RDWR),
	// drain remaining bytes to EOF before pclose() so the child never deadlocks on a full pipe buffer.
	if (drain_on_stop && state.stopped) {
		while (true) {
			let tail_chunk = fp.read(65536);
			if (tail_chunk == null || length(tail_chunk) == 0)
				break;
		}
	}
	let close_rc = 0;
	try {
		let cr = fp.close();
		if (type(cr) == 'int')
			close_rc = cr;
		else if (cr === false)
			close_rc = 1;
	} catch (e) { close_rc = 1; }
	return close_rc;
}

function rs_extract_from_path(tag, path, fmt, ctx, mode, cap) {
	let empty = (mode == 'cidrs')
		? { v4: [], v6: [], capped: false, missing: true, failed: false }
		: { domains: [], count: 0, has_unsupported: false, unsupported_field: '', unsupported_sample: '', over_cap: false, missing: true, failed: false, error: '' };
	if (!path || path == '')
		return empty;
	let st = null;
	try { st = fs.stat(path); } catch (e) { st = null; }
	if (!st || !st.size || st.size <= 0)
		return empty;
	let cache_path = RS_DIR + '/' + tag + (mode == 'cidrs' ? '.cidrs.json' : '.domains.json');
	let stamp = path + ':' + int(st.mtime || 0) + ':' + int(st.size || 0) + ':' + cap + ':v2';
	let cached = read_json_file(cache_path);
	if (type(cached) == 'object' && cached.stamp == stamp) {
		if (mode == 'cidrs' && type(cached.v4) == 'array' && type(cached.v6) == 'array')
			return { v4: cached.v4, v6: cached.v6, capped: cached.capped == true, missing: false, failed: false };
		if (mode == 'domains' && type(cached.domains) == 'array')
			return {
				domains: cached.domains,
				count: int(cached.count != null ? cached.count : length(cached.domains)),
				has_unsupported: cached.has_unsupported == true,
				unsupported_field: cached.unsupported_field || '',
				unsupported_sample: cached.unsupported_sample || '',
				over_cap: cached.over_cap == true,
				missing: false,
				failed: false,
				error: ''
			};
	}
	let is_src = (fmt == 'source' || match(path, /\.json$/i) != null);
	if (!is_src && mode == 'cidrs' && !ruleset_has_ip(tag, ctx)) {
		if (!ctx.core_profile) {
			ensure_dir(RS_DIR);
			write_if_changed(cache_path, sprintf('%J\n', { stamp: stamp, v4: [], v6: [], capped: false }));
		}
		return { v4: [], v6: [], capped: false, missing: false, failed: false };
	}
	let make_state = function() {
		return { v4: [], v6: [], domains: [], seen: {}, total: 0, capped: false, over_cap: false, has_unsupported: false, unsupported_field: '', unsupported_sample: '', stopped: false };
	};
	let state = make_state();
	let extract_failed = false;
	let fail_detail = '';
	let src_json_path = is_src ? path : null;
	if (!src_json_path) {
		let sib = RS_DIR + '/' + tag + '.json';
		let sst = null;
		try { sst = fs.stat(sib); } catch (e) { sst = null; }
		if (sst && sst.size > 0) {
			let dt = int(st.mtime || 0) - int(sst.mtime || 0);
			if (dt >= -10 && dt <= 15)
				src_json_path = sib;
		}
	}
	let extract_file = function(json_path, st_obj) {
		let jst = null;
		try { jst = fs.stat(json_path); } catch (e) { jst = null; }
		if (jst && jst.size > 0 && jst.size <= 1048576) {
			let obj = read_json_file(json_path);
			if (type(obj) == 'object') {
				rs_extract_from_json_rules(obj.rules || [], mode, cap, st_obj);
				return true;
			}
			return false;
		}
		if (jst && jst.size > 0) {
			let fin = null;
			try { fin = fs.open(json_path, 'r'); } catch (e) { fin = null; }
			if (fin) {
				rs_extract_from_stream(fin, mode, cap, st_obj);
				return true;
			}
		}
		return false;
	};
	if (src_json_path) {
		if (!extract_file(src_json_path, state)) {
			extract_failed = true;
			fail_detail = 'не удалось прочитать JSON ' + src_json_path;
		}
	} else {
		let sb = singbox_bin(ctx);
		if (!sb) {
			extract_failed = true;
			fail_detail = 'бинарник sing-box не найден';
		} else {
			let free_kb = ctx.core_profile ? 0 : free_kb_for_dir(RS_DIR);
			if (!ctx.core_profile && (free_kb < 0 || free_kb >= 4096)) {
				ensure_dir(RS_DIR);
				let tmp_dec = RS_DIR + '/.dec_' + sanitize_tag_part(tag) + '_' + time() + '_' + djb2_hex('' + path) + '.json';
				let dr = run_cmd_capture(sh_quote(sb) + ' rule-set decompile --output ' + sh_quote(tmp_dec) + ' ' + sh_quote(path) + ' 2>&1');
				if (dr.rc == 0 && fs.access(tmp_dec, 'r')) {
					if (!extract_file(tmp_dec, state)) {
						extract_failed = true;
						fail_detail = 'ошибка чтения распакованного JSON';
					}
				} else {
					extract_failed = true;
					let raw_err = trim(dr.out || '');
					fail_detail = raw_err != '' ? substr(raw_err, 0, 180) : ('sing-box rule-set decompile exit=' + dr.rc);
				}
				try { fs.unlink(tmp_dec); } catch (e) {}
			} else {
				let pipe = null;
				try { pipe = fs.popen(sh_quote(sb) + ' rule-set decompile --output /dev/stdout ' + sh_quote(path) + ' 2>/dev/null', 'r'); } catch (e) { pipe = null; }
				let rc = 1;
				if (pipe) {
					rc = rs_extract_from_stream(pipe, mode, cap, state, true);
				}
				if (!pipe || (rc != 0 && !state.stopped)) {
					extract_failed = true;
					fail_detail = 'decompile через /dev/stdout завершился с кодом ' + rc;
					if (!ctx.core_profile)
						fail_detail += ' (в /tmp мало места: ' + free_kb + ' КБ)';
				}
			}
		}
	}
	if (extract_failed) {
		if (mode == 'cidrs')
			return { v4: [], v6: [], capped: false, missing: false, failed: true, error: fail_detail };
		return { domains: [], count: 0, has_unsupported: false, unsupported_field: '', unsupported_sample: '', over_cap: false, missing: false, failed: true, error: fail_detail };
	}
	if (!ctx.core_profile)
		ensure_dir(RS_DIR);
	if (mode == 'cidrs') {
		let res = { stamp: stamp, v4: state.v4, v6: state.v6, capped: state.capped };
		if (!ctx.core_profile)
			write_if_changed(cache_path, sprintf('%J\n', res));
		return { v4: state.v4, v6: state.v6, capped: state.capped, missing: false, failed: false };
	}
	let keep_doms = (state.over_cap || state.has_unsupported) ? [] : state.domains;
	let res = {
		stamp: stamp,
		domains: keep_doms,
		count: state.total,
		has_unsupported: state.has_unsupported,
		unsupported_field: state.unsupported_field,
		unsupported_sample: state.unsupported_sample,
		over_cap: state.over_cap
	};
	if (!ctx.core_profile)
		write_if_changed(cache_path, sprintf('%J\n', res));
	return {
		domains: keep_doms,
		count: state.total,
		has_unsupported: state.has_unsupported,
		unsupported_field: state.unsupported_field,
		unsupported_sample: state.unsupported_sample,
		over_cap: state.over_cap,
		missing: false,
		failed: false,
		error: ''
	};
}

function is_srs(path) {
	let h = null;
	try { h = fs.readfile(path, 3); } catch (e) { h = null; }
	return h == 'SRS';
}

function extract_ru_geoip_cidrs(cfg, ctx) {
	let g = (cfg && cfg.global) ? cfg.global : {};
	let persist_rs = resolve_persist_rs_dir(g);
	let candidates = ['rf_geoip_ru_whitelist', 'sagernet_geoip_ru', 'tachyon_geoip_ru'];
	for (let i = 0; i < length(candidates); i++) {
		let tag = 'rs_' + candidates[i];
		let paths = [RS_DIR + '/' + tag + '.srs'];
		if (persist_rs)
			push(paths, persist_rs + '/' + tag + '.srs');
		for (let k = 0; k < length(paths); k++) {
			let p = paths[k];
			if (fs.access(p, 'r') && is_srs(p)) {
				let ex = rs_extract_from_path(tag, p, 'binary', ctx, 'cidrs', 65536);
				if (length(ex.v4) > 0)
					return { v4: ex.v4, v6: ex.v6, source: tag + '.srs' };
			}
		}
	}
	if (fs.access(OBSERVATORY_D, 'x')) {
		let dat_names = ['geoip_RU.dat', 'geoip.dat', 'geoip_rf.dat', 'geoip_mcx.dat', 'geoip-lite.dat'];
		let merged_assets = merge_geo_assets(g, (cfg && cfg.geo_assets) ? cfg.geo_assets : []);
		for (let i = 0; i < length(merged_assets); i++) {
			let a = merged_assets[i];
			if (a && a.kind == 'geoip' && a.filename && match(a.filename, /\.dat$/i))
				push(dat_names, a.filename);
		}
		dat_names = uniq(dat_names);
		for (let i = 0; i < length(dat_names); i++) {
			let dat_p = resolve_geo_file_path(cfg, dat_names[i]);
			if (!dat_p || !fs.access(dat_p, 'r'))
				continue;
			let st = null;
			try { st = fs.stat(dat_p); } catch (e) { st = null; }
			if (!st || !st.size)
				continue;
			let cache_p = RS_DIR + '/_bypass_ru_dat.cidrs.json';
			let stamp = dat_p + ':' + int(st.mtime || 0) + ':' + int(st.size || 0);
			let cached = read_json_file(cache_p);
			if (type(cached) == 'object' && cached.stamp == stamp && type(cached.v4) == 'array' && length(cached.v4) > 0)
				return { v4: cached.v4, v6: cached.v6 || [], source: dat_names[i] };
			ensure_dir(RS_DIR);
			let exp_json = RS_DIR + '/_bypass_ru_geoip.json';
			let rc = run_cmd_status(sh_quote(OBSERVATORY_D) + ' --geo-kind geoip --geo-export ' + sh_quote(dat_p) + ' ru ' + sh_quote(exp_json) + ' >/dev/null 2>&1');
			if (rc == 0 && fs.access(exp_json, 'r')) {
				let ex = rs_extract_from_path('_bypass_ru_geoip', exp_json, 'source', ctx, 'cidrs', 65536);
				try { fs.unlink(exp_json); } catch (e) {}
				if (length(ex.v4) > 0) {
					write_if_changed(cache_p, sprintf('%J\n', { stamp: stamp, v4: ex.v4, v6: ex.v6 }));
					return { v4: ex.v4, v6: ex.v6, source: dat_names[i] };
				}
			}
		}
	}
	return null;
}

function http_get(url, dest, g, opts) {
	let o = (type(opts) == 'object') ? opts : {};
	o.update_proxy = (g && g.geo_update_outbound && g.geo_update_outbound != '' && g.geo_update_outbound != 'direct');
	let res = http_fetch_detailed(url, dest, o);
	return res.ok ? res.path : false;
}

function file_age(path) {
	let st = null;
	try { st = fs.stat(path); } catch (e) { st = null; }
	if (!st)
		return -1;
	return time() - int(st.mtime || 0);
}

function is_real_srs(path, tag) {
	let st = null;
	try { st = fs.stat(path); } catch (e) { st = null; }
	if (!st || st.size <= 32 || !is_srs(path))
		return false;
	return !tag || !fs.access(RS_DIR + '/' + tag + '.stub', 'r');
}

function write_ruleset_meta(tag, meta) {
	if (!tag)
		return;
	write_if_changed(RS_DIR + '/' + tag + '.meta.json', sprintf('%J\n', meta));
}

function mark_real_ruleset(tag, path, used_url) {
	let st = null;
	try { st = fs.stat(path); } catch (e) { st = null; }
	try { fs.unlink(RS_DIR + '/' + tag + '.stub'); } catch (e) {}
	write_ruleset_meta(tag, { ok: true, stub: false, url: used_url || '', size: st ? st.size : 0, mtime: time() });
}

function compile_source_json(ctx, src_json, dest) {
	let bin = singbox_bin(ctx);
	if (!bin)
		return false;
	let tmp = dest + '.tmp';
	let rc = run_cmd_status(sh_quote(bin) + ' rule-set compile --output ' + sh_quote(tmp) + ' ' + sh_quote(src_json) + ' >/dev/null 2>&1');
	if (rc != 0) {
		try { fs.unlink(tmp); } catch (e) {}
		return false;
	}
	try { return fs.rename(tmp, dest) == true; } catch (e) { return false; }
}

// Resilient boot: always leave a loadable (possibly empty) rule-set at dest.
function ensure_empty_ruleset(ctx, tag, reason) {
	let dest = RS_DIR + '/' + tag + '.srs';
	let src = RS_DIR + '/' + tag + '.json';
	let stub = RS_DIR + '/' + tag + '.stub';
	write_if_changed(stub, (reason || 'download_failed') + '\n');
	write_ruleset_meta(tag, { ok: false, stub: true, error: reason || 'download_failed', mtime: time() });
	write_if_changed(src, '{"version":3,"rules":[]}\n');
	if (compile_source_json(ctx, src, dest))
		return { path: dest, format: 'binary', stub: true };
	return { path: src, format: 'source', stub: true };
}

function list_to_ruleset(text) {
	let dom = [], suf = [], kw = [], rx = [], cidr = [];
	let lines = split(replace(text || '', '\r', ''), '\n');
	for (let i = 0; i < length(lines); i++) {
		let l = trim(lines[i]);
		if (l == '' || substr(l, 0, 1) == '#' || substr(l, 0, 2) == '//')
			continue;
		let h = index(l, ' #');
		if (h > 0)
			l = trim(substr(l, 0, h));
		if (l == '')
			continue;
		let c0 = substr(l, 0, 1);
		if (((c0 >= '0' && c0 <= '9') || index(l, ':') >= 0) && substr(l, 0, 5) != 'full:' &&
			substr(l, 0, 7) != 'domain:' && substr(l, 0, 8) != 'keyword:' && substr(l, 0, 7) != 'regexp:' &&
			substr(l, 0, 4) != 'tld:' && substr(l, 0, 5) != 'zone:' && is_valid_cidr(l)) {
			push(cidr, l);
		} else if (substr(l, 0, 7) == 'regexp:') {
			push(rx, substr(l, 7));
		} else {
			let norm = normalize_domain_token(l);
			if (!norm)
				continue;
			if (substr(norm, 0, 5) == 'full:')
				push(dom, substr(norm, 5));
			else if (substr(norm, 0, 8) == 'keyword:')
				push(kw, substr(norm, 8));
			else
				push(suf, norm);
		}
	}
	let r = {};
	if (length(dom)) r.domain = uniq(dom);
	if (length(suf)) r.domain_suffix = uniq(suf);
	if (length(kw)) r.domain_keyword = uniq(kw);
	if (length(rx)) r.domain_regex = uniq(rx);
	if (length(cidr)) r.ip_cidr = uniq(cidr);
	return { version: 3, rules: length(keys(r)) ? [r] : [] };
}

function resolve_ru_direct_ruleset(g, catalog) {
	let source = (g && g.ru_direct_source) ? g.ru_direct_source : 'auto';
	let wanted = 'ru_direct';
	if (source == 'tachyon')
		wanted = 'tachyon_geosite_ru';
	else if (source == 'itdoginfo')
		wanted = 'itdog_russia_outside';
	else if (source == 'sagernet')
		wanted = 'sagernet_geosite_ru';
	if (wanted != 'ru_direct' && catalog && catalog[wanted])
		return wanted;
	return 'ru_direct';
}

function used_ruleset_tags(cfg, ctx) {
	let tags = {};
	let g = cfg.global;
	let sched_secs = {};
	for (let i = 0; i < length(cfg.schedule_rules || []); i++) {
		let sr = cfg.schedule_rules[i];
		if (!sr || !is_on(sr.enabled, true) || sr.scope != 'sections')
			continue;
		let sids = as_list(sr.sections);
		for (let k = 0; k < length(sids); k++)
			sched_secs[sids[k]] = true;
	}
	for (let i = 0; i < length(cfg.sections); i++) {
		let s = cfg.sections[i];
		if (!is_on(s.enabled, true) && !sched_secs[s.id])
			continue;
		for (let k = 0; k < length(s.rulesets || []); k++) {
			if (ctx.catalog[s.rulesets[k]])
				tags[rs_tag_catalog(s.rulesets[k])] = { kind: 'catalog', id: s.rulesets[k] };
		}
		for (let k = 0; k < length(s.custom_rulesets || []); k++)
			tags[rs_tag_custom(s.custom_rulesets[k])] = { kind: 'custom', id: s.custom_rulesets[k] };
		for (let k = 0; k < length(s.geo_domains || []); k++) {
			let gt = parse_geo_token(s.geo_domains[k], 'geosite');
			if (gt)
				tags[gt.rs_tag] = { kind: 'geo_token', file: gt.file, geo_kind: gt.kind, geo_tag: gt.tag, raw: gt.raw };
		}
		for (let k = 0; k < length(s.geo_ips || []); k++) {
			let gt = parse_geo_token(s.geo_ips[k], 'geoip');
			if (gt)
				tags[gt.rs_tag] = { kind: 'geo_token', file: gt.file, geo_kind: gt.kind, geo_tag: gt.tag, raw: gt.raw };
		}
	}
	let dns_block_rs = as_list(g.dns_block_rulesets);
	for (let k = 0; k < length(dns_block_rs); k++) {
		if (ctx.catalog[dns_block_rs[k]])
			tags[rs_tag_catalog(dns_block_rs[k])] = { kind: 'catalog', id: dns_block_rs[k] };
	}
	let ru_id = resolve_ru_direct_ruleset(g, ctx.catalog);
	if (is_on(g.exclude_ru_default, true) && ctx.catalog[ru_id])
		tags[rs_tag_catalog(ru_id)] = { kind: 'catalog', id: ru_id };
	return tags;
}

// Downloads / compiles every rule-set referenced by the config (or one specific custom_ruleset target_id). Never throws; always returns a usable map.
function prepare_rulesets(cfg, ctx, force, target_id, on_progress, offline_boot) {
	ensure_dir(RS_DIR);
	let stage_res = stage_persistent_assets(cfg);
	let warnings = stage_res.warnings || [];
	let map = {};
	let used = {};
	if (target_id && target_id != '') {
		used[rs_tag_custom(target_id)] = { kind: 'custom', id: target_id };
	} else {
		used = used_ruleset_tags(cfg, ctx);
		// Also refresh all enabled custom rulesets on explicit update-rulesets (force == true)
		if (force == true) {
			for (let i = 0; i < length(cfg.custom_rulesets || []); i++) {
				let cr0 = cfg.custom_rulesets[i];
				if (cr0 && is_on(cr0.enabled, true))
					used[rs_tag_custom(cr0.id)] = { kind: 'custom', id: cr0.id };
			}
		}
	}
	let tags = keys(used);
	let total_tags = length(tags);
	let customs = {};
	for (let i = 0; i < length(cfg.custom_rulesets); i++)
		customs[cfg.custom_rulesets[i].id] = cfg.custom_rulesets[i];
	let g = cfg.global || {};
	let persist_rs = resolve_persist_rs_dir(g);
	let merged_assets = merge_geo_assets(g, cfg.geo_assets || []);
	let assets = {};
	for (let i = 0; i < length(merged_assets); i++)
		assets[merged_assets[i].id] = merged_assets[i];
	let persist_rs_file = function(ram_file, fn) {
		if (!persist_rs || !ram_file || !fn)
			return;
		persist_file_from_ram(ram_file, persist_rs + '/' + fn, 4096);
	};
	for (let i = 0; i < total_tags; i++) {
		let tag = tags[i];
		let u = used[tag];
		if (type(on_progress) == 'function') {
			let lbl = (u.kind == 'geo_token') ? (u.raw || tag) : (u.id || tag);
			on_progress('Подготовка списков (' + (i + 1) + '/' + total_tags + '): ' + lbl, i, total_tags);
		}
		let skip_remote = (offline_boot == 'skip_remote');
		let is_offline = (offline_boot == true || skip_remote);
		let dest = RS_DIR + '/' + tag + '.srs';
		let have_srs = (file_age(dest) >= 0 && is_real_srs(dest, tag));
		let fresh = (have_srs && file_age(dest) < RS_CACHE_TTL);
		if (u.kind == 'catalog') {
			let item = ctx.catalog[u.id];
			if (have_srs && !force && (fresh || is_offline)) {
				map[tag] = { path: dest, format: 'binary' };
				continue;
			}
			if (skip_remote && !force) {
				if (file_age(dest) >= 0 && is_srs(dest))
					map[tag] = { path: dest, format: 'binary' };
				else
					map[tag] = ensure_empty_ruleset(ctx, tag, 'skip_remote');
				continue;
			}
			let urls = expand_mirror_urls(item.url, item.mirror_url, g, item.alt_urls);
			let got = false;
			let used_url = item.url || '';
			for (let k = 0; k < length(urls) && !got; k++) {
				used_url = urls[k];
				let tmp = http_get(urls[k], dest, g);
				if (tmp && is_srs(tmp)) {
					try { got = fs.rename(tmp, dest) == true; } catch (e) { got = false; }
				} else if (tmp) {
					try { fs.unlink(tmp); } catch (e) {}
				}
			}
			if (got) {
				mark_real_ruleset(tag, dest, used_url);
				persist_rs_file(dest, tag + '.srs');
				persist_rs_file(RS_DIR + '/' + tag + '.meta.json', tag + '.meta.json');
			}
			if (got || (file_age(dest) >= 0 && is_real_srs(dest, tag))) {
				map[tag] = { path: dest, format: 'binary' };
				if (!got)
					push(warnings, 'rule-set ' + u.id + ': download failed, using cached copy');
			} else {
				push(warnings, 'rule-set ' + u.id + ': download failed, using empty rule-set');
				map[tag] = ensure_empty_ruleset(ctx, tag);
			}
			continue;
		}
		if (u.kind == 'geo_token') {
			let geo_path = resolve_geo_file_path(cfg, u.file);
			let src = RS_DIR + '/' + tag + '.json';
			let done = false;
			if (!force && is_offline && have_srs) {
				map[tag] = { path: dest, format: 'binary' };
				continue;
			}
			if (geo_path && fs.access(geo_path, 'r')) {
				let dat_age = file_age(geo_path);
				let srs_age = file_age(dest);
				if (!force && srs_age >= 0 && srs_age <= dat_age && is_real_srs(dest, tag)) {
					map[tag] = { path: dest, format: 'binary' };
					continue;
				}
				let rc = -1;
				if (fs.access(OBSERVATORY_D, 'x')) {
					rc = run_cmd_status(sh_quote(OBSERVATORY_D) + ' --geo-kind ' + sh_quote(u.geo_kind || 'auto') + ' --geo-export ' + sh_quote(geo_path) + ' ' + sh_quote(u.geo_tag) + ' ' + sh_quote(src) + ' >/dev/null 2>&1');
				}
				if (rc == 0) {
					if (compile_source_json(ctx, src, dest)) {
						mark_real_ruleset(tag, dest, '');
						persist_rs_file(dest, tag + '.srs');
						persist_rs_file(RS_DIR + '/' + tag + '.meta.json', tag + '.meta.json');
						map[tag] = { path: dest, format: 'binary' };
					} else {
						map[tag] = { path: src, format: 'source' };
					}
					done = true;
				}
			}
			if (!done) {
				push(warnings, 'geo rule ' + (u.raw || tag) + ': file "' + u.file + '" missing or tag export failed, using ' + ((file_age(dest) >= 0 && is_real_srs(dest, tag)) ? 'cached copy' : 'empty rule-set'));
				if (file_age(dest) >= 0 && is_real_srs(dest, tag))
					map[tag] = { path: dest, format: 'binary' };
				else
					map[tag] = ensure_empty_ruleset(ctx, tag);
			}
			continue;
		}
		let cr = customs[u.id];
		if (!cr || !is_on(cr.enabled, true)) {
			push(warnings, 'custom rule-set ' + u.id + ' missing or disabled');
			map[tag] = ensure_empty_ruleset(ctx, tag);
			continue;
		}
		if (cr.type == 'local_srs') {
			let lpath = cr.local_path || '';
			// Fallback to persistent dir if UCI pointed to /tmp/truba_proxy/geo/... and reboot wiped it
			if (lpath != '' && !fs.access(lpath, 'r') && substr(lpath, 0, length(RAM_GEO_DIR) + 1) == (RAM_GEO_DIR + '/')) {
				let pgeo = resolve_persist_geo_dir(g);
				let alt = pgeo ? (pgeo + '/' + substr(lpath, length(RAM_GEO_DIR) + 1)) : '';
				if (alt != '' && fs.access(alt, 'r'))
					lpath = alt;
			}
			if (lpath != '' && fs.access(lpath, 'r')) {
				let fmt = local_format(lpath, cr.format);
				let ram_dest = RS_DIR + '/' + tag + (fmt == 'source' ? '.json' : '.srs');
				let sr = stage_file_to_ram(lpath, ram_dest, 4096);
				map[tag] = { path: sr.path, format: fmt };
			} else {
				push(warnings, 'custom rule-set ' + u.id + ': local file missing');
				map[tag] = ensure_empty_ruleset(ctx, tag);
			}
		} else if (cr.type == 'remote_srs') {
			let cr_ttl = (cr.update_interval_h && int(cr.update_interval_h) > 0) ? (int(cr.update_interval_h) * 3600) : RS_CACHE_TTL;
			let cr_fresh = (have_srs && file_age(dest) < cr_ttl);
			if (have_srs && !force && (cr_fresh || is_offline)) {
				map[tag] = { path: dest, format: 'binary' };
				continue;
			}
			if (skip_remote && !force) {
				if (file_age(dest) >= 0 && is_srs(dest))
					map[tag] = { path: dest, format: 'binary' };
				else
					map[tag] = ensure_empty_ruleset(ctx, tag, 'skip_remote');
				continue;
			}
			let urls = expand_mirror_urls(cr.url, cr.mirror_url, g, cr.alt_urls);
			let ok = false;
			let used_url = cr.url || '';
			for (let k = 0; k < length(urls) && !ok; k++) {
				used_url = urls[k];
				let tmp = http_get(urls[k], dest, g);
				if (tmp && is_srs(tmp)) {
					try { ok = fs.rename(tmp, dest) == true; } catch (e) { ok = false; }
				} else if (tmp) {
					try { fs.unlink(tmp); } catch (e) {}
				}
			}
			if (ok) {
				mark_real_ruleset(tag, dest, used_url);
				persist_rs_file(dest, tag + '.srs');
				persist_rs_file(RS_DIR + '/' + tag + '.meta.json', tag + '.meta.json');
			}
			if (ok || (file_age(dest) >= 0 && is_real_srs(dest, tag)))
				map[tag] = { path: dest, format: 'binary' };
			else {
				push(warnings, 'custom rule-set ' + u.id + ': download failed');
				map[tag] = ensure_empty_ruleset(ctx, tag);
			}
		} else if (cr.type == 'remote_list' || cr.type == 'local_list') {
			let list_path = null;
			let list_updated = false;
			if (cr.type == 'local_list') {
				list_path = cr.local_path || '';
				if (list_path != '' && !fs.access(list_path, 'r') && substr(list_path, 0, length(RAM_GEO_DIR) + 1) == (RAM_GEO_DIR + '/')) {
					let pgeo = resolve_persist_geo_dir(g);
					let alt = pgeo ? (pgeo + '/' + substr(list_path, length(RAM_GEO_DIR) + 1)) : '';
					if (alt != '' && fs.access(alt, 'r'))
						list_path = alt;
				}
			} else {
				let lp = RS_DIR + '/' + tag + '.list';
				let cr_ttl = (cr.update_interval_h && int(cr.update_interval_h) > 0) ? (int(cr.update_interval_h) * 3600) : RS_CACHE_TTL;
				let have_lp = (file_age(lp) >= 0);
				let stale = !(have_lp && file_age(lp) < cr_ttl);
				if (!skip_remote && ((stale && !(is_offline && (have_lp || have_srs))) || force)) {
					let urls = expand_mirror_urls(cr.url, cr.mirror_url, g, cr.alt_urls);
					let dl_ok = false;
					for (let k = 0; k < length(urls) && !dl_ok; k++) {
						let tmp = http_get(urls[k], lp, g);
						if (tmp) {
							try { dl_ok = (fs.rename(tmp, lp) == true); } catch (e) { dl_ok = false; }
						}
					}
					if (dl_ok) {
						list_updated = true;
						persist_rs_file(lp, tag + '.list');
					}
				}
				list_path = lp;
			}
			if (!force && !list_updated && is_offline && have_srs) {
				map[tag] = { path: dest, format: 'binary' };
				continue;
			}
			// Fast path: reuse compiled .srs when source list is unchanged and .srs is newer
			if (!force && !list_updated && list_path && fs.access(list_path, 'r')) {
				let src_age = file_age(list_path);
				let srs_age = file_age(dest);
				if (src_age >= 0 && srs_age >= 0 && srs_age <= src_age && is_real_srs(dest, tag)) {
					map[tag] = { path: dest, format: 'binary' };
					continue;
				}
			}
			let text = null;
			if (list_path) {
				try { text = fs.readfile(list_path); } catch (e) { text = null; }
			}
			if (text == null) {
				if (have_srs) {
					push(warnings, 'custom rule-set ' + u.id + ': list unavailable, using cached .srs');
					map[tag] = { path: dest, format: 'binary' };
				} else {
					push(warnings, 'custom rule-set ' + u.id + ': list unavailable');
					map[tag] = ensure_empty_ruleset(ctx, tag);
				}
			} else {
				let src = RS_DIR + '/' + tag + '.json';
				write_if_changed(src, sprintf('%J\n', list_to_ruleset(text)));
				if (compile_source_json(ctx, src, dest)) {
					mark_real_ruleset(tag, dest, cr.url || '');
					persist_rs_file(dest, tag + '.srs');
					persist_rs_file(RS_DIR + '/' + tag + '.meta.json', tag + '.meta.json');
					map[tag] = { path: dest, format: 'binary' };
				} else {
					map[tag] = { path: src, format: 'source' };
				}
			}
		} else if (cr.type == 'geo_dat') {
			let asset = assets[cr.geo_asset_ref];
			let geo_path = null;
			if (asset) {
				if (asset.persist_path && asset.persist_path != '' && fs.access(asset.persist_path, 'r')) {
					geo_path = asset.persist_path;
				} else if (asset.ram_path && fs.access(asset.ram_path, 'r')) {
					geo_path = asset.ram_path;
				} else {
					geo_path = asset.local_path;
				}
			}
			let tags_csv = join(',', as_list(cr.geo_tags));
			let src = RS_DIR + '/' + tag + '.json';
			let done = false;
			if (!force && is_offline && have_srs) {
				map[tag] = { path: dest, format: 'binary' };
				continue;
			}
			if (geo_path && fs.access(geo_path, 'r')) {
				let dat_age = file_age(geo_path);
				let srs_age = file_age(dest);
				if (!force && srs_age >= 0 && srs_age <= dat_age && is_real_srs(dest, tag)) {
					map[tag] = { path: dest, format: 'binary' };
					continue;
				}
				let rc = -1;
				if (fs.access(OBSERVATORY_D, 'x')) {
					rc = run_cmd_status(sh_quote(OBSERVATORY_D) + ' --geo-kind ' + sh_quote(asset.kind || 'auto') + ' --geo-export ' + sh_quote(geo_path) + ' ' + sh_quote(tags_csv) + ' ' + sh_quote(src) + ' >/dev/null 2>&1');
				} else if (find_bin(['/usr/bin/v2dat'])) {
					rc = run_cmd_status('/usr/bin/v2dat unpack ' + sh_quote(asset.kind || 'geosite') + ' -o ' + sh_quote(RS_DIR) + ' ' + sh_quote(geo_path) + ' >/dev/null 2>&1');
					push(warnings, 'custom rule-set ' + u.id + ': v2dat fallback is unsupported for tag export');
					rc = 1;
				}
				if (rc == 0) {
					if (compile_source_json(ctx, src, dest)) {
						mark_real_ruleset(tag, dest, '');
						persist_rs_file(dest, tag + '.srs');
						persist_rs_file(RS_DIR + '/' + tag + '.meta.json', tag + '.meta.json');
						map[tag] = { path: dest, format: 'binary' };
					} else {
						map[tag] = { path: src, format: 'source' };
					}
					done = true;
				}
			}
			if (!done) {
				push(warnings, 'custom rule-set ' + u.id + ': geo export failed, using ' + ((file_age(dest) >= 0) ? 'cached copy' : 'empty rule-set'));
				if (file_age(dest) >= 0 && is_real_srs(dest, tag))
					map[tag] = { path: dest, format: 'binary' };
				else
					map[tag] = ensure_empty_ruleset(ctx, tag);
			}
		}
	}
	ctx.rs = map;
	return { ok: true, rs: map, warnings: warnings };
}

// ---------- engine adapter ----------

function is_v12(ctx) {
	return ctx.engine && ctx.engine.version_family != '1.11';
}

function parse_semver(ver) {
	if (!ver || type(ver) != 'string')
		return null;
	let m = match(trim(ver), /^v?([0-9]+)\.([0-9]+)(\.([0-9]+))?/);
	if (!m)
		return null;
	return { major: int(m[1]), minor: int(m[2]), patch: (m[4] != null ? int(m[4]) : 0) };
}

function semver_at_least(ver, req_maj, req_min) {
	let sv = parse_semver(ver);
	if (!sv)
		return false;
	return (sv.major > req_maj || (sv.major == req_maj && sv.minor >= req_min));
}

function is_v13(ctx) {
	return !!(ctx && ctx.engine && semver_at_least(ctx.engine.version, 1, 13));
}

function is_v14(ctx) {
	return !!(ctx && ctx.engine && semver_at_least(ctx.engine.version, 1, 14));
}

function supports_native_tun(ver) {
	if (!semver_at_least(ver, 1, 15))
		return false;
	let alpha = match(ver, /^v?1\.15\.0-alpha\.([0-9]+)/);
	return !alpha || int(alpha[1]) >= 3;
}

function parse_fwmark_val(raw, def_val) {
	if (raw == null || trim('' + raw) == '')
		return def_val;
	let s = trim('' + raw);
	if (match(s, /^0[xX][0-9a-fA-F]{1,8}$/))
	if (match(s, /^0[xX][0-9a-fA-F]{1,8}$/)) {
		let digits = '0123456789abcdef';
		let hx = lc(substr(s, 2));
		let acc = 0;
		for (let i = 0; i < length(hx); i++) {
			let d = index(digits, substr(hx, i, 1));
			if (d < 0) return def_val;
			acc = acc * 16 + d;
		}
		return acc;
	}
	if (match(s, /^[0-9]{1,10}$/))
		return int(s, 10);
	return def_val;
}

function fmt_fwmark_hex(val) {
	return sprintf('0x%x', int(val));
}

function kernel_module_loaded(name) {
	if (fs.access('/sys/module/' + name, 'r'))
		return true;
	let mods = null;
	try { mods = fs.readfile('/proc/modules'); } catch (e) { mods = null; }
	if (!mods)
		return false;
	return match(mods, regexp('(^|\\n)' + name + '[ \\t]')) != null;
}

function parse_kernel_version() {
	let raw = read_trimmed('/proc/sys/kernel/osrelease') || '';
	let m = match(raw, /^([0-9]+)\.([0-9]+)(\.([0-9]+))?/);
	if (!m)
		return { raw: raw, major: 0, minor: 0, patch: 0, parsed: false };
	return { raw: raw, major: int(m[1]), minor: int(m[2]), patch: (m[4] != null ? int(m[4]) : 0), parsed: true };
}

function kver_at_least(kv, req_maj, req_min) {
	if (!kv || !kv.parsed)
		return false;
	return (kv.major > req_maj || (kv.major == req_maj && kv.minor >= req_min));
}

function detect_tun_auto_capabilities(eng, cfg, net) {
	let g = (cfg && cfg.global) ? cfg.global : {};
	let e = (type(eng) == 'object') ? eng : {};
	let cur_net = (type(net) == 'object') ? net : null;
	let cur_auto = (cur_net && cur_net.mode == 'tun_auto');
	let kv = parse_kernel_version();
	let has_tun_dev = fs.access('/dev/net/tun', 'r') == true;
	let nft_bin = find_bin(['/usr/sbin/nft', '/sbin/nft', '/usr/bin/nft']);
	let has_nft = nft_bin != null;
	let fw4_bin = find_bin(['/sbin/fw4', '/usr/sbin/fw4']);
	let has_fw4 = fw4_bin != null && has_nft && (run_cmd_status(sh_quote(nft_bin) + ' -t list table inet fw4 >/dev/null 2>&1') == 0);
	let has_nf_tables = has_nft && (kernel_module_loaded('nf_tables') || has_fw4);
	let has_nft_nat = has_nft && (
		kernel_module_loaded('nft_nat') ||
		kernel_module_loaded('nft_chain_nat') ||
		kernel_module_loaded('nf_nat') ||
		(has_fw4 && index(run_cmd(sh_quote(nft_bin) + ' -t list table inet fw4 2>/dev/null') || '', 'type nat ') >= 0) ||
		!fs.access('/proc/modules', 'r')
	);
	let has_nft_redir = has_nft && (
		kernel_module_loaded('nft_redir') ||
		(has_fw4 && index(run_cmd(sh_quote(nft_bin) + ' -t list table inet fw4 2>/dev/null') || '', 'redirect') >= 0) ||
		has_nft_nat
	);
	let has_nfqueue = kernel_module_loaded('nft_queue') && kernel_module_loaded('nfnetlink_queue');
	let has_fib_inet = kernel_module_loaded('nft_fib_inet');
	let has_nft_tproxy = kernel_module_loaded('nft_tproxy') || !fs.access('/proc/modules', 'r');
	let has_nft_socket = kernel_module_loaded('nft_socket') || !fs.access('/proc/modules', 'r');

	let sb_found = e.found == true;
	let sb_ver = e.version || '';
	let sb_110 = sb_found && semver_at_least(sb_ver, 1, 10);
	let sb_112 = sb_found && semver_at_least(sb_ver, 1, 12);
	let sb_113 = sb_found && semver_at_least(sb_ver, 1, 13);
	let sb_114 = sb_found && semver_at_least(sb_ver, 1, 14);
	let sb_gvisor = sb_found && !(e.features && e.features.with_gvisor == false);

	let low_eff = is_low_ram_effective(g);

	let in_mark = parse_fwmark_val(g.tun_auto_input_mark, AUTO_REDIRECT_INPUT_MARK);
	let out_mark = parse_fwmark_val(g.tun_auto_output_mark, AUTO_REDIRECT_OUTPUT_MARK);
	let rst_mark = parse_fwmark_val(g.tun_auto_reset_mark, AUTO_REDIRECT_RESET_MARK);
	let tbl_idx = (g.tun_auto_table_index != null && trim('' + g.tun_auto_table_index) != '') ? int(g.tun_auto_table_index) : AUTO_REDIRECT_TABLE;
	let rule_idx = (g.tun_auto_rule_index != null && trim('' + g.tun_auto_rule_index) != '') ? int(g.tun_auto_rule_index) : AUTO_REDIRECT_RULE_INDEX;
	let fb_rule_idx = (g.tun_auto_fallback_rule_index != null && trim('' + g.tun_auto_fallback_rule_index) != '') ? int(g.tun_auto_fallback_rule_index) : AUTO_REDIRECT_FALLBACK_RULE_INDEX;
	if (tbl_idx < 100 || tbl_idx > 65000) tbl_idx = AUTO_REDIRECT_TABLE;
	if (rule_idx < 100 || rule_idx > 32000) rule_idx = AUTO_REDIRECT_RULE_INDEX;
	if (fb_rule_idx < 32768 || fb_rule_idx > 65000) fb_rule_idx = AUTO_REDIRECT_FALLBACK_RULE_INDEX;

	let marks_distinct = (in_mark > 0 && out_mark > 0 && in_mark != out_mark && (!sb_113 || (rst_mark > 0 && rst_mark != in_mark && rst_mark != out_mark)));
	let qos_conflict = ((in_mark | out_mark | (sb_113 ? rst_mark : 0)) & QOS_MARK_MASK) != 0;
	let tproxy_conflict = (tbl_idx == TPROXY_TABLE || tbl_idx == TUN_TABLE);

	// Check for foreign ip rules / routing table collisions (ignoring our own running tun_auto state).
	let rule_collisions = [];
	let own_rstart = cur_auto ? int(cur_net.tun_auto_rule_index || rule_idx) : -1;
	let own_fb = cur_auto ? int(cur_net.tun_auto_fallback_rule_index || fb_rule_idx) : -1;
	let tbl_collision = false;
	let own_tbl = cur_auto ? int(cur_net.tun_auto_table_index || tbl_idx) : -1;
	let own_if = cur_auto ? (cur_net.tun_iface || 'singtun0') : '';
	for (let family in ['4', '6']) {
		let ip = 'ip -' + family;
		let rules = split(run_cmd(ip + ' rule show 2>/dev/null') || '', '\n');
		for (let line in rules) {
			let m = match(line, /^([0-9]+):[ \t]+(.*)$/);
			if (!m) continue;
			let pref = int(m[1]);
			if (cur_auto && ((pref >= own_rstart && pref <= own_rstart + 2) || pref == own_fb))
				continue;
			if ((pref >= rule_idx && pref <= rule_idx + 2) || (sb_113 && pref == fb_rule_idx))
				push(rule_collisions, 'IPv' + family + ' ' + pref + ': ' + trim(m[2]));
		}
		let routes = trim(run_cmd(ip + ' route show table ' + tbl_idx + ' 2>/dev/null') || '');
		if (routes == '') continue;
		for (let line in split(routes, '\n')) {
			let dev = match(line, /[ \t]dev[ \t]+([^ \t]+)/);
			if (tbl_idx != own_tbl || !dev || dev[1] != own_if)
				tbl_collision = true;
		}
	}

	let reasons = [];
	let warnings = [];
	if (low_eff)
		push(reasons, { code: 'low_ram_forced_tproxy', title: 'Активен профиль Low-RAM (≤128 МБ)', detail: 'В режиме Low-RAM принудительно используется TPROXY для экономии ОЗУ.' });
	if (!sb_found)
		push(reasons, { code: 'singbox_missing', title: 'Не найден бинарник sing-box', detail: 'Установите sing-box 1.10+ (рекомендуется 1.14+ для dns_mode и exclude_mac_address).' });
	else if (!sb_110)
		push(reasons, { code: 'singbox_too_old', title: 'Требуется sing-box 1.10+', detail: 'Установлена версия ' + (sb_ver || '?') + '; auto_redirect поддерживается начиная с sing-box 1.10.0.' });
	if (!has_tun_dev)
		push(reasons, { code: 'tun_device_missing', title: 'Отсутствует /dev/net/tun', detail: 'Установите пакет kmod-tun для создания TUN-интерфейса.' });
	if (!has_nft)
		push(reasons, { code: 'nft_missing', title: 'Не найдена утилита nft (nftables)', detail: 'auto_redirect на роутерах OpenWrt требует nftables (firewall4).' });
	else if (!has_nft_nat)
		push(reasons, { code: 'nft_nat_missing', title: 'Нет поддержки inet nat в nftables', detail: 'Установите kmod-nft-nat и убедитесь, что ядро поддерживает inet nat chains (Linux 5.2+).' });
	if (kv.parsed && !kver_at_least(kv, 5, 2))
		push(reasons, { code: 'kernel_too_old', title: 'Требуется ядро Linux 5.2+', detail: 'Текущее ядро ' + kv.raw + ' не поддерживает inet nat chains в nftables.' });
	if (!marks_distinct)
		push(reasons, { code: 'auto_redirect_marks_invalid', title: 'Некорректные fwmark для Auto Redirect', detail: 'auto_redirect_input_mark, output_mark и reset_mark должны быть ненулевыми и попарно различными.' });
	if (qos_conflict)
		push(reasons, { code: 'auto_redirect_marks_qos_conflict', title: 'Конфликт fwmark с Observatory QoS', detail: 'Метки пересекаются с диапазоном 0x0fff0000 (биты 16..27), занятым observatory_qos.' });
	if (tproxy_conflict)
		push(reasons, { code: 'iproute2_table_reserved', title: 'Таблица занята TPROXY/TUN Manual', detail: 'Таблицы 105 и 106 зарезервированы за TPROXY и TUN Manual. Выберите другую (например 107).' });
	if (tbl_collision)
		push(reasons, { code: 'iproute2_table_collision', title: 'Конфликт таблицы маршрутизации ' + tbl_idx, detail: 'В таблице iproute2 #' + tbl_idx + ' уже есть сторонние маршруты.' });
	if (length(rule_collisions) > 0)
		push(reasons, { code: 'iproute2_rule_collision', title: 'Конфликт приоритета ip rule', detail: 'Заняты приоритеты: ' + join('; ', rule_collisions) });

	if (kv.parsed && kver_at_least(kv, 5, 2) && !kver_at_least(kv, 5, 9))
		push(warnings, { code: 'kernel_pre_5_9_reject', title: 'Ядро < 5.9', detail: 'Reject в prerouting недоступен (sing-box автоматически использует fallback в input/forward).' });
	if (!has_nfqueue)
		push(warnings, { code: 'nfqueue_unavailable', title: 'nfqueue недоступен (опционально)', detail: 'Модули nft_queue / nfnetlink_queue не загружены; sing-box автоматически отключает pre-match.' });
	if (!has_fib_inet)
		push(warnings, { code: 'fib_inet_unavailable', title: 'nft_fib_inet не загружен (опционально)', detail: 'sing-box будет определять локальные адреса по адресным наборам вместо fib daddr type.' });
	if (sb_found && sb_110 && !sb_114)
		push(warnings, { code: 'singbox_pre_1_14_dns_hijack', title: 'sing-box ' + (sb_ver || '<1.14') + ' без dns_mode', detail: 'До 1.14 sing-box автоматически перехватывает запросы на порт 53 к роутеру через свой NAT (FakeIP работает, но .lan и dns_log dnsmasq могут обходиться).' });
	if (has_nft && !has_nft_redir)
		push(warnings, { code: 'nft_redir_check', title: 'Не подтверждён модуль nft_redir', detail: 'Убедитесь, что пакет kmod-nft-nat / nft_redir доступен в ядре.' });

	let tproxy_reasons = [];
	if (!has_nft) push(tproxy_reasons, { code: 'nft_missing', title: 'Нет nftables' });
	if (!has_nft_tproxy || !has_nft_socket)
		push(tproxy_reasons, { code: 'tproxy_kmods_missing', title: 'Нет kmod-nft-tproxy / kmod-nft-socket' });
	if (!sb_found) push(tproxy_reasons, { code: 'singbox_missing', title: 'Не найден sing-box' });

	let tun_reasons = [];
	if (low_eff) push(tun_reasons, { code: 'low_ram_forced_tproxy', title: 'Активен профиль Low-RAM (≤128 МБ)' });
	if (!has_tun_dev) push(tun_reasons, { code: 'tun_device_missing', title: 'Отсутствует /dev/net/tun (kmod-tun)' });
	if (!sb_found) push(tun_reasons, { code: 'singbox_missing', title: 'Не найден sing-box' });

	return {
		available: length(reasons) == 0,
		reasons: reasons,
		warnings: warnings,
		kernel: kv,
		has_tun_dev: has_tun_dev,
		has_nft: has_nft,
		has_nf_tables: has_nf_tables,
		has_nft_nat: has_nft_nat,
		has_nft_redir: has_nft_redir,
		has_nfqueue: has_nfqueue,
		has_fib_inet: has_fib_inet,
		has_fw4: has_fw4,
		low_ram_effective: low_eff,
		sb_found: sb_found,
		sb_version: sb_ver,
		sb_auto_redirect: sb_110,
		sb_loopback: sb_112,
		sb_reset_mark: sb_113,
		sb_nfqueue: sb_113,
		sb_fallback_rule: sb_113,
		sb_exclude_mptcp: sb_113,
		sb_dns_mode: sb_114,
		sb_udp_nat_max: sb_114,
		sb_native_tun: sb_found && supports_native_tun(sb_ver),
		tun_multi_queue_kernel: has_tun_dev && kver_at_least(kv, 3, 8),
		sb_mac_filter: sb_114,
		sb_with_gvisor: sb_gvisor,
		marks: {
			input_mark: fmt_fwmark_hex(in_mark),
			output_mark: fmt_fwmark_hex(out_mark),
			reset_mark: sb_113 ? fmt_fwmark_hex(rst_mark) : '',
			input_mark_int: in_mark,
			output_mark_int: out_mark,
			reset_mark_int: rst_mark,
			qos_conflict: qos_conflict,
			distinct: marks_distinct
		},
		iproute2: {
			table_index: tbl_idx,
			rule_index: rule_idx,
			fallback_rule_index: fb_rule_idx,
			table_collision: tbl_collision,
			rule_collisions: rule_collisions
		},
		mode_availability: {
			tproxy: { available: length(tproxy_reasons) == 0, reasons: tproxy_reasons },
			tun: { available: length(tun_reasons) == 0, reasons: tun_reasons },
			tun_auto: { available: length(reasons) == 0, reasons: reasons, warnings: warnings }
		}
	};
}

function ip4_parse_cidr_range(cidr) {
	if (!cidr || index(cidr, ':') >= 0)
		return null;
	let s = index(cidr, '/');
	let ip = (s >= 0) ? substr(cidr, 0, s) : cidr;
	let p = (s >= 0) ? int(substr(cidr, s + 1)) : 32;
	if (p < 0 || p > 32)
		return null;
	let parts = split(ip, '.');
	if (length(parts) != 4)
		return null;
	let v = 0;
	for (let i = 0; i < 4; i++) {
		let n = int(parts[i]);
		if (n < 0 || n > 255)
			return null;
		v = v * 256 + n;
	}
	if (p == 0)
		return { start: 0, end: 4294967295 };
	let sz = (p == 32) ? 1 : (1 << (32 - p));
	let start = int(v / sz) * sz;
	return { start: start, end: start + sz - 1 };
}

function summarize_tun_auto_compat(c) {
	if (type(c) != 'object')
		return null;
	return {
		compatible: c.compatible == true,
		blocking: (type(c.blocking) == 'array') ? c.blocking : [],
		warnings: (type(c.warnings) == 'array') ? c.warnings : [],
		effective_scope: c.effective_scope || '',
		use_rs_include: c.use_rs_include == true,
		include_count_v4: (type(c.include_cidrs_v4) == 'array') ? length(c.include_cidrs_v4) : int(c.include_count_v4 || 0),
		include_count_v6: (type(c.include_cidrs_v6) == 'array') ? length(c.include_cidrs_v6) : int(c.include_count_v6 || 0),
		route_exclude_address: (type(c.route_exclude_address) == 'array') ? c.route_exclude_address : [],
		include_ifaces: (type(c.include_ifaces) == 'array') ? c.include_ifaces : [],
		exclude_ifaces: (type(c.exclude_ifaces) == 'array') ? c.exclude_ifaces : [],
		exclude_macs: (type(c.exclude_macs) == 'array') ? c.exclude_macs : []
	};
}

function cidr_overlaps_ipv4(a, b) {
	let ra = ip4_parse_cidr_range(a);
	let rb = ip4_parse_cidr_range(b);
	if (!ra || !rb)
		return false;
	return (ra.start <= rb.end && rb.start <= ra.end);
}

function cidr_overlaps_any(a, list) {
	if (!a || type(list) != 'array')
		return false;
	let is_v6 = (index(a, ':') >= 0);
	if (!is_v6) {
		let ra = ip4_parse_cidr_range(a);
		if (!ra)
			return false;
		for (let i = 0; i < length(list); i++) {
			let rb = ip4_parse_cidr_range(list[i]);
			if (rb && ra.start <= rb.end && rb.start <= ra.end)
				return true;
		}
		return false;
	}
	for (let i = 0; i < length(list); i++) {
		let b = list[i];
		if (!b || index(b, ':') < 0)
			continue;
		if (cidr_contains_cidr(a, b) || cidr_contains_cidr(b, a))
			return true;
	}
	return false;
}

function check_tun_auto_compatibility(cfg, ctx, ob, sel, caps, sched_plan) {
	let g = (cfg && cfg.global) ? cfg.global : {};
	let fakeip = (g.dns_mode || 'fakeip') == 'fakeip';
	let fakeip_v4 = (g.fakeip_range && is_valid_cidr(g.fakeip_range)) ? g.fakeip_range : '198.18.0.0/15';
	let fakeip_v6 = (g.dns_fakeip_v6 && is_valid_cidr(g.dns_fakeip_v6) && index(g.dns_fakeip_v6, ':') >= 0) ? g.dns_fakeip_v6 : 'fc00::/18';
	let v6 = ((g.ipv6_mode || 'prefer_v4') != 'disable') && (ctx && ctx.ipv6_available != false);
	let raw_scope = (g.intercept_scope == 'all') ? 'all' : 'selective';
	let rtm = g.router_traffic_mode || 'sections';
	let router_bypass_lan = is_on(g.router_bypass_lan, true);
	let no_direct = (sched_plan && type(sched_plan.no_direct_clients) == 'object') ? sched_plan.no_direct_clients : {};

	let blocking = [];
	let warnings = [];
	if (caps && type(caps.reasons) == 'array') {
		for (let i = 0; i < length(caps.reasons); i++)
			push(blocking, caps.reasons[i]);
	}
	if (caps && type(caps.warnings) == 'array') {
		for (let i = 0; i < length(caps.warnings); i++)
			push(warnings, caps.warnings[i]);
	}

	// 1. Selective RealIP + dnsmasq nftset cannot drive sing-tun's internal nftables sets
	if (raw_scope == 'selective' && !fakeip) {
		push(blocking, {
			code: 'realip_selective_nftset_unsupported',
			title: 'Real-IP Selective (dnsmasq nftset) несовместим с TUN Auto Redirect',
			detail: 'Нативный auto_redirect в sing-box использует собственные адресные наборы (route_address_set) и не читает динамические наборы @proxy_dyn4/6 от dnsmasq. Скрытый откат на полный перехват не выполняется.',
			recommendation: 'Переключите DNS на FakeIP или используйте режим TPROXY / TUN Manual.'
		});
	}

	// 2. Unscoped catch-all section in selective mode (do NOT silently turn into all_fallback)
	if (raw_scope == 'selective' && fakeip && sel && sel.scope_diag && sel.scope_diag.reason_code == 'unscoped_catchall') {
		let snames = map(sel.scope_diag.offending_sections || [], function(x) { return x.name; });
		push(blocking, {
			code: 'unscoped_catchall_section',
			title: 'Глобальная catch-all секция в режиме Selective',
			detail: 'Секции без фильтров назначения/клиентов (' + join(', ', snames) + ') несовместимы с выборочным перехватом через route_address / route_address_set.',
			recommendation: 'Добавьте домены/подсети/IP-списки в секцию, отключите её или явно выберите intercept_scope=all.'
		});
	}

	// 3. Full-proxy clients in selective mode
	let fp_cnt = sel ? (length(sel.full_proxy_clients.v4) + length(sel.full_proxy_clients.v6)) : 0;
	if (raw_scope == 'selective' && fp_cnt > 0) {
		push(blocking, {
			code: 'full_proxy_clients_in_selective',
			title: 'Политики полного проксирования клиентов несовместимы с Selective Auto Redirect',
			detail: 'Обнаружено клиентов с полным проксированием/блокировкой: ' + fp_cnt + '. В sing-box auto_redirect нет per-source-IP include-правила поверх route_address/route_address_set — трафик на неперечисленные IP обошёл бы прокси.',
			recommendation: 'Используйте TPROXY / TUN Manual или явно переключите охват на intercept_scope=all.'
		});
	}

	// 4. Proxied/reject port rules in selective mode
	let port_cnt = sel ? length(sel.proxy_port_triggers || []) : 0;
	if (raw_scope == 'selective' && port_cnt > 0) {
		push(blocking, {
			code: 'port_rules_in_selective',
			title: 'Проксируемые правила по портам несовместимы с Selective Auto Redirect',
			detail: 'Активных портовых триггеров (port_rule / section.ports): ' + port_cnt + '. Нативный sing-box auto_redirect фильтрует перехват только по IP-адресам, а не по L4-портам.',
			recommendation: 'Используйте TPROXY / TUN Manual или переключитесь на intercept_scope=all.'
		});
	}

	// 5. Router traffic mode = proxy in selective mode
	if (raw_scope == 'selective' && rtm == 'proxy') {
		push(blocking, {
			code: 'router_proxy_in_selective',
			title: 'Принудительный прокси для трафика роутера конфликтует с Selective Auto Redirect',
			detail: 'route_address/route_address_set в sing-box применяются одинаково к LAN (prerouting) и роутеру (output). В режиме Selective трафик роутера на обычные IP обойдёт прокси.',
			recommendation: 'Выберите router_traffic_mode=sections (рекомендуется) или явно переключите intercept_scope=all.'
		});
	}

	// 6. bypass_kernel=1 on direct port_rules / sections
	let bypass_port_items = [];
	let prs = (cfg && cfg.port_rules) ? cfg.port_rules : [];
	for (let i = 0; i < length(prs); i++) {
		let r = prs[i];
		if (r && is_on(r.enabled, true) && r.action == 'direct' && is_on(r.bypass_kernel, false))
			push(bypass_port_items, r.name || r.id);
	}
	let secs = (cfg && cfg.sections) ? cfg.sections : [];
	for (let i = 0; i < length(secs); i++) {
		let s = secs[i];
		if (!s || !is_on(s.enabled, true) || !is_on(s.bypass_kernel, false))
			continue;
		let tref = (s.balancer_ref && s.balancer_ref != '') ? s.balancer_ref : s.outbound_ref;
		if ((tref == '' || tref == null || tref == 'direct') && length(nft_ports(s.ports)) > 0)
			push(bypass_port_items, s.name || s.id);
	}
	if (length(bypass_port_items) > 0) {
		push(blocking, {
			code: 'bypass_kernel_ports_unsupported',
			title: 'Портовый bypass_kernel не поддерживается в TUN Auto Redirect',
			detail: 'Правила с bypass_kernel=1: ' + join(', ', bypass_port_items) + '. В sing-box auto_redirect нет L4-исключений по портам в nftables.',
			recommendation: 'Отключите bypass_kernel на этих правилах (в Selective FakeIP прямой трафик и так обходит sing-box) или используйте TPROXY / TUN Manual.'
		});
	}

	// 7. client_policies mode=direct (IP/CIDR vs MAC)
	let exclude_macs = [];
	let bad_direct_ips = [];
	let bad_direct_macs = [];
	let sched_mac_overlaps = [];
	let cps = (cfg && cfg.client_policies) ? cfg.client_policies : [];
	for (let i = 0; i < length(cps); i++) {
		let p = cps[i];
		if (!p || p.mode != 'direct')
			continue;
		let tgt = trim('' + (p.target || ''));
		if (is_valid_mac(tgt)) {
			if (caps && caps.sb_mac_filter) {
				let mac_ips = (ctx && ctx.neigh && ctx.neigh[lc(tgt)]) ? ctx.neigh[lc(tgt)] : [];
				let overridden = false;
				for (let k = 0; k < length(mac_ips); k++) {
					if (no_direct[host_cidr(mac_ips[k])]) {
						overridden = true;
						break;
					}
				}
				if (overridden)
					push(sched_mac_overlaps, tgt);
				else
					push(exclude_macs, lc(tgt));
			} else {
				push(bad_direct_macs, tgt);
			}
		} else if (tgt != '') {
			push(bad_direct_ips, tgt);
		}
	}
	if (length(bad_direct_ips) > 0) {
		push(blocking, {
			code: 'direct_client_ip_unsupported',
			title: 'Исключения устройств по IP/CIDR несовместимы с TUN Auto Redirect',
			detail: 'Прямые исключения по IP/подсети: ' + join(', ', bad_direct_ips) + '. В sing-box auto_redirect нет exclude_source_ip — поддерживаются только MAC-адреса в sing-box 1.14+.',
			recommendation: 'Замените IP на MAC (при sing-box 1.14+) или используйте режим TPROXY / TUN Manual.'
		});
	}
	if (length(bad_direct_macs) > 0) {
		push(blocking, {
			code: 'direct_client_mac_requires_1_14',
			title: 'Исключения устройств по MAC требуют sing-box 1.14+',
			detail: 'Указаны MAC-исключения (' + join(', ', bad_direct_macs) + '), но установленный sing-box не поддерживает exclude_mac_address.',
			recommendation: 'Обновите sing-box до 1.14+ или используйте TPROXY / TUN Manual.'
		});
	}
	if (length(sched_mac_overlaps) > 0) {
		push(warnings, {
			code: 'schedule_client_direct_overlap',
			title: 'Активное расписание временно перекрывает MAC-исключение',
			detail: 'MAC ' + join(', ', sched_mac_overlaps) + ' временно убраны из exclude_mac_address на время действия расписания.'
		});
	}

	// 8. Check outbound.routing_mark in compiled outbounds / raw_json
	let mark_obs = [];
	let check_ob_list = function(list) {
		for (let i = 0; list && i < length(list); i++) {
			let o = list[i];
			if (type(o) == 'object' && o.routing_mark != null && int(o.routing_mark || 0) != 0)
				push(mark_obs, o.tag || o.type || 'outbound');
		}
	};
	if (ob) {
		check_ob_list(ob.outbounds);
		check_ob_list(ob.endpoints);
	} else {
		for (let i = 0; i < length(cfg.outbounds || []); i++) {
			let o = cfg.outbounds[i];
			if (!o || !is_on(o.enabled, true) || !o.raw_json) continue;
			let pj = null;
			try { pj = json(o.raw_json); } catch (e) { pj = null; }
			if (type(pj) == 'object' && pj.routing_mark != null && int(pj.routing_mark || 0) != 0)
				push(mark_obs, o.name || o.id);
		}
	}
	if (length(mark_obs) > 0) {
		push(blocking, {
			code: 'outbound_routing_mark_conflict',
			title: 'Конфликт outbound.routing_mark с auto_redirect',
			detail: 'Узлы содержат routing_mark (' + join(', ', uniq(mark_obs)) + '), что запрещено sing-box при включённом auto_redirect.',
			recommendation: 'Удалите routing_mark из raw_json этих узлов или используйте TPROXY / TUN Manual.'
		});
	}

	// 9. Interface include/exclude handling
	let src_ifaces = as_list(g.source_ifaces);
	let valid_src = [];
	for (let i = 0; i < length(src_ifaces); i++) {
		if (is_valid_ifname(src_ifaces[i]))
			push(valid_src, src_ifaces[i]);
	}
	if (!length(valid_src) && ctx && ctx.lan && ctx.lan.ifnames)
		valid_src = ctx.lan.ifnames;
	valid_src = uniq(valid_src);
	let tun_iface = (g.tun_iface && is_valid_ifname(g.tun_iface)) ? g.tun_iface : 'singtun0';
	let user_excl_ifaces = uniq(filter(as_list(g.tun_auto_exclude_ifaces), is_valid_ifname));
	let include_ifaces = [];
	let exclude_ifaces = [];
	if (length(user_excl_ifaces) > 0) {
		exclude_ifaces = user_excl_ifaces;
		if (g.wan_iface && g.wan_iface != '' && g.wan_iface != 'auto' && is_valid_ifname(g.wan_iface))
			exclude_ifaces = uniq(concat(exclude_ifaces, [g.wan_iface]));
		// Check explicit overlap with source_ifaces
		let overlap = [];
		for (let i = 0; i < length(valid_src); i++) {
			for (let k = 0; k < length(exclude_ifaces); k++) {
				if (valid_src[i] == exclude_ifaces[k])
					push(overlap, valid_src[i]);
			}
		}
		if (length(overlap) > 0) {
			push(blocking, {
				code: 'interface_filter_conflict',
				title: 'Интерфейс одновременно в source_ifaces и exclude_interface',
				detail: 'Конфликтующие интерфейсы: ' + join(', ', overlap),
				recommendation: 'Уберите интерфейс из tun_auto_exclude_ifaces или из source_ifaces.'
			});
		}
	} else {
		include_ifaces = slice(valid_src);
		// Include "lo" so sing-tun installs the output chain when router self-traffic uses sections/proxy OR FakeIP
		if (rtm != 'direct' || fakeip)
			include_ifaces = uniq(concat(include_ifaces, ['lo']));
		if (rtm == 'direct' && fakeip) {
			push(warnings, {
				code: 'router_fakeip_output_chain',
				title: 'Цепочка output оставлена для FakeIP роутера',
				detail: 'При router_traffic_mode=direct и FakeIP цепочка output включена, но в Selective ограничена только FakeIP/route_address — прямой трафик роутера обходит sing-box.'
			});
		}
	}
	for (let i = 0; i < length(include_ifaces); i++) {
		if (include_ifaces[i] == tun_iface) {
			push(blocking, {
				code: 'interface_filter_conflict',
				title: 'tun_iface включён в source_ifaces',
				detail: 'Интерфейс ' + tun_iface + ' не должен присутствовать в списке входных интерфейсов (риск петли).',
				recommendation: 'Уберите ' + tun_iface + ' из source_ifaces.'
			});
		}
	}

	// 10. Compute route_address / route_address_set (union via single synthetic rule-set if > 64 entries!) & route_exclude_address
	let include_v4 = [];
	let include_v6 = [];
	let use_rs_include = false;
	if (raw_scope == 'selective' && fakeip) {
		push(include_v4, fakeip_v4);
		if (v6)
			push(include_v6, fakeip_v6);
		if (sel && sel.proxy_cidrs) {
			for (let i = 0; i < length(sel.proxy_cidrs.v4 || []); i++)
				push(include_v4, sel.proxy_cidrs.v4[i]);
			if (v6) {
				for (let i = 0; i < length(sel.proxy_cidrs.v6 || []); i++)
					push(include_v6, sel.proxy_cidrs.v6[i]);
			}
		}
		include_v4 = uniq(include_v4);
		include_v6 = uniq(include_v6);
		if (length(include_v4) + length(include_v6) > 64)
			use_rs_include = true;
	}

	let exclude_raw = [];
	if (router_bypass_lan) {
		let rfc_v4 = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'];
		let rfc_ranges = [
			ip4_parse_cidr_range('10.0.0.0/8'),
			ip4_parse_cidr_range('172.16.0.0/12'),
			ip4_parse_cidr_range('192.168.0.0/16')
		];
		let rfc_hit = [false, false, false];
		let rfc_hits = 0;
		for (let i = 0; i < length(include_v4) && rfc_hits < 3; i++) {
			let rg = ip4_parse_cidr_range(include_v4[i]);
			if (!rg) continue;
			for (let k = 0; k < 3; k++) {
				if (!rfc_hit[k] && rfc_ranges[k].start <= rg.end && rg.start <= rfc_ranges[k].end) {
					rfc_hit[k] = true;
					rfc_hits++;
				}
			}
		}
		for (let k = 0; k < 3; k++) {
			if (!rfc_hit[k])
				push(exclude_raw, rfc_v4[k]);
		}
		if (v6 && (!fakeip || !cidr_overlaps_any('fc00::/7', [fakeip_v6]))) {
			if (!cidr_overlaps_any('fc00::/7', include_v6))
				push(exclude_raw, 'fc00::/7');
		}
	}
	if (sel && sel.exclude_subnets) {
		let es = concat(sel.exclude_subnets.v4 || [], v6 ? (sel.exclude_subnets.v6 || []) : []);
		for (let i = 0; i < length(es); i++)
			push(exclude_raw, es[i]);
	}
	let user_excl_addr = as_list(g.tun_auto_exclude_address);
	for (let i = 0; i < length(user_excl_addr); i++) {
		if (is_valid_cidr(user_excl_addr[i]))
			push(exclude_raw, user_excl_addr[i]);
	}
	exclude_raw = uniq(exclude_raw);
	let exclude_filtered = [];
	for (let i = 0; i < length(exclude_raw); i++) {
		let c = exclude_raw[i];
		if (fakeip && (index(c, ':') < 0 ? cidr_overlaps_any(c, [fakeip_v4]) : (v6 && cidr_overlaps_any(c, [fakeip_v6])))) {
			push(blocking, {
				code: 'route_exclude_hides_fakeip',
				title: 'Исключаемая подсеть перекрывает FakeIP',
				detail: 'Подсеть ' + c + ' перекрывает диапазон FakeIP (' + (index(c, ':') >= 0 ? fakeip_v6 : fakeip_v4) + '), что сломает перехват FakeIP-доменов.',
				recommendation: 'Уберите ' + c + ' из исключаемых подсетей или измените диапазон FakeIP.'
			});
			continue;
		}
		// Avoid 240.0.0.0/4 & ff00::/8 EEXIST overflow bug on older sing-tun (already excluded natively).
		if (c == '240.0.0.0/4' || lc(c) == 'ff00::/8')
			continue;
		push(exclude_filtered, c);
	}

	if (length(as_list(g.router_bypass_ports || '')) > 0 && rtm != 'direct') {
		push(warnings, {
			code: 'router_bypass_ports_not_applied',
			title: 'router_bypass_ports не применяются в TUN Auto Redirect',
			detail: 'Исключение исходящих портов роутера (' + g.router_bypass_ports + ') поддерживается только в TPROXY / TUN Manual.'
		});
	}

	return {
		compatible: length(blocking) == 0,
		blocking: blocking,
		warnings: warnings,
		effective_scope: (raw_scope == 'selective' && fakeip) ? 'selective_fakeip' : raw_scope,
		use_rs_include: use_rs_include,
		include_cidrs_v4: include_v4,
		include_cidrs_v6: include_v6,
		route_address: (!use_rs_include && raw_scope == 'selective' && fakeip) ? concat(include_v4, include_v6) : [],
		route_exclude_address: exclude_filtered,
		include_ifaces: include_ifaces,
		exclude_ifaces: exclude_ifaces,
		exclude_macs: uniq(exclude_macs)
	};
}

function feat(ctx, name) {
	return !!(ctx.engine && ctx.engine.features && ctx.engine.features[name]);
}

function is_lx_engine(ctx) {
	if (!ctx || !ctx.engine)
		return false;
	let v = lc('' + (ctx.engine.engine_variant || ''));
	let ver = lc('' + (ctx.engine.version || ''));
	return index(v, 'sing-box-lx') >= 0 || index(v, '-lx') >= 0 || index(ver, '-lx') >= 0;
}

// Make a node outbound valid for the detected engine. Returns null to drop it (with warning).
function adapt_node(ob, ctx, W) {
	if (type(ob) != 'object' || !ob.type)
		return null;
	if (ob.transport && ob.transport.type == 'xhttp' && !feat(ctx, 'xhttp')) {
		push(W, 'node ' + ob.tag + ': XHTTP requires sing-box-extended/podkop-engine, skipped');
		return null;
	}
	if (ob.amnezia && !feat(ctx, 'amnezia')) {
		push(W, 'node ' + ob.tag + ': AmneziaWG requires sing-box-extended/podkop-engine, skipped');
		return null;
	}
	if ((ob.type == 'masque' || ob.type == 'trusttunnel') && ctx.engine && ctx.engine.found && !is_lx_engine(ctx)) {
		push(W, 'node ' + ob.tag + ': protocol "' + ob.type + '" requires sing-box-lx (detected ' + (ctx.engine.engine_variant || 'sing-box') + ') — config generated, but engine may reject it');
	}
	if (ob.tls && ob.tls.utls && ob.tls.utls.enabled && ctx.engine && ctx.engine.found && ctx.engine.features && ctx.engine.features.with_utls == false && !feat(ctx, 'xhttp')) {
		push(W, 'node ' + ob.tag + ': engine built without uTLS, fingerprint ignored');
		delete ob.tls.utls;
	}
	return ob;
}

// ---------- outbounds ----------

function build_outbounds(cfg, ctx, W, E) {
	let v12 = is_v12(ctx);
	let v14 = is_v14(ctx);
	let res = { outbounds: [{ type: 'direct', tag: 'direct' }], endpoints: [], tags: {}, blocks: {}, first_proxy: null, deps: {} };
	let cfg_global = cfg.global || {};
	let dial_tfo = is_on(cfg_global.tcp_fast_open, false);
	let dial_mptcp = is_on(cfg_global.tcp_multi_path, false);
	let dial_ufrag = is_on(cfg_global.udp_fragment, false);
	let apply_dial = function(o, is_direct) {
		if (!o)
			return;
		if (o.type == 'block' || o.type == 'selector' || o.type == 'urltest' || o.type == 'dns')
			return;
		if (dial_tfo && o.tcp_fast_open == null)
			o.tcp_fast_open = true;
		if (dial_mptcp && !is_direct && o.type != 'direct' && o.tcp_multi_path == null)
			o.tcp_multi_path = true;
		if (dial_ufrag && o.udp_fragment == null)
			o.udp_fragment = true;
	};
	apply_dial(res.outbounds[0], true);
	let tags = res.tags;
	let low = ctx.low_ram;
	let ut_interval = low ? '30m' : '10m';
	let enabled_ob = {};
	for (let i = 0; i < length(cfg.outbounds); i++) {
		let o = cfg.outbounds[i];
		if (!is_on(o.enabled, true))
			continue;
		enabled_ob[o.id] = o;
		if (o.type == 'block')
			res.blocks[o.id] = true;
		else
			tags[o.id] = o.id;
	}
	for (let i = 0; i < length(cfg.subscriptions); i++) {
		if (is_on(cfg.subscriptions[i].enabled, true))
			tags[cfg.subscriptions[i].id] = cfg.subscriptions[i].id;
	}
	let ref_tag = function(ref) {
		if (ref == null || ref == '' || ref == 'direct')
			return null;
		return tags[ref] || null;
	};
	let add_dep = function(tag, dep) {
		if (!res.deps[tag])
			res.deps[tag] = [];
		push(res.deps[tag], dep);
	};
	let dropped = {};
	for (let i = 0; i < length(cfg.outbounds); i++) {
		let o = cfg.outbounds[i];
		if (!enabled_ob[o.id] || o.type == 'block' || o.type == 'selector' || o.type == 'urltest')
			continue;
		let ob = null;
		let ep = null;
		let is_raw_ep = false;
		if (o.raw_json != null && trim('' + o.raw_json) != '') {
			let parsed = null;
			try { parsed = json(o.raw_json); } catch (e) { parsed = null; }
			if (type(parsed) != 'object' || type(parsed.type) != 'string' || trim(parsed.type) == '') {
				push(W, 'outbound ' + o.id + ': invalid raw_json (must be JSON object with "type"), skipped');
				dropped[o.id] = true;
				continue;
			}
			ob = json(sprintf('%J', parsed));
			ob.tag = o.id;
			if (o.bind_interface && is_valid_ifname(o.bind_interface))
				ob.bind_interface = o.bind_interface;
			if (!v12 && ob.domain_resolver != null) {
				push(W, 'outbound ' + o.id + ': domain_resolver ignored on sing-box 1.11');
				delete ob.domain_resolver;
			}
			if (v12 && ((ob.type == 'wireguard' && type(ob.peers) == 'array') || ob.type == 'tailscale'))
				is_raw_ep = true;
		} else if (o.type == 'direct') {
			ob = { type: 'direct', tag: o.id };
			if (o.bind_interface && is_valid_ifname(o.bind_interface))
				ob.bind_interface = o.bind_interface;
		} else if (o.type == 'interface') {
			let dev = (o.bind_interface && o.bind_interface != '') ? o.bind_interface : (o.server || '');
			if (!is_valid_ifname(dev)) {
				push(W, 'outbound ' + o.id + ': invalid bind_interface "' + dev + '", skipped');
				dropped[o.id] = true;
				continue;
			}
			ob = { type: 'direct', tag: o.id, bind_interface: dev };
		} else if (o.raw_uri) {
			let r = parse_proxy_uri(o.raw_uri);
			if (!r.ok) {
				push(W, 'outbound ' + o.id + ': ' + r.error);
				dropped[o.id] = true;
				continue;
			}
			ob = json(sprintf('%J', r.outbound));
			ob.tag = o.id;
			if (o.bind_interface && is_valid_ifname(o.bind_interface))
				ob.bind_interface = o.bind_interface;
			if (!v12 && ob.domain_resolver != null)
				delete ob.domain_resolver;
			if (r.meta && r.meta.kind == 'endpoint' && type(r.meta.endpoint) == 'object')
				ep = json(sprintf('%J', r.meta.endpoint));
			else if (v12 && ((ob.type == 'wireguard' && type(ob.peers) == 'array') || ob.type == 'tailscale'))
				is_raw_ep = true;
		} else if ((o.type == 'socks' || o.type == 'http') && o.server && o.port) {
			ob = { type: o.type, tag: o.id, server: o.server, server_port: int(o.port) };
			if (o.type == 'socks')
				ob.version = '5';
			if (o.bind_interface && is_valid_ifname(o.bind_interface))
				ob.bind_interface = o.bind_interface;
		} else if (o.type == 'tor') {
			ob = { type: 'tor', tag: o.id };
			if (o.bind_interface && is_valid_ifname(o.bind_interface))
				ob.bind_interface = o.bind_interface;
		} else {
			push(W, 'outbound ' + o.id + ': nothing to compile (raw_uri/raw_json empty), skipped');
			dropped[o.id] = true;
			continue;
		}
		ob = adapt_node(ob, ctx, W);
		if (!ob) {
			dropped[o.id] = true;
			continue;
		}
		apply_dial(ob, ob.type == 'direct');
		if (is_raw_ep)
			ep = ob;
		let dtag = ref_tag(o.detour);
		if (o.detour && o.detour != 'direct' && !dtag && !res.blocks[o.detour])
			push(E, 'outbound ' + o.id + ': detour ' + o.detour + ' does not exist or is disabled');
		if (dtag) {
			ob.detour = dtag;
			add_dep(o.id, dtag);
		} else if (type(ob.detour) == 'string' && ob.detour != '' && ob.detour != 'direct' && tags[ob.detour]) {
			add_dep(o.id, ob.detour);
		}
		if (ep && v12) {
			ep.tag = o.id;
			if (o.bind_interface && is_valid_ifname(o.bind_interface))
				ep.bind_interface = o.bind_interface;
			if (dtag)
				ep.detour = dtag;
			push(res.endpoints, ep);
		} else {
			push(res.outbounds, ob);
		}
		if (!res.first_proxy)
			res.first_proxy = o.id;
	}
	// groups after nodes so members can be filtered
	for (let i = 0; i < length(cfg.outbounds); i++) {
		let o = cfg.outbounds[i];
		if (!enabled_ob[o.id] || (o.type != 'selector' && o.type != 'urltest'))
			continue;
		let members = [];
		let ms = o.members || [];
		for (let k = 0; k < length(ms); k++) {
			let mt = (ms[k] == 'direct') ? 'direct' : tags[ms[k]];
			if (mt && !dropped[ms[k]] && mt != o.id) {
				push(members, mt);
				if (mt != 'direct')
					add_dep(o.id, mt);
			}
		}
		if (!length(members)) {
			push(W, 'group ' + o.id + ' has no usable members, falling back to direct');
			members = ['direct'];
		}
		let g = { type: o.type, tag: o.id, outbounds: members };
		if (o.type == 'urltest') {
			g.url = 'https://www.gstatic.com/generate_204';
			g.interval = ut_interval;
			g.tolerance = 50;
		}
		push(res.outbounds, g);
		if (!res.first_proxy)
			res.first_proxy = o.id;
	}
	for (let i = 0; i < length(cfg.subscriptions); i++) {
		let s = cfg.subscriptions[i];
		if (!is_on(s.enabled, true))
			continue;
		let nodes = ctx.sub_nodes[s.id] || [];
		let dtag = ref_tag(s.detour);
		if (s.detour && s.detour != 'direct' && !dtag)
			push(E, 'subscription ' + s.id + ': detour ' + s.detour + ' does not exist or is disabled');
		let used = {};
		let members = [];
		for (let k = 0; k < length(nodes); k++) {
			let n = json(sprintf('%J', nodes[k]));
			let ntag = '' + (n.tag || (n.server + ':' + n.server_port));
			let base = ntag;
			let c = 1;
			while (used[ntag] || tags[ntag] || ntag == 'direct') {
				c++;
				ntag = base + ' #' + c;
			}
			used[ntag] = true;
			n.tag = ntag;
			n = adapt_node(n, ctx, W);
			if (!n)
				continue;
			apply_dial(n, n.type == 'direct');
			if (dtag && !n.detour) {
				n.detour = dtag;
				add_dep(ntag, dtag);
			}
			if (!v12 && n.domain_resolver != null)
				delete n.domain_resolver;
			if (v12 && ((n.type == 'wireguard' && type(n.peers) == 'array') || n.type == 'tailscale')) {
				push(res.endpoints, n);
			} else
				push(res.outbounds, n);
			push(members, ntag);
			tags['subnode:' + s.id + ':' + k] = ntag;
		}
		if (!length(members)) {
			push(W, 'subscription ' + s.id + ' has no nodes yet (run update-subs), group falls back to direct');
			push(res.outbounds, { type: 'selector', tag: s.id, outbounds: ['direct'] });
		} else {
			let g = { type: (s.group_mode == 'selector') ? 'selector' : 'urltest', tag: s.id, outbounds: members };
			if (g.type == 'urltest') {
				g.url = 'https://www.gstatic.com/generate_204';
				g.interval = ut_interval;
				g.tolerance = 50;
			}
			push(res.outbounds, g);
			for (let k = 0; k < length(members); k++)
				add_dep(s.id, members[k]);
		}
		if (!res.first_proxy)
			res.first_proxy = s.id;
	}
	let dk = keys(dropped);
	for (let i = 0; i < length(dk); i++)
		delete tags[dk[i]];
	return res;
}

// Detects cycles and dangling references in the detour/member graph.
function validate_detour_graph(deps, known, E) {
	let state = {};
	let nodes = keys(deps);
	let visit = null;
	visit = function(n, path) {
		if (state[n] == 2)
			return true;
		if (state[n] == 1) {
			push(E, 'detour cycle: ' + join(' -> ', path) + ' -> ' + n);
			return false;
		}
		state[n] = 1;
		let ds = deps[n] || [];
		for (let i = 0; i < length(ds); i++) {
			if (!known[ds[i]] && ds[i] != 'direct') {
				push(E, 'dangling reference ' + n + ' -> ' + ds[i]);
				continue;
			}
			let np = slice(path);
			push(np, n);
			if (!visit(ds[i], np)) {
				state[n] = 2;
				return false;
			}
		}
		state[n] = 2;
		return true;
	};
	for (let i = 0; i < length(nodes); i++)
		visit(nodes[i], []);
	return length(E) == 0;
}

// ---------- DNS ----------

function dns_protocol_scheme(proto) {
	let p = lc(trim('' + (proto || 'doh')));
	if (p == 'h3') return 'h3';
	if (p == 'dot' || p == 'tls') return 'tls';
	if (p == 'doq' || p == 'quic') return 'quic';
	if (p == 'udp') return 'udp';
	if (p == 'tcp') return 'tcp';
	return 'https';
}

function normalize_dns_url(raw, proto) {
	let s = trim('' + (raw || ''));
	if (s == '')
		return '';
	if (match(s, /^(https|h3|tls|quic|udp|tcp):\/\//i))
		return s;
	if (match(s, /^doh:\/\//i))
		return 'https://' + substr(s, 6);
	if (match(s, /^dot:\/\//i))
		return 'tls://' + substr(s, 6);
	if (match(s, /^doq:\/\//i))
		return 'quic://' + substr(s, 6);
	let scheme = dns_protocol_scheme(proto);
	let host = s;
	if (is_valid_ipv6(host) && substr(host, 0, 1) != '[')
		host = '[' + host + ']';
	let url = scheme + '://' + host;
	if ((scheme == 'https' || scheme == 'h3') && index(s, '/') < 0)
		url += '/dns-query';
	return url;
}

function parse_dns_addr(url) {
	let r = { scheme: 'udp', host: url, port: null, path: '' };
	let m = match(url, /^([a-z0-9]+):\/\/(\[[0-9a-fA-F:]+\]|[^\/:]+)(:[0-9]+)?(\/.*)?$/);
	if (m) {
		r.scheme = lc(m[1]);
		if (r.scheme == 'doh') r.scheme = 'https';
		else if (r.scheme == 'dot') r.scheme = 'tls';
		else if (r.scheme == 'doq') r.scheme = 'quic';
		r.host = m[2];
		if (substr(r.host, 0, 1) == '[')
			r.host = substr(r.host, 1, length(r.host) - 2);
		if (m[3])
			r.port = int(substr(m[3], 1));
		r.path = m[4] || '';
	}
	return r;
}

function make_dns_server(tag, url, detour, resolver, v12) {
	let a = parse_dns_addr(url);
	let host_is_ip = is_valid_ip(a.host);
	let s = null;
	if (v12) {
		s = { type: a.scheme, tag: tag, server: a.host };
		if (a.port)
			s.server_port = a.port;
		if (a.scheme == 'https' || a.scheme == 'h3')
			s.path = a.path != '' ? a.path : '/dns-query';
		if (!host_is_ip && resolver)
			s.domain_resolver = resolver;
	} else {
		s = { tag: tag, address: url };
		if (!host_is_ip && resolver)
			s.address_resolver = resolver;
	}
	if (detour)
		s.detour = detour;
	return s;
}

function dns_udp_url(host) {
	return 'udp://' + (is_valid_ipv6(host) ? '[' + host + ']' : host);
}

function make_dns_reject_action(method, v12) {
	let m = lc(trim('' + (method || 'nxdomain')));
	if (m == '')
		m = 'nxdomain';
	if (v12) {
		if (m == 'noerror')
			return { action: 'predefined', rcode: 'NOERROR' };
		if (m == 'drop')
			return { action: 'reject', method: 'drop' };
		if (m == 'refused')
			return { action: 'reject', method: 'default' };
		return { action: 'predefined', rcode: 'NXDOMAIN' };
	}
	return { server: 'dns_block' };
}

function dns_reject_rcode(method) {
	let m = lc(trim('' + (method || 'nxdomain')));
	if (m == 'noerror')
		return 'rcode://success';
	if (m == 'refused' || m == 'drop')
		return 'rcode://refused';
	return 'rcode://name_error';
}

function with_rewrite_ttl(rule, rttl) {
	if (rttl > 0)
		return merge(rule, { rewrite_ttl: rttl });
	return rule;
}

function effective_local_dns(g, ctx, W) {
	let url = (g.local_dns == null) ? 'auto' : g.local_dns;
	let automatic = (url == '' || url == 'auto');
	let a = automatic ? null : parse_dns_addr(url);
	let self = false;
	if (a && (a.host == '127.0.0.1' || a.host == '::1' || a.host == 'localhost'))
		self = true;
	for (let i = 0; a && i < length(ctx.lan.ips); i++) {
		if (ctx.lan.ips[i] == a.host)
			self = true;
	}
	if (url == 'udp://192.168.1.1' && !self) {
		let on_lan = false;
		for (let i = 0; i < length(ctx.lan.cidrs); i++) {
			if (ipv4_in_cidr(a.host, ctx.lan.cidrs[i])) {
				on_lan = true;
				break;
			}
		}
		automatic = !on_lan;
	}
	if (!automatic && !self)
		return url;
	let up = [];
	for (let i = 0; i < length(ctx.resolv); i++) {
		let candidate = ctx.resolv[i];
		if (substr(candidate, 0, 4) == '127.' || candidate == '::1')
			continue;
		let router_ip = false;
		for (let k = 0; k < length(ctx.lan.ips); k++) {
			if (ctx.lan.ips[k] == candidate) {
				router_ip = true;
				break;
			}
		}
		if (!router_ip)
			push(up, candidate);
	}
	if (length(up)) {
		push(W, 'local_dns automatic selection: using upstream ' + up[0]);
		return dns_udp_url(up[0]);
	}
	push(W, 'local_dns automatic selection: no usable upstream found, using bootstrap_dns');
	return dns_udp_url(g.bootstrap_dns || '1.1.1.1');
}

// ---------- rules ----------

function expand_clients(list, ctx, W) {
	let out = [];
	let l = as_list(list);
	for (let i = 0; i < length(l); i++) {
		let c = l[i];
		if (is_valid_mac(c)) {
			let ips = (ctx && ctx.neigh) ? ctx.neigh[lc(c)] : null;
			if (!ips || !length(ips)) {
				if (W)
					push(W, 'client ' + c + ': no IP known (not in ip neigh / DHCP leases)');
			} else {
				for (let k = 0; k < length(ips); k++)
					push(out, host_cidr(ips[k]));
			}
		} else if (is_valid_cidr(c))
			push(out, host_cidr(c));
	}
	return uniq(out);
}

function port_fields(list) {
	let r = normalize_ports_spec(list);
	let f = {};
	if (length(r.ports))
		f.port = r.ports;
	if (length(r.port_ranges))
		f.port_range = r.port_ranges;
	return f;
}

function merge(a, b) {
	let o = {};
	let ka = keys(a);
	for (let i = 0; i < length(ka); i++)
		o[ka[i]] = a[ka[i]];
	let kb = keys(b);
	for (let i = 0; i < length(kb); i++)
		o[kb[i]] = b[kb[i]];
	return o;
}

function with_action(cond, act) {
	let r = merge(cond, {});
	if (act.kind == 'reject')
		r.action = 'reject';
	else {
		r.action = 'route';
		r.outbound = act.tag;
	}
	return r;
}

function split_domain_matchers(list) {
	let dom = [], suf = [], kw = [];
	for (let i = 0; i < length(list); i++) {
		let d = list[i];
		if (substr(d, 0, 5) == 'full:')
			push(dom, substr(d, 5));
		else if (substr(d, 0, 8) == 'keyword:')
			push(kw, substr(d, 8));
		else
			push(suf, d);
	}
	let cond = {};
	if (length(dom)) cond.domain = uniq(dom);
	if (length(suf)) cond.domain_suffix = uniq(suf);
	if (length(kw)) cond.domain_keyword = uniq(kw);
	return cond;
}

function make_ref_resolver(cfg, ob, W) {
	let direct_act = { kind: 'route', tag: 'direct' };
	let reject_act = { kind: 'reject' };
	let sec_by_id = {};
	for (let i = 0; i < length(cfg.sections || []); i++)
		sec_by_id[cfg.sections[i].id] = cfg.sections[i];
	let resolve_ref = null;
	resolve_ref = function(ref, ctxname, visited) {
		if (ref == 'block' || ob.blocks[ref])
			return reject_act;
		if (ref == null || ref == '' || ref == 'direct')
			return direct_act;
		if (substr(ref, 0, 6) == 'iface:') {
			let dev = substr(ref, 6);
			if (!is_valid_ifname(dev)) {
				if (W)
					push(W, ctxname + ': invalid interface reference "' + ref + '", using direct');
				return direct_act;
			}
			if (!ob.tags[ref]) {
				let itag = 'iface_' + sanitize_tag_part(dev);
				let base_itag = itag;
				let ic = 1;
				while (ob.tags[itag] || itag == 'direct') {
					ic++;
					itag = base_itag + '_' + ic;
				}
				push(ob.outbounds, { type: 'direct', tag: itag, bind_interface: dev });
				ob.tags[ref] = itag;
			}
			return { kind: 'route', tag: ob.tags[ref] };
		}
		if (ob.tags[ref])
			return { kind: 'route', tag: ob.tags[ref] };
		if (sec_by_id[ref]) {
			let seen = visited || {};
			if (seen[ref]) {
				if (W)
					push(W, ctxname + ': section reference cycle on "' + ref + '", using direct');
				return direct_act;
			}
			let next_seen = merge(seen, {});
			next_seen[ref] = true;
			return resolve_ref(sec_by_id[ref].outbound_ref, ctxname, next_seen);
		}
		if (W)
			push(W, ctxname + ': outbound_ref "' + ref + '" not found/disabled, using direct');
		return direct_act;
	};
	return resolve_ref;
}

function nft_ports(list) {
	let r = normalize_ports_spec(list);
	let parts = [];
	for (let i = 0; i < length(r.ports); i++)
		push(parts, '' + r.ports[i]);
	for (let i = 0; i < length(r.port_ranges); i++)
		push(parts, replace(r.port_ranges[i], ':', '-'));
	return parts;
}

function split_family(list) {
	let v4 = [], v6 = [];
	for (let i = 0; i < length(list); i++) {
		if (index(list[i], ':') >= 0)
			push(v6, list[i]);
		else
			push(v4, list[i]);
	}
	return { v4: v4, v6: v6 };
}

function compute_schedule_plan(cfg, ctx, effective_scope, W) {
	let is_true_selective = (effective_scope == 'selective_fakeip' || effective_scope == 'selective_realip_nftset');
	let clock = (ctx && type(ctx.clock) == 'object') ? ctx.clock : get_router_clock();
	let list = (cfg && type(cfg.schedule_rules) == 'array') ? cfg.schedule_rules : [];
	let fast_nft_rules = [];
	let sb_rules = [];
	let sched_block_raw = [];
	let no_direct_clients = {};
	let sb_sig_parts = [];
	let nft_sig_parts = [];
	let status_by_id = {};
	for (let i = 0; i < length(list); i++) {
		let r = list[i];
		if (!r || !r.id)
			continue;
		let ev = eval_schedule_rule(r, clock);
		let raw_cl = as_list(r.clients);
		let scope = (r.scope == 'sections') ? 'sections' : 'all_proxy';
		let action = (r.action == 'direct') ? 'direct' : 'block';
		let fast_nft = is_true_selective && scope == 'all_proxy' && length(raw_cl) > 0 && action == 'block';
		status_by_id[r.id] = {
			enabled: ev.enabled,
			in_window: ev.in_window,
			active: ev.active,
			state: ev.state,
			fast_nft: fast_nft
		};
		if (!ev.active)
			continue;
		let cl = length(raw_cl) ? sort(expand_clients(raw_cl, ctx, W)) : [];
		if (length(raw_cl) > 0 && length(cl) == 0) {
			if (W)
				push(W, 'schedule_rule ' + r.id + ': no client IPs resolved, rule deferred');
			continue;
		}
		if (length(raw_cl) > 0 && (action == 'block' || scope == 'sections')) {
			for (let k = 0; k < length(cl); k++)
				no_direct_clients[cl[k]] = true;
		}
		if (fast_nft) {
			push(fast_nft_rules, { rule: r, clients: cl });
			for (let k = 0; k < length(cl); k++)
				push(sched_block_raw, cl[k]);
			push(nft_sig_parts, r.id + '=' + join(',', cl));
		} else {
			let sec_part = (scope == 'sections') ? join(',', sort(as_list(r.sections))) : '';
			push(sb_rules, { rule: r, clients: cl, has_clients: length(raw_cl) > 0 });
			push(sb_sig_parts, r.id + ':' + scope + ':' + sec_part + ':' + action + '=' + (length(cl) ? join(',', cl) : 'ALL'));
		}
	}
	let sb_sig = join(';', sb_sig_parts);
	let nft_sig = join(';', nft_sig_parts);
	let active_sig = sb_sig + '||' + nft_sig;
	let sched_block = split_family(sort(uniq(sched_block_raw)));
	return {
		clock: clock,
		is_true_selective: is_true_selective,
		fast_nft_rules: fast_nft_rules,
		sb_rules: sb_rules,
		sched_block: sched_block,
		no_direct_clients: no_direct_clients,
		sb_sig: sb_sig,
		nft_sig: nft_sig,
		active_sig: active_sig,
		status_by_id: status_by_id
	};
}

function analyze_selective_scope(cfg, ctx, ob, fakeip, v6, W) {
	let g = cfg.global || {};
	let low = ctx.low_ram == true;
	let skip_dnsmasq = is_on(g.skip_dnsmasq, false);
	let raw_scope = (g.intercept_scope == 'all') ? 'all' : 'selective';
	let cidr_cap = low ? 8192 : 65536;
	let dom_budget = low ? 2000 : 8000;
	let resolve_ref = make_ref_resolver(cfg, ob, null);
	let direct_act = { kind: 'route', tag: 'direct' };
	let reject_act = { kind: 'reject' };

	let full_clients_raw = [];
	let exclude_subs_raw = [];
	let cidr_v4 = [], cidr_v6 = [];
	let cidr_seen = {};
	let cidr_total = 0;
	let cidr_capped = false;
	let push_cidr = function(c) {
		if (!is_valid_cidr(c) || cidr_seen[c])
			return;
		if (cidr_total >= cidr_cap) {
			cidr_capped = true;
			return;
		}
		cidr_seen[c] = true;
		cidr_total++;
		if (index(c, ':') >= 0)
			push(cidr_v6, c);
		else
			push(cidr_v4, c);
	};
	let merge_rs_cidrs = function(tag) {
		if (cidr_capped)
			return;
		let info = rs_info(ctx, tag);
		let ex = rs_extract_from_path(tag, info.path, info.format, ctx, 'cidrs', cidr_cap);
		if (ex.capped)
			cidr_capped = true;
		for (let i = 0; i < length(ex.v4); i++)
			push_cidr(ex.v4[i]);
		for (let i = 0; i < length(ex.v6); i++)
			push_cidr(ex.v6[i]);
	};

	// Full-proxy / block clients from client_policies
	for (let i = 0; i < length(cfg.client_policies || []); i++) {
		let p = cfg.client_policies[i];
		if (!p || !p.mode)
			continue;
		if (p.mode == 'outbound' || p.mode == 'proxy' || p.mode == 'section' || p.mode == 'block') {
			let cl = expand_clients([p.target], ctx, null);
			for (let k = 0; k < length(cl); k++)
				push(full_clients_raw, cl[k]);
		}
	}

	let has_unscoped_catchall = false;
	let offending_sections = [];
	let proxy_port_triggers = [];
	let realip_dom_tokens = [];
	let realip_dom_token_secs = {};
	let realip_dom_sets = [];
	let set_meta = {};
	let realip_exclude_tokens = [];
	let custom_rs_names = {};
	for (let i = 0; i < length(cfg.custom_rulesets || []); i++) {
		let cr = cfg.custom_rulesets[i];
		if (cr && cr.id)
			custom_rs_names[cr.id] = cr.name || cr.id;
	}
	let register_dom_set = function(tag, kind, title, sec_name) {
		if (!tag || KNOWN_IP_RS_TAGS[tag] || substr(tag, 0, 9) == 'gd_geoip_' || substr(tag, 0, 11) == 'gd_rugeoip_')
			return;
		push(realip_dom_sets, tag);
		if (!set_meta[tag]) {
			set_meta[tag] = { kind: kind, tag: tag, title: title || tag, section_names: [] };
		}
		if (sec_name) {
			let sn = set_meta[tag].section_names;
			let dup = false;
			for (let j = 0; j < length(sn); j++) {
				if (sn[j] == sec_name) { dup = true; break; }
			}
			if (!dup)
				push(sn, sec_name);
		}
	};

	// Proxied / reject port_rules
	let prs = sort(filter(cfg.port_rules || [], function(r) { return is_on(r.enabled, true); }), by_priority);
	for (let i = 0; i < length(prs); i++) {
		let r = prs[i];
		let act = (r.action == 'direct') ? direct_act : ((r.action == 'reject') ? reject_act : resolve_ref(r.outbound_ref, 'port_rule ' + r.id));
		if (act.kind == 'route' && act.tag == 'direct')
			continue;
		let ports = nft_ports(r.ports);
		if (!length(ports))
			continue;
		let proto = (r.proto == 'tcp' || r.proto == 'udp') ? r.proto : '{ tcp, udp }';
		let pfield = (r.direction == 'src') ? 'sport' : 'dport';
		push(proxy_port_triggers, {
			proto: proto,
			pfield: pfield,
			ports: ports,
			clients: split_family(expand_clients(r.clients, ctx, null)),
			want_clients: length(as_list(r.clients)) > 0,
			dst_cidrs: split_family(as_list(r.dst_cidrs)),
			want_dst: length(as_list(r.dst_cidrs)) > 0
		});
	}

	// Collect sections targeted by active blocking schedule_rules (even if section is disabled or direct)
	let sched_block_secs = {};
	let sched_block_client_scoped = {};
	let clock_now = (ctx && type(ctx.clock) == 'object') ? ctx.clock : get_router_clock();
	for (let i = 0; i < length(cfg.schedule_rules || []); i++) {
		let sr = cfg.schedule_rules[i];
		if (!sr || sr.scope != 'sections' || sr.action == 'direct')
			continue;
		let ev = eval_schedule_rule(sr, clock_now);
		if (!ev.active)
			continue;
		let has_cl = length(as_list(sr.clients)) > 0;
		let sids = as_list(sr.sections);
		for (let k = 0; k < length(sids); k++) {
			sched_block_secs[sids[k]] = true;
			if (has_cl)
				sched_block_client_scoped[sids[k]] = true;
		}
	}

	// Enabled sections + sections actively blocked by schedule_rules
	let secs = sort(filter(cfg.sections || [], function(s) { return s && (is_on(s.enabled, true) || sched_block_secs[s.id] == true); }), by_priority);
	for (let i = 0; i < length(secs); i++) {
		let s = secs[i];
		let sec_en = is_on(s.enabled, true);
		let forced_sched_block = (sched_block_secs[s.id] == true);
		let target_ref = (s.balancer_ref && s.balancer_ref != '') ? s.balancer_ref : s.outbound_ref;
		let act = resolve_ref(target_ref, 'section ' + s.id);
		let is_proxied = sec_en && (act.kind == 'route' && act.tag != 'direct');
		let is_reject = (sec_en && act.kind == 'reject') || forced_sched_block;
		let is_direct = sec_en && !forced_sched_block && (act.kind == 'route' && act.tag == 'direct');
		let ex_sub = sec_en ? as_list(s.exclude_subnets) : [];
		for (let k = 0; k < length(ex_sub); k++) {
			if (!cidr_seen[ex_sub[k]])
				push(exclude_subs_raw, ex_sub[k]);
		}
		let ex_dom = sec_en ? normalize_domains_list(as_list(s.exclude_domains)) : [];
		for (let k = 0; k < length(ex_dom); k++)
			push(realip_exclude_tokens, ex_dom[k]);
		let ex_cl = expand_clients(s.exclude_clients, ctx, null);
		let src_cl = expand_clients(s.source_ips, ctx, null);
		let full_cl = sec_en ? expand_clients(s.full_route_clients, ctx, null) : [];
		let src_ports = nft_ports(s.source_ports);
		let protos = as_list(s.protocols);
		let has_client_scope = (length(src_cl) > 0 || length(ex_cl) > 0 || sched_block_client_scoped[s.id] == true);

		if (is_proxied || is_reject) {
			if (length(full_cl)) {
				for (let k = 0; k < length(full_cl); k++) {
					let excluded = false;
					for (let q = 0; q < length(ex_cl); q++) {
						if (ex_cl[q] == full_cl[k]) {
							excluded = true;
							break;
						}
					}
					if (!excluded)
						push(full_clients_raw, full_cl[k]);
				}
			}
		}

		let has_dest = false;
		// Catalog rulesets
		for (let k = 0; k < length(s.rulesets || []); k++) {
			let item = ctx.catalog[s.rulesets[k]];
			if (!item)
				continue;
			has_dest = true;
			let tag = rs_tag_catalog(item.id);
			let a = act;
			if (item.default_action == 'reject')
				a = reject_act;
			else if (item.default_action == 'direct')
				a = direct_act;
			let rs_proxied = (a.kind == 'route' && a.tag != 'direct');
			let rs_reject = (a.kind == 'reject');
			if (rs_proxied || rs_reject) {
				if (ruleset_has_ip(tag, ctx))
					merge_rs_cidrs(tag);
				if (rs_proxied || (rs_reject && has_client_scope))
					register_dom_set(tag, 'catalog', item.title || item.id, s.name || s.id);
			}
		}
		// Custom rulesets
		for (let k = 0; k < length(s.custom_rulesets || []); k++) {
			has_dest = true;
			let cid = s.custom_rulesets[k];
			let tag = rs_tag_custom(cid);
			if (is_proxied || is_reject) {
				if (ruleset_has_ip(tag, ctx))
					merge_rs_cidrs(tag);
				if (is_proxied || (is_reject && has_client_scope))
					register_dom_set(tag, 'custom', custom_rs_names[cid] || cid, s.name || s.id);
			}
		}
		// Geo domains
		for (let k = 0; k < length(s.geo_domains || []); k++) {
			let gt = parse_geo_token(s.geo_domains[k], 'geosite');
			if (!gt)
				continue;
			has_dest = true;
			if (is_proxied || (is_reject && has_client_scope))
				register_dom_set(gt.rs_tag, 'geo', gt.raw || (gt.file + ':' + gt.tag), s.name || s.id);
		}
		// Geo IPs
		for (let k = 0; k < length(s.geo_ips || []); k++) {
			let gt = parse_geo_token(s.geo_ips[k], 'geoip');
			if (!gt)
				continue;
			has_dest = true;
			if (is_proxied || is_reject)
				merge_rs_cidrs(gt.rs_tag);
		}
		// Inline domains
		let dom = normalize_domains_list(as_list(s.domains));
		if (length(dom)) {
			has_dest = true;
			if (is_proxied || (is_reject && has_client_scope)) {
				for (let k = 0; k < length(dom); k++) {
					push(realip_dom_tokens, dom[k]);
					if (!realip_dom_token_secs[dom[k]])
						realip_dom_token_secs[dom[k]] = s.name || s.id;
				}
			} else if (is_direct) {
				for (let k = 0; k < length(dom); k++)
					push(realip_exclude_tokens, dom[k]);
			}
		}
		// Inline subnets
		let sub = as_list(s.subnets);
		if (length(sub)) {
			has_dest = true;
			if (is_proxied || is_reject) {
				for (let k = 0; k < length(sub); k++)
					push_cidr(sub[k]);
			}
		}
		// Section ports
		let sp_nft = nft_ports(s.ports);
		if (length(sp_nft)) {
			has_dest = true;
			if (is_proxied || is_reject) {
				let proto_val = (s.network == 'tcp' || s.network == 'udp') ? s.network : ((s.port_proto == 'tcp' || s.port_proto == 'udp') ? s.port_proto : '{ tcp, udp }');
				push(proxy_port_triggers, {
					proto: proto_val,
					pfield: 'dport',
					ports: sp_nft,
					clients: split_family(src_cl),
					want_clients: length(as_list(s.source_ips)) > 0,
					dst_cidrs: { v4: [], v6: [] },
					want_dst: false
				});
			}
		}
		// Catch-all section (no destination matchers)
		let has_catch_scope = (length(src_cl) > 0 || length(src_ports) > 0 || s.network == 'tcp' || s.network == 'udp' || s.network == 'tcp,udp' || length(protos) > 0);
		if (!has_dest && has_catch_scope && (is_proxied || is_reject)) {
			if (length(src_cl) > 0) {
				for (let k = 0; k < length(src_cl); k++)
					push(full_clients_raw, src_cl[k]);
			} else if (length(src_ports) > 0 && length(protos) == 0) {
				let proto_val = (s.network == 'tcp' || s.network == 'udp') ? s.network : '{ tcp, udp }';
				push(proxy_port_triggers, {
					proto: proto_val,
					pfield: 'sport',
					ports: src_ports,
					clients: { v4: [], v6: [] },
					want_clients: false,
					dst_cidrs: { v4: [], v6: [] },
					want_dst: false
				});
			} else {
				has_unscoped_catchall = true;
				let why_ca = length(protos) > 0
					? ('протоколы ' + join(', ', protos) + ' без фильтра доменов/подсетей/клиентов')
					: ('сетевой фильтр (' + (s.network || 'any') + ') без доменов/подсетей/клиентов');
				push(offending_sections, { id: s.id, name: s.name || s.id, reason: why_ca });
			}
		}
	}

	if (cidr_capped && W)
		push(W, 'selective_fastpath: @proxy_cidrs достигло лимита ' + cidr_cap + ' записей — часть подсетей обрезана');

	let full_proxy_clients = split_family(sort(uniq(full_clients_raw)));
	let proxy_cidrs = { v4: cidr_v4, v6: cidr_v6 };
	let exclude_subnets = split_family(sort(uniq(exclude_subs_raw)));
	let bypass_ru = null;
	let nftset_domains = [];
	let nftset_exclude_domains = [];
	let effective_scope = 'all';
	let diag_full = (ctx && ctx.diag_full == true);
	let reason_code = '';
	let reason_title = '';
	let reason_detail = '';
	let domains_counted = 0;
	let offending_sources = [];
	let per_source = [];
	let ru_bypass_diag = {
		attempted: false,
		active: false,
		exclude_ru_default: is_on(g.exclude_ru_default, true),
		low_ram: low,
		cidrs_v4: 0,
		source: '',
		skip_reason: '',
		skip_detail: ''
	};

	if (raw_scope == 'all') {
		effective_scope = 'all';
		reason_code = 'explicit_all';
		reason_title = 'Выбран полный перехват';
		reason_detail = 'В настройках указан режим intercept_scope=all: весь трафик проходит через sing-box с полным TLS SNI sniff.';
	} else if (fakeip) {
		if (has_unscoped_catchall) {
			effective_scope = 'all_fallback';
			reason_code = 'unscoped_catchall';
			let snames = map(offending_sections, function(x) { return x.name; });
			reason_title = 'Обнаружена глобальная catch-all секция';
			reason_detail = 'Секции без фильтра назначения/клиентов требуют полного перехвата: ' + join(', ', snames);
			if (W)
				push(W, 'selective_fastpath: обнаружена глобальная catch-all секция без фильтров назначения/клиентов (' + join(', ', snames) + ') — переключение в all_fallback');
		} else {
			effective_scope = 'selective_fakeip';
			reason_code = 'ok_fakeip';
			reason_title = 'Активен Selective Fast Path (FakeIP)';
			reason_detail = 'Проксируемые домены получают FakeIP-адреса и уходят в sing-box, а прямой трафик идёт напрямую через ядро.';
		}
	} else {
		// selective + realip
		let reason = '';
		if (skip_dnsmasq) {
			reason_code = 'skip_dnsmasq';
			reason_title = 'Отключена интеграция с dnsmasq (skip_dnsmasq=1)';
			reason = 'включена опция skip_dnsmasq=1 (truba-proxy не записывает nftset в dnsmasq)';
			reason_detail = 'В режиме Real-IP для Selective Fast Path требуется запись правил nftset в dnsmasq. Сейчас активна опция «Не менять настройки DNS роутера».';
		} else if (!ctx.has_dnsmasq_nftset) {
			reason_code = 'no_dnsmasq_nftset';
			reason_title = 'dnsmasq собран без поддержки nftset';
			reason = 'dnsmasq не поддерживает nftset (установите dnsmasq-full)';
			reason_detail = 'Установленный dnsmasq не содержит флаг nftset в compile-time options. Для Selective Real-IP нужен пакет dnsmasq-full.';
		} else if (has_unscoped_catchall) {
			let snames = map(offending_sections, function(x) { return x.name; });
			reason_code = 'unscoped_catchall';
			reason_title = 'Обнаружена глобальная catch-all секция';
			reason = 'глобальная catch-all секция без фильтров назначения/клиентов (' + join(', ', snames) + ')';
			reason_detail = 'Секции без фильтра доменов/подсетей/клиентов (' + join(', ', snames) + ') не позволяют выделить узкий набор IP для выборочного перехвата.';
		}

		let fp_doms = normalize_domains_list(as_list(g.dns_force_proxy_domains));
		for (let i = 0; i < length(fp_doms); i++) {
			push(realip_dom_tokens, fp_doms[i]);
			if (!realip_dom_token_secs[fp_doms[i]])
				realip_dom_token_secs[fp_doms[i]] = 'DNS: принудительно через прокси';
		}

		let dom_seen = {};
		let dom_list = [];
		let dom_unsupported = false;
		let dom_over_budget = false;
		let dom_failed = false;
		let dom_missing = false;

		if (reason == '' || diag_full) {
			let inline_cnt = 0;
			let inline_kw_sample = '';
			let inline_kw_sec = '';
			let inline_over = false;
			for (let i = 0; i < length(realip_dom_tokens); i++) {
				let tok = realip_dom_tokens[i];
				if (substr(tok, 0, 8) == 'keyword:') {
					dom_unsupported = true;
					if (inline_kw_sample == '') {
						inline_kw_sample = tok;
						inline_kw_sec = realip_dom_token_secs[tok] || 'Встроенные домены';
					}
					if (!diag_full)
						break;
					continue;
				}
				let cd = clean_nftset_domain(tok);
				if (cd && !dom_seen[cd]) {
					dom_seen[cd] = true;
					inline_cnt++;
					push(dom_list, cd);
					if (length(dom_list) > dom_budget) {
						dom_over_budget = true;
						inline_over = true;
						if (!diag_full)
							break;
					}
				}
			}
			if (inline_cnt > 0 || inline_kw_sample != '') {
				let in_entry = {
					kind: 'inline',
					tag: 'inline_domains',
					title: 'Встроенные домены секций / DNS',
					section_names: inline_kw_sec != '' ? [inline_kw_sec] : [],
					domains: inline_cnt,
					over_cap: inline_over,
					has_unsupported: inline_kw_sample != '',
					unsupported_field: inline_kw_sample != '' ? 'domain_keyword' : '',
					unsupported_sample: inline_kw_sample,
					failed: false,
					missing: false,
					error: ''
				};
				push(per_source, in_entry);
				if (inline_kw_sample != '') {
					push(offending_sources, {
						tag: 'inline_domains',
						title: in_entry.title,
						section_names: in_entry.section_names,
						issue: 'unsupported_matcher',
						domains: inline_cnt,
						detail: 'domain_keyword: ' + inline_kw_sample
					});
				} else if (inline_over) {
					push(offending_sources, {
						tag: 'inline_domains',
						title: in_entry.title,
						section_names: in_entry.section_names,
						issue: 'over_cap',
						domains: inline_cnt,
						detail: 'Встроенные домены превысили лимит ' + dom_budget
					});
				}
			}
			let uniq_sets = uniq(realip_dom_sets);
			for (let i = 0; i < length(uniq_sets); i++) {
				if (!diag_full && (dom_unsupported || dom_over_budget || dom_failed || dom_missing))
					break;
				if (diag_full && length(per_source) >= 40)
					break;
				let tag = uniq_sets[i];
				let meta = set_meta[tag] || { kind: 'catalog', tag: tag, title: tag, section_names: [] };
				let info = rs_info(ctx, tag);
				let ex = rs_extract_from_path(tag, info.path, info.format, ctx, 'domains', dom_budget + 1);
				let src_over = (ex.over_cap == true);
				let added_from_src = 0;
				if (!ex.failed && !ex.missing && !ex.has_unsupported && !ex.over_cap) {
					for (let k = 0; k < length(ex.domains); k++) {
						let cd = ex.domains[k];
						if (!dom_seen[cd]) {
							dom_seen[cd] = true;
							added_from_src++;
							push(dom_list, cd);
							if (length(dom_list) > dom_budget) {
								dom_over_budget = true;
								src_over = true;
								if (!diag_full)
									break;
							}
						}
					}
				}
				if (ex.failed) dom_failed = true;
				else if (ex.missing) dom_missing = true;
				else if (ex.has_unsupported) dom_unsupported = true;
				else if (ex.over_cap) dom_over_budget = true;

				let src_count = (ex.count != null && ex.count > 0) ? int(ex.count) : length(ex.domains || []);
				push(per_source, {
					kind: meta.kind,
					tag: tag,
					title: meta.title,
					section_names: meta.section_names,
					domains: src_count,
					added_unique: added_from_src,
					over_cap: src_over,
					has_unsupported: ex.has_unsupported == true,
					unsupported_field: ex.unsupported_field || '',
					unsupported_sample: ex.unsupported_sample || '',
					failed: ex.failed == true,
					missing: ex.missing == true,
					error: ex.error || ''
				});
				if (ex.failed) {
					push(offending_sources, {
						tag: tag,
						title: meta.title,
						section_names: meta.section_names,
						issue: 'decompile_failed',
						domains: src_count,
						detail: ex.error || 'Не удалось распаковать .srs через sing-box rule-set decompile'
					});
				} else if (ex.missing) {
					push(offending_sources, {
						tag: tag,
						title: meta.title,
						section_names: meta.section_names,
						issue: 'missing',
						domains: 0,
						detail: 'Файл набора правил не найден на диске (' + info.path + ')'
					});
				} else if (ex.has_unsupported) {
					let fld = ex.unsupported_field || 'domain_keyword/domain_regex';
					let smp = ex.unsupported_sample ? (' («' + ex.unsupported_sample + '»)') : '';
					push(offending_sources, {
						tag: tag,
						title: meta.title,
						section_names: meta.section_names,
						issue: 'unsupported_matcher',
						domains: src_count,
						detail: 'Содержит ' + fld + smp + ', не поддерживается dnsmasq nftset'
					});
				} else if (src_over) {
					push(offending_sources, {
						tag: tag,
						title: meta.title,
						section_names: meta.section_names,
						issue: 'over_cap',
						domains: src_count,
						detail: ex.over_cap
							? ('Более ' + dom_budget + ' доменов в одном наборе')
							: ('Суммарно превышен лимит ' + dom_budget + ' доменов (добавил +' + added_from_src + ')')
					});
				}
			}
			domains_counted = length(dom_list);
			if (reason == '') {
				if (dom_failed) {
					reason_code = 'ruleset_decompile_failed';
					reason_title = 'Ошибка распаковки .srs набора правил';
					let first_f = offending_sources[0];
					reason = 'не удалось извлечь домены из ' + (first_f ? first_f.title : '.srs') + (first_f && first_f.detail ? (' (' + first_f.detail + ')') : '');
					reason_detail = 'Не удалось прочитать домены из бинарного rule-set через sing-box rule-set decompile: ' + reason + '.';
				} else if (dom_missing) {
					reason_code = 'ruleset_missing';
					reason_title = 'Отсутствует локальный файл списка правил (.srs)';
					let first_m = offending_sources[0];
					reason = 'не загружен файл набора правил ' + (first_m ? first_m.title : '');
					reason_detail = 'Один или несколько активных наборов правил ещё не загружены в /tmp/truba_proxy/rulesets: ' + (first_m ? first_m.title : '') + '.';
				} else if (dom_unsupported) {
					reason_code = 'unsupported_matchers';
					reason_title = 'Найдены правила domain_keyword / domain_regex';
					let names_u = [];
					for (let j = 0; j < length(offending_sources); j++) {
						if (offending_sources[j].issue == 'unsupported_matcher')
							push(names_u, offending_sources[j].title + ' (' + offending_sources[j].detail + ')');
					}
					reason = 'обнаружены правила domain_keyword/domain_regex, несовместимые с dnsmasq nftset';
					reason_detail = 'dnsmasq nftset работает только с точными доменами и суффиксами, но найдены regex/keyword-правила: ' + join('; ', names_u) + '.';
				} else if (dom_over_budget) {
					reason_code = 'domain_budget_exceeded';
					reason_title = 'Превышен лимит доменов для dnsmasq nftset (>' + dom_budget + ')';
					let names_o = [];
					for (let j = 0; j < length(offending_sources); j++) {
						if (offending_sources[j].issue == 'over_cap')
							push(names_o, offending_sources[j].title);
					}
					reason = 'превышен лимит доменов для dnsmasq nftset (>' + dom_budget + ')';
					reason_detail = 'Суммарно в активных прокси-секциях больше ' + dom_budget + ' доменов' + (low ? ' (лимит в режиме Low-RAM)' : '') + '. Превышение вызвали: ' + (length(names_o) ? join(', ', names_o) : 'совокупность списков') + '.';
				}
			}
		}

		if (reason == '') {
			effective_scope = 'selective_realip_nftset';
			reason_code = 'ok_realip_nftset';
			reason_title = 'Активен Selective Fast Path (Real-IP + dnsmasq nftset)';
			// Collect explicit direct/excluded domains for empty nftset=/excluded/ overrides
			let dd_all = concat(normalize_domains_list(as_list(g.direct_domains)), normalize_domains_list(as_list(g.dns_force_direct_domains)));
			for (let i = 0; i < length(dd_all); i++)
				push(realip_exclude_tokens, dd_all[i]);
			let ex_seen = {};
			let fp_clean = {};
			for (let i = 0; i < length(fp_doms); i++) {
				let cd = clean_nftset_domain(fp_doms[i]);
				if (cd)
					fp_clean[cd] = true;
			}
			for (let i = 0; i < length(realip_exclude_tokens); i++) {
				let cd = clean_nftset_domain(realip_exclude_tokens[i]);
				if (cd && !ex_seen[cd] && !fp_clean[cd]) {
					ex_seen[cd] = true;
					push(nftset_exclude_domains, cd);
				}
			}
			nftset_exclude_domains = sort(nftset_exclude_domains);
			let filtered_doms = [];
			for (let i = 0; i < length(dom_list); i++) {
				if (!ex_seen[dom_list[i]])
					push(filtered_doms, dom_list[i]);
			}
			nftset_domains = sort(filtered_doms);
			reason_detail = 'dnsmasq-full динамически добавляет IP для ' + length(nftset_domains) + ' проксируемых доменов (лимит ' + dom_budget + ') в @proxy_dyn4/6, прямой трафик идёт через ядро.';
		} else {
			if (!is_on(g.exclude_ru_default, true)) {
				ru_bypass_diag.skip_reason = 'exclude_ru_disabled';
				ru_bypass_diag.skip_detail = 'Опция «Исключать RU-домены по умолчанию» выключена в настройках.';
			} else if (low) {
				ru_bypass_diag.skip_reason = 'low_ram_mode';
				ru_bypass_diag.skip_detail = 'Включён режим Low-RAM: загрузка крупного RU GeoIP-сета в nftables отключена для экономии ОЗУ.';
			} else if (!ctx.core_profile) {
				ru_bypass_diag.attempted = true;
				bypass_ru = extract_ru_geoip_cidrs(cfg, ctx);
				if (bypass_ru && length(bypass_ru.v4) > 0) {
					ru_bypass_diag.active = true;
					ru_bypass_diag.cidrs_v4 = length(bypass_ru.v4);
					ru_bypass_diag.source = bypass_ru.source || '';
					ru_bypass_diag.skip_reason = 'ok';
					ru_bypass_diag.skip_detail = 'Загружено ' + length(bypass_ru.v4) + ' RU IPv4-префиксов из ' + (bypass_ru.source || 'GeoIP') + '.';
				} else {
					ru_bypass_diag.skip_reason = 'no_ru_geoip_asset';
					ru_bypass_diag.skip_detail = 'Не найден локальный файл RU GeoIP (geoip_RU.dat, geoip.dat или rf_geoip_ru_whitelist.srs) для обхода RU-подсетей на уровне ядра.';
				}
			}
			if (bypass_ru && length(bypass_ru.v4) > 0) {
				effective_scope = 'selective_realip_ru_bypass';
				if (W)
					push(W, 'selective_fastpath (realip): ' + reason + ' — включён режим RU GeoIP bypass; для полного выборочного ускорения рекомендуется dns_mode=fakeip или dnsmasq-full');
			} else {
				effective_scope = 'all_fallback';
				if (W)
					push(W, 'selective_fastpath (realip): ' + reason + ' — переключение в all_fallback; рекомендуется переключить dns_mode=fakeip');
			}
		}
	}

	let is_true_selective = (effective_scope == 'selective_fakeip' || effective_scope == 'selective_realip_nftset');
	let scope_diag = {
		requested_scope: raw_scope,
		effective_scope: effective_scope,
		dns_mode: fakeip ? 'fakeip' : 'realip',
		is_true_selective: is_true_selective,
		reason_code: reason_code,
		reason_title: reason_title,
		reason_detail: reason_detail,
		domain_budget: dom_budget,
		domains_counted: domains_counted,
		nftset_domains_count: length(nftset_domains),
		proxy_cidrs_v4: length(proxy_cidrs.v4),
		proxy_cidrs_v6: length(proxy_cidrs.v6),
		cidr_cap: cidr_cap,
		cidr_capped: cidr_capped,
		full_proxy_clients_count: length(full_proxy_clients.v4) + length(full_proxy_clients.v6),
		proxy_port_triggers_count: length(proxy_port_triggers),
		offending_sections: offending_sections,
		offending_sources: offending_sources,
		per_source: per_source,
		ru_bypass: ru_bypass_diag
	};
	return {
		raw_scope: raw_scope,
		effective_scope: effective_scope,
		is_true_selective: is_true_selective,
		scope_diag: scope_diag,
		full_proxy_clients: full_proxy_clients,
		proxy_cidrs: proxy_cidrs,
		exclude_subnets: exclude_subnets,
		bypass_ru: bypass_ru,
		proxy_port_triggers: proxy_port_triggers,
		nftset_domains: nftset_domains,
		nftset_exclude_domains: nftset_exclude_domains
	};
}

function populate_local_rs_map(cfg, ctx) {
	let g = (cfg && cfg.global) ? cfg.global : {};
	let persist_rs = resolve_persist_rs_dir(g);
	let persist_geo = resolve_persist_geo_dir(g);
	let custom_by_id = {};
	for (let i = 0; i < length(cfg.custom_rulesets || []); i++) {
		let cr = cfg.custom_rulesets[i];
		if (cr && cr.id) custom_by_id[cr.id] = cr;
	}
	let map = {};
	let probe_tag = function(tag, custom_id) {
		if (!tag || map[tag])
			return;
		let candidates = [
			{ path: RS_DIR + '/' + tag + '.srs', format: 'binary' },
			{ path: RS_DIR + '/' + tag + '.json', format: 'source' }
		];
		if (persist_rs && persist_rs != RS_DIR) {
			push(candidates, { path: persist_rs + '/' + tag + '.srs', format: 'binary' });
			push(candidates, { path: persist_rs + '/' + tag + '.json', format: 'source' });
		}
		let cr = custom_id ? custom_by_id[custom_id] : null;
		if (cr && cr.type == 'local_srs' && cr.local_path && cr.local_path != '') {
			let lp = cr.local_path;
			push(candidates, { path: lp, format: local_format(lp, cr.format) });
			if (persist_geo && substr(lp, 0, length(RAM_GEO_DIR) + 1) == (RAM_GEO_DIR + '/')) {
				let alt = persist_geo + '/' + substr(lp, length(RAM_GEO_DIR) + 1);
				push(candidates, { path: alt, format: local_format(alt, cr.format) });
			}
		}
		for (let i = 0; i < length(candidates); i++) {
			let c = candidates[i];
			if (fs.access(c.path, 'r')) {
				if (c.format == 'source' || is_srs(c.path)) {
					map[tag] = c;
					return;
				}
			}
		}
	};
	let used = used_ruleset_tags(cfg, ctx);
	for (let tag in keys(used))
		probe_tag(tag, used[tag].kind == 'custom' ? used[tag].id : null);
	ctx.rs = map;
	return map;
}

function diagnose_scope(cfg, ctx) {
	let g = (cfg && cfg.global) ? cfg.global : {};
	let W = [];
	let E = [];
	ctx.diag_full = true;
	populate_local_rs_map(cfg, ctx);
	let ob = build_outbounds(cfg, ctx, W, E);
	let ipv6 = g.ipv6_mode || 'prefer_v4';
	let v6_effective = (ipv6 != 'disable') && (ctx.ipv6_available != false);
	let fakeip = (g.dns_mode || 'fakeip') == 'fakeip';
	let mode = g.intercept_mode || 'tproxy';
	if (ctx.low_ram && mode != 'tproxy')
		mode = 'tproxy';
	let sel = analyze_selective_scope(cfg, ctx, ob, fakeip, v6_effective, W);
	return {
		sel: sel,
		scope_diag: sel.scope_diag,
		fakeip: fakeip,
		v6_effective: v6_effective,
		mode: mode,
		low_ram: ctx.low_ram == true,
		warnings: W,
		errors: E
	};
}

function build_route_rules(cfg, ctx, ob, W, E, rs_used, sched_plan) {
	let g = cfg.global;
	let rules = [];
	let dns_proxy_domains = [];
	let dns_proxy_sets = [];
	let dns_direct_domains = [];
	let dns_direct_sets = [];
	let dns_reject_domains = [];
	let dns_reject_sets = [];
	let dns_sched_reject_domains = [];
	let dns_sched_reject_sets = [];
	let direct_act = { kind: 'route', tag: 'direct' };
	let reject_act = { kind: 'reject' };
	let sec_by_id = {};
	for (let i = 0; i < length(cfg.sections); i++)
		sec_by_id[cfg.sections[i].id] = cfg.sections[i];
	let resolve_ref = make_ref_resolver(cfg, ob, W);
	let resolve_ref_quiet = make_ref_resolver(cfg, ob, null);

	// 0. protocol sniffing + DNS hijack
	push(rules, { action: 'sniff' });
	push(rules, { protocol: 'dns', action: 'hijack-dns' });
	// 1. safety guards
	let router_cidrs = [];
	for (let i = 0; i < length(ctx.lan.ips); i++)
		push(router_cidrs, host_cidr(ctx.lan.ips[i]));
	if (length(router_cidrs))
		push(rules, { ip_cidr: router_cidrs, port: MGMT_PORTS, action: 'route', outbound: 'direct' });
	push(rules, { ip_is_private: true, action: 'route', outbound: 'direct' });
	push(rules, { ip_cidr: ['224.0.0.0/4', '169.254.0.0/16', 'ff00::/8', 'fe80::/10'], action: 'route', outbound: 'direct' });

	// 1b. active proxy access schedule rules (sing-box enforced, BEFORE client_policies & sections)
	let sb_scheds = (sched_plan && type(sched_plan.sb_rules) == 'array') ? sched_plan.sb_rules : [];
	if (length(sb_scheds) > 0) {
		let emit_sec_sched = function(s, cl_cond, sr_act, for_dns_reject, is_all_proxy, for_dns_proxy) {
			let rsets = [];
			let dns_rsets = [];
			for (let k = 0; k < length(s.rulesets || []); k++) {
				let item = ctx.catalog[s.rulesets[k]];
				if (!item)
					continue;
				if (item.default_action == 'direct')
					continue;
				if (is_all_proxy && item.default_action == 'reject')
					continue;
				let tag = rs_tag_catalog(item.id);
				rs_used[tag] = true;
				push(rsets, tag);
				push(dns_rsets, tag);
			}
			for (let k = 0; k < length(s.custom_rulesets || []); k++) {
				let tag = rs_tag_custom(s.custom_rulesets[k]);
				rs_used[tag] = true;
				push(rsets, tag);
				push(dns_rsets, tag);
			}
			for (let k = 0; k < length(s.geo_domains || []); k++) {
				let gt = parse_geo_token(s.geo_domains[k], 'geosite');
				if (!gt)
					continue;
				rs_used[gt.rs_tag] = true;
				push(rsets, gt.rs_tag);
				push(dns_rsets, gt.rs_tag);
			}
			for (let k = 0; k < length(s.geo_ips || []); k++) {
				let gt = parse_geo_token(s.geo_ips[k], 'geoip');
				if (!gt)
					continue;
				rs_used[gt.rs_tag] = true;
				push(rsets, gt.rs_tag);
			}
			let emitted = false;
			if (length(rsets)) {
				push(rules, with_action(merge(cl_cond, { rule_set: uniq(rsets) }), sr_act));
				emitted = true;
				if (for_dns_reject) {
					for (let k = 0; k < length(dns_rsets); k++)
						push(dns_sched_reject_sets, dns_rsets[k]);
				} else if (for_dns_proxy) {
					for (let k = 0; k < length(dns_rsets); k++)
						push(sets_proxy, dns_rsets[k]);
				}
			}
			let dom = normalize_domains_list(as_list(s.domains));
			if (length(dom)) {
				let dm = split_domain_matchers(dom);
				if (length(keys(dm))) {
					push(rules, with_action(merge(cl_cond, dm), sr_act));
					emitted = true;
				}
				if (for_dns_reject) {
					for (let k = 0; k < length(dom); k++)
						push(dns_sched_reject_domains, dom[k]);
				} else if (for_dns_proxy) {
					for (let k = 0; k < length(dom); k++)
						push(dns_proxy_domains, dom[k]);
				}
			}
			let sub = as_list(s.subnets);
			if (length(sub)) {
				push(rules, with_action(merge(cl_cond, { ip_cidr: sub }), sr_act));
				emitted = true;
			}
			let sp = port_fields(s.ports);
			if (length(keys(sp))) {
				if (s.port_proto == 'tcp' || s.port_proto == 'udp')
					sp.network = s.port_proto;
				else if (s.network == 'tcp' || s.network == 'udp')
					sp.network = s.network;
				push(rules, with_action(merge(cl_cond, sp), sr_act));
				emitted = true;
			}
			if (!emitted) {
				// Scoped or catch-all section without dest matchers
				let sc = merge(cl_cond, {});
				let sec_src = expand_clients(s.source_ips, ctx, null);
				if (!length(keys(cl_cond)) && length(sec_src))
					sc.source_ip_cidr = sec_src;
				let src_pf = port_fields(s.source_ports);
				if (src_pf.port) sc.source_port = src_pf.port;
				if (src_pf.port_range) sc.source_port_range = src_pf.port_range;
				if (s.network == 'tcp' || s.network == 'udp')
					sc.network = s.network;
				else if (s.network == 'tcp,udp')
					sc.network = ['tcp', 'udp'];
				let protos = as_list(s.protocols);
				if (length(protos))
					sc.protocol = protos;
				if (length(keys(sc)))
					push(rules, with_action(sc, sr_act));
			}
		};
		// Pre-collect full-proxy policy clients (client_policies + section.full_route_clients) for all_proxy schedules
		let full_proxy_policy_clients = [];
		for (let i = 0; i < length(cfg.client_policies || []); i++) {
			let p = cfg.client_policies[i];
			if (p && (p.mode == 'outbound' || p.mode == 'proxy' || p.mode == 'section')) {
				let cl = expand_clients([p.target], ctx, null);
				for (let k = 0; k < length(cl); k++)
					push(full_proxy_policy_clients, cl[k]);
			}
		}
		for (let i = 0; i < length(cfg.sections || []); i++) {
			let s = cfg.sections[i];
			if (!s || !is_on(s.enabled, true))
				continue;
			let tref = (s.balancer_ref && s.balancer_ref != '') ? s.balancer_ref : s.outbound_ref;
			let sact = resolve_ref_quiet(tref, 'section ' + s.id);
			if (sact.kind == 'route' && sact.tag != 'direct') {
				let fcl = expand_clients(s.full_route_clients, ctx, null);
				for (let k = 0; k < length(fcl); k++)
					push(full_proxy_policy_clients, fcl[k]);
			}
		}
		full_proxy_policy_clients = uniq(full_proxy_policy_clients);

		for (let si = 0; si < length(sb_scheds); si++) {
			let item = sb_scheds[si];
			let sr = item.rule;
			let sr_act = (sr.action == 'direct') ? direct_act : reject_act;
			let cl_cond = item.has_clients ? { source_ip_cidr: item.clients } : {};
			let for_dns_reject = (sr.action != 'direct' && !item.has_clients);
			let for_dns_proxy = (sr.action != 'direct' && item.has_clients);
			if (sr.scope == 'sections') {
				let sids = as_list(sr.sections);
				for (let k = 0; k < length(sids); k++) {
					let sec = sec_by_id[sids[k]];
					if (!sec) {
						push(W, 'schedule_rule ' + sr.id + ': section "' + sids[k] + '" not found');
						continue;
					}
					emit_sec_sched(sec, cl_cond, sr_act, for_dns_reject, false, for_dns_proxy);
				}
			} else {
				// scope == 'all_proxy': match all enabled proxied sections + force_proxy domains + proxied port_rules + full-proxy client policies
				for (let k = 0; k < length(cfg.sections || []); k++) {
					let s = cfg.sections[k];
					if (!s || !is_on(s.enabled, true))
						continue;
					let tref = (s.balancer_ref && s.balancer_ref != '') ? s.balancer_ref : s.outbound_ref;
					let sact = resolve_ref_quiet(tref, 'section ' + s.id);
					if (sact.kind == 'route' && sact.tag != 'direct')
						emit_sec_sched(s, cl_cond, sr_act, for_dns_reject, true, false);
				}
				let fp_doms = normalize_domains_list(as_list(g.dns_force_proxy_domains));
				if (length(fp_doms)) {
					let fpm = split_domain_matchers(fp_doms);
					if (length(keys(fpm)))
						push(rules, with_action(merge(cl_cond, fpm), sr_act));
					if (for_dns_reject) {
						for (let k = 0; k < length(fp_doms); k++)
							push(dns_sched_reject_domains, fp_doms[k]);
					}
				}
				let p_rules = filter(cfg.port_rules || [], function(r) { return is_on(r.enabled, true); });
				for (let k = 0; k < length(p_rules); k++) {
					let pr = p_rules[k];
					let pact = (pr.action == 'direct') ? direct_act : ((pr.action == 'reject') ? reject_act : resolve_ref_quiet(pr.outbound_ref, 'port_rule ' + pr.id));
					if (!(pact.kind == 'route' && pact.tag != 'direct'))
						continue;
					let pf = port_fields(pr.ports);
					let pc = merge(cl_cond, {});
					if (pr.direction == 'src') {
						if (pf.port) pc.source_port = pf.port;
						if (pf.port_range) pc.source_port_range = pf.port_range;
					} else {
						if (pf.port) pc.port = pf.port;
						if (pf.port_range) pc.port_range = pf.port_range;
					}
					if (!pf.port && !pf.port_range)
						continue;
					if (pr.proto == 'tcp' || pr.proto == 'udp')
						pc.network = pr.proto;
					let dc = as_list(pr.dst_cidrs);
					if (length(dc))
						pc.ip_cidr = dc;
					push(rules, with_action(pc, sr_act));
				}
				if (length(full_proxy_policy_clients)) {
					if (!item.has_clients) {
						push(rules, with_action({ source_ip_cidr: full_proxy_policy_clients }, sr_act));
					} else {
						let matched_fp = [];
						for (let k = 0; k < length(item.clients); k++) {
							let c = item.clients[k];
							for (let q = 0; q < length(full_proxy_policy_clients); q++) {
								let fp = full_proxy_policy_clients[q];
								if (cidr_contains_cidr(fp, c)) {
									push(matched_fp, c);
								} else if (cidr_contains_cidr(c, fp)) {
									push(matched_fp, fp);
								}
							}
						}
						if (length(matched_fp))
							push(rules, with_action({ source_ip_cidr: uniq(matched_fp) }, sr_act));
					}
				}
			}
		}
	}
	// 2. client policies (outbound-based, with backward compatibility for legacy section/proxy modes)
	for (let i = 0; i < length(cfg.client_policies); i++) {
		let p = cfg.client_policies[i];
		if (p.mode == 'default' || !p.mode)
			continue;
		let cl = expand_clients([p.target], ctx, W);
		if (!length(cl))
			continue;
		let act = null;
		if (p.mode == 'direct')
			act = direct_act;
		else if (p.mode == 'block')
			act = reject_act;
		else if (p.mode == 'outbound' || p.mode == 'proxy') {
			let oref = (p.outbound_ref && p.outbound_ref != '') ? p.outbound_ref : p.section_id;
			if (!oref || oref == '') {
				push(W, 'client_policy ' + p.id + ': outbound_ref empty, skipped');
				continue;
			}
			act = resolve_ref(oref, 'client_policy ' + p.id);
		} else if (p.mode == 'section') {
			let sec = null;
			for (let k = 0; k < length(cfg.sections); k++) {
				if (cfg.sections[k].id == p.section_id)
					sec = cfg.sections[k];
			}
			if (!sec) {
				push(W, 'client_policy ' + p.id + ': section ' + p.section_id + ' not found');
				continue;
			}
			let tref = (sec.balancer_ref && sec.balancer_ref != '') ? sec.balancer_ref : sec.outbound_ref;
			act = resolve_ref(tref, 'client_policy ' + p.id);
		}
		if (act)
			push(rules, with_action({ source_ip_cidr: cl }, act));
	}
	// 2b. router self-traffic forced proxy outbound (when router_traffic_mode == 'proxy')
	let rtm = g.router_traffic_mode || 'sections';
	if (rtm == 'proxy') {
		let r_ref = g.router_traffic_outbound || '';
		let r_act = null;
		if (r_ref != '') {
			r_act = resolve_ref(r_ref, 'router_traffic_outbound');
		} else if (ob.first_proxy) {
			push(W, 'router_traffic_mode=proxy: router_traffic_outbound not set, using first proxy ' + ob.first_proxy);
			r_act = { kind: 'route', tag: ob.first_proxy };
		}
		if (r_act) {
			let r_src = ['127.0.0.1/32'];
			if (ctx.ipv6_available != false && (g.ipv6_mode || 'prefer_v4') != 'disable')
				push(r_src, '::1/128');
			for (let i = 0; i < length(ctx.lan.ips); i++)
				push(r_src, host_cidr(ctx.lan.ips[i]));
			let rips = ctx.router_ips || [];
			for (let i = 0; i < length(rips); i++)
				push(r_src, host_cidr(rips[i]));
			if ((g.intercept_mode || 'tproxy') == 'tun') {
				push(r_src, '172.19.0.1/32');
				if (ctx.ipv6_available != false && (g.ipv6_mode || 'prefer_v4') != 'disable')
					push(r_src, 'fdfe:dcba:9876::1/128');
			}
			r_src = uniq(r_src);
			if (length(r_src))
				push(rules, with_action({ source_ip_cidr: r_src }, r_act));
		}
	}
	// 3. port rules
	let prs = sort(filter(cfg.port_rules, function(r) { return is_on(r.enabled, true); }), by_priority);
	for (let i = 0; i < length(prs); i++) {
		let r = prs[i];
		let cond = {};
		let pf = port_fields(r.ports);
		if (r.direction == 'src') {
			if (pf.port)
				cond.source_port = pf.port;
			if (pf.port_range)
				cond.source_port_range = pf.port_range;
		} else {
			if (pf.port)
				cond.port = pf.port;
			if (pf.port_range)
				cond.port_range = pf.port_range;
		}
		if (!length(keys(cond))) {
			push(W, 'port_rule ' + r.id + ': no valid ports, skipped');
			continue;
		}
		if (r.proto == 'tcp' || r.proto == 'udp')
			cond.network = r.proto;
		let cl = expand_clients(r.clients, ctx, W);
		if (length(cl))
			cond.source_ip_cidr = cl;
		let dc = as_list(r.dst_cidrs);
		if (length(dc))
			cond.ip_cidr = dc;
		let act = (r.action == 'direct') ? direct_act : ((r.action == 'reject') ? reject_act : resolve_ref(r.outbound_ref, 'port_rule ' + r.id));
		push(rules, with_action(cond, act));
	}
	// direct domains requested through quickAddDomain
	let dd = normalize_domains_list(as_list(g.direct_domains));
	if (length(dd)) {
		let dd_m = split_domain_matchers(dd);
		if (length(keys(dd_m)))
			push(rules, with_action(dd_m, direct_act));
		for (let i = 0; i < length(dd); i++)
			push(dns_direct_domains, dd[i]);
	}
	// 4. sections (and ordered default RU direct)
	let secs = sort(filter(cfg.sections, function(s) { return is_on(s.enabled, true); }), by_priority);
	let block_quic = is_on(g.block_quic_on_proxy, false);
	let ru_id = resolve_ru_direct_ruleset(g, ctx.catalog);
	let ru_enabled = is_on(g.exclude_ru_default, true) && ctx.catalog[ru_id];
	let ru_pri_raw = g.exclude_ru_priority;
	let ru_pri = (ru_pri_raw != null && trim('' + ru_pri_raw) != '' && match(trim('' + ru_pri_raw), /^[0-9]+$/))
		? int(trim('' + ru_pri_raw))
		: null;
	let ru_emitted = false;
	let emit_ru_direct = function() {
		if (!ru_enabled || ru_emitted)
			return;
		ru_emitted = true;
		let tag = rs_tag_catalog(ru_id);
		rs_used[tag] = true;
		push(rules, with_action({ rule_set: [tag] }, direct_act));
		push(dns_direct_sets, tag);
	};
	for (let i = 0; i < length(secs); i++) {
		let s = secs[i];
		if (ru_pri != null && !ru_emitted && int(s.priority || 100) >= ru_pri)
			emit_ru_direct();
		let target_ref = (s.balancer_ref && s.balancer_ref != '') ? s.balancer_ref : s.outbound_ref;
		let act = resolve_ref(target_ref, 'section ' + s.id);
		let proxied = (act.kind == 'route' && act.tag != 'direct');
		let ex_dom = normalize_domains_list(as_list(s.exclude_domains));
		let ex_sub = as_list(s.exclude_subnets);
		let ex_cl = expand_clients(s.exclude_clients, ctx, W);
		let full_cl = expand_clients(s.full_route_clients, ctx, W);
		let src_cl = expand_clients(s.source_ips, ctx, W);
		let src_pf = port_fields(s.source_ports);
		let protos = as_list(s.protocols);
		let scope = {};
		if (length(src_cl))
			scope.source_ip_cidr = src_cl;
		if (src_pf.port)
			scope.source_port = src_pf.port;
		if (src_pf.port_range)
			scope.source_port_range = src_pf.port_range;
		if (s.network == 'tcp' || s.network == 'udp')
			scope.network = s.network;
		if (length(protos))
			scope.protocol = protos;
		if (length(ex_dom)) {
			let ex_m = split_domain_matchers(ex_dom);
			if (length(keys(ex_m)))
				push(rules, with_action(ex_m, direct_act));
			for (let k = 0; k < length(ex_dom); k++)
				push(dns_direct_domains, ex_dom[k]);
		}
		if (length(ex_sub))
			push(rules, with_action({ ip_cidr: ex_sub }, direct_act));
		let groups = [];
		let sets_proxy = [];
		let has_client_scope = (length(src_cl) > 0 || length(ex_cl) > 0);
		for (let k = 0; k < length(s.rulesets || []); k++) {
			let item = ctx.catalog[s.rulesets[k]];
			if (!item) {
				push(W, 'section ' + s.id + ': unknown catalog rule-set ' + s.rulesets[k]);
				continue;
			}
			let tag = rs_tag_catalog(item.id);
			rs_used[tag] = true;
			let a = act;
			if (item.default_action == 'reject')
				a = reject_act;
			else if (item.default_action == 'direct')
				a = direct_act;
			push(groups, { cond: { rule_set: [tag] }, act: a });
			if (a.kind == 'reject') {
				if (!has_client_scope)
					push(dns_reject_sets, tag);
				else
					push(sets_proxy, tag);
			} else if (a.kind == 'route' && a.tag != 'direct')
				push(sets_proxy, tag);
			else if (a.kind == 'route')
				push(dns_direct_sets, tag);
		}
		for (let k = 0; k < length(s.custom_rulesets || []); k++) {
			let tag = rs_tag_custom(s.custom_rulesets[k]);
			rs_used[tag] = true;
			push(groups, { cond: { rule_set: [tag] }, act: act });
			if (act.kind == 'reject') {
				if (!has_client_scope)
					push(dns_reject_sets, tag);
				else
					push(sets_proxy, tag);
			} else if (proxied)
				push(sets_proxy, tag);
			else if (act.kind == 'route')
				push(dns_direct_sets, tag);
		}
		for (let k = 0; k < length(s.geo_domains || []); k++) {
			let gt = parse_geo_token(s.geo_domains[k], 'geosite');
			if (!gt)
				continue;
			rs_used[gt.rs_tag] = true;
			push(groups, { cond: { rule_set: [gt.rs_tag] }, act: act });
			if (act.kind == 'reject') {
				if (!has_client_scope)
					push(dns_reject_sets, gt.rs_tag);
				else
					push(sets_proxy, gt.rs_tag);
			} else if (proxied)
				push(sets_proxy, gt.rs_tag);
			else if (act.kind == 'route')
				push(dns_direct_sets, gt.rs_tag);
		}
		for (let k = 0; k < length(s.geo_ips || []); k++) {
			let gt = parse_geo_token(s.geo_ips[k], 'geoip');
			if (!gt)
				continue;
			rs_used[gt.rs_tag] = true;
			push(groups, { cond: { rule_set: [gt.rs_tag] }, act: act });
		}
		let dom = normalize_domains_list(as_list(s.domains));
		if (length(dom)) {
			let dom_m = split_domain_matchers(dom);
			if (length(keys(dom_m)))
				push(groups, { cond: dom_m, act: act });
			if (act.kind == 'reject') {
				if (!has_client_scope) {
					for (let k = 0; k < length(dom); k++)
						push(dns_reject_domains, dom[k]);
				} else {
					for (let k = 0; k < length(dom); k++)
						push(dns_proxy_domains, dom[k]);
				}
			} else if (proxied) {
				for (let k = 0; k < length(dom); k++)
					push(dns_proxy_domains, dom[k]);
			} else if (act.kind == 'route') {
				for (let k = 0; k < length(dom); k++)
					push(dns_direct_domains, dom[k]);
			}
		}
		let sub = as_list(s.subnets);
		if (length(sub))
			push(groups, { cond: { ip_cidr: sub }, act: act });
		let sp = port_fields(s.ports);
		if (length(keys(sp))) {
			if (s.port_proto == 'tcp' || s.port_proto == 'udp')
				sp.network = s.port_proto;
			push(groups, { cond: sp, act: act });
		}
		if (length(full_cl) && !length(ex_cl))
			push(rules, with_action({ source_ip_cidr: full_cl }, act));
		else if (length(full_cl)) {
			push(W, 'section ' + s.id + ': full_route_clients with exclude_clients - excluded clients keep default routing');
			let keep = filter(full_cl, function(c) {
				for (let q = 0; q < length(ex_cl); q++) {
					if (ex_cl[q] == c)
						return false;
				}
				return true;
			});
			if (length(keep))
				push(rules, with_action({ source_ip_cidr: keep }, act));
		}
		if (length(groups) == 0 && (length(keys(scope)) > 0 || s.network == 'tcp,udp')) {
			let catch_cond = merge(scope, {});
			if (s.network == 'tcp,udp' && !catch_cond.network)
				catch_cond.network = ['tcp', 'udp'];
			push(groups, { cond: catch_cond, act: act, scoped: true });
		}
		for (let k = 0; k < length(groups); k++) {
			let gr = groups[k];
			let cond = gr.scoped ? gr.cond : merge(scope, gr.cond);
			if (length(ex_cl))
				push(rules, with_action(merge(cond, { source_ip_cidr: ex_cl }), direct_act));
			if (block_quic && gr.act.kind == 'route' && gr.act.tag != 'direct')
				push(rules, merge(merge(cond, {}), { protocol: 'quic', action: 'reject' }));
			push(rules, with_action(cond, gr.act));
		}
		for (let k = 0; k < length(sets_proxy); k++)
			push(dns_proxy_sets, sets_proxy[k]);
	}
	// 5. default RU direct (legacy default: after all sections if exclude_ru_priority is unset)
	emit_ru_direct();
	return {
		rules: rules,
		dns_proxy_domains: uniq(dns_proxy_domains),
		dns_proxy_sets: uniq(dns_proxy_sets),
		dns_direct_domains: uniq(dns_direct_domains),
		dns_direct_sets: uniq(dns_direct_sets),
		dns_reject_domains: uniq(dns_reject_domains),
		dns_reject_sets: uniq(dns_reject_sets),
		dns_sched_reject_domains: uniq(dns_sched_reject_domains),
		dns_sched_reject_sets: uniq(dns_sched_reject_sets)
	};
}

// ---------- nftables ----------

function nft_set(name, typ, items) {
	let s = '\tset ' + name + ' {\n\t\ttype ' + typ + '\n\t\tflags interval\n\t\tauto-merge\n';
	let n = length(items);
	if (n > 0 && n <= 16) {
		s += '\t\telements = { ' + join(', ', items) + ' }\n';
	} else if (n > 16) {
		s += '\t\telements = {\n';
		for (let i = 0; i < n; i += 16) {
			let end = (i + 16 < n) ? (i + 16) : n;
			let chunk = [];
			for (let k = i; k < end; k++)
				push(chunk, items[k]);
			s += '\t\t\t' + join(', ', chunk) + (end < n ? ',\n' : '\n');
		}
		s += '\t\t}\n';
	}
	return s + '\t}\n';
}

function nft_dyn_set(name, typ, size) {
	return '\tset ' + name + ' {\n\t\ttype ' + typ + '\n\t\tflags dynamic, timeout\n\t\ttimeout 2h\n\t\tsize ' + size + '\n\t}\n';
}

function collect_vpn_output_ifaces(cfg, ob, valid_src, tun_iface, wan_iface) {
	let skip = { lo: true };
	if (tun_iface && tun_iface != '')
		skip[tun_iface] = true;
	if (wan_iface && wan_iface != '' && wan_iface != 'auto')
		skip[wan_iface] = true;
	for (let i = 0; i < length(valid_src || []); i++)
		skip[valid_src[i]] = true;
	let raw = [];
	let consider = function(dev) {
		if (type(dev) != 'string')
			return;
		dev = trim(dev);
		if (dev == '' || skip[dev] || !is_valid_ifname(dev))
			return;
		let ldev = lc(dev);
		if (match(ldev, /^(wg|awg|ovpn|tailscale|zt|tun|tap)/))
			return;
		if (match(ldev, /^(wan|wwan|eth|lan|br-|ppp|wlan|phy|ap|ra|rmnet|usb|lte)/))
			return;
		push(raw, dev);
	};
	if (type(ob) == 'object') {
		let lists = [ob.outbounds || [], ob.endpoints || []];
		for (let li = 0; li < length(lists); li++) {
			let list = lists[li];
			for (let i = 0; i < length(list); i++) {
				let item = list[i];
				if (type(item) != 'object')
					continue;
				consider(item.bind_interface);
				consider(item.interface_name);
			}
		}
	}
	let cobs = (cfg && cfg.outbounds) ? cfg.outbounds : [];
	for (let i = 0; i < length(cobs); i++) {
		let o = cobs[i];
		if (!o || !is_on(o.enabled, true))
			continue;
		consider(o.bind_interface);
		if (o.type == 'interface')
			consider(o.server);
	}
	return sort(uniq(raw));
}

function build_nft(cfg, ctx, mode, W, v6_effective, fakeip, fakeip_v4, fakeip_v6, ob, sel, sched_plan) {
	let g = cfg.global;
	let port = int(g.tproxy_port || 10805);
	let v6 = (v6_effective != null) ? (v6_effective == true) : ((g.ipv6_mode || 'prefer_v4') != 'disable' && ctx.ipv6_available != false);
	let low = (ctx && ctx.low_ram == true);
	let src_ifaces = as_list(g.source_ifaces);
	let valid_src = [];
	for (let i = 0; i < length(src_ifaces); i++) {
		if (is_valid_ifname(src_ifaces[i]))
			push(valid_src, src_ifaces[i]);
	}
	if (!length(valid_src))
		valid_src = ctx.lan.ifnames;
	valid_src = uniq(valid_src);
	let tun_iface = (g.tun_iface && is_valid_ifname(g.tun_iface)) ? g.tun_iface : 'singtun0';
	let vpn_out_ifaces = collect_vpn_output_ifaces(cfg, ob, valid_src, tun_iface, g.wan_iface || '');
	let ifs = [];
	for (let i = 0; i < length(valid_src); i++)
		push(ifs, '"' + valid_src[i] + '"');
	let mark = (mode == 'tproxy') ? TPROXY_MARK : TUN_MARK;
	let mark_hex = sprintf('0x%08x', mark);
	let rtm = g.router_traffic_mode || 'sections';
	let router_bypass_lan = is_on(g.router_bypass_lan, true);
	let router_bypass_ports = nft_ports(g.router_bypass_ports || '');
	let eff_scope = (sel && sel.effective_scope) ? sel.effective_scope : 'all';
	let is_true_selective = (sel && sel.is_true_selective == true);
	let raw_scope = (sel && sel.raw_scope) ? sel.raw_scope : 'selective';
	let no_direct = (sched_plan && type(sched_plan.no_direct_clients) == 'object') ? sched_plan.no_direct_clients : {};
	let sched_block = (sched_plan && type(sched_plan.sched_block) == 'object') ? sched_plan.sched_block : { v4: [], v6: [] };
	let full_proxy_cl = (sel && type(sel.full_proxy_clients) == 'object') ? sel.full_proxy_clients : { v4: [], v6: [] };
	let proxy_cidrs = (sel && type(sel.proxy_cidrs) == 'object') ? sel.proxy_cidrs : { v4: [], v6: [] };
	let ex_subs = (sel && type(sel.exclude_subnets) == 'object') ? sel.exclude_subnets : { v4: [], v6: [] };
	let bypass_ru = (sel && type(sel.bypass_ru) == 'object') ? sel.bypass_ru : null;
	let proxy_port_triggers = (sel && type(sel.proxy_port_triggers) == 'array') ? sel.proxy_port_triggers : [];
	let emit_dyn_sets = (raw_scope == 'selective' && !fakeip);
	let dyn_size = low ? 4096 : 16384;

	// kernel-level bypass: client_policy direct (excluding clients overridden by active schedule rules)
	let direct_clients_raw = [];
	for (let i = 0; i < length(cfg.client_policies); i++) {
		let p = cfg.client_policies[i];
		if (p.mode == 'direct') {
			let cl = expand_clients([p.target], ctx, W);
			for (let k = 0; k < length(cl); k++) {
				if (!no_direct[cl[k]])
					push(direct_clients_raw, cl[k]);
			}
		}
	}
	let direct_clients = split_family(uniq(direct_clients_raw));

	let s = '';
	s += 'table inet truba_proxy {}\n';
	s += 'delete table inet truba_proxy\n';
	s += 'table inet truba_proxy {\n';

	// Named telemetry counters (contract with Part D)
	s += '\tcounter cnt_proxy_new {}\n';
	s += '\tcounter cnt_proxy_pkts {}\n';
	s += '\tcounter cnt_fastpath_new {}\n';
	s += '\tcounter cnt_fastpath_pkts {}\n';
	s += '\tcounter cnt_fastpath_bypass {}\n';
	s += '\tcounter cnt_proxy_output {}\n';
	s += '\tcounter cnt_hit_fakeip {}\n';
	s += '\tcounter cnt_hit_cidr {}\n';
	s += '\tcounter cnt_hit_dyn {}\n';
	s += '\tcounter cnt_hit_client {}\n';
	s += '\tcounter cnt_hit_port {}\n';
	s += '\tcounter cnt_hit_catchall {}\n';
	s += '\tcounter cnt_sched_block {}\n';

	// Named sets
	s += '\tset source_ifaces {\n\t\ttype ifname\n\t\telements = { ' + join(', ', ifs) + ' }\n\t}\n';
	s += nft_set('bypass4', 'ipv4_addr', BYPASS_V4);
	s += nft_set('bypass6', 'ipv6_addr', BYPASS_V6);
	if (!router_bypass_lan) {
		s += nft_set('bypass4_nonlan', 'ipv4_addr', BYPASS_V4_NONLAN);
		s += nft_set('bypass6_nonlan', 'ipv6_addr', BYPASS_V6_NONLAN);
	}
	s += nft_set('direct_clients4', 'ipv4_addr', direct_clients.v4);
	s += nft_set('direct_clients6', 'ipv6_addr', direct_clients.v6);
	s += nft_set('sched_block_clients4', 'ipv4_addr', sched_block.v4);
	if (v6)
		s += nft_set('sched_block_clients6', 'ipv6_addr', sched_block.v6);
	s += nft_set('full_proxy_clients4', 'ipv4_addr', full_proxy_cl.v4);
	s += nft_set('full_proxy_clients6', 'ipv6_addr', full_proxy_cl.v6);
	s += nft_set('proxy_cidrs4', 'ipv4_addr', proxy_cidrs.v4);
	s += nft_set('proxy_cidrs6', 'ipv6_addr', proxy_cidrs.v6);
	if (length(ex_subs.v4))
		s += nft_set('exclude_subnets4', 'ipv4_addr', ex_subs.v4);
	if (v6 && length(ex_subs.v6))
		s += nft_set('exclude_subnets6', 'ipv6_addr', ex_subs.v6);
	if (emit_dyn_sets) {
		s += nft_dyn_set('proxy_dyn4', 'ipv4_addr', dyn_size);
		if (v6)
			s += nft_dyn_set('proxy_dyn6', 'ipv6_addr', dyn_size);
	}
	if (eff_scope == 'selective_realip_ru_bypass' && bypass_ru && length(bypass_ru.v4)) {
		s += nft_set('bypass_ru4', 'ipv4_addr', bypass_ru.v4);
		if (v6 && length(bypass_ru.v6))
			s += nft_set('bypass_ru6', 'ipv6_addr', bypass_ru.v6);
	}
	s += nft_set('doh4', 'ipv4_addr', DOH_V4);
	s += nft_set('doh6', 'ipv6_addr', DOH_V6);

	// Helper chains for TPROXY/TUN marking + ct mark pinning + schedule fast-block
	s += '\tchain to_proxy_v4 {\n';
	if (is_true_selective)
		s += '\t\tip saddr @sched_block_clients4 counter name "cnt_sched_block" drop\n';
	s += '\t\tct state new counter name "cnt_proxy_new"\n';
	if (mode == 'tproxy')
		s += '\t\tmeta nfproto ipv4 meta l4proto { tcp, udp } counter name "cnt_proxy_pkts" ct mark set ct mark & ' + MARK_KEEP + ' | ' + mark_hex + ' meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + ' tproxy ip to :' + port + ' accept\n';
	else
		s += '\t\tmeta nfproto ipv4 meta l4proto { tcp, udp } counter name "cnt_proxy_pkts" ct mark set ct mark & ' + MARK_KEEP + ' | ' + mark_hex + ' meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + ' accept\n';
	s += '\t}\n';
	if (v6) {
		s += '\tchain to_proxy_v6 {\n';
		if (is_true_selective)
			s += '\t\tip6 saddr @sched_block_clients6 counter name "cnt_sched_block" drop\n';
		s += '\t\tct state new counter name "cnt_proxy_new"\n';
		if (mode == 'tproxy')
			s += '\t\tmeta nfproto ipv6 meta l4proto { tcp, udp } counter name "cnt_proxy_pkts" ct mark set ct mark & ' + MARK_KEEP + ' | ' + mark_hex + ' meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + ' tproxy ip6 to :' + port + ' accept\n';
		else
			s += '\t\tmeta nfproto ipv6 meta l4proto { tcp, udp } counter name "cnt_proxy_pkts" ct mark set ct mark & ' + MARK_KEEP + ' | ' + mark_hex + ' meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + ' accept\n';
		s += '\t}\n';
	}

	// Main prerouting chain
	s += '\tchain prerouting {\n';
	s += '\t\ttype filter hook prerouting priority mangle; policy accept;\n';
	// 1. Loopback TPROXY hairpin
	if (mode == 'tproxy') {
		s += '\t\tiifname "lo" meta mark & ' + MARK_MASK + ' == ' + mark_hex + ' meta nfproto ipv4 meta l4proto { tcp, udp } tproxy ip to :' + port + ' accept\n';
		if (v6)
			s += '\t\tiifname "lo" meta mark & ' + MARK_MASK + ' == ' + mark_hex + ' meta nfproto ipv6 meta l4proto { tcp, udp } tproxy ip6 to :' + port + ' accept\n';
	}
	// 2. Source interface, anti-loop, local/broadcast/multicast guards
	s += '\t\tiifname != @source_ifaces return\n';
	s += '\t\tmeta mark & ' + MARK_MASK + ' != 0 return\n';
	s += '\t\tfib daddr type { local, broadcast, multicast } return\n';
	// 3. Established TPROXY transparent TCP & ct-mark pinned proxied flows (before FakeIP so established FakeIP uses socket fast-path and doesn't inflate cnt_hit_fakeip)
	if (mode == 'tproxy') {
		if (is_true_selective) {
			s += '\t\tip saddr @sched_block_clients4 meta l4proto tcp socket transparent 1 counter name "cnt_sched_block" drop\n';
			if (v6)
				s += '\t\tip6 saddr @sched_block_clients6 meta l4proto tcp socket transparent 1 counter name "cnt_sched_block" drop\n';
		}
		s += '\t\tmeta l4proto tcp socket transparent 1 counter name "cnt_proxy_pkts" meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + ' accept\n';
	}
	s += '\t\tct state established,related ct mark & ' + MARK_MASK + ' == ' + mark_hex + ' meta nfproto ipv4 meta l4proto { tcp, udp } goto to_proxy_v4\n';
	if (v6)
		s += '\t\tct state established,related ct mark & ' + MARK_MASK + ' == ' + mark_hex + ' meta nfproto ipv6 meta l4proto { tcp, udp } goto to_proxy_v6\n';
	// 4. FakeIP intercept (MUST precede @bypass6 because fc00::/18 is inside fc00::/7)
	if (fakeip) {
		if (fakeip_v4 && is_valid_cidr(fakeip_v4))
			s += '\t\tip daddr ' + fakeip_v4 + ' meta l4proto { tcp, udp } counter name "cnt_hit_fakeip" goto to_proxy_v4\n';
		if (v6 && fakeip_v6 && is_valid_cidr(fakeip_v6))
			s += '\t\tip6 daddr ' + fakeip_v6 + ' meta l4proto { tcp, udp } counter name "cnt_hit_fakeip" goto to_proxy_v6\n';
	}
	// 5. Private / LAN bypass & established non-proxied fast-path pinning
	s += '\t\tip daddr @bypass4 return\n';
	s += '\t\tip6 daddr @bypass6 return\n';
	if (is_true_selective)
		s += '\t\tct state established,related ct mark & ' + MARK_MASK + ' == 0 meta l4proto { tcp, udp } counter name "cnt_fastpath_pkts" return\n';
	// 6. Explicit bypasses (@direct_clients, bypass_kernel port_rules & sections)
	s += '\t\tip saddr @direct_clients4 meta l4proto { tcp, udp } ct state new counter name "cnt_fastpath_new"\n';
	s += '\t\tip saddr @direct_clients4 counter name "cnt_fastpath_bypass" return\n';
	s += '\t\tip6 saddr @direct_clients6 meta l4proto { tcp, udp } ct state new counter name "cnt_fastpath_new"\n';
	s += '\t\tip6 saddr @direct_clients6 counter name "cnt_fastpath_bypass" return\n';
	let prs = sort(filter(cfg.port_rules, function(r) { return is_on(r.enabled, true); }), by_priority);
	for (let i = 0; i < length(prs); i++) {
		let r = prs[i];
		if (!is_on(r.bypass_kernel, false))
			continue;
		if (r.action != 'direct') {
			push(W, 'port_rule ' + r.id + ': bypass_kernel only applies to action=direct, ignored');
			continue;
		}
		let ports = nft_ports(r.ports);
		if (!length(ports))
			continue;
		let proto = (r.proto == 'tcp' || r.proto == 'udp') ? r.proto : '{ tcp, udp }';
		let pfield = (r.direction == 'src') ? 'sport' : 'dport';
		let cl = split_family(expand_clients(r.clients, ctx, W));
		let dc = split_family(as_list(r.dst_cidrs));
		let base = 'meta l4proto ' + proto + ' th ' + pfield + ' { ' + join(', ', ports) + ' }';
		let fams = [{ f: 'ip', c: cl.v4, d: dc.v4 }, { f: 'ip6', c: cl.v6, d: dc.v6 }];
		let any_filter = length(cl.v4) || length(cl.v6) || length(dc.v4) || length(dc.v6);
		if (!any_filter) {
			s += '\t\t' + base + ' counter name "cnt_fastpath_bypass" return\n';
		} else {
			for (let k = 0; k < length(fams); k++) {
				let fm = fams[k];
				let want_c = length(as_list(r.clients)) > 0;
				let want_d = length(as_list(r.dst_cidrs)) > 0;
				if ((want_c && !length(fm.c)) || (want_d && !length(fm.d)))
					continue;
				let line = '\t\t';
				if (length(fm.c))
					line += fm.f + ' saddr { ' + join(', ', fm.c) + ' } ';
				if (length(fm.d))
					line += fm.f + ' daddr { ' + join(', ', fm.d) + ' } ';
				s += line + base + ' counter name "cnt_fastpath_bypass" return\n';
			}
		}
	}
	// kernel-level bypass on direct sections with bypass_kernel=1 and ports
	let bsecs = sort(filter(cfg.sections, function(sec) { return is_on(sec.enabled, true) && is_on(sec.bypass_kernel, false); }), by_priority);
	for (let i = 0; i < length(bsecs); i++) {
		let sec = bsecs[i];
		let target_ref = (sec.balancer_ref && sec.balancer_ref != '') ? sec.balancer_ref : sec.outbound_ref;
		if (target_ref != '' && target_ref != null && target_ref != 'direct')
			continue;
		let ports = nft_ports(sec.ports);
		if (!length(ports))
			continue;
		let proto_val = (sec.network == 'tcp' || sec.network == 'udp') ? sec.network : ((sec.port_proto == 'tcp' || sec.port_proto == 'udp') ? sec.port_proto : '{ tcp, udp }');
		let cl = split_family(expand_clients(sec.source_ips, ctx, W));
		let dc = split_family(as_list(sec.subnets));
		let base = 'meta l4proto ' + proto_val + ' th dport { ' + join(', ', ports) + ' }';
		let any_filter = length(cl.v4) || length(cl.v6) || length(dc.v4) || length(dc.v6);
		if (!any_filter) {
			s += '\t\t' + base + ' counter name "cnt_fastpath_bypass" return\n';
		} else {
			let fams = [{ f: 'ip', c: cl.v4, d: dc.v4 }, { f: 'ip6', c: cl.v6, d: dc.v6 }];
			for (let k = 0; k < length(fams); k++) {
				let fm = fams[k];
				let want_c = length(as_list(sec.source_ips)) > 0;
				let want_d = length(as_list(sec.subnets)) > 0;
				if ((want_c && !length(fm.c)) || (want_d && !length(fm.d)))
					continue;
				let line = '\t\t';
				if (length(fm.c))
					line += fm.f + ' saddr { ' + join(', ', fm.c) + ' } ';
				if (length(fm.d))
					line += fm.f + ' daddr { ' + join(', ', fm.d) + ' } ';
				s += line + base + ' counter name "cnt_fastpath_bypass" return\n';
			}
		}
	}

	// 7 / 8 / 9. Mode-specific intercept rules
	if (is_true_selective) {
		// 7a. Full-proxy / block clients
		s += '\t\tip saddr @full_proxy_clients4 meta l4proto { tcp, udp } counter name "cnt_hit_client" goto to_proxy_v4\n';
		if (v6)
			s += '\t\tip6 saddr @full_proxy_clients6 meta l4proto { tcp, udp } counter name "cnt_hit_client" goto to_proxy_v6\n';
		// 7b. Proxied/reject port_rules & section.ports (precede lower-priority exclude_subnets to match sing-box rule precedence)
		for (let i = 0; i < length(proxy_port_triggers); i++) {
			let tr = proxy_port_triggers[i];
			let base = 'meta l4proto ' + tr.proto + ' th ' + tr.pfield + ' { ' + join(', ', tr.ports) + ' }';
			if (!tr.want_clients && !tr.want_dst) {
				s += '\t\tmeta nfproto ipv4 ' + base + ' counter name "cnt_hit_port" goto to_proxy_v4\n';
				if (v6)
					s += '\t\tmeta nfproto ipv6 ' + base + ' counter name "cnt_hit_port" goto to_proxy_v6\n';
			} else {
				let fams = [{ f: 'ip', c: tr.clients.v4, d: tr.dst_cidrs.v4, target: 'to_proxy_v4', ok: true },
					{ f: 'ip6', c: tr.clients.v6, d: tr.dst_cidrs.v6, target: 'to_proxy_v6', ok: v6 }];
				for (let k = 0; k < length(fams); k++) {
					let fm = fams[k];
					if (!fm.ok)
						continue;
					if ((tr.want_clients && !length(fm.c)) || (tr.want_dst && !length(fm.d)))
						continue;
					let line = '\t\t';
					if (length(fm.c))
						line += fm.f + ' saddr { ' + join(', ', fm.c) + ' } ';
					if (length(fm.d))
						line += fm.f + ' daddr { ' + join(', ', fm.d) + ' } ';
					s += line + base + ' counter name "cnt_hit_port" goto ' + fm.target + '\n';
				}
			}
		}
		// 7c. Exclude subnets (not overlapping higher-priority proxied CIDRs)
		if (length(ex_subs.v4))
			s += '\t\tip daddr @exclude_subnets4 counter name "cnt_fastpath_bypass" return\n';
		if (v6 && length(ex_subs.v6))
			s += '\t\tip6 daddr @exclude_subnets6 counter name "cnt_fastpath_bypass" return\n';
		// 7d. Static proxied/reject CIDRs
		s += '\t\tip daddr @proxy_cidrs4 meta l4proto { tcp, udp } counter name "cnt_hit_cidr" goto to_proxy_v4\n';
		if (v6)
			s += '\t\tip6 daddr @proxy_cidrs6 meta l4proto { tcp, udp } counter name "cnt_hit_cidr" goto to_proxy_v6\n';
		// 7e. Dynamic DNS-populated IPs (realip + dnsmasq nftset)
		if (eff_scope == 'selective_realip_nftset') {
			s += '\t\tip daddr @proxy_dyn4 meta l4proto { tcp, udp } counter name "cnt_hit_dyn" goto to_proxy_v4\n';
			if (v6)
				s += '\t\tip6 daddr @proxy_dyn6 meta l4proto { tcp, udp } counter name "cnt_hit_dyn" goto to_proxy_v6\n';
		}
		// End of chain: kernel fast-path (NO catch-all!)
		s += '\t\tmeta l4proto { tcp, udp } ct state new counter name "cnt_fastpath_new"\n';
		s += '\t\tmeta l4proto { tcp, udp } counter name "cnt_fastpath_pkts" return\n';
	} else if (eff_scope == 'selective_realip_ru_bypass') {
		s += '\t\tip saddr @full_proxy_clients4 meta l4proto { tcp, udp } counter name "cnt_hit_client" goto to_proxy_v4\n';
		if (v6)
			s += '\t\tip6 saddr @full_proxy_clients6 meta l4proto { tcp, udp } counter name "cnt_hit_client" goto to_proxy_v6\n';
		s += '\t\tip daddr @proxy_cidrs4 meta l4proto { tcp, udp } counter name "cnt_hit_cidr" goto to_proxy_v4\n';
		if (v6)
			s += '\t\tip6 daddr @proxy_cidrs6 meta l4proto { tcp, udp } counter name "cnt_hit_cidr" goto to_proxy_v6\n';
		s += '\t\tip daddr @bypass_ru4 meta l4proto { tcp, udp } ct state new counter name "cnt_fastpath_new"\n';
		s += '\t\tip daddr @bypass_ru4 counter name "cnt_fastpath_bypass" return\n';
		if (v6 && bypass_ru && length(bypass_ru.v6)) {
			s += '\t\tip6 daddr @bypass_ru6 meta l4proto { tcp, udp } ct state new counter name "cnt_fastpath_new"\n';
			s += '\t\tip6 daddr @bypass_ru6 counter name "cnt_fastpath_bypass" return\n';
		}
		s += '\t\tmeta nfproto ipv4 meta l4proto { tcp, udp } counter name "cnt_hit_catchall" goto to_proxy_v4\n';
		if (v6)
			s += '\t\tmeta nfproto ipv6 meta l4proto { tcp, udp } counter name "cnt_hit_catchall" goto to_proxy_v6\n';
	} else {
		// all / all_fallback
		s += '\t\tmeta nfproto ipv4 meta l4proto { tcp, udp } counter name "cnt_hit_catchall" goto to_proxy_v4\n';
		if (v6)
			s += '\t\tmeta nfproto ipv6 meta l4proto { tcp, udp } counter name "cnt_hit_catchall" goto to_proxy_v6\n';
	}
	s += '\t}\n';

	// Router self-traffic OUTPUT chain (anti-loop via sing-box default_mark=0x04 + FakeIP safety)
	s += '\tchain output {\n';
	s += '\t\ttype route hook output priority mangle; policy accept;\n';
	s += '\t\toifname "lo" return\n';
	s += '\t\tmeta mark & ' + MARK_MASK + ' != 0 return\n';
	s += '\t\toifname { "wg*", "awg*", "ovpn*", "tailscale*", "zt*" } return\n';
	s += '\t\toifname != "' + tun_iface + '" oifname { "tun*", "tap*" } return\n';
	if (length(vpn_out_ifaces) == 1) {
		s += '\t\toifname "' + vpn_out_ifaces[0] + '" return\n';
	} else if (length(vpn_out_ifaces) > 1) {
		let vifs = [];
		for (let i = 0; i < length(vpn_out_ifaces); i++)
			push(vifs, '"' + vpn_out_ifaces[i] + '"');
		s += '\t\toifname { ' + join(', ', vifs) + ' } return\n';
	}
	s += '\t\tfib daddr type { local, broadcast, multicast } return\n';
	s += '\t\tmeta l4proto { tcp, udp } th dport { 53, 67, 68, 123 } return\n';
	s += '\t\tmeta l4proto { tcp, udp } th sport { 22, 53, 67, 68, 80, 443, 9090, 9095 } return\n';
	if (length(router_bypass_ports)) {
		s += '\t\tmeta l4proto { tcp, udp } th dport { ' + join(', ', router_bypass_ports) + ' } return\n';
		s += '\t\tmeta l4proto { tcp, udp } th sport { ' + join(', ', router_bypass_ports) + ' } return\n';
	}
	if (fakeip) {
		if (fakeip_v4 && is_valid_cidr(fakeip_v4))
			s += '\t\tip daddr ' + fakeip_v4 + ' meta l4proto { tcp, udp } counter name "cnt_proxy_output" meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + ' return\n';
		if (v6 && fakeip_v6 && is_valid_cidr(fakeip_v6))
			s += '\t\tip6 daddr ' + fakeip_v6 + ' meta l4proto { tcp, udp } counter name "cnt_proxy_output" meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + ' return\n';
	}
	if (rtm == 'sections' || rtm == 'proxy') {
		if (router_bypass_lan) {
			s += '\t\tip daddr @bypass4 return\n';
			s += '\t\tip6 daddr @bypass6 return\n';
		} else {
			s += '\t\tip daddr @bypass4_nonlan return\n';
			s += '\t\tip6 daddr @bypass6_nonlan return\n';
		}
		if (rtm == 'sections' && is_true_selective) {
			if (length(ex_subs.v4))
				s += '\t\tip daddr @exclude_subnets4 return\n';
			if (v6 && length(ex_subs.v6))
				s += '\t\tip6 daddr @exclude_subnets6 return\n';
			s += '\t\tip daddr @proxy_cidrs4 meta l4proto { tcp, udp } counter name "cnt_proxy_output" meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + ' return\n';
			if (v6)
				s += '\t\tip6 daddr @proxy_cidrs6 meta l4proto { tcp, udp } counter name "cnt_proxy_output" meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + ' return\n';
			if (eff_scope == 'selective_realip_nftset') {
				s += '\t\tip daddr @proxy_dyn4 meta l4proto { tcp, udp } counter name "cnt_proxy_output" meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + ' return\n';
				if (v6)
					s += '\t\tip6 daddr @proxy_dyn6 meta l4proto { tcp, udp } counter name "cnt_proxy_output" meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + ' return\n';
			}
		} else if (rtm == 'sections' && eff_scope == 'selective_realip_ru_bypass') {
			s += '\t\tip daddr @proxy_cidrs4 meta l4proto { tcp, udp } counter name "cnt_proxy_output" meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + ' return\n';
			if (v6)
				s += '\t\tip6 daddr @proxy_cidrs6 meta l4proto { tcp, udp } counter name "cnt_proxy_output" meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + ' return\n';
			s += '\t\tip daddr @bypass_ru4 return\n';
			if (v6 && bypass_ru && length(bypass_ru.v6))
				s += '\t\tip6 daddr @bypass_ru6 return\n';
			s += '\t\tmeta nfproto ipv4 meta l4proto { tcp, udp } counter name "cnt_proxy_output" meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + '\n';
			if (v6)
				s += '\t\tmeta nfproto ipv6 meta l4proto { tcp, udp } counter name "cnt_proxy_output" meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + '\n';
		} else {
			s += '\t\tmeta nfproto ipv4 meta l4proto { tcp, udp } counter name "cnt_proxy_output" meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + '\n';
			if (v6)
				s += '\t\tmeta nfproto ipv6 meta l4proto { tcp, udp } counter name "cnt_proxy_output" meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + '\n';
		}
	}
	s += '\t}\n';
	if (is_on(g.dns_hijack, true)) {
		s += '\tchain dns_hijack {\n';
		s += '\t\ttype nat hook prerouting priority dstnat; policy accept;\n';
		s += '\t\tiifname @source_ifaces fib daddr type != local udp dport 53 redirect to :53\n';
		s += '\t\tiifname @source_ifaces fib daddr type != local tcp dport 53 redirect to :53\n';
		s += '\t}\n';
	}
	if (is_on(g.block_doh, true)) {
		s += '\tchain doh_block {\n';
		s += '\t\ttype filter hook forward priority -10; policy accept;\n';
		s += '\t\tiifname @source_ifaces ip daddr @doh4 meta l4proto { tcp, udp } th dport { 443, 853 } drop\n';
		s += '\t\tiifname @source_ifaces ip6 daddr @doh6 meta l4proto { tcp, udp } th dport { 443, 853 } drop\n';
		s += '\t}\n';
	}
	s += '}\n';
	return { text: s, mark: mark, table: (mode == 'tproxy') ? TPROXY_TABLE : TUN_TABLE, ipv6: v6 };
}

// Minimal companion table for TUN Auto Redirect mode:
// sing-box natively owns table inet sing-box (TCP redirect, UDP/ICMP TUN marking, route_address/exclude sets, fw4 accept rules).
// Observatory keeps ONLY what sing-box does not provide: DNS hijack to dnsmasq, DoH blocking, and fast schedule blocking.
function build_nft_tun_auto(cfg, ctx, v6_effective, fakeip, fakeip_v4, fakeip_v6, sel, sched_plan, caps) {
	let g = cfg.global || {};
	let v6 = (v6_effective == true);
	let src_ifaces = as_list(g.source_ifaces);
	let valid_src = [];
	for (let i = 0; i < length(src_ifaces); i++) {
		if (is_valid_ifname(src_ifaces[i]))
			push(valid_src, src_ifaces[i]);
	}
	if (!length(valid_src) && ctx && ctx.lan && ctx.lan.ifnames)
		valid_src = ctx.lan.ifnames;
	valid_src = uniq(valid_src);
	let ifs = [];
	for (let i = 0; i < length(valid_src); i++)
		push(ifs, '"' + valid_src[i] + '"');

	let want_dns_hijack = is_on(g.dns_hijack, true);
	let want_doh_block = is_on(g.block_doh, true);
	let has_sched_rules = (type(cfg.schedule_rules) == 'array' && length(cfg.schedule_rules) > 0);
	let is_true_selective = (sel && sel.effective_scope == 'selective_fakeip');
	let want_sched = is_true_selective && has_sched_rules;
	let sched_block = (sched_plan && type(sched_plan.sched_block) == 'object') ? sched_plan.sched_block : { v4: [], v6: [] };
	let proxy_cidrs = (sel && type(sel.proxy_cidrs) == 'object') ? sel.proxy_cidrs : { v4: [], v6: [] };

	let s = '';
	s += 'table inet truba_proxy {}\n';
	s += 'delete table inet truba_proxy\n';
	s += 'table inet truba_proxy {\n';

	if (want_dns_hijack || want_doh_block || want_sched)
		s += '\tset source_ifaces {\n\t\ttype ifname\n\t\telements = { ' + join(', ', ifs) + ' }\n\t}\n';

	if (want_doh_block) {
		s += nft_set('doh4', 'ipv4_addr', DOH_V4);
		if (v6)
			s += nft_set('doh6', 'ipv6_addr', DOH_V6);
	}

	if (want_sched) {
		s += '\tcounter cnt_sched_block {}\n';
		s += nft_set('sched_block_clients4', 'ipv4_addr', sched_block.v4);
		if (v6)
			s += nft_set('sched_block_clients6', 'ipv6_addr', sched_block.v6);
		if (length(proxy_cidrs.v4) > 0)
			s += nft_set('proxy_cidrs4', 'ipv4_addr', proxy_cidrs.v4);
		if (v6 && length(proxy_cidrs.v6) > 0)
			s += nft_set('proxy_cidrs6', 'ipv6_addr', proxy_cidrs.v6);

		// Run before sing-tun prerouting_prematch (dstnat-1) and prerouting NAT (dstnat+1),
		// dropping ONLY traffic to proxied destinations so direct traffic stays untouched.
		s += '\tchain sched_block {\n';
		s += '\t\ttype filter hook prerouting priority mangle; policy accept;\n';
		s += '\t\tiifname != @source_ifaces return\n';
		if (fakeip && fakeip_v4 && is_valid_cidr(fakeip_v4))
			s += '\t\tip saddr @sched_block_clients4 ip daddr ' + fakeip_v4 + ' counter name "cnt_sched_block" drop\n';
		if (length(proxy_cidrs.v4) > 0)
			s += '\t\tip saddr @sched_block_clients4 ip daddr @proxy_cidrs4 counter name "cnt_sched_block" drop\n';
		if (v6) {
			if (fakeip && fakeip_v6 && is_valid_cidr(fakeip_v6))
				s += '\t\tip6 saddr @sched_block_clients6 ip6 daddr ' + fakeip_v6 + ' counter name "cnt_sched_block" drop\n';
			if (length(proxy_cidrs.v6) > 0)
				s += '\t\tip6 saddr @sched_block_clients6 ip6 daddr @proxy_cidrs6 counter name "cnt_sched_block" drop\n';
		}
		s += '\t}\n';
	}

	if (want_dns_hijack) {
		s += '\tchain dns_hijack {\n';
		s += '\t\ttype nat hook prerouting priority dstnat; policy accept;\n';
		s += '\t\tiifname @source_ifaces fib daddr type != local udp dport 53 redirect to :53\n';
		s += '\t\tiifname @source_ifaces fib daddr type != local tcp dport 53 redirect to :53\n';
		s += '\t}\n';
	}
	if (want_doh_block) {
		s += '\tchain doh_block {\n';
		s += '\t\ttype filter hook forward priority -10; policy accept;\n';
		s += '\t\tiifname @source_ifaces ip daddr @doh4 meta l4proto { tcp, udp } th dport { 443, 853 } drop\n';
		if (v6)
			s += '\t\tiifname @source_ifaces ip6 daddr @doh6 meta l4proto { tcp, udp } th dport { 443, 853 } drop\n';
		s += '\t}\n';
	}
	s += '}\n';
	let tbl_idx = (caps && caps.iproute2) ? caps.iproute2.table_index : AUTO_REDIRECT_TABLE;
	let in_mark = (caps && caps.marks) ? caps.marks.input_mark_int : AUTO_REDIRECT_INPUT_MARK;
	return { text: s, mark: in_mark, table: tbl_idx, ipv6: v6, has_sched_sets: want_sched };
}

// ---------- main entry ----------

function build(cfg, ctx) {
	let E = [];
	let W = [];
	let g = cfg.global || {};
	let v12 = is_v12(ctx);
	let v13 = is_v13(ctx);
	let v14 = is_v14(ctx);
	let low = ctx.low_ram;
	let mode = g.intercept_mode || 'tproxy';
	if (mode != 'tproxy' && mode != 'tun' && mode != 'tun_auto')
		mode = 'tproxy';
	let tun_auto_caps = detect_tun_auto_capabilities(ctx.engine, cfg, ctx.current_net || null);
	if (low && mode != 'tproxy') {
		if (mode == 'tun_auto') {
			push(E, 'Low-RAM profile is active (<=128 MiB): TUN Auto Redirect is unavailable; switch low_ram_mode or use TPROXY');
		} else {
			mode = 'tproxy';
			push(W, 'Low-RAM profile: forcing TPROXY interception (no TUN/gVisor)');
		}
	}
	if ((mode == 'tun' || mode == 'tun_auto') && !fs.access('/dev/net/tun', 'r')) {
		push(W, 'TUN device /dev/net/tun not found (install kmod-tun before applying TUN mode)');
	}
	let ob = build_outbounds(cfg, ctx, W, E);
	let known = {};
	let ks = keys(ob.tags);
	for (let i = 0; i < length(ks); i++)
		known[ob.tags[ks[i]]] = true;
	for (let i = 0; i < length(ob.outbounds); i++)
		known[ob.outbounds[i].tag] = true;
	for (let i = 0; i < length(ob.endpoints); i++)
		known[ob.endpoints[i].tag] = true;
	validate_detour_graph(ob.deps, known, E);

	// IPv6 effective status
	let ipv6 = g.ipv6_mode || 'prefer_v4';
	let v6_requested = (ipv6 != 'disable');
	let v6_effective = v6_requested && (ctx.ipv6_available != false);
	if (v6_requested && !v6_effective)
		push(W, 'IPv6 отключён в ядре системы — IPv6-адресация TUN/FakeIP/ip6-правила пропущены');

	let fakeip = (g.dns_mode || 'fakeip') == 'fakeip';
	let sel = analyze_selective_scope(cfg, ctx, ob, fakeip, v6_effective, W);
	let sched_plan = compute_schedule_plan(cfg, ctx, sel.effective_scope, W);

	let tun_auto_compat = null;
	if (mode == 'tun_auto') {
		tun_auto_compat = check_tun_auto_compatibility(cfg, ctx, ob, sel, tun_auto_caps, sched_plan);
		for (let i = 0; i < length(tun_auto_compat.blocking); i++) {
			let b = tun_auto_compat.blocking[i];
			push(E, '[TUN Auto Redirect] ' + b.title + ': ' + b.detail + (b.recommendation ? (' ' + b.recommendation) : ''));
		}
		for (let i = 0; i < length(tun_auto_compat.warnings); i++) {
			let wi = tun_auto_compat.warnings[i];
			push(W, '[TUN Auto Redirect] ' + wi.title + ': ' + wi.detail);
		}
	}

	let rs_used = {};
	let rr = build_route_rules(cfg, ctx, ob, W, E, rs_used, sched_plan);

	// DNS
	let fakeip_v4 = (g.fakeip_range && is_valid_cidr(g.fakeip_range)) ? g.fakeip_range : '198.18.0.0/15';
	let fakeip_v6 = (g.dns_fakeip_v6 && is_valid_cidr(g.dns_fakeip_v6) && index(g.dns_fakeip_v6, ':') >= 0) ? g.dns_fakeip_v6 : 'fc00::/18';
	let dns_proto = g.dns_protocol || 'doh';
	let dns_via_vpn = is_on(g.dns_via_vpn, false);
	let proxy_detour = null;
	if (dns_via_vpn) {
		let dref = g.dns_via_vpn_outbound || '';
		if (dref != '' && dref != 'direct' && dref != 'block') {
			if (substr(dref, 0, 6) == 'iface:') {
				let dev = substr(dref, 6);
				if (is_valid_ifname(dev)) {
					if (!ob.tags[dref]) {
						let itag = 'iface_' + sanitize_tag_part(dev);
						let base_itag = itag;
						let ic = 1;
						while (ob.tags[itag] || itag == 'direct') {
							ic++;
							itag = base_itag + '_' + ic;
						}
						push(ob.outbounds, { type: 'direct', tag: itag, bind_interface: dev });
						ob.tags[dref] = itag;
					}
					proxy_detour = ob.tags[dref];
				}
			} else if (ob.tags[dref]) {
				proxy_detour = ob.tags[dref];
			} else {
				push(W, 'dns_via_vpn_outbound "' + dref + '" not found/disabled, falling back to first proxy');
			}
		}
		if (!proxy_detour)
			proxy_detour = ob.first_proxy;
	}
	let bootstrap_list = as_list(g.dns_bootstrap_list);
	let bootstrap_ip = (g.dns_bootstrap_mode == 'custom' && length(bootstrap_list) > 0)
		? bootstrap_list[0]
		: (g.bootstrap_dns || '1.1.1.1');
	let raw_upstreams = as_list(g.dns_servers);
	if (!length(raw_upstreams))
		raw_upstreams = [g.remote_dns || 'https://cloudflare-dns.com/dns-query'];
	let upstream_urls = [];
	let seen_urls = {};
	for (let i = 0; i < length(raw_upstreams); i++) {
		let u = normalize_dns_url(raw_upstreams[i], dns_proto);
		if (u != '' && !seen_urls[u]) {
			seen_urls[u] = true;
			push(upstream_urls, u);
		}
	}
	if (!length(upstream_urls)) {
		upstream_urls = ['https://cloudflare-dns.com/dns-query'];
		seen_urls['https://cloudflare-dns.com/dns-query'] = true;
	}
	let dns_strategy = g.dns_list_strategy || 'parallel';
	let fb_raw = trim('' + (g.dns_fallback_server || ''));
	let fb_url = '';
	if (fb_raw != '') {
		let u = normalize_dns_url(fb_raw, dns_proto);
		if (u != '' && !seen_urls[u])
			fb_url = u;
	}
	let total_remote = length(upstream_urls) + (fb_url != '' ? 1 : 0);
	let use_lx_group = v12 && is_lx_engine(ctx) && total_remote > 1;
	let skip_dnsmasq = is_on(g.skip_dnsmasq, false);
	let extra_dns_bindings = [];

	let dns_local_mode = trim('' + (g.dns_local_mode || 'auto'));
	if (dns_local_mode == '')
		dns_local_mode = 'auto';
	let servers = [];
	push(servers, make_dns_server('dns_bootstrap', dns_udp_url(bootstrap_ip), null, null, v12));
	if (dns_local_mode == 'dhcp') {
		if (v12) {
			let dhcp_srv = { type: 'dhcp', tag: 'dns_local' };
			if (g.wan_iface && g.wan_iface != '' && g.wan_iface != 'auto' && is_valid_ifname(g.wan_iface))
				dhcp_srv.interface = g.wan_iface;
			push(servers, dhcp_srv);
		} else {
			push(W, 'dns_local_mode=dhcp requires sing-box 1.12+, falling back to auto');
			push(servers, make_dns_server('dns_local', effective_local_dns(g, ctx, W), null, 'dns_bootstrap', v12));
		}
	} else if (dns_local_mode == 'local') {
		if (v12)
			push(servers, { type: 'local', tag: 'dns_local' });
		else
			push(servers, { tag: 'dns_local', address: 'local' });
	} else {
		push(servers, make_dns_server('dns_local', effective_local_dns(g, ctx, W), null, 'dns_bootstrap', v12));
	}
	if (use_lx_group) {
		let remote_tags = [];
		for (let i = 0; i < length(upstream_urls); i++) {
			let rtag = 'dns_remote_' + i;
			push(servers, make_dns_server(rtag, upstream_urls[i], proxy_detour, 'dns_bootstrap', v12));
			push(remote_tags, rtag);
		}
		if (fb_url != '') {
			push(servers, make_dns_server('dns_fallback', fb_url, proxy_detour, 'dns_bootstrap', v12));
			push(remote_tags, 'dns_fallback');
		}
		let grp = { type: 'group', tag: 'dns_remote', servers: remote_tags, error_ttl: '1m' };
		if (dns_strategy == 'fallback') {
			grp.mode = 'stable';
		} else if (dns_strategy == 'probe') {
			grp.mode = 'fastest';
			grp.win_ttl = '2m';
		} else {
			grp.mode = 'parallel';
		}
		push(servers, grp);
	} else {
		push(servers, make_dns_server('dns_remote', upstream_urls[0], proxy_detour, 'dns_bootstrap', v12));
		let extra_tags = [];
		let max_upstreams = (fb_url != '') ? 3 : 4;
		for (let i = 1; i < length(upstream_urls) && i < max_upstreams; i++) {
			let rtag = 'dns_remote_' + i;
			push(servers, make_dns_server(rtag, upstream_urls[i], proxy_detour, 'dns_bootstrap', v12));
			push(extra_tags, rtag);
		}
		if (fb_url != '') {
			push(servers, make_dns_server('dns_fallback', fb_url, proxy_detour, 'dns_bootstrap', v12));
			if (1 + length(extra_tags) < 4)
				push(extra_tags, 'dns_fallback');
		}
		if (length(extra_tags) > 0) {
			if (!skip_dnsmasq) {
				for (let i = 0; i < length(extra_tags); i++) {
					push(extra_dns_bindings, {
						server_tag: extra_tags[i],
						in_tag: 'dns-in-' + (i + 1),
						port: DNS_PORT + i + 1
					});
				}
			} else {
				push(W, 'Multi-server DNS strategy (' + dns_strategy + ') without dnsmasq (skip_dnsmasq=1) requires sing-box-lx; using primary DNS server only');
			}
		}
	}
	let ru_mode = g.dns_ru_mode || (is_on(g.exclude_ru_default, true) ? 'isp' : 'proxy');
	if (ru_mode == 'yandex')
		push(servers, make_dns_server('dns_yandex', 'udp://77.88.8.8', null, null, v12));

	let zone_forwards = [];
	let zf_raw = as_list(g.dns_zone_forwards);
	let dns_conf_extra = '';
	for (let i = 0; i < length(zf_raw); i++) {
		let parts = split(trim(zf_raw[i]), /[ \t]+/);
		if (length(parts) >= 2 && match(parts[0], /^[A-Za-z0-9._-]+$/) && is_valid_ip(parts[1])) {
			let z_zone = lc(parts[0]);
			let z_srv = parts[1];
			let z_tag = 'dns_zone_' + i;
			push(servers, make_dns_server(z_tag, dns_udp_url(z_srv), null, null, v12));
			push(zone_forwards, { zone: z_zone, server_ip: z_srv, tag: z_tag });
			dns_conf_extra += 'server=/' + z_zone + '/' + z_srv + '\n';
		}
	}

	// Custom static hosts (domain=ip or domain ip)
	let custom_hosts_map = {};
	let ch_raw = as_list(g.dns_custom_hosts);
	for (let i = 0; i < length(ch_raw); i++) {
		let entry = trim('' + ch_raw[i]);
		if (entry == '')
			continue;
		let dom = '';
		let ip_part = '';
		let eq = index(entry, '=');
		if (eq > 0) {
			dom = lc(trim(substr(entry, 0, eq)));
			ip_part = trim(substr(entry, eq + 1));
		} else {
			let sp = split(entry, /[ \t]+/);
			if (length(sp) >= 2) {
				dom = lc(trim(sp[0]));
				ip_part = trim(sp[1]);
			}
		}
		if (dom == '' || !match(dom, /^[a-z0-9_]([a-z0-9_.-]*[a-z0-9_])?$/)) {
			push(W, 'dns_custom_hosts: invalid entry "' + entry + '"');
			continue;
		}
		let ips_cand = split(replace(ip_part, ';', ','), ',');
		for (let k = 0; k < length(ips_cand); k++) {
			let ip = trim(ips_cand[k]);
			if (!is_valid_ip(ip))
				continue;
			if (!custom_hosts_map[dom])
				custom_hosts_map[dom] = [];
			push(custom_hosts_map[dom], ip);
		}
	}
	let host_domains = sort(keys(custom_hosts_map));
	if (length(host_domains) > 0) {
		for (let i = 0; i < length(host_domains); i++)
			custom_hosts_map[host_domains[i]] = uniq(custom_hosts_map[host_domains[i]]);
		if (v12) {
			push(servers, { type: 'hosts', tag: 'dns_hosts', predefined: custom_hosts_map });
		} else {
			push(W, 'dns_custom_hosts: sing-box 1.11 lacks hosts DNS server, emitting dnsmasq address entries');
			for (let i = 0; i < length(host_domains); i++) {
				let hd = host_domains[i];
				let hips = custom_hosts_map[hd];
				for (let k = 0; k < length(hips); k++)
					dns_conf_extra += 'address=/' + hd + '/' + hips[k] + '\n';
			}
		}
	}

	let dns = { servers: servers, rules: [], final: 'dns_remote' };
	let dns_strategy_mode = trim('' + (g.dns_strategy || 'auto'));
	if (dns_strategy_mode != '' && dns_strategy_mode != 'auto') {
		if ((dns_strategy_mode == 'ipv6_only' || dns_strategy_mode == 'prefer_ipv6') && !v6_effective) {
			push(W, 'dns_strategy ' + g.dns_strategy + ' downgraded to ipv4_only because IPv6 is disabled/unavailable');
			dns.strategy = 'ipv4_only';
		} else {
			dns.strategy = dns_strategy_mode;
		}
	} else if (!v6_effective)
		dns.strategy = 'ipv4_only';
	else if (ipv6 == 'prefer_v4')
		dns.strategy = 'prefer_ipv4';
	if (is_on(g.dns_disable_cache, false))
		dns.disable_cache = true;
	let cache_cap = int(g.dns_cache_capacity || 0);
	if (cache_cap > 0)
		dns.cache_capacity = cache_cap;
	if (!v14 && !dns.disable_cache && is_on(g.dns_independent_cache, true))
		dns.independent_cache = true;
	if (is_on(g.dns_reverse_mapping, true))
		dns.reverse_mapping = true;
	if (is_on(g.dns_disable_expire, false))
		dns.disable_expire = true;
	let opt_cache = is_on(g.dns_optimistic_cache, false);
	if (opt_cache) {
		if (!v14) {
			push(W, 'dns_optimistic_cache requires sing-box 1.14+, ignored');
		} else if (dns.disable_cache == true || dns.disable_expire == true) {
			push(W, 'dns_optimistic_cache conflicts with disable_cache/disable_expire, ignored');
		} else {
			let opt_timeout = (g.dns_optimistic_timeout && g.dns_optimistic_timeout != '') ? g.dns_optimistic_timeout : '3d';
			dns.optimistic = { enabled: true, timeout: opt_timeout };
		}
	}
	let dns_timeout_s = int(g.dns_timeout || 0);
	if (dns_timeout_s > 0) {
		if (v14)
			dns.timeout = '' + dns_timeout_s + 's';
		else
			push(W, 'dns_timeout requires sing-box 1.14+, ignored');
	}
	let eff_ecs = (g.dns_client_subnet && is_valid_cidr(g.dns_client_subnet))
		? g.dns_client_subnet
		: ((g.dns_ecs && is_valid_cidr(g.dns_ecs)) ? g.dns_ecs : '');
	if (eff_ecs != '')
		dns.client_subnet = eff_ecs;

	let proxy_dns_server = 'dns_remote';
	if (fakeip) {
		if (v12) {
			let fip = { type: 'fakeip', tag: 'dns_fakeip', inet4_range: fakeip_v4 };
			if (v6_effective)
				fip.inet6_range = fakeip_v6;
			push(servers, fip);
		} else {
			push(servers, { tag: 'dns_fakeip', address: 'fakeip' });
			let fip11 = { enabled: true, inet4_range: fakeip_v4 };
			if (v6_effective)
				fip11.inet6_range = fakeip_v6;
			dns.fakeip = fip11;
		}
		proxy_dns_server = 'dns_fakeip';
	}
	let dns_sched_reject_sets_ok = filter_dns_rulesets(rr.dns_sched_reject_sets || [], ctx);
	let dns_reject_sets_ok = filter_dns_rulesets(rr.dns_reject_sets || [], ctx);
	let dns_block_doms = normalize_domains_list(as_list(g.dns_block_domains));
	let dns_block_sets_raw = [];
	let dns_block_sets_seen = {};
	let block_rs_list = as_list(g.dns_block_rulesets);
	for (let i = 0; i < length(block_rs_list); i++) {
		let bid = block_rs_list[i];
		if (ctx.catalog[bid]) {
			let btag = rs_tag_catalog(bid);
			rs_used[btag] = true;
			if (!dns_block_sets_seen[btag]) {
				dns_block_sets_seen[btag] = true;
				push(dns_block_sets_raw, btag);
			}
		}
	}
	let dns_block_sets_ok = filter_dns_rulesets(uniq(dns_block_sets_raw), ctx);
	let has_dns_reject = (length(rr.dns_sched_reject_domains || []) > 0 || length(dns_sched_reject_sets_ok) > 0 ||
		length(rr.dns_reject_domains || []) > 0 || length(dns_reject_sets_ok) > 0 ||
		length(dns_block_doms) > 0 || length(dns_block_sets_ok) > 0);
	if (!v12 && has_dns_reject)
		push(servers, { tag: 'dns_block', address: dns_reject_rcode(g.dns_reject_method) });
	let dns_reject_action = make_dns_reject_action(g.dns_reject_method, v12);
	let rewrite_ttl = int(g.dns_rewrite_ttl || 0);

	// DNS rules (priority order: HTTPS/SVCB RR block -> AAAA block -> custom hosts -> zone forwards -> active schedule DNS reject -> block rules -> force direct -> fakeip excludes -> force proxy -> direct domains -> AdBlock/reject -> RU -> section rules)
	if (is_on(g.dns_block_https_rr, false)) {
		if (v12)
			push(dns.rules, { query_type: ['HTTPS', 'SVCB'], action: 'predefined', rcode: 'NOERROR' });
		else
			push(dns.rules, { query_type: ['HTTPS', 'SVCB'], action: 'reject' });
	}
	if (is_on(g.dns_block_aaaa, false)) {
		if (v12)
			push(dns.rules, { query_type: ['AAAA'], action: 'predefined', rcode: 'NOERROR' });
		else
			push(dns.rules, { query_type: ['AAAA'], action: 'reject' });
	}
	if (v12 && length(host_domains) > 0)
		push(dns.rules, { domain: host_domains, server: 'dns_hosts' });
	for (let i = 0; i < length(zone_forwards); i++)
		push(dns.rules, with_rewrite_ttl({ domain_suffix: [zone_forwards[i].zone], server: zone_forwards[i].tag }, rewrite_ttl));
	if (length(rr.dns_sched_reject_domains || [])) {
		let srm = split_domain_matchers(rr.dns_sched_reject_domains);
		if (length(keys(srm)))
			push(dns.rules, merge(srm, dns_reject_action));
	}
	if (length(dns_sched_reject_sets_ok))
		push(dns.rules, merge({ rule_set: dns_sched_reject_sets_ok }, dns_reject_action));
	if (length(dns_block_doms)) {
		let bdm = split_domain_matchers(dns_block_doms);
		if (length(keys(bdm)))
			push(dns.rules, merge(bdm, dns_reject_action));
	}
	if (length(dns_block_sets_ok))
		push(dns.rules, merge({ rule_set: dns_block_sets_ok }, dns_reject_action));
	let force_direct_doms = normalize_domains_list(as_list(g.dns_force_direct_domains));
	if (length(force_direct_doms)) {
		let fdm = split_domain_matchers(force_direct_doms);
		if (length(keys(fdm)))
			push(dns.rules, with_rewrite_ttl(merge(fdm, { server: 'dns_local' }), rewrite_ttl));
	}
	if (fakeip) {
		let fakeip_excl_doms = normalize_domains_list(as_list(g.dns_fakeip_exclude_domains));
		if (length(fakeip_excl_doms)) {
			let fem = split_domain_matchers(fakeip_excl_doms);
			if (length(keys(fem)))
				push(dns.rules, with_rewrite_ttl(merge(fem, { server: 'dns_remote' }), rewrite_ttl));
		}
	}
	let fakeip_qtypes = v6_effective ? ['A', 'AAAA'] : ['A'];
	let proxy_dns_rule = fakeip ? { server: proxy_dns_server, query_type: fakeip_qtypes } : with_rewrite_ttl({ server: proxy_dns_server }, rewrite_ttl);
	let force_proxy_doms = normalize_domains_list(as_list(g.dns_force_proxy_domains));
	if (length(force_proxy_doms)) {
		let fpm = split_domain_matchers(force_proxy_doms);
		if (length(keys(fpm)))
			push(dns.rules, merge(fpm, proxy_dns_rule));
	}
	if (length(rr.dns_direct_domains)) {
		let ddm = split_domain_matchers(rr.dns_direct_domains);
		if (length(keys(ddm)))
			push(dns.rules, with_rewrite_ttl(merge(ddm, { server: 'dns_local' }), rewrite_ttl));
	}
	if (length(rr.dns_reject_domains || [])) {
		let rdm = split_domain_matchers(rr.dns_reject_domains);
		if (length(keys(rdm)))
			push(dns.rules, merge(rdm, dns_reject_action));
	}
	if (length(dns_reject_sets_ok))
		push(dns.rules, merge({ rule_set: dns_reject_sets_ok }, dns_reject_action));
	if (ru_mode == 'yandex')
		push(dns.rules, with_rewrite_ttl({ domain_suffix: ['ru', 'su', 'xn--p1ai'], server: 'dns_yandex' }, rewrite_ttl));
	else if (ru_mode == 'isp')
		push(dns.rules, with_rewrite_ttl({ domain_suffix: ['ru', 'su', 'xn--p1ai'], server: 'dns_local' }, rewrite_ttl));
	let dns_direct_sets_ok = filter_dns_rulesets(rr.dns_direct_sets, ctx);
	if (length(dns_direct_sets_ok))
		push(dns.rules, with_rewrite_ttl({ rule_set: dns_direct_sets_ok, server: 'dns_local' }, rewrite_ttl));
	if (length(rr.dns_proxy_domains)) {
		let dpm = split_domain_matchers(rr.dns_proxy_domains);
		if (length(keys(dpm)))
			push(dns.rules, merge(dpm, proxy_dns_rule));
	}
	let dns_proxy_sets_ok = filter_dns_rulesets(rr.dns_proxy_sets, ctx);
	if (length(dns_proxy_sets_ok))
		push(dns.rules, merge({ rule_set: dns_proxy_sets_ok }, proxy_dns_rule));
	for (let i = 0; i < length(extra_dns_bindings); i++) {
		let b = extra_dns_bindings[i];
		push(dns.rules, { inbound: [b.in_tag], server: b.server_tag });
	}
	if (rewrite_ttl > 0 && !fakeip)
		push(dns.rules, { query_type: ['A', 'AAAA'], server: 'dns_remote', rewrite_ttl: rewrite_ttl });
	if (!length(dns.rules))
		delete dns.rules;

	// inbounds
	let inbounds = [{ type: 'direct', tag: 'dns-in', listen: '127.0.0.1', listen_port: DNS_PORT }];
	let dns_in_tags = ['dns-in'];
	for (let i = 0; i < length(extra_dns_bindings); i++) {
		let b = extra_dns_bindings[i];
		push(inbounds, { type: 'direct', tag: b.in_tag, listen: '127.0.0.1', listen_port: b.port });
		push(dns_in_tags, b.in_tag);
	}
	let update_ref = trim('' + (g.geo_update_outbound || ''));
	let update_tag = '';
	if (update_ref != '' && update_ref != 'direct') {
		if (ob.tags[update_ref]) {
			update_tag = ob.tags[update_ref];
		} else {
			for (let i = 0; i < length(cfg.sections); i++) {
				if (cfg.sections[i].id == update_ref) {
					let section_ref = cfg.sections[i].balancer_ref || cfg.sections[i].outbound_ref || '';
					if (ob.tags[section_ref])
						update_tag = ob.tags[section_ref];
					break;
				}
			}
		}
		if (substr(update_ref, 0, 6) == 'iface:' && update_tag == '') {
			let dev = substr(update_ref, 6);
			if (is_valid_ifname(dev)) {
				update_tag = 'internal_update_iface';
				push(ob.outbounds, { type: 'direct', tag: update_tag, bind_interface: dev });
			}
		}
		if (update_tag != '')
			push(inbounds, { type: 'mixed', tag: 'internal-update-in', listen: '127.0.0.1', listen_port: 10809 });
		else
			push(W, 'geo_update_outbound "' + update_ref + '" not found/disabled; updates will use direct connection fallback');
	}
	let tun_auto_include = null;
	let tun_stack_effective = '';
	let multi_queue = false;
	let udp_nat_max = int(g.udp_nat_max || 0);
	let nfqueue = mode == 'tun_auto' ? int(g.tun_auto_nfqueue || 0) : 0;
	if (udp_nat_max > 0 && !v14)
		push(E, 'Лимит UDP NAT требует sing-box 1.14 или новее');
	if (nfqueue > 0 && !v13)
		push(E, 'Выбор номера NFQUEUE требует sing-box 1.13 или новее');
	let tun_stack = mode == 'tun_auto' ? (g.tun_auto_stack || 'system') : (g.tun_stack || 'mixed');
	let tun_stack_fields = function(inbound) {
		tun_stack_effective = tun_stack;
		if (tun_stack == 'native') {
			if (!tun_auto_caps.sb_native_tun)
				push(E, 'Нативный стек TUN требует sing-box 1.15.0-alpha.3 или новее');
			multi_queue = is_on(g.tun_multi_queue, false);
			if (multi_queue && !tun_auto_caps.tun_multi_queue_kernel)
				push(E, 'Для multi_queue нужен TUN на Linux 3.8 или новее');
			if (multi_queue)
				inbound.multi_queue = true;
		} else {
			let has_gvisor = !(ctx.engine && ctx.engine.found && ctx.engine.features && !ctx.engine.features.with_gvisor);
			if ((tun_stack == 'mixed' || tun_stack == 'gvisor') && !has_gvisor) {
				push(W, 'tun_stack ' + tun_stack + ' requires with_gvisor (not available in this sing-box build), falling back to system');
				tun_stack_effective = 'system';
			}
			inbound.stack = tun_stack_effective;
		}
	};
	if (mode == 'tproxy') {
		let tfo = is_on(g.tcp_fast_open, false);
		let mptcp = is_on(g.tcp_multi_path, false);
		let ufrag = is_on(g.udp_fragment, false);
		let tp_in = { type: 'tproxy', tag: 'tproxy-in', listen: v6_effective ? '::' : '0.0.0.0', listen_port: int(g.tproxy_port || 10805) };
		if (tfo)
			tp_in.tcp_fast_open = true;
		if (mptcp)
			tp_in.tcp_multi_path = true;
		if (ufrag)
			tp_in.udp_fragment = true;
		if (v14 && udp_nat_max > 0)
			tp_in.udp_nat_max = udp_nat_max;
		push(inbounds, tp_in);
	} else if (mode == 'tun_auto') {
		let tun_mtu = int(g.tun_mtu || 1500);
		if (tun_mtu < 1280)
			tun_mtu = 1280;
		else if (tun_mtu > 9000)
			tun_mtu = 9000;
		let addr = ['172.19.0.1/30'];
		if (v6_effective)
			push(addr, 'fdfe:dcba:9876::1/126');
		let tun_in = {
			type: 'tun',
			tag: 'tun-in',
			interface_name: g.tun_iface || 'singtun0',
			address: addr,
			auto_route: true,
			auto_redirect: true,
			strict_route: is_on(g.tun_auto_strict_route, false),
			iproute2_table_index: tun_auto_caps.iproute2.table_index,
			iproute2_rule_index: tun_auto_caps.iproute2.rule_index,
			auto_redirect_input_mark: tun_auto_caps.marks.input_mark,
			auto_redirect_output_mark: tun_auto_caps.marks.output_mark,
			mtu: tun_mtu
		};
		tun_stack_fields(tun_in);
		if (v13) {
			tun_in.auto_redirect_reset_mark = tun_auto_caps.marks.reset_mark;
			tun_in.auto_redirect_iproute2_fallback_rule_index = tun_auto_caps.iproute2.fallback_rule_index;
			if (is_on(g.tun_auto_exclude_mptcp, false))
				tun_in.exclude_mptcp = true;
			if (nfqueue > 0)
				tun_in.auto_redirect_nfqueue = nfqueue;
		}
		if (v14) {
			// Keep dnsmasq + Observatory dns_hijack as the single owner of port 53.
			tun_in.dns_mode = 'disabled';
			if (tun_auto_compat && length(tun_auto_compat.exclude_macs) > 0)
				tun_in.exclude_mac_address = tun_auto_compat.exclude_macs;
			if (udp_nat_max > 0)
				tun_in.udp_nat_max = udp_nat_max;
		} else if (tun_stack_effective == 'gvisor') {
			tun_in.endpoint_independent_nat = true;
		}
		if (tun_auto_compat && length(tun_auto_compat.exclude_ifaces) > 0) {
			tun_in.exclude_interface = tun_auto_compat.exclude_ifaces;
		} else if (tun_auto_compat && length(tun_auto_compat.include_ifaces) > 0) {
			tun_in.include_interface = tun_auto_compat.include_ifaces;
		}
		if (tun_auto_compat && tun_auto_compat.use_rs_include) {
			// IMPORTANT: sing-tun intersects route_address and route_address_set, so emit ONLY route_address_set.
			let all_cidrs = uniq(concat(tun_auto_compat.include_cidrs_v4 || [], tun_auto_compat.include_cidrs_v6 || []));
			tun_auto_include = {
				tag: TUN_AUTO_RS_TAG,
				json_path: RS_DIR + '/' + TUN_AUTO_RS_TAG + '.json',
				srs_path: RS_DIR + '/' + TUN_AUTO_RS_TAG + '.srs',
				content: sprintf('%J\n', { version: 3, rules: [{ ip_cidr: all_cidrs }] }),
				cidr_count: length(all_cidrs)
			};
			tun_in.route_address_set = [TUN_AUTO_RS_TAG];
		} else if (tun_auto_compat && length(tun_auto_compat.route_address) > 0) {
			tun_in.route_address = tun_auto_compat.route_address;
		}
		if (tun_auto_compat && length(tun_auto_compat.route_exclude_address) > 0)
			tun_in.route_exclude_address = tun_auto_compat.route_exclude_address;
		push(inbounds, tun_in);
	} else {
		let tun_mtu = int(g.tun_mtu || 1500);
		if (tun_mtu < 1280)
			tun_mtu = 1280;
		else if (tun_mtu > 9000)
			tun_mtu = 9000;
		let addr = ['172.19.0.1/30'];
		if (v6_effective)
			push(addr, 'fdfe:dcba:9876::1/126');
		let tun_in = {
			type: 'tun',
			tag: 'tun-in',
			interface_name: g.tun_iface || 'singtun0',
			address: addr,
			auto_route: false,
			strict_route: false,
			mtu: tun_mtu
		};
		tun_stack_fields(tun_in);
		if (!v14)
			tun_in.endpoint_independent_nat = true;
		else if (udp_nat_max > 0)
			tun_in.udp_nat_max = udp_nat_max;
		push(inbounds, tun_in);
	}

	// rules: DNS inbound must reach hijack-dns before everything else
	let rules = [{ inbound: dns_in_tags, action: 'hijack-dns' }];
	if (update_tag != '')
		push(rules, { inbound: ['internal-update-in'], action: 'route', outbound: update_tag });
	for (let i = 0; i < length(rr.rules); i++)
		push(rules, rr.rules[i]);

	// rule_set definitions
	let rs_defs = [];
	for (let i = 0; i < length(rr.dns_proxy_sets); i++)
		rs_used[rr.dns_proxy_sets[i]] = true;
	for (let i = 0; i < length(rr.dns_direct_sets); i++)
		rs_used[rr.dns_direct_sets[i]] = true;
	for (let i = 0; i < length(rr.dns_reject_sets || []); i++)
		rs_used[rr.dns_reject_sets[i]] = true;
	for (let i = 0; i < length(rr.dns_sched_reject_sets || []); i++)
		rs_used[rr.dns_sched_reject_sets[i]] = true;
	let rs_tags = sort(keys(rs_used));
	for (let i = 0; i < length(rs_tags); i++) {
		let info = rs_info(ctx, rs_tags[i]);
		push(rs_defs, { type: 'local', tag: rs_tags[i], format: info.format, path: info.path });
	}
	if (tun_auto_include)
		push(rs_defs, { type: 'local', tag: tun_auto_include.tag, format: 'source', path: tun_auto_include.json_path });

	// IMPORTANT: route.default_mark conflicts with tun.auto_redirect in sing-box!
	let route = (mode == 'tun_auto')
		? { rules: rules, final: 'direct' }
		: { rules: rules, final: 'direct', default_mark: SINGBOX_MARK };
	if (length(rs_defs))
		route.rule_set = rs_defs;
	if (v12)
		route.default_domain_resolver = 'dns_bootstrap';
	if (g.wan_iface && g.wan_iface != '' && g.wan_iface != 'auto' && is_valid_ifname(g.wan_iface))
		route.default_interface = g.wan_iface;
	else if (mode == 'tun_auto')
		route.auto_detect_interface = true;

	let experimental = { clash_api: { external_controller: g.clash_api_listen || '127.0.0.1:9090', secret: g.clash_api_secret || '' } };
	if (!low || fakeip)
		experimental.cache_file = { enabled: true, path: RUN_DIR + '/cache.db', store_fakeip: fakeip };
	if (is_on(g.dns_store_rdrc, false)) {
		if (!experimental.cache_file)
			experimental.cache_file = { enabled: true, path: RUN_DIR + '/cache.db', store_fakeip: fakeip };
		if (v14) {
			experimental.cache_file.store_dns = true;
		} else {
			experimental.cache_file.store_rdrc = true;
			experimental.cache_file.rdrc_timeout = (g.dns_rdrc_timeout && g.dns_rdrc_timeout != '') ? g.dns_rdrc_timeout : '7d';
		}
	}

	let conf = {
		log: { level: low ? 'error' : (g.log_level || 'warn'), timestamp: true },
		dns: dns,
		inbounds: inbounds,
		outbounds: ob.outbounds,
		route: route,
		experimental: experimental
	};
	if (length(ob.endpoints))
		conf.endpoints = ob.endpoints;

	let nft = (mode == 'tun_auto')
		? build_nft_tun_auto(cfg, ctx, v6_effective, fakeip, fakeip_v4, fakeip_v6, sel, sched_plan, tun_auto_caps)
		: build_nft(cfg, ctx, mode, W, v6_effective, fakeip, fakeip_v4, fakeip_v6, ob, sel, sched_plan);

	// RealIP selective nftset rules for dnsmasq
	let dns_nftset_conf = '';
	if (mode != 'tun_auto' && sel.effective_scope == 'selective_realip_nftset') {
		let target_sets = v6_effective
			? '4#inet#truba_proxy#proxy_dyn4,6#inet#truba_proxy#proxy_dyn6'
			: '4#inet#truba_proxy#proxy_dyn4';
		let ndoms = sel.nftset_domains || [];
		for (let i = 0; i < length(ndoms); i += 10) {
			let end = (i + 10 < length(ndoms)) ? (i + 10) : length(ndoms);
			let grp = [];
			for (let k = i; k < end; k++)
				push(grp, ndoms[k]);
			if (length(grp))
				dns_nftset_conf += 'nftset=/' + join('/', grp) + '/' + target_sets + '\n';
		}
	}

	let dns_ttl = int(g.dns_ttl || 60);
	let dns_servers_conf = 'server=127.0.0.1#' + DNS_PORT + '\n';
	for (let i = 0; i < length(extra_dns_bindings); i++)
		dns_servers_conf += 'server=127.0.0.1#' + extra_dns_bindings[i].port + '\n';
	let dns_strategy_conf = '';
	if (length(extra_dns_bindings) > 0) {
		if (dns_strategy == 'parallel')
			dns_strategy_conf = 'all-servers\n';
		else if (dns_strategy == 'fallback')
			dns_strategy_conf = 'strict-order\n';
	}
	let dns_conf = '# truba_proxy split-dns (generated, RAM only)\n' +
		'no-resolv\n' +
		dns_conf_extra +
		dns_nftset_conf +
		(dns_ttl > 0 ? ('max-cache-ttl=' + dns_ttl + '\n') : '') +
		dns_strategy_conf +
		dns_servers_conf;

	return {
		ok: length(E) == 0,
		errors: E,
		warnings: W,
		config: conf,
		config_json: to_json(conf),
		nft: nft.text,
		dns_conf: dns_conf,
		net: {
			mode: mode,
			mark: nft.mark,
			singbox_mark: (mode == 'tun_auto') ? tun_auto_caps.marks.output_mark_int : SINGBOX_MARK,
			table: nft.table,
			ipv6: nft.ipv6,
			tun_iface: g.tun_iface || 'singtun0',
			tproxy_port: int(g.tproxy_port || 10805),
			dns_hijack: is_on(g.dns_hijack, true),
			fakeip: fakeip,
			dns_mode: fakeip ? 'fakeip' : 'realip',
			intercept_scope: sel.raw_scope,
			effective_scope: (mode == 'tun_auto' && tun_auto_compat) ? tun_auto_compat.effective_scope : sel.effective_scope,
			exclude_ru_priority: g.exclude_ru_priority,
			effective_scope_reason_code: sel.scope_diag ? sel.scope_diag.reason_code : '',
			effective_scope_reason: sel.scope_diag ? (sel.scope_diag.reason_detail || sel.scope_diag.reason_title || '') : '',
			scope_diag: sel.scope_diag || null,
			proxy_cidrs_count: length(sel.proxy_cidrs.v4) + length(sel.proxy_cidrs.v6),
			nftset_domains_count: (mode == 'tun_auto') ? 0 : length(sel.nftset_domains || []),
			router_traffic_mode: g.router_traffic_mode || 'sections',
			skip_dnsmasq: is_on(g.skip_dnsmasq, false),
			offload_mode: g.offload_mode || 'auto',
			fakeip_v4: fakeip ? fakeip_v4 : '',
			fakeip_v6: (fakeip && v6_effective) ? fakeip_v6 : '',
			tun_mtu: int(g.tun_mtu || 1500),
			tun_stack: (mode == 'tun_auto') ? ((g.tun_auto_stack && g.tun_auto_stack != '') ? g.tun_auto_stack : 'system') : (g.tun_stack || 'mixed'),
			tun_stack_effective: tun_stack_effective,
			tun_multi_queue: multi_queue,
			udp_nat_max: v14 ? udp_nat_max : 0,
			tun_auto_nfqueue: v13 ? nfqueue : 0,
			tcp_fast_open: is_on(g.tcp_fast_open, false),
			tcp_multi_path: is_on(g.tcp_multi_path, false),
			udp_fragment: is_on(g.udp_fragment, false),
			auto_redirect_owned: (mode == 'tun_auto'),
			singbox_nft_table: (mode == 'tun_auto') ? SINGBOX_NFT_TABLE : '',
			fw4_auto_redirect_file: (mode == 'tun_auto') ? FW4_AUTO_REDIRECT_FILE : '',
			tun_auto_table_index: (mode == 'tun_auto') ? tun_auto_caps.iproute2.table_index : 0,
			tun_auto_rule_index: (mode == 'tun_auto') ? tun_auto_caps.iproute2.rule_index : 0,
			tun_auto_fallback_rule_index: (mode == 'tun_auto' && v13) ? tun_auto_caps.iproute2.fallback_rule_index : 0,
			tun_auto_input_mark: (mode == 'tun_auto') ? tun_auto_caps.marks.input_mark : '',
			tun_auto_output_mark: (mode == 'tun_auto') ? tun_auto_caps.marks.output_mark : '',
			tun_auto_reset_mark: (mode == 'tun_auto' && v13) ? tun_auto_caps.marks.reset_mark : '',
			tun_auto_input_mark_int: (mode == 'tun_auto') ? tun_auto_caps.marks.input_mark_int : 0,
			tun_auto_output_mark_int: (mode == 'tun_auto') ? tun_auto_caps.marks.output_mark_int : 0,
			tun_auto_strict_route: (mode == 'tun_auto') ? is_on(g.tun_auto_strict_route, false) : false,
			tun_auto_has_sched_sets: (mode == 'tun_auto' && nft.has_sched_sets == true),
			tun_auto_rs_include: (mode == 'tun_auto' && tun_auto_include != null),
			tun_auto_compat_summary: (mode == 'tun_auto' && tun_auto_compat != null) ? summarize_tun_auto_compat(tun_auto_compat) : null
		},
		tun_auto_include: tun_auto_include,
		tun_auto_caps: tun_auto_caps,
		tun_auto_compat: tun_auto_compat,
		schedule_sig: sched_plan.active_sig,
		schedule_status: sched_plan.status_by_id,
		profile: { engine_variant: ctx.engine ? ctx.engine.engine_variant : null, version_family: ctx.engine ? ctx.engine.version_family : null, low_ram: low },
		rulesets: rs_tags
	};
}

export { collect_lan, collect_neighbors, collect_resolv, collect_router_ips, detect_ipv6_available, inspect_dnsmasq, detect_dnsmasq_nftset, expand_clients, compute_schedule_plan, diagnose_scope, detect_tun_auto_capabilities, check_tun_auto_compatibility, summarize_tun_auto_compat, build_outbounds, analyze_selective_scope, populate_local_rs_map, compile_source_json, load_catalog, load_sub_nodes, gather_ctx, list_to_ruleset, parse_geo_token, stage_persistent_assets, resolve_geo_file_path, http_get, is_srs, is_real_srs, write_ruleset_meta, mark_real_ruleset, resolve_ru_direct_ruleset, prepare_rulesets, validate_detour_graph, build };
