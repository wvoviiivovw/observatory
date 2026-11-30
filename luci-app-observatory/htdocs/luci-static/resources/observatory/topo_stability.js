'use strict';
'require baseclass';

return baseclass.extend({
	create: function(ctx, env) {
		env = env || (ctx && ctx._topoEnv) || {};

		var HOLD_TTL_MS = 12000;
		var HEIGHT_SHRINK_HOLD_MS = 15000;

		function initFlowStabState(target) {
			var t = target || {};
			t.sig = '';
			t.lastIngestMs = 0;
			t.clients = {};
			t.proxies = {};
			t.uplinks = {};
			t.dests = {};
			t.edgeCU = {};
			t.edgeCP = {};
			t.edgePU = {};
			t.edgeUD = {};
			t.prevOrder = { clients: [], proxies: [], uplinks: [], dests: [] };
			t.prevVisible = { clients: {}, proxies: {}, uplinks: {}, dests: {} };
			t.height = { curH: 0, shrinkSinceMs: 0 };
			return t;
		}

		function initSankeyStabState(target) {
			var t = target || {};
			t.sig = '';
			t.lastIngestMs = 0;
			t.cols = [{}, {}, {}, {}];
			t.links = [{}, {}, {}];
			t.prevOrder = [[], [], [], []];
			t.prevVisible = [{}, {}, {}, {}];
			t.height = { curH: 0, shrinkSinceMs: 0 };
			return t;
		}

		var flowStab = initFlowStabState({});
		var sankeyStab = initSankeyStabState({});

		function clampNum(v, lo, hi) {
			return Math.max(lo, Math.min(hi, v));
		}

		function getTopoFilterSignature(mode) {
			var s = ctx.state;
			var base = [
				s.search || '',
				s.filterClientIp || '',
				s.filterSubnet || '',
				s.filterUplink || '',
				s.filterDomain || '',
				s.filterService || '',
				s.topoShowMgmt ? '1' : '0',
				s.showUnderlayFlows ? '1' : '0'
			];
			if (mode === 'sankey') {
				base.push(s.sankeyGrouping || '4col', s.sankeyMetric || 'speed', s.sankeyShowIdle ? '1' : '0');
			} else {
				base.push(s.graphGrouping || 'domain');
			}
			return base.join('|');
		}

		function resetTopoStability(mode) {
			if (!mode || mode === 'graph') {
				initFlowStabState(flowStab);
			}
			if (!mode || mode === 'sankey') {
				initSankeyStabState(sankeyStab);
				var cnv = ctx.contentEl ? ctx.contentEl.querySelector('canvas') : null;
				if (cnv && cnv._sankeyState) {
					cnv._sankeyState.lastData = null;
					cnv._sankeyState.lastModel = null;
				}
			}
		}

		function computeEmaParams(lastIngestMs, nowMs) {
			var firstSample = !(lastIngestMs > 0);
			var dtSec = firstSample ? 1 : clampNum((nowMs - lastIngestMs) / 1000, 0.25, 15);
			var alpha = firstSample ? 1 : clampNum(1 - Math.exp(-dtSec / 4.0), 0.15, 0.55);
			return { firstSample: firstSample, dtSec: dtSec, alpha: alpha };
		}

		function scoreBeats(challengerScore, incumbentScore, isBytesMode) {
			if (isBytesMode)
				return challengerScore > incumbentScore * 1.25;
			return challengerScore > incumbentScore * 1.35 + 2048;
		}

		function stabilizeColumnKeys(allKeys, scoreOf, countOf, prevOrderArr, prevVisibleMap, maxItems, isBytesMode) {
			var ranked = allKeys.slice().sort(function(a, b) {
				var sa = scoreOf(a), sb = scoreOf(b);
				if (sb !== sa) return sb - sa;
				var ca = countOf(a), cb = countOf(b);
				if (cb !== ca) return cb - ca;
				return String(a).localeCompare(String(b));
			});
			var chosen, tail;
			var hasPrevVis = prevVisibleMap && Object.keys(prevVisibleMap).length > 0;
			if (maxItems && isFinite(maxItems) && ranked.length > maxItems && maxItems >= 2) {
				var keepCount = maxItems - 1;
				if (!hasPrevVis) {
					chosen = ranked.slice(0, keepCount);
					tail = ranked.slice(keepCount);
				} else {
					var inc = [];
					var chal = [];
					for (var ri = 0; ri < ranked.length; ri++) {
						var rk = ranked[ri];
						if (prevVisibleMap[rk]) inc.push(rk);
						else chal.push(rk);
					}
					if (inc.length > keepCount) {
						tail = inc.slice(keepCount).concat(chal);
						inc = inc.slice(0, keepCount);
						chal = [];
					} else {
						tail = [];
					}
					var freeSlots = Math.max(0, keepCount - inc.length);
					var autoChal = chal.slice(0, freeSlots);
					var remChal = chal.slice(freeSlots);
					var promoted = [];
					while (remChal.length > 0 && inc.length > 0) {
						var bestC = remChal[0];
						var weakI = inc[inc.length - 1];
						if (scoreBeats(scoreOf(bestC), scoreOf(weakI), isBytesMode)) {
							tail.push(inc.pop());
							promoted.push(remChal.shift());
						} else {
							break;
						}
					}
					tail = tail.concat(remChal);
					chosen = inc.concat(autoChal, promoted);
				}
			} else {
				chosen = ranked;
				tail = [];
			}

			var chosenSet = {};
			for (var ci = 0; ci < chosen.length; ci++) chosenSet[chosen[ci]] = true;
			var ordered = [];
			var inOrdered = {};
			if (Array.isArray(prevOrderArr)) {
				for (var pi = 0; pi < prevOrderArr.length; pi++) {
					var pk = prevOrderArr[pi];
					if (chosenSet[pk] && !inOrdered[pk]) {
						ordered.push(pk);
						inOrdered[pk] = true;
					}
				}
			}
			var newKeys = chosen.filter(function(k) { return !inOrdered[k]; }).sort(function(a, b) {
				var sa = scoreOf(a), sb = scoreOf(b);
				if (sb !== sa) return sb - sa;
				return String(a).localeCompare(String(b));
			});
			for (var ni = 0; ni < newKeys.length; ni++) {
				var nk = newKeys[ni];
				var ns = scoreOf(nk);
				var insIdx = ordered.length;
				for (var oi = 0; oi < ordered.length; oi++) {
					if (ns > scoreOf(ordered[oi])) {
						insIdx = oi;
						break;
					}
				}
				ordered.splice(insIdx, 0, nk);
			}
			var swapped = true;
			var pass = 0;
			while (swapped && pass < ordered.length) {
				swapped = false;
				pass++;
				for (var si = 1; si < ordered.length; si++) {
					var curK = ordered[si];
					var prevK = ordered[si - 1];
					if (scoreBeats(scoreOf(curK), scoreOf(prevK), isBytesMode)) {
						ordered[si - 1] = curK;
						ordered[si] = prevK;
						swapped = true;
					}
				}
			}
			var nextVis = {};
			for (var vi = 0; vi < ordered.length; vi++) nextVis[ordered[vi]] = true;
			return { chosen: ordered, tail: tail, nextOrder: ordered.slice(), nextVisible: nextVis };
		}

		function getTopoPauseReason() {
			var graphCtrl = env.graphCtrl || (ctx && ctx.graphCtrl) || {};
			var mode = ctx.state.topoMode;
			if (mode === 'graph') {
				if (ctx.state.topoManualPaused) return 'manual';
				if (graphCtrl.dragging) return 'drag';
				if (graphCtrl.pointerInside || ctx.state.topoHoverPaused) return 'hover';
				return null;
			}
			if (mode === 'sankey') {
				if (ctx.state.topoManualPaused) return 'manual';
				var cnv = ctx.contentEl ? ctx.contentEl.querySelector('canvas') : null;
				var st = cnv && cnv._sankeyState;
				if (ctx.state.sankeySelectedKey || (st && st.lockedKey)) return 'locked';
				if ((st && st.pointerInside) || ctx.state.topoHoverPaused) return 'hover';
				return null;
			}
			return null;
		}

		function isTopoFlowPaused() {
			return !!getTopoPauseReason();
		}

		function syncTopoPauseBadge() {
			var badge = typeof document !== 'undefined' ? document.getElementById('sm-topo-pause-badge') : null;
			var btn = typeof document !== 'undefined' ? document.getElementById('sm-topo-pause-btn') : null;
			var reason = getTopoPauseReason();
			if (badge) {
				if (ctx.state.topoMode !== 'graph' && ctx.state.topoMode !== 'sankey') {
					badge.style.display = 'none';
				} else if (!reason) {
					badge.className = 'sm-badge sm-mono obs-pause-pill is-live';
					badge.textContent = 'Live';
					badge.title = 'Поток топологии активен';
					badge.style.display = 'inline-flex';
				} else {
					var lbl = reason === 'manual'
						? 'Пауза (ручная)'
						: (reason === 'locked' ? 'Пауза (выделение)' : 'Пауза (наведение)');
					if (ctx.state.topoNeedsRefreshOnResume) lbl += ' · ждёт';
					badge.className = 'sm-badge warn sm-mono obs-pause-pill is-paused';
					badge.textContent = ctx.state.topoNeedsRefreshOnResume ? '❚❚+' : '❚❚';
					badge.title = lbl;
					badge.style.display = 'inline-flex';
				}
			}
			if (btn) {
				var man = !!ctx.state.topoManualPaused;
				btn.textContent = man ? '▶ Продолжить' : 'Пауза';
				btn.className = 'btn cbi-button sm-btn sm' + (man ? ' is-active' : '');
				btn.setAttribute('aria-pressed', man ? 'true' : 'false');
			}
		}

		function flushTopoOnResumeIfReady() {
			if (ctx.state.paused || isTopoFlowPaused() || !ctx.state.topoNeedsRefreshOnResume) {
				syncTopoPauseBadge();
				return;
			}
			ctx.state.topoNeedsRefreshOnResume = false;
			if (ctx.refreshCurrentTabDataOnly) {
				ctx.refreshCurrentTabDataOnly({ force: true });
			} else if (ctx.state.topoMode === 'graph') {
				if (env.rebuildGraphData) env.rebuildGraphData();
				if (env.scheduleGraphRedraw) env.scheduleGraphRedraw();
				if (env.updateInspectorInPlace) env.updateInspectorInPlace();
			} else if (ctx.state.topoMode === 'sankey') {
				var cnv = ctx.contentEl ? ctx.contentEl.querySelector('canvas') : null;
				if (cnv && env.drawSankey) env.drawSankey(cnv);
			}
			syncTopoPauseBadge();
		}

		function applyDampedBoxHeight(box, desiredH, heightState, isDamped, syncInspector) {
			if (!box || ctx.state.topoExpanded || ctx.state.topoTall) return;
			var h = Math.max(420, Math.min(760, Math.round(desiredH || 540)));
			var domH = parseInt(box.style.height, 10);
			var winW = typeof window !== 'undefined' ? window.innerWidth : 1200;
			if (!isDamped) {
				var cur = domH || box.clientHeight || 540;
				if (Math.abs(cur - h) > 8) {
					box.style.height = h + 'px';
					if (syncInspector && typeof document !== 'undefined') {
						var inspMap = document.getElementById('sm-topo-inspector');
						if (inspMap && winW > 980) inspMap.style.maxHeight = h + 'px';
					}
				}
				return;
			}
			if (!heightState.curH) {
				heightState.curH = h;
				heightState.shrinkSinceMs = 0;
				if (!domH || Math.abs(domH - h) > 8)
					box.style.height = h + 'px';
				if (syncInspector && typeof document !== 'undefined') {
					var inspInit = document.getElementById('sm-topo-inspector');
					if (inspInit && winW > 980) inspInit.style.maxHeight = h + 'px';
				}
				return;
			}
			var curH = domH || heightState.curH || box.clientHeight || 540;
			var now = Date.now();
			var targetH = curH;
			if (h > curH + 16) {
				targetH = h;
				heightState.shrinkSinceMs = 0;
			} else if (h < curH - 48) {
				if (!heightState.shrinkSinceMs)
					heightState.shrinkSinceMs = now;
				else if ((now - heightState.shrinkSinceMs) >= HEIGHT_SHRINK_HOLD_MS) {
					targetH = h;
					heightState.shrinkSinceMs = 0;
				}
			} else {
				heightState.shrinkSinceMs = 0;
			}
			heightState.curH = targetH;
			if (!domH || domH !== targetH)
				box.style.height = targetH + 'px';
			if (syncInspector && typeof document !== 'undefined') {
				var insp = document.getElementById('sm-topo-inspector');
				if (insp && winW > 980) insp.style.maxHeight = targetH + 'px';
			}
		}

		var api = {
			HOLD_TTL_MS: HOLD_TTL_MS,
			HEIGHT_SHRINK_HOLD_MS: HEIGHT_SHRINK_HOLD_MS,
			flowStab: flowStab,
			sankeyStab: sankeyStab,
			resetTopoStability: resetTopoStability,
			computeEmaParams: computeEmaParams,
			scoreBeats: scoreBeats,
			stabilizeColumnKeys: stabilizeColumnKeys,
			getTopoFilterSignature: getTopoFilterSignature,
			getTopoPauseReason: getTopoPauseReason,
			isTopoFlowPaused: isTopoFlowPaused,
			syncTopoPauseBadge: syncTopoPauseBadge,
			flushTopoOnResumeIfReady: flushTopoOnResumeIfReady,
			applyDampedBoxHeight: applyDampedBoxHeight
		};
		Object.assign(env, api);
		return api;
	}
});
