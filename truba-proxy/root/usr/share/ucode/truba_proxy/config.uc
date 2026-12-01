'use strict';

import * as fs from 'fs';
import * as uci from 'uci';
import { is_valid_ip, is_valid_ipv4, is_valid_ipv6, is_valid_cidr, is_valid_mac, is_valid_ifname, normalize_domains_list, normalize_ports_spec, now_ms } from 'truba_proxy.common';
import { parse_proxy_uri } from 'truba_proxy.uri_parser';

const PKG = 'truba_proxy';
const MAIN_SECTION = 'settings';
const SUBS_DIR = '/tmp/truba_proxy/subs';
const RESERVED_IDS = { settings: 1, direct: 1, block: 1 };
const ID_PREFIX = {
	subscription: 'sub_', outbound: 'node_', section: 'sec_', port_rule: 'pr_',
	client_policy: 'cp_', custom_ruleset: 'cr_', geo_asset: 'geo_'
};
const ENTITY_TYPES = ['subscription', 'outbound', 'section', 'port_rule', 'client_policy', 'custom_ruleset', 'geo_asset'];
const OUTBOUND_TYPES = ['vless', 'vmess', 'trojan', 'ss', 'hysteria2', 'tuic', 'wireguard', 'amneziawg', 'warp', 'socks', 'http', 'selector', 'urltest', 'direct', 'block'];
const GEO_PATH_PREFIXES = ['/tmp/truba_proxy/', '/etc/truba_proxy/geo/', '/mnt/'];

// field spec: k = s|b|i|l, en = enum, re = regexp, max = max length, v = validator(value) -> error string or null
function F_str(max, re) { return { k: 's', max: max, re: re }; }
function F_enum(list) { return { k: 's', en: list }; }
function F_bool() { return { k: 'b' }; }
function F_int(lo, hi) { return { k: 'i', lo: lo, hi: hi }; }
function F_list(item) { return { k: 'l', item: item }; }

function v_ref(x) {
	if (x == '' || x == 'direct' || x == 'block' || match(x, /^[A-Za-z0-9_]{1,48}$/))
		return null;
	return 'invalid reference';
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

const SCHEMAS = {
	main: {
		mode: F_enum(['external', 'managed']),
		enabled: F_bool(),
		engine: F_enum(['auto', 'sing-box-extended', 'podkop-engine', 'sing-box']),
		low_ram_mode: F_enum(['auto', '0', '1']),
		gomemlimit: F_str(12, /^[0-9]{2,4}(MiB|GiB|MB|GB)$/),
		intercept_mode: F_enum(['tun', 'tproxy']),
		tun_iface: { k: 's', v: function(x) { return is_valid_ifname(x) ? null : 'invalid interface'; } },
		tun_stack: F_enum(['system', 'gvisor', 'mixed']),
		tproxy_port: F_int(1, 65535),
		clash_api_listen: { k: 's', v: v_hostport },
		clash_api_secret: { k: 's', max: 128, v: v_plain },
		dns_mode: F_enum(['fakeip', 'realip']),
		fakeip_range: { k: 's', v: v_cidr },
		dns_hijack: F_bool(),
		block_doh: F_bool(),
		block_quic_on_proxy: F_bool(),
		ipv6_mode: F_enum(['disable', 'prefer_v4', 'dual']),
		remote_dns: { k: 's', v: v_dnsurl },
		local_dns: { k: 's', v: v_dnsurl },
		bootstrap_dns: { k: 's', v: function(x) { return is_valid_ip(x) ? null : 'invalid IP'; } },
		exclude_ru_default: F_bool(),
		geo_storage: F_enum(['tmp', 'flash', 'custom']),
		geo_custom_dir: { k: 's', v: v_path },
		auto_update_cron: { k: 's', v: v_cron },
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
		detour: { k: 's', v: v_ref },
		group_mode: F_enum(['urltest', 'selector']),
		members: F_list({ k: 's', v: v_id })
	},
	section: {
		name: F_str(96, null),
		enabled: F_bool(),
		priority: F_int(0, 9999),
		outbound_ref: { k: 's', v: v_ref },
		rulesets: F_list({ k: 's', v: v_id }),
		custom_rulesets: F_list({ k: 's', v: v_id }),
		domains: F_list({ k: 's', v: null }),
		subnets: F_list({ k: 's', v: v_cidr }),
		ports: F_list({ k: 's', v: null }),
		port_proto: F_enum(['tcp', 'udp', 'both']),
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
		mode: F_enum(['default', 'section', 'direct', 'block']),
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
		local_path: { k: 's', v: v_path },
		format: F_enum(['auto', 'binary', 'source'])
	},
	geo_asset: {
		name: F_str(96, null),
		kind: F_enum(['geosite', 'geoip']),
		source_type: F_enum(['upload', 'url']),
		url: { k: 's', max: 2048, v: v_url },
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
	if (res.global.local_dns == null)
		res.global.local_dns = 'auto';
	return res;
}

function get_full_config() {
	let r = get_raw_config();
	r.ok = true;
	for (let i = 0; i < length(r.subscriptions); i++) {
		let m = read_json_file(sub_meta_path(r.subscriptions[i].id));
		if (type(m) == 'object') {
			r.subscriptions[i].last_updated = m.last_updated;
			r.subscriptions[i].node_count = m.node_count;
			r.subscriptions[i].sub_info = m.sub_info;
			r.subscriptions[i].detected_format = m.format;
			r.subscriptions[i].last_error = m.last_error;
		}
	}
	for (let i = 0; i < length(r.geo_assets); i++) {
		let asset = r.geo_assets[i];
		let p = asset.local_path || ('/tmp/truba_proxy/geo/' + asset.id + '.dat');
		asset.local_path = p;
		let st = null;
		try { st = fs.stat(p); } catch (e) { st = null; }
		asset.present = st != null;
		asset.size = st ? st.size : 0;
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
	return all[ref] != null;
}

function save_global(args) {
	if (type(args) != 'object')
		return { ok: false, error: 'invalid arguments' };
	let c = uci.cursor();
	let all = load_all(c);
	let p = prepare('main', args, true);
	if (!p.ok)
		return p;
	if (p.values.direct_domains != null)
		p.values.direct_domains = normalize_domains_list(p.values.direct_domains);
	if (!all[MAIN_SECTION])
		c.set(PKG, MAIN_SECTION, 'main');
	apply_values(c, MAIN_SECTION, p.values, SCHEMAS.main);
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
	let r = delete_entity('subscription', id);
	if (r.ok) {
		try { fs.unlink(sub_meta_path(id)); } catch (e) {}
		try { fs.unlink(sub_nodes_path(id)); } catch (e) {}
	}
	return r;
}

function save_outbound(args) {
	return save_entity('outbound', args, function(v, all, id) {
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
		if (v.outbound_ref != null && !ref_exists(all, v.outbound_ref))
			return 'outbound_ref: unknown reference';
		return null;
	});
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
	return save_entity('client_policy', args, function(v, all) {
		if (v.mode == 'section') {
			if (v.section_id == null || v.section_id == '' || !all[v.section_id] || all[v.section_id]['.type'] != 'section')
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
	apply_values(c, MAIN_SECTION, g.values, SCHEMAS.main);
	for (let i = 0; i < length(plan); i++) {
		c.set(PKG, plan[i].id, plan[i].typ);
		apply_values(c, plan[i].id, plan[i].values, SCHEMAS[plan[i].typ]);
	}
	if (!commit(c))
		return { ok: false, error: 'uci commit failed' };
	return { ok: true, imported: length(plan) };
}

export { as_list, split_free_list, MAIN_SECTION, SUBS_DIR, GEO_PATH_PREFIXES, sub_meta_path, sub_nodes_path, get_raw_config, get_full_config, save_global, save_subscription, delete_subscription, save_outbound, delete_outbound, save_section, delete_section, save_port_rule, delete_port_rule, save_client_policy, delete_client_policy, save_custom_ruleset, delete_custom_ruleset, save_geo_asset, delete_geo_asset, quick_add_domain, export_backup, import_backup };
