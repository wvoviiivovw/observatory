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

var callSearchGeoAssetRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'searchGeoAsset',
	params: ['path', 'kind', 'query', 'mode', 'case_sensitive', 'limit']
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

var callPurgeGeoAssetFileRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'purgeGeoAssetFile',
	params: ['id']
});

var callGetRulesetStatusesRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'getRulesetStatuses'
});

var callResetDefaultGeofilesRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'resetDefaultGeofiles',
	params: ['provider']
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

var callGetPanelLogsRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'getPanelLogs',
	params: ['limit', 'include_engine']
});

var callClearPanelLogsRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'clearPanelLogs'
});

var callGetScheduleStatusRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'getScheduleStatus'
});

var callSaveScheduleRuleRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'saveScheduleRule',
	params: ['schedule_rule']
});

var callDeleteScheduleRuleRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'deleteScheduleRule',
	params: ['id']
});

var callSyncSchedulesRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'syncSchedules',
	params: ['force']
});

var callRunDiagnosticsRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'runDiagnostics',
	params: ['live_probes']
});

var callCheckEngineUpdatesRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'checkEngineUpdates',
	params: ['engine', 'force']
});

var callTestDnsLookupRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'testDnsLookup',
	params: ['domain', 'qtype', 'target']
});

var callFlushDnsCacheRpc = rpc.declare({
	object: 'luci.truba_proxy',
	method: 'flushDnsCache',
	params: ['clear_fakeip']
});

var _detectCache = null;
var _detectPromise = null;
var _lastStatus = null;
var _detectFailedAt = 0;
var _lastDetectError = null;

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
	if (!force && _detectCache !== null) {
		// Never cache a transient rpcd/ACL failure for the whole page session.
		if (_detectCache === true || Date.now() - _detectFailedAt < 5000)
			return Promise.resolve(_detectCache);
	}
	if (!force && _detectPromise)
		return _detectPromise;

	_detectPromise = callGetStatusRpc().then(function(res) {
		_detectPromise = null;
		if (res && typeof res === 'object' && res.ok === true) {
			_detectCache = true;
			_detectFailedAt = 0;
			_lastDetectError = null;
			_lastStatus = res;
			return true;
		}
		_detectCache = false;
		_detectFailedAt = Date.now();
		_lastDetectError = (res && (res.detail || res.error || res.message)) || 'getStatus вернул ok != true';
		return false;
	}).catch(function(err) {
		_detectPromise = null;
		_detectCache = false;
		_detectFailedAt = Date.now();
		_lastDetectError = (err && (err.message || String(err))) || 'RPC request failed';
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

function searchGeoAsset(path, kind, query, mode, caseSensitive, limit) {
	var searchPath = String(path || '');
	var searchKind = String(kind || 'auto');
	var searchQuery = String(query || '').trim();
	var searchMode = (mode === 'exact' || mode === 'regex' || mode === 'match') ? mode : 'substring';
	var searchCase = !!caseSensitive;
	var searchLimit = Number(limit) || 200;
	if (searchLimit < 1) searchLimit = 1;
	if (searchLimit > 500) searchLimit = 500;
	return callSearchGeoAssetRpc(searchPath, searchKind, searchQuery, searchMode, searchCase, searchLimit).catch(function() {
		var qs = 'path=' + encodeURIComponent(searchPath) +
			'&kind=' + encodeURIComponent(searchKind) +
			'&q=' + encodeURIComponent(searchQuery) +
			'&mode=' + encodeURIComponent(searchMode) +
			'&case=' + (searchCase ? '1' : '0') +
			'&limit=' + encodeURIComponent(searchLimit);
		var headers = { 'Accept': 'application/json' };
		var sid = getSessionId();
		if (sid) headers['X-Session-Id'] = sid;
		return fetch(getDaemonBaseUrl() + '/api/proxy/geo/search?' + qs, {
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

function normalizeJobProgress(raw, fallbackOp) {
	var obj = (raw && typeof raw === 'object') ? raw : {};
	var msg = String(obj.message || obj.step || '').trim();
	var stage = String(obj.stage || obj.op || fallbackOp || '').trim();
	var progress = (obj.progress != null && isFinite(Number(obj.progress))) ? Number(obj.progress) : 0;
	return Object.assign({}, obj, {
		stage: stage,
		message: msg,
		step: msg,
		progress: progress
	});
}

function runAsyncJob(op, params, fallbackFn, opts) {
	opts = opts || {};
	var onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
	var pollIntervalMs = Number(opts.pollIntervalMs) || 600;
	var maxWaitMs = Number(opts.timeoutMs) || 300000;
	var startedAt = Date.now();
	var opName = String(op || '');

	return callStartJobRpc(opName, params || {}).then(function(startRes) {
		if (!startRes || startRes.ok !== true || !startRes.job_id) {
			var errMsg = (startRes && startRes.error) ? String(startRes.error) : 'startJob_failed';
			if (opts.altOp && errMsg === 'invalid_job_op') {
				var nextOpts = Object.assign({}, opts, { altOp: '' });
				return runAsyncJob(opts.altOp, params, fallbackFn, nextOpts);
			}
			if (typeof fallbackFn === 'function' && (errMsg === 'invalid_job_op' || errMsg === 'startJob_failed'))
				return fallbackFn();
			throw new Error(errMsg);
		}
		var jobId = String(startRes.job_id);
		var initProg = normalizeJobProgress(startRes, opName);
		if (onProgress && initProg.message) {
			try { onProgress(initProg); } catch (_) {}
		}
		var consecutiveErrors = 0;
		var lastSig = initProg.stage + '|' + initProg.message + '|' + initProg.progress;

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
					var prog = normalizeJobProgress(st, opName);
					var sig = prog.stage + '|' + prog.message + '|' + prog.progress;
					if (onProgress && prog.message && sig !== lastSig) {
						lastSig = sig;
						try { onProgress(prog); } catch (_) {}
					}
					if (st.state === 'done') {
						resolve(st.result !== undefined ? st.result : { ok: true });
						return;
					}
					if (st.state === 'error' || st.ok === false) {
						var errMsg = String(st.error || st.detail || st.message || st.step || 'Фоновая задача завершилась с ошибкой');
						var errDetail = String(st.detail || '').trim();
						if (errDetail && st.error && errDetail !== String(st.error))
							errMsg = String(st.error) + ' — ' + errDetail;
						else if (errDetail && !st.error)
							errMsg = errDetail;
						var errObj = new Error(errMsg);
						errObj.detail = errDetail;
						if (st.error) errObj.error = String(st.error);
						if (st.result) errObj.result = st.result;
						errObj.jobStatus = st;
						reject(errObj);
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
		if (opts.altOp && isMethodMissingErr(err)) {
			var nextOpts = Object.assign({}, opts, { altOp: '' });
			return runAsyncJob(opts.altOp, params, fallbackFn, nextOpts);
		}
		if (typeof fallbackFn === 'function' && isMethodMissingErr(err))
			return fallbackFn();
		throw err;
	});
}

function getTrackedActionDefaults(op) {
	var norm = String(op || '').toLowerCase();
	if (norm === 'apply') {
		return {
			altOp: '',
			initialMessage: 'Компиляция конфига...',
			fallbackFn: callApplyConfigRpc
		};
	}
	if (norm === 'stop' || norm === 'stop-proxy') {
		return {
			altOp: norm === 'stop' ? 'stop-proxy' : 'stop',
			initialMessage: 'Остановка прокси...',
			fallbackFn: callStopProxyRpc
		};
	}
	if (norm === 'restore' || norm === 'restore-native') {
		return {
			altOp: norm === 'restore' ? 'restore-native' : 'restore',
			initialMessage: 'Восстановление прямого WAN...',
			fallbackFn: callRestoreNativeInternetRpc
		};
	}
	if (norm === 'restart' || norm === 'restart-proxy' || norm === 'restart_service') {
		return {
			altOp: norm === 'restart' ? 'restart-proxy' : '',
			initialMessage: 'Перезапуск ядра...',
			fallbackFn: callApplyConfigRpc
		};
	}
	return { altOp: '', initialMessage: 'Выполнение...', fallbackFn: null };
}

function runTrackedAction(op, opts) {
	opts = opts || {};
	var def = getTrackedActionDefaults(op);
	var fallbackFn = (typeof opts.fallbackFn === 'function') ? opts.fallbackFn : def.fallbackFn;
	var initMsg = String(opts.initialMessage || def.initialMessage || '').trim();
	var mergedOpts = Object.assign({}, opts, {
		altOp: opts.altOp !== undefined ? opts.altOp : def.altOp
	});
	if (typeof mergedOpts.onProgress === 'function' && initMsg) {
		try {
			mergedOpts.onProgress(normalizeJobProgress({
				stage: String(op || ''),
				message: initMsg,
				step: initMsg,
				progress: 0
			}, op));
		} catch (_) {}
	}
	return runAsyncJob(op, opts.params || {}, fallbackFn, mergedOpts);
}

function isBuiltinClientOutbound(ob) {
	if (!ob) return false;
	var id = String(ob.id || ob['.name'] || ob.tag || '').toLowerCase();
	var type = String(ob.type || '').toLowerCase();
	return id === 'direct' || id === 'blocked' || id === 'block' ||
		type === 'direct' || type === 'block' || type === 'blackhole';
}

function buildClientPolicyChoices(outbounds) {
	var opts = [
		{ value: 'default', label: 'По секциям (Общие правила)' }
	];
	(Array.isArray(outbounds) ? outbounds : []).forEach(function(ob) {
		if (!ob || isBuiltinClientOutbound(ob)) return;
		var oid = String(ob.id || ob['.name'] || ob.tag || '').trim();
		if (!oid) return;
		var name = String(ob.name || ob.tag || oid).trim();
		var type = String(ob.type || 'proxy').trim();
		var disabledSuffix = ob.enabled === '0' ? ' · выкл' : '';
		opts.push({
			value: 'outbound:' + oid,
			label: name + ' (' + type + ')' + disabledSuffix
		});
	});
	opts.push({ value: 'direct', label: 'Direct (Напрямую)' });
	opts.push({ value: 'block', label: 'Блок (Запретить)' });
	return opts;
}

function encodeClientPolicyValue(pol) {
	if (!pol || !pol.mode || pol.mode === 'default')
		return 'default';
	if (pol.mode === 'outbound' && pol.outbound_ref)
		return 'outbound:' + String(pol.outbound_ref);
	if (pol.mode === 'direct')
		return 'direct';
	if (pol.mode === 'block')
		return 'block';
	if (pol.mode === 'section' && pol.section_id)
		return 'legacy_section:' + String(pol.section_id);
	return 'default';
}

function decodeClientPolicyValue(val) {
	var s = String(val || 'default');
	if (s.indexOf('outbound:') === 0)
		return { mode: 'outbound', outbound_ref: s.slice(9) };
	if (s === 'direct' || s === 'block')
		return { mode: s, outbound_ref: '' };
	if (s.indexOf('legacy_section:') === 0)
		return { mode: 'section', section_id: s.slice(15), outbound_ref: '' };
	return { mode: 'default', outbound_ref: '' };
}

function describeClientPolicy(pol, outbounds) {
	if (!pol || !pol.mode || pol.mode === 'default')
		return { tagClass: 'muted', label: 'По секциям' };
	if (pol.mode === 'direct')
		return { tagClass: 'direct', label: 'Direct (Напрямую)' };
	if (pol.mode === 'block')
		return { tagClass: 'block', label: 'Блок (Запретить)' };
	if (pol.mode === 'outbound') {
		var ref = String(pol.outbound_ref || '');
		var matched = null;
		(Array.isArray(outbounds) ? outbounds : []).forEach(function(ob) {
			if (matched || !ob) return;
			var oid = String(ob.id || ob['.name'] || ob.tag || '');
			if (oid === ref) matched = ob;
		});
		var obLabel = matched
			? (String(matched.name || matched.tag || ref) + (matched.type ? ' (' + matched.type + ')' : ''))
			: (ref || 'Outbound');
		return { tagClass: 'balancer', label: obLabel };
	}
	if (pol.mode === 'section')
		return { tagClass: 'warn', label: 'Секция (устар.): ' + (pol.section_id || '—') };
	return { tagClass: 'muted', label: String(pol.mode) };
}

return baseclass.extend({
	detectAvailable: detectAvailable,
	isAvailableCached: function() { return _detectCache === true; },
	getLastStatus: function() { return _lastStatus; },
	getLastDetectError: function() { return _lastDetectError; },
	getStatus: function() {
		return callGetStatusRpc().then(function(res) {
			if (res && typeof res === 'object' && res.ok === true) {
				_detectCache = true;
				_detectFailedAt = 0;
				_lastDetectError = null;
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
		return runTrackedAction('apply', opts);
	},
	restoreNativeInternet: function(opts) {
		return runTrackedAction('restore', opts);
	},
	restartProxy: function(opts) {
		return runTrackedAction('restart', opts);
	},
	stopConflictingService: callStopConflictingServiceRpc,
	installEngine: callInstallEngineRpc,
	getEngineInstallStatus: callGetEngineInstallStatusRpc,
	startJob: callStartJobRpc,
	getJobStatus: callGetJobStatusRpc,
	runTrackedAction: runTrackedAction,
	getPanelLogs: function(limit, includeEngine) {
		return callGetPanelLogsRpc(
			Number(limit) || 200,
			includeEngine === undefined ? true : !!includeEngine
		);
	},
	clearPanelLogs: callClearPanelLogsRpc,
	previewGeoTag: function(path, kind, tag, limit) {
		return previewGeoTag(path, kind, tag, Number(limit) || 200);
	},
	searchGeoAsset: function(path, kind, query, mode, caseSensitive, limit) {
		return searchGeoAsset(path, kind, query, mode, !!caseSensitive, Number(limit) || 200);
	},
	previewRuleset: function(id, kind, limit, query) {
		return callPreviewRulesetRpc(
			String(id || ''),
			kind === 'custom' ? 'custom' : 'catalog',
			Number(limit) || 300,
			String(query || '')
		);
	},
	getRulesetStatuses: callGetRulesetStatusesRpc,
	updateGeoAsset: function(id, opts) {
		var aid = id || '';
		return runAsyncJob('update-geo', { id: aid }, function() { return callUpdateGeoAssetRpc(aid); }, opts);
	},
	purgeGeoAssetFile: function(id) {
		return callPurgeGeoAssetFileRpc(String(id || ''));
	},
	updateRulesets: function(id, opts) {
		var rid = id || '';
		return runAsyncJob('update-rulesets', { id: rid }, function() { return callUpdateRulesetsRpc(rid); }, opts);
	},
	updateAll: function(opts, jobOpts) {
		var flags = opts || {};
		var params = {
			geo: (flags.geo === false || flags.geo === '0' || flags.geo === 0) ? '0' : '1',
			rulesets: (flags.rulesets === false || flags.rulesets === '0' || flags.rulesets === 0) ? '0' : '1',
			subs: (flags.subs === false || flags.subs === '0' || flags.subs === 0) ? '0' : '1',
			force: (flags.force === true || flags.force === '1' || flags.force === 1) ? '1' : '0'
		};
		return runAsyncJob('update-all', params, function() {
			var out = { ok: true, results: {} };
			var chain = Promise.resolve();
			if (params.geo === '1') {
				chain = chain.then(function() {
					return runAsyncJob('update-geo', { id: '' }, function() { return callUpdateGeoAssetRpc(''); }, jobOpts).then(function(r) {
						out.results.geo = r;
						if (!r || r.ok === false) out.ok = false;
					});
				});
			}
			if (params.rulesets === '1') {
				chain = chain.then(function() {
					return runAsyncJob('update-rulesets', { id: '' }, function() { return callUpdateRulesetsRpc(''); }, jobOpts).then(function(r) {
						out.results.rulesets = r;
						if (!r || r.ok === false) out.ok = false;
					});
				});
			}
			if (params.subs === '1') {
				chain = chain.then(function() {
					return runAsyncJob('update-subs', { id: '' }, function() { return callRefreshSubscriptionRpc(''); }, jobOpts).then(function(r) {
						out.results.subs = r;
						if (!r || r.ok === false) out.ok = false;
					});
				});
			}
			return chain.then(function() { return out; });
		}, jobOpts);
	},
	resetDefaultGeofiles: function(provider) {
		return (provider != null && provider !== '')
			? callResetDefaultGeofilesRpc(String(provider))
			: callResetDefaultGeofilesRpc();
	},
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
	stopProxy: function(opts) {
		return runTrackedAction('stop-proxy', opts);
	},
	getSystemInterfaces: callGetSystemInterfacesRpc,
	getScheduleStatus: callGetScheduleStatusRpc,
	saveScheduleRule: function(scheduleRule) {
		return callSaveScheduleRuleRpc(scheduleRule || {});
	},
	deleteScheduleRule: function(id) {
		return callDeleteScheduleRuleRpc(String(id || ''));
	},
	syncSchedules: function(force) {
		return callSyncSchedulesRpc(!!force);
	},
	runDiagnostics: function(liveProbes) {
		var live = (liveProbes !== false);
		return runAsyncJob('diagnostics', { live_probes: live }, function() {
			return callRunDiagnosticsRpc(live);
		}, { pollIntervalMs: 400, timeoutMs: 120000 });
	},
	checkEngineUpdates: function(engine, force, opts) {
		var eng = String(engine || '');
		var forceFlag = !!force;
		return runAsyncJob('check-engine-updates', { engine: eng, force: forceFlag }, function() {
			return callCheckEngineUpdatesRpc(eng, forceFlag);
		}, opts);
	},
	testDnsLookup: function(domain, qtype, target) {
		return callTestDnsLookupRpc(
			String(domain || ''),
			String(qtype || 'A'),
			String(target || 'singbox')
		);
	},
	flushDnsCache: function(clearFakeip) {
		return callFlushDnsCacheRpc(!!clearFakeip);
	},
	exportOutbounds: callExportOutboundsRpc,
	importOutbounds: function(payload) {
		var str = (typeof payload === 'string') ? payload : JSON.stringify(payload || {});
		return callImportOutboundsRpc(str);
	},
	uploadGeoFile: uploadGeoFile,
	isBuiltinClientOutbound: isBuiltinClientOutbound,
	buildClientPolicyChoices: buildClientPolicyChoices,
	encodeClientPolicyValue: encodeClientPolicyValue,
	decodeClientPolicyValue: decodeClientPolicyValue,
	describeClientPolicy: describeClientPolicy
});
