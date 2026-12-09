'use strict';
'require baseclass';
'require rpc';

var callGetStatus = rpc.declare({
	object: 'luci.observatory',
	method: 'getStatus'
});

var callGetSnapshot = rpc.declare({
	object: 'luci.observatory',
	method: 'getSnapshot',
	params: ['include_dns', 'include_sockets', 'include_topology']
});

var callSetConfig = rpc.declare({
	object: 'luci.observatory',
	method: 'setConfig',
	params: [
		'enable_dns_log', 'enable_acct', 'poll_ms', 'history_path',
		'disable_flow_offloading', 'clash_api_url', 'clash_secret',
		'alerts_enabled', 'alert_syslog', 'alert_webhook_url',
		'alert_wan_down', 'alert_new_client', 'alert_doh_threshold',
		'alert_rtt_ms', 'alert_ct_pct', 'clear_clash_secret', 'clash_monitor_enabled'
	]
});

var callKillConnection = rpc.declare({
	object: 'luci.observatory',
	method: 'killConnection',
	params: ['proto', 'src', 'sport', 'dst', 'dport']
});

var callClearDnsCache = rpc.declare({
	object: 'luci.observatory',
	method: 'clearDnsCache'
});

var callGetHistoryRpc = rpc.declare({
	object: 'luci.observatory',
	method: 'getHistory',
	params: ['range']
});

var callClearHistory = rpc.declare({
	object: 'luci.observatory',
	method: 'clearHistory'
});

var callGetFastStats = rpc.declare({
	object: 'luci.observatory',
	method: 'getFastStats',
	params: ['include_ring']
});

var callGetProxyData = rpc.declare({
	object: 'luci.observatory',
	method: 'getProxyData'
});

var callSetProxyModeRpc = rpc.declare({
	object: 'luci.observatory',
	method: 'setProxyMode',
	params: ['mode']
});

var callSelectProxyNodeRpc = rpc.declare({
	object: 'luci.observatory',
	method: 'selectProxyNode',
	params: ['group', 'node']
});

var callTestProxyDelayRpc = rpc.declare({
	object: 'luci.observatory',
	method: 'testProxyDelay',
	params: ['name', 'url', 'timeout']
});

var callCloseProxyConnRpc = rpc.declare({
	object: 'luci.observatory',
	method: 'closeProxyConn',
	params: ['id']
});

var callGetProxyRulesRpc = rpc.declare({
	object: 'luci.observatory',
	method: 'getProxyRules'
});

var callTestProxyDomainRpc = rpc.declare({
	object: 'luci.observatory',
	method: 'testProxyDomain',
	params: ['target', 'qtype']
});

var callGetProxyProvidersRpc = rpc.declare({
	object: 'luci.observatory',
	method: 'getProxyProviders'
});

var callUpdateProxyProviderRpc = rpc.declare({
	object: 'luci.observatory',
	method: 'updateProxyProvider',
	params: ['kind', 'name']
});

var callProxyMaintenanceRpc = rpc.declare({
	object: 'luci.observatory',
	method: 'proxyMaintenance',
	params: ['action']
});

var callCloseProxyConnsRpc = rpc.declare({
	object: 'luci.observatory',
	method: 'closeProxyConns',
	params: ['ids']
});

var callGetProxyLogsRpc = rpc.declare({
	object: 'luci.observatory',
	method: 'getProxyLogs',
	params: ['level', 'limit']
});

var callRunOutageTriage = rpc.declare({
	object: 'luci.observatory',
	method: 'runOutageTriage',
	params: ['force']
});

var callGetIncidents = rpc.declare({
	object: 'luci.observatory',
	method: 'getIncidents',
	params: ['force']
});

var callGetSystemPackagesRpc = rpc.declare({
	object: 'luci.observatory',
	method: 'getSystemPackages'
});

var callInstallSystemPackagesRpc = rpc.declare({
	object: 'luci.observatory',
	method: 'installSystemPackages',
	params: ['packages', 'group', 'update_index']
});

var callRemoveSystemPackagesRpc = rpc.declare({
	object: 'luci.observatory',
	method: 'removeSystemPackages',
	params: ['packages']
});

var callGetFirewallDataRpc = rpc.declare({
	object: 'luci.observatory',
	method: 'getFirewallData'
});

var callToggleFirewallRuleRpc = rpc.declare({
	object: 'luci.observatory',
	method: 'toggleFirewallRule',
	params: ['id', 'enabled']
});

var callSaveFirewallZoneRpc = rpc.declare({
	object: 'luci.observatory',
	method: 'saveFirewallZone',
	params: ['id', 'input', 'output', 'forward', 'masq', 'mtu_fix', 'forward_to']
});

var callToggleFirewallForwardingRpc = rpc.declare({
	object: 'luci.observatory',
	method: 'toggleFirewallForwarding',
	params: ['src', 'dest', 'enabled']
});

// Direct C++ daemon (observatory_d on :9095, or same-origin /cgi-bin/observatory_api over HTTPS)
var daemonState = {
	port: 9095,
	backoffUntilMs: 0,
	backoffStepMs: 1000,
	cgiBackoffUntilMs: 0,
	cgiBackoffStepMs: 1000,
	active: false,
	wsOpen: false,
	mode: 'init',
	lastError: '',
	wsLastError: '',
	wsCloseCode: 0,
	authError: false
};

function setDaemonPort(port) {
	if (port === null || port === undefined || port === '') return false;
	var n = Number(port);
	if (isFinite(n) && Math.floor(n) === n && n >= 1 && n <= 65535) {
		daemonState.port = n;
		return true;
	}
	return false;
}

function resetDaemonBackoff() {
	daemonState.backoffUntilMs = 0;
	daemonState.backoffStepMs = 1000;
	daemonState.cgiBackoffUntilMs = 0;
	daemonState.cgiBackoffStepMs = 1000;
}

function isPreviewMode() {
	return typeof window !== 'undefined' && !!window.__SM_PREVIEW_MODE__;
}

function canUseDirectDaemon() {
	if (isPreviewMode()) return false;
	if (typeof window === 'undefined' || !window.fetch) return false;
	if (window.location && window.location.protocol === 'https:') return false;
	if (Date.now() < daemonState.backoffUntilMs) return false;
	return true;
}

function canUseCgiBridge() {
	if (isPreviewMode()) return false;
	if (typeof window === 'undefined' || !window.fetch) return false;
	if (Date.now() < daemonState.cgiBackoffUntilMs) return false;
	return true;
}

function getDaemonHost() {
	var host = (typeof window !== 'undefined' && window.location && window.location.hostname)
		? String(window.location.hostname)
		: '192.168.1.1';
	if (host.indexOf(':') >= 0 && host.charAt(0) !== '[') {
		host = '[' + host + ']';
	}
	return host;
}

function getDaemonBaseUrl() {
	return 'http://' + getDaemonHost() + ':' + daemonState.port;
}

function getCookie(name) {
	if (typeof document === 'undefined' || !document.cookie) return '';
	var m = document.cookie.match(new RegExp('(?:^|; )' + name.replace(/([\.$?*|{}\(\)\[\]\\\/\+^])/g, '\\$1') + '=([^;]*)'));
	return m ? decodeURIComponent(m[1]) : '';
}

function getSessionId() {
	try {
		if (rpc && typeof rpc.getSessionID === 'function') {
			var s = rpc.getSessionID();
			if (s && s !== '00000000000000000000000000000000') return s;
		}
	} catch (_) {}
	if (window.L && L.env && L.env.sessionid && L.env.sessionid !== '00000000000000000000000000000000') return L.env.sessionid;
	var c = getCookie('sysauth_https') || getCookie('sysauth_http') || getCookie('sysauth');
	if (c && c !== '00000000000000000000000000000000') return c;
	return '';
}

function fetchWithTimeout(url, fetchOpts, timeoutMs) {
	var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
	var timer = ctrl ? setTimeout(function() { ctrl.abort(); }, timeoutMs) : null;
	fetchOpts.signal = ctrl ? ctrl.signal : undefined;
	return fetch(url, fetchOpts).then(function(resp) {
		if (timer) clearTimeout(timer);
		if (!resp.ok) {
			var err = new Error('http_' + resp.status);
			err.status = resp.status;
			throw err;
		}
		return resp.json();
	}, function(err) {
		if (timer) clearTimeout(timer);
		throw err;
	});
}

function isAuthFailure(err) {
	if (!err) return false;
	if (err.status === 401 || err.status === 403) return true;
	var m = err.message ? String(err.message) : '';
	return m.indexOf('http_401') >= 0 || m.indexOf('http_403') >= 0 || m.indexOf('unauthorized') >= 0;
}

function shouldFallbackToRpcdOnMutationError(err) {
	if (!err) return false;
	var msg = err.message ? String(err.message) : '';
	var name = err.name ? String(err.name) : '';
	var status = Number(err.status) || 0;
	if (!status) {
		var hm = msg.match(/\bhttp_(\d{3})\b/);
		if (hm) status = Number(hm[1]) || 0;
	}
	if (name === 'AbortError' || status === 504 || /timeout/i.test(msg)) return false;
	if (isAuthFailure(err)) return false;
	if (status >= 400 && status < 500) return status === 404;
	if (status >= 500) return status === 502 || status === 503;
	if (msg.indexOf('daemon_') === 0 || msg === 'invalid_json') return false;
	if (msg === 'preview_mode' || msg === 'unavailable' || msg === 'https_no_cgi' || msg === 'direct_backoff' || msg === 'https') return true;
	if (name === 'TypeError' || /failed to fetch|networkerror|load failed|connection refused|econnrefused|err_connection/i.test(msg)) return true;
	if (!daemonState.active && !daemonState.wsOpen) return true;
	return false;
}

function daemonFetch(directPath, cgiEp, cgiQuery, opts) {
	if (isPreviewMode()) {
		daemonState.active = false;
		daemonState.mode = 'rpcd';
		daemonState.lastError = '';
		return Promise.reject(new Error('preview_mode'));
	}
	opts = opts || {};
	var headers = Object.assign({ 'Accept': 'application/json' }, opts.headers || {});
	var sid = getSessionId();
	if (sid) headers['X-Session-Id'] = sid;
	var timeoutMs = opts.timeoutMs || 2200;

	var tryCgi = function(prevErr) {
		if (!canUseCgiBridge()) {
			if (!daemonState.wsOpen) {
				daemonState.active = false;
				daemonState.mode = 'rpcd';
			} else {
				daemonState.active = true;
				daemonState.mode = 'ws';
			}
			var fallbackErr = daemonState.lastError || prevErr || ((window.location && window.location.protocol === 'https:') ? 'https_no_cgi' : 'unavailable');
			daemonState.lastError = fallbackErr;
			return Promise.reject(new Error(fallbackErr));
		}
		var cgiUrl = '/cgi-bin/observatory_api?ep=' + encodeURIComponent(cgiEp) + (cgiQuery ? ('&' + cgiQuery) : '');
		return fetchWithTimeout(cgiUrl, {
			method: opts.method || 'GET',
			credentials: 'same-origin',
			headers: headers,
			body: opts.body
		}, timeoutMs).then(function(data) {
			if (!data || typeof data !== 'object' || data.ok === false) {
				var errTag = (data && data.error) ? ('daemon_' + data.error) : 'invalid_json';
				var err = new Error(errTag);
				if (data && data.error === 'unauthorized') err.status = 401;
				throw err;
			}
			daemonState.active = true;
			if (!daemonState.wsOpen) daemonState.mode = 'cgi';
			daemonState.lastError = '';
			daemonState.authError = false;
			daemonState.cgiBackoffStepMs = 1000;
			return data;
		}).catch(function(err) {
			if (isAuthFailure(err)) {
				daemonState.authError = true;
				daemonState.lastError = 'unauthorized';
			}
			var msg = (err && err.message) ? String(err.message) : 'cgi_err';
			if (msg.indexOf('http_503') < 0 && !isAuthFailure(err)) {
				daemonState.cgiBackoffUntilMs = Date.now() + daemonState.cgiBackoffStepMs;
				daemonState.cgiBackoffStepMs = Math.min(8000, daemonState.cgiBackoffStepMs * 2);
			}
			if (!daemonState.wsOpen) {
				daemonState.active = false;
				daemonState.mode = 'rpcd';
			} else {
				daemonState.active = true;
				daemonState.mode = 'ws';
			}
			daemonState.lastError = prevErr ? (prevErr + ' + ' + msg) : msg;
			throw err;
		});
	};

	if (!canUseDirectDaemon()) {
		var reason = (window.location && window.location.protocol === 'https:') ? 'https' : 'direct_backoff';
		return tryCgi(reason);
	}

	return fetchWithTimeout(getDaemonBaseUrl() + directPath, {
		method: opts.method || 'GET',
		mode: 'cors',
		credentials: 'include',
		headers: headers,
		body: opts.body
	}, timeoutMs).then(function(data) {
		if (!data || typeof data !== 'object' || data.ok === false) {
			var errTag = (data && data.error) ? ('daemon_' + data.error) : 'invalid_json';
			var err = new Error(errTag);
			if (data && data.error === 'unauthorized') err.status = 401;
			throw err;
		}
		daemonState.active = true;
		if (!daemonState.wsOpen) daemonState.mode = 'http';
		daemonState.lastError = '';
		daemonState.authError = false;
		daemonState.backoffStepMs = 1000;
		return data;
	}).catch(function(err) {
		if (isAuthFailure(err)) {
			daemonState.authError = true;
			daemonState.lastError = 'unauthorized';
		}
		var msg = (err && err.message) ? String(err.message) : 'net_err';
		if (err && err.name === 'AbortError') msg = 'timeout_' + timeoutMs + 'ms';
		if (msg.indexOf('http_503') < 0 && !isAuthFailure(err)) {
			daemonState.backoffUntilMs = Date.now() + daemonState.backoffStepMs;
			daemonState.backoffStepMs = Math.min(8000, daemonState.backoffStepMs * 2);
		}
		if (opts.mutating && !shouldFallbackToRpcdOnMutationError(err)) {
			throw err;
		}
		return tryCgi(msg);
	});
}

function mapDaemonFastToLuci(df) {
	if (!df || !df.router) return null;
	var r = df.router;
	var out = {
		timestamp_ms: df.timestamp_ms || Date.now(),
		wan_iface: df.wan_iface || '',
		wan_rx_bps: df.wan_rx_bps,
		wan_tx_bps: df.wan_tx_bps,
		service_rx_bps: df.service_rx_bps,
		service_tx_bps: df.service_tx_bps,
		router: {
			uptime: r.uptime || 0,
			load: r.load || '0.00 0.00 0.00',
			cpu_pct: r.cpu_pct || 0,
			mem_used_pct: r.mem_used_pct || 0,
			conntrack_count: r.conntrack_count || 0,
			conntrack_max: r.conntrack_max || 0
		},
		interfaces: Array.isArray(df.interfaces) ? df.interfaces : [],
		data_plane: (df.data_plane && typeof df.data_plane === 'object') ? df.data_plane : null,
		perf: { total_ms: 0, daemon: true }
	};
	if (Array.isArray(df.ring)) {
		out.ring = df.ring.map(function(s) {
			var ifmap = {};
			if (s.ifaces && typeof s.ifaces === 'object') {
				Object.keys(s.ifaces).forEach(function(k) {
					var pair = s.ifaces[k];
					if (Array.isArray(pair)) {
						ifmap[k] = { rx_bps: pair[0] || 0, tx_bps: pair[1] || 0 };
					} else if (pair && typeof pair === 'object') {
						ifmap[k] = pair;
					}
				});
			}
			return {
				ts_ms: s.ts_ms,
				wan_rx_bps: s.wan_rx_bps,
				wan_tx_bps: s.wan_tx_bps,
				sys: {
					cpu_pct: s.cpu_pct || 0,
					mem_used_pct: s.mem_used_pct || 0,
					conntrack_count: s.conntrack_count || 0
				},
				ifaces: ifmap
			};
		});
	}
	return out;
}

function mapDaemonConnections(conns) {
	if (!Array.isArray(conns)) return [];
	return conns.map(function(f) {
		var origSrc = (f.orig_src != null && f.orig_src !== '') ? f.orig_src : (f.src_ip || f.src || '');
		var origDst = (f.orig_dst != null && f.orig_dst !== '') ? f.orig_dst : (f.dst_ip || f.dst || '');
		var origSport = (f.orig_sport != null) ? f.orig_sport : ((f.src_port != null) ? f.src_port : (f.sport != null ? f.sport : null));
		var origDport = (f.orig_dport != null) ? f.orig_dport : ((f.dst_port != null) ? f.dst_port : (f.dport != null ? f.dport : null));
		var replySrc = (f.reply_src != null && f.reply_src !== '') ? f.reply_src : null;
		var replyDst = (f.reply_dst != null && f.reply_dst !== '') ? f.reply_dst : null;
		var replySport = (f.reply_sport != null) ? f.reply_sport : null;
		var replyDport = (f.reply_dport != null) ? f.reply_dport : null;
		var timeoutVal = (f.timeout != null) ? f.timeout : ((f.timeout_sec != null) ? f.timeout_sec : (f.ttl != null ? f.ttl : 0));
		var natType = f.nat_type || null;
		if (!natType && (replySrc || replyDst)) {
			var hasSnat = !!(replyDst && (replyDst !== origSrc || (origSport != null && replyDport != null && Number(replyDport) !== Number(origSport))));
			var hasDnat = !!(replySrc && (replySrc !== origDst || (origDport != null && replySport != null && Number(replySport) !== Number(origDport))));
			natType = (hasSnat && hasDnat) ? 'SNAT+DNAT' : (hasSnat ? 'SNAT' : (hasDnat ? 'DNAT' : null));
		}
		return {
			id: f.id,
			proto: f.proto,
			state: f.state,
			timeout: timeoutVal,
			timeout_sec: timeoutVal,
			ttl: timeoutVal,
			orig_src: origSrc,
			orig_dst: origDst,
			orig_sport: origSport,
			orig_dport: origDport,
			src: origSrc,
			dst: origDst,
			sport: origSport,
			dport: origDport,
			src_ip: origSrc,
			dst_ip: origDst,
			src_port: origSport,
			dst_port: origDport,
			reply_src: replySrc,
			reply_dst: replyDst,
			reply_sport: replySport,
			reply_dport: replyDport,
			nat_type: natType,
			client_ip: f.client_ip,
			client_name: f.client_name,
			remote_ip: f.remote_ip,
			remote_port: f.remote_port,
			egress_dev: f.egress_dev || '',
			rx_bps: f.down_bps || 0,
			tx_bps: f.up_bps || 0,
			rx_bytes: f.down_bytes || 0,
			tx_bytes: f.up_bytes || 0,
			rx_packets: f.down_packets || 0,
			tx_packets: f.up_packets || 0,
			offload: !!f.offloaded,
			assured: !!f.assured,
			unreplied: !!f.unreplied,
			mark: f.mark || 0,
			is_management: !!f.is_management,
			is_local_service: !!f.is_local_service,
			is_underlay: !!f.is_underlay,
			underlay_for: f.underlay_for || (f.is_underlay ? 'vpn' : null),
			is_ext_dns53: !!f.is_ext_dns53,
			is_dot_doh: !!f.is_dot_doh,
			is_router_dns: !!f.is_router_dns,
			via_proxy: !!f.is_clash_proxied,
			domain: f.domain || '',
			service: f.service || '',
			proxy_chain: f.proxy_chain || f.clash_chain || '',
			clash_chain: f.clash_chain || f.proxy_chain || '',
			clash_node: f.clash_node || f.proxy_chain || f.clash_chain || '',
			clash_rule: f.clash_rule || '',
			clash_process: f.clash_process || '',
			attr_source: f.attr_source || 'conntrack',
			attr_quality: f.attr_quality || 'conntrack'
		};
	});
}

function isNonClientIp(ip) {
	if (!ip || typeof ip !== 'string') return true;
	var s = ip.trim().toLowerCase();
	if (!s) return true;
	var pct = s.indexOf('%');
	if (pct >= 0) s = s.slice(0, pct);
	var slash = s.indexOf('/');
	if (slash >= 0) s = s.slice(0, slash);
	if (s === '0.0.0.0' || s === '255.255.255.255' || s === '::' || s === '::1') return true;
	if (s.indexOf(':') >= 0 && (s.indexOf('ff') === 0 || /^fe[89ab][0-9a-f]:/.test(s))) return true;
	if (s.indexOf('127.') === 0) return true;
	if (s.indexOf('169.254.') === 0) return true;
	if (s.indexOf('198.18.') === 0 || s.indexOf('198.19.') === 0) return true;
	var m4 = s.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
	if (m4) {
		var o1 = Number(m4[1]);
		if (o1 === 0 || (o1 >= 224 && o1 <= 239)) return true;
	}
	return false;
}

function mapDaemonClients(clients, existingClients) {
	if (!Array.isArray(clients)) return [];
	var existingMap = existingClients && typeof existingClients === 'object' ? existingClients : {};
	var out = [];
	for (var i = 0; i < clients.length; i++) {
		var c = clients[i];
		if (!c || !c.ip || c.is_router || isNonClientIp(c.ip)) continue;
		var bc = existingMap[c.ip] || {};
		var hasBc = Object.keys(bc).length > 0;
		var mapped = Object.assign({}, bc, {
			ip: c.ip,
			mac: bc.mac || c.mac || '',
			name: (bc.hostname && bc.hostname !== c.ip) ? bc.hostname : ((c.name && c.name !== c.ip) ? c.name : (bc.name || c.ip)),
			online: !!c.online,
			is_router: false,
			entity_type: bc.entity_type || c.entity_type || 'lan',
			dev: bc.dev || c.dev || '',
			active_conns: c.active_flows || 0,
			conn_count: c.active_flows || 0,
			rx_bps: c.down_bps || 0,
			tx_bps: c.up_bps || 0,
			rx_bytes: c.down_bytes || 0,
			tx_bytes: c.up_bytes || 0,
			attr_quality: c.attr_quality || bc.attr_quality || 'conntrack',
			top_domains: (Array.isArray(c.top_domains) && c.top_domains.length) ? c.top_domains : (bc.top_domains || [])
		});
		if (bc.conn_type) {
			mapped.conn_type = bc.conn_type;
		} else if (c.entity_type === 'vpn_peer') {
			mapped.conn_type = 'vpn';
		} else if (!hasBc) {
			mapped.conn_type = 'wired';
		}
		if (bc.port) {
			mapped.port = bc.port;
		} else if (!hasBc && c.dev && c.dev !== 'br-lan') {
			mapped.port = c.dev;
		}
		if (typeof bc.fdb_verified === 'boolean') mapped.fdb_verified = bc.fdb_verified;
		if (typeof bc.arp_verified === 'boolean') mapped.arp_verified = bc.arp_verified;
		if (bc.is_wifi !== undefined) mapped.is_wifi = bc.is_wifi;
		if (bc.wifi !== undefined) mapped.wifi = bc.wifi;
		if (bc.master !== undefined) mapped.master = bc.master;
		if (bc.wg_client_badge !== undefined) mapped.wg_client_badge = bc.wg_client_badge;
		out.push(mapped);
	}
	return out;
}

function mapDaemonWsClients(clients) {
	if (!Array.isArray(clients)) return [];
	var out = [];
	for (var i = 0; i < clients.length; i++) {
		var c = clients[i];
		if (!c || !c.ip || c.is_router || isNonClientIp(c.ip)) continue;
		var item = {
			ip: c.ip,
			name: c.name || c.ip,
			online: !!c.online,
			is_router: false,
			entity_type: c.entity_type || 'lan',
			active_conns: c.active_flows || 0,
			conn_count: c.active_flows || 0,
			rx_bps: c.down_bps || 0,
			tx_bps: c.up_bps || 0,
			rx_bytes: c.down_bytes || 0,
			tx_bytes: c.up_bytes || 0,
			attr_quality: c.attr_quality || 'conntrack'
		};
		if (c.mac) item.mac = c.mac;
		if (c.dev) item.dev = c.dev;
		if (c.entity_type === 'vpn_peer') item.conn_type = 'vpn';
		if (Array.isArray(c.top_domains) && c.top_domains.length > 0) item.top_domains = c.top_domains;
		out.push(item);
	}
	return out;
}

function buildDnsTimelineBucketsFromQueries(queries, nowSec) {
	var numBuckets = 24;
	var nowS = (nowSec != null && isFinite(Number(nowSec)) && Number(nowSec) > 0)
		? Math.floor(Number(nowSec))
		: Math.floor(Date.now() / 1000);
	var list = Array.isArray(queries) ? queries : [];
	var nonNoise = [];
	var minTs = nowS - 240;
	var maxTs = 0;

	for (var i = 0; i < list.length; i++) {
		var q = list[i];
		if (!q || q.is_local_noise || q.status === 'LOCAL') continue;
		var qts = Number(q.ts != null ? q.ts : (q.ts_ms != null ? Number(q.ts_ms) / 1000 : 0));
		if (!isFinite(qts) || qts <= 0) continue;
		if (qts > 1e12) qts = qts / 1000;
		qts = Math.floor(qts);
		var st = String(q.status || 'FORWARDED').toUpperCase();
		var rep = Math.max(1, Number(q.repeat_count) || 1);
		nonNoise.push({ ts: qts, status: st, repeat: rep });
		if (nonNoise.length === 1 || qts < minTs) minTs = qts;
		if (qts > maxTs) maxTs = qts;
	}
	if (maxTs > nowS) nowS = maxTs;

	var span = nowS - minTs;
	if (span < 240) span = 240;
	var bw = Math.floor((span + numBuckets - 1) / numBuckets);
	if (bw < 10) bw = 10;
	var lastBts = nowS - (nowS % bw);
	var firstBts = lastBts - ((numBuckets - 1) * bw);
	var pad2 = function(n) { return n < 10 ? ('0' + n) : String(n); };

	var buckets = [];
	for (var k = 0; k < numBuckets; k++) {
		var bts = firstBts + (k * bw);
		var d = new Date(bts * 1000);
		var tstr = (bw >= 60)
			? (pad2(d.getHours()) + ':' + pad2(d.getMinutes()))
			: (pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()));
		buckets.push({
			ts: bts,
			time_str: tstr,
			cached: 0,
			resolved: 0,
			blocked: 0,
			nodata: 0,
			error: 0,
			total: 0
		});
	}

	for (var j = 0; j < nonNoise.length; j++) {
		var item = nonNoise[j];
		var idx = Math.floor((item.ts - firstBts) / bw);
		if (idx < 0) idx = 0;
		if (idx >= numBuckets) idx = numBuckets - 1;
		var b = buckets[idx];
		var cnt = item.repeat;
		b.total += cnt;
		if (item.status === 'CACHED') b.cached += cnt;
		else if (item.status === 'RESOLVED' || item.status === 'FORWARDED' || item.status === 'PENDING') b.resolved += cnt;
		else if (item.status === 'BLOCKED') b.blocked += cnt;
		else if (item.status === 'NODATA') b.nodata += cnt;
		else if (item.status === 'NXDOMAIN' || item.status === 'SERVFAIL' || item.status === 'REFUSED' || item.status === 'TIMEOUT') b.error += cnt;
	}
	return buckets;
}

function hasTimelineBucketActivity(arr) {
	return Array.isArray(arr) && arr.length > 0 && arr.some(function(b) {
		return b && (Number(b.total) > 0 || Number(b.cached) > 0 || Number(b.resolved) > 0 ||
			Number(b.blocked) > 0 || Number(b.nodata) > 0 || Number(b.error) > 0);
	});
}

function normalizeDaemonDnsStats(dns, probe, prevStats) {
	var prev = (prevStats && typeof prevStats === 'object') ? prevStats : {};
	var out = Object.assign({}, prev);
	if (dns && typeof dns === 'object') {
		var total = Number(dns.total_queries) || 0;
		var cached = Number(dns.cached_queries) || 0;
		var forwarded = Number(dns.forwarded_queries) || 0;
		var blocked = Number(dns.blocked_queries) || 0;
		var nxdomain = Number(dns.nxdomain_queries) || 0;
		var servfail = Number(dns.servfail_queries) || 0;
		var refused = Number(dns.refused_queries) || 0;
		var timeout = Number(dns.timeout_queries) || 0;
		var nodata = Number(dns.nodata_queries) || 0;
		var errors = Number(dns.error_queries) || 0;
		var errorCount = (dns.error_count != null) ? Number(dns.error_count) : (nxdomain + errors);
		var qpm = (dns.queries_per_min != null) ? Number(dns.queries_per_min) : total;
		var ipMapSize = (dns.ip_map_size != null) ? Number(dns.ip_map_size) : (Number(prev.ip_map_size) || 0);
		var noiseCount = (dns.noise_count != null) ? Number(dns.noise_count) : 0;
		var uniqueClients = (dns.unique_clients != null) ? Number(dns.unique_clients) : 0;
		var hasSubsec = !!dns.has_subsec_timing;
		var logPrec = dns.dnsmasq_log_precision || (hasSubsec ? 'ms' : (total > 0 ? '1s' : 'none'));
		if (logPrec === 'none' && total > 0) logPrec = hasSubsec ? 'ms' : '1s';

		var avgMs = (dns.avg_log_rtt_ms != null && Number(dns.avg_log_rtt_ms) >= 0) ? Number(dns.avg_log_rtt_ms) : null;
		var medMs = (dns.median_log_rtt_ms != null && Number(dns.median_log_rtt_ms) >= 0) ? Number(dns.median_log_rtt_ms) : avgMs;
		var p95Ms = (dns.p95_log_rtt_ms != null && Number(dns.p95_log_rtt_ms) >= 0) ? Number(dns.p95_log_rtt_ms) : null;

		out.total = total;
		out.cached = cached;
		out.forwarded = forwarded;
		out.blocked = blocked;
		out.nxdomain = nxdomain;
		out.servfail = servfail;
		out.refused = refused;
		out.timeout = timeout;
		out.nodata = nodata;
		out.errors = errors;
		out.error_count = errorCount;
		out.queries_per_min = qpm;
		out.ip_map_size = ipMapSize;
		out.noise_count = noiseCount;
		out.unique_clients = uniqueClients;
		out.cache_hit_pct = dns.cache_hit_pct || 0;
		out.dnsmasq_log_precision = logPrec;
		out.dnsmasq_median_ms = medMs;
		out.dnsmasq_p95_ms = p95Ms;
		out.dnsmasq_measured_count = dns.rtt_sample_count || 0;
		out.avg_log_rtt_ms = avgMs;
		out.p95_log_rtt_ms = p95Ms;
		out.has_subsec_timing = hasSubsec;
		if (dns.log_source !== undefined) out.log_source = dns.log_source || '';
		if (dns.active_upstream !== undefined) out.active_upstream = dns.active_upstream || '';
		if (Array.isArray(dns.upstreams)) out.upstreams = dns.upstreams;
		if (Array.isArray(dns.configured_upstreams)) out.configured_upstreams = dns.configured_upstreams;
		if (dns.forwarded_count != null) out.forwarded_count = Number(dns.forwarded_count) || 0;
		if (dns.self_count != null) out.self_count = Number(dns.self_count) || 0;

		var nowSecDns = (dns.timestamp_ms != null && Number(dns.timestamp_ms) > 0)
			? Math.floor(Number(dns.timestamp_ms) / 1000)
			: Math.floor(Date.now() / 1000);
		if (hasTimelineBucketActivity(dns.timeline_buckets)) {
			out.timeline_buckets = dns.timeline_buckets;
		} else if (Array.isArray(dns.queries) && dns.queries.length > 0) {
			out.timeline_buckets = buildDnsTimelineBucketsFromQueries(dns.queries, nowSecDns);
		} else if (Array.isArray(dns.timeline_buckets) && dns.timeline_buckets.length > 0 && !hasTimelineBucketActivity(prev.timeline_buckets)) {
			out.timeline_buckets = dns.timeline_buckets;
		}

		var prevByp = (prev.bypass && typeof prev.bypass === 'object') ? prev.bypass : {};
		var curByp = (dns.bypass && typeof dns.bypass === 'object') ? dns.bypass : {};
		var mergedByp = Object.assign({}, prevByp, curByp);
		if (out.total > 0) {
			mergedByp.dnsmasq_queries = out.total;
			mergedByp.dnsmasq_clients = out.unique_clients;
		}
		out.bypass = mergedByp;
	}
	if (probe && typeof probe === 'object') {
		var pRtt = (probe.probe_rtt_ms != null && Number(probe.probe_rtt_ms) >= 0) ? Number(probe.probe_rtt_ms) : null;
		var uPing = (probe.upstream_icmp_rtt_ms != null && Number(probe.upstream_icmp_rtt_ms) >= 0) ? Number(probe.upstream_icmp_rtt_ms) : null;
		var lRtt = (probe.local_rtt_ms != null && Number(probe.local_rtt_ms) >= 0) ? Number(probe.local_rtt_ms) : pRtt;
		out.probe_target = probe.probe_target;
		out.probe_upstream = probe.probe_target;
		out.probe_domain = probe.probe_domain;
		out.probe_ok = !!probe.probe_ok;
		out.probe_rtt_ms = pRtt;
		out.probe_dns_ms = pRtt;
		out.local_rtt_ms = lRtt;
		out.upstream_target = probe.upstream_target;
		out.upstream_ping_target = probe.upstream_target;
		out.upstream_is_local = !!probe.upstream_is_local;
		out.probe_upstream_is_local_proxy = !!probe.upstream_is_local;
		out.upstream_icmp_rtt_ms = uPing;
		out.upstream_ping_ms = uPing;

		if (Array.isArray(probe.latency_samples) && probe.latency_samples.length > 0) {
			out.latency_samples = probe.latency_samples.map(function(s) {
				var sTsMs = (s.ts_ms != null && Number(s.ts_ms) > 0) ? Number(s.ts_ms) : ((s.ts != null && Number(s.ts) > 0) ? Number(s.ts) * 1000 : Date.now());
				var sTs = (s.ts != null && Number(s.ts) > 0) ? Number(s.ts) : Math.floor(sTsMs / 1000);
				var sP = (s.probe_dns_ms != null && Number(s.probe_dns_ms) >= 0) ? Number(s.probe_dns_ms) : ((s.upstream_ms != null && Number(s.upstream_ms) >= 0) ? Number(s.upstream_ms) : null);
				var sG = (s.upstream_ping_ms != null && Number(s.upstream_ping_ms) >= 0) ? Number(s.upstream_ping_ms) : null;
				var sL = (s.local_ms != null && Number(s.local_ms) >= 0) ? Number(s.local_ms) : sP;
				return {
					ts: sTs,
					ts_ms: sTsMs,
					time_str: s.time_str || formatUnixSecHHMMSS(sTs),
					probe_dns_ms: sP,
					upstream_ms: sP,
					upstream_ping_ms: sG,
					local_ms: sL,
					upstream_is_local_proxy: !!(s.upstream_is_local_proxy != null ? s.upstream_is_local_proxy : probe.upstream_is_local)
				};
			}).slice(-24);
		} else {
			var hist = Array.isArray(prev.latency_samples) ? prev.latency_samples.slice(-24) : [];
			var ptTsMs = (probe.ts_ms != null && Number(probe.ts_ms) > 0) ? Number(probe.ts_ms) : Date.now();
			var ptTs = Math.floor(ptTsMs / 1000);
			if (pRtt != null || uPing != null || lRtt != null || (probe.ts_ms != null && Number(probe.ts_ms) > 0)) {
				var pt = {
					ts: ptTs,
					ts_ms: ptTsMs,
					time_str: probe.time_str || formatUnixSecHHMMSS(ptTs),
					probe_dns_ms: pRtt,
					upstream_ms: pRtt,
					upstream_ping_ms: uPing,
					local_ms: lRtt,
					upstream_is_local_proxy: !!probe.upstream_is_local
				};
				var lastIdx = hist.length - 1;
				if (lastIdx >= 0 && Number(hist[lastIdx] && hist[lastIdx].ts_ms) === ptTsMs) {
					hist[lastIdx] = pt;
				} else if (!hist.some(function(item) { return item && Number(item.ts_ms) === ptTsMs; })) {
					hist.push(pt);
				}
				if (hist.length > 24) hist = hist.slice(hist.length - 24);
			}
			out.latency_samples = hist;
		}
	}
	return out;
}

function formatUnixSecHHMMSS(tsSec) {
	var ts = Number(tsSec);
	if (!isFinite(ts) || ts <= 0) return '';
	var d = new Date(ts * 1000);
	var h = d.getHours();
	var m = d.getMinutes();
	var s = d.getSeconds();
	return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
}

function mapDaemonDnsQueries(rawQueries, clients, routerInfo) {
	if (!Array.isArray(rawQueries)) return [];
	var clientNameByIp = {};
	if (Array.isArray(clients)) {
		clients.forEach(function(c) {
			if (!c || !c.ip) return;
			var nm = (c.hostname && c.hostname !== c.ip)
				? c.hostname
				: ((c.name && c.name !== c.ip) ? c.name : '');
			if (nm) clientNameByIp[c.ip] = nm;
		});
	}
	var routerIpSet = { '127.0.0.1': true, '::1': true };
	if (routerInfo && typeof routerInfo === 'object') {
		if (routerInfo.lan_ip) routerIpSet[String(routerInfo.lan_ip)] = true;
		if (Array.isArray(routerInfo.lan_ips)) {
			routerInfo.lan_ips.forEach(function(ip) {
				if (ip) routerIpSet[String(ip)] = true;
			});
		}
	}
	return rawQueries.map(function(q) {
		if (!q || typeof q !== 'object') return q;
		var tStr = q.time_str || q.time || formatUnixSecHHMMSS(q.ts);
		var answers = Array.isArray(q.answers) ? q.answers : [];
		var cipStr = String(q.client_ip || '').trim().toLowerCase();
		var isSelf = (q.is_self_client !== undefined)
			? !!q.is_self_client
			: (!cipStr || !!routerIpSet[cipStr] || cipStr.indexOf('127.') === 0 || cipStr.indexOf('::ffff:127.') === 0);
		var resolvedName = q.client_name || (isSelf ? 'OpenWRT (self)' : (q.client_ip ? (clientNameByIp[q.client_ip] || '') : ''));
		var hasFake = (q.has_fake_ip !== undefined)
			? !!q.has_fake_ip
			: answers.some(function(a) { return /^198\.(18|19)\./.test(String(a || '')); });
		var upList = Array.isArray(q.upstreams) ? q.upstreams : [];
		var wasFwd = (q.was_forwarded !== undefined)
			? !!q.was_forwarded
			: !!(upList.length > 0 || (q.upstream && q.upstream !== 'Local Cache' && q.upstream !== 'Local Policy' && q.upstream !== 'Local Config'));
		return Object.assign({}, q, {
			time_str: tStr,
			time: q.time || tStr,
			client_name: resolvedName,
			is_self_client: isSelf,
			is_local_noise: !!q.is_local_noise,
			was_forwarded: wasFwd,
			is_synthetic_forward: !!q.is_synthetic_forward,
			upstreams: upList.length ? upList : (wasFwd && q.upstream ? [q.upstream] : []),
			has_fake_ip: hasFake,
			repeat_count: q.repeat_count || 1
		});
	});
}

function mapDaemonSnapshotToLuci(p, elapsedMs) {
	var base = (p && p.ubus_base && typeof p.ubus_base === 'object' && p.ubus_base.router)
		? p.ubus_base
		: null;
	var fast = p && p.fast ? p.fast : null;
	var ct = p && p.conntrack ? p.conntrack : null;
	var dns = p && p.dns ? p.dns : null;
	var probe = p && p.dns_probe ? p.dns_probe : null;
	var perf = p && p.perf ? p.perf : null;

	if (!base) {
		var fr = (fast && fast.router) ? fast.router : {};
		base = {
			timestamp_ms: p.timestamp_ms || Date.now(),
			router: {
				hostname: fr.hostname || 'OpenWrt',
				model: fr.model || '',
				openwrt_version: fr.openwrt_version || '',
				uptime: fr.uptime || 0,
				load: fr.load || '0.00 0.00 0.00',
				cpu_pct: fr.cpu_pct || 0,
				mem_used_pct: fr.mem_used_pct || 0,
				mem_total_kb: fr.mem_total_kb || 0,
				mem_avail_kb: fr.mem_avail_kb || 0,
				conntrack_count: fr.conntrack_count || 0,
				conntrack_max: fr.conntrack_max || 0,
				nf_conntrack_acct: fr.nf_conntrack_acct != null ? fr.nf_conntrack_acct : 1,
				acct_enabled: (fr.nf_conntrack_acct != null) ? (fr.nf_conntrack_acct !== 0) : true,
				flow_offloading: !!fr.flow_offloading,
				flow_offloading_hw: !!fr.flow_offloading_hw,
				dns_log_enabled: !!(dns && dns.logging_enabled)
			},
			diagnostics: {},
			config: { poll_ms: (perf && perf.poll_ms) || 1000 },
			summary: {},
			data_plane: (fast && fast.data_plane && typeof fast.data_plane === 'object') ? fast.data_plane : null,
			interfaces: (fast && Array.isArray(fast.interfaces)) ? fast.interfaces : [],
			clients: [],
			connections: [],
			dns_queries: [],
			top_domains: [],
			dns_stats: {},
			topology: { lightweight: true, default_wan_dev: (fast && fast.wan_iface) || 'wan' }
		};
	}

	// Overlay live C++ fast router + interface counters onto ubus_base
	if (fast && fast.router) {
		base.timestamp_ms = fast.timestamp_ms || base.timestamp_ms;
		base.router.uptime = fast.router.uptime;
		base.router.load = fast.router.load;
		base.router.cpu_pct = fast.router.cpu_pct;
		base.router.mem_used_pct = fast.router.mem_used_pct;
		base.router.conntrack_count = fast.router.conntrack_count;
		base.router.conntrack_max = fast.router.conntrack_max;
		if (fast.router.nf_conntrack_acct != null) {
			base.router.nf_conntrack_acct = fast.router.nf_conntrack_acct;
			base.router.acct_enabled = (fast.router.nf_conntrack_acct !== 0);
		}
		base.router.flow_offloading = !!fast.router.flow_offloading;
		base.router.flow_offloading_hw = !!fast.router.flow_offloading_hw;
	}
	if (fast && fast.data_plane && typeof fast.data_plane === 'object') {
		base.data_plane = fast.data_plane;
	} else if (!base.data_plane) {
		base.data_plane = null;
	}
	if (fast && Array.isArray(fast.interfaces) && Array.isArray(base.interfaces)) {
		var fmap = {};
		fast.interfaces.forEach(function(fi) { if (fi && fi.name) fmap[fi.name] = fi; });
		base.interfaces.forEach(function(bi) {
			var fi = bi && bi.name ? fmap[bi.name] : null;
			if (!fi) return;
			bi.state = fi.state || bi.state;
			bi.rx_bps = fi.rx_bps;
			bi.tx_bps = fi.tx_bps;
			bi.rx_pps = fi.rx_pps;
			bi.tx_pps = fi.tx_pps;
			bi.rx_bytes = fi.rx_bytes;
			bi.tx_bytes = fi.tx_bytes;
			bi.rx_packets = fi.rx_packets;
			bi.tx_packets = fi.tx_packets;
			bi.rx_errors = fi.rx_errors;
			bi.tx_errors = fi.tx_errors;
			bi.rx_drops = fi.rx_drops;
			bi.tx_drops = fi.tx_drops;
			bi.err_delta = fi.err_delta;
			bi.drop_delta = fi.drop_delta;
			bi.err_rate = fi.err_rate;
			bi.drop_rate = fi.drop_rate;
			delete fmap[bi.name];
		});
		Object.keys(fmap).forEach(function(k) { base.interfaces.push(fmap[k]); });
	}

	// Overlay live C++ conntrack connections, clients & summary KPIs
	if (ct) {
		var cs = ct.summary || {};
		base.summary = base.summary || {};
		base.summary.total_conns = cs.total_flows != null ? cs.total_flows : base.summary.total_conns;
		base.summary.tcp_conns = cs.tcp_flows != null ? cs.tcp_flows : base.summary.tcp_conns;
		base.summary.udp_conns = cs.udp_flows != null ? cs.udp_flows : base.summary.udp_conns;
		base.summary.other_conns = cs.other_flows != null ? cs.other_flows : base.summary.other_conns;
		base.summary.offload_conns = cs.offloaded_flows != null ? cs.offloaded_flows : base.summary.offload_conns;
		base.summary.ext_dns53_conns = cs.ext_dns53_flows != null ? cs.ext_dns53_flows : base.summary.ext_dns53_conns;
		base.summary.dot_doh_conns = cs.dot_doh_flows != null ? cs.dot_doh_flows : base.summary.dot_doh_conns;
		base.summary.total_rx_bps = cs.wan_transit_rx_bps != null ? cs.wan_transit_rx_bps : base.summary.total_rx_bps;
		base.summary.total_tx_bps = cs.wan_transit_tx_bps != null ? cs.wan_transit_tx_bps : base.summary.total_tx_bps;
		base.summary.total_rx_bytes = cs.wan_transit_rx_bytes != null ? cs.wan_transit_rx_bytes : base.summary.total_rx_bytes;
		base.summary.total_tx_bytes = cs.wan_transit_tx_bytes != null ? cs.wan_transit_tx_bytes : base.summary.total_tx_bytes;
		base.summary.service_tunnel_rx_bps = cs.service_tunnel_rx_bps != null ? cs.service_tunnel_rx_bps : base.summary.service_tunnel_rx_bps;
		base.summary.service_tunnel_tx_bps = cs.service_tunnel_tx_bps != null ? cs.service_tunnel_tx_bps : base.summary.service_tunnel_tx_bps;
		if (fast) {
			base.summary = base.summary || {};
			if (fast.wan_rx_bps != null) base.summary.wan_iface_rx_bps = fast.wan_rx_bps;
			if (fast.wan_tx_bps != null) base.summary.wan_iface_tx_bps = fast.wan_tx_bps;
			if (fast.wan_iface && (!Array.isArray(base.summary.wan_iface_devs) || !base.summary.wan_iface_devs.length)) {
				base.summary.wan_iface_devs = [fast.wan_iface];
			}
		}
		if (Array.isArray(ct.connections)) {
			base.connections = mapDaemonConnections(ct.connections);
		}
		if (Array.isArray(ct.clients)) {
			var existingClients = {};
			if (Array.isArray(base.clients)) {
				base.clients.forEach(function(bc) {
					if (bc && bc.ip && !bc.is_router && !isNonClientIp(bc.ip)) existingClients[bc.ip] = bc;
				});
			}
			base.clients = mapDaemonClients(ct.clients, existingClients);
			var seenIps = {};
			base.clients.forEach(function(mc) { if (mc && mc.ip) seenIps[mc.ip] = true; });
			Object.keys(existingClients).forEach(function(ip) {
				if (seenIps[ip]) return;
				var bc = existingClients[ip];
				if (!bc || bc.is_router || isNonClientIp(ip)) return;
				base.clients.push(Object.assign({}, bc, {
					active_conns: 0,
					conn_count: 0,
					rx_bps: 0,
					tx_bps: 0
				}));
			});
			base.summary.client_count = base.clients.length;
		}
	} else if (fast) {
		base.summary = base.summary || {};
		if (fast.wan_rx_bps != null) base.summary.wan_iface_rx_bps = fast.wan_rx_bps;
		if (fast.wan_tx_bps != null) base.summary.wan_iface_tx_bps = fast.wan_tx_bps;
		if (fast.wan_iface && (!Array.isArray(base.summary.wan_iface_devs) || !base.summary.wan_iface_devs.length)) {
			base.summary.wan_iface_devs = [fast.wan_iface];
		}
	}

	// Overlay live C++ DNS log & 3-metric DNS RTT
	if (dns || probe) {
		if (dns && dns.logging_enabled !== undefined && base.router)
			base.router.dns_log_enabled = !!dns.logging_enabled;
		if (dns && Array.isArray(dns.queries)) base.dns_queries = mapDaemonDnsQueries(dns.queries, base.clients, base.router);
		if (dns && Array.isArray(dns.top_domains)) base.top_domains = dns.top_domains;
		base.dns_stats = normalizeDaemonDnsStats(dns, probe, base.dns_stats);
		if (dns && base.summary) {
			base.summary.dns_queries_total = dns.total_queries || 0;
			base.summary.dns_cached = dns.cached_queries || 0;
			base.summary.dns_blocked = dns.blocked_queries || 0;
			if (dns.ip_map_size != null) base.summary.ip_dns_map_size = dns.ip_map_size;
		}
	}

	base.perf = {
		total_ms: Math.round(((p && p.serve_ms) || elapsedMs || 0) * 10) / 10,
		cached: true,
		daemon: true,
		lightweight_topology: !!(base.topology && base.topology.lightweight),
		stages: perf ? {
			daemon_fast_ms: perf.fast ? perf.fast.p50_ms : 0,
			daemon_ct_ms: perf.conntrack ? perf.conntrack.p50_ms : 0,
			daemon_dns_ms: perf.dns ? perf.dns.p50_ms : 0,
			daemon_slow_bg_ms: perf.slow ? perf.slow.last_ms : 0
		} : {}
	};
	return base;
}

function mapDaemonHelloToSnapshot(msg) {
	if (!msg || typeof msg !== 'object') return null;
	var slow = (msg.slow && typeof msg.slow === 'object') ? msg.slow : null;
	var ubusBase = (slow && slow.ubus_snapshot && typeof slow.ubus_snapshot === 'object' && slow.ubus_snapshot.router)
		? slow.ubus_snapshot
		: null;
	var fast = msg.fast || null;
	var hasFast = fast && fast.router &&
		(Number(fast.router.uptime) > 0 || (Array.isArray(fast.interfaces) && fast.interfaces.length > 0));
	if (!ubusBase && !hasFast) return null;
	var payload = {
		timestamp_ms: (fast && fast.timestamp_ms) || Date.now(),
		ubus_base: ubusBase,
		fast: fast,
		conntrack: msg.conntrack || null,
		dns: msg.dns || null,
		dns_probe: (slow && slow.dns_probe) ? slow.dns_probe : null,
		perf: msg.perf || null
	};
	var snap = mapDaemonSnapshotToLuci(payload, 0);
	if (snap) {
		if (msg.schema_version != null) snap.schema_version = msg.schema_version;
		if (msg.ctnetlink_active != null) snap.diagnostics.ctnetlink_active = !!msg.ctnetlink_active;
		if (msg.ctnetlink_events != null) snap.diagnostics.ctnetlink_events = msg.ctnetlink_events;
		if (msg.ebpf_active != null) snap.diagnostics.ebpf_active = !!msg.ebpf_active;
		if (msg.ubus_backend != null) snap.diagnostics.ubus_backend = msg.ubus_backend;
		if (msg.history_backend != null) snap.diagnostics.history_backend = msg.history_backend;
		if (msg.unacked_alerts != null) snap.diagnostics.unacked_alerts = msg.unacked_alerts;
		if (fast && Array.isArray(fast.ring) && fast.ring.length) {
			var mappedFast = mapDaemonFastToLuci(fast);
			if (mappedFast && Array.isArray(mappedFast.ring)) {
				snap._helloRing = mappedFast.ring;
				snap._helloRingTsMs = mappedFast.timestamp_ms || Date.now();
			}
		}
		snap._hasFullUbusBase = !!ubusBase;
	}
	return snap;
}

function fastStatsAccelerated(include_ring) {
	var q = include_ring ? '?include_ring=1' : '';
	var cq = include_ring ? 'include_ring=1' : '';
	return daemonFetch('/api/luci/fast' + q, 'fast', cq, { timeoutMs: 1800 }).then(function(res) {
		var hasValid = res && res.router && Array.isArray(res.interfaces) &&
			(Number(res.router.uptime) > 0 || res.interfaces.length > 0);
		if (!hasValid) {
			if (!daemonState.wsOpen) {
				daemonState.active = false;
				daemonState.mode = 'rpcd';
			}
			daemonState.lastError = 'empty_fast_payload:' + Object.keys(res || {}).join(',');
			throw new Error(daemonState.lastError);
		}
		return res;
	}).catch(function() {
		return callGetFastStats(include_ring);
	});
}

function snapshotAccelerated(include_dns, include_sockets, include_topology) {
	var t0 = Date.now();
	return daemonFetch('/api/luci/snapshot', 'snapshot', '', { timeoutMs: 2500 }).then(function(payload) {
		var hasUbus = payload && payload.ubus_base && typeof payload.ubus_base === 'object' && payload.ubus_base.router;
		var hasFast = payload && payload.fast && payload.fast.router &&
			(Number(payload.fast.router.uptime) > 0 || (Array.isArray(payload.fast.interfaces) && payload.fast.interfaces.length > 0));
		if (!hasUbus && !hasFast) {
			if (!daemonState.wsOpen) {
				daemonState.active = false;
				daemonState.mode = 'rpcd';
			}
			daemonState.lastError = 'empty_snap_payload:' + Object.keys(payload || {}).join(',');
			throw new Error(daemonState.lastError);
		}
		return mapDaemonSnapshotToLuci(payload, Date.now() - t0);
	}).catch(function() {
		return callGetSnapshot(include_dns, include_sockets, include_topology);
	});
}

function proxyDataAccelerated() {
	return daemonFetch('/api/luci/proxy', 'proxy', '', { timeoutMs: 2000 }).catch(function() {
		return callGetProxyData();
	});
}

function setProxyModeAccelerated(mode) {
	return daemonPostJson('/api/proxy/mode', { mode: mode }, 'proxy_mode', 3500).catch(function() {
		return callSetProxyModeRpc(mode);
	});
}

function selectProxyNodeAccelerated(group, node) {
	return daemonPostJson('/api/proxy/select', { group: group, node: node }, 'proxy_select', 3500).catch(function() {
		return callSelectProxyNodeRpc(group, node);
	});
}

function testProxyDelayAccelerated(name, url, timeout) {
	var u = url || 'https://www.gstatic.com/generate_204';
	var t = (timeout != null && timeout !== '') ? Number(timeout) : 4000;
	var bodyTimeout = (isFinite(t) && t > 0) ? t : 4000;
	return daemonPostJson('/api/proxy/delay', { name: name, url: u, timeout: bodyTimeout }, 'proxy_delay', Math.max(4500, bodyTimeout + 3000)).catch(function() {
		return callTestProxyDelayRpc(name, u, bodyTimeout);
	});
}

function closeProxyConnAccelerated(id) {
	return daemonPostJson('/api/proxy/close', { id: id }, 'proxy_close', 3500).catch(function() {
		return callCloseProxyConnRpc(id);
	});
}

function callGetProxyRules() {
	return daemonFetch('/api/proxy/rules', 'proxy_rules', '', { timeoutMs: 2500 }).catch(function() {
		return callGetProxyRulesRpc();
	});
}

function callTestProxyDomain(target, qtype) {
	var qt = qtype || 'A';
	return daemonPostJson('/api/proxy/test-domain', { target: target, qtype: qt }, 'proxy_test_domain', 4000).catch(function() {
		return callTestProxyDomainRpc(target, qt);
	});
}

function callGetProxyProviders() {
	return daemonFetch('/api/proxy/providers', 'proxy_providers', '', { timeoutMs: 3000 }).catch(function() {
		return callGetProxyProvidersRpc();
	});
}

function callUpdateProxyProvider(kind, name) {
	return daemonPostJson('/api/proxy/provider/update', { kind: kind, name: name }, 'proxy_provider_update', 10000).catch(function() {
		return callUpdateProxyProviderRpc(kind, name);
	});
}

function callProxyMaintenance(action) {
	return daemonPostJson('/api/proxy/maintenance', { action: action }, 'proxy_maintenance', 10000).catch(function() {
		return callProxyMaintenanceRpc(action);
	});
}

function callCloseProxyConns(ids) {
	var idList = Array.isArray(ids) ? ids : [];
	return daemonPostJson('/api/proxy/close-batch', { ids: idList }, 'proxy_close_batch', 4000).catch(function() {
		return callCloseProxyConnsRpc(idList);
	});
}

function callGetProxyLogs(level, limit) {
	var lvl = level || 'info';
	var lim = (limit != null && limit !== '') ? Number(limit) : 150;
	if (!isFinite(lim) || lim <= 0) lim = 150;
	var q = 'level=' + encodeURIComponent(lvl) + '&limit=' + encodeURIComponent(String(lim));
	return daemonFetch('/api/proxy/logs?' + q, 'proxy_logs', q, { timeoutMs: 3000 }).catch(function() {
		return callGetProxyLogsRpc(lvl, lim);
	});
}

var proxyMonitoringEnabled = true;

function setProxyMonitoringEnabled(enabled) {
	proxyMonitoringEnabled = !(enabled === false || enabled === 0 || enabled === '0' || enabled === 'false' || enabled === 'off');
}

function callGetProxyLive(includeRing) {
	if (!proxyMonitoringEnabled) {
		return Promise.resolve({ ok: false, status: 'disabled', monitoring_enabled: false, ring: [] });
	}
	var inc = !!includeRing;
	var path = '/api/proxy/live' + (inc ? '?include_ring=1' : '');
	var cq = inc ? 'include_ring=1' : '';
	return daemonFetch(path, 'proxy_live', cq, { timeoutMs: 1500 });
}

function incidentsAccelerated(force) {
	if (force) return callGetIncidents(force);
	return daemonFetch('/api/luci/incidents', 'incidents', '', { timeoutMs: 2000 }).catch(function() {
		return callGetIncidents(force);
	});
}

function daemonPostJson(directPath, body, cgiEp, timeoutMs) {
	var ep = cgiEp || directPath.replace(/^\/api\//, '').replace(/\//g, '_');
	return daemonFetch(directPath, ep, '', {
		method: 'POST',
		timeoutMs: timeoutMs || 3500,
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body || {})
	});
}

function getDaemonHealth() {
	return daemonFetch('/api/health', 'health', '', { timeoutMs: 1800 });
}

function historyAccelerated(range) {
	var r = range || '1h';
	return daemonFetch('/api/history?range=' + encodeURIComponent(r), 'history', 'range=' + encodeURIComponent(r), { timeoutMs: 2500 }).then(function(res) {
		if (res && typeof res === 'object') {
			if (!res.storage) res.storage = 'daemon_bin_ring';
			if (res.schema_version == null) res.schema_version = 2;
		}
		return res;
	}).catch(function() {
		return callGetHistoryRpc(r).then(function(res) {
			if (res && typeof res === 'object' && !res.storage) {
				res.storage = 'ucode_json';
			}
			return res;
		});
	});
}

function clearHistoryAccelerated() {
	return daemonFetch('/api/history/clear', 'history_clear', '', {
		method: 'POST',
		timeoutMs: 4000,
		mutating: true,
		headers: { 'Content-Type': 'application/json' },
		body: '{}'
	}).then(function(dRes) {
		return callClearHistory().catch(function() { return null; }).then(function() {
			return dRes || { ok: true };
		});
	}).catch(function(err) {
		if (!shouldFallbackToRpcdOnMutationError(err)) {
			throw err;
		}
		return callClearHistory();
	});
}

function callGetAlerts() {
	return daemonFetch('/api/alerts', 'alerts', '', { timeoutMs: 2000 }).catch(function() {
		return { alerts: [], unacked: 0, schema_version: 2 };
	});
}

function callAckAlert(id) {
	return daemonPostJson('/api/alerts/ack', { id: id }, 'alerts_ack');
}

function callClearAlerts() {
	return daemonPostJson('/api/alerts/clear', {}, 'alerts_clear');
}

var SET_CONFIG_EXTRA_KEYS = [
	'alerts_enabled', 'alert_syslog', 'alert_webhook_url',
	'alert_wan_down', 'alert_new_client', 'alert_doh_threshold',
	'alert_rtt_ms', 'alert_ct_pct', 'clear_clash_secret', 'clash_monitor_enabled'
];

function setConfigAccelerated(enable_dns_log, enable_acct, poll_ms, history_path, disable_flow_offloading, clash_api_url, clash_secret, extraOpts) {
	var params = {};
	if (enable_dns_log !== undefined && enable_dns_log !== null) params.enable_dns_log = enable_dns_log;
	if (enable_acct !== undefined && enable_acct !== null) params.enable_acct = enable_acct;
	if (poll_ms !== undefined && poll_ms !== null) params.poll_ms = poll_ms;
	if (history_path !== undefined && history_path !== null) params.history_path = history_path;
	if (disable_flow_offloading !== undefined && disable_flow_offloading !== null) params.disable_flow_offloading = disable_flow_offloading;
	if (clash_api_url !== undefined && clash_api_url !== null) params.clash_api_url = clash_api_url;
	if (clash_secret !== undefined && clash_secret !== null) {
		params.clash_secret = clash_secret;
	}
	var ex = (extraOpts && typeof extraOpts === 'object') ? extraOpts : {};
	SET_CONFIG_EXTRA_KEYS.forEach(function(k) {
		if (ex[k] !== undefined) params[k] = ex[k];
	});
	return daemonFetch('/api/rpc', 'rpc', '', {
		method: 'POST',
		timeoutMs: 8500,
		mutating: true,
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			method: 'setConfig',
			params: params
		})
	}).then(function(res) {
		return (res && res.result) ? res.result : res;
	}).catch(function(err) {
		if (!shouldFallbackToRpcdOnMutationError(err)) {
			throw err;
		}
		return callSetConfig(
			enable_dns_log, enable_acct, poll_ms, history_path,
			disable_flow_offloading, clash_api_url, clash_secret,
			ex.alerts_enabled, ex.alert_syslog, ex.alert_webhook_url,
			ex.alert_wan_down, ex.alert_new_client, ex.alert_doh_threshold,
			ex.alert_rtt_ms, ex.alert_ct_pct, ex.clear_clash_secret,
			ex.clash_monitor_enabled
		);
	});
}

function callGetSystemPackages() {
	return daemonFetch('/api/rpc', 'rpc', '', {
		method: 'POST',
		timeoutMs: 6000,
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			method: 'getSystemPackages',
			params: {}
		})
	}).then(function(res) {
		return (res && res.result) ? res.result : res;
	}).catch(function() {
		return callGetSystemPackagesRpc();
	});
}

function callInstallSystemPackages(packages, group, updateIndex) {
	var pkgsArg = Array.isArray(packages) ? packages : [];
	var groupArg = group ? String(group) : '';
	var updArg = (updateIndex === undefined) ? true : !!updateIndex;
	return daemonFetch('/api/rpc', 'rpc', '', {
		method: 'POST',
		timeoutMs: 65000,
		mutating: true,
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			method: 'installSystemPackages',
			params: {
				packages: pkgsArg,
				group: groupArg,
				update_index: updArg
			}
		})
	}).then(function(res) {
		return (res && res.result) ? res.result : res;
	}).catch(function(err) {
		if (!shouldFallbackToRpcdOnMutationError(err)) {
			throw err;
		}
		return callInstallSystemPackagesRpc(pkgsArg, groupArg, updArg);
	});
}

function callRemoveSystemPackages(packages) {
	var pkgsArg = Array.isArray(packages) ? packages : [];
	return daemonFetch('/api/rpc', 'rpc', '', {
		method: 'POST',
		timeoutMs: 65000,
		mutating: true,
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			method: 'removeSystemPackages',
			params: {
				packages: pkgsArg
			}
		})
	}).then(function(res) {
		return (res && res.result) ? res.result : res;
	}).catch(function(err) {
		if (!shouldFallbackToRpcdOnMutationError(err)) {
			throw err;
		}
		return callRemoveSystemPackagesRpc(pkgsArg);
	});
}

function callGetFirewallData() {
	return daemonFetch('/api/rpc', 'rpc', '', {
		method: 'POST',
		timeoutMs: 6000,
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			method: 'getFirewallData',
			params: {}
		})
	}).then(function(res) {
		return (res && res.result) ? res.result : res;
	}).catch(function() {
		return callGetFirewallDataRpc();
	});
}

function callToggleFirewallRule(id, enabled) {
	var idArg = (id != null) ? String(id) : '';
	var enArg = !!enabled;
	return daemonFetch('/api/rpc', 'rpc', '', {
		method: 'POST',
		timeoutMs: 16000,
		mutating: true,
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			method: 'toggleFirewallRule',
			params: {
				id: idArg,
				enabled: enArg
			}
		})
	}).then(function(res) {
		return (res && res.result) ? res.result : res;
	}).catch(function(err) {
		if (!shouldFallbackToRpcdOnMutationError(err)) {
			throw err;
		}
		return callToggleFirewallRuleRpc(idArg, enArg);
	});
}

function callSaveFirewallZone(payload) {
	var p = (payload && typeof payload === 'object') ? payload : {};
	var idArg = (p.id != null) ? String(p.id) : '';
	var inArg = (p.input != null) ? String(p.input).toUpperCase() : '';
	var outArg = (p.output != null) ? String(p.output).toUpperCase() : '';
	var fwdArg = (p.forward != null) ? String(p.forward).toUpperCase() : '';
	var masqArg = !!p.masq;
	var mtuArg = !!p.mtu_fix;
	var hasFwdTo = Array.isArray(p.forward_to);
	var fwdToArg = hasFwdTo ? p.forward_to.map(function(x) { return String(x || ''); }).filter(Boolean) : undefined;

	var params = {
		id: idArg,
		input: inArg,
		output: outArg,
		forward: fwdArg,
		masq: masqArg,
		mtu_fix: mtuArg
	};
	if (hasFwdTo) params.forward_to = fwdToArg;

	return daemonFetch('/api/rpc', 'rpc', '', {
		method: 'POST',
		timeoutMs: 16000,
		mutating: true,
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			method: 'saveFirewallZone',
			params: params
		})
	}).then(function(res) {
		return (res && res.result) ? res.result : res;
	}).catch(function(err) {
		if (!shouldFallbackToRpcdOnMutationError(err)) {
			throw err;
		}
		return hasFwdTo
			? callSaveFirewallZoneRpc(idArg, inArg, outArg, fwdArg, masqArg, mtuArg, fwdToArg)
			: callSaveFirewallZoneRpc(idArg, inArg, outArg, fwdArg, masqArg, mtuArg);
	});
}

function callToggleFirewallForwarding(src, dest, enabled) {
	var srcArg = (src != null) ? String(src) : '';
	var destArg = (dest != null) ? String(dest) : '';
	var enArg = !!enabled;
	return daemonFetch('/api/rpc', 'rpc', '', {
		method: 'POST',
		timeoutMs: 16000,
		mutating: true,
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			method: 'toggleFirewallForwarding',
			params: {
				src: srcArg,
				dest: destArg,
				enabled: enArg
			}
		})
	}).then(function(res) {
		return (res && res.result) ? res.result : res;
	}).catch(function(err) {
		if (!shouldFallbackToRpcdOnMutationError(err)) {
			throw err;
		}
		return callToggleFirewallForwardingRpc(srcArg, destArg, enArg);
	});
}

function requestWsTicket(timeoutMs) {
	if (isPreviewMode()) {
		return Promise.resolve('');
	}
	var ms = timeoutMs || 1200;
	if (typeof window === 'undefined' || !window.fetch) {
		return Promise.resolve('');
	}
	var headers = { 'Accept': 'application/json' };
	var sid = getSessionId();
	if (sid) headers['X-Session-Id'] = sid;

	var tryCgiTicket = function() {
		return fetchWithTimeout('/cgi-bin/observatory_api?ep=ws_ticket', {
			method: 'POST',
			credentials: 'same-origin',
			headers: headers
		}, ms).then(function(data) {
			return (data && data.ok && data.ticket) ? String(data.ticket) : '';
		}).catch(function() {
			return '';
		});
	};

	if (window.location && window.location.protocol === 'https:') {
		return tryCgiTicket();
	}

	return fetchWithTimeout(getDaemonBaseUrl() + '/api/ws-ticket', {
		method: 'POST',
		mode: 'cors',
		credentials: 'include',
		headers: headers
	}, ms).then(function(data) {
		if (data && data.ok && data.ticket) return String(data.ticket);
		return tryCgiTicket();
	}).catch(function() {
		return tryCgiTicket();
	});
}

function openDaemonWs(handlers) {
	if (isPreviewMode()) {
		daemonState.wsLastError = 'preview_mode';
		return null;
	}
	if (typeof window === 'undefined' || typeof WebSocket === 'undefined') {
		daemonState.wsLastError = 'ws_unsupported';
		return null;
	}
	if (window.location && window.location.protocol === 'https:') {
		daemonState.wsLastError = 'https_mixed_content';
		return null;
	}
	var closedByCaller = false;
	var connectSeq = 0;
	var ws = null;
	var retryMs = 800;
	var retryTimer = null;
	var pingTimer = null;
	var lastPongMs = Date.now();

	function startPing() {
		if (pingTimer) clearInterval(pingTimer);
		lastPongMs = Date.now();
		pingTimer = setInterval(function() {
			if (!ws || ws.readyState !== WebSocket.OPEN) return;
			// If no pong or message for > 35s, assume dead connection and reconnect
			if (Date.now() - lastPongMs > 35000) {
				try { ws.close(); } catch (_) {}
				return;
			}
			try {
				ws.send(JSON.stringify({ cmd: 'ping' }));
			} catch (_) {}
		}, 15000);
	}

	function stopPing() {
		if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
	}

	function scheduleRetry() {
		if (closedByCaller) return;
		if (retryTimer) clearTimeout(retryTimer);
		retryTimer = setTimeout(connect, retryMs);
		retryMs = Math.min(5000, Math.round(retryMs * 1.5));
	}

	function connect() {
		if (closedByCaller) return;
		var mySeq = ++connectSeq;
		requestWsTicket(1200).then(function(ticket) {
			if (closedByCaller || mySeq !== connectSeq) return;
			var sid = getSessionId();
			var query = ticket
				? ('?ticket=' + encodeURIComponent(ticket))
				: (sid ? ('?session=' + encodeURIComponent(sid)) : '');
			var url = 'ws://' + getDaemonHost() + ':' + daemonState.port + '/ws' + query;
			try {
				ws = new WebSocket(url);
			} catch (e) {
				daemonState.wsLastError = (e && e.message) ? String(e.message) : 'ws_construct_error';
				scheduleRetry();
				return;
			}
			ws.onopen = function() {
				daemonState.active = true;
				daemonState.wsOpen = true;
				daemonState.mode = 'ws';
				daemonState.lastError = '';
				daemonState.wsLastError = '';
				daemonState.wsCloseCode = 0;
				daemonState.authError = false;
				retryMs = 800;
				startPing();
				if (handlers && handlers.onOpen) handlers.onOpen();
			};
			ws.onerror = function() {
				if (!daemonState.wsLastError) {
					daemonState.wsLastError = 'ws_error';
				}
			};
			ws.onmessage = function(ev) {
				lastPongMs = Date.now();
				var msg;
				try { msg = JSON.parse(ev.data); } catch (_) { return; }
				if (msg.type === 'pong') return;
				if (msg.type === 'hello') {
					if (handlers && handlers.onHello) {
						handlers.onHello(msg);
					}
					if (msg.fast && handlers && handlers.onFast) {
						handlers.onFast(mapDaemonFastToLuci(msg.fast), msg.perf || null);
					}
					if (msg.conntrack && handlers && handlers.onConntrack) {
						handlers.onConntrack({
							summary: msg.conntrack.summary || {},
							connections: mapDaemonConnections(msg.conntrack.connections),
							clients: mapDaemonWsClients(msg.conntrack.clients)
						});
					}
					if (msg.dns && handlers && handlers.onDns) {
						handlers.onDns(msg.dns);
					}
					if (msg.slow && handlers && handlers.onSlow) {
						handlers.onSlow(msg.slow);
					}
					if (msg.alerts && handlers && handlers.onAlerts) {
						handlers.onAlerts(msg.alerts);
					}
				} else if (msg.type === 'fast' && msg.data && handlers && handlers.onFast) {
					handlers.onFast(mapDaemonFastToLuci(msg.data), msg.perf || null);
				} else if (msg.type === 'conntrack' && msg.data && handlers && handlers.onConntrack) {
					handlers.onConntrack({
						summary: msg.data.summary || {},
						connections: mapDaemonConnections(msg.data.connections),
						clients: mapDaemonWsClients(msg.data.clients)
					});
				} else if (msg.type === 'dns' && msg.data && handlers && handlers.onDns) {
					handlers.onDns(msg.data);
				} else if (msg.type === 'slow' && msg.data && handlers && handlers.onSlow) {
					handlers.onSlow(msg.data);
				} else if (msg.type === 'alerts' && handlers && handlers.onAlerts) {
					handlers.onAlerts(msg);
				} else if (msg.type === 'proxy_live' && handlers && handlers.onProxyLive) {
					handlers.onProxyLive(msg);
				}
			};
			ws.onclose = function(ev) {
				stopPing();
				daemonState.wsOpen = false;
				var code = (ev && typeof ev.code === 'number') ? ev.code : 0;
				var reason = (ev && ev.reason) ? String(ev.reason) : '';
				daemonState.wsCloseCode = code;
				if (closedByCaller) {
					daemonState.wsLastError = '';
				} else if (code) {
					daemonState.wsLastError = 'close_' + code + (reason ? (':' + reason) : '');
				} else if (!daemonState.wsLastError) {
					daemonState.wsLastError = 'ws_closed';
				}
				if (daemonState.mode === 'ws') daemonState.mode = daemonState.active ? 'http' : 'rpcd';
				ws = null;
				if (handlers && handlers.onClose) {
					try { handlers.onClose(ev); } catch (_) {}
				}
				scheduleRetry();
			};
		});
	}

	connect();
	return {
		isOpen: function() { return !!(ws && ws.readyState === WebSocket.OPEN); },
		setPollMs: function(ms) {
			if (ws && ws.readyState === WebSocket.OPEN) {
				ws.send(JSON.stringify({ cmd: 'set_poll_ms', poll_ms: ms }));
			}
		},
		subscribe: function(channels) {
			if (!Array.isArray(channels)) return;
			if (ws && ws.readyState === WebSocket.OPEN) {
				try {
					ws.send(JSON.stringify({ cmd: 'subscribe', channels: channels }));
				} catch (_) {}
			}
		},
		close: function() {
			closedByCaller = true;
			connectSeq++;
			stopPing();
			daemonState.wsOpen = false;
			if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
			if (ws) { try { ws.close(); } catch (_) {} ws = null; }
		}
	};
}

return baseclass.extend({
	callGetStatus: callGetStatus,
	callGetSnapshot: snapshotAccelerated,
	callSetConfig: setConfigAccelerated,
	callKillConnection: callKillConnection,
	callClearDnsCache: callClearDnsCache,
	callGetHistory: historyAccelerated,
	callClearHistory: clearHistoryAccelerated,
	clearHistoryAccelerated: clearHistoryAccelerated,
	callGetAlerts: callGetAlerts,
	callAckAlert: callAckAlert,
	callClearAlerts: callClearAlerts,
	getDaemonHealth: getDaemonHealth,
	daemonPostJson: daemonPostJson,
	callGetFastStats: fastStatsAccelerated,
	callGetProxyData: proxyDataAccelerated,
	callSetProxyMode: setProxyModeAccelerated,
	callSelectProxyNode: selectProxyNodeAccelerated,
	callTestProxyDelay: testProxyDelayAccelerated,
	callCloseProxyConn: closeProxyConnAccelerated,
	callGetProxyRules: callGetProxyRules,
	callTestProxyDomain: callTestProxyDomain,
	callGetProxyProviders: callGetProxyProviders,
	callUpdateProxyProvider: callUpdateProxyProvider,
	callProxyMaintenance: callProxyMaintenance,
	callCloseProxyConns: callCloseProxyConns,
	callGetProxyLogs: callGetProxyLogs,
	callGetProxyLive: callGetProxyLive,
	setProxyMonitoringEnabled: setProxyMonitoringEnabled,
	callRunOutageTriage: callRunOutageTriage,
	callGetIncidents: incidentsAccelerated,
	callGetSystemPackages: callGetSystemPackages,
	callInstallSystemPackages: callInstallSystemPackages,
	callRemoveSystemPackages: callRemoveSystemPackages,
	callGetFirewallData: callGetFirewallData,
	callToggleFirewallRule: callToggleFirewallRule,
	callSaveFirewallZone: callSaveFirewallZone,
	callToggleFirewallForwarding: callToggleFirewallForwarding,
	openDaemonWs: openDaemonWs,
	getDaemonState: function() { return daemonState; },
	resetDaemonBackoff: resetDaemonBackoff,
	isAuthError: function() { return !!daemonState.authError; },
	setDaemonPort: setDaemonPort,
	isNonClientIp: isNonClientIp,
	buildDnsTimelineBucketsFromQueries: buildDnsTimelineBucketsFromQueries,
	normalizeDaemonDnsStats: normalizeDaemonDnsStats,
	mapDaemonDnsQueries: mapDaemonDnsQueries,
	mapDaemonHelloToSnapshot: mapDaemonHelloToSnapshot
});
