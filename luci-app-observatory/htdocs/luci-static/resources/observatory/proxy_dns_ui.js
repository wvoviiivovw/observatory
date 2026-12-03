'use strict';
'require baseclass';
'require ui';
'require observatory.truba_api as truba_api';
'require observatory.utils as utils';
'require observatory.icons as icons';

var DOH_NORMAL_SERVERS = [
	{ id: 'quad9', name: 'Quad9', host: 'dns.quad9.net/dns-query', url: 'https://dns.quad9.net/dns-query', bootstrap: '9.9.9.9' },
	{ id: 'cloudflare', name: 'Cloudflare', host: 'cloudflare-dns.com/dns-query', url: 'https://cloudflare-dns.com/dns-query', bootstrap: '1.1.1.1' },
	{ id: 'google', name: 'Google', host: 'dns.google/dns-query', url: 'https://dns.google/dns-query', bootstrap: '8.8.8.8' },
	{ id: 'yandex', name: 'Яндекс', host: 'common.dot.dns.yandex.net/dns-query', url: 'https://common.dot.dns.yandex.net/dns-query', bootstrap: '77.88.8.8' },
	{ id: 'yandex_safe', name: 'Яндекс · Защита от угроз', host: 'safe.dot.dns.yandex.net/dns-query', url: 'https://safe.dot.dns.yandex.net/dns-query', bootstrap: '77.88.8.8' },
	{ id: 'yandex_family', name: 'Яндекс · Семейный фильтр', host: 'family.dot.dns.yandex.net/dns-query', url: 'https://family.dot.dns.yandex.net/dns-query', bootstrap: '77.88.8.8' },
	{ id: 'controld', name: 'Control D', host: 'freedns.controld.com/p0', url: 'https://freedns.controld.com/p0', bootstrap: '76.76.2.0' },
	{ id: 'dns4eu', name: 'DNS4EU', host: 'unfiltered.joindns4.eu/dns-query', url: 'https://unfiltered.joindns4.eu/dns-query', bootstrap: '86.54.11.100' }
];

var DOH_GEO_SERVERS = [
	{ id: 'comss', name: 'Comss', host: 'dns.comss.one/dns-query', url: 'https://dns.comss.one/dns-query' },
	{ id: 'xbox', name: 'XBOX', host: 'xbox-dns.ru/dns-query', url: 'https://xbox-dns.ru/dns-query' },
	{ id: 'dns_ai', name: 'DNS-AI', host: 'dns.dns-ai.ru/dns-query', url: 'https://dns.dns-ai.ru/dns-query' },
	{ id: 'bezmezhau', name: 'Bezmezhau', host: 'sync.bezmezhau.com/dns-query', url: 'https://sync.bezmezhau.com/dns-query' },
	{ id: 'geohide_eu', name: 'GeoHide EU', host: 'eu.geohide.ru/dns-query', url: 'https://eu.geohide.ru/dns-query' },
	{ id: 'geohide_us', name: 'GeoHide US', host: 'us.geohide.ru/dns-query', url: 'https://us.geohide.ru/dns-query' },
	{ id: 'malw', name: 'MALW', host: 'dns.malw.link/dns-query', url: 'https://dns.malw.link/dns-query' },
	{ id: 'webshift', name: 'WebShift', host: 'd.webshiftvpn.ru/dns-query', url: 'https://d.webshiftvpn.ru/dns-query' },
	{ id: 'dagami', name: 'Dagami', host: 'dns.dagami.net/dns-query', url: 'https://dns.dagami.net/dns-query' },
	{ id: 'magicdns', name: 'MagicDNS', host: 'dns.magicdns.ru/dns-query', url: 'https://dns.magicdns.ru/dns-query' },
	{ id: 'tamaev', name: 'tamaev-gifts.xyz', host: 'dns.tamaev-gifts.xyz/dns-query', url: 'https://dns.tamaev-gifts.xyz/dns-query' },
	{ id: 'zombiez', name: 'zombiez.ru', host: 'dns.zombiez.ru/dns-query', url: 'https://dns.zombiez.ru/dns-query' },
	{ id: 'wlrus', name: 'wlrus.cfd', host: 'dns.wlrus.cfd/dns-query', url: 'https://dns.wlrus.cfd/dns-query' },
	{ id: 'magicinfo', name: 'magicinfo.art', host: 'api.magicinfo.art/dns-query', url: 'https://api.magicinfo.art/dns-query' },
	{ id: 'quicbest', name: 'quic.best', host: 'w.quic.best/dns-query', url: 'https://w.quic.best/dns-query' }
];

var DOT_NORMAL_SERVERS = [
	{ id: 'quad9', name: 'Quad9', host: 'dns.quad9.net:853', url: 'tls://dns.quad9.net', bootstrap: '9.9.9.9' },
	{ id: 'cloudflare', name: 'Cloudflare', host: '1.1.1.1:853', url: 'tls://1.1.1.1', bootstrap: '1.1.1.1' },
	{ id: 'google', name: 'Google', host: 'dns.google:853', url: 'tls://dns.google', bootstrap: '8.8.8.8' },
	{ id: 'yandex', name: 'Яндекс', host: 'common.dot.dns.yandex.net:853', url: 'tls://common.dot.dns.yandex.net', bootstrap: '77.88.8.8' },
	{ id: 'yandex_safe', name: 'Яндекс · Защита от угроз', host: 'safe.dot.dns.yandex.net:853', url: 'tls://safe.dot.dns.yandex.net', bootstrap: '77.88.8.8' },
	{ id: 'yandex_family', name: 'Яндекс · Семейный фильтр', host: 'family.dot.dns.yandex.net:853', url: 'tls://family.dot.dns.yandex.net', bootstrap: '77.88.8.8' },
	{ id: 'controld', name: 'Control D', host: 'p0.freedns.controld.com:853', url: 'tls://p0.freedns.controld.com', bootstrap: '76.76.2.0' },
	{ id: 'dns4eu', name: 'DNS4EU', host: 'unfiltered.joindns4.eu:853', url: 'tls://unfiltered.joindns4.eu', bootstrap: '86.54.11.100' }
];

var UDP_NORMAL_SERVERS = [
	{ id: 'quad9', name: 'Quad9', host: '9.9.9.9', url: 'udp://9.9.9.9', bootstrap: '9.9.9.9' },
	{ id: 'cloudflare', name: 'Cloudflare', host: '1.1.1.1', url: 'udp://1.1.1.1', bootstrap: '1.1.1.1' },
	{ id: 'google', name: 'Google', host: '8.8.8.8', url: 'udp://8.8.8.8', bootstrap: '8.8.8.8' },
	{ id: 'yandex', name: 'Яндекс', host: '77.88.8.8', url: 'udp://77.88.8.8', bootstrap: '77.88.8.8' },
	{ id: 'yandex_safe', name: 'Яндекс · Защита от угроз', host: '77.88.8.88', url: 'udp://77.88.8.88', bootstrap: '77.88.8.8' },
	{ id: 'yandex_family', name: 'Яндекс · Семейный фильтр', host: '77.88.8.7', url: 'udp://77.88.8.7', bootstrap: '77.88.8.8' },
	{ id: 'dns4eu', name: 'DNS4EU', host: '86.54.11.100', url: 'udp://86.54.11.100', bootstrap: '86.54.11.100' }
];

var FAKEIP_PRESETS = ['198.18.0.0/15', '198.20.0.0/15', '198.22.0.0/15'];

function isFlagOn(v, defVal) {
	if (v === undefined || v === null || v === '') return !!defVal;
	return !(v === false || v === 0 || v === '0' || v === 'false' || v === 'off');
}

function asArray(v) {
	if (Array.isArray(v)) return v.map(function(x) { return String(x || '').trim(); }).filter(Boolean);
	if (v == null || v === '') return [];
	return String(v).split(/[\n,;]+/).map(function(x) { return x.trim(); }).filter(Boolean);
}

function normalizeServerUrl(raw, proto) {
	var s = String(raw || '').trim();
	if (!s) return '';
	if (proto === 'doh') {
		if (/^https?:\/\//i.test(s)) return s;
		if (s.indexOf('/') >= 0) return 'https://' + s.replace(/^\/+/, '');
		return 'https://' + s + '/dns-query';
	}
	if (proto === 'dot') {
		if (/^tls:\/\//i.test(s)) return s;
		return 'tls://' + s.replace(/^[a-z]+:\/\//i, '');
	}
	if (/^udp:\/\//i.test(s)) return s;
	return 'udp://' + s.replace(/^[a-z]+:\/\//i, '');
}

function getCatalogForProto(proto) {
	if (proto === 'dot') return { normal: DOT_NORMAL_SERVERS, geo: [] };
	if (proto === 'udp') return { normal: UDP_NORMAL_SERVERS, geo: [] };
	return { normal: DOH_NORMAL_SERVERS, geo: DOH_GEO_SERVERS };
}

function findServerMeta(url) {
	var u = String(url || '').trim().toLowerCase();
	var all = DOH_NORMAL_SERVERS.concat(DOH_GEO_SERVERS, DOT_NORMAL_SERVERS, UDP_NORMAL_SERVERS);
	for (var i = 0; i < all.length; i++) {
		if (all[i].url.toLowerCase() === u) return all[i];
	}
	var clean = String(url || '').replace(/^[a-z]+:\/\//i, '').split('/')[0];
	return { id: clean, name: clean || url, host: clean, url: url };
}

function computeAutoBootstrap(servers) {
	var ips = [];
	var add = function(ip) {
		if (ip && ips.indexOf(ip) < 0) ips.push(ip);
	};
	(servers || []).forEach(function(u) {
		var meta = findServerMeta(u);
		if (meta && meta.bootstrap) add(meta.bootstrap);
	});
	if (!ips.length) ips = ['1.1.1.1', '8.8.8.8', '77.88.8.8'];
	return ips;
}

function makeSwitch(checked, onChange, ariaLabel) {
	var btn = E('button', {
		'type': 'button',
		'class': 'xui-switch',
		'aria-pressed': checked ? 'true' : 'false',
		'aria-label': ariaLabel || ''
	});
	btn._checked = !!checked;
	btn.addEventListener('click', function() {
		btn._checked = !btn._checked;
		btn.setAttribute('aria-pressed', btn._checked ? 'true' : 'false');
		if (typeof onChange === 'function') onChange(btn._checked, btn);
	});
	return btn;
}

function initDraftFromConfig(ctx) {
	var cfg = (ctx.state && ctx.state.trubaConfig) || {};
	var g = cfg.global || {};
	var seq = Number(ctx.state && ctx.state.trubaConfigSeq) || 0;
	if (ctx.state.proxyDnsDraft && ctx.state.proxyDnsDraftSeq === seq)
		return ctx.state.proxyDnsDraft;

	var proto = g.dns_protocol || 'doh';
	if (proto !== 'doh' && proto !== 'dot' && proto !== 'udp') proto = 'doh';
	var servers = asArray(g.dns_servers);
	if (!servers.length && g.remote_dns)
		servers = [g.remote_dns];
	if (!servers.length)
		servers = ['https://cloudflare-dns.com/dns-query'];

	var fakeRange = g.fakeip_range || '198.18.0.0/15';
	var draft = {
		dns_protocol: proto,
		dns_servers: servers.slice(),
		dns_list_strategy: g.dns_list_strategy || 'parallel',
		dns_bootstrap_mode: g.dns_bootstrap_mode || 'auto',
		dns_bootstrap_list: asArray(g.dns_bootstrap_list).length ? asArray(g.dns_bootstrap_list) : [g.bootstrap_dns || '1.1.1.1'],
		dns_via_vpn: isFlagOn(g.dns_via_vpn, false),
		dns_via_vpn_outbound: String(g.dns_via_vpn_outbound || ''),
		dns_ru_mode: g.dns_ru_mode || (isFlagOn(g.exclude_ru_default, true) ? 'isp' : 'proxy'),
		dns_hijack: isFlagOn(g.dns_hijack, true),
		block_doh: isFlagOn(g.block_doh, true),
		dns_ttl: g.dns_ttl != null && g.dns_ttl !== '' ? Number(g.dns_ttl) : 60,
		dns_ecs: g.dns_ecs || '',
		dns_ecs_auto: isFlagOn(g.dns_ecs_auto, false),
		dns_zone_forwards: asArray(g.dns_zone_forwards).join('\n'),
		dns_mode: g.dns_mode || 'fakeip',
		fakeip_range: fakeRange,
		fakeip_custom: FAKEIP_PRESETS.indexOf(fakeRange) < 0
	};
	ctx.state.proxyDnsDraft = draft;
	ctx.state.proxyDnsDraftSeq = seq;
	return draft;
}

function buildProxyDnsPanel(ctx, helpers) {
	var h = helpers || {};
	var state = ctx.state || {};
	var cfg = state.trubaConfig || {};
	var draft = initDraftFromConfig(ctx);
	var latencies = state.proxyDnsLatencies || {};
	var testing = !!state.proxyDnsTesting;
	var advOpen = !!state.proxyDnsAdvOpen;
	var ispDns = Array.isArray(cfg.isp_dns) ? cfg.isp_dns : [];

	function rerender() {
		if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
	}

	function toggleServer(url) {
		var idx = draft.dns_servers.indexOf(url);
		if (idx >= 0) {
			if (draft.dns_servers.length <= 1) {
				ui.addNotification(null, E('p', 'Нужен хотя бы один DNS-сервер в списке'), 'warning');
				return;
			}
			draft.dns_servers.splice(idx, 1);
		} else {
			draft.dns_servers.push(url);
		}
		rerender();
	}

	function moveServer(idx, delta) {
		var next = idx + delta;
		if (next < 0 || next >= draft.dns_servers.length) return;
		var tmp = draft.dns_servers[idx];
		draft.dns_servers[idx] = draft.dns_servers[next];
		draft.dns_servers[next] = tmp;
		rerender();
	}

	function removeServer(idx) {
		if (draft.dns_servers.length <= 1) {
			ui.addNotification(null, E('p', 'Нельзя удалить последний DNS-сервер'), 'warning');
			return;
		}
		draft.dns_servers.splice(idx, 1);
		rerender();
	}

	function runBenchmark(pickBest) {
		if (testing) return;
		var cat = getCatalogForProto(draft.dns_protocol);
		var pool = pickBest ? cat.normal : cat.normal.concat(cat.geo);
		var urls = pool.map(function(s) { return s.url; });
		if (!urls.length) return;
		state.proxyDnsTesting = true;
		state.proxyDnsTestStep = 'Проверка DNS...';
		rerender();
		truba_api.testDnsServers(draft.dns_protocol, urls, {
			onProgress: function(st) {
				if (!ctx.root || !ctx.root.isConnected || !st || !st.step) return;
				state.proxyDnsTestStep = String(st.step);
				var btn = ctx.root.querySelector('[data-dns-bench-btn="1"]');
				if (btn) btn.textContent = state.proxyDnsTestStep;
			}
		}).then(function(res) {
			state.proxyDnsTesting = false;
			state.proxyDnsTestStep = '';
			if (!ctx.root || !ctx.root.isConnected) return;
			if (!res || res.ok === false || !Array.isArray(res.results)) {
				ui.addNotification(null, E('p', 'Ошибка проверки DNS: ' + ((res && res.error) || 'неизвестная ошибка')), 'danger');
				rerender();
				return;
			}
			var map = Object.assign({}, state.proxyDnsLatencies || {});
			var alive = [];
			res.results.forEach(function(item) {
				if (!item || !item.url) return;
				map[item.url] = item;
				if (item.ok && Number(item.ms) > 0) alive.push(item);
			});
			state.proxyDnsLatencies = map;
			alive.sort(function(a, b) { return Number(a.ms) - Number(b.ms); });
			if (pickBest) {
				if (alive.length) {
					draft.dns_servers = alive.slice(0, 4).map(function(x) { return x.url; });
					ui.addNotification(null, E('p', 'Подобрано ' + draft.dns_servers.length + ' самых быстрых серверов (лучший: ' + alive[0].ms + ' ms)'), 'info');
				} else {
					ui.addNotification(null, E('p', 'Ни один сервер не ответил за отведённое время'), 'warning');
				}
			} else {
				ui.addNotification(null, E('p', 'Проверено ' + res.results.length + ' серверов, доступно: ' + alive.length), 'info');
			}
			rerender();
		}).catch(function(err) {
			state.proxyDnsTesting = false;
			state.proxyDnsTestStep = '';
			ui.addNotification(null, E('p', 'Ошибка бенчмарка DNS: ' + (err ? err.message : '')), 'danger');
			rerender();
		});
	}

	function saveDns(andApply) {
		var autoBs = computeAutoBootstrap(draft.dns_servers);
		var bsList = draft.dns_bootstrap_mode === 'custom'
			? draft.dns_bootstrap_list.filter(Boolean)
			: autoBs;
		var zoneLines = String(draft.dns_zone_forwards || '').split(/\r?\n/).map(function(x) { return x.trim(); }).filter(Boolean);
		var payload = {
			dns_protocol: draft.dns_protocol,
			dns_servers: draft.dns_servers.slice(),
			remote_dns: draft.dns_servers[0] || 'https://cloudflare-dns.com/dns-query',
			dns_list_strategy: draft.dns_list_strategy,
			dns_bootstrap_mode: draft.dns_bootstrap_mode,
			dns_bootstrap_list: bsList,
			bootstrap_dns: bsList[0] || '1.1.1.1',
			dns_via_vpn: draft.dns_via_vpn ? '1' : '0',
			dns_via_vpn_outbound: String(draft.dns_via_vpn_outbound || '').trim(),
			dns_ru_mode: draft.dns_ru_mode,
			exclude_ru_default: draft.dns_ru_mode === 'proxy' ? '0' : '1',
			dns_hijack: draft.dns_hijack ? '1' : '0',
			block_doh: draft.block_doh ? '1' : '0',
			dns_ttl: String(Math.max(0, Math.min(86400, Number(draft.dns_ttl) || 60))),
			dns_ecs: String(draft.dns_ecs || '').trim(),
			dns_ecs_auto: draft.dns_ecs_auto ? '1' : '0',
			dns_zone_forwards: zoneLines,
			dns_mode: draft.dns_mode || 'fakeip',
			fakeip_range: String(draft.fakeip_range || '198.18.0.0/15').trim()
		};
		state.proxyDnsSaving = true;
		rerender();
		truba_api.saveGlobal(payload).then(function(res) {
			if (!res || res.ok !== true)
				throw new Error((res && res.error) || 'saveGlobal failed');
			if (andApply)
				return truba_api.applyConfig();
			return { ok: true };
		}).then(function(applyRes) {
			state.proxyDnsSaving = false;
			if (andApply && applyRes && applyRes.ok === false) {
				ui.addNotification(null, E('p', 'DNS сохранён, но ошибка применения: ' + (applyRes.error || (applyRes.errors && applyRes.errors[0]) || '')), 'warning');
			} else {
				ui.addNotification(null, E('p', andApply ? 'Настройки DNS сохранены и применены' : 'Настройки DNS сохранены'), 'info');
			}
			if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
			else rerender();
		}).catch(function(err) {
			state.proxyDnsSaving = false;
			ui.addNotification(null, E('p', 'Ошибка сохранения DNS: ' + (err ? err.message : '')), 'danger');
			rerender();
		});
	}

	var protoHints = {
		doh: 'DNS over HTTPS: ссылка https://... или адрес сервера. Голый адрес (dns.example.com) — допишем /dns-query; ссылка или адрес с путём берутся как есть.',
		dot: 'DNS over TLS (порт 853): шифрованный DNS по TCP/TLS. Формат: tls://dns.quad9.net или голый домен/IP.',
		udp: 'Классический UDP DNS (порт 53): минимальная задержка без шифрования. Рекомендуется включать «DNS через VPN» или использовать DoH/DoT.'
	};

	var stratHints = {
		probe: 'Раз в 2 минуты проверяется доступность первого сервера; при отказе трафик переключается на следующий рабочий сервер в списке.',
		fallback: 'sing-box использует первый сервер, а при ошибке резолва или таймауте обращается к резервным серверам по порядку.',
		parallel: 'Каждый запрос уходит сразу на все серверы списка, и берётся первый нормальный ответ — самый быстрый вариант, но запросов к DNS больше. Работает внутри sing-box, без перезапусков.'
	};

	// 1. Protocol & Server Order Card
	var protoSeg = E('div', { 'class': 'xui-seg' }, [
		{ id: 'doh', label: 'DoH' },
		{ id: 'dot', label: 'DoT' },
		{ id: 'udp', label: 'UDP' }
	].map(function(p) {
		return E('button', {
			'type': 'button',
			'class': 'xui-seg-btn' + (draft.dns_protocol === p.id ? ' active' : ''),
			'click': function() {
				if (draft.dns_protocol === p.id) return;
				draft.dns_protocol = p.id;
				var cat = getCatalogForProto(p.id);
				if (cat.normal.length)
					draft.dns_servers = [cat.normal[1] ? cat.normal[1].url : cat.normal[0].url];
				rerender();
			}
		}, p.label);
	}));

	var orderRows = draft.dns_servers.map(function(url, idx) {
		var meta = findServerMeta(url);
		var lat = latencies[url];
		var isFirst = idx === 0;
		var statusBadge = isFirst
			? E('span', { 'class': 'xui-tag direct' }, ['● сейчас используется'])
			: null;
		var latBadge = null;
		if (lat) {
			if (lat.ok && lat.ms > 0) {
				var cls = lat.ms < 120 ? 'direct' : (lat.ms < 300 ? 'net' : 'block');
				latBadge = E('span', { 'class': 'xui-tag ' + cls }, lat.ms + ' ms');
			} else {
				latBadge = E('span', { 'class': 'xui-tag block' }, lat.error || 'timeout');
			}
		}
		return E('div', {
			'class': 'xui-dns-order-row' + (isFirst ? ' active' : '')
		}, [
			E('div', { 'class': 'xui-dns-order-left' }, [
				E('span', { 'class': 'xui-dns-idx' }, String(idx + 1)),
				E('div', { 'class': 'xui-dns-order-info' }, [
					E('div', { 'class': 'xui-dns-order-name' }, meta.name),
					E('div', { 'class': 'xui-dns-order-url' }, url)
				])
			]),
			E('div', { 'class': 'xui-dns-order-right' }, utils.notNull([
				statusBadge,
				latBadge,
				E('button', {
					'type': 'button',
					'class': 'xui-icon-btn',
					'title': 'Вверх',
					'disabled': idx === 0 ? 'disabled' : null,
					'click': function() { moveServer(idx, -1); }
				}, '↑'),
				E('button', {
					'type': 'button',
					'class': 'xui-icon-btn',
					'title': 'Вниз',
					'disabled': idx === draft.dns_servers.length - 1 ? 'disabled' : null,
					'click': function() { moveServer(idx, 1); }
				}, '↓'),
				E('button', {
					'type': 'button',
					'class': 'xui-icon-btn',
					'title': 'Убрать из списка',
					'click': function() { removeServer(idx); }
				}, '×')
			]))
		]);
	});

	var stratSeg = E('div', { 'class': 'xui-seg' }, [
		{ id: 'probe', label: 'Проверка раз в 2 минуты' },
		{ id: 'fallback', label: 'Резерв в sing-box' },
		{ id: 'parallel', label: 'Параллельно' }
	].map(function(st) {
		return E('button', {
			'type': 'button',
			'class': 'xui-seg-btn' + (draft.dns_list_strategy === st.id ? ' active' : ''),
			'click': function() {
				draft.dns_list_strategy = st.id;
				rerender();
			}
		}, st.label);
	}));

	var catalog = getCatalogForProto(draft.dns_protocol);
	function renderServerGrid(list) {
		return E('div', { 'class': 'xui-dns-grid' }, list.map(function(srv) {
			var selected = draft.dns_servers.indexOf(srv.url) >= 0;
			var lat = latencies[srv.url];
			var latEl = null;
			if (lat) {
				if (lat.ok && lat.ms > 0)
					latEl = E('span', { 'class': 'xui-tag ' + (lat.ms < 120 ? 'direct' : 'net') }, lat.ms + ' ms');
				else
					latEl = E('span', { 'class': 'xui-tag block' }, '×');
			}
			return E('button', {
				'type': 'button',
				'class': 'xui-dns-card' + (selected ? ' selected' : ''),
				'click': function() { toggleServer(srv.url); }
			}, utils.notNull([
				selected ? E('span', { 'class': 'xui-dns-check', 'aria-hidden': 'true' }, '✓') : null,
				E('div', { 'class': 'xui-dns-card-top' }, utils.notNull([
					E('span', { 'class': 'xui-dns-card-name' }, srv.name),
					latEl
				])),
				E('div', { 'class': 'xui-dns-card-host' }, srv.host)
			]));
		}));
	}

	var customInput = E('input', {
		'type': 'text',
		'class': 'xui-input obs-inp obs-mono',
		'placeholder': draft.dns_protocol === 'doh'
			? 'Свой: https://dns.quad9.net/dns-query'
			: (draft.dns_protocol === 'dot' ? 'Свой: tls://dns.quad9.net' : 'Свой: 9.9.9.9')
	});

	function addCustomServer() {
		var norm = normalizeServerUrl(customInput.value, draft.dns_protocol);
		if (!norm) return;
		if (draft.dns_servers.indexOf(norm) < 0)
			draft.dns_servers.push(norm);
		customInput.value = '';
		rerender();
	}

	customInput.addEventListener('keydown', function(ev) {
		if (ev.key === 'Enter') {
			ev.preventDefault();
			addCustomServer();
		}
	});

	var protoTitle = draft.dns_protocol.toUpperCase();
	var serversCard = E('div', { 'class': 'xui-card' }, [
		E('div', { 'class': 'xui-card-body', 'style': 'display:flex;flex-direction:column;gap:14px;' }, utils.notNull([
			E('div', { 'style': 'display:flex;align-items:center;gap:14px;flex-wrap:wrap;' }, [
				E('span', { 'style': 'font-size:var(--xui-text-sm);color:var(--obs-text2);font-weight:500;' }, 'Протокол'),
				protoSeg
			]),
			E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);line-height:1.45;' }, protoHints[draft.dns_protocol]),
			E('div', { 'style': 'font-size:var(--xui-text-md);font-weight:600;color:var(--obs-text);margin-top:2px;' }, 'Порядок серверов'),
			E('div', { 'style': 'display:flex;flex-direction:column;gap:8px;' }, orderRows),
			E('div', { 'style': 'display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-top:4px;' }, [
				E('span', { 'style': 'font-size:var(--xui-text-sm);color:var(--obs-text2);font-weight:500;' }, 'Работа списка'),
				stratSeg
			]),
			E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);line-height:1.45;' }, stratHints[draft.dns_list_strategy]),
			E('div', { 'style': 'font-size:var(--xui-text-md);font-weight:600;color:var(--obs-text);margin-top:6px;' }, 'Серверы ' + protoTitle),
			E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text2);' }, [
				E('strong', {}, 'Обычные'),
				' · только шифрование: провайдер не видит запросы и не может их подменить. Подходят всем.'
			]),
			renderServerGrid(catalog.normal),
			catalog.geo.length ? E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text2);margin-top:4px;' }, [
				E('strong', {}, 'С обходом геоблокировок'),
				' · отдают адреса своих прокси для закрытых сервисов. Через VPN не нужны — только для сервисов, которые идут напрямую.'
			]) : null,
			catalog.geo.length ? renderServerGrid(catalog.geo) : null,
			E('div', { 'class': 'xui-input-group', 'style': 'max-width:520px;margin-top:4px;' }, [
				customInput,
				E('button', {
					'type': 'button',
					'class': 'xui-btn',
					'click': addCustomServer
				}, '+ Добавить')
			]),
			E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
				E('button', {
					'type': 'button',
					'class': 'xui-btn primary',
					'data-dns-bench-btn': '1',
					'disabled': testing ? 'disabled' : null,
					'click': function() { runBenchmark(true); }
				}, testing ? (state.proxyDnsTestStep || 'Проверка серверов...') : 'Подобрать лучшие'),
				E('button', {
					'type': 'button',
					'class': 'xui-btn',
					'disabled': testing ? 'disabled' : null,
					'click': function() { runBenchmark(false); }
				}, 'Только проверить')
			]),
			E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);line-height:1.4;' },
				'«Подобрать лучшие» проверит все обычные серверы ' + protoTitle + ' напрямую с роутера и поставит в список до 4 самых быстрых. Серверы с обходом геоблокировок выбираются вручную.')
		]))
	]);

	// 2. Bootstrap, RU Sites, Hijack & Protection Card
	var autoBsIps = computeAutoBootstrap(draft.dns_servers);
	var bsSeg = E('div', { 'class': 'xui-seg' }, [
		{ id: 'auto', label: 'Авто' },
		{ id: 'custom', label: 'Свои' }
	].map(function(m) {
		return E('button', {
			'type': 'button',
			'class': 'xui-seg-btn' + (draft.dns_bootstrap_mode === m.id ? ' active' : ''),
			'click': function() {
				draft.dns_bootstrap_mode = m.id;
				rerender();
			}
		}, m.label);
	}));

	var customBsInput = draft.dns_bootstrap_mode === 'custom' ? E('input', {
		'type': 'text',
		'class': 'xui-input obs-inp obs-mono',
		'style': 'max-width:340px;',
		'placeholder': '1.1.1.1, 8.8.8.8, 77.88.8.8',
		'value': draft.dns_bootstrap_list.join(', '),
		'input': function(ev) {
			draft.dns_bootstrap_list = asArray(ev.target.value);
		}
	}) : null;

	var ruSeg = E('div', { 'class': 'xui-seg' }, [
		{ id: 'proxy', label: 'Через прокси' },
		{ id: 'yandex', label: 'Яндекс DNS' },
		{ id: 'isp', label: 'DNS провайдера' }
	].map(function(m) {
		return E('button', {
			'type': 'button',
			'class': 'xui-seg-btn' + (draft.dns_ru_mode === m.id ? ' active' : ''),
			'click': function() {
				draft.dns_ru_mode = m.id;
				rerender();
			}
		}, m.label);
	}));

	var ispDesc = draft.dns_ru_mode === 'isp'
		? ('Адреса сайтов в .ru, .su и .рф — у DNS провайдера' + (ispDns.length ? (' (' + ispDns.join(', ') + ')') : ' (авто из WAN)') + ' напрямую. Остальные запросы идут через выбранные DNS.')
		: (draft.dns_ru_mode === 'yandex'
			? 'Адреса сайтов в .ru, .su и .рф резолвятся через Яндекс DNS (77.88.8.8) напрямую.'
			: 'Все домены, включая .ru, .su и .рф, резолвятся через основной список DNS-серверов.');

	var dnsOutboundSelect = null;
	if (draft.dns_via_vpn) {
		var curDnsOb = String(draft.dns_via_vpn_outbound || '');
		var seenDnsVals = { '': true };
		var makeOpt = function(val, label) {
			seenDnsVals[val] = true;
			var o = E('option', { 'value': val }, label);
			if (val === curDnsOb) o.selected = true;
			return o;
		};
		var selChildren = [makeOpt('', 'Авто (первый активный прокси)')];

		var userObs = (Array.isArray(cfg.outbounds) ? cfg.outbounds : []).filter(function(o) {
			return o && o.id && o.type !== 'direct' && o.type !== 'block';
		});
		if (userObs.length) {
			selChildren.push(E('optgroup', { 'label': 'Исходящие и группы' }, userObs.map(function(o) {
				var lbl = (o.name || o.id) + (o.type ? (' · ' + o.type) : '');
				return makeOpt(String(o.id), lbl);
			})));
		}

		var subsList = Array.isArray(cfg.subscriptions) ? cfg.subscriptions : [];
		if (subsList.length) {
			selChildren.push(E('optgroup', { 'label': 'Подписки (автовыбор)' }, subsList.map(function(s) {
				var cnt = Array.isArray(s.nodes) ? s.nodes.length : (Number(s.node_count) || 0);
				return makeOpt(String(s.id), (s.name || s.id) + (cnt ? (' (' + cnt + ' нод)') : ''));
			})));
			var subNodeOpts = [];
			subsList.forEach(function(s) {
				var nodes = Array.isArray(s.nodes) ? s.nodes : [];
				nodes.forEach(function(n, idx) {
					var ref = n.ref || ('subnode:' + s.id + ':' + idx);
					var lbl = (n.tag || ref) + (n.type ? (' · ' + n.type) : '') + ' (' + (s.name || s.id) + ')';
					subNodeOpts.push(makeOpt(ref, lbl));
				});
			});
			if (subNodeOpts.length)
				selChildren.push(E('optgroup', { 'label': 'Ноды из подписок' }, subNodeOpts));
		}

		var vpnIfaces = (Array.isArray(cfg.system_interfaces) ? cfg.system_interfaces : []).filter(function(ifc) {
			return ifc && ifc.kind === 'vpn' && ifc.device;
		});
		if (vpnIfaces.length) {
			selChildren.push(E('optgroup', { 'label': 'Системные VPN-интерфейсы' }, vpnIfaces.map(function(ifc) {
				var ref = 'iface:' + ifc.device;
				var lbl = ifc.device + ' · ' + (ifc.type || ifc.proto || 'VPN') + (ifc.up ? ' (активен)' : ' (выкл)');
				return makeOpt(ref, lbl);
			})));
		}

		if (curDnsOb && !seenDnsVals[curDnsOb]) {
			selChildren.push(E('optgroup', { 'label': 'Текущее значение' }, [
				makeOpt(curDnsOb, curDnsOb + ' (неактивен)')
			]));
		}

		dnsOutboundSelect = E('select', {
			'class': 'xui-select',
			'style': 'max-width:380px;',
			'aria-label': 'Outbound для DNS'
		}, selChildren);
		dnsOutboundSelect.value = curDnsOb;
		dnsOutboundSelect.addEventListener('change', function() {
			draft.dns_via_vpn_outbound = dnsOutboundSelect.value;
		});
	}

	var policyCard = E('div', { 'class': 'xui-card' }, [
		E('div', { 'class': 'xui-card-body', 'style': 'display:flex;flex-direction:column;gap:16px;' }, utils.notNull([
			// Bootstrap DNS
			E('div', { 'style': 'display:flex;flex-direction:column;gap:8px;' }, utils.notNull([
				E('div', { 'style': 'font-size:var(--xui-text-md);font-weight:600;color:var(--obs-text);' }, 'Bootstrap DNS'),
				E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, 'Обычный DNS, через который sing-box узнаёт адреса самих серверов DoH/DoT (например, dns.quad9.net).'),
				E('div', { 'style': 'display:flex;align-items:center;gap:12px;flex-wrap:wrap;' }, utils.notNull([
					E('span', { 'style': 'font-size:var(--xui-text-sm);color:var(--obs-text2);font-weight:500;' }, 'Адреса'),
					bsSeg,
					customBsInput
				])),
				draft.dns_bootstrap_mode === 'auto'
					? E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, 'Сейчас: ' + autoBsIps.join(', ') + ' — подбираются под выбранные серверы.')
					: null
			])),
			// DNS via VPN + outbound selector
			E('div', { 'style': 'display:flex;flex-direction:column;gap:10px;' }, utils.notNull([
				E('div', { 'style': 'display:flex;align-items:flex-start;gap:12px;' }, [
					makeSwitch(draft.dns_via_vpn, function(v) { draft.dns_via_vpn = v; rerender(); }, 'DNS через VPN'),
					E('div', {}, [
						E('div', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, 'DNS через VPN'),
						E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);margin-top:2px;' }, 'Запросы к DNS-серверам пойдут через выбранный прокси-outbound. Помогает, если провайдер блокирует или подменяет DoH/DoT.')
					])
				]),
				draft.dns_via_vpn ? E('div', { 'style': 'display:flex;flex-direction:column;gap:6px;padding-left:50px;' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;' }, [
						E('span', { 'style': 'font-size:var(--xui-text-sm);color:var(--obs-text2);font-weight:500;' }, 'Outbound для DNS'),
						dnsOutboundSelect
					]),
					E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, 'Можно выбрать конкретный прокси, подписку, отдельную ноду или системный VPN-интерфейс (WireGuard/OpenVPN).')
				]) : null
			])),
			// RU sites
			E('div', { 'style': 'display:flex;flex-direction:column;gap:8px;padding-top:10px;border-top:1px solid var(--obs-line);' }, utils.notNull([
				E('div', { 'style': 'font-size:var(--xui-text-md);font-weight:600;color:var(--obs-text);' }, 'Российские сайты — .ru, .su, .рф'),
				E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, 'У кого роутер узнаёт их адреса.'),
				E('div', {}, [ruSeg]),
				E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text2);line-height:1.45;' }, ispDesc),
				draft.dns_ru_mode !== 'proxy'
					? E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-amber);line-height:1.45;' },
						'Сайты в .ru, .su и .рф тогда не идут через VPN по спискам доменов — даже если они есть в выбранных сервисах. Через VPN по IP-адресам и устройствам всё работает как раньше.')
					: null
			])),
			// Hijack + Block DoH
			E('div', { 'style': 'display:flex;flex-direction:column;gap:12px;padding-top:8px;' }, [
				E('div', { 'style': 'display:flex;align-items:flex-start;gap:12px;' }, [
					makeSwitch(draft.dns_hijack, function(v) { draft.dns_hijack = v; }, 'Перехватывать DNS устройств'),
					E('div', {}, [
						E('div', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, 'Перехватывать DNS устройств'),
						E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);margin-top:2px;' }, 'Устройства, где DNS прописан вручную (например, 8.8.8.8), всё равно будут спрашивать адреса у роутера — иначе выбранные сервисы на них идут мимо маршрутизации.')
					])
				]),
				E('div', { 'style': 'display:flex;align-items:flex-start;gap:12px;' }, [
					makeSwitch(draft.block_doh, function(v) { draft.block_doh = v; }, 'Не пускать приложения в обход DNS роутера'),
					E('div', {}, [
						E('div', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, 'Не пускать приложения в обход DNS роутера'),
						E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);margin-top:2px;' }, 'Прямые запросы к публичным DoH/DoT (Cloudflare, Google, Quad9, AdGuard, Яндекс и другим) будут закрыты — браузеры и приложения вернутся к DNS роутера.')
					])
				])
			])
		]))
	]);

	// 3. Collapsible Advanced Card (TTL, ECS, Zone Forwards, FakeIP Pool)
	var fakePoolSeg = E('div', { 'class': 'xui-seg' }, FAKEIP_PRESETS.map(function(cidr) {
		var active = !draft.fakeip_custom && draft.fakeip_range === cidr;
		return E('button', {
			'type': 'button',
			'class': 'xui-seg-btn' + (active ? ' active' : ''),
			'click': function() {
				draft.fakeip_custom = false;
				draft.fakeip_range = cidr;
				rerender();
			}
		}, cidr);
	}).concat([
		E('button', {
			'type': 'button',
			'class': 'xui-seg-btn' + (draft.fakeip_custom ? ' active' : ''),
			'click': function() {
				draft.fakeip_custom = true;
				rerender();
			}
		}, 'Свой')
	]));

	var advCard = E('div', { 'class': 'xui-collapse' }, utils.notNull([
		E('button', {
			'type': 'button',
			'class': 'xui-collapse-head',
			'aria-expanded': advOpen ? 'true' : 'false',
			'click': function() {
				state.proxyDnsAdvOpen = !advOpen;
				rerender();
			}
		}, [
			E('span', {}, 'Дополнительно'),
			E('span', { 'class': 'xui-toolbar-right' }, [
				E('span', { 'class': 'xui-tag muted' }, 'TTL · ECS · Зоны · FakeIP'),
				E('span', { 'class': 'xui-collapse-marker', 'aria-hidden': 'true' }, advOpen ? '▴' : '▾')
			])
		]),
		advOpen ? E('div', { 'class': 'xui-collapse-body', 'style': 'display:flex;flex-direction:column;gap:14px;' }, utils.notNull([
			// TTL
			E('div', { 'style': 'display:flex;flex-direction:column;gap:6px;' }, [
				E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;' }, [
					E('span', { 'style': 'font-size:var(--xui-text-sm);font-weight:500;color:var(--obs-text2);min-width:155px;' }, 'Время жизни записи'),
					E('input', {
						'type': 'number',
						'min': '0',
						'max': '86400',
						'class': 'xui-input obs-inp obs-mono',
						'style': 'width:96px;',
						'value': String(draft.dns_ttl),
						'input': function(ev) { draft.dns_ttl = Number(ev.target.value) || 0; }
					}),
					E('span', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, 'секунд')
				]),
				E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, 'Сколько устройства помнят адрес сайта, полученный от роутера. Меньше — быстрее подхватываются смены адресов, больше — меньше запросов. Обычно 60.')
			]),
			// ECS
			E('div', { 'style': 'display:flex;flex-direction:column;gap:8px;' }, [
				E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;' }, [
					E('span', { 'style': 'font-size:var(--xui-text-sm);font-weight:500;color:var(--obs-text2);min-width:155px;' }, 'EDNS Client Subnet'),
					E('input', {
						'type': 'text',
						'class': 'xui-input obs-inp obs-mono',
						'style': 'width:220px;',
						'placeholder': '203.0.113.0/24',
						'value': draft.dns_ecs,
						'input': function(ev) { draft.dns_ecs = ev.target.value; }
					})
				]),
				E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, 'Подсеть, которую DNS-сервер получит вместе с запросом, чтобы выдать ближайший к ней узел CDN. Обычно оставляют пустым.'),
				E('div', { 'style': 'display:flex;align-items:flex-start;gap:12px;' }, [
					makeSwitch(draft.dns_ecs_auto, function(v) { draft.dns_ecs_auto = v; }, 'Определять подсеть сама'),
					E('div', {}, [
						E('div', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, 'Определять подсеть сама'),
						E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);margin-top:2px;' }, 'Панель возьмёт внешний адрес роутера — даже за NAT провайдера — и подставит его как ECS.')
					])
				])
			]),
			// Zone forwards
			E('div', { 'style': 'display:flex;flex-direction:column;gap:6px;padding-top:6px;border-top:1px solid var(--obs-line);' }, [
				E('div', { 'style': 'font-size:var(--xui-text-md);font-weight:600;color:var(--obs-text);' }, 'Пересылка по зонам'),
				E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, 'Домены этих зон роутер спросит у указанного DNS напрямую, мимо прокси. По строке на зону: «зона сервер».'),
				E('textarea', {
					'class': 'xui-input obs-inp obs-mono',
					'rows': '4',
					'style': 'font-size:var(--xui-text-sm);width:100%;min-height:84px;',
					'placeholder': 'corp.local 10.0.0.53\nlan 192.168.1.1',
					'input': function(ev) { draft.dns_zone_forwards = ev.target.value; }
				}, draft.dns_zone_forwards),
				E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, 'Зоны ru, su и рф задаются выбором «Российские сайты» выше — здесь их писать не нужно.')
			]),
			// Fake IP pool
			E('div', { 'style': 'display:flex;flex-direction:column;gap:8px;padding-top:6px;border-top:1px solid var(--obs-line);' }, utils.notNull([
				E('div', { 'style': 'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;' }, [
					E('div', { 'style': 'font-size:var(--xui-text-md);font-weight:600;color:var(--obs-text);' }, 'Пул Fake IP'),
					E('div', { 'class': 'xui-seg' }, [
						E('button', {
							'type': 'button',
							'class': 'xui-seg-btn' + (draft.dns_mode === 'fakeip' ? ' active' : ''),
							'click': function() { draft.dns_mode = 'fakeip'; rerender(); }
						}, 'FakeIP'),
						E('button', {
							'type': 'button',
							'class': 'xui-seg-btn' + (draft.dns_mode === 'realip' ? ' active' : ''),
							'click': function() { draft.dns_mode = 'realip'; rerender(); }
						}, 'Real-IP')
					])
				]),
				E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);line-height:1.45;' }, 'Из этих адресов sing-box выдаёт устройствам «подставные» адреса сайтов, которые идут через прокси. 198.18.0.0/15 отведён специально для этого.'),
				draft.dns_mode === 'fakeip' ? E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;' }, utils.notNull([
					fakePoolSeg,
					draft.fakeip_custom ? E('input', {
						'type': 'text',
						'class': 'xui-input obs-inp obs-mono',
						'style': 'width:170px;',
						'placeholder': '198.18.0.0/15',
						'value': draft.fakeip_range,
						'input': function(ev) { draft.fakeip_range = ev.target.value; }
					}) : null
				])) : null
			]))
		])) : null
	]));

	// Action bar
	var footerBar = E('div', { 'class': 'xui-settings-actions' }, [
		E('div', { 'class': 'xui-toolbar-left' }, [
			E('span', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, 'Выбрано серверов: ' + draft.dns_servers.length + ' · ' + protoTitle)
		]),
		E('div', { 'class': 'xui-toolbar-right' }, [
			E('button', {
				'type': 'button',
				'class': 'xui-btn ghost',
				'disabled': state.proxyDnsSaving ? 'disabled' : null,
				'click': function() { saveDns(false); }
			}, 'Сохранить'),
			E('button', {
				'type': 'button',
				'class': 'xui-btn primary',
				'disabled': state.proxyDnsSaving ? 'disabled' : null,
				'click': function() { saveDns(true); }
			}, state.proxyDnsSaving ? 'Сохранение...' : 'Сохранить и применить')
		])
	]);

	return E('div', { 'class': 'xui-wrap' }, [
		serversCard,
		policyCard,
		advCard,
		footerBar
	]);
}

return baseclass.extend({
	buildProxyDnsPanel: buildProxyDnsPanel
});
