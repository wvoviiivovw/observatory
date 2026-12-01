'use strict';

import * as fs from 'fs';
import { run_cmd, sh_quote } from 'truba_proxy.common';
import { parse_proxy_uri } from 'truba_proxy.uri_parser';
import {
	get_full_config,
	save_global,
	save_subscription,
	delete_subscription,
	save_outbound,
	delete_outbound,
	save_section,
	delete_section,
	save_port_rule,
	delete_port_rule,
	save_client_policy,
	delete_client_policy,
	save_custom_ruleset,
	delete_custom_ruleset,
	save_geo_asset,
	delete_geo_asset,
	quick_add_domain,
	export_backup,
	import_backup
} from 'truba_proxy.config';

const CLI = '/usr/libexec/truba_proxy.uc';
const CATALOG_PATH = '/usr/share/truba-proxy/rulesets_catalog.json';
const CONFLICT_ALLOWLIST = ['podkop', 'homeproxy', 'openclash', 'nikki', 'passwall', 'tachyon', 'sing-box'];

function run_cli(args_str) {
	let out = run_cmd(CLI + ' ' + args_str + ' 2>/dev/null');
	if (!out)
		return { ok: false, error: 'cli_failed' };
	let j = null;
	try { j = json(trim(out)); } catch (e) { j = null; }
	if (type(j) != 'object')
		return { ok: false, error: 'cli_bad_output' };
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

	getConfig: {
		call: function() {
			return get_full_config();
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
				return { ok: false, error: 'catalog_missing', items: [], categories: [] };
			let j = null;
			try { j = json(s); } catch (e) { j = null; }
			if (type(j) == 'array')
				return { ok: true, items: j, rulesets: j };
			if (type(j) == 'object') {
				j.ok = true;
				return j;
			}
			return { ok: false, error: 'catalog_invalid', items: [], categories: [] };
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

	saveGeoAsset: {
		args: { asset: {} },
		call: function(req) {
			let a = req.args || {};
			let obj = type(a.asset) == 'object' ? a.asset : a;
			let r = save_geo_asset(obj);
			if (r.ok && obj.source_type == 'url' && obj.url && is_safe_id(r.id))
				r.download = run_cli('update-geo ' + sh_quote(r.id));
			return r;
		}
	},

	deleteGeoAsset: {
		args: { id: '' },
		call: function(req) {
			let a = req.args || {};
			return delete_geo_asset(a.id);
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

	getEngineInstallStatus: {
		call: function() {
			return run_cli('engine-install-status');
		}
	},

	installEngine: {
		args: { engine: '' },
		call: function(req) {
			let a = req.args || {};
			let eng = (type(a.engine) == 'string') ? trim(a.engine) : '';
			if (eng != 'sing-box' && eng != 'sing-box-extended' && eng != 'podkop-engine')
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
