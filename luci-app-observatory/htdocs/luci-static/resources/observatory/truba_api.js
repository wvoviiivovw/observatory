'use strict';
'require baseclass';
'require rpc';
'require observatory.api as api';

var callGetStatusRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'getStatus'
});

var callGetConfigRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'getConfig'
});

var callPreviewConfigRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'previewConfig'
});

var callParseUriRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'parseUri',
	params: ['raw']
});

var callCheckConflictsRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'checkConflicts'
});

var callGetRulesetCatalogRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'getRulesetCatalog'
});

var callInspectGeoAssetRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'inspectGeoAsset',
	params: ['path', 'kind']
});

var callExportBackupRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'exportBackup'
});

var callSaveGlobalRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'saveGlobal',
	params: ['settings']
});

var callSaveSubscriptionRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'saveSubscription',
	params: ['sub']
});

var callDeleteSubscriptionRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'deleteSubscription',
	params: ['id']
});

var callRefreshSubscriptionRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'refreshSubscription',
	params: ['id']
});

var callSaveOutboundRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'saveOutbound',
	params: ['outbound']
});

var callDeleteOutboundRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'deleteOutbound',
	params: ['id']
});

var callSaveSectionRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'saveSection',
	params: ['section']
});

var callDeleteSectionRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'deleteSection',
	params: ['id']
});

var callSavePortRuleRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'savePortRule',
	params: ['rule']
});

var callDeletePortRuleRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'deletePortRule',
	params: ['id']
});

var callSaveClientPolicyRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'saveClientPolicy',
	params: ['policy']
});

var callDeleteClientPolicyRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'deleteClientPolicy',
	params: ['id']
});

var callSaveCustomRulesetRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'saveCustomRuleset',
	params: ['ruleset']
});

var callDeleteCustomRulesetRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'deleteCustomRuleset',
	params: ['id']
});

var callSaveGeoAssetRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'saveGeoAsset',
	params: ['asset']
});

var callDeleteGeoAssetRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'deleteGeoAsset',
	params: ['id']
});

var callQuickAddDomainRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'quickAddDomain',
	params: ['domain', 'target_type', 'section_id']
});

var callImportBackupRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'importBackup',
	params: ['payload']
});

var callApplyConfigRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'applyConfig'
});

var callRestoreNativeInternetRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'restoreNativeInternet'
});

var callStopConflictingServiceRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'stopConflictingService',
	params: ['service']
});

var callUpdateRulesetsRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'updateRulesets',
	params: ['id']
});

var callInstallEngineRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'installEngine',
	params: ['engine']
});

var callGetEngineInstallStatusRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'getEngineInstallStatus'
});

var callStartJobRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'startJob',
	params: ['op', 'params']
});

var callGetJobStatusRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'getJobStatus',
	params: ['job_id']
});

var callPreviewGeoTagRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'previewGeoTag',
	params: ['path', 'kind', 'tag', 'limit']
});

var callPreviewRulesetRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'previewRuleset',
	params: ['id', 'kind', 'limit', 'query']
});

var callUpdateGeoAssetRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'updateGeoAsset',
	params: ['id']
});

var callResetDefaultGeofilesRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'resetDefaultGeofiles'
});

var callReorderSectionsRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'reorderSections',
	params: ['order']
});

var callTestOutboundRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'testOutbound',
	params: ['id', 'mode']
});

var callTestRouteRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'testRoute',
	params: ['target', 'port', 'network', 'source_ip', 'protocol']
});

var callExportOutboundsRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'exportOutbounds'
});

var callImportOutboundsRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'importOutbounds',
	params: ['payload']
});

var callTestDnsServersRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'testDnsServers',
	params: ['protocol', 'servers']
});

var callStopProxyRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'stopProxy'
});

var callGetSystemInterfacesRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'getSystemInterfaces'
});

var _detectCache = null;
var _detectPromise = null;
var _lastStatus = null;

function getSessionId() {
	try {
		if (rpc && typeof rpc.getSessionID === 'function') {
			var s = rpc.getSessionID();
			if (s && s !== '00000000000000000000000000000000') return s;
		}
	} catch (_) {}
	if (typeof window !== 'undefined' && window.L && L.env && L.env.sessionid && L.env.sessionid !== '00000000000000000000000000000000')
		return L.env.sessionid;
	if (typeof document !== 'undefined' && document.cookie) {
		var m = document.cookie.match(/(?:^|; )sysauth(?:_https|_http)?=([^;]*)/);
		if (m && m[1] && m[1] !== '00000000000000000000000000000000')
			return decodeURIComponent(m[1]);
	}
	return '';
}

function getDaemonBaseUrl() {
	if (api && typeof api.getDaemonBaseUrl === 'function')
		return api.getDaemonBaseUrl();
	var dState = (api && typeof api.getDaemonState === 'function') ? api.getDaemonState() : null;
	var port = (dState && dState.port) ? dState.port : 9095;
	var host = (typeof window !== 'undefined' && window.location && window.location.hostname)
		? String(window.location.hostname)
		: '192.168.1.1';
	if (host.indexOf(':') >= 0 && host.charAt(0) !== '[')
		host = '[' + host + ']';
	return 'http://' + host + ':' + port;
}

function detectAvailable(force) {
	if (!force && _detectCache !== null)
		return Promise.resolve(_detectCache);
	if (!force && _detectPromise)
		return _detectPromise;

	_detectPromise = callGetStatusRpc().then(function(res) {
		_detectPromise = null;
		if (res && typeof res === 'object' && res.ok === true) {
			_detectCache = true;
			_lastStatus = res;
			return true;
		}
		_detectCache = false;
		return false;
	}).catch(function() {
		_detectPromise = null;
		_detectCache = false;
		return false;
	});
	return _detectPromise;
}

function previewGeoTag(path, kind, tag, limit) {
	var previewPath = String(path || '');
	var previewKind = String(kind || 'auto');
	var previewTag = String(tag || '');
	var previewLimit = limit || 200;
	return callPreviewGeoTagRpc(previewPath, previewKind, previewTag, previewLimit).catch(function() {
		var qs = 'path=' + encodeURIComponent(previewPath) +
			'&kind=' + encodeURIComponent(previewKind) +
			'&tag=' + encodeURIComponent(previewTag) +
			'&limit=' + encodeURIComponent(previewLimit);
		var headers = { 'Accept': 'application/json' };
		var sid = getSessionId();
		if (sid) headers['X-Session-Id'] = sid;
		return fetch(getDaemonBaseUrl() + '/api/proxy/geo/preview?' + qs, {
			method: 'GET',
			mode: 'cors',
			credentials: 'include',
			headers: headers
		}).then(function(resp) {
			return resp.json().catch(function() { return null; }).then(function(data) {
				if (!resp.ok || !data || data.ok === false)
					throw new Error((data && data.error) || ('HTTP ' + resp.status));
				return data;
			});
		});
	});
}

function uploadGeoFile(file, kind, storage, customDir) {
	if (!file)
		return Promise.reject(new Error('Файл не выбран'));
	var fileName = String(file.name || 'geosite.dat').replace(/[^a-zA-Z0-9._-]/g, '_');
	var geoKind = String(kind || 'auto');
	var geoStorage = String(storage || 'flash');
	var qs = 'name=' + encodeURIComponent(fileName) +
		'&kind=' + encodeURIComponent(geoKind) +
		'&storage=' + encodeURIComponent(geoStorage);
	if (geoStorage === 'custom' && customDir)
		qs += '&dir=' + encodeURIComponent(String(customDir));

	var headers = {
		'Accept': 'application/json',
		'Content-Type': 'application/octet-stream'
	};
	var sid = getSessionId();
	if (sid) headers['X-Session-Id'] = sid;

	var isHttps = (typeof window !== 'undefined' && window.location && window.location.protocol === 'https:');
	var directUrl = getDaemonBaseUrl() + '/api/proxy/geo/upload?' + qs;
	var cgiUrl = '/cgi-bin/observatory_api?ep=proxy_geo_upload&' + qs;

	function postTo(url, mode, creds) {
		return fetch(url, {
			method: 'POST',
			mode: mode,
			credentials: creds,
			headers: headers,
			body: file
		}).then(function(resp) {
			return resp.json().catch(function() { return null; }).then(function(data) {
				if (!resp.ok || !data || data.ok === false) {
					var msg = (data && data.error) ? String(data.error) : ('HTTP ' + resp.status);
					throw new Error(msg);
				}
				return data;
			});
		});
	}

	if (isHttps)
		return postTo(cgiUrl, 'same-origin', 'same-origin');

	return postTo(directUrl, 'cors', 'include').catch(function() {
		return postTo(cgiUrl, 'same-origin', 'same-origin');
	});
}

function isMethodMissingErr(err) {
	var msg = String((err && err.message) || err || '').toLowerCase();
	return msg.indexOf('method not found') >= 0 || msg.indexOf('not found') >= 0 ||
		msg.indexOf('-32601') >= 0 || msg.indexOf('invalid_job_op') >= 0 ||
		msg.indexOf('access denied') >= 0;
}

function runAsyncJob(op, params, fallbackFn, opts) {
	opts = opts || {};
	var onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
	var pollIntervalMs = Number(opts.pollIntervalMs) || 600;
	var maxWaitMs = Number(opts.timeoutMs) || 300000;
	var startedAt = Date.now();

	return callStartJobRpc(String(op || ''), params || {}).then(function(startRes) {
		if (!startRes || startRes.ok !== true || !startRes.job_id) {
			var errMsg = (startRes && startRes.error) ? String(startRes.error) : 'startJob_failed';
			if (typeof fallbackFn === 'function' && (errMsg === 'invalid_job_op' || errMsg === 'startJob_failed'))
				return fallbackFn();
			throw new Error(errMsg);
		}
		var jobId = String(startRes.job_id);
		if (onProgress) {
			try { onProgress(startRes); } catch (_) {}
		}
		var consecutiveErrors = 0;
		var lastStep = String(startRes.step || '');

		return new Promise(function(resolve, reject) {
			function scheduleNext() {
				setTimeout(pollOnce, pollIntervalMs);
			}
			function pollOnce() {
				if ((Date.now() - startedAt) > maxWaitMs) {
					reject(new Error('Превышено время ожидания задачи (' + Math.round(maxWaitMs / 1000) + ' с)'));
					return;
				}
				callGetJobStatusRpc(jobId).then(function(st) {
					consecutiveErrors = 0;
					if (!st || typeof st !== 'object') {
						scheduleNext();
						return;
					}
					if (onProgress && st.step && String(st.step) !== lastStep) {
						lastStep = String(st.step);
						try { onProgress(st); } catch (_) {}
					}
					if (st.state === 'done') {
						resolve(st.result !== undefined ? st.result : { ok: true });
						return;
					}
					if (st.state === 'error' || st.ok === false) {
						reject(new Error(st.error || st.step || 'Фоновая задача завершилась с ошибкой'));
						return;
					}
					scheduleNext();
				}).catch(function(err) {
					consecutiveErrors++;
					// Tolerate brief transient XHR/network blips during sing-box/nft/dnsmasq reload
					if (consecutiveErrors <= 6) {
						scheduleNext();
						return;
					}
					reject(err || new Error('Ошибка опроса статуса задачи'));
				});
			}
			scheduleNext();
		});
	}).catch(function(err) {
		if (typeof fallbackFn === 'function' && isMethodMissingErr(err))
			return fallbackFn();
		throw err;
	});
}

return baseclass.extend({
	detectAvailable: detectAvailable,
	isAvailableCached: function() { return _detectCache === true; },
	getLastStatus: function() { return _lastStatus; },
	getStatus: function() {
		return callGetStatusRpc().then(function(res) {
			if (res && typeof res === 'object' && res.ok === true) {
				_detectCache = true;
				_lastStatus = res;
			}
			return res;
		});
	},
	getConfig: callGetConfigRpc,
	previewConfig: function(opts) {
		return runAsyncJob('preview', {}, function() { return callPreviewConfigRpc(); }, opts);
	},
	parseUri: callParseUriRpc,
	checkConflicts: callCheckConflictsRpc,
	getRulesetCatalog: callGetRulesetCatalogRpc,
	inspectGeoAsset: callInspectGeoAssetRpc,
	exportBackup: callExportBackupRpc,
	saveGlobal: callSaveGlobalRpc,
	saveSubscription: callSaveSubscriptionRpc,
	deleteSubscription: callDeleteSubscriptionRpc,
	refreshSubscription: function(id, opts) {
		var sid = id || '';
		return runAsyncJob('update-subs', { id: sid }, function() { return callRefreshSubscriptionRpc(sid); }, opts);
	},
	saveOutbound: callSaveOutboundRpc,
	deleteOutbound: callDeleteOutboundRpc,
	saveSection: callSaveSectionRpc,
	deleteSection: callDeleteSectionRpc,
	savePortRule: callSavePortRuleRpc,
	deletePortRule: callDeletePortRuleRpc,
	saveClientPolicy: callSaveClientPolicyRpc,
	deleteClientPolicy: callDeleteClientPolicyRpc,
	saveCustomRuleset: callSaveCustomRulesetRpc,
	deleteCustomRuleset: callDeleteCustomRulesetRpc,
	saveGeoAsset: callSaveGeoAssetRpc,
	deleteGeoAsset: callDeleteGeoAssetRpc,
	quickAddDomain: callQuickAddDomainRpc,
	importBackup: callImportBackupRpc,
	applyConfig: function(opts) {
		return runAsyncJob('apply', {}, function() { return callApplyConfigRpc(); }, opts);
	},
	restoreNativeInternet: callRestoreNativeInternetRpc,
	stopConflictingService: callStopConflictingServiceRpc,
	installEngine: callInstallEngineRpc,
	getEngineInstallStatus: callGetEngineInstallStatusRpc,
	startJob: callStartJobRpc,
	getJobStatus: callGetJobStatusRpc,
	previewGeoTag: function(path, kind, tag, limit) {
		return previewGeoTag(path, kind, tag, Number(limit) || 200);
	},
	previewRuleset: function(id, kind, limit, query) {
		return callPreviewRulesetRpc(
			String(id || ''),
			kind === 'custom' ? 'custom' : 'catalog',
			Number(limit) || 300,
			String(query || '')
		);
	},
	updateGeoAsset: function(id, opts) {
		var aid = id || '';
		return runAsyncJob('update-geo', { id: aid }, function() { return callUpdateGeoAssetRpc(aid); }, opts);
	},
	updateRulesets: function(id, opts) {
		var rid = id || '';
		return runAsyncJob('update-rulesets', { id: rid }, function() { return callUpdateRulesetsRpc(rid); }, opts);
	},
	resetDefaultGeofiles: callResetDefaultGeofilesRpc,
	reorderSections: callReorderSectionsRpc,
	testOutbound: function(id, mode) { return callTestOutboundRpc(id, mode || 'tcp'); },
	testRoute: function(params) {
		var p = params || {};
		return callTestRouteRpc(
			String(p.target || ''),
			Number(p.port) || 443,
			String(p.network || 'tcp'),
			String(p.source_ip || ''),
			String(p.protocol || '')
		);
	},
	testDnsServers: function(protocol, servers, opts) {
		var proto = String(protocol || 'doh');
		var list = Array.isArray(servers) ? servers : [];
		return runAsyncJob('test-dns', { protocol: proto, servers: list }, function() {
			return callTestDnsServersRpc(proto, list);
		}, opts);
	},
	stopProxy: callStopProxyRpc,
	getSystemInterfaces: callGetSystemInterfacesRpc,
	exportOutbounds: callExportOutboundsRpc,
	importOutbounds: function(payload) {
		var str = (typeof payload === 'string') ? payload : JSON.stringify(payload || {});
		return callImportOutboundsRpc(str);
	},
	uploadGeoFile: uploadGeoFile
});
