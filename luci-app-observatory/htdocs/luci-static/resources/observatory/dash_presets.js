'use strict';
'require baseclass';
'require observatory.utils as utils';

var PRESET_STORAGE_KEY = 'sm_dash_preset_v1';
var LAYOUT_STORAGE_KEY = 'sm_dash_layout_v1';

var PRESET_DEFS = [
	{
		id: 'noc',
		label: 'NOC / Всё сразу',
		desc: '2 колонки, KPI, графики WAN и Всего, аплинки, интерфейсы, клиенты, история, L1→L7 и инциденты'
	},
	{
		id: 'compact',
		label: 'Компактный',
		desc: '2 колонки без лишнего: KPI, основные графики, Топ клиентов и интерфейсы'
	},
	{
		id: 'wifi',
		label: 'Фокус на Wi-Fi',
		desc: 'Wi-Fi клиенты/диапазоны AP, график задержки (RTT) и активные Wi-Fi интерфейсы наверх'
	}
];

var VALID_SPANS = ['narrow', 'half', 'wide', 'full'];
var SPAN_LABELS = { narrow: '33%', half: '50%', wide: '66%', full: '100%' };
var ALERT_SHAPES = [
	{ id: 'list', label: 'Список', title: 'Классическая лента событий' },
	{ id: 'compact', label: 'Компакт', title: 'Компактная невысокая полоса' },
	{ id: 'tall', label: 'Высокий', title: 'Высокая развёрнутая лента' },
	{ id: 'cards', label: 'Карточки', title: 'Сетка карточек (удобно для 66%/100%)' }
];

function getAllowedSpansForSection(secId) {
	if (secId === 'alerts') return ['narrow', 'half', 'wide', 'full'];
	if (secId === 'kpi' || secId === 'dataplane') return ['half', 'wide', 'full'];
	return ['half', 'wide', 'full'];
}

function normalizeSectionSpan(secId, rawSpan, fallbackSpan) {
	var allowed = getAllowedSpansForSection(secId);
	if (allowed.indexOf(rawSpan) >= 0) return rawSpan;
	if (allowed.indexOf(fallbackSpan) >= 0) return fallbackSpan;
	return allowed[allowed.length - 1];
}

function normalizeAlertShape(rawShape) {
	for (var i = 0; i < ALERT_SHAPES.length; i++) {
		if (ALERT_SHAPES[i].id === rawShape) return rawShape;
	}
	return 'list';
}

function getAlertShapeMeta(shapeId) {
	for (var i = 0; i < ALERT_SHAPES.length; i++) {
		if (ALERT_SHAPES[i].id === shapeId) return ALERT_SHAPES[i];
	}
	return ALERT_SHAPES[0];
}

function nextSectionSpan(secId, curSpan) {
	var allowed = getAllowedSpansForSection(secId);
	var idx = allowed.indexOf(curSpan);
	return allowed[(idx + 1) % allowed.length];
}

function nextAlertShape(curShape) {
	var idx = 0;
	for (var i = 0; i < ALERT_SHAPES.length; i++) {
		if (ALERT_SHAPES[i].id === curShape) { idx = i; break; }
	}
	return ALERT_SHAPES[(idx + 1) % ALERT_SHAPES.length].id;
}

function defaultDashSections() {
	return [
		{ id: 'kpi', label: 'Сводка KPI', visible: true, collapsed: false, span: 'full' },
		{ id: 'uplinks', label: 'Здоровье аплинков и VPN', visible: true, collapsed: false, span: 'full' },
		{ id: 'dataplane', label: 'Data Plane Health (CPU / SoftIRQ / Fast Path)', visible: true, collapsed: false, span: 'full' },
		{ id: 'charts', label: 'Трафик WAN и графики', visible: true, collapsed: false, span: 'wide' },
		{ id: 'alerts', label: 'События и алерты', visible: true, collapsed: false, span: 'narrow', shape: 'list' },
		{ id: 'bottom', label: 'Топ клиентов и сервисов', visible: true, collapsed: false, span: 'full' },
		{ id: 'ifaces', label: 'Сетевые интерфейсы', visible: true, collapsed: false, span: 'full' },
		{ id: 'history', label: 'Историческая аналитика', visible: true, collapsed: false, span: 'full' },
		{ id: 'triage', label: 'Диагностика L1 → L7 и TCP', visible: true, collapsed: false, span: 'half' },
		{ id: 'incidents', label: 'Лента инцидентов и SQM', visible: true, collapsed: false, span: 'half' }
	];
}

function normalizePresetId(raw) {
	if (raw === 'noc' || raw === 'compact' || raw === 'wifi') return raw;
	if (raw === 'default') return 'noc';
	if (raw === 'diag') return 'noc';
	return null;
}

function buildPresetLayout(presetId) {
	var pid = normalizePresetId(presetId) || 'noc';
	var defs = defaultDashSections();
	var byId = {};
	defs.forEach(function(d) { byId[d.id] = Object.assign({}, d); });

	var lay = {
		preset: pid,
		density: 'normal',
		modernStyle: true,
		sections: defs
	};

	if (pid === 'noc') {
		var nocOrder = ['kpi', 'uplinks', 'dataplane', 'charts', 'alerts', 'bottom', 'ifaces', 'history', 'triage', 'incidents'];
		lay.sections = nocOrder.map(function(id) {
			var s = byId[id];
			s.visible = true;
			s.collapsed = false;
			if (id === 'charts') s.span = 'wide';
			else if (id === 'alerts') { s.span = 'narrow'; s.shape = 'list'; }
			else if (id === 'triage' || id === 'incidents') s.span = 'half';
			else s.span = 'full';
			return s;
		});
	} else if (pid === 'compact') {
		lay.density = 'compact';
		var cmpOrder = ['kpi', 'charts', 'alerts', 'bottom', 'ifaces', 'uplinks', 'dataplane', 'triage', 'incidents', 'history'];
		lay.sections = cmpOrder.map(function(id) {
			var s = byId[id];
			s.visible = (id === 'kpi' || id === 'charts' || id === 'alerts' || id === 'bottom' || id === 'ifaces');
			s.collapsed = false;
			if (id === 'charts') s.span = 'wide';
			else if (id === 'alerts') { s.span = 'narrow'; s.shape = 'compact'; }
			else s.span = 'full';
			return s;
		});
	} else if (pid === 'wifi') {
		var wifiOrder = ['kpi', 'bottom', 'ifaces', 'charts', 'alerts', 'dataplane', 'triage', 'uplinks', 'incidents', 'history'];
		lay.sections = wifiOrder.map(function(id) {
			var s = byId[id];
			s.visible = (id !== 'history');
			s.collapsed = (id === 'incidents');
			if (id === 'charts') s.span = 'wide';
			else if (id === 'alerts') { s.span = 'narrow'; s.shape = 'list'; }
			else if (id === 'triage' || id === 'uplinks') s.span = 'half';
			else s.span = 'full';
			return s;
		});
	}

	return lay;
}

return baseclass.extend({
	create: function(ctx) {
		var dragIdx = -1;
		var outsideBound = false;

		function readStoredPreset() {
			try {
				var raw = window.localStorage ? window.localStorage.getItem(PRESET_STORAGE_KEY) : null;
				return normalizePresetId(raw);
			} catch (e) {
				return null;
			}
		}

		function persistPresetId(presetId) {
			try {
				if (!window.localStorage) return;
				if (presetId) window.localStorage.setItem(PRESET_STORAGE_KEY, presetId);
				else window.localStorage.removeItem(PRESET_STORAGE_KEY);
			} catch (e) {}
		}

		function defaultDashLayout() {
			return buildPresetLayout('noc');
		}

		function persistDashLayout() {
			try {
				if (window.localStorage && ctx.state.dashLayout) {
					window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(ctx.state.dashLayout));
				}
				persistPresetId(ctx.state.dashLayout ? ctx.state.dashLayout.preset : null);
			} catch (e) {}
		}

		function ensureDashLayout() {
			if (ctx.state.dashLayout && Array.isArray(ctx.state.dashLayout.sections)) {
				ctx.state.dashWifiFocus = (ctx.state.dashLayout.preset === 'wifi');
				return ctx.state.dashLayout;
			}

			var storedPreset = readStoredPreset();
			var def = buildPresetLayout(storedPreset || 'noc');
			try {
				var raw = window.localStorage ? window.localStorage.getItem(LAYOUT_STORAGE_KEY) : null;
				if (raw) {
					var parsed = JSON.parse(raw);
					if (parsed && Array.isArray(parsed.sections)) {
						var byId = {};
						defaultDashSections().forEach(function(d) { byId[d.id] = d; });
						var seen = {};
						var merged = [];
						parsed.sections.forEach(function(s) {
							if (s && byId[s.id] && !seen[s.id]) {
								seen[s.id] = true;
								var entry = {
									id: s.id,
									label: byId[s.id].label,
									visible: s.visible !== false,
									collapsed: !!s.collapsed,
									span: normalizeSectionSpan(s.id, s.span, byId[s.id].span)
								};
								if (s.id === 'alerts') entry.shape = normalizeAlertShape(s.shape);
								merged.push(entry);
							}
						});
						// Smoothly migrate pre-alerts layouts: place 'alerts' right beside 'charts'
						if (!seen.alerts && byId.alerts) {
							seen.alerts = true;
							var alertsDef = Object.assign({}, byId.alerts);
							var chartIdx = -1;
							for (var ci = 0; ci < merged.length; ci++) {
								if (merged[ci] && merged[ci].id === 'charts') { chartIdx = ci; break; }
							}
							if (chartIdx >= 0) {
								if (merged[chartIdx].span === 'full') merged[chartIdx].span = 'wide';
								merged.splice(chartIdx + 1, 0, alertsDef);
							} else {
								merged.push(alertsDef);
							}
						}
						// Smoothly migrate pre-dataplane layouts: place 'dataplane' right after 'uplinks' (or before 'triage')
						if (!seen.dataplane && byId.dataplane) {
							seen.dataplane = true;
							var dpDef = Object.assign({}, byId.dataplane);
							if (parsed.preset === 'compact') dpDef.visible = false;
							var upIdx = -1;
							var trIdx = -1;
							for (var di = 0; di < merged.length; di++) {
								if (merged[di] && merged[di].id === 'uplinks') upIdx = di;
								if (merged[di] && merged[di].id === 'triage') trIdx = di;
							}
							if (upIdx >= 0) merged.splice(upIdx + 1, 0, dpDef);
							else if (trIdx >= 0) merged.splice(trIdx, 0, dpDef);
							else merged.push(dpDef);
						}
						defaultDashSections().forEach(function(d) {
							if (!seen[d.id]) merged.push(Object.assign({}, d));
						});
						var normP = normalizePresetId(parsed.preset);
						def.preset = (parsed.preset === null) ? null : (normP || storedPreset || 'noc');
						def.density = (parsed.density === 'compact') ? 'compact' : 'normal';
						def.modernStyle = parsed.modernStyle !== false;
						def.sections = merged;
					}
				}
			} catch (e) {}

			ctx.state.dashLayout = def;
			ctx.state.dashPreset = def.preset;
			ctx.state.dashWifiFocus = (def.preset === 'wifi');
			return def;
		}

		function syncChartsForPreset(pid) {
			if (!Array.isArray(ctx.state.charts)) return;
			var changed = false;
			if (pid === 'wifi') {
				var hasRtt = ctx.state.charts.some(function(c) { return c && c.metric === 'rtt'; });
				if (!hasRtt) {
					ctx.state.charts.push(utils.normalizeChartCfg({
						id: 'c_wifi_rtt',
						metric: 'rtt',
						iface: 'WAN_SUM',
						historyLen: 60,
						series: 'rx',
						style: 'smooth_area',
						smoothEma: '0',
						scaleMode: 'linear',
						scaleMaxBps: 0,
						cfgOpen: false
					}));
					changed = true;
				}
			} else {
				var beforeLen = ctx.state.charts.length;
				if (beforeLen > 1) {
					ctx.state.charts = ctx.state.charts.filter(function(c) { return !c || c.id !== 'c_wifi_rtt'; });
					if (ctx.state.charts.length !== beforeLen) changed = true;
				}
			}
			if (ctx.state.chartCols !== 2) {
				ctx.state.chartCols = 2;
				changed = true;
			}
			if (changed && ctx.persistCharts) ctx.persistCharts();
		}

		function applyDashPreset(presetId) {
			var pid = normalizePresetId(presetId) || 'noc';
			var lay = buildPresetLayout(pid);
			ctx.state.dashLayout = lay;
			ctx.state.dashPreset = pid;
			ctx.state.dashWifiFocus = (pid === 'wifi');
			syncChartsForPreset(pid);
			persistDashLayout();
			ctx.renderTab();
			ctx.redrawActiveCanvasesAfterLayout();
		}

		function moveDashSection(idx, deltaOrTarget, isDirectDrop) {
			var lay = ensureDashLayout();
			var arr = lay.sections;
			var toIdx = isDirectDrop ? deltaOrTarget : (idx + deltaOrTarget);
			if (idx < 0 || idx >= arr.length || toIdx < 0 || toIdx >= arr.length || idx === toIdx)
				return;
			var item = arr.splice(idx, 1)[0];
			arr.splice(toIdx, 0, item);
			lay.preset = null;
			ctx.state.dashPreset = null;
			persistDashLayout();
			ctx.renderTab();
			ctx.redrawActiveCanvasesAfterLayout();
		}

		function closePopoverDomOnly() {
			ctx.state.dashCustomizerOpen = false;
			var pop = document.getElementById('sm-dash-preset-popover');
			if (pop) pop.className = 'sm-popover';
			var btn = document.getElementById('sm-dash-preset-btn');
			if (btn) {
				btn.className = 'obs-chip';
				btn.setAttribute('aria-pressed', 'false');
				btn.setAttribute('aria-expanded', 'false');
			}
		}

		function bindOutsideClose() {
			if (outsideBound || typeof document === 'undefined' || !document.addEventListener) return;
			outsideBound = true;
			var onDocClick = function(ev) {
				if (ctx.root && !ctx.root.isConnected) {
					cleanupOutsideClose();
					return;
				}
				if (!ctx.state.dashCustomizerOpen) return;
				var el = ev ? ev.target : null;
				while (el && el !== document) {
					if (el.id === 'sm-dash-preset-wrap') return;
					el = el.parentNode;
				}
				closePopoverDomOnly();
			};
			var onDocKeydown = function(ev) {
				if (ctx.root && !ctx.root.isConnected) {
					cleanupOutsideClose();
					return;
				}
				if (ev && ev.key === 'Escape' && ctx.state.dashCustomizerOpen) {
					closePopoverDomOnly();
				}
			};
			function cleanupOutsideClose() {
				if (!outsideBound) return;
				outsideBound = false;
				if (document.removeEventListener) {
					document.removeEventListener('click', onDocClick);
					document.removeEventListener('keydown', onDocKeydown);
				}
			}
			document.addEventListener('click', onDocClick);
			document.addEventListener('keydown', onDocKeydown);
		}

		function getPresetMeta(pid) {
			for (var i = 0; i < PRESET_DEFS.length; i++) {
				if (PRESET_DEFS[i].id === pid) return PRESET_DEFS[i];
			}
			return null;
		}

		function buildPresetPopoverControl() {
			bindOutsideClose();
			var lay = ensureDashLayout();
			var isOpen = !!ctx.state.dashCustomizerOpen;
			var activeMeta = getPresetMeta(lay.preset);

			var triggerBtn = E('button', {
				'id': 'sm-dash-preset-btn',
				'type': 'button',
				'class': 'obs-chip',
				'aria-pressed': isOpen ? 'true' : 'false',
				'aria-expanded': isOpen ? 'true' : 'false',
				'title': 'Выбрать пресет раскладки и настроить видимость/порядок блоков Dashboard',
				'click': function(ev) {
					ev.stopPropagation();
					ctx.state.dashCustomizerOpen = !ctx.state.dashCustomizerOpen;
					var pop = document.getElementById('sm-dash-preset-popover');
					if (pop) {
						pop.className = 'sm-popover' + (ctx.state.dashCustomizerOpen ? ' open' : '');
						triggerBtn.setAttribute('aria-pressed', ctx.state.dashCustomizerOpen ? 'true' : 'false');
						triggerBtn.setAttribute('aria-expanded', ctx.state.dashCustomizerOpen ? 'true' : 'false');
					} else {
						ctx.renderTab();
					}
				}
			}, 'Вид и пресеты ▾');

			var presetBtns = PRESET_DEFS.map(function(p) {
				var isCur = lay.preset === p.id;
				return E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'aria-pressed': isCur ? 'true' : 'false',
					'title': p.desc,
					'click': function(ev) {
						ev.stopPropagation();
						applyDashPreset(p.id);
					}
				}, p.label);
			});

			var sectionRows = lay.sections.map(function(sec, idx) {
				var chk = E('input', {
					'type': 'checkbox',
					'checked': sec.visible ? 'checked' : null,
					'change': function() {
						sec.visible = !!chk.checked;
						lay.preset = null;
						ctx.state.dashPreset = null;
						persistDashLayout();
						ctx.renderTab();
						ctx.redrawActiveCanvasesAfterLayout();
					}
				});
				chk.checked = !!sec.visible;

				return E('div', {
					'class': 'sm-popover-row',
					'style': sec.visible ? '' : 'opacity:0.58;color:var(--obs-text3);',
					'draggable': 'true',
					'dragstart': function() { dragIdx = idx; },
					'dragover': function(ev) { ev.preventDefault(); },
					'drop': function(ev) {
						ev.preventDefault();
						if (dragIdx >= 0 && dragIdx !== idx) {
							var from = dragIdx;
							dragIdx = -1;
							moveDashSection(from, idx, true);
						}
					}
				}, [
					E('label', { 'style': 'display:flex;align-items:center;gap:6px;cursor:pointer;margin:0;flex:1;min-width:0;' }, [
						E('span', { 'class': 'obs-mono', 'style': 'cursor:grab;font-size:var(--obs-text-xs);color:var(--obs-text3);' }, '⋮⋮'),
						chk,
						E('span', { 'style': 'font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;' }, sec.label)
					]),
					E('div', { 'style': 'display:flex;gap:3px;align-items:center;flex-shrink:0;' }, utils.notNull([
						sec.id === 'alerts' ? E('button', {
							'type': 'button',
							'class': 'obs-chip',
							'style': 'padding:2px 6px;font-size:var(--obs-text-2xs);',
							'aria-pressed': (sec.shape && sec.shape !== 'list') ? 'true' : 'false',
							'title': 'Форма блока События и алерты: Список / Компакт / Высокий / Карточки',
							'click': function() {
								sec.shape = nextAlertShape(sec.shape || 'list');
								lay.preset = null;
								ctx.state.dashPreset = null;
								persistDashLayout();
								ctx.renderTab();
								ctx.redrawActiveCanvasesAfterLayout();
							}
						}, getAlertShapeMeta(sec.shape || 'list').label) : null,
						E('button', {
							'type': 'button',
							'class': 'obs-chip',
							'style': 'padding:2px 7px;font-size:var(--obs-text-2xs);',
							'aria-pressed': sec.span !== 'full' ? 'true' : 'false',
							'title': 'Ширина блока в сетке (' + getAllowedSpansForSection(sec.id).map(function(sp) { return SPAN_LABELS[sp]; }).join(' / ') + ')',
							'click': function() {
								sec.span = nextSectionSpan(sec.id, sec.span);
								lay.preset = null;
								ctx.state.dashPreset = null;
								persistDashLayout();
								ctx.renderTab();
								ctx.redrawActiveCanvasesAfterLayout();
							}
						}, SPAN_LABELS[sec.span] || '100%'),
						E('button', {
							'type': 'button',
							'class': 'obs-chip',
							'style': 'padding:2px 7px;font-size:var(--obs-text-2xs);',
							'title': sec.collapsed ? 'Развернуть' : 'Свернуть',
							'click': function() {
								sec.collapsed = !sec.collapsed;
								persistDashLayout();
								ctx.renderTab();
								ctx.redrawActiveCanvasesAfterLayout();
							}
						}, sec.collapsed ? '▸' : '▾'),
						E('button', {
							'type': 'button',
							'class': 'obs-chip',
							'style': 'padding:2px 6px;font-size:var(--obs-text-2xs);',
							'disabled': idx === 0 ? 'disabled' : null,
							'click': function() { moveDashSection(idx, -1, false); }
						}, '↑'),
						E('button', {
							'type': 'button',
							'class': 'obs-chip',
							'style': 'padding:2px 6px;font-size:var(--obs-text-2xs);',
							'disabled': idx === lay.sections.length - 1 ? 'disabled' : null,
							'click': function() { moveDashSection(idx, 1, false); }
						}, '↓')
					]))
				]);
			});

			var popoverEl = E('div', {
				'id': 'sm-dash-preset-popover',
				'class': 'sm-popover' + (isOpen ? ' open' : ''),
				'click': function(ev) { ev.stopPropagation(); }
			}, [
				E('div', { 'class': 'sm-popover-head' }, [
					E('span', { 'class': 'obs-label' }, 'Вид и пресеты'),
					E('div', { 'style': 'display:flex;gap:4px;align-items:center;' }, [
						E('button', {
							'type': 'button',
							'class': 'obs-chip',
							'style': 'padding:2px 8px;font-size:var(--obs-text-2xs);',
							'click': function() { applyDashPreset('noc'); }
						}, 'Сбросить'),
						E('button', {
							'type': 'button',
							'class': 'obs-chip',
							'style': 'padding:2px 8px;font-size:var(--obs-text-2xs);',
							'title': 'Закрыть',
							'click': function() { closePopoverDomOnly(); }
						}, '✕')
					])
				]),
				E('div', { 'class': 'obs-label', 'style': 'margin:6px 0 6px;' }, 'Пресеты раскладки'),
				E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;margin-bottom:6px;' }, presetBtns),
				activeMeta ? E('div', { 'style': 'font-size:var(--obs-text-xs);color:var(--obs-text3);margin-bottom:8px;line-height:1.4;' }, activeMeta.desc) : null,
				E('div', { 'class': 'obs-label', 'style': 'margin:8px 0 6px;' }, 'Графики и плотность'),
				E('div', { 'class': 'obs-kv' }, [
					E('span', { 'class': 'k' }, 'Колонки графиков'),
					E('span', { 'class': 'v', 'style': 'display:inline-flex;gap:4px;' }, [
						E('button', {
							'type': 'button',
							'class': 'obs-chip',
							'style': 'padding:2px 8px;font-size:var(--obs-text-2xs);',
							'aria-pressed': ctx.state.chartCols === 1 ? 'true' : 'false',
							'click': function() {
								ctx.state.chartCols = 1;
								if (ctx.persistCharts) ctx.persistCharts();
								ctx.renderTab();
								ctx.redrawActiveCanvasesAfterLayout();
							}
						}, '1 в ряд'),
						E('button', {
							'type': 'button',
							'class': 'obs-chip',
							'style': 'padding:2px 8px;font-size:var(--obs-text-2xs);',
							'aria-pressed': ctx.state.chartCols === 2 ? 'true' : 'false',
							'click': function() {
								ctx.state.chartCols = 2;
								if (ctx.persistCharts) ctx.persistCharts();
								ctx.renderTab();
								ctx.redrawActiveCanvasesAfterLayout();
							}
						}, '2 в ряд')
					])
				]),
				E('div', { 'class': 'obs-kv', 'style': 'margin-bottom:6px;' }, [
					E('span', { 'class': 'k' }, 'Плотность и вид'),
					E('span', { 'class': 'v', 'style': 'display:inline-flex;gap:4px;flex-wrap:wrap;justify-content:flex-end;' }, [
						E('button', {
							'type': 'button',
							'class': 'obs-chip',
							'style': 'padding:2px 8px;font-size:var(--obs-text-2xs);',
							'aria-pressed': lay.density === 'compact' ? 'true' : 'false',
							'click': function() {
								lay.density = (lay.density === 'compact') ? 'normal' : 'compact';
								lay.preset = null;
								ctx.state.dashPreset = null;
								persistDashLayout();
								ctx.renderTab();
								ctx.redrawActiveCanvasesAfterLayout();
							}
						}, 'Компакт'),
						E('button', {
							'type': 'button',
							'class': 'obs-chip',
							'style': 'padding:2px 8px;font-size:var(--obs-text-2xs);',
							'aria-pressed': ctx.state.chartTall ? 'true' : 'false',
							'click': function() {
								ctx.state.chartTall = !ctx.state.chartTall;
								if (ctx.persistCharts) ctx.persistCharts();
								ctx.renderTab();
								ctx.redrawActiveCanvasesAfterLayout();
							}
						}, '340px')
					])
				]),
				E('div', { 'class': 'obs-label', 'style': 'margin:8px 0 4px;' }, 'Блоки (порядок и видимость)'),
				E('div', { 'style': 'display:flex;flex-direction:column;gap:2px;' }, sectionRows)
			].filter(Boolean));

			var activePill = E('span', {
				'class': 'obs-pill ' + (lay.preset ? 'ok' : 'dim'),
				'style': lay.preset ? 'background:var(--sm-info-bg);color:var(--obs-cyan);' : '',
				'title': activeMeta ? activeMeta.desc : 'Пользовательская конфигурация блоков'
			}, activeMeta ? activeMeta.label : 'Свой вид');

			return E('div', {
				'id': 'sm-dash-preset-wrap',
				'class': 'sm-popover-wrap',
				'style': 'gap:6px;'
			}, [activePill, triggerBtn, popoverEl]);
		}

		return {
			PRESET_DEFS: PRESET_DEFS,
			SPAN_LABELS: SPAN_LABELS,
			ALERT_SHAPES: ALERT_SHAPES,
			getAlertShapeMeta: getAlertShapeMeta,
			nextSectionSpan: nextSectionSpan,
			nextAlertShape: nextAlertShape,
			defaultDashSections: defaultDashSections,
			defaultDashLayout: defaultDashLayout,
			ensureDashLayout: ensureDashLayout,
			persistDashLayout: persistDashLayout,
			applyDashPreset: applyDashPreset,
			moveDashSection: moveDashSection,
			buildDashCustomizer: buildPresetPopoverControl,
			buildPresetPopoverControl: buildPresetPopoverControl
		};
	}
});
