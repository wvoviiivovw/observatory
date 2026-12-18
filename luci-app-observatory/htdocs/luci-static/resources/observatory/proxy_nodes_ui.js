'use strict';
'require baseclass';
'require observatory.ui_kit as ui_kit';
'require ui';
'require observatory.truba_api as truba_api';
'require observatory.utils as utils';
'require observatory.icons as icons';

function toArray(val) {
	if (Array.isArray(val))
		return val.map(function(x) { return String(x || '').trim(); }).filter(Boolean);
	if (val == null || val === '') return [];
	return String(val).split(/[\n,;]+/).map(function(x) { return x.trim(); }).filter(Boolean);
}

function outboundId(ob) {
	return String((ob && (ob.id || ob['.name'] || ob.tag || ob.name)) || '');
}

function isBuiltinOutbound(ob) {
	var id = outboundId(ob).toLowerCase();
	var type = String((ob && ob.type) || '').toLowerCase();
	return id === 'direct' || id === 'blocked' || id === 'block' || type === 'direct' || type === 'block';
}

function isBuiltinKind(ob, kind) {
	var id = outboundId(ob).toLowerCase();
	var type = String((ob && ob.type) || '').toLowerCase();
	return kind === 'direct' ? (id === 'direct' || type === 'direct') : (id === 'blocked' || id === 'block' || type === 'block');
}

function saveResponseError(res, fallback) {
	if (!res || typeof res !== 'object' || Array.isArray(res))
		return fallback || 'Пустой или некорректный ответ RPC';
	if (res.ok !== true)
		return String(res.error || res.message || fallback || 'RPC не подтвердил операцию');
	return '';
}

function refreshAfterSave(helpers) {
	if (!helpers || typeof helpers.fetchTrubaConfig !== 'function') return Promise.resolve();
	try { return Promise.resolve(helpers.fetchTrubaConfig(true)); }
	catch (err) { return Promise.reject(err); }
}

function renderPanel(helpers) {
	if (helpers && typeof helpers.renderSubTabPanel === 'function') helpers.renderSubTabPanel();
}

function buildDropdown(trigger, items, right) {
	return ui_kit.buildPopoverMenu(trigger, items, { right: right }).wrap;
}

function copyText(text) {
	var value = String(text || '');
	if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText)
		return navigator.clipboard.writeText(value);
	return new Promise(function(resolve, reject) {
		var area = document.createElement('textarea');
		area.value = value;
		area.style.position = 'fixed';
		area.style.opacity = '0';
		document.body.appendChild(area);
		area.select();
		try {
			if (!document.execCommand('copy')) throw new Error('copy failed');
			resolve();
		} catch (err) { reject(err); }
		document.body.removeChild(area);
	});
}

function parseSubInfo(raw) {
	if (!raw) return null;
	if (typeof raw === 'object') return raw;
	var s = String(raw).trim();
	if (!s) return null;
	if (s.charAt(0) === '{') {
		try { return JSON.parse(s); } catch (_) {}
	}
	var out = {};
	s.split(/[;,]/).forEach(function(part) {
		var kv = part.split('=');
		if (kv.length !== 2) return;
		var n = Number(kv[1].trim());
		if (isFinite(n)) out[kv[0].trim().toLowerCase()] = n;
	});
	return out;
}

function formatExpireDate(val) {
	var n = Number(val);
	if (!isFinite(n) || n <= 0) return '';
	var d = new Date(n < 1e12 ? n * 1000 : n);
	if (!isFinite(d.getTime())) return '';
	var pad = function(x) { return x < 10 ? '0' + x : String(x); };
	return pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear();
}

function formatDateTime(val) {
	if (val == null || val === '') return '';
	var s = String(val).trim();
	var ts = /^\d+(\.\d+)?$/.test(s) ? Number(s) : Date.parse(s);
	if (!isFinite(ts) || ts <= 0) return s;
	var d = new Date(ts < 1e12 ? ts * 1000 : ts);
	if (!isFinite(d.getTime())) return s;
	var pad = function(x) { return x < 10 ? '0' + x : String(x); };
	return pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

function buildDetourChoices(cfg, excludeId) {
	var list = [{ value: '', label: 'Без цепочки (напрямую в WAN)' }];
	((cfg && cfg.outbounds) || []).forEach(function(o) {
		var id = outboundId(o);
		if (!id || id === excludeId || isBuiltinOutbound(o)) return;
		list.push({ value: id, label: 'Через ' + (o.name || id) + ' (' + (o.type || 'node') + ')' });
	});
	return list;
}

function buildDetourSelect(cfg, draft, excludeId) {
	var select = E('select', { 'class': 'obs-inp' }, buildDetourChoices(cfg, excludeId).map(function(d) {
		return E('option', { 'value': d.value, 'selected': String(draft.detour || '') === d.value ? 'selected' : null }, d.label);
	}));
	select.addEventListener('change', function() { draft.detour = select.value; });
	return select;
}

function uriQueryValue(raw, key) {
	var match = String(raw || '').match(new RegExp('[?&]' + key + '=([^&#]+)', 'i'));
	if (!match) return '';
	try { return decodeURIComponent(match[1]); } catch (_) { return match[1]; }
}

function parseRawJsonObj(ob) {
	if (!ob || !ob.raw_json) return null;
	if (typeof ob.raw_json === 'object' && !Array.isArray(ob.raw_json)) return ob.raw_json;
	var s = String(ob.raw_json).trim();
	if (!s) return null;
	try {
		var parsed = JSON.parse(s);
		return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : null;
	} catch (_) {
		return null;
	}
}

function formatRawJsonText(raw) {
	if (raw == null || raw === '') return '';
	if (typeof raw === 'object' && !Array.isArray(raw)) {
		try { return JSON.stringify(raw, null, 2); } catch (_) { return ''; }
	}
	var s = String(raw).trim();
	if (!s) return '';
	try {
		return JSON.stringify(JSON.parse(s), null, 2);
	} catch (_) {
		return s;
	}
}

function protocolBadgeMeta(rawType) {
	var t = String(rawType || '').toLowerCase();
	if (t === 'direct') return { label: 'Direct', cls: 'direct' };
	if (t === 'block' || t === 'blackhole' || t === 'reject') return { label: 'Block', cls: 'block' };
	if (t === 'vless') return { label: 'VLESS', cls: 'proto' };
	if (t === 'vmess') return { label: 'VMess', cls: 'proto' };
	if (t === 'trojan') return { label: 'Trojan', cls: 'proto' };
	if (t === 'shadowsocks' || t === 'ss') return { label: 'Shadowsocks', cls: 'proto' };
	if (t === 'hysteria2' || t === 'hy2') return { label: 'Hysteria2', cls: 'proto' };
	if (t === 'hysteria' || t === 'hy1' || t === 'hy') return { label: 'Hysteria', cls: 'proto' };
	if (t === 'tuic') return { label: 'TUIC', cls: 'proto' };
	if (t === 'masque') return { label: 'MASQUE', cls: 'proto' };
	if (t === 'anytls') return { label: 'AnyTLS', cls: 'proto' };
	if (t === 'trusttunnel') return { label: 'TrustTunnel', cls: 'proto' };
	if (t === 'shadowtls') return { label: 'ShadowTLS', cls: 'proto' };
	if (t === 'wireguard' || t === 'wg') return { label: 'WireGuard', cls: 'proto' };
	if (t === 'amneziawg' || t === 'awg') return { label: 'AmneziaWG', cls: 'proto' };
	if (t === 'ssh') return { label: 'SSH', cls: 'proto' };
	if (t === 'socks' || t === 'socks5') return { label: 'SOCKS5', cls: 'transport' };
	if (t === 'http') return { label: 'HTTP', cls: 'transport' };
	if (t === 'tor') return { label: 'Tor', cls: 'tls' };
	if (t === 'tailscale') return { label: 'Tailscale', cls: 'proto' };
	if (t === 'naive') return { label: 'NaiveProxy', cls: 'proto' };
	if (t === 'chain') return { label: 'Chain', cls: 'balancer' };
	if (t === 'interface') return { label: 'Interface', cls: 'proto' };
	if (t === 'selector') return { label: 'Selector', cls: 'balancer' };
	if (t === 'urltest') return { label: 'URLTest', cls: 'balancer' };
	return { label: t ? t.toUpperCase() : 'Node', cls: 'proto' };
}

function outboundProtocol(ob) {
	var type = String((ob && ob.type) || '').toLowerCase();
	if (!type && ob && ob.raw_json) {
		var jo = parseRawJsonObj(ob);
		if (jo && jo.type) type = String(jo.type).toLowerCase();
	}
	if (!type && ob && ob.raw_uri) type = String(ob.raw_uri).split(':')[0].toLowerCase();
	return type || 'node';
}

function outboundTags(ob, opts) {
	opts = opts || {};
	var type = outboundProtocol(ob);
	var jsonObj = parseRawJsonObj(ob);
	var tags = [];
	if (isBuiltinKind(ob, 'direct')) {
		tags.push({ text: 'direct', cls: 'direct' }, { text: 'freedom', cls: 'muted' });
	} else if (isBuiltinKind(ob, 'block')) {
		tags.push({ text: 'blocked', cls: 'block' }, { text: 'blackhole', cls: 'muted' });
	} else if (type === 'urltest' || type === 'selector') {
		tags.push({ text: protocolBadgeMeta(type).label, cls: 'balancer' });
	} else if (type === 'interface') {
		tags.push({ text: 'interface', cls: 'proto' });
		var devName = ob.bind_interface || ob.server || '';
		if (devName) tags.push({ text: String(devName), cls: 'net' });
	} else {
		var pm = protocolBadgeMeta(type);
		tags.push({ text: pm.label, cls: pm.cls });
		if (ob && ob.raw_json) tags.push({ text: 'JSON', cls: 'attr' });
		if (type === 'wireguard' && jsonObj && (jsonObj.jc != null || jsonObj.jmin != null || jsonObj.s1 != null || jsonObj.h1 != null))
			tags.push({ text: 'AWG', cls: 'net' });
		if (type === 'masque' && jsonObj && jsonObj.vhttp)
			tags.push({ text: String(jsonObj.vhttp).toLowerCase(), cls: 'transport' });
		var transport = String((ob.transport && ob.transport.type) || (jsonObj && jsonObj.transport && jsonObj.transport.type) || ob.transport || uriQueryValue(ob.raw_uri, 'type') || '').toLowerCase();
		if (transport && (opts.showTcp || transport !== 'tcp')) tags.push({ text: transport, cls: 'transport' });
		else if (opts.showTcp && !transport && (type === 'vless' || type === 'vmess' || type === 'trojan' || type === 'ss' || type === 'shadowsocks'))
			tags.push({ text: 'tcp', cls: 'transport' });
		var tlsObj = ob.tls || (jsonObj && jsonObj.tls) || null;
		var security = String(ob.security || (tlsObj && tlsObj.enabled ? (tlsObj.reality && tlsObj.reality.enabled ? 'reality' : 'tls') : '') || uriQueryValue(ob.raw_uri, 'security') || '').toLowerCase();
		if (security && security !== 'none') tags.push({ text: security, cls: 'tls' });
	}
	var subName = ob.subscription_name || ob.subscription || ob.subscription_id || ob.sub_id;
	if (subName) tags.push({ text: String(subName), cls: opts.mutedSub ? 'muted' : 'net' });
	if (ob.enabled === '0' || ob.enabled === 0 || ob.enabled === false) tags.push({ text: 'off', cls: 'muted' });
	return tags;
}

function outboundAddress(ob) {
	if (isBuiltinOutbound(ob)) return '—';
	var proto = outboundProtocol(ob);
	if (proto === 'urltest' || proto === 'selector')
		return toArray(ob.members).length + ' участников';
	if (proto === 'interface')
		return 'dev: ' + (ob.bind_interface || ob.server || '—');
	var jsonObj = parseRawJsonObj(ob);
	var server = ob.server || (ob.peers && ob.peers[0] && ob.peers[0].address) ||
		(jsonObj && (jsonObj.server || jsonObj.address || (Array.isArray(jsonObj.peers) && jsonObj.peers[0] && (jsonObj.peers[0].address || jsonObj.peers[0].server)))) || '';
	var port = ob.port || ob.server_port || (ob.peers && ob.peers[0] && ob.peers[0].port) ||
		(jsonObj && (jsonObj.server_port || jsonObj.port || (Array.isArray(jsonObj.peers) && jsonObj.peers[0] && jsonObj.peers[0].port))) || '';
	if (server) return String(server) + (port ? ':' + port : '');
	if (proto === 'tailscale' && jsonObj && jsonObj.hostname) return 'ts:' + jsonObj.hostname;
	if (proto === 'tor') return 'tor local';
	if (proto === 'masque' && jsonObj && jsonObj.uri) return String(jsonObj.uri);
	return '—';
}

function countryFlag(code) {
	var cc = String(code || '').trim().toUpperCase();
	if (!/^[A-Z]{2}$/.test(cc) || typeof String.fromCodePoint !== 'function') return '';
	return String.fromCodePoint(127397 + cc.charCodeAt(0), 127397 + cc.charCodeAt(1));
}

function outboundCountry(ob) {
	var code = ob.country_code || ob.countryCode || '';
	var name = ob.country || ob.country_name || '';
	var flag = countryFlag(code);
	if (!name && /^[A-Za-z]{2}$/.test(String(code || ''))) name = String(code).toUpperCase();
	return (flag ? flag + ' ' : '') + (name || '—');
}

function outboundExitIp(ctx, ob) {
	var id = outboundId(ob);
	var name = String(ob.name || id);
	var status = ctx.state.trubaStatus || {};
	var proxy = ctx.state.proxyData || {};
	var maps = [status.exit_ips, status.outbound_ips, proxy.exit_ips, proxy.outbound_ips];
	var value = ob.exit_ip || ob.exitIp || ob.egress_ip || ob.external_ip || '';
	for (var i = 0; !value && i < maps.length; i++) {
		if (maps[i]) value = maps[i][id] || maps[i][name] || '';
	}
	return String(value || '');
}

function outboundTraffic(ctx, ob) {
	var ref = String((ob && ob.ref) || '');
	var id = outboundId(ob);
	var name = String((ob && (ob.name || ob.tag)) || id);
	var rows = (ctx.state.proxyData && Array.isArray(ctx.state.proxyData.by_outbound)) ? ctx.state.proxyData.by_outbound : [];
	for (var i = 0; i < rows.length; i++) {
		var row = rows[i] || {};
		var rowKey = String(row.name || row.tag || row.outbound || '');
		if (!rowKey) continue;
		if (rowKey !== id && rowKey !== name && (!ref || rowKey !== ref)) continue;
		return {
			up: Number(row.ul_bytes != null ? row.ul_bytes : (row.upload_bytes != null ? row.upload_bytes : row.upload)) || 0,
			down: Number(row.dl_bytes != null ? row.dl_bytes : (row.download_bytes != null ? row.download_bytes : row.download)) || 0
		};
	}
	return null;
}

function resolveCompiledClashTag(ctx, ob) {
	if (!ob || typeof ob !== 'object') return '';
	if (ob._compiledClashTag) return String(ob._compiledClashTag);
	var ref = String(ob.ref || '');
	var id = outboundId(ob);
	// Subscription nodes are compiled under their deduplicated tag, not subnode:<id>:<idx>
	if (ref.indexOf('subnode:') === 0) {
		var rawTag = String(ob.tag || ob.name || '').trim();
		if (rawTag) return rawTag;
		var srv = String(ob.server || '').trim();
		var prt = ob.server_port || ob.port || '';
		return srv ? (srv + ':' + prt) : ref;
	}
	// UCI outbounds, endpoints, selectors, urltests, interfaces are always compiled under o.id
	return id || String(ob.tag || ob.name || '');
}

function isProxyCoreReachable(ctx) {
	var st = (ctx && ctx.state) || {};
	var pdata = st.proxyData || {};
	if (pdata.status === 'ok' || pdata.reachable === true) return true;
	if (pdata.nodes_delay && Object.keys(pdata.nodes_delay).length > 0) return true;
	if (Array.isArray(pdata.groups) && pdata.groups.length > 0) return true;
	var ts = st.trubaStatus || {};
	if (ts.running === true || ts.service_running === true) return true;
	return false;
}

function classifyDelayErrorCode(res) {
	if (!res) return 'timeout';
	var raw = String(res.error || res.message || res.msg || '').toLowerCase();
	var httpCode = Number(res.http_code || res.code || 0);
	if (httpCode === 404 || raw.indexOf('404') >= 0 || raw.indexOf('not_found') >= 0 || raw.indexOf('not found') >= 0 || raw.indexOf('proxy not found') >= 0)
		return 'not_found_in_core';
	if (raw.indexOf('interface_down') >= 0 || raw.indexOf('interface_missing') >= 0 || raw.indexOf('invalid_interface') >= 0)
		return 'interface_down';
	if (raw.indexOf('api_offline') >= 0 || raw.indexOf('connection refused') >= 0 || raw.indexOf('not reachable') >= 0 || raw.indexOf('clash api') >= 0 || raw.indexOf('disabled') >= 0 || raw.indexOf('401') >= 0 || raw.indexOf('403') >= 0)
		return 'api_offline';
	if (raw.indexOf('no_server') >= 0)
		return 'no_server';
	return 'timeout';
}

function delayErrorMeta(errCode) {
	switch (String(errCode || 'timeout')) {
	case 'not_found_in_core':
		return { text: 'не в ядре', cls: 'warn', title: 'Исходящий не загружен в активном ядре (нажмите «Применить» или включите его)' };
	case 'api_offline':
		return { text: 'API выкл', cls: 'warn', title: 'Ядро прокси остановлено или Clash API недоступен' };
	case 'interface_down':
		return { text: 'интерф. DOWN', cls: 'err', title: 'Сетевой интерфейс не активен' };
	case 'no_server':
		return { text: 'нет адреса', cls: 'warn', title: 'Не удалось определить адрес сервера для прямого TCP-теста' };
	default:
		return { text: 'timeout', cls: 'err', title: 'Превышено время ожидания ответа (4 с)' };
	}
}

function getStoredDelay(ctx, ob) {
	var ref = String((ob && ob.ref) || '');
	var id = outboundId(ob);
	var clashTag = resolveCompiledClashTag(ctx, ob);
	var name = String((ob && (ob.name || ob.tag)) || id);
	var own = ctx.state.proxyOutboundDelays || {};
	var live = (ctx.state.proxyData && ctx.state.proxyData.nodes_delay) || {};
	var isTcp = (ctx.state.proxyOutboundTestMode === 'tcp');
	if (isTcp) {
		if (ref && own[ref] != null) return own[ref];
		if (own[id] != null) return own[id];
		if (clashTag && own[clashTag] != null) return own[clashTag];
		if (own[name] != null) return own[name];
	}
	// In real/Clash mode (default), prioritize live Clash API nodes_delay by compiled tag so Dashboard & Outbounds stay 100% synced
	if (clashTag && live[clashTag] != null) return live[clashTag];
	if (id && live[id] != null) return live[id];
	if (ref && own[ref] != null) return own[ref];
	if (own[id] != null) return own[id];
	if (clashTag && own[clashTag] != null) return own[clashTag];
	if (ref && live[ref] != null) return live[ref];
	if (own[name] != null) return own[name];
	return live[name];
}

function getStoredDelayError(ctx, ob) {
	var errs = (ctx && ctx.state && ctx.state.proxyOutboundErrors) || {};
	var ref = String((ob && ob.ref) || '');
	var id = outboundId(ob);
	var clashTag = resolveCompiledClashTag(ctx, ob);
	return (ref && errs[ref]) || (clashTag && errs[clashTag]) || (id && errs[id]) || '';
}

function testDelayFromResponse(res) {
	if (!res || res.ok === false || res.status === 'error') return 0;
	var nested = res.result || res.test || {};
	var value = res.delay_ms != null ? res.delay_ms
		: (res.latency_ms != null ? res.latency_ms
			: (res.delay != null ? res.delay
				: (res.latency != null ? res.latency : (nested.delay_ms != null ? nested.delay_ms : nested.delay))));
	var n = Number(value);
	return isFinite(n) && n > 0 ? n : 0;
}

function runOutboundTest(ctx, helpers, ob, quiet) {
	var id = String((ob && ob.ref) || outboundId(ob) || '');
	var clashTag = resolveCompiledClashTag(ctx, ob);
	var label = String((ob && (ob.name || ob.tag)) || id);
	if (!id || isBuiltinOutbound(ob)) return Promise.resolve(null);
	if (!ctx.state.proxyOutboundTesting) ctx.state.proxyOutboundTesting = {};
	if (!ctx.state.proxyOutboundDelays) ctx.state.proxyOutboundDelays = {};
	if (!ctx.state.proxyOutboundErrors) ctx.state.proxyOutboundErrors = {};
	if (ctx.state.proxyOutboundTesting[id]) return Promise.resolve(null);
	var obType = String((ob && ob.type) || '').toLowerCase();
	var rawMode = ctx.state.proxyOutboundTestMode || 'real';
	var mode = (rawMode === 'tcp') ? 'tcp' : 'real';
	var useClashDirect = (mode !== 'tcp' || obType === 'selector' || obType === 'urltest') &&
		typeof helpers.runProxyDelayTest === 'function' && !!clashTag;

	ctx.state.proxyOutboundTesting[id] = true;
	renderPanel(helpers);

	var runPromise;
	if (useClashDirect) {
		runPromise = helpers.runProxyDelayTest(clashTag, { skipFetch: true, timeout: 4000, quiet: true }).then(function(res) {
			var delay = testDelayFromResponse(res);
			var errCode = delay > 0 ? '' : classifyDelayErrorCode(res);
			// If Clash API is offline (core stopped) and not a selector/urltest, fall back cleanly to truba_api direct test
			if (!(delay > 0) && errCode === 'api_offline' && obType !== 'selector' && obType !== 'urltest') {
				return truba_api.testOutbound(id, 'real').then(function(fbRes) {
					var fbDelay = testDelayFromResponse(fbRes);
					var fbErr = fbDelay > 0 ? '' : classifyDelayErrorCode(fbRes);
					return { delay: fbDelay, error: fbErr, raw: fbRes };
				});
			}
			return { delay: delay, error: errCode, raw: res };
		});
	} else {
		runPromise = truba_api.testOutbound(id, mode).then(function(res) {
			var delay = testDelayFromResponse(res);
			var errCode = delay > 0 ? '' : classifyDelayErrorCode(res);
			return { delay: delay, error: errCode, raw: res };
		});
	}

	return runPromise.then(function(outcome) {
		var delay = outcome && outcome.delay > 0 ? outcome.delay : 0;
		var errCode = delay > 0 ? '' : ((outcome && outcome.error) || 'timeout');
		if (!ctx.state.proxyData) ctx.state.proxyData = {};
		if (!ctx.state.proxyData.nodes_delay) ctx.state.proxyData.nodes_delay = {};
		if (useClashDirect) {
			ctx.state.proxyData.nodes_delay[clashTag] = delay;
			delete ctx.state.proxyOutboundDelays[id];
			delete ctx.state.proxyOutboundDelays[clashTag];
		} else {
			ctx.state.proxyOutboundDelays[id] = delay;
			if (clashTag && delay > 0) ctx.state.proxyData.nodes_delay[clashTag] = delay;
		}
		if (errCode) {
			ctx.state.proxyOutboundErrors[id] = errCode;
			if (clashTag) ctx.state.proxyOutboundErrors[clashTag] = errCode;
		} else {
			delete ctx.state.proxyOutboundErrors[id];
			if (clashTag) delete ctx.state.proxyOutboundErrors[clashTag];
		}
		if (!quiet) {
			var meta = delayErrorMeta(errCode);
			ui.addNotification(null, E('p', label + ': ' + (delay > 0 ? Math.round(delay) + ' мс' : meta.text)), delay > 0 ? 'info' : 'warning');
		}
		return outcome ? outcome.raw : null;
	}).catch(function(err) {
		ctx.state.proxyOutboundDelays[id] = 0;
		ctx.state.proxyOutboundErrors[id] = 'api_offline';
		if (!quiet) ui.addNotification(null, E('p', 'Ошибка теста ' + label + ': ' + (err ? err.message : '')), 'danger');
		return null;
	}).then(function(result) {
		delete ctx.state.proxyOutboundTesting[id];
		renderPanel(helpers);
		return result;
	});
}

function saveOutbound(ctx, helpers, payload, label, onSaved) {
	return truba_api.saveOutbound(payload).then(function(res) {
		var error = saveResponseError(res, 'RPC saveOutbound вернул пустой ответ');
		if (error) throw new Error(error);
		ui.addNotification(null, E('p', label || 'Исходящий сохранён'), 'info');
		return refreshAfterSave(helpers).then(function() {
			if (typeof onSaved === 'function') onSaved(res);
			return res;
		});
	}).catch(function(err) {
		ui.addNotification(null, E('p', 'Ошибка сохранения исходящего: ' + (err ? err.message : '')), 'danger');
		return null;
	});
}

function openBuiltinInfo(ob) {
	var direct = isBuiltinKind(ob, 'direct');
	ui_kit.openDialog({
		title: direct ? 'Встроенный Direct' : 'Встроенный Block',
		content: E('div', { 'class': 'xui-alert info' }, direct
			? 'Direct использует freedom и отправляет трафик напрямую в WAN. Этот системный исходящий нельзя удалить или отключить.'
			: 'Blocked использует blackhole и отбрасывает трафик. Этот системный исходящий нельзя удалить или отключить.')
	});
}

var SINGBOX_TEMPLATES = [
	{
		id: 'masque_cf',
		label: 'MASQUE · Cloudflare WARP',
		json: {
			type: 'masque',
			tag: 'warp-masque',
			profile: 'cloudflare',
			vhttp: 'h3',
			server: '162.159.198.1',
			server_port: 443,
			uri: 'https://cloudflareaccess.com',
			private_key: '<ECDSA_P256_PRIVATE_KEY_BASE64>',
			public_key: '<SERVER_PUBLIC_KEY_BASE64>',
			ip: '172.16.0.2',
			ipv6: '2606:4700:110::2',
			mtu: 1280
		}
	},
	{
		id: 'masque_std',
		label: 'MASQUE · Standard (RFC 9484)',
		json: {
			type: 'masque',
			tag: 'masque-std',
			profile: 'standard',
			vhttp: 'auto',
			server: 'masque.example.com',
			server_port: 443,
			uri: 'https://masque.example.com/.well-known/masque/udp/{target_host}/{target_port}/',
			tls: {
				enabled: true,
				server_name: 'masque.example.com',
				alpn: ['h3', 'h2']
			}
		}
	},
	{
		id: 'anytls',
		label: 'AnyTLS',
		json: {
			type: 'anytls',
			tag: 'anytls-node',
			server: 'anytls.example.com',
			server_port: 443,
			password: 'change-me-password',
			idle_session_check_interval: '30s',
			idle_session_timeout: '30s',
			min_idle_session: 0,
			tls: {
				enabled: true,
				server_name: 'anytls.example.com',
				utls: { enabled: true, fingerprint: 'chrome' }
			}
		}
	},
	{
		id: 'trusttunnel',
		label: 'TrustTunnel',
		json: {
			type: 'trusttunnel',
			tag: 'trusttunnel-node',
			server: 'tt.example.com',
			server_port: 443,
			username: 'user',
			password: 'change-me-password',
			tls: {
				enabled: true,
				server_name: 'tt.example.com',
				utls: { enabled: true, fingerprint: 'chrome' }
			}
		}
	},
	{
		id: 'vless_xhttp',
		label: 'VLESS + XHTTP',
		json: {
			type: 'vless',
			tag: 'vless-xhttp',
			server: 'vless.example.com',
			server_port: 443,
			uuid: '00000000-0000-0000-0000-000000000000',
			flow: '',
			transport: {
				type: 'xhttp',
				path: '/xhttp',
				mode: 'auto'
			},
			tls: {
				enabled: true,
				server_name: 'www.google.com',
				utls: { enabled: true, fingerprint: 'chrome' },
				reality: {
					enabled: true,
					public_key: '<REALITY_PUBLIC_KEY>',
					short_id: '<SHORT_ID>'
				}
			}
		}
	},
	{
		id: 'hysteria2',
		label: 'Hysteria2',
		json: {
			type: 'hysteria2',
			tag: 'hy2-node',
			server: 'hy2.example.com',
			server_port: 443,
			up_mbps: 50,
			down_mbps: 200,
			password: 'change-me-password',
			tls: {
				enabled: true,
				server_name: 'hy2.example.com',
				alpn: ['h3']
			}
		}
	},
	{
		id: 'hysteria',
		label: 'Hysteria (v1)',
		json: {
			type: 'hysteria',
			tag: 'hy1-node',
			server: 'hy1.example.com',
			server_port: 443,
			up_mbps: 50,
			down_mbps: 200,
			auth_str: 'change-me-auth',
			protocol: 'udp',
			tls: {
				enabled: true,
				server_name: 'hy1.example.com',
				alpn: ['hysteria']
			}
		}
	},
	{
		id: 'tuic',
		label: 'TUIC',
		json: {
			type: 'tuic',
			tag: 'tuic-node',
			server: 'tuic.example.com',
			server_port: 443,
			uuid: '00000000-0000-0000-0000-000000000000',
			password: 'change-me-password',
			congestion_control: 'bbr',
			udp_relay_mode: 'native',
			tls: {
				enabled: true,
				server_name: 'tuic.example.com',
				alpn: ['h3']
			}
		}
	},
	{
		id: 'shadowtls',
		label: 'ShadowTLS',
		json: {
			type: 'shadowtls',
			tag: 'shadowtls-node',
			server: 'stls.example.com',
			server_port: 443,
			version: 3,
			password: 'change-me-password',
			tls: {
				enabled: true,
				server_name: 'gateway.icloud.com',
				utls: { enabled: true, fingerprint: 'chrome' }
			}
		}
	},
	{
		id: 'amneziawg',
		label: 'AmneziaWG / WireGuard',
		json: {
			type: 'wireguard',
			tag: 'awg-node',
			address: ['10.8.0.2/32'],
			private_key: '<WG_PRIVATE_KEY>',
			peers: [
				{
					address: 'wg.example.com',
					port: 51820,
					public_key: '<PEER_PUBLIC_KEY>',
					allowed_ips: ['0.0.0.0/0', '::/0'],
					persistent_keepalive_interval: 25
				}
			],
			mtu: 1280,
			jc: 4,
			jmin: 40,
			jmax: 70,
			s1: 0,
			s2: 0,
			h1: 1,
			h2: 2,
			h3: 3,
			h4: 4
		}
	},
	{
		id: 'ssh',
		label: 'SSH',
		json: {
			type: 'ssh',
			tag: 'ssh-node',
			server: 'ssh.example.com',
			server_port: 22,
			user: 'root',
			password: 'change-me-password'
		}
	},
	{
		id: 'tailscale',
		label: 'Tailscale (endpoint)',
		json: {
			type: 'tailscale',
			tag: 'tailscale-ep',
			state_directory: '/var/lib/sing-box/tailscale',
			auth_key: 'tskey-auth-...',
			hostname: 'openwrt-router',
			accept_routes: true
		}
	},
	{
		id: 'tor',
		label: 'Tor',
		json: {
			type: 'tor',
			tag: 'tor-node',
			executable_path: '/usr/bin/tor',
			data_directory: '/tmp/truba_proxy/tor',
			options: {
				ClientOnly: '1'
			}
		}
	},
	{
		id: 'socks',
		label: 'SOCKS5 / HTTP',
		json: {
			type: 'socks',
			tag: 'socks-node',
			server: 'proxy.example.com',
			server_port: 1080,
			version: '5',
			username: '',
			password: ''
		}
	}
];

var MIHOMO_YAML_TEMPLATES = [
	{
		id: 'vless_reality',
		label: 'VLESS Reality',
		yaml: [
			'proxies:',
			'  - name: "VLESS Reality"',
			'    type: vless',
			'    server: vless.example.com',
			'    port: 443',
			'    uuid: 00000000-0000-0000-0000-000000000000',
			'    network: tcp',
			'    tls: true',
			'    udp: true',
			'    flow: xtls-rprx-vision',
			'    servername: www.google.com',
			'    client-fingerprint: chrome',
			'    reality-opts:',
			'      public-key: <REALITY_PUBLIC_KEY>',
			'      short-id: "01ab"'
		].join('\n')
	},
	{
		id: 'hysteria2',
		label: 'Hysteria2',
		yaml: [
			'proxies:',
			'  - name: "Hysteria2"',
			'    type: hysteria2',
			'    server: hy2.example.com',
			'    port: 443',
			'    password: change-me-password',
			'    up: "50 Mbps"',
			'    down: "200 Mbps"',
			'    sni: hy2.example.com',
			'    alpn:',
			'      - h3',
			'    skip-cert-verify: false'
		].join('\n')
	},
	{
		id: 'wireguard_awg',
		label: 'WireGuard / AmneziaWG',
		yaml: [
			'name: "AWG WARP"',
			'type: wireguard',
			'private-key: <WG_PRIVATE_KEY>',
			'ip: 172.16.0.2',
			'ipv6: 2606:4700:110::2',
			'mtu: 1280',
			'udp: true',
			'peers:',
			'  - server: 162.159.192.1',
			'    port: 2408',
			'    public-key: <PEER_PUBLIC_KEY>',
			'    allowed-ips: ["0.0.0.0/0", "::/0"]',
			'    persistent-keepalive: 25',
			'amnezia-wg-option:',
			'  jc: 4',
			'  jmin: 40',
			'  jmax: 70',
			'  s1: 0',
			'  s2: 0',
			'  h1: 1',
			'  h2: 2',
			'  h3: 3',
			'  h4: 4'
		].join('\n')
	},
	{
		id: 'masque',
		label: 'MASQUE (WARP)',
		yaml: [
			'name: "MASQUE H3 WARP"',
			'type: masque',
			'server: 162.159.198.1',
			'port: 443',
			'sni: consumer-masque.cloudflareclient.com',
			'private-key: <ECDSA_P256_PRIVATE_KEY_BASE64>',
			'public-key: <SERVER_PUBLIC_KEY_BASE64>',
			'ip: 172.16.0.2',
			'ipv6: 2606:4700:110::2',
			'mtu: 1280',
			'udp: true'
		].join('\n')
	},
	{
		id: 'trojan',
		label: 'Trojan (WS)',
		yaml: [
			'proxies:',
			'  - name: "Trojan WS"',
			'    type: trojan',
			'    server: trojan.example.com',
			'    port: 443',
			'    password: change-me-password',
			'    sni: trojan.example.com',
			'    udp: true',
			'    network: ws',
			'    ws-opts:',
			'      path: /ws',
			'      headers:',
			'        Host: trojan.example.com'
		].join('\n')
	},
	{
		id: 'ss',
		label: 'Shadowsocks',
		yaml: [
			'proxies:',
			'  - name: "Shadowsocks"',
			'    type: ss',
			'    server: ss.example.com',
			'    port: 8388',
			'    cipher: 2022-blake3-aes-128-gcm',
			'    password: <BASE64_KEY>',
			'    udp: true'
		].join('\n')
	},
	{
		id: 'anytls',
		label: 'AnyTLS',
		yaml: [
			'proxies:',
			'  - name: "AnyTLS"',
			'    type: anytls',
			'    server: anytls.example.com',
			'    port: 443',
			'    password: change-me-password',
			'    sni: anytls.example.com',
			'    client-fingerprint: chrome',
			'    idle-session-check-interval: 30',
			'    idle-session-timeout: 30',
			'    min-idle-session: 0',
			'    udp: true'
		].join('\n')
	},
	{
		id: 'tuic',
		label: 'TUIC',
		yaml: [
			'proxies:',
			'  - name: "TUIC"',
			'    type: tuic',
			'    server: tuic.example.com',
			'    port: 443',
			'    uuid: 00000000-0000-0000-0000-000000000000',
			'    password: change-me-password',
			'    congestion-controller: bbr',
			'    udp-relay-mode: native',
			'    sni: tuic.example.com',
			'    alpn: ["h3"]'
		].join('\n')
	},
	{
		id: 'socks5',
		label: 'SOCKS5',
		yaml: [
			'proxies:',
			'  - name: "SOCKS5"',
			'    type: socks5',
			'    server: proxy.example.com',
			'    port: 1080',
			'    username: user',
			'    password: change-me-password',
			'    udp: true'
		].join('\n')
	}
];

var MANUAL_PROTOCOLS = [
	{ value: 'vless', label: 'VLESS' },
	{ value: 'vmess', label: 'VMess' },
	{ value: 'trojan', label: 'Trojan' },
	{ value: 'shadowsocks', label: 'Shadowsocks' },
	{ value: 'hysteria2', label: 'Hysteria2' },
	{ value: 'hysteria', label: 'Hysteria (v1)' },
	{ value: 'tuic', label: 'TUIC' },
	{ value: 'masque', label: 'MASQUE' },
	{ value: 'anytls', label: 'AnyTLS' },
	{ value: 'trusttunnel', label: 'TrustTunnel' },
	{ value: 'shadowtls', label: 'ShadowTLS' },
	{ value: 'wireguard', label: 'WireGuard / AmneziaWG' },
	{ value: 'ssh', label: 'SSH' },
	{ value: 'socks', label: 'SOCKS5' },
	{ value: 'http', label: 'HTTP' },
	{ value: 'tor', label: 'Tor' },
	{ value: 'tailscale', label: 'Tailscale' },
	{ value: 'naive', label: 'NaiveProxy' }
];

var EXTENDED_MANUAL_PROTOCOLS = {
	masque: true, anytls: true, trusttunnel: true, hysteria: true,
	shadowtls: true, ssh: true, wireguard: true, tor: true, tailscale: true, naive: true
};

function hasAwgParams(obj) {
	if (!obj || typeof obj !== 'object') return false;
	return obj.jc != null || obj.jmin != null || obj.jmax != null ||
		obj.s1 != null || obj.s2 != null || obj.h1 != null || obj.h2 != null || obj.h3 != null || obj.h4 != null;
}

function buildEngineCompatAlert(ctx, proto, obj) {
	var p = String(proto || '').toLowerCase();
	var isAwg = p === 'amneziawg' || (p === 'wireguard' && hasAwgParams(obj));
	var isMasque = p === 'masque';
	var isTrustTunnel = p === 'trusttunnel';
	var isXhttp = p === 'vless' && obj && obj.transport && String(obj.transport.type || '').toLowerCase() === 'xhttp';
	if (!isMasque && !isTrustTunnel && !isAwg && !isXhttp) return null;

	var st = (ctx && ctx.state && ctx.state.trubaStatus) || {};
	var eng = (st.engine && typeof st.engine === 'object') ? st.engine : {};
	var variant = String(eng.engine_variant || '').toLowerCase();
	var features = (eng.features && typeof eng.features === 'object') ? eng.features : {};
	var isLx = variant.indexOf('sing-box-lx') >= 0;
	var isExt = variant.indexOf('sing-box-extended') >= 0;

	var msg = '';
	var warn = false;
	if (isTrustTunnel) {
		if (eng.found && !isLx && !features.trusttunnel) {
			warn = true;
			msg = 'TrustTunnel требует движок sing-box-lx (текущий: ' + (eng.engine_variant || 'sing-box') + '). Переключите движок в Настройках ядра.';
		} else {
			msg = 'Примечание: протокол TrustTunnel поддерживается ядром sing-box-lx.';
		}
	} else if (isMasque || isAwg) {
		var featOk = (isMasque && features.masque) || (isAwg && features.amnezia);
		if (eng.found && !isLx && !isExt && !featOk) {
			warn = true;
			msg = 'Протоколы MASQUE / AmneziaWG требуют sing-box-lx или sing-box-extended (текущий: ' + (eng.engine_variant || 'sing-box') + ').';
		} else {
			msg = 'Совместимость: sing-box-lx и sing-box-extended поддерживают MASQUE, AmneziaWG и XHTTP.';
		}
	} else if (isXhttp) {
		if (eng.found && !isLx && !isExt && variant.indexOf('podkop-engine') < 0 && !features.xhttp) {
			warn = true;
			msg = 'Транспорт XHTTP требует sing-box-lx, sing-box-extended или podkop-engine.';
		} else {
			msg = 'Совместимость: транспорт XHTTP поддерживается sing-box-lx и sing-box-extended.';
		}
	}
	return msg ? E('div', { 'class': 'xui-alert ' + (warn ? 'warn' : 'info') }, msg) : null;
}

function initManualDraft(ob, jsonObj) {
	var j = jsonObj || {};
	var tls = (j.tls && typeof j.tls === 'object') ? j.tls : {};
	var reality = (tls.reality && typeof tls.reality === 'object') ? tls.reality : {};
	var utls = (tls.utls && typeof tls.utls === 'object') ? tls.utls : {};
	var tr = (j.transport && typeof j.transport === 'object') ? j.transport : {};
	var peer0 = (Array.isArray(j.peers) && j.peers[0]) ? j.peers[0] : {};
	var obfs = (j.obfs && typeof j.obfs === 'object') ? j.obfs : {};
	var rawType = String((ob && ob.type) || j.type || 'vless').toLowerCase();
	var normType = rawType === 'ss' ? 'shadowsocks' : (rawType === 'amneziawg' ? 'wireguard' : rawType);
	var sec = reality.enabled ? 'reality' : (tls.enabled === false ? 'none' : 'tls');
	var addrArr = Array.isArray(j.address) ? j.address : (typeof j.address === 'string' ? [j.address] : []);
	return {
		type: normType,
		uuid: j.uuid || '',
		flow: j.flow || '',
		password: j.password || '',
		username: j.username || j.user || '',
		method: j.method || '2022-blake3-aes-128-gcm',
		sni: tls.server_name || '',
		insecure: !!tls.insecure,
		utls_fp: utls.fingerprint || 'chrome',
		security: sec,
		reality_pbk: reality.public_key || '',
		reality_sid: reality.short_id || '',
		transport_type: tr.type || 'tcp',
		transport_path: tr.path || tr.service_name || '',
		transport_host: (Array.isArray(tr.host) ? tr.host[0] : tr.host) || '',
		tls_enabled: tls.enabled !== false,
		up_mbps: j.up_mbps != null ? String(j.up_mbps) : '50',
		down_mbps: j.down_mbps != null ? String(j.down_mbps) : '200',
		auth_str: j.auth_str || '',
		hy1_proto: j.protocol || 'udp',
		obfs_type: obfs.type || '',
		obfs_password: obfs.password || '',
		congestion_control: j.congestion_control || 'bbr',
		udp_relay_mode: j.udp_relay_mode || 'native',
		stls_version: j.version != null ? String(j.version) : '3',
		socks_version: j.version != null ? String(j.version) : '5',
		// MASQUE
		masque_profile: j.profile || 'cloudflare',
		masque_vhttp: j.vhttp || (j.profile === 'standard' ? 'auto' : 'h3'),
		masque_uri: j.uri || (j.profile === 'standard' ? 'https://masque.example.com/.well-known/masque/udp/{target_host}/{target_port}/' : 'https://cloudflareaccess.com'),
		masque_private_key: j.private_key || '',
		masque_public_key: j.public_key || '',
		masque_ip: j.ip || '172.16.0.2',
		masque_ipv6: j.ipv6 || '2606:4700:110::2',
		masque_mtu: j.mtu != null ? String(j.mtu) : '1280',
		// AnyTLS
		idle_check: j.idle_session_check_interval || '30s',
		idle_timeout: j.idle_session_timeout || '30s',
		// WireGuard / AWG
		wg_address: addrArr.join(', ') || '10.8.0.2/32',
		wg_private_key: j.private_key || '',
		wg_public_key: peer0.public_key || '',
		wg_preshared_key: peer0.pre_shared_key || '',
		wg_mtu: j.mtu != null ? String(j.mtu) : '1280',
		wg_awg: rawType === 'amneziawg' || hasAwgParams(j),
		wg_jc: j.jc != null ? String(j.jc) : '4',
		wg_jmin: j.jmin != null ? String(j.jmin) : '40',
		wg_jmax: j.jmax != null ? String(j.jmax) : '70',
		wg_s1: j.s1 != null ? String(j.s1) : '0',
		wg_s2: j.s2 != null ? String(j.s2) : '0',
		wg_h1: j.h1 != null ? String(j.h1) : '1',
		wg_h2: j.h2 != null ? String(j.h2) : '2',
		wg_h3: j.h3 != null ? String(j.h3) : '3',
		wg_h4: j.h4 != null ? String(j.h4) : '4',
		// SSH
		ssh_private_key: j.private_key || '',
		// Tor
		tor_exec: j.executable_path || '/usr/bin/tor',
		tor_data: j.data_directory || '/tmp/truba_proxy/tor',
		// Tailscale
		ts_state_dir: j.state_directory || '/var/lib/sing-box/tailscale',
		ts_auth_key: j.auth_key || '',
		ts_hostname: j.hostname || 'openwrt-router',
		ts_accept_routes: j.accept_routes !== false
	};
}

function manualDraftHasExtendedData(draft) {
	var t = String(draft.type || '').toLowerCase();
	if (EXTENDED_MANUAL_PROTOCOLS[t]) return true;
	var m = draft.manual || {};
	if (draft.raw_json) return true;
	return !!(m.uuid || m.password || m.sni || m.reality_pbk || m.username ||
		(m.transport_type && m.transport_type !== 'tcp') || m.obfs_type || m.insecure);
}

function buildManualSingboxJson(draft) {
	var m = draft.manual || {};
	var t = String(draft.type || 'vless').toLowerCase();
	var tag = String(draft.name || '').trim() || t;
	var server = String(draft.server || '').trim();
	var port = Number(draft.port) || 443;
	var out = { type: t, tag: tag };

	if (t !== 'tor' && t !== 'tailscale' && t !== 'wireguard') {
		out.server = server;
		out.server_port = port;
	}
	if (draft.detour) out.detour = draft.detour;
	if (draft.bind_interface) out.bind_interface = draft.bind_interface;

	function makeTls(forceEnabled, defaultAlpn) {
		var tls = { enabled: forceEnabled ? true : !!m.tls_enabled };
		if (!tls.enabled) return null;
		if (m.sni) tls.server_name = String(m.sni).trim();
		else if (server) tls.server_name = server;
		if (m.insecure) tls.insecure = true;
		if (defaultAlpn) tls.alpn = defaultAlpn;
		if (m.utls_fp && t !== 'hysteria2' && t !== 'hysteria' && t !== 'tuic' && t !== 'masque')
			tls.utls = { enabled: true, fingerprint: String(m.utls_fp).trim() };
		return tls;
	}

	if (t === 'vless') {
		out.uuid = String(m.uuid || '').trim();
		if (m.flow) out.flow = String(m.flow).trim();
		if (m.transport_type && m.transport_type !== 'tcp') {
			var tr = { type: m.transport_type };
			if (m.transport_type === 'grpc') tr.service_name = String(m.transport_path || 'grpc').trim();
			else tr.path = String(m.transport_path || '/').trim();
			if (m.transport_host) tr.host = m.transport_type === 'ws' ? { Host: String(m.transport_host).trim() } : String(m.transport_host).trim();
			out.transport = tr;
		}
		if (m.security === 'reality') {
			var rTls = makeTls(true);
			rTls.reality = {
				enabled: true,
				public_key: String(m.reality_pbk || '').trim(),
				short_id: String(m.reality_sid || '').trim()
			};
			out.tls = rTls;
		} else if (m.security === 'tls') {
			out.tls = makeTls(true);
		}
	} else if (t === 'vmess') {
		out.uuid = String(m.uuid || '').trim();
		out.security = 'auto';
		if (m.transport_type && m.transport_type !== 'tcp') {
			out.transport = { type: m.transport_type, path: String(m.transport_path || '/').trim() };
		}
		var vmTls = makeTls(false);
		if (vmTls) out.tls = vmTls;
	} else if (t === 'trojan') {
		out.password = String(m.password || '').trim();
		if (m.transport_type && m.transport_type !== 'tcp') {
			out.transport = { type: m.transport_type, path: String(m.transport_path || '/').trim() };
		}
		out.tls = makeTls(true);
	} else if (t === 'shadowsocks') {
		out.method = String(m.method || '2022-blake3-aes-128-gcm').trim();
		out.password = String(m.password || '').trim();
	} else if (t === 'hysteria2') {
		out.password = String(m.password || '').trim();
		if (Number(m.up_mbps) > 0) out.up_mbps = Number(m.up_mbps);
		if (Number(m.down_mbps) > 0) out.down_mbps = Number(m.down_mbps);
		if (m.obfs_type === 'salamander' && m.obfs_password)
			out.obfs = { type: 'salamander', password: String(m.obfs_password).trim() };
		out.tls = makeTls(true, ['h3']);
	} else if (t === 'hysteria') {
		out.auth_str = String(m.auth_str || m.password || '').trim();
		out.protocol = m.hy1_proto || 'udp';
		if (Number(m.up_mbps) > 0) out.up_mbps = Number(m.up_mbps);
		if (Number(m.down_mbps) > 0) out.down_mbps = Number(m.down_mbps);
		out.tls = makeTls(true, ['hysteria']);
	} else if (t === 'tuic') {
		out.uuid = String(m.uuid || '').trim();
		out.password = String(m.password || '').trim();
		out.congestion_control = m.congestion_control || 'bbr';
		out.udp_relay_mode = m.udp_relay_mode || 'native';
		out.tls = makeTls(true, ['h3']);
	} else if (t === 'masque') {
		out.profile = m.masque_profile || 'cloudflare';
		out.vhttp = m.masque_vhttp || (out.profile === 'standard' ? 'auto' : 'h3');
		if (m.masque_uri) out.uri = String(m.masque_uri).trim();
		if (out.profile === 'cloudflare') {
			if (m.masque_private_key) out.private_key = String(m.masque_private_key).trim();
			if (m.masque_public_key) out.public_key = String(m.masque_public_key).trim();
			if (m.masque_ip) out.ip = String(m.masque_ip).trim();
			if (m.masque_ipv6) out.ipv6 = String(m.masque_ipv6).trim();
			if (Number(m.masque_mtu) > 0) out.mtu = Number(m.masque_mtu);
		} else {
			out.tls = makeTls(true, ['h3', 'h2']);
		}
	} else if (t === 'anytls') {
		out.password = String(m.password || '').trim();
		out.idle_session_check_interval = String(m.idle_check || '30s').trim();
		out.idle_session_timeout = String(m.idle_timeout || '30s').trim();
		out.tls = makeTls(true);
	} else if (t === 'trusttunnel') {
		out.username = String(m.username || '').trim();
		out.password = String(m.password || '').trim();
		out.tls = makeTls(true);
	} else if (t === 'shadowtls') {
		out.version = Number(m.stls_version) || 3;
		out.password = String(m.password || '').trim();
		out.tls = makeTls(true);
	} else if (t === 'wireguard') {
		out.address = toArray(m.wg_address || '10.8.0.2/32');
		out.private_key = String(m.wg_private_key || '').trim();
		out.peers = [{
			address: server,
			port: Number(draft.port) || 51820,
			public_key: String(m.wg_public_key || '').trim(),
			allowed_ips: ['0.0.0.0/0', '::/0'],
			persistent_keepalive_interval: 25
		}];
		if (m.wg_preshared_key) out.peers[0].pre_shared_key = String(m.wg_preshared_key).trim();
		if (Number(m.wg_mtu) > 0) out.mtu = Number(m.wg_mtu);
		if (m.wg_awg) {
			out.jc = Number(m.wg_jc) || 0;
			out.jmin = Number(m.wg_jmin) || 0;
			out.jmax = Number(m.wg_jmax) || 0;
			out.s1 = Number(m.wg_s1) || 0;
			out.s2 = Number(m.wg_s2) || 0;
			out.h1 = Number(m.wg_h1) || 0;
			out.h2 = Number(m.wg_h2) || 0;
			out.h3 = Number(m.wg_h3) || 0;
			out.h4 = Number(m.wg_h4) || 0;
		}
	} else if (t === 'ssh') {
		out.user = String(m.username || 'root').trim();
		if (m.password) out.password = String(m.password);
		if (m.ssh_private_key) out.private_key = String(m.ssh_private_key).trim();
	} else if (t === 'socks') {
		out.version = String(m.socks_version || '5');
		if (m.username) out.username = String(m.username).trim();
		if (m.password) out.password = String(m.password);
	} else if (t === 'http') {
		if (m.username) out.username = String(m.username).trim();
		if (m.password) out.password = String(m.password);
		var httpTls = makeTls(false);
		if (httpTls) out.tls = httpTls;
	} else if (t === 'tor') {
		out.executable_path = String(m.tor_exec || '/usr/bin/tor').trim();
		out.data_directory = String(m.tor_data || '/tmp/truba_proxy/tor').trim();
		out.options = { ClientOnly: '1' };
	} else if (t === 'tailscale') {
		out.state_directory = String(m.ts_state_dir || '/var/lib/sing-box/tailscale').trim();
		if (m.ts_auth_key) out.auth_key = String(m.ts_auth_key).trim();
		if (m.ts_hostname) out.hostname = String(m.ts_hostname).trim();
		out.accept_routes = !!m.ts_accept_routes;
	} else if (t === 'naive') {
		out.username = String(m.username || '').trim();
		out.password = String(m.password || '').trim();
		out.tls = makeTls(true);
	}
	return out;
}

function buildBindInterfaceSelect(cfg, draft, onChange) {
	var list = Array.isArray(cfg && cfg.system_interfaces) ? cfg.system_interfaces : [];
	var opts = [{ value: '', label: 'Не привязывать (по умолчанию)' }];
	var seen = { '': true };
	list.forEach(function(ifc) {
		if (!ifc || !ifc.device || seen[ifc.device]) return;
		seen[ifc.device] = true;
		opts.push({ value: ifc.device, label: ifc.device + (ifc.type ? (' · ' + ifc.type) : '') });
	});
	var cur = String(draft.bind_interface || '').trim();
	if (cur && !seen[cur]) opts.push({ value: cur, label: cur + ' (текущий)' });
	var sel = E('select', { 'class': 'obs-inp' }, opts.map(function(item) {
		return E('option', { 'value': item.value, 'selected': cur === item.value ? 'selected' : null }, item.label);
	}));
	sel.addEventListener('change', function() {
		draft.bind_interface = sel.value;
		if (typeof onChange === 'function') onChange(sel.value);
	});
	return sel;
}

function openOutboundEditor(ctx, helpers, editOb) {
	var cfg = ctx.state.trubaConfig || {};
	var editing = !!editOb;
	var ob = editOb || {};
	var jsonObj = parseRawJsonObj(ob);
	var hasRawJson = !!(ob.raw_json && String(ob.raw_json).trim());
	var initProto = outboundProtocol(ob);
	var initServer = ob.server || (jsonObj && (jsonObj.server || jsonObj.address || (Array.isArray(jsonObj.peers) && jsonObj.peers[0] && (jsonObj.peers[0].address || jsonObj.peers[0].server)))) || '';
	var initPort = ob.port || ob.server_port || (jsonObj && (jsonObj.server_port || jsonObj.port || (Array.isArray(jsonObj.peers) && jsonObj.peers[0] && jsonObj.peers[0].port))) || '';
	var draft = {
		id: outboundId(ob),
		name: ob.name || ob.tag || (jsonObj && jsonObj.tag) || '',
		enabled: ob.enabled !== '0' && ob.enabled !== false && ob.enabled !== 0,
		type: initProto,
		raw_uri: ob.raw_uri || '',
		raw_json: hasRawJson ? formatRawJsonText(ob.raw_json) : '',
		raw_yaml: '',
		server: initServer,
		port: initPort,
		bind_interface: ob.bind_interface || (jsonObj && jsonObj.bind_interface) || (initProto === 'interface' ? (ob.server || '') : ''),
		detour: ob.detour || (jsonObj && jsonObj.detour) || '',
		group_mode: ob.group_mode === 'selector' || ob.type === 'selector' ? 'selector' : 'urltest',
		members: toArray(ob.members),
		manual: initManualDraft(ob, jsonObj)
	};
	var mode = draft.type === 'interface'
		? 'interface'
		: (draft.type === 'urltest' || draft.type === 'selector'
			? 'group'
			: (hasRawJson
				? 'json'
				: (draft.raw_uri ? 'uri' : (editing && (draft.server || draft.type === 'tor' || draft.type === 'tailscale') ? 'manual' : 'uri'))));
	var parseTimer = null;
	var parseSeq = 0;
	var lastParsedUriOutbound = null;
	var yamlParseTimer = null;
	var yamlParseSeq = 0;
	var lastParsedYamlRes = null;
	var saving = false;
	var saveBtn = E('button', { 'type': 'button', 'class': 'xui-btn primary' }, editing ? 'Сохранить' : 'Добавить');
	var modal = ui_kit.openDialog({
		title: editing ? 'Редактировать исходящий' : 'Добавить исходящий',
		wide: true,
		footer: [
			E('button', { 'type': 'button', 'class': 'xui-btn ghost', 'click': function() { if (!saving) modal.close(); } }, 'Отмена'),
			saveBtn
		],
		onClose: function() {
			if (parseTimer) clearTimeout(parseTimer);
			if (yamlParseTimer) clearTimeout(yamlParseTimer);
		}
	});

	function setSaving(value) {
		saving = value;
		saveBtn.disabled = value;
		saveBtn.textContent = value ? 'Сохранение…' : (editing ? 'Сохранить' : 'Добавить');
	}

	function basePayload() {
		return {
			id: draft.id || undefined,
			name: String(draft.name || '').trim(),
			enabled: draft.enabled ? '1' : '0',
			detour: draft.detour || ''
		};
	}

	function persist(payload) {
		if (!payload.name) {
			ui.addNotification(null, E('p', 'Укажите название исходящего'), 'warning');
			return;
		}
		setSaving(true);
		saveOutbound(ctx, helpers, payload, 'Исходящий «' + payload.name + '» сохранён', function() { modal.close(); }).then(function() {
			setSaving(false);
		});
	}

	function switchToJsonWithObj(obj) {
		if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
		var copy = Object.assign({}, obj);
		if (String(draft.name || '').trim()) copy.tag = String(draft.name).trim();
		else if (copy.tag) draft.name = String(copy.tag);
		if (draft.detour) copy.detour = draft.detour;
		if (draft.bind_interface) copy.bind_interface = draft.bind_interface;
		draft.raw_json = JSON.stringify(copy, null, 2);
		mode = 'json';
		renderBody();
	}

	function renderUriMode(host) {
		var raw = E('textarea', {
			'class': 'obs-inp obs-px-textarea obs-mono',
			'rows': '4',
			'placeholder': 'vless://, vmess://, trojan://, ss://, hysteria2://, hysteria://, tuic://, anytls://, socks://, http://, WireGuard / AmneziaWG конфиг или JSON {...}'
		}, draft.raw_uri);
		var previewHost = E('div', {});
		var toJsonBtn = E('button', {
			'type': 'button',
			'class': 'xui-btn',
			'title': 'Конвертировать ссылку в редактируемый sing-box JSON',
			'click': function() {
				var value = String(draft.raw_uri || '').trim();
				if (!value) {
					draft.raw_json = JSON.stringify(SINGBOX_TEMPLATES[0].json, null, 2);
					mode = 'json';
					renderBody();
					return;
				}
				if (value.charAt(0) === '{') {
					try {
						var directObj = JSON.parse(value);
						if (directObj && typeof directObj === 'object' && !Array.isArray(directObj)) {
							switchToJsonWithObj(directObj);
							return;
						}
					} catch (_) {}
				}
				if (lastParsedUriOutbound) {
					switchToJsonWithObj(lastParsedUriOutbound);
					return;
				}
				toJsonBtn.disabled = true;
				truba_api.parseUri(value).then(function(res) {
					toJsonBtn.disabled = false;
					if (!res || res.ok !== true || !res.outbound) throw new Error((res && res.error) || 'Не удалось разобрать ссылку');
					if (!draft.name && res.name) draft.name = res.name;
					switchToJsonWithObj(res.outbound);
				}).catch(function(err) {
					toJsonBtn.disabled = false;
					ui.addNotification(null, E('p', 'Ошибка конвертации в JSON: ' + (err ? err.message : '')), 'warning');
				});
			}
		}, 'Открыть в JSON-редакторе');

		raw.addEventListener('input', function() {
			draft.raw_uri = raw.value;
			lastParsedUriOutbound = null;
			if (parseTimer) clearTimeout(parseTimer);
			parseTimer = setTimeout(parsePreview, 350);
		});

		function parsePreview() {
			var value = String(draft.raw_uri || '').trim();
			var seq = ++parseSeq;
			if (!value) {
				lastParsedUriOutbound = null;
				previewHost.innerHTML = '';
				previewHost.appendChild(E('div', { 'class': 'xui-alert info' }, 'Вставьте ссылку для автоматического разбора и предпросмотра.'));
				return;
			}
			if (value.charAt(0) === '{') {
				try {
					var rawObj = JSON.parse(value);
					if (rawObj && typeof rawObj === 'object' && !Array.isArray(rawObj)) {
						lastParsedUriOutbound = rawObj;
						previewHost.innerHTML = '';
						previewHost.appendChild(E('div', { 'class': 'xui-alert info' }, [
							E('span', {}, 'Обнаружен JSON-объект sing-box — нажмите «Открыть в JSON-редакторе» для редактирования и сохранения.')
						]));
						return;
					}
				} catch (_) {}
			}
			previewHost.innerHTML = '';
			previewHost.appendChild(E('div', { 'class': 'xui-alert info' }, 'Разбор ссылки…'));
			truba_api.parseUri(value).then(function(res) {
				if (seq !== parseSeq) return;
				previewHost.innerHTML = '';
				if (!res || res.ok !== true) {
					lastParsedUriOutbound = null;
					previewHost.appendChild(E('div', { 'class': 'xui-alert err' }, (res && res.error) || 'Не удалось разобрать ссылку'));
					return;
				}
				var parsed = res.outbound || {};
				lastParsedUriOutbound = parsed;
				draft.type = res.type || parsed.type || draft.type;
				draft.server = parsed.server || (parsed.peers && parsed.peers[0] && parsed.peers[0].address) || '';
				draft.port = parsed.server_port || parsed.port || (parsed.peers && parsed.peers[0] && parsed.peers[0].port) || '';
				if (!draft.name && res.name) draft.name = res.name;
				var pm = protocolBadgeMeta(draft.type);
				previewHost.appendChild(E('div', { 'class': 'xui-card' }, [
					E('div', { 'class': 'xui-card-head' }, [
						E('strong', {}, res.name || parsed.tag || draft.name || 'Предпросмотр'),
						E('span', { 'class': 'xui-tag ' + pm.cls }, pm.label)
					]),
					E('div', { 'class': 'xui-card-body' }, [
						E('div', { 'class': 'xui-node-meta', 'style': 'margin-bottom:10px;' }, outboundTags({
							type: draft.type,
							raw_uri: value,
							transport: parsed.transport,
							tls: parsed.tls
						}).map(function(tag) { return E('span', { 'class': 'xui-tag ' + tag.cls }, tag.text); })),
						E('pre', { 'class': 'obs-mono obs-px-code-block', 'style': 'max-height:230px;overflow:auto;margin:0;' }, JSON.stringify(parsed, null, 2))
					])
				]));
			}).catch(function(err) {
				if (seq !== parseSeq) return;
				lastParsedUriOutbound = null;
				previewHost.innerHTML = '';
				previewHost.appendChild(E('div', { 'class': 'xui-alert err' }, err ? err.message : 'Ошибка parseUri'));
			});
		}

		var nameIn = E('input', { 'type': 'text', 'class': 'obs-inp', 'value': draft.name, 'placeholder': 'Название узла' });
		nameIn.addEventListener('input', function() { draft.name = nameIn.value; });
		host.appendChild(E('div', { 'class': 'xui-form' }, [
			ui_kit.formRow('Ссылка / URI', raw),
			ui_kit.formRow('Название', nameIn),
			ui_kit.formRow('Detour', buildDetourSelect(cfg, draft, draft.id), 'Необязательная цепочка через другой исходящий.'),
			ui_kit.formRow('Состояние', ui_kit.makeSwitch({ checked: draft.enabled, onChange: function(next) { draft.enabled = next; } })),
			ui_kit.formRow('Действия', E('div', { 'class': 'xui-toolbar-left' }, [toJsonBtn])),
			previewHost
		]));
		parsePreview();
	}

	function renderJsonMode(host) {
		var tplSel = E('select', { 'class': 'xui-select obs-inp' }, SINGBOX_TEMPLATES.map(function(tpl) {
			return E('option', { 'value': tpl.id }, tpl.label);
		}));
		var nameIn = E('input', { 'type': 'text', 'class': 'xui-input obs-inp', 'value': draft.name, 'placeholder': 'Опционально — синхронизируется с tag' });
		var jsonArea = E('textarea', {
			'class': 'obs-inp obs-px-textarea obs-mono',
			'rows': '13',
			'spellcheck': 'false',
			'placeholder': '{\n  "type": "masque",\n  "tag": "warp-masque",\n  ...\n}'
		}, draft.raw_json);
		var statusHost = E('div', {});
		var compatHost = E('div', {});

		function syncStatusAndCompat() {
			var txt = String(jsonArea.value || '').trim();
			draft.raw_json = jsonArea.value;
			statusHost.innerHTML = '';
			compatHost.innerHTML = '';
			if (!txt) {
				statusHost.appendChild(E('div', { 'class': 'xui-alert info' }, 'Вставьте объект sing-box JSON или выберите готовый шаблон выше.'));
				return;
			}
			try {
				var parsed = JSON.parse(txt);
				if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
					statusHost.appendChild(E('div', { 'class': 'xui-alert err' }, 'Ожидается JSON-объект {...}, а не массив или примитив.'));
					return;
				}
				var pType = String(parsed.type || '').trim().toLowerCase();
				if (!pType) {
					statusHost.appendChild(E('div', { 'class': 'xui-alert warn' }, 'JSON валиден, но отсутствует обязательное поле "type".'));
					return;
				}
				var pm = protocolBadgeMeta(pType);
				var srv = parsed.server || parsed.address || (Array.isArray(parsed.peers) && parsed.peers[0] && (parsed.peers[0].address || parsed.peers[0].server)) || '';
				var prt = parsed.server_port || parsed.port || (Array.isArray(parsed.peers) && parsed.peers[0] && parsed.peers[0].port) || '';
				var epText = srv ? (String(srv) + (prt ? ':' + prt : '')) : (parsed.uri || parsed.hostname || (pType === 'tor' ? 'tor local' : 'без адреса'));
				statusHost.appendChild(E('div', { 'class': 'xui-alert info', 'style': 'justify-content:space-between;flex-wrap:wrap;gap:8px;' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
						E('span', { 'class': 'xui-tag ' + pm.cls }, pm.label),
						E('span', { 'class': 'obs-mono' }, epText),
						parsed.tag ? E('span', { 'class': 'xui-tag muted' }, 'tag: ' + String(parsed.tag)) : null
					].filter(Boolean)),
					E('span', { 'class': 'xui-tag direct' }, 'JSON валиден')
				]));
				var compatEl = buildEngineCompatAlert(ctx, pType, parsed);
				if (compatEl) compatHost.appendChild(compatEl);
			} catch (err) {
				statusHost.appendChild(E('div', { 'class': 'xui-alert err' }, 'Ошибка JSON: ' + (err ? err.message : 'синтаксическая ошибка')));
			}
		}

		var applyTplBtn = E('button', {
			'type': 'button',
			'class': 'xui-btn',
			'click': function() {
				var tpl = SINGBOX_TEMPLATES.filter(function(item) { return item.id === tplSel.value; })[0];
				if (!tpl) return;
				var copy = JSON.parse(JSON.stringify(tpl.json));
				if (String(draft.name || '').trim()) copy.tag = String(draft.name).trim();
				else {
					draft.name = copy.tag || tpl.label;
					nameIn.value = draft.name;
				}
				if (draft.detour) copy.detour = draft.detour;
				if (draft.bind_interface) copy.bind_interface = draft.bind_interface;
				jsonArea.value = JSON.stringify(copy, null, 2);
				syncStatusAndCompat();
			}
		}, 'Применить шаблон');

		var formatBtn = E('button', {
			'type': 'button',
			'class': 'xui-btn ghost',
			'click': function() {
				try {
					var parsed = JSON.parse(String(jsonArea.value || '').trim());
					if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
						throw new Error('Ожидается JSON-объект {...}');
					jsonArea.value = JSON.stringify(parsed, null, 2);
					syncStatusAndCompat();
				} catch (err) {
					ui.addNotification(null, E('p', 'Невозможно отформатировать: ' + (err ? err.message : '')), 'warning');
				}
			}
		}, 'Форматировать');

		nameIn.addEventListener('input', function() {
			draft.name = nameIn.value;
			try {
				var parsed = JSON.parse(String(jsonArea.value || '').trim());
				if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
					if (String(nameIn.value || '').trim()) parsed.tag = String(nameIn.value).trim();
					else delete parsed.tag;
					jsonArea.value = JSON.stringify(parsed, null, 2);
					syncStatusAndCompat();
				}
			} catch (_) {}
		});

		jsonArea.addEventListener('input', function() {
			try {
				var parsed = JSON.parse(String(jsonArea.value || '').trim());
				if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
					if (parsed.tag && !String(nameIn.value || '').trim()) {
						draft.name = String(parsed.tag);
						nameIn.value = draft.name;
					}
				}
			} catch (_) {}
			syncStatusAndCompat();
		});

		var detourSel = buildDetourSelect(cfg, draft, draft.id);
		detourSel.addEventListener('change', function() {
			try {
				var parsed = JSON.parse(String(jsonArea.value || '').trim());
				if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
					if (draft.detour) parsed.detour = draft.detour;
					else delete parsed.detour;
					jsonArea.value = JSON.stringify(parsed, null, 2);
					syncStatusAndCompat();
				}
			} catch (_) {}
		});

		var bindIfSel = buildBindInterfaceSelect(cfg, draft, function(val) {
			try {
				var parsed = JSON.parse(String(jsonArea.value || '').trim());
				if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
					if (val) parsed.bind_interface = val;
					else delete parsed.bind_interface;
					jsonArea.value = JSON.stringify(parsed, null, 2);
					syncStatusAndCompat();
				}
			} catch (_) {}
		});

		host.appendChild(E('div', { 'class': 'xui-form' }, [
			ui_kit.formRow('Шаблон', E('div', { 'class': 'xui-toolbar-left', 'style': 'width:100%;flex-wrap:wrap;gap:8px;' }, [
				E('div', { 'style': 'flex:1 1 220px;min-width:0;' }, tplSel),
				applyTplBtn,
				formatBtn
			]), '14 готовых шаблонов sing-box (MASQUE, AnyTLS, TrustTunnel, XHTTP, AWG и др.).'),
			ui_kit.formRow('JSON (sing-box)', jsonArea),
			statusHost,
			compatHost,
			ui_kit.formRow('Название', nameIn, 'Если заполнено — задаёт имя узла и синхронизируется с tag.'),
			ui_kit.formRow('Detour', detourSel, 'Необязательная цепочка через другой исходящий.'),
			ui_kit.formRow('Bind Interface', bindIfSel, 'Необязательная привязка исходящих соединений к интерфейсу.'),
			ui_kit.formRow('Состояние', ui_kit.makeSwitch({ checked: draft.enabled, onChange: function(next) { draft.enabled = next; } }))
		]));
		syncStatusAndCompat();
	}

	function renderYamlMode(host) {
		var tplSel = E('select', { 'class': 'xui-select obs-inp' }, MIHOMO_YAML_TEMPLATES.map(function(tpl) {
			return E('option', { 'value': tpl.id }, tpl.label);
		}));
		var nameIn = E('input', { 'type': 'text', 'class': 'xui-input obs-inp', 'value': draft.name, 'placeholder': 'Опционально — синхронизируется с name в YAML' });
		nameIn.addEventListener('input', function() { draft.name = nameIn.value; });
		var yamlArea = E('textarea', {
			'class': 'obs-inp obs-px-textarea obs-mono',
			'style': 'width:100%;box-sizing:border-box;',
			'rows': '13',
			'spellcheck': 'false',
			'placeholder': 'proxies:\n  - name: "My Node"\n    type: vless\n    server: example.com\n    port: 443\n    uuid: 00000000-0000-0000-0000-000000000000\n    tls: true'
		}, draft.raw_yaml);
		var statusHost = E('div', {});
		var compatHost = E('div', {});
		var previewHost = E('div', {});

		function parseYamlPreview() {
			var txt = String(yamlArea.value || '').trim();
			draft.raw_yaml = yamlArea.value;
			var seq = ++yamlParseSeq;
			statusHost.innerHTML = '';
			compatHost.innerHTML = '';
			previewHost.innerHTML = '';
			if (!txt) {
				lastParsedYamlRes = null;
				statusHost.appendChild(E('div', { 'class': 'xui-alert info' }, 'Вставьте Mihomo / Clash YAML (блок proxies: или отдельный узел) или выберите готовый шаблон выше.'));
				return;
			}
			statusHost.appendChild(E('div', { 'class': 'xui-alert info' }, 'Разбор YAML…'));
			truba_api.parseUri(txt).then(function(res) {
				if (seq !== yamlParseSeq) return;
				statusHost.innerHTML = '';
				compatHost.innerHTML = '';
				previewHost.innerHTML = '';
				if (!res || res.ok !== true || !res.outbound) {
					lastParsedYamlRes = null;
					statusHost.appendChild(E('div', { 'class': 'xui-alert err' }, (res && res.error) || 'Не удалось разобрать Mihomo YAML'));
					return;
				}
				lastParsedYamlRes = res;
				var parsed = res.outbound;
				var list = Array.isArray(res.outbounds) && res.outbounds.length ? res.outbounds : [parsed];
				var count = (res.meta && Number(res.meta.count)) || list.length;
				var pType = String(res.type || parsed.type || '').toLowerCase();
				var pm = protocolBadgeMeta(pType);
				var srv = parsed.server || (Array.isArray(parsed.peers) && parsed.peers[0] && (parsed.peers[0].address || parsed.peers[0].server)) || '';
				var prt = parsed.server_port || parsed.port || (Array.isArray(parsed.peers) && parsed.peers[0] && parsed.peers[0].port) || '';
				var epText = srv ? (String(srv) + (prt ? ':' + prt : '')) : 'без адреса';
				if (!String(nameIn.value || '').trim() && count === 1 && (res.name || parsed.tag)) {
					draft.name = String(res.name || parsed.tag);
					nameIn.value = draft.name;
				}
				statusHost.appendChild(E('div', { 'class': 'xui-alert info', 'style': 'justify-content:space-between;flex-wrap:wrap;gap:8px;' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
						E('span', { 'class': 'xui-tag ' + pm.cls }, pm.label),
						E('span', { 'class': 'obs-mono' }, epText),
						count > 1 ? E('span', { 'class': 'xui-tag net' }, count + ' узлов') : null,
						(count === 1 && parsed.tag) ? E('span', { 'class': 'xui-tag muted' }, 'tag: ' + String(parsed.tag)) : null
					].filter(Boolean)),
					E('span', { 'class': 'xui-tag direct' }, count > 1 ? 'Импорт всех узлов (' + count + ')' : 'YAML распознан')
				]));
				var compatEl = buildEngineCompatAlert(ctx, pType, parsed);
				if (compatEl) compatHost.appendChild(compatEl);
				var previewJson = count > 1 ? list : parsed;
				previewHost.appendChild(E('div', { 'class': 'xui-card' }, [
					E('div', { 'class': 'xui-card-head' }, [
						E('strong', {}, count > 1 ? ('Предпросмотр sing-box JSON (' + count + ' узлов)') : ('Предпросмотр sing-box JSON: ' + (res.name || parsed.tag || pm.label))),
						E('span', { 'class': 'xui-tag ' + pm.cls }, pm.label)
					]),
					E('div', { 'class': 'xui-card-body' }, [
						E('pre', { 'class': 'obs-mono obs-px-code-block', 'style': 'max-height:230px;overflow:auto;margin:0;' }, JSON.stringify(previewJson, null, 2))
					])
				]));
			}).catch(function(err) {
				if (seq !== yamlParseSeq) return;
				lastParsedYamlRes = null;
				statusHost.innerHTML = '';
				statusHost.appendChild(E('div', { 'class': 'xui-alert err' }, err ? err.message : 'Ошибка разбора YAML'));
			});
		}

		yamlArea.addEventListener('input', function() {
			draft.raw_yaml = yamlArea.value;
			lastParsedYamlRes = null;
			if (yamlParseTimer) clearTimeout(yamlParseTimer);
			yamlParseTimer = setTimeout(parseYamlPreview, 350);
		});

		var applyTplBtn = E('button', {
			'type': 'button',
			'class': 'xui-btn',
			'click': function() {
				var tpl = MIHOMO_YAML_TEMPLATES.filter(function(item) { return item.id === tplSel.value; })[0];
				if (!tpl) return;
				yamlArea.value = tpl.yaml;
				draft.raw_yaml = tpl.yaml;
				lastParsedYamlRes = null;
				if (yamlParseTimer) clearTimeout(yamlParseTimer);
				parseYamlPreview();
			}
		}, 'Применить шаблон');

		var toJsonBtn = E('button', {
			'type': 'button',
			'class': 'xui-btn',
			'title': 'Конвертировать Mihomo YAML в редактируемый sing-box JSON',
			'click': function() {
				var value = String(yamlArea.value || '').trim();
				if (!value) {
					ui.addNotification(null, E('p', 'Вставьте YAML-конфигурацию или примените шаблон'), 'warning');
					return;
				}
				if (lastParsedYamlRes && lastParsedYamlRes.outbound) {
					switchToJsonWithObj(lastParsedYamlRes.outbound);
					return;
				}
				toJsonBtn.disabled = true;
				truba_api.parseUri(value).then(function(res) {
					toJsonBtn.disabled = false;
					if (!res || res.ok !== true || !res.outbound)
						throw new Error((res && res.error) || 'Не удалось конвертировать YAML');
					if (!String(draft.name || '').trim() && res.name) draft.name = res.name;
					switchToJsonWithObj(res.outbound);
				}).catch(function(err) {
					toJsonBtn.disabled = false;
					ui.addNotification(null, E('p', 'Ошибка конвертации YAML в JSON: ' + (err ? err.message : '')), 'warning');
				});
			}
		}, 'Открыть в JSON-редакторе');

		host.appendChild(E('div', { 'class': 'xui-form' }, [
			ui_kit.formRow('Шаблон', E('div', { 'class': 'xui-toolbar-left', 'style': 'width:100%;flex-wrap:wrap;gap:8px;' }, [
				E('div', { 'style': 'flex:1 1 220px;min-width:0;' }, tplSel),
				applyTplBtn,
				toJsonBtn
			]), 'Готовые примеры Mihomo YAML (VLESS Reality, Hysteria2, AWG, MASQUE и др.).'),
			ui_kit.formRow('YAML (Mihomo)', yamlArea),
			statusHost,
			compatHost,
			previewHost,
			ui_kit.formRow('Название', nameIn, 'Для одиночного узла переопределяет имя; при импорте нескольких узлов берутся имена из YAML.'),
			ui_kit.formRow('Detour', buildDetourSelect(cfg, draft, draft.id), 'Необязательная цепочка через другой исходящий.'),
			ui_kit.formRow('Bind Interface', buildBindInterfaceSelect(cfg, draft), 'Необязательная привязка исходящих соединений к интерфейсу.'),
			ui_kit.formRow('Состояние', ui_kit.makeSwitch({ checked: draft.enabled, onChange: function(next) { draft.enabled = next; } }))
		]));
		parseYamlPreview();
	}

	function renderManualMode(host) {
		var nameIn = E('input', { 'type': 'text', 'class': 'xui-input obs-inp', 'value': draft.name, 'placeholder': 'Например: Frankfurt 01' });
		nameIn.addEventListener('input', function() { draft.name = nameIn.value; });
		var normType = draft.type === 'ss' ? 'shadowsocks' : (draft.type === 'amneziawg' ? 'wireguard' : draft.type);
		if (!MANUAL_PROTOCOLS.some(function(p) { return p.value === normType; })) normType = 'vless';
		draft.type = normType;
		draft.manual.type = normType;

		var typeSel = E('select', { 'class': 'xui-select obs-inp' }, MANUAL_PROTOCOLS.map(function(p) {
			return E('option', { 'value': p.value, 'selected': draft.type === p.value ? 'selected' : null }, p.label);
		}));
		var serverIn = E('input', { 'type': 'text', 'class': 'xui-input obs-inp obs-mono', 'value': draft.server, 'placeholder': 'server.example.com' });
		serverIn.addEventListener('input', function() { draft.server = serverIn.value; });
		var portIn = E('input', { 'type': 'number', 'class': 'xui-input obs-inp obs-mono', 'min': '1', 'max': '65535', 'value': draft.port, 'placeholder': '443' });
		portIn.addEventListener('input', function() { draft.port = portIn.value; });
		var serverRow = ui_kit.formRow('Сервер', serverIn);
		var portRow = ui_kit.formRow('Порт', portIn);
		var protoHost = E('div', {});
		var compatHost = E('div', {});

		function mInput(key, placeholder, opts) {
			opts = opts || {};
			var val = draft.manual[key] != null ? String(draft.manual[key]) : '';
			var el = E('input', {
				'type': opts.type || 'text',
				'class': 'xui-input obs-inp' + (opts.mono !== false ? ' obs-mono' : ''),
				'value': val,
				'placeholder': placeholder || ''
			});
			el.addEventListener('input', function() { draft.manual[key] = el.value; });
			return el;
		}

		function mSelect(key, items, onAfter) {
			var cur = String(draft.manual[key] != null ? draft.manual[key] : '');
			var el = E('select', { 'class': 'xui-select obs-inp' }, items.map(function(it) {
				var v = Array.isArray(it) ? it[0] : it;
				var l = Array.isArray(it) ? it[1] : it;
				return E('option', { 'value': v, 'selected': cur === v ? 'selected' : null }, l);
			}));
			el.addEventListener('change', function() {
				draft.manual[key] = el.value;
				if (typeof onAfter === 'function') onAfter(el.value);
			});
			return el;
		}

		function renderProtoFields() {
			var t = draft.type;
			var needEndpoint = (t !== 'tor' && t !== 'tailscale');
			serverRow.style.display = needEndpoint ? '' : 'none';
			portRow.style.display = needEndpoint ? '' : 'none';
			if (t === 'wireguard' && (!draft.port || draft.port === '443')) {
				portIn.placeholder = '51820';
			} else if (t === 'ssh' && (!draft.port || draft.port === '443')) {
				portIn.placeholder = '22';
			} else if (t === 'socks' && (!draft.port || draft.port === '443')) {
				portIn.placeholder = '1080';
			} else {
				portIn.placeholder = '443';
			}

			protoHost.innerHTML = '';
			compatHost.innerHTML = '';
			var rows = [];
			var m = draft.manual;

			if (t === 'vless') {
				rows.push(ui_kit.formRow('UUID', mInput('uuid', '00000000-0000-0000-0000-000000000000')));
				rows.push(ui_kit.formRow('Flow', mInput('flow', 'xtls-rprx-vision (опционально)')));
				rows.push(ui_kit.formRow('Транспорт', mSelect('transport_type', [['tcp', 'TCP'], ['ws', 'WebSocket (ws)'], ['grpc', 'gRPC'], ['xhttp', 'XHTTP']], renderProtoFields)));
				if (m.transport_type && m.transport_type !== 'tcp') {
					rows.push(ui_kit.formRow(m.transport_type === 'grpc' ? 'Service Name' : 'Path', mInput('transport_path', m.transport_type === 'grpc' ? 'grpc' : '/xhttp')));
					rows.push(ui_kit.formRow('Host (опц.)', mInput('transport_host', 'cdn.example.com')));
				}
				rows.push(ui_kit.formRow('Безопасность', mSelect('security', [['tls', 'TLS'], ['reality', 'REALITY'], ['none', 'Без TLS']], renderProtoFields)));
				if (m.security === 'tls' || m.security === 'reality') {
					rows.push(ui_kit.formRow('SNI', mInput('sni', 'www.google.com')));
					rows.push(ui_kit.formRow('uTLS Fingerprint', mInput('utls_fp', 'chrome')));
				}
				if (m.security === 'reality') {
					rows.push(ui_kit.formRow('REALITY Public Key', mInput('reality_pbk', 'public_key')));
					rows.push(ui_kit.formRow('REALITY Short ID', mInput('reality_sid', 'short_id')));
				}
			} else if (t === 'vmess') {
				rows.push(ui_kit.formRow('UUID', mInput('uuid', '00000000-0000-0000-0000-000000000000')));
				rows.push(ui_kit.formRow('Транспорт', mSelect('transport_type', [['tcp', 'TCP'], ['ws', 'WebSocket'], ['grpc', 'gRPC']], renderProtoFields)));
				if (m.transport_type && m.transport_type !== 'tcp')
					rows.push(ui_kit.formRow('Path', mInput('transport_path', '/ws')));
				rows.push(ui_kit.formRow('TLS', ui_kit.makeSwitch({ checked: !!m.tls_enabled, onChange: function(n) { m.tls_enabled = n; renderProtoFields(); } })));
				if (m.tls_enabled) rows.push(ui_kit.formRow('SNI', mInput('sni', 'server.example.com')));
			} else if (t === 'trojan') {
				rows.push(ui_kit.formRow('Пароль', mInput('password', 'password')));
				rows.push(ui_kit.formRow('Транспорт', mSelect('transport_type', [['tcp', 'TCP'], ['ws', 'WebSocket'], ['grpc', 'gRPC']], renderProtoFields)));
				if (m.transport_type && m.transport_type !== 'tcp')
					rows.push(ui_kit.formRow('Path', mInput('transport_path', '/ws')));
				rows.push(ui_kit.formRow('SNI', mInput('sni', 'server.example.com')));
				rows.push(ui_kit.formRow('Insecure TLS', ui_kit.makeSwitch({ checked: !!m.insecure, onChange: function(n) { m.insecure = n; } })));
			} else if (t === 'shadowsocks') {
				rows.push(ui_kit.formRow('Метод', mSelect('method', ['2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm', 'aes-256-gcm', 'aes-128-gcm', 'chacha20-ietf-poly1305'])));
				rows.push(ui_kit.formRow('Пароль', mInput('password', 'password')));
			} else if (t === 'hysteria2') {
				rows.push(ui_kit.formRow('Пароль', mInput('password', 'password')));
				rows.push(ui_kit.formRow('Up / Down Mbps', E('div', { 'class': 'xui-form-grid-2' }, [
					mInput('up_mbps', '50', { type: 'number' }),
					mInput('down_mbps', '200', { type: 'number' })
				])));
				rows.push(ui_kit.formRow('Obfs', mSelect('obfs_type', [['', 'Нет'], ['salamander', 'salamander']], renderProtoFields)));
				if (m.obfs_type === 'salamander') rows.push(ui_kit.formRow('Obfs Password', mInput('obfs_password', 'salamander-key')));
				rows.push(ui_kit.formRow('SNI', mInput('sni', 'hy2.example.com')));
				rows.push(ui_kit.formRow('Insecure TLS', ui_kit.makeSwitch({ checked: !!m.insecure, onChange: function(n) { m.insecure = n; } })));
			} else if (t === 'hysteria') {
				rows.push(ui_kit.formRow('Auth String', mInput('auth_str', 'auth_str')));
				rows.push(ui_kit.formRow('Протокол', mSelect('hy1_proto', ['udp', 'wechat-video', 'faketcp'])));
				rows.push(ui_kit.formRow('Up / Down Mbps', E('div', { 'class': 'xui-form-grid-2' }, [
					mInput('up_mbps', '50', { type: 'number' }),
					mInput('down_mbps', '200', { type: 'number' })
				])));
				rows.push(ui_kit.formRow('SNI', mInput('sni', 'hy1.example.com')));
				rows.push(ui_kit.formRow('Insecure TLS', ui_kit.makeSwitch({ checked: !!m.insecure, onChange: function(n) { m.insecure = n; } })));
			} else if (t === 'tuic') {
				rows.push(ui_kit.formRow('UUID', mInput('uuid', '00000000-0000-0000-0000-000000000000')));
				rows.push(ui_kit.formRow('Пароль', mInput('password', 'password')));
				rows.push(ui_kit.formRow('Congestion', mSelect('congestion_control', ['bbr', 'cubic', 'new_reno'])));
				rows.push(ui_kit.formRow('UDP Relay', mSelect('udp_relay_mode', ['native', 'quic'])));
				rows.push(ui_kit.formRow('SNI', mInput('sni', 'tuic.example.com')));
			} else if (t === 'masque') {
				rows.push(ui_kit.formRow('Профиль', mSelect('masque_profile', [['cloudflare', 'cloudflare (WARP)'], ['standard', 'standard (RFC 9484)']], function(val) {
					if (val === 'cloudflare') {
						if (!m.masque_uri || m.masque_uri.indexOf('masque.example.com') >= 0) m.masque_uri = 'https://cloudflareaccess.com';
						m.masque_vhttp = 'h3';
					} else {
						if (!m.masque_uri || m.masque_uri === 'https://cloudflareaccess.com') m.masque_uri = 'https://masque.example.com/.well-known/masque/udp/{target_host}/{target_port}/';
						m.masque_vhttp = 'auto';
					}
					renderProtoFields();
				})));
				rows.push(ui_kit.formRow('vhttp', mSelect('masque_vhttp', ['h3', 'h2', 'auto'])));
				rows.push(ui_kit.formRow('MASQUE URI', mInput('masque_uri', 'https://cloudflareaccess.com')));
				if (m.masque_profile !== 'standard') {
					rows.push(ui_kit.formRow('Private Key', mInput('masque_private_key', 'ECDSA P-256 Base64')));
					rows.push(ui_kit.formRow('Public Key', mInput('masque_public_key', 'Server Public Key Base64')));
					rows.push(ui_kit.formRow('IPv4 (ip)', mInput('masque_ip', '172.16.0.2')));
					rows.push(ui_kit.formRow('IPv6 (ipv6)', mInput('masque_ipv6', '2606:4700:110::2')));
					rows.push(ui_kit.formRow('MTU', mInput('masque_mtu', '1280', { type: 'number' })));
				} else {
					rows.push(ui_kit.formRow('SNI', mInput('sni', 'masque.example.com')));
					rows.push(ui_kit.formRow('Insecure TLS', ui_kit.makeSwitch({ checked: !!m.insecure, onChange: function(n) { m.insecure = n; } })));
				}
			} else if (t === 'anytls') {
				rows.push(ui_kit.formRow('Пароль', mInput('password', 'password')));
				rows.push(ui_kit.formRow('SNI', mInput('sni', 'anytls.example.com')));
				rows.push(ui_kit.formRow('uTLS Fingerprint', mInput('utls_fp', 'chrome')));
				rows.push(ui_kit.formRow('Idle check / timeout', E('div', { 'class': 'xui-form-grid-2' }, [
					mInput('idle_check', '30s'),
					mInput('idle_timeout', '30s')
				])));
				rows.push(ui_kit.formRow('Insecure TLS', ui_kit.makeSwitch({ checked: !!m.insecure, onChange: function(n) { m.insecure = n; } })));
			} else if (t === 'trusttunnel') {
				rows.push(ui_kit.formRow('Логин (username)', mInput('username', 'user')));
				rows.push(ui_kit.formRow('Пароль', mInput('password', 'password')));
				rows.push(ui_kit.formRow('SNI', mInput('sni', 'tt.example.com')));
				rows.push(ui_kit.formRow('uTLS Fingerprint', mInput('utls_fp', 'chrome')));
				rows.push(ui_kit.formRow('Insecure TLS', ui_kit.makeSwitch({ checked: !!m.insecure, onChange: function(n) { m.insecure = n; } })));
			} else if (t === 'shadowtls') {
				rows.push(ui_kit.formRow('Версия ShadowTLS', mSelect('stls_version', ['3', '2', '1'])));
				rows.push(ui_kit.formRow('Пароль', mInput('password', 'password')));
				rows.push(ui_kit.formRow('SNI (маскировка)', mInput('sni', 'gateway.icloud.com')));
				rows.push(ui_kit.formRow('uTLS Fingerprint', mInput('utls_fp', 'chrome')));
			} else if (t === 'wireguard') {
				rows.push(ui_kit.formRow('Локальные адреса', mInput('wg_address', '10.8.0.2/32')));
				rows.push(ui_kit.formRow('Private Key', mInput('wg_private_key', 'WG PrivateKey')));
				rows.push(ui_kit.formRow('Peer Public Key', mInput('wg_public_key', 'Peer PublicKey')));
				rows.push(ui_kit.formRow('Pre-shared Key (опц.)', mInput('wg_preshared_key', 'опционально')));
				rows.push(ui_kit.formRow('MTU', mInput('wg_mtu', '1280', { type: 'number' })));
				rows.push(ui_kit.formRow('AmneziaWG параметры', ui_kit.makeSwitch({ checked: !!m.wg_awg, onChange: function(n) { m.wg_awg = n; renderProtoFields(); } })));
				if (m.wg_awg) {
					rows.push(ui_kit.formRow('Jc / Jmin / Jmax', E('div', { 'class': 'xui-form-grid-4' }, [
						mInput('wg_jc', '4', { type: 'number' }),
						mInput('wg_jmin', '40', { type: 'number' }),
						mInput('wg_jmax', '70', { type: 'number' }),
						mInput('wg_s1', 'S1: 0', { type: 'number' })
					])));
					rows.push(ui_kit.formRow('S2 / H1 / H2 / H3 / H4', E('div', { 'class': 'xui-form-grid-4' }, [
						mInput('wg_s2', '0', { type: 'number' }),
						mInput('wg_h1', '1', { type: 'number' }),
						mInput('wg_h2', '2', { type: 'number' }),
						mInput('wg_h3', '3', { type: 'number' })
					])));
					rows.push(ui_kit.formRow('H4', mInput('wg_h4', '4', { type: 'number' })));
				}
			} else if (t === 'ssh') {
				rows.push(ui_kit.formRow('Пользователь', mInput('username', 'root')));
				rows.push(ui_kit.formRow('Пароль', mInput('password', 'password (или ключ ниже)')));
				rows.push(ui_kit.formRow('Private Key (опц.)', mInput('ssh_private_key', 'PEM private key / путь')));
			} else if (t === 'socks') {
				rows.push(ui_kit.formRow('Версия SOCKS', mSelect('socks_version', ['5', '4a', '4'])));
				rows.push(ui_kit.formRow('Логин (опц.)', mInput('username', 'username')));
				rows.push(ui_kit.formRow('Пароль (опц.)', mInput('password', 'password')));
			} else if (t === 'http') {
				rows.push(ui_kit.formRow('Логин (опц.)', mInput('username', 'username')));
				rows.push(ui_kit.formRow('Пароль (опц.)', mInput('password', 'password')));
				rows.push(ui_kit.formRow('TLS', ui_kit.makeSwitch({ checked: !!m.tls_enabled, onChange: function(n) { m.tls_enabled = n; renderProtoFields(); } })));
				if (m.tls_enabled) rows.push(ui_kit.formRow('SNI', mInput('sni', 'proxy.example.com')));
			} else if (t === 'tor') {
				rows.push(ui_kit.formRow('Путь к tor', mInput('tor_exec', '/usr/bin/tor')));
				rows.push(ui_kit.formRow('Data Directory', mInput('tor_data', '/tmp/truba_proxy/tor')));
			} else if (t === 'tailscale') {
				rows.push(ui_kit.formRow('State Directory', mInput('ts_state_dir', '/var/lib/sing-box/tailscale')));
				rows.push(ui_kit.formRow('Auth Key', mInput('ts_auth_key', 'tskey-auth-...')));
				rows.push(ui_kit.formRow('Hostname', mInput('ts_hostname', 'openwrt-router')));
				rows.push(ui_kit.formRow('Accept Routes', ui_kit.makeSwitch({ checked: !!m.ts_accept_routes, onChange: function(n) { m.ts_accept_routes = n; } })));
			} else if (t === 'naive') {
				rows.push(ui_kit.formRow('Логин', mInput('username', 'user')));
				rows.push(ui_kit.formRow('Пароль', mInput('password', 'password')));
				rows.push(ui_kit.formRow('SNI', mInput('sni', 'naive.example.com')));
			}

			rows.forEach(function(r) { protoHost.appendChild(r); });
			var compatEl = buildEngineCompatAlert(ctx, t, buildManualSingboxJson(draft));
			if (compatEl) compatHost.appendChild(compatEl);
		}

		typeSel.addEventListener('change', function() {
			draft.type = typeSel.value;
			draft.manual.type = typeSel.value;
			renderProtoFields();
		});

		var openJsonBtn = E('button', {
			'type': 'button',
			'class': 'xui-btn',
			'click': function() {
				switchToJsonWithObj(buildManualSingboxJson(draft));
			}
		}, 'Открыть в JSON-редакторе');

		host.appendChild(E('div', { 'class': 'xui-form' }, [
			ui_kit.formRow('Название', nameIn),
			ui_kit.formRow('Протокол', typeSel),
			serverRow,
			portRow,
			protoHost,
			compatHost,
			ui_kit.formRow('Detour', buildDetourSelect(cfg, draft, draft.id)),
			ui_kit.formRow('Bind Interface', buildBindInterfaceSelect(cfg, draft)),
			ui_kit.formRow('Состояние', ui_kit.makeSwitch({ checked: draft.enabled, onChange: function(next) { draft.enabled = next; } })),
			ui_kit.formRow('Действия', E('div', { 'class': 'xui-toolbar-left' }, [openJsonBtn]), 'Позволяет тонко донастроить или просмотреть итоговый sing-box JSON перед сохранением.')
		]));
		renderProtoFields();
	}

	function renderGroupMode(host) {
		var nameIn = E('input', { 'type': 'text', 'class': 'xui-input obs-inp', 'value': draft.name, 'placeholder': 'Auto-Fastest или Выбор локации' });
		nameIn.addEventListener('input', function() { draft.name = nameIn.value; });
		var typeSel = E('select', { 'class': 'xui-select obs-inp' }, [
			E('option', { 'value': 'urltest', 'selected': draft.group_mode === 'urltest' ? 'selected' : null }, 'URLTest — автоматический выбор по задержке'),
			E('option', { 'value': 'selector', 'selected': draft.group_mode === 'selector' ? 'selected' : null }, 'Selector — ручной выбор')
		]);
		typeSel.addEventListener('change', function() { draft.group_mode = typeSel.value; });
		var candidates = [];
		(cfg.outbounds || []).forEach(function(item) {
			var id = outboundId(item);
			if (!id || id === draft.id || isBuiltinOutbound(item)) return;
			candidates.push({ id: id, label: (item.name || id) + ' · ' + outboundProtocol(item) });
		});
		(cfg.subscriptions || []).forEach(function(sub) {
			var id = outboundId(sub);
			if (id) candidates.push({ id: id, label: '☁ ' + (sub.name || id) });
		});
		var memberList = E('div', { 'class': 'xui-checkbox-list' });
		if (!candidates.length) memberList.appendChild(E('div', { 'class': 'xui-alert info' }, 'Сначала добавьте исходящие или подписки.'));
		candidates.forEach(function(item) {
			var checkbox = E('input', { 'type': 'checkbox', 'class': 'xui-cb' });
			checkbox.checked = draft.members.indexOf(item.id) >= 0;
			checkbox.addEventListener('change', function() {
				var idx = draft.members.indexOf(item.id);
				if (checkbox.checked && idx < 0) draft.members.push(item.id);
				else if (!checkbox.checked && idx >= 0) draft.members.splice(idx, 1);
			});
			memberList.appendChild(E('label', { 'class': 'xui-checkbox' }, [checkbox, E('span', {}, item.label)]));
		});
		host.appendChild(E('div', { 'class': 'xui-form' }, [
			ui_kit.formRow('Название', nameIn),
			ui_kit.formRow('Тип группы', typeSel),
			ui_kit.formRow('Участники', memberList),
			ui_kit.formRow('Detour', buildDetourSelect(cfg, draft, draft.id)),
			ui_kit.formRow('Состояние', ui_kit.makeSwitch({ checked: draft.enabled, onChange: function(next) { draft.enabled = next; } }))
		]));
	}

	function renderInterfaceMode(host) {
		var allIfaces = Array.isArray(cfg.system_interfaces) ? cfg.system_interfaces.slice() : [];
		var order = { vpn: 0, wan: 1, other: 2, lan: 3 };
		allIfaces.sort(function(a, b) {
			var oa = order[a && a.kind] != null ? order[a.kind] : 9;
			var ob = order[b && b.kind] != null ? order[b.kind] : 9;
			if (oa !== ob) return oa - ob;
			return String((a && a.device) || '').localeCompare(String((b && b.device) || ''));
		});
		var lastAutoName = '';
		var nameIn = E('input', { 'type': 'text', 'class': 'xui-input obs-inp', 'value': draft.name, 'placeholder': 'Например: WireGuard EU (wg0)' });
		nameIn.addEventListener('input', function() { draft.name = nameIn.value; });
		var ifaceIn = E('input', { 'type': 'text', 'class': 'xui-input obs-inp obs-mono', 'value': draft.bind_interface, 'placeholder': 'wg0, awg0, tun0, eth1, pppoe-wan' });
		var cardsHost = E('div', { 'class': 'xui-iface-grid' });

		function renderIfaceCards() {
			cardsHost.innerHTML = '';
			if (!allIfaces.length) {
				cardsHost.appendChild(E('div', { 'class': 'xui-alert info' }, 'Активные интерфейсы роутера не обнаружены — введите имя интерфейса вручную ниже (например, wg0 или tun0).'));
				return;
			}
			allIfaces.forEach(function(ifc) {
				if (!ifc || !ifc.device) return;
				var selected = String(draft.bind_interface || '').trim() === ifc.device;
				var kindCls = ifc.kind === 'vpn' ? 'proto' : (ifc.kind === 'wan' ? 'net' : 'muted');
				var metaParts = [];
				if (ifc.network) metaParts.push('сеть ' + ifc.network);
				if (ifc.ip) metaParts.push(ifc.ip);
				cardsHost.appendChild(E('button', {
					'type': 'button',
					'class': 'xui-iface-card' + (selected ? ' selected' : ''),
					'click': function() {
						draft.bind_interface = ifc.device;
						ifaceIn.value = ifc.device;
						var autoLbl = (ifc.type ? (ifc.type + ' ') : '') + '(' + ifc.device + ')';
						if (!String(draft.name || '').trim() || draft.name === lastAutoName) {
							draft.name = autoLbl;
							nameIn.value = autoLbl;
							lastAutoName = autoLbl;
						}
						renderIfaceCards();
					}
				}, utils.notNull([
					selected ? E('span', { 'class': 'xui-iface-check', 'aria-hidden': 'true' }, '✓') : null,
					E('div', { 'class': 'xui-iface-top' }, [
						E('span', { 'class': 'xui-iface-name' }, [
							E('span', { 'class': 'xui-iface-dot' + (ifc.up ? ' up' : ''), 'role': 'img', 'aria-label': ifc.up ? 'Активен' : 'Выключен', 'title': ifc.up ? 'Активен' : 'Выключен' }),
							ifc.device
						]),
						E('span', { 'class': 'xui-tag ' + kindCls }, ifc.type || ifc.proto || ifc.kind || 'net')
					]),
					metaParts.length ? E('div', { 'class': 'xui-iface-meta' }, metaParts.join(' · ')) : null
				])));
			});
		}

		ifaceIn.addEventListener('input', function() {
			draft.bind_interface = ifaceIn.value;
			renderIfaceCards();
		});
		renderIfaceCards();

		host.appendChild(E('div', { 'class': 'xui-form' }, [
			ui_kit.formRow('Интерфейсы роутера', cardsHost, 'Выберите существующий интерфейс OpenWrt (WireGuard, AmneziaWG, OpenVPN, WAN и т.д.).'),
			ui_kit.formRow('Имя интерфейса', ifaceIn, 'Можно указать имя интерфейса вручную, даже если он сейчас не поднят.'),
			ui_kit.formRow('Название', nameIn),
			ui_kit.formRow('Состояние', ui_kit.makeSwitch({ checked: draft.enabled, onChange: function(next) { draft.enabled = next; } })),
			E('div', { 'class': 'xui-alert info' }, 'Создаёт исходящий sing-box (direct с bind_interface), направляющий трафик напрямую через выбранный интерфейс роутера. Его можно использовать в Маршрутизации, DNS и группах.')
		]));
	}

	function renderBody() {
		modal.body.innerHTML = '';
		var modes = [
			{ id: 'uri', label: 'Ссылка / URI' },
			{ id: 'json', label: 'JSON (sing-box)' },
			{ id: 'yaml', label: 'YAML (Mihomo)' },
			{ id: 'interface', label: 'Интерфейс' },
			{ id: 'manual', label: 'Вручную' },
			{ id: 'group', label: 'Балансировщик / Группа' }
		];
		var seg = E('div', { 'class': 'xui-seg', 'style': 'margin-bottom:14px;' }, modes.map(function(item) {
			return E('button', {
				'type': 'button',
				'class': 'xui-seg-btn' + (mode === item.id ? ' active' : ''),
				'click': function() { mode = item.id; renderBody(); }
			}, item.label);
		}));
		modal.body.appendChild(seg);
		var host = E('div', {});
		modal.body.appendChild(host);
		if (mode === 'json') renderJsonMode(host);
		else if (mode === 'yaml') renderYamlMode(host);
		else if (mode === 'interface') renderInterfaceMode(host);
		else if (mode === 'manual') renderManualMode(host);
		else if (mode === 'group') renderGroupMode(host);
		else renderUriMode(host);
	}

	saveBtn.addEventListener('click', function() {
		if (saving) return;
		if (mode === 'yaml') {
			var rawYamlTxt = String(draft.raw_yaml || '').trim();
			if (!rawYamlTxt) {
				ui.addNotification(null, E('p', 'Вставьте Mihomo YAML или примените шаблон'), 'warning');
				return;
			}
			setSaving(true);
			truba_api.parseUri(rawYamlTxt).then(function(res) {
				if (!res || res.ok !== true || !res.outbound)
					throw new Error((res && res.error) || 'Не удалось разобрать Mihomo YAML');
				var list = (Array.isArray(res.outbounds) && res.outbounds.length) ? res.outbounds : [res.outbound];
				if (list.length > 1) {
					var importItems = list.map(function(item, idx) {
						var copy = Object.assign({}, item);
						var itemName = String(copy.tag || '').trim() || (String(copy.type || 'node') + '_' + (idx + 1));
						copy.tag = itemName;
						var itemDetour = String(draft.detour || copy.detour || '').trim();
						if (itemDetour) copy.detour = itemDetour;
						var itemBind = String(draft.bind_interface || copy.bind_interface || '').trim();
						if (itemBind) copy.bind_interface = itemBind;
						var itemSrv = String(copy.server || copy.address ||
							(Array.isArray(copy.peers) && copy.peers[0] && (copy.peers[0].address || copy.peers[0].server)) || '').trim();
						var itemPort = copy.server_port || copy.port ||
							(Array.isArray(copy.peers) && copy.peers[0] && copy.peers[0].port) || '';
						var rawT = String(copy.type || '').toLowerCase();
						var normT = rawT === 'shadowsocks' ? 'ss' : ((rawT === 'wireguard' && copy.amnezia) ? 'amneziawg' : rawT);
						return {
							name: itemName,
							enabled: draft.enabled ? '1' : '0',
							type: normT || 'vless',
							raw_uri: '',
							raw_json: JSON.stringify(copy),
							server: itemSrv,
							port: itemPort ? Number(itemPort) : null,
							bind_interface: itemBind,
							detour: itemDetour
						};
					});
					return truba_api.importOutbounds({ schema: 'truba_proxy_outbounds', outbounds: importItems }).then(function(impRes) {
						if (!impRes || impRes.ok !== true)
							throw new Error((impRes && (impRes.error || (Array.isArray(impRes.errors) ? impRes.errors.join('; ') : ''))) || 'Ошибка импорта YAML-узлов');
						var errs = Array.isArray(impRes.errors) ? impRes.errors : [];
						ui.addNotification(null, E('p', 'Импортировано узлов из YAML: ' + (impRes.imported || importItems.length) + (errs.length ? '; ошибок: ' + errs.length : '')), errs.length ? 'warning' : 'info');
						setSaving(false);
						modal.close();
						return refreshAfterSave(helpers);
					});
				}
				var compiledObj = Object.assign({}, list[0]);
				var yTypeRaw = String(compiledObj.type || '').trim().toLowerCase();
				var yType = String(res.type || (yTypeRaw === 'shadowsocks' ? 'ss' : ((yTypeRaw === 'wireguard' && compiledObj.amnezia) ? 'amneziawg' : yTypeRaw))).toLowerCase();
				var yName = String(draft.name || '').trim() || String(res.name || compiledObj.tag || '').trim() || yType;
				compiledObj.tag = yName;
				var yDetour = String(draft.detour || compiledObj.detour || '').trim();
				if (yDetour) compiledObj.detour = yDetour;
				else delete compiledObj.detour;
				var yBind = String(draft.bind_interface || compiledObj.bind_interface || '').trim();
				if (yBind) compiledObj.bind_interface = yBind;
				else delete compiledObj.bind_interface;
				var yServer = String(compiledObj.server || compiledObj.address ||
					(Array.isArray(compiledObj.peers) && compiledObj.peers[0] && (compiledObj.peers[0].address || compiledObj.peers[0].server)) || '').trim();
				var yPort = compiledObj.server_port || compiledObj.port ||
					(Array.isArray(compiledObj.peers) && compiledObj.peers[0] && compiledObj.peers[0].port) || '';
				persist(Object.assign(basePayload(), {
					name: yName,
					type: yType,
					server: yServer,
					port: yPort ? String(yPort) : '',
					bind_interface: yBind,
					detour: yDetour,
					raw_uri: '',
					raw_json: JSON.stringify(compiledObj)
				}));
			}).catch(function(err) {
				setSaving(false);
				ui.addNotification(null, E('p', 'Ошибка разбора YAML: ' + (err ? err.message : '')), 'danger');
			});
			return;
		}
		if (mode === 'json') {
			var rawJsonTxt = String(draft.raw_json || '').trim();
			if (!rawJsonTxt) {
				ui.addNotification(null, E('p', 'Вставьте JSON-объект outbound или примените шаблон'), 'warning');
				return;
			}
			var parsedJson;
			try {
				parsedJson = JSON.parse(rawJsonTxt);
			} catch (err) {
				ui.addNotification(null, E('p', 'Некорректный JSON: ' + (err ? err.message : '')), 'warning');
				return;
			}
			if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
				ui.addNotification(null, E('p', 'JSON должен быть объектом {...}, а не массивом'), 'warning');
				return;
			}
			var jType = String(parsedJson.type || '').trim().toLowerCase();
			if (!jType) {
				ui.addNotification(null, E('p', 'В JSON отсутствует обязательное поле "type"'), 'warning');
				return;
			}
			var jName = String(draft.name || '').trim() || String(parsedJson.tag || '').trim() || jType;
			parsedJson.tag = jName;
			var jDetour = String(draft.detour || parsedJson.detour || '').trim();
			if (jDetour) parsedJson.detour = jDetour;
			else delete parsedJson.detour;
			var jBind = String(draft.bind_interface || parsedJson.bind_interface || '').trim();
			if (jBind) parsedJson.bind_interface = jBind;
			else delete parsedJson.bind_interface;
			var jServer = String(parsedJson.server || parsedJson.address ||
				(Array.isArray(parsedJson.peers) && parsedJson.peers[0] && (parsedJson.peers[0].address || parsedJson.peers[0].server)) || '').trim();
			var jPort = parsedJson.server_port || parsedJson.port ||
				(Array.isArray(parsedJson.peers) && parsedJson.peers[0] && parsedJson.peers[0].port) || '';
			persist(Object.assign(basePayload(), {
				name: jName,
				type: jType,
				server: jServer,
				port: jPort ? String(jPort) : '',
				bind_interface: jBind,
				detour: jDetour,
				raw_uri: '',
				raw_json: JSON.stringify(parsedJson)
			}));
			return;
		}
		if (mode === 'interface') {
			var dev = String(draft.bind_interface || '').trim();
			if (!dev || !/^[A-Za-z0-9_.@-]{1,15}$/.test(dev)) {
				ui.addNotification(null, E('p', 'Выберите существующий интерфейс роутера или укажите корректное имя (до 15 символов, напр. wg0)'), 'warning');
				return;
			}
			var payload = Object.assign(basePayload(), {
				name: String(draft.name || '').trim() || dev,
				type: 'interface',
				bind_interface: dev,
				server: dev,
				detour: '',
				raw_uri: '',
				raw_json: ''
			});
			persist(payload);
			return;
		}
		if (mode === 'group') {
			if (!draft.members.length) {
				ui.addNotification(null, E('p', 'Выберите хотя бы одного участника группы'), 'warning');
				return;
			}
			persist(Object.assign(basePayload(), {
				type: draft.group_mode,
				group_mode: draft.group_mode,
				members: draft.members.slice(),
				raw_uri: '',
				raw_json: ''
			}));
			return;
		}
		if (mode === 'manual') {
			var needEndpoint = (draft.type !== 'tor' && draft.type !== 'tailscale');
			var defaultPort = draft.type === 'wireguard' ? '51820' : (draft.type === 'ssh' ? '22' : (draft.type === 'socks' ? '1080' : '443'));
			var portVal = String(draft.port || '').trim() || (needEndpoint ? defaultPort : '');
			if (needEndpoint && (!String(draft.server || '').trim() || !/^\d+$/.test(portVal) || Number(portVal) < 1 || Number(portVal) > 65535)) {
				ui.addNotification(null, E('p', 'Укажите сервер и порт от 1 до 65535'), 'warning');
				return;
			}
			draft.port = portVal;
			var manualPayload = Object.assign(basePayload(), {
				type: draft.type,
				server: needEndpoint ? String(draft.server || '').trim() : '',
				port: needEndpoint ? String(portVal) : '',
				bind_interface: String(draft.bind_interface || '').trim(),
				raw_uri: '',
				raw_json: ''
			});
			if (manualDraftHasExtendedData(draft)) {
				manualPayload.raw_json = JSON.stringify(buildManualSingboxJson(draft));
			}
			persist(manualPayload);
			return;
		}
		var raw = String(draft.raw_uri || '').trim();
		if (!raw) {
			ui.addNotification(null, E('p', 'Вставьте ссылку исходящего'), 'warning');
			return;
		}
		if (raw.charAt(0) === '{') {
			try {
				var pastedObj = JSON.parse(raw);
				if (pastedObj && typeof pastedObj === 'object' && !Array.isArray(pastedObj) && pastedObj.type) {
					var pName = String(draft.name || '').trim() || String(pastedObj.tag || '').trim() || String(pastedObj.type);
					pastedObj.tag = pName;
					if (draft.detour) pastedObj.detour = draft.detour;
					persist(Object.assign(basePayload(), {
						name: pName,
						type: String(pastedObj.type).toLowerCase(),
						server: String(pastedObj.server || pastedObj.address || ''),
						port: String(pastedObj.server_port || pastedObj.port || ''),
						raw_uri: '',
						raw_json: JSON.stringify(pastedObj)
					}));
					return;
				}
			} catch (_) {}
		}
		setSaving(true);
		truba_api.parseUri(raw).then(function(res) {
			if (!res || res.ok !== true) throw new Error((res && res.error) || 'Не удалось разобрать ссылку');
			var parsed = res.outbound || {};
			if (!draft.name) draft.name = res.name || parsed.tag || 'Node';
			persist(Object.assign(basePayload(), {
				name: String(draft.name).trim(),
				type: res.type || parsed.type || 'vless',
				raw_uri: raw,
				raw_json: '',
				server: String(parsed.server || (parsed.peers && parsed.peers[0] && parsed.peers[0].address) || ''),
				port: String(parsed.server_port || parsed.port || (parsed.peers && parsed.peers[0] && parsed.peers[0].port) || '')
			}));
		}).catch(function(err) {
			setSaving(false);
			ui.addNotification(null, E('p', 'Ошибка разбора URI: ' + (err ? err.message : '')), 'danger');
		});
	});
	renderBody();
}

function openSubscriptionEditor(ctx, helpers, editSub, onSaved) {
	var cfg = ctx.state.trubaConfig || {};
	var sub = editSub || {};
	var sid = outboundId(sub);
	var draft = {
		id: sid,
		name: sub.name || '',
		enabled: sub.enabled !== '0' && sub.enabled !== false && sub.enabled !== 0,
		url: sub.url || '',
		format: sub.format || 'auto',
		group_mode: sub.group_mode === 'selector' ? 'selector' : 'urltest',
		update_interval_h: sub.update_interval_h != null ? String(sub.update_interval_h) : '12',
		filter_include: sub.filter_include || '',
		filter_exclude: sub.filter_exclude != null ? sub.filter_exclude : 'Traffic|Expire',
		detour: sub.detour || ''
	};
	var saving = false;
	var saveBtn = E('button', { 'type': 'button', 'class': 'xui-btn primary' }, sid ? 'Сохранить подписку' : 'Добавить подписку');
	var modal = ui_kit.openDialog({
		title: sid ? 'Редактировать подписку' : 'Новая подписка',
		wide: true,
		footer: [E('button', { 'type': 'button', 'class': 'xui-btn ghost', 'click': function() { if (!saving) modal.close(); } }, 'Отмена'), saveBtn]
	});
	var form = E('div', { 'class': 'xui-form' });
	function input(key, type, placeholder) {
		var el = E('input', { 'type': type || 'text', 'class': 'obs-inp' + (key === 'url' ? ' obs-mono' : ''), 'value': draft[key], 'placeholder': placeholder || '' });
		el.addEventListener('input', function() { draft[key] = el.value; });
		return el;
	}
	var formatSel = E('select', { 'class': 'obs-inp' }, [
		['auto', 'Автоопределение'], ['base64', 'Base64 / URI-список'], ['singbox', 'Sing-box JSON'], ['clash', 'Clash / Mihomo']
	].map(function(item) { return E('option', { 'value': item[0], 'selected': draft.format === item[0] ? 'selected' : null }, item[1]); }));
	formatSel.addEventListener('change', function() { draft.format = formatSel.value; });
	var groupSel = E('select', { 'class': 'obs-inp' }, [
		E('option', { 'value': 'urltest', 'selected': draft.group_mode === 'urltest' ? 'selected' : null }, 'URLTest'),
		E('option', { 'value': 'selector', 'selected': draft.group_mode === 'selector' ? 'selected' : null }, 'Selector')
	]);
	groupSel.addEventListener('change', function() { draft.group_mode = groupSel.value; });
	[
		ui_kit.formRow('Название', input('name', 'text', 'Main Provider')),
		ui_kit.formRow('URL', input('url', 'url', 'https://provider.example/subscription')),
		ui_kit.formRow('Формат', formatSel),
		ui_kit.formRow('Группа узлов', groupSel),
		ui_kit.formRow('Интервал, часов', input('update_interval_h', 'number', '12')),
		ui_kit.formRow('Include Regex', input('filter_include', 'text', 'NL|DE|FI')),
		ui_kit.formRow('Exclude Regex', input('filter_exclude', 'text', 'Traffic|Expire')),
		ui_kit.formRow('Detour', buildDetourSelect(cfg, draft, '')),
		ui_kit.formRow('Состояние', ui_kit.makeSwitch({ checked: draft.enabled, onChange: function(next) { draft.enabled = next; } }))
	].forEach(function(el) { form.appendChild(el); });
	modal.body.appendChild(form);
	saveBtn.addEventListener('click', function() {
		if (saving) return;
		if (!String(draft.name).trim() || !/^https?:\/\//i.test(String(draft.url).trim())) {
			ui.addNotification(null, E('p', 'Укажите название и корректный HTTP(S) URL'), 'warning');
			return;
		}
		try {
			if (draft.filter_include) new RegExp(draft.filter_include);
			if (draft.filter_exclude) new RegExp(draft.filter_exclude);
		} catch (err) {
			ui.addNotification(null, E('p', 'Некорректное regex-выражение: ' + err.message), 'warning');
			return;
		}
		var interval = Number(draft.update_interval_h);
		if (!isFinite(interval) || interval < 1 || interval > 8760) {
			ui.addNotification(null, E('p', 'Интервал должен быть от 1 до 8760 часов'), 'warning');
			return;
		}
		saving = true;
		saveBtn.disabled = true;
		saveBtn.textContent = 'Сохранение…';
		truba_api.saveSubscription({
			id: draft.id || undefined,
			name: String(draft.name).trim(),
			enabled: draft.enabled ? '1' : '0',
			url: String(draft.url).trim(),
			format: draft.format,
			group_mode: draft.group_mode,
			update_interval_h: String(interval),
			filter_include: String(draft.filter_include).trim(),
			filter_exclude: String(draft.filter_exclude).trim(),
			detour: draft.detour || ''
		}).then(function(res) {
			var error = saveResponseError(res, 'RPC saveSubscription вернул пустой ответ');
			if (error) {
				var detail = (res && res.detail) ? String(res.detail).trim() : '';
				var msg = (res && res.ok !== true && !res.error && !res.message && detail) ? detail : error;
				var saveErr = new Error(msg);
				if (detail && detail !== msg) saveErr.detail = detail;
				throw saveErr;
			}
			ui.addNotification(null, E('p', 'Подписка «' + draft.name + '» сохранена'), 'info');
			return refreshAfterSave(helpers).then(function() {
				modal.close();
				if (typeof onSaved === 'function') onSaved();
			});
		}).catch(function(err) {
			var errMsg = (err && err.message) ? String(err.message) : '';
			var errDetail = (err && err.detail) ? String(err.detail).trim() : '';
			if (errDetail && errDetail !== errMsg) {
				if (errDetail.indexOf('\n') !== -1) {
					ui.addNotification(null, E('div', {}, [
						E('p', { 'style': 'margin:0 0 6px;' }, 'Ошибка сохранения подписки: ' + errMsg),
						E('details', {}, [
							E('summary', { 'style': 'cursor:pointer;' }, 'Подробности'),
							E('pre', {
								'class': 'obs-mono',
								'style': 'margin:6px 0 0;max-height:180px;overflow:auto;white-space:pre-wrap;font-size:12px;'
							}, errDetail)
						])
					]), 'danger');
				} else {
					ui.addNotification(null, E('p', 'Ошибка сохранения подписки: ' + errMsg + ' — ' + errDetail), 'danger');
				}
			} else {
				ui.addNotification(null, E('p', 'Ошибка сохранения подписки: ' + errMsg), 'danger');
			}
		}).then(function() {
			saving = false;
			saveBtn.disabled = false;
			saveBtn.textContent = sid ? 'Сохранить подписку' : 'Добавить подписку';
		});
	});
}

function formatSubRefreshError(res, err) {
	var r = (res && typeof res === 'object' && !Array.isArray(res))
		? res
		: ((err && err.subResult && typeof err.subResult === 'object')
			? err.subResult
			: ((err && err.result && typeof err.result === 'object') ? err.result : null));

	var itemCauses = [];
	var itemDetails = [];
	var results = (r && Array.isArray(r.results)) ? r.results : [];
	var multiResults = results.length > 1;
	var failedItems = results.filter(function(item) {
		return item && item.ok !== true && (
			item.ok === false || item.error || item.detail || Number(item.http_code) > 0 || item.error_code
		);
	});

	failedItems.forEach(function(item) {
		var itemLabel = String(item.name || item.id || '').trim();
		var code = Number(item.http_code);
		var itemErr = String(item.error || item.message || '').trim();
		var itemErrCode = String(item.error_code || '').trim();
		var itemDetail = String(item.detail || '').trim();

		var headParts = [];
		if (isFinite(code) && code > 0) {
			var codeStr = String(code);
			if (!itemErr || itemErr.indexOf(codeStr) === -1)
				headParts.push('HTTP ' + codeStr);
		}
		if (itemErr) headParts.push(itemErr);
		else if (itemErrCode) headParts.push(itemErrCode);

		var itemCause = headParts.join(' — ');
		if (!itemCause && itemDetail)
			itemCause = itemDetail.split(/\r?\n/)[0].trim();
		if (itemCause)
			itemCauses.push((multiResults && itemLabel) ? (itemLabel + ': ' + itemCause) : itemCause);
		if (itemDetail && itemDetail !== itemCause)
			itemDetails.push((multiResults && itemLabel) ? (itemLabel + ': ' + itemDetail) : itemDetail);
	});

	var resError = String((r && (r.error || r.message)) || '').trim();
	var resDetail = String((r && r.detail) || '').trim();
	var errError = String((err && err.error) || '').trim();
	var errDetail = String((err && err.detail) || '').trim();
	var errMessage = String((err && err.message) || '').trim();

	var cause = '';
	if (itemCauses.length) {
		cause = itemCauses.join('; ');
	} else if (resError) {
		cause = resError;
	} else if (resDetail) {
		cause = resDetail.split(/\r?\n/)[0].trim();
	} else if (errError) {
		cause = errError;
	} else if (errMessage) {
		cause = errMessage;
	} else if (errDetail) {
		cause = errDetail.split(/\r?\n/)[0].trim();
	}

	var detailParts = [];
	function addDetailPart(text) {
		var t = String(text || '').trim();
		if (!t || t === cause) return;
		if (detailParts.indexOf(t) === -1) detailParts.push(t);
	}
	if (itemDetails.length) addDetailPart(itemDetails.join('\n'));
	if (resDetail) addDetailPart(resDetail);
	if (errDetail) addDetailPart(errDetail);

	if (!cause && detailParts.length)
		cause = detailParts[0].split(/\r?\n/)[0].trim();
	if (!cause)
		cause = 'Не удалось обновить подписку';

	var detail = detailParts.join('\n');
	if (detail === cause) detail = '';

	return {
		cause: cause,
		detail: detail
	};
}

function notifySubRefreshError(helpers, prefix, info) {
	var cause = (info && info.cause) ? String(info.cause) : 'Не удалось обновить подписку';
	var detail = (info && info.detail) ? String(info.detail).trim() : '';
	if (detail && detail !== cause && detail.indexOf('\n') !== -1) {
		ui.addNotification(null, E('div', {}, [
			E('p', { 'style': 'margin:0 0 6px;' }, (prefix ? (prefix + ': ') : '') + cause),
			E('details', {}, [
				E('summary', { 'style': 'cursor:pointer;' }, 'Подробности'),
				E('pre', {
					'class': 'obs-mono',
					'style': 'margin:6px 0 0;max-height:180px;overflow:auto;white-space:pre-wrap;font-size:12px;'
				}, detail)
			])
		]), 'danger');
		return;
	}
	var msg = (detail && detail !== cause) ? (cause + ' — ' + detail) : cause;
	if (helpers && typeof helpers.notifyActionError === 'function')
		helpers.notifyActionError(prefix, msg);
	else
		ui.addNotification(null, E('p', (prefix ? (prefix + ': ') : '') + msg), 'danger');
}

function notifySubRefreshSuccess(label, res, isAll, subId) {
	var warnings = (res && Array.isArray(res.warnings)) ? res.warnings.map(function(w) {
		if (typeof w === 'string') return w.trim();
		if (w && typeof w === 'object') return String(w.message || w.warning || w.detail || '').trim();
		return String(w || '').trim();
	}).filter(Boolean) : [];
	if (!warnings.length && res && Array.isArray(res.results)) {
		res.results.forEach(function(item) {
			if (item && item.warning) warnings.push(String(item.warning).trim());
		});
		warnings = warnings.filter(Boolean);
	}
	if (warnings.length) {
		var warnTitle = isAll
			? 'Подписки обновлены с предупреждениями'
			: ('Подписка «' + label + '» обновлена с предупреждениями');
		ui.addNotification(null, E('div', {}, [
			E('p', { 'style': 'margin:0 0 4px;' }, warnTitle + ':'),
			warnings.length === 1
				? E('p', { 'style': 'margin:0;' }, warnings[0])
				: E('ul', { 'style': 'margin:0;padding-left:18px;' }, warnings.map(function(w) { return E('li', {}, w); }))
		]), 'warning');
		return;
	}
	var nodeCount = (res && res.node_count != null) ? Number(res.node_count) : null;
	if (nodeCount == null && res && Array.isArray(res.results)) {
		if (isAll) {
			var hasCount = false;
			var sum = 0;
			res.results.forEach(function(item) {
				if (item && item.node_count != null && isFinite(Number(item.node_count))) {
					hasCount = true;
					sum += Number(item.node_count);
				}
			});
			if (hasCount) nodeCount = sum;
		} else {
			var matched = res.results.filter(function(item) { return item && (!subId || item.id === subId); })[0] || res.results[0];
			if (matched && matched.node_count != null && isFinite(Number(matched.node_count)))
				nodeCount = Number(matched.node_count);
		}
	}
	var countSuffix = (nodeCount != null && isFinite(nodeCount)) ? (' (' + nodeCount + ' узлов)') : '';
	var okMsg = (isAll ? 'Все подписки обновлены' : ('Подписка «' + label + '» обновлена')) + countSuffix;
	ui.addNotification(null, E('p', okMsg), 'info');
}

function refreshSubscription(ctx, helpers, sub, onDone) {
	var sid = outboundId(sub);
	if (!ctx.state.trubaSubRefreshing) ctx.state.trubaSubRefreshing = {};
	if (ctx.state.trubaSubRefreshing[sid]) return;
	ctx.state.trubaSubRefreshing[sid] = true;
	if (typeof onDone === 'function') onDone();
	renderPanel(helpers);
	truba_api.refreshSubscription(sid, {
		onProgress: function(st) {
			if (!st) return;
			var msg = st.message || st.step;
			if (msg) ctx.state.trubaSubStep = String(msg);
		}
	}).then(function(res) {
		if (!res || res.ok !== true) {
			var info = formatSubRefreshError(res);
			var err = new Error(info.cause);
			if (info.detail) err.detail = info.detail;
			err.subResult = res;
			err.subErrorInfo = info;
			throw err;
		}
		notifySubRefreshSuccess(sub.name || sid, res, false, sid);
		return refreshAfterSave(helpers);
	}).catch(function(err) {
		var info = (err && err.subErrorInfo) ? err.subErrorInfo : formatSubRefreshError(err && (err.subResult || err.result), err);
		notifySubRefreshError(helpers, 'Ошибка обновления подписки «' + (sub.name || sid) + '»', info);
		return refreshAfterSave(helpers).catch(function() {});
	}).then(function() {
		delete ctx.state.trubaSubRefreshing[sid];
		ctx.state.trubaSubStep = '';
		if (typeof onDone === 'function') onDone();
		renderPanel(helpers);
	});
}

function deleteSubscription(ctx, helpers, sub, onDone) {
	var sid = outboundId(sub);
	ui_kit.openConfirm({
		title: 'Удалить подписку',
		message: 'Удалить подписку «' + (sub.name || sid) + '» и её кэшированные узлы?',
		confirmLabel: 'Удалить',
		onConfirm: function() {
			truba_api.deleteSubscription(sid).then(function(res) {
				var error = saveResponseError(res, 'Не удалось удалить подписку');
				if (error) throw new Error(error);
				ui.addNotification(null, E('p', 'Подписка удалена'), 'info');
				return refreshAfterSave(helpers);
			}).then(function() {
				if (typeof onDone === 'function') onDone();
				renderPanel(helpers);
			}).catch(function(err) {
				ui.addNotification(null, E('p', 'Ошибка удаления подписки: ' + (err ? err.message : '')), 'danger');
			});
		}
	});
}

function openSubscriptionsManager(ctx, helpers) {
	var modal = ui_kit.openDialog({ title: 'Подписки', wide: true });
	var expandedErrors = ctx.state.trubaSubErrorExpanded || (ctx.state.trubaSubErrorExpanded = {});
	function draw() {
		var state = ctx.state;
		var subs = (state.trubaConfig && Array.isArray(state.trubaConfig.subscriptions)) ? state.trubaConfig.subscriptions : [];
		modal.body.innerHTML = '';
		var toolbar = E('div', { 'class': 'xui-toolbar', 'style': 'margin-bottom:12px;' }, [
			E('div', { 'class': 'xui-toolbar-left' }, E('span', { 'class': 'xui-tag count' }, subs.length + ' подписок')),
			E('div', { 'class': 'xui-toolbar-right' }, [
				E('button', {
					'type': 'button', 'class': 'xui-btn', 'disabled': (!subs.length || state.trubaSubRefreshingAll) ? 'disabled' : null,
					'click': function(ev) {
						var btn = ev.currentTarget;
						state.trubaSubRefreshingAll = true;
						state.trubaSubRefreshStep = 'Обновление подписок...';
						draw();
						truba_api.refreshSubscription('', {
							onProgress: function(st) {
								var msg = st && (st.message || st.step);
								if (!msg) return;
								state.trubaSubRefreshStep = String(msg);
								if (btn && btn.isConnected) {
									btn.replaceChildren(icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), document.createTextNode(' ' + state.trubaSubRefreshStep));
								}
							}
						}).then(function(res) {
							if (!res || res.ok !== true) {
								var info = formatSubRefreshError(res);
								var err = new Error(info.cause);
								if (info.detail) err.detail = info.detail;
								err.subResult = res;
								err.subErrorInfo = info;
								throw err;
							}
							notifySubRefreshSuccess('', res, true, '');
							return refreshAfterSave(helpers);
						}).catch(function(err) {
							var info = (err && err.subErrorInfo) ? err.subErrorInfo : formatSubRefreshError(err && (err.subResult || err.result), err);
							notifySubRefreshError(helpers, 'Ошибка обновления всех подписок', info);
							return refreshAfterSave(helpers).catch(function() {});
						}).then(function() {
							state.trubaSubRefreshingAll = false;
							state.trubaSubRefreshStep = '';
							draw();
							renderPanel(helpers);
						});
					}
				}, state.trubaSubRefreshingAll
					? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), state.trubaSubRefreshStep || 'Обновление…']
					: '↻ Обновить все'),
				E('button', { 'type': 'button', 'class': 'xui-btn primary', 'click': function() { openSubscriptionEditor(ctx, helpers, null, draw); } }, '+ Добавить')
			])
		]);
		modal.body.appendChild(toolbar);
		if (!subs.length) {
			modal.body.appendChild(E('div', { 'class': 'xui-empty' }, 'Подписки пока не добавлены.'));
			return;
		}
		var grid = E('div', { 'class': 'xui-subscription-grid' });
		subs.forEach(function(sub) {
			var sid = outboundId(sub);
			var info = parseSubInfo(sub.sub_info) || {};
			var used = (Number(info.upload) || 0) + (Number(info.download) || 0);
			var total = Number(info.total) || 0;
			var pct = total > 0 ? Math.min(100, Math.max(0, Math.round(used / total * 100))) : 0;
			var expiry = formatExpireDate(info.expire);
			var refreshing = !!((state.trubaSubRefreshing || {})[sid]);
			var enabled = sub.enabled !== '0' && sub.enabled !== false && sub.enabled !== 0;
			var children = [
				E('div', { 'class': 'xui-card-head' }, [
					E('div', {}, [
						E('strong', {}, sub.name || sid),
						E('div', { 'class': 'xui-node-meta', 'style': 'margin-top:6px;' }, [
							E('span', { 'class': 'xui-tag ' + (enabled ? 'direct' : 'muted') }, enabled ? 'Вкл' : 'Выкл'),
							E('span', { 'class': 'xui-tag count' }, String(sub.node_count != null ? sub.node_count : ((sub.nodes || []).length)) + ' узлов'),
							E('span', { 'class': 'xui-tag attr' }, sub.format || 'auto')
						])
					]),
					E('button', { 'type': 'button', 'class': 'xui-icon-btn', 'title': 'Обновить подписку', 'disabled': refreshing ? 'disabled' : null, 'click': function() { refreshSubscription(ctx, helpers, sub, draw); } }, icons.svg(refreshing ? 'spinner' : 'refresh', { size: 14, class: refreshing ? 'obs-icon-spin' : '' }))
				])
			];
			var bodyChildren = [
				E('div', { 'class': 'obs-mono obs-px-field-hint', 'title': sub.url || '', 'style': 'overflow-wrap:anywhere;' }, utils.middleTruncate(sub.url || '—', 70)),
				E('div', { 'class': 'obs-px-field-hint' }, 'Обновление каждые ' + (sub.update_interval_h || 12) + ' ч · ' + (sub.group_mode || 'urltest')),
				E('div', { 'class': 'obs-mono obs-px-field-hint' }, 'Include: ' + (sub.filter_include || '—') + ' · Exclude: ' + (sub.filter_exclude || '—'))
			];
			if (total > 0) {
				bodyChildren.push(E('div', { 'class': 'xui-progress', 'role': 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct) }, E('span', { 'style': 'width:' + pct + '%;background:' + (pct >= 95 ? 'var(--obs-red)' : (pct >= 80 ? 'var(--obs-amber)' : 'var(--obs-accent)')) + ';' })));
				bodyChildren.push(E('div', { 'class': 'obs-mono obs-px-field-hint' }, utils.fmtBytes(used) + ' / ' + utils.fmtBytes(total) + ' · ' + pct + '%' + (expiry ? ' · до ' + expiry : '')));
			} else if (expiry) {
				bodyChildren.push(E('div', { 'class': 'obs-px-field-hint' }, 'Действует до ' + expiry));
			}
			if (sub.last_updated) bodyChildren.push(E('div', { 'class': 'obs-px-field-hint' }, 'Обновлено: ' + formatDateTime(sub.last_updated)));
			var lastErrorText = String(sub.last_error || '').trim();
			if (lastErrorText) {
				var httpCode = Number(sub.last_http_code);
				var detailText = String(sub.last_error_detail || '').trim();
				var hasDetail = !!(detailText && detailText !== lastErrorText);
				var isExpanded = !!(hasDetail && expandedErrors[sid]);
				var errHeaderChildren = [];
				if (isFinite(httpCode) && httpCode > 0)
					errHeaderChildren.push(E('span', { 'class': 'xui-tag block obs-mono' }, 'HTTP ' + httpCode));
				errHeaderChildren.push(E('span', { 'style': 'overflow-wrap:anywhere;flex:1;min-width:120px;' }, lastErrorText));
				var detailBox = null;
				if (hasDetail) {
					var copyDetailBtn = E('button', {
						'type': 'button',
						'class': 'xui-icon-btn',
						'title': 'Копировать подробности ошибки',
						'aria-label': 'Копировать подробности ошибки',
						'style': 'position:absolute;top:10px;right:8px;background:var(--obs-bg1);',
						'click': function() {
							copyText(detailText).then(function() {
								ui.addNotification(null, E('p', 'Подробности ошибки скопированы'), 'info');
							}).catch(function(err) {
								ui.addNotification(null, E('p', 'Не удалось скопировать: ' + (err ? err.message : '')), 'warning');
							});
						}
					}, icons.svg('copy', { size: 13 }));
					detailBox = E('div', {
						'style': 'position:relative;' + (isExpanded ? '' : 'display:none;')
					}, [
						E('pre', {
							'class': 'obs-mono obs-px-code-block',
							'style': 'margin-top:6px;max-height:180px;overflow:auto;white-space:pre-wrap;padding-right:36px;'
						}, detailText),
						copyDetailBtn
					]);
					var toggleBtn = E('button', {
						'type': 'button',
						'class': 'xui-btn sm ghost',
						'aria-expanded': isExpanded ? 'true' : 'false',
						'click': function() {
							var next = !expandedErrors[sid];
							expandedErrors[sid] = next;
							toggleBtn.textContent = next ? 'Скрыть' : 'Подробности';
							toggleBtn.setAttribute('aria-expanded', next ? 'true' : 'false');
							detailBox.style.display = next ? '' : 'none';
						}
					}, isExpanded ? 'Скрыть' : 'Подробности');
					errHeaderChildren.push(toggleBtn);
				}
				var errAlertChildren = [
					E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;width:100%;' }, errHeaderChildren)
				];
				if (detailBox) errAlertChildren.push(detailBox);
				bodyChildren.push(E('div', {
					'class': 'xui-alert err',
					'style': 'flex-direction:column;gap:4px;align-items:stretch;'
				}, errAlertChildren));
			} else if (Number(sub.total_parsed || 0) > 0 && Number(sub.node_count || 0) === 0) {
				bodyChildren.push(E('div', { 'class': 'xui-alert warn' },
					'Получено ' + Number(sub.total_parsed) + ' узлов, но все они исключены фильтрами Include / Exclude regex.'
				));
			}
			bodyChildren.push(E('div', { 'class': 'xui-toolbar', 'style': 'margin-top:10px;' }, [
				E('button', { 'type': 'button', 'class': 'xui-btn sm', 'click': function() { openSubscriptionEditor(ctx, helpers, sub, draw); } }, 'Редактировать'),
				E('button', { 'type': 'button', 'class': 'xui-btn sm danger', 'click': function() { deleteSubscription(ctx, helpers, sub, draw); } }, 'Удалить')
			]));
			children.push(E('div', { 'class': 'xui-card-body' }, bodyChildren));
			grid.appendChild(E('div', { 'class': 'xui-card' }, children));
		});
		modal.body.appendChild(grid);
	}
	draw();
}

function openImportModal(ctx, helpers) {
	var area = E('textarea', {
		'class': 'obs-inp obs-px-textarea obs-mono',
		'rows': '12',
		'placeholder': 'JSON с массивом outbounds или по одной ссылке на строку'
	});
	var importBtn = E('button', { 'type': 'button', 'class': 'xui-btn primary' }, 'Импортировать');
	var modal = ui_kit.openDialog({
		title: 'Импорт исходящих',
		wide: true,
		content: E('div', { 'class': 'xui-form' }, [
			E('div', { 'class': 'xui-alert info' }, 'Можно вставить экспортированный JSON, массив объектов или newline-separated URI.'),
			area
		]),
		footer: [E('button', { 'type': 'button', 'class': 'xui-btn ghost', 'click': function() { modal.close(); } }, 'Отмена'), importBtn]
	});
	importBtn.addEventListener('click', function() {
		var payload = area.value.trim();
		if (!payload) {
			ui.addNotification(null, E('p', 'Вставьте JSON или ссылки для импорта'), 'warning');
			return;
		}
		importBtn.disabled = true;
		importBtn.textContent = 'Импорт…';
		truba_api.importOutbounds(payload).then(function(res) {
			if (!res || res.ok !== true) throw new Error((res && (res.error || res.message)) || 'Импорт не выполнен');
			var errors = Array.isArray(res.errors) ? res.errors : [];
			ui.addNotification(null, E('p', 'Импортировано исходящих: ' + (res.imported || 0) + (errors.length ? '; ошибок: ' + errors.length : '')), errors.length ? 'warning' : 'info');
			modal.close();
			return refreshAfterSave(helpers);
		}).catch(function(err) {
			ui.addNotification(null, E('p', 'Ошибка импорта: ' + (err ? err.message : '')), 'danger');
			importBtn.disabled = false;
			importBtn.textContent = 'Импортировать';
		});
	});
}

function downloadText(filename, text, mime) {
	var blob = new Blob([text], { type: mime || 'application/json' });
	var url = URL.createObjectURL(blob);
	var link = document.createElement('a');
	link.href = url;
	link.download = filename;
	document.body.appendChild(link);
	link.click();
	document.body.removeChild(link);
	URL.revokeObjectURL(url);
}

function openExportModal() {
	var area = E('textarea', { 'class': 'obs-inp obs-px-textarea obs-mono', 'rows': '16', 'readonly': 'readonly' });
	var view = 'json';
	var exportData = null;
	var copyBtn = E('button', { 'type': 'button', 'class': 'xui-btn', 'disabled': 'disabled' }, 'Копировать');
	var downloadBtn = E('button', { 'type': 'button', 'class': 'xui-btn primary', 'disabled': 'disabled' }, 'Скачать .json');
	var jsonBtn = E('button', { 'type': 'button', 'class': 'xui-seg-btn active', 'disabled': 'disabled' }, 'JSON');
	var uriBtn = E('button', { 'type': 'button', 'class': 'xui-seg-btn', 'disabled': 'disabled' }, 'URI list');
	function draw() {
		if (!exportData) { area.value = 'Экспорт…'; return; }
		area.value = view === 'uri' ? String(exportData.uris || '') : JSON.stringify(exportData, null, 2);
		jsonBtn.className = 'xui-seg-btn' + (view === 'json' ? ' active' : '');
		uriBtn.className = 'xui-seg-btn' + (view === 'uri' ? ' active' : '');
	}
	jsonBtn.addEventListener('click', function() { view = 'json'; draw(); });
	uriBtn.addEventListener('click', function() { view = 'uri'; draw(); });
	copyBtn.addEventListener('click', function() {
		copyText(area.value).then(function() { ui.addNotification(null, E('p', 'Экспорт скопирован в буфер обмена'), 'info'); }).catch(function(err) {
			ui.addNotification(null, E('p', 'Не удалось скопировать: ' + (err ? err.message : '')), 'warning');
		});
	});
	downloadBtn.addEventListener('click', function() {
		if (exportData) downloadText('truba_outbounds_' + new Date().toISOString().slice(0, 10) + '.json', JSON.stringify(exportData, null, 2));
	});
	ui_kit.openDialog({
		title: 'Экспорт исходящих',
		wide: true,
		content: E('div', { 'class': 'xui-form' }, [E('div', { 'class': 'xui-seg' }, [jsonBtn, uriBtn]), area]),
		footer: [E('span', {}), E('div', { 'class': 'xui-toolbar-right' }, [copyBtn, downloadBtn])]
	});
	draw();
	truba_api.exportOutbounds().then(function(res) {
		if (!res || res.ok === false) throw new Error((res && (res.error || res.message)) || 'Пустой ответ exportOutbounds');
		exportData = res;
		[jsonBtn, uriBtn, copyBtn, downloadBtn].forEach(function(btn) { btn.disabled = false; });
		draw();
	}).catch(function(err) {
		area.value = 'Ошибка экспорта: ' + (err ? err.message : '');
	});
}

function deleteOutbound(ctx, helpers, ob) {
	var id = outboundId(ob);
	ui_kit.openConfirm({
		title: 'Удалить исходящий',
		message: 'Удалить «' + (ob.name || id) + '»? Секции, которые используют его, потребуют другого выхода.',
		confirmLabel: 'Удалить',
		onConfirm: function() {
			truba_api.deleteOutbound(id).then(function(res) {
				var error = saveResponseError(res, 'Не удалось удалить исходящий');
				if (error) throw new Error(error);
				ui.addNotification(null, E('p', 'Исходящий удалён'), 'info');
				return refreshAfterSave(helpers);
			}).catch(function(err) {
				ui.addNotification(null, E('p', 'Ошибка удаления: ' + (err ? err.message : '')), 'danger');
			});
		}
	});
}

function buildOutboundRow(ctx, helpers, ob, index) {
	var state = ctx.state;
	var id = outboundId(ob);
	var name = ob.name || id;
	var builtin = isBuiltinOutbound(ob);
	var clashTag = resolveCompiledClashTag(ctx, ob);
	var testing = !!((state.proxyOutboundTesting || {})[id]) || !!((state.proxyDelaysTesting || {})[clashTag]);
	var delay = getStoredDelay(ctx, ob);
	var delayErr = getStoredDelayError(ctx, ob);
	var showExit = !!state.proxyOutboundShowExitIp;
	var exitIp = outboundExitIp(ctx, ob);
	var traffic = outboundTraffic(ctx, ob);
	var enabled = ob.enabled !== '0' && ob.enabled !== false && ob.enabled !== 0;
	var tags = outboundTags(ob).map(function(tag) { return E('span', { 'class': 'xui-tag ' + tag.cls }, tag.text); });
	var edit = function() { if (builtin) openBuiltinInfo(ob); else openOutboundEditor(ctx, helpers, ob); };
	var editBtn = E('button', { 'type': 'button', 'class': 'xui-icon-btn', 'title': builtin ? 'Информация о встроенном исходящем' : 'Редактировать ' + name, 'aria-label': 'Редактировать ' + name, 'click': edit }, icons.svg('edit', { size: 13 }));
	var actions = [editBtn];
	if (!builtin) {
		var menuBtn = E('button', { 'type': 'button', 'class': 'xui-icon-btn', 'aria-label': 'Действия с ' + name }, icons.svg('moreHorizontal', { size: 14 }));
		actions.push(buildDropdown(menuBtn, [
			{ label: 'Редактировать', icon: 'edit', onClick: edit },
			{ label: 'Дублировать', icon: 'copy', onClick: function() {
				var copy = Object.assign({}, ob, { id: undefined, name: name + ' (копия)', enabled: '1' });
				delete copy['.name'];
				saveOutbound(ctx, helpers, copy, 'Создана копия «' + name + '»');
			} },
			{ label: enabled ? 'Отключить' : 'Включить', icon: enabled ? 'close' : 'check', onClick: function() {
				saveOutbound(ctx, helpers, Object.assign({}, ob, { id: id, enabled: enabled ? '0' : '1' }), name + (enabled ? ' отключён' : ' включён'));
			} },
			{ label: 'Копировать URI', icon: 'externalLink', disabled: !ob.raw_uri, onClick: function() {
				copyText(ob.raw_uri || '').then(function() { ui.addNotification(null, E('p', 'URI скопирован'), 'info'); }).catch(function(err) {
					ui.addNotification(null, E('p', 'Не удалось скопировать URI: ' + (err ? err.message : '')), 'warning');
				});
			} },
			{ label: 'Копировать JSON', icon: 'copy', disabled: !ob.raw_json, onClick: function() {
				copyText(formatRawJsonText(ob.raw_json)).then(function() { ui.addNotification(null, E('p', 'JSON скопирован'), 'info'); }).catch(function(err) {
					ui.addNotification(null, E('p', 'Не удалось скопировать JSON: ' + (err ? err.message : '')), 'warning');
				});
			} },
			{ sep: true },
			{ label: 'Удалить', icon: 'trash', danger: true, onClick: function() { deleteOutbound(ctx, helpers, ob); } }
		], true));
	}
	var delayEl = renderDelayEl(testing, delay, delayErr);
	var testBtn = E('button', {
		'type': 'button',
		'class': 'xui-icon-btn bolt' + (builtin ? ' disabled' : ''),
		'disabled': (builtin || testing) ? 'disabled' : null,
		'title': builtin ? 'Встроенный исходящий не требует проверки' : 'Проверить ' + name,
		'aria-label': 'Проверить ' + name,
		'click': function() { runOutboundTest(ctx, helpers, ob, false); }
	}, icons.svg(testing ? 'spinner' : 'zap', { size: 14, class: testing ? 'obs-icon-spin' : '' }));
	return E('tr', { 'class': enabled || builtin ? '' : 'obs-rule-off' }, [
		E('td', { 'class': 'xui-col-tight' }, E('div', { 'class': 'xui-node-actions xui-cell-inline' }, [E('span', { 'class': 'xui-route-idx obs-mono' }, String(index))].concat(actions))),
		E('td', {}, [E('strong', { 'class': 'xui-node-name', 'title': id }, name), E('div', { 'class': 'xui-node-meta' }, tags)]),
		E('td', {}, E('span', { 'class': 'xui-tag addr', 'title': outboundAddress(ob) }, outboundAddress(ob))),
		E('td', { 'class': 'obs-mono' }, exitIp ? (showExit ? exitIp : '•••.•••.•••.•••') : '—'),
		E('td', {}, outboundCountry(ob)),
		E('td', {}, traffic ? E('span', { 'class': 'xui-traffic' }, [
			E('span', { 'class': 'up' }, '↑ ' + utils.fmtBytes(traffic.up)),
			E('span', { 'class': 'down' }, '↓ ' + utils.fmtBytes(traffic.down))
		]) : E('span', { 'class': 'sm-text-muted' }, '—')),
		E('td', {}, delayEl),
		E('td', { 'class': 'xui-col-tight' }, testBtn)
	]);
}

function renderDelayEl(testing, delay, errCode) {
	if (testing) return E('span', { 'class': 'xui-latency warn' }, [icons.svg('spinner', { size: 12, class: 'obs-icon-spin' }), ' …']);
	if (delay == null || delay === '') return E('span', { 'class': 'sm-text-muted' }, '—');
	if (!(Number(delay) > 0)) {
		var meta = delayErrorMeta(errCode);
		return E('span', { 'class': 'xui-latency ' + meta.cls, 'title': meta.title }, meta.text);
	}
	var n = Number(delay);
	return E('span', { 'class': 'xui-latency ' + (n < 120 ? 'ok' : (n <= 350 ? 'warn' : 'err')) }, Math.round(n) + ' мс');
}

function collectSubscriptionNodes(subscriptions, configuredOutbounds) {
	var nodes = [];
	var reserved = { direct: true, block: true };
	(Array.isArray(configuredOutbounds) ? configuredOutbounds : []).forEach(function(o) {
		var oid = outboundId(o);
		if (oid) reserved[oid] = true;
	});
	(subscriptions || []).forEach(function(sub) {
		var subId = outboundId(sub);
		var subName = sub.name || subId || 'Подписка';
		var used = {};
		(Array.isArray(sub.nodes) ? sub.nodes : []).forEach(function(node, idx) {
			if (!node || typeof node !== 'object') return;
			var ref = String(node.ref || node.id || (subId ? ('subnode:' + subId + ':' + idx) : (node.tag || ('node_' + idx))));
			var baseTag = String(node.tag || ((node.server || '') + ':' + (node.server_port || node.port || ''))).trim() || ('node_' + idx);
			var compiledTag = baseTag;
			var c = 1;
			while (used[compiledTag] || reserved[compiledTag]) {
				c++;
				compiledTag = baseTag + ' #' + c;
			}
			used[compiledTag] = true;
			nodes.push({
				sub: sub,
				subName: subName,
				node: node,
				ref: ref,
				testTarget: Object.assign({}, node, {
					ref: ref,
					id: ref,
					name: node.tag || node.name || compiledTag,
					_compiledClashTag: compiledTag
				})
			});
		});
	});
	return nodes;
}

function buildSubscriptionNodesCard(ctx, helpers, subNodes) {
	if (!subNodes.length) return null;
	var state = ctx.state || {};
	var rows = subNodes.map(function(item, idx) {
		var node = item.node;
		var target = item.testTarget;
		var ref = item.ref;
		var tagLabel = node.tag || node.name || ref || '—';
		var clashTag = resolveCompiledClashTag(ctx, target);
		var testing = !!((state.proxyOutboundTesting || {})[ref]) || !!((state.proxyDelaysTesting || {})[clashTag]);
		var delay = getStoredDelay(ctx, target);
		var delayErr = getStoredDelayError(ctx, target);
		var traffic = outboundTraffic(ctx, target);
		var pseudo = {
			type: node.type,
			transport: node.transport,
			security: node.security,
			tls: node.tls,
			subscription_name: item.subName
		};
		var tags = outboundTags(pseudo, { showTcp: true, mutedSub: true }).map(function(tag) {
			return E('span', { 'class': 'xui-tag ' + tag.cls }, tag.text);
		});
		var testBtn = E('button', {
			'type': 'button',
			'class': 'xui-icon-btn bolt',
			'disabled': testing ? 'disabled' : null,
			'title': 'Проверить ' + tagLabel,
			'aria-label': 'Проверить ' + tagLabel,
			'click': function() { runOutboundTest(ctx, helpers, target, false); }
		}, icons.svg(testing ? 'spinner' : 'zap', { size: 14, class: testing ? 'obs-icon-spin' : '' }));
		return E('tr', {}, [
			E('td', { 'class': 'xui-col-tight obs-mono sm-text-muted' }, String(idx + 1)),
			E('td', {}, [
				E('strong', { 'class': 'xui-node-name', 'title': ref }, tagLabel),
				E('div', { 'class': 'xui-node-meta' }, tags)
			]),
			E('td', {}, E('span', { 'class': 'xui-tag addr', 'title': outboundAddress(node) }, outboundAddress(node))),
			E('td', {}, traffic ? E('span', { 'class': 'xui-traffic' }, [
				E('span', { 'class': 'up' }, '↑ ' + utils.fmtBytes(traffic.up)),
				E('span', { 'class': 'down' }, '↓ ' + utils.fmtBytes(traffic.down))
			]) : E('span', { 'class': 'sm-text-muted' }, '—')),
			E('td', {}, renderDelayEl(testing, delay, delayErr)),
			E('td', { 'class': 'xui-col-tight' }, testBtn)
		]);
	});

	return E('section', { 'class': 'xui-card' }, [
		E('div', { 'class': 'xui-card-head' }, [
			E('div', {}, [
				E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
					E('span', {}, 'Из подписок исходящих (только для чтения)'),
					E('span', { 'class': 'xui-tag count' }, String(subNodes.length))
				]),
				E('div', { 'class': 'xui-card-sub' }, 'Импортировано из ваших активных подписок. Управление ими доступно на панели «Подписки» выше.')
			])
		]),
		E('div', { 'class': 'xui-table-wrap' }, E('table', { 'class': 'xui-table' }, [
			E('thead', {}, E('tr', {}, [
				E('th', { 'class': 'xui-col-tight' }, '#'),
				E('th', {}, 'Тег'),
				E('th', {}, 'Адрес'),
				E('th', {}, 'Трафик'),
				E('th', {}, 'Задержка'),
				E('th', { 'class': 'xui-col-tight' }, 'Проверить')
			])),
			E('tbody', {}, rows)
		]))
	]);
}

function vpnProtoLabel(iface) {
	var raw = String((iface && (iface.proto || iface.protocol || iface.type)) || '').toLowerCase();
	var dev = String((iface && (iface.device || iface.name)) || '').toLowerCase();
	if (raw.indexOf('amnezia') >= 0 || /^awg/i.test(dev)) return 'AmneziaWG';
	if (raw.indexOf('wireguard') >= 0 || raw === 'wg' || /^wg/i.test(dev)) return 'WireGuard';
	if (raw.indexOf('openvpn') >= 0 || raw.indexOf('ovpn') >= 0 || /^tun/i.test(dev)) return 'OpenVPN';
	return (iface && (iface.type || iface.proto)) ? String(iface.type || iface.proto) : 'VPN';
}

function buildSystemVpnInterfacesCard(sysIfaces) {
	var vpns = (Array.isArray(sysIfaces) ? sysIfaces : []).filter(function(iface) {
		return iface && String(iface.kind || '').toLowerCase() === 'vpn';
	});
	if (!vpns.length) return null;
	var rows = vpns.map(function(iface) {
		var dev = String(iface.device || iface.name || '—');
		var isUp = iface.up === true || iface.up === 1 || iface.up === '1' || String(iface.state || '').toUpperCase() === 'UP';
		var ip = String(iface.ip || iface.ipv4 || iface.address || (Array.isArray(iface.addrs) && iface.addrs[0]) || '—');
		var proto = vpnProtoLabel(iface);
		return E('tr', {}, [
			E('td', {}, E('div', { 'class': 'xui-node-meta' }, utils.notNull([
				E('strong', { 'class': 'obs-mono' }, dev),
				iface.network ? E('span', { 'class': 'xui-tag muted' }, String(iface.network)) : null
			]))),
			E('td', {}, E('span', { 'class': 'xui-tag proto' }, proto)),
			E('td', {}, E('span', { 'class': 'xui-tag ' + (isUp ? 'direct' : 'muted') }, isUp ? 'UP' : 'DOWN')),
			E('td', {}, E('span', { 'class': 'xui-tag addr' }, ip))
		]);
	});
	return E('section', { 'class': 'xui-card' }, [
		E('div', { 'class': 'xui-card-head' }, [
			E('div', {}, [
				E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
					E('span', {}, 'Системные VPN-интерфейсы'),
					E('span', { 'class': 'xui-tag count' }, String(vpns.length))
				]),
				E('div', { 'class': 'xui-card-sub' }, 'Доступны напрямую в Маршрутизации → Тег исходящего')
			])
		]),
		E('div', { 'class': 'xui-table-wrap' }, E('table', { 'class': 'xui-table' }, [
			E('thead', {}, E('tr', {}, [
				E('th', {}, 'Интерфейс'),
				E('th', {}, 'Протокол'),
				E('th', {}, 'Статус'),
				E('th', {}, 'IP-адрес')
			])),
			E('tbody', {}, rows)
		]))
	]);
}

function buildProxyNodesPanel(ctx, helpers) {
	var h = helpers || {};
	var state = ctx.state || {};
	if (!state.trubaConfig && !state.trubaConfigLoading && typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(false);
	if (!state.proxyOutboundTestMode || state.proxyOutboundTestMode === 'http') state.proxyOutboundTestMode = 'real';
	if (!state.proxyOutboundTesting) state.proxyOutboundTesting = {};
	if (!state.proxyOutboundDelays) state.proxyOutboundDelays = {};
	if (!state.proxyOutboundErrors) state.proxyOutboundErrors = {};
	var cfg = state.trubaConfig || {};
	if (!Array.isArray(cfg.system_interfaces) && !state.trubaSysIfaces && !state.trubaSysIfacesLoading && typeof truba_api.getSystemInterfaces === 'function') {
		state.trubaSysIfacesLoading = true;
		truba_api.getSystemInterfaces().then(function(res) {
			state.trubaSysIfacesLoading = false;
			if (res && Array.isArray(res.interfaces)) state.trubaSysIfaces = res.interfaces;
			else if (Array.isArray(res)) state.trubaSysIfaces = res;
			else state.trubaSysIfaces = [];
			var isFocused = (typeof h.isFormControlFocused === 'function' && h.isFormControlFocused()) ||
				(ctx && typeof ctx.isFormControlFocused === 'function' && ctx.isFormControlFocused());
			var modalOpen = !!(ctx && typeof ctx.hasOpenModal === 'function' && ctx.hasOpenModal());
			if (!isFocused && !modalOpen) renderPanel(h);
		}).catch(function() {
			state.trubaSysIfacesLoading = false;
			state.trubaSysIfaces = [];
		});
	}
	var sysIfaces = Array.isArray(cfg.system_interfaces) ? cfg.system_interfaces : (Array.isArray(state.trubaSysIfaces) ? state.trubaSysIfaces : []);
	var configured = Array.isArray(cfg.outbounds) ? cfg.outbounds : [];
	var subscriptions = Array.isArray(cfg.subscriptions) ? cfg.subscriptions : [];
	var subNodes = collectSubscriptionNodes(subscriptions, configured);
	var outbounds = configured.filter(function(ob) { return !isBuiltinOutbound(ob); });
	var direct = configured.filter(function(ob) { return isBuiltinKind(ob, 'direct'); })[0] || { id: 'direct', name: 'Direct', type: 'direct', enabled: '1' };
	var blocked = configured.filter(function(ob) { return isBuiltinKind(ob, 'block'); })[0] || { id: 'blocked', name: 'Blocked', type: 'block', enabled: '1' };
	outbounds.push(direct, blocked);
	var container = E('div', { 'id': 'sm-proxy-nodes-panel', 'class': 'xui-wrap' });
	var addBtn = E('button', { 'type': 'button', 'class': 'xui-btn primary', 'click': function() { openOutboundEditor(ctx, h, null); } }, '+ Исходящие');
	var subsBtn = E('button', { 'type': 'button', 'class': 'xui-btn', 'click': function() { openSubscriptionsManager(ctx, h); } }, ['☁ Подписки ', E('span', { 'class': 'xui-tag count' }, String(subscriptions.length))]);
	var moreBtn = E('button', { 'type': 'button', 'class': 'xui-btn' }, '⋮ ещё');
	var moreMenu = buildDropdown(moreBtn, [
		{ label: 'Импорт исходящих', icon: 'upload', onClick: function() { openImportModal(ctx, h); } },
		{ label: 'Экспорт исходящих', icon: 'download', onClick: openExportModal }
	]);
	var testModes = [
		{ id: 'real', label: 'Реальный (Clash)', title: 'Сквозной тест через активное ядро (единый с Дашбордом)' },
		{ id: 'tcp', label: 'TCP (прямой)', title: 'Прямое TCP/ICMP подключение с роутера без туннеля (для диагностики)' }
	];
	var modeSeg = E('div', { 'class': 'xui-seg', 'role': 'group', 'aria-label': 'Режим проверки задержки' }, testModes.map(function(item) {
		return E('button', {
			'type': 'button',
			'class': 'xui-seg-btn' + (state.proxyOutboundTestMode === item.id ? ' active' : ''),
			'aria-pressed': state.proxyOutboundTestMode === item.id ? 'true' : 'false',
			'title': item.title || null,
			'click': function() { state.proxyOutboundTestMode = item.id; renderPanel(h); }
		}, item.label);
	}));
	var testAllBtn = E('button', {
		'type': 'button', 'class': 'xui-btn primary', 'disabled': state.proxyOutboundTestingAll ? 'disabled' : null,
		'click': function() {
			if (state.proxyOutboundTestingAll) return;
			var queue = outbounds.filter(function(ob) { return !isBuiltinOutbound(ob); })
				.concat(subNodes.map(function(item) { return item.testTarget; }));
			if (!queue.length) {
				ui.addNotification(null, E('p', 'Нет пользовательских исходящих для проверки'), 'info');
				return;
			}
			state.proxyOutboundTestingAll = true;
			renderPanel(h);
			var idx = 0;
			var concurrency = Math.min(5, queue.length);
			function worker() {
				if (idx >= queue.length || (ctx.root && !ctx.root.isConnected)) return Promise.resolve();
				var item = queue[idx++];
				return runOutboundTest(ctx, h, item, true).then(worker, worker);
			}
			var workers = [];
			for (var wi = 0; wi < concurrency; wi++) workers.push(worker());
			Promise.all(workers).then(function() {
				state.proxyOutboundTestingAll = false;
				if (typeof h.fetchProxyData === 'function') h.fetchProxyData(true);
				ui.addNotification(null, E('p', 'Проверка всех исходящих завершена'), 'info');
				renderPanel(h);
			});
		}
	}, state.proxyOutboundTestingAll ? 'Тестирование…' : '▶ Тестировать все');
	var refreshBtn = E('button', {
		'type': 'button', 'class': 'xui-btn icon-only', 'title': 'Обновить конфигурацию и телеметрию', 'aria-label': 'Обновить',
		'click': function() {
			if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
			if (typeof h.fetchProxyData === 'function') h.fetchProxyData(true);
			if (typeof h.fetchTrubaStatus === 'function') h.fetchTrubaStatus(true);
		}
	}, icons.svg('refresh', { size: 15 }));
	var BUSY_BTN_BG = 'color-mix(in srgb, var(--obs-amber, #f59e0b) 28%, var(--obs-bg2))';
	var BUSY_BTN_COLOR = 'var(--obs-amber, #f59e0b)';
	var BUSY_BTN_STYLE = 'background:' + BUSY_BTN_BG + ';border-color:' + BUSY_BTN_COLOR + ';color:' + BUSY_BTN_COLOR + ';';
	function setApplyNodesBusy(btn, busy) {
		if (!btn || !btn.isConnected) return;
		if (busy) {
			btn.disabled = true;
			btn.setAttribute('aria-busy', 'true');
			if (btn.classList) btn.classList.add('is-busy');
			btn.style.background = BUSY_BTN_BG;
			btn.style.borderColor = BUSY_BTN_COLOR;
			btn.style.color = BUSY_BTN_COLOR;
		} else {
			btn.disabled = false;
			btn.removeAttribute('aria-busy');
			if (btn.classList) btn.classList.remove('is-busy');
			btn.style.background = '';
			btn.style.borderColor = '';
			btn.style.color = '';
		}
	}
	var applyNodesIsBusy = !!(state.trubaApplying || (state.trubaActionBusy && state.trubaActionOp === 'apply'));
	var applyNodesBtn = null;
	applyNodesBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn' + (applyNodesIsBusy ? ' is-busy' : ''),
		'disabled': (state.trubaApplying || state.trubaActionBusy) ? 'disabled' : null,
		'aria-busy': applyNodesIsBusy ? 'true' : null,
		'style': applyNodesIsBusy ? BUSY_BTN_STYLE : null,
		'title': 'Применить изменения Outbounds и перезагрузить конфигурацию прокси',
		'click': function() {
			if (state.trubaApplying || state.trubaActionBusy) return;
			if (typeof h.runProxyAction === 'function') {
				h.runProxyAction('apply', {
					btnEl: applyNodesBtn,
					successMessage: 'Outbounds и конфигурация применены!',
					errorPrefix: 'Ошибка применения конфигурации'
				});
				return;
			}
			state.trubaApplying = true;
			state.trubaApplyStep = 'Применение...';
			setApplyNodesBusy(applyNodesBtn, true);
			truba_api.runTrackedAction('apply', {
				onProgress: function(st) {
					var msg = st && (st.message || st.step);
					if (!msg) return;
					state.trubaApplyStep = String(msg);
				}
			}).then(function(res) {
				state.trubaApplying = false;
				state.trubaApplyStep = '';
				setApplyNodesBusy(applyNodesBtn, false);
				if (!res || res.ok === false) {
					ui.addNotification(null, E('p', 'Ошибка применения: ' + ((res && (res.detail || res.error || res.message)) || '')), 'danger');
				} else {
					ui.addNotification(null, E('p', 'Outbounds и конфигурация применены!'), 'info');
				}
				if (typeof h.fetchTrubaStatus === 'function') h.fetchTrubaStatus(true);
				if (typeof h.fetchProxyData === 'function') h.fetchProxyData(true);
				renderPanel(h);
			}).catch(function(err) {
				state.trubaApplying = false;
				state.trubaApplyStep = '';
				setApplyNodesBusy(applyNodesBtn, false);
				ui.addNotification(null, E('p', 'Ошибка применения: ' + (err ? (err.detail || err.message) : '')), 'danger');
				renderPanel(h);
			});
		}
	}, [icons.svg('play', { class: 'obs-inline-icon' }), 'Применить']);

	container.appendChild(E('div', { 'class': 'xui-toolbar' }, [
		E('div', { 'class': 'xui-toolbar-left' }, [addBtn, subsBtn, applyNodesBtn, moreMenu]),
		E('div', { 'class': 'xui-toolbar-right' }, [modeSeg, testAllBtn, refreshBtn])
	]));
	if (state.trubaConfigError) container.appendChild(E('div', { 'class': 'xui-alert err' }, String(state.trubaConfigError)));
	else if (!state.trubaConfig && state.trubaConfigLoading) container.appendChild(E('div', { 'class': 'xui-alert info' }, 'Загрузка конфигурации Outbounds…'));
	var eyeBtn = E('button', {
		'type': 'button', 'class': 'xui-icon-btn', 'title': state.proxyOutboundShowExitIp ? 'Скрыть exit IP' : 'Показать exit IP',
		'aria-label': state.proxyOutboundShowExitIp ? 'Скрыть exit IP' : 'Показать exit IP',
		'aria-pressed': state.proxyOutboundShowExitIp ? 'true' : 'false',
		'click': function() { state.proxyOutboundShowExitIp = !state.proxyOutboundShowExitIp; renderPanel(h); }
	}, state.proxyOutboundShowExitIp ? '◉' : '◎');
	var rows = outbounds.map(function(ob, index) { return buildOutboundRow(ctx, h, ob, index + 1); });
	container.appendChild(E('div', { 'class': 'xui-table-wrap' }, E('table', { 'class': 'xui-table' }, [
		E('thead', {}, E('tr', {}, [
			E('th', { 'class': 'xui-col-tight' }, '#'), E('th', {}, 'Тег'), E('th', {}, 'Адрес'),
			E('th', {}, E('div', { 'class': 'xui-node-actions xui-cell-inline' }, ['Выход', eyeBtn])),
			E('th', {}, 'Страна'), E('th', {}, 'Трафик'), E('th', {}, 'Задержка'), E('th', { 'class': 'xui-col-tight' }, 'Проверить')
		])),
		E('tbody', {}, rows)
	])));
	var subNodesCard = buildSubscriptionNodesCard(ctx, h, subNodes);
	if (subNodesCard) container.appendChild(subNodesCard);
	var vpnCard = buildSystemVpnInterfacesCard(sysIfaces);
	if (vpnCard) container.appendChild(vpnCard);
	return container;
}

return baseclass.extend({
	buildProxyNodesPanel: buildProxyNodesPanel
});
