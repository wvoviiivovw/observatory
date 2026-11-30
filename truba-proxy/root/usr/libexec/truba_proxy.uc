#!/usr/bin/ucode
'use strict';

import * as fs from 'fs';
import * as uci from 'uci';
import { find_bin, run_cmd, run_cmd_status, sh_quote, read_trimmed, read_memtotal_kb, is_low_ram_effective } from 'truba_proxy.common';
import { parse_proxy_uri } from 'truba_proxy.uri_parser';

const LOCK_PATH = '/tmp/truba_proxy.lock';
const RUN_DIR = '/tmp/truba_proxy';
const LAST_GOOD_DIR = '/tmp/truba_proxy/last_good';
const PID_PATHS = ['/var/run/truba_proxy.pid', '/tmp/truba_proxy/sing-box.pid'];
const NFT_TABLE = 'truba_proxy';
const INIT_SCRIPT = '/etc/init.d/truba_proxy';
const DNS_DROPIN = 'truba_proxy_dns.conf';
// truba-proxy owns fwmark/ct mark bits 0..7 ONLY. 0x0fff0000 belongs to observatory_qos.uc.
const MARK_MASK_HEX = '0x000000ff';
const RT_TABLE_MIN = 100;
const RT_TABLE_MAX = 119;
const RT_TABLE_DEFAULT = 105;
const CONFLICT_SERVICES = ['podkop', 'homeproxy', 'openclash', 'nikki', 'passwall', 'tachyon'];
const SINGBOX_BINS = ['/usr/bin/sing-box-extended', '/usr/bin/podkop-engine', '/usr/bin/sing-box', '/usr/sbin/sing-box', '/opt/sing-box/sing-box'];

function acquire_lock(max_wait_ms) {
	let loops = int((max_wait_ms || 5000) / 100);
	if (loops < 1) loops = 1;
	for (let i = 0; i < loops; i++) {
		let made = false;
		try { made = (fs.mkdir(LOCK_PATH) == true); } catch (e) { made = false; }
		if (made)
			return true;
		let st = null;
		try { st = fs.stat(LOCK_PATH); } catch (e) { st = null; }
		if (st && (time() - int(st.mtime || 0)) >= 30) {
			try { fs.rmdir(LOCK_PATH); } catch (e) {}
			try { made = (fs.mkdir(LOCK_PATH) == true); } catch (e) { made = false; }
			if (made)
				return true;
		}
		if (i + 1 < loops) {
			if (type(sleep) == 'function')
				sleep(100);
			else
				system(['sleep', '1']);
		}
	}
	return false;
}

function release_lock() {
	try { fs.rmdir(LOCK_PATH); } catch (e) {}
}

function emit(obj) {
	print(sprintf('%J\n', obj));
}

function read_cfg() {
	let cfg = { low_ram_mode: 'auto' };
	try {
		let c = uci.cursor();
		let v = c.get('truba_proxy', 'settings', 'low_ram_mode');
		if (v == null)
			v = c.get('truba_proxy', 'global', 'low_ram_mode');
		if (v != null)
			cfg.low_ram_mode = v;
	} catch (e) {}
	return cfg;
}

function find_singbox() {
	return find_bin(SINGBOX_BINS);
}

function detect_engine() {
	let r = { found: false, path: null, version: null, version_family: null, engine_variant: null, tags: [], features: {} };
	let bin = find_singbox();
	if (!bin)
		return r;
	r.found = true;
	r.path = bin;
	let out = run_cmd(sh_quote(bin) + ' version 2>&1') || '';
	let low = lc(out);
	let vm = match(out, /version[ \t]+v?([0-9]+)\.([0-9]+)\.?([0-9A-Za-z.+-]*)/);
	if (vm) {
		r.version = vm[1] + '.' + vm[2] + (vm[3] != '' ? '.' + vm[3] : '');
		let major = int(vm[1]);
		let minor = int(vm[2]);
		r.version_family = (major > 1 || minor >= 12) ? '1.12+' : '1.11';
	}
	let tm = match(out, /Tags:[ \t]*([^\n]*)/);
	let tags = [];
	if (tm) {
		let parts = split(trim(tm[1]), ',');
		for (let i = 0; i < length(parts); i++) {
			let t = trim(parts[i]);
			if (t != '')
				push(tags, t);
		}
	}
	r.tags = tags;
	let has = function(name) {
		for (let i = 0; i < length(tags); i++) {
			if (tags[i] == name)
				return true;
		}
		return false;
	};
	let is_ext = index(low, 'extended') >= 0 || index(bin, 'extended') >= 0;
	let is_podkop = index(low, 'podkop') >= 0 || index(bin, 'podkop') >= 0;
	r.engine_variant = is_ext ? 'sing-box-extended' : (is_podkop ? 'podkop-engine' : 'sing-box');
	r.features = {
		with_gvisor: has('with_gvisor'),
		with_utls: has('with_utls'),
		with_wireguard: has('with_wireguard'),
		xhttp: has('xhttp') || is_ext || is_podkop,
		amnezia: has('amnezia') || has('with_amnezia') || is_ext || is_podkop
	};
	return r;
}

function service_installed(svc) {
	return fs.access('/etc/init.d/' + svc, 'x') == true;
}

function service_enabled(svc) {
	return run_cmd_status('/etc/init.d/' + svc + ' enabled >/dev/null 2>&1') == 0;
}

function service_running(svc) {
	if (run_cmd_status('/etc/init.d/' + svc + ' running >/dev/null 2>&1') == 0)
		return true;
	if (svc == 'openclash')
		return run_cmd_status('pidof clash >/dev/null 2>&1') == 0;
	return false;
}

function detect_conflicts() {
	let list = [];
	for (let i = 0; i < length(CONFLICT_SERVICES); i++) {
		let s = CONFLICT_SERVICES[i];
		let inst = service_installed(s);
		if (!inst)
			continue;
		let en = service_enabled(s);
		let rn = service_running(s);
		push(list, { service: s, installed: true, enabled: en, running: rn, active: (en || rn) });
	}
	return list;
}

function managed_pid() {
	for (let i = 0; i < length(PID_PATHS); i++) {
		let s = read_trimmed(PID_PATHS[i]);
		if (s && match(s, /^[0-9]+$/)) {
			let pid = int(s);
			if (pid > 1 && fs.access('/proc/' + pid, 'r'))
				return pid;
		}
	}
	return 0;
}

function nft_table_exists() {
	return run_cmd_status('nft list table inet ' + NFT_TABLE + ' >/dev/null 2>&1') == 0;
}

function cmd_status() {
	let cfg = read_cfg();
	let eng = detect_engine();
	let pid = managed_pid();
	emit({
		ok: true,
		engine: eng,
		mem_total_kb: read_memtotal_kb(),
		low_ram_mode: cfg.low_ram_mode,
		low_ram_effective: is_low_ram_effective(cfg),
		running: pid > 0,
		pid: pid,
		nft_table: nft_table_exists(),
		last_good: fs.access(LAST_GOOD_DIR, 'r') == true,
		mark_mask: MARK_MASK_HEX,
		conflicts: detect_conflicts()
	});
}

function cmd_conflicts() {
	emit({ ok: true, conflicts: detect_conflicts() });
}

function cmd_parse_uri(args) {
	let raw = (length(args) > 0) ? join(' ', args) : null;
	if (raw == null || raw == '-') {
		try { raw = fs.stdin.read('all'); } catch (e) { raw = ''; }
	}
	emit(parse_proxy_uri(raw || ''));
}

// ---------- network teardown ----------

function remove_nft(actions) {
	if (nft_table_exists()) {
		if (run_cmd_status('nft delete table inet ' + NFT_TABLE + ' >/dev/null 2>&1') == 0)
			push(actions, 'nft: deleted table inet ' + NFT_TABLE);
	}
}

function table_in_range(n) {
	return n >= RT_TABLE_MIN && n <= RT_TABLE_MAX;
}

function remove_ip_rules(actions, family_flag, tables) {
	for (let guard = 0; guard < 64; guard++) {
		let out = run_cmd('ip ' + family_flag + ' rule show 2>/dev/null') || '';
		let lines = split(out, '\n');
		let pref = -1;
		for (let i = 0; i < length(lines); i++) {
			let m = match(lines[i], /^([0-9]+):[ \t]+(.*)$/);
			if (!m)
				continue;
			let body = m[2];
			let hit = false;
			let fm = match(body, /fwmark (0x[0-9a-fA-F]+)\/0xff([ \t]|$)/);
			if (fm)
				hit = true;
			let tm = match(body, /lookup ([0-9]+)$/);
			if (tm && table_in_range(int(tm[1]))) {
				hit = true;
				tables[int(tm[1])] = true;
			}
			if (hit) {
				pref = int(m[1]);
				if (fm) {
					let t2 = match(body, /lookup ([0-9]+)/);
					if (t2 && table_in_range(int(t2[1])))
						tables[int(t2[1])] = true;
				}
				break;
			}
		}
		if (pref < 0)
			return;
		if (run_cmd_status('ip ' + family_flag + ' rule del pref ' + pref + ' >/dev/null 2>&1') != 0)
			return;
		push(actions, 'ip' + (family_flag == '-6' ? ' -6' : '') + ': removed rule pref ' + pref);
	}
}

function flush_routes(actions, tables) {
	tables[RT_TABLE_DEFAULT] = true;
	let ks = sort(keys(tables));
	for (let i = 0; i < length(ks); i++) {
		let t = int(ks[i]);
		if (!table_in_range(t))
			continue;
		let r4 = run_cmd_status('ip route flush table ' + t + ' >/dev/null 2>&1');
		run_cmd_status('ip -6 route flush table ' + t + ' >/dev/null 2>&1');
		if (r4 == 0)
			push(actions, 'ip: flushed route table ' + t);
	}
}

function remove_dnsmasq_dropins(actions) {
	let removed = 0;
	let dirs = [];
	let tmp = null;
	try { tmp = fs.lsdir('/tmp'); } catch (e) { tmp = null; }
	for (let i = 0; tmp && i < length(tmp); i++) {
		if (match(tmp[i], /^dnsmasq.*\.d$/))
			push(dirs, '/tmp/' + tmp[i]);
	}
	push(dirs, '/etc/dnsmasq.d');
	for (let i = 0; i < length(dirs); i++) {
		let p = dirs[i] + '/' + DNS_DROPIN;
		if (fs.access(p, 'r')) {
			let ok = null;
			try { ok = fs.unlink(p); } catch (e) { ok = null; }
			if (ok) {
				removed++;
				push(actions, 'dnsmasq: removed ' + p);
			}
		}
	}
	if (removed > 0) {
		if (fs.access('/etc/init.d/dnsmasq', 'x')) {
			system(['/etc/init.d/dnsmasq', 'restart']);
			push(actions, 'dnsmasq: restarted');
		}
	}
}

function teardown_net(actions) {
	remove_nft(actions);
	let tables = {};
	remove_ip_rules(actions, '-4', tables);
	remove_ip_rules(actions, '-6', tables);
	flush_routes(actions, tables);
	remove_dnsmasq_dropins(actions);
}

function cmd_stop_net() {
	let actions = [];
	if (!acquire_lock(5000)) {
		emit({ ok: false, error: 'lock busy', actions: actions });
		return;
	}
	try { teardown_net(actions); } catch (e) { push(actions, 'error: ' + e); }
	release_lock();
	emit({ ok: true, actions: actions });
}

function cmd_restore() {
	let actions = [];
	// Stop the service first (outside the lock: init script may call stop-net which takes it).
	if (fs.access(INIT_SCRIPT, 'x')) {
		system([INIT_SCRIPT, 'stop']);
		push(actions, 'service: stopped truba_proxy');
	}
	if (!acquire_lock(5000)) {
		emit({ ok: false, error: 'lock busy', actions: actions });
		return;
	}
	try {
		let pid = managed_pid();
		if (pid > 0) {
			system(['kill', '' + pid]);
			if (type(sleep) == 'function')
				sleep(500);
			if (fs.access('/proc/' + pid, 'r'))
				system(['kill', '-9', '' + pid]);
			push(actions, 'process: killed pid ' + pid);
		}
		teardown_net(actions);
	} catch (e) {
		push(actions, 'error: ' + e);
	}
	release_lock();
	emit({ ok: true, actions: actions });
}

// ---------- main ----------

let argv = (type(ARGV) == 'array') ? ARGV : [];
let sub = argv[0] || '';
let rest = slice(argv, 1);

if (sub == 'status')
	cmd_status();
else if (sub == 'conflicts')
	cmd_conflicts();
else if (sub == 'parse-uri')
	cmd_parse_uri(rest);
else if (sub == 'restore')
	cmd_restore();
else if (sub == 'stop-net')
	cmd_stop_net();
else {
	emit({ ok: false, error: 'usage: truba_proxy.uc status|conflicts|parse-uri [uri|-]|restore|stop-net' });
	exit(1);
}
