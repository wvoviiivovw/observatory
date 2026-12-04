'use strict';

import * as fs from 'fs';
import * as uci from 'uci';
import { run_cmd, is_valid_ip, is_valid_ipv4, is_valid_ipv6, is_valid_cidr, is_valid_mac, is_valid_ifname, normalize_domains_list, normalize_ports_spec, now_ms, persist_file_from_ram } from 'truba_proxy.common';
import { parse_proxy_uri } from 'truba_proxy.uri_parser';

const PKG = 'truba_proxy';
const MAIN_SECTION = 'settings';
const SUBS_DIR = '/tmp/truba_proxy/subs';
const RAM_GEO_DIR = '/tmp/truba_proxy/geo';
const RAM_RS_DIR = '/tmp/truba_proxy/rulesets';
const PERSIST_GEO_DIR = '/etc/truba_proxy/geo';
const PERSIST_RS_DIR = '/etc/truba_proxy/rulesets';
const PERSIST_SUBS_DIR = '/etc/truba_proxy/subs';
const RESERVED_IDS = { settings: 1, direct: 1, block: 1 };
const ID_PREFIX = {
	subscription: 'sub_', outbound: 'node_', section: 'sec_', port_rule: 'pr_',
	client_policy: 'cp_', custom_ruleset: 'cr_', geo_asset: 'geo_'
};
const ENTITY_TYPES = ['subscription', 'outbound', 'section', 'port_rule', 'client_policy', 'custom_ruleset', 'geo_asset'];
const OUTBOUND_TYPES = ['vless', 'vmess', 'trojan', 'ss', 'hysteria2', 'tuic', 'wireguard', 'amneziawg', 'warp', 'socks', 'http', 'interface', 'selector', 'urltest', 'direct', 'block'];
const GEO_PATH_PREFIXES = ['/tmp/truba_proxy/', '/etc/truba_proxy/', '/mnt/'];
// Built-in standard GeoIP/GeoSite databases (strictly excluding IR).
const BUILTIN_GEOFILES = [
	{
		id: 'geosite_dat',
		name: 'geosite.dat',
		filename: 'geosite.dat',
		kind: 'geosite',
		source_type: 'url',
		url: 'https://github.com/Loyalsoldier/v2ray-rules-dat/releases/latest/download/geosite.dat',
		update_interval_h: '168',
		builtin: true
	},
	{
		id: 'geoip_dat',
		name: 'geoip.dat',
		filename: 'geoip.dat',
		kind: 'geoip',
		source_type: 'url',
		url: 'https://github.com/Loyalsoldier/v2ray-rules-dat/releases/latest/download/geoip.dat',
		update_interval_h: '168',
		builtin: true
	},
	{
		id: 'geosite_ru_dat',
		name: 'geosite_RU.dat',
		filename: 'geosite_RU.dat',
		kind: 'geosite',
		source_type: 'url',
		url: 'https://github.com/runetfreedom/russia-v2ray-rules-dat/releases/latest/download/geosite.dat',
		update_interval_h: '168',
		builtin: true
	},
	{
		id: 'geoip_ru_dat',
		name: 'geoip_RU.dat',
		filename: 'geoip_RU.dat',
		kind: 'geoip',
		source_type: 'url',
		url: 'https://github.com/runetfreedom/russia-v2ray-rules-dat/releases/latest/download/geoip.dat',
		update_interval_h: '168',
		builtin: true
	}
];

function resolve_persist_geo_dir(g) {
	let st = (g && g.geo_storage && g.geo_storage != '') ? g.geo_storage : 'flash';
	if (st == 'tmp')
		return null;
	if (st == 'custom' && g && g.geo_custom_dir && g.geo_custom_dir != '')
		return replace(g.geo_custom_dir, /\/+$/, '');
	return PERSIST_GEO_DIR;
}

function resolve_persist_rs_dir(g) {
	let st = (g && g.geo_storage && g.geo_storage != '') ? g.geo_storage : 'flash';
	if (st == 'tmp')
		return null;
	if (st == 'custom' && g && g.geo_custom_dir && g.geo_custom_dir != '')
		return replace(g.geo_custom_dir, /\/+$/, '') + '/rulesets';
	return PERSIST_RS_DIR;
}

function resolve_persist_subs_dir(g) {
	let st = (g && g.geo_storage && g.geo_storage != '') ? g.geo_storage : 'flash';
	if (st == 'tmp')
		return null;
	if (st == 'custom' && g && g.geo_custom_dir && g.geo_custom_dir != '')
		return replace(g.geo_custom_dir, /\/+$/, '') + '/subs';
	return PERSIST_SUBS_DIR;
}

function resolve_geo_dir(g) {
	let pdir = resolve_persist_geo_dir(g);
	return pdir || RAM_GEO_DIR;
}

// field spec: k = s|b|i|l, en = enum, re = regexp, max = max length, v = validator(value) -> error string or null
function F_str(max, re) { return { k: 's', max: max, re: re }; }
function F_enum(list) { return { k: 's', en: list }; }
function F_bool() { return { k: 'b' }; }
function F_int(lo, hi) { return { k: 'i', lo: lo, hi: hi }; }
function F_list(item) { return { k: 'l', item: item }; }

function v_ref(x) {
	if (x == '' || x == 'direct' || x == 'block' ||
		match(x, /^[A-Za-z0-9_]{1,48}$/) ||
		match(x, /^subnode:[A-Za-z0-9_]{1,48}:[0-9]{1,4}$/) ||
		(substr(x, 0, 6) == 'iface:' && is_valid_ifname(substr(x, 6))))
		return null;
	return 'invalid reference';
}
function v_member(x) {
	if (x == 'direct' ||
		match(x, /^[A-Za-z0-9_]{1,48}$/) ||
		match(x, /^subnode:[A-Za-z0-9_]{1,48}:[0-9]{1,4}$/) ||
		(substr(x, 0, 6) == 'iface:' && is_valid_ifname(substr(x, 6))))
		return null;
	return 'invalid member reference';
}
function v_id(x) {
	return match(x, /^[A-Za-z0-9_]{1,48}$/) ? null : 'invalid id';
}
function v_client(x) {
	if (is_valid_cidr(x) || is_valid_mac(x))
		return null;
	return 'invalid client (IP/CIDR/MAC)';
}
function v_cidr(x) {
	return is_valid_cidr(x) ? null : 'invalid CIDR';
}
function v_path(x) {
	if (x == '')
		return null;
	if (index(x, '..') >= 0 || !match(x, /^\/[A-Za-z0-9_.\/-]+$/))
		return 'invalid path';
	for (let i = 0; i < length(GEO_PATH_PREFIXES); i++) {
		if (substr(x, 0, length(GEO_PATH_PREFIXES[i])) == GEO_PATH_PREFIXES[i])
			return null;
	}
	return 'path outside allowed directories';
}
function v_url(x) {
	if (x == '')
		return null;
	if (!match(x, /^https?:\/\/[^ \t\r\n'"`$\\]+$/))
		return 'invalid URL (http/https only)';
	return null;
}
function v_dnsurl(x) {
	if (x == '' || x == 'auto')
		return null;
	if (match(x, /^(https|tls|quic|h3|udp|tcp):\/\/[^ \t\r\n'"`$\\]+$/) || is_valid_ip(x))
		return null;
	return 'invalid DNS address';
}
function v_cron(x) {
	if (x == '')
		return null;
	return match(x, /^[0-9*\/,-]+( [0-9*\/,-]+){4}$/) ? null : 'invalid cron expression';
}
function v_hostport(x) {
	let sep = rindex(x, ':');
	if (sep <= 0)
		return 'invalid host:port';
	let host = substr(x, 0, sep);
	let port = substr(x, sep + 1);
	if (!match(port, /^[0-9]{1,5}$/) || int(port) < 1 || int(port) > 65535)
		return 'invalid host:port';
	let host_ok = is_valid_ipv4(host) || match(host, /^[A-Za-z0-9][A-Za-z0-9.-]*$/) != null;
	if (length(host) > 2 && substr(host, 0, 1) == '[' && substr(host, length(host) - 1) == ']')
		host_ok = is_valid_ipv6(substr(host, 1, length(host) - 2));
	return host_ok ? null : 'invalid host:port';
}
function v_plain(x) {
	return match(x, /^[^\r\n'"`\\]*$/) ? null : 'forbidden characters';
}
function v_plain_ws(x) {
	return match(x, /^[^\r\n]*$/) ? null : 'forbidden characters';
}

function v_gomemlimit(x) {
	if (x == '' || x == 'auto' || x == 'off' || x == 'none' || x == '0')
		return null;
	if (match(x, /^[1-9][0-9]{0,3}(KiB|MiB|GiB|KB|MB|GB|B)$/))
		return null;
	return 'invalid gomemlimit (use e.g. 32MiB, 64MiB, 128MiB, auto, or off)';
}

const SCHEMAS = {
	main: {
		mode: F_enum(['external', 'managed']),
		enabled: F_bool(),
		engine: F_enum(['auto', 'sing-box-extended', 'podkop-engine', 'sing-box']),
		low_ram_mode: F_enum(['auto', '0', '1']),
		gomemlimit: { k: 's', max: 16, v: v_gomemlimit },
		intercept_mode: F_enum(['tun', 'tproxy']),
		tun_iface: { k: 's', v: function(x) { return is_valid_ifname(x) ? null : 'invalid interface'; } },
		tun_stack: F_enum(['system', 'gvisor', 'mixed']),
		tproxy_port: F_int(1, 65535),
		source_ifaces: F_list({ k: 's', v: function(x) { return is_valid_ifname(x) ? null : 'invalid interface'; } }),
		wan_iface: { k: 's', v: function(x) { return (x == '' || x == 'auto' || is_valid_ifname(x)) ? null : 'invalid interface'; } },
		restart_on_wan_up: F_bool(),
		skip_dnsmasq: F_bool(),
		clash_api_listen: { k: 's', v: v_hostport },
		clash_api_secret: { k: 's', max: 128, v: v_plain },
		dns_mode: F_enum(['fakeip', 'realip']),
		fakeip_range: { k: 's', v: v_cidr },
		dns_fakeip_v6: { k: 's', v: v_cidr },
		dns_hijack: F_bool(),
		block_doh: F_bool(),
		block_quic_on_proxy: F_bool(),
		ipv6_mode: F_enum(['disable', 'prefer_v4', 'dual']),
		router_traffic_mode: F_enum(['direct', 'sections', 'proxy']),
		router_traffic_outbound: { k: 's', v: v_ref },
		router_bypass_lan: F_bool(),
		router_bypass_ports: { k: 's', max: 256, v: v_plain_ws },
		remote_dns: { k: 's', v: v_dnsurl },
		dns_fallback_server: { k: 's', v: v_dnsurl },
		local_dns: { k: 's', v: v_dnsurl },
		bootstrap_dns: { k: 's', v: function(x) { return is_valid_ip(x) ? null : 'invalid IP'; } },
		dns_protocol: F_enum(['doh', 'h3', 'dot', 'doq', 'udp', 'tcp']),
		dns_servers: F_list({ k: 's', v: v_dnsurl }),
		dns_list_strategy: F_enum(['probe', 'fallback', 'parallel']),
		dns_bootstrap_mode: F_enum(['auto', 'custom']),
		dns_bootstrap_list: F_list({ k: 's', v: function(x) { return is_valid_ip(x) ? null : 'invalid IP'; } }),
		dns_via_vpn: F_bool(),
		dns_via_vpn_outbound: { k: 's', v: v_ref },
		dns_ru_mode: F_enum(['proxy', 'yandex', 'isp']),
		dns_ttl: F_int(0, 86400),
		dns_ecs: { k: 's', v: v_cidr },
		dns_ecs_auto: F_bool(),
		dns_disable_cache: F_bool(),
		dns_cache_capacity: F_int(0, 65536),
		dns_independent_cache: F_bool(),
		dns_reverse_mapping: F_bool(),
		dns_disable_expire: F_bool(),
		dns_client_subnet: { k: 's', v: v_cidr },
		dns_block_https_rr: F_bool(),
		dns_custom_hosts: F_list({ k: 's', v: v_plain_ws }),
		dns_force_proxy_domains: F_list({ k: 's', v: null }),
		dns_force_direct_domains: F_list({ k: 's', v: null }),
		dns_zone_forwards: F_list({ k: 's', v: v_plain_ws }),
		exclude_ru_default: F_bool(),
		geo_storage: F_enum(['tmp', 'flash', 'custom']),
		geo_storage_v2: F_bool(),
		geo_custom_dir: { k: 's', v: v_path },
		geo_update_outbound: { k: 's', v: v_ref },
		auto_update_enabled: F_bool(),
		auto_update_geofiles: F_bool(),
		auto_update_rulesets: F_bool(),
		auto_update_subs: F_bool(),
		auto_update_cron: { k: 's', v: v_cron },
		github_mirror_mode: F_enum(['auto', 'direct', 'jsdelivr', 'ghproxy', 'custom']),
		github_mirror_custom: { k: 's', max: 512, v: v_url },
		watchdog_enabled: F_bool(),
		log_level: F_enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'panic']),
		direct_domains: F_list({ k: 's', v: null })
	},
	subscription: {
		name: F_str(96, null),
		enabled: F_bool(),
		url: { k: 's', max: 2048, v: v_url },
		format: F_enum(['auto', 'base64', 'clash', 'singbox']),
		update_interval_h: F_int(1, 8760),
		filter_include: { k: 's', max: 256, v: v_plain_ws },
		filter_exclude: { k: 's', max: 256, v: v_plain_ws },
		detour: { k: 's', v: v_ref },
		group_mode: F_enum(['urltest', 'selector'])
	},
	outbound: {
		name: F_str(96, null),
		enabled: F_bool(),
		type: F_enum(OUTBOUND_TYPES),
		raw_uri: { k: 's', max: 16384, v: null },
		server: { k: 's', max: 253, v: v_plain },
		port: F_int(1, 65535),
		bind_interface: { k: 's', v: function(x) { return is_valid_ifname(x) ? null : 'invalid interface'; } },
		detour: { k: 's', v: v_ref },
		group_mode: F_enum(['urltest', 'selector']),
		members: F_list({ k: 's', v: v_member })
	},
	section: {
		name: F_str(96, null),
		enabled: F_bool(),
		priority: F_int(0, 9999),
		outbound_ref: { k: 's', v: v_ref },
		balancer_ref: { k: 's', v: v_ref },
		network: F_enum(['', 'any', 'tcp', 'udp', 'tcp,udp']),
		protocols: F_list({ k: 's', v: function(x) { return match(x, /^[a-z0-9_-]{1,24}$/) ? null : 'invalid protocol'; } }),
		source_ips: F_list({ k: 's', v: v_client }),
		source_ports: F_list({ k: 's', v: null }),
		rulesets: F_list({ k: 's', v: v_id }),
		custom_rulesets: F_list({ k: 's', v: v_id }),
		geo_domains: F_list({ k: 's', v: function(x) { return match(x, /^(geosite:|ext:[A-Za-z0-9_.-]+\.dat:)[A-Za-z0-9_@!.:-]+$/) ? null : 'invalid geo domain token'; } }),
		geo_ips: F_list({ k: 's', v: function(x) { return match(x, /^(geoip:|ext:[A-Za-z0-9_.-]+\.dat:)[A-Za-z0-9_@!.:-]+$/) ? null : 'invalid geo ip token'; } }),
		domains: F_list({ k: 's', v: null }),
		subnets: F_list({ k: 's', v: v_cidr }),
		ports: F_list({ k: 's', v: null }),
		port_proto: F_enum(['tcp', 'udp', 'both']),
		bypass_kernel: F_bool(),
		exclude_domains: F_list({ k: 's', v: null }),
		exclude_subnets: F_list({ k: 's', v: v_cidr }),
		full_route_clients: F_list({ k: 's', v: v_client }),
		exclude_clients: F_list({ k: 's', v: v_client })
	},
	port_rule: {
		name: F_str(96, null),
		enabled: F_bool(),
		priority: F_int(0, 9999),
		proto: F_enum(['tcp', 'udp', 'both']),
		direction: F_enum(['dst', 'src']),
		ports: F_list({ k: 's', v: null }),
		clients: F_list({ k: 's', v: v_client }),
		dst_cidrs: F_list({ k: 's', v: v_cidr }),
		action: F_enum(['route', 'direct', 'reject']),
		outbound_ref: { k: 's', v: v_ref },
		bypass_kernel: F_bool()
	},
	client_policy: {
		target: { k: 's', v: v_client },
		mode: F_enum(['default', 'outbound', 'direct', 'block', 'section', 'proxy']),
		outbound_ref: { k: 's', v: v_ref },
		section_id: { k: 's', v: v_ref },
		comment: F_str(128, null)
	},
	custom_ruleset: {
		name: F_str(96, null),
		enabled: F_bool(),
		type: F_enum(['geo_dat', 'remote_srs', 'local_srs', 'remote_list', 'local_list']),
		geo_asset_ref: { k: 's', v: v_ref },
		geo_tags: F_list({ k: 's', v: function(x) { return match(x, /^[A-Za-z0-9_@!.:-]{1,96}$/) ? null : 'invalid tag'; } }),
		url: { k: 's', max: 2048, v: v_url },
		mirror_url: { k: 's', max: 2048, v: v_url },
		update_interval_h: F_int(1, 8760),
		local_path: { k: 's', v: v_path },
		format: F_enum(['auto', 'binary', 'source'])
	},
	geo_asset: {
		name: F_str(96, null),
		kind: F_enum(['geosite', 'geoip']),
		source_type: F_enum(['upload', 'url']),
		url: { k: 's', max: 2048, v: v_url },
		mirror_url: { k: 's', max: 2048, v: v_url },
		local_path: { k: 's', v: v_path },
		update_interval_h: F_int(1, 8760)
	}
};

const REQUIRED = {
	subscription: ['url'],
	outbound: ['type'],
	section: [],
	port_rule: ['ports'],
	client_policy: ['target', 'mode'],
	custom_ruleset: ['type'],
	geo_asset: ['kind']
};

// ---------- value helpers ----------

function as_list(v) {
	if (v == null)
		return [];
	if (type(v) == 'array') {
		let out = [];
		for (let i = 0; i < length(v); i++) {
			if (v[i] != null && trim('' + v[i]) != '')
				push(out, trim('' + v[i]));
		}
		return out;
	}
	if (type(v) == 'string') {
		let t = trim(v);
		return t == '' ? [] : [t];
	}
	return [trim('' + v)];
}

function split_free_list(raw) {
	// accepts array or comma / whitespace separated text
	let items = [];
	if (type(raw) == 'array')
		items = raw;
	else if (type(raw) == 'string')
		items = split(replace(replace(replace(raw, '\n', ' '), ',', ' '), '\t', ' '), ' ');
	return as_list(items);
}

function coerce(name, spec, val) {
	if (spec.k == 'b') {
		if (val === true || val == '1' || val == 1 || val == 'true' || val == 'on')
			return { ok: true, value: '1' };
		if (val === false || val == '0' || val == 0 || val == 'false' || val == 'off' || val == '')
			return { ok: true, value: '0' };
		return { ok: false, error: name + ': invalid boolean' };
	}
	if (spec.k == 'i') {
		let s = trim('' + val);
		if (!match(s, /^[0-9]{1,6}$/))
			return { ok: false, error: name + ': invalid integer' };
		let n = int(s);
		if ((spec.lo != null && n < spec.lo) || (spec.hi != null && n > spec.hi))
			return { ok: false, error: name + ': out of range' };
		return { ok: true, value: '' + n };
	}
	if (spec.k == 'l') {
		let items = split_free_list(val);
		let out = [];
		for (let i = 0; i < length(items); i++) {
			let e = (spec.item && spec.item.v) ? spec.item.v(items[i]) : null;
			if (e)
				return { ok: false, error: name + ': ' + e + ' (' + items[i] + ')' };
			push(out, items[i]);
		}
		return { ok: true, value: out };
	}
	let s = (val == null) ? '' : trim('' + val);
	if (spec.max && length(s) > spec.max)
		return { ok: false, error: name + ': too long' };
	if (spec.en) {
		let found = false;
		for (let i = 0; i < length(spec.en); i++) {
			if (spec.en[i] == s)
				found = true;
		}
		if (!found)
			return { ok: false, error: name + ': invalid value' };
	}
	if (spec.re && s != '' && !match(s, spec.re))
		return { ok: false, error: name + ': invalid format' };
	if (spec.v && s != '') {
		let e = spec.v(s);
		if (e)
			return { ok: false, error: name + ': ' + e };
	}
	return { ok: true, value: s };
}

function load_all(c) {
	let all = null;
	try { all = c.get_all(PKG); } catch (e) { all = null; }
	return all || {};
}

function out_entity(sec, typ) {
	let schema = SCHEMAS[typ];
	let o = { id: sec['.name'] };
	let ks = keys(schema);
	for (let i = 0; i < length(ks); i++) {
		let k = ks[i];
		let v = sec[k];
		if (schema[k].k == 'l')
			o[k] = as_list(v);
		else if (v != null)
			o[k] = '' + v;
	}
	return o;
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

function sub_meta_path(id) {
	return SUBS_DIR + '/' + id + '.meta.json';
}

function sub_nodes_path(id) {
	return SUBS_DIR + '/' + id + '.nodes.json';
}

// ---------- read ----------

function get_raw_config() {
	let c = uci.cursor();
	let all = load_all(c);
	let res = { global: {}, subscriptions: [], outbounds: [], sections: [], port_rules: [], client_policies: [], custom_rulesets: [], geo_assets: [] };
	let names = keys(all);
	for (let i = 0; i < length(names); i++) {
		let sec = all[names[i]];
		let t = sec['.type'];
		if (t == 'main' && names[i] == MAIN_SECTION) {
			res.global = out_entity(sec, 'main');
			delete res.global.id;
		} else if (t == 'subscription')
			push(res.subscriptions, out_entity(sec, t));
		else if (t == 'outbound')
			push(res.outbounds, out_entity(sec, t));
		else if (t == 'section')
			push(res.sections, out_entity(sec, t));
		else if (t == 'port_rule')
			push(res.port_rules, out_entity(sec, t));
		else if (t == 'client_policy')
			push(res.client_policies, out_entity(sec, t));
		else if (t == 'custom_ruleset')
			push(res.custom_rulesets, out_entity(sec, t));
		else if (t == 'geo_asset')
			push(res.geo_assets, out_entity(sec, t));
	}
	res.sections = sort(res.sections, function(a, b) {
		let pa = int(a.priority != null && a.priority != '' ? a.priority : 100);
		let pb = int(b.priority != null && b.priority != '' ? b.priority : 100);
		if (pa != pb)
			return pa - pb;
		return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
	});
	res.port_rules = sort(res.port_rules, function(a, b) {
		let pa = int(a.priority != null && a.priority != '' ? a.priority : 100);
		let pb = int(b.priority != null && b.priority != '' ? b.priority : 100);
		if (pa != pb)
			return pa - pb;
		return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
	});
	if (res.global.local_dns == null)
		res.global.local_dns = 'auto';
	if (res.global.router_traffic_mode == null || res.global.router_traffic_mode == '')
		res.global.router_traffic_mode = 'sections';
	if (res.global.router_bypass_lan == null || res.global.router_bypass_lan == '')
		res.global.router_bypass_lan = '1';
	if (res.global.dns_fakeip_v6 == null || res.global.dns_fakeip_v6 == '')
		res.global.dns_fakeip_v6 = 'fc00::/18';
	if (res.global.dns_independent_cache == null || res.global.dns_independent_cache == '')
		res.global.dns_independent_cache = '1';
	if (res.global.dns_reverse_mapping == null || res.global.dns_reverse_mapping == '')
		res.global.dns_reverse_mapping = '1';
	return res;
}

function merge_geo_assets(g, list) {
	let persist_dir = resolve_persist_geo_dir(g);
	let geo_dir = persist_dir || RAM_GEO_DIR;
	let by_id = {};
	let by_name = {};
	for (let i = 0; i < length(list); i++) {
		by_id[list[i].id] = list[i];
		if (list[i].name)
			by_name[list[i].name] = list[i];
	}
	let merged = [];
	let seen = {};
	for (let i = 0; i < length(BUILTIN_GEOFILES); i++) {
		let b = BUILTIN_GEOFILES[i];
		let ov = by_id[b.id] || by_name[b.filename];
		let ram_p = RAM_GEO_DIR + '/' + b.filename;
		let ov_lp = (ov && ov.local_path && ov.local_path != '') ? ov.local_path : '';
		let is_managed_lp = (ov_lp == '' ||
			ov_lp == (RAM_GEO_DIR + '/' + b.filename) ||
			ov_lp == (PERSIST_GEO_DIR + '/' + b.filename) ||
			(persist_dir && ov_lp == (persist_dir + '/' + b.filename)));
		let per_p = is_managed_lp ? (persist_dir ? (persist_dir + '/' + b.filename) : '') : ov_lp;
		let item = {
			id: ov ? ov.id : b.id,
			name: (ov && ov.name) ? ov.name : b.name,
			filename: b.filename,
			kind: (ov && ov.kind) ? ov.kind : b.kind,
			source_type: (ov && ov.source_type) ? ov.source_type : b.source_type,
			url: (ov && ov.url) ? ov.url : b.url,
			mirror_url: (ov && ov.mirror_url) ? ov.mirror_url : '',
			local_path: (per_p != '') ? per_p : ram_p,
			persist_path: per_p,
			ram_path: ram_p,
			update_interval_h: (ov && ov.update_interval_h) ? ov.update_interval_h : b.update_interval_h,
			builtin: true
		};
		seen[item.id] = true;
		if (ov)
			seen[ov.id] = true;
		push(merged, item);
	}
	for (let i = 0; i < length(list); i++) {
		let a = list[i];
		if (seen[a.id])
			continue;
		let lp = (a.local_path && a.local_path != '') ? a.local_path : (geo_dir + '/' + a.id + '.dat');
		let slash = rindex(lp, '/');
		let fn = slash >= 0 ? substr(lp, slash + 1) : (a.name || (a.id + '.dat'));
		let ram_p = RAM_GEO_DIR + '/' + fn;
		let per_p = (substr(lp, 0, length(RAM_GEO_DIR) + 1) == (RAM_GEO_DIR + '/'))
			? (persist_dir ? (persist_dir + '/' + fn) : '')
			: lp;
		push(merged, {
			id: a.id,
			name: a.name || fn,
			filename: fn,
			kind: a.kind || 'geosite',
			source_type: a.source_type || 'upload',
			url: a.url || '',
			mirror_url: a.mirror_url || '',
			local_path: (per_p != '') ? per_p : ram_p,
			persist_path: per_p,
			ram_path: ram_p,
			update_interval_h: a.update_interval_h || '168',
			builtin: false
		});
	}
	for (let i = 0; i < length(merged); i++) {
		let asset = merged[i];
		let st_ram = null;
		let st_per = null;
		try {
			let s = fs.stat(asset.ram_path);
			if (s && s.size > 0) st_ram = s;
		} catch (e) { st_ram = null; }
		if (asset.persist_path && asset.persist_path != '' && asset.persist_path != asset.ram_path) {
			try {
				let s = fs.stat(asset.persist_path);
				if (s && s.size > 0) st_per = s;
			} catch (e) { st_per = null; }
		}
		asset.ram_staged = st_ram != null;
		asset.persisted = st_per != null;
		let st = st_ram || st_per;
		if (st_ram && st_per && int(st_per.mtime || 0) > int(st_ram.mtime || 0))
			st = st_per;
		asset.present = st != null;
		asset.size = st ? st.size : 0;
		asset.mtime = st ? int(st.mtime || 0) : 0;
	}
	return merged;
}

function detect_isp_dns_list() {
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

function read_sysfs_trimmed(path) {
	let s = null;
	try { s = fs.readfile(path); } catch (e) { s = null; }
	return s != null ? trim(s) : '';
}

function classify_interface(dev, net_name, proto, has_default_route) {
	let lp = lc(proto || '');
	let ln = lc(net_name || '');
	let ld = lc(dev || '');
	let uev = read_sysfs_trimmed('/sys/class/net/' + dev + '/uevent');
	let luev = lc(uev);
	let has_tun_flags = fs.access('/sys/class/net/' + dev + '/tun_flags', 'r') == true;

	if (index(lp, 'amnezia') >= 0 || match(ld, /^awg[0-9a-z_-]*$/))
		return { kind: 'vpn', type: 'AmneziaWG' };
	if (index(lp, 'wireguard') >= 0 || index(luev, 'devtype=wireguard') >= 0 || match(ld, /^wg[0-9a-z_-]*$/))
		return { kind: 'vpn', type: 'WireGuard' };
	if (index(lp, 'openvpn') >= 0 || has_tun_flags || index(luev, 'devtype=tun') >= 0 || match(ld, /^(tun|tap|ovpn)[0-9a-z_-]*$/))
		return { kind: 'vpn', type: 'OpenVPN' };
	if (index(lp, 'pppoe') >= 0 || match(ld, /^ppp[0-9a-z_-]*$/))
		return { kind: 'wan', type: 'PPPoE' };
	if (substr(ln, 0, 3) == 'wan' || substr(ln, 0, 4) == 'wwan' || has_default_route || match(ld, /^(wwan|rmnet|usb|lte)[0-9a-z_-]*$/))
		return { kind: 'wan', type: 'WAN' };
	if (index(luev, 'devtype=bridge') >= 0 || substr(ld, 0, 3) == 'br-')
		return { kind: 'lan', type: 'мост' };
	if (index(luev, 'devtype=vlan') >= 0 || index(ld, '.') >= 0)
		return { kind: 'lan', type: 'VLAN' };
	if (substr(ln, 0, 3) == 'lan' || substr(ln, 0, 5) == 'guest' || substr(ln, 0, 3) == 'iot' || substr(ln, 0, 4) == 'home')
		return { kind: 'lan', type: 'LAN' };
	if (index(luev, 'devtype=wlan') >= 0 || match(ld, /^(wlan|phy|ap|ra)[0-9a-z_-]*$/))
		return { kind: 'lan', type: 'Wi-Fi' };
	return { kind: 'other', type: 'Ethernet' };
}

function collect_system_interfaces(g) {
	let tun_skip = (g && g.tun_iface && g.tun_iface != '') ? g.tun_iface : 'singtun0';
	let by_dev = {};
	let dump_raw = run_cmd('ubus call network.interface dump 2>/dev/null');
	let dump = null;
	if (dump_raw) {
		try { dump = json(trim(dump_raw)); } catch (e) { dump = null; }
	}
	let iflist = (type(dump) == 'object' && type(dump.interface) == 'array') ? dump.interface : [];
	for (let i = 0; i < length(iflist); i++) {
		let ifc = iflist[i];
		if (type(ifc) != 'object')
			continue;
		let dev = ifc.l3_device || ifc.device || '';
		let net_name = ifc.interface || '';
		if (dev == '' || dev == 'lo' || dev == tun_skip || net_name == 'loopback')
			continue;
		let v4 = [];
		let a4 = (type(ifc['ipv4-address']) == 'array') ? ifc['ipv4-address'] : [];
		for (let k = 0; k < length(a4); k++) {
			if (a4[k] && a4[k].address)
				push(v4, a4[k].address + (a4[k].mask != null ? ('/' + a4[k].mask) : ''));
		}
		let has_def = false;
		let rts = (type(ifc.route) == 'array') ? ifc.route : [];
		for (let k = 0; k < length(rts); k++) {
			if (rts[k] && (rts[k].target == '0.0.0.0' || rts[k].target == '::') && int(rts[k].mask || 0) == 0)
				has_def = true;
		}
		let cls = classify_interface(dev, net_name, ifc.proto || '', has_def);
		let prev = by_dev[dev];
		if (prev) {
			if (!prev.up && ifc.up == true)
				prev.up = true;
			for (let k = 0; k < length(v4); k++)
				push(prev.ipv4, v4[k]);
			if (prev.ip == '' && length(v4) > 0)
				prev.ip = v4[0];
			if (cls.kind == 'vpn' || (cls.kind == 'wan' && prev.kind == 'other')) {
				prev.kind = cls.kind;
				prev.type = cls.type;
			}
			continue;
		}
		by_dev[dev] = {
			device: dev,
			network: net_name,
			proto: ifc.proto || '',
			type: cls.type,
			kind: cls.kind,
			up: ifc.up == true,
			ipv4: v4,
			ip: length(v4) > 0 ? v4[0] : ''
		};
	}

	let devs = null;
	try { devs = fs.lsdir('/sys/class/net'); } catch (e) { devs = null; }
	for (let i = 0; devs && i < length(devs); i++) {
		let dev = devs[i];
		if (!dev || dev == 'lo' || dev == tun_skip || by_dev[dev])
			continue;
		if (match(dev, /^(sit|ip6tnl|gre|gretap|erspan|ifb|teql|miireg|veth|docker)/))
			continue;
		let cls = classify_interface(dev, '', '', false);
		// Skip physical slave ports already enslaved to a bridge (e.g. eth0 -> br-lan) unless VPN
		if (cls.kind != 'vpn' && fs.access('/sys/class/net/' + dev + '/master', 'r'))
			continue;
		let flags_s = read_sysfs_trimmed('/sys/class/net/' + dev + '/flags');
		let is_up = false;
		if (flags_s != '') {
			let fl = int(flags_s, 16);
			is_up = (fl & 1) != 0;
		}
		let v4 = [];
		if (cls.kind == 'vpn' || is_up) {
			let aout = run_cmd('ip -4 -o addr show dev ' + dev + ' 2>/dev/null') || '';
			let alines = split(aout, '\n');
			for (let k = 0; k < length(alines); k++) {
				let am = match(alines[k], /inet ([0-9.\/]+)/);
				if (am)
					push(v4, am[1]);
			}
		}
		by_dev[dev] = {
			device: dev,
			network: '',
			proto: lc(cls.type),
			type: cls.type,
			kind: cls.kind,
			up: is_up,
			ipv4: v4,
			ip: length(v4) > 0 ? v4[0] : ''
		};
	}

	let out = [];
	let ks = keys(by_dev);
	for (let i = 0; i < length(ks); i++)
		push(out, by_dev[ks[i]]);
	let order = { lan: 0, vpn: 1, wan: 2, other: 3 };
	out = sort(out, function(a, b) {
		let oa = (order[a.kind] != null) ? order[a.kind] : 9;
		let ob = (order[b.kind] != null) ? order[b.kind] : 9;
		if (oa != ob)
			return oa - ob;
		if (a.device == 'br-lan' && b.device != 'br-lan')
			return -1;
		if (b.device == 'br-lan' && a.device != 'br-lan')
			return 1;
		return a.device < b.device ? -1 : (a.device > b.device ? 1 : 0);
	});
	return out;
}

function get_full_config() {
	let r = get_raw_config();
	r.ok = true;
	r.isp_dns = detect_isp_dns_list();
	r.system_interfaces = collect_system_interfaces(r.global);
	let persist_subs_dir = resolve_persist_subs_dir(r.global);
	let persist_rs_dir = resolve_persist_rs_dir(r.global);
	for (let i = 0; i < length(r.subscriptions); i++) {
		let sub_id = r.subscriptions[i].id;
		let sub_name = r.subscriptions[i].name || sub_id;
		let m = read_json_file(sub_meta_path(sub_id));
		if (type(m) != 'object' && persist_subs_dir)
			m = read_json_file(persist_subs_dir + '/' + sub_id + '.meta.json');
		if (type(m) == 'object') {
			r.subscriptions[i].last_updated = m.last_updated;
			r.subscriptions[i].node_count = m.node_count;
			r.subscriptions[i].sub_info = m.sub_info;
			r.subscriptions[i].detected_format = m.format;
			r.subscriptions[i].last_error = m.last_error;
		}
		let ns = read_json_file(sub_nodes_path(sub_id));
		if (type(ns) != 'array' && persist_subs_dir)
			ns = read_json_file(persist_subs_dir + '/' + sub_id + '.nodes.json');
		if (type(ns) == 'array') {
			let preview_nodes = [];
			for (let k = 0; k < length(ns); k++) {
				let n = ns[k];
				if (type(n) != 'object')
					continue;
				let transport_type = (type(n.transport) == 'object' && n.transport.type) ? n.transport.type : '';
				let tls_kind = '';
				if (type(n.tls) == 'object' && n.tls.enabled)
					tls_kind = (type(n.tls.reality) == 'object' && n.tls.reality.enabled) ? 'reality' : 'tls';
				push(preview_nodes, {
					ref: 'subnode:' + sub_id + ':' + k,
					sub_id: sub_id,
					sub_name: sub_name,
					index: k,
					tag: n.tag || '',
					type: n.type || '',
					server: n.server || '',
					port: n.server_port || n.port || 0,
					transport: transport_type,
					security: tls_kind
				});
			}
			r.subscriptions[i].nodes = preview_nodes;
		}
	}
	r.geo_assets = merge_geo_assets(r.global, r.geo_assets);
	for (let i = 0; i < length(r.custom_rulesets); i++) {
		let cr = r.custom_rulesets[i];
		let checks = [];
		if (cr.type == 'local_srs' || cr.type == 'local_list') {
			if (cr.local_path) push(checks, cr.local_path);
		} else if (cr.type == 'remote_list') {
			push(checks, RAM_RS_DIR + '/cs_' + cr.id + '.list');
			push(checks, RAM_RS_DIR + '/cs_' + cr.id + '.srs');
			if (persist_rs_dir) {
				push(checks, persist_rs_dir + '/cs_' + cr.id + '.list');
				push(checks, persist_rs_dir + '/cs_' + cr.id + '.srs');
			}
		} else {
			push(checks, RAM_RS_DIR + '/cs_' + cr.id + '.srs');
			if (persist_rs_dir)
				push(checks, persist_rs_dir + '/cs_' + cr.id + '.srs');
		}
		let st = null;
		for (let ci = 0; ci < length(checks) && !st; ci++) {
			try {
				let s = fs.stat(checks[ci]);
				if (s && s.size > 0) st = s;
			} catch (e) {}
		}
		cr.present = st != null && st.size > 0;
		cr.size = st ? st.size : 0;
		cr.mtime = st ? int(st.mtime || 0) : 0;
	}
	return r;
}

// ---------- generic write ----------

function find_section(all, id) {
	return all[id];
}

function rand_u16() {
	try {
		let f = fs.open('/dev/urandom', 'r');
		if (f) {
			let b = f.read(2);
			f.close();
			if (type(b) == 'string' && length(b) == 2)
				return ((ord(b, 0) << 8) | ord(b, 1)) & 0xfff;
		}
	} catch (e) {}
	return int(now_ms() % 4096);
}

function gen_id(all, typ) {
	for (let n = 0; n < 50; n++) {
		let id = ID_PREFIX[typ] + sprintf('%x%03x', time(), (rand_u16() + n) % 4096);
		if (!all[id])
			return id;
	}
	return null;
}

function commit(c) {
	c.save(PKG);
	let ok = c.commit(PKG);
	return ok != false;
}

// Validate + coerce args against schema for type. Returns { ok, values, error }.
function prepare(typ, args, partial) {
	let schema = SCHEMAS[typ];
	let values = {};
	let ks = keys(schema);
	for (let i = 0; i < length(ks); i++) {
		let k = ks[i];
		if (args[k] == null) {
			continue;
		}
		let r = coerce(k, schema[k], args[k]);
		if (!r.ok)
			return { ok: false, error: r.error };
		values[k] = r.value;
	}
	if (!partial) {
		let req = REQUIRED[typ] || [];
		for (let i = 0; i < length(req); i++) {
			let v = values[req[i]];
			if (v == null || v == '' || (type(v) == 'array' && length(v) == 0))
				return { ok: false, error: req[i] + ': required' };
		}
	}
	return { ok: true, values: values };
}

function apply_values(c, id, values, schema) {
	let ks = keys(values);
	for (let i = 0; i < length(ks); i++) {
		let k = ks[i];
		let v = values[k];
		if (type(v) == 'array') {
			if (length(v) == 0)
				c.delete(PKG, id, k);
			else
				c.set(PKG, id, k, v);
		} else if (v == '')
			c.delete(PKG, id, k);
		else
			c.set(PKG, id, k, v);
	}
}

function save_entity(typ, args, extra_check) {
	if (type(args) != 'object')
		return { ok: false, error: 'invalid arguments' };
	let c = uci.cursor();
	let all = load_all(c);
	let id = args.id;
	let exists = false;
	if (id != null && id != '') {
		id = '' + id;
		if (v_id(id) || RESERVED_IDS[id])
			return { ok: false, error: 'invalid id' };
		let cur = find_section(all, id);
		if (cur) {
			if (cur['.type'] != typ)
				return { ok: false, error: 'id belongs to another section type' };
			exists = true;
		}
	} else {
		id = gen_id(all, typ);
		if (!id)
			return { ok: false, error: 'cannot allocate id' };
	}
	let p = prepare(typ, args, exists);
	if (!p.ok)
		return p;
	if (extra_check) {
		let e = extra_check(p.values, all, id, exists);
		if (e)
			return { ok: false, error: e };
	}
	if (!exists) {
		c.set(PKG, id, typ);
		if (p.values.name == null && SCHEMAS[typ].name)
			p.values.name = id;
		if (SCHEMAS[typ].enabled && p.values.enabled == null)
			p.values.enabled = '1';
	}
	apply_values(c, id, p.values, SCHEMAS[typ]);
	if (!commit(c))
		return { ok: false, error: 'uci commit failed' };
	return { ok: true, id: id, created: !exists };
}

function delete_entity(typ, id) {
	if (type(id) != 'string' || v_id(id))
		return { ok: false, error: 'invalid id' };
	let c = uci.cursor();
	let all = load_all(c);
	let cur = all[id];
	if (!cur || cur['.type'] != typ)
		return { ok: false, error: 'not_found' };
	c.delete(PKG, id);
	if (!commit(c))
		return { ok: false, error: 'uci commit failed' };
	return { ok: true, id: id };
}

// ---------- per-type checks ----------

function check_ports_list(list, label) {
	let r = normalize_ports_spec(list);
	if (length(r.invalid))
		return label + ': invalid port spec (' + join(', ', r.invalid) + ')';
	return null;
}

function canon_ports(list) {
	let r = normalize_ports_spec(list);
	let out = [];
	for (let i = 0; i < length(r.ports); i++)
		push(out, '' + r.ports[i]);
	for (let i = 0; i < length(r.port_ranges); i++)
		push(out, replace(r.port_ranges[i], ':', '-'));
	return out;
}

function ref_exists(all, ref) {
	if (ref == null || ref == '' || ref == 'direct' || ref == 'block')
		return true;
	let sm = match(ref, /^subnode:([A-Za-z0-9_]{1,48}):([0-9]{1,4})$/);
	if (sm)
		return all[sm[1]] != null && all[sm[1]]['.type'] == 'subscription';
	if (substr(ref, 0, 6) == 'iface:')
		return is_valid_ifname(substr(ref, 6));
	return all[ref] != null;
}

function save_global(args) {
	if (type(args) != 'object')
		return { ok: false, error: 'invalid arguments' };
	let c = uci.cursor();
	let all = load_all(c);
	let old_g = all[MAIN_SECTION] ? out_entity(all[MAIN_SECTION], 'main') : {};
	let old_persist_geo = resolve_persist_geo_dir(old_g);
	let p = prepare('main', args, true);
	if (!p.ok)
		return p;
	if (p.values.direct_domains != null)
		p.values.direct_domains = normalize_domains_list(p.values.direct_domains);
	if (p.values.dns_force_proxy_domains != null)
		p.values.dns_force_proxy_domains = normalize_domains_list(p.values.dns_force_proxy_domains);
	if (p.values.dns_force_direct_domains != null)
		p.values.dns_force_direct_domains = normalize_domains_list(p.values.dns_force_direct_domains);
	if (p.values.router_bypass_ports != null && p.values.router_bypass_ports != '') {
		let pe = check_ports_list(p.values.router_bypass_ports, 'router_bypass_ports');
		if (pe)
			return { ok: false, error: pe };
	}
	if (p.values.router_traffic_outbound != null && p.values.router_traffic_outbound != '' && !ref_exists(all, p.values.router_traffic_outbound))
		return { ok: false, error: 'router_traffic_outbound: unknown reference' };
	if (p.values.geo_storage != null)
		p.values.geo_storage_v2 = '1';
	if (!all[MAIN_SECTION])
		c.set(PKG, MAIN_SECTION, 'main');
	apply_values(c, MAIN_SECTION, p.values, SCHEMAS.main);
	// Keep UCI geo_asset local_path entries aligned when geo_storage/geo_custom_dir changes.
	let new_g = {
		geo_storage: p.values.geo_storage != null ? p.values.geo_storage : old_g.geo_storage,
		geo_custom_dir: p.values.geo_custom_dir != null ? p.values.geo_custom_dir : old_g.geo_custom_dir
	};
	let new_persist_geo = resolve_persist_geo_dir(new_g);
	let new_geo_dir = new_persist_geo || RAM_GEO_DIR;
	let storage_changed = (p.values.geo_storage != null || p.values.geo_custom_dir != null) && (old_persist_geo != new_persist_geo);
	if (storage_changed) {
		let sec_names = keys(all);
		for (let i = 0; i < length(sec_names); i++) {
			let sid = sec_names[i];
			let sec = all[sid];
			if (!sec || sec['.type'] != 'geo_asset')
				continue;
			let lp = sec.local_path || '';
			if (lp == '')
				continue;
			let sl = rindex(lp, '/');
			let fn = sl >= 0 ? substr(lp, sl + 1) : '';
			if (fn == '')
				continue;
			let old_dir = sl > 0 ? substr(lp, 0, sl) : '';
			if (old_dir == RAM_GEO_DIR || old_dir == PERSIST_GEO_DIR || (old_persist_geo && old_dir == old_persist_geo)) {
				let target_lp = new_geo_dir + '/' + fn;
				c.set(PKG, sid, 'local_path', target_lp);
				if (new_persist_geo && lp != target_lp && fs.access(lp, 'r')) {
					let pr = persist_file_from_ram(lp, target_lp, 4096);
					if (pr.ok && old_dir == RAM_GEO_DIR && match(fn, /\.dat$/i))
						try { fs.unlink(lp); } catch (e) {}
				}
			}
		}
		if (new_persist_geo) {
			let ram_files = null;
			try { ram_files = fs.lsdir(RAM_GEO_DIR); } catch (e) { ram_files = null; }
			for (let i = 0; ram_files && i < length(ram_files); i++) {
				let fn = ram_files[i];
				if (match(fn, /\.(dat|srs|lst|txt|json)$/i)) {
					let pr = persist_file_from_ram(RAM_GEO_DIR + '/' + fn, new_persist_geo + '/' + fn, 4096);
					if (pr.ok && match(fn, /\.dat$/i))
						try { fs.unlink(RAM_GEO_DIR + '/' + fn); } catch (e) {}
				}
			}
		}
	}
	if (!commit(c))
		return { ok: false, error: 'uci commit failed' };
	return { ok: true };
}

function save_subscription(args) {
	return save_entity('subscription', args, function(v, all, id) {
		if (v.detour != null && !ref_exists(all, v.detour))
			return 'detour: unknown reference';
		if (v.detour == id)
			return 'detour: self reference';
		return null;
	});
}

function delete_subscription(id) {
	let cfg_before = get_raw_config();
	let r = delete_entity('subscription', id);
	if (r.ok) {
		try { fs.unlink(sub_meta_path(id)); } catch (e) {}
		try { fs.unlink(sub_nodes_path(id)); } catch (e) {}
		let pdir = resolve_persist_subs_dir(cfg_before.global || {});
		if (pdir) {
			try { fs.unlink(pdir + '/' + id + '.meta.json'); } catch (e) {}
			try { fs.unlink(pdir + '/' + id + '.nodes.json'); } catch (e) {}
		}
	}
	return r;
}

function save_outbound(args) {
	return save_entity('outbound', args, function(v, all, id) {
		if (v.type == 'interface') {
			let dev = (v.bind_interface && v.bind_interface != '') ? v.bind_interface : (v.server || '');
			if (dev == '' || !is_valid_ifname(dev))
				return 'bind_interface: valid router interface name required';
			v.bind_interface = dev;
			if (!v.server || v.server == '')
				v.server = dev;
		}
		if (v.raw_uri != null && v.raw_uri != '') {
			let r = parse_proxy_uri(v.raw_uri);
			if (!r.ok)
				return 'raw_uri: ' + r.error;
		}
		if (v.detour != null && v.detour != '') {
			if (v.detour == id)
				return 'detour: self reference';
			if (!ref_exists(all, v.detour))
				return 'detour: unknown reference';
		}
		if (v.members != null) {
			for (let i = 0; i < length(v.members); i++) {
				if (v.members[i] == id)
					return 'members: self reference';
			}
		}
		return null;
	});
}

function delete_outbound(id) {
	return delete_entity('outbound', id);
}

function save_section(args) {
	if (type(args) == 'object') {
		args = json(sprintf('%J', args));
		if (args.domains != null)
			args.domains = normalize_domains_list(split_free_list(args.domains));
		if (args.exclude_domains != null)
			args.exclude_domains = normalize_domains_list(split_free_list(args.exclude_domains));
	}
	return save_entity('section', args, function(v, all) {
		if (v.ports != null) {
			let e = check_ports_list(v.ports, 'ports');
			if (e)
				return e;
			v.ports = canon_ports(v.ports);
		}
		if (v.source_ports != null) {
			let e = check_ports_list(v.source_ports, 'source_ports');
			if (e)
				return e;
			v.source_ports = canon_ports(v.source_ports);
		}
		if (v.outbound_ref != null && !ref_exists(all, v.outbound_ref))
			return 'outbound_ref: unknown reference';
		if (v.balancer_ref != null && !ref_exists(all, v.balancer_ref))
			return 'balancer_ref: unknown reference';
		return null;
	});
}

function reorder_sections(order_arr) {
	if (type(order_arr) != 'array' || length(order_arr) == 0)
		return { ok: false, error: 'order must be a non-empty array' };
	let c = uci.cursor();
	let all = load_all(c);
	let updated = 0;
	for (let i = 0; i < length(order_arr); i++) {
		let id = '' + order_arr[i];
		if (v_id(id))
			continue;
		let cur = all[id];
		if (!cur || cur['.type'] != 'section')
			continue;
		c.set(PKG, id, 'priority', '' + ((i + 1) * 10));
		updated++;
	}
	if (!commit(c))
		return { ok: false, error: 'uci commit failed' };
	return { ok: true, updated: updated };
}

function reset_default_geofiles() {
	let c = uci.cursor();
	let all = load_all(c);
	let g = all[MAIN_SECTION] ? out_entity(all[MAIN_SECTION], 'main') : {};
	let geo_dir = resolve_geo_dir(g);
	for (let i = 0; i < length(BUILTIN_GEOFILES); i++) {
		let b = BUILTIN_GEOFILES[i];
		c.set(PKG, b.id, 'geo_asset');
		c.set(PKG, b.id, 'name', b.name);
		c.set(PKG, b.id, 'kind', b.kind);
		c.set(PKG, b.id, 'source_type', 'url');
		c.set(PKG, b.id, 'url', b.url);
		c.set(PKG, b.id, 'local_path', geo_dir + '/' + b.filename);
		c.set(PKG, b.id, 'update_interval_h', b.update_interval_h);
	}
	if (!commit(c))
		return { ok: false, error: 'uci commit failed' };
	return { ok: true, count: length(BUILTIN_GEOFILES) };
}

function export_outbounds() {
	let r = get_raw_config();
	let uris = [];
	for (let i = 0; i < length(r.outbounds); i++) {
		let o = r.outbounds[i];
		if (o.raw_uri && o.raw_uri != '')
			push(uris, o.raw_uri);
	}
	return {
		ok: true,
		schema: 'truba_proxy_outbounds',
		version: 1,
		created: time(),
		outbounds: r.outbounds,
		uris: join('\n', uris)
	};
}

function import_outbounds(payload) {
	let items = [];
	let errors = [];
	let p = payload;
	if (type(p) == 'string') {
		let trimmed = trim(p);
		if (trimmed == '')
			return { ok: false, error: 'empty payload' };
		if (substr(trimmed, 0, 1) == '{' || substr(trimmed, 0, 1) == '[') {
			let j = null;
			try { j = json(trimmed); } catch (e) { j = null; }
			if (j != null)
				p = j;
		}
	}
	if (type(p) == 'object' && type(p.outbounds) == 'array') {
		items = p.outbounds;
	} else if (type(p) == 'array') {
		items = p;
	} else if (type(p) == 'string') {
		let lines = split(replace(p, '\r', ''), '\n');
		for (let i = 0; i < length(lines); i++) {
			let line = trim(lines[i]);
			if (line == '' || substr(line, 0, 1) == '#')
				continue;
			let pr = parse_proxy_uri(line);
			if (!pr.ok) {
				push(errors, 'line ' + (i + 1) + ': ' + (pr.error || 'parse_failed'));
				continue;
			}
			let ob = pr.outbound || {};
			push(items, {
				name: pr.name || ob.tag || ('node_' + (i + 1)),
				enabled: '1',
				type: pr.type || ob.type || 'vless',
				raw_uri: line,
				server: ob.server || '',
				port: ob.server_port || ''
			});
		}
	} else {
		return { ok: false, error: 'unsupported import payload' };
	}
	let imported = 0;
	for (let i = 0; i < length(items); i++) {
		let it = items[i];
		if (type(it) != 'object')
			continue;
		let obj = {
			name: it.name || it.tag || ('imported_' + (i + 1)),
			enabled: it.enabled != null ? it.enabled : '1',
			type: it.type || 'vless',
			raw_uri: it.raw_uri || '',
			server: it.server || '',
			port: it.port != null && it.port != '' ? it.port : null,
			bind_interface: it.bind_interface || '',
			detour: it.detour || '',
			group_mode: it.group_mode || null,
			members: it.members || null
		};
		let sr = save_outbound(obj);
		if (sr.ok)
			imported++;
		else
			push(errors, (obj.name || ('#' + (i + 1))) + ': ' + (sr.error || 'save_failed'));
	}
	return { ok: imported > 0 || length(errors) == 0, imported: imported, errors: errors };
}

function delete_section(id) {
	return delete_entity('section', id);
}

function save_port_rule(args) {
	return save_entity('port_rule', args, function(v, all) {
		if (v.ports != null) {
			let e = check_ports_list(v.ports, 'ports');
			if (e)
				return e;
			v.ports = canon_ports(v.ports);
			if (length(v.ports) == 0)
				return 'ports: required';
		}
		if (v.action == 'route' && (v.outbound_ref == null || v.outbound_ref == '')) {
			// allowed on update when already set; enforce on create only via REQUIRED below
		}
		if (v.outbound_ref != null && !ref_exists(all, v.outbound_ref))
			return 'outbound_ref: unknown reference';
		return null;
	});
}

function delete_port_rule(id) {
	return delete_entity('port_rule', id);
}

function save_client_policy(args) {
	return save_entity('client_policy', args, function(v, all, id, exists) {
		if (v.mode == 'proxy')
			v.mode = 'outbound';
		let eff_mode = v.mode;
		if ((eff_mode == null || eff_mode == '') && exists && all[id])
			eff_mode = all[id].mode;
		if (eff_mode == 'outbound') {
			let oref = (v.outbound_ref != null) ? v.outbound_ref : ((exists && all[id]) ? all[id].outbound_ref : '');
			if (oref == null || oref == '' || !ref_exists(all, oref))
				return 'outbound_ref: unknown outbound';
		} else if (eff_mode == 'section') {
			let sref = (v.section_id != null) ? v.section_id : ((exists && all[id]) ? all[id].section_id : '');
			if (sref == null || sref == '' || !all[sref] || all[sref]['.type'] != 'section')
				return 'section_id: unknown section';
		}
		return null;
	});
}

function delete_client_policy(id) {
	return delete_entity('client_policy', id);
}

function save_custom_ruleset(args) {
	return save_entity('custom_ruleset', args, function(v, all) {
		if (v.type == 'geo_dat') {
			if (v.geo_asset_ref == null || v.geo_asset_ref == '' || !all[v.geo_asset_ref] || all[v.geo_asset_ref]['.type'] != 'geo_asset')
				return 'geo_asset_ref: unknown geo asset';
			if (v.geo_tags == null || length(v.geo_tags) == 0)
				return 'geo_tags: required';
		}
		if ((v.type == 'remote_srs' || v.type == 'remote_list') && (v.url == null || v.url == ''))
			return 'url: required';
		if ((v.type == 'local_srs' || v.type == 'local_list') && (v.local_path == null || v.local_path == ''))
			return 'local_path: required';
		return null;
	});
}

function delete_custom_ruleset(id) {
	return delete_entity('custom_ruleset', id);
}

function save_geo_asset(args) {
	return save_entity('geo_asset', args, function(v) {
		if (v.source_type == 'url' && (v.url == null || v.url == ''))
			return 'url: required';
		return null;
	});
}

function delete_geo_asset(id) {
	return delete_entity('geo_asset', id);
}

function quick_add_domain(domain, target_type, section_id) {
	let doms = normalize_domains_list([domain]);
	if (length(doms) != 1)
		return { ok: false, error: 'invalid domain' };
	let d = doms[0];
	let c = uci.cursor();
	let all = load_all(c);
	let list_name = null;
	let sec = null;
	if (target_type == 'section') {
		if (!section_id || !all[section_id] || all[section_id]['.type'] != 'section')
			return { ok: false, error: 'unknown section' };
		sec = section_id;
		list_name = 'domains';
	} else if (target_type == 'direct') {
		if (section_id && all[section_id] && all[section_id]['.type'] == 'section') {
			sec = section_id;
			list_name = 'exclude_domains';
		} else {
			sec = MAIN_SECTION;
			list_name = 'direct_domains';
			if (!all[MAIN_SECTION])
				c.set(PKG, MAIN_SECTION, 'main');
		}
	} else
		return { ok: false, error: 'invalid target_type' };
	let cur = as_list(all[sec] ? all[sec][list_name] : null);
	for (let i = 0; i < length(cur); i++) {
		if (lc(cur[i]) == d)
			return { ok: true, changed: false, domain: d, section: sec, list: list_name };
	}
	push(cur, d);
	c.set(PKG, sec, list_name, cur);
	if (!commit(c))
		return { ok: false, error: 'uci commit failed' };
	return { ok: true, changed: true, domain: d, section: sec, list: list_name };
}

// ---------- backup ----------

function export_backup() {
	let r = get_raw_config();
	return {
		ok: true,
		backup: {
			schema: 'truba_proxy_backup',
			version: 1,
			created: time(),
			global: r.global,
			subscriptions: r.subscriptions,
			outbounds: r.outbounds,
			sections: r.sections,
			port_rules: r.port_rules,
			client_policies: r.client_policies,
			custom_rulesets: r.custom_rulesets,
			geo_assets: r.geo_assets
		}
	};
}

function import_backup(payload) {
	let p = payload;
	if (type(p) == 'string') {
		try { p = json(p); } catch (e) { p = null; }
	}
	if (type(p) == 'object' && type(p.backup) == 'object')
		p = p.backup;
	if (type(p) != 'object' || p.schema != 'truba_proxy_backup' || p.version != 1)
		return { ok: false, error: 'invalid backup schema' };
	let groups = {
		subscription: p.subscriptions, outbound: p.outbounds, section: p.sections,
		port_rule: p.port_rules, client_policy: p.client_policies,
		custom_ruleset: p.custom_rulesets, geo_asset: p.geo_assets
	};
	// Phase 1: validate everything without touching UCI.
	let plan = [];
	let seen = {};
	let g = prepare('main', (type(p.global) == 'object') ? p.global : {}, true);
	if (!g.ok)
		return { ok: false, error: 'global: ' + g.error };
	for (let ti = 0; ti < length(ENTITY_TYPES); ti++) {
		let typ = ENTITY_TYPES[ti];
		let list = groups[typ];
		if (list == null)
			continue;
		if (type(list) != 'array')
			return { ok: false, error: typ + ': must be an array' };
		for (let i = 0; i < length(list); i++) {
			let it = list[i];
			if (type(it) != 'object' || type(it.id) != 'string' || v_id(it.id) || RESERVED_IDS[it.id])
				return { ok: false, error: typ + '[' + i + ']: invalid id' };
			if (seen[it.id])
				return { ok: false, error: 'duplicate id ' + it.id };
			seen[it.id] = true;
			let r = prepare(typ, it, false);
			if (!r.ok)
				return { ok: false, error: typ + ' ' + it.id + ': ' + r.error };
			if (typ == 'section' || typ == 'port_rule') {
				if (r.values.ports != null) {
					let e = check_ports_list(r.values.ports, 'ports');
					if (e)
						return { ok: false, error: typ + ' ' + it.id + ': ' + e };
					r.values.ports = canon_ports(r.values.ports);
				}
			}
			if (typ == 'outbound' && r.values.raw_uri) {
				let pr = parse_proxy_uri(r.values.raw_uri);
				if (!pr.ok)
					return { ok: false, error: 'outbound ' + it.id + ': raw_uri: ' + pr.error };
			}
			push(plan, { typ: typ, id: it.id, values: r.values });
		}
	}
	// Phase 2: replace in a single transaction.
	let c = uci.cursor();
	let all = load_all(c);
	let names = keys(all);
	for (let i = 0; i < length(names); i++) {
		if (all[names[i]]['.type'] != 'main')
			c.delete(PKG, names[i]);
	}
	if (!all[MAIN_SECTION])
		c.set(PKG, MAIN_SECTION, 'main');
	if (g.values.direct_domains != null)
		g.values.direct_domains = normalize_domains_list(g.values.direct_domains);
	if (g.values.dns_force_proxy_domains != null)
		g.values.dns_force_proxy_domains = normalize_domains_list(g.values.dns_force_proxy_domains);
	if (g.values.dns_force_direct_domains != null)
		g.values.dns_force_direct_domains = normalize_domains_list(g.values.dns_force_direct_domains);
	apply_values(c, MAIN_SECTION, g.values, SCHEMAS.main);
	for (let i = 0; i < length(plan); i++) {
		c.set(PKG, plan[i].id, plan[i].typ);
		apply_values(c, plan[i].id, plan[i].values, SCHEMAS[plan[i].typ]);
	}
	if (!commit(c))
		return { ok: false, error: 'uci commit failed' };
	return { ok: true, imported: length(plan) };
}

export { as_list, split_free_list, MAIN_SECTION, SUBS_DIR, RAM_GEO_DIR, RAM_RS_DIR, PERSIST_GEO_DIR, PERSIST_RS_DIR, PERSIST_SUBS_DIR, GEO_PATH_PREFIXES, BUILTIN_GEOFILES, resolve_geo_dir, resolve_persist_geo_dir, resolve_persist_rs_dir, resolve_persist_subs_dir, merge_geo_assets, collect_system_interfaces, sub_meta_path, sub_nodes_path, get_raw_config, get_full_config, save_global, save_subscription, delete_subscription, save_outbound, delete_outbound, save_section, delete_section, reorder_sections, save_port_rule, delete_port_rule, save_client_policy, delete_client_policy, save_custom_ruleset, delete_custom_ruleset, save_geo_asset, delete_geo_asset, reset_default_geofiles, quick_add_domain, export_outbounds, import_outbounds, export_backup, import_backup };
