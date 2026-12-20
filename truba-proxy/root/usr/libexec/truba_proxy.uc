#!/usr/bin/ucode
'use strict';

import * as fs from 'fs';
import * as uci from 'uci';
import { find_bin, run_cmd, run_cmd_status, run_cmd_capture, sh_quote, read_trimmed, write_if_changed, ensure_dir, free_kb_for_dir, stage_file_to_ram, persist_file_from_ram, read_memtotal_kb, is_low_ram_effective, resolve_effective_gomemlimit, is_valid_ip, is_valid_ipv4, is_valid_ipv6, is_valid_cidr, is_valid_ifname, normalize_ports_spec, normalize_domain_token, normalize_domains_list, now_ms, expand_mirror_urls, http_error_code, http_fetch_detailed, panel_log, read_panel_logs, clear_panel_logs, write_active_op, clear_active_op, read_active_op, read_engine_logs, get_router_clock, eval_schedule_rule } from 'truba_proxy.common';
import { parse_proxy_uri, parse_subscription_payload } from 'truba_proxy.uri_parser';
import { BETA_ENGINE, ENGINE_ALLOWLIST, ENGINE_REPO_VARIANTS, ENGINE_RAW_VARIANTS, ENGINE_CATALOG, normalize_engine_version, compare_engine_versions, raw_arch_key, raw_asset_suffix, select_beta_asset, select_release_asset, select_openwrt_asset } from 'truba_proxy.engines';
import { get_raw_config, save_outbound, merge_geo_assets, reset_default_geofiles, resolve_persist_geo_dir, resolve_persist_rs_dir, resolve_persist_subs_dir, as_list, sub_meta_path, sub_nodes_path, SUBS_DIR, RAM_GEO_DIR, GEO_PATH_PREFIXES } from 'truba_proxy.config';
import { gather_ctx, prepare_rulesets, stage_persistent_assets, load_catalog, list_to_ruleset, http_get, is_srs, is_real_srs, write_ruleset_meta, mark_real_ruleset, resolve_ru_direct_ruleset, parse_geo_token, resolve_geo_file_path, detect_ipv6_available, inspect_dnsmasq, detect_dnsmasq_nftset, collect_neighbors, expand_clients, compute_schedule_plan, diagnose_scope, detect_tun_auto_capabilities, check_tun_auto_compatibility, summarize_tun_auto_compat, build_outbounds, analyze_selective_scope, populate_local_rs_map, compile_source_json, build as compile_build, RUN_DIR, RS_DIR, OBSERVATORY_D, TPROXY_MARK, TUN_MARK, SINGBOX_MARK, AUTO_REDIRECT_INPUT_MARK, AUTO_REDIRECT_OUTPUT_MARK, AUTO_REDIRECT_RESET_MARK, TPROXY_TABLE, TUN_TABLE, AUTO_REDIRECT_TABLE, AUTO_REDIRECT_RULE_INDEX, AUTO_REDIRECT_FALLBACK_RULE_INDEX, SINGBOX_NFT_TABLE, FW4_AUTO_REDIRECT_FILE, TUN_AUTO_RS_TAG } from 'truba_proxy.compiler';

const LOCK_PATH = '/tmp/truba_proxy.runtime.lock';
const STAGE_DIR = '/tmp/truba_proxy/stage';
const LAST_GOOD_DIR = '/tmp/truba_proxy/last_good';
const JOBS_DIR = '/tmp/truba_proxy/jobs';
const SCHED_SIG_FILE = '/tmp/truba_proxy/schedule_sig';
const TUN_AUTO_OWNED_PATH = '/tmp/truba_proxy/tun_auto_owned.json';
const PID_PATHS = ['/var/run/truba_proxy.pid', '/tmp/truba_proxy/sing-box.pid'];
const NFT_TABLE = 'truba_proxy';
const INIT_SCRIPT = '/etc/init.d/truba_proxy';
const DNS_DROPIN = 'truba_proxy_dns.conf';
const CRON_FILE = '/etc/crontabs/root';
const CRON_TAG = '/usr/libexec/truba_proxy.uc';
// truba-proxy owns fwmark/ct mark bits 0..7 ONLY (mask 0x000000ff); preserve upper bits via bitmasks.
const MARK_MASK_HEX = '0x000000ff';
const RT_TABLE_MIN = 100;
const RT_TABLE_MAX = 119;
const RT_TABLE_DEFAULT = 105;
const CONFLICT_SERVICES = ['podkop', 'homeproxy', 'openclash', 'nikki', 'passwall', 'tachyon', 'sing-box'];
const SINGBOX_BINS = ['/usr/bin/sing-box-extended', '/usr/bin/podkop-engine', '/usr/bin/sing-box', '/usr/sbin/sing-box', '/opt/bin/sing-box', '/opt/sing-box/sing-box'];
const ENGINE_INSTALL_STATUS_PATH = RUN_DIR + '/engine_install.json';
const ENGINE_RAW_META_PATH = '/etc/truba_proxy/engine_raw.json';
const ENGINE_VERSION_CACHE_PATH = '/etc/truba_proxy/engine_version.json';
const ENGINE_UPDATES_CACHE_PATH = RUN_DIR + '/engine_updates.json';
const ENGINE_UPDATES_TTL = 600;
const ENGINE_BACKUP_PATH = RUN_DIR + '/engine_backup.gz';
const STAGE_FILES = ['config.json', 'truba_proxy.nft', 'truba_proxy_dns.conf', 'net.json'];
const TUN_WAIT_MS = 30000;
let lock_handle = null;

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
	let handle = fs.open(LOCK_PATH, 'ae');
	if (!handle)
		return false;
	let deadline = now_ms() + (max_wait_ms || 5000);
	while (now_ms() < deadline) {
		if (handle.lock('xn')) {
			lock_handle = handle;
			return true;
		}
		sleep_ms(100);
	}
	handle.close();
	return false;
}

function release_lock() {
	if (lock_handle) {
		lock_handle.close();
		lock_handle = null;
	}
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

function find_singbox(stable_only) {
	if (!stable_only) {
		let c = uci.cursor();
		let selected = c.get('truba_proxy', 'settings', 'engine') || c.get('truba_proxy', 'global', 'engine');
		let beta = ENGINE_RAW_VARIANTS[BETA_ENGINE].bin;
		if (selected == BETA_ENGINE && fs.access(beta, 'x'))
			return beta;
	}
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

// Stock sing-box reports only the upstream version, while feeds also use -rN.
function installed_feed_release(pkg, version) {
	let mgr = detect_pkg_mgr();
	if (!mgr || !version)
		return null;
	let cmd = mgr == 'apk' ? 'apk --no-network list --installed ' : 'opkg list-installed ';
	let out = trim(run_cmd(cmd + sh_quote(pkg) + ' 2>/dev/null') || '');
	let prefix = pkg + (mgr == 'apk' ? '-' : ' - ');
	if (index(out, prefix) != 0)
		return null;
	let release = split(substr(out, length(prefix)), ' ')[0];
	return (release == version || index(release, version + '-') == 0) ? release : null;
}

function detect_engine(stable_only) {
	let r = { found: false, path: null, version: null, version_family: null, engine_variant: null, release: null, tags: [], features: {} };
	let bin = find_singbox(stable_only);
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
	let is_podkop = index(low, '-pdk-r') >= 0 || index(low, 'podkop') >= 0 || index(bin, 'podkop') >= 0 || is_pkg_installed('podkop-engine') || is_pkg_installed('podkop-engine-full');
	let is_tiny = is_pkg_installed('sing-box-tiny');
	if (raw_meta) {
		r.engine_variant = raw_meta.variant;
		r.release = raw_meta.release || null;
	} else if (bin == ENGINE_RAW_VARIANTS[BETA_ENGINE].bin) {
		r.engine_variant = BETA_ENGINE;
	} else if (is_ext) {
		r.engine_variant = is_lite ? 'sing-box-extended-lite' : 'sing-box-extended';
	} else if (is_lx) {
		r.engine_variant = 'sing-box-lx';
	} else if (is_podkop) {
		r.engine_variant = is_pkg_installed('podkop-engine-full') ? 'podkop-engine-full' : 'podkop-engine-slim';
	} else {
		r.engine_variant = is_tiny ? 'sing-box-tiny' : 'sing-box';
		r.release = installed_feed_release(r.engine_variant, r.version);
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
		// Ignore short-lived helper invocations (rule-set decompile, check, version, format)
		let cmdraw = null;
		try { cmdraw = fs.readfile('/proc/' + pid + '/cmdline'); } catch (e) { cmdraw = null; }
		if (cmdraw != null && cmdraw != '') {
			let args = split(cmdraw, '\0');
			let sub = (length(args) > 1) ? trim(args[1]) : '';
			if (sub == 'rule-set' || sub == 'check' || sub == 'version' || sub == 'format' || sub == 'tools' || sub == 'geoip' || sub == 'geosite')
				continue;
		}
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
	return run_cmd_status('nft -t list table inet ' + NFT_TABLE + ' >/dev/null 2>&1') == 0;
}

function singbox_nft_table_exists() {
	return run_cmd_status('nft -t list table inet ' + SINGBOX_NFT_TABLE + ' >/dev/null 2>&1') == 0;
}

function fw4_table_exists() {
	return run_cmd_status('nft -t list table inet fw4 >/dev/null 2>&1') == 0;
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
	// In tun_auto mode, sing-box natively installs /etc/nftables.d/0-sing-box-auto-redirect.nft in fw4.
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

function remove_fw4_offload_rules(actions) {
	let out = run_cmd('nft -a list chain inet fw4 forward 2>/dev/null') || '';
	let lines = split(out, '\n');
	let removed = 0;
	for (let k = 0; k < length(lines); k++) {
		if (index(lines[k], 'comment "truba_proxy_offload"') < 0)
			continue;
		let h = match(lines[k], / handle ([0-9]+)[ \t]*$/);
		if (h && run_cmd_status('nft delete rule inet fw4 forward handle ' + h[1] + ' >/dev/null 2>&1') == 0)
			removed++;
	}
	if (removed > 0 && type(actions) == 'array')
		push(actions, 'nft: removed ' + removed + ' truba_proxy_offload fw4 rules');
}

function sync_fw4_offload_rules(net, actions, op) {
	if (!fw4_table_exists())
		return;
	remove_fw4_offload_rules(actions);
	let omode = (net && net.offload_mode) ? net.offload_mode : 'auto';
	if (omode == 'off')
		return;
	let fw4_dump = run_cmd('nft list table inet fw4 2>/dev/null') || '';
	let has_ft = (index(fw4_dump, 'flowtable ') >= 0);
	let uci_sw = false;
	try {
		let fc = uci.cursor();
		uci_sw = (fc.get('firewall', '@defaults[0]', 'flow_offloading') == '1');
	} catch (e) {}
	if (omode == 'auto' && !has_ft && !uci_sw)
		return;
	// In tun_auto mode, sing-tun stamps DIRECT UDP/ICMP flows with output_mark (0x40).
	// Match input_mark (0x10) so proxied flows bypass offloading while direct UDP/TCP stay eligible!
	let off_mask = (net && net.mode == 'tun_auto')
		? sprintf('0x%x', int(net.tun_auto_input_mark_int || AUTO_REDIRECT_INPUT_MARK))
		: MARK_MASK_HEX;
	let rules = [
		'ct mark & ' + off_mask + ' != 0 ct state established,related accept',
		'meta mark & ' + off_mask + ' != 0 ct state established,related accept'
	];
	if (net && net.fakeip_v4 && is_valid_cidr(net.fakeip_v4)) {
		push(rules, 'ip daddr ' + net.fakeip_v4 + ' ct state established,related accept');
		push(rules, 'ip saddr ' + net.fakeip_v4 + ' ct state established,related accept');
	}
	if (net && net.fakeip_v6 && is_valid_cidr(net.fakeip_v6)) {
		push(rules, 'ip6 daddr ' + net.fakeip_v6 + ' ct state established,related accept');
		push(rules, 'ip6 saddr ' + net.fakeip_v6 + ' ct state established,related accept');
	}
	let ok_cnt = 0;
	let fail_cnt = 0;
	for (let i = 0; i < length(rules); i++) {
		let res = run_cmd_capture('nft ' + sh_quote('insert rule inet fw4 forward ' + rules[i] + ' comment "truba_proxy_offload"') + ' 2>&1');
		if (res.rc == 0) {
			ok_cnt++;
			if (type(actions) == 'array')
				push(actions, 'nft: inserted fw4 forward ' + rules[i]);
		} else {
			fail_cnt++;
			if (type(actions) == 'array')
				push(actions, 'nft: failed to insert fw4 forward ' + rules[i]);
		}
	}
	panel_log(op || 'apply-net', 'fw4-offload', fail_cnt > 0 ? 'warn' : 'ok',
		'Правила обхода fw4 offload: добавлено ' + ok_cnt + (fail_cnt > 0 ? (', ошибок ' + fail_cnt) : '') + ' (режим ' + omode + ')', '');
}

function detect_offload_state(cfg, net) {
	let g = (cfg && cfg.global) ? cfg.global : {};
	let mode_cfg = (net && net.offload_mode) ? net.offload_mode : (g.offload_mode || 'auto');
	let active_mode = (net && net.mode) ? net.mode : (g.intercept_mode || 'tproxy');

	let fw_sw = false;
	let fw_hw = false;
	try {
		let fc = uci.cursor();
		fw_sw = (fc.get('firewall', '@defaults[0]', 'flow_offloading') == '1');
		fw_hw = (fc.get('firewall', '@defaults[0]', 'flow_offloading_hw') == '1');
	} catch (e) {}

	let fw4_dump = run_cmd('nft list table inet fw4 2>/dev/null') || '';
	let fw4_flowtable = (index(fw4_dump, 'flowtable ') >= 0);
	let fw4_hw_flag = (index(fw4_dump, 'flags offload') >= 0);

	let fwd_out = run_cmd('nft -a list chain inet fw4 forward 2>/dev/null') || '';
	let fwd_lines = split(fwd_out, '\n');
	let fw4_bypass_count = 0;
	for (let i = 0; i < length(fwd_lines); i++) {
		if (index(fwd_lines[i], 'comment "truba_proxy_offload"') >= 0)
			fw4_bypass_count++;
	}
	let fw4_bypass_active = (fw4_bypass_count > 0);

	let offload_conns = 0;
	let hw_offload_conns = 0;
	let ct_raw = null;
	try { ct_raw = fs.readfile('/proc/net/nf_conntrack'); } catch (e) { ct_raw = null; }
	if (type(ct_raw) == 'string' && ct_raw != '') {
		let ct_lines = split(ct_raw, '\n');
		for (let i = 0; i < length(ct_lines); i++) {
			let l = ct_lines[i];
			if (index(l, '[OFFLOAD]') >= 0)
				offload_conns++;
			if (index(l, '[HW_OFFLOAD]') >= 0)
				hw_offload_conns++;
		}
	}

	let cpu_raw = '';
	try { cpu_raw = fs.readfile('/proc/cpuinfo') || ''; } catch (e) { cpu_raw = ''; }
	let cpu_lines = split(cpu_raw, '\n');
	let crypto_caps = [];
	let crypto_seen = {};
	let cap_names = ['aes', 'pmull', 'sha1', 'sha2', 'avx2', 'aesni'];
	for (let i = 0; i < length(cpu_lines); i++) {
		let cl = lc(cpu_lines[i]);
		if (index(cl, 'features') < 0 && index(cl, 'flags') < 0)
			continue;
		let toks = split(cl, /[ \t:]+/);
		for (let k = 0; k < length(toks); k++) {
			let tok = toks[k];
			for (let j = 0; j < length(cap_names); j++) {
				let cn = cap_names[j];
				if (tok == cn && !exists(crypto_seen, cn)) {
					crypto_seen[cn] = true;
					push(crypto_caps, uc(cn));
				}
			}
		}
	}
	let hw_crypto = (length(crypto_caps) > 0);
	let hw_crypto_label = hw_crypto ? join(', ', crypto_caps) : 'Нет';

	let tfo_raw = read_trimmed('/proc/sys/net/ipv4/tcp_fastopen');
	let tcp_fastopen_sysctl = (tfo_raw != null && tfo_raw != '') ? int(tfo_raw) : 0;
	let congestion_control = read_trimmed('/proc/sys/net/ipv4/tcp_congestion_control') || '';

	let offload_enabled = (fw_sw || fw_hw || fw4_flowtable);
	let compatible = true;
	let verdict = 'ok';
	let note = 'Flow Offloading выключен в OpenWrt — конфликтов с перехватом нет.';
	if (offload_enabled) {
		if (mode_cfg == 'off') {
			compatible = !fw_hw;
			verdict = 'warn';
			note = 'Flow Offloading активен в fw4, но адаптация offload_mode=off отключена — трафик может обходить прокси.';
		} else if (!fw4_bypass_active) {
			compatible = false;
			verdict = 'warn';
			note = 'Flow Offloading активен, но защитные правила truba_proxy_offload в fw4 отсутствуют (нажмите «Применить»).';
		} else if (fw_hw || fw4_hw_flag) {
			compatible = (active_mode == 'tun' || active_mode == 'tun_auto');
			verdict = (active_mode == 'tproxy') ? 'warn' : 'ok';
			note = (active_mode == 'tproxy')
				? ('Активирован HW Flow Offload + правила обхода (' + fw4_bypass_count + '), но аппаратный offload может конфликтовать с TPROXY — при проблемах используйте TUN или отключите HW Offload.')
				: (active_mode == 'tun_auto'
					? ('HW Flow Offload активен: проксируемые потоки защищены по input_mark (' + fw4_bypass_count + ' правил), прямой трафик (включая UDP) остаётся в offload.')
					: ('HW Flow Offload активен с правилами обхода truba_proxy_offload (' + fw4_bypass_count + ') в режиме TUN.'));
		} else {
			compatible = true;
			verdict = 'ok';
			note = (active_mode == 'tun_auto')
				? ('SW Flow Offload активен: проксируемые потоки защищены по input_mark (' + fw4_bypass_count + ' правил), прямой трафик остаётся в offload.')
				: ('SW Flow Offload активен; правила обхода truba_proxy_offload (' + fw4_bypass_count + ') защищают прокси-потоки.');
		}
	} else if (fw4_bypass_active) {
		compatible = true;
		verdict = 'ok';
		note = 'Принудительные правила обхода offload активны (' + fw4_bypass_count + '), flowtable в fw4 не обнаружен.';
	}

	return {
		mode_cfg: mode_cfg,
		fw_sw: fw_sw,
		fw_hw: fw_hw,
		fw4_flowtable: fw4_flowtable,
		fw4_hw_flag: fw4_hw_flag,
		fw4_bypass_active: fw4_bypass_active,
		fw4_bypass_count: fw4_bypass_count,
		offload_conns: offload_conns,
		hw_offload_conns: hw_offload_conns,
		hw_crypto: hw_crypto,
		hw_crypto_label: hw_crypto_label,
		tcp_fastopen_sysctl: tcp_fastopen_sysctl,
		congestion_control: congestion_control,
		compatible: compatible,
		verdict: verdict,
		note: note
	};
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

// Older net.json snapshots may not report the global RU rule.
function ru_direct_changed(net, g) {
	let rb = (net.scope_diag || {}).ru_bypass || {};
	return (rb.exclude_ru_default != null && rb.exclude_ru_default != (g.exclude_ru_default != '0')) ||
		(net.exclude_ru_priority != g.exclude_ru_priority);
}

function cached_engine_updates(eng) {
	let cached = read_json_file(ENGINE_UPDATES_CACHE_PATH);
	if (!cached || !cached.ok || type(cached.items) != 'object' ||
		cached.installed_variant != eng.engine_variant || cached.installed_version != eng.version ||
		cached.installed_release != eng.release)
		return null;
	let active = eng.found ? cached.items[eng.engine_variant] : null;
	if (active && active.latest_tag) {
		active.compare = compare_engine_versions(eng.release || eng.version, active.latest_tag);
		active.update_available = !active.error && active.arch_supported != false && active.compare == -1;
	}
	return cached;
}

function fast_tun_auto_status_compat(full, net, caps) {
	// Lightweight polling check: NEVER decompresses .srs rule-sets or enumerates 25k+ CIDRs inside rpcd getStatus.
	let g = (full && full.global) ? full.global : {};
	let cached = (type(net) == 'object' && type(net.tun_auto_compat_summary) == 'object') ? net.tun_auto_compat_summary : null;
	let fakeip = (g.dns_mode || 'fakeip') == 'fakeip';
	let raw_scope = (g.intercept_scope == 'all') ? 'all' : 'selective';
	let rtm = g.router_traffic_mode || 'sections';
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
	if (raw_scope == 'selective' && !fakeip) {
		push(blocking, {
			code: 'realip_selective_nftset_unsupported',
			title: 'Real-IP Selective (dnsmasq nftset) несовместим с TUN Auto Redirect',
			detail: 'Нативный auto_redirect в sing-box использует собственные адресные наборы (route_address_set) и не читает динамические наборы @proxy_dyn4/6 от dnsmasq. Скрытый откат на полный перехват не выполняется.',
			recommendation: 'Переключите DNS на FakeIP или используйте режим TPROXY / TUN Manual.'
		});
	}
	if (raw_scope == 'selective' && rtm == 'proxy') {
		push(blocking, {
			code: 'router_proxy_in_selective',
			title: 'Принудительный прокси для трафика роутера конфликтует с Selective Auto Redirect',
			detail: 'route_address/route_address_set в sing-box применяются одинаково к LAN (prerouting) и роутеру (output). В режиме Selective трафик роутера на обычные IP обойдёт прокси.',
			recommendation: 'Выберите router_traffic_mode=sections (рекомендуется) или явно переключите intercept_scope=all.'
		});
	}
	if (raw_scope == 'selective') {
		let fp_cnt = 0;
		let cps = (full && full.client_policies) ? full.client_policies : [];
		for (let i = 0; i < length(cps); i++) {
			let p = cps[i];
			if (p && (p.mode == 'outbound' || p.mode == 'proxy' || p.mode == 'section' || p.mode == 'block'))
				fp_cnt++;
		}
		if (fp_cnt > 0) {
			push(blocking, {
				code: 'full_proxy_clients_in_selective',
				title: 'Политики полного проксирования клиентов несовместимы с Selective Auto Redirect',
				detail: 'Обнаружено клиентов с полным проксированием/блокировкой: ' + fp_cnt + '.',
				recommendation: 'Используйте TPROXY / TUN Manual или явно переключите охват на intercept_scope=all.'
			});
		}
		let port_cnt = 0;
		let prs = (full && full.port_rules) ? full.port_rules : [];
		for (let i = 0; i < length(prs); i++) {
			let r = prs[i];
			if (r && r.enabled != '0' && r.action != 'direct')
				port_cnt++;
		}
		if (port_cnt > 0) {
			push(blocking, {
				code: 'port_rules_in_selective',
				title: 'Проксируемые правила по портам несовместимы с Selective Auto Redirect',
				detail: 'Активных портовых правил: ' + port_cnt + '.',
				recommendation: 'Используйте TPROXY / TUN Manual или переключитесь на intercept_scope=all.'
			});
		}
	}
	if (cached && cached.use_rs_include != null) {
		return {
			compatible: length(blocking) == 0 && (cached.compatible != false || raw_scope != (net.intercept_scope || 'selective') || (g.dns_mode || 'fakeip') != (net.dns_mode || 'fakeip')),
			blocking: blocking,
			warnings: warnings,
			effective_scope: (raw_scope == 'selective' && fakeip) ? 'selective_fakeip' : raw_scope,
			use_rs_include: cached.use_rs_include == true,
			include_count_v4: int(cached.include_count_v4 || 0),
			include_count_v6: int(cached.include_count_v6 || 0),
			route_exclude_address: cached.route_exclude_address || [],
			include_ifaces: cached.include_ifaces || [],
			exclude_ifaces: cached.exclude_ifaces || [],
			exclude_macs: cached.exclude_macs || [],
			cached_summary: true
		};
	}
	return {
		compatible: length(blocking) == 0,
		blocking: blocking,
		warnings: warnings,
		effective_scope: (raw_scope == 'selective' && fakeip) ? 'selective_fakeip' : raw_scope,
		use_rs_include: (type(net) == 'object' && net.tun_auto_rs_include == true),
		include_count_v4: (type(net) == 'object' && net.proxy_cidrs_count != null) ? int(net.proxy_cidrs_count) : 0,
		include_count_v6: 0,
		route_exclude_address: [],
		include_ifaces: [],
		exclude_ifaces: [],
		exclude_macs: [],
		cached_summary: false
	};
}

function quick_tun_auto_status_compat(full, eng, net, caps, precomputed_sel) {
	let g = (full && full.global) ? full.global : {};
	let ctx = {
		engine: eng,
		low_ram: caps.low_ram_effective == true,
		ipv6_available: detect_ipv6_available(),
		clock: get_router_clock(),
		neigh: collect_neighbors(),
		catalog: load_catalog(),
		current_net: net,
		rs: {}
	};
	let W = [];
	let E = [];
	let ob = build_outbounds(full, ctx, W, E);
	let fakeip = (g.dns_mode || 'fakeip') == 'fakeip';
	let v6_eff = ((g.ipv6_mode || 'prefer_v4') != 'disable') && ctx.ipv6_available;
	let sel = precomputed_sel || analyze_selective_scope(full, ctx, ob, fakeip, v6_eff, W);
	let sched_plan = compute_schedule_plan(full, ctx, sel.effective_scope, W);
	return summarize_tun_auto_compat(check_tun_auto_compatibility(full, ctx, ob, sel, caps, sched_plan));
}

function cmd_status() {
	let full = get_raw_config();
	let g = full.global || read_cfg();
	let eng = detect_engine();
	let arch = detect_openwrt_arch();
	let pid = managed_pid();
	let net = read_json_file(RUN_DIR + '/net.json');
	let dm_info = inspect_dnsmasq();
	let low_eff = is_low_ram_effective(g);
	let raw_cfg_mode = g.intercept_mode || 'tproxy';
	if (raw_cfg_mode != 'tproxy' && raw_cfg_mode != 'tun' && raw_cfg_mode != 'tun_auto')
		raw_cfg_mode = 'tproxy';
	let cfg_mode = (low_eff && raw_cfg_mode == 'tun') ? 'tproxy' : raw_cfg_mode;
	let tun_auto_caps = detect_tun_auto_capabilities(eng, full, net);
	let tun_auto_compat = null;
	if (raw_cfg_mode == 'tun_auto' || (net && net.mode == 'tun_auto')) {
		try { tun_auto_compat = fast_tun_auto_status_compat(full, net, tun_auto_caps); } catch (e) { tun_auto_compat = null; }
	}
	let cfg_scope = g.intercept_scope || 'selective';
	let cfg_dns_mode = g.dns_mode || 'fakeip';
	let eff_scope = (net && net.effective_scope)
		? net.effective_scope
		: ((cfg_scope == 'all') ? 'all' : ((cfg_dns_mode == 'fakeip') ? 'selective_fakeip' : 'all_fallback'));
	let eff_reason_code = (net && type(net.effective_scope_reason_code) == 'string')
		? net.effective_scope_reason_code
		: ((net && type(net.scope_diag) == 'object' && net.scope_diag.reason_code) ? net.scope_diag.reason_code : '');
	let eff_reason = (net && type(net.effective_scope_reason) == 'string')
		? net.effective_scope_reason
		: ((net && type(net.scope_diag) == 'object' && (net.scope_diag.reason_detail || net.scope_diag.reason_title)) ? (net.scope_diag.reason_detail || net.scope_diag.reason_title) : '');
	let applied_match = true;
	if (pid > 0 && type(net) == 'object') {
		if ((net.mode || '') != cfg_mode) applied_match = false;
		if ((net.intercept_scope || 'selective') != cfg_scope) applied_match = false;
		if ((net.dns_mode || 'fakeip') != cfg_dns_mode) applied_match = false;
		if (int(net.udp_nat_max || 0) != int(g.udp_nat_max || 0)) applied_match = false;
		if ((net.skip_dnsmasq == true) != (g.skip_dnsmasq == '1')) applied_match = false;
		if ((net.dns_hijack == true) != (g.dns_hijack != '0')) applied_match = false;
		if (ru_direct_changed(net, g)) applied_match = false;
		if (cfg_mode == 'tun' || cfg_mode == 'tun_auto') {
			if ((net.tun_iface || 'singtun0') != (g.tun_iface || 'singtun0')) applied_match = false;
			if (int(net.tun_mtu || 1500) != int(g.tun_mtu || 1500)) applied_match = false;
			let configured_stack = cfg_mode == 'tun_auto' ? (g.tun_auto_stack || 'system') : (g.tun_stack || 'mixed');
			if ((net.tun_stack || configured_stack) != configured_stack) applied_match = false;
			if ((net.tun_multi_queue == true) != (configured_stack == 'native' && g.tun_multi_queue == '1')) applied_match = false;
		}
		if (cfg_mode == 'tun_auto') {
			if ((net.tun_auto_strict_route == true) != (g.tun_auto_strict_route == '1')) applied_match = false;
			if (int(net.tun_auto_table_index || AUTO_REDIRECT_TABLE) != tun_auto_caps.iproute2.table_index) applied_match = false;
			if (int(net.tun_auto_rule_index || AUTO_REDIRECT_RULE_INDEX) != tun_auto_caps.iproute2.rule_index) applied_match = false;
			if ((net.tun_auto_input_mark || '') != tun_auto_caps.marks.input_mark) applied_match = false;
			if ((net.tun_auto_output_mark || '') != tun_auto_caps.marks.output_mark) applied_match = false;
			if (int(net.tun_auto_nfqueue || 0) != int(g.tun_auto_nfqueue || 0)) applied_match = false;
			if (tun_auto_caps.sb_reset_mark && net.tun_auto_reset_mark != tun_auto_caps.marks.reset_mark) applied_match = false;
			if (tun_auto_caps.sb_fallback_rule && int(net.tun_auto_fallback_rule_index || 0) != tun_auto_caps.iproute2.fallback_rule_index) applied_match = false;
		}
	}
	let sched_rules = full.schedule_rules || [];
	let sched_active_cnt = 0;
	if (length(sched_rules) > 0) {
		let clk = get_router_clock();
		for (let r in sched_rules) {
			if (eval_schedule_rule(r, clk).active)
				sched_active_cnt++;
		}
	}
	let cron_raw = fs.readfile(CRON_FILE) || '';
	let sched_cron_act = index(cron_raw, CRON_TAG + ' sync-schedules') >= 0;
	emit({
		ok: true,
		mode: g.mode || 'external',
		enabled: g.enabled == '1',
		intercept_mode: (net && net.mode) ? net.mode : cfg_mode,
		active_intercept_mode: (pid > 0 && net && net.mode) ? net.mode : '',
		active_tun_stack: (pid > 0 && net) ? (net.tun_stack_effective || '') : '',
		intercept_scope: (net && net.intercept_scope) ? net.intercept_scope : cfg_scope,
		effective_scope: eff_scope,
		effective_scope_reason_code: eff_reason_code,
		effective_scope_reason: eff_reason,
		config_applied_match: applied_match,
		dns_mode: (net && net.dns_mode) ? net.dns_mode : cfg_dns_mode,
		dnsmasq_nftset: dm_info.has_nftset == true,
		dnsmasq_version: dm_info.version || '',
		proxy_cidrs_count: (net && net.proxy_cidrs_count != null) ? int(net.proxy_cidrs_count) : 0,
		nftset_domains_count: (net && net.nftset_domains_count != null) ? int(net.nftset_domains_count) : 0,
		schedules_count: length(sched_rules),
		schedules_active_count: sched_active_cnt,
		schedule_cron_active: sched_cron_act,
		engine: eng,
		arch: arch,
		engine_beta_supported: raw_arch_key(BETA_ENGINE, arch) != null,
		pkg_mgr: detect_pkg_mgr(),
		flash_free_kb: free_kb_for_dir('/etc'),
		engine_catalog: ENGINE_CATALOG,
		engine_updates: cached_engine_updates(eng),
		offload: detect_offload_state(full, net),
		mem_total_kb: read_memtotal_kb(),
		low_ram_mode: g.low_ram_mode || 'auto',
		low_ram_effective: low_eff,
		gomemlimit: g.gomemlimit != null ? g.gomemlimit : '',
		gomemlimit_effective: resolve_effective_gomemlimit(g),
		running: pid > 0,
		pid: pid,
		nft_table: nft_table_exists(),
		singbox_nft_table: singbox_nft_table_exists(),
		tun_auto_capabilities: tun_auto_caps,
		tun_auto_compat: tun_auto_compat,
		mode_availability: tun_auto_caps.mode_availability,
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

function read_tun_auto_owned() {
	let o = read_json_file(TUN_AUTO_OWNED_PATH);
	return (type(o) == 'object' && o.owned == true) ? o : null;
}

function write_tun_auto_owned(net) {
	if (!net || net.mode != 'tun_auto')
		return;
	ensure_dir(RUN_DIR);
	write_if_changed(TUN_AUTO_OWNED_PATH, sprintf('%.2J\n', {
		owned: true,
		tun_iface: net.tun_iface || 'singtun0',
		table_name: net.singbox_nft_table || SINGBOX_NFT_TABLE,
		fw4_file: net.fw4_auto_redirect_file || FW4_AUTO_REDIRECT_FILE,
		table_index: int(net.tun_auto_table_index || AUTO_REDIRECT_TABLE),
		rule_index: int(net.tun_auto_rule_index || AUTO_REDIRECT_RULE_INDEX),
		fallback_rule_index: int(net.tun_auto_fallback_rule_index || AUTO_REDIRECT_FALLBACK_RULE_INDEX),
		input_mark: net.tun_auto_input_mark || '0x10',
		output_mark: net.tun_auto_output_mark || '0x40',
		reset_mark: net.tun_auto_reset_mark || '',
		updated_at: time()
	}));
}

// Removes ONLY sing-box auto_redirect artifacts owned by Observatory (never touches foreign rules/tables).
function cleanup_singbox_redirect_pref1_rules(actions, family_flag, loopback_ip) {
	let out = run_cmd('ip ' + family_flag + ' rule show 2>/dev/null') || '';
	let lines = split(out, '\n');
	for (let i = 0; i < length(lines); i++) {
		let m = match(lines[i], /^1:[ \t]+from all lookup ([0-9]+)[ \t]*$/);
		if (!m)
			continue;
		let tbl = int(m[1]);
		if (tbl <= 255)
			continue;
		let rts = trim(run_cmd('ip ' + family_flag + ' route show table ' + tbl + ' 2>/dev/null') || '');
		if (rts == '')
			continue;
		let rlines = split(rts, '\n');
		let all_local_lb = true;
		for (let k = 0; k < length(rlines); k++) {
			let l = trim(rlines[k]);
			if (l == '') continue;
			if (substr(l, 0, length('local ' + loopback_ip)) != ('local ' + loopback_ip)) {
				all_local_lb = false;
				break;
			}
		}
		if (!all_local_lb)
			continue;
		run_cmd_status('ip ' + family_flag + ' rule del pref 1 lookup ' + tbl + ' >/dev/null 2>&1');
		run_cmd_status('ip ' + family_flag + ' route flush table ' + tbl + ' >/dev/null 2>&1');
		push(actions, 'ip' + (family_flag == '-6' ? ' -6' : '') + ': removed sing-tun loopback pref 1 table ' + tbl);
	}
}

function teardown_tun_auto(net_hint, actions) {
	let owned = read_tun_auto_owned();
	let is_owned = (owned != null) || (type(net_hint) == 'object' && net_hint.auto_redirect_owned == true);
	if (!is_owned)
		return;
	let tbl_name = (owned && owned.table_name) ? owned.table_name : ((net_hint && net_hint.singbox_nft_table) ? net_hint.singbox_nft_table : SINGBOX_NFT_TABLE);
	let fw4_file = (owned && owned.fw4_file) ? owned.fw4_file : ((net_hint && net_hint.fw4_auto_redirect_file) ? net_hint.fw4_auto_redirect_file : FW4_AUTO_REDIRECT_FILE);
	let tbl_idx = int((owned && owned.table_index) ? owned.table_index : ((net_hint && net_hint.tun_auto_table_index) ? net_hint.tun_auto_table_index : AUTO_REDIRECT_TABLE));
	let rule_idx = int((owned && owned.rule_index) ? owned.rule_index : ((net_hint && net_hint.tun_auto_rule_index) ? net_hint.tun_auto_rule_index : AUTO_REDIRECT_RULE_INDEX));
	let fb_idx = int((owned && owned.fallback_rule_index) ? owned.fallback_rule_index : ((net_hint && net_hint.tun_auto_fallback_rule_index) ? net_hint.tun_auto_fallback_rule_index : 0));

	if (run_cmd_status('nft -t list table inet ' + sh_quote(tbl_name) + ' >/dev/null 2>&1') == 0) {
		if (run_cmd_status('nft delete table inet ' + sh_quote(tbl_name) + ' >/dev/null 2>&1') == 0)
			push(actions, 'nft: deleted table inet ' + tbl_name);
	}

	let fams = ['-4', '-6'];
	for (let fi = 0; fi < length(fams); fi++) {
		let ff = fams[fi];
		for (let p = rule_idx; p <= rule_idx + 2; p++) {
			if (run_cmd_status('ip ' + ff + ' rule del pref ' + p + ' >/dev/null 2>&1') == 0)
				push(actions, 'ip' + (ff == '-6' ? ' -6' : '') + ': removed auto_redirect rule pref ' + p);
		}
		if (fb_idx > 0) {
			if (run_cmd_status('ip ' + ff + ' rule del pref ' + fb_idx + ' lookup ' + tbl_idx + ' >/dev/null 2>&1') == 0)
				push(actions, 'ip' + (ff == '-6' ? ' -6' : '') + ': removed auto_redirect fallback rule pref ' + fb_idx);
		}
		cleanup_singbox_redirect_pref1_rules(actions, ff, ff == '-6' ? '::1' : '127.0.0.1');
	}
	if (tbl_idx >= 100 && tbl_idx <= 65000) {
		let r4 = run_cmd_status('ip route flush table ' + tbl_idx + ' >/dev/null 2>&1');
		run_cmd_status('ip -6 route flush table ' + tbl_idx + ' >/dev/null 2>&1');
		if (r4 == 0)
			push(actions, 'ip: flushed auto_redirect table ' + tbl_idx);
	}

	if (fw4_file != '' && fs.access(fw4_file, 'r')) {
		let removed_fw4 = false;
		try { removed_fw4 = (fs.unlink(fw4_file) == true); } catch (e) { removed_fw4 = false; }
		if (removed_fw4) {
			push(actions, 'fw4: removed ' + fw4_file);
			let fw4_bin = find_bin(['/sbin/fw4', '/usr/sbin/fw4']);
			if (fw4_bin)
				run_cmd_status(sh_quote(fw4_bin) + ' reload >/dev/null 2>&1');
		}
	}

	try { fs.unlink(TUN_AUTO_OWNED_PATH); } catch (e) {}
}

function remove_nft(actions) {
	if (nft_table_exists()) {
		if (run_cmd_status('nft delete table inet ' + NFT_TABLE + ' >/dev/null 2>&1') == 0)
			push(actions, 'nft: deleted table inet ' + NFT_TABLE);
	}
	if (fw4_table_exists()) {
		remove_fw4_tun_rules(actions);
		remove_fw4_offload_rules(actions);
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
	let prev_net = read_json_file(RUN_DIR + '/net.json');
	teardown_tun_auto(prev_net, actions);
	remove_nft(actions);
	let tables = {};
	remove_ip_rules(actions, '-4', tables);
	remove_ip_rules(actions, '-6', tables);
	flush_routes(actions, tables);
	remove_dnsmasq_dropins(actions);
	try { fs.unlink(RUN_DIR + '/net.json'); } catch (e) {}
}

function apply_dnsmasq_dropin(dns_conf_path, actions) {
	let data = null;
	try { data = fs.readfile(dns_conf_path); } catch (e) { data = null; }
	if (data == null)
		return { ok: false, error: 'dnsmasq_config_missing', detail: dns_conf_path };
	let dirs = active_dnsmasq_dirs();
	let changed = false;
	for (let i = 0; i < length(dirs); i++) {
		let p = dirs[i] + '/' + DNS_DROPIN;
		let r = write_if_changed(p, data);
		if (r == null)
			return { ok: false, error: 'dnsmasq_config_write_failed', detail: p };
		if (r == true) {
			changed = true;
			push(actions, 'dnsmasq: updated ' + p);
		}
	}
	if (fs.access('/etc/init.d/dnsmasq', 'x')) {
		let action = changed ? 'restart' : 'reload';
		let rc = system(['/etc/init.d/dnsmasq', action]);
		if (rc != 0)
			return { ok: false, error: 'dnsmasq_' + action + '_failed', detail: 'rc=' + rc };
		push(actions, changed ? 'dnsmasq: restarted' : 'dnsmasq: reloaded to flush cache');
	}
	return { ok: true };
}

function stop_service_and_wait(prev_tun_iface, actions, op) {
	let had_pid = managed_pid();
	let tun_exists = function() { return prev_tun_iface && fs.access('/sys/class/net/' + prev_tun_iface, 'r'); };
	if (had_pid > 0 || tun_exists())
		panel_log(op, 'service-stop', 'info', 'Остановка текущего процесса sing-box перед запуском...', had_pid > 0 ? ('pid=' + had_pid) : '');
	run_init_unlocked('stop');
	let deadline = now_ms() + 5500;
	while (now_ms() < deadline) {
		if (managed_pid() <= 0 && !tun_exists())
			return true;
		sleep_ms(200);
	}
	let p_rem = managed_pid();
	if (p_rem > 0) {
		system(['kill', '-9', '' + p_rem]);
		sleep_ms(200);
		push(actions, 'service: forced kill stale pid ' + p_rem);
		panel_log(op, 'service-stop', 'warn', 'Принудительное завершение процесса sing-box (SIGKILL)', 'pid=' + p_rem);
	}
	return managed_pid() <= 0 && !tun_exists();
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

	if (net.mode == 'tun_auto') {
		// In TUN Auto Redirect mode, sing-box natively owns tun_iface, table inet sing-box,
		// iproute2 rules/routes, and fw4 accept rules. Do NOT add Observatory pref 200 rules or touch global sysctl.
		if (!fs.access('/dev/net/tun', 'r')) {
			let msg = 'Отсутствует /dev/net/tun (установите пакет kmod-tun)';
			push(actions, 'ip: ' + msg);
			panel_log(op_name, 'tun-auto-wait', 'error', 'Режим TUN Auto Redirect невозможен: отсутствует /dev/net/tun', msg);
			return { ok: false, error: 'tun_device_missing', detail: msg };
		}
		let iface = net.tun_iface || 'singtun0';
		let tbl_idx = int(net.tun_auto_table_index || AUTO_REDIRECT_TABLE);
		let rule_idx = int(net.tun_auto_rule_index || AUTO_REDIRECT_RULE_INDEX);
		panel_log(op_name, 'tun-auto-wait', 'info', 'Ожидание инициализации нативного auto_redirect (TUN ' + iface + ', table inet ' + SINGBOX_NFT_TABLE + ')...', '');
		let started = now_ms();
		let seen_pid = false;
		let ready = false;
		let last_why = '';
		while (now_ms() - started < TUN_WAIT_MS) {
			let pid = managed_pid();
			if (pid > 0)
				seen_pid = true;
			if (pid <= 0 && (seen_pid || now_ms() - started >= 10000)) {
				let logs = capture_singbox_crash_logs();
				let msg = seen_pid ? 'Процесс sing-box завершился при инициализации auto_redirect ' : 'Процесс sing-box не запустился при ожидании auto_redirect ';
				panel_log(op_name, 'tun-auto-wait', 'error', msg + iface, logs);
				return { ok: false, error: seen_pid ? 'sing_box_crashed' : 'process_not_started', detail: logs };
			}
			let has_if = fs.access('/sys/class/net/' + iface, 'r');
			let has_tbl = singbox_nft_table_exists();
			let rules_out = has_tbl ? (run_cmd('ip -4 rule show 2>/dev/null') || '') : '';
			let has_rule = (match(rules_out, regexp('(^|\\n)' + rule_idx + ':')) != null);
			let routes_out = has_tbl ? trim(run_cmd('ip -4 route show table ' + tbl_idx + ' 2>/dev/null') || '') : '';
			let has_route = (routes_out != '');
			if (pid > 0 && has_if && has_tbl && has_rule && has_route) {
				ready = true;
				break;
			}
			last_why = 'iface=' + has_if + ', table=' + has_tbl + ', rule=' + has_rule + ', route=' + has_route;
			sleep_ms(250);
		}
		if (!ready) {
			let logs = capture_singbox_crash_logs();
			let seconds = int(TUN_WAIT_MS / 1000);
			push(actions, 'ip: sing-box auto_redirect not ready within ' + seconds + 's (' + last_why + ')');
			panel_log(op_name, 'tun-auto-wait', 'error', 'sing-box auto_redirect не готов за ' + seconds + 'с (' + last_why + ')', logs);
			return { ok: false, error: 'tun_auto_timeout', detail: last_why + '\n' + logs };
		}
		push(actions, 'ip: verified native sing-box auto_redirect (' + iface + ', table ' + tbl_idx + ', rule pref ' + rule_idx + ')');
		panel_log(op_name, 'ip-routing', 'ok', 'Нативный sing-box auto_redirect активен (' + iface + ', table ' + tbl_idx + ', rule ' + rule_idx + ')', '');
		return { ok: true };
	}

	// TUN Manual mode
	if (!fs.access('/dev/net/tun', 'r')) {
		let msg = 'Отсутствует /dev/net/tun (установите пакет kmod-tun)';
		push(actions, 'ip: ' + msg);
		panel_log(op_name, 'tun-wait', 'error', 'Режим TUN невозможен: отсутствует /dev/net/tun', msg);
		return { ok: false, error: 'tun_device_missing', detail: msg };
	}
	let iface = net.tun_iface || 'singtun0';
	panel_log(op_name, 'tun-wait', 'info', 'Ожидание поднятия TUN-интерфейса ' + iface + '...', '');
	let started = now_ms();
	let seen_pid = false;
	let tun_ready = false;
	while (now_ms() - started < TUN_WAIT_MS) {
		let pid = managed_pid();
		if (pid > 0)
			seen_pid = true;
		if (pid <= 0 && (seen_pid || now_ms() - started >= 10000)) {
			let logs = capture_singbox_crash_logs();
			let msg = seen_pid ? 'Процесс sing-box завершился при создании TUN ' : 'Процесс sing-box не запустился при ожидании TUN ';
			panel_log(op_name, 'tun-wait', 'error', msg + iface, logs);
			return { ok: false, error: seen_pid ? 'sing_box_crashed' : 'process_not_started', detail: logs };
		}
		if (fs.access('/sys/class/net/' + iface, 'r') && pid > 0) {
			tun_ready = true;
			break;
		}
		sleep_ms(200);
	}
	if (!tun_ready) {
		let logs = capture_singbox_crash_logs();
		let seconds = int(TUN_WAIT_MS / 1000);
		push(actions, 'ip: tun device ' + iface + ' did not appear within ' + seconds + 's');
		panel_log(op_name, 'tun-wait', 'error', 'TUN-интерфейс ' + iface + ' не появился за ' + seconds + ' секунд', logs);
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
	sync_fw4_offload_rules(net, actions, op_name);
	if (net && net.mode != 'tun_auto' && net.tcp_fast_open == true) {
		if (run_cmd_status('sysctl -w net.ipv4.tcp_fastopen=3 >/dev/null 2>&1') == 0)
			push(actions, 'sysctl: tcp_fastopen=3');
	}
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
	ctx.current_net = read_json_file(RUN_DIR + '/net.json');
	let rs_warnings = stage_res.warnings || [];
	if (prepare_rs) {
		panel_log(op_name, 'rulesets', 'info', 'Подготовка и проверка списков правил (rule-sets)...', '');
		let pr = prepare_rulesets(cfg, ctx, force_rs == true, '', function(step, idx, total) {
			let pct = total > 0 ? (10 + int((idx * 45) / total)) : 30;
			report(step, pct, 'rulesets');
		}, (offline_boot == 'skip_remote') ? 'skip_remote' : (offline_boot == true));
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
		if (built.tun_auto_include && type(built.tun_auto_include) == 'object') {
			ensure_dir(RS_DIR);
			let inc = built.tun_auto_include;
			if (write_if_changed(inc.json_path, inc.content) == null) {
				built.ok = false;
				push(built.errors, 'Не удалось записать ' + inc.json_path);
			} else if (compile_source_json(ctx, inc.json_path, inc.srs_path)) {
				let rdefs = (built.config && built.config.route && type(built.config.route.rule_set) == 'array') ? built.config.route.rule_set : [];
				for (let i = 0; i < length(rdefs); i++) {
					if (rdefs[i] && rdefs[i].tag == inc.tag) {
						rdefs[i].format = 'binary';
						rdefs[i].path = inc.srs_path;
						break;
					}
				}
				built.config_json = sprintf('%.2J\n', built.config);
			}
		}
		ensure_dir(STAGE_DIR);
		let files = [built.config_json, built.nft, built.dns_conf, sprintf('%.2J\n', built.net)];
		for (let i = 0; i < length(STAGE_FILES); i++) {
			let path = STAGE_DIR + '/' + STAGE_FILES[i];
			if (write_if_changed(path, files[i]) == null) {
				built.ok = false;
				push(built.errors, 'Не удалось записать ' + path);
			}
		}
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

function read_nfqueue(queue, pid) {
	let raw = null;
	try { raw = fs.readfile('/proc/net/netfilter/nfnetlink_queue'); } catch (e) {}
	let result = { number: queue, readable: raw != null, bound: false, owned: false };
	for (let line in split(raw || '', '\n')) {
		let fields = split(trim(line), /[ \t]+/);
		if (length(fields) < 7 || int(fields[0]) != queue) continue;
		result.bound = true;
		result.pending = int(fields[2]);
		result.kernel_dropped = int(fields[5]);
		result.userspace_dropped = int(fields[6]);
		let port = fields[1];
		if (pid <= 0) break;
		let netlink = read_trimmed('/proc/net/netlink') || '';
		for (let socket in split(netlink, '\n')) {
			let cols = split(trim(socket), /[ \t]+/);
			if (length(cols) < 10 || cols[1] != '12' || cols[2] != port) continue;
			let fd_dir = '/proc/' + pid + '/fd';
			for (let fd in (fs.lsdir(fd_dir) || [])) {
				if (fs.readlink(fd_dir + '/' + fd) == 'socket:[' + cols[9] + ']') {
					result.owned = true;
					break;
				}
			}
			break;
		}
		break;
	}
	return result;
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

	if (net_meta && net_meta.mode == 'tun_auto' && int(net_meta.tun_auto_nfqueue || 0) > 0) {
		let queue = read_nfqueue(int(net_meta.tun_auto_nfqueue), managed_pid());
		if (queue.bound && !queue.owned) {
			let detail = 'Очередь NFQUEUE ' + queue.number + ' занята другим слушателем';
			checks.nfqueue = { ok: false, error: detail };
			push(errors, detail);
		}
	}
	if (net_meta && (net_meta.mode == 'tun' || net_meta.mode == 'tun_auto')) {
		report('Проверка доступности /dev/net/tun...', 66, 'validate-tun');
		if (!fs.access('/dev/net/tun', 'r')) {
			let tun_err = 'Режим ' + (net_meta.mode == 'tun_auto' ? 'TUN Auto Redirect' : 'TUN') + ' невозможен: отсутствует /dev/net/tun (установите пакет kmod-tun или переключитесь на TPROXY)';
			checks.tun = { ok: false, skipped: false, error: tun_err };
			push(errors, tun_err);
			panel_log(op_name, 'validate-tun', 'error', 'Не найден /dev/net/tun для режима ' + net_meta.mode, tun_err);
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
		} else if (net_meta && net_meta.mode == 'tun_auto') {
			let probe_nat = 'table inet _truba_nat_probe {\n\tchain pre { type nat hook prerouting priority dstnat; policy accept; }\n}\n';
			let pr = run_cmd_capture('printf %s ' + sh_quote(probe_nat) + ' | ' + sh_quote(nft) + ' -c -f - 2>&1');
			if (pr.rc != 0) {
				let nat_err = 'Ядро/nftables не поддерживает inet nat prerouting для Auto Redirect: ' + trim(pr.out || 'nft nat probe failed');
				checks.nft = { ok: false, skipped: false, error: nat_err };
				push(errors, 'nft -c (inet nat): ' + nat_err);
				panel_log(op_name, 'validate-nft', 'error', 'Проверка поддержки inet nat для TUN Auto Redirect не пройдена', nat_err);
			} else {
				panel_log(op_name, 'validate-nft', 'ok', 'Проверка правил nftables и inet nat пройдена', trim(res.out || ''));
			}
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

function swap_dir(src_dir, dst_dir) {
	ensure_dir(dst_dir);
	for (let i = 0; i < length(STAGE_FILES); i++) {
		let f = STAGE_FILES[i];
		if (!copy_file_atomic(src_dir + '/' + f, dst_dir + '/' + f))
			return false;
	}
	return true;
}

function backup_to_last_good(actions) {
	if (!swap_dir(RUN_DIR, LAST_GOOD_DIR)) {
		try { fs.unlink(LAST_GOOD_DIR + '/config.json'); } catch (e) {}
		return false;
	}
	push(actions, 'backup: saved current config to last_good');
	return true;
}

function normalize_clash_listen_base(raw_listen) {
	let listen = trim('' + (raw_listen || '127.0.0.1:9090'));
	if (listen == '')
		return '';
	let scheme = 'http://';
	let sm = match(listen, /^(https?:\/\/)(.*)$/i);
	if (sm) {
		scheme = lc(sm[1]);
		listen = sm[2];
	}
	// Strip trailing path/slash if provided
	let sl = index(listen, '/');
	if (sl >= 0)
		listen = substr(listen, 0, sl);
	if (substr(listen, 0, 1) == ':')
		listen = '127.0.0.1' + listen;
	else if (substr(listen, 0, 8) == '0.0.0.0:')
		listen = '127.0.0.1:' + substr(listen, 8);
	else if (substr(listen, 0, 5) == '[::]:')
		listen = '127.0.0.1:' + substr(listen, 5);
	else if (substr(listen, 0, 3) == ':::' || substr(listen, 0, 2) == '*:')
		listen = '127.0.0.1:' + substr(listen, substr(listen, 0, 3) == ':::' ? 3 : 2);
	return scheme + listen;
}

function probe_clash_api(config) {
	let api = (config.experimental || {}).clash_api || {};
	let listen = api.external_controller || '';
	if (listen == '')
		return true;
	let curl = find_bin(['/usr/bin/curl']);
	if (!curl)
		return true;
	let hdr = '';
	if (api.secret)
		hdr = ' -H ' + sh_quote('Authorization: Bearer ' + api.secret);
	let url = normalize_clash_listen_base(listen) + '/version';
	return run_cmd_status(sh_quote(curl) + ' -fsS --max-time 2' + hdr + ' ' + sh_quote(url) + ' >/dev/null 2>&1') == 0;
}

function tun_multi_queue_live(iface) {
	let flags = read_trimmed('/sys/class/net/' + iface + '/tun_flags') || '';
	return (int(flags, 16) & 0x0100) != 0;
}

function health_check(config, net, op) {
	let op_name = op || 'apply';
	let last_pid = 0;
	let stable = 0;
	let last_tun_ok = true;
	let last_auto_ok = true;
	let last_api_ok = false;
	for (let i = 0; i < 30; i++) {
		sleep_ms(1000);
		let pid = managed_pid();
		if (pid > 0) {
			stable = (pid == last_pid) ? stable + 1 : 1;
			last_pid = pid;
			last_tun_ok = (net.mode != 'tun' && net.mode != 'tun_auto') || fs.access('/sys/class/net/' + (net.tun_iface || 'singtun0'), 'r');
			if (last_tun_ok && net.tun_multi_queue == true)
				last_tun_ok = tun_multi_queue_live(net.tun_iface || 'singtun0');
			if (net.mode == 'tun_auto') {
				let r_idx = int(net.tun_auto_rule_index || AUTO_REDIRECT_RULE_INDEX);
				let t_idx = int(net.tun_auto_table_index || AUTO_REDIRECT_TABLE);
				let rules_out = run_cmd('ip -4 rule show 2>/dev/null') || '';
				let rts_out = trim(run_cmd('ip -4 route show table ' + t_idx + ' 2>/dev/null') || '');
				last_auto_ok = singbox_nft_table_exists() &&
					(match(rules_out, regexp('(^|\\n)' + r_idx + ':')) != null) &&
					(rts_out != '');
			} else {
				last_auto_ok = true;
			}
			last_api_ok = probe_clash_api(config);
			if (stable >= 3 && last_tun_ok && last_auto_ok && last_api_ok) {
				panel_log(op_name, 'health-check', 'ok', 'Проверка работоспособности пройдена (PID ' + pid + ', ' + (i + 1) + 'с)', '');
				return { ok: true, pid: pid, elapsed_s: i + 1 };
			}
		} else if (last_pid > 0) {
			let logs = capture_singbox_crash_logs();
			panel_log(op_name, 'health-check', 'error', 'Процесс sing-box упал во время проверки запуска', logs);
			return { ok: false, error: 'process_crashed', detail: logs, elapsed_s: i + 1 };
		}
	}
	let logs = capture_singbox_crash_logs();
	let err = last_pid > 0 ? 'health_check_timeout' : 'process_not_started';
	let why = last_pid > 0 ? (' (tun_ok=' + last_tun_ok + ', auto_ok=' + last_auto_ok + ', api_ok=' + last_api_ok + ')') : '';
	panel_log(op_name, 'health-check', 'error', (last_pid > 0 ? 'Таймаут проверки готовности sing-box (30с)' : 'Процесс sing-box не запустился') + why, logs);
	return { ok: false, error: err, detail: logs, elapsed_s: 30 };
}

function apply_runtime_net(net, actions, op) {
	let routing = apply_ip_routing(net, actions, op);
	if (!routing.ok)
		return routing;
	let firewall = apply_nft(RUN_DIR + '/truba_proxy.nft', actions, net, op);
	if (!firewall.ok)
		return firewall;
	if (net.skip_dnsmasq == true) {
		remove_dnsmasq_dropins(actions);
		push(actions, 'dnsmasq: skipped (skip_dnsmasq=1)');
		panel_log(op, 'dnsmasq', 'info', 'Конфигурация dnsmasq пропущена (skip_dnsmasq=1)', '');
		return { ok: true };
	}
	let dns = apply_dnsmasq_dropin(RUN_DIR + '/truba_proxy_dns.conf', actions);
	panel_log(op, 'dnsmasq', dns.ok ? 'ok' : 'error',
		dns.ok ? 'Конфигурация dnsmasq обновлена' : 'Ошибка применения конфигурации dnsmasq',
		dns.ok ? '' : (dns.error + ': ' + (dns.detail || '')));
	return dns;
}

function start_runtime(config, net, actions, op, report) {
	if (net && net.mode == 'tun_auto')
		write_tun_auto_owned(net);
	let rc = run_init_unlocked('start');
	if (rc != 0) {
		let detail = 'rc=' + rc;
		panel_log(op, 'service-start', 'error', 'Не удалось запустить сервис truba_proxy', detail);
		return { ok: false, error: 'service_start_failed', detail: detail };
	}
	push(actions, 'service: requested truba_proxy start');
	panel_log(op, 'service-start', 'info', 'Запрошен запуск сервиса truba_proxy (sing-box)', '');
	if (report)
		report('Применение маршрутов, nftables и DNS...', 90, 'ip-routing');
	let result = apply_runtime_net(net, actions, op);
	if (!result.ok)
		return result;
	if (report)
		report('Проверка работоспособности прокси...', 95, 'health-check');
	return health_check(config, net, op);
}

function rollback_last_good(actions, op, current_net) {
	let config = read_json_file(LAST_GOOD_DIR + '/config.json');
	let net = read_json_file(LAST_GOOD_DIR + '/net.json');
	let current_iface = (current_net && (current_net.mode == 'tun' || current_net.mode == 'tun_auto')) ? (current_net.tun_iface || 'singtun0') : '';
	let result = { ok: false, error: 'last_good_missing' };
	try {
		if (type(config) == 'object' && type(net) == 'object') {
			panel_log(op, 'rollback', 'warn', 'Откат к последней рабочей конфигурации (last_good)...', '');
			if (!stop_service_and_wait(current_iface, actions, op)) {
				result.error = 'service_stop_failed';
			} else {
				teardown_tun_auto(current_net, actions);
				if (!swap_dir(LAST_GOOD_DIR, RUN_DIR)) {
					result.error = 'last_good_copy_failed';
				} else {
					current_iface = (net.mode == 'tun' || net.mode == 'tun_auto') ? (net.tun_iface || 'singtun0') : '';
					result = start_runtime(config, net, actions, op, null);
				}
			}
		}
	} catch (e) {
		result = { ok: false, error: 'rollback_exception', detail: '' + e };
	}
	if (result.ok) {
		push(actions, 'rollback: restored last_good snapshot');
		panel_log(op, 'rollback', 'ok', 'Откат к last_good выполнен', '');
		return true;
	}
	panel_log(op, 'rollback', 'error', 'Откат не удался. Очистка сетевых правил прокси для прямого доступа', result.error + '\n' + (result.detail || ''));
	stop_service_and_wait(current_iface, actions, op);
	teardown_net(actions);
	try { fs.unlink(SCHED_SIG_FILE); } catch (e) {}
	return false;
}

function has_enabled_schedules(cfg) {
	let list = (cfg && type(cfg.schedule_rules) == 'array') ? cfg.schedule_rules : [];
	for (let i = 0; i < length(list); i++) {
		if (list[i] && list[i].enabled != '0')
			return true;
	}
	return false;
}

function do_sync_cron(cfg, actions) {
	let g = (cfg && cfg.global) ? cfg.global : {};
	let managed_on = (g.mode == 'managed' && g.enabled == '1');
	let update_active = (managed_on && g.auto_update_enabled != '0' && g.auto_update_cron && g.auto_update_cron != '');
	let sched_active = (managed_on && has_enabled_schedules(cfg));
	let any_active = (update_active || sched_active);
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
	if (update_active)
		push(kept, g.auto_update_cron + ' ' + CRON_TAG + ' update-all >/dev/null 2>&1');
	if (sched_active)
		push(kept, '* * * * * ' + CRON_TAG + ' sync-schedules >/dev/null 2>&1');
	let content = length(kept) ? (join('\n', kept) + '\n') : '';
	ensure_dir('/etc/crontabs');
	let changed = write_if_changed(CRON_FILE, content);
	if (fs.access('/etc/init.d/cron', 'x')) {
		if (any_active && run_cmd_status('/etc/init.d/cron enabled >/dev/null 2>&1') != 0)
			system(['/etc/init.d/cron', 'enable']);
		if (changed == true) {
			if (actions)
				push(actions, 'cron: updated ' + CRON_FILE);
			system(['/etc/init.d/cron', 'restart']);
		} else if (any_active && run_cmd_status('/etc/init.d/cron running >/dev/null 2>&1') != 0) {
			system(['/etc/init.d/cron', 'start']);
		}
	} else if (changed == true && actions) {
		push(actions, 'cron: updated ' + CRON_FILE);
	}
	return {
		ok: true,
		changed: changed == true,
		active: any_active,
		update_active: update_active,
		schedule_active: sched_active,
		schedule: update_active ? g.auto_update_cron : ''
	};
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
		tun_auto_caps: built.tun_auto_caps,
		tun_auto_compat: summarize_tun_auto_compat(built.tun_auto_compat),
		rulesets: built.rulesets
	};
}

function cmd_preview() {
	emit(do_preview_impl(null));
}

function do_apply_impl(on_progress, op_name, opts) {
	let op = op_name || 'apply';
	let o = (type(opts) == 'object') ? opts : {};
	let skip_remote = (o.skip_remote_fetch == true);
	let started_at = int(time());
	let my_pid = self_pid();
	let report = function(step, pct, stage) {
		let stg = stage || op;
		write_active_op(op, stg, step, pct, my_pid, started_at);
		if (type(on_progress) == 'function')
			on_progress(step, pct, stg);
	};
	let actions = [];
	panel_log(op, 'start', 'info', op == 'restart' ? 'Запуск перезапуска прокси...' : (op == 'reload' ? 'Запуск перезагрузки конфигурации...' : (op == 'schedule' ? 'Применение расписания доступа прокси...' : 'Запуск применения конфигурации...')), '');
	if (!o.lock_held && !acquire_lock(10000)) {
		panel_log(op, 'lock', 'error', 'Не удалось получить блокировку (другая операция выполняется)', '');
		return { ok: false, error: 'lock busy', actions: actions };
	}
	let built = null;
	let activation_started = false;
	let failed = function(error, detail) {
		return { ok: false, error: error, detail: detail || '', actions: actions, warnings: built ? built.warnings : [] };
	};
	let apply = function() {
		built = do_compile(true, false, true, report, skip_remote ? 'skip_remote' : false, op);
		let cfg = built.cfg;
		let g = cfg.global || {};
		if (g.mode != 'managed' || g.enabled != '1') {
			report('Остановка прокси...', 85, 'stop');
			panel_log(op, 'stop', 'info', 'Режим не активен (mode=' + (g.mode || 'external') + ', enabled=' + (g.enabled || '0') + ') — остановка сервиса и очистка сети', '');
			teardown_net(actions);
			try { fs.unlink(SCHED_SIG_FILE); } catch (e) {}
			if (fs.access(INIT_SCRIPT, 'x')) {
				run_init_unlocked('stop');
				push(actions, 'service: stopped (mode=' + (g.mode || 'external') + ', enabled=' + (g.enabled || '0') + ')');
			}
			do_sync_cron(cfg, actions);
			panel_log(op, 'done', 'ok', 'Прокси остановлен, сетевые правила очищены', '');
			return { ok: true, active: false, actions: actions, warnings: built.warnings };
		}
		if (!built.ok)
			return { ok: false, error: 'compile_failed', errors: built.errors, warnings: built.warnings, actions: actions };
		if (type(o.check_built) == 'function') {
			let incompatibility = o.check_built(built);
			if (incompatibility)
				return { ok: false, error: 'engine_incompatible', errors: [incompatibility], actions: actions };
		}
		let val = do_validate(STAGE_DIR, report, op);
		if (!val.ok)
			return { ok: false, error: 'validation_failed', errors: val.errors, checks: val.checks, warnings: built.warnings, actions: actions };
		report('Активация конфига и перезапуск sing-box...', 84, 'service-start');
		let prev_net = read_json_file(RUN_DIR + '/net.json');
		if (prev_net && !backup_to_last_good(actions)) {
			panel_log(op, 'backup', 'error', 'Не удалось сохранить рабочую конфигурацию в last_good', '');
			return failed('last_good_backup_failed');
		}
		let prev_iface = (prev_net && (prev_net.mode == 'tun' || prev_net.mode == 'tun_auto')) ? (prev_net.tun_iface || 'singtun0') : '';
		if (!stop_service_and_wait(prev_iface, actions, op)) {
			panel_log(op, 'service-stop', 'error', 'Не удалось остановить предыдущий экземпляр sing-box', prev_iface);
			return failed('service_stop_failed', prev_iface);
		}
		// Clean up any leftover auto_redirect resources if switching mode or recovering from crash.
		teardown_tun_auto(prev_net, actions);
		activation_started = true;
		if (!swap_dir(STAGE_DIR, RUN_DIR)) {
			panel_log(op, 'swap', 'error', 'Не удалось активировать конфигурацию в ' + RUN_DIR, '');
			return failed('runtime_copy_failed');
		}
		push(actions, 'swap: activated staged config');
		panel_log(op, 'swap', 'info', 'Конфигурация активирована в ' + RUN_DIR, '');

		let hc = start_runtime(built.config, built.net, actions, op, report);
		if (!hc.ok)
			return failed(hc.error, hc.detail);
		do_sync_cron(cfg, actions);
		if (has_enabled_schedules(cfg))
			write_if_changed(SCHED_SIG_FILE, (built.schedule_sig != null ? built.schedule_sig : '||') + '\n');
		else
			try { fs.unlink(SCHED_SIG_FILE); } catch (e) {}
		panel_log(op, 'done', 'ok', 'Прокси успешно запущен и проверен (режим: ' + built.net.mode + ', scope: ' + (built.net.effective_scope || 'all') + ', PID ' + hc.pid + ')', '');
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
	};
	let result;
	try {
		result = apply();
	} catch (e) {
		push(actions, 'error: ' + e);
		panel_log(op, 'error', 'error', 'Исключение при выполнении ' + op, '' + e);
		result = failed('apply_exception', '' + e);
	}
	if (!result.ok && activation_started) {
		report('Откат к последней рабочей конфигурации...', 98, 'rollback');
		if (type(o.restore_engine) == 'function') {
			try {
				o.restore_engine();
			} catch (e) {
				push(actions, 'engine rollback: ' + e);
			}
		}
		result.rolled_back = rollback_last_good(actions, op, built.net);
	}
	clear_active_op();
	if (!o.lock_held)
		release_lock();
	return result;
}

function cmd_apply(op_name) {
	emit(do_apply_impl(null, op_name || 'apply'));
}

// ---------- updates & geo ----------

function sub_head_is_html(path) {
	let raw = '';
	try {
		let f = fs.open(path, 'r');
		if (!f)
			return false;
		try { raw = f.read(512) || ''; } catch (e) { raw = ''; }
		try { f.close(); } catch (e) {}
	} catch (e) { raw = ''; }
	if (type(raw) != 'string' || raw == '')
		return false;
	return match(lc(raw), /<!doctype[ \t]+html|<html|<title>/) != null;
}

function sub_sanitize_snippet(body, max_len) {
	let s = replace('' + (body || ''), /<[^>]+>/g, ' ');
	s = replace(s, /[ \t\r\n]+/g, ' ');
	s = trim(s);
	let lim = max_len || 200;
	if (length(s) > lim)
		s = substr(s, 0, lim);
	return s;
}

function http_fetch_with_headers_detailed(url, body_out, hdr_out, ua, timeout_sec, fast_fail, g) {
	let res = http_fetch_detailed(url, body_out, {
		fast: fast_fail == true,
		user_agent: (type(ua) == 'string' && ua != '') ? ua : 'sing-box',
		header_path: hdr_out,
		update_proxy: (g && g.geo_update_outbound && g.geo_update_outbound != '' && g.geo_update_outbound != 'direct')
	});
	if (!res.ok) {
		return {
			ok: false,
			http_code: int(res.http_code || 0),
			exit_code: int(res.exit_code || 0),
			error_code: res.error_code || http_error_code(res.exit_code, res.http_code),
			error_detail: res.error_detail || '',
			attempts_summary: res.attempts_summary || '',
			response_snippet: res.response_snippet || '',
			used_proxy: res.used_proxy == true,
			elapsed_ms: int(res.elapsed_ms || 0)
		};
	}
	let moved = false;
	try { moved = (fs.rename(res.path, body_out) == true); } catch (e) { moved = false; }
	if (!moved) {
		try { fs.unlink(res.path); } catch (e) {}
		return {
			ok: false,
			http_code: int(res.http_code || 0),
			exit_code: int(res.exit_code || 0),
			error_code: 'write_failed',
			error_detail: 'Не удалось сохранить тело ответа подписки во временный файл',
			attempts_summary: res.attempts_summary || '',
			response_snippet: '',
			used_proxy: res.used_proxy == true,
			elapsed_ms: int(res.elapsed_ms || 0)
		};
	}
	return {
		ok: true,
		http_code: int(res.http_code || 200),
		exit_code: int(res.exit_code || 0),
		error_code: '',
		error_detail: '',
		attempts_summary: res.attempts_summary || '',
		response_snippet: '',
		used_proxy: res.used_proxy == true,
		elapsed_ms: int(res.elapsed_ms || 0)
	};
}

function http_fetch_with_headers(url, body_out, hdr_out, ua, timeout_sec, fast_fail, g) {
	return http_fetch_with_headers_detailed(url, body_out, hdr_out, ua, timeout_sec, fast_fail, g).ok == true;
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
	let warnings = [];
	let any_ok = false;
	let first_err = null;
	let first_detail = '';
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
		try { fs.unlink(body_tmp); } catch (e) {}
		try { fs.unlink(hdr_tmp); } catch (e) {}
		let sub_fmt = s.format || 'auto';
		let ua = (sub_fmt == 'clash') ? 'clash-verge/v1.7.7' : 'sing-box';
		let res = http_fetch_with_headers_detailed(s.url, body_tmp, hdr_tmp, ua, 60, false, cfg.global || {});
		if (sub_fmt == 'auto' &&
			((!res.ok && (res.http_code == 400 || res.http_code == 403 || res.http_code == 406)) ||
			 (res.ok && sub_head_is_html(body_tmp)))) {
			let reason_note = !res.ok ? ('HTTP ' + res.http_code) : 'HTML в ответе';
			panel_log('update-subs', 'retry-ua', 'info', 'Повторный запрос подписки ' + (s.name || s.id) + ' с User-Agent clash-verge/v1.7.7 (' + reason_note + ')', s.url);
			try { fs.unlink(body_tmp); } catch (e) {}
			try { fs.unlink(hdr_tmp); } catch (e) {}
			res = http_fetch_with_headers_detailed(s.url, body_tmp, hdr_tmp, 'clash-verge/v1.7.7', 60, false, cfg.global || {});
		}
		let r = { id: s.id, ok: false, node_count: 0 };
		if (!res.ok) {
			let err_msg = (res.error_detail && res.error_detail != '')
				? res.error_detail
				: (res.http_code > 0 ? ('Ошибка HTTP ' + res.http_code) : 'Не удалось скачать подписку (download_failed)');
			let det_lines = ['URL: ' + (s.url || '')];
			if (res.attempts_summary != '')
				push(det_lines, 'Попытки: ' + res.attempts_summary);
			push(det_lines, 'HTTP код: ' + int(res.http_code || 0) + ' · curl exit: ' + int(res.exit_code || 0));
			if (res.response_snippet != '')
				push(det_lines, 'Фрагмент ответа: ' + res.response_snippet);
			let det_txt = join('\n', det_lines);
			r.error = err_msg;
			r.detail = det_txt;
			r.http_code = int(res.http_code || 0);
			r.error_code = res.error_code || 'download_failed';
			if (first_err == null) {
				first_err = r.error;
				first_detail = r.detail;
			}
			let err_meta = {
				last_updated: time(),
				node_count: 0,
				total_parsed: 0,
				last_error: r.error,
				last_error_detail: r.detail,
				last_http_code: int(res.http_code || 0)
			};
			write_if_changed(sub_meta_path(s.id), sprintf('%.2J\n', err_meta));
			if (persist_subs)
				persist_file_from_ram(sub_meta_path(s.id), persist_subs + '/' + s.id + '.meta.json', 2048);
			panel_log('update-subs', 'download', 'error', 'Ошибка скачивания подписки ' + (s.name || s.id) + ': ' + r.error, r.detail);
		} else {
			let body = null;
			let hdr = '';
			try { body = fs.readfile(body_tmp); } catch (e) { body = null; }
			try { hdr = fs.readfile(hdr_tmp) || ''; } catch (e) { hdr = ''; }
			let parsed = parse_subscription_payload(body || '', hdr, sub_fmt);
			if (!parsed.ok) {
				let low_head = lc(substr('' + (body || ''), 0, 4096));
				let is_cf = (index(low_head, 'cloudflare') >= 0 || index(low_head, 'just a moment') >= 0 || index(low_head, 'attention required') >= 0);
				let is_html = (index(low_head, '<!doctype html') >= 0 || index(low_head, '<html') >= 0);
				if (is_cf)
					r.error = 'Сервер вернул страницу защиты Cloudflare / anti-bot вместо подписки (HTTP ' + int(res.http_code || 0) + ')';
				else if (is_html)
					r.error = 'Сервер вернул HTML-страницу вместо данных подписки (HTTP ' + int(res.http_code || 0) + ')';
				else
					r.error = length(parsed.errors) ? ('Ошибка разбора подписки: ' + (parsed.errors[0].error || 'parse_failed')) : 'Не удалось разобрать содержимое подписки (parse_failed)';
				let p_lines = [];
				let perrs = parsed.errors || [];
				for (let k = 0; k < length(perrs) && k < 5; k++) {
					let pe = perrs[k];
					push(p_lines, (pe.line != null ? ('line ' + pe.line + ': ') : '') + (pe.error || ''));
				}
				let snip = sub_sanitize_snippet(body || '', 200);
				if (snip != '')
					push(p_lines, 'Ответ (первые 200 символов): ' + snip);
				push(p_lines, 'HTTP код: ' + int(res.http_code || 0) + ' · Формат: ' + sub_fmt + ' (определён: ' + (parsed.format || 'unknown') + ')');
				r.detail = join('\n', p_lines);
				r.http_code = int(res.http_code || 0);
				if (first_err == null) {
					first_err = r.error;
					first_detail = r.detail;
				}
				let parse_meta = {
					last_updated: time(),
					node_count: 0,
					total_parsed: 0,
					last_error: r.error,
					last_error_detail: r.detail,
					last_http_code: int(res.http_code || 0),
					sub_info: parsed.sub_info
				};
				write_if_changed(sub_meta_path(s.id), sprintf('%.2J\n', parse_meta));
				if (persist_subs)
					persist_file_from_ram(sub_meta_path(s.id), persist_subs + '/' + s.id + '.meta.json', 2048);
				panel_log('update-subs', 'parse', 'error', 'Ошибка разбора подписки ' + (s.name || s.id) + ': ' + r.error, r.detail);
			} else {
				let filtered = filter_sub_nodes(parsed.outbounds, s.filter_include, s.filter_exclude);
				if (length(parsed.outbounds) > 0 && length(filtered) == 0) {
					r.warning = 'Фильтры включения/исключения отсеяли все ' + length(parsed.outbounds) + ' узлов';
					push(warnings, (s.name || s.id) + ': ' + r.warning);
					panel_log('update-subs', 'filter', 'warn', 'Подписка ' + (s.name || s.id) + ': ' + r.warning, '');
				}
				write_if_changed(sub_nodes_path(s.id), sprintf('%.2J\n', filtered));
				let meta = {
					last_updated: time(),
					node_count: length(filtered),
					total_parsed: length(parsed.outbounds),
					format: parsed.format,
					sub_info: parsed.sub_info,
					last_error: null,
					last_error_detail: '',
					last_http_code: int(res.http_code || 200)
				};
				write_if_changed(sub_meta_path(s.id), sprintf('%.2J\n', meta));
				if (persist_subs) {
					persist_file_from_ram(sub_nodes_path(s.id), persist_subs + '/' + s.id + '.nodes.json', 2048);
					persist_file_from_ram(sub_meta_path(s.id), persist_subs + '/' + s.id + '.meta.json', 2048);
				}
				r.ok = true;
				r.node_count = length(filtered);
				r.total_parsed = length(parsed.outbounds);
				r.http_code = int(res.http_code || 200);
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
		return { ok: false, error: 'subscription_not_found', detail: 'Подписка с ID ' + target_id + ' не найдена', id: target_id };
	}
	let all_ok = (length(results) == 0) ? true : any_ok;
	return {
		ok: all_ok,
		results: results,
		error: (!all_ok && first_err != null) ? first_err : null,
		detail: (!all_ok && first_detail != '') ? first_detail : '',
		warnings: warnings
	};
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

let clash_req_seq = 0;

function clash_api_request(cfg, method, path, timeout_s) {
	let g = (cfg && cfg.global) ? cfg.global : {};
	let base = normalize_clash_listen_base(g.clash_api_listen || '127.0.0.1:9090');
	if (base == '')
		return { ok: false, http_code: 0, data: null, error: 'clash_api_disabled' };
	let curl = find_bin(['/usr/bin/curl', '/bin/curl', '/opt/bin/curl']);
	if (!curl)
		return { ok: false, http_code: 0, data: null, error: 'curl_missing' };
	let secret = '' + (g.clash_api_secret || '');
	let t = int(timeout_s || 3);
	if (t < 1) t = 1;
	if (t > 15) t = 15;
	let p = '' + (path || '/');
	if (substr(p, 0, 1) != '/')
		p = '/' + p;
	let url = base + p;
	let cfg_path = null;
	let extra = '';
	if (secret != '') {
		ensure_dir(RUN_DIR);
		let esc_sec = replace(replace(secret, '\\', '\\\\'), '"', '\\"');
		let cf = null;
		for (let attempt = 0; attempt < 4 && !cf; attempt++) {
			clash_req_seq++;
			let cand = RUN_DIR + '/.clash_k_' + self_pid() + '_' + time() + '_' + clash_req_seq;
			try { cf = fs.open(cand, 'wx', 384 /* 0600 */); } catch (e) { cf = null; }
			if (cf)
				cfg_path = cand;
		}
		if (!cf || !cfg_path)
			return { ok: false, http_code: 0, data: null, error: 'curl_cfg_failed' };
		try {
			cf.write('header = "Authorization: Bearer ' + esc_sec + '"\n');
			cf.close();
		} catch (e) {
			try { cf.close(); } catch (e2) {}
			try { fs.unlink(cfg_path); } catch (e3) {}
			return { ok: false, http_code: 0, data: null, error: 'curl_cfg_write_failed' };
		}
		extra = ' -K ' + sh_quote(cfg_path);
	}
	let ipv4_flag = (index(base, '://127.0.0.1') >= 0) ? ' -4' : '';
	let m = (method && method != '') ? method : 'GET';
	let cmd = sh_quote(curl) + ipv4_flag + ' -sS --noproxy ' + sh_quote('*') +
		' --connect-timeout 2 --max-time ' + t +
		' -X ' + sh_quote(m) + extra +
		' -w ' + sh_quote('\n__TRUBA_CLASH_HTTP__:%{http_code}') + ' ' + sh_quote(url) + ' 2>/dev/null';
	let res = run_cmd_capture(cmd);
	if (cfg_path) {
		try { fs.unlink(cfg_path); } catch (e) {}
	}
	let out = res.out || '';
	let http_code = 0;
	let body = out;
	let marker = '\n__TRUBA_CLASH_HTTP__:';
	let idx = rindex(out, marker);
	if (idx >= 0) {
		body = substr(out, 0, idx);
		let code_s = trim(substr(out, idx + length(marker)));
		if (match(code_s, /^[0-9]{3}$/))
			http_code = int(code_s, 10);
	}
	let data = null;
	let tb = trim(body);
	if (tb != '' && (substr(tb, 0, 1) == '{' || substr(tb, 0, 1) == '[')) {
		try { data = json(tb); } catch (e) { data = null; }
	}
	let ok = (res.rc == 0 && http_code >= 200 && http_code < 300);
	return { ok: ok, http_code: http_code, data: data, body: tb, error: ok ? '' : ('http_' + http_code + '_rc_' + res.rc) };
}

function parse_ipv6_groups(ip) {
	if (!is_valid_ipv6(ip))
		return null;
	let s = lc(trim(ip));
	let dbl = index(s, '::');
	let left_s = (dbl >= 0) ? substr(s, 0, dbl) : s;
	let right_s = (dbl >= 0) ? substr(s, dbl + 2) : '';
	let parse_half = function(h) {
		let out = [];
		if (h == '')
			return out;
		let parts = split(h, ':');
		for (let i = 0; i < length(parts); i++) {
			let g = parts[i];
			if (g == '')
				continue;
			if (index(g, '.') >= 0) {
				let oct = split(g, '.');
				if (length(oct) != 4)
					return null;
				push(out, ((int(oct[0], 10) & 255) << 8) | (int(oct[1], 10) & 255));
				push(out, ((int(oct[2], 10) & 255) << 8) | (int(oct[3], 10) & 255));
			} else {
				push(out, int(g, 16) & 0xffff);
			}
		}
		return out;
	};
	let l = parse_half(left_s);
	let r = parse_half(right_s);
	if (!l || !r)
		return null;
	if (dbl < 0)
		return length(l) == 8 ? l : null;
	let pad = 8 - length(l) - length(r);
	if (pad < 1)
		return null;
	let out = [];
	for (let i = 0; i < length(l); i++) push(out, l[i]);
	for (let i = 0; i < pad; i++) push(out, 0);
	for (let i = 0; i < length(r); i++) push(out, r[i]);
	return out;
}

function rt_ipv6_in_cidr(ip, cidr) {
	let slash = index(cidr, '/');
	let net = (slash >= 0) ? substr(cidr, 0, slash) : cidr;
	let bits = 128;
	if (slash >= 0) {
		let pref = substr(cidr, slash + 1);
		if (!match(pref, /^[0-9]{1,3}$/))
			return false;
		bits = int(pref, 10);
		if (bits < 0 || bits > 128)
			return false;
	}
	let ga = parse_ipv6_groups(ip);
	let gn = parse_ipv6_groups(net);
	if (!ga || !gn)
		return false;
	for (let i = 0; i < 8; i++) {
		let rem = bits - i * 16;
		if (rem <= 0)
			return true;
		let mask = (rem >= 16) ? 0xffff : ((0xffff << (16 - rem)) & 0xffff);
		if ((ga[i] & mask) != (gn[i] & mask))
			return false;
	}
	return true;
}

function diag_ip4_in_cidr(ip, cidr) {
	if (!is_valid_ipv4(ip) || type(cidr) != 'string') return false;
	let sl = index(cidr, '/');
	if (sl < 0) return ip == cidr;
	let net = substr(cidr, 0, sl);
	let bits = int(substr(cidr, sl + 1));
	if (!is_valid_ipv4(net) || bits < 0 || bits > 32) return false;
	let a = split(ip, '.');
	let n = split(net, '.');
	let masks = [0, 128, 192, 224, 240, 248, 252, 254];
	for (let i = 0; i < 4; i++) {
		let rem = bits - i * 8;
		let m = rem >= 8 ? 255 : (rem <= 0 ? 0 : masks[rem]);
		if ((int(a[i]) & m) != (int(n[i]) & m)) return false;
	}
	return true;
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
	let curl_if = find_bin(['/usr/bin/curl', '/bin/curl', '/opt/bin/curl']);
	if (curl_if) {
		let t_out = trim(run_cmd(sh_quote(curl_if) + ' --noproxy ' + sh_quote('*') + ' --interface ' + sh_quote(dev) + ' -sS --connect-timeout 3 --max-time 4 -o /dev/null -w "%{time_connect}" https://www.gstatic.com/generate_204 2>/dev/null') || '');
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

function resolve_subnode_compiled_tag(cfg, snodes, target_idx) {
	let reserved = { direct: true, block: true };
	let obs = (cfg && type(cfg.outbounds) == 'array') ? cfg.outbounds : [];
	for (let i = 0; i < length(obs); i++) {
		if (obs[i] && obs[i].id)
			reserved[obs[i].id] = true;
	}
	let used = {};
	for (let k = 0; k < length(snodes); k++) {
		let n = snodes[k];
		if (type(n) != 'object')
			continue;
		let base = '' + (n.tag || ((n.server || '') + ':' + (n.server_port || n.port || '')));
		if (base == '' || base == ':')
			base = 'node_' + k;
		let ntag = base;
		let c = 1;
		while (used[ntag] || reserved[ntag]) {
			c++;
			ntag = base + ' #' + c;
		}
		used[ntag] = true;
		if (k == target_idx)
			return ntag;
	}
	return null;
}

function cmd_test_outbound(id, mode) {
	let m = (mode == 'tcp') ? 'tcp' : ((mode == 'http') ? 'http' : 'real');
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
	let clash_tag = id;
	let display_tag = id;
	let ob_type = '';
	let server = '';
	let port = 0;
	let sm = match(id, /^subnode:([A-Za-z0-9_]{1,48}):([0-9]{1,4})$/);
	if (sm) {
		let snodes = read_json_file(sub_nodes_path(sm[1]));
		if (type(snodes) != 'array') {
			let pdir = resolve_persist_subs_dir(g);
			if (pdir && pdir != '')
				snodes = read_json_file(pdir + '/' + sm[1] + '.nodes.json');
		}
		let idx = int(sm[2]);
		if (type(snodes) == 'array' && idx >= 0 && idx < length(snodes) && type(snodes[idx]) == 'object') {
			let sn = snodes[idx];
			let compiled = resolve_subnode_compiled_tag(cfg, snodes, idx);
			clash_tag = compiled || sn.tag || id;
			display_tag = sn.tag || clash_tag;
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
		// compiler.uc always compiles UCI outbounds, endpoints, selectors, and urltests with tag = o.id
		clash_tag = ob ? (ob.id || id) : id;
		display_tag = ob ? (ob.name || ob.id || id) : id;
		ob_type = ob ? (ob.type || '') : '';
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
	let curl = find_bin(['/usr/bin/curl', '/bin/curl', '/opt/bin/curl']);
	let want_clash = (m != 'tcp' || ob_type == 'selector' || ob_type == 'urltest');
	let clash_err = '';
	if (want_clash && curl) {
		let delay_path = '/proxies/' + url_encode_simple(clash_tag) + '/delay?timeout=4000&url=https%3A%2F%2Fwww.gstatic.com%2Fgenerate_204';
		let cres = clash_api_request(cfg, 'GET', delay_path, 6);
		if (cres.ok && type(cres.data) == 'object' && cres.data.delay != null && int(cres.data.delay) > 0) {
			emit({ ok: true, id: id, tag: clash_tag, label: display_tag, mode: m, delay_ms: int(cres.data.delay), reachable: true, source: 'clash_api' });
			return;
		}
		if (cres.http_code == 404) {
			clash_err = 'not_found_in_core';
		} else if (cres.http_code == 504 || cres.http_code == 503 || cres.http_code == 408 || cres.http_code == 500 || (cres.ok && cres.data)) {
			// Clash API was reachable and the tag exists, so this is a real proxy timeout/failure
			emit({ ok: true, id: id, tag: clash_tag, label: display_tag, mode: m, delay_ms: 0, reachable: false, source: 'clash_api', error: 'timeout' });
			return;
		} else {
			clash_err = 'api_offline';
		}
		// In explicit real/http mode or for selector/urltest groups, do not silently fake a raw TCP ping when core rejected/missed the tag
		if (ob_type == 'selector' || ob_type == 'urltest') {
			emit({ ok: true, id: id, tag: clash_tag, label: display_tag, mode: m, delay_ms: 0, reachable: false, source: 'clash_api', error: clash_err || 'timeout' });
			return;
		}
	}
	// Genuine interface outbounds fall back to curl --interface when Clash API is offline or in TCP mode
	if (ob && ob_type == 'interface') {
		test_iface_dev(id, clash_tag, ob.bind_interface || ob.server || '', m);
		return;
	}
	if (want_clash && clash_err != '' && server == '') {
		emit({ ok: true, id: id, tag: clash_tag, label: display_tag, mode: m, delay_ms: 0, reachable: false, error: clash_err });
		return;
	}
	if (server == '') {
		emit({ ok: true, id: id, tag: clash_tag, label: display_tag, mode: m, delay_ms: 0, reachable: false, error: 'no_server_or_api_offline' });
		return;
	}
	// UDP-native protocols: use ICMP ping RTT in TCP/direct mode or when Clash API is offline
	if (ob_type == 'wireguard' || ob_type == 'amneziawg' || ob_type == 'warp' || ob_type == 'hysteria' || ob_type == 'hysteria2' || ob_type == 'tuic' || ob_type == 'masque') {
		let pout = run_cmd('ping -c 1 -W 2 ' + sh_quote(server) + ' 2>/dev/null') || '';
		let pm = match(pout, /time=([0-9]+(?:\.[0-9]+)?)/);
		if (pm) {
			let ms = int(pm[1]);
			if (ms < 1) ms = 1;
			emit({ ok: true, id: id, tag: clash_tag, label: display_tag, mode: m, delay_ms: ms, reachable: true, source: 'icmp_fallback' });
			return;
		}
	}
	if (curl && port > 0) {
		let host_url = (index(server, ':') >= 0 && substr(server, 0, 1) != '[') ? ('[' + server + ']') : server;
		let t_out = trim(run_cmd(sh_quote(curl) + ' --noproxy ' + sh_quote('*') + ' -sS --connect-timeout 3 --max-time 4 -o /dev/null -w "%{time_connect}" ' + sh_quote('http://' + host_url + ':' + port + '/') + ' 2>/dev/null') || '');
		let tm = match(t_out, /^([0-9]+)\.([0-9]+)/);
		if (tm) {
			let sec = int(tm[1]);
			let frac = substr(tm[2] + '000', 0, 3);
			let ms = sec * 1000 + int(frac);
			if (ms > 0) {
				emit({ ok: true, id: id, tag: clash_tag, label: display_tag, mode: m, delay_ms: ms, reachable: true, source: 'tcp_connect' });
				return;
			}
		}
	}
	emit({ ok: true, id: id, tag: clash_tag, label: display_tag, mode: m, delay_ms: 0, reachable: false, error: clash_err != '' ? clash_err : 'timeout' });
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

	// 5. Ordered routing rules (sections and ordered RU direct)
	let secs = sort(cfg.sections, function(a, b) {
		let pa = int(a.priority || 100);
		let pb = int(b.priority || 100);
		if (pa != pb) return pa - pb;
		return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
	});
	let ru_enabled = (g.exclude_ru_default != '0');
	let ru_pri_raw = g.exclude_ru_priority;
	let ru_pri = (ru_pri_raw != null && trim('' + ru_pri_raw) != '' && match(trim('' + ru_pri_raw), /^[0-9]+$/))
		? int(trim('' + ru_pri_raw))
		: null;
	let ru_checked = false;
	let check_ru_direct = function(idx) {
		if (ru_checked)
			return false;
		ru_checked = true;
		if (!ru_enabled)
			return false;
		evaluated++;
		if (!is_ip && rt_domain_matches(target, ['ru', 'su', 'xn--p1ai'])) {
			emit({
				ok: true, target: target, port: port, network: network, source_ip: source_ip, protocol: protocol,
				matched: true, rule_index: idx, rule_id: 'exclude_ru_default', rule_name: 'RU Direct по умолчанию',
				matched_by: 'SET ru_direct', outbound: 'direct', outbound_name: 'direct', is_balancer: false, action: 'direct', evaluated_rules: evaluated
			});
			return true;
		}
		return false;
	};
	for (let i = 0; i < length(secs); i++) {
		let s = secs[i];
		if (ru_pri != null && !ru_checked && int(s.priority || 100) >= ru_pri) {
			if (check_ru_direct(i + 1))
				return;
		}
		if (s.enabled == '0')
			continue;
		let row_index = i + (ru_checked ? 2 : 1);
		evaluated++;
		// Exclusions first
		let ex_dom = normalize_domains_list(as_list(s.exclude_domains));
		if (!is_ip && length(ex_dom) > 0 && rt_domain_matches(target, ex_dom)) {
			emit({
				ok: true, target: target, port: port, network: network, source_ip: source_ip, protocol: protocol,
				matched: true, rule_index: row_index, rule_id: s.id, rule_name: (s.name || s.id) + ' (исключение)',
				matched_by: 'EXCLUDE DOMAIN', outbound: 'direct', outbound_name: 'direct', is_balancer: false, action: 'direct', evaluated_rules: evaluated
			});
			return;
		}
		let ex_sub = as_list(s.exclude_subnets);
		if (is_ip && length(ex_sub) > 0 && rt_ip_matches(target, ex_sub)) {
			emit({
				ok: true, target: target, port: port, network: network, source_ip: source_ip, protocol: protocol,
				matched: true, rule_index: row_index, rule_id: s.id, rule_name: (s.name || s.id) + ' (исключение)',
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
				matched: true, rule_index: row_index, rule_id: s.id, rule_name: s.name || s.id,
				matched_by: matched_by, outbound: meta.outbound, outbound_name: meta.name,
				is_balancer: meta.is_balancer, action: meta.action, evaluated_rules: evaluated
			});
			return;
		}
	}

	// 6. Default RU direct fallback (legacy default when exclude_ru_priority is unset)
	if (check_ru_direct(length(secs) + 1))
		return;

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

function dns_status_code_name(code) {
	let c = int(code);
	if (c == 0) return 'NOERROR';
	if (c == 1) return 'FORMERR';
	if (c == 2) return 'SERVFAIL';
	if (c == 3) return 'NXDOMAIN';
	if (c == 4) return 'NOTIMP';
	if (c == 5) return 'REFUSED';
	return 'RCODE_' + c;
}

function parse_nslookup_answers(out, qtype) {
	let answers = [];
	let seen = {};
	let lines = split('' + (out || ''), '\n');
	let after_name = false;
	for (let i = 0; i < length(lines); i++) {
		let l = trim(lines[i]);
		if (l == '') continue;
		if (match(l, /^Name:/i) || match(l, /^Non-authoritative answer:/i)) {
			after_name = true;
			continue;
		}
		if (!after_name)
			continue;
		let add_ans = function(v) {
			let s = trim('' + (v || ''));
			if (s != '' && !exists(seen, s)) {
				seen[s] = true;
				push(answers, s);
			}
		};
		let am = match(l, /^Address([ \t]+[0-9]+)?[ \t]*:[ \t]*([^\r\n]+)/i);
		if (am) {
			let raw_addr = trim(am[2]);
			let sp = index(raw_addr, ' ');
			if (sp > 0)
				raw_addr = substr(raw_addr, 0, sp);
			if (is_valid_ipv4(raw_addr) || is_valid_ipv6(raw_addr))
				add_ans(raw_addr);
			continue;
		}
		let cm = match(l, /canonical name[ \t]*=[ \t]*([^\r\n]+)/i);
		if (cm) { add_ans(cm[1]); continue; }
		let tm = match(l, /text[ \t]*=[ \t]*([^\r\n]+)/i);
		if (tm) { add_ans(tm[1]); continue; }
		let mm = match(l, /mail exchanger[ \t]*=[ \t]*([^\r\n]+)/i);
		if (mm) { add_ans(mm[1]); continue; }
		let rm = match(l, /rdata[ \t]*=[ \t]*([^\r\n]+)/i);
		if (rm) { add_ans(rm[1]); continue; }
	}
	return answers;
}

function dns_qtype_name(t, fallback) {
	if (type(t) == 'int') {
		if (t == 1) return 'A';
		if (t == 5) return 'CNAME';
		if (t == 15) return 'MX';
		if (t == 16) return 'TXT';
		if (t == 28) return 'AAAA';
		if (t == 65) return 'HTTPS';
		return '' + t;
	}
	let s = uc(trim('' + (t || '')));
	return s != '' ? s : (fallback || 'A');
}

function cmd_test_dns_lookup(domain, qtype, target) {
	let dom = trim('' + (domain || ''));
	if (dom == '' || length(dom) > 253 ||
		!match(dom, /^[A-Za-z0-9_]([A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?(\.[A-Za-z0-9_]([A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?)*\.?$/)) {
		emit({ ok: false, error: 'invalid_domain' });
		return;
	}
	let qt = uc(trim('' + (qtype || 'A')));
	if (qt != 'A' && qt != 'AAAA' && qt != 'HTTPS' && qt != 'CNAME' && qt != 'TXT' && qt != 'MX') {
		emit({ ok: false, error: 'invalid_qtype' });
		return;
	}
	let tgt = lc(trim('' + (target || 'singbox')));
	if (tgt != 'singbox' && tgt != 'dnsmasq' && tgt != 'direct') {
		emit({ ok: false, error: 'invalid_target' });
		return;
	}

	let t0 = now_ms();
	let cfg = get_raw_config();
	let g = (cfg && cfg.global) ? cfg.global : {};
	let net = read_json_file(RUN_DIR + '/net.json');
	let fakeip_v4 = (net && net.fakeip_v4 && is_valid_cidr(net.fakeip_v4))
		? net.fakeip_v4
		: ((g.fakeip_range && is_valid_cidr(g.fakeip_range)) ? g.fakeip_range : '198.18.0.0/15');
	let fakeip_v6 = (net && net.fakeip_v6 && is_valid_cidr(net.fakeip_v6))
		? net.fakeip_v6
		: ((g.dns_fakeip_v6 && is_valid_cidr(g.dns_fakeip_v6)) ? g.dns_fakeip_v6 : 'fc00::/18');

	let method = '';
	let rcode = '';
	let answers = [];
	let raw_output = '';

	if (tgt == 'singbox' && managed_pid() > 0) {
		let cres = clash_api_request(cfg, 'GET', '/dns/query?name=' + url_encode_simple(dom) + '&type=' + url_encode_simple(qt), 5);
		if (cres.ok && type(cres.data) == 'object' && exists(cres.data, 'Status')) {
			method = 'clash_api';
			rcode = dns_status_code_name(cres.data.Status);
			let ans_arr = (type(cres.data.Answer) == 'array') ? cres.data.Answer : [];
			for (let i = 0; i < length(ans_arr); i++) {
				let a = ans_arr[i];
				if (type(a) == 'object' && a.data != null)
					push(answers, { type: dns_qtype_name(a.type, qt), data: trim('' + a.data), ttl: (a.TTL != null ? int(a.TTL) : null) });
			}
			raw_output = sprintf('%.2J', cres.data);
		}
	}

	if (method == '') {
		let srv_ip = '127.0.0.1';
		let srv_port = 53;
		if (tgt == 'singbox') {
			srv_port = 5300;
		} else if (tgt == 'direct') {
			let bl = as_list(g.dns_bootstrap_list);
			let bip = (g.dns_bootstrap_mode == 'custom' && length(bl) > 0) ? bl[0] : (g.bootstrap_dns || '1.1.1.1');
			srv_ip = is_valid_ip(bip) ? bip : '1.1.1.1';
		}

		let dig = find_bin(['/usr/bin/dig', '/bin/dig', '/opt/bin/dig']);
		let nsl = find_bin(['/usr/bin/nslookup', '/bin/nslookup']);
		if (dig) {
			method = 'dig';
			let cmd = sh_quote(dig) + ' @' + sh_quote(srv_ip) + ' -p ' + srv_port +
				' +time=4 +tries=1 +noall +answer +comments ' + sh_quote(dom) + ' ' + sh_quote(qt) + ' 2>&1';
			let res = run_cmd_capture(cmd);
			raw_output = trim(res.out || '');
			let sm = match(raw_output, /status:[ \t]*([A-Z0-9_]+)/);
			if (sm)
				rcode = sm[1];
			let dlines = split(raw_output, '\n');
			for (let i = 0; i < length(dlines); i++) {
				let dl = trim(dlines[i]);
				if (dl == '' || substr(dl, 0, 1) == ';')
					continue;
				let dm = match(dl, /^[^; \t][^ \t]*[ \t]+([0-9]+)[ \t]+IN[ \t]+([A-Z0-9]+)[ \t]+(.+)$/i);
				if (dm)
					push(answers, { type: uc(dm[2]), data: trim(dm[3]), ttl: int(dm[1]) });
			}
			if (rcode == '') {
				if (match(lc(raw_output), /timed out|connection refused|no servers/))
					rcode = 'TIMEOUT';
				else if (res.rc == 0)
					rcode = 'NOERROR';
				else
					rcode = 'ERROR';
			}
		} else if (nsl) {
			method = 'nslookup';
			let cmd = sh_quote(nsl) + ' -port=' + srv_port + ' -type=' + sh_quote(qt) +
				' -timeout=4 ' + sh_quote(dom) + ' ' + sh_quote(srv_ip) + ' 2>&1';
			let res = run_cmd_capture(cmd);
			raw_output = trim(res.out || '');
			let nsl_vals = parse_nslookup_answers(raw_output, qt);
			for (let i = 0; i < length(nsl_vals); i++)
				push(answers, { type: qt, data: trim('' + nsl_vals[i]), ttl: null });
			let em = match(raw_output, /:[ \t]*(NXDOMAIN|SERVFAIL|REFUSED|FORMERR|NOTIMP)/i);
			if (em)
				rcode = uc(em[1]);
			else if (match(lc(raw_output), /timed out|connection refused|no servers/))
				rcode = 'TIMEOUT';
			else if (res.rc == 0 || length(answers) > 0)
				rcode = 'NOERROR';
			else
				rcode = 'ERROR';
		} else {
			emit({ ok: false, error: 'dns_tool_missing', detail: 'Не найдены утилиты dig или nslookup' });
			return;
		}
	}

	let is_fakeip = false;
	for (let i = 0; i < length(answers); i++) {
		let val = (type(answers[i]) == 'object') ? ('' + (answers[i].data || '')) : ('' + answers[i]);
		if (is_valid_ipv4(val) && diag_ip4_in_cidr(val, fakeip_v4)) {
			is_fakeip = true;
			break;
		}
		if (is_valid_ipv6(val) && rt_ipv6_in_cidr(val, fakeip_v6)) {
			is_fakeip = true;
			break;
		}
	}

	emit({
		ok: true,
		domain: dom,
		qtype: qt,
		target: tgt,
		method: method,
		rcode: rcode,
		answers: answers,
		is_fakeip: is_fakeip,
		elapsed_ms: now_ms() - t0,
		raw_output: raw_output
	});
}

function cmd_flush_dns_cache(clear_fakeip) {
	let clr = (clear_fakeip == true || clear_fakeip == '1' || clear_fakeip == 'true');
	let dm_rc = run_cmd_status('killall -HUP dnsmasq >/dev/null 2>&1');
	let restarted = false;
	if (clr) {
		if (!acquire_lock(15000)) {
			emit({ ok: false, error: 'busy', detail: 'Выполняется другая операция truba-proxy' });
			return;
		}
		try {
			let was_running = managed_pid() > 0;
			let net = read_json_file(RUN_DIR + '/net.json');
			if (was_running && fs.access(INIT_SCRIPT, 'x'))
				stop_service_and_wait(net ? net.tun_iface : '', [], 'dns');
			let rm_paths = [
				RUN_DIR + '/cache.db',
				RUN_DIR + '/cache.db-wal',
				RUN_DIR + '/cache.db-shm',
				'/etc/truba_proxy/cache.db'
			];
			for (let i = 0; i < length(rm_paths); i++) {
				try { fs.unlink(rm_paths[i]); } catch (e) {}
			}
			if (was_running && fs.access(INIT_SCRIPT, 'x')) {
				run_cmd_status(sh_quote(INIT_SCRIPT) + ' start >/dev/null 2>&1');
				restarted = true;
			}
		} catch (e) {
			release_lock();
			emit({ ok: false, error: 'flush_failed', detail: '' + e });
			return;
		}
		release_lock();
	}
	panel_log('dns', 'flush-cache', 'ok',
		clr ? 'DNS-кэш dnsmasq и база FakeIP (cache.db) очищены' : 'DNS-кэш dnsmasq сброшен (SIGHUP)',
		'');
	emit({
		ok: true,
		dnsmasq_flushed: (dm_rc == 0),
		fakeip_cleared: clr,
		restarted: restarted
	});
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
		if (net.mode == 'tun_auto')
			write_tun_auto_owned(net);
		else if (read_tun_auto_owned() != null)
			teardown_tun_auto(null, actions);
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
		if (has_enabled_schedules(cfg)) {
			let sctx = { clock: get_router_clock(), neigh: collect_neighbors() };
			let splan = compute_schedule_plan(cfg, sctx, net.effective_scope || 'all', null);
			write_if_changed(SCHED_SIG_FILE, (splan.active_sig || '||') + '\n');
		} else {
			try { fs.unlink(SCHED_SIG_FILE); } catch (e) {}
		}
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

function cmd_sync_fw4() {
	let actions = [];
	if (managed_pid() <= 0 || !fs.access(RUN_DIR + '/net.json', 'r')) {
		emit({ ok: true, skipped: true, actions: actions });
		return;
	}
	let net = read_json_file(RUN_DIR + '/net.json');
	if (type(net) != 'object') {
		emit({ ok: true, skipped: true, actions: actions });
		return;
	}
	if (!acquire_lock(5000)) {
		emit({ ok: false, error: 'lock busy', actions: actions });
		return;
	}
	try {
		sync_fw4_tun_rules(net, actions, 'sync-fw4');
		sync_fw4_offload_rules(net, actions, 'sync-fw4');
	} catch (e) {
		push(actions, 'error: ' + e);
	}
	release_lock();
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
		if (!apply_res.ok) {
			result.error = apply_res.error;
			result.detail = apply_res.detail || join('\n', apply_res.errors || []);
		}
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
		try { fs.unlink(SCHED_SIG_FILE); } catch (e) {}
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
	let res = do_restore_impl(on_progress, 'stop');
	try { do_sync_cron(get_raw_config(), null); } catch (e) {}
	return res;
}

function cmd_restore() {
	emit(do_restore_impl(null, 'restore'));
}

function cmd_stop_proxy() {
	emit(do_stop_proxy_impl(null));
}

// ---------- Clash API helper & proxy access schedules ----------

function ip_in_cidr_list(ip, list) {
	let t = trim('' + (ip || ''));
	if (!is_valid_ip(t))
		return false;
	let is_v4 = is_valid_ipv4(t);
	for (let i = 0; i < length(list); i++) {
		let c = trim('' + (list[i] || ''));
		if (c == '')
			continue;
		if (is_v4) {
			if (t == c || rt_ipv4_in_cidr(t, c))
				return true;
		} else {
			if (rt_ipv6_in_cidr(t, c))
				return true;
		}
	}
	return false;
}

function str_has_tag_token(haystack, tag) {
	if (!haystack || !tag || tag == '')
		return false;
	let hlen = length(haystack);
	let tlen = length(tag);
	let off = 0;
	let is_word = function(ch) {
		return ch != '' && match(ch, /^[A-Za-z0-9_]$/) != null;
	};
	while (off <= hlen - tlen) {
		let p = index(substr(haystack, off), tag);
		if (p < 0)
			return false;
		let pos = off + p;
		let before = (pos > 0) ? substr(haystack, pos - 1, 1) : '';
		let after = (pos + tlen < hlen) ? substr(haystack, pos + tlen, 1) : '';
		if (!is_word(before) && !is_word(after))
			return true;
		off = pos + tlen;
	}
	return false;
}

function sanitize_iface_tag(dev) {
	let out = replace(lc('' + (dev || '')), /[^a-z0-9]+/g, '_');
	out = replace(out, /^_+|_+$/g, '');
	return 'iface_' + (out != '' ? out : 'x');
}

function drop_matching_connections(cfg, ctx, active_rules) {
	if (type(active_rules) != 'array' || length(active_rules) == 0)
		return { ok: true, matched: 0, dropped: 0, skipped: true };
	if (managed_pid() <= 0)
		return { ok: true, matched: 0, dropped: 0, skipped: true };
	let resp = clash_api_request(cfg, 'GET', '/connections', 3);
	if (!resp.ok || type(resp.data) != 'object' || type(resp.data.connections) != 'array')
		return { ok: false, matched: 0, dropped: 0, error: resp.error || 'connections_fetch_failed' };
	let conns = resp.data.connections;
	if (length(conns) == 0)
		return { ok: true, matched: 0, dropped: 0, total: 0 };

	let sec_by_id = {};
	for (let i = 0; i < length(cfg.sections || []); i++)
		sec_by_id[cfg.sections[i].id] = cfg.sections[i];

	let prepared = [];
	for (let i = 0; i < length(active_rules); i++) {
		let rule = active_rules[i];
		if (!rule)
			continue;
		let raw_cl = as_list(rule.clients);
		let resolved_cl = length(raw_cl) ? expand_clients(raw_cl, ctx, null) : [];
		if (length(raw_cl) > 0 && length(resolved_cl) == 0)
			continue;
		let scope = (rule.scope == 'sections') ? 'sections' : 'all_proxy';
		let sec_matchers = [];
		if (scope == 'sections') {
			let sids = as_list(rule.sections);
			for (let k = 0; k < length(sids); k++) {
				let s = sec_by_id[sids[k]];
				if (!s)
					continue;
				let rs_tags = [];
				for (let q = 0; q < length(s.rulesets || []); q++)
					push(rs_tags, 'rs_' + s.rulesets[q]);
				for (let q = 0; q < length(s.custom_rulesets || []); q++)
					push(rs_tags, 'cs_' + s.custom_rulesets[q]);
				for (let q = 0; q < length(s.geo_domains || []); q++) {
					let gt = parse_geo_token(s.geo_domains[q], 'geosite');
					if (gt) push(rs_tags, gt.rs_tag);
				}
				for (let q = 0; q < length(s.geo_ips || []); q++) {
					let gt = parse_geo_token(s.geo_ips[q], 'geoip');
					if (gt) push(rs_tags, gt.rs_tag);
				}
				let doms = as_list(s.domains);
				let subs = as_list(s.subnets);
				let ports = as_list(s.ports);
				let has_dest = (length(rs_tags) > 0 || length(doms) > 0 || length(subs) > 0 || length(ports) > 0);
				let tref = (s.balancer_ref && s.balancer_ref != '') ? s.balancer_ref : (s.outbound_ref || '');
				let ob_tag = (substr(tref, 0, 6) == 'iface:') ? sanitize_iface_tag(substr(tref, 6)) : tref;
				push(sec_matchers, {
					rs_tags: rs_tags,
					domains: doms,
					subnets: subs,
					ports: ports,
					port_proto: (s.network == 'tcp' || s.network == 'udp') ? s.network : ((s.port_proto == 'tcp' || s.port_proto == 'udp') ? s.port_proto : ''),
					has_dest: has_dest,
					outbound_tag: ob_tag
				});
			}
		}
		push(prepared, {
			scope: scope,
			has_clients: length(raw_cl) > 0,
			clients: resolved_cl,
			sec_matchers: sec_matchers
		});
	}
	if (length(prepared) == 0)
		return { ok: true, matched: 0, dropped: 0, total: length(conns) };

	let conn_matches_rule = function(c, pr) {
		let md = (type(c.metadata) == 'object') ? c.metadata : {};
		let src_ip = trim('' + (md.sourceIP || ''));
		if (pr.has_clients) {
			if (src_ip == '' || !ip_in_cidr_list(src_ip, pr.clients))
				return false;
		}
		let chains = (type(c.chains) == 'array') ? c.chains : [];
		if (pr.scope == 'all_proxy') {
			if (length(chains) == 0)
				return false;
			for (let i = 0; i < length(chains); i++) {
				if (chains[i] != 'direct')
					return true;
			}
			return false;
		}
		let rule_str = '' + (c.rule || '') + ' ' + (c.rulePayload || '');
		let host1 = trim('' + (md.host || ''));
		let host2 = trim('' + (md.sniffHost || ''));
		let dst_ip = trim('' + (md.destinationIP || ''));
		let dst_port = int(md.destinationPort || 0);
		let net_l = lc(trim('' + (md.network || '')));
		for (let i = 0; i < length(pr.sec_matchers); i++) {
			let sm = pr.sec_matchers[i];
			for (let k = 0; k < length(sm.rs_tags); k++) {
				if (str_has_tag_token(rule_str, sm.rs_tags[k]))
					return true;
			}
			if (length(sm.domains) > 0) {
				if (host1 != '' && rt_domain_matches(host1, sm.domains))
					return true;
				if (host2 != '' && host2 != host1 && rt_domain_matches(host2, sm.domains))
					return true;
			}
			if (length(sm.subnets) > 0 && dst_ip != '' && ip_in_cidr_list(dst_ip, sm.subnets))
				return true;
			if (length(sm.ports) > 0 && dst_port > 0) {
				if (sm.port_proto == '' || net_l == '' || sm.port_proto == net_l) {
					if (rt_port_matches(dst_port, sm.ports))
						return true;
				}
			}
			if (!sm.has_dest && sm.outbound_tag != '' && sm.outbound_tag != 'direct') {
				for (let k = 0; k < length(chains); k++) {
					if (chains[k] == sm.outbound_tag)
						return true;
				}
			}
		}
		return false;
	};

	let matched_ids = [];
	let seen_id = {};
	for (let i = 0; i < length(conns); i++) {
		let c = conns[i];
		if (type(c) != 'object' || !c.id || seen_id['' + c.id])
			continue;
		for (let ri = 0; ri < length(prepared); ri++) {
			if (conn_matches_rule(c, prepared[ri])) {
				seen_id['' + c.id] = true;
				push(matched_ids, '' + c.id);
				break;
			}
		}
	}
	let dropped = 0;
	let deadline = now_ms() + 5000;
	for (let i = 0; i < length(matched_ids); i++) {
		if (now_ms() >= deadline)
			break;
		let dr = clash_api_request(cfg, 'DELETE', '/connections/' + url_encode_simple(matched_ids[i]), 2);
		if (dr.ok)
			dropped++;
	}
	return { ok: true, matched: length(matched_ids), dropped: dropped, total: length(conns) };
}

function infer_effective_scope(cfg, net) {
	if (type(net) == 'object' && type(net.effective_scope) == 'string' && net.effective_scope != '')
		return net.effective_scope;
	let g = (cfg && cfg.global) ? cfg.global : {};
	let sc = g.intercept_scope || 'selective';
	if (sc == 'all')
		return 'all';
	return ((g.dns_mode || 'fakeip') == 'fakeip') ? 'selective_fakeip' : 'all_fallback';
}

function is_schedule_cron_active() {
	let raw = null;
	try { raw = fs.readfile(CRON_FILE); } catch (e) { raw = null; }
	if (!raw || index(raw, CRON_TAG + ' sync-schedules') < 0)
		return false;
	if (fs.access('/etc/init.d/cron', 'x'))
		return run_cmd_status('/etc/init.d/cron running >/dev/null 2>&1') == 0;
	return true;
}

function split_sched_sig(sig) {
	let s = '' + (sig || '');
	let sep = index(s, '||');
	if (sep < 0)
		return { sb: s, nft: '' };
	return { sb: substr(s, 0, sep), nft: substr(s, sep + 2) };
}

function sig_entry_set(sig) {
	let m = {};
	let p = split_sched_sig(sig);
	let lists = [split(p.sb, ';'), split(p.nft, ';')];
	for (let li = 0; li < length(lists); li++) {
		let parts = lists[li];
		for (let i = 0; i < length(parts); i++) {
			let t = trim(parts[i]);
			if (t != '')
				m[t] = true;
		}
	}
	return m;
}

function cmd_sync_cron() {
	if (!acquire_lock(5000)) {
		emit({ ok: false, error: 'lock busy' });
		return;
	}
	let res = null;
	try {
		res = do_sync_cron(get_raw_config(), null);
	} catch (e) {
		res = { ok: false, error: 'sync_cron_exception', detail: '' + e };
	}
	release_lock();
	emit(res);
}

function cmd_schedule_status() {
	let cfg = get_raw_config();
	let net = read_json_file(RUN_DIR + '/net.json');
	let eff_scope = infer_effective_scope(cfg, net);
	let clock = get_router_clock();
	let plan = compute_schedule_plan(cfg, { clock: clock, neigh: {} }, eff_scope, null);
	emit({
		ok: true,
		router_time: clock.hhmm,
		router_day: clock.day_key,
		tz: clock.tz,
		cron_active: is_schedule_cron_active(),
		effective_scope: eff_scope,
		rules: plan.status_by_id
	});
}

function compute_direct_clients_for_nft(cfg, ctx, no_direct_map) {
	let v4 = [], v6 = [];
	let seen4 = {}, seen6 = {};
	let nd = no_direct_map || {};
	for (let i = 0; i < length(cfg.client_policies || []); i++) {
		let p = cfg.client_policies[i];
		if (!p || p.mode != 'direct')
			continue;
		let cl = expand_clients([p.target], ctx, null);
		for (let k = 0; k < length(cl); k++) {
			let c = cl[k];
			if (nd[c])
				continue;
			if (index(c, ':') >= 0) {
				if (!seen6[c]) { seen6[c] = true; push(v6, c); }
			} else {
				if (!seen4[c]) { seen4[c] = true; push(v4, c); }
			}
		}
	}
	return { v4: v4, v6: v6 };
}

function apply_fast_nft_sched_sets(cfg, ctx, plan, v6, net) {
	let nft_bin = find_bin(['/usr/sbin/nft', '/sbin/nft', '/usr/bin/nft']);
	if (!nft_bin)
		return { ok: false, error: 'nft_missing' };
	let is_auto = (type(net) == 'object' && net.mode == 'tun_auto');
	if (is_auto && net.tun_auto_has_sched_sets != true)
		return { ok: false, error: 'tun_auto_no_sched_sets' };
	let sched_block = plan.sched_block || { v4: [], v6: [] };
	let script = 'flush set inet ' + NFT_TABLE + ' sched_block_clients4\n';
	if (length(sched_block.v4 || []) > 0)
		script += 'add element inet ' + NFT_TABLE + ' sched_block_clients4 { ' + join(', ', sched_block.v4) + ' }\n';
	if (!is_auto) {
		let direct_cl = compute_direct_clients_for_nft(cfg, ctx, plan.no_direct_clients || {});
		script += 'flush set inet ' + NFT_TABLE + ' direct_clients4\n';
		if (length(direct_cl.v4) > 0)
			script += 'add element inet ' + NFT_TABLE + ' direct_clients4 { ' + join(', ', direct_cl.v4) + ' }\n';
		if (v6) {
			script += 'flush set inet ' + NFT_TABLE + ' sched_block_clients6\n';
			if (length(sched_block.v6 || []) > 0)
				script += 'add element inet ' + NFT_TABLE + ' sched_block_clients6 { ' + join(', ', sched_block.v6) + ' }\n';
			script += 'flush set inet ' + NFT_TABLE + ' direct_clients6\n';
			if (length(direct_cl.v6) > 0)
				script += 'add element inet ' + NFT_TABLE + ' direct_clients6 { ' + join(', ', direct_cl.v6) + ' }\n';
		}
	} else if (v6) {
		script += 'flush set inet ' + NFT_TABLE + ' sched_block_clients6\n';
		if (length(sched_block.v6 || []) > 0)
			script += 'add element inet ' + NFT_TABLE + ' sched_block_clients6 { ' + join(', ', sched_block.v6) + ' }\n';
	}
	ensure_dir(RUN_DIR);
	let tmp = RUN_DIR + '/.sched_nft_' + self_pid() + '_' + time() + '.nft';
	try { fs.writefile(tmp, script); } catch (e) { return { ok: false, error: 'nft_tmp_write_failed' }; }
	let res = run_cmd_capture(sh_quote(nft_bin) + ' -f ' + sh_quote(tmp) + ' 2>&1');
	try { fs.unlink(tmp); } catch (e) {}
	return { ok: res.rc == 0, detail: trim(res.out || '') };
}

function cmd_sync_schedules(args) {
	let force = has_flag(args, '--force');
	let cfg = get_raw_config();
	let g = cfg.global || {};
	if (g.mode != 'managed' || g.enabled != '1') {
		try { fs.unlink(SCHED_SIG_FILE); } catch (e) {}
		emit({ ok: true, changed: false, skipped: true, reason: 'not_managed_or_disabled' });
		return;
	}
	// Never resurrect a proxy stopped via emergency restore when invoked by cron
	if (!force && managed_pid() <= 0 && !nft_table_exists()) {
		emit({ ok: true, changed: false, skipped: true, reason: 'service_not_running' });
		return;
	}
	let prev_raw = read_trimmed(SCHED_SIG_FILE);
	let prev_sig = (prev_raw != null) ? prev_raw : '';
	let has_en = has_enabled_schedules(cfg);
	if (!has_en && !force) {
		if (prev_sig == '' || prev_sig == '||') {
			try { fs.unlink(SCHED_SIG_FILE); } catch (e) {}
			emit({ ok: true, changed: false, skipped: true, reason: 'no_enabled_schedules' });
			return;
		}
	}
	let net = read_json_file(RUN_DIR + '/net.json');
	let eff_scope = infer_effective_scope(cfg, net);
	let v6 = (type(net) == 'object' && net.ipv6 != null) ? (net.ipv6 == true) : ((g.ipv6_mode || 'prefer_v4') != 'disable' && detect_ipv6_available());
	let clock = get_router_clock();
	let ctx = { clock: clock, neigh: collect_neighbors() };
	let plan = compute_schedule_plan(cfg, ctx, eff_scope, null);

	if (!force) {
		if (prev_sig == '' && plan.active_sig == '||') {
			if (has_en)
				write_if_changed(SCHED_SIG_FILE, '||\n');
			emit({ ok: true, changed: false, active_sig: plan.active_sig });
			return;
		}
		if (prev_sig == plan.active_sig) {
			emit({ ok: true, changed: false, active_sig: plan.active_sig });
			return;
		}
	}

	let prev_parts = split_sched_sig(prev_sig);
	let prev_entries = sig_entry_set(prev_sig);
	let drop_targets = [];
	for (let i = 0; i < length(plan.fast_nft_rules); i++) {
		let item = plan.fast_nft_rules[i];
		let tok = item.rule.id + '=' + join(',', item.clients);
		if (force || !prev_entries[tok])
			push(drop_targets, item.rule);
	}
	for (let i = 0; i < length(plan.sb_rules); i++) {
		let item = plan.sb_rules[i];
		let r = item.rule;
		let sc = (r.scope == 'sections') ? 'sections' : 'all_proxy';
		let ac = (r.action == 'direct') ? 'direct' : 'block';
		let sp = (sc == 'sections') ? join(',', sort(as_list(r.sections))) : '';
		let tok = r.id + ':' + sc + ':' + sp + ':' + ac + '=' + (length(item.clients) ? join(',', item.clients) : 'ALL');
		if (force || !prev_entries[tok])
			push(drop_targets, r);
	}

	let active_ids = [];
	for (let i = 0; i < length(plan.fast_nft_rules); i++)
		push(active_ids, plan.fast_nft_rules[i].rule.id);
	for (let i = 0; i < length(plan.sb_rules); i++)
		push(active_ids, plan.sb_rules[i].rule.id);

	// Fast-NFT path: only nft_sig changed (no sing-box restart!)
	if (!force && plan.is_true_selective && prev_parts.sb == plan.sb_sig && prev_parts.nft != plan.nft_sig && nft_table_exists()) {
		if (!acquire_lock(5000)) {
			emit({ ok: false, error: 'lock busy' });
			return;
		}
		let fast_done = false;
		let fast_unchanged = false;
		let nres = { ok: false, error: 'unknown' };
		try {
			let cur_sig = read_trimmed(SCHED_SIG_FILE) || '';
			if (cur_sig == plan.active_sig) {
				fast_unchanged = true;
			} else if (split_sched_sig(cur_sig).sb == plan.sb_sig) {
				nres = apply_fast_nft_sched_sets(cfg, ctx, plan, v6, net);
				if (nres.ok) {
					if (has_en)
						write_if_changed(SCHED_SIG_FILE, plan.active_sig + '\n');
					else
						try { fs.unlink(SCHED_SIG_FILE); } catch (e) {}
					fast_done = true;
				}
			} else {
				nres = { ok: false, error: 'sb_sig_changed_concurrently' };
			}
		} catch (e) {
			nres = { ok: false, error: 'fast_nft_exception', detail: '' + e };
		}
		release_lock();
		if (fast_unchanged) {
			emit({ ok: true, changed: false, active_sig: plan.active_sig });
			return;
		}
		if (fast_done) {
			let drop_res = drop_matching_connections(cfg, ctx, drop_targets);
			panel_log('sync-schedules', 'fast-nft', 'ok', 'Обновлён набор блокировок расписания @sched_block_clients без перезапуска sing-box (сброшено соединений: ' + int(drop_res.dropped || 0) + ')', plan.active_sig);
			emit({
				ok: true,
				changed: true,
				mode: 'fast_nft',
				dropped: int(drop_res.dropped || 0),
				dropped_connections: int(drop_res.dropped || 0),
				matched: int(drop_res.matched || 0),
				active_ids: active_ids,
				active_sig: plan.active_sig
			});
			return;
		}
		panel_log('sync-schedules', 'fast-nft', 'warn', 'Быстрое обновление nft не удалось, выполняется мягкая перезагрузка', nres.detail || nres.error || '');
	}

	// Sing-box rule transition or --force: drop matching connections and soft-reload (skip remote fetch)
	// Note: do_apply_impl() atomically persists freshly compiled built.schedule_sig into SCHED_SIG_FILE
	let drop_res = drop_matching_connections(cfg, ctx, drop_targets);
	let apply_res = do_apply_impl(null, 'schedule', { skip_remote_fetch: true });
	let final_sig = read_trimmed(SCHED_SIG_FILE) || plan.active_sig;
	emit({
		ok: type(apply_res) == 'object' && apply_res.ok == true,
		changed: true,
		mode: 'reload',
		dropped: int(drop_res.dropped || 0),
		dropped_connections: int(drop_res.dropped || 0),
		matched: int(drop_res.matched || 0),
		active_ids: active_ids,
		active_sig: final_sig,
		error: (type(apply_res) == 'object' && !apply_res.ok) ? (apply_res.error || 'apply_failed') : null
	});
}

// ---------- comprehensive diagnostics ----------

function diag_is_port_listening(proto, port) {
	let hexp = sprintf('%04X', int(port || 0));
	let want_state = (proto == 'tcp') ? '0A' : '07';
	let files = (proto == 'tcp') ? ['/proc/net/tcp', '/proc/net/tcp6'] : ['/proc/net/udp', '/proc/net/udp6'];
	for (let fi = 0; fi < length(files); fi++) {
		let raw = null;
		try { raw = fs.readfile(files[fi]); } catch (e) { raw = null; }
		if (!raw) continue;
		let lines = split(raw, '\n');
		for (let i = 1; i < length(lines); i++) {
			let parts = split(trim(lines[i]), /[ \t]+/);
			if (length(parts) < 4) continue;
			let col = index(parts[1], ':');
			if (col < 0) continue;
			if (uc(substr(parts[1], col + 1)) == hexp && uc(parts[3]) == want_state)
				return true;
		}
	}
	return false;
}

function diag_read_pid_rss_kb(pid) {
	if (!pid || pid <= 0) return 0;
	let raw = null;
	try { raw = fs.readfile('/proc/' + pid + '/status'); } catch (e) { raw = null; }
	if (!raw) return 0;
	let m = match(raw, /VmRSS:[ \t]+([0-9]+)[ \t]+kB/);
	return m ? int(m[1]) : 0;
}

function diag_scope_label(eff) {
	if (eff == 'selective_fakeip') return 'Fast Path · FakeIP';
	if (eff == 'selective_realip_nftset') return 'Fast Path · Real-IP nftset';
	if (eff == 'selective_realip_ru_bypass') return 'Fast Path · RU GeoIP Bypass';
	if (eff == 'all_fallback') return 'Full TPROXY (Fallback)';
	if (eff == 'all') return 'Full Intercept';
	return eff || 'unknown';
}

function diag_read_tun_auto_live(pid, ip_rules4, ip_rules6, tun_if, tbl_idx, rule_idx, fb_idx) {
	let tbl_exists = singbox_nft_table_exists();
	let owned = read_tun_auto_owned();
	let fw4_file_exists = fs.access(FW4_AUTO_REDIRECT_FILE, 'r') == true;
	let fw4_file_preview = '';
	if (fw4_file_exists) {
		try { fw4_file_preview = fs.readfile(FW4_AUTO_REDIRECT_FILE) || ''; } catch (e) { fw4_file_preview = ''; }
		if (length(fw4_file_preview) > 2000)
			fw4_file_preview = substr(fw4_file_preview, 0, 2000) + '\n...';
	}
	let chains = [];
	let sets = {};
	let counters = {};
	let nft_parsed = false;
	let queue_numbers = {};
	let dump = '';
	if (tbl_exists) {
		let tj_raw = run_cmd('nft -j list table inet ' + SINGBOX_NFT_TABLE + ' 2>/dev/null') || '';
		let tj = null;
		try { tj = json(tj_raw); } catch (e) { tj = null; }
		if (type(tj) == 'object' && type(tj.nftables) == 'array') {
			nft_parsed = true;
			for (let i = 0; i < length(tj.nftables); i++) {
				let it = tj.nftables[i];
				if (type(it) != 'object') continue;
				if (it.chain && it.chain.name)
					push(chains, it.chain.name);
				if (it.set && it.set.name)
					sets[it.set.name] = (type(it.set.elem) == 'array') ? length(it.set.elem) : 0;
				if (it.counter && it.counter.name)
					counters[it.counter.name] = { packets: int(it.counter.packets || 0), bytes: int(it.counter.bytes || 0) };
				if (it.rule && type(it.rule.expr) == 'array') {
					for (let expr in it.rule.expr)
						if (expr.queue && type(expr.queue.num) == 'int')
							queue_numbers['' + expr.queue.num] = true;
				}
			}
		}
		dump = run_cmd('nft -t list table inet ' + SINGBOX_NFT_TABLE + ' 2>/dev/null') || '';
		if (dump == '')
			dump = run_cmd('nft list table inet ' + SINGBOX_NFT_TABLE + ' 2>/dev/null') || '';
		if (length(dump) > 12000)
			dump = substr(dump, 0, 12000) + '\n... (обрезано до 12 КБ)';
	}

	let r_lines = split((ip_rules4 || '') + '\n' + (ip_rules6 || ''), '\n');
	let matched_rules = [];
	let pref1_rules = [];
	for (let i = 0; i < length(r_lines); i++) {
		let l = trim(r_lines[i]);
		if (l == '') continue;
		let pm = match(l, /^([0-9]+):/);
		if (!pm) continue;
		let pref = int(pm[1]);
		if (pref == 1 && (match(l, /^1:[ \t]+from all lookup ([0-9]+)[ \t]*$/) != null || index(l, '127.0.0.1') >= 0 || index(l, '::1') >= 0 || index(l, 'iif ') >= 0))
			push(pref1_rules, l);
		else if ((rule_idx > 0 && pref >= rule_idx && pref <= rule_idx + 2) || (fb_idx > 0 && pref == fb_idx))
			push(matched_rules, l);
	}
	let rt4 = trim(run_cmd('ip -4 route show table ' + tbl_idx + ' 2>/dev/null') || '');
	let rt6 = trim(run_cmd('ip -6 route show table ' + tbl_idx + ' 2>/dev/null') || '');

	let sys_dir = '/sys/class/net/' + tun_if;
	let tun_exists = fs.access(sys_dir, 'r') == true;
	let tun_state = tun_exists ? trim(read_trimmed(sys_dir + '/operstate') || 'unknown') : 'missing';
	let tun_mtu = tun_exists ? int(read_trimmed(sys_dir + '/mtu') || 0) : 0;
	let rx_bytes = tun_exists ? int(read_trimmed(sys_dir + '/statistics/rx_bytes') || 0) : 0;
	let tx_bytes = tun_exists ? int(read_trimmed(sys_dir + '/statistics/tx_bytes') || 0) : 0;
	let rx_pkts = tun_exists ? int(read_trimmed(sys_dir + '/statistics/rx_packets') || 0) : 0;
	let tx_pkts = tun_exists ? int(read_trimmed(sys_dir + '/statistics/tx_packets') || 0) : 0;

	return {
		singbox_table_exists: tbl_exists,
		singbox_table_name: SINGBOX_NFT_TABLE,
		owned_marker_exists: owned != null,
		owned_marker: owned,
		fw4_file_path: FW4_AUTO_REDIRECT_FILE,
		fw4_file_exists: fw4_file_exists,
		fw4_file_preview: fw4_file_preview,
		chains: chains,
		sets: sets,
		counters: counters,
		prematch: { readable: nft_parsed, queues: map(keys(queue_numbers), function(number) { return read_nfqueue(int(number), pid); }) },
		table_index: tbl_idx,
		rule_index: rule_idx,
		fallback_rule_index: fb_idx,
		matched_rules: matched_rules,
		pref1_rules: pref1_rules,
		routes_v4: rt4,
		routes_v6: rt6,
		tun_iface: tun_if,
		tun_exists: tun_exists,
		tun_operstate: tun_state,
		tun_mtu: tun_mtu,
		rx_bytes: rx_bytes,
		tx_bytes: tx_bytes,
		rx_packets: rx_pkts,
		tx_packets: tx_pkts,
		dump: dump
	};
}

function diag_read_nft_live() {
	let exists_tbl = nft_table_exists();
	let counters = {};
	let sets = {};
	let dump = '';
	if (!exists_tbl)
		return { exists: false, counters: counters, sets: sets, fastpath_share_pct: null, dump: '' };

	let cj_raw = run_cmd('nft -j list counters table inet ' + NFT_TABLE + ' 2>/dev/null') || '';
	let cj = null;
	try { cj = json(cj_raw); } catch (e) { cj = null; }
	if (type(cj) == 'object' && type(cj.nftables) == 'array') {
		for (let i = 0; i < length(cj.nftables); i++) {
			let c = cj.nftables[i] ? cj.nftables[i].counter : null;
			if (c && c.name) {
				counters[c.name] = {
					packets: int(c.packets || 0),
					bytes: int(c.bytes || 0)
				};
			}
		}
	}

	let sj_raw = run_cmd('nft -j list sets table inet ' + NFT_TABLE + ' 2>/dev/null') || '';
	let sj = null;
	try { sj = json(sj_raw); } catch (e) { sj = null; }
	if (type(sj) == 'object' && type(sj.nftables) == 'array') {
		for (let i = 0; i < length(sj.nftables); i++) {
			let s = sj.nftables[i] ? sj.nftables[i].set : null;
			if (s && s.name) {
				let cnt = (type(s.elem) == 'array') ? length(s.elem) : 0;
				sets[s.name] = cnt;
			}
		}
	}

	let fp_bytes = (counters.cnt_fastpath_pkts ? counters.cnt_fastpath_pkts.bytes : 0) +
		(counters.cnt_fastpath_bypass ? counters.cnt_fastpath_bypass.bytes : 0);
	let px_bytes = counters.cnt_proxy_pkts ? counters.cnt_proxy_pkts.bytes : 0;
	let tot_bytes = fp_bytes + px_bytes;
	let fp_pct = (tot_bytes > 0) ? (int((fp_bytes * 1000.0) / tot_bytes + 0.5) / 10.0) : null;

	// Terse table dump (hides massive IP sets while preserving rules, chains & counters)
	dump = run_cmd('nft -t list table inet ' + NFT_TABLE + ' 2>/dev/null') || '';
	if (dump == '')
		dump = run_cmd('nft list table inet ' + NFT_TABLE + ' 2>/dev/null') || '';
	if (length(dump) > 12000)
		dump = substr(dump, 0, 12000) + '\n... (обрезано до 12 КБ)';

	return {
		exists: true,
		counters: counters,
		sets: sets,
		fastpath_bytes: fp_bytes,
		proxy_bytes: px_bytes,
		fastpath_share_pct: fp_pct,
		dump: dump
	};
}

function diag_parse_nslookup_v4(out) {
	if (!out || out == '') return [];
	let lines = split(out, '\n');
	let after_name = false;
	let ips = [];
	let seen = {};
	for (let i = 0; i < length(lines); i++) {
		let l = trim(lines[i]);
		if (match(l, /^Name:/i)) {
			after_name = true;
			continue;
		}
		if (!after_name)
			continue;
		let m = match(l, /^Address([ \t]+[0-9]+)?[ \t]*:[ \t]*([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)/i);
		if (m && is_valid_ipv4(m[2]) && !seen[m[2]]) {
			seen[m[2]] = true;
			push(ips, m[2]);
		}
	}
	return ips;
}

function diag_pick_proxy_test_domain(cfg, sel) {
	let prefer = ['youtube.com', 'chatgpt.com', 'openai.com', 'instagram.com', 'discord.com', 'x.com', 'github.com', 'rutracker.org'];
	let ndoms = (sel && type(sel.nftset_domains) == 'array') ? sel.nftset_domains : [];
	if (length(ndoms) > 0) {
		let set = {};
		for (let i = 0; i < length(ndoms) && i < 2000; i++)
			set[ndoms[i]] = true;
		for (let i = 0; i < length(prefer); i++) {
			if (set[prefer[i]])
				return { domain: prefer[i], from_config: true };
		}
		for (let i = 0; i < length(ndoms); i++) {
			let d = ndoms[i];
			if (index(d, '.') > 0 && length(d) >= 4 && length(d) <= 64)
				return { domain: d, from_config: true };
		}
	}
	// Check inline domains in enabled proxied sections
	let secs = (cfg && type(cfg.sections) == 'array') ? cfg.sections : [];
	for (let i = 0; i < length(secs); i++) {
		let s = secs[i];
		if (!s || s.enabled == '0') continue;
		let tref = (s.balancer_ref && s.balancer_ref != '') ? s.balancer_ref : s.outbound_ref;
		if (!tref || tref == 'direct' || tref == 'block') continue;
		let doms = normalize_domains_list(as_list(s.domains));
		for (let k = 0; k < length(doms); k++) {
			let d = doms[k];
			if (substr(d, 0, 8) == 'keyword:') continue;
			if (substr(d, 0, 5) == 'full:') d = substr(d, 5);
			if (index(d, '.') > 0 && length(d) >= 4 && length(d) <= 64)
				return { domain: d, from_config: true };
		}
	}
	// Check if user has popular catalog rulesets enabled
	for (let i = 0; i < length(secs); i++) {
		let s = secs[i];
		if (!s || s.enabled == '0') continue;
		let tref = (s.balancer_ref && s.balancer_ref != '') ? s.balancer_ref : s.outbound_ref;
		if (!tref || tref == 'direct' || tref == 'block') continue;
		let rsets = as_list(s.rulesets);
		for (let k = 0; k < length(rsets); k++) {
			let rid = rsets[k];
			if (index(rid, 'youtube') >= 0) return { domain: 'youtube.com', from_config: true };
			if (index(rid, 'discord') >= 0) return { domain: 'discord.com', from_config: true };
			if (index(rid, 'openai') >= 0 || index(rid, 'chatgpt') >= 0) return { domain: 'chatgpt.com', from_config: true };
			if (index(rid, 'instagram') >= 0 || index(rid, 'meta') >= 0) return { domain: 'instagram.com', from_config: true };
			if (rid == 'ru_blocked' || rid == 'refilter' || index(rid, 'blocked') >= 0)
				return { domain: 'instagram.com', from_config: true };
		}
	}
	return { domain: 'chatgpt.com', from_config: false };
}

function diag_run_live_probes(cfg, net, sel, running) {
	let g = (cfg && cfg.global) ? cfg.global : {};
	let direct_dom = (g.exclude_ru_default != '0') ? 'ya.ru' : 'example.com';
	let p_pick = diag_pick_proxy_test_domain(cfg, sel);
	let proxy_dom = p_pick.domain;
	let fakeip_range = (g.fakeip_range && is_valid_cidr(g.fakeip_range)) ? g.fakeip_range : '198.18.0.0/15';
	let curl = find_bin(['/usr/bin/curl']);
	let nsl = find_bin(['/usr/bin/nslookup', '/bin/nslookup']);
	let probe_dir = RUN_DIR + '/diag_probe_' + self_pid() + '_' + time();
	ensure_dir(probe_dir);

	let cmds = [];
	if (nsl) {
		push(cmds, '(t0=$(cut -d" " -f1 /proc/uptime 2>/dev/null || echo 0); out=$(' + sh_quote(nsl) + ' -timeout=2 ' + sh_quote(direct_dom) + ' 127.0.0.1 2>&1); rc=$?; t1=$(cut -d" " -f1 /proc/uptime 2>/dev/null || echo 0); printf "RC=%s T0=%s T1=%s\n%s\n" "$rc" "$t0" "$t1" "$out" > ' + sh_quote(probe_dir + '/dns_direct.txt') + ') &');
		push(cmds, '(t0=$(cut -d" " -f1 /proc/uptime 2>/dev/null || echo 0); out=$(' + sh_quote(nsl) + ' -timeout=2 ' + sh_quote(proxy_dom) + ' 127.0.0.1 2>&1); rc=$?; t1=$(cut -d" " -f1 /proc/uptime 2>/dev/null || echo 0); printf "RC=%s T0=%s T1=%s\n%s\n" "$rc" "$t0" "$t1" "$out" > ' + sh_quote(probe_dir + '/dns_proxy.txt') + ') &');
		if (running) {
			push(cmds, '(t0=$(cut -d" " -f1 /proc/uptime 2>/dev/null || echo 0); out=$(' + sh_quote(nsl) + ' -port=5300 -timeout=2 ' + sh_quote(direct_dom) + ' 127.0.0.1 2>&1); rc=$?; t1=$(cut -d" " -f1 /proc/uptime 2>/dev/null || echo 0); printf "RC=%s T0=%s T1=%s\n%s\n" "$rc" "$t0" "$t1" "$out" > ' + sh_quote(probe_dir + '/dns_sb.txt') + ') &');
		}
	}
	if (curl) {
		push(cmds, '(out=$(' + sh_quote(curl) + ' -sSI --connect-timeout 2 --max-time 3 -o /dev/null -w "%{http_code} %{time_total}" https://raw.githubusercontent.com/ 2>/dev/null); printf "%s\n" "$out" > ' + sh_quote(probe_dir + '/gh.txt') + ') &');
		push(cmds, '(out=$(' + sh_quote(curl) + ' -sSI --connect-timeout 2 --max-time 3 -o /dev/null -w "%{http_code} %{time_total}" https://fastly.jsdelivr.net/ 2>/dev/null); printf "%s\n" "$out" > ' + sh_quote(probe_dir + '/mirror.txt') + ') &');
	}
	if (length(cmds) > 0)
		run_cmd_status(join(' ', cmds) + ' wait');

	let parse_sec_ms = function(s) {
		let m = match(trim('' + (s || '')), /^([0-9]+)\.([0-9]+)/);
		if (!m) return 0;
		return int(m[1]) * 1000 + int(substr(m[2] + '000', 0, 3));
	};
	let parse_nsl_file = function(path) {
		let raw = null;
		try { raw = fs.readfile(path); } catch (e) { raw = null; }
		if (!raw) return { ok: false, ips: [], ms: 0, rc: -1 };
		let nl = index(raw, '\n');
		let hdr = (nl >= 0) ? substr(raw, 0, nl) : raw;
		let body = (nl >= 0) ? substr(raw, nl + 1) : '';
		let hm = match(hdr, /^RC=(-?[0-9]+) T0=([0-9.]+) T1=([0-9.]+)/);
		let rc = hm ? int(hm[1]) : 1;
		let ms = hm ? (parse_sec_ms(hm[3]) - parse_sec_ms(hm[2])) : 0;
		if (ms < 0) ms = 0;
		let ips = diag_parse_nslookup_v4(body);
		return { ok: (rc == 0 && length(ips) > 0), ips: ips, ms: ms, rc: rc };
	};
	let parse_http_file = function(path) {
		let raw = trim(read_trimmed(path) || '');
		let m = match(raw, /^([0-9]{3}) ([0-9]+\.[0-9]+)/);
		if (!m) return { ok: false, code: 0, ms: 0 };
		let code = int(m[1]);
		let ms = parse_sec_ms(m[2]);
		return { ok: (code >= 200 && code < 500), code: code, ms: ms };
	};

	let d_res = nsl ? parse_nsl_file(probe_dir + '/dns_direct.txt') : { ok: false, ips: [], ms: 0, rc: -1, missing_tool: true };
	let p_res = nsl ? parse_nsl_file(probe_dir + '/dns_proxy.txt') : { ok: false, ips: [], ms: 0, rc: -1, missing_tool: true };
	let sb_res = (nsl && running) ? parse_nsl_file(probe_dir + '/dns_sb.txt') : { ok: false, ips: [], ms: 0, rc: -1, skipped: !running };
	let gh_res = curl ? parse_http_file(probe_dir + '/gh.txt') : { ok: false, code: 0, ms: 0, missing_tool: true };
	let mr_res = curl ? parse_http_file(probe_dir + '/mirror.txt') : { ok: false, code: 0, ms: 0, missing_tool: true };

	run_cmd_status('rm -rf ' + sh_quote(probe_dir) + ' >/dev/null 2>&1');

	let direct_is_fakeip = false;
	for (let i = 0; i < length(d_res.ips); i++) {
		if (diag_ip4_in_cidr(d_res.ips[i], fakeip_range)) {
			direct_is_fakeip = true;
			break;
		}
	}
	let proxy_is_fakeip = false;
	for (let i = 0; i < length(p_res.ips); i++) {
		if (diag_ip4_in_cidr(p_res.ips[i], fakeip_range)) {
			proxy_is_fakeip = true;
			break;
		}
	}

	// In selective_realip_nftset mode, check if any resolved proxy IP landed in @proxy_dyn4
	let proxy_in_dyn4 = null;
	let eff_sc = (net && net.effective_scope) ? net.effective_scope : (sel ? sel.effective_scope : '');
	if (running && eff_sc == 'selective_realip_nftset' && length(p_res.ips) > 0 && nft_table_exists()) {
		proxy_in_dyn4 = false;
		for (let i = 0; i < length(p_res.ips); i++) {
			let ip = p_res.ips[i];
			if (is_valid_ipv4(ip) && run_cmd_status('nft get element inet ' + NFT_TABLE + " proxy_dyn4 '{ " + ip + " }' >/dev/null 2>&1") == 0) {
				proxy_in_dyn4 = true;
				break;
			}
		}
	}

	return {
		has_nslookup: nsl != null,
		has_curl: curl != null,
		direct: { domain: direct_dom, ok: d_res.ok, ips: d_res.ips, ms: d_res.ms, is_fakeip: direct_is_fakeip },
		proxy: { domain: proxy_dom, from_config: p_pick.from_config, ok: p_res.ok, ips: p_res.ips, ms: p_res.ms, is_fakeip: proxy_is_fakeip, in_proxy_dyn4: proxy_in_dyn4 },
		singbox_dns: { port: 5300, ok: sb_res.ok, ips: sb_res.ips, ms: sb_res.ms, skipped: sb_res.skipped == true },
		github: gh_res,
		mirror: mr_res
	};
}

function do_diagnostics_impl(opts) {
	let t_start = now_ms();
	let run_live = !(type(opts) == 'object' && opts.live_probes === false);
	let cfg = get_raw_config();
	let g = cfg.global || {};
	let eng = detect_engine();
	let low = is_low_ram_effective(g);
	let pid = managed_pid();
	let running = pid > 0;
	let net = read_json_file(RUN_DIR + '/net.json');
	let ctx = gather_ctx(cfg, eng, low);
	let dm_info = ctx.dnsmasq_info || inspect_dnsmasq();
	let diag_scope = diagnose_scope(cfg, ctx);
	let sel = diag_scope.sel;
	let sdiag = diag_scope.scope_diag;

	// Detect unapplied UCI changes vs running net.json
	let raw_cfg_mode = g.intercept_mode || 'tproxy';
	if (raw_cfg_mode != 'tproxy' && raw_cfg_mode != 'tun' && raw_cfg_mode != 'tun_auto')
		raw_cfg_mode = 'tproxy';
	let cfg_mode = (low && raw_cfg_mode != 'tun_auto') ? 'tproxy' : raw_cfg_mode;
	let tun_auto_caps = detect_tun_auto_capabilities(eng, cfg, net);
	let tun_auto_compat = null;
	if (raw_cfg_mode == 'tun_auto' || (type(net) == 'object' && net.mode == 'tun_auto')) {
		try { tun_auto_compat = quick_tun_auto_status_compat(cfg, eng, net, tun_auto_caps, sel); } catch (e) { tun_auto_compat = null; }
	}
	let cfg_scope = g.intercept_scope || 'selective';
	let cfg_dns_mode = g.dns_mode || 'fakeip';
	let cfg_skip_dm = (g.skip_dnsmasq == '1');
	let cfg_dns_hijack = (g.dns_hijack != '0');
	let cfg_block_doh = (g.block_doh != '0');
	let unapplied_diffs = [];
	if (running && type(net) == 'object') {
		if ((net.mode || '') != cfg_mode)
			push(unapplied_diffs, 'Режим перехвата: ' + uc(net.mode || '?') + ' (активно) → ' + uc(cfg_mode) + ' (в настройках, не применено)');
		if ((net.intercept_scope || 'selective') != cfg_scope)
			push(unapplied_diffs, 'Охват перехвата: ' + (net.intercept_scope || 'selective') + ' (активно) → ' + cfg_scope + ' (не применено)');
		if ((net.dns_mode || 'fakeip') != cfg_dns_mode)
			push(unapplied_diffs, 'Режим DNS: ' + (net.dns_mode || 'fakeip') + ' (активно) → ' + cfg_dns_mode + ' (не применено)');
		if ((net.skip_dnsmasq == true) != cfg_skip_dm)
			push(unapplied_diffs, 'skip_dnsmasq: ' + (net.skip_dnsmasq ? '1' : '0') + ' (активно) → ' + (cfg_skip_dm ? '1' : '0') + ' (не применено)');
		if (ru_direct_changed(net, g))
			push(unapplied_diffs, 'Geo RU → Direct изменено в маршрутах и ещё не применено');
		if ((net.dns_hijack == true) != cfg_dns_hijack)
			push(unapplied_diffs, 'DNS Hijack: ' + (net.dns_hijack ? 'вкл' : 'выкл') + ' (активно) → ' + (cfg_dns_hijack ? 'вкл' : 'выкл') + ' (не применено)');
	}
	let config_applied_match = !running || (length(unapplied_diffs) == 0 && type(net) == 'object');

	// Effective active scope (live net.json if running, else freshly diagnosed)
	let active_eff_scope = (running && type(net) == 'object' && net.effective_scope)
		? net.effective_scope
		: sdiag.effective_scope;
	let active_mode = (running && type(net) == 'object' && net.mode) ? net.mode : cfg_mode;
	let active_dns_mode = (running && type(net) == 'object' && net.dns_mode) ? net.dns_mode : cfg_dns_mode;

	// Build step-by-step decision trace
	let decision_steps = [];
	push(decision_steps, {
		step: 'Режим перехвата в настройках',
		value: cfg_scope == 'all' ? 'Full TPROXY (Sniff)' : 'Selective (Fast Path)',
		status: cfg_scope == 'all' ? 'info' : 'ok',
		note: cfg_scope == 'all' ? 'Явно выбран полный перехват всего трафика' : 'Запрошен выборочный перехват (прямой трафик через ядро)'
	});
	push(decision_steps, {
		step: 'Режим DNS',
		value: cfg_dns_mode == 'fakeip' ? 'FakeIP (' + (g.fakeip_range || '198.18.0.0/15') + ')' : 'Real-IP',
		status: cfg_dns_mode == 'fakeip' ? 'ok' : 'info',
		note: cfg_dns_mode == 'fakeip'
			? 'FakeIP поддерживает любые .srs списки и regex без лимита доменов'
			: 'В Real-IP выборочный перехват требует dnsmasq-full (nftset), отсутствие regex/keyword и ≤ ' + sdiag.domain_budget + ' доменов'
	});
	if (cfg_scope != 'all' && cfg_dns_mode != 'fakeip') {
		push(decision_steps, {
			step: 'Интеграция с dnsmasq',
			value: cfg_skip_dm ? 'Отключена (skip_dnsmasq=1)' : 'Включена',
			status: cfg_skip_dm ? 'error' : 'ok',
			note: cfg_skip_dm ? 'truba-proxy не может записывать правила nftset в dnsmasq' : 'truba-proxy управляет drop-in конфигом dnsmasq'
		});
		push(decision_steps, {
			step: 'Поддержка nftset в dnsmasq',
			value: dm_info.found
				? (dm_info.has_nftset ? ('Поддерживается (dnsmasq ' + (dm_info.version || '?') + ')') : ('Не поддерживается (dnsmasq ' + (dm_info.version || '?') + ')'))
				: 'dnsmasq не найден',
			status: dm_info.has_nftset ? 'ok' : 'error',
			note: dm_info.has_nftset ? 'В compile-time options присутствует nftset' : 'Нужен пакет dnsmasq-full с поддержкой nftset'
		});
	}
	if (cfg_scope != 'all') {
		let has_ca = length(sdiag.offending_sections || []) > 0;
		push(decision_steps, {
			step: 'Проверка глобальных catch-all секций',
			value: has_ca ? ('Найдено: ' + length(sdiag.offending_sections)) : 'Не найдено',
			status: has_ca ? 'warn' : 'ok',
			note: has_ca
				? ('Секции без фильтра доменов/IP/клиентов: ' + join(', ', map(sdiag.offending_sections, function(x) { return x.name; })))
				: 'Все прокси-секции имеют конкретные фильтры назначения или клиентов'
		});
	}
	if (cfg_scope != 'all' && cfg_dns_mode != 'fakeip') {
		let dom_st = 'ok';
		let dom_val = sdiag.nftset_domains_count + ' / ' + sdiag.domain_budget + ' доменов';
		let dom_note = 'Все домены активных секций укладываются в бюджет dnsmasq nftset';
		if (sdiag.reason_code == 'domain_budget_exceeded') {
			dom_st = 'warn';
			dom_val = '>' + sdiag.domain_budget + ' доменов (превышен лимит)';
			dom_note = sdiag.reason_detail;
		} else if (sdiag.reason_code == 'unsupported_matchers') {
			dom_st = 'warn';
			dom_val = 'Найдены domain_keyword / domain_regex';
			dom_note = sdiag.reason_detail;
		} else if (sdiag.reason_code == 'ruleset_decompile_failed') {
			dom_st = 'error';
			dom_val = 'Ошибка распаковки .srs';
			dom_note = sdiag.reason_detail;
		} else if (sdiag.reason_code == 'ruleset_missing') {
			dom_st = 'error';
			dom_val = 'Отсутствуют локальные .srs';
			dom_note = sdiag.reason_detail;
		} else if (sdiag.reason_code == 'skip_dnsmasq' || sdiag.reason_code == 'no_dnsmasq_nftset' || sdiag.reason_code == 'unscoped_catchall') {
			dom_st = length(sdiag.offending_sources || []) > 0 ? 'warn' : 'info';
			dom_val = (length(sdiag.offending_sources || []) > 0)
				? ('Есть проблемы в ' + length(sdiag.offending_sources) + ' источн.')
				: (sdiag.domains_counted + ' / ' + sdiag.domain_budget + ' доменов');
			dom_note = (length(sdiag.offending_sources || []) > 0)
				? 'Помимо основной причины, в списках доменов найдены ограничения для dnsmasq nftset'
				: 'Объём доменов совместим с dnsmasq nftset';
		}
		push(decision_steps, {
			step: 'Анализ списков доменов для nftset',
			value: dom_val,
			status: dom_st,
			note: dom_note
		});
		if (sdiag.effective_scope != 'selective_realip_nftset') {
			let rb = sdiag.ru_bypass || {};
			push(decision_steps, {
				step: 'Резервный RU GeoIP Bypass',
				value: rb.active ? ('Активен (' + rb.cidrs_v4 + ' RU префиксов)') : 'Не активирован',
				status: rb.active ? 'ok' : 'warn',
				note: rb.skip_detail || (rb.active ? ('Источник: ' + rb.source) : 'RU GeoIP недоступен')
			});
		}
	}
	push(decision_steps, {
		step: 'Итоговый режим перехвата',
		value: diag_scope_label(active_eff_scope) + ' (' + active_eff_scope + ')',
		status: (active_eff_scope == 'selective_fakeip' || active_eff_scope == 'selective_realip_nftset') ? 'ok'
			: ((active_eff_scope == 'all_fallback') ? 'warn' : 'info'),
		note: !config_applied_match
			? 'Внимание: активный режим отличается от несохранённых/неприменённых настроек (ожидается ' + diag_scope_label(sdiag.effective_scope) + ')'
			: (sdiag.reason_detail || sdiag.reason_title)
	});

	// Collect all live diagnostic checks
	let checks = [];

	// 1. Engine & process check
	let rss_kb = running ? diag_read_pid_rss_kb(pid) : 0;
	let conf_path = RUN_DIR + '/config.json';
	let conf_exists = fs.access(conf_path, 'r') == true;
	let sb_check_ok = null;
	let sb_check_err = '';
	if (eng.found && eng.path && conf_exists) {
		let cr = run_cmd_capture(sh_quote(eng.path) + ' check -c ' + sh_quote(conf_path) + ' 2>&1');
		sb_check_ok = (cr.rc == 0);
		if (!sb_check_ok)
			sb_check_err = substr(trim(cr.out || ''), 0, 220);
	}
	let clash_ver = running ? clash_api_request(cfg, 'GET', '/version', 2) : { ok: false, error: 'not_running' };
	let clash_conns = (running && clash_ver.ok) ? clash_api_request(cfg, 'GET', '/connections', 2) : { ok: false };
	let clash_proxies = (running && clash_ver.ok) ? clash_api_request(cfg, 'GET', '/proxies', 2) : { ok: false };
	let active_conns_cnt = (clash_conns.ok && type(clash_conns.data) == 'object' && type(clash_conns.data.connections) == 'array')
		? length(clash_conns.data.connections) : null;

	let eng_status = 'ok';
	if (!eng.found) eng_status = 'error';
	else if (!running || sb_check_ok === false) eng_status = (g.enabled == '1' ? 'error' : 'warn');
	else if (!clash_ver.ok && (g.clash_api_listen || '127.0.0.1:9090') != '') eng_status = 'warn';
	let eng_summary = !eng.found
		? 'Бинарник sing-box не установлен'
		: ((eng.engine_variant || 'sing-box') + (eng.version ? (' v' + eng.version) : '') +
			(running ? (' · PID ' + pid + (rss_kb > 0 ? (' · ' + int((rss_kb + 512) / 1024) + ' МБ RAM') : '')) : ' · остановлен') +
			(sb_check_ok === false ? ' · ошибка config.json' : ''));
	let engine_check = {
		id: 'engine',
		group: 'core',
		title: 'Ядро прокси (sing-box)',
		status: eng_status,
		summary: eng_summary,
		details: [
			{ k: 'Бинарник', v: eng.found ? (eng.path + ' (' + (eng.engine_variant || 'sing-box') + ' ' + (eng.version || '?') + ', ' + (eng.version_family || '?') + ')') : 'Не найден' },
			{ k: 'Процесс', v: running ? ('Запущен (PID ' + pid + (rss_kb > 0 ? (', RSS ' + (int(rss_kb * 10 / 1024) / 10.0) + ' МБ') : '') + ')') : 'Не запущен' },
			{ k: 'Лимит UDP NAT', v: net && int(net.udp_nat_max || 0) > 0 ? ('' + net.udp_nat_max) : 'По умолчанию в sing-box' },
			{ k: 'Валидация config.json', v: !conf_exists ? 'Конфиг ещё не собран' : (sb_check_ok === true ? 'OK (sing-box check)' : (sb_check_ok === false ? ('Ошибка: ' + sb_check_err) : 'Не проверялось')) },
			{ k: 'Clash API', v: !running ? 'Сервис остановлен' : (clash_ver.ok ? ('Доступен (' + (g.clash_api_listen || '127.0.0.1:9090') + (active_conns_cnt != null ? (', соединений: ' + active_conns_cnt) : '') + ')') : ('Недоступен (' + (clash_ver.error || 'timeout') + ')')) },
			{ k: 'Резервная копия (Last-Good)', v: fs.access(LAST_GOOD_DIR + '/config.json', 'r') ? 'Есть (автооткат готов)' : 'Нет' }
		]
	};
	push(checks, engine_check);

	// 2. Nftables & Fast-Path counters
	let nft_live = diag_read_nft_live();
	let is_tun_auto_active = (active_mode == 'tun_auto');
	let is_tun_auto_cfg = (raw_cfg_mode == 'tun_auto');
	let ip_rules4 = run_cmd('ip rule show 2>/dev/null') || '';
	let ip_rules6 = ctx.ipv6_available ? (run_cmd('ip -6 rule show 2>/dev/null') || '') : '';
	let ta_tbl_idx = int((net && net.mode == 'tun_auto' && net.tun_auto_table_index) ? net.tun_auto_table_index : tun_auto_caps.iproute2.table_index);
	let ta_rule_idx = int((net && net.mode == 'tun_auto' && net.tun_auto_rule_index) ? net.tun_auto_rule_index : tun_auto_caps.iproute2.rule_index);
	let ta_fb_idx = int((net && net.mode == 'tun_auto' && net.tun_auto_fallback_rule_index) ? net.tun_auto_fallback_rule_index : tun_auto_caps.iproute2.fallback_rule_index);
	let tun_if = (net && net.tun_iface) ? net.tun_iface : (g.tun_iface || 'singtun0');
	if (running && (active_mode == 'tun' || active_mode == 'tun_auto') && net) {
		let queues = fs.lsdir('/sys/class/net/' + tun_if + '/queues') || [];
		let rx = length(filter(queues, function(q) { return index(q, 'rx-') == 0; }));
		push(engine_check.details, {
			k: 'Стек и очереди TUN',
			v: (net.tun_stack_effective || net.tun_stack || '—') + ' · ' + (tun_multi_queue_live(tun_if) ? 'multi_queue включён' : 'multi_queue выключен') + ' · RX ' + rx
		});
	}
	let tun_auto_state = (is_tun_auto_active || is_tun_auto_cfg || singbox_nft_table_exists())
		? diag_read_tun_auto_live(pid, ip_rules4, ip_rules6, tun_if, ta_tbl_idx, ta_rule_idx, ta_fb_idx)
		: null;

	let nft_status = 'ok';
	let nft_summary = '';
	let nft_details = [];
	if (is_tun_auto_active) {
		let sb_ok = (tun_auto_state && tun_auto_state.singbox_table_exists);
		nft_status = !running ? 'info' : ((nft_live.exists && sb_ok) ? 'ok' : 'error');
		nft_summary = (sb_ok ? ('inet ' + SINGBOX_NFT_TABLE + ' активна (sing-box)') : ('inet ' + SINGBOX_NFT_TABLE + ' отсутствует!')) +
			' · inet truba_proxy ' + (nft_live.exists ? '(DNS/DoH/Sched)' : 'отсутствует');
		nft_details = [
			{ k: 'Таблица sing-box (авто)', v: sb_ok ? ('table inet ' + SINGBOX_NFT_TABLE + ' (' + length(tun_auto_state.chains) + ' цепочек, ' + length(keys(tun_auto_state.sets)) + ' сетов)') : 'Отсутствует' },
			{ k: 'Таблица truba_proxy (минимальная)', v: nft_live.exists ? 'Активна (только DNS Hijack / DoH / Sched)' : 'Отсутствует' },
			{ k: 'Хук fw4 Auto Redirect', v: (tun_auto_state && tun_auto_state.fw4_file_exists) ? (FW4_AUTO_REDIRECT_FILE + ' ✓') : 'Отсутствует (sing-box не создал файл)' },
			{ k: 'Активный режим', v: 'TUN_AUTO · ' + diag_scope_label(active_eff_scope) + ' (' + active_eff_scope + ')' },
			{ k: 'Метки (bits 0..7)', v: 'in=' + ((net && net.tun_auto_input_mark) || tun_auto_caps.marks.input_mark) + ' · out=' + ((net && net.tun_auto_output_mark) || tun_auto_caps.marks.output_mark) + (((net && net.tun_auto_reset_mark) || (tun_auto_caps.sb_1_13 ? tun_auto_caps.marks.reset_mark : '')) != '' ? (' · reset=' + ((net && net.tun_auto_reset_mark) || tun_auto_caps.marks.reset_mark)) : '') },
			{ k: 'Окно Fast-Path счётчиков', v: 'В TUN Auto Redirect прямой трафик идёт мимо inet truba_proxy и sing-box; правила перенаправления находятся в table inet ' + SINGBOX_NFT_TABLE }
		];
	} else {
		nft_status = !running ? 'info' : (nft_live.exists ? ((active_eff_scope == 'all_fallback') ? 'warn' : 'ok') : 'error');
		let fp_txt = (nft_live.fastpath_share_pct != null) ? ('Fast Path ' + nft_live.fastpath_share_pct + '%') : 'нет трафика';
		nft_summary = !nft_live.exists
			? (running ? 'Таблица inet truba_proxy отсутствует!' : 'Таблица inet truba_proxy не загружена (прокси остановлен)')
			: ('inet truba_proxy активна · ' + uc(active_mode) + ' · ' + diag_scope_label(active_eff_scope) + ' · ' + fp_txt);
		nft_details = [
			{ k: 'Таблица nftables', v: nft_live.exists ? 'table inet truba_proxy активна' : 'Отсутствует' },
			{ k: 'Активный режим', v: uc(active_mode) + ' · ' + diag_scope_label(active_eff_scope) + ' (' + active_eff_scope + ')' },
			{ k: 'Доля Fast Path (ядро)', v: nft_live.fastpath_share_pct != null ? (nft_live.fastpath_share_pct + '% байт мимо sing-box') : 'Ожидание трафика' },
			{ k: 'Сет @proxy_dyn4 / 6 (Real-IP)', v: '' + (nft_live.sets.proxy_dyn4 || 0) + ' / ' + (nft_live.sets.proxy_dyn6 || 0) + ' IP' },
			{ k: 'Сет @proxy_cidrs4 / 6', v: '' + (nft_live.sets.proxy_cidrs4 || 0) + ' / ' + (nft_live.sets.proxy_cidrs6 || 0) + ' подсетей' },
			{ k: 'Сет @bypass_ru4', v: '' + (nft_live.sets.bypass_ru4 || 0) + ' префиксов' },
			{ k: 'Клиенты full / direct / sched_block', v: '' + (nft_live.sets.full_proxy_clients4 || 0) + ' / ' + (nft_live.sets.direct_clients4 || 0) + ' / ' + (nft_live.sets.sched_block_clients4 || 0) }
		];
	}
	push(checks, {
		id: 'nftables',
		group: 'dataplane',
		title: is_tun_auto_active ? 'Nftables (sing-box + truba_proxy)' : 'Nftables и Fast-Path счётчики',
		status: nft_status,
		summary: nft_summary,
		details: nft_details,
		counters: nft_live.counters,
		sets: nft_live.sets,
		fastpath_share_pct: is_tun_auto_active ? null : nft_live.fastpath_share_pct,
		fastpath_bytes: is_tun_auto_active ? 0 : (nft_live.fastpath_bytes || 0),
		proxy_bytes: is_tun_auto_active ? 0 : (nft_live.proxy_bytes || 0)
	});

	// 3. Policy Routing, fwmark & transport socket/TUN
	let rt_table = is_tun_auto_active ? ta_tbl_idx : ((active_mode == 'tun') ? TUN_TABLE : TPROXY_TABLE);
	let rt_mark = is_tun_auto_active ? ((net && net.tun_auto_input_mark) || tun_auto_caps.marks.input_mark) : ((active_mode == 'tun') ? '0x2' : '0x1');
	let ip_route_tbl = run_cmd('ip route show table ' + rt_table + ' 2>/dev/null') || '';
	let has_fw_rule = false;
	let has_tbl_route = trim(ip_route_tbl) != '';
	if (is_tun_auto_active) {
		has_fw_rule = (tun_auto_state != null && length(tun_auto_state.matched_rules) > 0);
	} else {
		has_fw_rule = match(ip_rules4, regexp('fwmark ' + rt_mark + '/0xff.*lookup ' + rt_table)) != null ||
			(index(ip_rules4, 'lookup ' + rt_table) >= 0 && index(ip_rules4, '/0xff') >= 0);
	}
	let tproxy_port = int((net && net.tproxy_port) ? net.tproxy_port : (g.tproxy_port || 10805));
	let tproxy_listen = (active_mode == 'tproxy') ? diag_is_port_listening('tcp', tproxy_port) : null;
	let tun_up = (active_mode == 'tun' || is_tun_auto_active) ? fs.access('/sys/class/net/' + tun_if, 'r') : null;
	let ext_marks = [];
	let rl_lines = split(ip_rules4, '\n');
	for (let i = 0; i < length(rl_lines); i++) {
		let mm = match(rl_lines[i], /fwmark (0x[0-9a-fA-F]+(\/0x[0-9a-fA-F]+)?)/);
		if (mm && index(mm[1], '/0xff') < 0)
			push(ext_marks, mm[1]);
	}
	let rt_status = !running ? 'info' : ((has_fw_rule && has_tbl_route && ((active_mode == 'tun' || is_tun_auto_active) ? tun_up : tproxy_listen)) ? 'ok' : 'error');
	push(checks, {
		id: 'routing_rules',
		group: 'dataplane',
		title: is_tun_auto_active ? 'TUN Auto Redirect: ip rule, таблица и интерфейс' : 'Policy Routing, fwmark и сокет перехвата',
		status: rt_status,
		summary: !running
			? 'Не активно (прокси остановлен)'
			: (is_tun_auto_active
				? ((has_fw_rule && has_tbl_route ? ('ip rule #' + ta_rule_idx + ' → table ' + rt_table + ' OK') : ('Отсутствуют ip rule/route для table ' + rt_table)) +
					' · TUN ' + tun_if + (tun_up ? (' UP' + (tun_auto_state && tun_auto_state.tun_mtu ? (' · MTU ' + tun_auto_state.tun_mtu) : '')) : ' отсутствует'))
				: ((has_fw_rule && has_tbl_route ? ('ip rule ' + rt_mark + '/0xff → table ' + rt_table + ' OK') : ('Отсутствуют ip rule/route для table ' + rt_table)) +
					(active_mode == 'tproxy' ? (' · TPROXY :' + tproxy_port + (tproxy_listen ? ' слушает' : ' НЕ слушает')) : (' · TUN ' + tun_if + (tun_up ? ' UP' : ' отсутствует'))))),
		details: is_tun_auto_active ? [
			{ k: 'Policy rules (sing-box)', v: has_fw_rule ? join(' ; ', tun_auto_state.matched_rules) : ('Нет правил для индекса ' + ta_rule_idx) },
			{ k: 'Loopback redirect (pref 1)', v: (tun_auto_state && length(tun_auto_state.pref1_rules) > 0) ? join(' ; ', tun_auto_state.pref1_rules) : 'Нет активных pref 1 правил' },
			{ k: 'Таблица маршрутизации ' + rt_table, v: has_tbl_route ? replace(trim(ip_route_tbl), /\n/g, ' ; ') : 'Пусто' },
			{ k: 'Интерфейс TUN (' + tun_if + ')', v: tun_up ? ((tun_auto_state ? tun_auto_state.tun_operstate : 'UP') + (tun_auto_state && tun_auto_state.tun_mtu ? (' · MTU ' + tun_auto_state.tun_mtu) : '') + (tun_auto_state ? (' · RX ' + tun_auto_state.rx_packets + ' / TX ' + tun_auto_state.tx_packets + ' pkt') : '')) : 'Интерфейс не найден' },
			{ k: 'Маркер владения (cleanup)', v: (tun_auto_state && tun_auto_state.owned_marker_exists) ? (TUN_AUTO_OWNED_PATH + ' ✓') : 'Отсутствует' },
			{ k: 'Изоляция fwmark', v: 'Биты 0..7 (маска 0x000000ff), in=' + rt_mark + ', out=' + ((net && net.tun_auto_output_mark) || tun_auto_caps.marks.output_mark) + (length(ext_marks) ? (' · внешние метки: ' + join(', ', ext_marks)) : ' · коллизий с QoS (0x0fff0000) нет') }
		] : [
			{ k: 'Policy rule IPv4', v: has_fw_rule ? ('Активно (fwmark ' + rt_mark + '/0xff → table ' + rt_table + ')') : 'Отсутствует' },
			{ k: 'Таблица маршрутизации ' + rt_table, v: has_tbl_route ? replace(trim(ip_route_tbl), /\n/g, ' ; ') : 'Пусто' },
			{ k: active_mode == 'tproxy' ? ('Сокет TPROXY (:' + tproxy_port + ')') : ('Интерфейс TUN (' + tun_if + ')'), v: active_mode == 'tproxy' ? (tproxy_listen ? 'TCP LISTEN активен' : 'Порт не прослушивается') : (tun_up ? 'Интерфейс поднят' : 'Интерфейс не найден') },
			{ k: 'Изоляция fwmark', v: 'Биты 0..7 (маска 0x000000ff)' + (length(ext_marks) ? (' · внешние метки: ' + join(', ', ext_marks)) : ' · коллизий нет') }
		]
	});

	// 4. DNS stack (dnsmasq + sing-box DNS)
	let dm_pid = trim(run_cmd('pidof dnsmasq 2>/dev/null') || '');
	let dm_running = dm_pid != '';
	let sb_dns_listen = diag_is_port_listening('udp', 5300);
	let dm_dirs = active_dnsmasq_dirs();
	let dropin_path = '';
	let dropin_raw = '';
	let nftset_lines = 0;
	let has_srv_5300 = false;
	for (let i = 0; i < length(dm_dirs); i++) {
		let p = dm_dirs[i] + '/' + DNS_DROPIN;
		if (fs.access(p, 'r')) {
			dropin_path = p;
			try { dropin_raw = fs.readfile(p) || ''; } catch (e) { dropin_raw = ''; }
			break;
		}
	}
	if (dropin_raw != '') {
		let dl = split(dropin_raw, '\n');
		for (let i = 0; i < length(dl); i++) {
			if (substr(dl[i], 0, 7) == 'nftset=') nftset_lines++;
			if (index(dl[i], '127.0.0.1#5300') >= 0) has_srv_5300 = true;
		}
	}
	let dns_status = 'ok';
	if (!dm_running) dns_status = 'error';
	else if (running && !sb_dns_listen) dns_status = 'error';
	else if (running && !cfg_skip_dm && dropin_path == '') dns_status = 'error';
	else if (cfg_scope != 'all' && (!cfg_dns_hijack || !cfg_block_doh)) dns_status = 'warn';
	else if (cfg_scope != 'all' && cfg_dns_mode == 'realip' && !dm_info.has_nftset) dns_status = 'warn';
	push(checks, {
		id: 'dns_stack',
		group: 'dns',
		title: 'DNS стек (dnsmasq + sing-box DNS)',
		status: dns_status,
		summary: (dm_info.found ? ('dnsmasq ' + (dm_info.version || '') + (dm_info.has_nftset ? ' (nftset ✓)' : ' (без nftset)')) : 'dnsmasq не найден') +
			' · sing-box :5300 ' + (sb_dns_listen ? '✓' : '✕') +
			' · Hijack ' + (cfg_dns_hijack ? '✓' : 'выкл') +
			' · Block DoH ' + (cfg_block_doh ? '✓' : 'выкл'),
		details: [
			{ k: 'dnsmasq бинарник / версия', v: dm_info.found ? (dm_info.path + ' v' + (dm_info.version || '?') + (dm_running ? (' (PID ' + dm_pid + ')') : ' (ОСТАНОВЛЕН)')) : 'Не найден' },
			{ k: 'Опции сборки dnsmasq', v: dm_info.compile_opts != '' ? ((dm_info.has_nftset ? 'nftset ✓ · ' : 'nftset ✕ · ') + dm_info.compile_opts) : 'Не определены' },
			{ k: 'Drop-in конфиг dnsmasq', v: cfg_skip_dm ? 'Отключён (skip_dnsmasq=1)' : (dropin_path != '' ? (dropin_path + ' (server :5300 ' + (has_srv_5300 ? '✓' : '✕') + ', строк nftset=: ' + nftset_lines + ')') : 'Отсутствует') },
			{ k: 'sing-box DNS (127.0.0.1:5300)', v: sb_dns_listen ? 'UDP LISTEN активен' : (running ? 'НЕ слушает порт 5300!' : 'Прокси остановлен') },
			{ k: 'Перехват DNS / Блокировка DoH', v: 'DNS Hijack: ' + (cfg_dns_hijack ? 'вкл' : 'выкл') + ' · Block DoH: ' + (cfg_block_doh ? 'вкл' : 'выкл') + ' · Upstream: ' + (g.dns_protocol || 'doh') }
		]
	});

	// 5. Live DNS & FakeIP / Real-IP probe
	let probes = run_live ? diag_run_live_probes(cfg, net, sel, running) : null;
	if (probes) {
		let dl_status = 'ok';
		let dl_notes = [];
		if (!probes.has_nslookup) {
			dl_status = 'info';
			push(dl_notes, 'Утилита nslookup не найдена');
		} else {
			if (!probes.direct.ok) {
				dl_status = 'error';
				push(dl_notes, 'Прямой домен ' + probes.direct.domain + ' не резолвится');
			} else if (probes.direct.is_fakeip) {
				dl_status = 'warn';
				push(dl_notes, 'Прямой домен ' + probes.direct.domain + ' получил FakeIP (' + join(', ', probes.direct.ips) + ')');
			} else {
				push(dl_notes, probes.direct.domain + ' → ' + probes.direct.ips[0] + ' (' + probes.direct.ms + ' мс)');
			}
			if (running && !probes.singbox_dns.skipped && !probes.singbox_dns.ok) {
				dl_status = 'error';
				push(dl_notes, 'sing-box DNS :5300 не отвечает');
			}
			if (probes.proxy.ok) {
				if (running && active_dns_mode == 'fakeip') {
					if (probes.proxy.is_fakeip) {
						push(dl_notes, probes.proxy.domain + ' → FakeIP ' + probes.proxy.ips[0] + ' ✓');
					} else if (probes.proxy.from_config) {
						if (dl_status == 'ok') dl_status = 'warn';
						push(dl_notes, probes.proxy.domain + ' → реальный IP ' + probes.proxy.ips[0] + ' (ожидался FakeIP!)');
					} else {
						push(dl_notes, probes.proxy.domain + ' → ' + probes.proxy.ips[0] + ' (не в списках)');
					}
				} else if (running && active_eff_scope == 'selective_realip_nftset') {
					if (probes.proxy.in_proxy_dyn4 === true) {
						push(dl_notes, probes.proxy.domain + ' → ' + probes.proxy.ips[0] + ' (в @proxy_dyn4 ✓)');
					} else if (probes.proxy.from_config) {
						if (dl_status == 'ok') dl_status = 'warn';
						push(dl_notes, probes.proxy.domain + ' → ' + probes.proxy.ips[0] + ' (НЕ попал в @proxy_dyn4!)');
					} else {
						push(dl_notes, probes.proxy.domain + ' → ' + probes.proxy.ips[0]);
					}
				} else {
					push(dl_notes, probes.proxy.domain + ' → ' + probes.proxy.ips[0] + ' (' + probes.proxy.ms + ' мс)');
				}
			} else {
				if (dl_status == 'ok') dl_status = 'warn';
				push(dl_notes, 'Прокси-домен ' + probes.proxy.domain + ' не ответил');
			}
		}
		push(checks, {
			id: 'dns_live',
			group: 'dns',
			title: 'Живой тест DNS и FakeIP / Real-IP',
			status: dl_status,
			summary: join(' · ', dl_notes),
			details: [
				{ k: 'Прямой домен (' + probes.direct.domain + ')', v: probes.direct.ok ? (join(', ', probes.direct.ips) + ' (' + probes.direct.ms + ' мс)' + (probes.direct.is_fakeip ? ' — УТЕЧКА FakeIP!' : ' — реальный IP ✓')) : 'Не разрешился (timeout/SERVFAIL)' },
				{ k: 'Прокси-домен (' + probes.proxy.domain + (probes.proxy.from_config ? '' : ', тестовый') + ')', v: probes.proxy.ok ? (join(', ', probes.proxy.ips) + ' (' + probes.proxy.ms + ' мс)' + (probes.proxy.is_fakeip ? ' — FakeIP ✓' : (probes.proxy.in_proxy_dyn4 === true ? ' — добавлен в @proxy_dyn4 ✓' : (probes.proxy.in_proxy_dyn4 === false ? ' — НЕТ в @proxy_dyn4!' : ' — реальный IP')))) : 'Не разрешился' },
				{ k: 'Ответ sing-box DNS (:5300)', v: probes.singbox_dns.skipped ? 'Пропущено (прокси остановлен)' : (probes.singbox_dns.ok ? ('OK (' + probes.singbox_dns.ms + ' мс)') : 'Нет ответа от 127.0.0.1:5300') }
			]
		});
	}

	// 6. Rulesets & Geo-databases
	let rs_st = collect_ruleset_statuses();
	let st_map = rs_st.statuses || {};
	let cst_map = rs_st.custom_statuses || {};
	let rs_active_total = 0;
	let rs_ready = 0;
	let rs_missing = [];
	let check_rs_map = function(m) {
		let ks = keys(m);
		for (let i = 0; i < length(ks); i++) {
			let x = m[ks[i]];
			if (!x || length(x.used_in_sections || []) == 0) continue;
			rs_active_total++;
			if (x.downloaded && !x.is_stub)
				rs_ready++;
			else
				push(rs_missing, ks[i]);
		}
	};
	check_rs_map(st_map);
	check_rs_map(cst_map);
	let merged_geo = merge_geo_assets(g, cfg.geo_assets || []);
	let geo_present = [];
	let has_ru_geoip_file = false;
	for (let i = 0; i < length(merged_geo); i++) {
		let a = merged_geo[i];
		if (!a) continue;
		let p = (a.persist_path && fs.access(a.persist_path, 'r')) ? a.persist_path : ((a.ram_path && fs.access(a.ram_path, 'r')) ? a.ram_path : '');
		if (p != '') {
			push(geo_present, a.filename || a.name || a.id);
			if (a.kind == 'geoip') has_ru_geoip_file = true;
		}
	}
	let rs_status = length(rs_missing) > 0 ? 'warn' : 'ok';
	push(checks, {
		id: 'rulesets_geo',
		group: 'routing',
		title: 'Списки правил (.srs) и Geo-базы',
		status: rs_status,
		summary: 'Активных наборов: ' + rs_active_total + ' (готово: ' + rs_ready + (length(rs_missing) ? (', не загружено: ' + length(rs_missing)) : '') + ') · Geo-баз: ' + length(geo_present),
		details: [
			{ k: 'Активные наборы правил', v: rs_ready + ' из ' + rs_active_total + ' готовы' + (length(rs_missing) ? (' · отсутствуют: ' + join(', ', rs_missing)) : '') },
			{ k: 'Локальные Geo-файлы (.dat)', v: length(geo_present) ? join(', ', geo_present) : 'Нет загруженных .dat файлов' },
			{ k: 'RU GeoIP для обхода', v: (sdiag.ru_bypass && sdiag.ru_bypass.active) ? ('Активен (' + sdiag.ru_bypass.source + ', ' + sdiag.ru_bypass.cidrs_v4 + ' префиксов)') : (has_ru_geoip_file ? 'Файл есть (' + (sdiag.ru_bypass ? sdiag.ru_bypass.skip_detail : 'не использован') + ')' : 'Не загружен (geoip_RU.dat / geoip.dat отсутствует)') },
			{ k: 'Хранилище Geo/Rulesets', v: (g.geo_storage || 'flash') + ' (директория: ' + (resolve_persist_geo_dir(g) || RAM_GEO_DIR) + ')' }
		]
	});

	// 7. Outbounds & External connectivity (GitHub/Mirror)
	let ob_enabled = 0;
	for (let i = 0; i < length(cfg.outbounds || []); i++) {
		if (cfg.outbounds[i] && cfg.outbounds[i].enabled != '0' && cfg.outbounds[i].type != 'block')
			ob_enabled++;
	}
	let sub_enabled = 0;
	for (let i = 0; i < length(cfg.subscriptions || []); i++) {
		if (cfg.subscriptions[i] && cfg.subscriptions[i].enabled != '0')
			sub_enabled++;
	}
	let clash_ob_cnt = 0;
	if (clash_proxies.ok && type(clash_proxies.data) == 'object' && type(clash_proxies.data.proxies) == 'object')
		clash_ob_cnt = length(keys(clash_proxies.data.proxies));
	let net_status = (ob_enabled == 0 && sub_enabled == 0) ? 'warn' : 'ok';
	if (probes && probes.has_curl && !probes.github.ok && !probes.mirror.ok)
		net_status = 'warn';
	let gh_txt = !probes ? 'не проверялось' : (!probes.has_curl ? 'curl не найден' : (probes.github.ok ? ('OK (' + probes.github.ms + ' мс)') : 'недоступен'));
	let mr_txt = !probes ? 'не проверялось' : (!probes.has_curl ? 'curl не найден' : (probes.mirror.ok ? ('OK (' + probes.mirror.ms + ' мс)') : 'недоступен'));
	push(checks, {
		id: 'outbounds',
		group: 'network',
		title: 'Узлы (Outbounds) и доступность обновлений',
		status: net_status,
		summary: 'Узлов: ' + ob_enabled + ' · Подписок: ' + sub_enabled + (probes ? (' · GitHub: ' + gh_txt + ' · jsDelivr: ' + mr_txt) : ''),
		details: [
			{ k: 'Настроено Outbounds / Подписок', v: ob_enabled + ' узлов / ' + sub_enabled + ' подписок' + (clash_ob_cnt > 0 ? (' · в Clash API: ' + clash_ob_cnt) : '') },
			{ k: 'Активных секций маршрутизации', v: '' + length(filter(cfg.sections || [], function(s) { return s && s.enabled != '0'; })) + ' из ' + length(cfg.sections || []) },
			{ k: 'GitHub Raw (обновления)', v: gh_txt },
			{ k: 'Зеркало jsDelivr', v: mr_txt }
		]
	});

	// 8. Schedules, Conflicts & System Resources
	let conflicts = detect_conflicts();
	let running_conflicts = [];
	for (let i = 0; i < length(conflicts); i++) {
		if (conflicts[i] && conflicts[i].running)
			push(running_conflicts, conflicts[i].service);
	}
	let mem_mb = int((read_memtotal_kb() + 512) / 1024);
	let tmp_free_mb = int(free_kb_for_dir('/tmp') / 1024);
	let etc_free_mb = int(free_kb_for_dir('/etc') / 1024);
	let offload = detect_offload_state(cfg, net);
	let sched_rules = cfg.schedule_rules || [];
	let sched_enabled = 0, sched_active = 0;
	let clk = get_router_clock();
	for (let i = 0; i < length(sched_rules); i++) {
		let ev = eval_schedule_rule(sched_rules[i], clk);
		if (ev.enabled) sched_enabled++;
		if (ev.active) sched_active++;
	}
	let cron_raw = fs.readfile(CRON_FILE) || '';
	let sched_cron = index(cron_raw, CRON_TAG + ' sync-schedules') >= 0;
	let sys_status = 'ok';
	if (length(running_conflicts) > 0) sys_status = 'error';
	else if (tmp_free_mb >= 0 && tmp_free_mb < 10) sys_status = 'warn';
	else if (sched_enabled > 0 && !sched_cron) sys_status = 'warn';
	else if (!offload.compatible || offload.verdict == 'warn') sys_status = 'warn';
	push(checks, {
		id: 'schedules_conflicts',
		group: 'system',
		title: 'Конфликты, расписания и ресурсы',
		status: sys_status,
		summary: (length(running_conflicts) ? ('Конфликт: ' + join(', ', running_conflicts)) : 'Конфликтов нет') +
			' · RAM ' + mem_mb + ' МБ (Low-RAM: ' + (low ? 'вкл' : 'выкл') + ')' +
			(tmp_free_mb >= 0 ? (' · /tmp ' + tmp_free_mb + ' МБ') : ''),
		details: [
			{ k: 'Конфликтующие прокси-сервисы', v: length(running_conflicts) ? ('Запущены: ' + join(', ', running_conflicts)) : (length(conflicts) ? ('Установлены (остановлены): ' + join(', ', map(conflicts, function(c) { return c.service; }))) : 'Нет') },
			{ k: 'Память и режим Low-RAM', v: mem_mb + ' МБ RAM · low_ram_mode=' + (g.low_ram_mode || 'auto') + ' (фактически: ' + (low ? 'вкл' : 'выкл') + ', GOMEMLIMIT=' + resolve_effective_gomemlimit(g) + ')' },
			{ k: 'Свободно на дисках', v: '/tmp (RAM): ' + (tmp_free_mb >= 0 ? (tmp_free_mb + ' МБ') : '?') + ' · /etc (flash): ' + (etc_free_mb >= 0 ? (etc_free_mb + ' МБ') : '?') },
			{ k: 'Расписания доступа', v: 'Всего: ' + length(sched_rules) + ', включено: ' + sched_enabled + ', активно сейчас: ' + sched_active + ' · cron: ' + (sched_cron ? 'активен' : (sched_enabled > 0 ? 'ОТСУТСТВУЕТ' : 'не требуется')) },
			{ k: 'Firewall Flow Offloading', v: offload.note + ' (bypass fw4: ' + (offload.fw4_bypass_active ? ('активен, ' + offload.fw4_bypass_count + ' правил') : 'нет') + ', offload conns: ' + offload.offload_conns + ', HW: ' + offload.hw_offload_conns + ')' }
		]
	});

	// 9. TUN Auto Redirect compatibility & capability check (when configured or active)
	if (is_tun_auto_cfg || is_tun_auto_active) {
		let fmt_ta_item = function(it) {
			if (type(it) == 'string') return it;
			if (type(it) != 'object') return '' + (it || '');
			let t = trim('' + (it.title || ''));
			let d = trim('' + (it.detail || it.message || ''));
			return (t != '' && d != '') ? (t + ': ' + d) : (t != '' ? t : (d != '' ? d : (it.code || '')));
		};
		let ta_block = (tun_auto_compat && type(tun_auto_compat.blocking) == 'array') ? tun_auto_compat.blocking : [];
		let ta_warn = (tun_auto_compat && type(tun_auto_compat.warnings) == 'array') ? tun_auto_compat.warnings : [];
		let ta_reasons = (tun_auto_caps && type(tun_auto_caps.reasons) == 'array') ? tun_auto_caps.reasons : [];
		let ta_reasons_txt = [];
		for (let i = 0; i < length(ta_reasons); i++)
			push(ta_reasons_txt, fmt_ta_item(ta_reasons[i]));
		let ta_kver = (type(tun_auto_caps.kernel) == 'object') ? (tun_auto_caps.kernel.raw || '?') : (tun_auto_caps.kernel || '?');
		let ta_status = (length(ta_block) > 0 || !tun_auto_caps.available) ? 'error' : (length(ta_warn) > 0 ? 'warn' : 'ok');
		let ta_det = [
			{ k: 'Доступность в системе', v: tun_auto_caps.available ? 'Доступен' : ('Недоступен: ' + join('; ', ta_reasons_txt)) },
			{ k: 'Ядро Linux / nftables', v: 'Linux ' + ta_kver + ' · /dev/net/tun ' + (tun_auto_caps.has_tun_dev ? '✓' : '✕') + ' · inet nat ' + (tun_auto_caps.has_nft_nat ? '✓' : '✕') + ' · nfqueue ' + (tun_auto_caps.has_nfqueue ? '✓' : 'нет') },
			{ k: 'Поддержка sing-box', v: 'v' + (eng.version || '?') + ' · loopback(1.12+):' + (tun_auto_caps.sb_loopback ? '✓' : '✕') + ' · reset_mark(1.13+):' + (tun_auto_caps.sb_reset_mark ? '✓' : '✕') + ' · dns_mode(1.14+):' + (tun_auto_caps.sb_dns_mode ? '✓' : '✕') },
			{ k: 'iproute2 table / rule', v: 'table ' + ta_tbl_idx + ' · rule ' + ta_rule_idx + (ta_fb_idx > 0 ? (' · fallback ' + ta_fb_idx) : '') }
		];
		for (let i = 0; i < length(ta_block); i++)
			push(ta_det, { k: 'Блокер: ' + (ta_block[i].code || 'compat'), v: fmt_ta_item(ta_block[i]) });
		for (let i = 0; i < length(ta_warn); i++)
			push(ta_det, { k: 'Предупреждение: ' + (ta_warn[i].code || 'warn'), v: fmt_ta_item(ta_warn[i]) });
		push(checks, {
			id: 'tun_auto_compat',
			group: 'dataplane',
			title: 'TUN Auto Redirect: возможности и совместимость',
			status: ta_status,
			summary: (tun_auto_caps.available ? 'Система поддерживает Auto Redirect' : 'Недостаточно возможностей системы') +
				' · блокеров: ' + length(ta_block) + ', предупреждений: ' + length(ta_warn),
			details: ta_det
		});
	}

	// Build actionable tailored solutions
	let solutions = [];
	let pkg_mgr = detect_pkg_mgr();
	let dm_install_cmd = (pkg_mgr == 'apk')
		? 'apk update && apk del dnsmasq && apk add dnsmasq-full && /etc/init.d/dnsmasq restart'
		: 'opkg update && opkg remove dnsmasq && opkg install dnsmasq-full && /etc/init.d/dnsmasq restart';

	if (length(unapplied_diffs) > 0) {
		push(solutions, {
			id: 'apply_pending_config',
			severity: 'fix',
			title: 'Применить изменённые настройки конфигурации',
			desc: 'Настройки в UCI отличаются от запущенного состояния (' + join('; ', unapplied_diffs) + '). Нажмите «Применить», чтобы пересобрать конфиг и правила nftables.',
			action_type: 'apply_config',
			action_label: 'Применить конфигурацию'
		});
	}
	if (!running && g.enabled == '1') {
		push(solutions, {
			id: 'start_proxy',
			severity: 'fix',
			title: 'Перезапустить прокси-ядро',
			desc: 'Прокси включён в настройках, но процесс sing-box сейчас не запущен.',
			action_type: 'apply_config',
			action_label: 'Запустить и применить'
		});
	}
	for (let i = 0; i < length(running_conflicts); i++) {
		push(solutions, {
			id: 'stop_conflict_' + running_conflicts[i],
			severity: 'fix',
			title: 'Остановить конфликтующий сервис ' + running_conflicts[i],
			desc: 'Запущенный сервис ' + running_conflicts[i] + ' может перехватывать те же порты, DNS или правила nftables.',
			action_type: 'stop_conflict',
			action_label: 'Остановить и отключить ' + running_conflicts[i],
			service: running_conflicts[i]
		});
	}

	// Mode-specific solutions (core answer to "почему Full и какие варианты решений")
	if (cfg_scope != 'all' && cfg_dns_mode != 'fakeip' && sdiag.effective_scope != 'selective_realip_nftset') {
		push(solutions, {
			id: 'switch_to_fakeip',
			severity: 'recommended',
			title: 'Переключить DNS на FakeIP (100% Selective Fast Path)',
			desc: 'В режиме FakeIP (198.18.0.0/15) выборочный перехват работает с любыми .srs списками на 100 000+ доменов и правилами regex/keyword без участия dnsmasq nftset. Весь прямой трафик идёт строго через ядро.',
			action_type: 'apply_settings',
			action_label: 'Включить FakeIP и применить',
			settings_patch: { dns_mode: 'fakeip', intercept_scope: 'selective' }
		});
		if (sdiag.reason_code == 'skip_dnsmasq') {
			push(solutions, {
				id: 'enable_dnsmasq_mgmt',
				severity: 'fix',
				title: 'Включить управление dnsmasq для Real-IP nftset',
				desc: 'Отключите опцию «Не менять настройки DNS роутера» (skip_dnsmasq=0), чтобы truba-proxy мог записывать правила nftset=/домен/ в dnsmasq-full.',
				action_type: 'apply_settings',
				action_label: 'Отключить skip_dnsmasq и применить',
				settings_patch: { skip_dnsmasq: '0' }
			});
		} else if (sdiag.reason_code == 'no_dnsmasq_nftset') {
			push(solutions, {
				id: 'install_dnsmasq_full',
				severity: 'alternative',
				title: 'Установить dnsmasq-full для работы Selective в Real-IP',
				desc: 'Текущий dnsmasq собран без опции nftset. Замените его на dnsmasq-full по SSH и затем нажмите «Применить».',
				action_type: 'command',
				action_label: 'Скопировать команду',
				command: dm_install_cmd
			});
		} else if (sdiag.reason_code == 'domain_budget_exceeded') {
			let heavy = [];
			for (let i = 0; i < length(sdiag.offending_sources || []); i++) {
				if (sdiag.offending_sources[i].issue == 'over_cap')
					push(heavy, sdiag.offending_sources[i].title);
			}
			push(solutions, {
				id: 'trim_realip_domains',
				severity: 'alternative',
				title: 'Остаться на Real-IP: сократить списки до ≤ ' + sdiag.domain_budget + ' доменов',
				desc: 'Для работы dnsmasq nftset суммарное число доменов не должно превышать ' + sdiag.domain_budget + (low ? ' (лимит Low-RAM)' : '') + '.' + (length(heavy) ? (' Превышение вызвали: ' + join(', ', heavy) + '.') : '') + ' Уберите крупные списки (например, Re:filter / ru_blocked) или оставьте точечные сервисы.',
				action_type: 'navigate',
				action_label: 'Открыть Маршрутизацию',
				target_subtab: 'routing'
			});
		} else if (sdiag.reason_code == 'unsupported_matchers') {
			let unsup = [];
			for (let i = 0; i < length(sdiag.offending_sources || []); i++) {
				if (sdiag.offending_sources[i].issue == 'unsupported_matcher')
					push(unsup, sdiag.offending_sources[i].title);
			}
			push(solutions, {
				id: 'remove_regex_matchers',
				severity: 'alternative',
				title: 'Остаться на Real-IP: убрать правила с domain_regex / domain_keyword',
				desc: 'dnsmasq nftset не поддерживает регулярные выражения и поиск по ключевым словам. Источники с такими правилами: ' + (length(unsup) ? join(', ', unsup) : 'см. таблицу ниже') + '. Замените их на списки без regex/keyword либо перейдите на FakeIP.',
				action_type: 'navigate',
				action_label: 'Открыть Маршрутизацию',
				target_subtab: 'routing'
			});
		} else if (sdiag.reason_code == 'unscoped_catchall') {
			let cas = map(sdiag.offending_sections || [], function(x) { return x.name; });
			push(solutions, {
				id: 'fix_catchall_section',
				severity: 'alternative',
				title: 'Указать фильтры в глобальной секции маршрутизации',
				desc: 'Секции без фильтров назначения/клиентов (' + join(', ', cas) + ') принудительно переводят перехват в Full TPROXY. Добавьте в них домены/подсети/клиентов или отключите.',
				action_type: 'navigate',
				action_label: 'Открыть Маршрутизацию',
				target_subtab: 'routing'
			});
		} else if (sdiag.reason_code == 'ruleset_missing' || sdiag.reason_code == 'ruleset_decompile_failed') {
			push(solutions, {
				id: 'update_rulesets_fix',
				severity: 'fix',
				title: 'Обновить/перезагрузить списки правил (.srs)',
				desc: sdiag.reason_detail || 'Один или несколько файлов .srs отсутствуют или не удалось распаковать.',
				action_type: 'update_rulesets',
				action_label: 'Обновить списки правил'
			});
		}

		// Partial RU GeoIP bypass suggestion if it didn't kick in
		let rb = sdiag.ru_bypass || {};
		if (!rb.active) {
			if (rb.skip_reason == 'no_ru_geoip_asset') {
				push(solutions, {
					id: 'enable_ru_geoip_bypass',
					severity: 'alternative',
					title: 'Частичный Fast Path в Real-IP: загрузить RU GeoIP базу',
					desc: 'Если вы хотите остаться на Real-IP с крупными списками, загрузите Geo-базы (geoip_RU.dat / geoip.dat) и примените конфиг — тогда весь российский трафик пойдёт мимо sing-box через @bypass_ru4.',
					action_type: 'update_geo',
					action_label: 'Обновить Geo-базы'
				});
			} else if (rb.skip_reason == 'exclude_ru_disabled') {
				push(solutions, {
					id: 'enable_exclude_ru',
					severity: 'alternative',
					title: 'Частичный Fast Path в Real-IP: включить «Исключать RU по умолчанию»',
					desc: 'В «Маршрутах» включится встроенное правило «Geo RU → Direct» для доменов RU. При наличии базы GeoIP RU и выключенном Low-RAM ядро сможет направлять IP-подсети RU напрямую до обработки в sing-box.',
					action_type: 'apply_settings',
					action_label: 'Включить RU Direct и применить',
					settings_patch: { exclude_ru_default: '1' }
				});
			} else if (rb.skip_reason == 'low_ram_mode' && g.low_ram_mode == 'on' && mem_mb >= 256) {
				push(solutions, {
					id: 'disable_forced_low_ram',
					severity: 'alternative',
					title: 'Отключить принудительный режим Low-RAM',
					desc: 'На роутере ' + mem_mb + ' МБ RAM, но вручную включён Low-RAM: это режет бюджет dnsmasq nftset с 8 000 до 2 000 доменов и отключает RU GeoIP Bypass.',
					action_type: 'apply_settings',
					action_label: 'Перевести Low-RAM в Авто и применить',
					settings_patch: { low_ram_mode: 'auto' }
				});
			}
		}
	} else if (cfg_scope != 'all' && cfg_dns_mode == 'fakeip' && sdiag.reason_code == 'unscoped_catchall') {
		let cas = map(sdiag.offending_sections || [], function(x) { return x.name; });
		push(solutions, {
			id: 'fix_catchall_fakeip',
			severity: 'fix',
			title: 'Добавить фильтры в catch-all секцию маршрутизации',
			desc: 'Секции без фильтров (' + join(', ', cas) + ') не позволяют использовать Selective Fast Path даже в FakeIP.',
			action_type: 'navigate',
			action_label: 'Открыть Маршрутизацию',
			target_subtab: 'routing'
		});
	}

	if (cfg_scope != 'all' && (!cfg_dns_hijack || !cfg_block_doh)) {
		push(solutions, {
			id: 'enable_dns_guards',
			severity: 'recommended',
			title: 'Включить DNS Hijack и Блокировку DoH для Selective',
			desc: 'Без DNS Hijack и блокировки DoH браузеры и смартфоны могут ходить к внешнему DNS в обход роутера, из-за чего проксируемые домены не попадут в выборочный перехват.',
			action_type: 'apply_settings',
			action_label: 'Включить DNS Hijack + Block DoH и применить',
			settings_patch: { dns_hijack: '1', block_doh: '1' }
		});
	}
	if (g.mode == 'managed' && g.enabled == '1' && sched_enabled > 0 && !sched_cron) {
		push(solutions, {
			id: 'sync_sched_cron',
			severity: 'fix',
			title: 'Восстановить cron-задачу для расписаний',
			desc: 'Есть включённые расписания доступа, но запись в /etc/crontabs/root отсутствует.',
			action_type: 'sync_schedules',
			action_label: 'Синхронизировать расписания'
		});
	}
	if (running && (offload.fw_sw || offload.fw_hw || offload.fw4_flowtable) && !offload.fw4_bypass_active && offload.mode_cfg != 'off') {
		push(solutions, {
			id: 'sync_fw4_offload',
			severity: 'fix',
			title: 'Добавить правила обхода Flow Offloading в fw4',
			desc: 'На роутере активен Flow Offloading, но правила защиты прокси-трафика truba_proxy_offload в inet fw4 отсутствуют. Нажмите «Применить», чтобы восстановить их.',
			action_type: 'apply_config',
			action_label: 'Применить конфигурацию'
		});
	}

	// Compute overall summary counts
	let ok_cnt = 0, warn_cnt = 0, err_cnt = 0;
	for (let i = 0; i < length(checks); i++) {
		if (checks[i].status == 'error') err_cnt++;
		else if (checks[i].status == 'warn') warn_cnt++;
		else ok_cnt++;
	}
	let overall = (err_cnt > 0) ? 'error' : ((warn_cnt > 0 || active_eff_scope == 'all_fallback' || !config_applied_match) ? 'warn' : 'ok');
	let headline = '';
	if (!running)
		headline = 'Прокси остановлен — показан анализ сохранённой конфигурации (' + diag_scope_label(sdiag.effective_scope) + ')';
	else if (!config_applied_match)
		headline = 'Есть неприменённые изменения настроек — активен ' + diag_scope_label(active_eff_scope);
	else if (active_eff_scope == 'all_fallback')
		headline = 'Включён Full TPROXY (Fallback) вместо Selective Fast Path: ' + (sdiag.reason_title || 'см. причину ниже');
	else if (active_eff_scope == 'selective_realip_ru_bypass')
		headline = 'Частичный Fast Path (RU GeoIP Bypass): ' + (sdiag.reason_title || 'dnsmasq nftset не активирован');
	else if (overall == 'error')
		headline = 'Обнаружены ошибки в работе подсистем (' + err_cnt + ')';
	else if (overall == 'warn')
		headline = 'Прокси работает (' + diag_scope_label(active_eff_scope) + '), есть предупреждения (' + warn_cnt + ')';
	else
		headline = 'Все проверки пройдены · ' + uc(active_mode) + ' · ' + diag_scope_label(active_eff_scope);

	// Sanitized net_json for raw dump (never expose secrets)
	let safe_net = (type(net) == 'object') ? net : null;
	let dropin_preview = dropin_raw;
	if (length(dropin_preview) > 6000)
		dropin_preview = substr(dropin_preview, 0, 6000) + '\n... (обрезано, всего строк nftset=: ' + nftset_lines + ')';

	return {
		ok: true,
		generated_at: time(),
		duration_ms: now_ms() - t_start,
		summary: {
			status: overall,
			ok_count: ok_cnt,
			warn_count: warn_cnt,
			error_count: err_cnt,
			headline: headline
		},
		mode_decision: {
			service_running: running,
			service_enabled: g.enabled == '1',
			pid: pid,
			config_applied_match: config_applied_match,
			unapplied_diffs: unapplied_diffs,
			intercept_mode_cfg: cfg_mode,
			intercept_mode_active: active_mode,
			intercept_scope_cfg: cfg_scope,
			effective_scope: active_eff_scope,
			effective_scope_predicted: sdiag.effective_scope,
			effective_scope_label: diag_scope_label(active_eff_scope),
			is_true_selective: (active_eff_scope == 'selective_fakeip' || active_eff_scope == 'selective_realip_nftset'),
			dns_mode_cfg: cfg_dns_mode,
			dns_mode_active: active_dns_mode,
			dnsmasq_found: dm_info.found,
			dnsmasq_version: dm_info.version || '',
			dnsmasq_nftset: dm_info.has_nftset == true,
			skip_dnsmasq: cfg_skip_dm,
			dns_hijack: cfg_dns_hijack,
			block_doh: cfg_block_doh,
			low_ram_mode: g.low_ram_mode || 'auto',
			low_ram_effective: low,
			mem_total_mb: mem_mb,
			ipv6_mode: g.ipv6_mode || 'prefer_v4',
			ipv6_effective: diag_scope.v6_effective == true,
			reason_code: sdiag.reason_code,
			reason_title: sdiag.reason_title,
			reason_detail: sdiag.reason_detail,
			decision_steps: decision_steps,
			domain_budget: sdiag.domain_budget,
			domains_counted: sdiag.domains_counted,
			nftset_domains_count: sdiag.nftset_domains_count,
			proxy_cidrs_v4: sdiag.proxy_cidrs_v4,
			proxy_cidrs_v6: sdiag.proxy_cidrs_v6,
			cidr_cap: sdiag.cidr_cap,
			cidr_capped: sdiag.cidr_capped,
			full_proxy_clients_count: sdiag.full_proxy_clients_count,
			proxy_port_triggers_count: sdiag.proxy_port_triggers_count,
			offending_sections: sdiag.offending_sections,
			offending_sources: sdiag.offending_sources,
			per_source: sdiag.per_source,
			ru_bypass: sdiag.ru_bypass
		},
		solutions: solutions,
		checks: checks,
		tun_auto_capabilities: tun_auto_caps,
		tun_auto_compat: tun_auto_compat,
		mode_availability: tun_auto_caps.mode_availability,
		tun_auto_state: tun_auto_state,
		raw_dump: {
			net_json: safe_net,
			nft_ruleset: nft_live.dump,
			singbox_nft_ruleset: (tun_auto_state ? tun_auto_state.dump : ''),
			dnsmasq_conf: dropin_preview,
			dnsmasq_conf_path: dropin_path,
			ip_rules: trim(ip_rules4 + (ip_rules6 != '' ? ('\n--- IPv6 ---\n' + ip_rules6) : '')),
			ip_routes: trim(ip_route_tbl),
			warnings: diag_scope.warnings || []
		}
	};
}

function cmd_tun_auto_compat() {
	let cfg = get_raw_config();
	let eng = detect_engine();
	let net = read_json_file(RUN_DIR + '/net.json');
	let caps = detect_tun_auto_capabilities(eng, cfg, net);
	let compat = null;
	try { compat = quick_tun_auto_status_compat(cfg, eng, net, caps); } catch (e) { compat = { ok: false, error: '' + e }; }
	emit({
		ok: true,
		engine: eng,
		capabilities: caps,
		compat: compat,
		mode_availability: caps.mode_availability
	});
}

function core_profile_uplink(g) {
	let ifaces = {};
	if (g.wan_iface && g.wan_iface != 'auto' && is_valid_ifname(g.wan_iface)) {
		ifaces[g.wan_iface] = true;
	} else {
		for (let family in ['4', '6']) {
			if (family == '6' && g.ipv6_mode == 'disable') continue;
			let routes = run_cmd('ip -' + family + ' route show default 2>/dev/null') || '';
			for (let line in split(routes, '\n')) {
				let m = match(line, /[ \t]dev[ \t]+([^ \t]+)/);
				if (m && is_valid_ifname(m[1]))
					ifaces[m[1]] = true;
			}
		}
	}
	let link = null;
	for (let iface in keys(ifaces)) {
		if (iface == 'lo' || iface == (g.tun_iface || 'singtun0')) continue;
		let mtu = int(read_trimmed('/sys/class/net/' + iface + '/mtu') || 0);
		if (mtu > 0 && (link == null || mtu < link.mtu))
			link = { iface: iface, mtu: mtu };
	}
	return link;
}

function validate_core_profile(built) {
	let missing = [];
	for (let rs in (built.config.route.rule_set || [])) {
		if (rs.tag == TUN_AUTO_RS_TAG) continue;
		if (!fs.access(rs.path, 'r') || (index(rs.path, RS_DIR + '/') == 0 && fs.access(RS_DIR + '/' + rs.tag + '.stub', 'r')))
			push(missing, rs.tag);
	}
	if (length(missing))
		return { ok: false, errors: ['Обновите отсутствующие списки правил: ' + join(', ', slice(missing, 0, 8))] };
	let dir = trim(run_cmd('mktemp -d /tmp/truba-core-profile.XXXXXX') || '');
	if (dir == '')
		return { ok: false, errors: ['Не удалось создать временный каталог для проверки'] };
	let files = {
		'config.json': '',
		'net.json': sprintf('%J\n', { mode: built.net.mode, tun_auto_nfqueue: built.net.tun_auto_nfqueue }),
		'truba_proxy.nft': built.nft,
		'truba_proxy_dns.conf': built.dns_conf
	};
	let result;
	try {
		if (built.tun_auto_include) {
			files['include.json'] = built.tun_auto_include.content;
			for (let rule_set in built.config.route.rule_set)
				if (rule_set.tag == TUN_AUTO_RS_TAG)
					rule_set.path = dir + '/include.json';
		}
		// Even if a fork initializes the cache during check, use a private file.
		if (built.config.experimental.cache_file)
			built.config.experimental.cache_file.path = dir + '/cache.db';
		files['config.json'] = sprintf('%J\n', built.config);
		for (let name in keys(files)) {
			if (fs.writefile(dir + '/' + name, files[name]) == null)
				die('Не удалось записать временный конфиг');
		}
		result = do_validate(dir, null, 'core-profile');
	} catch (e) {
		result = { ok: false, errors: ['Ошибка проверки временного конфига: ' + e] };
	}
	for (let name in fs.lsdir(dir) || [])
		fs.unlink(dir + '/' + name);
	fs.rmdir(dir);
	return result;
}

function recommend_core_profile(dns_preference, report) {
	if (dns_preference != 'auto' && dns_preference != 'fakeip' && dns_preference != 'realip')
		return { ok: false, error: 'invalid_dns_preference' };
	let cfg = get_raw_config();
	let g = cfg.global;
	if (g.mode != 'managed')
		return { ok: false, error: 'unmanaged_mode', detail: 'Автонастройка доступна в режиме управления truba-proxy.' };
	let eng = detect_engine();
	let net = read_json_file(RUN_DIR + '/net.json');
	let owned = read_tun_auto_owned();
	let caps = detect_tun_auto_capabilities(eng, cfg, owned ? net : null);
	let low = caps.low_ram_effective;
	let mem = read_memtotal_kb();
	let uplink = core_profile_uplink(g);
	let ctx = gather_ctx(cfg, eng, low);
	ctx.core_profile = true;
	ctx.current_net = owned ? net : null;
	populate_local_rs_map(cfg, ctx);
	let conflicts = filter(detect_conflicts(), function(c) { return c.running; });
	let facts = {
		mem_total_kb: mem, linux: caps.kernel.raw, singbox: eng.version || '', variant: eng.engine_variant || '',
		low_ram: low, gomemlimit: resolve_effective_gomemlimit(g), uplink: uplink,
		nfqueue: caps.has_nfqueue, dnsmasq_nftset: ctx.has_dnsmasq_nftset
	};
	if (length(conflicts))
		return { ok: false, error: 'proxy_conflict', facts: facts, detail: 'Работает сторонний прокси: ' + join(', ', map(conflicts, function(c) { return c.service; })) };

	let current_mode = g.intercept_mode || 'tproxy';
	let current_dns = g.dns_mode || 'fakeip';
	let scope = g.intercept_scope == 'all' ? 'all' : 'selective';
	let dns_choices = [dns_preference == 'auto' ? current_dns : dns_preference];
	if (dns_preference == 'auto' && scope == 'selective' && current_dns == 'realip')
		push(dns_choices, 'fakeip');
	let modes = current_mode == 'tun' ? ['tun_auto', 'tun', 'tproxy'] : ['tun_auto', 'tproxy', 'tun'];
	let native_policy = length(as_list(g.tun_auto_exclude_ifaces)) || length(as_list(g.tun_auto_exclude_address)) ||
		g.tun_auto_strict_route == '1' || g.tun_auto_exclude_mptcp == '1';
	if (current_mode == 'tun_auto' && native_policy)
		modes = ['tun_auto'];
	let native_block = '';
	if (!caps.available)
		native_block = join(' · ', map(caps.reasons, function(r) { return r.title; }));
	else if (current_mode != 'tun_auto' && (!caps.sb_dns_mode || !caps.has_fw4 || mem == 0))
		native_block = 'Для автоматического перехода нужны sing-box 1.14+, работающий firewall4 и данные об ОЗУ.';
	else if (!owned && (singbox_nft_table_exists() || fs.access(FW4_AUTO_REDIRECT_FILE, 'r')))
		native_block = 'Таблица или файл firewall4 для Auto Redirect уже заняты другим экземпляром.';
	else if (current_mode != 'tun_auto' && (g.router_traffic_mode == 'direct' || length(as_list(g.router_bypass_ports)) || native_policy))
		native_block = 'Текущие правила трафика роутера или расширенные параметры TUN Auto требуют ручной проверки.';

	let rejected = [];
	for (let dns in dns_choices) {
		for (let mode in modes) {
			let issue = mode == 'tun_auto' ? native_block : '';
			if (mode == 'tun_auto' && scope == 'selective' && dns == 'realip')
				issue = 'Selective RealIP использует dnsmasq nftset. TUN Auto его не читает.';
			if (mode != 'tproxy' && low)
				issue = 'Low-RAM использует TPROXY.';
			if (mode == 'tun' && !caps.mode_availability.tun.available)
				issue = join(' · ', map(caps.mode_availability.tun.reasons, function(r) { return r.title; }));
			if (mode == 'tproxy' && (!caps.has_nft || !eng.found))
				issue = 'Для TPROXY требуются nftables и sing-box.';
			if (issue != '') {
				push(rejected, { mode: mode, dns: dns, detail: issue });
				continue;
			}

			let values = { intercept_mode: mode, dns_mode: dns };
			let stack_key = mode == 'tun_auto' ? 'tun_auto_stack' : 'tun_stack';
			if (mode != 'tproxy') {
				let stack = g[stack_key] || (mode == 'tun_auto' ? 'system' : 'mixed');
				if (stack == 'native' && caps.sb_native_tun)
					values[stack_key] = 'native';
				else
					values[stack_key] = (mode == current_mode && caps.sb_with_gvisor) ? stack : 'system';
				if (uplink && uplink.mtu >= 1280 && uplink.mtu < 1500 && int(g.tun_mtu || 1500) == 1500)
					values.tun_mtu = '' + uplink.mtu;
			}
			let candidate = { ...cfg, global: { ...g, ...values } };
			if (report) report('Проверка правил ' + mode + ' / ' + dns + '…', 30, 'profile-compile');
			let built = compile_build(candidate, ctx);
			if (!built.ok)
				issue = join(' · ', slice(built.errors, 0, 3));
			else if (scope == 'selective' && built.net.scope_diag && built.net.scope_diag.cidr_capped)
				issue = 'Списки CIDR превышают лимит выборочного перехвата (' + built.net.scope_diag.cidr_cap + ').';
			else if (scope == 'selective' && built.net.effective_scope != 'selective_' + (dns == 'fakeip' ? 'fakeip' : 'realip_nftset'))
				issue = built.net.effective_scope_reason || 'Конфигурация не сохраняет выборочный перехват.';
			if (issue == '') {
				if (report) report('Проверка sing-box, nftables и dnsmasq…', 65, 'profile-validate');
				let validation = validate_core_profile(built);
				if (!validation.ok)
					issue = join(' · ', slice(validation.errors, 0, 3));
			}
			if (issue != '') {
				push(rejected, { mode: mode, dns: dns, detail: substr(issue, 0, 1500) });
				continue;
			}

			let changes = {};
			for (let key in keys(values))
				if ('' + g[key] != values[key])
					changes[key] = values[key];
			let warnings = slice(built.warnings, 0, 8);
			if (dns != current_dns)
				push(warnings, 'После смены режима DNS старые DNS-ответы могут оставаться в кэше клиентов до истечения TTL.');
			return {
				ok: true, changes: changes, facts: facts, rejected: rejected, warnings: warnings,
				profile: { mode: mode, dns: dns, scope: built.net.effective_scope, stack: built.net.tun_stack_effective,
					mtu: mode == 'tproxy' ? 0 : built.net.tun_mtu }
			};
		}
	}
	return { ok: false, error: 'no_compatible_profile', facts: facts, rejected: rejected,
		detail: 'Совместимый профиль для текущего охвата и правил не найден.' };
}

function cmd_diagnostics(args) {
	let live = true;
	for (let i = 0; i < length(args || []); i++) {
		if (args[i] == '--no-live' || args[i] == 'quick')
			live = false;
	}
	emit(do_diagnostics_impl({ live_probes: live }));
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

function github_releases(repo, api_only) {
	if (type(repo) != 'string' || !match(repo, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/))
		return { ok: false, error: 'github_bad_repo', detail: 'Некорректное имя репозитория GitHub' };

	let pid = self_pid();
	let api_url = 'https://api.github.com/repos/' + repo + '/releases?per_page=' + (api_only ? '20' : '10');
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
	if (api_only)
		return { ok: false, error: 'github_api_failed', detail: 'GitHub API недоступен для проверки официальной беты' };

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
	let gr = github_releases(spec.repo, variant == BETA_ENGINE);
	if (!gr.ok)
		return gr;
	if (variant == BETA_ENGINE)
		return select_beta_asset(gr.releases, key);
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
	if (variant == BETA_ENGINE) {
		let version = match(vout, /sing-box version[ \t]+([^\r\n \t]+)/);
		if (!version || 'v' + version[1] != release_tag)
			return fail('binary_check_failed', 'Версия бинарника не совпадает с релизом ' + release_tag);
	}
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

function install_beta_engine(archive, asset, set_step) {
	if (!acquire_lock(10000))
		return { ok: false, error: 'lock busy' };
	let bin = ENGINE_RAW_VARIANTS[BETA_ENGINE].bin;
	let backup = bin + '.previous.' + self_pid();
	let had_binary = fs.access(bin, 'x') == true;
	let previous_meta = read_json_file(ENGINE_RAW_META_PATH);
	let cfg = get_raw_config();
	let c = uci.cursor();
	let section = c.get('truba_proxy', 'settings') != null ? 'settings' : 'global';
	let selected = c.get('truba_proxy', section, 'engine');
	let installed = false;
	let binary_restored = false;
	let restored = false;
	let restore = function() {
		if (!installed || restored) return;
		if (!binary_restored) {
			binary_restored = had_binary ? fs.rename(backup, bin) : fs.unlink(bin);
			if (!binary_restored)
				die('Не удалось восстановить файл бета-ядра');
		}
		if (selected != null)
			c.set('truba_proxy', section, 'engine', selected);
		else
			c.delete('truba_proxy', section, 'engine');
		if (!c.commit('truba_proxy'))
			die('Не удалось восстановить выбор ядра');
		if (type(previous_meta) == 'object')
			write_engine_json(ENGINE_RAW_META_PATH, previous_meta);
		else
			fs.unlink(ENGINE_RAW_META_PATH);
		try { fs.unlink(ENGINE_VERSION_CACHE_PATH); } catch (e) {}
		restored = true;
	};
	let install = function() {
		if (had_binary && system(['ln', bin, backup]) != 0)
			return { ok: false, error: 'backup_failed', detail: 'Не удалось сохранить установленную бету для отката' };
		set_step('Проверка и распаковка ' + asset.name + '…', { release: asset.tag, package: asset.name });
		let raw = install_raw_engine(BETA_ENGINE, archive, asset.tag, asset.name);
		if (!raw.ok) return raw;
		installed = true;
		if (!c.set('truba_proxy', section, 'engine', BETA_ENGINE) || !c.commit('truba_proxy'))
			return { ok: false, error: 'uci_commit_failed', detail: 'Не удалось сохранить выбор бета-ядра' };
		let engine = detect_engine();
		if (engine.engine_variant != BETA_ENGINE || 'v' + engine.version != asset.tag)
			return { ok: false, error: 'binary_check_failed', detail: 'Observatory не обнаружил установленную бету' };
		let should_run = cfg.global.mode == 'managed' && cfg.global.enabled == '1';
		if (should_run) {
			set_step('Проверка и запуск прокси на ' + asset.tag + '…', { release: asset.tag, package: asset.name });
			let apply = do_apply_impl(null, 'apply', {
				lock_held: true,
				restore_engine: restore,
				check_built: function(built) {
					for (let warning in built.warnings)
						if (index(warning, 'without dnsmasq (skip_dnsmasq=1) requires sing-box-lx') >= 0)
							return 'Для нескольких DNS-серверов включите интеграцию с dnsmasq или оставьте sing-box-lx';
				}
			});
			if (!apply.ok)
				return { ok: false, error: apply.error || 'apply_failed', detail: (apply.errors && apply.errors[0]) || apply.detail || 'Не удалось запустить прокси', rolled_back: apply.rolled_back };
		}
		return { ok: true, engine: engine, restarted: should_run };
	};
	let result;
	try {
		result = install();
	} catch (e) {
		result = { ok: false, error: 'install_failed', detail: '' + e };
	}
	if (!result.ok) {
		try { restore(); } catch (e) { result.detail = (result.detail || '') + ' · Ошибка отката: ' + e; }
	}
	if (result.ok || !installed || restored)
		try { fs.unlink(backup); } catch (e) {}
	try { fs.unlink(ENGINE_UPDATES_CACHE_PATH); } catch (e) {}
	release_lock();
	return result;
}

function cmd_install_engine(variant) {
	if (!is_allowed_engine(variant)) {
		let err = { ok: false, state: 'error', error: 'invalid_engine', detail: 'Неизвестный движок: ' + (variant || '') };
		panel_log('install-engine', 'validate', 'error', 'Неизвестный движок: ' + (variant || ''), '');
		write_engine_install_status(err);
		emit(err);
		return;
	}
	let pid = self_pid();
	let started = time();
	panel_log('install-engine', 'start', 'info', 'Запуск установки ядра ' + variant + '...', '');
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
		panel_log('install-engine', 'preflight', 'error', 'Не найден пакетный менеджер apk или opkg для установки ' + variant, '');
		write_engine_install_status(err);
		emit(err);
		return;
	}
	if (variant != 'sing-box' && variant != 'sing-box-tiny' && arch == '') {
		let err = { ok: false, state: 'error', target: variant, error: 'unknown_arch', detail: 'Не удалось определить архитектуру OpenWrt (DISTRIB_ARCH)', finished_at: time() };
		panel_log('install-engine', 'preflight', 'error', 'Не удалось определить архитектуру OpenWrt (DISTRIB_ARCH) для ' + variant, '');
		write_engine_install_status(err);
		emit(err);
		return;
	}
	let raw_spec = exists(ENGINE_RAW_VARIANTS, variant) ? ENGINE_RAW_VARIANTS[variant] : null;
	let raw_key = raw_spec ? raw_arch_key(variant, arch) : null;
	if (raw_spec && !raw_key) {
		let err = { ok: false, state: 'error', target: variant, error: 'unsupported_arch', detail: 'Вариант ' + variant + ' не собран для архитектуры ' + arch + (raw_spec.upx ? ' (UPX у lx доступен только для arm64 и mipsle)' : ''), finished_at: time() };
		panel_log('install-engine', 'preflight', 'error', 'Архитектура ' + arch + ' не поддерживается для ' + variant, err.detail);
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
	let pkg_file = variant == BETA_ENGINE ? ('/tmp/truba_engine_beta_' + pid + '.tar.gz')
		: (raw_spec ? '/tmp/truba_engine_install.tar.gz' : ('/tmp/truba_engine_install.' + ext));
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
			panel_log('install-engine', 'resolve-asset', 'error', 'Не найден релиз/пакет для ' + variant + ': ' + err.error, err.detail);
			write_engine_install_status(err);
			emit(err);
			return;
		}
		pkg_name = found.name;
		release_tag = found.tag || '';
		// The fallback release list can be incomplete. Never silently replace a
		// newer build or reinstall an older one than the update just offered.
		let current = detect_engine();
		let checked = cached_engine_updates(current);
		let offer = checked && time() - int(checked.checked_at || 0) < ENGINE_UPDATES_TTL ? checked.items[variant] : null;
		let expected = current.engine_variant == variant ? (current.release || current.version) : null;
		if (offer && offer.update_available && offer.latest_tag)
			expected = offer.latest_tag;
		if (expected && compare_engine_versions(release_tag, expected) == -1) {
			let detail = 'Для ' + variant + ' найден только ' + release_tag + ', ожидался ' + expected + '. Повторите проверку обновлений.';
			let err = { ok: false, state: 'error', target: variant, error: 'older_release', detail: detail, finished_at: time() };
			panel_log('install-engine', 'resolve-asset', 'error', detail, pkg_name);
			write_engine_install_status(err);
			emit(err);
			return;
		}
		set_step('Скачивание ' + pkg_name + '...', { release: release_tag, package: pkg_name });
		if (!http_download_file(found.url, pkg_file, 240) || !fs.access(pkg_file, 'r')) {
			try { fs.unlink(pkg_file); } catch (e) {}
			let err = { ok: false, state: 'error', target: variant, error: 'download_failed', detail: 'Не удалось скачать ' + pkg_name, finished_at: time() };
			panel_log('install-engine', 'download', 'error', 'Не удалось скачать пакет ' + pkg_name, found.url || '');
			write_engine_install_status(err);
			emit(err);
			return;
		}
		if (!verify_asset_sha256(pkg_file, found.digest, found.name, found.checksum_assets)) {
			try { fs.unlink(pkg_file); } catch (e) {}
			let err = { ok: false, state: 'error', target: variant, error: 'checksum_mismatch', detail: 'SHA256 не совпал для ' + pkg_name, finished_at: time() };
			panel_log('install-engine', 'checksum', 'error', 'Ошибка контрольной суммы SHA256 для ' + pkg_name, '');
			write_engine_install_status(err);
			emit(err);
			return;
		}
	}

	if (variant == BETA_ENGINE) {
		let result = install_beta_engine(pkg_file, found, set_step);
		try { fs.unlink(pkg_file); } catch (e) {}
		let done = {
			...result, target: variant, release: release_tag, package: pkg_name, finished_at: time(),
			state: result.ok ? 'done' : 'error',
			step: result.ok ? ('Установлен sing-box ' + release_tag) : 'Установка беты завершилась ошибкой'
		};
		panel_log('install-engine', done.state, result.ok ? 'ok' : 'error', done.step, result.detail || '');
		write_engine_install_status(done);
		emit(done);
		return;
	}

	let previous_bin = find_singbox();
	let previous_raw_meta = read_json_file(ENGINE_RAW_META_PATH);
	let have_backup = false;
	if (raw_spec && previous_bin) {
		set_step('Резервная копия текущего ядра (gzip)...');
		if (!backup_engine_binary(previous_bin)) {
			let err = { ok: false, state: 'error', target: variant, error: 'backup_failed', detail: 'Не удалось сохранить резервную копию ' + previous_bin + ' в /tmp; установка отменена до замены ядра', finished_at: time() };
			panel_log('install-engine', 'backup', 'error', 'Не удалось создать резервную копию ' + previous_bin, err.detail);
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
		: '/usr/bin/sing-box';
	if (type(previous_raw_meta) == 'object' && previous_raw_meta.path && previous_raw_meta.path != target_bin && previous_raw_meta.variant != BETA_ENGINE) {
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
		let installed = run_cmd_capture(install_cmd);
		install_ok = installed.rc == 0 && is_pkg_installed(keep_pkg);
		if (!install_ok) {
			install_out = installed.out + (installed.rc != 0
				? ('\n' + mgr + ' завершился с кодом ' + installed.rc)
				: ('\nПакет ' + keep_pkg + ' не найден после установки.'));
		}
	}
	try { fs.unlink(pkg_file); } catch (e) {}
	if (!install_ok && mgr == 'apk' && keep_pkg != '' && !is_pkg_installed(keep_pkg)) {
		// Clean up any orphaned local-apk pin left in /etc/apk/world after a failed extract (e.g. ENOSPC)
		run_cmd_status('apk del --no-interactive ' + sh_quote(keep_pkg) + ' >/dev/null 2>&1');
	}

	// Ensure stock sing-box init service stays disabled so truba_proxy owns the daemon
	if (fs.access('/etc/init.d/sing-box', 'x')) {
		system(['/etc/init.d/sing-box', 'stop']);
		system(['/etc/init.d/sing-box', 'disable']);
	}

	try { fs.unlink(ENGINE_VERSION_CACHE_PATH); } catch (e) {}
	try { fs.unlink(ENGINE_UPDATES_CACHE_PATH); } catch (e) {}
	let det = detect_engine(true);
	let expected_variant = keep_pkg == 'podkop-engine' ? 'podkop-engine-slim' : (keep_pkg || variant);
	if (install_ok && (det.engine_variant != expected_variant || !det.version)) {
		install_ok = false;
		install_out = 'Ожидалось ядро ' + expected_variant + ', обнаружено: ' + (det.engine_variant || 'нет') + ' ' + (det.version || 'без версии');
	} else if (install_ok && index(expected_variant, 'podkop-engine') == 0 && release_tag &&
		compare_engine_versions(det.version, release_tag) != 0) {
		install_ok = false;
		install_out = 'Запрошен ' + release_tag + ', после установки обнаружен v' + det.version + '.';
	}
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
		if (previous_bin == ENGINE_RAW_VARIANTS[BETA_ENGINE].bin)
			det = detect_engine();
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
		panel_log('install-engine', 'install', 'error', 'Установка ядра ' + variant + ' завершилась ошибкой', detail);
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
	panel_log('install-engine', 'done', restart_error ? 'warn' : 'ok',
		done.step + (restart_error ? (' (ошибка перезапуска: ' + restart_error + ')') : ''),
		pkg_name || '');
	write_engine_install_status(done);
	emit(done);
}

function check_openwrt_repo_version(pkg_name, pkg_mgr) {
	if (!pkg_name || pkg_name == '' || !pkg_mgr)
		return null;
	let best = null;
	if (pkg_mgr == 'opkg') {
		let res = run_cmd_capture('opkg list ' + sh_quote(pkg_name) + ' 2>/dev/null');
		let lines = split(res.out || '', '\n');
		for (let i = 0; i < length(lines); i++) {
			let m = match(lines[i], /^([A-Za-z0-9_.+-]+)[ \t]+-[ \t]+([^ \t\r\n]+)/);
			if (!m || m[1] != pkg_name)
				continue;
			let ver = trim(m[2]);
			if (ver == '') continue;
			if (best == null || compare_engine_versions(best, ver) == -1)
				best = ver;
		}
		return best;
	}
	if (pkg_mgr == 'apk') {
		let res = run_cmd_capture('apk policy ' + sh_quote(pkg_name) + ' 2>/dev/null');
		let lines = split(res.out || '', '\n');
		for (let i = 0; i < length(lines); i++) {
			let m = match(lines[i], /^[ \t]+([0-9][0-9A-Za-z._~+-]*):[ \t]*$/);
			if (!m)
				continue;
			let ver = trim(m[1]);
			if (ver == '') continue;
			if (best == null || compare_engine_versions(best, ver) == -1)
				best = ver;
		}
		return best;
	}
	return null;
}

function pick_primary_release(releases) {
	if (type(releases) != 'array' || length(releases) == 0)
		return null;
	for (let i = 0; i < length(releases); i++) {
		let rel = releases[i];
		if (type(rel) == 'object' && rel.draft != true && rel.prerelease != true)
			return rel;
	}
	return releases[0];
}

function find_release_by_tag(releases, tag) {
	if (type(releases) != 'array' || !tag || tag == '')
		return null;
	for (let i = 0; i < length(releases); i++) {
		let rel = releases[i];
		if (type(rel) == 'object' && rel.tag_name == tag)
			return rel;
	}
	return null;
}

function do_check_engine_updates(target_engine, force, on_progress) {
	let eng = detect_engine();
	let arch = detect_openwrt_arch();
	let pkg_mgr = detect_pkg_mgr();
	let ext = (pkg_mgr == 'apk') ? 'apk' : 'ipk';
	let tgt = (type(target_engine) == 'string') ? trim(target_engine) : '';

	if (!force && tgt == '') {
		let cached = cached_engine_updates(eng);
		if (cached && int(cached.checked_at || 0) > 0 &&
			(time() - int(cached.checked_at)) < ENGINE_UPDATES_TTL) {
			return cached;
		}
	}

	let to_check = [];
	for (let i = 0; i < length(ENGINE_CATALOG); i++) {
		let cat = ENGINE_CATALOG[i];
		if (tgt != '' && cat.id != tgt)
			continue;
		push(to_check, cat);
	}
	if (tgt != '' && length(to_check) == 0)
		return { ok: false, error: 'invalid_engine', detail: 'Неизвестный вариант ядра: ' + tgt };

	panel_log('check-engine-updates', 'start', 'info', tgt != '' ? ('Проверка обновлений ядра ' + tgt + '...') : 'Проверка обновлений ядер в каталоге...', '');

	let repo_cache = {};
	let unique_repos = [];
	for (let i = 0; i < length(to_check); i++) {
		let repo = to_check[i].repo || '';
		if (repo != '' && !exists(repo_cache, repo)) {
			repo_cache[repo] = null;
			push(unique_repos, repo);
		}
	}
	for (let i = 0; i < length(unique_repos); i++) {
		let repo = unique_repos[i];
		if (type(on_progress) == 'function')
			on_progress('Запрос релизов ' + repo + '...', 10 + int((i * 60) / (length(unique_repos) || 1)), 'github');
		// A redirect alone does not confirm that a compatible download exists.
		repo_cache[repo] = github_releases(repo, repo == ENGINE_RAW_VARIANTS[BETA_ENGINE].repo);
	}

	let cur_ver = eng.release || eng.version;
	let items_map = {};
	let err_cnt = 0;
	let upd_cnt = 0;
	for (let i = 0; i < length(to_check); i++) {
		let cat = to_check[i];
		let sk = cat.source_kind;
		let latest_tag = null;
		let release_url = null;
		let published_at = null;
		let arch_supported = true;
		let item_err = null;

		if (sk == 'openwrt_feed') {
			arch_supported = (pkg_mgr != null);
			if (!pkg_mgr) {
				item_err = 'no_pkg_manager';
			} else {
				latest_tag = check_openwrt_repo_version(cat.pkg || cat.id, pkg_mgr);
				if (latest_tag == null)
					item_err = 'not_in_repo';
			}
		} else if (sk == 'github_raw') {
			let rk = raw_arch_key(cat.id, arch);
			arch_supported = (rk != null);
			let gr = repo_cache[cat.repo] || { ok: false, error: 'github_api_failed' };
			if (!gr.ok) {
				item_err = gr.error || 'github_api_failed';
			} else {
				let matched_rel = null;
				if (rk) {
					let spec = ENGINE_RAW_VARIANTS[cat.id];
					let suffix = raw_asset_suffix(cat.id, rk);
					let sel = cat.id == BETA_ENGINE ? select_beta_asset(gr.releases, rk) : select_release_asset(gr.releases, spec.prefix, suffix);
					if (sel.ok) {
						latest_tag = sel.tag;
						matched_rel = find_release_by_tag(gr.releases, sel.tag);
					} else {
						item_err = sel.error || 'asset_not_found';
					}
				}
				if (!matched_rel && cat.id != BETA_ENGINE)
					matched_rel = pick_primary_release(gr.releases);
				if (matched_rel) {
					if (!latest_tag)
						latest_tag = matched_rel.tag_name || null;
					published_at = matched_rel.published_at || null;
					release_url = matched_rel.html_url || (latest_tag ? ('https://github.com/' + cat.repo + '/releases/tag/' + latest_tag) : null);
				}
			}
		} else if (sk == 'github_pkg') {
			arch_supported = (arch != '' && pkg_mgr != null);
			let gr = repo_cache[cat.repo] || { ok: false, error: 'github_api_failed' };
			if (!gr.ok) {
				item_err = gr.error || 'github_api_failed';
			} else {
				let matched_rel = null;
				if (arch != '' && pkg_mgr) {
					let sel = select_openwrt_asset(gr.releases, (cat.pkg || cat.id) + '_', arch, ext);
					if (sel.ok) {
						latest_tag = sel.tag;
						matched_rel = find_release_by_tag(gr.releases, sel.tag);
					} else {
						if (sel.error == 'asset_not_found')
							arch_supported = false;
						item_err = sel.error || 'asset_not_found';
					}
				} else if (!pkg_mgr) {
					item_err = 'no_pkg_manager';
				}
				if (!matched_rel)
					matched_rel = pick_primary_release(gr.releases);
				if (matched_rel) {
					if (!latest_tag)
						latest_tag = matched_rel.tag_name || null;
					published_at = matched_rel.published_at || null;
					release_url = matched_rel.html_url || (latest_tag ? ('https://github.com/' + cat.repo + '/releases/tag/' + latest_tag) : null);
				}
			}
		}

		let nv = latest_tag ? normalize_engine_version(latest_tag) : null;
		let latest_version = nv && cat.id != BETA_ENGINE ? nv.clean : latest_tag;
		let is_cur = (eng.found && cat.id == eng.engine_variant);
		let cmp = (is_cur && cur_ver && latest_tag) ? compare_engine_versions(cur_ver, latest_tag) : null;
		let update_available = is_cur && arch_supported && !item_err && cmp == -1;
		if (item_err)
			err_cnt++;
		if (update_available)
			upd_cnt++;

		items_map[cat.id] = {
			id: cat.id,
			latest_version: latest_version,
			latest_tag: latest_tag,
			release_url: release_url,
			published_at: published_at,
			update_available: update_available,
			compare: cmp,
			arch_supported: arch_supported,
			source_kind: sk,
			error: item_err
		};
	}

	let res = {
		ok: true,
		checked_at: time(),
		arch: arch,
		pkg_mgr: pkg_mgr,
		installed_variant: eng.engine_variant,
		installed_version: eng.version,
		installed_release: eng.release,
		items: items_map
	};

	ensure_dir(RUN_DIR);
	if (tgt == '') {
		write_engine_json(ENGINE_UPDATES_CACHE_PATH, res);
	} else {
		let prev = cached_engine_updates(eng);
		if (type(prev) == 'object' && type(prev.items) == 'object') {
			prev.items[tgt] = items_map[tgt];
			prev.checked_at = res.checked_at;
			prev.installed_variant = res.installed_variant;
			prev.installed_version = res.installed_version;
			write_engine_json(ENGINE_UPDATES_CACHE_PATH, prev);
		}
	}

	panel_log('check-engine-updates', 'done', err_cnt > 0 ? 'warn' : 'ok',
		'Проверка обновлений ядер завершена: проверено ' + length(to_check) +
		(upd_cnt > 0 ? ', доступно обновление активного ядра' : '') +
		(err_cnt > 0 ? (', предупреждений: ' + err_cnt) : ''), '');
	return res;
}

function cmd_check_engine_updates(rest) {
	let target = '';
	let force = false;
	for (let i = 0; i < length(rest); i++) {
		if (rest[i] == '--force' || rest[i] == '1' || rest[i] == 'true')
			force = true;
		else if (target == '' && substr(rest[i], 0, 1) != '-')
			target = rest[i];
	}
	emit(do_check_engine_updates(target, force, null));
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
		if (op != 'core-profile')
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
		} else if (op == 'core-profile') {
			set_step('Проверка возможностей роутера…', 10, 'profile-hardware');
			res = recommend_core_profile(params.dns || 'auto', set_step);
		} else if (op == 'diagnostics') {
			set_step('Анализ режима и проверка подсистем...', 15, 'diagnostics');
			let live = !(params.live_probes === false || params.live_probes == '0' || params.live_probes == 0 || params.live_probes == 'false');
			res = do_diagnostics_impl({ live_probes: live });
		} else if (op == 'check-engine-updates') {
			set_step('Проверка обновлений ядер...', 10, 'check-engine-updates');
			let force = (params.force == true || params.force == '1' || params.force == 1 || params.force == 'true');
			res = do_check_engine_updates(params.engine || '', force, set_step);
		} else {
			res = { ok: false, error: 'unsupported_job_op' };
		}
	} catch (e) {
		res = { ok: false, error: 'job_exception: ' + e };
		panel_log(op, 'error', 'error', 'Необработанная ошибка фоновой задачи', '' + e);
	}
	if (op != 'core-profile')
		clear_active_op();
	let ok_res = (type(res) == 'object' && res.ok == true);
	let res_err = (!ok_res && type(res) == 'object' && res.error) ? ('' + res.error) : (!ok_res ? 'error' : '');
	let res_detail = (!ok_res && type(res) == 'object' && res.detail) ? ('' + res.detail) : '';
	let done_msg = ok_res
		? 'Готово'
		: ('Завершено с ошибкой: ' + res_err + (res_detail != '' ? (' — ' + substr(res_detail, 0, 140)) : ''));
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
	if (!ok_res) {
		done.error = res_err;
		done.detail = res_detail;
	}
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
else if (sub == 'test-dns-lookup')
	cmd_test_dns_lookup(rest[0] || '', rest[1] || 'A', rest[2] || 'singbox');
else if (sub == 'flush-dns-cache')
	cmd_flush_dns_cache(rest[0] == '1' || rest[0] == 'true' || rest[0] == '--fakeip' || rest[0] == '--clear-fakeip');
else if (sub == 'sync-fw4')
	cmd_sync_fw4();
else if (sub == 'sync-cron')
	cmd_sync_cron();
else if (sub == 'sync-schedules')
	cmd_sync_schedules(rest);
else if (sub == 'schedule-status')
	cmd_schedule_status();
else if (sub == 'diagnostics')
	cmd_diagnostics(rest);
else if (sub == 'tun-auto-compat')
	cmd_tun_auto_compat();
else if (sub == 'core-profile')
	emit(recommend_core_profile(rest[0] || 'auto'));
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
else if (sub == 'check-engine-updates')
	cmd_check_engine_updates(rest);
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
	emit({ ok: false, error: 'usage: truba_proxy.uc status|diagnostics|conflicts|parse-uri|stage-assets|compile|validate|preview|apply|reload|restart|stop|update-subs|update-rulesets|update-geo|inspect-geo|preview-geo|preview-ruleset|ruleset-statuses|test-dns|test-dns-lookup|flush-dns-cache|sync-fw4|sync-cron|sync-schedules|schedule-status|update-all|gen-warp|restore|apply-net|stop-net|install-engine|engine-install-status|check-engine-updates|run-job|job-status|panel-logs|clear-panel-logs' });
	exit(1);
}
} catch (e) {
	emit({ ok: false, error: 'cli_failed', detail: '' + e });
	exit(1);
}
