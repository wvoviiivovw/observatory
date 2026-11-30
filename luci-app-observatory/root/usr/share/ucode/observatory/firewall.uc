'use strict';

import * as fs from 'fs';
import * as uci from 'uci';
import { SCHEMA_VERSION, S } from 'observatory.state';
import { find_bin, parse_json_relaxed, run_cmd, uci_err_msg } from 'observatory.common';

const FW_SUMMARY_CACHE_TTL_SEC = 15;

function to_str_array(val) {
	let out = [];
	if (type(val) == 'array') {
		for (let i = 0; i < length(val); i++) {
			let s = trim('' + (val[i] != null ? val[i] : ''));
			if (s != '')
				push(out, s);
		}
	} else if (val != null) {
		let parts = split(trim('' + val), /[ \t]+/);
		for (let i = 0; i < length(parts); i++) {
			let s = trim(parts[i]);
			if (s != '')
				push(out, s);
		}
	}
	return out;
}

function parse_uci_bool(val, def_val) {
	if (val == null)
		return def_val;
	if (type(val) == 'bool')
		return val;
	if (type(val) == 'int')
		return val != 0;
	let l = lc(trim('' + val));
	if (l == '')
		return def_val;
	return !(l == '0' || l == 'false' || l == 'no' || l == 'off');
}

function push_unique(arr, val) {
	if (val == null || val == '')
		return;
	for (let i = 0; i < length(arr); i++) {
		if (arr[i] == val)
			return;
	}
	push(arr, val);
}

function clean_nft_comment(raw) {
	let c = trim('' + (raw || ''));
	if (substr(c, 0, 5) == '!fw4:')
		c = trim(substr(c, 5));
	return c;
}

function read_fw4_nft_counters() {
	let res = {
		engine: 'none',
		by_comment: {},
		commented_rules: [],
		drops_packets: 0,
		drops_bytes: 0
	};

	let nft_bin = find_bin(['/usr/sbin/nft', '/sbin/nft', '/usr/bin/nft', '/bin/nft']);
	if (!nft_bin)
		return res;

	let raw = run_cmd(nft_bin + ' -j list table inet fw4 2>/dev/null');
	if (!raw || trim(raw) == '')
		return res;

	let parsed = parse_json_relaxed(raw);
	if (type(parsed) != 'object' || type(parsed.nftables) != 'array')
		return res;

	res.engine = 'fw4';
	let items = parsed.nftables;

	for (let i = 0; i < length(items); i++) {
		let item = items[i];
		if (type(item) != 'object' || type(item.rule) != 'object')
			continue;

		let r = item.rule;
		let chain = lc(trim('' + (r.chain || '')));
		let expr = (type(r.expr) == 'array') ? r.expr : [];

		let has_counter = false;
		let pkts = 0;
		let bytes = 0;
		let is_drop_or_reject = false;

		for (let j = 0; j < length(expr); j++) {
			let e = expr[j];
			if (type(e) != 'object')
				continue;

			if (type(e.counter) == 'object') {
				has_counter = true;
				pkts += int(e.counter.packets || 0);
				bytes += int(e.counter.bytes || 0);
			}
			if (exists(e, 'drop') || exists(e, 'reject')) {
				is_drop_or_reject = true;
			} else if (type(e.jump) == 'object' && e.jump.target != null) {
				let tgt = lc(trim('' + e.jump.target));
				if (tgt == 'handle_reject' || index(tgt, 'drop') >= 0 || index(tgt, 'reject') >= 0)
					is_drop_or_reject = true;
			} else if (type(e.goto) == 'object' && e.goto.target != null) {
				let tgt = lc(trim('' + e.goto.target));
				if (tgt == 'handle_reject' || index(tgt, 'drop') >= 0 || index(tgt, 'reject') >= 0)
					is_drop_or_reject = true;
			}
		}

		if (!has_counter)
			continue;

		let comment = (r.comment != null) ? clean_nft_comment(r.comment) : '';
		if (comment != '') {
			let clc = lc(comment);
			if (!exists(res.by_comment, clc)) {
				res.by_comment[clc] = { packets: 0, bytes: 0 };
			}
			res.by_comment[clc].packets += pkts;
			res.by_comment[clc].bytes += bytes;
			push(res.commented_rules, {
				comment_lc: clc,
				chain: chain,
				packets: pkts,
				bytes: bytes
			});
		}

		let is_wan_drop_chain = (
			chain == 'handle_reject' ||
			((chain == 'input_wan' || chain == 'forward_wan' ||
			  substr(chain, 0, 10) == 'drop_from_' ||
			  substr(chain, 0, 12) == 'reject_from_') && is_drop_or_reject)
		);
		if (is_wan_drop_chain) {
			res.drops_packets += pkts;
			res.drops_bytes += bytes;
		}
	}

	return res;
}

function match_rule_counters(nft_info, rule_name, sec_id) {
	if (!nft_info || nft_info.engine == 'none')
		return { packets: 0, bytes: 0 };

	let nlc = lc(trim('' + (rule_name || '')));
	if (nlc != '' && exists(nft_info.by_comment, nlc)) {
		return {
			packets: nft_info.by_comment[nlc].packets || 0,
			bytes: nft_info.by_comment[nlc].bytes || 0
		};
	}

	if (length(nlc) >= 3) {
		let pkts = 0;
		let bytes = 0;
		let matched = false;
		let crules = nft_info.commented_rules || [];
		for (let i = 0; i < length(crules); i++) {
			let cr = crules[i];
			if (index(cr.comment_lc, nlc) >= 0) {
				pkts += cr.packets || 0;
				bytes += cr.bytes || 0;
				matched = true;
			}
		}
		if (matched)
			return { packets: pkts, bytes: bytes };
	}

	let idlc = lc(trim('' + (sec_id || '')));
	if (idlc != '' && match(idlc, /^cfg[0-9a-f]+$/) == null && exists(nft_info.by_comment, idlc)) {
		return {
			packets: nft_info.by_comment[idlc].packets || 0,
			bytes: nft_info.by_comment[idlc].bytes || 0
		};
	}

	return { packets: 0, bytes: 0 };
}

function format_rule_match(s, kind) {
	let parts = [];

	let protos = to_str_array(s.proto);
	let clean_protos = [];
	for (let i = 0; i < length(protos); i++) {
		let p = lc(protos[i]);
		if (p != '' && p != 'all' && p != 'any')
			push_unique(clean_protos, p);
	}
	if (length(clean_protos) > 0)
		push(parts, join('/', clean_protos));

	let src_ips = to_str_array(s.src_ip);
	if (length(src_ips) > 0)
		push(parts, 'saddr ' + join(',', src_ips));

	let src_macs = to_str_array(s.src_mac);
	if (length(src_macs) > 0)
		push(parts, 'mac ' + join(',', src_macs));

	let src_ports = to_str_array(s.src_port);
	if (length(src_ports) > 0)
		push(parts, 'sport ' + join(',', src_ports));

	if (kind == 'redirect') {
		let src_dports = to_str_array(s.src_dport);
		if (length(src_dports) > 0)
			push(parts, 'dport ' + join(',', src_dports));

		let dip = join(',', to_str_array(s.dest_ip));
		let dport = join(',', to_str_array(s.dest_port));
		if (dip != '' && dport != '')
			push(parts, '→ ' + dip + ':' + dport);
		else if (dip != '')
			push(parts, '→ ' + dip);
		else if (dport != '')
			push(parts, '→ :' + dport);
	} else {
		let dest_ips = to_str_array(s.dest_ip);
		if (length(dest_ips) > 0)
			push(parts, 'daddr ' + join(',', dest_ips));

		let dest_ports = to_str_array(s.dest_port);
		if (length(dest_ports) > 0)
			push(parts, 'dport ' + join(',', dest_ports));
	}

	let icmp_types = to_str_array(s.icmp_type);
	if (length(icmp_types) > 0)
		push(parts, 'icmp-type ' + join(',', icmp_types));

	let ipset_v = trim('' + (s.ipset != null ? s.ipset : ''));
	if (ipset_v != '')
		push(parts, '@' + ipset_v);

	let limit_v = trim('' + (s.limit != null ? s.limit : ''));
	if (limit_v != '')
		push(parts, 'limit ' + limit_v);

	if (length(parts) == 0)
		return 'any';

	return join(' ', parts);
}

function get_firewall_drop_totals() {
	let now_s = time();
	if (exists(S, 'fw_summary_cache') && type(S.fw_summary_cache) == 'object' &&
		S.fw_summary_cache.ts > 0 && (now_s - S.fw_summary_cache.ts) >= 0 &&
		(now_s - S.fw_summary_cache.ts) < FW_SUMMARY_CACHE_TTL_SEC) {
		return {
			drops_packets: S.fw_summary_cache.drops_packets || 0,
			drops_bytes: S.fw_summary_cache.drops_bytes || 0
		};
	}

	let info = read_fw4_nft_counters();
	S.fw_summary_cache = {
		ts: now_s,
		drops_packets: info.drops_packets || 0,
		drops_bytes: info.drops_bytes || 0
	};
	return {
		drops_packets: S.fw_summary_cache.drops_packets,
		drops_bytes: S.fw_summary_cache.drops_bytes
	};
}

function get_firewall_data() {
	let now_s = time();
	let nft_info = read_fw4_nft_counters();
	S.fw_summary_cache = {
		ts: now_s,
		drops_packets: nft_info.drops_packets || 0,
		drops_bytes: nft_info.drops_bytes || 0
	};

	let zones = [];
	let rules = [];
	let rules_enabled = 0;
	let redirects_total = 0;

	let default_input = 'REJECT';
	let default_output = 'ACCEPT';
	let default_forward = 'REJECT';

	let fwd_map = {};
	let blocked_map = {};
	let all_forwardings = [];
	let fwd_by_src = {};

	try {
		let cur = uci.cursor();
		if (cur && cur.load('firewall')) {
			cur.foreach('firewall', 'defaults', function(s) {
				if (s.input) default_input = uc(trim('' + s.input));
				if (s.output) default_output = uc(trim('' + s.output));
				if (s.forward) default_forward = uc(trim('' + s.forward));
			});

			cur.foreach('firewall', 'forwarding', function(s) {
				let fid = s['.name'] || '';
				let src = trim('' + (s.src || ''));
				let dest = trim('' + (s.dest || ''));
				if (src == '' || dest == '')
					return;
				let en = parse_uci_bool(s.enabled, true);
				let fobj = {
					id: fid,
					src: src,
					dest: dest,
					enabled: en ? true : false
				};
				push(all_forwardings, fobj);
				if (!exists(fwd_by_src, src)) fwd_by_src[src] = [];
				push(fwd_by_src[src], fobj);
				if (en) {
					if (!exists(fwd_map, src)) fwd_map[src] = [];
					push_unique(fwd_map[src], dest);
				} else {
					if (!exists(blocked_map, src)) blocked_map[src] = [];
					push_unique(blocked_map[src], dest);
				}
			});

			cur.foreach('firewall', 'rule', function(s) {
				let id = s['.name'] || '';
				let name = trim('' + (s.name || id || 'Rule'));
				let enabled = (s.enabled !== '0' && s.enabled !== 0) && parse_uci_bool(s.enabled, true);
				let src = trim('' + (s.src || ''));
				let dest = trim('' + (s.dest || ''));
				let zone_label = (src != '' && dest != '')
					? (src + ' → ' + dest)
					: (src != '' ? src : (dest != '' ? ('router → ' + dest) : '*'));
				let action = uc(trim('' + (s.target || 'ACCEPT')));
				let cnt = match_rule_counters(nft_info, name, id);

				if (enabled) {
					rules_enabled++;
					if (src != '' && dest != '' && (action == 'DROP' || action == 'REJECT')) {
						if (!exists(blocked_map, src)) blocked_map[src] = [];
						push_unique(blocked_map[src], dest);
					}
				}

				push(rules, {
					id: id,
					kind: 'rule',
					name: name,
					enabled: enabled ? true : false,
					src: src,
					dest: dest,
					zone_label: zone_label,
					match: format_rule_match(s, 'rule'),
					action: action,
					packets: cnt.packets,
					bytes: cnt.bytes
				});
			});

			cur.foreach('firewall', 'redirect', function(s) {
				let id = s['.name'] || '';
				let name = trim('' + (s.name || id || 'Port forward'));
				let enabled = (s.enabled !== '0' && s.enabled !== 0) && parse_uci_bool(s.enabled, true);
				let src = trim('' + (s.src || 'wan'));
				let dest = trim('' + (s.dest || 'lan'));
				let zone_label = (src != '' && dest != '') ? (src + ' → ' + dest) : (src || dest || '*');
				let action = uc(trim('' + (s.target || 'DNAT')));
				let cnt = match_rule_counters(nft_info, name, id);

				redirects_total++;
				if (enabled)
					rules_enabled++;

				push(rules, {
					id: id,
					kind: 'redirect',
					name: name,
					enabled: enabled ? true : false,
					src: src,
					dest: dest,
					zone_label: zone_label,
					match: format_rule_match(s, 'redirect'),
					action: action,
					packets: cnt.packets,
					bytes: cnt.bytes
				});
			});

			cur.foreach('firewall', 'zone', function(s) {
				let id = s['.name'] || '';
				let zname = trim('' + (s.name || id));
				if (zname == '')
					return;

				let input_pol = uc(trim('' + (s.input || default_input)));
				let output_pol = uc(trim('' + (s.output || default_output)));
				let forward_pol = uc(trim('' + (s.forward || default_forward)));
				let masq = parse_uci_bool(s.masq, false);
				let mtu_fix = parse_uci_bool(s.mtu_fix, false);
				let networks = to_str_array(s.network);
				let forward_to = exists(fwd_map, zname) ? fwd_map[zname] : [];
				let raw_blocked = exists(blocked_map, zname) ? blocked_map[zname] : [];
				let blocked_to = [];
				for (let bi = 0; bi < length(raw_blocked); bi++) {
					let bd = raw_blocked[bi];
					let is_allowed = false;
					for (let fi = 0; fi < length(forward_to); fi++) {
						if (forward_to[fi] == bd) {
							is_allowed = true;
							break;
						}
					}
					if (!is_allowed)
						push_unique(blocked_to, bd);
				}
				let zone_forwardings = exists(fwd_by_src, zname) ? fwd_by_src[zname] : [];

				let display = (length(forward_to) > 0)
					? (zname + ' → ' + join(', ', forward_to))
					: zname;

				let desc_parts = [];
				if (length(networks) > 0)
					push(desc_parts, 'сети: ' + join(', ', networks));
				if (masq)
					push(desc_parts, 'NAT/MASQ');
				if (mtu_fix)
					push(desc_parts, 'MTU fix');
				if (length(desc_parts) == 0)
					push(desc_parts, 'input ' + input_pol + ' · forward ' + forward_pol);

				push(zones, {
					id: id,
					name: zname,
					input: input_pol,
					output: output_pol,
					forward: forward_pol,
					masq: masq ? true : false,
					mtu_fix: mtu_fix ? true : false,
					networks: networks,
					forward_to: forward_to,
					blocked_to: blocked_to,
					forwardings: zone_forwardings,
					display: display,
					description: join(' · ', desc_parts)
				});
			});
		}
	} catch (e) {}

	return {
		ok: true,
		schema_version: SCHEMA_VERSION,
		engine: nft_info.engine,
		ts: now_s,
		summary: {
			zones_count: length(zones),
			rules_total: length(rules),
			rules_enabled: rules_enabled,
			redirects_total: redirects_total,
			drops_packets: nft_info.drops_packets || 0,
			drops_bytes: nft_info.drops_bytes || 0
		},
		zones: zones,
		forwardings: all_forwardings,
		rules: rules
	};
}

function toggle_firewall_rule(id, enabled) {
	let sec_id = (id != null) ? trim('' + id) : '';
	if (sec_id == '' || match(sec_id, /^[A-Za-z0-9_]+$/) == null) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			id: sec_id,
			message: 'Invalid firewall rule id'
		};
	}

	let en = parse_uci_bool(enabled, false);
	let cur = uci.cursor();
	if (!cur || !cur.load('firewall')) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			id: sec_id,
			message: 'Failed to load firewall UCI config: ' + uci_err_msg(cur)
		};
	}

	let sec_type = cur.get('firewall', sec_id);
	if (type(sec_type) != 'string' || (sec_type != 'rule' && sec_type != 'redirect')) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			id: sec_id,
			message: 'Firewall rule not found: ' + sec_id
		};
	}

	if (!cur.set('firewall', sec_id, 'enabled', en ? '1' : '0')) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			id: sec_id,
			message: 'Failed to update rule state: ' + uci_err_msg(cur)
		};
	}

	if (!cur.save('firewall') || !cur.commit('firewall')) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			id: sec_id,
			message: 'Failed to commit firewall config: ' + uci_err_msg(cur)
		};
	}

	let reload_rc = 0;
	if (fs.access('/etc/init.d/firewall', 'x'))
		reload_rc = system(['/etc/init.d/firewall', 'reload']);

	S.fw_summary_cache = { ts: 0, drops_packets: 0, drops_bytes: 0 };
	if (exists(S, 'last_snapshot_cache') && type(S.last_snapshot_cache) == 'object')
		S.last_snapshot_cache.ts = 0;

	return {
		ok: (reload_rc == 0),
		schema_version: SCHEMA_VERSION,
		id: sec_id,
		kind: sec_type,
		enabled: en ? true : false,
		reload_rc: reload_rc,
		message: (reload_rc == 0)
			? ('Rule ' + sec_id + (en ? ' enabled' : ' disabled') + ' and firewall reloaded')
			: ('Rule ' + sec_id + ' saved, but firewall reload exited with code ' + reload_rc)
	};
}

function is_valid_policy(p) {
	return (p == 'ACCEPT' || p == 'REJECT' || p == 'DROP');
}

function parse_strict_bool(val) {
	if (type(val) == 'bool')
		return { ok: true, val: val };
	if (type(val) == 'int') {
		if (val == 0 || val == 1)
			return { ok: true, val: val == 1 };
		return { ok: false, val: false };
	}
	if (type(val) == 'string') {
		let l = lc(trim(val));
		if (l == '1' || l == 'true' || l == 'yes' || l == 'on')
			return { ok: true, val: true };
		if (l == '0' || l == 'false' || l == 'no' || l == 'off')
			return { ok: true, val: false };
	}
	return { ok: false, val: false };
}

function collect_valid_zones(cur) {
	let valid = {};
	cur.foreach('firewall', 'zone', function(s) {
		let zn = trim('' + (s.name || s['.name'] || ''));
		if (zn != '')
			valid[zn] = true;
	});
	return valid;
}

function reload_firewall_and_invalidate() {
	let reload_rc = 0;
	if (fs.access('/etc/init.d/firewall', 'x'))
		reload_rc = system(['/etc/init.d/firewall', 'reload']);

	S.fw_summary_cache = { ts: 0, drops_packets: 0, drops_bytes: 0 };
	if (exists(S, 'last_snapshot_cache') && type(S.last_snapshot_cache) == 'object')
		S.last_snapshot_cache.ts = 0;
	return reload_rc;
}

function save_firewall_zone(zone_id, opts) {
	let sec_id = (zone_id != null) ? trim('' + zone_id) : '';
	if (sec_id == '' || match(sec_id, /^[A-Za-z0-9_]+$/) == null) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			id: sec_id,
			message: 'Invalid firewall zone id'
		};
	}

	let o = (type(opts) == 'object') ? opts : {};
	let cur = uci.cursor();
	if (!cur || !cur.load('firewall')) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			id: sec_id,
			message: 'Failed to load firewall UCI config: ' + uci_err_msg(cur)
		};
	}

	if (cur.get('firewall', sec_id) != 'zone') {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			id: sec_id,
			message: 'Firewall zone not found: ' + sec_id
		};
	}

	let zname = trim('' + (cur.get('firewall', sec_id, 'name') || sec_id));
	let valid_zones = collect_valid_zones(cur);

	let has_input = exists(o, 'input') && o.input != null && trim('' + o.input) != '';
	let has_output = exists(o, 'output') && o.output != null && trim('' + o.output) != '';
	let has_forward = exists(o, 'forward') && o.forward != null && trim('' + o.forward) != '';
	let in_pol = has_input ? uc(trim('' + o.input)) : '';
	let out_pol = has_output ? uc(trim('' + o.output)) : '';
	let fwd_pol = has_forward ? uc(trim('' + o.forward)) : '';

	if (has_input && !is_valid_policy(in_pol))
		return { ok: false, schema_version: SCHEMA_VERSION, id: sec_id, message: 'Invalid input policy: ' + in_pol };
	if (has_output && !is_valid_policy(out_pol))
		return { ok: false, schema_version: SCHEMA_VERSION, id: sec_id, message: 'Invalid output policy: ' + out_pol };
	if (has_forward && !is_valid_policy(fwd_pol))
		return { ok: false, schema_version: SCHEMA_VERSION, id: sec_id, message: 'Invalid forward policy: ' + fwd_pol };

	let has_masq = exists(o, 'masq') && o.masq != null;
	let masq_parsed = has_masq ? parse_strict_bool(o.masq) : { ok: true, val: false };
	if (has_masq && !masq_parsed.ok)
		return { ok: false, schema_version: SCHEMA_VERSION, id: sec_id, message: 'Invalid masq boolean value' };

	let has_mtu = exists(o, 'mtu_fix') && o.mtu_fix != null;
	let mtu_parsed = has_mtu ? parse_strict_bool(o.mtu_fix) : { ok: true, val: false };
	if (has_mtu && !mtu_parsed.ok)
		return { ok: false, schema_version: SCHEMA_VERSION, id: sec_id, message: 'Invalid mtu_fix boolean value' };

	let has_fwd_to = exists(o, 'forward_to') && o.forward_to != null;
	let want_fwd = {};
	let want_list = [];
	if (has_fwd_to) {
		if (type(o.forward_to) != 'array') {
			return {
				ok: false,
				schema_version: SCHEMA_VERSION,
				id: sec_id,
				message: 'Invalid forward_to: expected array of zone names'
			};
		}
		for (let i = 0; i < length(o.forward_to); i++) {
			let tgt = trim('' + (o.forward_to[i] != null ? o.forward_to[i] : ''));
			if (tgt == '' || tgt == zname || !exists(valid_zones, tgt)) {
				return {
					ok: false,
					schema_version: SCHEMA_VERSION,
					id: sec_id,
					message: 'Invalid forward_to destination zone: ' + tgt
				};
			}
			if (!exists(want_fwd, tgt)) {
				want_fwd[tgt] = true;
				push(want_list, tgt);
			}
		}
	}

	if (has_input && !cur.set('firewall', sec_id, 'input', in_pol))
		return { ok: false, schema_version: SCHEMA_VERSION, id: sec_id, message: 'Failed to set input policy: ' + uci_err_msg(cur) };
	if (has_output && !cur.set('firewall', sec_id, 'output', out_pol))
		return { ok: false, schema_version: SCHEMA_VERSION, id: sec_id, message: 'Failed to set output policy: ' + uci_err_msg(cur) };
	if (has_forward && !cur.set('firewall', sec_id, 'forward', fwd_pol))
		return { ok: false, schema_version: SCHEMA_VERSION, id: sec_id, message: 'Failed to set forward policy: ' + uci_err_msg(cur) };
	if (has_masq && !cur.set('firewall', sec_id, 'masq', masq_parsed.val ? '1' : '0'))
		return { ok: false, schema_version: SCHEMA_VERSION, id: sec_id, message: 'Failed to set masq: ' + uci_err_msg(cur) };
	if (has_mtu && !cur.set('firewall', sec_id, 'mtu_fix', mtu_parsed.val ? '1' : '0'))
		return { ok: false, schema_version: SCHEMA_VERSION, id: sec_id, message: 'Failed to set mtu_fix: ' + uci_err_msg(cur) };

	if (has_fwd_to) {
		let existing_by_dest = {};
		cur.foreach('firewall', 'forwarding', function(s) {
			let f_src = trim('' + (s.src || ''));
			let f_dest = trim('' + (s.dest || ''));
			let fid = s['.name'] || '';
			if (f_src != zname || f_dest == '' || fid == '')
				return;
			if (!exists(existing_by_dest, f_dest))
				existing_by_dest[f_dest] = [];
			push(existing_by_dest[f_dest], fid);
		});

		let handled = {};
		let dest_keys = keys(existing_by_dest);
		for (let i = 0; i < length(dest_keys); i++) {
			let d = dest_keys[i];
			let fids = existing_by_dest[d];
			let allow = exists(want_fwd, d);
			for (let j = 0; j < length(fids); j++) {
				let en_val = (allow && j == 0) ? '1' : '0';
				if (!cur.set('firewall', fids[j], 'enabled', en_val)) {
					return {
						ok: false,
						schema_version: SCHEMA_VERSION,
						id: sec_id,
						message: 'Failed to update forwarding ' + zname + ' -> ' + d + ': ' + uci_err_msg(cur)
					};
				}
			}
			if (allow)
				handled[d] = true;
		}

		for (let i = 0; i < length(want_list); i++) {
			let d = want_list[i];
			if (exists(handled, d))
				continue;
			let new_fid = cur.add('firewall', 'forwarding');
			if (!new_fid ||
				!cur.set('firewall', new_fid, 'src', zname) ||
				!cur.set('firewall', new_fid, 'dest', d) ||
				!cur.set('firewall', new_fid, 'enabled', '1')) {
				return {
					ok: false,
					schema_version: SCHEMA_VERSION,
					id: sec_id,
					message: 'Failed to add forwarding ' + zname + ' -> ' + d + ': ' + uci_err_msg(cur)
				};
			}
		}
	}

	if (!cur.save('firewall') || !cur.commit('firewall')) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			id: sec_id,
			message: 'Failed to commit firewall config: ' + uci_err_msg(cur)
		};
	}

	let reload_rc = reload_firewall_and_invalidate();
	return {
		ok: (reload_rc == 0),
		schema_version: SCHEMA_VERSION,
		id: sec_id,
		name: zname,
		reload_rc: reload_rc,
		message: (reload_rc == 0)
			? ('Zone ' + zname + ' saved and firewall reloaded')
			: ('Zone ' + zname + ' saved, but firewall reload exited with code ' + reload_rc)
	};
}

function toggle_firewall_forwarding(src_zone, dest_zone, enabled) {
	let src = (src_zone != null) ? trim('' + src_zone) : '';
	let dest = (dest_zone != null) ? trim('' + dest_zone) : '';
	if (src == '' || dest == '' || src == dest ||
		match(src, /^[A-Za-z0-9_.-]+$/) == null ||
		match(dest, /^[A-Za-z0-9_.-]+$/) == null) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			src: src,
			dest: dest,
			message: 'Invalid source or destination zone'
		};
	}

	let en = parse_uci_bool(enabled, false);
	let cur = uci.cursor();
	if (!cur || !cur.load('firewall')) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			src: src,
			dest: dest,
			message: 'Failed to load firewall UCI config: ' + uci_err_msg(cur)
		};
	}

	let valid_zones = collect_valid_zones(cur);
	if (!exists(valid_zones, src) || !exists(valid_zones, dest)) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			src: src,
			dest: dest,
			message: 'Zone not found: ' + (!exists(valid_zones, src) ? src : dest)
		};
	}

	let matched_ids = [];
	cur.foreach('firewall', 'forwarding', function(s) {
		let f_src = trim('' + (s.src || ''));
		let f_dest = trim('' + (s.dest || ''));
		let fid = s['.name'] || '';
		if (f_src == src && f_dest == dest && fid != '')
			push(matched_ids, fid);
	});

	let fwd_id = '';
	let changed = false;
	if (length(matched_ids) > 0) {
		fwd_id = matched_ids[0];
		for (let i = 0; i < length(matched_ids); i++) {
			let en_val = (en && i == 0) ? '1' : '0';
			if (!cur.set('firewall', matched_ids[i], 'enabled', en_val)) {
				return {
					ok: false,
					schema_version: SCHEMA_VERSION,
					src: src,
					dest: dest,
					message: 'Failed to update forwarding: ' + uci_err_msg(cur)
				};
			}
		}
		changed = true;
	} else if (en) {
		fwd_id = cur.add('firewall', 'forwarding');
		if (!fwd_id ||
			!cur.set('firewall', fwd_id, 'src', src) ||
			!cur.set('firewall', fwd_id, 'dest', dest) ||
			!cur.set('firewall', fwd_id, 'enabled', '1')) {
			return {
				ok: false,
				schema_version: SCHEMA_VERSION,
				src: src,
				dest: dest,
				message: 'Failed to create forwarding: ' + uci_err_msg(cur)
			};
		}
		changed = true;
	}

	if (changed) {
		if (!cur.save('firewall') || !cur.commit('firewall')) {
			return {
				ok: false,
				schema_version: SCHEMA_VERSION,
				src: src,
				dest: dest,
				message: 'Failed to commit firewall config: ' + uci_err_msg(cur)
			};
		}
	}

	let reload_rc = changed ? reload_firewall_and_invalidate() : 0;
	return {
		ok: (reload_rc == 0),
		schema_version: SCHEMA_VERSION,
		id: fwd_id,
		src: src,
		dest: dest,
		enabled: en ? true : false,
		reload_rc: reload_rc,
		message: (reload_rc == 0)
			? ('Forwarding ' + src + ' → ' + dest + (en ? ' enabled' : ' disabled') + (changed ? ' and firewall reloaded' : ''))
			: ('Forwarding ' + src + ' → ' + dest + ' saved, but firewall reload exited with code ' + reload_rc)
	};
}

export { get_firewall_data, get_firewall_drop_totals, toggle_firewall_rule, save_firewall_zone, toggle_firewall_forwarding };
