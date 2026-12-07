'use strict';
'require view';
'require rpc';
'require ui';
'require observatory.api as api';
'require observatory.utils as utils';
'require observatory.styles as styles';
'require observatory.store as store';
'require observatory.charts as charts';
'require observatory.context_bar as context_bar';
'require observatory.drawer as drawer';
'require observatory.tab_dashboard as tab_dashboard';
'require observatory.tab_topology as tab_topology';
'require observatory.tab_clients as tab_clients';
'require observatory.tab_connections as tab_connections';
'require observatory.tab_dns as tab_dns';
'require observatory.tab_firewall as tab_firewall';
'require observatory.tab_limits as tab_limits';
'require observatory.tab_proxy as tab_proxy';
'require observatory.tab_vpn as tab_vpn';
'require observatory.tab_settings as tab_settings';
'require observatory.icons as icons';

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	load: function() {
		// Return quickly so the page opens immediately on the first click;
		// snapshot data is loaded cleanly asynchronously inside render().
		return api.callGetStatus().then(function(st) {
			return { status: st || null, error: null };
		}).catch(function(err) {
			return { status: null, error: err ? err.message : 'ubus unreachable' };
		});
	},

	render: function(initData) {
styles.injectStyles();
if (initData && initData.status && initData.status.daemon_port && api.setDaemonPort) {
			api.setDaemonPort(initData.status.daemon_port);
		}

var defaultCharts = function() {
			return [
				utils.normalizeChartCfg({ id: 'c_wan', metric: 'traffic', iface: 'WAN_SUM', historyLen: 60, series: 'both', style: 'smooth_area', smoothEma: '0', scaleMode: 'linear', scaleMaxBps: 0, cfgOpen: false }),
				utils.normalizeChartCfg({ id: 'c_all', metric: 'traffic', iface: 'ALL_SUM', historyLen: 60, series: 'both', style: 'smooth_area', smoothEma: '0', scaleMode: 'linear', scaleMaxBps: 0, cfgOpen: false })
			];
		};

var savedCharts = null;

try {
			var rawC = window.localStorage ? window.localStorage.getItem('sm_dash_charts_v1') : null;
			if (rawC) {
				var parsedC = JSON.parse(rawC);
				if (Array.isArray(parsedC) && parsedC.length > 0)
					savedCharts = parsedC.map(utils.normalizeChartCfg);
			}
		} catch (e) {}

var savedCols = 2;

var savedChartTall = false;

var savedTopoTall = false;

var savedLimitUnit = 'kbps';

var savedIfaceCols = utils.defaultIfaceVisibleCols();

var savedIfaceSortBy = 'speed';

var savedIfaceSortDir = -1;

var savedChartSmooth = true;

var savedDashSvcMode = 'bps';

var savedDnsShowSummary = true;

var savedSankeyScale = 'sqrt';

var savedDrawerWidth = 480;

try {
			var rawCols = window.localStorage ? window.localStorage.getItem('sm_dash_cols_v1') : null;
			if (rawCols === '1' || rawCols === '2') savedCols = Number(rawCols);
			savedChartTall = !!(window.localStorage && window.localStorage.getItem('sm_dash_tall_v1') === '1');
			savedTopoTall = !!(window.localStorage && window.localStorage.getItem('sm_topo_tall_v1') === '1');
			var rawUnit = window.localStorage ? window.localStorage.getItem('sm_limit_unit_v1') : null;
			if (rawUnit && utils.SPEED_UNITS[rawUnit]) savedLimitUnit = rawUnit;

			var rawIfCols = window.localStorage ? window.localStorage.getItem('sm_iface_cols_v1') : null;
			if (rawIfCols) {
				var parsedIfCols = JSON.parse(rawIfCols);
				if (Array.isArray(parsedIfCols)) {
					var mArr = {};
					utils.IFACE_COLS.forEach(function(col) { mArr[col.id] = parsedIfCols.indexOf(col.id) >= 0; });
					mArr.iface = true;
					savedIfaceCols = mArr;
				} else if (parsedIfCols && typeof parsedIfCols === 'object') {
					var mObj = utils.defaultIfaceVisibleCols();
					utils.IFACE_COLS.forEach(function(col) {
						if (Object.prototype.hasOwnProperty.call(parsedIfCols, col.id))
							mObj[col.id] = !!parsedIfCols[col.id];
					});
					mObj.iface = true;
					savedIfaceCols = mObj;
				}
			}

			var rawIfSort = window.localStorage ? window.localStorage.getItem('sm_iface_sort_v1') : null;
			if (rawIfSort) {
				var parsedSort = JSON.parse(rawIfSort);
				if (parsedSort && typeof parsedSort === 'object') {
					if (utils.IFACE_COLS.some(function(col) { return col.id === parsedSort.by; }))
						savedIfaceSortBy = parsedSort.by;
					if (parsedSort.dir === 1 || parsedSort.dir === -1)
						savedIfaceSortDir = parsedSort.dir;
				}
			}

			var rawSmooth = window.localStorage ? window.localStorage.getItem('sm_dash_smooth_v1') : null;
			if (rawSmooth === '0') savedChartSmooth = false;

			var rawSvcMode = window.localStorage ? window.localStorage.getItem('sm_dash_svc_mode_v1') : null;
			if (rawSvcMode === 'bps' || rawSvcMode === 'bytes' || rawSvcMode === 'flows')
				savedDashSvcMode = rawSvcMode;

			var rawDnsSum = window.localStorage ? window.localStorage.getItem('sm_dns_summary_v1') : null;
			if (rawDnsSum === '0') savedDnsShowSummary = false;

			var rawSankeyScale = window.localStorage ? window.localStorage.getItem('sm_sankey_scale_v1') : null;
			if (rawSankeyScale === 'linear' || rawSankeyScale === 'sqrt')
				savedSankeyScale = rawSankeyScale;

			var rawDrawerW = window.localStorage ? Number(window.localStorage.getItem('sm_drawer_width')) : 0;
			if (isFinite(rawDrawerW) && rawDrawerW >= 360 && rawDrawerW <= 960)
				savedDrawerWidth = Math.round(rawDrawerW);
		} catch (e) {}

var VALID_POLL_MS = [250, 500, 1000, 2000, 3000, 5000, 10000];

var VALID_TOPO_FLOW_REFRESH_MS = [3000, 5000, 10000];

var savedTopoFlowRefreshMs = 3000;

var savedUiTheme = styles.DEFAULT_THEME_ID || 'calm-slate';
var savedUiDensity = 'normal';
var savedUiFont = 'inter';
var savedUiFontSize = 'md';
var savedObsFullscreen = true;
var savedObsAnim = true;
var savedShowTicker = true;
var savedShowAlerts = true;
var savedNotifyAutoDismiss = true;
var savedObsRange = 'live';
var savedTopoLayout = 'hier';

try {
			var rawTopoRefresh = window.localStorage ? Number(window.localStorage.getItem('sm_topo_flow_refresh_ms_v1')) : 0;
			if (VALID_TOPO_FLOW_REFRESH_MS.indexOf(rawTopoRefresh) >= 0)
				savedTopoFlowRefreshMs = rawTopoRefresh;
			var rawTheme = window.localStorage ? (window.localStorage.getItem('sm_theme_v1') || window.localStorage.getItem('sm_ui_theme_v1')) : null;
			if (rawTheme)
				savedUiTheme = styles.normalizeThemeId ? styles.normalizeThemeId(rawTheme) : rawTheme;
			var rawDensity = window.localStorage ? window.localStorage.getItem('sm_ui_density_v1') : null;
			if (rawDensity)
				savedUiDensity = styles.normalizeDensityId ? styles.normalizeDensityId(rawDensity) : rawDensity;
			var rawFont = window.localStorage ? window.localStorage.getItem('sm_ui_font_v1') : null;
			if (rawFont)
				savedUiFont = styles.normalizeFontId ? styles.normalizeFontId(rawFont) : rawFont;
			var rawFontSize = window.localStorage ? window.localStorage.getItem('sm_ui_font_size_v1') : null;
			if (rawFontSize)
				savedUiFontSize = styles.normalizeFontSizeId ? styles.normalizeFontSizeId(rawFontSize) : rawFontSize;
			var rawFs = window.localStorage ? window.localStorage.getItem('obs_fullscreen_v1') : null;
			if (rawFs === '0') savedObsFullscreen = false;
			var rawAnim = window.localStorage ? window.localStorage.getItem('obs_anim_v1') : null;
			if (rawAnim === '0') savedObsAnim = false;
			var rawShowTicker = window.localStorage ? window.localStorage.getItem('sm_show_ticker_v1') : null;
			if (rawShowTicker === '0') savedShowTicker = false;
			var rawShowAlerts = window.localStorage ? window.localStorage.getItem('sm_show_alerts_v1') : null;
			if (rawShowAlerts === '0') savedShowAlerts = false;
			var rawNotifyAuto = window.localStorage ? window.localStorage.getItem('sm_notify_auto_v1') : null;
			if (rawNotifyAuto === '0') savedNotifyAutoDismiss = false;
			var rawRange = window.localStorage ? window.localStorage.getItem('obs_range_v1') : null;
			if (rawRange === 'live' || rawRange === '1h' || rawRange === '24h' || rawRange === '7d')
				savedObsRange = rawRange;
			var rawLayout = window.localStorage ? window.localStorage.getItem('obs_topo_layout_v1') : null;
			if (rawLayout === 'hier' || rawLayout === 'radial' || rawLayout === 'flows')
				savedTopoLayout = rawLayout;
		} catch (e) {}

styles.applyTheme(savedUiTheme);
if (styles.applyDensity) styles.applyDensity(savedUiDensity);
if (styles.applyFont) styles.applyFont(savedUiFont);
if (styles.applyFontSize) styles.applyFontSize(savedUiFontSize);
if (styles.applyAnim) styles.applyAnim(savedObsAnim);
if (styles.setNotifyAutoDismiss) styles.setNotifyAutoDismiss(savedNotifyAutoDismiss);

var initPollMs = (initData && initData.status && initData.status.poll_ms) ? (Number(initData.status.poll_ms) || 2000) : 2000;

var savedPollMs = initPollMs;

try {
			var rawPoll = window.localStorage ? Number(window.localStorage.getItem('sm_poll_ms_v1')) : 0;
			if (VALID_POLL_MS.indexOf(rawPoll) >= 0)
				savedPollMs = rawPoll;
		} catch (e) {}

var smStore = store.createStore({
			snapshot: null,
			config: null,
			routerStatus: (initData && initData.status) ? initData.status : null,
			limitsData: null,
			alertsData: { alerts: [], unacked: 0, schema_version: 2 },
			shortcutsModalOpen: false,
			lastError: initData && initData.error ? initData.error : null,
			lastUpdatedMs: 0,
			activeTab: 'dashboard', // dashboard | topology | clients | connections | proxy | vpn | dns | firewall | settings
			topoMode: (savedTopoLayout === 'flows' ? 'graph' : 'map'), // map | graph | sankey
			topoLayout: savedTopoLayout, // hier | radial | flows
			graphGrouping: 'domain', // domain | ip | service
			topoShowInactive: false,
			topoShowDomains: false,
			topoShowMgmt: false,
			showUnderlayFlows: false,
			topoAnimMode: 'static', // static | pulse
			topoShowInspector: true,
			topoTall: savedTopoTall,
			topoExpanded: false,
			topoEdgeMetric: 'speed', // 'speed' | 'health'
			topoShowIdlePorts: false,
			topoClientLimit: 24,
			topoMobileFiltersOpen: false,
			selectedNodeId: null,
			triageData: null,
			triageLoading: false,
			triageError: null,
			incidentsData: null,
			incidentsLoading: false,
			incidentsOnlyErr: false,
			lastIncidentsFetchMs: 0,
			dashCustomizerOpen: false,
			prevNonFastPollMs: 2000,
			dashLayout: null,
			sankeyMetric: 'speed', // speed | bytes
			sankeyGrouping: '4col', // 4col | uplink | service
			sankeyScale: savedSankeyScale, // 'sqrt' | 'linear'
			sankeyShowIdle: false,
			sankeySelectedKey: null,
			topoFlowRefreshMs: savedTopoFlowRefreshMs,
			topoManualPaused: false,
			topoHoverPaused: false,
			topoNeedsRefreshOnResume: false,
			ssMode: 'conntrack', // conntrack | sockets | by_domain | by_client
			connShowMgmt: false,
			connShowUnderlay: false,
			connOnlyDoh: false,
			connOnlyDns53: false,
			connLimit: 200,
			connHoverPaused: false,
			connManualPaused: false,
			connNeedsRefreshOnResume: false,
			connExpanded: {},
			connSockState: 'ALL', // ALL | LISTEN | ESTAB
			connBySort: { col: 'bps', dir: 'desc' },
			dnsFilter: 'all', // all | with_ip | cname | blocked
			dnsStatusFilter: 'ALL', // ALL | CACHED | RESOLVED | BLOCKED | NXDOMAIN | NODATA | SERVFAIL | REFUSED | TIMEOUT | FORWARDED
			dnsTypeFilter: 'ALL',
			dnsShowNoise: false,
			dnsSelfFilter: false,
			dnsShowSummary: savedDnsShowSummary,
			dnsChartMode: 'timeline', // timeline | latency
			dnsChartHovering: false,
			dnsHoverPaused: false,
			dnsScrollPaused: false,
			dnsManualPaused: false,
			dnsNeedsRefreshOnResume: false,
			dnsScrollTop: 0,
			dnsDisplayLimit: 200,
			dnsExpandedKeys: {},
			charts: savedCharts || defaultCharts(),
			chartCols: savedCols,
			chartTall: savedChartTall,
			chartSmoothAnim: savedChartSmooth,
			dashSvcMode: savedDashSvcMode,
			dashClientsShowAll: false,
			dashPerfOpen: false,
			perfStats: {
				fastRpc: [],
				fastBackend: [],
				snapRpc: [],
				snapBackend: [],
				snapStages: null,
				snapCached: false,
				snapLightweightTopo: false,
				fastDom: [],
				fullDom: [],
				chartDraw: []
			},
			expandedChartId: null,
			chartHover: {}, // { chartId: hoverIdx }
			ifaceFilter: 'all', // all | up
			showDsaConduit: false,
			ifaceVisibleCols: savedIfaceCols,
			ifaceSortBy: savedIfaceSortBy,
			ifaceSortDir: savedIfaceSortDir,
			ifaceColsPopOpen: false,
			selectedIface: 'ALL_SUM',
			historyRange: '24h', // 1h | 24h | 7d | 30d
			historyData: null,
			historyHoverIdx: null,
			historyLoading: false,
			historyError: null,
			lastHistoryFetchMs: 0,
			prefillLimit: null,
			limitsFormOpen: false,
			limitsScrollPending: false,
			limitsSearch: '',
			sortBy: 'speed',
			sortDir: -1,
			search: '',
			filterClientIp: null,
			filterSubnet: '',
			filterUplink: '',
			filterDomain: null,
			filterService: '',
			drawerEntity: null, // { type, key, title, payload }
			drawerWidth: savedDrawerWidth,
			drawerChartMode: 'traffic', // traffic | mirror | flows
			pendingConfirms: {},
			paused: false,
			pollMs: savedPollMs,
			ifaceHistory: {}, // { ifname: [{ ts_ms, time, rx, tx, rx_pps, tx_pps, err_rate, drop_rate }] }
			sysHistory: [], // [{ ts_ms, time, cpu_pct, mem_used_pct, load, conntrack_count, conntrack_max, rtt_ms }]
			clientHistory: {}, // { clientIp: [{ ts_ms, _seq, time, rx, tx, rx_pps, tx_pps, conntrack_count }] }
			domainHistory: {}, // { domainLow: [{ ts_ms, _seq, time, rx, tx, rx_pps, tx_pps, conntrack_count }] }
			editingRuleId: '',
			limitSpeedUnit: savedLimitUnit,
			proxyData: null,
			proxyLoading: false,
			proxyError: null,
			proxySearch: '',
			proxyClientFilter: '',
			proxyOutboundFilter: '',
			proxyRuleFilter: '',
			proxyBreakdownMode: 'outbound',
			proxySortCol: 'rate',
			proxySortDir: 'desc',
			proxyConnsPaused: false,
			proxyHoverPaused: false,
			proxyScrollPaused: false,
			proxyScrollTop: 0,
			proxyNeedsRefreshOnResume: false,
			proxyDelaysTesting: {},
			proxyGroupExpanded: {},
			proxyModePending: false,
			proxySubTab: 'overview',
			proxyHistory: [],
			proxyHoverIdx: null,
			proxyRulesData: null,
			proxyRulesLoading: false,
			proxyRulesSearch: '',
			proxyTestTarget: '',
			proxyTestQtype: 'A',
			proxyTestResult: null,
			proxyTestLoading: false,
			proxyProvidersData: null,
			proxyProvidersLoading: false,
			proxyLogsData: null,
			proxyLogsLoading: false,
			proxyLogsLevel: 'info',
			proxyLogsPaused: false,
			proxyLogsSearch: '',
			trubaCoreLogLevelDraft: '',
			trubaCoreLogLevelDirty: false,
			trubaCoreLogLevelSaving: false,
			proxyExpandedConns: {},
			vpnData: null,
			vpnLoading: false,
			vpnError: null,
			vpnSubTab: 'interfaces',
			vpnExpandedPeers: {},
			vpnTestResults: {},
			vpnBusy: {},
			warpscoutStatus: null,
			warpscoutJobs: {},
			settingsFocusPackages: false,
			sysPackagesData: null,
			sysPackagesLoading: false,
			sysPackagesOperation: null,
			sysPackagesLog: '',
			clientsFilter: 'all',
			clientsSearch: '',
			firewallSubtab: 'fw',
			firewallData: null,
			firewallLoading: false,
			fwHideOff: false,
			fwSearch: '',
			fwToggling: {},
			obsFullscreen: savedObsFullscreen,
			obsAnim: savedObsAnim,
			showTicker: savedShowTicker,
			showAlerts: savedShowAlerts,
			notifyAutoDismiss: savedNotifyAutoDismiss,
			obsRange: savedObsRange,
			searchBarOpen: false,
			trafficMetric: 'bytes',
			uiDensity: savedUiDensity,
			uiFont: savedUiFont,
			uiFontSize: savedUiFontSize,
			uiTheme: savedUiTheme
		});

var state = smStore.state;

var historySeqCounter = 0;

var entitySeqCounter = 0;

var lastSummaryWanRx = null;

var lastSummaryWanTx = null;

var lastConntrackTabRefreshMs = 0;

var lastTopoFlowLiveMs = 0;

var chartRafId = null;

var fastRingBootstrapped = false;

function persistDrawerWidth(w) {
			var nw = Math.max(360, Math.min(960, Math.round(Number(w) || 480)));
			state.drawerWidth = nw;
			smStore.persist('drawerWidth', nw);
			return nw;
		}

function persistCharts() {
			var clean = state.charts.map(function(c) {
				var nc = utils.normalizeChartCfg(c);
				return {
					id: nc.id,
					metric: nc.metric,
					iface: nc.iface,
					historyLen: nc.historyLen,
					series: nc.series,
					style: nc.style,
					smoothEma: nc.smoothEma,
					scaleMode: nc.scaleMode,
					scaleMaxBps: nc.scaleMaxBps,
					cfgOpen: !!nc.cfgOpen
				};
			});
			smStore.persist('charts', clean);
			smStore.persist('chartCols', state.chartCols);
			smStore.persist('chartTall', state.chartTall);
			smStore.persist('topoTall', state.topoTall);
		}

function persistIfaceCols() {
			smStore.persist('ifaceVisibleCols', state.ifaceVisibleCols);
		}

function persistIfaceSort() {
			smStore.persist('ifaceSort', { by: state.ifaceSortBy, dir: state.ifaceSortDir });
		}

function persistChartSmoothAnim() {
			smStore.persist('chartSmoothAnim', state.chartSmoothAnim);
		}

function persistDashSvcMode() {
			smStore.persist('dashSvcMode', state.dashSvcMode || 'bps');
		}

function persistDnsSummary() {
			smStore.persist('dnsShowSummary', state.dnsShowSummary);
		}

function persistSankeyScale() {
			smStore.persist('sankeyScale', state.sankeyScale || 'sqrt');
		}

function persistTopoFlowRefreshMs(ms) {
			var n = Number(ms);
			if (VALID_TOPO_FLOW_REFRESH_MS.indexOf(n) < 0) n = 3000;
			state.topoFlowRefreshMs = n;
			smStore.persist('topoFlowRefreshMs', n);
			return n;
		}

function getChartPointsForCfg(cfg) {
			var m = (cfg && cfg.metric) || 'traffic';
			if (m === 'system' || m === 'conntrack' || m === 'rtt')
				return state.sysHistory || [];
			return state.ifaceHistory[(cfg && cfg.iface) || 'ALL_SUM'] || [];
		}

function getChartQosLimits(cfg) {
			if (!cfg || cfg.metric !== 'traffic') return null;
			var lim = state.limitsData;
			if (!lim || !Array.isArray(lim.rules) || !lim.rules.length) return null;
			var snap = state.snapshot || {};
			var ifaces = snap.interfaces || [];
			var targetIface = cfg.iface || 'ALL_SUM';
			var isSum = (targetIface === 'ALL_SUM' || targetIface === 'WAN_SUM' || targetIface === 'CT_TRANSIT' || targetIface === 'VPN_SUM');
			var infObj = null;
			var infIps = [];
			if (!isSum) {
				for (var i = 0; i < ifaces.length; i++) {
					if (ifaces[i] && ifaces[i].name === targetIface) { infObj = ifaces[i]; break; }
				}
				if (infObj && Array.isArray(infObj.ips)) {
					infIps = infObj.ips.map(function(ip) { return String(ip).split('/')[0]; });
				}
			}
			var infRole = infObj ? utils.getIfaceRole(infObj, snap) : '';
			var dlMin = 0, ulMin = 0;
			lim.rules.forEach(function(r) {
				if (!r || !r.enabled || !r.active_now) return;
				if ((r.rule_type || 'speed') !== 'speed') return;
				var dl = Number(r.dl_kbps) || 0;
				var ul = Number(r.ul_kbps) || 0;
				if (dl <= 0 && ul <= 0) return;
				var tgt = String(r.target || '');
				var matched = false;
				if (isSum) {
					matched = (tgt === 'all');
				} else {
					if (tgt === targetIface) matched = true;
					else if (tgt === 'all' && (infRole === 'wan' || infRole === 'bridge')) matched = true;
					else if (infIps.length) {
						var tgtBase = tgt.split('/')[0];
						if (infIps.indexOf(tgtBase) >= 0) matched = true;
						else if (Array.isArray(r.resolved_ips)) {
							for (var j = 0; j < r.resolved_ips.length; j++) {
								if (infIps.indexOf(String(r.resolved_ips[j]).split('/')[0]) >= 0) {
									matched = true;
									break;
								}
							}
						}
					}
				}
				if (!matched) return;
				if (dl > 0 && (dlMin === 0 || dl < dlMin)) dlMin = dl;
				if (ul > 0 && (ulMin === 0 || ul < ulMin)) ulMin = ul;
			});
			if (dlMin <= 0 && ulMin <= 0) return null;
			return { dlBps: dlMin * 125, ulBps: ulMin * 125 };
		}

function getEffectivePollMs() {
			return Math.max(250, Number(state.pollMs) || 2000);
		}

var chartAnimClockMs = 0;

var chartAnimPhaseBase = 0;

var chartAnimPeriodMs = 0;

var lastIfaceFastTimestampMs = 0;

function getRawChartAnimPhase(nowMs) {
			if (!chartAnimClockMs) return null;
			var periodMs = chartAnimPeriodMs > 0 ? chartAnimPeriodMs : getEffectivePollMs();
			return chartAnimPhaseBase + ((nowMs || Date.now()) - chartAnimClockMs) / periodMs;
		}

function resetChartAnimClock(phase) {
			chartAnimPhaseBase = (phase != null && isFinite(Number(phase))) ? Number(phase) : 0;
			chartAnimClockMs = Date.now();
			chartAnimPeriodMs = 0;
		}

function advanceChartAnimClockForSample(sampleMs, hadAnimHistory, previousSampleMs) {
			var nowMs = Number(sampleMs) || Date.now();
			var prevSampleMs = Number(previousSampleMs) || 0;
			var intervalMs = prevSampleMs > 0 ? (nowMs - prevSampleMs) : 0;
			var rawPrev = hadAnimHistory ? getRawChartAnimPhase(nowMs) : null;
			var hasGap = rawPrev != null && isFinite(rawPrev) && (rawPrev > 2.5 || rawPrev < -2.5);
			var visPrev = (rawPrev != null && isFinite(rawPrev)) ? Math.max(-0.35, Math.min(1, rawPrev)) : null;
			chartAnimPhaseBase = (visPrev != null && !hasGap) ? Math.max(-0.35, Math.min(0, visPrev - 1)) : 0;
			chartAnimClockMs = nowMs;
			var eff = getEffectivePollMs();
			if (hasGap) {
				chartAnimPeriodMs = 0;
			} else if (intervalMs >= 250 && intervalMs <= 30000) {
				var clampedInterval = Math.max(Math.max(250, eff * 0.5), Math.min(Math.min(30000, eff * 2.0), intervalMs));
				chartAnimPeriodMs = chartAnimPeriodMs > 0
					? (chartAnimPeriodMs + (clampedInterval - chartAnimPeriodMs) * 0.25)
					: clampedInterval;
			}
		}

function stopChartAnim() {
			if (chartRafId) {
				cancelAnimationFrame(chartRafId);
				chartRafId = null;
			}
		}

function shouldRunChartAnim() {
			if (utils.isReducedMotion && utils.isReducedMotion())
				return false;
			var onDash = (state.activeTab === 'dashboard');
			var onProxyChart = !!(state.activeTab === 'proxy' &&
				(state.proxySubTab || 'overview') === 'overview' &&
				Array.isArray(state.proxyHistory) &&
				state.proxyHistory.length >= 2);
			var onDrawerChart = !!(state.drawerEntity &&
				(state.drawerEntity.type === 'client' || state.drawerEntity.type === 'domain') &&
				document.getElementById('sm-drawer-client-chart-cnv'));
			return !!((onDash || onProxyChart || onDrawerChart) &&
				state.chartSmoothAnim &&
				!state.paused &&
				root.isConnected &&
				!document.hidden &&
				(state.snapshot || onProxyChart));
		}

function getProxyAnimPhase() {
			if (!shouldRunChartAnim() || state.activeTab !== 'proxy' || (state.proxySubTab || 'overview') !== 'overview')
				return null;
			var hist = state.proxyHistory || [];
			if (hist.length < 2) return null;
			var effMs = Math.max(400, Number(ctx.proxyLivePeriodMs) || 1000);
			var refTs = ctx.lastProxyLiveSampleMs || hist[hist.length - 1].ts_ms || Date.now();
			var elapsed = Date.now() - refTs;
			return Math.max(0, Math.min(1, elapsed / effMs));
		}

function getChartAnimPhase() {
			if (!shouldRunChartAnim()) return null;
			var nowMs = Date.now();
			var rawPhase = getRawChartAnimPhase(nowMs);
			if (rawPhase != null && isFinite(rawPhase))
				return Math.max(-0.35, Math.min(1, rawPhase));
			var elapsed = nowMs - (ctx.lastChartSampleMs || state.lastUpdatedMs || nowMs);
			return Math.max(-0.35, Math.min(1, elapsed / getEffectivePollMs()));
		}

function perfNowMs() {
			return (typeof performance !== 'undefined' && performance && typeof performance.now === 'function')
				? performance.now()
				: Date.now();
		}

function recordPerfSample(key, val) {
			if (val == null || !isFinite(Number(val))) return;
			var ps = state.perfStats;
			if (!ps || !Array.isArray(ps[key])) return;
			ps[key].push(Math.max(0, Number(val)));
			if (ps[key].length > 40)
				ps[key].splice(0, ps[key].length - 40);
		}

var lastChartAnimFrameMs = 0;

var CHART_ANIM_FRAME_MS = 1000 / 60;

function renderChartAnimFrame() {
			chartRafId = null;
			try {
				var phase = getChartAnimPhase();
				if (phase == null) {
					lastChartAnimFrameMs = 0;
					return;
				}
				var nowPerf = perfNowMs();
				if (lastChartAnimFrameMs > 0 && (nowPerf - lastChartAnimFrameMs) < 10)
					return;
				lastChartAnimFrameMs = nowPerf;
				var drewAny = false;
				if (state.activeTab === 'dashboard') {
					for (var i = 0; i < state.charts.length; i++) {
						var cfg = state.charts[i];
						var cnv = document.getElementById('sm-chart-cnv-' + cfg.id);
						if (!cnv) continue;
						if (cnv._smHistoryOverride && cnv._smHistoryOverride.range && cnv._smHistoryOverride.range !== 'live')
							continue;
						var pts = getChartPointsForCfg(cfg);
						if (!pts || pts.length < 2) continue;
						var hIdx = state.chartHover[cfg.id];
						try {
							charts.drawConfigurableChart(cnv, pts, cfg, hIdx, phase, getChartQosLimits(cfg));
							if (hIdx != null && typeof cnv._smSyncHoverTip === 'function')
								cnv._smSyncHoverTip(phase);
							drewAny = true;
						} catch (err) {
							if (typeof console !== 'undefined' && console.error) console.error('Observatory anim chart draw error:', err);
						}
					}
				}
				var drawerCnv = document.getElementById('sm-drawer-client-chart-cnv');
				if (drawerCnv && state.drawerEntity && (state.drawerEntity.type === 'client' || state.drawerEntity.type === 'domain')) {
					if (typeof drawerCnv._smRedrawDrawerChart === 'function') {
						drawerCnv._smRedrawDrawerChart(phase);
						drewAny = true;
					}
				}
				if (state.activeTab === 'proxy' && (state.proxySubTab || 'overview') === 'overview' && ctx.drawProxyLiveChartFrame) {
					var pPhase = getProxyAnimPhase();
					if (pPhase != null) {
						ctx.drawProxyLiveChartFrame(pPhase);
						drewAny = true;
					}
				}
				if (drewAny)
					recordPerfSample('chartDraw', perfNowMs() - nowPerf);
			} catch (err) {
				if (typeof console !== 'undefined' && console.error) console.error('Observatory animation frame error:', err);
			} finally {
				if (shouldRunChartAnim() && !chartRafId)
					chartRafId = requestAnimationFrame(renderChartAnimFrame);
			}
		}

function syncChartAnimLoop() {
			if (shouldRunChartAnim()) {
				if (!chartRafId)
					chartRafId = requestAnimationFrame(renderChartAnimFrame);
			} else {
				stopChartAnim();
			}
		}

function tryEnterNativeFullscreen() {
			try {
				if (contentEl && typeof contentEl.requestFullscreen === 'function' && !document.fullscreenElement) {
					var p = contentEl.requestFullscreen();
					if (p && typeof p.catch === 'function') p.catch(function() {});
				}
			} catch (e) {}
		}

function exitNativeFullscreen() {
			try {
				if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
					var p = document.exitFullscreen();
					if (p && typeof p.catch === 'function') p.catch(function() {});
				}
			} catch (e) {}
		}

function redrawActiveCanvasesAfterLayout() {
			setTimeout(function() {
				if (!root.isConnected) return;
				var curPhase = getChartAnimPhase();
				if (state.activeTab === 'dashboard') {
					if (ctx.redrawDashboardCanvases) {
						ctx.redrawDashboardCanvases();
					} else {
						state.charts.forEach(function(cfg) {
							var cnv = document.getElementById('sm-chart-cnv-' + cfg.id);
							if (cnv) {
								try {
									charts.drawConfigurableChart(cnv, getChartPointsForCfg(cfg), cfg, state.chartHover[cfg.id], curPhase, getChartQosLimits(cfg));
									if (state.chartHover[cfg.id] != null && typeof cnv._smSyncHoverTip === 'function')
										cnv._smSyncHoverTip(curPhase);
								} catch (_) {}
							}
						});
						var hCnv = document.getElementById('sm-history-chart-cnv');
						if (hCnv && state.historyData)
							charts.drawHistoryBarChart(hCnv, state.historyData.series || [], state.historyHoverIdx);
					}
				} else if (state.activeTab === 'topology') {
					if (state.topoMode !== 'sankey') {
						ctx.rebuildGraphData();
						ctx.scheduleGraphRedraw();
					} else {
						var cnvS = contentEl.querySelector('canvas');
						if (cnvS) ctx.drawSankey(cnvS);
					}
				} else if (state.activeTab === 'proxy') {
					if ((state.proxySubTab || 'overview') === 'overview' && ctx.drawProxyLiveChartFrame) {
						ctx.drawProxyLiveChartFrame(getProxyAnimPhase());
					}
				} else if (state.activeTab === 'dns') {
					if (ctx.updateDnsInPlace && document.getElementById('sm-dns-body')) {
						ctx.updateDnsInPlace();
					}
				}
				var drawerCnv = document.getElementById('sm-drawer-client-chart-cnv');
				if (drawerCnv && typeof drawerCnv._smRedrawDrawerChart === 'function')
					drawerCnv._smRedrawDrawerChart(curPhase);
			}, 30);
		}

var SVG_NS = 'http://www.w3.org/2000/svg';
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

var root = E('div', { 'class': 'cbi-map sm-wrap' });
var nativeHeaderResizeObs = null;
var observedNativeHeaderEl = null;
var nativeHeaderMounted = false;

function detectNativeTopHeader() {
			if (typeof document === 'undefined' || typeof window === 'undefined') return null;
			var hdr = document.querySelector('body > header') || document.querySelector('.main > header');
			if (!hdr || (root && root.contains(hdr))) return null;
			try {
				var isFsHidden = !!(document.body && (document.body.classList.contains('obs-fullscreen') || document.body.classList.contains('obs-fs-active')));
				var cs = window.getComputedStyle ? window.getComputedStyle(hdr) : null;
				if (cs && cs.display === 'none') {
					if (isFsHidden && hdr.children && hdr.children.length > 0) return hdr;
					return null;
				}
				var rect = hdr.getBoundingClientRect ? hdr.getBoundingClientRect() : null;
				if (!rect) return null;
				var minW = Math.min((window.innerWidth || 0) * 0.75, 300);
				if (rect.height >= 24 && rect.height <= 90 && rect.width >= minW) {
					return hdr;
				}
			} catch (e) {}
			return null;
		}

function cleanupNativeHeaderMetrics() {
			if (nativeHeaderResizeObs) {
				try { nativeHeaderResizeObs.disconnect(); } catch (e) {}
				nativeHeaderResizeObs = null;
			}
			observedNativeHeaderEl = null;
			if (typeof window !== 'undefined' && window.removeEventListener && typeof onWindowResize === 'function') {
				window.removeEventListener('resize', onWindowResize);
			}
			if (typeof document !== 'undefined') {
				if (document.documentElement) {
					if (document.documentElement.classList)
						document.documentElement.classList.remove('obs-has-native-header');
					if (document.documentElement.style && document.documentElement.style.removeProperty)
						document.documentElement.style.removeProperty('--obs-native-header-h');
				}
				if (document.body && document.body.classList) {
					document.body.classList.remove('obs-has-native-header');
				}
			}
			if (root) {
				if (root.classList) root.classList.remove('obs-has-native-header');
				if (root.style && root.style.removeProperty) root.style.removeProperty('--obs-native-header-h');
			}
		}

function syncNativeHeaderMetrics() {
			var hdr = detectNativeTopHeader();
			var hasNative = !!hdr;
			var hVal = '40px';
			if (hdr && hdr.getBoundingClientRect) {
				try {
					var rect = hdr.getBoundingClientRect();
					if (rect && rect.height > 0) hVal = Math.round(rect.height) + 'px';
				} catch (e) {}
			}
			if (typeof document !== 'undefined') {
				if (document.documentElement) {
					if (document.documentElement.classList)
						document.documentElement.classList.toggle('obs-has-native-header', hasNative);
					if (document.documentElement.style && document.documentElement.style.setProperty)
						document.documentElement.style.setProperty('--obs-native-header-h', hVal);
				}
				if (document.body && document.body.classList) {
					document.body.classList.toggle('obs-has-native-header', hasNative);
				}
			}
			if (root) {
				if (root.classList) root.classList.toggle('obs-has-native-header', hasNative);
				if (root.style && root.style.setProperty) root.style.setProperty('--obs-native-header-h', hVal);
			}
			if (typeof ResizeObserver !== 'undefined') {
				if (hdr && observedNativeHeaderEl !== hdr) {
					if (nativeHeaderResizeObs) {
						try { nativeHeaderResizeObs.disconnect(); } catch (e) {}
					}
					observedNativeHeaderEl = hdr;
					nativeHeaderResizeObs = new ResizeObserver(function() {
						if (root.isConnected) nativeHeaderMounted = true;
						if (nativeHeaderMounted && !root.isConnected) {
							cleanupNativeHeaderMetrics();
							return;
						}
						syncNativeHeaderMetrics();
					});
					try { nativeHeaderResizeObs.observe(hdr); } catch (e) {}
				} else if (!hdr && nativeHeaderResizeObs) {
					try { nativeHeaderResizeObs.disconnect(); } catch (e) {}
					nativeHeaderResizeObs = null;
					observedNativeHeaderEl = null;
				}
			}
			return hasNative;
		}

styles.applyTheme(savedUiTheme, root);
if (styles.applyDensity) styles.applyDensity(savedUiDensity, root);
if (styles.applyFont) styles.applyFont(savedUiFont, root);
if (styles.applyFontSize) styles.applyFontSize(savedUiFontSize, root);
if (styles.applyFullscreen) styles.applyFullscreen(savedObsFullscreen, root);
syncNativeHeaderMetrics();
if (styles.applyAnim) styles.applyAnim(savedObsAnim);
if (styles.installNotificationBridge) styles.installNotificationBridge(ui, { root: root, autoDismiss: savedNotifyAutoDismiss });
if (root && root.classList) root.classList.toggle('obs-alerts-hidden', !savedShowAlerts);
utils.invalidateThemeCache();

function syncShellFooterTheme() {
			if (!footerThemeEl) return;
			var th = (styles.THEMES || []).filter(function(t) { return t.id === state.uiTheme; })[0];
			footerThemeEl.textContent = (th ? th.name : (state.uiTheme || 'calm-slate')) + ' · v2.0';
		}

function setUiTheme(themeId, opts) {
			opts = opts || {};
			var norm = styles.applyTheme(themeId, root);
			state.uiTheme = norm;
			if (!opts.skipPersist) {
				smStore.persist('uiTheme', norm);
				try { if (window.localStorage) window.localStorage.setItem('sm_ui_theme_v1', norm); } catch (e) {}
			}
			utils.invalidateThemeCache();
			syncShellFooterTheme();
			if (typeof syncThemeSwitcher === 'function') syncThemeSwitcher();
			var themeListEl = document.getElementById('theme-list');
			if (themeListEl) {
				var tBtns = themeListEl.querySelectorAll('[data-theme-id]');
				for (var ti = 0; ti < tBtns.length; ti++) {
					var isAct = tBtns[ti].getAttribute('data-theme-id') === norm;
					tBtns[ti].setAttribute('aria-pressed', isAct ? 'true' : 'false');
					if (tBtns[ti].classList) tBtns[ti].classList.toggle('is-active', isAct);
				}
			}
			redrawActiveCanvasesAfterLayout();
			if (state.activeTab === 'topology' && ctx && ctx.renderTab) {
				// Re-tint SVG map nodes and legend SVGs cleanly
				renderTab();
			} else if (state.activeTab === 'dashboard' && ctx && ctx.updateDashboardInPlace && document.getElementById('sm-dash-kpi')) {
				// Refresh chart legend swatches & primary legend colors
				ctx.updateDashboardInPlace(true);
			}
			return norm;
		}

function setUiDensity(densityId, opts) {
			opts = opts || {};
			var norm = styles.applyDensity ? styles.applyDensity(densityId, root) : (densityId || 'normal');
			state.uiDensity = norm;
			if (!opts.skipPersist) {
				smStore.persist('uiDensity', norm);
			}
			redrawActiveCanvasesAfterLayout();
			if (state.activeTab === 'topology' && ctx && ctx.rebuildGraphData && ctx.scheduleGraphRedraw) {
				setTimeout(function() {
					if (state.topoMode === 'sankey') {
						var cnvS = contentEl && contentEl.querySelector('canvas');
						if (cnvS && ctx.drawSankey) ctx.drawSankey(cnvS);
					} else {
						ctx.rebuildGraphData();
						ctx.scheduleGraphRedraw();
					}
				}, 40);
			}
			return norm;
		}

function setUiFont(fontId, opts) {
			opts = opts || {};
			var norm = styles.applyFont ? styles.applyFont(fontId, root) : (fontId || 'inter');
			state.uiFont = norm;
			if (!opts.skipPersist) {
				smStore.persist('uiFont', norm);
			}
			if (typeof applyNativeLuciFontToBar === 'function') applyNativeLuciFontToBar();
			utils.invalidateThemeCache();
			redrawActiveCanvasesAfterLayout();
			return norm;
		}

function setUiFontSize(sizeId, opts) {
			opts = opts || {};
			var norm = styles.applyFontSize ? styles.applyFontSize(sizeId, root) : (sizeId || 'md');
			state.uiFontSize = norm;
			if (!opts.skipPersist) {
				smStore.persist('uiFontSize', norm);
			}
			utils.invalidateThemeCache();
			redrawActiveCanvasesAfterLayout();
			return norm;
		}

function setNotifyAutoDismiss(enabled, opts) {
			opts = opts || {};
			var on = (enabled === undefined || enabled === null) ? true : Boolean(enabled);
			state.notifyAutoDismiss = on;
			if (styles.setNotifyAutoDismiss) styles.setNotifyAutoDismiss(on);
			if (!opts.skipPersist) {
				smStore.persist('notifyAutoDismiss', on);
			}
			return on;
		}

function setObsFullscreen(enabled) {
			var on = (enabled === undefined || enabled === null) ? true : Boolean(enabled);
			state.obsFullscreen = on;
			if (styles.applyFullscreen) styles.applyFullscreen(on, root);
			syncNativeHeaderMetrics();
			if (typeof syncHeaderPlacement === 'function') syncHeaderPlacement();
			if (luciNavHostEl) syncLuciNavigation();
			if (typeof syncLuciBarNativeAlignment === 'function') syncLuciBarNativeAlignment();
			smStore.persist('obsFullscreen', on);
			if (fsToggleBtn) syncFsToggleBtn();
			redrawActiveCanvasesAfterLayout();
			return on;
		}

function setObsAnim(enabled) {
			var on = (enabled === undefined || enabled === null) ? true : Boolean(enabled);
			state.obsAnim = on;
			if (styles.applyAnim) styles.applyAnim(on);
			smStore.persist('obsAnim', on);
			if (state.activeTab === 'topology' && ctx && ctx.rebuildGraphData && ctx.scheduleGraphRedraw) {
				ctx.rebuildGraphData();
				ctx.scheduleGraphRedraw();
			}
			return on;
		}

function setShowTicker(enabled) {
			var on = (enabled === undefined || enabled === null) ? true : Boolean(enabled);
			state.showTicker = on;
			smStore.persist('showTicker', on);
			if (tickerEl) {
				tickerEl.style.display = on ? '' : 'none';
			}
			if (on) {
				lastTickerFp = '';
				updateTickerBar();
			}
			return on;
		}

function setShowAlerts(enabled) {
			var on = (enabled === undefined || enabled === null) ? true : Boolean(enabled);
			state.showAlerts = on;
			smStore.persist('showAlerts', on);
			if (root && root.classList) {
				root.classList.toggle('obs-alerts-hidden', !on);
			}
			if (on) {
				lastAnomalyStripFp = '';
				updateAnomalyStrip();
			} else if (anomalyStripEl) {
				anomalyStripEl.style.display = 'none';
			}
			return on;
		}

var RANGE_LABELS_RU = {
			'live': 'live',
			'1h': '1 час',
			'24h': '24 часа',
			'7d': '7 дней'
		};

function setObsRange(rangeId, opts) {
			opts = opts || {};
			var r = String(rangeId || 'live').trim().toLowerCase();
			if (r !== 'live' && r !== '1h' && r !== '24h' && r !== '7d') r = 'live';
			state.obsRange = r;
			if (r !== 'live') state.historyRange = r;
			smStore.persist('obsRange', r);
			Object.keys(rangeChipEls || {}).forEach(function(k) {
				rangeChipEls[k].setAttribute('aria-pressed', k === r ? 'true' : 'false');
			});
			if (root && root.querySelectorAll) {
				var rlNodes = root.querySelectorAll('.obs-rl');
				var rlTxt = RANGE_LABELS_RU[r] || 'live';
				for (var i = 0; i < rlNodes.length; i++) {
					rlNodes[i].textContent = rlTxt;
				}
			}
			if (r !== 'live' && ctx && ctx.fetchHistory) {
				ctx.fetchHistory(true);
			}
			if (!opts.skipRender) {
				if (state.activeTab === 'dashboard' && ctx && ctx.updateDashboardInPlace) {
					ctx.updateDashboardInPlace();
				} else if (state.activeTab === 'dns' && ctx && ctx.updateDnsInPlace) {
					ctx.updateDnsInPlace();
				} else if (ctx && ctx.refreshCurrentTabDataOnly) {
					refreshCurrentTabDataOnly({ force: true });
				}
			}
			return r;
		}

function toggleSearchBar(forceOpen) {
			var open = (forceOpen !== undefined) ? !!forceOpen : !state.searchBarOpen;
			state.searchBarOpen = open;
			if (searchToggleBtn) {
				searchToggleBtn.setAttribute('aria-pressed', open ? 'true' : 'false');
			}
			if (ctx && ctx.updateContextBar) ctx.updateContextBar();
			if (open && ctxSearchIn && typeof ctxSearchIn.focus === 'function') {
				setTimeout(function() {
					ctxSearchIn.focus();
					if (typeof ctxSearchIn.select === 'function') ctxSearchIn.select();
				}, 10);
			}
			return open;
		}

function quickApplyClientLimit(cObj, mbpsVal) {
			if (!cObj) return Promise.resolve(null);
			var target = cObj.ip || cObj.mac || '';
			if (!target) return Promise.resolve(null);
			var mbps = Math.max(0, Number(mbpsVal) || 0);
			var rules = (state.limitsData && Array.isArray(state.limitsData.rules)) ? state.limitsData.rules : [];
			var existing = null;
			for (var i = 0; i < rules.length; i++) {
				var r = rules[i];
				if (!r || r.rule_type !== 'speed') continue;
				if (r.target === cObj.ip || (cObj.mac && r.target === cObj.mac)) {
					existing = r;
					break;
				}
			}
			if (mbps <= 0) {
				if (!existing) {
					ui.addNotification(null, E('p', 'Для клиента ' + target + ' активного лимита не найдено'), 'info');
					return Promise.resolve(null);
				}
				return api.callDeleteLimitRule(existing.id).then(function(res) {
					ui.addNotification(null, E('p', (res && res.message) || ('Лимит для ' + target + ' снят')), 'info');
					if (res && res.limits && Array.isArray(res.limits.rules)) {
						state.limitsData = res.limits;
					} else {
						fetchLimits();
					}
					if (state.drawerEntity && ctx.updateEntityDrawerInPlace) ctx.updateEntityDrawerInPlace();
					if (state.activeTab === 'clients' && ctx.updateClientsInPlace) ctx.updateClientsInPlace();
					return res;
				}).catch(function(err) {
					ui.addNotification(null, E('p', 'Ошибка снятия лимита: ' + (err && err.message ? err.message : String(err))), 'danger');
				});
			}
			var kbps = Math.round(mbps * 1000);
			var hostLabel = cObj.hostname || cObj.name || target;
			var ruleName = (existing && existing.name) ? existing.name : ('Лимит ' + hostLabel + ' (' + mbps + ' Мбит/с)');
			return api.callSaveLimitRule(
				existing ? existing.id : '',
				ruleName,
				true,
				'speed',
				target,
				kbps,
				kbps,
				(existing && existing.domains) || '',
				(existing && existing.ports) || '',
				(existing && existing.proto) || 'all',
				false,
				!!(existing && existing.schedule_enabled),
				(existing && existing.days) || 'mon,tue,wed,thu,fri,sat,sun',
				(existing && existing.start_time) || '22:00',
				(existing && existing.end_time) || '07:00'
			).then(function(res) {
				var okSaved = !!(res && (res.ok !== false || res.id));
				ui.addNotification(null, E('p', (res && res.message) || (okSaved ? ('Лимит ' + mbps + ' Мбит/с установлен для ' + hostLabel) : 'Не удалось сохранить лимит')), okSaved ? 'info' : 'danger');
				if (res && res.limits && Array.isArray(res.limits.rules)) {
					state.limitsData = res.limits;
				} else {
					fetchLimits();
				}
				if (state.drawerEntity && ctx.updateEntityDrawerInPlace) ctx.updateEntityDrawerInPlace();
				if (state.activeTab === 'clients' && ctx.updateClientsInPlace) ctx.updateClientsInPlace();
				return res;
			}).catch(function(err) {
				ui.addNotification(null, E('p', 'Ошибка установки лимита: ' + (err && err.message ? err.message : String(err))), 'danger');
			});
		}

function resetLocalPrefs() {
			[
				'sm_dash_charts_v1', 'sm_dash_cols_v1', 'sm_dash_tall_v1', 'sm_topo_tall_v1',
				'sm_iface_cols_v1', 'sm_iface_sort_v1', 'sm_dash_smooth_v1',
				'sm_dash_svc_mode_v1', 'sm_dns_summary_v1', 'sm_sankey_scale_v1', 'sm_limit_unit_v1',
				'sm_poll_ms_v1', 'sm_theme_v1', 'sm_ui_theme_v1', 'sm_ui_density_v1', 'sm_ui_font_v1', 'sm_ui_font_size_v1',
				'obs_fullscreen_v1', 'obs_anim_v1',
				'sm_show_ticker_v1', 'sm_show_alerts_v1', 'sm_notify_auto_v1',
				'obs_range_v1', 'obs_topo_layout_v1',
				'sm_drawer_width', 'sm_topo_flow_refresh_ms_v1',
				'sm_dash_layout_v1', 'sm_dash_preset_v1', 'sm_dash_layout_v2'
			].forEach(function(k) {
				try { if (window.localStorage) window.localStorage.removeItem(k); } catch (e) {}
			});
			state.charts = defaultCharts();
			state.chartCols = 2;
			state.chartTall = false;
			state.topoTall = false;
			state.ifaceVisibleCols = utils.defaultIfaceVisibleCols();
			state.ifaceSortBy = 'speed';
			state.ifaceSortDir = -1;
			state.chartSmoothAnim = true;
			state.dashSvcMode = 'bps';
			state.dnsShowSummary = true;
			state.sankeyScale = 'sqrt';
			state.limitSpeedUnit = 'kbps';
			state.pollMs = 2000;
			resetChartAnimClock(1);
			state.topoFlowRefreshMs = 3000;
			state.topoLayout = 'hier';
			state.topoMode = 'map';
			state.dashLayout = null;
			state.dashPreset = null;
			state.dashWifiFocus = false;
			smStore.persist('topoLayout', 'hier');
			setUiTheme(styles.DEFAULT_THEME_ID || 'calm-slate');
			setUiDensity('normal');
			setUiFont('inter');
			setUiFontSize('md');
			setObsFullscreen(true);
			setObsAnim(true);
			setShowTicker(true);
			setShowAlerts(true);
			setNotifyAutoDismiss(true);
			setObsRange('live', { skipRender: true });
			ctx.nextFastDueMs = 0;
			ctx.fastStartedAtMs = 0;
			if (ctx.daemonWsSetPollMs) ctx.daemonWsSetPollMs(2000);
			api.callSetConfig(null, null, 2000).catch(function() {});
			ui.addNotification(null, E('p', 'Локальные настройки Observatory сброшены к значениям по умолчанию'), 'info');
			renderTab();
		}

var luciAdminHref = (function() {
			try {
				var p = (window.location && window.location.pathname) ? String(window.location.pathname) : '/cgi-bin/luci/admin/observatory';
				var idx = p.indexOf('/admin/');
				if (idx >= 0) return p.slice(0, idx) + '/admin/';
			} catch (e) {}
			return '/cgi-bin/luci/admin/';
		})();

var DEFAULT_NATIVE_LUCI_FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';
var luciHostEl = E('span', { 'class': 'obs-luci-host' }, 'OpenWrt');
var luciNavHostEl = null;
var luciNavObserver = null;
var luciNavOutsideClick = null;
var luciNavEscapeKey = null;

function detectNativeLuciFont() {
			var info = {
				fontFamily: DEFAULT_NATIVE_LUCI_FONT,
				dropdownFontFamily: null,
				dropdownFontSize: null,
				dropdownLineHeight: null
			};
			if (typeof document === 'undefined' || typeof window === 'undefined' || !window.getComputedStyle)
				return info;

			var isOutsideWrap = function(el) {
				if (!el) return false;
				if (root && root.contains(el)) return false;
				if (typeof el.closest === 'function' && el.closest('.sm-wrap')) return false;
				return true;
			};

			var nativeHdr = detectNativeTopHeader();
			var candidates = [
				nativeHdr ? nativeHdr.querySelector('#topmenu > li > a') : null,
				document.querySelector('header #topmenu > li > a'),
				nativeHdr ? nativeHdr.querySelector('a.brand') : null,
				document.querySelector('header a.brand'),
				nativeHdr,
				document.querySelector('body > header'),
				document.querySelector('header'),
				document.body
			];
			for (var i = 0; i < candidates.length; i++) {
				var el = candidates[i];
				if (!isOutsideWrap(el)) continue;
				try {
					var cs = window.getComputedStyle(el);
					if (cs && cs.fontFamily && String(cs.fontFamily).trim()) {
						info.fontFamily = String(cs.fontFamily).trim();
						break;
					}
				} catch (e) {}
			}

			var ddCandidates = [
				nativeHdr ? nativeHdr.querySelector('#topmenu .dropdown-menu a') : null,
				document.querySelector('header #topmenu .dropdown-menu a')
			];
			for (var j = 0; j < ddCandidates.length; j++) {
				var ddEl = ddCandidates[j];
				if (!isOutsideWrap(ddEl)) continue;
				try {
					var ddCS = window.getComputedStyle(ddEl);
					if (ddCS) {
						if (ddCS.fontFamily && String(ddCS.fontFamily).trim())
							info.dropdownFontFamily = String(ddCS.fontFamily).trim();
						if (ddCS.fontSize && String(ddCS.fontSize).trim())
							info.dropdownFontSize = String(ddCS.fontSize).trim();
						if (ddCS.lineHeight && String(ddCS.lineHeight).trim())
							info.dropdownLineHeight = String(ddCS.lineHeight).trim();
						break;
					}
				} catch (e) {}
			}
			if (!info.dropdownFontFamily) info.dropdownFontFamily = info.fontFamily;
			return info;
		}

function applyNativeLuciFontToBar() {
			var info = detectNativeLuciFont();
			if (luciBarEl && luciBarEl.style) {
				try {
					luciBarEl.style.setProperty('--obs-luci-native-font', info.fontFamily || DEFAULT_NATIVE_LUCI_FONT);
				} catch (e) {}
			}
			return info;
		}

function setButtonIconLabel(btn, iconName, label) {
			if (!btn || (btn._obsIconName === iconName && btn._obsIconLabel === label)) return;
			btn._obsIconName = iconName;
			btn._obsIconLabel = label;
			btn.textContent = '';
			btn.appendChild(E('span', { 'class': 'obs-inline-icon' }, [
				icons.svg(iconName, { size: 16 }),
				E('span', { 'class': 'obs-act-lbl' }, label)
			]));
		}

function syncFsToggleBtn() {
			var label = state.obsFullscreen ? 'Свернуть' : 'Развернуть';
			setButtonIconLabel(fsToggleBtn, state.obsFullscreen ? 'menu' : 'fullscreen', label);
			fsToggleBtn.setAttribute('aria-pressed', state.obsFullscreen ? 'true' : 'false');
			fsToggleBtn.setAttribute('aria-label', label);
			fsToggleBtn.title = state.obsFullscreen ? 'Свернуть обратно в рамку LuCI' : 'Развернуть Observatory на весь экран';
		}

function syncPauseBtn() {
			var label = state.paused ? 'Продолжить' : 'Пауза';
			setButtonIconLabel(pauseBtn, state.paused ? 'play' : 'pause', label);
			pauseBtn.setAttribute('aria-pressed', state.paused ? 'true' : 'false');
			pauseBtn.setAttribute('aria-label', label);
		}

var fsToggleBtn = E('button', {
			'type': 'button',
			'class': 'obs-chip',
			'id': 'obs-fs-toggle',
			'aria-pressed': savedObsFullscreen ? 'true' : 'false',
			'title': savedObsFullscreen ? 'Свернуть обратно в рамку LuCI' : 'Развернуть Observatory на весь экран',
			'click': function() {
				setObsFullscreen(!state.obsFullscreen);
				if (state.activeTab === 'settings' && ctx.updateSettingsInPlace) ctx.updateSettingsInPlace();
			}
		}, savedObsFullscreen ? 'Свернуть' : 'Развернуть');

var searchToggleBtn = E('button', {
			'type': 'button',
			'class': 'obs-chip obs-chip-secondary',
			'id': 'obs-search-toggle',
			'aria-pressed': 'false',
			'title': 'Глобальный поиск и фильтры (/)',
			'click': function() { toggleSearchBar(); }
		}, 'Поиск /');
var refreshBtn = E('button', { 'type': 'button', 'class': 'obs-chip obs-chip-secondary', 'title': 'Принудительно обновить (r)' }, 'Обновить');
var pauseBtn = E('button', { 'type': 'button', 'class': 'obs-chip obs-chip-secondary', 'aria-pressed': 'false', 'title': 'Пауза / продолжение (Space)' }, 'Пауза');
var helpBtn = E('button', {
			'type': 'button',
			'class': 'obs-chip',
			'title': 'Горячие клавиши (?)',
			'aria-label': 'Горячие клавиши (?)',
			'click': function() { toggleShortcutsModal(); }
		}, '?');

var shellActionsToggleBtn = E('button', {
			'type': 'button',
			'class': 'obs-chip obs-shell-actions-toggle',
			'id': 'obs-shell-actions-toggle',
			'aria-expanded': 'false',
			'aria-controls': 'obs-shell-actions-menu',
			'aria-label': 'Открыть действия Observatory',
			'title': 'Действия Observatory',
			'click': function(ev) {
				if (ev && ev.stopPropagation) ev.stopPropagation();
				setShellActionsOpen(!shellActionsOpen);
			}
		}, 'Действия');

var themePickerOpen = false;
var themeDotEl = E('span', { 'class': 'obs-theme-dot', 'aria-hidden': 'true' });
var themeTriggerLblEl = E('span', { 'class': 'obs-theme-trigger-lbl' }, '');
var themeTriggerBtn = E('button', {
			'type': 'button',
			'class': 'obs-chip obs-theme-trigger',
			'id': 'obs-theme-switcher-btn',
			'aria-haspopup': 'menu',
			'aria-expanded': 'false',
			'aria-controls': 'obs-theme-switcher-pop',
			'title': 'Переключить тему оформления',
			'click': function(ev) {
				if (ev && ev.stopPropagation) ev.stopPropagation();
				setThemePickerOpen(!themePickerOpen);
			}
		}, [
			themeDotEl,
			themeTriggerLblEl,
			icons.svg('chevronDown', { size: 14 })
		]);

var allShellThemes = (styles.THEMES || []).slice();
allShellThemes.sort(function(a, b) {
			if (a && a.id === 'calm-slate') return -1;
			if (b && b.id === 'calm-slate') return 1;
			return 0;
		});
var themePopEl = E('div', {
			'class': 'obs-theme-pop',
			'id': 'obs-theme-switcher-pop',
			'role': 'menu',
			'aria-label': 'Выбор темы оформления',
			'hidden': 'hidden'
		}, [
			E('div', { 'class': 'obs-theme-pop-group' }, allShellThemes.map(function(th) {
				var liveTh = (styles.getThemeMeta && th.id === 'openwrt') ? styles.getThemeMeta(th.id) : th;
				var isAuto = (th.mode === 'auto' || th.id === 'openwrt');
				var isLight = (liveTh && liveTh.mode === 'light');
				var modeTxt = isAuto ? 'Авто' : (isLight ? 'Светлая' : 'Тёмная');
				var label = th.shortName || th.name || th.id;
				var fullTitle = (th.name || label) + (th.desc ? (' — ' + th.desc) : '');
				var swEls = ((liveTh && liveTh.swatches) || th.swatches || []).slice(0, 4).map(function(col) {
					return E('i', { 'style': 'background:' + col + ';' });
				});
				return E('button', {
					'type': 'button',
					'role': 'menuitemradio',
					'class': 'obs-theme-pop-item',
					'data-theme-id': th.id,
					'title': fullTitle,
					'aria-checked': (th.id === state.uiTheme) ? 'true' : 'false',
					'click': function(ev) {
						if (ev && ev.stopPropagation) ev.stopPropagation();
						setUiTheme(th.id);
						setThemePickerOpen(false);
						if (shellActionsCompact && shellActionsOpen)
							setShellActionsOpen(false);
					}
				}, [
					E('span', { 'class': 'obs-theme-pop-swatches', 'aria-hidden': 'true' }, swEls),
					E('span', { 'class': 'obs-theme-pop-name' }, label),
					E('span', { 'style': 'font-size:var(--obs-text-2xs);color:var(--obs-text3);opacity:0.8;flex:none;', 'aria-hidden': 'true' }, modeTxt),
					E('span', { 'class': 'obs-theme-pop-check', 'aria-hidden': 'true' }, icons.svg('check', { size: 13 }))
				]);
			}))
		]);
var themePickerEl = E('div', { 'class': 'obs-theme-picker' }, [themeTriggerBtn, themePopEl]);

function syncThemeSwitcher() {
			var norm = styles.normalizeThemeId ? styles.normalizeThemeId(state.uiTheme) : (state.uiTheme || 'calm-slate');
			var meta = styles.getThemeMeta
				? styles.getThemeMeta(norm)
				: ((styles.THEMES || []).filter(function(t) { return t.id === norm; })[0] || null);
			var dotColor = (meta && meta.swatches && meta.swatches[1]) ? meta.swatches[1] : 'var(--obs-cyan)';
			themeDotEl.style.background = dotColor;
			themeTriggerLblEl.textContent = (meta && (meta.shortName || meta.name)) ? (meta.shortName || meta.name) : norm;
			themeTriggerBtn.title = 'Тема: ' + ((meta && meta.name) || norm);
			var items = themePopEl.querySelectorAll('[data-theme-id]');
			for (var i = 0; i < items.length; i++) {
				var tid = items[i].getAttribute('data-theme-id');
				items[i].setAttribute('aria-checked', tid === norm ? 'true' : 'false');
				if (tid === 'openwrt' && styles.getThemeMeta) {
					var owMeta = styles.getThemeMeta('openwrt');
					var swEls = items[i].querySelectorAll ? items[i].querySelectorAll('.obs-theme-pop-swatches i') : [];
					if (owMeta && owMeta.swatches && swEls && swEls.length) {
						for (var si = 0; si < swEls.length && si < owMeta.swatches.length; si++) {
							swEls[si].style.background = owMeta.swatches[si];
						}
					}
				}
			}
		}

function setThemePickerOpen(open, opts) {
			opts = opts || {};
			themePickerOpen = !!open;
			themePopEl.hidden = !themePickerOpen;
			themeTriggerBtn.setAttribute('aria-expanded', themePickerOpen ? 'true' : 'false');
			themeTriggerBtn.setAttribute('aria-pressed', themePickerOpen ? 'true' : 'false');
			if (!themePickerOpen && opts.focusTrigger && typeof themeTriggerBtn.focus === 'function')
				themeTriggerBtn.focus();
		}

syncThemeSwitcher();

var shellActionsMenuEl = E('div', {
			'class': 'obs-shell-actions-menu',
			'id': 'obs-shell-actions-menu'
		}, [fsToggleBtn, themePickerEl, searchToggleBtn, refreshBtn, pauseBtn, helpBtn]);
var shellActionsEl = E('div', { 'class': 'obs-shell-actions' }, [shellActionsToggleBtn, shellActionsMenuEl]);
var shellActionsOpen = false;
var shellActionsCompact = false;
var shellActionsMedia = window.matchMedia ? window.matchMedia('(max-width: 960px)') : null;

function syncShellActions() {
			var compact = !!(shellActionsMedia && shellActionsMedia.matches);
			var focusEl = document.activeElement || null;
			var focusWasInMenu = !!(focusEl && shellActionsMenuEl.contains(focusEl));
			var focusWasOnToggle = focusEl === shellActionsToggleBtn;
			var restoreShellFocus = false;
			if (compact !== shellActionsCompact) {
				shellActionsCompact = compact;
				shellActionsOpen = false;
				restoreShellFocus = compact ? focusWasInMenu : focusWasOnToggle;
			}
			shellActionsToggleBtn.hidden = !shellActionsCompact;
			shellActionsToggleBtn.style.display = shellActionsCompact ? '' : 'none';
			shellActionsMenuEl.hidden = shellActionsCompact && !shellActionsOpen;
			shellActionsMenuEl.style.display = (shellActionsCompact && !shellActionsOpen) ? 'none' : '';
			shellActionsToggleBtn.setAttribute('aria-expanded', shellActionsOpen ? 'true' : 'false');
			shellActionsToggleBtn.setAttribute('aria-label', shellActionsOpen ? 'Закрыть действия Observatory' : 'Открыть действия Observatory');
			setButtonIconLabel(shellActionsToggleBtn, shellActionsOpen ? 'close' : 'menu', 'Действия');
			if (restoreShellFocus) {
				var nextFocusEl = shellActionsCompact ? shellActionsToggleBtn : shellActionsMenuEl.querySelector('button');
				if (nextFocusEl && typeof nextFocusEl.focus === 'function') nextFocusEl.focus();
			}
		}

function setShellActionsOpen(open, opts) {
			opts = opts || {};
			shellActionsOpen = shellActionsCompact && !!open;
			if (!shellActionsOpen && themePickerOpen) setThemePickerOpen(false);
			syncShellActions();
			if (!shellActionsOpen && opts.focusToggle && typeof shellActionsToggleBtn.focus === 'function')
				shellActionsToggleBtn.focus();
		}

shellActionsMenuEl.addEventListener('click', function(ev) {
			if (!shellActionsCompact || !shellActionsOpen) return;
			var el = ev ? ev.target : null;
			if (el && themePickerEl.contains(el)) return;
			while (el && el !== shellActionsMenuEl) {
				if (String(el.tagName || '').toUpperCase() === 'BUTTON') {
					setShellActionsOpen(false, { focusToggle: true });
					return;
				}
				el = el.parentNode;
			}
		});

syncFsToggleBtn();
setButtonIconLabel(searchToggleBtn, 'search', 'Поиск /');
setButtonIconLabel(refreshBtn, 'refresh', 'Обновить');
syncPauseBtn();
setButtonIconLabel(helpBtn, 'help', '?');
syncShellActions();

function directLuciMenuChild(el, tagName) {
			if (!el) return null;
			for (var i = 0; i < el.children.length; i++) {
				if (el.children[i].tagName === tagName) return el.children[i];
			}
			return null;
		}

function prepareLuciMenu(menu) {
			menu.id = 'obs-luci-menu';
			menu.className = 'obs-luci-menu';
			menu.removeAttribute('style');
			var idNodes = menu.querySelectorAll('[id]');
			for (var i = 0; i < idNodes.length; i++) idNodes[i].removeAttribute('id');
			var onclickNodes = menu.querySelectorAll('[onclick]');
			for (var j = 0; j < onclickNodes.length; j++) onclickNodes[j].removeAttribute('onclick');
			var items = menu.querySelectorAll('li');
			for (var k = 0; k < items.length; k++) {
				var item = items[k];
				var link = directLuciMenuChild(item, 'A');
				var submenu = directLuciMenuChild(item, 'UL');
				if (!link || !submenu) continue;
				item.classList.add('has-submenu');
				link.setAttribute('aria-haspopup', 'true');
				link.setAttribute('aria-expanded', 'false');
			}
			return menu;
		}

function buildFallbackLuciMenu() {
			var defs = [
				{ label: 'Observatory', path: 'observatory', active: true },
				{ label: 'Status', path: 'status/overview', children: [
					{ label: 'Overview', path: 'status/overview' },
					{ label: 'Realtime', path: 'status/realtime' }
				] },
				{ label: 'System', path: 'system/system', children: [
					{ label: 'System', path: 'system/system' },
					{ label: 'Administration', path: 'system/admin' },
					{ label: 'Software', path: 'system/opkg' },
					{ label: 'Backup / Flash', path: 'system/flash' }
				] },
				{ label: 'Services', path: 'services' },
				{ label: 'Network', path: 'network/network', children: [
					{ label: 'Interfaces', path: 'network/network' },
					{ label: 'Wireless', path: 'network/wireless' },
					{ label: 'DHCP / DNS', path: 'network/dhcp' },
					{ label: 'Firewall', path: 'network/firewall' }
				] },
				{ label: 'Log out', path: 'logout' }
			];
			return prepareLuciMenu(E('ul', {}, defs.map(function(def) {
				var link = E('a', {
					'href': luciAdminHref + def.path,
					'aria-current': def.active ? 'page' : null
				}, def.label);
				return E('li', { 'class': (def.active ? 'active ' : '') + (def.children ? 'dropdown' : '') }, utils.notNull([
					link,
					def.children ? E('ul', { 'class': 'dropdown-menu' }, def.children.map(function(child) {
						return E('li', {}, E('a', { 'href': luciAdminHref + child.path }, child.label));
					})) : null
				]));
			})));
		}

function closeLuciMenus(exceptItem) {
			if (!luciNavHostEl) return;
			var openItems = luciNavHostEl.querySelectorAll('li.obs-open');
			for (var i = 0; i < openItems.length; i++) {
				if (openItems[i] === exceptItem) continue;
				openItems[i].classList.remove('obs-open');
				var link = directLuciMenuChild(openItems[i], 'A');
				if (link) link.setAttribute('aria-expanded', 'false');
			}
		}

function syncLuciNavigation() {
			if (!luciNavHostEl || typeof document === 'undefined') return false;
			applyNativeLuciFontToBar();
			var nativeMenu = document.querySelector('header #topmenu') || document.querySelector('#topmenu') || document.querySelector('body > header ul.nav');
			if (nativeMenu && !root.contains(nativeMenu) && nativeMenu.children.length) {
				var clone = prepareLuciMenu(nativeMenu.cloneNode(true));
				luciNavHostEl.replaceChildren(clone);
				luciNavHostEl.setAttribute('data-source', 'native');
				if (luciNavObserver) {
					luciNavObserver.disconnect();
					luciNavObserver = null;
				}
				if (typeof syncLuciBarNativeAlignment === 'function') syncLuciBarNativeAlignment();
				return true;
			}
			if (!luciNavHostEl.querySelector('ul')) {
				luciNavHostEl.appendChild(buildFallbackLuciMenu());
				luciNavHostEl.setAttribute('data-source', 'fallback');
			}
			if (nativeMenu && typeof MutationObserver !== 'undefined' && !luciNavObserver) {
				luciNavObserver = new MutationObserver(function() { syncLuciNavigation(); });
				luciNavObserver.observe(nativeMenu, { childList: true, subtree: true });
			}
			if (typeof syncLuciBarNativeAlignment === 'function') syncLuciBarNativeAlignment();
			return false;
		}

function cleanupLuciNavigation() {
	if (luciNavObserver) {
		luciNavObserver.disconnect();
		luciNavObserver = null;
	}
	if (luciNavOutsideClick) {
		document.removeEventListener('click', luciNavOutsideClick);
		luciNavOutsideClick = null;
	}
	if (luciNavEscapeKey) {
		document.removeEventListener('keydown', luciNavEscapeKey);
		luciNavEscapeKey = null;
	}
}

luciNavHostEl = E('nav', {
			'class': 'obs-luci-nav',
			'id': 'obs-luci-nav',
			'aria-label': 'Меню LuCI'
		}, []);
luciNavHostEl.addEventListener('click', function(ev) {
			var link = ev.target;
			while (link && link !== luciNavHostEl && link.tagName !== 'A') link = link.parentNode;
			if (!link || link === luciNavHostEl) return;
			var item = link.parentNode;
			var submenu = directLuciMenuChild(item, 'UL');
			if (!submenu) {
				closeLuciMenus();
				return;
			}
			var wasOpen = item.classList.contains('obs-open');
			closeLuciMenus(item);
			if (!wasOpen) {
				ev.preventDefault();
				item.classList.add('obs-open');
				link.setAttribute('aria-expanded', 'true');
			} else if (!link.getAttribute('href') || link.getAttribute('href') === '#') {
				ev.preventDefault();
				closeLuciMenus();
			}
		});
luciNavOutsideClick = function(ev) {
			if (luciNavHostEl && !luciNavHostEl.contains(ev.target)) closeLuciMenus();
		};
luciNavEscapeKey = function(ev) {
			if (ev.key === 'Escape') {
				closeLuciMenus();
				try {
					if (document.activeElement && luciNavHostEl && luciNavHostEl.contains(document.activeElement) && typeof document.activeElement.blur === 'function')
						document.activeElement.blur();
				} catch (e) {}
			}
		};
document.addEventListener('click', luciNavOutsideClick);
document.addEventListener('keydown', luciNavEscapeKey);
syncLuciNavigation();

var luciRightEl = E('div', { 'class': 'obs-luci-right pull-right', 'id': 'obs-luci-indicators' }, []);
var luciHomeEl = E('a', {
				'class': 'brand obs-luci-home',
				'href': luciAdminHref + 'status/overview',
				'title': 'Открыть обзор OpenWrt LuCI'
			}, [
				E('span', { 'class': 'obs-luci-dot', 'aria-hidden': 'true' }),
				luciHostEl
			]);
var luciBarEl = E('div', { 'class': 'obs-luci-bar' }, [
			luciHomeEl,
			luciNavHostEl,
			luciRightEl
		]);
applyNativeLuciFontToBar();

var observatoryLogoSvgEl = svgEl('svg', { 'class': 'obs-brand-mark', 'viewBox': '0 0 46 46', 'aria-hidden': 'true' }, [
			// Outer celestial horizon arc behind the dome
			svgEl('path', {
				d: 'M3.2 28.4 A18 18 0 0 1 28.9 13.8',
				fill: 'none',
				style: 'stroke:var(--obs-line2)',
				'stroke-width': '1.2',
				'stroke-linecap': 'round'
			}),
			// Observatory dome translucent accent fill (cx=21, cy=30, r=13)
			svgEl('path', {
				d: 'M8 30 A13 13 0 0 1 34 30 Z',
				style: 'fill:var(--obs-cyan);fill-opacity:0.12'
			}),
			// Subtle structural dome rib & curved dome shutter opening arch
			svgEl('path', {
				d: 'M20 17.1 A13 13 0 0 0 15.5 30',
				fill: 'none',
				style: 'stroke:var(--obs-cyan);stroke-opacity:0.35',
				'stroke-width': '1'
			}),
			svgEl('path', {
				d: 'M21 17.0 C24.5 19.5 26 24.5 26 30',
				fill: 'none',
				style: 'stroke:var(--obs-cyan);stroke-opacity:0.65',
				'stroke-width': '1.15',
				'stroke-linecap': 'round'
			}),
			// Crisp outer observatory dome contour
			svgEl('path', {
				d: 'M8 30 A13 13 0 0 1 34 30',
				fill: 'none',
				style: 'stroke:var(--obs-cyan)',
				'stroke-width': '1.6',
				'stroke-linecap': 'round'
			}),
			// Refractor telescope tube emerging diagonally up-right through dome shutter
			svgEl('polygon', {
				points: '21.0,23.0 30.0,14.0 33.0,17.0 24.0,26.0',
				style: 'fill:var(--obs-bg1);stroke:var(--obs-text)',
				'stroke-width': '1.5',
				'stroke-linejoin': 'round'
			}),
			// Telescope front objective lens ring / dew shield
			svgEl('polygon', {
				points: '29.8,13.8 31.1,12.5 34.5,15.9 33.2,17.2',
				style: 'fill:var(--obs-cyan);fill-opacity:0.22;stroke:var(--obs-cyan)',
				'stroke-width': '1.4',
				'stroke-linejoin': 'round'
			}),
			// Architectural dome cornice ring + cylindrical observatory tower drum + stepped plinth (y: 30..40)
			svgEl('rect', {
				x: '7', y: '30', width: '28', height: '2.2', rx: '1',
				style: 'fill:var(--obs-bg1);stroke:var(--obs-text2)',
				'stroke-width': '1.25'
			}),
			svgEl('rect', {
				x: '9.5', y: '32.2', width: '23', height: '5.6',
				style: 'fill:var(--obs-bg1);stroke:var(--obs-text2)',
				'stroke-width': '1.25'
			}),
			svgEl('line', { x1: '15', y1: '32.8', x2: '15', y2: '37.2', style: 'stroke:var(--obs-line2)', 'stroke-width': '1' }),
			svgEl('line', { x1: '21', y1: '33.6', x2: '21', y2: '37.2', style: 'stroke:var(--obs-line2)', 'stroke-width': '1.2' }),
			svgEl('line', { x1: '27', y1: '32.8', x2: '27', y2: '37.2', style: 'stroke:var(--obs-line2)', 'stroke-width': '1' }),
			svgEl('rect', {
				x: '6.5', y: '37.8', width: '29', height: '2.6', rx: '0.8',
				style: 'fill:var(--obs-bg1);stroke:var(--obs-line2)',
				'stroke-width': '1.25'
			}),
			svgEl('line', {
				x1: '3.5', y1: '40.5', x2: '42.5', y2: '40.5',
				style: 'stroke:var(--obs-line2)',
				'stroke-width': '1.2',
				'stroke-linecap': 'round'
			}),
			// Sharp 4-point celestial star at upper-right + 2 subtle pinprick stars
			svgEl('path', {
				'class': 'obs-star-main',
				d: 'M36.5 5.3 L37.55 8.45 L40.7 9.5 L37.55 10.55 L36.5 13.7 L35.45 10.55 L32.3 9.5 L35.45 8.45 Z',
				style: 'fill:var(--obs-cyan)'
			}),
			svgEl('circle', { cx: '10.5', cy: '11.5', r: '1.2', style: 'fill:var(--obs-mint)' }),
			svgEl('circle', { cx: '40.5', cy: '20.5', r: '1', style: 'fill:var(--obs-text3)' })
		]);

var brandClockEl = E('div', { 'id': 'obs-brand-clock', 'class': 'obs-brand-clock obs-mono', 'aria-label': 'Текущее время' }, '--:--:--');
var brandDateEl = E('div', { 'class': 'sub obs-brand-date' }, '—');

var hsUptimeEl = E('span', { 'class': 'v up', 'id': 'obs-hs-uptime' }, '—');
var hsLoadEl = E('span', { 'class': 'v', 'id': 'obs-hs-load' }, '—');
var hsWanEl = E('span', { 'class': 'v up', 'id': 'obs-hs-wan' }, '—');
var hsMemEl = E('span', { 'class': 'v', 'id': 'obs-hs-mem' }, '—');

var appHeaderEl = E('div', { 'class': 'obs-app-header', 'id': 'obs-top', 'role': 'banner' }, [
			E('div', { 'class': 'obs-brand' }, [
				observatoryLogoSvgEl,
				E('div', {}, [
					brandClockEl,
					brandDateEl
				])
			]),
			E('div', { 'class': 'obs-header-stats' }, [
				E('div', { 'class': 'obs-hstat' }, [E('span', { 'class': 'obs-label' }, 'аптайм'), hsUptimeEl]),
				E('div', { 'class': 'obs-hstat' }, [E('span', { 'class': 'obs-label' }, 'нагрузка'), hsLoadEl]),
				E('div', { 'class': 'obs-hstat' }, [E('span', { 'class': 'obs-label' }, 'wan'), hsWanEl]),
				E('div', { 'class': 'obs-hstat' }, [E('span', { 'class': 'obs-label' }, 'память'), hsMemEl])
			])
		]);

function syncHeaderPlacement() {
			var targetHost = (state.obsFullscreen !== false) ? luciRightEl : appHeaderEl;
			if (targetHost && shellActionsEl && shellActionsEl.parentNode !== targetHost) {
				targetHost.appendChild(shellActionsEl);
			}
			if (typeof syncLuciBarNativeAlignment === 'function') {
				syncLuciBarNativeAlignment();
				if (typeof requestAnimationFrame === 'function') {
					requestAnimationFrame(function() { syncLuciBarNativeAlignment(); });
				}
			}
		}

function cleanupNativeHeaderAria(hdr) {
			if (typeof document !== 'undefined' && document.body && document.body.style) {
				try { document.body.style.removeProperty('--obs-sb-w'); } catch (e) {}
			}
			if (!hdr) return;
			try {
				hdr.removeAttribute('aria-hidden');
				if ('inert' in hdr) hdr.inert = false;
				else hdr.removeAttribute('inert');
				if (hdr.style) hdr.style.right = '';
			} catch (e) {}
		}

function clearLuciBarNativeAlignment() {
			if (!luciBarEl) return;
			if (luciBarEl.classList) {
				luciBarEl.classList.remove('obs-native-aligned');
				luciBarEl.classList.remove('obs-compact-actions');
			}
			if (luciBarEl.style) {
				luciBarEl.style.height = '';
				luciBarEl.style.minHeight = '';
			}
			if (luciHomeEl) {
				if (luciHomeEl.classList) luciHomeEl.classList.remove('obs-home-compact', 'obs-home-dot-only');
				if (luciHomeEl.style) {
					luciHomeEl.style.left = '';
					luciHomeEl.style.fontFamily = '';
					luciHomeEl.style.fontSize = '';
					luciHomeEl.style.fontWeight = '';
					luciHomeEl.style.letterSpacing = '';
					luciHomeEl.style.lineHeight = '';
				}
			}
			if (luciNavHostEl && luciNavHostEl.style) {
				luciNavHostEl.style.left = '';
			}
			if (luciNavHostEl) {
				var clearItems = luciNavHostEl.querySelectorAll('.obs-luci-menu > li');
				for (var ci = 0; ci < clearItems.length; ci++) {
					var cli = clearItems[ci];
					cli.style.width = '';
					cli.style.marginLeft = '';
					cli.style.flex = '';
					var cla = directLuciMenuChild(cli, 'A');
					if (cla && cla.style) {
						cla.style.width = '';
						cla.style.boxSizing = '';
						cla.style.paddingLeft = '';
						cla.style.paddingRight = '';
						cla.style.fontFamily = '';
						cla.style.fontSize = '';
						cla.style.fontWeight = '';
						cla.style.letterSpacing = '';
					}
				}
			}
		}

function normalizeNavLabel(el) {
			if (!el) return '';
			return String(el.textContent || '').replace(/[\u25be\u25bc\s]+/g, ' ').trim();
		}

function syncLuciBarNativeAlignment() {
			if (typeof document === 'undefined' || typeof window === 'undefined') return;
			var nativeFontInfo = applyNativeLuciFontToBar();
			var nativeHdr = detectNativeTopHeader();
			if (!nativeHdr || !luciBarEl || !luciBarEl.isConnected || state.obsFullscreen === false) {
				cleanupNativeHeaderAria(nativeHdr);
				clearLuciBarNativeAlignment();
				return;
			}
			try {
				nativeHdr.setAttribute('aria-hidden', 'true');
				if ('inert' in nativeHdr) nativeHdr.inert = true;
				else nativeHdr.setAttribute('inert', '');
			} catch (e) {}

			clearLuciBarNativeAlignment();
			var rootSbW = (root && root.offsetWidth && root.clientWidth) ? Math.max(0, Math.round(root.offsetWidth - root.clientWidth)) : 0;
			var deRect = (document.documentElement && document.documentElement.getBoundingClientRect) ? document.documentElement.getBoundingClientRect() : null;
			var deAlreadyHasGutter = !!(deRect && rootSbW > 0 && (window.innerWidth - deRect.width) >= Math.max(1, rootSbW - 1));
			var osSbW = (!deAlreadyHasGutter && rootSbW > 0) ? rootSbW : 0;
			if (document.body && document.body.style) {
				document.body.style.setProperty('--obs-sb-w', osSbW + 'px');
			}

			var barRect = luciBarEl.getBoundingClientRect();
			if (!barRect || barRect.width <= 0) return;

			var natBrand = nativeHdr.querySelector('a.brand, .brand');
			var natNav = nativeHdr.querySelector('#topmenu, ul.nav, .nav');
			var natLis = [];
			if (natNav && natNav.children) {
				for (var ni = 0; ni < natNav.children.length; ni++) {
					if (natNav.children[ni].tagName === 'LI') natLis.push(natNav.children[ni]);
				}
			}
			if (!natNav || !natLis.length) return;

			var hdrRect = nativeHdr.getBoundingClientRect();
			var navRect = natNav.getBoundingClientRect();
			var brandRect = natBrand ? natBrand.getBoundingClientRect() : null;
			if (!navRect || navRect.width <= 0) return;

			var natBrandCS = natBrand ? window.getComputedStyle(natBrand) : null;
			var brandVisible = !!(natBrand && brandRect && brandRect.width > 0 && brandRect.height > 0 && natBrandCS && natBrandCS.display !== 'none');
			var brandPadL = natBrandCS ? (parseFloat(natBrandCS.paddingLeft) || 0) : 0;
			var brandTextLeft = brandVisible ? (brandRect.left + brandPadL - barRect.left) : null;
			var navLeft = navRect.left - barRect.left;
			var navRight = navRect.right - barRect.left;

			var clockRightLocal = 0;
			var rightRect = luciRightEl ? luciRightEl.getBoundingClientRect() : null;
			var rightLeftLocal = rightRect ? (rightRect.left - barRect.left) : barRect.width;

			if (navRight + 14 > rightLeftLocal && luciBarEl.classList) {
				luciBarEl.classList.add('obs-compact-actions');
				rightRect = luciRightEl ? luciRightEl.getBoundingClientRect() : null;
				rightLeftLocal = rightRect ? (rightRect.left - barRect.left) : barRect.width;
			}
			if (navRight + 12 > rightLeftLocal) {
				clearLuciBarNativeAlignment();
				return;
			}

			var homeMode = 'hidden';
			var homeLeftPx = 0;
			if (brandVisible) {
				homeLeftPx = brandTextLeft;
				if ((homeLeftPx - 16) < clockRightLocal + 10 || (brandRect.right - barRect.left) > navLeft + 2) {
					clearLuciBarNativeAlignment();
					return;
				}
				homeMode = 'native';
			} else if (luciHomeEl) {
				if (luciHomeEl.classList) luciHomeEl.classList.add('obs-home-compact');
				var homeRect = luciHomeEl.getBoundingClientRect();
				var compactHomeW = (homeRect && homeRect.width > 0) ? homeRect.width : 82;
				if (navLeft - compactHomeW - 14 >= clockRightLocal + 10) {
					homeMode = 'compact';
					homeLeftPx = navLeft - compactHomeW - 14;
				} else if (navLeft - 22 >= clockRightLocal + 10) {
					homeMode = 'dot-only';
					homeLeftPx = navLeft - 20;
				} else {
					clearLuciBarNativeAlignment();
					return;
				}
			}

			if (luciBarEl.classList) luciBarEl.classList.add('obs-native-aligned');
			if (hdrRect && hdrRect.height >= 34 && hdrRect.height <= 64 && luciBarEl.style) {
				var targetH = Math.round(hdrRect.height) + 'px';
				luciBarEl.style.height = targetH;
				luciBarEl.style.minHeight = targetH;
			}

			if (luciHomeEl && luciHomeEl.style) {
				if (homeMode === 'native') {
					if (luciHomeEl.classList) luciHomeEl.classList.remove('obs-home-compact', 'obs-home-dot-only');
					luciHomeEl.style.left = homeLeftPx.toFixed(1) + 'px';
					if (natBrandCS) {
						luciHomeEl.style.fontFamily = natBrandCS.fontFamily;
						if (natBrandCS.fontFamily) luciHomeEl.style.setProperty('--obs-luci-native-font', natBrandCS.fontFamily);
						luciHomeEl.style.fontSize = natBrandCS.fontSize;
						luciHomeEl.style.fontWeight = natBrandCS.fontWeight;
						luciHomeEl.style.letterSpacing = natBrandCS.letterSpacing;
						luciHomeEl.style.lineHeight = natBrandCS.lineHeight;
					}
				} else if (homeMode === 'compact') {
					if (luciHomeEl.classList) {
						luciHomeEl.classList.add('obs-home-compact');
						luciHomeEl.classList.remove('obs-home-dot-only');
					}
					luciHomeEl.style.left = homeLeftPx.toFixed(1) + 'px';
				} else if (homeMode === 'dot-only') {
					if (luciHomeEl.classList) luciHomeEl.classList.add('obs-home-compact', 'obs-home-dot-only');
					luciHomeEl.style.left = homeLeftPx.toFixed(1) + 'px';
				}
			}

			if (luciNavHostEl && luciNavHostEl.style) {
				luciNavHostEl.style.left = navLeft.toFixed(1) + 'px';
			}

			var ourMenu = luciNavHostEl ? luciNavHostEl.querySelector('.obs-luci-menu') : null;
			var ourLis = [];
			if (ourMenu && ourMenu.children) {
				for (var oi = 0; oi < ourMenu.children.length; oi++) {
					if (ourMenu.children[oi].tagName === 'LI') ourLis.push(ourMenu.children[oi]);
				}
			}

			var prevNatRight = navRect.left;
			for (var i = 0; i < ourLis.length; i++) {
				var ourLi = ourLis[i];
				var ourLink = directLuciMenuChild(ourLi, 'A');
				var ourLabel = normalizeNavLabel(ourLink);
				var matchedNatLi = null;
				if (ourLabel) {
					for (var j = 0; j < natLis.length; j++) {
						var nl = directLuciMenuChild(natLis[j], 'A');
						if (normalizeNavLabel(nl) === ourLabel) {
							matchedNatLi = natLis[j];
							break;
						}
					}
				}
				if (!matchedNatLi && i < natLis.length) matchedNatLi = natLis[i];
				if (!matchedNatLi) continue;

				var matchedNatLink = directLuciMenuChild(matchedNatLi, 'A');
				var natLiRect = matchedNatLi.getBoundingClientRect();
				if (natLiRect && natLiRect.width > 0) {
					var gapLeft = natLiRect.left - prevNatRight;
					ourLi.style.width = natLiRect.width.toFixed(1) + 'px';
					ourLi.style.marginLeft = (Math.abs(gapLeft) > 0.2) ? (gapLeft.toFixed(1) + 'px') : '0px';
					ourLi.style.flex = '0 0 auto';
					prevNatRight = natLiRect.right;
				}
				var nlCS = null;
				if (ourLink && matchedNatLink) {
					nlCS = window.getComputedStyle(matchedNatLink);
					ourLink.style.width = '100%';
					ourLink.style.boxSizing = 'border-box';
					ourLink.style.paddingLeft = nlCS.paddingLeft;
					ourLink.style.paddingRight = nlCS.paddingRight;
					ourLink.style.fontFamily = nlCS.fontFamily;
					if (nlCS.fontFamily) ourLink.style.setProperty('--obs-luci-native-font', nlCS.fontFamily);
					ourLink.style.fontSize = nlCS.fontSize;
					ourLink.style.fontWeight = nlCS.fontWeight;
					ourLink.style.letterSpacing = nlCS.letterSpacing;
				}
				var ourDd = ourLi.querySelector('.dropdown-menu');
				if (ourDd) {
					var natDdLink = matchedNatLi.querySelector('.dropdown-menu a');
					var natDdCS = natDdLink ? window.getComputedStyle(natDdLink) : null;
					var ddFontFamily = (natDdCS && natDdCS.fontFamily) ||
						(nativeFontInfo && nativeFontInfo.dropdownFontFamily) ||
						(nlCS && nlCS.fontFamily) ||
						(nativeFontInfo && nativeFontInfo.fontFamily) ||
						DEFAULT_NATIVE_LUCI_FONT;
					var ddFontSize = (natDdCS && natDdCS.fontSize) || (nativeFontInfo && nativeFontInfo.dropdownFontSize) || '';
					var ddLineHeight = (natDdCS && natDdCS.lineHeight) || (nativeFontInfo && nativeFontInfo.dropdownLineHeight) || '';
					if (ourDd.style) {
						ourDd.style.fontFamily = ddFontFamily;
						ourDd.style.setProperty('--obs-luci-native-font', ddFontFamily);
					}
					var ourDdLinks = ourDd.querySelectorAll('a');
					for (var di = 0; di < ourDdLinks.length; di++) {
						if (ourDdLinks[di] && ourDdLinks[di].style) {
							ourDdLinks[di].style.fontFamily = ddFontFamily;
							ourDdLinks[di].style.setProperty('--obs-luci-native-font', ddFontFamily);
							if (ddFontSize) ourDdLinks[di].style.fontSize = ddFontSize;
							if (ddLineHeight) ourDdLinks[di].style.lineHeight = ddLineHeight;
						}
					}
				}
			}
			if (ourMenu) {
				var fallbackDdFont = (nativeFontInfo && (nativeFontInfo.dropdownFontFamily || nativeFontInfo.fontFamily)) || DEFAULT_NATIVE_LUCI_FONT;
				var allDds = ourMenu.querySelectorAll('.dropdown-menu');
				for (var ddi = 0; ddi < allDds.length; ddi++) {
					if (allDds[ddi].style && !allDds[ddi].style.fontFamily) {
						allDds[ddi].style.fontFamily = fallbackDdFont;
						allDds[ddi].style.setProperty('--obs-luci-native-font', fallbackDdFont);
					}
				}
				var allDdAs = ourMenu.querySelectorAll('.dropdown-menu a');
				for (var dai = 0; dai < allDdAs.length; dai++) {
					if (allDdAs[dai].style && !allDdAs[dai].style.fontFamily) {
						allDdAs[dai].style.fontFamily = fallbackDdFont;
						allDdAs[dai].style.setProperty('--obs-luci-native-font', fallbackDdFont);
						if (nativeFontInfo && nativeFontInfo.dropdownFontSize) allDdAs[dai].style.fontSize = nativeFontInfo.dropdownFontSize;
						if (nativeFontInfo && nativeFontInfo.dropdownLineHeight) allDdAs[dai].style.lineHeight = nativeFontInfo.dropdownLineHeight;
					}
				}
			}
		}

syncHeaderPlacement();
if (typeof document !== 'undefined' && document.fonts && document.fonts.ready) {
			document.fonts.ready.then(function() {
				if (root.isConnected) syncLuciBarNativeAlignment();
			});
		}

var unsubOpenWrtTheme = (styles.onOpenWrtThemeChange) ? styles.onOpenWrtThemeChange(function() {
			if (!root.isConnected) {
				if (unsubOpenWrtTheme) { unsubOpenWrtTheme(); unsubOpenWrtTheme = null; }
				return;
			}
			utils.invalidateThemeCache();
			syncThemeSwitcher();
			syncShellFooterTheme();
			redrawActiveCanvasesAfterLayout();
			if (state.activeTab === 'settings' && ctx && ctx.updateSettingsInPlace) ctx.updateSettingsInPlace();
		}) : null;

var errorBanner = E('div', { 'style': 'display:none;margin-bottom:var(--sm-space-3);' });

var anomalyStripEl = E('div', { 'id': 'sm-anomaly-strip', 'class': 'sm-anomaly-strip', 'style': 'display:none;' });

var tabClientsNumEl = E('span', { 'class': 'n', 'id': 'obs-tab-n-clients' }, '0');
var tabConnsNumEl = E('span', { 'class': 'n', 'id': 'obs-tab-n-conns' }, '0');

var tabsDef = [
			{ id: 'dashboard', label: 'Обзор' },
			{ id: 'topology', label: 'Топология' },
			{ id: 'clients', label: 'Клиенты', badge: tabClientsNumEl },
			{ id: 'connections', label: 'Соединения', badge: tabConnsNumEl },
			{ id: 'proxy', label: 'Proxy' },
			{ id: 'vpn', label: 'VPN' },
			{ id: 'dns', label: 'DNS' },
			{ id: 'firewall', label: 'Фаервол и QoS' },
			{ id: 'settings', label: 'Настройки' }
		];

var tabEls = {};
var rangeChipEls = {};
var rangeChipsDef = [
			{ id: 'live', label: 'live' },
			{ id: '1h', label: '1ч' },
			{ id: '24h', label: '24ч' },
			{ id: '7d', label: '7д' }
		];

var rangeChipsWrapEl = E('div', { 'class': 'obs-range-chips obs-range-row', 'id': 'obs-range-chips', 'role': 'group', 'aria-label': 'Диапазон времени' }, rangeChipsDef.map(function(rg) {
			var chip = E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'data-range': rg.id,
				'aria-pressed': savedObsRange === rg.id ? 'true' : 'false',
				'click': function() { setObsRange(rg.id); }
			}, rg.label);
			rangeChipEls[rg.id] = chip;
			return chip;
		}));

function onTabListKeyDown(ev, tabIndex) {
			if (!ev) return;
			var nextIndex = null;
			if (ev.key === 'ArrowRight') nextIndex = (tabIndex + 1) % tabsDef.length;
			else if (ev.key === 'ArrowLeft') nextIndex = (tabIndex - 1 + tabsDef.length) % tabsDef.length;
			else if (ev.key === 'Home') nextIndex = 0;
			else if (ev.key === 'End') nextIndex = tabsDef.length - 1;
			if (nextIndex === null) return;
			if (ev.preventDefault) ev.preventDefault();
			var nextTabId = tabsDef[nextIndex].id;
			switchTab(nextTabId);
			if (tabEls[nextTabId] && typeof tabEls[nextTabId].focus === 'function')
				tabEls[nextTabId].focus();
		}

var navEl = E('nav', { 'class': 'obs-tabs obs-tabs-row', 'role': 'tablist', 'aria-label': 'Разделы Observatory' }, tabsDef.map(function(t, tabIndex) {
			var children = [t.label];
			if (t.badge) children.push(t.badge);
			var btn = E('button', {
				'type': 'button',
				'class': 'obs-tab',
				'role': 'tab',
				'aria-selected': state.activeTab === t.id ? 'true' : 'false',
				'tabindex': state.activeTab === t.id ? '0' : '-1',
				'data-tab': t.id,
				'click': function(ev) {
					if (ev && ev.preventDefault) ev.preventDefault();
					switchTab(t.id);
				},
				'keydown': function(ev) { onTabListKeyDown(ev, tabIndex); }
			}, children);
			tabEls[t.id] = btn;
			return btn;
		}));
var navigationEl = E('div', { 'class': 'obs-navigation' }, [navEl, rangeChipsWrapEl]);

var tickerTrackEl = E('div', { 'class': 'obs-ticker-track', 'id': 'obs-ticker-track' });
var tickerEl = E('div', {
			'class': 'obs-ticker',
			'aria-label': 'Лента событий',
			'style': state.showTicker === false ? 'display:none;' : ''
		}, [tickerTrackEl]);

var ctxSearchIn = E('input', {
			'id': 'sm-ctx-search',
			'type': 'text',
			'class': 'sm-input obs-inp sm-ctx-search',
			'placeholder': 'Поиск по всем вкладкам: IP, MAC, имя устройства, домен, сервис/порт, Clash rule...',
			'value': state.search
		});

var ctxPillsEl = E('div', { 'class': 'sm-ctx-pills' });

var ctxBarEl = E('div', { 'id': 'sm-ctx-bar', 'class': 'sm-ctx-bar' }, [ctxSearchIn, ctxPillsEl]);

var contentEl = E('div');
var footerMetaEl = E('span', {}, 'ожидание данных телеметрии...');
var footerThemeEl = E('span', { 'class': 'rt' }, '');
syncShellFooterTheme();

var footerEl = E('footer', { 'class': 'obs-footer' }, [
			E('span', {}, 'luci-app-observatory · живая телеметрия OpenWrt'),
			footerMetaEl,
			footerThemeEl
		]);

var mainWrapEl = E('main', { 'class': 'obs-main' }, [
			ctxBarEl,
			errorBanner,
			anomalyStripEl,
			contentEl,
			footerEl
		]);

var drawerHostEl = E('div', { 'id': 'sm-drawer-host' });

function formatBrandDate(d) {
			var p2 = function(n) { return (n < 10 ? '0' : '') + n; };
			try {
				var formatted = d.toLocaleDateString('ru-RU', {
					weekday: 'short',
					day: 'numeric',
					month: 'long',
					year: 'numeric'
				});
				if (formatted) {
					formatted = formatted.replace(/\s*г\.?\s*$/i, '');
					return formatted.charAt(0).toUpperCase() + formatted.slice(1);
				}
			} catch (e) {}
			return p2(d.getDate()) + '.' + p2(d.getMonth() + 1) + '.' + d.getFullYear();
		}

function updateShellClock() {
			var d = new Date();
			var p2 = function(n) { return (n < 10 ? '0' : '') + n; };
			if (brandClockEl) {
				brandClockEl.textContent = p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds());
			}
			if (brandDateEl) {
				brandDateEl.textContent = formatBrandDate(d);
			}
		}
updateShellClock();
var fsCleanupObs = null;
var shellClockTimer = setInterval(function() {
			if (!root.isConnected) {
				clearInterval(shellClockTimer);
				shellClockTimer = null;
				if (document && document.documentElement) document.documentElement.classList.remove('obs-fs-active', 'obs-fullscreen', 'obs-anim-off');
				if (document && document.body) document.body.classList.remove('obs-fs-active', 'obs-fullscreen', 'obs-anim-off');
				if (unsubOpenWrtTheme) { unsubOpenWrtTheme(); unsubOpenWrtTheme = null; }
				removeShellActionsMediaListener();
				cleanupNativeHeaderMetrics();
				cleanupNativeHeaderAria(detectNativeTopHeader());
				clearLuciBarNativeAlignment();
				cleanupLuciNavigation();
				if (fsCleanupObs) { fsCleanupObs.disconnect(); fsCleanupObs = null; }
				return;
			}
			nativeHeaderMounted = true;
			updateShellClock();
		}, 1000);

if (typeof MutationObserver !== 'undefined') {
			var attachFsCleanupObs = function(attempt) {
				if (fsCleanupObs) return;
				if (root.parentNode) {
					nativeHeaderMounted = true;
					syncNativeHeaderMetrics();
					syncLuciNavigation();
					syncLuciBarNativeAlignment();
					fsCleanupObs = new MutationObserver(function() {
						if (!root.isConnected) {
							if (document.documentElement) document.documentElement.classList.remove('obs-fs-active', 'obs-fullscreen', 'obs-anim-off');
							if (document.body) document.body.classList.remove('obs-fs-active', 'obs-fullscreen', 'obs-anim-off');
							if (unsubOpenWrtTheme) { unsubOpenWrtTheme(); unsubOpenWrtTheme = null; }
							if (shellClockTimer) { clearInterval(shellClockTimer); shellClockTimer = null; }
							removeShellActionsMediaListener();
							cleanupNativeHeaderMetrics();
							cleanupNativeHeaderAria(detectNativeTopHeader());
							clearLuciBarNativeAlignment();
							cleanupLuciNavigation();
							fsCleanupObs.disconnect();
							fsCleanupObs = null;
						}
					});
					fsCleanupObs.observe(root.parentNode, { childList: true });
				} else if (attempt < 20) {
					setTimeout(function() { attachFsCleanupObs(attempt + 1); }, 50);
				}
			};
			setTimeout(function() { attachFsCleanupObs(0); }, 0);
		}

function buildShortcutKbdGroup(keys) {
			var out = [];
			for (var i = 0; i < keys.length; i++) {
				if (i > 0)
					out.push(E('span', { 'class': 'sm-text-muted', 'style': 'margin:0 3px;font-size:var(--obs-text-xs);' }, '–'));
				out.push(E('kbd', { 'class': 'sm-kbd' }, keys[i]));
			}
			return E('span', { 'style': 'display:inline-flex;align-items:center;gap:2px;flex-shrink:0;' }, out);
		}

var shortcutRowsDef = [
			{ keys: ['/'], desc: 'Открыть / сфокусироваться на поиске по всем вкладкам' },
			{ keys: ['Space'], desc: 'Пауза / продолжение live-обновления данных' },
			{ keys: ['1', '9'], desc: 'Переключение вкладок (1: Обзор … 9: Настройки)' },
			{ keys: ['r'], desc: 'Принудительное обновление текущей вкладки' },
			{ keys: ['Esc'], desc: 'Закрыть окно справки, поповер, карточку клиента или поиск' },
			{ keys: ['?'], desc: 'Показать / скрыть окно горячих клавиш' }
		];

var shortcutModalEl = E('div', {
			'id': 'sm-shortcut-modal',
			'class': 'sm-shortcut-modal',
			'role': 'dialog',
			'aria-modal': 'true',
			'aria-label': 'Горячие клавиши',
			'click': function(ev) {
				if (ev && ev.stopPropagation) ev.stopPropagation();
			}
		}, [
			E('div', {
				'style': 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding-bottom:8px;border-bottom:1px solid var(--sm-border-default);'
			}, [
				E('strong', { 'style': 'font-size:var(--obs-text-md);' }, 'Горячие клавиши'),
				E('button', {
					'type': 'button',
					'class': 'sm-btn quiet sm',
					'title': 'Закрыть (Esc)',
					'aria-label': 'Закрыть',
					'click': function() {
						closeShortcutsModal();
					}
				}, icons.svg('close', { size: 16 }))
			]),
			E('div', {}, shortcutRowsDef.map(function(row) {
				return E('div', { 'class': 'sm-shortcut-row' }, [
					E('span', {}, row.desc),
					buildShortcutKbdGroup(row.keys)
				]);
			})),
			E('div', { 'class': 'sm-caption', 'style': 'padding-top:4px;' },
				'Примечание: на холсте Топологии стрелки, + / - / 0, Enter и Space управляют камерой и узлами.')
		]);

var shortcutBackdropEl = E('div', {
			'id': 'sm-shortcut-backdrop',
			'class': 'sm-shortcut-backdrop',
			'style': 'display:none;',
			'click': function() {
				closeShortcutsModal();
			}
		}, [shortcutModalEl]);

function syncShortcutsModalDom() {
			var isOpen = !!state.shortcutsModalOpen;
			shortcutBackdropEl.style.display = isOpen ? 'flex' : 'none';
			if (ctx && ctx.ctxShortcutsBtnEl) {
				ctx.ctxShortcutsBtnEl.className = 'sm-btn quiet sm' + (isOpen ? ' is-active' : '');
				ctx.ctxShortcutsBtnEl.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
			}
		}

function openShortcutsModal() {
			state.shortcutsModalOpen = true;
			syncShortcutsModalDom();
		}

function closeShortcutsModal() {
			if (!state.shortcutsModalOpen && shortcutBackdropEl.style.display === 'none')
				return;
			state.shortcutsModalOpen = false;
			syncShortcutsModalDom();
		}

function toggleShortcutsModal() {
			state.shortcutsModalOpen = !state.shortcutsModalOpen;
			syncShortcutsModalDom();
		}

root.appendChild(luciBarEl);

root.appendChild(appHeaderEl);

root.appendChild(navigationEl);

root.appendChild(tickerEl);

root.appendChild(mainWrapEl);

root.appendChild(drawerHostEl);

root.appendChild(shortcutBackdropEl);

		var lastErrorBannerKey = '';
		var lastTickerFp = '';

		var ctx = {
			store: smStore,
			smStore: smStore,
			state: state,
			root: root,
			contentEl: contentEl,
			drawerHostEl: drawerHostEl,
			metaEl: luciBarEl,
			pauseBtn: pauseBtn,
			errorBanner: errorBanner,
			anomalyStripEl: anomalyStripEl,
			shortcutBackdropEl: shortcutBackdropEl,
			shortcutModalEl: shortcutModalEl,
			ctxSearchIn: ctxSearchIn,
			ctxPillsEl: ctxPillsEl,
			ctxBarEl: ctxBarEl,
			tabEls: tabEls,
			defaultCharts: defaultCharts,
			ubusClientsByIp: {},
			limitsSoftFetched: false,
			proxyFetchSeq: 0,
			proxyInFlight: false,
			lastChartSampleMs: 0,
			lastConntrackWsMs: 0,
			lastSlowWsMs: 0,
			lastProxyLiveSampleMs: 0,
			proxyLivePeriodMs: 1000,
			proxyLiveTimer: null,
			proxyLiveInFlight: false,
			charts: charts,
			fastSupported: true,
			lastFastOkMs: 0,
			nextFastDueMs: 0,
			fastStartedAtMs: 0,
			fastTimer: null,
			pollTimer: null,
			fastInFlight: false,
			openShortcutsModal: openShortcutsModal,
			closeShortcutsModal: closeShortcutsModal,
			toggleShortcutsModal: toggleShortcutsModal
		};

		var modCtxBar = context_bar.create(ctx);
		var modDrawer = drawer.create(ctx);
		var modTopology = tab_topology.create(ctx);
		var modDashboard = tab_dashboard.create(ctx);
		var modClients = tab_clients.create(ctx);
		var modConnections = tab_connections.create(ctx);
		var modDns = tab_dns.create(ctx);
		var modLimits = tab_limits.create(ctx);
		var modFirewall = tab_firewall.create(ctx);
		var modProxy = tab_proxy.create(ctx);
		var modVpn = tab_vpn.create(ctx);
		var modSettings = tab_settings.create(ctx);

		ctx.graphCtrl = modTopology.graphCtrl;

		ctx.rebuildGraphData = modTopology.rebuildGraphData;
		ctx.scheduleGraphRedraw = modTopology.scheduleGraphRedraw;
		ctx.drawSankey = modTopology.drawSankey;
		ctx.renderTab = renderTab;
		ctx.hasFocusedFormControl = hasFocusedFormControl;
		ctx.isFormControlFocused = hasFocusedFormControl;
		ctx.hasOpenModal = hasOpenModal;
		ctx.switchTab = switchTab;
		ctx.openSettingsPackages = function() {
			state.settingsFocusPackages = true;
			switchTab('settings');
		};
		ctx.fetchLimits = fetchLimits;
		ctx.fetchFirewallData = fetchFirewallData;
		ctx.updateContextBar = modCtxBar.updateContextBar;
		ctx.prefillClientLimit = modCtxBar.prefillClientLimit;
		ctx.getDnsStatusClass = modDns.getDnsStatusClass;
		ctx.prefillBlockDomain = modCtxBar.prefillBlockDomain;
		ctx.fetchHistory = modDashboard.fetchHistory;
		ctx.fetchProxyData = modProxy.fetchProxyData;
		ctx.fetchVpnData = modVpn.fetchVpnData;
		ctx.fetchWarpscoutStatus = modVpn.fetchWarpscoutStatus;
		ctx.matchesFilters = modCtxBar.matchesFilters;
		ctx.openEntityDrawer = modDrawer.openEntityDrawer;
		ctx.persistCharts = persistCharts;
		ctx.getChartPointsForCfg = getChartPointsForCfg;
		ctx.tryEnterNativeFullscreen = tryEnterNativeFullscreen;
		ctx.exitNativeFullscreen = exitNativeFullscreen;
		ctx.redrawActiveCanvasesAfterLayout = redrawActiveCanvasesAfterLayout;
		ctx.setUiDensity = setUiDensity;
		ctx.getChartQosLimits = getChartQosLimits;
		ctx.persistIfaceSort = persistIfaceSort;
		ctx.matchesClientGlobalFilter = modCtxBar.matchesClientGlobalFilter;
		ctx.hasAnyActiveContextFilter = modCtxBar.hasAnyActiveContextFilter;
		ctx.shouldRunChartAnim = shouldRunChartAnim;
		ctx.getChartAnimPhase = getChartAnimPhase;
		ctx.resetChartAnimClock = resetChartAnimClock;
		ctx.getEffectivePollMs = getEffectivePollMs;
		ctx.syncChartAnimLoop = syncChartAnimLoop;
		ctx.persistDrawerWidth = persistDrawerWidth;
		ctx.updateEntityDrawerInPlace = modDrawer.updateEntityDrawerInPlace;
		ctx.pollOnce = pollOnce;
		ctx.scheduleNext = scheduleNext;
		ctx.fastPollOnce = fastPollOnce;
		ctx.scheduleFastNext = scheduleFastNext;
		ctx.persistIfaceCols = persistIfaceCols;
		ctx.persistDashSvcMode = persistDashSvcMode;
		ctx.persistSankeyScale = persistSankeyScale;
		ctx.persistTopoFlowRefreshMs = persistTopoFlowRefreshMs;
		ctx.isTopoFlowPaused = modTopology.isTopoFlowPaused;
		ctx.syncTopoPauseBadge = modTopology.syncTopoPauseBadge;
		ctx.resetTopoStability = modTopology.resetTopoStability;
		ctx.refreshCurrentTabDataOnly = refreshCurrentTabDataOnly;
		ctx.resetTopoLiveThrottle = function() { lastTopoFlowLiveMs = 0; };
		ctx.buildFilterStrip = modCtxBar.buildFilterStrip;
		ctx.setClientFilter = modCtxBar.setClientFilter;
		ctx.renderConfirmBtn = modCtxBar.renderConfirmBtn;
		ctx.setDomainFilter = modCtxBar.setDomainFilter;
		ctx.buildDohAlertBanner = modConnections.buildDohAlertBanner;
		ctx.buildConnAccountingBanner = modConnections.buildConnAccountingBanner;
		ctx.perfNowMs = perfNowMs;
		ctx.recordPerfSample = recordPerfSample;
		ctx.persistDnsSummary = persistDnsSummary;
		ctx.persistChartSmoothAnim = persistChartSmoothAnim;
		ctx.updateDashboardInPlace = modDashboard.updateDashboardInPlace;
		ctx.isConnPaused = modConnections.isConnPaused;
		ctx.syncConnPauseBadge = modConnections.syncConnPauseBadge;
		ctx.buildConnectionsTableBody = modConnections.buildConnectionsTableBody;
		ctx.updateDnsInPlace = modDns.updateDnsInPlace;
		ctx.updateClientsInPlace = modClients.updateClientsInPlace;
		ctx.updateFirewallInPlace = modFirewall.updateFirewallInPlace;
		ctx.updateTopologyInPlace = modTopology.updateTopologyInPlace;
		ctx.updateInspectorInPlace = modTopology.updateInspectorInPlace;
		ctx.updateSettingsInPlace = modSettings.updateSettingsInPlace;
		ctx.updateSettingsLiveInPlace = modSettings.updateSettingsLiveInPlace;
		ctx.stopGraphAnim = modTopology.stopGraphAnim;
		ctx.buildDashboardTab = modDashboard.buildDashboardTab;
		ctx.buildTopologyTab = modTopology.buildTopologyTab;
		ctx.buildClientsTab = modClients.buildClientsTab;
		ctx.buildConnectionsTab = modConnections.buildConnectionsTab;
		ctx.buildProxyTab = modProxy.buildProxyTab;
		ctx.buildVpnTab = modVpn.buildVpnTab;
		ctx.updateProxyInPlace = modProxy.updateProxyInPlace;
		ctx.updateVpnInPlace = modVpn.updateVpnInPlace;
		ctx.updateProxyLiveInPlace = modProxy.updateProxyLiveInPlace;
		ctx.drawProxyLiveChartFrame = modProxy.drawProxyLiveChartFrame;
		ctx.getProxyAnimPhase = getProxyAnimPhase;
		ctx.setUiTheme = setUiTheme;
		ctx.setUiDensity = setUiDensity;
		ctx.setUiFont = setUiFont;
		ctx.setUiFontSize = setUiFontSize;
		ctx.setNotifyAutoDismiss = setNotifyAutoDismiss;
		ctx.setObsFullscreen = setObsFullscreen;
		ctx.setObsAnim = setObsAnim;
		ctx.setShowTicker = setShowTicker;
		ctx.setShowAlerts = setShowAlerts;
		ctx.setObsRange = setObsRange;
		ctx.toggleSearchBar = toggleSearchBar;
		ctx.quickApplyClientLimit = quickApplyClientLimit;
		ctx.resetLocalPrefs = resetLocalPrefs;
		ctx.styles = styles;
		ctx.buildDnsTab = modDns.buildDnsTab;
		ctx.buildLimitsTab = modLimits.buildLimitsTab;
		ctx.updateLimitsInPlace = ctx.updateLimitsInPlace || modLimits.updateLimitsInPlace;
		ctx.buildFirewallTab = modFirewall.buildFirewallTab;
		ctx.buildSettingsTab = modSettings.buildSettingsTab;
		ctx.updateDashboardChartsInPlace = modDashboard.updateDashboardChartsInPlace;
		ctx.redrawDashboardCanvases = modDashboard.redrawDashboardCanvases;
		ctx.updateDashboardFastInPlace = modDashboard.updateDashboardFastInPlace;
		ctx.closeEntityDrawer = modDrawer.closeEntityDrawer;
		ctx.updateContextBarPills = modCtxBar.updateContextBarPills;

ctxSearchIn.addEventListener('input', function() {
			state.search = ctxSearchIn.value;
			ctx.updateContextBarPills();
			refreshCurrentTabDataOnly({ force: true });
		});

function getWsChannelsForTab(tabId) {
			if (tabId === 'dashboard' || tabId === 'topology' || tabId === 'clients')
				return ['fast', 'conntrack', 'slow', 'alerts'];
			if (tabId === 'connections')
				return ['fast', 'conntrack', 'alerts'];
			if (tabId === 'dns')
				return ['fast', 'dns', 'slow', 'alerts'];
			if (tabId === 'proxy')
				return ['fast', 'slow', 'alerts', 'proxy'];
			return ['fast', 'slow', 'alerts'];
		}

		function mergeProxyHistoryRing(ringArr) {
			if (!Array.isArray(ringArr) || !ringArr.length) return false;
			var cur = Array.isArray(state.proxyHistory) ? state.proxyHistory : [];
			var prevLastTs = cur.length ? (Number(cur[cur.length - 1].ts_ms) || 0) : 0;
			var added = [];
			for (var i = 0; i < ringArr.length; i++) {
				var r = ringArr[i];
				if (!r) continue;
				var ts = Number(r.ts_ms) || Date.now();
				var dup = cur.some(function(ex) { return Math.abs((Number(ex.ts_ms) || 0) - ts) < 200; });
				if (!dup) {
					added.push({
						ts_ms: ts,
						dl_bps: Number(r.dl_bps) || 0,
						ul_bps: Number(r.ul_bps) || 0,
						active_conns: Number(r.active_conns) || 0
					});
				}
			}
			if (!added.length) return false;
			var merged = added.concat(cur);
			merged.sort(function(a, b) { return (a.ts_ms || 0) - (b.ts_ms || 0); });
			// Keep at least winSlots + 1 (61) samples so smooth-scroll animation never bounces at the left edge
			if (merged.length > 62) merged = merged.slice(merged.length - 62);
			state.proxyHistory = merged;
			var newLastTs = merged.length ? (Number(merged[merged.length - 1].ts_ms) || 0) : 0;
			return newLastTs > prevLastTs;
		}

		function recordProxyHistorySample(dlBps, ulBps, activeConns, tsMs) {
			var ts = Number(tsMs) || Date.now();
			var arr = state.proxyHistory || (state.proxyHistory = []);
			if (arr.length > 0 && Math.abs(ts - arr[arr.length - 1].ts_ms) < 200) {
				return false;
			}
			var nowMs = Date.now();
			if (ctx.lastProxyLiveSampleMs > 0) {
				var dt = nowMs - ctx.lastProxyLiveSampleMs;
				if (dt >= 350 && dt <= 2500) {
					var clamped = Math.max(400, Math.min(1500, dt));
					ctx.proxyLivePeriodMs = Math.round(0.7 * (ctx.proxyLivePeriodMs || 1000) + 0.3 * clamped);
				}
			}
			ctx.lastProxyLiveSampleMs = nowMs;
			arr.push({
				ts_ms: ts,
				dl_bps: Number(dlBps) || 0,
				ul_bps: Number(ulBps) || 0,
				active_conns: Number(activeConns) || 0
			});
			// Keep at least winSlots + 1 (61) samples so smooth-scroll animation never bounces at the left edge
			if (arr.length > 62) {
				arr.splice(0, arr.length - 62);
			}
			return true;
		}

		function handleProxyLivePayload(msg) {
			if (!root.isConnected || !msg || typeof msg !== 'object' || msg.ok === false) return;
			if (state.paused) return;
			var hadRing = Array.isArray(msg.ring) && msg.ring.length > 0;
			if (hadRing) {
				var ringAdvanced = mergeProxyHistoryRing(msg.ring);
				if (ringAdvanced)
					ctx.lastProxyLiveSampleMs = Date.now();
			}
			if (msg.dl_bps != null || msg.ul_bps != null || !hadRing) {
				recordProxyHistorySample(msg.dl_bps, msg.ul_bps, msg.active_connections, msg.ts_ms);
			}
			if (state.proxyData && state.proxyData.summary && typeof state.proxyData.summary === 'object') {
				var ps = state.proxyData.summary;
				var latestPt = (Array.isArray(state.proxyHistory) && state.proxyHistory.length)
					? state.proxyHistory[state.proxyHistory.length - 1]
					: null;
				if (msg.dl_bps != null) ps.dl_bps = Number(msg.dl_bps) || 0;
				else if (latestPt && latestPt.dl_bps != null) ps.dl_bps = Number(latestPt.dl_bps) || 0;
				if (msg.ul_bps != null) ps.ul_bps = Number(msg.ul_bps) || 0;
				else if (latestPt && latestPt.ul_bps != null) ps.ul_bps = Number(latestPt.ul_bps) || 0;
				if (msg.total_dl_bytes != null) ps.total_dl_bytes = Number(msg.total_dl_bytes) || 0;
				if (msg.total_ul_bytes != null) ps.total_ul_bytes = Number(msg.total_ul_bytes) || 0;
				if (msg.active_connections != null) ps.active_connections = Number(msg.active_connections) || 0;
			}
			if (state.activeTab === 'proxy' && ctx.updateProxyLiveInPlace) {
				ctx.updateProxyLiveInPlace(contentEl);
			}
			syncChartAnimLoop();
		}

		function stopProxyLivePoller() {
			if (ctx.proxyLiveTimer) {
				clearTimeout(ctx.proxyLiveTimer);
				ctx.proxyLiveTimer = null;
			}
			ctx.proxyLiveInFlight = false;
		}

		function scheduleProxyLiveFallbackTick() {
			if (ctx.proxyLiveTimer) {
				clearTimeout(ctx.proxyLiveTimer);
				ctx.proxyLiveTimer = null;
			}
			if (!root.isConnected || state.activeTab !== 'proxy' || state.paused || document.hidden) return;
			if (ctx.daemonWs && ctx.daemonWs.isOpen()) return;
			ctx.proxyLiveTimer = setTimeout(function() {
				ctx.proxyLiveTimer = null;
				if (!root.isConnected || state.activeTab !== 'proxy' || state.paused || document.hidden) return;
				if (ctx.daemonWs && ctx.daemonWs.isOpen()) return;
				if (!ctx.proxyLiveInFlight && api.callGetProxyLive) {
					ctx.proxyLiveInFlight = true;
					api.callGetProxyLive(false).then(function(res) {
						ctx.proxyLiveInFlight = false;
						handleProxyLivePayload(res);
						scheduleProxyLiveFallbackTick();
					}).catch(function() {
						ctx.proxyLiveInFlight = false;
						scheduleProxyLiveFallbackTick();
					});
				} else {
					scheduleProxyLiveFallbackTick();
				}
			}, 1000);
		}

		function startProxyLivePoller(seedRing) {
			if (ctx.proxyLiveTimer) {
				clearTimeout(ctx.proxyLiveTimer);
				ctx.proxyLiveTimer = null;
			}
			if (!root.isConnected || state.activeTab !== 'proxy' || state.paused || document.hidden) return;
			if (seedRing && (state.proxyHistory || []).length < 3 && api.callGetProxyLive && !ctx.proxyLiveInFlight) {
				ctx.proxyLiveInFlight = true;
				api.callGetProxyLive(true).then(function(res) {
					ctx.proxyLiveInFlight = false;
					handleProxyLivePayload(res);
					scheduleProxyLiveFallbackTick();
				}).catch(function() {
					ctx.proxyLiveInFlight = false;
					scheduleProxyLiveFallbackTick();
				});
				return;
			}
			scheduleProxyLiveFallbackTick();
		}

var hadDaemonReachable = false;
var anomalyStripExpanded = false;
var lastAnomalyStripFp = '';
var dismissedSynAnomalies = {};
var alertsInFlight = false;
var lastAlertsFetchMs = 0;

function normalizeAlertSeverityClass(sev) {
			var s = String(sev || '').toLowerCase();
			if (s === 'error' || s === 'err' || s === 'critical') return 'err';
			if (s === 'warning' || s === 'warn') return 'warn';
			if (s === 'ok' || s === 'success') return 'ok';
			return 'info';
		}

function handleDaemonAlerts(payload) {
			if (!payload || typeof payload !== 'object') return;
			var incoming = Array.isArray(payload.alerts) ? payload.alerts : [];
			var isIncremental = (payload.type === 'alerts');
			var finalList = [];
			if (isIncremental) {
				var existing = (state.alertsData && Array.isArray(state.alertsData.alerts))
					? state.alertsData.alerts
					: [];
				var seen = {};
				incoming.concat(existing).forEach(function(a) {
					if (!a || a.id == null) return;
					var k = String(a.id);
					if (!seen[k]) {
						seen[k] = true;
						finalList.push(Object.assign({}, a));
					}
				});
				finalList.sort(function(a, b) { return (Number(b.id) || 0) - (Number(a.id) || 0); });
				if (finalList.length > 100) finalList = finalList.slice(0, 100);
			} else {
				finalList = incoming.map(function(a) { return Object.assign({}, a); });
			}
			var unackedCount = 0;
			finalList.forEach(function(a) {
				if (a && !a.acked) unackedCount++;
			});
			state.alertsData = {
				alerts: finalList,
				unacked: (!isIncremental && payload.unacked != null) ? Number(payload.unacked) : unackedCount,
				enabled: (payload.enabled !== undefined)
					? !!payload.enabled
					: ((state.alertsData && state.alertsData.enabled !== undefined) ? state.alertsData.enabled : true),
				schema_version: payload.schema_version || 2
			};
			updateAnomalyStrip();
		}

function ackDaemonAlert(alertId) {
			if (alertId == null) return;
			var cur = state.alertsData || { alerts: [], unacked: 0, schema_version: 2 };
			var nextAlerts = (Array.isArray(cur.alerts) ? cur.alerts : []).map(function(a) {
				if (a && String(a.id) === String(alertId)) {
					return Object.assign({}, a, { acked: true });
				}
				return a;
			});
			var unacked = 0;
			nextAlerts.forEach(function(a) { if (a && !a.acked) unacked++; });
			state.alertsData = {
				alerts: nextAlerts,
				unacked: unacked,
				enabled: cur.enabled !== undefined ? cur.enabled : true,
				schema_version: cur.schema_version || 2
			};
			lastAnomalyStripFp = '';
			updateAnomalyStrip();
			if (api && typeof api.callAckAlert === 'function') {
				api.callAckAlert(Number(alertId) || alertId).catch(function() {});
			}
		}

function clearAllDaemonAlerts() {
			var cur = state.alertsData || { alerts: [], unacked: 0, schema_version: 2 };
			state.alertsData = {
				alerts: [],
				unacked: 0,
				enabled: cur.enabled !== undefined ? cur.enabled : true,
				schema_version: cur.schema_version || 2
			};
			lastAnomalyStripFp = '';
			updateAnomalyStrip();
			if (api && typeof api.callClearAlerts === 'function') {
				api.callClearAlerts().catch(function() {});
			}
		}

function fetchAlertsIfNeeded(force) {
			if (!api || typeof api.callGetAlerts !== 'function') return;
			if (!root.isConnected || alertsInFlight) return;
			var wsOpen = !!(ctx.daemonWs && ctx.daemonWs.isOpen());
			if (!force && wsOpen) return;
			var now = Date.now();
			if (!force && lastAlertsFetchMs > 0 && (now - lastAlertsFetchMs) < 5000) return;
			alertsInFlight = true;
			lastAlertsFetchMs = now;
			api.callGetAlerts().then(function(res) {
				alertsInFlight = false;
				if (!root.isConnected || !res || typeof res !== 'object') return;
				handleDaemonAlerts(res);
			}).catch(function() {
				alertsInFlight = false;
			});
		}

function handleDaemonAlertClick(a) {
			if (!a) return;
			var rule = String(a.rule || '').toLowerCase();
			var snap = state.snapshot || {};
			if (rule === 'wan_down') {
				if (a.entity_key) state.selectedIface = String(a.entity_key);
				switchTab('dashboard');
				return;
			}
			if (rule === 'new_client') {
				var ek = String(a.entity_key || '').toLowerCase();
				var detail = String(a.detail || '');
				var ipMatch = detail.match(/IP:\s*([0-9a-fA-F.:]+)/i);
				var extractedIp = ipMatch ? ipMatch[1] : '';
				var clients = Array.isArray(snap.clients) ? snap.clients : [];
				var matchedClient = null;
				for (var i = 0; i < clients.length; i++) {
					var c = clients[i];
					if (!c) continue;
					if ((ek && c.mac && String(c.mac).toLowerCase() === ek) ||
						(ek && c.ip === ek) ||
						(extractedIp && c.ip === extractedIp)) {
						matchedClient = c;
						break;
					}
				}
				var targetIp = (matchedClient && matchedClient.ip) ? matchedClient.ip : extractedIp;
				if (targetIp) {
					state.filterClientIp = targetIp;
					ctx.updateContextBar();
					ctx.renderTab();
				} else if (ek) {
					state.search = ek;
					ctx.updateContextBar();
					ctx.renderTab();
				}
				if (ctx.openEntityDrawer && (matchedClient || targetIp)) {
					ctx.openEntityDrawer(
						'client',
						targetIp || ek,
						(matchedClient && (matchedClient.hostname || matchedClient.name)) || targetIp || ek,
						matchedClient || { ip: targetIp, mac: a.entity_key }
					);
				}
				return;
			}
			if (rule === 'doh_spike') {
				var sum = snap.summary || {};
				state.ssMode = 'conntrack';
				if ((Number(sum.dot_doh_conns) || 0) > 0) {
					state.connOnlyDoh = true;
					state.connOnlyDns53 = false;
				} else if ((Number(sum.ext_dns53_conns) || 0) > 0) {
					state.connOnlyDns53 = true;
					state.connOnlyDoh = false;
				} else {
					state.connOnlyDoh = true;
					state.connOnlyDns53 = false;
				}
				ctx.updateContextBar();
				switchTab('connections');
				return;
			}
			if (rule === 'conntrack_high') {
				state.ssMode = 'conntrack';
				switchTab('connections');
				return;
			}
			if (rule === 'high_rtt') {
				switchTab('dns');
				return;
			}
			switchTab('dashboard');
		}

function updateAnomalyStrip() {
			if (!anomalyStripEl) return;
			if (state.showAlerts === false) {
				anomalyStripEl.style.display = 'none';
				return;
			}
			var snap = state.snapshot;
			var r = (snap && snap.router) || state.routerStatus || {};
			var sum = (snap && snap.summary) || {};
			var ds = (api && typeof api.getDaemonState === 'function') ? api.getDaemonState() : null;
			if (ds && (ds.wsOpen || ds.active)) {
				hadDaemonReachable = true;
			} else if (snap && snap.perf && snap.perf.daemon) {
				hadDaemonReachable = true;
			}
			if (ds && ds.wsOpen) {
				dismissedSynAnomalies['ws_fallback'] = false;
			}

			var items = [];
			var unackedRules = {};
			var daemonUnackedCount = 0;
			var rawAlerts = (state.alertsData && Array.isArray(state.alertsData.alerts))
				? state.alertsData.alerts
				: [];

			for (var i = 0; i < rawAlerts.length; i++) {
				var a = rawAlerts[i];
				if (!a || a.acked) continue;
				daemonUnackedCount++;
				if (a.rule) unackedRules[String(a.rule).toLowerCase()] = true;
				var sevCls = normalizeAlertSeverityClass(a.severity);
				var lbl = a.title || a.rule || 'Алерт';
				var tip = [a.title, a.detail].filter(Boolean).join(' — ');
				(function(alertObj) {
					items.push({
						key: 'd_' + alertObj.id,
						daemonId: alertObj.id,
						severity: sevCls,
						label: lbl,
						title: tip || lbl,
						onClick: function() { handleDaemonAlertClick(alertObj); },
						onAck: function() { ackDaemonAlert(alertObj.id); }
					});
				})(a);
			}

			var hasFlowOffload = !!(r && (r.flow_offloading || r.flow_offloading_hw));
			if (!hasFlowOffload) {
				dismissedSynAnomalies['flow_offload'] = false;
			} else if (!dismissedSynAnomalies['flow_offload']) {
				var foHw = !!r.flow_offloading_hw;
				items.push({
					key: 'syn_flow_offload_' + (foHw ? 'hw' : 'sw'),
					severity: 'warn',
					label: foHw ? 'Flow Offloading (HW) включён' : 'Flow Offloading включён',
					title: 'Flow Offloading обходит программный учёт трафика и шейперы QoS. Нажмите, чтобы перейти во вкладку Ограничения и расписание.',
					onClick: function() {
						switchTab('limits');
					},
					onAck: function() {
						dismissedSynAnomalies['flow_offload'] = true;
						lastAnomalyStripFp = '';
						updateAnomalyStrip();
					}
				});
			}

			var ext53Count = Number(sum.ext_dns53_conns) || 0;
			var dohCount = Number(sum.dot_doh_conns) || 0;
			var suppressDnsBypassStrip = (state.activeTab === 'connections' || state.activeTab === 'dns');
			if (ext53Count <= 0 && dohCount <= 0) {
				dismissedSynAnomalies['dns_bypass'] = false;
			} else if (!suppressDnsBypassStrip && !unackedRules['doh_spike'] && !dismissedSynAnomalies['dns_bypass']) {
				var dnsLbl;
				if (dohCount > 0 && ext53Count > 0)
					dnsLbl = 'Обходной DNS: DoH/DoT (' + dohCount + ') · DNS:53 (' + ext53Count + ')';
				else if (dohCount > 0)
					dnsLbl = 'Потоки DoH/DoT: ' + dohCount;
				else
					dnsLbl = 'Внешний DNS :53: ' + ext53Count;
				items.push({
					key: 'syn_dns_' + dohCount + '_' + ext53Count,
					severity: 'warn',
					label: dnsLbl,
					title: 'Обнаружены обходные DNS/DoH/DoT потоки. Нажмите для фильтрации во вкладке Connections.',
					onClick: function() {
						state.ssMode = 'conntrack';
						if (dohCount > 0 && !(ext53Count > 0 && state.connOnlyDoh)) {
							state.connOnlyDoh = true;
							state.connOnlyDns53 = false;
						} else if (ext53Count > 0) {
							state.connOnlyDns53 = true;
							state.connOnlyDoh = false;
						} else {
							state.connOnlyDoh = true;
							state.connOnlyDns53 = false;
						}
						ctx.updateContextBar();
						switchTab('connections');
					},
					onAck: function() {
						dismissedSynAnomalies['dns_bypass'] = true;
						lastAnomalyStripFp = '';
						updateAnomalyStrip();
					}
				});
			}

			if (ds) {
				var wsErr = ds.wsLastError || '';
				var isBenignWsDisable = (!wsErr || wsErr === 'https_mixed_content' || wsErr === 'ws_unsupported');
				var wsFailedWithHttpActive = !!(ds.active && !ds.wsOpen && !isBenignWsDisable);
				var daemonDroppedToRpcd = !!(hadDaemonReachable && !ds.wsOpen && !ds.active && (ds.lastError || !isBenignWsDisable));
				if ((wsFailedWithHttpActive || daemonDroppedToRpcd) && !dismissedSynAnomalies['ws_fallback']) {
					var trLbl = wsFailedWithHttpActive
						? ('WS fallback -> ' + (ds.mode || 'HTTP').toUpperCase())
						: 'C++ демон недоступен -> fallback RPCD';
					var trDetail = [ds.wsLastError, ds.lastError].filter(Boolean).join(' · ');
					items.push({
						key: 'syn_ws_' + (ds.mode || 'rpcd') + '_' + trDetail,
						severity: daemonDroppedToRpcd ? 'warn' : 'info',
						label: trLbl,
						title: 'Транспорт: ' + (trDetail || 'fallback') + '. Нажмите для переподключения.',
						onClick: function() {
							if (api.resetDaemonBackoff) api.resetDaemonBackoff();
							pollOnce(true, true);
							fetchAlertsIfNeeded(true);
						},
						onAck: function() {
							dismissedSynAnomalies['ws_fallback'] = true;
							lastAnomalyStripFp = '';
							updateAnomalyStrip();
						}
					});
				}
			}

			var fp = (anomalyStripExpanded ? '1:' : '0:') + items.map(function(it) {
				return it.key + '|' + it.severity + '|' + it.label;
			}).join(';');
			if (fp === lastAnomalyStripFp) return;
			lastAnomalyStripFp = fp;

			if (!items.length) {
				anomalyStripEl.style.display = 'none';
				anomalyStripEl.innerHTML = '';
				return;
			}

			anomalyStripEl.style.display = '';
			anomalyStripEl.innerHTML = '';

			var MAX_VISIBLE_PILLS = 5;
			var visibleItems = (!anomalyStripExpanded && items.length > MAX_VISIBLE_PILLS)
				? items.slice(0, MAX_VISIBLE_PILLS)
				: items;

			visibleItems.forEach(function(item) {
				var pill = E('div', {
					'class': 'sm-anomaly-pill ' + (item.severity || 'warn'),
					'title': item.title || item.label,
					'style': 'cursor:pointer;',
					'click': function(ev) {
						if (ev && ev.stopPropagation) ev.stopPropagation();
						if (typeof item.onClick === 'function') item.onClick();
					}
				}, [
					E('span', {}, item.label)
				]);
				if (typeof item.onAck === 'function') {
					pill.appendChild(E('button', {
						'type': 'button',
						'class': 'sm-anomaly-ack',
						'title': item.daemonId != null ? 'Подтвердить алерт (✕)' : 'Скрыть предупреждение (✕)',
						'aria-label': 'Скрыть',
						'click': function(ev) {
							if (ev && ev.stopPropagation) ev.stopPropagation();
							if (ev && ev.preventDefault) ev.preventDefault();
							item.onAck();
						}
					}, icons.svg('close', { size: 16 })));
				}
				anomalyStripEl.appendChild(pill);
			});

			if (items.length > MAX_VISIBLE_PILLS) {
				var extraCount = items.length - MAX_VISIBLE_PILLS;
				anomalyStripEl.appendChild(E('button', {
					'type': 'button',
					'class': 'sm-anomaly-pill info',
					'style': 'cursor:pointer;',
					'title': anomalyStripExpanded ? 'Свернуть список уведомлений' : 'Показать все уведомления',
					'click': function(ev) {
						if (ev && ev.stopPropagation) ev.stopPropagation();
						anomalyStripExpanded = !anomalyStripExpanded;
						lastAnomalyStripFp = '';
						updateAnomalyStrip();
					}
				}, anomalyStripExpanded ? 'Свернуть' : ('+' + extraCount + ' ещё')));
			}

			if (daemonUnackedCount >= 2) {
				anomalyStripEl.appendChild(E('button', {
					'type': 'button',
					'class': 'sm-btn quiet xs',
					'style': 'margin-left:auto;',
					'title': 'Очистить все алерты демона',
					'click': function(ev) {
						if (ev && ev.stopPropagation) ev.stopPropagation();
						clearAllDaemonAlerts();
					}
				}, 'Сбросить алерты'));
			}
		}

ctx.handleDaemonAlerts = handleDaemonAlerts;
ctx.ackDaemonAlert = ackDaemonAlert;
ctx.clearAllDaemonAlerts = clearAllDaemonAlerts;
ctx.fetchAlertsIfNeeded = fetchAlertsIfNeeded;
ctx.updateAnomalyStrip = updateAnomalyStrip;

smStore.subscribe(['alertsData', 'snapshot'], function() {
			updateAnomalyStrip();
		});
smStore.subscribe('shortcutsModalOpen', function() {
			syncShortcutsModalDom();
		});

function buildRealTickerItems() {
			var snap = state.snapshot;
			var items = [];
			var p2 = function(n) { return (n < 10 ? '0' : '') + n; };
			var fmtClock = function(ms) {
				if (!ms) return '';
				var d = new Date(Number(ms) < 1e12 ? Number(ms) * 1000 : Number(ms));
				return isNaN(d.getTime()) ? '' : (p2(d.getHours()) + ':' + p2(d.getMinutes()));
			};

			var rawAlerts = (state.alertsData && Array.isArray(state.alertsData.alerts)) ? state.alertsData.alerts : [];
			rawAlerts.slice(0, 6).forEach(function(a) {
				if (!a) return;
				var sev = a.severity === 'error' || a.severity === 'critical' ? 'crit' : (a.severity === 'warning' ? 'warn' : (a.severity === 'ok' ? 'ok' : 'info'));
				items.push({
					sev: sev,
					tag: String(a.rule || 'ALERT').toUpperCase(),
					msg: a.title || a.detail || 'Системное событие',
					tm: fmtClock(a.ts_ms || a.ts)
				});
			});

			var inc = state.incidentsData || {};
			var evs = [].concat(inc.state_events || [], inc.syslog_events || []);
			evs.slice(0, 6).forEach(function(ev) {
				if (!ev) return;
				var rawSev = String(ev.severity || ev.level || 'info').toLowerCase();
				var sev = (rawSev === 'err' || rawSev === 'error' || rawSev === 'crit') ? 'crit' : (rawSev === 'warn' || rawSev === 'warning' ? 'warn' : (rawSev === 'ok' ? 'ok' : 'info'));
				items.push({
					sev: sev,
					tag: String(ev.subsystem || ev.source || 'SYS').toUpperCase().slice(0, 8),
					msg: ev.message || ev.msg || ev.title || 'Событие сети',
					tm: ev.time || fmtClock(ev.ts_ms || ev.ts)
				});
			});

			if (snap) {
				var ups = Array.isArray(snap.uplink_health) ? snap.uplink_health : [];
				ups.forEach(function(u) {
					if (!u || !u.dev) return;
					if (u.kind === 'vpn' && u.wg_role !== 'server') {
						var hs = u.latest_handshake_sec != null ? ('handshake ' + u.latest_handshake_sec + 'с') : u.status_label;
						items.push({
							sev: u.reachable === false ? 'warn' : 'ok',
							tag: 'VPN',
							msg: u.dev + ': ' + (hs || 'active') + (u.rtt_ms != null ? (' · ' + Math.round(u.rtt_ms) + ' мс') : ''),
							tm: ''
						});
					}
				});
				var sum = snap.summary || {};
				var fwSum = (state.firewallData && state.firewallData.summary) || {};
				var fwDrops = Number(sum.fw_drops_packets != null ? sum.fw_drops_packets : fwSum.drops_packets) || 0;
				if (fwDrops > 0) {
					items.push({
						sev: 'info',
						tag: 'FW4',
						msg: 'счётчик drop/reject пакетов: ' + fwDrops,
						tm: ''
					});
				}
				var ds = snap.dns_stats || {};
				if (Number(ds.blocked) > 0) {
					items.push({
						sev: 'info',
						tag: 'DNS',
						msg: 'заблокировано запросов: ' + ds.blocked + (ds.total ? (' из ' + ds.total) : ''),
						tm: ''
					});
				}
			}

			if (!items.length) {
				items.push({ sev: 'ok', tag: 'OBS', msg: 'наблюдение активно · ожидание сетевых событий', tm: '' });
				items.push({ sev: 'info', tag: 'SYS', msg: 'luci-app-observatory готов к работе', tm: '' });
			}
			return items.slice(0, 10);
		}

function updateTickerBar() {
			if (!tickerTrackEl) return;
			if (state.showTicker === false) {
				if (tickerEl) tickerEl.style.display = 'none';
				return;
			}
			if (tickerEl && tickerEl.style.display === 'none') {
				tickerEl.style.display = '';
			}
			var items = buildRealTickerItems();
			var fp = items.map(function(it) { return it.sev + '|' + it.tag + '|' + it.msg; }).join(';');
			if (fp === lastTickerFp) return;
			lastTickerFp = fp;
			var makeSpan = function(it) {
				return E('span', { 'class': 'obs-tk tk ' + (it.sev || 'info') }, utils.notNull([
					E('b', {}, it.tag || 'SYS'),
					E('span', {}, it.msg || ''),
					it.tm ? E('time', {}, it.tm) : null
				]));
			};
			var firstPass = items.map(makeSpan);
			var secondPass = items.map(makeSpan);
			tickerTrackEl.innerHTML = '';
			firstPass.concat(secondPass).forEach(function(el) { tickerTrackEl.appendChild(el); });
		}

function switchTab(tabId) {
			var normTab = tabId;
			if (normTab === 'limits') {
				normTab = 'firewall';
				state.firewallSubtab = 'qos';
			} else if (normTab === 'traffic') {
				normTab = 'topology';
				state.topoMode = 'sankey';
			}
			if (state.activeTab === 'firewall' && normTab !== 'firewall')
				state.prefillLimit = null;
			if (state.activeTab === 'proxy' && normTab !== 'proxy') {
				ctx.proxyFetchSeq++;
				ctx.proxyInFlight = false;
				stopProxyLivePoller();
			}
			if (state.activeTab === 'topology' && normTab !== 'topology') {
				state.topoHoverPaused = false;
				if (ctx.graphCtrl) ctx.graphCtrl.pointerInside = false;
			}
			if (normTab === 'topology') {
				lastTopoFlowLiveMs = 0;
			}
			state.topoExpanded = false;
			state.expandedChartId = null;
			state.ifaceColsPopOpen = false;
			stopChartAnim();
			exitNativeFullscreen();
			if (api.resetDaemonBackoff) api.resetDaemonBackoff();
			state.activeTab = normTab;
			Object.keys(tabEls).forEach(function(k) {
				var selected = k === state.activeTab;
				tabEls[k].setAttribute('aria-selected', selected ? 'true' : 'false');
				tabEls[k].setAttribute('tabindex', selected ? '0' : '-1');
			});
			if (ctx.daemonWs && ctx.daemonWs.isOpen() && ctx.daemonWs.subscribe) {
				ctx.daemonWs.subscribe(getWsChannelsForTab(normTab));
			}
			if (normTab === 'firewall') {
				if (state.firewallSubtab === 'qos') fetchLimits();
				else fetchFirewallData(false);
			}
			if (normTab === 'dashboard' && !state.historyData)
				ctx.fetchHistory(true);
			ctx.updateContextBar();
			updateAnomalyStrip();
			renderTab();
			if (normTab === 'proxy') {
				ctx.fetchProxyData(true);
				startProxyLivePoller(true);
				syncChartAnimLoop();
			}
			if (normTab === 'vpn') {
				ctx.fetchVpnData(true);
				ctx.fetchWarpscoutStatus(false);
			}
			if ((normTab === 'connections' || normTab === 'topology' || normTab === 'clients') && state.snapshot && !lastSnapshotHadSockets && !state.paused)
				setTimeout(function() { pollOnce(true); }, 10);
			if (normTab === 'topology' && state.snapshot && !lastSnapshotHadTopology && !state.paused)
				setTimeout(function() { pollOnce(true); }, 10);
			if (normTab === 'dns' && state.snapshot && !lastSnapshotHadDns && !state.paused)
				setTimeout(function() { pollOnce(true); }, 10);
		}

function updateTopbar() {
			var snap = state.snapshot;
			var r = (snap && snap.router) || state.routerStatus || null;
			var ds = (api && api.getDaemonState) ? api.getDaemonState() : null;

			if (r) {
				var hn = r.hostname || 'OpenWrt';
				luciHostEl.textContent = hn;

				hsUptimeEl.textContent = r.uptime != null ? utils.fmtUptime(r.uptime) : '—';
				hsLoadEl.textContent = r.load || '0.00';

				// Find primary WAN interface for header speed & proto
				var ifaces = (snap && Array.isArray(snap.interfaces)) ? snap.interfaces : [];
				var wanInf = null;
				for (var i = 0; i < ifaces.length; i++) {
					var inf = ifaces[i];
					if (inf && (inf.role === 'wan' || inf.kind === 'wan') && !inf.is_bridge && !inf.is_dsa_conduit) {
						wanInf = inf;
						break;
					}
				}
				if (wanInf) {
					var spTxt = Number(wanInf.speed_mbps) > 0 ? (wanInf.speed_mbps + 'M') : (wanInf.state === 'up' ? 'UP' : 'DOWN');
					var prTxt = wanInf.proto ? (' · ' + wanInf.proto) : '';
					hsWanEl.textContent = spTxt + prTxt;
					hsWanEl.className = 'v ' + (wanInf.state === 'up' ? 'up' : 'crit');
				} else {
					var wanRx = Number((snap && snap.summary && (
						snap.summary.wan_transit_rx_bps != null ? snap.summary.wan_transit_rx_bps :
						(snap.summary.rx_bps != null ? snap.summary.rx_bps : snap.summary.total_rx_bps)
					)) || 0);
					hsWanEl.textContent = utils.fmtBitsSpeed(wanRx);
					hsWanEl.className = 'v up';
				}

				var memPct = Number(r.mem_used_pct) || 0;
				var memTotalMb = r.mem_total_kb ? Math.round(Number(r.mem_total_kb) / 1024) : (r.mem_total_mb ? Math.round(Number(r.mem_total_mb)) : 0);
				var memUsedMb = memTotalMb > 0 ? Math.round(memTotalMb * memPct / 100) : 0;
				hsMemEl.textContent = memTotalMb > 0 ? (memUsedMb + ' / ' + memTotalMb + ' МБ') : (memPct + '%');
				hsMemEl.className = 'v ' + (memPct >= 88 ? 'crit' : (memPct >= 75 ? 'warn' : 'up'));
			} else {
				hsUptimeEl.textContent = '—';
				hsLoadEl.textContent = '—';
				hsWanEl.textContent = 'подключение...';
				hsWanEl.className = 'v warn';
			}

			// Tab counter badges
			var sum = (snap && snap.summary) || {};
			var cliCnt = Array.isArray(snap && snap.clients) ? snap.clients.filter(function(c) { return c && !c.is_router; }).length : (Number(sum.client_count) || 0);
			var connCnt = Number(sum.total_conns) || (Array.isArray(snap && snap.connections) ? snap.connections.length : 0);
			tabClientsNumEl.textContent = String(cliCnt);
			tabConnsNumEl.textContent = String(connCnt);

			if (ds) {
				footerMetaEl.textContent = 'транспорт: ' + (ds.wsOpen ? 'WebSocket' : String(ds.mode || 'ubus').toUpperCase()) +
					(state.lastUpdatedMs ? (' · обновлено ' + utils.fmtTimeClock(state.lastUpdatedMs)) : '');
			}

			if (fsToggleBtn) syncFsToggleBtn();
			syncPauseBtn();

			var errKey = state.lastError ? ((state.authError ? '1:' : '0:') + String(state.lastError)) : '';
			if (errKey !== lastErrorBannerKey) {
				lastErrorBannerKey = errKey;
				if (state.lastError) {
					errorBanner.style.display = 'block';
					errorBanner.innerHTML = '';
					var isAuth = !!state.authError;
					var callout = utils.renderCallout({
						type: 'error',
						title: isAuth ? 'Сессия LuCI истекла' : 'Ошибка связи с ubus (luci.observatory)',
						body: isAuth
							? 'Время сессии истекло или авторизация недействительна. Пожалуйста, обновите страницу для повторного входа в LuCI.'
							: String(state.lastError),
						actions: [
							E('button', {
								'type': 'button',
								'class': 'obs-btn sm-btn sm',
								'click': function() {
									if (isAuth) {
										window.location.reload();
									} else {
										if (api.resetDaemonBackoff) api.resetDaemonBackoff();
										pollOnce(true, true);
									}
								}
							}, isAuth ? 'Обновить страницу' : 'Повторить')
						]
					});
					if (callout) errorBanner.appendChild(callout);
				} else {
					errorBanner.style.display = 'none';
					errorBanner.innerHTML = '';
				}
			}
			updateTickerBar();
			updateAnomalyStrip();
			if (state.activeTab === 'settings' && ctx.updateSettingsLiveInPlace)
				ctx.updateSettingsLiveInPlace();
		}

function refreshCurrentTabDataOnly(opts) {
			opts = opts || {};
			if (state.drawerEntity && ctx.updateEntityDrawerInPlace)
				ctx.updateEntityDrawerInPlace();
			if (state.activeTab === 'dashboard') {
				if (document.getElementById('sm-dash-kpi')) {
					var tFullDom0 = perfNowMs();
					ctx.updateDashboardInPlace();
					recordPerfSample('fullDom', perfNowMs() - tFullDom0);
					return;
				}
			}
			if (state.activeTab === 'clients') {
				if (document.getElementById('sm-clients-tbody') && ctx.updateClientsInPlace) {
					ctx.updateClientsInPlace();
					return;
				}
			}
			if (state.activeTab === 'connections') {
				var cBanWrap = document.getElementById('sm-conn-doh-banner');
				if (cBanWrap) {
					cBanWrap.innerHTML = '';
					var cab = ctx.buildConnAccountingBanner ? ctx.buildConnAccountingBanner(state.snapshot) : null;
					var cb = ctx.buildDohAlertBanner(state.snapshot);
					if (cab) cBanWrap.appendChild(cab);
					if (cb) cBanWrap.appendChild(cb);
				}
				var cBody = document.getElementById('sm-conn-body');
				if (cBody) {
					if (ctx.isConnPaused()) {
						state.connNeedsRefreshOnResume = true;
						ctx.syncConnPauseBadge();
					} else {
						state.connNeedsRefreshOnResume = false;
						cBody.innerHTML = '';
						cBody.appendChild(ctx.buildConnectionsTableBody());
						ctx.syncConnPauseBadge();
					}
					return;
				}
			}
			if (state.activeTab === 'dns') {
				if (document.getElementById('sm-dns-body')) {
					ctx.updateDnsInPlace();
					return;
				}
			}
			if (state.activeTab === 'topology') {
				var isFlowOrSankey = (state.topoMode === 'graph' || state.topoMode === 'sankey');
				var isFromLive = !!opts.fromLive && !opts.force;
				if (isFlowOrSankey && isFromLive) {
					if (ctx.isTopoFlowPaused && ctx.isTopoFlowPaused()) {
						state.topoNeedsRefreshOnResume = true;
						if (ctx.syncTopoPauseBadge) ctx.syncTopoPauseBadge();
						return;
					}
					var nowTopoMs = Date.now();
					var flowCadenceMs = Number(state.topoFlowRefreshMs) || 3000;
					if (lastTopoFlowLiveMs > 0 && (nowTopoMs - lastTopoFlowLiveMs) < flowCadenceMs) {
						return;
					}
					lastTopoFlowLiveMs = nowTopoMs;
				} else if (isFlowOrSankey) {
					lastTopoFlowLiveMs = Date.now();
					state.topoNeedsRefreshOnResume = false;
				}
				if (ctx.graphCtrl.dragging) {
					ctx.graphCtrl.pendingRebuildAfterDrag = true;
					return;
				}
				if (ctx.updateTopologyInPlace) {
					ctx.updateTopologyInPlace();
					return;
				}
				if (state.topoMode !== 'sankey') {
					ctx.rebuildGraphData();
					ctx.scheduleGraphRedraw();
					ctx.updateInspectorInPlace();
				} else {
					var cnv = contentEl.querySelector('canvas');
					if (cnv) ctx.drawSankey(cnv);
				}
				if (ctx.syncTopoPauseBadge) ctx.syncTopoPauseBadge();
				return;
			}
			// Never blow away interactive inputs while typing on QoS Limits or Settings
			if (state.activeTab === 'firewall') {
				if ((state.firewallSubtab || 'fw') === 'fw' && ctx.updateFirewallInPlace) {
					ctx.updateFirewallInPlace();
				}
				return;
			}
			if (state.activeTab === 'settings') {
				ctx.updateSettingsInPlace();
				return;
			}
			if (state.activeTab === 'proxy') {
				ctx.fetchProxyData(false);
				return;
			}
			if (state.activeTab === 'vpn') {
				ctx.fetchVpnData(false);
				return;
			}
			renderTab({ background: true });
		}

var lastSelectInteractEl = null;
var lastSelectInteractAtMs = 0;

function hasOpenModal() {
			if (typeof document === 'undefined' || !document.querySelector) return false;
			var modal = document.querySelector('.xui-modal-backdrop, .obs-fw-modal');
			return !!(modal && modal.isConnected && !modal.hidden);
		}

function isFormControlNode(el) {
			if (!el || typeof el !== 'object') return false;
			var tag = String(el.tagName || '').toUpperCase();
			if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT')
				return true;
			if (el.isContentEditable)
				return true;
			if (typeof el.getAttribute === 'function') {
				var ce = el.getAttribute('contenteditable');
				if (ce === '' || ce === 'true' || ce === 'plaintext-only')
					return true;
			}
			return false;
		}

function hasFocusedFormControl(container) {
			if (typeof document === 'undefined') return false;
			var scope = (container && typeof container.contains === 'function') ? container : contentEl;
			if (!scope) return false;
			var act = document.activeElement;
			if (act && scope.contains(act) && isFormControlNode(act))
				return true;
			if (lastSelectInteractEl && lastSelectInteractEl.isConnected && scope.contains(lastSelectInteractEl)) {
				if ((Date.now() - lastSelectInteractAtMs) < 1500)
					return true;
			}
			return false;
		}

function renderTab(opts) {
			opts = opts || {};
			if (opts.background && contentEl && contentEl.childNodes && contentEl.childNodes.length > 0) {
				if (hasFocusedFormControl(contentEl) || hasOpenModal()) {
					state._pendingBackgroundRenderTab = true;
					return;
				}
			}
			state._pendingBackgroundRenderTab = false;
			ctx.stopGraphAnim();
			stopChartAnim();
			contentEl.innerHTML = '';
			if (!state.snapshot && state.authError) {
				var authCallout = utils.renderCallout({
					type: 'error',
					title: 'Сессия LuCI истекла',
					body: 'Время сессии истекло или авторизация недействительна. Пожалуйста, обновите страницу для повторного входа в LuCI.',
					actions: [
						E('button', {
							'type': 'button',
							'class': 'obs-btn sm-btn primary',
							'click': function() { window.location.reload(); }
						}, 'Обновить страницу')
					]
				});
				contentEl.appendChild(E('div', { 'style': 'padding:24px 12px;' }, authCallout));
				return;
			}
			if (state.activeTab === 'dashboard')
				contentEl.appendChild(ctx.buildDashboardTab());
			else if (state.activeTab === 'topology')
				contentEl.appendChild(ctx.buildTopologyTab());
			else if (state.activeTab === 'clients')
				contentEl.appendChild(ctx.buildClientsTab());
			else if (state.activeTab === 'connections')
				contentEl.appendChild(ctx.buildConnectionsTab());
			else if (state.activeTab === 'proxy')
				contentEl.appendChild(ctx.buildProxyTab(state.proxyData));
			else if (state.activeTab === 'vpn')
				contentEl.appendChild(ctx.buildVpnTab());
			else if (state.activeTab === 'dns')
				contentEl.appendChild(ctx.buildDnsTab());
			else if (state.activeTab === 'firewall' || state.activeTab === 'limits')
				contentEl.appendChild(ctx.buildFirewallTab());
			else if (state.activeTab === 'settings')
				contentEl.appendChild(ctx.buildSettingsTab());
		}

function mergeHistoryArray(existingArr, ringPts) {
			var existing = Array.isArray(existingArr) ? existingArr : [];
			var filteredRing = (ringPts || []).filter(function(rp) {
				for (var k = 0; k < existing.length; k++) {
					if (Math.abs((existing[k].ts_ms || 0) - rp.ts_ms) < 120)
						return false;
				}
				return true;
			});
			var merged = filteredRing.concat(existing);
			merged.sort(function(a, b) { return (a.ts_ms || 0) - (b.ts_ms || 0); });
			if (merged.length > utils.MAX_CHART_HISTORY)
				merged = merged.slice(merged.length - utils.MAX_CHART_HISTORY);
			return merged;
		}

function applyRingHistory(fastRes, snap) {
			if (!fastRes || !Array.isArray(fastRes.ring) || !fastRes.ring.length)
				return;
			var refMono = Number(fastRes.timestamp_ms) || 0;
			var nowMs = Date.now();
			var allIfaces = (snap && Array.isArray(snap.interfaces)) ? snap.interfaces : [];
			var topo = (snap && snap.topology) || {};
			var metaByName = {};
			var hasExplicitWan = allIfaces.some(function(inf) {
				if (!inf || !inf.name) return false;
				var role = utils.getIfaceRole(inf, snap);
				return role === 'wan' || (inf.kind === 'wan' && !inf.is_bridge && !utils.isDsaConduitIface(inf, topo));
			});
			allIfaces.forEach(function(inf) {
				if (!inf || !inf.name) return;
				var role = utils.getIfaceRole(inf, snap);
				var isWan = hasExplicitWan
					? (role === 'wan' || (inf.kind === 'wan' && !inf.is_bridge && !utils.isDsaConduitIface(inf, topo)))
					: (role === 'vpn_uplink' || (inf.kind === 'vpn' && role !== 'vpn_server'));
				var isVpn = (role === 'vpn_uplink' || (inf.kind === 'vpn' && role !== 'vpn_server'));
				metaByName[inf.name] = { isWan: isWan, isVpn: isVpn };
			});

			var ringIfaces = { 'ALL_SUM': [], 'CT_TRANSIT': [], 'WAN_SUM': [], 'VPN_SUM': [] };
			var ringSys = [];

			fastRes.ring.forEach(function(entry) {
				if (!entry) return;
				var ptTs = refMono > 0
					? (nowMs - Math.max(0, refMono - (Number(entry.ts_ms) || 0)))
					: nowMs;
				var tStr = utils.fmtTimeClock(ptTs);
				var ifMap = entry.ifaces || {};
				var wanRx = 0, wanTx = 0, wanRxPps = 0, wanTxPps = 0, wanErrRate = 0, wanDropRate = 0;
				var vpnRx = 0, vpnTx = 0, vpnRxPps = 0, vpnTxPps = 0, vpnErrRate = 0, vpnDropRate = 0;

				Object.keys(ifMap).forEach(function(ifname) {
					var d = ifMap[ifname] || {};
					var rxB = Number(d.rx_bps) || 0;
					var txB = Number(d.tx_bps) || 0;
					var rxP = Number(d.rx_pps) || 0;
					var txP = Number(d.tx_pps) || 0;
					var eR = Number(d.err_rate) || 0;
					var dR = Number(d.drop_rate) || 0;
					if (!ringIfaces[ifname]) ringIfaces[ifname] = [];
					ringIfaces[ifname].push({
						ts_ms: ptTs,
						time: tStr,
						rx: rxB,
						tx: txB,
						rx_pps: rxP,
						tx_pps: txP,
						err_rate: eR,
						drop_rate: dR
					});
					var m = metaByName[ifname];
					if (m && m.isWan) {
						wanRx += rxB;
						wanTx += txB;
						wanRxPps += rxP;
						wanTxPps += txP;
						wanErrRate += eR;
						wanDropRate += dR;
					}
					if (m && m.isVpn) {
						vpnRx += rxB;
						vpnTx += txB;
						vpnRxPps += rxP;
						vpnTxPps += txP;
						vpnErrRate += eR;
						vpnDropRate += dR;
					}
				});

				var allRx = (wanRx === 0 && entry.wan_rx_bps != null) ? (Number(entry.wan_rx_bps) || 0) : wanRx;
				var allTx = (wanTx === 0 && entry.wan_tx_bps != null) ? (Number(entry.wan_tx_bps) || 0) : wanTx;
				ringIfaces['ALL_SUM'].push({
					ts_ms: ptTs,
					time: tStr,
					rx: allRx,
					tx: allTx,
					rx_pps: wanRxPps,
					tx_pps: wanTxPps,
					err_rate: wanErrRate,
					drop_rate: wanDropRate
				});
				ringIfaces['CT_TRANSIT'].push({
					ts_ms: ptTs,
					time: tStr,
					rx: wanRx,
					tx: wanTx,
					rx_pps: wanRxPps,
					tx_pps: wanTxPps,
					err_rate: 0,
					drop_rate: 0
				});
				ringIfaces['WAN_SUM'].push({
					ts_ms: ptTs,
					time: tStr,
					rx: wanRx,
					tx: wanTx,
					rx_pps: wanRxPps,
					tx_pps: wanTxPps,
					err_rate: wanErrRate,
					drop_rate: wanDropRate
				});
				ringIfaces['VPN_SUM'].push({
					ts_ms: ptTs,
					time: tStr,
					rx: vpnRx,
					tx: vpnTx,
					rx_pps: vpnRxPps,
					tx_pps: vpnTxPps,
					err_rate: vpnErrRate,
					drop_rate: vpnDropRate
				});

				if (entry.sys) {
					var s = entry.sys;
					ringSys.push({
						ts_ms: ptTs,
						time: tStr,
						cpu_pct: (s.cpu_pct !== undefined && s.cpu_pct !== null) ? Number(s.cpu_pct) : null,
						mem_used_pct: (s.mem_used_pct !== undefined && s.mem_used_pct !== null) ? Number(s.mem_used_pct) : 0,
						load: s.load || '0.00',
						conntrack_count: Number(s.conntrack_count) || 0,
						conntrack_max: Number(s.conntrack_max) || 0,
						rtt_ms: null
					});
				}
			});

			Object.keys(ringIfaces).forEach(function(key) {
				state.ifaceHistory[key] = mergeHistoryArray(state.ifaceHistory[key], ringIfaces[key]);
			});
			if (ringSys.length)
				state.sysHistory = mergeHistoryArray(state.sysHistory, ringSys);

			var maxSeqLen = state.sysHistory.length;
			var histKeys = Object.keys(state.ifaceHistory);
			histKeys.forEach(function(key) {
				if (state.ifaceHistory[key] && state.ifaceHistory[key].length > maxSeqLen)
					maxSeqLen = state.ifaceHistory[key].length;
			});
			var baseEnd = historySeqCounter + maxSeqLen;
			histKeys.forEach(function(key) {
				var arr = state.ifaceHistory[key];
				if (!arr || !arr.length) return;
				var offset = baseEnd - arr.length + 1;
				for (var j = 0; j < arr.length; j++)
					arr[j]._seq = offset + j;
			});
			for (var sj = 0; sj < state.sysHistory.length; sj++)
				state.sysHistory[sj]._seq = (baseEnd - state.sysHistory.length + 1) + sj;
			historySeqCounter = baseEnd;
		}

function appendEntitySample(histMap, key, sample) {
			if (!key) return;
			if (!histMap[key]) histMap[key] = [];
			var arr = histMap[key];
			var last = arr.length ? arr[arr.length - 1] : null;
			if (last && Math.abs((sample.ts_ms || 0) - (last.ts_ms || 0)) < 100) {
				last.rx = sample.rx;
				last.tx = sample.tx;
				last.rx_pps = sample.rx_pps;
				last.tx_pps = sample.tx_pps;
				last.conntrack_count = sample.conntrack_count;
				if (sample.signal != null) last.signal = sample.signal;
				return;
			}
			arr.push(sample);
			if (arr.length > utils.MAX_CHART_HISTORY)
				arr.shift();
		}

function capHistoryMap(histMap, maxKeys, protectedSet) {
			if (!histMap) return;
			var keys = Object.keys(histMap);
			if (keys.length <= maxKeys) return;
			var candidates = [];
			for (var i = 0; i < keys.length; i++) {
				var k = keys[i];
				if (protectedSet && protectedSet[k]) continue;
				var arr = histMap[k];
				var lastTs = (Array.isArray(arr) && arr.length) ? (Number(arr[arr.length - 1].ts_ms) || 0) : 0;
				candidates.push({ k: k, ts: lastTs, len: Array.isArray(arr) ? arr.length : 0 });
			}
			candidates.sort(function(a, b) { return (a.ts - b.ts) || (a.len - b.len); });
			var toDrop = keys.length - maxKeys;
			for (var j = 0; j < candidates.length && toDrop > 0; j++) {
				delete histMap[candidates[j].k];
				toDrop--;
			}
		}

function recordEntityHistories(snap, nowMs, tStr, tickSeq) {
			if (!snap) return;
			var ts = nowMs || Date.now();
			var timeStr = tStr || utils.fmtTimeClock(ts);
			var seq = (tickSeq != null) ? tickSeq : (++entitySeqCounter);
			var clients = Array.isArray(snap.clients) ? snap.clients : [];
			for (var ci = 0; ci < clients.length; ci++) {
				var c = clients[ci];
				if (!c || !c.ip) continue;
				var cConns = Number(c.active_conns != null ? c.active_conns : (c.conn_count || 0)) || 0;
				var cSig = null;
				if (c.wifi && c.wifi.signal != null && isFinite(Number(c.wifi.signal))) cSig = Number(c.wifi.signal);
				else if (c.signal != null && isFinite(Number(c.signal))) cSig = Number(c.signal);
				else if (c.rssi != null && isFinite(Number(c.rssi))) cSig = Number(c.rssi);
				appendEntitySample(state.clientHistory, c.ip, {
					ts_ms: ts,
					_seq: seq,
					time: timeStr,
					rx: Number(c.rx_bps) || 0,
					tx: Number(c.tx_bps) || 0,
					rx_pps: cConns,
					tx_pps: 0,
					conntrack_count: cConns,
					signal: cSig
				});
			}

			var openCliKey = (state.drawerEntity && state.drawerEntity.type === 'client' && state.drawerEntity.key)
				? String(state.drawerEntity.key)
				: '';
			var protectedClients = openCliKey ? (function() { var o = {}; o[openCliKey] = true; return o; })() : null;
			capHistoryMap(state.clientHistory, 128, protectedClients);

			var domAgg = {};
			var conns = Array.isArray(snap.connections) ? snap.connections : [];
			for (var fi = 0; fi < conns.length; fi++) {
				var fl = conns[fi];
				if (!fl || !fl.domain) continue;
				var dKey = String(fl.domain).toLowerCase();
				if (!domAgg[dKey]) domAgg[dKey] = { rx: 0, tx: 0, count: 0 };
				domAgg[dKey].rx += (Number(fl.rx_bps) || 0);
				domAgg[dKey].tx += (Number(fl.tx_bps) || 0);
				domAgg[dKey].count += 1;
			}
			var openDomKey = (state.drawerEntity && state.drawerEntity.type === 'domain' && state.drawerEntity.key)
				? String(state.drawerEntity.key).toLowerCase()
				: '';
			if (openDomKey && !domAgg[openDomKey])
				domAgg[openDomKey] = { rx: 0, tx: 0, count: 0 };

			Object.keys(domAgg).forEach(function(dKey) {
				var a = domAgg[dKey];
				appendEntitySample(state.domainHistory, dKey, {
					ts_ms: ts,
					_seq: seq,
					time: timeStr,
					rx: a.rx,
					tx: a.tx,
					rx_pps: a.count,
					tx_pps: 0,
					conntrack_count: a.count
				});
			});

			var protectedDomains = openDomKey ? (function() { var o = {}; o[openDomKey] = true; return o; })() : null;
			capHistoryMap(state.domainHistory, 120, protectedDomains);
		}

function recordClientHistory(snap) {
			recordEntityHistories(snap, Date.now());
		}

function recordIfaceHistory(snap, fastRes) {
			if (!snap || !Array.isArray(snap.interfaces) || !snap.interfaces.length) return;
			var fastTsMs = Number(fastRes && fastRes.timestamp_ms) || 0;
			if (fastTsMs > 0) {
				if (fastTsMs === lastIfaceFastTimestampMs)
					return;
				lastIfaceFastTimestampMs = fastTsMs;
			}
			var hadAnimHistory = Object.keys(state.ifaceHistory || {}).some(function(key) {
				var arr = state.ifaceHistory[key];
				return Array.isArray(arr) && arr.length >= 2;
			});
			var nowMs = Date.now();
			advanceChartAnimClockForSample(nowMs, hadAnimHistory, ctx.lastChartSampleMs);
			ctx.lastChartSampleMs = nowMs;
			var tickSeq = ++historySeqCounter;
			var tStr = utils.fmtTimeClock(nowMs);
			var wanRx = 0, wanTx = 0, wanRxPps = 0, wanTxPps = 0, wanErrRate = 0, wanDropRate = 0;
			var vpnRx = 0, vpnTx = 0, vpnRxPps = 0, vpnTxPps = 0, vpnErrRate = 0, vpnDropRate = 0;
			var topo = snap.topology || {};
			var allIfaces = snap.interfaces;
			var hasExplicitWan = allIfaces.some(function(i) {
				var role = utils.getIfaceRole(i, snap);
				return role === 'wan' || (i.kind === 'wan' && !i.is_bridge && !utils.isDsaConduitIface(i, topo));
			});
			allIfaces.forEach(function(i) {
				var role = utils.getIfaceRole(i, snap);
				var rxB = Number(i.rx_bps) || 0;
				var txB = Number(i.tx_bps) || 0;
				var rxP = Number(i.rx_pps) || 0;
				var txP = Number(i.tx_pps) || 0;
				var eR = Number(i.err_rate) || 0;
				var dR = Number(i.drop_rate) || 0;
				var isWan = hasExplicitWan
					? (role === 'wan' || (i.kind === 'wan' && !i.is_bridge && !utils.isDsaConduitIface(i, topo)))
					: (role === 'vpn_uplink' || (i.kind === 'vpn' && role !== 'vpn_server'));
				var isVpn = (role === 'vpn_uplink' || (i.kind === 'vpn' && role !== 'vpn_server'));
				if (isWan) {
					wanRx += rxB;
					wanTx += txB;
					wanRxPps += rxP;
					wanTxPps += txP;
					wanErrRate += eR;
					wanDropRate += dR;
				}
				if (isVpn) {
					vpnRx += rxB;
					vpnTx += txB;
					vpnRxPps += rxP;
					vpnTxPps += txP;
					vpnErrRate += eR;
					vpnDropRate += dR;
				}
				if (!state.ifaceHistory[i.name]) state.ifaceHistory[i.name] = [];
				state.ifaceHistory[i.name].push({
					ts_ms: nowMs,
					_seq: tickSeq,
					time: tStr,
					rx: rxB,
					tx: txB,
					rx_pps: rxP,
					tx_pps: txP,
					err_rate: eR,
					drop_rate: dR
				});
				if (state.ifaceHistory[i.name].length > utils.MAX_CHART_HISTORY)
					state.ifaceHistory[i.name].shift();
			});

			// Single-source "entire router" series: Conntrack (clients + local router, deduplicated)
			// Never sum RX/TX across different interface tiers (LAN + WAN + VPN).
			var snapSum = snap.summary || {};
			var wsCtFresh = ctx.lastConntrackWsMs > 0 && (nowMs - ctx.lastConntrackWsMs) < 2500;
			var rawSumRx = (snapSum.rx_bps != null) ? Number(snapSum.rx_bps) : (snapSum.total_rx_bps != null ? Number(snapSum.total_rx_bps) : null);
			var rawSumTx = (snapSum.tx_bps != null) ? Number(snapSum.tx_bps) : (snapSum.total_tx_bps != null ? Number(snapSum.total_tx_bps) : null);
			var ctTotalRx, ctTotalTx;
			if (!fastRes || wsCtFresh) {
				if (!fastRes) {
					lastSummaryWanRx = wanRx;
					lastSummaryWanTx = wanTx;
				}
				if (rawSumRx != null && rawSumTx != null && !(rawSumRx === 0 && rawSumTx === 0 && (wanRx > 0 || wanTx > 0))) {
					ctTotalRx = rawSumRx;
					ctTotalTx = rawSumTx;
				} else {
					ctTotalRx = wanRx;
					ctTotalTx = wanTx;
				}
			} else {
				if (rawSumRx == null || rawSumTx == null || (rawSumRx === 0 && rawSumTx === 0 && (wanRx > 0 || wanTx > 0))) {
					ctTotalRx = wanRx;
					ctTotalTx = wanTx;
				} else if (lastSummaryWanRx != null && lastSummaryWanTx != null) {
					ctTotalRx = Math.max(0, rawSumRx + (wanRx - lastSummaryWanRx));
					ctTotalTx = Math.max(0, rawSumTx + (wanTx - lastSummaryWanTx));
				} else {
					ctTotalRx = wanRx;
					ctTotalTx = wanTx;
				}
			}
			if (!state.ifaceHistory['ALL_SUM']) state.ifaceHistory['ALL_SUM'] = [];
			state.ifaceHistory['ALL_SUM'].push({
				ts_ms: nowMs,
				_seq: tickSeq,
				time: tStr,
				rx: ctTotalRx,
				tx: ctTotalTx,
				rx_pps: wanRxPps,
				tx_pps: wanTxPps,
				err_rate: wanErrRate,
				drop_rate: wanDropRate
			});
			if (state.ifaceHistory['ALL_SUM'].length > utils.MAX_CHART_HISTORY)
				state.ifaceHistory['ALL_SUM'].shift();

			var rawTrRx = (snapSum.wan_transit_rx_bps != null) ? Number(snapSum.wan_transit_rx_bps) : (snapSum.total_rx_bps != null ? Number(snapSum.total_rx_bps) : null);
			var rawTrTx = (snapSum.wan_transit_tx_bps != null) ? Number(snapSum.wan_transit_tx_bps) : (snapSum.total_tx_bps != null ? Number(snapSum.total_tx_bps) : null);
			var trRx = 0, trTx = 0;
			if (!fastRes || wsCtFresh) {
				trRx = (rawTrRx != null) ? rawTrRx : 0;
				trTx = (rawTrTx != null) ? rawTrTx : 0;
			} else if (rawTrRx != null && rawTrTx != null && (rawTrRx > 0 || rawTrTx > 0) && lastSummaryWanRx != null && lastSummaryWanTx != null) {
				trRx = Math.max(0, rawTrRx + (wanRx - lastSummaryWanRx));
				trTx = Math.max(0, rawTrTx + (wanTx - lastSummaryWanTx));
			} else if (wanRx > 0 || wanTx > 0) {
				trRx = wanRx;
				trTx = wanTx;
			}
			if (!state.ifaceHistory['CT_TRANSIT']) state.ifaceHistory['CT_TRANSIT'] = [];
			state.ifaceHistory['CT_TRANSIT'].push({
				ts_ms: nowMs,
				_seq: tickSeq,
				time: tStr,
				rx: trRx,
				tx: trTx,
				rx_pps: wanRxPps,
				tx_pps: wanTxPps,
				err_rate: 0,
				drop_rate: 0
			});
			if (state.ifaceHistory['CT_TRANSIT'].length > utils.MAX_CHART_HISTORY)
				state.ifaceHistory['CT_TRANSIT'].shift();

			if (!state.ifaceHistory['WAN_SUM']) state.ifaceHistory['WAN_SUM'] = [];
			state.ifaceHistory['WAN_SUM'].push({
				ts_ms: nowMs,
				_seq: tickSeq,
				time: tStr,
				rx: wanRx,
				tx: wanTx,
				rx_pps: wanRxPps,
				tx_pps: wanTxPps,
				err_rate: wanErrRate,
				drop_rate: wanDropRate
			});
			if (state.ifaceHistory['WAN_SUM'].length > utils.MAX_CHART_HISTORY)
				state.ifaceHistory['WAN_SUM'].shift();

			if (!state.ifaceHistory['VPN_SUM']) state.ifaceHistory['VPN_SUM'] = [];
			state.ifaceHistory['VPN_SUM'].push({
				ts_ms: nowMs,
				_seq: tickSeq,
				time: tStr,
				rx: vpnRx,
				tx: vpnTx,
				rx_pps: vpnRxPps,
				tx_pps: vpnTxPps,
				err_rate: vpnErrRate,
				drop_rate: vpnDropRate
			});
			if (state.ifaceHistory['VPN_SUM'].length > utils.MAX_CHART_HISTORY)
				state.ifaceHistory['VPN_SUM'].shift();

			var protectedIfaces = { ALL_SUM: true, CT_TRANSIT: true, WAN_SUM: true, VPN_SUM: true };
			allIfaces.forEach(function(inf) {
				if (inf && inf.name) protectedIfaces[inf.name] = true;
			});
			capHistoryMap(state.ifaceHistory, 64, protectedIfaces);

			recordEntityHistories(snap, nowMs, tStr, tickSeq);

			var rInfo = (fastRes && fastRes.router) || snap.router || {};
			state.sysHistory.push({
				ts_ms: nowMs,
				_seq: tickSeq,
				time: tStr,
				cpu_pct: (rInfo.cpu_pct !== undefined && rInfo.cpu_pct !== null) ? Number(rInfo.cpu_pct) : null,
				mem_used_pct: (rInfo.mem_used_pct !== undefined && rInfo.mem_used_pct !== null) ? Number(rInfo.mem_used_pct) : 0,
				load: rInfo.load || '0.00',
				conntrack_count: Number(rInfo.conntrack_count) || 0,
				conntrack_max: Number(rInfo.conntrack_max) || 0,
				rtt_ms: utils.computeMedianUplinkRtt(snap)
			});
			if (state.sysHistory.length > utils.MAX_CHART_HISTORY)
				state.sysHistory.shift();
		}

function isNonClientIp(ip) {
			return (api && typeof api.isNonClientIp === 'function') ? api.isNonClientIp(ip) : (!ip || typeof ip !== 'string');
		}

function recordUbusClients(clients) {
			if (!Array.isArray(clients) || !clients.length) return;
			var nextMap = {};
			for (var i = 0; i < clients.length; i++) {
				var uc = clients[i];
				if (!uc || !uc.ip || uc.is_router || isNonClientIp(uc.ip)) continue;
				nextMap[uc.ip] = Object.assign({}, uc);
			}
			ctx.ubusClientsByIp = nextMap;
		}

function applyUbusL2Fields(target, uc) {
			if (!target || !uc) return target;
			if (uc.is_wifi !== undefined) target.is_wifi = uc.is_wifi;
			if (uc.wifi !== undefined) target.wifi = uc.wifi;
			if (uc.port !== undefined) target.port = uc.port;
			if (uc.master !== undefined) target.master = uc.master;
			if (uc.conn_type !== undefined) target.conn_type = uc.conn_type;
			if (typeof uc.fdb_verified === 'boolean') target.fdb_verified = uc.fdb_verified;
			if (typeof uc.arp_verified === 'boolean') target.arp_verified = uc.arp_verified;
			if (uc.in_lan_subnet !== undefined) target.in_lan_subnet = uc.in_lan_subnet;
			if (uc.subnet_anomaly !== undefined) target.subnet_anomaly = uc.subnet_anomaly;
			if (uc.anomaly_reason !== undefined) target.anomaly_reason = uc.anomaly_reason;
			if (uc.wg_client_badge !== undefined) target.wg_client_badge = uc.wg_client_badge;
			if (uc.wg_endpoint_ip !== undefined) target.wg_endpoint_ip = uc.wg_endpoint_ip;
			if (uc.entity_type !== undefined) target.entity_type = uc.entity_type;
			if (uc.mac) target.mac = uc.mac;
			if (uc.hostname && uc.hostname !== uc.ip) {
				target.hostname = uc.hostname;
				if (!target.name || target.name === target.ip) target.name = uc.hostname;
			}
			if (uc.name && uc.name !== uc.ip && (!target.name || target.name === target.ip)) {
				target.name = uc.name;
			}
			if (uc.dev && (!target.dev || target.dev === 'br-lan')) target.dev = uc.dev;
			return target;
		}

function recomputeWanSummaryFromInterfaces(snap, fastRes) {
			if (!snap) return;
			if (!snap.summary) snap.summary = {};
			var allIfaces = Array.isArray(snap.interfaces) ? snap.interfaces : [];
			var topo = snap.topology || {};
			var wanList = allIfaces.filter(function(i) {
				if (!i || !i.name) return false;
				var role = utils.getIfaceRole(i, snap);
				return !i.is_bridge && !utils.isDsaConduitIface(i, topo) && (role === 'wan' || i.kind === 'wan');
			});
			if (wanList.length) {
				var wanRx = 0, wanTx = 0, wanDevs = [];
				wanList.forEach(function(i) {
					wanRx += Number(i.rx_bps) || 0;
					wanTx += Number(i.tx_bps) || 0;
					if (i.name) wanDevs.push(i.name);
				});
				snap.summary.wan_iface_rx_bps = wanRx;
				snap.summary.wan_iface_tx_bps = wanTx;
				snap.summary.wan_iface_devs = wanDevs;
			} else if (fastRes && (fastRes.wan_rx_bps != null || fastRes.wan_tx_bps != null)) {
				snap.summary.wan_iface_rx_bps = Number(fastRes.wan_rx_bps) || 0;
				snap.summary.wan_iface_tx_bps = Number(fastRes.wan_tx_bps) || 0;
				if (fastRes.wan_iface) snap.summary.wan_iface_devs = [fastRes.wan_iface];
			} else {
				var vpnList = allIfaces.filter(function(i) {
					if (!i || !i.name) return false;
					var role = utils.getIfaceRole(i, snap);
					return role === 'vpn_uplink' || (i.kind === 'vpn' && role !== 'vpn_server');
				});
				if (vpnList.length) {
					var vRx = 0, vTx = 0, vDevs = [];
					vpnList.forEach(function(i) {
						vRx += Number(i.rx_bps) || 0;
						vTx += Number(i.tx_bps) || 0;
						if (i.name) vDevs.push(i.name);
					});
					snap.summary.wan_iface_rx_bps = vRx;
					snap.summary.wan_iface_tx_bps = vTx;
					snap.summary.wan_iface_devs = vDevs;
				}
			}
		}

function mergeFastStatsIntoSnapshot(snap, fastRes) {
			if (!snap || !fastRes) return;
			if (fastRes.router) {
				var fr = fastRes.router;
				if (!snap.router) snap.router = {};
				if (fr.uptime != null) snap.router.uptime = fr.uptime;
				if (fr.load != null) snap.router.load = fr.load;
				if (fr.cpu_pct !== undefined) snap.router.cpu_pct = fr.cpu_pct;
				if (fr.mem_used_pct != null) snap.router.mem_used_pct = fr.mem_used_pct;
				if (fr.conntrack_count != null) snap.router.conntrack_count = fr.conntrack_count;
				if (fr.conntrack_max != null) snap.router.conntrack_max = fr.conntrack_max;
				if (state.routerStatus) {
					if (fr.uptime != null) state.routerStatus.uptime = fr.uptime;
					if (fr.load != null) state.routerStatus.load = fr.load;
					if (fr.cpu_pct !== undefined) state.routerStatus.cpu_pct = fr.cpu_pct;
					if (fr.mem_used_pct != null) state.routerStatus.mem_used_pct = fr.mem_used_pct;
					if (fr.conntrack_count != null) state.routerStatus.conntrack_count = fr.conntrack_count;
					if (fr.conntrack_max != null) state.routerStatus.conntrack_max = fr.conntrack_max;
				}
			}
			if (Array.isArray(fastRes.interfaces) && Array.isArray(snap.interfaces)) {
				var byName = {};
				fastRes.interfaces.forEach(function(fi) {
					if (fi && fi.name) byName[fi.name] = fi;
				});
				var errDeltaTot = 0;
				snap.interfaces.forEach(function(cur) {
					if (!cur || !cur.name) return;
					var fi = byName[cur.name];
					if (fi) {
						if (fi.state && !(fi.state === 'unknown' && cur.state === 'up'))
							cur.state = fi.state;
						cur.rx_bps = Number(fi.rx_bps) || 0;
						cur.tx_bps = Number(fi.tx_bps) || 0;
						cur.rx_pps = Number(fi.rx_pps) || 0;
						cur.tx_pps = Number(fi.tx_pps) || 0;
						cur.rx_bytes = Number(fi.rx_bytes) || 0;
						cur.tx_bytes = Number(fi.tx_bytes) || 0;
						cur.rx_packets = Number(fi.rx_packets) || 0;
						cur.tx_packets = Number(fi.tx_packets) || 0;
						cur.rx_errors = Number(fi.rx_errors) || 0;
						cur.tx_errors = Number(fi.tx_errors) || 0;
						cur.rx_drops = Number(fi.rx_drops) || 0;
						cur.tx_drops = Number(fi.tx_drops) || 0;
						cur.err_delta = Number(fi.err_delta) || 0;
						cur.drop_delta = Number(fi.drop_delta) || 0;
						cur.err_rate = Number(fi.err_rate) || 0;
						cur.drop_rate = Number(fi.drop_rate) || 0;
						if (cur.hw_err_delta !== undefined) cur.hw_err_delta = cur.err_delta;
						if (cur.hw_errors !== undefined) cur.hw_errors = cur.rx_errors + cur.tx_errors;
					}
					if (!cur.is_bridge)
						errDeltaTot += utils.ifaceHwErrDelta(cur);
				});
				if (!snap.summary) snap.summary = {};
				snap.summary.hw_err_delta_total = errDeltaTot;
				recomputeWanSummaryFromInterfaces(snap, fastRes);
			}
		}

var inFlight = false;

var hasFullUbusBase = false;

var lastSnapshotHadSockets = true;

var lastSnapshotHadDns = true;

var lastSnapshotHadTopology = true;

function fetchFirewallData(force) {
	if (state.firewallLoading && !force) return Promise.resolve(state.firewallData);
	state.firewallLoading = true;
	return api.callGetFirewallData().then(function(res) {
		state.firewallLoading = false;
		if (res) {
			state.firewallData = res;
		}
		if (state.activeTab === 'firewall' && (state.firewallSubtab || 'fw') === 'fw') {
			if (ctx.updateFirewallInPlace && document.getElementById('sm-fw-body')) {
				ctx.updateFirewallInPlace(contentEl);
			} else {
				renderTab({ background: true });
			}
		}
		return state.firewallData;
	}).catch(function() {
		state.firewallLoading = false;
		if (state.activeTab === 'firewall' && (state.firewallSubtab || 'fw') === 'fw') {
			if (ctx.updateFirewallInPlace && document.getElementById('sm-fw-body')) {
				ctx.updateFirewallInPlace(contentEl);
			}
		}
		return state.firewallData;
	});
}

function fetchLimits() {
			api.callGetLimits().then(function(res) {
				if (res) {
					state.limitsData = res;
					if ((state.activeTab === 'limits' || state.activeTab === 'firewall') && (state.firewallSubtab || 'fw') === 'qos') {
						if (ctx.updateLimitsInPlace && document.getElementById('sm-limits-tbody')) {
							ctx.updateLimitsInPlace();
						} else {
							var formPanel = document.getElementById('sm-limits-form-panel');
							var hasActiveFocus = (formPanel && formPanel.contains(document.activeElement)) || hasFocusedFormControl(contentEl);
							if (!ctx.state.limitsFormOpen && !ctx.state.editingRuleId && !ctx.state.prefillLimit && !hasActiveFocus) {
								renderTab({ background: true });
							}
						}
					} else if (state.activeTab === 'dashboard' && state.snapshot) {
						ctx.updateDashboardChartsInPlace(state.snapshot.interfaces || []);
					}
				}
			}).catch(function() {});
		}

function getSlowPollMs() {
			if (ctx.daemonWs && ctx.daemonWs.isOpen() && ctx.lastSlowWsMs > 0 && (Date.now() - ctx.lastSlowWsMs) < 25000)
				return 25000;
			var cur = Math.max(1000, Number(state.pollMs) || 2000);
			if (state.activeTab === 'dashboard' && ctx.fastSupported)
				return Math.max(3000, cur);
			return cur;
		}

function scheduleNext(startedAtMs) {
			if (ctx.pollTimer) { clearTimeout(ctx.pollTimer); ctx.pollTimer = null; }
			if (!root.isConnected) {
				if (ctx.daemonWs) { ctx.daemonWs.close(); ctx.daemonWs = null; }
				return;
			}
			if (ctx.daemonWsSetPollMs) ctx.daemonWsSetPollMs(getEffectivePollMs());
			if (state.paused) return;
			var elapsed = startedAtMs ? Math.max(0, Date.now() - startedAtMs) : 0;
			var delay = Math.max(200, getSlowPollMs() - elapsed);
			ctx.pollTimer = setTimeout(pollOnce, delay);
		}

function scheduleFastNext() {
			if (ctx.fastTimer) { clearTimeout(ctx.fastTimer); ctx.fastTimer = null; }
			if (!root.isConnected || state.paused || !ctx.fastSupported) return;
			if (ctx.daemonWs && ctx.daemonWs.isOpen()) return;
			var eff = getEffectivePollMs();
			var now = Date.now();
			var lastSampleMs = Number(ctx.lastChartSampleMs) || 0;
			var dueMs = lastSampleMs > 0 ? (lastSampleMs + eff) : (now + eff);
			if (dueMs <= now)
				dueMs = now + eff;
			ctx.nextFastDueMs = dueMs;
			ctx.fastTimer = setTimeout(fastPollOnce, Math.max(20, dueMs - now));
		}

function isFastRpcMissingError(err) {
			var msg = err && err.message ? String(err.message) : '';
			return msg.indexOf('Method not found') >= 0 || msg.indexOf('Object not found') >= 0;
		}

function bootstrapFastRing() {
			if (fastRingBootstrapped || !ctx.fastSupported || !state.snapshot) return;
			fastRingBootstrapped = true;
			api.callGetFastStats(true).then(function(res) {
				if (!root.isConnected || !state.snapshot) return;
				if (res && Array.isArray(res.ring) && res.ring.length) {
					applyRingHistory(res, state.snapshot);
					if (res.router && state.snapshot.router && res.router.cpu_pct !== undefined)
						state.snapshot.router.cpu_pct = res.router.cpu_pct;
					updateTopbar();
					if (state.activeTab === 'dashboard' && document.getElementById('sm-dash-kpi'))
						ctx.updateDashboardFastInPlace();
				}
			}).catch(function(err) {
				if (isFastRpcMissingError(err)) ctx.fastSupported = false;
			});
		}

function fastPollOnce() {
			if (!root.isConnected) {
				stopChartAnim();
				if (ctx.daemonWs) { ctx.daemonWs.close(); ctx.daemonWs = null; }
				return;
			}
			if (state.paused || !state.snapshot || !ctx.fastSupported) return;
			if (ctx.daemonWs && ctx.daemonWs.isOpen()) return;
			if (ctx.fastInFlight) return;
			ctx.fastInFlight = true;
			ctx.fastStartedAtMs = Date.now();
			var tFastReq = perfNowMs();
			var needRing = !fastRingBootstrapped;

			api.callGetFastStats(needRing).then(function(res) {
				ctx.fastInFlight = false;
				if (!root.isConnected) return;
				recordPerfSample('fastRpc', perfNowMs() - tFastReq);
				if (res && res.perf && res.perf.total_ms != null)
					recordPerfSample('fastBackend', res.perf.total_ms);
				if (res && Array.isArray(res.interfaces)) {
					ctx.lastFastOkMs = Date.now();
					if (needRing) {
						fastRingBootstrapped = true;
						if (Array.isArray(res.ring) && res.ring.length)
							applyRingHistory(res, state.snapshot);
					}
					mergeFastStatsIntoSnapshot(state.snapshot, res);
					state.lastUpdatedMs = Date.now();
					recordIfaceHistory(state.snapshot, res);
					updateTopbar();
					if (state.activeTab === 'dashboard' && document.getElementById('sm-dash-kpi')) {
						var tFastDom0 = perfNowMs();
						ctx.updateDashboardFastInPlace();
						recordPerfSample('fastDom', perfNowMs() - tFastDom0);
					}
					if (state.drawerEntity && ctx.updateEntityDrawerInPlace)
						ctx.updateEntityDrawerInPlace();
				}
				scheduleFastNext();
			}).catch(function(err) {
				ctx.fastInFlight = false;
				if (!root.isConnected) return;
				if (isFastRpcMissingError(err)) {
					ctx.fastSupported = false;
					return;
				}
				scheduleFastNext();
			});
		}

function fallbackFetchRouterStatus() {
			api.callGetStatus().then(function(st) {
				if (!root.isConnected) return;
				if (st && typeof st === 'object' && Object.keys(st).length > 0) {
					if (st.daemon_port && api.setDaemonPort)
						api.setDaemonPort(st.daemon_port);
					state.routerStatus = st;
					updateTopbar();
					if (state.activeTab === 'settings')
						ctx.updateSettingsInPlace();
				}
			}).catch(function() {});
		}

function pollOnce(force, userInitiated) {
			if (!root.isConnected) {
				ctx.stopGraphAnim();
				stopChartAnim();
				return;
			}
			var wsSlowFresh = !!(state.snapshot && hasFullUbusBase && ctx.daemonWs && ctx.daemonWs.isOpen() &&
				ctx.lastSlowWsMs > 0 && (Date.now() - ctx.lastSlowWsMs) < 25000);
			if (!force && wsSlowFresh) {
				scheduleNext(Date.now());
				return;
			}
			if (inFlight) return;
			inFlight = true;
			var startedAt = Date.now();
			var tSnapReq = perfNowMs();

			var includeDns = (state.activeTab === 'dns' || !state.snapshot);
			var includeSockets = (state.activeTab === 'connections' || state.activeTab === 'topology' || !state.snapshot);
			var includeTopology = (state.activeTab === 'topology' || !state.snapshot);
			api.callGetSnapshot(includeDns, includeSockets, includeTopology).then(function(res) {
				inFlight = false;
				if (!root.isConnected) return;
				recordPerfSample('snapRpc', perfNowMs() - tSnapReq);
				if (res && res.perf) {
					if (res.perf.total_ms != null)
						recordPerfSample('snapBackend', res.perf.total_ms);
					state.perfStats.snapStages = res.perf.stages || null;
					state.perfStats.snapCached = !!res.perf.cached;
					state.perfStats.snapLightweightTopo = !!res.perf.lightweight_topology;
				}
				if (res && res.router) {
					hasFullUbusBase = true;
					var firstLoad = !state.snapshot;
					var prevSnap = state.snapshot;
					if (!includeDns && prevSnap) {
						if ((!Array.isArray(res.dns_queries) || !res.dns_queries.length) && Array.isArray(prevSnap.dns_queries) && prevSnap.dns_queries.length)
							res.dns_queries = prevSnap.dns_queries;
						if ((!Array.isArray(res.top_domains) || !res.top_domains.length) && Array.isArray(prevSnap.top_domains))
							res.top_domains = prevSnap.top_domains;
						if (prevSnap.dns_stats && typeof prevSnap.dns_stats === 'object') {
							var prevDnsHasData = Number(prevSnap.dns_stats.total) > 0 ||
								prevSnap.dns_stats.probe_rtt_ms != null ||
								(Array.isArray(prevSnap.dns_stats.timeline_buckets) && prevSnap.dns_stats.timeline_buckets.length > 0) ||
								(Array.isArray(prevSnap.dns_stats.latency_samples) && prevSnap.dns_stats.latency_samples.length > 0) ||
								hasNonZeroDnsBypass(prevSnap.dns_stats.bypass);
							if ((!res.dns_stats || !Number(res.dns_stats.total)) && prevDnsHasData) {
								res.dns_stats = prevSnap.dns_stats;
							}
						}
					}
					if (!includeSockets && prevSnap) {
						if (Array.isArray(prevSnap.local_sockets))
							res.local_sockets = prevSnap.local_sockets;
						if (res.summary && prevSnap.summary && prevSnap.summary.socket_count != null)
							res.summary.socket_count = prevSnap.summary.socket_count;
					}
					if (Array.isArray(res.clients)) {
						res.clients = res.clients.filter(function(c) {
							return c && c.ip && !c.is_router && !isNonClientIp(c.ip);
						});
						var isUbusOrEnriched = (!res.perf || !res.perf.daemon) || res.clients.some(function(c) {
							return c && (c.is_wifi || c.wifi || c.port || c.fdb_verified === true || c.arp_verified === true || c.wg_client_badge);
						});
						if (isUbusOrEnriched && res.clients.length) {
							recordUbusClients(res.clients);
						}
						if (res.summary) res.summary.client_count = res.clients.length;
					}
					lastSnapshotHadDns = includeDns;
					lastSnapshotHadSockets = includeSockets;
					lastSnapshotHadTopology = includeTopology && !(res.topology && res.topology.lightweight);
					var fastLoopActive = !firstLoad && ctx.fastSupported && ctx.lastFastOkMs > 0 && (Date.now() - ctx.lastFastOkMs) < Math.max(4000, getEffectivePollMs() * 2.5);
					if (fastLoopActive && prevSnap && Array.isArray(prevSnap.interfaces) && Array.isArray(res.interfaces)) {
						var prevIfMap = {};
						prevSnap.interfaces.forEach(function(pi) {
							if (pi && pi.name) prevIfMap[pi.name] = pi;
						});
						res.interfaces.forEach(function(ri) {
							if (!ri || !ri.name) return;
							var pi = prevIfMap[ri.name];
							if (pi) {
								ri.rx_bps = pi.rx_bps;
								ri.tx_bps = pi.tx_bps;
								ri.rx_pps = pi.rx_pps;
								ri.tx_pps = pi.tx_pps;
								ri.rx_bytes = pi.rx_bytes;
								ri.tx_bytes = pi.tx_bytes;
								ri.rx_packets = pi.rx_packets;
								ri.tx_packets = pi.tx_packets;
								ri.err_delta = pi.err_delta;
								ri.drop_delta = pi.drop_delta;
								ri.err_rate = pi.err_rate;
								ri.drop_rate = pi.drop_rate;
							}
						});
						recomputeWanSummaryFromInterfaces(res, null);
					}
					state.snapshot = res;
					state.routerStatus = res.router;
					if (res && res.config)
						state.config = res.config;
					state.lastError = null;
					if (!fastLoopActive) {
						state.lastUpdatedMs = Date.now();
						recordIfaceHistory(res);
					} else if (!(ctx.daemonWs && ctx.daemonWs.isOpen())) {
						recordEntityHistories(res);
					}
					updateTopbar();
					fetchAlertsIfNeeded(false);
					if (firstLoad)
						renderTab({ background: true });
					else
						refreshCurrentTabDataOnly(userInitiated ? { force: true } : { fromLive: true });

					if (((!includeSockets && (state.activeTab === 'connections' || state.activeTab === 'topology')) ||
						 (!includeDns && state.activeTab === 'dns') ||
						 (!includeTopology && state.activeTab === 'topology')) && !state.paused && root.isConnected) {
						setTimeout(pollOnce, 10);
					} else if (ctx.fastSupported && !state.paused) {
						if (firstLoad || (!ctx.fastTimer && !ctx.fastInFlight))
							fastPollOnce();
					} else if (firstLoad && !fastRingBootstrapped && ctx.fastSupported && (state.ifaceHistory['ALL_SUM'] || []).length < 2) {
						bootstrapFastRing();
					}
				} else {
					var isAuthErr = (api.isAuthError && api.isAuthError());
					if (isAuthErr || (res === null && !state.snapshot)) {
						state.authError = true;
						state.lastError = 'Сессия LuCI истекла (401 Unauthorized)';
					} else {
						state.lastError = 'Пустой ответ от luci.observatory';
					}
					updateTopbar();
					if (!state.snapshot) renderTab({ background: true });
					fallbackFetchRouterStatus();
				}
				scheduleNext(startedAt);
			}).catch(function(err) {
				inFlight = false;
				if (!root.isConnected) return;
				var isAuth = (err && (err.status === 401 || err.status === 403 || String(err.message).indexOf('401') >= 0 || String(err.message).indexOf('unauthorized') >= 0 || String(err.message).indexOf('Access denied') >= 0));
				if (isAuth || (api.isAuthError && api.isAuthError())) {
					state.authError = true;
					state.lastError = 'Сессия LuCI истекла (401 Unauthorized)';
				} else {
					state.lastError = err ? err.message : 'Сбой вызова RPC';
				}
				updateTopbar();
				if (!state.snapshot) renderTab({ background: true });
				fallbackFetchRouterStatus();
				scheduleNext(startedAt);
			});
		}

pauseBtn.addEventListener('click', function() {
			state.paused = !state.paused;
			updateTopbar();
			if (state.paused) {
				if (ctx.pollTimer) { clearTimeout(ctx.pollTimer); ctx.pollTimer = null; }
				if (ctx.fastTimer) { clearTimeout(ctx.fastTimer); ctx.fastTimer = null; }
				stopProxyLivePoller();
				ctx.nextFastDueMs = 0;
				stopChartAnim();
			} else {
				ctx.nextFastDueMs = 0;
				resetChartAnimClock(1);
				pollOnce();
				if (ctx.daemonWs && ctx.daemonWs.isOpen()) {
					var eff = getEffectivePollMs();
					if (ctx.daemonWsSetPollMs) ctx.daemonWsSetPollMs(eff);
				} else if (ctx.fastSupported && state.snapshot) {
					fastPollOnce();
				}
				if (state.activeTab === 'proxy')
					startProxyLivePoller(true);
				syncChartAnimLoop();
			}
		});

refreshBtn.addEventListener('click', function() {
			if (api.resetDaemonBackoff) api.resetDaemonBackoff();
			if (state.activeTab === 'firewall') {
				if ((state.firewallSubtab || 'fw') === 'qos') fetchLimits();
				else fetchFirewallData(true);
			}
			if (state.activeTab === 'limits') fetchLimits();
			if (state.activeTab === 'dashboard') ctx.fetchHistory(true);
			if (state.activeTab === 'proxy') ctx.fetchProxyData(true);
			if (state.activeTab === 'vpn') { ctx.fetchVpnData(true); ctx.fetchWarpscoutStatus(true); }
			fetchAlertsIfNeeded(true);
			pollOnce(true, true);
		});

function isEditableKeyTarget(el) {
			if (!el || typeof el !== 'object') return false;
			var tag = String(el.tagName || '').toUpperCase();
			if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT')
				return true;
			if (el.isContentEditable)
				return true;
			if (typeof el.getAttribute === 'function') {
				var ce = el.getAttribute('contenteditable');
				if (ce === '' || ce === 'true' || ce === 'plaintext-only')
					return true;
			}
			return false;
		}

function isInteractiveOrCanvasKeyTarget(el) {
			if (!el || typeof el !== 'object') return false;
			if (isEditableKeyTarget(el)) return true;
			var tag = String(el.tagName || '').toUpperCase();
			if (tag === 'CANVAS' || tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY' || tag === 'DETAILS')
				return true;
			if (el.classList && el.classList.contains('sm-canvas'))
				return true;
			if (typeof el.getAttribute === 'function' && el.getAttribute('role') === 'button')
				return true;
			return false;
		}

var shortcutTabByDigit = {
			'1': 'dashboard',
			'2': 'topology',
			'3': 'clients',
			'4': 'connections',
			'5': 'proxy',
			'6': 'vpn',
			'7': 'dns',
			'8': 'firewall',
			'9': 'settings'
		};

function onDocKeyDown(ev) {
			if (!root.isConnected) {
				if (document.removeEventListener) document.removeEventListener('keydown', onDocKeyDown);
				return;
			}
			if (!ev) return;
			if (ev.ctrlKey || ev.metaKey || ev.altKey)
				return;
			if (ev.key === 'Escape' && themePickerOpen) {
				if (ev.preventDefault) ev.preventDefault();
				setThemePickerOpen(false, { focusTrigger: true });
				return;
			}
			if (ev.key === 'Escape' && shellActionsCompact && shellActionsOpen) {
				if (ev.preventDefault) ev.preventDefault();
				setShellActionsOpen(false, { focusToggle: true });
				return;
			}
			var tgt = ev.target || null;
			var act = (typeof document !== 'undefined' && document.activeElement) ? document.activeElement : null;
			if (isEditableKeyTarget(tgt) || isEditableKeyTarget(act))
				return;

			var key = ev.key;
			if (key === 'Escape') {
				if (state.shortcutsModalOpen) {
					if (ev.preventDefault) ev.preventDefault();
					closeShortcutsModal();
					return;
				}
				if (state.dashCustomizerOpen || state.ifaceColsPopOpen) {
					if (ev.preventDefault) ev.preventDefault();
					if (state.dashCustomizerOpen) {
						state.dashCustomizerOpen = false;
						var presetPop = document.getElementById('sm-dash-preset-popover');
						if (presetPop) presetPop.className = 'sm-popover';
						var presetBtn = document.getElementById('sm-dash-preset-btn');
						if (presetBtn) {
							presetBtn.className = 'obs-chip';
							presetBtn.setAttribute('aria-expanded', 'false');
							presetBtn.setAttribute('aria-pressed', 'false');
						}
					}
					if (state.ifaceColsPopOpen) {
						state.ifaceColsPopOpen = false;
						var colsPop = document.getElementById('sm-dash-cols-pop');
						if (colsPop) colsPop.style.display = 'none';
					}
					return;
				}
				if (state.drawerEntity) {
					if (ev.preventDefault) ev.preventDefault();
					ctx.closeEntityDrawer();
					return;
				}
				if (state.topoExpanded || state.expandedChartId) {
					if (ev.preventDefault) ev.preventDefault();
					state.topoExpanded = false;
					state.expandedChartId = null;
					exitNativeFullscreen();
					renderTab();
					redrawActiveCanvasesAfterLayout();
				}
				return;
			}

			if (key === '/' && !ev.shiftKey) {
				if (ev.preventDefault) ev.preventDefault();
				toggleSearchBar(true);
				return;
			}

			if (key === '?' || (key === '/' && ev.shiftKey)) {
				if (ev.preventDefault) ev.preventDefault();
				toggleShortcutsModal();
				return;
			}

			if (key === ' ' || ev.code === 'Space') {
				if (isInteractiveOrCanvasKeyTarget(tgt) || isInteractiveOrCanvasKeyTarget(act))
					return;
				if (ev.preventDefault) ev.preventDefault();
				if (pauseBtn && typeof pauseBtn.click === 'function')
					pauseBtn.click();
				return;
			}

			if (!ev.shiftKey && Object.prototype.hasOwnProperty.call(shortcutTabByDigit, key)) {
				if (ev.preventDefault) ev.preventDefault();
				var shortcutTabId = shortcutTabByDigit[key];
				switchTab(shortcutTabId);
				if (tabEls[shortcutTabId] && typeof tabEls[shortcutTabId].focus === 'function')
					tabEls[shortcutTabId].focus();
				return;
			}

			if (key === 'r' && !ev.shiftKey) {
				if (ev.preventDefault) ev.preventDefault();
				if (refreshBtn && typeof refreshBtn.click === 'function')
					refreshBtn.click();
			}
		}

function onDocClickOutside(ev) {
			if (!root.isConnected) {
				if (document.removeEventListener) document.removeEventListener('click', onDocClickOutside);
				return;
			}
			var clickTarget = ev ? ev.target : null;
			if (themePickerOpen && clickTarget && !themePickerEl.contains(clickTarget))
				setThemePickerOpen(false);
			if (shellActionsCompact && shellActionsOpen && clickTarget && !shellActionsEl.contains(clickTarget))
				setShellActionsOpen(false);
			if (!state.ifaceColsPopOpen) return;
			var el = clickTarget;
			var inside = false;
			while (el && el !== document) {
				if (el.classList && el.classList.contains('sm-col-picker-wrap')) {
					inside = true;
					break;
				}
				el = el.parentNode;
			}
			if (!inside) {
				state.ifaceColsPopOpen = false;
				var pop = document.getElementById('sm-dash-cols-pop');
				if (pop) pop.style.display = 'none';
			}
		}

function onVisibilityChange() {
			if (!root.isConnected) {
				stopProxyLivePoller();
				if (ctx.daemonWs) { ctx.daemonWs.close(); ctx.daemonWs = null; }
				if (document.removeEventListener) document.removeEventListener('visibilitychange', onVisibilityChange);
				return;
			}
			if (document.hidden) {
				stopProxyLivePoller();
				stopChartAnim();
			} else {
				resetChartAnimClock(1);
				if (state.activeTab === 'proxy' && !state.paused) {
					ctx.lastProxyLiveSampleMs = Date.now() - Math.max(400, Number(ctx.proxyLivePeriodMs) || 1000);
					startProxyLivePoller(false);
				}
				syncChartAnimLoop();
			}
		}

function onFullscreenChange() {
			if (!root.isConnected) {
				if (document.removeEventListener) document.removeEventListener('fullscreenchange', onFullscreenChange);
				return;
			}
			if (!document.fullscreenElement && (state.topoExpanded || state.expandedChartId)) {
				state.topoExpanded = false;
				state.expandedChartId = null;
				renderTab();
				redrawActiveCanvasesAfterLayout();
			}
		}

function removeShellActionsMediaListener() {
			if (!shellActionsMedia) return;
			if (shellActionsMedia.removeEventListener)
				shellActionsMedia.removeEventListener('change', onShellActionsMediaChange);
			else if (shellActionsMedia.removeListener)
				shellActionsMedia.removeListener(onShellActionsMediaChange);
		}

function onShellActionsMediaChange() {
			if (!root.isConnected) {
				removeShellActionsMediaListener();
				return;
			}
			syncShellActions();
		}

function onWindowResize() {
			if (!root.isConnected) {
				if (window.removeEventListener) window.removeEventListener('resize', onWindowResize);
				removeShellActionsMediaListener();
				cleanupNativeHeaderMetrics();
				return;
			}
			syncNativeHeaderMetrics();
			if (luciNavHostEl) syncLuciNavigation();
			syncLuciBarNativeAlignment();
			syncShellActions();
			redrawActiveCanvasesAfterLayout();
		}

function onStorageThemeChange(ev) {
			if (!root.isConnected) {
				if (window.removeEventListener) window.removeEventListener('storage', onStorageThemeChange);
				return;
			}
			if (!ev || !ev.key) return;
			if (ev.key === 'sm_theme_v1' || ev.key === 'sm_ui_theme_v1') {
				var raw = ev.newValue || (styles.DEFAULT_THEME_ID || 'calm-slate');
				var norm = styles.normalizeThemeId ? styles.normalizeThemeId(raw) : raw;
				if (norm !== state.uiTheme) setUiTheme(norm, { skipPersist: true });
			} else if (ev.key === 'sm_ui_density_v1') {
				var normD = styles.normalizeDensityId ? styles.normalizeDensityId(ev.newValue || 'normal') : (ev.newValue || 'normal');
				if (normD !== state.uiDensity) setUiDensity(normD, { skipPersist: true });
			} else if (ev.key === 'sm_ui_font_v1') {
				var normF = styles.normalizeFontId ? styles.normalizeFontId(ev.newValue || 'inter') : (ev.newValue || 'inter');
				if (normF !== state.uiFont) setUiFont(normF, { skipPersist: true });
			} else if (ev.key === 'sm_ui_font_size_v1') {
				var normS = styles.normalizeFontSizeId ? styles.normalizeFontSizeId(ev.newValue || 'md') : (ev.newValue || 'md');
				if (normS !== state.uiFontSize) setUiFontSize(normS, { skipPersist: true });
			} else if (ev.key === 'sm_notify_auto_v1') {
				var onN = ev.newValue !== '0';
				if (onN !== state.notifyAutoDismiss) setNotifyAutoDismiss(onN, { skipPersist: true });
			}
		}

function onDocSelectInteract(ev) {
			if (!root.isConnected) {
				if (document.removeEventListener) {
					document.removeEventListener('pointerdown', onDocSelectInteract, true);
					document.removeEventListener('mousedown', onDocSelectInteract, true);
					document.removeEventListener('change', onDocSelectDone, true);
				}
				return;
			}
			var tgt = ev && ev.target;
			if (!tgt || !tgt.tagName) return;
			var selEl = null;
			if (String(tgt.tagName).toUpperCase() === 'SELECT') selEl = tgt;
			else if (typeof tgt.closest === 'function') selEl = tgt.closest('select');
			if (selEl && root.contains(selEl)) {
				lastSelectInteractEl = selEl;
				lastSelectInteractAtMs = Date.now();
			} else if (lastSelectInteractEl && tgt !== lastSelectInteractEl && !lastSelectInteractEl.contains(tgt)) {
				lastSelectInteractEl = null;
				lastSelectInteractAtMs = 0;
			}
		}

function onDocSelectDone(ev) {
			if (!root.isConnected) return;
			var tgt = ev && ev.target;
			if (tgt && lastSelectInteractEl === tgt) {
				lastSelectInteractAtMs = 0;
			}
		}

if (document.addEventListener) {
			document.addEventListener('keydown', onDocKeyDown);
			document.addEventListener('click', onDocClickOutside);
			document.addEventListener('visibilitychange', onVisibilityChange);
			document.addEventListener('fullscreenchange', onFullscreenChange);
			document.addEventListener('pointerdown', onDocSelectInteract, true);
			document.addEventListener('mousedown', onDocSelectInteract, true);
			document.addEventListener('change', onDocSelectDone, true);
		}

if (window.addEventListener) {
			window.addEventListener('resize', onWindowResize);
			window.addEventListener('storage', onStorageThemeChange);
		}

if (shellActionsMedia) {
			if (shellActionsMedia.addEventListener)
				shellActionsMedia.addEventListener('change', onShellActionsMediaChange);
			else if (shellActionsMedia.addListener)
				shellActionsMedia.addListener(onShellActionsMediaChange);
		}

		function hasNonZeroDnsBypass(byp) {
			if (!byp || typeof byp !== 'object') return false;
			var numKeys = ['dnsmasq_matched_conns', 'dnsmasq_clients', 'ext_dns53_conns', 'dot_doh_conns', 'dot_853_conns', 'doh_443_conns', 'doh_suspect_clients'];
			for (var i = 0; i < numKeys.length; i++) {
				if (Number(byp[numKeys[i]]) > 0) return true;
			}
			var arrKeys = ['ext_dns53_clients', 'ext_dns53_servers', 'dot_doh_clients', 'doh_servers'];
			for (var j = 0; j < arrKeys.length; j++) {
				if (Array.isArray(byp[arrKeys[j]]) && byp[arrKeys[j]].length > 0) return true;
			}
			return false;
		}

		// In-LuCI live WebSocket stream from native C++ observatory_d (:9095) with silent rpcd/HTTP fallback
		function overlaySlowSnapshot(snap, us) {
			var prevR = snap.router || {};
			var mergedR = Object.assign({}, us.router);
			if (ctx.lastFastOkMs > 0) {
				if (prevR.uptime != null) mergedR.uptime = prevR.uptime;
				if (prevR.load != null) mergedR.load = prevR.load;
				if (prevR.cpu_pct !== undefined) mergedR.cpu_pct = prevR.cpu_pct;
				if (prevR.mem_used_pct != null) mergedR.mem_used_pct = prevR.mem_used_pct;
				if (prevR.conntrack_count != null) mergedR.conntrack_count = prevR.conntrack_count;
				if (prevR.conntrack_max != null) mergedR.conntrack_max = prevR.conntrack_max;
			}
			if (prevR.dns_log_enabled !== undefined && us.router.dns_log_enabled === undefined) {
				mergedR.dns_log_enabled = prevR.dns_log_enabled;
			}
			snap.router = mergedR;
			state.routerStatus = mergedR;
			if (us.diagnostics) snap.diagnostics = us.diagnostics;
			if (us.config) { snap.config = us.config; state.config = us.config; }
			if (us.topology) {
				snap.topology = us.topology;
				lastSnapshotHadTopology = !(us.topology.lightweight);
			}
			if (Array.isArray(us.uplink_health)) snap.uplink_health = us.uplink_health;
			if (us.kernel_net) snap.kernel_net = us.kernel_net;
			if (Array.isArray(us.local_sockets)) {
				snap.local_sockets = us.local_sockets;
				lastSnapshotHadSockets = true;
			}
			if (Array.isArray(us.state_incidents)) snap.state_incidents = us.state_incidents;
			if (us.summary && typeof us.summary === 'object') {
				var prevSum = snap.summary || {};
				snap.summary = Object.assign({}, us.summary, prevSum);
				if (us.summary.socket_count != null) snap.summary.socket_count = us.summary.socket_count;
				if (us.summary.ip_dns_map_size > 0 && !(prevSum.ip_dns_map_size > 0)) {
					snap.summary.ip_dns_map_size = us.summary.ip_dns_map_size;
				}
			}
			// Never overwrite live daemon dns_stats or dns_queries with empty ubus (include_dns: false) zeros
			var prevDns = (snap.dns_stats && typeof snap.dns_stats === 'object') ? snap.dns_stats : null;
			var nextDns = (us.dns_stats && typeof us.dns_stats === 'object') ? us.dns_stats : null;
			if (nextDns) {
				var prevHasTimeline = !!(prevDns && Array.isArray(prevDns.timeline_buckets) && prevDns.timeline_buckets.length > 0);
				var prevHasLatency = !!(prevDns && Array.isArray(prevDns.latency_samples) && prevDns.latency_samples.length > 0);
				var prevHasTotal = !!(prevDns && Number(prevDns.total) > 0);
				var prevHasBypass = !!(prevDns && hasNonZeroDnsBypass(prevDns.bypass));
				var nextHasTimeline = Array.isArray(nextDns.timeline_buckets) && nextDns.timeline_buckets.length > 0;
				var nextHasLatency = Array.isArray(nextDns.latency_samples) && nextDns.latency_samples.length > 0;
				var nextHasTotal = Number(nextDns.total) > 0;
				var nextHasBypass = hasNonZeroDnsBypass(nextDns.bypass);

				if (!prevHasTotal && !prevHasTimeline && !prevHasLatency) {
					if (nextHasTotal || nextHasTimeline || nextHasLatency || nextHasBypass) {
						var adoptedDns = Object.assign({}, prevDns || {}, nextDns);
						if (prevHasBypass && !nextHasBypass) adoptedDns.bypass = prevDns.bypass;
						snap.dns_stats = adoptedDns;
					}
				} else {
					var mergedDns = (!prevHasTotal && nextHasTotal)
						? Object.assign({}, prevDns, nextDns)
						: Object.assign({}, prevDns);
					if (prevHasTimeline) mergedDns.timeline_buckets = prevDns.timeline_buckets;
					else if (nextHasTimeline) mergedDns.timeline_buckets = nextDns.timeline_buckets;
					if (prevHasLatency) mergedDns.latency_samples = prevDns.latency_samples;
					else if (nextHasLatency) mergedDns.latency_samples = nextDns.latency_samples;
					if (prevHasBypass) mergedDns.bypass = prevDns.bypass;
					else if (nextHasBypass) mergedDns.bypass = nextDns.bypass;
					snap.dns_stats = mergedDns;
				}
			}
			if ((!Array.isArray(snap.dns_queries) || !snap.dns_queries.length) && Array.isArray(us.dns_queries) && us.dns_queries.length) {
				snap.dns_queries = us.dns_queries;
			}
			if (Array.isArray(us.interfaces)) {
				if (ctx.lastFastOkMs > 0 && Array.isArray(snap.interfaces)) {
					var prevIfMap = {};
					snap.interfaces.forEach(function(pi) { if (pi && pi.name) prevIfMap[pi.name] = pi; });
					us.interfaces.forEach(function(ri) {
						if (!ri || !ri.name) return;
						var pi = prevIfMap[ri.name];
						if (pi) {
							if (pi.state && !(pi.state === 'unknown' && ri.state === 'up')) ri.state = pi.state;
							ri.rx_bps = pi.rx_bps;
							ri.tx_bps = pi.tx_bps;
							ri.rx_pps = pi.rx_pps;
							ri.tx_pps = pi.tx_pps;
							ri.rx_bytes = pi.rx_bytes;
							ri.tx_bytes = pi.tx_bytes;
							ri.rx_packets = pi.rx_packets;
							ri.tx_packets = pi.tx_packets;
							ri.rx_errors = pi.rx_errors;
							ri.tx_errors = pi.tx_errors;
							ri.rx_drops = pi.rx_drops;
							ri.tx_drops = pi.tx_drops;
							ri.err_delta = pi.err_delta;
							ri.drop_delta = pi.drop_delta;
							ri.err_rate = pi.err_rate;
							ri.drop_rate = pi.drop_rate;
						}
					});
				}
				snap.interfaces = us.interfaces;
				recomputeWanSummaryFromInterfaces(snap, null);
			}
			if (Array.isArray(us.clients) && us.clients.length) {
				recordUbusClients(us.clients);
				var ubusCliByIp = ctx.ubusClientsByIp || {};
				if (ctx.lastConntrackWsMs > 0 && Array.isArray(snap.clients) && snap.clients.length) {
					var mergedClients = [];
					var seenIps = {};
					snap.clients.forEach(function(sc) {
						if (!sc || !sc.ip || sc.is_router || isNonClientIp(sc.ip)) return;
						var uc = ubusCliByIp[sc.ip];
						if (uc) {
							applyUbusL2Fields(sc, uc);
						}
						seenIps[sc.ip] = true;
						mergedClients.push(sc);
					});
					Object.keys(ubusCliByIp).forEach(function(ip) {
						if (seenIps[ip]) return;
						var uc = ubusCliByIp[ip];
						if (!uc || uc.is_router || isNonClientIp(ip)) return;
						mergedClients.push(Object.assign({}, uc, {
							active_conns: 0,
							conn_count: 0,
							rx_bps: 0,
							tx_bps: 0
						}));
					});
					snap.clients = mergedClients;
				} else {
					snap.clients = us.clients.filter(function(uc) {
						return uc && uc.ip && !uc.is_router && !isNonClientIp(uc.ip);
					});
				}
				if (snap.summary) snap.summary.client_count = snap.clients.length;
			}
		}

		if (api.openDaemonWs) {
			var lastDaemonWsPollMs = getEffectivePollMs();
			ctx.daemonWsSetPollMs = function(ms) {
				var eff = Math.max(250, Number(ms) || 1000);
				if (ctx.daemonWs && ctx.daemonWs.isOpen() && eff !== lastDaemonWsPollMs) {
					lastDaemonWsPollMs = eff;
					ctx.daemonWs.setPollMs(eff);
				}
			};
			ctx.daemonWs = api.openDaemonWs({
				onOpen: function() {
					if (!root.isConnected) {
						if (ctx.daemonWs) { ctx.daemonWs.close(); ctx.daemonWs = null; }
						return;
					}
					if (ctx.fastTimer) { clearTimeout(ctx.fastTimer); ctx.fastTimer = null; }
					stopProxyLivePoller();
					lastDaemonWsPollMs = getEffectivePollMs();
					if (ctx.daemonWs) {
						ctx.daemonWs.setPollMs(lastDaemonWsPollMs);
						if (ctx.daemonWs.subscribe) {
							ctx.daemonWs.subscribe(getWsChannelsForTab(state.activeTab));
						}
					}
					updateTopbar();
				},
				onClose: function() {
					if (!root.isConnected) return;
					updateTopbar();
					if (!state.paused) {
						scheduleNext(0);
						scheduleFastNext();
						if (state.activeTab === 'proxy') startProxyLivePoller(false);
					}
				},
				onHello: function(msg) {
					if (!root.isConnected) {
						stopChartAnim();
						if (ctx.daemonWs) { ctx.daemonWs.close(); ctx.daemonWs = null; }
						return;
					}
					if (msg && msg.alerts) {
						handleDaemonAlerts(msg.alerts);
					}
					if (msg && msg.slow && msg.slow.ubus_snapshot && Array.isArray(msg.slow.ubus_snapshot.clients) && msg.slow.ubus_snapshot.clients.length) {
						recordUbusClients(msg.slow.ubus_snapshot.clients);
					}
					if (!state.snapshot && msg && api.mapDaemonHelloToSnapshot) {
						var helloSnap = api.mapDaemonHelloToSnapshot(msg);
						if (helloSnap) {
							var ringPayload = (helloSnap._helloRing && helloSnap._helloRing.length)
								? { timestamp_ms: helloSnap._helloRingTsMs || Date.now(), ring: helloSnap._helloRing }
								: null;
							var hadUbusBase = !!helloSnap._hasFullUbusBase;
							delete helloSnap._helloRing;
							delete helloSnap._helloRingTsMs;
							delete helloSnap._hasFullUbusBase;
							if (hadUbusBase) hasFullUbusBase = true;
							state.snapshot = helloSnap;
							state.routerStatus = helloSnap.router || state.routerStatus;
							if (helloSnap.config) state.config = helloSnap.config;
							state.lastError = null;
							state.lastUpdatedMs = Date.now();
							lastSnapshotHadDns = !!(msg.dns);
							lastSnapshotHadSockets = !!(hadUbusBase || (helloSnap.local_sockets && helloSnap.local_sockets.length));
							lastSnapshotHadTopology = !!(helloSnap.topology && !helloSnap.topology.lightweight);
							if (ringPayload && !fastRingBootstrapped) {
								fastRingBootstrapped = true;
								applyRingHistory(ringPayload, state.snapshot);
							}
							updateTopbar();
							renderTab({ background: true });
						}
					}
				},
				onFast: function(res) {
					if (!root.isConnected) {
						stopChartAnim();
						if (ctx.daemonWs) { ctx.daemonWs.close(); ctx.daemonWs = null; }
						return;
					}
					if (state.paused || !state.snapshot) return;
					ctx.daemonWsSetPollMs(getEffectivePollMs());
					recordPerfSample('fastRpc', 0);
					if (res && res.perf && res.perf.total_ms != null)
						recordPerfSample('fastBackend', res.perf.total_ms);
					if (res && Array.isArray(res.interfaces)) {
						ctx.lastFastOkMs = Date.now();
						if (!fastRingBootstrapped && Array.isArray(res.ring) && res.ring.length) {
							fastRingBootstrapped = true;
							applyRingHistory(res, state.snapshot);
						}
						mergeFastStatsIntoSnapshot(state.snapshot, res);
						state.lastUpdatedMs = Date.now();
						recordIfaceHistory(state.snapshot, res);
						updateTopbar();
						if (state.activeTab === 'dashboard' && document.getElementById('sm-dash-kpi')) {
							var tFastDom0 = perfNowMs();
							ctx.updateDashboardFastInPlace();
							recordPerfSample('fastDom', perfNowMs() - tFastDom0);
						}
						if (state.drawerEntity && ctx.updateEntityDrawerInPlace &&
							(ctx.lastConntrackWsMs === 0 || (Date.now() - ctx.lastConntrackWsMs) > 2500)) {
							ctx.updateEntityDrawerInPlace();
						}
					}
				},
				onConntrack: function(ctRes) {
					if (!root.isConnected) {
						stopChartAnim();
						if (ctx.daemonWs) { ctx.daemonWs.close(); ctx.daemonWs = null; }
						return;
					}
					if (state.paused || !state.snapshot || !ctRes) return;
					var nowMs = Date.now();
					ctx.lastConntrackWsMs = nowMs;
					var snap = state.snapshot;
					if (ctRes.summary && typeof ctRes.summary === 'object') {
						var cs = ctRes.summary;
						if (!snap.summary) snap.summary = {};
						var sum = snap.summary;
						if (cs.total_conns != null || cs.total_flows != null)
							sum.total_conns = cs.total_conns != null ? cs.total_conns : cs.total_flows;
						if (cs.tcp_conns != null || cs.tcp_flows != null)
							sum.tcp_conns = cs.tcp_conns != null ? cs.tcp_conns : cs.tcp_flows;
						if (cs.udp_conns != null || cs.udp_flows != null)
							sum.udp_conns = cs.udp_conns != null ? cs.udp_conns : cs.udp_flows;
						if (cs.other_conns != null || cs.other_flows != null)
							sum.other_conns = cs.other_conns != null ? cs.other_conns : cs.other_flows;
						if (sum.tcp_conns != null) sum.tcp_count = sum.tcp_conns;
						if (sum.udp_conns != null) sum.udp_count = sum.udp_conns;
						if (sum.other_conns != null) sum.other_count = sum.other_conns;
						if (cs.offload_conns != null || cs.offloaded_flows != null)
							sum.offload_conns = cs.offload_conns != null ? cs.offload_conns : cs.offloaded_flows;
						if (cs.ext_dns53_conns != null || cs.ext_dns53_flows != null)
							sum.ext_dns53_conns = cs.ext_dns53_conns != null ? cs.ext_dns53_conns : cs.ext_dns53_flows;
						if (cs.dot_doh_conns != null || cs.dot_doh_flows != null)
							sum.dot_doh_conns = cs.dot_doh_conns != null ? cs.dot_doh_conns : cs.dot_doh_flows;
						var rxTr = cs.wan_transit_rx_bps != null ? cs.wan_transit_rx_bps : cs.total_rx_bps;
						var txTr = cs.wan_transit_tx_bps != null ? cs.wan_transit_tx_bps : cs.total_tx_bps;
						if (rxTr != null) {
							sum.wan_transit_rx_bps = Number(rxTr) || 0;
							sum.total_rx_bps = sum.wan_transit_rx_bps;
						}
						if (txTr != null) {
							sum.wan_transit_tx_bps = Number(txTr) || 0;
							sum.total_tx_bps = sum.wan_transit_tx_bps;
						}
						if (cs.rx_bps != null) sum.rx_bps = Number(cs.rx_bps) || 0;
						else if (rxTr != null) sum.rx_bps = Number(rxTr) || 0;
						if (cs.tx_bps != null) sum.tx_bps = Number(cs.tx_bps) || 0;
						else if (txTr != null) sum.tx_bps = Number(txTr) || 0;
						if (cs.wan_transit_rx_bytes != null || cs.total_rx_bytes != null)
							sum.total_rx_bytes = cs.wan_transit_rx_bytes != null ? cs.wan_transit_rx_bytes : cs.total_rx_bytes;
						if (cs.wan_transit_tx_bytes != null || cs.total_tx_bytes != null)
							sum.total_tx_bytes = cs.wan_transit_tx_bytes != null ? cs.wan_transit_tx_bytes : cs.total_tx_bytes;
						if (cs.service_tunnel_rx_bps != null)
							sum.service_tunnel_rx_bps = cs.service_tunnel_rx_bps;
						if (cs.service_tunnel_tx_bps != null)
							sum.service_tunnel_tx_bps = cs.service_tunnel_tx_bps;
					}
					if (Array.isArray(ctRes.clients)) {
						var prevCliByIp = {};
						(snap.clients || []).forEach(function(pc) {
							if (pc && pc.ip && !pc.is_router && !isNonClientIp(pc.ip)) prevCliByIp[pc.ip] = pc;
						});
						var ubusMap = ctx.ubusClientsByIp || {};
						var nextClients = [];
						var seenCliIps = {};
						ctRes.clients.forEach(function(nc) {
							if (!nc || !nc.ip || nc.is_router || isNonClientIp(nc.ip)) return;
							var prev = prevCliByIp[nc.ip] || null;
							var uc = ubusMap[nc.ip] || null;
							var base = uc ? Object.assign({}, prev || {}, uc) : (prev ? Object.assign({}, prev) : {});
							var merged = Object.assign({}, base, {
								ip: nc.ip,
								is_router: false
							});
							if (nc.name && nc.name !== nc.ip) {
								merged.name = nc.name;
								if (!merged.hostname || merged.hostname === nc.ip)
									merged.hostname = nc.name;
							} else {
								merged.name = (base.hostname && base.hostname !== nc.ip) ? base.hostname : (base.name || nc.name || nc.ip);
							}
							merged.mac = (base.mac && base.mac !== '') ? base.mac : ((nc.mac && nc.mac !== '') ? nc.mac : '');
							merged.dev = (base.dev && base.dev !== '') ? base.dev : ((nc.dev && nc.dev !== '') ? nc.dev : '');
							if (!merged.port && nc.port && nc.port !== 'br-lan') merged.port = nc.port;
							if (!merged.entity_type && nc.entity_type) merged.entity_type = nc.entity_type;
							if (merged.entity_type === 'vpn_peer' || nc.entity_type === 'vpn_peer') {
								merged.conn_type = 'vpn';
							} else if (!merged.conn_type && nc.conn_type) {
								merged.conn_type = nc.conn_type;
							}
							if (typeof merged.fdb_verified !== 'boolean' && typeof nc.fdb_verified === 'boolean')
								merged.fdb_verified = nc.fdb_verified;
							if (nc.online !== undefined) merged.online = !!nc.online;
							if (nc.active_conns != null) merged.active_conns = nc.active_conns;
							if (nc.conn_count != null) merged.conn_count = nc.conn_count;
							else if (nc.active_conns != null) merged.conn_count = nc.active_conns;
							if (nc.rx_bps != null) merged.rx_bps = nc.rx_bps;
							if (nc.tx_bps != null) merged.tx_bps = nc.tx_bps;
							if (nc.rx_bytes != null) merged.rx_bytes = nc.rx_bytes;
							if (nc.tx_bytes != null) merged.tx_bytes = nc.tx_bytes;
							if (nc.attr_quality) merged.attr_quality = nc.attr_quality;
							merged.top_domains = (Array.isArray(nc.top_domains) && nc.top_domains.length)
								? nc.top_domains
								: (base.top_domains || []);
							if (uc) applyUbusL2Fields(merged, uc);
							seenCliIps[nc.ip] = true;
							nextClients.push(merged);
						});
						Object.keys(ubusMap).forEach(function(ip) {
							if (seenCliIps[ip]) return;
							var uc = ubusMap[ip];
							if (!uc || uc.is_router || isNonClientIp(ip)) return;
							var isKnownL2 = !!(uc.online || uc.is_wifi || uc.wifi || uc.fdb_verified || uc.arp_verified || uc.wg_client_badge || uc.entity_type === 'vpn_peer' || uc.conn_type === 'vpn');
							if (!isKnownL2) return;
							var prev = prevCliByIp[ip] || null;
							var retained = Object.assign({}, prev || {}, uc, {
								ip: ip,
								is_router: false,
								active_conns: 0,
								conn_count: 0,
								rx_bps: 0,
								tx_bps: 0
							});
							if (prev && prev.rx_bytes != null && retained.rx_bytes == null) retained.rx_bytes = prev.rx_bytes;
							if (prev && prev.tx_bytes != null && retained.tx_bytes == null) retained.tx_bytes = prev.tx_bytes;
							seenCliIps[ip] = true;
							nextClients.push(retained);
						});
						snap.clients = nextClients;
						if (!snap.summary) snap.summary = {};
						snap.summary.client_count = snap.clients.length;
					}
					if (Array.isArray(ctRes.connections))
						snap.connections = ctRes.connections;

					recordClientHistory(snap);
					updateAnomalyStrip();

					if (state.drawerEntity && ctx.updateEntityDrawerInPlace)
						ctx.updateEntityDrawerInPlace();

					if (state.activeTab === 'dashboard' || state.activeTab === 'clients' || state.activeTab === 'connections') {
						refreshCurrentTabDataOnly({ fromLive: true });
					} else if (state.activeTab === 'topology') {
						if (state.topoMode === 'graph' || state.topoMode === 'sankey') {
							refreshCurrentTabDataOnly({ fromLive: true });
						} else if ((nowMs - lastConntrackTabRefreshMs) >= 1000) {
							lastConntrackTabRefreshMs = nowMs;
							refreshCurrentTabDataOnly({ fromLive: true });
						}
					}
				},
				onDns: function(dns) {
					if (!root.isConnected) {
						stopChartAnim();
						if (ctx.daemonWs) { ctx.daemonWs.close(); ctx.daemonWs = null; }
						return;
					}
					if (state.paused || !state.snapshot || !dns) return;
					var snap = state.snapshot;
					if (Array.isArray(dns.queries))
						snap.dns_queries = api.mapDaemonDnsQueries ? api.mapDaemonDnsQueries(dns.queries, snap.clients, snap.router) : dns.queries;
					if (Array.isArray(dns.top_domains)) snap.top_domains = dns.top_domains;
					if (snap.router && dns.logging_enabled !== undefined)
						snap.router.dns_log_enabled = !!dns.logging_enabled;
					snap.dns_stats = api.normalizeDaemonDnsStats
						? api.normalizeDaemonDnsStats(dns, null, snap.dns_stats)
						: Object.assign({}, snap.dns_stats || {}, {
							total: dns.total_queries || 0,
							cached: dns.cached_queries || 0,
							forwarded: dns.forwarded_queries || 0,
							blocked: dns.blocked_queries || 0,
							nxdomain: dns.nxdomain_queries || 0,
							errors: dns.error_queries || 0,
							cache_hit_pct: dns.cache_hit_pct || 0,
							avg_log_rtt_ms: dns.avg_log_rtt_ms,
							p95_log_rtt_ms: dns.p95_log_rtt_ms,
							has_subsec_timing: !!dns.has_subsec_timing,
							log_source: dns.log_source || '',
							active_upstream: dns.active_upstream || ''
						},
						(Array.isArray(dns.timeline_buckets) && dns.timeline_buckets.length) ? { timeline_buckets: dns.timeline_buckets } : {},
						(Array.isArray(dns.latency_samples) && dns.latency_samples.length) ? { latency_samples: dns.latency_samples } : {},
						(dns.bypass && typeof dns.bypass === 'object') ? { bypass: dns.bypass } : {});
					if (Array.isArray(dns.upstreams))
						snap.dns_stats.upstreams = dns.upstreams;
					if (snap.summary) {
						snap.summary.dns_queries_total = dns.total_queries || 0;
						snap.summary.dns_cached = dns.cached_queries || 0;
						snap.summary.dns_blocked = dns.blocked_queries || 0;
						if (dns.ip_map_size != null) snap.summary.ip_dns_map_size = dns.ip_map_size;
					}
					lastSnapshotHadDns = true;
					if (state.drawerEntity && ctx.updateEntityDrawerInPlace)
						ctx.updateEntityDrawerInPlace();
					if (state.activeTab === 'dns') {
						if (document.getElementById('sm-dns-body') && ctx.updateDnsInPlace)
							ctx.updateDnsInPlace();
						else
							renderTab({ background: true });
					}
				},
				onSlow: function(slow) {
					if (!root.isConnected) {
						stopChartAnim();
						if (ctx.daemonWs) { ctx.daemonWs.close(); ctx.daemonWs = null; }
						return;
					}
					if (!slow || typeof slow !== 'object') return;
					ctx.lastSlowWsMs = Date.now();
					if (state.paused) return;
					var snap = state.snapshot;
					var firstSnapFromSlow = false;
					if (!snap && slow.ubus_snapshot && typeof slow.ubus_snapshot === 'object' && slow.ubus_snapshot.router) {
						snap = Object.assign({}, slow.ubus_snapshot);
						if (Array.isArray(snap.clients) && snap.clients.length) {
							recordUbusClients(snap.clients);
							snap.clients = snap.clients.filter(function(uc) {
								return uc && uc.ip && !uc.is_router && !isNonClientIp(uc.ip);
							});
							if (snap.summary) snap.summary.client_count = snap.clients.length;
						}
						state.snapshot = snap;
						state.routerStatus = snap.router || state.routerStatus;
						if (snap.config) state.config = snap.config;
						state.lastError = null;
						state.lastUpdatedMs = Date.now();
						hasFullUbusBase = true;
						firstSnapFromSlow = true;
					} else if (snap && slow.ubus_snapshot && typeof slow.ubus_snapshot === 'object' && slow.ubus_snapshot.router) {
						hasFullUbusBase = true;
						overlaySlowSnapshot(snap, slow.ubus_snapshot);
					}
					if (snap && (slow.dns_probe || (slow.ubus_snapshot && slow.ubus_snapshot.dns_stats))) {
						var probeObj = (slow.dns_probe && typeof slow.dns_probe === 'object') ? slow.dns_probe : null;
						snap.dns_stats = api.normalizeDaemonDnsStats
							? api.normalizeDaemonDnsStats(null, probeObj, snap.dns_stats)
							: Object.assign({}, snap.dns_stats || {}, probeObj ? {
								probe_target: probeObj.probe_target,
								probe_upstream: probeObj.probe_target,
								probe_domain: probeObj.probe_domain,
								probe_ok: !!probeObj.probe_ok,
								probe_rtt_ms: probeObj.probe_rtt_ms,
								probe_dns_ms: probeObj.probe_rtt_ms,
								local_rtt_ms: probeObj.probe_rtt_ms,
								upstream_target: probeObj.upstream_target,
								upstream_ping_target: probeObj.upstream_target,
								upstream_is_local: !!probeObj.upstream_is_local,
								probe_upstream_is_local_proxy: !!probeObj.upstream_is_local,
								upstream_icmp_rtt_ms: probeObj.upstream_icmp_rtt_ms,
								upstream_ping_ms: probeObj.upstream_icmp_rtt_ms
							} : {});
					}
					if (slow.proxy && typeof slow.proxy === 'object') {
						var liveProxyFresh = !!(ctx.lastProxyLiveSampleMs > 0 &&
							(Date.now() - ctx.lastProxyLiveSampleMs) < 3500 &&
							Array.isArray(state.proxyHistory) &&
							state.proxyHistory.length > 0);
						var nextProxyData = slow.proxy;
						if (liveProxyFresh && slow.proxy.summary && typeof slow.proxy.summary === 'object') {
							var lastProxyPt = state.proxyHistory[state.proxyHistory.length - 1];
							nextProxyData = Object.assign({}, slow.proxy, {
								summary: Object.assign({}, slow.proxy.summary, {
									dl_bps: Number(lastProxyPt.dl_bps) || 0,
									ul_bps: Number(lastProxyPt.ul_bps) || 0
								})
							});
						}
						state.proxyData = nextProxyData;
						state.proxyError = null;
						state.proxyLoading = false;
						if (!liveProxyFresh && nextProxyData.summary) {
							recordProxyHistorySample(
								nextProxyData.summary.dl_bps,
								nextProxyData.summary.ul_bps,
								nextProxyData.summary.active_connections,
								nextProxyData.timestamp_ms || Date.now()
							);
						}
					}
					if (slow.limits && typeof slow.limits === 'object') {
						state.limitsData = slow.limits;
					}
					if (slow.incidents && typeof slow.incidents === 'object' && slow.incidents.ok !== false) {
						state.incidentsData = slow.incidents;
						state.lastIncidentsFetchMs = Date.now();
						state.incidentsLoading = false;
					}
					if (slow.unacked_alerts != null && (!state.alertsData || Number(state.alertsData.unacked) !== Number(slow.unacked_alerts))) {
						fetchAlertsIfNeeded(true);
					}
					scheduleNext(Date.now());
					updateTopbar();
					if (firstSnapFromSlow) {
						renderTab({ background: true });
						return;
					}
					if (state.drawerEntity && ctx.updateEntityDrawerInPlace)
						ctx.updateEntityDrawerInPlace();
					if (state.activeTab === 'dashboard') {
						if (document.getElementById('sm-dash-kpi'))
							refreshCurrentTabDataOnly();
					} else if (state.activeTab === 'topology') {
						refreshCurrentTabDataOnly({ fromLive: true });
					} else if (state.activeTab === 'clients' && slow.ubus_snapshot) {
						refreshCurrentTabDataOnly();
					} else if (state.activeTab === 'connections' && slow.ubus_snapshot) {
						refreshCurrentTabDataOnly();
					} else if (state.activeTab === 'dns' && slow.dns_probe) {
						refreshCurrentTabDataOnly();
					} else if (state.activeTab === 'proxy' && slow.proxy) {
						if (ctx.updateProxyInPlace)
							ctx.updateProxyInPlace(contentEl, state.proxyData);
					} else if ((state.activeTab === 'firewall' || state.activeTab === 'limits') && slow.limits) {
						if ((state.firewallSubtab || 'fw') === 'qos') {
							if (ctx.updateLimitsInPlace && document.getElementById('sm-limits-tbody')) {
								ctx.updateLimitsInPlace();
							} else {
								var formPanel = document.getElementById('sm-limits-form-panel');
								var hasActiveFocus = (formPanel && formPanel.contains(document.activeElement)) || hasFocusedFormControl(contentEl);
								if (!ctx.state.limitsFormOpen && !ctx.state.editingRuleId && !ctx.state.prefillLimit && !hasActiveFocus) {
									renderTab({ background: true });
								}
							}
						} else if (ctx.updateFirewallInPlace && document.getElementById('sm-fw-body')) {
							ctx.updateFirewallInPlace(contentEl);
						}
					} else if (state.activeTab === 'settings') {
						if (ctx.updateSettingsInPlace) ctx.updateSettingsInPlace();
					}
				},
				onAlerts: function(alertsMsg) {
					if (!root.isConnected) {
						stopChartAnim();
						if (ctx.daemonWs) { ctx.daemonWs.close(); ctx.daemonWs = null; }
						return;
					}
					handleDaemonAlerts(alertsMsg);
				},
				onProxyLive: function(msg) {
					if (!root.isConnected) {
						stopProxyLivePoller();
						stopChartAnim();
						if (ctx.daemonWs) { ctx.daemonWs.close(); ctx.daemonWs = null; }
						return;
					}
					handleProxyLivePayload(msg);
				}
			});
		}

updateTopbar();

renderTab();

setTimeout(pollOnce, 20);

return root;
	}
});
