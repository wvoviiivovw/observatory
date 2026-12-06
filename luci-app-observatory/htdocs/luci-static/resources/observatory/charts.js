'use strict';
'require baseclass';
'require observatory.utils as utils';

var chartEmaCache = {};
var chartEmaAccessSeq = 0;
var MAX_CHART_EMA_CACHE = 32;
var sharedResizeObserver = null;
var _cachedObsThemeColors = null;
var _cachedObsThemeKey = '';

function observeCanvasResize(canvas, onResize) {
	if (!canvas || typeof onResize !== 'function') return;
	canvas._smOnResize = onResize;
	if (typeof ResizeObserver !== 'function') return;
	if (!sharedResizeObserver) {
		sharedResizeObserver = new ResizeObserver(function(entries) {
			for (var i = 0; i < entries.length; i++) {
				var el = entries[i] && entries[i].target;
				if (!el) continue;
				if (!el.isConnected) {
					try { sharedResizeObserver.unobserve(el); } catch (_) {}
					continue;
				}
				if (typeof el._smOnResize === 'function') {
					try { el._smOnResize(el); } catch (_) {}
				}
			}
		});
	}
	if (!canvas._smResizeObserved) {
		canvas._smResizeObserved = true;
		try { sharedResizeObserver.observe(canvas); } catch (_) {}
	}
}

function getObsThemeColors() {
	var pal = utils.getChartPalette();
	var themeKey = (typeof utils.getThemeCacheKey === 'function') ? utils.getThemeCacheKey() : '';
	if (_cachedObsThemeColors && _cachedObsThemeKey === themeKey && _cachedObsThemeColors.pal === pal) {
		return _cachedObsThemeColors;
	}
	var root = (typeof document !== 'undefined')
		? (document.querySelector('.sm-wrap') || document.documentElement)
		: null;
	var cs = (root && typeof getComputedStyle === 'function') ? getComputedStyle(root) : null;
	function readVar(name, fallback) {
		if (!cs) return fallback;
		var v = cs.getPropertyValue(name);
		if (v) {
			v = v.trim();
			if (v) return v;
		}
		return fallback;
	}
	_cachedObsThemeKey = themeKey;
	_cachedObsThemeColors = {
		pal: pal,
		dark: !!pal.dark,
		series: pal.series || [],
		line: readVar('--obs-line', pal.grid),
		line2: readVar('--obs-line2', pal.zeroAxis),
		text: readVar('--obs-text', pal.text),
		text2: readVar('--obs-text2', pal.text),
		text3: readVar('--obs-text3', pal.textMuted || pal.text),
		bg1: readVar('--obs-bg1', pal.surface),
		bg2: readVar('--obs-bg2', pal.surfaceOverlay || pal.surface),
		cyan: readVar('--obs-cyan', pal.rx),
		mint: readVar('--obs-mint', pal.tx),
		amber: readVar('--obs-amber', pal.warning),
		red: readVar('--obs-red', pal.danger),
		magenta: readVar('--obs-magenta', pal.violet),
		mono: readVar('--obs-mono', pal.fontMono || 'monospace'),
		sans: readVar('--obs-sans', pal.fontSans || 'sans-serif')
	};
	return _cachedObsThemeColors;
}

function getCachedEmaPoints(allArr, cfg, meta, needCount) {
	var len = allArr.length;
	var firstPt = len ? allArr[0] : null;
	var lastPt = len ? allArr[len - 1] : null;
	var lastTs = lastPt ? (lastPt.ts_ms || lastPt.ts || 0) : 0;
	var lastSeq = lastPt ? (lastPt._seq || 0) : 0;
	var lastRaw = (lastPt && meta && meta.extractRaw) ? meta.extractRaw(lastPt) : null;
	var lastV1 = lastRaw ? lastRaw.v1 : null;
	var lastV2 = lastRaw ? lastRaw.v2 : null;
	var key = String(cfg.id || '_default') + ':' + String(cfg._rangeKey || 'live');
	var cached = chartEmaCache[key];
	if (cached &&
		cached.len === len &&
		cached.firstPt === firstPt &&
		cached.lastPt === lastPt &&
		cached.lastTs === lastTs &&
		cached.lastSeq === lastSeq &&
		cached.lastV1 === lastV1 &&
		cached.lastV2 === lastV2 &&
		cached.needCount === needCount &&
		cached.metric === cfg.metric &&
		cached.iface === (cfg.iface || '') &&
		cached.smoothEma === (cfg.smoothEma || 'off')) {
		cached.lastUsed = ++chartEmaAccessSeq;
		return cached.points;
	}
	var emaLead = Math.min(len, needCount + 20);
	var emaAll = utils.computeEmaSeries(allArr.slice(-emaLead), meta, cfg.smoothEma);
	var points = emaAll.slice(-Math.min(emaAll.length, needCount));
	chartEmaCache[key] = {
		len: len,
		firstPt: firstPt,
		lastPt: lastPt,
		lastTs: lastTs,
		lastSeq: lastSeq,
		lastV1: lastV1,
		lastV2: lastV2,
		needCount: needCount,
		metric: cfg.metric,
		iface: cfg.iface || '',
		smoothEma: cfg.smoothEma || 'off',
		lastUsed: ++chartEmaAccessSeq,
		points: points
	};
	var cacheKeys = Object.keys(chartEmaCache);
	if (cacheKeys.length > MAX_CHART_EMA_CACHE) {
		cacheKeys.sort(function(a, b) {
			return (chartEmaCache[a].lastUsed || 0) - (chartEmaCache[b].lastUsed || 0);
		});
		for (var ei = 0; ei < cacheKeys.length - MAX_CHART_EMA_CACHE; ei++) {
			delete chartEmaCache[cacheKeys[ei]];
		}
	}
	return points;
}

function bindChartClickHandler(canvas) {
	if (!canvas || canvas._smClickBound) return;
	canvas._smClickBound = true;
	canvas.addEventListener('click', function(ev) {
		var cb = canvas._smOnPointClick;
		var st = canvas._smChartState;
		if (typeof cb !== 'function' || !st || !st.cfg) return;
		var pts = st.points || [];
		var pt = null;
		if (pts.length >= 2) {
			var rect = canvas.getBoundingClientRect();
			var mx = ev.clientX - rect.left;
			var padL = (st && st.padL) || utils.CHART_PAD_L;
			var plotW = Math.max(80, rect.width - padL - utils.CHART_PAD_R);
			var rel = (mx - padL) / plotW;
			if (rel < -0.02 || rel > 1.02) return;
			var idx = utils.getChartIndexAtRel(rel, pts.length, st.cfg.historyLen, st.isSliding, st.phase);
			pt = pts[idx] || null;
		} else if (pts.length === 1) {
			pt = pts[0];
		}
		cb(pt, st.cfg, ev);
	});
}

function fmtTipTimestamp(pt, range) {
	if (!pt) return '';
	var tsMs = Number(pt.ts_ms) || (pt.ts ? Number(pt.ts) * 1000 : 0);
	if (tsMs > 0 && range) {
		try {
			var d = new Date(tsMs);
			if (!isNaN(d.getTime())) {
				if (range === '7d' || range === '30d') {
					return d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
				}
				if (range === '1h' || range === '24h') {
					return d.toLocaleString('ru-RU', { hour: '2-digit', minute: '2-digit' });
				}
				return d.toLocaleString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
			}
		} catch (e) {}
	}
	return pt.time || pt.label || '';
}

function formatHoverTooltip(pt, chartCfg, opts) {
	if (!pt) return '';
	var cfg = utils.normalizeChartCfg(chartCfg);
	var meta = utils.getMetricMeta(cfg);
	var raw = meta.extractRaw(pt);
	var obs = getObsThemeColors();
	var range = (opts && opts.range) || cfg._rangeKey || 'live';
	var tsLabel = fmtTipTimestamp(pt, range);
	var html = '<div class="tt">' + utils.esc(tsLabel) + '</div>';

	if (cfg.metric === 'traffic') {
		var rxTxt = meta.fmtVal(raw.v1);
		var txTxt = meta.fmtVal(raw.v2);
		var hasBucketBytes = (pt.rx_bytes != null || pt.tx_bytes != null) && range !== 'live';
		html += '<div class="rx">RX ' + utils.esc(rxTxt) + (hasBucketBytes ? (' · ' + utils.esc(utils.fmtBytes(pt.rx_bytes || 0))) : '') + '</div>';
		html += '<div class="tx">TX ' + utils.esc(txTxt) + (hasBucketBytes ? (' · ' + utils.esc(utils.fmtBytes(pt.tx_bytes || 0))) : '') + '</div>';
	} else if (cfg.metric === 'system') {
		var loadTxt = (pt.load != null && isFinite(Number(pt.load))) ? Number(pt.load).toFixed(2) : String(pt.load != null ? pt.load : '—');
		html += '<div class="rx" style="color:' + utils.esc(meta.col1) + ';">CPU ' + utils.esc(meta.fmtVal(raw.v1)) + '</div>' +
			'<div class="tx" style="color:' + utils.esc(meta.col2) + ';">RAM ' + utils.esc(meta.fmtVal(raw.v2)) + '</div>' +
			'<div class="tt">Load ' + utils.esc(loadTxt) + '</div>';
	} else if (cfg.metric === 'conntrack') {
		var ctMax = Number(pt.conntrack_max) || 0;
		var ctPctTxt = ctMax > 0 ? (' (' + Math.round(((raw.v1 || 0) / ctMax) * 100) + '% из ' + ctMax + ')') : '';
		html += '<div style="color:' + utils.esc(meta.col1) + ';">' + utils.esc((opts && opts.singleLabel) || 'Потоки') + ' ' + utils.esc(meta.fmtVal(raw.v1) + ctPctTxt) + '</div>';
	} else if (cfg.metric === 'rtt') {
		html += '<div class="rx" style="color:' + utils.esc(meta.col1) + ';">Ping RTT ' + utils.esc(meta.fmtVal(raw.v1)) + '</div>';
	} else {
		html += '<div class="rx" style="color:' + utils.esc(meta.col1) + ';">' + utils.esc(meta.lbl1) + ' ' + utils.esc(meta.fmtVal(raw.v1)) + '</div>' +
			'<div class="tx" style="color:' + utils.esc(meta.col2) + ';">' + utils.esc(meta.lbl2) + ' ' + utils.esc(meta.fmtVal(raw.v2)) + '</div>' +
			'<div class="tt">' + utils.esc(meta.lblSum) + ' ' + utils.esc(meta.fmtVal((raw.v1 || 0) + (raw.v2 || 0))) + '</div>';
	}

	var hasClick = !!(opts && (typeof opts.onPointClick === 'function' || typeof opts.onClick === 'function' || opts.hasClick));
	if (hasClick && !opts.hideClickHint) {
		html += '<div class="tt" style="margin-top:3px;border-top:1px dashed ' + utils.esc(obs.line2) + ';padding-top:2px;">клик по графику — к деталям</div>';
	}
	return html;
}

function drawConfigurableChart(canvas, allPoints, chartCfg, hoverIdx, animPhase, qosLimits, opts) {
	if (!canvas) return;

	var ov = canvas._smHistoryOverride;
	var useOverride = !!(ov && ov.range && ov.range !== 'live');
	var effectivePoints = useOverride ? (ov.points || []) : allPoints;
	var effectiveAnimPhase = useOverride ? null : animPhase;
	var effectiveOpts = opts;
	if (useOverride && ov.opts) effectiveOpts = ov.opts;

	var cb = effectiveOpts && (typeof effectiveOpts.onPointClick === 'function'
		? effectiveOpts.onPointClick
		: (typeof effectiveOpts.onClick === 'function' ? effectiveOpts.onClick : null));
	if (cb) {
		canvas._smOnPointClick = cb;
		canvas.style.cursor = 'pointer';
		bindChartClickHandler(canvas);
	} else if (effectiveOpts && effectiveOpts.onPointClick === null) {
		canvas._smOnPointClick = null;
		canvas.style.cursor = '';
	}

	var dpr = window.devicePixelRatio || 1;
	var w = canvas.clientWidth || 560;
	var h = canvas.clientHeight || 225;
	if (!w) return;
	if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
		canvas.width = Math.round(w * dpr);
		canvas.height = Math.round(h * dpr);
	}
	var ctx = canvas.getContext('2d');
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	ctx.clearRect(0, 0, w, h);

	var obs = getObsThemeColors();
	var pal = obs.pal;
	var fontMono = obs.mono;
	var fontSans = obs.sans;
	var textColor = obs.text3;
	var gridColor = obs.line;
	var zeroAxisColor = obs.line2;

	var cfg = utils.normalizeChartCfg(chartCfg);
	if (useOverride) {
		cfg = Object.assign({}, cfg, {
			_rangeKey: ov.range,
			historyLen: Math.max(2, effectivePoints.length || 2)
		});
	} else {
		cfg = Object.assign({}, cfg, { _rangeKey: 'live' });
	}
	var meta = utils.getMetricMeta(cfg);
	var winLen = cfg.historyLen;
	var seriesMode = cfg.series;
	if (meta.isSingle) seriesMode = 'rx';
	else if (cfg.metric === 'system' && seriesMode === 'total') seriesMode = 'both';
	var styleMode = cfg.style;
	var scaleMode = cfg.scaleMode;
	if (meta.isSingle && scaleMode === 'mirror') scaleMode = 'linear';
	var fixedScale = (cfg.metric === 'traffic' && scaleMode !== 'log') ? (Number(cfg.scaleMaxBps) || 0) : 0;

	var padR = utils.CHART_PAD_R, padT = utils.CHART_PAD_T, padB = utils.CHART_PAD_B;
	var plotH = Math.max(60, h - padT - padB);

	var allArr = Array.isArray(effectivePoints) ? effectivePoints : [];
	var hasAnim = (effectiveAnimPhase != null && isFinite(Number(effectiveAnimPhase)) && allArr.length >= 2);
	var phase = hasAnim ? Math.max(-0.35, Math.min(1, Number(effectiveAnimPhase))) : 1;
	var isSliding = hasAnim && allArr.length >= 2;

	var needCount = (hasAnim && allArr.length > winLen) ? (winLen + 1) : Math.min(allArr.length, winLen);
	var points = getCachedEmaPoints(allArr, cfg, meta, needCount);

	var targetMaxV = meta.minFloor || 10;
	if (cfg.metric === 'system') {
		targetMaxV = 100;
		for (var si = 0; si < points.length; si++) {
			if (points[si].has1 && points[si].v1 > targetMaxV) targetMaxV = points[si].v1;
			if (points[si].has2 && points[si].v2 > targetMaxV) targetMaxV = points[si].v2;
		}
	} else if (fixedScale > 0) {
		targetMaxV = fixedScale;
	} else {
		var dataMax = 0;
		for (var i = 0; i < points.length; i++) {
			var p = points[i];
			var a1 = p.has1 ? p.v1 : 0;
			var a2 = p.has2 ? p.v2 : 0;
			if (scaleMode === 'mirror') {
				if (seriesMode !== 'tx' && a1 > dataMax) dataMax = a1;
				if (seriesMode !== 'rx' && a2 > dataMax) dataMax = a2;
			} else if (seriesMode === 'rx') {
				if (a1 > dataMax) dataMax = a1;
			} else if (seriesMode === 'tx') {
				if (a2 > dataMax) dataMax = a2;
			} else if (seriesMode === 'total') {
				if (p.vSum > dataMax) dataMax = p.vSum;
			} else {
				if (a1 > dataMax) dataMax = a1;
				if (a2 > dataMax) dataMax = a2;
			}
		}
		targetMaxV = Math.max(meta.minFloor || 10, dataMax * 1.15);
	}

	var cacheKey = cfg.id + ':' + cfg._rangeKey + ':' + cfg.metric + ':' + scaleMode + ':' + seriesMode;
	var maxV = targetMaxV;
	var nowSmoothTs = (typeof performance !== 'undefined' && performance && typeof performance.now === 'function')
		? performance.now()
		: Date.now();
	var prevSmoothTs = canvas._smScaleSmoothTs || 0;
	canvas._smScaleSmoothTs = nowSmoothTs;
	if (hasAnim && fixedScale === 0 && cfg.metric !== 'system') {
		var prevMax = utils.chartScaleSmoothCache[cacheKey];
		if (prevMax != null && isFinite(prevMax) && prevMax > 0) {
			var dtMs = prevSmoothTs > 0 ? Math.max(4, Math.min(200, nowSmoothTs - prevSmoothTs)) : 16.67;
			var tauMs = (targetMaxV > prevMax) ? 220 : 420;
			var alpha = 1 - Math.exp(-dtMs / tauMs);
			maxV = prevMax + (targetMaxV - prevMax) * alpha;
			if (Math.abs(targetMaxV - maxV) / Math.max(1e-9, maxV) < 0.002)
				maxV = targetMaxV;
		}
	}
	utils.chartScaleSmoothCache[cacheKey] = maxV;

	var logRef = (cfg.metric === 'traffic') ? 125 : 1;
	var toLog = function(v) { return Math.log10(1 + Math.max(0, v) / logRef); };
	var fromLog = function(lv) { return logRef * (Math.pow(10, lv) - 1); };
	var logMax = Math.max(toLog(meta.minFloor || 10), toLog(maxV));

	ctx.font = '10px ' + fontMono;
	var yTickLabels = [];
	var maxMeasuredLblW = 0;
	for (var gMeas = 0; gMeas <= 4; gMeas++) {
		var tickLbl = '';
		if (scaleMode === 'mirror') {
			if (gMeas === 0) tickLbl = meta.fmtVal(maxV);
			else if (gMeas === 1) tickLbl = meta.fmtVal(maxV / 2);
			else if (gMeas === 2) tickLbl = '0';
			else if (gMeas === 3) tickLbl = meta.fmtVal(maxV / 2);
			else tickLbl = meta.fmtVal(maxV);
		} else if (scaleMode === 'log') {
			tickLbl = meta.fmtVal(fromLog(logMax * (1 - gMeas / 4)));
		} else {
			tickLbl = meta.fmtVal(maxV * (1 - gMeas / 4));
		}
		yTickLabels.push(tickLbl);
		var measW = ctx.measureText(tickLbl).width || 0;
		if (measW > maxMeasuredLblW) maxMeasuredLblW = measW;
	}
	var neededPadL = Math.max(utils.CHART_PAD_L, Math.ceil((maxMeasuredLblW + 14) / 8) * 8);
	var padKey = cfg.id + ':' + cfg.metric + ':' + scaleMode + ':' + w;
	if (!canvas._smStablePadL || canvas._smStablePadKey !== padKey) {
		canvas._smStablePadKey = padKey;
		canvas._smStablePadL = neededPadL;
	} else if (neededPadL > canvas._smStablePadL) {
		canvas._smStablePadL = neededPadL;
	}
	var padL = canvas._smStablePadL;
	var plotW = Math.max(80, w - padL - padR);
	canvas._smChartState = { points: points, cfg: cfg, isSliding: isSliding, phase: phase, range: cfg._rangeKey, padL: padL };

	var halfH = plotH / 2;
	var zeroY = padT + halfH;

	function valToY(v, isDownMirror) {
		var val = Math.max(0, Number(v) || 0);
		if (scaleMode === 'mirror') {
			var ratioM = Math.min(1, val / maxV);
			return isDownMirror ? (zeroY + ratioM * halfH) : (zeroY - ratioM * halfH);
		}
		if (scaleMode === 'log') {
			var ratioL = Math.min(1, toLog(val) / logMax);
			return padT + plotH - ratioL * plotH;
		}
		var ratio = Math.min(1, val / maxV);
		return padT + plotH - ratio * plotH;
	}

	ctx.font = '10px ' + fontMono;
	ctx.textAlign = 'right';
	ctx.textBaseline = 'middle';
	for (var g = 0; g <= 4; g++) {
		var rawY = padT + (plotH * g) / 4;
		var y = (dpr === 1) ? (Math.round(rawY) + 0.5) : rawY;
		var isZeroLine = (scaleMode === 'mirror' && g === 2);
		ctx.strokeStyle = isZeroLine ? zeroAxisColor : gridColor;
		ctx.lineWidth = isZeroLine ? 1.25 : 1;
		ctx.beginPath();
		ctx.moveTo(padL, y);
		ctx.lineTo(padL + plotW, y);
		ctx.stroke();

		var lblTxt = yTickLabels[g];
		ctx.fillStyle = textColor;
		ctx.fillText(lblTxt, padL - 7, rawY);
	}

	if (points.length < 2) {
		ctx.font = '12px ' + fontSans;
		ctx.fillStyle = textColor;
		ctx.textAlign = 'center';
		ctx.textBaseline = 'middle';
		var waitLbl = useOverride
			? ('Ожидание накопления интервалов (' + ov.range + ')')
			: ('Сбор телеметрии (' + (meta.isSystemMetric ? meta.lbl1 : (cfg.iface || 'ALL_SUM')) + ')...');
		ctx.fillText(waitLbl, padL + plotW / 2, padT + plotH / 2);
		return;
	}

	var xs = [];
	var dxSlide = plotW / Math.max(1, winLen - 1);
	if (isSliding) {
		var anchorIdx = points.length - 2;
		for (var xi = 0; xi < points.length; xi++) {
			xs.push(padL + plotW - (anchorIdx - xi + phase) * dxSlide);
		}
	} else {
		var anchorStatic = points.length - 1;
		for (var xi2 = 0; xi2 < points.length; xi2++) {
			xs.push(padL + plotW - (anchorStatic - xi2) * dxSlide);
		}
	}

	function drawMonotoneSegment(rx, ry, baseY, stroke, fill) {
		var n = rx.length;
		if (n === 0) return;
		if (n === 1) {
			ctx.beginPath();
			ctx.arc(rx[0], ry[0], 2.5, 0, Math.PI * 2);
			ctx.fillStyle = stroke;
			ctx.fill();
			return;
		}
		ctx.beginPath();
		ctx.moveTo(rx[0], ry[0]);
		if (styleMode === 'step') {
			for (var k = 1; k < n; k++) {
				ctx.lineTo(rx[k], ry[k - 1]);
				ctx.lineTo(rx[k], ry[k]);
			}
		} else if ((styleMode === 'smooth_area' || styleMode === 'smooth_line') && n >= 3) {
			var d = [];
			for (var s = 0; s < n - 1; s++) {
				var dx = rx[s + 1] - rx[s];
				d.push(dx > 1e-6 ? (ry[s + 1] - ry[s]) / dx : 0);
			}
			var m = new Array(n);
			m[0] = d[0];
			m[n - 1] = d[n - 2];
			for (var s2 = 1; s2 < n - 1; s2++) {
				if (d[s2 - 1] * d[s2] <= 0) m[s2] = 0;
				else m[s2] = (d[s2 - 1] + d[s2]) * 0.5;
			}
			for (var s3 = 0; s3 < n - 1; s3++) {
				if (Math.abs(d[s3]) < 1e-9) {
					m[s3] = 0;
					m[s3 + 1] = 0;
				} else {
					var a = m[s3] / d[s3];
					var b = m[s3 + 1] / d[s3];
					var sq = a * a + b * b;
					if (sq > 9) {
						var tau = 3 / Math.sqrt(sq);
						m[s3] = tau * a * d[s3];
						m[s3 + 1] = tau * b * d[s3];
					}
				}
			}
			for (var s4 = 0; s4 < n - 1; s4++) {
				var hSeg = (rx[s4 + 1] - rx[s4]) / 3;
				var cp1y = Math.max(padT, Math.min(padT + plotH, ry[s4] + m[s4] * hSeg));
				var cp2y = Math.max(padT, Math.min(padT + plotH, ry[s4 + 1] - m[s4 + 1] * hSeg));
				ctx.bezierCurveTo(rx[s4] + hSeg, cp1y, rx[s4 + 1] - hSeg, cp2y, rx[s4 + 1], ry[s4 + 1]);
			}
		} else {
			for (var l = 1; l < n; l++) {
				ctx.lineTo(rx[l], ry[l]);
			}
		}
		ctx.strokeStyle = stroke;
		ctx.lineWidth = useOverride ? 1.5 : 1.75;
		ctx.stroke();

		if (styleMode === 'area' || styleMode === 'smooth_area') {
			ctx.lineTo(rx[n - 1], baseY);
			ctx.lineTo(rx[0], baseY);
			ctx.closePath();
			ctx.fillStyle = fill;
			ctx.fill();
		}
	}

	function plotSeries(kind, stroke, fill, isDownMirror) {
		var baseY = (scaleMode === 'mirror') ? zeroY : (padT + plotH);
		var runX = [];
		var runY = [];
		for (var idx = 0; idx < points.length; idx++) {
			var p = points[idx];
			var valid = (kind === 'v1') ? p.has1 : ((kind === 'v2') ? p.has2 : (p.has1 || p.has2));
			if (valid) {
				var val = (kind === 'v1') ? p.v1 : ((kind === 'v2') ? p.v2 : p.vSum);
				runX.push(xs[idx]);
				runY.push(valToY(val, isDownMirror));
			} else if (runX.length > 0) {
				drawMonotoneSegment(runX, runY, baseY, stroke, fill);
				runX = [];
				runY = [];
			}
		}
		if (runX.length > 0)
			drawMonotoneSegment(runX, runY, baseY, stroke, fill);
	}

	ctx.save();
	ctx.beginPath();
	ctx.rect(padL, padT - 1, plotW, plotH + 2);
	ctx.clip();

	var col1 = (cfg.metric === 'traffic' || cfg.metric === 'pps') ? pal.rx : meta.col1;
	var fill1 = (cfg.metric === 'traffic' || cfg.metric === 'pps') ? utils.colorWithAlpha(col1, pal.dark ? 0.11 : 0.12) : meta.fill1;
	var col2 = (cfg.metric === 'traffic' || cfg.metric === 'pps') ? pal.tx : meta.col2;
	var fill2 = (cfg.metric === 'traffic' || cfg.metric === 'pps') ? utils.colorWithAlpha(col2, pal.dark ? 0.09 : 0.09) : meta.fill2;
	var colSum = meta.colSum || pal.total;
	var fillSum = meta.fillSum || pal.totalFill;

	if (scaleMode === 'mirror') {
		if (seriesMode !== 'tx')
			plotSeries('v1', col1, fill1, false);
		if (seriesMode !== 'rx' && !meta.isSingle)
			plotSeries('v2', col2, fill2, true);
	} else {
		if (seriesMode === 'both' || seriesMode === 'rx')
			plotSeries('v1', col1, fill1, false);
		if ((seriesMode === 'both' || seriesMode === 'tx') && !meta.isSingle)
			plotSeries('v2', col2, fill2, false);
		if (seriesMode === 'total' && !meta.isSingle)
			plotSeries('vSum', colSum, fillSum, false);
	}

	if (!useOverride && cfg.metric === 'traffic' && qosLimits && (qosLimits.dlBps > 0 || qosLimits.ulBps > 0)) {
		var drawLimitLine = function(bpsVal, color, lbl, isDownMirror) {
			if (!bpsVal || bpsVal <= 0 || bpsVal > maxV) return;
			var ly = valToY(bpsVal, isDownMirror);
			ctx.save();
			ctx.globalAlpha = 0.85;
			ctx.strokeStyle = color;
			ctx.lineWidth = 1.2;
			ctx.setLineDash([5, 4]);
			ctx.beginPath();
			ctx.moveTo(padL, ly);
			ctx.lineTo(padL + plotW, ly);
			ctx.stroke();
			ctx.setLineDash([]);
			ctx.font = '9.5px ' + fontMono;
			ctx.fillStyle = color;
			ctx.textAlign = 'right';
			ctx.textBaseline = isDownMirror ? 'top' : 'bottom';
			var txtY = isDownMirror ? Math.min(padT + plotH - 12, ly + 2) : Math.max(padT + 11, ly - 2);
			ctx.fillText(lbl, padL + plotW - 4, txtY);
			ctx.restore();
		};
		var dlB = Number(qosLimits.dlBps) || 0;
		var ulB = Number(qosLimits.ulBps) || 0;
		if (scaleMode !== 'mirror' && seriesMode === 'both' && dlB > 0 && ulB === dlB) {
			drawLimitLine(dlB, pal.warning, 'QoS ' + utils.fmtBitsSpeed(dlB), false);
		} else {
			if (seriesMode !== 'tx' && dlB > 0)
				drawLimitLine(dlB, col1, 'QoS ↓ ' + utils.fmtBitsSpeed(dlB), false);
			if (seriesMode !== 'rx' && ulB > 0)
				drawLimitLine(ulB, col2, 'QoS ↑ ' + utils.fmtBitsSpeed(ulB), scaleMode === 'mirror');
		}
	}

	ctx.restore();

	ctx.save();
	ctx.beginPath();
	ctx.rect(padL - 2, padT + plotH, plotW + 4, padB);
	ctx.clip();
	ctx.fillStyle = textColor;
	ctx.font = '10px ' + fontMono;
	ctx.textBaseline = 'top';
	var minGap = 14;
	var plotLeft = padL;
	var plotRight = padL + plotW;
	var labelY = padT + plotH + 6;
	var lastLabelRight = -Infinity;
	var sampleTime = (points[points.length - 1] && points[points.length - 1].time) ||
		(points[0] && points[0].time) || '00:00:00';
	var sampleW = ctx.measureText(String(sampleTime)).width || 48;
	var maxLabels = Math.max(2, Math.floor(plotW / Math.max(68, sampleW + minGap)));
	var stepIdx = Math.max(1, Math.ceil(points.length / maxLabels));
	if (isSliding) {
		var minStepSlide = Math.max(1, Math.ceil((sampleW + minGap) / Math.max(1e-3, dxSlide)));
		var slideStep = Math.max(stepIdx, minStepSlide);
		ctx.textAlign = 'center';
		for (var k = 0; k < points.length; k++) {
			var seqVal = (points[k]._seq != null) ? points[k]._seq : k;
			if (seqVal % slideStep !== 0) continue;
			var lblSlide = String(points[k].time || '');
			if (!lblSlide) continue;
			var txSlide = xs[k];
			var lwSlide = ctx.measureText(lblSlide).width || 0;
			var leftSlide = txSlide - lwSlide / 2;
			var rightSlide = txSlide + lwSlide / 2;
			if (leftSlide < plotLeft || rightSlide > plotRight) continue;
			if (leftSlide < lastLabelRight + minGap) continue;
			ctx.fillText(lblSlide, txSlide, labelY);
			lastLabelRight = rightSlide;
		}
	} else {
		var lastLbl = String((points[points.length - 1] && points[points.length - 1].time) || '');
		var lastW = lastLbl ? (ctx.measureText(lastLbl).width || 0) : 0;
		var reservedRight = lastLbl ? (plotRight - lastW - minGap) : plotRight;
		var spanPx = Math.abs(xs[points.length - 1] - xs[0]);
		var avgDx = points.length > 1 ? Math.max(1e-3, spanPx / (points.length - 1)) : plotW;
		var minStepStat = Math.max(1, Math.ceil((sampleW + minGap) / avgDx));
		var statStep = Math.max(stepIdx, minStepStat);
		for (var k2 = 0; k2 < points.length - 1; k2 += statStep) {
			var lblStat = String(points[k2].time || '');
			if (!lblStat) continue;
			var txStat = xs[k2];
			var lwStat = ctx.measureText(lblStat).width || 0;
			var alignStat = 'center';
			var drawXStat = txStat;
			var leftStat = txStat - lwStat / 2;
			var rightStat = txStat + lwStat / 2;
			if (leftStat < plotLeft) {
				if (txStat < plotLeft) continue;
				alignStat = 'left';
				drawXStat = plotLeft;
				leftStat = plotLeft;
				rightStat = plotLeft + lwStat;
			}
			if (leftStat < plotLeft || rightStat > reservedRight) continue;
			if (leftStat < lastLabelRight + minGap) continue;
			ctx.textAlign = alignStat;
			ctx.fillText(lblStat, drawXStat, labelY);
			lastLabelRight = rightStat;
		}
		if (lastLbl) {
			var drawXLast = Math.min(plotRight, xs[points.length - 1]);
			var leftLast = drawXLast - lastW;
			if (leftLast >= plotLeft && drawXLast <= plotRight && leftLast >= lastLabelRight + minGap) {
				ctx.textAlign = 'right';
				ctx.fillText(lastLbl, drawXLast, labelY);
			}
		}
	}
	ctx.restore();

	if (hoverIdx != null && hoverIdx >= 0 && hoverIdx < points.length) {
		var hx = xs[hoverIdx];
		ctx.save();
		ctx.strokeStyle = utils.colorWithAlpha(col1, 0.48);
		ctx.lineWidth = 1;
		ctx.beginPath();
		ctx.moveTo(hx, padT);
		ctx.lineTo(hx, padT + plotH);
		ctx.stroke();
		ctx.restore();

		var hpt = points[hoverIdx];
		var drawDot = function(val, color, isDownMirror) {
			var hy = valToY(val, isDownMirror);
			ctx.beginPath();
			ctx.arc(hx, hy, 3.6, 0, Math.PI * 2);
			ctx.fillStyle = color;
			ctx.fill();
			ctx.lineWidth = 1.5;
			ctx.strokeStyle = obs.bg1;
			ctx.stroke();
		};
		if (scaleMode === 'mirror') {
			if (seriesMode !== 'tx' && hpt.has1) drawDot(hpt.v1, col1, false);
			if (seriesMode !== 'rx' && !meta.isSingle && hpt.has2) drawDot(hpt.v2, col2, true);
		} else {
			if ((seriesMode === 'both' || seriesMode === 'rx') && hpt.has1) drawDot(hpt.v1, col1, false);
			if ((seriesMode === 'both' || seriesMode === 'tx') && !meta.isSingle && hpt.has2) drawDot(hpt.v2, col2, false);
			if (seriesMode === 'total' && !meta.isSingle && (hpt.has1 || hpt.has2)) drawDot(hpt.vSum, colSum, false);
		}
	}
}

function drawHistoryBarChart(canvas, series, hoverIdx) {
	if (!canvas) return;
	var dpr = window.devicePixelRatio || 1;
	var w = canvas.clientWidth || 680;
	var h = canvas.clientHeight || 175;
	if (!w) return;
	if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
		canvas.width = Math.round(w * dpr);
		canvas.height = Math.round(h * dpr);
	}
	var ctx = canvas.getContext('2d');
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	ctx.clearRect(0, 0, w, h);

	var obs = getObsThemeColors();
	var pal = obs.pal;
	var fontMono = obs.mono;
	var fontSans = obs.sans;
	var textColor = obs.text3;
	var gridColor = obs.line;

	var list = Array.isArray(series) ? series : [];
	var padR = 14, padT = 12, padB = 24;
	var plotH = Math.max(50, h - padT - padB);

	var maxV = 1024;
	list.forEach(function(pt) {
		var rx = Number(pt.rx_bytes != null ? pt.rx_bytes : (pt.rx || 0)) || 0;
		var tx = Number(pt.tx_bytes != null ? pt.tx_bytes : (pt.tx || 0)) || 0;
		if (rx > maxV) maxV = rx;
		if (tx > maxV) maxV = tx;
	});
	maxV *= 1.12;

	ctx.font = '10px ' + fontMono;
	var histLbls = [];
	var maxHistLblW = 0;
	for (var gMeas = 0; gMeas <= 4; gMeas++) {
		var hLbl = utils.fmtBytes(maxV * (1 - gMeas / 4));
		histLbls.push(hLbl);
		var hw = ctx.measureText(hLbl).width || 0;
		if (hw > maxHistLblW) maxHistLblW = hw;
	}
	var padL = Math.max(utils.CHART_PAD_L, Math.ceil(maxHistLblW) + 14);
	var plotW = Math.max(80, w - padL - padR);
	canvas._smHistoryPadL = padL;

	ctx.font = '10px ' + fontMono;
	ctx.textAlign = 'right';
	ctx.textBaseline = 'middle';
	for (var g = 0; g <= 4; g++) {
		var rawY = padT + (plotH * g) / 4;
		var y = (dpr === 1) ? (Math.round(rawY) + 0.5) : rawY;
		ctx.strokeStyle = gridColor;
		ctx.lineWidth = 1;
		ctx.beginPath();
		ctx.moveTo(padL, y);
		ctx.lineTo(padL + plotW, y);
		ctx.stroke();
		ctx.fillStyle = textColor;
		ctx.fillText(histLbls[g], padL - 6, rawY);
	}

	if (!list.length) {
		ctx.font = '12px ' + fontSans;
		ctx.fillStyle = textColor;
		ctx.textAlign = 'center';
		ctx.textBaseline = 'middle';
		ctx.fillText('Нет накопленных данных за выбранный период', padL + plotW / 2, padT + plotH / 2);
		return;
	}

	var slotW = plotW / list.length;
	var barPairW = Math.max(4, Math.min(28, slotW * 0.72));
	var barW = Math.max(2, (barPairW - 2) / 2);

	for (var i = 0; i < list.length; i++) {
		var pt = list[i];
		var rx = Number(pt.rx_bytes != null ? pt.rx_bytes : (pt.rx || 0)) || 0;
		var tx = Number(pt.tx_bytes != null ? pt.tx_bytes : (pt.tx || 0)) || 0;
		var cx = padL + slotW * (i + 0.5);

		if (hoverIdx === i) {
			ctx.save();
			ctx.fillStyle = utils.colorWithAlpha(pal.rx, 0.14);
			ctx.fillRect(padL + slotW * i, padT, slotW, plotH);
			ctx.restore();
		}

		var rxH = rx > 0 ? Math.max(2, (rx / maxV) * plotH) : 0;
		var txH = tx > 0 ? Math.max(2, (tx / maxV) * plotH) : 0;

		if (rxH > 0) {
			ctx.fillStyle = pal.rx;
			ctx.fillRect(cx - barW - 1, padT + plotH - rxH, barW, rxH);
		}
		if (txH > 0) {
			ctx.fillStyle = pal.tx;
			ctx.fillRect(cx + 1, padT + plotH - txH, barW, txH);
		}
	}

	ctx.save();
	ctx.beginPath();
	ctx.rect(padL - 2, padT + plotH, plotW + 4, padB);
	ctx.clip();
	ctx.fillStyle = textColor;
	ctx.font = '10px ' + fontMono;
	ctx.textBaseline = 'top';
	var histMinGap = 14;
	var histPlotLeft = padL;
	var histPlotRight = padL + plotW;
	var histLabelY = padT + plotH + 6;
	var histLastRight = -Infinity;
	var maxLabels = Math.max(2, Math.floor(plotW / 68));
	var step = Math.max(1, Math.ceil(list.length / maxLabels));
	for (var k = 0; k < list.length; k += step) {
		var lbl = list[k].label || list[k].time || '';
		if (!lbl && list[k].ts) lbl = utils.fmtTimeClock(list[k].ts * 1000).slice(0, 5);
		var lblStr = String(lbl || '');
		if (!lblStr) continue;
		var cxLbl = padL + slotW * (k + 0.5);
		var lwHist = ctx.measureText(lblStr).width || 0;
		var alignHist = 'center';
		var drawXHist = cxLbl;
		var leftHist = cxLbl - lwHist / 2;
		var rightHist = cxLbl + lwHist / 2;
		if (leftHist < histPlotLeft) {
			alignHist = 'left';
			drawXHist = histPlotLeft;
			leftHist = histPlotLeft;
			rightHist = histPlotLeft + lwHist;
		} else if (rightHist > histPlotRight) {
			alignHist = 'right';
			drawXHist = histPlotRight;
			leftHist = histPlotRight - lwHist;
			rightHist = histPlotRight;
		}
		if (leftHist < histPlotLeft || rightHist > histPlotRight) continue;
		if (leftHist < histLastRight + histMinGap) continue;
		ctx.textAlign = alignHist;
		ctx.fillText(lblStr, drawXHist, histLabelY);
		histLastRight = rightHist;
	}
	ctx.restore();
}

return baseclass.extend({
	drawConfigurableChart: drawConfigurableChart,
	drawHistoryBarChart: drawHistoryBarChart,
	formatHoverTooltip: formatHoverTooltip,
	getObsThemeColors: getObsThemeColors,
	observeCanvasResize: observeCanvasResize
});
