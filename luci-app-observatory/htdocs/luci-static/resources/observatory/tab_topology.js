'use strict';
'require baseclass';
'require observatory.utils as utils';
'require observatory.topo_stability as topo_stability';
'require observatory.topo_map as topo_map';
'require observatory.topo_flows as topo_flows';
'require observatory.topo_sankey as topo_sankey';
'require observatory.topo_inspector as topo_inspector';
return baseclass.extend({
	create: function(ctx) {
		var graphCtrl = {
			canvas: null, tooltip: null, zoom: 1, panX: 0, panY: 0,
			dragging: false, pendingRebuildAfterDrag: false, dragNode: null, dragMoved: false,
			lastMx: 0, lastMy: 0, touchMode: null, pinchStartDist: 0, pinchStartZoom: 1,
			pinchCenterX: 0, pinchCenterY: 0, touchStartX: 0, touchStartY: 0,
			hoverNode: null, pointerInside: false, customPos: {},
			nodes: [], edges: [], nodeMap: {}, domainBoxes: [], domainBoxRects: {}, ssidBoxes: [],
			flowsFilteredInfo: null, needsFit: true, desiredHeight: 540,
			pulses: [], rafId: null, lastFrameMs: 0
		};
		var env = { ctx: ctx, graphCtrl: graphCtrl };
		ctx._topoEnv = env;
		function stopGraphAnim() {
			if (graphCtrl.rafId) {
				cancelAnimationFrame(graphCtrl.rafId);
				graphCtrl.rafId = null;
			}
			graphCtrl.lastFrameMs = 0;
		}
		env.stopGraphAnim = stopGraphAnim;
		var modStability = topo_stability.create(ctx, env);
		var flowStab = modStability.flowStab;
		var resetTopoStability = modStability.resetTopoStability;
		var isTopoFlowPaused = modStability.isTopoFlowPaused;
		var syncTopoPauseBadge = modStability.syncTopoPauseBadge;
		var flushTopoOnResumeIfReady = modStability.flushTopoOnResumeIfReady;
		var applyDampedBoxHeight = modStability.applyDampedBoxHeight;
		function applyTopoCanvasHeight(desiredH) {
			if (!graphCtrl.canvas || ctx.state.topoExpanded || ctx.state.topoTall) return;
			var box = graphCtrl.canvas.parentElement;
			if (!box) return;
			applyDampedBoxHeight(box, desiredH, flowStab.height, ctx.state.topoMode === 'graph', true);
		}
		env.applyTopoCanvasHeight = applyTopoCanvasHeight;
		var modMap = topo_map.create(ctx, env);
		var linkThicknessFromLoad = modMap.linkThicknessFromLoad;
		var isReducedMotion = modMap.isReducedMotion;
		var linkColorFromHealth = modMap.linkColorFromHealth;
		var fitGraphToContent = modMap.fitGraphToContent;
		var layoutRow = modMap.layoutRow;
		var syncRouterChassisGeometry = modMap.syncRouterChassisGeometry;
		var addOrthoEdge = modMap.addOrthoEdge;
		var rebuildNetworkMapData = modMap.rebuildNetworkMapData;
		var modFlows = topo_flows.create(ctx, env);
		var rebuildFlowsGraphData = modFlows.rebuildFlowsGraphData;
		var drawCardGlyph = modFlows.drawCardGlyph;
		var roundRectPath = modFlows.roundRectPath;
		var computeTopoFocusSet = modFlows.computeTopoFocusSet;
		var evalCubicBezier1D = modFlows.evalCubicBezier1D;
		var renderGraphFrame = modFlows.renderGraphFrame;
		var scheduleGraphRedraw = modFlows.scheduleGraphRedraw;
		var screenToGraph = modFlows.screenToGraph;
		var hitTestGraphNode = modFlows.hitTestGraphNode;
		var modSankey = topo_sankey.create(ctx, env);
		var computeSankeyModel = modSankey.computeSankeyModel;
		var paintSankeyModel = modSankey.paintSankeyModel;
		var drawSankey = modSankey.drawSankey;
		var modInspector = topo_inspector.create(ctx, env);
		var getSelectedTopoNode = modInspector.getSelectedTopoNode;
		var canNodeOpenDrawer = modInspector.canNodeOpenDrawer;
		var openNodeInDrawer = modInspector.openNodeInDrawer;
		var showNodeInFlows = modInspector.showNodeInFlows;
		var syncA11yNodeSelect = modInspector.syncA11yNodeSelect;
		var populateA11yNodeSelect = modInspector.populateA11yNodeSelect;
		var buildInspectorContent = modInspector.buildInspectorContent;
		var updateInspectorInPlace = modInspector.updateInspectorInPlace;
		function rebuildGraphData(opts) {
			if (ctx.state.topoMode === 'map')
				rebuildNetworkMapData();
			else if (ctx.state.topoMode === 'graph')
				rebuildFlowsGraphData(opts);
			populateA11yNodeSelect();
		}
		env.rebuildGraphData = rebuildGraphData;
		var topoPopoverOutsideBound = false;
		var topoPopoverClickHandler = null;
		var topoPopoverKeyHandler = null;
		function unbindTopoPopoverOutsideClose() {
			if (!topoPopoverOutsideBound) return;
			topoPopoverOutsideBound = false;
			if (typeof document !== 'undefined' && document.removeEventListener) {
				if (topoPopoverClickHandler) document.removeEventListener('click', topoPopoverClickHandler);
				if (topoPopoverKeyHandler) document.removeEventListener('keydown', topoPopoverKeyHandler);
			}
			topoPopoverClickHandler = null;
			topoPopoverKeyHandler = null;
		}
		function closeTopoPopoverDomOnly() {
			ctx.state.topoPopoverOpen = false;
			if (typeof document === 'undefined') return;
			var pop = document.getElementById('sm-topo-popover');
			if (pop) pop.className = 'sm-popover';
			var btn = document.getElementById('sm-topo-popover-btn');
			if (btn) {
				btn.className = 'btn cbi-button sm-btn sm';
				btn.setAttribute('aria-expanded', 'false');
			}
		}
		function bindTopoPopoverOutsideClose(panelEl) {
			if (typeof document === 'undefined' || !document.addEventListener) return;
			if (topoPopoverOutsideBound) unbindTopoPopoverOutsideClose();
			topoPopoverOutsideBound = true;
			var panelMounted = false;
			function isTopoDetached() {
				if (ctx.root && !ctx.root.isConnected) return true;
				if (panelEl) {
					if (panelEl.isConnected) panelMounted = true;
					else if (panelMounted || (ctx.state && ctx.state.activeTab && ctx.state.activeTab !== 'topology')) return true;
				}
				return false;
			}
			topoPopoverClickHandler = function(ev) {
				if (isTopoDetached()) {
					unbindTopoPopoverOutsideClose();
					return;
				}
				if (!ctx.state.topoPopoverOpen) return;
				var el = ev ? ev.target : null;
				while (el && el !== document) {
					if (el.id === 'sm-topo-popover-wrap') return;
					el = el.parentNode;
				}
				closeTopoPopoverDomOnly();
			};
			topoPopoverKeyHandler = function(ev) {
				if (isTopoDetached()) {
					unbindTopoPopoverOutsideClose();
					return;
				}
				if (ev && ev.key === 'Escape' && ctx.state.topoPopoverOpen)
					closeTopoPopoverDomOnly();
			};
			document.addEventListener('click', topoPopoverClickHandler);
			document.addEventListener('keydown', topoPopoverKeyHandler);
		}
		function buildTopologyTab() {
			var snap = ctx.state.snapshot;
			if (!snap)
				return utils.renderEmptyState({
					type: 'loading',
					title: 'Ожидание снимка сети…',
					body: 'Данные топологии и потоков появятся сразу после получения первого снимка.'
				});
			var pal = utils.getChartPalette();
			var topo = snap.topology || {};
			var conns = snap.connections || [];
			function makeSegGroup(items) { return E('div', { 'class': 'sm-seg-group' }, items); }
			function makePopRow(label, controlEl) {
				return E('div', { 'class': 'sm-popover-row' }, [E('span', { 'style': 'font-weight:600;' }, label), controlEl]);
			}
			function makeLegendLineSample(color, dash, label) {
				var ns = 'http://www.w3.org/2000/svg';
				var svg = document.createElementNS(ns, 'svg');
				svg.setAttribute('class', 'sm-legend-svg');
				svg.setAttribute('width', '22'); svg.setAttribute('height', '10'); svg.setAttribute('viewBox', '0 0 22 10');
				var ln = document.createElementNS(ns, 'line');
				ln.setAttribute('x1', '1'); ln.setAttribute('y1', '5'); ln.setAttribute('x2', '21'); ln.setAttribute('y2', '5');
				ln.setAttribute('stroke', color); ln.setAttribute('stroke-width', '2.5'); ln.setAttribute('stroke-linecap', 'round');
				if (dash) ln.setAttribute('stroke-dasharray', dash);
				svg.appendChild(ln);
				return E('span', { 'class': 'sm-legend-item' }, [svg, E('span', {}, label)]);
			}
			var modeBtns = [
				{ id: 'map', label: 'Карта сети' },
				{ id: 'graph', label: 'Потоки' },
				{ id: 'sankey', label: 'Sankey' }
			].map(function(m) {
				return E('button', {
					'type': 'button',
					'class': 'btn cbi-button sm-btn sm sm-seg-btn' + (ctx.state.topoMode === m.id ? ' is-active' : ''),
					'click': function() {
						ctx.state.topoMode = m.id;
						ctx.state.topoHoverPaused = false;
						ctx.state.topoNeedsRefreshOnResume = false;
						ctx.state.topoPopoverOpen = false;
						graphCtrl.pointerInside = false;
						graphCtrl.needsFit = true;
						resetTopoStability();
						if (ctx.resetTopoLiveThrottle) ctx.resetTopoLiveThrottle();
						ctx.renderTab();
					}
				}, m.label);
			});
			function updateTopoZoomLabel() {
				var zb = document.getElementById('sm-topo-zoom-btn');
				if (zb) zb.textContent = Math.round((graphCtrl.zoom || 1) * 100) + '%';
			}
			/* Primary bar controls: Mode + Grouping + Flow cadence/pause + Quick actions + Popover */
			var primaryGroupControls = [];
			if (ctx.state.topoMode === 'map') {
				primaryGroupControls.push(E('span', { 'class': 'sm-ctrl-group-title', 'style': 'margin-left:2px;' }, 'Линии'));
				primaryGroupControls.push(makeSegGroup([{ id: 'speed', lbl: 'Скорость' }, { id: 'health', lbl: 'Здоровье' }].map(function(em) {
					return E('button', {
						'type': 'button',
						'class': 'btn cbi-button sm-btn sm sm-seg-btn' + ((ctx.state.topoEdgeMetric || 'speed') === em.id ? ' is-active' : ''),
						'title': em.id === 'health' ? 'Окраска линий и бейджи по ошибкам, потерям, RTT и FDB' : 'Окраска и толщина линий по утилизации и скорости',
						'click': function() { ctx.state.topoEdgeMetric = em.id; ctx.renderTab(); }
					}, em.lbl);
				})));
			} else if (ctx.state.topoMode === 'graph') {
				primaryGroupControls.push(makeSegGroup([
					{ id: 'domain', lbl: 'По доменам' }, { id: 'ip', lbl: 'По IP' }, { id: 'service', lbl: 'По сервисам' }
				].map(function(g) {
					return E('button', {
						'type': 'button',
						'class': 'btn cbi-button sm-btn sm sm-seg-btn' + (ctx.state.graphGrouping === g.id ? ' is-active' : ''),
						'click': function() { ctx.state.graphGrouping = g.id; graphCtrl.needsFit = true; ctx.renderTab(); }
					}, g.lbl);
				})));
			} else {
				primaryGroupControls.push(makeSegGroup([
					{ id: '4col', lbl: '4 колонки' }, { id: 'uplink', lbl: 'По аплинку' }, { id: 'service', lbl: 'По сервису' }
				].map(function(g) {
					return E('button', {
						'type': 'button',
						'class': 'btn cbi-button sm-btn sm sm-seg-btn' + ((ctx.state.sankeyGrouping || '4col') === g.id ? ' is-active' : ''),
						'click': function() { ctx.state.sankeyGrouping = g.id; ctx.renderTab(); }
					}, g.lbl);
				})));
			}
			var flowCadenceControls = [];
			if (ctx.state.topoMode === 'graph' || ctx.state.topoMode === 'sankey') {
				var curFlowMs = Number(ctx.state.topoFlowRefreshMs) || 3000;
				flowCadenceControls.push(E('button', {
					'type': 'button', 'id': 'sm-topo-pause-btn',
					'class': 'btn cbi-button sm-btn sm' + (ctx.state.topoManualPaused ? ' is-active' : ''),
					'aria-pressed': ctx.state.topoManualPaused ? 'true' : 'false',
					'title': 'Поставить на паузу или возобновить автообновление потоков',
					'click': function() {
						ctx.state.topoManualPaused = !ctx.state.topoManualPaused;
						syncTopoPauseBadge();
						if (!ctx.state.topoManualPaused) flushTopoOnResumeIfReady();
					}
				}, ctx.state.topoManualPaused ? '▶ Продолжить' : 'Пауза'));
				flowCadenceControls.push(E('span', { 'class': 'sm-ctrl-group-title', 'style': 'margin-left:2px;' }, 'Темп'));
				flowCadenceControls.push(makeSegGroup([3000, 5000, 10000].map(function(ms) {
					return E('button', {
						'type': 'button',
						'class': 'btn cbi-button sm-btn sm sm-seg-btn sm-mono' + (curFlowMs === ms ? ' is-active' : ''),
						'title': 'Интервал живого обновления потоков и диаграммы',
						'click': function(ev) {
							if (ctx.persistTopoFlowRefreshMs) ctx.persistTopoFlowRefreshMs(ms);
							else ctx.state.topoFlowRefreshMs = ms;
							var seg = ev.currentTarget.parentElement;
							if (seg) {
								var kids = seg.querySelectorAll('.sm-seg-btn');
								for (var ki = 0; ki < kids.length; ki++) kids[ki].classList.remove('is-active');
							}
							ev.currentTarget.classList.add('is-active');
						}
					}, (ms / 1000) + 'с');
				})));
				flowCadenceControls.push(E('button', {
					'type': 'button', 'class': 'btn cbi-button sm-btn sm',
					'title': 'Сбросить сглаживание (EMA), порядок и высоту и пересортировать сейчас',
					'click': function() {
						resetTopoStability(ctx.state.topoMode);
						ctx.state.topoNeedsRefreshOnResume = false;
						if (ctx.refreshCurrentTabDataOnly) {
							ctx.refreshCurrentTabDataOnly({ force: true });
						} else if (ctx.state.topoMode === 'sankey') {
							var cnvR = ctx.contentEl ? ctx.contentEl.querySelector('canvas') : null;
							if (cnvR) drawSankey(cnvR);
						} else {
							rebuildGraphData();
							scheduleGraphRedraw();
							updateInspectorInPlace();
						}
						syncTopoPauseBadge();
					}
				}, 'Пересортировать'));
			}
			/* Secondary / rare toggles inside «Вид и фильтры ▾» .sm-popover */
			var popFilterRows = [
				makePopRow('Служебный трафик UI', E('button', {
					'type': 'button', 'id': 'sm-topo-mgmt-btn',
					'class': 'btn cbi-button sm-btn sm' + (ctx.state.topoShowMgmt ? ' is-active' : ''),
					'title': 'Показать/скрыть служебный трафик веб-интерфейса (HTTP RPC опрос)',
					'click': function() { ctx.state.topoShowMgmt = !ctx.state.topoShowMgmt; ctx.renderTab(); }
				}, 'UI HTTP'))
			];
			if (ctx.state.topoMode === 'map') {
				var inactivePortsOn = !!(ctx.state.topoShowInactive || ctx.state.topoShowIdlePorts);
				popFilterRows.push(makePopRow('Свободные и DOWN порты', E('button', {
					'type': 'button', 'class': 'btn cbi-button sm-btn sm' + (inactivePortsOn ? ' is-active' : ''),
					'title': 'Показать/скрыть свободные и неактивные порты свитча / VPN / аплинки',
					'click': function() {
						var nextVal = !(ctx.state.topoShowInactive || ctx.state.topoShowIdlePorts);
						ctx.state.topoShowInactive = nextVal;
						ctx.state.topoShowIdlePorts = nextVal;
						graphCtrl.needsFit = true;
						ctx.renderTab();
					}
				}, 'Неактивные порты')));
				popFilterRows.push(makePopRow('Верхний слой L7', E('button', {
					'type': 'button', 'class': 'btn cbi-button sm-btn sm' + (ctx.state.topoShowDomains ? ' is-active' : ''),
					'title': 'Показать верхний слой активных доменов/сервисов на карте',
					'click': function() { ctx.state.topoShowDomains = !ctx.state.topoShowDomains; graphCtrl.needsFit = true; ctx.renderTab(); }
				}, '+ Домены')));
			} else if (ctx.state.topoMode === 'graph') {
				popFilterRows.push(makePopRow('Инкапсуляция VPN', E('button', {
					'type': 'button', 'class': 'btn cbi-button sm-btn sm' + (ctx.state.showUnderlayFlows ? ' is-active' : ''),
					'title': 'Показать/скрыть потоки инкапсуляции VPN (underlay)',
					'click': function() { ctx.state.showUnderlayFlows = !ctx.state.showUnderlayFlows; graphCtrl.needsFit = true; ctx.renderTab(); }
				}, 'Underlay')));
			} else {
				popFilterRows.push(makePopRow('Метрика Sankey', makeSegGroup([{ id: 'speed', lbl: 'Скорость' }, { id: 'bytes', lbl: 'Объём' }].map(function(m) {
					return E('button', {
						'type': 'button', 'class': 'btn cbi-button sm-btn sm sm-seg-btn' + (ctx.state.sankeyMetric === m.id ? ' is-active' : ''),
						'click': function() { ctx.state.sankeyMetric = m.id; ctx.renderTab(); }
					}, m.lbl);
				}))));
				popFilterRows.push(makePopRow('Шкала высоты', makeSegGroup([{ id: 'sqrt', lbl: '√-обзор' }, { id: 'linear', lbl: 'Линейная' }].map(function(sc) {
					return E('button', {
						'type': 'button',
						'class': 'btn cbi-button sm-btn sm sm-seg-btn' + ((ctx.state.sankeyScale || 'sqrt') === sc.id ? ' is-active' : ''),
						'title': sc.id === 'linear' ? 'Честное прямое пропорциональное масштабирование высоты' : 'Корень √: мелкие потоки остаются видимыми рядом с гигабитными',
						'click': function() { ctx.state.sankeyScale = sc.id; ctx.persistSankeyScale(); ctx.renderTab(); }
					}, sc.lbl);
				}))));
				popFilterRows.push(makePopRow('Нулевые потоки', E('button', {
					'type': 'button', 'class': 'btn cbi-button sm-btn sm' + (ctx.state.sankeyShowIdle ? ' is-active' : ''),
					'title': 'Показывать/скрывать потоки с нулевой текущей скоростью (0 bit/s)',
					'click': function() { ctx.state.sankeyShowIdle = !ctx.state.sankeyShowIdle; ctx.renderTab(); }
				}, 'Idle 0 bit/s')));
				popFilterRows.push(makePopRow('Инкапсуляция VPN', E('button', {
					'type': 'button', 'class': 'btn cbi-button sm-btn sm' + (ctx.state.showUnderlayFlows ? ' is-active' : ''),
					'title': 'Показать/скрыть потоки инкапсуляции VPN (underlay)',
					'click': function() { ctx.state.showUnderlayFlows = !ctx.state.showUnderlayFlows; ctx.renderTab(); }
				}, 'Underlay')));
			}
			var popViewRows = [];
			if (ctx.state.topoMode === 'map' || ctx.state.topoMode === 'graph') {
				var reducedMotion = isReducedMotion();
				var pulseActive = !reducedMotion && ctx.state.topoAnimMode === 'pulse';
				popViewRows.push(makePopRow('Анимация линий', E('button', {
					'type': 'button',
					'class': 'btn cbi-button sm-btn sm' + (pulseActive ? ' is-active' : ''),
					'disabled': reducedMotion ? 'disabled' : null,
					'title': reducedMotion
						? 'Анимация отключена (настройка ОС prefers-reduced-motion: reduce)'
						: 'Статичная толщина линий или реальные импульсы строго при наличии трафика (>0 bit/s)',
					'click': function() {
						if (isReducedMotion()) return;
						ctx.state.topoAnimMode = (ctx.state.topoAnimMode === 'static') ? 'pulse' : 'static';
						ctx.renderTab();
					}
				}, reducedMotion ? 'Стиль: Статика (OS)' : (pulseActive ? 'Стиль: Импульсы' : 'Стиль: Статика'))));
				popViewRows.push(makePopRow('Масштаб графа', makeSegGroup([
					E('button', {
						'type': 'button', 'class': 'btn cbi-button sm-btn sm sm-seg-btn', 'title': 'Уменьшить масштаб графа',
						'click': function() { graphCtrl.zoom = Math.max(0.45, Math.round((graphCtrl.zoom - 0.18) * 100) / 100); updateTopoZoomLabel(); scheduleGraphRedraw(); }
					}, '−'),
					E('button', {
						'type': 'button', 'id': 'sm-topo-zoom-btn', 'class': 'btn cbi-button sm-btn sm sm-seg-btn sm-mono',
						'title': 'Сбросить масштаб к 100% и центрировать',
						'click': function() { graphCtrl.zoom = 1; graphCtrl.panX = 0; graphCtrl.panY = 0; updateTopoZoomLabel(); scheduleGraphRedraw(); }
					}, Math.round((graphCtrl.zoom || 1) * 100) + '%'),
					E('button', {
						'type': 'button', 'class': 'btn cbi-button sm-btn sm sm-seg-btn', 'title': 'Увеличить масштаб графа',
						'click': function() { graphCtrl.zoom = Math.min(2.6, Math.round((graphCtrl.zoom + 0.18) * 100) / 100); updateTopoZoomLabel(); scheduleGraphRedraw(); }
					}, '+')
				])));
				popViewRows.push(makePopRow('Раскладка карточек', E('button', {
					'type': 'button', 'class': 'btn cbi-button sm-btn sm', 'title': 'Сбросить пользовательские позиции узлов',
					'click': function() { graphCtrl.customPos = {}; rebuildGraphData(); fitGraphToContent(); scheduleGraphRedraw(); }
				}, 'Сброс узлов')));
			}
			if (!ctx.state.topoExpanded) {
				popViewRows.push(makePopRow('Высота полотна', E('button', {
					'type': 'button', 'class': 'btn cbi-button sm-btn sm' + (ctx.state.topoTall ? ' is-active' : ''),
					'title': 'Увеличить высоту полотна (540px / 760px)',
					'click': function() {
						ctx.state.topoTall = !ctx.state.topoTall;
						ctx.persistCharts();
						ctx.renderTab();
						ctx.redrawActiveCanvasesAfterLayout();
					}
				}, ctx.state.topoTall ? 'Высота 760px' : 'Высота +')));
			}
			var isPopOpen = !!ctx.state.topoPopoverOpen;
			var popoverTriggerBtn = E('button', {
				'id': 'sm-topo-popover-btn', 'type': 'button',
				'class': 'btn cbi-button sm-btn sm' + (isPopOpen ? ' is-active' : ''),
				'aria-expanded': isPopOpen ? 'true' : 'false',
				'title': 'Дополнительные настройки вида, масштаба и фильтров топологии',
				'click': function(ev) {
					ev.stopPropagation();
					var pop = document.getElementById('sm-topo-popover');
					var currentlyOpen = pop ? pop.classList.contains('open') : !!ctx.state.topoPopoverOpen;
					ctx.state.topoPopoverOpen = !currentlyOpen;
					if (pop) {
						pop.className = 'sm-popover' + (ctx.state.topoPopoverOpen ? ' open' : '');
						popoverTriggerBtn.className = 'btn cbi-button sm-btn sm' + (ctx.state.topoPopoverOpen ? ' is-active' : '');
						popoverTriggerBtn.setAttribute('aria-expanded', ctx.state.topoPopoverOpen ? 'true' : 'false');
					} else {
						ctx.renderTab();
					}
				}
			}, 'Вид и фильтры ▾');
			var popoverEl = E('div', {
				'id': 'sm-topo-popover', 'class': 'sm-popover' + (isPopOpen ? ' open' : ''),
				'click': function(ev) { ev.stopPropagation(); }
			}, utils.notNull([
				E('div', { 'class': 'sm-popover-head' }, [
					E('span', {}, 'Вид и фильтры'),
					E('button', { 'type': 'button', 'class': 'btn cbi-button sm-btn xs quiet', 'title': 'Закрыть', 'click': function() { closeTopoPopoverDomOnly(); } }, '✕')
				]),
				E('div', { 'class': 'sm-popover-sec-title' }, 'Фильтры и слои данных'),
				E('div', { 'style': 'display:flex;flex-direction:column;gap:2px;' }, popFilterRows),
				popViewRows.length ? E('div', { 'class': 'sm-popover-sec-title' }, 'Графика и полотно') : null,
				popViewRows.length ? E('div', { 'style': 'display:flex;flex-direction:column;gap:2px;' }, popViewRows) : null
			]));
			var popoverWrapEl = E('div', { 'id': 'sm-topo-popover-wrap', 'class': 'sm-popover-wrap' }, [popoverTriggerBtn, popoverEl]);
			var fullscreenBtn = E('button', {
				'type': 'button', 'class': 'btn cbi-button sm-btn sm' + (ctx.state.topoExpanded ? ' is-active' : ''),
				'title': ctx.state.topoExpanded ? 'Выйти из полноэкранного режима (Esc)' : 'Развернуть топологию на весь экран',
				'click': function() {
					ctx.state.topoExpanded = !ctx.state.topoExpanded;
					if (ctx.state.topoExpanded) ctx.tryEnterNativeFullscreen();
					else ctx.exitNativeFullscreen();
					ctx.renderTab();
					ctx.redrawActiveCanvasesAfterLayout();
				}
			}, ctx.state.topoExpanded ? 'Свернуть (Esc)' : 'На весь экран');
			var dnsExt = topo.dns_external_conns || 0;
			var dnsMatched = topo.dns_matched_conns || 0;
			var fdbStatusLbl = topo.fdb_available ? (topo.fdb_tool || 'OK') : ('ARP' + (topo.fdb_tool ? ('/' + topo.fdb_tool) : ''));
			var dnsInfoBadge = E('span', {
				'id': 'sm-topo-dns-badge',
				'class': 'sm-badge sm-mono ' + (dnsMatched > 0 ? 'ok' : (dnsExt > 0 ? 'warn' : 'info')),
				'title': 'DNS-матчинг и инструмент FDB таблицы свитча' + (topo.fdb_tool === 'brctl' ? ' (установите apk add ip-bridge для точного L2 FDB)' : '')
			}, 'DNS: ' + dnsMatched + '/' + dnsExt + ' · FDB: ' + fdbStatusLbl);
			var emaWindowBadge = (ctx.state.topoMode === 'graph' || ctx.state.topoMode === 'sankey') ? E('span', {
				'id': 'sm-topo-ema-badge', 'class': 'sm-badge muted sm-mono',
				'title': 'Окно экспоненциального сглаживания скоростей (EMA τ ≈ 4с) и удержания узлов (Hold-TTL 12с)'
			}, 'EMA ~4с') : null;
			var pauseBadge = E('span', { 'id': 'sm-topo-pause-badge', 'class': 'sm-badge warn sm-mono', 'style': 'display:none;' }, '');
			var canvasEl = E('canvas', ctx.state.topoMode !== 'sankey'
				? {
					'class': 'sm-canvas', 'tabindex': '0', 'role': 'application',
					'aria-label': 'Интерактивная карта сети. Выберите узел через выпадающий список выше или стрелками Вправо/Влево, Enter — открыть детали.'
				}
				: { 'class': 'sm-canvas' });
			var tooltipEl = E('div', { 'class': 'sm-tooltip' });
			var sankeyNoteEl = E('div', { 'class': 'sm-sankey-note' });
			var sankeyActionEl = E('div', { 'class': 'sm-sankey-actionbar' });
			canvasEl._sankeyTooltip = tooltipEl;
			canvasEl._sankeyNoteEl = sankeyNoteEl;
			canvasEl._sankeyActionEl = sankeyActionEl;
			var a11yBarEl = null;
			graphCtrl.pointerInside = false;
			ctx.state.topoHoverPaused = false;
			if (ctx.state.topoMode !== 'sankey') {
				graphCtrl.canvas = canvasEl;
				graphCtrl.tooltip = tooltipEl;
				var a11ySelectEl = E('select', { 'id': 'sm-topo-node-select', 'class': 'sm-select', 'aria-label': 'Выбрать узел топологии' });
				a11ySelectEl.addEventListener('change', function(ev) {
					ctx.state.selectedNodeId = ev.target.value || null;
					syncA11yNodeSelect();
					updateInspectorInPlace();
					scheduleGraphRedraw();
				});
				var a11yDrawerBtn = E('button', {
					'type': 'button', 'id': 'sm-topo-a11y-drawer', 'class': 'btn cbi-button sm-btn primary sm', 'style': 'display:none;',
					'click': function() { openNodeInDrawer(getSelectedTopoNode()); }
				}, 'Открыть в Drawer');
				var a11yFlowsBtn = E('button', {
					'type': 'button', 'id': 'sm-topo-a11y-flows', 'class': 'btn cbi-button sm-btn sm', 'style': 'display:none;',
					'click': function() { showNodeInFlows(getSelectedTopoNode()); }
				}, 'Показать в потоках');
				graphCtrl.a11ySelect = a11ySelectEl;
				graphCtrl.a11yDrawerBtn = a11yDrawerBtn;
				graphCtrl.a11yFlowsBtn = a11yFlowsBtn;
				a11yBarEl = E('div', {
					'class': 'sm-topo-a11y-bar', 'role': 'region', 'aria-label': 'Доступный выбор узлов топологии'
				}, [
					E('label', { 'for': 'sm-topo-node-select', 'class': 'sm-ctrl-group-title' }, 'Узел (клавиатура):'),
					a11ySelectEl, a11yDrawerBtn, a11yFlowsBtn
				]);
				canvasEl.addEventListener('keydown', function(ev) {
					if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
					var nodes = graphCtrl.nodes || [];
					if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') {
						ev.preventDefault();
						if (!nodes.length) return;
						var idxNext = -1;
						for (var ni = 0; ni < nodes.length; ni++) {
							if (nodes[ni].id === ctx.state.selectedNodeId) { idxNext = ni; break; }
						}
						ctx.state.selectedNodeId = nodes[(idxNext + 1) % nodes.length].id;
						syncA11yNodeSelect(); updateInspectorInPlace(); scheduleGraphRedraw();
					} else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') {
						ev.preventDefault();
						if (!nodes.length) return;
						var idxPrev = -1;
						for (var pi = 0; pi < nodes.length; pi++) {
							if (nodes[pi].id === ctx.state.selectedNodeId) { idxPrev = pi; break; }
						}
						var nextPos = idxPrev < 0 ? (nodes.length - 1) : ((idxPrev - 1 + nodes.length) % nodes.length);
						ctx.state.selectedNodeId = nodes[nextPos].id;
						syncA11yNodeSelect(); updateInspectorInPlace(); scheduleGraphRedraw();
					} else if (ev.key === 'Enter' || ev.key === ' ') {
						var selNode = getSelectedTopoNode();
						if (canNodeOpenDrawer(selNode)) { ev.preventDefault(); openNodeInDrawer(selNode); }
					} else if (ev.key === '+' || ev.key === '=') {
						ev.preventDefault();
						graphCtrl.zoom = Math.min(2.6, Math.round((graphCtrl.zoom + 0.18) * 100) / 100);
						updateTopoZoomLabel(); scheduleGraphRedraw();
					} else if (ev.key === '-' || ev.key === '_') {
						ev.preventDefault();
						graphCtrl.zoom = Math.max(0.45, Math.round((graphCtrl.zoom - 0.18) * 100) / 100);
						updateTopoZoomLabel(); scheduleGraphRedraw();
					} else if (ev.key === '0') {
						ev.preventDefault();
						graphCtrl.zoom = 1; graphCtrl.panX = 0; graphCtrl.panY = 0;
						updateTopoZoomLabel(); scheduleGraphRedraw();
					}
				});
				canvasEl.addEventListener('wheel', function(ev) {
					ev.preventDefault();
					var factor = ev.deltaY < 0 ? 1.09 : 0.92;
					graphCtrl.zoom = Math.min(2.6, Math.max(0.45, graphCtrl.zoom * factor));
					updateTopoZoomLabel(); scheduleGraphRedraw();
				}, { passive: false });
				canvasEl.addEventListener('mousedown', function(ev) {
					var rect = canvasEl.getBoundingClientRect();
					var gp = screenToGraph(ev.clientX - rect.left, ev.clientY - rect.top);
					var hit = hitTestGraphNode(gp.x, gp.y);
					graphCtrl.dragging = true; graphCtrl.dragNode = hit || null; graphCtrl.dragMoved = false;
					graphCtrl.lastMx = ev.clientX; graphCtrl.lastMy = ev.clientY;
				});
				canvasEl.addEventListener('mouseenter', function() {
					if (ctx.state.topoMode === 'graph') {
						graphCtrl.pointerInside = true; ctx.state.topoHoverPaused = true;
						syncTopoPauseBadge();
					}
				});
				canvasEl.addEventListener('mousemove', function(ev) {
					if (ctx.state.topoMode === 'graph' && !graphCtrl.pointerInside) {
						graphCtrl.pointerInside = true; ctx.state.topoHoverPaused = true;
						syncTopoPauseBadge();
					}
					var rect = canvasEl.getBoundingClientRect();
					var mx = ev.clientX - rect.left, my = ev.clientY - rect.top;
					if (graphCtrl.dragging) {
						var dx = ev.clientX - graphCtrl.lastMx, dy = ev.clientY - graphCtrl.lastMy;
						if (Math.abs(dx) > 2 || Math.abs(dy) > 2) graphCtrl.dragMoved = true;
						if (graphCtrl.dragNode) {
							var dragTarget = (graphCtrl.dragNode.kind === 'chassis_port' && graphCtrl.nodeMap['router:core'])
								? graphCtrl.nodeMap['router:core'] : graphCtrl.dragNode;
							dragTarget.x += dx / graphCtrl.zoom; dragTarget.y += dy / graphCtrl.zoom;
							graphCtrl.customPos[dragTarget.id] = { x: dragTarget.x, y: dragTarget.y };
						} else {
							graphCtrl.panX += dx; graphCtrl.panY += dy;
						}
						graphCtrl.lastMx = ev.clientX; graphCtrl.lastMy = ev.clientY;
						tooltipEl.style.display = 'none';
						scheduleGraphRedraw();
						return;
					}
					var gp = screenToGraph(mx, my);
					var hit = hitTestGraphNode(gp.x, gp.y);
					var prevHover = graphCtrl.hoverNode;
					graphCtrl.hoverNode = hit;
					canvasEl.style.cursor = hit ? 'pointer' : 'grab';
					if (hit) {
						var tipRx = hit.isLanSide ? (hit.tx_bps || 0) : (hit.rx_bps || 0);
						var tipTx = hit.isLanSide ? (hit.rx_bps || 0) : (hit.tx_bps || 0);
						var tipTitle = (hit.meta && hit.meta.fullLabel) ? hit.meta.fullLabel : hit.label;
						var routerExtra = '';
						if (hit.kind === 'router' && snap.summary) {
							var rs = snap.summary;
							if (rs.wan_iface_rx_bps != null || rs.wan_iface_tx_bps != null)
								routerExtra += '<br><span class="sm-mono">WAN (интерфейс): ↓' + utils.fmtBitsSpeed(rs.wan_iface_rx_bps || 0) + ' ↑' + utils.fmtBitsSpeed(rs.wan_iface_tx_bps || 0) + '</span>';
							if (rs.wan_transit_rx_bps != null || rs.wan_transit_tx_bps != null)
								routerExtra += '<br><span class="sm-mono">Клиенты (conntrack): ↓' + utils.fmtBitsSpeed(rs.wan_transit_rx_bps || 0) + ' ↑' + utils.fmtBitsSpeed(rs.wan_transit_tx_bps || 0) + '</span>';
							if (rs.underlay_rx_bps != null || rs.underlay_tx_bps != null)
								routerExtra += '<br><span class="sm-mono">Underlay (conntrack): ↓' + utils.fmtBitsSpeed(rs.underlay_rx_bps || 0) + ' ↑' + utils.fmtBitsSpeed(rs.underlay_tx_bps || 0) + '</span>';
							if (topo.proxy && topo.proxy.detected) {
								var clashOkTip = !!(snap.router && snap.router.clash_status && snap.router.clash_status.reachable);
								routerExtra += '<br><span class="sm-mono sm-text-violet">Proxy: ' + utils.esc(topo.proxy.name || 'Proxy') + (clashOkTip ? ' (Clash API)' : ' (оценка)') + '</span>';
							}
						}
						tooltipEl.innerHTML = '<strong>' + utils.esc(tipTitle) + '</strong><br>' +
							'<span class="sm-mono">' + utils.esc(hit.sub || hit.kind) + '</span>' +
							(hit.healthSub ? ('<br><span class="sm-mono">' + utils.esc(hit.healthSub) + '</span>') : '') +
							'<br><span class="sm-mono">↓ ' + utils.fmtBitsSpeed(tipRx) + ' · ↑ ' + utils.fmtBitsSpeed(tipTx) + '</span>' +
							routerExtra +
							(hit.speed_mbps ? ('<br><span class="sm-mono">Линк: ' + utils.esc(String(hit.speed_mbps)) + ' Mbps</span>') : '') +
							((hit.meta && hit.meta.proxyBadge) ? ('<br><span class="sm-mono sm-text-violet">' + utils.esc(hit.meta.proxyBadge) + '</span>') : '') +
							((hit.meta && hit.meta.fakeIpInfo && hit.meta.fakeIpInfo.isFake) ? ('<br><span class="sm-mono" style="color:var(--sm-chart-cached);">FakeIP: ' + utils.esc(hit.meta.fakeIpInfo.displayIp) + '</span>') : '') +
							(hit.subnetAnomaly ? ('<br><span class="sm-text-err" style="font-weight:700;">⚠ ' + utils.esc(hit.anomalyReason || 'IP вне подсети br-lan') + '</span>') : '') +
							(hit.dohSuspect ? '<br><span class="sm-text-warn" style="font-weight:700;">⚠ Возможен DoH/DoT трафик</span>' : '');
						tooltipEl.style.display = 'block';
						tooltipEl.style.left = Math.min(rect.width - 260, mx + 12) + 'px';
						tooltipEl.style.top = Math.min(rect.height - 95, Math.max(8, my - 8)) + 'px';
					} else {
						tooltipEl.style.display = 'none';
					}
					if (prevHover !== hit) scheduleGraphRedraw();
				});
				function finishCanvasDrag() {
					var wasDragging = graphCtrl.dragging;
					graphCtrl.dragging = false; graphCtrl.dragNode = null;
					if (wasDragging && graphCtrl.pendingRebuildAfterDrag) {
						graphCtrl.pendingRebuildAfterDrag = false;
						if (ctx.state.topoMode === 'graph' && isTopoFlowPaused()) {
							ctx.state.topoNeedsRefreshOnResume = true;
							syncTopoPauseBadge();
						} else {
							rebuildGraphData(); scheduleGraphRedraw(); updateInspectorInPlace();
						}
					}
				}
				canvasEl.addEventListener('mouseup', function() { finishCanvasDrag(); });
				canvasEl.addEventListener('mouseleave', function() {
					graphCtrl.pointerInside = false; ctx.state.topoHoverPaused = false;
					var hadHover = !!graphCtrl.hoverNode;
					graphCtrl.hoverNode = null;
					finishCanvasDrag();
					tooltipEl.style.display = 'none';
					if (hadHover) scheduleGraphRedraw();
					if (ctx.state.topoMode === 'graph') { syncTopoPauseBadge(); flushTopoOnResumeIfReady(); }
				});
				canvasEl.addEventListener('click', function(ev) {
					if (graphCtrl.dragMoved) return;
					var rect = canvasEl.getBoundingClientRect();
					var gp = screenToGraph(ev.clientX - rect.left, ev.clientY - rect.top);
					var hit = hitTestGraphNode(gp.x, gp.y);
					ctx.state.selectedNodeId = hit ? hit.id : null;
					syncA11yNodeSelect(); updateInspectorInPlace(); scheduleGraphRedraw();
				});
				canvasEl.addEventListener('touchstart', function(ev) {
					if (!ev.touches || !ev.touches.length) return;
					ev.preventDefault();
					tooltipEl.style.display = 'none';
					if (ev.touches.length === 1) {
						var t = ev.touches[0], rect = canvasEl.getBoundingClientRect();
						var gp = screenToGraph(t.clientX - rect.left, t.clientY - rect.top);
						var hit = hitTestGraphNode(gp.x, gp.y);
						graphCtrl.touchMode = 'single'; graphCtrl.dragging = true;
						graphCtrl.dragNode = hit || null; graphCtrl.dragMoved = false;
						graphCtrl.lastMx = t.clientX; graphCtrl.lastMy = t.clientY;
						graphCtrl.touchStartX = t.clientX; graphCtrl.touchStartY = t.clientY;
						graphCtrl.hoverNode = hit || null;
						scheduleGraphRedraw();
					} else if (ev.touches.length >= 2) {
						graphCtrl.touchMode = 'pinch'; graphCtrl.dragging = false;
						graphCtrl.dragNode = null; graphCtrl.dragMoved = true;
						graphCtrl.pinchStartDist = Math.max(10, utils.getTouchDist(ev.touches[0], ev.touches[1]));
						graphCtrl.pinchStartZoom = graphCtrl.zoom || 1;
						graphCtrl.lastMx = (ev.touches[0].clientX + ev.touches[1].clientX) / 2;
						graphCtrl.lastMy = (ev.touches[0].clientY + ev.touches[1].clientY) / 2;
					}
				}, { passive: false });
				canvasEl.addEventListener('touchmove', function(ev) {
					if (!ev.touches || !ev.touches.length) return;
					ev.preventDefault();
					if (ev.touches.length >= 2) {
						if (graphCtrl.touchMode !== 'pinch') {
							graphCtrl.touchMode = 'pinch'; graphCtrl.dragging = false;
							graphCtrl.dragNode = null; graphCtrl.dragMoved = true;
							graphCtrl.pinchStartDist = Math.max(10, utils.getTouchDist(ev.touches[0], ev.touches[1]));
							graphCtrl.pinchStartZoom = graphCtrl.zoom || 1;
							graphCtrl.lastMx = (ev.touches[0].clientX + ev.touches[1].clientX) / 2;
							graphCtrl.lastMy = (ev.touches[0].clientY + ev.touches[1].clientY) / 2;
						}
						var dist = utils.getTouchDist(ev.touches[0], ev.touches[1]);
						var ratio = dist / Math.max(10, graphCtrl.pinchStartDist);
						graphCtrl.zoom = Math.min(2.6, Math.max(0.45, graphCtrl.pinchStartZoom * ratio));
						var cx = (ev.touches[0].clientX + ev.touches[1].clientX) / 2;
						var cy = (ev.touches[0].clientY + ev.touches[1].clientY) / 2;
						graphCtrl.panX += (cx - graphCtrl.lastMx); graphCtrl.panY += (cy - graphCtrl.lastMy);
						graphCtrl.lastMx = cx; graphCtrl.lastMy = cy;
						updateTopoZoomLabel(); scheduleGraphRedraw();
						return;
					}
					if (ev.touches.length === 1 && graphCtrl.touchMode === 'single' && graphCtrl.dragging) {
						var t = ev.touches[0];
						var dx = t.clientX - graphCtrl.lastMx, dy = t.clientY - graphCtrl.lastMy;
						var mdx = t.clientX - graphCtrl.touchStartX, mdy = t.clientY - graphCtrl.touchStartY;
						if (Math.sqrt(mdx * mdx + mdy * mdy) > 6) graphCtrl.dragMoved = true;
						if (graphCtrl.dragMoved) {
							if (graphCtrl.dragNode) {
								var tDragTarget = (graphCtrl.dragNode.kind === 'chassis_port' && graphCtrl.nodeMap['router:core'])
									? graphCtrl.nodeMap['router:core'] : graphCtrl.dragNode;
								tDragTarget.x += dx / graphCtrl.zoom; tDragTarget.y += dy / graphCtrl.zoom;
								graphCtrl.customPos[tDragTarget.id] = { x: tDragTarget.x, y: tDragTarget.y };
							} else {
								graphCtrl.panX += dx; graphCtrl.panY += dy;
							}
							scheduleGraphRedraw();
						}
						graphCtrl.lastMx = t.clientX; graphCtrl.lastMy = t.clientY;
					}
				}, { passive: false });
				function handleCanvasTouchEnd(ev) {
					var remaining = (ev && ev.touches) ? ev.touches.length : 0;
					if (remaining === 0) {
						if (ev && ev.type === 'touchend' && graphCtrl.touchMode === 'single' && !graphCtrl.dragMoved) {
							var rect = canvasEl.getBoundingClientRect();
							var gp = screenToGraph(graphCtrl.touchStartX - rect.left, graphCtrl.touchStartY - rect.top);
							var hit = hitTestGraphNode(gp.x, gp.y);
							ctx.state.selectedNodeId = hit ? hit.id : null;
							syncA11yNodeSelect(); updateInspectorInPlace(); scheduleGraphRedraw();
						}
						graphCtrl.touchMode = null; graphCtrl.hoverNode = null;
						finishCanvasDrag();
					} else if (remaining === 1) {
						graphCtrl.touchMode = null;
						finishCanvasDrag();
					}
				}
				canvasEl.addEventListener('touchend', handleCanvasTouchEnd);
				canvasEl.addEventListener('touchcancel', handleCanvasTouchEnd);
			} else {
				graphCtrl.a11ySelect = null; graphCtrl.a11yDrawerBtn = null; graphCtrl.a11yFlowsBtn = null;
			}
			var matchedConnsAll = conns.filter(ctx.matchesFilters);
			var nonMgmtConns = matchedConnsAll.filter(function(c) { return !utils.isManagementConn(c, topo); });
			var showHiddenMgmtBanner = (ctx.state.topoMode === 'graph' || ctx.state.topoMode === 'sankey')
				&& !ctx.state.topoShowMgmt && matchedConnsAll.length > 0 && nonMgmtConns.length === 0;
			var canvasNoteEl = E('div', {
				'id': 'sm-topo-mgmt-note', 'class': 'sm-canvas-note',
				'style': 'display:' + (showHiddenMgmtBanner ? 'flex' : 'none') + ';'
			}, [
				E('span', { 'class': 'sm-badge info xs' }, 'HTTP'),
				E('span', { 'id': 'sm-topo-mgmt-note-txt' }, 'Скрыты служебные HTTP-потоки веб-интерфейса (' + matchedConnsAll.length + ').'),
				E('button', { 'type': 'button', 'class': 'sm-btn primary sm', 'click': function() { ctx.state.topoShowMgmt = true; ctx.renderTab(); } }, 'Показать служебный (HTTP)')
			]);
			var legendItems = [];
			if (ctx.state.topoMode !== 'sankey') {
				if ((ctx.state.topoEdgeMetric || 'speed') === 'health') {
					legendItems = [
						makeLegendLineSample(pal.success, null, 'Норма / Активен'),
						makeLegendLineSample(pal.warning, null, 'Дропы / Потери / RTT>120ms'),
						makeLegendLineSample(pal.danger, null, 'HW Ошибка / Офлайн'),
						makeLegendLineSample(pal.violet, '8,4', 'VPN / Overlay'),
						makeLegendLineSample(pal.nodata, '4,4', 'DOWN / Порт не опр.'),
						makeLegendLineSample(pal.cached, '2,4', 'L7 Домен')
					];
				} else {
					legendItems = [
						makeLegendLineSample(pal.success, null, 'Утилиз. <50%'),
						makeLegendLineSample(pal.warning, null, '50–80%'),
						makeLegendLineSample(pal.danger, null, '≥80%'),
						makeLegendLineSample(pal.nodata, null, 'Idle (0 bit/s)'),
						makeLegendLineSample(pal.success, '8,4', 'VPN / Overlay'),
						makeLegendLineSample(pal.nodata, '4,4', 'DOWN / Порт не опр.'),
						makeLegendLineSample(pal.cached, '2,4', 'L7 Домен'),
						E('span', { 'class': 'sm-legend-item' }, [
							E('span', { 'class': 'sm-badge xs err', 'style': 'padding:1px 4px;font-size:var(--obs-text-2xs);' }, '⚠ Err'),
							E('span', {}, 'Ошибки / дропы (на плашке)')
						])
					];
				}
			}
			var splitWrap = E('div', { 'class': 'sm-topo-split' + ((ctx.state.topoTall && !ctx.state.topoExpanded) ? ' sm-tall' : '') }, utils.notNull([
				E('div', { 'class': 'sm-canvas-box', 'style': ctx.state.topoMode === 'sankey' ? 'cursor:default;' : '' }, utils.notNull([
					canvasEl, tooltipEl, canvasNoteEl,
					ctx.state.topoMode === 'sankey' ? sankeyNoteEl : null,
					ctx.state.topoMode === 'sankey' ? sankeyActionEl : null,
					ctx.state.topoMode !== 'sankey' ? E('div', { 'class': 'sm-legend' }, legendItems) : null
				])),
				(ctx.state.topoMode !== 'sankey' && ctx.state.topoShowInspector)
					? E('div', { 'id': 'sm-topo-inspector', 'class': 'sm-inspector' }, buildInspectorContent())
					: null
			]));
			var proxyHdrBadge = (topo.proxy && topo.proxy.detected) ? E('span', {
				'class': 'sm-badge violet sm-mono sm-clickable', 'style': 'cursor:pointer;',
				'title': 'Открыть вкладку Proxy / Тунелирование' + (topo.proxy.clash_api_url ? (' (Clash API: ' + topo.proxy.clash_api_url + ')') : ''),
				'click': function() { ctx.switchTab('proxy'); }
			}, 'Proxy: ' + (topo.proxy.name || 'Proxy')) : null;
			var primaryControls = utils.notNull(
				[E('span', { 'class': 'sm-ctrl-group-title' }, 'Режим'), makeSegGroup(modeBtns)]
				.concat(primaryGroupControls)
				.concat(flowCadenceControls)
				.concat([
					ctx.state.topoMode !== 'sankey' ? E('button', {
						'type': 'button', 'class': 'btn cbi-button sm-btn sm', 'title': 'Вписать весь граф в видимую область',
						'click': function() { fitGraphToContent(); scheduleGraphRedraw(); }
					}, 'Под размер') : null,
					ctx.state.topoMode !== 'sankey' ? E('button', {
						'type': 'button',
						'class': 'btn cbi-button sm-btn sm' + (ctx.state.topoShowInspector ? ' is-active' : ''),
						'title': 'Показать/скрыть боковую панель инспектора узлов',
						'click': function() { ctx.state.topoShowInspector = !ctx.state.topoShowInspector; ctx.renderTab(); }
					}, 'Инспектор') : null,
					fullscreenBtn,
					popoverWrapEl
				])
			);
			var panel = E('div', { 'class': 'cbi-section sm-panel sm-panel-pop' + (ctx.state.topoExpanded ? ' sm-expanded' : '') }, utils.notNull([
				E('div', { 'class': 'sm-topo-head' }, [
					E('div', { 'class': 'sm-topo-head-top' }, [
						E('div', { 'class': 'sm-topo-head-primary' }, primaryControls),
						E('div', { 'style': 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;' }, utils.notNull([dnsInfoBadge, emaWindowBadge, pauseBadge, proxyHdrBadge]))
					])
				]),
				ctx.buildFilterStrip(),
				a11yBarEl,
				splitWrap
			]));
			bindTopoPopoverOutsideClose(panel);
			setTimeout(function() {
				if (ctx.state.topoMode !== 'sankey') {
					rebuildGraphData();
					scheduleGraphRedraw();
					updateInspectorInPlace();
				} else {
					drawSankey(canvasEl);
				}
				syncTopoPauseBadge();
			}, 0);
			return panel;
		}
		return {
			graphCtrl: graphCtrl,
			isReducedMotion: isReducedMotion,
			stopGraphAnim: stopGraphAnim,
			unbindTopoPopoverOutsideClose: unbindTopoPopoverOutsideClose,
			linkThicknessFromLoad: linkThicknessFromLoad,
			linkColorFromHealth: linkColorFromHealth,
			applyTopoCanvasHeight: applyTopoCanvasHeight,
			fitGraphToContent: fitGraphToContent,
			layoutRow: layoutRow,
			syncRouterChassisGeometry: syncRouterChassisGeometry,
			addOrthoEdge: addOrthoEdge,
			rebuildNetworkMapData: rebuildNetworkMapData,
			rebuildFlowsGraphData: rebuildFlowsGraphData,
			rebuildGraphData: rebuildGraphData,
			syncA11yNodeSelect: syncA11yNodeSelect,
			drawCardGlyph: drawCardGlyph,
			roundRectPath: roundRectPath,
			computeTopoFocusSet: computeTopoFocusSet,
			evalCubicBezier1D: evalCubicBezier1D,
			renderGraphFrame: renderGraphFrame,
			scheduleGraphRedraw: scheduleGraphRedraw,
			screenToGraph: screenToGraph,
			hitTestGraphNode: hitTestGraphNode,
			computeSankeyModel: computeSankeyModel,
			paintSankeyModel: paintSankeyModel,
			drawSankey: drawSankey,
			isTopoFlowPaused: isTopoFlowPaused,
			syncTopoPauseBadge: syncTopoPauseBadge,
			resetTopoStability: resetTopoStability,
			buildInspectorContent: buildInspectorContent,
			updateInspectorInPlace: updateInspectorInPlace,
			buildTopologyTab: buildTopologyTab
		};
	}
});
