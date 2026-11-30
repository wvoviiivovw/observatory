'use strict';
'require baseclass';
'require observatory.utils as utils';

return baseclass.extend({
	create: function(ctx, env) {
		env = env || (ctx && ctx._topoEnv) || {};
		var HOLD_TTL_MS = env.HOLD_TTL_MS || 12000;
		var sankeyStab = env.sankeyStab || { sig: '', lastIngestMs: 0, cols: [{}, {}, {}, {}], links: [{}, {}, {}], prevOrder: [[], [], [], []], prevVisible: [{}, {}, {}, {}], height: { curH: 0, shrinkSinceMs: 0 } };

		function getTopoFilterSignature(mode) { return env.getTopoFilterSignature ? env.getTopoFilterSignature(mode) : ''; }
		function resetTopoStability(mode) { if (env.resetTopoStability) return env.resetTopoStability(mode); }
		function computeEmaParams(lastMs, nowMs) { return env.computeEmaParams ? env.computeEmaParams(lastMs, nowMs) : { firstSample: true, dtSec: 1, alpha: 1 }; }
		function stabilizeColumnKeys(a, b, c, d, e, f, g) { return env.stabilizeColumnKeys(a, b, c, d, e, f, g); }
		function applyDampedBoxHeight(box, desiredH, heightState, isDamped, syncInspector) { if (env.applyDampedBoxHeight) return env.applyDampedBoxHeight(box, desiredH, heightState, isDamped, syncInspector); }
		function syncTopoPauseBadge() { if (env.syncTopoPauseBadge) return env.syncTopoPauseBadge(); }
		function flushTopoOnResumeIfReady() { if (env.flushTopoOnResumeIfReady) return env.flushTopoOnResumeIfReady(); }

function ingestSankeyMap(stabMap, rawMap, rawMeta, nowMs, alpha, useBytes) {
		Object.keys(rawMap).forEach(function(k) {
			var m = Number(rawMap[k]) || 0;
			var meta = rawMeta[k] || {};
			var cur = stabMap[k];
			if (!cur) {
				var initEma = useBytes ? m : (alpha * m);
				var initMeta = Object.assign({}, meta);
				if (!useBytes) {
					initMeta.rx_bps = alpha * (Number(meta.rx_bps) || 0);
					initMeta.tx_bps = alpha * (Number(meta.tx_bps) || 0);
				}
				stabMap[k] = {
					emaVal: initEma,
					lastActiveMs: (m > 0) ? nowMs : 0,
					present: true,
					meta: initMeta
				};
			} else {
				cur.emaVal = useBytes ? m : (cur.emaVal + alpha * (m - cur.emaVal));
				if (m > 0) cur.lastActiveMs = nowMs;
				cur.present = true;
				var nextMeta = Object.assign({}, meta);
				if (!useBytes) {
					var prevRx = (cur.meta && cur.meta.rx_bps) || 0;
					var prevTx = (cur.meta && cur.meta.tx_bps) || 0;
					nextMeta.rx_bps = prevRx + alpha * ((Number(meta.rx_bps) || 0) - prevRx);
					nextMeta.tx_bps = prevTx + alpha * ((Number(meta.tx_bps) || 0) - prevTx);
				}
				cur.meta = nextMeta;
			}
		});
		Object.keys(stabMap).forEach(function(k) {
			if (rawMap[k] !== undefined) return;
			var cur = stabMap[k];
			cur.present = false;
			if (!useBytes) {
				cur.emaVal = cur.emaVal * (1 - alpha);
				if (cur.meta) {
					cur.meta = Object.assign({}, cur.meta, {
						rx_bps: (cur.meta.rx_bps || 0) * (1 - alpha),
						tx_bps: (cur.meta.tx_bps || 0) * (1 - alpha),
						count: 0
					});
				}
			} else if (cur.meta) {
				cur.meta = Object.assign({}, cur.meta, { rx_bps: 0, tx_bps: 0, count: 0 });
			}
			var alive = cur.lastActiveMs > 0 && (nowMs - cur.lastActiveMs <= HOLD_TTL_MS) && (useBytes ? (cur.emaVal > 0) : (cur.emaVal > 0.5));
			if (!alive) delete stabMap[k];
		});
	}

function layoutSankeyGeometry(canvas, data) {
		var dpr = window.devicePixelRatio || 1;
		var w = canvas.clientWidth || 900;
		var h = canvas.clientHeight || 520;
		var pal = utils.getChartPalette();
		var scaleMode = data.scaleMode;
		var nCols = data.nCols;

		function sankeyWeight(val) {
			if (val <= 0) return 0.5;
			return scaleMode === 'linear' ? val : Math.sqrt(val);
		}

		function topLayout(map, metaMap, orderKeys, xPos) {
			var entries = orderKeys.filter(function(k) { return map[k] !== undefined; }).map(function(k) {
				var info = metaMap[k] || {};
				var isOther = !!info.isOther;
				return {
					key: k,
					name: info.label || k,
					val: map[k],
					weight: sankeyWeight(map[k]),
					isOther: isOther,
					meta: info
				};
			});

			var totalW = entries.reduce(function(acc, e) { return acc + e.weight; }, 0) || 1;
			var padTop = 38, padBot = 28, gap = entries.length > 10 ? 6 : 8;
			var avail = Math.max(120, h - padTop - padBot - gap * Math.max(0, entries.length - 1));
			var rawHeights = entries.map(function(e) { return (e.weight / totalW) * avail; });
			var minVis = entries.length ? Math.min(3, avail / entries.length) : 0;
			var deficit = 0;
			var surplus = 0;
			for (var i = 0; i < rawHeights.length; i++) {
				if (rawHeights[i] < minVis) deficit += (minVis - rawHeights[i]);
				else surplus += (rawHeights[i] - minVis);
			}
			var normHeights = rawHeights.map(function(rh) {
				if (rh < minVis) return minVis;
				if (deficit > 0 && surplus > 0) return rh - deficit * ((rh - minVis) / surplus);
				return rh;
			});

			var y = padTop;
			var byKey = {};
			entries.forEach(function(e, idx) {
				var bh = normHeights[idx];
				e.x = xPos; e.y = y; e.w = 14; e.h = bh;
				e.outOffset = 0; e.inOffset = 0;
				e.color = e.isOther
					? pal.nodata
					: ((e.meta && e.meta.viaProxy && e.name.indexOf('Proxy') >= 0) ? pal.violet : utils.hashColor(e.name));
				byKey[e.key] = e;
				y += bh + gap;
			});
			return { list: entries, map: byKey };
		}

		var isCompactW = w < 720;
		var leftPad = isCompactW ? Math.max(88, Math.round(w * 0.22)) : (w < 960 ? 124 : 152);
		var rightPad = isCompactW ? Math.max(106, Math.round(w * 0.27)) : (w < 960 ? 168 : 216);
		var spanW = Math.max(120, w - leftPad - rightPad);
		var xPositions = nCols === 4
			? [leftPad, leftPad + Math.round(spanW * 0.34), leftPad + Math.round(spanW * 0.67), w - rightPad]
			: [leftPad, leftPad + Math.round(spanW * 0.48), w - rightPad];
		var cols = [];
		for (var i = 0; i < nCols; i++) {
			cols.push(topLayout(data.aggColMaps[i], data.aggColMeta[i], data.aggColOrder[i], xPositions[i]));
		}

		return {
			data: data,
			dpr: dpr,
			w: w,
			h: h,
			leftPad: leftPad,
			rightPad: rightPad,
			xPositions: xPositions,
			cols: cols
		};
	}

function computeSankeyModel(canvas, opts) {
		var snap = ctx.state.snapshot;
		var topo = snap.topology || {};
		var ifByName = {};
		(snap.interfaces || []).forEach(function(i) { ifByName[i.name] = i; });
		var allConns = (snap.connections || []).filter(ctx.matchesFilters);
		var mgmtFiltered = ctx.state.topoShowMgmt ? allConns : allConns.filter(function(c) { return !utils.isManagementConn(c, topo); });
		var baseConns = ctx.state.showUnderlayFlows ? mgmtFiltered : mgmtFiltered.filter(function(c) { return !utils.isUnderlayConn(c); });
		var hiddenUnderlayCount = mgmtFiltered.length - baseConns.length;
		var hiddenMgmtCount = allConns.length - mgmtFiltered.length;
		var useBytes = ctx.state.sankeyMetric === 'bytes';
		var scaleMode = ctx.state.sankeyScale === 'linear' ? 'linear' : 'sqrt';
		var grouping = ctx.state.sankeyGrouping || '4col';

		var sig = getTopoFilterSignature('sankey');
		if (sig !== sankeyStab.sig) {
			resetTopoStability('sankey');
			sankeyStab.sig = sig;
		}

		function rawMetricOf(c) {
			return Math.max(0, Number(useBytes ? ((c.rx_bytes || 0) + (c.tx_bytes || 0)) : ((c.rx_bps || 0) + (c.tx_bps || 0))) || 0);
		}

		var activeConns = ctx.state.sankeyShowIdle ? baseConns : baseConns.filter(function(c) { return rawMetricOf(c) > 0; });
		var idleHiddenCount = baseConns.length - activeConns.length;
		var conns = activeConns;

		var colDefs = grouping === 'uplink'
			? [{ title: 'АПЛИНК', max: 9 }, { title: 'СЕРВИС', max: 10 }, { title: 'НАЗНАЧЕНИЕ', max: 13 }]
			: (grouping === 'service'
				? [{ title: 'КЛИЕНТ', max: 9 }, { title: 'СЕРВИС', max: 10 }, { title: 'НАЗНАЧЕНИЕ', max: 13 }]
				: [{ title: 'КЛИЕНТ', max: 8 }, { title: 'АПЛИНК', max: 8 }, { title: 'СЕРВИС', max: 9 }, { title: 'НАЗНАЧЕНИЕ', max: 12 }]);
		var nCols = colDefs.length;

		var skState = canvas._sankeyState;
		if (opts && opts.relayoutOnly && skState && skState.lastData && sankeyStab.lastIngestMs > 0) {
			return layoutSankeyGeometry(canvas, skState.lastData);
		}

		var colMaps = [{}, {}, {}, {}];
		var colMeta = [{}, {}, {}, {}];
		var linkMaps = [{}, {}, {}];
		var linkMeta = [{}, {}, {}];

		function addNodeMeta(idx, key, kind, c, m, extra) {
			colMaps[idx][key] = (colMaps[idx][key] || 0) + m;
			var info = colMeta[idx][key];
			if (!info) {
				info = {
					kind: kind,
					label: key,
					rx_bps: 0, tx_bps: 0, rx_bytes: 0, tx_bytes: 0,
					count: 0, chains: {}, fakeIps: {}, viaProxy: false, underlay: false,
					clientIp: extra && extra.clientIp ? extra.clientIp : null,
					uplink: extra && extra.uplink ? extra.uplink : null,
					service: extra && extra.service ? extra.service : null,
					domain: extra && extra.domain ? extra.domain : null,
					destIp: extra && extra.destIp ? extra.destIp : null
				};
				colMeta[idx][key] = info;
			}
			info.rx_bps += (c.rx_bps || 0);
			info.tx_bps += (c.tx_bps || 0);
			info.rx_bytes += (c.rx_bytes || 0);
			info.tx_bytes += (c.tx_bytes || 0);
			info.count += 1;
			if (c.via_proxy) info.viaProxy = true;
			if (utils.isUnderlayConn(c)) info.underlay = true;
			var pChain = c.proxy_chain || c.clash_chain || '';
			if (pChain) info.chains[pChain] = 1;
			var ipInfo = utils.formatConnIpInfo(c);
			if (ipInfo.isFake) info.fakeIps[ipInfo.displayIp] = 1;
		}

		function addLinkMeta(idx, srcKey, dstKey, c, m) {
			var lk = srcKey + '|||' + dstKey;
			linkMaps[idx][lk] = (linkMaps[idx][lk] || 0) + m;
			var info = linkMeta[idx][lk];
			if (!info) {
				info = { src: srcKey, dst: dstKey, rx_bps: 0, tx_bps: 0, rx_bytes: 0, tx_bytes: 0, count: 0, chains: {}, fakeIps: {}, viaProxy: false, underlay: false };
				linkMeta[idx][lk] = info;
			}
			info.rx_bps += (c.rx_bps || 0);
			info.tx_bps += (c.tx_bps || 0);
			info.rx_bytes += (c.rx_bytes || 0);
			info.tx_bytes += (c.tx_bytes || 0);
			info.count += 1;
			if (c.via_proxy) info.viaProxy = true;
			if (utils.isUnderlayConn(c)) info.underlay = true;
			var pChain = c.proxy_chain || c.clash_chain || '';
			if (pChain) info.chains[pChain] = 1;
			var ipInfo = utils.formatConnIpInfo(c);
			if (ipInfo.isFake) info.fakeIps[ipInfo.displayIp] = 1;
		}

		conns.forEach(function(c) {
			var m = rawMetricOf(c);
			var pChain = c.proxy_chain || c.clash_chain || '';
			var isRouterSrc = utils.isRouterSourceConn(c, topo);
			var cName = isRouterSrc ? 'OpenWRT (self)' : (c.client_name || c.client_ip);
			var rawEg = c.egress_dev || (c.via_proxy && pChain && pChain !== 'DIRECT' ? pChain : 'Не определён');
			var egIsLocal = !c.via_proxy && (utils.isLocalEgressConn(c, topo, ifByName) || rawEg === 'br-lan');
			var egBase = egIsLocal ? 'local' : rawEg;
			var egLabel = c.via_proxy ? (egBase + ' · ' + (c.proxy_name || 'Proxy')) : egBase;
			var svcBase = c.service || String(c.proto || 'ip').toUpperCase();
			var svcLabel = (c.via_proxy && pChain) ? (svcBase + ' · ' + pChain) : svcBase;
			var ipInfo = utils.formatConnIpInfo(c);
			var destLabel = c.domain
				? (ipInfo.isFake ? (c.domain + ' (' + ipInfo.displayIp + ')') : c.domain)
				: ipInfo.displayIp;
			if (c.underlay_for) destLabel += ' [underlay:' + c.underlay_for + ']';

			var cExtra = { clientIp: isRouterSrc ? null : (c.client_ip || null) };
			var eExtra = { uplink: (c.egress_dev && egBase !== 'Не определён') ? egBase : null };
			var sExtra = { service: svcBase };
			var dExtra = { domain: c.domain || null, destIp: ipInfo.displayIp || null };

			if (grouping === 'uplink') {
				addNodeMeta(0, egLabel, 'uplink', c, m, eExtra);
				addNodeMeta(1, svcLabel, 'service', c, m, sExtra);
				addNodeMeta(2, destLabel, 'domain', c, m, dExtra);
				addLinkMeta(0, egLabel, svcLabel, c, m);
				addLinkMeta(1, svcLabel, destLabel, c, m);
			} else if (grouping === 'service') {
				addNodeMeta(0, cName, 'client', c, m, cExtra);
				addNodeMeta(1, svcLabel, 'service', c, m, sExtra);
				addNodeMeta(2, destLabel, 'domain', c, m, dExtra);
				addLinkMeta(0, cName, svcLabel, c, m);
				addLinkMeta(1, svcLabel, destLabel, c, m);
			} else {
				addNodeMeta(0, cName, 'client', c, m, cExtra);
				addNodeMeta(1, egLabel, 'uplink', c, m, eExtra);
				addNodeMeta(2, svcLabel, 'service', c, m, sExtra);
				addNodeMeta(3, destLabel, 'domain', c, m, dExtra);
				addLinkMeta(0, cName, egLabel, c, m);
				addLinkMeta(1, egLabel, svcLabel, c, m);
				addLinkMeta(2, svcLabel, destLabel, c, m);
			}
		});

		var nowMs = Date.now();
		var emaP = computeEmaParams(sankeyStab.lastIngestMs, nowMs);
		sankeyStab.lastIngestMs = nowMs;
		for (var sci = 0; sci < nCols; sci++) {
			ingestSankeyMap(sankeyStab.cols[sci], colMaps[sci], colMeta[sci], nowMs, emaP.alpha, useBytes);
		}
		for (var sli = 0; sli < nCols - 1; sli++) {
			ingestSankeyMap(sankeyStab.links[sli], linkMaps[sli], linkMeta[sli], nowMs, emaP.alpha, useBytes);
		}

		/* Aggregate column tails into explicit Остальное (+N) buckets with sticky Top-N & hysteresis */
		var colRemap = [];
		var aggColMaps = [];
		var aggColMeta = [];
		var aggColOrder = [];
		for (var ci = 0; ci < nCols; ci++) {
			var stabCol = sankeyStab.cols[ci];
			var allKeys = Object.keys(stabCol);
			var colRes = stabilizeColumnKeys(
				allKeys,
				function(k) { return stabCol[k].emaVal || 0; },
				function(k) { return (stabCol[k].meta && stabCol[k].meta.count) || 0; },
				sankeyStab.prevOrder[ci],
				sankeyStab.prevVisible[ci],
				colDefs[ci].max,
				useBytes
			);
			sankeyStab.prevOrder[ci] = colRes.nextOrder;
			sankeyStab.prevVisible[ci] = colRes.nextVisible;

			var remap = {};
			var cMap = {};
			var cMeta = {};
			var orderList = colRes.chosen.slice();
			colRes.chosen.forEach(function(k) {
				remap[k] = k;
				cMap[k] = stabCol[k].emaVal;
				cMeta[k] = stabCol[k].meta;
			});
			if (colRes.tail.length > 0) {
				var otherKey = '__other__:' + ci;
				var otherName = 'Остальное (+' + colRes.tail.length + ')';
				var oInfo = {
					kind: 'other',
					label: otherName,
					isOther: true,
					otherCount: colRes.tail.length,
					rx_bps: 0, tx_bps: 0, rx_bytes: 0, tx_bytes: 0,
					count: 0, chains: {}, fakeIps: {}, viaProxy: false, underlay: false
				};
				var oVal = 0;
				colRes.tail.forEach(function(k) {
					remap[k] = otherKey;
					oVal += stabCol[k].emaVal;
					var m = stabCol[k].meta;
					if (m) {
						oInfo.rx_bps += (m.rx_bps || 0);
						oInfo.tx_bps += (m.tx_bps || 0);
						oInfo.rx_bytes += (m.rx_bytes || 0);
						oInfo.tx_bytes += (m.tx_bytes || 0);
						oInfo.count += (m.count || 0);
						if (m.viaProxy) oInfo.viaProxy = true;
						if (m.underlay) oInfo.underlay = true;
						Object.keys(m.chains || {}).forEach(function(ch) { oInfo.chains[ch] = 1; });
						Object.keys(m.fakeIps || {}).forEach(function(fk) { oInfo.fakeIps[fk] = 1; });
					}
				});
				cMap[otherKey] = oVal;
				cMeta[otherKey] = oInfo;
				orderList.push(otherKey);
			}
			colRemap.push(remap);
			aggColMaps.push(cMap);
			aggColMeta.push(cMeta);
			aggColOrder.push(orderList);
		}

		var aggLinkMaps = [];
		var aggLinkMeta = [];
		for (var li0 = 0; li0 < nCols - 1; li0++) {
			var lMap = {};
			var lMeta = {};
			var stabLinks = sankeyStab.links[li0];
			Object.keys(stabLinks).forEach(function(origK) {
				var parts = origK.split('|||');
				var sKey = colRemap[li0][parts[0]] || parts[0];
				var dKey = colRemap[li0 + 1][parts[1]] || parts[1];
				if (aggColMaps[li0][sKey] === undefined || aggColMaps[li0 + 1][dKey] === undefined)
					return;
				var nk = sKey + '|||' + dKey;
				var val = stabLinks[origK].emaVal;
				lMap[nk] = (lMap[nk] || 0) + val;
				var srcMeta = stabLinks[origK].meta;
				var dstInfo = lMeta[nk];
				if (!dstInfo) {
					var sLbl = (aggColMeta[li0][sKey] && aggColMeta[li0][sKey].label) || sKey;
					var dLbl = (aggColMeta[li0 + 1][dKey] && aggColMeta[li0 + 1][dKey].label) || dKey;
					dstInfo = {
						srcKey: sKey, dstKey: dKey,
						src: sLbl, dst: dLbl,
						srcMeta: aggColMeta[li0][sKey] || null,
						dstMeta: aggColMeta[li0 + 1][dKey] || null,
						rx_bps: 0, tx_bps: 0, rx_bytes: 0, tx_bytes: 0,
						count: 0, chains: {}, fakeIps: {}, viaProxy: false, underlay: false
					};
					lMeta[nk] = dstInfo;
				}
				if (srcMeta) {
					dstInfo.rx_bps += (srcMeta.rx_bps || 0);
					dstInfo.tx_bps += (srcMeta.tx_bps || 0);
					dstInfo.rx_bytes += (srcMeta.rx_bytes || 0);
					dstInfo.tx_bytes += (srcMeta.tx_bytes || 0);
					dstInfo.count += (srcMeta.count || 0);
					if (srcMeta.viaProxy) dstInfo.viaProxy = true;
					if (srcMeta.underlay) dstInfo.underlay = true;
					Object.keys(srcMeta.chains || {}).forEach(function(ch) { dstInfo.chains[ch] = 1; });
					Object.keys(srcMeta.fakeIps || {}).forEach(function(fk) { dstInfo.fakeIps[fk] = 1; });
				}
			});
			aggLinkMaps.push(lMap);
			aggLinkMeta.push(lMeta);
		}

		var maxRows = 0;
		for (var rci = 0; rci < nCols; rci++) {
			var cnt = aggColOrder[rci].length;
			if (cnt > maxRows) maxRows = cnt;
		}
		if (!ctx.state.topoExpanded && !ctx.state.topoTall && canvas.parentElement) {
			var desiredH = Math.max(440, Math.min(760, 86 + maxRows * 40));
			applyDampedBoxHeight(canvas.parentElement, desiredH, sankeyStab.height, true, false);
		}

		var hasNodes = aggColOrder.some(function(arr) { return arr.length > 0; });
		var data = {
			nCols: nCols,
			colDefs: colDefs,
			aggColMaps: aggColMaps,
			aggColMeta: aggColMeta,
			aggColOrder: aggColOrder,
			aggLinkMaps: aggLinkMaps,
			aggLinkMeta: aggLinkMeta,
			scaleMode: scaleMode,
			useBytes: useBytes,
			idleHiddenCount: idleHiddenCount,
			baseConnsLen: baseConns.length,
			hiddenUnderlayCount: hiddenUnderlayCount,
			hiddenMgmtCount: hiddenMgmtCount,
			hasNodes: hasNodes
		};
		if (skState) skState.lastData = data;
		return layoutSankeyGeometry(canvas, data);
	}

function paintSankeyModel(canvas, model) {
		var data = model.data;
		var dpr = model.dpr;
		var w = model.w;
		var h = model.h;
		var nCols = data.nCols;
		var colDefs = data.colDefs;
		var xPositions = model.xPositions;
		var leftPad = model.leftPad;
		var rightPad = model.rightPad;
		var scaleMode = data.scaleMode;
		var useBytes = data.useBytes;
		var aggLinkMaps = data.aggLinkMaps;
		var aggLinkMeta = data.aggLinkMeta;

		// Clone mutable offset fields on column entries so pure repaints start from outOffset=0, inOffset=0
		var cols = model.cols.map(function(col) {
			var mapClone = {};
			var listClone = col.list.map(function(e) {
				var copy = Object.assign({}, e, { outOffset: 0, inOffset: 0 });
				mapClone[copy.key] = copy;
				return copy;
			});
			return { list: listClone, map: mapClone };
		});

		if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
			canvas.width = w * dpr;
			canvas.height = h * dpr;
		}
		var pal = utils.getChartPalette();
		var tokens = utils.getThemeTokens();
		var labelFill = tokens.textPrimary;
		var subFill = tokens.textSecondary;
		var fontSans = tokens.fontSans;
		var fontMono = tokens.fontMono;

		var c2d = canvas.getContext('2d');
		c2d.setTransform(dpr, 0, 0, dpr, 0, 0);
		c2d.clearRect(0, 0, w, h);

		c2d.font = 'bold 11px ' + fontSans;
		c2d.fillStyle = subFill;
		for (var hi = 0; hi < nCols; hi++) {
			if (hi === 0) {
				c2d.textAlign = 'left';
				c2d.fillText(colDefs[hi].title, 12, 20);
			} else if (hi === nCols - 1) {
				c2d.textAlign = 'left';
				c2d.fillText(colDefs[hi].title, xPositions[hi] + 20, 20);
			} else {
				c2d.textAlign = 'center';
				c2d.fillText(colDefs[hi].title, xPositions[hi] + 7, 20);
			}
		}

		var skState = canvas._sankeyState || { hoverKey: null, lockedKey: ctx.state.sankeySelectedKey || null, pointerInside: false };
		if (ctx.state.sankeySelectedKey !== undefined) skState.lockedKey = ctx.state.sankeySelectedKey;
		skState.nodes = [];
		skState.ribbons = [];
		skState.lastData = data;
		skState.lastModel = model;
		canvas._sankeyState = skState;

		var activeKey = skState.hoverKey || skState.lockedKey;
		var focusNodes = {};
		var focusRibbons = {};
		if (activeKey) {
			var outAdj = {};
			var inAdj = {};
			var ribByKey = {};
			for (var aIdx = 0; aIdx < nCols - 1; aIdx++) {
				var aMap = aggLinkMaps[aIdx];
				Object.keys(aMap).forEach(function(k) {
					var parts = k.split('|||');
					var sNKey = 'node:' + aIdx + ':' + parts[0];
					var dNKey = 'node:' + (aIdx + 1) + ':' + parts[1];
					var rKey = 'rib:' + aIdx + ':' + k;
					if (!outAdj[sNKey]) outAdj[sNKey] = [];
					outAdj[sNKey].push({ rKey: rKey, to: dNKey });
					if (!inAdj[dNKey]) inAdj[dNKey] = [];
					inAdj[dNKey].push({ rKey: rKey, from: sNKey });
					ribByKey[rKey] = { sKey: sNKey, dKey: dNKey };
				});
			}
			var upQueue = [];
			var downQueue = [];
			if (activeKey.indexOf('node:') === 0) {
				focusNodes[activeKey] = true;
				upQueue.push(activeKey);
				downQueue.push(activeKey);
			} else if (activeKey.indexOf('rib:') === 0 && ribByKey[activeKey]) {
				var rInfo = ribByKey[activeKey];
				focusRibbons[activeKey] = true;
				focusNodes[rInfo.sKey] = true;
				focusNodes[rInfo.dKey] = true;
				upQueue.push(rInfo.sKey);
				downQueue.push(rInfo.dKey);
			}
			while (upQueue.length) {
				var curU = upQueue.shift();
				var ins = inAdj[curU] || [];
				for (var ii = 0; ii < ins.length; ii++) {
					focusRibbons[ins[ii].rKey] = true;
					if (!focusNodes[ins[ii].from]) {
						focusNodes[ins[ii].from] = true;
						upQueue.push(ins[ii].from);
					}
				}
			}
			while (downQueue.length) {
				var curD = downQueue.shift();
				var outs = outAdj[curD] || [];
				for (var oi = 0; oi < outs.length; oi++) {
					focusRibbons[outs[oi].rKey] = true;
					if (!focusNodes[outs[oi].to]) {
						focusNodes[outs[oi].to] = true;
						downQueue.push(outs[oi].to);
					}
				}
			}
		}

		function drawRibbons(idx, linkMap, srcCol, dstCol) {
			var outZeroCounts = {};
			var inZeroCounts = {};
			var outSumByKey = {};
			var inSumByKey = {};
			var keys = Object.keys(linkMap).sort(function(a, b) {
				return (linkMap[b] - linkMap[a]) || a.localeCompare(b);
			});
			keys.forEach(function(k) {
				var parts = k.split('|||');
				var lv = linkMap[k] || 0;
				outZeroCounts[parts[0]] = (outZeroCounts[parts[0]] || 0) + 1;
				inZeroCounts[parts[1]] = (inZeroCounts[parts[1]] || 0) + 1;
				outSumByKey[parts[0]] = (outSumByKey[parts[0]] || 0) + lv;
				inSumByKey[parts[1]] = (inSumByKey[parts[1]] || 0) + lv;
			});
			keys.forEach(function(k) {
				var parts = k.split('|||');
				var s = srcCol.map[parts[0]];
				var d = dstCol.map[parts[1]];
				if (!s || !d) return;
				var val = linkMap[k];
				var sDenom = Math.max(s.val || 0, outSumByKey[parts[0]] || 0);
				var dDenom = Math.max(d.val || 0, inSumByKey[parts[1]] || 0);
				var sh = sDenom > 0 ? (val / sDenom) * s.h : (s.h / Math.max(1, outZeroCounts[parts[0]] || 1));
				var dh = dDenom > 0 ? (val / dDenom) * d.h : (d.h / Math.max(1, inZeroCounts[parts[1]] || 1));
				var sy = s.y + s.outOffset;
				var dy = d.y + d.inOffset;
				s.outOffset += sh;
				d.inOffset += dh;

				var x0 = s.x + s.w, x1 = d.x, cx = (x0 + x1) * 0.5;
				var rKey = 'rib:' + idx + ':' + k;
				var sKey = 'node:' + idx + ':' + s.key;
				var dKey = 'node:' + (idx + 1) + ':' + d.key;
				var isFocus = activeKey ? !!focusRibbons[rKey] : false;

				c2d.beginPath();
				c2d.moveTo(x0, sy);
				c2d.bezierCurveTo(cx, sy, cx, dy, x1, dy);
				c2d.lineTo(x1, dy + Math.max(0.8, dh));
				c2d.bezierCurveTo(cx, dy + Math.max(0.8, dh), cx, sy + Math.max(0.8, sh), x0, sy + Math.max(0.8, sh));
				c2d.closePath();

				var grad = c2d.createLinearGradient(x0, sy, x1, dy);
				grad.addColorStop(0, s.color);
				grad.addColorStop(1, d.color);
				c2d.globalAlpha = activeKey ? (isFocus ? 0.68 : 0.12) : 0.34;
				c2d.fillStyle = grad;
				c2d.fill();

				skState.ribbons.push({
					key: rKey,
					sKey: sKey,
					dKey: dKey,
					x0: x0, x1: x1, sy: sy, sh: sh, dy: dy, dh: dh,
					val: val,
					meta: aggLinkMeta[idx][k] || { src: s.name, dst: d.name }
				});
			});
		}

		for (var li = 0; li < nCols - 1; li++) {
			drawRibbons(li, aggLinkMaps[li], cols[li], cols[li + 1]);
		}

		c2d.globalAlpha = 1;
		var leftChars = Math.max(10, Math.floor((leftPad - 18) / 6.5));
		var midGap = nCols >= 2 ? (xPositions[1] - xPositions[0]) : 160;
		var midChars = Math.max(9, Math.floor((midGap - 30) / 6.5));
		var rightChars = Math.max(12, Math.floor((rightPad - 28) / 6.3));

		function drawColumnNodes(colIdx, col, align) {
			col.list.forEach(function(n) {
				var nKey = 'node:' + colIdx + ':' + n.key;
				var isFocus = activeKey === nKey;
				var isDim = activeKey ? !focusNodes[nKey] : false;
				c2d.globalAlpha = isDim ? 0.35 : 1;
				c2d.fillStyle = n.color;
				c2d.fillRect(n.x, n.y, n.w, Math.max(2, n.h));
				if (isFocus) {
					c2d.strokeStyle = tokens.textPrimary;
					c2d.lineWidth = 1.6;
					c2d.strokeRect(n.x - 1, n.y - 1, n.w + 2, Math.max(2, n.h) + 2);
				}

				var showDetails = n.h >= 18 || isFocus;
				var cy = n.y + n.h / 2;
				var valStr = useBytes ? utils.fmtBytes(n.val) : utils.fmtBitsSpeed(n.val);
				var hitH = Math.max(18, n.h);
				var hitY = cy - hitH / 2;
				var hitBox = { key: nKey, colIdx: colIdx, node: n, x: n.x, y: hitY, w: n.w, h: hitH };

				if (n.h >= 10 || isFocus) {
					c2d.font = (n.isOther ? '600 10px ' : '600 11px ') + fontSans;
					c2d.fillStyle = labelFill;
					c2d.textBaseline = 'middle';
					if (align === 'left') {
						var lblL = utils.middleTruncate(n.name, leftChars);
						c2d.textAlign = 'right';
						c2d.fillText(lblL, n.x - 7, showDetails ? (cy - 5) : cy);
						if (showDetails) {
							c2d.font = '10px ' + fontMono;
							c2d.fillStyle = subFill;
							c2d.fillText(valStr, n.x - 7, cy + 7);
						}
						hitBox.x = Math.max(4, n.x - leftPad + 6);
						hitBox.w = n.w + (n.x - hitBox.x);
					} else if (align === 'mid') {
						var lblM = utils.middleTruncate(n.name, midChars);
						c2d.textAlign = 'left';
						c2d.fillText(lblM, n.x + n.w + 6, showDetails ? (cy - 5) : cy);
						if (showDetails) {
							c2d.font = '10px ' + fontMono;
							c2d.fillStyle = subFill;
							c2d.fillText(valStr, n.x + n.w + 6, cy + 7);
						}
						hitBox.w = n.w + Math.max(60, Math.min(140, midGap - 24));
					} else {
						c2d.textAlign = 'left';
						var lblR = utils.middleTruncate(n.name, rightChars);
						c2d.fillText(lblR, n.x + n.w + 7, showDetails ? (cy - 5) : cy);
						if (showDetails) {
							c2d.font = '10px ' + fontMono;
							c2d.fillStyle = subFill;
							c2d.fillText(valStr, n.x + n.w + 7, cy + 7);
						}
						hitBox.w = n.w + Math.max(90, rightPad - 16);
					}
				}
				c2d.globalAlpha = 1;
				skState.nodes.push(hitBox);
			});
		}

		for (var di = 0; di < nCols; di++) {
			var align = di === 0 ? 'left' : (di === nCols - 1 ? 'right' : 'mid');
			drawColumnNodes(di, cols[di], align);
		}

		/* Sync Sankey scale/idle note and click-locked action bar */
		function syncSankeyOverlays() {
			if (canvas._sankeyNoteEl) {
				var noteEl = canvas._sankeyNoteEl;
				noteEl.innerHTML = '';
				var scaleLbl = scaleMode === 'linear' ? 'Линейная (пропорциональная)' : '√-обзор (мелкие потоки заметнее)';
				noteEl.appendChild(E('span', { class: 'sm-badge xs ' + (scaleMode === 'linear' ? 'ok' : 'info') }, 'Шкала: ' + scaleLbl));
				if (data.idleHiddenCount > 0 || ctx.state.sankeyShowIdle) {
					var idleTxt = ctx.state.sankeyShowIdle
						? 'Показаны idle-потоки (0 bit/s)'
						: ('Скрыто ' + data.idleHiddenCount + ' idle-потоков (0 bit/s)');
					noteEl.appendChild(E('span', {}, idleTxt));
					noteEl.appendChild(E('button', {
						type: 'button',
						class: 'sm-btn sm',
						click: function() {
							ctx.state.sankeyShowIdle = !ctx.state.sankeyShowIdle;
							drawSankey(canvas);
						}
					}, ctx.state.sankeyShowIdle ? 'Скрыть 0 bit/s' : 'Показать'));
				}
			}

			if (canvas._sankeyActionEl) {
				var actEl = canvas._sankeyActionEl;
				actEl.innerHTML = '';
				var lockK = skState.lockedKey;
				if (!lockK) {
					actEl.style.display = 'none';
					return;
				}
				var targetNode = null;
				var targetRib = null;
				for (var ni = 0; ni < skState.nodes.length; ni++) {
					if (skState.nodes[ni].key === lockK) { targetNode = skState.nodes[ni]; break; }
				}
				if (!targetNode) {
					for (var ri = 0; ri < skState.ribbons.length; ri++) {
						if (skState.ribbons[ri].key === lockK) { targetRib = skState.ribbons[ri]; break; }
					}
				}
				if (!targetNode && !targetRib) {
					actEl.style.display = 'none';
					return;
				}
				var meta = targetNode ? (targetNode.node.meta || {}) : (targetRib.meta || {});
				var title = targetNode ? targetNode.node.name : ((meta.src || '') + ' → ' + (meta.dst || ''));
				var valTxt = useBytes ? utils.fmtBytes((meta.rx_bytes || 0) + (meta.tx_bytes || 0)) : utils.fmtBitsSpeed((meta.rx_bps || 0) + (meta.tx_bps || 0));
				actEl.appendChild(E('strong', { style: 'margin-right:4px;' }, title));
				actEl.appendChild(E('span', { class: 'sm-mono', style: 'color:var(--sm-text-secondary);' }, valTxt + (meta.count ? (' · ' + meta.count + ' пот.') : '')));

				var fClient = targetNode ? meta.clientIp : (meta.srcMeta && meta.srcMeta.clientIp ? meta.srcMeta.clientIp : null);
				var fDomain = targetNode ? (meta.domain || meta.destIp) : (meta.dstMeta && (meta.dstMeta.domain || meta.dstMeta.destIp) ? (meta.dstMeta.domain || meta.dstMeta.destIp) : null);
				var fUplink = targetNode ? meta.uplink : ((meta.srcMeta && meta.srcMeta.uplink) || (meta.dstMeta && meta.dstMeta.uplink) || null);
				var fService = targetNode ? meta.service : ((meta.srcMeta && meta.srcMeta.service) || (meta.dstMeta && meta.dstMeta.service) || null);

				if (fClient || fDomain || fUplink || fService) {
					actEl.appendChild(E('button', {
						type: 'button',
						class: 'sm-btn primary sm',
						click: function() {
							if (fClient) ctx.state.filterClientIp = fClient;
							if (fDomain) ctx.state.filterDomain = fDomain;
							if (fUplink && fUplink !== 'local') ctx.state.filterUplink = fUplink;
							if (fService && !fClient && !fDomain) ctx.state.filterService = fService;
							ctx.updateContextBar();
							ctx.switchTab('connections');
						}
					}, 'Фильтровать в Потоках'));
				}
				if (targetNode && !targetNode.node.isOther && (meta.kind === 'client' || meta.kind === 'domain' || meta.kind === 'service')) {
					actEl.appendChild(E('button', {
						type: 'button',
						class: 'sm-btn sm',
						click: function() {
							var dType = meta.kind === 'client' ? 'client' : (meta.kind === 'domain' ? 'domain' : 'service');
							var dKey = meta.kind === 'client' ? (meta.clientIp || targetNode.node.name) : (meta.kind === 'domain' ? (meta.domain || meta.destIp || targetNode.node.name) : (meta.service || targetNode.node.name));
							ctx.openEntityDrawer(dType, dKey, targetNode.node.name);
						}
					}, 'Открыть в Drawer'));
				}
				actEl.appendChild(E('button', {
					type: 'button',
					class: 'sm-btn sm',
					style: 'margin-left:auto;',
					click: function() {
						ctx.state.sankeySelectedKey = null;
						skState.lockedKey = null;
						drawSankey(canvas, { redrawOnly: true });
						syncTopoPauseBadge();
						flushTopoOnResumeIfReady();
					}
				}, '✕ Снять'));
				actEl.style.display = 'flex';
			}
		}

		syncSankeyOverlays();

		function sankeyHitTest(px, py) {
			var hitNode = null;
			for (var ni = 0; ni < skState.nodes.length; ni++) {
				var nb = skState.nodes[ni];
				if (px >= nb.x && px <= nb.x + nb.w && py >= nb.y && py <= nb.y + nb.h) {
					hitNode = nb;
					break;
				}
			}
			var hitRibbon = null;
			if (!hitNode) {
				for (var ri = skState.ribbons.length - 1; ri >= 0; ri--) {
					var rb = skState.ribbons[ri];
					if (px < rb.x0 || px > rb.x1) continue;
					var t = (px - rb.x0) / Math.max(1, (rb.x1 - rb.x0));
					var t2 = t * t * (3 - 2 * t);
					var topY = rb.sy + (rb.dy - rb.sy) * t2;
					var botY = (rb.sy + rb.sh) + ((rb.dy + rb.dh) - (rb.sy + rb.sh)) * t2;
					if (py >= Math.min(topY, botY) - 4 && py <= Math.max(topY, botY) + 4) {
						hitRibbon = rb;
						break;
					}
				}
			}
			return { hitNode: hitNode, hitRibbon: hitRibbon };
		}

		function showSankeyTip(hitNode, hitRibbon, px, py, rect) {
			var tip = canvas._sankeyTooltip;
			if (!tip) return;
			if (hitNode || hitRibbon) {
				var m = hitNode ? (hitNode.node.meta || {}) : (hitRibbon.meta || {});
				var titleTxt = hitNode ? hitNode.node.name : ((m.src || '') + ' → ' + (m.dst || ''));
				var chains = Object.keys(m.chains || {});
				var fakes = Object.keys(m.fakeIps || {});
				var spdTot = (m.rx_bps || 0) + (m.tx_bps || 0);
				var bytTot = (m.rx_bytes || 0) + (m.tx_bytes || 0);
				tip.innerHTML =
					'<div style="font-weight:700;margin-bottom:3px;">' + utils.esc(titleTxt) + '</div>' +
					'<div class="sm-mono">Скорость: ' + utils.fmtBitsSpeed(spdTot) + ' (↓' + utils.fmtBitsSpeed(m.rx_bps || 0) + ' · ↑' + utils.fmtBitsSpeed(m.tx_bps || 0) + ')</div>' +
					'<div class="sm-mono">Объём: ' + utils.fmtBytes(bytTot) + (m.count ? (' · Потоков: ' + utils.esc(String(m.count))) : '') + '</div>' +
					(chains.length ? ('<div class="sm-mono sm-text-violet">Цепочка: ' + utils.esc(chains.slice(0, 3).join(', ')) + '</div>') : '') +
					(fakes.length ? ('<div class="sm-mono" style="color:var(--sm-chart-cached);">FakeIP: ' + utils.esc(fakes.slice(0, 2).join(', ')) + '</div>') : '') +
					'<div class="sm-mono" style="margin-top:3px;color:var(--sm-text-secondary);">Нажмите для фиксации и фильтрации</div>';
				tip.style.display = 'block';
				tip.style.left = Math.min(Math.max(8, rect.width - 280), Math.max(8, px + 14)) + 'px';
				tip.style.top = Math.min(Math.max(8, rect.height - 110), Math.max(8, py + 14)) + 'px';
			} else {
				tip.style.display = 'none';
			}
		}

		if (!canvas._sankeyEventsBound) {
			canvas._sankeyEventsBound = true;
			canvas._sankeyHitTest = sankeyHitTest;
			canvas._showSankeyTip = showSankeyTip;
			canvas.addEventListener('mouseenter', function() {
				if (ctx.state.topoMode !== 'sankey') return;
				var st = canvas._sankeyState;
				if (!st) return;
				st.pointerInside = true;
				ctx.state.topoHoverPaused = true;
				syncTopoPauseBadge();
			});
			canvas.addEventListener('mousemove', function(ev) {
				if (ctx.state.topoMode !== 'sankey') return;
				var st = canvas._sankeyState;
				if (!st) return;
				if (!st.pointerInside) {
					st.pointerInside = true;
					ctx.state.topoHoverPaused = true;
					syncTopoPauseBadge();
				}
				var rect = canvas.getBoundingClientRect();
				var px = ev.clientX - rect.left;
				var py = ev.clientY - rect.top;
				var hit = (canvas._sankeyHitTest || sankeyHitTest)(px, py);
				var nextKey = hit.hitNode ? hit.hitNode.key : (hit.hitRibbon ? hit.hitRibbon.key : null);
				canvas.style.cursor = nextKey ? 'pointer' : 'default';
				if (nextKey !== st.hoverKey) {
					st.hoverKey = nextKey;
					drawSankey(canvas, { redrawOnly: true });
				}
				(canvas._showSankeyTip || showSankeyTip)(hit.hitNode, hit.hitRibbon, px, py, rect);
			});
			canvas.addEventListener('click', function(ev) {
				if (ctx.state.topoMode !== 'sankey') return;
				var st = canvas._sankeyState;
				if (!st) return;
				var rect = canvas.getBoundingClientRect();
				var px = ev.clientX - rect.left;
				var py = ev.clientY - rect.top;
				var hit = (canvas._sankeyHitTest || sankeyHitTest)(px, py);
				var nextKey = hit.hitNode ? hit.hitNode.key : (hit.hitRibbon ? hit.hitRibbon.key : null);
				ctx.state.sankeySelectedKey = (nextKey && nextKey !== st.lockedKey) ? nextKey : null;
				st.lockedKey = ctx.state.sankeySelectedKey;
				drawSankey(canvas, { redrawOnly: true });
				syncTopoPauseBadge();
				if (!st.lockedKey && !st.pointerInside)
					flushTopoOnResumeIfReady();
			});
			canvas.addEventListener('touchstart', function(ev) {
				if (ctx.state.topoMode !== 'sankey' || !ev.touches || !ev.touches[0]) return;
				var st = canvas._sankeyState;
				if (!st) return;
				var t0 = ev.touches[0];
				var rect = canvas.getBoundingClientRect();
				var px = t0.clientX - rect.left;
				var py = t0.clientY - rect.top;
				st._touchStart = { x: px, y: py };
				var hit = (canvas._sankeyHitTest || sankeyHitTest)(px, py);
				var nextKey = hit.hitNode ? hit.hitNode.key : (hit.hitRibbon ? hit.hitRibbon.key : null);
				if (nextKey !== st.hoverKey) {
					st.hoverKey = nextKey;
					drawSankey(canvas, { redrawOnly: true });
				}
				(canvas._showSankeyTip || showSankeyTip)(hit.hitNode, hit.hitRibbon, px, py, rect);
			}, { passive: true });
			canvas.addEventListener('touchmove', function(ev) {
				if (ctx.state.topoMode !== 'sankey' || !ev.touches || !ev.touches[0]) return;
				var st = canvas._sankeyState;
				if (!st) return;
				var t0 = ev.touches[0];
				var rect = canvas.getBoundingClientRect();
				var px = t0.clientX - rect.left;
				var py = t0.clientY - rect.top;
				var hit = (canvas._sankeyHitTest || sankeyHitTest)(px, py);
				var nextKey = hit.hitNode ? hit.hitNode.key : (hit.hitRibbon ? hit.hitRibbon.key : null);
				if (nextKey !== st.hoverKey) {
					st.hoverKey = nextKey;
					drawSankey(canvas, { redrawOnly: true });
				}
				(canvas._showSankeyTip || showSankeyTip)(hit.hitNode, hit.hitRibbon, px, py, rect);
			}, { passive: true });
			canvas.addEventListener('touchend', function(ev) {
				if (ctx.state.topoMode !== 'sankey') return;
				var st = canvas._sankeyState;
				if (!st) return;
				var t0 = (ev.changedTouches && ev.changedTouches[0]) ? ev.changedTouches[0] : null;
				var rect = canvas.getBoundingClientRect();
				var px = t0 ? (t0.clientX - rect.left) : (st._touchStart ? st._touchStart.x : 0);
				var py = t0 ? (t0.clientY - rect.top) : (st._touchStart ? st._touchStart.y : 0);
				if (st._touchStart && Math.hypot(px - st._touchStart.x, py - st._touchStart.y) < 18) {
					var hit = (canvas._sankeyHitTest || sankeyHitTest)(px, py);
					var nextKey = hit.hitNode ? hit.hitNode.key : (hit.hitRibbon ? hit.hitRibbon.key : null);
					ctx.state.sankeySelectedKey = (nextKey && nextKey !== st.lockedKey) ? nextKey : null;
					st.lockedKey = ctx.state.sankeySelectedKey;
					st.hoverKey = null;
					drawSankey(canvas, { redrawOnly: true });
					syncTopoPauseBadge();
					(canvas._showSankeyTip || showSankeyTip)(hit.hitNode, hit.hitRibbon, px, py, rect);
					if (!st.lockedKey && !st.pointerInside)
						flushTopoOnResumeIfReady();
				}
			}, { passive: true });
			canvas.addEventListener('mouseleave', function() {
				if (canvas._sankeyTooltip) canvas._sankeyTooltip.style.display = 'none';
				var st = canvas._sankeyState;
				if (st) {
					st.pointerInside = false;
					if (st.hoverKey) {
						st.hoverKey = null;
						if (ctx.state.topoMode === 'sankey') drawSankey(canvas, { redrawOnly: true });
					}
				}
				ctx.state.topoHoverPaused = false;
				if (ctx.state.topoMode === 'sankey') {
					syncTopoPauseBadge();
					flushTopoOnResumeIfReady();
				}
			});
		} else {
			canvas._sankeyHitTest = sankeyHitTest;
			canvas._showSankeyTip = showSankeyTip;
		}

		if (!data.hasNodes) {
			c2d.font = '13px ' + fontSans;
			c2d.fillStyle = subFill;
			c2d.textAlign = 'center';
			var emptyTxt = 'Нет активных потоков для построения диаграммы';
			if (data.idleHiddenCount > 0 && data.baseConnsLen > 0) {
				emptyTxt = 'Все ' + data.idleHiddenCount + ' отфильтрованных потоков имеют 0 bit/s. Нажмите «Показать» ниже.';
			} else if (data.hiddenUnderlayCount > 0 && data.hiddenMgmtCount > 0) {
				emptyTxt = 'Скрыто потоков: инкапсуляция (' + data.hiddenUnderlayCount + ') и служебные (' + data.hiddenMgmtCount + ').';
			} else if (data.hiddenUnderlayCount > 0) {
				emptyTxt = 'Скрыто ' + data.hiddenUnderlayCount + ' underlay-потоков инкапсуляции. Включите «Инкапсуляция».';
			} else if (data.hiddenMgmtCount > 0) {
				emptyTxt = 'Скрыто ' + data.hiddenMgmtCount + ' служебных потоков UI (HTTP). Включите «Служебный (HTTP)».';
			}
			c2d.fillText(emptyTxt, w / 2, h / 2);
		}
	}

function drawSankey(canvas, opts) {
		if (!canvas || !ctx.state.snapshot) return;
		var skState = canvas._sankeyState || { hoverKey: null, lockedKey: ctx.state.sankeySelectedKey || null, pointerInside: false };
		canvas._sankeyState = skState;

		if (opts && opts.redrawOnly && skState.lastModel) {
			var curDpr = window.devicePixelRatio || 1;
			var curW = canvas.clientWidth || 900;
			var curH = canvas.clientHeight || 520;
			var lm = skState.lastModel;
			if ((lm.w !== curW || lm.h !== curH || lm.dpr !== curDpr) && skState.lastData) {
				lm = layoutSankeyGeometry(canvas, skState.lastData);
				skState.lastModel = lm;
			}
			paintSankeyModel(canvas, lm);
			return;
		}

		var model = computeSankeyModel(canvas, opts);
		skState.lastModel = model;
		paintSankeyModel(canvas, model);
	}

		var api = {
			ingestSankeyMap: ingestSankeyMap,
			layoutSankeyGeometry: layoutSankeyGeometry,
			computeSankeyModel: computeSankeyModel,
			paintSankeyModel: paintSankeyModel,
			drawSankey: drawSankey
		};
		Object.assign(env, api);
		return api;
	}
});
