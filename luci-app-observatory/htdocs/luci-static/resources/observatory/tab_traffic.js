'use strict';
'require baseclass';
'require observatory.utils as utils';

var SVG_NS = 'http://www.w3.org/2000/svg';

var SK_CATS = [
	{ id: 'video',   label: 'Видео / стриминг', color: 'var(--obs-cyan)' },
	{ id: 'msg',     label: 'Мессенджеры',      color: 'var(--obs-mint)' },
	{ id: 'dev',     label: 'Работа / dev',     color: 'var(--obs-magenta)' },
	{ id: 'updates', label: 'Обновления / CDN', color: 'var(--obs-amber)' },
	{ id: 'iot',     label: 'IoT / телеметрия', color: 'var(--obs-red)' },
	{ id: 'proxy',   label: 'Прокси / VPN',     color: 'var(--obs-text)' },
	{ id: 'other',   label: 'Прочее',           color: 'var(--obs-text2)' }
];

var RANGE_LABELS = {
	live: 'live',
	'1h': '1 час',
	'24h': '24 часа',
	'7d': '7 дней'
};

var SERVICE_DOMAIN_GROUPS = [
	{ re: /(?:^|\.)(youtube\.com|youtu\.be|googlevideo\.com|ytimg\.com|yt3\.ggpht\.com)$/, label: 'YouTube / Google Video', cat: 'video' },
	{ re: /(?:^|\.)(twitch\.tv|ttvnw\.net|jtvnw\.net)$/, label: 'Twitch', cat: 'video' },
	{ re: /(?:^|\.)(netflix\.com|nflxvideo\.net|nflximg\.net|nflxso\.net)$/, label: 'Netflix', cat: 'video' },
	{ re: /(?:^|\.)(vkvideo\.ru|rutube\.ru)$/, label: 'VK Video / Rutube', cat: 'video' },
	{ re: /(?:^|\.)(spotify\.com|scdn\.co|spotifycdn\.com)$/, label: 'Spotify', cat: 'video' },
	{ re: /(?:^|\.)(telegram\.org|t\.me|tdesktop\.com|telegra\.ph|telesco\.pe)$/, label: 'Telegram', cat: 'msg' },
	{ re: /(?:^|\.)(whatsapp\.com|whatsapp\.net)$/, label: 'WhatsApp', cat: 'msg' },
	{ re: /(?:^|\.)(discord\.com|discordapp\.com|discordapp\.net|discord\.gg)$/, label: 'Discord', cat: 'msg' },
	{ re: /(?:^|\.)(signal\.org|whispersystems\.org)$/, label: 'Signal', cat: 'msg' },
	{ re: /(?:^|\.)(github\.com|githubusercontent\.com|githubassets\.com|github\.io)$/, label: 'GitHub', cat: 'dev' },
	{ re: /(?:^|\.)(gitlab\.com|gitlab-static\.net)$/, label: 'GitLab', cat: 'dev' },
	{ re: /(?:^|\.)(docker\.com|docker\.io|ghcr\.io)$/, label: 'Docker / Registry', cat: 'dev' },
	{ re: /(?:^|\.)(openai\.com|chatgpt\.com|anthropic\.com|claude\.ai)$/, label: 'AI / LLM API', cat: 'dev' },
	{ re: /(?:^|\.)(cloudflare\.com|cloudflare-dns\.com|cloudflareinsights\.com|workers\.dev)$/, label: 'Cloudflare', cat: 'updates' },
	{ re: /(?:^|\.)(windowsupdate\.com|update\.microsoft\.com|delivery\.mp\.microsoft\.com)$/, label: 'Windows Update', cat: 'updates' },
	{ re: /(?:^|\.)(swscan\.apple\.com|swcdn\.apple\.com|mzstatic\.com|icloud\.com)$/, label: 'Apple / iCloud', cat: 'updates' },
	{ re: /(?:^|\.)(ubuntu\.com|canonical\.com|debian\.org|openwrt\.org)$/, label: 'OS / OpenWrt Repos', cat: 'updates' },
	{ re: /(?:^|\.)(steampowered\.com|steamstatic\.com|steamcontent\.com)$/, label: 'Steam CDN', cat: 'updates' }
];

function svgEl(tag, attrs, children) {
	var el = document.createElementNS(SVG_NS, tag);
	if (attrs) {
		Object.keys(attrs).forEach(function(k) {
			if (attrs[k] != null) el.setAttribute(k, String(attrs[k]));
		});
	}
	if (Array.isArray(children)) {
		children.forEach(function(c) { if (c) el.appendChild(c); });
	}
	return el;
}

function isPrivateOrLocalIp(ip) {
	if (!ip) return false;
	var s = String(ip).split('/')[0].trim();
	return /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fe80:|fc00:|fd00:)/.test(s);
}

function normalizeRootDomain(dom) {
	var d = String(dom || '').trim().toLowerCase().replace(/\.+$/, '');
	if (!d) return '';
	var parts = d.split('.');
	if (parts.length <= 2) return d;
	var sld = parts[parts.length - 2];
	var tld = parts[parts.length - 1];
	if (parts.length >= 3 && tld.length === 2 && /^(co|com|org|net|gov|edu|ac)$/.test(sld)) {
		return parts.slice(-3).join('.');
	}
	return parts.slice(-2).join('.');
}

function classifyFlow(f) {
	var dom = String(f.domain || '').toLowerCase();
	var svc = String(f.service || '').toLowerCase();
	var rule = String(f.clash_rule || '').toLowerCase();
	var chain = String(f.proxy_chain || '').toLowerCase();
	var eg = String(f.egress_dev || '').toLowerCase();
	var cname = String(f.clientName || '').toLowerCase();
	var port = Number(f.port) || 0;

	for (var gi = 0; gi < SERVICE_DOMAIN_GROUPS.length; gi++) {
		if (dom && SERVICE_DOMAIN_GROUPS[gi].re.test(dom))
			return SERVICE_DOMAIN_GROUPS[gi].cat;
	}

	if (/(youtube|googlevideo|ytimg|youtu\.be|twitch|ttvnw|netflix|nflx|vkvideo|rutube|kinopoisk|ivi\.|okko|vimeo|tiktok|bytedance|plex|jellyfin|emby|spotify|scdn\.co|hls|rtsp|rtmp|stream)/.test(dom + ' ' + svc + ' ' + rule)) {
		return 'video';
	}
	if (/(telegram|t\.me|tdesktop|whatsapp|signal\.org|discord|slack|skype|teams\.microsoft|zoom\.us|viber|facetime|matrix\.org|element\.io|vk\.me)/.test(dom + ' ' + svc + ' ' + rule) ||
		port === 5222 || port === 5223 || port === 5228 || port === 3478 || port === 3479) {
		return 'msg';
	}
	if (/(github|gitlab|bitbucket|npmjs|yarnpkg|pypi|crates\.io|docker|ghcr\.io|gcr\.io|quay\.io|stackoverflow|atlassian|jira|confluence|notion|linear\.app|figma|vercel|netlify|heroku|digitalocean|amazonaws|console\.cloud|azure|openai|anthropic|claude|chatgpt|jetbrains|visualstudio|vscode|ssh|git|sftp|rdp|vnc)/.test(dom + ' ' + svc + ' ' + rule) ||
		port === 22 || port === 2222 || port === 3389 || port === 5900 || port === 9418 || port === 6443) {
		return 'dev';
	}
	if (/(windowsupdate|update\.microsoft|msftconnecttest|swscan\.apple|swcdn\.apple|itunes\.apple|icloud|mzstatic|ubuntu|canonical|debian|archlinux|fedoraproject|openwrt|snapcraft|cloudflare|fastly|akamai|akamaized|edgecast|cloudfront|cdn|jsdelivr|unpkg|gvt1\.com|gvt2\.com|play\.googleapis|steam|epicgames)/.test(dom + ' ' + svc + ' ' + rule)) {
		return 'updates';
	}
	if (/(mqtt|tuya|xiaomi|mi\.com|miwifi|aqara|yeelight|roborock|sonoff|ewelink|home-assistant|smartthings|shelly|telemetry|metrics|analytics|sentry|datadog|doubleclick|googlesyndication|google-analytics|app-measurement|adservice|adguard|tracking|ntp\.|pool\.ntp|coap|ssdp|mdns)/.test(dom + ' ' + svc + ' ' + rule) ||
		port === 1883 || port === 8883 || port === 123 || port === 5683 ||
		/^(cam|iot|sensor|plug|bulb|vac|zigbee)/.test(cname)) {
		return 'iot';
	}
	if (f.via_proxy || f.is_underlay ||
		/(wireguard|openvpn|tailscale|zerotier|nordvpn|mullvad|protonvpn|vless|vmess|trojan|shadowsocks|clash|proxy|vpn)/.test(dom + ' ' + svc + ' ' + rule + ' ' + chain) ||
		/^(wg|tun|tap|ppp|ovpn|zt)/.test(eg) ||
		port === 51820 || port === 1194 || port === 1701 || port === 4500 || port === 500) {
		return 'proxy';
	}
	return 'other';
}

function resolveEndpoint(f) {
	var dom = String(f.domain || '').trim().toLowerCase().replace(/\.+$/, '');
	if (dom) {
		for (var gi = 0; gi < SERVICE_DOMAIN_GROUPS.length; gi++) {
			if (SERVICE_DOMAIN_GROUPS[gi].re.test(dom)) {
				return { label: SERVICE_DOMAIN_GROUPS[gi].label, domain: dom, isDomain: true };
			}
		}
		var rootDom = normalizeRootDomain(dom);
		return { label: rootDom || dom, domain: dom, isDomain: true };
	}
	if (f.via_proxy && (f.proxy_chain || f.proxy_name)) {
		var pLbl = String(f.proxy_chain || f.proxy_name);
		return { label: 'Proxy: ' + pLbl, domain: null, isDomain: false };
	}
	if (f.egress_dev && /^(wg|tun|tap|ovpn|zt)/.test(String(f.egress_dev).toLowerCase())) {
		return { label: 'VPN (' + f.egress_dev + ')', domain: null, isDomain: false };
	}
	var svc = String(f.service || '').trim();
	if (svc && !/^(tcp|udp|ip|ipv6|icmp)$/i.test(svc)) {
		return { label: svc, domain: null, isDomain: false };
	}
	if (f.remote_ip && isPrivateOrLocalIp(f.remote_ip)) {
		return { label: 'Локальная сеть', domain: null, isDomain: false };
	}
	if (f.remote_ip) {
		return { label: String(f.remote_ip), domain: null, isDomain: false };
	}
	return { label: 'Прочие эндпоинты', domain: null, isDomain: false };
}

function fallbackCatWeights(rawClient, label) {
	var name = String(label || '').toLowerCase();
	var isWifi = !!(rawClient && (rawClient.is_wifi || rawClient.wifi));
	var isVpn = !!(rawClient && (rawClient.entity_type === 'vpn_peer' || rawClient.conn_type === 'vpn' || (rawClient.wg_client_badge && rawClient.wg_client_badge.dev)));
	if (isVpn) return { proxy: 0.70, dev: 0.12, msg: 0.10, other: 0.08 };
	if (/^(tv|apple-tv|shield|chromecast|roku|media|kodi)/.test(name)) return { video: 0.82, updates: 0.06, iot: 0.04, other: 0.08 };
	if (/^(cam|iot|esp|shelly|tuya|sensor|vac|roborock|home)/.test(name)) return { iot: 0.78, updates: 0.06, other: 0.16 };
	if (/^(nas|server|homelab|proxmox|synology|truenas)/.test(name)) return { updates: 0.30, dev: 0.24, video: 0.16, other: 0.30 };
	if (/^(work|desktop|macbook|thinkpad|pc|dev)/.test(name)) return { dev: 0.42, video: 0.22, msg: 0.18, updates: 0.08, other: 0.10 };
	if (isWifi) return { video: 0.42, msg: 0.26, updates: 0.10, dev: 0.06, other: 0.16 };
	return { video: 0.34, msg: 0.18, dev: 0.18, updates: 0.12, other: 0.18 };
}

var FALLBACK_EP_BY_CAT = {
	video: 'Видеопотоки',
	msg: 'Мессенджеры',
	dev: 'Веб / API',
	updates: 'CDN / обновления',
	iot: 'IoT / телеметрия',
	proxy: 'Прокси / VPN',
	other: 'Прочие эндпоинты'
};

function createTrafficTab(ctx) {
	var state = ctx.state;

	function getMetricMode() {
		return state.trafficMetric === 'speed' ? 'speed' : 'bytes';
	}

	function fmtVal(val, mode) {
		return (mode === 'speed') ? utils.fmtBitsSpeed(val) : utils.fmtBytes(val);
	}

	function getRangeLabelText() {
		var r = state.obsRange || 'live';
		return RANGE_LABELS[r] || 'live';
	}

	function buildSankeyModel(mode) {
		var useBytes = (mode !== 'speed');
		var snap = state.snapshot || {};
		var topo = snap.topology || {};
		var rawClients = Array.isArray(snap.clients) ? snap.clients : [];
		var rawConns = Array.isArray(snap.connections) ? snap.connections : [];
		var rawDns = Array.isArray(snap.dns_queries) ? snap.dns_queries : [];
		var proxyConns = (state.proxyData && Array.isArray(state.proxyData.connections)) ? state.proxyData.connections : [];

		var connsByIp = {};
		rawConns.forEach(function(c) {
			if (!c || !c.client_ip) return;
			if (utils.isManagementConn && utils.isManagementConn(c, topo)) return;
			if (utils.isRouterSourceConn && utils.isRouterSourceConn(c, topo)) return;
			if (!connsByIp[c.client_ip]) connsByIp[c.client_ip] = [];
			connsByIp[c.client_ip].push(c);
		});

		var proxyByIp = {};
		proxyConns.forEach(function(p) {
			if (!p || !p.src_ip) return;
			if (!proxyByIp[p.src_ip]) proxyByIp[p.src_ip] = [];
			proxyByIp[p.src_ip].push(p);
		});

		var dnsByIp = {};
		rawDns.forEach(function(q) {
			if (!q || !q.client_ip || !q.domain || q.is_local_noise) return;
			var st = String(q.status || '').toUpperCase();
			if (st === 'BLOCKED' || st === 'NXDOMAIN' || st === 'REFUSED') return;
			if (!dnsByIp[q.client_ip]) dnsByIp[q.client_ip] = [];
			dnsByIp[q.client_ip].push(q);
		});

		var clientMap = {};
		var clientList = [];
		var totalBytesHint = 0;

		rawClients.forEach(function(c) {
			if (!c || c.is_router) return;
			if (ctx.matchesClientGlobalFilter && !ctx.matchesClientGlobalFilter(c)) return;
			var ip = c.ip || '';
			var key = ip || c.mac || c.hostname || c.name;
			if (!key) return;
			var lbl = (c.hostname && c.hostname !== ip) ? c.hostname : ((c.name && c.name !== ip) ? c.name : (ip || c.mac || 'client'));
			var cBytes = (Number(c.rx_bytes) || 0) + (Number(c.tx_bytes) || 0);
			var cBps = (Number(c.rx_bps) || 0) + (Number(c.tx_bps) || 0);
			totalBytesHint += cBytes;
			var val = useBytes ? cBytes : cBps;
			if (val <= 0 && connsByIp[ip]) {
				connsByIp[ip].forEach(function(cn) {
					val += useBytes ? ((Number(cn.rx_bytes) || 0) + (Number(cn.tx_bytes) || 0)) : ((Number(cn.rx_bps) || 0) + (Number(cn.tx_bps) || 0));
				});
			}
			var item = { id: key, label: lbl, ip: ip, val: val, raw: c };
			clientMap[key] = item;
			clientList.push(item);
		});

		if (!clientList.length && rawConns.length) {
			var synthByIp = {};
			rawConns.forEach(function(cn) {
				if (!cn || !cn.client_ip) return;
				if (utils.isManagementConn && utils.isManagementConn(cn, topo)) return;
				if (utils.isRouterSourceConn && utils.isRouterSourceConn(cn, topo)) return;
				var cip = cn.client_ip;
				if (!synthByIp[cip]) {
					synthByIp[cip] = { id: cip, label: cn.client_name || cip, ip: cip, val: 0, raw: { ip: cip, hostname: cn.client_name } };
				}
				var cv = useBytes ? ((Number(cn.rx_bytes) || 0) + (Number(cn.tx_bytes) || 0)) : ((Number(cn.rx_bps) || 0) + (Number(cn.tx_bps) || 0));
				synthByIp[cip].val += cv;
				totalBytesHint += (Number(cn.rx_bytes) || 0) + (Number(cn.tx_bytes) || 0);
			});
			Object.keys(synthByIp).forEach(function(k) { clientList.push(synthByIp[k]); });
		}

		var activeClients = clientList.filter(function(c) { return c.val > 0; });
		activeClients.sort(function(a, b) { return b.val - a.val; });

		if (!activeClients.length) {
			var hint = (!useBytes && totalBytesHint > 0)
				? 'Сейчас нет активной скорости (0 bit/s) — переключите на «по объёму»'
				: 'Нет данных о трафике клиентов для построения диаграммы';
			return { emptyHint: hint, columns: [[], [], []], links: [], catSummary: [] };
		}

		var topClients = activeClients.slice(0, 6);
		var restClients = activeClients.slice(6);

		var col0 = topClients.map(function(c, idx) {
			return {
				id: 'c:' + idx + ':' + c.id,
				label: c.label,
				total: c.val,
				clientIp: c.ip,
				clientObj: c.raw,
				isRest: false
			};
		});

		var restNode = null;
		if (restClients.length > 0) {
			var restSum = restClients.reduce(function(s, c) { return s + c.val; }, 0);
			restNode = {
				id: 'c:__rest__',
				label: 'остальные (' + restClients.length + ')',
				total: restSum,
				clientIp: null,
				clientObj: null,
				isRest: true
			};
			col0.push(restNode);
		}

		var clientBreakdown = []; // { col0Node, catId, epLabel, domain, isDomain, v }

		function collectClientFlows(c, targetNode) {
			var flows = [];
			var cConns = connsByIp[c.ip] || [];
			var cProxy = proxyByIp[c.ip] || [];
			var hasNonUnderlay = cConns.some(function(cn) { return !(utils.isUnderlayConn && utils.isUnderlayConn(cn)); });
			var hasDomainConn = false;

			cConns.forEach(function(cn) {
				if (hasNonUnderlay && utils.isUnderlayConn && utils.isUnderlayConn(cn)) return;
				if (cn.domain) hasDomainConn = true;
				var w = useBytes ? ((Number(cn.rx_bytes) || 0) + (Number(cn.tx_bytes) || 0)) : ((Number(cn.rx_bps) || 0) + (Number(cn.tx_bps) || 0));
				var cat = classifyFlow({
					domain: cn.domain,
					service: cn.service,
					clash_rule: cn.clash_rule,
					proxy_chain: cn.proxy_chain || cn.clash_chain,
					via_proxy: cn.via_proxy,
					egress_dev: cn.egress_dev,
					port: cn.remote_port,
					proto: cn.proto,
					is_underlay: utils.isUnderlayConn && utils.isUnderlayConn(cn),
					clientName: c.label
				});
				var ep = resolveEndpoint({
					domain: cn.domain,
					service: cn.service,
					proxy_chain: cn.proxy_chain || cn.clash_chain,
					proxy_name: cn.proxy_name,
					via_proxy: cn.via_proxy,
					egress_dev: cn.egress_dev,
					remote_ip: cn.remote_ip,
					port: cn.remote_port,
					proto: cn.proto
				});
				flows.push({ cat: cat, ep: ep.label, domain: ep.domain, isDomain: ep.isDomain, w: w, count: 1 });
			});

			if (cProxy.length && (!cConns.length || !hasDomainConn)) {
				var pFlows = [];
				cProxy.forEach(function(p) {
					var pw = useBytes ? ((Number(p.dl_bytes) || 0) + (Number(p.ul_bytes) || 0)) : ((Number(p.dl_bps) || 0) + (Number(p.ul_bps) || 0));
					var pDom = p.host || p.sniff_host || '';
					var pChain = (Array.isArray(p.chains) && p.chains.length) ? p.chains[p.chains.length - 1] : (p.final_node || p.outbound || '');
					var pRule = [p.rule, p.rule_payload].filter(Boolean).join(':');
					var cat = classifyFlow({
						domain: pDom,
						service: p.type,
						clash_rule: pRule,
						proxy_chain: pChain,
						via_proxy: true,
						port: p.dst_port,
						proto: p.network,
						clientName: c.label
					});
					var ep = resolveEndpoint({
						domain: pDom,
						service: p.type,
						proxy_chain: pChain,
						via_proxy: true,
						remote_ip: p.dst_ip,
						port: p.dst_port,
						proto: p.network
					});
					pFlows.push({ cat: cat, ep: ep.label, domain: ep.domain, isDomain: ep.isDomain, w: pw, count: 1 });
				});
				if (!flows.length) {
					flows = pFlows;
				} else {
					var pSum = pFlows.reduce(function(s, x) { return s + (x.w > 0 ? x.w : x.count); }, 0);
					if (pSum > 0) flows = pFlows;
				}
			}

			var wTotal = flows.reduce(function(s, x) { return s + x.w; }, 0);
			if (flows.length && wTotal <= 0) {
				flows.forEach(function(x) { x.w = x.count; });
				wTotal = flows.reduce(function(s, x) { return s + x.w; }, 0);
			}

			if (!flows.length && dnsByIp[c.ip] && dnsByIp[c.ip].length) {
				var dnsCounts = {};
				dnsByIp[c.ip].forEach(function(q) {
					var cat = classifyFlow({ domain: q.domain, proxy_chain: q.proxy_outbound, via_proxy: !!q.proxy_outbound, clientName: c.label });
					var ep = resolveEndpoint({ domain: q.domain, proxy_chain: q.proxy_outbound, via_proxy: !!q.proxy_outbound });
					var dk = cat + '|||' + ep.label;
					if (!dnsCounts[dk]) dnsCounts[dk] = { cat: cat, ep: ep.label, domain: ep.domain, isDomain: ep.isDomain, w: 0 };
					dnsCounts[dk].w += 1;
				});
				Object.keys(dnsCounts).forEach(function(dk) { flows.push(dnsCounts[dk]); });
				wTotal = flows.reduce(function(s, x) { return s + x.w; }, 0);
			}

			if (!flows.length || wTotal <= 0) {
				var fw = fallbackCatWeights(c.raw, c.label);
				Object.keys(fw).forEach(function(catId) {
					if (fw[catId] > 0) {
						flows.push({
							cat: catId,
							ep: FALLBACK_EP_BY_CAT[catId] || 'Прочие эндпоинты',
							domain: null,
							isDomain: false,
							w: fw[catId]
						});
					}
				});
				wTotal = flows.reduce(function(s, x) { return s + x.w; }, 0) || 1;
			}

			var agg = {};
			flows.forEach(function(fl) {
				var ak = fl.cat + '|||' + fl.ep;
				if (!agg[ak]) agg[ak] = { cat: fl.cat, ep: fl.ep, domain: fl.domain, isDomain: fl.isDomain, w: 0 };
				agg[ak].w += fl.w;
			});

			Object.keys(agg).forEach(function(ak) {
				var item = agg[ak];
				var v = c.val * (item.w / wTotal);
				if (v <= 0) return;
				clientBreakdown.push({
					col0Id: targetNode.id,
					cat: item.cat,
					ep: item.ep,
					domain: item.domain,
					isDomain: item.isDomain,
					v: v
				});
			});
		}

		topClients.forEach(function(c, idx) { collectClientFlows(c, col0[idx]); });
		if (restNode) {
			restClients.forEach(function(c) { collectClientFlows(c, restNode); });
		}

		// Determine Top-7 named endpoints + "Прочие эндпоинты"
		var epTotals = {};
		var epMeta = {};
		clientBreakdown.forEach(function(fb) {
			epTotals[fb.ep] = (epTotals[fb.ep] || 0) + fb.v;
			if (!epMeta[fb.ep]) epMeta[fb.ep] = { domain: fb.domain, isDomain: fb.isDomain };
		});

		var namedEps = Object.keys(epTotals).filter(function(k) { return k !== 'Прочие эндпоинты'; });
		namedEps.sort(function(a, b) { return epTotals[b] - epTotals[a]; });
		var topEpSet = {};
		namedEps.slice(0, 7).forEach(function(k) { topEpSet[k] = true; });

		clientBreakdown.forEach(function(fb) {
			if (!topEpSet[fb.ep]) {
				fb.ep = 'Прочие эндпоинты';
				fb.domain = null;
				fb.isDomain = false;
			}
		});

		// Build Column 1 (non-empty categories)
		var catTotals = {};
		clientBreakdown.forEach(function(fb) {
			catTotals[fb.cat] = (catTotals[fb.cat] || 0) + fb.v;
		});
		var col1 = [];
		var col1ById = {};
		SK_CATS.forEach(function(cDef) {
			var tot = catTotals[cDef.id] || 0;
			if (tot <= 0) return;
			var node = { id: cDef.id, label: cDef.label, color: cDef.color, total: tot };
			col1.push(node);
			col1ById[cDef.id] = node;
		});
		col1.sort(function(a, b) {
			if (a.id === 'other') return 1;
			if (b.id === 'other') return -1;
			return b.total - a.total;
		});

		// Build Column 2 (endpoints)
		var finalEpTotals = {};
		clientBreakdown.forEach(function(fb) {
			finalEpTotals[fb.ep] = (finalEpTotals[fb.ep] || 0) + fb.v;
		});
		var col2Keys = Object.keys(finalEpTotals).filter(function(k) { return finalEpTotals[k] > 0; });
		col2Keys.sort(function(a, b) {
			if (a === 'Прочие эндпоинты') return 1;
			if (b === 'Прочие эндпоинты') return -1;
			return finalEpTotals[b] - finalEpTotals[a];
		});
		var col2ById = {};
		var col2 = col2Keys.map(function(k) {
			var meta = epMeta[k] || {};
			var node = {
				id: 'ep:' + k,
				label: k,
				total: finalEpTotals[k],
				domain: k === 'Прочие эндпоинты' ? null : (meta.domain || null),
				isDomain: k === 'Прочие эндпоинты' ? false : !!meta.isDomain
			};
			col2ById[k] = node;
			return node;
		});

		// Aggregate links col0 -> col1 and col1 -> col2
		var col0ById = {};
		col0.forEach(function(n) { col0ById[n.id] = n; });

		var linkMap01 = {};
		var linkMap12 = {};
		clientBreakdown.forEach(function(fb) {
			var s0 = col0ById[fb.col0Id];
			var t1 = col1ById[fb.cat];
			var t2 = col2ById[fb.ep];
			if (!s0 || !t1 || !t2) return;
			var k01 = s0.id + '|||' + t1.id;
			if (!linkMap01[k01]) linkMap01[k01] = { s: s0, t: t1, v: 0, color: t1.color, colS: 0, colT: 1 };
			linkMap01[k01].v += fb.v;

			var k12 = t1.id + '|||' + t2.id;
			if (!linkMap12[k12]) linkMap12[k12] = { s: t1, t: t2, v: 0, color: t1.color, colS: 1, colT: 2 };
			linkMap12[k12].v += fb.v;
		});

		var links = [];
		Object.keys(linkMap01).forEach(function(k) { links.push(linkMap01[k]); });
		Object.keys(linkMap12).forEach(function(k) { links.push(linkMap12[k]); });

		var grandTotal = col1.reduce(function(s, n) { return s + n.total; }, 0) || 1;
		var catSummary = col1.map(function(c) {
			return {
				id: c.id,
				label: c.label,
				color: c.color,
				total: c.total,
				pct: (c.total / grandTotal) * 100
			};
		});

		return {
			emptyHint: null,
			columns: [col0, col1, col2],
			links: links,
			catSummary: catSummary
		};
	}

	function renderSankeySvg(svg, model, mode) {
		if (!svg) return;
		svg.classList.remove('obs-sk-dim');
		while (svg.firstChild) svg.removeChild(svg.firstChild);

		if (!model || model.emptyHint || !model.columns[0].length) {
			svg.appendChild(svgEl('text', {
				'x': '600',
				'y': '300',
				'text-anchor': 'middle',
				'style': 'font-family:var(--obs-mono);font-size:13px;fill:var(--obs-text3);'
			}, [document.createTextNode((model && model.emptyHint) || 'Нет данных для отображения')]));
			return;
		}

		var columns = model.columns;
		var links = model.links;

		// Layout columns across 1200x620 viewBox
		var H = 544, TOP = 42, X = [16, 540, 1170], NW = 10;
		columns.forEach(function(col, ci) {
			var gap = col.length > 8 ? 10 : 16;
			var avail = Math.max(120, H - Math.max(0, col.length - 1) * gap);
			var colSum = col.reduce(function(s, n) { return s + n.total; }, 0) || 1;
			var rawH = col.map(function(n) { return (n.total / colSum) * avail; });
			var minVis = col.length ? Math.min(4, avail / col.length) : 0;
			var deficit = 0, surplus = 0;
			for (var i = 0; i < rawH.length; i++) {
				if (rawH[i] < minVis) deficit += (minVis - rawH[i]);
				else surplus += (rawH[i] - minVis);
			}
			var y = TOP;
			col.forEach(function(n, idx) {
				var bh = rawH[idx];
				if (bh < minVis) bh = minVis;
				else if (deficit > 0 && surplus > 0) bh = bh - deficit * ((bh - minVis) / surplus);
				n.x = X[ci];
				n.y = y;
				n.h = bh;
				n.col = ci;
				n.outY = y;
				n.inY = y;
				y += bh + gap;
			});
		});

		// Column captions
		svg.appendChild(svgEl('text', { 'x': '16', 'y': '20', 'class': 'obs-sk-cap' }, [document.createTextNode('Клиенты')]));
		svg.appendChild(svgEl('text', { 'x': '540', 'y': '20', 'class': 'obs-sk-cap' }, [document.createTextNode('Категории (L7 / DPI)')]));
		svg.appendChild(svgEl('text', { 'x': '1180', 'y': '20', 'class': 'obs-sk-cap', 'text-anchor': 'end' }, [document.createTextNode('Эндпоинты')]));

		// Sort links so ribbons never cross within a node's port order
		links.sort(function(a, b) {
			return a.colS - b.colS || a.s.y - b.s.y || a.t.y - b.t.y;
		});

		var pathRefs = [];

		links.forEach(function(l) {
			var sFrac = l.s.total > 0 ? (l.v / l.s.total) : 0;
			var tFrac = l.t.total > 0 ? (l.v / l.t.total) : 0;
			var sh = sFrac * l.s.h;
			var th = tFrac * l.t.h;
			var sy = l.s.outY + sh / 2;
			l.s.outY += sh;
			var ty = l.t.inY + th / 2;
			l.t.inY += th;

			var sx = l.s.x + NW;
			var tx = l.t.x;
			var cx = (sx + tx) / 2;
			var w = Math.max(1.4, (sh + th) / 2);
			var d = 'M' + sx + ',' + sy.toFixed(2) +
				' C' + cx + ',' + sy.toFixed(2) +
				' ' + cx + ',' + ty.toFixed(2) +
				' ' + tx + ',' + ty.toFixed(2);

			var pathEl = svgEl('path', {
				'class': 'obs-sk-link',
				'd': d,
				'style': 'stroke:' + l.color,
				'stroke-width': w.toFixed(2),
				'data-s': l.s.id,
				'data-t': l.t.id
			}, [
				svgEl('title', {}, [document.createTextNode(l.s.label + ' → ' + l.t.label + ': ' + fmtVal(l.v, mode))])
			]);

			pathEl.addEventListener('mouseenter', function() {
				svg.classList.add('obs-sk-dim');
				pathEl.classList.add('hl');
			});
			pathEl.addEventListener('mouseleave', function() {
				svg.classList.remove('obs-sk-dim');
				pathEl.classList.remove('hl');
			});

			pathRefs.push(pathEl);
			svg.appendChild(pathEl);
		});

		// Nodes
		columns.forEach(function(col) {
			col.forEach(function(n) {
				var anchorLeft = (n.col === 2);
				var lx = anchorLeft ? (n.x - 12) : (n.x + NW + 10);
				var anchor = anchorLeft ? 'end' : 'start';
				var isClickable = (n.col === 0 && !n.isRest && n.clientIp && ctx.openEntityDrawer) ||
					(n.col === 2 && n.isDomain && n.domain && ctx.openEntityDrawer);

				var gAttrs = {
					'class': 'obs-sk-node'
				};
				if (isClickable) {
					gAttrs.style = 'cursor:pointer';
					gAttrs.tabindex = '0';
					gAttrs.role = 'button';
				}

				var children = [
					svgEl('title', {}, [document.createTextNode(n.label + ': ' + fmtVal(n.total, mode))]),
					svgEl('rect', {
						'x': n.x,
						'y': n.y.toFixed(1),
						'width': NW,
						'height': Math.max(2, n.h).toFixed(1),
						'rx': '2',
						'style': 'fill:' + (n.color || 'var(--obs-line2)')
					})
				];

				var cy = n.y + n.h / 2;
				var lblTrunc = utils.middleTruncate(n.label, n.col === 1 ? 26 : 30);
				var valText = fmtVal(n.total, mode);

				if (n.h >= 22) {
					children.push(svgEl('text', {
						'x': lx,
						'y': (cy - 1).toFixed(1),
						'text-anchor': anchor
					}, [document.createTextNode(lblTrunc)]));
					children.push(svgEl('text', {
						'x': lx,
						'y': (cy + 13).toFixed(1),
						'text-anchor': anchor,
						'class': 'obs-sk-val'
					}, [document.createTextNode(valText)]));
				} else {
					var inlineTxt = svgEl('text', {
						'x': lx,
						'y': (cy + 3.5).toFixed(1),
						'text-anchor': anchor
					}, [
						document.createTextNode(utils.middleTruncate(n.label, 22) + ' '),
						svgEl('tspan', { 'class': 'obs-sk-val' }, [document.createTextNode('· ' + valText)])
					]);
					children.push(inlineTxt);
				}

				var g = svgEl('g', gAttrs, children);

				g.addEventListener('mouseenter', function() {
					svg.classList.add('obs-sk-dim');
					pathRefs.forEach(function(pr) {
						if (pr.getAttribute('data-s') === n.id || pr.getAttribute('data-t') === n.id)
							pr.classList.add('hl');
					});
				});
				g.addEventListener('mouseleave', function() {
					svg.classList.remove('obs-sk-dim');
					pathRefs.forEach(function(pr) { pr.classList.remove('hl'); });
				});

				if (isClickable) {
					var openDrawer = function() {
						if (n.col === 0 && !n.isRest && n.clientIp) {
							ctx.openEntityDrawer('client', n.clientIp, n.label, n.clientObj);
						} else if (n.col === 2 && n.isDomain && n.domain) {
							ctx.openEntityDrawer('domain', n.domain, n.label, { domain: n.domain });
						}
					};
					g.addEventListener('click', openDrawer);
					g.addEventListener('keydown', function(ev) {
						if (ev.key === 'Enter' || ev.key === ' ') {
							ev.preventDefault();
							openDrawer();
						}
					});
				}

				svg.appendChild(g);
			});
		});
	}

	function renderCatSummary(box, catSummary, mode) {
		if (!box) return;
		box.innerHTML = '';
		if (!catSummary || !catSummary.length) return;
		catSummary.forEach(function(c) {
			box.appendChild(E('div', { 'class': 'obs-zone' }, [
				E('div', { 'class': 'zn', 'style': 'color:' + c.color }, c.label),
				E('div', { 'class': 'obs-label', 'style': 'margin-top:6px;text-transform:none;letter-spacing:.05em;' },
					fmtVal(c.total, mode) + ' · ' + c.pct.toFixed(1) + '% трафика')
			]));
		});
	}

	function updateTrafficInPlace(wrapEl) {
		var scope = wrapEl || document;
		var svg = scope.querySelector ? scope.querySelector('#obs-sankey-svg') : document.getElementById('obs-sankey-svg');
		var summaryEl = scope.querySelector ? scope.querySelector('#obs-cat-summary') : document.getElementById('obs-cat-summary');
		var rlEl = scope.querySelector ? scope.querySelector('#obs-traffic-rl') : document.getElementById('obs-traffic-rl');
		if (rlEl) rlEl.textContent = getRangeLabelText();

		var mode = getMetricMode();
		var metricChips = scope.querySelectorAll ? scope.querySelectorAll('[data-obs-sk-metric]') : [];
		Array.prototype.forEach.call(metricChips, function(btn) {
			btn.setAttribute('aria-pressed', btn.getAttribute('data-obs-sk-metric') === mode ? 'true' : 'false');
		});

		if (!svg) return;
		if (svg.querySelector('.hl')) return;

		var model = buildSankeyModel(mode);
		renderSankeySvg(svg, model, mode);
		renderCatSummary(summaryEl, model.catSummary, mode);
	}

	function buildTrafficTab() {
		if (!state.trafficMetric) state.trafficMetric = 'bytes';
		var mode = getMetricMode();

		var chipBytes = E('button', {
			'type': 'button',
			'class': 'obs-chip',
			'data-obs-sk-metric': 'bytes',
			'aria-pressed': mode === 'bytes' ? 'true' : 'false',
			'click': function() {
				state.trafficMetric = 'bytes';
				updateTrafficInPlace(panelWrap);
			}
		}, 'по объёму');

		var chipSpeed = E('button', {
			'type': 'button',
			'class': 'obs-chip',
			'data-obs-sk-metric': 'speed',
			'aria-pressed': mode === 'speed' ? 'true' : 'false',
			'click': function() {
				state.trafficMetric = 'speed';
				updateTrafficInPlace(panelWrap);
			}
		}, 'по скорости');

		var headEl = E('div', { 'class': 'obs-panel-head' }, [
			E('span', { 'class': 'obs-label' }, [
				'Разговоры: клиент → категория → эндпоинт · ',
				E('span', { 'class': 'obs-rl', 'id': 'obs-traffic-rl' }, getRangeLabelText())
			]),
			E('div', { 'class': 'right' }, [
				chipBytes,
				chipSpeed,
				E('span', { 'class': 'obs-label', 'style': 'letter-spacing:.06em;' }, 'наведите на поток — подсветка пути')
			])
		]);

		var svg = svgEl('svg', {
			'id': 'obs-sankey-svg',
			'viewBox': '0 0 1200 620',
			'role': 'img',
			'aria-label': 'Sankey-диаграмма трафика',
			'style': 'display:block;width:100%;height:auto;min-width:640px;'
		});

		var bodyEl = E('div', { 'class': 'obs-panel-body', 'style': 'overflow-x:auto;' }, [svg]);
		var panelEl = E('div', { 'class': 'obs-panel' }, [headEl, bodyEl]);
		var summaryEl = E('div', { 'class': 'obs-zones', 'id': 'obs-cat-summary', 'style': 'margin-top:14px;' });

		var panelWrap = E('div', { 'class': 'obs-traffic-wrap' }, [panelEl, summaryEl]);
		var model = buildSankeyModel(mode);
		renderSankeySvg(svg, model, mode);
		renderCatSummary(summaryEl, model.catSummary, mode);

		return panelWrap;
	}

	return {
		buildTrafficTab: buildTrafficTab,
		updateTrafficInPlace: updateTrafficInPlace
	};
}

return baseclass.extend({
	create: createTrafficTab,
	createTrafficTab: createTrafficTab
});
