'use strict';
'require baseclass';

var DEFAULT_THEME_ID = 'openwrt';

var THEMES = [
	{
		id: 'openwrt',
		name: 'OpenWrt · авто',
		shortName: 'OpenWrt',
		mode: 'auto',
		sub: 'системная тема',
		group: 'system',
		desc: 'Автоматически наследует палитру, скругления, тени и шрифт активной темы OpenWrt / LuCI',
		swatches: ['#f1f3f6', '#ffffff', '#0069d6', '#d8dee6']
	}
];

var DENSITIES = [
	{ id: 'normal',  name: 'Обычная',       desc: 'Стандартные отступы, поля и размер элементов' },
	{ id: 'compact', name: 'Компактная',    desc: 'Уменьшенные отступы, таблицы, формы и карточки во всех вкладках' },
	{ id: 'dense',   name: 'Плотная (NOC)', desc: 'Максимум данных на экране, плотные таблицы и контролы' }
];

var KNOWN_DENSITY_IDS = ['normal', 'compact', 'dense'];

var FONTS = [
	{ id: 'inherit', name: 'Шрифт темы OpenWrt (авто)', desc: 'Наследует шрифт активной темы LuCI' },
	{ id: 'mono',    name: 'Моноширинный (NOC)',        desc: 'Системный моноширинный шрифт для плотных таблиц и логов' }
];

var KNOWN_FONT_IDS = ['inherit', 'mono'];

var FONT_SIZES = [
	{ id: 'sm', name: 'Мелкий',   pct: '90%',  desc: 'Компактный текст (90%)' },
	{ id: 'md', name: 'Обычный',  pct: '100%', desc: 'Стандартный масштаб шрифта (100%)' },
	{ id: 'lg', name: 'Крупный',  pct: '112%', desc: 'Увеличенный текст для комфортного чтения (112%)' },
	{ id: 'xl', name: 'Максимум', pct: '124%', desc: 'Крупный шрифт для HiDPI и экранов на расстоянии (124%)' }
];

var KNOWN_FONT_SIZE_IDS = ['sm', 'md', 'lg', 'xl'];

var ACCENT_PRESETS = [
	{ id: 'auto',    name: 'Авто (OpenWrt)', hex: null },
	{ id: '#2563eb', name: 'Синий',          hex: '#2563eb' },
	{ id: '#0ea5e9', name: 'Небесный',       hex: '#0ea5e9' },
	{ id: '#06b6d4', name: 'Бирюзовый',      hex: '#06b6d4' },
	{ id: '#10b981', name: 'Изумрудный',     hex: '#10b981' },
	{ id: '#8b5cf6', name: 'Фиолетовый',     hex: '#8b5cf6' },
	{ id: '#ec4899', name: 'Розовый',        hex: '#ec4899' },
	{ id: '#f97316', name: 'Оранжевый',      hex: '#f97316' },
	{ id: '#ef4444', name: 'Красный',        hex: '#ef4444' },
	{ id: '#eab308', name: 'Янтарный',       hex: '#eab308' }
];

function normalizeAccent(val) {
	var s = String(val || '').trim().toLowerCase();
	if (!s || s === 'auto' || s === 'default' || s === 'theme' || s === 'openwrt') return 'auto';
	if (/^#[0-9a-f]{3}$/.test(s)) {
		return '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
	}
	if (/^#[0-9a-f]{6}$/.test(s)) return s;
	return 'auto';
}

var _uiState = {
	theme: DEFAULT_THEME_ID,
	mode: 'light',
	density: 'normal',
	font: 'inherit',
	fontSize: 'md',
	accent: 'auto',
	anim: true,
	notifyAutoDismiss: true
};

var _openwrtThemeState = {
	vars: null,
	mode: 'light',
	swatches: ['#f1f3f6', '#ffffff', '#0069d6', '#d8dee6'],
	details: null,
	signature: '',
	attrObserver: null,
	headObserver: null,
	mqAttached: false,
	rafId: 0,
	listeners: []
};

var _colorCanvasCtx = null;
var _colorCanvasChecked = false;

function clampByte(n) {
	return Math.max(0, Math.min(255, Math.round(Number(n) || 0)));
}

function clampNum(v, lo, hi, fallback) {
	var n = parseFloat(v);
	if (!isFinite(n)) return fallback;
	return Math.max(lo, Math.min(hi, Math.round(n)));
}

function rgbToHex(r, g, b) {
	var toH = function(v) {
		var s = clampByte(v).toString(16);
		return s.length < 2 ? ('0' + s) : s;
	};
	return '#' + toH(r) + toH(g) + toH(b);
}

function getColorCanvasCtx() {
	if (_colorCanvasChecked) return _colorCanvasCtx;
	_colorCanvasChecked = true;
	if (typeof document === 'undefined' || typeof document.createElement !== 'function')
		return null;
	try {
		var cv = document.createElement('canvas');
		cv.width = 1;
		cv.height = 1;
		_colorCanvasCtx = cv.getContext('2d', { willReadFrequently: true });
	} catch (e) {
		_colorCanvasCtx = null;
	}
	return _colorCanvasCtx;
}

function parseCssColorRegex(str) {
	var s = String(str || '').trim();
	if (!s || s === 'transparent' || s === 'none' || s === 'inherit' || s === 'initial' || s === 'unset' || s === 'revert')
		return null;
	if (s.charAt(0) === '#') {
		var h = s.slice(1);
		if (h.length === 3 || h.length === 4) {
			var r3 = parseInt(h[0] + h[0], 16);
			var g3 = parseInt(h[1] + h[1], 16);
			var b3 = parseInt(h[2] + h[2], 16);
			var a3 = h.length === 4 ? (parseInt(h[3] + h[3], 16) / 255) : 1;
			if (isFinite(r3) && isFinite(g3) && isFinite(b3) && a3 > (12 / 255))
				return { r: r3, g: g3, b: b3, a: a3 };
		} else if (h.length === 6 || h.length === 8) {
			var r6 = parseInt(h.slice(0, 2), 16);
			var g6 = parseInt(h.slice(2, 4), 16);
			var b6 = parseInt(h.slice(4, 6), 16);
			var a6 = h.length === 8 ? (parseInt(h.slice(6, 8), 16) / 255) : 1;
			if (isFinite(r6) && isFinite(g6) && isFinite(b6) && a6 > (12 / 255))
				return { r: r6, g: g6, b: b6, a: a6 };
		}
		return null;
	}
	var m = s.match(/^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i);
	if (m) {
		var alpha = 1;
		if (m[4] !== undefined) {
			alpha = String(m[4]).indexOf('%') >= 0 ? (parseFloat(m[4]) / 100) : parseFloat(m[4]);
		}
		if (!isFinite(alpha) || alpha <= (12 / 255)) return null;
		return { r: clampByte(m[1]), g: clampByte(m[2]), b: clampByte(m[3]), a: Math.min(1, alpha) };
	}
	return null;
}

function resolveCssColorToRgba(str) {
	if (str && typeof str === 'object' && isFinite(str.r) && isFinite(str.g) && isFinite(str.b)) {
		var oa = (str.a !== undefined && isFinite(str.a)) ? Math.max(0, Math.min(1, Number(str.a))) : 1;
		if (oa <= (12 / 255)) return null;
		return { r: clampByte(str.r), g: clampByte(str.g), b: clampByte(str.b), a: oa };
	}
	var s = String(str || '').trim();
	if (!s || s === 'transparent' || s === 'none' || s === 'inherit' || s === 'initial' || s === 'unset' || s === 'revert')
		return null;

	var regexParsed = parseCssColorRegex(s);
	if (regexParsed) return regexParsed;

	var ctx = getColorCanvasCtx();
	if (ctx) {
		try {
			ctx.clearRect(0, 0, 1, 1);
			ctx.fillStyle = 'rgba(0,0,0,0)';
			ctx.fillStyle = s;
			ctx.fillRect(0, 0, 1, 1);
			var d = ctx.getImageData(0, 0, 1, 1).data;
			if (d && d[3] > 12) {
				return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 };
			}
			return null;
		} catch (e) {}
	}
	return null;
}

function parseCssColor(str) {
	return resolveCssColorToRgba(str);
}

function firstColorFromCssValue(val) {
	var s = String(val || '').trim();
	if (!s || s === 'none') return null;
	var direct = resolveCssColorToRgba(s);
	if (direct) return direct;
	var matches = s.match(/oklch\([^)]+\)|oklab\([^)]+\)|lab\([^)]+\)|lch\([^)]+\)|color\([^)]+\)|hsla?\([^)]+\)|rgba?\([^)]+\)|#[0-9a-fA-F]{3,8}/gi);
	if (matches) {
		for (var i = 0; i < matches.length; i++) {
			var c = resolveCssColorToRgba(matches[i]);
			if (c) return c;
		}
	}
	return null;
}

function compositeOver(fg, bg) {
	if (!fg) return null;
	var a = (fg.a !== undefined && isFinite(fg.a)) ? Math.max(0, Math.min(1, fg.a)) : 1;
	if (a >= 0.99 || !bg) {
		return { r: clampByte(fg.r), g: clampByte(fg.g), b: clampByte(fg.b), a: 1 };
	}
	return {
		r: clampByte(fg.r * a + bg.r * (1 - a)),
		g: clampByte(fg.g * a + bg.g * (1 - a)),
		b: clampByte(fg.b * a + bg.b * (1 - a)),
		a: 1
	};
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

function colorChroma(c) {
	if (!c) return 0;
	return Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b);
}

function colorHue(c) {
	if (!c) return -1;
	var r = c.r / 255;
	var g = c.g / 255;
	var b = c.b / 255;
	var max = Math.max(r, g, b);
	var min = Math.min(r, g, b);
	var d = max - min;
	if (d < 0.001) return -1;
	var h;
	if (max === r) h = ((g - b) / d) % 6;
	else if (max === g) h = (b - r) / d + 2;
	else h = (r - g) / d + 4;
	h = h * 60;
	if (h < 0) h += 360;
	return h;
}

function colorDiff(c1, c2) {
	if (!c1 || !c2) return 0;
	return Math.abs(c1.r - c2.r) + Math.abs(c1.g - c2.g) + Math.abs(c1.b - c2.b);
}

function mixColors(c1, c2, t) {
	var a = parseCssColor(c1) || { r: 0, g: 0, b: 0 };
	var b = parseCssColor(c2) || { r: 255, g: 255, b: 255 };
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
	var light = parseCssColor(lightFallback) || { r: 242, g: 245, b: 249 };
	var dark = parseCssColor(darkFallback) || { r: 20, g: 24, b: 32 };
	var target = contrastRatio(light, bg) > contrastRatio(dark, bg) ? light : dark;
	for (var step = 1; step <= 14; step++) {
		var candHex = mixColors(fg, target, step / 14);
		var cand = parseCssColor(candHex);
		if (cand && contrastRatio(cand, bg) >= minRatio) return candHex;
	}
	return rgbToHex(target.r, target.g, target.b);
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

function ensureThemeProbe() {
	if (typeof document === 'undefined' || !document.body) return null;
	var host = document.getElementById('maincontent') ||
		(document.querySelector ? (document.querySelector('.main-right') || document.querySelector('.main')) : null) ||
		document.body;
	if (host && typeof host.closest === 'function' && host.closest('.sm-wrap'))
		host = document.body;
	var existing = document.getElementById('obs-theme-probe');
	if (existing && existing.parentNode === host) return existing;
	if (existing && existing.parentNode) existing.parentNode.removeChild(existing);

	var probe = document.createElement('div');
	probe.id = 'obs-theme-probe';
	probe.setAttribute('aria-hidden', 'true');
	probe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:320px;visibility:hidden;pointer-events:none;contain:layout style;z-index:-1;';
	probe.innerHTML = [
		'<div class="cbi-section" data-obs-probe="card"><h3>Title</h3><p>Body</p></div>',
		'<button type="button" class="btn cbi-button cbi-button-apply" data-obs-probe="btn-apply">Apply</button>',
		'<button type="button" class="btn cbi-button cbi-button-action" data-obs-probe="btn-action">Action</button>',
		'<button type="button" class="btn cbi-button cbi-button-positive" data-obs-probe="btn-ok">Ok</button>',
		'<button type="button" class="btn cbi-button cbi-button-negative" data-obs-probe="btn-bad">Del</button>',
		'<button type="button" class="btn cbi-button" data-obs-probe="btn-neutral">Neutral</button>',
		'<a href="#obs-probe" data-obs-probe="link">Link</a>',
		'<div class="table" data-obs-probe="table"><div class="tr table-titles"><div class="th">Col</div></div><div class="tr"><div class="td">Val</div></div></div>',
		'<input type="text" class="cbi-input-text" value="x" data-obs-probe="input">',
		'<div class="alert-message warning" data-obs-probe="alert-warn">Warn</div>',
		'<div class="cbi-progressbar" title="50%" data-obs-probe="progress"><div style="width:50%"></div></div>'
	].join('');
	host.appendChild(probe);
	return probe;
}

function samplePageBg() {
	if (typeof document === 'undefined' || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function')
		return null;
	var candidates = [
		document.getElementById('maincontent'),
		document.querySelector ? document.querySelector('.main-right') : null,
		document.querySelector ? document.querySelector('.main') : null,
		document.body,
		document.documentElement
	];
	var layers = [];
	for (var i = 0; i < candidates.length; i++) {
		var el = candidates[i];
		if (!el) continue;
		try {
			var cs = window.getComputedStyle(el);
			var col = resolveCssColorToRgba(cs.backgroundColor);
			if (col) {
				layers.push(col);
				if (col.a >= 0.99) break;
			}
		} catch (e) {}
	}
	if (!layers.length) return null;
	var acc = layers[layers.length - 1];
	for (var j = layers.length - 2; j >= 0; j--) {
		acc = compositeOver(layers[j], acc);
	}
	return acc;
}

function detectDarkMode(pageBg) {
	if (pageBg) {
		return colorLuminance(pageBg) < 0.35;
	}
	if (typeof document !== 'undefined') {
		var de = document.documentElement;
		var body = document.body;
		var isDarkEl = function(el) {
			if (!el) return false;
			if (el.classList && el.classList.contains('dark')) return true;
			if (typeof el.getAttribute === 'function') {
				if (el.getAttribute('data-darkmode') === 'true') return true;
				if (el.getAttribute('data-theme') === 'dark') return true;
				if (el.getAttribute('data-color-scheme') === 'dark') return true;
			}
			return false;
		};
		if (isDarkEl(de) || isDarkEl(body)) return true;
	}
	if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
		try {
			return !!window.matchMedia('(prefers-color-scheme: dark)').matches;
		} catch (e) {}
	}
	return false;
}

function sampleVisibleBorder(el, sideProp, widthProp, bgObj) {
	if (!el || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function')
		return null;
	try {
		var cs = window.getComputedStyle(el);
		var w = parseFloat(cs[widthProp]);
		if (!isFinite(w) || w <= 0) return null;
		var raw = resolveCssColorToRgba(cs[sideProp]);
		if (!raw) return null;
		var solid = compositeOver(raw, bgObj);
		if (bgObj && colorDiff(solid, bgObj) < 10) return null;
		return solid;
	} catch (e) {
		return null;
	}
}

function sampleChromaticColor(el, prop, bgObj, hueCheck) {
	if (!el || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function')
		return null;
	try {
		var cs = window.getComputedStyle(el);
		var raw = null;
		if (prop === 'borderTopColor' || prop === 'borderLeftColor') {
			var wp = (prop === 'borderLeftColor') ? 'borderLeftWidth' : 'borderTopWidth';
			var bw = parseFloat(cs[wp]);
			if (!isFinite(bw) || bw <= 0) return null;
			raw = resolveCssColorToRgba(cs[prop]);
		} else if (prop === 'backgroundColor') {
			raw = resolveCssColorToRgba(cs.backgroundColor);
			if (!raw || colorChroma(compositeOver(raw, bgObj)) < 32) {
				var imgCol = firstColorFromCssValue(cs.backgroundImage);
				if (imgCol) raw = imgCol;
			}
		} else {
			raw = resolveCssColorToRgba(cs[prop]);
		}
		if (!raw) return null;
		var solid = compositeOver(raw, bgObj);
		if (colorChroma(solid) < 32) return null;
		if (typeof hueCheck === 'function' && !hueCheck(colorHue(solid))) return null;
		return solid;
	} catch (e) {
		return null;
	}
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
	vars['--obs-green'] = 'var(--obs-mint)';
	vars['--obs-amber'] = t.amber;
	vars['--obs-red'] = t.red;
	vars['--obs-magenta'] = t.magenta;
	vars['--obs-sans'] = t.fontSans || 'inherit';
	vars['--obs-mono'] = t.fontMono || 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';
	vars['--obs-r'] = t.radius || '10px';
	vars['--obs-r-sm'] = t.radiusSm || '7px';
	var hasSampledShadow = !!(t.cardShadow && t.cardShadow !== 'none' && t.cardShadow !== 'initial');
	vars['--obs-card-shadow'] = hasSampledShadow
		? t.cardShadow
		: (isLight
			? '0 1px 2px rgba(15, 23, 42, 0.04), 0 4px 12px rgba(15, 23, 42, 0.035)'
			: '0 1px 2px rgba(0, 0, 0, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.03)');
	vars['--obs-bar-bg'] = t.barBg || t.bg1;
	vars['--obs-bar-text'] = t.barText || t.text;
	vars['--obs-bar-text2'] = t.barText2 || t.text2;
	vars['--obs-bar-muted'] = t.barMuted || t.text3;
	var barAccent = ensureContrastHex(t.cyan, vars['--obs-bar-bg'], 4.5, '#ffffff', '#111827');
	vars['--obs-bar-accent'] = barAccent;
	vars['--obs-bar-accent-bg'] = hexToRgba(barAccent, 0.14);
	vars['--obs-glow'] = 'transparent';
	vars['--obs-kpi-glow'] = 'transparent';
	vars['--obs-topo-glow'] = 'transparent';
	vars['--obs-scanline-opacity'] = '0';
	vars['--obs-row-hover'] = t.rowHover || hexToRgba(t.cyan, isLight ? 0.055 : 0.075);
	vars['--obs-accent-hover-bg'] = t.accentHoverBg || hexToRgba(t.cyan, isLight ? 0.16 : 0.20);
	vars['--obs-selection-bg'] = t.selectionBg || hexToRgba(t.cyan, isLight ? 0.18 : 0.24);
	vars['--obs-switch-track-on'] = t.switchTrackOn || hexToRgba(t.cyan, isLight ? 0.22 : 0.26);
	vars['--obs-success-track-on'] = t.successTrackOn || hexToRgba(t.mint, isLight ? 0.22 : 0.25);
	vars['--obs-danger-hover-bg'] = t.dangerHoverBg || hexToRgba(t.red, isLight ? 0.16 : 0.22);
	vars['--obs-backdrop'] = t.backdrop || (isLight ? 'rgba(15, 23, 42, 0.36)' : 'rgba(6, 9, 14, 0.62)');
	vars['--obs-shadow'] = t.shadow || (isLight ? '0 8px 24px rgba(15, 23, 42, 0.10)' : '0 8px 24px rgba(0, 0, 0, 0.34)');
	vars['--obs-shadow-lg'] = t.shadowLg || (isLight ? '0 16px 40px rgba(15, 23, 42, 0.16)' : '0 16px 44px rgba(0, 0, 0, 0.46)');
	vars['--obs-scrollbar'] = t.scrollbar || hexToRgba(t.text2, 0.26);
	vars['--obs-pulse-ring'] = hexToRgba(t.mint, isLight ? 0.34 : 0.44);
	vars['--obs-edge-flow'] = hexToRgba(t.cyan, isLight ? 0.50 : 0.45);
	vars['--obs-edge-dns'] = hexToRgba(t.magenta, isLight ? 0.48 : 0.42);
	vars['--obs-edge-blocked'] = hexToRgba(t.red, isLight ? 0.55 : 0.50);
	vars['--obs-node-glow'] = hexToRgba(t.cyan, 0.35);
	var series = t.series || [t.cyan, t.mint, t.magenta, t.amber, '#14b8a6', '#6366f1', t.red, '#65a30d'];
	for (var si = 0; si < 8; si++) {
		vars['--obs-chart-series-' + (si + 1)] = series[si] || t.cyan;
	}
	vars['--obs-bg'] = 'var(--obs-bg0)';
	vars['--obs-surface'] = 'var(--obs-bg1)';
	vars['--obs-surface-2'] = 'var(--obs-bg2)';
	vars['--obs-surface-elevated'] = isLight ? t.bg1 : mixColors(t.bg1, '#ffffff', 0.03);
	vars['--obs-surface-sunk'] = 'var(--obs-bg0)';
	vars['--obs-border'] = 'var(--obs-line)';
	vars['--obs-border-strong'] = t.borderStrong;
	vars['--obs-meta-bg'] = 'var(--obs-bg2)';
	vars['--obs-meta-fg'] = ensureContrastHex(t.text2, t.bg2, 4.5, '#ffffff', '#000000');
	// Use the same opaque tint for rendering and contrast measurement on every surface.
	['mint', 'amber', 'red'].forEach(function(key) {
		var bg = mixColors(t.bg1, t[key], 0.12);
		vars['--obs-tag-' + key + '-bg'] = bg;
		vars['--obs-tag-' + key + '-fg'] = ensureContrastHex(t[key], bg, 4.5, '#ffffff', '#000000');
	});
	vars['--obs-meta-border'] = 'var(--obs-line)';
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

function buildFallbackResult(isDark) {
	var mode = isDark ? 'dark' : 'light';
	var desc = isDark ? {
		mode: 'dark',
		bg0: '#14171c', bg1: '#181b20', bg2: '#22262e', bg3: '#2c313b',
		line: '#2d333f', line2: '#3f4756', borderStrong: '#566175',
		text: '#eaeef4', text2: '#b8c1cf', text3: '#9aa6b8',
		cyan: '#60a5fa', mint: '#34d399', amber: '#fbbf24', red: '#f87171', magenta: '#a78bfa',
		accentHover: '#93c5fd', btnPrimaryFg: '#0f172a',
		fontSans: 'inherit',
		fontMono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
		radius: '10px', radiusSm: '7px', cardShadow: 'none',
		series: ['#60a5fa', '#34d399', '#a78bfa', '#fbbf24', '#2dd4bf', '#818cf8', '#f87171', '#84cc16']
	} : {
		mode: 'light',
		bg0: '#f3f5f8', bg1: '#ffffff', bg2: '#f6f7f9', bg3: '#ebeef3',
		line: '#dde2ea', line2: '#c5ceda', borderStrong: '#9eabbe',
		text: '#1a202c', text2: '#475569', text3: '#526074',
		cyan: '#0069d6', mint: '#15803d', amber: '#b45309', red: '#dc2626', magenta: '#7c3aed',
		accentHover: '#0053ad', btnPrimaryFg: '#ffffff',
		fontSans: 'inherit',
		fontMono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
		radius: '10px', radiusSm: '7px', cardShadow: 'none',
		series: ['#0069d6', '#15803d', '#7c3aed', '#b45309', '#0d9488', '#4f46e5', '#dc2626', '#4d7c0f']
	};
	var customAccentHex = normalizeAccent(_uiState.accent);
	var isCustomAccent = (customAccentHex !== 'auto');
	if (isCustomAccent) {
		desc.cyan = ensureContrastHex(customAccentHex, desc.bg1, 4.5, '#ffffff', '#111827');
		desc.accentHover = mixColors(desc.cyan, isDark ? '#ffffff' : '#000000', 0.14);
		desc.series[0] = desc.cyan;
	}
	var fbCyanObj = parseCssColor(desc.cyan) || { r: 37, g: 99, b: 235 };
	desc.btnPrimaryFg = contrastRatio(fbCyanObj, { r: 15, g: 23, b: 42 }) >= contrastRatio(fbCyanObj, { r: 255, g: 255, b: 255 }) ? '#0f172a' : '#ffffff';
	var vars = computeThemeTokenVars(desc);
	var swatches = [desc.bg0, desc.bg1, desc.cyan, desc.line];
	var details = {
		pageBg: desc.bg0,
		cardBg: desc.bg1,
		accent: desc.cyan,
		probedAccent: isDark ? '#60a5fa' : '#0069d6',
		accentSetting: customAccentHex,
		isCustomAccent: isCustomAccent,
		border: desc.line,
		radius: desc.radius,
		fontFamily: 'system-ui',
		mode: mode
	};
	return { mode: mode, vars: vars, swatches: swatches, details: details };
}

function resolveOpenWrtThemeVars() {
	if (typeof document === 'undefined' || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
		var ssrRes = buildFallbackResult(false);
		_openwrtThemeState.vars = ssrRes.vars;
		_openwrtThemeState.mode = ssrRes.mode;
		_openwrtThemeState.swatches = ssrRes.swatches.slice();
		_openwrtThemeState.details = Object.assign({}, ssrRes.details);
		return ssrRes;
	}

	var pageBg = samplePageBg();
	var isDark = detectDarkMode(pageBg);
	var probe = ensureThemeProbe();

	if (!probe) {
		var fb = buildFallbackResult(isDark);
		_openwrtThemeState.vars = fb.vars;
		_openwrtThemeState.mode = fb.mode;
		_openwrtThemeState.swatches = fb.swatches.slice();
		_openwrtThemeState.details = Object.assign({}, fb.details);
		return fb;
	}

	var q = function(name) {
		return probe.querySelector('[data-obs-probe="' + name + '"]');
	};

	var cardEl = q('card');
	var btnApplyEl = q('btn-apply');
	var btnActionEl = q('btn-action');
	var btnOkEl = q('btn-ok');
	var btnBadEl = q('btn-bad');
	var linkEl = q('link');
	var tableEl = q('table');
	var thEl = tableEl ? tableEl.querySelector('.th') : null;
	var tdEl = tableEl ? tableEl.querySelector('.td') : null;
	var inputEl = q('input');
	var alertWarnEl = q('alert-warn');
	var progressEl = q('progress');
	var progressFillEl = progressEl ? progressEl.firstElementChild : null;

	var csBody = document.body ? window.getComputedStyle(document.body) : null;
	var csCard = cardEl ? window.getComputedStyle(cardEl) : null;
	var csCardP = (cardEl && cardEl.querySelector('p')) ? window.getComputedStyle(cardEl.querySelector('p')) : null;
	var csTh = thEl ? window.getComputedStyle(thEl) : null;
	var csInput = inputEl ? window.getComputedStyle(inputEl) : null;

	var defaultBgObj = isDark ? { r: 24, g: 27, b: 32, a: 1 } : { r: 255, g: 255, b: 255, a: 1 };
	var pageBgObj = pageBg ? compositeOver(pageBg, defaultBgObj) : null;

	var rawCardBg = csCard ? resolveCssColorToRgba(csCard.backgroundColor) : null;
	var cardBgObj = rawCardBg
		? compositeOver(rawCardBg, pageBgObj || defaultBgObj)
		: (pageBgObj || defaultBgObj);

	var bg1 = rgbToHex(cardBgObj.r, cardBgObj.g, cardBgObj.b);
	var bg1Obj = cardBgObj;

	// Re-evaluate dark mode if pageBg was absent and cardBg gives a definitive answer
	if (!pageBgObj) {
		isDark = colorLuminance(bg1Obj) < 0.35;
	}

	// Text hierarchy sampled from card / body / table header with WCAG enforcement
	var rawText = (csCardP && resolveCssColorToRgba(csCardP.color)) ||
		(csCard && resolveCssColorToRgba(csCard.color)) ||
		(csBody && resolveCssColorToRgba(csBody.color));
	if (rawText) rawText = compositeOver(rawText, bg1Obj);

	var rawThText = csTh ? resolveCssColorToRgba(csTh.color) : null;
	if (rawThText) rawThText = compositeOver(rawThText, bg1Obj);

	var text = ensureContrastHex(rawText, bg1, 7.0, '#eef2f6', '#1a202c');
	var text2Seed = (rawThText && colorDiff(rawThText, parseCssColor(text)) >= 18)
		? rawThText
		: mixColors(text, bg1, isDark ? 0.26 : 0.28);
	var text2 = ensureContrastHex(text2Seed, bg1, 4.6, '#c2cbd8', '#475569');
	var text3 = ensureContrastHex(mixColors(text, bg1, isDark ? 0.44 : 0.46), bg1, 4.6, '#9aa6b8', '#526074');

	// Surface elevation ladder
	var bg0;
	if (pageBgObj && colorDiff(pageBgObj, bg1Obj) >= 10) {
		bg0 = rgbToHex(pageBgObj.r, pageBgObj.g, pageBgObj.b);
	} else {
		bg0 = mixColors(bg1, text, isDark ? 0.04 : 0.03);
	}
	var bg2 = mixColors(bg1, text, isDark ? 0.055 : 0.035);
	var bg3 = mixColors(bg1, text, isDark ? 0.10 : 0.065);

	// Borders from card / td / input or synthesized subtle hairline
	var sampledBorder = sampleVisibleBorder(cardEl, 'borderTopColor', 'borderTopWidth', bg1Obj) ||
		sampleVisibleBorder(tdEl, 'borderBottomColor', 'borderBottomWidth', bg1Obj) ||
		sampleVisibleBorder(tdEl, 'borderTopColor', 'borderTopWidth', bg1Obj) ||
		sampleVisibleBorder(inputEl, 'borderTopColor', 'borderTopWidth', bg1Obj);

	var line = sampledBorder
		? rgbToHex(sampledBorder.r, sampledBorder.g, sampledBorder.b)
		: mixColors(bg1, text, isDark ? 0.12 : 0.10);
	var line2 = mixColors(line, text, isDark ? 0.14 : 0.12);
	var borderStrong = mixColors(line, text, isDark ? 0.28 : 0.24);

	// Primary accent: priority order, first chromatic (chroma >= 32) wins
	var rawAccent = sampleChromaticColor(progressFillEl, 'backgroundColor', bg1Obj) ||
		sampleChromaticColor(btnApplyEl, 'backgroundColor', bg1Obj) ||
		sampleChromaticColor(btnActionEl, 'backgroundColor', bg1Obj) ||
		sampleChromaticColor(linkEl, 'color', bg1Obj) ||
		sampleChromaticColor(btnApplyEl, 'borderTopColor', bg1Obj) ||
		sampleChromaticColor(btnActionEl, 'borderTopColor', bg1Obj);

	var accentFallback = isDark ? '#60a5fa' : '#0069d6';
	var probedAccent = ensureContrastHex(
		rawAccent || accentFallback,
		bg1,
		4.5,
		rawAccent ? '#ffffff' : '#93c5fd',
		rawAccent ? '#111827' : '#0056b3'
	);
	var customAccentHex = normalizeAccent(_uiState.accent);
	var isCustomAccent = (customAccentHex !== 'auto');
	// Preserve user-picked hue by shifting luminance toward neutral white/black rather than blue when adjusting contrast
	var cyan = isCustomAccent
		? ensureContrastHex(customAccentHex, bg1, 4.5, '#ffffff', '#111827')
		: probedAccent;
	var accentHover = mixColors(cyan, isDark ? '#ffffff' : '#000000', 0.14);
	var cyanObj = parseCssColor(cyan) || { r: 0, g: 105, b: 214 };
	var darkFgObj = { r: 15, g: 23, b: 42 };
	var lightFgObj = { r: 255, g: 255, b: 255 };
	var btnPrimaryFg = contrastRatio(cyanObj, darkFgObj) >= contrastRatio(cyanObj, lightFgObj) ? '#0f172a' : '#ffffff';

	// Semantic colors: optionally sample chromatic specimen in right hue family, WCAG >= 4.5
	var isGreenHue = function(h) { return h >= 85 && h <= 160; };
	var isRedHue = function(h) { return h >= 335 || (h >= 0 && h <= 22); };
	var isAmberHue = function(h) { return h > 22 && h <= 65; };

	var rawOk = sampleChromaticColor(btnOkEl, 'backgroundColor', bg1Obj, isGreenHue) ||
		sampleChromaticColor(btnOkEl, 'borderTopColor', bg1Obj, isGreenHue) ||
		sampleChromaticColor(btnOkEl, 'color', bg1Obj, isGreenHue);
	if (rawOk) {
		var dr = rawOk.r - cyanObj.r, dg = rawOk.g - cyanObj.g, db = rawOk.b - cyanObj.b;
		if (Math.sqrt(dr * dr + dg * dg + db * db) < 75) rawOk = null;
	}
	var rawBad = sampleChromaticColor(btnBadEl, 'backgroundColor', bg1Obj, isRedHue) ||
		sampleChromaticColor(btnBadEl, 'borderTopColor', bg1Obj, isRedHue) ||
		sampleChromaticColor(btnBadEl, 'color', bg1Obj, isRedHue);
	var rawWarn = sampleChromaticColor(alertWarnEl, 'borderLeftColor', bg1Obj, isAmberHue) ||
		sampleChromaticColor(alertWarnEl, 'borderTopColor', bg1Obj, isAmberHue) ||
		sampleChromaticColor(alertWarnEl, 'color', bg1Obj, isAmberHue) ||
		sampleChromaticColor(alertWarnEl, 'backgroundColor', bg1Obj, isAmberHue);

	var mintFallback = isDark ? '#34d399' : '#15803d';
	var mintCandObj = parseCssColor(rawOk || mintFallback);
	if (mintCandObj) {
		var mdr = mintCandObj.r - cyanObj.r, mdg = mintCandObj.g - cyanObj.g, mdb = mintCandObj.b - cyanObj.b;
		if (Math.sqrt(mdr * mdr + mdg * mdg + mdb * mdb) < 65) {
			mintFallback = isDark ? '#4ade80' : '#166534';
			rawOk = null;
		}
	}
	var mint = ensureContrastHex(rawOk || mintFallback, bg1, 4.5, '#6ee7b7', '#166534');
	var amber = ensureContrastHex(rawWarn || (isDark ? '#fbbf24' : '#b45309'), bg1, 4.5, '#fde047', '#92400e');
	var red = ensureContrastHex(rawBad || (isDark ? '#f87171' : '#dc2626'), bg1, 4.5, '#fca5a5', '#991b1b');
	var magenta = ensureContrastHex(isDark ? '#a78bfa' : '#7c3aed', bg1, 4.5, '#c4b5fd', '#5b21b6');
	// Avoid dual-series RX/TX collision when custom accent is close to green/mint
	var chartTx = mint;
	var mintObj = parseCssColor(mint);
	if (mintObj) {
		var txDr = mintObj.r - cyanObj.r, txDg = mintObj.g - cyanObj.g, txDb = mintObj.b - cyanObj.b;
		if (Math.sqrt(txDr * txDr + txDg * txDg + txDb * txDb) < 82) {
			chartTx = ensureContrastHex(isDark ? '#38bdf8' : '#0369a1', bg1, 4.5, '#7dd3fc', '#075985');
		}
	}

	// Geometry & typography
	var bodyFont = (csBody && csBody.fontFamily) ? String(csBody.fontFamily).trim() : 'inherit';
	var rPx = csCard ? clampNum(csCard.borderTopLeftRadius, 4, 16, 10) : 10;
	var rSmPx = csInput ? clampNum(csInput.borderTopLeftRadius, 4, 10, 7) : 7;
	var cardShadow = (csCard && csCard.boxShadow && csCard.boxShadow !== 'none' && csCard.boxShadow !== 'initial')
		? csCard.boxShadow
		: 'none';

	var mode = isDark ? 'dark' : 'light';
	var desc = {
		mode: mode,
		bg0: bg0, bg1: bg1, bg2: bg2, bg3: bg3,
		line: line, line2: line2, borderStrong: borderStrong,
		barBg: bg1, barText: text, barText2: text2, barMuted: text3,
		text: text, text2: text2, text3: text3,
		cyan: cyan, mint: mint, amber: amber, red: red, magenta: magenta, chartTx: chartTx,
		accentHover: accentHover, btnPrimaryFg: btnPrimaryFg,
		fontSans: 'inherit',
		fontMono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
		radius: rPx + 'px',
		radiusSm: rSmPx + 'px',
		cardShadow: cardShadow,
		series: [
			cyan,
			mint,
			magenta,
			amber,
			ensureContrastHex(isDark ? '#2dd4bf' : '#0d9488', bg1, 3.2, '#5eead4', '#0f766e'),
			ensureContrastHex(isDark ? '#818cf8' : '#4f46e5', bg1, 3.2, '#a5b4fc', '#4338ca'),
			red,
			ensureContrastHex(isDark ? '#a3e635' : '#4d7c0f', bg1, 3.2, '#bef264', '#3f6212')
		]
	};

	var vars = computeThemeTokenVars(desc);
	var swatches = [bg0, bg1, cyan, line];
	var details = {
		pageBg: pageBgObj ? rgbToHex(pageBgObj.r, pageBgObj.g, pageBgObj.b) : bg0,
		cardBg: bg1,
		accent: cyan,
		probedAccent: probedAccent,
		accentSetting: customAccentHex,
		isCustomAccent: isCustomAccent,
		border: line,
		radius: rPx + 'px',
		fontFamily: bodyFont,
		mode: mode
	};

	_openwrtThemeState.vars = vars;
	_openwrtThemeState.mode = mode;
	_openwrtThemeState.swatches = swatches.slice();
	_openwrtThemeState.details = Object.assign({}, details);
	_openwrtThemeState.signature = [mode, bg0, bg1, text, line, cyan, isCustomAccent ? 'custom' : 'auto', mint, amber, red, rPx, rSmPx, cardShadow].join('|');

	return {
		mode: mode,
		vars: vars,
		swatches: swatches,
		details: details
	};
}

function writeThemeTokenStyle(vars, mode) {
	if (typeof document === 'undefined' || !document.head || !vars) return;
	var st = document.getElementById('obs-theme-tokens');
	if (!st) {
		st = document.createElement('style');
		st.id = 'obs-theme-tokens';
		document.head.appendChild(st);
	}
	var lines = ['.sm-wrap, .obs-dash-drag-ghost, .obs-resize-hud, dialog.obs-dialog, .obs-popover {'];
	lines.push('  color-scheme: ' + (mode === 'light' ? 'light' : 'dark') + ';');
	lines.push('  scrollbar-color: var(--obs-scrollbar) transparent;');
	var keys = Object.keys(vars);
	for (var i = 0; i < keys.length; i++) {
		lines.push('  ' + keys[i] + ': ' + vars[keys[i]] + ';');
	}
	lines.push('}');
	var nextText = lines.join('\n');
	if (st.textContent !== nextText) {
		st.textContent = nextText;
	}
}

function getScopedTargets(wrapEl) {
	var targets = [];
	if (typeof document === 'undefined') return targets;
	var wrap = wrapEl || (document.querySelector ? document.querySelector('.sm-wrap') : null);
	if (wrap) targets.push(wrap);
	var portals = document.querySelectorAll ? document.querySelectorAll('dialog.obs-dialog, .obs-popover') : [];
	for (var i = 0; i < portals.length; i++) {
		if (portals[i] && targets.indexOf(portals[i]) < 0)
			targets.push(portals[i]);
	}
	return targets;
}

function notifyThemeListeners() {
	var list = _openwrtThemeState.listeners.slice();
	for (var i = 0; i < list.length; i++) {
		try { list[i](_openwrtThemeState.mode); } catch (e) {}
	}
}

function scheduleReprobe() {
	if (_openwrtThemeState.rafId) return;
	var run = function() {
		_openwrtThemeState.rafId = 0;
		var prevSig = _openwrtThemeState.signature;
		var resolved = resolveOpenWrtThemeVars();
		_uiState.mode = resolved.mode === 'light' ? 'light' : 'dark';
		writeThemeTokenStyle(resolved.vars, _uiState.mode);
		var targets = getScopedTargets();
		for (var i = 0; i < targets.length; i++) {
			var el = targets[i];
			if (typeof el.setAttribute === 'function') {
				el.setAttribute('data-sm-theme', DEFAULT_THEME_ID);
				el.setAttribute('data-sm-mode', _uiState.mode);
				el.setAttribute('data-obs-mode', _uiState.mode);
				if (_openwrtThemeState.signature)
					el.setAttribute('data-obs-probe-rev', _openwrtThemeState.signature);
			}
		}
		if (prevSig !== _openwrtThemeState.signature) {
			notifyThemeListeners();
		}
	};
	if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
		_openwrtThemeState.rafId = window.requestAnimationFrame(run);
	} else {
		_openwrtThemeState.rafId = setTimeout(run, 16);
	}
}

function isOwnStyleNode(node) {
	if (!node || node.nodeType !== 1) return false;
	var id = node.id || '';
	return id === 'obs-theme-tokens' || id === 'sm-native-styles' || id === 'obs-theme-probe';
}

function ensureOpenWrtThemeObserver() {
	if (typeof document === 'undefined') return;
	if (!_openwrtThemeState.attrObserver && typeof MutationObserver === 'function') {
		try {
			_openwrtThemeState.attrObserver = new MutationObserver(function() {
				scheduleReprobe();
			});
			var attrOpts = {
				attributes: true,
				attributeFilter: ['class', 'style', 'data-darkmode', 'data-theme', 'data-color-scheme']
			};
			if (document.documentElement)
				_openwrtThemeState.attrObserver.observe(document.documentElement, attrOpts);
			if (document.body)
				_openwrtThemeState.attrObserver.observe(document.body, attrOpts);
		} catch (e) {}
	}
	if (!_openwrtThemeState.headObserver && typeof MutationObserver === 'function' && document.head) {
		try {
			_openwrtThemeState.headObserver = new MutationObserver(function(mutations) {
				var relevant = false;
				for (var m = 0; m < mutations.length; m++) {
					var added = mutations[m].addedNodes;
					var removed = mutations[m].removedNodes;
					if (added) {
						for (var a = 0; a < added.length; a++) {
							if (!isOwnStyleNode(added[a])) {
								var tagA = (added[a].tagName || '').toUpperCase();
								if (tagA === 'LINK' || tagA === 'STYLE') relevant = true;
							}
						}
					}
					if (removed) {
						for (var r = 0; r < removed.length; r++) {
							if (!isOwnStyleNode(removed[r])) {
								var tagR = (removed[r].tagName || '').toUpperCase();
								if (tagR === 'LINK' || tagR === 'STYLE') relevant = true;
							}
						}
					}
					if (relevant) break;
				}
				if (relevant) scheduleReprobe();
			});
			_openwrtThemeState.headObserver.observe(document.head, { childList: true });
		} catch (e2) {}
	}
	if (!_openwrtThemeState.mqAttached && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
		_openwrtThemeState.mqAttached = true;
		try {
			var mq = window.matchMedia('(prefers-color-scheme: dark)');
			var onMq = function() { scheduleReprobe(); };
			if (mq) {
				if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onMq);
				else if (typeof mq.addListener === 'function') mq.addListener(onMq);
			}
		} catch (e3) {}
	}
}

function onOpenWrtThemeChange(fn) {
	if (typeof fn !== 'function') return function() {};
	_openwrtThemeState.listeners.push(fn);
	return function() {
		var idx = _openwrtThemeState.listeners.indexOf(fn);
		if (idx >= 0) _openwrtThemeState.listeners.splice(idx, 1);
	};
}

function normalizeThemeId() {
	return DEFAULT_THEME_ID;
}

function getThemeMeta() {
	if (!_openwrtThemeState.vars && typeof document !== 'undefined')
		resolveOpenWrtThemeVars();
	return Object.assign({}, THEMES[0], {
		mode: _openwrtThemeState.mode || 'light',
		isAuto: true,
		swatches: (_openwrtThemeState.swatches && _openwrtThemeState.swatches.length)
			? _openwrtThemeState.swatches.slice()
			: THEMES[0].swatches.slice(),
		details: _openwrtThemeState.details ? Object.assign({}, _openwrtThemeState.details) : null
	});
}

function getProbeInfo() {
	if (!_openwrtThemeState.details && typeof document !== 'undefined')
		resolveOpenWrtThemeVars();
	var det = _openwrtThemeState.details ? Object.assign({}, _openwrtThemeState.details) : {
		pageBg: '#f3f5f8',
		cardBg: '#ffffff',
		accent: '#0069d6',
		border: '#dde2ea',
		radius: '10px',
		fontFamily: 'inherit',
		mode: _openwrtThemeState.mode || 'light'
	};
	var swatches = (_openwrtThemeState.swatches && _openwrtThemeState.swatches.length)
		? _openwrtThemeState.swatches.slice()
		: THEMES[0].swatches.slice();
	return {
		mode: det.mode || _openwrtThemeState.mode || 'light',
		bg0: swatches[0] || det.pageBg,
		bg1: swatches[1] || det.cardBg,
		pageBg: det.pageBg,
		cardBg: det.cardBg,
		accent: det.accent,
		probedAccent: det.probedAccent || det.accent,
		accentSetting: det.accentSetting || _uiState.accent || 'auto',
		isCustomAccent: !!det.isCustomAccent,
		border: det.border,
		radius: det.radius,
		fontFamily: det.fontFamily,
		swatches: swatches,
		details: det
	};
}

function applyTheme(themeId, wrapEl) {
	var norm = normalizeThemeId(themeId);
	var resolved = resolveOpenWrtThemeVars();
	var mode = resolved.mode === 'light' ? 'light' : 'dark';
	_uiState.theme = norm;
	_uiState.mode = mode;

	writeThemeTokenStyle(resolved.vars, mode);
	ensureOpenWrtThemeObserver();

	var targets = getScopedTargets(wrapEl);
	for (var i = 0; i < targets.length; i++) {
		var el = targets[i];
		if (typeof el.setAttribute === 'function') {
			el.setAttribute('data-sm-theme', norm);
			el.setAttribute('data-sm-mode', mode);
			el.setAttribute('data-obs-mode', mode);
			if (_openwrtThemeState.signature)
				el.setAttribute('data-obs-probe-rev', _openwrtThemeState.signature);
			el.setAttribute('data-sm-density', _uiState.density);
			el.setAttribute('data-sm-font', _uiState.font);
			el.setAttribute('data-sm-font-size', _uiState.fontSize);
			el.setAttribute('data-obs-accent-custom', normalizeAccent(_uiState.accent) !== 'auto' ? 'true' : 'false');
		}
		if (el.classList) {
			el.classList.toggle('obs-anim-off', !_uiState.anim);
		}
	}
	return norm;
}

function reprobeTheme(wrapEl) {
	applyTheme(DEFAULT_THEME_ID, wrapEl);
	notifyThemeListeners();
	return getProbeInfo();
}

function normalizeDensityId(densityId) {
	var id = String(densityId || 'normal').toLowerCase().trim();
	if (KNOWN_DENSITY_IDS.indexOf(id) >= 0)
		return id;
	return 'normal';
}

function applyDensity(densityId, wrapEl) {
	var norm = normalizeDensityId(densityId);
	_uiState.density = norm;
	var targets = getScopedTargets(wrapEl);
	for (var i = 0; i < targets.length; i++) {
		if (typeof targets[i].setAttribute === 'function')
			targets[i].setAttribute('data-sm-density', norm);
	}
	return norm;
}

function normalizeFontId(fontId) {
	var id = String(fontId || 'inherit').toLowerCase().trim();
	if (KNOWN_FONT_IDS.indexOf(id) >= 0)
		return id;
	return 'inherit';
}

function applyFont(fontId, wrapEl) {
	var norm = normalizeFontId(fontId);
	_uiState.font = norm;
	var targets = getScopedTargets(wrapEl);
	for (var i = 0; i < targets.length; i++) {
		if (typeof targets[i].setAttribute === 'function')
			targets[i].setAttribute('data-sm-font', norm);
	}
	return norm;
}

function normalizeFontSizeId(sizeId) {
	var id = String(sizeId || 'md').toLowerCase().trim();
	if (KNOWN_FONT_SIZE_IDS.indexOf(id) >= 0)
		return id;
	return 'md';
}

function applyFontSize(sizeId, wrapEl) {
	var norm = normalizeFontSizeId(sizeId);
	_uiState.fontSize = norm;
	var targets = getScopedTargets(wrapEl);
	for (var i = 0; i < targets.length; i++) {
		if (typeof targets[i].setAttribute === 'function')
			targets[i].setAttribute('data-sm-font-size', norm);
	}
	return norm;
}

function applyAccent(accentVal, wrapEl) {
	var norm = normalizeAccent(accentVal);
	_uiState.accent = norm;
	applyTheme(_uiState.theme, wrapEl);
	notifyThemeListeners();
	return norm;
}

function applyFullscreen() {
	return false;
}

function applyAnim(enabled, wrapEl) {
	var on = (enabled === undefined || enabled === null) ? true : Boolean(enabled);
	_uiState.anim = on;
	var targets = getScopedTargets(wrapEl);
	for (var i = 0; i < targets.length; i++) {
		if (targets[i] && targets[i].classList)
			targets[i].classList.toggle('obs-anim-off', !on);
	}
	return on;
}

function copyUiAttrs(el) {
	if (!el || typeof document === 'undefined') return;
	var src = document.querySelector ? document.querySelector('.sm-wrap') : null;
	var attrs = {
		'data-sm-theme': _uiState.theme,
		'data-sm-mode': _uiState.mode,
		'data-obs-mode': _uiState.mode,
		'data-sm-density': _uiState.density,
		'data-sm-font': _uiState.font,
		'data-sm-font-size': _uiState.fontSize,
		'data-obs-accent-custom': normalizeAccent(_uiState.accent) !== 'auto' ? 'true' : 'false'
	};
	var keys = Object.keys(attrs);
	for (var i = 0; i < keys.length; i++) {
		var k = keys[i];
		var val = (src && typeof src.getAttribute === 'function' && src.getAttribute(k)) || attrs[k];
		if (val && typeof el.setAttribute === 'function')
			el.setAttribute(k, val);
	}
	if (el.classList) {
		var animOff = (src && src.classList) ? src.classList.contains('obs-anim-off') : !_uiState.anim;
		el.classList.toggle('obs-anim-off', animOff);
	}
}

var _notifyAutoCtrl = null;

function resolveNotificationDuration(el) {
	if (!el || !el.classList) return 4500;
	if (el.classList.contains('danger') || el.classList.contains('error')) return 8500;
	if (el.classList.contains('warning')) return 6000;
	return 4500;
}

function dismissNotificationNode(el) {
	if (!el || !el.parentNode) return;
	if (el.__obsAutoDismissDone) return;
	el.__obsAutoDismissDone = true;

	var removed = false;
	var removeNode = function() {
		if (removed) return;
		removed = true;
		el.removeEventListener('transitionend', onEnd);
		el.removeEventListener('animationend', onEnd);
		if (el.parentNode) {
			try { el.parentNode.removeChild(el); } catch (e) {}
		}
	};
	var onEnd = function(ev) {
		if (ev && ev.target !== el) return;
		if (el.classList && el.classList.contains('fade-out'))
			removeNode();
	};

	el.addEventListener('transitionend', onEnd);
	el.addEventListener('animationend', onEnd);
	if (el.classList) {
		el.classList.remove('fade-in');
		el.classList.add('fade-out');
	}

	var fallbackMs = 500;
	try {
		if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
			var cs = window.getComputedStyle(el);
			var animName = cs && cs.animationName ? String(cs.animationName) : 'none';
			var trDur = cs && cs.transitionDuration ? parseFloat(cs.transitionDuration) : 0;
			var animDur = cs && cs.animationDuration ? parseFloat(cs.animationDuration) : 0;
			var hasAnim = animName !== 'none' && isFinite(animDur) && animDur > 0;
			var hasTrans = isFinite(trDur) && trDur > 0;
			if (!hasAnim && !hasTrans) {
				el.style.transition = 'opacity 0.24s ease';
				el.style.opacity = '0';
				fallbackMs = 280;
			} else {
				var maxSec = Math.max(hasAnim ? animDur : 0, hasTrans ? trDur : 0);
				fallbackMs = Math.max(300, Math.min(1200, Math.round(maxSec * 1000) + 120));
			}
		}
	} catch (e) {}

	setTimeout(removeNode, fallbackMs);
}

function installNotificationAutoDismiss(rootEl) {
	if (_notifyAutoCtrl && typeof _notifyAutoCtrl.dispose === 'function') {
		_notifyAutoCtrl.dispose();
		_notifyAutoCtrl = null;
	}
	if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
		return function() {};
	}

	var host = document.querySelector('#maincontent') || document.body;
	if (!host) return function() {};

	var disposed = false;
	var hasBeenConnected = !!(rootEl && rootEl.isConnected);
	var entries = [];

	function dropEntry(entry) {
		if (!entry) return;
		if (entry.timer) {
			clearTimeout(entry.timer);
			entry.timer = null;
		}
		if (entry.cleanup) {
			entry.cleanup();
			entry.cleanup = null;
		}
		var idx = entries.indexOf(entry);
		if (idx >= 0) entries.splice(idx, 1);
	}

	function cancelAllTimers() {
		for (var i = entries.length - 1; i >= 0; i--) {
			dropEntry(entries[i]);
		}
	}

	function bindBanner(el) {
		if (disposed || !_uiState.notifyAutoDismiss) return;
		if (!el || el.nodeType !== 1 || !el.classList || !el.classList.contains('alert-message')) return;
		if (el.classList.contains('fade-out') || el.classList.contains('modal')) return;
		if (el.closest && el.closest('#modal_overlay')) return;
		if (!el.querySelector || !el.querySelector('button.btn, button')) return;
		if (el.__obsAutoDismissBound) return;
		el.__obsAutoDismissBound = true;

		var entry = {
			el: el,
			timer: null,
			startedAt: 0,
			remaining: resolveNotificationDuration(el),
			paused: false,
			cleanup: null
		};

		function startTimer() {
			if (disposed || !_uiState.notifyAutoDismiss || entry.paused) return;
			if (!el.parentNode || el.classList.contains('fade-out')) {
				dropEntry(entry);
				return;
			}
			if (entry.timer) clearTimeout(entry.timer);
			entry.startedAt = Date.now();
			entry.timer = setTimeout(function() {
				entry.timer = null;
				if (disposed || !_uiState.notifyAutoDismiss) {
					dropEntry(entry);
					return;
				}
				if (rootEl && hasBeenConnected && !rootEl.isConnected) {
					dispose();
					return;
				}
				dropEntry(entry);
				dismissNotificationNode(el);
			}, Math.max(200, entry.remaining));
		}

		function pauseTimer() {
			if (entry.paused) return;
			entry.paused = true;
			if (entry.timer) {
				clearTimeout(entry.timer);
				entry.timer = null;
				var elapsed = Date.now() - entry.startedAt;
				entry.remaining = Math.max(1500, entry.remaining - Math.max(0, elapsed));
			}
		}

		function resumeTimer(ev) {
			if (!entry.paused) return;
			if (ev && ev.type === 'focusout' && ev.relatedTarget && el.contains(ev.relatedTarget))
				return;
			entry.paused = false;
			startTimer();
		}

		function onBannerClick(ev) {
			var tgt = ev && ev.target;
			if (tgt && typeof tgt.closest === 'function' && tgt.closest('button')) {
				dropEntry(entry);
			}
		}

		el.addEventListener('mouseenter', pauseTimer);
		el.addEventListener('mouseleave', resumeTimer);
		el.addEventListener('focusin', pauseTimer);
		el.addEventListener('focusout', resumeTimer);
		el.addEventListener('click', onBannerClick);

		entry.cleanup = function() {
			el.removeEventListener('mouseenter', pauseTimer);
			el.removeEventListener('mouseleave', resumeTimer);
			el.removeEventListener('focusin', pauseTimer);
			el.removeEventListener('focusout', resumeTimer);
			el.removeEventListener('click', onBannerClick);
		};

		entries.push(entry);
		startTimer();
	}

	function inspectNode(node) {
		if (!node || node.nodeType !== 1) return;
		if (node.classList && node.classList.contains('alert-message')) {
			bindBanner(node);
			return;
		}
		if (node === rootEl || (node.classList && node.classList.contains('sm-wrap'))) return;
		if (typeof node.querySelectorAll === 'function') {
			var nested = node.querySelectorAll(':scope > .alert-message');
			for (var i = 0; i < nested.length; i++) bindBanner(nested[i]);
		}
	}

	var observer = new MutationObserver(function(mutations) {
		if (disposed) return;
		if (rootEl) {
			if (rootEl.isConnected) {
				hasBeenConnected = true;
			} else if (hasBeenConnected) {
				dispose();
				return;
			}
		}
		if (!_uiState.notifyAutoDismiss) return;
		for (var i = 0; i < mutations.length; i++) {
			var added = mutations[i].addedNodes;
			if (!added || !added.length) continue;
			for (var j = 0; j < added.length; j++) {
				inspectNode(added[j]);
			}
		}
	});

	observer.observe(host, { childList: true });

	function dispose() {
		if (disposed) return;
		disposed = true;
		try { observer.disconnect(); } catch (e) {}
		cancelAllTimers();
		if (_notifyAutoCtrl && _notifyAutoCtrl.dispose === dispose) {
			_notifyAutoCtrl = null;
		}
	}

	_notifyAutoCtrl = {
		dispose: dispose,
		cancelAllTimers: cancelAllTimers
	};

	return dispose;
}

function setNotifyAutoDismiss(enabled) {
	_uiState.notifyAutoDismiss = (enabled === undefined || enabled === null) ? true : Boolean(enabled);
	if (!_uiState.notifyAutoDismiss && _notifyAutoCtrl && typeof _notifyAutoCtrl.cancelAllTimers === 'function') {
		_notifyAutoCtrl.cancelAllTimers();
	}
	return _uiState.notifyAutoDismiss;
}

function getNotifyAutoDismiss() {
	return _uiState.notifyAutoDismiss;
}

function pushToast() {
	return null;
}

function installNotificationBridge() {
	return {
		pushToast: function() { return null; },
		setAutoDismiss: setNotifyAutoDismiss
	};
}

function injectStyles() {
	if (typeof document === 'undefined' || !document.head) return;
	if (document.getElementById('sm-native-styles')) return;

	var href;
	if (typeof window !== 'undefined' && window.__SM_PREVIEW_MODE__) {
		href = '../luci-app-observatory/htdocs/luci-static/resources/observatory/observatory.css';
	} else if (typeof L !== 'undefined' && L && typeof L.resource === 'function') {
		href = L.resource('observatory/observatory.css');
	} else {
		href = '/luci-static/resources/observatory/observatory.css';
	}
	href += (href.indexOf('?') >= 0 ? '&' : '?') + 'obs=14';

	var link = document.createElement('link');
	link.id = 'sm-native-styles';
	link.rel = 'stylesheet';
	link.href = href;
	link.onload = function() {
		scheduleReprobe();
	};
	document.head.appendChild(link);
}

return baseclass.extend({
	THEMES: THEMES,
	DEFAULT_THEME_ID: DEFAULT_THEME_ID,
	DENSITIES: DENSITIES,
	FONTS: FONTS,
	FONT_SIZES: FONT_SIZES,
	ACCENT_PRESETS: ACCENT_PRESETS,
	normalizeAccent: normalizeAccent,
	applyAccent: applyAccent,
	getThemeMeta: getThemeMeta,
	normalizeThemeId: normalizeThemeId,
	resolveOpenWrtThemeVars: resolveOpenWrtThemeVars,
	onOpenWrtThemeChange: onOpenWrtThemeChange,
	applyTheme: applyTheme,
	reprobeTheme: reprobeTheme,
	getProbeInfo: getProbeInfo,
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
	installNotificationAutoDismiss: installNotificationAutoDismiss,
	pushToast: pushToast,
	installNotificationBridge: installNotificationBridge,
	injectStyles: injectStyles
});
