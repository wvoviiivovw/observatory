#!/usr/bin/ucode
'use strict';

import * as fs from 'fs';
import * as uci from 'uci';
import { find_bin, run_cmd, run_cmd_status, run_cmd_capture, sh_quote, read_trimmed, write_if_changed, ensure_dir, free_kb_for_dir, stage_file_to_ram, persist_file_from_ram, read_memtotal_kb, is_low_ram_effective, resolve_effective_gomemlimit, is_valid_ip, is_valid_ipv4, is_valid_ipv6, is_valid_cidr, normalize_ports_spec, normalize_domain_token, normalize_domains_list, now_ms, expand_mirror_urls, http_fetch_detailed, panel_log, read_panel_logs, clear_panel_logs, write_active_op, clear_active_op, read_active_op, read_engine_logs } from 'truba_proxy.common';
import { parse_proxy_uri, parse_subscription_payload } from 'truba_proxy.uri_parser';
import { ENGINE_ALLOWLIST, ENGINE_REPO_VARIANTS, ENGINE_RAW_VARIANTS, raw_arch_key, raw_asset_suffix, select_release_asset, select_openwrt_asset } from 'truba_proxy.engines';
import { get_raw_config, save_outbound, merge_geo_assets, reset_default_geofiles, resolve_persist_geo_dir, resolve_persist_rs_dir, resolve_persist_subs_dir, as_list, sub_meta_path, sub_nodes_path, SUBS_DIR, RAM_GEO_DIR, GEO_PATH_PREFIXES } from 'truba_proxy.config';
import { gather_ctx, prepare_rulesets, stage_persistent_assets, load_catalog, list_to_ruleset, http_get, is_srs, is_real_srs, write_ruleset_meta, mark_real_ruleset, resolve_ru_direct_ruleset, parse_geo_token, resolve_geo_file_path, detect_ipv6_available, build as compile_build, RUN_DIR, RS_DIR, OBSERVATORY_D, TPROXY_MARK, TUN_MARK, SINGBOX_MARK, TPROXY_TABLE, TUN_TABLE } from 'truba_proxy.compiler';

const LOCK_PATH = '/tmp/truba_proxy.lock';
const STAGE_DIR = '/tmp/truba_proxy/stage';
const LAST_GOOD_DIR = '/tmp/truba_proxy/last_good';
const JOBS_DIR = '/tmp/truba_proxy/jobs';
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
const ENGINE_INSTALL_STATUS_PATH = RUN_DIR + '/engine_install.json';
const ENGINE_RAW_META_PATH = '/etc/truba_proxy/engine_raw.json';
const ENGINE_VERSION_CACHE_PATH = '/etc/truba_proxy/engine_version.json';
const ENGINE_BACKUP_PATH = RUN_DIR + '/engine_backup.gz';
const STAGE_FILES = ['config.json', 'truba_proxy.nft', 'truba_proxy_dns.conf', 'net.json'];

function self_pid() {
	let s = read_trimmed('/proc/self/stat');
	if (s) {
		let p = split(s, ' ');
		let n = int(p[0]);
		if (n > 0)
			return n;
	}
	return 0;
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

function detect_pkg_mgr() {
	if (fs.access('/usr/bin/apk', 'x') || fs.access('/sbin/apk', 'x'))
		return 'apk';
	if (fs.access('/bin/opkg', 'x') || fs.access('/usr/bin/opkg', 'x'))
		return 'opkg';
	return null;
}

function is_pkg_installed(name) {
	let mgr = detect_pkg_mgr();
	if (mgr == 'apk')
		return run_cmd_status('apk info -e ' + sh_quote(name) + ' >/dev/null 2>&1') == 0;
	if (mgr == 'opkg') {
		let out = run_cmd('opkg status ' + sh_quote(name) + ' 2>/dev/null') || '';
		return index(out, 'Status: install') >= 0;
	}
	return false;
}

function detect_openwrt_arch() {
	let rel = '';
	try { rel = fs.readfile('/etc/openwrt_release') || ''; } catch (e) { rel = ''; }
	let m = match(rel, /DISTRIB_ARCH=['"]?([A-Za-z0-9_.-]+)['"]?/);
	if (m && m[1])
		return m[1];
	let mgr = detect_pkg_mgr();
	if (mgr == 'apk') {
		let a = trim(run_cmd('apk --print-arch 2>/dev/null') || '');
		if (a != '')
			return a;
	}
	return '';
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

function write_engine_json(path, obj) {
	let tmp = path + '.tmp';
	try {
		fs.writefile(tmp, sprintf('%J\n', obj));
		return fs.rename(tmp, path) == true;
	} catch (e) {
		return false;
	}
}

function read_valid_raw_meta(bin) {
	let meta = read_json_file(ENGINE_RAW_META_PATH);
	if (type(meta) != 'object' || meta.path != bin)
		return null;
	let st = fs.stat(bin);
	if (!st || int(meta.size || 0) != int(st.size || 0) || int(meta.mtime || 0) != int(st.mtime || 0))
		return null;
	return meta;
}

function engine_version_output(bin) {
	let st = fs.stat(bin);
	if (!st)
		return '';
	let cached = read_json_file(ENGINE_VERSION_CACHE_PATH);
	if (type(cached) == 'object' && cached.path == bin &&
		int(cached.size || 0) == int(st.size || 0) && int(cached.mtime || 0) == int(st.mtime || 0) &&
		type(cached.output) == 'string' && cached.output != '')
		return cached.output;

	// UPX binaries unpack into RAM on every exec, so cache the version output
	// and only run the binary again when its size/mtime changes.
	let out = run_cmd(sh_quote(bin) + ' version 2>&1') || '';
	if (trim(out) != '') {
		ensure_dir('/etc/truba_proxy');
		write_engine_json(ENGINE_VERSION_CACHE_PATH, {
			path: bin,
			size: int(st.size || 0),
			mtime: int(st.mtime || 0),
			output: out
		});
	}
	return out;
}

function detect_engine() {
	let r = { found: false, path: null, version: null, version_family: null, engine_variant: null, tags: [], features: {} };
	let bin = find_singbox();
	if (!bin)
		return r;
	r.found = true;
	r.path = bin;
	let out = engine_version_output(bin);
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
	let raw_meta = read_valid_raw_meta(bin);
	let raw_family = (raw_meta && exists(ENGINE_RAW_VARIANTS, raw_meta.variant)) ? ENGINE_RAW_VARIANTS[raw_meta.variant].family : null;
	let is_lite = index(low, '-lite') >= 0 || raw_family == 'extended-lite';
	let is_lx = index(low, '-lx.') >= 0 || raw_family == 'lx';
	let is_ext = index(low, 'extended') >= 0 || index(bin, 'extended') >= 0 || is_pkg_installed('sing-box-extended') || raw_family == 'extended-lite';
	let is_podkop = index(low, 'podkop') >= 0 || index(bin, 'podkop') >= 0 || is_pkg_installed('podkop-engine') || is_pkg_installed('podkop-engine-full');
	let is_tiny = is_pkg_installed('sing-box-tiny');
	if (raw_meta) {
		r.engine_variant = raw_meta.variant;
	} else if (is_ext) {
		r.engine_variant = is_lite ? 'sing-box-extended-lite' : 'sing-box-extended';
	} else if (is_lx) {
		r.engine_variant = 'sing-box-lx';
	} else if (is_podkop) {
		r.engine_variant = is_pkg_installed('podkop-engine-full') ? 'podkop-engine-full' : 'podkop-engine-slim';
	} else {
		r.engine_variant = is_tiny ? 'sing-box-tiny' : 'sing-box';
	}
	r.features = {
		with_gvisor: has('with_gvisor'),
		with_utls: has('with_utls'),
		with_wireguard: has('with_wireguard'),
		xhttp: has('xhttp') || has('with_xhttp') || is_ext || is_podkop || is_lx,
		amnezia: has('amnezia') || has('with_amnezia') || has('with_awg') || is_ext || is_podkop || is_lx,
		dns_group: is_lx,
		trusttunnel: is_lx,
		masque: is_lx || is_ext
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

function fw4_table_exists() {
	return run_cmd_status('nft list table inet fw4 >/dev/null 2>&1') == 0;
}

function capture_singbox_crash_logs() {
	let lines = read_engine_logs(35);
	return join('\n', lines);
}

function remove_fw4_tun_rules(actions) {
	let chains = ['input', 'forward', 'forward_lan', 'output'];
	let removed = 0;
	for (let i = 0; i < length(chains); i++) {
		let chain = chains[i];
		let out = run_cmd('nft -a list chain inet fw4 ' + chain + ' 2>/dev/null') || '';
		let lines = split(out, '\n');
		for (let k = 0; k < length(lines); k++) {
			if (index(lines[k], 'comment "truba_proxy_tun"') < 0)
				continue;
			let h = match(lines[k], / handle ([0-9]+)[ \t]*$/);
			if (h && run_cmd_status('nft delete rule inet fw4 ' + chain + ' handle ' + h[1] + ' >/dev/null 2>&1') == 0)
				removed++;
		}
	}
	if (removed > 0)
		push(actions, 'nft: removed ' + removed + ' truba_proxy_tun fw4 rules');
}

function sync_fw4_tun_rules(net, actions, op) {
	if (!fw4_table_exists())
		return;
	remove_fw4_tun_rules(actions);
	if (!net || net.mode != 'tun' || !net.tun_iface)
		return;
	let qif = '"' + net.tun_iface + '"';
	let rules = [
		'input iifname ' + qif + ' accept',
		'forward iifname ' + qif + ' accept',
		'forward oifname ' + qif + ' accept',
		'output oifname ' + qif + ' accept'
	];
	for (let i = 0; i < length(rules); i++) {
		let res = run_cmd_capture('nft ' + sh_quote('insert rule inet fw4 ' + rules[i] + ' comment "truba_proxy_tun"') + ' 2>&1');
		push(actions, 'nft: ' + (res.rc == 0 ? 'inserted' : 'failed to insert') + ' fw4 ' + rules[i]);
		if (res.rc != 0)
			panel_log(op || 'apply-net', 'fw4-tun', 'warn', 'Не удалось добавить правило fw4 для TUN: ' + rules[i], res.out);
	}
}

function copy_file_atomic(src, dst) {
	let data = null;
	try { data = fs.readfile(src); } catch (e) { data = null; }
	if (data == null)
		return false;
	return write_if_changed(dst, data) != null;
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
		intercept_mode: (net && net.mode) ? net.mode : (g.intercept_mode || 'tproxy'),
		engine: eng,
		mem_total_kb: read_memtotal_kb(),
		low_ram_mode: g.low_ram_mode || 'auto',
		low_ram_effective: is_low_ram_effective(g),
		gomemlimit: g.gomemlimit != null ? g.gomemlimit : '',
		gomemlimit_effective: resolve_effective_gomemlimit(g),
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
	if (fw4_table_exists())
		remove_fw4_tun_rules(actions);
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
	if (fs.access('/etc/init.d/dnsmasq', 'x')) {
		system(['/etc/init.d/dnsmasq', changed ? 'restart' : 'reload']);
		push(actions, changed ? 'dnsmasq: restarted' : 'dnsmasq: reloaded to flush cache');
	}
}

function stop_service_and_wait(prev_tun_iface, actions, op) {
	if (!fs.access(INIT_SCRIPT, 'x'))
		return;
	let had_pid = managed_pid();
	let had_tun = (prev_tun_iface && prev_tun_iface != '' && fs.access('/sys/class/net/' + prev_tun_iface, 'r'));
	if (had_pid <= 0 && !had_tun)
		return;
	panel_log(op || 'apply', 'service-stop', 'info', 'Остановка текущего процесса sing-box перед запуском...', had_pid > 0 ? ('pid=' + had_pid) : '');
	run_init_unlocked('stop');
	for (let i = 0; i < 18; i++) {
		let p = managed_pid();
		let t = (prev_tun_iface && prev_tun_iface != '' && fs.access('/sys/class/net/' + prev_tun_iface, 'r'));
		if (p <= 0 && !t)
			break;
		sleep_ms(150);
	}
	let p_rem = managed_pid();
	if (p_rem > 0) {
		system(['kill', '-9', '' + p_rem]);
		sleep_ms(200);
		push(actions, 'service: forced kill stale pid ' + p_rem);
		panel_log(op || 'apply', 'service-stop', 'warn', 'Принудительное завершение процесса sing-box (SIGKILL)', 'pid=' + p_rem);
	}
}

function apply_ip_routing(net, actions, op) {
	let op_name = op || 'apply-net';
	let tables = {};
	remove_ip_rules(actions, '-4', tables);
	remove_ip_rules(actions, '-6', tables);
	flush_routes(actions, tables);
	let mark_hex = sprintf('0x%x/0xff', int(net.mark || TPROXY_MARK));
	let tbl = int(net.table || TPROXY_TABLE);
	let v6_ok = (net.ipv6 == true) && detect_ipv6_available();
	if (net.mode == 'tproxy') {
		let r1 = run_cmd_capture('ip -4 rule add fwmark ' + mark_hex + ' lookup ' + tbl + ' pref 200 2>&1');
		let r2 = run_cmd_capture('ip -4 route replace local default dev lo table ' + tbl + ' 2>&1');
		if (r1.rc != 0 || r2.rc != 0) {
			let det = trim((r1.out || '') + '\n' + (r2.out || ''));
			push(actions, 'ip: tproxy v4 failed');
			panel_log(op_name, 'ip-routing', 'error', 'Ошибка настройки маршрутизации TPROXY IPv4', det);
			return { ok: false, error: 'tproxy_route_failed', detail: det };
		}
		push(actions, 'ip: tproxy v4 fwmark ' + mark_hex + ' -> table ' + tbl);
		panel_log(op_name, 'ip-routing', 'ok', 'Настроена маршрутизация TPROXY IPv4 (fwmark ' + mark_hex + ' -> table ' + tbl + ')', '');
		if (v6_ok) {
			let r6a = run_cmd_capture('ip -6 rule add fwmark ' + mark_hex + ' lookup ' + tbl + ' pref 200 2>&1');
			let r6b = run_cmd_capture('ip -6 route replace local default dev lo table ' + tbl + ' 2>&1');
			if (r6a.rc == 0 && r6b.rc == 0) {
				push(actions, 'ip: tproxy v6 fwmark ' + mark_hex + ' -> table ' + tbl);
			} else {
				panel_log(op_name, 'ip-routing', 'warn', 'Не удалось настроить TPROXY IPv6 маршрутизацию', trim((r6a.out || '') + '\n' + (r6b.out || '')));
			}
		}
		return { ok: true };
	}

	// TUN mode
	if (!fs.access('/dev/net/tun', 'r')) {
		let msg = 'Отсутствует /dev/net/tun (установите пакет kmod-tun)';
		push(actions, 'ip: ' + msg);
		panel_log(op_name, 'tun-wait', 'error', 'Режим TUN невозможен: отсутствует /dev/net/tun', msg);
		return { ok: false, error: 'tun_device_missing', detail: msg };
	}
	let iface = net.tun_iface || 'singtun0';
	panel_log(op_name, 'tun-wait', 'info', 'Ожидание поднятия TUN-интерфейса ' + iface + '...', '');
	let seen_pid = false;
	let tun_ready = false;
	for (let i = 0; i < 25; i++) {
		let pid = managed_pid();
		if (pid > 0)
			seen_pid = true;
		if ((seen_pid && pid <= 0) || (i >= 5 && !seen_pid && pid <= 0)) {
			let logs = capture_singbox_crash_logs();
			push(actions, 'ip: sing-box exited while waiting for TUN ' + iface);
			panel_log(op_name, 'tun-wait', 'error', 'Процесс sing-box аварийно завершился при создании TUN ' + iface, logs);
			return { ok: false, error: 'sing_box_crashed', detail: logs };
		}
		if (fs.access('/sys/class/net/' + iface, 'r') && pid > 0) {
			tun_ready = true;
			break;
		}
		sleep_ms(200);
	}
	if (!tun_ready) {
		let logs = capture_singbox_crash_logs();
		push(actions, 'ip: tun device ' + iface + ' did not appear within 5s');
		panel_log(op_name, 'tun-wait', 'error', 'TUN-интерфейс ' + iface + ' не появился за 5 секунд', logs);
		return { ok: false, error: 'tun_interface_timeout', detail: logs };
	}
	// Ensure interface is UP and rp_filter does not drop asymmetric TUN return packets
	let flags_s = read_trimmed('/sys/class/net/' + iface + '/flags') || '0';
	if ((int(flags_s, 16) & 1) == 0)
		run_cmd_status('ip link set dev ' + sh_quote(iface) + ' up >/dev/null 2>&1');
	run_cmd_status('sysctl -w ' + sh_quote('net.ipv4.conf.' + iface + '.rp_filter=0') + ' >/dev/null 2>&1');

	let r1 = run_cmd_capture('ip -4 rule add fwmark ' + mark_hex + ' lookup ' + tbl + ' pref 200 2>&1');
	let r2 = run_cmd_capture('ip -4 route replace default dev ' + sh_quote(iface) + ' table ' + tbl + ' 2>&1');
	if (r1.rc != 0 || r2.rc != 0) {
		let det = trim((r1.out || '') + '\n' + (r2.out || ''));
		push(actions, 'ip: tun v4 route failed for ' + iface);
		panel_log(op_name, 'ip-routing', 'error', 'Ошибка добавления маршрута TUN IPv4 для ' + iface, det);
		return { ok: false, error: 'tun_route_failed', detail: det };
	}
	push(actions, 'ip: tun v4 fwmark ' + mark_hex + ' -> dev ' + iface + ' table ' + tbl);
	panel_log(op_name, 'ip-routing', 'ok', 'Настроена маршрутизация TUN IPv4 (' + iface + ', fwmark ' + mark_hex + ' -> table ' + tbl + ')', '');
	if (v6_ok) {
		let r6a = run_cmd_capture('ip -6 rule add fwmark ' + mark_hex + ' lookup ' + tbl + ' pref 200 2>&1');
		let r6b = run_cmd_capture('ip -6 route replace default dev ' + sh_quote(iface) + ' table ' + tbl + ' 2>&1');
		if (r6a.rc == 0 && r6b.rc == 0) {
			push(actions, 'ip: tun v6 fwmark ' + mark_hex + ' -> dev ' + iface + ' table ' + tbl);
		} else {
			panel_log(op_name, 'ip-routing', 'warn', 'Не удалось настроить TUN IPv6 маршрутизацию для ' + iface, trim((r6a.out || '') + '\n' + (r6b.out || '')));
		}
	}
	return { ok: true };
}

function apply_nft(nft_path, actions, net, op) {
	let op_name = op || 'apply-net';
	let res = run_cmd_capture('nft -f ' + sh_quote(nft_path) + ' 2>&1');
	if (res.rc != 0) {
		push(actions, 'nft: failed to apply ' + nft_path);
		panel_log(op_name, 'nft-apply', 'error', 'Ошибка применения правил nftables (' + nft_path + ')', res.out);
		return { ok: false, error: 'nft_apply_failed', detail: trim(res.out || '') };
	}
	push(actions, 'nft: applied inet ' + NFT_TABLE);
	panel_log(op_name, 'nft-apply', 'ok', 'Применена таблица nftables inet ' + NFT_TABLE, '');
	sync_fw4_tun_rules(net, actions, op_name);
	return { ok: true };
}

// ---------- compile / validate / apply / rollback ----------

function do_compile(prepare_rs, force_rs, write_stage, on_progress, offline_boot, op) {
	let op_name = op || 'compile';
	let report = function(step, pct, stage) {
		if (type(on_progress) == 'function')
			on_progress(step, pct, stage || 'compile');
	};
	report('Чтение конфигурации и загрузка баз в RAM...', 5, 'stage-assets');
	panel_log(op_name, 'stage-assets', 'info', 'Чтение конфигурации UCI и подготовка баз в RAM...', '');
	let cfg = get_raw_config();
	let stage_res = stage_persistent_assets(cfg);
	let eng = detect_engine();
	let low = is_low_ram_effective(cfg.global);
	let ctx = gather_ctx(cfg, eng, low);
	let rs_warnings = stage_res.warnings || [];
	if (prepare_rs) {
		panel_log(op_name, 'rulesets', 'info', 'Подготовка и проверка списков правил (rule-sets)...', '');
		let pr = prepare_rulesets(cfg, ctx, force_rs == true, '', function(step, idx, total) {
			let pct = total > 0 ? (10 + int((idx * 45) / total)) : 30;
			report(step, pct, 'rulesets');
		}, offline_boot == true);
		rs_warnings = pr.warnings || [];
		if (length(rs_warnings) > 0)
			panel_log(op_name, 'rulesets', 'warn', 'Предупреждения при подготовке списков (' + length(rs_warnings) + ')', join('\n', rs_warnings));
		else
			panel_log(op_name, 'rulesets', 'ok', 'Списки правил подготовлены (' + length(keys(pr.rs || {})) + ')', '');
	}
	report('Сборка конфига sing-box и правил nftables...', 60, 'compile');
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
	if (built.ok) {
		panel_log(op_name, 'compile', length(built.warnings) > 0 ? 'warn' : 'ok',
			'Конфигурация собрана (режим: ' + (built.net ? built.net.mode : '?') + ', IPv6: ' + (built.net && built.net.ipv6 ? 'on' : 'off') + ')',
			length(built.warnings) > 0 ? join('\n', built.warnings) : '');
	} else {
		panel_log(op_name, 'compile', 'error', 'Ошибка сборки конфигурации (' + length(built.errors) + ')', join('\n', built.errors));
	}
	built.cfg = cfg;
	built.engine = eng;
	return built;
}

function do_validate(dir, on_progress, op) {
	let op_name = op || 'validate';
	let report = function(step, pct, stage) {
		if (type(on_progress) == 'function')
			on_progress(step, pct, stage || 'validate');
	};
	let checks = { tun: { ok: true, skipped: false }, singbox: { ok: true, skipped: false }, nft: { ok: true, skipped: false }, dnsmasq: { ok: true, skipped: false } };
	let errors = [];
	let conf_p = dir + '/config.json';
	let nft_p = dir + '/truba_proxy.nft';
	let dns_p = dir + '/truba_proxy_dns.conf';
	let net_meta = read_json_file(dir + '/net.json');

	if (net_meta && net_meta.mode == 'tun') {
		report('Проверка доступности /dev/net/tun...', 66, 'validate-tun');
		if (!fs.access('/dev/net/tun', 'r')) {
			let tun_err = 'Режим TUN невозможен: отсутствует /dev/net/tun (установите пакет kmod-tun или переключитесь на TPROXY)';
			checks.tun = { ok: false, skipped: false, error: tun_err };
			push(errors, tun_err);
			panel_log(op_name, 'validate-tun', 'error', 'Не найден /dev/net/tun для режима TUN', tun_err);
		} else {
			panel_log(op_name, 'validate-tun', 'ok', 'Устройство /dev/net/tun доступно', '');
		}
	} else {
		checks.tun = { ok: true, skipped: true };
	}

	let sb = find_singbox();
	if (!sb) {
		checks.singbox = { ok: false, skipped: false, error: 'sing-box binary not found' };
		push(errors, 'sing-box binary not found');
		panel_log(op_name, 'validate-singbox', 'error', 'Бинарник sing-box не найден', '');
	} else if (!fs.access(conf_p, 'r')) {
		checks.singbox = { ok: false, skipped: false, error: 'config.json missing' };
		push(errors, 'config.json missing');
		panel_log(op_name, 'validate-singbox', 'error', 'Отсутствует файл config.json', conf_p);
	} else {
		report('Проверка sing-box check...', 70, 'validate-singbox');
		let res = run_cmd_capture(sh_quote(sb) + ' check -c ' + sh_quote(conf_p) + ' 2>&1');
		if (res.rc != 0) {
			let err_s = trim(res.out || 'sing-box check failed');
			checks.singbox = { ok: false, skipped: false, error: err_s };
			push(errors, 'sing-box check: ' + err_s);
			panel_log(op_name, 'validate-singbox', 'error', 'sing-box check завершился с ошибкой', err_s);
		} else {
			panel_log(op_name, 'validate-singbox', 'ok', 'Проверка sing-box check пройдена', trim(res.out || ''));
		}
	}

	let nft = find_bin(['/usr/sbin/nft', '/sbin/nft', '/usr/bin/nft']);
	if (!nft) {
		checks.nft = { ok: true, skipped: true, note: 'nft not found' };
	} else if (fs.access(nft_p, 'r')) {
		report('Проверка правил nftables...', 76, 'validate-nft');
		let res = run_cmd_capture(sh_quote(nft) + ' -c -f ' + sh_quote(nft_p) + ' 2>&1');
		if (res.rc != 0) {
			let err_msg = trim(res.out || 'nft check failed');
			if (index(err_msg, 'tproxy') >= 0 || index(err_msg, 'socket transparent') >= 0)
				err_msg += ' (для TPROXY требуются модули ядра kmod-nft-tproxy и kmod-nft-socket)';
			checks.nft = { ok: false, skipped: false, error: err_msg };
			push(errors, 'nft -c: ' + err_msg);
			panel_log(op_name, 'validate-nft', 'error', 'Проверка правил nftables (nft -c -f) не пройдена', err_msg);
		} else {
			panel_log(op_name, 'validate-nft', 'ok', 'Проверка правил nftables пройдена', trim(res.out || ''));
		}
	}

	let dm = find_bin(['/usr/sbin/dnsmasq', '/sbin/dnsmasq']);
	if (!dm) {
		checks.dnsmasq = { ok: true, skipped: true, note: 'dnsmasq not found' };
	} else if (fs.access(dns_p, 'r')) {
		report('Проверка конфигурации dnsmasq...', 80, 'validate-dnsmasq');
		let res = run_cmd_capture(sh_quote(dm) + ' --test --conf-file=' + sh_quote(dns_p) + ' 2>&1');
		if (res.rc != 0) {
			let err_s = trim(res.out || 'dnsmasq test failed');
			checks.dnsmasq = { ok: false, skipped: false, error: err_s };
			push(errors, 'dnsmasq --test: ' + err_s);
			panel_log(op_name, 'validate-dnsmasq', 'error', 'Проверка dnsmasq --test не пройдена', err_s);
		} else {
			panel_log(op_name, 'validate-dnsmasq', 'ok', 'Проверка конфигурации dnsmasq пройдена', trim(res.out || ''));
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

function health_check(cfg, net, op) {
	let op_name = op || 'apply';
	let seen_alive = false;
	let stable = 0;
	let last_tun_ok = true;
	let last_api_ok = false;
	for (let i = 0; i < 30; i++) {
		sleep_ms(1000);
		let pid = managed_pid();
		if (pid > 0) {
			seen_alive = true;
			stable++;
			last_tun_ok = (net.mode != 'tun') || fs.access('/sys/class/net/' + (net.tun_iface || 'singtun0'), 'r');
			last_api_ok = probe_clash_api(cfg);
			if (stable >= 3 && last_tun_ok && last_api_ok) {
				panel_log(op_name, 'health-check', 'ok', 'Проверка работоспособности пройдена (PID ' + pid + ', ' + (i + 1) + 'с)', '');
				return { ok: true, pid: pid, elapsed_s: i + 1 };
			}
		} else if (seen_alive) {
			let logs = capture_singbox_crash_logs();
			panel_log(op_name, 'health-check', 'error', 'Процесс sing-box упал во время проверки запуска', logs);
			return { ok: false, error: 'process_crashed', detail: logs, elapsed_s: i + 1 };
		}
	}
	let logs = capture_singbox_crash_logs();
	let err = seen_alive ? 'health_check_timeout' : 'process_not_started';
	let why = seen_alive ? (' (tun_ok=' + last_tun_ok + ', api_ok=' + last_api_ok + ')') : '';
	panel_log(op_name, 'health-check', 'error', (seen_alive ? 'Таймаут проверки готовности sing-box (30с)' : 'Процесс sing-box не запустился') + why, logs);
	return { ok: false, error: err, detail: logs, elapsed_s: 30 };
}

function rollback_last_good(actions, op) {
	let op_name = op || 'apply';
	if (!fs.access(LAST_GOOD_DIR + '/config.json', 'r')) {
		push(actions, 'rollback: no last_good snapshot, restoring native internet');
		panel_log(op_name, 'rollback', 'warn', 'Нет резервного снимка last_good — восстановление прямого интернета', '');
		run_init_unlocked('stop');
		teardown_net(actions);
		return false;
	}
	push(actions, 'rollback: restoring last_good snapshot');
	panel_log(op_name, 'rollback', 'warn', 'Откат к последней рабочей конфигурации (last_good)...', '');
	let prev_net = read_json_file(RUN_DIR + '/net.json');
	stop_service_and_wait(prev_net ? prev_net.tun_iface : '', actions, op_name);
	swap_dir(LAST_GOOD_DIR, RUN_DIR);
	run_init_unlocked('start');
	let net = read_json_file(RUN_DIR + '/net.json');
	if (net) {
		apply_ip_routing(net, actions, op_name);
		apply_nft(RUN_DIR + '/truba_proxy.nft', actions, net, op_name);
		if (net.skip_dnsmasq == true) {
			remove_dnsmasq_dropins(actions);
			push(actions, 'dnsmasq: skipped (skip_dnsmasq=1)');
		} else {
			apply_dnsmasq_dropin(RUN_DIR + '/truba_proxy_dns.conf', actions);
		}
	}
	panel_log(op_name, 'rollback', 'ok', 'Откат к last_good выполнен', '');
	return true;
}

function do_sync_cron(cfg, actions) {
	let g = (cfg && cfg.global) ? cfg.global : {};
	let active = (g.mode == 'managed' && g.enabled == '1' && g.auto_update_enabled != '0' && g.auto_update_cron && g.auto_update_cron != '');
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

function cmd_stage_assets() {
	let cfg = get_raw_config();
	emit(stage_persistent_assets(cfg));
}

function cmd_compile(args) {
	let offline_boot = false;
	for (let i = 0; args && i < length(args); i++) {
		if (args[i] == '--boot' || args[i] == '--offline')
			offline_boot = true;
	}
	if (!acquire_lock(offline_boot ? 30000 : 10000)) {
		if (offline_boot && fs.access(RUN_DIR + '/config.json', 'r') && fs.access(RUN_DIR + '/net.json', 'r') && fs.access(RUN_DIR + '/truba_proxy.nft', 'r')) {
			emit({ ok: true, stage_dir: STAGE_DIR, reused: true, errors: [], warnings: [] });
			return;
		}
		panel_log('compile', 'lock', 'error', 'Операция compile отклонена: блокировка занята', '');
		emit({ ok: false, error: 'lock busy' });
		return;
	}
	if (offline_boot && fs.access(RUN_DIR + '/config.json', 'r') && fs.access(RUN_DIR + '/net.json', 'r') && fs.access(RUN_DIR + '/truba_proxy.nft', 'r')) {
		release_lock();
		emit({ ok: true, stage_dir: STAGE_DIR, reused: true, errors: [], warnings: [] });
		return;
	}
	let built = do_compile(true, false, true, null, offline_boot, 'compile');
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
	emit(do_validate(dir, null, 'validate'));
}

function do_preview_impl(on_progress) {
	let built = do_compile(false, false, false, on_progress, false, 'preview');
	return {
		ok: built.ok,
		errors: built.errors,
		warnings: built.warnings,
		config_json: built.config_json,
		nft: built.nft,
		dns_conf: built.dns_conf,
		profile: built.profile,
		net: built.net,
		rulesets: built.rulesets
	};
}

function cmd_preview() {
	emit(do_preview_impl(null));
}

function do_apply_impl(on_progress, op_name) {
	let op = op_name || 'apply';
	let started_at = int(time());
	let my_pid = self_pid();
	let report = function(step, pct, stage) {
		let stg = stage || op;
		write_active_op(op, stg, step, pct, my_pid, started_at);
		if (type(on_progress) == 'function')
			on_progress(step, pct, stg);
	};
	let actions = [];
	panel_log(op, 'start', 'info', op == 'restart' ? 'Запуск перезапуска прокси...' : (op == 'reload' ? 'Запуск перезагрузки конфигурации...' : 'Запуск применения конфигурации...'), '');
	if (!acquire_lock(10000)) {
		panel_log(op, 'lock', 'error', 'Не удалось получить блокировку (другая операция выполняется)', '');
		return { ok: false, error: 'lock busy', actions: actions };
	}
	let built = null;
	let val = null;
	let rolled_back = false;
	try {
		built = do_compile(true, false, true, report, false, op);
		let cfg = built.cfg;
		let g = cfg.global || {};
		if (g.mode != 'managed' || g.enabled != '1') {
			report('Остановка прокси...', 85, 'stop');
			panel_log(op, 'stop', 'info', 'Режим не активен (mode=' + (g.mode || 'external') + ', enabled=' + (g.enabled || '0') + ') — остановка сервиса и очистка сети', '');
			teardown_net(actions);
			if (fs.access(INIT_SCRIPT, 'x')) {
				run_init_unlocked('stop');
				push(actions, 'service: stopped (mode=' + (g.mode || 'external') + ', enabled=' + (g.enabled || '0') + ')');
			}
			do_sync_cron(cfg, actions);
			panel_log(op, 'done', 'ok', 'Прокси остановлен, сетевые правила очищены', '');
			clear_active_op();
			release_lock();
			return { ok: true, active: false, actions: actions, warnings: built.warnings };
		}
		if (!built.ok) {
			clear_active_op();
			release_lock();
			return { ok: false, error: 'compile_failed', errors: built.errors, warnings: built.warnings, actions: actions };
		}
		val = do_validate(STAGE_DIR, report, op);
		if (!val.ok) {
			clear_active_op();
			release_lock();
			return { ok: false, error: 'validation_failed', errors: val.errors, checks: val.checks, warnings: built.warnings, actions: actions };
		}
		report('Активация конфига и перезапуск sing-box...', 84, 'service-start');
		let prev_net = read_json_file(RUN_DIR + '/net.json');
		backup_to_last_good(actions);
		swap_dir(STAGE_DIR, RUN_DIR);
		push(actions, 'swap: activated staged config');
		panel_log(op, 'swap', 'info', 'Конфигурация активирована в ' + RUN_DIR, '');

		if (fs.access(INIT_SCRIPT, 'x')) {
			// Stop old instance cleanly first so TUN device teardown never races with new TUN creation
			stop_service_and_wait(prev_net ? prev_net.tun_iface : '', actions, op);
			run_init_unlocked('start');
			push(actions, 'service: started truba_proxy');
			panel_log(op, 'service-start', 'info', 'Запущен сервис truba_proxy (sing-box)', '');
		}
		report('Применение маршрутов, nftables и DNS...', 90, 'ip-routing');
		let rt_res = apply_ip_routing(built.net, actions, op);
		if (!rt_res.ok) {
			report('Откат к последней рабочей конфигурации...', 98, 'rollback');
			rolled_back = rollback_last_good(actions, op);
			clear_active_op();
			release_lock();
			return {
				ok: false,
				error: rt_res.error,
				detail: rt_res.detail || '',
				rolled_back: rolled_back,
				actions: actions,
				warnings: built.warnings
			};
		}
		let nft_res = apply_nft(RUN_DIR + '/truba_proxy.nft', actions, built.net, op);
		if (g.skip_dnsmasq == '1' || (built.net && built.net.skip_dnsmasq == true)) {
			remove_dnsmasq_dropins(actions);
			push(actions, 'dnsmasq: skipped (skip_dnsmasq=1)');
			panel_log(op, 'dnsmasq', 'info', 'Конфигурация dnsmasq пропущена (skip_dnsmasq=1)', '');
		} else {
			apply_dnsmasq_dropin(RUN_DIR + '/truba_proxy_dns.conf', actions);
			panel_log(op, 'dnsmasq', 'ok', 'Конфигурация dnsmasq обновлена', '');
		}

		report('Проверка работоспособности прокси...', 95, 'health-check');
		let hc = nft_res.ok ? health_check(cfg, built.net, op) : { ok: false, error: nft_res.error || 'nft_apply_failed', detail: nft_res.detail || '' };
		if (!hc.ok) {
			report('Откат к последней рабочей конфигурации...', 98, 'rollback');
			rolled_back = rollback_last_good(actions, op);
			clear_active_op();
			release_lock();
			return {
				ok: false,
				error: hc.error,
				detail: hc.detail || '',
				rolled_back: rolled_back,
				actions: actions,
				warnings: built.warnings
			};
		}
		do_sync_cron(cfg, actions);
		panel_log(op, 'done', 'ok', 'Прокси успешно запущен и проверен (режим: ' + built.net.mode + ', PID ' + hc.pid + ')', '');
		clear_active_op();
		release_lock();
		return {
			ok: true,
			active: true,
			pid: hc.pid,
			elapsed_s: hc.elapsed_s,
			profile: built.profile,
			net: built.net,
			actions: actions,
			warnings: built.warnings
		};
	} catch (e) {
		push(actions, 'error: ' + e);
		panel_log(op, 'error', 'error', 'Исключение при выполнении ' + op, '' + e);
	}
	clear_active_op();
	release_lock();
	return { ok: false, error: 'apply_exception', actions: actions };
}

function cmd_apply(op_name) {
	emit(do_apply_impl(null, op_name || 'apply'));
}

// ---------- updates & geo ----------

function http_fetch_with_headers(url, body_out, hdr_out, ua, timeout_sec, fast_fail, g) {
	let res = http_fetch_detailed(url, body_out, {
		fast: fast_fail == true,
		user_agent: (type(ua) == 'string' && ua != '') ? ua : 'sing-box',
		header_path: hdr_out,
		update_proxy: (g && g.geo_update_outbound && g.geo_update_outbound != '' && g.geo_update_outbound != 'direct')
	});
	if (!res.ok)
		return false;
	try { return fs.rename(res.path, body_out) == true; } catch (e) {}
	try { fs.unlink(res.path); } catch (e) {}
	return false;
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
	panel_log('update-subs', 'start', 'info', target_id ? ('Обновление подписки ' + target_id + '...') : 'Обновление всех активных подписок...', '');
	let cfg = get_raw_config();
	let persist_subs = resolve_persist_subs_dir(cfg.global || {});
	let results = [];
	let any_ok = false;
	let now_ts = time();
	for (let i = 0; i < length(cfg.subscriptions); i++) {
		let s = cfg.subscriptions[i];
		if (target_id && target_id != '' && s.id != target_id)
			continue;
		if (!target_id && s.enabled == '0')
			continue;
		if (persist_subs) {
			if (fs.access(persist_subs + '/' + s.id + '.meta.json', 'r'))
				stage_file_to_ram(persist_subs + '/' + s.id + '.meta.json', sub_meta_path(s.id), 2048);
			if (fs.access(persist_subs + '/' + s.id + '.nodes.json', 'r'))
				stage_file_to_ram(persist_subs + '/' + s.id + '.nodes.json', sub_nodes_path(s.id), 2048);
		}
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
		let fetched = http_fetch_with_headers(s.url, body_tmp, hdr_tmp, ua, 60, false, cfg.global || {});
		let r = { id: s.id, ok: false, node_count: 0 };
		if (!fetched) {
			r.error = 'download_failed';
			write_if_changed(sub_meta_path(s.id), sprintf('%.2J\n', { last_updated: time(), node_count: 0, last_error: r.error }));
			panel_log('update-subs', 'download', 'error', 'Не удалось скачать подписку ' + (s.name || s.id), s.url);
		} else {
			let body = null;
			let hdr = '';
			try { body = fs.readfile(body_tmp); } catch (e) { body = null; }
			try { hdr = fs.readfile(hdr_tmp) || ''; } catch (e) { hdr = ''; }
			let parsed = parse_subscription_payload(body || '', hdr, s.format || 'auto');
			if (!parsed.ok) {
				r.error = length(parsed.errors) ? (parsed.errors[0].error || 'parse_failed') : 'parse_failed';
				write_if_changed(sub_meta_path(s.id), sprintf('%.2J\n', { last_updated: time(), node_count: 0, last_error: r.error, sub_info: parsed.sub_info }));
				panel_log('update-subs', 'parse', 'error', 'Ошибка разбора подписки ' + (s.name || s.id), r.error);
			} else {
				let filtered = filter_sub_nodes(parsed.outbounds, s.filter_include, s.filter_exclude);
				write_if_changed(sub_nodes_path(s.id), sprintf('%.2J\n', filtered));
				let meta = { last_updated: time(), node_count: length(filtered), total_parsed: length(parsed.outbounds), format: parsed.format, sub_info: parsed.sub_info, last_error: null };
				write_if_changed(sub_meta_path(s.id), sprintf('%.2J\n', meta));
				if (persist_subs) {
					persist_file_from_ram(sub_nodes_path(s.id), persist_subs + '/' + s.id + '.nodes.json', 2048);
					persist_file_from_ram(sub_meta_path(s.id), persist_subs + '/' + s.id + '.meta.json', 2048);
				}
				r.ok = true;
				r.node_count = length(filtered);
				r.format = parsed.format;
				r.sub_info = parsed.sub_info;
				any_ok = true;
				panel_log('update-subs', 'done', 'ok', 'Подписка ' + (s.name || s.id) + ' обновлена (' + length(filtered) + ' узлов, формат ' + (parsed.format || 'auto') + ')', '');
			}
		}
		try { fs.unlink(body_tmp); } catch (e) {}
		try { fs.unlink(hdr_tmp); } catch (e) {}
		push(results, r);
	}
	if (target_id && !length(results)) {
		panel_log('update-subs', 'error', 'error', 'Подписка не найдена: ' + target_id, '');
		return { ok: false, error: 'subscription_not_found', id: target_id };
	}
	return { ok: length(results) == 0 ? true : any_ok, results: results };
}

function cmd_update_subs(target_id) {
	emit(do_update_subs(target_id, false));
}

function do_update_rulesets_impl(target_id, on_progress) {
	panel_log('update-rulesets', 'start', 'info', target_id ? ('Обновление списка правил ' + target_id + '...') : 'Обновление списков правил (rule-sets)...', '');
	let cfg = get_raw_config();
	let eng = detect_engine();
	let ctx = gather_ctx(cfg, eng, is_low_ram_effective(cfg.global));
	let pr = prepare_rulesets(cfg, ctx, true, target_id || '', function(step, idx, total) {
		if (type(on_progress) == 'function') {
			let pct = total > 0 ? int(((idx + 1) * 95) / total) : 50;
			on_progress(step, pct, 'update-rulesets');
		}
	});
	let cnt = length(keys(pr.rs));
	if (length(pr.warnings || []) > 0)
		panel_log('update-rulesets', 'done', 'warn', 'Обновлено списков правил: ' + cnt + ' (с предупреждениями)', join('\n', pr.warnings));
	else
		panel_log('update-rulesets', 'done', 'ok', 'Обновлено списков правил: ' + cnt, '');
	return { ok: true, id: target_id || '', count: cnt, rulesets: keys(pr.rs), warnings: pr.warnings };
}

function cmd_update_rulesets(target_id) {
	emit(do_update_rulesets_impl(target_id, null));
}

function validate_dat_file(path, kind) {
	let st = null;
	try { st = fs.stat(path); } catch (e) { st = null; }
	if (!st || st.size < 16)
		return false;
	if (!match(path, /\.dat(\.dl)?$/i) || !fs.access(OBSERVATORY_D, 'x'))
		return true;
	let k = (kind == 'geosite' || kind == 'geoip') ? kind : 'auto';
	let out = run_cmd(sh_quote(OBSERVATORY_D) + ' --geo-kind ' + sh_quote(k) + ' --geo-inspect ' + sh_quote(path) + ' 2>/dev/null');
	if (!out)
		return false;
	let j = null;
	try { j = json(trim(out)); } catch (e) { j = null; }
	if (type(j) != 'object' || j.ok != true)
		return false;
	let cnt = int(j.tag_count || (type(j.tags) == 'array' ? length(j.tags) : 0));
	return cnt > 0;
}

function do_update_geo(target_id, respect_interval, on_progress) {
	panel_log('update-geo', 'start', 'info', target_id ? ('Обновление Geo-базы ' + target_id + '...') : 'Обновление Geo-баз...', '');
	let cfg = get_raw_config();
	let all_assets = merge_geo_assets(cfg.global || {}, cfg.geo_assets || []);
	let results = [];
	let any_ok = false;
	let now_ts = time();
	let tid_lc = target_id ? lc(target_id) : '';
	let total_assets = length(all_assets);
	let enabled_assets = 0;
	ensure_dir(RAM_GEO_DIR);
	for (let i = 0; i < total_assets; i++) {
		let a = all_assets[i];
		if (tid_lc != '' && lc(a.id || '') != tid_lc && lc(a.filename || '') != tid_lc && lc(a.name || '') != tid_lc)
			continue;
		if (tid_lc == '' && a.enabled == '0')
			continue;
		if (tid_lc == '')
			enabled_assets++;
		if (a.source_type != 'url' || !a.url)
			continue;
		if (type(on_progress) == 'function')
			on_progress('Обновление Geo-базы: ' + (a.name || a.filename || a.id) + ' (' + (i + 1) + '/' + total_assets + ')...', total_assets > 0 ? int((i * 95) / total_assets) : 50, 'update-geo');
		let fn = a.filename || (a.id + '.dat');
		let ram_dest = a.ram_path || (RAM_GEO_DIR + '/' + fn);
		let persist_dest = (a.persist_path && a.persist_path != '' && a.persist_path != ram_dest) ? a.persist_path : '';
		let primary_dest = persist_dest != '' ? persist_dest : ram_dest;
		if (respect_interval && a.update_interval_h && int(a.update_interval_h) > 0) {
			let cur_st = null;
			if (persist_dest != '') {
				try { cur_st = fs.stat(persist_dest); } catch (e) { cur_st = null; }
			}
			if (!cur_st || cur_st.size < 16) {
				try { cur_st = fs.stat(ram_dest); } catch (e) { cur_st = null; }
			}
			if (cur_st && cur_st.size >= 16 && (now_ts - int(cur_st.mtime || 0)) < (int(a.update_interval_h) * 3600)) {
				if (persist_dest != '' && fs.access(persist_dest, 'r') && ram_dest != persist_dest && match(ram_dest, /\.dat$/i) && fs.access(ram_dest, 'r'))
					try { fs.unlink(ram_dest); } catch (e) {}
				push(results, { id: a.id, name: a.name, path: primary_dest, ram_path: ram_dest, persist_path: persist_dest, ok: true, skipped: true, persisted: persist_dest != '' && fs.access(persist_dest, 'r') == true, ram_staged: fs.access(ram_dest, 'r') == true, size: cur_st.size, mtime: int(cur_st.mtime || 0) });
				any_ok = true;
				continue;
			}
		}
		// Always download into RAM temp file first so flash is never written with partial/corrupt data.
		let tmp = ram_dest + '.dl';
		let hdr_tmp = ram_dest + '.hdr';
		let urls = expand_mirror_urls(a.url, a.mirror_url, cfg.global || {}, a.alt_urls);
		let ok = false;
		let used_url = a.url;
		let download_detail = '';
		for (let ui = 0; ui < length(urls) && !ok; ui++) {
			let cand = urls[ui];
			let fast_fail = (ui + 1 < length(urls));
			let fetched = http_fetch_detailed(cand, ram_dest, {
				fast: fast_fail,
				header_path: hdr_tmp,
				update_proxy: (cfg.global.geo_update_outbound && cfg.global.geo_update_outbound != '' && cfg.global.geo_update_outbound != 'direct')
			});
			if (fetched.ok && validate_dat_file(fetched.path, a.kind || 'auto')) {
				ok = true;
				used_url = cand;
			} else {
				used_url = cand;
				download_detail = fetched.error_detail || (fetched.ok ? 'invalid_dat_file' : 'download_failed');
				try { fs.unlink(tmp); } catch (e) {}
			}
		}
		try { fs.unlink(hdr_tmp); } catch (e) {}
		let r = { id: a.id, name: a.name, path: primary_dest, ram_path: ram_dest, persist_path: persist_dest, ok: false, persisted: false, ram_staged: false, url: used_url };
		if (!ok) {
			r.error = 'download_failed';
			r.detail = download_detail;
			try { fs.unlink(tmp); } catch (e) {}
			panel_log('update-geo', 'download', 'error', 'Не удалось скачать Geo-базу ' + (a.name || a.id), used_url + (download_detail != '' ? (' — ' + download_detail) : ''));
		} else {
			let st = null;
			try { st = fs.stat(tmp); } catch (e) { st = null; }
			if (!st || st.size < 16) {
				r.error = 'empty_file';
				try { fs.unlink(tmp); } catch (e) {}
				panel_log('update-geo', 'download', 'error', 'Пустой файл Geo-базы ' + (a.name || a.id), used_url);
			} else if (persist_dest != '') {
				// Persist directly from validated temp file to flash/custom dir and free RAM immediately.
				let pr = persist_file_from_ram(tmp, persist_dest, 4096);
				if (pr.ok) {
					try { fs.unlink(tmp); } catch (e) {}
					if (ram_dest != persist_dest && fs.access(ram_dest, 'r'))
						try { fs.unlink(ram_dest); } catch (e) {}
					r.ok = true;
					r.persisted = true;
					r.ram_staged = false;
					r.size = st.size;
					r.mtime = time();
					any_ok = true;
					panel_log('update-geo', 'done', 'ok', 'Обновлена Geo-база ' + (a.name || a.id) + ' (' + int(st.size / 1024) + ' КБ)', used_url);
				} else if (pr.error == 'insufficient_flash_space') {
					r.error = 'insufficient_flash_space';
					r.free_kb = pr.free_kb;
					r.need_kb = pr.need_kb;
					try { fs.unlink(tmp); } catch (e) {}
					panel_log('update-geo', 'persist', 'error', 'Недостаточно места для Geo-базы ' + (a.name || a.id), 'insufficient_flash_space; free_kb=' + pr.free_kb + '; need_kb=' + pr.need_kb);
				} else {
					// Fallback to RAM copy if persistent storage is unwritable for another reason.
					let mv = false;
					try { mv = (fs.rename(tmp, ram_dest) == true); } catch (e) { mv = false; }
					if (!mv) {
						r.error = pr.error || 'persist_failed';
						try { fs.unlink(tmp); } catch (e) {}
					} else {
						r.ok = true;
						r.persisted = false;
						r.ram_staged = true;
						r.warning = pr.error || 'persist_failed';
						r.size = st.size;
						r.mtime = time();
						any_ok = true;
						panel_log('update-geo', 'done', 'warn', 'Обновлена Geo-база ' + (a.name || a.id) + ' только в RAM (' + (pr.error || 'persist_failed') + ')', used_url);
					}
				}
			} else {
				let mv = false;
				try { mv = (fs.rename(tmp, ram_dest) == true); } catch (e) { mv = false; }
				if (!mv) {
					r.error = 'rename_failed';
					try { fs.unlink(tmp); } catch (e) {}
				} else {
					r.ok = true;
					r.ram_staged = true;
					r.size = st.size;
					r.mtime = time();
					any_ok = true;
					panel_log('update-geo', 'done', 'ok', 'Обновлена Geo-база ' + (a.name || a.id) + ' (' + int(st.size / 1024) + ' КБ)', used_url);
				}
			}
		}
		if (r.ok && tid_lc != '' && (a.builtin || a.enabled == '0')) {
			let uc = uci.cursor();
			uc.set('truba_proxy', a.id, 'geo_asset');
			uc.set('truba_proxy', a.id, 'enabled', '1');
			uc.save('truba_proxy');
			if (uc.commit('truba_proxy') != false)
				r.enabled = '1';
			else
				r.warning = 'uci_commit_failed';
		}
		push(results, r);
	}
	if (tid_lc != '' && length(results) == 0)
		return { ok: false, error: 'geo_asset_not_found', id: target_id, results: [] };
	if (tid_lc == '' && enabled_assets == 0)
		return { ok: true, skipped_all: true, results: [], message: 'Нет включённых Geo-баз (.dat)' };
	return { ok: length(results) == 0 ? true : any_ok, results: results };
}

function cmd_update_geo(target_id) {
	emit(do_update_geo(target_id, false));
}

function cmd_reset_geo() {
	emit(reset_default_geofiles());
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

function resolve_readable_geo_path(path) {
	if (!is_allowed_geo_path(path))
		return null;
	if (fs.access(path, 'r'))
		return path;
	let sl = rindex(path, '/');
	let fn = sl >= 0 ? substr(path, sl + 1) : '';
	if (fn == '')
		return null;
	let cfg = get_raw_config();
	let pdir = resolve_persist_geo_dir(cfg.global || {});
	if (pdir) {
		let per_alt = pdir + '/' + fn;
		if (fs.access(per_alt, 'r'))
			return per_alt;
	}
	let ram_alt = RAM_GEO_DIR + '/' + fn;
	if (fs.access(ram_alt, 'r'))
		return ram_alt;
	return null;
}

function cmd_inspect_geo(path, kind) {
	if (!is_allowed_geo_path(path)) {
		emit({ ok: false, error: 'path_not_allowed' });
		return;
	}
	let eff_path = resolve_readable_geo_path(path);
	if (!eff_path || !fs.access(eff_path, 'r')) {
		emit({ ok: false, error: 'file_not_found' });
		return;
	}
	if (!fs.access(OBSERVATORY_D, 'x')) {
		emit({ ok: false, error: 'observatory_d_missing' });
		return;
	}
	let k = (kind == 'geosite' || kind == 'geoip') ? kind : 'auto';
	let out = run_cmd(sh_quote(OBSERVATORY_D) + ' --geo-kind ' + sh_quote(k) + ' --geo-inspect ' + sh_quote(eff_path) + ' 2>/dev/null');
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

function cmd_preview_geo(path, kind, tag, limit_s) {
	if (!is_allowed_geo_path(path)) {
		emit({ ok: false, error: 'path_not_allowed' });
		return;
	}
	let eff_path = resolve_readable_geo_path(path);
	if (!eff_path || !fs.access(eff_path, 'r')) {
		emit({ ok: false, error: 'file_not_found' });
		return;
	}
	if (!fs.access(OBSERVATORY_D, 'x')) {
		emit({ ok: false, error: 'observatory_d_missing' });
		return;
	}
	if (!tag || tag == '') {
		emit({ ok: false, error: 'tag_required' });
		return;
	}
	let k = (kind == 'geosite' || kind == 'geoip') ? kind : 'auto';
	let lim = int(limit_s || 200);
	if (lim < 1) lim = 1;
	if (lim > 1000) lim = 1000;
	let out = run_cmd(sh_quote(OBSERVATORY_D) + ' --geo-kind ' + sh_quote(k) + ' --geo-preview ' + sh_quote(eff_path) + ' ' + sh_quote(tag) + ' ' + lim + ' 2>/dev/null');
	let j = null;
	if (out) {
		try { j = json(trim(out)); } catch (e) { j = null; }
	}
	if (type(j) != 'object') {
		emit({ ok: false, error: 'preview_failed' });
		return;
	}
	emit(j);
}

function cmd_search_geo(path, kind, query, mode, case_s, limit_s) {
	if (!is_allowed_geo_path(path)) {
		emit({ ok: false, error: 'path_not_allowed' });
		return;
	}
	let eff_path = resolve_readable_geo_path(path);
	if (!eff_path || !fs.access(eff_path, 'r')) {
		emit({ ok: false, error: 'file_not_found' });
		return;
	}
	if (!fs.access(OBSERVATORY_D, 'x')) {
		emit({ ok: false, error: 'observatory_d_missing' });
		return;
	}
	let q = (type(query) == 'string') ? trim(query) : '';
	if (q == '' || length(q) > 256) {
		emit({ ok: false, error: 'invalid_query' });
		return;
	}
	let k = (kind == 'geosite' || kind == 'geoip') ? kind : 'auto';
	let m = (mode == 'exact' || mode == 'regex' || mode == 'match') ? mode : 'substring';
	let cs = (case_s == '1' || case_s == 'true');
	let lim = int(limit_s || 200);
	if (lim < 1) lim = 1;
	if (lim > 500) lim = 500;
	let cmd = sh_quote(OBSERVATORY_D) + ' --geo-kind ' + sh_quote(k) + ' --geo-mode ' + sh_quote(m);
	if (cs) cmd += ' --geo-case';
	cmd += ' --geo-search ' + sh_quote(eff_path) + ' ' + sh_quote(q) + ' ' + lim + ' 2>/dev/null';
	let out = run_cmd(cmd);
	let j = null;
	if (out) {
		try { j = json(trim(out)); } catch (e) { j = null; }
	}
	if (type(j) != 'object') {
		emit({ ok: false, error: 'search_failed' });
		return;
	}
	emit(j);
}

function ruleset_usage_map(cfg, catalog) {
	let usage = {};
	let add = function(tag, label) {
		if (!usage[tag])
			usage[tag] = [];
		for (let i = 0; i < length(usage[tag]); i++) {
			if (usage[tag][i] == label)
				return;
		}
		push(usage[tag], label);
	};
	for (let i = 0; i < length(cfg.sections || []); i++) {
		let s = cfg.sections[i];
		if (s.enabled == '0')
			continue;
		let label = s.name || s.id;
		for (let k = 0; k < length(s.rulesets || []); k++)
			add('rs_' + s.rulesets[k], label);
		for (let k = 0; k < length(s.custom_rulesets || []); k++)
			add('cs_' + s.custom_rulesets[k], label);
	}
	let ru_id = resolve_ru_direct_ruleset(cfg.global || {}, catalog || {});
	if ((cfg.global || {}).exclude_ru_default != '0' && catalog && catalog[ru_id])
		add('rs_' + ru_id, 'exclude_ru_default');
	return usage;
}

function active_ruleset_map() {
	let out = {};
	let cfg = read_json_file(RUN_DIR + '/config.json');
	let defs = (type(cfg) == 'object' && type(cfg.route) == 'object' && type(cfg.route.rule_set) == 'array') ? cfg.route.rule_set : [];
	for (let i = 0; i < length(defs); i++) {
		if (defs[i] && defs[i].tag)
			out[defs[i].tag] = true;
	}
	return out;
}

function read_ruleset_meta(tag, persist_rs) {
	let meta = read_json_file(RS_DIR + '/' + tag + '.meta.json');
	if (type(meta) != 'object' && persist_rs)
		meta = read_json_file(persist_rs + '/' + tag + '.meta.json');
	return type(meta) == 'object' ? meta : {};
}

function ruleset_status_for(tag, custom, persist_rs, usage, active, running) {
	let stub = fs.access(RS_DIR + '/' + tag + '.stub', 'r') == true;
	let ram_srs = RS_DIR + '/' + tag + '.srs';
	let per_srs = persist_rs ? (persist_rs + '/' + tag + '.srs') : '';
	let candidates = [];
	if (custom && custom.type == 'local_srs' && custom.local_path) {
		push(candidates, custom.local_path);
	} else {
		if (per_srs != '') push(candidates, per_srs);
		push(candidates, ram_srs);
		if (custom && custom.type == 'local_list' && custom.local_path)
			push(candidates, custom.local_path);
		if (custom && custom.type == 'remote_list') {
			if (persist_rs) push(candidates, persist_rs + '/' + tag + '.list');
			push(candidates, RS_DIR + '/' + tag + '.list');
		}
	}
	let found = null;
	let found_path = '';
	for (let i = 0; i < length(candidates); i++) {
		let p = candidates[i];
		let st = null;
		try { st = fs.stat(p); } catch (e) { st = null; }
		if (!st || st.size <= 0)
			continue;
		if (match(p, /\.srs$/i) && (st.size <= 32 || !is_srs(p)))
			continue;
		found = st;
		found_path = p;
		break;
	}
	let downloaded = found != null && !stub;
	let storage = 'none';
	if (found_path != '')
		storage = (substr(found_path, 0, 5) == '/tmp/') ? 'ram' : 'flash';
	let meta = read_ruleset_meta(tag, persist_rs);
	let last_error = meta.error || meta.last_error || '';
	if (stub && last_error == '')
		last_error = 'download_failed';
	return {
		downloaded: downloaded,
		storage: storage,
		size: found ? found.size : 0,
		mtime: found ? int(found.mtime || 0) : 0,
		is_stub: stub,
		active: downloaded && !stub && running == true && active[tag] == true,
		used_in_sections: usage[tag] || [],
		last_error: last_error
	};
}

function collect_ruleset_statuses() {
	let cfg = get_raw_config();
	let catalog = load_catalog();
	let persist_rs = resolve_persist_rs_dir(cfg.global || {});
	let usage = ruleset_usage_map(cfg, catalog);
	let active = active_ruleset_map();
	let running = managed_pid() > 0;
	let statuses = {};
	let custom_statuses = {};
	let ids = keys(catalog);
	for (let i = 0; i < length(ids); i++)
		statuses[ids[i]] = ruleset_status_for('rs_' + ids[i], null, persist_rs, usage, active, running);
	for (let i = 0; i < length(cfg.custom_rulesets || []); i++) {
		let cr = cfg.custom_rulesets[i];
		custom_statuses[cr.id] = ruleset_status_for('cs_' + cr.id, cr, persist_rs, usage, active, running);
	}
	return { ok: true, statuses: statuses, custom_statuses: custom_statuses };
}

function cmd_ruleset_statuses() {
	emit(collect_ruleset_statuses());
}

function preview_download(item, tag, dest, g, persist_rs, force, expect_srs) {
	let stub = fs.access(RS_DIR + '/' + tag + '.stub', 'r') == true;
	let cached = expect_srs ? is_real_srs(dest, tag) : (fs.access(dest, 'r') && !stub);
	let persist_dest = persist_rs ? (persist_rs + '/' + tag + (expect_srs ? '.srs' : '.list')) : '';
	if (!cached && !stub && persist_dest != '' && fs.access(persist_dest, 'r'))
		stage_file_to_ram(persist_dest, dest, 4096);
	cached = expect_srs ? is_real_srs(dest, tag) : (fs.access(dest, 'r') && !stub);
	let meta = read_ruleset_meta(tag, persist_rs);
	if (cached && force != true)
		return { ok: true, cached: true, source_url: meta.url || item.url || '' };
	let urls = expand_mirror_urls(item.url, item.mirror_url, g, item.alt_urls);
	let tried = [];
	let used_url = item.url || '';
	let last_detail = 'no downloadable URL';
	let deadline = now_ms() + 22000;
	for (let i = 0; i < length(urls); i++) {
		used_url = urls[i];
		let res = http_fetch_detailed(used_url, dest, {
			fast: true,
			deadline_ms: deadline,
			update_proxy: (g.geo_update_outbound && g.geo_update_outbound != '' && g.geo_update_outbound != 'direct')
		});
		if (res.ok && (!expect_srs || is_srs(res.path))) {
			let moved = false;
			try { moved = fs.rename(res.path, dest) == true; } catch (e) { moved = false; }
			if (moved) {
				mark_real_ruleset(tag, dest, used_url);
				if (persist_dest != '') {
					persist_file_from_ram(dest, persist_dest, 4096);
					persist_file_from_ram(RS_DIR + '/' + tag + '.meta.json', persist_rs + '/' + tag + '.meta.json', 4096);
				}
				return { ok: true, cached: false, source_url: used_url, tried: tried };
			}
			last_detail = 'rename_failed';
		} else {
			last_detail = res.error_detail || (res.ok ? 'invalid SRS signature' : 'download_failed');
		}
		push(tried, { url: used_url, http_code: res.http_code || 0, exit_code: res.exit_code, error: last_detail });
		try { fs.unlink(dest + '.dl'); } catch (e) {}
		if (now_ms() >= deadline)
			break;
	}
	return { ok: false, error: 'download_failed', source_url: used_url, detail: last_detail + '; URL: ' + used_url, tried: tried };
}

function push_preview_entry(label, val, q_lc, lim, state) {
	let s = '' + (val == null ? '' : val);
	if (s == '')
		return;
	state.total++;
	state.counts[label] = (state.counts[label] || 0) + 1;
	if (q_lc != '' && index(lc(s), q_lc) < 0 && index(label, q_lc) < 0)
		return;
	state.matched++;
	if (length(state.items) < lim)
		push(state.items, { type: label, value: s });
	else
		state.truncated = true;
}

function unescape_json_str(raw) {
	if (index(raw, '\\') < 0)
		return raw;
	let parsed = null;
	try { parsed = json('"' + raw + '"'); } catch (e) { parsed = null; }
	return (type(parsed) == 'string') ? parsed : raw;
}

function read_quoted_json_str(s, start_idx) {
	let n = length(s);
	let i = start_idx + 1;
	let esc = false;
	while (i < n) {
		let ch = substr(s, i, 1);
		if (esc) {
			esc = false;
		} else if (ch == '\\') {
			esc = true;
		} else if (ch == '"') {
			let raw = substr(s, start_idx + 1, i - start_idx - 1);
			return { ok: true, value: unescape_json_str(raw), next: i + 1 };
		}
		i++;
	}
	return { ok: false };
}

function collect_ruleset_entries(rules, q_lc, lim, state) {
	if (type(rules) != 'array')
		return;
	let fields = [
		{ key: 'domain', label: 'domain' },
		{ key: 'domain_suffix', label: 'suffix' },
		{ key: 'domain_keyword', label: 'keyword' },
		{ key: 'domain_regex', label: 'regex' },
		{ key: 'ip_cidr', label: 'ip_cidr' },
		{ key: 'source_ip_cidr', label: 'src_cidr' },
		{ key: 'port', label: 'port' },
		{ key: 'port_range', label: 'port_range' },
		{ key: 'process_name', label: 'process' }
	];
	for (let i = 0; i < length(rules); i++) {
		let r = rules[i];
		if (type(r) != 'object')
			continue;
		for (let fi = 0; fi < length(fields); fi++) {
			let f = fields[fi];
			let val = r[f.key];
			if (val == null)
				continue;
			let arr = (type(val) == 'array') ? val : [val];
			for (let k = 0; k < length(arr); k++)
				push_preview_entry(f.label, arr[k], q_lc, lim, state);
		}
		if (type(r.rules) == 'array')
			collect_ruleset_entries(r.rules, q_lc, lim, state);
	}
}

function collect_ruleset_entries_stream(path, q_lc, lim, state) {
	let field_map = {
		domain: 'domain',
		domain_suffix: 'suffix',
		domain_keyword: 'keyword',
		domain_regex: 'regex',
		ip_cidr: 'ip_cidr',
		source_ip_cidr: 'src_cidr',
		port: 'port',
		port_range: 'port_range',
		process_name: 'process'
	};
	let fin = null;
	try { fin = fs.open(path, 'r'); } catch (e) { fin = null; }
	if (!fin)
		return false;
	let cur_field = '';
	let buf = '';
	let emit_inline_values = function(lbl, txt) {
		let n = length(txt);
		let i = 0;
		while (i < n) {
			let ch = substr(txt, i, 1);
			if (ch == '"') {
				let r = read_quoted_json_str(txt, i);
				if (!r.ok) break;
				push_preview_entry(lbl, r.value, q_lc, lim, state);
				i = r.next;
				continue;
			}
			if (ch >= '0' && ch <= '9') {
				let m = match(substr(txt, i), /^([0-9]+)/);
				if (m) {
					push_preview_entry(lbl, m[1], q_lc, lim, state);
					i += length(m[1]);
					continue;
				}
			}
			i++;
		}
	};
	let process_line = function(line) {
		let t = trim(line);
		if (t == '')
			return;
		if (cur_field != '') {
			if (substr(t, 0, 1) == ']') {
				cur_field = '';
				return;
			}
			if (substr(t, 0, 1) == '"') {
				let r = read_quoted_json_str(t, 0);
				if (r.ok) {
					push_preview_entry(cur_field, r.value, q_lc, lim, state);
					return;
				}
			}
			let mn = match(t, /^([0-9]+)[ \t]*,?[ \t]*$/);
			if (mn) {
				push_preview_entry(cur_field, mn[1], q_lc, lim, state);
				return;
			}
			cur_field = '';
		}
		let km = match(t, /^"([A-Za-z0-9_]+)"[ \t]*:[ \t]*(.*)$/);
		if (!km)
			return;
		let lbl = field_map[km[1]];
		if (!lbl)
			return;
		let rest = km[2];
		if (substr(rest, 0, 1) == '[') {
			let cm = match(rest, /^\[(.*)\][ \t]*,?[ \t]*$/);
			if (cm)
				emit_inline_values(lbl, cm[1]);
			else
				cur_field = lbl;
			return;
		}
		if (substr(rest, 0, 1) == '"') {
			let r = read_quoted_json_str(rest, 0);
			if (r.ok)
				push_preview_entry(lbl, r.value, q_lc, lim, state);
			return;
		}
		let nv = match(rest, /^([0-9]+)[ \t]*,?[ \t]*$/);
		if (nv)
			push_preview_entry(lbl, nv[1], q_lc, lim, state);
	};
	while (true) {
		let chunk = fin.read(65536);
		if (chunk == null || length(chunk) == 0)
			break;
		let lines = split(buf + chunk, '\n');
		let last = length(lines) - 1;
		for (let i = 0; i < last; i++)
			process_line(lines[i]);
		buf = lines[last];
	}
	if (buf != '')
		process_line(buf);
	fin.close();
	return true;
}

function cmd_preview_ruleset(id, kind, limit_s, query_s, force) {
	let rid = trim('' + (id || ''));
	let rk = (kind == 'custom') ? 'custom' : 'catalog';
	if (rid == '' || length(rid) > 96 || !match(rid, /^[A-Za-z0-9_.-]+$/)) {
		emit({ ok: false, error: 'invalid_id' });
		return;
	}
	let lim = int(limit_s || 300);
	if (lim < 1) lim = 1;
	if (lim > 1000) lim = 1000;
	let q_lc = lc(trim('' + (query_s || '')));
	let force_download = (force == true || force == 1 || force == '1' || force == 'true');
	let cfg = get_raw_config();
	let g = cfg.global || {};
	let catalog = load_catalog();
	let persist_rs = resolve_persist_rs_dir(g);
	let tag = ((rk == 'catalog') ? 'rs_' : 'cs_') + rid;
	let usage = ruleset_usage_map(cfg, catalog);
	let active = active_ruleset_map();
	ensure_dir(RS_DIR);

	let title = rid;
	let desc = '';
	let rs_json = null;
	let srs_path = null;
	let source_note = '';
	let source_url = '';
	let custom = null;

	if (rk == 'catalog') {
		let item = catalog[rid];
		if (!item) {
			emit({ ok: false, error: 'preset_not_found', id: rid, source_url: '' });
			return;
		}
		title = item.title || rid;
		desc = item.desc || '';
		source_url = item.url || '';
		srs_path = RS_DIR + '/' + tag + '.srs';
		let dl = preview_download(item, tag, srs_path, g, persist_rs, force_download, true);
		source_url = dl.source_url || source_url;
		if (!dl.ok) {
			emit({ ok: false, error: 'download_failed', detail: dl.detail, source_url: source_url, tried: dl.tried || [], id: rid, title: title });
			return;
		}
		source_note = dl.cached ? 'cached' : 'downloaded';
	} else {
		for (let i = 0; i < length(cfg.custom_rulesets || []); i++) {
			if (cfg.custom_rulesets[i].id == rid) {
				custom = cfg.custom_rulesets[i];
				break;
			}
		}
		if (!custom) {
			emit({ ok: false, error: 'ruleset_not_found', id: rid, source_url: '' });
			return;
		}
		title = custom.name || rid;
		source_url = custom.url || '';
		if (custom.type == 'local_list' || custom.type == 'remote_list') {
			let lp = (custom.type == 'local_list') ? (custom.local_path || '') : (RS_DIR + '/' + tag + '.list');
			if (custom.type == 'remote_list') {
				let dl = preview_download(custom, tag, lp, g, persist_rs, force_download, false);
				source_url = dl.source_url || source_url;
				if (!dl.ok) {
					let cached_srs = RS_DIR + '/' + tag + '.srs';
					if (is_real_srs(cached_srs, tag))
						srs_path = cached_srs;
					else {
						emit({ ok: false, error: 'download_failed', detail: dl.detail, source_url: source_url, tried: dl.tried || [], id: rid, title: title });
						return;
					}
				}
			}
			if (!srs_path) {
				let text = null;
				if (lp != '') {
					try { text = fs.readfile(lp); } catch (e) { text = null; }
				}
				if (text != null) {
					rs_json = list_to_ruleset(text);
					source_note = 'list';
				} else {
					let cached_srs = RS_DIR + '/' + tag + '.srs';
					if (is_real_srs(cached_srs, tag))
						srs_path = cached_srs;
					else {
						emit({ ok: false, error: 'file_not_found', detail: 'list file is unavailable', source_url: source_url, id: rid, title: title });
						return;
					}
				}
			}
		} else if (custom.type == 'local_srs') {
			let lp = custom.local_path || '';
			if (lp == '' || !fs.access(lp, 'r')) {
				emit({ ok: false, error: 'file_not_found', detail: 'local file is unavailable', source_url: source_url, id: rid, title: title });
				return;
			}
			if (match(lp, /\.json$/i) || custom.format == 'source')
				rs_json = read_json_file(lp);
			else
				srs_path = lp;
			source_note = 'local';
		} else if (custom.type == 'remote_srs') {
			srs_path = RS_DIR + '/' + tag + '.srs';
			let dl = preview_download(custom, tag, srs_path, g, persist_rs, force_download, true);
			source_url = dl.source_url || source_url;
			if (!dl.ok) {
				emit({ ok: false, error: 'download_failed', detail: dl.detail, source_url: source_url, tried: dl.tried || [], id: rid, title: title });
				return;
			}
			source_note = dl.cached ? 'cached' : 'downloaded';
		} else {
			let cached_srs = RS_DIR + '/' + tag + '.srs';
			if (!is_real_srs(cached_srs, tag)) {
				emit({ ok: false, error: 'file_not_found', detail: 'compiled Geo ruleset is unavailable', source_url: source_url, id: rid, title: title });
				return;
			}
			srs_path = cached_srs;
		}
	}

	let st = { total: 0, matched: 0, truncated: false, counts: {}, items: [] };
	let parsed_stream = false;
	if (!rs_json && srs_path) {
		let sb = find_singbox();
		if (!sb) {
			emit({ ok: false, error: 'singbox_missing', detail: 'sing-box executable not found', source_url: source_url, id: rid, title: title });
			return;
		}
		let tmp_free_kb = free_kb_for_dir(RS_DIR);
		if (tmp_free_kb >= 0 && tmp_free_kb < 4096) {
			emit({ ok: false, error: 'decompile_failed', detail: 'Недостаточно памяти в /tmp (' + tmp_free_kb + ' КБ) для распаковки .srs', source_url: source_url, id: rid, title: title });
			return;
		}
		let tmp_json = RS_DIR + '/.preview_' + self_pid() + '_' + time() + '.json';
		let res = run_cmd_capture(sh_quote(sb) + ' rule-set decompile --output ' + sh_quote(tmp_json) + ' ' + sh_quote(srs_path) + ' 2>&1');
		if (res.rc != 0 || !fs.access(tmp_json, 'r')) {
			try { fs.unlink(tmp_json); } catch (e) {}
			emit({ ok: false, error: 'decompile_failed', detail: trim(res.out || ''), source_url: source_url, id: rid, title: title });
			return;
		}
		let jst = null;
		try { jst = fs.stat(tmp_json); } catch (e) { jst = null; }
		if (jst && jst.size > 262144) {
			parsed_stream = collect_ruleset_entries_stream(tmp_json, q_lc, lim, st);
			if (parsed_stream && st.total == 0 && jst.size <= 4194304) {
				let fallback_json = read_json_file(tmp_json);
				if (type(fallback_json) == 'object') {
					rs_json = fallback_json;
					parsed_stream = false;
				}
			}
			try { fs.unlink(tmp_json); } catch (e) {}
			if (parsed_stream == false && !rs_json) {
				emit({ ok: false, error: 'parse_failed', detail: 'failed to stream decompiled ruleset JSON', source_url: source_url, id: rid, title: title });
				return;
			}
		} else {
			rs_json = read_json_file(tmp_json);
			try { fs.unlink(tmp_json); } catch (e) {}
		}
	}
	if (!parsed_stream) {
		if (type(rs_json) != 'object') {
			emit({ ok: false, error: 'parse_failed', detail: 'invalid ruleset JSON', source_url: source_url, id: rid, title: title });
			return;
		}
		collect_ruleset_entries(rs_json.rules || [], q_lc, lim, st);
	}
	let file_status = ruleset_status_for(tag, custom, persist_rs, usage, active, managed_pid() > 0);
	if (source_url == '')
		source_url = read_ruleset_meta(tag, persist_rs).url || '';
	emit({
		ok: true,
		id: rid,
		kind: rk,
		title: title,
		desc: desc,
		source: source_note,
		total: st.total,
		matched: st.matched,
		truncated: st.truncated,
		limit: lim,
		query: query_s || '',
		counts: st.counts,
		items: st.items,
		storage: file_status.storage,
		size: file_status.size,
		mtime: file_status.mtime,
		active_in_config: active[tag] == true,
		used_in_sections: file_status.used_in_sections,
		source_url: source_url
	});
}

function url_encode_simple(s) {
	let out = '';
	for (let i = 0; i < length(s); i++) {
		let ch = substr(s, i, 1);
		if (match(ch, /^[A-Za-z0-9._~-]$/))
			out += ch;
		else
			out += sprintf('%%%02X', ord(s, i));
	}
	return out;
}

function test_iface_dev(id, tag, dev, m) {
	if (!match(dev, /^[A-Za-z0-9_.@-]{1,15}$/)) {
		emit({ ok: true, id: id, tag: tag || dev, mode: m, delay_ms: 0, reachable: false, error: 'invalid_interface' });
		return;
	}
	let exists = fs.access('/sys/class/net/' + dev, 'r') == true;
	let flags_s = read_trimmed('/sys/class/net/' + dev + '/flags') || '0';
	let is_up = exists && ((int(flags_s, 16) & 1) != 0);
	if (!is_up) {
		emit({ ok: true, id: id, tag: tag || dev, mode: m, delay_ms: 0, reachable: false, interface_up: false, error: exists ? 'interface_down' : 'interface_missing' });
		return;
	}
	let curl_if = find_bin(['/usr/bin/curl']);
	if (curl_if) {
		let t_out = trim(run_cmd(sh_quote(curl_if) + ' --interface ' + sh_quote(dev) + ' -sS --connect-timeout 3 --max-time 4 -o /dev/null -w "%{time_connect}" https://www.gstatic.com/generate_204 2>/dev/null') || '');
		let tm = match(t_out, /^([0-9]+)\.([0-9]+)/);
		if (tm) {
			let ms = int(tm[1]) * 1000 + int(substr(tm[2] + '000', 0, 3));
			if (ms > 0) {
				emit({ ok: true, id: id, tag: tag || dev, mode: m, delay_ms: ms, reachable: true, interface_up: true, source: 'iface_curl' });
				return;
			}
		}
	}
	emit({ ok: true, id: id, tag: tag || dev, mode: m, delay_ms: 0, reachable: false, interface_up: true, error: 'timeout' });
}

function extract_host_port_token(raw) {
	if (type(raw) != 'string')
		return { host: '', port: 0 };
	let s = trim(raw);
	if (s == '')
		return { host: '', port: 0 };
	let def_port = 0;
	let sm = match(s, /^([A-Za-z][A-Za-z0-9+.-]*):\/\/(.*)$/);
	if (sm) {
		let sch = lc(sm[1]);
		if (sch == 'https' || sch == 'h3' || sch == 'quic' || sch == 'tls' ||
			sch == 'masque' || sch == 'anytls' || sch == 'trusttunnel')
			def_port = 443;
		else if (sch == 'http')
			def_port = 80;
		s = sm[2];
		let cut = length(s);
		for (let i = 0; i < length(s); i++) {
			let ch = substr(s, i, 1);
			if (ch == '/' || ch == '?' || ch == '#') {
				cut = i;
				break;
			}
		}
		s = substr(s, 0, cut);
		let at = rindex(s, '@');
		if (at >= 0)
			s = substr(s, at + 1);
	}
	if (s == '' || index(s, '/') >= 0)
		return { host: '', port: 0 };
	if (substr(s, 0, 1) == '[') {
		let rb = index(s, ']');
		if (rb <= 1)
			return { host: '', port: 0 };
		let host = substr(s, 1, rb - 1);
		let port = def_port;
		if (substr(s, rb + 1, 1) == ':') {
			let ps = substr(s, rb + 2);
			if (match(ps, /^[0-9]{1,5}$/)) {
				let p = int(ps);
				if (p >= 1 && p <= 65535)
					port = p;
			}
		}
		return { host: host, port: port };
	}
	let c1 = index(s, ':');
	let c2 = rindex(s, ':');
	if (c1 >= 0 && c1 != c2)
		return { host: s, port: def_port };
	if (c1 > 0) {
		let host = substr(s, 0, c1);
		let ps = substr(s, c1 + 1);
		let port = def_port;
		if (match(ps, /^[0-9]{1,5}$/)) {
			let p = int(ps);
			if (p >= 1 && p <= 65535)
				port = p;
		}
		return { host: host, port: port };
	}
	return { host: s, port: def_port };
}

function extract_raw_json_endpoint(raw_json) {
	let res = { server: '', port: 0, type: '' };
	let obj = null;
	if (type(raw_json) == 'object') {
		obj = raw_json;
	} else if (type(raw_json) == 'string' && trim(raw_json) != '') {
		try { obj = json(trim(raw_json)); } catch (e) { obj = null; }
	}
	if (type(obj) != 'object')
		return res;

	let take_obj = function(o, allow_address) {
		if (type(o) != 'object')
			return;
		if (res.type == '' && type(o.type) == 'string' && trim(o.type) != '')
			res.type = lc(trim(o.type));
		if (res.server == '') {
			let srv = '';
			if (type(o.server) == 'string' && trim(o.server) != '')
				srv = o.server;
			else if (type(o.host) == 'string' && trim(o.host) != '')
				srv = o.host;
			else if (allow_address && type(o.address) == 'string' && trim(o.address) != '' && index(o.address, '/') < 0)
				srv = o.address;
			if (srv != '') {
				let hp = extract_host_port_token(srv);
				if (hp.host != '') {
					res.server = hp.host;
					if (res.port <= 0 && hp.port > 0)
						res.port = hp.port;
				}
			}
		}
		if (res.port <= 0) {
			let p = int(o.server_port || o.port || 0);
			if (p > 0 && p <= 65535)
				res.port = p;
		}
		if ((res.server == '' || res.port <= 0) && o.endpoint != null) {
			if (type(o.endpoint) == 'string') {
				let hp = extract_host_port_token(o.endpoint);
				if (res.server == '' && hp.host != '')
					res.server = hp.host;
				if (res.port <= 0 && hp.port > 0)
					res.port = hp.port;
			} else if (type(o.endpoint) == 'object') {
				let ep = o.endpoint;
				let esrv = '';
				if (type(ep.server) == 'string' && trim(ep.server) != '')
					esrv = ep.server;
				else if (type(ep.host) == 'string' && trim(ep.host) != '')
					esrv = ep.host;
				else if (type(ep.address) == 'string' && trim(ep.address) != '' && index(ep.address, '/') < 0)
					esrv = ep.address;
				if (esrv != '') {
					let hp = extract_host_port_token(esrv);
					if (res.server == '' && hp.host != '')
						res.server = hp.host;
					if (res.port <= 0 && hp.port > 0)
						res.port = hp.port;
				}
				if (res.port <= 0) {
					let ep_p = int(ep.server_port || ep.port || 0);
					if (ep_p > 0 && ep_p <= 65535)
						res.port = ep_p;
				}
			}
		}
		if ((res.server == '' || res.port <= 0) && type(o.uri) == 'string' && trim(o.uri) != '') {
			let pr = parse_proxy_uri(o.uri);
			if (pr && pr.ok && type(pr.outbound) == 'object') {
				if (res.server == '' && pr.outbound.server)
					res.server = '' + pr.outbound.server;
				if (res.port <= 0 && pr.outbound.server_port)
					res.port = int(pr.outbound.server_port);
				if (res.type == '' && pr.outbound.type)
					res.type = lc('' + pr.outbound.type);
			}
			if (res.server == '' || res.port <= 0) {
				let hp = extract_host_port_token(o.uri);
				if (res.server == '' && hp.host != '')
					res.server = hp.host;
				if (res.port <= 0 && hp.port > 0)
					res.port = hp.port;
			}
		}
		if ((res.server == '' || res.port <= 0) && type(o.url) == 'string' && trim(o.url) != '') {
			let hp = extract_host_port_token(o.url);
			if (res.server == '' && hp.host != '')
				res.server = hp.host;
			if (res.port <= 0 && hp.port > 0)
				res.port = hp.port;
		}
	};

	take_obj(obj, type(obj.peers) != 'array');

	if ((res.server == '' || res.port <= 0) && type(obj.peers) == 'array') {
		for (let i = 0; i < length(obj.peers) && (res.server == '' || res.port <= 0); i++) {
			if (type(obj.peers[i]) == 'object')
				take_obj(obj.peers[i], true);
		}
	}
	if ((res.server == '' || res.port <= 0) && type(obj.endpoints) == 'array') {
		for (let i = 0; i < length(obj.endpoints) && (res.server == '' || res.port <= 0); i++) {
			let ep = obj.endpoints[i];
			if (type(ep) == 'string') {
				let hp = extract_host_port_token(ep);
				if (res.server == '' && hp.host != '')
					res.server = hp.host;
				if (res.port <= 0 && hp.port > 0)
					res.port = hp.port;
			} else if (type(ep) == 'object') {
				take_obj(ep, type(ep.peers) != 'array');
				if ((res.server == '' || res.port <= 0) && type(ep.peers) == 'array') {
					for (let k = 0; k < length(ep.peers) && (res.server == '' || res.port <= 0); k++)
						take_obj(ep.peers[k], true);
				}
			}
		}
	}
	if ((res.server == '' || res.port <= 0) && type(obj.outbounds) == 'array') {
		for (let i = 0; i < length(obj.outbounds) && (res.server == '' || res.port <= 0); i++)
			take_obj(obj.outbounds[i], type(obj.outbounds[i]) == 'object' && type(obj.outbounds[i].peers) != 'array');
	}
	return res;
}

function cmd_test_outbound(id, mode) {
	let m = (mode == 'http' || mode == 'real') ? mode : 'tcp';
	if (!id || id == '') {
		emit({ ok: false, error: 'id_required' });
		return;
	}
	if (id == 'direct' || id == 'block' || id == 'blocked') {
		emit({ ok: true, id: id, mode: m, skipped: true, delay_ms: 0, reachable: true });
		return;
	}
	if (substr(id, 0, 6) == 'iface:') {
		let dev = substr(id, 6);
		test_iface_dev(id, dev, dev, m);
		return;
	}
	let cfg = get_raw_config();
	let g = cfg.global || {};
	let ob = null;
	let tag = id;
	let ob_type = '';
	let server = '';
	let port = 0;
	let sm = match(id, /^subnode:([A-Za-z0-9_]{1,48}):([0-9]{1,4})$/);
	if (sm) {
		let snodes = read_json_file(sub_nodes_path(sm[1]));
		let idx = int(sm[2]);
		if (type(snodes) == 'array' && idx >= 0 && idx < length(snodes) && type(snodes[idx]) == 'object') {
			let sn = snodes[idx];
			tag = sn.tag || id;
			ob_type = sn.type || '';
			server = sn.server || '';
			port = int(sn.server_port || sn.port || 0);
			if (server == '' || port <= 0) {
				let rj = extract_raw_json_endpoint((sn.raw_json != null && sn.raw_json != '') ? sn.raw_json : sn);
				if (server == '' && rj.server != '')
					server = rj.server;
				if (port <= 0 && rj.port > 0)
					port = rj.port;
				if ((ob_type == '' || ob_type == 'raw_json' || ob_type == 'raw') && rj.type != '')
					ob_type = rj.type;
			}
		}
	} else {
		for (let i = 0; i < length(cfg.outbounds); i++) {
			if (cfg.outbounds[i].id == id || cfg.outbounds[i].name == id) {
				ob = cfg.outbounds[i];
				break;
			}
		}
		tag = ob ? (ob.name || ob.id) : id;
		ob_type = ob ? (ob.type || '') : '';
		if (ob && (ob_type == 'interface' || (ob.bind_interface && ob.bind_interface != ''))) {
			test_iface_dev(id, tag, ob.bind_interface || ob.server || '', m);
			return;
		}
		server = ob ? (ob.server || '') : '';
		port = ob && ob.port ? int(ob.port) : 0;
		if (ob && ob.raw_json != null && ob.raw_json != '' && (server == '' || port <= 0)) {
			let rj = extract_raw_json_endpoint(ob.raw_json);
			if (server == '' && rj.server != '')
				server = rj.server;
			if (port <= 0 && rj.port > 0)
				port = rj.port;
			if ((ob_type == '' || ob_type == 'raw_json' || ob_type == 'raw') && rj.type != '')
				ob_type = rj.type;
		}
		if (ob && ob.raw_uri && ob.raw_uri != '' && (server == '' || port <= 0)) {
			let raw_u = trim('' + ob.raw_uri);
			if (substr(raw_u, 0, 1) == '{') {
				let rj = extract_raw_json_endpoint(raw_u);
				if (server == '' && rj.server != '')
					server = rj.server;
				if (port <= 0 && rj.port > 0)
					port = rj.port;
				if ((ob_type == '' || ob_type == 'raw_json' || ob_type == 'raw') && rj.type != '')
					ob_type = rj.type;
			} else {
				let pr = parse_proxy_uri(raw_u);
				if (pr.ok && type(pr.outbound) == 'object') {
					if (server == '' && pr.outbound.server)
						server = '' + pr.outbound.server;
					if (port <= 0 && pr.outbound.server_port)
						port = int(pr.outbound.server_port);
					if (ob_type == '' && pr.outbound.type)
						ob_type = '' + pr.outbound.type;
				}
			}
		}
	}
	let curl = find_bin(['/usr/bin/curl']);
	// Try Clash API real/http delay when requested or for selector/urltest groups
	if ((m == 'http' || m == 'real' || ob_type == 'selector' || ob_type == 'urltest') && curl) {
		let listen = g.clash_api_listen || '127.0.0.1:9090';
		let secret = g.clash_api_secret || '';
		let hdr = secret != '' ? (' -H ' + sh_quote('Authorization: Bearer ' + secret)) : '';
		let api_url = 'http://' + listen + '/proxies/' + url_encode_simple(tag) + '/delay?timeout=4000&url=https%3A%2F%2Fwww.gstatic.com%2Fgenerate_204';
		let resp = run_cmd(sh_quote(curl) + ' -sS --max-time 5' + hdr + ' ' + sh_quote(api_url) + ' 2>/dev/null');
		if (resp) {
			let j = null;
			try { j = json(trim(resp)); } catch (e) { j = null; }
			if (type(j) == 'object' && j.delay != null && int(j.delay) > 0) {
				emit({ ok: true, id: id, tag: tag, mode: m, delay_ms: int(j.delay), reachable: true, source: 'clash_api' });
				return;
			}
		}
	}
	if (server == '') {
		emit({ ok: true, id: id, tag: tag, mode: m, delay_ms: 0, reachable: false, error: 'no_server_or_api_offline' });
		return;
	}
	// UDP-native protocols: use ICMP ping RTT when Clash API is offline
	if (ob_type == 'wireguard' || ob_type == 'amneziawg' || ob_type == 'warp' || ob_type == 'hysteria2' || ob_type == 'tuic' || ob_type == 'masque') {
		let pout = run_cmd('ping -c 1 -W 2 ' + sh_quote(server) + ' 2>/dev/null') || '';
		let pm = match(pout, /time=([0-9]+(?:\.[0-9]+)?)/);
		if (pm) {
			let ms = int(pm[1]);
			if (ms < 1) ms = 1;
			emit({ ok: true, id: id, tag: tag, mode: m, delay_ms: ms, reachable: true, source: 'icmp_fallback' });
			return;
		}
	}
	if (curl && port > 0) {
		let host_url = (index(server, ':') >= 0 && substr(server, 0, 1) != '[') ? ('[' + server + ']') : server;
		let t_out = trim(run_cmd(sh_quote(curl) + ' -sS --connect-timeout 3 --max-time 4 -o /dev/null -w "%{time_connect}" ' + sh_quote('http://' + host_url + ':' + port + '/') + ' 2>/dev/null') || '');
		let tm = match(t_out, /^([0-9]+)\.([0-9]+)/);
		if (tm) {
			let sec = int(tm[1]);
			let frac = substr(tm[2] + '000', 0, 3);
			let ms = sec * 1000 + int(frac);
			if (ms > 0) {
				emit({ ok: true, id: id, tag: tag, mode: m, delay_ms: ms, reachable: true, source: 'tcp_connect' });
				return;
			}
		}
	}
	emit({ ok: true, id: id, tag: tag, mode: m, delay_ms: 0, reachable: false, error: 'timeout' });
}

function rt_domain_matches(target, list) {
	let t = lc(trim('' + (target || '')));
	t = replace(t, /рф$/g, 'xn--p1ai');
	while (length(t) > 0 && substr(t, length(t) - 1) == '.')
		t = substr(t, 0, length(t) - 1);
	if (t == '' || is_valid_ip(t))
		return null;
	for (let i = 0; i < length(list); i++) {
		let d = normalize_domain_token('' + list[i]);
		if (!d)
			continue;
		if (substr(d, 0, 5) == 'full:') {
			let fv = substr(d, 5);
			if (t == fv)
				return 'DOMAIN full:' + fv;
		} else if (substr(d, 0, 8) == 'keyword:') {
			let kv = substr(d, 8);
			if (kv != '' && index(t, kv) >= 0)
				return 'DOMAIN keyword:' + kv;
		} else if (substr(d, 0, 1) == '.') {
			if (length(t) > length(d) && substr(t, length(t) - length(d)) == d)
				return 'ZONE ' + d;
		} else {
			if (t == d || (length(t) > length(d) && substr(t, length(t) - length(d) - 1) == ('.' + d)))
				return 'DOMAIN ' + d;
		}
	}
	return null;
}

function rt_ipv4_in_cidr(ip, cidr) {
	let slash = index(cidr, '/');
	if (slash < 0)
		return ip == cidr;
	let net = substr(cidr, 0, slash);
	let pref = substr(cidr, slash + 1);
	if (!is_valid_ipv4(ip) || !is_valid_ipv4(net) || !match(pref, /^[0-9]{1,2}$/))
		return false;
	let bits = int(pref);
	if (bits > 32)
		return false;
	let a = split(ip, '.');
	let n = split(net, '.');
	let masks = [0, 128, 192, 224, 240, 248, 252, 254];
	for (let i = 0; i < 4; i++) {
		let rem = bits - i * 8;
		let mask = rem >= 8 ? 255 : (rem <= 0 ? 0 : masks[rem]);
		if ((int(a[i]) & mask) != (int(n[i]) & mask))
			return false;
	}
	return true;
}

function rt_ip_matches(target, list) {
	let t = trim('' + (target || ''));
	if (!is_valid_ip(t))
		return null;
	for (let i = 0; i < length(list); i++) {
		let c = trim('' + list[i]);
		if (c == '')
			continue;
		if (t == c || (is_valid_ipv4(t) && rt_ipv4_in_cidr(t, c)))
			return 'IP ' + c;
	}
	return null;
}

function rt_port_matches(port_num, spec_list) {
	if (!port_num || port_num <= 0)
		return null;
	let r = normalize_ports_spec(spec_list);
	for (let i = 0; i < length(r.ports); i++) {
		if (r.ports[i] == port_num)
			return 'PORT ' + port_num;
	}
	for (let i = 0; i < length(r.port_ranges); i++) {
		let p = split(r.port_ranges[i], ':');
		if (length(p) == 2 && port_num >= int(p[0]) && port_num <= int(p[1]))
			return 'PORT ' + p[0] + '-' + p[1];
	}
	return null;
}

function rt_geo_match(cfg, tok, default_kind, target) {
	let gt = parse_geo_token(tok, default_kind);
	if (!gt || !fs.access(OBSERVATORY_D, 'x'))
		return false;
	let path = resolve_geo_file_path(cfg, gt.file);
	if (!path || !fs.access(path, 'r'))
		return false;
	let out = run_cmd(sh_quote(OBSERVATORY_D) + ' --geo-kind ' + sh_quote(gt.kind) + ' --geo-match ' + sh_quote(path) + ' ' + sh_quote(gt.tag) + ' ' + sh_quote(target) + ' 2>/dev/null');
	if (!out)
		return false;
	let j = null;
	try { j = json(trim(out)); } catch (e) { j = null; }
	return type(j) == 'object' && j.ok == true && j.matched == true;
}

function rt_outbound_meta(cfg, ref) {
	if (ref == 'block' || ref == 'blocked')
		return { outbound: 'blocked', name: 'blocked', action: 'reject', is_balancer: false };
	if (ref == null || ref == '' || ref == 'direct')
		return { outbound: 'direct', name: 'direct', action: 'direct', is_balancer: false };
	if (substr(ref, 0, 6) == 'iface:') {
		let dev = substr(ref, 6);
		return { outbound: ref, name: dev + ' (VPN)', action: 'route', is_balancer: false };
	}
	let sm = match(ref, /^subnode:([A-Za-z0-9_]{1,48}):([0-9]{1,4})$/);
	if (sm) {
		let snodes = read_json_file(sub_nodes_path(sm[1]));
		let idx = int(sm[2]);
		let nm = ref;
		if (type(snodes) == 'array' && idx >= 0 && idx < length(snodes) && type(snodes[idx]) == 'object' && snodes[idx].tag)
			nm = snodes[idx].tag;
		return { outbound: ref, name: nm, action: 'route', is_balancer: false };
	}
	for (let i = 0; i < length(cfg.outbounds); i++) {
		let o = cfg.outbounds[i];
		if (o.id == ref || o.name == ref) {
			let is_bal = (o.type == 'selector' || o.type == 'urltest');
			let act = (o.type == 'block') ? 'reject' : ((o.type == 'direct') ? 'direct' : 'route');
			let lbl = o.name || o.id;
			if (o.type == 'interface' && (o.bind_interface || o.server))
				lbl = lbl + ' [' + (o.bind_interface || o.server) + ']';
			return { outbound: o.id, name: lbl, action: act, is_balancer: is_bal };
		}
	}
	for (let i = 0; i < length(cfg.subscriptions); i++) {
		let s = cfg.subscriptions[i];
		if (s.id == ref || s.name == ref)
			return { outbound: s.id, name: s.name || s.id, action: 'route', is_balancer: true };
	}
	return { outbound: ref, name: ref, action: 'route', is_balancer: false };
}

function cmd_test_route(args) {
	let target = trim('' + (args[0] || ''));
	let port = int(args[1] || 443);
	let network = lc(trim('' + (args[2] || 'tcp')));
	let source_ip = trim('' + (args[3] || ''));
	let protocol = lc(trim('' + (args[4] || '')));
	if (target == '') {
		emit({ ok: false, error: 'target_required' });
		return;
	}
	if (network != 'tcp' && network != 'udp')
		network = 'tcp';
	let cfg = get_raw_config();
	let g = cfg.global || {};
	let is_ip = is_valid_ip(target);
	let evaluated = 0;

	// 1. Safety guard for private/multicast IPs
	let priv_list = ['10.0.0.0/8', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.168.0.0/16', '224.0.0.0/4'];
	if (is_ip && rt_ip_matches(target, priv_list)) {
		emit({
			ok: true, target: target, port: port, network: network, source_ip: source_ip, protocol: protocol,
			matched: true, rule_index: 0, rule_id: 'safety_private', rule_name: 'Private / LAN Guard',
			matched_by: 'IP private/LAN', outbound: 'direct', outbound_name: 'direct', is_balancer: false, action: 'direct', evaluated_rules: 1
		});
		return;
	}

	// 2. Client policies
	if (source_ip != '') {
		for (let i = 0; i < length(cfg.client_policies); i++) {
			let cp = cfg.client_policies[i];
			if (!cp.mode || cp.mode == 'default')
				continue;
			evaluated++;
			if (rt_ip_matches(source_ip, [cp.target])) {
				let meta = null;
				if (cp.mode == 'direct') {
					meta = rt_outbound_meta(cfg, 'direct');
				} else if (cp.mode == 'block') {
					meta = rt_outbound_meta(cfg, 'block');
				} else if (cp.mode == 'outbound' || cp.mode == 'proxy') {
					meta = rt_outbound_meta(cfg, (cp.outbound_ref && cp.outbound_ref != '') ? cp.outbound_ref : cp.section_id);
				} else if (cp.mode == 'section') {
					let sec_ref = cp.section_id;
					for (let k = 0; k < length(cfg.sections); k++) {
						if (cfg.sections[k].id == cp.section_id) {
							sec_ref = (cfg.sections[k].balancer_ref && cfg.sections[k].balancer_ref != '') ? cfg.sections[k].balancer_ref : cfg.sections[k].outbound_ref;
							break;
						}
					}
					meta = rt_outbound_meta(cfg, sec_ref);
				} else {
					meta = rt_outbound_meta(cfg, 'direct');
				}
				emit({
					ok: true, target: target, port: port, network: network, source_ip: source_ip, protocol: protocol,
					matched: true, rule_index: 0, rule_id: cp.id, rule_name: cp.comment || ('Политика клиента ' + cp.target),
					matched_by: 'SOURCE ' + cp.target, outbound: meta.outbound, outbound_name: meta.name,
					is_balancer: meta.is_balancer, action: meta.action, evaluated_rules: evaluated
				});
				return;
			}
		}
	}

	// 3. Legacy port_rules
	let prs = sort(filter(cfg.port_rules, function(r) { return r.enabled != '0'; }), function(a, b) {
		return int(a.priority || 100) - int(b.priority || 100);
	});
	for (let i = 0; i < length(prs); i++) {
		let r = prs[i];
		evaluated++;
		if (r.proto == 'tcp' && network != 'tcp') continue;
		if (r.proto == 'udp' && network != 'udp') continue;
		let cl = as_list(r.clients);
		if (length(cl) > 0 && (source_ip == '' || !rt_ip_matches(source_ip, cl))) continue;
		let dc = as_list(r.dst_cidrs);
		if (length(dc) > 0 && (!is_ip || !rt_ip_matches(target, dc))) continue;
		let pm = rt_port_matches(port, r.ports);
		if (!pm) continue;
		let meta = (r.action == 'direct') ? rt_outbound_meta(cfg, 'direct')
			: ((r.action == 'reject') ? rt_outbound_meta(cfg, 'block') : rt_outbound_meta(cfg, r.outbound_ref));
		emit({
			ok: true, target: target, port: port, network: network, source_ip: source_ip, protocol: protocol,
			matched: true, rule_index: i + 1, rule_id: r.id, rule_name: r.name || r.id,
			matched_by: pm + ' (' + uc(network) + ')', outbound: meta.outbound, outbound_name: meta.name,
			is_balancer: meta.is_balancer, action: meta.action, evaluated_rules: evaluated
		});
		return;
	}

	// 4. Direct domains quick list
	let dd = normalize_domains_list(as_list(g.direct_domains));
	if (!is_ip && length(dd) > 0) {
		evaluated++;
		let dm = rt_domain_matches(target, dd);
		if (dm) {
			emit({
				ok: true, target: target, port: port, network: network, source_ip: source_ip, protocol: protocol,
				matched: true, rule_index: 0, rule_id: 'direct_domains', rule_name: 'Исключения Direct',
				matched_by: dm, outbound: 'direct', outbound_name: 'direct', is_balancer: false, action: 'direct', evaluated_rules: evaluated
			});
			return;
		}
	}

	// 5. Ordered routing rules (sections)
	let secs = sort(filter(cfg.sections, function(s) { return s.enabled != '0'; }), function(a, b) {
		let pa = int(a.priority || 100);
		let pb = int(b.priority || 100);
		if (pa != pb) return pa - pb;
		return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
	});
	for (let i = 0; i < length(secs); i++) {
		let s = secs[i];
		evaluated++;
		// Exclusions first
		let ex_dom = normalize_domains_list(as_list(s.exclude_domains));
		if (!is_ip && length(ex_dom) > 0 && rt_domain_matches(target, ex_dom)) {
			emit({
				ok: true, target: target, port: port, network: network, source_ip: source_ip, protocol: protocol,
				matched: true, rule_index: i + 1, rule_id: s.id, rule_name: (s.name || s.id) + ' (исключение)',
				matched_by: 'EXCLUDE DOMAIN', outbound: 'direct', outbound_name: 'direct', is_balancer: false, action: 'direct', evaluated_rules: evaluated
			});
			return;
		}
		let ex_sub = as_list(s.exclude_subnets);
		if (is_ip && length(ex_sub) > 0 && rt_ip_matches(target, ex_sub)) {
			emit({
				ok: true, target: target, port: port, network: network, source_ip: source_ip, protocol: protocol,
				matched: true, rule_index: i + 1, rule_id: s.id, rule_name: (s.name || s.id) + ' (исключение)',
				matched_by: 'EXCLUDE IP', outbound: 'direct', outbound_name: 'direct', is_balancer: false, action: 'direct', evaluated_rules: evaluated
			});
			return;
		}
		let ex_cl = as_list(s.exclude_clients);
		if (source_ip != '' && length(ex_cl) > 0 && rt_ip_matches(source_ip, ex_cl))
			continue;

		// Scope checks
		if ((s.network == 'tcp' && network != 'tcp') || (s.network == 'udp' && network != 'udp'))
			continue;
		let protos = as_list(s.protocols);
		if (length(protos) > 0) {
			let p_ok = false;
			for (let k = 0; k < length(protos); k++) {
				if (lc(protos[k]) == protocol) {
					p_ok = true;
					break;
				}
			}
			if (!p_ok)
				continue;
		}
		let src_ips = as_list(s.source_ips);
		if (length(src_ips) > 0 && (source_ip == '' || !rt_ip_matches(source_ip, src_ips)))
			continue;

		let target_ref = (s.balancer_ref && s.balancer_ref != '') ? s.balancer_ref : s.outbound_ref;
		let meta = rt_outbound_meta(cfg, target_ref);
		let matched_by = null;

		let has_dest = (length(as_list(s.domains)) > 0 || length(as_list(s.subnets)) > 0 ||
			length(as_list(s.ports)) > 0 || length(as_list(s.geo_domains)) > 0 ||
			length(as_list(s.geo_ips)) > 0 || length(as_list(s.rulesets)) > 0 ||
			length(as_list(s.custom_rulesets)) > 0);

		if (!matched_by && !is_ip)
			matched_by = rt_domain_matches(target, as_list(s.domains));
		if (!matched_by && is_ip)
			matched_by = rt_ip_matches(target, as_list(s.subnets));
		if (!matched_by && length(as_list(s.ports)) > 0) {
			if (!s.port_proto || s.port_proto == 'both' || s.port_proto == network)
				matched_by = rt_port_matches(port, s.ports);
		}
		if (!matched_by && !is_ip) {
			let gdoms = as_list(s.geo_domains);
			for (let k = 0; k < length(gdoms); k++) {
				if (rt_geo_match(cfg, gdoms[k], 'geosite', target)) {
					matched_by = 'DOMAIN ' + gdoms[k];
					break;
				}
			}
		}
		if (!matched_by && is_ip) {
			let gips = as_list(s.geo_ips);
			for (let k = 0; k < length(gips); k++) {
				if (rt_geo_match(cfg, gips[k], 'geoip', target)) {
					matched_by = 'IP ' + gips[k];
					break;
				}
			}
		}
		if (!matched_by && !has_dest) {
			if (length(protos) > 0)
				matched_by = 'PROTOCOL ' + protocol;
			else if (length(src_ips) > 0)
				matched_by = 'SOURCE ' + source_ip;
			else if (s.network == 'tcp' || s.network == 'udp' || s.network == 'tcp,udp')
				matched_by = 'L4 ' + uc(network);
		}
		if (matched_by) {
			emit({
				ok: true, target: target, port: port, network: network, source_ip: source_ip, protocol: protocol,
				matched: true, rule_index: i + 1, rule_id: s.id, rule_name: s.name || s.id,
				matched_by: matched_by, outbound: meta.outbound, outbound_name: meta.name,
				is_balancer: meta.is_balancer, action: meta.action, evaluated_rules: evaluated
			});
			return;
		}
	}

	// 6. Default RU direct fallback
	if (g.exclude_ru_default != '0' && !is_ip && rt_domain_matches(target, ['ru', 'su', 'xn--p1ai'])) {
		evaluated++;
		emit({
			ok: true, target: target, port: port, network: network, source_ip: source_ip, protocol: protocol,
			matched: true, rule_index: 0, rule_id: 'exclude_ru_default', rule_name: 'RU Direct по умолчанию',
			matched_by: 'SET ru_direct', outbound: 'direct', outbound_name: 'direct', is_balancer: false, action: 'direct', evaluated_rules: evaluated
		});
		return;
	}

	// 7. Final fallback
	emit({
		ok: true, target: target, port: port, network: network, source_ip: source_ip, protocol: protocol,
		matched: true, rule_index: 0, rule_id: 'final', rule_name: 'Правило по умолчанию (final)',
		matched_by: 'FINAL', outbound: 'direct', outbound_name: 'direct', is_balancer: false, action: 'direct', evaluated_rules: evaluated
	});
}

function do_test_dns_impl(proto_raw, servers_raw, on_progress) {
	let proto = lc(trim('' + (proto_raw || 'doh')));
	if (proto != 'dot' && proto != 'udp' && proto != 'h3' && proto != 'doq' && proto != 'tcp')
		proto = 'doh';
	let servers = [];
	for (let i = 0; i < length(servers_raw || []); i++) {
		let raw = trim('' + servers_raw[i]);
		if (raw != '' && length(raw) <= 256)
			push(servers, raw);
	}
	if (length(servers) == 0)
		return { ok: false, error: 'servers_required', results: [] };

	let curl = find_bin(['/usr/bin/curl']);
	let ufetch = find_bin(['/bin/uclient-fetch', '/usr/bin/uclient-fetch']);
	let bench_dir = RUN_DIR + '/dns_bench_' + self_pid() + '_' + time();
	ensure_dir(bench_dir);

	let results = [];
	for (let i = 0; i < length(servers); i++)
		push(results, { url: servers[i], ok: false, ms: 0, error: '' });

	let batch_size = 12;
	let total = length(servers);
	for (let start = 0; start < total; start += batch_size) {
		let end = start + batch_size;
		if (end > total) end = total;
		if (type(on_progress) == 'function') {
			let pct = total > 0 ? int((start * 95) / total) : 10;
			on_progress('Проверка DNS (' + start + '/' + total + ')...', pct, 'test-dns');
		}
		let cmds = [];
		for (let i = start; i < end; i++) {
			let raw = servers[i];
			let out_f = bench_dir + '/' + i + '.res';
			if (proto == 'doh' || proto == 'h3') {
				let url = replace(raw, /^h3:\/\//i, 'https://');
				if (!match(url, /^https?:\/\//))
					url = 'https://' + url;
				if (!match(url, /^https?:\/\/[^\/]+\/.+/))
					url = replace(url, /\/+$/, '') + '/dns-query';
				let sep = (index(url, '?') >= 0) ? '&' : '?';
				let probe_url = url + sep + 'dns=AAABAAABAAAAAAAAB2V4YW1wbGUDY29tAAABAAE';
				if (curl) {
					push(cmds, '(out=$(' + sh_quote(curl) + ' -sS --connect-timeout 2 --max-time 3 -H "accept: application/dns-message" -o /dev/null -w "%{http_code} %{time_total}" ' + sh_quote(probe_url) + ' 2>/dev/null); printf "%s\n" "$out" > ' + sh_quote(out_f) + ') &');
				} else if (ufetch) {
					push(cmds, '(t0=$(cut -d" " -f1 /proc/uptime 2>/dev/null || echo 0); ' + sh_quote(ufetch) + ' -q -T 3 -O /dev/null ' + sh_quote(probe_url) + ' >/dev/null 2>&1; rc=$?; t1=$(cut -d" " -f1 /proc/uptime 2>/dev/null || echo 0); printf "UF %s %s %s\n" "$rc" "$t0" "$t1" > ' + sh_quote(out_f) + ') &');
				} else {
					results[i].error = 'curl_missing';
				}
			} else if (proto == 'dot' || proto == 'tcp') {
				let host = replace(replace(raw, /^(tls|tcp):\/\//i, ''), /\/.*$/, '');
				let def_port = (proto == 'tcp') ? 53 : 853;
				let port = def_port;
				let col = rindex(host, ':');
				if (col > 0 && index(host, ']') < 0) {
					port = int(substr(host, col + 1)) || def_port;
					host = substr(host, 0, col);
				}
				let scheme = (proto == 'tcp') ? 'http://' : 'https://';
				if (curl) {
					push(cmds, '(out=$(' + sh_quote(curl) + ' -sS --connect-timeout 2 --max-time 2 -o /dev/null -w "%{time_appconnect} %{time_connect}" ' + sh_quote(scheme + host + ':' + port + '/') + ' 2>/dev/null); printf "%s\n" "$out" > ' + sh_quote(out_f) + ') &');
				} else {
					results[i].error = 'curl_missing';
				}
			} else if (proto == 'doq') {
				let host = replace(replace(raw, /^(quic|doq):\/\//i, ''), /\/.*$/, '');
				let col = rindex(host, ':');
				if (col > 0 && index(host, ']') < 0)
					host = substr(host, 0, col);
				// Probe host reachability via ICMP ping (DoQ uses UDP/853 QUIC)
				push(cmds, '(pout=$(ping -c 1 -W 2 ' + sh_quote(host) + ' 2>/dev/null); printf "PING %s\n" "$pout" > ' + sh_quote(out_f) + ') &');
			} else {
				let host = replace(raw, /^udp:\/\//i, '');
				let col = rindex(host, ':');
				if (col > 0 && index(host, ']') < 0)
					host = substr(host, 0, col);
				push(cmds, '(t0=$(cut -d" " -f1 /proc/uptime 2>/dev/null || echo 0); nslookup -timeout=2 example.com ' + sh_quote(host) + ' >/dev/null 2>&1 & p=$!; (sleep 3 >/dev/null 2>&1 && kill $p 2>/dev/null) >/dev/null 2>&1 & w=$!; wait $p 2>/dev/null; rc=$?; kill $w 2>/dev/null; t1=$(cut -d" " -f1 /proc/uptime 2>/dev/null || echo 0); printf "UDP %s %s %s\n" "$rc" "$t0" "$t1" > ' + sh_quote(out_f) + ') &');
			}
		}
		if (length(cmds) > 0) {
			run_cmd_status(join(' ', cmds) + ' wait');
		}
		let parse_sec_ms = function(s) {
			let m = match(trim('' + (s || '')), /^([0-9]+)\.([0-9]+)/);
			if (!m) return 0;
			return int(m[1]) * 1000 + int(substr(m[2] + '000', 0, 3));
		};
		for (let i = start; i < end; i++) {
			let item = results[i];
			if (item.error != '')
				continue;
			let out_f = bench_dir + '/' + i + '.res';
			let out = trim(read_trimmed(out_f) || '');
			if (proto == 'doh' || proto == 'h3') {
				let m = match(out, /^([0-9]{3}) ([0-9]+\.[0-9]+)/);
				if (m) {
					let code = int(m[1]);
					let ms = parse_sec_ms(m[2]);
					item.http_code = code;
					if (code == 200 || code == 204 || code == 400 || code == 415) {
						item.ok = true;
						item.ms = ms > 0 ? ms : 1;
					} else if (code == 0) {
						item.error = 'timeout';
					} else {
						item.error = 'http_' + code;
					}
				} else {
					let um = match(out, /^UF ([0-9]+) ([0-9.]+) ([0-9.]+)$/);
					if (um && int(um[1]) == 0) {
						let dt = parse_sec_ms(um[3]) - parse_sec_ms(um[2]);
						item.ok = true;
						item.ms = dt > 0 ? dt : 1;
					} else {
						item.error = 'timeout';
					}
				}
			} else if (proto == 'dot' || proto == 'tcp') {
				let m = match(out, /^([0-9]+\.[0-9]+) ([0-9]+\.[0-9]+)/);
				if (m) {
					let app_ms = parse_sec_ms(m[1]);
					let con_ms = parse_sec_ms(m[2]);
					let ms = (proto == 'dot' && app_ms > 0) ? app_ms : con_ms;
					if (ms > 0) {
						item.ok = true;
						item.ms = ms;
					} else {
						item.error = 'timeout';
					}
				} else {
					item.error = 'timeout';
				}
			} else if (proto == 'doq') {
				let pm = match(out, /time=([0-9]+(?:\.[0-9]+)?)/);
				if (pm) {
					let ms = int(pm[1]);
					item.ok = true;
					item.ms = ms > 0 ? ms : 1;
				} else {
					item.error = 'timeout';
				}
			} else {
				let um = match(out, /^UDP ([0-9]+) ([0-9.]+) ([0-9.]+)$/);
				if (um && int(um[1]) == 0) {
					let dt = parse_sec_ms(um[3]) - parse_sec_ms(um[2]);
					item.ok = true;
					item.ms = dt > 0 ? dt : 1;
				} else {
					item.error = 'timeout';
				}
			}
		}
	}
	run_cmd_status('rm -rf ' + sh_quote(bench_dir) + ' >/dev/null 2>&1');
	return { ok: true, protocol: proto, results: results };
}

function cmd_test_dns(args) {
	emit(do_test_dns_impl(args[0] || 'doh', slice(args, 1), null));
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
	panel_log('apply-net', 'start', 'info', 'Применение сетевых правил (маршруты, nftables, DNS)...', '');
	let cfg = get_raw_config();
	let g = cfg.global || {};
	if (g.mode != 'managed' || g.enabled != '1') {
		panel_log('apply-net', 'skip', 'info', 'Пропущено: прокси отключён или внешний режим', '');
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
		let logs = capture_singbox_crash_logs();
		panel_log('apply-net', 'error', 'error', 'Процесс sing-box не запустился', logs);
		emit({ ok: false, error: 'process_not_started', detail: logs, actions: actions });
		return;
	}
	if (!no_lock && !acquire_lock(10000)) {
		panel_log('apply-net', 'lock', 'error', 'Не удалось получить блокировку для apply-net', '');
		emit({ ok: false, error: 'lock busy', actions: actions });
		return;
	}
	try {
		cfg = get_raw_config();
		g = cfg.global || {};
		pid = managed_pid();
		if (g.mode != 'managed' || g.enabled != '1' || pid <= 0) {
			if (!no_lock) release_lock();
			panel_log('apply-net', 'error', 'error', 'Сервис не активен во время apply-net', '');
			emit({ ok: false, error: 'service_not_active', actions: actions });
			return;
		}
		if (!fs.access(RUN_DIR + '/net.json', 'r') || !fs.access(RUN_DIR + '/truba_proxy.nft', 'r')) {
			let built = do_compile(true, false, true, null, false, 'apply-net');
			if (built.ok) {
				swap_dir(STAGE_DIR, RUN_DIR);
				push(actions, 'compile: populated runtime artifacts');
			}
		}
		let net = read_json_file(RUN_DIR + '/net.json');
		if (!net) {
			if (!no_lock) release_lock();
			panel_log('apply-net', 'error', 'error', 'Отсутствует файл net.json', '');
			emit({ ok: false, error: 'net_metadata_missing', actions: actions });
			return;
		}
		let rt_res = apply_ip_routing(net, actions, 'apply-net');
		if (!rt_res.ok) {
			if (!no_lock) release_lock();
			emit({ ok: false, error: rt_res.error, detail: rt_res.detail || '', pid: pid, actions: actions });
			return;
		}
		let nft_res = apply_nft(RUN_DIR + '/truba_proxy.nft', actions, net, 'apply-net');
		if (g.skip_dnsmasq == '1' || net.skip_dnsmasq == true) {
			remove_dnsmasq_dropins(actions);
			push(actions, 'dnsmasq: skipped (skip_dnsmasq=1)');
		} else {
			apply_dnsmasq_dropin(RUN_DIR + '/truba_proxy_dns.conf', actions);
		}
		do_sync_cron(cfg, actions);
		if (!no_lock) release_lock();
		panel_log('apply-net', 'done', nft_res.ok ? 'ok' : 'error', nft_res.ok ? 'Сетевые правила успешно применены' : 'Ошибка применения nftables', nft_res.detail || '');
		emit({ ok: nft_res.ok, pid: pid, error: nft_res.ok ? null : nft_res.error, detail: nft_res.detail || '', actions: actions });
		return;
	} catch (e) {
		push(actions, 'error: ' + e);
		panel_log('apply-net', 'error', 'error', 'Исключение при выполнении apply-net', '' + e);
	}
	if (!no_lock) release_lock();
	emit({ ok: false, error: 'apply_net_exception', actions: actions });
}

function cmd_stop_net(args) {
	let actions = [];
	let no_lock = has_flag(args, '--no-lock');
	panel_log('stop-net', 'start', 'info', 'Очистка сетевых правил (nftables, ip rules, routes, dnsmasq)...', '');
	if (!no_lock && !acquire_lock(5000)) {
		panel_log('stop-net', 'lock', 'error', 'Не удалось получить блокировку для stop-net', '');
		emit({ ok: false, error: 'lock busy', actions: actions });
		return;
	}
	try { teardown_net(actions); } catch (e) { push(actions, 'error: ' + e); }
	if (!no_lock) release_lock();
	panel_log('stop-net', 'done', 'ok', 'Сетевые правила очищены', join('\n', actions));
	emit({ ok: true, actions: actions });
}

function update_all_flag(args, key, fallback) {
	if (type(args) != 'object' || args[key] == null || args[key] == '' || args[key] == 'null')
		return fallback;
	return args[key] == '1' || args[key] == 1 || args[key] == true;
}

function do_update_all(args, on_progress) {
	let cfg = get_raw_config();
	let g = cfg.global || {};
	let force = update_all_flag(args, 'force', false);
	if (g.auto_update_enabled == '0' && !force)
		return { ok: true, skipped: true, reason: 'auto_update_disabled' };
	let use_subs = update_all_flag(args, 'subs', g.auto_update_subs != '0');
	let use_geo = update_all_flag(args, 'geo', g.auto_update_geofiles != '0');
	let use_rulesets = update_all_flag(args, 'rulesets', g.auto_update_rulesets != '0');
	let subs_res = null;
	let geo_res = null;
	let rs_res = null;
	let ok = true;
	if (use_subs && length(cfg.subscriptions) > 0) {
		try { subs_res = do_update_subs('', !force); } catch (e) { subs_res = { ok: false, error: '' + e }; }
		if (subs_res && subs_res.ok == false) ok = false;
	}
	if (use_geo) {
		try { geo_res = do_update_geo('', !force, on_progress); } catch (e) { geo_res = { ok: false, error: '' + e }; }
		if (geo_res && geo_res.ok == false) ok = false;
	}
	if (use_rulesets) {
		try { rs_res = do_update_rulesets_impl('', on_progress); } catch (e) { rs_res = { ok: false, error: '' + e }; }
		if (rs_res && rs_res.ok == false) ok = false;
	}
	let result = {
		ok: ok,
		force: force,
		selection: { geo: use_geo, rulesets: use_rulesets, subs: use_subs },
		subscriptions: subs_res,
		geo: geo_res,
		rulesets: rs_res
	};
	if (g.mode == 'managed' && g.enabled == '1') {
		let apply_res = do_apply_impl(on_progress, 'apply');
		result.apply = apply_res;
		result.ok = result.ok && apply_res.ok == true;
	} else {
		result.skipped_apply = true;
	}
	return result;
}

function cmd_update_all(args) {
	let params = (type(args) == 'object') ? args : {};
	if (type(args) == 'array')
		params = { geo: args[0], rulesets: args[1], subs: args[2], force: args[3] };
	emit(do_update_all(params, null));
}

function do_restore_impl(on_progress, op_name) {
	let op = op_name || 'restore';
	let started_at = int(time());
	let my_pid = self_pid();
	let report = function(step, pct, stage) {
		let stg = stage || op;
		write_active_op(op, stg, step, pct, my_pid, started_at);
		if (type(on_progress) == 'function')
			on_progress(step, pct, stg);
	};
	let actions = [];
	panel_log(op, 'start', 'info', op == 'stop' ? 'Остановка прокси и восстановление прямого доступа...' : 'Аварийное восстановление прямого интернета...', '');
	report('Остановка сервиса truba_proxy...', 20, 'service-stop');
	// Stop the service first (outside the lock: init script may call stop-net which takes it).
	if (fs.access(INIT_SCRIPT, 'x')) {
		system([INIT_SCRIPT, 'stop']);
		push(actions, 'service: stopped truba_proxy');
		panel_log(op, 'service-stop', 'info', 'Сервис truba_proxy остановлен', '');
	}
	if (!acquire_lock(5000)) {
		panel_log(op, 'lock', 'error', 'Не удалось получить блокировку', '');
		clear_active_op();
		return { ok: false, error: 'lock busy', actions: actions };
	}
	try {
		report('Проверка и завершение процесса sing-box...', 45, 'process-kill');
		let pid = managed_pid();
		if (pid > 0) {
			system(['kill', '' + pid]);
			sleep_ms(500);
			if (fs.access('/proc/' + pid, 'r'))
				system(['kill', '-9', '' + pid]);
			push(actions, 'process: killed pid ' + pid);
			panel_log(op, 'process-kill', 'warn', 'Завершён оставшийся процесс sing-box (PID ' + pid + ')', '');
		}
		report('Удаление правил nftables, маршрутов и dnsmasq...', 75, 'teardown-net');
		teardown_net(actions);
		panel_log(op, 'done', 'ok', op == 'stop' ? 'Прокси остановлен, сеть возвращена в штатный режим' : 'Прямой доступ в интернет восстановлен', join('\n', actions));
	} catch (e) {
		push(actions, 'error: ' + e);
		panel_log(op, 'error', 'error', 'Ошибка при очистке сети', '' + e);
	}
	clear_active_op();
	release_lock();
	return { ok: true, actions: actions };
}

function do_stop_proxy_impl(on_progress) {
	if (type(on_progress) == 'function')
		on_progress('Отключение прокси в конфигурации UCI...', 10, 'uci-disable');
	panel_log('stop', 'uci-disable', 'info', 'Отключение truba_proxy.settings.enabled=0 в UCI...', '');
	try {
		let c = uci.cursor();
		let sec = (c.get('truba_proxy', 'settings') != null) ? 'settings' : 'global';
		c.set('truba_proxy', sec, 'enabled', '0');
		c.commit('truba_proxy');
	} catch (e) {
		panel_log('stop', 'uci-disable', 'warn', 'Не удалось обновить UCI enabled=0', '' + e);
	}
	return do_restore_impl(on_progress, 'stop');
}

function cmd_restore() {
	emit(do_restore_impl(null, 'restore'));
}

function cmd_stop_proxy() {
	emit(do_stop_proxy_impl(null));
}

// ---------- engine installation ----------

function is_allowed_engine(name) {
	if (type(name) != 'string')
		return false;
	for (let i = 0; i < length(ENGINE_ALLOWLIST); i++) {
		if (ENGINE_ALLOWLIST[i] == name)
			return true;
	}
	return false;
}

function write_engine_install_status(obj) {
	ensure_dir(RUN_DIR);
	let tmp = ENGINE_INSTALL_STATUS_PATH + '.tmp';
	try {
		fs.writefile(tmp, sprintf('%J\n', obj));
		fs.rename(tmp, ENGINE_INSTALL_STATUS_PATH);
	} catch (e) {}
}

function read_engine_install_status() {
	let st = read_json_file(ENGINE_INSTALL_STATUS_PATH);
	if (type(st) != 'object')
		return { ok: true, state: 'idle' };
	if (st.state == 'running') {
		let p = int(st.pid || 0);
		let age = time() - int(st.updated_at || st.started_at || 0);
		if ((p > 0 && !fs.access('/proc/' + p, 'r')) || (p == 0 && age > 30)) {
			st.state = 'error';
			st.ok = false;
			st.error = st.error || 'installer_exited_unexpectedly';
			st.step = 'Процесс установки завершился аварийно';
			st.updated_at = time();
			write_engine_install_status(st);
		}
	}
	return st;
}

function read_github_mirror_cfg() {
	let g = { github_mirror_mode: 'auto', github_mirror_custom: '' };
	try {
		let c = uci.cursor();
		let sec = (c.get('truba_proxy', 'settings') != null) ? 'settings' : 'global';
		let mode = c.get('truba_proxy', sec, 'github_mirror_mode');
		let cust = c.get('truba_proxy', sec, 'github_mirror_custom');
		if (type(mode) == 'string' && mode != '')
			g.github_mirror_mode = mode;
		if (type(cust) == 'string' && cust != '')
			g.github_mirror_custom = cust;
	} catch (e) {}
	return g;
}

function http_fetch_single_url(url, out_path, timeout_sec, extra_headers, retries) {
	let t = int(timeout_sec || 120);
	if (t < 3) t = 3;
	let ct = (t < 15) ? t : 15;
	let rnum = int(retries || 0);
	try { fs.unlink(out_path); } catch (e) {}
	let curl = find_bin(['/usr/bin/curl', '/bin/curl', '/opt/bin/curl']);
	if (curl) {
		let hdrs = '';
		if (type(extra_headers) == 'array') {
			for (let i = 0; i < length(extra_headers); i++) {
				if (type(extra_headers[i]) == 'string' && extra_headers[i] != '')
					hdrs += ' -H ' + sh_quote(extra_headers[i]);
			}
		}
		let retry_args = (rnum > 0) ? (' --retry ' + rnum + ' --retry-delay 1') : '';
		let common = ' -fsSL' + retry_args + ' --connect-timeout ' + ct + ' --max-time ' + t +
			' -A ' + sh_quote('truba-proxy/1.0') + hdrs + ' -o ' + sh_quote(out_path) + ' ' + sh_quote(url) + ' 2>&1';
		let res = run_cmd_capture(sh_quote(curl) + ' -4' + common);
		if (res.rc != 0) {
			try { fs.unlink(out_path); } catch (e) {}
			res = run_cmd_capture(sh_quote(curl) + common);
		}
		if (res.rc == 0) {
			let st = null;
			try { st = fs.stat(out_path); } catch (e) { st = null; }
			if (st && int(st.size || 0) > 0)
				return { ok: true, rc: 0, detail: '' };
		}
		try { fs.unlink(out_path); } catch (e) {}
		return { ok: false, rc: res.rc, detail: trim(res.out || '') };
	}
	let ufetch = find_bin(['/bin/uclient-fetch', '/usr/bin/uclient-fetch']);
	if (!ufetch)
		return { ok: false, rc: -1, detail: 'no HTTP client available' };
	let res = run_cmd_capture(sh_quote(ufetch) + ' -q -T ' + t + ' -O ' + sh_quote(out_path) + ' ' + sh_quote(url) + ' 2>&1');
	if (res.rc == 0) {
		let st = null;
		try { st = fs.stat(out_path); } catch (e) { st = null; }
		if (st && int(st.size || 0) > 0)
			return { ok: true, rc: 0, detail: '' };
	}
	try { fs.unlink(out_path); } catch (e) {}
	return { ok: false, rc: res.rc, detail: trim(res.out || '') };
}

function http_download_file(url, out_path, timeout_sec) {
	let t = int(timeout_sec || 120);
	let candidates = [url];
	if (type(url) == 'string' && match(url, /^https:\/\/(github\.com|objects\.githubusercontent\.com|raw\.githubusercontent\.com)\//)) {
		let expanded = expand_mirror_urls(url, null, read_github_mirror_cfg(), null);
		if (type(expanded) == 'array' && length(expanded) > 0)
			candidates = expanded;
	}
	let last_err = '';
	for (let i = 0; i < length(candidates); i++) {
		let cand = candidates[i];
		let res = http_fetch_single_url(cand, out_path, t, null, (i == 0) ? 2 : 1);
		if (res.ok)
			return true;
		last_err = res.detail || ('exit ' + res.rc);
		if (i == 0 && length(candidates) > 1)
			panel_log('install-engine', 'download', 'warn', 'Основная загрузка не удалась, пробуем зеркало...', cand + ' -> ' + last_err);
	}
	if (last_err != '')
		panel_log('install-engine', 'download', 'error', 'Не удалось скачать файл', url + ' (' + last_err + ')');
	return false;
}

function extract_github_release_tags(html, repo, max_tags) {
	let tags = [];
	let seen = {};
	if (type(html) != 'string' || html == '' || type(repo) != 'string' || repo == '')
		return tags;
	let lim = int(max_tags || 8);
	let want_repo_lc = lc('/' + repo);
	let want_len = length(want_repo_lc);
	let parts = split(html, '/releases/tag/');
	for (let i = 1; i < length(parts) && length(tags) < lim; i++) {
		let prev = parts[i - 1];
		if (length(prev) < want_len || lc(substr(prev, length(prev) - want_len)) != want_repo_lc)
			continue;
		let m = match(parts[i], /^([^"'?#<\s&>\/]+)/);
		if (!m || !m[1])
			continue;
		let tag = trim(m[1]);
		if (tag != '' && !exists(seen, tag)) {
			seen[tag] = true;
			push(tags, tag);
		}
	}
	return tags;
}

function extract_github_release_assets(html, repo, tag) {
	let assets = [];
	let seen = {};
	if (type(html) != 'string' || html == '' || type(repo) != 'string' || type(tag) != 'string' || tag == '')
		return assets;
	let want_repo_lc = lc('/' + repo);
	let repo_len = length(want_repo_lc);
	let tag_pfx_lc = lc(tag + '/');
	let tag_len = length(tag_pfx_lc);
	let parts = split(html, '/releases/download/');
	for (let i = 1; i < length(parts); i++) {
		let prev = parts[i - 1];
		if (length(prev) < repo_len || lc(substr(prev, length(prev) - repo_len)) != want_repo_lc)
			continue;
		let seg = parts[i];
		if (length(seg) <= tag_len || lc(substr(seg, 0, tag_len)) != tag_pfx_lc)
			continue;
		let rest = substr(seg, tag_len);
		let m = match(rest, /^([^"'?#<\s&>\/]+)/);
		if (!m || !m[1])
			continue;
		let fname = trim(m[1]);
		if (fname != '' && !exists(seen, fname)) {
			seen[fname] = true;
			push(assets, {
				name: fname,
				browser_download_url: 'https://github.com/' + repo + '/releases/download/' + tag + '/' + fname
			});
		}
	}
	return assets;
}

function fetch_github_latest_redirect_tag(repo) {
	let curl = find_bin(['/usr/bin/curl', '/bin/curl', '/opt/bin/curl']);
	if (!curl)
		return '';
	let latest_url = 'https://github.com/' + repo + '/releases/latest';
	let attempts = [
		sh_quote(curl) + ' -4 -fsSLI --connect-timeout 8 --max-time 12 -o /dev/null -w ' + sh_quote('%{url_effective}') + ' -A ' + sh_quote('truba-proxy/1.0') + ' ' + sh_quote(latest_url) + ' 2>/dev/null',
		sh_quote(curl) + ' -fsSLI --connect-timeout 8 --max-time 12 -o /dev/null -w ' + sh_quote('%{url_effective}') + ' -A ' + sh_quote('truba-proxy/1.0') + ' ' + sh_quote(latest_url) + ' 2>/dev/null',
		sh_quote(curl) + ' -4 -fsSL --connect-timeout 8 --max-time 12 -o /dev/null -w ' + sh_quote('%{url_effective}') + ' -A ' + sh_quote('truba-proxy/1.0') + ' ' + sh_quote(latest_url) + ' 2>/dev/null'
	];
	for (let i = 0; i < length(attempts); i++) {
		let eff = trim(run_cmd(attempts[i]) || '');
		if (eff == '')
			continue;
		let found = extract_github_release_tags(eff, repo, 1);
		if (length(found) > 0)
			return found[0];
	}
	return '';
}

function github_releases(repo) {
	if (type(repo) != 'string' || !match(repo, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/))
		return { ok: false, error: 'github_bad_repo', detail: 'Некорректное имя репозитория GitHub' };

	let pid = self_pid();
	let api_url = 'https://api.github.com/repos/' + repo + '/releases?per_page=10';
	let api_tmp = '/tmp/truba_gh_rel_' + pid + '.json';
	let api_note = '';
	let api_res = http_fetch_single_url(api_url, api_tmp, 8, ['Accept: application/vnd.github+json'], 0);
	if (api_res.ok) {
		let raw = null;
		try { raw = fs.readfile(api_tmp); } catch (e) { raw = null; }
		try { fs.unlink(api_tmp); } catch (e) {}
		let rel = null;
		try { rel = json(raw || ''); } catch (e) { rel = null; }
		if (type(rel) == 'array' && length(rel) > 0)
			return { ok: true, releases: rel };
		if (type(rel) == 'object' && type(rel.message) == 'string' && rel.message != '')
			api_note = rel.message;
		else
			api_note = 'empty_or_non_array';
	} else {
		try { fs.unlink(api_tmp); } catch (e) {}
		api_note = api_res.detail || ('exit ' + api_res.rc);
	}

	panel_log('install-engine', 'github-fallback', 'info', 'GitHub API недоступен или ограничен, переходим на HTML-страницу релизов ' + repo, api_note);

	let rel_html_tmp = '/tmp/truba_gh_html_' + pid + '.html';
	let rel_html = '';
	let rel_url = 'https://github.com/' + repo + '/releases';
	if (http_download_file(rel_url, rel_html_tmp, 15)) {
		try { rel_html = fs.readfile(rel_html_tmp) || ''; } catch (e) { rel_html = ''; }
	}
	try { fs.unlink(rel_html_tmp); } catch (e) {}

	let tags = extract_github_release_tags(rel_html, repo, 8);
	if (length(tags) == 0) {
		let latest_tag = fetch_github_latest_redirect_tag(repo);
		if (latest_tag != '')
			push(tags, latest_tag);
	}
	if (length(tags) == 0)
		return { ok: false, error: 'github_api_failed', detail: 'Не удалось получить список релизов ' + repo };

	let scraped = [];
	let stable_with_assets = 0;
	let exp_tmp = '/tmp/truba_gh_exp_' + pid + '.html';
	for (let i = 0; i < length(tags) && i < 8; i++) {
		let tag = tags[i];
		let tlc = lc(tag);
		let is_pre = (index(tlc, 'alpha') >= 0 || index(tlc, 'beta') >= 0 || index(tlc, 'rc') >= 0);
		let exp_url = 'https://github.com/' + repo + '/releases/expanded_assets/' + tag;
		let exp_html = '';
		if (http_download_file(exp_url, exp_tmp, 12)) {
			try { exp_html = fs.readfile(exp_tmp) || ''; } catch (e) { exp_html = ''; }
		}
		try { fs.unlink(exp_tmp); } catch (e) {}
		let assets = extract_github_release_assets(exp_html, repo, tag);
		if (length(assets) == 0 && rel_html != '')
			assets = extract_github_release_assets(rel_html, repo, tag);
		push(scraped, {
			tag_name: tag,
			prerelease: is_pre,
			draft: false,
			assets: assets
		});
		if (!is_pre && length(assets) > 0) {
			stable_with_assets++;
			if (stable_with_assets >= 6)
				break;
		}
	}
	if (length(scraped) == 0)
		return { ok: false, error: 'github_api_failed', detail: 'Не удалось получить список релизов ' + repo };
	return { ok: true, releases: scraped };
}

function find_github_openwrt_asset(repo, prefix, arch, ext) {
	let gr = github_releases(repo);
	if (!gr.ok)
		return gr;
	return select_openwrt_asset(gr.releases, prefix, arch, ext);
}

function find_github_raw_asset(variant, key) {
	let spec = ENGINE_RAW_VARIANTS[variant];
	let gr = github_releases(spec.repo);
	if (!gr.ok)
		return gr;
	return select_release_asset(gr.releases, spec.prefix, raw_asset_suffix(variant, key));
}

function parse_checksum_file_for_asset(content, asset_name, checksum_file_name) {
	if (type(content) != 'string' || trim(content) == '')
		return '';
	let target_lc = lc(trim('' + (asset_name || '')));
	let csum_lc = lc(trim('' + (checksum_file_name || '')));
	let is_per_asset = (target_lc != '' && (csum_lc == (target_lc + '.sha256') || csum_lc == (target_lc + '.sha256sum')));
	let lines = split(content, '\n');
	let single_hash = '';
	let hash_count = 0;

	for (let i = 0; i < length(lines); i++) {
		let line = trim(lines[i]);
		if (line == '' || substr(line, 0, 1) == '#')
			continue;
		// Standard sha256sum format: "<64hex>  <filename>" or "<64hex> *<filename>" or bare "<64hex>"
		let m = match(line, /^([0-9a-fA-F]{64})(?:[ \t]+\*?(.+))?$/);
		if (m) {
			let h = lc(m[1]);
			let fn = trim(m[2] || '');
			hash_count++;
			if (hash_count == 1)
				single_hash = h;
			if (fn != '' && target_lc != '') {
				let sl = rindex(fn, '/');
				let base = (sl >= 0) ? substr(fn, sl + 1) : fn;
				if (lc(base) == target_lc)
					return h;
			}
			continue;
		}
		// BSD style: "SHA256 (<filename>) = <64hex>"
		let bm = match(line, /^SHA256[ \t]*\(([^)]+)\)[ \t]*=[ \t]*([0-9a-fA-F]{64})$/i);
		if (bm) {
			let fn = trim(bm[1]);
			let h = lc(bm[2]);
			let sl = rindex(fn, '/');
			let base = (sl >= 0) ? substr(fn, sl + 1) : fn;
			if (target_lc != '' && lc(base) == target_lc)
				return h;
		}
	}
	if (is_per_asset && hash_count == 1 && single_hash != '')
		return single_hash;
	return '';
}

function verify_asset_sha256(path, digest, asset_name, checksum_assets) {
	let expected = '';
	if (type(digest) == 'string' && trim(digest) != '') {
		expected = lc(trim(digest));
		if (substr(expected, 0, 7) == 'sha256:')
			expected = substr(expected, 7);
		if (!match(expected, /^[0-9a-f]{64}$/))
			return false;
	} else if (type(checksum_assets) == 'array' && length(checksum_assets) > 0) {
		let ctmp = '/tmp/truba_asset_csum_' + self_pid() + '.txt';
		for (let i = 0; i < length(checksum_assets); i++) {
			let ca = checksum_assets[i];
			if (type(ca) != 'object' || type(ca.url) != 'string' || ca.url == '')
				continue;
			let ok_dl = http_download_file(ca.url, ctmp, 15);
			let content = '';
			if (ok_dl) {
				try { content = fs.readfile(ctmp) || ''; } catch (e) { content = ''; }
			}
			try { fs.unlink(ctmp); } catch (e) {}
			if (content == '')
				continue;
			let parsed = parse_checksum_file_for_asset(content, asset_name || '', ca.name || '');
			if (parsed != '') {
				expected = parsed;
				break;
			}
		}
	}
	if (expected == '')
		return true;
	let out = trim(run_cmd('sha256sum ' + sh_quote(path) + ' 2>/dev/null') || '');
	let got = lc(split(out, ' ')[0] || '');
	return got != '' && got == expected;
}

function backup_engine_binary(bin) {
	ensure_dir(RUN_DIR);
	try { fs.unlink(ENGINE_BACKUP_PATH); } catch (e) {}
	let rc = run_cmd_status('gzip -c ' + sh_quote(bin) + ' > ' + sh_quote(ENGINE_BACKUP_PATH) + ' 2>/dev/null');
	return rc == 0 && fs.access(ENGINE_BACKUP_PATH, 'r');
}

function restore_engine_binary(bin) {
	let rc = run_cmd_status('gzip -dc ' + sh_quote(ENGINE_BACKUP_PATH) + ' > ' + sh_quote(bin) + ' 2>/dev/null');
	system(['chmod', '0755', bin]);
	return rc == 0 && fs.access(bin, 'x');
}

function find_tar_binary_member(archive) {
	let listing = run_cmd('tar -tzf ' + sh_quote(archive) + ' 2>/dev/null') || '';
	if (listing == '')
		return '';
	let lines = split(listing, '\n');
	let files = [];
	let preferred = '';
	for (let i = 0; i < length(lines); i++) {
		let entry = trim(lines[i]);
		if (entry == '' || substr(entry, length(entry) - 1) == '/')
			continue;
		let sl = rindex(entry, '/');
		let base = (sl >= 0) ? substr(entry, sl + 1) : entry;
		let blc = lc(base);
		if (blc == '' || blc == 'license' || blc == 'licence' ||
			substr(blc, 0, 6) == 'readme' || match(blc, /\.(md|txt|json|sha256|sha256sum|sig|asc)$/))
			continue;
		push(files, entry);
		if (blc == 'sing-box' || blc == 'sing-box-extended')
			return entry;
		if (preferred == '' && substr(blc, 0, 8) == 'sing-box')
			preferred = entry;
	}
	if (preferred != '')
		return preferred;
	if (length(files) == 1)
		return files[0];
	return '';
}

function install_raw_engine(variant, archive, release_tag, package_name) {
	let spec = ENGINE_RAW_VARIANTS[variant];
	let staging = spec.bin + '.new.' + self_pid();
	try { fs.unlink(staging); } catch (e) {}
	let fail = function(code, detail) {
		try { fs.unlink(staging); } catch (e) {}
		return { ok: false, error: code, detail: detail };
	};

	let member = find_tar_binary_member(archive);
	let extract_cmd = (member != '')
		? ('tar -xOzf ' + sh_quote(archive) + ' ' + sh_quote(member) + ' > ' + sh_quote(staging) + ' 2>/dev/null')
		: ('tar -xOzf ' + sh_quote(archive) + ' > ' + sh_quote(staging) + ' 2>/dev/null');
	let rc = run_cmd_status(extract_cmd);
	if (rc != 0)
		return fail('extract_failed', 'Не удалось распаковать ' + package_name);
	system(['chmod', '0755', staging]);
	let st = fs.stat(staging);
	if (!st || int(st.size || 0) < 1048576)
		return fail('invalid_binary', 'Распакованный файл слишком мал или повреждён: ' + package_name);

	// This single execution both validates the binary and provides the version
	// output cached below (important for UPX, where every exec costs RAM/time).
	let vout = run_cmd(sh_quote(staging) + ' version 2>&1') || '';
	if (index(lc(vout), 'sing-box') < 0)
		return fail('binary_check_failed', 'Новый бинарь не запускается: ' + trim(vout));
	if (!fs.rename(staging, spec.bin))
		return fail('rename_failed', 'Не удалось атомарно заменить ' + spec.bin);

	let nst = fs.stat(spec.bin);
	ensure_dir('/etc/truba_proxy');
	write_engine_json(ENGINE_VERSION_CACHE_PATH, {
		path: spec.bin,
		size: int(nst.size || 0),
		mtime: int(nst.mtime || 0),
		output: vout
	});
	write_engine_json(ENGINE_RAW_META_PATH, {
		variant: variant,
		path: spec.bin,
		release: release_tag,
		package: package_name,
		size: int(nst.size || 0),
		mtime: int(nst.mtime || 0),
		updated_at: time()
	});
	return { ok: true };
}

function cmd_engine_install_status() {
	emit(read_engine_install_status());
}

function cmd_install_engine(variant) {
	if (!is_allowed_engine(variant)) {
		let err = { ok: false, state: 'error', error: 'invalid_engine', detail: 'Неизвестный движок: ' + (variant || '') };
		write_engine_install_status(err);
		emit(err);
		return;
	}
	let pid = self_pid();
	let started = time();
	let set_step = function(step, extra) {
		let o = {
			ok: true,
			state: 'running',
			target: variant,
			pid: pid,
			step: step,
			started_at: started,
			updated_at: time()
		};
		if (type(extra) == 'object') {
			for (let k in extra)
				o[k] = extra[k];
		}
		write_engine_install_status(o);
	};

	set_step('Определение архитектуры и пакетного менеджера...');
	let mgr = detect_pkg_mgr();
	let arch = detect_openwrt_arch();
	if (!mgr) {
		let err = { ok: false, state: 'error', target: variant, error: 'no_pkg_manager', detail: 'Не найден apk или opkg', finished_at: time() };
		write_engine_install_status(err);
		emit(err);
		return;
	}
	if (variant != 'sing-box' && variant != 'sing-box-tiny' && arch == '') {
		let err = { ok: false, state: 'error', target: variant, error: 'unknown_arch', detail: 'Не удалось определить архитектуру OpenWrt (DISTRIB_ARCH)', finished_at: time() };
		write_engine_install_status(err);
		emit(err);
		return;
	}
	let raw_spec = exists(ENGINE_RAW_VARIANTS, variant) ? ENGINE_RAW_VARIANTS[variant] : null;
	let raw_key = raw_spec ? raw_arch_key(variant, arch) : null;
	if (raw_spec && !raw_key) {
		let err = { ok: false, state: 'error', target: variant, error: 'unsupported_arch', detail: 'Вариант ' + variant + ' не собран для архитектуры ' + arch + (raw_spec.upx ? ' (UPX у lx доступен только для arm64 и mipsle)' : ''), finished_at: time() };
		write_engine_install_status(err);
		emit(err);
		return;
	}

	// Advisory flash check — never hard-block: df on UBIFS/JFFS2 is pessimistic
	// (compression + GC reserve), and replacing an installed engine first frees
	// its own footprint, so the package manager gets the final say.
	let flash_free_kb = -1;
	let freed_kb = 0;
	let flash_need_kb = 0;
	if (exists(ENGINE_REPO_VARIANTS, variant)) {
		flash_need_kb = int(ENGINE_REPO_VARIANTS[variant].need_kb || 0);
		flash_free_kb = free_kb_for_dir('/overlay');
		let cur_bin = find_singbox();
		if (cur_bin) {
			let bst = fs.stat(cur_bin);
			if (bst && bst.size > 0)
				freed_kb = int(bst.size / 1024);
		}
		let effective_kb = (flash_free_kb > 0 ? flash_free_kb : 0) + freed_kb;
		if (flash_free_kb >= 0 && flash_need_kb > 0 && effective_kb < flash_need_kb) {
			let hint = (variant == 'sing-box' && effective_kb >= int(ENGINE_REPO_VARIANTS['sing-box-tiny'].need_kb))
				? ' Рекомендуется компактный sing-box-tiny.'
				: '';
			set_step('Мало места во flash: свободно ~' + int(flash_free_kb / 1024) + ' МБ' +
				(freed_kb > 0 ? ' (+~' + int(freed_kb / 1024) + ' МБ после замены текущего ядра)' : '') +
				', нужно ~' + int(flash_need_kb / 1024) + ' МБ — пробуем установить...' + hint,
				{ free_kb: flash_free_kb, freed_kb: freed_kb, need_kb: flash_need_kb });
		}
	}

	let ext = (mgr == 'apk') ? 'apk' : 'ipk';
	let pkg_file = raw_spec ? '/tmp/truba_engine_install.tar.gz' : ('/tmp/truba_engine_install.' + ext);
	let pkg_name = variant;
	let release_tag = '';
	try { fs.unlink(pkg_file); } catch (e) {}

	let found = null;
	if (raw_spec) {
		set_step('Поиск релиза ' + raw_spec.repo + ' (' + raw_key + ')...');
		found = find_github_raw_asset(variant, raw_key);
	} else if (variant == 'sing-box-extended' || variant == 'podkop-engine' || variant == 'podkop-engine-slim' || variant == 'podkop-engine-full') {
		let repo = (variant == 'sing-box-extended') ? 'shtorm-7/sing-box-extended' : 'podkop-net/podkop-engine';
		set_step('Поиск последнего подходящего релиза ' + repo + ' (' + arch + ')...');
		if (variant == 'podkop-engine') {
			// Legacy target keeps its old meaning: prefer full, fall back to slim.
			found = find_github_openwrt_asset(repo, 'podkop-engine-full_', arch, ext);
			if (!found.ok || !found.url)
				found = find_github_openwrt_asset(repo, 'podkop-engine_', arch, ext);
		} else if (variant == 'podkop-engine-slim') {
			found = find_github_openwrt_asset(repo, 'podkop-engine_', arch, ext);
		} else if (variant == 'podkop-engine-full') {
			found = find_github_openwrt_asset(repo, 'podkop-engine-full_', arch, ext);
		} else {
			found = find_github_openwrt_asset(repo, variant + '_', arch, ext);
		}
	}
	if (found) {
		if (!found.ok || !found.url) {
			let err = { ok: false, state: 'error', target: variant, error: found.error || 'asset_not_found', detail: found.detail || 'Пакет не найден', finished_at: time() };
			write_engine_install_status(err);
			emit(err);
			return;
		}
		pkg_name = found.name;
		release_tag = found.tag || '';
		set_step('Скачивание ' + pkg_name + '...', { release: release_tag, package: pkg_name });
		if (!http_download_file(found.url, pkg_file, 240) || !fs.access(pkg_file, 'r')) {
			try { fs.unlink(pkg_file); } catch (e) {}
			let err = { ok: false, state: 'error', target: variant, error: 'download_failed', detail: 'Не удалось скачать ' + pkg_name, finished_at: time() };
			write_engine_install_status(err);
			emit(err);
			return;
		}
		if (!verify_asset_sha256(pkg_file, found.digest, found.name, found.checksum_assets)) {
			try { fs.unlink(pkg_file); } catch (e) {}
			let err = { ok: false, state: 'error', target: variant, error: 'checksum_mismatch', detail: 'SHA256 не совпал для ' + pkg_name, finished_at: time() };
			write_engine_install_status(err);
			emit(err);
			return;
		}
	}

	let previous_bin = find_singbox();
	let previous_raw_meta = read_json_file(ENGINE_RAW_META_PATH);
	let have_backup = false;
	if (raw_spec && previous_bin) {
		set_step('Резервная копия текущего ядра (gzip)...');
		if (!backup_engine_binary(previous_bin)) {
			let err = { ok: false, state: 'error', target: variant, error: 'backup_failed', detail: 'Не удалось сохранить резервную копию ' + previous_bin + ' в /tmp; установка отменена до замены ядра', finished_at: time() };
			write_engine_install_status(err);
			emit(err);
			return;
		}
		have_backup = true;
	}

	let was_running = managed_pid() > 0;
	set_step('Остановка текущего ядра и замена пакета...', { release: release_tag, package: pkg_name });
	if (was_running && fs.access(INIT_SCRIPT, 'x'))
		system([INIT_SCRIPT, 'stop']);
	if (fs.access('/etc/init.d/sing-box', 'x')) {
		system(['/etc/init.d/sing-box', 'stop']);
		system(['/etc/init.d/sing-box', 'disable']);
	}
	sleep_ms(300);

	// Remove any other sing-box variant packages (and scrub stale /etc/apk/world entries) to prevent conflicts
	let keep_pkg = variant;
	if (variant == 'podkop-engine' && substr(pkg_name, 0, 19) == 'podkop-engine-full_')
		keep_pkg = 'podkop-engine-full';
	else if (variant == 'podkop-engine-slim')
		keep_pkg = 'podkop-engine';
	else if (variant == 'podkop-engine-full')
		keep_pkg = 'podkop-engine-full';
	else if (raw_spec)
		keep_pkg = '';
	let others = ['sing-box', 'sing-box-tiny', 'sing-box-extended', 'podkop-engine', 'podkop-engine-full'];
	for (let i = 0; i < length(others); i++) {
		if (others[i] == keep_pkg)
			continue;
		if (mgr == 'apk') {
			run_cmd_status('apk del --no-interactive ' + sh_quote(others[i]) + ' >/dev/null 2>&1');
		} else if (is_pkg_installed(others[i])) {
			run_cmd_status('opkg remove ' + sh_quote(others[i]) + ' >/dev/null 2>&1');
		}
	}

	// Raw binaries are not tracked by apk/opkg: remove the previous raw binary
	// only when the new target uses another path; same-path targets are replaced
	// atomically below (or by the package manager).
	let target_bin = raw_spec ? raw_spec.bin
		: (variant == 'sing-box-extended') ? '/usr/bin/sing-box-extended'
		: (variant == 'podkop-engine' || variant == 'podkop-engine-slim' || variant == 'podkop-engine-full') ? '/usr/bin/podkop-engine'
		: '/usr/bin/sing-box';
	if (type(previous_raw_meta) == 'object' && previous_raw_meta.path && previous_raw_meta.path != target_bin) {
		try { fs.unlink(previous_raw_meta.path); } catch (e) {}
	}
	try { fs.unlink(ENGINE_RAW_META_PATH); } catch (e) {}

	let install_out = '';
	let install_ok = false;
	if (raw_spec) {
		set_step('Потоковая распаковка и проверка ' + pkg_name + '...', { release: release_tag, package: pkg_name });
		let rr = install_raw_engine(variant, pkg_file, release_tag, pkg_name);
		install_ok = rr.ok;
		install_out = rr.detail || '';
	} else {
		let install_cmd = '';
		if (exists(ENGINE_REPO_VARIANTS, variant)) {
			let repo_pkg = ENGINE_REPO_VARIANTS[variant].pkg;
			set_step('Обновление индекса и установка ' + repo_pkg + ' из репозитория OpenWrt...');
			if (mgr == 'apk')
				install_cmd = 'apk update >/dev/null 2>&1 && apk add --no-interactive --force-reinstall ' + sh_quote(repo_pkg) + ' 2>&1';
			else
				install_cmd = 'opkg update >/dev/null 2>&1 && opkg install --force-reinstall ' + sh_quote(repo_pkg) + ' 2>&1';
		} else {
			set_step('Установка ' + pkg_name + '...', { release: release_tag, package: pkg_name });
			if (mgr == 'apk')
				install_cmd = 'apk add --no-interactive --allow-untrusted --force-reinstall ' + sh_quote(pkg_file) + ' 2>&1';
			else
				install_cmd = 'opkg install --force-reinstall ' + sh_quote(pkg_file) + ' 2>&1';
		}
		install_out = run_cmd(install_cmd) || '';
		install_ok = is_pkg_installed(keep_pkg) || (variant == 'podkop-engine' && is_pkg_installed('podkop-engine')) || (exists(ENGINE_REPO_VARIANTS, variant) && find_singbox() != null);
	}
	try { fs.unlink(pkg_file); } catch (e) {}
	if (!install_ok && mgr == 'apk' && keep_pkg != '') {
		// Clean up any orphaned local-apk pin left in /etc/apk/world after a failed extract (e.g. ENOSPC)
		run_cmd_status('apk del --no-interactive ' + sh_quote(keep_pkg) + ' >/dev/null 2>&1');
	}

	// Ensure stock sing-box init service stays disabled so truba_proxy owns the daemon
	if (fs.access('/etc/init.d/sing-box', 'x')) {
		system(['/etc/init.d/sing-box', 'stop']);
		system(['/etc/init.d/sing-box', 'disable']);
	}

	let det = detect_engine();
	let rollback_note = '';
	if (raw_spec && have_backup && (!install_ok || !det.found)) {
		if (raw_spec.bin != previous_bin) {
			try { fs.unlink(raw_spec.bin); } catch (e) {}
		}
		if (restore_engine_binary(previous_bin)) {
			rollback_note = ' Старое ядро восстановлено из резервной копии.';
			if (type(previous_raw_meta) == 'object') {
				let rst = fs.stat(previous_bin);
				if (rst) {
					previous_raw_meta.size = int(rst.size || 0);
					previous_raw_meta.mtime = int(rst.mtime || 0);
				}
				write_engine_json(ENGINE_RAW_META_PATH, previous_raw_meta);
			}
			else {
				try { fs.unlink(ENGINE_RAW_META_PATH); } catch (e) {}
			}
		} else {
			rollback_note = ' Не удалось восстановить старое ядро из резервной копии.';
		}
		det = detect_engine();
	}
	if (!install_ok || !det.found) {
		if (was_running && det.found && fs.access(INIT_SCRIPT, 'x'))
			system([INIT_SCRIPT, 'start']);
		let tail = substr(trim(install_out), -320);
		let detail = tail != '' ? tail : ('Установка ' + variant + ' не удалась');
		if (match(install_out, /[Nn]o space left|ENOSPC/) != null) {
			detail = 'Недостаточно места во flash при распаковке пакета. ' +
				(variant != 'sing-box-tiny' ? 'Попробуйте компактный sing-box-tiny, ' : '') +
				'освободите место (удалите лишние пакеты, переведите гео-базы в RAM) или настройте extroot.' +
				(tail != '' ? ' [' + tail + ']' : '');
		}
		detail += rollback_note;
		if (flash_free_kb >= 0)
			detail += ' (flash: свободно ~' + int(flash_free_kb / 1024) + ' МБ' +
				(freed_kb > 0 ? ', +~' + int(freed_kb / 1024) + ' МБ даёт замена текущего ядра' : '') + ')';
		let err = {
			ok: false,
			state: 'error',
			target: variant,
			error: 'install_failed',
			detail: detail,
			engine: det,
			finished_at: time()
		};
		write_engine_install_status(err);
		emit(err);
		return;
	}

	// Persist selected engine to UCI
	try {
		let c = uci.cursor();
		let sec = (c.get('truba_proxy', 'settings') != null) ? 'settings' : 'global';
		c.set('truba_proxy', sec, 'engine', variant);
		c.commit('truba_proxy');
	} catch (e) {}

	let restarted = false;
	let restart_error = null;
	let cur_cfg = get_raw_config();
	let should_run = was_running || (cur_cfg && cur_cfg.global && cur_cfg.global.mode == 'managed' && cur_cfg.global.enabled == '1');
	if (should_run) {
		set_step('Перезапуск Managed-прокси на ' + (det.engine_variant || variant) + '...', { release: release_tag, package: pkg_name });
		let apply_out = run_cmd('/usr/libexec/truba_proxy.uc apply 2>/dev/null') || '';
		let apply_j = null;
		try { apply_j = json(trim(apply_out)); } catch (e) { apply_j = null; }
		if (type(apply_j) == 'object' && apply_j.ok == true) {
			restarted = true;
		} else {
			restart_error = (type(apply_j) == 'object' && type(apply_j.errors) == 'array' && length(apply_j.errors) > 0)
				? apply_j.errors[0]
				: ((type(apply_j) == 'object' && apply_j.error) ? apply_j.error : 'apply_failed');
		}
	}

	let done = {
		ok: true,
		state: 'done',
		target: variant,
		release: release_tag,
		package: pkg_name,
		engine: det,
		restarted: restarted,
		restart_error: restart_error,
		step: 'Установлен ' + (det.engine_variant || variant) + (det.version ? (' v' + det.version) : ''),
		finished_at: time()
	};
	write_engine_install_status(done);
	emit(done);
}

// ---------- generic async job runner (avoids 30s LuCI/rpcd XHR timeout) ----------

function is_valid_job_id(id) {
	return type(id) == 'string' && match(id, /^[A-Za-z0-9_-]{4,64}$/) != null;
}

function job_status_path(id) {
	return JOBS_DIR + '/' + id + '.json';
}

function write_job_status(id, obj) {
	ensure_dir(JOBS_DIR);
	let p = job_status_path(id);
	let tmp = p + '.tmp';
	try {
		fs.writefile(tmp, sprintf('%J\n', obj));
		fs.rename(tmp, p);
	} catch (e) {}
}

function read_job_status(id) {
	if (!is_valid_job_id(id))
		return { ok: false, state: 'error', error: 'invalid_job_id' };
	let st = read_json_file(job_status_path(id));
	if (type(st) != 'object')
		return { ok: false, state: 'error', error: 'job_not_found', job_id: id };
	if (st.state == 'running') {
		let p = int(st.pid || 0);
		let age = time() - int(st.updated_at || st.started_at || 0);
		if ((p > 0 && !fs.access('/proc/' + p, 'r')) || (p == 0 && age > 20)) {
			st.state = 'error';
			st.ok = false;
			st.error = st.error || 'job_worker_exited';
			st.step = 'Фоновая задача завершилась неожиданно';
			st.updated_at = time();
			write_job_status(id, st);
		}
	}
	return st;
}

function prune_old_jobs() {
	let now_t = time();
	let list = null;
	try { list = fs.lsdir(JOBS_DIR); } catch (e) { list = null; }
	if (!list) return;
	for (let i = 0; i < length(list); i++) {
		let fn = list[i];
		let fp = JOBS_DIR + '/' + fn;
		let st = null;
		try { st = fs.stat(fp); } catch (e) { st = null; }
		if (st && (now_t - int(st.mtime || 0)) > 600) {
			try { fs.unlink(fp); } catch (e) {}
		}
	}
}

function cmd_job_status(id) {
	emit(read_job_status(id));
}

function cmd_run_job(job_id, op, args_path) {
	if (!is_valid_job_id(job_id)) {
		emit({ ok: false, error: 'invalid_job_id' });
		return;
	}
	prune_old_jobs();
	let params = {};
	if (args_path && args_path != '' && fs.access(args_path, 'r')) {
		let j = read_json_file(args_path);
		if (type(j) == 'object')
			params = j;
		try { fs.unlink(args_path); } catch (e) {}
	}
	let pid = self_pid();
	let started = time();
	let set_step = function(step, pct, stage) {
		let msg = step || '';
		let stg = stage || op;
		let pr = (pct != null) ? int(pct) : 0;
		write_active_op(op, stg, msg, pr, pid, started);
		write_job_status(job_id, {
			ok: true,
			job_id: job_id,
			op: op,
			state: 'running',
			pid: pid,
			stage: stg,
			step: msg,
			message: msg,
			progress: pr,
			started_at: started,
			updated_at: time()
		});
	};
	set_step('Запуск задачи...', 1, 'start');
	let res = null;
	try {
		if (op == 'apply') {
			res = do_apply_impl(set_step, 'apply');
		} else if (op == 'restart') {
			res = do_apply_impl(set_step, 'restart');
		} else if (op == 'stop') {
			res = do_stop_proxy_impl(set_step);
		} else if (op == 'restore') {
			res = do_restore_impl(set_step, 'restore');
		} else if (op == 'test-dns') {
			res = do_test_dns_impl(params.protocol || 'doh', params.servers || [], set_step);
		} else if (op == 'update-rulesets') {
			res = do_update_rulesets_impl(params.id || '', set_step);
		} else if (op == 'update-geo') {
			res = do_update_geo(params.id || '', false, set_step);
		} else if (op == 'update-subs') {
			set_step('Обновление подписок...', 25, 'update-subs');
			res = do_update_subs(params.id || '', false);
		} else if (op == 'update-all') {
			res = do_update_all(params, set_step);
		} else if (op == 'preview') {
			res = do_preview_impl(set_step);
		} else {
			res = { ok: false, error: 'unsupported_job_op' };
		}
	} catch (e) {
		res = { ok: false, error: 'job_exception: ' + e };
		panel_log(op, 'error', 'error', 'Необработанная ошибка фоновой задачи', '' + e);
	}
	clear_active_op();
	let ok_res = (type(res) == 'object' && res.ok == true);
	let done_msg = ok_res ? 'Готово' : ('Завершено с ошибкой: ' + ((type(res) == 'object' && res.error) ? res.error : 'error'));
	let done = {
		ok: true,
		job_id: job_id,
		op: op,
		state: 'done',
		pid: pid,
		stage: ok_res ? 'done' : 'error',
		step: done_msg,
		message: done_msg,
		progress: 100,
		started_at: started,
		updated_at: time(),
		finished_at: time(),
		result: res
	};
	write_job_status(job_id, done);
	emit(done);
}

// ---------- main ----------

let argv = (type(ARGV) == 'array') ? ARGV : [];
let sub = argv[0] || '';
let rest = slice(argv, 1);

try {
if (sub == 'status')
	cmd_status();
else if (sub == 'conflicts')
	cmd_conflicts();
else if (sub == 'parse-uri')
	cmd_parse_uri(rest);
else if (sub == 'stage-assets')
	cmd_stage_assets();
else if (sub == 'compile')
	cmd_compile(rest);
else if (sub == 'validate')
	cmd_validate();
else if (sub == 'preview')
	cmd_preview();
else if (sub == 'apply' || sub == 'reload' || sub == 'restart')
	cmd_apply(sub);
else if (sub == 'update-subs')
	cmd_update_subs(rest[0] || '');
else if (sub == 'update-rulesets')
	cmd_update_rulesets(rest[0] || '');
else if (sub == 'update-geo')
	cmd_update_geo(rest[0] || '');
else if (sub == 'reset-geo')
	cmd_reset_geo();
else if (sub == 'inspect-geo')
	cmd_inspect_geo(rest[0] || '', rest[1] || 'auto');
else if (sub == 'preview-geo')
	cmd_preview_geo(rest[0] || '', rest[1] || 'auto', rest[2] || '', rest[3] || '200');
else if (sub == 'search-geo')
	cmd_search_geo(rest[0] || '', rest[1] || 'auto', rest[2] || '', rest[3] || 'substring', rest[4] || '0', rest[5] || '200');
else if (sub == 'preview-ruleset')
	cmd_preview_ruleset(rest[0] || '', rest[1] || 'catalog', rest[2] || '300', rest[3] || '', rest[4] || '0');
else if (sub == 'ruleset-statuses')
	cmd_ruleset_statuses();
else if (sub == 'test-outbound')
	cmd_test_outbound(rest[0] || '', rest[1] || 'tcp');
else if (sub == 'test-route')
	cmd_test_route(rest);
else if (sub == 'test-dns')
	cmd_test_dns(rest);
else if (sub == 'sync-cron')
	emit(do_sync_cron(get_raw_config(), null));
else if (sub == 'update-all')
	cmd_update_all(rest);
else if (sub == 'gen-warp')
	cmd_gen_warp();
else if (sub == 'restore')
	cmd_restore();
else if (sub == 'stop-proxy' || sub == 'stop')
	cmd_stop_proxy();
else if (sub == 'apply-net')
	cmd_apply_net(rest);
else if (sub == 'stop-net')
	cmd_stop_net(rest);
else if (sub == 'install-engine')
	cmd_install_engine(rest[0] || '');
else if (sub == 'engine-install-status')
	cmd_engine_install_status();
else if (sub == 'run-job')
	cmd_run_job(rest[0] || '', rest[1] || '', rest[2] || '');
else if (sub == 'job-status')
	cmd_job_status(rest[0] || '');
else if (sub == 'panel-logs')
	emit({ ok: true, entries: read_panel_logs(int(rest[0] || 150)), engine_logs: (rest[1] != '0') ? read_engine_logs(80) : [], active_op: read_active_op() });
else if (sub == 'clear-panel-logs') {
	clear_panel_logs();
	emit({ ok: true });
} else {
	emit({ ok: false, error: 'usage: truba_proxy.uc status|conflicts|parse-uri|stage-assets|compile|validate|preview|apply|reload|restart|stop|update-subs|update-rulesets|update-geo|inspect-geo|preview-geo|preview-ruleset|ruleset-statuses|sync-cron|update-all|gen-warp|restore|apply-net|stop-net|install-engine|engine-install-status|run-job|job-status|panel-logs|clear-panel-logs' });
	exit(1);
}
} catch (e) {
	emit({ ok: false, error: 'cli_failed', detail: '' + e });
	exit(1);
}
