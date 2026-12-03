'use strict';
'require baseclass';
'require ui';
'require observatory.utils as utils';
'require observatory.icons as icons';
'require observatory.truba_api as truba_api';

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

return baseclass.extend({
	create: function(ctx) {
		function closeEntityDrawer() {
			ctx.state.drawerEntity = null;
			ctx.drawerHostEl._smRefs = null;
			ctx.drawerHostEl.innerHTML = '';
			if (ctx.syncChartAnimLoop)
				ctx.syncChartAnimLoop();
		}

		function openEntityDrawer(type, key, title, payload) {
			ctx.state.drawerEntity = {
				type: type,
				key: key,
				title: title || key || 'Инспектор',
				payload: payload || {}
			};
			if (type === 'client' && !ctx.state.limitsData && !ctx.limitsSoftFetched && ctx.fetchLimits) {
				ctx.limitsSoftFetched = true;
				ctx.fetchLimits();
			}
			ensureDrawerTrubaLoaded();
			renderEntityDrawer();
			var closeBtn = document.getElementById('obs-cd-close');
			if (closeBtn && typeof closeBtn.focus === 'function')
				closeBtn.focus();
			if (ctx.syncChartAnimLoop)
				ctx.syncChartAnimLoop();
		}

		function buildDrawerChartCfg(ent) {
			var mode = ctx.state.drawerChartMode || 'traffic';
			if (ent && ent.type === 'domain') {
				return utils.normalizeChartCfg({
					id: 'drawer_domain_' + String(ent.key || ''),
					metric: 'traffic',
					iface: String(ent.key || ''),
					historyLen: 60,
					series: 'both',
					style: 'smooth_area',
					smoothEma: '0',
					scaleMode: 'linear',
					scaleMaxBps: 0
				});
			}
			if (mode === 'flows') {
				return utils.normalizeChartCfg({
					id: 'drawer_client_' + String((ent && ent.key) || ''),
					metric: 'conntrack',
					iface: String((ent && ent.key) || ''),
					historyLen: 60,
					series: 'rx',
					style: 'smooth_area',
					smoothEma: '0',
					scaleMode: 'linear',
					scaleMaxBps: 0
				});
			}
			return utils.normalizeChartCfg({
				id: 'drawer_client_' + String((ent && ent.key) || ''),
				metric: 'traffic',
				iface: String((ent && ent.key) || ''),
				historyLen: 60,
				series: 'both',
				style: 'smooth_area',
				smoothEma: '0',
				scaleMode: (mode === 'mirror' ? 'mirror' : 'linear'),
				scaleMaxBps: 0
			});
		}

		function getDrawerChartPoints(ent) {
			if (!ent) return [];
			if (ent.type === 'client') {
				var hist = ctx.state.clientHistory || {};
				return hist[ent.key] || [];
			}
			if (ent.type === 'domain') {
				var dHist = ctx.state.domainHistory || {};
				return dHist[String(ent.key || '').toLowerCase()] || [];
			}
			return [];
		}

		function buildDrawerChartLegendNodes(pts, cfg) {
			var pal = utils.getChartPalette();
			var meta = utils.getMetricMeta(cfg);
			var v1s = [], v2s = [];
			(pts || []).slice(-cfg.historyLen).forEach(function(pt) {
				var r = meta.extractRaw(pt);
				if (r.has1) v1s.push(r.v1);
				if (r.has2) v2s.push(r.v2);
			});
			var s1 = utils.calcSeriesStats(v1s);
			var s2 = utils.calcSeriesStats(v2s);
			var items = [];
			if (cfg.metric === 'conntrack') {
				items.push(E('span', { 'class': 'obs-mono', 'style': 'display:inline-flex;align-items:center;gap:5px;' }, [
					E('i', { 'style': 'display:inline-block;width:9px;height:9px;border-radius:2px;background:' + (meta.col1 || pal.total) + ';' }),
					E('span', {}, 'Потоки')
				]));
				items.push(E('span', { 'class': 'obs-mono', 'style': 'margin-left:auto;font-size:var(--obs-text-2xs);color:var(--obs-text3);' },
					pts.length < 2
						? ('Накопление (' + pts.length + '/2)...')
						: ('Отсч.: ' + pts.length + ' · Пик: ' + (s1.hasData ? meta.fmtVal(s1.peak) : '—'))));
			} else {
				items.push(E('span', { 'class': 'obs-mono', 'style': 'display:inline-flex;align-items:center;gap:5px;' }, [
					E('i', { 'style': 'display:inline-block;width:9px;height:9px;border-radius:2px;background:' + (meta.col1 || pal.rx) + ';' }),
					E('span', {}, '↓ RX')
				]));
				items.push(E('span', { 'class': 'obs-mono', 'style': 'display:inline-flex;align-items:center;gap:5px;' }, [
					E('i', { 'style': 'display:inline-block;width:9px;height:9px;border-radius:2px;background:' + (meta.col2 || pal.tx) + ';' }),
					E('span', {}, '↑ TX')
				]));
				var peakTxt = (s1.hasData || s2.hasData)
					? ('Пик: ↓ ' + utils.fmtBitsSpeed(s1.peak) + ' / ↑ ' + utils.fmtBitsSpeed(s2.peak))
					: 'Пик: —';
				items.push(E('span', { 'class': 'obs-mono', 'style': 'margin-left:auto;font-size:var(--obs-text-2xs);color:var(--obs-text3);' },
					pts.length < 2
						? ('Накопление (' + pts.length + '/2)...')
						: (pts.length + ' тчк · ' + peakTxt)));
			}
			return items;
		}

		function createDrawerLiveChartSection(ent, refs) {
			var isClient = ent.type === 'client';
			var canvas = E('canvas', { 'id': 'sm-drawer-client-chart-cnv', 'style': 'width:100%;height:100%;display:block;touch-action:none;' });
			var hoverTip = E('div', { 'id': 'sm-drawer-client-chart-tip', 'class': 'obs-chart-tip obs-mono', 'style': 'display:none;' });
			var legendEl = E('div', { 'id': 'sm-drawer-client-chart-legend', 'class': 'obs-legend', 'style': 'margin-top:8px;font-size:var(--obs-text-2xs);' });
			var hoverIdx = null;
			var lastClientX = null;
			var scrubTargetTs = null;

			function getCfg() {
				return buildDrawerChartCfg(ent);
			}

			function getChartPadL() {
				return (canvas._smChartState && canvas._smChartState.padL) || utils.CHART_PAD_L;
			}

			function updateHoverTipDom(idx, pts, cfg, hasAnim, phase) {
				if (!pts || idx == null || idx < 0 || idx >= pts.length) {
					hoverTip.style.display = 'none';
					return;
				}
				var rect = canvas.getBoundingClientRect();
				var padL = getChartPadL();
				var plotW = Math.max(80, rect.width - padL - utils.CHART_PAD_R);
				var mx = utils.getChartPointX(plotW, pts.length, cfg.historyLen, idx, hasAnim, phase);
				if (mx < padL - 8 || mx > padL + plotW + 8) {
					hoverTip.style.display = 'none';
					return;
				}
				hoverTip.innerHTML = utils.buildChartHoverHtml(pts[idx], cfg, 'Активные потоки');
				hoverTip.style.display = 'block';
				hoverTip.style.left = Math.min(Math.max(8, mx + 12), Math.max(8, rect.width - 190)) + 'px';
				hoverTip.style.top = '8px';
			}

			function redrawChart(phaseArg) {
				if (!ctx.charts || !canvas.isConnected) return;
				var phase = (phaseArg !== undefined) ? phaseArg : (ctx.getChartAnimPhase ? ctx.getChartAnimPhase() : null);
				var cfg = getCfg();
				var allPts = getDrawerChartPoints(ent);
				var info = utils.getVisibleChartSlice(allPts, cfg, phase);
				var pts = info.pts;

				if (hoverIdx != null && pts.length >= 2) {
					var prevIdx = Math.max(0, Math.min(pts.length - 1, hoverIdx));
					if (lastClientX != null) {
						var rect = canvas.getBoundingClientRect();
						var mx = lastClientX - rect.left;
						var padL = getChartPadL();
						var plotW = Math.max(80, rect.width - padL - utils.CHART_PAD_R);
						var rel = (mx - padL) / plotW;
						hoverIdx = utils.getChartIndexAtRel(rel, pts.length, cfg.historyLen, info.hasAnim, info.phase);
					} else if (scrubTargetTs != null) {
						var bestIdx = -1;
						var bestDiff = Infinity;
						for (var pi = 0; pi < pts.length; pi++) {
							var ptTs = pts[pi] && pts[pi].ts_ms;
							if (ptTs == null) continue;
							var d = Math.abs(ptTs - scrubTargetTs);
							if (d < bestDiff) {
								bestDiff = d;
								bestIdx = pi;
							}
						}
						hoverIdx = bestIdx >= 0 ? bestIdx : prevIdx;
					} else {
						hoverIdx = prevIdx;
					}
					scrubTargetTs = pts[hoverIdx] ? pts[hoverIdx].ts_ms : scrubTargetTs;
				} else if (pts.length < 2) {
					hoverIdx = null;
				}

				ctx.charts.drawConfigurableChart(canvas, allPts, cfg, hoverIdx, phase, null);
				if (hoverIdx != null && pts.length >= 2)
					updateHoverTipDom(hoverIdx, pts, cfg, info.hasAnim, info.phase);
				else
					hoverTip.style.display = 'none';
			}

			function updateLegend() {
				var cfg = getCfg();
				var pts = getDrawerChartPoints(ent);
				legendEl.innerHTML = '';
				buildDrawerChartLegendNodes(pts, cfg).forEach(function(el) { legendEl.appendChild(el); });
			}

			function clearScrub() {
				hoverIdx = null;
				lastClientX = null;
				scrubTargetTs = null;
				hoverTip.style.display = 'none';
				redrawChart();
			}

			function scrubAtClientX(clientX) {
				lastClientX = clientX;
				var phase = ctx.getChartAnimPhase ? ctx.getChartAnimPhase() : null;
				var cfg = getCfg();
				var allPts = getDrawerChartPoints(ent);
				var info = utils.getVisibleChartSlice(allPts, cfg, phase);
				var pts = info.pts;
				if (pts.length < 2) {
					hoverTip.style.display = 'none';
					return;
				}
				var rect = canvas.getBoundingClientRect();
				var mx = clientX - rect.left;
				var padL = getChartPadL();
				var plotW = Math.max(80, rect.width - padL - utils.CHART_PAD_R);
				var rel = (mx - padL) / plotW;
				if (rel < -0.02 || rel > 1.02) {
					clearScrub();
					return;
				}
				hoverIdx = utils.getChartIndexAtRel(rel, pts.length, cfg.historyLen, info.hasAnim, info.phase);
				scrubTargetTs = pts[hoverIdx] ? pts[hoverIdx].ts_ms : null;
				ctx.charts.drawConfigurableChart(canvas, allPts, cfg, hoverIdx, phase, null);
				updateHoverTipDom(hoverIdx, pts, cfg, info.hasAnim, info.phase);
			}

			var touchStartPos = null;
			canvas.addEventListener('mousemove', function(ev) { scrubAtClientX(ev.clientX); });
			canvas.addEventListener('mouseleave', clearScrub);
			canvas.addEventListener('touchstart', function(ev) {
				if (ev.touches && ev.touches[0]) {
					touchStartPos = { x: ev.touches[0].clientX, y: ev.touches[0].clientY };
					scrubAtClientX(ev.touches[0].clientX);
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
				scrubAtClientX(t.clientX);
			}, { passive: false });
			canvas.addEventListener('touchend', clearScrub);
			canvas.addEventListener('touchcancel', clearScrub);

			canvas._smRedrawDrawerChart = redrawChart;
			if (ctx.charts && ctx.charts.observeCanvasResize) {
				ctx.charts.observeCanvasResize(canvas, function() { redrawChart(); });
			}
			refs.chartCanvas = canvas;
			refs.updateChartLegend = updateLegend;

			var modeBtns = null;
			if (isClient) {
				var modes = [
					{ id: 'traffic', lbl: 'трафик' },
					{ id: 'mirror', lbl: 'зеркально' },
					{ id: 'flows', lbl: 'потоки' }
				];
				var btnMap = {};
				modeBtns = E('div', { 'style': 'display:flex;gap:4px;flex-wrap:wrap;' }, modes.map(function(m) {
					var active = (ctx.state.drawerChartMode || 'traffic') === m.id;
					var b = E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'style': 'padding:2px 8px;font-size:var(--obs-text-2xs);',
						'aria-pressed': active ? 'true' : 'false',
						'click': function() {
							ctx.state.drawerChartMode = m.id;
							modes.forEach(function(mm) {
								if (btnMap[mm.id])
									btnMap[mm.id].setAttribute('aria-pressed', mm.id === m.id ? 'true' : 'false');
							});
							hoverIdx = null;
							hoverTip.style.display = 'none';
							updateLegend();
							redrawChart();
						}
					}, m.lbl);
					btnMap[m.id] = b;
					return b;
				}));
			}

			updateLegend();

			return E('div', { 'class': 'obs-sect' }, [
				E('div', { 'style': 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;flex-wrap:wrap;' }, utils.notNull([
					E('span', { 'class': 'obs-label', 'style': 'margin-bottom:0;' }, isClient ? 'Трафик устройства · live' : 'Трафик домена · live'),
					modeBtns
				])),
				E('div', { 'class': 'obs-chart-wrap', 'style': 'height:150px;background:var(--obs-bg0);border:1px solid var(--obs-line);border-radius:6px;padding:4px;' }, [canvas, hoverTip]),
				legendEl
			]);
		}

		function buildActivityTimeline24h(cObj, cFlows, ip) {
			var histMap = ctx.state.clientHistory || {};
			var hist = histMap[ip] || [];
			var nowMs = Date.now();
			var slotMs = 30 * 60 * 1000;
			var totalSlots = 48;
			var startMs = nowMs - totalSlots * slotMs;

			var slots = new Array(totalSlots);
			for (var i = 0; i < totalSlots; i++) slots[i] = 'offline';

			// Mark slots covered by active conntrack flow age
			var maxAgeSec = 0;
			(cFlows || []).forEach(function(fl) {
				var a = Number(fl && (fl.age != null ? fl.age : fl.duration)) || 0;
				if (a > maxAgeSec) maxAgeSec = a;
			});
			if (maxAgeSec > 0) {
				var activeBack = Math.min(totalSlots, Math.max(1, Math.ceil(maxAgeSec / 1800)));
				for (var j = totalSlots - activeBack; j < totalSlots; j++) {
					if (j >= 0) slots[j] = 'online';
				}
			}

			// Bucket real clientHistory points by 30-min intervals
			var bucketState = {};
			for (var k = 0; k < hist.length; k++) {
				var pt = hist[k];
				if (!pt) continue;
				var ts = Number(pt.ts_ms) || nowMs;
				var idx = Math.floor((ts - startMs) / slotMs);
				if (idx < 0) continue;
				if (idx >= totalSlots) idx = totalSlots - 1;
				var ptActive = ((Number(pt.rx) || 0) + (Number(pt.tx) || 0) > 0) || ((Number(pt.conntrack_count) || 0) > 0);
				if (ptActive) bucketState[idx] = 'online';
				else if (!bucketState[idx]) bucketState[idx] = 'idle';
			}
			Object.keys(bucketState).forEach(function(kIdx) {
				slots[Number(kIdx)] = bucketState[kIdx];
			});

			// Live current slot (slot 47) derived from current conns / rx_bps / tx_bps
			var liveSpd = (Number(cObj.rx_bps) || 0) + (Number(cObj.tx_bps) || 0);
			var liveConns = Number(cObj.active_conns != null ? cObj.active_conns : (cObj.conn_count || 0)) || (cFlows ? cFlows.length : 0);
			if (cObj.online === false) {
				slots[totalSlots - 1] = 'offline';
			} else if (liveSpd > 0 || liveConns > 0) {
				slots[totalSlots - 1] = 'online';
			} else if (cObj.online === true || cObj.arp_verified || cObj.fdb_verified || cObj.is_wifi || cObj.wifi) {
				if (slots[totalSlots - 1] === 'offline')
					slots[totalSlots - 1] = 'idle';
			}

			var segColor = {
				online: 'var(--obs-mint)',
				idle: 'var(--obs-amber)',
				offline: 'var(--obs-bg3)'
			};
			var segTitle = {
				online: 'online',
				idle: 'idle',
				offline: 'offline'
			};

			return E('div', { 'class': 'obs-sect' }, [
				E('span', { 'class': 'obs-label' }, 'Активность · 24 часа'),
				E('div', { 'class': 'obs-tl' }, slots.map(function(st, si) {
					var hrsAgo = Math.round(((totalSlots - 1 - si) * 0.5) * 10) / 10;
					var lbl = (si === totalSlots - 1 ? 'сейчас' : ('-' + hrsAgo + 'ч')) + ': ' + segTitle[st];
					return E('i', {
						'style': 'background:' + segColor[st] + (st === 'offline' ? ';border:1px solid var(--obs-line2);' : ';'),
						'title': lbl
					});
				})),
				E('div', { 'class': 'obs-tl-scale' }, [
					E('span', {}, '24ч назад'),
					E('span', {}, '12ч'),
					E('span', {}, 'сейчас')
				]),
				E('div', { 'class': 'obs-tl-legend' }, [
					E('span', {}, [E('i', { 'style': 'background:var(--obs-mint);' }), 'online']),
					E('span', {}, [E('i', { 'style': 'background:var(--obs-amber);' }), 'idle']),
					E('span', {}, [E('i', { 'style': 'background:var(--obs-bg3);border:1px solid var(--obs-line2);' }), 'offline'])
				])
			]);
		}

		function buildWifiRssiSparkline(cObj, ip) {
			var sig = null;
			if (cObj && cObj.wifi && cObj.wifi.signal != null && isFinite(Number(cObj.wifi.signal)))
				sig = Number(cObj.wifi.signal);
			else if (cObj && cObj.signal != null && isFinite(Number(cObj.signal)))
				sig = Number(cObj.signal);
			else if (cObj && cObj.rssi != null && isFinite(Number(cObj.rssi)))
				sig = Number(cObj.rssi);
			if (sig === null) return null;

			var hist = (ctx.state.clientHistory && ctx.state.clientHistory[ip]) || [];
			var sigPts = [];
			for (var i = 0; i < hist.length; i++) {
				var pt = hist[i];
				var v = pt && (pt.signal != null ? pt.signal : pt.rssi);
				if (v != null && isFinite(Number(v)))
					sigPts.push(Number(v));
			}
			if (sigPts.length < 2) {
				sigPts = [sig, sig];
			}

			function rssiToY(dbm) {
				// Map [-95 .. -30] dBm onto [40 .. 4]
				var clamped = Math.max(-95, Math.min(-30, dbm));
				return 4 + ((-30 - clamped) / 65) * 36;
			}

			var ptsAttr = sigPts.map(function(v, idx) {
				var x = (sigPts.length === 1) ? 0 : (idx * 380 / (sigPts.length - 1));
				return x.toFixed(1) + ',' + rssiToY(v).toFixed(1);
			}).join(' ');
			var threshY = rssiToY(-75).toFixed(1);

			return E('div', { 'class': 'obs-sect' }, [
				E('span', { 'class': 'obs-label' }, 'RSSI · 24ч, dBm'),
				svgEl('svg', { 'viewBox': '0 0 380 44', 'style': 'width:100%;height:44px;display:block;' }, [
					svgEl('line', {
						'x1': '0', 'y1': threshY, 'x2': '380', 'y2': threshY,
						'style': 'stroke:var(--obs-amber);stroke-opacity:0.45;', 'stroke-width': '1', 'stroke-dasharray': '3 4'
					}),
					svgEl('polyline', {
						'points': ptsAttr, 'fill': 'none', 'style': 'stroke:var(--obs-cyan);', 'stroke-width': '1.4'
					})
				]),
				E('div', { 'class': 'obs-tl-scale' }, [
					E('span', {}, 'сейчас ' + sig + ' dBm'),
					E('span', {}, 'порог −75 dBm')
				])
			]);
		}

		function buildTopDomainsSection(cFlows, cDns) {
			var domMap = {};
			var dnsTotal = 0;
			var dnsBlocked = 0;

			(cDns || []).forEach(function(q) {
				if (!q || !q.domain) return;
				var d = String(q.domain);
				var k = d.toLowerCase();
				if (!domMap[k]) domMap[k] = { domain: d, count: 0, bytes: 0, blocked: false };
				domMap[k].count += 1;
				dnsTotal += 1;
				var st = String(q.status || '').toUpperCase();
				if (st === 'BLOCKED' || st === 'NXDOMAIN_BLOCKED') {
					domMap[k].blocked = true;
					dnsBlocked += 1;
				}
			});

			(cFlows || []).forEach(function(fl) {
				if (!fl || !fl.domain) return;
				var d = String(fl.domain);
				var k = d.toLowerCase();
				if (!domMap[k]) domMap[k] = { domain: d, count: 0, bytes: 0, blocked: false };
				domMap[k].count += 1;
				domMap[k].bytes += (Number(fl.rx_bytes) || 0) + (Number(fl.tx_bytes) || 0);
				if (fl.blocked) domMap[k].blocked = true;
			});

			var list = Object.keys(domMap).map(function(k) { return domMap[k]; }).sort(function(a, b) {
				return (b.count - a.count) || (b.bytes - a.bytes);
			}).slice(0, 8);

			var blkPct = dnsTotal > 0 ? (' · заблокировано ' + ((dnsBlocked / dnsTotal) * 100).toFixed(1) + '%') : '';

			return E('div', { 'class': 'obs-sect' }, [
				E('span', { 'class': 'obs-label' }, 'Топ доменов · 24ч' + blkPct),
				list.length ? E('div', {}, list.map(function(item) {
					var metaTxt = item.count + (item.bytes > 0 ? (' · ' + utils.fmtBytes(item.bytes)) : '') + (item.blocked ? ' · блок' : '');
					return E('div', { 'class': 'obs-dom-row' }, [
						E('b', {
							'class': item.blocked ? 'nb' : '',
							'style': 'cursor:pointer;',
							'title': 'Открыть инспектор домена',
							'click': function() { openEntityDrawer('domain', item.domain, item.domain, {}); }
						}, item.domain),
						E('span', {}, metaTxt)
					]);
				})) : E('div', { 'style': 'font-size:var(--obs-text-sm);color:var(--obs-text3);' }, 'Нет зафиксированных доменов в текущем срезе')
			]);
		}

		function buildClientFlowsNodes(cFlows) {
			if (!cFlows.length)
				return E('div', { 'style': 'font-size:var(--obs-text-sm);color:var(--obs-text3);' }, 'Нет активных потоков conntrack');
			return E('div', {}, cFlows.slice(0, 14).map(function(fl) {
				var am = utils.getConnAttrMeta(fl);
				var spd = (Number(fl.rx_bps) || 0) + (Number(fl.tx_bps) || 0);
				var dstNode = fl.domain
					? E('b', {
						'style': 'cursor:pointer;color:var(--obs-cyan);font-weight:500;',
						'click': function() { openEntityDrawer('domain', fl.domain, fl.domain, { conn: fl }); }
					}, utils.middleTruncate(fl.domain, 26))
					: E('b', {}, (fl.remote_ip || fl.dst || '—') + ':' + (fl.remote_port || fl.dport || ''));
				return E('div', { 'class': 'obs-dom-row', 'style': 'align-items:center;' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:6px;min-width:0;overflow:hidden;' }, utils.notNull([
						E('span', { 'class': 'obs-pill ' + (am.quality === 'clash_api' ? 'ok' : (am.quality === 'estimate' ? 'warn' : 'dim')), 'title': am.title }, am.label),
						dstNode,
						fl.egress_dev ? E('span', { 'class': 'obs-pill dim' }, fl.egress_dev) : null,
						fl.clash_node ? E('span', { 'class': 'obs-pill ok' }, fl.clash_node) : null
					])),
					E('span', { 'class': 'obs-mono', 'style': 'flex-shrink:0;color:var(--obs-text);' }, utils.fmtBitsSpeed(spd))
				]);
			}));
		}

		function fmtDnsTime(q) {
			if (!q) return '--:--:--';
			if (q.time_str) return q.time_str;
			if (q.time) return q.time;
			var ts = Number(q.ts);
			if (isFinite(ts) && ts > 0) {
				var d = new Date(ts * 1000);
				var pad = function(n) { return n < 10 ? ('0' + n) : String(n); };
				return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
			}
			return '--:--:--';
		}

		function dnsStatusToRcodeCls(status) {
			var s = String(status || '').toLowerCase();
			if (s === 'blocked') return 'blocked';
			if (s === 'nxdomain') return 'nxdomain';
			if (s === 'servfail' || s === 'refused' || s === 'timeout') return 'servfail';
			if (s === 'cached') return 'cached';
			return 'noerror';
		}

		function buildClientDnsNodes(cDns) {
			if (!cDns.length)
				return E('div', { 'style': 'font-size:var(--obs-text-sm);color:var(--obs-text3);' }, 'Нет недавних DNS-запросов');
			return E('div', {}, cDns.slice(0, 10).map(function(q) {
				var st = q.status || 'NOERROR';
				var isBlk = String(st).toUpperCase() === 'BLOCKED';
				return E('div', { 'class': 'obs-dom-row', 'style': 'align-items:center;' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:6px;min-width:0;overflow:hidden;' }, [
						E('span', { 'style': 'color:var(--obs-text3);font-size:var(--obs-text-2xs);flex:none;' }, fmtDnsTime(q)),
						E('span', { 'class': 'obs-rcode ' + dnsStatusToRcodeCls(st) }, st),
						E('b', {
							'class': isBlk ? 'nb' : '',
							'style': 'cursor:pointer;',
							'click': function() { if (q.domain) openEntityDrawer('domain', q.domain, q.domain, { dns: q }); }
						}, q.domain || '—')
					]),
					E('span', { 'style': 'color:var(--obs-text3);flex:none;' }, q.qtype || 'A')
				]);
			}));
		}

		function buildClientRulesNodes(cRules) {
			if (!cRules.length) {
				return E('div', { 'style': 'font-size:var(--obs-text-sm);color:var(--obs-text3);' },
					ctx.state.limitsData ? 'Совпадающих правил QoS нет' : 'Загрузка правил QoS...');
			}
			return E('div', {}, cRules.map(function(r) {
				var rSt = !r.enabled ? 'выкл' : (r.active_now ? 'активно' : 'ожидание');
				var rCls = !r.enabled ? 'dim' : (r.active_now ? 'ok' : 'warn');
				return E('div', { 'class': 'obs-dom-row', 'style': 'align-items:center;' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:6px;min-width:0;' }, [
						E('b', {}, r.name || r.id),
						E('span', { 'class': 'obs-pill ' + rCls }, rSt)
					]),
					E('span', { 'class': 'obs-mono', 'style': 'flex:none;color:var(--obs-text3);' },
						(Number(r.hits_pkts) || 0) + ' пак. · ' + utils.fmtBytes(r.hits_bytes || 0))
				]);
			}));
		}

		function buildDomainFlowsNodes(dFlows) {
			if (!dFlows.length)
				return E('div', { 'style': 'font-size:var(--obs-text-sm);color:var(--obs-text3);' }, 'Нет активных потоков');
			return E('div', {}, dFlows.slice(0, 12).map(function(fl) {
				var cName = fl.client_name || fl.client_ip || '—';
				var protoPort = String(fl.proto || 'tcp').toUpperCase() + ':' + (fl.remote_port || fl.dport || '');
				return E('div', { 'class': 'obs-dom-row', 'style': 'align-items:center;' }, [
					E('span', { 'style': 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' },
						cName + ' · ' + protoPort + (fl.egress_dev ? (' [' + fl.egress_dev + ']') : '')),
					E('b', { 'style': 'flex:none;' }, utils.fmtBitsSpeed((fl.rx_bps || 0) + (fl.tx_bps || 0)))
				]);
			}));
		}

		function collectClientEntityData(ent) {
			var snap = ctx.state.snapshot || {};
			var conns = snap.connections || [];
			var dnsQ = snap.dns_queries || [];
			var clients = snap.clients || [];
			var lim = ctx.state.limitsData || {};
			var rules = Array.isArray(lim.rules) ? lim.rules : [];

			var cIp = ent.key;
			var pl = ent.payload || {};
			var cObj = clients.filter(function(x) { return x && (x.ip === cIp || (pl.mac && x.mac === pl.mac)); })[0] || pl || {};
			var ip = cObj.ip || cIp || '—';
			var mac = cObj.mac || '—';
			var cFlows = conns.filter(function(c) {
				return c && (c.client_ip === ip || c.src === ip || c.local_ip === ip);
			}).sort(function(a, b) {
				return ((b.rx_bps || 0) + (b.tx_bps || 0)) - ((a.rx_bps || 0) + (a.tx_bps || 0));
			});
			var cDns = dnsQ.filter(function(q) { return q && q.client_ip === ip; });
			var cRules = rules.filter(function(r) {
				if (!r) return false;
				var t = String(r.target || '').toLowerCase();
				if (t === 'all' || t === String(ip).toLowerCase()) return true;
				if (mac && mac !== '—' && t === String(mac).toLowerCase()) return true;
				if (Array.isArray(r.resolved_ips) && r.resolved_ips.indexOf(ip) >= 0) return true;
				return false;
			});
			return { cObj: cObj, ip: ip, mac: mac, cFlows: cFlows, cDns: cDns, cRules: cRules };
		}

		function collectDomainEntityData(ent) {
			var snap = ctx.state.snapshot || {};
			var conns = snap.connections || [];
			var dnsQ = snap.dns_queries || [];
			var dom = String(ent.key || '');
			var dLow = dom.toLowerCase();
			var dFlows = conns.filter(function(c) {
				return c && c.domain && String(c.domain).toLowerCase() === dLow;
			}).sort(function(a, b) {
				return ((b.rx_bps || 0) + (b.tx_bps || 0)) - ((a.rx_bps || 0) + (a.tx_bps || 0));
			});
			var dQueries = dnsQ.filter(function(q) {
				return q && q.domain && String(q.domain).toLowerCase() === dLow;
			});

			var resolvedIpSet = {}, cnameSet = {}, clashRules = {}, clashNodes = {}, attrSet = {}, cliMap = {};
			dQueries.forEach(function(q) {
				(q.answers || []).forEach(function(a) { if (a) resolvedIpSet[a] = true; });
				(q.real_ips || []).forEach(function(a) { if (a) resolvedIpSet[a] = true; });
				(q.cname_chain || []).forEach(function(cn) { if (cn) cnameSet[cn] = true; });
				if (q.proxy_outbound) clashNodes[q.proxy_outbound] = true;
				if (q.client_ip) cliMap[q.client_ip] = q.client_name || q.client_ip;
			});
			dFlows.forEach(function(c) {
				if (c.remote_ip) resolvedIpSet[c.remote_ip] = true;
				if (c.real_ip) resolvedIpSet[c.real_ip] = true;
				if (c.fake_ip) resolvedIpSet[c.fake_ip + ' (FakeIP)'] = true;
				if (c.dns_cname || c.cname) cnameSet[c.dns_cname || c.cname] = true;
				if (c.clash_rule) clashRules[c.clash_rule] = true;
				if (c.clash_node || c.proxy_chain || c.proxy_name) clashNodes[c.clash_node || c.proxy_chain || c.proxy_name] = true;
				attrSet[utils.getConnAttrMeta(c).label] = true;
				if (c.client_ip) cliMap[c.client_ip] = c.client_name || c.client_ip;
			});
			return {
				dom: dom,
				dLow: dLow,
				dFlows: dFlows,
				dQueries: dQueries,
				resolvedIpSet: resolvedIpSet,
				cnameSet: cnameSet,
				clashRules: clashRules,
				clashNodes: clashNodes,
				attrSet: attrSet,
				cliMap: cliMap
			};
		}

		function resolveClientStatusMeta(cObj, cFlows, cRules) {
			var blockedRule = (cRules || []).some(function(r) {
				return r && r.enabled && r.rule_type === 'block_internet';
			});
			if (blockedRule || cObj.blocked || cObj.status === 'blocked')
				return { cls: 'crit', label: 'blocked', blocked: true };
			if (cObj.online === false)
				return { cls: 'dim', label: 'away', blocked: false };
			var spd = (Number(cObj.rx_bps) || 0) + (Number(cObj.tx_bps) || 0);
			var conns = Number(cObj.active_conns != null ? cObj.active_conns : (cObj.conn_count || 0)) || (cFlows ? cFlows.length : 0);
			if (spd > 0 || conns > 0)
				return { cls: 'ok', label: 'online', blocked: false };
			if (cObj.online === true || cObj.arp_verified || cObj.fdb_verified || cObj.is_wifi || cObj.wifi)
				return { cls: 'warn', label: 'idle', blocked: false };
			return { cls: 'dim', label: 'away', blocked: false };
		}

		function resolveClientLimitText(cRules, isBlocked) {
			var spdRule = (cRules || []).filter(function(r) {
				return r && r.enabled && r.rule_type === 'speed';
			})[0];
			if (spdRule) {
				var dl = Number(spdRule.dl_kbps) || 0;
				var ul = Number(spdRule.ul_kbps) || 0;
				var fmtK = function(k) {
					if (k <= 0) return '∞';
					return k >= 1000 ? (Math.round((k / 1000) * 10) / 10 + ' Мбит/с') : (k + ' кбит/с');
				};
				if (dl > 0 && ul > 0 && dl !== ul)
					return '↓ ' + fmtK(dl) + ' / ↑ ' + fmtK(ul);
				return fmtK(dl || ul);
			}
			if (isBlocked) return 'Заблокирован';
			return '—';
		}

		function resolveClientSpeedSelectVal(cRules) {
			var spdRule = (cRules || []).filter(function(r) {
				return r && r.enabled && r.rule_type === 'speed';
			})[0];
			if (!spdRule) return '0';
			var mbps = Math.round((Number(spdRule.dl_kbps) || Number(spdRule.ul_kbps) || 0) / 1000);
			if (mbps === 5 || mbps === 20 || mbps === 50) return String(mbps);
			if (mbps > 0) return 'custom';
			return '0';
		}

		function refreshDrawerTrubaConfig() {
			truba_api.getConfig().then(function(cfg) {
				if (cfg && typeof cfg === 'object' && cfg.ok !== false) {
					ctx.state.trubaConfig = cfg;
					ctx.state.trubaConfigSeq = (Number(ctx.state.trubaConfigSeq) || 0) + 1;
					if (ctx.state.drawerEntity)
						renderEntityDrawer();
				}
			}).catch(function() {});
		}

		function ensureDrawerTrubaLoaded() {
			truba_api.detectAvailable(false).then(function(avail) {
				ctx.state.trubaAvailable = !!avail;
				if (!avail) return;
				if (!ctx.state.trubaConfig && !ctx.state.trubaConfigLoading) {
					ctx.state.trubaConfigLoading = true;
					truba_api.getConfig().then(function(cfg) {
						ctx.state.trubaConfigLoading = false;
						if (cfg && typeof cfg === 'object' && cfg.ok !== false) {
							ctx.state.trubaConfig = cfg;
							ctx.state.trubaConfigSeq = (Number(ctx.state.trubaConfigSeq) || 0) + 1;
							if (ctx.state.drawerEntity)
								renderEntityDrawer();
						}
					}).catch(function() {
						ctx.state.trubaConfigLoading = false;
					});
				}
			}).catch(function() {});
		}

		function buildDrawerClientTrubaSection(ip, mac, hostTitle) {
			if (!truba_api.isAvailableCached() || !ctx.state.trubaConfig) return null;
			var cfg = ctx.state.trubaConfig;
			var sections = Array.isArray(cfg.sections) ? cfg.sections : [];
			var policies = Array.isArray(cfg.client_policies) ? cfg.client_policies : [];
			var cip = (ip && ip !== '—') ? String(ip).trim().toLowerCase() : '';
			var cmac = (mac && mac !== '—') ? String(mac).trim().toLowerCase() : '';
			var matchedPol = null;
			for (var i = 0; i < policies.length; i++) {
				var p = policies[i];
				if (!p || !p.target) continue;
				var t = String(p.target).trim().toLowerCase();
				if ((cip && t === cip) || (cmac && t === cmac)) {
					matchedPol = p;
					break;
				}
			}

			var curVal = 'default';
			var curLabel = 'По секциям (default)';
			if (matchedPol && matchedPol.mode && matchedPol.mode !== 'default') {
				if (matchedPol.mode === 'section' && matchedPol.section_id) {
					curVal = 'section:' + matchedPol.section_id;
					var secName = matchedPol.section_id;
					sections.forEach(function(s) {
						if ((s.id || s['.name']) === matchedPol.section_id)
							secName = s.name || secName;
					});
					curLabel = 'Весь трафик → ' + secName;
				} else if (matchedPol.mode === 'direct') {
					curVal = 'direct';
					curLabel = 'Напрямую (Direct)';
				} else if (matchedPol.mode === 'block') {
					curVal = 'block';
					curLabel = 'Блокировать';
				}
			}

			var opts = [
				E('option', { 'value': 'default', 'selected': curVal === 'default' ? 'selected' : null }, 'По секциям (default)')
			];
			sections.forEach(function(s) {
				var sid = s.id || s['.name'];
				if (!sid) return;
				var val = 'section:' + sid;
				opts.push(E('option', {
					'value': val,
					'selected': curVal === val ? 'selected' : null
				}, 'Весь трафик → ' + (s.name || sid)));
			});
			opts.push(E('option', { 'value': 'direct', 'selected': curVal === 'direct' ? 'selected' : null }, 'Напрямую (Direct)'));
			opts.push(E('option', { 'value': 'block', 'selected': curVal === 'block' ? 'selected' : null }, 'Блокировать'));

			var sel = E('select', {
				'class': 'obs-inp',
				'style': 'font-size:var(--obs-text-xs);max-width:220px;',
				'aria-label': 'Политика прокси truba-proxy'
			}, opts);

			sel.addEventListener('change', function() {
				var v = sel.value || 'default';
				var targetKey = (ip && ip !== '—') ? ip : mac;
				if (!targetKey || targetKey === '—') return;
				var existingId = matchedPol && (matchedPol.id || matchedPol['.name']);
				if (v === 'default') {
					if (!existingId) return;
					truba_api.deleteClientPolicy(existingId).then(function() {
						ui.addNotification(null, E('p', 'Политика прокси для ' + (hostTitle || targetKey) + ' сброшена («По секциям»)'), 'info');
						refreshDrawerTrubaConfig();
					});
					return;
				}
				var mode = v;
				var secId = '';
				if (v.indexOf('section:') === 0) {
					mode = 'section';
					secId = v.slice(8);
				}
				truba_api.saveClientPolicy({
					id: existingId || undefined,
					target: targetKey,
					mode: mode,
					section_id: secId,
					comment: hostTitle || targetKey
				}).then(function(res) {
					if (res && res.ok === false) {
						ui.addNotification(null, E('p', 'Ошибка сохранения политики прокси: ' + (res.error || '')), 'danger');
						return;
					}
					ui.addNotification(null, E('p', 'Политика прокси для ' + (hostTitle || targetKey) + ' обновлена'), 'info');
					refreshDrawerTrubaConfig();
				}).catch(function(err) {
					ui.addNotification(null, E('p', 'Ошибка saveClientPolicy: ' + (err ? err.message : '')), 'danger');
				});
			});

			return { curLabel: curLabel, selectEl: sel };
		}

		function buildEntityDrawerDom(ent, outRefs) {
			var snap = ctx.state.snapshot || {};
			var conns = snap.connections || [];

			var refs = outRefs || {};
			refs.entitySig = ent.type + ':' + String(ent.key || '');

			var headLabel = ent.type === 'client' ? 'Карточка клиента'
				: (ent.type === 'domain' ? 'Домен / L7' : 'Сервис');

			var bodySecs = [];

			if (ent.type === 'client') {
				var cd = collectClientEntityData(ent);
				var cObj = cd.cObj;
				var ip = cd.ip;
				var mac = cd.mac;
				var cFlows = cd.cFlows;
				var cDns = cd.cDns;
				var cRules = cd.cRules;

				var stMeta = resolveClientStatusMeta(cObj, cFlows, cRules);
				var vendor = cObj.vendor || ((utils.lookupMacVendor && mac && mac !== '—') ? utils.lookupMacVendor(mac) : '') || '';
				var macVendorStr = (mac && mac !== '—')
					? (mac + (vendor ? (' · ' + vendor) : ''))
					: (vendor || '—');

				var ifaceStr;
				if (cObj.is_wifi && cObj.wifi) {
					ifaceStr = [
						cObj.port || cObj.dev || 'Wi-Fi',
						cObj.wifi.ssid,
						utils.localizeBand ? utils.localizeBand(cObj.wifi.band) : cObj.wifi.band
					].filter(Boolean).join(' · ') || 'Wi-Fi';
				} else if (cObj.conn_type === 'vpn' || (cObj.wg_client_badge && cObj.wg_client_badge.dev)) {
					ifaceStr = 'VPN · ' + ((cObj.wg_client_badge && cObj.wg_client_badge.dev) || cObj.port || cObj.dev || 'wg');
				} else {
					ifaceStr = [cObj.master, cObj.port || cObj.dev].filter(Boolean).join(' / ') || '—';
				}

				var limitSelVal = resolveClientSpeedSelectVal(cRules);
				var limitSel = E('select', {
					'class': 'obs-inp',
					'id': 'obs-cd-limit',
					'aria-label': 'Лимит скорости',
					'change': function(ev) {
						var v = ev.target.value;
						if (v === 'custom') {
							closeEntityDrawer();
							if (ctx.prefillClientLimit) ctx.prefillClientLimit(cObj, 'speed');
							return;
						}
						var mbps = Number(v) || 0;
						if (typeof ctx.quickApplyClientLimit === 'function') {
							ctx.quickApplyClientLimit(cObj, mbps);
						} else {
							closeEntityDrawer();
							if (ctx.prefillClientLimit) ctx.prefillClientLimit(cObj, 'speed');
						}
					}
				}, [
					E('option', { 'value': '0' }, 'без лимита'),
					E('option', { 'value': '5' }, 'лимит 5 Мбит/с'),
					E('option', { 'value': '20' }, 'лимит 20 Мбит/с'),
					E('option', { 'value': '50' }, 'лимит 50 Мбит/с'),
					E('option', { 'value': 'custom' }, 'другой лимит…')
				]);
				limitSel.value = limitSelVal;

				var statusPillEl = E('span', { 'class': 'obs-pill ' + stMeta.cls }, stMeta.label);
				refs.statusPillEl = statusPillEl;

				bodySecs.push(E('div', { 'class': 'obs-sect obs-drawer-actions' }, [
					statusPillEl,
					E('button', {
						'type': 'button',
						'class': 'obs-btn' + (stMeta.blocked ? '' : ' ghost'),
						'id': 'obs-cd-block',
						'click': function() {
							closeEntityDrawer();
							if (ctx.prefillClientLimit)
								ctx.prefillClientLimit(cObj, 'block_internet');
						}
					}, stMeta.blocked ? 'Разблокировать' : 'Заблокировать'),
					limitSel,
					E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'id': 'obs-cd-map',
						'click': function() {
							ctx.state.selectedNodeId = 'cli:' + ip;
							ctx.state.topoMode = 'map';
							closeEntityDrawer();
							if (ctx.switchTab) ctx.switchTab('topology');
						}
					}, 'на карте'),
					E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'id': 'obs-cd-flows',
						'click': function() {
							ctx.state.filterClientIp = ip;
							if (ctx.updateContextBar) ctx.updateContextBar();
							closeEntityDrawer();
							if (ctx.switchTab) ctx.switchTab('connections');
						}
					}, 'потоки')
				]));

				var liveRxEl = E('span', { 'style': 'color:var(--obs-cyan);' }, '▼ ' + utils.fmtBitsSpeed(cObj.rx_bps));
				var liveTxEl = E('span', { 'style': 'color:var(--obs-mint);' }, '▲ ' + utils.fmtBitsSpeed(cObj.tx_bps));
				var sessRxEl = E('span', { 'style': 'color:var(--obs-cyan);' }, '▼ ' + utils.fmtBytes(cObj.rx_bytes));
				var sessTxEl = E('span', { 'style': 'color:var(--obs-mint);' }, '▲ ' + utils.fmtBytes(cObj.tx_bytes));
				var limitValEl = E('span', { 'class': 'v', 'id': 'obs-cd-limit-v' }, resolveClientLimitText(cRules, stMeta.blocked));
				refs.liveRxEl = liveRxEl;
				refs.liveTxEl = liveTxEl;
				refs.sessRxEl = sessRxEl;
				refs.sessTxEl = sessTxEl;
				refs.limitValEl = limitValEl;

				var cq = utils.getClientAttrQualityMeta(cObj, ctx.state.snapshot);
				var flagBadges = utils.notNull([
					E('span', { 'class': 'obs-pill ' + (cq.quality === 'clash_api' ? 'ok' : (cq.quality === 'estimate' ? 'warn' : 'dim')), 'title': cq.title }, cq.label),
					(cObj.has_offload_flows || (cObj.offload_conns || 0) > 0) ? E('span', { 'class': 'obs-pill warn', 'title': 'Часть потоков клиента ускорена через Flow Offloading' }, 'OFFLOAD') : null,
					(cObj.ext_dns53_conns || 0) > 0 ? E('span', { 'class': 'obs-pill warn' }, 'DNS :53 (' + cObj.ext_dns53_conns + ')') : null,
					cObj.doh_suspect ? E('span', { 'class': 'obs-pill crit' }, 'DoH/DoT') : null
				]);

				var trubaClientCtrl = buildDrawerClientTrubaSection(ip, mac, ent.title || ip);

				bodySecs.push(E('div', { 'class': 'obs-sect' }, utils.notNull([
					E('div', { 'class': 'obs-kv' }, [E('span', { 'class': 'k' }, 'ip'), E('span', { 'class': 'v' }, ip)]),
					E('div', { 'class': 'obs-kv' }, [E('span', { 'class': 'k' }, 'mac / вендор'), E('span', { 'class': 'v' }, macVendorStr)]),
					E('div', { 'class': 'obs-kv' }, [E('span', { 'class': 'k' }, 'интерфейс / ssid'), E('span', { 'class': 'v' }, ifaceStr)]),
					E('div', { 'class': 'obs-kv' }, [E('span', { 'class': 'k' }, 'rx / tx сейчас'), E('span', { 'class': 'v' }, [liveRxEl, ' / ', liveTxEl])]),
					E('div', { 'class': 'obs-kv' }, [E('span', { 'class': 'k' }, 'трафик всего'), E('span', { 'class': 'v' }, [sessRxEl, ' / ', sessTxEl])]),
					E('div', { 'class': 'obs-kv' }, [E('span', { 'class': 'k' }, 'лимит'), limitValEl]),
					trubaClientCtrl ? E('div', { 'class': 'obs-kv', 'style': 'align-items:center;' }, [
						E('span', { 'class': 'k' }, 'политика прокси'),
						E('span', { 'class': 'v' }, [trubaClientCtrl.selectEl])
					]) : null,
					E('div', { 'style': 'display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;' }, flagBadges)
				])));

				var tlWrap = E('div', {}, [buildActivityTimeline24h(cObj, cFlows, ip)]);
				refs.tlWrap = tlWrap;
				bodySecs.push(tlWrap);

				var rssiNode = buildWifiRssiSparkline(cObj, ip);
				if (rssiNode) bodySecs.push(rssiNode);

				bodySecs.push(createDrawerLiveChartSection(ent, refs));

				var topDomWrap = E('div', {}, [buildTopDomainsSection(cFlows, cDns)]);
				refs.topDomWrap = topDomWrap;
				bodySecs.push(topDomWrap);

				var flowsCountBadge = E('span', { 'class': 'obs-pill dim' }, String(cFlows.length));
				var flowsBodyWrap = E('div', {}, [buildClientFlowsNodes(cFlows)]);
				refs.flowsCountBadge = flowsCountBadge;
				refs.flowsBodyWrap = flowsBodyWrap;
				bodySecs.push(E('div', { 'class': 'obs-sect' }, [
					E('div', { 'style': 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:9px;' }, [
						E('span', { 'class': 'obs-label', 'style': 'margin-bottom:0;' }, 'Активные потоки conntrack'),
						flowsCountBadge
					]),
					flowsBodyWrap
				]));

				var dnsCountBadge = E('span', { 'class': 'obs-pill dim' }, String(cDns.length));
				var dnsBodyWrap = E('div', {}, [buildClientDnsNodes(cDns)]);
				refs.dnsCountBadge = dnsCountBadge;
				refs.dnsBodyWrap = dnsBodyWrap;
				bodySecs.push(E('div', { 'class': 'obs-sect' }, [
					E('div', { 'style': 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:9px;' }, [
						E('span', { 'class': 'obs-label', 'style': 'margin-bottom:0;' }, 'Недавние DNS-запросы'),
						dnsCountBadge
					]),
					dnsBodyWrap
				]));

				var rulesCountBadge = E('span', { 'class': 'obs-pill ' + (cRules.length ? 'warn' : 'dim') }, String(cRules.length));
				var rulesBodyWrap = E('div', {}, [buildClientRulesNodes(cRules)]);
				refs.rulesCountBadge = rulesCountBadge;
				refs.rulesBodyWrap = rulesBodyWrap;
				bodySecs.push(E('div', { 'class': 'obs-sect' }, [
					E('div', { 'style': 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:9px;' }, [
						E('span', { 'class': 'obs-label', 'style': 'margin-bottom:0;' }, 'Правила QoS для клиента'),
						rulesCountBadge
					]),
					rulesBodyWrap
				]));
			} else if (ent.type === 'domain') {
				var dd = collectDomainEntityData(ent);
				var dom = dd.dom;
				var dFlows = dd.dFlows;
				var isBlockedDom = (dd.dQueries || []).some(function(q) { return q && String(q.status || '').toUpperCase() === 'BLOCKED'; });

				bodySecs.push(E('div', { 'class': 'obs-sect obs-drawer-actions' }, [
					E('span', { 'class': 'obs-pill ' + (isBlockedDom ? 'crit' : (dFlows.length ? 'ok' : 'dim')) }, isBlockedDom ? 'blocked' : (dFlows.length ? 'active' : 'dns')),
					E('button', {
						'type': 'button',
						'class': 'obs-btn',
						'click': function() {
							ctx.state.filterDomain = dom;
							if (ctx.updateContextBar) ctx.updateContextBar();
							closeEntityDrawer();
							if (ctx.switchTab) ctx.switchTab('connections');
						}
					}, 'Фильтровать потоки'),
					E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'click': function() {
							ctx.state.filterDomain = dom;
							if (ctx.updateContextBar) ctx.updateContextBar();
							closeEntityDrawer();
							if (ctx.switchTab) ctx.switchTab('dns');
						}
					}, 'DNS-журнал'),
					E('button', {
						'type': 'button',
						'class': 'obs-btn danger',
						'click': function() {
							closeEntityDrawer();
							if (ctx.prefillBlockDomain) ctx.prefillBlockDomain(dom, 'all');
						}
					}, 'Заблокировать домен')
				]));

				bodySecs.push(E('div', { 'class': 'obs-sect' }, [
					E('span', { 'class': 'obs-label' }, 'DNS и L7 маршрутизация'),
					E('div', { 'class': 'obs-kv' }, [E('span', { 'class': 'k' }, 'домен'), E('span', { 'class': 'v' }, dom)]),
					E('div', { 'class': 'obs-kv' }, [E('span', { 'class': 'k' }, 'ip-адреса'), E('span', { 'class': 'v' }, Object.keys(dd.resolvedIpSet).slice(0, 6).join(', ') || '—')]),
					E('div', { 'class': 'obs-kv' }, [E('span', { 'class': 'k' }, 'cname цепочка'), E('span', { 'class': 'v' }, Object.keys(dd.cnameSet).join(' → ') || '—')]),
					E('div', { 'class': 'obs-kv' }, [E('span', { 'class': 'k' }, 'clash правило'), E('span', { 'class': 'v' }, Object.keys(dd.clashRules).join(', ') || '—')]),
					E('div', { 'class': 'obs-kv' }, [E('span', { 'class': 'k' }, 'прокси / узел'), E('span', { 'class': 'v' }, Object.keys(dd.clashNodes).join(', ') || 'Direct / WAN')]),
					E('div', { 'class': 'obs-kv' }, [E('span', { 'class': 'k' }, 'атрибуция'), E('span', { 'class': 'v' }, Object.keys(dd.attrSet).join(', ') || 'DNS')])
				]));

				bodySecs.push(createDrawerLiveChartSection(ent, refs));

				var reqClients = Object.keys(dd.cliMap);
				bodySecs.push(E('div', { 'class': 'obs-sect' }, [
					E('div', { 'style': 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:9px;' }, [
						E('span', { 'class': 'obs-label', 'style': 'margin-bottom:0;' }, 'Запрашивающие клиенты'),
						E('span', { 'class': 'obs-pill dim' }, String(reqClients.length))
					]),
					reqClients.length ? E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;' }, reqClients.map(function(cip) {
						return E('button', {
							'type': 'button',
							'class': 'obs-chip',
							'click': function() { openEntityDrawer('client', cip, dd.cliMap[cip], { ip: cip, hostname: dd.cliMap[cip] }); }
						}, dd.cliMap[cip] + (dd.cliMap[cip] !== cip ? (' (' + cip + ')') : ''));
					})) : E('div', { 'style': 'font-size:var(--obs-text-sm);color:var(--obs-text3);' }, 'Нет клиентов в текущем срезе')
				]));

				var domFlowsCountBadge = E('span', { 'class': 'obs-pill dim' }, String(dFlows.length));
				var domFlowsWrap = E('div', {}, [buildDomainFlowsNodes(dFlows)]);
				refs.domFlowsCountBadge = domFlowsCountBadge;
				refs.domFlowsWrap = domFlowsWrap;
				bodySecs.push(E('div', { 'class': 'obs-sect' }, [
					E('div', { 'style': 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:9px;' }, [
						E('span', { 'class': 'obs-label', 'style': 'margin-bottom:0;' }, 'Активные потоки'),
						domFlowsCountBadge
					]),
					domFlowsWrap
				]));
			} else {
				var svcKey = String(ent.key || '');
				var svcLow = svcKey.toLowerCase();
				var sFlows = conns.filter(function(c) {
					if (!c) return false;
					var sv = String(c.service || String(c.proto || 'ip').toUpperCase()).toLowerCase();
					return sv === svcLow;
				});
				var totRxBps = 0, totTxBps = 0, totRxBytes = 0, totTxBytes = 0;
				var portSet = {}, cliAgg = {}, domAgg = {};
				sFlows.forEach(function(c) {
					var rb = Number(c.rx_bps) || 0, tb = Number(c.tx_bps) || 0;
					totRxBps += rb;
					totTxBps += tb;
					totRxBytes += (Number(c.rx_bytes) || 0);
					totTxBytes += (Number(c.tx_bytes) || 0);
					var p = c.remote_port || c.dport;
					if (p != null && p !== '') portSet[String(c.proto || '').toUpperCase() + '/' + p] = true;
					var ck = c.client_ip || 'unknown';
					if (!cliAgg[ck]) cliAgg[ck] = { ip: ck, name: c.client_name || ck, bps: 0, count: 0 };
					cliAgg[ck].bps += rb + tb;
					cliAgg[ck].count += 1;
					if (c.domain) {
						if (!domAgg[c.domain]) domAgg[c.domain] = { domain: c.domain, bps: 0, count: 0 };
						domAgg[c.domain].bps += rb + tb;
						domAgg[c.domain].count += 1;
					}
				});
				var topClientsSvc = Object.keys(cliAgg).map(function(k) { return cliAgg[k]; })
					.sort(function(a, b) { return b.bps - a.bps || b.count - a.count; }).slice(0, 8);
				var topDomsSvc = Object.keys(domAgg).map(function(k) { return domAgg[k]; })
					.sort(function(a, b) { return b.bps - a.bps || b.count - a.count; }).slice(0, 8);

				bodySecs.push(E('div', { 'class': 'obs-sect obs-drawer-actions' }, [
					E('span', { 'class': 'obs-pill ' + (sFlows.length ? 'ok' : 'dim') }, sFlows.length ? 'active' : 'idle'),
					E('button', {
						'type': 'button',
						'class': 'obs-btn',
						'click': function() {
							ctx.state.filterService = svcKey;
							ctx.state.ssMode = 'conntrack';
							if (ctx.updateContextBar) ctx.updateContextBar();
							closeEntityDrawer();
							if (ctx.switchTab) ctx.switchTab('connections');
						}
					}, 'Фильтровать потоки')
				]));

				bodySecs.push(E('div', { 'class': 'obs-sect' }, [
					E('span', { 'class': 'obs-label' }, 'Сводка сервиса'),
					E('div', { 'class': 'obs-kv' }, [E('span', { 'class': 'k' }, 'сервис'), E('span', { 'class': 'v' }, svcKey)]),
					E('div', { 'class': 'obs-kv' }, [E('span', { 'class': 'k' }, 'порты / протоколы'), E('span', { 'class': 'v' }, Object.keys(portSet).slice(0, 10).join(', ') || '—')]),
					E('div', { 'class': 'obs-kv' }, [E('span', { 'class': 'k' }, 'активных потоков'), E('span', { 'class': 'v' }, String(sFlows.length))]),
					E('div', { 'class': 'obs-kv' }, [
						E('span', { 'class': 'k' }, 'rx / tx сейчас'),
						E('span', { 'class': 'v' }, [
							E('span', { 'style': 'color:var(--obs-cyan);' }, '▼ ' + utils.fmtBitsSpeed(totRxBps)),
							' / ',
							E('span', { 'style': 'color:var(--obs-mint);' }, '▲ ' + utils.fmtBitsSpeed(totTxBps))
						])
					]),
					E('div', { 'class': 'obs-kv' }, [
						E('span', { 'class': 'k' }, 'объём всего'),
						E('span', { 'class': 'v' }, [
							E('span', { 'style': 'color:var(--obs-cyan);' }, '▼ ' + utils.fmtBytes(totRxBytes)),
							' / ',
							E('span', { 'style': 'color:var(--obs-mint);' }, '▲ ' + utils.fmtBytes(totTxBytes))
						])
					])
				]));

				bodySecs.push(E('div', { 'class': 'obs-sect' }, [
					E('span', { 'class': 'obs-label' }, 'Топ клиенты сервиса'),
					topClientsSvc.length ? E('div', {}, topClientsSvc.map(function(cl) {
						return E('div', { 'class': 'obs-dom-row' }, [
							E('b', {
								'style': 'cursor:pointer;color:var(--obs-cyan);',
								'click': function() { openEntityDrawer('client', cl.ip, cl.name, { ip: cl.ip, hostname: cl.name }); }
							}, cl.name + ' (' + cl.count + ')'),
							E('span', {}, utils.fmtBitsSpeed(cl.bps))
						]);
					})) : E('div', { 'style': 'font-size:var(--obs-text-sm);color:var(--obs-text3);' }, 'Нет активных клиентов')
				]));

				if (topDomsSvc.length) {
					bodySecs.push(E('div', { 'class': 'obs-sect' }, [
						E('span', { 'class': 'obs-label' }, 'Топ домены сервиса'),
						E('div', {}, topDomsSvc.map(function(dm) {
							return E('div', { 'class': 'obs-dom-row' }, [
								E('b', {
									'style': 'cursor:pointer;color:var(--obs-cyan);',
									'click': function() { openEntityDrawer('domain', dm.domain, dm.domain, {}); }
								}, dm.domain),
								E('span', {}, utils.fmtBitsSpeed(dm.bps))
							]);
						}))
					]));
				}
			}

			var drawerEl = E('aside', {
				'class': 'obs-drawer',
				'id': 'obs-client-drawer',
				'role': 'dialog',
				'aria-modal': 'true',
				'aria-labelledby': 'obs-cd-title',
				'click': function(ev) { if (ev && ev.stopPropagation) ev.stopPropagation(); }
			}, [
				E('div', { 'class': 'obs-drawer-head' }, [
					E('div', { 'style': 'min-width:0;' }, [
						E('div', { 'class': 'obs-label' }, headLabel),
						E('h2', { 'class': 'mono obs-mono', 'id': 'obs-cd-title' }, ent.title || ent.key)
					]),
					E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'id': 'obs-cd-close',
						'title': 'Закрыть (Esc)',
						'aria-label': 'Закрыть',
						'click': closeEntityDrawer
					}, icons.svg('close', { class: 'obs-inline-icon' }))
				]),
				E('div', { 'id': 'sm-drawer-body', 'class': 'obs-drawer-body' }, bodySecs)
			]);

			var initialW = Math.max(360, Math.min(960, Math.round(Number(ctx.state && ctx.state.drawerWidth) || 480)));
			drawerEl.style.width = 'min(' + initialW + 'px, 100vw)';

			function applyDrawerWidth(px) {
				var nw = Math.max(360, Math.min(960, Math.round(px)));
				drawerEl.style.width = 'min(' + nw + 'px, 100vw)';
				return nw;
			}

			var resizerEl = E('div', {
				'class': 'obs-drawer-resizer',
				'role': 'separator',
				'aria-orientation': 'vertical',
				'aria-label': 'Ширина карточки',
				'title': 'Тяните, чтобы изменить ширину · двойной клик — сброс (480px)',
				'tabindex': '0'
			});

			var drawerDragging = false;
			function onDrawerDragMove(ev) {
				if (!drawerDragging) return;
				var cx = (ev.touches && ev.touches[0]) ? ev.touches[0].clientX : ev.clientX;
				if (cx == null) return;
				applyDrawerWidth(window.innerWidth - cx);
				if (ev.cancelable && ev.type === 'touchmove') ev.preventDefault();
			}
			function onDrawerDragEnd() {
				if (!drawerDragging) return;
				drawerDragging = false;
				resizerEl.classList.remove('is-resizing');
				document.removeEventListener('mousemove', onDrawerDragMove, true);
				document.removeEventListener('mouseup', onDrawerDragEnd, true);
				document.removeEventListener('touchmove', onDrawerDragMove, true);
				document.removeEventListener('touchend', onDrawerDragEnd, true);
				var w = Math.round(drawerEl.getBoundingClientRect().width);
				if (ctx.persistDrawerWidth) ctx.persistDrawerWidth(w);
			}
			function onDrawerDragStart(ev) {
				drawerDragging = true;
				resizerEl.classList.add('is-resizing');
				document.addEventListener('mousemove', onDrawerDragMove, true);
				document.addEventListener('mouseup', onDrawerDragEnd, true);
				document.addEventListener('touchmove', onDrawerDragMove, { capture: true, passive: false });
				document.addEventListener('touchend', onDrawerDragEnd, true);
				if (ev && ev.preventDefault) ev.preventDefault();
			}
			resizerEl.addEventListener('mousedown', onDrawerDragStart);
			resizerEl.addEventListener('touchstart', onDrawerDragStart, { passive: false });
			resizerEl.addEventListener('dblclick', function() {
				applyDrawerWidth(480);
				if (ctx.persistDrawerWidth) ctx.persistDrawerWidth(480);
			});
			resizerEl.addEventListener('keydown', function(ev) {
				if (!ev) return;
				var cur = Math.round(drawerEl.getBoundingClientRect().width);
				var next = null;
				if (ev.key === 'ArrowLeft') next = cur + 24;
				else if (ev.key === 'ArrowRight') next = cur - 24;
				else if (ev.key === 'Home') next = 480;
				if (next === null) return;
				if (ev.preventDefault) ev.preventDefault();
				applyDrawerWidth(next);
				if (ctx.persistDrawerWidth) ctx.persistDrawerWidth(next);
			});
			drawerEl.insertBefore(resizerEl, drawerEl.firstChild);

			var backdrop = E('div', {
				'class': 'obs-drawer-backdrop',
				'id': 'obs-drawer-backdrop',
				'click': function(ev) {
					if (ev && ev.target === backdrop) closeEntityDrawer();
				}
			}, [drawerEl]);
			return backdrop;
		}

		function renderEntityDrawer() {
			if (!ctx.state.drawerEntity) {
				ctx.drawerHostEl._smRefs = null;
				ctx.drawerHostEl.innerHTML = '';
				return;
			}
			var prevBody = document.getElementById('sm-drawer-body');
			var prevScroll = prevBody ? prevBody.scrollTop : 0;
			var refs = {};
			ctx.drawerHostEl.innerHTML = '';
			ctx.drawerHostEl.appendChild(buildEntityDrawerDom(ctx.state.drawerEntity, refs));
			ctx.drawerHostEl._smRefs = refs;
			var newBody = document.getElementById('sm-drawer-body');
			if (newBody && prevScroll > 0) newBody.scrollTop = prevScroll;
			if (refs.chartCanvas && typeof refs.chartCanvas._smRedrawDrawerChart === 'function')
				refs.chartCanvas._smRedrawDrawerChart(ctx.getChartAnimPhase ? ctx.getChartAnimPhase() : null);
		}

		function updateEntityDrawerInPlace() {
			var ent = ctx.state.drawerEntity;
			if (!ent) return;
			var refs = ctx.drawerHostEl._smRefs;
			var sig = ent.type + ':' + String(ent.key || '');
			if (!refs || refs.entitySig !== sig || !document.getElementById('sm-drawer-body')) {
				renderEntityDrawer();
				return;
			}
			if (ent.type === 'client') {
				var cd = collectClientEntityData(ent);
				var stMeta = resolveClientStatusMeta(cd.cObj, cd.cFlows, cd.cRules);
				if (refs.statusPillEl) {
					refs.statusPillEl.className = 'obs-pill ' + stMeta.cls;
					refs.statusPillEl.textContent = stMeta.label;
				}
				if (refs.liveRxEl) refs.liveRxEl.textContent = '▼ ' + utils.fmtBitsSpeed(cd.cObj.rx_bps);
				if (refs.liveTxEl) refs.liveTxEl.textContent = '▲ ' + utils.fmtBitsSpeed(cd.cObj.tx_bps);
				if (refs.sessRxEl) refs.sessRxEl.textContent = '▼ ' + utils.fmtBytes(cd.cObj.rx_bytes);
				if (refs.sessTxEl) refs.sessTxEl.textContent = '▲ ' + utils.fmtBytes(cd.cObj.tx_bytes);
				if (refs.limitValEl) refs.limitValEl.textContent = resolveClientLimitText(cd.cRules, stMeta.blocked);
				if (refs.tlWrap) {
					refs.tlWrap.innerHTML = '';
					refs.tlWrap.appendChild(buildActivityTimeline24h(cd.cObj, cd.cFlows, cd.ip));
				}
				if (refs.topDomWrap) {
					refs.topDomWrap.innerHTML = '';
					refs.topDomWrap.appendChild(buildTopDomainsSection(cd.cFlows, cd.cDns));
				}
				if (refs.flowsCountBadge) refs.flowsCountBadge.textContent = String(cd.cFlows.length);
				if (refs.flowsBodyWrap) {
					refs.flowsBodyWrap.innerHTML = '';
					refs.flowsBodyWrap.appendChild(buildClientFlowsNodes(cd.cFlows));
				}
				if (refs.dnsCountBadge) refs.dnsCountBadge.textContent = String(cd.cDns.length);
				if (refs.dnsBodyWrap) {
					refs.dnsBodyWrap.innerHTML = '';
					refs.dnsBodyWrap.appendChild(buildClientDnsNodes(cd.cDns));
				}
				if (refs.rulesCountBadge) {
					refs.rulesCountBadge.className = 'obs-pill ' + (cd.cRules.length ? 'warn' : 'dim');
					refs.rulesCountBadge.textContent = String(cd.cRules.length);
				}
				if (refs.rulesBodyWrap) {
					refs.rulesBodyWrap.innerHTML = '';
					refs.rulesBodyWrap.appendChild(buildClientRulesNodes(cd.cRules));
				}
				if (typeof refs.updateChartLegend === 'function')
					refs.updateChartLegend();
				if (refs.chartCanvas && typeof refs.chartCanvas._smRedrawDrawerChart === 'function')
					refs.chartCanvas._smRedrawDrawerChart(ctx.getChartAnimPhase ? ctx.getChartAnimPhase() : null);
			} else if (ent.type === 'domain') {
				var dd = collectDomainEntityData(ent);
				if (refs.domFlowsCountBadge) refs.domFlowsCountBadge.textContent = String(dd.dFlows.length);
				if (refs.domFlowsWrap) {
					refs.domFlowsWrap.innerHTML = '';
					refs.domFlowsWrap.appendChild(buildDomainFlowsNodes(dd.dFlows));
				}
				if (typeof refs.updateChartLegend === 'function')
					refs.updateChartLegend();
				if (refs.chartCanvas && typeof refs.chartCanvas._smRedrawDrawerChart === 'function')
					refs.chartCanvas._smRedrawDrawerChart(ctx.getChartAnimPhase ? ctx.getChartAnimPhase() : null);
			} else {
				renderEntityDrawer();
			}
		}

		return {
			closeEntityDrawer: closeEntityDrawer,
			openEntityDrawer: openEntityDrawer,
			buildEntityDrawerDom: buildEntityDrawerDom,
			renderEntityDrawer: renderEntityDrawer,
			updateEntityDrawerInPlace: updateEntityDrawerInPlace
		};
	}
});
