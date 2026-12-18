'use strict';
'require baseclass';
'require observatory.ui_kit as ui_kit';
'require ui';
'require observatory.truba_api as truba_api';
'require observatory.utils as utils';
'require observatory.icons as icons';

var DNS_PROTOCOLS = [
	{ id: 'doh', short: 'DoH', label: 'DoH / HTTPS', scheme: 'https' },
	{ id: 'h3', short: 'DoH3', label: 'DoH3 / HTTP/3', scheme: 'h3' },
	{ id: 'dot', short: 'DoT', label: 'DoT / TLS', scheme: 'tls' },
	{ id: 'doq', short: 'DoQ', label: 'DoQ / QUIC', scheme: 'quic' },
	{ id: 'tcp', short: 'TCP', label: 'TCP DNS', scheme: 'tcp' },
	{ id: 'udp', short: 'UDP', label: 'UDP DNS', scheme: 'udp' }
];

var DOH_NORMAL_SERVERS = [
	{ id: 'quad9', name: 'Quad9', host: 'dns.quad9.net/dns-query', url: 'https://dns.quad9.net/dns-query', bootstrap: '9.9.9.9' },
	{ id: 'cloudflare', name: 'Cloudflare', host: 'cloudflare-dns.com/dns-query', url: 'https://cloudflare-dns.com/dns-query', bootstrap: '1.1.1.1' },
	{ id: 'google', name: 'Google', host: 'dns.google/dns-query', url: 'https://dns.google/dns-query', bootstrap: '8.8.8.8' },
	{ id: 'adguard', name: 'AdGuard', host: 'dns.adguard-dns.com/dns-query', url: 'https://dns.adguard-dns.com/dns-query', bootstrap: '94.140.14.14' },
	{ id: 'mullvad', name: 'Mullvad', host: 'dns.mullvad.net/dns-query', url: 'https://dns.mullvad.net/dns-query', bootstrap: '194.242.2.2' },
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

var H3_NORMAL_SERVERS = [
	{ id: 'cloudflare_h3', name: 'Cloudflare', host: 'cloudflare-dns.com/dns-query', url: 'h3://cloudflare-dns.com/dns-query', bootstrap: '1.1.1.1' },
	{ id: 'google_h3', name: 'Google', host: 'dns.google/dns-query', url: 'h3://dns.google/dns-query', bootstrap: '8.8.8.8' },
	{ id: 'adguard_h3', name: 'AdGuard', host: 'dns.adguard-dns.com/dns-query', url: 'h3://dns.adguard-dns.com/dns-query', bootstrap: '94.140.14.14' },
	{ id: 'adguard_unfiltered_h3', name: 'AdGuard · Без фильтра', host: 'unfiltered.adguard-dns.com/dns-query', url: 'h3://unfiltered.adguard-dns.com/dns-query', bootstrap: '94.140.14.14' },
	{ id: 'quad9_h3', name: 'Quad9', host: 'dns.quad9.net/dns-query', url: 'h3://dns.quad9.net/dns-query', bootstrap: '9.9.9.9' },
	{ id: 'mullvad_h3', name: 'Mullvad', host: 'dns.mullvad.net/dns-query', url: 'h3://dns.mullvad.net/dns-query', bootstrap: '194.242.2.2' },
	{ id: 'nextdns_h3', name: 'NextDNS', host: 'dns.nextdns.io/dns-query', url: 'h3://dns.nextdns.io/dns-query', bootstrap: '45.90.28.0' },
	{ id: 'controld_h3', name: 'Control D', host: 'freedns.controld.com/p0', url: 'h3://freedns.controld.com/p0', bootstrap: '76.76.2.0' }
];

var DOT_NORMAL_SERVERS = [
	{ id: 'quad9', name: 'Quad9', host: 'dns.quad9.net:853', url: 'tls://dns.quad9.net', bootstrap: '9.9.9.9' },
	{ id: 'cloudflare', name: 'Cloudflare', host: '1.1.1.1:853', url: 'tls://1.1.1.1', bootstrap: '1.1.1.1' },
	{ id: 'google', name: 'Google', host: 'dns.google:853', url: 'tls://dns.google', bootstrap: '8.8.8.8' },
	{ id: 'adguard_dot', name: 'AdGuard', host: 'dns.adguard-dns.com:853', url: 'tls://dns.adguard-dns.com', bootstrap: '94.140.14.14' },
	{ id: 'mullvad_dot', name: 'Mullvad', host: 'dns.mullvad.net:853', url: 'tls://dns.mullvad.net', bootstrap: '194.242.2.2' },
	{ id: 'yandex', name: 'Яндекс', host: 'common.dot.dns.yandex.net:853', url: 'tls://common.dot.dns.yandex.net', bootstrap: '77.88.8.8' },
	{ id: 'yandex_safe', name: 'Яндекс · Защита от угроз', host: 'safe.dot.dns.yandex.net:853', url: 'tls://safe.dot.dns.yandex.net', bootstrap: '77.88.8.8' },
	{ id: 'yandex_family', name: 'Яндекс · Семейный фильтр', host: 'family.dot.dns.yandex.net:853', url: 'tls://family.dot.dns.yandex.net', bootstrap: '77.88.8.8' },
	{ id: 'controld', name: 'Control D', host: 'p0.freedns.controld.com:853', url: 'tls://p0.freedns.controld.com', bootstrap: '76.76.2.0' },
	{ id: 'dns4eu', name: 'DNS4EU', host: 'unfiltered.joindns4.eu:853', url: 'tls://unfiltered.joindns4.eu', bootstrap: '86.54.11.100' }
];

var DOQ_NORMAL_SERVERS = [
	{ id: 'adguard_doq', name: 'AdGuard', host: 'dns.adguard-dns.com:853', url: 'quic://dns.adguard-dns.com', bootstrap: '94.140.14.14' },
	{ id: 'adguard_unfiltered_doq', name: 'AdGuard · Без фильтра', host: 'unfiltered.adguard-dns.com:853', url: 'quic://unfiltered.adguard-dns.com', bootstrap: '94.140.14.14' },
	{ id: 'adguard_family_doq', name: 'AdGuard · Семейный', host: 'family.adguard-dns.com:853', url: 'quic://family.adguard-dns.com', bootstrap: '94.140.14.15' },
	{ id: 'nextdns_doq', name: 'NextDNS', host: 'dns.nextdns.io:853', url: 'quic://dns.nextdns.io', bootstrap: '45.90.28.0' },
	{ id: 'mullvad_doq', name: 'Mullvad', host: 'dns.mullvad.net:853', url: 'quic://dns.mullvad.net', bootstrap: '194.242.2.2' },
	{ id: 'controld_doq', name: 'Control D', host: 'p0.freedns.controld.com:853', url: 'quic://p0.freedns.controld.com', bootstrap: '76.76.2.0' },
	{ id: 'dns4eu_doq', name: 'DNS4EU', host: 'unfiltered.joindns4.eu:853', url: 'quic://unfiltered.joindns4.eu', bootstrap: '86.54.11.100' }
];

var TCP_NORMAL_SERVERS = [
	{ id: 'cloudflare_tcp', name: 'Cloudflare', host: '1.1.1.1:53', url: 'tcp://1.1.1.1', bootstrap: '1.1.1.1' },
	{ id: 'google_tcp', name: 'Google', host: '8.8.8.8:53', url: 'tcp://8.8.8.8', bootstrap: '8.8.8.8' },
	{ id: 'quad9_tcp', name: 'Quad9', host: '9.9.9.9:53', url: 'tcp://9.9.9.9', bootstrap: '9.9.9.9' },
	{ id: 'adguard_tcp', name: 'AdGuard', host: '94.140.14.14:53', url: 'tcp://94.140.14.14', bootstrap: '94.140.14.14' },
	{ id: 'yandex_tcp', name: 'Яндекс', host: '77.88.8.8:53', url: 'tcp://77.88.8.8', bootstrap: '77.88.8.8' },
	{ id: 'controld_tcp', name: 'Control D', host: '76.76.2.0:53', url: 'tcp://76.76.2.0', bootstrap: '76.76.2.0' },
	{ id: 'dns4eu_tcp', name: 'DNS4EU', host: '86.54.11.100:53', url: 'tcp://86.54.11.100', bootstrap: '86.54.11.100' }
];

var UDP_NORMAL_SERVERS = [
	{ id: 'quad9', name: 'Quad9', host: '9.9.9.9', url: 'udp://9.9.9.9', bootstrap: '9.9.9.9' },
	{ id: 'cloudflare', name: 'Cloudflare', host: '1.1.1.1', url: 'udp://1.1.1.1', bootstrap: '1.1.1.1' },
	{ id: 'google', name: 'Google', host: '8.8.8.8', url: 'udp://8.8.8.8', bootstrap: '8.8.8.8' },
	{ id: 'adguard_udp', name: 'AdGuard', host: '94.140.14.14', url: 'udp://94.140.14.14', bootstrap: '94.140.14.14' },
	{ id: 'yandex', name: 'Яндекс', host: '77.88.8.8', url: 'udp://77.88.8.8', bootstrap: '77.88.8.8' },
	{ id: 'yandex_safe', name: 'Яндекс · Защита от угроз', host: '77.88.8.88', url: 'udp://77.88.8.88', bootstrap: '77.88.8.8' },
	{ id: 'yandex_family', name: 'Яндекс · Семейный фильтр', host: '77.88.8.7', url: 'udp://77.88.8.7', bootstrap: '77.88.8.8' },
	{ id: 'dns4eu', name: 'DNS4EU', host: '86.54.11.100', url: 'udp://86.54.11.100', bootstrap: '86.54.11.100' }
];

var FALLBACK_PRESETS = [
	{ label: 'Cloudflare DoT', url: 'tls://1.1.1.1' },
	{ label: 'Google DoH', url: 'https://dns.google/dns-query' },
	{ label: 'Quad9 DoH', url: 'https://dns.quad9.net/dns-query' },
	{ label: '8.8.8.8 UDP', url: 'udp://8.8.8.8' }
];

var FAKEIP_PRESETS = ['198.18.0.0/15', '198.20.0.0/15', '198.22.0.0/15'];

var CACHE_CAPACITY_OPTIONS = [
	{ value: '0', label: 'Авто (по умолчанию)' },
	{ value: '4096', label: '4 096 записей' },
	{ value: '8192', label: '8 192 записи' },
	{ value: '16384', label: '16 384 записи' },
	{ value: '32768', label: '32 768 записей' }
];

var DNS_LOCAL_MODES = [
	{ id: 'auto', label: 'Авто' },
	{ id: 'dhcp', label: 'DHCP WAN', minVer: '1.12+' },
	{ id: 'local', label: 'Системный local' },
	{ id: 'custom', label: 'Свой сервер' }
];

var DNS_STRATEGIES = [
	{ id: 'auto', label: 'Авто' },
	{ id: 'prefer_ipv4', label: 'Предпочитать IPv4' },
	{ id: 'prefer_ipv6', label: 'Предпочитать IPv6' },
	{ id: 'ipv4_only', label: 'Только IPv4' },
	{ id: 'ipv6_only', label: 'Только IPv6' }
];

var DNS_REJECT_METHODS = [
	{ id: 'nxdomain', label: 'NXDOMAIN' },
	{ id: 'noerror', label: 'Пустой ответ (NOERROR)' },
	{ id: 'refused', label: 'REFUSED' },
	{ id: 'drop', label: 'Тихий сброс (DROP)' }
];

var DNS_ADBLOCK_PRESETS = [
	{ id: 'ads_block', label: 'AdBlock (RunetFreedom)' },
	{ id: 'rf_win_spy', label: 'Телеметрия Windows (Win-Spy)' },
	{ id: 'sagernet_geosite_ads', label: 'SagerNet Ads' },
	{ id: 'metacubex_geosite_ads', label: 'MetaCubeX Ads' }
];

var DNS_REWRITE_TTL_CHIPS = [0, 60, 300, 600, 3600];
var DNS_TIMEOUT_CHIPS = [0, 3, 5, 10, 15];
var DNS_OPTIMISTIC_TIMEOUT_CHIPS = ['1h', '12h', '24h', '3d'];
var DNS_LOOKUP_QTYPES = ['A', 'AAAA', 'HTTPS', 'CNAME', 'TXT', 'MX'];
var DNS_LOOKUP_TARGETS = [
	{ id: 'singbox', label: 'sing-box (ядро)' },
	{ id: 'dnsmasq', label: 'dnsmasq (роутер)' },
	{ id: 'direct', label: 'Direct (внешний)' }
];

function parseEngineVersion(ver) {
	var raw = String(ver || '').trim();
	if (!raw) {
		return { raw: '', major: 0, minor: 0, v12: false, v14: false, known: false };
	}
	var m = raw.match(/(\d+)\.(\d+)/);
	if (!m) {
		return { raw: raw, major: 0, minor: 0, v12: false, v14: false, known: false };
	}
	var major = parseInt(m[1], 10) || 0;
	var minor = parseInt(m[2], 10) || 0;
	var v12 = (major > 1) || (major === 1 && minor >= 12);
	var v14 = (major > 1) || (major === 1 && minor >= 14);
	return { raw: raw, major: major, minor: minor, v12: v12, v14: v14, known: true };
}

function isValidDuration(val) {
	var s = String(val || '').trim();
	if (!/^\d+(s|m|h|d)$/.test(s)) return false;
	var n = parseInt(s.slice(0, -1), 10);
	return n >= 1 && n <= 9999;
}

function normalizeDuration(val, fallback) {
	var s = String(val || '').trim();
	if (!s) return fallback;
	if (!isValidDuration(s)) return null;
	var unit = s.slice(-1);
	var n = parseInt(s.slice(0, -1), 10);
	return String(n) + unit;
}

function getAdblockCatalogItems(state, selectedIds) {
	var out = [];
	var byId = {};
	function addItem(id, label, desc) {
		var key = String(id || '').trim();
		if (!key) return;
		if (byId[key]) return;
		var obj = { id: key, label: label || key, desc: desc || '' };
		byId[key] = obj;
		out.push(obj);
	}
	for (var i = 0; i < DNS_ADBLOCK_PRESETS.length; i++) {
		addItem(DNS_ADBLOCK_PRESETS[i].id, DNS_ADBLOCK_PRESETS[i].label, '');
	}
	var cat = (state && state.trubaCatalog) || {};
	var items = Array.isArray(cat.items) ? cat.items : (Array.isArray(cat.rulesets) ? cat.rulesets : []);
	for (var j = 0; j < items.length; j++) {
		var it = items[j];
		if (!it || !it.id) continue;
		var idLow = String(it.id).toLowerCase();
		var isIpOnly = /(_ip_block$|_ip$|geoip|spamhaus|botnet_attackers)/.test(idLow) || it.category === 'geoip';
		if (isIpOnly) continue;
		var isAdblock = it.default_action === 'reject' ||
			/(ads|adblock|win_spy|telemetry|phishing|gambling)/.test(idLow);
		if (isAdblock) {
			var shortTitle = String(it.title || it.id).split(' — ')[0];
			addItem(it.id, shortTitle, it.desc || '');
		}
	}
	var sel = Array.isArray(selectedIds) ? selectedIds : [];
	for (var k = 0; k < sel.length; k++) {
		addItem(sel[k], sel[k], '');
	}
	return out;
}

function isFlagOn(v, defVal) {
	if (v === undefined || v === null || v === '') return !!defVal;
	return !(v === false || v === 0 || v === '0' || v === 'false' || v === 'off');
}

function asArray(v) {
	if (Array.isArray(v)) return v.map(function(x) { return String(x || '').trim(); }).filter(Boolean);
	if (v == null || v === '') return [];
	return String(v).split(/[\n,;]+/).map(function(x) { return x.trim(); }).filter(Boolean);
}

function isValidIpv4(ip) {
	var s = String(ip || '').trim();
	var parts = s.split('.');
	if (parts.length !== 4) return false;
	for (var i = 0; i < 4; i++) {
		if (!/^\d{1,3}$/.test(parts[i])) return false;
		var n = Number(parts[i]);
		if (n < 0 || n > 255) return false;
	}
	return true;
}

function isValidIpv6(ip) {
	var s = String(ip || '').trim();
	if (!s || s.indexOf(':') < 0 || s.indexOf(':::') >= 0) return false;
	var halves = s.split('::');
	if (halves.length > 2) return false;
	var groups = 0;
	for (var h = 0; h < halves.length; h++) {
		if (halves[h] === '') continue;
		var segs = halves[h].split(':');
		for (var i = 0; i < segs.length; i++) {
			if (i === segs.length - 1 && h === halves.length - 1 && segs[i].indexOf('.') >= 0) {
				if (!isValidIpv4(segs[i])) return false;
				groups += 2;
			} else {
				if (!/^[0-9a-fA-F]{1,4}$/.test(segs[i])) return false;
				groups += 1;
			}
		}
	}
	return halves.length === 2 ? groups <= 7 : groups === 8;
}

function isValidIp(ip) {
	return isValidIpv4(ip) || isValidIpv6(ip);
}

function isValidIpv4Cidr(cidr) {
	var s = String(cidr || '').trim();
	var idx = s.indexOf('/');
	if (idx <= 0) return false;
	var ip = s.slice(0, idx);
	var pfx = s.slice(idx + 1);
	if (!isValidIpv4(ip) || !/^\d{1,2}$/.test(pfx)) return false;
	var n = Number(pfx);
	return n >= 0 && n <= 32;
}

function isValidIpv6Cidr(cidr) {
	var s = String(cidr || '').trim();
	var idx = s.indexOf('/');
	if (idx <= 0) return false;
	var ip = s.slice(0, idx);
	var pfx = s.slice(idx + 1);
	if (!isValidIpv6(ip) || !/^\d{1,3}$/.test(pfx)) return false;
	var n = Number(pfx);
	return n >= 0 && n <= 128;
}

function isValidCidrOrIp(val) {
	var s = String(val || '').trim();
	return isValidIp(s) || isValidIpv4Cidr(s) || isValidIpv6Cidr(s);
}

function isValidHostname(host) {
	var s = String(host || '').trim();
	if (!s || s.length > 253) return false;
	return /^[a-zA-Z0-9](?:[a-zA-Z0-9_-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9_-]{0,61}[a-zA-Z0-9])?)*$/.test(s);
}

function normalizeProtoId(raw) {
	var p = String(raw || 'doh').trim().toLowerCase();
	if (p === 'https' || p === 'http') return 'doh';
	if (p === 'tls') return 'dot';
	if (p === 'quic') return 'doq';
	if (p === 'doh' || p === 'h3' || p === 'dot' || p === 'doq' || p === 'tcp' || p === 'udp') return p;
	return 'doh';
}

function getProtoMeta(proto) {
	var id = normalizeProtoId(proto);
	for (var i = 0; i < DNS_PROTOCOLS.length; i++) {
		if (DNS_PROTOCOLS[i].id === id) return DNS_PROTOCOLS[i];
	}
	return DNS_PROTOCOLS[0];
}

function normalizeServerUrl(raw, proto) {
	var s = String(raw || '').trim();
	if (!s) return '';
	var p = normalizeProtoId(proto);
	if (p === 'doh') {
		if (/^https?:\/\//i.test(s)) return s;
		var strippedDoh = s.replace(/^[a-z0-9]+:\/\//i, '');
		if (strippedDoh.indexOf('/') >= 0) return 'https://' + strippedDoh.replace(/^\/+/, '');
		return 'https://' + strippedDoh + '/dns-query';
	}
	if (p === 'h3') {
		if (/^h3:\/\//i.test(s)) {
			var restH3 = s.slice(5);
			if (restH3.indexOf('/') < 0) return s + '/dns-query';
			return s;
		}
		var strippedH3 = s.replace(/^[a-z0-9]+:\/\//i, '');
		if (strippedH3.indexOf('/') >= 0) return 'h3://' + strippedH3.replace(/^\/+/, '');
		return 'h3://' + strippedH3 + '/dns-query';
	}
	var bare = s.replace(/^[a-z0-9]+:\/\//i, '').replace(/\/.*$/, '');
	if (!bare) return '';
	if (isValidIpv6(bare)) bare = '[' + bare + ']';
	if (p === 'dot') return 'tls://' + bare;
	if (p === 'doq') return 'quic://' + bare;
	if (p === 'tcp') return 'tcp://' + bare;
	return 'udp://' + bare;
}

function normalizeFallbackUrl(raw, defaultProto) {
	var s = String(raw || '').trim();
	if (!s) return '';
	if (/^(https?|h3|tls|quic|tcp|udp):\/\//i.test(s)) {
		if (/^h3:\/\//i.test(s) && s.slice(5).indexOf('/') < 0)
			return s + '/dns-query';
		return s;
	}
	if (isValidIp(s)) {
		return 'udp://' + (isValidIpv6(s) ? ('[' + s + ']') : s);
	}
	return normalizeServerUrl(s, defaultProto || 'doh');
}

function validateServerUrl(url, expectedProto) {
	var s = String(url || '').trim();
	var m = s.match(/^([a-z0-9]+):\/\/(\[[0-9a-fA-F:]+\]|[^\/:\s]+)(?::(\d{1,5}))?(\/[^\s]*)?$/i);
	if (!m) return { ok: false, error: 'Некорректный формат адреса DNS-сервера: ' + s };
	var scheme = m[1].toLowerCase();
	var host = m[2];
	var port = m[3] ? Number(m[3]) : null;
	var path = m[4] || '';

	var allowedSchemes = { https: true, http: true, h3: true, tls: true, quic: true, tcp: true, udp: true };
	if (!allowedSchemes[scheme])
		return { ok: false, error: 'Неподдерживаемая схема DNS: ' + scheme + '://' };

	if (expectedProto) {
		var p = normalizeProtoId(expectedProto);
		var schemeOk = (p === 'doh' && (scheme === 'https' || scheme === 'http')) ||
			(p === 'h3' && scheme === 'h3') ||
			(p === 'dot' && scheme === 'tls') ||
			(p === 'doq' && scheme === 'quic') ||
			(p === 'tcp' && scheme === 'tcp') ||
			(p === 'udp' && scheme === 'udp');
		if (!schemeOk)
			return { ok: false, error: 'Схема ' + scheme + ':// не соответствует протоколу ' + getProtoMeta(p).label };
	}

	var hostOk = false;
	if (host.charAt(0) === '[' && host.charAt(host.length - 1) === ']') {
		hostOk = isValidIpv6(host.slice(1, -1));
	} else {
		hostOk = isValidIpv4(host) || isValidHostname(host);
	}
	if (!hostOk)
		return { ok: false, error: 'Некорректный хост или IP в адресе DNS: ' + host };

	if (port !== null && (isNaN(port) || port < 1 || port > 65535))
		return { ok: false, error: 'Некорректный порт DNS: ' + m[3] };

	if ((scheme === 'tls' || scheme === 'quic' || scheme === 'tcp' || scheme === 'udp') && path !== '')
		return { ok: false, error: 'Для ' + scheme + ':// путь не используется' };

	return { ok: true };
}

function getCatalogForProto(proto) {
	var p = normalizeProtoId(proto);
	if (p === 'h3') return { normal: H3_NORMAL_SERVERS, geo: [] };
	if (p === 'dot') return { normal: DOT_NORMAL_SERVERS, geo: [] };
	if (p === 'doq') return { normal: DOQ_NORMAL_SERVERS, geo: [] };
	if (p === 'tcp') return { normal: TCP_NORMAL_SERVERS, geo: [] };
	if (p === 'udp') return { normal: UDP_NORMAL_SERVERS, geo: [] };
	return { normal: DOH_NORMAL_SERVERS, geo: DOH_GEO_SERVERS };
}

function pickDefaultServerForProto(proto) {
	var cat = getCatalogForProto(proto);
	for (var i = 0; i < cat.normal.length; i++) {
		if (cat.normal[i].name === 'Cloudflare') return cat.normal[i].url;
	}
	return cat.normal.length ? cat.normal[0].url : 'https://cloudflare-dns.com/dns-query';
}

function findServerMeta(url) {
	var u = String(url || '').trim().toLowerCase();
	var all = DOH_NORMAL_SERVERS.concat(
		DOH_GEO_SERVERS,
		H3_NORMAL_SERVERS,
		DOT_NORMAL_SERVERS,
		DOQ_NORMAL_SERVERS,
		TCP_NORMAL_SERVERS,
		UDP_NORMAL_SERVERS
	);
	for (var i = 0; i < all.length; i++) {
		if (all[i].url.toLowerCase() === u) return all[i];
	}
	var clean = String(url || '').replace(/^[a-z0-9]+:\/\//i, '').split('/')[0];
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

function parseDomainLines(text) {
	var raw = String(text || '').split(/[\r\n,;]+/);
	var out = [];
	var seen = {};
	for (var i = 0; i < raw.length; i++) {
		var line = raw[i].trim();
		if (!line || line.charAt(0) === '#' || line.slice(0, 2) === '//') continue;
		line = line.replace(/\s+#.*$/, '').trim();
		if (!line) continue;
		if (!/^(?:full|keyword|domain|regexp):/i.test(line)) {
			line = line.replace(/^\*\./, '').replace(/^\.+/, '').replace(/\.+$/, '').toLowerCase();
		}
		if (line && !seen[line]) {
			seen[line] = true;
			out.push(line);
		}
	}
	return out;
}

function parseCustomHosts(rawVal) {
	var list = asArray(rawVal);
	var out = [];
	var seen = {};
	for (var i = 0; i < list.length; i++) {
		var item = String(list[i] || '').trim();
		if (!item || item.charAt(0) === '#') continue;
		var dom = '';
		var ip = '';
		var eq = item.indexOf('=');
		if (eq > 0) {
			dom = item.slice(0, eq).trim().toLowerCase();
			ip = item.slice(eq + 1).trim();
		} else {
			var sp = item.split(/\s+/);
			if (sp.length >= 2) {
				dom = sp[0].trim().toLowerCase();
				ip = sp[1].trim();
			}
		}
		if (dom && ip) {
			var key = dom + '=' + ip;
			if (!seen[key]) {
				seen[key] = true;
				out.push({ domain: dom, ip: ip });
			}
		}
	}
	return out;
}

function formatApplyStep(raw) {
	var s = String(raw || '').trim();
	if (!s) return '';
	var low = s.toLowerCase();
	if (low === 'queued' || low === 'starting' || low === 'init') return 'Запуск применения...';
	if (low === 'compile' || low === 'compiling') return 'Компиляция конфига...';
	if (low === 'check' || low === 'checking' || low === 'validate' || low === 'validating') return 'Проверка конфига...';
	if (low === 'rulesets' || low === 'prepare' || low === 'preparing') return 'Подготовка списков...';
	if (low === 'nft' || low === 'nftables' || low === 'firewall') return 'Применение правил nftables...';
	if (low === 'dns' || low === 'dnsmasq') return 'Обновление DNS...';
	if (low === 'apply' || low === 'applying' || low === 'restart' || low === 'reloading') return 'Применение настроек...';
	if (low === 'done' || low === 'finished') return 'Готово';
	return s;
}

function isMissingJobMethodErr(err) {
	var msg = String((err && err.message) || err || '').toLowerCase();
	return msg.indexOf('method not found') >= 0 || msg.indexOf('not found') >= 0 ||
		msg.indexOf('-32601') >= 0 || msg.indexOf('invalid_job_op') >= 0 ||
		msg.indexOf('startjob_failed') >= 0 || msg.indexOf('access denied') >= 0;
}

function makeSwitch(checked, onChange, ariaLabel, disabled) {
	return ui_kit.makeSwitch({ checked: checked, onChange: onChange, label: ariaLabel, disabled: disabled });
}

function initDraftFromConfig(ctx) {
	var cfg = (ctx.state && ctx.state.trubaConfig) || {};
	var g = cfg.global || {};
	var seq = Number(ctx.state && ctx.state.trubaConfigSeq) || 0;
	if (ctx.state.proxyDnsDraft && ctx.state.proxyDnsDraftSeq === seq)
		return ctx.state.proxyDnsDraft;

	var proto = normalizeProtoId(g.dns_protocol || 'doh');
	var servers = asArray(g.dns_servers);
	if (!servers.length && g.remote_dns)
		servers = [g.remote_dns];
	if (!servers.length)
		servers = [pickDefaultServerForProto(proto)];

	var fakeRange = g.fakeip_range || '198.18.0.0/15';
	var fakeV6 = (g.dns_fakeip_v6 != null && String(g.dns_fakeip_v6).trim() !== '')
		? String(g.dns_fakeip_v6).trim()
		: 'fc00::/18';
	var ecsVal = String(g.dns_client_subnet || g.dns_ecs || '').trim();
	var capRaw = (g.dns_cache_capacity != null && g.dns_cache_capacity !== '')
		? String(parseInt(g.dns_cache_capacity, 10) || 0)
		: '0';

	var localMode = String(g.dns_local_mode || 'auto').trim().toLowerCase();
	if (localMode !== 'auto' && localMode !== 'dhcp' && localMode !== 'local' && localMode !== 'custom')
		localMode = 'auto';
	var localDnsVal = String(g.local_dns || '').trim();
	if (localDnsVal === 'auto') localDnsVal = '';

	var dnsStrategy = String(g.dns_strategy || 'auto').trim().toLowerCase();
	if (['auto', 'prefer_ipv4', 'prefer_ipv6', 'ipv4_only', 'ipv6_only'].indexOf(dnsStrategy) < 0)
		dnsStrategy = 'auto';

	var rejectMethod = String(g.dns_reject_method || 'nxdomain').trim().toLowerCase();
	if (['nxdomain', 'noerror', 'refused', 'drop'].indexOf(rejectMethod) < 0)
		rejectMethod = 'nxdomain';

	var rewriteTtl = (g.dns_rewrite_ttl != null && g.dns_rewrite_ttl !== '')
		? (parseInt(g.dns_rewrite_ttl, 10) || 0)
		: 0;
	var dnsTimeout = (g.dns_timeout != null && g.dns_timeout !== '')
		? (parseInt(g.dns_timeout, 10) || 0)
		: 0;

	var draft = {
		dns_protocol: proto,
		dns_servers: servers.slice(),
		dns_fallback_server: String(g.dns_fallback_server || '').trim(),
		dns_list_strategy: g.dns_list_strategy || 'parallel',
		dns_bootstrap_mode: g.dns_bootstrap_mode || 'auto',
		dns_bootstrap_list: asArray(g.dns_bootstrap_list).length ? asArray(g.dns_bootstrap_list) : [g.bootstrap_dns || '1.1.1.1'],
		dns_local_mode: localMode,
		local_dns: localDnsVal,
		dns_strategy: dnsStrategy,
		dns_via_vpn: isFlagOn(g.dns_via_vpn, false),
		dns_via_vpn_outbound: String(g.dns_via_vpn_outbound || ''),
		dns_ru_mode: g.dns_ru_mode || (isFlagOn(g.exclude_ru_default, true) ? 'isp' : 'proxy'),
		dns_hijack: isFlagOn(g.dns_hijack, true),
		block_doh: isFlagOn(g.block_doh, true),
		dns_block_https_rr: isFlagOn(g.dns_block_https_rr, false),
		dns_block_aaaa: isFlagOn(g.dns_block_aaaa, false),
		dns_reject_method: rejectMethod,
		dns_block_rulesets: asArray(g.dns_block_rulesets),
		dns_block_domains: asArray(g.dns_block_domains).join('\n'),
		dns_independent_cache: isFlagOn(g.dns_independent_cache, true),
		dns_reverse_mapping: isFlagOn(g.dns_reverse_mapping, true),
		dns_disable_cache: isFlagOn(g.dns_disable_cache, false),
		dns_disable_expire: isFlagOn(g.dns_disable_expire, false),
		dns_cache_capacity: capRaw,
		dns_ttl: g.dns_ttl != null && g.dns_ttl !== '' ? Number(g.dns_ttl) : 60,
		dns_rewrite_ttl: rewriteTtl,
		dns_optimistic_cache: isFlagOn(g.dns_optimistic_cache, false),
		dns_optimistic_timeout: String(g.dns_optimistic_timeout || '3d').trim() || '3d',
		dns_timeout: dnsTimeout,
		dns_store_rdrc: isFlagOn(g.dns_store_rdrc, false),
		dns_rdrc_timeout: String(g.dns_rdrc_timeout || '7d').trim() || '7d',
		dns_client_subnet: ecsVal,
		dns_ecs_auto: isFlagOn(g.dns_ecs_auto, false),
		dns_zone_forwards: asArray(g.dns_zone_forwards).join('\n'),
		dns_force_proxy_domains: asArray(g.dns_force_proxy_domains).join('\n'),
		dns_force_direct_domains: asArray(g.dns_force_direct_domains).join('\n'),
		dns_fakeip_exclude_domains: asArray(g.dns_fakeip_exclude_domains).join('\n'),
		dns_custom_hosts: parseCustomHosts(g.dns_custom_hosts),
		new_host_domain: '',
		new_host_ip: '',
		dns_mode: g.dns_mode || 'fakeip',
		fakeip_range: fakeRange,
		fakeip_custom: FAKEIP_PRESETS.indexOf(fakeRange) < 0,
		dns_fakeip_v6: fakeV6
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
	var engineOpen = !!state.proxyDnsEngineOpen;
	var rulesOpen = !!state.proxyDnsRulesOpen;
	var adblockOpen = !!state.proxyDnsAdblockOpen;
	var toolsOpen = (state.proxyDnsToolsOpen !== undefined) ? !!state.proxyDnsToolsOpen : true;
	var ispDns = Array.isArray(cfg.isp_dns) ? cfg.isp_dns : [];
	var engineVerRaw = state.trubaStatus && state.trubaStatus.engine && state.trubaStatus.engine.version;
	var engVer = parseEngineVersion(engineVerRaw);

	if (!state.trubaCatalog && !state.trubaCatalogLoading && !state.proxyDnsCatalogLoading) {
		if (typeof truba_api.getRulesetCatalog === 'function') {
			state.proxyDnsCatalogLoading = true;
			truba_api.getRulesetCatalog().then(function(res) {
				state.proxyDnsCatalogLoading = false;
				if (res && typeof res === 'object') {
					state.trubaCatalog = res;
					if (ctx.root && ctx.root.isConnected) rerender();
				}
			}).catch(function() {
				state.proxyDnsCatalogLoading = false;
			});
		} else if (typeof h.fetchTrubaCatalog === 'function') {
			h.fetchTrubaCatalog(false);
		}
	}

	function makeVersionBadge(minLabel, supported) {
		var cls = !engVer.known ? 'muted' : (supported ? 'direct' : 'warn');
		var tip = !engVer.known
			? ('Требуется sing-box ' + minLabel)
			: (supported
				? ('Поддерживается sing-box ' + engVer.raw)
				: ('Требуется sing-box ' + minLabel + ' (установлен ' + engVer.raw + ')'));
		return E('span', {
			'class': 'xui-tag ' + cls,
			'style': 'font-size:10px;padding:1px 6px;vertical-align:middle;',
			'title': tip
		}, minLabel);
	}

	function makeWarnBox(text) {
		return E('div', { 'class': 'xui-alert warn', 'style': 'padding:8px 10px;font-size:var(--xui-text-xs);' }, [
			icons.svg('alert', { size: 14, class: 'obs-inline-icon' }),
			E('div', {}, text)
		]);
	}

	function rerender() {
		if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
	}

	var BUSY_BTN_BG = 'color-mix(in srgb, var(--obs-amber, #f59e0b) 28%, var(--obs-bg2))';
	var BUSY_BTN_COLOR = 'var(--obs-amber, #f59e0b)';
	var BUSY_BTN_STYLE = 'background:' + BUSY_BTN_BG + ';border-color:' + BUSY_BTN_COLOR + ';color:' + BUSY_BTN_COLOR + ';';

	function syncDnsSaveButtonsInPlace(busy, andApply) {
		if (!ctx.root || !ctx.root.isConnected) return;
		var saveBtn = ctx.root.querySelector('[data-dns-save-btn="1"]');
		var applyBtn = ctx.root.querySelector('[data-dns-apply-btn="1"]');
		var statusEl = ctx.root.querySelector('[data-dns-apply-status="1"]');
		if (saveBtn) {
			saveBtn.disabled = !!busy;
			if (busy && !andApply) {
				saveBtn.setAttribute('aria-busy', 'true');
				if (saveBtn.classList) saveBtn.classList.add('is-busy');
				saveBtn.style.background = BUSY_BTN_BG;
				saveBtn.style.borderColor = BUSY_BTN_COLOR;
				saveBtn.style.color = BUSY_BTN_COLOR;
			} else {
				saveBtn.removeAttribute('aria-busy');
				if (saveBtn.classList) saveBtn.classList.remove('is-busy');
				saveBtn.style.background = '';
				saveBtn.style.borderColor = '';
				saveBtn.style.color = '';
			}
		}
		if (applyBtn) {
			applyBtn.disabled = !!busy;
			if (busy && andApply) {
				applyBtn.setAttribute('aria-busy', 'true');
				if (applyBtn.classList) applyBtn.classList.add('is-busy');
				applyBtn.style.background = BUSY_BTN_BG;
				applyBtn.style.borderColor = BUSY_BTN_COLOR;
				applyBtn.style.color = BUSY_BTN_COLOR;
			} else {
				applyBtn.removeAttribute('aria-busy');
				if (applyBtn.classList) applyBtn.classList.remove('is-busy');
				applyBtn.style.background = '';
				applyBtn.style.borderColor = '';
				applyBtn.style.color = '';
			}
		}
		if (statusEl) {
			if (busy && state.proxyDnsApplyStep) {
				statusEl.textContent = state.proxyDnsApplyStep;
				statusEl.style.display = 'inline-flex';
			} else {
				statusEl.textContent = '';
				statusEl.style.display = 'none';
			}
		}
	}

	function setApplyProgress(text) {
		var label = formatApplyStep(text);
		if (!label) return;
		state.proxyDnsApplyStep = label;
		if (!ctx.root || !ctx.root.isConnected) return;
		var statusEl = ctx.root.querySelector('[data-dns-apply-status="1"]');
		if (statusEl) {
			statusEl.textContent = label;
			statusEl.style.display = 'inline-flex';
		}
	}

	function runApplyWithProgress(onStep) {
		var emit = function(st) {
			if (typeof onStep !== 'function') return;
			if (typeof st === 'string') {
				onStep(st);
				return;
			}
			if (st && typeof st === 'object') {
				var msg = st.step || st.message || st.status || '';
				if (msg) onStep(String(msg));
			}
		};

		if (typeof h.runProxyAction === 'function') {
			return Promise.resolve(h.runProxyAction('apply', { onProgress: emit }));
		}
		if (typeof truba_api.runTrackedAction === 'function') {
			return Promise.resolve(truba_api.runTrackedAction('apply', { onProgress: emit }));
		}
		if (typeof truba_api.startJob === 'function' && typeof truba_api.getJobStatus === 'function') {
			var pollIntervalMs = 600;
			var maxWaitMs = 240000;
			var startedAt = Date.now();
			return truba_api.startJob('apply', {}).then(function(startRes) {
				if (!startRes || startRes.ok !== true || !startRes.job_id) {
					var errCode = (startRes && startRes.error) ? String(startRes.error) : 'startJob_failed';
					if (errCode === 'invalid_job_op' || errCode === 'startJob_failed')
						return truba_api.applyConfig({ onProgress: emit });
					throw new Error(errCode);
				}
				var jobId = String(startRes.job_id);
				if (startRes.step) emit(startRes.step);
				else emit('Компиляция конфига...');
				var lastStep = String(startRes.step || '');
				var consecutiveErrors = 0;

				return new Promise(function(resolve, reject) {
					function scheduleNext() {
						setTimeout(pollOnce, pollIntervalMs);
					}
					function pollOnce() {
						if ((Date.now() - startedAt) > maxWaitMs) {
							reject(new Error('Превышено время ожидания применения конфигурации'));
							return;
						}
						truba_api.getJobStatus(jobId).then(function(st) {
							consecutiveErrors = 0;
							if (!st || typeof st !== 'object') {
								scheduleNext();
								return;
							}
							if (st.step && String(st.step) !== lastStep) {
								lastStep = String(st.step);
								emit(st);
							}
							if (st.state === 'done') {
								resolve(st.result !== undefined ? st.result : { ok: true });
								return;
							}
							if (st.state === 'error' || st.ok === false) {
								reject(new Error(st.error || st.step || 'Ошибка применения конфигурации'));
								return;
							}
							scheduleNext();
						}).catch(function(err) {
							consecutiveErrors++;
							if (consecutiveErrors <= 6) {
								scheduleNext();
								return;
							}
							reject(err || new Error('Ошибка опроса статуса применения'));
						});
					}
					scheduleNext();
				});
			}).catch(function(err) {
				if (isMissingJobMethodErr(err) && typeof truba_api.applyConfig === 'function')
					return truba_api.applyConfig({ onProgress: emit });
				throw err;
			});
		}
		return truba_api.applyConfig({ onProgress: emit });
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

	function addHostEntry() {
		var dom = String(draft.new_host_domain || '').trim().toLowerCase();
		var ip = String(draft.new_host_ip || '').trim();
		if (!dom || !ip) {
			ui.addNotification(null, E('p', 'Укажите домен и IP-адрес для статической записи'), 'warning');
			return;
		}
		if (!isValidHostname(dom)) {
			ui.addNotification(null, E('p', 'Некорректное имя домена: ' + dom), 'warning');
			return;
		}
		if (!isValidIp(ip)) {
			ui.addNotification(null, E('p', 'Некорректный IPv4/IPv6-адрес: ' + ip), 'warning');
			return;
		}
		for (var i = 0; i < draft.dns_custom_hosts.length; i++) {
			if (draft.dns_custom_hosts[i].domain === dom && draft.dns_custom_hosts[i].ip === ip) {
				ui.addNotification(null, E('p', 'Такая запись уже добавлена: ' + dom + ' = ' + ip), 'warning');
				return;
			}
		}
		draft.dns_custom_hosts.push({ domain: dom, ip: ip });
		draft.new_host_domain = '';
		draft.new_host_ip = '';
		rerender();
	}

	function removeHostEntry(idx) {
		draft.dns_custom_hosts.splice(idx, 1);
		rerender();
	}

	function saveDns(andApply) {
		if (!draft.dns_servers.length) {
			ui.addNotification(null, E('p', 'Выберите хотя бы один DNS-сервер'), 'warning');
			return;
		}

		// Validate fallback server if specified
		var fallbackRaw = String(draft.dns_fallback_server || '').trim();
		var fallbackNorm = '';
		if (fallbackRaw) {
			fallbackNorm = normalizeFallbackUrl(fallbackRaw, draft.dns_protocol);
			var fbCheck = validateServerUrl(fallbackNorm, null);
			if (!fbCheck.ok) {
				ui.addNotification(null, E('p', 'Резервный DNS: ' + fbCheck.error), 'warning');
				return;
			}
			draft.dns_fallback_server = fallbackNorm;
		}

		// Validate EDNS0 client_subnet if specified
		var ecsVal = String(draft.dns_client_subnet || '').trim();
		if (ecsVal && !isValidCidrOrIp(ecsVal)) {
			ui.addNotification(null, E('p', 'Некорректный EDNS0 Client Subnet (ожидается IP или CIDR, например 1.2.3.0/24)'), 'warning');
			return;
		}

		// Validate FakeIP ranges when FakeIP mode is active
		var fakeRangeV4 = String(draft.fakeip_range || '198.18.0.0/15').trim();
		var fakeRangeV6 = String(draft.dns_fakeip_v6 || '').trim();
		if (draft.dns_mode === 'fakeip') {
			if (!isValidIpv4Cidr(fakeRangeV4)) {
				ui.addNotification(null, E('p', 'Некорректный IPv4-пул FakeIP (пример: 198.18.0.0/15)'), 'warning');
				return;
			}
			if (fakeRangeV6 && !isValidIpv6Cidr(fakeRangeV6)) {
				ui.addNotification(null, E('p', 'Некорректный IPv6-пул FakeIP (пример: fc00::/18)'), 'warning');
				return;
			}
		}

		// Validate custom bootstrap IPs
		var autoBs = computeAutoBootstrap(draft.dns_servers);
		var bsList = draft.dns_bootstrap_mode === 'custom'
			? draft.dns_bootstrap_list.filter(Boolean)
			: autoBs;
		if (draft.dns_bootstrap_mode === 'custom') {
			if (!bsList.length) {
				ui.addNotification(null, E('p', 'Укажите хотя бы один IP-адрес для Bootstrap DNS'), 'warning');
				return;
			}
			for (var bi = 0; bi < bsList.length; bi++) {
				if (!isValidIp(bsList[bi])) {
					ui.addNotification(null, E('p', 'Некорректный IP Bootstrap DNS: ' + bsList[bi]), 'warning');
					return;
				}
			}
		}

		// Commit pending host entry if user filled both inputs
		var pendingHostDom = String(draft.new_host_domain || '').trim().toLowerCase();
		var pendingHostIp = String(draft.new_host_ip || '').trim();
		if (pendingHostDom || pendingHostIp) {
			if (!pendingHostDom || !pendingHostIp || !isValidHostname(pendingHostDom) || !isValidIp(pendingHostIp)) {
				ui.addNotification(null, E('p', 'Завершите или очистите незаполненную статическую DNS-запись (домен и IP)'), 'warning');
				return;
			}
			var dupHost = false;
			for (var hi = 0; hi < draft.dns_custom_hosts.length; hi++) {
				if (draft.dns_custom_hosts[hi].domain === pendingHostDom && draft.dns_custom_hosts[hi].ip === pendingHostIp) {
					dupHost = true;
					break;
				}
			}
			if (!dupHost) draft.dns_custom_hosts.push({ domain: pendingHostDom, ip: pendingHostIp });
			draft.new_host_domain = '';
			draft.new_host_ip = '';
		}

		var customHostsArr = [];
		for (var ci = 0; ci < draft.dns_custom_hosts.length; ci++) {
			var he = draft.dns_custom_hosts[ci];
			if (!isValidHostname(he.domain) || !isValidIp(he.ip)) {
				ui.addNotification(null, E('p', 'Некорректная статическая запись Hosts: ' + he.domain + '=' + he.ip), 'warning');
				return;
			}
			customHostsArr.push(he.domain + '=' + he.ip);
		}

		var zoneLines = String(draft.dns_zone_forwards || '').split(/\r?\n/).map(function(x) { return x.trim(); }).filter(Boolean);
		var forceProxyDomains = parseDomainLines(draft.dns_force_proxy_domains);
		var forceDirectDomains = parseDomainLines(draft.dns_force_direct_domains);
		var blockDomains = parseDomainLines(draft.dns_block_domains);
		var fakeipExcludeDomains = parseDomainLines(draft.dns_fakeip_exclude_domains);
		var ttlNum = (draft.dns_ttl === '' || draft.dns_ttl == null || isNaN(Number(draft.dns_ttl))) ? 60 : Number(draft.dns_ttl);
		var capNum = Math.max(0, Math.min(1048576, parseInt(draft.dns_cache_capacity, 10) || 0));

		// Validate local resolver mode & custom local_dns
		var localMode = (draft.dns_local_mode === 'dhcp' || draft.dns_local_mode === 'local' || draft.dns_local_mode === 'custom' || draft.dns_local_mode === 'auto')
			? draft.dns_local_mode
			: 'auto';
		var localDnsRaw = String(draft.local_dns || '').trim();
		var localDnsNorm = '';
		if (localMode === 'custom') {
			if (!localDnsRaw || localDnsRaw.toLowerCase() === 'auto') {
				ui.addNotification(null, E('p', 'Локальный DNS: укажите адрес своего сервера (например, udp://192.168.1.1 или 77.88.8.8)'), 'warning');
				return;
			}
			localDnsNorm = normalizeFallbackUrl(localDnsRaw, 'udp');
			var ldCheck = validateServerUrl(localDnsNorm, null);
			if (!ldCheck.ok) {
				ui.addNotification(null, E('p', 'Локальный DNS: ' + ldCheck.error), 'warning');
				return;
			}
			draft.local_dns = localDnsNorm;
		} else if (localMode === 'auto') {
			if (localDnsRaw && localDnsRaw.toLowerCase() !== 'auto') {
				localDnsNorm = normalizeFallbackUrl(localDnsRaw, 'udp');
				var ldAutoCheck = validateServerUrl(localDnsNorm, null);
				if (!ldAutoCheck.ok) {
					ui.addNotification(null, E('p', 'Локальный DNS: ' + ldAutoCheck.error), 'warning');
					return;
				}
				draft.local_dns = localDnsNorm;
			} else {
				localDnsNorm = '';
			}
		} else if (localDnsRaw && localDnsRaw.toLowerCase() !== 'auto') {
			var ldUnused = normalizeFallbackUrl(localDnsRaw, 'udp');
			if (validateServerUrl(ldUnused, null).ok)
				localDnsNorm = ldUnused;
		}

		// Validate dns_rewrite_ttl (0..86400)
		var rewriteTtlRaw = draft.dns_rewrite_ttl;
		var rewriteTtlNum = (rewriteTtlRaw === '' || rewriteTtlRaw == null) ? 0 : Number(rewriteTtlRaw);
		if (isNaN(rewriteTtlNum) || !isFinite(rewriteTtlNum) || rewriteTtlNum < 0 || rewriteTtlNum > 86400 || Math.floor(rewriteTtlNum) !== rewriteTtlNum) {
			ui.addNotification(null, E('p', 'Перезапись TTL (dns_rewrite_ttl) должна быть целым числом от 0 до 86400'), 'warning');
			return;
		}

		// Validate dns_timeout (0..60)
		var dnsTimeoutRaw = draft.dns_timeout;
		var dnsTimeoutNum = (dnsTimeoutRaw === '' || dnsTimeoutRaw == null) ? 0 : Number(dnsTimeoutRaw);
		if (isNaN(dnsTimeoutNum) || !isFinite(dnsTimeoutNum) || dnsTimeoutNum < 0 || dnsTimeoutNum > 60 || Math.floor(dnsTimeoutNum) !== dnsTimeoutNum) {
			ui.addNotification(null, E('p', 'Таймаут DNS-запросов (dns_timeout) должен быть целым числом от 0 до 60 сек'), 'warning');
			return;
		}

		// Validate durations: dns_optimistic_timeout & dns_rdrc_timeout
		var optTimeoutNorm = normalizeDuration(draft.dns_optimistic_timeout, '3d');
		if (!optTimeoutNorm) {
			ui.addNotification(null, E('p', 'Некорректный таймаут оптимистичного кэша (ожидается формат вроде 30s, 5m, 24h, 3d)'), 'warning');
			return;
		}
		draft.dns_optimistic_timeout = optTimeoutNorm;

		var rdrcTimeoutNorm = normalizeDuration(draft.dns_rdrc_timeout, '7d');
		if (!rdrcTimeoutNorm) {
			ui.addNotification(null, E('p', 'Некорректный таймаут кэша RDRC (ожидается формат вроде 30s, 5m, 24h, 7d)'), 'warning');
			return;
		}
		draft.dns_rdrc_timeout = rdrcTimeoutNorm;

		// Deduplicate dns_block_rulesets
		var cleanBlockRulesets = [];
		var seenBlockRs = {};
		(draft.dns_block_rulesets || []).forEach(function(id) {
			var s = String(id || '').trim();
			if (s && !seenBlockRs[s]) {
				seenBlockRs[s] = true;
				cleanBlockRulesets.push(s);
			}
		});
		draft.dns_block_rulesets = cleanBlockRulesets;

		var cleanServers = [];
		var seenServers = {};
		(draft.dns_servers || []).forEach(function(u) {
			var s = String(u || '').trim();
			if (s && !seenServers[s]) {
				seenServers[s] = true;
				cleanServers.push(s);
			}
		});
		draft.dns_servers = cleanServers;
		if (!cleanServers.length) {
			ui.addNotification(null, E('p', 'Выберите хотя бы один DNS-сервер'), 'warning');
			return;
		}
		var stratVal = (draft.dns_list_strategy === 'probe' || draft.dns_list_strategy === 'fallback' || draft.dns_list_strategy === 'parallel')
			? draft.dns_list_strategy
			: 'parallel';
		draft.dns_list_strategy = stratVal;

		var dnsStrategyVal = (['auto', 'prefer_ipv4', 'prefer_ipv6', 'ipv4_only', 'ipv6_only'].indexOf(draft.dns_strategy) >= 0)
			? draft.dns_strategy
			: 'auto';
		var rejectMethodVal = (['nxdomain', 'noerror', 'refused', 'drop'].indexOf(draft.dns_reject_method) >= 0)
			? draft.dns_reject_method
			: 'nxdomain';

		var payload = {
			dns_protocol: draft.dns_protocol,
			dns_servers: cleanServers.slice(),
			remote_dns: cleanServers[0] || pickDefaultServerForProto(draft.dns_protocol),
			dns_fallback_server: fallbackNorm,
			dns_list_strategy: stratVal,
			dns_bootstrap_mode: draft.dns_bootstrap_mode,
			dns_bootstrap_list: bsList,
			bootstrap_dns: bsList[0] || '1.1.1.1',
			dns_local_mode: localMode,
			local_dns: localDnsNorm,
			dns_strategy: dnsStrategyVal,
			dns_via_vpn: draft.dns_via_vpn ? '1' : '0',
			dns_via_vpn_outbound: String(draft.dns_via_vpn_outbound || '').trim(),
			dns_ru_mode: draft.dns_ru_mode,
			dns_hijack: draft.dns_hijack ? '1' : '0',
			block_doh: draft.block_doh ? '1' : '0',
			dns_block_https_rr: draft.dns_block_https_rr ? '1' : '0',
			dns_block_aaaa: draft.dns_block_aaaa ? '1' : '0',
			dns_reject_method: rejectMethodVal,
			dns_block_domains: blockDomains,
			dns_block_rulesets: cleanBlockRulesets,
			dns_independent_cache: draft.dns_independent_cache ? '1' : '0',
			dns_reverse_mapping: draft.dns_reverse_mapping ? '1' : '0',
			dns_disable_cache: draft.dns_disable_cache ? '1' : '0',
			dns_disable_expire: draft.dns_disable_expire ? '1' : '0',
			dns_cache_capacity: String(capNum),
			dns_ttl: String(Math.max(0, Math.min(86400, Math.round(ttlNum)))),
			dns_rewrite_ttl: String(rewriteTtlNum),
			dns_optimistic_cache: draft.dns_optimistic_cache ? '1' : '0',
			dns_optimistic_timeout: optTimeoutNorm,
			dns_timeout: String(dnsTimeoutNum),
			dns_store_rdrc: draft.dns_store_rdrc ? '1' : '0',
			dns_rdrc_timeout: rdrcTimeoutNorm,
			dns_client_subnet: ecsVal,
			dns_ecs: ecsVal,
			dns_ecs_auto: draft.dns_ecs_auto ? '1' : '0',
			dns_zone_forwards: zoneLines,
			dns_force_proxy_domains: forceProxyDomains,
			dns_force_direct_domains: forceDirectDomains,
			dns_fakeip_exclude_domains: fakeipExcludeDomains,
			dns_custom_hosts: customHostsArr,
			dns_mode: draft.dns_mode || 'fakeip',
			fakeip_range: fakeRangeV4,
			dns_fakeip_v6: fakeRangeV6
		};

		state.proxyDnsSaving = true;
		state.proxyDnsSavingApply = !!andApply;
		state.proxyDnsApplyStep = 'Сохранение...';
		syncDnsSaveButtonsInPlace(true, !!andApply);

		truba_api.saveGlobal(payload).then(function(res) {
			if (!res || res.ok !== true)
				throw new Error((res && res.error) || 'saveGlobal failed');
			if (andApply) {
				setApplyProgress('Компиляция...');
				return runApplyWithProgress(function(step) {
					setApplyProgress(step);
				});
			}
			return { ok: true };
		}).then(function(applyRes) {
			state.proxyDnsSaving = false;
			state.proxyDnsSavingApply = false;
			state.proxyDnsApplyStep = '';
			syncDnsSaveButtonsInPlace(false, false);
			if (andApply && applyRes && applyRes.ok === false) {
				var errDetail = applyRes.error || (Array.isArray(applyRes.errors) ? applyRes.errors.join('; ') : '') || 'неизвестная ошибка';
				ui.addNotification(null, E('p', 'DNS сохранён, но ошибка применения: ' + errDetail), 'warning');
			} else {
				ui.addNotification(null, E('p', andApply ? 'Настройки DNS сохранены и применены' : 'Настройки DNS сохранены'), 'info');
			}
			if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
		}).catch(function(err) {
			state.proxyDnsSaving = false;
			state.proxyDnsSavingApply = false;
			state.proxyDnsApplyStep = '';
			syncDnsSaveButtonsInPlace(false, false);
			ui.addNotification(null, E('p', 'Ошибка сохранения DNS: ' + (err ? err.message : '')), 'danger');
		});
	}

	var protoHints = {
		doh: 'DoH / HTTPS (https://...): шифрованный DNS поверх HTTPS (порт 443), неотличим от обычного веб-трафика. Голый хост (dns.quad9.net) автоматически дополняется до /dns-query.',
		h3: 'DoH3 / HTTP/3 (h3://...): DNS поверх QUIC/HTTP3 — ниже задержки и нет блокировки очереди TCP (head-of-line blocking). Требует рабочий UDP/443.',
		dot: 'DoT / TLS (tls://...): шифрованный DNS поверх TCP/TLS (порт 853). Формат: tls://dns.quad9.net или голый домен/IP.',
		doq: 'DoQ / QUIC (quic://...): нативный DNS поверх QUIC (порт 853/UDP) с 0-RTT и быстрым восстановлением соединений. Поддерживается AdGuard, NextDNS, Mullvad, Control D.',
		tcp: 'TCP DNS (tcp://...): открытый DNS по TCP (порт 53). Полезен при обрезании UDP или когда DNS пущен через прокси-туннель («DNS через VPN»).',
		udp: 'UDP DNS (udp://...): классический DNS (порт 53) с минимальными накладными расходами, без шифрования. Рекомендуется включать «DNS через VPN» или использовать DoH/DoH3/DoT/DoQ.'
	};

	var customPlaceholders = {
		doh: 'Свой: https://dns.quad9.net/dns-query',
		h3: 'Свой: h3://cloudflare-dns.com/dns-query',
		dot: 'Свой: tls://dns.quad9.net',
		doq: 'Свой: quic://dns.adguard-dns.com',
		tcp: 'Свой: tcp://1.1.1.1',
		udp: 'Свой: 9.9.9.9 или udp://9.9.9.9'
	};

	var stratHints = {
		probe: 'Выбирает самый быстрый DNS-сервер с перепроверкой каждые 2 минуты (win_ttl: 2m). На sing-box-lx работает через нативную DNS-группу (mode: fastest), на стандартном sing-box — через адаптивный опрос портов в dnsmasq.',
		fallback: 'Использует первый сервер из списка и переключается на следующий при ошибке или таймауте. На sing-box-lx работает через нативную DNS-группу (mode: stable), на стандартном sing-box — через dnsmasq strict-order.',
		parallel: 'Отправляет каждый запрос сразу на все выбранные серверы и берёт первый ответ — максимальная скорость. На sing-box-lx работает внутри нативной DNS-группы (mode: parallel), на стандартном sing-box — через несколько DNS-портов и dnsmasq all-servers.'
	};

	// 1. Protocol & Server Order Card
	var protoSeg = E('div', { 'class': 'xui-seg' }, DNS_PROTOCOLS.map(function(p) {
		return E('button', {
			'type': 'button',
			'class': 'xui-seg-btn' + (draft.dns_protocol === p.id ? ' active' : ''),
			'title': p.label + ' (' + p.scheme + '://)',
			'click': function() {
				if (draft.dns_protocol === p.id) return;
				draft.dns_protocol = p.id;
				draft.dns_servers = [pickDefaultServerForProto(p.id)];
				rerender();
			}
		}, p.short);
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

	var fallbackInput = E('input', {
		'type': 'text',
		'class': 'xui-input obs-inp obs-mono',
		'style': 'flex:1;min-width:240px;',
		'placeholder': 'Опционально: tls://1.1.1.1, https://dns.google/dns-query или udp://8.8.8.8',
		'value': draft.dns_fallback_server,
		'input': function(ev) { draft.dns_fallback_server = ev.target.value; }
	});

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
		'placeholder': customPlaceholders[draft.dns_protocol] || customPlaceholders.doh
	});

	function addCustomServer() {
		var raw = String(customInput.value || '').trim();
		if (!raw) return;
		var norm = normalizeServerUrl(raw, draft.dns_protocol);
		var check = validateServerUrl(norm, draft.dns_protocol);
		if (!check.ok) {
			ui.addNotification(null, E('p', check.error), 'warning');
			return;
		}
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

	var protoMeta = getProtoMeta(draft.dns_protocol);
	var protoTitle = protoMeta.label;
	var serversCard = E('div', { 'class': 'xui-card' }, [
		E('div', { 'class': 'xui-card-body', 'style': 'display:flex;flex-direction:column;gap:14px;' }, utils.notNull([
			E('div', { 'style': 'display:flex;align-items:center;gap:14px;flex-wrap:wrap;' }, [
				E('span', { 'style': 'font-size:var(--xui-text-sm);color:var(--obs-text2);font-weight:500;' }, 'Протокол'),
				protoSeg
			]),
			E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);line-height:1.45;' }, protoHints[draft.dns_protocol] || protoHints.doh),
			E('div', { 'style': 'font-size:var(--xui-text-md);font-weight:600;color:var(--obs-text);margin-top:2px;' }, 'Порядок серверов'),
			E('div', { 'style': 'display:flex;flex-direction:column;gap:8px;' }, orderRows),
			E('div', { 'style': 'display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-top:4px;' }, [
				E('span', { 'style': 'font-size:var(--xui-text-sm);color:var(--obs-text2);font-weight:500;' }, 'Работа списка'),
				stratSeg
			]),
			E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);line-height:1.45;' }, stratHints[draft.dns_list_strategy] || stratHints.parallel),
			// Optional fallback remote DNS server
			E('div', { 'style': 'display:flex;flex-direction:column;gap:8px;padding-top:10px;border-top:1px solid var(--obs-line);' }, [
				E('div', { 'style': 'display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;' }, [
					E('span', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, 'Резервный удалённый DNS (fallback)'),
					E('span', { 'class': 'xui-tag muted' }, draft.dns_fallback_server ? 'активен' : 'не задан')
				]),
				E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);line-height:1.45;' },
					'Запасной сервер на случай сбоя основного DNS (можно указать другой протокол, например tls:// или udp:// при сбое QUIC/DoH3).'),
				E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;max-width:620px;' }, utils.notNull([
					fallbackInput,
					draft.dns_fallback_server ? E('button', {
						'type': 'button',
						'class': 'xui-btn ghost',
						'click': function() {
							draft.dns_fallback_server = '';
							rerender();
						}
					}, 'Очистить') : null
				])),
				E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' }, FALLBACK_PRESETS.map(function(fp) {
					var activeFb = draft.dns_fallback_server === fp.url;
					return E('button', {
						'type': 'button',
						'class': 'xui-btn' + (activeFb ? ' primary' : ' ghost'),
						'style': 'padding:3px 9px;font-size:var(--xui-text-xs);',
						'click': function() {
							draft.dns_fallback_server = activeFb ? '' : fp.url;
							rerender();
						}
					}, fp.label);
				}))
			]),
			E('div', { 'style': 'font-size:var(--xui-text-md);font-weight:600;color:var(--obs-text);margin-top:6px;padding-top:10px;border-top:1px solid var(--obs-line);' }, 'Серверы ' + protoTitle),
			E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text2);' }, [
				E('strong', {}, 'Рекомендуемые'),
				(draft.dns_protocol === 'tcp' || draft.dns_protocol === 'udp')
					? ' · открытые DNS-серверы без шифрования транспорта (быстрые, лучше использовать с «DNS через VPN»).'
					: ' · шифрованный DNS: провайдер не видит запросы и не может их подменить. Подходят всем.'
			]),
			renderServerGrid(catalog.normal),
			catalog.geo.length ? E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text2);margin-top:4px;' }, [
				E('strong', {}, 'С обходом геоблокировок'),
				' · отдают адреса своих прокси для закрытых сервисов. Через VPN не нужны — только для сервисов, которые идут напрямую.'
			]) : null,
			catalog.geo.length ? renderServerGrid(catalog.geo) : null,
			E('div', { 'class': 'xui-input-group', 'style': 'max-width:540px;margin-top:4px;' }, [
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
				'«Подобрать лучшие» проверит все рекомендуемые серверы ' + protoTitle + ' напрямую с роутера и поставит в список до 4 самых быстрых.')
		]))
	]);

	// 2. Bootstrap, RU Sites, Leak Protection & Record Filtering Card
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

	ispDesc += ' Правило «Geo RU → Direct» настраивается отдельно в «Маршрутах».';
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

	var localModeSeg = E('div', { 'class': 'xui-seg' }, DNS_LOCAL_MODES.map(function(m) {
		return E('button', {
			'type': 'button',
			'class': 'xui-seg-btn' + (draft.dns_local_mode === m.id ? ' active' : ''),
			'click': function() {
				draft.dns_local_mode = m.id;
				rerender();
			}
		}, utils.notNull([
			m.label,
			m.minVer ? ' ' : null,
			m.minVer ? makeVersionBadge(m.minVer, engVer.v12) : null
		]));
	}));

	var showLocalDnsInput = (draft.dns_local_mode === 'custom' || draft.dns_local_mode === 'auto');
	var localDnsInput = showLocalDnsInput ? E('input', {
		'type': 'text',
		'class': 'xui-input obs-inp obs-mono',
		'style': 'max-width:340px;',
		'placeholder': draft.dns_local_mode === 'custom' ? 'udp://192.168.1.1 или 77.88.8.8' : 'Авто (из WAN / resolv.conf) или свой сервер',
		'value': draft.local_dns,
		'input': function(ev) { draft.local_dns = ev.target.value; }
	}) : null;

	var dnsStrategySeg = E('div', { 'class': 'xui-seg' }, DNS_STRATEGIES.map(function(st) {
		return E('button', {
			'type': 'button',
			'class': 'xui-seg-btn' + (draft.dns_strategy === st.id ? ' active' : ''),
			'click': function() {
				draft.dns_strategy = st.id;
				rerender();
			}
		}, st.label);
	}));

	var policyCard = E('div', { 'class': 'xui-card' }, [
		E('div', { 'class': 'xui-card-body', 'style': 'display:flex;flex-direction:column;gap:16px;' }, utils.notNull([
			// Bootstrap DNS
			E('div', { 'style': 'display:flex;flex-direction:column;gap:8px;' }, utils.notNull([
				E('div', { 'style': 'font-size:var(--xui-text-md);font-weight:600;color:var(--obs-text);' }, 'Bootstrap DNS'),
				E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, 'Обычный DNS, через который sing-box узнаёт адреса самих серверов DoH/DoH3/DoT/DoQ (например, dns.quad9.net).'),
				E('div', { 'style': 'display:flex;align-items:center;gap:12px;flex-wrap:wrap;' }, utils.notNull([
					E('span', { 'style': 'font-size:var(--xui-text-sm);color:var(--obs-text2);font-weight:500;' }, 'Адреса'),
					bsSeg,
					customBsInput
				])),
				draft.dns_bootstrap_mode === 'auto'
					? E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, 'Сейчас: ' + autoBsIps.join(', ') + ' — подбираются под выбранные серверы.')
					: null
			])),
			// Local resolver & DNS strategy
			E('div', { 'style': 'display:flex;flex-direction:column;gap:10px;padding-top:10px;border-top:1px solid var(--obs-line);' }, utils.notNull([
				E('div', { 'style': 'font-size:var(--xui-text-md);font-weight:600;color:var(--obs-text);' }, 'Локальный резолвер (direct) и стратегия IP'),
				E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;' }, utils.notNull([
					E('span', { 'style': 'font-size:var(--xui-text-sm);color:var(--obs-text2);font-weight:500;min-width:140px;' }, 'Локальный DNS'),
					localModeSeg
				])),
				showLocalDnsInput ? E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;' }, [
					E('span', { 'style': 'font-size:var(--xui-text-sm);color:var(--obs-text2);font-weight:500;min-width:140px;' },
						draft.dns_local_mode === 'custom' ? 'Адрес сервера' : 'Запасной адрес'),
					localDnsInput
				]) : null,
				E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);line-height:1.45;' },
					draft.dns_local_mode === 'dhcp'
						? 'Использует нативный DNS-сервер типа dhcp из sing-box 1.12+, получающий DNS от WAN-интерфейса.'
						: (draft.dns_local_mode === 'local'
							? 'Использует системный резолвер роутера (type: local / /etc/resolv.conf).'
							: (draft.dns_local_mode === 'custom'
								? 'Все прямые домены (RU, Force Direct, локальные зоны) будут резолвиться через указанный сервер.'
								: 'Автоматически выбирает рабочий DNS провайдера из WAN/resolv.conf (или указанный сервер, если задан).'))),
				(draft.dns_local_mode === 'dhcp' && engVer.known && !engVer.v12)
					? makeWarnBox('Режим «DHCP WAN» требует sing-box 1.12+ (сейчас установлен ' + engVer.raw + '). При компиляции будет выполнен откат к режиму «Авто».')
					: null,
				E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:4px;' }, [
					E('span', { 'style': 'font-size:var(--xui-text-sm);color:var(--obs-text2);font-weight:500;min-width:140px;' }, 'Стратегия DNS'),
					dnsStrategySeg
				]),
				E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);line-height:1.45;' },
					'Определяет приоритет IPv4/IPv6 при DNS-запросах внутри sing-box (поле dns.strategy). «Авто» подстраивается под системную настройку IPv6.')
			])),
			// DNS via VPN + outbound selector
			E('div', { 'style': 'display:flex;flex-direction:column;gap:10px;padding-top:10px;border-top:1px solid var(--obs-line);' }, utils.notNull([
				E('div', { 'style': 'display:flex;align-items:flex-start;gap:12px;' }, [
					makeSwitch(draft.dns_via_vpn, function(v) { draft.dns_via_vpn = v; rerender(); }, 'DNS через VPN'),
					E('div', {}, [
						E('div', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, 'DNS через VPN'),
						E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);margin-top:2px;' }, 'Запросы к DNS-серверам пойдут через выбранный прокси-outbound. Помогает, если провайдер блокирует или подменяет DoH/DoT/DoQ.')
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
			// Leak protection & record filtering
			E('div', { 'style': 'display:flex;flex-direction:column;gap:12px;padding-top:10px;border-top:1px solid var(--obs-line);' }, [
				E('div', { 'style': 'font-size:var(--xui-text-md);font-weight:600;color:var(--obs-text);' }, 'Защита от утечек и фильтрация запросов'),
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
				]),
				E('div', { 'style': 'display:flex;align-items:flex-start;gap:12px;' }, [
					makeSwitch(draft.dns_block_https_rr, function(v) { draft.dns_block_https_rr = v; }, 'Блокировать HTTPS/SVCB (Type65) DNS-запросы'),
					E('div', {}, [
						E('div', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, 'Блокировать HTTPS/SVCB (Type65) DNS-запросы'),
						E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);margin-top:2px;' }, 'Отклоняет DNS-записи типа HTTPS/SVCB — предотвращает обход SNI через ECH и скрытый переход на сторонний DoH в Safari, Chrome и iOS.')
					])
				]),
				E('div', { 'style': 'display:flex;align-items:flex-start;gap:12px;' }, [
					makeSwitch(draft.dns_block_aaaa, function(v) { draft.dns_block_aaaa = v; }, 'Блокировать AAAA-запросы'),
					E('div', {}, [
						E('div', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, 'Блокировать AAAA-запросы'),
						E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);margin-top:2px;' }, 'Отсекает IPv6-ответы на уровне DNS-правил sing-box — помогает при нестабильном IPv6 или утечках IPv6 мимо туннеля.')
					])
				])
			])
		]))
	]);

	// 2b. Collapsible AdBlock / DNS-filtering Card
	var blockDomCount = parseDomainLines(draft.dns_block_domains).length;
	var blockRsCount = (draft.dns_block_rulesets || []).length;
	var adblockCatalog = getAdblockCatalogItems(state, draft.dns_block_rulesets);
	var adblockSummaryParts = [];
	if (blockRsCount) adblockSummaryParts.push('Списков: ' + blockRsCount);
	if (blockDomCount) adblockSummaryParts.push('Доменов: ' + blockDomCount);
	var rejectLabel = draft.dns_reject_method ? draft.dns_reject_method.toUpperCase() : 'NXDOMAIN';
	var adblockSummary = adblockSummaryParts.length
		? (adblockSummaryParts.join(' · ') + ' · ' + rejectLabel)
		: 'Выкл';

	var rejectSeg = E('div', { 'class': 'xui-seg' }, DNS_REJECT_METHODS.map(function(rm) {
		return E('button', {
			'type': 'button',
			'class': 'xui-seg-btn' + (draft.dns_reject_method === rm.id ? ' active' : ''),
			'click': function() {
				draft.dns_reject_method = rm.id;
				rerender();
			}
		}, rm.label);
	}));

	var adblockChips = E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' }, adblockCatalog.map(function(item) {
		var active = draft.dns_block_rulesets.indexOf(item.id) >= 0;
		return E('button', {
			'type': 'button',
			'class': 'xui-chip',
			'aria-pressed': active ? 'true' : 'false',
			'title': item.desc || item.id,
			'click': function() {
				var idx = draft.dns_block_rulesets.indexOf(item.id);
				if (idx >= 0) draft.dns_block_rulesets.splice(idx, 1);
				else draft.dns_block_rulesets.push(item.id);
				rerender();
			}
		}, item.label);
	}));

	var adblockCard = E('div', { 'class': 'xui-collapse' }, utils.notNull([
		E('button', {
			'type': 'button',
			'class': 'xui-collapse-head',
			'aria-expanded': adblockOpen ? 'true' : 'false',
			'click': function() {
				state.proxyDnsAdblockOpen = !adblockOpen;
				rerender();
			}
		}, [
			E('span', {}, 'AdBlock и DNS-фильтрация'),
			E('span', { 'class': 'xui-toolbar-right' }, [
				E('span', { 'class': 'xui-tag ' + (adblockSummaryParts.length ? 'net' : 'muted') }, adblockSummary),
				E('span', { 'class': 'xui-collapse-marker', 'aria-hidden': 'true' }, adblockOpen ? '▴' : '▾')
			])
		]),
		adblockOpen ? E('div', { 'class': 'xui-collapse-body', 'style': 'display:flex;flex-direction:column;gap:14px;' }, [
			E('div', { 'style': 'display:flex;flex-direction:column;gap:8px;' }, [
				E('div', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, 'Метод отклонения заблокированных запросов (dns_reject_method)'),
				E('div', {}, [rejectSeg]),
				E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);line-height:1.45;' },
					'NXDOMAIN — домен не существует (рекомендуется); NOERROR — пустой ответ без IP; REFUSED — отказ сервера; DROP — тихий сброс без ответа.')
			]),
			E('div', { 'style': 'display:flex;flex-direction:column;gap:8px;padding-top:10px;border-top:1px solid var(--obs-line);' }, [
				E('div', { 'style': 'display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;' }, [
					E('span', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, 'Списки блокировки из каталога (dns_block_rulesets)'),
					E('span', { 'class': 'xui-tag muted' }, 'Выбрано: ' + blockRsCount)
				]),
				adblockChips,
				E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, 'Быстрое переключение AdBlock / анти-телеметрия rule-set на уровне DNS sing-box.')
			]),
			E('div', { 'style': 'display:flex;flex-direction:column;gap:6px;padding-top:10px;border-top:1px solid var(--obs-line);' }, [
				E('div', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, 'Заблокированные домены (dns_block_domains)'),
				E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);line-height:1.4;' }, 'Доменные суффиксы или точные правила (full:, keyword:, regexp:) по одному на строку для блокировки на уровне DNS.'),
				E('textarea', {
					'class': 'xui-input obs-inp obs-mono',
					'rows': '4',
					'style': 'font-size:var(--xui-text-sm);width:100%;min-height:86px;',
					'placeholder': 'doubleclick.net\nadservice.google.com\nfull:metrics.icloud.com',
					'input': function(ev) { draft.dns_block_domains = ev.target.value; }
				}, draft.dns_block_domains)
			])
		]) : null
	]));

	// 3. Collapsible sing-box DNS Engine, Cache Tuning & FakeIP Card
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

	var capOptions = CACHE_CAPACITY_OPTIONS.slice();
	var capFound = false;
	for (var ci0 = 0; ci0 < capOptions.length; ci0++) {
		if (capOptions[ci0].value === String(draft.dns_cache_capacity)) {
			capFound = true;
			break;
		}
	}
	if (!capFound && draft.dns_cache_capacity) {
		capOptions.push({ value: String(draft.dns_cache_capacity), label: String(draft.dns_cache_capacity) + ' записей' });
	}
	var cacheCapSelect = E('select', {
		'class': 'xui-select',
		'style': 'max-width:230px;',
		'aria-label': 'Размер LRU-кэша sing-box',
		'disabled': draft.dns_disable_cache ? 'disabled' : null
	}, capOptions.map(function(opt) {
		var o = E('option', { 'value': opt.value }, opt.label);
		if (opt.value === String(draft.dns_cache_capacity)) o.selected = true;
		return o;
	}));
	cacheCapSelect.value = String(draft.dns_cache_capacity || '0');
	cacheCapSelect.addEventListener('change', function() {
		draft.dns_cache_capacity = cacheCapSelect.value;
	});

	var optConflict = !!(draft.dns_disable_cache || draft.dns_disable_expire);
	var fakeExcludeCount = parseDomainLines(draft.dns_fakeip_exclude_domains).length;

	var engineSummaryParts = [draft.dns_mode === 'realip' ? 'Real-IP' : 'FakeIP'];
	if (draft.dns_disable_cache) engineSummaryParts.push('Кэш выкл');
	else if (Number(draft.dns_cache_capacity) > 0) engineSummaryParts.push('LRU ' + draft.dns_cache_capacity);
	else engineSummaryParts.push('Кэш: авто');
	if (draft.dns_store_rdrc) engineSummaryParts.push('cache.db');
	if (draft.dns_optimistic_cache && !optConflict) engineSummaryParts.push('Optimistic');
	if (Number(draft.dns_rewrite_ttl) > 0) engineSummaryParts.push('rTTL ' + draft.dns_rewrite_ttl + 's');
	if (Number(draft.dns_timeout) > 0) engineSummaryParts.push('Timeout ' + draft.dns_timeout + 's');
	if (fakeExcludeCount && draft.dns_mode !== 'realip') engineSummaryParts.push('Искл: ' + fakeExcludeCount);
	if (draft.dns_client_subnet) engineSummaryParts.push('ECS');

	var engineCard = E('div', { 'class': 'xui-collapse' }, utils.notNull([
		E('button', {
			'type': 'button',
			'class': 'xui-collapse-head',
			'aria-expanded': engineOpen ? 'true' : 'false',
			'click': function() {
				state.proxyDnsEngineOpen = !engineOpen;
				rerender();
			}
		}, [
			E('span', {}, 'Движок DNS, кэш sing-box и FakeIP'),
			E('span', { 'class': 'xui-toolbar-right' }, [
				E('span', { 'class': 'xui-tag muted' }, engineSummaryParts.join(' · ')),
				E('span', { 'class': 'xui-collapse-marker', 'aria-hidden': 'true' }, engineOpen ? '▴' : '▾')
			])
		]),
		engineOpen ? E('div', { 'class': 'xui-collapse-body', 'style': 'display:flex;flex-direction:column;gap:14px;' }, utils.notNull([
			// sing-box engine & cache flags
			E('div', { 'style': 'display:flex;flex-direction:column;gap:12px;' }, utils.notNull([
				E('div', { 'style': 'font-size:var(--xui-text-md);font-weight:600;color:var(--obs-text);' }, 'Кэш и обработка DNS в sing-box'),
				E('div', { 'style': 'display:flex;align-items:flex-start;gap:12px;' }, [
					makeSwitch(draft.dns_independent_cache, function(v) { draft.dns_independent_cache = v; }, 'Независимый кэш по серверам'),
					E('div', {}, [
						E('div', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, 'Независимый кэш по серверам (independent_cache)'),
						E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);margin-top:2px;' }, 'Каждый DNS-сервер хранит кэш отдельно — защищает от отравления кэша и смешивания ответов при Split-DNS.')
					])
				]),
				E('div', { 'style': 'display:flex;align-items:flex-start;gap:12px;' }, [
					makeSwitch(draft.dns_reverse_mapping, function(v) { draft.dns_reverse_mapping = v; }, 'Обратное сопоставление IP → домен'),
					E('div', {}, [
						E('div', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, 'Обратное сопоставление IP → домен (reverse_mapping)'),
						E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);margin-top:2px;' }, 'Запоминает IP-ответы для точного отображения доменов в логах, подключениях и правилах маршрутизации.')
					])
				]),
				E('div', { 'style': 'display:flex;align-items:flex-start;gap:12px;' }, [
					makeSwitch(draft.dns_disable_cache, function(v) {
						draft.dns_disable_cache = v;
						rerender();
					}, 'Отключить DNS-кэш sing-box'),
					E('div', {}, [
						E('div', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, 'Отключить DNS-кэш sing-box (disable_cache)'),
						E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);margin-top:2px;' }, 'Каждый запрос отправляется напрямую к DNS-серверам без кэширования внутри sing-box.')
					])
				]),
				E('div', { 'style': 'display:flex;align-items:flex-start;gap:12px;' + (draft.dns_disable_cache ? 'opacity:0.55;' : '') }, [
					makeSwitch(draft.dns_disable_expire, function(v) {
						draft.dns_disable_expire = v;
						rerender();
					}, 'Игнорировать TTL кэша', draft.dns_disable_cache),
					E('div', {}, [
						E('div', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, 'Игнорировать TTL кэша (disable_expire)'),
						E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);margin-top:2px;' }, 'Не сбрасывать записи из кэша sing-box по истечении TTL (ускоряет повторные запросы, но дольше обновляет сменившиеся IP).')
					])
				]),
				E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;' + (draft.dns_disable_cache ? 'opacity:0.55;' : '') }, [
					E('span', { 'style': 'font-size:var(--xui-text-sm);font-weight:500;color:var(--obs-text2);min-width:170px;' }, 'Размер LRU-кэша (cache_capacity)'),
					cacheCapSelect
				]),
				// Persistent RDRC / DNS cache in cache.db
				E('div', { 'style': 'display:flex;flex-direction:column;gap:8px;padding-top:8px;border-top:1px dashed var(--obs-line);' }, utils.notNull([
					E('div', { 'style': 'display:flex;align-items:flex-start;gap:12px;' }, [
						makeSwitch(draft.dns_store_rdrc, function(v) {
							draft.dns_store_rdrc = v;
							rerender();
						}, 'Постоянный кэш DNS / RDRC в cache.db'),
						E('div', {}, [
							E('div', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, 'Постоянный кэш DNS / RDRC в cache.db (dns_store_rdrc)'),
							E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);margin-top:2px;' }, 'Сохраняет DNS/RDRC кэш в файл experimental.cache_file (cache.db) между перезапусками: в sing-box 1.14+ включает store_dns, в 1.11–1.13 — store_rdrc.')
						])
					]),
					(draft.dns_store_rdrc && (!engVer.known || !engVer.v14)) ? E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding-left:50px;' }, [
						E('span', { 'style': 'font-size:var(--xui-text-sm);font-weight:500;color:var(--obs-text2);' }, 'Срок хранения RDRC (rdrc_timeout)'),
						E('input', {
							'type': 'text',
							'class': 'xui-input obs-inp obs-mono',
							'style': 'width:96px;',
							'placeholder': '7d',
							'value': draft.dns_rdrc_timeout,
							'input': function(ev) { draft.dns_rdrc_timeout = ev.target.value; }
						}),
						E('span', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, 'например: 12h, 24h, 7d (для sing-box < 1.14)')
					]) : null
				])),
				// Optimistic cache (sing-box 1.14+)
				E('div', { 'style': 'display:flex;flex-direction:column;gap:8px;padding-top:8px;border-top:1px dashed var(--obs-line);' }, utils.notNull([
					E('div', { 'style': 'display:flex;align-items:flex-start;gap:12px;' + (optConflict ? 'opacity:0.55;' : '') }, [
						makeSwitch(draft.dns_optimistic_cache, function(v) {
							draft.dns_optimistic_cache = v;
							rerender();
						}, 'Оптимистичный DNS-кэш', optConflict),
						E('div', {}, [
							E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, [
								E('span', {}, 'Оптимистичный DNS-кэш (optimistic)'),
								makeVersionBadge('1.14+', engVer.v14)
							]),
							E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);margin-top:2px;' }, 'Мгновенно отдаёт истёкшую запись из кэша и параллельно обновляет её в фоне — убирает задержки холодных DNS-запросов.')
						])
					]),
					optConflict ? makeWarnBox('Оптимистичный кэш отключён, так как несовместим с «Отключить DNS-кэш» (disable_cache) или «Игнорировать TTL кэша» (disable_expire).') : null,
					(draft.dns_optimistic_cache && !optConflict && engVer.known && !engVer.v14)
						? makeWarnBox('Оптимистичный кэш требует sing-box 1.14+ (сейчас установлен ' + engVer.raw + ') и будет проигнорирован при компиляции.')
						: null,
					(draft.dns_optimistic_cache && !optConflict) ? E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-left:50px;' }, [
						E('span', { 'style': 'font-size:var(--xui-text-sm);font-weight:500;color:var(--obs-text2);' }, 'Срок optimistic'),
						E('input', {
							'type': 'text',
							'class': 'xui-input obs-inp obs-mono',
							'style': 'width:90px;',
							'placeholder': '3d',
							'value': draft.dns_optimistic_timeout,
							'input': function(ev) { draft.dns_optimistic_timeout = ev.target.value; }
						})
					].concat(DNS_OPTIMISTIC_TIMEOUT_CHIPS.map(function(dur) {
						return E('button', {
							'type': 'button',
							'class': 'xui-chip obs-mono',
							'aria-pressed': String(draft.dns_optimistic_timeout).trim() === dur ? 'true' : 'false',
							'click': function() {
								draft.dns_optimistic_timeout = dur;
								rerender();
							}
						}, dur);
					}))) : null
				]))
			])),
			// TTL, Rewrite TTL & DNS Timeout
			E('div', { 'style': 'display:flex;flex-direction:column;gap:12px;padding-top:10px;border-top:1px solid var(--obs-line);' }, utils.notNull([
				E('div', { 'style': 'display:flex;flex-direction:column;gap:6px;' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;' }, [
						E('span', { 'style': 'font-size:var(--xui-text-sm);font-weight:500;color:var(--obs-text2);min-width:170px;' }, 'Время жизни записи (TTL)'),
						E('input', {
							'type': 'number',
							'min': '0',
							'max': '86400',
							'class': 'xui-input obs-inp obs-mono',
							'style': 'width:96px;',
							'value': String(draft.dns_ttl),
							'input': function(ev) { draft.dns_ttl = ev.target.value === '' ? '' : Number(ev.target.value); }
						}),
						E('span', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, 'секунд')
					]),
					E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, 'Максимальный TTL записей, которые роутер отдаёт устройствам (dnsmasq). Меньше — быстрее подхватываются смены адресов. Обычно 60.')
				]),
				// dns_rewrite_ttl
				E('div', { 'style': 'display:flex;flex-direction:column;gap:6px;' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
						E('span', { 'style': 'font-size:var(--xui-text-sm);font-weight:500;color:var(--obs-text2);min-width:170px;' }, 'Перезапись TTL (rewrite_ttl)'),
						E('input', {
							'type': 'number',
							'min': '0',
							'max': '86400',
							'class': 'xui-input obs-inp obs-mono',
							'style': 'width:96px;',
							'value': String(draft.dns_rewrite_ttl),
							'input': function(ev) { draft.dns_rewrite_ttl = ev.target.value === '' ? '' : Number(ev.target.value); }
						}),
						E('span', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, 'сек (0 = выкл)')
					].concat(DNS_REWRITE_TTL_CHIPS.map(function(val) {
						return E('button', {
							'type': 'button',
							'class': 'xui-chip obs-mono',
							'aria-pressed': Number(draft.dns_rewrite_ttl) === val ? 'true' : 'false',
							'click': function() {
								draft.dns_rewrite_ttl = val;
								rerender();
							}
						}, val === 0 ? '0 (выкл)' : (val + 's'));
					}))),
					E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, 'Принудительно задаёт TTL ответов в правилах маршрутизации DNS sing-box (0..86400, 0 = оставлять TTL от апстрима).')
				]),
				// dns_timeout (1.14+)
				E('div', { 'style': 'display:flex;flex-direction:column;gap:6px;' }, utils.notNull([
					E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
						E('span', { 'style': 'display:flex;align-items:center;gap:6px;font-size:var(--xui-text-sm);font-weight:500;color:var(--obs-text2);min-width:170px;' }, [
							E('span', {}, 'Таймаут DNS (dns.timeout)'),
							makeVersionBadge('1.14+', engVer.v14)
						]),
						E('input', {
							'type': 'number',
							'min': '0',
							'max': '60',
							'class': 'xui-input obs-inp obs-mono',
							'style': 'width:84px;',
							'value': String(draft.dns_timeout),
							'input': function(ev) { draft.dns_timeout = ev.target.value === '' ? '' : Number(ev.target.value); }
						}),
						E('span', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, 'сек (0 = по умолчанию)')
					].concat(DNS_TIMEOUT_CHIPS.map(function(val) {
						return E('button', {
							'type': 'button',
							'class': 'xui-chip obs-mono',
							'aria-pressed': Number(draft.dns_timeout) === val ? 'true' : 'false',
							'click': function() {
								draft.dns_timeout = val;
								rerender();
							}
						}, val === 0 ? 'Авто' : (val + 's'));
					}))),
					(Number(draft.dns_timeout) > 0 && engVer.known && !engVer.v14)
						? makeWarnBox('Параметр dns.timeout требует sing-box 1.14+ (сейчас установлен ' + engVer.raw + ') и будет проигнорирован.')
						: null
				]))
			])),
			// EDNS0 Client Subnet
			E('div', { 'style': 'display:flex;flex-direction:column;gap:8px;padding-top:10px;border-top:1px solid var(--obs-line);' }, [
				E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;' }, [
					E('span', { 'style': 'font-size:var(--xui-text-sm);font-weight:500;color:var(--obs-text2);min-width:170px;' }, 'EDNS0 Client Subnet'),
					E('input', {
						'type': 'text',
						'class': 'xui-input obs-inp obs-mono',
						'style': 'width:220px;',
						'placeholder': '1.2.3.0/24',
						'value': draft.dns_client_subnet,
						'input': function(ev) { draft.dns_client_subnet = ev.target.value; }
					})
				]),
				E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, 'Подсеть client_subnet (CIDR), передаваемая DNS-серверу для точной CDN-геолокации. Обычно оставляют пустым.'),
				E('div', { 'style': 'display:flex;align-items:flex-start;gap:12px;' }, [
					makeSwitch(draft.dns_ecs_auto, function(v) { draft.dns_ecs_auto = v; }, 'Определять подсеть автоматически'),
					E('div', {}, [
						E('div', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, 'Определять подсеть автоматически'),
						E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);margin-top:2px;' }, 'Панель возьмёт внешний адрес роутера — даже за NAT провайдера — и подставит его как ECS.')
					])
				])
			]),
			// Fake IP pool (IPv4 + IPv6) + FakeIP exclusions
			E('div', { 'style': 'display:flex;flex-direction:column;gap:10px;padding-top:10px;border-top:1px solid var(--obs-line);' }, utils.notNull([
				E('div', { 'style': 'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;' }, [
					E('div', { 'style': 'font-size:var(--xui-text-md);font-weight:600;color:var(--obs-text);' }, 'Режим FakeIP / Real-IP'),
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
				E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);line-height:1.45;' }, 'В режиме FakeIP sing-box выдаёт устройствам подставные адреса для проксируемых сайтов (ускоряет подключение и предотвращает DNS-утечки). 198.18.0.0/15 и fc00::/18 отведены специально для этого.'),
				draft.dns_mode === 'fakeip' ? E('div', { 'style': 'display:flex;flex-direction:column;gap:10px;' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;' }, utils.notNull([
						E('span', { 'style': 'font-size:var(--xui-text-sm);font-weight:500;color:var(--obs-text2);min-width:170px;' }, 'FakeIP IPv4 (inet4_range)'),
						fakePoolSeg,
						draft.fakeip_custom ? E('input', {
							'type': 'text',
							'class': 'xui-input obs-inp obs-mono',
							'style': 'width:170px;',
							'placeholder': '198.18.0.0/15',
							'value': draft.fakeip_range,
							'input': function(ev) { draft.fakeip_range = ev.target.value; }
						}) : null
					])),
					E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;' }, [
						E('span', { 'style': 'font-size:var(--xui-text-sm);font-weight:500;color:var(--obs-text2);min-width:170px;' }, 'FakeIP IPv6 (inet6_range)'),
						E('input', {
							'type': 'text',
							'class': 'xui-input obs-inp obs-mono',
							'style': 'width:200px;',
							'placeholder': 'fc00::/18',
							'value': draft.dns_fakeip_v6,
							'input': function(ev) { draft.dns_fakeip_v6 = ev.target.value; }
						}),
						E('span', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, 'по умолчанию fc00::/18')
					]),
					E('div', { 'style': 'display:flex;flex-direction:column;gap:6px;margin-top:4px;' }, [
						E('div', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, 'Исключения из FakeIP (dns_fakeip_exclude_domains)'),
						E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);line-height:1.4;' }, 'Домены (по одному на строку), которые не должны получать FakeIP — всегда резолвятся в реальный IP через основной DNS (например, STUN, NTP, VoIP, игровые сервисы).'),
						E('textarea', {
							'class': 'xui-input obs-inp obs-mono',
							'rows': '3',
							'style': 'font-size:var(--xui-text-sm);width:100%;min-height:74px;',
							'placeholder': 'stun.l.google.com\npool.ntp.org\ntime.windows.com',
							'input': function(ev) { draft.dns_fakeip_exclude_domains = ev.target.value; }
						}, draft.dns_fakeip_exclude_domains)
					])
				]) : null
			]))
		])) : null
	]));

	// 4. Collapsible Custom Split-DNS Overrides, Static Hosts & Zone Forwards Card
	var proxyDomCount = parseDomainLines(draft.dns_force_proxy_domains).length;
	var directDomCount = parseDomainLines(draft.dns_force_direct_domains).length;
	var hostsCount = draft.dns_custom_hosts.length;
	var zoneCount = String(draft.dns_zone_forwards || '').split(/\r?\n/).map(function(x) { return x.trim(); }).filter(Boolean).length;

	var rulesBadges = [];
	if (proxyDomCount) rulesBadges.push('Proxy: ' + proxyDomCount);
	if (directDomCount) rulesBadges.push('Direct: ' + directDomCount);
	if (hostsCount) rulesBadges.push('Hosts: ' + hostsCount);
	if (zoneCount) rulesBadges.push('Зоны: ' + zoneCount);
	var rulesSummary = rulesBadges.length ? rulesBadges.join(' · ') : 'Split-DNS · Hosts · Зоны';

	var newHostDomInput = E('input', {
		'type': 'text',
		'class': 'xui-input obs-inp obs-mono',
		'style': 'flex:1;min-width:160px;',
		'placeholder': 'Домен: nas.lan',
		'value': draft.new_host_domain,
		'input': function(ev) { draft.new_host_domain = ev.target.value; }
	});
	var newHostIpInput = E('input', {
		'type': 'text',
		'class': 'xui-input obs-inp obs-mono',
		'style': 'flex:1;min-width:140px;',
		'placeholder': 'IP: 192.168.1.50',
		'value': draft.new_host_ip,
		'input': function(ev) { draft.new_host_ip = ev.target.value; }
	});
	var onHostKeydown = function(ev) {
		if (ev.key === 'Enter') {
			ev.preventDefault();
			addHostEntry();
		}
	};
	newHostDomInput.addEventListener('keydown', onHostKeydown);
	newHostIpInput.addEventListener('keydown', onHostKeydown);

	var hostRows = draft.dns_custom_hosts.map(function(entry, idx) {
		return E('div', {
			'class': 'xui-dns-order-row',
			'style': 'padding:7px 10px;'
		}, [
			E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0;' }, [
				E('span', { 'class': 'obs-mono', 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, entry.domain),
				E('span', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, '→'),
				E('span', { 'class': 'xui-tag direct obs-mono' }, entry.ip)
			]),
			E('button', {
				'type': 'button',
				'class': 'xui-icon-btn',
				'title': 'Удалить запись',
				'click': function() { removeHostEntry(idx); }
			}, '×')
		]);
	});

	var rulesCard = E('div', { 'class': 'xui-collapse' }, utils.notNull([
		E('button', {
			'type': 'button',
			'class': 'xui-collapse-head',
			'aria-expanded': rulesOpen ? 'true' : 'false',
			'click': function() {
				state.proxyDnsRulesOpen = !rulesOpen;
				rerender();
			}
		}, [
			E('span', {}, 'Доменные правила DNS и статические записи (Hosts)'),
			E('span', { 'class': 'xui-toolbar-right' }, [
				E('span', { 'class': 'xui-tag ' + (rulesBadges.length ? 'net' : 'muted') }, rulesSummary),
				E('span', { 'class': 'xui-collapse-marker', 'aria-hidden': 'true' }, rulesOpen ? '▴' : '▾')
			])
		]),
		rulesOpen ? E('div', { 'class': 'xui-collapse-body', 'style': 'display:flex;flex-direction:column;gap:16px;' }, [
			// Force proxy domains + Force direct domains side by side on wide screens
			E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;' }, [
				E('div', { 'style': 'display:flex;flex-direction:column;gap:6px;' }, [
					E('div', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, 'Всегда через Proxy / Remote DNS'),
					E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);line-height:1.4;' }, 'Доменные суффиксы (по одному на строку), которые всегда резолвятся через удалённый DNS / FakeIP.'),
					E('textarea', {
						'class': 'xui-input obs-inp obs-mono',
						'rows': '4',
						'style': 'font-size:var(--xui-text-sm);width:100%;min-height:88px;',
						'placeholder': 'openai.com\nclaude.ai\ninstagram.com',
						'input': function(ev) { draft.dns_force_proxy_domains = ev.target.value; }
					}, draft.dns_force_proxy_domains)
				]),
				E('div', { 'style': 'display:flex;flex-direction:column;gap:6px;' }, [
					E('div', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, 'Всегда напрямую через локальный DNS (ISP)'),
					E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);line-height:1.4;' }, 'Доменные суффиксы (по одному на строку), которые всегда резолвятся напрямую через DNS провайдера.'),
					E('textarea', {
						'class': 'xui-input obs-inp obs-mono',
						'rows': '4',
						'style': 'font-size:var(--xui-text-sm);width:100%;min-height:88px;',
						'placeholder': 'gosuslugi.ru\nsberbank.ru\nlocal.corp',
						'input': function(ev) { draft.dns_force_direct_domains = ev.target.value; }
					}, draft.dns_force_direct_domains)
				])
			]),
			// Static DNS Hosts (sing-box hosts server)
			E('div', { 'style': 'display:flex;flex-direction:column;gap:8px;padding-top:10px;border-top:1px solid var(--obs-line);' }, utils.notNull([
				E('div', { 'style': 'font-size:var(--xui-text-md);font-weight:600;color:var(--obs-text);' }, 'Статические DNS-записи (sing-box hosts)'),
				E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);line-height:1.45;' }, 'Локальные сопоставления домен → IPv4/IPv6 (аналог /etc/hosts внутри sing-box). Имеют наивысший приоритет при резолве.'),
				hostRows.length
					? E('div', { 'style': 'display:flex;flex-direction:column;gap:6px;' }, hostRows)
					: E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);font-style:italic;' }, 'Статические записи не заданы.'),
				E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;max-width:620px;margin-top:2px;' }, [
					newHostDomInput,
					newHostIpInput,
					E('button', {
						'type': 'button',
						'class': 'xui-btn',
						'click': addHostEntry
					}, '+ Добавить')
				])
			])),
			// Zone forwards
			E('div', { 'style': 'display:flex;flex-direction:column;gap:6px;padding-top:10px;border-top:1px solid var(--obs-line);' }, [
				E('div', { 'style': 'font-size:var(--xui-text-md);font-weight:600;color:var(--obs-text);' }, 'Пересылка по зонам (Zone Forwards)'),
				E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, 'Домены этих зон роутер спросит у указанного DNS напрямую, мимо прокси. По строке на зону: «зона сервер».'),
				E('textarea', {
					'class': 'xui-input obs-inp obs-mono',
					'rows': '3',
					'style': 'font-size:var(--xui-text-sm);width:100%;min-height:74px;',
					'placeholder': 'corp.local 10.0.0.53\nlan 192.168.1.1',
					'input': function(ev) { draft.dns_zone_forwards = ev.target.value; }
				}, draft.dns_zone_forwards),
				E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, 'Зоны ru, su и рф задаются выбором «Российские сайты» выше — здесь их писать не нужно.')
			])
		]) : null
	]));

	// 5. Collapsible DNS Diagnostic Tools Card (Live Lookup & Cache Flush)
	if (!state.proxyDnsLookupQtype) state.proxyDnsLookupQtype = 'A';
	if (!state.proxyDnsLookupTarget) state.proxyDnsLookupTarget = 'singbox';
	if (state.proxyDnsLookupDomain == null) state.proxyDnsLookupDomain = '';

	var lookupBusy = !!state.proxyDnsLookupBusy;
	var flushBusy = !!state.proxyDnsFlushBusy;
	var lookupRes = state.proxyDnsLookupResult || null;
	var lookupErr = state.proxyDnsLookupError || null;

	function runDnsLookup() {
		if (lookupBusy) return;
		var dom = String(state.proxyDnsLookupDomain || '').trim().replace(/\.+$/, '');
		if (!dom) {
			ui.addNotification(null, E('p', 'Введите домен для проверки DNS'), 'warning');
			return;
		}
		if (/\s/.test(dom) || !isValidHostname(dom)) {
			ui.addNotification(null, E('p', 'Некорректное имя домена: ' + dom), 'warning');
			return;
		}
		state.proxyDnsLookupDomain = dom;
		state.proxyDnsLookupBusy = true;
		state.proxyDnsLookupError = null;
		state.proxyDnsLookupRawOpen = false;
		rerender();

		truba_api.testDnsLookup(dom, state.proxyDnsLookupQtype, state.proxyDnsLookupTarget).then(function(res) {
			state.proxyDnsLookupBusy = false;
			if (!res || typeof res !== 'object') {
				state.proxyDnsLookupResult = null;
				state.proxyDnsLookupError = 'Пустой ответ от testDnsLookup';
			} else {
				state.proxyDnsLookupResult = res;
				if (res.ok === false) {
					state.proxyDnsLookupError = res.error || 'Ошибка DNS-запроса';
				}
			}
			if (ctx.root && ctx.root.isConnected) rerender();
		}).catch(function(err) {
			state.proxyDnsLookupBusy = false;
			state.proxyDnsLookupResult = null;
			state.proxyDnsLookupError = (err && (err.detail || err.message)) || String(err || 'Ошибка RPC testDnsLookup');
			if (ctx.root && ctx.root.isConnected) rerender();
		});
	}

	function runFlushCache(clearFakeip) {
		if (flushBusy) return;
		state.proxyDnsFlushBusy = true;
		state.proxyDnsFlushMode = clearFakeip ? 'fakeip' : 'dnsmasq';
		rerender();

		truba_api.flushDnsCache(!!clearFakeip).then(function(res) {
			state.proxyDnsFlushBusy = false;
			state.proxyDnsFlushMode = '';
			if (!res || res.ok === false) {
				var errMsg = (res && (res.error || res.detail)) || 'неизвестная ошибка';
				ui.addNotification(null, E('p', 'Ошибка сброса DNS-кэша: ' + errMsg), 'danger');
			} else {
				var parts = [];
				if (res.dnsmasq_flushed) parts.push('dnsmasq очищен');
				if (res.fakeip_cleared) parts.push('FakeIP (cache.db) удалён');
				if (res.restarted) parts.push('ядро перезапущено');
				var msg = parts.length
					? ('Сброс кэша выполнен: ' + parts.join(', '))
					: (clearFakeip ? 'Кэш DNS и FakeIP сброшены' : 'Кэш dnsmasq сброшен');
				ui.addNotification(null, E('p', msg), 'info');
				if (clearFakeip && typeof h.fetchTrubaStatus === 'function')
					h.fetchTrubaStatus(true);
			}
			if (ctx.root && ctx.root.isConnected) rerender();
		}).catch(function(err) {
			state.proxyDnsFlushBusy = false;
			state.proxyDnsFlushMode = '';
			ui.addNotification(null, E('p', 'Ошибка сброса DNS-кэша: ' + ((err && err.message) || err || '')), 'danger');
			if (ctx.root && ctx.root.isConnected) rerender();
		});
	}

	var lookupDomainInput = E('input', {
		'type': 'text',
		'class': 'xui-input obs-inp obs-mono',
		'style': 'flex:1 1 210px;min-width:170px;',
		'placeholder': 'Домен: youtube.com',
		'value': state.proxyDnsLookupDomain,
		'input': function(ev) { state.proxyDnsLookupDomain = ev.target.value; }
	});
	lookupDomainInput.addEventListener('keydown', function(ev) {
		if (ev.key === 'Enter') {
			ev.preventDefault();
			runDnsLookup();
		}
	});

	var lookupQtypeSel = E('select', {
		'class': 'xui-select obs-mono',
		'style': 'width:105px;',
		'aria-label': 'Тип DNS-записи'
	}, DNS_LOOKUP_QTYPES.map(function(qt) {
		var o = E('option', { 'value': qt }, qt);
		if (qt === state.proxyDnsLookupQtype) o.selected = true;
		return o;
	}));
	lookupQtypeSel.value = state.proxyDnsLookupQtype;
	lookupQtypeSel.addEventListener('change', function() {
		state.proxyDnsLookupQtype = lookupQtypeSel.value;
	});

	var lookupTargetSel = E('select', {
		'class': 'xui-select',
		'style': 'width:175px;',
		'aria-label': 'Цель DNS-запроса'
	}, DNS_LOOKUP_TARGETS.map(function(tg) {
		var o = E('option', { 'value': tg.id }, tg.label);
		if (tg.id === state.proxyDnsLookupTarget) o.selected = true;
		return o;
	}));
	lookupTargetSel.value = state.proxyDnsLookupTarget;
	lookupTargetSel.addEventListener('change', function() {
		state.proxyDnsLookupTarget = lookupTargetSel.value;
	});

	var lookupResultEl = null;
	if (lookupErr || lookupRes) {
		if (lookupErr || (lookupRes && lookupRes.ok === false)) {
			var errText = lookupErr || (lookupRes && lookupRes.error) || 'Ошибка выполнения DNS-запроса';
			var errDetail = (lookupRes && lookupRes.detail) ? (' — ' + lookupRes.detail) : '';
			lookupResultEl = E('div', { 'style': 'display:flex;flex-direction:column;gap:8px;' }, utils.notNull([
				E('div', { 'class': 'xui-alert err' }, [
					icons.svg('alert', { size: 15, class: 'obs-inline-icon' }),
					E('div', {}, errText + errDetail)
				]),
				(lookupRes && lookupRes.raw_output) ? E('div', { 'style': 'display:flex;flex-direction:column;gap:6px;' }, utils.notNull([
					E('div', {}, E('button', {
						'type': 'button',
						'class': 'xui-btn sm ghost',
						'click': function() {
							state.proxyDnsLookupRawOpen = !state.proxyDnsLookupRawOpen;
							rerender();
						}
					}, [
						icons.svg(state.proxyDnsLookupRawOpen ? 'chevronUp' : 'chevronDown', { size: 13, class: 'obs-inline-icon' }),
						state.proxyDnsLookupRawOpen ? 'Скрыть сырой вывод' : 'Показать сырой вывод'
					])),
					state.proxyDnsLookupRawOpen ? E('pre', {
						'class': 'obs-mono',
						'style': 'margin:0;padding:10px;border-radius:6px;background:var(--obs-bg2);border:1px solid var(--obs-line);font-size:var(--xui-text-xs);overflow:auto;max-height:220px;white-space:pre-wrap;word-break:break-word;'
					}, String(lookupRes.raw_output)) : null
				])) : null
			]));
		} else if (lookupRes) {
			var rcodeStr = String(lookupRes.rcode || 'UNKNOWN').toUpperCase();
			var rcodeCls = rcodeStr === 'NOERROR' ? 'direct' : ((rcodeStr === 'NXDOMAIN' || rcodeStr === 'REFUSED' || rcodeStr === 'SERVFAIL') ? 'block' : 'warn');
			var answers = Array.isArray(lookupRes.answers) ? lookupRes.answers : [];
			var metaTags = [
				E('span', { 'class': 'xui-tag ' + rcodeCls + ' obs-mono' }, rcodeStr)
			];
			if (lookupRes.elapsed_ms != null) {
				metaTags.push(E('span', { 'class': 'xui-tag net obs-mono' }, String(lookupRes.elapsed_ms) + ' ms'));
			}
			if (lookupRes.is_fakeip) {
				metaTags.push(E('span', { 'class': 'xui-tag tls' }, 'FakeIP'));
			}
			if (lookupRes.target || lookupRes.method) {
				var tmLabel = (lookupRes.target || '') + (lookupRes.method ? (' · ' + lookupRes.method) : '');
				metaTags.push(E('span', { 'class': 'xui-tag muted obs-mono' }, tmLabel));
			}

			var answerRows = answers.length ? answers.map(function(ans) {
				var rec = (ans && typeof ans === 'object')
					? ans
					: { type: lookupRes.qtype || 'A', data: String(ans == null ? '' : ans), ttl: null };
				return E('div', {
					'class': 'xui-dns-order-row',
					'style': 'padding:6px 10px;'
				}, [
					E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;' }, [
						E('span', { 'class': 'xui-tag net obs-mono' }, String(rec.type || lookupRes.qtype || 'A')),
						E('span', { 'class': 'obs-mono', 'style': 'font-size:var(--xui-text-sm);color:var(--obs-text);word-break:break-all;' }, String(rec.data || ''))
					]),
					(rec.ttl != null && rec.ttl !== '')
						? E('span', { 'class': 'xui-tag muted obs-mono' }, 'TTL ' + String(rec.ttl) + 's')
						: E('span', {})
				]);
			}) : [
				E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);font-style:italic;' }, 'Записи в ответе отсутствуют.')
			];

			lookupResultEl = E('div', {
				'style': 'display:flex;flex-direction:column;gap:8px;padding:10px;border-radius:8px;background:var(--obs-bg2);border:1px solid var(--obs-line);'
			}, utils.notNull([
				E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' }, [
					E('span', { 'class': 'obs-mono', 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);margin-right:4px;' },
						String(lookupRes.domain || state.proxyDnsLookupDomain) + ' (' + String(lookupRes.qtype || state.proxyDnsLookupQtype) + ')')
				].concat(metaTags)),
				E('div', { 'style': 'display:flex;flex-direction:column;gap:5px;' }, answerRows),
				lookupRes.raw_output ? E('div', { 'style': 'display:flex;flex-direction:column;gap:6px;' }, utils.notNull([
					E('div', {}, E('button', {
						'type': 'button',
						'class': 'xui-btn sm ghost',
						'click': function() {
							state.proxyDnsLookupRawOpen = !state.proxyDnsLookupRawOpen;
							rerender();
						}
					}, [
						icons.svg(state.proxyDnsLookupRawOpen ? 'chevronUp' : 'chevronDown', { size: 13, class: 'obs-inline-icon' }),
						state.proxyDnsLookupRawOpen ? 'Скрыть сырой вывод' : 'Показать сырой вывод'
					])),
					state.proxyDnsLookupRawOpen ? E('pre', {
						'class': 'obs-mono',
						'style': 'margin:0;padding:10px;border-radius:6px;background:var(--obs-bg1);border:1px solid var(--obs-line);font-size:var(--xui-text-xs);overflow:auto;max-height:220px;white-space:pre-wrap;word-break:break-word;'
					}, String(lookupRes.raw_output)) : null
				])) : null
			]));
		}
	}

	var flushFakeipBusy = flushBusy && state.proxyDnsFlushMode === 'fakeip';
	var flushDnsmasqBusy = flushBusy && state.proxyDnsFlushMode === 'dnsmasq';
	var flushFakeipBtn = flushFakeipBusy
		? E('button', {
			'type': 'button',
			'class': 'xui-btn danger is-busy',
			'disabled': 'disabled',
			'aria-busy': 'true',
			'style': BUSY_BTN_STYLE
		}, [icons.svg('spinner', { size: 13, class: 'obs-inline-icon obs-icon-spin' }), 'Сброс FakeIP и перезапуск...'])
		: (ctx.renderConfirmBtn ? ctx.renderConfirmBtn({
			key: 'truba_dns_flush_fakeip',
			label: 'Сбросить кэш + FakeIP (перезапуск ядра)',
			promptText: 'Очистить cache.db (FakeIP) и перезапустить sing-box?',
			btnClass: 'xui-btn danger',
			disabled: flushBusy,
			title: 'Удалит кэш dnsmasq и cache.db (FakeIP), затем перезапустит ядро sing-box',
			onConfirm: function() { runFlushCache(true); }
		}) : E('button', {
			'type': 'button',
			'class': 'xui-btn danger',
			'disabled': flushBusy ? 'disabled' : null,
			'click': function() {
				if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
					if (!window.confirm('Очистить cache.db (FakeIP) и перезапустить ядро sing-box?')) return;
				}
				runFlushCache(true);
			}
		}, [icons.svg('refresh', { size: 13, class: 'obs-inline-icon' }), 'Сбросить кэш + FakeIP (перезапуск ядра)']));

	var toolsCard = E('div', { 'class': 'xui-collapse' }, utils.notNull([
		E('button', {
			'type': 'button',
			'class': 'xui-collapse-head',
			'aria-expanded': toolsOpen ? 'true' : 'false',
			'click': function() {
				state.proxyDnsToolsOpen = !toolsOpen;
				rerender();
			}
		}, [
			E('span', {}, 'Инструменты DNS-диагностики (Live Lookup и сброс кэша)'),
			E('span', { 'class': 'xui-toolbar-right' }, [
				E('span', { 'class': 'xui-tag muted' }, lookupRes && lookupRes.ok ? (String(lookupRes.rcode || 'OK') + ' · ' + (lookupRes.elapsed_ms || 0) + ' ms') : 'Lookup · Кэш'),
				E('span', { 'class': 'xui-collapse-marker', 'aria-hidden': 'true' }, toolsOpen ? '▴' : '▾')
			])
		]),
		toolsOpen ? E('div', { 'class': 'xui-collapse-body', 'style': 'display:flex;flex-direction:column;gap:16px;' }, [
			// Live DNS Lookup
			E('div', { 'style': 'display:flex;flex-direction:column;gap:10px;' }, utils.notNull([
				E('div', { 'style': 'font-size:var(--xui-text-md);font-weight:600;color:var(--obs-text);' }, 'Live DNS Lookup'),
				E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);line-height:1.4;' }, 'Проверка резолва домена напрямую с роутера через ядро sing-box, dnsmasq или внешний DNS.'),
				E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
					lookupDomainInput,
					lookupQtypeSel,
					lookupTargetSel,
					E('button', {
						'type': 'button',
						'class': 'xui-btn primary' + (lookupBusy ? ' is-busy' : ''),
						'disabled': lookupBusy ? 'disabled' : null,
						'aria-busy': lookupBusy ? 'true' : null,
						'style': lookupBusy ? BUSY_BTN_STYLE : null,
						'click': runDnsLookup
					}, [
						icons.svg(lookupBusy ? 'spinner' : 'search', { size: 13, class: 'obs-inline-icon' + (lookupBusy ? ' obs-icon-spin' : '') }),
						lookupBusy ? 'Запрос...' : 'Проверить DNS'
					])
				]),
				lookupResultEl
			])),
			// Cache Flush
			E('div', { 'style': 'display:flex;flex-direction:column;gap:10px;padding-top:10px;border-top:1px solid var(--obs-line);' }, [
				E('div', { 'style': 'font-size:var(--xui-text-md);font-weight:600;color:var(--obs-text);' }, 'Сброс DNS-кэша'),
				E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);line-height:1.4;' }, 'Быстрая очистка кэша dnsmasq или полный сброс с удалением таблицы FakeIP (cache.db) и перезапуском sing-box.'),
				E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
					E('button', {
						'type': 'button',
						'class': 'xui-btn' + (flushDnsmasqBusy ? ' is-busy' : ''),
						'disabled': flushBusy ? 'disabled' : null,
						'aria-busy': flushDnsmasqBusy ? 'true' : null,
						'style': flushDnsmasqBusy ? BUSY_BTN_STYLE : null,
						'click': function() { runFlushCache(false); }
					}, [
						icons.svg(flushDnsmasqBusy ? 'spinner' : 'refresh', { size: 13, class: 'obs-inline-icon' + (flushDnsmasqBusy ? ' obs-icon-spin' : '') }),
						flushDnsmasqBusy ? 'Сброс dnsmasq...' : 'Сбросить кэш dnsmasq'
					]),
					flushFakeipBtn
				])
			])
		]) : null
	]));

	// Action bar with live progress indicator
	var dnsApplyBusy = !!((state.proxyDnsSaving && state.proxyDnsSavingApply) || (state.trubaActionBusy && state.trubaActionOp === 'apply'));
	var dnsSaveOnlyBusy = !!(state.proxyDnsSaving && !state.proxyDnsSavingApply);
	var footerBar = E('div', { 'class': 'xui-settings-actions' }, [
		E('div', { 'class': 'xui-toolbar-left', 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;' }, [
			E('span', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);' }, 'Выбрано серверов: ' + draft.dns_servers.length + ' · ' + protoTitle),
			E('span', {
				'class': 'xui-tag net',
				'data-dns-apply-status': '1',
				'style': state.proxyDnsSaving && state.proxyDnsApplyStep ? 'display:inline-flex;' : 'display:none;'
			}, state.proxyDnsApplyStep || '')
		]),
		E('div', { 'class': 'xui-toolbar-right' }, [
			E('button', {
				'type': 'button',
				'class': 'xui-btn ghost' + (dnsSaveOnlyBusy ? ' is-busy' : ''),
				'data-dns-save-btn': '1',
				'disabled': (state.proxyDnsSaving || state.trubaActionBusy) ? 'disabled' : null,
				'aria-busy': dnsSaveOnlyBusy ? 'true' : null,
				'style': dnsSaveOnlyBusy ? BUSY_BTN_STYLE : null,
				'click': function() { saveDns(false); }
			}, 'Сохранить'),
			E('button', {
				'type': 'button',
				'class': 'xui-btn primary' + (dnsApplyBusy ? ' is-busy' : ''),
				'data-dns-apply-btn': '1',
				'disabled': (state.proxyDnsSaving || state.trubaActionBusy) ? 'disabled' : null,
				'aria-busy': dnsApplyBusy ? 'true' : null,
				'style': dnsApplyBusy ? BUSY_BTN_STYLE : null,
				'click': function() { saveDns(true); }
			}, 'Сохранить и применить')
		])
	]);

	return E('div', { 'class': 'xui-wrap' }, [
		serversCard,
		policyCard,
		adblockCard,
		engineCard,
		rulesCard,
		toolsCard,
		footerBar
	]);
}

return baseclass.extend({
	buildProxyDnsPanel: buildProxyDnsPanel
});
