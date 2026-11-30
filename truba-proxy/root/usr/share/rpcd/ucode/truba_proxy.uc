'use strict';

import * as fs from 'fs';
import { run_cmd, sh_quote } from 'truba_proxy.common';
import { parse_proxy_uri } from 'truba_proxy.uri_parser';

const CLI = '/usr/libexec/truba_proxy.uc';
const CATALOG_PATH = '/usr/share/truba-proxy/rulesets_catalog.json';
const CONFLICT_ALLOWLIST = ['podkop', 'homeproxy', 'openclash', 'nikki', 'passwall', 'tachyon'];

function run_cli(sub) {
	let out = run_cmd(CLI + ' ' + sub + ' 2>/dev/null');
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

const methods = {
	getStatus: {
		call: function() {
			return run_cli('status');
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
				return { ok: false, error: 'catalog_missing', rulesets: [] };
			let j = null;
			try { j = json(s); } catch (e) { j = null; }
			if (type(j) == 'array')
				return { ok: true, rulesets: j };
			if (type(j) == 'object') {
				j.ok = true;
				return j;
			}
			return { ok: false, error: 'catalog_invalid', rulesets: [] };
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
			let rc = system([init, 'stop']);
			return { ok: rc == 0, service: a.service, exit_code: rc };
		}
	}
};

return { 'luci.truba_proxy': methods };
