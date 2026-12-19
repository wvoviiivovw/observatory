'use strict';

import * as fs from 'fs';
import { run_cmd, sh_quote, read_panel_logs, clear_panel_logs, read_active_op, read_engine_logs } from 'truba_proxy.common';
import { parse_proxy_uri } from 'truba_proxy.uri_parser';
import { ENGINE_ALLOWLIST } from 'truba_proxy.engines';
import {
	get_full_config,
	collect_system_interfaces,
	save_global,
	save_subscription,
	delete_subscription,
	save_outbound,
	delete_outbound,
	save_section,
	delete_section,
	reorder_sections,
	save_port_rule,
	delete_port_rule,
	save_client_policy,
	delete_client_policy,
	save_schedule_rule,
	delete_schedule_rule,
	save_custom_ruleset,
	delete_custom_ruleset,
	save_geo_asset,
	delete_geo_asset,
	delete_geo_asset_file,
	reset_default_geofiles,
	quick_add_domain,
	export_outbounds,
	import_outbounds,
	export_backup,
	import_backup
} from 'truba_proxy.config';

const CLI = '/usr/libexec/truba_proxy.uc';
const CATALOG_PATH = '/usr/share/truba-proxy/rulesets_catalog.json';
const JOBS_DIR = '/tmp/truba_proxy/jobs';
const CONFLICT_ALLOWLIST = ['podkop', 'homeproxy', 'openclash', 'nikki', 'passwall', 'tachyon', 'sing-box'];
const JOB_OP_ALLOWLIST = ['apply', 'restart', 'stop', 'restore', 'test-dns', 'update-rulesets', 'update-geo', 'update-subs', 'update-all', 'preview', 'core-profile', 'diagnostics', 'check-engine-updates'];
const DNS_PROTO_ALLOWLIST = ['doh', 'h3', 'dot', 'doq', 'udp', 'tcp'];
let job_seq = 0;

function normalize_dns_proto(p) {
	let s = lc(trim('' + (p || 'doh')));
	for (let i = 0; i < length(DNS_PROTO_ALLOWLIST); i++) {
		if (DNS_PROTO_ALLOWLIST[i] == s)
			return s;
	}
	return 'doh';
}

function is_allowed_job_op(op) {
	if (type(op) != 'string')
		return false;
	for (let i = 0; i < length(JOB_OP_ALLOWLIST); i++) {
		if (JOB_OP_ALLOWLIST[i] == op)
			return true;
	}
	return false;
}

function is_valid_job_id(id) {
	return type(id) == 'string' && match(id, /^[A-Za-z0-9_-]{4,64}$/) != null;
}

function read_job_json_direct(id) {
	if (!is_valid_job_id(id))
		return { ok: false, state: 'error', error: 'invalid_job_id' };
	let p = JOBS_DIR + '/' + id + '.json';
	let raw = null;
	try { raw = fs.readfile(p); } catch (e) { raw = null; }
	if (!raw)
		return { ok: false, state: 'error', error: 'job_not_found', job_id: id };
	let st = null;
	try { st = json(raw); } catch (e) { st = null; }
	if (type(st) != 'object')
		return { ok: false, state: 'error', error: 'job_corrupt', job_id: id };
	if (st.state == 'running') {
		let pid = int(st.pid || 0);
		let age = time() - int(st.updated_at || st.started_at || 0);
		if ((pid > 0 && !fs.access('/proc/' + pid, 'r')) || (pid == 0 && age > 20)) {
			st.state = 'error';
			st.ok = false;
			st.error = st.error || 'job_worker_exited';
			st.step = 'Фоновая задача завершилась неожиданно';
			st.updated_at = time();
			try { fs.writefile(p + '.tmp', sprintf('%J\n', st)); fs.rename(p + '.tmp', p); } catch (e) {}
		}
	}
	return st;
}

function find_running_job_for_op(op) {
	let list = null;
	try { list = fs.lsdir(JOBS_DIR); } catch (e) { list = null; }
	if (!list) return null;
	let pfx = replace(op, /[^A-Za-z0-9_]/g, '_') + '_';
	for (let i = 0; i < length(list); i++) {
		let fn = list[i];
		if (substr(fn, 0, length(pfx)) != pfx || length(fn) < 6 || substr(fn, length(fn) - 5) != '.json')
			continue;
		if (length(fn) > 10 && substr(fn, length(fn) - 10) == '.args.json')
			continue;
		let jid = substr(fn, 0, length(fn) - 5);
		let st = read_job_json_direct(jid);
		if (type(st) == 'object' && st.state == 'running')
			return st;
	}
	return null;
}

function run_cli(args_str) {
	job_seq++;
	let err_path = '/tmp/.truba_cli_' + time() + '_' + job_seq + '.err';
	let out = run_cmd(CLI + ' ' + args_str + ' 2>' + sh_quote(err_path));
	let err_txt = '';
	try { err_txt = trim(fs.readfile(err_path) || ''); } catch (e) { err_txt = ''; }
	try { fs.unlink(err_path); } catch (e) {}
	if (length(err_txt) > 360)
		err_txt = substr(err_txt, length(err_txt) - 360);
	if (!out)
		return { ok: false, error: 'cli_failed', detail: err_txt };
	let j = null;
	try { j = json(trim(out)); } catch (e) { j = null; }
	if (type(j) != 'object')
		return { ok: false, error: 'cli_bad_output', detail: err_txt || substr(trim(out), 0, 240) };
	return j;
}

function is_allowed_service(s) {
	if (type(s) != 'string')
		return false;
	for (let i = 0; i < length(CONFLICT_ALLOWLIST); i++) {
		if (CONFLICT_ALLOWLIST[i] == s)
			return true;
	}
	return false;
}

function is_safe_id(s) {
	return type(s) == 'string' && match(s, /^[A-Za-z0-9_]{1,48}$/) != null;
}

const methods = {
	// ---------- Read ----------

	getStatus: {
		call: function() {
			return run_cli('status');
		}
	},

	getScheduleStatus: {
		call: function() {
			return run_cli('schedule-status');
		}
	},

	runDiagnostics: {
		args: { live_probes: true },
		call: function(req) {
			let a = req.args || {};
			let live = !(a.live_probes === false || a.live_probes == 0 || a.live_probes == '0' || a.live_probes == 'false');
			return run_cli(live ? 'diagnostics' : 'diagnostics --no-live');
		}
	},

	getConfig: {
		call: function() {
			return get_full_config();
		}
	},

	getSystemInterfaces: {
		call: function() {
			let list = collect_system_interfaces();
			return { ok: true, interfaces: list, system_interfaces: list };
		}
	},

	previewConfig: {
		call: function() {
			return run_cli('preview');
		}
	},

	checkConflicts: {
		call: function() {
			return run_cli('conflicts');
		}
	},

	parseUri: {
		args: { raw: '' },
		call: function(req) {
			let a = req.args || {};
			if (type(a.raw) != 'string' || length(a.raw) > 65536)
				return { ok: false, error: 'invalid raw' };
			return parse_proxy_uri(a.raw);
		}
	},

	getRulesetCatalog: {
		call: function() {
			let s = null;
			try { s = fs.readfile(CATALOG_PATH); } catch (e) { s = null; }
			if (!s)
				return { ok: false, error: 'catalog_missing', items: [], categories: [], statuses: {}, custom_statuses: {} };
			let j = null;
			try { j = json(s); } catch (e) { j = null; }
			let st = run_cli('ruleset-statuses');
			let statuses = (type(st) == 'object' && type(st.statuses) == 'object') ? st.statuses : {};
			let custom_statuses = (type(st) == 'object' && type(st.custom_statuses) == 'object') ? st.custom_statuses : {};
			if (type(j) == 'array')
				return { ok: true, items: j, rulesets: j, statuses: statuses, custom_statuses: custom_statuses };
			if (type(j) == 'object') {
				j.ok = true;
				j.statuses = statuses;
				j.custom_statuses = custom_statuses;
				return j;
			}
			return { ok: false, error: 'catalog_invalid', items: [], categories: [], statuses: {}, custom_statuses: {} };
		}
	},

	getRulesetStatuses: {
		call: function() {
			return run_cli('ruleset-statuses');
		}
	},

	inspectGeoAsset: {
		args: { path: '', kind: '' },
		call: function(req) {
			let a = req.args || {};
			let p = (type(a.path) == 'string') ? trim(a.path) : '';
			let k = (a.kind == 'geosite' || a.kind == 'geoip') ? a.kind : 'auto';
			if (p == '' || length(p) > 256)
				return { ok: false, error: 'invalid_path' };
			return run_cli('inspect-geo ' + sh_quote(p) + ' ' + sh_quote(k));
		}
	},

	previewGeoTag: {
		args: { path: '', kind: '', tag: '', limit: 200 },
		call: function(req) {
			let a = req.args || {};
			let p = (type(a.path) == 'string') ? trim(a.path) : '';
			let k = (a.kind == 'geosite' || a.kind == 'geoip') ? a.kind : 'auto';
			let t = (type(a.tag) == 'string') ? trim(a.tag) : '';
			let lim = int(a.limit || 200);
			if (lim < 1) lim = 1;
			if (lim > 1000) lim = 1000;
			if (p == '' || length(p) > 256)
				return { ok: false, error: 'invalid_path' };
			if (t == '' || length(t) > 128)
				return { ok: false, error: 'invalid_tag' };
			return run_cli('preview-geo ' + sh_quote(p) + ' ' + sh_quote(k) + ' ' + sh_quote(t) + ' ' + lim);
		}
	},

	searchGeoAsset: {
		args: { path: '', kind: '', query: '', mode: '', case_sensitive: false, limit: 200 },
		call: function(req) {
			let a = req.args || {};
			let p = (type(a.path) == 'string') ? trim(a.path) : '';
			let k = (a.kind == 'geosite' || a.kind == 'geoip') ? a.kind : 'auto';
			let q = (type(a.query) == 'string') ? trim(a.query) : '';
			let m = (a.mode == 'exact' || a.mode == 'regex' || a.mode == 'match') ? a.mode : 'substring';
			let cs = (a.case_sensitive == true || a.case_sensitive == 1 || a.case_sensitive == '1' || a.case_sensitive == 'true') ? '1' : '0';
			let lim = int(a.limit || 200);
			if (lim < 1) lim = 1;
			if (lim > 500) lim = 500;
			if (p == '' || length(p) > 256)
				return { ok: false, error: 'invalid_path' };
			if (q == '' || length(q) > 256)
				return { ok: false, error: 'invalid_query' };
			return run_cli('search-geo ' + sh_quote(p) + ' ' + sh_quote(k) + ' ' + sh_quote(q) + ' ' + sh_quote(m) + ' ' + cs + ' ' + lim);
		}
	},

	previewRuleset: {
		args: { id: '', kind: '', limit: 300, query: '', force: false },
		call: function(req) {
			let a = req.args || {};
			let id = (type(a.id) == 'string') ? trim(a.id) : '';
			let k = (a.kind == 'custom') ? 'custom' : 'catalog';
			let lim = int(a.limit || 300);
			if (lim < 1) lim = 1;
			if (lim > 1000) lim = 1000;
			let q = (type(a.query) == 'string') ? trim(a.query) : '';
			if (length(q) > 128) q = substr(q, 0, 128);
			if (id == '' || length(id) > 96 || !match(id, /^[A-Za-z0-9_.-]+$/))
				return { ok: false, error: 'invalid_id' };
			let force = (a.force == true || a.force == 1 || a.force == '1') ? '1' : '0';
			return run_cli('preview-ruleset ' + sh_quote(id) + ' ' + sh_quote(k) + ' ' + lim + ' ' + sh_quote(q) + ' ' + force);
		}
	},

	exportOutbounds: {
		call: function() {
			return export_outbounds();
		}
	},

	testOutbound: {
		args: { id: '', mode: '' },
		call: function(req) {
			let a = req.args || {};
			let id = (type(a.id) == 'string') ? trim(a.id) : '';
			let mode = (a.mode == 'http' || a.mode == 'real') ? a.mode : 'tcp';
			if (id == '' || length(id) > 96)
				return { ok: false, error: 'invalid_id' };
			return run_cli('test-outbound ' + sh_quote(id) + ' ' + sh_quote(mode));
		}
	},

	testRoute: {
		args: { target: '', port: 443, network: '', source_ip: '', protocol: '' },
		call: function(req) {
			let a = req.args || {};
			let target = (type(a.target) == 'string') ? trim(a.target) : '';
			let port = int(a.port || 443);
			if (port < 1 || port > 65535) port = 443;
			let net = (a.network == 'udp') ? 'udp' : 'tcp';
			let src = (type(a.source_ip) == 'string') ? trim(a.source_ip) : '';
			let proto = (type(a.protocol) == 'string') ? trim(a.protocol) : '';
			if (target == '' || length(target) > 253)
				return { ok: false, error: 'invalid_target' };
			return run_cli('test-route ' + sh_quote(target) + ' ' + port + ' ' + sh_quote(net) + ' ' + sh_quote(src) + ' ' + sh_quote(proto));
		}
	},

	testDnsServers: {
		args: { protocol: '', servers: [] },
		call: function(req) {
			let a = req.args || {};
			let proto = normalize_dns_proto(a.protocol);
			let list = (type(a.servers) == 'array') ? a.servers : [];
			if (length(list) == 0 || length(list) > 32)
				return { ok: false, error: 'invalid_servers' };
			let parts = [sh_quote(proto)];
			for (let i = 0; i < length(list); i++) {
				let s = (type(list[i]) == 'string') ? trim(list[i]) : '';
				if (s == '' || length(s) > 256)
					continue;
				push(parts, sh_quote(s));
			}
			if (length(parts) < 2)
				return { ok: false, error: 'invalid_servers' };
			return run_cli('test-dns ' + join(' ', parts));
		}
	},

	getPanelLogs: {
		args: { limit: 150, include_engine: true },
		call: function(req) {
			let a = req.args || {};
			let lim = int(a.limit || 150);
			if (lim < 1) lim = 1;
			if (lim > 400) lim = 400;
			let inc_eng = (a.include_engine !== false && a.include_engine != 0 && a.include_engine != '0');
			let entries = read_panel_logs(lim);
			let engine_logs = inc_eng ? read_engine_logs(80) : [];
			let active_op = read_active_op();
			return {
				ok: true,
				entries: entries,
				engine_logs: engine_logs,
				active_op: active_op
			};
		}
	},

	exportBackup: {
		call: function() {
			return export_backup();
		}
	},

	// ---------- Write ----------

	saveGlobal: {
		args: { settings: {} },
		call: function(req) {
			let a = req.args || {};
			return save_global(type(a.settings) == 'object' ? a.settings : a);
		}
	},

	saveSubscription: {
		args: { sub: {} },
		call: function(req) {
			let a = req.args || {};
			return save_subscription(type(a.sub) == 'object' ? a.sub : a);
		}
	},

	deleteSubscription: {
		args: { id: '' },
		call: function(req) {
			let a = req.args || {};
			return delete_subscription(a.id);
		}
	},

	refreshSubscription: {
		args: { id: '' },
		call: function(req) {
			let a = req.args || {};
			if (a.id != null && a.id != '') {
				if (!is_safe_id(a.id))
					return { ok: false, error: 'invalid_id' };
				return run_cli('update-subs ' + sh_quote(a.id));
			}
			return run_cli('update-subs');
		}
	},

	saveOutbound: {
		args: { outbound: {} },
		call: function(req) {
			let a = req.args || {};
			return save_outbound(type(a.outbound) == 'object' ? a.outbound : a);
		}
	},

	deleteOutbound: {
		args: { id: '' },
		call: function(req) {
			let a = req.args || {};
			return delete_outbound(a.id);
		}
	},

	saveSection: {
		args: { section: {} },
		call: function(req) {
			let a = req.args || {};
			return save_section(type(a.section) == 'object' ? a.section : a);
		}
	},

	deleteSection: {
		args: { id: '' },
		call: function(req) {
			let a = req.args || {};
			return delete_section(a.id);
		}
	},

	reorderSections: {
		args: { order: [] },
		call: function(req) {
			let a = req.args || {};
			return reorder_sections(a.order);
		}
	},

	savePortRule: {
		args: { rule: {} },
		call: function(req) {
			let a = req.args || {};
			return save_port_rule(type(a.rule) == 'object' ? a.rule : a);
		}
	},

	deletePortRule: {
		args: { id: '' },
		call: function(req) {
			let a = req.args || {};
			return delete_port_rule(a.id);
		}
	},

	saveClientPolicy: {
		args: { policy: {} },
		call: function(req) {
			let a = req.args || {};
			return save_client_policy(type(a.policy) == 'object' ? a.policy : a);
		}
	},

	deleteClientPolicy: {
		args: { id: '' },
		call: function(req) {
			let a = req.args || {};
			return delete_client_policy(a.id);
		}
	},

	saveScheduleRule: {
		args: { schedule_rule: {}, rule: {} },
		call: function(req) {
			let a = req.args || {};
			let payload = (type(a.schedule_rule) == 'object') ? a.schedule_rule : ((type(a.rule) == 'object') ? a.rule : a);
			let res = save_schedule_rule(payload);
			if (res && res.ok) {
				try { run_cli('sync-cron'); } catch (e) {}
			}
			return res;
		}
	},

	deleteScheduleRule: {
		args: { id: '' },
		call: function(req) {
			let a = req.args || {};
			let res = delete_schedule_rule(a.id);
			if (res && res.ok) {
				try { run_cli('sync-cron'); } catch (e) {}
			}
			return res;
		}
	},

	syncSchedules: {
		args: { force: false },
		call: function(req) {
			let a = req.args || {};
			let force = (a.force == true || a.force == 1 || a.force == '1' || a.force == 'true');
			return run_cli(force ? 'sync-schedules --force' : 'sync-schedules');
		}
	},

	saveCustomRuleset: {
		args: { ruleset: {} },
		call: function(req) {
			let a = req.args || {};
			return save_custom_ruleset(type(a.ruleset) == 'object' ? a.ruleset : a);
		}
	},

	deleteCustomRuleset: {
		args: { id: '' },
		call: function(req) {
			let a = req.args || {};
			return delete_custom_ruleset(a.id);
		}
	},

	updateRulesets: {
		args: { id: '' },
		call: function(req) {
			let a = req.args || {};
			let id = (type(a.id) == 'string') ? trim(a.id) : '';
			if (id != '') {
				if (!is_safe_id(id))
					return { ok: false, error: 'invalid_id' };
				return run_cli('update-rulesets ' + sh_quote(id));
			}
			return run_cli('update-rulesets');
		}
	},

	saveGeoAsset: {
		args: { asset: {} },
		call: function(req) {
			let a = req.args || {};
			let obj = type(a.asset) == 'object' ? a.asset : a;
			return save_geo_asset(obj);
		}
	},

	deleteGeoAsset: {
		args: { id: '' },
		call: function(req) {
			let a = req.args || {};
			return delete_geo_asset(a.id);
		}
	},

	purgeGeoAssetFile: {
		args: { id: '' },
		call: function(req) {
			let a = req.args || {};
			let id = (type(a.id) == 'string') ? trim(a.id) : '';
			if (id == '' || length(id) > 96 || !match(id, /^[A-Za-z0-9_.-]+$/))
				return { ok: false, error: 'invalid_id' };
			return delete_geo_asset_file(id);
		}
	},

	updateGeoAsset: {
		args: { id: '' },
		call: function(req) {
			let a = req.args || {};
			let id = (type(a.id) == 'string') ? trim(a.id) : '';
			if (id != '') {
				if (length(id) > 96 || !match(id, /^[A-Za-z0-9_.-]+$/))
					return { ok: false, error: 'invalid_id' };
				return run_cli('update-geo ' + sh_quote(id));
			}
			return run_cli('update-geo');
		}
	},

	resetDefaultGeofiles: {
		args: { provider: '' },
		call: function(req) {
			let a = req.args || {};
			return reset_default_geofiles(a.provider || '');
		}
	},

	importOutbounds: {
		args: { payload: '' },
		call: function(req) {
			let a = req.args || {};
			return import_outbounds(a.payload);
		}
	},

	quickAddDomain: {
		args: { domain: '', target_type: '', section_id: '' },
		call: function(req) {
			let a = req.args || {};
			return quick_add_domain(a.domain, a.target_type, a.section_id);
		}
	},

	importBackup: {
		args: { payload: {} },
		call: function(req) {
			let a = req.args || {};
			return import_backup(a.payload);
		}
	},

	applyConfig: {
		call: function() {
			return run_cli('apply');
		}
	},

	restoreNativeInternet: {
		call: function() {
			return run_cli('restore');
		}
	},

	stopProxy: {
		call: function() {
			return run_cli('stop-proxy');
		}
	},

	stopConflictingService: {
		args: { service: '' },
		call: function(req) {
			let a = req.args || {};
			if (!is_allowed_service(a.service))
				return { ok: false, error: 'service_not_allowed' };
			let init = '/etc/init.d/' + a.service;
			if (!fs.access(init, 'x'))
				return { ok: false, error: 'not_installed' };
			let stop_rc = system([init, 'stop']);
			let disable_rc = system([init, 'disable']);
			return { ok: stop_rc == 0 && disable_rc == 0, service: a.service, exit_code: stop_rc != 0 ? stop_rc : disable_rc };
		}
	},

	generateWarp: {
		call: function() {
			return run_cli('gen-warp');
		}
	},

	clearPanelLogs: {
		call: function() {
			clear_panel_logs();
			return { ok: true };
		}
	},

	getJobStatus: {
		args: { job_id: '' },
		call: function(req) {
			let a = req.args || {};
			return read_job_json_direct(trim('' + (a.job_id || '')));
		}
	},

	startJob: {
		args: { op: '', action: '', params: {} },
		call: function(req) {
			let a = req.args || {};
			let op = trim('' + (a.op || a.action || ''));
			if (!is_allowed_job_op(op))
				return { ok: false, error: 'invalid_job_op' };
			let params = (type(a.params) == 'object') ? a.params : {};
			if (op == 'test-dns') {
				let proto = normalize_dns_proto(params.protocol);
				let list = (type(params.servers) == 'array') ? params.servers : [];
				let clean = [];
				for (let i = 0; i < length(list) && length(clean) < 32; i++) {
					let s = (type(list[i]) == 'string') ? trim(list[i]) : '';
					if (s != '' && length(s) <= 256)
						push(clean, s);
				}
				if (length(clean) == 0)
					return { ok: false, error: 'invalid_servers' };
				params = { protocol: proto, servers: clean };
			} else if (op == 'update-rulesets' || op == 'update-subs') {
				let id = (type(params.id) == 'string') ? trim(params.id) : '';
				if (id != '' && !is_safe_id(id))
					return { ok: false, error: 'invalid_id' };
				params = { id: id };
			} else if (op == 'update-geo') {
				let id = (type(params.id) == 'string') ? trim(params.id) : '';
				if (id != '' && (length(id) > 96 || !match(id, /^[A-Za-z0-9_.-]+$/)))
					return { ok: false, error: 'invalid_id' };
				params = { id: id };
			} else if (op == 'update-all') {
				let clean = {};
				let flags = ['geo', 'rulesets', 'subs', 'force'];
				for (let i = 0; i < length(flags); i++) {
					let key = flags[i];
					if (params[key] == null || params[key] == '')
						continue;
					if (params[key] == '0' || params[key] == 0 || params[key] == false)
						clean[key] = '0';
					else if (params[key] == '1' || params[key] == 1 || params[key] == true)
						clean[key] = '1';
					else
						return { ok: false, error: 'invalid_update_all_flag', field: key };
				}
				params = clean;
			} else if (op == 'core-profile') {
				let dns = params.dns || 'auto';
				if (dns != 'auto' && dns != 'fakeip' && dns != 'realip')
					return { ok: false, error: 'invalid_dns_preference' };
				params = { dns: dns };
			} else if (op == 'diagnostics') {
				let live = !(params.live_probes === false || params.live_probes == 0 || params.live_probes == '0' || params.live_probes == 'false');
				params = { live_probes: live };
			} else if (op == 'check-engine-updates') {
				let eng = (type(params.engine) == 'string') ? trim(params.engine) : '';
				if (eng != '') {
					let eng_ok = false;
					for (let i = 0; i < length(ENGINE_ALLOWLIST); i++) {
						if (ENGINE_ALLOWLIST[i] == eng) {
							eng_ok = true;
							break;
						}
					}
					if (!eng_ok)
						return { ok: false, error: 'invalid_engine' };
				}
				let force = (params.force == true || params.force == 1 || params.force == '1' || params.force == 'true');
				params = { engine: eng, force: force };
			} else {
				params = {};
			}
			// Deduplicate concurrent lifecycle jobs so double-clicks attach cleanly
			if (op == 'apply' || op == 'restart' || op == 'stop' || op == 'restore') {
				let cur = find_running_job_for_op(op);
				if (cur && cur.job_id)
					return { ok: true, job_id: cur.job_id, op: op, state: 'running', already_running: true, stage: cur.stage || op, step: cur.step || '', message: cur.message || cur.step || '', progress: cur.progress || 0 };
			}
			try { fs.mkdir('/tmp/truba_proxy'); } catch (e) {}
			try { fs.mkdir(JOBS_DIR); } catch (e) {}
			job_seq++;
			let job_id = replace(op, /[^A-Za-z0-9_]/g, '_') + '_' + time() + '_' + job_seq;
			let st_path = JOBS_DIR + '/' + job_id + '.json';
			let args_path = JOBS_DIR + '/' + job_id + '.args.json';
			let init_step = (op == 'apply') ? 'Запуск сборки и применения...'
				: (op == 'restart') ? 'Запуск перезапуска прокси...'
				: (op == 'stop') ? 'Остановка прокси...'
				: (op == 'restore') ? 'Восстановление прямого интернета...'
				: (op == 'test-dns') ? 'Запуск параллельной проверки DNS...'
				: (op == 'update-geo') ? 'Запуск обновления Geo-баз...'
				: (op == 'update-rulesets') ? 'Запуск обновления списков правил...'
				: (op == 'update-subs') ? 'Запуск обновления подписок...'
				: (op == 'update-all') ? 'Запуск комплексного обновления...'
				: (op == 'check-engine-updates') ? 'Проверка обновлений ядер...'
				: (op == 'core-profile') ? 'Запуск автонастройки ядра...'
				: 'Запуск сборки предпросмотра...';
			try { fs.writefile(args_path, sprintf('%J\n', params)); } catch (e) {}
			try {
				fs.writefile(st_path, sprintf('%J\n', {
					ok: true,
					job_id: job_id,
					op: op,
					state: 'running',
					pid: 0,
					stage: 'start',
					step: init_step,
					message: init_step,
					progress: 0,
					started_at: time(),
					updated_at: time()
				}));
			} catch (e) {}
			system(['sh', '-c', CLI + ' run-job ' + sh_quote(job_id) + ' ' + sh_quote(op) + ' ' + sh_quote(args_path) + ' >/dev/null 2>&1 &']);
			return { ok: true, job_id: job_id, op: op, state: 'running', stage: 'start', step: init_step, message: init_step, progress: 0 };
		}
	},

	getEngineInstallStatus: {
		call: function() {
			return run_cli('engine-install-status');
		}
	},

	checkEngineUpdates: {
		args: { engine: '', force: false },
		call: function(req) {
			let a = req.args || {};
			let eng = (type(a.engine) == 'string') ? trim(a.engine) : '';
			if (eng != '') {
				let eng_allowed = false;
				for (let i = 0; i < length(ENGINE_ALLOWLIST); i++) {
					if (ENGINE_ALLOWLIST[i] == eng) {
						eng_allowed = true;
						break;
					}
				}
				if (!eng_allowed)
					return { ok: false, error: 'invalid_engine' };
			}
			let force = (a.force == true || a.force == 1 || a.force == '1' || a.force == 'true');
			let cmd = 'check-engine-updates';
			if (eng != '')
				cmd += ' ' + sh_quote(eng);
			if (force)
				cmd += ' --force';
			return run_cli(cmd);
		}
	},

	testDnsLookup: {
		args: { domain: '', qtype: 'A', target: 'singbox' },
		call: function(req) {
			let a = req.args || {};
			let dom = (type(a.domain) == 'string') ? trim(a.domain) : '';
			if (dom == '' || length(dom) > 253 ||
				!match(dom, /^[A-Za-z0-9_]([A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?(\.[A-Za-z0-9_]([A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?)*\.?$/))
				return { ok: false, error: 'invalid_domain' };
			let qt = uc(trim('' + (a.qtype || 'A')));
			if (qt != 'A' && qt != 'AAAA' && qt != 'HTTPS' && qt != 'CNAME' && qt != 'TXT' && qt != 'MX')
				return { ok: false, error: 'invalid_qtype' };
			let tgt = lc(trim('' + (a.target || 'singbox')));
			if (tgt != 'singbox' && tgt != 'dnsmasq' && tgt != 'direct')
				return { ok: false, error: 'invalid_target' };
			return run_cli('test-dns-lookup ' + sh_quote(dom) + ' ' + sh_quote(qt) + ' ' + sh_quote(tgt));
		}
	},

	flushDnsCache: {
		args: { clear_fakeip: false },
		call: function(req) {
			let a = req.args || {};
			let clr = (a.clear_fakeip == true || a.clear_fakeip == 1 || a.clear_fakeip == '1' || a.clear_fakeip == 'true') ? '1' : '0';
			return run_cli('flush-dns-cache ' + clr);
		}
	},

	installEngine: {
		args: { engine: '' },
		call: function(req) {
			let a = req.args || {};
			let eng = (type(a.engine) == 'string') ? trim(a.engine) : '';
			let eng_allowed = false;
			for (let i = 0; i < length(ENGINE_ALLOWLIST); i++) {
				if (ENGINE_ALLOWLIST[i] == eng) {
					eng_allowed = true;
					break;
				}
			}
			if (!eng_allowed)
				return { ok: false, error: 'invalid_engine' };
			let cur = run_cli('engine-install-status');
			if (type(cur) == 'object' && cur.state == 'running')
				return { ok: true, state: 'running', already_running: true, target: cur.target || eng, step: cur.step || '' };
			let st_path = '/tmp/truba_proxy/engine_install.json';
			try { fs.mkdir('/tmp/truba_proxy'); } catch (e) {}
			try {
				fs.writefile(st_path, sprintf('%J\n', {
					ok: true,
					state: 'running',
					target: eng,
					pid: 0,
					step: 'Запуск установки ' + eng + '...',
					started_at: time(),
					updated_at: time()
				}));
			} catch (e) {}
			system(['sh', '-c', CLI + ' install-engine ' + sh_quote(eng) + ' >/dev/null 2>&1 &']);
			return { ok: true, state: 'running', target: eng, step: 'Запуск установки ' + eng + '...' };
		}
	}
};

return { 'luci.truba_proxy': methods };
