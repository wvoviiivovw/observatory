'use strict';

import * as fs from 'fs';
import * as uci from 'uci';
import { DOM_CACHE_PATH, DOM_IP_EXPIRY, DOM_NFT_ADD_TMP_PATH, QOS_LOCK_PATH, QOS_SCRIPT_PATH, SCHEMA_VERSION, S } from 'observatory.state';
import { ensure_uci_file, find_bin, is_valid_ip, normalize_domains_list, now_ms, run_cmd } from 'observatory.common';

const QOS_STATUS_CACHE_TTL_MS = 5000;

function acquire_qos_lock(max_wait_ms) {
	let deadline_loops = int((max_wait_ms || 2000) / 100);
	if (deadline_loops < 1) deadline_loops = 1;
	for (let i = 0; i < deadline_loops; i++) {
		let made = false;
		try { made = (fs.mkdir(QOS_LOCK_PATH) == true); } catch (e) { made = false; }
		if (made)
			return true;
		let st = null;
		try { st = fs.stat(QOS_LOCK_PATH); } catch (e) { st = null; }
		if (st && (time() - int(st.mtime || 0)) >= 30) {
			try { fs.rmdir(QOS_LOCK_PATH); } catch (e) {}
			try { made = (fs.mkdir(QOS_LOCK_PATH) == true); } catch (e) { made = false; }
			if (made)
				return true;
		}
		if (i + 1 < deadline_loops) {
			if (type(sleep) == 'function')
				sleep(100);
			else
				system(['sleep', '1']);
		}
	}
	return false;
}

function release_qos_lock() {
	try { fs.rmdir(QOS_LOCK_PATH); } catch (e) {}
}
function is_blockable_ip_qos(ip) {
	if (!is_valid_ip(ip))
		return false;
	if (index(ip, ':') >= 0) {
		let l = lc(ip);
		if (l == '::' || l == '::1')
			return false;
		if (substr(l, 0, 4) == 'fe80' || substr(l, 0, 2) == 'ff')
			return false;
		return true;
	}
	if (ip == '0.0.0.0' || ip == '255.255.255.255')
		return false;
	if (substr(ip, 0, 4) == '127.' || substr(ip, 0, 8) == '169.254.')
		return false;
	return true;
}

function make_domain_set_base(sec_id) {
	let clean = replace('' + (sec_id || ''), /[^a-zA-Z0-9_]/g, '_');
	if (length(clean) > 24)
		clean = substr(clean, 0, 24);
	return 'dom_' + clean;
}

function is_dom_or_sub(dom, parent) {
	if (!dom || !parent)
		return false;
	let d = lc(dom);
	let p = lc(parent);
	if (d == p)
		return true;
	let lp = length(p);
	let ld = length(d);
	if (ld > lp + 1 && substr(d, ld - lp - 1) == ('.' + p))
		return true;
	return false;
}

function load_per_device_domain_rules(force) {
	let now_t = time();
	if (!force && (now_t - S.per_dev_dom_rules_ts) < 15)
		return;
	S.per_dev_dom_rules_ts = now_t;
	if ((now_t - S.pushed_dom_set_reset_ts) > 600) {
		S.pushed_dom_set_ips = {};
		S.pushed_dom_set_reset_ts = now_t;
	}
	let list = [];
	let cur = uci.cursor();
	if (cur && cur.load('observatory')) {
		cur.foreach('observatory', 'limit_rule', function(s) {
			if (s.enabled != '1')
				return;
			if (lc(trim('' + (s.rule_type || 'speed'))) != 'block_domains')
				return;
			let target = trim('' + (s.target || ''));
			if (target == '' || lc(target) == 'all' || target == '*')
				return;
			let doms = normalize_domains_list('' + (s.domains || ''));
			if (length(doms) == 0)
				return;
			push(list, {
				set_base: make_domain_set_base(s['.name']),
				domains: doms
			});
		});
	}
	S.per_dev_dom_rules_cache = list;
}

function write_dom_cache_atomic(cache) {
	if (type(cache) != 'object' || type(cache.domains) != 'object')
		return;
	let tmp = DOM_CACHE_PATH + '.tmp';
	try {
		fs.writefile(tmp, sprintf('%J', cache));
		if (fs.rename(tmp, DOM_CACHE_PATH) != true)
			fs.writefile(DOM_CACHE_PATH, sprintf('%J', cache));
	} catch (e) {}
}

function read_dom_cache_safe() {
	let raw = fs.readfile(DOM_CACHE_PATH);
	if (!raw || trim(raw) == '')
		return { domains: {} };
	try {
		let obj = json(raw);
		if (type(obj) == 'object' && type(obj.domains) == 'object')
			return obj;
	} catch (e) {}
	return { domains: {} };
}

function seed_dom_cache_for_domains(dom_list) {
	if (type(dom_list) != 'array' || length(dom_list) == 0)
		return;
	if (!acquire_qos_lock(3000))
		return;
	try {
		let cache = read_dom_cache_safe();
		let now_t = time();
		let dirty = false;
		let ikeys = keys(S.ip_dns_map);
		for (let i = 0; i < length(ikeys); i++) {
			let ip = ikeys[i];
			let ent = S.ip_dns_map[ip];
			if (!ent || ent.qtype == 'HOST' || !is_blockable_ip_qos(ip))
				continue;
			let matched_dom = null;
			for (let j = 0; j < length(dom_list); j++) {
				let rd = dom_list[j];
				if (ent.domain && is_dom_or_sub(ent.domain, rd)) {
					matched_dom = lc(ent.domain);
					break;
				}
				if (ent.cname && is_dom_or_sub(ent.cname, rd)) {
					matched_dom = lc(ent.cname);
					break;
				}
			}
			if (!matched_dom)
				continue;
			if (!exists(cache.domains, matched_dom) || type(cache.domains[matched_dom]) != 'object')
				cache.domains[matched_dom] = { v4: [], v6: [], ts: now_t };
			let rec = cache.domains[matched_dom];
			if (type(rec.v4) != 'array') rec.v4 = [];
			if (type(rec.v6) != 'array') rec.v6 = [];
			if (index(ip, ':') >= 0) {
				if (index(rec.v6, ip) < 0 && length(rec.v6) < 64) {
					push(rec.v6, ip);
					rec.ts = now_t;
					dirty = true;
				}
			} else {
				if (index(rec.v4, ip) < 0 && length(rec.v4) < 64) {
					push(rec.v4, ip);
					rec.ts = now_t;
					dirty = true;
				}
			}
		}
		if (dirty)
			write_dom_cache_atomic(cache);
	} catch (e) {}
	release_qos_lock();
}

function maybe_queue_dom_block_ip(ip, dom, cn, qtype) {
	if (qtype == 'HOST' || length(S.per_dev_dom_rules_cache) == 0)
		return;
	if (!is_blockable_ip_qos(ip))
		return;
	let is_v6 = (index(ip, ':') >= 0);
	let qk = is_v6 ? lc(ip) : ip;

	for (let i = 0; i < length(S.per_dev_dom_rules_cache); i++) {
		let r = S.per_dev_dom_rules_cache[i];
		let matched_dom = null;
		for (let j = 0; j < length(r.domains); j++) {
			let rd = r.domains[j];
			if (dom && is_dom_or_sub(dom, rd)) {
				matched_dom = lc(dom);
				break;
			}
			if (cn && is_dom_or_sub(cn, rd)) {
				matched_dom = lc(cn);
				break;
			}
		}
		if (!matched_dom)
			continue;
		let sname = r.set_base + (is_v6 ? '_v6' : '_v4');
		let pkey = sname + '|' + qk;
		if (!exists(S.pushed_dom_set_ips, pkey)) {
			S.pushed_dom_set_ips[pkey] = true;
			if (!exists(S.pending_nft_dom_adds, sname))
				S.pending_nft_dom_adds[sname] = {};
			S.pending_nft_dom_adds[sname][qk] = true;
			if (!exists(S.pending_cache_dom_adds, matched_dom))
				S.pending_cache_dom_adds[matched_dom] = { v4: [], v6: [] };
			let arr = is_v6 ? S.pending_cache_dom_adds[matched_dom].v6 : S.pending_cache_dom_adds[matched_dom].v4;
			if (index(arr, qk) < 0 && length(arr) < 64)
				push(arr, qk);
		}
	}
}

function flush_pending_dom_block_ips() {
	let snames = keys(S.pending_nft_dom_adds);
	let cdoms = keys(S.pending_cache_dom_adds);
	if (length(snames) == 0 && length(cdoms) == 0)
		return;
	if (!acquire_qos_lock(2000))
		return;

	try {
		let nft_lines = [];
		for (let i = 0; i < length(snames); i++) {
			let sname = snames[i];
			let ips = keys(S.pending_nft_dom_adds[sname]);
			if (length(ips) > 0)
				push(nft_lines, 'add element inet observatory_qos ' + sname + ' { ' + join(', ', ips) + ' }');
		}
		S.pending_nft_dom_adds = {};

		if (length(cdoms) > 0) {
			let cache = read_dom_cache_safe();
			let now_t = time();
			let ckeys = keys(cache.domains);
			for (let i = 0; i < length(ckeys); i++) {
				let ent = cache.domains[ckeys[i]];
				if (type(ent) != 'object' || (now_t - int(ent.ts || 0)) > DOM_IP_EXPIRY)
					delete cache.domains[ckeys[i]];
			}
			for (let i = 0; i < length(cdoms); i++) {
				let d = cdoms[i];
				let add = S.pending_cache_dom_adds[d];
				if (!exists(cache.domains, d) || type(cache.domains[d]) != 'object')
					cache.domains[d] = { v4: [], v6: [], ts: now_t };
				let rec = cache.domains[d];
				if (type(rec.v4) != 'array') rec.v4 = [];
				if (type(rec.v6) != 'array') rec.v6 = [];
				for (let j = 0; j < length(add.v4); j++) {
					if (index(rec.v4, add.v4[j]) < 0 && length(rec.v4) < 64)
						push(rec.v4, add.v4[j]);
				}
				for (let j = 0; j < length(add.v6); j++) {
					if (index(rec.v6, add.v6[j]) < 0 && length(rec.v6) < 64)
						push(rec.v6, add.v6[j]);
				}
				rec.ts = now_t;
			}
			write_dom_cache_atomic(cache);
		}
		S.pending_cache_dom_adds = {};

		if (length(nft_lines) > 0) {
			let nft_bin = find_bin(['/usr/sbin/nft', '/sbin/nft', '/usr/bin/nft', '/bin/nft', '/opt/sbin/nft', '/opt/bin/nft']);
			if (nft_bin) {
				fs.writefile(DOM_NFT_ADD_TMP_PATH, join('\n', nft_lines) + '\n');
				run_cmd(nft_bin + ' -f ' + DOM_NFT_ADD_TMP_PATH + ' >/dev/null 2>&1');
			}
		}
	} catch (e) {}
	release_qos_lock();
}

function read_qos_nft_counters() {
	let counters = {};
	let nft_bin = find_bin(['/usr/sbin/nft', '/sbin/nft', '/usr/bin/nft', '/bin/nft', '/opt/sbin/nft', '/opt/bin/nft']);
	if (!nft_bin)
		return counters;
	let raw = run_cmd(nft_bin + ' list counters table inet observatory_qos 2>/dev/null');
	if (!raw || trim(raw) == '')
		return counters;
	let lines = split(raw, '\n');
	let cur_name = null;
	for (let i = 0; i < length(lines); i++) {
		let l = trim(lines[i]);
		if (l == '')
			continue;
		let cm = match(l, /^counter[ \t]+"?([a-zA-Z0-9_]+)"?[ \t]*\{/);
		if (cm) {
			cur_name = cm[1];
			if (!exists(counters, cur_name))
				counters[cur_name] = { pkts: 0, bytes: 0 };
		}
		if (cur_name != null) {
			let pm = match(l, /packets[ \t]+([0-9]+)[ \t]+bytes[ \t]+([0-9]+)/);
			if (pm) {
				counters[cur_name].pkts = int(pm[1]);
				counters[cur_name].bytes = int(pm[2]);
			}
			if (index(l, '}') >= 0)
				cur_name = null;
		}
	}
	return counters;
}

function invoke_qos(action) {
	if (!S.qos_status_cache)
		S.qos_status_cache = { ts: 0, data: null };
	if (action != 'status') {
		S.qos_status_cache.ts = 0;
		S.qos_status_cache.data = null;
	} else {
		let now_t = now_ms();
		if (S.qos_status_cache.data != null && S.qos_status_cache.ts > 0 &&
			(now_t - S.qos_status_cache.ts) >= 0 &&
			(now_t - S.qos_status_cache.ts) < QOS_STATUS_CACHE_TTL_MS) {
			return S.qos_status_cache.data;
		}
	}
	if (!fs.access(QOS_SCRIPT_PATH, 'r')) {
		ensure_uci_file();
		let ecur = uci.cursor();
		let qe = lc(trim('' + (ecur.get('observatory', 'settings', 'qos_engine') || 'auto')));
		if (qe != 'tc' && qe != 'nft') qe = 'auto';
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			applied_count: 0,
			rules: [],
			has_nft: false,
			has_tc: false,
			has_fq_codel: false,
			has_cake: false,
			qos_engine_configured: qe,
			qos_engine_active: 'nft_police',
			qos_fallback_reason: 'QoS helper script not found',
			tc_devs: [],
			error: 'QoS helper script not found: ' + QOS_SCRIPT_PATH
		};
	}
	let ucode_bin = find_bin(['/usr/bin/ucode', '/bin/ucode']) || 'ucode';
	let out = run_cmd(ucode_bin + ' ' + QOS_SCRIPT_PATH + ' ' + action + ' 2>&1');
	let parsed = null;
	let raw_err = '';
	if (out && trim(out) != '') {
		let lines = split(trim(out), '\n');
		for (let i = length(lines) - 1; i >= 0; i--) {
			let l = trim(lines[i]);
			if (substr(l, 0, 1) == '{') {
				try {
					parsed = json(l);
					break;
				} catch (e) {
					parsed = null;
				}
			}
		}
		if (!parsed)
			raw_err = trim(out);
	} else if (!out) {
		raw_err = 'Failed to execute ' + ucode_bin + ' ' + QOS_SCRIPT_PATH + ' (popen failed)';
	}
	ensure_uci_file();
	let cur = uci.cursor();
	let fo = cur.get('firewall', '@defaults[0]', 'flow_offloading');
	let fo_hw = cur.get('firewall', '@defaults[0]', 'flow_offloading_hw');
	let qe_cfg = lc(trim('' + (cur.get('observatory', 'settings', 'qos_engine') || 'auto')));
	if (qe_cfg != 'tc' && qe_cfg != 'nft') qe_cfg = 'auto';
	let cron_txt = fs.readfile('/etc/crontabs/root') || '';

	if (!parsed) {
		parsed = {
			ok: false,
			schema_version: SCHEMA_VERSION,
			applied_count: 0,
			rules: [],
			has_nft: false,
			has_tc: false,
			has_fq_codel: false,
			has_cake: false,
			qos_engine_configured: qe_cfg,
			qos_engine_active: 'nft_police',
			qos_fallback_reason: (raw_err != '') ? raw_err : 'qos helper failed',
			tc_devs: [],
			error: (raw_err != '') ? raw_err : 'qos helper failed'
		};
	}
	parsed.schema_version = SCHEMA_VERSION;
	if (!parsed.qos_engine_configured)
		parsed.qos_engine_configured = qe_cfg;
	if (!parsed.qos_engine_active)
		parsed.qos_engine_active = 'nft_police';
	if (!exists(parsed, 'qos_fallback_reason'))
		parsed.qos_fallback_reason = null;
	parsed.has_tc = parsed.has_tc ? true : false;
	parsed.has_fq_codel = parsed.has_fq_codel ? true : false;
	parsed.has_cake = parsed.has_cake ? true : false;
	if (type(parsed.tc_devs) != 'array')
		parsed.tc_devs = [];
	if (type(parsed.rules) == 'array' && length(parsed.rules) > 0) {
		let cnt_map = read_qos_nft_counters();
		for (let i = 0; i < length(parsed.rules); i++) {
			let r = parsed.rules[i];
			if (type(r) != 'object')
				continue;
			r.active_now = (type(r.active_now) == 'bool') ? r.active_now : (r.active_now == 1 || r.active_now == '1');
			let cname = (r.counter_name && r.counter_name != '') ? r.counter_name : null;
			if (!cname && r.id != null) {
				let clean = replace('' + r.id, /[^a-zA-Z0-9_]/g, '_');
				if (length(clean) > 36)
					clean = substr(clean, 0, 36) + '_' + sprintf('%04d', i + 1);
				if (clean != '')
					cname = 'sm_cnt_' + clean;
			}
			let hit = (cname && exists(cnt_map, cname)) ? cnt_map[cname] : null;
			r.hits_pkts = hit ? hit.pkts : 0;
			r.hits_bytes = hit ? hit.bytes : 0;
		}
	}
	parsed.flow_offloading = (fo == '1' || fo_hw == '1');
	parsed.cron_active = (index(cron_txt, QOS_SCRIPT_PATH) >= 0);
	if (action == 'status' && parsed.ok) {
		S.qos_status_cache.ts = now_ms();
		S.qos_status_cache.data = parsed;
	}
	return parsed;
}

export { is_blockable_ip_qos, make_domain_set_base, is_dom_or_sub, load_per_device_domain_rules, write_dom_cache_atomic, read_dom_cache_safe, seed_dom_cache_for_domains, maybe_queue_dom_block_ip, flush_pending_dom_block_ips, read_qos_nft_counters, invoke_qos };
