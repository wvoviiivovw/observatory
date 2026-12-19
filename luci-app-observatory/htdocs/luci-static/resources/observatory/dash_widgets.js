'use strict';
'require baseclass';
'require observatory.api as api';
'require observatory.utils as utils';
'require observatory.icons as icons';
'require observatory.charts as charts';
'require observatory.ui_kit as ui_kit';

return baseclass.extend({
	create: function(ctx, hooks) {
		var h = hooks || {};

		function fmtInt(n) {
			var num = Math.round(Number(n) || 0);
			try { return num.toLocaleString('ru-RU'); } catch (e) { return String(num); }
		}

		function pillEl(cls, text, extraStyle, title) {
			var attrs = { 'class': 'obs-pill ' + (cls || 'dim') };
			if (extraStyle) attrs.style = extraStyle;
			if (title) attrs.title = title;
			return E('span', attrs, text);
		}

		function buttonA11yAttrs(attrs, onActivate) {
			return Object.assign({}, attrs || {}, {
				'role': 'button',
				'tabindex': '0',
				'click': onActivate,
				'keydown': function(ev) {
					if (!ev) return;
					if (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'Spacebar') {
						if (ev.preventDefault) ev.preventDefault();
						if (ev.stopPropagation) ev.stopPropagation();
						onActivate(ev);
					}
				}
			});
		}

		function getObsRangeHistoryData(range) {
			var r = range || 'live';
			if (r === 'live') return null;
			var cache = ctx.state.obsHistoryCache || {};
			if (cache[r] && cache[r].data) return cache[r].data;
			if (ctx.state.historyData && ctx.state.historyData.range === r) return ctx.state.historyData;
			return null;
		}

		function computeDnsQpm(snap) {
			var ds = (snap && snap.dns_stats) || {};
			var s = (snap && snap.summary) || {};
			var allQ = (snap && snap.dns_queries) || [];
			var total = ds.total != null ? Number(ds.total) : (s.dns_queries_total != null ? Number(s.dns_queries_total) : allQ.filter(function(q) { return !q.is_local_noise; }).length);
			if (ds.queries_per_min != null && (Number(ds.queries_per_min) > 0 || total === 0))
				return Math.round(Number(ds.queries_per_min) || 0);
			var nowSec = Date.now() / 1000;
			var latestTs = 0;
			for (var i = 0; i < allQ.length; i++) {
				var qts = Number(allQ[i].ts);
				if (isFinite(qts) && qts > 0) {
					if (qts > 1e12) qts = qts / 1000;
					if (qts > latestTs) latestTs = qts;
				}
			}
			var refSec = latestTs > 0 ? Math.max(nowSec, latestTs) : nowSec;
			var recent60 = 0;
			for (var j = 0; j < allQ.length; j++) {
				var qObj = allQ[j];
				if (qObj.is_local_noise) continue;
				var qts2 = Number(qObj.ts);
				if (isFinite(qts2) && qts2 > 0) {
					if (qts2 > 1e12) qts2 = qts2 / 1000;
					if (qts2 >= refSec - 60) recent60++;
				}
			}
			return recent60 > 0 ? recent60 : Math.round(Number(ds.queries_per_min) || total || 0);
		}

		function computeKpiValues(snap) {
			var s = (snap && snap.summary) || {};
			var r = (snap && snap.router) || {};
			var ds = (snap && snap.dns_stats) || {};
			var ifaces = (snap && snap.interfaces) || [];
			var clients = (snap && snap.clients) || [];
			var wifiCnt = clients.filter(function(c) { return c.is_wifi; }).length;
			var vpnCnt = clients.filter(function(c) { return c.entity_type === 'vpn_peer' || (c.wg_client_badge && c.wg_client_badge.dev); }).length;
			var wiredCnt = Math.max(0, clients.length - wifiCnt - vpnCnt);
			var onlineCnt = clients.filter(function(c) {
				var st = String(c.status || 'online').toLowerCase();
				return st !== 'away' && st !== 'offline';
			}).length;
			var conntrackCount = r.conntrack_count != null ? (Number(r.conntrack_count) || 0) : ((snap && snap.connections) ? snap.connections.length : 0);
			var conntrackMax = Number(r.conntrack_max) || 0;
			var ctPct = (conntrackMax > 0) ? Math.round((conntrackCount / conntrackMax) * 100) : 0;

			var dnsTotal = ds.total != null ? (Number(ds.total) || 0) : (Number(s.dns_queries_total) || 0);
			var dnsCached = ds.cached != null ? (Number(ds.cached) || 0) : (Number(s.dns_cached) || 0);
			var dnsBlocked = ds.blocked != null ? (Number(ds.blocked) || 0) : (Number(s.dns_blocked) || 0);
			var dnsQpm = computeDnsQpm(snap);
			var cachePct = ds.cache_hit_pct != null ? Math.round(Number(ds.cache_hit_pct) || 0) : (dnsTotal > 0 ? Math.round((dnsCached / dnsTotal) * 100) : 0);

			var hwErrDeltaTotal = s.hw_err_delta_total != null
				? Number(s.hw_err_delta_total)
				: ifaces.reduce(function(acc, i) { return acc + utils.ifaceHwErrDelta(i); }, 0);
			var extDns53Count = s.ext_dns53_conns != null
				? Number(s.ext_dns53_conns)
				: clients.reduce(function(acc, c) { return acc + (Number(c.ext_dns53_conns) || 0); }, 0);
			var dohSuspectCount = s.doh_suspect_clients != null
				? Number(s.doh_suspect_clients)
				: clients.filter(function(c) { return !!c.doh_suspect; }).length;
			var mgmtBps = (Number(s.management_rx_bps) || 0) + (Number(s.management_tx_bps) || 0);
			var underlayBps = (Number(s.underlay_rx_bps) || 0) + (Number(s.underlay_tx_bps) || 0);
			var topo = (snap && snap.topology) || {};

			var hintDevs = Array.isArray(s.wan_iface_devs) ? s.wan_iface_devs : [];
			var hintSet = {};
			hintDevs.forEach(function(d) { if (d) hintSet[d] = true; });
			var wanDevs = [];
			var wanRxBps = 0;
			var wanTxBps = 0;
			var wanList = [];
			if (ifaces.length > 0) {
				wanList = ifaces.filter(function(i) {
					var role = utils.getIfaceRole(i, snap);
					return role === 'wan' || (i.kind === 'wan' && !i.is_bridge && !utils.isDsaConduitIface(i, topo)) || (i.name && hintSet[i.name]);
				});
				if (!wanList.length) {
					wanList = ifaces.filter(function(i) {
						var role = utils.getIfaceRole(i, snap);
						return role === 'vpn_uplink' || (i.kind === 'vpn' && role !== 'vpn_server');
					});
				}
			}
			if (wanList.length > 0) {
				wanList.forEach(function(i) {
					wanRxBps += Number(i.rx_bps) || 0;
					wanTxBps += Number(i.tx_bps) || 0;
					if (i.name && wanDevs.indexOf(i.name) < 0) wanDevs.push(i.name);
				});
			} else {
				wanDevs = hintDevs.slice();
				wanRxBps = s.wan_iface_rx_bps != null ? (Number(s.wan_iface_rx_bps) || 0) : 0;
				wanTxBps = s.wan_iface_tx_bps != null ? (Number(s.wan_iface_tx_bps) || 0) : 0;
			}

			ctx.state.wanRxPeakBps = Math.max(Number(ctx.state.wanRxPeakBps) || 0, wanRxBps);
			ctx.state.wanTxPeakBps = Math.max(Number(ctx.state.wanTxPeakBps) || 0, wanTxBps);

			var ctClientRxBps = s.wan_transit_rx_bps != null ? (Number(s.wan_transit_rx_bps) || 0) : (Number(s.rx_bps) || 0);
			var ctClientTxBps = s.wan_transit_tx_bps != null ? (Number(s.wan_transit_tx_bps) || 0) : (Number(s.tx_bps) || 0);
			var localRouterBps = (Number(s.local_router_rx_bps) || 0) + (Number(s.local_router_tx_bps) || 0);

			var fwDropsPkts = Number(s.fw_drops_packets) || 0;
			var fwDropsBytes = Number(s.fw_drops_bytes) || 0;
			var totalDropsPkts = fwDropsPkts;

			var offloadConns = Number(s.offload_conns) || 0;
			var hwOffloadConns = Number(s.hw_offload_conns) || 0;
			var missingStatsDevs = Array.isArray(s.missing_iface_stats_devs) ? s.missing_iface_stats_devs : [];
			var hasOffloadBlind = !!(r.flow_offloading || r.flow_offloading_hw || r.any_flow_offloading || offloadConns > 0);
			var hasAcctDisabled = (r.acct_enabled === false);
			var hasMissingStats = missingStatsDevs.length > 0 || (Number(s.missing_iface_stats_count) || 0) > 0;
			var proxyOn = !!(topo.proxy && topo.proxy.detected);
			var clashOk = !!(r.clash_status && r.clash_status.reachable);
			var estConns = Number(s.attr_estimate_conns) || 0;

			var wanDevLabel = wanDevs.length ? wanDevs.join(', ') : 'WAN';
			var completenessLabel = hasAcctDisabled ? 'нет acct' : (hasOffloadBlind ? ('offload' + (offloadConns > 0 ? (': ' + offloadConns) : '')) : 'нет /sys stats');
			var offMode = (r.flow_offloading_hw || hwOffloadConns > 0) ? 'Hardware + Software Flow Offloading' : 'Software Flow Offloading';

			var structKey = [
				wanDevLabel,
				hwErrDeltaTotal > 0 ? 1 : 0,
				(hasOffloadBlind || hasAcctDisabled || hasMissingStats) ? 1 : 0,
				extDns53Count > 0 ? 1 : 0,
				dohSuspectCount > 0 ? 1 : 0,
				hasAcctDisabled ? 1 : 0,
				hasOffloadBlind ? (offMode + ':' + offloadConns) : '',
				hasMissingStats ? (missingStatsDevs.join(',') + ':' + (s.missing_iface_stats_count || 0)) : '',
				proxyOn ? (clashOk ? ('1:' + estConns) : '0') : ''
			].join('|');

			return {
				s: s, r: r, snap: snap,
				clientsCount: clients.length, onlineCnt: onlineCnt, wifiCnt: wifiCnt, wiredCnt: wiredCnt, vpnCnt: vpnCnt,
				conntrackCount: conntrackCount, conntrackMax: conntrackMax, ctPct: ctPct,
				dnsQpm: dnsQpm, dnsTotal: dnsTotal, dnsBlocked: dnsBlocked, cachePct: cachePct,
				hwErrDeltaTotal: hwErrDeltaTotal, extDns53Count: extDns53Count, dohSuspectCount: dohSuspectCount,
				mgmtBps: mgmtBps, underlayBps: underlayBps,
				wanDevs: wanDevs, wanDevLabel: wanDevLabel, wanRxBps: wanRxBps, wanTxBps: wanTxBps,
				wanRxPeak: ctx.state.wanRxPeakBps, wanTxPeak: ctx.state.wanTxPeakBps,
				ctClientRxBps: ctClientRxBps, ctClientTxBps: ctClientTxBps, localRouterBps: localRouterBps,
				fwDropsPkts: fwDropsPkts, fwDropsBytes: fwDropsBytes, totalDropsPkts: totalDropsPkts,
				offloadConns: offloadConns, offMode: offMode, missingStatsDevs: missingStatsDevs,
				hasOffloadBlind: hasOffloadBlind, hasAcctDisabled: hasAcctDisabled, hasMissingStats: hasMissingStats,
				completenessBadgeShow: (hasOffloadBlind || hasAcctDisabled || hasMissingStats),
				completenessLabel: completenessLabel,
				proxyOn: proxyOn, clashOk: clashOk, estConns: estConns,
				structKey: structKey
			};
		}

		function formatClientsSub(v) {
			var parts = ['из ' + v.clientsCount + ' · Wi-Fi ' + v.wifiCnt + ' · пров ' + v.wiredCnt];
			if (v.vpnCnt > 0) parts.push('VPN ' + v.vpnCnt);
			return parts.join(' · ');
		}

		function formatConnsSub(v) {
			var maxStr = v.conntrackMax > 0 ? fmtInt(v.conntrackMax) : '—';
			var ssCnt = Number(v.s.socket_count) || 0;
			return 'conntrack · лимит ' + maxStr + (v.conntrackMax > 0 ? (' (' + v.ctPct + '%)') : '') + (ssCnt > 0 ? (' · ss ' + ssCnt) : '');
		}

		function formatDnsSub(v) {
			if (v.r && v.r.dns_log_enabled === false)
				return 'лог dnsmasq выкл. · кэш ' + v.cachePct + '%';
			return fmtInt(v.dnsBlocked) + ' заблок. · кэш ' + v.cachePct + '%';
		}

		function formatWanRxSub(v) {
			return 'пик ' + utils.fmtBitsSpeed(v.wanRxPeak) + ' · кл ' + utils.fmtBitsSpeed(v.ctClientRxBps);
		}

		function formatWanTxSub(v) {
			return 'пик ' + utils.fmtBitsSpeed(v.wanTxPeak) + ' · кл ' + utils.fmtBitsSpeed(v.ctClientTxBps);
		}

		function formatFwDropsSub(v) {
			return 'fw4: ' + fmtInt(v.fwDropsPkts) + ' (' + utils.fmtBytes(v.fwDropsBytes) + ')';
		}

		function buildKpiStrip(snap) {
			var v = computeKpiValues(snap);
			var s = v.s;

			var completenessBadgeText = v.completenessBadgeShow ? E('span', {}, v.completenessLabel) : null;
			var completenessBadge = v.completenessBadgeShow ? E('span', {
				'class': 'obs-pill warn',
				'title': 'Учёт может быть неполным: проверьте предупреждение ниже (offload / счётчики ядра)'
			}, [icons.svg('alert', { size: 11, class: 'obs-inline-icon' }), completenessBadgeText]) : null;

			var errKpiBadgeText = v.hwErrDeltaTotal > 0 ? E('span', {}, '+' + v.hwErrDeltaTotal + ' err') : null;
			var errKpiBadge = v.hwErrDeltaTotal > 0 ? E('span', {
				'class': 'obs-pill crit',
				'title': 'Рост аппаратных ошибок (RX/TX errors) за последний интервал'
			}, [icons.svg('alert', { size: 11, class: 'obs-inline-icon' }), errKpiBadgeText]) : null;

			var dns53KpiBadgeText = v.extDns53Count > 0 ? E('span', {}, 'DNS :53: ' + v.extDns53Count) : null;
			var dns53KpiBadge = v.extDns53Count > 0 ? E('span', buttonA11yAttrs({
				'class': 'obs-pill warn',
				'style': 'cursor:pointer;',
				'title': 'Показать прямые потоки на внешний DNS :53 в обход dnsmasq'
			}, function(ev) {
				if (ev && ev.stopPropagation) ev.stopPropagation();
				ctx.state.connOnlyDoh = false;
				ctx.state.connOnlyDns53 = true;
				ctx.state.ssMode = 'conntrack';
				if (ctx.updateContextBar) ctx.updateContextBar();
				ctx.switchTab('connections');
			}), [icons.svg('alert', { size: 11, class: 'obs-inline-icon' }), dns53KpiBadgeText]) : null;

			var dohKpiBadgeText = v.dohSuspectCount > 0 ? E('span', {}, 'DoH/DoT: ' + v.dohSuspectCount) : null;
			var dohKpiBadge = v.dohSuspectCount > 0 ? E('span', buttonA11yAttrs({
				'class': 'obs-pill warn',
				'style': 'cursor:pointer;',
				'title': 'Показать DoH/DoT трафик в разделе Соединения'
			}, function(ev) {
				if (ev && ev.stopPropagation) ev.stopPropagation();
				ctx.state.connOnlyDns53 = false;
				ctx.state.connOnlyDoh = true;
				ctx.state.ssMode = 'conntrack';
				if (ctx.updateContextBar) ctx.updateContextBar();
				ctx.switchTab('connections');
			}), [icons.svg('alert', { size: 11, class: 'obs-inline-icon' }), dohKpiBadgeText]) : null;

			var clientsValEl = E('div', { 'class': 'v', 'id': 'obs-kpi-clients' }, fmtInt(v.onlineCnt));
			var clientsSubEl = E('div', { 'class': 'd' }, utils.notNull([
				E('span', {}, formatClientsSub(v)),
				(dns53KpiBadge || dohKpiBadge) ? E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:4px;margin-top:4px;max-width:100%;' }, utils.notNull([dns53KpiBadge, dohKpiBadge])) : null
			]));

			var connsValEl = E('div', { 'class': 'v', 'id': 'obs-kpi-conns' }, fmtInt(v.conntrackCount));
			var connsSubEl = E('div', { 'class': 'd' }, formatConnsSub(v));

			var dnsValEl = E('div', { 'class': 'v', 'id': 'obs-kpi-dnsq' }, fmtInt(v.dnsQpm));
			var dnsSubEl = E('div', { 'class': 'd' }, formatDnsSub(v));

			var rxValEl = E('div', { 'class': 'v', 'id': 'obs-kpi-rx' }, utils.fmtBitsSpeed(v.wanRxBps));
			var rxSubEl = E('div', { 'class': 'd' }, utils.notNull([
				E('span', {}, formatWanRxSub(v)),
				(errKpiBadge || completenessBadge) ? E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:4px;margin-top:4px;max-width:100%;' }, utils.notNull([errKpiBadge, completenessBadge])) : null
			]));

			var txValEl = E('div', { 'class': 'v', 'id': 'obs-kpi-tx' }, utils.fmtBitsSpeed(v.wanTxBps));
			var txSubEl = E('div', { 'class': 'd' }, formatWanTxSub(v));

			var fwValEl = E('div', { 'class': 'v', 'id': 'obs-kpi-fwhits' }, fmtInt(v.totalDropsPkts));
			var fwSubEl = E('div', { 'class': 'd' }, formatFwDropsSub(v));

			var kpiGrid = E('div', { 'class': 'obs-kpis' }, [
				E('div', buttonA11yAttrs({
					'class': 'obs-kpi cyan',
					'style': 'cursor:pointer;',
					'title': 'Открыть вкладку Клиенты'
				}, function() { ctx.switchTab('clients'); }), [
					E('div', { 'class': 'label obs-label' }, [
						E('span', { 'class': 'obs-kpi-dot', 'aria-hidden': 'true' }),
						'Клиенты онлайн',
						E('span', { 'aria-hidden': 'true', 'style': 'margin-left:auto;opacity:0.55;font-size:0.9em;' }, '↗')
					]),
					clientsValEl,
					clientsSubEl
				]),
				E('div', buttonA11yAttrs({
					'class': 'obs-kpi magenta',
					'style': 'cursor:pointer;',
					'title': 'Открыть активные соединения'
				}, function() { ctx.switchTab('connections'); }), [
					E('div', { 'class': 'label obs-label' }, [
						E('span', { 'class': 'obs-kpi-dot', 'aria-hidden': 'true' }),
						'Соединения',
						E('span', { 'aria-hidden': 'true', 'style': 'margin-left:auto;opacity:0.55;font-size:0.9em;' }, '↗')
					]),
					connsValEl,
					connsSubEl
				]),
				E('div', buttonA11yAttrs({
					'class': 'obs-kpi mint',
					'style': 'cursor:pointer;',
					'title': 'Открыть DNS Монитор'
				}, function() { ctx.switchTab('dns'); }), [
					E('div', { 'class': 'label obs-label' }, [
						E('span', { 'class': 'obs-kpi-dot', 'aria-hidden': 'true' }),
						'DNS запросов/мин',
						E('span', { 'aria-hidden': 'true', 'style': 'margin-left:auto;opacity:0.55;font-size:0.9em;' }, '↗')
					]),
					dnsValEl,
					dnsSubEl
				]),
				E('div', {
					'class': 'obs-kpi cyan',
					'title': 'Входящая скорость WAN (' + v.wanDevLabel + ') · Транзит клиентов: ' + utils.fmtBitsSpeed(v.ctClientRxBps) + ' · Служ./туннель: UI ' + utils.fmtBitsSpeed(v.mgmtBps) + ' · Und ' + utils.fmtBitsSpeed(v.underlayBps)
				}, [
					E('div', { 'class': 'label obs-label' }, [
						E('span', { 'class': 'obs-kpi-dot', 'aria-hidden': 'true' }),
						'Входящий WAN · ' + utils.middleTruncate(v.wanDevLabel, 14)
					]),
					rxValEl,
					rxSubEl
				]),
				E('div', {
					'class': 'obs-kpi mint',
					'title': 'Исходящая скорость WAN (' + v.wanDevLabel + ') · Транзит клиентов: ' + utils.fmtBitsSpeed(v.ctClientTxBps)
				}, [
					E('div', { 'class': 'label obs-label' }, [
						E('span', { 'class': 'obs-kpi-dot', 'aria-hidden': 'true' }),
						'Исходящий WAN · ' + utils.middleTruncate(v.wanDevLabel, 14)
					]),
					txValEl,
					txSubEl
				]),
				E('div', buttonA11yAttrs({
					'class': 'obs-kpi amber',
					'style': 'cursor:pointer;',
					'title': 'Открыть Фаервол (fw4)'
				}, function() { ctx.switchTab('firewall'); }), [
					E('div', { 'class': 'label obs-label' }, [
						E('span', { 'class': 'obs-kpi-dot', 'aria-hidden': 'true' }),
						'Отброшено FW',
						E('span', { 'aria-hidden': 'true', 'style': 'margin-left:auto;opacity:0.55;font-size:0.9em;' }, '↗')
					]),
					fwValEl,
					fwSubEl
				])
			]);

			var warnRows = [];
			if (v.hasAcctDisabled) {
				warnRows.push(E('div', { 'class': 'obs-alert warn' }, [
					E('span', { 'class': 'sev' }, 'ACCT'),
					E('span', { 'style': 'flex:1;min-width:0;' }, 'nf_conntrack_acct=0: ядро не считает байты и скорости по клиентским потокам.'),
					E('button', { 'type': 'button', 'class': 'obs-chip', 'click': function() { ctx.switchTab('settings'); } }, 'Настройки')
				]));
			}
			if (v.hasOffloadBlind) {
				warnRows.push(E('div', { 'class': 'obs-alert warn' }, [
					E('span', { 'class': 'sev' }, 'OFFLOAD'),
					E('span', { 'style': 'flex:1;min-width:0;' }, 'Включён ' + v.offMode + (v.offloadConns > 0 ? (' (' + v.offloadConns + ' потоков с флагом OFFLOAD)') : '') + ': аппаратно маршрутизируемый трафик может обходить conntrack.'),
					E('button', { 'type': 'button', 'class': 'obs-chip', 'click': function() { ctx.switchTab('settings'); } }, 'Настройки')
				]));
			}
			if (v.hasMissingStats) {
				warnRows.push(E('div', { 'class': 'obs-alert warn' }, [
					E('span', { 'class': 'sev' }, 'SYSFS'),
					E('span', { 'style': 'flex:1;min-width:0;' }, 'Нет счётчиков ядра (/sys/class/net/*/statistics) для: ' + (v.missingStatsDevs.join(', ') || (s.missing_iface_stats_count + ' интерф.')) + '.')
				]));
			}
			if (v.proxyOn && (!v.clashOk || v.estConns > 0)) {
				warnRows.push(E('div', { 'class': 'obs-alert warn' }, [
					E('span', { 'class': 'sev' }, 'PROXY'),
					E('span', { 'style': 'flex:1;min-width:0;' }, !v.clashOk
						? 'Прокси обнаружен, но Clash API недоступен — атрибуция доменов и прокси-потоков выполняется эвристически (пометка «оценка»).'
						: ('Прокси-атрибуция частичная: ' + v.estConns + ' потоков (FakeIP/несопоставленные) помечены как «оценка».')),
					E('button', { 'type': 'button', 'class': 'obs-chip', 'click': function() { ctx.switchTab('proxy'); } }, 'Открыть Прокси')
				]));
			}

			var warnBanner = warnRows.length ? E('div', { 'class': 'obs-panel obs-global-alert-box', 'style': 'margin-bottom:14px;' }, warnRows) : null;

			var wrap = E('div', {}, utils.notNull([kpiGrid, warnBanner]));
			wrap._smKpiRefs = {
				structKey: v.structKey,
				completenessBadge: completenessBadge,
				completenessBadgeText: completenessBadgeText,
				errKpiBadge: errKpiBadge,
				errKpiBadgeText: errKpiBadgeText,
				dns53KpiBadge: dns53KpiBadge,
				dns53KpiBadgeText: dns53KpiBadgeText,
				dohKpiBadge: dohKpiBadge,
				dohKpiBadgeText: dohKpiBadgeText,
				clientsValEl: clientsValEl,
				clientsSubSpan: clientsSubEl.firstChild,
				connsValEl: connsValEl,
				connsSubEl: connsSubEl,
				dnsValEl: dnsValEl,
				dnsSubEl: dnsSubEl,
				rxValEl: rxValEl,
				rxSubSpan: rxSubEl.firstChild,
				txValEl: txValEl,
				txSubEl: txSubEl,
				fwValEl: fwValEl,
				fwSubEl: fwSubEl
			};
			return wrap;
		}

		function patchKpiStripInPlace(kpiWrap, snap) {
			if (!kpiWrap) return false;
			var first = kpiWrap.firstChild;
			var refs = first && first._smKpiRefs;
			var v = computeKpiValues(snap);
			if (!refs || refs.structKey !== v.structKey) {
				kpiWrap.innerHTML = '';
				kpiWrap.appendChild(buildKpiStrip(snap));
				return false;
			}
			if (refs.completenessBadgeText) refs.completenessBadgeText.textContent = v.completenessLabel;
			if (refs.errKpiBadgeText) refs.errKpiBadgeText.textContent = '+' + v.hwErrDeltaTotal + ' err';
			if (refs.dns53KpiBadgeText) refs.dns53KpiBadgeText.textContent = 'DNS :53: ' + v.extDns53Count;
			if (refs.dohKpiBadgeText) refs.dohKpiBadgeText.textContent = 'DoH/DoT: ' + v.dohSuspectCount;

			refs.clientsValEl.textContent = fmtInt(v.onlineCnt);
			if (refs.clientsSubSpan) refs.clientsSubSpan.textContent = formatClientsSub(v);

			refs.connsValEl.textContent = fmtInt(v.conntrackCount);
			refs.connsSubEl.textContent = formatConnsSub(v);

			refs.dnsValEl.textContent = fmtInt(v.dnsQpm);
			refs.dnsSubEl.textContent = formatDnsSub(v);

			refs.rxValEl.textContent = utils.fmtBitsSpeed(v.wanRxBps);
			if (refs.rxSubSpan) refs.rxSubSpan.textContent = formatWanRxSub(v);

			refs.txValEl.textContent = utils.fmtBitsSpeed(v.wanTxBps);
			refs.txSubEl.textContent = formatWanTxSub(v);

			refs.fwValEl.textContent = fmtInt(v.totalDropsPkts);
			refs.fwSubEl.textContent = formatFwDropsSub(v);
			return true;
		}

		function getVisibleIfaceCols() {
			var visMap = ctx.state.ifaceVisibleCols || utils.defaultIfaceVisibleCols();
			var cols = utils.IFACE_COLS.filter(function(c) {
				return c.locked || !!visMap[c.id];
			});
			if (!cols.length) cols = [utils.IFACE_COLS[0]];
			return cols;
		}

		function defaultIfaceSortDir(colId) {
			if (colId === 'iface' || colId === 'ip' || colId === 'zone' || colId === 'mac')
				return 1;
			return -1;
		}

		var IFACE_COL_WEIGHTS = {
			iface: 26,
			state: 13,
			ip: 12,
			speed: 23,
			speed_dl: 12,
			speed_ul: 12,
			bytes: 21,
			bytes_dl: 11,
			bytes_ul: 11,
			pkts_err: 17,
			err_drop: 13,
			link: 12,
			zone: 13,
			mtu: 7,
			mac: 15
		};

		function fmtCompactPkts(n) {
			var v = Number(n) || 0;
			if (v >= 1e9) return (v / 1e9).toFixed(1).replace(/\.0$/, '') + 'G';
			if (v >= 1e6) return (v / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
			if (v >= 1e3) return (v / 1e3).toFixed(v >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'K';
			return String(v);
		}

		function getIfaceRoleIconMeta(role, isDsa) {
			if (isDsa || role === 'dsa_conduit')
				return { icon: 'server', tone: 'dim', title: 'DSA CPU порт свитча' };
			if (role === 'wan')
				return { icon: 'globe', tone: 'info', title: 'WAN интерфейс' };
			if (role === 'vpn_uplink')
				return { icon: 'vpn', tone: 'violet', title: 'VPN туннель' };
			if (role === 'vpn_server')
				return { icon: 'vpn', tone: 'violet', title: 'VPN сервер' };
			if (role === 'wifi_ap')
				return { icon: 'wifi', tone: 'ok', title: 'Wi-Fi точка доступа' };
			if (role === 'bridge')
				return { icon: 'layers', tone: 'dim', title: 'Сетевой мост (Bridge)' };
			return { icon: 'ethernet', tone: 'dim', title: 'Сетевой порт' };
		}

		function buildDashboardIfaceColgroup() {
			var cols = getVisibleIfaceCols();
			var sum = cols.reduce(function(acc, c) { return acc + (IFACE_COL_WEIGHTS[c.id] || 12); }, 0) || 100;
			return E('colgroup', {}, cols.map(function(col) {
				var w = ((IFACE_COL_WEIGHTS[col.id] || 12) / sum) * 100;
				return E('col', { 'style': 'width:' + w.toFixed(2) + '%;' });
			}));
		}

		function getIfaceTableMinWidth() {
			return Math.max(900, getVisibleIfaceCols().length * 124);
		}

		function buildDashboardIfaceThead(onSortChanged) {
			var cols = getVisibleIfaceCols();
			return E('tr', {}, cols.map(function(col) {
				var isSorted = ctx.state.ifaceSortBy === col.id;
				var arrow = isSorted ? (ctx.state.ifaceSortDir < 0 ? ' ▼' : ' ▲') : '';
				var isNum = (col.id === 'speed' || col.id === 'speed_dl' || col.id === 'speed_ul' || col.id === 'bytes' || col.id === 'bytes_dl' || col.id === 'bytes_ul' || col.id === 'mtu');
				return E('th', {
					'class': isNum ? 'num' : '',
					'style': (isSorted ? 'color:var(--obs-cyan);' : '') + 'cursor:pointer;user-select:none;overflow:hidden;text-overflow:ellipsis;' + (isNum ? 'font-variant-numeric:tabular-nums;' : ''),
					'click': function() {
						if (ctx.state.ifaceSortBy === col.id) ctx.state.ifaceSortDir *= -1;
						else {
							ctx.state.ifaceSortBy = col.id;
							ctx.state.ifaceSortDir = defaultIfaceSortDir(col.id);
						}
						if (ctx.persistIfaceSort) ctx.persistIfaceSort();
						if (typeof onSortChanged === 'function') onSortChanged();
						else if (typeof h.onIfaceSortChanged === 'function') h.onIfaceSortChanged();
					}
				}, col.label + arrow);
			}));
		}

		function computeIfaceRowsData(ifaces) {
			var snap = ctx.state.snapshot || {};
			var topo = snap.topology || {};
			var visCols = getVisibleIfaceCols();
			var colSig = visCols.map(function(c) { return c.id; }).join(',');
			var filtered = (ifaces || []).filter(function(i) {
				if (!ctx.state.showDsaConduit && utils.isDsaConduitIface(i, topo)) return false;
				if (ctx.state.ifaceFilter === 'up') return i.state === 'up' || ((i.rx_bps || 0) + (i.tx_bps || 0)) > 0;
				return true;
			});
			if (!filtered.length)
				return { visCols: visCols, colSig: colSig, rowsData: [] };

			var rowsData = filtered.map(function(i) {
				var role = utils.getIfaceRole(i, snap);
				var isDsa = role === 'dsa_conduit' || utils.isDsaConduitIface(i, topo);
				var lanNorm = utils.isLanSideRole(role);
				var operstate = String(i.state || 'unknown').toUpperCase();
				var linkDown = operstate === 'LOWERLAYERDOWN' ||
					(operstate === 'DOWN' && (i.carrier === 0 || i.carrier === false));
				var adminDown = operstate === 'DOWN' && i.admin_up === false;
				var state = { tone: 'warn', label: 'Неизвестно', rank: 1 };
				if (operstate === 'UP') state = { tone: 'ok', label: 'Активен', rank: 2 };
				else if (adminDown) state = { tone: 'dim', label: 'Выключен', rank: 0 };
				else if (linkDown) state = { tone: lanNorm ? 'dim' : 'crit', label: 'Нет линка', rank: 0 };
				else if (operstate === 'DOWN') state = { tone: lanNorm ? 'dim' : 'crit', label: 'Неактивен', rank: 0 };
				else if (operstate === 'DORMANT') state.label = 'Ожидание';
				else if (operstate === 'NOTPRESENT') state.label = 'Отсутствует';
				else if (operstate === 'TESTING') state.label = 'Проверка';
				var ips = i.ips || [];
				var ipSummary = ips.length ? ips[0] : '—';
				var firstIpNum = ips.length ? utils.parseIpv4Num(ips[0]) : -1;
				var errSum = utils.ifaceHwErrSum(i);
				var errDelta = utils.ifaceHwErrDelta(i);
				var dropSum = (i.rx_drops || 0) + (i.tx_drops || 0);
				var dropDelta = Number(i.drop_delta) || 0;
				var spText = i.speed_mbps ? (i.speed_mbps >= 1000 ? (i.speed_mbps / 1000) + 'G' : i.speed_mbps + 'M') : '';

				var kindKey = isDsa ? 'dsa' : (role || '');
				var kindBadge = null;
				if (isDsa) {
					kindBadge = pillEl('dim', 'DSA CPU (дубль)', null, 'CPU порт свитча (DSA conduit): трафик суммируется из клиентских портов и исключён из ALL_SUM');
				} else if (role === 'wan') kindBadge = pillEl('info', 'WAN');
				else if (role === 'vpn_uplink') kindBadge = pillEl('violet', 'VPN');
				else if (role === 'vpn_server') kindBadge = pillEl('violet', 'VPN Сервер');
				else if (role === 'wifi_ap') kindBadge = pillEl('ok', 'Wi-Fi');
				else if (role === 'bridge') kindBadge = pillEl('dim', 'Bridge');

				var apMeta = (role === 'wifi_ap') ? utils.findWifiAp(snap, i.name) : null;
				var wifiSuffix = apMeta ? [
					utils.localizeBand(apMeta.band),
					apMeta.channel ? ('ch' + apMeta.channel) : '',
					apMeta.channel_busy_pct != null ? ('busy ' + apMeta.channel_busy_pct + '%') : '',
					apMeta.noise_dbm != null ? (apMeta.noise_dbm + 'dBm') : ''
				].filter(Boolean).join(' · ') : '';

				var dispDownBps = lanNorm ? (i.tx_bps || 0) : (i.rx_bps || 0);
				var dispUpBps = lanNorm ? (i.rx_bps || 0) : (i.tx_bps || 0);
				var dispDownBytes = lanNorm ? (i.tx_bytes || 0) : (i.rx_bytes || 0);
				var dispUpBytes = lanNorm ? (i.rx_bytes || 0) : (i.tx_bytes || 0);
				var dirTooltip = lanNorm
					? ('Нормализовано (к клиенту / от клиента); сырые RX/TX: ↓' + utils.fmtBitsSpeed(i.rx_bps) + ' ↑' + utils.fmtBitsSpeed(i.tx_bps) + ' · ' + utils.fmtBytes(i.rx_bytes) + ' / ' + utils.fmtBytes(i.tx_bytes))
					: 'Направление аплинка: ↓ RX (из сети) / ↑ TX (в сеть)';

				var rowBg = '';
				if (ctx.state.selectedIface === i.name) rowBg = 'background:var(--sm-accent-subtle);';
				else if (errDelta > 0) rowBg = 'background:var(--sm-danger-bg);';

				var dropTooltip = 'Системные/буферные дропы (txqueuelen/burst/GSO/VPN encap), не аппаратные ошибки линии';
				var zoneProto = [i.zone || '', i.proto || ''].filter(Boolean).join(' / ');
				var hasCarrier = (i.carrier !== undefined && i.carrier !== null);
				var carrierSig = hasCarrier ? ((i.carrier === true || i.carrier === 1) ? '1' : '0') : 'n';
				var staticSig = [
					colSig,
					i.logical || '',
					wifiSuffix,
					kindKey,
					spText,
					i.duplex || '',
					i.master || '',
					ips.join(','),
					lanNorm ? '1' : '0',
					(errDelta > 0 ? '1' : '0') + ':' + (dropDelta > 0 ? '1' : '0'),
					carrierSig,
					zoneProto,
					i.mtu || 0,
					i.mac || ''
				].join('\x01');

				return {
					i: i,
					role: role,
					isDsa: isDsa,
					roleIcon: getIfaceRoleIconMeta(role, isDsa),
					lanNorm: lanNorm,
					state: state,
					operstate: operstate,
					ips: ips,
					ipSummary: ipSummary,
					firstIpNum: firstIpNum,
					errSum: errSum,
					errDelta: errDelta,
					dropSum: dropSum,
					dropDelta: dropDelta,
					spText: spText,
					kindBadge: kindBadge,
					wifiSuffix: wifiSuffix,
					dispDownBps: dispDownBps,
					dispUpBps: dispUpBps,
					dispDownBytes: dispDownBytes,
					dispUpBytes: dispUpBytes,
					totPkts: (Number(i.rx_packets) || 0) + (Number(i.tx_packets) || 0),
					linkVal: Number(i.speed_mbps) || 0,
					zoneProto: zoneProto,
					mtuVal: Number(i.mtu) || 0,
					macVal: String(i.mac || ''),
					dirTooltip: dirTooltip,
					rowBg: rowBg,
					dropTooltip: dropTooltip,
					staticSig: staticSig
				};
			});

			var sortBy = ctx.state.ifaceSortBy || 'speed';
			var sortDir = ctx.state.ifaceSortDir || -1;
			var wifiFocus = !!ctx.state.dashWifiFocus;
			rowsData.sort(function(a, b) {
				if (wifiFocus && sortBy === 'speed') {
					var aw = a.role === 'wifi_ap' ? 1 : 0;
					var bw = b.role === 'wifi_ap' ? 1 : 0;
					if (aw !== bw) return bw - aw;
				}
				var cmp = 0;
				if (sortBy === 'iface') {
					cmp = utils.natCompare(a.i.name, b.i.name);
				} else if (sortBy === 'state') {
					cmp = a.state.rank - b.state.rank;
				} else if (sortBy === 'ip') {
					var hasIpA = a.ips.length > 0, hasIpB = b.ips.length > 0;
					if (hasIpA !== hasIpB) return hasIpA ? -1 : 1;
					if (a.firstIpNum >= 0 && b.firstIpNum >= 0) cmp = a.firstIpNum - b.firstIpNum;
					else if (a.firstIpNum >= 0 || b.firstIpNum >= 0) cmp = a.firstIpNum >= 0 ? -1 : 1;
					else cmp = utils.natCompare(a.ips[0] || '', b.ips[0] || '');
				} else if (sortBy === 'speed') {
					cmp = (a.dispDownBps + a.dispUpBps) - (b.dispDownBps + b.dispUpBps);
				} else if (sortBy === 'speed_dl') {
					cmp = a.dispDownBps - b.dispDownBps;
				} else if (sortBy === 'speed_ul') {
					cmp = a.dispUpBps - b.dispUpBps;
				} else if (sortBy === 'bytes') {
					cmp = (a.dispDownBytes + a.dispUpBytes) - (b.dispDownBytes + b.dispUpBytes);
				} else if (sortBy === 'bytes_dl') {
					cmp = a.dispDownBytes - b.dispDownBytes;
				} else if (sortBy === 'bytes_ul') {
					cmp = a.dispUpBytes - b.dispUpBytes;
				} else if (sortBy === 'pkts_err') {
					cmp = a.totPkts - b.totPkts;
				} else if (sortBy === 'err_drop') {
					cmp = (a.errSum + a.dropSum + a.errDelta + a.dropDelta) - (b.errSum + b.dropSum + b.errDelta + b.dropDelta);
				} else if (sortBy === 'link') {
					cmp = a.linkVal - b.linkVal;
					if (cmp === 0) cmp = (a.i.carrier ? 1 : 0) - (b.i.carrier ? 1 : 0);
				} else if (sortBy === 'zone') {
					var hasZA = !!a.zoneProto, hasZB = !!b.zoneProto;
					if (hasZA !== hasZB) return hasZA ? -1 : 1;
					cmp = utils.natCompare(a.zoneProto, b.zoneProto);
				} else if (sortBy === 'mtu') {
					cmp = a.mtuVal - b.mtuVal;
				} else if (sortBy === 'mac') {
					var hasMA = !!a.macVal, hasMB = !!b.macVal;
					if (hasMA !== hasMB) return hasMA ? -1 : 1;
					cmp = utils.natCompare(a.macVal, b.macVal);
				}
				if (cmp !== 0) return cmp * sortDir;
				return utils.natCompare(a.i.name, b.i.name);
			});

			return { visCols: visCols, colSig: colSig, rowsData: rowsData };
		}

		function buildSingleIfaceRow(r, visCols) {
			var refs = { cells: {} };
			var onSelectIface = h.onSelectIface;
			var onAddChart = h.onAddChart;

			function renderIfaceCell(col) {
				var colId = col.id;
				var colLbl = col.label;
				var i = r.i;
				if (colId === 'iface') {
					var roleIconEl = E('span', {
						'class': 'obs-iface-type-icon tone-' + r.roleIcon.tone,
						'title': r.roleIcon.title
					}, icons.svg(r.roleIcon.icon));
					var primaryLine = E('div', { 'class': 'obs-iface-primary' }, utils.notNull([
						E('span', buttonA11yAttrs({
							'class': 'obs-mono obs-iface-name',
							'title': 'Показать на основном графике'
						}, function() {
							if (typeof onSelectIface === 'function') onSelectIface(i.name);
						}), i.name),
						i.logical ? E('span', { 'class': 'obs-iface-logical', 'title': i.logical }, '(' + i.logical + ')') : null,
						r.kindBadge,
						r.spText ? pillEl('dim', r.spText + (i.duplex === 'half' ? ' HD' : '')) : null
					]));
					var identBox = E('div', { 'class': 'obs-iface-ident' }, utils.notNull([
						primaryLine,
						r.wifiSuffix ? E('div', { 'class': 'obs-mono obs-iface-sub', 'title': r.wifiSuffix }, r.wifiSuffix) : null
					]));
					var chartBtn = E('button', {
						'type': 'button',
						'class': 'obs-chip obs-iface-chart-btn',
						'title': 'Добавить отдельный график для ' + i.name,
						'aria-label': 'Добавить отдельный график для ' + i.name,
						'click': function(ev) {
							ev.stopPropagation();
							if (typeof onAddChart === 'function') onAddChart(i.name);
						}
					}, icons.svg('chartLine'));
					return E('td', { 'data-label': colLbl, 'class': 'h obs-iface-cell', 'style': 'overflow:hidden;' }, [
						E('div', { 'class': 'obs-iface-cell-wrap' }, [roleIconEl, identBox, chartBtn])
					]);
				}
				if (colId === 'state') {
					var stBadge = ui_kit.makeStatus(r.state.tone, r.state.label, { title: 'operstate: ' + r.operstate });
					var rawState = E('div', { 'class': 'obs-mono obs-iface-master' }, 'operstate: ' + r.operstate);
					refs.cells.stateBadge = stBadge;
					refs.cells.rawState = rawState;
					return E('td', { 'class': 'obs-iface-state', 'data-label': colLbl }, utils.notNull([
						E('details', {}, [E('summary', {}, stBadge), rawState]),
						i.master ? E('div', { 'class': 'obs-mono obs-iface-master' }, '→ ' + i.master) : null
					]));
				}
				if (colId === 'ip') {
					return E('td', { 'class': 'obs-mono', 'style': 'font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', 'data-label': colLbl, 'title': r.ips.join(', ') }, utils.notNull([
						r.ipSummary,
						r.ips.length > 1 ? pillEl('dim', '+' + (r.ips.length - 1), 'margin-left:4px;') : null
					]));
				}
				if (colId === 'speed') {
					var dnEl = E('span', { 'style': 'color:var(--obs-cyan);' }, '↓ ' + utils.fmtBitsSpeed(r.dispDownBps));
					var upEl = E('span', { 'style': 'color:var(--obs-mint);' }, '↑ ' + utils.fmtBitsSpeed(r.dispUpBps));
					var tdEl = E('td', { 'class': 'obs-mono num', 'style': 'font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', 'data-label': colLbl, 'title': r.dirTooltip }, [dnEl, ' ', upEl]);
					refs.cells.speed = { td: tdEl, dn: dnEl, up: upEl };
					return tdEl;
				}
				if (colId === 'speed_dl') {
					var dnOnlyEl = E('span', { 'style': 'color:var(--obs-cyan);' }, '↓ ' + utils.fmtBitsSpeed(r.dispDownBps));
					var tdDlEl = E('td', { 'class': 'obs-mono num', 'style': 'font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', 'data-label': colLbl, 'title': r.dirTooltip }, dnOnlyEl);
					refs.cells.speed_dl = { td: tdDlEl, span: dnOnlyEl };
					return tdDlEl;
				}
				if (colId === 'speed_ul') {
					var upOnlyEl = E('span', { 'style': 'color:var(--obs-mint);' }, '↑ ' + utils.fmtBitsSpeed(r.dispUpBps));
					var tdUlEl = E('td', { 'class': 'obs-mono num', 'style': 'font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', 'data-label': colLbl, 'title': r.dirTooltip }, upOnlyEl);
					refs.cells.speed_ul = { td: tdUlEl, span: upOnlyEl };
					return tdUlEl;
				}
				if (colId === 'bytes') {
					var tdBytes = E('td', { 'class': 'obs-mono num', 'style': 'font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', 'data-label': colLbl, 'title': r.dirTooltip },
						'↓ ' + utils.fmtBytes(r.dispDownBytes) + ' / ↑ ' + utils.fmtBytes(r.dispUpBytes));
					refs.cells.bytes = tdBytes;
					return tdBytes;
				}
				if (colId === 'bytes_dl') {
					var tdBytesDl = E('td', { 'class': 'obs-mono num', 'style': 'font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', 'data-label': colLbl, 'title': r.dirTooltip },
						'↓ ' + utils.fmtBytes(r.dispDownBytes));
					refs.cells.bytes_dl = tdBytesDl;
					return tdBytesDl;
				}
				if (colId === 'bytes_ul') {
					var tdBytesUl = E('td', { 'class': 'obs-mono num', 'style': 'font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', 'data-label': colLbl, 'title': r.dirTooltip },
						'↑ ' + utils.fmtBytes(r.dispUpBytes));
					refs.cells.bytes_ul = tdBytesUl;
					return tdBytesUl;
				}
				if (colId === 'pkts_err') {
					var pktTitle = 'Пакеты RX/TX: ' + (i.rx_packets || 0) + ' / ' + (i.tx_packets || 0);
					var pktEl = E('span', { 'title': pktTitle }, fmtCompactPkts(i.rx_packets) + '/' + fmtCompactPkts(i.tx_packets) + ' · ');
					var errEl = E('span', {
						'style': (r.errSum > 0 || r.errDelta > 0) ? 'color:var(--obs-red);font-weight:700;' : 'color:var(--obs-text3);',
						'title': 'Аппаратные/линейные ошибки (RX/TX errors)'
					}, 'e:' + r.errSum);
					var errD = r.errDelta > 0 ? pillEl('crit', '▲ +' + r.errDelta + ' err', 'margin-left:3px;', 'Рост аппаратных ошибок за интервал: +' + r.errDelta) : null;
					var dropEl = E('span', {
						'style': 'color:var(--obs-text3);',
						'title': r.dropTooltip
					}, 'd:' + r.dropSum);
					var dropD = r.dropDelta > 0 ? pillEl('dim', '+' + utils.fmtDeltaRate(i.drop_rate, r.dropDelta) + ' drop/s', 'margin-left:3px;', r.dropTooltip + ' (Δ +' + utils.fmtDeltaRate(i.drop_rate, r.dropDelta) + '/s)') : null;
					refs.cells.pkts_err = { pktEl: pktEl, errEl: errEl, errD: errD, dropEl: dropEl, dropD: dropD };
					return E('td', { 'class': 'obs-mono', 'style': 'font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', 'data-label': colLbl }, utils.notNull([pktEl, errEl, errD, ' ', dropEl, dropD]));
				}
				if (colId === 'err_drop') {
					var errEl2 = E('span', {
						'style': (r.errSum > 0 || r.errDelta > 0) ? 'color:var(--obs-red);font-weight:700;' : 'color:var(--obs-text3);',
						'title': 'Аппаратные/линейные ошибки (RX/TX errors)'
					}, 'e:' + r.errSum);
					var errD2 = r.errDelta > 0 ? pillEl('crit', '▲ +' + r.errDelta, 'margin-left:3px;', 'Рост ошибок за интервал: +' + r.errDelta) : null;
					var dropEl2 = E('span', {
						'style': (r.dropSum > 0 || r.dropDelta > 0) ? 'color:var(--obs-amber);font-weight:600;' : 'color:var(--obs-text3);',
						'title': r.dropTooltip
					}, 'd:' + r.dropSum);
					var dropD2 = r.dropDelta > 0 ? pillEl('dim', '+' + utils.fmtDeltaRate(i.drop_rate, r.dropDelta) + '/s', 'margin-left:3px;', r.dropTooltip + ' (Δ +' + utils.fmtDeltaRate(i.drop_rate, r.dropDelta) + '/s)') : null;
					refs.cells.err_drop = { errEl: errEl2, errD: errD2, dropEl: dropEl2, dropD: dropD2 };
					return E('td', { 'class': 'obs-mono', 'style': 'font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', 'data-label': colLbl }, utils.notNull([errEl2, errD2, ' · ', dropEl2, dropD2]));
				}
				if (colId === 'link') {
					var hasCarrier = (i.carrier !== undefined && i.carrier !== null);
					var carrierOn = (i.carrier === true || i.carrier === 1);
					var dupStr = i.duplex === 'full' ? 'FD' : (i.duplex === 'half' ? 'HD' : '');
					var parts = [];
					if (r.spText) parts.push(pillEl('dim', r.spText + (dupStr ? ' ' + dupStr : '')));
					else if (dupStr) parts.push(pillEl('dim', dupStr));
					if (hasCarrier) {
						parts.push(E('span', {
							'class': 'obs-pill ' + (carrierOn ? 'ok' : 'dim'),
							'style': parts.length ? 'margin-left:4px;' : ''
						}, carrierOn ? 'carrier' : 'no-link'));
					}
					if (!parts.length) return E('td', { 'class': 'obs-mono', 'style': 'color:var(--obs-text3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', 'data-label': colLbl }, '—');
					return E('td', { 'class': 'obs-mono', 'style': 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', 'data-label': colLbl }, parts);
				}
				if (colId === 'zone') {
					if (!r.zoneProto) return E('td', { 'class': 'obs-mono', 'style': 'color:var(--obs-text3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', 'data-label': colLbl }, '—');
					return E('td', { 'class': 'obs-mono', 'style': 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', 'data-label': colLbl, 'title': r.zoneProto }, utils.notNull([
						i.zone ? pillEl('info', i.zone) : null,
						i.proto ? E('span', { 'style': 'color:var(--obs-text3);' + (i.zone ? 'margin-left:5px;' : '') }, i.proto) : null
					]));
				}
				if (colId === 'mtu') {
					return E('td', { 'class': 'obs-mono num', 'style': 'font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', 'data-label': colLbl }, r.mtuVal > 0 ? String(r.mtuVal) : '—');
				}
				if (colId === 'mac') {
					return E('td', { 'class': 'obs-mono', 'style': 'font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', 'data-label': colLbl, 'title': r.macVal || '' }, r.macVal || '—');
				}
				return E('td', { 'data-label': colLbl }, '—');
			}

			var tr = E('tr', { 'class': r.state.rank === 0 ? 'obs-iface-row-down' : '', 'style': r.rowBg }, visCols.map(renderIfaceCell));
			refs.name = r.i.name;
			refs.staticSig = r.staticSig;
			refs.rowBg = r.rowBg;
			tr._smIfaceRef = refs;
			return tr;
		}

		function patchIfaceRowInPlace(tr, r) {
			var refs = tr && tr._smIfaceRef;
			if (!refs) return false;
			var i = r.i;
			var c = refs.cells;
			if (tr.classList) {
				if (r.state.rank === 0) tr.classList.add('obs-iface-row-down');
				else tr.classList.remove('obs-iface-row-down');
			}
			if (refs.rowBg !== r.rowBg) {
				tr.style.background = (ctx.state.selectedIface === i.name) ? 'var(--sm-accent-subtle)' : (r.errDelta > 0 ? 'var(--sm-danger-bg)' : '');
				refs.rowBg = r.rowBg;
			}
			if (c.stateBadge) {
				ui_kit.setStatus(c.stateBadge, r.state.tone, r.state.label);
				var statusTitle = 'operstate: ' + r.operstate;
				if (c.stateBadge.title !== statusTitle) {
					c.stateBadge.title = statusTitle;
					c.rawState.textContent = statusTitle;
				}
			}
			if (c.speed) {
				c.speed.dn.textContent = '↓ ' + utils.fmtBitsSpeed(r.dispDownBps);
				c.speed.up.textContent = '↑ ' + utils.fmtBitsSpeed(r.dispUpBps);
				c.speed.td.title = r.dirTooltip;
			}
			if (c.speed_dl) {
				c.speed_dl.span.textContent = '↓ ' + utils.fmtBitsSpeed(r.dispDownBps);
				c.speed_dl.td.title = r.dirTooltip;
			}
			if (c.speed_ul) {
				c.speed_ul.span.textContent = '↑ ' + utils.fmtBitsSpeed(r.dispUpBps);
				c.speed_ul.td.title = r.dirTooltip;
			}
			if (c.bytes) {
				c.bytes.textContent = '↓ ' + utils.fmtBytes(r.dispDownBytes) + ' / ↑ ' + utils.fmtBytes(r.dispUpBytes);
				c.bytes.title = r.dirTooltip;
			}
			if (c.bytes_dl) {
				c.bytes_dl.textContent = '↓ ' + utils.fmtBytes(r.dispDownBytes);
				c.bytes_dl.title = r.dirTooltip;
			}
			if (c.bytes_ul) {
				c.bytes_ul.textContent = '↑ ' + utils.fmtBytes(r.dispUpBytes);
				c.bytes_ul.title = r.dirTooltip;
			}
			if (c.pkts_err) {
				c.pkts_err.pktEl.textContent = fmtCompactPkts(i.rx_packets) + '/' + fmtCompactPkts(i.tx_packets) + ' · ';
				c.pkts_err.pktEl.title = 'Пакеты RX/TX: ' + (i.rx_packets || 0) + ' / ' + (i.tx_packets || 0);
				c.pkts_err.errEl.textContent = 'e:' + r.errSum;
				c.pkts_err.errEl.style.color = (r.errSum > 0 || r.errDelta > 0) ? 'var(--obs-red)' : 'var(--obs-text3)';
				c.pkts_err.errEl.style.fontWeight = (r.errSum > 0 || r.errDelta > 0) ? '700' : '';
				if (c.pkts_err.errD) {
					c.pkts_err.errD.textContent = '▲ +' + r.errDelta + ' err';
					c.pkts_err.errD.title = 'Рост аппаратных ошибок за интервал: +' + r.errDelta;
				}
				c.pkts_err.dropEl.textContent = 'd:' + r.dropSum;
				if (c.pkts_err.dropD) {
					c.pkts_err.dropD.textContent = '+' + utils.fmtDeltaRate(i.drop_rate, r.dropDelta) + ' drop/s';
					c.pkts_err.dropD.title = r.dropTooltip + ' (Δ +' + utils.fmtDeltaRate(i.drop_rate, r.dropDelta) + '/s)';
				}
			}
			if (c.err_drop) {
				c.err_drop.errEl.textContent = 'e:' + r.errSum;
				c.err_drop.errEl.style.color = (r.errSum > 0 || r.errDelta > 0) ? 'var(--obs-red)' : 'var(--obs-text3)';
				c.err_drop.errEl.style.fontWeight = (r.errSum > 0 || r.errDelta > 0) ? '700' : '';
				if (c.err_drop.errD) {
					c.err_drop.errD.textContent = '▲ +' + r.errDelta;
					c.err_drop.errD.title = 'Рост ошибок за интервал: +' + r.errDelta;
				}
				c.err_drop.dropEl.textContent = 'd:' + r.dropSum;
				c.err_drop.dropEl.style.color = (r.dropSum > 0 || r.dropDelta > 0) ? 'var(--obs-amber)' : 'var(--obs-text3)';
				c.err_drop.dropEl.style.fontWeight = (r.dropSum > 0 || r.dropDelta > 0) ? '600' : '';
				if (c.err_drop.dropD) {
					c.err_drop.dropD.textContent = '+' + utils.fmtDeltaRate(i.drop_rate, r.dropDelta) + '/s';
					c.err_drop.dropD.title = r.dropTooltip + ' (Δ +' + utils.fmtDeltaRate(i.drop_rate, r.dropDelta) + '/s)';
				}
			}
			return true;
		}

		function patchDashboardIfaceRows(ifTbody, ifaces) {
			if (!ifTbody) return 0;
			var res = computeIfaceRowsData(ifaces);
			if (!res.rowsData.length) {
				var emptySig = 'EMPTY:' + res.visCols.length;
				if (ifTbody._smEmptySig !== emptySig) {
					ifTbody.innerHTML = '';
					ifTbody.appendChild(E('tr', {}, E('td', { 'colspan': String(res.visCols.length), 'style': 'text-align:center;padding:14px;color:var(--obs-text3);' }, 'Нет интерфейсов по выбранному фильтру')));
					ifTbody._smEmptySig = emptySig;
					ifTbody._smRowMap = {};
				}
				return 0;
			}
			if (ifTbody._smEmptySig) {
				ifTbody.innerHTML = '';
				ifTbody._smEmptySig = null;
			}
			var prevMap = ifTbody._smRowMap;
			if (!prevMap) {
				prevMap = {};
				var ch = ifTbody.children || [];
				for (var k = 0; k < ch.length; k++) {
					var rRef = ch[k] && ch[k]._smIfaceRef;
					if (rRef && rRef.name) prevMap[rRef.name] = ch[k];
				}
			}
			var newMap = {};
			var desired = [];
			var patchedCount = 0;
			for (var idx = 0; idx < res.rowsData.length; idx++) {
				var r = res.rowsData[idx];
				var existing = prevMap[r.i.name];
				if (existing && existing._smIfaceRef && existing._smIfaceRef.staticSig === r.staticSig) {
					patchIfaceRowInPlace(existing, r);
					newMap[r.i.name] = existing;
					desired.push(existing);
					patchedCount++;
				} else {
					var fresh = buildSingleIfaceRow(r, res.visCols);
					newMap[r.i.name] = fresh;
					desired.push(fresh);
				}
			}
			var curChildren = [];
			var rawChildren = ifTbody.children || [];
			for (var ci = 0; ci < rawChildren.length; ci++)
				curChildren.push(rawChildren[ci]);
			for (var ri = 0; ri < curChildren.length; ri++) {
				var node = curChildren[ri];
				var nodeRef = node && node._smIfaceRef;
				if (!nodeRef || newMap[nodeRef.name] !== node)
					ifTbody.removeChild(node);
			}
			for (var di = 0; di < desired.length; di++) {
				var targetNode = desired[di];
				var atSlot = (ifTbody.children && ifTbody.children[di]) || null;
				if (atSlot !== targetNode)
					ifTbody.insertBefore(targetNode, atSlot);
			}
			ifTbody._smRowMap = newMap;
			return patchedCount;
		}

		function buildDashboardIfaceRows(ifaces) {
			var res = computeIfaceRowsData(ifaces);
			if (!res.rowsData.length) {
				return [E('tr', {}, E('td', { 'colspan': String(res.visCols.length), 'style': 'text-align:center;padding:14px;color:var(--obs-text3);' }, 'Нет интерфейсов по выбранному фильтру'))];
			}
			return res.rowsData.map(function(r) {
				return buildSingleIfaceRow(r, res.visCols);
			});
		}

		function getUplinkState(meta) {
			if (meta.isDown || meta.healthStatus === 'err' || meta.healthStatus === 'down')
				return { text: 'Недоступен', tone: 'crit' };
			if (meta.healthStatus === 'icmp_filtered')
				return { text: 'ICMP фильтруется', tone: 'warn' };
			if (meta.healthStatus === 'warn' || meta.healthStatus === 'stale')
				return { text: meta.statusLabel, tone: 'warn' };
			if (meta.isServer) return { text: 'Слушает', tone: 'ok' };
			if (meta.healthStatus === 'ok') return { text: 'В норме', tone: 'ok' };
			return { text: 'Ожидание данных', tone: 'dim' };
		}

		function networkStateText(state) {
			return ui_kit.makeStatus(state.tone, state.text);
		}

		function buildNetworkStatus(snap) {
			var wan = { text: 'Нет данных', tone: 'dim' };
			var wanDevice = null;
			var severity = { ok: 0, dim: 1, warn: 2, crit: 3 };
			var uplinks = Array.isArray(snap.uplink_health) ? snap.uplink_health : [];
			uplinks.forEach(function(u) {
				var meta = utils.resolveUplinkHealthMeta(u, snap);
				if (meta.isVpn) return;
				var state = getUplinkState(meta);
				if (!wanDevice || severity[state.tone] > severity[wan.tone]) {
					wan = state;
					wanDevice = u.dev;
				}
			});

			var dnsState = utils.getDnsProbeState(snap.dns_stats || {});

			var proxy = (snap.router || {}).clash_status;
			var proxyState = { text: 'Нет данных', tone: 'dim' };
			if (proxy) {
				if (proxy.monitoring_enabled === false) proxyState.text = 'Мониторинг выключен';
				else if (proxy.reachable && proxy.auth_ok === false) proxyState = { text: 'Ошибка авторизации API', tone: 'warn' };
				else if (proxy.reachable) proxyState = { text: 'API доступен', tone: 'ok' };
				else if (proxy.detected || proxy.api_url) proxyState = { text: 'API не отвечает', tone: 'warn' };
				else proxyState.text = 'Не обнаружен';
			}

			return [
				['WAN', wan, wanDevice],
				['DNS', dnsState, dnsState.target],
				['Proxy', proxyState, proxy && proxy.engine]
			].map(function(entry) {
				return E('div', { 'class': 'obs-network-status-item' }, utils.notNull([
					E('dt', {}, entry[0]),
					E('dd', {}, utils.notNull([
						networkStateText(entry[1]),
						entry[2] ? E('small', {}, entry[2]) : null
					]))
				]));
			});
		}

		function buildDashboardUplinkTable(snap) {
			var list = Array.isArray(snap.uplink_health) ? snap.uplink_health : [];
			if (!list.length) return E('p', { 'class': 'obs-network-empty' }, 'Нет данных об аплинках и VPN.');
			return E('table', { 'class': 'obs-network-table', 'aria-labelledby': 'obs-network-uplinks-title' }, [
				E('thead', {}, E('tr', {}, ['Интерфейс', 'Состояние', 'Измерения'].map(function(title) {
					return E('th', { 'scope': 'col' }, title);
				}))),
				E('tbody', {}, list.map(function(u) {
					var meta = utils.resolveUplinkHealthMeta(u, snap);
					var role = meta.isServer ? 'VPN-сервер' : (meta.isVpn ? 'VPN' : 'WAN');
					var transport = u.underlay_dev ? ' · через ' + u.underlay_dev : '';
					var measurements = [];
					if (!meta.isServer && meta.healthStatus !== 'icmp_filtered' && u.rtt_ms != null) {
						measurements.push(utils.fmtRtt(u.rtt_ms));
						if (u.loss_pct != null) measurements.push('потери ' + u.loss_pct + '%');
					}
					if (meta.isVpn) {
						if (u.latest_handshake_sec != null) measurements.push('HS ' + utils.fmtHandshakeAge(u.latest_handshake_sec));
						if (meta.isServer) measurements.push('пиры ' + (u.active_peers || 0) + '/' + (u.peer_count || 0));
					} else if (u.gw_neigh_state && !measurements.length) {
						measurements.push('шлюз ' + u.gw_neigh_state);
					}
					return E('tr', { 'data-uplink-dev': u.dev }, [
						E('th', { 'scope': 'row' }, [E('strong', {}, u.dev || '—'), E('small', {}, role + transport)]),
						E('td', {}, networkStateText(getUplinkState(meta))),
						E('td', { 'class': 'obs-network-measurements' }, measurements.length ? measurements.map(function(value) {
							return E('span', {}, value);
						}) : '—')
					]);
				}))
			]);
		}

		function buildDashboardUplinkHealthBody(snap) {
			var list = (snap && Array.isArray(snap.uplink_health)) ? snap.uplink_health : [];
			if (!list.length) {
				return [E('div', { 'class': 'obs-panel-body', 'style': 'color:var(--obs-text3);font-size:var(--obs-text-sm);text-align:center;' },
					'Нет данных о здоровье WAN / VPN аплинков')];
			}
			return [E('div', { 'class': 'obs-zones', 'style': 'padding:12px 14px;margin-bottom:0;' }, list.map(function(u) {
				var meta = utils.resolveUplinkHealthMeta(u, snap);
				var borderStyle = 'display:flex;flex-direction:column;gap:6px;background:var(--obs-bg2);';
				if (!meta.isServer) {
					if (meta.healthStatus === 'err' || meta.healthStatus === 'down') {
						borderStyle += 'border-color:var(--sm-danger-border);box-shadow:inset 3px 0 0 var(--obs-red);';
					} else if (meta.healthStatus === 'warn' || meta.healthStatus === 'stale' || meta.healthStatus === 'icmp_filtered' || (u.loss_pct != null && Number(u.loss_pct) > 0)) {
						borderStyle += 'border-color:var(--sm-warning-border);';
					}
				}

				if (meta.isServer) {
					var srvBadgeCls = meta.isDown ? 'dim' : 'ok';
					var srvStatusLbl = meta.isDown ? String(u.state || 'down').toUpperCase() : 'Сервер UP';
					return E('div', { 'class': 'obs-zone', 'style': borderStyle, 'data-uplink-dev': u.dev }, utils.notNull([
						E('div', { 'class': 'obs-zone-head' }, [
							E('div', { 'class': 'obs-zone-title' }, [
								E('span', { 'class': 'zn' }, u.dev || '—')
							]),
							E('span', { 'class': 'obs-pill ' + srvBadgeCls, 'style': 'flex:none;' }, srvStatusLbl)
						]),
						E('div', { 'class': 'obs-zone-tags' }, utils.notNull([
							pillEl('violet', 'VPN Сервер'),
							u.tool ? pillEl('dim', String(u.tool).toUpperCase()) : null
						])),
						E('div', { 'class': 'obs-mono', 'style': 'font-size:var(--obs-text-xs);display:flex;flex-wrap:wrap;gap:4px 8px;color:var(--obs-text2);font-variant-numeric:tabular-nums;' }, utils.notNull([
							u.listen_port ? E('span', {}, 'Listen :' + u.listen_port) : null,
							E('span', {}, 'Пиры: ' + (u.active_peers || 0) + '/' + (u.peer_count || 0)),
							E('span', {}, 'Handshake: ' + utils.fmtHandshakeAge(u.latest_handshake_sec))
						])),
						((u.transfer_rx || 0) > 0 || (u.transfer_tx || 0) > 0)
							? E('div', { 'class': 'obs-mono obs-zone-foot', 'style': 'font-size:var(--obs-text-2xs);color:var(--obs-text3);font-variant-numeric:tabular-nums;' },
								'↓' + utils.fmtBytes(u.transfer_rx || 0) + ' ↑' + utils.fmtBytes(u.transfer_tx || 0))
							: null
					]));
				}

				var stPillCls = 'ok';
				if (meta.healthStatus === 'ok') stPillCls = 'ok';
				else if (meta.healthStatus === 'err' || meta.healthStatus === 'down') stPillCls = 'crit';
				else if (meta.healthStatus === 'warn' || meta.healthStatus === 'stale' || meta.healthStatus === 'icmp_filtered') stPillCls = 'warn';
				else if (meta.healthStatus === 'idle') stPillCls = 'dim';

				var isIcmpFiltered = meta.healthStatus === 'icmp_filtered';
				var gwArpTitle = u.gw_neigh_state ? ('Соседство ARP/NDP до шлюза: ' + u.gw_neigh_state) : '';
				var rttText = isIcmpFiltered
					? 'RTT: filtered'
					: (u.rtt_ms != null ? ('RTT: ' + utils.fmtRtt(u.rtt_ms)) : (meta.isVpnUplink ? 'RTT: n/a' : 'RTT: —'));
				var lossEl = (!isIcmpFiltered && u.loss_pct != null && !(meta.isVpnUplink && u.rtt_ms == null && meta.healthStatus === 'ok'))
					? E('span', { 'style': Number(u.loss_pct) > 0 ? 'color:var(--obs-amber);font-weight:700;' : '' }, 'Loss: ' + u.loss_pct + '%')
					: null;

				return E('div', { 'class': 'obs-zone', 'style': borderStyle, 'data-uplink-dev': u.dev }, utils.notNull([
					E('div', { 'class': 'obs-zone-head' }, [
						E('div', { 'class': 'obs-zone-title' }, [
							E('span', { 'class': 'zn' }, u.dev || '—')
						]),
						E('span', { 'class': 'obs-pill ' + stPillCls, 'style': 'flex:none;', 'title': gwArpTitle || meta.statusLabel }, meta.statusLabel)
					]),
					E('div', { 'class': 'obs-zone-tags' }, utils.notNull([
						pillEl(meta.isVpn ? 'violet' : 'info', meta.isVpn ? 'VPN' : 'WAN'),
						u.tool ? pillEl('dim', String(u.tool).toUpperCase()) : null,
						u.underlay_dev ? pillEl('info', 'via ' + u.underlay_dev, null, 'Базовый интерфейс (underlay)') : null
					])),
					E('div', { 'class': 'obs-mono', 'style': 'font-size:var(--obs-text-xs);display:flex;flex-wrap:wrap;gap:4px 8px;color:var(--obs-text2);font-variant-numeric:tabular-nums;' }, utils.notNull([
						E('span', {}, rttText),
						lossEl,
						u.gw_neigh_state ? E('span', { 'style': 'font-size:var(--obs-text-2xs);color:var(--obs-text3);', 'title': gwArpTitle }, 'GW ARP: ' + u.gw_neigh_state) : null,
						u.target_ip ? E('span', { 'style': 'font-size:var(--obs-text-2xs);color:var(--obs-text3);' }, '→ ' + u.target_ip) : null
					])),
					(!isIcmpFiltered && u.sli_samples != null && u.sli_samples > 1) ? E('div', { 'class': 'obs-mono', 'style': 'font-size:var(--obs-text-2xs);display:flex;flex-wrap:wrap;gap:8px;color:var(--obs-text3);' }, utils.notNull([
						E('span', { 'style': (u.sli_loss_pct > 0) ? 'color:var(--obs-amber);font-weight:700;' : '' }, 'SLI(' + u.sli_samples + '): Loss ' + (u.sli_loss_pct != null ? (u.sli_loss_pct + '%') : '—')),
						u.sli_p95_ms != null ? E('span', {}, 'p95 ' + u.sli_p95_ms + 'ms') : null,
						u.sli_jitter_ms != null ? E('span', { 'style': (u.sli_jitter_ms > 20) ? 'color:var(--obs-amber);font-weight:700;' : '' }, 'Jitter ' + u.sli_jitter_ms + 'ms') : null
					])) : null,
					meta.isVpn ? E('div', { 'class': 'obs-mono', 'style': 'font-size:var(--obs-text-xs);display:flex;flex-wrap:wrap;gap:8px;color:var(--obs-text3);' }, [
						E('span', {}, 'Пиры: ' + (u.active_peers || 0) + '/' + (u.peer_count || 0)),
						E('span', {}, 'Handshake: ' + utils.fmtHandshakeAge(u.latest_handshake_sec))
					]) : null,
					(u.endpoint || (meta.isVpn && ((u.transfer_rx || 0) > 0 || (u.transfer_tx || 0) > 0)))
						? E('div', { 'class': 'obs-mono', 'style': 'font-size:var(--obs-text-2xs);color:var(--obs-text3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', 'title': u.endpoint || '' },
							(u.endpoint ? ('EP: ' + u.endpoint) : '') +
							((u.transfer_rx || u.transfer_tx) ? ((u.endpoint ? ' · ' : '') + '↓' + utils.fmtBytes(u.transfer_rx || 0) + ' ↑' + utils.fmtBytes(u.transfer_tx || 0)) : ''))
						: null
				]));
			}))];
		}

		function aggregateQdiscs(qList) {
			var map = {};
			var order = [];
			(Array.isArray(qList) ? qList : []).forEach(function(q) {
				if (!q) return;
				var dev = String(q.dev || q.ifname || 'unknown');
				var kind = String(q.kind || q.qdisc || 'qdisc');
				var key = dev + ':' + kind;
				if (!map[key]) {
					map[key] = {
						dev: dev,
						kind: kind,
						queues: 0,
						dropped_delta: 0,
						overlimits_delta: 0,
						dropped: 0,
						overlimits: 0,
						requeues: 0,
						backlog_bytes: 0
					};
					order.push(map[key]);
				}
				var agg = map[key];
				agg.queues += Math.max(1, Number(q.queues) || 1);
				agg.dropped_delta += Number(q.dropped_delta) || 0;
				agg.overlimits_delta += Number(q.overlimits_delta) || 0;
				agg.dropped += Number(q.dropped) || 0;
				agg.overlimits += Number(q.overlimits) || 0;
				agg.requeues += Number(q.requeues) || 0;
				agg.backlog_bytes += Number(q.backlog_bytes) || 0;
			});
			return order;
		}

		function normalizeIncidentKey(ev) {
			var msg = String((ev && ev.message) || '').trim();
			var norm = msg
				.replace(/^[A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4}\s+/i, '')
				.replace(/^(daemon|kern|user|auth|local\d)\.(info|warn|err|notice|debug)\s+/i, '')
				.replace(/\b(dnsmasq\[\d+\]:)\s*\d+\s+/gi, '$1 ')
				.replace(/\bquery\[\w+\]\s+/gi, function(m) { return m.toLowerCase(); })
				.replace(/([:/]\d{4,5})\b/g, ':*')
				.replace(/(#\d{2,5})\b/g, '#*')
				.replace(/\b(id|qid|port|seq)[=:\s]+\d+\b/gi, '$1=*')
				.replace(/\[\d+\]/g, '[*]');
			var src = (ev && ev.source === 'state') ? ('STATE:' + (ev.tag || 'NET')) : String((ev && ev.tag) || 'SYS').toUpperCase();
			var sev = String((ev && ev.severity) || 'info').toLowerCase();
			return sev + '|' + src + '|' + norm;
		}

		function dedupeIncidents(events) {
			var ordered = (Array.isArray(events) ? events : []).filter(Boolean).slice();
			ordered.sort(function(a, b) {
				var ta = Number(a.ts || 0);
				var tb = Number(b.ts || 0);
				if (ta > 1e12) ta = Math.floor(ta / 1000);
				if (tb > 1e12) tb = Math.floor(tb / 1000);
				return tb - ta;
			});
			var map = {};
			var out = [];
			ordered.forEach(function(ev) {
				var k = normalizeIncidentKey(ev);
				var cnt = Math.max(1, Number(ev.repeat_count) || Number(ev.count) || 1);
				if (!map[k]) {
					map[k] = { ev: ev, count: cnt };
					out.push(map[k]);
				} else {
					map[k].count += cnt;
				}
			});
			return out;
		}

		function buildKernelNetStrip(snap) {
			var kn = (snap && snap.kernel_net) ? snap.kernel_net : null;
			if (!kn) {
				return E('div', { 'class': 'obs-mono', 'style': 'font-size:var(--obs-text-xs);color:var(--obs-text3);' }, 'Счётчики TCP-стека (/proc/net/snmp) ожидают первый сэмпл...');
			}
			var rPct = Number(kn.retrans_pct || 0);
			var ctPct = Number(kn.conntrack_pct || 0);
			var fdPct = Number(kn.fd_pct || 0);
			var rCls = rPct >= 5 ? 'crit' : (rPct >= 1 ? 'warn' : 'ok');
			var ctCls = ctPct >= 95 ? 'crit' : (ctPct >= 80 ? 'warn' : 'ok');
			var fdCls = fdPct >= 90 ? 'crit' : (fdPct >= 75 ? 'warn' : '');
			var qList = aggregateQdiscs(kn.qdiscs);
			var qDropD = qList.reduce(function(a, q) { return a + Number(q.dropped_delta || 0); }, 0);
			var qOverD = qList.reduce(function(a, q) { return a + Number(q.overlimits_delta || 0); }, 0);
			var qCls = qDropD > 0 ? 'warn' : '';
			var dp = (snap && snap.data_plane) ? snap.data_plane : null;
			var dpCpu = (dp && dp.cpu) ? dp.cpu : null;
			var dpSn = (dp && dp.softnet) ? dp.softnet : null;
			var siqPct = dpCpu ? Number(dpCpu.softirq_pct || 0) : null;
			var siqCls = (siqPct != null) ? (siqPct >= 60 ? 'crit' : (siqPct >= 35 ? 'warn' : 'info')) : 'dim';
			var snDrop = dpSn ? (Number(dpSn.dropped_delta) || 0) : 0;
			var snSqz = dpSn ? (Number(dpSn.time_squeeze_delta) || 0) : 0;
			return E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;' }, utils.notNull([
				pillEl(rCls, 'TCP Retrans: ' + rPct.toFixed(1) + '% (' + (kn.retrans_delta || 0) + ')', null, 'Ретрансмиты TCP за интервал (' + (kn.retrans_delta || 0) + ' из ' + (kn.out_segs_delta || 0) + ' сегм.)'),
				pillEl((kn.timeouts_delta || 0) > 0 ? 'warn' : 'info', 'Timeouts: ' + (kn.timeouts_delta || 0) + ' · SYN-retx: ' + (kn.syn_retrans_delta || 0), null, 'Таймауты TCP / SYN Retrans за интервал'),
				pillEl((kn.listen_drops_delta || 0) > 0 ? 'crit' : 'info', 'ListenDrops: ' + (kn.listen_drops_delta || 0) + ' · InErrs: ' + (kn.in_errs_delta || 0), null, 'Сбросы listen-очереди сокетов / InErrs'),
				pillEl(ctCls, 'Conntrack: ' + (kn.conntrack_count || 0) + '/' + (kn.conntrack_max || 0) + ' (' + ctPct + '%)', null, 'Заполнение таблицы nf_conntrack'),
				(kn.fd_max > 0) ? pillEl(fdCls || 'info', 'FD: ' + (kn.fd_used || 0) + '/' + kn.fd_max + ' (' + fdPct + '%)', null, 'Открытые файловые дескрипторы ядра (/proc/sys/fs/file-nr)') : null,
				qList.length ? pillEl(qCls || 'info', 'Qdisc(' + qList.length + '): drop +' + qDropD + ' · over +' + qOverD, null, 'Очереди tc -s qdisc: дропы и overlimits за интервал') : null,
				(siqPct != null) ? pillEl(siqCls, 'SoftIRQ: ' + siqPct.toFixed(1) + '%', null, 'Доля SoftIRQ CPU (макс. ядро #' + (dpCpu.max_core_idx || 0) + ': ' + Number(dpCpu.max_core_busy_pct || 0).toFixed(1) + '%)') : null,
				(snDrop > 0) ? pillEl(snDrop >= 10 ? 'crit' : 'warn', 'Softnet drop +' + snDrop, null, 'Дропы очереди /proc/net/softnet_stat за тик (всего ' + fmtInt(dpSn.dropped_total || 0) + ')') : null,
				(snSqz > 0) ? pillEl('warn', 'Softnet squeeze +' + snSqz, null, 'time_squeeze /proc/net/softnet_stat за тик (всего ' + fmtInt(dpSn.time_squeeze_total || 0) + ')') : null
			]));
		}

		function computeClientDataPlaneHints(dp) {
			if (!dp) return [];
			if (Array.isArray(dp.hints)) return dp.hints;
			var hints = [];
			var sn = dp.softnet || {};
			var cpu = dp.cpu || {};
			var fp = dp.fastpath || {};
			var procs = Array.isArray(dp.top_net_procs) ? dp.top_net_procs : [];
			var dropD = Number(sn.dropped_delta || 0);
			var sqzD = Number(sn.time_squeeze_delta || 0);
			if (dropD > 0) {
				hints.push({
					id: 'softnet_dropped',
					severity: dropD >= 10 ? 'err' : 'warn',
					title: 'Дропы очереди softnet (+' + dropD + ', всего ' + (sn.dropped_total || 0) + ')',
					detail: 'Переполнение netdev backlog при обработке входящих пакетов. Увеличьте net.core.netdev_max_backlog, включите RPS/XPS или Selective Fast Path.'
				});
			}
			if (sqzD > 0) {
				hints.push({
					id: 'softnet_squeeze',
					severity: 'warn',
					title: 'Нехватка бюджета NAPI softnet (+' + sqzD + ')',
					detail: 'SoftIRQ не успевает обработать очередь за один цикл NAPI. Проверьте загрузку ядер или увеличьте net.core.netdev_budget.'
				});
			}
			var sbCpu = 0;
			for (var i = 0; i < procs.length; i++) {
				if (procs[i]) {
					var pn = String(procs[i].name || '').toLowerCase();
					if ((pn.indexOf('sing-box') === 0 || pn.indexOf('podkop-engine') === 0) && Number(procs[i].cpu_pct || 0) > sbCpu) {
						sbCpu = Number(procs[i].cpu_pct || 0);
					}
				}
			}
			var isAllScope = (fp.intercept_scope === 'all' || fp.effective_scope === 'all' || fp.effective_scope === 'all_fallback');
			if (sbCpu > 70 && fp.truba_active && isAllScope) {
				hints.push({
					id: 'singbox_high_cpu_all',
					severity: 'warn',
					title: 'Высокая нагрузка sing-box (' + sbCpu.toFixed(1) + '% ядра) в режиме All',
					detail: (fp.effective_scope === 'all_fallback')
						? 'Весь трафик идёт через userspace sing-box (активен all_fallback из-за DNS-режима). Включите FakeIP и Selective (Fast Path) в настройках Proxy.'
						: 'Весь LAN-трафик перехватывается в userspace. Включите Selective (Fast Path) в настройках Proxy для обхода прямого трафика через ядро.'
				});
			}
			if (Number(cpu.max_core_busy_pct || 0) >= 85 && Number(cpu.softirq_pct || 0) >= 35) {
				hints.push({
					id: 'softirq_saturation',
					severity: 'warn',
					title: 'Насыщение SoftIRQ (ядро #' + (cpu.max_core_idx || 0) + ': ' + Number(cpu.max_core_busy_pct || 0).toFixed(1) + '%, SoftIRQ ' + Number(cpu.softirq_pct || 0).toFixed(1) + '%)',
					detail: 'Сетевые прерывания перегружают ядро CPU. Проверьте IRQ affinity / RPS или включите Selective Fast Path / Hardware Flow Offloading.'
				});
			}
			return hints;
		}

		function buildDataPlaneSummaryBadges(snap) {
			var dp = (snap && snap.data_plane) ? snap.data_plane : null;
			if (!dp) return [pillEl('dim', 'Ожидание сэмпла...')];
			var cpu = dp.cpu || {};
			var sn = dp.softnet || {};
			var fp = dp.fastpath || {};
			var badges = [];
			var siq = Number(cpu.softirq_pct || 0);
			var siqCls = siq >= 60 ? 'crit' : (siq >= 35 ? 'warn' : 'info');
			badges.push(pillEl(siqCls, 'SoftIRQ ' + siq.toFixed(1) + '%', null, 'Доля времени CPU на обработку сетевых SoftIRQ'));
			var maxBusy = Number(cpu.max_core_busy_pct || 0);
			var maxIdx = cpu.max_core_idx != null ? cpu.max_core_idx : 0;
			var maxCls = maxBusy >= 90 ? 'crit' : (maxBusy >= 75 ? 'warn' : 'dim');
			badges.push(pillEl(maxCls, 'Max Core #' + maxIdx + ' ' + maxBusy.toFixed(1) + '%', null, 'Наиболее загруженное ядро CPU'));
			if (fp.truba_active && fp.available) {
				var fpPct = Number(fp.fastpath_pct || 0);
				var hasDpFlow = (Number(fp.fastpath_bytes_delta || 0) + Number(fp.tproxy_bytes_delta || 0)) > 0;
				var fpCls = fpPct >= 60 ? 'ok' : ((hasDpFlow && fpPct < 30) ? 'warn' : 'cyan');
				badges.push(pillEl(fpCls, 'Fast Path ' + fpPct.toFixed(1) + '%', null, 'Доля байт в обход TPROXY через Fast Path ядра'));
			} else if (fp.truba_active && (fp.effective_scope || fp.intercept_scope)) {
				badges.push(pillEl(fp.effective_scope === 'all_fallback' ? 'warn' : 'dim', String(fp.effective_scope || fp.intercept_scope)));
			}
			var snDrop = Number(sn.dropped_delta || 0);
			if (snDrop > 0) {
				badges.push(pillEl(snDrop >= 10 ? 'crit' : 'warn', 'Softnet drop +' + snDrop, null, 'Дропы /proc/net/softnet_stat за тик'));
			}
			return badges;
		}

		function buildDataPlanePanelBody(snap) {
			var dp = (snap && snap.data_plane) ? snap.data_plane : null;
			if (!dp) {
				return [E('div', { 'class': 'obs-panel-body', 'style': 'color:var(--obs-text3);font-size:var(--obs-text-sm);' },
					'Счётчики Data Plane (/proc/stat, /proc/net/softnet_stat, nft) ожидают первый сэмпл...')];
			}
			var cpu = dp.cpu || {};
			var sn = dp.softnet || {};
			var fp = dp.fastpath || {};
			var procs = Array.isArray(dp.top_net_procs) ? dp.top_net_procs : [];
			var hints = computeClientDataPlaneHints(dp);

			// 1. CPU Breakdown card
			var usrP = Math.max(0, Number(cpu.usr_pct || 0));
			var sysP = Math.max(0, Number(cpu.sys_pct || 0));
			var siqP = Math.max(0, Number(cpu.softirq_pct || 0));
			var irqP = Math.max(0, Number(cpu.irq_pct || 0));
			var ioP = Math.max(0, Number(cpu.iowait_pct || 0));
			var busyP = Math.max(0, Number(cpu.busy_pct || 0));
			var segSum = usrP + sysP + siqP + irqP;
			var segScale = segSum > 100 ? (100 / segSum) : 1;
			var perCore = Array.isArray(cpu.per_core) ? cpu.per_core : [];

			var cardCpu = E('div', { 'class': 'obs-dp-card' }, [
				E('div', { 'class': 'obs-dp-card-head' }, [
					ui_kit.makeHeading(4, 'CPU Breakdown (' + (cpu.cores || perCore.length || 1) + ' ядер)', { 'class': 'obs-label' }),
					E('div', { 'style': 'display:flex;gap:4px;align-items:center;flex-wrap:wrap;' }, [
						pillEl(busyP >= 85 ? 'crit' : (busyP >= 60 ? 'warn' : 'ok'), 'Busy ' + busyP.toFixed(1) + '%'),
						pillEl(Number(cpu.max_core_busy_pct || 0) >= 90 ? 'crit' : (Number(cpu.max_core_busy_pct || 0) >= 75 ? 'warn' : 'dim'),
							'Max #' + (cpu.max_core_idx || 0) + ' ' + Number(cpu.max_core_busy_pct || 0).toFixed(1) + '%')
					])
				]),
				E('div', { 'class': 'obs-dp-stackbar', 'title': 'usr ' + usrP.toFixed(1) + '% · sys ' + sysP.toFixed(1) + '% · softirq ' + siqP.toFixed(1) + '% · irq ' + irqP.toFixed(1) + '%' }, [
					E('span', { 'class': 'obs-dp-seg obs-dp-seg-usr', 'style': 'width:' + (usrP * segScale).toFixed(2) + '%;' }),
					E('span', { 'class': 'obs-dp-seg obs-dp-seg-sys', 'style': 'width:' + (sysP * segScale).toFixed(2) + '%;' }),
					E('span', { 'class': 'obs-dp-seg obs-dp-seg-softirq', 'style': 'width:' + (siqP * segScale).toFixed(2) + '%;' }),
					E('span', { 'class': 'obs-dp-seg obs-dp-seg-irq', 'style': 'width:' + (irqP * segScale).toFixed(2) + '%;' })
				]),
				E('div', { 'class': 'obs-dp-legend obs-mono' }, utils.notNull([
					E('span', { 'class': 'obs-dp-leg-item' }, [E('i', { 'class': 'obs-dp-dot obs-dp-seg-usr' }), 'usr ' + usrP.toFixed(1) + '%']),
					E('span', { 'class': 'obs-dp-leg-item' }, [E('i', { 'class': 'obs-dp-dot obs-dp-seg-sys' }), 'sys ' + sysP.toFixed(1) + '%']),
					E('span', { 'class': 'obs-dp-leg-item' }, [E('i', { 'class': 'obs-dp-dot obs-dp-seg-softirq' }), 'softirq ' + siqP.toFixed(1) + '%']),
					E('span', { 'class': 'obs-dp-leg-item' }, [E('i', { 'class': 'obs-dp-dot obs-dp-seg-irq' }), 'irq ' + irqP.toFixed(1) + '%']),
					ioP > 0 ? E('span', { 'class': 'obs-dp-leg-item' }, 'iowait ' + ioP.toFixed(1) + '%') : null
				])),
				perCore.length ? E('div', { 'class': 'obs-dp-cores' }, perCore.map(function(c) {
					var cb = Math.min(100, Math.max(0, Number(c.busy_pct || 0)));
					var cs = Math.min(100, Math.max(0, Number(c.softirq_pct || 0)));
					var barColor = cb >= 85 ? 'var(--obs-red)' : (cb >= 65 ? 'var(--obs-amber)' : 'var(--obs-cyan)');
					return E('div', { 'class': 'obs-dp-core-row obs-mono', 'title': 'Core #' + c.id + ': busy ' + cb.toFixed(1) + '%, softirq ' + cs.toFixed(1) + '%' }, [
						E('span', { 'class': 'obs-dp-core-id' }, '#' + c.id),
						E('span', { 'class': 'obs-dp-core-track' }, [
							E('span', { 'class': 'obs-dp-core-fill', 'style': 'width:' + cb.toFixed(1) + '%;background:' + barColor + ';' })
						]),
						E('span', { 'class': 'obs-dp-core-val' }, cb.toFixed(0) + '% · siq ' + cs.toFixed(0) + '%')
					]);
				})) : null
			]);

			// 2. Top Network Processes card
			var procRows = procs.slice(0, 8).map(function(p) {
				var pCpu = Math.max(0, Number(p.cpu_pct || 0));
				var pTot = Math.max(0, Number(p.cpu_total_pct || 0));
				var pW = Math.min(100, pCpu);
				var pColor = pCpu > 70 ? 'var(--obs-red)' : (pCpu > 45 ? 'var(--obs-amber)' : 'var(--obs-cyan)');
				return E('div', {
					'class': 'obs-bar-row obs-dp-proc-row',
					'title': (p.name || 'proc') + ' (PID ' + (p.pid || 0) + '): ' + pCpu.toFixed(1) + '% от 1 ядра · ' + pTot.toFixed(1) + '% от всех ядер'
				}, [
					E('span', { 'class': 'bl obs-mono' }, [
						E('span', { 'style': 'color:var(--obs-text);font-weight:600;' }, p.name || '—'),
						E('span', { 'style': 'color:var(--obs-text3);font-size:var(--obs-text-2xs);margin-left:4px;' }, '#' + (p.pid || 0))
					]),
					E('span', { 'class': 'bt' }, [
						E('span', { 'class': 'bf', 'style': 'width:' + pW.toFixed(1) + '%;background:' + pColor + ';' })
					]),
					E('span', { 'class': 'bv obs-mono', 'style': pCpu > 70 ? 'color:var(--obs-red);font-weight:600;' : (pCpu > 45 ? 'color:var(--obs-amber);font-weight:600;' : '') }, pCpu.toFixed(1) + '%')
				]);
			});
			var cardProcs = E('div', { 'class': 'obs-dp-card' }, [
				E('div', { 'class': 'obs-dp-card-head' }, [
					ui_kit.makeHeading(4, 'Топ сетевых процессов (CPU)', { 'class': 'obs-label' }),
					pillEl('dim', procs.length ? (procs.length + ' проц.') : 'нет активных')
				]),
				procRows.length
					? E('div', { 'class': 'obs-dp-procs-list' }, procRows)
					: E('div', { 'style': 'color:var(--obs-text3);font-size:var(--obs-text-xs);padding:8px 0;' }, 'Нет сетевых процессов с заметной нагрузкой CPU.')
			]);

			// 3. Fast Path vs TPROXY card
			var scopeLabel = fp.effective_scope || fp.intercept_scope || '—';
			var scopeText = scopeLabel + (fp.dns_mode ? (' · ' + fp.dns_mode) : '');
			var scopeCls = !fp.truba_active ? 'dim' : (fp.effective_scope === 'all_fallback' ? 'warn' : (fp.available ? 'cyan' : 'dim'));
			var fpBodyEls = [];
			if (!fp.truba_active) {
				fpBodyEls.push(E('div', { 'style': 'color:var(--obs-text3);font-size:var(--obs-text-xs);padding:6px 0;' },
					'truba_proxy не запущен или отключён — трафик идёт через стандартный стек ядра.'));
				if (Number(fp.wan_bytes_delta || 0) > 0) {
					fpBodyEls.push(E('div', { 'class': 'obs-mono', 'style': 'font-size:var(--obs-text-xs);color:var(--obs-text2);margin-top:4px;' },
						'WAN Δ: ' + utils.fmtBytes(fp.wan_bytes_delta)));
				}
			} else if (!fp.available) {
				fpBodyEls.push(E('div', { 'style': 'color:var(--obs-text3);font-size:var(--obs-text-xs);padding:6px 0;' },
					fp.intercept_mode === 'tun_auto'
						? 'Перенаправление трафика выполняется sing-box (table inet sing-box). Прямой трафик обходит sing-box в ядре; диагностика доступна во вкладке Proxy → Диагностика.'
						: ('Счётчики nft table inet truba_proxy недоступны (режим ' + (fp.intercept_mode || 'tun') + ').')));
			} else {
				var fpPctV = Math.min(100, Math.max(0, Number(fp.fastpath_pct || 0)));
				var tpPctV = Math.min(100, Math.max(0, Number(fp.tproxy_pct || 0)));
				var hasDpTraffic = (Number(fp.fastpath_bytes_delta || 0) + Number(fp.tproxy_bytes_delta || 0)) > 0;
				var hitsObj = fp.hits || {};
				var hitDefs = [
					{ k: 'fakeip', lbl: 'FakeIP' },
					{ k: 'cidr', lbl: 'CIDR' },
					{ k: 'dyn', lbl: 'Dyn' },
					{ k: 'client', lbl: 'Client' },
					{ k: 'port', lbl: 'Port' },
					{ k: 'sched_block', lbl: 'Sched' }
				];
				var hitPills = [];
				hitDefs.forEach(function(hd) {
					var hv = Number(hitsObj[hd.k] || 0);
					if (hv > 0) {
						hitPills.push(pillEl(hd.k === 'sched_block' ? 'warn' : 'info', hd.lbl + ': ' + fmtInt(hv)));
					}
				});
				fpBodyEls.push(E('div', { 'class': 'obs-dp-stackbar', 'title': 'Fast Path ' + fpPctV.toFixed(1) + '% vs TPROXY ' + tpPctV.toFixed(1) + '%' }, hasDpTraffic ? [
					E('span', { 'class': 'obs-dp-seg obs-dp-seg-fastpath', 'style': 'width:' + fpPctV.toFixed(2) + '%;' }),
					E('span', { 'class': 'obs-dp-seg obs-dp-seg-tproxy', 'style': 'width:' + tpPctV.toFixed(2) + '%;' })
				] : []));
				fpBodyEls.push(E('div', { 'class': 'obs-dp-legend obs-mono' }, [
					E('span', { 'class': 'obs-dp-leg-item' }, [
						E('i', { 'class': 'obs-dp-dot obs-dp-seg-fastpath' }),
						'Fast Path ' + fpPctV.toFixed(1) + '% (' + utils.fmtBytes(fp.fastpath_bytes_delta || 0) + ')'
					]),
					E('span', { 'class': 'obs-dp-leg-item' }, [
						E('i', { 'class': 'obs-dp-dot obs-dp-seg-tproxy' }),
						'TPROXY ' + tpPctV.toFixed(1) + '% (' + utils.fmtBytes(fp.tproxy_bytes_delta || 0) + ')'
					])
				]));
				fpBodyEls.push(E('div', { 'class': 'obs-dp-fp-meta obs-mono' }, [
					E('div', { 'class': 'obs-kv' }, [
						E('span', { 'class': 'k' }, 'Новые потоки (Fast / Proxy)'),
						E('span', { 'class': 'v' }, '+' + fmtInt(fp.fastpath_new_delta || 0) + ' / +' + fmtInt(fp.proxy_new_delta || 0))
					]),
					E('div', { 'class': 'obs-kv' }, [
						E('span', { 'class': 'k' }, 'Пакеты (Fast / Proxy)'),
						E('span', { 'class': 'v' }, '+' + fmtInt(fp.fastpath_pkts_delta || 0) + ' / +' + fmtInt(fp.tproxy_pkts_delta || 0))
					]),
					E('div', { 'class': 'obs-kv' }, [
						E('span', { 'class': 'k' }, 'WAN Δ / доля TPROXY'),
						E('span', { 'class': 'v' }, utils.fmtBytes(fp.wan_bytes_delta || 0) + ' (' + Number(fp.tproxy_vs_wan_pct || 0).toFixed(1) + '%)')
					])
				]));
				if (hitPills.length) {
					fpBodyEls.push(E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:4px;margin-top:6px;' }, hitPills));
				}
			}
			var cardFastpath = E('div', { 'class': 'obs-dp-card' }, [
				E('div', { 'class': 'obs-dp-card-head' }, [
					ui_kit.makeHeading(4, fp.intercept_mode === 'tun_auto' ? 'TUN Auto · sing-box' : 'Fast Path vs TPROXY', { 'class': 'obs-label' }),
					pillEl(scopeCls, fp.truba_active ? scopeText : 'неактивен', null, 'Режим перехвата: ' + (fp.intercept_mode || 'tun') + ' · scope: ' + (fp.intercept_scope || 'all') + (fp.effective_scope ? (' → ' + fp.effective_scope) : ''))
				])
			].concat(fpBodyEls));

			// 4. Softnet & Diagnostics card
			var snDropD = Number(sn.dropped_delta || 0);
			var snSqzD = Number(sn.time_squeeze_delta || 0);
			var hasErrHint = hints.some(function(x) { return x && x.severity === 'err'; });
			var hasWarnHint = hints.some(function(x) { return x && x.severity === 'warn'; });
			var diagCls = (hasErrHint || snDropD >= 10) ? 'crit' : ((hasWarnHint || snDropD > 0 || snSqzD > 0) ? 'warn' : 'ok');
			var diagLbl = diagCls === 'crit' ? 'CRIT' : (diagCls === 'warn' ? 'WARN' : 'OK');

			var hintEls = hints.length ? hints.map(function(hi) {
				var hCls = (hi.severity === 'err') ? 'crit' : 'warn';
				return E('div', { 'class': 'obs-alert ' + hCls, 'style': 'margin-top:6px;padding:7px 10px;' }, utils.notNull([
					E('span', { 'class': 'sev' }, hCls === 'crit' ? 'ERR' : 'WARN'),
					E('div', { 'style': 'flex:1;min-width:0;' }, utils.notNull([
						E('div', { 'style': 'font-weight:600;color:var(--obs-text);font-size:var(--obs-text-xs);' }, hi.title || 'Data Plane'),
						hi.detail ? E('div', { 'style': 'font-size:var(--obs-text-2xs);color:var(--obs-text2);margin-top:2px;' }, hi.detail) : null
					])),
					(hi.id === 'singbox_high_cpu_all' && typeof ctx.switchTab === 'function') ? E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'style': 'flex:none;align-self:center;',
						'click': function() { ctx.switchTab('proxy'); }
					}, 'Открыть настройки Proxy') : null
				]));
			}) : [
				E('div', { 'class': 'obs-alert ok', 'style': 'margin-top:6px;padding:7px 10px;' }, [
					E('span', { 'class': 'sev' }, 'OK'),
					E('span', { 'style': 'font-size:var(--obs-text-xs);color:var(--obs-text2);' }, 'Насыщения SoftIRQ и потерь softnet не обнаружено.')
				])
			];

			var cardSoftnet = E('div', { 'class': 'obs-dp-card' }, [
				E('div', { 'class': 'obs-dp-card-head' }, [
					ui_kit.makeHeading(4, 'Softnet & Диагностика', { 'class': 'obs-label' }),
					pillEl(diagCls, diagLbl)
				]),
				E('div', { 'class': 'obs-dp-softnet-rows obs-mono' }, [
					E('div', { 'class': 'obs-kv' }, [
						E('span', { 'class': 'k' }, 'Processed (тик / всего)'),
						E('span', { 'class': 'v' }, '+' + fmtInt(sn.processed_delta || 0) + ' / ' + fmtInt(sn.processed_total || 0))
					]),
					E('div', { 'class': 'obs-kv' }, [
						E('span', { 'class': 'k' }, 'Dropped (+Δ / rate / всего)'),
						E('span', { 'class': 'v', 'style': snDropD > 0 ? 'color:var(--obs-red);font-weight:600;' : '' },
							'+' + fmtInt(snDropD) + ' · ' + Number(sn.dropped_rate || 0).toFixed(1) + '/s · ' + fmtInt(sn.dropped_total || 0))
					]),
					E('div', { 'class': 'obs-kv' }, [
						E('span', { 'class': 'k' }, 'Time Squeeze (+Δ / rate / всего)'),
						E('span', { 'class': 'v', 'style': snSqzD > 0 ? 'color:var(--obs-amber);font-weight:600;' : '' },
							'+' + fmtInt(snSqzD) + ' · ' + Number(sn.time_squeeze_rate || 0).toFixed(1) + '/s · ' + fmtInt(sn.time_squeeze_total || 0))
					])
				]),
				E('div', { 'class': 'obs-dp-hints' }, hintEls)
			]);

			return [E('div', { 'class': 'obs-panel-body' }, [
				E('div', { 'class': 'obs-dp-grid' }, [cardCpu, cardProcs, cardFastpath, cardSoftnet])
			])];
		}

		function buildDashboardTriageBody(snap, onRetryTriage) {
			var td = ctx.state.triageData;
			var retryFn = onRetryTriage || h.triggerOutageTriage;
			var els = [
				E('div', { 'id': 'sm-dash-kernel-strip', 'style': 'padding:9px 14px;border-bottom:1px solid var(--obs-line);' }, [
					buildKernelNetStrip(snap)
				])
			];
			if (ctx.state.triageLoading) {
				els.push(E('div', { 'class': 'obs-alert info' }, [
					E('span', { 'class': 'sev' }, 'SCAN'),
					E('span', { 'style': 'flex:1;min-width:0;word-break:break-word;' }, 'Выполняется диагностика L1 → L7 (ARP, маршруты v4/v6, 3 хопа, MTU, Bypass vs Proxy, DNS)...')
				]));
				return els;
			}
			if (ctx.state.triageError) {
				els.push(E('div', { 'class': 'obs-alert crit' }, [
					E('span', { 'class': 'sev' }, 'ERR'),
					E('span', { 'style': 'flex:1;min-width:0;' }, 'Ошибка диагностики L1 → L7: ' + ctx.state.triageError),
					E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'click': function() { if (typeof retryFn === 'function') retryFn(); }
					}, 'Повторить')
				]));
				return els;
			}
			if (!td || !td.verdict) {
				els.push(E('div', { 'class': 'obs-panel-body', 'style': 'color:var(--obs-text3);font-size:var(--obs-text-sm);' },
					'Нажмите «Проверить L1 → L7» для быстрой локализации причины пропажи или деградации интернета.'));
				return els;
			}

			var v = td.verdict;
			var vSev = (v.severity === 'err') ? 'crit' : ((v.severity === 'warn') ? 'warn' : 'ok');
			els.push(E('div', { 'class': 'obs-alert ' + vSev }, [
				E('span', { 'class': 'sev' }, vSev === 'crit' ? 'FAIL' : (vSev === 'warn' ? 'WARN' : 'OK')),
				E('div', { 'style': 'flex:1;min-width:0;' }, utils.notNull([
					E('div', { 'style': 'font-weight:600;color:var(--obs-text);' }, v.title || 'Результат проверки'),
					v.detail ? E('div', { 'style': 'font-size:var(--obs-text-xs);color:var(--obs-text2);margin-top:2px;' }, v.detail) : null
				]))
			]));

			var steps = Array.isArray(td.steps) ? td.steps : [];
			if (steps.length) {
				els.push(E('div', { 'class': 'obs-triage-steps-grid' }, steps.map(function(st) {
					var sCls = (st.status === 'ok') ? 'ok' : ((st.status === 'err') ? 'crit' : ((st.status === 'warn') ? 'warn' : 'dim'));
					return E('div', { 'class': 'obs-zone', 'style': 'padding:8px 10px;background:var(--obs-bg2);' }, [
						E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:4px;' }, [
							E('span', { 'style': 'font-weight:600;font-size:var(--obs-text-xs);color:var(--obs-text);' }, st.title || st.id),
							E('span', { 'class': 'obs-pill ' + sCls }, String(st.status || 'info').toUpperCase())
						]),
						E('div', { 'class': 'obs-mono', 'style': 'font-size:var(--obs-text-2xs);color:var(--obs-text3);word-break:break-word;' }, st.summary || '—')
					]);
				})));
			}

			var hops = Array.isArray(td.hops) ? td.hops : [];
			if (hops.length) {
				var hopContent = ['Первые хопы (1.1.1.1): '];
				hops.forEach(function(hop, idx) {
					if (idx) hopContent.push('  →  ');
					hopContent.push('Hop ' + hop.ttl + ': ' + (hop.ip || '*') + (hop.rtt_ms != null ? (' (' + hop.rtt_ms + 'ms)') : ''));
					if (hop.reached) hopContent.push(' ', icons.svg('check', { class: 'obs-inline-icon' }));
				});
				els.push(E('div', { 'class': 'obs-mono', 'style': 'padding:0 14px 12px;font-size:var(--obs-text-xs);color:var(--obs-text3);overflow-wrap:anywhere;word-break:break-word;' }, hopContent));
			}

			return els;
		}

		function buildTriageSummaryBadges(snap) {
			var badges = [];
			if (ctx.state.triageLoading) {
				badges.push(pillEl('warn', 'Проверка L1→L7...'));
			} else if (ctx.state.triageError) {
				badges.push(pillEl('crit', 'L1→L7: ошибка', null, ctx.state.triageError));
			} else if (ctx.state.triageData && ctx.state.triageData.verdict) {
				var v = ctx.state.triageData.verdict;
				var vCls = (v.severity === 'err') ? 'crit' : ((v.severity === 'warn') ? 'warn' : 'ok');
				var vLbl = (v.severity === 'err') ? 'ERR' : ((v.severity === 'warn') ? 'WARN' : 'OK');
				badges.push(pillEl(vCls, 'L1→L7: ' + vLbl, null, v.title || ''));
			} else {
				badges.push(pillEl('dim', 'L1→L7: не запускалась'));
			}
			var kn = (snap && snap.kernel_net) ? snap.kernel_net : null;
			if (kn) {
				var ctMax = Number(kn.ct_max != null ? kn.ct_max : kn.conntrack_max) || 0;
				var ctCnt = Number(kn.ct_count != null ? kn.ct_count : kn.conntrack_count) || 0;
				var ctPct = ctMax > 0 ? Math.round((ctCnt / ctMax) * 100) : 0;
				var retrD = Number(kn.tcp_retrans_delta != null ? kn.tcp_retrans_delta : kn.retrans_delta) || 0;
				var isWarn = (retrD > 10 || ctPct >= 85);
				badges.push(pillEl(isWarn ? 'warn' : 'info', 'TCP retr +' + retrD + (ctMax > 0 ? (' · CT ' + ctPct + '%') : ''), null, 'TCP retrans delta: ' + retrD + ' · Conntrack: ' + ctCnt + '/' + ctMax));
			}
			return badges;
		}

		function buildIncidentsSummaryBadges(snap) {
			var stEvents = (ctx.state.incidentsData && Array.isArray(ctx.state.incidentsData.state_events))
				? ctx.state.incidentsData.state_events
				: ((snap && Array.isArray(snap.state_incidents)) ? snap.state_incidents : []);
			var sysEvents = (ctx.state.incidentsData && Array.isArray(ctx.state.incidentsData.syslog_events))
				? ctx.state.incidentsData.syslog_events : [];
			var allEv = stEvents.concat(sysEvents);
			var errCnt = 0;
			var warnCnt = 0;
			allEv.forEach(function(ev) {
				if (!ev) return;
				if (ev.severity === 'err') errCnt++;
				else if (ev.severity === 'warn') warnCnt++;
			});
			var badges = [];
			if (errCnt > 0) {
				badges.push(pillEl('crit', 'Ошибок: ' + errCnt + (warnCnt > 0 ? (' · Предупр.: ' + warnCnt) : '')));
			} else if (warnCnt > 0) {
				badges.push(pillEl('warn', 'Предупр.: ' + warnCnt));
			} else {
				badges.push(pillEl('ok', 'Инциденты: 0'));
			}
			var kn = (snap && snap.kernel_net) ? snap.kernel_net : null;
			var qList = aggregateQdiscs(kn && kn.qdiscs);
			if (qList.length) {
				var qDropD = qList.reduce(function(acc, q) { return acc + (Number(q.dropped_delta) || 0); }, 0);
				var qTotQueues = qList.reduce(function(acc, q) { return acc + (Number(q.queues) || 1); }, 0);
				badges.push(pillEl(qDropD > 0 ? 'warn' : 'info', 'SQM: drop +' + qDropD, null, 'Очередей SQM: ' + qList.length + ' (' + qTotQueues + ' под-очередей)'));
			}
			return badges;
		}

		function buildDashboardIncidentsBody(snap) {
			var els = [];
			var kn = (snap && snap.kernel_net) ? snap.kernel_net : null;
			var qList = aggregateQdiscs(kn && kn.qdiscs);
			if (qList.length) {
				els.push(E('div', { 'style': 'padding:9px 14px;border-bottom:1px solid var(--obs-line);display:flex;flex-wrap:wrap;gap:6px;align-items:center;' }, [
					E('span', { 'class': 'obs-label', 'style': 'margin-right:4px;' }, 'SQM / Qdisc:')
				].concat(qList.map(function(q) {
					var isWarn = (q.dropped_delta > 0);
					var qSuffix = q.queues > 1 ? (' ×' + q.queues) : '';
					var text = q.dev + ' (' + q.kind + qSuffix + '): drop +' + (q.dropped_delta || 0) + ' · over +' + (q.overlimits_delta || 0) + (q.backlog_bytes ? (' · backlog ' + q.backlog_bytes + 'B') : '');
					var tip = 'Total dropped=' + q.dropped + ', overlimits=' + q.overlimits + ', requeues=' + q.requeues + (q.queues > 1 ? (', queues=' + q.queues) : '');
					return pillEl(isWarn ? 'warn' : 'info', text, null, tip);
				}))));
			}

			var stEvents = (ctx.state.incidentsData && Array.isArray(ctx.state.incidentsData.state_events))
				? ctx.state.incidentsData.state_events
				: ((snap && Array.isArray(snap.state_incidents)) ? snap.state_incidents : []);
			var sysEvents = (ctx.state.incidentsData && Array.isArray(ctx.state.incidentsData.syslog_events))
				? ctx.state.incidentsData.syslog_events : [];

			var combined = stEvents.concat(sysEvents);
			if (ctx.state.incidentsOnlyErr) {
				combined = combined.filter(function(ev) { return ev && (ev.severity === 'err' || ev.severity === 'warn'); });
			}
			var deduped = dedupeIncidents(combined).slice(0, 30);

			if (!deduped.length) {
				els.push(E('div', { 'class': 'obs-panel-body', 'style': 'color:var(--obs-text3);font-size:var(--obs-text-sm);text-align:center;' },
					ctx.state.incidentsLoading
						? 'Получение сетевых инцидентов и системного журнала...'
						: (ctx.state.incidentsOnlyErr ? 'Ошибок и предупреждений по выбранному фильтру не найдено.' : 'Сетевых инцидентов и ошибок в журнале не зафиксировано.')));
				return els;
			}

			els.push(E('div', { 'class': 'obs-alerts-scroll obs-incidents-scroll' }, deduped.map(function(entry) {
				var ev = entry.ev;
				var sevCls = (ev.severity === 'err') ? 'crit' : ((ev.severity === 'warn') ? 'warn' : ((ev.severity === 'ok') ? 'ok' : 'info'));
				var tsSec = Number(ev.ts || 0);
				if (tsSec > 1e12) tsSec = Math.floor(tsSec / 1000);
				var tStr = tsSec > 0 ? new Date(tsSec * 1000).toTimeString().slice(0, 8) : '--:--:--';
				return E('div', { 'class': 'obs-alert ' + sevCls }, utils.notNull([
					E('span', { 'class': 'sev' }, ev.source === 'state' ? ('STATE:' + (ev.tag || 'NET')) : String(ev.tag || 'SYS').toUpperCase()),
					E('time', {}, tStr),
					E('span', { 'style': 'flex:1;min-width:0;word-break:break-word;' }, ev.message || ''),
					entry.count > 1 ? E('span', {
						'class': 'obs-pill dim',
						'style': 'margin-left:auto;flex:none;font-size:var(--obs-text-2xs);padding:1px 6px;',
						'title': 'Повторяющихся событий: ' + entry.count
					}, '×' + entry.count) : null
				]));
			})));

			return els;
		}

		function ackDaemonAlertLocal(alertId) {
			if (alertId == null) return;
			if (typeof ctx.ackDaemonAlert === 'function') {
				ctx.ackDaemonAlert(alertId);
			} else {
				var cur = ctx.state.alertsData || { alerts: [], unacked: 0, schema_version: 2 };
				var arr = Array.isArray(cur.alerts) ? cur.alerts : (Array.isArray(cur.active) ? cur.active : []);
				var nextAlerts = arr.map(function(a) {
					return (a && String(a.id) === String(alertId)) ? Object.assign({}, a, { acked: true }) : a;
				});
				var unacked = 0;
				nextAlerts.forEach(function(a) { if (a && !a.acked) unacked++; });
				ctx.state.alertsData = Object.assign({}, cur, { alerts: nextAlerts, unacked: unacked });
				if (api && typeof api.callAckAlert === 'function')
					api.callAckAlert(Number(alertId) || alertId).catch(function() {});
			}
			var ab = document.getElementById('sm-dash-alerts-body');
			if (ab) {
				ab.innerHTML = '';
				buildDashboardAlertsList(ctx.state.snapshot).forEach(function(el) { ab.appendChild(el); });
			}
			if (typeof h.onAlertsUpdated === 'function') h.onAlertsUpdated();
		}

		function buildDashboardAlertsList(snap) {
			var onlyImportant = !!ctx.state.dashAlertsImportant;
			var ad = ctx.state.alertsData || {};
			var daemonAlerts = Array.isArray(ad.alerts) ? ad.alerts : (Array.isArray(ad.active) ? ad.active : []);
			var stEvents = (ctx.state.incidentsData && Array.isArray(ctx.state.incidentsData.state_events))
				? ctx.state.incidentsData.state_events
				: ((snap && Array.isArray(snap.state_incidents)) ? snap.state_incidents : []);
			var sysEvents = (ctx.state.incidentsData && Array.isArray(ctx.state.incidentsData.syslog_events))
				? ctx.state.incidentsData.syslog_events : [];

			var items = [];
			daemonAlerts.forEach(function(a) {
				if (!a) return;
				var sevRaw = String(a.severity || 'info').toLowerCase();
				var sevCls = (sevRaw === 'error' || sevRaw === 'err' || sevRaw === 'critical' || sevRaw === 'crit') ? 'crit'
					: ((sevRaw === 'warning' || sevRaw === 'warn') ? 'warn'
					: ((sevRaw === 'ok' || sevRaw === 'success') ? 'ok' : 'info'));
				var rawTs = Number(a.ts_ms || a.ts || a.created_at || 0);
				if (!isFinite(rawTs) || rawTs < 0) rawTs = 0;
				var tsMs = rawTs > 1e12 ? rawTs : (rawTs > 0 ? rawTs * 1000 : 0);
				var tsSec = tsMs > 0 ? Math.floor(tsMs / 1000) : 0;
				var tag = String(a.rule || a.tag || 'ALERT').toUpperCase();
				var msg = [a.title, a.detail].filter(Boolean).join(' — ');
				items.push({
					isDaemon: true,
					id: a.id,
					acked: !!a.acked,
					rule: a.rule,
					entity_key: a.entity_key,
					sev: sevCls,
					tag: tag,
					ts: tsSec,
					tsMs: tsMs,
					timeStr: tsMs > 0 ? new Date(tsMs).toTimeString().slice(0, 8) : '--:--:--',
					msg: msg || tag
				});
			});

			dedupeIncidents(stEvents.concat(sysEvents)).forEach(function(entry) {
				var ev = entry.ev;
				if (!ev) return;
				var sevRaw = String(ev.severity || 'info').toLowerCase();
				var sevCls = (sevRaw === 'err' || sevRaw === 'crit') ? 'crit'
					: (sevRaw === 'warn' ? 'warn' : (sevRaw === 'ok' ? 'ok' : 'info'));
				var evRawTs = Number(ev.ts_ms || ev.ts || 0);
				if (!isFinite(evRawTs) || evRawTs < 0) evRawTs = 0;
				var evTsMs = evRawTs > 1e12 ? evRawTs : (evRawTs > 0 ? evRawTs * 1000 : 0);
				var tsSec = evTsMs > 0 ? Math.floor(evTsMs / 1000) : 0;
				var tag = ev.source === 'state' ? String(ev.tag || 'NET').toUpperCase() : String(ev.tag || 'SYS').toUpperCase();
				items.push({
					isDaemon: false,
					count: entry.count || 1,
					sev: sevCls,
					tag: tag,
					ts: tsSec,
					tsMs: evTsMs,
					timeStr: evTsMs > 0 ? new Date(evTsMs).toTimeString().slice(0, 8) : '--:--:--',
					msg: ev.message || ''
				});
			});

			items.sort(function(a, b) {
				if (a.isDaemon !== b.isDaemon && (!a.acked || !b.acked)) {
					if (a.isDaemon && !a.acked) return -1;
					if (b.isDaemon && !b.acked) return 1;
				}
				return (b.tsMs || 0) - (a.tsMs || 0);
			});

			var filtered = items.filter(function(it) {
				if (!onlyImportant) return true;
				return it.sev === 'crit' || it.sev === 'warn' || (it.isDaemon && !it.acked);
			}).slice(0, 40);

			if (!filtered.length) {
				return [E('div', { 'style': 'grid-column:1 / -1;padding:18px 14px;color:var(--obs-text3);font-size:var(--obs-text-sm);text-align:center;' },
					onlyImportant ? 'Важных алертов сейчас нет' : 'Событий и алертов пока нет')];
			}

			return filtered.map(function(it) {
				var ackBtn = (it.isDaemon && !it.acked && it.id != null) ? E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'style': 'margin-left:auto;flex:none;',
					'title': 'Подтвердить (Acknowledge) алерт',
					'click': function(ev) {
						ev.stopPropagation();
						ackDaemonAlertLocal(it.id);
					}
				}, [icons.svg('check', { class: 'obs-inline-icon' }), 'Ack']) : (it.isDaemon && it.acked ? E('span', { 'class': 'obs-pill dim', 'style': 'margin-left:auto;flex:none;' }, 'ack') : null);

				var countPill = (!it.isDaemon && it.count > 1) ? E('span', {
					'class': 'obs-pill dim',
					'style': 'margin-left:auto;flex:none;font-size:var(--obs-text-2xs);padding:1px 6px;',
					'title': 'Повторяющихся событий: ' + it.count
				}, '×' + it.count) : null;

				return E('div', {
					'class': 'obs-alert ' + it.sev,
					'style': it.acked ? 'opacity:0.65;' : ''
				}, utils.notNull([
					E('span', { 'class': 'sev' }, utils.middleTruncate(it.tag, 12)),
					E('time', {}, it.timeStr),
					E('span', { 'style': 'flex:1;min-width:0;word-break:break-word;' }, it.msg),
					ackBtn || countPill
				]));
			});
		}

		function buildDashboardClientsList(clients) {
			var wifiFocus = !!ctx.state.dashWifiFocus;
			var snap = ctx.state.snapshot || {};
			var sortMode = ctx.state.dashTalkersSort || 'rx';
			var obsRange = ctx.state.obsRange || 'live';
			var liveList = Array.isArray(clients) ? clients : [];

			var liveByIp = {};
			liveList.forEach(function(c) {
				if (c && c.ip) liveByIp[c.ip] = c;
			});

			var sourceList = liveList;
			if (obsRange !== 'live') {
				var hd = getObsRangeHistoryData(obsRange);
				if (hd && Array.isArray(hd.top_clients) && hd.top_clients.length > 0) {
					sourceList = hd.top_clients.map(function(hc) {
						var liveC = (hc && hc.ip && liveByIp[hc.ip]) ? liveByIp[hc.ip] : null;
						return Object.assign({}, liveC || {}, {
							ip: hc.ip || (liveC && liveC.ip) || '',
							hostname: (liveC && (liveC.hostname || liveC.name)) || hc.name || hc.ip || '—',
							name: hc.name || (liveC && (liveC.hostname || liveC.name)) || hc.ip || '—',
							rx_bytes: Number(hc.rx_bytes) || 0,
							tx_bytes: Number(hc.tx_bytes) || 0,
							rx_bps: liveC ? (Number(liveC.rx_bps) || 0) : 0,
							tx_bps: liveC ? (Number(liveC.tx_bps) || 0) : 0,
							active_conns: liveC ? (liveC.active_conns != null ? liveC.active_conns : liveC.conn_count) : null,
							_liveRef: liveC
						});
					});
				}
			}

			var filtered = sourceList.filter(ctx.matchesClientGlobalFilter).slice().sort(function(a, b) {
				if (wifiFocus) {
					var aw = a.is_wifi ? 1 : 0;
					var bw = b.is_wifi ? 1 : 0;
					if (aw !== bw) return bw - aw;
				}
				if (sortMode === 'tx')
					return ((b.tx_bytes || 0) - (a.tx_bytes || 0)) || ((b.tx_bps || 0) - (a.tx_bps || 0));
				if (sortMode === 'speed')
					return ((b.rx_bps || 0) + (b.tx_bps || 0)) - ((a.rx_bps || 0) + (a.tx_bps || 0));
				return ((b.rx_bytes || 0) - (a.rx_bytes || 0)) || ((b.rx_bps || 0) - (a.rx_bps || 0));
			});
			if (!filtered.length) {
				return [E('div', { 'class': 'obs-panel-body', 'style': 'color:var(--obs-text3);font-size:var(--obs-text-sm);text-align:center;' },
					(sourceList && sourceList.length) ? 'Нет клиентов, соответствующих активному фильтру' : 'Пока не обнаружено активных клиентов')];
			}

			var wifiApStrip = null;
			if (wifiFocus) {
				var aps = (snap.topology && Array.isArray(snap.topology.wifi_aps)) ? snap.topology.wifi_aps : (Array.isArray(snap.wifi_aps) ? snap.wifi_aps : []);
				if (aps.length) {
					wifiApStrip = E('div', {
						'style': 'display:flex;flex-wrap:wrap;gap:6px;padding:8px 12px;border-bottom:1px solid var(--obs-line);background:var(--obs-bg2);'
					}, aps.map(function(ap) {
						var apTxt = [
							ap.ifname || ap.ssid || 'AP',
							utils.localizeBand(ap.band),
							ap.channel ? ('ch' + ap.channel) : '',
							ap.channel_busy_pct != null ? ('busy ' + ap.channel_busy_pct + '%') : '',
							ap.noise_dbm != null ? (ap.noise_dbm + 'dBm') : ''
						].filter(Boolean).join(' · ');
						return pillEl('ok', apTxt);
					}));
				}
			}

			var limit = ctx.state.dashClientsShowAll ? filtered.length : 7;
			var topClients = filtered.slice(0, limit);
			var maxMetric = 1;
			topClients.forEach(function(c) {
				var v = sortMode === 'tx' ? (Number(c.tx_bytes) || 0)
					: (sortMode === 'speed' ? ((Number(c.rx_bps) || 0) + (Number(c.tx_bps) || 0))
					: (Number(c.rx_bytes) || 0));
				if (v > maxMetric) maxMetric = v;
			});

			var barColor = sortMode === 'tx' ? 'var(--obs-mint)' : 'var(--obs-cyan)';
			var tbodyRows = topClients.map(function(c) {
				var val = sortMode === 'tx' ? (Number(c.tx_bytes) || 0)
					: (sortMode === 'speed' ? ((Number(c.rx_bps) || 0) + (Number(c.tx_bps) || 0))
					: (Number(c.rx_bytes) || 0));
				var barPct = val > 0 ? Math.max(3, Math.round((val / maxMetric) * 100)) : 0;
				var connsCnt = c.active_conns != null ? String(Number(c.active_conns)) : (c.conn_count != null ? String(Number(c.conn_count)) : '—');

				var badges = [];
				if (c.is_wifi && c.wifi) {
					var retryWarn = (c.wifi.retry_pct != null && Number(c.wifi.retry_pct) >= 15);
					badges.push(pillEl(retryWarn ? 'warn' : 'info', utils.localizeBand(c.wifi.band) || 'Wi-Fi', null,
						(c.wifi.ssid ? ('SSID: ' + c.wifi.ssid + ' · ') : '') + (c.wifi.signal != null ? (c.wifi.signal + ' dBm') : '')));
				}
				if (c.wg_client_badge && c.wg_client_badge.dev)
					badges.push(pillEl('violet', 'WG'));
				if ((c.ext_dns53_conns || 0) > 0)
					badges.push(pillEl('warn', ':53'));
				if (c.doh_suspect)
					badges.push(pillEl('warn', 'DoH'));

				var drawerPayload = c._liveRef || c;
				var displayName = c.hostname || c.name || c.ip || '—';

				var rxSpeedEl = (c.rx_bps > 0)
					? E('div', { 'style': 'font-size:var(--obs-text-2xs);color:var(--obs-cyan);white-space:nowrap;line-height:1.25;' }, '↓ ' + utils.fmtBitsSpeed(c.rx_bps))
					: E('div', { 'style': 'font-size:var(--obs-text-2xs);color:var(--obs-text3);opacity:0.65;white-space:nowrap;line-height:1.25;' }, '—');
				var txSpeedEl = (c.tx_bps > 0)
					? E('div', { 'style': 'font-size:var(--obs-text-2xs);color:var(--obs-mint);white-space:nowrap;line-height:1.25;' }, '↑ ' + utils.fmtBitsSpeed(c.tx_bps))
					: E('div', { 'style': 'font-size:var(--obs-text-2xs);color:var(--obs-text3);opacity:0.65;white-space:nowrap;line-height:1.25;' }, '—');

				return E('tr', buttonA11yAttrs({
					'class': 'obs-talker-row',
					'style': 'cursor:pointer;',
					'title': 'Открыть инспектор клиента · ' + (c.ip || '') + (c.mac ? (' · ' + c.mac) : '')
				}, function() { ctx.openEntityDrawer('client', c.ip || c.mac, displayName, drawerPayload); }), [
					E('td', { 'class': 'h', 'style': 'overflow:hidden;' }, [
						E('div', { 'style': 'display:flex;align-items:center;gap:5px;flex-wrap:nowrap;min-width:0;overflow:hidden;' }, utils.notNull([
							E('span', { 'style': 'min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' }, displayName)
						].concat(badges.map(function(b) { if (b && b.style) b.style.flexShrink = '0'; return b; }))))
					]),
					E('td', { 'style': 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums;', 'title': c.ip || '' }, c.ip || '—'),
					E('td', { 'class': 'num', 'style': 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums;' }, [
						E('div', { 'style': 'white-space:nowrap;line-height:1.25;' }, utils.fmtBytes(c.rx_bytes || 0)),
						rxSpeedEl
					]),
					E('td', { 'class': 'num', 'style': 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums;' }, [
						E('div', { 'style': 'white-space:nowrap;line-height:1.25;' }, utils.fmtBytes(c.tx_bytes || 0)),
						txSpeedEl
					]),
					E('td', { 'class': 'num', 'style': 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums;' }, connsCnt),
					E('td', {}, [
						E('div', { 'style': 'height:6px;background:var(--obs-bg2);border-radius:3px;overflow:hidden;' }, [
							E('div', { 'style': 'height:100%;width:' + barPct + '%;background:' + barColor + ';border-radius:3px;' })
						])
					])
				]);
			});

			var tbl = E('div', { 'class': 'obs-table-scroll' }, [
				E('table', { 'class': 'obs-tbl obs-tbl-fixed', 'id': 'obs-talkers', 'style': 'table-layout:fixed;width:100%;min-width:44rem;' }, [
					E('colgroup', {}, [
						E('col', { 'style': 'width:29%;' }),
						E('col', { 'style': 'width:17%;' }),
						E('col', { 'style': 'width:17%;' }),
						E('col', { 'style': 'width:17%;' }),
						E('col', { 'style': 'width:8%;' }),
						E('col', { 'style': 'width:12%;' })
					]),
					E('thead', {}, E('tr', {}, [
						E('th', {}, 'Клиент'),
						E('th', {}, 'IP'),
						E('th', { 'class': 'num' }, 'RX'),
						E('th', { 'class': 'num' }, 'TX'),
						E('th', { 'class': 'num' }, 'Соед.'),
						E('th', {}, 'Активность')
					])),
					E('tbody', {}, tbodyRows)
				])
			]);

			var footer = filtered.length > 7 ? E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-top:1px solid var(--obs-line);' }, [
				E('span', { 'class': 'obs-mono', 'style': 'font-size:var(--obs-text-xs);color:var(--obs-text3);' }, 'Показано ' + topClients.length + ' из ' + filtered.length),
				E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'click': function(ev) {
						ev.stopPropagation();
						ctx.state.dashClientsShowAll = !ctx.state.dashClientsShowAll;
						var clBody = document.getElementById('sm-dash-clients-body');
						if (clBody) L.dom.content(clBody, buildDashboardClientsList((ctx.state.snapshot && ctx.state.snapshot.clients) || []));
					}
				}, ctx.state.dashClientsShowAll ? 'Свернуть до Топ 7' : ('Показать все (' + filtered.length + ')'))
			]) : null;

			return utils.notNull([wifiApStrip, tbl, footer]);
		}

		function buildDashboardSvcsList(conns, snapOpt) {
			var mode = ctx.state.dashSvcMode || 'bps';
			var snap = snapOpt || ctx.state.snapshot || {};
			var svcMap = {};
			var totalMetric = 0;
			var hasFilter = ctx.hasAnyActiveContextFilter();
			var preTop = (!hasFilter && Array.isArray(snap.top_services) && snap.top_services.length && (!conns || !conns.length))
				? snap.top_services
				: null;

			if (preTop) {
				preTop.forEach(function(sv) {
					if (!sv) return;
					var k = sv.name || sv.service || sv.proto || 'Other';
					svcMap[k] = {
						name: k,
						count: Number(sv.count || sv.conns || 0),
						rx_bps: Number(sv.rx_bps || 0),
						tx_bps: Number(sv.tx_bps || 0),
						bps: Number(sv.bps != null ? sv.bps : ((Number(sv.rx_bps) || 0) + (Number(sv.tx_bps) || 0))),
						rx_bytes: Number(sv.rx_bytes || 0),
						tx_bytes: Number(sv.tx_bytes || 0),
						bytes: Number(sv.bytes != null ? sv.bytes : ((Number(sv.rx_bytes) || 0) + (Number(sv.tx_bytes) || 0))),
						ports: {}
					};
				});
			} else {
				(conns || []).forEach(function(c) {
					if (!ctx.state.connShowMgmt && utils.isManagementConn(c)) return;
					if (hasFilter && !ctx.matchesFilters(c)) return;
					var k = c.service || String(c.proto || 'other').toUpperCase();
					if (!svcMap[k]) {
						svcMap[k] = { name: k, count: 0, rx_bps: 0, tx_bps: 0, bps: 0, rx_bytes: 0, tx_bytes: 0, bytes: 0, ports: {} };
					}
					var e = svcMap[k];
					e.count += 1;
					var rxBps = Number(c.rx_bps) || 0;
					var txBps = Number(c.tx_bps) || 0;
					var rxBytes = Number(c.rx_bytes) || 0;
					var txBytes = Number(c.tx_bytes) || 0;
					e.rx_bps += rxBps;
					e.tx_bps += txBps;
					e.bps += (rxBps + txBps);
					e.rx_bytes += rxBytes;
					e.tx_bytes += txBytes;
					e.bytes += (rxBytes + txBytes);
					if (c.dport) e.ports[String(c.dport)] = true;
				});
			}
			var metricFn = function(sv) {
				if (mode === 'bytes') return sv.bytes;
				if (mode === 'flows') return sv.count;
				return sv.bps;
			};
			var list = Object.keys(svcMap).map(function(k) { return svcMap[k]; });
			list.forEach(function(sv) { totalMetric += metricFn(sv); });
			var effectiveMode = mode;
			if (totalMetric <= 0 && mode !== 'flows' && list.length) {
				effectiveMode = 'flows';
				totalMetric = list.reduce(function(acc, sv) { return acc + sv.count; }, 0);
			}
			var rankFn = function(sv) {
				if (effectiveMode === 'bytes') return sv.bytes;
				if (effectiveMode === 'flows') return sv.count;
				return sv.bps;
			};
			var topSvcs = list.sort(function(a, b) {
				return (rankFn(b) - rankFn(a)) || (b.count - a.count);
			}).slice(0, 7);
			if (!topSvcs.length) {
				return [E('div', { 'style': 'color:var(--obs-text3);font-size:var(--obs-text-sm);text-align:center;padding:8px 0;' },
					hasFilter ? 'Нет потоков, соответствующих активному фильтру' : 'Активных сетевых потоков сейчас не обнаружено')];
			}
			var palette = [
				'var(--obs-cyan)',
				'var(--obs-mint)',
				'var(--obs-violet, var(--obs-chart-series-3))',
				'var(--obs-amber)',
				'var(--obs-cyan)',
				'var(--obs-text3)'
			];
			var maxVal = rankFn(topSvcs[0]) || 1;
			return topSvcs.map(function(sv, idx) {
				var val = rankFn(sv);
				var pctBar = Math.max(4, Math.round((val / maxVal) * 100));
				var sharePct = totalMetric > 0 ? Math.round((val / totalMetric) * 100) : 0;
				var valLabel = effectiveMode === 'bytes' ? utils.fmtBytes(sv.bytes)
					: (effectiveMode === 'flows' ? (sv.count + ' пот.') : utils.fmtBitsSpeed(sv.bps));
				var color = palette[idx % palette.length];
				return E('div', buttonA11yAttrs({
					'class': 'obs-bar-row obs-svc-bar-row',
					'style': 'cursor:pointer;',
					'title': 'Открыть инспектор сервиса ' + sv.name + ' · Потоки: ' + sv.count + ' · ↓' + utils.fmtBitsSpeed(sv.rx_bps) + ' ↑' + utils.fmtBitsSpeed(sv.tx_bps) + ' · Объём: ' + utils.fmtBytes(sv.bytes)
				}, function() { ctx.openEntityDrawer('service', sv.name, 'Сервис: ' + sv.name, sv); }), [
					E('span', { 'class': 'bl', 'title': sv.name }, sv.name),
					E('span', { 'class': 'bt' }, E('span', { 'class': 'bf', 'style': 'width:' + pctBar + '%;background:' + color + ';' })),
					E('span', { 'class': 'bv' }, valLabel + ' · ' + sharePct + '%')
				]);
			});
		}

		function buildHistoryPanelBody(onRetryHistory) {
			var retryFn = onRetryHistory || h.fetchHistory;
			if (!ctx.state.historyData && ctx.state.historyLoading) {
				return [E('div', { 'class': 'obs-panel-body', 'style': 'color:var(--obs-text3);font-size:var(--obs-text-sm);' },
					'Чтение агрегированных интервалов с маршрутизатора...')];
			}
			if (ctx.state.historyError && !ctx.state.historyData) {
				return [E('div', { 'class': 'obs-alert crit' }, [
					E('span', { 'class': 'sev' }, 'ERR'),
					E('span', { 'style': 'flex:1;min-width:0;' }, 'История недоступна: ' + ctx.state.historyError),
					E('button', { 'type': 'button', 'class': 'obs-chip', 'click': function() { if (typeof retryFn === 'function') retryFn(true); } }, 'Повторить')
				])];
			}
			var hd = ctx.state.historyData || {};
			var series = Array.isArray(hd.series) ? hd.series : [];
			var topCli = Array.isArray(hd.top_clients) ? hd.top_clients.slice(0, 6) : [];
			var topUp = Array.isArray(hd.top_uplinks) ? hd.top_uplinks.slice(0, 6) : [];
			var topDom = Array.isArray(hd.top_domains) ? hd.top_domains.slice(0, 6) : [];
			var totRx = Number(hd.total_rx_bytes) || 0;
			var totTx = Number(hd.total_tx_bytes) || 0;

			var hCanvas = E('canvas', { 'id': 'sm-history-chart-cnv', 'class': 'sm-canvas', 'style': 'width:100%;height:175px;display:block;' });
			var hTip = E('div', { 'id': 'sm-history-chart-tip', 'class': 'obs-chart-tip obs-mono', 'hidden': 'hidden', 'style': 'display:none;' });

			function clearHistScrub() {
				ctx.state.historyHoverIdx = null;
				hTip.hidden = true;
				hTip.style.display = 'none';
				charts.drawHistoryBarChart(hCanvas, series, null);
			}

			function handleHistScrubClientX(clientX) {
				if (!series.length) {
					hTip.hidden = true;
					hTip.style.display = 'none';
					return;
				}
				var rect = hCanvas.getBoundingClientRect();
				var mx = clientX - rect.left;
				var padL = hCanvas._smHistoryPadL || utils.CHART_PAD_L, padR = 14;
				var plotW = Math.max(80, rect.width - padL - padR);
				var rel = (mx - padL) / plotW;
				if (rel < 0 || rel > 1) {
					clearHistScrub();
					return;
				}
				var idx = Math.max(0, Math.min(series.length - 1, Math.floor(rel * series.length)));
				ctx.state.historyHoverIdx = idx;
				charts.drawHistoryBarChart(hCanvas, series, idx);
				var pt = series[idx];
				var rx = Number(pt.rx_bytes != null ? pt.rx_bytes : (pt.rx || 0)) || 0;
				var tx = Number(pt.tx_bytes != null ? pt.tx_bytes : (pt.tx || 0)) || 0;
				var lbl = pt.label || pt.time || (pt.ts ? utils.fmtTimeClock(pt.ts * 1000).slice(0, 5) : ('#' + (idx + 1)));
				hTip.innerHTML = '<div class="tt">' + utils.esc(lbl) + '</div>' +
					'<div class="rx">RX ' + utils.esc(utils.fmtBytes(rx)) + '</div>' +
					'<div class="tx">TX ' + utils.esc(utils.fmtBytes(tx)) + '</div>' +
					'<div class="tt">∑ ' + utils.esc(utils.fmtBytes(rx + tx)) + '</div>';
				hTip.hidden = false;
				hTip.style.display = 'block';
				hTip.style.left = Math.min(Math.max(8, mx + 12), Math.max(8, rect.width - 180)) + 'px';
				hTip.style.top = '8px';
			}

			var histTouchStart = null;
			hCanvas.addEventListener('mousemove', function(ev) {
				handleHistScrubClientX(ev.clientX);
			});
			hCanvas.addEventListener('mouseleave', clearHistScrub);
			hCanvas.addEventListener('touchstart', function(ev) {
				if (ev.touches && ev.touches[0]) {
					histTouchStart = { x: ev.touches[0].clientX, y: ev.touches[0].clientY };
					handleHistScrubClientX(ev.touches[0].clientX);
				}
			}, { passive: true });
			hCanvas.addEventListener('touchmove', function(ev) {
				if (!ev.touches || !ev.touches[0]) return;
				var t = ev.touches[0];
				if (histTouchStart) {
					var dx = Math.abs(t.clientX - histTouchStart.x);
					var dy = Math.abs(t.clientY - histTouchStart.y);
					if (dx > dy + 4 && ev.cancelable) ev.preventDefault();
				}
				handleHistScrubClientX(t.clientX);
			}, { passive: false });
			hCanvas.addEventListener('touchend', clearHistScrub);
			hCanvas.addEventListener('touchcancel', clearHistScrub);
			if (charts.observeCanvasResize) {
				charts.observeCanvasResize(hCanvas, function() {
					charts.drawHistoryBarChart(hCanvas, series, ctx.state.historyHoverIdx);
				});
			}

			setTimeout(function() {
				var cnv = document.getElementById('sm-history-chart-cnv');
				if (cnv) charts.drawHistoryBarChart(cnv, series, ctx.state.historyHoverIdx);
			}, 0);

			function buildTopList(items, kind) {
				if (!items.length) {
					return [E('div', { 'style': 'color:var(--obs-text3);font-size:var(--obs-text-xs);padding:6px 0;' }, 'Нет данных за период')];
				}
				var maxVal = 1;
				items.forEach(function(it) {
					var v = Number(it.total_bytes != null ? it.total_bytes : (it.bytes != null ? it.bytes : ((it.rx_bytes || 0) + (it.tx_bytes || 0)))) || 0;
					if (v === 0 && kind === 'domain') v = Number(it.count != null ? it.count : (it.hits || 0)) || 0;
					if (v > maxVal) maxVal = v;
				});
				return items.map(function(it) {
					var label = kind === 'client' ? (it.hostname || it.name || it.ip || it.mac || '—')
						: (kind === 'uplink' ? (it.dev || it.name || 'wan') : (it.domain || it.name || '—'));
					var bytesVal = Number(it.total_bytes != null ? it.total_bytes : (it.bytes != null ? it.bytes : ((it.rx_bytes || 0) + (it.tx_bytes || 0)))) || 0;
					var countVal = Number(it.count != null ? it.count : (it.hits || 0)) || 0;
					var metric = bytesVal > 0 ? bytesVal : countVal;
					var pct = Math.max(3, Math.round((metric / maxVal) * 100));
					var rightTxt = bytesVal > 0 ? utils.fmtBytes(bytesVal) : (countVal + ' запр.');
					var clickable = kind === 'domain' || (kind === 'client' && it.ip);
					var lblAttrs = clickable ? buttonA11yAttrs({
						'class': 'bl',
						'style': 'flex:0 0 42%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer;color:var(--obs-cyan);',
						'title': label
					}, function() {
						if (kind === 'domain') { ctx.state.filterDomain = label; ctx.switchTab('connections'); }
						else if (kind === 'client' && it.ip) { ctx.state.filterClientIp = it.ip; ctx.switchTab('connections'); }
					}) : {
						'class': 'bl',
						'title': label
					};
					return E('div', { 'class': 'obs-bar-row' }, [
						E('span', lblAttrs, label),
						E('span', { 'class': 'bt' }, E('span', { 'class': 'bf', 'style': 'width:' + pct + '%;background:' + (kind === 'uplink' ? 'var(--obs-mint)' : 'var(--obs-cyan)') + ';' })),
						E('span', { 'class': 'bv' }, rightTxt)
					]);
				});
			}

			return [
				E('div', { 'class': 'sm-history-summary obs-mono' }, utils.notNull([
					E('span', { 'style': 'color:var(--obs-cyan);font-weight:700;' }, '↓ WAN RX: ' + utils.fmtBytes(totRx)),
					E('span', { 'style': 'color:var(--obs-mint);font-weight:700;' }, '↑ WAN TX: ' + utils.fmtBytes(totTx)),
					E('span', { 'style': 'font-weight:700;color:var(--obs-text);', 'title': 'Сумма приёма и передачи на WAN-аплинке (не суммируется с LAN)' }, '∑ WAN: ' + utils.fmtBytes(totRx + totTx)),
					pillEl('dim', 'Агрегаты (бакет)', null, 'Агрегированные интервалы за выбранный период (в отличие от 1с мгновенной скорости на KPI и живых графиках)'),
					pillEl('dim', 'WAN интерф. + conntrack', null, 'Объёмы графика/аплинков — по счётчикам WAN/VPN интерфейсов; топ клиентов и доменов — по conntrack/DNS'),
					hd.storage_bytes != null ? pillEl('dim', (hd.history_path ? (hd.history_path + ' · ') : '') + utils.fmtBytes(hd.storage_bytes), 'margin-left:auto;') : null
				])),
				E('div', { 'class': 'obs-panel-body obs-chart-wrap obs-history-chart-wrap' }, [hCanvas, hTip]),
				E('div', { 'class': 'sm-grid-3', 'style': 'padding:10px 14px 12px;border-top:1px solid var(--obs-line);' }, [
					E('div', {}, [
						ui_kit.makeHeading(4, 'Топ клиенты (' + (hd.range || ctx.state.historyRange) + ')', { 'class': 'obs-label', 'style': 'margin-bottom:6px;' }),
						E('div', {}, buildTopList(topCli, 'client'))
					]),
					E('div', {}, [
						ui_kit.makeHeading(4, 'Топ аплинки (' + (hd.range || ctx.state.historyRange) + ')', { 'class': 'obs-label', 'style': 'margin-bottom:6px;' }),
						E('div', {}, buildTopList(topUp, 'uplink'))
					]),
					E('div', {}, [
						ui_kit.makeHeading(4, 'Топ домены (' + (hd.range || ctx.state.historyRange) + ')', { 'class': 'obs-label', 'style': 'margin-bottom:6px;' }),
						E('div', {}, buildTopList(topDom, 'domain'))
					])
				])
			];
		}

		function fmtPerfMs(v) {
			if (v == null || !isFinite(Number(v))) return '—';
			var n = Number(v);
			return (n < 10 ? n.toFixed(1) : Math.round(n)) + 'ms';
		}

		function formatWsErrDetail(ds) {
			if (!ds) return '';
			var err = ds.wsLastError ? String(ds.wsLastError).trim() : '';
			var code = (ds.wsCloseCode != null && Number(ds.wsCloseCode) > 0) ? Number(ds.wsCloseCode) : 0;
			if (err && code && err.indexOf(String(code)) === -1)
				return err + ' #' + code;
			if (err) return err;
			if (code) return 'code ' + code;
			return '';
		}

		function buildDashPerfPanel(onResetPerf) {
			var ps = ctx.state.perfStats || {};
			var fastBack = utils.calcLatencyStats(ps.fastBackend);
			var fastRpc = utils.calcLatencyStats(ps.fastRpc);
			var snapBack = utils.calcLatencyStats(ps.snapBackend);
			var snapRpc = utils.calcLatencyStats(ps.snapRpc);
			var fastDom = utils.calcLatencyStats(ps.fastDom);
			var fullDom = utils.calcLatencyStats(ps.fullDom);
			var chartDraw = utils.calcLatencyStats(ps.chartDraw);

			var fastTransportP50 = (fastRpc.p50 != null && fastBack.p50 != null) ? Math.max(0, fastRpc.p50 - fastBack.p50) : null;
			var snapTransportP50 = (snapRpc.p50 != null && snapBack.p50 != null) ? Math.max(0, snapRpc.p50 - snapBack.p50) : null;

			function renderTripletRow(label, st, warnP95Ms) {
				var isWarn = (st.p95 != null && warnP95Ms && st.p95 >= warnP95Ms);
				return E('div', { 'class': 'obs-kv' }, [
					E('span', { 'class': 'k' }, label),
					E('span', { 'class': 'v', 'style': isWarn ? 'color:var(--obs-amber);font-weight:700;' : '' },
						st.count ? (fmtPerfMs(st.p50) + ' / ' + fmtPerfMs(st.p95) + ' / ' + fmtPerfMs(st.max) + ' (' + st.count + ')') : '—')
				]);
			}

			var stages = ps.snapStages || null;
			var stageEntries = [];
			if (stages) {
				[
					['conntrack', stages.conntrack_ms],
					['proxy/clash', stages.proxy_clash_ms],
					['clients', stages.clients_ms],
					['ifaces/meta', stages.meta_ifaces_ms],
					['dns', stages.dns_ms],
					['uplink', stages.uplink_health_ms],
					['router', stages.router_info_ms],
					['hist', stages.history_ms],
					['topo', stages.topology_ms],
					['incidents', stages.incidents_ms]
				].forEach(function(pair) {
					if (pair[1] != null) stageEntries.push({ name: pair[0], ms: Number(pair[1]) || 0 });
				});
				stageEntries.sort(function(a, b) { return b.ms - a.ms; });
			}

			var dominantNote = 'Сбор первых замеров (нужно несколько циклов fast/snapshot)…';
			if (snapRpc.count >= 1 || fastRpc.count >= 2) {
				var candidates = [];
				if (snapBack.p50 != null) candidates.push({ k: 'Роутер (getSnapshot: ' + (stageEntries[0] ? (stageEntries[0].name + ' ' + fmtPerfMs(stageEntries[0].ms)) : 'backend') + ')', v: snapBack.p50 });
				if (fastBack.p50 != null) candidates.push({ k: 'Роутер (getFastStats)', v: fastBack.p50 });
				if (snapTransportP50 != null) candidates.push({ k: 'Транспорт ubus/HTTP (getSnapshot)', v: snapTransportP50 });
				if (fastDom.p50 != null) candidates.push({ k: 'Браузер (Fast DOM)', v: fastDom.p50 });
				if (fullDom.p50 != null) candidates.push({ k: 'Браузер (Full DOM)', v: fullDom.p50 });
				if (chartDraw.p50 != null) candidates.push({ k: 'Браузер (Canvas графики)', v: chartDraw.p50 });
				candidates.sort(function(a, b) { return b.v - a.v; });
				if (candidates.length) {
					dominantNote = candidates[0].v < 25
						? ('Низкая нагрузка: главная фаза сейчас ' + candidates[0].k + ' (' + fmtPerfMs(candidates[0].v) + ')')
						: ('Основной вклад по медиане (p50): ' + candidates[0].k + ' — ' + fmtPerfMs(candidates[0].v));
				}
			}

			return E('div', {
				'class': 'obs-panel',
				'style': 'margin-bottom:14px;'
			}, [
				E('div', { 'class': 'obs-panel-head' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' }, utils.notNull([
						ui_kit.makeHeading(3, 'Профиль обновлений (p50 / P95 / max · N)', { 'class': 'obs-label' }),
						pillEl('info', 'fast: ' + ctx.getEffectivePollMs() + 'ms'),
						(function() {
							var ds = (api && api.getDaemonState) ? api.getDaemonState() : null;
							if (!ds) return null;
							var portSuffix = ds.port ? (' :' + ds.port) : '';
							if (ds.wsOpen || ds.mode === 'ws')
								return pillEl('ok', [icons.svg('zap', { class: 'obs-inline-icon' }), 'C++ Демон (WS)'], null, 'Прямой WebSocket от C++ демона' + portSuffix);
							var wsDetail = formatWsErrDetail(ds);
							if (ds.mode === 'http') {
								return pillEl('ok', [icons.svg('zap', { class: 'obs-inline-icon' }), 'C++ Демон (HTTP' + (wsDetail ? (' · WS: ' + wsDetail) : '') + ')'], null, 'Прямой HTTP API от C++ демона' + portSuffix + (wsDetail ? (' · WS ошибка: ' + wsDetail) : ''));
							}
							if (ds.mode === 'cgi') {
								return pillEl('info', [icons.svg('zap', { class: 'obs-inline-icon' }), 'C++ Демон (CGI' + (wsDetail ? (' · WS: ' + wsDetail) : '') + ')'], null, 'Same-Origin CGI мост к C++ демону' + (wsDetail ? (' · WS ошибка: ' + wsDetail) : ''));
							}
							var errParts = [];
							if (ds.lastError) errParts.push(String(ds.lastError));
							if (wsDetail && wsDetail !== ds.lastError) errParts.push('WS: ' + wsDetail);
							var errSummary = errParts.join(' · ');
							return pillEl('warn', 'rpcd' + (errSummary ? (' (' + errSummary + ')') : ''), null, errSummary ? ('Fallback на rpcd: ' + errSummary) : 'Fallback на rpcd');
						})(),
						ps.snapLightweightTopo ? pillEl('ok', 'light topo', null, 'Полная топология не пересчитывается на Dashboard') : null,
						ps.snapCached ? pillEl('dim', 'snap cache') : null
					])),
					E('div', { 'class': 'right' }, [
						E('button', {
							'type': 'button',
							'class': 'obs-chip',
							'click': function() {
								ctx.state.perfStats = {
									fastRpc: [], fastBackend: [], snapRpc: [], snapBackend: [],
									snapStages: null, snapCached: false, snapLightweightTopo: false,
									fastDom: [], fullDom: [], chartDraw: []
								};
								var resetFn = onResetPerf || h.onResetPerf;
								if (typeof resetFn === 'function') resetFn();
							}
						}, 'Сбросить')
					])
				]),
				E('div', { 'class': 'obs-panel-body' }, utils.notNull([
					E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:10px;' }, [
						E('div', { 'class': 'obs-kpi', 'style': 'padding:10px 12px;' }, [
							ui_kit.makeHeading(4, '1. Быстрый опрос getFastStats', { 'class': 'obs-label', 'style': 'margin-bottom:6px;' }),
							renderTripletRow('Роутер (backend)', fastBack, 120),
							renderTripletRow('Браузер RTT', fastRpc, 250),
							E('div', { 'class': 'obs-kv' }, [
								E('span', { 'class': 'k' }, 'Транспорт (RTT−backend)'),
								E('span', { 'class': 'v' }, fmtPerfMs(fastTransportP50))
							])
						]),
						E('div', { 'class': 'obs-kpi', 'style': 'padding:10px 12px;' }, [
							ui_kit.makeHeading(4, '2. Полный снимок getSnapshot (≥3с)', { 'class': 'obs-label', 'style': 'margin-bottom:6px;' }),
							renderTripletRow('Роутер (backend)', snapBack, 600),
							renderTripletRow('Браузер RTT', snapRpc, 900),
							E('div', { 'class': 'obs-kv' }, [
								E('span', { 'class': 'k' }, 'Транспорт (RTT−backend)'),
								E('span', { 'class': 'v' }, fmtPerfMs(snapTransportP50))
							])
						]),
						E('div', { 'class': 'obs-kpi', 'style': 'padding:10px 12px;' }, [
							ui_kit.makeHeading(4, '3. Браузер (DOM и Canvas, ≤30 FPS)', { 'class': 'obs-label', 'style': 'margin-bottom:6px;' }),
							renderTripletRow('Fast DOM patch', fastDom, 30),
							renderTripletRow('Full DOM update', fullDom, 60),
							renderTripletRow('Отрисовка графиков', chartDraw, 25)
						])
					]),
					stageEntries.length ? E('div', { 'class': 'obs-mono', 'style': 'margin-top:8px;font-size:var(--obs-text-2xs);display:flex;flex-wrap:wrap;gap:6px;align-items:center;color:var(--obs-text3);' }, [
						E('span', { 'style': 'font-weight:600;color:var(--obs-text2);' }, 'Этапы последнего getSnapshot:')
					].concat(stageEntries.map(function(st) {
						return pillEl(st.ms >= 150 ? 'warn' : 'dim', st.name + ': ' + fmtPerfMs(st.ms));
					}))) : null,
					E('div', { 'style': 'margin-top:6px;font-size:var(--obs-text-xs);color:var(--obs-text3);' }, dominantNote)
				]))
			]);
		}

		return {
			computeKpiValues: computeKpiValues,
			buildKpiStrip: buildKpiStrip,
			patchKpiStripInPlace: patchKpiStripInPlace,
			getVisibleIfaceCols: getVisibleIfaceCols,
			defaultIfaceSortDir: defaultIfaceSortDir,
			buildDashboardIfaceColgroup: buildDashboardIfaceColgroup,
			getIfaceTableMinWidth: getIfaceTableMinWidth,
			buildDashboardIfaceThead: buildDashboardIfaceThead,
			buildDashboardIfaceRows: buildDashboardIfaceRows,
			patchDashboardIfaceRows: patchDashboardIfaceRows,
			buildNetworkStatus: buildNetworkStatus,
			buildDashboardUplinkTable: buildDashboardUplinkTable,
			buildDashboardUplinkHealthBody: buildDashboardUplinkHealthBody,
			buildKernelNetStrip: buildKernelNetStrip,
			buildDataPlaneSummaryBadges: buildDataPlaneSummaryBadges,
			buildDataPlanePanelBody: buildDataPlanePanelBody,
			buildDashboardTriageBody: buildDashboardTriageBody,
			buildTriageSummaryBadges: buildTriageSummaryBadges,
			buildIncidentsSummaryBadges: buildIncidentsSummaryBadges,
			buildDashboardIncidentsBody: buildDashboardIncidentsBody,
			buildDashboardAlertsList: buildDashboardAlertsList,
			buildDashboardClientsList: buildDashboardClientsList,
			buildHistoryPanelBody: buildHistoryPanelBody,
			buildDashboardSvcsList: buildDashboardSvcsList,
			fmtPerfMs: fmtPerfMs,
			formatWsErrDetail: formatWsErrDetail,
			buildDashPerfPanel: buildDashPerfPanel
		};
	}
});
