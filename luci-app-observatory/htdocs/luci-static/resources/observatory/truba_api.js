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

var callGenerateWarpRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'generateWarp'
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

function uploadGeoFile(file, kind, storage) {
	if (!file)
		return Promise.reject(new Error('Файл не выбран'));
	var fileName = String(file.name || 'geosite.dat').replace(/[^a-zA-Z0-9._-]/g, '_');
	var geoKind = String(kind || 'auto');
	var geoStorage = String(storage || 'tmp');
	var qs = 'name=' + encodeURIComponent(fileName) +
		'&kind=' + encodeURIComponent(geoKind) +
		'&storage=' + encodeURIComponent(geoStorage);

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
	previewConfig: callPreviewConfigRpc,
	parseUri: callParseUriRpc,
	checkConflicts: callCheckConflictsRpc,
	getRulesetCatalog: callGetRulesetCatalogRpc,
	inspectGeoAsset: callInspectGeoAssetRpc,
	exportBackup: callExportBackupRpc,
	saveGlobal: callSaveGlobalRpc,
	saveSubscription: callSaveSubscriptionRpc,
	deleteSubscription: callDeleteSubscriptionRpc,
	refreshSubscription: callRefreshSubscriptionRpc,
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
	applyConfig: callApplyConfigRpc,
	restoreNativeInternet: callRestoreNativeInternetRpc,
	stopConflictingService: callStopConflictingServiceRpc,
	generateWarp: callGenerateWarpRpc,
	installEngine: callInstallEngineRpc,
	getEngineInstallStatus: callGetEngineInstallStatusRpc,
	uploadGeoFile: uploadGeoFile
});
