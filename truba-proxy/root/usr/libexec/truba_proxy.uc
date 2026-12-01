#!/usr/bin/ucode
'use strict';

import * as fs from 'fs';
import * as uci from 'uci';
import { find_bin, run_cmd, run_cmd_status, sh_quote, read_trimmed, write_if_changed, read_memtotal_kb, is_low_ram_effective } from 'truba_proxy.common';
import { parse_proxy_uri, parse_subscription_payload } from 'truba_proxy.uri_parser';
import { get_raw_config, save_outbound, sub_meta_path, sub_nodes_path, SUBS_DIR, GEO_PATH_PREFIXES } from 'truba_proxy.config';
import { gather_ctx, prepare_rulesets, build as compile_build, RUN_DIR, OBSERVATORY_D, TPROXY_MARK, TUN_MARK, TPROXY_TABLE, TUN_TABLE } from 'truba_proxy.compiler';

const LOCK_PATH = '/tmp/truba_proxy.lock';
const STAGE_DIR = '/tmp/truba_proxy/stage';
const LAST_GOOD_DIR = '/tmp/truba_proxy/last_good';
const PID_PATHS = ['/var/run/truba_proxy.pid', '/tmp/truba_proxy/sing-box.pid'];
const NFT_TABLE = 'truba_proxy';
const INIT_SCRIPT = '/etc/init.d/truba_proxy';
const DNS_DROPIN = 'truba_proxy_dns.conf';
const CRON_FILE = '/etc/crontabs/root';
const CRON_TAG = '/usr/libexec/truba_proxy.uc';
// truba-proxy owns fwmark/ct mark bits 0..7 ONLY. 0x0fff0000 belongs to observatory_qos.uc.
const MARK_MASK_HEX = '0x000000ff';
const RT_TABLE_MIN = 100;
const RT_TABLE_MAX = 119;
const RT_TABLE_DEFAULT = 105;
const CONFLICT_SERVICES = ['podkop', 'homeproxy', 'openclash', 'nikki', 'passwall', 'tachyon', 'sing-box'];
const SINGBOX_BINS = ['/usr/bin/sing-box-extended', '/usr/bin/podkop-engine', '/usr/bin/sing-box', '/usr/sbin/sing-box', '/opt/bin/sing-box', '/opt/sing-box/sing-box'];
const STAGE_FILES = ['config.json', 'truba_proxy.nft', 'truba_proxy_dns.conf', 'net.json'];

function ensure_dir(path) {
	let parts = split(path, '/');
	let cur = '';
	for (let i = 0; i < length(parts); i++) {
		if (parts[i] == '')
			continue;
		cur += '/' + parts[i];
		try { fs.mkdir(cur); } catch (e) {}
	}
}

function sleep_ms(ms) {
	if (type(sleep) == 'function') {
		sleep(ms);
	} else {
		let sec = int(ms / 1000);
		if (sec < 1) sec = 1;
		system(['sleep', '' + sec]);
	}
}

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
		if (i + 1 < loops)
			sleep_ms(100);
	}
	return false;
}

function release_lock() {
	try { fs.rmdir(LOCK_PATH); } catch (e) {}
}

function run_init_unlocked(action) {
	if (!fs.access(INIT_SCRIPT, 'x'))
		return -1;
	return run_cmd_status('TRUBA_APPLYING=1 ' + sh_quote(INIT_SCRIPT) + ' ' + sh_quote(action) + ' >/dev/null 2>&1');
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

function detect_external_singbox_running() {
	let mpid = managed_pid();
	let pids_raw = run_cmd('pidof sing-box sing-box-extended podkop-engine 2>/dev/null') || '';
	let parts = split(trim(pids_raw), /[ \t\r\n]+/);
	for (let i = 0; i < length(parts); i++) {
		let p = trim(parts[i]);
		if (!match(p, /^[0-9]+$/))
			continue;
		let pid = int(p);
		if (pid <= 1 || pid == mpid)
			continue;
		return true;
	}
	return false;
}

function detect_conflicts() {
	let list = [];
	let singbox_entry = null;
	for (let i = 0; i < length(CONFLICT_SERVICES); i++) {
		let s = CONFLICT_SERVICES[i];
		let inst = service_installed(s);
		if (!inst)
			continue;
		let en = service_enabled(s);
		let rn = service_running(s);
		let item = { service: s, installed: true, enabled: en, running: rn, active: (en || rn) };
		push(list, item);
		if (s == 'sing-box')
			singbox_entry = item;
	}
	let ext_sb = detect_external_singbox_running();
	if (ext_sb) {
		let covered = false;
		for (let i = 0; i < length(list); i++) {
			if (list[i].running) {
				covered = true;
				break;
			}
		}
		if (singbox_entry != null && !singbox_entry.running && !covered) {
			singbox_entry.running = true;
			singbox_entry.active = true;
			covered = true;
		}
		if (!covered) {
			push(list, { service: 'sing-box', installed: true, enabled: false, running: true, active: true });
		}
	}
	return list;
}

function nft_table_exists() {
	return run_cmd_status('nft list table inet ' + NFT_TABLE + ' >/dev/null 2>&1') == 0;
}

function copy_file_atomic(src, dst) {
	let data = null;
	try { data = fs.readfile(src); } catch (e) { data = null; }
	if (data == null)
		return false;
	return write_if_changed(dst, data) != null;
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

function active_dnsmasq_dirs() {
	let dirs = [];
	let tmp = null;
	try { tmp = fs.lsdir('/tmp'); } catch (e) { tmp = null; }
	for (let i = 0; tmp && i < length(tmp); i++) {
		if (match(tmp[i], /^dnsmasq.*\.d$/))
			push(dirs, '/tmp/' + tmp[i]);
	}
	if (!length(dirs)) {
		ensure_dir('/tmp/dnsmasq.d');
		push(dirs, '/tmp/dnsmasq.d');
	}
	return dirs;
}

function cmd_status() {
	let full = get_raw_config();
	let g = full.global || read_cfg();
	let eng = detect_engine();
	let pid = managed_pid();
	let net = read_json_file(RUN_DIR + '/net.json');
	emit({
		ok: true,
		mode: g.mode || 'external',
		enabled: g.enabled == '1',
		intercept_mode: (net && net.mode) ? net.mode : (g.intercept_mode || 'tun'),
		engine: eng,
		mem_total_kb: read_memtotal_kb(),
		low_ram_mode: g.low_ram_mode || 'auto',
		low_ram_effective: is_low_ram_effective(g),
		running: pid > 0,
		pid: pid,
		nft_table: nft_table_exists(),
		last_good: fs.access(LAST_GOOD_DIR + '/config.json', 'r') == true,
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

// ---------- network teardown & setup ----------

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
	tables[TUN_TABLE] = true;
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

function apply_dnsmasq_dropin(dns_conf_path, actions) {
	let data = null;
	try { data = fs.readfile(dns_conf_path); } catch (e) { data = null; }
	if (data == null)
		return;
	let dirs = active_dnsmasq_dirs();
	let changed = false;
	for (let i = 0; i < length(dirs); i++) {
		let p = dirs[i] + '/' + DNS_DROPIN;
		let r = write_if_changed(p, data);
		if (r == true) {
			changed = true;
			push(actions, 'dnsmasq: updated ' + p);
		}
	}
	if (changed && fs.access('/etc/init.d/dnsmasq', 'x')) {
		system(['/etc/init.d/dnsmasq', 'restart']);
		push(actions, 'dnsmasq: restarted');
	}
}

function apply_ip_routing(net, actions) {
	let tables = {};
	remove_ip_rules(actions, '-4', tables);
	remove_ip_rules(actions, '-6', tables);
	flush_routes(actions, tables);
	let mark_hex = sprintf('0x%x/0xff', int(net.mark || TPROXY_MARK));
	let tbl = int(net.table || TPROXY_TABLE);
	if (net.mode == 'tproxy') {
		run_cmd_status('ip -4 rule add fwmark ' + mark_hex + ' lookup ' + tbl + ' pref 200 >/dev/null 2>&1');
		run_cmd_status('ip -4 route replace local default dev lo table ' + tbl + ' >/dev/null 2>&1');
		push(actions, 'ip: tproxy v4 fwmark ' + mark_hex + ' -> table ' + tbl);
		if (net.ipv6) {
			run_cmd_status('ip -6 rule add fwmark ' + mark_hex + ' lookup ' + tbl + ' pref 200 >/dev/null 2>&1');
			run_cmd_status('ip -6 route replace local default dev lo table ' + tbl + ' >/dev/null 2>&1');
			push(actions, 'ip: tproxy v6 fwmark ' + mark_hex + ' -> table ' + tbl);
		}
	} else {
		let iface = net.tun_iface || 'singtun0';
		// Wait briefly for sing-box to create tun device
		for (let i = 0; i < 10; i++) {
			if (fs.access('/sys/class/net/' + iface, 'r'))
				break;
			sleep_ms(500);
		}
		if (fs.access('/sys/class/net/' + iface, 'r')) {
			run_cmd_status('ip -4 rule add fwmark ' + mark_hex + ' lookup ' + tbl + ' pref 200 >/dev/null 2>&1');
			run_cmd_status('ip -4 route replace default dev ' + sh_quote(iface) + ' table ' + tbl + ' >/dev/null 2>&1');
			push(actions, 'ip: tun v4 fwmark ' + mark_hex + ' -> dev ' + iface + ' table ' + tbl);
			if (net.ipv6) {
				run_cmd_status('ip -6 rule add fwmark ' + mark_hex + ' lookup ' + tbl + ' pref 200 >/dev/null 2>&1');
				run_cmd_status('ip -6 route replace default dev ' + sh_quote(iface) + ' table ' + tbl + ' >/dev/null 2>&1');
				push(actions, 'ip: tun v6 fwmark ' + mark_hex + ' -> dev ' + iface + ' table ' + tbl);
			}
		} else {
			push(actions, 'ip: tun device ' + iface + ' not up yet');
		}
	}
}

function apply_nft(nft_path, actions) {
	let rc = run_cmd_status('nft -f ' + sh_quote(nft_path) + ' >/dev/null 2>&1');
	if (rc != 0) {
		push(actions, 'nft: failed to apply ' + nft_path);
		return false;
	}
	push(actions, 'nft: applied inet ' + NFT_TABLE);
	return true;
}

// ---------- compile / validate / apply / rollback ----------

function do_compile(prepare_rs, force_rs, write_stage) {
	let cfg = get_raw_config();
	let eng = detect_engine();
	let low = is_low_ram_effective(cfg.global);
	let ctx = gather_ctx(cfg, eng, low);
	let rs_warnings = [];
	if (prepare_rs) {
		let pr = prepare_rulesets(cfg, ctx, force_rs == true);
		rs_warnings = pr.warnings || [];
	}
	let built = compile_build(cfg, ctx);
	for (let i = 0; i < length(rs_warnings); i++)
		push(built.warnings, rs_warnings[i]);
	if (write_stage && built.ok) {
		ensure_dir(STAGE_DIR);
		write_if_changed(STAGE_DIR + '/config.json', built.config_json);
		write_if_changed(STAGE_DIR + '/truba_proxy.nft', built.nft);
		write_if_changed(STAGE_DIR + '/truba_proxy_dns.conf', built.dns_conf);
		write_if_changed(STAGE_DIR + '/net.json', sprintf('%.2J\n', built.net));
	}
	built.cfg = cfg;
	built.engine = eng;
	return built;
}

function do_validate(dir) {
	let checks = { singbox: { ok: true, skipped: false }, nft: { ok: true, skipped: false }, dnsmasq: { ok: true, skipped: false } };
	let errors = [];
	let conf_p = dir + '/config.json';
	let nft_p = dir + '/truba_proxy.nft';
	let dns_p = dir + '/truba_proxy_dns.conf';

	let sb = find_singbox();
	if (!sb) {
		checks.singbox = { ok: false, skipped: false, error: 'sing-box binary not found' };
		push(errors, 'sing-box binary not found');
	} else if (!fs.access(conf_p, 'r')) {
		checks.singbox = { ok: false, skipped: false, error: 'config.json missing' };
		push(errors, 'config.json missing');
	} else {
		let out = run_cmd(sh_quote(sb) + ' check -c ' + sh_quote(conf_p) + ' 2>&1');
		let rc = run_cmd_status(sh_quote(sb) + ' check -c ' + sh_quote(conf_p) + ' >/dev/null 2>&1');
		if (rc != 0) {
			checks.singbox = { ok: false, skipped: false, error: trim(out || 'sing-box check failed') };
			push(errors, 'sing-box check: ' + trim(out || 'failed'));
		}
	}

	let nft = find_bin(['/usr/sbin/nft', '/sbin/nft', '/usr/bin/nft']);
	if (!nft) {
		checks.nft = { ok: true, skipped: true, note: 'nft not found' };
	} else if (fs.access(nft_p, 'r')) {
		let out = run_cmd(sh_quote(nft) + ' -c -f ' + sh_quote(nft_p) + ' 2>&1');
		let rc = run_cmd_status(sh_quote(nft) + ' -c -f ' + sh_quote(nft_p) + ' >/dev/null 2>&1');
		if (rc != 0) {
			checks.nft = { ok: false, skipped: false, error: trim(out || 'nft check failed') };
			push(errors, 'nft -c: ' + trim(out || 'failed'));
		}
	}

	let dm = find_bin(['/usr/sbin/dnsmasq', '/sbin/dnsmasq']);
	if (!dm) {
		checks.dnsmasq = { ok: true, skipped: true, note: 'dnsmasq not found' };
	} else if (fs.access(dns_p, 'r')) {
		let out = run_cmd(sh_quote(dm) + ' --test --conf-file=' + sh_quote(dns_p) + ' 2>&1');
		let rc = run_cmd_status(sh_quote(dm) + ' --test --conf-file=' + sh_quote(dns_p) + ' >/dev/null 2>&1');
		if (rc != 0) {
			checks.dnsmasq = { ok: false, skipped: false, error: trim(out || 'dnsmasq test failed') };
			push(errors, 'dnsmasq --test: ' + trim(out || 'failed'));
		}
	}

	return { ok: length(errors) == 0, checks: checks, errors: errors };
}

function backup_to_last_good(actions) {
	if (!fs.access(RUN_DIR + '/config.json', 'r'))
		return false;
	ensure_dir(LAST_GOOD_DIR);
	for (let i = 0; i < length(STAGE_FILES); i++) {
		let f = STAGE_FILES[i];
		if (fs.access(RUN_DIR + '/' + f, 'r'))
			copy_file_atomic(RUN_DIR + '/' + f, LAST_GOOD_DIR + '/' + f);
	}
	push(actions, 'backup: saved current config to last_good');
	return true;
}

function swap_dir(src_dir, dst_dir) {
	ensure_dir(dst_dir);
	for (let i = 0; i < length(STAGE_FILES); i++) {
		let f = STAGE_FILES[i];
		if (fs.access(src_dir + '/' + f, 'r'))
			copy_file_atomic(src_dir + '/' + f, dst_dir + '/' + f);
	}
}

function probe_clash_api(cfg) {
	let listen = (cfg.global && cfg.global.clash_api_listen) ? cfg.global.clash_api_listen : '';
	if (listen == '')
		return true;
	let curl = find_bin(['/usr/bin/curl']);
	if (!curl)
		return true;
	let hdr = '';
	if (cfg.global && cfg.global.clash_api_secret && cfg.global.clash_api_secret != '')
		hdr = ' -H ' + sh_quote('Authorization: Bearer ' + cfg.global.clash_api_secret);
	let url = 'http://' + listen + '/version';
	return run_cmd_status(sh_quote(curl) + ' -fsS --max-time 2' + hdr + ' ' + sh_quote(url) + ' >/dev/null 2>&1') == 0;
}

function health_check(cfg, net) {
	let seen_alive = false;
	let stable = 0;
	for (let i = 0; i < 15; i++) {
		sleep_ms(1000);
		let pid = managed_pid();
		if (pid > 0) {
			seen_alive = true;
			stable++;
			let tun_ok = (net.mode != 'tun') || fs.access('/sys/class/net/' + (net.tun_iface || 'singtun0'), 'r');
			let api_ok = probe_clash_api(cfg);
			if (stable >= 3 && tun_ok && api_ok)
				return { ok: true, pid: pid, elapsed_s: i + 1 };
		} else if (seen_alive) {
			return { ok: false, error: 'process_crashed', elapsed_s: i + 1 };
		}
	}
	return { ok: false, error: seen_alive ? 'health_check_timeout' : 'process_not_started', elapsed_s: 15 };
}

function rollback_last_good(actions) {
	if (!fs.access(LAST_GOOD_DIR + '/config.json', 'r')) {
		push(actions, 'rollback: no last_good snapshot, restoring native internet');
		run_init_unlocked('stop');
		teardown_net(actions);
		return false;
	}
	push(actions, 'rollback: restoring last_good snapshot');
	swap_dir(LAST_GOOD_DIR, RUN_DIR);
	run_init_unlocked('restart');
	let net = read_json_file(RUN_DIR + '/net.json');
	if (net) {
		apply_ip_routing(net, actions);
		apply_nft(RUN_DIR + '/truba_proxy.nft', actions);
		apply_dnsmasq_dropin(RUN_DIR + '/truba_proxy_dns.conf', actions);
	}
	return true;
}

function do_sync_cron(cfg, actions) {
	let g = (cfg && cfg.global) ? cfg.global : {};
	let active = (g.mode == 'managed' && g.enabled == '1' && g.auto_update_cron && g.auto_update_cron != '');
	let cur = null;
	try { cur = fs.readfile(CRON_FILE); } catch (e) { cur = ''; }
	let lines = split(cur || '', '\n');
	let kept = [];
	for (let i = 0; i < length(lines); i++) {
		let l = lines[i];
		if (index(l, CRON_TAG) >= 0)
			continue;
		if (l != '' || i < length(lines) - 1)
			push(kept, l);
	}
	if (active)
		push(kept, g.auto_update_cron + ' ' + CRON_TAG + ' update-all >/dev/null 2>&1');
	let content = length(kept) ? (join('\n', kept) + '\n') : '';
	ensure_dir('/etc/crontabs');
	let changed = write_if_changed(CRON_FILE, content);
	if (changed == true) {
		if (actions)
			push(actions, 'cron: updated ' + CRON_FILE);
		if (fs.access('/etc/init.d/cron', 'x'))
			system(['/etc/init.d/cron', 'restart']);
	}
	return { ok: true, changed: changed == true, active: active, schedule: active ? g.auto_update_cron : '' };
}

function cmd_compile() {
	if (!acquire_lock(5000)) {
		emit({ ok: false, error: 'lock busy' });
		return;
	}
	let built = do_compile(true, false, true);
	// On first boot (called by init.d), also populate RUN_DIR artifacts if absent.
	if (built.ok && (!fs.access(RUN_DIR + '/config.json', 'r') || !fs.access(RUN_DIR + '/net.json', 'r') || !fs.access(RUN_DIR + '/truba_proxy.nft', 'r')))
		swap_dir(STAGE_DIR, RUN_DIR);
	release_lock();
	emit({
		ok: built.ok,
		stage_dir: STAGE_DIR,
		errors: built.errors,
		warnings: built.warnings,
		profile: built.profile,
		net: built.net,
		rulesets: built.rulesets
	});
}

function cmd_validate() {
	let dir = fs.access(STAGE_DIR + '/config.json', 'r') ? STAGE_DIR : RUN_DIR;
	emit(do_validate(dir));
}

function cmd_preview() {
	let built = do_compile(false, false, false);
	emit({
		ok: built.ok,
		errors: built.errors,
		warnings: built.warnings,
		config_json: built.config_json,
		nft: built.nft,
		dns_conf: built.dns_conf,
		profile: built.profile,
		net: built.net,
		rulesets: built.rulesets
	});
}

function cmd_apply() {
	let actions = [];
	if (!acquire_lock(10000)) {
		emit({ ok: false, error: 'lock busy', actions: actions });
		return;
	}
	let built = null;
	let val = null;
	let rolled_back = false;
	try {
		built = do_compile(true, false, true);
		let cfg = built.cfg;
		let g = cfg.global || {};
		if (g.mode != 'managed' || g.enabled != '1') {
			teardown_net(actions);
			if (fs.access(INIT_SCRIPT, 'x')) {
				run_init_unlocked('stop');
				push(actions, 'service: stopped (mode=' + (g.mode || 'external') + ', enabled=' + (g.enabled || '0') + ')');
			}
			do_sync_cron(cfg, actions);
			release_lock();
			emit({ ok: true, active: false, actions: actions, warnings: built.warnings });
			return;
		}
		if (!built.ok) {
			release_lock();
			emit({ ok: false, error: 'compile_failed', errors: built.errors, warnings: built.warnings, actions: actions });
			return;
		}
		val = do_validate(STAGE_DIR);
		if (!val.ok) {
			release_lock();
			emit({ ok: false, error: 'validation_failed', errors: val.errors, checks: val.checks, warnings: built.warnings, actions: actions });
			return;
		}
		backup_to_last_good(actions);
		swap_dir(STAGE_DIR, RUN_DIR);
		push(actions, 'swap: activated staged config');

		if (fs.access(INIT_SCRIPT, 'x')) {
			run_init_unlocked('restart');
			push(actions, 'service: restarted truba_proxy');
		}
		apply_ip_routing(built.net, actions);
		let nft_ok = apply_nft(RUN_DIR + '/truba_proxy.nft', actions);
		apply_dnsmasq_dropin(RUN_DIR + '/truba_proxy_dns.conf', actions);

		let hc = nft_ok ? health_check(cfg, built.net) : { ok: false, error: 'nft_apply_failed' };
		if (!hc.ok) {
			rolled_back = rollback_last_good(actions);
			release_lock();
			emit({
				ok: false,
				error: hc.error,
				rolled_back: rolled_back,
				actions: actions,
				warnings: built.warnings
			});
			return;
		}
		do_sync_cron(cfg, actions);
		release_lock();
		emit({
			ok: true,
			active: true,
			pid: hc.pid,
			elapsed_s: hc.elapsed_s,
			profile: built.profile,
			net: built.net,
			actions: actions,
			warnings: built.warnings
		});
		return;
	} catch (e) {
		push(actions, 'error: ' + e);
	}
	release_lock();
	emit({ ok: false, error: 'apply_exception', actions: actions });
}

// ---------- updates & geo ----------

function http_fetch_with_headers(url, body_out, hdr_out, ua) {
	let curl = find_bin(['/usr/bin/curl']);
	let user_agent = (type(ua) == 'string' && ua != '') ? ua : 'sing-box';
	if (curl) {
		let rc = run_cmd_status(sh_quote(curl) + ' -fsSL --max-time 30 -A ' + sh_quote(user_agent) + ' -D ' + sh_quote(hdr_out) + ' -o ' + sh_quote(body_out) + ' ' + sh_quote(url) + ' >/dev/null 2>&1');
		return rc == 0;
	}
	let rc = run_cmd_status('uclient-fetch -q -T 30 -O ' + sh_quote(body_out) + ' ' + sh_quote(url) + ' >/dev/null 2>&1');
	return rc == 0;
}

function filter_sub_nodes(nodes, inc, exc) {
	let out = [];
	let re_inc = null;
	let re_exc = null;
	if (inc && inc != '') {
		try { re_inc = regexp(inc, 'i'); } catch (e) { re_inc = null; }
	}
	if (exc && exc != '') {
		try { re_exc = regexp(exc, 'i'); } catch (e) { re_exc = null; }
	}
	for (let i = 0; i < length(nodes); i++) {
		let tag = '' + (nodes[i].tag || '');
		if (re_inc && !match(tag, re_inc))
			continue;
		if (re_exc && match(tag, re_exc))
			continue;
		push(out, nodes[i]);
	}
	return out;
}

function do_update_subs(target_id, respect_interval) {
	ensure_dir(SUBS_DIR);
	let cfg = get_raw_config();
	let results = [];
	let any_ok = false;
	let now_ts = time();
	for (let i = 0; i < length(cfg.subscriptions); i++) {
		let s = cfg.subscriptions[i];
		if (target_id && target_id != '' && s.id != target_id)
			continue;
		if (!target_id && s.enabled == '0')
			continue;
		if (respect_interval && s.update_interval_h && int(s.update_interval_h) > 0) {
			let prev_meta = read_json_file(sub_meta_path(s.id));
			if (type(prev_meta) == 'object' && prev_meta.last_error == null &&
				int(prev_meta.last_updated || 0) > 0 &&
				(now_ts - int(prev_meta.last_updated)) < (int(s.update_interval_h) * 3600) &&
				fs.access(sub_nodes_path(s.id), 'r')) {
				push(results, { id: s.id, ok: true, skipped: true, node_count: int(prev_meta.node_count || 0) });
				any_ok = true;
				continue;
			}
		}
		let body_tmp = SUBS_DIR + '/' + s.id + '.body.tmp';
		let hdr_tmp = SUBS_DIR + '/' + s.id + '.hdr.tmp';
		let ua = (s.format == 'clash') ? 'clash-verge/v1.7.7' : 'sing-box';
		let fetched = http_fetch_with_headers(s.url, body_tmp, hdr_tmp, ua);
		let r = { id: s.id, ok: false, node_count: 0 };
		if (!fetched) {
			r.error = 'download_failed';
			write_if_changed(sub_meta_path(s.id), sprintf('%.2J\n', { last_updated: time(), node_count: 0, last_error: r.error }));
		} else {
			let body = null;
			let hdr = '';
			try { body = fs.readfile(body_tmp); } catch (e) { body = null; }
			try { hdr = fs.readfile(hdr_tmp) || ''; } catch (e) { hdr = ''; }
			let parsed = parse_subscription_payload(body || '', hdr, s.format || 'auto');
			if (!parsed.ok) {
				r.error = length(parsed.errors) ? (parsed.errors[0].error || 'parse_failed') : 'parse_failed';
				write_if_changed(sub_meta_path(s.id), sprintf('%.2J\n', { last_updated: time(), node_count: 0, last_error: r.error, sub_info: parsed.sub_info }));
			} else {
				let filtered = filter_sub_nodes(parsed.outbounds, s.filter_include, s.filter_exclude);
				write_if_changed(sub_nodes_path(s.id), sprintf('%.2J\n', filtered));
				let meta = { last_updated: time(), node_count: length(filtered), total_parsed: length(parsed.outbounds), format: parsed.format, sub_info: parsed.sub_info, last_error: null };
				write_if_changed(sub_meta_path(s.id), sprintf('%.2J\n', meta));
				r.ok = true;
				r.node_count = length(filtered);
				r.format = parsed.format;
				r.sub_info = parsed.sub_info;
				any_ok = true;
			}
		}
		try { fs.unlink(body_tmp); } catch (e) {}
		try { fs.unlink(hdr_tmp); } catch (e) {}
		push(results, r);
	}
	if (target_id && !length(results))
		return { ok: false, error: 'subscription_not_found', id: target_id };
	return { ok: length(results) == 0 ? true : any_ok, results: results };
}

function cmd_update_subs(target_id) {
	emit(do_update_subs(target_id, false));
}

function cmd_update_rulesets() {
	let cfg = get_raw_config();
	let eng = detect_engine();
	let ctx = gather_ctx(cfg, eng, is_low_ram_effective(cfg.global));
	let pr = prepare_rulesets(cfg, ctx, true);
	emit({ ok: true, count: length(keys(pr.rs)), rulesets: keys(pr.rs), warnings: pr.warnings });
}

function free_kb_for_dir(dir) {
	let out = run_cmd('df -k ' + sh_quote(dir) + ' 2>/dev/null') || '';
	let lines = split(trim(out), '\n');
	if (length(lines) < 2)
		return -1;
	let cols = split(trim(lines[length(lines) - 1]), /[ \t]+/);
	if (length(cols) >= 4 && match(cols[3], /^[0-9]+$/))
		return int(cols[3]);
	return -1;
}

function do_update_geo(target_id, respect_interval) {
	let cfg = get_raw_config();
	let results = [];
	let any_ok = false;
	let now_ts = time();
	for (let i = 0; i < length(cfg.geo_assets); i++) {
		let a = cfg.geo_assets[i];
		if (target_id && target_id != '' && a.id != target_id)
			continue;
		if (a.source_type != 'url' || !a.url)
			continue;
		let dest = (a.local_path && a.local_path != '') ? a.local_path : (RUN_DIR + '/geo/' + a.id + '.dat');
		if (respect_interval && a.update_interval_h && int(a.update_interval_h) > 0) {
			let cur_st = null;
			try { cur_st = fs.stat(dest); } catch (e) { cur_st = null; }
			if (cur_st && cur_st.size >= 16 && (now_ts - int(cur_st.mtime || 0)) < (int(a.update_interval_h) * 3600)) {
				push(results, { id: a.id, path: dest, ok: true, skipped: true, size: cur_st.size });
				any_ok = true;
				continue;
			}
		}
		let slash = rindex(dest, '/');
		let dir = slash > 0 ? substr(dest, 0, slash) : (RUN_DIR + '/geo');
		ensure_dir(dir);
		let tmp = dest + '.dl';
		let ok = http_fetch_with_headers(a.url, tmp, dest + '.hdr');
		try { fs.unlink(dest + '.hdr'); } catch (e) {}
		let r = { id: a.id, path: dest, ok: false };
		if (!ok) {
			r.error = 'download_failed';
			try { fs.unlink(tmp); } catch (e) {}
		} else {
			let st = null;
			try { st = fs.stat(tmp); } catch (e) { st = null; }
			if (!st || st.size < 16) {
				r.error = 'empty_file';
				try { fs.unlink(tmp); } catch (e) {}
			} else if (substr(dest, 0, 5) == '/etc/') {
				let fk = free_kb_for_dir(dir);
				let need_kb = int(st.size / 1024) + 4096;
				if (fk >= 0 && fk < need_kb) {
					r.error = 'insufficient_flash_space';
					try { fs.unlink(tmp); } catch (e) {}
				}
			}
			if (!r.error) {
				let mv = false;
				try { mv = (fs.rename(tmp, dest) == true); } catch (e) { mv = false; }
				if (mv) {
					r.ok = true;
					r.size = st.size;
					any_ok = true;
				} else {
					r.error = 'rename_failed';
					try { fs.unlink(tmp); } catch (e) {}
				}
			}
		}
		push(results, r);
	}
	return { ok: length(results) == 0 ? true : any_ok, results: results };
}

function cmd_update_geo(target_id) {
	emit(do_update_geo(target_id, false));
}

function is_allowed_geo_path(p) {
	if (type(p) != 'string' || p == '' || index(p, '..') >= 0)
		return false;
	for (let i = 0; i < length(GEO_PATH_PREFIXES); i++) {
		if (substr(p, 0, length(GEO_PATH_PREFIXES[i])) == GEO_PATH_PREFIXES[i])
			return true;
	}
	return false;
}

function cmd_inspect_geo(path, kind) {
	if (!is_allowed_geo_path(path)) {
		emit({ ok: false, error: 'path_not_allowed' });
		return;
	}
	if (!fs.access(path, 'r')) {
		emit({ ok: false, error: 'file_not_found' });
		return;
	}
	if (!fs.access(OBSERVATORY_D, 'x')) {
		emit({ ok: false, error: 'observatory_d_missing' });
		return;
	}
	let k = (kind == 'geosite' || kind == 'geoip') ? kind : 'auto';
	let out = run_cmd(sh_quote(OBSERVATORY_D) + ' --geo-kind ' + sh_quote(k) + ' --geo-inspect ' + sh_quote(path) + ' 2>/dev/null');
	let j = null;
	if (out) {
		try { j = json(trim(out)); } catch (e) { j = null; }
	}
	if (type(j) != 'object') {
		emit({ ok: false, error: 'inspect_failed' });
		return;
	}
	emit(j);
}

function cmd_gen_warp() {
	let wg = find_bin(['/usr/bin/wg', '/sbin/wg']);
	let curl = find_bin(['/usr/bin/curl']);
	if (!wg || !curl) {
		emit({
			ok: false,
			error: 'missing_tools',
			hint: 'Install wireguard-tools and curl to generate a Cloudflare WARP profile, or paste an existing WireGuard/AmneziaWG .conf manually.'
		});
		return;
	}
	let priv = trim(run_cmd(sh_quote(wg) + ' genkey 2>/dev/null') || '');
	if (priv == '') {
		emit({ ok: false, error: 'wg_genkey_failed' });
		return;
	}
	let pub = trim(run_cmd('printf %s ' + sh_quote(priv) + ' | ' + sh_quote(wg) + ' pubkey 2>/dev/null') || '');
	if (pub == '') {
		emit({ ok: false, error: 'wg_pubkey_failed' });
		return;
	}
	let payload = sprintf('%J', {
		key: pub,
		install_id: '',
		fcm_token: '',
		tos: '2024-01-01T00:00:00.000Z',
		model: 'OpenWrt',
		type: 'Android',
		locale: 'en_US'
	});
	let out = run_cmd(sh_quote(curl) + ' -fsS --max-time 15 -X POST ' +
		'-H "Content-Type: application/json; charset=UTF-8" ' +
		'-H "User-Agent: okhttp/3.12.1" ' +
		'-d ' + sh_quote(payload) + ' ' +
		'https://api.cloudflareclient.com/v0a2158/reg 2>/dev/null');
	let j = null;
	if (out) {
		try { j = json(trim(out)); } catch (e) { j = null; }
	}
	if (type(j) != 'object' || !j.config || !j.config.peers || !length(j.config.peers)) {
		emit({
			ok: false,
			error: 'warp_api_unreachable',
			hint: 'Cloudflare WARP registration API did not respond (offline or blocked). Paste an existing WARP/WireGuard .conf instead.'
		});
		return;
	}
	let peer = j.config.peers[0];
	let iface = j.config.interface || {};
	let addrs = iface.addresses || {};
	let v4 = addrs.v4 ? (addrs.v4 + '/32') : '172.16.0.2/32';
	let v6 = addrs.v6 ? (addrs.v6 + '/128') : '';
	let addr_line = v6 != '' ? (v4 + ', ' + v6) : v4;
	let ep = (peer.endpoint && peer.endpoint.host) ? peer.endpoint.host : 'engage.cloudflareclient.com:2408';
	let conf = '[Interface]\n' +
		'PrivateKey = ' + priv + '\n' +
		'Address = ' + addr_line + '\n' +
		'MTU = 1280\n\n' +
		'[Peer]\n' +
		'PublicKey = ' + peer.public_key + '\n' +
		'Endpoint = ' + ep + '\n' +
		'AllowedIPs = 0.0.0.0/0, ::/0\n';
	let parsed = parse_proxy_uri(conf);
	let cfg = get_raw_config();
	let base_name = 'Cloudflare WARP';
	let has_base = false;
	for (let i = 0; i < length(cfg.outbounds); i++) {
		if (cfg.outbounds[i].name == base_name) {
			has_base = true;
			break;
		}
	}
	let short_id = (type(j.id) == 'string' && length(j.id) >= 6) ? substr(j.id, 0, 6) : sprintf('%x', time() % 65536);
	let warp_name = has_base ? (base_name + ' ' + short_id) : base_name;
	let saved = save_outbound({
		name: warp_name,
		enabled: '1',
		type: 'warp',
		raw_uri: conf
	});
	if (!saved.ok) {
		emit({
			ok: false,
			saved: false,
			error: saved.error || 'save_outbound_failed',
			raw_uri: conf,
			outbound: parsed.ok ? parsed.outbound : null,
			account_id: j.id || ''
		});
		return;
	}
	emit({
		ok: true,
		saved: true,
		id: saved.id,
		name: warp_name,
		raw_uri: conf,
		outbound: parsed.ok ? parsed.outbound : null,
		account_id: j.id || ''
	});
}

function has_flag(args, flag) {
	if (type(args) != 'array')
		return false;
	for (let i = 0; i < length(args); i++) {
		if (args[i] == flag)
			return true;
	}
	return false;
}

function cmd_apply_net(args) {
	let actions = [];
	let no_lock = has_flag(args, '--no-lock');
	let cfg = get_raw_config();
	let g = cfg.global || {};
	if (g.mode != 'managed' || g.enabled != '1') {
		emit({ ok: true, skipped: true, reason: 'not_managed_or_disabled', actions: actions });
		return;
	}
	// Wait outside lock for procd to spawn sing-box after start_service() returns.
	let pid = managed_pid();
	for (let i = 0; i < 40 && pid <= 0; i++) {
		sleep_ms(250);
		pid = managed_pid();
	}
	if (pid <= 0) {
		emit({ ok: false, error: 'process_not_started', actions: actions });
		return;
	}
	if (!no_lock && !acquire_lock(10000)) {
		emit({ ok: false, error: 'lock busy', actions: actions });
		return;
	}
	try {
		cfg = get_raw_config();
		g = cfg.global || {};
		pid = managed_pid();
		if (g.mode != 'managed' || g.enabled != '1' || pid <= 0) {
			if (!no_lock) release_lock();
			emit({ ok: false, error: 'service_not_active', actions: actions });
			return;
		}
		if (!fs.access(RUN_DIR + '/net.json', 'r') || !fs.access(RUN_DIR + '/truba_proxy.nft', 'r')) {
			let built = do_compile(true, false, true);
			if (built.ok) {
				swap_dir(STAGE_DIR, RUN_DIR);
				push(actions, 'compile: populated runtime artifacts');
			}
		}
		let net = read_json_file(RUN_DIR + '/net.json');
		if (!net) {
			if (!no_lock) release_lock();
			emit({ ok: false, error: 'net_metadata_missing', actions: actions });
			return;
		}
		apply_ip_routing(net, actions);
		let nft_ok = apply_nft(RUN_DIR + '/truba_proxy.nft', actions);
		apply_dnsmasq_dropin(RUN_DIR + '/truba_proxy_dns.conf', actions);
		do_sync_cron(cfg, actions);
		if (!no_lock) release_lock();
		emit({ ok: nft_ok, pid: pid, actions: actions });
		return;
	} catch (e) {
		push(actions, 'error: ' + e);
	}
	if (!no_lock) release_lock();
	emit({ ok: false, error: 'apply_net_exception', actions: actions });
}

function cmd_stop_net(args) {
	let actions = [];
	let no_lock = has_flag(args, '--no-lock');
	if (!no_lock && !acquire_lock(5000)) {
		emit({ ok: false, error: 'lock busy', actions: actions });
		return;
	}
	try { teardown_net(actions); } catch (e) { push(actions, 'error: ' + e); }
	if (!no_lock) release_lock();
	emit({ ok: true, actions: actions });
}

function cmd_update_all() {
	let cfg = get_raw_config();
	let subs_res = null;
	let geo_res = null;
	if (length(cfg.subscriptions) > 0) {
		try { subs_res = do_update_subs('', true); } catch (e) { subs_res = { ok: false, error: '' + e }; }
	}
	if (length(cfg.geo_assets) > 0) {
		try { geo_res = do_update_geo('', true); } catch (e) { geo_res = { ok: false, error: '' + e }; }
	}
	let eng = detect_engine();
	let ctx = gather_ctx(cfg, eng, is_low_ram_effective(cfg.global));
	try { prepare_rulesets(cfg, ctx, true); } catch (e) {}
	if (cfg.global && cfg.global.mode == 'managed' && cfg.global.enabled == '1')
		cmd_apply();
	else
		emit({ ok: true, skipped_apply: true, subscriptions: subs_res, geo: geo_res });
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
			sleep_ms(500);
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
else if (sub == 'compile')
	cmd_compile();
else if (sub == 'validate')
	cmd_validate();
else if (sub == 'preview')
	cmd_preview();
else if (sub == 'apply' || sub == 'reload')
	cmd_apply();
else if (sub == 'update-subs')
	cmd_update_subs(rest[0] || '');
else if (sub == 'update-rulesets')
	cmd_update_rulesets();
else if (sub == 'update-geo')
	cmd_update_geo(rest[0] || '');
else if (sub == 'inspect-geo')
	cmd_inspect_geo(rest[0] || '', rest[1] || 'auto');
else if (sub == 'sync-cron')
	emit(do_sync_cron(get_raw_config(), null));
else if (sub == 'update-all')
	cmd_update_all();
else if (sub == 'gen-warp')
	cmd_gen_warp();
else if (sub == 'restore')
	cmd_restore();
else if (sub == 'apply-net')
	cmd_apply_net(rest);
else if (sub == 'stop-net')
	cmd_stop_net(rest);
else {
	emit({ ok: false, error: 'usage: truba_proxy.uc status|conflicts|parse-uri|compile|validate|preview|apply|reload|update-subs|update-rulesets|update-geo|inspect-geo|sync-cron|update-all|gen-warp|restore|apply-net|stop-net' });
	exit(1);
}
