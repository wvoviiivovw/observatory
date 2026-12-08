'use strict';
'require baseclass';
'require ui';
'require observatory.api as api';
'require observatory.truba_api as truba_api';
'require observatory.utils as utils';
'require observatory.icons as icons';

var DNS_RCODE_MAP = {
	'0': { label: 'NOERROR', tone: 'ok' },
	'1': { label: 'FORMERR', tone: 'crit' },
	'2': { label: 'SERVFAIL', tone: 'crit' },
	'3': { label: 'NXDOMAIN', tone: 'warn' },
	'4': { label: 'NOTIMP', tone: 'warn' },
	'5': { label: 'REFUSED', tone: 'crit' }
};

function formatDnsStatusMeta(d) {
	if (!d || typeof d !== 'object')
		return { label: 'ERROR', tone: 'crit' };
	var raw = (d.status != null && d.status !== '') ? String(d.status).trim() : '';
	var low = raw.toLowerCase();
	if (low === 'ok' || low === 'noerror' || low === '0' || low === 'rcode_0')
		return { label: 'NOERROR', tone: 'ok' };
	var rcMatch = low.match(/^rcode_(\d+)$/);
	if (rcMatch) {
		var rc = rcMatch[1];
		if (DNS_RCODE_MAP[rc]) return DNS_RCODE_MAP[rc];
		return { label: 'RCODE ' + rc, tone: rc === '0' ? 'ok' : 'warn' };
	}
	if (/^\d+$/.test(low)) {
		if (DNS_RCODE_MAP[low]) return DNS_RCODE_MAP[low];
		return { label: 'RCODE ' + low, tone: low === '0' ? 'ok' : 'warn' };
	}
	if (low === 'nxdomain')
		return { label: 'NXDOMAIN', tone: 'warn' };
	if (low === 'servfail' || low === 'refused' || low === 'formerr' || low === 'error' || low === 'timeout')
		return { label: raw.toUpperCase(), tone: 'crit' };
	if (raw)
		return { label: raw.toUpperCase(), tone: d.ok ? 'ok' : 'warn' };
	return { label: d.ok ? 'NOERROR' : 'ERROR', tone: d.ok ? 'ok' : 'crit' };
}

function formatIsoShort(val) {
	if (!val) return '—';
	var s = String(val).trim();
	if (!s || s === '0001-01-01T00:00:00Z') return '—';
	var ts = Date.parse(s);
	if (!isFinite(ts)) {
		var num = Number(s);
		if (isFinite(num) && num > 0) ts = num < 1e12 ? num * 1000 : num;
	}
	if (!isFinite(ts) || ts <= 0) return s;
	var d = new Date(ts);
	var pad = function(n) { return n < 10 ? ('0' + n) : String(n); };
	return pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear() + ' ' +
		pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

function formatExpireDate(val) {
	var n = Number(val);
	if (!isFinite(n) || n <= 0) return '';
	var ts = n < 1e12 ? n * 1000 : n;
	var d = new Date(ts);
	if (!isFinite(d.getTime())) return '';
	var pad = function(x) { return x < 10 ? ('0' + x) : String(x); };
	return pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear();
}

function drawProxyLiveChart(canvas, history, hoverIdx, animPhase) {
	if (!canvas) return;
	var dpr = (typeof window !== 'undefined' && window.devicePixelRatio) ? window.devicePixelRatio : 1;
	var w = canvas.clientWidth || 560;
	var h = canvas.clientHeight || 195;
	var targetW = Math.max(1, Math.round(w * dpr));
	var targetH = Math.max(1, Math.round(h * dpr));
	if (canvas.width !== targetW || canvas.height !== targetH) {
		canvas.width = targetW;
		canvas.height = targetH;
	}
	var c2d = canvas.getContext('2d');
	if (!c2d) return;
	c2d.setTransform(dpr, 0, 0, dpr, 0, 0);
	c2d.clearRect(0, 0, w, h);

	var pal = utils.getChartPalette();
	var tokens = utils.getThemeTokens();
	var fontMono = pal.fontMono || tokens.fontMono || 'monospace';
	var fontSans = pal.fontSans || tokens.fontSans || 'sans-serif';
	var textColor = pal.text;
	var gridColor = pal.grid;
	var dlColor = pal.rx || pal.info;
	var ulColor = pal.tx || pal.success;

	var winSlots = 60;
	var rawArr = Array.isArray(history) ? history : [];
	var hasAnim = (animPhase != null && isFinite(Number(animPhase)) && rawArr.length >= 2);
	var phase = hasAnim ? Math.max(0, Math.min(1, Number(animPhase))) : 1;
	var needCount = (hasAnim && rawArr.length > winSlots) ? (winSlots + 1) : Math.min(rawArr.length, winSlots);
	var list = needCount > 0 ? rawArr.slice(-needCount) : [];

	canvas._smProxyHistory = list;
	var hIdx = (hoverIdx !== undefined) ? hoverIdx : canvas._smProxyHoverIdx;
	if (hoverIdx !== undefined) canvas._smProxyHoverIdx = hoverIdx;

	var padL = Math.max(utils.CHART_PAD_L || 92, 92), padR = 14, padT = 22, padB = 24;
	var plotW = Math.max(80, w - padL - padR);
	var plotH = Math.max(60, h - padT - padB);

	if (list.length < 2) {
		canvas._smProxyGeom = {
			padL: padL, padR: padR, padT: padT, padB: padB,
			plotW: plotW, plotH: plotH, count: list.length,
			winSlots: winSlots, hasAnim: hasAnim, phase: phase
		};
		canvas._smProxySmoothMax = null;
		c2d.font = '12px ' + fontSans;
		c2d.fillStyle = pal.textMuted || textColor;
		c2d.textAlign = 'center';
		c2d.textBaseline = 'middle';
		c2d.fillText('Накопление данных Proxy трафика...', w / 2, h / 2);
		return;
	}

	var dataMax = 0;
	for (var i = 0; i < list.length; i++) {
		var dl = Math.max(0, Number(list[i].dl_bps) || 0);
		var ul = Math.max(0, Number(list[i].ul_bps) || 0);
		if (dl > dataMax) dataMax = dl;
		if (ul > dataMax) dataMax = ul;
	}
	var rawMaxV = Math.max(125, dataMax * 1.15);
	var prevSmMax = canvas._smProxySmoothMax;
	var maxV = rawMaxV;
	var nowSmoothTs = (typeof performance !== 'undefined' && performance && typeof performance.now === 'function')
		? performance.now()
		: Date.now();
	var prevSmoothTs = canvas._smProxyScaleSmoothTs || 0;
	canvas._smProxyScaleSmoothTs = nowSmoothTs;
	if (typeof prevSmMax === 'number' && isFinite(prevSmMax) && prevSmMax > 0) {
		var dtMs = prevSmoothTs > 0 ? Math.max(4, Math.min(200, nowSmoothTs - prevSmoothTs)) : 16.67;
		var tauMs = (rawMaxV > prevSmMax) ? 220 : 420;
		var kAlpha = 1 - Math.exp(-dtMs / tauMs);
		maxV = prevSmMax + kAlpha * (rawMaxV - prevSmMax);
		if (Math.abs(rawMaxV - maxV) / Math.max(1e-9, maxV) < 0.002)
			maxV = rawMaxV;
	}
	canvas._smProxySmoothMax = maxV;

	c2d.font = '10.5px ' + fontMono;
	var yTickLabels = [];
	var maxTickW = 0;
	for (var g = 0; g <= 4; g++) {
		var tLbl = utils.fmtBitsSpeed(maxV * (1 - g / 4));
		yTickLabels.push(tLbl);
		var tw = c2d.measureText(tLbl).width;
		if (tw > maxTickW) maxTickW = tw;
	}
	var neededPadL = Math.max(padL, Math.ceil((maxTickW + 14) / 8) * 8);
	if (!canvas._smProxyStablePadL || canvas._smProxyStableWidth !== w) {
		canvas._smProxyStableWidth = w;
		canvas._smProxyStablePadL = neededPadL;
	} else if (neededPadL > canvas._smProxyStablePadL) {
		canvas._smProxyStablePadL = neededPadL;
	}
	padL = canvas._smProxyStablePadL;
	plotW = Math.max(80, w - padL - padR);
	canvas._smProxyGeom = {
		padL: padL, padR: padR, padT: padT, padB: padB,
		plotW: plotW, plotH: plotH, count: list.length,
		winSlots: winSlots, hasAnim: hasAnim, phase: phase
	};

	c2d.textAlign = 'right';
	c2d.textBaseline = 'middle';
	for (var g2 = 0; g2 <= 4; g2++) {
		var y = padT + (plotH * g2) / 4;
		c2d.strokeStyle = gridColor;
		c2d.lineWidth = 1;
		c2d.beginPath();
		c2d.moveTo(padL, y);
		c2d.lineTo(padL + plotW, y);
		c2d.stroke();
		c2d.fillStyle = textColor;
		c2d.fillText(yTickLabels[g2], padL - 6, y);
	}

	var nPts = list.length;
	var winSpan = Math.max(1, winSlots - 1);
	var dxStep = plotW / winSpan;
	var anchor = hasAnim ? (nPts - 2 + phase) : (nPts - 1);
	var xs = [];
	for (var xi = 0; xi < nPts; xi++) {
		xs.push(padL + plotW - (anchor - xi) * dxStep);
	}
	var valToY = function(v) {
		var ratio = Math.min(1, Math.max(0, Number(v) || 0) / maxV);
		return padT + plotH - ratio * plotH;
	};

	function makeAreaGrad(strokeColor, fillFallback) {
		try {
			var grad = c2d.createLinearGradient(0, padT, 0, padT + plotH);
			grad.addColorStop(0, utils.colorWithAlpha(strokeColor, pal.dark ? 0.30 : 0.22));
			grad.addColorStop(1, utils.colorWithAlpha(strokeColor, 0.02));
			return grad;
		} catch (_) {}
		return fillFallback;
	}

	function drawSmoothArea(vals, stroke, fill) {
		var n = vals.length;
		if (n < 2) return;
		var ys = vals.map(valToY);
		var d = [];
		for (var s = 0; s < n - 1; s++) {
			var dx = xs[s + 1] - xs[s];
			d.push(dx > 1e-6 ? (ys[s + 1] - ys[s]) / dx : 0);
		}
		var m = new Array(n);
		m[0] = d[0];
		m[n - 1] = d[n - 2];
		for (var s2 = 1; s2 < n - 1; s2++) {
			m[s2] = (d[s2 - 1] * d[s2] <= 0) ? 0 : ((d[s2 - 1] + d[s2]) * 0.5);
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

		c2d.beginPath();
		c2d.moveTo(xs[0], ys[0]);
		for (var s4 = 0; s4 < n - 1; s4++) {
			var hSeg = (xs[s4 + 1] - xs[s4]) / 3;
			var cp1y = Math.max(padT, Math.min(padT + plotH, ys[s4] + m[s4] * hSeg));
			var cp2y = Math.max(padT, Math.min(padT + plotH, ys[s4 + 1] - m[s4 + 1] * hSeg));
			c2d.bezierCurveTo(xs[s4] + hSeg, cp1y, xs[s4 + 1] - hSeg, cp2y, xs[s4 + 1], ys[s4 + 1]);
		}
		c2d.strokeStyle = stroke;
		c2d.lineWidth = 2;
		c2d.stroke();

		c2d.lineTo(xs[n - 1], padT + plotH);
		c2d.lineTo(xs[0], padT + plotH);
		c2d.closePath();
		c2d.fillStyle = makeAreaGrad(stroke, fill);
		c2d.fill();
	}

	var dlVals = list.map(function(pt) { return Number(pt.dl_bps) || 0; });
	var ulVals = list.map(function(pt) { return Number(pt.ul_bps) || 0; });

	c2d.save();
	c2d.beginPath();
	c2d.rect(padL, padT - 1, plotW, plotH + 2);
	c2d.clip();
	drawSmoothArea(dlVals, dlColor, pal.rxFill);
	drawSmoothArea(ulVals, ulColor, pal.txFill);
	c2d.restore();

	// Live right-edge endpoint dots when not inspecting hover crosshair
	if (hIdx == null) {
		var endX = hasAnim ? (padL + plotW) : Math.min(padL + plotW, xs[nPts - 1]);
		var endDl = hasAnim ? (dlVals[nPts - 2] + (dlVals[nPts - 1] - dlVals[nPts - 2]) * phase) : dlVals[nPts - 1];
		var endUl = hasAnim ? (ulVals[nPts - 2] + (ulVals[nPts - 1] - ulVals[nPts - 2]) * phase) : ulVals[nPts - 1];
		var drawLiveDot = function(v, col) {
			var dy = valToY(v);
			c2d.beginPath();
			c2d.arc(endX, dy, 3.3, 0, Math.PI * 2);
			c2d.fillStyle = col;
			c2d.fill();
			c2d.lineWidth = 1.5;
			c2d.strokeStyle = pal.surface;
			c2d.stroke();
		};
		drawLiveDot(endDl, dlColor);
		drawLiveDot(endUl, ulColor);
	}

	// Legend top-left
	c2d.font = '10.5px ' + fontSans;
	c2d.textAlign = 'left';
	c2d.textBaseline = 'middle';
	c2d.fillStyle = dlColor;
	c2d.fillRect(padL + 2, 7, 10, 3);
	c2d.fillStyle = textColor;
	var dlLbl = '↓ DL (RX)';
	c2d.fillText(dlLbl, padL + 16, 8.5);
	var ulX = padL + 16 + c2d.measureText(dlLbl).width + 14;
	c2d.fillStyle = ulColor;
	c2d.fillRect(ulX, 7, 10, 3);
	c2d.fillStyle = textColor;
	c2d.fillText('↑ UL (TX)', ulX + 14, 8.5);

	// X axis timestamps (keyed to wall-clock seconds so labels glide smoothly with the curve)
	c2d.fillStyle = textColor;
	c2d.font = '10px ' + fontMono;
	c2d.textBaseline = 'top';
	var stepIdx = 10;
	var lastDrawnSec = -1;
	for (var k = 0; k < nPts; k++) {
		var ptTs = Number(list[k].ts_ms) || 0;
		var ptSec = ptTs > 0 ? Math.round(ptTs / 1000) : k;
		if (ptSec % stepIdx !== 0 || ptSec === lastDrawnSec) continue;
		var tx = xs[k];
		if (tx < padL + 22 || tx > padL + plotW - 58) continue;
		lastDrawnSec = ptSec;
		c2d.textAlign = 'center';
		c2d.fillText(utils.fmtTimeClock(ptTs || Date.now()), tx, padT + plotH + 6);
	}
	c2d.textAlign = 'right';
	c2d.fillText(utils.fmtTimeClock(list[nPts - 1].ts_ms || Date.now()), padL + plotW, padT + plotH + 6);

	// Hover crosshair & dots
	if (hIdx != null && hIdx >= 0 && hIdx < nPts) {
		var hx = Math.max(padL, Math.min(padL + plotW, xs[hIdx]));
		var hpt = list[hIdx];
		c2d.save();
		c2d.strokeStyle = pal.zeroAxis;
		c2d.lineWidth = 1;
		c2d.setLineDash([3, 3]);
		c2d.beginPath();
		c2d.moveTo(hx, padT);
		c2d.lineTo(hx, padT + plotH);
		c2d.stroke();
		c2d.setLineDash([]);
		c2d.restore();

		var drawDot = function(v, col) {
			var dy = valToY(v);
			c2d.beginPath();
			c2d.arc(hx, dy, 4, 0, Math.PI * 2);
			c2d.fillStyle = col;
			c2d.fill();
			c2d.lineWidth = 1.5;
			c2d.strokeStyle = pal.surface;
			c2d.stroke();
		};
		drawDot(Number(hpt.dl_bps) || 0, dlColor);
		drawDot(Number(hpt.ul_bps) || 0, ulColor);
	}
}

function obsAlertBox(severity, title, body, actions) {
	var sevCls = severity === 'error' ? 'crit' : (severity === 'warn' ? 'warn' : 'info');
	var sevTag = severity === 'error' ? 'ERROR' : (severity === 'warn' ? 'WARN' : 'INFO');
	return E('div', { 'class': 'obs-panel' }, [
		E('div', { 'class': 'obs-alert ' + sevCls }, [
			E('span', { 'class': 'sev' }, sevTag),
			E('div', { 'class': 'sm-callout-content' }, utils.notNull([
				title ? E('div', { 'class': 'sm-callout-title' }, title) : null,
				body ? E('div', { 'class': 'sm-callout-body' }, body) : null,
				(actions && actions.length) ? E('div', { 'class': 'sm-callout-actions' }, actions) : null
			]))
		])
	]);
}

function buildProxyTestResultEl(ctx) {
	if (ctx.state.proxyTestLoading) {
		return E('div', { 'class': 'sm-proxy-test-box' }, [
			E('span', { 'class': 'obs-mono sm-text-muted' }, [
				icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }),
				' Проверка маршрутизации и DNS для ' + (ctx.state.proxyTestTarget || '...') + ' (' + (ctx.state.proxyTestQtype || 'A') + ')...'
			])
		]);
	}
	var res = ctx.state.proxyTestResult;
	if (!res) return null;

	if (res.ok === false && res.error) {
		return E('div', { 'class': 'sm-proxy-test-box' }, [
			obsAlertBox('error', 'Ошибка проверки ' + (res.target || ''), String(res.error), null)
		]);
	}

	var mr = res.matched_rule;
	var ruleLine = mr ? E('div', { 'class': 'obs-px-filter-chips' }, utils.notNull([
		E('span', { 'class': 'obs-label' }, 'Правило:'),
		mr.idx != null ? E('span', { 'class': 'obs-pill dim' }, '#' + mr.idx) : null,
		E('span', { 'class': 'obs-pill info' }, String(mr.type || 'RULE')),
		mr.payload ? E('strong', { 'class': 'obs-mono' }, String(mr.payload)) : null,
		E('span', { 'class': 'sm-text-muted' }, '→'),
		E('span', { 'class': 'obs-pill violet' }, String(mr.proxy || '—'))
	])) : E('div', { 'class': 'obs-px-filter-chips' }, [
		E('span', { 'class': 'obs-label' }, 'Правило:'),
		E('span', { 'class': 'obs-pill warn' }, 'Совпадение среди прямых правил не найдено')
	]);

	var noteEl = res.match_note
		? E('div', { 'class': 'obs-px-field-hint' }, String(res.match_note))
		: null;

	var rulesets = Array.isArray(res.possible_rulesets) ? res.possible_rulesets : [];
	var rulesetsEl = rulesets.length ? E('div', { 'class': 'obs-px-filter-chips' }, [
		E('span', { 'class': 'obs-label' }, 'Возможные RuleSets:')
	].concat(rulesets.map(function(rs) {
		return E('span', { 'class': 'obs-pill info' }, String(rs));
	}))) : null;

	var dnsEl = null;
	if (res.dns && typeof res.dns === 'object') {
		var d = res.dns;
		var answers = Array.isArray(d.answers) ? d.answers : [];
		var hasAnyFake = !!d.has_fake_ip || answers.some(function(a) { return utils.isFakeIpAddr(a); });
		var stMeta = formatDnsStatusMeta(d);
		dnsEl = E('div', { 'class': 'obs-px-card-foot' }, [
			E('div', { 'class': 'obs-px-detail-cell' }, utils.notNull([
				E('div', { 'class': 'obs-px-filter-chips' }, utils.notNull([
					E('span', { 'class': 'obs-label' }, 'Clash DNS (' + (res.qtype || 'A') + '):'),
					E('span', { 'class': 'obs-pill ' + stMeta.tone }, stMeta.label),
					hasAnyFake ? E('span', { 'class': 'obs-pill violet' }, 'FakeIP') : null
				])),
				answers.length ? E('div', { 'class': 'obs-px-filter-chips' }, answers.map(function(ans) {
					var ansStr = String(ans || '');
					var isFake = utils.isFakeIpAddr(ansStr);
					return E('span', {
						'class': 'obs-pill obs-mono ' + (isFake ? 'violet' : 'info'),
						'title': isFake ? 'FakeIP адрес из пула прокси' : 'DNS-ответ'
					}, ansStr);
				})) : E('span', { 'class': 'obs-mono sm-text-muted' }, d.error ? String(d.error) : 'DNS-ответы отсутствуют')
			]))
		]);
	}

	return E('div', { 'class': 'sm-proxy-test-box' }, utils.notNull([
		E('div', { 'class': 'obs-px-group-head' }, [
			E('strong', { 'class': 'obs-mono' }, (res.target || '') + ' (' + (res.qtype || 'A') + ')'),
			E('span', { 'class': 'obs-pill ' + (res.ok !== false ? 'ok' : 'warn') }, res.ok !== false ? 'Готово' : 'Частично')
		]),
		ruleLine,
		noteEl,
		rulesetsEl,
		dnsEl
	]));
}

function buildProxyRulesPanel(ctx, helpers) {
	var h = helpers || {};
	var state = ctx.state || {};
	var container = E('div', { 'id': 'sm-proxy-rules-panel', 'class': 'obs-col-stack' });

	function triggerTest() {
		var tgt = String(state.proxyTestTarget || '').trim();
		if (!tgt) {
			ui.addNotification(null, E('p', 'Введите домен или IP для проверки'), 'warning');
			var inp = document.getElementById('sm-proxy-test-input');
			if (inp) inp.focus();
			return;
		}
		if (typeof h.runTestDomain === 'function') {
			h.runTestDomain();
			return;
		}
		var qtype = state.proxyTestQtype || 'A';
		state.proxyTestLoading = true;
		refreshTestBox();
		api.callTestProxyDomain(tgt, qtype).then(function(res) {
			state.proxyTestLoading = false;
			state.proxyTestResult = res || { ok: false, target: tgt, qtype: qtype, error: 'Пустой ответ' };
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			else refreshTestBox();
		}).catch(function(err) {
			state.proxyTestLoading = false;
			state.proxyTestResult = { ok: false, target: tgt, qtype: qtype, error: err ? err.message : 'Ошибка запроса' };
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			else refreshTestBox();
		});
	}

	var testResultHost = E('div', { 'id': 'sm-proxy-test-result-host' });
	function refreshTestBox() {
		testResultHost.innerHTML = '';
		var box = buildProxyTestResultEl(ctx);
		if (box) testResultHost.appendChild(box);
	}
	refreshTestBox();

	var testInput = E('input', {
		'id': 'sm-proxy-test-input',
		'type': 'text',
		'class': 'xui-inp obs-inp obs-mono obs-ctx-search',
		'aria-label': 'Домен или IP для проверки',
		'placeholder': 'Домен или IP (например youtube.com, 8.8.8.8)...',
		'value': state.proxyTestTarget || ''
	});
	testInput.addEventListener('input', function() {
		state.proxyTestTarget = testInput.value;
	});
	testInput.addEventListener('keydown', function(ev) {
		if (ev.key === 'Enter') {
			ev.preventDefault();
			triggerTest();
		}
	});

	var qtypeSel = E('select', {
		'id': 'sm-proxy-test-qtype',
		'class': 'obs-inp obs-px-select',
		'aria-label': 'Тип DNS-запроса'
	}, [
		E('option', { 'value': 'A', 'selected': (state.proxyTestQtype || 'A') === 'A' ? 'selected' : null }, 'A'),
		E('option', { 'value': 'AAAA', 'selected': state.proxyTestQtype === 'AAAA' ? 'selected' : null }, 'AAAA')
	]);
	qtypeSel.addEventListener('change', function() {
		state.proxyTestQtype = qtypeSel.value || 'A';
	});

	var testBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn',
		'disabled': state.proxyTestLoading ? 'disabled' : null,
		'click': triggerTest
	}, state.proxyTestLoading ? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Проверка...'] : 'Проверить');

	var testerCard = E('div', { 'class': 'obs-panel' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('span', { 'class': 'obs-label' }, 'Тестер домена / IP'),
			E('div', { 'class': 'right' }, [
				E('span', { 'class': 'obs-pill ok' }, 'Rule Match + Clash DNS')
			])
		]),
		E('div', { 'class': 'obs-panel-body' }, [
			E('div', { 'class': 'obs-px-form-row' }, [
				testInput,
				qtypeSel,
				testBtn
			]),
			testResultHost
		])
	]);

	var rulesData = state.proxyRulesData || null;
	var allRules = (rulesData && Array.isArray(rulesData.rules)) ? rulesData.rules : [];
	var totalRules = (rulesData && rulesData.total != null) ? Number(rulesData.total) : allRules.length;

	var countBadge = E('span', { 'id': 'sm-proxy-rules-count', 'class': 'obs-pill dim' }, String(totalRules));
	var refreshBtn = E('button', {
		'type': 'button',
		'class': 'obs-chip',
		'disabled': state.proxyRulesLoading ? 'disabled' : null,
		'click': function() {
			if (typeof h.fetchProxyRules === 'function') h.fetchProxyRules(true);
		}
	}, state.proxyRulesLoading ? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Загрузка...'] : [icons.svg('refresh', { class: 'obs-inline-icon' }), 'Обновить']);

	var rulesSearchIn = E('input', {
		'id': 'sm-proxy-rules-search',
		'type': 'search',
		'class': 'obs-inp obs-px-input',
		'aria-label': 'Поиск правил маршрутизации',
		'placeholder': 'Поиск: #, Тип, Шаблон, Outbound...',
		'value': state.proxyRulesSearch || ''
	});

	var tbodyEl = E('tbody', { 'id': 'sm-proxy-rules-tbody' });
	var footHost = E('div', { 'id': 'sm-proxy-rules-foot' });

	function renderRulesRows() {
		var curData = state.proxyRulesData || null;
		var curRules = (curData && Array.isArray(curData.rules)) ? curData.rules : [];
		var curTotal = (curData && curData.total != null) ? Number(curData.total) : curRules.length;
		var q = String(state.proxyRulesSearch || '').trim().toLowerCase();

		tbodyEl.innerHTML = '';
		footHost.innerHTML = '';

		if (state.proxyRulesLoading && !curData) {
			countBadge.textContent = '...';
			tbodyEl.appendChild(E('tr', {}, E('td', { 'colspan': '4', 'class': 'obs-px-empty' },
				'Загрузка правил маршрутизации из Clash API...')));
			return;
		}

		if (curData && curData.ok === false && curData.error) {
			countBadge.textContent = '0';
			tbodyEl.appendChild(E('tr', {}, E('td', { 'colspan': '4' }, [
				obsAlertBox('error', 'Не удалось загрузить правила', String(curData.error), [
					E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'click': function() { if (typeof h.fetchProxyRules === 'function') h.fetchProxyRules(true); }
					}, 'Повторить')
				])
			])));
			return;
		}

		var filtered = curRules.filter(function(r) {
			if (!r) return false;
			if (!q) return true;
			var hay = [r.idx, r.type, r.payload, r.proxy].join(' ').toLowerCase();
			return hay.indexOf(q) >= 0;
		});

		countBadge.textContent = q ? (filtered.length + ' / ' + curTotal) : String(curTotal);

		if (!filtered.length) {
			tbodyEl.appendChild(E('tr', {}, E('td', { 'colspan': '4', 'class': 'obs-px-empty' },
				curRules.length ? 'Правила по запросу не найдены — измените строку поиска' : 'Ядро не вернуло правил маршрутизации')));
			return;
		}

		var showAll = !!state.proxyRulesShowAll;
		var visible = showAll ? filtered : filtered.slice(0, 200);
		visible.forEach(function(r, i) {
			var idxVal = r.idx != null ? r.idx : i;
			tbodyEl.appendChild(E('tr', {}, [
				E('td', { 'class': 'obs-mono sm-text-muted', 'data-label': '#' }, String(idxVal)),
				E('td', { 'data-label': 'Тип' }, E('span', { 'class': 'obs-pill info' }, String(r.type || '—'))),
				E('td', { 'class': 'obs-mono', 'data-label': 'Шаблон', 'style': 'word-break:break-all;' }, String(r.payload || '—')),
				E('td', { 'data-label': 'Outbound' }, E('span', { 'class': 'obs-pill violet' }, String(r.proxy || '—')))
			]));
		});

		if (filtered.length > 0) {
			footHost.appendChild(E('div', { 'class': 'sm-table-foot' }, [
				E('span', { 'class': 'obs-mono sm-text-muted' }, 'Показано ' + visible.length + ' из ' + filtered.length + (q ? (' (всего ' + curTotal + ')') : '')),
				E('div', { 'class': 'obs-px-filter-chips' }, utils.notNull([
					(!showAll && filtered.length > 200) ? E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'click': function() { state.proxyRulesShowAll = true; renderRulesRows(); }
					}, 'Показать все (' + filtered.length + ')') : null,
					(showAll && filtered.length > 200) ? E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'click': function() { state.proxyRulesShowAll = false; renderRulesRows(); }
					}, 'Свернуть до 200') : null
				]))
			]));
		}
	}

	rulesSearchIn.addEventListener('input', function() {
		state.proxyRulesSearch = rulesSearchIn.value;
		renderRulesRows();
	});

	renderRulesRows();

	var rulesCard = E('div', { 'class': 'obs-panel' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('div', { 'class': 'obs-px-filter-chips' }, [
				E('span', { 'class': 'obs-label' }, 'Правила маршрутизации'),
				countBadge
			]),
			E('div', { 'class': 'right' }, [rulesSearchIn, refreshBtn])
		]),
		E('div', { 'class': 'obs-px-table-wrap' }, [
			E('table', { 'class': 'obs-tbl sm-table sm-table-responsive-cards' }, [
				E('thead', {}, E('tr', {}, [
					E('th', {}, '#'),
					E('th', {}, 'Тип'),
					E('th', {}, 'Шаблон'),
					E('th', {}, 'Outbound')
				])),
				tbodyEl
			])
		]),
		footHost
	]);

	container.appendChild(testerCard);
	container.appendChild(rulesCard);
	return container;
}

function buildProxyProvidersPanel(ctx, helpers) {
	var h = helpers || {};
	var state = ctx.state || {};
	if (!state.proxyProviderUpdating) state.proxyProviderUpdating = {};
	var updatingMap = state.proxyProviderUpdating;
	var data = state.proxyProvidersData || null;
	var loading = !!state.proxyProvidersLoading;

	var container = E('div', { 'id': 'sm-proxy-providers-panel', 'class': 'obs-col-stack' });

	function triggerUpdate(kind, name) {
		var uKey = kind + ':' + name;
		if (updatingMap[uKey]) return;
		updatingMap[uKey] = true;
		if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
		api.callUpdateProxyProvider(kind, name).then(function(res) {
			delete updatingMap[uKey];
			var ok = !res || res.ok !== false;
			ui.addNotification(null, E('p', (res && res.message) || (name === 'all' ? 'Провайдеры обновлены' : ('Обновлено: ' + name))), ok ? 'info' : 'warning');
			if (typeof h.fetchProxyProviders === 'function') h.fetchProxyProviders(true);
			else if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
		}).catch(function(err) {
			delete updatingMap[uKey];
			ui.addNotification(null, E('p', 'Ошибка обновления провайдера: ' + (err ? err.message : '')), 'danger');
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
		});
	}

	if (loading && !data) {
		container.appendChild(obsAlertBox('info', 'Загрузка провайдеров и подписок', 'Запрос Proxy Providers и Rule Providers из Clash API...', null));
		return container;
	}

	if (data && data.ok === false && data.error) {
		container.appendChild(obsAlertBox('error', 'Ошибка получения списка провайдеров', String(data.error), [
			E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'click': function() { if (typeof h.fetchProxyProviders === 'function') h.fetchProxyProviders(true); }
			}, 'Повторить')
		]));
		return container;
	}

	var pList = (data && Array.isArray(data.proxy_providers)) ? data.proxy_providers : [];
	var rList = (data && Array.isArray(data.rule_providers)) ? data.rule_providers : [];
	var pSupported = !(data && data.proxy_providers_supported === false);
	var rSupported = !(data && data.rule_providers_supported === false);

	// 1) Proxy Providers
	var pAllKey = 'proxies:all';
	var pHeadActions = utils.notNull([
		(pSupported && pList.length > 0) ? E('button', {
			'type': 'button',
			'class': 'obs-btn',
			'disabled': updatingMap[pAllKey] ? 'disabled' : null,
			'click': function() { triggerUpdate('proxies', 'all'); }
		}, updatingMap[pAllKey] ? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Обновление...'] : 'Обновить все') : null,
		E('button', {
			'type': 'button',
			'class': 'obs-chip',
			'disabled': loading ? 'disabled' : null,
			'click': function() { if (typeof h.fetchProxyProviders === 'function') h.fetchProxyProviders(true); }
		}, loading ? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), '...'] : [icons.svg('refresh', { class: 'obs-inline-icon' }), 'Обновить'])
	]);

	var pBody;
	if (!pSupported) {
		pBody = E('div', { 'class': 'obs-px-empty' }, 'Proxy Providers недоступны: не поддерживается текущим ядром или не настроены провайдеры.');
	} else if (!pList.length) {
		pBody = E('div', { 'class': 'obs-px-empty' }, 'Нет подписок / Proxy Providers.');
	} else {
		pBody = E('div', { 'class': 'obs-px-cards-grid' }, pList.map(function(p) {
			var uKey = 'proxies:' + p.name;
			var isUpd = !!updatingMap[uKey] || !!updatingMap[pAllKey];
			var sub = (p.subscription_info && Number(p.subscription_info.total) > 0) ? p.subscription_info : null;
			var subEl = null;
			if (sub) {
				var used = (Number(sub.upload) || 0) + (Number(sub.download) || 0);
				var tot = Number(sub.total) || 1;
				var pct = Math.min(100, Math.max(0, Math.round((used / tot) * 100)));
				var rem = Math.max(0, tot - used);
				var expStr = formatExpireDate(sub.expire);
				var fillCol = pct >= 95 ? 'var(--obs-red)' : (pct >= 80 ? 'var(--obs-amber)' : 'var(--obs-cyan)');
				subEl = E('div', { 'class': 'obs-px-detail-cell' }, utils.notNull([
					E('div', { 'class': 'obs-bar-row' }, [
						E('span', { 'class': 'bt' }, E('span', { 'class': 'bf', 'style': 'width:' + pct + '%;background:' + fillCol + ';' }))
					]),
					E('div', { 'class': 'obs-px-group-head obs-mono' }, [
						E('span', {}, utils.fmtBytes(used) + ' / ' + utils.fmtBytes(tot) + ' (' + pct + '%)'),
						E('span', { 'class': 'sm-text-muted' }, 'Ост.: ' + utils.fmtBytes(rem))
					]),
					expStr ? E('div', { 'class': 'obs-mono obs-px-field-hint' }, 'Истекает: ' + expStr) : null
				]));
			}
			return E('div', { 'class': 'obs-px-card' }, utils.notNull([
				E('div', { 'class': 'obs-px-card-head' }, [
					E('strong', { 'class': 'obs-set-title' }, String(p.name || '—')),
					E('span', { 'class': 'obs-pill violet' }, String(p.count != null ? p.count : 0) + ' узлов')
				]),
				E('div', { 'class': 'obs-px-card-meta' }, utils.notNull([
					p.vehicle_type ? E('span', { 'class': 'obs-pill info' }, String(p.vehicle_type)) : null,
					E('span', { 'class': 'obs-mono sm-text-muted' }, 'Обновл.: ' + formatIsoShort(p.updated_at))
				])),
				subEl,
				E('div', { 'class': 'obs-px-card-foot' }, [
					E('span'),
					E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'disabled': isUpd ? 'disabled' : null,
						'click': function() { triggerUpdate('proxies', p.name); }
					}, isUpd ? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Обновление...'] : [icons.svg('refresh', { class: 'obs-inline-icon' }), 'Обновить'])
				])
			]));
		}));
	}

	var proxyProvPanel = E('div', { 'class': 'obs-panel' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('div', { 'class': 'obs-px-filter-chips' }, [
				E('span', { 'class': 'obs-label' }, 'Подписки / Proxy Providers'),
				E('span', { 'class': 'obs-pill dim' }, String(pList.length))
			]),
			E('div', { 'class': 'right' }, pHeadActions)
		]),
		pBody
	]);

	// 2) Rule Providers
	var rAllKey = 'rules:all';
	var rHeadActions = utils.notNull([
		(rSupported && rList.length > 0) ? E('button', {
			'type': 'button',
			'class': 'obs-btn',
			'disabled': updatingMap[rAllKey] ? 'disabled' : null,
			'click': function() { triggerUpdate('rules', 'all'); }
		}, updatingMap[rAllKey] ? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Обновление...'] : 'Обновить все') : null
	]);

	var rBody;
	if (!rSupported) {
		rBody = E('div', { 'class': 'obs-px-empty' }, 'Rule Providers недоступны: не поддерживается текущим ядром или не настроены провайдеры.');
	} else if (!rList.length) {
		rBody = E('div', { 'class': 'obs-px-empty' }, 'Нет наборов правил / Rule Providers.');
	} else {
		rBody = E('div', { 'class': 'obs-px-cards-grid' }, rList.map(function(r) {
			var uKey = 'rules:' + r.name;
			var isUpd = !!updatingMap[uKey] || !!updatingMap[rAllKey];
			return E('div', { 'class': 'obs-px-card' }, [
				E('div', { 'class': 'obs-px-card-head' }, [
					E('strong', { 'class': 'obs-set-title' }, String(r.name || '—')),
					E('span', { 'class': 'obs-pill info' }, String(r.rule_count != null ? r.rule_count : 0) + ' правил')
				]),
				E('div', { 'class': 'obs-px-card-meta' }, utils.notNull([
					r.vehicle_type ? E('span', { 'class': 'obs-pill info' }, String(r.vehicle_type)) : null,
					r.behavior ? E('span', { 'class': 'obs-pill dim' }, String(r.behavior)) : null
				])),
				E('div', { 'class': 'obs-mono obs-px-field-hint' }, 'Обновл.: ' + formatIsoShort(r.updated_at)),
				E('div', { 'class': 'obs-px-card-foot' }, [
					E('span'),
					E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'disabled': isUpd ? 'disabled' : null,
						'click': function() { triggerUpdate('rules', r.name); }
					}, isUpd ? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Обновление...'] : [icons.svg('refresh', { class: 'obs-inline-icon' }), 'Обновить'])
				])
			]);
		}));
	}

	var ruleProvPanel = E('div', { 'class': 'obs-panel' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('div', { 'class': 'obs-px-filter-chips' }, [
				E('span', { 'class': 'obs-label' }, 'Наборы правил / Rule Providers'),
				E('span', { 'class': 'obs-pill dim' }, String(rList.length))
			]),
			E('div', { 'class': 'right' }, rHeadActions)
		]),
		rBody
	]);

	container.appendChild(proxyProvPanel);
	container.appendChild(ruleProvPanel);
	return container;
}

function getLogLevelClass(lvl) {
	var s = String(lvl || '').toLowerCase();
	if (s === 'error' || s === 'err' || s === 'fatal' || s === 'panic') return 'lvl-error';
	if (s === 'warning' || s === 'warn') return 'lvl-warn';
	return 'lvl-info';
}

function formatSourceLabel(src) {
	var s = String(src || '').toLowerCase();
	if (!s) return '—';
	if (s.indexOf('clash') >= 0) return 'Clash API';
	if (s.indexOf('logread') >= 0) return 'logread';
	return String(src);
}

function proxyLogsPauseBtnContent(paused) {
	return [icons.svg(paused ? 'play' : 'pause', { class: 'obs-inline-icon' }), paused ? 'Live' : 'Пауза'];
}

function buildProxyLogsPanel(ctx, helpers) {
	var h = helpers || {};
	var state = ctx.state || {};
	var curLvl = state.proxyLogsLevel || 'info';
	var data = state.proxyLogsData || null;
	var loading = !!state.proxyLogsLoading;
	var paused = !!state.proxyLogsPaused;

	var countBadge = E('span', { 'id': 'sm-proxy-logs-count', 'class': 'obs-pill dim' }, '0');
	var srcBadge = E('span', {
		'id': 'sm-proxy-logs-src',
		'class': 'obs-pill ' + (data && data.ok === false ? 'crit' : (data && data.source ? 'ok' : 'dim'))
	}, formatSourceLabel(data && data.source));

	var pauseBtn = E('button', {
		'id': 'sm-proxy-logs-pause-btn',
		'type': 'button',
		'class': 'obs-chip',
		'aria-pressed': paused ? 'true' : 'false',
		'click': function() {
			state.proxyLogsPaused = !state.proxyLogsPaused;
			var nowPaused = !!state.proxyLogsPaused;
			pauseBtn.replaceChildren.apply(pauseBtn, proxyLogsPauseBtnContent(nowPaused));
			pauseBtn.setAttribute('aria-pressed', nowPaused ? 'true' : 'false');
			if (!nowPaused && typeof h.fetchProxyLogs === 'function') {
				h.fetchProxyLogs(true);
			}
		}
	}, proxyLogsPauseBtnContent(paused));

	var refreshBtn = E('button', {
		'id': 'sm-proxy-logs-refresh-btn',
		'type': 'button',
		'class': 'obs-chip',
		'disabled': loading ? 'disabled' : null,
		'click': function() {
			if (typeof h.fetchProxyLogs === 'function') h.fetchProxyLogs(true);
		}
	}, loading ? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Загрузка...'] : [icons.svg('refresh', { class: 'obs-inline-icon' }), 'Обновить']);

	var copyBtn = E('button', {
		'id': 'sm-proxy-logs-copy-btn',
		'type': 'button',
		'class': 'obs-chip',
		'click': function() {
			if (typeof h.copyProxyLogs === 'function') h.copyProxyLogs();
		}
	}, [icons.svg('copy', { class: 'obs-inline-icon' }), 'Копировать']);

	var lvlBtns = [
		{ id: 'debug', label: 'Debug / все' },
		{ id: 'info', label: 'Info+' },
		{ id: 'warning', label: 'Warning+' },
		{ id: 'error', label: 'Error' }
	].map(function(lv) {
		var act = curLvl === lv.id;
		return E('button', {
			'type': 'button',
			'class': 'obs-chip',
			'aria-pressed': act ? 'true' : 'false',
			'click': function(ev) {
				if (state.proxyLogsLevel === lv.id) return;
				state.proxyLogsLevel = lv.id;
				var curBtn = ev && ev.currentTarget;
				lvlBtns.forEach(function(btn) {
					btn.setAttribute('aria-pressed', btn === curBtn ? 'true' : 'false');
				});
				if (typeof h.fetchProxyLogs === 'function') h.fetchProxyLogs(true);
				else if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			}
		}, lv.label);
	});

	var searchIn = E('input', {
		'id': 'sm-proxy-logs-search',
		'type': 'search',
		'class': 'obs-inp obs-px-input obs-ctx-search',
		'aria-label': 'Поиск по логам Proxy-ядра',
		'placeholder': 'Поиск по логам...',
		'value': state.proxyLogsSearch || ''
	});

	var logBox = E('div', {
		'id': 'sm-proxy-log-box',
		'class': 'obs-px-log-box obs-mono'
	});
	logBox.addEventListener('scroll', function() {
		state.proxyLogsScrollTop = logBox.scrollTop;
	});

	function renderLogLines() {
		var d = state.proxyLogsData || null;
		var prevScroll = Number(state.proxyLogsScrollTop) || 0;
		logBox.innerHTML = '';

		srcBadge.className = 'obs-pill ' + (d && d.ok === false ? 'crit' : (d && d.source ? 'ok' : 'dim'));
		srcBadge.textContent = formatSourceLabel(d && d.source);

		if (state.proxyLogsLoading && !d) {
			countBadge.textContent = '...';
			logBox.appendChild(E('div', { 'class': 'obs-px-empty' }, 'Загрузка логов Proxy-ядра (Clash API / logread)...'));
			return;
		}

		if (d && d.ok === false && d.error) {
			countBadge.textContent = '0';
			logBox.appendChild(obsAlertBox('error', 'Не удалось получить логи', String(d.error), [
				E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'click': function() { if (typeof h.fetchProxyLogs === 'function') h.fetchProxyLogs(true); }
				}, 'Повторить')
			]));
			return;
		}

		var lines = (d && Array.isArray(d.lines)) ? d.lines : [];
		var q = String(state.proxyLogsSearch || '').trim().toLowerCase();
		var filtered = lines.filter(function(ln) {
			if (!ln) return false;
			if (!q) return true;
			var hay = [ln.ts, ln.level, ln.payload].join(' ').toLowerCase();
			return hay.indexOf(q) >= 0;
		});

		countBadge.textContent = q ? (filtered.length + ' / ' + lines.length) : String(lines.length);

		if (!filtered.length) {
			logBox.appendChild(E('div', { 'class': 'obs-px-empty' },
				lines.length ? 'Совпадений в логах нет — измените поисковый запрос или уровень важности.' : 'Нет записей для выбранного уровня.'));
			return;
		}

		filtered.forEach(function(ln) {
			var lvlCls = getLogLevelClass(ln.level);
			var lvlPillCls = lvlCls === 'lvl-error' ? 'crit' : (lvlCls === 'lvl-warn' ? 'warn' : 'ok');
			var lvlText = String(ln.level || 'info').toUpperCase();
			logBox.appendChild(E('div', {
				'class': 'obs-px-log-line ' + lvlCls
			}, utils.notNull([
				ln.ts ? E('span', { 'class': 'sm-text-muted' }, String(ln.ts)) : null,
				E('span', { 'class': 'obs-pill ' + lvlPillCls }, lvlText),
				E('span', {}, String(ln.payload || ''))
			])));
		});

		if (state.proxyLogsPaused && prevScroll > 0) {
			logBox.scrollTop = prevScroll;
			setTimeout(function() {
				if (logBox.isConnected) logBox.scrollTop = prevScroll;
			}, 0);
		}
	}

	searchIn.addEventListener('input', function() {
		state.proxyLogsSearch = searchIn.value;
		renderLogLines();
	});

	renderLogLines();

	return E('div', { 'id': 'sm-proxy-logs-panel', 'class': 'obs-panel' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('div', { 'class': 'obs-px-filter-chips' }, [
				E('span', { 'class': 'obs-label' }, 'Логи Proxy-ядра'),
				countBadge,
				srcBadge
			]),
			E('div', { 'class': 'right' }, [pauseBtn, refreshBtn, copyBtn])
		]),
		E('div', { 'class': 'obs-px-toolbar' }, [
			E('div', { 'class': 'obs-px-filter-chips' }, [E('span', { 'class': 'obs-label' }, 'Уровень ядра:')].concat(lvlBtns)),
			searchIn
		]),
		logBox
	]);
}

function toArrayTokens(val) {
	if (Array.isArray(val))
		return val.map(function(x) { return String(x == null ? '' : x).trim(); }).filter(Boolean);
	if (val == null || val === '') return [];
	return String(val).split(/[\n,;\s]+/).map(function(x) { return x.trim(); }).filter(Boolean);
}

function uniqueTokens(list) {
	var seen = {};
	return (list || []).filter(function(x) {
		if (!x || seen[x]) return false;
		seen[x] = true;
		return true;
	});
}

function isRuleEnabled(item) {
	return !!(item && item.enabled !== '0' && item.enabled !== false && item.enabled !== 0);
}

function parseDaysList(rawDays) {
	if (rawDays == null || rawDays === '' || rawDays === 'all' || rawDays === '*')
		return utils.DAYS_ORDER.map(function(d) { return d.key; });
	var rawList = Array.isArray(rawDays)
		? rawDays
		: String(rawDays).toLowerCase().split(/[,\s;]+/);
	var validMap = {};
	utils.DAYS_ORDER.forEach(function(d) { validMap[d.key] = true; });
	var selected = {};
	rawList.forEach(function(item) {
		var k = String(item || '').trim().toLowerCase();
		if (k === 'all' || k === '*') {
			utils.DAYS_ORDER.forEach(function(d) { selected[d.key] = true; });
		} else if (validMap[k]) {
			selected[k] = true;
		}
	});
	return utils.DAYS_ORDER.map(function(d) { return d.key; }).filter(function(k) { return !!selected[k]; });
}

function parseTimeMinutes(hhmm) {
	var m = String(hhmm || '').trim().match(/^(\d{2}):(\d{2})$/);
	if (!m) return -1;
	var hh = Number(m[1]);
	var mm = Number(m[2]);
	if (!isFinite(hh) || !isFinite(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) return -1;
	return hh * 60 + mm;
}

function formatDayShort(rawDay) {
	var key = String(rawDay || '').trim().toLowerCase();
	if (!key) return '';
	for (var i = 0; i < utils.DAYS_ORDER.length; i++) {
		if (utils.DAYS_ORDER[i].key === key) return utils.DAYS_ORDER[i].label;
	}
	return String(rawDay || '').trim();
}

function applyThemeAttrsToOverlay(el) {
	if (!el || typeof document === 'undefined') return;
	var src = document.querySelector('.sm-wrap') || document.documentElement;
	var rootEl = document.documentElement;
	if (!src || typeof src.getAttribute !== 'function') return;
	['data-sm-theme', 'data-sm-mode', 'data-sm-density', 'data-sm-font', 'data-sm-font-size'].forEach(function(attr) {
		var val = src.getAttribute(attr) || (rootEl && rootEl.getAttribute(attr));
		if (val) el.setAttribute(attr, val);
	});
}

function mountScheduleModal(title, bodyEl, footerNodes) {
	var backdrop = E('div', { 'class': 'xui-modal-backdrop' });
	applyThemeAttrsToOverlay(backdrop);
	var modal = E('section', {
		'class': 'xui-modal wide',
		'role': 'dialog',
		'aria-modal': 'true',
		'aria-label': title
	});
	var closed = false;
	function close() {
		if (closed) return;
		closed = true;
		document.removeEventListener('keydown', onKey);
		if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
		if (ownedMount && ownedMount.parentNode) ownedMount.parentNode.removeChild(ownedMount);
	}
	function onKey(ev) {
		if (ev.key === 'Escape') {
			var all = document.querySelectorAll('.xui-modal-backdrop');
			if (all.length && all[all.length - 1] !== backdrop) return;
			ev.preventDefault();
			close();
		}
	}
	var closeBtn = E('button', {
		'type': 'button',
		'class': 'xui-icon-btn',
		'aria-label': 'Закрыть',
		'click': close
	}, icons.svg('close', { size: 17 }));
	modal.appendChild(E('div', { 'class': 'xui-modal-head' }, [E('strong', {}, title), closeBtn]));
	modal.appendChild(E('div', { 'class': 'xui-modal-body' }, bodyEl));
	if (footerNodes && footerNodes.length)
		modal.appendChild(E('div', { 'class': 'xui-modal-foot' }, footerNodes));
	backdrop.appendChild(modal);

	var mount = document.querySelector('.sm-wrap');
	var ownedMount = null;
	if (!mount) {
		ownedMount = E('div', { 'class': 'sm-wrap' });
		applyThemeAttrsToOverlay(ownedMount);
		document.body.appendChild(ownedMount);
		mount = ownedMount;
	}
	mount.appendChild(backdrop);
	document.addEventListener('keydown', onKey);
	backdrop.addEventListener('click', function(ev) {
		if (ev.target === backdrop) close();
	});
	return { backdrop: backdrop, modal: modal, close: close };
}

function makeScheduleSwitch(checked, onChange, ariaLabel) {
	var btn = E('button', {
		'type': 'button',
		'class': 'xui-switch',
		'aria-label': ariaLabel || 'Включить или отключить',
		'aria-pressed': checked ? 'true' : 'false'
	});
	btn._smChecked = !!checked;
	btn.addEventListener('click', function(ev) {
		ev.stopPropagation();
		var next = !btn._smChecked;
		btn._smChecked = next;
		btn.setAttribute('aria-pressed', next ? 'true' : 'false');
		if (typeof onChange === 'function') onChange(next, btn);
	});
	return btn;
}

function setScheduleSwitchState(btn, checked) {
	if (!btn) return;
	btn._smChecked = !!checked;
	btn.setAttribute('aria-pressed', checked ? 'true' : 'false');
}

function resolveClientDisplay(entry, snapClients) {
	var raw = String(entry || '').trim();
	if (!raw) return { raw: '', label: '—', title: '' };
	var low = raw.toLowerCase();
	var match = null;
	(snapClients || []).forEach(function(c) {
		if (match || !c) return;
		if ((c.ip && String(c.ip).trim() === raw) || (c.mac && String(c.mac).trim().toLowerCase() === low))
			match = c;
	});
	if (!match) return { raw: raw, label: raw, title: raw };
	var name = String(match.hostname || match.name || '').trim();
	var titleParts = [];
	if (name) titleParts.push(name);
	if (match.ip) titleParts.push(match.ip);
	if (match.mac) titleParts.push(match.mac);
	return {
		raw: raw,
		label: name ? (name + ' (' + raw + ')') : raw,
		shortLabel: name || raw,
		title: titleParts.join(' · ') || raw
	};
}

function refreshSchedulePanelsData(helpers) {
	var h = helpers || {};
	var tasks = [];
	if (typeof h.fetchTrubaConfig === 'function')
		tasks.push(Promise.resolve(h.fetchTrubaConfig(true, { forceRender: true })).catch(function() { return null; }));
	if (typeof h.fetchScheduleStatus === 'function')
		tasks.push(Promise.resolve(h.fetchScheduleStatus(true)).catch(function() { return null; }));
	if (typeof h.fetchTrubaStatus === 'function')
		tasks.push(Promise.resolve(h.fetchTrubaStatus(true)).catch(function() { return null; }));
	return Promise.all(tasks);
}

function openScheduleRuleModal(ctx, helpers, editRule) {
	var h = helpers || {};
	var state = (ctx && ctx.state) || {};
	var cfg = state.trubaConfig || {};
	var sections = Array.isArray(cfg.sections) ? cfg.sections : [];
	var snapClients = (state.snapshot && Array.isArray(state.snapshot.clients)) ? state.snapshot.clients : [];
	var item = editRule || {};
	var ruleId = item.id || item['.name'] || '';
	var isNew = !ruleId;

	var draft = {
		enabled: editRule ? isRuleEnabled(item) : true,
		name: String(item.name || ''),
		scope: item.scope === 'sections' ? 'sections' : 'all_proxy',
		sections: toArrayTokens(item.sections),
		clients: uniqueTokens(toArrayTokens(item.clients)),
		mode: item.mode === 'allow_only_in_window' ? 'allow_only_in_window' : 'deny_in_window',
		action: item.action === 'direct' ? 'direct' : 'block',
		days: editRule ? parseDaysList(item.days) : utils.DAYS_ORDER.map(function(d) { return d.key; }),
		start_time: String(item.start_time || '22:00'),
		end_time: String(item.end_time || '07:00')
	};

	function formRow(label, control, full) {
		return E('div', { 'class': 'xui-form-row' + (full ? ' full align-top' : '') }, [
			E('label', { 'class': 'xui-form-label' }, label),
			E('div', { 'class': 'xui-form-ctrl' }, control)
		]);
	}

	var errorBanner = E('div', { 'class': 'xui-alert err', 'hidden': 'hidden' });
	function showValidationError(msg) {
		if (!msg) {
			errorBanner.hidden = true;
			errorBanner.textContent = '';
			return;
		}
		errorBanner.hidden = false;
		errorBanner.replaceChildren(
			icons.svg('alert', { size: 15, class: 'obs-inline-icon' }),
			E('div', {}, msg)
		);
	}

	var enabledSw = makeScheduleSwitch(draft.enabled, function(next) {
		draft.enabled = next;
	}, 'Включить расписание');

	var nameIn = E('input', {
		'type': 'text',
		'class': 'xui-inp obs-inp',
		'placeholder': 'Например: Ночное ограничение',
		'maxlength': '120',
		'value': draft.name,
		'style': 'width:100%;'
	});
	nameIn.addEventListener('input', function() {
		draft.name = nameIn.value;
	});

	// Scope segmented control
	var scopeAllBtn = E('button', {
		'type': 'button',
		'class': 'xui-seg-btn' + (draft.scope === 'all_proxy' ? ' active' : ''),
		'aria-pressed': draft.scope === 'all_proxy' ? 'true' : 'false'
	}, 'Весь прокси');
	var scopeSecBtn = E('button', {
		'type': 'button',
		'class': 'xui-seg-btn' + (draft.scope === 'sections' ? ' active' : ''),
		'aria-pressed': draft.scope === 'sections' ? 'true' : 'false'
	}, 'Выбранные секции');
	var scopeSeg = E('div', { 'class': 'xui-seg', 'role': 'group', 'aria-label': 'Область действия' }, [scopeAllBtn, scopeSecBtn]);

	// Sections chips
	var sectionsChipsHost = E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;width:100%;' });
	function renderSectionChips() {
		sectionsChipsHost.innerHTML = '';
		if (!sections.length) {
			sectionsChipsHost.appendChild(E('div', { 'class': 'xui-alert warn', 'style': 'width:100%;' }, [
				icons.svg('alert', { size: 15, class: 'obs-inline-icon' }),
				E('div', {}, 'Нет настроенных секций маршрутизации. Создайте секцию во вкладке «Маршрутизация» или выберите «Весь прокси».')
			]));
			return;
		}
		sections.forEach(function(sec) {
			var sid = String(sec.id || sec['.name'] || '').trim();
			if (!sid) return;
			var sName = String(sec.name || sid).trim();
			var active = draft.sections.indexOf(sid) >= 0;
			var chip = E('button', {
				'type': 'button',
				'class': 'xui-chip' + (active ? ' active' : ''),
				'aria-pressed': active ? 'true' : 'false',
				'title': sid,
				'click': function() {
					var idx = draft.sections.indexOf(sid);
					if (idx >= 0) draft.sections.splice(idx, 1);
					else draft.sections.push(sid);
					renderSectionChips();
				}
			}, (active ? '✓ ' : '') + sName);
			sectionsChipsHost.appendChild(chip);
		});
	}
	renderSectionChips();

	var sectionsRow = formRow('Выбор секций', E('div', { 'style': 'width:100%;display:flex;flex-direction:column;gap:6px;' }, [
		sectionsChipsHost,
		E('span', { 'class': 'xui-form-hint' }, 'Выберите одну или несколько секций маршрутизации, к которым применяется расписание.')
	]), true);

	function syncScopeUi() {
		var isSections = draft.scope === 'sections';
		scopeAllBtn.classList.toggle('active', !isSections);
		scopeAllBtn.setAttribute('aria-pressed', !isSections ? 'true' : 'false');
		scopeSecBtn.classList.toggle('active', isSections);
		scopeSecBtn.setAttribute('aria-pressed', isSections ? 'true' : 'false');
		sectionsRow.hidden = !isSections;
	}
	scopeAllBtn.addEventListener('click', function() {
		draft.scope = 'all_proxy';
		syncScopeUi();
	});
	scopeSecBtn.addEventListener('click', function() {
		draft.scope = 'sections';
		syncScopeUi();
	});
	syncScopeUi();

	// Clients chip input + LAN client picker
	var clientsChipsHost = E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;width:100%;' });
	function renderClientChips() {
		clientsChipsHost.innerHTML = '';
		if (!draft.clients.length) {
			clientsChipsHost.appendChild(E('span', { 'class': 'xui-tag muted' }, 'Все клиенты (без фильтра по устройству)'));
			return;
		}
		draft.clients.forEach(function(entry) {
			var info = resolveClientDisplay(entry, snapClients);
			clientsChipsHost.appendChild(E('button', {
				'type': 'button',
				'class': 'xui-chip active obs-mono',
				'aria-pressed': 'true',
				'title': 'Удалить ' + info.title,
				'click': function() {
					draft.clients = draft.clients.filter(function(c) { return c !== entry; });
					renderClientChips();
				}
			}, [info.label, ' ×']));
		});
	}
	renderClientChips();

	var clientManualIn = E('input', {
		'type': 'text',
		'class': 'xui-inp obs-inp obs-mono',
		'placeholder': 'IP, CIDR или MAC (напр. 192.168.1.50, aa:bb:cc:dd:ee:ff)',
		'style': 'flex:1 1 220px;min-width:160px;'
	});
	function addManualClients() {
		var tokens = toArrayTokens(clientManualIn.value);
		if (!tokens.length) {
			clientManualIn.focus();
			return;
		}
		draft.clients = uniqueTokens(draft.clients.concat(tokens));
		clientManualIn.value = '';
		renderClientChips();
		clientManualIn.focus();
	}
	clientManualIn.addEventListener('keydown', function(ev) {
		if (ev.key === 'Enter') {
			ev.preventDefault();
			ev.stopPropagation();
			addManualClients();
		}
	});
	var addClientBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn sm',
		'click': addManualClients
	}, '+ Добавить');

	var clientPickerSel = E('select', {
		'class': 'xui-select obs-inp',
		'aria-label': 'Выбрать LAN клиента',
		'style': 'flex:0 1 260px;min-width:160px;max-width:100%;'
	}, [E('option', { 'value': '' }, 'Выбрать из LAN клиентов...')].concat(
		snapClients.filter(function(c) { return c && (c.ip || c.mac); }).slice(0, 120).map(function(c) {
			var val = String(c.ip || c.mac || '').trim();
			var lbl = (c.hostname || c.name || val) +
				(c.ip ? (' · ' + c.ip) : '') +
				(c.mac ? (' · ' + c.mac) : '');
			return E('option', { 'value': val }, lbl);
		})
	));
	clientPickerSel.addEventListener('change', function() {
		var val = String(clientPickerSel.value || '').trim();
		if (!val) return;
		draft.clients = uniqueTokens(draft.clients.concat([val]));
		clientPickerSel.value = '';
		renderClientChips();
	});

	var clientsCtrl = E('div', { 'style': 'width:100%;display:flex;flex-direction:column;gap:8px;' }, [
		clientsChipsHost,
		E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;' }, [
			clientManualIn,
			addClientBtn,
			clientPickerSel
		]),
		E('span', { 'class': 'xui-form-hint' }, 'Оставьте пустым для применения ко всем клиентам. Можно указать несколько IP, подсетей CIDR или MAC-адресов.')
	]);

	// Mode selector
	var modeSel = E('select', { 'class': 'xui-select obs-inp', 'style': 'width:100%;' }, [
		E('option', { 'value': 'deny_in_window', 'selected': draft.mode === 'deny_in_window' ? 'selected' : null }, 'Ограничивать в окне (правило срабатывает внутри указанного времени)'),
		E('option', { 'value': 'allow_only_in_window', 'selected': draft.mode === 'allow_only_in_window' ? 'selected' : null }, 'Разрешить только в окне (ограничивать всё время вне указанного интервала)')
	]);
	modeSel.addEventListener('change', function() {
		draft.mode = modeSel.value === 'allow_only_in_window' ? 'allow_only_in_window' : 'deny_in_window';
	});

	// Action selector
	var actionBlockBtn = E('button', {
		'type': 'button',
		'class': 'xui-seg-btn' + (draft.action === 'block' ? ' active' : ''),
		'aria-pressed': draft.action === 'block' ? 'true' : 'false'
	}, 'Заблокировать (сбросить соединения)');
	var actionDirectBtn = E('button', {
		'type': 'button',
		'class': 'xui-seg-btn' + (draft.action === 'direct' ? ' active' : ''),
		'aria-pressed': draft.action === 'direct' ? 'true' : 'false'
	}, 'Напрямую (отключить прокси)');
	var actionSeg = E('div', { 'class': 'xui-seg', 'role': 'group', 'aria-label': 'Действие' }, [actionBlockBtn, actionDirectBtn]);

	function syncActionUi() {
		var isBlock = draft.action === 'block';
		actionBlockBtn.classList.toggle('active', isBlock);
		actionBlockBtn.setAttribute('aria-pressed', isBlock ? 'true' : 'false');
		actionDirectBtn.classList.toggle('active', !isBlock);
		actionDirectBtn.setAttribute('aria-pressed', !isBlock ? 'true' : 'false');
	}
	actionBlockBtn.addEventListener('click', function() { draft.action = 'block'; syncActionUi(); });
	actionDirectBtn.addEventListener('click', function() { draft.action = 'direct'; syncActionUi(); });

	// Days of week chips + quick presets
	var dayChipMap = {};
	var daysChipsRow = E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;' }, utils.DAYS_ORDER.map(function(d) {
		var active = draft.days.indexOf(d.key) >= 0;
		var chip = E('button', {
			'type': 'button',
			'class': 'xui-chip' + (active ? ' active' : ''),
			'aria-pressed': active ? 'true' : 'false',
			'click': function() {
				var idx = draft.days.indexOf(d.key);
				if (idx >= 0) draft.days.splice(idx, 1);
				else draft.days.push(d.key);
				syncDaysUi();
			}
		}, d.label);
		dayChipMap[d.key] = chip;
		return chip;
	}));

	function syncDaysUi() {
		utils.DAYS_ORDER.forEach(function(d) {
			var on = draft.days.indexOf(d.key) >= 0;
			var btn = dayChipMap[d.key];
			if (!btn) return;
			btn.classList.toggle('active', on);
			btn.setAttribute('aria-pressed', on ? 'true' : 'false');
		});
	}

	var quickDaysRow = E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;' }, [
		E('button', {
			'type': 'button',
			'class': 'xui-btn sm ghost',
			'click': function() {
				draft.days = utils.DAYS_ORDER.map(function(d) { return d.key; });
				syncDaysUi();
			}
		}, 'Все'),
		E('button', {
			'type': 'button',
			'class': 'xui-btn sm ghost',
			'click': function() {
				draft.days = ['mon', 'tue', 'wed', 'thu', 'fri'];
				syncDaysUi();
			}
		}, 'Будни'),
		E('button', {
			'type': 'button',
			'class': 'xui-btn sm ghost',
			'click': function() {
				draft.days = ['sat', 'sun'];
				syncDaysUi();
			}
		}, 'Выходные')
	]);

	// Time inputs + wrap-around hint
	var startTimeIn = E('input', {
		'type': 'time',
		'class': 'xui-inp obs-inp obs-mono',
		'value': draft.start_time,
		'style': 'width:130px;'
	});
	var endTimeIn = E('input', {
		'type': 'time',
		'class': 'xui-inp obs-inp obs-mono',
		'value': draft.end_time,
		'style': 'width:130px;'
	});
	var timeHintEl = E('span', { 'class': 'xui-form-hint' });
	function syncTimeHint() {
		var sm = parseTimeMinutes(draft.start_time);
		var em = parseTimeMinutes(draft.end_time);
		if (sm >= 0 && em >= 0 && sm > em) {
			timeHintEl.textContent = 'Переход через полночь (' + draft.start_time + ' → ' + draft.end_time + ' следующего дня) поддерживается автоматически.';
		} else {
			timeHintEl.textContent = 'Поддерживается переход через полночь, например 22:00 → 07:00.';
		}
	}
	startTimeIn.addEventListener('input', function() {
		draft.start_time = startTimeIn.value;
		syncTimeHint();
	});
	endTimeIn.addEventListener('input', function() {
		draft.end_time = endTimeIn.value;
		syncTimeHint();
	});
	syncTimeHint();

	var formEl = E('div', { 'class': 'xui-form' }, [
		errorBanner,
		formRow('Включено', enabledSw),
		formRow('Название', nameIn, true),
		formRow('Область', scopeSeg, true),
		sectionsRow,
		formRow('Клиенты', clientsCtrl, true),
		formRow('Режим окна', modeSel, true),
		formRow('Действие', actionSeg, true),
		formRow('Дни недели', E('div', { 'style': 'width:100%;display:flex;flex-direction:column;gap:8px;' }, [
			daysChipsRow,
			quickDaysRow
		]), true),
		formRow('Интервал времени', E('div', { 'style': 'width:100%;display:flex;flex-direction:column;gap:6px;' }, [
			E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;' }, [
				E('span', { 'class': 'obs-label' }, 'Начало:'),
				startTimeIn,
				E('span', { 'class': 'obs-label' }, 'Окончание:'),
				endTimeIn
			]),
			timeHintEl
		]), true)
	]);

	var cancelBtn = E('button', { 'type': 'button', 'class': 'xui-btn' }, 'Отмена');
	var saveBtn = E('button', { 'type': 'button', 'class': 'xui-btn primary' }, isNew ? 'Создать расписание' : 'Сохранить');
	var modal = mountScheduleModal(isNew ? 'Новое расписание доступа' : 'Редактировать расписание', formEl, [cancelBtn, saveBtn]);
	cancelBtn.addEventListener('click', modal.close);

	saveBtn.addEventListener('click', function() {
		showValidationError('');
		var pendingClient = String(clientManualIn.value || '').trim();
		if (pendingClient) {
			draft.clients = uniqueTokens(draft.clients.concat(toArrayTokens(pendingClient)));
			clientManualIn.value = '';
			renderClientChips();
		}

		var stMin = parseTimeMinutes(draft.start_time);
		var enMin = parseTimeMinutes(draft.end_time);
		if (stMin < 0 || enMin < 0) {
			showValidationError('Укажите корректное время начала и окончания в формате ЧЧ:ММ.');
			return;
		}
		if (stMin === enMin) {
			showValidationError('Время начала и время окончания не должны совпадать.');
			return;
		}
		if (draft.scope === 'sections' && !draft.sections.length) {
			showValidationError('Выберите хотя бы одну секцию маршрутизации для области «Выбранные секции».');
			return;
		}
		var orderedDays = utils.DAYS_ORDER.map(function(d) { return d.key; }).filter(function(k) {
			return draft.days.indexOf(k) >= 0;
		});
		if (!orderedDays.length) {
			showValidationError('Выберите хотя бы один день недели.');
			return;
		}

		var payload = Object.assign({}, item, {
			id: isNew ? undefined : ruleId,
			enabled: draft.enabled ? '1' : '0',
			name: String(draft.name || '').trim() || ('Расписание ' + draft.start_time + '–' + draft.end_time),
			scope: draft.scope,
			sections: draft.scope === 'sections' ? draft.sections.slice() : [],
			clients: draft.clients.slice(),
			mode: draft.mode,
			action: draft.action,
			days: orderedDays.join(','),
			start_time: draft.start_time,
			end_time: draft.end_time
		});

		saveBtn.disabled = true;
		truba_api.saveScheduleRule(payload).then(function(res) {
			if (!res || res.ok === false)
				throw new Error((res && (res.error || res.message)) || 'Не удалось сохранить расписание');
			return truba_api.syncSchedules(false).catch(function() { return null; });
		}).then(function() {
			ui.addNotification(null, E('p', isNew ? 'Расписание создано' : 'Расписание сохранено'), 'info');
			return refreshSchedulePanelsData(h);
		}).then(function() {
			modal.close();
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
		}).catch(function(err) {
			saveBtn.disabled = false;
			var errMsg = (err && (err.detail || err.message)) || 'Ошибка сохранения расписания';
			showValidationError(errMsg);
			ui.addNotification(null, E('p', 'Ошибка сохранения расписания: ' + errMsg), 'danger');
		});
	});

	return modal;
}

function buildProxySchedulesPanel(ctx, helpers) {
	var h = helpers || {};
	var state = (ctx && ctx.state) || {};
	if (!state.trubaConfig && !state.trubaConfigLoading && typeof h.fetchTrubaConfig === 'function')
		h.fetchTrubaConfig(false);
	if (!state.trubaScheduleStatus && !state.trubaScheduleStatusLoading && !state.trubaScheduleStatusAttempted && typeof h.fetchScheduleStatus === 'function') {
		state.trubaScheduleStatusAttempted = true;
		h.fetchScheduleStatus(false);
	}

	var cfg = state.trubaConfig || {};
	var tStat = state.trubaStatus || truba_api.getLastStatus() || {};
	var schedStatus = state.trubaScheduleStatus || null;
	var statusRules = (schedStatus && schedStatus.rules && typeof schedStatus.rules === 'object') ? schedStatus.rules : {};
	var rules = Array.isArray(cfg.schedule_rules) ? cfg.schedule_rules : [];
	var sections = Array.isArray(cfg.sections) ? cfg.sections : [];
	var snapClients = (state.snapshot && Array.isArray(state.snapshot.clients)) ? state.snapshot.clients : [];

	var sectionById = {};
	sections.forEach(function(sec) {
		if (!sec) return;
		var sid = String(sec.id || sec['.name'] || '').trim();
		if (sid) sectionById[sid] = sec;
	});

	var activeRulesCount = 0;
	if (schedStatus && schedStatus.rules) {
		rules.forEach(function(r) {
			var rid = r && (r.id || r['.name']);
			var rst = rid ? statusRules[rid] : null;
			if (rst && (rst.state === 'active' || rst.active === true)) activeRulesCount++;
		});
	} else if (tStat.schedules_active_count != null) {
		activeRulesCount = Number(tStat.schedules_active_count) || 0;
	}

	var routerTimeTxt = (schedStatus && schedStatus.router_time)
		? (String(schedStatus.router_time) + (schedStatus.router_day ? (' (' + formatDayShort(schedStatus.router_day) + ')') : ''))
		: (state.trubaScheduleStatusLoading ? '...' : '—');
	var cronActive = schedStatus && schedStatus.cron_active != null
		? !!schedStatus.cron_active
		: !!tStat.schedule_cron_active;

	var addBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn primary',
		'click': function() { openScheduleRuleModal(ctx, h, null); }
	}, [icons.svg('plus', { size: 14, class: 'obs-inline-icon' }), 'Добавить расписание']);

	var syncBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn',
		'disabled': state.trubaSchedulesSyncing ? 'disabled' : null,
		'title': 'Немедленно пересчитать окна расписаний, обновить nftables/sing-box и сбросить попавшие под запрет соединения',
		'click': function() {
			if (state.trubaSchedulesSyncing) return;
			state.trubaSchedulesSyncing = true;
			if (typeof h.setActionBtnBusy === 'function') h.setActionBtnBusy(syncBtn, true);
			else syncBtn.disabled = true;
			truba_api.syncSchedules(true).then(function(res) {
				state.trubaSchedulesSyncing = false;
				if (typeof h.setActionBtnBusy === 'function') h.setActionBtnBusy(syncBtn, false);
				else syncBtn.disabled = false;
				if (!res || res.ok === false) {
					var errMsg = (res && (res.detail || res.error || res.message)) || 'Не удалось синхронизировать расписания';
					ui.addNotification(null, E('p', 'Ошибка синхронизации расписаний: ' + errMsg), 'danger');
					return;
				}
				var msg = 'Расписания синхронизированы';
				if (res.dropped_connections != null) msg += ' · сброшено соединений: ' + res.dropped_connections;
				if (res.mode) msg += ' · режим: ' + res.mode;
				ui.addNotification(null, E('p', msg), 'info');
				return refreshSchedulePanelsData(h);
			}).catch(function(err) {
				state.trubaSchedulesSyncing = false;
				if (typeof h.setActionBtnBusy === 'function') h.setActionBtnBusy(syncBtn, false);
				else syncBtn.disabled = false;
				ui.addNotification(null, E('p', 'Ошибка syncSchedules: ' + ((err && err.message) || err || '')), 'danger');
			});
		}
	}, [icons.svg('refresh', { size: 14, class: 'obs-inline-icon' + (state.trubaSchedulesSyncing ? ' obs-icon-spin' : '') }), 'Синхронизировать сейчас']);

	var timeBadge = E('span', {
		'class': 'xui-tag count obs-mono',
		'title': schedStatus && schedStatus.tz ? ('Часовой пояс роутера: ' + schedStatus.tz) : 'Текущее системное время роутера'
	}, [icons.svg('clock', { size: 12, class: 'obs-inline-icon' }), 'Время роутера: ' + routerTimeTxt]);

	var cronBadge = E('span', {
		'class': 'xui-tag ' + (cronActive ? 'direct' : 'muted'),
		'title': cronActive ? 'Фоновая проверка расписаний по cron активна' : 'Нет активных расписаний — cron-задача не требуется'
	}, cronActive ? 'Cron активен' : 'Cron не требуется');

	var activeBadge = E('span', {
		'class': 'xui-tag ' + (activeRulesCount > 0 ? 'warn' : 'count')
	}, 'Активно: ' + activeRulesCount + ' / ' + rules.length);

	var toolbar = E('div', { 'class': 'xui-toolbar' }, [
		E('div', { 'class': 'xui-toolbar-left' }, [addBtn, syncBtn]),
		E('div', { 'class': 'xui-toolbar-right' }, [timeBadge, cronBadge, activeBadge])
	]);

	var bodyNode;
	if (!rules.length) {
		bodyNode = E('div', { 'class': 'xui-empty' }, [
			E('div', { 'style': 'font-size:var(--xui-text-md);font-weight:600;color:var(--obs-text);margin-bottom:6px;' }, 'Расписания доступа пока не созданы'),
			E('div', { 'style': 'max-width:560px;margin:0 auto 14px;color:var(--obs-text2);line-height:1.5;' },
				'Создавайте временные окна для всего прокси или отдельных секций и устройств: например, ночную блокировку интернета/прокси для детских устройств или отключение прокси в рабочие часы.'),
			E('button', {
				'type': 'button',
				'class': 'xui-btn primary',
				'click': function() { openScheduleRuleModal(ctx, h, null); }
			}, [icons.svg('plus', { size: 14, class: 'obs-inline-icon' }), 'Добавить расписание'])
		]);
	} else {
		var rows = rules.map(function(rule) {
			var rid = String(rule.id || rule['.name'] || '');
			var enabled = isRuleEnabled(rule);
			var st = (rid && statusRules[rid]) ? statusRules[rid] : null;
			var ruleState = (st && st.state) ? String(st.state) : (enabled ? 'waiting' : 'disabled');
			var action = rule.action === 'direct' ? 'direct' : 'block';
			var mode = rule.mode === 'allow_only_in_window' ? 'allow_only_in_window' : 'deny_in_window';
			var scope = rule.scope === 'sections' ? 'sections' : 'all_proxy';
			var secIds = toArrayTokens(rule.sections);
			var clients = toArrayTokens(rule.clients);
			var startT = String(rule.start_time || '00:00');
			var endT = String(rule.end_time || '23:59');
			var wrapsMidnight = parseTimeMinutes(startT) > parseTimeMinutes(endT);

			var toggleSw = makeScheduleSwitch(enabled, function(next, swBtn) {
				swBtn.disabled = true;
				var payload = Object.assign({}, rule, { id: rid, enabled: next ? '1' : '0' });
				truba_api.saveScheduleRule(payload).then(function(res) {
					if (!res || res.ok === false)
						throw new Error((res && (res.error || res.message)) || 'Не удалось переключить расписание');
					return truba_api.syncSchedules(false).catch(function() { return null; });
				}).then(function() {
					return refreshSchedulePanelsData(h);
				}).catch(function(err) {
					swBtn.disabled = false;
					setScheduleSwitchState(swBtn, !next);
					ui.addNotification(null, E('p', 'Ошибка переключения расписания: ' + ((err && err.message) || err || '')), 'danger');
				});
			}, 'Включить или отключить расписание');

			var scopeCell;
			if (scope === 'sections') {
				if (secIds.length) {
					scopeCell = E('div', { 'class': 'xui-cell-pills' }, secIds.map(function(sid) {
						var sec = sectionById[sid];
						var sName = sec ? (sec.name || sid) : sid;
						return E('span', { 'class': 'xui-tag proto', 'title': sid }, sName);
					}));
				} else {
					scopeCell = E('span', { 'class': 'xui-tag warn' }, 'Секции не выбраны');
				}
			} else {
				scopeCell = E('span', { 'class': 'xui-tag net' }, 'Весь прокси');
			}

			var clientsCell;
			if (!clients.length) {
				clientsCell = E('span', { 'class': 'xui-tag muted' }, 'Все клиенты');
			} else {
				var resolved = clients.map(function(entry) {
					return resolveClientDisplay(entry, snapClients);
				});
				var clientTags = resolved.slice(0, 3).map(function(info) {
					return E('span', { 'class': 'xui-tag addr', 'title': info.title }, info.shortLabel || info.label);
				});
				if (resolved.length > 3) {
					clientTags.push(E('span', {
						'class': 'xui-tag count',
						'title': resolved.slice(3).map(function(x) { return x.title; }).join('\n')
					}, '+' + (resolved.length - 3)));
				}
				clientsCell = E('div', { 'class': 'xui-cell-pills' }, clientTags);
			}

			var modeActionCell = E('div', { 'class': 'xui-cell-pills' }, [
				E('span', { 'class': 'xui-tag muted' }, mode === 'allow_only_in_window' ? 'Только в окне' : 'Запрет в окне'),
				E('span', { 'class': 'xui-tag ' + (action === 'direct' ? 'direct' : 'block') }, action === 'direct' ? 'Напрямую' : 'Заблокировать')
			]);

			var daysText = utils.formatDaysLabel(Array.isArray(rule.days) ? rule.days.join(',') : String(rule.days || ''));
			var scheduleCell = E('div', { 'style': 'display:flex;flex-direction:column;gap:3px;' }, [
				E('div', { 'class': 'xui-cell-inline' }, utils.notNull([
					E('span', { 'class': 'obs-mono', 'style': 'font-weight:600;' }, startT + ' – ' + endT),
					wrapsMidnight ? E('span', { 'class': 'xui-tag warn', 'title': 'Временной интервал переходит через полночь' }, 'через полночь') : null
				])),
				E('div', { 'class': 'sm-text-muted', 'style': 'font-size:var(--xui-text-xs);' }, daysText)
			]);

			var statusTagCls = ruleState === 'active'
				? (action === 'direct' ? 'warn' : 'block')
				: (ruleState === 'waiting' ? 'net' : 'muted');
			var statusLabel = ruleState === 'active'
				? 'Активно сейчас'
				: (ruleState === 'waiting' ? 'Ожидает' : 'Выключено');
			var statusCell = E('div', { 'class': 'xui-cell-pills' }, utils.notNull([
				E('span', { 'class': 'xui-tag ' + statusTagCls }, statusLabel),
				(st && st.fast_nft) ? E('span', {
					'class': 'xui-tag count',
					'title': 'Применяется на уровне nftables (fast-path без нагрузки на sing-box)'
				}, 'nft fast') : null
			]));

			var editBtn = E('button', {
				'type': 'button',
				'class': 'xui-icon-btn',
				'title': 'Редактировать расписание',
				'aria-label': 'Редактировать расписание',
				'click': function() { openScheduleRuleModal(ctx, h, rule); }
			}, icons.svg('edit', { size: 14 }));

			var deleteBtn = E('button', {
				'type': 'button',
				'class': 'xui-icon-btn danger',
				'title': 'Удалить расписание',
				'aria-label': 'Удалить расписание',
				'click': function() {
					var label = rule.name || rid;
					if (typeof window.confirm === 'function' && !window.confirm('Удалить расписание «' + label + '»?'))
						return;
					deleteBtn.disabled = true;
					truba_api.deleteScheduleRule(rid).then(function(res) {
						if (!res || res.ok === false)
							throw new Error((res && (res.error || res.message)) || 'Не удалось удалить расписание');
						return truba_api.syncSchedules(false).catch(function() { return null; });
					}).then(function() {
						ui.addNotification(null, E('p', 'Расписание «' + label + '» удалено'), 'info');
						return refreshSchedulePanelsData(h);
					}).catch(function(err) {
						deleteBtn.disabled = false;
						ui.addNotification(null, E('p', 'Ошибка удаления расписания: ' + ((err && err.message) || err || '')), 'danger');
					});
				}
			}, icons.svg('trash', { size: 14 }));

			return E('tr', {}, [
				E('td', { 'class': 'xui-col-tight', 'data-label': 'Вкл' }, toggleSw),
				E('td', { 'data-label': 'Название' }, E('strong', { 'style': 'font-weight:600;' }, rule.name || rid || '—')),
				E('td', { 'data-label': 'Область' }, scopeCell),
				E('td', { 'data-label': 'Клиенты' }, clientsCell),
				E('td', { 'data-label': 'Режим и Действие' }, modeActionCell),
				E('td', { 'data-label': 'Расписание' }, scheduleCell),
				E('td', { 'data-label': 'Статус' }, statusCell),
				E('td', { 'class': 'xui-col-tight', 'data-label': 'Действия' }, E('div', { 'class': 'xui-cell-inline' }, [editBtn, deleteBtn]))
			]);
		});

		bodyNode = E('div', { 'class': 'xui-table-wrap' }, [
			E('table', { 'class': 'xui-table' }, [
				E('thead', {}, E('tr', {}, [
					E('th', { 'class': 'xui-col-tight' }, 'Вкл'),
					E('th', {}, 'Название'),
					E('th', {}, 'Область'),
					E('th', {}, 'Клиенты'),
					E('th', {}, 'Режим и Действие'),
					E('th', {}, 'Расписание'),
					E('th', {}, 'Статус'),
					E('th', { 'class': 'xui-col-tight' }, 'Действия')
				])),
				E('tbody', {}, rows)
			])
		]);
	}

	return E('div', { 'id': 'sm-proxy-schedules-panel', 'class': 'xui-wrap', 'style': 'display:flex;flex-direction:column;gap:12px;' }, [
		E('section', { 'class': 'xui-card' }, [
			E('div', { 'class': 'xui-card-body' }, toolbar),
			bodyNode
		])
	]);
}

return baseclass.extend({
	drawProxyLiveChart: drawProxyLiveChart,
	buildProxyRulesPanel: buildProxyRulesPanel,
	buildProxyProvidersPanel: buildProxyProvidersPanel,
	buildProxyLogsPanel: buildProxyLogsPanel,
	buildProxySchedulesPanel: buildProxySchedulesPanel
});
