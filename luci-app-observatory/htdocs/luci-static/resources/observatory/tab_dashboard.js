'use strict';
'require baseclass';
'require observatory.ui_kit as ui_kit';
'require observatory.api as api';
'require observatory.utils as utils';
'require observatory.charts as charts';
'require observatory.icons as icons';
'require observatory.dash_presets as dash_presets';
'require observatory.dash_widgets as dash_widgets';
'require observatory.dash_vpn_events as dash_vpn_events';

var OBS_RANGES = {
	live: { label: 'live', title: 'Трафик WAN · реальное время', bucketFallback: 1 },
	'1h': { label: '1 час', title: 'Трафик WAN · 1 час', bucketFallback: 300 },
	'24h': { label: '24 часа', title: 'Трафик WAN · 24 часа', bucketFallback: 3600 },
	'7d': { label: '7 дней', title: 'Трафик WAN · 7 дней', bucketFallback: 86400 }
};

return baseclass.extend({
	create: function(ctx) {
		var presets = dash_presets.create(ctx);
		var vpnEvents = dash_vpn_events.create(ctx, openVpnDiagnostics);
		var widgets = dash_widgets.create(ctx, {
			onSelectIface: function(ifname) {
				ctx.state.selectedIface = ifname;
				if (ctx.state.charts[0]) {
					ctx.state.charts[0].iface = ifname;
					ctx.persistCharts();
				}
				updateDashboardInPlace(true);
			},
			onAddChart: addNewChart,
			onIfaceSortChanged: refreshDashboardIfacesTable,
			triggerOutageTriage: triggerOutageTriage,
			fetchHistory: fetchHistory,
			onAlertsUpdated: updateAlertsPanelInPlace
		});

		if (!ctx.state.obsHistoryCache) ctx.state.obsHistoryCache = {};
		if (!ctx.state.obsHistoryLoading) ctx.state.obsHistoryLoading = {};

		function getIfacesTitleText(ifaces, topoObj) {
			var visIfaces = (ifaces || []).filter(function(x) {
				return ctx.state.showDsaConduit || !utils.isDsaConduitIface(x, topoObj);
			});
			var upCnt = visIfaces.filter(function(x) { return x.state === 'up'; }).length;
			var shownCnt = visIfaces.filter(function(x) {
				if (ctx.state.ifaceFilter === 'up')
					return x.state === 'up' || ((x.rx_bps || 0) + (x.tx_bps || 0)) > 0;
				return true;
			}).length;
			if (ctx.state.ifaceFilter === 'up' && shownCnt !== visIfaces.length)
				return 'Интерфейсы и Wi-Fi радиомодули (' + upCnt + ' активных · ' + shownCnt + ' из ' + visIfaces.length + ')';
			return 'Интерфейсы и Wi-Fi радиомодули (' + upCnt + ' активных / ' + visIfaces.length + ' показано)';
		}

		function setIfaceFilter(mode) {
			var next = (mode === 'all') ? 'all' : 'up';
			ctx.state.ifaceFilter = next;
			if (ctx.store && typeof ctx.store.persist === 'function')
				ctx.store.persist('ifaceFilter', next);
			var btnAll = document.getElementById('sm-dash-ifaces-filter-all');
			var btnUp = document.getElementById('sm-dash-ifaces-filter-up');
			if (btnAll) btnAll.setAttribute('aria-pressed', next === 'all' ? 'true' : 'false');
			if (btnUp) btnUp.setAttribute('aria-pressed', next === 'up' ? 'true' : 'false');
			if (ctx.state.snapshot) updateDashboardIfacesSummaryAndBody(ctx.state.snapshot);
		}

		function getObsRange() {
			var r = ctx.state.obsRange || 'live';
			return OBS_RANGES[r] ? r : 'live';
		}

		function getPrimaryChartCfg() {
			if (!Array.isArray(ctx.state.charts) || !ctx.state.charts.length) {
				ctx.state.charts = ctx.defaultCharts ? ctx.defaultCharts() : [
					utils.normalizeChartCfg({ id: 'c_wan', metric: 'traffic', iface: 'WAN_SUM', historyLen: 60, series: 'both', style: 'smooth_area', smoothEma: '0', scaleMode: 'linear', scaleMaxBps: 0, cfgOpen: false })
				];
			}
			return ctx.state.charts[0];
		}

		function getObsRangeHistoryData(range) {
			if (!range || range === 'live') return null;
			var cached = ctx.state.obsHistoryCache && ctx.state.obsHistoryCache[range];
			if (cached && cached.data) return cached.data;
			if (ctx.state.historyData && ctx.state.historyData.range === range) return ctx.state.historyData;
			return null;
		}

		function buildRangeChartPoints(range, hd) {
			if (!hd || !Array.isArray(hd.series) || !hd.series.length) return [];
			var meta = OBS_RANGES[range] || OBS_RANGES['1h'];
			var bucketSec = Number(hd.bucket_sec) || meta.bucketFallback || 300;
			if (bucketSec <= 0) bucketSec = 300;
			return hd.series.map(function(pt, idx) {
				var tsSec = Number(pt.ts) || 0;
				var tsMs = tsSec > 1e12 ? tsSec : (tsSec > 0 ? tsSec * 1000 : 0);
				var rxBytes = Number(pt.rx_bytes != null ? pt.rx_bytes : (pt.rx || 0)) || 0;
				var txBytes = Number(pt.tx_bytes != null ? pt.tx_bytes : (pt.tx || 0)) || 0;
				var lbl = pt.label || pt.time || (tsMs ? utils.fmtTimeClock(tsMs).slice(0, 5) : '');
				return {
					ts_ms: tsMs,
					_seq: idx,
					time: lbl,
					label: lbl,
					rx: rxBytes / bucketSec,
					tx: txBytes / bucketSec,
					rx_bytes: rxBytes,
					tx_bytes: txBytes,
					bucket_sec: bucketSec
				};
			});
		}

		function syncRangeLabelsDom() {
			var range = getObsRange();
			var meta = OBS_RANGES[range] || OBS_RANGES.live;
			var titleEl = document.getElementById('obs-traffic-title');
			if (titleEl) {
				var pCfg = getPrimaryChartCfg();
				if (range === 'live' && pCfg && pCfg.metric === 'traffic' && pCfg.iface && pCfg.iface !== 'WAN_SUM') {
					var ifaceLbl = (pCfg.iface === 'ALL_SUM') ? 'весь роутер'
						: (pCfg.iface === 'CT_TRANSIT' ? 'клиенты'
						: (pCfg.iface === 'VPN_SUM' ? 'VPN' : pCfg.iface));
					titleEl.textContent = 'Трафик (' + ifaceLbl + ') · реальное время';
				} else if (range === 'live' && pCfg && pCfg.metric && pCfg.metric !== 'traffic') {
					var mMeta = utils.getMetricMeta(pCfg);
					titleEl.textContent = (mMeta.lblSum || 'Телеметрия') + ' · реальное время';
				} else {
					titleEl.textContent = meta.title;
				}
			}
			if (typeof document !== 'undefined' && document.querySelectorAll) {
				var dashRoot = (ctx.root && ctx.root.querySelector)
					? (ctx.root.querySelector('.sm-dash-root') || ctx.root)
					: document.querySelector('.sm-dash-root');
				var scopeEl = dashRoot || document;
				var rls = scopeEl.querySelectorAll('.obs-rl');
				for (var i = 0; i < rls.length; i++) {
					if (rls[i].getAttribute && rls[i].getAttribute('data-fixed-range') === '1') continue;
					rls[i].textContent = meta.label;
				}
			}
			var pLeg = (typeof document !== 'undefined') ? document.getElementById('obs-traffic-legend') : null;
			if (pLeg) {
				pLeg.innerHTML = '';
				formatPrimaryLegendItems(getPrimaryChartCfg(), pLeg.classList.contains('obs-network-legend'))
					.forEach(function(el) { pLeg.appendChild(el); });
			}
		}

		function ensureObsRangeHistory(range, force) {
			if (!range || range === 'live') return;
			var cache = ctx.state.obsHistoryCache || {};
			var entry = cache[range];
			var age = entry ? (Date.now() - (entry.tsMs || 0)) : Infinity;
			if (!force && entry && entry.data && age < 30000) return;
			if (ctx.state.obsHistoryLoading[range]) return;
			ctx.state.obsHistoryLoading[range] = true;
			api.callGetHistory(range).then(function(res) {
				ctx.state.obsHistoryLoading[range] = false;
				if (ctx.root && !ctx.root.isConnected) return;
				if (res && res.ok !== false) {
					ctx.state.obsHistoryCache[range] = { data: res, tsMs: Date.now() };
					if (ctx.state.historyRange === range || !ctx.state.historyData) {
						ctx.state.historyData = res;
						ctx.state.lastHistoryFetchMs = Date.now();
					}
				}
				if (ctx.state.activeTab === 'dashboard') {
					redrawDashboardCanvases();
					var clBody = document.getElementById('sm-dash-clients-body');
					if (clBody && ctx.state.snapshot) {
						clBody.innerHTML = '';
						widgets.buildDashboardClientsList(ctx.state.snapshot.clients || []).forEach(function(el) { clBody.appendChild(el); });
					}
				}
			}).catch(function() {
				ctx.state.obsHistoryLoading[range] = false;
			});
		}

		if (ctx.smStore && typeof ctx.smStore.subscribe === 'function' && !ctx._obsDashRangeSubscribed) {
			ctx._obsDashRangeSubscribed = true;
			ctx.smStore.subscribe('obsRange', function(newRange) {
				var r = OBS_RANGES[newRange] ? newRange : 'live';
				if (ctx.state.activeTab !== 'dashboard') return;
				syncRangeLabelsDom();
				if (r !== 'live') ensureObsRangeHistory(r, false);
				redrawDashboardCanvases();
				var clBody = document.getElementById('sm-dash-clients-body');
				if (clBody && ctx.state.snapshot) {
					clBody.innerHTML = '';
					widgets.buildDashboardClientsList(ctx.state.snapshot.clients || []).forEach(function(el) { clBody.appendChild(el); });
				}
			});
		}

		function resolveChartIface(ifaceKey, ifaces) {
			if (ifaceKey === 'ALL_SUM' || ifaceKey === 'WAN_SUM' || ifaceKey === 'CT_TRANSIT' || ifaceKey === 'VPN_SUM')
				return ifaceKey;
			if (ifaceKey === 'AUTO_WAN') {
				var wanUp = (ifaces || []).filter(function(i) { return (i.kind === 'wan' || i.kind === 'vpn') && i.state === 'up'; })[0];
				if (wanUp) return wanUp.name;
				var wanAny = (ifaces || []).filter(function(i) { return i.kind === 'wan' || i.kind === 'vpn'; })[0];
				return wanAny ? wanAny.name : 'WAN_SUM';
			}
			if (ifaceKey === 'AUTO_LAN') {
				var brUp = (ifaces || []).filter(function(i) { return i.is_bridge && i.state === 'up'; })[0];
				if (brUp) return brUp.name;
				var brAny = (ifaces || []).filter(function(i) { return i.name === 'br-lan' || i.is_bridge; })[0];
				return brAny ? brAny.name : 'ALL_SUM';
			}
			return ifaceKey || 'WAN_SUM';
		}

		function getChartSourceMeta(cfg) {
			if (!cfg) return { label: 'интерфейс', pillCls: 'info', title: 'Счётчики сетевого интерфейса ядра' };
			if (cfg.metric === 'system') return { label: 'procfs', pillCls: 'dim', title: 'Источник: /proc/stat и /proc/meminfo' };
			if (cfg.metric === 'conntrack') return { label: 'conntrack', pillCls: 'violet', title: 'Источник: /proc/sys/net/netfilter/nf_conntrack_count' };
			if (cfg.metric === 'rtt') return { label: 'ICMP ping', pillCls: 'ok', title: 'Вспомогательный ping до шлюзов/аплинков (не DNS RTT)' };
			if (cfg.iface === 'ALL_SUM') {
				if (cfg.metric === 'pps' || cfg.metric === 'errors')
					return { label: 'WAN интерф.', pillCls: 'info', title: 'Для пакетов/ошибок используются счётчики WAN-интерфейса' };
				return { label: 'conntrack', pillCls: 'violet', title: 'Один источник: nf_conntrack (клиенты + локальный трафик роутера, без двойного счёта LAN/WAN/VPN)' };
			}
			if (cfg.iface === 'CT_TRANSIT')
				return { label: 'conntrack', pillCls: 'violet', title: 'Один источник: транзитный трафик клиентов по nf_conntrack' };
			return { label: 'интерфейс', pillCls: 'info', title: 'Один источник: счётчики выбранного интерфейса/аплинка (/proc/net/dev)' };
		}

		function buildChartIfaceOptions(ifaces, currentVal) {
			var optWan = E('option', { 'value': 'WAN_SUM' }, 'WAN-аплинк (счётчики интерфейса)');
			if (currentVal === 'WAN_SUM') optWan.selected = true;
			var optAll = E('option', { 'value': 'ALL_SUM' }, 'Весь роутер (Conntrack: клиенты + локальный)');
			if (currentVal === 'ALL_SUM') optAll.selected = true;
			var optCt = E('option', { 'value': 'CT_TRANSIT' }, 'Клиенты LAN (Conntrack транзит)');
			if (currentVal === 'CT_TRANSIT') optCt.selected = true;
			var optVpn = E('option', { 'value': 'VPN_SUM' }, 'VPN-туннели (счётчики интерфейса)');
			if (currentVal === 'VPN_SUM') optVpn.selected = true;
			var opts = [optWan, optAll, optCt, optVpn];
			(ifaces || []).forEach(function(iface) {
				var sp = iface.speed_mbps ? (' · ' + (iface.speed_mbps >= 1000 ? (iface.speed_mbps / 1000) + 'G' : iface.speed_mbps + 'M')) : '';
				var role = utils.getIfaceRole(iface, ctx.state.snapshot);
				var roleTag = role === 'dsa_conduit' ? ' [DSA CPU]'
					: (role === 'vpn_server' ? ' [VPN Сервер]'
					: (role === 'vpn_uplink' ? ' [VPN]'
					: (role === 'wan' ? ' [WAN]' : '')));
				var lbl = iface.name + (iface.logical ? (' (' + iface.logical + ')') : '') + roleTag + ' — ' + iface.state + sp;
				var opt = E('option', { 'value': iface.name }, lbl);
				if (currentVal === iface.name) opt.selected = true;
				opts.push(opt);
			});
			return opts;
		}

		function formatChartLiveStats(points, chartCfg) {
			var cfg = utils.normalizeChartCfg(chartCfg);
			var meta = utils.getMetricMeta(cfg);
			var pts = (points || []).slice(-cfg.historyLen);
			var v1s = [], v2s = [], vSums = [];
			pts.forEach(function(pt) {
				var r = meta.extractRaw(pt);
				if (r.has1) v1s.push(r.v1);
				if (r.has2) v2s.push(r.v2);
				if (r.has1 || r.has2) vSums.push((r.has1 ? r.v1 : 0) + (r.has2 ? r.v2 : 0));
			});
			var s1 = utils.calcSeriesStats(v1s);
			var s2 = utils.calcSeriesStats(v2s);
			var sSum = utils.calcSeriesStats(vSums);
			var seriesMode = cfg.series;
			if (meta.isSingle) seriesMode = 'rx';
			else if (cfg.metric === 'system' && seriesMode === 'total') seriesMode = 'both';

			function statVal(st, field) {
				return st.hasData ? meta.fmtVal(st[field]) : '—';
			}

			if (seriesMode === 'rx' || meta.isSingle) {
				return [
					E('span', { 'style': 'color:' + meta.col1 + ';font-weight:600;' }, meta.lbl1 + ' ' + statVal(s1, 'cur')),
					E('span', { 'style': 'margin-left:8px;font-size:var(--obs-text-2xs);color:var(--obs-text3);' },
						'Пик: ' + statVal(s1, 'peak') + ' · Avg: ' + statVal(s1, 'avg') + ' · P95: ' + statVal(s1, 'p95'))
				];
			}
			if (seriesMode === 'tx') {
				return [
					E('span', { 'style': 'color:' + meta.col2 + ';font-weight:600;' }, meta.lbl2 + ' ' + statVal(s2, 'cur')),
					E('span', { 'style': 'margin-left:8px;font-size:var(--obs-text-2xs);color:var(--obs-text3);' },
						'Пик: ' + statVal(s2, 'peak') + ' · Avg: ' + statVal(s2, 'avg') + ' · P95: ' + statVal(s2, 'p95'))
				];
			}
			if (seriesMode === 'total') {
				return [
					E('span', { 'style': 'color:' + meta.colSum + ';font-weight:600;' }, meta.lblSum + ' ' + statVal(sSum, 'cur')),
					E('span', { 'style': 'margin-left:8px;font-size:var(--obs-text-2xs);color:var(--obs-text3);' },
						'Пик: ' + statVal(sSum, 'peak') + ' · Avg: ' + statVal(sSum, 'avg') + ' · P95: ' + statVal(sSum, 'p95'))
				];
			}
			return [
				E('span', { 'style': 'color:' + meta.col1 + ';font-weight:600;' }, meta.lbl1 + ' ' + statVal(s1, 'cur')),
				E('span', { 'style': 'color:' + meta.col2 + ';font-weight:600;margin-left:8px;' }, meta.lbl2 + ' ' + statVal(s2, 'cur')),
				E('span', { 'style': 'margin-left:8px;font-size:var(--obs-text-2xs);color:var(--obs-text3);' },
					'Пик: ' + statVal(s1, 'peak') + '/' + statVal(s2, 'peak') +
					' · Avg: ' + statVal(s1, 'avg') + '/' + statVal(s2, 'avg') +
					' · P95: ' + statVal(s1, 'p95') + '/' + statVal(s2, 'p95'))
			];
		}

		function formatChartLegend(chartCfg) {
			var cfg = utils.normalizeChartCfg(chartCfg);
			var meta = utils.getMetricMeta(cfg);
			var pal = utils.getChartPalette();
			var seriesMode = cfg.series;
			if (meta.isSingle) seriesMode = 'rx';
			else if (cfg.metric === 'system' && seriesMode === 'total') seriesMode = 'both';

			function makeLegendItem(color, label) {
				return E('span', { 'class': 'sm-chart-legend-item' }, [
					E('span', { 'class': 'sm-chart-legend-swatch', 'style': 'background:' + color + ';' }),
					E('span', {}, label)
				]);
			}

			var items = [];
			if (seriesMode === 'rx' || meta.isSingle) {
				items.push(makeLegendItem(meta.col1 || pal.rx, meta.lbl1));
			} else if (seriesMode === 'tx') {
				items.push(makeLegendItem(meta.col2 || pal.tx, meta.lbl2));
			} else if (seriesMode === 'total') {
				items.push(makeLegendItem(meta.colSum || pal.total, meta.lblSum));
			} else {
				items.push(makeLegendItem(meta.col1 || pal.rx, meta.lbl1));
				items.push(makeLegendItem(meta.col2 || pal.tx, meta.lbl2));
			}
			items.push(E('span', { 'class': 'sm-chart-legend-item obs-mono', 'style': 'margin-left:auto;font-size:var(--obs-text-2xs);color:var(--obs-text3);' },
				'Окно: ' + cfg.historyLen + ' отсч. · 1с'));
			return items;
		}

		function formatPrimaryLegendItems(chartCfg, networkOverview) {
			var cfg = utils.normalizeChartCfg(chartCfg);
			var range = getObsRange();
			if (networkOverview && (range !== 'live' || cfg.metric === 'traffic')) {
				var lines = [
					{ id: 'rx', label: 'Приём', color: 'var(--sm-chart-rx)' },
					{ id: 'tx', label: 'Передача', color: 'var(--sm-chart-tx)' }
				];
				if (cfg.series === 'total') lines = [{ id: 'total', label: 'Всего', color: 'var(--sm-chart-total)' }];
				return lines.filter(function(line) {
					return cfg.series === 'both' || cfg.series === line.id;
				}).map(function(line) {
					return E('span', { 'class': 'obs-network-series' }, utils.notNull([
						E('i', { 'style': 'background:' + line.color, 'aria-hidden': 'true' }),
						line.label,
						range === 'live' ? E('strong', { 'data-network-rate': line.id }, '—') : null
					]));
				});
			}
			if (range !== 'live' || cfg.metric === 'traffic') {
				return [
					E('span', { 'style': 'display:inline-flex;align-items:center;' }, [E('i', { 'style': 'background:var(--sm-chart-rx);' }), 'RX входящий']),
					E('span', { 'style': 'display:inline-flex;align-items:center;' }, [E('i', { 'style': 'background:var(--sm-chart-tx);' }), 'TX исходящий'])
				];
			}
			var meta = utils.getMetricMeta(cfg);
			var items = [];
			if (cfg.series === 'rx' || meta.isSingle) {
				items.push(E('span', { 'style': 'display:inline-flex;align-items:center;' }, [E('i', { 'style': 'background:' + meta.col1 + ';' }), meta.lbl1]));
			} else if (cfg.series === 'tx') {
				items.push(E('span', { 'style': 'display:inline-flex;align-items:center;' }, [E('i', { 'style': 'background:' + meta.col2 + ';' }), meta.lbl2]));
			} else if (cfg.series === 'total') {
				items.push(E('span', { 'style': 'display:inline-flex;align-items:center;' }, [E('i', { 'style': 'background:' + meta.colSum + ';' }), meta.lblSum]));
			} else {
				items.push(E('span', { 'style': 'display:inline-flex;align-items:center;' }, [E('i', { 'style': 'background:' + meta.col1 + ';' }), meta.lbl1]));
				items.push(E('span', { 'style': 'display:inline-flex;align-items:center;' }, [E('i', { 'style': 'background:' + meta.col2 + ';' }), meta.lbl2]));
			}
			return items;
		}

		function syncChartCfgSourceBadge(cfg, sel, sysLbl, cfgSrcEl) {
			if (!cfgSrcEl) return;
			var meta = utils.getMetricMeta(cfg);
			var sm = getChartSourceMeta(cfg);
			cfgSrcEl.className = 'obs-pill ' + (sm.pillCls || 'info');
			cfgSrcEl.title = sm.title;
			if (meta.isSystemMetric) {
				cfgSrcEl.textContent = sysLbl ? sysLbl.textContent : sm.label;
			} else if (sel && sel.selectedIndex >= 0 && sel.options[sel.selectedIndex]) {
				cfgSrcEl.textContent = sel.options[sel.selectedIndex].textContent;
			} else {
				cfgSrcEl.textContent = cfg.iface || 'WAN_SUM';
			}
		}

		function handleChartPointClick(point, cfg) {
			if (!cfg) return;
			var metric = cfg.metric || 'traffic';
			if (metric === 'traffic' || metric === 'pps') {
				var iface = cfg.iface || '';
				var isAggregate = (iface === 'ALL_SUM' || iface === 'WAN_SUM' || iface === 'LAN_SUM' ||
					iface === 'CT_TRANSIT' || iface === 'VPN_SUM' || iface === 'AUTO_WAN' || iface === 'AUTO_LAN');
				if (iface && !isAggregate && iface !== 'br-lan') {
					ctx.state.filterUplink = iface;
					if (ctx.updateContextBar) ctx.updateContextBar();
				}
				ctx.switchTab('connections');
			} else if (metric === 'conntrack') {
				ctx.switchTab('connections');
			} else if (metric === 'rtt' || metric === 'latency') {
				ctx.switchTab('dns');
			} else if (metric === 'errors') {
				var ifPanel = document.getElementById('sm-dash-ifaces-panel');
				if (ifPanel && ifPanel.scrollIntoView) ifPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
			} else if (metric === 'system') {
				ctx.switchTab('settings');
			}
		}

		function getChartDrawOpts(cfg, rangeOverride) {
			return {
				range: rangeOverride || 'live',
				onPointClick: function(pt, c) { handleChartPointClick(pt, c || cfg); }
			};
		}

		function addNewChart(targetIface) {
			var newId = 'c_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
			ctx.state.charts.push(utils.normalizeChartCfg({
				id: newId,
				metric: 'traffic',
				iface: targetIface || 'ALL_SUM',
				historyLen: 60,
				series: 'both',
				style: 'smooth_area',
				smoothEma: '0',
				scaleMode: 'linear',
				scaleMaxBps: 0,
				cfgOpen: false
			}));
			ctx.persistCharts();
			ctx.renderTab();
		}

		function buildChartCfgControls(cfg, ifaces, isPrimary) {
			var ifaceKey = (ifaces || []).map(function(i) { return i.name + ':' + i.state; }).join('|');

			var sel = E('select', {
				'id': 'sm-chart-sel-' + cfg.id,
				'class': 'obs-inp obs-chart-mini-sel',
				'style': 'max-width:210px;min-width:120px;',
				'data-ifaces': ifaceKey,
				'change': function(ev) {
					cfg.iface = ev.target.value;
					ctx.state.selectedIface = cfg.iface;
					syncChartCfgSourceBadge(cfg, sel, sysLbl, cfgSrcEl);
					ctx.persistCharts();
					if (isPrimary) syncRangeLabelsDom();
					updateDashboardInPlace(true);
				}
			}, buildChartIfaceOptions(ifaces, cfg.iface));

			var sysLbl = E('span', {
				'id': 'sm-chart-sys-lbl-' + cfg.id,
				'class': 'obs-pill',
				'style': 'display:none;background:var(--sm-info-bg);color:var(--obs-cyan);'
			}, 'Система');

			function makeMiniSelect(items, val, onChg, id) {
				var attrs = {
					'class': 'obs-inp obs-chart-mini-sel',
					'change': function() {
						onChg(s.value);
						syncChartCfgControls();
						ctx.persistCharts();
						if (isPrimary) {
							syncRangeLabelsDom();
						}
						updateDashboardInPlace(true);
					}
				};
				if (id) attrs.id = id;
				var s = E('select', attrs, items.map(function(it) {
					var o = E('option', { 'value': String(it.v) }, it.l);
					if (String(it.v) === String(val)) o.selected = true;
					return o;
				}));
				return s;
			}

			var metricSel = makeMiniSelect([
				{ v: 'traffic', l: 'Трафик (bit/s)' },
				{ v: 'pps', l: 'Пакеты (pps)' },
				{ v: 'errors', l: 'Ошибки / Дропы (/с)' },
				{ v: 'system', l: 'CPU% / RAM%' },
				{ v: 'conntrack', l: 'Потоки Conntrack' },
				{ v: 'rtt', l: 'Ping RTT (мс)' }
			], cfg.metric, function(v) { cfg.metric = v; }, 'sm-chart-metric-' + cfg.id);

			var seriesSel = makeMiniSelect([
				{ v: 'both', l: '↓ RX + ↑ TX' },
				{ v: 'rx', l: 'Только ↓ RX' },
				{ v: 'tx', l: 'Только ↑ TX' },
				{ v: 'total', l: 'Сумма (RX+TX)' }
			], cfg.series, function(v) { cfg.series = v; }, 'sm-chart-series-' + cfg.id);

			var styleSel = makeMiniSelect([
				{ v: 'smooth_area', l: 'Плавная область' },
				{ v: 'area', l: 'Область' },
				{ v: 'smooth_line', l: 'Плавная линия' },
				{ v: 'line', l: 'Линия' },
				{ v: 'step', l: 'Ступеньки' }
			], cfg.style, function(v) { cfg.style = v; });

			var emaSel = makeMiniSelect([
				{ v: '0', l: 'Без сглаж.' },
				{ v: '0.25', l: 'EMA 0.25' },
				{ v: '0.45', l: 'EMA 0.45' }
			], cfg.smoothEma, function(v) { cfg.smoothEma = v; });

			var winSel = makeMiniSelect([
				{ v: '30', l: '30 отсч.' },
				{ v: '60', l: '60 отсч.' },
				{ v: '120', l: '120 отсч.' },
				{ v: '300', l: '300 отсч.' },
				{ v: '600', l: '600 отсч.' }
			], cfg.historyLen, function(v) { cfg.historyLen = Number(v) || 60; });

			var scaleModeSel = makeMiniSelect([
				{ v: 'linear', l: 'Авто / Линейная' },
				{ v: 'log', l: 'Логарифм (Log)' },
				{ v: 'mirror', l: 'Зеркальная ↓/↑' }
			], cfg.scaleMode, function(v) { cfg.scaleMode = v; }, 'sm-chart-scalemode-' + cfg.id);

			var scaleMaxSel = makeMiniSelect([
				{ v: '0', l: 'Авто' },
				{ v: '1250000', l: '10 Mbps' },
				{ v: '12500000', l: '100 Mbps' },
				{ v: '125000000', l: '1 Gbps' },
				{ v: '312500000', l: '2.5 Gbps' }
			], cfg.scaleMaxBps, function(v) { cfg.scaleMaxBps = Number(v) || 0; }, 'sm-chart-scalemax-' + cfg.id);

			var cfgSrcEl = E('span', {
				'id': 'sm-chart-cfg-src-' + cfg.id,
				'class': 'obs-pill',
				'style': 'background:var(--sm-info-bg);color:var(--obs-cyan);'
			}, cfg.iface || 'WAN_SUM');

			function syncChartCfgControls() {
				var meta = utils.getMetricMeta(cfg);
				sel.style.display = meta.isSystemMetric ? 'none' : '';
				sysLbl.style.display = meta.isSystemMetric ? 'inline-flex' : 'none';
				if (cfg.metric === 'system') sysLbl.textContent = 'Система: CPU% / RAM%';
				else if (cfg.metric === 'conntrack') sysLbl.textContent = 'Таблица Conntrack';
				else if (cfg.metric === 'rtt') sysLbl.textContent = 'Ping RTT (медиана)';

				seriesSel.disabled = meta.isSingle;
				var opts = seriesSel.options;
				if (opts && opts.length >= 4) {
					if (cfg.metric === 'system') {
						opts[0].textContent = 'CPU % + RAM %';
						opts[1].textContent = 'Только CPU %';
						opts[2].textContent = 'Только RAM %';
						opts[3].textContent = '—';
						opts[3].disabled = true;
						if (cfg.series === 'total') {
							cfg.series = 'both';
							seriesSel.value = 'both';
						}
					} else if (cfg.metric === 'errors') {
						opts[0].textContent = 'Ошибки + Дропы';
						opts[1].textContent = 'Только Ошибки';
						opts[2].textContent = 'Только Дропы';
						opts[3].textContent = 'Сумма (Err+Drop)';
						opts[3].disabled = false;
					} else {
						opts[0].textContent = '↓ RX + ↑ TX';
						opts[1].textContent = 'Только ↓ RX';
						opts[2].textContent = 'Только ↑ TX';
						opts[3].textContent = 'Сумма (RX+TX)';
						opts[3].disabled = false;
					}
				}
				if (scaleModeSel.options && scaleModeSel.options.length >= 3) {
					scaleModeSel.options[2].disabled = meta.isSingle;
					if (meta.isSingle && cfg.scaleMode === 'mirror') {
						cfg.scaleMode = 'linear';
						scaleModeSel.value = 'linear';
					}
				}
				scaleMaxSel.disabled = !(cfg.metric === 'traffic' && cfg.scaleMode !== 'log');
				syncChartCfgSourceBadge(cfg, sel, sysLbl, cfgSrcEl);
			}
			syncChartCfgControls();

			var cfgPanel = E('div', {
				'id': 'sm-chart-cfg-' + cfg.id,
				'class': 'sm-chart-cfg',
				'style': 'display:' + (cfg.cfgOpen ? 'flex' : 'none') + ';'
			}, utils.notNull([
				isPrimary ? E('label', {}, ['Источник: ', sel, sysLbl]) : E('span', { 'class': 'sm-chart-cfg-group' }, [E('label', {}, ['Источник: ', cfgSrcEl])]),
				E('label', {}, ['Метрика: ', metricSel]),
				E('label', {}, ['Линии: ', seriesSel]),
				E('label', {}, ['Период: ', winSel]),
				E('label', {}, ['Вид: ', styleSel]),
				E('label', {}, ['Масштаб: ', scaleModeSel]),
				E('details', { 'class': 'sm-chart-cfg-more' }, [
					E('summary', {}, 'Доп. параметры'),
					E('div', { 'class': 'sm-chart-cfg-more-body' }, [
						E('label', {}, ['Сглаж. EMA: ', emaSel]),
						E('label', {}, ['Предел Y: ', scaleMaxSel])
					])
				]),
				isPrimary ? E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'style': 'margin-left:auto;',
					'click': function() { addNewChart('ALL_SUM'); }
				}, E('span', { 'class': 'obs-inline-icon' }, [icons.svg('plus'), 'Добавить график'])) : null
			]));

			return {
				sel: sel,
				sysLbl: sysLbl,
				cfgSrcEl: cfgSrcEl,
				cfgPanel: cfgPanel
			};
		}

		function bindCanvasScrubEvents(canvas, hoverTip, cfg, isPrimary) {
			function getActiveDrawInfo() {
				var range = isPrimary ? getObsRange() : 'live';
				if (isPrimary && range !== 'live') {
					var hd = getObsRangeHistoryData(range);
					var rPts = buildRangeChartPoints(range, hd);
					var ovCfg = Object.assign({}, cfg, { metric: 'traffic', historyLen: Math.max(2, rPts.length || 2), _rangeKey: range });
					var ovOpts = getChartDrawOpts(ovCfg, range);
					return {
						isRange: true,
						range: range,
						allPts: rPts,
						pts: rPts,
						cfg: ovCfg,
						animPhase: null,
						hasAnim: false,
						phase: 1,
						opts: ovOpts
					};
				}
				var animPhase = ctx.getChartAnimPhase ? ctx.getChartAnimPhase() : null;
				var allPts = ctx.getChartPointsForCfg(cfg);
				var info = utils.getVisibleChartSlice(allPts, cfg, animPhase);
				return {
					isRange: false,
					range: 'live',
					allPts: allPts,
					pts: info.pts,
					cfg: cfg,
					animPhase: animPhase,
					hasAnim: info.hasAnim,
					phase: info.phase,
					opts: getChartDrawOpts(cfg, 'live')
				};
			}

			function hideTip() {
				hoverTip.hidden = true;
				hoverTip.style.display = 'none';
			}

			function getChartPadL() {
				return (canvas._smChartState && canvas._smChartState.padL) || utils.CHART_PAD_L;
			}

			function showTipAt(idx, dInfo) {
				var pts = dInfo.pts;
				if (!pts || idx == null || idx < 0 || idx >= pts.length) {
					hideTip();
					return;
				}
				var rect = canvas.getBoundingClientRect();
				var padL = getChartPadL();
				var plotW = Math.max(80, rect.width - padL - utils.CHART_PAD_R);
				var mx = utils.getChartPointX(plotW, pts.length, dInfo.cfg.historyLen, idx, dInfo.hasAnim, dInfo.phase);
				if (mx < padL - 8 || mx > padL + plotW + 8) {
					hideTip();
					return;
				}
				hoverTip.innerHTML = charts.formatHoverTooltip(pts[idx], dInfo.cfg, dInfo.opts);
				hoverTip.hidden = false;
				hoverTip.style.display = 'block';
				hoverTip.style.left = Math.min(Math.max(8, mx + 14), Math.max(8, rect.width - 210)) + 'px';
				hoverTip.style.top = '12px';
			}

			function clearLocalChartScrub() {
				ctx.state.chartHover[cfg.id] = null;
				canvas._smLastClientX = null;
				canvas._smScrubTargetTs = null;
				hideTip();
				var dInfo = getActiveDrawInfo();
				if (dInfo.isRange) {
					canvas._smHistoryOverride = { range: dInfo.range, points: dInfo.allPts, opts: dInfo.opts };
				} else {
					canvas._smHistoryOverride = null;
				}
				charts.drawConfigurableChart(canvas, dInfo.allPts, dInfo.cfg, null, dInfo.animPhase, null, dInfo.opts);
			}

			function renderLocalScrubAtIdx(idx, dInfo) {
				var pts = dInfo.pts;
				if (!pts || idx < 0 || idx >= pts.length) {
					clearLocalChartScrub();
					return;
				}
				ctx.state.chartHover[cfg.id] = idx;
				canvas._smScrubTargetTs = pts[idx] ? pts[idx].ts_ms : null;
				if (dInfo.isRange) {
					canvas._smHistoryOverride = { range: dInfo.range, points: dInfo.allPts, opts: dInfo.opts };
				} else {
					canvas._smHistoryOverride = null;
				}
				charts.drawConfigurableChart(canvas, dInfo.allPts, dInfo.cfg, idx, dInfo.animPhase, null, dInfo.opts);
				showTipAt(idx, dInfo);
			}

			canvas._smClearScrub = clearLocalChartScrub;
			canvas._smSyncHoverTip = function(animPhaseArg) {
				var prevIdx = ctx.state.chartHover[cfg.id];
				if (prevIdx == null) {
					hideTip();
					return;
				}
				var dInfo = getActiveDrawInfo();
				if (!dInfo.isRange && animPhaseArg !== undefined) {
					var info2 = utils.getVisibleChartSlice(dInfo.allPts, cfg, animPhaseArg);
					dInfo.pts = info2.pts;
					dInfo.hasAnim = info2.hasAnim;
					dInfo.phase = info2.phase;
					dInfo.animPhase = animPhaseArg;
				}
				var pts = dInfo.pts;
				if (!pts || pts.length < 2) {
					hideTip();
					return;
				}
				var nextIdx = Math.max(0, Math.min(pts.length - 1, prevIdx));
				if (canvas._smLastClientX != null) {
					var rect = canvas.getBoundingClientRect();
					var mx = canvas._smLastClientX - rect.left;
					var padL = getChartPadL();
					var plotW = Math.max(80, rect.width - padL - utils.CHART_PAD_R);
					var rel = (mx - padL) / plotW;
					nextIdx = utils.getChartIndexAtRel(rel, pts.length, dInfo.cfg.historyLen, dInfo.hasAnim, dInfo.phase);
				} else if (canvas._smScrubTargetTs != null) {
					var bestIdx = -1;
					var bestDiff = Infinity;
					for (var pi = 0; pi < pts.length; pi++) {
						var ptTs = pts[pi] && pts[pi].ts_ms;
						if (ptTs == null) continue;
						var d = Math.abs(ptTs - canvas._smScrubTargetTs);
						if (d < bestDiff) {
							bestDiff = d;
							bestIdx = pi;
						}
					}
					if (bestIdx >= 0) nextIdx = bestIdx;
				}
				if (nextIdx !== prevIdx) {
					ctx.state.chartHover[cfg.id] = nextIdx;
					charts.drawConfigurableChart(canvas, dInfo.allPts, dInfo.cfg, nextIdx, dInfo.animPhase, null, dInfo.opts);
				}
				canvas._smScrubTargetTs = pts[nextIdx] ? pts[nextIdx].ts_ms : canvas._smScrubTargetTs;
				showTipAt(nextIdx, dInfo);
			};

			canvas._smScrubToTs = function(targetTs) {
				if (isPrimary && getObsRange() !== 'live') return;
				canvas._smLastClientX = null;
				canvas._smScrubTargetTs = targetTs;
				var dInfo = getActiveDrawInfo();
				var pts = dInfo.pts;
				if (pts.length < 2 || targetTs == null) {
					clearLocalChartScrub();
					return;
				}
				var bestIdx = -1;
				var bestDiff = Infinity;
				for (var pi = 0; pi < pts.length; pi++) {
					var ptTs = pts[pi] && pts[pi].ts_ms;
					if (ptTs == null) continue;
					var d = Math.abs(ptTs - targetTs);
					if (d < bestDiff) {
						bestDiff = d;
						bestIdx = pi;
					}
				}
				if (bestIdx < 0) {
					clearLocalChartScrub();
					return;
				}
				renderLocalScrubAtIdx(bestIdx, dInfo);
			};

			function clearChartScrub() {
				var allCnvs = document.querySelectorAll('canvas[id^="sm-chart-cnv-"]');
				if (allCnvs && allCnvs.length) {
					for (var ci = 0; ci < allCnvs.length; ci++) {
						if (typeof allCnvs[ci]._smClearScrub === 'function')
							allCnvs[ci]._smClearScrub();
					}
				} else {
					clearLocalChartScrub();
				}
			}

			function handleChartScrubClientX(clientX) {
				canvas._smLastClientX = clientX;
				var dInfo = getActiveDrawInfo();
				var pts = dInfo.pts;
				if (!pts || pts.length < 2) { hideTip(); return; }
				var rect = canvas.getBoundingClientRect();
				var mx = clientX - rect.left;
				var padL = getChartPadL();
				var plotW = Math.max(80, rect.width - padL - utils.CHART_PAD_R);
				var rel = (mx - padL) / plotW;
				if (rel < -0.02 || rel > 1.02) {
					clearChartScrub();
					return;
				}
				var idx = utils.getChartIndexAtRel(rel, pts.length, dInfo.cfg.historyLen, dInfo.hasAnim, dInfo.phase);
				renderLocalScrubAtIdx(idx, dInfo);
				var targetTs = pts[idx] ? pts[idx].ts_ms : null;
				if (targetTs != null && !dInfo.isRange) {
					var allCnvs = document.querySelectorAll('canvas[id^="sm-chart-cnv-"]');
					for (var ci = 0; ci < allCnvs.length; ci++) {
						var other = allCnvs[ci];
						if (other !== canvas && typeof other._smScrubToTs === 'function')
							other._smScrubToTs(targetTs);
					}
				}
			}

			var touchStartPos = null;
			canvas.addEventListener('mousemove', function(ev) {
				handleChartScrubClientX(ev.clientX);
			});
			canvas.addEventListener('mouseleave', clearChartScrub);
			canvas.addEventListener('touchstart', function(ev) {
				if (ev.touches && ev.touches[0]) {
					touchStartPos = { x: ev.touches[0].clientX, y: ev.touches[0].clientY };
					handleChartScrubClientX(ev.touches[0].clientX);
				}
			}, { passive: true });
			canvas.addEventListener('touchmove', function(ev) {
				if (!ev.touches || !ev.touches[0]) return;
				var t = ev.touches[0];
				if (touchStartPos) {
					var dx = Math.abs(t.clientX - touchStartPos.x);
					var dy = Math.abs(t.clientY - touchStartPos.y);
					if (dx > dy + 4 && ev.cancelable) ev.preventDefault();
				}
				handleChartScrubClientX(t.clientX);
			}, { passive: false });
			canvas.addEventListener('touchend', clearChartScrub);
			canvas.addEventListener('touchcancel', clearChartScrub);
		}

		function buildPrimaryTrafficPanel(rawCfg, ifaces, networkOverview) {
			var cfg = utils.normalizeChartCfg(rawCfg);
			Object.keys(cfg).forEach(function(k) { rawCfg[k] = cfg[k]; });
			cfg = rawCfg;
			cfg.iface = resolveChartIface(cfg.iface, ifaces);

			var obsRange = getObsRange();
			var rMeta = OBS_RANGES[obsRange] || OBS_RANGES.live;
			var titleText = rMeta.title;
			if (obsRange === 'live' && cfg.metric === 'traffic' && cfg.iface !== 'WAN_SUM') {
				var ifaceLbl = (cfg.iface === 'ALL_SUM') ? 'весь роутер'
					: (cfg.iface === 'CT_TRANSIT' ? 'клиенты'
					: (cfg.iface === 'VPN_SUM' ? 'VPN' : cfg.iface));
				titleText = 'Трафик (' + ifaceLbl + ') · реальное время';
			} else if (obsRange === 'live' && cfg.metric !== 'traffic') {
				var mMeta = utils.getMetricMeta(cfg);
				titleText = (mMeta.lblSum || 'Телеметрия') + ' · реальное время';
			}

			var cfgControls = buildChartCfgControls(cfg, ifaces, true);

			var cfgBtn = E('button', {
				'id': 'obs-traffic-cfg-btn',
				'type': 'button',
				'class': 'obs-chip',
				'aria-pressed': cfg.cfgOpen ? 'true' : 'false',
				'title': 'Настроить источник, метрику, линии и масштаб графика',
				'click': function() {
					cfg.cfgOpen = !cfg.cfgOpen;
					ctx.persistCharts();
					var box = document.getElementById('sm-chart-cfg-' + cfg.id);
					if (box) box.style.display = cfg.cfgOpen ? 'flex' : 'none';
					cfgBtn.setAttribute('aria-pressed', cfg.cfgOpen ? 'true' : 'false');
				}
			}, E('span', { 'class': 'obs-inline-icon' }, [icons.svg('settings'), 'Настроить']));

			var isExp = ctx.state.expandedChartId === cfg.id;
			var canvas = E('canvas', {
				'id': 'sm-chart-cnv-' + cfg.id,
				'data-obs-primary': '1',
				'class': 'sm-canvas obs-primary-canvas' + (ctx.state.chartTall ? ' is-tall' : '')
			});
			var hoverTip = E('div', {
				'id': 'obs-traffic-tip',
				'class': 'obs-chart-tip obs-mono',
				'hidden': 'hidden',
				'style': 'display:none;'
			});

			bindCanvasScrubEvents(canvas, hoverTip, cfg, true);
			if (charts.observeCanvasResize) {
				charts.observeCanvasResize(canvas, function() {
					var snapNow = ctx.state.snapshot;
					drawChartInstance(cfg, 0, (snapNow && snapNow.interfaces) || []);
				});
			}

			var addExtraChartBtn = E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'title': 'Добавить дополнительный график телеметрии',
				'click': function() { addNewChart('ALL_SUM'); }
			}, E('span', { 'class': 'obs-inline-icon' }, [icons.svg('plus'), 'График']));

			return E('div', { 'id': 'sm-chart-card-' + cfg.id, 'class': 'obs-panel obs-overview-primary' + (isExp ? ' sm-chart-card sm-expanded' : '') }, [
				E('div', { 'class': 'obs-panel-head' }, [
					E('span', { 'class': 'label obs-label', 'id': 'obs-traffic-title' }, titleText),
					E('div', { 'class': 'right', 'style': 'gap:8px;' }, utils.notNull([
						networkOverview ? E('div', { 'id': 'obs-network-range-slot' })
							: E('div', { 'id': 'obs-traffic-legend', 'class': 'obs-legend' }, formatPrimaryLegendItems(cfg)),
						networkOverview ? null : addExtraChartBtn,
						cfgBtn
					]))
				]),
				networkOverview ? E('div', { 'id': 'obs-traffic-legend', 'class': 'obs-legend obs-network-legend' }, formatPrimaryLegendItems(cfg, true)) : '',
				cfgControls.cfgPanel,
				E('div', { 'class': 'obs-panel-body obs-chart-wrap' }, [
					canvas, hoverTip
				])
			]);
		}

		function buildChartCard(rawCfg, ifaces) {
			var cfg = utils.normalizeChartCfg(rawCfg);
			Object.keys(cfg).forEach(function(k) { rawCfg[k] = cfg[k]; });
			cfg = rawCfg;
			cfg.iface = resolveChartIface(cfg.iface, ifaces);

			var cfgControls = buildChartCfgControls(cfg, ifaces, false);
			var sel = cfgControls.sel;
			var sysLbl = cfgControls.sysLbl;

			var liveEl = E('span', { 'id': 'sm-chart-live-' + cfg.id, 'class': 'obs-mono', 'style': 'font-size:var(--obs-text-xs);' },
				formatChartLiveStats(ctx.getChartPointsForCfg(cfg), cfg));

			var cfgBtn = E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'aria-pressed': cfg.cfgOpen ? 'true' : 'false',
				'title': 'Настроить метрику, линии, стиль, сглаживание и масштаб графика',
				'click': function() {
					cfg.cfgOpen = !cfg.cfgOpen;
					ctx.persistCharts();
					var box = document.getElementById('sm-chart-cfg-' + cfg.id);
					if (box) box.style.display = cfg.cfgOpen ? 'flex' : 'none';
					cfgBtn.setAttribute('aria-pressed', cfg.cfgOpen ? 'true' : 'false');
				}
			}, E('span', { 'class': 'obs-inline-icon' }, [icons.svg('settings'), 'Настроить']));

			var isExp = ctx.state.expandedChartId === cfg.id;
			var expandBtn = E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'aria-pressed': isExp ? 'true' : 'false',
				'title': isExp ? 'Свернуть график (Esc)' : 'Развернуть график на весь экран',
				'click': function() {
					ctx.state.expandedChartId = (ctx.state.expandedChartId === cfg.id) ? null : cfg.id;
					if (ctx.state.expandedChartId) ctx.tryEnterNativeFullscreen();
					else ctx.exitNativeFullscreen();
					ctx.renderTab();
					ctx.redrawActiveCanvasesAfterLayout();
				}
			}, isExp
				? E('span', { 'class': 'obs-inline-icon' }, [icons.svg('fullscreen'), 'Свернуть'])
				: E('span', { 'class': 'obs-inline-icon' }, [icons.svg('fullscreen')]));

			var delBtn = ctx.state.charts.length > 1 ? E('button', {
				'type': 'button',
				'class': 'obs-chip danger',
				'aria-pressed': 'true',
				'title': 'Удалить график',
				'click': function() {
					if (ctx.state.expandedChartId === cfg.id) {
						ctx.state.expandedChartId = null;
						ctx.exitNativeFullscreen();
					}
					ctx.state.charts = ctx.state.charts.filter(function(c) { return c !== cfg && c.id !== cfg.id; });
					ctx.persistCharts();
					ctx.renderTab();
				}
			}, E('span', { 'class': 'obs-inline-icon' }, [icons.svg('close')])) : null;

			var canvas = E('canvas', { 'id': 'sm-chart-cnv-' + cfg.id, 'class': 'sm-canvas' });
			var hoverTip = E('div', { 'id': 'sm-chart-tip-' + cfg.id, 'class': 'obs-chart-tip obs-mono', 'hidden': 'hidden', 'style': 'display:none;' });
			bindCanvasScrubEvents(canvas, hoverTip, cfg, false);
			if (charts.observeCanvasResize) {
				charts.observeCanvasResize(canvas, function() {
					var snapNow = ctx.state.snapshot;
					var curIdx = (ctx.state.charts || []).indexOf(cfg);
					drawChartInstance(cfg, curIdx >= 0 ? curIdx : 1, (snapNow && snapNow.interfaces) || []);
				});
			}

			var srcMeta = getChartSourceMeta(cfg);
			var srcBadge = E('span', {
				'id': 'sm-chart-src-' + cfg.id,
				'class': 'obs-pill ' + (srcMeta.pillCls || 'info'),
				'title': srcMeta.title
			}, srcMeta.label);

			var legendEl = E('div', {
				'id': 'sm-chart-legend-' + cfg.id,
				'class': 'sm-chart-legend'
			}, formatChartLegend(cfg));

			return E('div', { 'id': 'sm-chart-card-' + cfg.id, 'class': 'obs-panel sm-chart-card' + (isExp ? ' sm-expanded' : '') }, [
				E('div', { 'class': 'obs-panel-head', 'style': 'padding:9px 12px;flex-direction:column;align-items:stretch;gap:5px;' }, [
					E('div', { 'class': 'sm-chart-head-top' }, [
						E('div', { 'style': 'display:flex;align-items:center;gap:6px;min-width:0;flex:1 1 auto;' }, [sel, sysLbl, srcBadge]),
						E('div', { 'style': 'display:flex;align-items:center;gap:4px;flex-shrink:0;' }, utils.notNull([cfgBtn, expandBtn, delBtn]))
					]),
					E('div', { 'class': 'sm-chart-head-sub', 'style': 'min-height:18px;width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' }, [liveEl])
				]),
				cfgControls.cfgPanel,
				E('div', { 'class': 'sm-chart-box' }, [canvas, hoverTip]),
				legendEl
			]);
		}

		function refreshDashboardIfacesTable() {
			var snap = ctx.state.snapshot;
			if (!snap) return;
			var ifaces = snap.interfaces || [];
			var tbl = document.getElementById('sm-dash-ifaces-tbl');
			if (tbl) tbl.style.minWidth = widgets.getIfaceTableMinWidth() + 'px';
			var cg = document.getElementById('sm-dash-ifaces-colgroup');
			if (cg && cg.parentNode) {
				var nextCg = widgets.buildDashboardIfaceColgroup();
				nextCg.id = 'sm-dash-ifaces-colgroup';
				cg.parentNode.replaceChild(nextCg, cg);
			}
			var thead = document.getElementById('sm-dash-ifaces-thead');
			if (thead) {
				thead.innerHTML = '';
				thead.appendChild(widgets.buildDashboardIfaceThead(refreshDashboardIfacesTable));
			}
			var ifTbody = document.getElementById('sm-dash-ifaces-tbody');
			if (ifTbody) {
				widgets.patchDashboardIfaceRows(ifTbody, ifaces);
			}
		}

		function syncTriageHeaderBadges() {
			var host = document.getElementById('sm-dash-triage-badges');
			if (host) {
				host.innerHTML = '';
				widgets.buildTriageSummaryBadges(ctx.state.snapshot).forEach(function(b) { host.appendChild(b); });
			}
		}

		function openVpnDiagnostics() {
			var section = presets.ensureDashLayout().sections.find(function(sec) { return sec.id === 'triage'; });
			if (section && !section.visible) {
				section.visible = true;
				section.collapsed = true;
			}
			triggerOutageTriage();
			var result = document.getElementById('sm-dash-triage-panel');
			if (result) {
				result.focus({ preventScroll: true });
				result.scrollIntoView({ block: 'nearest' });
			}
		}

		function triggerOutageTriage() {
			if (ctx.state.triageLoading) return;
			var lay = presets.ensureDashLayout();
			var triageSec = null;
			for (var i = 0; i < lay.sections.length; i++) {
				if (lay.sections[i] && lay.sections[i].id === 'triage') {
					triageSec = lay.sections[i];
					break;
				}
			}
			ctx.state.triageLoading = true;
			ctx.state.triageError = null;
			if (triageSec && triageSec.collapsed) {
				triageSec.collapsed = false;
				presets.persistDashLayout();
				ctx.renderTab();
				ctx.redrawActiveCanvasesAfterLayout();
			} else {
				syncTriageHeaderBadges();
				var tb = document.getElementById('sm-dash-triage-body');
				if (tb) {
					tb.innerHTML = '';
					widgets.buildDashboardTriageBody(ctx.state.snapshot, triggerOutageTriage).forEach(function(el) { tb.appendChild(el); });
				}
			}
			api.callRunOutageTriage(true).then(function(res) {
				ctx.state.triageLoading = false;
				if (res && res.ok) {
					ctx.state.triageData = res;
					ctx.state.triageError = null;
				} else {
					ctx.state.triageError = (res && res.message) ? res.message : 'Нет ответа от rpcd';
				}
				syncTriageHeaderBadges();
				var curTb = document.getElementById('sm-dash-triage-body');
				if (curTb) {
					curTb.innerHTML = '';
					widgets.buildDashboardTriageBody(ctx.state.snapshot, triggerOutageTriage).forEach(function(el) { curTb.appendChild(el); });
				}
			}).catch(function(err) {
				ctx.state.triageLoading = false;
				ctx.state.triageError = (err && err.message) ? err.message : String(err || 'RPC error');
				syncTriageHeaderBadges();
				var curTb = document.getElementById('sm-dash-triage-body');
				if (curTb) {
					curTb.innerHTML = '';
					widgets.buildDashboardTriageBody(ctx.state.snapshot, triggerOutageTriage).forEach(function(el) { curTb.appendChild(el); });
				}
			});
		}

		function updateAlertsPanelInPlace() {
			var ab = document.getElementById('sm-dash-alerts-body');
			if (ab) {
				ab.innerHTML = '';
				widgets.buildDashboardAlertsList(ctx.state.snapshot).forEach(function(el) { ab.appendChild(el); });
			}
		}

		function fetchIncidents(force) {
			var now = Date.now();
			if (ctx.state.incidentsLoading || (!force && now - ctx.state.lastIncidentsFetchMs < 20000)) return;
			ctx.state.incidentsLoading = true;
			ctx.state.lastIncidentsFetchMs = now;
			api.callGetIncidents(!!force).then(function(res) {
				ctx.state.incidentsLoading = false;
				if (res && res.ok)
					ctx.state.incidentsData = res;
				if (ctx.state.activeTab === 'dashboard' && ctx.state.snapshot) vpnEvents.sync(ctx.state.snapshot);
				var ib = document.getElementById('sm-dash-incidents-body');
				if (ib) {
					ib.innerHTML = '';
					widgets.buildDashboardIncidentsBody(ctx.state.snapshot).forEach(function(el) { ib.appendChild(el); });
				}
				updateAlertsPanelInPlace();
			}).catch(function() {
				ctx.state.incidentsLoading = false;
			});
		}

		function updateHistoryPanelInPlace() {
			var body = document.getElementById('sm-dash-history-body');
			if (body) {
				body.innerHTML = '';
				widgets.buildHistoryPanelBody(fetchHistory).forEach(function(el) { body.appendChild(el); });
			}
			var meta = document.getElementById('sm-dash-history-meta');
			if (meta && ctx.state.historyData) {
				var tot = (Number(ctx.state.historyData.total_rx_bytes) || 0) + (Number(ctx.state.historyData.total_tx_bytes) || 0);
				meta.textContent = utils.fmtBytes(tot);
			}
		}

		function drawChartInstance(cfg, idx, ifaces) {
			var cnv = document.getElementById('sm-chart-cnv-' + cfg.id);
			if (!cnv) return false;
			var isPrimary = (idx === 0);
			var obsRange = isPrimary ? getObsRange() : 'live';
			var meta = utils.getMetricMeta(cfg);

			var sel = document.getElementById('sm-chart-sel-' + cfg.id);
			var sysLbl = document.getElementById('sm-chart-sys-lbl-' + cfg.id);
			var srcEl = document.getElementById('sm-chart-src-' + cfg.id);
			if (srcEl) {
				var sm = getChartSourceMeta(cfg);
				srcEl.className = 'obs-pill ' + (sm.pillCls || 'info');
				srcEl.title = sm.title;
				srcEl.textContent = sm.label;
			}
			if (sel) {
				var ifaceKey = (ifaces || []).map(function(i) { return i.name + ':' + i.state; }).join('|');
				sel.style.display = meta.isSystemMetric ? 'none' : '';
				if (document.activeElement !== sel) {
					if (sel.getAttribute('data-ifaces') !== ifaceKey) {
						sel.innerHTML = '';
						buildChartIfaceOptions(ifaces, cfg.iface).forEach(function(opt) { sel.appendChild(opt); });
						sel.setAttribute('data-ifaces', ifaceKey);
					}
					if (sel.value !== cfg.iface) sel.value = cfg.iface;
				}
			}
			if (sysLbl) {
				sysLbl.style.display = meta.isSystemMetric ? 'inline-flex' : 'none';
				if (cfg.metric === 'system') sysLbl.textContent = 'Система: CPU% / RAM%';
				else if (cfg.metric === 'conntrack') sysLbl.textContent = 'Таблица Conntrack';
				else if (cfg.metric === 'rtt') sysLbl.textContent = 'Ping RTT (медиана)';
			}
			var cfgSrcEl = document.getElementById('sm-chart-cfg-src-' + cfg.id);
			if (cfgSrcEl) {
				syncChartCfgSourceBadge(cfg, sel, sysLbl, cfgSrcEl);
			}

			var legendEl = document.getElementById('sm-chart-legend-' + cfg.id);
			if (legendEl) {
				var pal = utils.getChartPalette();
				var legSig = cfg.metric + ':' + cfg.series + ':' + cfg.historyLen + ':' + (pal.dark ? '1' : '0') + ':' + (ctx.state.uiTheme || '');
				if (legendEl.getAttribute('data-leg-sig') !== legSig) {
					legendEl.innerHTML = '';
					formatChartLegend(cfg).forEach(function(el) { legendEl.appendChild(el); });
					legendEl.setAttribute('data-leg-sig', legSig);
				}
			}

			var pts = ctx.getChartPointsForCfg(cfg);
			var liveEl = document.getElementById('sm-chart-live-' + cfg.id);
			if (liveEl) {
				liveEl.innerHTML = '';
				formatChartLiveStats(pts, cfg).forEach(function(el) { liveEl.appendChild(el); });
			}

			var networkLegend = isPrimary ? ctx.root.querySelector('.obs-network-legend') : null;
			if (networkLegend && obsRange === 'live' && cfg.metric === 'traffic') {
				var point = pts[pts.length - 1];
				var values = point ? meta.extractRaw(point) : { has1: false, has2: false };
				var rates = {
					rx: values.has1 ? values.v1 : null,
					tx: values.has2 ? values.v2 : null,
					total: (values.has1 || values.has2) ? (values.v1 || 0) + (values.v2 || 0) : null
				};
				networkLegend.querySelectorAll('[data-network-rate]').forEach(function(el) {
					var rate = rates[el.getAttribute('data-network-rate')];
					var text = rate == null ? '—' : meta.fmtVal(rate);
					if (el.textContent !== text) el.textContent = text;
				});
			}

			if (isPrimary && obsRange !== 'live') {
				ensureObsRangeHistory(obsRange, false);
				var hd = getObsRangeHistoryData(obsRange);
				var rPts = buildRangeChartPoints(obsRange, hd);
				var ovCfg = Object.assign({}, cfg, { metric: 'traffic', historyLen: Math.max(2, rPts.length || 2), _rangeKey: obsRange });
				var ovOpts = getChartDrawOpts(ovCfg, obsRange);
				cnv._smHistoryOverride = { range: obsRange, points: rPts, opts: ovOpts };
				charts.drawConfigurableChart(cnv, rPts, ovCfg, ctx.state.chartHover[cfg.id], null, null, ovOpts);
				if (ctx.state.chartHover[cfg.id] != null && typeof cnv._smSyncHoverTip === 'function')
					cnv._smSyncHoverTip(null);
				return true;
			}

			cnv._smHistoryOverride = null;
			var curPhase = ctx.getChartAnimPhase ? ctx.getChartAnimPhase() : null;
			charts.drawConfigurableChart(cnv, pts, cfg, ctx.state.chartHover[cfg.id], curPhase, null, getChartDrawOpts(cfg, 'live'));
			if (ctx.state.chartHover[cfg.id] != null && typeof cnv._smSyncHoverTip === 'function')
				cnv._smSyncHoverTip(curPhase);
			return true;
		}

		function updateDashboardChartsInPlace(ifaces) {
			var drawTotalMs = 0;
			var drewAny = false;
			(ctx.state.charts || []).forEach(function(cfg, idx) {
				cfg.iface = resolveChartIface(cfg.iface, ifaces);
				var tCnv0 = ctx.perfNowMs ? ctx.perfNowMs() : Date.now();
				try {
					if (drawChartInstance(cfg, idx, ifaces)) {
						drawTotalMs += (ctx.perfNowMs ? ctx.perfNowMs() : Date.now()) - tCnv0;
						drewAny = true;
					}
				} catch (err) {
					if (typeof console !== 'undefined' && console.error) console.error('Observatory chart draw error:', err);
				}
			});
			if (drewAny && ctx.recordPerfSample)
				ctx.recordPerfSample('chartDraw', drawTotalMs);
		}

		function redrawDashboardCanvases() {
			var snap = ctx.state.snapshot;
			var ifaces = (snap && snap.interfaces) ? snap.interfaces : [];
			syncRangeLabelsDom();
			updateDashboardChartsInPlace(ifaces);
			var hCnv = document.getElementById('sm-history-chart-cnv');
			if (hCnv && ctx.state.historyData) {
				charts.drawHistoryBarChart(hCnv, ctx.state.historyData.series || [], ctx.state.historyHoverIdx);
			}
		}

		function updateDashboardIfacesSummaryAndBody(snap) {
			var ifaces = (snap && snap.interfaces) || [];
			var ifTitle = document.getElementById('sm-dash-ifaces-title');
			if (ifTitle) {
				var topoObj = snap.topology || {};
				ifTitle.textContent = getIfacesTitleText(ifaces, topoObj);
			}

			var ifErrBadge = document.getElementById('sm-dash-ifaces-err-badge');
			if (ifErrBadge) {
				var sumObj = snap.summary || {};
				var hwETot = sumObj.hw_err_delta_total != null
					? Number(sumObj.hw_err_delta_total)
					: ifaces.reduce(function(acc, x) { return acc + utils.ifaceHwErrDelta(x); }, 0);
				if (hwETot > 0) {
					ifErrBadge.style.display = 'inline-flex';
					ifErrBadge.className = 'obs-pill crit';
					ifErrBadge.textContent = '▲ Err +' + hwETot;
				} else {
					ifErrBadge.style.display = 'none';
				}
			}

			var ifTbody = document.getElementById('sm-dash-ifaces-tbody');
			if (ifTbody) {
				widgets.patchDashboardIfaceRows(ifTbody, ifaces);
			}
		}

		function updateDashboardDataPlaneInPlace(snap) {
			var dpBody = document.getElementById('sm-dash-dataplane-body');
			if (dpBody) {
				dpBody.innerHTML = '';
				widgets.buildDataPlanePanelBody(snap).forEach(function(el) { dpBody.appendChild(el); });
			}
			var dpBadges = document.getElementById('sm-dash-dataplane-badges');
			if (dpBadges) {
				dpBadges.innerHTML = '';
				widgets.buildDataPlaneSummaryBadges(snap).forEach(function(el) { dpBadges.appendChild(el); });
			}
		}

		function updateDashboardFastInPlace() {
			var snap = ctx.state.snapshot;
			if (!snap) return;
			var kpiWrap = document.getElementById('sm-dash-kpi');
			if (kpiWrap)
				widgets.patchKpiStripInPlace(kpiWrap, snap);
			updateDashboardChartsInPlace(snap.interfaces || []);
			updateDashboardIfacesSummaryAndBody(snap);
			updateDashboardDataPlaneInPlace(snap);
			ctx.syncChartAnimLoop();
		}

		function updateDashboardInPlace(forceCharts) {
			var snap = ctx.state.snapshot;
			if (!snap) return;
			var ifaces = snap.interfaces || [];
			var clients = snap.clients || [];
			var conns = snap.connections || [];
			var fastLoopActive = ctx.fastSupported && ctx.lastFastOkMs > 0 && (Date.now() - ctx.lastFastOkMs) < Math.max(4000, ctx.getEffectivePollMs() * 2.5);

			syncRangeLabelsDom();

			var kpiWrap = document.getElementById('sm-dash-kpi');
			if (kpiWrap)
				widgets.patchKpiStripInPlace(kpiWrap, snap);

			if (forceCharts || !fastLoopActive || getObsRange() !== 'live')
				updateDashboardChartsInPlace(ifaces);

			var uhBody = document.getElementById('sm-dash-uplink-health-body');
			vpnEvents.sync(snap);
			var networkStatus = document.getElementById('obs-network-status');
			var uplinkTable = document.getElementById('obs-network-uplink-body');
			if (networkStatus) L.dom.content(networkStatus, widgets.buildNetworkStatus(snap));
			if (uplinkTable) L.dom.content(uplinkTable, widgets.buildDashboardUplinkTable(snap));
			if (uhBody) {
				uhBody.innerHTML = '';
				widgets.buildDashboardUplinkHealthBody(snap).forEach(function(el) { uhBody.appendChild(el); });
			}
			var uhBadge = document.getElementById('sm-dash-uplink-health-badge');
			if (uhBadge) {
				var uhList = Array.isArray(snap.uplink_health) ? snap.uplink_health : [];
				var uhOk = uhList.filter(function(u) { return utils.resolveUplinkHealthMeta(u, snap).isHealthyForCount; }).length;
				uhBadge.className = 'obs-pill ' + (uhList.length === 0 ? 'dim' : (uhOk === uhList.length ? 'ok' : (uhOk > 0 ? 'warn' : 'crit')));
				uhBadge.textContent = uhOk + ' / ' + uhList.length + ' OK';
			}

			var knStrip = document.getElementById('sm-dash-kernel-strip');
			if (knStrip) {
				knStrip.innerHTML = '';
				knStrip.appendChild(widgets.buildKernelNetStrip(snap));
			}

			updateDashboardDataPlaneInPlace(snap);

			var incBody = document.getElementById('sm-dash-incidents-body');
			if (incBody) {
				incBody.innerHTML = '';
				widgets.buildDashboardIncidentsBody(snap).forEach(function(el) { incBody.appendChild(el); });
			}
			var incBadges = document.getElementById('sm-dash-incidents-badges');
			if (incBadges) {
				incBadges.innerHTML = '';
				widgets.buildIncidentsSummaryBadges(snap).forEach(function(el) { incBadges.appendChild(el); });
			}
			var needVpnEvents = !Array.isArray(snap.state_incidents) && ctx.contentEl.querySelector('.obs-vpn-events');
			if (incBody || incBadges || needVpnEvents) fetchIncidents(false);

			updateAlertsPanelInPlace();

			if (!fastLoopActive)
				updateDashboardIfacesSummaryAndBody(snap);

			var cliBody = document.getElementById('sm-dash-clients-body');
			if (cliBody) {
				cliBody.innerHTML = '';
				widgets.buildDashboardClientsList(clients).forEach(function(el) { cliBody.appendChild(el); });
			}

			var svcBody = document.getElementById('sm-dash-svcs-body');
			if (svcBody) {
				svcBody.innerHTML = '';
				widgets.buildDashboardSvcsList(conns, snap).forEach(function(el) { svcBody.appendChild(el); });
			}

			if (!ctx.state.historyData && !ctx.state.historyLoading) {
				fetchHistory(false);
			} else if (ctx.state.historyData && (Date.now() - ctx.state.lastHistoryFetchMs) > 20000) {
				fetchHistory(false);
			}
			ctx.syncChartAnimLoop();
		}

		function applyPollIntervalMs(newPollMs, persistRemote) {
			var pms = Number(newPollMs) || 2000;
			if (pms < 250) pms = 250;
			if (pms > 30000) pms = 30000;
			ctx.state.pollMs = pms;
			try {
				if (window.localStorage)
					window.localStorage.setItem('sm_poll_ms_v1', String(pms));
			} catch (e) {}
			var setSel = document.getElementById('sm-set-poll');
			if (setSel && setSel.value !== String(pms))
				setSel.value = String(pms);
			ctx.nextFastDueMs = 0;
			ctx.fastStartedAtMs = 0;
			if (ctx.fastTimer) { clearTimeout(ctx.fastTimer); ctx.fastTimer = null; }
			if (ctx.pollTimer) { clearTimeout(ctx.pollTimer); ctx.pollTimer = null; }
			if (ctx.resetChartAnimClock) ctx.resetChartAnimClock(1);
			ctx.syncChartAnimLoop();
			if (!ctx.state.paused && ctx.root.isConnected) {
				if (!ctx.state.snapshot || !ctx.fastSupported) {
					ctx.pollOnce();
				} else {
					ctx.scheduleNext();
					if (!ctx.fastInFlight) ctx.fastPollOnce();
					else ctx.scheduleFastNext();
				}
			}
			if (persistRemote !== false) {
				api.callSetConfig(null, null, pms).then(function(res) {
					if (res && res.status) {
						ctx.state.routerStatus = res.status;
						if (ctx.state.snapshot && ctx.state.snapshot.router)
							ctx.state.snapshot.router.poll_ms = res.status.poll_ms;
					}
					if (!ctx.state.config) ctx.state.config = {};
					ctx.state.config.poll_ms = pms;
				}).catch(function() {});
			}
		}

		function talkerSortLabel(mode) {
			if (mode === 'tx') return 'по TX';
			if (mode === 'speed') return 'скорость';
			return 'по RX';
		}

		function buildDashboardTab() {
			var snap = ctx.state.snapshot;
			if (!snap) {
				return E('div', { 'class': 'obs-panel' }, [
					E('div', { 'class': 'obs-panel-body', 'style': 'text-align:center;padding:28px 16px;' }, [
						E('div', { 'class': 'obs-label', 'style': 'margin-bottom:6px;color:var(--obs-cyan);' }, 'Получение данных с маршрутизатора...'),
						E('div', { 'style': 'font-size:var(--obs-text-sm);color:var(--obs-text3);' }, 'Ожидание первого снимка телеметрии (интерфейсы, клиенты, потоки).')
					])
				]);
			}

			var obsRange = getObsRange();
			var rMeta = OBS_RANGES[obsRange] || OBS_RANGES.live;
			if (obsRange !== 'live') ensureObsRangeHistory(obsRange, false);

			var lay = presets.ensureDashLayout();
			var networkOverview = lay.preset === 'overview';
			var secById = {};
			lay.sections.forEach(function(s) { if (s) secById[s.id] = s; });
			if (secById.incidents.visible && !secById.incidents.collapsed && !ctx.state.incidentsData && !ctx.state.incidentsLoading)
				fetchIncidents(false);

			var ifaces = snap.interfaces || [];
			var clients = snap.clients || [];
			var conns = snap.connections || [];
			var sumObj = snap.summary || {};

			// 1. Top KPI strip (#sm-dash-kpi)
			var showKpi = !secById.kpi || (secById.kpi.visible && !secById.kpi.collapsed);
			var kpiBlock = E('div', {
				'id': 'sm-dash-kpi',
				'hidden': showKpi ? null : 'hidden',
				'style': showKpi ? '' : 'display:none;'
			}, [widgets.buildKpiStrip(snap)]);

			// 2. Primary WAN Traffic panel (top left of .obs-grid-overview)
			var primaryCfg = getPrimaryChartCfg();
			var primaryTrafficPanel = buildPrimaryTrafficPanel(primaryCfg, ifaces, networkOverview);

			// 3. Top talkers panel (bottom left of .obs-grid-overview)
			var talkerSortBtn = E('button', {
				'type': 'button',
				'id': 'obs-sort-talkers',
				'class': 'obs-chip',
				'aria-pressed': (ctx.state.dashTalkersSort && ctx.state.dashTalkersSort !== 'rx') ? 'true' : 'false',
				'title': 'Переключить сортировку: по RX → по TX → скорость',
				'click': function() {
					var cur = ctx.state.dashTalkersSort || 'rx';
					var next = cur === 'rx' ? 'tx' : (cur === 'tx' ? 'speed' : 'rx');
					ctx.state.dashTalkersSort = next;
					talkerSortBtn.textContent = talkerSortLabel(next);
					talkerSortBtn.setAttribute('aria-pressed', next !== 'rx' ? 'true' : 'false');
					var clBody = document.getElementById('sm-dash-clients-body');
					if (clBody) L.dom.content(clBody, widgets.buildDashboardClientsList((ctx.state.snapshot && ctx.state.snapshot.clients) || []));
				}
			}, talkerSortLabel(ctx.state.dashTalkersSort || 'rx'));

			var talkersPanel = E('div', { 'id': 'sm-dash-clients-panel', 'class': 'obs-panel obs-overview-talkers' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					E('span', { 'class': 'label obs-label' }, [
						'Топ клиентов по трафику · ',
						E('span', { 'class': 'obs-rl' }, rMeta.label)
					]),
					E('div', { 'class': 'right' }, [
						talkerSortBtn,
						E('button', {
							'type': 'button',
							'class': 'obs-chip',
							'click': function() { ctx.switchTab('clients'); }
						}, 'Все клиенты')
					])
				]),
				E('div', { 'id': 'sm-dash-clients-body' }, widgets.buildDashboardClientsList(clients))
			]);

			// 4. Alerts panel (independent customizable dashboard section)
			var alertsSec = secById.alerts || { id: 'alerts', span: 'narrow', cols: 4, shape: 'list', visible: true, collapsed: false };
			var alertsShape = alertsSec.shape || 'list';
			var alertsShapeMeta = presets.getAlertShapeMeta ? presets.getAlertShapeMeta(alertsShape) : { id: 'list', label: 'Список', title: 'Форма ленты' };
			var alertsSpanLabel = presets.formatColsPct ? presets.formatColsPct(alertsSec.cols || 4) : ((presets.SPAN_LABELS && presets.SPAN_LABELS[alertsSec.span]) || '33%');

			var alertsShapeBtn = E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'style': 'padding:2px 7px;font-size:var(--obs-text-2xs);',
				'aria-pressed': alertsShape !== 'list' ? 'true' : 'false',
				'title': 'Форма блока: ' + alertsShapeMeta.label + ' — ' + alertsShapeMeta.title + ' (клик для смены)',
				'click': function() {
					alertsSec.shape = presets.nextAlertShape ? presets.nextAlertShape(alertsSec.shape || 'list') : 'list';
					lay.preset = null;
					ctx.state.dashPreset = null;
					presets.persistDashLayout();
					ctx.renderTab();
					ctx.redrawActiveCanvasesAfterLayout();
				}
			}, alertsShapeMeta.label);

			var alertsSpanBtn = E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'style': 'padding:2px 6px;font-size:var(--obs-text-2xs);',
				'aria-pressed': (alertsSec.cols || 4) !== 4 ? 'true' : 'false',
				'title': 'Ширина блока в сетке (можно также тянуть за правый край/угол карточки)',
				'click': function() {
					var nextC = presets.nextSectionCols ? presets.nextSectionCols('alerts', alertsSec.cols || 4) : 12;
					presets.setSectionSize('alerts', nextC, undefined, true);
				}
			}, alertsSpanLabel);

			var alertsFilterBtn = E('button', {
				'type': 'button',
				'id': 'obs-alerts-filter',
				'class': 'obs-chip',
				'style': 'padding:2px 7px;font-size:var(--obs-text-2xs);',
				'aria-pressed': ctx.state.dashAlertsImportant ? 'true' : 'false',
				'title': 'Фильтр: показывать только важные события или все',
				'click': function() {
					ctx.state.dashAlertsImportant = !ctx.state.dashAlertsImportant;
					alertsFilterBtn.setAttribute('aria-pressed', ctx.state.dashAlertsImportant ? 'true' : 'false');
					alertsFilterBtn.textContent = ctx.state.dashAlertsImportant ? 'Все' : 'Важные';
					updateAlertsPanelInPlace();
				}
			}, ctx.state.dashAlertsImportant ? 'Все' : 'Важные');

			var alertsPanel = E('div', {
				'id': 'sm-dash-alerts-panel',
				'class': 'obs-panel obs-overview-alerts obs-alerts-panel shape-' + alertsShape
			}, [
				E('div', { 'class': 'obs-panel-head' }, [
					E('span', { 'class': 'label obs-label' }, 'События и алерты'),
					E('div', { 'class': 'right', 'style': 'gap:4px;' }, [alertsShapeBtn, alertsSpanBtn, alertsFilterBtn])
				]),
				E('div', { 'id': 'sm-dash-alerts-body', 'class': 'obs-alerts-scroll' }, widgets.buildDashboardAlertsList(snap))
			]);

			// 5. Protocols panel (bottom right of .obs-grid-overview)
			var svcModeDefs = [
				{ id: 'bps', lbl: 'Скорость' },
				{ id: 'bytes', lbl: 'Объём' },
				{ id: 'flows', lbl: 'Потоки' }
			];
			var svcModeBtns = svcModeDefs.map(function(m) {
				var active = (ctx.state.dashSvcMode || 'bps') === m.id;
				return E('button', {
					'id': 'sm-dash-svc-mode-' + m.id,
					'type': 'button',
					'class': 'obs-chip',
					'aria-pressed': active ? 'true' : 'false',
					'click': function() {
						ctx.state.dashSvcMode = m.id;
						ctx.persistDashSvcMode();
						svcModeDefs.forEach(function(x) {
							var b = document.getElementById('sm-dash-svc-mode-' + x.id);
							if (b) b.setAttribute('aria-pressed', ctx.state.dashSvcMode === x.id ? 'true' : 'false');
						});
						var sb = document.getElementById('sm-dash-svcs-body');
						if (sb) L.dom.content(sb, widgets.buildDashboardSvcsList((ctx.state.snapshot && ctx.state.snapshot.connections) || [], ctx.state.snapshot));
					}
				}, m.lbl);
			});

			var svcsPanel = E('div', { 'class': 'obs-panel obs-overview-protocols' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					E('span', { 'class': 'label obs-label' }, [
						'Протоколы · ',
						E('span', { 'class': 'obs-rl' }, rMeta.label)
					]),
					E('div', { 'class': 'right' }, svcModeBtns)
				]),
				E('div', { 'id': 'sm-dash-svcs-body', 'class': 'obs-panel-body' }, widgets.buildDashboardSvcsList(conns, snap))
			]);

			var bottomPairEl = E('div', { 'class': 'obs-bottom-pair' }, [talkersPanel, svcsPanel]);

			// 6. Additional Custom Multi-Charts panel (#sm-dash-charts-grid)
			var extraCharts = networkOverview ? [] : (ctx.state.charts || []).slice(1);
			var gridClass = 'sm-charts-grid' + ((ctx.state.chartCols === 1 || extraCharts.length <= 1) ? ' cols-1' : '') + (ctx.state.chartTall ? ' sm-tall' : '');
			var chartsGrid = E('div', {
				'id': 'sm-dash-charts-grid',
				'class': gridClass,
				'style': 'margin-bottom:0;' + (extraCharts.length ? '' : 'display:none;')
			}, extraCharts.map(function(cfg) {
				return buildChartCard(cfg, ifaces);
			}));

			var extraChartsPanel = E('div', { 'class': 'obs-panel' }, utils.notNull([
				E('div', { 'class': 'obs-panel-head' }, [
					E('span', { 'class': 'label obs-label' }, 'Дополнительные графики (' + extraCharts.length + ')'),
					E('div', { 'class': 'right' }, utils.notNull([
						extraCharts.length > 1 ? E('button', {
							'type': 'button',
							'class': 'obs-chip',
							'aria-pressed': ctx.state.chartCols === 1 ? 'true' : 'false',
							'click': function() { ctx.state.chartCols = ctx.state.chartCols === 1 ? 2 : 1; ctx.persistCharts(); ctx.renderTab(); }
						}, ctx.state.chartCols === 1 ? '1 в ряд' : '2 в ряд') : null,
						E('button', {
							'type': 'button',
							'class': 'obs-chip',
							'aria-pressed': ctx.state.chartTall ? 'true' : 'false',
							'title': 'Переключить высоту области графиков (225px / 340px)',
							'click': function() {
								ctx.state.chartTall = !ctx.state.chartTall;
								ctx.persistCharts();
								ctx.renderTab();
								ctx.redrawActiveCanvasesAfterLayout();
							}
						}, ctx.state.chartTall ? '340px' : 'Крупнее'),
						E('button', {
							'type': 'button',
							'class': 'obs-chip',
							'aria-pressed': 'true',
							'click': function() { addNewChart('ALL_SUM'); }
						}, E('span', { 'class': 'obs-inline-icon' }, [icons.svg('plus'), 'Добавить график']))
					]))
				]),
				extraCharts.length ? E('div', { 'class': 'obs-panel-body' }, [chartsGrid]) : chartsGrid
			]));

			// 7. Lower Observatory Telemetry Panels
			var uhList = Array.isArray(snap.uplink_health) ? snap.uplink_health : [];
			var uhOk = uhList.filter(function(u) { return utils.resolveUplinkHealthMeta(u, snap).isHealthyForCount; }).length;
			var uplinkHealthPanel = E('div', { 'class': 'obs-panel' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					E('span', { 'class': 'label obs-label' }, 'Здоровье аплинков, VPN и SLI'),
					E('div', { 'class': 'right' }, [
						E('span', {
							'id': 'sm-dash-uplink-health-badge',
							'class': 'obs-pill ' + (uhList.length === 0 ? 'dim' : (uhOk === uhList.length ? 'ok' : (uhOk > 0 ? 'warn' : 'crit')))
						}, uhOk + ' / ' + uhList.length + ' OK')
					])
				]),
				E('div', { 'id': 'sm-dash-uplink-health-body' }, widgets.buildDashboardUplinkHealthBody(snap))
			]);

			var dataplanePanel = E('div', { 'id': 'sm-dash-dataplane-panel', 'class': 'obs-panel' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
						E('span', { 'class': 'label obs-label' }, 'Data Plane Health · CPU / SoftIRQ / Fast Path'),
						E('span', { 'id': 'sm-dash-dataplane-badges', 'style': 'display:inline-flex;gap:4px;flex-wrap:wrap;align-items:center;' }, widgets.buildDataPlaneSummaryBadges(snap))
					])
				]),
				E('div', { 'id': 'sm-dash-dataplane-body' }, widgets.buildDataPlanePanelBody(snap))
			]);

			var triagePanel = E('div', { 'id': 'sm-dash-triage-panel', 'class': 'obs-panel', 'tabindex': '-1' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
						E('span', { 'class': 'label obs-label' }, 'L1 → L7 Outage Triage & TCP/Kernel Health'),
						E('span', { 'id': 'sm-dash-triage-badges', 'style': 'display:inline-flex;gap:4px;flex-wrap:wrap;align-items:center;' }, widgets.buildTriageSummaryBadges(snap))
					]),
					E('div', { 'class': 'right' }, [
						E('button', {
							'type': 'button',
							'class': 'obs-chip',
							'aria-pressed': 'true',
							'click': function() { triggerOutageTriage(); }
						}, 'Проверить L1 → L7')
					])
				]),
				E('div', { 'id': 'sm-dash-triage-body' }, widgets.buildDashboardTriageBody(snap, triggerOutageTriage)),
				vpnEvents.panel().panel
			]);

			var incidentsPanel = E('div', { 'id': 'sm-dash-incidents-panel', 'class': 'obs-panel' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
						E('span', { 'class': 'label obs-label' }, 'Инциденты и очереди SQM'),
						E('span', { 'id': 'sm-dash-incidents-badges', 'style': 'display:inline-flex;gap:4px;flex-wrap:wrap;align-items:center;' }, widgets.buildIncidentsSummaryBadges(snap))
					]),
					E('div', { 'class': 'right' }, [
						E('button', {
							'type': 'button',
							'class': 'obs-chip',
							'aria-pressed': ctx.state.incidentsOnlyErr ? 'true' : 'false',
							'click': function() {
								ctx.state.incidentsOnlyErr = !ctx.state.incidentsOnlyErr;
								ctx.renderTab();
							}
						}, 'Только ошибки'),
						E('button', {
							'type': 'button',
							'class': 'obs-chip',
							'click': function() { fetchIncidents(true); }
						}, 'Обновить')
					])
				]),
				E('div', { 'id': 'sm-dash-incidents-body' }, widgets.buildDashboardIncidentsBody(snap))
			]);

			var topoObj = snap.topology || {};
			var hwETot = sumObj.hw_err_delta_total != null
				? Number(sumObj.hw_err_delta_total)
				: ifaces.reduce(function(acc, x) { return acc + utils.ifaceHwErrDelta(x); }, 0);
			var hasErrAlert = hwETot > 0;
			var ifaceErrBadge = E('span', {
				'id': 'sm-dash-ifaces-err-badge',
				'class': 'obs-pill crit',
				'style': hasErrAlert ? 'display:inline-flex;' : 'display:none;'
			}, hasErrAlert ? ('▲ Err +' + hwETot) : '');

			var colsPop = E('div', {
				'id': 'sm-dash-cols-pop',
				'class': 'sm-col-popover',
				'click': function(ev) { ev.stopPropagation(); }
			});

			function renderColsPopover() {
				colsPop.innerHTML = '';
				colsPop.appendChild(E('div', { 'class': 'sm-col-pop-head' }, [
					E('span', { 'class': 'obs-label' }, 'Видимые столбцы'),
					E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'style': 'padding:2px 8px;font-size:var(--obs-text-2xs);',
						'click': function(ev) {
							ev.stopPropagation();
							ctx.state.ifaceVisibleCols = utils.defaultIfaceVisibleCols();
							ctx.persistIfaceCols();
							renderColsPopover();
							colsPop.querySelector('button').focus({ preventScroll: true });
							refreshDashboardIfacesTable();
						}
					}, 'Сбросить')
				]));
				var visMap = ctx.state.ifaceVisibleCols || utils.defaultIfaceVisibleCols();
				utils.IFACE_COLS.forEach(function(col) {
					var isChecked = col.locked || !!visMap[col.id];
					var stateLbl = E('span', { 'style': 'font-size:var(--obs-text-2xs);opacity:0.75;flex:none;' }, col.locked ? 'фикс.' : (isChecked ? 'Вкл' : 'Выкл'));
					var swBtn = ui_kit.makeSwitch({
						checked: isChecked,
						label: col.label,
						disabled: col.locked,
						stopPropagation: true,
						onChange: function(next) {
							if (!ctx.state.ifaceVisibleCols) ctx.state.ifaceVisibleCols = utils.defaultIfaceVisibleCols();
							ctx.state.ifaceVisibleCols[col.id] = next;
							ctx.state.ifaceVisibleCols.iface = true;
							stateLbl.textContent = next ? 'Вкл' : 'Выкл';
							ctx.persistIfaceCols();
							refreshDashboardIfacesTable();
						}
					});
					colsPop.appendChild(E('label', { 'class': 'sm-col-pop-item' + (col.locked ? ' locked' : '') }, [
						swBtn, E('span', { 'style': 'flex:1;overflow:hidden;text-overflow:ellipsis;' }, col.label), stateLbl
					]));
				});
			}
			var colsBtn = E('button', {
				'id': 'sm-dash-cols-btn',
				'type': 'button',
				'class': 'obs-chip',
				'title': 'Настроить видимые столбцы таблицы интерфейсов'
			}, E('span', { 'class': 'obs-inline-icon' }, [icons.svg('menu'), 'Столбцы']));

			ui_kit.bindPopover(colsBtn, colsPop, {
				right: true, label: 'Видимые столбцы',
				onToggle: function(open) { if (open) renderColsPopover(); }
			});
			var ifaceTable = E('div', { 'id': 'sm-dash-ifaces-panel', 'class': 'obs-panel', 'style': 'overflow:visible;position:relative;z-index:10;' }, [
				E('div', { 'class': 'obs-panel-head', 'style': 'overflow:visible;' }, [
					E('span', { 'class': 'obs-iface-head-title' }, utils.notNull([
						E('span', { 'id': 'sm-dash-ifaces-title', 'class': 'label obs-label' },
							getIfacesTitleText(ifaces, topoObj)),
						ctx.state.dashWifiFocus ? E('span', { 'class': 'obs-pill ok' }, 'Wi-Fi приоритет') : null,
						ifaceErrBadge
					])),
					E('div', { 'class': 'right obs-iface-head-actions' }, [
						E('div', { 'class': 'obs-iface-filter-seg', 'role': 'group', 'aria-label': 'Фильтр интерфейсов' }, [
							E('button', {
								'id': 'sm-dash-ifaces-filter-all',
								'type': 'button',
								'class': 'obs-chip',
								'aria-pressed': ctx.state.ifaceFilter === 'all' ? 'true' : 'false',
								'click': function() { setIfaceFilter('all'); }
							}, 'Все'),
							E('button', {
								'id': 'sm-dash-ifaces-filter-up',
								'type': 'button',
								'class': 'obs-chip',
								'aria-pressed': ctx.state.ifaceFilter === 'up' ? 'true' : 'false',
								'click': function() { setIfaceFilter('up'); }
							}, 'Только UP')
						]),
						E('button', {
							'id': 'sm-dash-dsa-btn',
							'type': 'button',
							'class': 'obs-chip',
							'aria-pressed': ctx.state.showDsaConduit ? 'true' : 'false',
							'title': 'Показать/скрыть служебный DSA CPU-порт свитча (дублирует клиентские порты)',
							'click': function() { ctx.state.showDsaConduit = !ctx.state.showDsaConduit; ctx.renderTab(); }
						}, 'DSA / CPU'),
						E('span', { 'class': 'sm-col-picker-wrap' }, [colsBtn, colsPop])
					])
				]),
				E('div', { 'id': 'sm-dash-ifaces-scroll', 'class': 'obs-table-scroll obs-dash-ifaces-scroll' }, [
					E('table', {
						'id': 'sm-dash-ifaces-tbl',
						'class': 'obs-tbl obs-tbl-fixed',
						'style': 'table-layout:fixed;width:100%;min-width:' + widgets.getIfaceTableMinWidth() + 'px;'
					}, [
						(function() {
							var cg = widgets.buildDashboardIfaceColgroup();
							cg.id = 'sm-dash-ifaces-colgroup';
							return cg;
						})(),
						E('thead', { 'id': 'sm-dash-ifaces-thead' }, [widgets.buildDashboardIfaceThead(refreshDashboardIfacesTable)]),
						E('tbody', { 'id': 'sm-dash-ifaces-tbody' }, widgets.buildDashboardIfaceRows(ifaces))
					])
				])
			]);

			var histRanges = [
				{ id: '1h', lbl: '1ч' },
				{ id: '24h', lbl: '24ч' },
				{ id: '7d', lbl: '7д' },
				{ id: '30d', lbl: '30д' }
			];
			var histRangeBtns = histRanges.map(function(rg) {
				return E('button', {
					'id': 'sm-hist-btn-' + rg.id,
					'type': 'button',
					'class': 'obs-chip',
					'aria-pressed': ctx.state.historyRange === rg.id ? 'true' : 'false',
					'click': function() {
						ctx.state.historyRange = rg.id;
						histRanges.forEach(function(x) {
							var b = document.getElementById('sm-hist-btn-' + x.id);
							if (b) b.setAttribute('aria-pressed', ctx.state.historyRange === x.id ? 'true' : 'false');
						});
						fetchHistory(true);
					}
				}, rg.lbl);
			});

			var histMetaTxt = ctx.state.historyData
				? utils.fmtBytes((Number(ctx.state.historyData.total_rx_bytes) || 0) + (Number(ctx.state.historyData.total_tx_bytes) || 0))
				: '—';
			var historyPanel = E('div', { 'class': 'obs-panel' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
						E('span', { 'class': 'label obs-label' }, 'История трафика'),
						E('span', { 'id': 'sm-dash-history-meta', 'class': 'obs-pill dim' }, histMetaTxt)
					]),
					E('div', { 'class': 'right' }, histRangeBtns)
				]),
				E('div', { 'id': 'sm-dash-history-body' }, widgets.buildHistoryPanelBody(fetchHistory))
			]);

			if (secById.history.visible && !secById.history.collapsed && !ctx.state.historyData && !ctx.state.historyLoading)
				setTimeout(function() { fetchHistory(true); }, 0);

			setTimeout(function() {
				redrawDashboardCanvases();
				ctx.syncChartAnimLoop();
			}, 0);

			var isEditMode = !!ctx.state.dashEditMode;
			var editModeBtn = E('button', {
				'id': 'sm-dash-edit-btn',
				'type': 'button',
				'class': 'obs-chip' + (isEditMode ? ' obs-dash-edit-active' : ''),
				'aria-pressed': isEditMode ? 'true' : 'false',
				'title': isEditMode
					? 'Завершить настройку макета'
					: 'Перетаскивать блоки и менять их ширину/высоту мышью (как окна в Windows)',
				'click': function() {
					ctx.state.dashEditMode = !ctx.state.dashEditMode;
					ctx.renderTab();
					ctx.redrawActiveCanvasesAfterLayout();
				}
			}, isEditMode ? '✓ Готово' : 'Изменить макет');

			var resetSizesBtn = isEditMode ? E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'title': 'Вернуть стандартную ширину и авто-высоту для всех секций',
				'click': function() {
					if (presets.resetAllSectionSizes) presets.resetAllSectionSizes();
				}
			}, 'Сбросить размеры') : null;

			var editHintEl = isEditMode ? E('span', {
				'class': 'obs-dash-edit-hint'
			}, 'Перетаскивайте за ⋮⋮ и тяните края / правый нижний угол (двойной клик — сброс)') : null;

			var dashToolbar = E('div', {
				'id': 'sm-dash-toolbar',
				'class': 'obs-dash-toolbar-row' + (isEditMode ? ' is-edit-mode' : '')
			}, [
				E('div', { 'class': 'obs-dash-toolbar-left' }, utils.notNull([editHintEl])),
				E('div', { 'class': 'obs-dash-toolbar-right' }, utils.notNull([
					resetSizesBtn,
					(!networkOverview || isEditMode) ? editModeBtn : null,
					presets.buildPresetPopoverControl(networkOverview, networkOverview && !isEditMode ? editModeBtn : null)
				]))
			]);

			var statusHead = E('div', { 'class': 'obs-panel-head' }, [
				ui_kit.makeHeading(2, 'Состояние сети', { 'class': 'label obs-label' })
			]);
			var statusPanel = E('div', { 'class': 'obs-panel obs-network-panel' }, [
				statusHead,
				E('dl', { 'id': 'obs-network-status', 'class': 'obs-network-status' }, widgets.buildNetworkStatus(snap))
			]);

			var uplinkTable = E('div', { 'class': 'obs-panel obs-network-panel' }, [
				E('div', { 'class': 'obs-panel-head' }, ui_kit.makeHeading(2, 'Аплинки и VPN', {
					'class': 'label obs-label', 'id': 'obs-network-uplinks-title'
				})),
				E('div', { 'id': 'obs-network-uplink-body' }, widgets.buildDashboardUplinkTable(snap))
			]);

			var sectionNodes = {
				status: statusPanel,
				uplinkTable: uplinkTable,
				kpi: kpiBlock,
				uplinks: uplinkHealthPanel,
				dataplane: dataplanePanel,
				charts: primaryTrafficPanel,
				alerts: alertsPanel,
				bottom: bottomPairEl,
				triage: triagePanel,
				incidents: incidentsPanel,
				ifaces: ifaceTable,
				history: historyPanel
			};

			// Build unified 12-column grid with Windows-like drag-and-drop reordering & edge/corner resizing
			var unifiedGrid = E('div', {
				'id': 'sm-dash-lower-grid',
				'class': 'sm-dash-grid' + (isEditMode ? ' is-edit-mode' : '')
			});

			function createResizeHud(text, clientX, clientY) {
				var hud = E('div', { 'class': 'obs-resize-hud obs-mono' }, text);
				hud.style.left = Math.min((window.innerWidth || 1024) - 180, Math.max(8, clientX + 14)) + 'px';
				hud.style.top = Math.min((window.innerHeight || 768) - 44, Math.max(8, clientY - 34)) + 'px';
				(ctx.root || document.body).appendChild(hud);
				return hud;
			}

			function moveResizeHud(hud, text, clientX, clientY) {
				if (!hud) return;
				hud.textContent = text;
				hud.style.left = Math.min((window.innerWidth || 1024) - 190, Math.max(8, clientX + 14)) + 'px';
				hud.style.top = Math.min((window.innerHeight || 768) - 44, Math.max(8, clientY - 34)) + 'px';
			}

			function syncSectionDomSizeBadge(secEl, cols, heightPx) {
				if (!secEl) return;
				var badge = secEl.querySelector('.obs-dash-size-pill');
				if (badge) {
					badge.textContent = cols + '/12' + (heightPx ? (' · ' + heightPx + 'px') : '');
				}
			}

			function bindSectionResizeHandle(handleEl, secEl, sec, axis) {
				handleEl.addEventListener('dblclick', function(ev) {
					ev.preventDefault();
					ev.stopPropagation();
					var lim = presets.getSectionConstraints ? presets.getSectionConstraints(sec.id) : { defCols: 12 };
					if (axis === 'e') {
						presets.setSectionSize(sec.id, lim.defCols || 12, undefined, true);
					} else {
						presets.setSectionSize(sec.id, undefined, null, true);
					}
				});

				handleEl.addEventListener('pointerdown', function(ev) {
					if (ev.button !== 0 && ev.pointerType === 'mouse') return;
					ev.preventDefault();
					ev.stopPropagation();
					var gridRect = unifiedGrid.getBoundingClientRect();
					var startRect = secEl.getBoundingClientRect();
					var gridW = Math.max(240, gridRect.width || 960);
					var startX = ev.clientX;
					var startY = ev.clientY;
					var lim = presets.getSectionConstraints ? presets.getSectionConstraints(sec.id) : { minCols: 4, defCols: 12, minH: 160, maxH: 860 };
					var startCols = presets.normalizeSectionCols ? presets.normalizeSectionCols(sec.id, sec.cols, sec.span) : (sec.cols || 12);
					var startH = Math.round(startRect.height || lim.minH || 240);
					var curCols = startCols;
					var curH = sec.height || null;
					var resizeHeightActive = (axis === 's' || axis === 'se');
					var resizeWidthActive = (axis === 'e' || axis === 'se');
					var drawRaf = 0;

					secEl.classList.add('is-resizing');
					unifiedGrid.classList.add('is-grid-resizing');
					if (document.body) document.body.style.userSelect = 'none';

					var hudText = curCols + '/12 (' + Math.round((curCols / 12) * 100) + '%)' + (curH ? (' · ' + curH + 'px') : ' · Авто');
					var hud = createResizeHud(hudText, startX, startY);

					function onMove(mv) {
						var dx = mv.clientX - startX;
						var dy = mv.clientY - startY;
						var changed = false;
						if (resizeWidthActive) {
							var colDelta = Math.round((dx / gridW) * 12);
							var nextCols = Math.max(lim.minCols, Math.min(12, startCols + colDelta));
							if (nextCols !== curCols) {
								curCols = nextCols;
								secEl.style.setProperty('--dash-cols', String(curCols));
								secEl.setAttribute('data-cols', String(curCols));
								secEl.classList.remove('span-narrow', 'span-half', 'span-wide', 'span-full');
								secEl.classList.add('span-' + (presets.colsToSpan ? presets.colsToSpan(curCols) : 'full'));
								changed = true;
							}
						}
						if (resizeHeightActive) {
							var rawH = startH + dy;
							var nextH = Math.max(lim.minH, Math.min(lim.maxH, Math.round(rawH / 16) * 16));
							if (nextH !== curH) {
								curH = nextH;
								secEl.classList.add('has-custom-height');
								secEl.style.setProperty('--dash-h', curH + 'px');
								changed = true;
							}
						}
						syncSectionDomSizeBadge(secEl, curCols, curH);
						moveResizeHud(
							hud,
							curCols + '/12 (' + Math.round((curCols / 12) * 100) + '%)' + (curH ? (' · ' + curH + 'px') : ' · Авто'),
							mv.clientX,
							mv.clientY
						);
						if (changed && !drawRaf && (sec.id === 'charts' || sec.id === 'history')) {
							drawRaf = requestAnimationFrame(function() {
								drawRaf = 0;
								redrawDashboardCanvases();
							});
						}
					}

					function onUp() {
						window.removeEventListener('pointermove', onMove, true);
						window.removeEventListener('pointerup', onUp, true);
						window.removeEventListener('pointercancel', onUp, true);
						secEl.classList.remove('is-resizing');
						unifiedGrid.classList.remove('is-grid-resizing');
						if (document.body) document.body.style.userSelect = '';
						if (hud && hud.parentNode) hud.parentNode.removeChild(hud);
						if (drawRaf) { cancelAnimationFrame(drawRaf); drawRaf = 0; }
						presets.setSectionSize(sec.id, curCols, resizeHeightActive ? curH : undefined, false);
						// Sync alerts width button text if resized via handle
						if (sec.id === 'alerts' && alertsSpanBtn && presets.formatColsPct) {
							alertsSpanBtn.textContent = presets.formatColsPct(curCols);
							alertsSpanBtn.setAttribute('aria-pressed', curCols !== 4 ? 'true' : 'false');
						}
						redrawDashboardCanvases();
					}

					window.addEventListener('pointermove', onMove, true);
					window.addEventListener('pointerup', onUp, true);
					window.addEventListener('pointercancel', onUp, true);
				});
			}

			function bindSectionDragHandle(triggerEl, secEl, sec) {
				if (!triggerEl) return;
				triggerEl.addEventListener('pointerdown', function(ev) {
					if (ev.button !== 0 && ev.pointerType === 'mouse') return;
					if (ev.target && ev.target.closest && ev.target.closest('button:not(.obs-dash-drag-grip), a, input, select, label, .obs-resize-handle')) {
						return;
					}
					var startX = ev.clientX;
					var startY = ev.clientY;
					var started = false;
					var ghost = null;
					var offsetX = 16;
					var offsetY = 16;

					function beginDrag(mv) {
						started = true;
						var rect = secEl.getBoundingClientRect();
						offsetX = Math.max(12, Math.min(180, mv.clientX - rect.left));
						offsetY = Math.max(10, Math.min(36, mv.clientY - rect.top));
						ghost = E('div', { 'class': 'obs-dash-drag-ghost' }, [
							E('span', { 'class': 'obs-mono', 'style': 'color:var(--obs-accent);font-weight:700;' }, '⋮⋮'),
							E('span', { 'style': 'font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' }, sec.label || sec.id),
							E('span', { 'class': 'obs-pill info obs-mono' }, (sec.cols || 12) + '/12')
						]);
						ghost.style.left = Math.round(mv.clientX - offsetX) + 'px';
						ghost.style.top = Math.round(mv.clientY - offsetY) + 'px';
						(ctx.root || document.body).appendChild(ghost);
						secEl.classList.add('is-drag-source');
						unifiedGrid.classList.add('is-grid-dragging');
						if (document.body) document.body.style.userSelect = 'none';
					}

					function onMove(mv) {
						if (!started) {
							if (Math.hypot(mv.clientX - startX, mv.clientY - startY) < 5) return;
							beginDrag(mv);
						}
						mv.preventDefault();
						if (ghost) {
							ghost.style.left = Math.round(mv.clientX - offsetX) + 'px';
							ghost.style.top = Math.round(mv.clientY - offsetY) + 'px';
						}
						// Find target sibling card under pointer and move placeholder live in grid
						var siblings = unifiedGrid.children;
						var hitEl = null;
						var insertAfter = false;
						for (var i = 0; i < siblings.length; i++) {
							var el = siblings[i];
							if (el === secEl) continue;
							var sid = el.getAttribute('data-sec-id');
							if (!sid || sid === 'extra-charts') continue;
							var r = el.getBoundingClientRect();
							if (mv.clientX >= r.left && mv.clientX <= r.right && mv.clientY >= r.top && mv.clientY <= r.bottom) {
								hitEl = el;
								// Same-row horizontal check vs vertical check
								var relX = (mv.clientX - r.left) / Math.max(1, r.width);
								var relY = (mv.clientY - r.top) / Math.max(1, r.height);
								insertAfter = (r.width < unifiedGrid.clientWidth * 0.72) ? (relX > 0.5) : (relY > 0.5);
								break;
							}
						}
						if (hitEl) {
							if (insertAfter) {
								if (hitEl.nextSibling !== secEl)
									unifiedGrid.insertBefore(secEl, hitEl.nextSibling);
							} else {
								if (hitEl !== secEl.nextSibling)
									unifiedGrid.insertBefore(secEl, hitEl);
							}
						}
					}

					function onUp() {
						window.removeEventListener('pointermove', onMove, true);
						window.removeEventListener('pointerup', onUp, true);
						window.removeEventListener('pointercancel', onUp, true);
						if (!started) return;
						secEl.classList.remove('is-drag-source');
						unifiedGrid.classList.remove('is-grid-dragging');
						if (document.body) document.body.style.userSelect = '';
						if (ghost && ghost.parentNode) ghost.parentNode.removeChild(ghost);
						// Persist new order from DOM while preserving hidden sections cleanly
						var visibleOrder = [];
						for (var i = 0; i < unifiedGrid.children.length; i++) {
							var sid = unifiedGrid.children[i].getAttribute('data-sec-id');
							if (sid && sid !== 'extra-charts') visibleOrder.push(sid);
						}
						if (visibleOrder.length > 1) {
							var secMap = {};
							lay.sections.forEach(function(s) { secMap[s.id] = s; });
							var nextSections = [];
							var used = {};
							visibleOrder.forEach(function(id) {
								if (secMap[id] && !used[id]) {
									used[id] = true;
									nextSections.push(secMap[id]);
								}
							});
							lay.sections.forEach(function(s) {
								if (s && !used[s.id]) nextSections.push(s);
							});
							lay.sections = nextSections;
							lay.preset = null;
							ctx.state.dashPreset = null;
							presets.persistDashLayout();
							// Keep extra-charts right after charts if present
							var extraEl = unifiedGrid.querySelector('[data-sec-id="extra-charts"]');
							var chartsEl = unifiedGrid.querySelector('[data-sec-id="charts"]');
							if (extraEl && chartsEl && chartsEl.nextSibling !== extraEl) {
								unifiedGrid.insertBefore(extraEl, chartsEl.nextSibling);
							}
							redrawDashboardCanvases();
						}
					}

					window.addEventListener('pointermove', onMove, true);
					window.addEventListener('pointerup', onUp, true);
					window.addEventListener('pointercancel', onUp, true);
				});
			}

			lay.sections.forEach(function(sec) {
				if (!sec || !sec.visible) return;
				var inner = sectionNodes[sec.id];
				if (!inner) return;
				var cols = presets.normalizeSectionCols ? presets.normalizeSectionCols(sec.id, sec.cols, sec.span) : (sec.cols || 12);
				var heightPx = (!sec.collapsed && presets.normalizeSectionHeight) ? presets.normalizeSectionHeight(sec.id, sec.height) : null;
				var sp = presets.colsToSpan ? presets.colsToSpan(cols) : (sec.span || 'full');

				var nodeEl;
				if (sec.collapsed) {
					var collapsedBadges = (sec.id === 'triage')
						? widgets.buildTriageSummaryBadges(snap)
						: ((sec.id === 'incidents') ? widgets.buildIncidentsSummaryBadges(snap)
							: ((sec.id === 'dataplane') ? widgets.buildDataPlaneSummaryBadges(snap) : []));
					var collapsedBadgesWrap = (sec.id === 'dataplane')
						? E('span', { 'id': 'sm-dash-dataplane-badges', 'style': 'display:inline-flex;gap:4px;flex-wrap:wrap;align-items:center;' }, collapsedBadges)
						: null;
					nodeEl = E('div', { 'class': 'obs-panel' }, [
						E('div', { 'class': 'obs-panel-head' }, [
							E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;' },
								[E('span', { 'class': 'label obs-label' }, sec.label + ' (свёрнуто)')]
									.concat(collapsedBadgesWrap ? [collapsedBadgesWrap] : collapsedBadges)),
							E('div', { 'class': 'right' }, utils.notNull([
								(sec.id === 'triage') ? E('button', {
									'type': 'button',
									'class': 'obs-chip',
									'aria-pressed': 'true',
									'click': function() { triggerOutageTriage(); }
								}, 'Проверить L1 → L7') : null,
								E('button', {
									'type': 'button',
									'class': 'obs-chip',
									'click': function() {
										sec.collapsed = false;
										presets.persistDashLayout();
										ctx.renderTab();
										ctx.redrawActiveCanvasesAfterLayout();
									}
								}, E('span', { 'class': 'obs-inline-icon' }, [icons.svg('expand'), 'Развернуть']))
							]))
						])
					]);
				} else {
					nodeEl = inner;
				}

				var secCls = 'sm-dash-sec span-' + sp + (heightPx ? ' has-custom-height' : '') + (sec.collapsed ? ' is-collapsed' : '');
				var secEl = E('div', {
					'class': secCls,
					'data-sec-id': sec.id,
					'data-cols': String(cols),
					'style': '--dash-cols:' + cols + ';' + (heightPx ? ('--dash-h:' + heightPx + 'px;') : '')
				}, [nodeEl]);

				// Inject drag grip & optional Edit Mode controls cleanly into card header (or top chrome bar for headerless sections)
				var dragGripBtn = networkOverview && !isEditMode ? null : E('button', {
					'type': 'button',
					'class': 'obs-dash-drag-grip obs-mono',
					'title': 'Перетащите, чтобы изменить порядок блока «' + sec.label + '»',
					'aria-label': 'Перетащить блок ' + sec.label
				}, '⋮⋮');

				var collapseQuickBtn = (!sec.collapsed && isEditMode) ? E('button', {
					'type': 'button',
					'class': 'obs-chip obs-dash-mini-ctrl',
					'title': 'Свернуть блок',
					'click': function(ev) {
						ev.stopPropagation();
						sec.collapsed = true;
						presets.persistDashLayout();
						ctx.renderTab();
						ctx.redrawActiveCanvasesAfterLayout();
					}
				}, '▾') : null;

				var sizePill = isEditMode ? E('span', {
					'class': 'obs-pill dim obs-mono obs-dash-size-pill',
					'title': 'Ширина (колонок из 12)' + (heightPx ? (' и высота ' + heightPx + 'px') : ' · авто-высота')
				}, cols + '/12' + (heightPx ? (' · ' + heightPx + 'px') : '')) : null;

				var directPanelHead = (nodeEl.classList && nodeEl.classList.contains('obs-panel'))
					? nodeEl.querySelector(':scope > .obs-panel-head')
					: null;

				if (directPanelHead) {
					var leadWrap = E('span', { 'class': 'obs-dash-head-grip-wrap' }, utils.notNull([dragGripBtn, sizePill]));
					if (dragGripBtn || sizePill) directPanelHead.insertBefore(leadWrap, directPanelHead.firstChild);
					if (collapseQuickBtn) {
						var rightBox = directPanelHead.querySelector(':scope > .right');
						if (rightBox) rightBox.appendChild(collapseQuickBtn);
						else directPanelHead.appendChild(E('div', { 'class': 'right' }, [collapseQuickBtn]));
					}
					bindSectionDragHandle(isEditMode ? directPanelHead : dragGripBtn, secEl, sec);
				} else {
					var floatBar = E('div', { 'class': 'obs-dash-float-bar' + (isEditMode ? ' is-visible' : '') }, utils.notNull([
						dragGripBtn,
						E('span', { 'class': 'obs-label', 'style': 'font-size:var(--obs-text-2xs);' }, sec.label),
						sizePill,
						collapseQuickBtn
					]));
					secEl.insertBefore(floatBar, secEl.firstChild);
					bindSectionDragHandle(isEditMode ? floatBar : dragGripBtn, secEl, sec);
				}

				// Windows-like Edge & Corner Resize Handles
				if (!sec.collapsed) {
					var handleE = E('div', {
						'class': 'obs-resize-handle obs-resize-e',
						'title': 'Тяните за край для изменения ширины (двойной клик — сброс ширины)'
					});
					var handleS = E('div', {
						'class': 'obs-resize-handle obs-resize-s',
						'title': 'Тяните за нижний край для изменения высоты (двойной клик — Авто)'
					});
					var handleSE = E('div', {
						'class': 'obs-resize-handle obs-resize-se',
						'title': 'Тяните за угол для изменения ширины и высоты (двойной клик — Авто)'
					});
					bindSectionResizeHandle(handleE, secEl, sec, 'e');
					bindSectionResizeHandle(handleS, secEl, sec, 's');
					bindSectionResizeHandle(handleSE, secEl, sec, 'se');
					secEl.appendChild(handleE);
					secEl.appendChild(handleS);
					secEl.appendChild(handleSE);
				}

				unifiedGrid.appendChild(secEl);

				if (sec.id === 'charts' && !sec.collapsed && extraCharts.length > 0) {
					unifiedGrid.appendChild(E('div', {
						'class': 'sm-dash-sec span-full',
						'data-sec-id': 'extra-charts',
						'data-cols': '12',
						'style': '--dash-cols:12;'
					}, [extraChartsPanel]));
				}
			});

			var controlsInStatus = networkOverview && !isEditMode && secById.status.visible && !secById.status.collapsed;
			if (controlsInStatus) statusHead.appendChild(E('div', { 'class': 'right obs-network-view' }, dashToolbar));
			var rootChildren = controlsInStatus ? [unifiedGrid] : [dashToolbar, unifiedGrid];

			var rootCls = 'sm-dash-root' + (lay.modernStyle ? ' sm-dash-modern' : '');
			if (networkOverview) rootCls += ' obs-network-overview';
			return E('div', { 'id': 'sm-dash-root', 'class': rootCls.trim() }, rootChildren);
		}

		function fetchHistory(force) {
			var now = Date.now();
			if (!force && ctx.state.historyLoading) return;
			if (!force && ctx.state.lastHistoryFetchMs && (now - ctx.state.lastHistoryFetchMs) < 15000) return;
			ctx.state.historyLoading = true;
			var range = ctx.state.historyRange || '24h';
			api.callGetHistory(range).then(function(res) {
				ctx.state.historyLoading = false;
				if (!ctx.root.isConnected) return;
				if (res && res.ok !== false) {
					ctx.state.historyData = res;
					ctx.state.obsHistoryCache[range] = { data: res, tsMs: Date.now() };
					ctx.state.historyError = null;
					ctx.state.lastHistoryFetchMs = Date.now();
				} else {
					ctx.state.historyError = (res && res.message) || 'Не удалось загрузить историю';
				}
				if (ctx.state.activeTab === 'dashboard') {
					updateHistoryPanelInPlace();
					if (getObsRange() === range) {
						redrawDashboardCanvases();
					}
				}
			}).catch(function(err) {
				ctx.state.historyLoading = false;
				if (!ctx.root.isConnected) return;
				ctx.state.historyError = err ? err.message : 'Ошибка getHistory';
				if (ctx.state.activeTab === 'dashboard')
					updateHistoryPanelInPlace();
			});
		}

		return {
			buildKpiStrip: widgets.buildKpiStrip,
			patchKpiStripInPlace: widgets.patchKpiStripInPlace,
			resolveChartIface: resolveChartIface,
			buildChartIfaceOptions: buildChartIfaceOptions,
			formatChartLiveStats: formatChartLiveStats,
			addNewChart: addNewChart,
			buildChartCard: buildChartCard,
			getVisibleIfaceCols: widgets.getVisibleIfaceCols,
			defaultIfaceSortDir: widgets.defaultIfaceSortDir,
			buildDashboardIfaceColgroup: widgets.buildDashboardIfaceColgroup,
			getIfaceTableMinWidth: widgets.getIfaceTableMinWidth,
			buildDashboardIfaceThead: widgets.buildDashboardIfaceThead,
			refreshDashboardIfacesTable: refreshDashboardIfacesTable,
			buildDashboardIfaceRows: widgets.buildDashboardIfaceRows,
			patchDashboardIfaceRows: widgets.patchDashboardIfaceRows,
			buildDashPerfPanel: widgets.buildDashPerfPanel,
			buildDashboardUplinkHealthBody: widgets.buildDashboardUplinkHealthBody,
			buildKernelNetStrip: widgets.buildKernelNetStrip,
			buildDashboardTriageBody: widgets.buildDashboardTriageBody,
			buildTriageSummaryBadges: widgets.buildTriageSummaryBadges,
			buildIncidentsSummaryBadges: widgets.buildIncidentsSummaryBadges,
			syncTriageHeaderBadges: syncTriageHeaderBadges,
			triggerOutageTriage: triggerOutageTriage,
			fetchIncidents: fetchIncidents,
			buildDashboardIncidentsBody: widgets.buildDashboardIncidentsBody,
			buildDashboardAlertsList: widgets.buildDashboardAlertsList,
			updateAlertsPanelInPlace: updateAlertsPanelInPlace,
			buildDashboardClientsList: widgets.buildDashboardClientsList,
			buildHistoryPanelBody: widgets.buildHistoryPanelBody,
			updateHistoryPanelInPlace: updateHistoryPanelInPlace,
			buildDashboardSvcsList: widgets.buildDashboardSvcsList,
			updateDashboardChartsInPlace: updateDashboardChartsInPlace,
			redrawDashboardCanvases: redrawDashboardCanvases,
			updateDashboardIfacesSummaryAndBody: updateDashboardIfacesSummaryAndBody,
			updateDashboardFastInPlace: updateDashboardFastInPlace,
			updateDashboardInPlace: updateDashboardInPlace,
			defaultDashSections: presets.defaultDashSections,
			defaultDashLayout: presets.defaultDashLayout,
			ensureDashLayout: presets.ensureDashLayout,
			persistDashLayout: presets.persistDashLayout,
			applyDashPreset: presets.applyDashPreset,
			moveDashSection: presets.moveDashSection,
			applyPollIntervalMs: applyPollIntervalMs,
			buildDashCustomizer: presets.buildPresetPopoverControl,
			buildDashboardTab: buildDashboardTab,
			fetchHistory: fetchHistory
		};
	}
});
