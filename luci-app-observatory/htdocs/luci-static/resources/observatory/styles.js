'use strict';
'require baseclass';

var THEMES = [
	{
		id: 'calm-slate',
		name: 'Graphite · спокойный графит',
		shortName: 'Graphite',
		mode: 'dark',
		group: 'universal',
		desc: 'нейтральный тёмный графит с приглушённым синим и шалфейным акцентом',
		swatches: ['#13161b', '#1a1e25', '#6da3d8', '#63b38f']
	},
	{
		id: 'nord-mist',
		name: 'Nord · мягкий север',
		shortName: 'Nord',
		mode: 'dark',
		group: 'universal',
		desc: 'сдержанная арктическая палитра с мягким голубым и спокойным контрастом',
		swatches: ['#1e232c', '#252b36', '#7fb2c6', '#89b58c']
	},
	{
		id: 'light',
		name: 'Daylight · светлая',
		shortName: 'Daylight',
		mode: 'light',
		group: 'universal',
		desc: 'нейтральная дневная палитра без бликов со светлой шапкой и чётким контрастом',
		swatches: ['#f2f4f7', '#ffffff', '#2563a6', '#1f7a56']
	},
	{
		id: 'warm-paper',
		name: 'Warm Paper · тёплая бумага',
		shortName: 'Warm Paper',
		mode: 'light',
		group: 'universal',
		desc: 'тёплый спокойный фон с пониженной яркостью и глубоким бирюзовым акцентом',
		swatches: ['#f3efe7', '#fbf9f4', '#2a6a82', '#2d7053']
	},
	{
		id: 'openwrt',
		name: 'OpenWrt · авто',
		shortName: 'OpenWrt',
		mode: 'auto',
		sub: 'системная тема',
		group: 'system',
		desc: 'наследует активную палитру OpenWrt / LuCI (тёмный режим, поверхности и системные акценты)',
		swatches: ['#222222', '#f5f5f5', '#0069d6', '#38a169']
	}
];

var DEFAULT_THEME_ID = 'calm-slate';

var KNOWN_THEME_IDS = ['calm-slate', 'nord-mist', 'light', 'warm-paper', 'openwrt'];

var LEGACY_THEME_MAP = {
	'nord': 'nord-mist',
	'emerald': 'nord-mist',
	'sage-dusk': 'nord-mist',
	'warm': 'warm-paper',
	'sand': 'warm-paper',
	'clean-light': 'light',
	'daylight': 'light',
	'dark': 'calm-slate',
	'radar': 'calm-slate',
	'slate': 'calm-slate',
	'amber': 'calm-slate',
	'crimson': 'calm-slate',
	'midnight': 'calm-slate',
	'graphite': 'calm-slate',
	'terminal': 'calm-slate'
};

var _openwrtThemeState = {
	vars: null,
	mode: 'light',
	swatches: ['#222222', '#f5f5f5', '#0069d6', '#38a169'],
	inlineKeys: [],
	observer: null,
	mqAttached: false,
	listeners: []
};

function clampByte(n) {
	return Math.max(0, Math.min(255, Math.round(Number(n) || 0)));
}

function rgbToHex(r, g, b) {
	var toH = function(v) {
		var s = clampByte(v).toString(16);
		return s.length < 2 ? ('0' + s) : s;
	};
	return '#' + toH(r) + toH(g) + toH(b);
}

function parseCssColor(str) {
	var s = String(str || '').trim();
	if (!s || s === 'transparent' || s === 'none' || s === 'inherit' || s === 'initial') return null;
	if (s.charAt(0) === '#') {
		var h = s.slice(1);
		if (h.length === 3 || h.length === 4) {
			var r3 = parseInt(h[0] + h[0], 16);
			var g3 = parseInt(h[1] + h[1], 16);
			var b3 = parseInt(h[2] + h[2], 16);
			var a3 = h.length === 4 ? (parseInt(h[3] + h[3], 16) / 255) : 1;
			if (isFinite(r3) && isFinite(g3) && isFinite(b3) && a3 > 0.05) return { r: r3, g: g3, b: b3, a: a3 };
		} else if (h.length === 6 || h.length === 8) {
			var r6 = parseInt(h.slice(0, 2), 16);
			var g6 = parseInt(h.slice(2, 4), 16);
			var b6 = parseInt(h.slice(4, 6), 16);
			var a6 = h.length === 8 ? (parseInt(h.slice(6, 8), 16) / 255) : 1;
			if (isFinite(r6) && isFinite(g6) && isFinite(b6) && a6 > 0.05) return { r: r6, g: g6, b: b6, a: a6 };
		}
		return null;
	}
	var m = s.match(/^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i);
	if (m) {
		var alpha = 1;
		if (m[4] !== undefined) {
			alpha = String(m[4]).indexOf('%') >= 0 ? (parseFloat(m[4]) / 100) : parseFloat(m[4]);
		}
		if (!isFinite(alpha) || alpha <= 0.05) return null;
		return { r: clampByte(m[1]), g: clampByte(m[2]), b: clampByte(m[3]), a: Math.min(1, alpha) };
	}
	return null;
}

function firstColorFromCssValue(val) {
	var s = String(val || '').trim();
	if (!s) return null;
	var direct = parseCssColor(s);
	if (direct) return direct;
	var matches = s.match(/rgba?\([^)]+\)|#[0-9a-fA-F]{3,8}/g);
	if (matches) {
		for (var i = 0; i < matches.length; i++) {
			var c = parseCssColor(matches[i]);
			if (c) return c;
		}
	}
	return null;
}

function colorLuminance(c) {
	if (!c) return 0;
	var lin = function(v) {
		var x = v / 255;
		return x <= 0.03928 ? (x / 12.92) : Math.pow((x + 0.055) / 1.055, 2.4);
	};
	return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

function contrastRatio(c1, c2) {
	var l1 = colorLuminance(c1);
	var l2 = colorLuminance(c2);
	var hi = Math.max(l1, l2);
	var lo = Math.min(l1, l2);
	return (hi + 0.05) / (lo + 0.05);
}

function mixColors(c1, c2, t) {
	var a = parseCssColor(c1) || (typeof c1 === 'object' ? c1 : { r: 0, g: 0, b: 0 });
	var b = parseCssColor(c2) || (typeof c2 === 'object' ? c2 : { r: 255, g: 255, b: 255 });
	var k = Math.max(0, Math.min(1, Number(t) || 0));
	return rgbToHex(
		a.r + (b.r - a.r) * k,
		a.g + (b.g - a.g) * k,
		a.b + (b.b - a.b) * k
	);
}

function ensureContrastHex(fgInput, bgInput, minRatio, lightFallback, darkFallback) {
	var bg = parseCssColor(bgInput) || { r: 24, g: 28, b: 34 };
	var fg = parseCssColor(fgInput) || parseCssColor(colorLuminance(bg) < 0.35 ? (lightFallback || '#eef2f6') : (darkFallback || '#1b2028'));
	if (contrastRatio(fg, bg) >= minRatio) return rgbToHex(fg.r, fg.g, fg.b);
	var target = colorLuminance(bg) < 0.35
		? (parseCssColor(lightFallback) || { r: 242, g: 245, b: 249 })
		: (parseCssColor(darkFallback) || { r: 20, g: 24, b: 32 });
	for (var step = 1; step <= 12; step++) {
		var candHex = mixColors(fg, target, step / 12);
		var cand = parseCssColor(candHex);
		if (cand && contrastRatio(cand, bg) >= minRatio) return candHex;
	}
	return rgbToHex(target.r, target.g, target.b);
}

function readOpenWrtCssColor(csRoot, csBody, names) {
	for (var i = 0; i < names.length; i++) {
		var nm = names[i];
		var raw = (csRoot && csRoot.getPropertyValue) ? csRoot.getPropertyValue(nm) : '';
		if (!raw || !raw.trim()) {
			raw = (csBody && csBody.getPropertyValue) ? csBody.getPropertyValue(nm) : '';
		}
		if (raw && raw.trim()) {
			var parsed = firstColorFromCssValue(raw);
			if (parsed) return parsed;
		}
	}
	return null;
}

function clearOpenWrtInlineVars(el) {
	if (!el || !el.style || typeof el.style.removeProperty !== 'function') return;
	var keys = _openwrtThemeState.inlineKeys || [];
	for (var i = 0; i < keys.length; i++) {
		el.style.removeProperty(keys[i]);
	}
	el.style.removeProperty('color-scheme');
}

function applyOpenWrtInlineVars(el, vars, mode) {
	if (!el || !el.style || typeof el.style.setProperty !== 'function' || !vars) return;
	var keys = Object.keys(vars);
	for (var i = 0; i < keys.length; i++) {
		el.style.setProperty(keys[i], vars[keys[i]]);
	}
	el.style.colorScheme = (mode === 'light') ? 'light' : 'dark';
}

function resolveOpenWrtThemeVars() {
	if (typeof document === 'undefined' || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
		var ssrDesc = {
			mode: 'dark',
			bg0: '#16191e', bg1: '#1d2128', bg2: '#252a33', bg3: '#2e3440',
			line: '#2d333f', line2: '#3f4756', borderStrong: '#566175', barBg: '#12151a',
			barText: '#e6eaf0', barText2: '#b8c1cf', barMuted: '#8894a8',
			text: '#eaeef4', text2: '#b8c1cf', text3: '#8894a8',
			cyan: '#4da3ff', mint: '#4cc38a', amber: '#e0a94f', red: '#e36b70', magenta: '#a68ce0',
			accentHover: '#74b8ff', btnPrimaryFg: '#ffffff',
			series: ['#4da3ff', '#4cc38a', '#a68ce0', '#e0a94f', '#3ab5b0', '#7c93d4', '#e36b70', '#8aa778']
		};
		return {
			mode: 'dark',
			vars: computeThemeTokenVars(ssrDesc),
			swatches: [ssrDesc.barBg, ssrDesc.bg1, ssrDesc.cyan, ssrDesc.mint]
		};
	}

	var de = document.documentElement;
	var body = document.body;
	var wrap = document.querySelector ? document.querySelector('.sm-wrap') : null;
	clearOpenWrtInlineVars(de);
	clearOpenWrtInlineVars(wrap);

	var csRoot = de ? window.getComputedStyle(de) : null;
	var csBody = body ? window.getComputedStyle(body) : null;

	var owBgLow = readOpenWrtCssColor(csRoot, csBody, ['--background-color-low']);
	var owBgMed = readOpenWrtCssColor(csRoot, csBody, ['--background-color-medium']);
	var owBgHigh = readOpenWrtCssColor(csRoot, csBody, ['--background-color-high']);

	var owTextHighest = readOpenWrtCssColor(csRoot, csBody, ['--text-color-highest']);
	var owTextHigh = readOpenWrtCssColor(csRoot, csBody, ['--text-color-high']);
	var owTextMed = readOpenWrtCssColor(csRoot, csBody, ['--text-color-medium']);
	var owTextLow = readOpenWrtCssColor(csRoot, csBody, ['--text-color-low']);

	var owBorderLow = readOpenWrtCssColor(csRoot, csBody, ['--border-color-low']);
	var owBorderMed = readOpenWrtCssColor(csRoot, csBody, ['--border-color-medium']);
	var owBorderHigh = readOpenWrtCssColor(csRoot, csBody, ['--border-color-high']);

	var owPrimary = readOpenWrtCssColor(csRoot, csBody, ['--primary-color-high', '--primary-color-medium']);
	var owSuccess = readOpenWrtCssColor(csRoot, csBody, ['--success-color-high', '--success-color-medium']);
	var owWarn = readOpenWrtCssColor(csRoot, csBody, ['--warn-color-high', '--warning-color-high']);
	var owError = readOpenWrtCssColor(csRoot, csBody, ['--error-color-high', '--danger-color-high']);

	var bodyBgCol = null;
	if (csBody && body && !body.classList.contains('obs-fs-active') && !body.classList.contains('obs-fullscreen')) {
		bodyBgCol = parseCssColor(csBody.backgroundColor);
	}
	var isDarkAttr = !!(
		(de && (de.getAttribute('data-darkmode') === 'true' || de.getAttribute('data-theme') === 'dark')) ||
		(body && (body.getAttribute('data-darkmode') === 'true' || body.getAttribute('data-theme') === 'dark'))
	);
	var isDark = isDarkAttr;
	if (!isDark) {
		var probeBg = owBgHigh || owBgMed || owBgLow || bodyBgCol;
		if (probeBg) {
			isDark = colorLuminance(probeBg) < 0.35;
		} else if (window.matchMedia) {
			try { isDark = !!window.matchMedia('(prefers-color-scheme: dark)').matches; } catch (e) {}
		}
	}

	var bg0, bg1, bg2, bg3;
	var bgCandidates = [owBgLow, owBgMed, owBgHigh].filter(function(x) { return !!x; });
	if (bgCandidates.length) {
		bgCandidates.sort(function(a, b) { return colorLuminance(a) - colorLuminance(b); });
		if (isDark) {
			bg0 = rgbToHex(bgCandidates[0].r, bgCandidates[0].g, bgCandidates[0].b);
			var midDark = bgCandidates[Math.min(1, bgCandidates.length - 1)];
			var midDarkHex = rgbToHex(midDark.r, midDark.g, midDark.b);
			bg1 = colorLuminance(midDark) > colorLuminance(bgCandidates[0]) + 0.008
				? midDarkHex
				: mixColors(bg0, '#ffffff', 0.045);
			bg2 = mixColors(bg1, '#ffffff', 0.055);
			bg3 = mixColors(bg2, '#ffffff', 0.065);
		} else {
			var brightest = bgCandidates[bgCandidates.length - 1];
			var darkerLight = bgCandidates[0];
			bg1 = rgbToHex(brightest.r, brightest.g, brightest.b);
			bg0 = colorLuminance(darkerLight) < colorLuminance(brightest) - 0.012
				? rgbToHex(darkerLight.r, darkerLight.g, darkerLight.b)
				: mixColors(bg1, '#1e293b', 0.055);
			bg2 = mixColors(bg1, bg0, 0.58);
			bg3 = mixColors(bg0, '#1e293b', 0.045);
		}
	} else if (bodyBgCol) {
		var bodyHex = rgbToHex(bodyBgCol.r, bodyBgCol.g, bodyBgCol.b);
		if (isDark) {
			bg0 = bodyHex;
			bg1 = mixColors(bg0, '#ffffff', 0.045);
			bg2 = mixColors(bg1, '#ffffff', 0.055);
			bg3 = mixColors(bg2, '#ffffff', 0.065);
		} else {
			bg0 = mixColors(bodyHex, '#1e293b', 0.045);
			bg1 = bodyHex;
			bg2 = mixColors(bg1, bg0, 0.58);
			bg3 = mixColors(bg0, '#1e293b', 0.05);
		}
	} else if (isDark) {
		bg0 = '#16191e';
		bg1 = '#1d2128';
		bg2 = '#252a33';
		bg3 = '#2e3440';
	} else {
		bg0 = '#f1f3f6';
		bg1 = '#ffffff';
		bg2 = '#f6f7f9';
		bg3 = '#eaedf2';
	}

	var text = ensureContrastHex(owTextHighest || owTextHigh, bg1, 7.0, '#eef2f6', '#1a202c');
	var text2 = ensureContrastHex(owTextHigh || owTextMed || mixColors(text, bg1, 0.28), bg1, 4.6, '#c2cbd8', '#475569');
	var text3 = ensureContrastHex(owTextMed || owTextLow || mixColors(text, bg1, 0.45), bg1, 3.2, '#8d99ab', '#64748b');

	var line = owBorderLow
		? rgbToHex(owBorderLow.r, owBorderLow.g, owBorderLow.b)
		: mixColors(bg1, text, isDark ? 0.12 : 0.11);
	var line2 = owBorderMed
		? rgbToHex(owBorderMed.r, owBorderMed.g, owBorderMed.b)
		: mixColors(bg1, text, isDark ? 0.20 : 0.19);
	var borderStrong = owBorderHigh
		? rgbToHex(owBorderHigh.r, owBorderHigh.g, owBorderHigh.b)
		: mixColors(bg1, text, isDark ? 0.30 : 0.28);

	var cyan = ensureContrastHex(owPrimary || (isDark ? '#4da3ff' : '#0069d6'), bg1, 3.6, '#6ab3ff', '#0056b3');
	var mint = ensureContrastHex(owSuccess || (isDark ? '#4cc38a' : '#1e7e4f'), bg1, 3.4, '#5fd19a', '#166534');
	var amber = ensureContrastHex(owWarn || (isDark ? '#e0a94f' : '#a86400'), bg1, 3.4, '#eab863', '#92400e');
	var red = ensureContrastHex(owError || (isDark ? '#e36b70' : '#c53030'), bg1, 3.6, '#ed8084', '#b91c1c');
	var magenta = ensureContrastHex(isDark ? '#a68ce0' : '#6f42c1', bg1, 3.4, '#b8a0eb', '#5b21b6');
	var accentHover = mixColors(cyan, isDark ? '#ffffff' : '#000000', 0.16);
	var btnPrimaryFg = colorLuminance(parseCssColor(cyan)) > 0.42 ? '#0f141c' : '#ffffff';

	var barBg = isDark ? '#14171c' : '#24292f';
	var barText = '#f1f5f9';
	var hdr = document.querySelector ? (document.querySelector('body > header') || document.querySelector('.main > header')) : null;
	if (hdr && (!wrap || !wrap.contains(hdr))) {
		try {
			var csHdr = window.getComputedStyle(hdr);
			var hdrBg = parseCssColor(csHdr.backgroundColor) || firstColorFromCssValue(csHdr.backgroundImage);
			if (hdrBg) barBg = rgbToHex(hdrBg.r, hdrBg.g, hdrBg.b);
			var hdrLink = hdr.querySelector ? hdr.querySelector('a') : null;
			var hdrFg = parseCssColor(csHdr.color) || (hdrLink ? parseCssColor(window.getComputedStyle(hdrLink).color) : null);
			if (hdrFg) barText = rgbToHex(hdrFg.r, hdrFg.g, hdrFg.b);
		} catch (e) {}
	}
	barText = ensureContrastHex(barText, barBg, 5.5, '#f1f5f9', '#1b2028');
	var barIsLight = colorLuminance(parseCssColor(barBg)) >= 0.35;
	var barText2 = mixColors(barText, barBg, barIsLight ? 0.24 : 0.22);
	var barMuted = mixColors(barText, barBg, barIsLight ? 0.42 : 0.40);

	var desc = {
		mode: isDark ? 'dark' : 'light',
		bg0: bg0, bg1: bg1, bg2: bg2, bg3: bg3,
		line: line, line2: line2, borderStrong: borderStrong,
		barBg: barBg, barText: barText, barText2: barText2, barMuted: barMuted,
		text: text, text2: text2, text3: text3,
		cyan: cyan, mint: mint, amber: amber, red: red, magenta: magenta,
		accentHover: accentHover, btnPrimaryFg: btnPrimaryFg,
		glow: 'transparent', kpiGlow: 'transparent', topoGlow: 'transparent', scanlineOpacity: '0',
		series: [cyan, mint, magenta, amber, '#3ab5b0', '#6378c9', red, '#6a994e']
	};
	var vars = computeThemeTokenVars(desc);
	_openwrtThemeState.inlineKeys = Object.keys(vars);
	_openwrtThemeState.vars = vars;
	_openwrtThemeState.mode = desc.mode;
	_openwrtThemeState.swatches = [barBg, bg1, cyan, mint];
	return {
		mode: desc.mode,
		vars: vars,
		swatches: _openwrtThemeState.swatches.slice()
	};
}

function onOpenWrtThemeChange(fn) {
	if (typeof fn !== 'function') return function() {};
	_openwrtThemeState.listeners.push(fn);
	return function() {
		var idx = _openwrtThemeState.listeners.indexOf(fn);
		if (idx >= 0) _openwrtThemeState.listeners.splice(idx, 1);
	};
}

function ensureOpenWrtThemeObserver() {
	if (typeof document === 'undefined') return;
	if (!_openwrtThemeState.observer && typeof MutationObserver === 'function') {
		try {
			_openwrtThemeState.observer = new MutationObserver(function() {
				var de = document.documentElement;
				var wrap = document.querySelector ? document.querySelector('.sm-wrap') : null;
				var cur = (wrap && wrap.getAttribute('data-sm-theme')) || (de && de.getAttribute('data-sm-theme')) || '';
				if (cur !== 'openwrt') return;
				applyTheme('openwrt', wrap);
				var list = _openwrtThemeState.listeners.slice();
				for (var i = 0; i < list.length; i++) {
					try { list[i](_openwrtThemeState.mode); } catch (e) {}
				}
			});
			var opts = { attributes: true, attributeFilter: ['data-darkmode', 'data-theme', 'class'] };
			if (document.documentElement) _openwrtThemeState.observer.observe(document.documentElement, opts);
			if (document.body) _openwrtThemeState.observer.observe(document.body, opts);
		} catch (e) {}
	}
	if (!_openwrtThemeState.mqAttached && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
		_openwrtThemeState.mqAttached = true;
		try {
			var mq = window.matchMedia('(prefers-color-scheme: dark)');
			var onMq = function() {
				var de = document.documentElement;
				var wrap = document.querySelector ? document.querySelector('.sm-wrap') : null;
				var cur = (wrap && wrap.getAttribute('data-sm-theme')) || (de && de.getAttribute('data-sm-theme')) || '';
				if (cur !== 'openwrt') return;
				applyTheme('openwrt', wrap);
				var list = _openwrtThemeState.listeners.slice();
				for (var i = 0; i < list.length; i++) {
					try { list[i](_openwrtThemeState.mode); } catch (e) {}
				}
			};
			if (mq) {
				if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onMq);
				else if (typeof mq.addListener === 'function') mq.addListener(onMq);
			}
		} catch (e2) {}
	}
}

function getThemeMeta(themeId) {
	var norm = normalizeThemeId(themeId);
	for (var i = 0; i < THEMES.length; i++) {
		if (THEMES[i].id === norm) {
			if (norm === 'openwrt') {
				if (!_openwrtThemeState.vars && typeof document !== 'undefined')
					resolveOpenWrtThemeVars();
				return Object.assign({}, THEMES[i], {
					mode: _openwrtThemeState.mode || 'dark',
					isAuto: true,
					swatches: (_openwrtThemeState.swatches && _openwrtThemeState.swatches.length)
						? _openwrtThemeState.swatches.slice()
						: THEMES[i].swatches
				});
			}
			return THEMES[i];
		}
	}
	return THEMES[0];
}

function normalizeThemeId(themeId) {
	var id = String(themeId || DEFAULT_THEME_ID).toLowerCase().trim();
	if (KNOWN_THEME_IDS.indexOf(id) >= 0)
		return id;
	if (LEGACY_THEME_MAP[id])
		return LEGACY_THEME_MAP[id];
	return DEFAULT_THEME_ID;
}

function applyTheme(themeId, wrapEl) {
	var norm = normalizeThemeId(themeId);
	var mode = 'dark';
	var resolved = null;
	if (norm === 'openwrt') {
		resolved = resolveOpenWrtThemeVars();
		mode = resolved.mode === 'light' ? 'light' : 'dark';
		ensureOpenWrtThemeObserver();
	} else {
		var meta = getThemeMeta(norm);
		mode = (meta && meta.mode === 'light') ? 'light' : 'dark';
	}
	if (typeof document !== 'undefined') {
		var de = document.documentElement;
		var wrap = wrapEl || (document.querySelector ? document.querySelector('.sm-wrap') : null);
		var portals = document.querySelectorAll ? document.querySelectorAll('.xui-modal-backdrop, .xui-dropdown-portal, .obs-toast-stack') : [];
		var targets = [];
		if (de) targets.push(de);
		if (wrap) targets.push(wrap);
		for (var i = 0; i < portals.length; i++) {
			if (portals[i]) targets.push(portals[i]);
		}
		for (var j = 0; j < targets.length; j++) {
			var el = targets[j];
			if (typeof el.setAttribute === 'function') {
				el.setAttribute('data-sm-theme', norm);
				el.setAttribute('data-sm-mode', mode);
				el.setAttribute('data-obs-mode', mode);
			}
			if (norm === 'openwrt' && resolved && resolved.vars) {
				applyOpenWrtInlineVars(el, resolved.vars, mode);
			} else {
				clearOpenWrtInlineVars(el);
			}
		}
	}
	return norm;
}

function applyFullscreen(enabled, wrapEl) {
	var on = (enabled === undefined || enabled === null) ? true : Boolean(enabled);
	if (typeof document !== 'undefined') {
		var de = document.documentElement;
		var body = document.body;
		var wrap = wrapEl || (document.querySelector ? document.querySelector('.sm-wrap') : null);
		if (de && de.classList) {
			de.classList.toggle('obs-fs-active', on);
			de.classList.toggle('obs-fullscreen', on);
		}
		if (body && body.classList) {
			body.classList.toggle('obs-fs-active', on);
			body.classList.toggle('obs-fullscreen', on);
		}
		if (wrap && wrap.classList) wrap.classList.toggle('obs-fullscreen', on);
	}
	return on;
}

var DENSITIES = [
	{ id: 'normal',  name: 'Обычная',       desc: 'Стандартные отступы, поля и размер элементов' },
	{ id: 'compact', name: 'Компактная',    desc: 'Уменьшенные отступы, таблицы, формы и карточки во всех вкладках' },
	{ id: 'dense',   name: 'Плотная (NOC)', desc: 'Максимум данных на экране, плотные таблицы и контролы' }
];

var KNOWN_DENSITY_IDS = ['normal', 'compact', 'dense'];

function normalizeDensityId(densityId) {
	var id = String(densityId || 'normal').toLowerCase().trim();
	if (KNOWN_DENSITY_IDS.indexOf(id) >= 0)
		return id;
	return 'normal';
}

function applyDensity(densityId, wrapEl) {
	var norm = normalizeDensityId(densityId);
	if (typeof document !== 'undefined') {
		var de = document.documentElement;
		var wrap = wrapEl || (document.querySelector ? document.querySelector('.sm-wrap') : null);
		if (de && typeof de.setAttribute === 'function')
			de.setAttribute('data-sm-density', norm);
		if (wrap && typeof wrap.setAttribute === 'function')
			wrap.setAttribute('data-sm-density', norm);
		var portals = document.querySelectorAll ? document.querySelectorAll('.xui-modal-backdrop, .xui-dropdown-portal, .obs-toast-stack') : [];
		for (var i = 0; i < portals.length; i++)
			portals[i].setAttribute('data-sm-density', norm);
	}
	return norm;
}

var FONTS = [
	{ id: 'inter',  name: 'Inter (стандарт)', desc: 'Локальный гротеск Inter + IBM Plex Mono для IP, MAC, логов и конфигов' },
	{ id: 'plex',   name: 'IBM Plex Sans',    desc: 'Гуманистический IBM Plex Sans повышенной читаемости + IBM Plex Mono' },
	{ id: 'system', name: 'Системный (OS)',   desc: 'Шрифт операционной системы (Segoe UI / SF Pro / Roboto)' },
	{ id: 'mono',   name: 'IBM Plex Mono',    desc: 'Читаемый моноширинный IBM Plex Mono для всего интерфейса — таблицы и логи' }
];

var KNOWN_FONT_IDS = ['inter', 'plex', 'system', 'mono'];

function normalizeFontId(fontId) {
	var id = String(fontId || 'inter').toLowerCase().trim();
	if (KNOWN_FONT_IDS.indexOf(id) >= 0)
		return id;
	return 'inter';
}

function applyFont(fontId, wrapEl) {
	var norm = normalizeFontId(fontId);
	if (typeof document !== 'undefined') {
		var de = document.documentElement;
		var wrap = wrapEl || (document.querySelector ? document.querySelector('.sm-wrap') : null);
		if (de && typeof de.setAttribute === 'function')
			de.setAttribute('data-sm-font', norm);
		if (wrap && typeof wrap.setAttribute === 'function')
			wrap.setAttribute('data-sm-font', norm);
		var portals = document.querySelectorAll ? document.querySelectorAll('.xui-modal-backdrop, .xui-dropdown-portal, .obs-toast-stack') : [];
		for (var i = 0; i < portals.length; i++)
			portals[i].setAttribute('data-sm-font', norm);
	}
	return norm;
}

var FONT_SIZES = [
	{ id: 'sm', name: 'Мелкий',   pct: '90%',  desc: 'Компактный текст (90%)' },
	{ id: 'md', name: 'Обычный',  pct: '100%', desc: 'Стандартный масштаб шрифта (100%)' },
	{ id: 'lg', name: 'Крупный',  pct: '112%', desc: 'Увеличенный текст для комфортного чтения (112%)' },
	{ id: 'xl', name: 'Максимум', pct: '124%', desc: 'Крупный шрифт для HiDPI и экранов на расстоянии (124%)' }
];

var KNOWN_FONT_SIZE_IDS = ['sm', 'md', 'lg', 'xl'];

function normalizeFontSizeId(sizeId) {
	var id = String(sizeId || 'md').toLowerCase().trim();
	if (KNOWN_FONT_SIZE_IDS.indexOf(id) >= 0)
		return id;
	return 'md';
}

function applyFontSize(sizeId, wrapEl) {
	var norm = normalizeFontSizeId(sizeId);
	if (typeof document !== 'undefined') {
		var de = document.documentElement;
		var wrap = wrapEl || (document.querySelector ? document.querySelector('.sm-wrap') : null);
		if (de && typeof de.setAttribute === 'function')
			de.setAttribute('data-sm-font-size', norm);
		if (wrap && typeof wrap.setAttribute === 'function')
			wrap.setAttribute('data-sm-font-size', norm);
		var portals = document.querySelectorAll ? document.querySelectorAll('.xui-modal-backdrop, .xui-dropdown-portal, .obs-toast-stack') : [];
		for (var i = 0; i < portals.length; i++)
			portals[i].setAttribute('data-sm-font-size', norm);
	}
	return norm;
}

function applyAnim(enabled) {
	var on = (enabled === undefined || enabled === null) ? true : Boolean(enabled);
	if (typeof document !== 'undefined') {
		var de = document.documentElement;
		var body = document.body;
		if (de && de.classList) de.classList.toggle('obs-anim-off', !on);
		if (body && body.classList) body.classList.toggle('obs-anim-off', !on);
	}
	return on;
}

function copyUiAttrs(el) {
	if (!el || typeof document === 'undefined') return;
	var src = document.querySelector('.sm-wrap') || document.documentElement;
	var de = document.documentElement;
	['data-sm-theme', 'data-sm-mode', 'data-obs-mode', 'data-sm-density', 'data-sm-font', 'data-sm-font-size'].forEach(function(attr) {
		var val = (src && src.getAttribute && src.getAttribute(attr)) || (de && de.getAttribute && de.getAttribute(attr)) || '';
		if (val) el.setAttribute(attr, val);
	});
	var curTheme = (el.getAttribute && el.getAttribute('data-sm-theme')) || '';
	if (curTheme === 'openwrt' && _openwrtThemeState.vars) {
		applyOpenWrtInlineVars(el, _openwrtThemeState.vars, _openwrtThemeState.mode);
	} else {
		clearOpenWrtInlineVars(el);
	}
}

function hexToRgba(hex, alpha) {
	var parsed = parseCssColor(hex);
	if (parsed) {
		return 'rgba(' + parsed.r + ', ' + parsed.g + ', ' + parsed.b + ', ' + alpha + ')';
	}
	var h = String(hex || '').replace(/^#/, '');
	if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
	var r = parseInt(h.slice(0, 2), 16) || 0;
	var g = parseInt(h.slice(2, 4), 16) || 0;
	var b = parseInt(h.slice(4, 6), 16) || 0;
	return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + alpha + ')';
}

function computeThemeTokenVars(t) {
	var isLight = (t.mode === 'light');
	var vars = {};
	vars['--obs-bg0'] = t.bg0;
	vars['--obs-bg1'] = t.bg1;
	vars['--obs-bg2'] = t.bg2;
	vars['--obs-bg3'] = t.bg3;
	vars['--obs-line'] = t.line;
	vars['--obs-line2'] = t.line2;
	vars['--obs-text'] = t.text;
	vars['--obs-text2'] = t.text2;
	vars['--obs-text3'] = t.text3;
	vars['--obs-cyan'] = t.cyan;
	vars['--obs-accent'] = 'var(--obs-cyan)';
	vars['--obs-select-arrow'] = 'url("data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 16 16%22%3E%3Cpath d=%22m3.5 6 4.5 4.5L12.5 6%22 fill=%22none%22 stroke=%22' + encodeURIComponent(String(t.text2 || '#8993a4')) + '%22 stroke-width=%221.6%22 stroke-linecap=%22round%22 stroke-linejoin=%22round%22/%3E%3C/svg%3E")';
	vars['--obs-mint'] = t.mint;
	vars['--obs-amber'] = t.amber;
	vars['--obs-red'] = t.red;
	vars['--obs-magenta'] = t.magenta;
	vars['--obs-bar-bg'] = t.barBg;
	vars['--obs-bar-text'] = t.barText || t.text;
	vars['--obs-bar-text2'] = t.barText2 || t.text2;
	vars['--obs-bar-muted'] = t.barMuted || t.text3;
	var barAccent = ensureContrastHex(t.cyan, t.barBg, 4.5, '#7cc4ff', '#0056b3');
	vars['--obs-bar-accent'] = barAccent;
	vars['--obs-bar-accent-bg'] = hexToRgba(barAccent, 0.14);
	vars['--obs-glow'] = t.glow != null ? t.glow : 'transparent';
	vars['--obs-kpi-glow'] = t.kpiGlow != null ? t.kpiGlow : 'transparent';
	vars['--obs-topo-glow'] = t.topoGlow != null ? t.topoGlow : 'transparent';
	vars['--obs-scanline-opacity'] = t.scanlineOpacity != null ? String(t.scanlineOpacity) : '0';
	vars['--obs-row-hover'] = t.rowHover || hexToRgba(t.cyan, 0.055);
	vars['--obs-accent-hover-bg'] = t.accentHoverBg || hexToRgba(t.cyan, isLight ? 0.16 : 0.20);
	vars['--obs-selection-bg'] = t.selectionBg || hexToRgba(t.cyan, isLight ? 0.18 : 0.24);
	vars['--obs-switch-track-on'] = t.switchTrackOn || hexToRgba(t.cyan, isLight ? 0.22 : 0.26);
	vars['--obs-success-track-on'] = t.successTrackOn || hexToRgba(t.mint, isLight ? 0.22 : 0.25);
	vars['--obs-danger-hover-bg'] = t.dangerHoverBg || hexToRgba(t.red, isLight ? 0.16 : 0.22);
	vars['--obs-backdrop'] = t.backdrop || (isLight ? 'rgba(20, 26, 36, 0.34)' : 'rgba(6, 9, 14, 0.60)');
	vars['--obs-shadow'] = t.shadow || (isLight ? '0 8px 24px rgba(20, 26, 36, 0.10)' : '0 8px 24px rgba(0, 0, 0, 0.32)');
	vars['--obs-shadow-lg'] = t.shadowLg || (isLight ? '0 16px 40px rgba(20, 26, 36, 0.16)' : '0 16px 44px rgba(0, 0, 0, 0.44)');
	vars['--obs-scrollbar'] = t.scrollbar || hexToRgba(t.text2, 0.24);
	vars['--obs-pulse-ring'] = hexToRgba(t.mint, isLight ? 0.34 : 0.44);
	vars['--obs-edge-flow'] = hexToRgba(t.cyan, isLight ? 0.50 : 0.45);
	vars['--obs-edge-dns'] = hexToRgba(t.magenta, isLight ? 0.48 : 0.42);
	vars['--obs-edge-blocked'] = hexToRgba(t.red, isLight ? 0.55 : 0.50);
	vars['--obs-node-glow'] = hexToRgba(t.cyan, 0.35);
	var series = t.series || [t.cyan, t.mint, t.magenta, t.amber, t.cyan, t.mint, t.red, t.text2];
	for (var si = 0; si < 8; si++) {
		vars['--obs-chart-series-' + (si + 1)] = series[si] || t.cyan;
	}
	vars['--obs-bg'] = 'var(--obs-bg0)';
	vars['--obs-surface'] = 'var(--obs-bg1)';
	vars['--obs-surface-2'] = 'var(--obs-bg2)';
	vars['--obs-surface-sunk'] = 'var(--obs-bg0)';
	vars['--obs-border'] = 'var(--obs-line)';
	vars['--obs-border-strong'] = t.borderStrong;
	vars['--obs-ink'] = 'var(--obs-text)';
	vars['--obs-ink-2'] = 'var(--obs-text2)';
	vars['--obs-ink-3'] = 'var(--obs-text3)';
	vars['--obs-accent-soft'] = hexToRgba(t.cyan, isLight ? 0.10 : 0.14);
	vars['--obs-ok'] = 'var(--obs-mint)';
	vars['--obs-warn'] = 'var(--obs-amber)';
	vars['--obs-bad'] = 'var(--obs-red)';
	vars['--sm-page-bg'] = 'var(--obs-bg0)';
	vars['--sm-surface'] = 'var(--obs-bg1)';
	vars['--sm-surface-raised'] = 'var(--obs-bg2)';
	vars['--sm-surface-muted'] = isLight ? 'var(--obs-bg2)' : 'var(--obs-bg0)';
	vars['--sm-surface-overlay'] = hexToRgba(t.bg1, isLight ? 0.97 : 0.96);
	vars['--sm-text-primary'] = 'var(--obs-text)';
	vars['--sm-text-secondary'] = 'var(--obs-text2)';
	vars['--sm-text-muted'] = 'var(--obs-text3)';
	vars['--sm-border-subtle'] = 'var(--obs-line)';
	vars['--sm-border-default'] = 'var(--obs-line2)';
	vars['--sm-border-strong'] = t.borderStrong;
	vars['--sm-accent'] = 'var(--obs-cyan)';
	vars['--sm-accent-hover'] = t.accentHover;
	vars['--sm-accent-subtle'] = hexToRgba(t.cyan, isLight ? 0.10 : 0.14);
	vars['--sm-btn-primary-fg'] = t.btnPrimaryFg;
	vars['--sm-focus-ring'] = hexToRgba(t.cyan, isLight ? 0.35 : 0.45);
	vars['--sm-success'] = 'var(--obs-mint)';
	vars['--sm-success-bg'] = hexToRgba(t.mint, isLight ? 0.11 : 0.13);
	vars['--sm-success-border'] = hexToRgba(t.mint, isLight ? 0.36 : 0.38);
	vars['--sm-warning'] = 'var(--obs-amber)';
	vars['--sm-warning-bg'] = hexToRgba(t.amber, isLight ? 0.11 : 0.13);
	vars['--sm-warning-border'] = hexToRgba(t.amber, isLight ? 0.36 : 0.38);
	vars['--sm-danger'] = 'var(--obs-red)';
	vars['--sm-danger-bg'] = hexToRgba(t.red, isLight ? 0.11 : 0.14);
	vars['--sm-danger-border'] = hexToRgba(t.red, isLight ? 0.36 : 0.40);
	vars['--sm-info'] = 'var(--obs-cyan)';
	vars['--sm-info-bg'] = hexToRgba(t.cyan, isLight ? 0.10 : 0.12);
	vars['--sm-info-border'] = hexToRgba(t.cyan, isLight ? 0.34 : 0.36);
	vars['--sm-unknown'] = 'var(--obs-text3)';
	vars['--sm-unknown-bg'] = hexToRgba(t.text3, isLight ? 0.12 : 0.16);
	vars['--sm-unknown-border'] = hexToRgba(t.text3, isLight ? 0.34 : 0.38);
	vars['--sm-violet'] = 'var(--obs-magenta)';
	vars['--sm-violet-bg'] = hexToRgba(t.magenta, isLight ? 0.10 : 0.13);
	vars['--sm-violet-border'] = hexToRgba(t.magenta, isLight ? 0.32 : 0.36);
	vars['--sm-chart-rx'] = 'var(--obs-cyan)';
	vars['--sm-chart-tx'] = t.chartTx || 'var(--obs-mint)';
	vars['--sm-chart-total'] = 'var(--obs-magenta)';
	vars['--sm-chart-cached'] = 'var(--obs-cyan)';
	vars['--sm-chart-resolved'] = 'var(--obs-mint)';
	vars['--sm-chart-blocked'] = 'var(--obs-red)';
	vars['--sm-chart-error'] = 'var(--obs-amber)';
	vars['--sm-chart-nodata'] = 'var(--obs-text3)';
	vars['--sm-chart-rtt'] = 'var(--obs-cyan)';
	return vars;
}

function buildThemeCss(id, isDefault, t) {
	var isLight = (t.mode === 'light');
	var sel = (isDefault ? ':root, :root[data-darkmode], ' : '') +
		':root[data-sm-theme="' + id + '"], ' +
		':root[data-darkmode][data-sm-theme="' + id + '"], ' +
		':root[data-sm-theme="' + id + '"] .sm-wrap, ' +
		':root[data-darkmode][data-sm-theme="' + id + '"] .sm-wrap, ' +
		'.sm-wrap[data-sm-theme="' + id + '"], ' +
		'.xui-modal-backdrop[data-sm-theme="' + id + '"], ' +
		'.xui-dropdown-portal[data-sm-theme="' + id + '"], ' +
		'.obs-toast-stack[data-sm-theme="' + id + '"]';
	var lines = [sel + ' {'];
	lines.push('  color-scheme: ' + (isLight ? 'light' : 'dark') + ';');
	lines.push('  scrollbar-color: var(--obs-scrollbar) transparent;');
	var vars = computeThemeTokenVars(t);
	Object.keys(vars).forEach(function(k) {
		lines.push('  ' + k + ': ' + vars[k] + ';');
	});
	lines.push('}');
	return lines.join('\n');
}

function injectStyles() {
	if (document.getElementById('sm-native-styles')) return;
	var themeBlocks = [
		buildThemeCss('calm-slate', true, {
			mode: 'dark', calm: true,
			bg0: '#13161b', bg1: '#1a1e25', bg2: '#222730', bg3: '#2a313c',
			line: '#2b323e', line2: '#3b4454', borderStrong: '#4f5b70', barBg: '#101318',
			text: '#e6eaf0', text2: '#a9b3c4', text3: '#8390a4',
			cyan: '#6da3d8', mint: '#63b38f', amber: '#d6a456', red: '#dc7378', magenta: '#a58cd4',
			accentHover: '#8bb8e3', btnPrimaryFg: '#0f1318',
			glow: 'transparent', kpiGlow: 'transparent', topoGlow: 'transparent', scanlineOpacity: '0',
			series: ['#6da3d8', '#63b38f', '#a58cd4', '#d6a456', '#5aa2a8', '#7c93d4', '#dc7378', '#8aa778']
		}),
		buildThemeCss('nord-mist', false, {
			mode: 'dark', calm: true,
			bg0: '#1e232c', bg1: '#252b36', bg2: '#2e3543', bg3: '#384152',
			line: '#343d4d', line2: '#455066', borderStrong: '#596782', barBg: '#191d25',
			text: '#e8edf4', text2: '#bcc6d6', text3: '#909db3',
			cyan: '#7fb2c6', mint: '#89b58c', amber: '#dcbc7a', red: '#dc8188', magenta: '#b092b8',
			accentHover: '#9bc6d6', btnPrimaryFg: '#161b23',
			glow: 'transparent', kpiGlow: 'transparent', topoGlow: 'transparent', scanlineOpacity: '0',
			series: ['#7fb2c6', '#89b58c', '#b092b8', '#dcbc7a', '#6ea4a8', '#829ac4', '#dc8188', '#a4b782']
		}),
		buildThemeCss('light', false, {
			mode: 'light', calm: true,
			bg0: '#f2f4f7', bg1: '#ffffff', bg2: '#f6f8fa', bg3: '#eaedf2',
			line: '#dfe4ec', line2: '#c9d2df', borderStrong: '#a6b4c8', barBg: '#e9edf3',
			text: '#1b2432', text2: '#475569', text3: '#64748b',
			barText: '#1b2432', barText2: '#475569', barMuted: '#64748b',
			cyan: '#2563a6', mint: '#1f7a56', amber: '#a16207', red: '#be3a3a', magenta: '#6d4ca5',
			accentHover: '#1d4f88', btnPrimaryFg: '#ffffff',
			glow: 'transparent', kpiGlow: 'transparent', topoGlow: 'transparent', scanlineOpacity: '0',
			series: ['#2563a6', '#1f7a56', '#6d4ca5', '#a16207', '#0e7490', '#4f46e5', '#be3a3a', '#3f7d4e']
		}),
		buildThemeCss('warm-paper', false, {
			mode: 'light', calm: true,
			bg0: '#f3efe7', bg1: '#fbf9f4', bg2: '#eee8dc', bg3: '#e3dbcc',
			line: '#dfd7c8', line2: '#c8beac', borderStrong: '#aea28c', barBg: '#eae3d6',
			text: '#2a2620', text2: '#524b41', text3: '#6b6154',
			barText: '#2a2620', barText2: '#524b41', barMuted: '#6b6154',
			cyan: '#2a6a82', mint: '#2d7053', amber: '#8f5c14', red: '#ae3f3b', magenta: '#734f96',
			accentHover: '#205366', btnPrimaryFg: '#ffffff',
			glow: 'transparent', kpiGlow: 'transparent', topoGlow: 'transparent', scanlineOpacity: '0',
			series: ['#2a6a82', '#2d7053', '#734f96', '#8f5c14', '#337a7a', '#4c5fa3', '#ae3f3b', '#5c7a3e']
		})
	];

	var css = [
		/* ---------- Local Fonts: Inter + IBM Plex Sans + IBM Plex Mono (Cyrillic, no CDN) ---------- */
		'@font-face {',
		'  font-family: "Inter"; font-style: normal; font-weight: 100 900; font-display: swap;',
		'  src: url("/luci-static/resources/observatory/fonts/InterVariable.woff2") format("woff2");',
		'}',
		'@font-face {',
		'  font-family: "IBM Plex Sans"; font-style: normal; font-weight: 400 700; font-display: swap;',
		'  src: url("/luci-static/resources/observatory/fonts/IBMPlexSans-Var-cyrillic.woff2") format("woff2");',
		'  unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116;',
		'}',
		'@font-face {',
		'  font-family: "IBM Plex Sans"; font-style: normal; font-weight: 400 700; font-display: swap;',
		'  src: url("/luci-static/resources/observatory/fonts/IBMPlexSans-Var-latin.woff2") format("woff2");',
		'  unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD;',
		'}',
		'@font-face {',
		'  font-family: "IBM Plex Mono"; font-style: normal; font-weight: 400; font-display: swap;',
		'  src: url("/luci-static/resources/observatory/fonts/IBMPlexMono-Regular-cyrillic.woff2") format("woff2");',
		'  unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116;',
		'}',
		'@font-face {',
		'  font-family: "IBM Plex Mono"; font-style: normal; font-weight: 400; font-display: swap;',
		'  src: url("/luci-static/resources/observatory/fonts/IBMPlexMono-Regular-latin.woff2") format("woff2");',
		'  unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD;',
		'}',
		'@font-face {',
		'  font-family: "IBM Plex Mono"; font-style: normal; font-weight: 500; font-display: swap;',
		'  src: url("/luci-static/resources/observatory/fonts/IBMPlexMono-Medium-cyrillic.woff2") format("woff2");',
		'  unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116;',
		'}',
		'@font-face {',
		'  font-family: "IBM Plex Mono"; font-style: normal; font-weight: 500; font-display: swap;',
		'  src: url("/luci-static/resources/observatory/fonts/IBMPlexMono-Medium-latin.woff2") format("woff2");',
		'  unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD;',
		'}',
		'@font-face {',
		'  font-family: "IBM Plex Mono"; font-style: normal; font-weight: 600; font-display: swap;',
		'  src: url("/luci-static/resources/observatory/fonts/IBMPlexMono-SemiBold-cyrillic.woff2") format("woff2");',
		'  unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116;',
		'}',
		'@font-face {',
		'  font-family: "IBM Plex Mono"; font-style: normal; font-weight: 600; font-display: swap;',
		'  src: url("/luci-static/resources/observatory/fonts/IBMPlexMono-SemiBold-latin.woff2") format("woff2");',
		'  unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD;',
		'}',
		'@font-face {',
		'  font-family: "IBM Plex Mono"; font-style: normal; font-weight: 700; font-display: swap;',
		'  src: url("/luci-static/resources/observatory/fonts/IBMPlexMono-Bold-cyrillic.woff2") format("woff2");',
		'  unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116;',
		'}',
		'@font-face {',
		'  font-family: "IBM Plex Mono"; font-style: normal; font-weight: 700; font-display: swap;',
		'  src: url("/luci-static/resources/observatory/fonts/IBMPlexMono-Bold-latin.woff2") format("woff2");',
		'  unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD;',
		'}',
		themeBlocks.join('\n'),

		/* ---------- Unified Typography, Font-Family & Density Scale Tokens ---------- */
		':root {',
		'  --obs-mono: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;',
		'  --obs-sans: "Inter", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;',
		'  --obs-r: 10px;',
		'  --obs-r-sm: 7px;',
		'  --sm-font-sans: var(--obs-sans);',
		'  --sm-font-mono: var(--obs-mono);',
		'  --sm-space-1: 4px;',
		'  --sm-space-2: 8px;',
		'  --sm-space-3: 12px;',
		'  --sm-space-4: 16px;',
		'  --sm-space-5: 24px;',
		'  --sm-space-6: 32px;',
		'  --sm-radius-panel: var(--obs-r);',
		'  --sm-radius-control: 6px;',
		'  --obs-font-scale: 1;',
		'  --obs-ctrl-font-mult: 1;',
		'  --obs-density-scale: 1;',
		'  --obs-ctrl-base-h: 34px;',
		'  --obs-ctrl-base-h-sm: 28px;',
		'  --obs-icon-btn-sz: 28px;',
		'  --obs-bar-h: 40px;',
		'  --obs-native-header-h: 40px;',
		'  --obs-pad-card-y: 12px;',
		'  --obs-pad-card-x: 14px;',
		'  --obs-pad-head-y: 10px;',
		'  --obs-pad-head-x: 14px;',
		'  --obs-pad-cell-y: 8px;',
		'  --obs-pad-cell-x: 12px;',
		'  --obs-gap: 12px;',
		'  --obs-gap-sm: 8px;',
		'}',
		':root[data-sm-font="inter"], .sm-wrap[data-sm-font="inter"], .xui-modal-backdrop[data-sm-font="inter"], .xui-dropdown-portal[data-sm-font="inter"], .obs-toast-stack[data-sm-font="inter"] {',
		'  --obs-sans: "Inter", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;',
		'  --obs-mono: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;',
		'}',
		':root[data-sm-font="plex"], .sm-wrap[data-sm-font="plex"], .xui-modal-backdrop[data-sm-font="plex"], .xui-dropdown-portal[data-sm-font="plex"], .obs-toast-stack[data-sm-font="plex"] {',
		'  --obs-sans: "IBM Plex Sans", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;',
		'  --obs-mono: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;',
		'}',
		':root[data-sm-font="system"], .sm-wrap[data-sm-font="system"], .xui-modal-backdrop[data-sm-font="system"], .xui-dropdown-portal[data-sm-font="system"], .obs-toast-stack[data-sm-font="system"] {',
		'  --obs-sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;',
		'  --obs-mono: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;',
		'}',
		':root[data-sm-font="mono"], .sm-wrap[data-sm-font="mono"], .xui-modal-backdrop[data-sm-font="mono"], .xui-dropdown-portal[data-sm-font="mono"], .obs-toast-stack[data-sm-font="mono"] {',
		'  --obs-sans: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;',
		'  --obs-mono: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;',
		'}',
		':root[data-sm-font-size="sm"], .sm-wrap[data-sm-font-size="sm"], .xui-modal-backdrop[data-sm-font-size="sm"], .xui-dropdown-portal[data-sm-font-size="sm"], .obs-toast-stack[data-sm-font-size="sm"] {',
		'  --obs-font-scale: 0.90; --obs-ctrl-font-mult: 0.95;',
		'}',
		':root[data-sm-font-size="md"], .sm-wrap[data-sm-font-size="md"], .xui-modal-backdrop[data-sm-font-size="md"], .xui-dropdown-portal[data-sm-font-size="md"], .obs-toast-stack[data-sm-font-size="md"] {',
		'  --obs-font-scale: 1; --obs-ctrl-font-mult: 1;',
		'}',
		':root[data-sm-font-size="lg"], .sm-wrap[data-sm-font-size="lg"], .xui-modal-backdrop[data-sm-font-size="lg"], .xui-dropdown-portal[data-sm-font-size="lg"], .obs-toast-stack[data-sm-font-size="lg"] {',
		'  --obs-font-scale: 1.12; --obs-ctrl-font-mult: 1.07;',
		'}',
		':root[data-sm-font-size="xl"], .sm-wrap[data-sm-font-size="xl"], .xui-modal-backdrop[data-sm-font-size="xl"], .xui-dropdown-portal[data-sm-font-size="xl"], .obs-toast-stack[data-sm-font-size="xl"] {',
		'  --obs-font-scale: 1.24; --obs-ctrl-font-mult: 1.14;',
		'}',
		':root[data-sm-density="compact"], .sm-wrap[data-sm-density="compact"], .xui-modal-backdrop[data-sm-density="compact"], .xui-dropdown-portal[data-sm-density="compact"], .obs-toast-stack[data-sm-density="compact"] {',
		'  --obs-density-scale: 0.94;',
		'  --obs-ctrl-base-h: 30px;',
		'  --obs-ctrl-base-h-sm: 25px;',
		'  --obs-icon-btn-sz: 26px;',
		'  --obs-pad-card-y: 9px;',
		'  --obs-pad-card-x: 11px;',
		'  --obs-pad-head-y: 7px;',
		'  --obs-pad-head-x: 11px;',
		'  --obs-pad-cell-y: 5px;',
		'  --obs-pad-cell-x: 9px;',
		'  --obs-gap: 8px;',
		'  --obs-gap-sm: 6px;',
		'}',
		':root[data-sm-density="dense"], .sm-wrap[data-sm-density="dense"], .xui-modal-backdrop[data-sm-density="dense"], .xui-dropdown-portal[data-sm-density="dense"], .obs-toast-stack[data-sm-density="dense"] {',
		'  --obs-density-scale: 0.88;',
		'  --obs-ctrl-base-h: 26px;',
		'  --obs-ctrl-base-h-sm: 22px;',
		'  --obs-icon-btn-sz: 24px;',
		'  --obs-pad-card-y: 7px;',
		'  --obs-pad-card-x: 9px;',
		'  --obs-pad-head-y: 5px;',
		'  --obs-pad-head-x: 9px;',
		'  --obs-pad-cell-y: 3px;',
		'  --obs-pad-cell-x: 7px;',
		'  --obs-gap: 6px;',
		'  --obs-gap-sm: 5px;',
		'}',
		':root, .sm-wrap, .xui-modal-backdrop, .xui-dropdown-portal, .obs-toast-stack {',
		'  --obs-fs-mult: calc(var(--obs-font-scale, 1) * var(--obs-density-scale, 1));',
		'  --obs-text-2xs: calc(10.5px * var(--obs-fs-mult));',
		'  --obs-text-xs: calc(11.5px * var(--obs-fs-mult));',
		'  --obs-text-sm: calc(12.5px * var(--obs-fs-mult));',
		'  --obs-text-md: calc(13.5px * var(--obs-fs-mult));',
		'  --obs-text-lg: calc(15px * var(--obs-fs-mult));',
		'  --obs-text-xl: calc(18px * var(--obs-fs-mult));',
		'  --obs-text-kpi: calc(22px * var(--obs-fs-mult));',
		'  --xui-text-xs: var(--obs-text-xs);',
		'  --xui-text-sm: var(--obs-text-sm);',
		'  --xui-text-md: var(--obs-text-md);',
		'  --xui-text-lg: var(--obs-text-lg);',
		'  --obs-ctrl-h: calc(var(--obs-ctrl-base-h, 34px) * var(--obs-ctrl-font-mult, 1));',
		'  --obs-ctrl-h-sm: calc(var(--obs-ctrl-base-h-sm, 28px) * var(--obs-ctrl-font-mult, 1));',
		'}',

		/* Universal restrained KPI cards across all 4 themes */
		'.sm-wrap .obs-kpi.cyan .v, .sm-wrap .obs-kpi.mint .v, .sm-wrap .obs-kpi.magenta .v { color: var(--obs-text); }',
		'.sm-wrap .obs-kpi.cyan { border-top: 2px solid var(--obs-cyan); }',
		'.sm-wrap .obs-kpi.mint { border-top: 2px solid var(--obs-mint); }',
		'.sm-wrap .obs-kpi.magenta { border-top: 2px solid var(--obs-magenta); }',
		'.sm-wrap .obs-kpi.amber, .sm-wrap .obs-kpi.warn { border-top: 2px solid var(--obs-amber); }',
		'.sm-wrap .obs-kpi.red, .sm-wrap .obs-kpi.crit { border-top: 2px solid var(--obs-red); }',

		/* ---------- Fullscreen Shell & Native OpenWrt Alert Styling ---------- */
		'html.obs-fs-active, body.obs-fs-active, html.obs-fullscreen, body.obs-fullscreen { overflow: hidden !important; }',
		'.sm-wrap.obs-fullscreen {',
		'  position: fixed; inset: 0; z-index: 900;',
		'  overflow-y: auto; overflow-x: hidden; scrollbar-gutter: stable;',
		'  background: var(--obs-bg0); color: var(--obs-text);',
		'  padding: 0; margin: 0; max-width: none; border: none; border-radius: 0;',
		'  font-family: var(--obs-sans); font-size: var(--obs-text-md); line-height: 1.5;',
		'  -webkit-font-smoothing: antialiased;',
		'}',
		'.sm-wrap.obs-fullscreen::before { display: none; }',
		'body.obs-has-native-header.obs-fs-active, body.obs-has-native-header.obs-fullscreen { background: var(--obs-bg0) !important; }',
		'body.obs-has-native-header.obs-fullscreen, body.obs-has-native-header.obs-fs-active { width: calc(100% - var(--obs-sb-w, 0px)) !important; box-sizing: border-box !important; }',
		'body.obs-has-native-header.obs-fullscreen > header, body.obs-has-native-header.obs-fullscreen .main > header,',
		'body.obs-has-native-header.obs-fs-active > header, body.obs-has-native-header.obs-fs-active .main > header {',
		'  visibility: hidden !important; pointer-events: none !important;',
		'}',
		'body.obs-has-native-header.obs-fullscreen #maincontent.container, body.obs-has-native-header.obs-fs-active #maincontent.container { max-width: none !important; width: auto !important; margin: 0 !important; padding: 0 !important; flex: 1 1 auto !important; }',
		'body.obs-has-native-header.obs-fullscreen > footer, body.obs-has-native-header.obs-fs-active > footer { display: none !important; }',
		'.sm-wrap:not(.obs-fullscreen) .obs-luci-bar { display: none !important; }',
		'#modal_overlay { z-index: 1200 !important; }',
		'html[data-sm-theme] .alert-message {',
		'  position: relative; z-index: 1200 !important;',
		'  background: var(--obs-bg1) !important; color: var(--obs-text) !important;',
		'  border: 1px solid var(--obs-line2) !important; border-left: 3px solid var(--obs-cyan) !important;',
		'  border-radius: var(--obs-r) !important; box-shadow: var(--obs-shadow-lg) !important;',
		'  font-family: var(--obs-sans) !important; font-size: var(--obs-text-sm) !important; line-height: 1.45 !important;',
		'  padding: 10px 14px !important; margin: 8px 12px !important;',
		'}',
		'html[data-sm-theme] .alert-message.warning { border-left-color: var(--obs-amber) !important; border-color: var(--sm-warning-border) !important; }',
		'html[data-sm-theme] .alert-message.danger, html[data-sm-theme] .alert-message.error { border-left-color: var(--obs-red) !important; border-color: var(--sm-danger-border) !important; }',
		'html[data-sm-theme] .alert-message.success { border-left-color: var(--obs-mint) !important; border-color: var(--sm-success-border) !important; }',
		'html[data-sm-theme] .alert-message h4 { margin: 0 0 4px !important; font-size: var(--obs-text-md) !important; font-weight: 600 !important; color: var(--obs-text) !important; }',
		'html[data-sm-theme] .alert-message p { margin: 0 !important; color: var(--obs-text2) !important; font-size: var(--obs-text-sm) !important; }',
		'html[data-sm-theme] .alert-message .btn, html[data-sm-theme] .alert-message button {',
		'  margin-top: 6px; padding: 4px 10px; border-radius: var(--obs-r-sm);',
		'  border: 1px solid var(--obs-line2); background: var(--obs-bg2); color: var(--obs-text);',
		'  font-family: var(--obs-sans); font-size: var(--obs-text-xs); font-weight: 500; cursor: pointer;',
		'}',

		/* Scoped Scrollbars & Selection */
		'.sm-wrap ::selection { background: var(--obs-selection-bg); }',
		'.sm-wrap::-webkit-scrollbar, .sm-wrap *::-webkit-scrollbar { width: 6px; height: 6px; }',
		'.sm-wrap::-webkit-scrollbar-track, .sm-wrap *::-webkit-scrollbar-track { background: transparent; }',
		'.sm-wrap::-webkit-scrollbar-thumb, .sm-wrap *::-webkit-scrollbar-thumb { background: var(--obs-scrollbar); border-radius: 3px; }',

		/* ---------- Observatory Utility Typography ---------- */
		'.sm-wrap .obs-mono, .sm-wrap .mono, .sm-wrap .obs-px-mono, .sm-wrap .xui-mono { font-family: var(--obs-mono); font-variant-numeric: tabular-nums; }',
		'.sm-wrap .label, .sm-wrap .obs-label { background: transparent !important; background-color: transparent !important; border: 0 !important; border-radius: 0 !important; padding: 0 !important; box-shadow: none !important; text-shadow: none !important; font-family: var(--obs-sans); font-size: var(--obs-text-xs); font-weight: 600; letter-spacing: 0.04em; text-transform: none; color: var(--obs-text3); }',
		'.sm-wrap label { background: transparent; box-shadow: none; text-shadow: none; }',
		'.sm-wrap .obs-rl { font-family: var(--obs-sans); color: var(--obs-text3); }',
		'.sm-wrap .obs-num { text-align: right; font-variant-numeric: tabular-nums; }',

		/* ---------- Observatory LuCI Top Bar (Themed Row 1 in Fullscreen) ---------- */
		'.sm-wrap .obs-luci-bar {',
		'  display: flex; align-items: center; flex-wrap: nowrap; min-height: 40px; height: 40px; width: 100%; margin: 0;',
		'  padding: 0 16px; gap: 10px;',
		'  background: var(--obs-bar-bg); color: var(--obs-bar-text);',
		'  border-bottom: 1px solid var(--obs-border, var(--obs-line));',
		'  box-shadow: none;',
		'  font-family: var(--obs-luci-native-font, "Helvetica Neue", Helvetica, Arial, sans-serif);',
		'  font-size: 13px; font-weight: 400; line-height: 18px;',
		'  position: sticky; top: 0; z-index: 120; overflow: visible;',
		'}',
		'.sm-wrap .obs-luci-bar .obs-shell-actions { font-family: var(--obs-sans); }',
		'.sm-wrap .obs-luci-clock {',
		'  font-family: var(--obs-mono); font-size: 11.5px; font-weight: 500; font-variant-numeric: tabular-nums;',
		'  color: var(--obs-bar-text2, var(--obs-text2));',
		'  padding: 2px 6px; border-radius: 5px;',
		'  background: color-mix(in srgb, var(--obs-bar-text, var(--obs-text)) 6%, transparent);',
		'  border: 1px solid var(--obs-border, var(--obs-line));',
		'  flex: 0 0 auto; white-space: nowrap;',
		'}',
		'.sm-wrap .obs-luci-dot {',
		'  width: 7px; height: 7px; border-radius: 50%; flex: 0 0 auto; display: inline-block;',
		'  background: var(--obs-ok, var(--obs-mint));',
		'  box-shadow: 0 0 0 2px color-mix(in srgb, var(--obs-ok, var(--obs-mint)) 24%, transparent);',
		'}',
		'.sm-wrap .obs-luci-bar .obs-luci-home {',
		'  display: inline-flex; align-items: center; gap: 7px; flex: 0 0 auto;',
		'  height: 40px; padding: 0 8px; margin: 0;',
		'  font-family: var(--obs-luci-native-font, "Helvetica Neue", Helvetica, Arial, sans-serif) !important;',
		'  color: var(--obs-bar-text); font-size: 13px; font-weight: 600; line-height: 1;',
		'  text-shadow: none; white-space: nowrap; text-decoration: none; border-radius: 4px;',
		'}',
		'.sm-wrap .obs-luci-bar .obs-luci-home:hover { background: var(--obs-row-hover); color: var(--obs-bar-text); text-decoration: none; }',
		'.sm-wrap .obs-luci-nav { display: flex; flex: 1 1 auto; align-items: stretch; min-width: 0; }',
		'.sm-wrap .obs-luci-menu { display: flex; flex-wrap: nowrap; align-items: stretch; gap: 2px; margin: 0; padding: 0; list-style: none; font-family: var(--obs-luci-native-font, "Helvetica Neue", Helvetica, Arial, sans-serif) !important; }',
		'.sm-wrap .obs-luci-menu > li { position: relative; display: flex; align-items: stretch; float: none; margin: 0; padding: 0; }',
		'.sm-wrap .obs-luci-menu > li > a { display: inline-flex; align-items: center; padding: 0 9px; height: 40px; line-height: 18px; font-family: var(--obs-luci-native-font, "Helvetica Neue", Helvetica, Arial, sans-serif) !important; font-size: 13px; font-weight: 400; color: var(--obs-bar-text2, var(--obs-text2)); text-shadow: none; white-space: nowrap; text-decoration: none; transition: color 0.12s ease, background-color 0.12s ease; }',
		'.sm-wrap .obs-luci-menu > li > a:hover, .sm-wrap .obs-luci-menu > li.obs-open > a { color: var(--obs-bar-text); background: var(--obs-row-hover); }',
		'.sm-wrap .obs-luci-menu > li.active > a, .sm-wrap .obs-luci-menu > li > a[aria-current="page"] { background: var(--obs-bar-accent-bg, var(--sm-accent-subtle)); color: var(--obs-bar-accent, var(--obs-cyan)); font-weight: 600; box-shadow: inset 0 -2px 0 var(--obs-bar-accent, var(--obs-cyan)); }',
		'.sm-wrap .obs-luci-menu .has-submenu > a::after { content: ""; width: 0; height: 0; display: inline-block; vertical-align: middle; margin-top: 2px; margin-left: 5px; border-left: 3.5px solid transparent; border-right: 3.5px solid transparent; border-top: 4px solid currentColor; opacity: 0.6; text-indent: 0; }',
		'.sm-wrap .obs-luci-menu .dropdown-menu {',
		'  display: none; position: absolute; top: 40px; left: 0; z-index: 300; float: none; min-width: max-content; max-width: min(340px, calc(100vw - 24px));',
		'  margin: 0; padding: 6px 0; list-style: none; background: var(--obs-bg1); border: 1px solid var(--obs-line2); border-top: 0;',
		'  border-radius: 0 0 8px 8px; box-shadow: var(--obs-shadow-lg);',
		'  font-family: var(--obs-luci-native-font, "Helvetica Neue", Helvetica, Arial, sans-serif) !important;',
		'}',
		'.sm-wrap .obs-luci-menu .has-submenu:hover > .dropdown-menu, .sm-wrap .obs-luci-menu .has-submenu:focus-within > .dropdown-menu, .sm-wrap .obs-luci-menu .has-submenu.obs-open > .dropdown-menu { display: block; }',
		'.sm-wrap .obs-luci-menu > li:nth-last-child(-n+2) .dropdown-menu { left: auto; right: 0; }',
		'.sm-wrap .obs-luci-menu .dropdown-menu li { display: block; float: none; position: relative; margin: 0; padding: 0; }',
		'.sm-wrap .obs-luci-menu .dropdown-menu a { display: block; padding: 5px 14px; font-family: var(--obs-luci-native-font, "Helvetica Neue", Helvetica, Arial, sans-serif) !important; font-size: 13px; color: var(--obs-text2); line-height: 18px; text-shadow: none; background: transparent; white-space: nowrap; text-decoration: none; }',
		'.sm-wrap .obs-luci-menu .dropdown-menu a:hover, .sm-wrap .obs-luci-menu .dropdown-menu .active > a { background: var(--obs-row-hover); color: var(--obs-cyan); box-shadow: none; }',
		'.sm-wrap .obs-luci-right { margin-left: auto; margin-right: 0; display: flex; flex: 0 0 auto; align-self: center; align-items: center; gap: 6px; white-space: nowrap; overflow: visible; color: var(--obs-bar-text); }',
		'.sm-wrap .obs-luci-bar a { color: var(--obs-bar-text2); text-decoration: none; }',
		'.sm-wrap .obs-luci-bar a:hover { color: var(--obs-bar-text); text-decoration: none; }',
		'.sm-wrap #obs-luci-clock { font-family: var(--obs-mono); font-variant-numeric: tabular-nums; }',
		'.sm-wrap .obs-luci-bar.obs-native-aligned { position: sticky; top: 0; justify-content: space-between; }',
		'.sm-wrap .obs-luci-bar.obs-native-aligned .obs-luci-home { position: absolute; top: 0; bottom: 0; height: 100%; padding: 0; gap: 0; margin: 0; z-index: 2; }',
		'.sm-wrap .obs-luci-bar.obs-native-aligned .obs-luci-home .obs-luci-dot { position: absolute; left: -14px; top: 50%; transform: translateY(-50%); margin: 0; }',
		'.sm-wrap .obs-luci-bar.obs-native-aligned .obs-luci-home.obs-home-compact { padding: 0 6px; gap: 6px; font-size: 13px; font-weight: 600; }',
		'.sm-wrap .obs-luci-bar.obs-native-aligned .obs-luci-home.obs-home-compact .obs-luci-dot { position: static; transform: none; }',
		'.sm-wrap .obs-luci-bar.obs-native-aligned .obs-luci-home.obs-home-dot-only { padding: 0 4px; gap: 0; }',
		'.sm-wrap .obs-luci-bar.obs-native-aligned .obs-luci-home.obs-home-dot-only .obs-luci-host,',
		'.sm-wrap .obs-luci-bar.obs-native-aligned .obs-luci-home.obs-home-dot-only > span:not(.obs-luci-dot) { display: none; }',
		'.sm-wrap .obs-luci-bar.obs-native-aligned .obs-luci-home.obs-home-dot-only .obs-luci-dot { position: static; transform: none; }',
		'.sm-wrap .obs-luci-bar.obs-native-aligned .obs-luci-nav { position: absolute; top: 0; bottom: 0; flex: none; z-index: 2; }',
		'.sm-wrap .obs-luci-bar.obs-native-aligned .obs-luci-menu { gap: 0; height: 100%; }',
		'.sm-wrap .obs-luci-bar.obs-native-aligned .obs-luci-menu > li { height: 100%; }',
		'.sm-wrap .obs-luci-bar.obs-native-aligned .obs-luci-menu > li > a { height: 100%; box-sizing: border-box; }',
		'.sm-wrap .obs-luci-bar.obs-compact-actions .obs-shell-actions .obs-chip-secondary .obs-act-lbl { display: none; }',
		'.sm-wrap .obs-luci-bar.obs-compact-actions .obs-shell-actions button.obs-chip { padding: 4px 8px; }',

		/* ---------- Observatory App Header Actions & Theme Switcher Popover ---------- */
		'.sm-wrap .obs-luci-bar .obs-shell-actions button.obs-chip:not([aria-pressed="true"]) { background: color-mix(in srgb, var(--obs-bar-text, var(--obs-text)) 9%, var(--obs-bar-bg, var(--obs-bg2))); border-color: color-mix(in srgb, var(--obs-bar-text, var(--obs-text)) 18%, transparent); color: var(--obs-bar-text2, var(--obs-text2)); }',
		'.sm-wrap .obs-luci-bar .obs-shell-actions button.obs-chip:not([aria-pressed="true"]):hover { border-color: var(--obs-cyan); color: var(--obs-bar-text, var(--obs-text)); }',
		'.sm-wrap .obs-shell-actions button.obs-chip { background: var(--obs-bg2); border: 1px solid var(--obs-line2); padding: 4px 10px; font-size: var(--obs-text-sm); color: var(--obs-text2); box-shadow: none; }',
		'.sm-wrap .obs-shell-actions button.obs-chip:hover { border-color: var(--obs-cyan); color: var(--obs-text); }',
		'.sm-wrap .obs-shell-actions button.obs-chip[aria-pressed="true"] { background: var(--sm-accent-subtle); border-color: var(--obs-cyan); color: var(--obs-cyan); }',
		':root[data-sm-mode="light"] .sm-wrap .obs-shell-actions button.obs-chip[aria-pressed="true"], .sm-wrap[data-sm-mode="light"] .obs-shell-actions button.obs-chip[aria-pressed="true"] { background: var(--obs-cyan); border-color: var(--obs-cyan); color: var(--sm-btn-primary-fg); }',
		'.sm-wrap .obs-theme-picker { position: relative; display: inline-flex; align-items: center; }',
		'.sm-wrap .obs-theme-trigger { display: inline-flex; align-items: center; gap: 6px; }',
		'.sm-wrap .obs-theme-dot { width: 9px; height: 9px; border-radius: 50%; flex: none; border: 1px solid var(--obs-line2); }',
		'.sm-wrap .obs-theme-trigger-lbl { max-width: 112px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
		'.sm-wrap .obs-theme-pop {',
		'  position: absolute; right: 0; top: calc(100% + 6px); z-index: 260;',
		'  width: 248px; max-height: min(74vh, 420px); overflow-y: auto;',
		'  background: var(--obs-bg1); color: var(--obs-text);',
		'  border: 1px solid var(--obs-line2); border-radius: var(--obs-r);',
		'  box-shadow: var(--obs-shadow-lg); padding: 8px; text-align: left;',
		'}',
		'.sm-wrap .obs-theme-pop[hidden] { display: none !important; }',
		'.sm-wrap .obs-theme-pop-group { display: flex; flex-direction: column; gap: 2px; }',
		'.sm-wrap .obs-theme-pop-group + .obs-theme-pop-group { margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--obs-line); }',
		'.sm-wrap .obs-theme-pop-label {',
		'  display: flex; align-items: center; justify-content: space-between; gap: 6px;',
		'  padding: 2px 6px 4px; font-family: var(--obs-sans); font-size: var(--obs-text-2xs); font-weight: 700;',
		'  letter-spacing: 0.04em; color: var(--obs-text3);',
		'}',
		'.sm-wrap .obs-shell-actions button.obs-theme-pop-item, .sm-wrap .obs-theme-pop-item {',
		'  appearance: none; -webkit-appearance: none; background-image: none; box-shadow: none;',
		'  display: flex; align-items: center; gap: 8px; width: 100%; text-align: left;',
		'  padding: 6px 8px; min-height: 30px; border-radius: 6px; border: 1px solid transparent;',
		'  background: transparent; color: var(--obs-text2); font-family: var(--obs-sans); font-size: var(--obs-text-sm); font-weight: 500;',
		'  cursor: pointer; transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;',
		'}',
		'.sm-wrap .obs-shell-actions button.obs-theme-pop-item:hover, .sm-wrap .obs-theme-pop-item:hover { background: var(--obs-row-hover); color: var(--obs-text); border-color: var(--obs-line); }',
		'.sm-wrap .obs-shell-actions button.obs-theme-pop-item[aria-checked="true"], .sm-wrap .obs-theme-pop-item[aria-checked="true"] {',
		'  background: var(--sm-accent-subtle); border-color: var(--sm-info-border); color: var(--obs-cyan); font-weight: 600;',
		'}',
		'.sm-wrap .obs-theme-pop-swatches { display: inline-flex; width: 32px; height: 12px; border-radius: 3px; overflow: hidden; border: 1px solid var(--obs-line2); flex: none; }',
		'.sm-wrap .obs-theme-pop-swatches i { flex: 1; display: block; height: 100%; }',
		'.sm-wrap .obs-theme-pop-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
		'.sm-wrap .obs-theme-pop-check { flex: none; opacity: 0; color: var(--obs-cyan); display: inline-flex; align-items: center; }',
		'.sm-wrap .obs-theme-pop-item[aria-checked="true"] .obs-theme-pop-check { opacity: 1; }',

		/* ---------- Observatory App Header ---------- */
		'.sm-wrap .obs-app-header {',
		'  display: flex; align-items: center; gap: 12px 18px; padding: 10px 20px 8px; margin: 0 !important; flex-wrap: wrap; overflow: visible;',
		'  border: 0 !important; box-shadow: none !important; position: relative !important; top: auto !important; z-index: 115; min-height: 0 !important;',
		'  background: radial-gradient(1200px 300px at 20% -50%, var(--obs-glow), transparent 60%), var(--obs-bg1);',
		'}',
		'.sm-wrap .obs-brand { display: flex; align-items: center; gap: 14px; flex: 0 0 auto; }',
		'.sm-wrap .obs-brand-mark { width: 42px; height: 42px; flex: none; }',
		'.sm-wrap .obs-brand-mark .obs-star-main { transform-origin: center; animation: obs-star-pulse 3.6s ease-in-out infinite; }',
		'@keyframes obs-star-pulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.78; transform: scale(0.95); } }',
		'@keyframes obs-spin { to { transform: rotate(360deg); } }',
		'.sm-wrap .obs-brand h1 { font-family: var(--obs-sans); font-size: var(--obs-text-xl); font-weight: 700; letter-spacing: 0.03em; text-transform: none; margin: 0; line-height: 1.25; color: var(--obs-text); }',
		'.sm-wrap .obs-brand h1 em { font-style: normal; color: var(--obs-cyan); }',
		'.sm-wrap .obs-brand-clock { font-family: var(--obs-mono); font-size: var(--obs-text-xl); font-weight: 700; font-variant-numeric: tabular-nums; letter-spacing: 0.04em; line-height: 1.2; color: var(--obs-text); margin: 0; }',
		'.sm-wrap .obs-brand .sub { font-family: var(--obs-sans); font-size: var(--obs-text-sm); color: var(--obs-text3); letter-spacing: 0.02em; margin-top: 2px; }',
		'.sm-wrap .obs-brand .obs-brand-date { font-family: var(--obs-sans); font-size: var(--obs-text-xs); color: var(--obs-text3); letter-spacing: 0.02em; line-height: 1.3; margin-top: 2px; white-space: nowrap; }',
		'.sm-wrap .obs-live-badge {',
		'  display: inline-flex; align-items: center; gap: 7px; margin-left: 6px; padding: 4px 10px;',
		'  border: 1px solid var(--sm-success-border); border-radius: 999px; vertical-align: middle;',
		'  font-family: var(--obs-sans); font-size: var(--obs-text-xs); font-weight: 600; letter-spacing: 0.04em; color: var(--obs-mint);',
		'}',
		'.sm-wrap .obs-live-badge i { width: 6px; height: 6px; border-radius: 50%; background: var(--obs-mint); animation: obs-pulse 1.5s ease-in-out infinite; }',
		'.sm-wrap .obs-live-badge.paused { border-color: var(--sm-warning-border); color: var(--obs-amber); }',
		'.sm-wrap .obs-live-badge.paused i { background: var(--obs-amber); animation: none; }',
		'.sm-wrap .obs-live-badge.err { border-color: var(--sm-danger-border); color: var(--obs-red); }',
		'.sm-wrap .obs-live-badge.err i { background: var(--obs-red); animation: none; }',
		'@keyframes obs-pulse { 0%, 100% { opacity: 1; box-shadow: 0 0 0 0 var(--obs-pulse-ring); } 50% { opacity: 0.55; box-shadow: 0 0 0 5px transparent; } }',
		'.sm-wrap .obs-header-stats { margin-left: auto; display: flex; gap: 26px; flex-wrap: wrap; }',
		'.sm-wrap .obs-hstat { display: flex; flex-direction: column; gap: 2px; }',
		'.sm-wrap .obs-hstat .label, .sm-wrap .obs-hstat .obs-label { font-family: var(--obs-sans); font-size: var(--obs-text-xs); font-weight: 600; letter-spacing: 0.04em; text-transform: none; color: var(--obs-text3); }',
		'.sm-wrap .obs-hstat .v { font-family: var(--obs-sans); font-size: var(--obs-text-lg); font-weight: 600; font-variant-numeric: tabular-nums; color: var(--obs-text); }',
		'.sm-wrap .obs-hstat .v.up { color: var(--obs-mint); }',
		'.sm-wrap .obs-hstat .v.warn { color: var(--obs-amber); }',
		'.sm-wrap .obs-hstat .v.crit { color: var(--obs-red); }',

		/* ---------- Observatory Tabs & Time Range Chips ---------- */
		'.sm-wrap .obs-tabs {',
		'  display: flex; align-items: center; gap: 2px; padding: 0 12px; margin: 0 !important; background: var(--obs-bg1);',
		'  border-top: 0 !important; border-bottom: 1px solid var(--obs-line); box-shadow: none !important;',
		'  overflow-x: auto; position: sticky; top: var(--obs-native-header-h, var(--obs-bar-h, 40px)); z-index: 110;',
		'}',
		'.sm-wrap .obs-tab {',
		'  appearance: none; background: none; background-image: none; border: none; border-bottom: 2px solid transparent; box-shadow: none;',
		'  padding: 8px 14px 7px; margin: 0; font-family: var(--obs-sans); font-size: var(--obs-text-sm); font-weight: 600;',
		'  letter-spacing: 0.03em; text-transform: none; color: var(--obs-text3);',
		'  transition: color 0.15s ease, border-color 0.15s ease; white-space: nowrap; cursor: pointer;',
		'}',
		'.sm-wrap .obs-tab:hover { color: var(--obs-text); }',
		'.sm-wrap .obs-tab[aria-selected="true"], .sm-wrap .obs-tab.active { color: var(--obs-cyan); border-bottom-color: var(--obs-cyan); }',
		'.sm-wrap .obs-tab .n { color: var(--obs-text3); margin-left: 6px; font-variant-numeric: tabular-nums; }',
		'.sm-wrap .obs-tab[aria-selected="true"] .n, .sm-wrap .obs-tab.active .n { color: var(--obs-cyan); }',
		'.sm-wrap .obs-tab:focus-visible { outline: 2px solid var(--obs-cyan); outline-offset: -2px; }',
		'.sm-wrap .obs-range-chips { margin-left: auto; display: flex; gap: 6px; align-items: center; padding: 5px 4px; flex: none; }',
		'.sm-wrap .obs-range-chips .obs-chip { padding: 3px 11px; font-size: var(--obs-text-xs); }',

		/* ---------- Observatory Event Ticker ---------- */
		'.sm-wrap .obs-ticker {',
		'  overflow: hidden; border-bottom: 1px solid var(--obs-line); background: var(--obs-bg0);',
		'  font-family: var(--obs-sans); font-size: var(--obs-text-sm); color: var(--obs-text2);',
		'}',
		'.sm-wrap .obs-ticker-track {',
		'  display: inline-flex; gap: 48px; padding: 7px 0; white-space: nowrap;',
		'  animation: obs-tick 48s linear infinite; will-change: transform;',
		'}',
		'.sm-wrap .obs-ticker:hover .obs-ticker-track { animation-play-state: paused; }',
		'@keyframes obs-tick { to { transform: translateX(-50%); } }',
		'.sm-wrap .obs-tk { display: inline-flex; gap: 8px; align-items: center; }',
		'.sm-wrap .obs-tk b { font-weight: 600; }',
		'.sm-wrap .obs-tk.crit b { color: var(--obs-red); }',
		'.sm-wrap .obs-tk.warn b { color: var(--obs-amber); }',
		'.sm-wrap .obs-tk.info b { color: var(--obs-cyan); }',
		'.sm-wrap .obs-tk.ok b { color: var(--obs-mint); }',
		'.sm-wrap .obs-tk time { color: var(--obs-text3); }',

		/* ---------- Observatory Main Layout & Panels ---------- */
		'.sm-wrap .obs-main { padding: var(--obs-pad-card-y) var(--obs-pad-card-x) 20px; max-width: 1560px; margin: 0 auto; }',
		'.sm-wrap .obs-view { display: none; animation: obs-vin 0.22s ease-out; }',
		'.sm-wrap .obs-view.active { display: block; }',
		'@keyframes obs-vin { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }',
		'.sm-wrap .obs-panel { background: var(--obs-bg1); border: 1px solid var(--obs-line); border-radius: var(--obs-r); box-shadow: none; }',
		'.sm-wrap .obs-panel-head {',
		'  display: flex; align-items: center; gap: 8px 10px; padding: var(--obs-pad-head-y) var(--obs-pad-head-x);',
		'  border-bottom: 1px solid var(--obs-line); flex-wrap: wrap;',
		'}',
		'.sm-wrap .obs-panel-head .label, .sm-wrap .obs-panel-head .obs-label { font-family: var(--obs-sans); font-size: var(--obs-text-sm); font-weight: 600; letter-spacing: 0.03em; text-transform: none; color: var(--obs-text2); }',
		'.sm-wrap .obs-panel-head .right { margin-left: auto; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }',
		'.sm-wrap .obs-panel-body { padding: var(--obs-pad-card-y) var(--obs-pad-card-x); }',

		/* ---------- Observatory Global Context Search Bar ---------- */
		'.sm-wrap .obs-ctx-bar {',
		'  display: flex; flex-wrap: wrap; align-items: center; gap: var(--obs-gap-sm);',
		'  padding: 6px 10px; margin-bottom: var(--obs-gap);',
		'  border: 1px solid var(--obs-line); border-radius: var(--obs-r); background: var(--obs-bg1);',
		'}',
		'.sm-wrap .obs-ctx-bar .obs-ctx-search, .sm-wrap .obs-ctx-search { flex: 1 1 230px; min-width: 190px; }',
		'.sm-wrap .obs-ctx-bar .obs-ctx-pills, .sm-wrap .obs-ctx-pills { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }',

		/* ---------- Observatory KPIs, Overview Grid & Chart Hover Tip ---------- */
		'.sm-wrap .obs-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: var(--obs-gap-sm); margin-bottom: var(--obs-gap); }',
		'.sm-wrap .obs-kpi { background: var(--obs-bg1); border: 1px solid var(--obs-line); border-radius: var(--obs-r); padding: var(--obs-pad-head-y) var(--obs-pad-head-x); position: relative; overflow: hidden; }',
		'.sm-wrap .obs-kpi::after { content: ""; position: absolute; inset: 0; background: radial-gradient(220px 90px at 90% -30%, var(--obs-kpi-glow, transparent), transparent 70%); pointer-events: none; }',
		'.sm-wrap .obs-kpi .label, .sm-wrap .obs-kpi .obs-label { display: block; margin-bottom: 5px; font-family: var(--obs-sans); font-size: var(--obs-text-xs); font-weight: 600; letter-spacing: 0.04em; text-transform: none; color: var(--obs-text3); }',
		'.sm-wrap .obs-kpi .v { font-family: var(--obs-sans); font-size: var(--obs-text-kpi); font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1.15; color: var(--obs-text); }',
		'.sm-wrap .obs-kpi .d { font-family: var(--obs-sans); font-size: var(--obs-text-xs); color: var(--obs-text3); margin-top: 4px; }',
		'.sm-wrap .obs-kpi .d b.up { color: var(--obs-mint); font-weight: 600; }',
		'.sm-wrap .obs-kpi .d b.dn { color: var(--obs-red); font-weight: 600; }',
		'.sm-wrap .obs-kpi.amber .v, .sm-wrap .obs-kpi.warn .v { color: var(--obs-amber); }',
		'.sm-wrap .obs-kpi.red .v, .sm-wrap .obs-kpi.crit .v { color: var(--obs-red); }',
		'.sm-wrap .obs-kpi.cyan .v { color: var(--obs-cyan); }',
		'.sm-wrap .obs-kpi.mint .v { color: var(--obs-mint); }',
		'.sm-wrap .obs-kpi.magenta .v { color: var(--obs-magenta); }',
		'.sm-wrap .obs-grid-overview { display: grid; grid-template-columns: minmax(0, 1.7fr) minmax(0, 1fr); gap: var(--obs-gap); }',
		'.sm-wrap .obs-grid-overview > * { min-width: 0; }',
		'.sm-wrap .obs-col-stack { display: flex; flex-direction: column; gap: var(--obs-gap); min-width: 0; }',
		'.sm-wrap .obs-chart-wrap { position: relative; }',
		'.sm-wrap .obs-legend { display: flex; gap: 16px; font-family: var(--obs-sans); font-size: var(--obs-text-sm); color: var(--obs-text2); flex-wrap: wrap; }',
		'.sm-wrap .obs-legend i { display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-right: 6px; vertical-align: -1px; }',
		'.sm-wrap .obs-chart-tip {',
		'  position: absolute; pointer-events: none; z-index: 16; min-width: 170px;',
		'  background: var(--obs-bg2); border: 1px solid var(--obs-line2); border-radius: 6px;',
		'  padding: 8px 10px; font-family: var(--obs-sans); font-size: var(--obs-text-sm); line-height: 1.7; color: var(--obs-text);',
		'  box-shadow: var(--obs-shadow); white-space: nowrap;',
		'}',
		'.sm-wrap .obs-chart-tip[hidden] { display: none; }',
		'.sm-wrap .obs-chart-tip .tt { color: var(--obs-text3); font-size: var(--obs-text-xs); letter-spacing: 0.03em; }',
		'.sm-wrap .obs-chart-tip .rx { color: var(--obs-cyan); }',
		'.sm-wrap .obs-chart-tip .tx { color: var(--obs-mint); }',

		/* ---------- Observatory Alerts ---------- */
		'.sm-wrap .obs-alert { display: flex; gap: 11px; padding: var(--obs-pad-head-y) var(--obs-pad-head-x); border-left: 3px solid var(--obs-line2); border-bottom: 1px solid var(--obs-line); font-size: var(--obs-text-sm); align-items: baseline; color: var(--obs-text); }',
		'.sm-wrap .obs-alert:last-child { border-bottom: none; }',
		'.sm-wrap .obs-alert time { font-family: var(--obs-mono); font-size: var(--obs-text-xs); color: var(--obs-text3); flex: none; }',
		'.sm-wrap .obs-alert .sev { font-family: var(--obs-sans); font-size: var(--obs-text-2xs); font-weight: 700; letter-spacing: 0.04em; padding: 2px 6px; border-radius: 3px; flex: none; text-transform: none; }',
		'.sm-wrap .obs-alert.crit { border-left-color: var(--obs-red); }',
		'.sm-wrap .obs-alert.crit .sev { background: var(--sm-danger-bg); color: var(--obs-red); }',
		'.sm-wrap .obs-alert.warn { border-left-color: var(--obs-amber); }',
		'.sm-wrap .obs-alert.warn .sev { background: var(--sm-warning-bg); color: var(--obs-amber); }',
		'.sm-wrap .obs-alert.info { border-left-color: var(--obs-cyan); }',
		'.sm-wrap .obs-alert.info .sev { background: var(--sm-info-bg); color: var(--obs-cyan); }',
		'.sm-wrap .obs-alert.ok { border-left-color: var(--obs-mint); }',
		'.sm-wrap .obs-alert.ok .sev { background: var(--sm-success-bg); color: var(--obs-mint); }',
		'.sm-wrap .obs-alerts-scroll { max-height: 252px; overflow-y: auto; }',

		/* ---------- Observatory Tables & Bar Rows ---------- */
		'.sm-wrap table.obs-tbl, .sm-wrap .obs-tbl { width: 100%; border-collapse: collapse; font-family: var(--obs-sans); font-size: var(--obs-text-sm); background: transparent; border: none; box-shadow: none; }',
		'.sm-wrap table.obs-tbl th, .sm-wrap .obs-tbl th {',
		'  text-align: left; font-size: var(--obs-text-xs); font-weight: 700; letter-spacing: 0.03em; text-transform: none;',
		'  color: var(--obs-text3); padding: var(--obs-pad-cell-y) var(--obs-pad-cell-x); border-bottom: 1px solid var(--obs-line2); white-space: nowrap; background: transparent;',
		'}',
		'.sm-wrap table.obs-tbl td, .sm-wrap .obs-tbl td { padding: var(--obs-pad-cell-y) var(--obs-pad-cell-x); border-bottom: 1px solid var(--obs-line); color: var(--obs-text2); font-variant-numeric: tabular-nums; background: transparent; }',
		'.sm-wrap table.obs-tbl tr:last-child td, .sm-wrap .obs-tbl tr:last-child td { border-bottom: none; }',
		'.sm-wrap table.obs-tbl tbody tr, .sm-wrap .obs-tbl tbody tr { transition: background 0.12s ease; }',
		'.sm-wrap table.obs-tbl tbody tr:hover, .sm-wrap .obs-tbl tbody tr:hover { background: var(--obs-row-hover); }',
		'.sm-wrap table.obs-tbl td.h, .sm-wrap .obs-tbl td.h { color: var(--obs-text); font-weight: 500; }',
		'.sm-wrap table.obs-tbl .num, .sm-wrap .obs-tbl .num, .sm-wrap table.obs-tbl th.num, .sm-wrap .obs-tbl th.num, .sm-wrap table.obs-tbl .obs-num, .sm-wrap .obs-tbl .obs-num { text-align: right; white-space: nowrap; }',
		'.sm-wrap .obs-bar-row { display: flex; align-items: center; gap: 10px; padding: 6px 0; font-family: var(--obs-sans); font-size: var(--obs-text-sm); }',
		'.sm-wrap .obs-bar-row .bl { flex: 0 0 92px; color: var(--obs-text2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
		'.sm-wrap .obs-bar-row .bt { flex: 1; height: 7px; background: var(--obs-bg2); border-radius: 3px; overflow: hidden; }',
		'.sm-wrap .obs-bar-row .bf { display: block; height: 100%; border-radius: 3px; transition: width 0.5s ease; }',
		'.sm-wrap .obs-bar-row .bv { flex: 0 0 62px; text-align: right; color: var(--obs-text3); font-variant-numeric: tabular-nums; }',

		/* ---------- Observatory Chips, Inputs, Buttons & Pills ---------- */
		'.sm-wrap .obs-chip, .sm-wrap button.obs-chip {',
		'  appearance: none; background: var(--obs-bg2); background-image: none; border: 1px solid var(--obs-line2); border-radius: 999px; box-shadow: none;',
		'  padding: 4px 12px; margin: 0; font-family: var(--obs-sans); font-size: var(--obs-text-sm); font-weight: 600; letter-spacing: 0.02em; line-height: 1.35;',
		'  color: var(--obs-text2); transition: all 0.15s ease; cursor: pointer; display: inline-flex; align-items: center; gap: 5px; white-space: nowrap;',
		'}',
		'.sm-wrap .obs-chip:hover, .sm-wrap button.obs-chip:hover { border-color: var(--obs-cyan); color: var(--obs-text); background: var(--obs-bg2); }',
		'.sm-wrap .obs-chip[aria-pressed="true"], .sm-wrap .obs-chip.active, .sm-wrap .obs-chip.is-active { background: var(--sm-accent-subtle); border-color: var(--obs-cyan); color: var(--obs-cyan); }',
		'.sm-wrap .obs-chip[aria-pressed="true"].danger, .sm-wrap .obs-chip.active.danger, .sm-wrap .obs-chip.danger:hover { background: var(--sm-danger-bg); border-color: var(--obs-red); color: var(--obs-red); }',
		'.sm-wrap .obs-chip:focus-visible { outline: 2px solid var(--obs-cyan); outline-offset: 2px; }',
		'.sm-wrap .obs-inp, .sm-wrap .obs-px-input, .sm-wrap .obs-px-select, .sm-wrap .obs-px-textarea,',
		'.sm-wrap .obs-px-editor input:not([type="checkbox"]):not([type="radio"]):not([type="file"]), .sm-wrap .obs-px-editor select, .sm-wrap .obs-px-editor textarea,',
		'.sm-wrap .obs-px-toolbar input:not([type="checkbox"]):not([type="radio"]):not([type="file"]), .sm-wrap .obs-px-toolbar select, .sm-wrap .obs-px-toolbar textarea,',
		'.sm-wrap .obs-set-row input:not([type="checkbox"]):not([type="radio"]):not([type="file"]), .sm-wrap .obs-set-row select, .sm-wrap .obs-set-row textarea {',
		'  appearance: none; -webkit-appearance: none; background: var(--obs-bg0); background: color-mix(in srgb, var(--obs-bg0) 88%, var(--obs-bg1));',
		'  border: 1px solid var(--obs-line2); border-radius: var(--obs-r-sm); box-shadow: inset 0 1px 2px var(--obs-backdrop); color: var(--obs-text);',
		'  font-family: var(--obs-sans); font-size: var(--obs-text-sm); font-weight: 400; height: var(--obs-ctrl-h); min-height: var(--obs-ctrl-h); padding: 0 10px; margin: 0; outline: none; line-height: 1.35; max-width: 100%;',
		'  transition: border-color 150ms ease, box-shadow 150ms ease, background-color 150ms ease;',
		'}',
		'.sm-wrap textarea.obs-inp, .sm-wrap .obs-px-textarea, .sm-wrap .obs-px-editor textarea, .sm-wrap .obs-set-row textarea { height: auto; min-height: 82px; padding: 8px 10px; resize: vertical; line-height: 1.5; }',
		'.sm-wrap select.obs-inp, .sm-wrap .obs-px-select, .sm-wrap .obs-px-editor select, .sm-wrap .obs-px-toolbar select, .sm-wrap .obs-set-row select {',
		'  appearance: none; -webkit-appearance: none; -moz-appearance: none;',
		'  padding-right: 32px; background-image: var(--obs-select-arrow); background-repeat: no-repeat; background-position: right 10px center; background-size: 13px 13px; cursor: pointer;',
		'}',
		'.sm-wrap select.obs-inp::-ms-expand, .sm-wrap .obs-px-select::-ms-expand, .sm-wrap .obs-px-editor select::-ms-expand, .sm-wrap .obs-px-toolbar select::-ms-expand, .sm-wrap .obs-set-row select::-ms-expand { display: none; }',
		'.sm-wrap .obs-inp:hover:not(:disabled), .sm-wrap .obs-px-input:hover:not(:disabled), .sm-wrap .obs-px-select:hover:not(:disabled), .sm-wrap .obs-px-textarea:hover:not(:disabled),',
		'.sm-wrap .obs-px-editor input:hover:not(:disabled), .sm-wrap .obs-px-editor select:hover:not(:disabled), .sm-wrap .obs-px-editor textarea:hover:not(:disabled),',
		'.sm-wrap .obs-px-toolbar input:hover:not(:disabled), .sm-wrap .obs-px-toolbar select:hover:not(:disabled), .sm-wrap .obs-set-row input:hover:not(:disabled), .sm-wrap .obs-set-row select:hover:not(:disabled) { border-color: var(--sm-border-strong); }',
		'.sm-wrap .obs-inp:focus, .sm-wrap .obs-px-input:focus, .sm-wrap .obs-px-select:focus, .sm-wrap .obs-px-textarea:focus,',
		'.sm-wrap .obs-px-editor input:focus, .sm-wrap .obs-px-editor select:focus, .sm-wrap .obs-px-editor textarea:focus,',
		'.sm-wrap .obs-px-toolbar input:focus, .sm-wrap .obs-px-toolbar select:focus, .sm-wrap .obs-px-toolbar textarea:focus,',
		'.sm-wrap .obs-set-row input:focus, .sm-wrap .obs-set-row select:focus, .sm-wrap .obs-set-row textarea:focus { border-color: var(--obs-accent); box-shadow: 0 0 0 3px var(--obs-accent-hover-bg), inset 0 1px 2px var(--obs-backdrop); outline: none; }',
		'.sm-wrap .obs-inp[aria-invalid="true"], .sm-wrap .obs-px-input[aria-invalid="true"], .sm-wrap .obs-px-select[aria-invalid="true"], .sm-wrap .obs-px-textarea[aria-invalid="true"],',
		'.sm-wrap .obs-set-row input[aria-invalid="true"], .sm-wrap .obs-set-row select[aria-invalid="true"] { border-color: var(--obs-red); box-shadow: 0 0 0 3px var(--sm-danger-bg); }',
		'.sm-wrap .obs-inp::placeholder, .sm-wrap .obs-px-input::placeholder, .sm-wrap .obs-px-textarea::placeholder,',
		'.sm-wrap .obs-px-editor input::placeholder, .sm-wrap .obs-px-editor textarea::placeholder, .sm-wrap .obs-px-toolbar input::placeholder, .sm-wrap .obs-set-row input::placeholder { color: var(--obs-text3); opacity: 0.85; }',
		'.sm-wrap .obs-inp:disabled, .sm-wrap .obs-px-input:disabled, .sm-wrap .obs-px-select:disabled, .sm-wrap .obs-px-textarea:disabled { opacity: 0.58; cursor: not-allowed; }',
		'.sm-wrap .obs-px-mono { font-family: var(--obs-mono); font-variant-numeric: tabular-nums; }',
		'.sm-wrap .obs-btn, .sm-wrap button.obs-btn {',
		'  appearance: none; background: var(--sm-accent-subtle); background-image: none; border: 1px solid var(--obs-cyan); border-radius: 8px; box-shadow: none;',
		'  color: var(--obs-cyan); font-family: var(--obs-sans); font-size: var(--obs-text-sm); font-weight: 600; letter-spacing: 0.03em; line-height: 1.35;',
		'  padding: 0 14px; height: var(--obs-ctrl-h); min-height: var(--obs-ctrl-h); margin: 0; transition: all 0.15s ease; text-transform: none; cursor: pointer;',
		'  display: inline-flex; align-items: center; justify-content: center; gap: 6px; white-space: nowrap;',
		'}',
		'.sm-wrap .obs-btn:hover, .sm-wrap button.obs-btn:hover { background: var(--obs-accent-hover-bg); color: var(--obs-cyan); }',
		'.sm-wrap .obs-btn.ghost, .sm-wrap button.obs-btn.ghost { background: transparent; border-color: var(--obs-line2); color: var(--obs-text2); }',
		'.sm-wrap .obs-btn.ghost:hover, .sm-wrap button.obs-btn.ghost:hover { border-color: var(--obs-cyan); color: var(--obs-cyan); background: transparent; }',
		'.sm-wrap .obs-btn.danger, .sm-wrap button.obs-btn.danger { background: var(--sm-danger-bg); border-color: var(--obs-red); color: var(--obs-red); }',
		'.sm-wrap .obs-btn.danger:hover, .sm-wrap button.obs-btn.danger:hover { background: var(--obs-danger-hover-bg); color: var(--obs-red); }',
		'.sm-wrap .obs-btn:disabled, .sm-wrap .obs-btn[disabled] { opacity: 0.5; cursor: not-allowed; }',
		'.sm-wrap .obs-btn:focus-visible { outline: 2px solid var(--obs-cyan); outline-offset: 2px; }',
		'.sm-wrap .obs-pill { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px; font-family: var(--obs-sans); font-size: var(--obs-text-xs); font-weight: 600; letter-spacing: 0.02em; white-space: nowrap; }',
		'.sm-wrap .obs-pill.ok { background: var(--sm-success-bg); color: var(--obs-mint); }',
		'.sm-wrap .obs-pill.warn { background: var(--sm-warning-bg); color: var(--obs-amber); }',
		'.sm-wrap .obs-pill.crit { background: var(--sm-danger-bg); color: var(--obs-red); }',
		'.sm-wrap .obs-pill.info, .sm-wrap .obs-pill.cyan { background: var(--sm-info-bg); color: var(--obs-cyan); }',
		'.sm-wrap .obs-pill.violet { background: var(--sm-violet-bg); color: var(--obs-magenta); }',
		'.sm-wrap .obs-pill.dim { background: var(--obs-bg3); color: var(--obs-text3); }',

		/* ---------- Observatory Topology & SVG Map ---------- */
		'.sm-wrap .obs-topo-grid { display: grid; grid-template-columns: 240px minmax(0, 1fr) 320px; gap: var(--obs-gap); align-items: start; }',
		'.sm-wrap .obs-topo-grid > * { min-width: 0; }',
		'.sm-wrap .obs-layer-group { display: flex; flex-direction: column; gap: 2px; }',
		'.sm-wrap .obs-layer-item {',
		'  display: flex; align-items: center; gap: 10px; padding: 8px 10px; border-radius: 6px;',
		'  background: none; background-image: none; border: none; box-shadow: none; color: var(--obs-text2); font-family: var(--obs-sans); font-size: var(--obs-text-sm);',
		'  text-align: left; transition: background 0.12s ease; width: 100%; cursor: pointer;',
		'}',
		'.sm-wrap .obs-layer-item:hover { background: var(--obs-row-hover); }',
		'.sm-wrap .obs-layer-item .sw { width: 26px; height: 14px; border-radius: 8px; background: var(--obs-bg3); border: 1px solid var(--obs-line2); position: relative; flex: none; transition: all 0.15s ease; }',
		'.sm-wrap .obs-layer-item .sw::after { content: ""; position: absolute; top: 2px; left: 2px; width: 8px; height: 8px; border-radius: 50%; background: var(--obs-text3); transition: all 0.15s ease; }',
		'.sm-wrap .obs-layer-item[aria-pressed="true"] .sw { background: var(--obs-switch-track-on); border-color: var(--obs-cyan); }',
		'.sm-wrap .obs-layer-item[aria-pressed="true"] .sw::after { left: 14px; background: var(--obs-cyan); }',
		'.sm-wrap .obs-watch { display: flex; align-items: center; gap: 9px; padding: 7px 10px; font-family: var(--obs-sans); font-size: var(--obs-text-sm); color: var(--obs-text2); border-radius: 6px; }',
		'.sm-wrap .obs-watch i { width: 8px; height: 8px; border-radius: 50%; flex: none; }',
		'.sm-wrap .obs-watch .mono-sm { margin-left: auto; font-size: var(--obs-text-xs); color: var(--obs-text3); font-variant-numeric: tabular-nums; }',
		'.sm-wrap .obs-topo-canvas {',
		'  position: relative; display: flex; flex-direction: column;',
		'  height: var(--obs-topo-h, 540px); min-height: 380px; padding-bottom: 0;',
		'  background: radial-gradient(700px 380px at 50% 42%, var(--obs-topo-glow, transparent), transparent 70%), var(--obs-bg0);',
		'  border: 1px solid var(--obs-line); border-radius: var(--obs-r); overflow: hidden;',
		'}',
		'.sm-wrap .obs-topo-canvas > svg { display: block; flex: 1 1 auto; width: 100%; height: 100%; min-height: 0; background: transparent; }',
		'.sm-wrap .obs-topo-resizer {',
		'  height: 10px; flex: 0 0 auto; cursor: ns-resize;',
		'  display: flex; align-items: center; justify-content: center;',
		'  border-top: 1px solid var(--obs-line); background: var(--obs-bg1); user-select: none;',
		'  transition: background-color 0.12s ease;',
		'}',
		'.sm-wrap .obs-topo-resizer::after { content: ""; width: 38px; height: 3px; border-radius: 999px; background: var(--obs-line2); transition: background-color 0.12s ease; }',
		'.sm-wrap .obs-topo-resizer:hover, .sm-wrap .obs-topo-resizer.is-resizing { background: var(--sm-accent-subtle); }',
		'.sm-wrap .obs-topo-resizer:hover::after, .sm-wrap .obs-topo-resizer.is-resizing::after { background: var(--obs-cyan); }',
		'.sm-wrap .obs-topo-hint { position: absolute; left: 12px; bottom: 14px; font-family: var(--obs-sans); font-size: var(--obs-text-xs); color: var(--obs-text3); letter-spacing: 0.03em; pointer-events: none; }',
		'.sm-wrap .obs-topo-zoom { position: absolute; right: 10px; top: 10px; display: flex; gap: 6px; z-index: 4; }',
		'.sm-wrap .obs-topo-zoom .obs-chip { padding: 4px 10px; }',
		'.sm-wrap .obs-edge { stroke: var(--obs-line2); stroke-width: 1.4; fill: none; }',
		'.sm-wrap .obs-edge.flow { stroke: var(--obs-edge-flow); stroke-dasharray: 3 7; animation: obs-dashflow 1.1s linear infinite; }',
		'.sm-wrap .obs-edge.dnsf { stroke: var(--obs-edge-dns); stroke-width: 1; stroke-dasharray: 2 6; animation: obs-dashflow 1.4s linear infinite; }',
		'.sm-wrap .obs-edge.blocked { stroke: var(--obs-edge-blocked); stroke-dasharray: 4 5; animation: obs-dashflow-rev 1.2s linear infinite; }',
		'@keyframes obs-dashflow { to { stroke-dashoffset: -20; } }',
		'@keyframes obs-dashflow-rev { to { stroke-dashoffset: 18; } }',
		'.sm-wrap .obs-node { cursor: pointer; }',
		'.sm-wrap .obs-node circle.core { transition: all 0.15s ease; }',
		'.sm-wrap .obs-node:hover circle.core, .sm-wrap .obs-node.sel circle.core { stroke: var(--obs-cyan); stroke-width: 2; filter: drop-shadow(0 0 6px var(--obs-node-glow)); }',
		'.sm-wrap .obs-node .nlbl { font-family: var(--obs-sans); font-size: var(--obs-text-sm); fill: var(--obs-text2); letter-spacing: 0.04em; }',
		'.sm-wrap .obs-node .nsub { font-family: var(--obs-sans); font-size: var(--obs-text-xs); fill: var(--obs-text3); }',
		'.sm-wrap .obs-node.sel .nlbl { fill: var(--obs-cyan); }',
		'.sm-wrap .obs-ring { fill: none; stroke: var(--obs-cyan); stroke-opacity: 0.28; stroke-width: 1; animation: obs-ringp 2.6s ease-out infinite; transform-origin: center; transform-box: fill-box; }',
		'.sm-wrap .obs-topo-svg-anim-off .obs-edge, .sm-wrap .obs-topo-svg-anim-off .obs-ring { animation: none; }',
		'@keyframes obs-ringp { 0% { transform: scale(0.6); opacity: 0.9; } 100% { transform: scale(1.9); opacity: 0; } }',
		'.sm-wrap .obs-pk { fill: var(--obs-cyan); }',
		'.sm-wrap .obs-pk.up { fill: var(--obs-mint); }',
		'.sm-wrap .obs-pk.dns { fill: var(--obs-magenta); }',
		'.sm-wrap .obs-pk.bad { fill: var(--obs-red); }',
		'.sm-wrap .obs-grp { cursor: pointer; }',
		'.sm-wrap .obs-grp rect { fill: var(--obs-bg2); stroke: var(--obs-line2); stroke-width: 1.2; transition: all 0.15s ease; }',
		'.sm-wrap .obs-grp:hover rect, .sm-wrap .obs-grp.sel rect { stroke: var(--obs-cyan); stroke-width: 1.8; }',
		'.sm-wrap .obs-grp .nlbl { font-family: var(--obs-sans); font-size: var(--obs-text-sm); fill: var(--obs-text); }',
		'.sm-wrap .obs-grp .nsub { font-family: var(--obs-sans); font-size: var(--obs-text-xs); fill: var(--obs-text3); }',

		/* ---------- Observatory Sankey Diagram ---------- */
		'.sm-wrap .obs-sk-link { fill: none; stroke-opacity: 0.22; transition: stroke-opacity 0.15s ease; }',
		'.sm-wrap .obs-sk-link:hover, .sm-wrap .obs-sk-link.hl { stroke-opacity: 0.65; }',
		'.sm-wrap .obs-sk-node { cursor: default; }',
		'.sm-wrap .obs-sk-node text { font-family: var(--obs-sans); font-size: var(--obs-text-sm); fill: var(--obs-text2); }',
		'.sm-wrap .obs-sk-node .obs-sk-val { font-size: var(--obs-text-xs); fill: var(--obs-text3); }',
		'.sm-wrap .obs-sk-cap { font-family: var(--obs-sans); font-size: var(--obs-text-xs); letter-spacing: 0.04em; fill: var(--obs-text3); text-transform: none; }',
		'.sm-wrap svg.obs-sk-dim .obs-sk-link:not(.hl) { stroke-opacity: 0.06; }',

		/* ---------- Observatory Client / Domain Slide-Over Drawer ---------- */
		'.sm-wrap .obs-drawer-backdrop { position: fixed; inset: 0; background: var(--obs-backdrop); backdrop-filter: blur(3px); z-index: 9990; animation: obs-vin 0.18s ease-out; }',
		'.sm-wrap .obs-drawer {',
		'  position: fixed; top: 0; right: 0; bottom: 0; width: min(430px, 100vw); z-index: 9991;',
		'  background: var(--obs-bg1); border-left: 1px solid var(--obs-line2); color: var(--obs-text);',
		'  display: flex; flex-direction: column; animation: obs-din 0.22s ease-out; box-shadow: none;',
		'}',
		'@keyframes obs-din { from { transform: translateX(30px); opacity: 0; } to { transform: none; opacity: 1; } }',
		'.sm-wrap .obs-drawer[hidden], .sm-wrap .obs-drawer-backdrop[hidden] { display: none; }',
		'.sm-wrap .obs-drawer-resizer { position: absolute; left: 0; top: 0; bottom: 0; width: 8px; cursor: ew-resize; z-index: 5; background: transparent; transition: background-color 0.12s ease; touch-action: none; }',
		'.sm-wrap .obs-drawer-resizer:hover, .sm-wrap .obs-drawer-resizer.is-resizing, .sm-wrap .obs-drawer-resizer:focus-visible { background: var(--sm-accent-subtle); border-left: 2px solid var(--obs-cyan); outline: none; }',
		'@media (max-width: 680px) { .sm-wrap .obs-drawer-resizer { display: none; } }',
		'.sm-wrap .obs-drawer-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 14px; border-bottom: 1px solid var(--obs-line); background: var(--obs-bg1); }',
		'.sm-wrap .obs-drawer-head h2 { font-family: var(--obs-sans); font-size: var(--obs-text-lg); font-weight: 700; margin: 4px 0 0; color: var(--obs-text); word-break: break-word; line-height: 1.25; }',
		'.sm-wrap .obs-drawer-body { padding: 12px 14px; overflow-y: auto; flex: 1; }',
		'.sm-wrap .obs-drawer .obs-sect, .sm-wrap .obs-drawer-body .obs-sect { margin-bottom: 14px; }',
		'.sm-wrap .obs-drawer .obs-sect > .obs-label, .sm-wrap .obs-drawer-body .obs-sect > .obs-label { display: block; margin-bottom: 9px; }',
		'.sm-wrap .obs-tl { display: flex; gap: 2px; height: 22px; }',
		'.sm-wrap .obs-tl i { flex: 1; border-radius: 2px; }',
		'.sm-wrap .obs-tl-scale { display: flex; justify-content: space-between; font-family: var(--obs-mono); font-size: var(--obs-text-xs); color: var(--obs-text3); margin-top: 5px; }',
		'.sm-wrap .obs-tl-legend { display: flex; gap: 14px; font-family: var(--obs-sans); font-size: var(--obs-text-xs); color: var(--obs-text3); margin-top: 8px; flex-wrap: wrap; }',
		'.sm-wrap .obs-tl-legend i { display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin-right: 5px; }',
		'.sm-wrap .obs-drawer-actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }',
		'.sm-wrap .obs-dom-row { display: flex; justify-content: space-between; gap: 10px; font-family: var(--obs-sans); font-size: var(--obs-text-sm); padding: 5px 0; border-bottom: 1px solid var(--obs-line); color: var(--obs-text2); }',
		'.sm-wrap .obs-dom-row:last-child { border-bottom: none; }',
		'.sm-wrap .obs-dom-row b { color: var(--obs-text); font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
		'.sm-wrap .obs-dom-row .nb { color: var(--obs-red); }',

		/* ---------- Observatory Key-Value, DNS Stream & Firewall ---------- */
		'.sm-wrap .obs-kv { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 6px 0; border-bottom: 1px solid var(--obs-line); font-size: var(--obs-text-sm); }',
		'.sm-wrap .obs-kv:last-child { border-bottom: none; }',
		'.sm-wrap .obs-kv .k { color: var(--obs-text3); font-family: var(--obs-sans); font-size: var(--obs-text-xs); letter-spacing: 0.03em; text-transform: none; }',
		'.sm-wrap .obs-kv .v { font-family: var(--obs-sans); color: var(--obs-text); text-align: right; font-variant-numeric: tabular-nums; word-break: break-word; }',
		'.sm-wrap .obs-dns-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: var(--obs-gap-sm); margin-bottom: var(--obs-gap); }',
		'.sm-wrap .obs-stream { max-height: 430px; overflow-y: auto; }',
		'.sm-wrap .obs-stream .row { display: flex; gap: 10px; align-items: baseline; padding: 4px 12px; border-bottom: 1px solid var(--obs-line); font-family: var(--obs-sans); font-size: var(--obs-text-sm); animation: obs-vin 0.2s ease-out; }',
		'.sm-wrap .obs-stream .row time { color: var(--obs-text3); font-size: var(--obs-text-xs); flex: none; }',
		'.sm-wrap .obs-stream .row .dom { color: var(--obs-text); flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
		'.sm-wrap .obs-stream .row .src { color: var(--obs-text3); flex: none; }',
		'.sm-wrap .obs-stream .row.blocked .dom { color: var(--obs-red); text-decoration: line-through; text-decoration-color: var(--sm-danger-border); }',
		':root[data-sm-mode="light"] .sm-wrap .obs-stream .row .dom, .sm-wrap[data-sm-mode="light"] .obs-stream .row .dom { color: var(--obs-text); }',
		'.sm-wrap .obs-rcode { font-family: var(--obs-sans); font-size: var(--obs-text-2xs); font-weight: 700; letter-spacing: 0.04em; padding: 2px 6px; border-radius: 3px; flex: none; text-transform: none; box-sizing: border-box; min-width: 82px; text-align: center; }',
		'.sm-wrap .obs-rcode.noerror { background: var(--sm-success-bg); color: var(--obs-mint); }',
		'.sm-wrap .obs-rcode.nxdomain { background: var(--sm-warning-bg); color: var(--obs-amber); }',
		'.sm-wrap .obs-rcode.blocked, .sm-wrap .obs-rcode.servfail { background: var(--sm-danger-bg); color: var(--obs-red); }',
		'.sm-wrap .obs-rcode.cached { background: var(--sm-info-bg); color: var(--obs-cyan); }',
		'.sm-wrap .obs-zones { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: var(--obs-gap); margin-bottom: var(--obs-gap); }',
		'.sm-wrap .obs-zone { background: var(--obs-bg1); border: 1px solid var(--obs-line); border-radius: var(--obs-r); padding: var(--obs-pad-card-y) var(--obs-pad-card-x); }',
		'.sm-wrap .obs-zone .zn { font-family: var(--obs-sans); font-size: var(--obs-text-md); font-weight: 700; letter-spacing: 0.02em; color: var(--obs-text); }',
		'.sm-wrap .obs-zone .zf, .sm-wrap .obs-zf { display: flex; gap: 6px; margin-top: 8px; flex-wrap: wrap; }',
		'.sm-wrap .obs-zone .zt, .sm-wrap .obs-zt { font-family: var(--obs-sans); font-size: var(--obs-text-xs); padding: 2px 7px; border-radius: 3px; letter-spacing: 0.03em; }',
		'.sm-wrap .obs-zt.accept, .sm-wrap .obs-zone .zt.accept { background: var(--sm-success-bg); color: var(--obs-mint); }',
		'.sm-wrap .obs-zt.reject, .sm-wrap .obs-zone .zt.reject { background: var(--sm-danger-bg); color: var(--obs-red); }',
		'.sm-wrap .obs-zt.drop, .sm-wrap .obs-zone .zt.drop { background: var(--sm-warning-bg); color: var(--obs-amber); }',
		'.sm-wrap .obs-zt.masq, .sm-wrap .obs-zone .zt.masq { background: var(--sm-info-bg); color: var(--obs-cyan); }',
		'.sm-wrap .obs-fw-toggle {',
		'  appearance: none; width: 34px; height: 18px; border-radius: 10px; background: var(--obs-bg3); background-image: none; box-shadow: none;',
		'  border: 1px solid var(--obs-line2); position: relative; transition: all 0.15s ease; flex: none; cursor: pointer; padding: 0; margin: 0;',
		'}',
		'.sm-wrap .obs-fw-toggle::after { content: ""; position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: 50%; background: var(--obs-text3); transition: all 0.15s ease; }',
		'.sm-wrap .obs-fw-toggle[aria-pressed="true"] { background: var(--obs-success-track-on); border-color: var(--obs-mint); }',
		'.sm-wrap .obs-fw-toggle[aria-pressed="true"]::after { left: 18px; background: var(--obs-mint); }',
		'.sm-wrap tr.obs-rule-off td, .sm-wrap .obs-rule-off td { opacity: 0.38; }',

		/* ---------- Observatory Settings & Footer ---------- */
		'.sm-wrap .obs-settings-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr); gap: var(--obs-gap); align-items: start; max-width: 1080px; }',
		'.sm-wrap .obs-settings-grid > * { min-width: 0; }',
		'.sm-wrap .obs-footer {',
		'  border-top: 1px solid var(--obs-line); margin-top: 26px; padding: 14px 20px;',
		'  font-family: var(--obs-sans); font-size: var(--obs-text-xs); color: var(--obs-text3);',
		'  display: flex; gap: 16px; flex-wrap: wrap; max-width: 1560px; margin-left: auto; margin-right: auto;',
		'}',
		'.sm-wrap .obs-footer .rt { margin-left: auto; }',

		/* ---------- VPN Control Center & WARP Scout ---------- */
		'.sm-wrap .obs-vpn-topbar { overflow: visible; }',
		'.sm-wrap .obs-vpn-topbar-title { display: inline-flex; align-items: center; gap: 8px; font-size: var(--obs-text-lg); font-weight: 700; color: var(--obs-text); min-width: 0; }',
		'.sm-wrap .obs-vpn-filter-bar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--obs-gap-sm) var(--obs-gap); width: 100%; max-width: 100%; min-width: 0; box-sizing: border-box; }',
		'.sm-wrap .obs-vpn-filter-chips { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; min-width: 0; }',
		'.sm-wrap .obs-vpn-search-wrap { position: relative; flex: 0 1 280px; min-width: 200px; max-width: 100%; margin-left: auto; box-sizing: border-box; }',
		'.sm-wrap .obs-vpn-search-icon { position: absolute; left: 10px; top: 50%; transform: translateY(-50%); color: var(--obs-text3); pointer-events: none; display: inline-flex; align-items: center; z-index: 1; }',
		'.sm-wrap .xui-wrap .obs-vpn-search-wrap input.obs-inp.obs-vpn-search, .sm-wrap input[type="search"].obs-inp.obs-vpn-search { width: 100%; max-width: 100%; padding-left: 32px; padding-right: 10px; box-sizing: border-box !important; -webkit-appearance: none; appearance: none; }',
		'.sm-wrap .obs-vpn-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 540px), 1fr)); gap: var(--obs-gap); align-items: start; }',
		'.sm-wrap .obs-vpn-card { min-width: 0; overflow: hidden; display: flex; flex-direction: column; transition: opacity .15s ease, border-color .15s ease; }',
		'.sm-wrap .obs-vpn-card.is-disabled { opacity: 0.72; background: var(--obs-bg0); border-color: var(--obs-line); }',
		'.sm-wrap .obs-vpn-card-head { align-items: flex-start; gap: var(--obs-gap-sm) var(--obs-gap); flex-wrap: wrap; }',
		'.sm-wrap .obs-vpn-head-main { min-width: 0; flex: 1 1 260px; display: flex; flex-direction: column; gap: 6px; }',
		'.sm-wrap .obs-vpn-head-right { display: flex; flex-direction: column; align-items: flex-end; gap: 7px; flex: 0 1 auto; min-width: 0; max-width: 100%; }',
		'.sm-wrap .obs-vpn-title { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; font-size: var(--obs-text-lg); font-weight: 700; color: var(--obs-text); line-height: 1.25; min-width: 0; }',
		'.sm-wrap .obs-vpn-title code { color: var(--obs-text3); font-size: var(--obs-text-xs); }',
		'.sm-wrap .obs-vpn-status-dot { width: 9px; height: 9px; border-radius: 50%; background: var(--obs-text3); flex: none; }',
		'.sm-wrap .obs-vpn-status-dot.up { background: var(--obs-mint); box-shadow: 0 0 0 3px var(--sm-success-bg); }',
		'.sm-wrap .obs-vpn-status-dot.down { background: var(--obs-red); box-shadow: 0 0 0 3px var(--sm-danger-bg); }',
		'.sm-wrap .obs-vpn-badges { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; min-width: 0; }',
		'.sm-wrap .obs-vpn-proxy-chip { height: 22px; min-height: 22px; padding: 0 8px; font-size: var(--obs-text-2xs); border-radius: 999px; }',
		'.sm-wrap .obs-vpn-live { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 6px; flex: none; font-family: var(--obs-mono); font-size: var(--obs-text-xs); font-variant-numeric: tabular-nums; white-space: nowrap; padding: 3px 9px; border: 1px solid var(--obs-line); border-radius: 999px; background: var(--obs-bg2); }',
		'.sm-wrap .obs-vpn-live-sep { color: var(--obs-text3); }',
		'.sm-wrap .obs-vpn-quick-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; justify-content: flex-end; }',
		'.sm-wrap .obs-vpn-card-body { padding: var(--obs-pad-card-y) var(--obs-pad-card-x); display: flex; flex-direction: column; gap: var(--obs-gap-sm); min-width: 0; }',
		'.sm-wrap .obs-vpn-meta-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--obs-gap-sm); min-width: 0; }',
		'.sm-wrap .obs-vpn-meta-grid > div { min-width: 0; overflow-wrap: anywhere; background: var(--obs-bg2); border: 1px solid var(--obs-line); border-radius: var(--obs-r-sm); padding: 8px 10px; display: flex; flex-direction: column; gap: 3px; }',
		'.sm-wrap .obs-vpn-meta-sub { font-size: var(--obs-text-xs); color: var(--obs-text3); line-height: 1.35; overflow-wrap: anywhere; }',
		'.sm-wrap .obs-vpn-key-val { display: flex; align-items: center; gap: 6px; min-width: 0; }',
		'.sm-wrap .obs-vpn-key-val > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
		'.sm-wrap .xui-icon-btn.obs-vpn-copy-btn { width: 22px; height: 22px; min-width: 22px; min-height: 22px; }',

		/* VPN Connectivity Test */
		'.sm-wrap .obs-vpn-test-bar { display: flex; flex-direction: column; gap: 6px; min-width: 0; }',
		'.sm-wrap .obs-vpn-test-alert { align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; padding: 7px 10px; }',
		'.sm-wrap .obs-vpn-test-msg { flex: 1 1 200px; min-width: 0; overflow-wrap: anywhere; font-size: var(--obs-text-xs); }',
		'.sm-wrap .obs-vpn-test-alert-btns { display: inline-flex; align-items: center; gap: 6px; flex: 0 0 auto; }',
		'.sm-wrap .obs-vpn-test-url-row { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; min-width: 0; }',
		'.sm-wrap .obs-vpn-test-url-row > .obs-inp { flex: 1 1 220px; min-width: 0; }',

		/* VPN Interactive Peers */
		'.sm-wrap .obs-vpn-peers { display: flex; flex-direction: column; gap: 8px; padding-top: 8px; border-top: 1px solid var(--obs-line); width: 100%; min-width: 0; }',
		'.sm-wrap .obs-vpn-peers-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 10px; width: 100%; min-width: 0; }',
		'.sm-wrap .obs-vpn-peers-toggle { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; }',
		'.sm-wrap .obs-vpn-peers-chev { display: inline-flex; align-items: center; justify-content: center; transition: color .15s ease, transform .15s ease; }',
		'.sm-wrap .obs-vpn-peers-toggle[aria-expanded="true"] .obs-vpn-peers-chev { color: var(--obs-cyan); }',
		'.sm-wrap .obs-vpn-peers-head-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }',
		'.sm-wrap .obs-vpn-peer-list, .sm-wrap .obs-vpn-peer-editor-list, .xui-modal-backdrop .obs-vpn-peer-editor-list { display: flex; flex-direction: column; gap: 7px; width: 100%; min-width: 0; }',
		'.sm-wrap .obs-vpn-peer-row { display: flex; align-items: flex-start; gap: 10px; padding: 8px 10px; border: 1px solid var(--obs-line); border-radius: var(--obs-r-sm); background: var(--obs-bg2); min-width: 0; transition: opacity .15s ease, border-color .15s ease, background-color .15s ease; }',
		'.sm-wrap .obs-vpn-peer-row.is-disabled { opacity: 0.6; background: var(--obs-bg0); }',
		'.sm-wrap .obs-vpn-peer-toggle { appearance: none; -webkit-appearance: none; background-image: none; box-shadow: none; position: relative; width: 34px; height: 18px; min-width: 34px; min-height: 18px; flex: 0 0 34px; margin: 2px 0 0; padding: 0; border-radius: 999px; border: 1px solid var(--obs-line2); background: var(--obs-bg3); cursor: pointer; transition: background-color .15s ease, border-color .15s ease, opacity .15s ease; }',
		'.sm-wrap .obs-vpn-peer-toggle:hover:not(:disabled) { border-color: var(--obs-cyan); }',
		'.sm-wrap .obs-vpn-peer-toggle.is-on { background: var(--obs-success-track-on, color-mix(in srgb, var(--obs-mint) 25%, var(--obs-bg2))); border-color: var(--obs-mint); }',
		'.sm-wrap .obs-vpn-peer-toggle.is-busy { opacity: 0.55; cursor: progress; }',
		'.sm-wrap .obs-vpn-peer-toggle-knob { position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: 50%; background: var(--obs-text3); transition: transform .15s ease, background-color .15s ease; pointer-events: none; }',
		'.sm-wrap .obs-vpn-peer-toggle.is-on .obs-vpn-peer-toggle-knob { transform: translateX(16px); background: var(--obs-mint); }',
		'.sm-wrap .obs-vpn-peer-info { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 4px; }',
		'.sm-wrap .obs-vpn-peer-head { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; font-size: var(--obs-text-sm); color: var(--obs-text); min-width: 0; }',
		'.sm-wrap .obs-vpn-peer-key { font-size: var(--obs-text-xs); color: var(--obs-text3); }',
		'.sm-wrap .obs-vpn-peer-meta { font-size: var(--obs-text-xs); color: var(--obs-text3); line-height: 1.4; overflow-wrap: anywhere; }',
		'.sm-wrap .obs-vpn-peer-actions { display: flex; align-items: center; gap: 4px; flex: 0 0 auto; }',
		'.sm-wrap .obs-vpn-peer-empty { padding: 10px 12px; border: 1px dashed var(--obs-line2); border-radius: var(--obs-r-sm); font-size: var(--obs-text-xs); color: var(--obs-text3); text-align: center; }',

		/* VPN Modals, Editor & Stacked Form Grids */
		'.sm-wrap .obs-vpn-form-grid, .xui-modal-backdrop .obs-vpn-form-grid, .sm-wrap .obs-ws-form-grid, .xui-modal-backdrop .obs-ws-form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--obs-gap-sm) var(--obs-gap); min-width: 0; }',
		'.sm-wrap .obs-ws-form-grid-4, .xui-modal-backdrop .obs-ws-form-grid-4 { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--obs-gap-sm) var(--obs-gap); min-width: 0; }',
		'.sm-wrap .obs-vpn-form-grid .xui-form-row, .xui-modal-backdrop .obs-vpn-form-grid .xui-form-row, .sm-wrap .obs-ws-form-grid .xui-form-row, .xui-modal-backdrop .obs-ws-form-grid .xui-form-row, .sm-wrap .obs-ws-form-grid-4 .xui-form-row, .xui-modal-backdrop .obs-ws-form-grid-4 .xui-form-row { display: flex; flex-direction: column; align-items: stretch; gap: 5px; min-width: 0; min-height: 0; margin: 0; }',
		'.sm-wrap .obs-vpn-form-grid .xui-form-label, .xui-modal-backdrop .obs-vpn-form-grid .xui-form-label, .sm-wrap .obs-ws-form-grid .xui-form-label, .xui-modal-backdrop .obs-ws-form-grid .xui-form-label, .sm-wrap .obs-ws-form-grid-4 .xui-form-label, .xui-modal-backdrop .obs-ws-form-grid-4 .xui-form-label { justify-content: flex-start; text-align: left; min-height: 0; font-size: var(--obs-text-xs); line-height: 1.3; }',
		'.sm-wrap .obs-vpn-form-grid .xui-form-ctrl, .xui-modal-backdrop .obs-vpn-form-grid .xui-form-ctrl, .sm-wrap .obs-ws-form-grid .xui-form-ctrl, .xui-modal-backdrop .obs-ws-form-grid .xui-form-ctrl, .sm-wrap .obs-ws-form-grid-4 .xui-form-ctrl, .xui-modal-backdrop .obs-ws-form-grid-4 .xui-form-ctrl { width: 100%; min-width: 0; min-height: 0; }',
		'.sm-wrap .obs-vpn-form-grid .xui-form-ctrl > .obs-inp, .sm-wrap .obs-vpn-form-grid .xui-form-ctrl > select, .sm-wrap .obs-vpn-form-grid .xui-form-ctrl > input:not([type="checkbox"]):not([type="radio"]), .xui-modal-backdrop .obs-vpn-form-grid .xui-form-ctrl > .obs-inp, .xui-modal-backdrop .obs-vpn-form-grid .xui-form-ctrl > select, .xui-modal-backdrop .obs-vpn-form-grid .xui-form-ctrl > input:not([type="checkbox"]):not([type="radio"]), .sm-wrap .obs-ws-form-grid .xui-form-ctrl > .obs-inp, .sm-wrap .obs-ws-form-grid .xui-form-ctrl > select, .sm-wrap .obs-ws-form-grid .xui-form-ctrl > input:not([type="checkbox"]):not([type="radio"]), .xui-modal-backdrop .obs-ws-form-grid .xui-form-ctrl > .obs-inp, .xui-modal-backdrop .obs-ws-form-grid .xui-form-ctrl > select, .xui-modal-backdrop .obs-ws-form-grid .xui-form-ctrl > input:not([type="checkbox"]):not([type="radio"]), .sm-wrap .obs-ws-form-grid-4 .xui-form-ctrl > .obs-inp, .sm-wrap .obs-ws-form-grid-4 .xui-form-ctrl > select, .sm-wrap .obs-ws-form-grid-4 .xui-form-ctrl > input:not([type="checkbox"]):not([type="radio"]), .xui-modal-backdrop .obs-ws-form-grid-4 .xui-form-ctrl > .obs-inp, .xui-modal-backdrop .obs-ws-form-grid-4 .xui-form-ctrl > select, .xui-modal-backdrop .obs-ws-form-grid-4 .xui-form-ctrl > input:not([type="checkbox"]):not([type="radio"]) { width: 100%; min-width: 0; flex: 1 1 auto; }',
		'.xui-modal-backdrop .obs-vpn-editor-mode { margin-bottom: var(--obs-gap); max-width: 100%; }',
		'.xui-modal-backdrop.obs-vpn-modal .xui-form-label { align-self: start; }',
		'.xui-modal-backdrop.obs-vpn-modal .xui-checkbox { align-items: flex-start; width: 100%; }',
		'.xui-modal-backdrop.obs-vpn-modal .xui-checkbox .xui-cb { flex: none; margin-top: 2px; }',
		'.obs-vpn-modal input[type="file"].obs-inp { display: block; width: 100%; height: auto; min-height: var(--obs-ctrl-h); padding: 6px 10px; border: 1px solid var(--obs-line2); border-radius: var(--obs-r-sm); background-color: var(--obs-bg0); color: var(--obs-text); cursor: pointer; }',
		'.sm-wrap .obs-vpn-import-area, .xui-modal-backdrop .obs-vpn-import-area { width: 100%; min-height: 240px; transition: border-color .15s ease, background-color .15s ease; }',
		'.sm-wrap .obs-vpn-import-area.dragover, .xui-modal-backdrop .obs-vpn-import-area.dragover { border-color: var(--obs-cyan); background: var(--sm-info-bg); }',
		'.sm-wrap .obs-vpn-public-key, .xui-modal-backdrop .obs-vpn-public-key { color: var(--obs-text3); font-size: var(--obs-text-xs); min-width: 0; }',
		'.xui-modal-backdrop .obs-vpn-genkey-box { flex-direction: column; align-items: stretch; gap: 6px; margin-top: 4px; }',
		'.xui-modal-backdrop .obs-vpn-genkey-row { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; min-width: 0; }',
		'.xui-modal-backdrop .obs-vpn-genkey-row code { overflow-wrap: anywhere; max-width: 100%; }',
		'.xui-modal-backdrop .obs-vpn-fieldset { margin: 4px 0; padding: 10px 12px; border: 1px solid var(--obs-line); border-radius: var(--obs-r); min-width: 0; display: flex; flex-direction: column; gap: 8px; }',
		'.xui-modal-backdrop .obs-vpn-fieldset legend { padding: 0 6px; color: var(--obs-text2); font-weight: 600; font-size: var(--obs-text-sm); }',
		'.xui-modal-backdrop .obs-vpn-route-options { display: grid; gap: 7px; }',
		'.xui-modal-backdrop .obs-vpn-route-option { display: flex; align-items: flex-start; gap: 9px; padding: 9px 10px; border: 1px solid var(--obs-line); border-radius: var(--obs-r-sm); background: var(--obs-bg0); cursor: pointer; transition: border-color .15s ease, background-color .15s ease; }',
		'.xui-modal-backdrop .obs-vpn-route-option:hover { border-color: var(--obs-accent); }',
		'.xui-modal-backdrop .obs-vpn-route-option:has(input:checked) { border-color: var(--obs-cyan); background: var(--sm-info-bg); }',
		'.xui-modal-backdrop .obs-vpn-route-option input[type="radio"] { margin-top: 2px; flex: none; accent-color: var(--obs-accent); }',
		'.xui-modal-backdrop .obs-vpn-route-option span { display: flex; flex-direction: column; gap: 2px; min-width: 0; }',
		'.xui-modal-backdrop .obs-vpn-route-option small { color: var(--obs-text3); font-size: var(--obs-text-xs); }',
		'.xui-modal-backdrop .obs-vpn-table-wrap { padding-top: 4px; min-width: 0; }',
		'.sm-wrap .obs-vpn-details, .xui-modal-backdrop .obs-vpn-details { border: 1px solid var(--obs-line); border-radius: var(--obs-r-sm); background: var(--obs-bg1); min-width: 0; }',
		'.sm-wrap .obs-vpn-details > summary, .xui-modal-backdrop .obs-vpn-details > summary { padding: 9px 11px; color: var(--obs-text2); font-weight: 600; font-size: var(--obs-text-sm); cursor: pointer; user-select: none; }',
		'.sm-wrap .obs-vpn-details > summary:hover, .xui-modal-backdrop .obs-vpn-details > summary:hover { color: var(--obs-text); }',
		'.sm-wrap .obs-vpn-details-body, .xui-modal-backdrop .obs-vpn-details-body { display: flex; flex-direction: column; gap: 10px; padding: 0 11px 11px; min-width: 0; }',
		'.xui-modal-backdrop .obs-vpn-awg-presets { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }',
		'.xui-modal-backdrop .obs-vpn-awg-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; min-width: 0; }',
		'.xui-modal-backdrop .obs-vpn-awg-grid-extended { grid-template-columns: repeat(2, minmax(0, 1fr)); }',
		'.xui-modal-backdrop .obs-vpn-awg-grid > .xui-form-row { display: flex; flex-direction: column; align-items: stretch; gap: 4px; min-width: 0; min-height: 0; margin: 0; padding: 7px 8px; border: 1px solid var(--obs-line); border-radius: var(--obs-r-sm); background: var(--obs-bg2); }',
		'.xui-modal-backdrop .obs-vpn-awg-grid .xui-form-label { min-height: 0; text-align: left; justify-content: flex-start; font-size: var(--obs-text-xs); line-height: 1.3; overflow-wrap: anywhere; }',
		'.xui-modal-backdrop .obs-vpn-awg-grid .xui-form-ctrl { display: block; width: 100%; min-width: 0; min-height: 0; }',
		'.xui-modal-backdrop .obs-vpn-awg-grid .xui-form-ctrl > .obs-inp { display: block; width: 100%; min-width: 0; }',
		'.sm-wrap .obs-vpn-peer-editor, .xui-modal-backdrop .obs-vpn-peer-editor { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; border: 1px solid var(--obs-line); border-radius: var(--obs-r-sm); background: var(--obs-bg2); min-width: 0; }',
		'.xui-modal-backdrop .obs-vpn-client-conf-host { display: flex; flex-direction: column; gap: 8px; min-width: 0; }',

		/* VPN Packages & Diagnostics */
		'.sm-wrap .obs-vpn-diag-body { padding: var(--obs-pad-card-y) var(--obs-pad-card-x); }',
		'.sm-wrap .obs-vpn-diag-pills { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }',
		'.sm-wrap .obs-vpn-pkg-table-wrap { width: 100%; overflow-x: auto; }',
		'.sm-wrap .obs-vpn-pkg-title { font-weight: 600; color: var(--obs-text); font-size: var(--obs-text-sm); }',
		'.sm-wrap .obs-vpn-pkg-code { font-size: var(--obs-text-xs); color: var(--obs-text3); margin-top: 2px; }',
		'.sm-wrap .obs-vpn-pkg-action { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }',
		'.sm-wrap .xui-wrap .obs-vpn-pkg-storage { width: auto; min-width: 135px; max-width: 100%; }',

		/* WARP Scout Status Strip & Nav */
		'.sm-wrap .obs-ws-root { gap: var(--obs-gap); min-width: 0; }',
		'.sm-wrap .obs-ws-bar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--obs-gap-sm) var(--obs-gap); padding: var(--obs-pad-head-y) var(--obs-pad-head-x); min-width: 0; }',
		'.sm-wrap .obs-ws-bar-left { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; min-width: 0; }',
		'.sm-wrap .obs-ws-bar-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: var(--obs-text-xs); color: var(--obs-text3); margin-left: auto; }',
		'.sm-wrap .obs-ws-meta-tag { display: inline-flex; align-items: center; padding: 2px 7px; border-radius: var(--obs-r-sm); background: var(--obs-bg2); border: 1px solid var(--obs-line); color: var(--obs-text2); font-size: var(--obs-text-xs); white-space: nowrap; }',
		'.sm-wrap .obs-ws-active-job-pill { font-variant-numeric: tabular-nums; }',
		'.sm-wrap .obs-ws-nav-wrap { display: flex; align-items: center; min-width: 0; max-width: 100%; }',
		'.sm-wrap .obs-ws-nav, .sm-wrap .obs-ws-proto-seg { display: inline-flex; flex-wrap: wrap; align-items: stretch; height: auto; min-height: var(--obs-ctrl-h); max-width: 100%; flex-shrink: 1; padding: 2px; gap: 2px; width: fit-content; }',
		'.sm-wrap .obs-ws-nav .xui-seg-btn, .sm-wrap .obs-ws-proto-seg .xui-seg-btn { gap: 6px; border-left: none; border-radius: calc(var(--obs-r-sm) - 2px); flex: 0 1 auto; }',

		/* WARP Scout Onboarding */
		'.sm-wrap .obs-ws-onboarding { overflow: hidden; }',
		'.sm-wrap .obs-ws-onboarding-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--obs-gap); padding: var(--obs-pad-card-y) var(--obs-pad-card-x); }',
		'.sm-wrap .obs-ws-step { display: flex; flex-direction: column; gap: 10px; padding: 12px; border: 1px solid var(--obs-line); border-radius: var(--obs-r-sm); background: var(--obs-bg2); min-width: 0; transition: border-color .15s ease, opacity .15s ease; }',
		'.sm-wrap .obs-ws-step.is-done { border-color: var(--sm-success-border); background: color-mix(in srgb, var(--obs-mint) 6%, var(--obs-bg2)); }',
		'.sm-wrap .obs-ws-step.is-locked { opacity: 0.62; }',
		'.sm-wrap .obs-ws-step-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; font-size: var(--obs-text-sm); color: var(--obs-text); }',
		'.sm-wrap .obs-ws-step-num { width: 22px; height: 22px; border-radius: 999px; flex: 0 0 22px; display: inline-flex; align-items: center; justify-content: center; font-family: var(--obs-mono); font-size: var(--obs-text-xs); font-weight: 700; background: var(--obs-bg3); border: 1px solid var(--obs-line2); color: var(--obs-text); }',
		'.sm-wrap .obs-ws-step.is-done .obs-ws-step-num { background: var(--obs-mint); border-color: var(--obs-mint); color: var(--sm-btn-primary-fg, #0a1018); }',
		'.sm-wrap .obs-ws-step-body { display: flex; flex-direction: column; gap: 10px; min-width: 0; }',
		'.sm-wrap .obs-ws-step-controls { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; }',
		'.sm-wrap .obs-ws-step-controls > select.obs-inp { flex: 1 1 200px; min-width: 0; }',

		/* WARP Scout Scanner Controls */
		'.sm-wrap .obs-ws-section { min-width: 0; overflow: hidden; }',
		'.sm-wrap .obs-ws-head-main { min-width: 0; display: flex; flex-direction: column; gap: 2px; flex: 1 1 240px; }',
		'.sm-wrap .obs-ws-sub { font-size: var(--obs-text-xs); color: var(--obs-text3); line-height: 1.4; font-weight: 400; }',
		'.sm-wrap .obs-ws-panel-body { padding: var(--obs-pad-card-y) var(--obs-pad-card-x); display: flex; flex-direction: column; gap: var(--obs-gap); min-width: 0; }',
		'.sm-wrap .obs-ws-presets { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }',
		'.sm-wrap .obs-ws-preset-chips { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; min-width: 0; }',
		'.sm-wrap .obs-ws-quick-toggles { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; }',
		'.sm-wrap .obs-ws-toggle { padding: 5px 10px; border-radius: var(--obs-r-sm); font-size: var(--obs-text-xs); font-weight: 500; }',
		'.sm-wrap .obs-ws-disabled { opacity: 0.5; min-width: 0; }',
		'.sm-wrap .obs-ws-expert-panel { display: flex; flex-direction: column; gap: var(--obs-gap); padding: 12px; border: 1px solid var(--obs-line); border-radius: var(--obs-r-sm); background: var(--obs-bg0); min-width: 0; }',
		'.sm-wrap .obs-ws-expert-sub { display: flex; flex-direction: column; gap: 8px; padding-top: 10px; border-top: 1px solid var(--obs-line); min-width: 0; }',
		'.sm-wrap .obs-ws-through { display: flex; flex-direction: column; gap: 8px; padding: 10px; border: 1px solid var(--obs-line); border-radius: var(--obs-r-sm); background: var(--obs-bg2); min-width: 0; }',
		'.sm-wrap .obs-ws-action-bar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding-top: 8px; border-top: 1px solid var(--obs-line); }',
		'.sm-wrap .obs-ws-disabled-reason { font-size: var(--obs-text-xs); color: var(--obs-amber); }',

		/* WARP Scout Jobs & Logs */
		'.sm-wrap .obs-ws-job { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; border: 1px solid var(--sm-info-border); border-radius: var(--obs-r-sm); background: var(--sm-info-bg); min-width: 0; }',
		'.sm-wrap .obs-ws-log-details { border: 1px solid var(--obs-line); border-radius: var(--obs-r-sm); background: var(--obs-bg1); overflow: hidden; }',
		'.sm-wrap .obs-ws-log-details > summary { display: flex; align-items: center; gap: 6px; padding: 6px 10px; font-size: var(--obs-text-xs); font-weight: 600; color: var(--obs-text2); cursor: pointer; user-select: none; }',
		'.sm-wrap .obs-ws-log { min-height: 220px; max-height: 460px; resize: vertical; overflow: auto; margin: 0; padding: 8px 10px; border-top: 1px solid var(--obs-line); background: var(--obs-bg0); color: var(--obs-text2); font-size: var(--obs-text-xs); line-height: 1.45; white-space: pre-wrap; word-break: break-word; }',
		'.sm-wrap .obs-ws-job-result { flex-direction: column; align-items: stretch; gap: 8px; min-width: 0; }',
		'.sm-wrap .obs-ws-job-result .obs-px-code-block { max-height: 360px; overflow: auto; }',

		/* WARP Scout Hero Best Endpoint Card */
		'.sm-wrap .obs-ws-hero { border-left: 3px solid var(--obs-cyan); border-top: 2px solid var(--obs-cyan); background: color-mix(in srgb, var(--obs-cyan) 4%, var(--obs-bg1)); overflow: hidden; }',
		'.sm-wrap .obs-ws-hero-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 12px; }',
		'.sm-wrap .obs-ws-hero-title { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; min-width: 0; }',
		'.sm-wrap .obs-ws-hero-ep { font-size: var(--obs-text-lg); font-weight: 700; color: var(--obs-text); overflow-wrap: anywhere; }',
		'.sm-wrap .obs-ws-hero-loc { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: var(--obs-text-xs); color: var(--obs-text2); }',
		'.sm-wrap .obs-ws-hero-sep { color: var(--obs-text3); }',
		'.sm-wrap .obs-ws-hero-body { padding: var(--obs-pad-card-y) var(--obs-pad-card-x); display: flex; flex-direction: column; gap: var(--obs-gap-sm); }',
		'.sm-wrap .obs-ws-hero-metrics { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--obs-gap-sm); }',
		'.sm-wrap .obs-ws-hero-metric { display: flex; flex-direction: column; gap: 3px; padding: 8px 10px; border: 1px solid var(--obs-line); border-radius: var(--obs-r-sm); background: var(--obs-bg2); min-width: 0; }',
		'.sm-wrap .obs-ws-hero-val { font-size: var(--obs-text-lg); font-weight: 700; color: var(--obs-text); font-variant-numeric: tabular-nums; }',
		'.sm-wrap .obs-ws-hero-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; }',

		/* WARP Scout Results Logbook Table */
		'.sm-wrap .obs-ws-results-panel { min-width: 0; overflow: hidden; }',
		'.sm-wrap .obs-ws-results-toolbar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--obs-gap-sm); }',
		'.sm-wrap .obs-ws-filter-chips { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }',
		'.sm-wrap .obs-ws-results-controls { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; flex: 1 1 260px; justify-content: flex-end; min-width: 0; }',
		'.sm-wrap .obs-ws-results-controls > input.obs-inp { flex: 1 1 180px; min-width: 140px; max-width: 280px; }',
		'.sm-wrap .obs-ws-results-controls > select.obs-inp { flex: 0 1 auto; min-width: 150px; }',
		'.sm-wrap .obs-ws-results-wrap { overflow-x: auto; max-height: 620px; }',
		'.sm-wrap .obs-ws-results { min-width: 720px; width: 100%; }',
		'.sm-wrap .obs-ws-results td { vertical-align: middle; }',
		'.sm-wrap .obs-ws-result-row { cursor: pointer; transition: background-color .12s ease; }',
		'.sm-wrap .obs-ws-result-row:hover { background: var(--obs-row-hover); }',
		'.sm-wrap .obs-ws-result-row.is-selected { background: var(--sm-accent-subtle) !important; }',
		'.sm-wrap .obs-ws-result-row.is-selected td:first-child { box-shadow: inset 3px 0 0 0 var(--obs-cyan); }',
		'.sm-wrap .obs-ws-row-badges { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; margin-top: 3px; }',
		'.sm-wrap .obs-ws-row-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; }',
		'.sm-wrap .obs-ws-ping-ok { color: var(--obs-mint); }',
		'.sm-wrap .obs-ws-ping-warn { color: var(--obs-amber); }',
		'.sm-wrap .obs-ws-ping-crit { color: var(--obs-red); }',
		'.sm-wrap .obs-ws-ping-sep { color: var(--obs-text3); }',

		/* WARP Scout DPI Tools, Probe, History & Account */
		'.sm-wrap .obs-ws-finder-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--obs-gap); align-items: start; }',
		'.sm-wrap .obs-ws-finder, .sm-wrap .obs-ws-probe-card { min-width: 0; overflow: hidden; }',
		'.sm-wrap .obs-ws-history-list { display: flex; flex-direction: column; gap: var(--obs-gap-sm); }',
		'.sm-wrap .obs-ws-history-item { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--obs-gap-sm) var(--obs-gap); padding: 10px 12px; background: var(--obs-bg2); }',
		'.sm-wrap .obs-ws-history-main { display: flex; flex-direction: column; gap: 5px; min-width: 0; flex: 1 1 280px; }',
		'.sm-wrap .obs-ws-history-head { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: var(--obs-text-sm); color: var(--obs-text); }',
		'.sm-wrap .obs-ws-history-best { font-size: var(--obs-text-xs); color: var(--obs-text); overflow-wrap: anywhere; }',
		'.sm-wrap .obs-ws-history-ping { font-weight: 600; }',
		'.sm-wrap .obs-ws-history-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; flex: 0 0 auto; }',
		'.sm-wrap .obs-ws-profile-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr)); gap: var(--obs-gap-sm); }',
		'.sm-wrap .obs-ws-profile { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border: 1px solid var(--obs-line); border-radius: var(--obs-r-sm); background: var(--obs-bg2); min-width: 0; overflow-wrap: anywhere; }',
		'.sm-wrap .obs-ws-profile-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font-size: var(--obs-text-sm); color: var(--obs-text); }',
		'.sm-wrap .obs-ws-status-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--obs-gap-sm); min-width: 0; }',
		'.sm-wrap .obs-ws-status-grid > div { min-width: 0; overflow-wrap: anywhere; background: var(--obs-bg2); border: 1px solid var(--obs-line); border-radius: var(--obs-r-sm); padding: 8px 10px; display: flex; flex-direction: column; gap: 4px; }',
		'.sm-wrap .obs-ws-arch { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }',

		'@media (max-width: 1050px) { .sm-wrap .obs-ws-form-grid-4, .xui-modal-backdrop .obs-ws-form-grid-4 { grid-template-columns: repeat(2, minmax(0, 1fr)); } }',
		'@media (max-width: 900px) { .sm-wrap .obs-ws-finder-grid { grid-template-columns: minmax(0, 1fr); } }',
		'@media (max-width: 850px) {',
		'  .sm-wrap .obs-vpn-meta-grid, .sm-wrap .obs-vpn-form-grid, .xui-modal-backdrop .obs-vpn-form-grid, .sm-wrap .obs-ws-form-grid, .xui-modal-backdrop .obs-ws-form-grid, .sm-wrap .obs-ws-status-grid, .sm-wrap .obs-ws-onboarding-grid { grid-template-columns: minmax(0, 1fr); }',
		'  .sm-wrap .obs-ws-hero-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }',
		'}',
		'@media (max-width: 640px) {',
		'  .sm-wrap .obs-vpn-head-right { align-items: flex-start; width: 100%; }',
		'  .sm-wrap .obs-vpn-quick-actions { justify-content: flex-start; }',
		'  .sm-wrap .obs-vpn-search-wrap { flex: 1 1 100%; min-width: 0; }',
		'  .sm-wrap .obs-ws-bar-meta { margin-left: 0; }',
		'  .sm-wrap .obs-ws-form-grid-4, .xui-modal-backdrop .obs-ws-form-grid-4 { grid-template-columns: minmax(0, 1fr); }',
		'  .sm-wrap .obs-ws-results-controls { justify-content: flex-start; width: 100%; }',
		'  .sm-wrap .obs-ws-results-controls > input.obs-inp, .sm-wrap .obs-ws-results-controls > select.obs-inp { max-width: none; min-width: 0; flex: 1 1 140px; }',
		'  .xui-modal-backdrop .obs-vpn-awg-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }',
		'  .xui-modal-backdrop .obs-vpn-awg-grid-extended { grid-template-columns: minmax(0, 1fr); }',
		'}',

		/* ---------- Observatory Responsive & Animation Controls ---------- */
		'@media (max-width: 1100px) {',
		'  .sm-wrap .obs-grid-overview { grid-template-columns: minmax(0, 1fr); }',
		'  .sm-wrap .obs-topo-grid { grid-template-columns: minmax(0, 1fr); }',
		'  .sm-wrap .obs-topo-canvas { min-height: 420px; }',
		'}',
		'@media (max-width: 900px) {',
		'  .sm-wrap .obs-settings-grid { grid-template-columns: minmax(0, 1fr); }',
		'  .sm-wrap .obs-kv { flex-wrap: wrap; }',
		'}',
		'@media (max-width: 640px) {',
		'  .sm-wrap .obs-luci-bar .obs-luci-right span.hide-m { display: none; }',
		'  .sm-wrap .obs-header-stats { gap: 14px; }',
		'  .sm-wrap .obs-kpi .v { font-size: var(--obs-text-xl); }',
		'  .sm-wrap .obs-main { padding: 12px 10px 22px; }',
		'  .sm-wrap .obs-bar-row .bl { flex-basis: 70px; }',
		'}',
		'html.obs-anim-off .sm-wrap *, html.obs-anim-off .sm-wrap *::before, html.obs-anim-off .sm-wrap *::after,',
		'body.obs-anim-off .sm-wrap *, body.obs-anim-off .sm-wrap *::before, body.obs-anim-off .sm-wrap *::after,',
		'.obs-anim-off .obs-edge, .obs-anim-off .obs-ring, .obs-anim-off .obs-ticker-track, .obs-anim-off .obs-brand-mark .obs-star-main, .obs-anim-off .obs-live-badge i {',
		'  animation: none !important; transition: none !important;',
		'}',

		/* ---------- Embedded Wrapper & Legacy .sm-* Components (Observatory-tokenized) ---------- */
		'.sm-wrap[data-sm-theme]:not(.obs-fullscreen) { background: var(--obs-bg0); padding: 12px 14px; border-radius: var(--obs-r); border: 1px solid var(--obs-line); }',
		'.sm-wrap[data-sm-theme] .cbi-tabmenu > li > a { color: var(--obs-text2); background: var(--obs-bg0); border-color: var(--obs-line2); }',
		'.sm-wrap[data-sm-theme] .cbi-tabmenu > li.cbi-tab > a { color: var(--obs-cyan); background: var(--obs-bg1); border-color: var(--obs-line2); border-bottom-color: var(--obs-bg1); font-weight: 600; }',

		/* Root Container & Typography Hierarchy */
		'.sm-wrap { font-family: var(--obs-sans); color: var(--obs-text); font-size: var(--obs-text-md); max-width: 100%; overflow-x: clip; }',
		'.sm-wrap *, .sm-wrap *::before, .sm-wrap *::after { box-sizing: border-box; }',
		'.sm-wrap .sm-mono { font-family: var(--obs-mono); font-variant-numeric: tabular-nums; }',
		'.sm-wrap .sm-sec-title { font-family: var(--obs-sans); font-size: var(--obs-text-lg); font-weight: 700; letter-spacing: 0.03em; line-height: 1.3; color: var(--obs-text); margin: 0; }',
		'.sm-wrap .sm-panel-title { font-family: var(--obs-sans); font-size: var(--obs-text-sm); font-weight: 600; letter-spacing: 0.03em; text-transform: none; color: var(--obs-text2); display: flex; align-items: center; gap: var(--sm-space-2); }',
		'.sm-wrap .sm-label, .sm-wrap .sm-kpi-title { font-family: var(--obs-sans); font-size: var(--obs-text-xs); text-transform: none; letter-spacing: 0.04em; color: var(--obs-text3); font-weight: 600; }',
		'.sm-wrap .sm-kpi-title { margin-bottom: 6px; display: flex; justify-content: space-between; gap: var(--sm-space-2); }',
		'.sm-wrap .sm-kpi-main { font-family: var(--obs-sans); font-size: var(--obs-text-xl); font-weight: 700; color: var(--obs-text); font-variant-numeric: tabular-nums; margin-bottom: var(--sm-space-1); display: flex; flex-wrap: wrap; gap: 10px; align-items: baseline; }',
		'.sm-wrap .sm-caption, .sm-wrap .sm-kpi-sub, .sm-wrap .sm-field-hint { font-size: var(--obs-text-xs); color: var(--obs-text2); }',
		'.sm-wrap .sm-field-hint { margin-top: 3px; }',

		/* Semantic Text Helpers */
		'.sm-wrap .sm-text-rx { color: var(--obs-cyan); }',
		'.sm-wrap .sm-text-tx { color: var(--obs-mint); }',
		'.sm-wrap .sm-text-ok { color: var(--obs-mint); }',
		'.sm-wrap .sm-text-warn { color: var(--obs-amber); }',
		'.sm-wrap .sm-text-err { color: var(--obs-red); }',
		'.sm-wrap .sm-text-info { color: var(--obs-cyan); }',
		'.sm-wrap .sm-text-violet { color: var(--obs-magenta); }',
		'.sm-wrap .sm-text-muted { color: var(--obs-text3); }',
		'.sm-wrap .sm-text-accent { color: var(--obs-cyan); }',

		/* Topbar & Actions */
		'.sm-wrap .sm-topbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: var(--obs-gap); }',
		'.sm-wrap .sm-meta { font-size: var(--obs-text-sm); color: var(--obs-text2); display: flex; flex-wrap: wrap; align-items: center; gap: var(--sm-space-2); }',
		'.sm-wrap .sm-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }',

		/* Legacy Badges -> Observatory Pills */
		'.sm-wrap .sm-badge { display: inline-flex; align-items: center; gap: var(--sm-space-1); padding: 2px 8px; border-radius: 999px; font-family: var(--obs-sans); font-size: var(--obs-text-xs); font-weight: 700; letter-spacing: 0.03em; text-transform: none; border: 1px solid var(--obs-line2); background: var(--obs-bg3); color: var(--obs-text2); white-space: nowrap; line-height: 1.35; box-shadow: none; }',
		'.sm-wrap .sm-badge.ok { border-color: var(--sm-success-border); background: var(--sm-success-bg); color: var(--obs-mint); }',
		'.sm-wrap .sm-badge.info { border-color: var(--sm-info-border); background: var(--sm-info-bg); color: var(--obs-cyan); }',
		'.sm-wrap .sm-badge.warn { border-color: var(--sm-warning-border); background: var(--sm-warning-bg); color: var(--obs-amber); }',
		'.sm-wrap .sm-badge.err { border-color: var(--sm-danger-border); background: var(--sm-danger-bg); color: var(--obs-red); }',
		'.sm-wrap .sm-badge.violet { border-color: var(--sm-violet-border); background: var(--sm-violet-bg); color: var(--obs-magenta); }',
		'.sm-wrap .sm-badge.muted, .sm-wrap .sm-badge.unknown { border-color: var(--obs-line); background: var(--obs-bg3); color: var(--obs-text3); }',
		'.sm-wrap .sm-badge.icmp { border-color: var(--sm-warning-border); background: var(--sm-warning-bg); color: var(--obs-amber); }',
		'.sm-wrap .sm-badge.xs { padding: 1px 6px; font-size: var(--obs-text-2xs); }',

		/* Unified Callout System & Banners */
		'.sm-wrap .sm-callout { display: flex; flex-direction: column; gap: var(--sm-space-2); padding: var(--obs-pad-card-y) var(--obs-pad-card-x); border-radius: var(--obs-r); border: 1px solid var(--obs-line); border-left-width: 3px; background: var(--obs-bg1); color: var(--obs-text); font-size: var(--obs-text-sm); box-shadow: none; }',
		'.sm-wrap .sm-callout.is-compact { padding: var(--sm-space-2) var(--sm-space-3); font-size: var(--obs-text-sm); gap: var(--sm-space-1); }',
		'.sm-wrap .sm-callout-main { display: flex; align-items: flex-start; gap: var(--sm-space-2); flex-wrap: wrap; }',
		'.sm-wrap .sm-callout-tag { display: inline-flex; align-items: center; gap: 4px; padding: 2px 6px; border-radius: 3px; font-family: var(--obs-sans); font-size: var(--obs-text-2xs); font-weight: 700; letter-spacing: 0.04em; text-transform: none; white-space: nowrap; flex-shrink: 0; border: 1px solid currentColor; line-height: 1.4; }',
		'.sm-wrap .sm-callout-content { flex: 1 1 200px; min-width: 0; display: flex; flex-direction: column; gap: 3px; }',
		'.sm-wrap .sm-callout-title { font-weight: 600; font-size: var(--obs-text-sm); color: var(--obs-text); }',
		'.sm-wrap .sm-callout-body { font-size: var(--obs-text-sm); color: var(--obs-text2); line-height: 1.45; }',
		'.sm-wrap .sm-callout.is-compact .sm-callout-body { font-size: var(--obs-text-sm); }',
		'.sm-wrap .sm-callout-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sm-space-2); margin-top: 2px; }',
		'.sm-wrap .sm-callout.is-note { border-color: var(--obs-line); border-left-color: var(--obs-text3); background: var(--obs-bg1); }',
		'.sm-wrap .sm-callout.is-note .sm-callout-tag { color: var(--obs-text3); }',
		'.sm-wrap .sm-callout.is-info { border-color: var(--sm-info-border); border-left-color: var(--obs-cyan); background: var(--sm-info-bg); }',
		'.sm-wrap .sm-callout.is-info .sm-callout-tag { color: var(--obs-cyan); }',
		'.sm-wrap .sm-callout.is-tip { border-color: var(--sm-success-border); border-left-color: var(--obs-mint); background: var(--sm-success-bg); }',
		'.sm-wrap .sm-callout.is-tip .sm-callout-tag { color: var(--obs-mint); }',
		'.sm-wrap .sm-callout.is-warning { border-color: var(--sm-warning-border); border-left-color: var(--obs-amber); background: var(--sm-warning-bg); }',
		'.sm-wrap .sm-callout.is-warning .sm-callout-tag { color: var(--obs-amber); }',
		'.sm-wrap .sm-callout.is-error { border-color: var(--sm-danger-border); border-left-color: var(--obs-red); background: var(--sm-danger-bg); }',
		'.sm-wrap .sm-callout.is-error .sm-callout-tag { color: var(--obs-red); }',
		'.sm-wrap .sm-info-note { padding: var(--sm-space-2) var(--sm-space-3); border-radius: var(--obs-r); background: var(--sm-info-bg); border: 1px solid var(--sm-info-border); border-left: 3px solid var(--obs-cyan); font-size: var(--obs-text-sm); color: var(--obs-text); line-height: 1.45; }',
		'.sm-wrap .sm-banner { padding: var(--sm-space-2) var(--sm-space-3); border-radius: var(--obs-r); border: 1px solid var(--obs-line); border-left: 3px solid var(--obs-line2); background: var(--obs-bg1); color: var(--obs-text); font-size: var(--obs-text-sm); line-height: 1.45; }',
		'.sm-wrap .sm-banner.warn { border-color: var(--sm-warning-border); border-left-color: var(--obs-amber); background: var(--sm-warning-bg); }',
		'.sm-wrap .sm-banner.err { border-color: var(--sm-danger-border); border-left-color: var(--obs-red); background: var(--sm-danger-bg); }',
		'.sm-wrap .sm-banner.info { border-color: var(--sm-info-border); border-left-color: var(--obs-cyan); background: var(--sm-info-bg); }',
		'.sm-wrap .sm-banner.ok { border-color: var(--sm-success-border); border-left-color: var(--obs-mint); background: var(--sm-success-bg); }',

		/* Empty / Loading / Disabled / Error State Box */
		'.sm-wrap .sm-state-box { display: flex; flex-direction: column; align-items: flex-start; gap: var(--sm-space-2); padding: var(--sm-space-4); border: 1px dashed var(--obs-line2); border-radius: var(--obs-r); background: var(--obs-bg1); color: var(--obs-text); }',
		'.sm-wrap .sm-state-box.is-compact { padding: var(--sm-space-3); gap: var(--sm-space-1); }',
		'.sm-wrap .sm-state-tag { display: inline-flex; align-items: center; gap: 4px; padding: 2px 6px; border-radius: 3px; font-family: var(--obs-sans); font-size: var(--obs-text-xs); font-weight: 700; letter-spacing: 0.04em; text-transform: none; border: 1px solid var(--obs-line2); background: var(--obs-bg2); color: var(--obs-text2); }',
		'.sm-wrap .sm-state-title { font-size: var(--obs-text-md); font-weight: 600; color: var(--obs-text); }',
		'.sm-wrap .sm-state-body { font-size: var(--obs-text-sm); color: var(--obs-text2); line-height: 1.45; }',
		'.sm-wrap .sm-state-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sm-space-2); margin-top: var(--sm-space-1); }',
		'.sm-wrap .sm-state-box.is-loading { border-color: var(--sm-info-border); }',
		'.sm-wrap .sm-state-box.is-loading .sm-state-tag { border-color: var(--sm-info-border); background: var(--sm-info-bg); color: var(--obs-cyan); }',
		'.sm-wrap .sm-state-box.is-empty .sm-state-tag { border-color: var(--obs-line2); background: var(--obs-bg3); color: var(--obs-text3); }',
		'.sm-wrap .sm-state-box.is-disabled { border-color: var(--sm-warning-border); }',
		'.sm-wrap .sm-state-box.is-disabled .sm-state-tag { border-color: var(--sm-warning-border); background: var(--sm-warning-bg); color: var(--obs-amber); }',
		'.sm-wrap .sm-state-box.is-error { border-style: solid; border-color: var(--sm-danger-border); background: var(--sm-danger-bg); }',
		'.sm-wrap .sm-state-box.is-error .sm-state-tag { border-color: var(--sm-danger-border); background: var(--sm-danger-bg); color: var(--obs-red); }',

		/* Canvas Overlay Note */
		'.sm-wrap .sm-canvas-note { position: absolute; left: 10px; top: 10px; background: var(--obs-bg2); border: 1px solid var(--obs-line2); border-radius: 6px; padding: 6px 10px; font-family: var(--obs-sans); font-size: var(--obs-text-sm); color: var(--obs-text); display: flex; align-items: center; gap: var(--sm-space-2); z-index: 15; box-shadow: none; }',

		/* Legacy Cards & KPI Grids -> Observatory Tokens */
		'.sm-wrap .sm-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--obs-gap-sm); margin-bottom: var(--obs-gap); }',
		'.sm-wrap .sm-kpis-5 { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: var(--obs-gap-sm); margin-bottom: var(--obs-gap); }',
		'@media (max-width: 1200px) { .sm-wrap .sm-kpis-5 { grid-template-columns: repeat(3, minmax(0, 1fr)); } }',
		'@media (max-width: 1050px) { .sm-wrap .sm-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); } }',
		'@media (max-width: 650px) { .sm-wrap .sm-kpis, .sm-wrap .sm-kpis-5 { grid-template-columns: 1fr; } }',
		'.sm-wrap .sm-card, .sm-wrap .sm-kpi-card { background: var(--obs-bg1); background-image: none; border: 1px solid var(--obs-line); border-radius: var(--obs-r); padding: var(--obs-pad-card-y) var(--obs-pad-card-x); position: relative; overflow: hidden; box-shadow: none; color: var(--obs-text); }',
		'.sm-wrap .sm-card-header { display: flex; align-items: center; justify-content: space-between; gap: 10px 12px; padding: var(--obs-pad-head-y) var(--obs-pad-head-x); margin: calc(var(--obs-pad-card-y) * -1) calc(var(--obs-pad-card-x) * -1) var(--obs-gap); border-bottom: 1px solid var(--obs-line); background: var(--obs-bg1); background-image: none; font-family: var(--obs-sans); font-size: var(--obs-text-sm); font-weight: 600; letter-spacing: 0.03em; text-transform: none; color: var(--obs-text2); box-shadow: none; }',
		'.sm-wrap .sm-kpi-card::after { content: ""; position: absolute; inset: 0; background: radial-gradient(220px 90px at 90% -30%, var(--obs-kpi-glow, transparent), transparent 70%); pointer-events: none; }',

		/* LuCI Tabmenu */
		'.sm-wrap .cbi-tabmenu { margin-bottom: 14px; }',

		/* DNS Tab Layout & Controls */
		'.sm-wrap .sm-dns-chart-box { position: relative; width: 100%; height: 210px; padding: 6px var(--sm-space-2); }',
		'.sm-wrap .sm-dns-split { display: grid; grid-template-columns: 1.25fr 1fr; gap: var(--obs-gap); margin-bottom: var(--obs-gap); }',
		'.sm-wrap .sm-dns-analytics-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--obs-gap); margin-bottom: var(--obs-gap); }',
		'@media (max-width: 1080px) { .sm-wrap .sm-dns-split, .sm-wrap .sm-dns-analytics-3 { grid-template-columns: 1fr; } }',
		'.sm-wrap .sm-dns-chip-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; padding: 7px var(--obs-pad-head-x); border-bottom: 1px solid var(--obs-line); background: var(--obs-bg2); }',
		'.sm-wrap .sm-chip { display: inline-flex; align-items: center; gap: var(--sm-space-1); padding: 4px 11px; border-radius: 999px; font-family: var(--obs-sans); font-size: var(--obs-text-sm); font-weight: 600; letter-spacing: 0.02em; border: 1px solid var(--obs-line2); background: var(--obs-bg2); background-image: none; box-shadow: none; color: var(--obs-text2); cursor: pointer; user-select: none; white-space: nowrap; transition: border-color 0.12s ease, background-color 0.12s ease, color 0.12s ease; }',
		'.sm-wrap .sm-chip:hover { border-color: var(--obs-cyan); color: var(--obs-text); }',
		'.sm-wrap .sm-chip.active, .sm-wrap .sm-chip.is-active { background: var(--sm-accent-subtle); border-color: var(--obs-cyan); color: var(--obs-cyan); font-weight: 600; }',
		'.sm-wrap .sm-chip.ok.active, .sm-wrap .sm-chip.ok.is-active { background: var(--sm-success-bg); border-color: var(--obs-mint); color: var(--obs-mint); }',
		'.sm-wrap .sm-chip.warn.active, .sm-wrap .sm-chip.warn.is-active { background: var(--sm-warning-bg); border-color: var(--obs-amber); color: var(--obs-amber); }',
		'.sm-wrap .sm-chip.err.active, .sm-wrap .sm-chip.err.is-active { background: var(--sm-danger-bg); border-color: var(--obs-red); color: var(--obs-red); }',
		'.sm-wrap .sm-chip.muted.active, .sm-wrap .sm-chip.muted.is-active { background: var(--obs-bg3); border-color: var(--obs-line2); color: var(--obs-text); }',
		'.sm-wrap .sm-dns-table-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; max-width: 100%; max-height: 540px; overflow-y: auto; }',
		'.sm-wrap .sm-dns-table th { padding: var(--obs-pad-cell-y) var(--obs-pad-cell-x); font-size: var(--obs-text-xs); }',
		'.sm-wrap .sm-dns-table td { padding: var(--obs-pad-cell-y) var(--obs-pad-cell-x); height: 28px; font-size: var(--obs-text-sm); line-height: 1.25; white-space: nowrap; vertical-align: middle; }',
		'.sm-wrap .sm-dns-row { cursor: pointer; }',
		'.sm-wrap .sm-dns-row.expanded td { background: var(--sm-accent-subtle); }',
		'.sm-wrap .sm-dns-detail-row td { padding: var(--sm-space-2) 14px; white-space: normal; background: var(--obs-bg2); border-bottom: 1px solid var(--obs-line); font-size: var(--obs-text-sm); height: auto; }',
		'.sm-wrap .sm-dns-pager { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sm-space-2); padding: var(--sm-space-2) 14px; border-top: 1px solid var(--obs-line); font-size: var(--obs-text-sm); background: var(--obs-bg2); }',
		'.sm-wrap .sm-dns-top-row { display: flex; align-items: center; gap: var(--sm-space-2); margin-bottom: 5px; font-size: var(--obs-text-sm); cursor: pointer; padding: 2px var(--sm-space-1); border-radius: 4px; }',
		'.sm-wrap .sm-dns-top-row:hover { background: var(--sm-accent-subtle); }',
		'.sm-wrap .sm-dns-top-row.active { background: var(--sm-accent-subtle); font-weight: 600; }',

		/* Panels & Grids */
		'.sm-wrap .sm-panel, .sm-wrap .sm-panel.cbi-section { background: var(--obs-bg1); background-image: none; border: 1px solid var(--obs-line); border-radius: var(--obs-r); margin-bottom: var(--obs-gap); padding: 0; overflow: hidden; box-shadow: none; }',
		'.sm-wrap .sm-panel-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sm-space-2); padding: var(--obs-pad-head-y) var(--obs-pad-head-x); background: var(--obs-bg1); border-bottom: 1px solid var(--obs-line); }',
		'.sm-wrap .sm-panel-body { padding: var(--obs-pad-card-y) var(--obs-pad-card-x); }',
		'.sm-wrap .sm-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--obs-gap); margin-bottom: var(--obs-gap); }',
		'.sm-wrap .sm-grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--obs-gap); }',
		'@media (max-width: 960px) { .sm-wrap .sm-grid-2, .sm-wrap .sm-grid-3 { grid-template-columns: 1fr; } }',

		/* Uplinks & History */
		'.sm-wrap .sm-uplink-strip { display: grid; grid-template-columns: repeat(auto-fit, minmax(225px, 1fr)); gap: var(--obs-gap-sm); padding: var(--obs-pad-head-y) var(--obs-pad-head-x); }',
		'.sm-wrap .sm-uplink-card { border: 1px solid var(--obs-line); border-radius: var(--obs-r); padding: var(--sm-space-2) 10px; background: var(--obs-bg2); display: flex; flex-direction: column; gap: var(--sm-space-1); }',
		'.sm-wrap .sm-uplink-card.warn { border-color: var(--sm-warning-border); }',
		'.sm-wrap .sm-uplink-card.err { border-color: var(--sm-danger-border); }',
		'.sm-wrap .sm-history-chart-box { position: relative; width: 100%; height: 185px; padding: 6px var(--sm-space-2); }',
		'.sm-wrap .sm-history-summary { display: flex; flex-wrap: wrap; gap: var(--sm-space-3); align-items: center; padding: var(--sm-space-2) 14px; border-bottom: 1px solid var(--obs-line); font-size: var(--obs-text-sm); }',

		/* Clients List */
		'.sm-wrap .sm-client-item { padding: 7px 0; border-bottom: 1px dashed var(--obs-line); }',
		'.sm-wrap .sm-client-item:last-child { border-bottom: none; }',
		'.sm-wrap .sm-client-main-row { display: grid; grid-template-columns: 165px minmax(80px, 1fr) 145px auto; align-items: center; gap: 10px; }',
		'@media (max-width: 600px) { .sm-wrap .sm-client-main-row { grid-template-columns: 1fr auto; gap: 6px; } .sm-wrap .sm-client-main-row .sm-bar-track { grid-column: 1 / -1; order: 4; } }',
		'.sm-wrap .sm-client-meta-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sm-space-1); margin-top: 5px; }',
		'.sm-wrap .sm-client-uplinks { display: flex; flex-wrap: wrap; gap: var(--sm-space-1); margin-top: 3px; }',

		/* Topology Toolbar & Segmented Controls */
		'.sm-wrap .sm-topo-head { display: flex; flex-direction: column; gap: var(--sm-space-2); padding: var(--obs-pad-head-y) var(--obs-pad-head-x); background: var(--obs-bg1); border-bottom: 1px solid var(--obs-line); margin: 0; }',
		'.sm-wrap .sm-topo-head-top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sm-space-2); }',
		'.sm-wrap .sm-topo-head-primary { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }',
		'.sm-wrap .sm-topo-mobile-toggle { display: none !important; }',
		'.sm-wrap .sm-topo-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sm-space-2); }',
		'.sm-wrap .sm-ctrl-group { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 5px; padding: var(--sm-space-1) var(--sm-space-2); background: var(--obs-bg2); border: 1px solid var(--obs-line2); border-radius: 6px; }',
		'.sm-wrap .sm-ctrl-group-title { font-family: var(--obs-sans); font-size: var(--obs-text-xs); font-weight: 700; text-transform: none; letter-spacing: 0.03em; color: var(--obs-text3); margin-right: 3px; user-select: none; white-space: nowrap; }',
		'.sm-wrap .sm-ctrl-sep { width: 1px; height: 16px; background: var(--obs-line2); margin: 0 2px; }',
		'.sm-wrap .sm-seg-group { display: inline-flex; flex-wrap: wrap; align-items: center; border: 1px solid var(--obs-line2); border-radius: 6px; overflow: hidden; background: var(--obs-bg2); }',
		'.sm-wrap .sm-seg-btn, .sm-wrap .btn.cbi-button.sm-seg-btn { border: none !important; border-right: 1px solid var(--obs-line2) !important; border-radius: 0 !important; margin: 0 !important; box-shadow: none !important; background: transparent !important; background-image: none !important; color: var(--obs-text2) !important; font-family: var(--obs-sans); font-size: var(--obs-text-sm); }',
		'.sm-wrap .sm-seg-btn:hover, .sm-wrap .btn.cbi-button.sm-seg-btn:hover { background: var(--obs-bg3) !important; color: var(--obs-text) !important; }',
		'.sm-wrap .sm-seg-btn.active, .sm-wrap .sm-seg-btn.is-active, .sm-wrap .btn.cbi-button.sm-seg-btn.active, .sm-wrap .btn.cbi-button.sm-seg-btn.is-active { background: var(--sm-accent-subtle) !important; color: var(--obs-cyan) !important; font-weight: 600 !important; }',
		'.sm-wrap .sm-seg-btn:last-child, .sm-wrap .btn.cbi-button.sm-seg-btn:last-child { border-right: none !important; }',
		'.sm-wrap .sm-topo-a11y-bar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 6px 10px; background: var(--obs-bg2); border-bottom: 1px solid var(--obs-line); font-size: var(--obs-text-sm); }',

		/* Charts Grid, Config & Legend */
		'.sm-wrap .sm-charts-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sm-space-2); margin-bottom: 10px; }',
		'.sm-wrap .sm-charts-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--obs-gap); margin-bottom: var(--obs-gap); }',
		'.sm-wrap .sm-charts-grid.cols-1 { grid-template-columns: 1fr; }',
		'.sm-wrap .sm-charts-grid.sm-tall .sm-chart-box { height: 340px; }',
		'@media (max-width: 1020px) { .sm-wrap .sm-charts-grid { grid-template-columns: 1fr; } }',
		'.sm-wrap .sm-chart-card { background: var(--obs-bg1); border: 1px solid var(--obs-line); border-radius: var(--obs-r); overflow: hidden; display: flex; flex-direction: column; box-shadow: none; }',
		'.sm-wrap .sm-chart-card .sm-panel-head { flex-direction: column; align-items: stretch; gap: 4px; }',
		'.sm-wrap .sm-chart-head-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; }',
		'.sm-wrap .sm-chart-head-sub { width: 100%; min-height: 18px; display: flex; align-items: center; gap: 6px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }',
		'.sm-wrap .sm-chart-card.sm-expanded { position: fixed; inset: 0; width: 100vw; height: 100vh; z-index: 9999; margin: 0; border-radius: 0; background: var(--obs-bg1); }',
		'.sm-wrap .sm-chart-card.sm-expanded .sm-chart-box { flex: 1; height: 0; min-height: 280px; }',
		'.sm-wrap .sm-chart-cfg { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; padding: 7px var(--sm-space-3); background: var(--obs-bg2); border-bottom: 1px solid var(--obs-line); font-size: var(--obs-text-sm); }',
		'.sm-wrap .sm-chart-cfg label { display: inline-flex; align-items: center; gap: var(--sm-space-1); color: var(--obs-text2); font-weight: 600; margin: 0; }',
		'.sm-wrap .sm-chart-cfg-group { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; }',
		'.sm-wrap .sm-chart-cfg-more { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; }',
		'.sm-wrap details.sm-chart-cfg-more > summary { display: inline-flex; align-items: center; cursor: pointer; font-family: var(--obs-sans); font-size: var(--obs-text-sm); font-weight: 600; color: var(--obs-text2); padding: 2px 7px; border: 1px solid var(--obs-line2); border-radius: 6px; background: var(--obs-bg1); list-style: none; user-select: none; }',
		'.sm-wrap details.sm-chart-cfg-more > summary::-webkit-details-marker { display: none; }',
		'.sm-wrap details.sm-chart-cfg-more[open] > summary { color: var(--obs-cyan); border-color: var(--obs-cyan); background: var(--sm-accent-subtle); }',
		'.sm-wrap details.sm-chart-cfg-more .sm-chart-cfg-more-body { display: inline-flex; flex-wrap: wrap; align-items: center; gap: var(--sm-space-2); }',
		'.sm-wrap .sm-chart-box { position: relative; width: 100%; height: 225px; min-height: 225px; flex: 1 1 auto; padding: 6px var(--sm-space-2); }',
		'.sm-wrap .sm-chart-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 6px var(--sm-space-3); font-family: var(--obs-sans); font-size: var(--obs-text-xs); color: var(--obs-text2); border-top: 1px solid var(--obs-line); background: var(--obs-bg2); margin-top: auto; }',
		'.sm-wrap .sm-chart-legend-item { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }',
		'.sm-wrap .sm-chart-legend-swatch { width: 10px; height: 3px; border-radius: 2px; display: inline-block; flex-shrink: 0; }',
		'.sm-wrap .sm-chart-hover { position: absolute; pointer-events: none; background: var(--obs-bg2); border: 1px solid var(--obs-line2); border-radius: 6px; padding: 6px 9px; font-family: var(--obs-sans); font-size: var(--obs-text-sm); color: var(--obs-text); box-shadow: var(--obs-shadow); z-index: 16; display: none; white-space: nowrap; }',

		/* Column Picker Popover */
		'.sm-wrap .sm-panel.sm-panel-pop { overflow: visible !important; position: relative; z-index: 20; }',
		'.sm-wrap .sm-panel.sm-panel-pop > .sm-panel-head { border-radius: var(--obs-r) var(--obs-r) 0 0; overflow: visible !important; position: relative; z-index: 21; }',
		'.sm-wrap .sm-panel.sm-panel-pop > .sm-table-wrap { border-radius: 0 0 var(--obs-r) var(--obs-r); }',
		'.sm-wrap .sm-col-picker-wrap { position: relative; display: inline-flex; align-items: center; }',
		'.sm-wrap .sm-col-popover { position: absolute; right: 0; top: calc(100% + 5px); z-index: 999; min-width: 235px; max-width: 290px; max-height: 480px; overflow-y: auto; background: var(--obs-bg2); color: var(--obs-text); border: 1px solid var(--obs-line2); border-radius: var(--obs-r); box-shadow: var(--obs-shadow); padding: var(--sm-space-2) 10px; font-weight: 400; text-align: left; }',
		'.sm-wrap .sm-col-pop-head { display: flex; align-items: center; justify-content: space-between; gap: var(--sm-space-2); padding-bottom: 6px; margin-bottom: 6px; border-bottom: 1px solid var(--obs-line); font-size: var(--obs-text-sm); font-weight: 600; }',
		'.sm-wrap .sm-col-pop-item { display: flex; align-items: center; gap: 7px; padding: 3px var(--sm-space-1); border-radius: 4px; font-size: var(--obs-text-sm); cursor: pointer; user-select: none; margin: 0; }',
		'.sm-wrap .sm-col-pop-item:hover { background: var(--sm-accent-subtle); }',
		'.sm-wrap .sm-col-pop-item.locked { opacity: 0.72; cursor: default; }',

		/* Shared Popovers */
		'.sm-wrap .sm-popover-wrap { position: relative; display: inline-flex; align-items: center; }',
		'.sm-wrap .sm-popover { display: none; position: absolute; right: 0; top: calc(100% + 6px); z-index: 999; min-width: 310px; max-width: min(440px, 92vw); max-height: 75vh; overflow-y: auto; background: var(--obs-bg2); color: var(--obs-text); border: 1px solid var(--obs-line2); border-radius: var(--obs-r); box-shadow: var(--obs-shadow-lg); padding: 10px 12px; font-size: var(--obs-text-sm); text-align: left; }',
		'.sm-wrap .sm-popover.open { display: block; }',
		'.sm-wrap .sm-popover-head { display: flex; align-items: center; justify-content: space-between; gap: var(--sm-space-2); padding-bottom: 8px; margin-bottom: 8px; border-bottom: 1px solid var(--obs-line); font-size: var(--obs-text-sm); font-weight: 700; color: var(--obs-text); }',
		'.sm-wrap .sm-popover-row { display: flex; align-items: center; justify-content: space-between; gap: var(--sm-space-2); padding: 5px 6px; border-radius: 6px; border: 1px solid transparent; transition: background-color 0.12s ease, border-color 0.12s ease; }',
		'.sm-wrap .sm-popover-row:hover { background: var(--obs-bg1); border-color: var(--obs-line); }',
		'.sm-wrap .sm-popover-sec-title { font-family: var(--obs-sans); font-size: var(--obs-text-xs); font-weight: 700; text-transform: none; letter-spacing: 0.04em; color: var(--obs-text3); margin: 8px 0 4px; }',

		/* Anomaly & Alert Strip */
		'.sm-wrap .sm-anomaly-strip { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 6px 10px; margin-bottom: var(--obs-gap); border: 1px solid var(--obs-line); border-radius: var(--obs-r); background: var(--obs-bg1); }',
		'.sm-wrap .sm-anomaly-pill { display: inline-flex; align-items: center; gap: 6px; padding: 3px 8px; border-radius: 6px; font-family: var(--obs-sans); font-size: var(--obs-text-xs); font-weight: 600; border: 1px solid var(--obs-line2); background: var(--obs-bg2); color: var(--obs-text); line-height: 1.35; }',
		'.sm-wrap .sm-anomaly-pill.err { border-color: var(--sm-danger-border); background: var(--sm-danger-bg); color: var(--obs-red); }',
		'.sm-wrap .sm-anomaly-pill.warn { border-color: var(--sm-warning-border); background: var(--sm-warning-bg); color: var(--obs-amber); }',
		'.sm-wrap .sm-anomaly-pill.info { border-color: var(--sm-info-border); background: var(--sm-info-bg); color: var(--obs-cyan); }',
		'.sm-wrap .sm-anomaly-pill.ok { border-color: var(--sm-success-border); background: var(--sm-success-bg); color: var(--obs-mint); }',
		'.sm-wrap .sm-anomaly-ack { display: inline-flex; align-items: center; justify-content: center; border: none; background: transparent; color: inherit; opacity: 0.72; cursor: pointer; padding: 0 3px; font-size: var(--obs-text-sm); line-height: 1; border-radius: 3px; }',
		'.sm-wrap .sm-anomaly-ack:hover { opacity: 1; background: var(--obs-row-hover); }',

		/* Keyboard Shortcuts Modal & Kbd Badges */
		'.sm-wrap .sm-kbd { display: inline-flex; align-items: center; justify-content: center; min-width: 20px; padding: 1px 6px; font-family: var(--obs-mono); font-size: var(--obs-text-xs); font-weight: 600; line-height: 1.4; color: var(--obs-text); background: var(--obs-bg2); border: 1px solid var(--obs-line2); border-radius: 4px; }',
		'.sm-wrap .sm-shortcut-backdrop { position: fixed; inset: 0; background: var(--obs-backdrop); z-index: 9995; display: flex; align-items: center; justify-content: center; padding: 16px; }',
		'.sm-wrap .sm-shortcut-modal { width: min(520px, 100%); max-height: 85vh; overflow-y: auto; background: var(--obs-bg1); color: var(--obs-text); border: 1px solid var(--obs-line2); border-radius: var(--obs-r); box-shadow: var(--obs-shadow-lg); padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }',
		'.sm-wrap .sm-shortcut-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 6px 8px; border-bottom: 1px solid var(--obs-line); font-size: var(--obs-text-sm); }',
		'.sm-wrap .sm-shortcut-row:last-child { border-bottom: none; }',

		/* Dashboard Layout & Variants */
		'.sm-wrap .sm-dash-toolbar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--sm-space-2); margin-bottom: var(--obs-gap); padding: 6px 10px; border-radius: var(--obs-r); background: var(--obs-bg1); border: 1px solid var(--obs-line); }',
		'.sm-wrap .sm-dash-customizer { margin-bottom: var(--sm-space-3); padding: 10px var(--sm-space-3); border-radius: var(--obs-r); background: var(--obs-bg1); border: 1px solid var(--obs-line2); box-shadow: none; }',
		'.sm-wrap .sm-cust-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 6px; margin-top: var(--sm-space-2); }',
		'.sm-wrap .sm-cust-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 5px var(--sm-space-2); border-radius: 6px; border: 1px solid var(--obs-line); background: var(--obs-bg2); cursor: grab; font-size: var(--obs-text-sm); }',
		'.sm-wrap .sm-cust-row.is-hidden { opacity: 0.55; }',
		'.sm-wrap .sm-dash-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--obs-gap); align-items: start; }',
		'.sm-wrap .sm-dash-sec.span-full { grid-column: 1 / -1; }',
		'.sm-wrap .sm-dash-sec.span-half { grid-column: span 1; }',
		'.sm-wrap .sm-dash-sec .sm-panel { margin-bottom: 0; }',
		'.sm-wrap .sm-dash-sec .sm-charts-grid { margin-bottom: 0; }',
		'.sm-wrap .sm-dash-collapsed-bar { display: flex; align-items: center; justify-content: space-between; padding: 7px var(--sm-space-3); border-radius: var(--obs-r); background: var(--obs-bg1); border: 1px solid var(--obs-line); font-size: var(--obs-text-sm); font-weight: 600; }',
		'.sm-wrap .sm-dash-modern .sm-panel, .sm-wrap .sm-dash-modern .sm-dash-toolbar, .sm-wrap .sm-dash-modern .sm-dash-collapsed-bar { border-radius: var(--obs-r); }',
		'.sm-wrap .sm-dash-modern .sm-kpi-card, .sm-wrap .sm-dash-modern .sm-card, .sm-wrap .sm-dash-modern .sm-chart-card, .sm-wrap .sm-dash-modern .sm-uplink-card { border-radius: var(--obs-r); }',
		'.sm-wrap .sm-dash-compact .sm-dash-grid { gap: var(--sm-space-2); }',
		'.sm-wrap .sm-dash-compact .sm-panel-head { padding: 5px 10px !important; }',
		'.sm-wrap .sm-dash-compact .sm-kpi-card, .sm-wrap .sm-dash-compact .sm-card { padding: 7px 10px; }',
		'.sm-wrap .sm-dash-compact .sm-table th, .sm-wrap .sm-dash-compact .sm-table td { padding: 4px 6px; font-size: var(--obs-text-xs); }',
		'@media (max-width: 1080px) { .sm-wrap .sm-dash-grid { grid-template-columns: minmax(0, 1fr); } .sm-wrap .sm-dash-sec.span-half { grid-column: 1 / -1; } }',

		/* Topology Canvas & Inspector */
		'.sm-wrap .sm-topo-split { display: flex; position: relative; min-height: 540px; }',
		'.sm-wrap .sm-topo-split.sm-tall { min-height: 760px; }',
		'.sm-wrap .sm-canvas-box { position: relative; flex: 1; height: 540px; background: var(--obs-bg0); overflow: hidden; }',
		'.sm-wrap .sm-topo-split.sm-tall .sm-canvas-box { height: 760px; }',
		'.sm-wrap .sm-inspector { width: 310px; flex-shrink: 0; border-left: 1px solid var(--obs-line); background: var(--obs-bg1); padding: var(--sm-space-3) 14px; overflow-y: auto; max-height: 540px; font-size: var(--obs-text-sm); }',
		'.sm-wrap .sm-topo-split.sm-tall .sm-inspector { max-height: 760px; }',
		'.sm-wrap .sm-panel.sm-expanded { position: fixed; inset: 0; width: 100vw; height: 100vh; z-index: 9999; margin: 0; border-radius: 0; display: flex; flex-direction: column; background: var(--obs-bg1); }',
		'.sm-wrap .sm-panel.sm-expanded .sm-topo-split { flex: 1; min-height: 0; height: 0; max-height: none; }',
		'.sm-wrap .sm-panel.sm-expanded .sm-canvas-box { height: 100%; }',
		'.sm-wrap .sm-panel.sm-expanded .sm-inspector { max-height: 100%; }',
		'@media (max-width: 980px) { .sm-wrap .sm-topo-split { flex-direction: column; } .sm-wrap .sm-inspector { width: 100%; border-left: none; border-top: 1px solid var(--obs-line); max-height: 320px; } }',
		'.sm-wrap .sm-insp-head { display: flex; justify-content: space-between; align-items: flex-start; gap: var(--sm-space-2); padding-bottom: var(--sm-space-2); margin-bottom: var(--sm-space-2); border-bottom: 1px solid var(--obs-line); }',
		'.sm-wrap .sm-insp-kv { display: flex; justify-content: space-between; gap: var(--sm-space-2); padding: 6px 0; border-bottom: 1px solid var(--obs-line); font-size: var(--obs-text-sm); }',
		'.sm-wrap .sm-insp-k { color: var(--obs-text3); font-family: var(--obs-sans); font-size: var(--obs-text-xs); text-transform: none; letter-spacing: 0.03em; flex-shrink: 0; }',
		'.sm-wrap .sm-insp-v { font-family: var(--obs-sans); font-weight: 500; text-align: right; word-break: break-all; color: var(--obs-text); font-variant-numeric: tabular-nums; }',
		'.sm-wrap .sm-canvas { width: 100%; height: 100%; display: block; touch-action: none; }',
		'.sm-wrap .sm-tooltip { position: absolute; pointer-events: none; background: var(--obs-bg2); border: 1px solid var(--obs-line2); border-radius: 6px; padding: var(--sm-space-2) 10px; font-family: var(--obs-sans); font-size: var(--obs-text-sm); color: var(--obs-text); box-shadow: var(--obs-shadow); z-index: 20; max-width: 300px; display: none; }',
		'.sm-wrap .sm-legend { position: absolute; left: 10px; bottom: 10px; background: var(--obs-bg2); border: 1px solid var(--obs-line2); border-radius: 6px; padding: var(--sm-space-1) 9px; font-family: var(--obs-sans); font-size: var(--obs-text-xs); color: var(--obs-text); display: flex; flex-wrap: wrap; align-items: center; gap: 10px; pointer-events: none; z-index: 10; }',
		'.sm-wrap .sm-legend-item { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }',
		'.sm-wrap .sm-legend-svg { flex-shrink: 0; display: inline-block; vertical-align: middle; }',
		'.sm-wrap .sm-sankey-note { position: absolute; left: 10px; bottom: 10px; background: var(--obs-bg2); border: 1px solid var(--obs-line2); border-radius: 6px; padding: var(--sm-space-1) 9px; font-family: var(--obs-sans); font-size: var(--obs-text-xs); color: var(--obs-text); display: flex; flex-wrap: wrap; align-items: center; gap: var(--sm-space-2); z-index: 12; box-shadow: none; }',
		'.sm-wrap .sm-sankey-actionbar { position: absolute; right: 10px; top: 10px; max-width: calc(100% - 20px); background: var(--obs-bg2); border: 1px solid var(--obs-line2); border-radius: var(--obs-r); padding: 6px 10px; font-family: var(--obs-sans); font-size: var(--obs-text-sm); color: var(--obs-text); display: none; flex-wrap: wrap; align-items: center; gap: 6px; z-index: 18; box-shadow: none; }',
		'.sm-wrap .sm-dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; margin-right: var(--sm-space-1); }',

		/* Legacy Tables -> Observatory Tables */
		'.sm-wrap .sm-table-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; max-width: 100%; max-height: 540px; overflow-y: auto; }',
		'.sm-wrap .sm-table-wrap.compact { max-height: 310px; }',
		'.sm-wrap .sm-table { width: 100%; border-collapse: collapse; font-family: var(--obs-sans); font-size: var(--obs-text-sm); text-align: left; background: transparent; border: none; box-shadow: none; }',
		'.sm-wrap .sm-table th { position: sticky; top: 0; background: var(--obs-bg1); color: var(--obs-text3); font-size: var(--obs-text-xs); font-weight: 700; text-transform: none; letter-spacing: 0.03em; padding: var(--obs-pad-cell-y) var(--obs-pad-cell-x); border-bottom: 1px solid var(--obs-line2); white-space: nowrap; z-index: 2; }',
		'.sm-wrap .sm-table th.sortable { cursor: pointer; user-select: none; }',
		'.sm-wrap .sm-table th.sortable:hover { color: var(--obs-cyan); }',
		'.sm-wrap .sm-table td { padding: var(--obs-pad-cell-y) var(--obs-pad-cell-x); border-bottom: 1px solid var(--obs-line); color: var(--obs-text2); vertical-align: middle; font-variant-numeric: tabular-nums; background: transparent; }',
		'.sm-wrap .sm-table tr:last-child td { border-bottom: none; }',
		'.sm-wrap .sm-table.compact th { padding: 5px 10px; font-size: var(--obs-text-xs); }',
		'.sm-wrap .sm-table.compact td { padding: 4px 10px; font-size: var(--obs-text-sm); line-height: 1.25; white-space: nowrap; }',
		'.sm-wrap .sm-table tbody tr { transition: background 0.12s ease; }',
		'.sm-wrap .sm-table tr:hover td { background: var(--obs-row-hover); }',

		/* Filterbars, Inputs, Selects & Buttons -> Observatory Tokens */
		'.sm-wrap .sm-filterbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sm-space-2); padding: var(--obs-pad-head-y) var(--obs-pad-head-x); border-bottom: 1px solid var(--obs-line); background: var(--obs-bg2); }',
		'.sm-wrap .sm-input, .sm-wrap .sm-select, .sm-wrap input.sm-input, .sm-wrap select.sm-select { padding: 0 10px; margin: 0; font-family: var(--obs-sans); font-size: var(--obs-text-sm); border: 1px solid var(--obs-line2); border-radius: var(--obs-r-sm); background: var(--obs-bg0); background-image: none; box-shadow: none; color: var(--obs-text); max-width: 100%; height: var(--obs-ctrl-h); min-height: var(--obs-ctrl-h); line-height: 1.35; transition: border-color 0.15s ease; }',
		'.sm-wrap select.sm-select { appearance: none; -webkit-appearance: none; -moz-appearance: none; padding-right: 32px; background-image: var(--obs-select-arrow); background-repeat: no-repeat; background-position: right 10px center; background-size: 13px 13px; cursor: pointer; }',
		'.sm-wrap select.sm-select::-ms-expand { display: none; }',
		'.sm-wrap .sm-input::placeholder { color: var(--obs-text3); }',
		'.sm-wrap .sm-input:focus, .sm-wrap .sm-select:focus { outline: none; border-color: var(--obs-cyan); box-shadow: 0 0 0 2px color-mix(in srgb, var(--obs-accent) 20%, transparent); }',
		'.sm-wrap .sm-btn, .sm-wrap .btn.cbi-button.sm-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 0 12px; height: var(--obs-ctrl-h); min-height: var(--obs-ctrl-h); margin: 0; font-family: var(--obs-sans); font-size: var(--obs-text-sm); font-weight: 600; letter-spacing: 0.02em; text-transform: none; line-height: 1.35; border: 1px solid var(--obs-line2); border-radius: var(--obs-r-sm); background: transparent; background-image: none; box-shadow: none; color: var(--obs-text2); cursor: pointer; transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease; }',
		'.sm-wrap .sm-btn.secondary, .sm-wrap .btn.cbi-button.sm-btn.secondary { background: transparent; border-color: var(--obs-line2); color: var(--obs-text2); }',
		'.sm-wrap .sm-btn:hover, .sm-wrap .sm-btn.secondary:hover, .sm-wrap .btn.cbi-button.sm-btn:hover { border-color: var(--obs-cyan); color: var(--obs-cyan); background: transparent; }',
		'.sm-wrap .sm-btn.primary, .sm-wrap .sm-btn.cbi-button-apply, .sm-wrap .sm-btn.cbi-button-save, .sm-wrap .btn.cbi-button.sm-btn.primary, .sm-wrap .btn.cbi-button.cbi-button-apply.sm-btn, .sm-wrap .btn.cbi-button.cbi-button-save.sm-btn { background: var(--sm-accent-subtle); border-color: var(--obs-cyan); color: var(--obs-cyan); font-weight: 600; }',
		'.sm-wrap .sm-btn.primary:hover, .sm-wrap .sm-btn.cbi-button-apply:hover, .sm-wrap .sm-btn.cbi-button-save:hover, .sm-wrap .btn.cbi-button.sm-btn.primary:hover { background: var(--obs-accent-hover-bg); border-color: var(--obs-cyan); color: var(--obs-cyan); }',
		'.sm-wrap .sm-btn.quiet, .sm-wrap .btn.cbi-button.sm-btn.quiet { background: transparent; border-color: transparent; color: var(--obs-text2); }',
		'.sm-wrap .sm-btn.quiet:hover, .sm-wrap .btn.cbi-button.sm-btn.quiet:hover { background: var(--obs-bg2); border-color: var(--obs-line); color: var(--obs-text); }',
		'.sm-wrap .sm-btn.danger, .sm-wrap .btn.cbi-button.sm-btn.danger { border-color: var(--obs-red); color: var(--obs-red); background: var(--sm-danger-bg); }',
		'.sm-wrap .sm-btn.danger:hover, .sm-wrap .btn.cbi-button.sm-btn.danger:hover { background: var(--obs-danger-hover-bg); color: var(--obs-red); border-color: var(--obs-red); }',
		'.sm-wrap .sm-btn.is-active, .sm-wrap .sm-btn.active, .sm-wrap .btn.cbi-button.sm-btn.is-active, .sm-wrap .btn.cbi-button.sm-btn.active { background: var(--sm-accent-subtle); border-color: var(--obs-cyan); color: var(--obs-cyan); font-weight: 600; }',
		'.sm-wrap .sm-btn.sm, .sm-wrap .btn.cbi-button.sm-btn.sm { padding: 0 10px; height: var(--obs-ctrl-h-sm); min-height: var(--obs-ctrl-h-sm); font-size: var(--obs-text-xs); }',
		'.sm-wrap .sm-btn.xs, .sm-wrap .btn.cbi-button.sm-btn.xs { padding: 0 7px; height: calc(var(--obs-ctrl-h-sm) - 2px); min-height: calc(var(--obs-ctrl-h-sm) - 2px); font-size: var(--obs-text-2xs); }',
		'.sm-wrap .sm-btn:disabled, .sm-wrap .sm-btn[disabled] { opacity: 0.55; cursor: not-allowed; }',

		/* Accessible Focus Ring */
		'.sm-wrap .sm-btn:focus-visible, .sm-wrap .sm-input:focus-visible, .sm-wrap .sm-select:focus-visible, .sm-wrap .sm-chip:focus-visible, .sm-wrap .sm-seg-btn:focus-visible, .sm-wrap .sm-day-btn:focus-visible, .sm-wrap .sm-type-btn:focus-visible, .sm-wrap .sm-pill-rm:focus-visible, .sm-wrap .sm-proxy-node-pill:focus-visible, .sm-wrap .obs-px-node-pill:focus-visible, .sm-wrap .obs-px-menu-item:focus-visible, .sm-wrap .obs-theme-pop-item:focus-visible, .sm-wrap details.sm-chart-cfg-more > summary:focus-visible { outline: 2px solid var(--obs-cyan); outline-offset: 2px; }',
		'.sm-wrap tr.sm-dns-row:focus-visible, .sm-wrap tr.sm-conn-row:focus-visible, .sm-wrap tr.sm-proxy-row:focus-visible, .sm-wrap .sm-clickable:focus-visible, .sm-wrap canvas.sm-canvas:focus-visible, .sm-wrap .sm-drawer .sm-btn:focus-visible { outline: 2px solid var(--obs-cyan); outline-offset: 2px; }',

		/* Progress Bars & Links */
		'.sm-wrap .sm-bar-row { display: flex; align-items: center; gap: var(--sm-space-2); margin-bottom: 7px; font-family: var(--obs-sans); font-size: var(--obs-text-sm); }',
		'.sm-wrap .sm-bar-track { flex: 1; height: 7px; background: var(--obs-bg2); border-radius: 3px; overflow: hidden; }',
		'.sm-wrap .sm-bar-fill { height: 100%; background: var(--obs-cyan); border-radius: 3px; }',
		'.sm-wrap .sm-bar-fill.tx { background: var(--obs-mint); }',
		'.sm-wrap .sm-clickable { cursor: pointer; color: var(--obs-cyan); }',
		'.sm-wrap .sm-clickable:hover { text-decoration: underline; }',

		/* Forms, Limits & Settings */
		'.sm-wrap .sm-form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: var(--obs-gap-sm); padding: var(--obs-pad-card-y) var(--obs-pad-card-x); }',
		'.sm-wrap .sm-field label { display: block; font-family: var(--obs-sans); font-size: var(--obs-text-xs); font-weight: 600; letter-spacing: 0.03em; text-transform: none; color: var(--obs-text3); margin-bottom: var(--sm-space-1); }',
		'.sm-wrap .sm-days { display: flex; flex-wrap: wrap; gap: var(--sm-space-1); }',
		'.sm-wrap .sm-day-btn { padding: 3px var(--sm-space-2); font-family: var(--obs-sans); font-size: var(--obs-text-xs); border: 1px solid var(--obs-line2); border-radius: 6px; background: var(--obs-bg2); background-image: none; box-shadow: none; color: var(--obs-text2); cursor: pointer; }',
		'.sm-wrap .sm-day-btn.active, .sm-wrap .sm-day-btn.is-active { background: var(--sm-accent-subtle); border-color: var(--obs-cyan); color: var(--obs-cyan); font-weight: 600; }',
		'.sm-wrap .sm-type-bar { display: flex; flex-wrap: wrap; gap: 6px; padding: var(--obs-pad-head-y) var(--obs-pad-head-x); border-bottom: 1px solid var(--obs-line); background: var(--obs-bg2); }',
		'.sm-wrap .sm-type-btn { display: inline-flex; align-items: center; gap: 5px; padding: 5px 10px; font-family: var(--obs-sans); font-size: var(--obs-text-sm); font-weight: 600; border: 1px solid var(--obs-line2); border-radius: 6px; background: var(--obs-bg1); background-image: none; box-shadow: none; color: var(--obs-text2); cursor: pointer; }',
		'.sm-wrap .sm-type-btn:hover { border-color: var(--obs-cyan); color: var(--obs-text); }',
		'.sm-wrap .sm-type-btn.active, .sm-wrap .sm-type-btn.is-active { background: var(--sm-accent-subtle); border-color: var(--obs-cyan); color: var(--obs-cyan); font-weight: 600; }',
		'.sm-wrap .sm-preset-row { display: flex; flex-wrap: wrap; gap: 5px; margin-bottom: var(--sm-space-2); }',
		'.sm-wrap .sm-setting-row { display: flex; justify-content: space-between; align-items: center; gap: var(--sm-space-3); padding: var(--obs-pad-head-y) var(--obs-pad-head-x); border-bottom: 1px solid var(--obs-line); }',
		'.sm-wrap .sm-setting-row:last-child { border-bottom: none; }',
		'.sm-wrap .cbi-section { background: var(--obs-bg1); background-image: none; border: 1px solid var(--obs-line); border-radius: var(--obs-r); margin-bottom: var(--obs-gap); padding: 0; overflow: hidden; box-shadow: none; }',
		'.sm-wrap .cbi-section > h3 { margin: 0; padding: var(--obs-pad-head-y) var(--obs-pad-head-x); font-family: var(--obs-sans); font-size: var(--obs-text-sm); font-weight: 600; letter-spacing: 0.03em; text-transform: none; background: var(--obs-bg1); border-bottom: 1px solid var(--obs-line); color: var(--obs-text2); display: flex; align-items: center; justify-content: space-between; gap: var(--sm-space-2); flex-wrap: wrap; }',
		'.sm-wrap .cbi-value { display: flex; flex-wrap: wrap; align-items: flex-start; gap: var(--sm-space-3); padding: var(--obs-pad-head-y) var(--obs-pad-head-x); border-bottom: 1px solid var(--obs-line); }',
		'.sm-wrap .cbi-value:last-child { border-bottom: none; }',
		'.sm-wrap .cbi-value-title { width: 32%; min-width: 210px; font-weight: 600; font-size: var(--obs-text-sm); color: var(--obs-text); padding-top: var(--sm-space-1); }',
		'.sm-wrap .cbi-value-field { flex: 1; min-width: 220px; }',
		'.sm-wrap .cbi-value-description { font-size: var(--obs-text-xs); color: var(--obs-text3); margin-top: var(--sm-space-1); }',

		/* Legacy Context Bar & Pills */
		'.sm-wrap .sm-ctx-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 12px; margin-bottom: var(--obs-gap); border: 1px solid var(--obs-line); border-radius: var(--obs-r); background: var(--obs-bg1); }',
		'.sm-wrap .sm-ctx-search { flex: 1 1 230px; min-width: 190px; }',
		'.sm-wrap .sm-ctx-pills { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }',
		'.sm-wrap .sm-pill-rm { display: inline-flex; align-items: center; gap: 5px; padding: 3px 9px; border-radius: 999px; font-family: var(--obs-sans); font-size: var(--obs-text-xs); font-weight: 600; border: 1px solid var(--obs-cyan); background: var(--sm-accent-subtle); color: var(--obs-cyan); cursor: pointer; user-select: none; white-space: nowrap; }',
		'.sm-wrap .sm-pill-rm:hover { background: var(--sm-danger-bg); border-color: var(--obs-red); color: var(--obs-red); }',

		/* Legacy Slide-Over Drawer -> Observatory Drawer Tokens */
		'.sm-wrap .sm-drawer-backdrop { position: fixed; inset: 0; background: var(--obs-backdrop); backdrop-filter: blur(3px); z-index: 9990; display: flex; justify-content: flex-end; }',
		'.sm-wrap .sm-drawer { width: min(var(--sm-drawer-w, 430px), 100vw); max-width: 100vw; position: relative; height: 100%; background: var(--obs-bg1); border-left: 1px solid var(--obs-line2); box-shadow: none; display: flex; flex-direction: column; overflow: hidden; color: var(--obs-text); }',
		'.sm-wrap .sm-drawer-resizer { position: absolute; left: 0; top: 0; bottom: 0; width: 8px; cursor: ew-resize; z-index: 5; background: transparent; transition: background-color 0.12s ease; }',
		'.sm-wrap .sm-drawer-resizer:hover, .sm-wrap .sm-drawer-resizer.is-resizing, .sm-wrap .sm-drawer-resizer:focus-visible { background: var(--sm-accent-subtle); border-left: 2px solid var(--obs-cyan); outline: none; }',
		'.sm-wrap .sm-drawer-size-btns { display: inline-flex; align-items: center; gap: 3px; margin-right: 4px; }',
		'.sm-wrap .sm-drawer-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 16px; background: var(--obs-bg1); border-bottom: 1px solid var(--obs-line); }',
		'.sm-wrap .sm-drawer-body { flex: 1; overflow-y: auto; padding: 12px 16px; display: flex; flex-direction: column; gap: 12px; }',
		'.sm-wrap .sm-drawer-sec { border: none; border-radius: 0; padding: 0; background: transparent; margin-bottom: 10px; }',
		'.sm-wrap .sm-drawer-sec-title { font-family: var(--obs-sans); font-size: var(--obs-text-xs); font-weight: 600; text-transform: none; letter-spacing: 0.04em; color: var(--obs-text3); margin-bottom: 9px; display: flex; align-items: center; justify-content: space-between; gap: 6px; }',
		'@media (max-width: 680px) { .sm-wrap .sm-drawer { width: 100vw; max-width: 100vw; border-left: none; } }',

		/* Inline 2-step Confirmation */
		'.sm-wrap .sm-confirm-wrap, .sm-wrap .obs-confirm-wrap { display: inline-flex; align-items: center; gap: var(--sm-space-1); flex-wrap: wrap; }',
		'.sm-wrap .sm-confirm-prompt { font-family: var(--obs-sans); font-size: var(--obs-text-xs); font-weight: 600; color: var(--obs-red); white-space: nowrap; }',
		'.sm-wrap .sm-confirm-warn { font-family: var(--obs-sans); font-size: var(--obs-text-2xs); font-weight: 700; color: var(--obs-amber); background: var(--sm-warning-bg); border: 1px solid var(--sm-warning-border); border-radius: 4px; padding: 1px 5px; }',

		/* Attribution & Kernel Badges */
		'.sm-wrap .sm-attr-badge, .sm-wrap .sm-kern-badge { display: inline-flex; align-items: center; padding: 1px 6px; border-radius: 3px; font-size: var(--obs-text-xs); font-weight: 700; letter-spacing: 0.03em; border: 1px solid; white-space: nowrap; font-family: var(--obs-sans); }',
		'.sm-wrap .sm-attr-badge.clash { border-color: var(--sm-violet-border); background: var(--sm-violet-bg); color: var(--obs-magenta); }',
		'.sm-wrap .sm-attr-badge.dns { border-color: var(--sm-success-border); background: var(--sm-success-bg); color: var(--obs-mint); }',
		'.sm-wrap .sm-attr-badge.l4 { border-color: var(--obs-line2); background: var(--obs-bg3); color: var(--obs-text3); }',
		'.sm-wrap .sm-kern-badge.offload { border-color: var(--sm-info-border); background: var(--sm-info-bg); color: var(--obs-cyan); }',
		'.sm-wrap .sm-kern-badge.nat { border-color: var(--sm-warning-border); background: var(--sm-warning-bg); color: var(--obs-amber); }',

		/* Interactive Cards, Rows & Expandable Table Details */
		'.sm-wrap .sm-card.sm-clickable, .sm-wrap .sm-kpi-card.sm-clickable { color: inherit; cursor: pointer; transition: border-color 0.15s ease; }',
		'.sm-wrap .sm-card.sm-clickable:hover, .sm-wrap .sm-kpi-card.sm-clickable:hover { text-decoration: none; border-color: var(--obs-cyan); box-shadow: none; }',
		'.sm-wrap .sm-clickable-row { cursor: pointer; padding: 3px 5px; border-radius: 4px; transition: background 0.12s ease; }',
		'.sm-wrap .sm-clickable-row:hover { background: var(--sm-accent-subtle); }',
		'.sm-wrap .sm-collapse-head { cursor: pointer; user-select: none; }',
		'.sm-wrap .sm-conn-row { cursor: pointer; }',
		'.sm-wrap .sm-conn-row.expanded td { background: var(--sm-accent-subtle); }',
		'.sm-wrap .sm-conn-detail-row td { padding: 10px 14px; white-space: normal; background: var(--obs-bg2); border-bottom: 1px solid var(--obs-line); font-size: var(--obs-text-sm); }',
		'.sm-wrap .sm-table-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sm-space-2); padding: var(--sm-space-2) 14px; border-top: 1px solid var(--obs-line); font-size: var(--obs-text-sm); background: var(--obs-bg2); }',

		/* Proxy / Clash API Tab */
		'.sm-wrap .sm-badge-rule { display: inline-flex; align-items: center; gap: 3px; padding: 1px 6px; border-radius: 3px; font-size: var(--obs-text-xs); font-weight: 600; border: 1px solid var(--sm-info-border); background: var(--sm-info-bg); color: var(--obs-cyan); font-family: var(--obs-sans); white-space: nowrap; max-width: 240px; overflow: hidden; text-overflow: ellipsis; }',
		'.sm-wrap .sm-proxy-topbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }',
		'.sm-wrap .sm-proxy-groups-list { display: flex; flex-direction: column; gap: 10px; padding: var(--sm-space-3) 14px; }',
		'.sm-wrap .sm-proxy-group-box { border: 1px solid var(--obs-line); border-radius: var(--obs-r); padding: 10px var(--sm-space-3); background: var(--obs-bg2); }',
		'.sm-wrap .sm-proxy-group-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sm-space-2); margin-bottom: var(--sm-space-2); }',
		'.sm-wrap .sm-proxy-nodes { display: flex; flex-wrap: wrap; gap: 6px; }',
		'.sm-wrap .sm-proxy-nodes.scrollable { max-height: 220px; overflow-y: auto; padding-right: var(--sm-space-1); }',
		'.sm-wrap .sm-proxy-node-pill { display: inline-flex; align-items: center; gap: 5px; padding: var(--sm-space-1) var(--sm-space-2); border-radius: 6px; font-family: var(--obs-sans); font-size: var(--obs-text-sm); border: 1px solid var(--obs-line2); background: var(--obs-bg1); color: var(--obs-text); cursor: pointer; user-select: none; transition: border-color 0.12s ease, background 0.12s ease; }',
		'.sm-wrap .sm-proxy-node-pill:hover { border-color: var(--obs-cyan); }',
		'.sm-wrap .sm-proxy-node-pill.active, .sm-wrap .sm-proxy-node-pill.is-active { border-color: var(--obs-magenta); background: var(--sm-violet-bg); color: var(--obs-magenta); font-weight: 600; }',
		'.sm-wrap .sm-proxy-node-pill.readonly { cursor: default; }',
		'.sm-wrap .sm-proxy-node-test { display: inline-flex; align-items: center; justify-content: center; border: none; background: transparent; cursor: pointer; padding: 0 2px; font-size: var(--obs-text-sm); opacity: 0.72; color: inherit; }',
		'.sm-wrap .sm-proxy-node-test:hover { opacity: 1; }',
		'.sm-wrap .sm-proxy-analytics-item { display: flex; flex-direction: column; gap: var(--sm-space-1); padding: 6px var(--sm-space-2); border: 1px solid transparent; border-radius: 6px; cursor: pointer; transition: background 0.12s ease, border-color 0.12s ease; }',
		'.sm-wrap .sm-proxy-analytics-item:hover { background: var(--sm-accent-subtle); }',
		'.sm-wrap .sm-proxy-analytics-item.active, .sm-wrap .sm-proxy-analytics-item.is-active { background: var(--sm-accent-subtle); border-color: var(--sm-info-border); }',
		'.sm-wrap .sm-proxy-table-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; max-width: 100%; max-height: 520px; overflow-y: auto; }',
		'.sm-wrap .sm-proxy-subtabs { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: var(--obs-gap); }',
		'.sm-wrap .sm-proxy-chart-box { position: relative; width: 100%; height: 195px; padding: 6px var(--sm-space-2); }',
		'.sm-wrap .sm-proxy-row { cursor: pointer; }',
		'.sm-wrap .sm-proxy-row.expanded td { background: var(--sm-accent-subtle); }',
		'.sm-wrap .sm-proxy-detail-row td { padding: 10px 14px; white-space: normal; background: var(--obs-bg2); border-bottom: 1px solid var(--obs-line); font-size: var(--obs-text-sm); }',
		'.sm-wrap .sm-proxy-test-box { margin-top: 10px; padding: 10px 12px; border: 1px solid var(--obs-line2); border-radius: var(--obs-r); background: var(--obs-bg2); display: flex; flex-direction: column; gap: 8px; font-size: var(--obs-text-sm); }',
		'.sm-wrap .sm-provider-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: var(--obs-gap); padding: var(--obs-pad-card-y) var(--obs-pad-card-x); }',
		'.sm-wrap .sm-provider-card { border: 1px solid var(--obs-line2); border-radius: var(--obs-r); background: var(--obs-bg2); padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }',
		'.sm-wrap .sm-proxy-log-box { max-height: 480px; overflow: auto; padding: 8px 10px; background: var(--obs-bg0); font-family: var(--obs-mono); font-size: var(--obs-text-xs); line-height: 1.45; border-top: 1px solid var(--obs-line); display: flex; flex-direction: column; gap: 2px; }',
		'.sm-wrap .sm-proxy-log-line { display: flex; align-items: flex-start; gap: 8px; padding: 3px 6px; border-radius: 4px; border-bottom: 1px dashed var(--obs-line); word-break: break-word; }',
		'.sm-wrap .sm-proxy-log-line:last-child { border-bottom: none; }',
		'.sm-wrap .lvl-error { color: var(--obs-red); }',
		'.sm-wrap .lvl-warn { color: var(--obs-amber); }',
		'.sm-wrap .lvl-info { color: var(--obs-text); }',
		'.sm-wrap .sm-proxy-log-line.lvl-error { background: var(--sm-danger-bg); border-color: var(--sm-danger-border); }',
		'.sm-wrap .sm-proxy-log-line.lvl-warn { background: var(--sm-warning-bg); border-color: var(--sm-warning-border); }',
		'.sm-wrap .sm-proxy-log-line.lvl-info { background: transparent; }',

		/* Unified Proxy Design System (.obs-px-*) */
		'.sm-wrap .obs-px-topbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--obs-gap-sm) var(--obs-gap); padding: var(--obs-pad-head-y) var(--obs-pad-head-x); background: var(--obs-bg1); border: 1px solid var(--obs-line); border-radius: var(--obs-r); margin-bottom: var(--obs-gap); }',
		'.sm-wrap .obs-px-topbar-main { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; min-width: 0; flex: 1 1 auto; }',
		'.sm-wrap .obs-px-topbar-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; font-size: var(--obs-text-sm); color: var(--obs-text2); }',
		'.sm-wrap .obs-px-topbar-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; flex: 0 0 auto; }',
		'.sm-wrap .obs-px-divider { width: 1px; height: 18px; background: var(--obs-line2); margin: 0 2px; flex: none; }',
		'.sm-wrap .obs-px-menu-wrap { position: relative; display: inline-flex; align-items: center; }',
		'.sm-wrap .obs-px-menu-pop { position: absolute; right: 0; top: calc(100% + 6px); z-index: 240; min-width: 210px; max-width: min(300px, 92vw); padding: 6px; background: var(--obs-bg1); border: 1px solid var(--obs-line2); border-radius: var(--obs-r); box-shadow: var(--obs-shadow-lg); display: flex; flex-direction: column; gap: 2px; }',
		'.sm-wrap .obs-px-menu-pop[hidden] { display: none !important; }',
		'.sm-wrap .obs-px-menu-item { appearance: none; display: flex; align-items: center; gap: 8px; width: 100%; text-align: left; padding: 7px 10px; min-height: 32px; border-radius: 6px; border: 1px solid transparent; background: transparent; color: var(--obs-text2); font-family: var(--obs-sans); font-size: var(--obs-text-sm); font-weight: 500; cursor: pointer; transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease; }',
		'.sm-wrap .obs-px-menu-item:hover { background: var(--obs-row-hover); color: var(--obs-text); border-color: var(--obs-line); }',
		'.sm-wrap .obs-px-menu-item.danger { color: var(--obs-red); }',
		'.sm-wrap .obs-px-menu-item.danger:hover { background: var(--sm-danger-bg); border-color: var(--sm-danger-border); color: var(--obs-red); }',
		'.sm-wrap .obs-px-menu-item:disabled { opacity: 0.5; cursor: not-allowed; }',
		'.sm-wrap .obs-px-subtabs { display: flex; align-items: center; gap: 2px; padding: 0 8px; margin-bottom: var(--obs-gap); background: var(--obs-bg1); border: 1px solid var(--obs-line); border-radius: var(--obs-r); overflow-x: auto; }',
		'.sm-wrap .obs-px-subtabs .obs-tab { padding: 8px 13px 7px; }',
		'.sm-wrap .obs-px-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--obs-gap); margin-bottom: var(--obs-gap); align-items: start; }',
		'.sm-wrap .obs-px-grid-2 > * { min-width: 0; }',
		'.sm-wrap .obs-px-cards-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: var(--obs-gap-sm); padding: var(--obs-pad-card-y) var(--obs-pad-card-x); }',
		'.sm-wrap .obs-px-card { background: var(--obs-bg2); border: 1px solid var(--obs-line); border-radius: var(--obs-r); padding: var(--obs-pad-card-y) var(--obs-pad-card-x); display: flex; flex-direction: column; gap: var(--obs-gap-sm); box-shadow: inset 0 1px 0 var(--obs-row-hover); transition: border-color 150ms ease, background-color 150ms ease, opacity 150ms ease; }',
		'.sm-wrap .obs-px-card:hover { border-color: var(--sm-info-border); background: color-mix(in srgb, var(--obs-bg2) 94%, var(--obs-cyan)); }',
		'.sm-wrap .obs-px-card.is-active, .sm-wrap .obs-px-card[aria-selected="true"] { border-color: var(--obs-accent); background: var(--sm-accent-subtle); }',
		'.sm-wrap .obs-px-card.is-disabled { opacity: 0.62; border-style: dashed; }',
		'.sm-wrap .obs-px-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px 12px; }',
		'.sm-wrap .obs-px-card-title { min-width: 0; overflow-wrap: anywhere; }',
		'.sm-wrap .obs-px-card-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: var(--obs-text-sm); color: var(--obs-text2); }',
		'.sm-wrap .obs-px-card-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding-top: 9px; border-top: 1px solid var(--obs-line); margin-top: auto; }',
		'.sm-wrap .obs-px-card-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 6px; margin-left: auto; }',
		'.sm-wrap .obs-px-editor { padding: var(--obs-pad-card-y) var(--obs-pad-card-x); border-top: 1px solid var(--obs-line); background: var(--obs-bg2); display: flex; flex-direction: column; gap: var(--obs-gap); }',
		'.sm-wrap .obs-px-editor-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }',
		'.sm-wrap .obs-px-form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--obs-gap); }',
		'.sm-wrap .obs-px-form-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; }',
		'.sm-wrap .obs-px-form-row > input, .sm-wrap .obs-px-form-row > select { flex: 1 1 180px; min-width: 0; }',
		'.sm-wrap .obs-px-field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }',
		'.sm-wrap .obs-px-field > input:not([type="checkbox"]):not([type="radio"]):not([type="file"]), .sm-wrap .obs-px-field > select, .sm-wrap .obs-px-field > textarea,',
		'.sm-wrap .obs-px-field .obs-px-input, .sm-wrap .obs-px-field .obs-px-select, .sm-wrap .obs-px-field .obs-px-textarea,',
		'.sm-wrap .obs-px-input-with-icon > input, .sm-wrap .obs-px-input-with-icon > textarea,',
		'.sm-wrap .obs-px-validated-field > input, .sm-wrap .obs-px-validated-field > select, .sm-wrap .obs-px-validated-field > textarea { width: 100%; max-width: 100%; box-sizing: border-box; }',
		'.sm-wrap .obs-px-toolbar input:not([type="checkbox"]):not([type="radio"]):not([type="file"]), .sm-wrap .obs-px-toolbar select { width: auto; min-width: 150px; max-width: 100%; }',
		'.sm-wrap .obs-px-field-span { grid-column: 1 / -1; }',
		'.sm-wrap .obs-px-field-label { display: flex; align-items: center; gap: 6px; font-family: var(--obs-sans); font-size: var(--obs-text-xs); font-weight: 600; letter-spacing: 0.02em; color: var(--obs-text2); }',
		'.sm-wrap .obs-px-field-hint { font-size: var(--obs-text-xs); color: var(--obs-text3); line-height: 1.45; }',
		'.sm-wrap .obs-px-field-error { display: block; font-family: var(--obs-sans); font-size: var(--obs-text-xs); font-weight: 600; color: var(--obs-red); line-height: 1.45; }',
		'.sm-wrap .obs-px-field-warning { display: block; font-family: var(--obs-sans); font-size: var(--obs-text-xs); color: var(--obs-amber); line-height: 1.45; }',
		'.sm-wrap .obs-px-field-error[hidden], .sm-wrap .obs-px-field-warning[hidden] { display: none; }',
		'.sm-wrap .obs-px-editor-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; padding-top: 11px; border-top: 1px solid var(--obs-line); }',
		'.sm-wrap .obs-px-import-bar { border-color: var(--obs-line2); }',
		'.sm-wrap .obs-px-import-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--obs-gap); }',
		'.sm-wrap .obs-px-input-with-icon { position: relative; min-width: 0; }',
		'.sm-wrap .obs-px-input-with-icon > .obs-icon { position: absolute; left: 11px; top: 11px; z-index: 1; color: var(--obs-text3); pointer-events: none; }',
		'.sm-wrap .obs-px-input-with-icon > textarea { padding-left: 35px; }',
		'.sm-wrap .obs-px-code-block { margin: 0; padding: 10px 11px; background: var(--obs-bg0); border: 1px solid var(--obs-line); border-radius: var(--obs-r-sm); font-size: var(--obs-text-xs); line-height: 1.5; max-height: 180px; overflow: auto; }',
		'.sm-wrap .obs-px-subscription-url { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
		'.sm-wrap .obs-px-engine-ctrl { align-items: flex-start; flex-wrap: wrap; }',
		'.sm-wrap .obs-px-engine-ctrl .obs-pill { white-space: normal; overflow-wrap: anywhere; line-height: 1.45; }',
		'.sm-wrap .obs-px-validated-field { width: 100%; min-width: 0; }',
		'.sm-wrap .obs-px-upload-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--obs-gap); align-items: end; }',
		'.sm-wrap .obs-px-dropzone { position: relative; display: flex; align-items: center; gap: 8px; width: 100%; height: var(--obs-ctrl-h); min-height: var(--obs-ctrl-h); padding: 0 10px 0 6px; border: 1px dashed var(--obs-line2); border-radius: var(--obs-r-sm); background: var(--obs-bg0); background: color-mix(in srgb, var(--obs-bg0) 88%, var(--obs-bg1)); box-shadow: inset 0 1px 2px var(--obs-backdrop); cursor: pointer; overflow: hidden; transition: border-color 150ms ease, background-color 150ms ease, box-shadow 150ms ease; }',
		'.sm-wrap .obs-px-dropzone:hover { border-color: var(--sm-border-strong); }',
		'.sm-wrap .obs-px-dropzone.is-dragover, .sm-wrap .obs-px-dropzone:focus-within { border-color: var(--obs-accent); border-style: solid; background: var(--sm-accent-subtle); box-shadow: 0 0 0 3px var(--obs-accent-hover-bg); }',
		'.sm-wrap .obs-px-dropzone.has-file { border-style: solid; border-color: var(--obs-cyan); }',
		'.sm-wrap .obs-px-dropzone .obs-px-file-input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; margin: 0; padding: 0; cursor: pointer; z-index: 2; }',
		'.sm-wrap .obs-px-dropzone-btn { flex: 0 0 auto; display: inline-flex; align-items: center; height: 22px; padding: 0 9px; border-radius: calc(var(--obs-r-sm) - 2px); background: var(--obs-bg2); border: 1px solid var(--obs-line2); color: var(--obs-text); font-family: var(--obs-sans); font-size: var(--obs-text-xs); font-weight: 600; white-space: nowrap; pointer-events: none; }',
		'.sm-wrap .obs-px-dropzone-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--obs-sans); font-size: var(--obs-text-sm); color: var(--obs-text3); pointer-events: none; }',
		'.sm-wrap .obs-px-dropzone.has-file .obs-px-dropzone-name { color: var(--obs-text); font-family: var(--obs-mono); font-size: var(--obs-text-sm); }',
		'.sm-wrap .obs-px-tag-list { border: 1px solid var(--obs-line); border-radius: var(--obs-r-sm); overflow: auto; background: var(--obs-bg0); }',
		'.sm-wrap .obs-px-tag-list .obs-tbl th { background: var(--obs-bg1); }',
		'.sm-wrap .obs-px-group-box { border: 1px solid var(--obs-line); border-radius: var(--obs-r); padding: var(--obs-pad-head-y) var(--obs-pad-head-x); background: var(--obs-bg2); display: flex; flex-direction: column; gap: var(--obs-gap-sm); }',
		'.sm-wrap .obs-px-group-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }',
		'.sm-wrap .obs-px-nodes-wrap { display: flex; flex-wrap: wrap; gap: 6px; }',
		'.sm-wrap .obs-px-nodes-wrap.scrollable { max-height: 220px; overflow-y: auto; padding-right: 4px; }',
		'.sm-wrap .obs-px-node-pill { display: inline-flex; align-items: center; gap: 6px; padding: 0 10px; min-height: var(--obs-ctrl-h-sm); border-radius: 6px; font-family: var(--obs-sans); font-size: var(--obs-text-sm); border: 1px solid var(--obs-line2); background: var(--obs-bg1); color: var(--obs-text); cursor: pointer; user-select: none; transition: border-color 0.12s ease, background-color 0.12s ease, color 0.12s ease; }',
		'.sm-wrap .obs-px-node-pill:hover { border-color: var(--obs-cyan); }',
		'.sm-wrap .obs-px-node-pill.is-active, .sm-wrap .obs-px-node-pill[aria-pressed="true"] { border-color: var(--obs-cyan); background: var(--sm-accent-subtle); color: var(--obs-cyan); font-weight: 600; }',
		'.sm-wrap .obs-px-node-pill.readonly { cursor: default; }',
		'.sm-wrap .obs-px-analytics-list { display: flex; flex-direction: column; gap: 4px; }',
		'.sm-wrap .obs-px-analytics-item { display: flex; flex-direction: column; gap: 4px; padding: 6px 8px; border: 1px solid transparent; border-radius: 6px; cursor: pointer; transition: background-color 0.12s ease, border-color 0.12s ease; }',
		'.sm-wrap .obs-px-analytics-item:hover { background: var(--obs-row-hover); }',
		'.sm-wrap .obs-px-analytics-item.is-active { background: var(--sm-accent-subtle); border-color: var(--sm-info-border); }',
		'.sm-wrap .obs-px-chart-box { position: relative; width: 100%; height: 195px; padding: 6px 8px; }',
		'.sm-wrap .obs-px-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--obs-gap-sm); padding: var(--obs-pad-head-y) var(--obs-pad-head-x); border-bottom: 1px solid var(--obs-line); background: var(--obs-bg2); }',
		'.sm-wrap .obs-px-filter-chips { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }',
		'.sm-wrap .obs-px-table-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; max-width: 100%; max-height: 520px; overflow-y: auto; }',
		'.sm-wrap .obs-px-detail-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 8px 12px; }',
		'.sm-wrap .obs-px-detail-cell { display: flex; flex-direction: column; gap: 2px; min-width: 0; }',
		'.sm-wrap .obs-px-empty { padding: 18px 14px; text-align: center; font-size: var(--obs-text-sm); color: var(--obs-text3); }',
		'.sm-wrap .obs-px-banner { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; padding: 9px 12px; border-radius: var(--obs-r); border: 1px solid var(--obs-line); border-left: 3px solid var(--obs-cyan); background: var(--obs-bg1); font-size: var(--obs-text-sm); color: var(--obs-text); margin-bottom: var(--obs-gap); }',
		'.sm-wrap .obs-px-banner.warn { border-color: var(--sm-warning-border); border-left-color: var(--obs-amber); background: var(--sm-warning-bg); }',
		'.sm-wrap .obs-px-banner.crit { border-color: var(--sm-danger-border); border-left-color: var(--obs-red); background: var(--sm-danger-bg); }',
		'.sm-wrap .obs-px-banner.ok { border-color: var(--sm-success-border); border-left-color: var(--obs-mint); background: var(--sm-success-bg); }',
		'.sm-wrap .obs-px-log-box { max-height: 480px; overflow: auto; padding: 8px 10px; background: var(--obs-bg0); font-size: var(--obs-text-xs); line-height: 1.45; border-top: 1px solid var(--obs-line); display: flex; flex-direction: column; gap: 2px; }',
		'.sm-wrap .obs-px-log-line { display: flex; align-items: flex-start; gap: 8px; padding: 3px 6px; border-radius: 4px; border-bottom: 1px dashed var(--obs-line); word-break: break-word; font-family: var(--obs-mono); font-size: var(--obs-text-xs); }',
		'.sm-wrap .obs-px-log-line:last-child { border-bottom: none; }',
		'.sm-wrap .obs-px-log-line.lvl-error { background: var(--sm-danger-bg); border-color: var(--sm-danger-border); }',
		'.sm-wrap .obs-px-log-line.lvl-warn { background: var(--sm-warning-bg); border-color: var(--sm-warning-border); }',
		'@media (max-width: 960px) { .sm-wrap .obs-px-grid-2 { grid-template-columns: minmax(0, 1fr); } }',

		/* ---------- Typography, Controls & Shared UI Contracts ---------- */
		'.sm-wrap .obs-mono, .sm-wrap .mono, .sm-wrap .sm-mono, .sm-wrap .obs-px-mono, .sm-wrap .xui-mono, .sm-wrap .num, .sm-wrap .obs-num,',
		'.sm-wrap .obs-watch .mono-sm, .sm-wrap .obs-tl-scale,',
		'.sm-wrap .obs-log-line, .sm-wrap .obs-px-log-line, .sm-wrap .sm-proxy-log-line,',
		'.sm-wrap time, .sm-wrap code, .sm-wrap pre, .sm-wrap kbd, .sm-wrap samp, .sm-wrap .sm-kbd,',
		'.sm-wrap .obs-inp.obs-mono, .sm-wrap .obs-inp.obs-px-mono, .sm-wrap .xui-inp.obs-mono, .sm-wrap .xui-inp.obs-px-mono, .sm-wrap .sm-input.obs-mono, .sm-wrap .sm-input.sm-mono,',
		'.sm-wrap input.obs-inp[type="number"], .sm-wrap input.xui-inp[type="number"], .sm-wrap input.obs-px-input[type="number"], .sm-wrap input.sm-input[type="number"] {',
		'  font-family: var(--obs-mono); font-variant-numeric: tabular-nums;',
		'}',
		'.sm-wrap .obs-hstat .v, .sm-wrap .obs-kpi .v, .sm-wrap .sm-kpi-main, .sm-wrap .obs-bar-row .bv, .sm-wrap .obs-sk-val,',
		'.sm-wrap .obs-tbl td, .sm-wrap .sm-table td, .sm-wrap .sm-dns-table td, .sm-wrap .obs-kv .v, .sm-wrap .sm-insp-v { font-variant-numeric: tabular-nums; }',
		'.sm-wrap input[type="search"], .sm-wrap input.obs-inp, .sm-wrap select.obs-inp, .sm-wrap textarea.obs-inp,',
		'.sm-wrap input.xui-inp, .sm-wrap select.xui-inp, .sm-wrap textarea.xui-inp,',
		'.sm-wrap input.sm-input, .sm-wrap select.sm-input, .sm-wrap textarea.sm-input { box-sizing: border-box !important; }',
		'.sm-wrap input[type="search"].obs-inp, .sm-wrap input[type="search"].xui-inp, .sm-wrap input[type="search"].sm-input { -webkit-appearance: none; appearance: none; }',
		'.sm-wrap code { background: var(--obs-bg2); color: var(--obs-cyan); border: 1px solid var(--obs-line); border-radius: 4px; padding: 1px 5px; font-size: 0.92em; }',
		'.sm-wrap pre code { background: transparent; color: inherit; border: none; padding: 0; font-size: inherit; }',

		'.sm-wrap .obs-chip, .sm-wrap button.obs-chip, .sm-wrap .sm-chip, .sm-wrap .sm-seg-btn,',
		'.sm-wrap .sm-day-btn, .sm-wrap .sm-type-btn, .sm-wrap .sm-pill-rm, .sm-wrap .sm-proxy-node-pill,',
		'.sm-wrap .obs-layer-item, .sm-wrap .sm-proxy-node-test, .sm-wrap .sm-anomaly-ack, .sm-wrap details.sm-chart-cfg-more > summary { min-height: var(--obs-ctrl-h-sm); }',
		'.sm-wrap .sm-proxy-node-test, .sm-wrap .sm-anomaly-ack { min-width: var(--obs-ctrl-h-sm); }',

		'.sm-wrap .obs-inline-icon { display: inline-flex; align-items: center; justify-content: center; gap: 4px; flex: 0 0 auto; color: inherit; vertical-align: middle; }',
		'.sm-wrap .obs-icon { display: inline-block; width: 16px; height: 16px; flex: 0 0 auto; color: inherit; vertical-align: middle; }',
		'.sm-wrap .obs-icon[width="20"], .sm-wrap .obs-icon[height="20"] { width: 20px; height: 20px; }',
		'.sm-wrap .obs-icon-spin { transform-origin: center; animation: obs-spin 0.9s linear infinite; }',
		'html.obs-anim-off .obs-icon-spin, body.obs-anim-off .obs-icon-spin, .obs-anim-off .obs-icon-spin { animation: none !important; }',

		'.sm-wrap .obs-luci-brand, .sm-wrap .obs-luci-right { min-width: 0; }',
		'.sm-wrap .obs-luci-right { overflow: visible; }',
		'.sm-wrap .obs-shell-status { display: flex; align-items: center; gap: 10px; min-width: 0; flex-wrap: wrap; }',
		'.sm-wrap .obs-shell-actions { position: relative; display: flex; align-items: center; gap: 6px; flex: 0 0 auto; }',
		'.sm-wrap .obs-shell-actions-toggle { display: none; }',
		'.sm-wrap .obs-shell-actions-menu { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }',
		'.sm-wrap .obs-shell-actions-menu .obs-chip { flex: 0 0 auto; }',

		'.sm-wrap .obs-navigation { position: sticky; top: 0; z-index: 110; display: flex; flex-direction: row; align-items: center; gap: 8px; margin: 0 !important; padding-right: 12px; background: var(--obs-bg1); border-top: 0 !important; border-bottom: 1px solid var(--obs-line); box-shadow: none !important; }',
		'.sm-wrap.obs-fullscreen .obs-navigation { top: var(--obs-bar-h, 40px); }',
		'body.obs-has-native-header .sm-wrap:not(.obs-fullscreen) .obs-navigation { top: var(--obs-native-header-h, 40px); }',
		'.sm-wrap .obs-navigation .obs-tabs-row { position: static; top: auto; z-index: auto; flex: 1 1 auto; min-width: 0; overflow-x: auto; margin: 0 !important; border-top: 0 !important; border-bottom: 0; box-shadow: none !important; }',
		'.sm-wrap .obs-navigation .obs-range-row { margin-left: auto; flex: 0 0 auto; justify-content: flex-end; padding: 4px 0; background: transparent; border-top: 0; }',

		'.sm-wrap .obs-kpis { grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); }',
		'.sm-wrap .obs-grid-overview {',
		'  grid-template-columns: minmax(0, 1.7fr) minmax(0, 1fr); grid-template-rows: auto auto;',
		'  grid-template-areas: "primary alerts" "talkers protocols";',
		'}',
		'.sm-wrap .obs-overview-primary { grid-area: primary; }',
		'.sm-wrap .obs-overview-talkers { grid-area: talkers; }',
		'.sm-wrap .obs-overview-alerts { grid-area: alerts; }',
		'.sm-wrap .obs-overview-protocols { grid-area: protocols; }',
		'.sm-wrap .obs-settings-extra-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--obs-gap); margin-top: var(--obs-gap); align-items: start; }',
		'.sm-wrap .obs-settings-extra-grid > * { min-width: 0; }',
		'.sm-wrap .obs-topo-grid {',
		'  grid-template-columns: 240px minmax(0, 1fr) 320px;',
		'  grid-template-areas: "layers main inspector";',
		'}',
		'.sm-wrap .obs-topo-main { grid-area: main; }',
		'.sm-wrap .obs-topo-layers { grid-area: layers; }',
		'.sm-wrap .obs-topo-inspector { grid-area: inspector; }',

		/* Mobile & Touch Responsiveness */
		'@media (max-width: 768px) {',
		'  .sm-wrap .sm-topo-head { padding: var(--sm-space-2) 10px; gap: 6px; }',
		'  .sm-wrap .sm-topo-mobile-toggle { display: inline-flex !important; }',
		'  .sm-wrap .sm-topo-toolbar { display: none; }',
		'  .sm-wrap .sm-topo-toolbar.open { display: flex; padding-top: var(--sm-space-1); border-top: 1px dashed var(--obs-line2); }',
		'  .sm-wrap .sm-ctrl-group { width: 100%; }',
		'  .sm-wrap .sm-canvas-box { height: 420px; }',
		'  .sm-wrap .sm-legend { font-size: var(--obs-text-xs); gap: 6px; max-width: calc(100% - 20px); }',
		'  .sm-wrap .sm-topbar, .sm-wrap .sm-proxy-topbar, .sm-wrap .obs-px-topbar { flex-direction: column; align-items: stretch; }',
		'  .sm-wrap .obs-px-topbar-controls { width: 100%; }',
		'  .sm-wrap .obs-px-divider { display: none; }',
		'  .sm-wrap .obs-px-cards-grid { grid-template-columns: 1fr; padding: 10px; }',
		'  .sm-wrap .obs-px-form-grid, .sm-wrap .obs-px-import-options, .sm-wrap .obs-px-upload-grid { grid-template-columns: 1fr; }',
		'  .sm-wrap .obs-px-toolbar .obs-inp, .sm-wrap .obs-px-toolbar .sm-input, .sm-wrap .obs-px-toolbar .sm-select { width: 100%; min-width: 0; }',
		'  .sm-wrap .sm-filterbar { padding: var(--sm-space-2) 10px; }',
		'  .sm-wrap .sm-filterbar .sm-input, .sm-wrap .sm-filterbar .sm-select { width: 100%; min-width: 0; }',
		'  .sm-wrap .sm-actions { width: 100%; }',
		'  .sm-wrap .sm-btn, .sm-wrap .btn.cbi-button.sm-btn, .sm-wrap .sm-seg-btn, .sm-wrap .sm-chip { min-height: 32px; }',
		'}',
		'@media (max-width: 650px) {',
		'  .sm-wrap .sm-panel-head { padding: var(--sm-space-2) 10px; }',
		'  .sm-wrap .sm-panel-body { padding: var(--sm-space-2) 10px; }',
		'  .sm-wrap .sm-provider-grid { grid-template-columns: 1fr; padding: 10px; }',
		'  .sm-wrap .sm-ctx-bar, .sm-wrap .obs-ctx-bar { padding: var(--sm-space-2); }',
		'  .sm-wrap .sm-ctx-search, .sm-wrap .obs-ctx-search { flex: 1 1 100%; min-width: 0; }',
		'  .sm-wrap .cbi-value-title { width: 100%; min-width: 0; }',
		'  .sm-wrap .cbi-value-field { width: 100%; min-width: 0; }',
		'}',
		'@media (max-width: 640px) {',
		'  .sm-wrap .sm-popover { position: fixed; left: 10px; right: 10px; top: 64px; min-width: 0; max-width: calc(100vw - 20px); max-height: calc(100vh - 84px); }',
		'  .sm-wrap table.sm-table.sm-table-responsive-cards { display: block; width: 100%; }',
		'  .sm-wrap table.sm-table.sm-table-responsive-cards thead { display: none; }',
		'  .sm-wrap table.sm-table.sm-table-responsive-cards tbody { display: flex; flex-direction: column; gap: 8px; padding: 8px; }',
		'  .sm-wrap table.sm-table.sm-table-responsive-cards tr { display: block; width: 100%; background: var(--obs-bg1); border: 1px solid var(--obs-line); border-radius: var(--obs-r); padding: 6px 10px; }',
		'  .sm-wrap table.sm-table.sm-table-responsive-cards tr.expanded td, .sm-wrap table.sm-table.sm-table-responsive-cards tr:hover td { background: transparent; }',
		'  .sm-wrap table.sm-table.sm-table-responsive-cards tr.expanded { border-color: var(--obs-cyan); background: var(--sm-accent-subtle); }',
		'  .sm-wrap table.sm-table.sm-table-responsive-cards tr.sm-conn-detail-row, .sm-wrap table.sm-table.sm-table-responsive-cards tr.sm-dns-detail-row, .sm-wrap table.sm-table.sm-table-responsive-cards tr.sm-proxy-detail-row { background: var(--obs-bg2); border-color: var(--sm-info-border); padding: 8px 10px; }',
		'  .sm-wrap table.sm-table.sm-table-responsive-cards tr.sm-conn-detail-row > td, .sm-wrap table.sm-table.sm-table-responsive-cards tr.sm-dns-detail-row > td, .sm-wrap table.sm-table.sm-table-responsive-cards tr.sm-proxy-detail-row > td { display: block; padding: 0; border-bottom: none; text-align: left; white-space: normal; height: auto; }',
		'  .sm-wrap table.sm-table.sm-table-responsive-cards td[data-label] { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; padding: 5px 0; border-bottom: 1px dashed var(--obs-line); text-align: right; white-space: normal; height: auto; min-height: 26px; }',
		'  .sm-wrap table.sm-table.sm-table-responsive-cards td[data-label]:last-child { border-bottom: none; }',
		'  .sm-wrap table.sm-table.sm-table-responsive-cards td[data-label]::before { content: attr(data-label); font-family: var(--obs-sans); font-size: var(--obs-text-xs); font-weight: 600; text-transform: none; letter-spacing: 0.03em; color: var(--obs-text3); text-align: left; flex: 0 0 auto; max-width: 42%; padding-top: 2px; }',
		'  .sm-wrap table.sm-table.sm-table-responsive-cards td[data-label] > * { max-width: 100%; min-width: 0; }',
		'  .sm-wrap table.sm-table.sm-table-responsive-cards td[data-label] > div { justify-content: flex-end; flex-wrap: wrap; }',
		'  .sm-wrap table.sm-table.sm-table-responsive-cards td[colspan] { display: block; text-align: left; border-bottom: none; padding: 4px 0; white-space: normal; height: auto; }',
		'  .sm-wrap table.sm-table.sm-table-responsive-cards td[colspan]::before { display: none; }',
		'}',

		/* Settings Theme Picker (Unified responsive theme grid, zero inline conflicts) */
		'.sm-wrap .obs-set-theme-wrap { padding: var(--obs-pad-card-y) var(--obs-pad-card-x); border-bottom: 1px solid var(--obs-line); display: flex; flex-direction: column; gap: 10px; }',
		'.sm-wrap .obs-theme-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(168px, 1fr)); gap: var(--obs-gap-sm); width: 100%; }',
		'.sm-wrap .obs-theme-card {',
		'  appearance: none; -webkit-appearance: none; background-image: none; box-shadow: none; margin: 0;',
		'  display: flex; flex-direction: column; align-items: stretch; gap: 8px; width: 100%; min-width: 0;',
		'  padding: 10px 11px; border: 1px solid var(--obs-line2); border-radius: var(--obs-r);',
		'  background: var(--obs-bg2); color: var(--obs-text); cursor: pointer; text-align: left;',
		'  font-family: var(--obs-sans); transition: border-color 0.14s ease, background-color 0.14s ease, box-shadow 0.14s ease;',
		'}',
		'.sm-wrap .obs-theme-card:hover { border-color: var(--obs-accent); background: var(--obs-bg1); }',
		'.sm-wrap .obs-theme-card:focus-visible { outline: 2px solid var(--obs-accent); outline-offset: 2px; }',
		'.sm-wrap .obs-theme-card.is-active, .sm-wrap .obs-theme-card[aria-pressed="true"] {',
		'  border-color: var(--obs-accent); background: var(--sm-accent-subtle); box-shadow: inset 0 0 0 1px var(--obs-accent);',
		'}',
		'.sm-wrap .obs-theme-card-bar { display: flex; width: 100%; height: 12px; border-radius: 4px; overflow: hidden; border: 1px solid var(--obs-line2); flex: none; }',
		'.sm-wrap .obs-theme-card-bar i { flex: 1 1 0; display: block; height: 100%; }',
		'.sm-wrap .obs-theme-card-head { display: flex; align-items: center; gap: 6px; min-width: 0; }',
		'.sm-wrap .obs-theme-card-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--obs-text-sm); font-weight: 600; color: var(--obs-text); }',
		'.sm-wrap .obs-theme-card-mode { flex: none; padding: 1px 6px; border-radius: 999px; font-size: var(--obs-text-2xs); font-weight: 600; background: var(--obs-bg1); border: 1px solid var(--obs-line); color: var(--obs-text3); }',
		'.sm-wrap .obs-theme-card.is-active .obs-theme-card-mode, .sm-wrap .obs-theme-card[aria-pressed="true"] .obs-theme-card-mode { border-color: var(--sm-info-border); color: var(--obs-accent); }',
		'.sm-wrap .obs-theme-card-check { flex: none; display: inline-flex; align-items: center; color: var(--obs-accent); opacity: 0; transition: opacity 0.12s ease; }',
		'.sm-wrap .obs-theme-card.is-active .obs-theme-card-check, .sm-wrap .obs-theme-card[aria-pressed="true"] .obs-theme-card-check { opacity: 1; }',
		'.sm-wrap .obs-theme-card-desc { font-size: var(--obs-text-xs); color: var(--obs-text3); line-height: 1.4; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }',
		'@media (max-width: 900px) { .sm-wrap .obs-theme-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }',
		'@media (max-width: 460px) { .sm-wrap .obs-theme-grid { grid-template-columns: minmax(0, 1fr); } }',

		/* ---------- Shared UI Stability, DNS Flex, Firewall Matrix/Modal & Alerts-Hidden ---------- */
		'.sm-wrap .obs-tbl-fixed { table-layout: fixed; width: 100%; }',
		'.sm-wrap .obs-tbl-fixed th, .sm-wrap .obs-tbl-fixed td { overflow: hidden; text-overflow: ellipsis; }',
		'.sm-wrap .obs-tbl-fixed td.num, .sm-wrap .obs-tbl-fixed td.obs-num, .sm-wrap .obs-tbl-fixed th.num, .sm-wrap .obs-tbl-fixed th.obs-num { font-variant-numeric: tabular-nums; }',
		'.sm-wrap .obs-talker-row { height: 48px; }',
		'.sm-wrap .obs-talker-row td { vertical-align: middle; }',
		'.sm-wrap .obs-pause-pill {',
		'  display: inline-flex; align-items: center; justify-content: center; gap: 5px;',
		'  min-width: 56px; height: 22px; min-height: 22px !important; padding: 0 8px;',
		'  white-space: nowrap; flex-shrink: 0; font-variant-numeric: tabular-nums;',
		'  border-radius: 999px; font-family: var(--obs-mono); font-size: var(--obs-text-2xs); font-weight: 700; line-height: 1;',
		'}',
		'.sm-wrap .obs-dns-grid { align-items: stretch; }',
		'.sm-wrap .obs-dns-live-panel { display: flex; flex-direction: column; height: 100%; }',
		'.sm-wrap .obs-dns-list { flex: 1 1 auto; min-height: 360px; max-height: 680px; overflow-y: auto; }',
		'@keyframes obs-dns-row-in { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: translateY(0); } }',
		'.sm-wrap .obs-dns-row.is-new { animation: obs-dns-row-in 0.22s ease-out; }',

		/* Firewall Zone Forwarding Matrix & Edit Modal */
		'.sm-wrap .obs-fw-matrix { width: 100%; border-collapse: collapse; font-family: var(--obs-mono); font-size: var(--obs-text-sm); }',
		'.sm-wrap .obs-fw-matrix th, .sm-wrap .obs-fw-matrix td { padding: 6px 8px; border: 1px solid var(--obs-line); text-align: center; vertical-align: middle; }',
		'.sm-wrap .obs-fw-matrix th { background: var(--obs-bg2); color: var(--obs-text2); font-family: var(--obs-sans); font-weight: 600; font-size: var(--obs-text-xs); white-space: nowrap; }',
		'.sm-wrap .obs-fw-mcell {',
		'  display: inline-flex; align-items: center; justify-content: center;',
		'  min-width: 32px; height: var(--obs-ctrl-h-sm); min-height: var(--obs-ctrl-h-sm); padding: 0 8px; border-radius: 5px;',
		'  border: 1px solid var(--obs-line2); background: var(--obs-bg2); color: var(--obs-text3);',
		'  font-family: var(--obs-mono); font-size: var(--obs-text-sm); font-weight: 700; cursor: pointer; transition: all 0.14s ease;',
		'}',
		'.sm-wrap .obs-fw-mcell:hover:not(.self):not(:disabled) { border-color: var(--obs-cyan); }',
		'.sm-wrap .obs-fw-mcell.accept { background: var(--sm-success-bg); border-color: var(--sm-success-border); color: var(--obs-mint); }',
		'.sm-wrap .obs-fw-mcell.reject { background: var(--sm-danger-bg); border-color: var(--sm-danger-border); color: var(--obs-red); }',
		'.sm-wrap .obs-fw-mcell.self { background: transparent; border-color: transparent; color: var(--obs-text3); cursor: default; opacity: 0.55; }',
		'.sm-wrap .obs-fw-modal-backdrop {',
		'  position: fixed; inset: 0; z-index: 9996; background: var(--obs-backdrop); backdrop-filter: blur(3px);',
		'  display: flex; align-items: center; justify-content: center; padding: 16px;',
		'}',
		'.sm-wrap .obs-fw-modal {',
		'  width: min(540px, 100%); max-height: 88vh; overflow-y: auto;',
		'  background: var(--obs-bg1); color: var(--obs-text); border: 1px solid var(--obs-line2);',
		'  border-radius: var(--obs-r); padding: 16px 18px; display: flex; flex-direction: column; gap: 14px;',
		'  box-shadow: var(--obs-shadow-lg);',
		'}',
		'.sm-wrap .obs-fw-seg { display: inline-flex; border: 1px solid var(--obs-line2); border-radius: 6px; overflow: hidden; background: var(--obs-bg2); }',
		'.sm-wrap .obs-fw-seg button {',
		'  appearance: none; background: transparent; border: none; border-right: 1px solid var(--obs-line2);',
		'  padding: 5px 11px; min-height: var(--obs-ctrl-h-sm); font-family: var(--obs-mono); font-size: var(--obs-text-xs); font-weight: 600;',
		'  color: var(--obs-text2); cursor: pointer; transition: all 0.12s ease;',
		'}',
		'.sm-wrap .obs-fw-seg button:last-child { border-right: none; }',
		'.sm-wrap .obs-fw-seg button:hover { color: var(--obs-text); background: var(--obs-bg3); }',
		'.sm-wrap .obs-fw-seg button[aria-pressed="true"], .sm-wrap .obs-fw-seg button.active { background: var(--sm-accent-subtle); color: var(--obs-cyan); }',

		/* Alerts-Hidden UI Mode */
		'.sm-wrap.obs-alerts-hidden #sm-anomaly-strip,',
		'.sm-wrap.obs-alerts-hidden .obs-global-alert-box { display: none !important; }',

		/* ---------- Settings Tab Redesign (Sidebar + Single Column) ---------- */
		'.sm-wrap .obs-set-shell { display: grid; grid-template-columns: 220px minmax(0, 1fr); gap: 18px; align-items: start; width: 100%; }',
		'.sm-wrap .obs-set-nav {',
		'  position: sticky; top: calc(var(--obs-bar-h) + 46px); display: flex; flex-direction: column; gap: 4px;',
		'  background: var(--obs-bg1); border: 1px solid var(--obs-line); border-radius: var(--obs-r); padding: 8px;',
		'}',
		'.sm-wrap .obs-set-nav-item {',
		'  appearance: none; display: flex; align-items: center; gap: 8px; width: 100%; text-align: left;',
		'  padding: 7px 10px; min-height: var(--obs-ctrl-h); border-radius: 6px; border: 1px solid transparent;',
		'  background: transparent; background-image: none; box-shadow: none;',
		'  font-family: var(--obs-sans); font-size: var(--obs-text-sm); font-weight: 500; color: var(--obs-text2);',
		'  cursor: pointer; transition: background-color 0.14s ease, color 0.14s ease, border-color 0.14s ease;',
		'}',
		'.sm-wrap .obs-set-nav-item:hover { background: var(--obs-bg2); color: var(--obs-text); }',
		'.sm-wrap .obs-set-nav-item[aria-current="true"], .sm-wrap .obs-set-nav-item.is-active {',
		'  background: var(--sm-accent-subtle); border-color: var(--sm-info-border); color: var(--obs-cyan); font-weight: 600;',
		'}',
		'.sm-wrap .obs-set-nav-sep { height: 1px; background: var(--obs-line); margin: 4px 2px; }',
		'.sm-wrap .obs-set-content { display: flex; flex-direction: column; gap: var(--obs-gap); min-width: 0; max-width: 920px; }',
		'.sm-wrap .obs-set-section { scroll-margin-top: calc(var(--obs-bar-h) + 54px); }',
		'.sm-wrap .obs-set-section.is-hidden { display: none; }',
		'.sm-wrap .obs-set-row {',
		'  display: flex; align-items: flex-start; justify-content: space-between; gap: 16px;',
		'  padding: var(--obs-pad-card-y) var(--obs-pad-card-x); border-bottom: 1px solid var(--obs-line); font-family: var(--obs-sans);',
		'}',
		'.sm-wrap .obs-set-row:last-child { border-bottom: none; }',
		'.sm-wrap .obs-set-row.obs-set-row-stacked { flex-direction: column; align-items: stretch; gap: 8px; }',
		'.sm-wrap .obs-set-row-info { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 3px; }',
		'.sm-wrap .obs-set-row:not(.obs-set-row-stacked) > .obs-set-row-info { padding-top: 5px; }',
		'.sm-wrap .obs-set-title { font-family: var(--obs-sans); font-size: var(--obs-text-md); font-weight: 600; color: var(--obs-text); line-height: 1.35; }',
		'.sm-wrap .obs-set-desc { font-family: var(--obs-sans); font-size: var(--obs-text-xs); color: var(--obs-text3); line-height: 1.45; }',
		'.sm-wrap .obs-set-ctrl { flex: 0 0 auto; min-width: 0; max-width: 100%; min-height: var(--obs-ctrl-h-sm); display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }',
		'.sm-wrap .obs-set-ctrl .obs-px-validated-field { min-width: 240px; width: min(360px, 100%); }',
		'.sm-wrap .obs-set-input-row { display: flex; align-items: center; gap: 8px; width: 100%; min-width: 0; }',
		'.sm-wrap .obs-set-input-row > .obs-inp, .sm-wrap .obs-set-input-row > .xui-inp, .sm-wrap .obs-set-input-row > .obs-px-validated-field { flex: 1 1 auto; min-width: 0; width: 100%; }',
		'.sm-wrap .obs-set-select { width: auto; min-width: 260px; max-width: min(440px, 100%); font-family: var(--obs-sans); }',
		'.sm-wrap .obs-set-switch {',
		'  appearance: none; display: inline-flex; align-items: center; justify-content: flex-start; gap: 8px;',
		'  width: auto; padding: 0 10px 0 6px; height: var(--obs-ctrl-h-sm); min-height: var(--obs-ctrl-h-sm); border-radius: 999px;',
		'  background: var(--obs-bg2); background-image: none; border: 1px solid var(--obs-line2); box-shadow: none;',
		'  font-family: var(--obs-sans); font-size: var(--obs-text-xs); font-weight: 600; white-space: nowrap;',
		'  color: var(--obs-text2); cursor: pointer; transition: all 0.15s ease;',
		'}',
		'.sm-wrap .obs-set-switch.obs-set-switch-compact { width: 40px; padding: 4px; gap: 0; justify-content: center; }',
		'.sm-wrap .obs-set-switch:hover { border-color: var(--obs-cyan); color: var(--obs-text); }',
		'.sm-wrap .obs-set-switch .track {',
		'  width: 30px; height: 16px; border-radius: 999px; background: var(--obs-bg3); border: 1px solid var(--obs-line2);',
		'  position: relative; flex: none; transition: all 0.15s ease;',
		'}',
		'.sm-wrap .obs-set-switch .track::after {',
		'  content: ""; position: absolute; top: 2px; left: 2px; width: 10px; height: 10px; border-radius: 50%;',
		'  background: var(--obs-text3); transition: all 0.15s ease;',
		'}',
		'.sm-wrap .obs-set-switch[aria-pressed="true"] { background: var(--sm-accent-subtle); border-color: var(--obs-cyan); color: var(--obs-cyan); }',
		'.sm-wrap .obs-set-switch[aria-pressed="true"] .track { background: var(--obs-switch-track-on); border-color: var(--obs-cyan); }',
		'.sm-wrap .obs-set-switch[aria-pressed="true"] .track::after { left: 16px; background: var(--obs-cyan); }',
		'.sm-wrap .obs-set-thresholds { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; width: 100%; }',
		'.sm-wrap .obs-set-thresh-item { display: flex; flex-direction: column; gap: 5px; min-width: 0; }',
		'.sm-wrap .obs-set-thresh-item .obs-inp { width: 100%; }',
		'.sm-wrap .obs-set-actions-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: var(--obs-pad-head-y) var(--obs-pad-head-x); border-top: 1px solid var(--obs-line); background: var(--obs-bg2); }',
		'.sm-wrap .obs-set-diag-grid { display: flex; flex-wrap: wrap; gap: 6px; padding: var(--obs-pad-card-y) var(--obs-pad-card-x); }',
		'.sm-wrap #sm-settings-packages-panel > .obs-panel-head { flex-wrap: nowrap; align-items: flex-start; }',
		'.sm-wrap #sm-settings-packages-panel > .obs-panel-head > :first-child { flex: 1 1 0; min-width: 0; }',
		'.sm-wrap #sm-settings-packages-panel > .obs-panel-head > .right { flex: 0 0 auto; }',
		'@media (max-width: 700px) { .sm-wrap #sm-settings-packages-panel > .obs-panel-head { flex-wrap: wrap; } .sm-wrap #sm-settings-packages-panel > .obs-panel-head > :first-child { flex: 1 1 100%; } }',
		'.sm-wrap .obs-set-clash-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: var(--obs-pad-head-y) var(--obs-pad-head-x); border-bottom: 1px solid var(--obs-line); background: var(--obs-bg2); font-family: var(--obs-sans); font-size: var(--obs-text-sm); }',

		/* ---------- Responsive Shell, Grids & Touch Targets ---------- */
		'@media (max-width: 1240px) {',
		'  .sm-wrap .obs-app-header { gap: 10px 14px; }',
		'  .sm-wrap .obs-header-stats { gap: 16px; }',
		'  .sm-wrap .obs-luci-bar { padding: 0 10px; gap: 6px; }',
		'  .sm-wrap .obs-luci-bar .obs-luci-home { padding: 0 6px; }',
		'  .sm-wrap .obs-luci-menu > li > a { padding: 0 7px; font-size: 12.5px; }',
		'  .sm-wrap .obs-shell-actions button.obs-chip { padding: 3px 8px; gap: 4px; }',
		'  .sm-wrap .obs-shell-actions button.obs-chip.obs-chip-secondary .obs-act-lbl { display: none; }',
		'  .sm-wrap .obs-theme-trigger-lbl { max-width: 78px; }',
		'}',
		'@media (max-width: 1100px) {',
		'  .sm-wrap .obs-grid-overview {',
		'    grid-template-columns: minmax(0, 1fr); grid-template-rows: auto;',
		'    grid-template-areas: "primary" "talkers" "alerts" "protocols";',
		'  }',
		'  .sm-wrap .obs-topo-grid { grid-template-columns: minmax(0, 1fr); grid-template-areas: "main" "layers" "inspector"; }',
		'}',
		'@media (max-width: 960px) {',
		'  .sm-wrap .obs-luci-bar { position: relative; height: auto; min-height: 40px; flex-wrap: wrap; padding: 4px 12px; gap: 4px 8px; overflow: visible; }',
		'  .sm-wrap .obs-luci-bar .obs-luci-home { height: 32px; }',
		'  .sm-wrap .obs-luci-right { flex: 0 0 auto; flex-wrap: wrap; justify-content: flex-end; row-gap: 4px; }',
		'  .sm-wrap .obs-luci-nav { flex: 1 1 100%; order: 3; border-top: 1px solid var(--obs-line); }',
		'  .sm-wrap .obs-luci-menu { width: 100%; margin: 0; flex-wrap: wrap; }',
		'  .sm-wrap .obs-luci-menu > li > a { height: 34px; }',
		'  .sm-wrap .obs-shell-status { flex: 1 1 auto; justify-content: flex-end; }',
		'  .sm-wrap .obs-shell-actions-toggle { display: inline-flex; align-items: center; justify-content: center; }',
		'  .sm-wrap .obs-shell-actions-toggle[aria-expanded="true"] { border-color: var(--obs-cyan); color: var(--obs-cyan); }',
		'  .sm-wrap .obs-shell-actions-menu {',
		'    position: absolute; top: calc(100% + 6px); right: 0; z-index: 250;',
		'    min-width: 230px; max-width: min(360px, calc(100vw - 24px)); max-height: calc(100vh - 90px); overflow-y: auto;',
		'    padding: 8px; background: var(--obs-bg2); border: 1px solid var(--obs-line2); border-radius: var(--obs-r);',
		'    box-shadow: var(--obs-shadow); flex-direction: column; align-items: stretch; flex-wrap: nowrap;',
		'  }',
		'  .sm-wrap .obs-shell-actions-menu[hidden] { display: none !important; }',
		'  .sm-wrap .obs-shell-actions-menu .obs-chip { width: 100%; justify-content: flex-start; }',
		'  .sm-wrap .obs-shell-actions-menu button.obs-chip.obs-chip-secondary .obs-act-lbl { display: inline; }',
		'  .sm-wrap .obs-shell-actions-menu .obs-theme-picker { width: 100%; }',
		'  .sm-wrap .obs-shell-actions-menu .obs-theme-pop { position: static; width: 100%; max-height: 280px; margin-top: 4px; box-shadow: none; }',
		'  .sm-wrap.obs-fullscreen .obs-navigation { top: 0; }',
		'  body:not(.obs-has-native-header) .sm-wrap:not(.obs-fullscreen) .obs-navigation { top: 0; }',
		'  body.obs-has-native-header .sm-wrap:not(.obs-fullscreen) .obs-navigation { top: var(--obs-native-header-h, 40px); }',
		'}',
		'@media (max-width: 900px) {',
		'  .sm-wrap .obs-settings-extra-grid { grid-template-columns: minmax(0, 1fr); }',
		'  .sm-wrap .obs-set-shell { grid-template-columns: minmax(0, 1fr); gap: 12px; }',
		'  .sm-wrap .obs-set-nav { position: static; flex-direction: row; overflow-x: auto; flex-wrap: nowrap; padding: 6px; gap: 6px; }',
		'  .sm-wrap .obs-set-nav-item { width: auto; white-space: nowrap; flex: 0 0 auto; }',
		'  .sm-wrap .obs-set-nav-sep { display: none; }',
		'}',
		'@media (max-width: 640px) {',
		'  .sm-wrap .obs-set-row { flex-direction: column; align-items: stretch; gap: 10px; }',
		'  .sm-wrap .obs-set-row:not(.obs-set-row-stacked) > .obs-set-row-info { padding-top: 0; }',
		'  .sm-wrap .obs-set-ctrl { justify-content: flex-start; width: 100%; }',
		'  .sm-wrap .obs-set-ctrl .obs-px-validated-field { width: 100%; min-width: 0; }',
		'  .sm-wrap .obs-set-select { width: 100%; min-width: 0; max-width: 100%; }',
		'  .sm-wrap .obs-set-thresholds { grid-template-columns: minmax(0, 1fr); }',
		'  .sm-wrap .sm-dash-root { display: flex; flex-direction: column; }',
		'  .sm-wrap .sm-dash-root #sm-dash-toolbar { order: 0; }',
		'  .sm-wrap .sm-dash-root #sm-dash-perf-panel { order: 1; }',
		'  .sm-wrap .sm-dash-root .obs-grid-overview { order: 2; }',
		'  .sm-wrap .sm-dash-root #sm-dash-kpi { order: 3; }',
		'  .sm-wrap .sm-dash-root .sm-dash-grid { order: 4; }',
		'  .sm-wrap .obs-ticker { display: none; }',
		'  .sm-wrap .obs-luci-bar { min-height: 40px; padding: 4px 10px; gap: 4px 6px; }',
		'  .sm-wrap .obs-luci-right { flex: 0 0 auto; flex-wrap: wrap; row-gap: 4px; }',
		'  .sm-wrap .obs-luci-menu > li { flex-wrap: wrap; }',
		'  .sm-wrap .obs-luci-menu .has-submenu > .dropdown-menu { position: static; flex: 1 1 100%; width: 100%; min-width: 0; max-width: 100%; box-shadow: none; border-radius: 0; }',
		'  .sm-wrap .obs-shell-status { justify-content: flex-start; }',
		'  .sm-wrap .obs-shell-actions { margin-left: auto; }',
		'  .sm-wrap .obs-navigation { flex-wrap: wrap; padding-right: 0; gap: 0; }',
		'  .sm-wrap .obs-navigation .obs-tabs-row { flex: 1 1 100%; }',
		'  .sm-wrap .obs-navigation .obs-range-row { flex: 1 1 100%; justify-content: flex-start; overflow-x: auto; padding: 4px 8px; border-top: 1px solid var(--obs-line); }',
		'  .sm-wrap .obs-kpis, .sm-wrap .sm-kpis, .sm-wrap .sm-kpis-5 { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-bottom: 12px; }',
		'  .sm-wrap .obs-kpi, .sm-wrap .sm-kpi-card { padding: 10px 10px 9px; }',
		'  .sm-wrap .obs-kpi .label, .sm-wrap .obs-kpi .obs-label { margin-bottom: 5px; }',
		'  .sm-wrap .obs-kpi .d { font-size: var(--obs-text-xs); }',
		'  .sm-wrap .obs-app-header { margin: 0 !important; padding: 8px 12px 6px; gap: 8px; }',
		'  .sm-wrap .obs-brand { gap: 10px; }',
		'  .sm-wrap .obs-brand-mark { width: 32px; height: 32px; }',
		'  .sm-wrap .obs-brand h1 { font-size: var(--obs-text-lg); }',
		'  .sm-wrap .obs-brand .sub { display: none; }',
		'  .sm-wrap .obs-header-stats { width: 100%; order: 3; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px 8px; }',
		'  .sm-wrap .obs-hstat .label, .sm-wrap .obs-hstat .obs-label { font-size: var(--obs-text-2xs); }',
		'  .sm-wrap .obs-hstat .v { font-size: var(--obs-text-md); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
		'  .sm-wrap .obs-main { padding: 10px 10px 20px; }',
		'}',

		/* ---------- Observatory UI Density Tiers (structural overrides; typography & heights scale via CSS vars) ---------- */
		'.sm-wrap .obs-density-seg { display: inline-flex; flex-wrap: wrap; gap: 6px; align-items: center; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-app-header, .sm-wrap[data-sm-density="compact"] .obs-app-header { padding: 6px 14px 4px; gap: 10px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-brand-mark, .sm-wrap[data-sm-density="compact"] .obs-brand-mark { width: 34px; height: 34px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-header-stats, .sm-wrap[data-sm-density="compact"] .obs-header-stats { gap: 18px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-tab, .sm-wrap[data-sm-density="compact"] .obs-tab { padding: 6px 11px 5px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-ticker-track, .sm-wrap[data-sm-density="compact"] .obs-ticker-track { padding: 4px 0; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-main, .sm-wrap[data-sm-density="compact"] .obs-main { padding: 8px 12px 14px; }',
		':root[data-sm-density="compact"] .sm-wrap .sm-chart-box, .sm-wrap[data-sm-density="compact"] .sm-chart-box { height: 185px; min-height: 185px; padding: 4px 6px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-alerts-scroll, .sm-wrap[data-sm-density="compact"] .obs-alerts-scroll { max-height: 210px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-talker-row, .sm-wrap[data-sm-density="compact"] .obs-talker-row { height: 38px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-bar-row, .sm-wrap[data-sm-density="compact"] .obs-bar-row { padding: 4px 0; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-px-chart-box, .sm-wrap[data-sm-density="compact"] .obs-px-chart-box { height: 170px; }',
		':root[data-sm-density="compact"] .sm-wrap textarea.obs-inp, .sm-wrap[data-sm-density="compact"] textarea.obs-inp, :root[data-sm-density="compact"] .sm-wrap .obs-px-textarea, :root[data-sm-density="compact"] .sm-wrap .obs-px-editor textarea { min-height: 70px; padding: 7px 10px; }',

		':root[data-sm-density="dense"] .sm-wrap .obs-app-header, .sm-wrap[data-sm-density="dense"] .obs-app-header { padding: 4px 10px 2px; gap: 8px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-brand-mark, .sm-wrap[data-sm-density="dense"] .obs-brand-mark { width: 28px; height: 28px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-brand .sub, .sm-wrap[data-sm-density="dense"] .obs-brand .sub { display: none; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-header-stats, .sm-wrap[data-sm-density="dense"] .obs-header-stats { gap: 14px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-tab, .sm-wrap[data-sm-density="dense"] .obs-tab { padding: 4px 9px 4px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-ticker-track, .sm-wrap[data-sm-density="dense"] .obs-ticker-track { padding: 3px 0; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-main, .sm-wrap[data-sm-density="dense"] .obs-main { padding: 6px 10px 10px; max-width: none; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-kpis, .sm-wrap[data-sm-density="dense"] .obs-kpis { grid-template-columns: repeat(auto-fit, minmax(145px, 1fr)); }',
		':root[data-sm-density="dense"] .sm-wrap .sm-chart-box, .sm-wrap[data-sm-density="dense"] .sm-chart-box { height: 160px; min-height: 160px; padding: 3px 5px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-alerts-scroll, .sm-wrap[data-sm-density="dense"] .obs-alerts-scroll { max-height: 180px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-talker-row, .sm-wrap[data-sm-density="dense"] .obs-talker-row { height: 32px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-bar-row, .sm-wrap[data-sm-density="dense"] .obs-bar-row { padding: 3px 0; }',
		':root[data-sm-density="dense"] .sm-wrap .sm-topo-head, .sm-wrap[data-sm-density="dense"] .sm-topo-head { padding: 6px 10px; gap: 4px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-px-chart-box, .sm-wrap[data-sm-density="dense"] .obs-px-chart-box { height: 150px; }',
		':root[data-sm-density="dense"] .sm-wrap textarea.obs-inp, .sm-wrap[data-sm-density="dense"] textarea.obs-inp, :root[data-sm-density="dense"] .sm-wrap .obs-px-textarea, :root[data-sm-density="dense"] .sm-wrap .obs-px-editor textarea { min-height: 60px; padding: 6px 9px; }',

		'@media (max-width: 960px) {',
		'  :root[data-sm-density] .sm-wrap.obs-fullscreen .obs-navigation, .sm-wrap.obs-fullscreen[data-sm-density] .obs-navigation { top: 0; }',
		'  :root[data-sm-density] body:not(.obs-has-native-header) .sm-wrap:not(.obs-fullscreen) .obs-navigation, body:not(.obs-has-native-header) .sm-wrap:not(.obs-fullscreen)[data-sm-density] .obs-navigation { top: 0; }',
		'  :root[data-sm-density] body.obs-has-native-header .sm-wrap:not(.obs-fullscreen) .obs-navigation, body.obs-has-native-header .sm-wrap:not(.obs-fullscreen)[data-sm-density] .obs-navigation { top: var(--obs-native-header-h, 40px); }',
		'}',
		'@media (max-width: 768px), (pointer: coarse) {',
		'  .sm-wrap button:not(.obs-fw-toggle):not(.obs-vpn-peer-toggle):not(.obs-set-switch):not(.xui-switch):not(.xui-icon-btn):not(.xui-chip):not(.xui-tag):not(.obs-theme-card), .sm-wrap .obs-chip, .sm-wrap .obs-btn,',
		'  .sm-wrap .sm-chip, .sm-wrap .sm-btn, .sm-wrap .btn.cbi-button, .sm-wrap .btn.cbi-button.sm-btn,',
		'  .sm-wrap .sm-day-btn, .sm-wrap .sm-type-btn, .sm-wrap .sm-pill-rm,',
		'  .sm-wrap .sm-proxy-node-pill, .sm-wrap .obs-px-node-pill, .sm-wrap .obs-px-menu-item, .sm-wrap .obs-layer-item, .sm-wrap details.sm-chart-cfg-more > summary { min-height: 40px; }',
		'  .sm-wrap input:not([type="checkbox"]):not([type="radio"]), .sm-wrap select, .sm-wrap textarea, .sm-wrap .obs-px-dropzone { min-height: 40px; font-size: 16px; }',
		'  .sm-wrap .obs-fw-toggle::before { content: ""; position: absolute; inset: -13px -5px; }',
		'}',

		/* ---------- Unified Proxy Design System (.xui-* scoped on .sm-wrap, .xui-modal-backdrop & .xui-dropdown-portal) ---------- */
		'.sm-wrap [hidden], .xui-modal-backdrop [hidden], .xui-dropdown-portal [hidden] { display: none !important; }',
		'.sm-wrap #sm-proxy-topbar { position: relative; z-index: 60; overflow: visible; }',
		'.sm-wrap #sm-proxy-active-wrap { position: relative; z-index: 1; }',
		'.xui-modal-backdrop, .xui-modal-backdrop *, .xui-modal-backdrop *::before, .xui-modal-backdrop *::after, .xui-dropdown-portal, .xui-dropdown-portal *, .xui-dropdown-portal *::before, .xui-dropdown-portal *::after { box-sizing: border-box; }',
		'.sm-wrap .xui-wrap, .sm-wrap .xui-wrap label, .sm-wrap .xui-wrap button, .sm-wrap .xui-wrap input, .sm-wrap .xui-wrap select, .sm-wrap .xui-wrap textarea, .sm-wrap .xui-wrap th, .sm-wrap .xui-wrap td,',
		'.xui-modal-backdrop, .xui-modal-backdrop label, .xui-modal-backdrop button, .xui-modal-backdrop input, .xui-modal-backdrop select, .xui-modal-backdrop textarea, .xui-modal-backdrop th, .xui-modal-backdrop td,',
		'.xui-dropdown-portal, .xui-dropdown-portal button { font-family: var(--obs-sans); -webkit-font-smoothing: antialiased; }',
		'.xui-modal-backdrop { font-size: var(--xui-text-sm); font-weight: 400; color: var(--obs-text); line-height: 1.45; }',
		'.xui-modal-backdrop ::-webkit-scrollbar, .xui-modal-backdrop *::-webkit-scrollbar, .xui-dropdown-portal::-webkit-scrollbar { width: 6px; height: 6px; }',
		'.xui-modal-backdrop ::-webkit-scrollbar-track, .xui-modal-backdrop *::-webkit-scrollbar-track, .xui-dropdown-portal::-webkit-scrollbar-track { background: transparent; }',
		'.xui-modal-backdrop ::-webkit-scrollbar-thumb, .xui-modal-backdrop *::-webkit-scrollbar-thumb, .xui-dropdown-portal::-webkit-scrollbar-thumb { background: var(--obs-scrollbar); border-radius: 3px; }',
		'.sm-wrap .xui-wrap .obs-mono, .sm-wrap .xui-wrap .obs-px-mono, .sm-wrap .xui-mono, .sm-wrap .xui-wrap code, .sm-wrap .xui-wrap pre,',
		'.xui-modal-backdrop .obs-mono, .xui-modal-backdrop .obs-px-mono, .xui-modal-backdrop .xui-mono, .xui-modal-backdrop code, .xui-modal-backdrop pre,',
		'.xui-dropdown-portal .obs-mono, .xui-dropdown-portal .obs-px-mono, .xui-dropdown-portal .xui-mono { font-family: var(--obs-mono); font-variant-numeric: tabular-nums; }',
		'.sm-wrap .xui-wrap code, .xui-modal-backdrop code { background: var(--obs-bg2); color: var(--obs-accent); border: 1px solid var(--obs-line); border-radius: 4px; padding: 1px 5px; font-size: var(--xui-text-xs); font-weight: 400; }',
		'.sm-wrap .xui-wrap .obs-px-code-block, .xui-modal-backdrop .obs-px-code-block { margin: 0; padding: 10px 12px; background: var(--obs-bg0); border: 1px solid var(--obs-line); border-radius: 7px; font-family: var(--obs-mono); font-size: var(--xui-text-xs); font-weight: 400; line-height: 1.5; color: var(--obs-text); overflow: auto; }',
		'.sm-wrap .xui-wrap .obs-px-field-label, .xui-modal-backdrop .obs-px-field-label { display: flex; align-items: center; gap: 6px; font-family: var(--obs-sans); font-size: var(--xui-text-sm); font-weight: 500; color: var(--obs-text2); margin-bottom: 6px; }',
		'.sm-wrap .xui-wrap .obs-px-field-hint, .xui-modal-backdrop .obs-px-field-hint, .sm-wrap .xui-wrap .obs-set-desc { font-family: var(--obs-sans); font-size: var(--xui-text-xs); font-weight: 400; color: var(--obs-text3); line-height: 1.45; }',
		'.xui-modal-backdrop .obs-inline-icon, .xui-dropdown-portal .obs-inline-icon { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; color: inherit; vertical-align: middle; }',
		'.xui-modal-backdrop .obs-icon, .xui-dropdown-portal .obs-icon { display: inline-block; width: 16px; height: 16px; flex: 0 0 auto; color: inherit; vertical-align: middle; }',
		'.xui-modal-backdrop .obs-icon-spin, .xui-dropdown-portal .obs-icon-spin { transform-origin: center; animation: obs-spin 0.9s linear infinite; }',
		'.xui-modal-backdrop label { background: transparent; border: none; box-shadow: none; text-shadow: none; margin: 0; }',
		'.sm-wrap .xui-wrap strong, .xui-modal-backdrop strong { font-weight: 600; }',
		'.sm-wrap .xui-section-title, .xui-modal-backdrop .xui-section-title { font-family: var(--obs-sans); font-size: var(--xui-text-md); font-weight: 600; color: var(--obs-text); line-height: 1.35; }',

		'.sm-wrap .xui-wrap, .xui-modal-backdrop .xui-wrap { display: flex; flex-direction: column; gap: var(--obs-gap); min-width: 0; font-size: var(--xui-text-sm); font-weight: 400; }',
		'.sm-wrap .xui-toolbar, .xui-modal-backdrop .xui-toolbar, .xui-dropdown-portal .xui-toolbar { position: relative; z-index: 25; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--obs-gap-sm); }',
		'.sm-wrap .xui-toolbar-left, .sm-wrap .xui-toolbar-right, .xui-modal-backdrop .xui-toolbar-left, .xui-modal-backdrop .xui-toolbar-right, .xui-dropdown-portal .xui-toolbar-left, .xui-dropdown-portal .xui-toolbar-right { display: flex; align-items: center; flex-wrap: wrap; gap: var(--obs-gap-sm); min-width: 0; }',

		/* Unified Inputs & Selects (identical height & typography across sans, mono & number inputs) */
		'.sm-wrap .xui-inp, .sm-wrap .xui-input, .sm-wrap .xui-select,',
		'.sm-wrap .xui-wrap .obs-inp, .sm-wrap .xui-wrap input.obs-inp, .sm-wrap .xui-wrap select.obs-inp, .sm-wrap .xui-wrap textarea.obs-inp,',
		'.sm-wrap .xui-wrap .obs-px-input, .sm-wrap .xui-wrap .obs-px-select, .sm-wrap .xui-wrap .obs-px-textarea,',
		'.xui-modal-backdrop .xui-inp, .xui-modal-backdrop .xui-input, .xui-modal-backdrop .xui-select, .xui-modal-backdrop .obs-inp,',
		'.xui-modal-backdrop input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="hidden"]), .xui-modal-backdrop select, .xui-modal-backdrop textarea {',
		'  appearance: none; -webkit-appearance: none;',
		'  height: var(--obs-ctrl-h); min-height: var(--obs-ctrl-h); padding: 0 10px; margin: 0;',
		'  border-radius: var(--obs-r-sm); border: 1px solid var(--obs-line2);',
		'  background-color: var(--obs-bg0); background-image: none; color: var(--obs-text);',
		'  font-family: var(--obs-sans); font-size: var(--obs-text-sm); font-weight: 400; line-height: 1.35;',
		'  box-shadow: none; outline: none; max-width: 100%;',
		'  transition: border-color .15s ease, box-shadow .15s ease, background-color .15s ease;',
		'}',
		'.sm-wrap textarea.xui-inp, .sm-wrap textarea.xui-input, .sm-wrap .xui-wrap textarea.obs-inp, .sm-wrap .xui-wrap .obs-px-textarea, .xui-modal-backdrop textarea, .xui-modal-backdrop textarea.obs-inp {',
		'  height: auto; min-height: 80px; padding: 8px 10px; resize: vertical; line-height: 1.45;',
		'}',
		'.sm-wrap select.xui-inp, .sm-wrap select.xui-select, .sm-wrap .xui-wrap select.obs-inp, .sm-wrap .xui-wrap .obs-px-select, .xui-modal-backdrop select, .xui-modal-backdrop select.obs-inp {',
		'  appearance: none; -webkit-appearance: none; -moz-appearance: none;',
		'  padding-right: 32px; background-image: var(--obs-select-arrow); background-repeat: no-repeat; background-position: right 10px center; background-size: 13px 13px; cursor: pointer;',
		'}',
		'.sm-wrap select.xui-inp::-ms-expand, .sm-wrap select.xui-select::-ms-expand, .sm-wrap .xui-wrap select.obs-inp::-ms-expand, .sm-wrap .xui-wrap .obs-px-select::-ms-expand, .xui-modal-backdrop select::-ms-expand, .xui-modal-backdrop select.obs-inp::-ms-expand { display: none; }',
		'.sm-wrap .xui-inp.obs-mono, .sm-wrap .xui-inp.obs-px-mono, .sm-wrap .xui-inp.xui-mono, .sm-wrap .xui-input.obs-mono, .sm-wrap .xui-input.obs-px-mono, .sm-wrap .xui-input.xui-mono,',
		'.sm-wrap .xui-wrap .obs-inp.obs-mono, .sm-wrap .xui-wrap .obs-inp.obs-px-mono, .sm-wrap .xui-wrap .obs-px-input.obs-px-mono, .sm-wrap .xui-wrap input[type="number"],',
		'.xui-modal-backdrop .obs-mono.xui-inp, .xui-modal-backdrop .obs-mono.xui-input, .xui-modal-backdrop .obs-mono.obs-inp, .xui-modal-backdrop .obs-px-mono, .xui-modal-backdrop .xui-mono.xui-inp, .xui-modal-backdrop input[type="number"] {',
		'  font-family: var(--obs-mono); font-size: var(--obs-text-sm); font-variant-numeric: tabular-nums;',
		'}',
		'.sm-wrap .xui-inp:hover:not(:disabled), .sm-wrap .xui-input:hover:not(:disabled), .sm-wrap .xui-select:hover:not(:disabled), .sm-wrap .xui-wrap .obs-inp:hover:not(:disabled),',
		'.xui-modal-backdrop input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):hover:not(:disabled), .xui-modal-backdrop select:hover:not(:disabled), .xui-modal-backdrop textarea:hover:not(:disabled) {',
		'  border-color: var(--sm-border-strong);',
		'}',
		'.sm-wrap .xui-inp:focus, .sm-wrap .xui-input:focus, .sm-wrap .xui-select:focus, .sm-wrap .xui-wrap .obs-inp:focus,',
		'.xui-modal-backdrop input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):focus, .xui-modal-backdrop select:focus, .xui-modal-backdrop textarea:focus {',
		'  border-color: var(--obs-accent); box-shadow: 0 0 0 2px color-mix(in srgb, var(--obs-accent) 20%, transparent); outline: none;',
		'}',
		'.sm-wrap .xui-inp[aria-invalid="true"], .sm-wrap .xui-input[aria-invalid="true"], .sm-wrap .xui-wrap .obs-inp[aria-invalid="true"], .xui-modal-backdrop [aria-invalid="true"] {',
		'  border-color: var(--obs-red); box-shadow: 0 0 0 2px color-mix(in srgb, var(--obs-red) 20%, transparent);',
		'}',
		'.sm-wrap .xui-inp::placeholder, .sm-wrap .xui-input::placeholder, .sm-wrap .xui-wrap .obs-inp::placeholder, .xui-modal-backdrop input::placeholder, .xui-modal-backdrop textarea::placeholder {',
		'  color: var(--obs-text3); opacity: 0.85;',
		'}',
		'.sm-wrap .xui-inp:disabled, .sm-wrap .xui-input:disabled, .sm-wrap .xui-select:disabled, .sm-wrap .xui-wrap .obs-inp:disabled, .xui-modal-backdrop input:disabled, .xui-modal-backdrop select:disabled, .xui-modal-backdrop textarea:disabled {',
		'  opacity: 0.55; cursor: not-allowed;',
		'}',

		/* Unified Buttons (scaled by density & font tokens) */
		'.sm-wrap .xui-btn, .sm-wrap button.xui-btn, .xui-modal-backdrop .xui-btn, .xui-modal-backdrop button.xui-btn, .xui-dropdown-portal .xui-btn, .xui-dropdown-portal button.xui-btn {',
		'  appearance: none; -webkit-appearance: none; background-image: none; box-shadow: none; text-shadow: none; margin: 0;',
		'  height: var(--obs-ctrl-h); min-height: var(--obs-ctrl-h); padding: 0 calc(var(--obs-pad-card-x) - 2px); border-radius: var(--obs-r-sm);',
		'  border: 1px solid var(--obs-line2); background: var(--obs-bg2); color: var(--obs-text);',
		'  display: inline-flex; align-items: center; justify-content: center; gap: 6px;',
		'  font-family: var(--obs-sans); font-size: var(--obs-text-sm); font-weight: 500; line-height: 1; letter-spacing: 0;',
		'  cursor: pointer; white-space: nowrap;',
		'  transition: background-color .15s ease, border-color .15s ease, color .15s ease, opacity .15s ease;',
		'}',
		'.sm-wrap .xui-btn:hover:not(:disabled), .xui-modal-backdrop .xui-btn:hover:not(:disabled), .xui-dropdown-portal .xui-btn:hover:not(:disabled) {',
		'  background: var(--obs-bg3); border-color: var(--obs-accent); color: var(--obs-text); box-shadow: none;',
		'}',
		'.sm-wrap .xui-btn:focus-visible, .sm-wrap .xui-icon-btn:focus-visible, .sm-wrap .xui-seg-btn:focus-visible, .sm-wrap .xui-subtab:focus-visible, .sm-wrap .xui-dropdown-item:focus-visible, .sm-wrap .xui-chip:focus-visible, .sm-wrap .xui-iface-card:focus-visible, .sm-wrap .xui-dns-card:focus-visible,',
		'.xui-modal-backdrop .xui-btn:focus-visible, .xui-modal-backdrop .xui-icon-btn:focus-visible, .xui-modal-backdrop .xui-seg-btn:focus-visible, .xui-modal-backdrop .xui-dropdown-item:focus-visible, .xui-modal-backdrop .xui-chip:focus-visible,',
		'.xui-dropdown-portal .xui-dropdown-item:focus-visible, .xui-dropdown-portal .xui-btn:focus-visible {',
		'  outline: 2px solid var(--obs-accent); outline-offset: 2px; box-shadow: none;',
		'}',
		'.sm-wrap .xui-btn:disabled, .sm-wrap .xui-icon-btn:disabled, .sm-wrap .xui-seg-btn:disabled, .xui-modal-backdrop .xui-btn:disabled, .xui-modal-backdrop .xui-icon-btn:disabled, .xui-modal-backdrop .xui-seg-btn:disabled, .xui-dropdown-portal .xui-btn:disabled {',
		'  opacity: .45; cursor: not-allowed;',
		'}',
		'.sm-wrap .xui-btn.primary, .xui-modal-backdrop .xui-btn.primary, .xui-dropdown-portal .xui-btn.primary {',
		'  background: var(--obs-accent); color: var(--sm-btn-primary-fg, #0a1018); border-color: var(--obs-accent); font-weight: 600;',
		'}',
		'.sm-wrap .xui-btn.primary:hover:not(:disabled), .xui-modal-backdrop .xui-btn.primary:hover:not(:disabled), .xui-dropdown-portal .xui-btn.primary:hover:not(:disabled) {',
		'  background: var(--sm-accent-hover, var(--obs-accent)); border-color: var(--sm-accent-hover, var(--obs-accent)); color: var(--sm-btn-primary-fg, #0a1018);',
		'}',
		'.sm-wrap .xui-btn.ghost, .xui-modal-backdrop .xui-btn.ghost, .xui-dropdown-portal .xui-btn.ghost {',
		'  background: transparent; border: 1px solid var(--obs-line2); color: var(--obs-text2);',
		'}',
		'.sm-wrap .xui-btn.ghost:hover:not(:disabled), .xui-modal-backdrop .xui-btn.ghost:hover:not(:disabled), .xui-dropdown-portal .xui-btn.ghost:hover:not(:disabled) {',
		'  color: var(--obs-text); background: var(--obs-bg2); border-color: var(--obs-accent);',
		'}',
		'.sm-wrap .xui-btn.danger, .xui-modal-backdrop .xui-btn.danger, .xui-dropdown-portal .xui-btn.danger {',
		'  background: transparent; border-color: color-mix(in srgb, var(--obs-red) 45%, transparent); color: var(--obs-red);',
		'}',
		'.sm-wrap .xui-btn.danger:hover:not(:disabled), .xui-modal-backdrop .xui-btn.danger:hover:not(:disabled), .xui-dropdown-portal .xui-btn.danger:hover:not(:disabled) {',
		'  background: color-mix(in srgb, var(--obs-red) 14%, transparent); border-color: var(--obs-red); color: var(--obs-red);',
		'}',
		'.sm-wrap .xui-btn.sm, .xui-modal-backdrop .xui-btn.sm, .xui-dropdown-portal .xui-btn.sm { height: var(--obs-ctrl-h-sm); min-height: var(--obs-ctrl-h-sm); padding: 0 9px; font-size: var(--obs-text-xs); font-weight: 500; }',
		'.sm-wrap .xui-btn.icon-only, .xui-modal-backdrop .xui-btn.icon-only { width: var(--obs-ctrl-h); min-width: var(--obs-ctrl-h); padding: 0; justify-content: center; }',
		'.sm-wrap .xui-btn.sm.icon-only, .xui-modal-backdrop .xui-btn.sm.icon-only { width: var(--obs-ctrl-h-sm); min-width: var(--obs-ctrl-h-sm); }',
		'@keyframes xui-btn-busy-pulse { 0%, 100% { filter: brightness(1); box-shadow: 0 0 0 0 color-mix(in srgb, var(--obs-amber, #f59e0b) 28%, transparent); } 50% { filter: brightness(1.06); box-shadow: 0 0 0 3px color-mix(in srgb, var(--obs-amber, #f59e0b) 18%, transparent); } }',
		'.sm-wrap .xui-btn.is-busy, .sm-wrap button.xui-btn.is-busy, .xui-modal-backdrop .xui-btn.is-busy, .xui-modal-backdrop button.xui-btn.is-busy, .xui-dropdown-portal .xui-btn.is-busy,',
		'.sm-wrap .xui-btn.is-busy:disabled, .sm-wrap button.xui-btn.is-busy:disabled, .xui-modal-backdrop .xui-btn.is-busy:disabled, .xui-modal-backdrop button.xui-btn.is-busy:disabled, .xui-dropdown-portal .xui-btn.is-busy:disabled {',
		'  background: color-mix(in srgb, var(--obs-amber, #f59e0b) 18%, var(--obs-bg2));',
		'  border-color: var(--obs-amber, #f59e0b); color: var(--obs-amber, #f59e0b);',
		'  cursor: progress; opacity: 0.92; animation: xui-btn-busy-pulse 1.35s ease-in-out infinite;',
		'}',
		'.sm-wrap .xui-btn.primary.is-busy, .xui-modal-backdrop .xui-btn.primary.is-busy, .xui-dropdown-portal .xui-btn.primary.is-busy,',
		'.sm-wrap .xui-btn.primary.is-busy:disabled, .xui-modal-backdrop .xui-btn.primary.is-busy:disabled, .xui-dropdown-portal .xui-btn.primary.is-busy:disabled {',
		'  background: color-mix(in srgb, var(--obs-amber, #f59e0b) 24%, var(--obs-accent));',
		'  border-color: var(--obs-amber, #f59e0b); color: var(--sm-btn-primary-fg, #0a1018);',
		'}',

		/* Icon Buttons */
		'.sm-wrap .xui-icon-btn, .xui-modal-backdrop .xui-icon-btn {',
		'  appearance: none; -webkit-appearance: none; background-image: none; box-shadow: none; margin: 0;',
		'  width: var(--obs-icon-btn-sz); height: var(--obs-icon-btn-sz); min-width: var(--obs-icon-btn-sz); min-height: var(--obs-icon-btn-sz); padding: 0; border-radius: 50%;',
		'  border: 1px solid var(--obs-line2); background: var(--obs-bg1); color: var(--obs-text2);',
		'  font-family: var(--obs-sans); font-size: var(--xui-text-sm); font-weight: 500;',
		'  display: inline-flex; align-items: center; justify-content: center; cursor: pointer; flex: 0 0 auto;',
		'  transition: background-color .15s ease, border-color .15s ease, color .15s ease;',
		'}',
		'.sm-wrap .xui-icon-btn:hover:not(:disabled), .xui-modal-backdrop .xui-icon-btn:hover:not(:disabled) { color: var(--obs-accent); border-color: var(--obs-accent); background: var(--obs-bg2); }',
		'.sm-wrap .xui-icon-btn.danger, .xui-modal-backdrop .xui-icon-btn.danger { color: var(--obs-red); border-color: color-mix(in srgb, var(--obs-red) 45%, transparent); }',
		'.sm-wrap .xui-icon-btn.danger:hover:not(:disabled), .xui-modal-backdrop .xui-icon-btn.danger:hover:not(:disabled) { background: color-mix(in srgb, var(--obs-red) 14%, transparent); border-color: var(--obs-red); color: var(--obs-red); }',
		'.sm-wrap .xui-icon-btn.bolt, .xui-modal-backdrop .xui-icon-btn.bolt { width: calc(var(--obs-icon-btn-sz) + 2px); height: calc(var(--obs-icon-btn-sz) + 2px); min-width: calc(var(--obs-icon-btn-sz) + 2px); min-height: calc(var(--obs-icon-btn-sz) + 2px); background: var(--obs-accent); color: var(--sm-btn-primary-fg, #0a1018); border-color: var(--obs-accent); }',
		'.sm-wrap .xui-icon-btn.bolt:hover:not(:disabled), .xui-modal-backdrop .xui-icon-btn.bolt:hover:not(:disabled) { background: var(--sm-accent-hover, var(--obs-accent)); border-color: var(--sm-accent-hover, var(--obs-accent)); color: var(--sm-btn-primary-fg, #0a1018); }',
		'.sm-wrap .xui-icon-btn.disabled, .sm-wrap .xui-icon-btn:disabled, .xui-modal-backdrop .xui-icon-btn.disabled, .xui-modal-backdrop .xui-icon-btn:disabled { background: var(--obs-bg2); color: var(--obs-text3); border-color: var(--obs-line); opacity: .45; cursor: not-allowed; }',

		/* Separated Input Groups */
		'.sm-wrap .xui-input-group, .xui-modal-backdrop .xui-input-group { display: flex; align-items: center; gap: 8px; width: 100%; min-width: 0; }',
		'.sm-wrap .xui-input-group > input, .sm-wrap .xui-input-group > .xui-input, .sm-wrap .xui-input-group > .xui-inp, .sm-wrap .xui-input-group > .obs-inp,',
		'.xui-modal-backdrop .xui-input-group > input, .xui-modal-backdrop .xui-input-group > .xui-input, .xui-modal-backdrop .xui-input-group > .xui-inp, .xui-modal-backdrop .xui-input-group > .obs-inp {',
		'  flex: 1 1 auto; min-width: 0; border-radius: var(--obs-r-sm); border: 1px solid var(--obs-line2);',
		'}',
		'.sm-wrap .xui-input-group > .xui-dropdown, .xui-modal-backdrop .xui-input-group > .xui-dropdown { display: inline-flex; align-items: center; flex: 0 0 auto; }',
		'.sm-wrap .xui-input-group > .xui-input-addon, .sm-wrap .xui-input-group > .xui-btn, .sm-wrap .xui-input-group > .xui-icon-btn, .sm-wrap .xui-input-group > button, .sm-wrap .xui-input-group > .xui-dropdown > button,',
		'.xui-modal-backdrop .xui-input-group > .xui-input-addon, .xui-modal-backdrop .xui-input-group > .xui-btn, .xui-modal-backdrop .xui-input-group > .xui-icon-btn, .xui-modal-backdrop .xui-input-group > button, .xui-modal-backdrop .xui-input-group > .xui-dropdown > button {',
		'  height: var(--obs-ctrl-h); min-height: var(--obs-ctrl-h); min-width: var(--obs-ctrl-h); width: auto; padding: 0 11px;',
		'  border: 1px solid var(--obs-line2); border-radius: var(--obs-r-sm);',
		'  background: var(--obs-bg2); color: var(--obs-text); box-shadow: none; flex-shrink: 0;',
		'  font-family: var(--obs-sans); font-size: var(--xui-text-sm); font-weight: 500;',
		'}',
		'.sm-wrap .xui-input-group > .xui-input-addon:hover:not(:disabled), .sm-wrap .xui-input-group > .xui-btn:hover:not(:disabled), .sm-wrap .xui-input-group > .xui-icon-btn:hover:not(:disabled), .sm-wrap .xui-input-group > button:hover:not(:disabled), .sm-wrap .xui-input-group > .xui-dropdown > button:hover:not(:disabled),',
		'.xui-modal-backdrop .xui-input-group > .xui-input-addon:hover:not(:disabled), .xui-modal-backdrop .xui-input-group > .xui-btn:hover:not(:disabled), .xui-modal-backdrop .xui-input-group > .xui-icon-btn:hover:not(:disabled), .xui-modal-backdrop .xui-input-group > button:hover:not(:disabled), .xui-modal-backdrop .xui-input-group > .xui-dropdown > button:hover:not(:disabled) {',
		'  background: var(--obs-bg3); border-color: var(--obs-accent); color: var(--obs-accent);',
		'}',

		/* Segmented Controls */
		'.sm-wrap .xui-seg, .xui-modal-backdrop .xui-seg { display: inline-flex; align-items: stretch; height: var(--obs-ctrl-h); border: 1px solid var(--obs-line2); border-radius: var(--obs-r-sm); overflow: hidden; background: var(--obs-bg0); flex-shrink: 0; }',
		'.sm-wrap .xui-seg-btn, .xui-modal-backdrop .xui-seg-btn {',
		'  appearance: none; -webkit-appearance: none; background-image: none; box-shadow: none; margin: 0;',
		'  padding: 0 12px; height: calc(var(--obs-ctrl-h) - 2px); min-height: calc(var(--obs-ctrl-h) - 2px); border: none; background: transparent; color: var(--obs-text2);',
		'  font-family: var(--obs-sans); font-size: var(--xui-text-sm); font-weight: 500; cursor: pointer; white-space: nowrap;',
		'  display: inline-flex; align-items: center; justify-content: center; transition: background-color .15s ease, color .15s ease;',
		'}',
		'.sm-wrap .xui-seg-btn + .xui-seg-btn, .xui-modal-backdrop .xui-seg-btn + .xui-seg-btn { border-left: 1px solid var(--obs-line); }',
		'.sm-wrap .xui-seg-btn:hover:not(.active):not(:disabled), .xui-modal-backdrop .xui-seg-btn:hover:not(.active):not(:disabled) { color: var(--obs-text); background: var(--obs-bg2); }',
		'.sm-wrap .xui-seg-btn.active, .xui-modal-backdrop .xui-seg-btn.active { background: var(--obs-accent); color: var(--sm-btn-primary-fg, #0a1018); font-weight: 600; }',

		/* Dropdowns & Fixed-Position Portal Dropdowns */
		'.sm-wrap .xui-dropdown, .xui-modal-backdrop .xui-dropdown { position: relative; display: inline-block; z-index: 30; }',
		'.sm-wrap .xui-dropdown-menu, .xui-modal-backdrop .xui-dropdown-menu { position: absolute; top: calc(100% + 4px); left: 0; min-width: 220px; max-width: min(340px, 92vw); z-index: 250; background: var(--obs-bg1); border: 1px solid var(--obs-line2); border-radius: 8px; box-shadow: var(--obs-shadow-lg, 0 10px 28px rgba(0,0,0,.32)); padding: 4px; }',
		'.sm-wrap .xui-dropdown-menu.right, .xui-modal-backdrop .xui-dropdown-menu.right { left: auto; right: 0; }',
		'.sm-wrap .xui-dropdown-menu[hidden], .xui-modal-backdrop .xui-dropdown-menu[hidden] { display: none !important; }',
		'.xui-dropdown-portal {',
		'  position: fixed; z-index: 1200; min-width: 220px; max-width: min(340px, 92vw); max-height: min(70vh, 420px); overflow-y: auto;',
		'  background: var(--obs-bg1); border: 1px solid var(--obs-line2); border-radius: 8px;',
		'  box-shadow: var(--obs-shadow-lg, 0 10px 28px rgba(0,0,0,.32)); padding: 4px;',
		'  font-family: var(--obs-sans); font-size: var(--xui-text-sm); font-weight: 400; color: var(--obs-text); line-height: 1.4;',
		'}',
		'.sm-wrap .xui-dropdown-item, .xui-modal-backdrop .xui-dropdown-item, .xui-dropdown-portal .xui-dropdown-item { appearance: none; background-image: none; box-shadow: none; margin: 0; display: flex; align-items: center; gap: 8px; width: 100%; padding: 6px 10px; min-height: var(--obs-ctrl-h-sm); border: none; background: transparent; color: var(--obs-text); border-radius: 5px; text-align: left; font-family: var(--obs-sans); font-size: var(--xui-text-sm); font-weight: 500; white-space: nowrap; cursor: pointer; transition: background-color .12s ease, color .12s ease; }',
		'.sm-wrap .xui-dropdown-item:hover:not(:disabled), .xui-modal-backdrop .xui-dropdown-item:hover:not(:disabled), .xui-dropdown-portal .xui-dropdown-item:hover:not(:disabled) { background: var(--obs-bg2); }',
		'.sm-wrap .xui-dropdown-item:disabled, .xui-modal-backdrop .xui-dropdown-item:disabled, .xui-dropdown-portal .xui-dropdown-item:disabled { opacity: .45; cursor: not-allowed; }',
		'.sm-wrap .xui-dropdown-item.danger, .xui-modal-backdrop .xui-dropdown-item.danger, .xui-dropdown-portal .xui-dropdown-item.danger { color: var(--obs-red); }',
		'.sm-wrap .xui-dropdown-item.danger:hover:not(:disabled), .xui-modal-backdrop .xui-dropdown-item.danger:hover:not(:disabled), .xui-dropdown-portal .xui-dropdown-item.danger:hover:not(:disabled) { background: color-mix(in srgb, var(--obs-red) 12%, transparent); }',
		'.sm-wrap .xui-dropdown-sep, .xui-modal-backdrop .xui-dropdown-sep, .xui-dropdown-portal .xui-dropdown-sep { height: 1px; background: var(--obs-line); margin: 4px 0; }',
		'.xui-dropdown-portal .sm-confirm-prompt { font-family: var(--obs-sans); font-size: var(--xui-text-xs); font-weight: 500; color: var(--obs-amber); }',

		/* Subtabs */
		'html { scrollbar-gutter: stable; }',
		'.sm-wrap .xui-subtabs, .xui-modal-backdrop .xui-subtabs { display: flex; align-items: center; gap: calc(var(--obs-gap) + 4px); border-bottom: 1px solid var(--obs-line); margin-bottom: var(--obs-gap); padding: 0 2px; overflow-x: auto; overflow-y: hidden; scrollbar-width: none; -ms-overflow-style: none; }',
		'.sm-wrap .xui-subtabs::-webkit-scrollbar, .xui-modal-backdrop .xui-subtabs::-webkit-scrollbar { display: none; width: 0; height: 0; }',
		'.sm-wrap .xui-subtab, .xui-modal-backdrop .xui-subtab { appearance: none; background-image: none; box-shadow: none; display: inline-flex; align-items: center; gap: 7px; padding: var(--obs-pad-cell-y) 4px; border: none; border-bottom: 2px solid transparent; background: transparent; color: var(--obs-text2); font-family: var(--obs-sans); font-size: var(--xui-text-sm); font-weight: 500; cursor: pointer; margin: 0; white-space: nowrap; flex-shrink: 0; transition: color .15s ease, border-color .15s ease; }',
		'.sm-wrap .xui-subtab:hover, .xui-modal-backdrop .xui-subtab:hover { color: var(--obs-text); }',
		'.sm-wrap .xui-subtab.active, .xui-modal-backdrop .xui-subtab.active { color: var(--obs-accent); border-bottom-color: var(--obs-accent); font-weight: 600; }',

		/* Cards & Collapsibles */
		'.sm-wrap .xui-card, .xui-modal-backdrop .xui-card { background: var(--obs-bg1); border: 1px solid var(--obs-line); border-radius: var(--obs-r); overflow: visible; box-shadow: none; }',
		'.sm-wrap .obs-px-topbar.xui-card { position: relative; z-index: 60; padding: var(--obs-pad-head-y) var(--obs-pad-head-x); margin-bottom: var(--obs-gap); overflow: visible; }',
		'.sm-wrap .xui-card-head, .xui-modal-backdrop .xui-card-head { padding: var(--obs-pad-head-y) var(--obs-pad-head-x); border-bottom: 1px solid var(--obs-line); display: flex; align-items: center; justify-content: space-between; gap: var(--obs-gap-sm); flex-wrap: wrap; font-family: var(--obs-sans); font-size: var(--xui-text-md); font-weight: 600; color: var(--obs-text); }',
		'.sm-wrap .xui-card-sub, .xui-modal-backdrop .xui-card-sub { font-family: var(--obs-sans); font-size: var(--xui-text-xs); font-weight: 400; color: var(--obs-text3); margin-top: 2px; line-height: 1.4; }',
		'.sm-wrap .xui-card-body, .xui-modal-backdrop .xui-card-body { padding: var(--obs-pad-card-y) var(--obs-pad-card-x); }',
		'.sm-wrap .xui-collapse, .xui-modal-backdrop .xui-collapse { background: var(--obs-bg1); border: 1px solid var(--obs-line); border-radius: var(--obs-r); overflow: hidden; box-shadow: none; }',
		'.sm-wrap .xui-collapse-head, .xui-modal-backdrop .xui-collapse-head { appearance: none; background-image: none; box-shadow: none; margin: 0; width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: var(--obs-pad-head-y) var(--obs-pad-head-x); border: none; background: transparent; color: var(--obs-text); font-family: var(--obs-sans); font-size: var(--xui-text-md); font-weight: 600; cursor: pointer; text-align: left; transition: background-color .14s ease; }',
		'.sm-wrap .xui-collapse-head:hover, .xui-modal-backdrop .xui-collapse-head:hover { background: var(--obs-bg2); }',
		'.sm-wrap .xui-collapse-body, .xui-modal-backdrop .xui-collapse-body { display: flex; flex-direction: column; gap: var(--obs-gap); padding: var(--obs-pad-card-y) var(--obs-pad-card-x); border-top: 1px solid var(--obs-line); }',
		'.sm-wrap .xui-collapse-body[hidden], .xui-modal-backdrop .xui-collapse-body[hidden] { display: none !important; }',

		/* Tables, Action Alignment & Drag-Reorder */
		'.sm-wrap .xui-table-wrap, .xui-modal-backdrop .xui-table-wrap { width: 100%; overflow-x: auto; background: var(--obs-bg1); border: 1px solid var(--obs-line); border-radius: var(--obs-r); }',
		'.sm-wrap .xui-card > .xui-table-wrap, .xui-modal-backdrop .xui-card > .xui-table-wrap { border: none; border-radius: 0; border-top: 1px solid var(--obs-line); }',
		'.sm-wrap .xui-card-head + .xui-table-wrap, .xui-modal-backdrop .xui-card-head + .xui-table-wrap { border-top: none; }',
		'.sm-wrap .xui-table, .xui-modal-backdrop .xui-table { width: 100%; border-collapse: collapse; font-family: var(--obs-sans); font-size: var(--xui-text-sm); font-weight: 400; background: transparent; border: none; box-shadow: none; }',
		'.sm-wrap .xui-table th, .xui-modal-backdrop .xui-table th { color: var(--obs-text2); background: var(--obs-bg2); font-family: var(--obs-sans); font-size: var(--xui-text-xs); font-weight: 500; padding: var(--obs-pad-cell-y) var(--obs-pad-cell-x); text-align: left; border-bottom: 1px solid var(--obs-line); white-space: nowrap; }',
		'.sm-wrap .xui-table td, .xui-modal-backdrop .xui-table td { padding: var(--obs-pad-cell-y) var(--obs-pad-cell-x); border-bottom: 1px solid var(--obs-line); vertical-align: middle; color: var(--obs-text); font-size: var(--xui-text-sm); font-weight: 400; }',
		'.sm-wrap .xui-table tr:last-child td, .xui-modal-backdrop .xui-table tr:last-child td { border-bottom: none; }',
		'.sm-wrap .xui-table tbody tr:hover, .xui-modal-backdrop .xui-table tbody tr:hover { background: var(--obs-row-hover, var(--obs-bg2)); }',
		'.sm-wrap .xui-table .num, .xui-modal-backdrop .xui-table .num { text-align: right; font-variant-numeric: tabular-nums; }',
		'.sm-wrap .xui-table th.xui-col-tight, .sm-wrap .xui-table td.xui-col-tight, .xui-modal-backdrop .xui-table th.xui-col-tight, .xui-modal-backdrop .xui-table td.xui-col-tight { width: 1%; white-space: nowrap; }',
		'.sm-wrap .xui-cell-inline, .xui-modal-backdrop .xui-cell-inline, .sm-wrap .xui-table .xui-node-actions, .xui-modal-backdrop .xui-table .xui-node-actions { display: inline-flex; align-items: center; flex-wrap: nowrap; gap: 6px; white-space: nowrap; flex-shrink: 0; }',
		'.sm-wrap .xui-route-idx, .xui-modal-backdrop .xui-route-idx { display: inline-block; min-width: 2ch; text-align: right; color: var(--obs-text3); font-variant-numeric: tabular-nums; }',
		'.sm-wrap .xui-cell-pills, .xui-modal-backdrop .xui-cell-pills { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; max-width: none; min-width: 0; }',
		'.sm-wrap .xui-route-name, .xui-modal-backdrop .xui-route-name { max-width: 340px; min-width: 120px; overflow-wrap: anywhere; line-height: 1.35; font-weight: 500; }',
		'.sm-wrap .xui-table .xui-tag, .xui-modal-backdrop .xui-table .xui-tag { max-width: 100%; vertical-align: middle; }',
		'.sm-wrap .xui-table .xui-cell-pills .xui-tag, .xui-modal-backdrop .xui-table .xui-cell-pills .xui-tag { white-space: normal; overflow-wrap: anywhere; line-height: 1.35; text-align: left; }',
		'.sm-wrap .xui-table .xui-cell-pills.nowrap .xui-tag, .xui-modal-backdrop .xui-table .xui-cell-pills.nowrap .xui-tag { white-space: nowrap; overflow-wrap: normal; }',
		'.sm-wrap .xui-drag-handle { cursor: grab; user-select: none; display: inline-flex; align-items: center; gap: 4px; color: var(--obs-text3); padding: 2px 4px; border-radius: 4px; flex: 0 0 auto; }',
		'.sm-wrap .xui-drag-handle:hover { color: var(--obs-text); background: var(--obs-bg2); }',
		'.sm-wrap .xui-table tr.xui-dragging, .sm-wrap .xui-row-dragging { opacity: 0.45; background: var(--obs-bg2); }',
		'.sm-wrap .xui-table tr.xui-drag-over-top td, .sm-wrap .xui-row-dragover { box-shadow: inset 0 2px 0 0 var(--obs-accent); }',
		'.sm-wrap .xui-table tr.xui-drag-over-bottom td { box-shadow: inset 0 -2px 0 0 var(--obs-accent); }',

		/* Tags & Interactive Toggle Chips */
		'.sm-wrap .xui-tag, .xui-modal-backdrop .xui-tag { display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: 5px; font-family: var(--obs-sans); font-size: var(--xui-text-xs); font-weight: 500; line-height: 1.4; border: 1px solid transparent; color: var(--obs-text2); background: var(--obs-bg2); white-space: nowrap; }',
		'.sm-wrap .xui-tag.proto, .sm-wrap .xui-tag.direct, .sm-wrap .xui-tag.geo-ip, .xui-modal-backdrop .xui-tag.proto, .xui-modal-backdrop .xui-tag.direct, .xui-modal-backdrop .xui-tag.geo-ip { color: var(--obs-mint); background: color-mix(in srgb, var(--obs-mint) 12%, transparent); }',
		'.sm-wrap .xui-tag.direct, .sm-wrap .xui-tag.balancer, .xui-modal-backdrop .xui-tag.direct, .xui-modal-backdrop .xui-tag.balancer { border-color: color-mix(in srgb, currentColor 45%, transparent); }',
		'.sm-wrap .xui-tag.transport, .sm-wrap .xui-tag.attr, .sm-wrap .xui-tag.addr, .xui-modal-backdrop .xui-tag.transport, .xui-modal-backdrop .xui-tag.attr, .xui-modal-backdrop .xui-tag.addr { background: var(--obs-bg2); border-color: var(--obs-line); color: var(--obs-text2); }',
		'.sm-wrap .xui-tag.addr, .sm-wrap .xui-tag.obs-mono, .sm-wrap .xui-tag.xui-mono, .xui-modal-backdrop .xui-tag.addr, .xui-modal-backdrop .xui-tag.obs-mono, .xui-modal-backdrop .xui-tag.xui-mono { font-family: var(--obs-mono); font-variant-numeric: tabular-nums; }',
		'.sm-wrap .xui-tag.tls, .sm-wrap .xui-tag.balancer, .sm-wrap .xui-tag.geo-site, .xui-modal-backdrop .xui-tag.tls, .xui-modal-backdrop .xui-tag.balancer, .xui-modal-backdrop .xui-tag.geo-site { color: var(--obs-magenta); background: color-mix(in srgb, var(--obs-magenta) 12%, transparent); }',
		'.sm-wrap .xui-tag.block, .xui-modal-backdrop .xui-tag.block { color: var(--obs-red); background: color-mix(in srgb, var(--obs-red) 12%, transparent); }',
		'.sm-wrap .xui-tag.net, .xui-modal-backdrop .xui-tag.net { color: var(--obs-accent); background: color-mix(in srgb, var(--obs-accent) 12%, transparent); }',
		'.sm-wrap .xui-tag.warn, .xui-modal-backdrop .xui-tag.warn { color: var(--obs-amber); background: color-mix(in srgb, var(--obs-amber) 12%, transparent); }',
		'.sm-wrap .xui-tag.count, .xui-modal-backdrop .xui-tag.count { background: var(--obs-bg2); border-color: var(--obs-line); color: var(--obs-text2); font-variant-numeric: tabular-nums; }',
		'.sm-wrap .xui-tag.muted, .xui-modal-backdrop .xui-tag.muted { color: var(--obs-text3); background: var(--obs-bg2); }',

		'.sm-wrap .xui-chip, .sm-wrap button.xui-tag[aria-pressed], .sm-wrap .xui-tag[aria-pressed],',
		'.xui-modal-backdrop .xui-chip, .xui-modal-backdrop button.xui-tag[aria-pressed], .xui-modal-backdrop .xui-tag[aria-pressed] {',
		'  appearance: none; -webkit-appearance: none; background-image: none; box-shadow: none; margin: 0;',
		'  height: var(--obs-ctrl-h-sm); min-height: var(--obs-ctrl-h-sm); padding: 0 10px; border-radius: 6px;',
		'  border: 1px solid var(--obs-line2); background: var(--obs-bg0); color: var(--obs-text2);',
		'  font-family: var(--obs-sans); font-size: var(--xui-text-sm); font-weight: 500; line-height: 1;',
		'  cursor: pointer; display: inline-flex; align-items: center; gap: 5px; transition: all .15s ease;',
		'}',
		'.sm-wrap .xui-chip.obs-mono, .sm-wrap .xui-chip.xui-mono, .xui-modal-backdrop .xui-chip.obs-mono, .xui-modal-backdrop .xui-chip.xui-mono { font-family: var(--obs-mono); font-variant-numeric: tabular-nums; }',
		'.sm-wrap .xui-chip:hover:not(:disabled), .sm-wrap .xui-tag[aria-pressed]:hover:not(:disabled),',
		'.xui-modal-backdrop .xui-chip:hover:not(:disabled), .xui-modal-backdrop .xui-tag[aria-pressed]:hover:not(:disabled) {',
		'  border-color: var(--obs-accent); color: var(--obs-text); background: var(--obs-bg2);',
		'}',
		'.sm-wrap .xui-chip[aria-pressed="true"], .sm-wrap .xui-chip.active, .sm-wrap .xui-tag[aria-pressed="true"],',
		'.xui-modal-backdrop .xui-chip[aria-pressed="true"], .xui-modal-backdrop .xui-chip.active, .xui-modal-backdrop .xui-tag[aria-pressed="true"] {',
		'  background: color-mix(in srgb, var(--obs-accent) 18%, var(--obs-bg1)); border-color: var(--obs-accent); color: var(--obs-accent); font-weight: 600;',
		'}',

		/* Dirty-Field Indicators */
		'.sm-wrap .xui-dirty-dot, .xui-modal-backdrop .xui-dirty-dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: var(--obs-amber, #f59e0b); flex: 0 0 auto; vertical-align: middle; box-shadow: 0 0 0 2px color-mix(in srgb, var(--obs-amber, #f59e0b) 22%, transparent); }',
		'.sm-wrap .xui-dirty-badge, .xui-modal-backdrop .xui-dirty-badge { display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 8px; border-radius: 999px; font-family: var(--obs-sans); font-size: var(--xui-text-xs); font-weight: 500; background: color-mix(in srgb, var(--obs-amber, #f59e0b) 14%, transparent); color: var(--obs-amber, #f59e0b); border: 1px solid color-mix(in srgb, var(--obs-amber, #f59e0b) 35%, transparent); white-space: nowrap; }',
		'.sm-wrap .xui-field-dirty, .xui-modal-backdrop .xui-field-dirty { position: relative; }',
		'.sm-wrap .xui-field-dirty > .obs-set-info:not(:has(.xui-dirty-dot))::before, .sm-wrap .xui-field-dirty > .xui-form-label:not(:has(.xui-dirty-dot))::before, .xui-modal-backdrop .xui-field-dirty > .xui-form-label:not(:has(.xui-dirty-dot))::before { content: ""; display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: var(--obs-amber, #f59e0b); margin-right: 6px; vertical-align: middle; flex-shrink: 0; }',

		/* Checkboxes */
		'.sm-wrap .xui-cb, .sm-wrap .xui-geo-item input[type="checkbox"], .sm-wrap .xui-checkbox input[type="checkbox"],',
		'.xui-modal-backdrop .xui-cb, .xui-modal-backdrop .xui-geo-item input[type="checkbox"], .xui-modal-backdrop .xui-modal input[type="checkbox"], .xui-modal-backdrop input[type="checkbox"] {',
		'  appearance: auto; -webkit-appearance: checkbox; accent-color: var(--obs-accent);',
		'  width: 15px; height: 15px; min-width: 15px; min-height: 15px; margin: 0; padding: 0;',
		'  cursor: pointer; flex-shrink: 0; box-shadow: none; background: transparent;',
		'}',

		/* Node Typography, Traffic, Latency, Alerts */
		'.sm-wrap .xui-node-name, .xui-modal-backdrop .xui-node-name { display: block; color: var(--obs-text); font-family: var(--obs-sans); font-size: var(--xui-text-sm); font-weight: 600; margin-bottom: 4px; overflow-wrap: anywhere; }',
		'.sm-wrap .xui-node-meta, .xui-modal-backdrop .xui-node-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; }',
		'.sm-wrap .xui-traffic, .xui-modal-backdrop .xui-traffic { display: inline-flex; align-items: center; gap: 8px; font-family: var(--obs-mono); font-size: var(--xui-text-xs); font-weight: 400; font-variant-numeric: tabular-nums; white-space: nowrap; }',
		'.sm-wrap .xui-traffic .up, .xui-modal-backdrop .xui-traffic .up { color: var(--obs-mint); }',
		'.sm-wrap .xui-traffic .down, .xui-modal-backdrop .xui-traffic .down { color: var(--obs-accent); }',
		'.sm-wrap .xui-latency, .xui-modal-backdrop .xui-latency { font-family: var(--obs-mono); font-size: var(--xui-text-xs); font-weight: 600; font-variant-numeric: tabular-nums; }',
		'.sm-wrap .xui-latency.ok, .xui-modal-backdrop .xui-latency.ok { color: var(--obs-mint); }',
		'.sm-wrap .xui-latency.warn, .xui-modal-backdrop .xui-latency.warn { color: var(--obs-amber); }',
		'.sm-wrap .xui-latency.err, .xui-modal-backdrop .xui-latency.err { color: var(--obs-red); }',
		'.sm-wrap .xui-alert, .xui-modal-backdrop .xui-alert { display: flex; align-items: flex-start; gap: 10px; padding: var(--obs-pad-head-y) var(--obs-pad-head-x); border-radius: 8px; font-family: var(--obs-sans); font-size: var(--xui-text-sm); font-weight: 400; line-height: 1.45; border: 1px solid var(--obs-line); color: var(--obs-text2); background: var(--obs-bg1); }',
		'.sm-wrap .xui-alert.info, .xui-modal-backdrop .xui-alert.info { color: var(--obs-accent); background: color-mix(in srgb, var(--obs-accent) 8%, var(--obs-bg1)); border-color: color-mix(in srgb, var(--obs-accent) 32%, var(--obs-line)); }',
		'.sm-wrap .xui-alert.warn, .xui-modal-backdrop .xui-alert.warn { color: var(--obs-amber); background: color-mix(in srgb, var(--obs-amber) 8%, var(--obs-bg1)); border-color: color-mix(in srgb, var(--obs-amber) 32%, var(--obs-line)); }',
		'.sm-wrap .xui-alert.ok, .xui-modal-backdrop .xui-alert.ok { color: var(--obs-mint); background: color-mix(in srgb, var(--obs-mint) 8%, var(--obs-bg1)); border-color: color-mix(in srgb, var(--obs-mint) 32%, var(--obs-line)); }',
		'.sm-wrap .xui-alert.err, .xui-modal-backdrop .xui-alert.err { color: var(--obs-red); background: color-mix(in srgb, var(--obs-red) 8%, var(--obs-bg1)); border-color: color-mix(in srgb, var(--obs-red) 32%, var(--obs-line)); }',

		/* Modals */
		'.xui-modal-backdrop { position: fixed; inset: 0; z-index: 1050; background: var(--obs-backdrop, rgba(6, 9, 14, 0.62)); backdrop-filter: blur(3px); display: flex; align-items: center; justify-content: center; padding: 16px; }',
		'.xui-modal { background: var(--obs-bg1); color: var(--obs-text); border: 1px solid var(--obs-line2); border-radius: 12px; width: min(600px, 100%); max-height: 90vh; display: flex; flex-direction: column; box-shadow: var(--obs-shadow-lg, 0 20px 50px rgba(0,0,0,.45)); overflow: hidden; }',
		'.xui-modal.wide { width: min(860px, 100%); }',
		'.xui-modal.wide.catalog { width: min(1040px, 100%); }',
		'.xui-modal-head { padding: 14px 18px; border-bottom: 1px solid var(--obs-line); background: var(--obs-bg1); display: flex; align-items: center; justify-content: space-between; gap: 10px; font-family: var(--obs-sans); font-size: var(--xui-text-lg); font-weight: 600; color: var(--obs-text); }',
		'.xui-modal-body { padding: 16px 18px; overflow-y: auto; flex: 1; background: var(--obs-bg1); }',
		'.xui-modal-foot { padding: 12px 18px; border-top: 1px solid var(--obs-line); background: var(--obs-bg1); display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }',

		/* Forms & Switches */
		'.sm-wrap .xui-form, .xui-modal-backdrop .xui-form { display: flex; flex-direction: column; gap: var(--obs-gap); }',
		'.xui-modal-backdrop .xui-form > textarea, .xui-modal-backdrop .xui-form > textarea.obs-inp, .xui-modal-backdrop .obs-ws-export-textarea { display: block; width: 100%; max-width: 100%; box-sizing: border-box; }',
		'.sm-wrap .xui-form-row, .xui-modal-backdrop .xui-form-row { display: grid; grid-template-columns: 180px minmax(0, 1fr); align-items: start; gap: var(--obs-gap); min-height: var(--obs-ctrl-h); margin: 0; }',
		'.sm-wrap .xui-form-row.align-top, .xui-modal-backdrop .xui-form-row.align-top { align-items: start; }',
		'.sm-wrap .xui-form-label, .xui-modal-backdrop .xui-form-label { text-align: right; color: var(--obs-text2); font-family: var(--obs-sans); font-size: var(--xui-text-sm); font-weight: 500; line-height: 1.35; min-height: var(--obs-ctrl-h); display: flex; align-items: center; justify-content: flex-end; gap: 5px; }',
		'.sm-wrap .xui-form-ctrl, .xui-modal-backdrop .xui-form-ctrl { min-width: 0; min-height: var(--obs-ctrl-h); display: flex; align-items: center; flex-wrap: wrap; gap: 6px 8px; }',
		'.sm-wrap .xui-form-ctrl > .obs-set-input-row, .xui-modal-backdrop .xui-form-ctrl > .obs-set-input-row { min-height: var(--obs-ctrl-h); }',
		'.sm-wrap .xui-form-ctrl > .obs-inp, .sm-wrap .xui-form-ctrl > .xui-inp, .sm-wrap .xui-form-ctrl > .xui-input, .sm-wrap .xui-form-ctrl > .xui-select, .sm-wrap .xui-form-ctrl > input:not([type="checkbox"]):not([type="radio"]), .sm-wrap .xui-form-ctrl > select, .sm-wrap .xui-form-ctrl > textarea, .sm-wrap .xui-form-ctrl > .obs-set-input-row, .sm-wrap .xui-form-ctrl > .obs-px-validated-field,',
		'.xui-modal-backdrop .xui-form-ctrl > .obs-inp, .xui-modal-backdrop .xui-form-ctrl > .xui-inp, .xui-modal-backdrop .xui-form-ctrl > .xui-input, .xui-modal-backdrop .xui-form-ctrl > .xui-select, .xui-modal-backdrop .xui-form-ctrl > input:not([type="checkbox"]):not([type="radio"]), .xui-modal-backdrop .xui-form-ctrl > select, .xui-modal-backdrop .xui-form-ctrl > textarea, .xui-modal-backdrop .xui-form-ctrl > .obs-set-input-row, .xui-modal-backdrop .xui-form-ctrl > .obs-px-validated-field { flex: 1 1 180px; min-width: 0; }',

		'.sm-wrap .xui-switch, .xui-modal-backdrop .xui-switch { appearance: none; -webkit-appearance: none; background-image: none; box-shadow: none; margin: 0; position: relative; width: 36px; height: 20px; min-width: 36px; min-height: 20px; flex: 0 0 36px; padding: 0; border: 1px solid var(--obs-line2); border-radius: 999px; background: var(--obs-bg3); cursor: pointer; vertical-align: middle; transition: background-color .16s ease, border-color .16s ease; }',
		'.sm-wrap .xui-switch::before, .xui-modal-backdrop .xui-switch::before { content: ""; position: absolute; width: 14px; height: 14px; left: 2px; top: 2px; border-radius: 50%; background: var(--obs-text3); transition: transform .16s ease, background-color .16s ease; }',
		'.sm-wrap .xui-switch[aria-pressed="true"], .xui-modal-backdrop .xui-switch[aria-pressed="true"] { background: var(--obs-accent); border-color: var(--obs-accent); }',
		'.sm-wrap .xui-switch[aria-pressed="true"]::before, .xui-modal-backdrop .xui-switch[aria-pressed="true"]::before { background: var(--sm-btn-primary-fg, #fff); transform: translateX(16px); }',
		'.sm-wrap .xui-switch:disabled, .xui-modal-backdrop .xui-switch:disabled { opacity: .45; cursor: not-allowed; }',
		'.sm-wrap .xui-switch-knob, .xui-modal-backdrop .xui-switch-knob { display: none; }',

		/* Geo Browser, Selected Strip, Route Test & Lists */
		'.sm-wrap .xui-selected-bar, .xui-modal-backdrop .xui-selected-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 8px 10px; background: var(--obs-bg0); border: 1px solid var(--obs-line); border-radius: 8px; max-height: 88px; overflow-y: auto; }',
		'.sm-wrap .xui-geo-browser, .xui-modal-backdrop .xui-geo-browser { display: grid; grid-template-columns: minmax(240px, 310px) minmax(0, 1fr); gap: var(--obs-gap); height: 420px; }',
		'.sm-wrap .xui-geo-browser.catalog, .xui-modal-backdrop .xui-geo-browser.catalog { grid-template-columns: minmax(320px, 1.15fr) minmax(260px, 0.85fr); height: min(56vh, 520px); }',
		'.sm-wrap .xui-geo-list, .xui-modal-backdrop .xui-geo-list { border: 1px solid var(--obs-line); border-radius: 8px; overflow-y: auto; background: var(--obs-bg0); }',
		'.sm-wrap .xui-geo-item, .xui-modal-backdrop .xui-geo-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: var(--obs-pad-cell-y) 10px; min-height: var(--obs-ctrl-h-sm); border-bottom: 1px solid var(--obs-line); cursor: pointer; font-family: var(--obs-sans); font-size: var(--xui-text-sm); font-weight: 500; line-height: 1.35; color: var(--obs-text); }',
		'.sm-wrap .xui-geo-item .xui-geo-tag, .xui-modal-backdrop .xui-geo-item .xui-geo-tag, .sm-wrap .xui-geo-item .obs-mono, .xui-modal-backdrop .xui-geo-item .obs-mono { font-family: var(--obs-mono); font-size: var(--xui-text-sm); font-weight: 500; }',
		'.sm-wrap .xui-geo-item .xui-tag.count, .xui-modal-backdrop .xui-geo-item .xui-tag.count { font-size: var(--xui-text-xs); }',
		'.sm-wrap .xui-geo-desc, .xui-modal-backdrop .xui-geo-desc, .sm-wrap .xui-geo-item .xui-geo-desc, .xui-modal-backdrop .xui-geo-item .xui-geo-desc { margin-top: 4px; color: var(--obs-text3); background: transparent; padding: 0; border: none; border-radius: 0; font-family: var(--obs-sans); font-size: var(--xui-text-xs); font-weight: 400; line-height: 1.4; white-space: normal; overflow-wrap: anywhere; }',
		'.sm-wrap .xui-geo-desc.obs-mono, .xui-modal-backdrop .xui-geo-desc.obs-mono, .sm-wrap .xui-geo-item .xui-geo-desc.obs-mono, .xui-modal-backdrop .xui-geo-item .xui-geo-desc.obs-mono { font-family: var(--obs-mono); font-size: var(--xui-text-xs); font-weight: 400; word-break: break-all; }',
		'.sm-wrap .xui-form-hint, .xui-modal-backdrop .xui-form-hint { display: block; margin-top: 4px; color: var(--obs-text3); background: transparent; padding: 0; border: none; font-family: var(--obs-sans); font-size: var(--xui-text-xs); font-weight: 400; line-height: 1.4; white-space: normal; overflow-wrap: anywhere; }',
		'.sm-wrap .xui-geo-item:last-child, .xui-modal-backdrop .xui-geo-item:last-child { border-bottom: none; }',
		'.sm-wrap .xui-geo-item:hover, .xui-modal-backdrop .xui-geo-item:hover { background: var(--obs-row-hover, var(--obs-bg2)); }',
		'.sm-wrap .xui-geo-item.selected, .xui-modal-backdrop .xui-geo-item.selected { background: var(--obs-bg2); border-left: 2px solid var(--obs-accent); }',
		'.sm-wrap .xui-geo-preview, .xui-modal-backdrop .xui-geo-preview { border: 1px solid var(--obs-line); border-radius: 8px; overflow-y: auto; background: var(--obs-bg0); padding: 12px; }',
		'.sm-wrap .xui-geo-preview-item, .xui-modal-backdrop .xui-geo-preview-item { font-family: var(--obs-mono); font-size: var(--xui-text-xs); font-weight: 400; padding: 3px 6px; border-radius: 4px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }',
		'.sm-wrap .xui-geo-preview-item:hover, .xui-modal-backdrop .xui-geo-preview-item:hover { background: var(--obs-row-hover, var(--obs-bg2)); }',
		'.sm-wrap .xui-geo-hl, .xui-modal-backdrop .xui-geo-hl { background: color-mix(in srgb, var(--obs-accent) 28%, transparent); color: var(--obs-text); padding: 0 2px; border-radius: 3px; font-weight: 600; }',
		'.sm-wrap .xui-geo-case-btn, .xui-modal-backdrop .xui-geo-case-btn { font-family: var(--obs-mono); font-weight: 600; min-width: 34px; justify-content: center; }',
		'.sm-wrap .xui-geo-case-btn.active, .xui-modal-backdrop .xui-geo-case-btn.active { border-color: var(--obs-accent); color: var(--obs-accent); background: color-mix(in srgb, var(--obs-accent) 14%, var(--obs-bg0)); }',
		'.sm-wrap .xui-geo-list-card, .xui-modal-backdrop .xui-geo-list-card { border: 1px solid var(--obs-line); border-radius: 8px; overflow: hidden; background: var(--obs-bg0); }',
		'.sm-wrap .xui-geo-row, .xui-modal-backdrop .xui-geo-row { display: flex; align-items: center; justify-content: space-between; gap: var(--obs-gap-sm); padding: var(--obs-pad-head-y) var(--obs-pad-head-x); border-bottom: 1px solid var(--obs-line); font-family: var(--obs-sans); font-size: var(--xui-text-sm); font-weight: 400; flex-wrap: wrap; }',
		'.sm-wrap .xui-geo-row:last-child, .xui-modal-backdrop .xui-geo-row:last-child { border-bottom: none; }',
		'.sm-wrap .xui-route-test-bar, .xui-modal-backdrop .xui-route-test-bar { display: flex; align-items: center; gap: var(--obs-gap-sm); flex-wrap: wrap; }',
		'.sm-wrap .xui-route-test-result, .xui-modal-backdrop .xui-route-test-result { margin-top: var(--obs-gap); padding: var(--obs-pad-card-y) var(--obs-pad-card-x); border-radius: var(--obs-r); border: 1px solid var(--obs-line); background: var(--obs-bg1); }',
		'.sm-wrap .xui-settings-grid, .xui-modal-backdrop .xui-settings-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: var(--obs-gap); }',
		'.sm-wrap .xui-empty, .xui-modal-backdrop .xui-empty { padding: 24px 16px; text-align: center; font-family: var(--obs-sans); font-size: var(--xui-text-sm); font-weight: 400; color: var(--obs-text3); }',
		'.sm-wrap .xui-progress, .xui-modal-backdrop .xui-progress { height: 6px; border-radius: 999px; overflow: hidden; background: var(--obs-bg3); }',
		'.sm-wrap .xui-progress > span, .xui-modal-backdrop .xui-progress > span { display: block; height: 100%; border-radius: inherit; background: var(--obs-accent); }',
		'.sm-wrap .xui-checkbox-list, .xui-modal-backdrop .xui-checkbox-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: var(--obs-gap-sm); width: 100%; }',
		'.sm-wrap .xui-checkbox, .xui-modal-backdrop .xui-checkbox { display: flex; align-items: center; gap: 8px; padding: var(--obs-pad-cell-y) 10px; border: 1px solid var(--obs-line); border-radius: var(--obs-r-sm); background: var(--obs-bg0); color: var(--obs-text2); font-family: var(--obs-sans); font-size: var(--xui-text-sm); font-weight: 400; cursor: pointer; transition: border-color .15s ease, background-color .15s ease; }',
		'.sm-wrap .xui-checkbox:hover, .xui-modal-backdrop .xui-checkbox:hover { border-color: var(--obs-accent); color: var(--obs-text); }',
		'.sm-wrap .xui-checkbox:has(input:checked), .xui-modal-backdrop .xui-checkbox:has(input:checked) { border-color: var(--obs-accent); color: var(--obs-text); background: color-mix(in srgb, var(--obs-accent) 10%, var(--obs-bg0)); }',
		'.sm-wrap .xui-settings-actions { position: sticky; bottom: 8px; z-index: 20; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; padding: var(--obs-pad-head-y) var(--obs-pad-head-x); border: 1px solid var(--obs-line2); border-radius: var(--obs-r); background: color-mix(in srgb, var(--obs-bg1) 94%, transparent); box-shadow: var(--obs-shadow, 0 8px 24px rgba(0,0,0,.18)); backdrop-filter: blur(8px); }',
		'.sm-wrap .xui-subscription-grid, .xui-modal-backdrop .xui-subscription-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: var(--obs-gap-sm); }',

		/* Selectable Interface Cards & DNS Cards */
		'.sm-wrap .xui-dns-order-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: var(--obs-pad-head-y) var(--obs-pad-head-x); border: 1px solid var(--obs-line); border-radius: 8px; background: var(--obs-bg0); flex-wrap: wrap; }',
		'.sm-wrap .xui-dns-order-row.active { border-color: color-mix(in srgb, var(--obs-mint) 55%, var(--obs-line)); background: color-mix(in srgb, var(--obs-mint) 8%, var(--obs-bg0)); }',
		'.sm-wrap .xui-dns-order-left { display: flex; align-items: center; gap: 11px; min-width: 0; flex: 1 1 220px; }',
		'.sm-wrap .xui-dns-order-right { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }',
		'.sm-wrap .xui-dns-idx { width: 24px; height: 24px; border-radius: 999px; background: var(--obs-accent); color: var(--sm-btn-primary-fg, #0a1018); font-family: var(--obs-mono); font-size: var(--xui-text-xs); font-weight: 600; font-variant-numeric: tabular-nums; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }',
		'.sm-wrap .xui-dns-order-info { min-width: 0; }',
		'.sm-wrap .xui-dns-order-name { font-family: var(--obs-sans); font-size: var(--xui-text-md); font-weight: 600; color: var(--obs-text); line-height: 1.3; }',
		'.sm-wrap .xui-dns-order-url { font-family: var(--obs-mono); font-size: var(--xui-text-xs); font-weight: 400; color: var(--obs-text3); word-break: break-all; }',
		'.sm-wrap .xui-dns-grid, .sm-wrap .xui-iface-grid, .xui-modal-backdrop .xui-iface-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(215px, 1fr)); gap: var(--obs-gap-sm); width: 100%; }',
		'.sm-wrap .xui-dns-card, .sm-wrap .xui-iface-card, .xui-modal-backdrop .xui-iface-card { appearance: none; -webkit-appearance: none; background-image: none; box-shadow: none; margin: 0; position: relative; text-align: left; padding: var(--obs-pad-head-y) var(--obs-pad-head-x); border: 1px solid var(--obs-line); border-radius: 8px; background: var(--obs-bg0); color: var(--obs-text); cursor: pointer; display: flex; flex-direction: column; gap: 5px; width: 100%; min-width: 0; transition: border-color .15s ease, background-color .15s ease; }',
		'.sm-wrap .xui-dns-card:hover, .sm-wrap .xui-iface-card:hover, .xui-modal-backdrop .xui-iface-card:hover { border-color: var(--obs-accent); background: var(--obs-bg2); }',
		'.sm-wrap .xui-dns-card.selected, .sm-wrap .xui-iface-card.selected, .xui-modal-backdrop .xui-iface-card.selected { border-color: color-mix(in srgb, var(--obs-mint) 70%, var(--obs-line)); background: color-mix(in srgb, var(--obs-mint) 10%, var(--obs-bg0)); }',
		'.sm-wrap .xui-dns-check, .sm-wrap .xui-iface-check, .xui-modal-backdrop .xui-iface-check { position: absolute; top: -6px; right: -6px; width: 18px; height: 18px; border-radius: 999px; background: var(--obs-mint); color: #0b1510; font-family: var(--obs-sans); font-size: var(--xui-text-xs); font-weight: 600; display: inline-flex; align-items: center; justify-content: center; box-shadow: 0 2px 6px rgba(0,0,0,.25); }',
		'.sm-wrap .xui-dns-card-top, .sm-wrap .xui-iface-top, .xui-modal-backdrop .xui-iface-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; min-width: 0; }',
		'.sm-wrap .xui-dns-card-name { font-family: var(--obs-sans); font-size: var(--xui-text-sm); font-weight: 600; color: var(--obs-text); }',
		'.sm-wrap .xui-iface-name, .xui-modal-backdrop .xui-iface-name { font-family: var(--obs-mono); font-size: var(--xui-text-sm); font-weight: 600; color: var(--obs-text); display: inline-flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
		'.sm-wrap .xui-iface-dot, .xui-modal-backdrop .xui-iface-dot { width: 7px; height: 7px; border-radius: 50%; flex: 0 0 auto; background: var(--obs-text3); }',
		'.sm-wrap .xui-iface-dot.up, .xui-modal-backdrop .xui-iface-dot.up { background: var(--obs-mint); }',
		'.sm-wrap .xui-dns-card-host, .sm-wrap .xui-iface-meta, .xui-modal-backdrop .xui-iface-meta { font-family: var(--obs-mono); font-size: var(--xui-text-xs); font-weight: 400; color: var(--obs-text3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; width: 100%; text-align: left; }',
		'.sm-wrap .xui-iface-meta, .xui-modal-backdrop .xui-iface-meta { font-family: var(--obs-sans); }',

		/* Unified Proxy Dashboard (.xui-dash-*) */
		'.sm-wrap .xui-dash-stack { display: flex; flex-direction: column; gap: var(--obs-gap); }',
		'.sm-wrap .xui-dash-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--obs-gap-sm); }',
		'.sm-wrap .xui-dash-kpi { background: var(--obs-bg1); border: 1px solid var(--obs-line); border-radius: var(--obs-r); padding: var(--obs-pad-card-y) var(--obs-pad-card-x); display: flex; flex-direction: column; gap: var(--obs-gap-sm); min-width: 0; }',
		'.sm-wrap .xui-dash-kpi-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 20px; }',
		'.sm-wrap .xui-dash-kpi-label { font-family: var(--obs-sans); font-size: var(--xui-text-xs); font-weight: 500; color: var(--obs-text3); letter-spacing: 0.01em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
		'.sm-wrap .xui-dash-kpi-val { font-family: var(--obs-sans); font-size: calc(17px * var(--obs-fs-mult)); font-weight: 600; font-variant-numeric: tabular-nums; line-height: 1.25; color: var(--obs-text); display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 10px; min-height: 22px; }',
		'.sm-wrap .xui-dash-kpi-sub { font-family: var(--obs-sans); font-size: var(--xui-text-xs); font-weight: 400; color: var(--obs-text3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
		'.sm-wrap .xui-dash-nodes-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(255px, 1fr)); gap: var(--obs-gap-sm); }',
		'.sm-wrap .xui-dash-node { display: flex; flex-direction: column; gap: var(--obs-gap-sm); padding: var(--obs-pad-head-y) var(--obs-pad-head-x); border: 1px solid var(--obs-line); border-radius: 8px; background: var(--obs-bg0); min-width: 0; transition: border-color .15s ease, background-color .15s ease; }',
		'.sm-wrap .xui-dash-node.is-working { border-color: color-mix(in srgb, var(--obs-mint) 50%, var(--obs-line)); background: color-mix(in srgb, var(--obs-mint) 5%, var(--obs-bg0)); }',
		'.sm-wrap .xui-dash-node.is-selected { border-color: var(--obs-accent); background: color-mix(in srgb, var(--obs-accent) 7%, var(--obs-bg0)); }',
		'.sm-wrap .xui-dash-node.is-error { border-color: color-mix(in srgb, var(--obs-red) 50%, var(--obs-line)); }',
		'.sm-wrap .xui-dash-node.is-clickable { cursor: pointer; }',
		'.sm-wrap .xui-dash-node.is-clickable:hover { border-color: var(--obs-accent); }',
		'.sm-wrap .xui-dash-node-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }',
		'.sm-wrap .xui-dash-node-title { display: inline-flex; align-items: center; gap: 7px; min-width: 0; flex: 1 1 auto; font-family: var(--obs-sans); font-size: var(--xui-text-md); font-weight: 600; color: var(--obs-text); }',
		'.sm-wrap .xui-dash-node-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
		'.sm-wrap .xui-dash-node-sub { font-family: var(--obs-mono); font-size: var(--xui-text-xs); font-weight: 400; color: var(--obs-text3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
		'.sm-wrap .xui-dash-node-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-top: 7px; border-top: 1px solid color-mix(in srgb, var(--obs-line) 75%, transparent); font-family: var(--obs-mono); font-size: var(--xui-text-xs); font-variant-numeric: tabular-nums; color: var(--obs-text2); }',
		'.sm-wrap .xui-dash-dot { width: 8px; height: 8px; border-radius: 50%; flex: 0 0 auto; background: var(--obs-text3); margin: 3px 0 3px 3px; }',
		'.sm-wrap .xui-dash-dot.working { background: var(--obs-mint); box-shadow: 0 0 0 3px color-mix(in srgb, var(--obs-mint) 22%, transparent); }',
		'.sm-wrap .xui-dash-dot.ok { background: var(--obs-mint); }',
		'.sm-wrap .xui-dash-dot.warn { background: var(--obs-amber); }',
		'.sm-wrap .xui-dash-dot.err { background: var(--obs-red); }',
		'.sm-wrap .xui-dash-group-section { display: flex; flex-direction: column; gap: var(--obs-gap-sm); padding-top: var(--obs-gap); border-top: 1px solid var(--obs-line); }',
		'.sm-wrap .xui-dash-group-section:first-child { padding-top: 0; border-top: none; }',
		'.sm-wrap .xui-dash-group-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }',
		'.sm-wrap .xui-dash-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--obs-gap); align-items: stretch; }',
		'.sm-wrap .xui-dash-grid-2 > .xui-card { display: flex; flex-direction: column; min-width: 0; }',
		'.sm-wrap .xui-dash-list { display: flex; flex-direction: column; padding: 6px 8px; }',
		'.sm-wrap .xui-dash-row { display: flex; flex-direction: column; gap: 5px; padding: var(--obs-pad-cell-y) var(--obs-pad-cell-x); border-radius: 7px; border: 1px solid transparent; cursor: pointer; transition: background-color .12s ease, border-color .12s ease; }',
		'.sm-wrap .xui-dash-row + .xui-dash-row { border-top: 1px solid color-mix(in srgb, var(--obs-line) 55%, transparent); border-top-left-radius: 0; border-top-right-radius: 0; }',
		'.sm-wrap .xui-dash-row:hover { background: var(--obs-row-hover); }',
		'.sm-wrap .xui-dash-row.is-active { background: color-mix(in srgb, var(--obs-accent) 10%, transparent); border-color: color-mix(in srgb, var(--obs-accent) 45%, var(--obs-line)); border-radius: 7px; }',
		'.sm-wrap .xui-dash-row-line { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-width: 0; }',
		'.sm-wrap .xui-dash-row-left { display: flex; align-items: center; gap: 7px; min-width: 0; flex: 1 1 auto; overflow: hidden; }',
		'.sm-wrap .xui-dash-row-title { font-family: var(--obs-sans); font-size: var(--xui-text-sm); font-weight: 600; color: var(--obs-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
		'.sm-wrap .xui-dash-row-meta { font-family: var(--obs-mono); font-size: var(--xui-text-xs); font-weight: 400; font-variant-numeric: tabular-nums; color: var(--obs-text3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
		'.sm-wrap .xui-dash-row-right { display: flex; align-items: center; gap: 7px; flex: 0 0 auto; white-space: nowrap; font-family: var(--obs-mono); font-size: var(--xui-text-xs); font-variant-numeric: tabular-nums; }',
		'.sm-wrap .xui-dash-bar-track { width: 100%; height: 5px; border-radius: 999px; background: var(--obs-bg2); overflow: hidden; }',
		'.sm-wrap .xui-dash-bar-fill { display: block; height: 100%; border-radius: inherit; transition: width .25s ease; }',
		'.sm-wrap .xui-seg.sm, .xui-modal-backdrop .xui-seg.sm { height: var(--obs-ctrl-h-sm); }',
		'.sm-wrap .xui-seg.sm .xui-seg-btn, .xui-modal-backdrop .xui-seg.sm .xui-seg-btn { height: calc(var(--obs-ctrl-h-sm) - 2px); min-height: calc(var(--obs-ctrl-h-sm) - 2px); padding: 0 10px; font-size: var(--xui-text-xs); }',
		'.sm-wrap .xui-dash-head-left { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }',
		'.sm-wrap .xui-dash-head-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-left: auto; }',
		'.sm-wrap .xui-dash-empty { padding: 20px 16px; text-align: center; font-family: var(--obs-sans); font-size: var(--xui-text-sm); color: var(--obs-text3); }',
		'.sm-wrap .xui-dash-table-bar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--obs-gap-sm); padding: var(--obs-pad-head-y) var(--obs-pad-head-x); border-bottom: 1px solid var(--obs-line); background: var(--obs-bg0); }',
		'.sm-wrap .xui-dash-table-bar .xui-inp { flex: 1 1 240px; min-width: 200px; height: var(--obs-ctrl-h); min-height: var(--obs-ctrl-h); font-size: var(--obs-text-sm); }',
		'.sm-wrap .xui-dash-conns-wrap { overflow-x: auto; overflow-y: visible; -webkit-overflow-scrolling: touch; max-width: 100%; }',
		'.sm-wrap .xui-dash-conns-wrap .xui-table { border: none; border-radius: 0; table-layout: fixed; min-width: 860px; }',
		'.sm-wrap .xui-dash-conns-wrap .xui-table th.sortable { cursor: pointer; user-select: none; }',
		'.sm-wrap .xui-dash-conns-wrap .xui-table th.sortable:hover { color: var(--obs-text); }',
		'.sm-wrap .xui-dash-conns-wrap .xui-table td { vertical-align: middle; font-size: var(--xui-text-sm); }',
		'.sm-wrap .xui-dash-conns-wrap .xui-table .xui-tag { display: inline-block; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; box-sizing: border-box; vertical-align: middle; }',
		'.sm-wrap .xui-dash-conns-wrap .xui-table tr.sm-proxy-row { cursor: pointer; }',
		'.sm-wrap .xui-dash-conns-wrap .xui-table tr.sm-proxy-detail-row > td { background: var(--obs-bg0); padding: 12px 14px; }',
		'.sm-wrap .xui-dash-cell-main { font-family: var(--obs-sans); font-size: var(--xui-text-sm); font-weight: 500; color: var(--obs-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
		'.sm-wrap .xui-dash-cell-mono { font-family: var(--obs-mono); font-size: var(--xui-text-xs); font-weight: 400; color: var(--obs-text3); font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
		'.sm-wrap .xui-dash-tags { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; }',
		'.sm-wrap .xui-dash-domain-sec { display: flex; flex-direction: column; gap: 8px; }',
		'.sm-wrap .xui-dash-domain-sec + .xui-dash-domain-sec { padding-top: 10px; border-top: 1px solid var(--obs-line); }',
		'.sm-wrap .xui-dash-domain-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }',
		'.sm-wrap .xui-dash-domain-title { font-size: var(--xui-text-xs); font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: var(--obs-text3); }',
		'@media (max-width: 1060px) { .sm-wrap .xui-dash-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); } }',
		'@media (max-width: 960px) { .sm-wrap .xui-dash-grid-2 { grid-template-columns: minmax(0, 1fr); } }',
		'@media (max-width: 560px) { .sm-wrap .xui-dash-kpis { grid-template-columns: minmax(0, 1fr); } }',

		'@media (max-width: 700px) {',
		'  .sm-wrap .xui-geo-browser, .xui-modal-backdrop .xui-geo-browser, .sm-wrap .xui-geo-browser.catalog, .xui-modal-backdrop .xui-geo-browser.catalog { grid-template-columns: minmax(0, 1fr); height: auto; }',
		'  .sm-wrap .xui-geo-list, .sm-wrap .xui-geo-preview, .xui-modal-backdrop .xui-geo-list, .xui-modal-backdrop .xui-geo-preview { max-height: 320px; }',
		'  .sm-wrap .xui-toolbar-left, .sm-wrap .xui-toolbar-right, .xui-modal-backdrop .xui-toolbar-left, .xui-modal-backdrop .xui-toolbar-right { width: 100%; }',
		'  .sm-wrap .xui-settings-grid, .xui-modal-backdrop .xui-settings-grid { grid-template-columns: minmax(0, 1fr); }',
		'}',
		'@media (max-width: 640px) {',
		'  .sm-wrap .xui-form-row, .xui-modal-backdrop .xui-form-row { grid-template-columns: minmax(0, 1fr); gap: 6px; }',
		'  .sm-wrap .xui-form-label, .xui-modal-backdrop .xui-form-label { min-height: 0; text-align: left; justify-content: flex-start; padding-top: 0 !important; }',
		'  .sm-wrap .xui-seg, .xui-modal-backdrop .xui-seg { max-width: 100%; height: auto; flex-wrap: wrap; flex-shrink: 1; padding: 2px; gap: 2px; }',
		'  .sm-wrap .xui-seg-btn, .xui-modal-backdrop .xui-seg-btn { border-left: none; border-radius: calc(var(--obs-r-sm) - 2px); flex: 1 1 auto; }',
		'  .xui-modal-backdrop { padding: 8px; }',
		'  .xui-modal { max-height: 96vh; }',
		'  .sm-wrap .xui-subtabs { gap: 14px; }',
		'}',

		/* ---------- Observatory Unified Toast Stack (OpenWrt / LuCI Notifications) ---------- */
		'.obs-toast-stack {',
		'  position: fixed; top: calc(var(--obs-native-header-h, 40px) + 10px); right: 16px; z-index: 12050;',
		'  width: min(390px, calc(100vw - 24px)); display: flex; flex-direction: column; gap: 8px;',
		'  pointer-events: none; font-family: var(--obs-sans); font-size: var(--obs-text-sm);',
		'  box-sizing: border-box;',
		'}',
		'.obs-toast-stack *, .obs-toast-stack *::before, .obs-toast-stack *::after { box-sizing: border-box; }',
		'.obs-toast {',
		'  position: relative; pointer-events: auto; overflow: hidden;',
		'  display: flex; align-items: flex-start; gap: 10px; padding: 10px 12px 12px 12px;',
		'  background: var(--obs-bg1); color: var(--obs-text);',
		'  border: 1px solid var(--obs-line2); border-left: 3px solid var(--obs-cyan);',
		'  border-radius: var(--obs-r); box-shadow: var(--obs-shadow-lg);',
		'  animation: obs-toast-in 0.2s cubic-bezier(0.2, 0.8, 0.2, 1);',
		'}',
		'.obs-toast.is-ok { border-left-color: var(--obs-mint); border-color: var(--sm-success-border); }',
		'.obs-toast.is-warn { border-left-color: var(--obs-amber); border-color: var(--sm-warning-border); }',
		'.obs-toast.is-err { border-left-color: var(--obs-red); border-color: var(--sm-danger-border); }',
		'.obs-toast.is-info { border-left-color: var(--obs-cyan); border-color: var(--sm-info-border); }',
		'.obs-toast.is-leaving { animation: obs-toast-out 0.18s ease-in forwards; pointer-events: none; }',
		'.obs-toast-icon { flex: 0 0 auto; width: 18px; height: 18px; margin-top: 1px; display: inline-flex; align-items: center; justify-content: center; color: var(--obs-cyan); }',
		'.obs-toast.is-ok .obs-toast-icon { color: var(--obs-mint); }',
		'.obs-toast.is-warn .obs-toast-icon { color: var(--obs-amber); }',
		'.obs-toast.is-err .obs-toast-icon { color: var(--obs-red); }',
		'.obs-toast-body { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 3px; line-height: 1.45; word-break: break-word; }',
		'.obs-toast-title { font-weight: 600; font-size: var(--obs-text-sm); color: var(--obs-text); }',
		'.obs-toast-msg { font-size: var(--obs-text-sm); color: var(--obs-text2); }',
		'.obs-toast-msg p { margin: 0; }',
		'.obs-toast-msg p + p { margin-top: 4px; }',
		'.obs-toast-msg .btn, .obs-toast-msg button {',
		'  margin-top: 6px; margin-right: 6px; padding: 3px 9px; border-radius: var(--obs-r-sm);',
		'  border: 1px solid var(--obs-line2); background: var(--obs-bg2); color: var(--obs-text);',
		'  font-family: var(--obs-sans); font-size: var(--obs-text-xs); font-weight: 500; cursor: pointer;',
		'}',
		'.obs-toast-msg .btn:hover, .obs-toast-msg button:hover { border-color: var(--obs-accent); color: var(--obs-accent); }',
		'.obs-toast-close {',
		'  appearance: none; -webkit-appearance: none; flex: 0 0 auto; width: 22px; height: 22px; margin: -2px -4px 0 0; padding: 0;',
		'  border: none; border-radius: 5px; background: transparent; color: var(--obs-text3);',
		'  display: inline-flex; align-items: center; justify-content: center; cursor: pointer;',
		'  font-size: 15px; line-height: 1; transition: background-color 0.12s ease, color 0.12s ease;',
		'}',
		'.obs-toast-close:hover { background: var(--obs-bg2); color: var(--obs-text); }',
		'.obs-toast-close:focus-visible { outline: 2px solid var(--obs-accent); outline-offset: 1px; }',
		'.obs-toast-bar { position: absolute; left: 0; right: 0; bottom: 0; height: 2px; background: color-mix(in srgb, var(--obs-line) 60%, transparent); overflow: hidden; }',
		'.obs-toast-bar > i { display: block; width: 100%; height: 100%; transform-origin: left center; background: var(--obs-cyan); animation: obs-toast-shrink linear forwards; }',
		'.obs-toast.is-ok .obs-toast-bar > i { background: var(--obs-mint); }',
		'.obs-toast.is-warn .obs-toast-bar > i { background: var(--obs-amber); }',
		'.obs-toast.is-err .obs-toast-bar > i { background: var(--obs-red); }',
		'.obs-toast.is-paused .obs-toast-bar > i, .obs-toast:hover .obs-toast-bar > i, .obs-toast:focus-within .obs-toast-bar > i { animation-play-state: paused; }',
		'@keyframes obs-toast-in { from { opacity: 0; transform: translateX(18px) scale(0.98); } to { opacity: 1; transform: none; } }',
		'@keyframes obs-toast-out { from { opacity: 1; transform: none; } to { opacity: 0; transform: translateX(18px) scale(0.98); } }',
		'@keyframes obs-toast-shrink { from { transform: scaleX(1); } to { transform: scaleX(0); } }',
		'@media (max-width: 640px) {',
		'  body:not(.obs-has-native-header):not(.obs-fullscreen) .obs-toast-stack { left: 12px; right: 12px; width: auto; top: 10px; }',
		'  body.obs-has-native-header .obs-toast-stack, body.obs-fullscreen .obs-toast-stack { left: 12px; right: 12px; width: auto; top: calc(var(--obs-native-header-h, var(--obs-bar-h, 40px)) + 10px); }',
		'}',

		/* Reduced Motion */
		'@media (prefers-reduced-motion: reduce) {',
		'  .sm-wrap.obs-fullscreen::before { display: none; }',
		'  .sm-wrap .obs-icon-spin { animation: none !important; }',
		'  .sm-wrap *, .sm-wrap *::before, .sm-wrap *::after, .sm-wrap .sm-drawer *, .sm-wrap .obs-drawer *, .sm-wrap .sm-live-dot, .obs-toast, .xui-modal-backdrop .xui-btn.is-busy {',
		'    animation: none !important;',
		'    transition: none !important;',
		'  }',
		'}'
	].join('\n');

	var st = document.createElement('style');
	st.id = 'sm-native-styles';
	st.textContent = css;
	document.head.appendChild(st);
}

var _toastState = {
	installed: false,
	autoDismiss: true,
	origAddNotification: null,
	uiRef: null,
	rootEl: null,
	stackEl: null,
	observer: null,
	recent: {}
};

function setNotifyAutoDismiss(enabled) {
	_toastState.autoDismiss = (enabled === undefined || enabled === null) ? true : Boolean(enabled);
	return _toastState.autoDismiss;
}

function getNotifyAutoDismiss() {
	return _toastState.autoDismiss;
}

function resolveToastTone(cls) {
	var raw = String(cls || '').toLowerCase();
	if (raw.indexOf('danger') >= 0 || raw.indexOf('error') >= 0 || raw.indexOf('err') >= 0 || raw.indexOf('crit') >= 0)
		return { tone: 'err', duration: 8500 };
	if (raw.indexOf('warn') >= 0)
		return { tone: 'warn', duration: 6500 };
	if (raw.indexOf('success') >= 0 || raw.indexOf('ok') >= 0)
		return { tone: 'ok', duration: 4500 };
	return { tone: 'info', duration: 4500 };
}

function buildToastIcon(tone) {
	var span = document.createElement('span');
	span.className = 'obs-toast-icon';
	span.setAttribute('aria-hidden', 'true');
	var paths = {
		ok: '<path d="M20 6 9 17l-5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
		warn: '<path d="M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
		err: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="m15 9-6 6m0-6 6 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
		info: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 16v-4m0-4h.01" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>'
	};
	span.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">' + (paths[tone] || paths.info) + '</svg>';
	return span;
}

function ensureToastStack() {
	if (typeof document === 'undefined' || !document.body) return null;
	var existing = document.getElementById('obs-toast-stack');
	if (!existing) {
		existing = document.createElement('div');
		existing.id = 'obs-toast-stack';
		existing.className = 'obs-toast-stack';
		existing.setAttribute('role', 'region');
		existing.setAttribute('aria-label', 'Уведомления');
		existing.setAttribute('aria-live', 'polite');
		document.body.appendChild(existing);
	}
	copyUiAttrs(existing);
	_toastState.stackEl = existing;
	return existing;
}

function appendToastContent(target, content) {
	if (content === null || content === undefined || content === false) return;
	if (Array.isArray(content)) {
		for (var i = 0; i < content.length; i++) appendToastContent(target, content[i]);
		return;
	}
	if (typeof content === 'object' && content.nodeType) {
		target.appendChild(content);
		return;
	}
	var p = document.createElement('p');
	p.textContent = String(content);
	target.appendChild(p);
}

function stripDismissButtonsAndDetectActions(container, onDismiss) {
	var hasAction = false;
	if (!container || typeof container.querySelectorAll !== 'function') return false;
	var btns = container.querySelectorAll('button, .btn, input[type="button"], input[type="submit"], a[href]');
	for (var i = 0; i < btns.length; i++) {
		var el = btns[i];
		var txt = String((el.textContent || el.value || '')).trim().toLowerCase();
		if ((el.tagName === 'BUTTON' || el.tagName === 'INPUT') &&
			(txt === 'dismiss' || txt === 'закрыть' || txt === 'close' || txt === 'ок' || txt === 'ok')) {
			if (el.parentNode) el.parentNode.removeChild(el);
			continue;
		}
		hasAction = true;
		if (el.tagName === 'BUTTON' || el.tagName === 'A') {
			el.addEventListener('click', function() {
				setTimeout(onDismiss, 120);
			});
		}
	}
	return hasAction;
}

function pushToast(title, children, cls, opts) {
	var stack = ensureToastStack();
	if (!stack) return null;
	opts = opts || {};
	var meta = resolveToastTone(cls);
	var duration = (opts.duration != null && isFinite(Number(opts.duration))) ? Number(opts.duration) : meta.duration;

	var toast = document.createElement('div');
	toast.className = 'obs-toast is-' + meta.tone;
	toast.setAttribute('role', meta.tone === 'err' ? 'alert' : 'status');

	var body = document.createElement('div');
	body.className = 'obs-toast-body';
	if (title !== null && title !== undefined && title !== '') {
		var titleEl = document.createElement('div');
		titleEl.className = 'obs-toast-title';
		if (typeof title === 'object' && title.nodeType) titleEl.appendChild(title);
		else titleEl.textContent = String(title);
		body.appendChild(titleEl);
	}
	var msgEl = document.createElement('div');
	msgEl.className = 'obs-toast-msg';
	appendToastContent(msgEl, children);
	body.appendChild(msgEl);

	var closed = false;
	var timerId = null;
	var startedAt = 0;
	var remaining = duration;

	function dismiss() {
		if (closed) return;
		closed = true;
		if (timerId) { clearTimeout(timerId); timerId = null; }
		var animOff = document.documentElement && document.documentElement.classList && document.documentElement.classList.contains('obs-anim-off');
		if (animOff || typeof setTimeout !== 'function') {
			if (toast.parentNode) toast.parentNode.removeChild(toast);
			return;
		}
		toast.classList.add('is-leaving');
		setTimeout(function() {
			if (toast.parentNode) toast.parentNode.removeChild(toast);
		}, 190);
	}

	var hasAction = stripDismissButtonsAndDetectActions(msgEl, dismiss);
	var textSig = meta.tone + '|' + String((body.textContent || '')).replace(/\s+/g, ' ').trim().slice(0, 180);
	var now = Date.now();
	var prev = _toastState.recent[textSig];
	if (prev && prev.el && prev.el.parentNode === stack && (now - prev.ts) < 1200) {
		prev.ts = now;
		if (typeof prev.resetTimer === 'function') prev.resetTimer();
		return prev.el;
	}

	var closeBtn = document.createElement('button');
	closeBtn.type = 'button';
	closeBtn.className = 'obs-toast-close';
	closeBtn.setAttribute('aria-label', 'Закрыть уведомление');
	closeBtn.textContent = '×';
	closeBtn.addEventListener('click', dismiss);

	toast.appendChild(buildToastIcon(meta.tone));
	toast.appendChild(body);
	toast.appendChild(closeBtn);

	var isSticky = Boolean(opts.sticky) || hasAction;
	var shouldAuto = !isSticky && (opts.autoDismiss !== undefined ? Boolean(opts.autoDismiss) : _toastState.autoDismiss) && duration > 0;
	var barFill = null;

	function startTimer() {
		if (!shouldAuto || closed) return;
		if (timerId) clearTimeout(timerId);
		startedAt = Date.now();
		timerId = setTimeout(dismiss, remaining);
	}
	function pauseTimer() {
		if (!shouldAuto || closed || !timerId) return;
		clearTimeout(timerId);
		timerId = null;
		remaining = Math.max(450, remaining - (Date.now() - startedAt));
		toast.classList.add('is-paused');
	}
	function resumeTimer() {
		if (!shouldAuto || closed || timerId) return;
		toast.classList.remove('is-paused');
		startTimer();
	}
	function resetTimer() {
		if (!shouldAuto || closed) return;
		remaining = duration;
		if (barFill) {
			barFill.style.animation = 'none';
			void barFill.offsetWidth;
			barFill.style.animation = 'obs-toast-shrink ' + duration + 'ms linear forwards';
		}
		startTimer();
	}

	if (shouldAuto) {
		var bar = document.createElement('div');
		bar.className = 'obs-toast-bar';
		barFill = document.createElement('i');
		barFill.style.animationDuration = duration + 'ms';
		bar.appendChild(barFill);
		toast.appendChild(bar);
		toast.addEventListener('mouseenter', pauseTimer);
		toast.addEventListener('mouseleave', resumeTimer);
		toast.addEventListener('focusin', pauseTimer);
		toast.addEventListener('focusout', resumeTimer);
		startTimer();
	}

	while (stack.children && stack.children.length >= 5) {
		var victim = null;
		for (var ci = 0; ci < stack.children.length; ci++) {
			if (!stack.children[ci].getAttribute('data-obs-sticky')) {
				victim = stack.children[ci];
				break;
			}
		}
		if (!victim) victim = stack.children[0];
		if (victim && victim.parentNode) victim.parentNode.removeChild(victim);
	}
	if (isSticky) toast.setAttribute('data-obs-sticky', '1');
	toast.close = dismiss;
	stack.appendChild(toast);
	_toastState.recent[textSig] = { el: toast, ts: now, resetTimer: resetTimer };
	return toast;
}

function adoptNativeAlertNode(node) {
	if (!node || node.nodeType !== 1) return;
	if (!node.classList || !node.classList.contains('alert-message')) return;
	if (node.getAttribute('data-obs-adopted') === '1') return;
	if (typeof node.closest === 'function' && node.closest('.sm-wrap, .xui-modal-backdrop, .obs-toast-stack, form, .cbi-section'))
		return;
	if (!document.querySelector('.sm-wrap')) return;
	node.setAttribute('data-obs-adopted', '1');

	var cls = node.className || 'info';
	var titleNode = node.querySelector ? node.querySelector('h4') : null;
	var titleText = titleNode ? titleNode.textContent : null;
	if (titleNode && titleNode.parentNode) titleNode.parentNode.removeChild(titleNode);

	var frag = document.createDocumentFragment();
	while (node.firstChild) frag.appendChild(node.firstChild);
	if (node.parentNode) node.parentNode.removeChild(node);
	pushToast(titleText, frag, cls);
}

function installNotificationBridge(uiObj, opts) {
	opts = opts || {};
	if (opts.autoDismiss !== undefined) setNotifyAutoDismiss(opts.autoDismiss);
	if (opts.root) _toastState.rootEl = opts.root;

	if (uiObj && typeof uiObj.addNotification === 'function' && !uiObj.__obsToastWrapped) {
		var orig = uiObj.addNotification;
		_toastState.origAddNotification = orig;
		_toastState.uiRef = uiObj;
		uiObj.addNotification = function(title, children) {
			var extraCls = [];
			for (var i = 2; i < arguments.length; i++) {
				if (arguments[i]) extraCls.push(String(arguments[i]));
			}
			var isObsMounted = typeof document !== 'undefined' && document.querySelector && !!document.querySelector('.sm-wrap');
			if (isObsMounted) {
				var t = pushToast(title, children, extraCls.join(' '));
				if (t) return t;
			}
			return orig.apply(this, arguments);
		};
		uiObj.__obsToastWrapped = true;
	}

	if (typeof document !== 'undefined' && typeof MutationObserver === 'function' && !_toastState.observer) {
		var target = document.getElementById('maincontent') || document.body;
		if (target) {
			var existingAlerts = target.querySelectorAll ? target.querySelectorAll('.alert-message') : [];
			for (var i = 0; i < existingAlerts.length; i++) adoptNativeAlertNode(existingAlerts[i]);
			var obs = new MutationObserver(function(mutations) {
				for (var m = 0; m < mutations.length; m++) {
					var added = mutations[m].addedNodes;
					if (!added) continue;
					for (var n = 0; n < added.length; n++) {
						var nd = added[n];
						if (!nd || nd.nodeType !== 1) continue;
						if (nd.classList && nd.classList.contains('alert-message')) {
							adoptNativeAlertNode(nd);
						} else if (nd.querySelectorAll) {
							var nested = nd.querySelectorAll('.alert-message');
							for (var k = 0; k < nested.length; k++) adoptNativeAlertNode(nested[k]);
						}
					}
				}
			});
			obs.observe(target, { childList: true, subtree: true });
			_toastState.observer = obs;
		}
	}
	_toastState.installed = true;
	ensureToastStack();
	return {
		pushToast: pushToast,
		setAutoDismiss: setNotifyAutoDismiss
	};
}

return baseclass.extend({
	THEMES: THEMES,
	DEFAULT_THEME_ID: DEFAULT_THEME_ID,
	DENSITIES: DENSITIES,
	FONTS: FONTS,
	FONT_SIZES: FONT_SIZES,
	getThemeMeta: getThemeMeta,
	normalizeThemeId: normalizeThemeId,
	resolveOpenWrtThemeVars: resolveOpenWrtThemeVars,
	onOpenWrtThemeChange: onOpenWrtThemeChange,
	applyTheme: applyTheme,
	normalizeDensityId: normalizeDensityId,
	applyDensity: applyDensity,
	normalizeFontId: normalizeFontId,
	applyFont: applyFont,
	normalizeFontSizeId: normalizeFontSizeId,
	applyFontSize: applyFontSize,
	applyFullscreen: applyFullscreen,
	applyAnim: applyAnim,
	copyUiAttrs: copyUiAttrs,
	setNotifyAutoDismiss: setNotifyAutoDismiss,
	getNotifyAutoDismiss: getNotifyAutoDismiss,
	pushToast: pushToast,
	installNotificationBridge: installNotificationBridge,
	injectStyles: injectStyles
});
