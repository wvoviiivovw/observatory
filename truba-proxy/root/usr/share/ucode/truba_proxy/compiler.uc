'use strict';

import * as fs from 'fs';
import { find_bin, run_cmd, run_cmd_status, sh_quote, read_trimmed, write_if_changed, ensure_dir, stage_file_to_ram, persist_file_from_ram, is_valid_ip, is_valid_ipv4, is_valid_ipv6, is_valid_cidr, is_valid_mac, is_valid_ifname, normalize_ports_spec, normalize_domain_token, normalize_domains_list, expand_mirror_urls, http_fetch_detailed } from 'truba_proxy.common';
import { parse_proxy_uri } from 'truba_proxy.uri_parser';
import { as_list, merge_geo_assets, resolve_geo_dir, resolve_persist_geo_dir, resolve_persist_rs_dir, resolve_persist_subs_dir, RAM_GEO_DIR, SUBS_DIR } from 'truba_proxy.config';

// truba-proxy owns fwmark bits 0..7 ONLY (mask 0x000000ff) and routing tables 100..119.
// 0x0fff0000 is owned by observatory_qos.uc and must never be touched here.
export const MARK_MASK = '0x000000ff';
export const MARK_KEEP = '0xffffff00';
export const TPROXY_MARK = 1;
export const TUN_MARK = 2;
export const SINGBOX_MARK = 4;
export const TPROXY_TABLE = 105;
export const TUN_TABLE = 106;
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

function collect_neighbors() {
	let map = {};
	let add = function(mac, ip) {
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
	let out = run_cmd('ip neigh show 2>/dev/null') || '';
	let lines = split(out, '\n');
	for (let i = 0; i < length(lines); i++) {
		let m = match(lines[i], /^([0-9a-fA-F:.]+) .*lladdr ([0-9a-fA-F:]{17})/);
		if (m && is_valid_ip(m[1]))
			add(m[2], m[1]);
	}
	let leases = null;
	try { leases = fs.readfile('/tmp/dhcp.leases'); } catch (e) { leases = null; }
	if (leases) {
		let ll = split(leases, '\n');
		for (let i = 0; i < length(ll); i++) {
			let f = split(trim(ll[i]), ' ');
			if (length(f) >= 3 && is_valid_mac(f[1]) && is_valid_ipv4(f[2]))
				add(f[1], f[2]);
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
	return {
		engine: engine || { found: false, version_family: '1.12+', features: {}, engine_variant: 'sing-box' },
		low_ram: low_ram == true,
		ipv6_available: detect_ipv6_available(),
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
	let rc = run_cmd_status(sh_quote(sb) + ' rule-set decompile ' + sh_quote(info.path) + ' --output /dev/stdout 2>/dev/null | grep -qE \'"(ip_cidr|source_ip_cidr)"\'');
	let has_ip = (rc == 0);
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

function is_srs(path) {
	let h = null;
	try { h = fs.readfile(path, 3); } catch (e) { h = null; }
	return h == 'SRS';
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
	for (let i = 0; i < length(cfg.sections); i++) {
		let s = cfg.sections[i];
		if (!is_on(s.enabled, true))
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
		let dest = RS_DIR + '/' + tag + '.srs';
		let have_srs = (file_age(dest) >= 0 && is_real_srs(dest, tag));
		let fresh = (have_srs && file_age(dest) < RS_CACHE_TTL);
		if (u.kind == 'catalog') {
			let item = ctx.catalog[u.id];
			if (have_srs && !force && (fresh || offline_boot == true)) {
				map[tag] = { path: dest, format: 'binary' };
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
			if (!force && offline_boot == true && have_srs) {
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
			if (have_srs && !force && (cr_fresh || offline_boot == true)) {
				map[tag] = { path: dest, format: 'binary' };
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
				if ((stale && !(offline_boot == true && (have_lp || have_srs))) || force) {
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
			if (!force && !list_updated && offline_boot == true && have_srs) {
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
			if (!force && offline_boot == true && have_srs) {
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

function is_v14(ctx) {
	if (!ctx || !ctx.engine || !ctx.engine.version)
		return false;
	let m = match('' + ctx.engine.version, /^(\d+)\.(\d+)/);
	if (!m)
		return false;
	let maj = int(m[1]);
	let min = int(m[2]);
	return (maj > 1 || (maj == 1 && min >= 14));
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
			let ips = ctx.neigh[lc(c)];
			if (!ips || !length(ips))
				push(W, 'client ' + c + ': no IP known (not in ip neigh / DHCP leases)');
			else {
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

function build_route_rules(cfg, ctx, ob, W, E, rs_used) {
	let g = cfg.global;
	let rules = [];
	let dns_proxy_domains = [];
	let dns_proxy_sets = [];
	let dns_direct_domains = [];
	let dns_direct_sets = [];
	let direct_act = { kind: 'route', tag: 'direct' };
	let reject_act = { kind: 'reject' };
	let sec_by_id = {};
	for (let i = 0; i < length(cfg.sections); i++)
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
				push(W, ctxname + ': section reference cycle on "' + ref + '", using direct');
				return direct_act;
			}
			let next_seen = merge(seen, {});
			next_seen[ref] = true;
			return resolve_ref(sec_by_id[ref].outbound_ref, ctxname, next_seen);
		}
		push(W, ctxname + ': outbound_ref "' + ref + '" not found/disabled, using direct');
		return direct_act;
	};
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
	// 4. sections
	let secs = sort(filter(cfg.sections, function(s) { return is_on(s.enabled, true); }), by_priority);
	let block_quic = is_on(g.block_quic_on_proxy, false);
	for (let i = 0; i < length(secs); i++) {
		let s = secs[i];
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
		let rs_tags = [];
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
			if (a.kind == 'route' && a.tag != 'direct')
				push(sets_proxy, tag);
			else if (a.kind == 'route')
				push(dns_direct_sets, tag);
		}
		for (let k = 0; k < length(s.custom_rulesets || []); k++) {
			let tag = rs_tag_custom(s.custom_rulesets[k]);
			rs_used[tag] = true;
			push(groups, { cond: { rule_set: [tag] }, act: act });
			if (proxied)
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
			if (proxied)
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
			if (proxied) {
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
	// 5. default RU direct
	let ru_id = resolve_ru_direct_ruleset(g, ctx.catalog);
	if (is_on(g.exclude_ru_default, true) && ctx.catalog[ru_id]) {
		let tag = rs_tag_catalog(ru_id);
		rs_used[tag] = true;
		push(rules, with_action({ rule_set: [tag] }, direct_act));
		push(dns_direct_sets, tag);
	}
	return { rules: rules, dns_proxy_domains: uniq(dns_proxy_domains), dns_proxy_sets: uniq(dns_proxy_sets), dns_direct_domains: uniq(dns_direct_domains), dns_direct_sets: uniq(dns_direct_sets) };
}

// ---------- nftables ----------

function nft_set(name, typ, items) {
	let s = '\tset ' + name + ' {\n\t\ttype ' + typ + '\n\t\tflags interval\n\t\tauto-merge\n';
	if (length(items))
		s += '\t\telements = { ' + join(', ', items) + ' }\n';
	return s + '\t}\n';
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

function build_nft(cfg, ctx, mode, W, v6_effective, fakeip, fakeip_v4, fakeip_v6, ob) {
	let g = cfg.global;
	let port = int(g.tproxy_port || 10805);
	let v6 = (v6_effective != null) ? (v6_effective == true) : ((g.ipv6_mode || 'prefer_v4') != 'disable' && ctx.ipv6_available != false);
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
	let ifset = '{ ' + join(', ', ifs) + ' }';
	let mark = (mode == 'tproxy') ? TPROXY_MARK : TUN_MARK;
	let mark_hex = sprintf('0x%08x', mark);
	let rtm = g.router_traffic_mode || 'sections';
	let router_bypass_lan = is_on(g.router_bypass_lan, true);
	let router_bypass_ports = nft_ports(g.router_bypass_ports || '');
	// kernel-level bypass: client_policy direct + port_rule(direct, bypass_kernel)
	let direct_clients = [];
	for (let i = 0; i < length(cfg.client_policies); i++) {
		let p = cfg.client_policies[i];
		if (p.mode == 'direct')
			direct_clients = concat(direct_clients, expand_clients([p.target], ctx, W));
	}
	direct_clients = split_family(uniq(direct_clients));
	let s = '';
	s += 'table inet truba_proxy {}\n';
	s += 'delete table inet truba_proxy\n';
	s += 'table inet truba_proxy {\n';
	s += nft_set('bypass4', 'ipv4_addr', BYPASS_V4);
	s += nft_set('bypass6', 'ipv6_addr', BYPASS_V6);
	if (!router_bypass_lan) {
		s += nft_set('bypass4_nonlan', 'ipv4_addr', BYPASS_V4_NONLAN);
		s += nft_set('bypass6_nonlan', 'ipv6_addr', BYPASS_V6_NONLAN);
	}
	s += nft_set('direct_clients4', 'ipv4_addr', direct_clients.v4);
	s += nft_set('direct_clients6', 'ipv6_addr', direct_clients.v6);
	s += nft_set('doh4', 'ipv4_addr', DOH_V4);
	s += nft_set('doh6', 'ipv6_addr', DOH_V6);
	s += '\tchain prerouting {\n';
	s += '\t\ttype filter hook prerouting priority mangle; policy accept;\n';
	if (mode == 'tproxy') {
		s += '\t\tiifname "lo" meta mark & ' + MARK_MASK + ' == ' + mark_hex + ' meta nfproto ipv4 meta l4proto { tcp, udp } tproxy ip to :' + port + ' accept\n';
		if (v6)
			s += '\t\tiifname "lo" meta mark & ' + MARK_MASK + ' == ' + mark_hex + ' meta nfproto ipv6 meta l4proto { tcp, udp } tproxy ip6 to :' + port + ' accept\n';
	}
	s += '\t\tiifname != ' + ifset + ' return\n';
	s += '\t\tmeta mark & ' + MARK_MASK + ' != 0 return\n';
	s += '\t\tfib daddr type { local, broadcast, multicast } return\n';
	if (fakeip) {
		if (fakeip_v4 && is_valid_cidr(fakeip_v4)) {
			if (mode == 'tproxy')
				s += '\t\tip daddr ' + fakeip_v4 + ' meta l4proto { tcp, udp } meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + ' tproxy ip to :' + port + ' accept\n';
			else
				s += '\t\tip daddr ' + fakeip_v4 + ' meta l4proto { tcp, udp } meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + ' return\n';
		}
		if (v6 && fakeip_v6 && is_valid_cidr(fakeip_v6)) {
			if (mode == 'tproxy')
				s += '\t\tip6 daddr ' + fakeip_v6 + ' meta l4proto { tcp, udp } meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + ' tproxy ip6 to :' + port + ' accept\n';
			else
				s += '\t\tip6 daddr ' + fakeip_v6 + ' meta l4proto { tcp, udp } meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + ' return\n';
		}
	}
	s += '\t\tip daddr @bypass4 return\n';
	s += '\t\tip6 daddr @bypass6 return\n';
	s += '\t\tip saddr @direct_clients4 return\n';
	s += '\t\tip6 saddr @direct_clients6 return\n';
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
		let fams = [{ f: 'ip', c: cl.v4, d: dc.v4, any: !length(cl.v4) && !length(dc.v4) && !length(cl.v6) && !length(dc.v6) },
			{ f: 'ip6', c: cl.v6, d: dc.v6, any: false }];
		let any_filter = length(cl.v4) || length(cl.v6) || length(dc.v4) || length(dc.v6);
		if (!any_filter) {
			s += '\t\t' + base + ' return\n';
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
				s += line + base + ' return\n';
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
			s += '\t\t' + base + ' return\n';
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
				s += line + base + ' return\n';
			}
		}
	}
	if (mode == 'tproxy') {
		s += '\t\tmeta l4proto tcp socket transparent 1 meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + ' accept\n';
		s += '\t\tmeta nfproto ipv4 meta l4proto { tcp, udp } meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + ' tproxy ip to :' + port + ' accept\n';
		if (v6)
			s += '\t\tmeta nfproto ipv6 meta l4proto { tcp, udp } meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + ' tproxy ip6 to :' + port + ' accept\n';
	} else {
		s += '\t\tmeta nfproto ipv4 meta l4proto { tcp, udp } meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + '\n';
		if (v6)
			s += '\t\tmeta nfproto ipv6 meta l4proto { tcp, udp } meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + '\n';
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
			s += '\t\tip daddr ' + fakeip_v4 + ' meta l4proto { tcp, udp } meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + ' return\n';
		if (v6 && fakeip_v6 && is_valid_cidr(fakeip_v6))
			s += '\t\tip6 daddr ' + fakeip_v6 + ' meta l4proto { tcp, udp } meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + ' return\n';
	}
	if (rtm == 'sections' || rtm == 'proxy') {
		if (router_bypass_lan) {
			s += '\t\tip daddr @bypass4 return\n';
			s += '\t\tip6 daddr @bypass6 return\n';
		} else {
			s += '\t\tip daddr @bypass4_nonlan return\n';
			s += '\t\tip6 daddr @bypass6_nonlan return\n';
		}
		s += '\t\tmeta nfproto ipv4 meta l4proto { tcp, udp } meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + '\n';
		if (v6)
			s += '\t\tmeta nfproto ipv6 meta l4proto { tcp, udp } meta mark set meta mark & ' + MARK_KEEP + ' | ' + mark_hex + '\n';
	}
	s += '\t}\n';
	if (is_on(g.dns_hijack, true)) {
		s += '\tchain dns_hijack {\n';
		s += '\t\ttype nat hook prerouting priority dstnat; policy accept;\n';
		s += '\t\tiifname ' + ifset + ' fib daddr type != local udp dport 53 redirect to :53\n';
		s += '\t\tiifname ' + ifset + ' fib daddr type != local tcp dport 53 redirect to :53\n';
		s += '\t}\n';
	}
	if (is_on(g.block_doh, true)) {
		s += '\tchain doh_block {\n';
		s += '\t\ttype filter hook forward priority -10; policy accept;\n';
		s += '\t\tiifname ' + ifset + ' ip daddr @doh4 meta l4proto { tcp, udp } th dport { 443, 853 } drop\n';
		s += '\t\tiifname ' + ifset + ' ip6 daddr @doh6 meta l4proto { tcp, udp } th dport { 443, 853 } drop\n';
		s += '\t}\n';
	}
	s += '}\n';
	return { text: s, mark: mark, table: (mode == 'tproxy') ? TPROXY_TABLE : TUN_TABLE, ipv6: v6 };
}

// ---------- main entry ----------

function build(cfg, ctx) {
	let E = [];
	let W = [];
	let g = cfg.global || {};
	let v12 = is_v12(ctx);
	let v14 = is_v14(ctx);
	let low = ctx.low_ram;
	let mode = g.intercept_mode || 'tproxy';
	if (low && mode != 'tproxy') {
		mode = 'tproxy';
		push(W, 'Low-RAM profile: forcing TPROXY interception (no TUN/gVisor)');
	}
	if (mode == 'tun' && !fs.access('/dev/net/tun', 'r')) {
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
	let rs_used = {};
	let rr = build_route_rules(cfg, ctx, ob, W, E, rs_used);

	// IPv6 effective status
	let ipv6 = g.ipv6_mode || 'prefer_v4';
	let v6_requested = (ipv6 != 'disable');
	let v6_effective = v6_requested && (ctx.ipv6_available != false);
	if (v6_requested && !v6_effective)
		push(W, 'IPv6 отключён в ядре системы — IPv6-адресация TUN/FakeIP/ip6-правила пропущены');

	// DNS
	let fakeip = (g.dns_mode || 'fakeip') == 'fakeip';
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

	let servers = [];
	push(servers, make_dns_server('dns_bootstrap', dns_udp_url(bootstrap_ip), null, null, v12));
	push(servers, make_dns_server('dns_local', effective_local_dns(g, ctx, W), null, 'dns_bootstrap', v12));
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
	if (!v6_effective)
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
	// DNS rules (priority order: HTTPS/SVCB RR block -> custom hosts -> zone forwards -> force direct -> force proxy -> RU -> section rules)
	if (is_on(g.dns_block_https_rr, false)) {
		if (v12)
			push(dns.rules, { query_type: ['HTTPS', 'SVCB'], action: 'predefined', rcode: 'NOERROR' });
		else
			push(dns.rules, { query_type: ['HTTPS', 'SVCB'], action: 'reject' });
	}
	if (v12 && length(host_domains) > 0)
		push(dns.rules, { domain: host_domains, server: 'dns_hosts' });
	for (let i = 0; i < length(zone_forwards); i++)
		push(dns.rules, { domain_suffix: [zone_forwards[i].zone], server: zone_forwards[i].tag });
	let force_direct_doms = normalize_domains_list(as_list(g.dns_force_direct_domains));
	if (length(force_direct_doms)) {
		let fdm = split_domain_matchers(force_direct_doms);
		if (length(keys(fdm)))
			push(dns.rules, merge(fdm, { server: 'dns_local' }));
	}
	let fakeip_qtypes = v6_effective ? ['A', 'AAAA'] : ['A'];
	let proxy_dns_rule = fakeip ? { server: proxy_dns_server, query_type: fakeip_qtypes } : { server: proxy_dns_server };
	let force_proxy_doms = normalize_domains_list(as_list(g.dns_force_proxy_domains));
	if (length(force_proxy_doms)) {
		let fpm = split_domain_matchers(force_proxy_doms);
		if (length(keys(fpm)))
			push(dns.rules, merge(fpm, proxy_dns_rule));
	}
	if (ru_mode == 'yandex')
		push(dns.rules, { domain_suffix: ['ru', 'su', 'xn--p1ai'], server: 'dns_yandex' });
	else if (ru_mode == 'isp')
		push(dns.rules, { domain_suffix: ['ru', 'su', 'xn--p1ai'], server: 'dns_local' });
	if (length(rr.dns_direct_domains)) {
		let ddm = split_domain_matchers(rr.dns_direct_domains);
		if (length(keys(ddm)))
			push(dns.rules, merge(ddm, { server: 'dns_local' }));
	}
	let dns_direct_sets_ok = filter_dns_rulesets(rr.dns_direct_sets, ctx);
	if (length(dns_direct_sets_ok))
		push(dns.rules, { rule_set: dns_direct_sets_ok, server: 'dns_local' });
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
	if (mode == 'tproxy') {
		push(inbounds, { type: 'tproxy', tag: 'tproxy-in', listen: v6_effective ? '::' : '0.0.0.0', listen_port: int(g.tproxy_port || 10805) });
	} else {
		let stack = g.tun_stack || 'mixed';
		let has_gvisor = !(ctx.engine && ctx.engine.found && ctx.engine.features && !ctx.engine.features.with_gvisor);
		if ((stack == 'gvisor' || stack == 'mixed') && !has_gvisor) {
			push(W, 'tun_stack ' + stack + ' requires with_gvisor (not available in this sing-box build), falling back to system');
			stack = 'system';
		}
		if (low && (stack == 'gvisor' || stack == 'mixed'))
			stack = 'system';
		let addr = ['172.19.0.1/30'];
		if (v6_effective)
			push(addr, 'fdfe:dcba:9876::1/126');
		push(inbounds, {
			type: 'tun',
			tag: 'tun-in',
			interface_name: g.tun_iface || 'singtun0',
			address: addr,
			auto_route: false,
			strict_route: false,
			endpoint_independent_nat: true,
			stack: stack,
			mtu: 1500
		});
	}

	// rules: DNS inbound must reach hijack-dns before everything else
	let rules = [{ inbound: dns_in_tags, action: 'hijack-dns' }];
	if (update_tag != '')
		push(rules, { inbound: ['internal-update-in'], action: 'route', outbound: update_tag });
	for (let i = 0; i < length(rr.rules); i++)
		push(rules, rr.rules[i]);

	// rule_set definitions
	let rs_defs = [];
	let rs_tags = sort(keys(rs_used));
	for (let i = 0; i < length(rr.dns_proxy_sets); i++)
		rs_used[rr.dns_proxy_sets[i]] = true;
	for (let i = 0; i < length(rr.dns_direct_sets); i++)
		rs_used[rr.dns_direct_sets[i]] = true;
	rs_tags = sort(keys(rs_used));
	for (let i = 0; i < length(rs_tags); i++) {
		let info = rs_info(ctx, rs_tags[i]);
		push(rs_defs, { type: 'local', tag: rs_tags[i], format: info.format, path: info.path });
	}

	let route = { rules: rules, final: 'direct', default_mark: SINGBOX_MARK };
	if (length(rs_defs))
		route.rule_set = rs_defs;
	if (v12)
		route.default_domain_resolver = 'dns_bootstrap';
	if (g.wan_iface && g.wan_iface != '' && g.wan_iface != 'auto' && is_valid_ifname(g.wan_iface))
		route.default_interface = g.wan_iface;

	let experimental = { clash_api: { external_controller: g.clash_api_listen || '127.0.0.1:9090', secret: g.clash_api_secret || '' } };
	if (!low || fakeip)
		experimental.cache_file = { enabled: true, path: RUN_DIR + '/cache.db', store_fakeip: fakeip };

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

	let nft = build_nft(cfg, ctx, mode, W, v6_effective, fakeip, fakeip_v4, fakeip_v6, ob);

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
			singbox_mark: SINGBOX_MARK,
			table: nft.table,
			ipv6: nft.ipv6,
			tun_iface: g.tun_iface || 'singtun0',
			tproxy_port: int(g.tproxy_port || 10805),
			dns_hijack: is_on(g.dns_hijack, true),
			fakeip: fakeip,
			router_traffic_mode: g.router_traffic_mode || 'sections',
			skip_dnsmasq: is_on(g.skip_dnsmasq, false)
		},
		profile: { engine_variant: ctx.engine ? ctx.engine.engine_variant : null, version_family: ctx.engine ? ctx.engine.version_family : null, low_ram: low },
		rulesets: rs_tags
	};
}

export { collect_lan, collect_neighbors, collect_resolv, collect_router_ips, detect_ipv6_available, load_catalog, load_sub_nodes, gather_ctx, list_to_ruleset, parse_geo_token, stage_persistent_assets, resolve_geo_file_path, http_get, is_srs, is_real_srs, write_ruleset_meta, mark_real_ruleset, resolve_ru_direct_ruleset, prepare_rulesets, validate_detour_graph, build };
