'use strict';
'require baseclass';
'require observatory.icons as icons';

function resolveZashboardUrl(cs) {
	if (!cs) return '';
	var proto = (window.location && window.location.protocol) ? window.location.protocol : 'http:';
	var host = (window.location && window.location.hostname) ? window.location.hostname : '127.0.0.1';
	if (cs.ui_url) {
		var u = String(cs.ui_url).trim();
		if (u) {
			if (u.charAt(0) === ':')
				return proto + '//' + host + u;
			if (u.indexOf('127.0.0.1') >= 0 || u.indexOf('localhost') >= 0 || u.indexOf('0.0.0.0') >= 0)
				u = u.replace(/\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0)(?=[:/]|$)/i, '//' + host);
			return u;
		}
	}
	if (cs.api_url) {
		var raw = String(cs.api_url).trim().replace(/\/+$/, '');
		if (!raw) return '';
		if (raw.charAt(0) === ':')
			return proto + '//' + host + raw + '/ui/';
		if (!/^https?:\/\//i.test(raw))
			raw = proto + '//' + raw;
		var m = raw.match(/^(https?:)\/\/([^\/:]+)(:\d+)?(\/.*)?$/i);
		if (m) {
			var h = m[2];
			if (h === '127.0.0.1' || h === 'localhost' || h === '0.0.0.0')
				h = host;
			var p = m[3] || '';
			return m[1] + '//' + h + p + '/ui/';
		}
		return raw + '/ui/';
	}
	return '';
}

function fmtIsoDuration(isoStr) {
	if (!isoStr) return '—';
	var t = Date.parse(String(isoStr));
	if (!isFinite(t)) return '—';
	var sec = Math.max(0, Math.floor((Date.now() - t) / 1000));
	if (sec < 60) return sec + 'с';
	if (sec < 3600) return Math.floor(sec / 60) + 'м ' + (sec % 60) + 'с';
	if (sec < 86400) return Math.floor(sec / 3600) + 'ч ' + Math.floor((sec % 3600) / 60) + 'м';
	return Math.floor(sec / 86400) + 'д ' + Math.floor((sec % 86400) / 3600) + 'ч';
}

function esc(s) {
	if (s == null) return '';
	return String(s)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

function notNull(arr) {
	return (arr || []).filter(function(x) { return x !== null && x !== undefined && x !== false; });
}

function isInactiveState(st) {
	return st === 'down' || st === 'lowerlayerdown' || st === 'notpresent' || st === 'dormant';
}

function fmtBytes(bytes) {
	var b = Number(bytes) || 0;
	if (b < 1024) return b + ' B';
	if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
	if (b < 1073741824) return (b / 1048576).toFixed(2) + ' MB';
	return (b / 1073741824).toFixed(2) + ' GB';
}

function fmtSpeed(bps) {
	var b = Number(bps) || 0;
	if (b <= 0) return '0 B/s';
	if (b < 1024) return b.toFixed(0) + ' B/s';
	if (b < 1048576) return (b / 1024).toFixed(1) + ' KB/s';
	return (b / 1048576).toFixed(2) + ' MB/s';
}

function fmtBitsSpeed(bps) {
	var bits = (Number(bps) || 0) * 8;
	if (bits <= 0) return '0 bit/s';
	if (bits < 1000) return bits.toFixed(0) + ' bit/s';
	if (bits < 1000000) return (bits / 1000).toFixed(1) + ' Kbit/s';
	if (bits < 1000000000) return (bits / 1000000).toFixed(2) + ' Mbit/s';
	return (bits / 1000000000).toFixed(2) + ' Gbit/s';
}

function middleTruncate(str, maxLen) {
	var s = str == null ? '' : String(str);
	var lim = Number(maxLen) || 24;
	if (s.length <= lim) return s;
	if (lim <= 5) return s.slice(0, lim);
	var keep = lim - 1;
	var head = Math.floor(keep * 0.42);
	var tail = keep - head;
	return s.slice(0, head) + '…' + s.slice(s.length - tail);
}

function fitMiddleText(ctx, text, maxPx) {
	var s = text == null ? '' : String(text);
	if (!ctx || maxPx <= 0 || ctx.measureText(s).width <= maxPx) return s;
	var lo = 4, hi = s.length, best = s.slice(0, Math.min(3, s.length)) + '…';
	while (lo <= hi) {
		var mid = (lo + hi) >> 1;
		var cand = middleTruncate(s, mid);
		if (ctx.measureText(cand).width <= maxPx) {
			best = cand;
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	return best;
}

function isUnderlayConn(c) {
	return !!(c && (c.is_underlay === true || (c.underlay_for != null && c.underlay_for !== '')));
}

function isFakeIpAddr(ip) {
	if (!ip) return false;
	var m = String(ip).match(/^198\.(\d+)\./);
	if (!m) return false;
	var oct2 = Number(m[1]);
	return oct2 === 18 || oct2 === 19;
}

function formatConnIpInfo(c) {
	if (!c) return { isFake: false, fakeIp: '', realIp: '', displayIp: '—', proxyBadge: '' };
	var isFake = !!(c.is_fake_ip || isFakeIpAddr(c.fake_ip) || isFakeIpAddr(c.remote_ip));
	var fakeIp = c.fake_ip || (isFake ? (c.remote_ip || '') : '');
	var realIp = c.real_ip || '';
	var displayIp = isFake
		? (fakeIp + (realIp ? (' → ' + realIp) : ' (FakeIP)'))
		: (c.remote_ip || '—');
	var proxyBadge = c.via_proxy
		? ('via ' + (c.proxy_name || 'Proxy') + (c.proxy_chain ? (' → ' + c.proxy_chain) : ''))
		: '';
	return {
		isFake: isFake,
		fakeIp: fakeIp,
		realIp: realIp,
		displayIp: displayIp,
		proxyBadge: proxyBadge
	};
}

function ipMatchesSubnet(ip, subnet) {
	if (!ip || !subnet) return false;
	var cleanIp = String(ip).split('/')[0].trim();
	var sub = String(subnet).trim();
	if (cleanIp === sub) return true;
	var parts = sub.split('/');
	if (parts.length === 2) {
		var ipNum = parseIpv4Num(cleanIp);
		var netNum = parseIpv4Num(parts[0]);
		var prefix = Number(parts[1]);
		if (ipNum >= 0 && netNum >= 0 && isFinite(prefix) && prefix >= 0 && prefix <= 32) {
			var mask = prefix === 0 ? 0 : ((0xFFFFFFFF << (32 - prefix)) >>> 0);
			return ((ipNum >>> 0) & mask) === ((netNum >>> 0) & mask);
		}
	}
	return cleanIp.indexOf(sub) === 0;
}

function getConnAttrMeta(c) {
	if (!c) {
		return {
			code: 'l4_port', label: 'L4 PORT', cls: 'l4',
			title: 'Определено по L4 порту / протоколу',
			quality: 'conntrack', qualityLabel: 'conntrack', qualityCls: 'conntrack',
			qualityTitle: 'Источник: таблица состояний ядра nf_conntrack (без L7 домена)'
		};
	}
	var src = String(c.attr_source || '').toLowerCase();
	if (!src) {
		if (c.via_proxy && c.domain) src = 'clash_sni';
		else if (c.clash_rule) src = 'clash_rule';
		else if (c.domain) src = 'dns';
		else src = 'l4_port';
	}
	var q = String(c.attr_quality || '').toLowerCase();
	if (q !== 'clash_api' && q !== 'conntrack' && q !== 'estimate') {
		if (src === 'clash_sni' || (src === 'clash_rule' && c.clash_node && !c.is_fake_ip))
			q = 'clash_api';
		else if ((c.via_proxy || c.is_fake_ip) && (src === 'l4_port' || src === 'clash_rule'))
			q = 'estimate';
		else
			q = 'conntrack';
	}
	var qMeta = (q === 'clash_api')
		? { quality: 'clash_api', qualityLabel: 'Clash API', qualityCls: 'clash-api', qualityTitle: 'Сопоставлено по активному потоку Clash API' }
		: (q === 'estimate')
			? { quality: 'estimate', qualityLabel: 'оценка', qualityCls: 'estimate', qualityTitle: 'Эвристическая оценка: поток через прокси / FakeIP без прямого совпадения в Clash API' }
			: { quality: 'conntrack', qualityLabel: 'conntrack', qualityCls: 'conntrack', qualityTitle: 'Источник: таблица ядра nf_conntrack' + (src === 'dns' ? ' + DNS-ответ dnsmasq' : '') };

	var base;
	if (src === 'clash_sni')
		base = { code: src, label: 'CLASH SNI', cls: 'clash', title: 'Атрибуция домена через Clash API (SNI/Host)' };
	else if (src === 'clash_rule')
		base = { code: src, label: 'CLASH RULE', cls: 'clash', title: 'Атрибуция через правило Clash' + (c.clash_rule ? (': ' + c.clash_rule) : '') + (q === 'estimate' ? ' (эвристика без live-потока)' : '') };
	else if (src === 'dns')
		base = { code: src, label: 'DNS+IP', cls: 'dns', title: 'Сопоставлено по DNS-ответам dnsmasq и IP' };
	else
		base = { code: 'l4_port', label: 'L4 PORT', cls: 'l4', title: 'Определено по номеру порта (без L7 домена)' };

	base.quality = qMeta.quality;
	base.qualityLabel = qMeta.qualityLabel;
	base.qualityCls = qMeta.qualityCls;
	base.qualityTitle = qMeta.qualityTitle;
	return base;
}

function getClientAttrQualityMeta(c, snap) {
	if (!c) {
		return {
			quality: 'conntrack', label: 'conntrack', cls: 'conntrack',
			title: 'Статистика клиента собрана из nf_conntrack'
		};
	}
	var est = Number(c.attr_estimate_conns) || 0;
	var clash = Number(c.attr_clash_conns) || 0;
	var q = String(c.attr_quality || '').toLowerCase();
	if (q !== 'clash_api' && q !== 'conntrack' && q !== 'estimate') {
		if (est > 0) q = 'estimate';
		else if (clash > 0) q = 'clash_api';
		else q = 'conntrack';
	}
	var topo = (snap && snap.topology) ? snap.topology : {};
	var r = (snap && snap.router) ? snap.router : {};
	var proxyOn = !!(topo.proxy && topo.proxy.detected);
	var clashReachable = !!(r.clash_status && r.clash_status.reachable);
	if (q === 'conntrack' && proxyOn && !clashReachable && (Number(c.conn_count) || 0) > 0 && (Number(c.unmatched_ext_conns) || 0) > 0)
		q = 'estimate';

	if (q === 'clash_api') {
		return {
			quality: 'clash_api',
			label: 'Clash API',
			cls: 'clash-api',
			title: 'Потоки клиента сопоставлены с активными соединениями Clash API' + (clash > 0 ? (' (' + clash + ')') : '')
		};
	}
	if (q === 'estimate') {
		return {
			quality: 'estimate',
			label: 'оценка',
			cls: 'estimate',
			title: clashReachable
				? ('Часть прокси/FakeIP потоков (' + est + ') не сопоставлена с Clash API (эвристика)')
				: 'Прокси обнаружен, но Clash API недоступен — атрибуция доменов/потоков оценочная'
		};
	}
	return {
		quality: 'conntrack',
		label: 'conntrack',
		cls: 'conntrack',
		title: 'Статистика клиента собрана напрямую по nf_conntrack'
	};
}

function getConnRowKey(c) {
	if (!c) return '';
	if (c.id) return String(c.id);
	return [c.proto || '', c.src || c.client_ip || '', c.sport != null ? c.sport : '', c.dst || c.remote_ip || '', c.dport != null ? c.dport : c.remote_port || ''].join(':');
}

function getKillSafetyWarning(item, topo) {
	if (!item) return null;
	if (isManagementConn(item, topo))
		return 'UI HTTP / управление роутером!';
	var rips = (topo && Array.isArray(topo.router_ips)) ? topo.router_ips : [];
	var rip = item.remote_ip || item.dst || '';
	var lip = item.local_ip || item.src || '';
	var rp = Number(item.remote_port != null ? item.remote_port : item.dport) || 0;
	var lp = Number(item.local_port != null ? item.local_port : item.sport) || 0;
	var mgmtPorts = (rp === 80 || rp === 443 || rp === 8080 || rp === 22 || lp === 80 || lp === 443 || lp === 8080 || lp === 22);
	if ((rips.indexOf(rip) >= 0 || rips.indexOf(lip) >= 0 || item.is_router) && mgmtPorts)
		return 'Порт управления / локальный IP роутера!';
	return null;
}

var SPEED_UNITS = {
	kbps: { key: 'kbps', label: 'Кбит/с', factor: 1 },
	mbps: { key: 'mbps', label: 'Мбит/с', factor: 1000 },
	KBps: { key: 'KBps', label: 'КБ/с', factor: 8 },
	MBps: { key: 'MBps', label: 'МБ/с', factor: 8000 }
};

function kbpsToUnitStr(kbps, unitKey) {
	var k = Number(kbps) || 0;
	if (k <= 0) return '0';
	var u = SPEED_UNITS[unitKey] || SPEED_UNITS.kbps;
	var val = k / u.factor;
	var rounded = Math.round(val * 1000) / 1000;
	return String(rounded).replace(/\.0+$/, '').replace(/(\.\d*[1-9])0+$/, '$1');
}

function unitToKbps(val, unitKey) {
	var num = Number(String(val == null ? '' : val).replace(',', '.'));
	if (!isFinite(num) || num <= 0) return 0;
	var u = SPEED_UNITS[unitKey] || SPEED_UNITS.kbps;
	return Math.max(0, Math.round(num * u.factor));
}

function fmtKbps(kbps, unitPref) {
	var k = Number(kbps) || 0;
	if (k <= 0) return 'Без лимита';
	if (unitPref === 'KBps' || unitPref === 'MBps') {
		var kbs = k / 8;
		if (kbs >= 1000) {
			var mbs = Math.round((kbs / 1000) * 100) / 100;
			return String(mbs) + ' МБ/с (' + (k >= 1000 ? (Math.round((k / 1000) * 10) / 10) + ' Мбит/с' : k + ' Кбит/с') + ')';
		}
		return (Math.round(kbs * 10) / 10) + ' КБ/с (' + k + ' Кбит/с)';
	}
	if (k >= 1000 && k % 1000 === 0) return (k / 1000) + ' Мбит/с';
	if (k >= 1000) return (k / 1000).toFixed(1) + ' Мбит/с';
	return k + ' Кбит/с';
}

var RULE_TYPES = [
	{ id: 'speed', label: 'Скорость (Лимит · Policing/Drop)', badge: 'Скорость', badgeCls: 'info', desc: 'Ограничение скорости Download / Upload через nftables limit rate (policing): пакеты сверх заданного лимита и burst отбрасываются (drop), вызывая TCP retransmission, без буферизации и очередей как в cake/htb.' },
	{ id: 'block_domains', label: 'Блокировка доменов (DNS)', badge: 'Домены (DNS)', badgeCls: 'warn', desc: 'Для «Вся сеть (all)» — dnsmasq Sinkhole (0.0.0.0 / ::); для конкретного устройства, подсети или MAC — фильтрация по IP-наборам доменов в nftables.' },
	{ id: 'block_dns', label: 'Блокировка DNS клиента', badge: 'Блок DNS', badgeCls: 'err', desc: 'Полный запрет DNS для устройства: порт 53 к роутеру (input) и наружу + DoT 853 + опц. DoH.' },
	{ id: 'block_doh', label: 'Запрет стороннего DNS (Anti-Bypass)', badge: 'Anti-DoH/DoT', badgeCls: 'violet', desc: 'Режет внешний порт 53, DoT 853 и известные DoH IP, заставляя использовать локальный DNS роутера.' },
	{ id: 'block_ports', label: 'Блокировка портов / сервисов', badge: 'Порты', badgeCls: 'warn', desc: 'Блокировка заданных TCP/UDP портов и диапазонов (Web, QUIC, P2P, VPN, RDP/SSH).' },
	{ id: 'block_internet', label: 'Полная блокировка интернета', badge: 'Нет WAN', badgeCls: 'err', desc: 'Kill Switch: блокирует весь транзитный выход устройства в WAN/VPN при сохранении LAN и доступа к роутеру.' }
];

var DOMAIN_PRESETS = [
	{ label: 'YouTube / Видео', domains: 'youtube.com,youtu.be,googlevideo.com,ytimg.com,youtubei.googleapis.com' },
	{ label: 'TikTok / Короткие видео', domains: 'tiktok.com,tiktokv.com,tiktokcdn.com,byteoversea.com,musical.ly' },
	{ label: 'Соцсети', domains: 'instagram.com,cdninstagram.com,facebook.com,fbcdn.net,vk.com,ok.ru,x.com,twitter.com' },
	{ label: 'Игры (Roblox/Steam/Discord)', domains: 'roblox.com,rbxcdn.com,steampowered.com,steamcommunity.com,epicgames.com,discord.com,discord.gg' },
	{ label: 'Мессенджеры', domains: 'telegram.org,web.telegram.org,whatsapp.com,whatsapp.net,viber.com' },
	{ label: 'Реклама / Трекеры', domains: 'doubleclick.net,googlesyndication.com,googleadservices.com,mc.yandex.ru,an.yandex.ru' }
];

var PORT_PRESETS = [
	{ label: 'Web (80, 443)', proto: 'tcpudp', ports: '80,443' },
	{ label: 'QUIC (UDP 443)', proto: 'udp', ports: '443' },
	{ label: 'Torrent / P2P', proto: 'tcpudp', ports: '6881-6999,51413' },
	{ label: 'VPN (WG/OpenVPN)', proto: 'udp', ports: '51820,1194,1701,4500' },
	{ label: 'SSH / RDP / VNC', proto: 'tcp', ports: '22,23,3389,5900' },
	{ label: 'Внешний DNS (53, 853)', proto: 'tcpudp', ports: '53,853' }
];

function fmtUptime(sec) {
	var s = Number(sec) || 0;
	var d = Math.floor(s / 86400);
	var h = Math.floor((s % 86400) / 3600);
	var m = Math.floor((s % 3600) / 60);
	if (d > 0) return d + 'd ' + h + 'h ' + m + 'm';
	if (h > 0) return h + 'h ' + m + 'm';
	return m + 'm';
}

function fmtTimeClock(tsMs) {
	var d = new Date(tsMs || Date.now());
	return d.toTimeString().slice(0, 8);
}

function fmtHandshakeAge(sec) {
	if (sec == null || sec === '' || Number(sec) < 0 || !isFinite(Number(sec)))
		return '—';
	var s = Math.floor(Number(sec));
	if (s < 60) return s + 'с назад';
	if (s < 3600) return Math.floor(s / 60) + 'м ' + (s % 60) + 'с назад';
	if (s < 86400) return Math.floor(s / 3600) + 'ч ' + Math.floor((s % 3600) / 60) + 'м назад';
	return Math.floor(s / 86400) + 'д назад';
}

function fmtRtt(ms) {
	if (ms == null || ms === '' || !isFinite(Number(ms)) || Number(ms) < 0)
		return '—';
	var v = Number(ms);
	return (v < 10 ? v.toFixed(1) : String(Math.round(v))) + ' ms';
}

function fmtDeltaRate(rate, delta) {
	var r = Number(rate);
	if (isFinite(r) && r > 0)
		return (r >= 10 || Math.abs(r - Math.round(r)) < 0.05) ? String(Math.round(r)) : r.toFixed(1);
	return String(Math.max(0, Math.round(Number(delta) || 0)));
}

var KNOWN_DOH_IPS = {
	'1.1.1.1': true, '1.0.0.1': true,
	'8.8.8.8': true, '8.8.4.4': true,
	'9.9.9.9': true, '149.112.112.112': true,
	'94.140.14.14': true, '94.140.15.15': true,
	'208.67.222.222': true, '208.67.220.220': true,
	'45.90.28.0': true, '45.90.30.0': true,
	'76.76.2.0': true, '76.76.10.0': true
};

function isDoHDomain(dom) {
	if (!dom) return false;
	var d = String(dom).toLowerCase();
	return d.indexOf('cloudflare-dns.com') >= 0 ||
		d.indexOf('dns.google') >= 0 ||
		d.indexOf('dns.quad9.net') >= 0 ||
		d.indexOf('quad9.net') >= 0 ||
		d.indexOf('dns.adguard') >= 0 ||
		d.indexOf('dns.nextdns.io') >= 0 ||
		d.indexOf('doh.opendns.com') >= 0 ||
		d.indexOf('dns.opendns.com') >= 0 ||
		d.indexOf('freedns.controld.com') >= 0 ||
		d.indexOf('dns.mullvad.net') >= 0 ||
		d.indexOf('doh.cleanbrowsing.org') >= 0 ||
		d.indexOf('doh.') === 0 ||
		d.indexOf('.doh.') >= 0;
}

function isDoHOrDoTConn(c) {
	if (!c) return false;
	if (c.is_dot_doh) return true;
	if (c.is_router || c.is_local_service || c.is_underlay || c.is_proxy_egress)
		return false;
	var rp = Number(c.remote_port != null ? c.remote_port : c.dport);
	if (rp === 853 || c.service === 'DoT' || c.service === 'DoH')
		return true;
	if (rp === 443 && (KNOWN_DOH_IPS[c.remote_ip || c.dst] || isDoHDomain(c.domain)))
		return true;
	return false;
}

function isExtDns53Conn(c) {
	if (!c) return false;
	if (c.is_ext_dns53 || c.dns_bypass_type === 'ext_dns53')
		return true;
	if (c.is_router || c.is_local_service || c.is_underlay || c.is_proxy_egress)
		return false;
	var rp = Number(c.remote_port != null ? c.remote_port : c.dport);
	if (rp !== 53)
		return false;
	var rip = String(c.remote_ip || c.dst || '').toLowerCase();
	if (!rip) return false;
	if (/^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|fe80:|fd|fc|::1$|::ffff:127\.)/.test(rip))
		return false;
	return true;
}

function isDnsBypassConn(c) {
	return isExtDns53Conn(c) || isDoHOrDoTConn(c);
}

function localizeBand(band) {
	if (!band) return '';
	return String(band).replace(/\s*GHz/gi, ' ГГц');
}

function findUplinkHealth(snap, dev) {
	var list = (snap && Array.isArray(snap.uplink_health)) ? snap.uplink_health : [];
	for (var i = 0; i < list.length; i++) {
		if (list[i] && list[i].dev === dev) return list[i];
	}
	return null;
}

function findWifiAp(snap, dev) {
	var aps = (snap && snap.topology && Array.isArray(snap.topology.wifi_aps)) ? snap.topology.wifi_aps : [];
	for (var i = 0; i < aps.length; i++) {
		if (aps[i] && aps[i].dev === dev) return aps[i];
	}
	return null;
}

function isDsaConduitIface(i, topo) {
	if (!i) return false;
	if (i.is_dsa_conduit || i.role === 'dsa_conduit') return true;
	var dsa = (topo && Array.isArray(topo.dsa_conduits)) ? topo.dsa_conduits : [];
	for (var k = 0; k < dsa.length; k++) {
		if (dsa[k] === i.name || (dsa[k] && dsa[k].dev === i.name)) return true;
	}
	return false;
}

function bridgeHasSlaves(i, allIfaces) {
	if (!i || !i.is_bridge) return false;
	if (Array.isArray(i.br_ports) && i.br_ports.length > 0) return true;
	for (var k = 0; k < (allIfaces || []).length; k++) {
		if (allIfaces[k] && allIfaces[k].name !== i.name && allIfaces[k].master === i.name)
			return true;
	}
	return false;
}

function getIfaceRole(i, snap) {
	if (!i) return 'virtual';
	if (i.role) return i.role;
	if (isDsaConduitIface(i, snap && snap.topology)) return 'dsa_conduit';
	if (i.wg_role === 'server') return 'vpn_server';
	if (i.wg_role === 'uplink') return 'vpn_uplink';
	var uh = findUplinkHealth(snap, i.name);
	if (uh && uh.wg_role === 'server') return 'vpn_server';
	if (uh && uh.wg_role === 'uplink') return 'vpn_uplink';
	if (i.is_bridge || i.kind === 'bridge') return 'bridge';
	if (i.kind === 'wifi_ap') return 'wifi_ap';
	if (i.kind === 'lan_port') return 'lan_port';
	if (i.kind === 'vpn') return 'vpn_uplink';
	if (i.kind === 'wan') return 'wan';
	return 'virtual';
}

function isLanSideRole(role) {
	return role === 'lan_port' || role === 'wifi_ap' || role === 'bridge' || role === 'vpn_server';
}

function ifaceHwErrDelta(i) {
	if (!i) return 0;
	return (i.hw_err_delta != null) ? (Number(i.hw_err_delta) || 0) : (Number(i.err_delta) || 0);
}

function ifaceHwErrSum(i) {
	if (!i) return 0;
	return (i.hw_errors != null) ? (Number(i.hw_errors) || 0) : ((Number(i.rx_errors) || 0) + (Number(i.tx_errors) || 0));
}

function resolveUplinkHealthMeta(u, snap) {
	if (!u) return { healthStatus: 'idle', statusLabel: 'Idle', isVpn: false, isServer: false, isVpnUplink: false, isDown: false, isHealthyForCount: false };
	var ifaces = (snap && Array.isArray(snap.interfaces)) ? snap.interfaces : [];
	var iface = null;
	for (var k = 0; k < ifaces.length; k++) {
		if (ifaces[k] && ifaces[k].name === u.dev) { iface = ifaces[k]; break; }
	}
	var isDown = isInactiveState(u.state) || u.carrier === 0 || (iface && iface.carrier === 0);
	var isServer = u.wg_role === 'server' || (iface && iface.role === 'vpn_server');
	var isVpn = isServer || u.wg_role === 'uplink' || u.kind === 'vpn' || !!u.tool || (Number(u.peer_count) || 0) > 0;
	var isVpnUplink = isVpn && !isServer;

	var hs = u.health_status || '';
	if (!hs) {
		if (isDown || u.gw_neigh_state === 'FAILED') {
			hs = 'err';
		} else if (isServer) {
			hs = (Number(u.active_peers) || 0) > 0 ? 'ok' : 'idle';
		} else if (isVpnUplink) {
			if (u.latest_handshake_sec != null && Number(u.latest_handshake_sec) >= 0) {
				var age = Number(u.latest_handshake_sec);
				hs = age <= 180 ? 'ok' : (age <= 300 ? 'warn' : 'err');
			} else if (u.reachable === true) {
				hs = 'ok';
			} else {
				hs = 'idle';
			}
		} else {
			if (u.reachable === false) {
				var hasTraffic = iface && ((Number(iface.rx_bps) || 0) + (Number(iface.tx_bps) || 0) > 0);
				var neighOk = u.gw_neigh_state && u.gw_neigh_state !== 'FAILED' && u.gw_neigh_state !== 'NONE';
				hs = (hasTraffic || neighOk) ? 'icmp_filtered' : 'err';
			} else if (u.loss_pct != null && Number(u.loss_pct) >= 50) {
				hs = 'err';
			} else if ((u.loss_pct != null && Number(u.loss_pct) > 0) || (u.rtt_ms != null && Number(u.rtt_ms) > 150)) {
				hs = 'warn';
			} else {
				hs = 'ok';
			}
		}
	}

	var lbl = u.status_label || '';
	if (isServer) {
		lbl = 'VPN Сервер';
	} else if (!lbl) {
		if (hs === 'icmp_filtered') lbl = 'ICMP filtered';
		else if (hs === 'err') lbl = isVpnUplink ? 'Down' : 'Offline';
		else if (hs === 'warn') lbl = isVpnUplink ? 'Stale HS' : (u.loss_pct != null && Number(u.loss_pct) > 0 ? ('Loss ' + u.loss_pct + '%') : 'Slow');
		else if (hs === 'idle') lbl = 'Idle';
		else lbl = 'OK';
	}

	var isHealthy = !isDown && (hs === 'ok' || hs === 'warn' || hs === 'icmp_filtered');
	return {
		iface: iface,
		isDown: isDown,
		isServer: isServer,
		isVpn: isVpn,
		isVpnUplink: isVpnUplink,
		healthStatus: hs,
		statusLabel: lbl,
		isHealthyForCount: isHealthy
	};
}

function isRouterSourceConn(c, topo) {
	if (!c) return false;
	if (c.is_router) return true;
	var rips = (topo && Array.isArray(topo.router_ips)) ? topo.router_ips : [];
	var cip = c.client_ip || c.src || '';
	return rips.indexOf(cip) >= 0;
}

function isManagementConn(c, topo) {
	if (!c) return false;
	if (c.is_management === true) return true;
	if (c.is_management === false) return false;
	var ed = c.egress_dev || '';
	var rp = Number(c.remote_port != null ? c.remote_port : c.dport) || 0;
	var lp = Number(c.local_port != null ? c.local_port : c.sport) || 0;
	var rips = (topo && Array.isArray(topo.router_ips)) ? topo.router_ips : [];
	var rip = c.remote_ip || c.dst || '';
	if ((ed === 'local' || ed === 'br-lan') && (rp === 80 || rp === 443 || rp === 8080 || rp === 22))
		return true;
	if (c.is_router && (lp === 80 || lp === 443 || lp === 8080 || rp === 80 || rp === 443))
		return true;
	if (rips.indexOf(rip) >= 0 && (rp === 80 || rp === 443 || rp === 8080 || rp === 22))
		return true;
	return false;
}

function isLocalEgressConn(c, topo, ifByName) {
	if (!c) return false;
	if (c.is_local_service) return true;
	var ed = c.egress_dev || '';
	if (ed === 'local' || ed === 'br-lan') return true;
	var eIf = ifByName ? ifByName[ed] : null;
	if (eIf && (eIf.is_bridge || eIf.role === 'bridge' || eIf.role === 'lan_port' || eIf.role === 'dsa_conduit'))
		return true;
	return false;
}

function computeUplinkShares(uplinkStats) {
	var list = Array.isArray(uplinkStats) ? uplinkStats : [];
	if (!list.length) return [];
	var sumSpd = 0, sumBytes = 0, sumConns = 0;
	list.forEach(function(u) {
		sumSpd += (Number(u.rx_bps) || 0) + (Number(u.tx_bps) || 0);
		sumBytes += (Number(u.rx_bytes) || 0) + (Number(u.tx_bytes) || 0);
		sumConns += (Number(u.conns) || 0);
	});
	return list.map(function(u) {
		var rxBps = Number(u.rx_bps) || 0;
		var txBps = Number(u.tx_bps) || 0;
		var rxBytes = Number(u.rx_bytes) || 0;
		var txBytes = Number(u.tx_bytes) || 0;
		var spd = rxBps + txBps;
		var bytes = rxBytes + txBytes;
		var conns = Number(u.conns) || 0;
		var share = 0;
		if (sumSpd > 0) share = Math.round((spd / sumSpd) * 100);
		else if (sumBytes > 0) share = Math.round((bytes / sumBytes) * 100);
		else if (sumConns > 0) share = Math.round((conns / sumConns) * 100);
		return {
			dev: u.dev || 'wan',
			kind: u.kind || 'wan',
			rx_bps: rxBps,
			tx_bps: txBps,
			bps: spd,
			rx_bytes: rxBytes,
			tx_bytes: txBytes,
			bytes: bytes,
			conns: conns,
			share: share
		};
	});
}

function getTouchDist(t1, t2) {
	var dx = (t2.clientX || 0) - (t1.clientX || 0);
	var dy = (t2.clientY || 0) - (t1.clientY || 0);
	return Math.sqrt(dx * dx + dy * dy);
}

function protoColor(conn) {
	var pal = getChartPalette();
	var s = (pal && Array.isArray(pal.series)) ? pal.series : [];
	if (!conn) return (pal && pal.rx) || s[0] || '#6fa8dc';
	if (conn.state === 'SYN_SENT' || conn.state === 'UNREPLIED') return (pal && pal.danger) || s[6] || '#de7478';
	if (conn.remote_port === 53 || conn.remote_port === 853) return (pal && pal.warning) || s[3] || '#d8a657';
	if (conn.remote_port === 22 || conn.remote_port === 51820 || conn.remote_port === 1194) return (pal && pal.success) || s[1] || '#68b693';
	if (conn.proto === 'udp') return (pal && pal.violet) || s[2] || '#a98fd6';
	if (conn.proto === 'icmp') return s[3] || (pal && pal.warning) || '#d8a657';
	return (pal && pal.rx) || s[0] || '#6fa8dc';
}

function hashColor(str) {
	var pal = getChartPalette();
	var palette = (pal && Array.isArray(pal.series) && pal.series.length)
		? pal.series
		: ['#6fa8dc', '#68b693', '#a98fd6', '#d8a657', '#5ca4a9', '#7b93d6', '#de7478', '#8ca87a'];
	var txt = String(str || '');
	var h = 0;
	for (var i = 0; i < txt.length; i++) h = ((h << 5) - h) + txt.charCodeAt(i);
	return palette[Math.abs(h) % palette.length];
}

var DAYS_ORDER = [
	{ key: 'mon', label: 'Пн' },
	{ key: 'tue', label: 'Вт' },
	{ key: 'wed', label: 'Ср' },
	{ key: 'thu', label: 'Чт' },
	{ key: 'fri', label: 'Пт' },
	{ key: 'sat', label: 'Сб' },
	{ key: 'sun', label: 'Вс' }
];

function formatDaysLabel(daysStr) {
	if (!daysStr || daysStr === 'all' || daysStr === '*') return 'Ежедневно';
	var parts = String(daysStr).toLowerCase().split(/[,\s]+/).filter(Boolean);
	if (parts.length >= 7) return 'Ежедневно';
	var map = {};
	DAYS_ORDER.forEach(function(d) { map[d.key] = d.label; });
	return parts.map(function(p) { return map[p] || p; }).join(', ');
}

var IFACE_COLS = [
	{ id: 'iface', label: 'Интерфейс', locked: true, def: true },
	{ id: 'state', label: 'Статус', locked: false, def: true },
	{ id: 'ip', label: 'IP-адрес', locked: false, def: true },
	{ id: 'speed', label: 'Скорость ↓ / ↑', locked: false, def: true },
	{ id: 'speed_dl', label: 'Скорость ↓', locked: false, def: false },
	{ id: 'speed_ul', label: 'Скорость ↑', locked: false, def: false },
	{ id: 'bytes', label: 'Объём ↓ / ↑', locked: false, def: true },
	{ id: 'bytes_dl', label: 'Объём ↓', locked: false, def: false },
	{ id: 'bytes_ul', label: 'Объём ↑', locked: false, def: false },
	{ id: 'pkts_err', label: 'Пакеты · Err/Drop', locked: false, def: true },
	{ id: 'err_drop', label: 'Ошибки / Дропы', locked: false, def: false },
	{ id: 'link', label: 'Линк', locked: false, def: false },
	{ id: 'zone', label: 'Зона / Протокол', locked: false, def: false },
	{ id: 'mtu', label: 'MTU', locked: false, def: false },
	{ id: 'mac', label: 'MAC-адрес', locked: false, def: false }
];

function defaultIfaceVisibleCols() {
	var m = {};
	IFACE_COLS.forEach(function(c) { m[c.id] = !!c.def; });
	m.iface = true;
	return m;
}

function parseIpv4Num(ipStr) {
	if (!ipStr) return -1;
	var clean = String(ipStr).split('/')[0].trim();
	var m = clean.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
	if (!m) return -1;
	var a = Number(m[1]), b = Number(m[2]), c = Number(m[3]), d = Number(m[4]);
	if (a > 255 || b > 255 || c > 255 || d > 255) return -1;
	return (((a * 256 + b) * 256) + c) * 256 + d;
}

function natCompare(a, b) {
	var sa = String(a || '');
	var sb = String(b || '');
	if (sa === sb) return 0;
	var pa = sa.match(/\d+|\D+/g) || [sa];
	var pb = sb.match(/\d+|\D+/g) || [sb];
	var len = Math.min(pa.length, pb.length);
	for (var i = 0; i < len; i++) {
		if (pa[i] === pb[i]) continue;
		var na = /^\d+$/.test(pa[i]);
		var nb = /^\d+$/.test(pb[i]);
		if (na && nb) {
			var diff = Number(pa[i]) - Number(pb[i]);
			if (diff !== 0) return diff;
		}
		return pa[i].localeCompare(pb[i]);
	}
	return pa.length - pb.length;
}

var MAX_CHART_HISTORY = 600;

var CHART_PAD_L = 92;

var CHART_PAD_R = 14;

var CHART_PAD_T = 14;

var CHART_PAD_B = 24;

function fmtPps(pps) {
	var v = Number(pps) || 0;
	if (v <= 0) return '0 pps';
	if (v < 10) return v.toFixed(1) + ' pps';
	if (v < 1000) return Math.round(v) + ' pps';
	if (v < 1000000) return (v / 1000).toFixed(1) + 'K pps';
	return (v / 1000000).toFixed(2) + 'M pps';
}

function fmtErrRate(v) {
	var n = Number(v) || 0;
	if (n <= 0) return '0/s';
	if (n < 10) return n.toFixed(1) + '/s';
	return Math.round(n) + '/s';
}

function fmtPctVal(v) {
	if (v == null || !isFinite(Number(v))) return '—';
	var n = Number(v);
	if (n >= 100) return Math.round(n) + '%';
	return (n < 10 && n > 0 ? n.toFixed(1) : Math.round(n)) + '%';
}

function fmtConntrackVal(v) {
	var n = Number(v);
	if (!isFinite(n)) return '0 пот.';
	return Math.round(n) + ' пот.';
}

function fmtRttChartVal(v) {
	if (v == null || !isFinite(Number(v)) || Number(v) < 0) return '—';
	var n = Number(v);
	return (n < 10 ? n.toFixed(1) : String(Math.round(n))) + ' ms';
}

function normalizeChartCfg(c) {
	var src = c || {};
	var validMetrics = { traffic: true, pps: true, errors: true, system: true, conntrack: true, rtt: true };
	var validStyles = { smooth_area: true, area: true, smooth_line: true, line: true, step: true };
	var validSeries = { both: true, rx: true, tx: true, total: true };
	var validScale = { linear: true, log: true, mirror: true };
	var hl = Number(src.historyLen) || 60;
	if ([30, 60, 120, 300, 600].indexOf(hl) < 0) hl = 60;
	var ema = String(src.smoothEma || '0');
	if (ema !== '0' && ema !== '0.25' && ema !== '0.45') ema = '0';
	return {
		id: src.id || ('c_' + Date.now()),
		metric: validMetrics[src.metric] ? src.metric : 'traffic',
		iface: src.iface || 'ALL_SUM',
		historyLen: hl,
		series: validSeries[src.series] ? src.series : 'both',
		style: validStyles[src.style] ? src.style : 'area',
		smoothEma: ema,
		scaleMode: validScale[src.scaleMode] ? src.scaleMode : 'linear',
		scaleMaxBps: Number(src.scaleMaxBps) || 0,
		cfgOpen: !!src.cfgOpen
	};
}

function getMetricMeta(cfg) {
	var m = (cfg && cfg.metric) || 'traffic';
	var p = getChartPalette();
	if (m === 'pps') {
		return {
			metric: 'pps',
			isSystemMetric: false,
			isSingle: false,
			lbl1: '↓ RX',
			lbl2: '↑ TX',
			lblSum: '∑',
			col1: p.rx, fill1: p.rxFill,
			col2: p.tx, fill2: p.txFill,
			colSum: p.total, fillSum: p.totalFill,
			minFloor: 10,
			fmtVal: fmtPps,
			extractRaw: function(pt) {
				return { v1: Number(pt.rx_pps) || 0, v2: Number(pt.tx_pps) || 0, has1: true, has2: true };
			}
		};
	}
	if (m === 'errors') {
		return {
			metric: 'errors',
			isSystemMetric: false,
			isSingle: false,
			lbl1: 'Err/с',
			lbl2: 'Drop/с',
			lblSum: '∑ Err+Drop',
			col1: p.blocked, fill1: colorWithAlpha(p.blocked, 0.15),
			col2: p.error, fill2: colorWithAlpha(p.error, 0.12),
			colSum: p.danger, fillSum: colorWithAlpha(p.danger, 0.14),
			minFloor: 5,
			fmtVal: fmtErrRate,
			extractRaw: function(pt) {
				return { v1: Number(pt.err_rate) || 0, v2: Number(pt.drop_rate) || 0, has1: true, has2: true };
			}
		};
	}
	if (m === 'system') {
		return {
			metric: 'system',
			isSystemMetric: true,
			isSingle: false,
			lbl1: 'CPU',
			lbl2: 'RAM',
			lblSum: 'CPU / RAM',
			col1: p.rx, fill1: p.rxFill,
			col2: p.tx, fill2: p.txFill,
			colSum: p.total, fillSum: p.totalFill,
			minFloor: 100,
			fmtVal: fmtPctVal,
			extractRaw: function(pt) {
				var c = (pt.cpu_pct != null && isFinite(Number(pt.cpu_pct))) ? Number(pt.cpu_pct) : null;
				var r = (pt.mem_used_pct != null && isFinite(Number(pt.mem_used_pct))) ? Number(pt.mem_used_pct) : null;
				return { v1: c, v2: r, has1: c !== null, has2: r !== null };
			}
		};
	}
	if (m === 'conntrack') {
		return {
			metric: 'conntrack',
			isSystemMetric: true,
			isSingle: true,
			lbl1: 'Conntrack',
			lbl2: '',
			lblSum: 'Conntrack',
			col1: p.total, fill1: p.totalFill,
			col2: p.tx, fill2: p.txFill,
			colSum: p.total, fillSum: p.totalFill,
			minFloor: 10,
			fmtVal: fmtConntrackVal,
			extractRaw: function(pt) {
				return { v1: Number(pt.conntrack_count) || 0, v2: 0, has1: true, has2: false };
			}
		};
	}
	if (m === 'rtt') {
		return {
			metric: 'rtt',
			isSystemMetric: true,
			isSingle: true,
			lbl1: 'Ping RTT',
			lbl2: '',
			lblSum: 'Ping RTT',
			col1: p.rtt, fill1: colorWithAlpha(p.rtt, 0.16),
			col2: p.tx, fill2: p.txFill,
			colSum: p.rtt, fillSum: colorWithAlpha(p.rtt, 0.16),
			minFloor: 5,
			fmtVal: fmtRttChartVal,
			extractRaw: function(pt) {
				var r = (pt.rtt_ms != null && isFinite(Number(pt.rtt_ms)) && Number(pt.rtt_ms) >= 0) ? Number(pt.rtt_ms) : null;
				return { v1: r, v2: 0, has1: r !== null, has2: false };
			}
		};
	}
	return {
		metric: 'traffic',
		isSystemMetric: false,
		isSingle: false,
		lbl1: '↓ RX',
		lbl2: '↑ TX',
		lblSum: '∑',
		col1: p.rx, fill1: p.rxFill,
		col2: p.tx, fill2: p.txFill,
		colSum: p.total, fillSum: p.totalFill,
		minFloor: 1024,
		fmtVal: fmtBitsSpeed,
		extractRaw: function(pt) {
			return { v1: Number(pt.rx) || 0, v2: Number(pt.tx) || 0, has1: true, has2: true };
		}
	};
}

function computeEmaSeries(points, meta, smoothEmaStr) {
	var k = Number(smoothEmaStr) || 0;
	if (k < 0) k = 0;
	if (k > 0.85) k = 0.85;
	var prev1 = null, prev2 = null;
	return (points || []).map(function(pt) {
		var r = meta.extractRaw(pt);
		var v1 = r.v1, v2 = r.v2;
		if (k > 0) {
			if (r.has1 && v1 !== null) {
				prev1 = (prev1 === null) ? v1 : ((1 - k) * v1 + k * prev1);
				v1 = prev1;
			}
			if (r.has2 && v2 !== null) {
				prev2 = (prev2 === null) ? v2 : ((1 - k) * v2 + k * prev2);
				v2 = prev2;
			}
		}
		var vSum = (r.has1 && v1 !== null ? v1 : 0) + (r.has2 && v2 !== null ? v2 : 0);
		return {
			pt: pt,
			time: pt.time || '',
			ts_ms: pt.ts_ms || 0,
			_seq: pt._seq,
			v1: v1,
			v2: v2,
			vSum: vSum,
			has1: r.has1 && v1 !== null,
			has2: r.has2 && v2 !== null
		};
	});
}

function calcSeriesStats(vals) {
	var valid = [];
	var sum = 0, peak = 0, cur = null;
	for (var i = 0; i < vals.length; i++) {
		var v = vals[i];
		if (v == null || !isFinite(Number(v))) continue;
		var n = Number(v);
		cur = n;
		if (n > peak) peak = n;
		sum += n;
		valid.push(n);
	}
	if (!valid.length)
		return { cur: null, peak: 0, avg: 0, p95: 0, hasData: false };
	valid.sort(function(a, b) { return a - b; });
	var p95Idx = Math.max(0, Math.min(valid.length - 1, Math.ceil(valid.length * 0.95) - 1));
	return {
		cur: cur,
		peak: peak,
		avg: sum / valid.length,
		p95: valid[p95Idx],
		hasData: true
	};
}

function calcLatencyStats(samples) {
	var valid = [];
	var last = null;
	var arr = Array.isArray(samples) ? samples : [];
	for (var i = 0; i < arr.length; i++) {
		var v = arr[i];
		if (v == null || !isFinite(Number(v))) continue;
		var n = Math.max(0, Number(v));
		last = n;
		valid.push(n);
	}
	if (!valid.length)
		return { count: 0, last: null, p50: null, p95: null, max: null };
	var sorted = valid.slice().sort(function(a, b) { return a - b; });
	var n = sorted.length;
	var mid = Math.floor(n / 2);
	var p50 = (n % 2 === 1) ? sorted[mid] : ((sorted[mid - 1] + sorted[mid]) / 2);
	var p95Idx = Math.max(0, Math.min(n - 1, Math.ceil(n * 0.95) - 1));
	return {
		count: n,
		last: last,
		p50: p50,
		p95: sorted[p95Idx],
		max: sorted[n - 1]
	};
}

function computeMedianUplinkRtt(snap) {
	var list = (snap && Array.isArray(snap.uplink_health)) ? snap.uplink_health : [];
	var rtts = [];
	for (var i = 0; i < list.length; i++) {
		var u = list[i];
		if (!u) continue;
		if (isInactiveState(u.state) || u.reachable === false || u.health_status === 'down' || u.health_status === 'icmp_filtered')
			continue;
		if (u.rtt_ms != null && isFinite(Number(u.rtt_ms)) && Number(u.rtt_ms) >= 0)
			rtts.push(Number(u.rtt_ms));
	}
	if (!rtts.length) return null;
	rtts.sort(function(a, b) { return a - b; });
	var mid = Math.floor(rtts.length / 2);
	return (rtts.length % 2 === 1) ? rtts[mid] : ((rtts[mid - 1] + rtts[mid]) / 2);
}

function isDarkTheme() {
	if (typeof document === 'undefined') return false;
	var wrap = document.querySelector ? document.querySelector('.sm-wrap') : null;
	var de = document.documentElement;
	var body = document.body;
	var smMode = (wrap && wrap.getAttribute && wrap.getAttribute('data-sm-mode')) ||
		(de && de.getAttribute && de.getAttribute('data-sm-mode')) || '';
	if (smMode) {
		smMode = String(smMode).toLowerCase().trim();
		if (smMode === 'light') return false;
		if (smMode === 'dark') return true;
	}
	if ((de && de.classList && de.classList.contains('dark')) ||
		(body && body.classList && body.classList.contains('dark'))) {
		return true;
	}
	if ((de && (de.getAttribute('data-darkmode') === 'true' || de.getAttribute('data-theme') === 'dark' || de.getAttribute('data-color-scheme') === 'dark')) ||
		(body && (body.getAttribute('data-darkmode') === 'true' || body.getAttribute('data-theme') === 'dark' || body.getAttribute('data-color-scheme') === 'dark'))) {
		return true;
	}
	if (body && typeof getComputedStyle === 'function') {
		var bg = getComputedStyle(body).backgroundColor;
		if (bg) {
			var m = bg.match(/^rgba?\(\s*(\d+(?:\.\d+)?)\s*[\s,]\s*(\d+(?:\.\d+)?)\s*[\s,]\s*(\d+(?:\.\d+)?)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/i);
			if (m) {
				var alphaOk = true;
				if (m[4] !== undefined) {
					var av = String(m[4]).indexOf('%') >= 0 ? (parseFloat(m[4]) / 100) : parseFloat(m[4]);
					if (isFinite(av) && av === 0) alphaOk = false;
				}
				if (alphaOk) {
					var lum = (0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]));
					return lum < 128;
				}
			}
		}
	}
	return false;
}

function getThemeVarRoot() {
	if (typeof document === 'undefined') return null;
	return document.querySelector('.sm-wrap') || document.documentElement;
}

function readCssVar(cs, name, fallback) {
	if (!cs) return fallback;
	var v = cs.getPropertyValue(name);
	if (v) {
		v = v.trim();
		if (v) return v;
	}
	return fallback;
}

function colorWithAlpha(color, alpha) {
	var a = (alpha == null) ? 0.15 : Number(alpha);
	var c = String(color || '').trim();
	if (c.charAt(0) === '#') {
		var hex = c.slice(1);
		if (hex.length === 3 || hex.length === 4)
			hex = hex.charAt(0) + hex.charAt(0) + hex.charAt(1) + hex.charAt(1) + hex.charAt(2) + hex.charAt(2);
		if (hex.length === 8)
			hex = hex.slice(0, 6);
		if (hex.length === 6) {
			var r = parseInt(hex.slice(0, 2), 16);
			var g = parseInt(hex.slice(2, 4), 16);
			var b = parseInt(hex.slice(4, 6), 16);
			if (isFinite(r) && isFinite(g) && isFinite(b))
				return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
		}
	}
	var m = c.match(/^rgba?\(\s*(\d+(?:\.\d+)?)\s*[\s,]\s*(\d+(?:\.\d+)?)\s*[\s,]\s*(\d+(?:\.\d+)?)(?:\s*[,/]\s*[\d.]+%?)?\s*\)$/i);
	if (m)
		return 'rgba(' + Math.round(Number(m[1])) + ',' + Math.round(Number(m[2])) + ',' + Math.round(Number(m[3])) + ',' + a + ')';
	return 'rgba(37,99,235,' + a + ')';
}

var _cachedThemeTokens = null;
var _cachedChartPalette = null;
var _cachedThemeKey = '';
var _themeMutObs = null;
var _themeObsDoc = false;
var _themeObsBody = false;
var _themeObsWrap = null;
var _themeObsMq = false;

function getThemeCacheKey() {
	if (typeof document === 'undefined') return 'ssr';
	var wrap = document.querySelector ? document.querySelector('.sm-wrap') : null;
	var de = document.documentElement;
	var body = document.body;
	return [
		wrap && wrap.getAttribute ? (wrap.getAttribute('data-sm-mode') || '') : '',
		wrap && wrap.getAttribute ? (wrap.getAttribute('data-sm-density') || '') : '',
		wrap && wrap.getAttribute ? (wrap.getAttribute('data-sm-font') || '') : '',
		wrap && wrap.getAttribute ? (wrap.getAttribute('data-sm-font-size') || '') : '',
		wrap && wrap.getAttribute ? (wrap.getAttribute('data-obs-probe-rev') || '') : '',
		de && de.className ? String(de.className) : '',
		body && body.className ? String(body.className) : '',
		de && de.getAttribute ? (de.getAttribute('data-darkmode') || '') : '',
		de && de.getAttribute ? (de.getAttribute('data-theme') || '') : '',
		de && de.getAttribute ? (de.getAttribute('data-color-scheme') || '') : '',
		body && body.getAttribute ? (body.getAttribute('data-darkmode') || '') : '',
		body && body.getAttribute ? (body.getAttribute('data-theme') || '') : '',
		body && body.getAttribute ? (body.getAttribute('data-color-scheme') || '') : ''
	].join('|');
}

function invalidateThemeCache() {
	_cachedThemeTokens = null;
	_cachedChartPalette = null;
	_cachedThemeKey = '';
}

function ensureThemeCacheObservers() {
	if (typeof MutationObserver === 'function' && typeof document !== 'undefined') {
		try {
			if (!_themeMutObs) _themeMutObs = new MutationObserver(invalidateThemeCache);
			var opts = { attributes: true, attributeFilter: ['data-darkmode', 'data-theme', 'data-color-scheme', 'data-sm-theme', 'data-sm-mode', 'data-sm-density', 'data-sm-font', 'data-sm-font-size', 'data-obs-probe-rev', 'class'] };
			if (!_themeObsDoc && document.documentElement) {
				_themeMutObs.observe(document.documentElement, opts);
				_themeObsDoc = true;
			}
			if (!_themeObsBody && document.body) {
				_themeMutObs.observe(document.body, opts);
				_themeObsBody = true;
			}
			var wrap = document.querySelector ? document.querySelector('.sm-wrap') : null;
			if (wrap && wrap !== _themeObsWrap) {
				_themeMutObs.observe(wrap, opts);
				_themeObsWrap = wrap;
			}
		} catch (e) {}
	}
	if (!_themeObsMq && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
		_themeObsMq = true;
		try {
			var mq = window.matchMedia('(prefers-color-scheme: dark)');
			if (mq) {
				if (typeof mq.addEventListener === 'function')
					mq.addEventListener('change', invalidateThemeCache);
				else if (typeof mq.addListener === 'function')
					mq.addListener(invalidateThemeCache);
			}
		} catch (e2) {}
	}
}

function getThemeTokens() {
	ensureThemeCacheObservers();
	var curKey = getThemeCacheKey();
	if (_cachedThemeTokens && _cachedThemeKey === curKey)
		return _cachedThemeTokens;

	var dark = isDarkTheme();
	var root = getThemeVarRoot();
	var cs = (root && typeof getComputedStyle === 'function') ? getComputedStyle(root) : null;
	var fallbackSeries = dark
		? ['#6fa8dc', '#68b693', '#a98fd6', '#d8a657', '#5ca4a9', '#7b93d6', '#de7478', '#8ca87a']
		: ['#2b6b84', '#2e7154', '#734f96', '#8c5a14', '#337a7a', '#4c5fa3', '#ae3f3b', '#5c7a3e'];
	var series = [];
	for (var si = 0; si < 8; si++) {
		series.push(readCssVar(cs, '--obs-chart-series-' + (si + 1), fallbackSeries[si]));
	}
	_cachedThemeTokens = {
		dark: dark,
		fontSans: readCssVar(cs, '--sm-font-sans', 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'),
		fontMono: readCssVar(cs, '--sm-font-mono', 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'),
		surface: readCssVar(cs, '--sm-surface', dark ? '#1a1e25' : '#fbf9f4'),
		surfaceRaised: readCssVar(cs, '--sm-surface-raised', dark ? '#222730' : '#efeae0'),
		surfaceMuted: readCssVar(cs, '--sm-surface-muted', dark ? '#14171c' : '#f4f1ea'),
		surfaceOverlay: readCssVar(cs, '--sm-surface-overlay', dark ? 'rgba(26, 30, 37, 0.96)' : 'rgba(251, 249, 244, 0.97)'),
		textPrimary: readCssVar(cs, '--sm-text-primary', dark ? '#e4e8ef' : '#2a2620'),
		textSecondary: readCssVar(cs, '--sm-text-secondary', dark ? '#a7b1c2' : '#524b41'),
		textMuted: readCssVar(cs, '--sm-text-muted', dark ? '#8592a6' : '#696053'),
		obsLine: readCssVar(cs, '--obs-line', dark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.08)'),
		obsLine2: readCssVar(cs, '--obs-line2', dark ? 'rgba(255,255,255,0.16)' : 'rgba(15,23,42,0.16)'),
		borderSubtle: readCssVar(cs, '--sm-border-subtle', dark ? '#2b323e' : '#dfd7c8'),
		borderDefault: readCssVar(cs, '--sm-border-default', dark ? '#3a4353' : '#c8beac'),
		borderStrong: readCssVar(cs, '--sm-border-strong', dark ? '#4b566a' : '#aba08c'),
		accent: readCssVar(cs, '--sm-accent', dark ? '#6fa8dc' : '#2b6b84'),
		accentHover: readCssVar(cs, '--sm-accent-hover', dark ? '#8bbbe6' : '#215469'),
		accentSubtle: readCssVar(cs, '--sm-accent-subtle', dark ? 'rgba(111, 168, 220, 0.14)' : 'rgba(43, 107, 132, 0.11)'),
		success: readCssVar(cs, '--sm-success', dark ? '#68b693' : '#2e7154'),
		warning: readCssVar(cs, '--sm-warning', dark ? '#d8a657' : '#8c5a14'),
		danger: readCssVar(cs, '--sm-danger', dark ? '#de7478' : '#ae3f3b'),
		info: readCssVar(cs, '--sm-info', dark ? '#6fa8dc' : '#2b6b84'),
		unknown: readCssVar(cs, '--sm-unknown', dark ? '#8592a6' : '#696053'),
		violet: readCssVar(cs, '--sm-violet', dark ? '#a98fd6' : '#734f96'),
		chartRx: readCssVar(cs, '--sm-chart-rx', dark ? '#6fa8dc' : '#2b6b84'),
		chartTx: readCssVar(cs, '--sm-chart-tx', dark ? '#68b693' : '#2e7154'),
		chartTotal: readCssVar(cs, '--sm-chart-total', dark ? '#a98fd6' : '#734f96'),
		chartCached: readCssVar(cs, '--sm-chart-cached', dark ? '#6fa8dc' : '#2b6b84'),
		chartResolved: readCssVar(cs, '--sm-chart-resolved', dark ? '#68b693' : '#2e7154'),
		chartBlocked: readCssVar(cs, '--sm-chart-blocked', dark ? '#de7478' : '#ae3f3b'),
		chartError: readCssVar(cs, '--sm-chart-error', dark ? '#d8a657' : '#8c5a14'),
		chartNodata: readCssVar(cs, '--sm-chart-nodata', dark ? '#8592a6' : '#696053'),
		chartRtt: readCssVar(cs, '--sm-chart-rtt', dark ? '#6fa8dc' : '#2b6b84'),
		chartSeries: series
	};
	_cachedChartPalette = null;
	_cachedThemeKey = curKey;
	return _cachedThemeTokens;
}

function getChartPalette() {
	ensureThemeCacheObservers();
	var curKey = getThemeCacheKey();
	if (_cachedChartPalette && _cachedThemeKey === curKey)
		return _cachedChartPalette;

	var t = getThemeTokens();
	var dark = t.dark;
	_cachedChartPalette = {
		dark: dark,
		fontSans: t.fontSans,
		fontMono: t.fontMono,
		rx: t.chartRx,
		rxFill: colorWithAlpha(t.chartRx, dark ? 0.16 : 0.13),
		tx: t.chartTx,
		txFill: colorWithAlpha(t.chartTx, dark ? 0.13 : 0.10),
		total: t.chartTotal,
		totalFill: colorWithAlpha(t.chartTotal, dark ? 0.16 : 0.13),
		cached: t.chartCached,
		resolved: t.chartResolved,
		blocked: t.chartBlocked,
		error: t.chartError,
		nodata: t.chartNodata,
		rtt: t.chartRtt,
		success: t.success,
		warning: t.warning,
		danger: t.danger,
		info: t.info,
		violet: t.violet,
		series: t.chartSeries,
		grid: t.obsLine,
		axis: t.obsLine2,
		zeroAxis: t.obsLine2,
		text: t.textSecondary,
		textMuted: t.textMuted,
		surface: t.surface,
		surfaceOverlay: t.surfaceOverlay,
		border: t.borderDefault
	};
	return _cachedChartPalette;
}

function getCreateEl() {
	if (typeof E === 'function') return E;
	if (typeof window !== 'undefined' && typeof window.E === 'function') return window.E;
	return null;
}

function hasRenderableActions(actions) {
	if (!actions) return false;
	if (Array.isArray(actions)) {
		return actions.some(function(a) { return a !== null && a !== undefined && a !== false; });
	}
	return true;
}

function renderCallout(opts) {
	var createEl = getCreateEl();
	if (!createEl) return null;
	var o = opts || {};
	var type = String(o.type || 'note').toLowerCase();
	var tags = {
		note: { icon: 'help', label: 'NOTE' },
		tip: { icon: 'zap', label: 'TIP' },
		warning: { icon: 'alert', label: 'WARNING' },
		error: { icon: 'close', label: 'ERROR' },
		info: { icon: 'help', label: 'INFO' }
	};
	if (!tags[type]) type = 'note';
	var cls = 'sm-callout is-' + type + (o.compact ? ' is-compact' : '') + (o.className ? (' ' + o.className) : '');
	var attrs = { 'class': cls };
	if (o.id) attrs.id = o.id;
	if (o.style) attrs.style = o.style;
	var contentChildren = [];
	if (o.title != null && o.title !== '')
		contentChildren.push(createEl('div', { 'class': 'sm-callout-title' }, o.title));
	if (o.body != null && o.body !== '')
		contentChildren.push(createEl('div', { 'class': 'sm-callout-body' }, o.body));
	var mainChildren = [
		createEl('span', { 'class': 'sm-callout-tag' }, [icons.svg(tags[type].icon, { class: 'obs-inline-icon' }), tags[type].label])
	];
	if (contentChildren.length)
		mainChildren.push(createEl('div', { 'class': 'sm-callout-content' }, contentChildren));
	var boxChildren = [
		createEl('div', { 'class': 'sm-callout-main' }, mainChildren)
	];
	if (hasRenderableActions(o.actions))
		boxChildren.push(createEl('div', { 'class': 'sm-callout-actions' }, o.actions));
	return createEl('div', attrs, boxChildren);
}

function renderEmptyState(opts) {
	var createEl = getCreateEl();
	if (!createEl) return null;
	var o = opts || {};
	var type = String(o.type || 'empty').toLowerCase();
	var tags = {
		loading: { icon: 'spinner', label: 'LOADING' },
		empty: { icon: 'search', label: 'EMPTY' },
		disabled: { icon: 'close', label: 'DISABLED' },
		error: { icon: 'close', label: 'ERROR' }
	};
	if (!tags[type]) type = 'empty';
	var cls = 'sm-state-box is-' + type + (o.compact ? ' is-compact' : '') + (o.className ? (' ' + o.className) : '');
	var attrs = { 'class': cls };
	if (o.id) attrs.id = o.id;
	if (o.style) attrs.style = o.style;
	var children = [
		createEl('span', { 'class': 'sm-state-tag' }, [icons.svg(tags[type].icon, { class: 'obs-inline-icon' + (type === 'loading' ? ' obs-icon-spin' : '') }), tags[type].label])
	];
	if (o.title != null && o.title !== '')
		children.push(createEl('div', { 'class': 'sm-state-title' }, o.title));
	if (o.body != null && o.body !== '')
		children.push(createEl('div', { 'class': 'sm-state-body' }, o.body));
	if (hasRenderableActions(o.actions))
		children.push(createEl('div', { 'class': 'sm-state-actions' }, o.actions));
	return createEl('div', attrs, children);
}

var chartScaleSmoothCache = {};

function isReducedMotion() {
	try {
		return !!(typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
	} catch (e) {
		return false;
	}
}

function getVisibleChartSlice(allPts, chartCfg, animPhase) {
	var arr = Array.isArray(allPts) ? allPts : [];
	var cfg = normalizeChartCfg(chartCfg);
	var hasAnim = (animPhase != null && isFinite(Number(animPhase)) && arr.length >= 2);
	var phase = hasAnim ? Number(animPhase) : 1;
	var needCount = (hasAnim && arr.length > cfg.historyLen) ? (cfg.historyLen + 1) : Math.min(arr.length, cfg.historyLen);
	return {
		hasAnim: hasAnim,
		phase: phase,
		pts: needCount > 0 ? arr.slice(-needCount) : []
	};
}

function getChartPointX(plotW, ptsLen, historyLen, idx, hasAnim, phase) {
	var winSpan = Math.max(1, (Number(historyLen) || 60) - 1);
	var dx = plotW / winSpan;
	var anchor = hasAnim ? (ptsLen - 2 + phase) : (ptsLen - 1);
	return CHART_PAD_L + plotW - (anchor - idx) * dx;
}

function getChartIndexAtRel(rel, ptsLen, historyLen, hasAnim, phase) {
	var winSpan = Math.max(1, (Number(historyLen) || 60) - 1);
	var anchor = hasAnim ? (ptsLen - 2 + phase) : (ptsLen - 1);
	var clampedRel = Math.max(0, Math.min(1, rel));
	var rawIdx = Math.round(anchor - (1 - clampedRel) * winSpan);
	return Math.max(0, Math.min(ptsLen - 1, rawIdx));
}

var OUI_VENDORS = {
	/* Apple */
	'000393': 'Apple', '001CB3': 'Apple', '0023DF': 'Apple', '0025BC': 'Apple',
	'040CCE': 'Apple', '0C4DE9': 'Apple', '14109F': 'Apple', '1C36BB': 'Apple',
	'28CFDA': 'Apple', '34159E': 'Apple', '3C15C2': 'Apple', '403CFC': 'Apple',
	'4C57CA': 'Apple', '5C969D': 'Apple', '68A86D': 'Apple', '705681': 'Apple',
	'7CD1C3': 'Apple', '8863DF': 'Apple', '907240': 'Apple', 'A45E60': 'Apple',
	'ACBC32': 'Apple', 'B8E856': 'Apple', 'C82A14': 'Apple', 'D02598': 'Apple',
	'DC2B2A': 'Apple', 'E0F847': 'Apple', 'F01898': 'Apple', 'F45C89': 'Apple',
	/* Intel */
	'001B21': 'Intel', '001E67': 'Intel', '00216A': 'Intel', '0024D7': 'Intel',
	'185E0F': 'Intel', '340286': 'Intel', '40A3CC': 'Intel', '4851B7': 'Intel',
	'5C514F': 'Intel', '6805CA': 'Intel', '7C7A91': 'Intel', '8086F2': 'Intel',
	'8C8D28': 'Intel', 'A0369F': 'Intel', 'B49691': 'Intel', 'D43B04': 'Intel',
	'E4B318': 'Intel', 'F48C50': 'Intel',
	/* Realtek */
	'00E04C': 'Realtek', '0013EF': 'Realtek', '525400': 'QEMU/KVM', '74DA38': 'Edimax/Realtek',
	'801F02': 'Realtek', 'B06EBF': 'Realtek', 'D8EB97': 'Realtek',
	/* Synology & QNAP */
	'001132': 'Synology', '9009D0': 'Synology', '00089B': 'QNAP', '245EBE': 'QNAP',
	/* Xiaomi */
	'009EC8': 'Xiaomi', '0C1DAF': 'Xiaomi', '14F65A': 'Xiaomi', '286C07': 'Xiaomi',
	'34CE00': 'Xiaomi', '50642B': 'Xiaomi', '584498': 'Xiaomi', '640980': 'Xiaomi',
	'742344': 'Xiaomi', '7C1DD9': 'Xiaomi', '8CBEBE': 'Xiaomi', '9C99A0': 'Xiaomi',
	'B0E235': 'Xiaomi', 'C40BCB': 'Xiaomi', 'D4970B': 'Xiaomi', 'F8A45F': 'Xiaomi',
	/* Samsung */
	'0012FB': 'Samsung', '001632': 'Samsung', '002454': 'Samsung', '183A2D': 'Samsung',
	'244B81': 'Samsung', '3423BA': 'Samsung', '5001BB': 'Samsung', '5C0A5B': 'Samsung',
	'781FDB': 'Samsung', '8425DB': 'Samsung', '94350A': 'Samsung', 'A0821F': 'Samsung',
	'BC1485': 'Samsung', 'CC07AB': 'Samsung', 'E4121D': 'Samsung', 'F409D8': 'Samsung',
	/* Espressif (ESP8266/ESP32) */
	'18FE34': 'Espressif', '240AC4': 'Espressif', '2462AB': 'Espressif', '30AEA4': 'Espressif',
	'3C71BF': 'Espressif', '40F520': 'Espressif', '5CCF7F': 'Espressif', '7C9EBD': 'Espressif',
	'84CCA8': 'Espressif', '94B97E': 'Espressif', 'A4CF12': 'Espressif', 'B4E62D': 'Espressif',
	'C82B96': 'Espressif', 'DC4F22': 'Espressif', 'ECFABC': 'Espressif',
	/* TP-Link */
	'002719': 'TP-Link', '14CC20': 'TP-Link', '1C3BF3': 'TP-Link', '30B5C2': 'TP-Link',
	'50C7BF': 'TP-Link', '60E327': 'TP-Link', '74DA88': 'TP-Link', '98DAC4': 'TP-Link',
	'B04E26': 'TP-Link', 'C025E9': 'TP-Link', 'D807B6': 'TP-Link', 'EC086B': 'TP-Link',
	/* Ubiquiti */
	'00156D': 'Ubiquiti', '002722': 'Ubiquiti', '0418D6': 'Ubiquiti', '18E829': 'Ubiquiti',
	'245A4C': 'Ubiquiti', '44D9E7': 'Ubiquiti', '687251': 'Ubiquiti', '7483C2': 'Ubiquiti',
	'788A20': 'Ubiquiti', '802AA8': 'Ubiquiti', 'B4FBE4': 'Ubiquiti', 'DC9FDB': 'Ubiquiti',
	'E063DA': 'Ubiquiti', 'F09FC2': 'Ubiquiti', 'FC3497': 'Ubiquiti',
	/* MikroTik */
	'000C42': 'MikroTik', '18FD74': 'MikroTik', '2CC81B': 'MikroTik', '488F5A': 'MikroTik',
	'4C5E0C': 'MikroTik', '64D154': 'MikroTik', '6C3B6B': 'MikroTik', '744D28': 'MikroTik',
	'B869F4': 'MikroTik', 'C4AD34': 'MikroTik', 'CC2DE0': 'MikroTik', 'D4CA6D': 'MikroTik',
	'DC2C6E': 'MikroTik', 'E48D8C': 'MikroTik',
	/* Huawei */
	'001882': 'Huawei', '00259E': 'Huawei', '04BD70': 'Huawei', '14B968': 'Huawei',
	'286ED4': 'Huawei', '4846FB': 'Huawei', '5C7D5E': 'Huawei', '70723C': 'Huawei',
	'88CEFA': 'Huawei', 'AC853D': 'Huawei', 'D46AA8': 'Huawei', 'E8CD2D': 'Huawei',
	/* Sony */
	'00041F': 'Sony', '0013A9': 'Sony', '001D0D': 'Sony', '0024BE': 'Sony',
	'280DFC': 'Sony', '402BA1': 'Sony', '709E29': 'Sony', 'A8E3EE': 'Sony',
	'BC60A7': 'Sony', 'FC0FE6': 'Sony',
	/* LG */
	'001C62': 'LG', '001E75': 'LG', '10F96F': 'LG', '203DBD': 'LG',
	'344DF7': 'LG', '58A2B5': 'LG', '785DC8': 'LG', 'A816B2': 'LG',
	'CC2D83': 'LG', 'F80CF3': 'LG',
	/* Reolink & Hikvision */
	'EC71DB': 'Reolink', '001212': 'Hikvision', '1868CB': 'Hikvision', '2857BE': 'Hikvision',
	'4419B6': 'Hikvision', '4C1F86': 'Hikvision', '54C415': 'Hikvision', '8C1D96': 'Hikvision',
	'A41437': 'Hikvision', 'BCAD28': 'Hikvision', 'C056E3': 'Hikvision', 'E0CA94': 'Hikvision',
	/* Dell */
	'001422': 'Dell', '001AA0': 'Dell', '00219B': 'Dell', '14FEB5': 'Dell',
	'180373': 'Dell', '24B6FD': 'Dell', '3417EB': 'Dell', '549F35': 'Dell',
	'782BCB': 'Dell', 'B8AC6F': 'Dell', 'D4BED9': 'Dell', 'F8BC12': 'Dell',
	/* Lenovo */
	'0021CC': 'Lenovo', '08D40C': 'Lenovo', '28D244': 'Lenovo', '40F02F': 'Lenovo',
	'54EE75': 'Lenovo', '60D9C7': 'Lenovo', '8C1645': 'Lenovo', '98FA9B': 'Lenovo',
	'C85B76': 'Lenovo', 'E8B1FC': 'Lenovo',
	/* HP */
	'001CC4': 'HP', '00215A': 'HP', '10604B': 'HP', '2C4138': 'HP',
	'3CD92B': 'HP', '5CB901': 'HP', '70106F': 'HP', '9C8E99': 'HP',
	'B499BA': 'HP', 'D89D67': 'HP', 'EC9A74': 'HP',
	/* Gigabyte */
	'001A4D': 'Gigabyte', '1C1B0D': 'Gigabyte', '408D5C': 'Gigabyte', '50E549': 'Gigabyte',
	'74D435': 'Gigabyte', '902B34': 'Gigabyte', 'B42E99': 'Gigabyte', 'D85ED3': 'Gigabyte',
	'E0D55E': 'Gigabyte', 'FCAA14': 'Gigabyte',
	/* ASUSTeK */
	'0015F2': 'ASUSTeK', '001FC6': 'ASUSTeK', '049226': 'ASUSTeK', '10BF48': 'ASUSTeK',
	'1C872C': 'ASUSTeK', '2CFDA1': 'ASUSTeK', '38D547': 'ASUSTeK', '50465D': 'ASUSTeK',
	'6045CB': 'ASUSTeK', '74D02B': 'ASUSTeK', '90E6BA': 'ASUSTeK', 'AC220B': 'ASUSTeK',
	'BC5FF4': 'ASUSTeK', 'D850E6': 'ASUSTeK', 'F07959': 'ASUSTeK',
	/* Raspberry Pi */
	'B827EB': 'Raspberry Pi', 'DCA632': 'Raspberry Pi', 'E45F01': 'Raspberry Pi',
	'28CDC1': 'Raspberry Pi', 'D83ADD': 'Raspberry Pi', '2CCF67': 'Raspberry Pi',
	/* Google */
	'001A11': 'Google', '1C53F9': 'Google', '3C5AB4': 'Google', '546009': 'Google',
	'641666': 'Google Nest', '94EB2C': 'Google', 'A47733': 'Google', 'D86C63': 'Google',
	'F4F5D8': 'Google',
	/* Amazon */
	'0C47C9': 'Amazon', '18742E': 'Amazon', '34D270': 'Amazon', '44650D': 'Amazon',
	'50DCE7': 'Amazon', '6837E9': 'Amazon', '74C246': 'Amazon', '84D6D0': 'Amazon',
	'A002DC': 'Amazon', 'B47C9C': 'Amazon', 'F0272D': 'Amazon',
	/* Nintendo & Valve */
	'001AE9': 'Nintendo', '0022AA': 'Nintendo', '34AF2C': 'Nintendo', '58BDA3': 'Nintendo',
	'7CBB8A': 'Nintendo', '98B6E9': 'Nintendo', 'B8AE6E': 'Nintendo', 'E84ECE': 'Nintendo',
	'28A183': 'Valve', '7C4CA5': 'Valve', 'B82A72': 'Valve',
	/* Keenetic, Netgear, D-Link, Zyxel, Sonos, Philips, VMware */
	'50FF20': 'Keenetic', 'E8377A': 'Keenetic', '00146C': 'Netgear', 'A021B7': 'Netgear',
	'001CF0': 'D-Link', '1C7EE5': 'D-Link', '0019CB': 'Zyxel', '000E58': 'Sonos',
	'B8E937': 'Sonos', '001788': 'Philips Hue', 'ECB5FA': 'Philips Hue',
	'000C29': 'VMware', '005056': 'VMware', '080027': 'VirtualBox', '00155D': 'Hyper-V',
	'0003FF': 'Microsoft', '281878': 'Microsoft', '6045BD': 'Microsoft', '7C1E52': 'Microsoft',
	'C03FD5': 'OnePlus', '94652D': 'OnePlus'
};

function lookupMacVendor(mac) {
	if (!mac) return '';
	var hex = String(mac).replace(/[^0-9a-fA-F]/g, '').toUpperCase();
	if (hex.length < 6) return '';
	var oui = hex.slice(0, 6);
	if (Object.prototype.hasOwnProperty.call(OUI_VENDORS, oui))
		return OUI_VENDORS[oui];
	var firstOctet = parseInt(hex.slice(0, 2), 16);
	if (isFinite(firstOctet) && (firstOctet & 0x02) && !(firstOctet & 0x01))
		return 'Частный MAC';
	return '';
}

function buildChartHoverHtml(pt, chartCfg, singleLabel) {
	if (!pt) return '';
	var cfg = normalizeChartCfg(chartCfg);
	var meta = getMetricMeta(cfg);
	var raw = meta.extractRaw(pt);
	var tipHtml = '<div class="sm-mono" style="font-weight:700;">' + esc(pt.time || '') + '</div>';
	if (cfg.metric === 'system') {
		var loadTxt = (pt.load != null && isFinite(Number(pt.load))) ? Number(pt.load).toFixed(2) : String(pt.load != null ? pt.load : '—');
		tipHtml += '<div class="sm-mono" style="color:' + esc(meta.col1) + ';">CPU: ' + esc(meta.fmtVal(raw.v1)) + '</div>' +
			'<div class="sm-mono" style="color:' + esc(meta.col2) + ';">RAM: ' + esc(meta.fmtVal(raw.v2)) + '</div>' +
			'<div class="sm-mono sm-text-muted">Load: ' + esc(loadTxt) + '</div>';
	} else if (cfg.metric === 'conntrack') {
		var ctMax = Number(pt.conntrack_max) || 0;
		var ctPctTxt = ctMax > 0 ? (' (' + Math.round(((raw.v1 || 0) / ctMax) * 100) + '% из ' + ctMax + ')') : '';
		tipHtml += '<div class="sm-mono" style="color:' + esc(meta.col1) + ';">' + esc(singleLabel || 'Потоки') + ': ' + esc(meta.fmtVal(raw.v1) + ctPctTxt) + '</div>';
	} else if (cfg.metric === 'rtt') {
		tipHtml += '<div class="sm-mono" style="color:' + esc(meta.col1) + ';">Ping RTT: ' + esc(meta.fmtVal(raw.v1)) + '</div>';
	} else {
		tipHtml += '<div class="sm-mono" style="color:' + esc(meta.col1) + ';">' + esc(meta.lbl1) + ': ' + esc(meta.fmtVal(raw.v1)) + '</div>' +
			'<div class="sm-mono" style="color:' + esc(meta.col2) + ';">' + esc(meta.lbl2) + ': ' + esc(meta.fmtVal(raw.v2)) + '</div>' +
			'<div class="sm-mono sm-text-muted">' + esc(meta.lblSum) + ': ' + esc(meta.fmtVal((raw.v1 || 0) + (raw.v2 || 0))) + '</div>';
	}
	return tipHtml;
}

return baseclass.extend({
	resolveZashboardUrl: resolveZashboardUrl,
	fmtIsoDuration: fmtIsoDuration,
	esc: esc,
	notNull: notNull,
	isInactiveState: isInactiveState,
	fmtBytes: fmtBytes,
	fmtSpeed: fmtSpeed,
	fmtBitsSpeed: fmtBitsSpeed,
	middleTruncate: middleTruncate,
	fitMiddleText: fitMiddleText,
	isUnderlayConn: isUnderlayConn,
	isFakeIpAddr: isFakeIpAddr,
	formatConnIpInfo: formatConnIpInfo,
	ipMatchesSubnet: ipMatchesSubnet,
	getConnAttrMeta: getConnAttrMeta,
	getClientAttrQualityMeta: getClientAttrQualityMeta,
	getConnRowKey: getConnRowKey,
	getKillSafetyWarning: getKillSafetyWarning,
	SPEED_UNITS: SPEED_UNITS,
	kbpsToUnitStr: kbpsToUnitStr,
	unitToKbps: unitToKbps,
	fmtKbps: fmtKbps,
	RULE_TYPES: RULE_TYPES,
	DOMAIN_PRESETS: DOMAIN_PRESETS,
	PORT_PRESETS: PORT_PRESETS,
	fmtUptime: fmtUptime,
	fmtTimeClock: fmtTimeClock,
	fmtHandshakeAge: fmtHandshakeAge,
	fmtRtt: fmtRtt,
	fmtDeltaRate: fmtDeltaRate,
	KNOWN_DOH_IPS: KNOWN_DOH_IPS,
	isDoHDomain: isDoHDomain,
	isDoHOrDoTConn: isDoHOrDoTConn,
	isExtDns53Conn: isExtDns53Conn,
	isDnsBypassConn: isDnsBypassConn,
	localizeBand: localizeBand,
	findUplinkHealth: findUplinkHealth,
	findWifiAp: findWifiAp,
	isDsaConduitIface: isDsaConduitIface,
	bridgeHasSlaves: bridgeHasSlaves,
	getIfaceRole: getIfaceRole,
	isLanSideRole: isLanSideRole,
	ifaceHwErrDelta: ifaceHwErrDelta,
	ifaceHwErrSum: ifaceHwErrSum,
	resolveUplinkHealthMeta: resolveUplinkHealthMeta,
	isRouterSourceConn: isRouterSourceConn,
	isManagementConn: isManagementConn,
	isLocalEgressConn: isLocalEgressConn,
	computeUplinkShares: computeUplinkShares,
	getTouchDist: getTouchDist,
	protoColor: protoColor,
	hashColor: hashColor,
	DAYS_ORDER: DAYS_ORDER,
	formatDaysLabel: formatDaysLabel,
	IFACE_COLS: IFACE_COLS,
	defaultIfaceVisibleCols: defaultIfaceVisibleCols,
	parseIpv4Num: parseIpv4Num,
	natCompare: natCompare,
	MAX_CHART_HISTORY: MAX_CHART_HISTORY,
	CHART_PAD_L: CHART_PAD_L,
	CHART_PAD_R: CHART_PAD_R,
	CHART_PAD_T: CHART_PAD_T,
	CHART_PAD_B: CHART_PAD_B,
	fmtPps: fmtPps,
	fmtErrRate: fmtErrRate,
	fmtPctVal: fmtPctVal,
	fmtConntrackVal: fmtConntrackVal,
	fmtRttChartVal: fmtRttChartVal,
	normalizeChartCfg: normalizeChartCfg,
	getMetricMeta: getMetricMeta,
	computeEmaSeries: computeEmaSeries,
	calcSeriesStats: calcSeriesStats,
	calcLatencyStats: calcLatencyStats,
	computeMedianUplinkRtt: computeMedianUplinkRtt,
	isDarkTheme: isDarkTheme,
	colorWithAlpha: colorWithAlpha,
	invalidateThemeCache: invalidateThemeCache,
	getThemeCacheKey: getThemeCacheKey,
	getThemeTokens: getThemeTokens,
	getChartPalette: getChartPalette,
	renderCallout: renderCallout,
	renderEmptyState: renderEmptyState,
	chartScaleSmoothCache: chartScaleSmoothCache,
	isReducedMotion: isReducedMotion,
	getVisibleChartSlice: getVisibleChartSlice,
	getChartPointX: getChartPointX,
	getChartIndexAtRel: getChartIndexAtRel,
	buildChartHoverHtml: buildChartHoverHtml,
	lookupMacVendor: lookupMacVendor
});
