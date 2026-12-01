'use strict';
'require baseclass';

var THEMES = [
	{
		id: 'calm-slate',
		name: 'Calm Slate · спокойный графит',
		shortName: 'Calm Slate',
		mode: 'dark',
		group: 'calm',
		desc: 'мягкий графит без неона, приглушённый синий и шалфейный акцент',
		swatches: ['#14171c', '#6fa8dc', '#68b693', '#d8a657']
	},
	{
		id: 'nord-mist',
		name: 'Nord Mist · мягкий север',
		shortName: 'Nord Mist',
		mode: 'dark',
		group: 'calm',
		desc: 'сдержанная северная палитра с мягким голубым и спокойным контрастом',
		swatches: ['#20252e', '#81b2c4', '#8fb88e', '#dfbe7e']
	},
	{
		id: 'sage-dusk',
		name: 'Sage Dusk · вечерний шалфей',
		shortName: 'Sage Dusk',
		mode: 'dark',
		group: 'calm',
		desc: 'глубокий тёмно-зелёный сланец с приглушённой бирюзой для долгой работы',
		swatches: ['#141917', '#6daea5', '#7dbb8a', '#d6aa63']
	},
	{
		id: 'warm-paper',
		name: 'Warm Paper · тёплая бумага',
		shortName: 'Warm Paper',
		mode: 'light',
		group: 'calm',
		desc: 'спокойный тёплый дневной фон с мягкой светлой шапкой без бликов',
		swatches: ['#f4f1ea', '#2b6b84', '#2e7154', '#8c5a14']
	},
	{
		id: 'dark',
		name: 'Observatory · тёмная',
		shortName: 'Observatory',
		mode: 'dark',
		group: 'classic',
		desc: 'командный центр: глубокий синий, циан, пульс live-индикаторов',
		swatches: ['#050810', '#22d3ee', '#34d399', '#fbbf24']
	},
	{
		id: 'light',
		name: 'LuCI · светлая',
		shortName: 'LuCI Light',
		mode: 'light',
		group: 'classic',
		desc: 'классический светлый скин в духе стандартных страниц LuCI',
		swatches: ['#eef1f5', '#0e7fa0', '#0c7551', '#a16207']
	},
	{
		id: 'terminal',
		name: 'Phosphor · терминал',
		shortName: 'Phosphor',
		mode: 'dark',
		group: 'classic',
		desc: 'монохромный зелёный фосфор на чёрном, как у CRT-монитора',
		swatches: ['#000000', '#00f48e', '#00f48e', '#d0ff4d']
	},
	{
		id: 'midnight',
		name: 'Midnight · полночь',
		shortName: 'Midnight',
		mode: 'dark',
		group: 'classic',
		desc: 'глубокий синий с холодным небесным акцентом',
		swatches: ['#060a18', '#38bdf8', '#2dd4bf', '#fbbf24']
	},
	{
		id: 'nord',
		name: 'Nord · полярная ночь',
		shortName: 'Nord',
		mode: 'dark',
		group: 'classic',
		desc: 'холодная арктическая палитра в духе Nord',
		swatches: ['#2e3440', '#88c0d0', '#a3be8c', '#ebcb8b']
	},
	{
		id: 'emerald',
		name: 'Emerald · изумруд',
		shortName: 'Emerald',
		mode: 'dark',
		group: 'classic',
		desc: 'тёмная зелёная тема ночного леса',
		swatches: ['#04110c', '#34d399', '#4ade80', '#facc15']
	},
	{
		id: 'graphite',
		name: 'Graphite · графит',
		shortName: 'Graphite',
		mode: 'dark',
		group: 'classic',
		desc: 'нейтральный серый без синего отлива, оранжевый акцент',
		swatches: ['#0b0b0d', '#fb923c', '#4ade80', '#facc15']
	},
	{
		id: 'warm',
		name: 'Warm · тёплая светлая',
		shortName: 'Warm Light',
		mode: 'light',
		group: 'classic',
		desc: 'мягкая светлая тема в тёплых бежевых тонах',
		swatches: ['#f5f1ea', '#b45309', '#3f7d4e', '#92600a']
	}
];

var DEFAULT_THEME_ID = 'calm-slate';

var KNOWN_THEME_IDS = [
	'calm-slate', 'nord-mist', 'sage-dusk', 'warm-paper',
	'dark', 'light', 'terminal', 'midnight', 'nord', 'emerald', 'graphite', 'warm'
];

function getThemeMeta(themeId) {
	var norm = normalizeThemeId(themeId);
	for (var i = 0; i < THEMES.length; i++) {
		if (THEMES[i].id === norm) return THEMES[i];
	}
	return THEMES[0];
}

function normalizeThemeId(themeId) {
	var id = String(themeId || DEFAULT_THEME_ID).toLowerCase().trim();
	if (KNOWN_THEME_IDS.indexOf(id) >= 0)
		return id;
	return DEFAULT_THEME_ID;
}

function applyTheme(themeId, wrapEl) {
	var norm = normalizeThemeId(themeId);
	var meta = getThemeMeta(norm);
	var mode = (meta && meta.mode === 'light') ? 'light' : 'dark';
	if (typeof document !== 'undefined') {
		var de = document.documentElement;
		var wrap = wrapEl || (document.querySelector ? document.querySelector('.sm-wrap') : null);
		if (de && typeof de.setAttribute === 'function') {
			de.setAttribute('data-sm-theme', norm);
			de.setAttribute('data-sm-mode', mode);
		}
		if (wrap && typeof wrap.setAttribute === 'function') {
			wrap.setAttribute('data-sm-theme', norm);
			wrap.setAttribute('data-sm-mode', mode);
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
		if (de && de.classList) de.classList.toggle('obs-fs-active', on);
		if (body && body.classList) body.classList.toggle('obs-fs-active', on);
		if (wrap && wrap.classList) wrap.classList.toggle('obs-fullscreen', on);
	}
	return on;
}

var DENSITIES = [
	{ id: 'normal',  name: 'Обычная',      desc: 'Стандартные отступы и размер шрифта' },
	{ id: 'compact', name: 'Компактная',   desc: 'Уменьшенные отступы, таблицы и графики' },
	{ id: 'dense',   name: 'Плотная (NOC)', desc: 'Максимум данных на экране, плотные строки' }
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

function hexToRgba(hex, alpha) {
	var h = String(hex || '').replace(/^#/, '');
	if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
	var r = parseInt(h.slice(0, 2), 16) || 0;
	var g = parseInt(h.slice(2, 4), 16) || 0;
	var b = parseInt(h.slice(4, 6), 16) || 0;
	return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + alpha + ')';
}

function buildThemeCss(id, isDefault, t) {
	var isLight = (t.mode === 'light');
	var sel = (isDefault ? ':root, :root[data-darkmode], ' : '') +
		':root[data-sm-theme="' + id + '"], ' +
		':root[data-darkmode][data-sm-theme="' + id + '"], ' +
		':root[data-sm-theme="' + id + '"] .sm-wrap, ' +
		':root[data-darkmode][data-sm-theme="' + id + '"] .sm-wrap, ' +
		'.sm-wrap[data-sm-theme="' + id + '"]';
	var lines = [sel + ' {'];
	lines.push('  color-scheme: ' + (isLight ? 'light' : 'dark') + ';');
	lines.push('  scrollbar-color: var(--obs-scrollbar) transparent;');
	lines.push('  --obs-bg0: ' + t.bg0 + ';');
	lines.push('  --obs-bg1: ' + t.bg1 + ';');
	lines.push('  --obs-bg2: ' + t.bg2 + ';');
	lines.push('  --obs-bg3: ' + t.bg3 + ';');
	lines.push('  --obs-line: ' + t.line + ';');
	lines.push('  --obs-line2: ' + t.line2 + ';');
	lines.push('  --obs-text: ' + t.text + ';');
	lines.push('  --obs-text2: ' + t.text2 + ';');
	lines.push('  --obs-text3: ' + t.text3 + ';');
	lines.push('  --obs-cyan: ' + t.cyan + ';');
	lines.push('  --obs-accent: var(--obs-cyan);');
	lines.push('  --obs-select-arrow: url("data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 16 16%22%3E%3Cpath d=%22m3.5 6 4.5 4.5L12.5 6%22 fill=%22none%22 stroke=%22' + encodeURIComponent(String(t.text2 || '#8993a4')) + '%22 stroke-width=%221.6%22 stroke-linecap=%22round%22 stroke-linejoin=%22round%22/%3E%3C/svg%3E");');
	lines.push('  --obs-mint: ' + t.mint + ';');
	lines.push('  --obs-amber: ' + t.amber + ';');
	lines.push('  --obs-red: ' + t.red + ';');
	lines.push('  --obs-magenta: ' + t.magenta + ';');
	lines.push('  --obs-bar-bg: ' + t.barBg + ';');
	lines.push('  --obs-bar-text: ' + (t.barText || t.text) + ';');
	lines.push('  --obs-bar-text2: ' + (t.barText2 || t.text2) + ';');
	lines.push('  --obs-bar-muted: ' + (t.barMuted || t.text3) + ';');
	lines.push('  --obs-glow: ' + (t.glow != null ? t.glow : 'transparent') + ';');
	lines.push('  --obs-kpi-glow: ' + (t.kpiGlow != null ? t.kpiGlow : 'transparent') + ';');
	lines.push('  --obs-topo-glow: ' + (t.topoGlow != null ? t.topoGlow : 'transparent') + ';');
	lines.push('  --obs-scanline-opacity: ' + (t.scanlineOpacity != null ? t.scanlineOpacity : '0') + ';');
	lines.push('  --obs-row-hover: ' + (t.rowHover || hexToRgba(t.cyan, isLight ? 0.055 : 0.055)) + ';');
	lines.push('  --obs-accent-hover-bg: ' + (t.accentHoverBg || hexToRgba(t.cyan, isLight ? 0.18 : 0.22)) + ';');
	lines.push('  --obs-selection-bg: ' + (t.selectionBg || hexToRgba(t.cyan, isLight ? 0.20 : 0.24)) + ';');
	lines.push('  --obs-switch-track-on: ' + (t.switchTrackOn || hexToRgba(t.cyan, isLight ? 0.22 : 0.26)) + ';');
	lines.push('  --obs-success-track-on: ' + (t.successTrackOn || hexToRgba(t.mint, isLight ? 0.22 : 0.25)) + ';');
	lines.push('  --obs-danger-hover-bg: ' + (t.dangerHoverBg || hexToRgba(t.red, isLight ? 0.18 : 0.23)) + ';');
	lines.push('  --obs-backdrop: ' + (t.backdrop || (isLight ? 'rgba(26, 24, 20, 0.36)' : 'rgba(6, 9, 14, 0.60)')) + ';');
	lines.push('  --obs-shadow: ' + (t.shadow || (isLight ? '0 8px 24px rgba(32, 28, 20, 0.12)' : '0 8px 24px rgba(0, 0, 0, 0.32)')) + ';');
	lines.push('  --obs-shadow-lg: ' + (t.shadowLg || (isLight ? '0 16px 40px rgba(32, 28, 20, 0.18)' : '0 16px 44px rgba(0, 0, 0, 0.44)')) + ';');
	lines.push('  --obs-scrollbar: ' + (t.scrollbar || hexToRgba(t.text2, 0.24)) + ';');
	lines.push('  --obs-pulse-ring: ' + hexToRgba(t.mint, isLight ? 0.36 : 0.45) + ';');
	lines.push('  --obs-edge-flow: ' + hexToRgba(t.cyan, isLight ? 0.50 : 0.45) + ';');
	lines.push('  --obs-edge-dns: ' + hexToRgba(t.magenta, isLight ? 0.48 : 0.42) + ';');
	lines.push('  --obs-edge-blocked: ' + hexToRgba(t.red, isLight ? 0.55 : 0.50) + ';');
	lines.push('  --obs-node-glow: ' + hexToRgba(t.cyan, t.calm ? 0.35 : 0.55) + ';');
	var series = t.series || [t.cyan, t.mint, t.magenta, t.amber, t.cyan, t.mint, t.red, t.text2];
	for (var si = 0; si < 8; si++) {
		lines.push('  --obs-chart-series-' + (si + 1) + ': ' + (series[si] || t.cyan) + ';');
	}
	if (isDefault) {
		lines.push('  --obs-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;');
		lines.push('  --obs-sans: "Inter", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;');
		lines.push('  --obs-r: 10px;');
		lines.push('  --obs-r-sm: 7px;');
		lines.push('  --sm-font-sans: var(--obs-sans);');
		lines.push('  --sm-font-mono: var(--obs-mono);');
		lines.push('  --sm-space-1: 4px;');
		lines.push('  --sm-space-2: 8px;');
		lines.push('  --sm-space-3: 12px;');
		lines.push('  --sm-space-4: 16px;');
		lines.push('  --sm-space-5: 24px;');
		lines.push('  --sm-space-6: 32px;');
		lines.push('  --sm-radius-panel: var(--obs-r);');
		lines.push('  --sm-radius-control: 6px;');
	}
	lines.push('  --sm-page-bg: var(--obs-bg0);');
	lines.push('  --sm-surface: var(--obs-bg1);');
	lines.push('  --sm-surface-raised: var(--obs-bg2);');
	lines.push('  --sm-surface-muted: ' + (isLight ? 'var(--obs-bg2)' : 'var(--obs-bg0)') + ';');
	lines.push('  --sm-surface-overlay: ' + hexToRgba(t.bg1, isLight ? 0.97 : 0.96) + ';');
	lines.push('  --sm-text-primary: var(--obs-text);');
	lines.push('  --sm-text-secondary: var(--obs-text2);');
	lines.push('  --sm-text-muted: var(--obs-text3);');
	lines.push('  --sm-border-subtle: var(--obs-line);');
	lines.push('  --sm-border-default: var(--obs-line2);');
	lines.push('  --sm-border-strong: ' + t.borderStrong + ';');
	lines.push('  --sm-accent: var(--obs-cyan);');
	lines.push('  --sm-accent-hover: ' + t.accentHover + ';');
	lines.push('  --sm-accent-subtle: ' + hexToRgba(t.cyan, isLight ? 0.11 : 0.14) + ';');
	lines.push('  --sm-btn-primary-fg: ' + t.btnPrimaryFg + ';');
	lines.push('  --sm-focus-ring: ' + hexToRgba(t.cyan, isLight ? 0.35 : 0.45) + ';');
	lines.push('  --sm-success: var(--obs-mint);');
	lines.push('  --sm-success-bg: ' + hexToRgba(t.mint, isLight ? 0.11 : 0.13) + ';');
	lines.push('  --sm-success-border: ' + hexToRgba(t.mint, isLight ? 0.36 : 0.38) + ';');
	lines.push('  --sm-warning: var(--obs-amber);');
	lines.push('  --sm-warning-bg: ' + hexToRgba(t.amber, isLight ? 0.11 : 0.13) + ';');
	lines.push('  --sm-warning-border: ' + hexToRgba(t.amber, isLight ? 0.36 : 0.38) + ';');
	lines.push('  --sm-danger: var(--obs-red);');
	lines.push('  --sm-danger-bg: ' + hexToRgba(t.red, isLight ? 0.11 : 0.14) + ';');
	lines.push('  --sm-danger-border: ' + hexToRgba(t.red, isLight ? 0.36 : 0.40) + ';');
	lines.push('  --sm-info: var(--obs-cyan);');
	lines.push('  --sm-info-bg: ' + hexToRgba(t.cyan, isLight ? 0.10 : 0.12) + ';');
	lines.push('  --sm-info-border: ' + hexToRgba(t.cyan, isLight ? 0.34 : 0.36) + ';');
	lines.push('  --sm-unknown: var(--obs-text3);');
	lines.push('  --sm-unknown-bg: ' + hexToRgba(t.text3, isLight ? 0.12 : 0.16) + ';');
	lines.push('  --sm-unknown-border: ' + hexToRgba(t.text3, isLight ? 0.34 : 0.38) + ';');
	lines.push('  --sm-violet: var(--obs-magenta);');
	lines.push('  --sm-violet-bg: ' + hexToRgba(t.magenta, isLight ? 0.10 : 0.13) + ';');
	lines.push('  --sm-violet-border: ' + hexToRgba(t.magenta, isLight ? 0.32 : 0.36) + ';');
	lines.push('  --sm-chart-rx: var(--obs-cyan);');
	lines.push('  --sm-chart-tx: ' + (t.chartTx || 'var(--obs-mint)') + ';');
	lines.push('  --sm-chart-total: var(--obs-magenta);');
	lines.push('  --sm-chart-cached: var(--obs-cyan);');
	lines.push('  --sm-chart-resolved: var(--obs-mint);');
	lines.push('  --sm-chart-blocked: var(--obs-red);');
	lines.push('  --sm-chart-error: var(--obs-amber);');
	lines.push('  --sm-chart-nodata: var(--obs-text3);');
	lines.push('  --sm-chart-rtt: var(--obs-cyan);');
	lines.push('}');
	return lines.join('\n');
}

function injectStyles() {
	if (document.getElementById('sm-native-styles')) return;
	var themeBlocks = [
		buildThemeCss('calm-slate', true, {
			mode: 'dark', calm: true,
			bg0: '#14171c', bg1: '#1a1e25', bg2: '#222730', bg3: '#2a303b',
			line: '#2b323e', line2: '#3a4353', borderStrong: '#4c576b', barBg: '#111419',
			text: '#e4e8ef', text2: '#a7b1c2', text3: '#8592a6',
			cyan: '#6fa8dc', mint: '#68b693', amber: '#d8a657', red: '#de7478', magenta: '#a98fd6',
			accentHover: '#8dbce6', btnPrimaryFg: '#10141a',
			glow: 'transparent', kpiGlow: 'transparent', topoGlow: 'transparent', scanlineOpacity: '0',
			series: ['#6fa8dc', '#68b693', '#a98fd6', '#d8a657', '#5ca4a9', '#7b93d6', '#de7478', '#8ca87a']
		}),
		buildThemeCss('nord-mist', false, {
			mode: 'dark', calm: true,
			bg0: '#20252e', bg1: '#282e39', bg2: '#313846', bg3: '#3b4354',
			line: '#374050', line2: '#475266', borderStrong: '#5a677e', barBg: '#1c2028',
			text: '#e8ecf2', text2: '#c4cddb', text3: '#96a2b5',
			cyan: '#81b2c4', mint: '#8fb88e', amber: '#dfbe7e', red: '#df8289', magenta: '#b395b8',
			accentHover: '#9dc6d4', btnPrimaryFg: '#1a2028',
			glow: 'transparent', kpiGlow: 'transparent', topoGlow: 'transparent', scanlineOpacity: '0',
			series: ['#81b2c4', '#8fb88e', '#b395b8', '#dfbe7e', '#6ea6a8', '#839bc4', '#df8289', '#a6b882']
		}),
		buildThemeCss('sage-dusk', false, {
			mode: 'dark', calm: true,
			bg0: '#141917', bg1: '#1b211f', bg2: '#222a27', bg3: '#2b3531',
			line: '#2c3732', line2: '#3d4b45', borderStrong: '#506159', barBg: '#111614',
			text: '#e3eae6', text2: '#a5b5ad', text3: '#85988f',
			cyan: '#6daea5', mint: '#7dbb8a', amber: '#d6aa63', red: '#dc7a78', magenta: '#a696c9',
			accentHover: '#8cc2ba', btnPrimaryFg: '#101714',
			glow: 'transparent', kpiGlow: 'transparent', topoGlow: 'transparent', scanlineOpacity: '0',
			series: ['#6daea5', '#7dbb8a', '#a696c9', '#d6aa63', '#6b9ec2', '#9ab57c', '#dc7a78', '#8ca99c']
		}),
		buildThemeCss('warm-paper', false, {
			mode: 'light', calm: true,
			bg0: '#f4f1ea', bg1: '#fbf9f4', bg2: '#efeae0', bg3: '#e4ddd0',
			line: '#dfd7c8', line2: '#c8beac', borderStrong: '#b0a48f', barBg: '#ebe5d9',
			text: '#2a2620', text2: '#524b41', text3: '#696053',
			barText: '#2a2620', barText2: '#524b41', barMuted: '#696053',
			cyan: '#2b6b84', mint: '#2e7154', amber: '#8c5a14', red: '#ae3f3b', magenta: '#734f96',
			accentHover: '#215469', btnPrimaryFg: '#ffffff',
			glow: 'transparent', kpiGlow: 'transparent', topoGlow: 'transparent', scanlineOpacity: '0',
			series: ['#2b6b84', '#2e7154', '#734f96', '#8c5a14', '#337a7a', '#4c5fa3', '#ae3f3b', '#5c7a3e']
		}),
		buildThemeCss('dark', false, {
			mode: 'dark',
			bg0: '#050810', bg1: '#0c1220', bg2: '#111a2b', bg3: '#17223a',
			line: '#1a2540', line2: '#273656', borderStrong: '#364a72', barBg: '#0a0f1c',
			text: '#e3e9f4', text2: '#93a6c7', text3: '#8291a8',
			cyan: '#22d3ee', mint: '#34d399', amber: '#fbbf24', red: '#f87171', magenta: '#e879f9',
			accentHover: '#67e8f9', btnPrimaryFg: '#050810',
			glow: 'rgba(34, 211, 238, 0.08)', kpiGlow: 'rgba(34, 211, 238, 0.07)', topoGlow: 'rgba(34, 211, 238, 0.05)',
			scanlineOpacity: '0.35',
			series: ['#22d3ee', '#34d399', '#e879f9', '#fbbf24', '#38bdf8', '#a78bfa', '#f87171', '#4ade80']
		}),
		buildThemeCss('light', false, {
			mode: 'light',
			bg0: '#eef1f5', bg1: '#ffffff', bg2: '#f3f6fa', bg3: '#e6ecf3',
			line: '#dbe3ec', line2: '#c3cfdd', borderStrong: '#9fb1c6', barBg: '#0a2540',
			text: '#1f2c42', text2: '#3f5169', text3: '#526478',
			barText: '#ffffff', barText2: '#c7d6e8', barMuted: '#8aa2bd',
			cyan: '#0e7fa0', mint: '#0c7551', amber: '#a16207', red: '#c53030', magenta: '#9333ea',
			accentHover: '#0b6682', btnPrimaryFg: '#ffffff',
			glow: 'rgba(14, 127, 160, 0.05)', kpiGlow: 'rgba(14, 127, 160, 0.04)', topoGlow: 'rgba(14, 127, 160, 0.04)',
			scanlineOpacity: '0',
			series: ['#0e7fa0', '#0c7551', '#7c3aed', '#a16207', '#0284c7', '#4f46e5', '#c53030', '#0d9488']
		}),
		buildThemeCss('terminal', false, {
			mode: 'dark',
			bg0: '#000000', bg1: '#030a05', bg2: '#061a0d', bg3: '#0a2413',
			line: '#0f3a1e', line2: '#1a4d2a', borderStrong: '#276e3d', barBg: '#000000',
			text: '#c8ffd9', text2: '#63d68f', text3: '#43a86b',
			cyan: '#00f48e', mint: '#00f48e', amber: '#d0ff4d', red: '#ff6a3d', magenta: '#7dffb8',
			accentHover: '#52ffb4', btnPrimaryFg: '#000000', chartTx: 'var(--obs-amber)',
			glow: 'rgba(0, 244, 142, 0.07)', kpiGlow: 'rgba(0, 244, 142, 0.07)', topoGlow: 'rgba(0, 244, 142, 0.05)',
			scanlineOpacity: '0.35',
			series: ['#00f48e', '#d0ff4d', '#7dffb8', '#38e89e', '#86efac', '#a3e635', '#ff6a3d', '#34d399']
		}),
		buildThemeCss('midnight', false, {
			mode: 'dark',
			bg0: '#060a18', bg1: '#0a1024', bg2: '#0e1730', bg3: '#131f42',
			line: '#16224a', line2: '#22346b', borderStrong: '#31498c', barBg: '#070c1d',
			text: '#dde6fb', text2: '#93a5d8', text3: '#7e8db8',
			cyan: '#38bdf8', mint: '#2dd4bf', amber: '#fbbf24', red: '#fb7185', magenta: '#c084fc',
			accentHover: '#7dd3fc', btnPrimaryFg: '#04121f',
			glow: 'rgba(56, 189, 248, 0.08)', kpiGlow: 'rgba(56, 189, 248, 0.07)', topoGlow: 'rgba(56, 189, 248, 0.05)',
			scanlineOpacity: '0',
			series: ['#38bdf8', '#2dd4bf', '#c084fc', '#fbbf24', '#60a5fa', '#818cf8', '#fb7185', '#34d399']
		}),
		buildThemeCss('nord', false, {
			mode: 'dark',
			bg0: '#242933', bg1: '#2e3440', bg2: '#3b4252', bg3: '#434c5e',
			line: '#3b4252', line2: '#4c566a', borderStrong: '#5e6a80', barBg: '#1f242c',
			text: '#eceff4', text2: '#d8dee9', text3: '#a3adc0',
			cyan: '#88c0d0', mint: '#a3be8c', amber: '#ebcb8b', red: '#df8289', magenta: '#b48ead',
			accentHover: '#a5d8e6', btnPrimaryFg: '#20262e',
			glow: 'rgba(136, 192, 208, 0.06)', kpiGlow: 'rgba(136, 192, 208, 0.06)', topoGlow: 'rgba(136, 192, 208, 0.05)',
			scanlineOpacity: '0',
			series: ['#88c0d0', '#a3be8c', '#b48ead', '#ebcb8b', '#81a1c1', '#8fbcbb', '#df8289', '#d08770']
		}),
		buildThemeCss('emerald', false, {
			mode: 'dark',
			bg0: '#04110c', bg1: '#071b13', bg2: '#0a2419', bg3: '#0e3222',
			line: '#0f3325', line2: '#17573d', borderStrong: '#1f6e4d', barBg: '#03130d',
			text: '#d9f7e8', text2: '#7fcfa9', text3: '#64aa88',
			cyan: '#34d399', mint: '#4ade80', amber: '#facc15', red: '#f87171', magenta: '#6ee7b7',
			accentHover: '#6ee7b7', btnPrimaryFg: '#03130c',
			glow: 'rgba(52, 211, 153, 0.08)', kpiGlow: 'rgba(52, 211, 153, 0.07)', topoGlow: 'rgba(52, 211, 153, 0.05)',
			scanlineOpacity: '0',
			series: ['#34d399', '#4ade80', '#6ee7b7', '#facc15', '#2dd4bf', '#a3e635', '#f87171', '#38bdf8']
		}),
		buildThemeCss('graphite', false, {
			mode: 'dark',
			bg0: '#0b0b0d', bg1: '#131316', bg2: '#1a1a1f', bg3: '#222228',
			line: '#26262e', line2: '#3a3a44', borderStrong: '#4a4a56', barBg: '#0e0e11',
			text: '#ececf1', text2: '#a8a8b8', text3: '#8c8c9c',
			cyan: '#fb923c', mint: '#4ade80', amber: '#facc15', red: '#ef4444', magenta: '#a78bfa',
			accentHover: '#fdba74', btnPrimaryFg: '#1c1005',
			glow: 'rgba(251, 146, 60, 0.06)', kpiGlow: 'rgba(251, 146, 60, 0.06)', topoGlow: 'rgba(251, 146, 60, 0.04)',
			scanlineOpacity: '0',
			series: ['#fb923c', '#4ade80', '#a78bfa', '#facc15', '#38bdf8', '#f472b6', '#ef4444', '#2dd4bf']
		}),
		buildThemeCss('warm', false, {
			mode: 'light',
			bg0: '#f5f1ea', bg1: '#fdfbf7', bg2: '#f7f2e9', bg3: '#ece4d4',
			line: '#e3dac8', line2: '#cfc3ab', borderStrong: '#b3a489', barBg: '#2e2620',
			text: '#3a3226', text2: '#5d5343', text3: '#695e4c',
			barText: '#ffffff', barText2: '#e8dcc8', barMuted: '#cbb896',
			cyan: '#b45309', mint: '#3f7d4e', amber: '#92600a', red: '#b3352b', magenta: '#8d4fb8',
			accentHover: '#92400e', btnPrimaryFg: '#ffffff',
			glow: 'rgba(180, 83, 9, 0.05)', kpiGlow: 'rgba(180, 83, 9, 0.04)', topoGlow: 'rgba(180, 83, 9, 0.04)',
			scanlineOpacity: '0',
			series: ['#b45309', '#3f7d4e', '#8d4fb8', '#92600a', '#2b6b84', '#6d5c9e', '#b3352b', '#4d7c4f']
		})
	];

	var css = [
		/* ---------- Local Fonts: Inter + JetBrains Mono (Cyrillic, no CDN) ---------- */
		'@font-face {',
		'  font-family: "Inter"; font-style: normal; font-weight: 100 900; font-display: swap;',
		'  src: url("/luci-static/resources/observatory/fonts/InterVariable.woff2") format("woff2");',
		'}',
		'@font-face {',
		'  font-family: "JetBrains Mono"; font-style: normal; font-weight: 400; font-display: swap;',
		'  src: url("/luci-static/resources/observatory/fonts/JetBrainsMono-Regular.woff2") format("woff2");',
		'}',
		'@font-face {',
		'  font-family: "JetBrains Mono"; font-style: normal; font-weight: 500; font-display: swap;',
		'  src: url("/luci-static/resources/observatory/fonts/JetBrainsMono-Medium.woff2") format("woff2");',
		'}',
		'@font-face {',
		'  font-family: "JetBrains Mono"; font-style: normal; font-weight: 600; font-display: swap;',
		'  src: url("/luci-static/resources/observatory/fonts/JetBrainsMono-SemiBold.woff2") format("woff2");',
		'}',
		'@font-face {',
		'  font-family: "JetBrains Mono"; font-style: normal; font-weight: 700; font-display: swap;',
		'  src: url("/luci-static/resources/observatory/fonts/JetBrainsMono-Bold.woff2") format("woff2");',
		'}',
		themeBlocks.join('\n'),
		':root[data-sm-theme="terminal"] .sm-wrap, .sm-wrap[data-sm-theme="terminal"] { text-shadow: 0 0 6px rgba(0, 244, 142, 0.12); }',
		/* Calm themes: restrained KPI cards (neutral values unless warn/crit + subtle top accent edge) */
		':root[data-sm-theme="calm-slate"] .sm-wrap .obs-kpi.cyan .v, .sm-wrap[data-sm-theme="calm-slate"] .obs-kpi.cyan .v,',
		':root[data-sm-theme="calm-slate"] .sm-wrap .obs-kpi.mint .v, .sm-wrap[data-sm-theme="calm-slate"] .obs-kpi.mint .v,',
		':root[data-sm-theme="nord-mist"] .sm-wrap .obs-kpi.cyan .v, .sm-wrap[data-sm-theme="nord-mist"] .obs-kpi.cyan .v,',
		':root[data-sm-theme="nord-mist"] .sm-wrap .obs-kpi.mint .v, .sm-wrap[data-sm-theme="nord-mist"] .obs-kpi.mint .v,',
		':root[data-sm-theme="sage-dusk"] .sm-wrap .obs-kpi.cyan .v, .sm-wrap[data-sm-theme="sage-dusk"] .obs-kpi.cyan .v,',
		':root[data-sm-theme="sage-dusk"] .sm-wrap .obs-kpi.mint .v, .sm-wrap[data-sm-theme="sage-dusk"] .obs-kpi.mint .v,',
		':root[data-sm-theme="warm-paper"] .sm-wrap .obs-kpi.cyan .v, .sm-wrap[data-sm-theme="warm-paper"] .obs-kpi.cyan .v,',
		':root[data-sm-theme="warm-paper"] .sm-wrap .obs-kpi.mint .v, .sm-wrap[data-sm-theme="warm-paper"] .obs-kpi.mint .v { color: var(--obs-text); }',
		':root[data-sm-theme="calm-slate"] .sm-wrap .obs-kpi.cyan, .sm-wrap[data-sm-theme="calm-slate"] .obs-kpi.cyan,',
		':root[data-sm-theme="nord-mist"] .sm-wrap .obs-kpi.cyan, .sm-wrap[data-sm-theme="nord-mist"] .obs-kpi.cyan,',
		':root[data-sm-theme="sage-dusk"] .sm-wrap .obs-kpi.cyan, .sm-wrap[data-sm-theme="sage-dusk"] .obs-kpi.cyan,',
		':root[data-sm-theme="warm-paper"] .sm-wrap .obs-kpi.cyan, .sm-wrap[data-sm-theme="warm-paper"] .obs-kpi.cyan { border-top: 2px solid var(--obs-cyan); }',
		':root[data-sm-theme="calm-slate"] .sm-wrap .obs-kpi.mint, .sm-wrap[data-sm-theme="calm-slate"] .obs-kpi.mint,',
		':root[data-sm-theme="nord-mist"] .sm-wrap .obs-kpi.mint, .sm-wrap[data-sm-theme="nord-mist"] .obs-kpi.mint,',
		':root[data-sm-theme="sage-dusk"] .sm-wrap .obs-kpi.mint, .sm-wrap[data-sm-theme="sage-dusk"] .obs-kpi.mint,',
		':root[data-sm-theme="warm-paper"] .sm-wrap .obs-kpi.mint, .sm-wrap[data-sm-theme="warm-paper"] .obs-kpi.mint { border-top: 2px solid var(--obs-mint); }',
		':root[data-sm-theme="calm-slate"] .sm-wrap .obs-kpi.amber, .sm-wrap[data-sm-theme="calm-slate"] .obs-kpi.amber,',
		':root[data-sm-theme="nord-mist"] .sm-wrap .obs-kpi.amber, .sm-wrap[data-sm-theme="nord-mist"] .obs-kpi.amber,',
		':root[data-sm-theme="sage-dusk"] .sm-wrap .obs-kpi.amber, .sm-wrap[data-sm-theme="sage-dusk"] .obs-kpi.amber,',
		':root[data-sm-theme="warm-paper"] .sm-wrap .obs-kpi.amber, .sm-wrap[data-sm-theme="warm-paper"] .obs-kpi.amber { border-top: 2px solid var(--obs-amber); }',
		':root[data-sm-theme="calm-slate"] .sm-wrap .obs-kpi.red, .sm-wrap[data-sm-theme="calm-slate"] .obs-kpi.red,',
		':root[data-sm-theme="nord-mist"] .sm-wrap .obs-kpi.red, .sm-wrap[data-sm-theme="nord-mist"] .obs-kpi.red,',
		':root[data-sm-theme="sage-dusk"] .sm-wrap .obs-kpi.red, .sm-wrap[data-sm-theme="sage-dusk"] .obs-kpi.red,',
		':root[data-sm-theme="warm-paper"] .sm-wrap .obs-kpi.red, .sm-wrap[data-sm-theme="warm-paper"] .obs-kpi.red { border-top: 2px solid var(--obs-red); }',

		/* ---------- Fullscreen Shell & Scanline Overlay ---------- */
		'html.obs-fs-active, body.obs-fs-active { overflow: hidden !important; }',
		'.sm-wrap.obs-fullscreen {',
		'  position: fixed; inset: 0; z-index: 900;',
		'  overflow-y: auto; overflow-x: hidden;',
		'  background: var(--obs-bg0); color: var(--obs-text);',
		'  padding: 0; margin: 0; max-width: none; border: none; border-radius: 0;',
		'  font: 14px/1.55 var(--obs-sans);',
		'  -webkit-font-smoothing: antialiased;',
		'}',
		'.sm-wrap.obs-fullscreen::before {',
		'  content: ""; position: fixed; inset: 0; pointer-events: none; z-index: 960; opacity: var(--obs-scanline-opacity, 0);',
		'  background: repeating-linear-gradient(0deg, transparent 0 2px, rgba(255, 255, 255, 0.012) 2px 3px);',
		'}',
		'html.obs-anim-off .sm-wrap.obs-fullscreen::before, body.obs-anim-off .sm-wrap.obs-fullscreen::before, .obs-anim-off .sm-wrap.obs-fullscreen::before { display: none; }',
		'#modal_overlay, .alert-message { z-index: 1200 !important; }',

		/* Scoped Scrollbars & Selection */
		'.sm-wrap ::selection { background: var(--obs-selection-bg); }',
		'.sm-wrap::-webkit-scrollbar, .sm-wrap *::-webkit-scrollbar { width: 6px; height: 6px; }',
		'.sm-wrap::-webkit-scrollbar-track, .sm-wrap *::-webkit-scrollbar-track { background: transparent; }',
		'.sm-wrap::-webkit-scrollbar-thumb, .sm-wrap *::-webkit-scrollbar-thumb { background: var(--obs-scrollbar); border-radius: 3px; }',

		/* ---------- Observatory Utility Typography ---------- */
		'.sm-wrap .obs-mono, .sm-wrap .mono { font-family: var(--obs-mono); font-variant-numeric: tabular-nums; }',
		'.sm-wrap .label, .sm-wrap .obs-label { background: transparent !important; background-color: transparent !important; border: 0 !important; border-radius: 0 !important; padding: 0 !important; box-shadow: none !important; text-shadow: none !important; font-family: var(--obs-sans); font-size: 11px; font-weight: 600; letter-spacing: 0.04em; text-transform: none; color: var(--obs-text3); }',
		'.sm-wrap label { background: transparent; box-shadow: none; text-shadow: none; }',
		'.sm-wrap .obs-rl { font-family: var(--obs-sans); color: var(--obs-text3); }',
		'.sm-wrap .obs-num { text-align: right; font-variant-numeric: tabular-nums; }',

		/* ---------- Observatory LuCI Top Bar ---------- */
		'.sm-wrap .obs-luci-bar {',
		'  display: flex; align-items: center; gap: 16px; padding: 0 20px; height: 44px;',
		'  background: var(--obs-bar-bg); border-bottom: 1px solid var(--obs-line);',
		'  font-family: var(--obs-sans); font-size: 12px; color: var(--obs-bar-text2);',
		'  position: sticky; top: 0; z-index: 120;',
		'}',
		'.sm-wrap .obs-luci-brand { display: flex; align-items: center; gap: 10px; color: var(--obs-bar-text2); white-space: nowrap; }',
		'.sm-wrap .obs-luci-brand b { color: var(--obs-bar-text); font-weight: 600; }',
		'.sm-wrap .obs-luci-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--obs-mint); box-shadow: 0 0 6px var(--obs-pulse-ring); flex: none; }',
		'.sm-wrap .obs-luci-right { margin-left: auto; display: flex; gap: 14px; color: var(--obs-bar-muted); align-items: center; white-space: nowrap; overflow: hidden; }',
		'.sm-wrap .obs-luci-right b { color: var(--obs-bar-text2); }',
		'.sm-wrap .obs-luci-bar a { color: var(--obs-bar-text2); text-decoration: none; }',
		'.sm-wrap .obs-luci-bar a:hover { color: var(--obs-bar-text); text-decoration: none; }',
		'.sm-wrap .obs-luci-bar button { background: none; background-image: none; border: none; box-shadow: none; color: inherit; font: inherit; cursor: pointer; padding: 0; margin: 0; }',
		'.sm-wrap .obs-luci-bar button:hover { color: var(--obs-cyan); }',
		'.sm-wrap .obs-luci-bar button.obs-chip { background: var(--obs-bg2); border: 1px solid var(--obs-line2); padding: 4px 10px; font-size: 12px; color: var(--obs-text2); }',
		'.sm-wrap .obs-luci-bar button.obs-chip:hover { border-color: var(--obs-cyan); color: var(--obs-text); }',
		'.sm-wrap .obs-luci-bar button.obs-chip[aria-pressed="true"] { background: var(--sm-accent-subtle); border-color: var(--obs-cyan); color: var(--obs-cyan); }',
		':root[data-sm-theme="light"] .sm-wrap .obs-luci-bar button.obs-chip[aria-pressed="true"], .sm-wrap[data-sm-theme="light"] .obs-luci-bar button.obs-chip[aria-pressed="true"] { background: var(--obs-cyan); border-color: var(--obs-cyan); color: var(--sm-btn-primary-fg); }',
		':root[data-sm-theme="warm"] .sm-wrap .obs-luci-bar button.obs-chip[aria-pressed="true"], .sm-wrap[data-sm-theme="warm"] .obs-luci-bar button.obs-chip[aria-pressed="true"] { background: var(--obs-cyan); border-color: var(--obs-cyan); color: var(--sm-btn-primary-fg); }',

		/* Topbar Compact Theme Switcher Popover */
		'.sm-wrap .obs-theme-picker { position: relative; display: inline-flex; align-items: center; }',
		'.sm-wrap .obs-theme-trigger { display: inline-flex; align-items: center; gap: 6px; }',
		'.sm-wrap .obs-theme-dot { width: 9px; height: 9px; border-radius: 50%; flex: none; border: 1px solid var(--obs-line2); }',
		'.sm-wrap .obs-theme-trigger-lbl { max-width: 108px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
		'.sm-wrap .obs-theme-pop {',
		'  position: absolute; right: 0; top: calc(100% + 6px); z-index: 260;',
		'  width: 270px; max-height: min(74vh, 520px); overflow-y: auto;',
		'  background: var(--obs-bg1); color: var(--obs-text);',
		'  border: 1px solid var(--obs-line2); border-radius: var(--obs-r);',
		'  box-shadow: var(--obs-shadow-lg); padding: 8px; text-align: left;',
		'}',
		'.sm-wrap .obs-theme-pop[hidden] { display: none !important; }',
		'.sm-wrap .obs-theme-pop-group { display: flex; flex-direction: column; gap: 2px; }',
		'.sm-wrap .obs-theme-pop-group + .obs-theme-pop-group { margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--obs-line); }',
		'.sm-wrap .obs-theme-pop-label {',
		'  display: flex; align-items: center; justify-content: space-between; gap: 6px;',
		'  padding: 2px 6px 4px; font-family: var(--obs-sans); font-size: 10.5px; font-weight: 700;',
		'  letter-spacing: 0.04em; color: var(--obs-text3);',
		'}',
		'.sm-wrap .obs-luci-bar button.obs-theme-pop-item, .sm-wrap .obs-theme-pop-item {',
		'  display: flex; align-items: center; gap: 8px; width: 100%; text-align: left;',
		'  padding: 6px 8px; min-height: 30px; border-radius: 6px; border: 1px solid transparent;',
		'  background: transparent; color: var(--obs-text2); font-family: var(--obs-sans); font-size: 12px; font-weight: 500;',
		'  cursor: pointer; transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;',
		'}',
		'.sm-wrap .obs-luci-bar button.obs-theme-pop-item:hover, .sm-wrap .obs-theme-pop-item:hover { background: var(--obs-row-hover); color: var(--obs-text); border-color: var(--obs-line); }',
		'.sm-wrap .obs-luci-bar button.obs-theme-pop-item[aria-checked="true"], .sm-wrap .obs-theme-pop-item[aria-checked="true"] {',
		'  background: var(--sm-accent-subtle); border-color: var(--sm-info-border); color: var(--obs-cyan); font-weight: 600;',
		'}',
		'.sm-wrap .obs-theme-pop-swatches { display: inline-flex; width: 32px; height: 12px; border-radius: 3px; overflow: hidden; border: 1px solid var(--obs-line2); flex: none; }',
		'.sm-wrap .obs-theme-pop-swatches i { flex: 1; display: block; height: 100%; }',
		'.sm-wrap .obs-theme-pop-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
		'.sm-wrap .obs-theme-pop-check { flex: none; opacity: 0; color: var(--obs-cyan); display: inline-flex; align-items: center; }',
		'.sm-wrap .obs-theme-pop-item[aria-checked="true"] .obs-theme-pop-check { opacity: 1; }',

		/* ---------- Observatory App Header ---------- */
		'.sm-wrap .obs-app-header {',
		'  display: flex; align-items: center; gap: 14px; padding: 10px 20px 6px; margin: 0 !important; flex-wrap: wrap;',
		'  border: 0 !important; box-shadow: none !important; position: static !important; top: auto !important; min-height: 0 !important;',
		'  background: radial-gradient(1200px 300px at 20% -50%, var(--obs-glow), transparent 60%), var(--obs-bg1);',
		'}',
		'.sm-wrap .obs-brand { display: flex; align-items: center; gap: 14px; }',
		'.sm-wrap .obs-radar { width: 46px; height: 46px; flex: none; }',
		'.sm-wrap .obs-radar .sweep { transform-origin: 23px 23px; animation: obs-spin 4.2s linear infinite; }',
		'@keyframes obs-spin { to { transform: rotate(360deg); } }',
		'.sm-wrap .obs-brand h1 { font-family: var(--obs-sans); font-size: 20px; font-weight: 700; letter-spacing: 0.03em; text-transform: none; margin: 0; line-height: 1.25; color: var(--obs-text); }',
		'.sm-wrap .obs-brand h1 em { font-style: normal; color: var(--obs-cyan); }',
		'.sm-wrap .obs-brand .sub { font-family: var(--obs-sans); font-size: 12px; color: var(--obs-text3); letter-spacing: 0.03em; margin-top: 2px; }',
		'.sm-wrap .obs-live-badge {',
		'  display: inline-flex; align-items: center; gap: 7px; margin-left: 6px; padding: 4px 10px;',
		'  border: 1px solid var(--sm-success-border); border-radius: 999px; vertical-align: middle;',
		'  font-family: var(--obs-sans); font-size: 11px; font-weight: 600; letter-spacing: 0.04em; color: var(--obs-mint);',
		'}',
		'.sm-wrap .obs-live-badge i { width: 6px; height: 6px; border-radius: 50%; background: var(--obs-mint); animation: obs-pulse 1.5s ease-in-out infinite; }',
		'.sm-wrap .obs-live-badge.paused { border-color: var(--sm-warning-border); color: var(--obs-amber); }',
		'.sm-wrap .obs-live-badge.paused i { background: var(--obs-amber); animation: none; }',
		'.sm-wrap .obs-live-badge.err { border-color: var(--sm-danger-border); color: var(--obs-red); }',
		'.sm-wrap .obs-live-badge.err i { background: var(--obs-red); animation: none; }',
		'@keyframes obs-pulse { 0%, 100% { opacity: 1; box-shadow: 0 0 0 0 var(--obs-pulse-ring); } 50% { opacity: 0.55; box-shadow: 0 0 0 5px transparent; } }',
		'.sm-wrap .obs-header-stats { margin-left: auto; display: flex; gap: 26px; flex-wrap: wrap; }',
		'.sm-wrap .obs-hstat { display: flex; flex-direction: column; gap: 2px; }',
		'.sm-wrap .obs-hstat .label, .sm-wrap .obs-hstat .obs-label { font-family: var(--obs-sans); font-size: 11px; font-weight: 600; letter-spacing: 0.04em; text-transform: none; color: var(--obs-text3); }',
		'.sm-wrap .obs-hstat .v { font-family: var(--obs-sans); font-size: 15px; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--obs-text); }',
		'.sm-wrap .obs-hstat .v.up { color: var(--obs-mint); }',
		'.sm-wrap .obs-hstat .v.warn { color: var(--obs-amber); }',
		'.sm-wrap .obs-hstat .v.crit { color: var(--obs-red); }',

		/* ---------- Observatory Tabs & Time Range Chips ---------- */
		'.sm-wrap .obs-tabs {',
		'  display: flex; align-items: center; gap: 2px; padding: 0 12px; margin: 0 !important; background: var(--obs-bg1);',
		'  border-top: 0 !important; border-bottom: 1px solid var(--obs-line); box-shadow: none !important;',
		'  overflow-x: auto; position: sticky; top: 44px; z-index: 110;',
		'}',
		'.sm-wrap .obs-tab {',
		'  appearance: none; background: none; background-image: none; border: none; border-bottom: 2px solid transparent; box-shadow: none;',
		'  padding: 8px 14px 7px; margin: 0; font-family: var(--obs-sans); font-size: 12px; font-weight: 600;',
		'  letter-spacing: 0.04em; text-transform: none; color: var(--obs-text3);',
		'  transition: color 0.15s ease, border-color 0.15s ease; white-space: nowrap; cursor: pointer;',
		'}',
		'.sm-wrap .obs-tab:hover { color: var(--obs-text); }',
		'.sm-wrap .obs-tab[aria-selected="true"], .sm-wrap .obs-tab.active { color: var(--obs-cyan); border-bottom-color: var(--obs-cyan); }',
		'.sm-wrap .obs-tab .n { color: var(--obs-text3); margin-left: 6px; font-variant-numeric: tabular-nums; }',
		'.sm-wrap .obs-tab[aria-selected="true"] .n, .sm-wrap .obs-tab.active .n { color: var(--obs-cyan); }',
		'.sm-wrap .obs-tab:focus-visible { outline: 2px solid var(--obs-cyan); outline-offset: -2px; }',
		'.sm-wrap .obs-range-chips { margin-left: auto; display: flex; gap: 6px; align-items: center; padding: 5px 4px; flex: none; }',
		'.sm-wrap .obs-range-chips .obs-chip { padding: 3px 11px; font-size: 11px; }',

		/* ---------- Observatory Event Ticker ---------- */
		'.sm-wrap .obs-ticker {',
		'  overflow: hidden; border-bottom: 1px solid var(--obs-line); background: var(--obs-bg0);',
		'  font-family: var(--obs-sans); font-size: 12px; color: var(--obs-text2);',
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
		'.sm-wrap .obs-main { padding: 12px 16px 20px; max-width: 1560px; margin: 0 auto; }',
		'.sm-wrap .obs-view { display: none; animation: obs-vin 0.22s ease-out; }',
		'.sm-wrap .obs-view.active { display: block; }',
		'@keyframes obs-vin { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }',
		'.sm-wrap .obs-panel { background: var(--obs-bg1); border: 1px solid var(--obs-line); border-radius: var(--obs-r); box-shadow: none; }',
		'.sm-wrap .obs-panel-head {',
		'  display: flex; align-items: center; gap: 8px 10px; padding: 8px 12px;',
		'  border-bottom: 1px solid var(--obs-line); flex-wrap: wrap;',
		'}',
		'.sm-wrap .obs-panel-head .label, .sm-wrap .obs-panel-head .obs-label { font-family: var(--obs-sans); font-size: 12px; font-weight: 600; letter-spacing: 0.04em; text-transform: none; color: var(--obs-text2); }',
		'.sm-wrap .obs-panel-head .right { margin-left: auto; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }',
		'.sm-wrap .obs-panel-body { padding: 10px 12px; }',

		/* ---------- Observatory Global Context Search Bar ---------- */
		'.sm-wrap .obs-ctx-bar {',
		'  display: flex; flex-wrap: wrap; align-items: center; gap: 8px;',
		'  padding: 6px 10px; margin-bottom: 10px;',
		'  border: 1px solid var(--obs-line); border-radius: var(--obs-r); background: var(--obs-bg1);',
		'}',
		'.sm-wrap .obs-ctx-bar .obs-ctx-search, .sm-wrap .obs-ctx-search { flex: 1 1 230px; min-width: 190px; }',
		'.sm-wrap .obs-ctx-bar .obs-ctx-pills, .sm-wrap .obs-ctx-pills { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }',

		/* ---------- Observatory KPIs, Overview Grid & Chart Hover Tip ---------- */
		'.sm-wrap .obs-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 8px; margin-bottom: 10px; }',
		'.sm-wrap .obs-kpi { background: var(--obs-bg1); border: 1px solid var(--obs-line); border-radius: var(--obs-r); padding: 10px 12px 9px; position: relative; overflow: hidden; }',
		'.sm-wrap .obs-kpi::after { content: ""; position: absolute; inset: 0; background: radial-gradient(220px 90px at 90% -30%, var(--obs-kpi-glow, transparent), transparent 70%); pointer-events: none; }',
		'.sm-wrap .obs-kpi .label, .sm-wrap .obs-kpi .obs-label { display: block; margin-bottom: 5px; font-family: var(--obs-sans); font-size: 11px; font-weight: 600; letter-spacing: 0.04em; text-transform: none; color: var(--obs-text3); }',
		'.sm-wrap .obs-kpi .v { font-family: var(--obs-mono); font-size: 23px; font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1.15; color: var(--obs-text); }',
		'.sm-wrap .obs-kpi .d { font-family: var(--obs-sans); font-size: 12px; color: var(--obs-text3); margin-top: 4px; }',
		'.sm-wrap .obs-kpi .d b.up { color: var(--obs-mint); font-weight: 600; }',
		'.sm-wrap .obs-kpi .d b.dn { color: var(--obs-red); font-weight: 600; }',
		'.sm-wrap .obs-kpi.amber .v, .sm-wrap .obs-kpi.warn .v { color: var(--obs-amber); }',
		'.sm-wrap .obs-kpi.red .v, .sm-wrap .obs-kpi.crit .v { color: var(--obs-red); }',
		'.sm-wrap .obs-kpi.cyan .v { color: var(--obs-cyan); }',
		'.sm-wrap .obs-kpi.mint .v { color: var(--obs-mint); }',
		'.sm-wrap .obs-grid-overview { display: grid; grid-template-columns: minmax(0, 1.7fr) minmax(0, 1fr); gap: 12px; }',
		'.sm-wrap .obs-grid-overview > * { min-width: 0; }',
		'.sm-wrap .obs-col-stack { display: flex; flex-direction: column; gap: 12px; min-width: 0; }',
		'.sm-wrap .obs-chart-wrap { position: relative; }',
		'.sm-wrap .obs-legend { display: flex; gap: 16px; font-family: var(--obs-sans); font-size: 12px; color: var(--obs-text2); flex-wrap: wrap; }',
		'.sm-wrap .obs-legend i { display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-right: 6px; vertical-align: -1px; }',
		'.sm-wrap .obs-chart-tip {',
		'  position: absolute; pointer-events: none; z-index: 16; min-width: 170px;',
		'  background: var(--obs-bg2); border: 1px solid var(--obs-line2); border-radius: 6px;',
		'  padding: 8px 10px; font-family: var(--obs-sans); font-size: 12px; line-height: 1.7; color: var(--obs-text);',
		'  box-shadow: var(--obs-shadow); white-space: nowrap;',
		'}',
		'.sm-wrap .obs-chart-tip[hidden] { display: none; }',
		'.sm-wrap .obs-chart-tip .tt { color: var(--obs-text3); font-size: 11px; letter-spacing: 0.03em; }',
		'.sm-wrap .obs-chart-tip .rx { color: var(--obs-cyan); }',
		'.sm-wrap .obs-chart-tip .tx { color: var(--obs-mint); }',

		/* ---------- Observatory Alerts ---------- */
		'.sm-wrap .obs-alert { display: flex; gap: 11px; padding: 10px 14px; border-left: 3px solid var(--obs-line2); border-bottom: 1px solid var(--obs-line); font-size: 12.5px; align-items: baseline; color: var(--obs-text); }',
		'.sm-wrap .obs-alert:last-child { border-bottom: none; }',
		'.sm-wrap .obs-alert time { font-family: var(--obs-sans); font-size: 12px; color: var(--obs-text3); flex: none; }',
		'.sm-wrap .obs-alert .sev { font-family: var(--obs-sans); font-size: 11px; font-weight: 700; letter-spacing: 0.04em; padding: 2px 6px; border-radius: 3px; flex: none; text-transform: none; }',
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
		'.sm-wrap table.obs-tbl, .sm-wrap .obs-tbl { width: 100%; border-collapse: collapse; font-family: var(--obs-sans); font-size: 12px; background: transparent; border: none; box-shadow: none; }',
		'.sm-wrap table.obs-tbl th, .sm-wrap .obs-tbl th {',
		'  text-align: left; font-size: 12px; font-weight: 700; letter-spacing: 0.04em; text-transform: none;',
		'  color: var(--obs-text3); padding: 8px 12px; border-bottom: 1px solid var(--obs-line2); white-space: nowrap; background: transparent;',
		'}',
		'.sm-wrap table.obs-tbl td, .sm-wrap .obs-tbl td { padding: 7px 12px; border-bottom: 1px solid var(--obs-line); color: var(--obs-text2); font-variant-numeric: tabular-nums; background: transparent; }',
		'.sm-wrap table.obs-tbl tr:last-child td, .sm-wrap .obs-tbl tr:last-child td { border-bottom: none; }',
		'.sm-wrap table.obs-tbl tbody tr, .sm-wrap .obs-tbl tbody tr { transition: background 0.12s ease; }',
		'.sm-wrap table.obs-tbl tbody tr:hover, .sm-wrap .obs-tbl tbody tr:hover { background: var(--obs-row-hover); }',
		'.sm-wrap table.obs-tbl td.h, .sm-wrap .obs-tbl td.h { color: var(--obs-text); font-weight: 500; }',
		'.sm-wrap table.obs-tbl .num, .sm-wrap .obs-tbl .num, .sm-wrap table.obs-tbl th.num, .sm-wrap .obs-tbl th.num, .sm-wrap table.obs-tbl .obs-num, .sm-wrap .obs-tbl .obs-num { text-align: right; white-space: nowrap; }',
		'.sm-wrap .obs-bar-row { display: flex; align-items: center; gap: 10px; padding: 6px 0; font-family: var(--obs-sans); font-size: 12px; }',
		'.sm-wrap .obs-bar-row .bl { flex: 0 0 92px; color: var(--obs-text2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
		'.sm-wrap .obs-bar-row .bt { flex: 1; height: 7px; background: var(--obs-bg2); border-radius: 3px; overflow: hidden; }',
		'.sm-wrap .obs-bar-row .bf { display: block; height: 100%; border-radius: 3px; transition: width 0.5s ease; }',
		'.sm-wrap .obs-bar-row .bv { flex: 0 0 62px; text-align: right; color: var(--obs-text3); font-variant-numeric: tabular-nums; }',

		/* ---------- Observatory Chips, Inputs, Buttons & Pills ---------- */
		'.sm-wrap .obs-chip, .sm-wrap button.obs-chip {',
		'  appearance: none; background: var(--obs-bg2); background-image: none; border: 1px solid var(--obs-line2); border-radius: 999px; box-shadow: none;',
		'  padding: 4px 12px; margin: 0; font-family: var(--obs-sans); font-size: 12px; font-weight: 600; letter-spacing: 0.03em; line-height: 1.35;',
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
		'  font-family: var(--obs-sans); font-size: 12px; height: 36px; min-height: 36px; padding: 0 11px; margin: 0; outline: none; line-height: 1.35; max-width: 100%;',
		'  transition: border-color 150ms ease, box-shadow 150ms ease, background-color 150ms ease;',
		'}',
		'.sm-wrap textarea.obs-inp, .sm-wrap .obs-px-textarea, .sm-wrap .obs-px-editor textarea, .sm-wrap .obs-set-row textarea { height: auto; min-height: 82px; padding: 9px 11px; resize: vertical; line-height: 1.5; }',
		'.sm-wrap select.obs-inp, .sm-wrap .obs-px-select, .sm-wrap .obs-px-editor select, .sm-wrap .obs-px-toolbar select, .sm-wrap .obs-set-row select {',
		'  padding-right: 32px; background-image: var(--obs-select-arrow); background-repeat: no-repeat; background-position: right 10px center; background-size: 13px 13px; cursor: pointer;',
		'}',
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
		'  color: var(--obs-cyan); font-family: var(--obs-sans); font-size: 12px; font-weight: 600; letter-spacing: 0.04em; line-height: 1.35;',
		'  padding: 7px 14px; margin: 0; transition: all 0.15s ease; text-transform: none; cursor: pointer;',
		'  display: inline-flex; align-items: center; justify-content: center; gap: 6px; white-space: nowrap;',
		'}',
		'.sm-wrap .obs-btn:hover, .sm-wrap button.obs-btn:hover { background: var(--obs-accent-hover-bg); color: var(--obs-cyan); }',
		'.sm-wrap .obs-btn.ghost, .sm-wrap button.obs-btn.ghost { background: transparent; border-color: var(--obs-line2); color: var(--obs-text2); }',
		'.sm-wrap .obs-btn.ghost:hover, .sm-wrap button.obs-btn.ghost:hover { border-color: var(--obs-cyan); color: var(--obs-cyan); background: transparent; }',
		'.sm-wrap .obs-btn.danger, .sm-wrap button.obs-btn.danger { background: var(--sm-danger-bg); border-color: var(--obs-red); color: var(--obs-red); }',
		'.sm-wrap .obs-btn.danger:hover, .sm-wrap button.obs-btn.danger:hover { background: var(--obs-danger-hover-bg); color: var(--obs-red); }',
		'.sm-wrap .obs-btn:disabled, .sm-wrap .obs-btn[disabled] { opacity: 0.5; cursor: not-allowed; }',
		'.sm-wrap .obs-btn:focus-visible { outline: 2px solid var(--obs-cyan); outline-offset: 2px; }',
		'.sm-wrap .obs-pill { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px; font-family: var(--obs-sans); font-size: 11.5px; font-weight: 600; letter-spacing: 0.02em; white-space: nowrap; }',
		'.sm-wrap .obs-pill.ok { background: var(--sm-success-bg); color: var(--obs-mint); }',
		'.sm-wrap .obs-pill.warn { background: var(--sm-warning-bg); color: var(--obs-amber); }',
		'.sm-wrap .obs-pill.crit { background: var(--sm-danger-bg); color: var(--obs-red); }',
		'.sm-wrap .obs-pill.info, .sm-wrap .obs-pill.cyan { background: var(--sm-info-bg); color: var(--obs-cyan); }',
		'.sm-wrap .obs-pill.violet { background: var(--sm-violet-bg); color: var(--obs-magenta); }',
		'.sm-wrap .obs-pill.dim { background: var(--obs-bg3); color: var(--obs-text3); }',

		/* ---------- Observatory Topology & SVG Map ---------- */
		'.sm-wrap .obs-topo-grid { display: grid; grid-template-columns: 240px minmax(0, 1fr) 320px; gap: 14px; align-items: start; }',
		'.sm-wrap .obs-topo-grid > * { min-width: 0; }',
		'.sm-wrap .obs-layer-group { display: flex; flex-direction: column; gap: 2px; }',
		'.sm-wrap .obs-layer-item {',
		'  display: flex; align-items: center; gap: 10px; padding: 8px 10px; border-radius: 6px;',
		'  background: none; background-image: none; border: none; box-shadow: none; color: var(--obs-text2); font-family: var(--obs-sans); font-size: 12px;',
		'  text-align: left; transition: background 0.12s ease; width: 100%; cursor: pointer;',
		'}',
		'.sm-wrap .obs-layer-item:hover { background: var(--obs-row-hover); }',
		'.sm-wrap .obs-layer-item .sw { width: 26px; height: 14px; border-radius: 8px; background: var(--obs-bg3); border: 1px solid var(--obs-line2); position: relative; flex: none; transition: all 0.15s ease; }',
		'.sm-wrap .obs-layer-item .sw::after { content: ""; position: absolute; top: 2px; left: 2px; width: 8px; height: 8px; border-radius: 50%; background: var(--obs-text3); transition: all 0.15s ease; }',
		'.sm-wrap .obs-layer-item[aria-pressed="true"] .sw { background: var(--obs-switch-track-on); border-color: var(--obs-cyan); }',
		'.sm-wrap .obs-layer-item[aria-pressed="true"] .sw::after { left: 14px; background: var(--obs-cyan); }',
		'.sm-wrap .obs-watch { display: flex; align-items: center; gap: 9px; padding: 7px 10px; font-family: var(--obs-sans); font-size: 12px; color: var(--obs-text2); border-radius: 6px; }',
		'.sm-wrap .obs-watch i { width: 8px; height: 8px; border-radius: 50%; flex: none; }',
		'.sm-wrap .obs-watch .mono-sm { margin-left: auto; font-size: 12px; color: var(--obs-text3); font-variant-numeric: tabular-nums; }',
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
		'.sm-wrap .obs-topo-hint { position: absolute; left: 12px; bottom: 14px; font-family: var(--obs-sans); font-size: 12px; color: var(--obs-text3); letter-spacing: 0.03em; pointer-events: none; }',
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
		'.sm-wrap .obs-node .nlbl { font-family: var(--obs-sans); font-size: 12px; fill: var(--obs-text2); letter-spacing: 0.04em; }',
		'.sm-wrap .obs-node .nsub { font-family: var(--obs-sans); font-size: 11px; fill: var(--obs-text3); }',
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
		'.sm-wrap .obs-grp .nlbl { font-family: var(--obs-sans); font-size: 12px; fill: var(--obs-text); }',
		'.sm-wrap .obs-grp .nsub { font-family: var(--obs-sans); font-size: 11px; fill: var(--obs-text3); }',

		/* ---------- Observatory Sankey Diagram ---------- */
		'.sm-wrap .obs-sk-link { fill: none; stroke-opacity: 0.22; transition: stroke-opacity 0.15s ease; }',
		'.sm-wrap .obs-sk-link:hover, .sm-wrap .obs-sk-link.hl { stroke-opacity: 0.65; }',
		'.sm-wrap .obs-sk-node { cursor: default; }',
		'.sm-wrap .obs-sk-node text { font-family: var(--obs-sans); font-size: 12px; fill: var(--obs-text2); }',
		'.sm-wrap .obs-sk-node .obs-sk-val { font-size: 12px; fill: var(--obs-text3); }',
		'.sm-wrap .obs-sk-cap { font-family: var(--obs-sans); font-size: 12px; letter-spacing: 0.04em; fill: var(--obs-text3); text-transform: none; }',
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
		'.sm-wrap .obs-drawer-head h2 { font-family: var(--obs-sans); font-size: 17px; font-weight: 700; margin: 4px 0 0; color: var(--obs-text); word-break: break-word; line-height: 1.25; }',
		'.sm-wrap .obs-drawer-body { padding: 12px 14px; overflow-y: auto; flex: 1; }',
		'.sm-wrap .obs-drawer .obs-sect, .sm-wrap .obs-drawer-body .obs-sect { margin-bottom: 14px; }',
		'.sm-wrap .obs-drawer .obs-sect > .obs-label, .sm-wrap .obs-drawer-body .obs-sect > .obs-label { display: block; margin-bottom: 9px; }',
		'.sm-wrap .obs-tl { display: flex; gap: 2px; height: 22px; }',
		'.sm-wrap .obs-tl i { flex: 1; border-radius: 2px; }',
		'.sm-wrap .obs-tl-scale { display: flex; justify-content: space-between; font-family: var(--obs-sans); font-size: 12px; color: var(--obs-text3); margin-top: 5px; }',
		'.sm-wrap .obs-tl-legend { display: flex; gap: 14px; font-family: var(--obs-sans); font-size: 11px; color: var(--obs-text3); margin-top: 8px; flex-wrap: wrap; }',
		'.sm-wrap .obs-tl-legend i { display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin-right: 5px; }',
		'.sm-wrap .obs-drawer-actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }',
		'.sm-wrap .obs-dom-row { display: flex; justify-content: space-between; gap: 10px; font-family: var(--obs-sans); font-size: 12px; padding: 5px 0; border-bottom: 1px solid var(--obs-line); color: var(--obs-text2); }',
		'.sm-wrap .obs-dom-row:last-child { border-bottom: none; }',
		'.sm-wrap .obs-dom-row b { color: var(--obs-text); font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
		'.sm-wrap .obs-dom-row .nb { color: var(--obs-red); }',

		/* ---------- Observatory Key-Value, DNS Stream & Firewall ---------- */
		'.sm-wrap .obs-kv { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 6px 0; border-bottom: 1px solid var(--obs-line); font-size: 12px; }',
		'.sm-wrap .obs-kv:last-child { border-bottom: none; }',
		'.sm-wrap .obs-kv .k { color: var(--obs-text3); font-family: var(--obs-sans); font-size: 12px; letter-spacing: 0.04em; text-transform: none; }',
		'.sm-wrap .obs-kv .v { font-family: var(--obs-sans); color: var(--obs-text); text-align: right; font-variant-numeric: tabular-nums; word-break: break-word; }',
		'.sm-wrap .obs-dns-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; margin-bottom: 10px; }',
		'.sm-wrap .obs-stream { max-height: 430px; overflow-y: auto; }',
		'.sm-wrap .obs-stream .row { display: flex; gap: 10px; align-items: baseline; padding: 4px 12px; border-bottom: 1px solid var(--obs-line); font-family: var(--obs-sans); font-size: 12px; animation: obs-vin 0.2s ease-out; }',
		'.sm-wrap .obs-stream .row time { color: var(--obs-text3); font-size: 12px; flex: none; }',
		'.sm-wrap .obs-stream .row .dom { color: var(--obs-text); flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
		'.sm-wrap .obs-stream .row .src { color: var(--obs-text3); flex: none; }',
		'.sm-wrap .obs-stream .row.blocked .dom { color: var(--obs-red); text-decoration: line-through; text-decoration-color: var(--sm-danger-border); }',
		':root[data-sm-theme="light"] .sm-wrap .obs-stream .row .dom, .sm-wrap[data-sm-theme="light"] .obs-stream .row .dom, :root[data-sm-theme="warm"] .sm-wrap .obs-stream .row .dom, .sm-wrap[data-sm-theme="warm"] .obs-stream .row .dom { color: var(--obs-text); }',
		'.sm-wrap .obs-rcode { font-family: var(--obs-sans); font-size: 11px; font-weight: 700; letter-spacing: 0.04em; padding: 2px 6px; border-radius: 3px; flex: none; text-transform: none; box-sizing: border-box; min-width: 82px; text-align: center; }',
		'.sm-wrap .obs-rcode.noerror { background: var(--sm-success-bg); color: var(--obs-mint); }',
		'.sm-wrap .obs-rcode.nxdomain { background: var(--sm-warning-bg); color: var(--obs-amber); }',
		'.sm-wrap .obs-rcode.blocked, .sm-wrap .obs-rcode.servfail { background: var(--sm-danger-bg); color: var(--obs-red); }',
		'.sm-wrap .obs-rcode.cached { background: var(--sm-info-bg); color: var(--obs-cyan); }',
		'.sm-wrap .obs-zones { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px; margin-bottom: 14px; }',
		'.sm-wrap .obs-zone { background: var(--obs-bg1); border: 1px solid var(--obs-line); border-radius: var(--obs-r); padding: 12px 14px; }',
		'.sm-wrap .obs-zone .zn { font-family: var(--obs-sans); font-size: 13px; font-weight: 700; letter-spacing: 0.03em; color: var(--obs-text); }',
		'.sm-wrap .obs-zone .zf, .sm-wrap .obs-zf { display: flex; gap: 6px; margin-top: 8px; flex-wrap: wrap; }',
		'.sm-wrap .obs-zone .zt, .sm-wrap .obs-zt { font-family: var(--obs-sans); font-size: 12px; padding: 2px 7px; border-radius: 3px; letter-spacing: 0.03em; }',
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
		'.sm-wrap .obs-settings-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr); gap: 14px; align-items: start; max-width: 1080px; }',
		'.sm-wrap .obs-settings-grid > * { min-width: 0; }',
		'.sm-wrap .obs-theme-opt {',
		'  display: flex; gap: 14px; align-items: center; text-align: left; width: 100%;',
		'  background: var(--obs-bg2); background-image: none; border: 1px solid var(--obs-line2); border-radius: var(--obs-r); box-shadow: none;',
		'  padding: 13px 14px; transition: all 0.15s ease; color: var(--obs-text); cursor: pointer;',
		'}',
		'.sm-wrap .obs-theme-opt:hover { border-color: var(--obs-cyan); }',
		'.sm-wrap .obs-theme-opt[aria-pressed="true"], .sm-wrap .obs-theme-opt.is-active { border-color: var(--obs-cyan); background: var(--sm-accent-subtle); box-shadow: 0 0 0 1px var(--obs-cyan) inset; }',
		'.sm-wrap .obs-theme-sw { display: flex; gap: 0; flex: none; }',
		'.sm-wrap .obs-theme-sw i { width: 20px; height: 32px; display: block; }',
		'.sm-wrap .obs-theme-sw i:first-child { border-radius: 5px 0 0 5px; }',
		'.sm-wrap .obs-theme-sw i:last-child { border-radius: 0 5px 5px 0; }',
		'.sm-wrap .obs-theme-tx b { display: block; font-size: 13.5px; font-weight: 600; margin-bottom: 3px; color: var(--obs-text); }',
		'.sm-wrap .obs-theme-tx span { font-size: 12px; color: var(--obs-text3); line-height: 1.5; }',
		'.sm-wrap .obs-footer {',
		'  border-top: 1px solid var(--obs-line); margin-top: 26px; padding: 14px 20px;',
		'  font-family: var(--obs-sans); font-size: 12px; color: var(--obs-text3);',
		'  display: flex; gap: 16px; flex-wrap: wrap; max-width: 1560px; margin-left: auto; margin-right: auto;',
		'}',
		'.sm-wrap .obs-footer .rt { margin-left: auto; }',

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
		'  .sm-wrap .obs-kpi .v { font-size: 19px; }',
		'  .sm-wrap .obs-main { padding: 14px 12px 22px; }',
		'  .sm-wrap .obs-bar-row .bl { flex-basis: 70px; }',
		'}',
		'html.obs-anim-off .sm-wrap *, html.obs-anim-off .sm-wrap *::before, html.obs-anim-off .sm-wrap *::after,',
		'body.obs-anim-off .sm-wrap *, body.obs-anim-off .sm-wrap *::before, body.obs-anim-off .sm-wrap *::after,',
		'.obs-anim-off .obs-edge, .obs-anim-off .obs-ring, .obs-anim-off .obs-ticker-track, .obs-anim-off .obs-radar .sweep, .obs-anim-off .obs-live-badge i {',
		'  animation: none !important; transition: none !important;',
		'}',

		/* ---------- Embedded Wrapper & Legacy .sm-* Components (Observatory-tokenized) ---------- */
		'.sm-wrap[data-sm-theme]:not(.obs-fullscreen) { background: var(--obs-bg0); padding: 12px 14px; border-radius: var(--obs-r); border: 1px solid var(--obs-line); }',
		'.sm-wrap[data-sm-theme] .cbi-tabmenu > li > a { color: var(--obs-text2); background: var(--obs-bg0); border-color: var(--obs-line2); }',
		'.sm-wrap[data-sm-theme] .cbi-tabmenu > li.cbi-tab > a { color: var(--obs-cyan); background: var(--obs-bg1); border-color: var(--obs-line2); border-bottom-color: var(--obs-bg1); font-weight: 600; }',

		/* Root Container & Typography Hierarchy */
		'.sm-wrap { font-family: var(--obs-sans); color: var(--obs-text); font-size: 14px; max-width: 100%; overflow-x: clip; }',
		'.sm-wrap *, .sm-wrap *::before, .sm-wrap *::after { box-sizing: border-box; }',
		'.sm-wrap .sm-mono { font-family: var(--obs-sans); font-variant-numeric: tabular-nums; }',
		'.sm-wrap .sm-sec-title { font-family: var(--obs-sans); font-size: 15px; font-weight: 700; letter-spacing: 0.04em; line-height: 1.3; color: var(--obs-text); margin: 0; }',
		'.sm-wrap .sm-panel-title { font-family: var(--obs-sans); font-size: 12px; font-weight: 600; letter-spacing: 0.04em; text-transform: none; color: var(--obs-text2); display: flex; align-items: center; gap: var(--sm-space-2); }',
		'.sm-wrap .sm-label, .sm-wrap .sm-kpi-title { font-family: var(--obs-sans); font-size: 11px; text-transform: none; letter-spacing: 0.04em; color: var(--obs-text3); font-weight: 600; }',
		'.sm-wrap .sm-kpi-title { margin-bottom: 6px; display: flex; justify-content: space-between; gap: var(--sm-space-2); }',
		'.sm-wrap .sm-kpi-main { font-family: var(--obs-sans); font-size: 20px; font-weight: 700; color: var(--obs-text); font-variant-numeric: tabular-nums; margin-bottom: var(--sm-space-1); display: flex; flex-wrap: wrap; gap: 10px; align-items: baseline; }',
		'.sm-wrap .sm-caption, .sm-wrap .sm-kpi-sub, .sm-wrap .sm-field-hint { font-size: 12px; color: var(--obs-text2); }',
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
		'.sm-wrap .sm-topbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: var(--sm-space-3); }',
		'.sm-wrap .sm-meta { font-size: 12px; color: var(--obs-text2); display: flex; flex-wrap: wrap; align-items: center; gap: var(--sm-space-2); }',
		'.sm-wrap .sm-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }',

		/* Legacy Badges -> Observatory Pills */
		'.sm-wrap .sm-badge { display: inline-flex; align-items: center; gap: var(--sm-space-1); padding: 2px 8px; border-radius: 999px; font-family: var(--obs-sans); font-size: 12px; font-weight: 700; letter-spacing: 0.04em; text-transform: none; border: 1px solid var(--obs-line2); background: var(--obs-bg3); color: var(--obs-text2); white-space: nowrap; line-height: 1.35; box-shadow: none; }',
		'.sm-wrap .sm-badge.ok { border-color: var(--sm-success-border); background: var(--sm-success-bg); color: var(--obs-mint); }',
		'.sm-wrap .sm-badge.info { border-color: var(--sm-info-border); background: var(--sm-info-bg); color: var(--obs-cyan); }',
		'.sm-wrap .sm-badge.warn { border-color: var(--sm-warning-border); background: var(--sm-warning-bg); color: var(--obs-amber); }',
		'.sm-wrap .sm-badge.err { border-color: var(--sm-danger-border); background: var(--sm-danger-bg); color: var(--obs-red); }',
		'.sm-wrap .sm-badge.violet { border-color: var(--sm-violet-border); background: var(--sm-violet-bg); color: var(--obs-magenta); }',
		'.sm-wrap .sm-badge.muted, .sm-wrap .sm-badge.unknown { border-color: var(--obs-line); background: var(--obs-bg3); color: var(--obs-text3); }',
		'.sm-wrap .sm-badge.icmp { border-color: var(--sm-warning-border); background: var(--sm-warning-bg); color: var(--obs-amber); }',
		'.sm-wrap .sm-badge.xs { padding: 1px 6px; font-size: 11px; }',

		/* Unified Callout System & Banners */
		'.sm-wrap .sm-callout { display: flex; flex-direction: column; gap: var(--sm-space-2); padding: var(--sm-space-3); border-radius: var(--obs-r); border: 1px solid var(--obs-line); border-left-width: 3px; background: var(--obs-bg1); color: var(--obs-text); font-size: 12px; box-shadow: none; }',
		'.sm-wrap .sm-callout.is-compact { padding: var(--sm-space-2) var(--sm-space-3); font-size: 12px; gap: var(--sm-space-1); }',
		'.sm-wrap .sm-callout-main { display: flex; align-items: flex-start; gap: var(--sm-space-2); flex-wrap: wrap; }',
		'.sm-wrap .sm-callout-tag { display: inline-flex; align-items: center; gap: 4px; padding: 2px 6px; border-radius: 3px; font-family: var(--obs-sans); font-size: 11px; font-weight: 700; letter-spacing: 0.04em; text-transform: none; white-space: nowrap; flex-shrink: 0; border: 1px solid currentColor; line-height: 1.4; }',
		'.sm-wrap .sm-callout-content { flex: 1 1 200px; min-width: 0; display: flex; flex-direction: column; gap: 3px; }',
		'.sm-wrap .sm-callout-title { font-weight: 600; font-size: 12.5px; color: var(--obs-text); }',
		'.sm-wrap .sm-callout-body { font-size: 12px; color: var(--obs-text2); line-height: 1.45; }',
		'.sm-wrap .sm-callout.is-compact .sm-callout-body { font-size: 12px; }',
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
		'.sm-wrap .sm-info-note { padding: var(--sm-space-2) var(--sm-space-3); border-radius: var(--obs-r); background: var(--sm-info-bg); border: 1px solid var(--sm-info-border); border-left: 3px solid var(--obs-cyan); font-size: 12px; color: var(--obs-text); line-height: 1.45; }',
		'.sm-wrap .sm-banner { padding: var(--sm-space-2) var(--sm-space-3); border-radius: var(--obs-r); border: 1px solid var(--obs-line); border-left: 3px solid var(--obs-line2); background: var(--obs-bg1); color: var(--obs-text); font-size: 12px; line-height: 1.45; }',
		'.sm-wrap .sm-banner.warn { border-color: var(--sm-warning-border); border-left-color: var(--obs-amber); background: var(--sm-warning-bg); }',
		'.sm-wrap .sm-banner.err { border-color: var(--sm-danger-border); border-left-color: var(--obs-red); background: var(--sm-danger-bg); }',
		'.sm-wrap .sm-banner.info { border-color: var(--sm-info-border); border-left-color: var(--obs-cyan); background: var(--sm-info-bg); }',
		'.sm-wrap .sm-banner.ok { border-color: var(--sm-success-border); border-left-color: var(--obs-mint); background: var(--sm-success-bg); }',

		/* Empty / Loading / Disabled / Error State Box */
		'.sm-wrap .sm-state-box { display: flex; flex-direction: column; align-items: flex-start; gap: var(--sm-space-2); padding: var(--sm-space-4); border: 1px dashed var(--obs-line2); border-radius: var(--obs-r); background: var(--obs-bg1); color: var(--obs-text); }',
		'.sm-wrap .sm-state-box.is-compact { padding: var(--sm-space-3); gap: var(--sm-space-1); }',
		'.sm-wrap .sm-state-tag { display: inline-flex; align-items: center; gap: 4px; padding: 2px 6px; border-radius: 3px; font-family: var(--obs-sans); font-size: 12px; font-weight: 700; letter-spacing: 0.04em; text-transform: none; border: 1px solid var(--obs-line2); background: var(--obs-bg2); color: var(--obs-text2); }',
		'.sm-wrap .sm-state-title { font-size: 13px; font-weight: 600; color: var(--obs-text); }',
		'.sm-wrap .sm-state-body { font-size: 12px; color: var(--obs-text2); line-height: 1.45; }',
		'.sm-wrap .sm-state-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sm-space-2); margin-top: var(--sm-space-1); }',
		'.sm-wrap .sm-state-box.is-loading { border-color: var(--sm-info-border); }',
		'.sm-wrap .sm-state-box.is-loading .sm-state-tag { border-color: var(--sm-info-border); background: var(--sm-info-bg); color: var(--obs-cyan); }',
		'.sm-wrap .sm-state-box.is-empty .sm-state-tag { border-color: var(--obs-line2); background: var(--obs-bg3); color: var(--obs-text3); }',
		'.sm-wrap .sm-state-box.is-disabled { border-color: var(--sm-warning-border); }',
		'.sm-wrap .sm-state-box.is-disabled .sm-state-tag { border-color: var(--sm-warning-border); background: var(--sm-warning-bg); color: var(--obs-amber); }',
		'.sm-wrap .sm-state-box.is-error { border-style: solid; border-color: var(--sm-danger-border); background: var(--sm-danger-bg); }',
		'.sm-wrap .sm-state-box.is-error .sm-state-tag { border-color: var(--sm-danger-border); background: var(--sm-danger-bg); color: var(--obs-red); }',

		/* Canvas Overlay Note */
		'.sm-wrap .sm-canvas-note { position: absolute; left: 10px; top: 10px; background: var(--obs-bg2); border: 1px solid var(--obs-line2); border-radius: 6px; padding: 6px 10px; font-family: var(--obs-sans); font-size: 12px; color: var(--obs-text); display: flex; align-items: center; gap: var(--sm-space-2); z-index: 15; box-shadow: none; }',

		/* Legacy Cards & KPI Grids -> Observatory Tokens */
		'.sm-wrap .sm-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin-bottom: 14px; }',
		'.sm-wrap .sm-kpis-5 { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 10px; margin-bottom: 14px; }',
		'@media (max-width: 1200px) { .sm-wrap .sm-kpis-5 { grid-template-columns: repeat(3, minmax(0, 1fr)); } }',
		'@media (max-width: 1050px) { .sm-wrap .sm-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); } }',
		'@media (max-width: 650px) { .sm-wrap .sm-kpis, .sm-wrap .sm-kpis-5 { grid-template-columns: 1fr; } }',
		'.sm-wrap .sm-card, .sm-wrap .sm-kpi-card { background: var(--obs-bg1); background-image: none; border: 1px solid var(--obs-line); border-radius: var(--obs-r); padding: 13px 14px 11px; position: relative; overflow: hidden; box-shadow: none; color: var(--obs-text); }',
		'.sm-wrap .sm-card-header { display: flex; align-items: center; justify-content: space-between; gap: 10px 12px; padding: 11px 14px; margin: -13px -14px 12px; border-bottom: 1px solid var(--obs-line); background: var(--obs-bg1); background-image: none; font-family: var(--obs-sans); font-size: 12px; font-weight: 600; letter-spacing: 0.04em; text-transform: none; color: var(--obs-text2); box-shadow: none; }',
		'.sm-wrap .sm-kpi-card::after { content: ""; position: absolute; inset: 0; background: radial-gradient(220px 90px at 90% -30%, var(--obs-kpi-glow, transparent), transparent 70%); pointer-events: none; }',

		/* LuCI Tabmenu */
		'.sm-wrap .cbi-tabmenu { margin-bottom: 14px; }',

		/* DNS Tab Layout & Controls */
		'.sm-wrap .sm-dns-chart-box { position: relative; width: 100%; height: 210px; padding: 6px var(--sm-space-2); }',
		'.sm-wrap .sm-dns-split { display: grid; grid-template-columns: 1.25fr 1fr; gap: var(--sm-space-3); margin-bottom: 14px; }',
		'.sm-wrap .sm-dns-analytics-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--sm-space-3); margin-bottom: 14px; }',
		'@media (max-width: 1080px) { .sm-wrap .sm-dns-split, .sm-wrap .sm-dns-analytics-3 { grid-template-columns: 1fr; } }',
		'.sm-wrap .sm-dns-chip-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; padding: 7px 14px; border-bottom: 1px solid var(--obs-line); background: var(--obs-bg2); }',
		'.sm-wrap .sm-chip { display: inline-flex; align-items: center; gap: var(--sm-space-1); padding: 4px 11px; border-radius: 999px; font-family: var(--obs-sans); font-size: 12px; font-weight: 600; letter-spacing: 0.03em; border: 1px solid var(--obs-line2); background: var(--obs-bg2); background-image: none; box-shadow: none; color: var(--obs-text2); cursor: pointer; user-select: none; white-space: nowrap; transition: border-color 0.12s ease, background-color 0.12s ease, color 0.12s ease; }',
		'.sm-wrap .sm-chip:hover { border-color: var(--obs-cyan); color: var(--obs-text); }',
		'.sm-wrap .sm-chip.active, .sm-wrap .sm-chip.is-active { background: var(--sm-accent-subtle); border-color: var(--obs-cyan); color: var(--obs-cyan); font-weight: 600; }',
		'.sm-wrap .sm-chip.ok.active, .sm-wrap .sm-chip.ok.is-active { background: var(--sm-success-bg); border-color: var(--obs-mint); color: var(--obs-mint); }',
		'.sm-wrap .sm-chip.warn.active, .sm-wrap .sm-chip.warn.is-active { background: var(--sm-warning-bg); border-color: var(--obs-amber); color: var(--obs-amber); }',
		'.sm-wrap .sm-chip.err.active, .sm-wrap .sm-chip.err.is-active { background: var(--sm-danger-bg); border-color: var(--obs-red); color: var(--obs-red); }',
		'.sm-wrap .sm-chip.muted.active, .sm-wrap .sm-chip.muted.is-active { background: var(--obs-bg3); border-color: var(--obs-line2); color: var(--obs-text); }',
		'.sm-wrap .sm-dns-table-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; max-width: 100%; max-height: 540px; overflow-y: auto; }',
		'.sm-wrap .sm-dns-table th { padding: 6px var(--sm-space-2); font-size: 12px; }',
		'.sm-wrap .sm-dns-table td { padding: var(--sm-space-1) var(--sm-space-2); height: 28px; font-size: 12px; line-height: 1.25; white-space: nowrap; vertical-align: middle; }',
		'.sm-wrap .sm-dns-row { cursor: pointer; }',
		'.sm-wrap .sm-dns-row.expanded td { background: var(--sm-accent-subtle); }',
		'.sm-wrap .sm-dns-detail-row td { padding: var(--sm-space-2) 14px; white-space: normal; background: var(--obs-bg2); border-bottom: 1px solid var(--obs-line); font-size: 12px; height: auto; }',
		'.sm-wrap .sm-dns-pager { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sm-space-2); padding: var(--sm-space-2) 14px; border-top: 1px solid var(--obs-line); font-size: 12px; background: var(--obs-bg2); }',
		'.sm-wrap .sm-dns-top-row { display: flex; align-items: center; gap: var(--sm-space-2); margin-bottom: 5px; font-size: 12px; cursor: pointer; padding: 2px var(--sm-space-1); border-radius: 4px; }',
		'.sm-wrap .sm-dns-top-row:hover { background: var(--sm-accent-subtle); }',
		'.sm-wrap .sm-dns-top-row.active { background: var(--sm-accent-subtle); font-weight: 600; }',

		/* Panels & Grids */
		'.sm-wrap .sm-panel, .sm-wrap .sm-panel.cbi-section { background: var(--obs-bg1); background-image: none; border: 1px solid var(--obs-line); border-radius: var(--obs-r); margin-bottom: 14px; padding: 0; overflow: hidden; box-shadow: none; }',
		'.sm-wrap .sm-panel-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sm-space-2); padding: 11px 14px; background: var(--obs-bg1); border-bottom: 1px solid var(--obs-line); }',
		'.sm-wrap .sm-panel-body { padding: 14px; }',
		'.sm-wrap .sm-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; margin-bottom: 14px; }',
		'.sm-wrap .sm-grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; }',
		'@media (max-width: 960px) { .sm-wrap .sm-grid-2, .sm-wrap .sm-grid-3 { grid-template-columns: 1fr; } }',

		/* Uplinks & History */
		'.sm-wrap .sm-uplink-strip { display: grid; grid-template-columns: repeat(auto-fit, minmax(225px, 1fr)); gap: var(--sm-space-2); padding: 10px var(--sm-space-3); }',
		'.sm-wrap .sm-uplink-card { border: 1px solid var(--obs-line); border-radius: var(--obs-r); padding: var(--sm-space-2) 10px; background: var(--obs-bg2); display: flex; flex-direction: column; gap: var(--sm-space-1); }',
		'.sm-wrap .sm-uplink-card.warn { border-color: var(--sm-warning-border); }',
		'.sm-wrap .sm-uplink-card.err { border-color: var(--sm-danger-border); }',
		'.sm-wrap .sm-history-chart-box { position: relative; width: 100%; height: 185px; padding: 6px var(--sm-space-2); }',
		'.sm-wrap .sm-history-summary { display: flex; flex-wrap: wrap; gap: var(--sm-space-3); align-items: center; padding: var(--sm-space-2) 14px; border-bottom: 1px solid var(--obs-line); font-size: 12px; }',

		/* Clients List */
		'.sm-wrap .sm-client-item { padding: 7px 0; border-bottom: 1px dashed var(--obs-line); }',
		'.sm-wrap .sm-client-item:last-child { border-bottom: none; }',
		'.sm-wrap .sm-client-main-row { display: grid; grid-template-columns: 165px minmax(80px, 1fr) 145px auto; align-items: center; gap: 10px; }',
		'@media (max-width: 600px) { .sm-wrap .sm-client-main-row { grid-template-columns: 1fr auto; gap: 6px; } .sm-wrap .sm-client-main-row .sm-bar-track { grid-column: 1 / -1; order: 4; } }',
		'.sm-wrap .sm-client-meta-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sm-space-1); margin-top: 5px; }',
		'.sm-wrap .sm-client-uplinks { display: flex; flex-wrap: wrap; gap: var(--sm-space-1); margin-top: 3px; }',

		/* Topology Toolbar & Segmented Controls */
		'.sm-wrap .sm-topo-head { display: flex; flex-direction: column; gap: var(--sm-space-2); padding: 10px 14px; background: var(--obs-bg1); border-bottom: 1px solid var(--obs-line); margin: 0; }',
		'.sm-wrap .sm-topo-head-top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sm-space-2); }',
		'.sm-wrap .sm-topo-head-primary { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }',
		'.sm-wrap .sm-topo-mobile-toggle { display: none !important; }',
		'.sm-wrap .sm-topo-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sm-space-2); }',
		'.sm-wrap .sm-ctrl-group { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 5px; padding: var(--sm-space-1) var(--sm-space-2); background: var(--obs-bg2); border: 1px solid var(--obs-line2); border-radius: 6px; }',
		'.sm-wrap .sm-ctrl-group-title { font-family: var(--obs-sans); font-size: 11px; font-weight: 700; text-transform: none; letter-spacing: 0.03em; color: var(--obs-text3); margin-right: 3px; user-select: none; white-space: nowrap; }',
		'.sm-wrap .sm-ctrl-sep { width: 1px; height: 16px; background: var(--obs-line2); margin: 0 2px; }',
		'.sm-wrap .sm-seg-group { display: inline-flex; flex-wrap: wrap; align-items: center; border: 1px solid var(--obs-line2); border-radius: 6px; overflow: hidden; background: var(--obs-bg2); }',
		'.sm-wrap .sm-seg-btn, .sm-wrap .btn.cbi-button.sm-seg-btn { border: none !important; border-right: 1px solid var(--obs-line2) !important; border-radius: 0 !important; margin: 0 !important; box-shadow: none !important; background: transparent !important; background-image: none !important; color: var(--obs-text2) !important; font-family: var(--obs-sans); font-size: 12px; }',
		'.sm-wrap .sm-seg-btn:hover, .sm-wrap .btn.cbi-button.sm-seg-btn:hover { background: var(--obs-bg3) !important; color: var(--obs-text) !important; }',
		'.sm-wrap .sm-seg-btn.active, .sm-wrap .sm-seg-btn.is-active, .sm-wrap .btn.cbi-button.sm-seg-btn.active, .sm-wrap .btn.cbi-button.sm-seg-btn.is-active { background: var(--sm-accent-subtle) !important; color: var(--obs-cyan) !important; font-weight: 600 !important; }',
		'.sm-wrap .sm-seg-btn:last-child, .sm-wrap .btn.cbi-button.sm-seg-btn:last-child { border-right: none !important; }',
		'.sm-wrap .sm-topo-a11y-bar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 6px 10px; background: var(--obs-bg2); border-bottom: 1px solid var(--obs-line); font-size: 12px; }',

		/* Charts Grid, Config & Legend */
		'.sm-wrap .sm-charts-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sm-space-2); margin-bottom: 10px; }',
		'.sm-wrap .sm-charts-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; margin-bottom: 14px; }',
		'.sm-wrap .sm-charts-grid.cols-1 { grid-template-columns: 1fr; }',
		'.sm-wrap .sm-charts-grid.sm-tall .sm-chart-box { height: 340px; }',
		'@media (max-width: 1020px) { .sm-wrap .sm-charts-grid { grid-template-columns: 1fr; } }',
		'.sm-wrap .sm-chart-card { background: var(--obs-bg1); border: 1px solid var(--obs-line); border-radius: var(--obs-r); overflow: hidden; display: flex; flex-direction: column; box-shadow: none; }',
		'.sm-wrap .sm-chart-card .sm-panel-head { flex-direction: column; align-items: stretch; gap: 4px; }',
		'.sm-wrap .sm-chart-head-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; }',
		'.sm-wrap .sm-chart-head-sub { width: 100%; min-height: 18px; display: flex; align-items: center; gap: 6px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }',
		'.sm-wrap .sm-chart-card.sm-expanded { position: fixed; inset: 0; width: 100vw; height: 100vh; z-index: 9999; margin: 0; border-radius: 0; background: var(--obs-bg1); }',
		'.sm-wrap .sm-chart-card.sm-expanded .sm-chart-box { flex: 1; height: 0; min-height: 280px; }',
		'.sm-wrap .sm-chart-cfg { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; padding: 7px var(--sm-space-3); background: var(--obs-bg2); border-bottom: 1px solid var(--obs-line); font-size: 12px; }',
		'.sm-wrap .sm-chart-cfg label { display: inline-flex; align-items: center; gap: var(--sm-space-1); color: var(--obs-text2); font-weight: 600; margin: 0; }',
		'.sm-wrap .sm-chart-cfg-group { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; }',
		'.sm-wrap .sm-chart-cfg-more { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; }',
		'.sm-wrap details.sm-chart-cfg-more > summary { display: inline-flex; align-items: center; cursor: pointer; font-family: var(--obs-sans); font-size: 12px; font-weight: 600; color: var(--obs-text2); padding: 2px 7px; border: 1px solid var(--obs-line2); border-radius: 6px; background: var(--obs-bg1); list-style: none; user-select: none; }',
		'.sm-wrap details.sm-chart-cfg-more > summary::-webkit-details-marker { display: none; }',
		'.sm-wrap details.sm-chart-cfg-more[open] > summary { color: var(--obs-cyan); border-color: var(--obs-cyan); background: var(--sm-accent-subtle); }',
		'.sm-wrap details.sm-chart-cfg-more .sm-chart-cfg-more-body { display: inline-flex; flex-wrap: wrap; align-items: center; gap: var(--sm-space-2); }',
		'.sm-wrap .sm-chart-box { position: relative; width: 100%; height: 225px; min-height: 225px; flex: 1 1 auto; padding: 6px var(--sm-space-2); }',
		'.sm-wrap .sm-chart-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 6px var(--sm-space-3); font-family: var(--obs-sans); font-size: 12px; color: var(--obs-text2); border-top: 1px solid var(--obs-line); background: var(--obs-bg2); margin-top: auto; }',
		'.sm-wrap .sm-chart-legend-item { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }',
		'.sm-wrap .sm-chart-legend-swatch { width: 10px; height: 3px; border-radius: 2px; display: inline-block; flex-shrink: 0; }',
		'.sm-wrap .sm-chart-hover { position: absolute; pointer-events: none; background: var(--obs-bg2); border: 1px solid var(--obs-line2); border-radius: 6px; padding: 6px 9px; font-family: var(--obs-sans); font-size: 12px; color: var(--obs-text); box-shadow: var(--obs-shadow); z-index: 16; display: none; white-space: nowrap; }',

		/* Column Picker Popover */
		'.sm-wrap .sm-panel.sm-panel-pop { overflow: visible !important; position: relative; z-index: 20; }',
		'.sm-wrap .sm-panel.sm-panel-pop > .sm-panel-head { border-radius: var(--obs-r) var(--obs-r) 0 0; overflow: visible !important; position: relative; z-index: 21; }',
		'.sm-wrap .sm-panel.sm-panel-pop > .sm-table-wrap { border-radius: 0 0 var(--obs-r) var(--obs-r); }',
		'.sm-wrap .sm-col-picker-wrap { position: relative; display: inline-flex; align-items: center; }',
		'.sm-wrap .sm-col-popover { position: absolute; right: 0; top: calc(100% + 5px); z-index: 999; min-width: 235px; max-width: 290px; max-height: 480px; overflow-y: auto; background: var(--obs-bg2); color: var(--obs-text); border: 1px solid var(--obs-line2); border-radius: var(--obs-r); box-shadow: none; padding: var(--sm-space-2) 10px; font-weight: 400; text-align: left; }',
		'.sm-wrap .sm-col-pop-head { display: flex; align-items: center; justify-content: space-between; gap: var(--sm-space-2); padding-bottom: 6px; margin-bottom: 6px; border-bottom: 1px solid var(--obs-line); font-size: 12px; font-weight: 600; }',
		'.sm-wrap .sm-col-pop-item { display: flex; align-items: center; gap: 7px; padding: 3px var(--sm-space-1); border-radius: 4px; font-size: 12px; cursor: pointer; user-select: none; margin: 0; }',
		'.sm-wrap .sm-col-pop-item:hover { background: var(--sm-accent-subtle); }',
		'.sm-wrap .sm-col-pop-item.locked { opacity: 0.72; cursor: default; }',

		/* Shared Popovers */
		'.sm-wrap .sm-popover-wrap { position: relative; display: inline-flex; align-items: center; }',
		'.sm-wrap .sm-popover { display: none; position: absolute; right: 0; top: calc(100% + 6px); z-index: 999; min-width: 310px; max-width: min(440px, 92vw); max-height: 75vh; overflow-y: auto; background: var(--obs-bg2); color: var(--obs-text); border: 1px solid var(--obs-line2); border-radius: var(--obs-r); box-shadow: none; padding: 10px 12px; font-size: 12px; text-align: left; }',
		'.sm-wrap .sm-popover.open { display: block; }',
		'.sm-wrap .sm-popover-head { display: flex; align-items: center; justify-content: space-between; gap: var(--sm-space-2); padding-bottom: 8px; margin-bottom: 8px; border-bottom: 1px solid var(--obs-line); font-size: 12.5px; font-weight: 700; color: var(--obs-text); }',
		'.sm-wrap .sm-popover-row { display: flex; align-items: center; justify-content: space-between; gap: var(--sm-space-2); padding: 5px 6px; border-radius: 6px; border: 1px solid transparent; transition: background-color 0.12s ease, border-color 0.12s ease; }',
		'.sm-wrap .sm-popover-row:hover { background: var(--obs-bg1); border-color: var(--obs-line); }',
		'.sm-wrap .sm-popover-sec-title { font-family: var(--obs-sans); font-size: 11px; font-weight: 700; text-transform: none; letter-spacing: 0.04em; color: var(--obs-text3); margin: 8px 0 4px; }',

		/* Anomaly & Alert Strip */
		'.sm-wrap .sm-anomaly-strip { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 6px 10px; margin-bottom: 10px; border: 1px solid var(--obs-line); border-radius: var(--obs-r); background: var(--obs-bg1); }',
		'.sm-wrap .sm-anomaly-pill { display: inline-flex; align-items: center; gap: 6px; padding: 3px 8px; border-radius: 6px; font-family: var(--obs-sans); font-size: 12px; font-weight: 600; border: 1px solid var(--obs-line2); background: var(--obs-bg2); color: var(--obs-text); line-height: 1.35; }',
		'.sm-wrap .sm-anomaly-pill.err { border-color: var(--sm-danger-border); background: var(--sm-danger-bg); color: var(--obs-red); }',
		'.sm-wrap .sm-anomaly-pill.warn { border-color: var(--sm-warning-border); background: var(--sm-warning-bg); color: var(--obs-amber); }',
		'.sm-wrap .sm-anomaly-pill.info { border-color: var(--sm-info-border); background: var(--sm-info-bg); color: var(--obs-cyan); }',
		'.sm-wrap .sm-anomaly-pill.ok { border-color: var(--sm-success-border); background: var(--sm-success-bg); color: var(--obs-mint); }',
		'.sm-wrap .sm-anomaly-ack { display: inline-flex; align-items: center; justify-content: center; border: none; background: transparent; color: inherit; opacity: 0.72; cursor: pointer; padding: 0 3px; font-size: 12px; line-height: 1; border-radius: 3px; }',
		'.sm-wrap .sm-anomaly-ack:hover { opacity: 1; background: var(--obs-row-hover); }',

		/* Keyboard Shortcuts Modal & Kbd Badges */
		'.sm-wrap .sm-kbd { display: inline-flex; align-items: center; justify-content: center; min-width: 20px; padding: 1px 6px; font-family: var(--obs-sans); font-size: 12px; font-weight: 600; line-height: 1.4; color: var(--obs-text); background: var(--obs-bg2); border: 1px solid var(--obs-line2); border-radius: 4px; }',
		'.sm-wrap .sm-shortcut-backdrop { position: fixed; inset: 0; background: var(--obs-backdrop); z-index: 9995; display: flex; align-items: center; justify-content: center; padding: 16px; }',
		'.sm-wrap .sm-shortcut-modal { width: min(520px, 100%); max-height: 85vh; overflow-y: auto; background: var(--obs-bg1); color: var(--obs-text); border: 1px solid var(--obs-line2); border-radius: var(--obs-r); box-shadow: none; padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }',
		'.sm-wrap .sm-shortcut-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 6px 8px; border-bottom: 1px solid var(--obs-line); font-size: 12.5px; }',
		'.sm-wrap .sm-shortcut-row:last-child { border-bottom: none; }',

		/* Dashboard Layout & Variants */
		'.sm-wrap .sm-dash-toolbar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--sm-space-2); margin-bottom: 10px; padding: 6px 10px; border-radius: var(--obs-r); background: var(--obs-bg1); border: 1px solid var(--obs-line); }',
		'.sm-wrap .sm-dash-customizer { margin-bottom: var(--sm-space-3); padding: 10px var(--sm-space-3); border-radius: var(--obs-r); background: var(--obs-bg1); border: 1px solid var(--obs-line2); box-shadow: none; }',
		'.sm-wrap .sm-cust-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 6px; margin-top: var(--sm-space-2); }',
		'.sm-wrap .sm-cust-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 5px var(--sm-space-2); border-radius: 6px; border: 1px solid var(--obs-line); background: var(--obs-bg2); cursor: grab; font-size: 12px; }',
		'.sm-wrap .sm-cust-row.is-hidden { opacity: 0.55; }',
		'.sm-wrap .sm-dash-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; align-items: start; }',
		'.sm-wrap .sm-dash-sec.span-full { grid-column: 1 / -1; }',
		'.sm-wrap .sm-dash-sec.span-half { grid-column: span 1; }',
		'.sm-wrap .sm-dash-sec .sm-panel { margin-bottom: 0; }',
		'.sm-wrap .sm-dash-sec .sm-charts-grid { margin-bottom: 0; }',
		'.sm-wrap .sm-dash-collapsed-bar { display: flex; align-items: center; justify-content: space-between; padding: 7px var(--sm-space-3); border-radius: var(--obs-r); background: var(--obs-bg1); border: 1px solid var(--obs-line); font-size: 12px; font-weight: 600; }',
		'.sm-wrap .sm-dash-modern .sm-panel, .sm-wrap .sm-dash-modern .sm-dash-toolbar, .sm-wrap .sm-dash-modern .sm-dash-collapsed-bar { border-radius: var(--obs-r); }',
		'.sm-wrap .sm-dash-modern .sm-kpi-card, .sm-wrap .sm-dash-modern .sm-card, .sm-wrap .sm-dash-modern .sm-chart-card, .sm-wrap .sm-dash-modern .sm-uplink-card { border-radius: var(--obs-r); }',
		'.sm-wrap .sm-dash-compact .sm-dash-grid { gap: var(--sm-space-2); }',
		'.sm-wrap .sm-dash-compact .sm-panel-head { padding: 5px 10px !important; }',
		'.sm-wrap .sm-dash-compact .sm-kpi-card, .sm-wrap .sm-dash-compact .sm-card { padding: 7px 10px; }',
		'.sm-wrap .sm-dash-compact .sm-table th, .sm-wrap .sm-dash-compact .sm-table td { padding: 4px 6px; font-size: 12px; }',
		'@media (max-width: 1080px) { .sm-wrap .sm-dash-grid { grid-template-columns: minmax(0, 1fr); } .sm-wrap .sm-dash-sec.span-half { grid-column: 1 / -1; } }',

		/* Topology Canvas & Inspector */
		'.sm-wrap .sm-topo-split { display: flex; position: relative; min-height: 540px; }',
		'.sm-wrap .sm-topo-split.sm-tall { min-height: 760px; }',
		'.sm-wrap .sm-canvas-box { position: relative; flex: 1; height: 540px; background: var(--obs-bg0); overflow: hidden; }',
		'.sm-wrap .sm-topo-split.sm-tall .sm-canvas-box { height: 760px; }',
		'.sm-wrap .sm-inspector { width: 310px; flex-shrink: 0; border-left: 1px solid var(--obs-line); background: var(--obs-bg1); padding: var(--sm-space-3) 14px; overflow-y: auto; max-height: 540px; font-size: 12px; }',
		'.sm-wrap .sm-topo-split.sm-tall .sm-inspector { max-height: 760px; }',
		'.sm-wrap .sm-panel.sm-expanded { position: fixed; inset: 0; width: 100vw; height: 100vh; z-index: 9999; margin: 0; border-radius: 0; display: flex; flex-direction: column; background: var(--obs-bg1); }',
		'.sm-wrap .sm-panel.sm-expanded .sm-topo-split { flex: 1; min-height: 0; height: 0; max-height: none; }',
		'.sm-wrap .sm-panel.sm-expanded .sm-canvas-box { height: 100%; }',
		'.sm-wrap .sm-panel.sm-expanded .sm-inspector { max-height: 100%; }',
		'@media (max-width: 980px) { .sm-wrap .sm-topo-split { flex-direction: column; } .sm-wrap .sm-inspector { width: 100%; border-left: none; border-top: 1px solid var(--obs-line); max-height: 320px; } }',
		'.sm-wrap .sm-insp-head { display: flex; justify-content: space-between; align-items: flex-start; gap: var(--sm-space-2); padding-bottom: var(--sm-space-2); margin-bottom: var(--sm-space-2); border-bottom: 1px solid var(--obs-line); }',
		'.sm-wrap .sm-insp-kv { display: flex; justify-content: space-between; gap: var(--sm-space-2); padding: 6px 0; border-bottom: 1px solid var(--obs-line); font-size: 12px; }',
		'.sm-wrap .sm-insp-k { color: var(--obs-text3); font-family: var(--obs-sans); font-size: 12px; text-transform: none; letter-spacing: 0.04em; flex-shrink: 0; }',
		'.sm-wrap .sm-insp-v { font-family: var(--obs-sans); font-weight: 500; text-align: right; word-break: break-all; color: var(--obs-text); font-variant-numeric: tabular-nums; }',
		'.sm-wrap .sm-canvas { width: 100%; height: 100%; display: block; touch-action: none; }',
		'.sm-wrap .sm-tooltip { position: absolute; pointer-events: none; background: var(--obs-bg2); border: 1px solid var(--obs-line2); border-radius: 6px; padding: var(--sm-space-2) 10px; font-family: var(--obs-sans); font-size: 12px; color: var(--obs-text); box-shadow: none; z-index: 20; max-width: 300px; display: none; }',
		'.sm-wrap .sm-legend { position: absolute; left: 10px; bottom: 10px; background: var(--obs-bg2); border: 1px solid var(--obs-line2); border-radius: 6px; padding: var(--sm-space-1) 9px; font-family: var(--obs-sans); font-size: 12px; color: var(--obs-text); display: flex; flex-wrap: wrap; align-items: center; gap: 10px; pointer-events: none; z-index: 10; }',
		'.sm-wrap .sm-legend-item { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }',
		'.sm-wrap .sm-legend-svg { flex-shrink: 0; display: inline-block; vertical-align: middle; }',
		'.sm-wrap .sm-sankey-note { position: absolute; left: 10px; bottom: 10px; background: var(--obs-bg2); border: 1px solid var(--obs-line2); border-radius: 6px; padding: var(--sm-space-1) 9px; font-family: var(--obs-sans); font-size: 12px; color: var(--obs-text); display: flex; flex-wrap: wrap; align-items: center; gap: var(--sm-space-2); z-index: 12; box-shadow: none; }',
		'.sm-wrap .sm-sankey-actionbar { position: absolute; right: 10px; top: 10px; max-width: calc(100% - 20px); background: var(--obs-bg2); border: 1px solid var(--obs-line2); border-radius: var(--obs-r); padding: 6px 10px; font-family: var(--obs-sans); font-size: 12px; color: var(--obs-text); display: none; flex-wrap: wrap; align-items: center; gap: 6px; z-index: 18; box-shadow: none; }',
		'.sm-wrap .sm-dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; margin-right: var(--sm-space-1); }',

		/* Legacy Tables -> Observatory Tables */
		'.sm-wrap .sm-table-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; max-width: 100%; max-height: 540px; overflow-y: auto; }',
		'.sm-wrap .sm-table-wrap.compact { max-height: 310px; }',
		'.sm-wrap .sm-table { width: 100%; border-collapse: collapse; font-family: var(--obs-sans); font-size: 12px; text-align: left; background: transparent; border: none; box-shadow: none; }',
		'.sm-wrap .sm-table th { position: sticky; top: 0; background: var(--obs-bg1); color: var(--obs-text3); font-size: 12px; font-weight: 700; text-transform: none; letter-spacing: 0.04em; padding: 8px 12px; border-bottom: 1px solid var(--obs-line2); white-space: nowrap; z-index: 2; }',
		'.sm-wrap .sm-table th.sortable { cursor: pointer; user-select: none; }',
		'.sm-wrap .sm-table th.sortable:hover { color: var(--obs-cyan); }',
		'.sm-wrap .sm-table td { padding: 7px 12px; border-bottom: 1px solid var(--obs-line); color: var(--obs-text2); vertical-align: middle; font-variant-numeric: tabular-nums; background: transparent; }',
		'.sm-wrap .sm-table tr:last-child td { border-bottom: none; }',
		'.sm-wrap .sm-table.compact th { padding: 6px 10px; font-size: 12px; }',
		'.sm-wrap .sm-table.compact td { padding: 5px 10px; font-size: 12px; line-height: 1.25; white-space: nowrap; }',
		'.sm-wrap .sm-table tbody tr { transition: background 0.12s ease; }',
		'.sm-wrap .sm-table tr:hover td { background: var(--obs-row-hover); }',

		/* Filterbars, Inputs, Selects & Buttons -> Observatory Tokens */
		'.sm-wrap .sm-filterbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sm-space-2); padding: 10px 14px; border-bottom: 1px solid var(--obs-line); background: var(--obs-bg2); }',
		'.sm-wrap .sm-input, .sm-wrap .sm-select, .sm-wrap input.sm-input, .sm-wrap select.sm-select { padding: 6px 10px; margin: 0; font-family: var(--obs-sans); font-size: 12px; border: 1px solid var(--obs-line2); border-radius: 6px; background: var(--obs-bg2); background-image: none; box-shadow: none; color: var(--obs-text); max-width: 100%; height: auto; line-height: 1.4; transition: border-color 0.15s ease; }',
		'.sm-wrap .sm-input::placeholder { color: var(--obs-text3); }',
		'.sm-wrap .sm-input:focus, .sm-wrap .sm-select:focus { outline: none; border-color: var(--obs-cyan); box-shadow: none; }',
		'.sm-wrap .sm-btn, .sm-wrap .btn.cbi-button.sm-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 6px 12px; margin: 0; font-family: var(--obs-sans); font-size: 12px; font-weight: 600; letter-spacing: 0.03em; text-transform: none; line-height: 1.35; border: 1px solid var(--obs-line2); border-radius: 6px; background: transparent; background-image: none; box-shadow: none; color: var(--obs-text2); cursor: pointer; transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease; }',
		'.sm-wrap .sm-btn.secondary, .sm-wrap .btn.cbi-button.sm-btn.secondary { background: transparent; border-color: var(--obs-line2); color: var(--obs-text2); }',
		'.sm-wrap .sm-btn:hover, .sm-wrap .sm-btn.secondary:hover, .sm-wrap .btn.cbi-button.sm-btn:hover { border-color: var(--obs-cyan); color: var(--obs-cyan); background: transparent; }',
		'.sm-wrap .sm-btn.primary, .sm-wrap .sm-btn.cbi-button-apply, .sm-wrap .sm-btn.cbi-button-save, .sm-wrap .btn.cbi-button.sm-btn.primary, .sm-wrap .btn.cbi-button.cbi-button-apply.sm-btn, .sm-wrap .btn.cbi-button.cbi-button-save.sm-btn { background: var(--sm-accent-subtle); border-color: var(--obs-cyan); color: var(--obs-cyan); font-weight: 600; }',
		'.sm-wrap .sm-btn.primary:hover, .sm-wrap .sm-btn.cbi-button-apply:hover, .sm-wrap .sm-btn.cbi-button-save:hover, .sm-wrap .btn.cbi-button.sm-btn.primary:hover { background: var(--obs-accent-hover-bg); border-color: var(--obs-cyan); color: var(--obs-cyan); }',
		'.sm-wrap .sm-btn.quiet, .sm-wrap .btn.cbi-button.sm-btn.quiet { background: transparent; border-color: transparent; color: var(--obs-text2); }',
		'.sm-wrap .sm-btn.quiet:hover, .sm-wrap .btn.cbi-button.sm-btn.quiet:hover { background: var(--obs-bg2); border-color: var(--obs-line); color: var(--obs-text); }',
		'.sm-wrap .sm-btn.danger, .sm-wrap .btn.cbi-button.sm-btn.danger { border-color: var(--obs-red); color: var(--obs-red); background: var(--sm-danger-bg); }',
		'.sm-wrap .sm-btn.danger:hover, .sm-wrap .btn.cbi-button.sm-btn.danger:hover { background: var(--obs-danger-hover-bg); color: var(--obs-red); border-color: var(--obs-red); }',
		'.sm-wrap .sm-btn.is-active, .sm-wrap .sm-btn.active, .sm-wrap .btn.cbi-button.sm-btn.is-active, .sm-wrap .btn.cbi-button.sm-btn.active { background: var(--sm-accent-subtle); border-color: var(--obs-cyan); color: var(--obs-cyan); font-weight: 600; }',
		'.sm-wrap .sm-btn.sm, .sm-wrap .btn.cbi-button.sm-btn.sm { padding: 4px 10px; font-size: 12px; }',
		'.sm-wrap .sm-btn.xs, .sm-wrap .btn.cbi-button.sm-btn.xs { padding: 2px 7px; font-size: 11px; }',
		'.sm-wrap .sm-btn:disabled, .sm-wrap .sm-btn[disabled] { opacity: 0.55; cursor: not-allowed; }',

		/* Accessible Focus Ring */
		'.sm-wrap .sm-btn:focus-visible, .sm-wrap .sm-input:focus-visible, .sm-wrap .sm-select:focus-visible, .sm-wrap .sm-chip:focus-visible, .sm-wrap .sm-seg-btn:focus-visible, .sm-wrap .sm-day-btn:focus-visible, .sm-wrap .sm-type-btn:focus-visible, .sm-wrap .sm-pill-rm:focus-visible, .sm-wrap .sm-proxy-node-pill:focus-visible, .sm-wrap .obs-px-node-pill:focus-visible, .sm-wrap .obs-px-menu-item:focus-visible, .sm-wrap .obs-theme-pop-item:focus-visible, .sm-wrap details.sm-chart-cfg-more > summary:focus-visible { outline: 2px solid var(--obs-cyan); outline-offset: 2px; }',
		'.sm-wrap tr.sm-dns-row:focus-visible, .sm-wrap tr.sm-conn-row:focus-visible, .sm-wrap tr.sm-proxy-row:focus-visible, .sm-wrap .sm-clickable:focus-visible, .sm-wrap canvas.sm-canvas:focus-visible, .sm-wrap .sm-drawer .sm-btn:focus-visible { outline: 2px solid var(--obs-cyan); outline-offset: 2px; }',

		/* Progress Bars & Links */
		'.sm-wrap .sm-bar-row { display: flex; align-items: center; gap: var(--sm-space-2); margin-bottom: 7px; font-family: var(--obs-sans); font-size: 12px; }',
		'.sm-wrap .sm-bar-track { flex: 1; height: 7px; background: var(--obs-bg2); border-radius: 3px; overflow: hidden; }',
		'.sm-wrap .sm-bar-fill { height: 100%; background: var(--obs-cyan); border-radius: 3px; }',
		'.sm-wrap .sm-bar-fill.tx { background: var(--obs-mint); }',
		'.sm-wrap .sm-clickable { cursor: pointer; color: var(--obs-cyan); }',
		'.sm-wrap .sm-clickable:hover { text-decoration: underline; }',

		/* Forms, Limits & Settings */
		'.sm-wrap .sm-form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; padding: 14px; }',
		'.sm-wrap .sm-field label { display: block; font-family: var(--obs-sans); font-size: 11px; font-weight: 600; letter-spacing: 0.04em; text-transform: none; color: var(--obs-text3); margin-bottom: var(--sm-space-1); }',
		'.sm-wrap .sm-days { display: flex; flex-wrap: wrap; gap: var(--sm-space-1); }',
		'.sm-wrap .sm-day-btn { padding: 3px var(--sm-space-2); font-family: var(--obs-sans); font-size: 12px; border: 1px solid var(--obs-line2); border-radius: 6px; background: var(--obs-bg2); background-image: none; box-shadow: none; color: var(--obs-text2); cursor: pointer; }',
		'.sm-wrap .sm-day-btn.active, .sm-wrap .sm-day-btn.is-active { background: var(--sm-accent-subtle); border-color: var(--obs-cyan); color: var(--obs-cyan); font-weight: 600; }',
		'.sm-wrap .sm-type-bar { display: flex; flex-wrap: wrap; gap: 6px; padding: 10px 14px; border-bottom: 1px solid var(--obs-line); background: var(--obs-bg2); }',
		'.sm-wrap .sm-type-btn { display: inline-flex; align-items: center; gap: 5px; padding: 5px 10px; font-family: var(--obs-sans); font-size: 12px; font-weight: 600; border: 1px solid var(--obs-line2); border-radius: 6px; background: var(--obs-bg1); background-image: none; box-shadow: none; color: var(--obs-text2); cursor: pointer; }',
		'.sm-wrap .sm-type-btn:hover { border-color: var(--obs-cyan); color: var(--obs-text); }',
		'.sm-wrap .sm-type-btn.active, .sm-wrap .sm-type-btn.is-active { background: var(--sm-accent-subtle); border-color: var(--obs-cyan); color: var(--obs-cyan); font-weight: 600; }',
		'.sm-wrap .sm-preset-row { display: flex; flex-wrap: wrap; gap: 5px; margin-bottom: var(--sm-space-2); }',
		'.sm-wrap .sm-setting-row { display: flex; justify-content: space-between; align-items: center; gap: var(--sm-space-3); padding: var(--sm-space-3) 14px; border-bottom: 1px solid var(--obs-line); }',
		'.sm-wrap .sm-setting-row:last-child { border-bottom: none; }',
		'.sm-wrap .cbi-section { background: var(--obs-bg1); background-image: none; border: 1px solid var(--obs-line); border-radius: var(--obs-r); margin-bottom: 14px; padding: 0; overflow: hidden; box-shadow: none; }',
		'.sm-wrap .cbi-section > h3 { margin: 0; padding: 11px 14px; font-family: var(--obs-sans); font-size: 12px; font-weight: 600; letter-spacing: 0.04em; text-transform: none; background: var(--obs-bg1); border-bottom: 1px solid var(--obs-line); color: var(--obs-text2); display: flex; align-items: center; justify-content: space-between; gap: var(--sm-space-2); flex-wrap: wrap; }',
		'.sm-wrap .cbi-value { display: flex; flex-wrap: wrap; align-items: flex-start; gap: var(--sm-space-3); padding: 10px 14px; border-bottom: 1px solid var(--obs-line); }',
		'.sm-wrap .cbi-value:last-child { border-bottom: none; }',
		'.sm-wrap .cbi-value-title { width: 32%; min-width: 210px; font-weight: 600; font-size: 12.5px; color: var(--obs-text); padding-top: var(--sm-space-1); }',
		'.sm-wrap .cbi-value-field { flex: 1; min-width: 220px; }',
		'.sm-wrap .cbi-value-description { font-size: 12px; color: var(--obs-text3); margin-top: var(--sm-space-1); }',

		/* Legacy Context Bar & Pills */
		'.sm-wrap .sm-ctx-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 12px; margin-bottom: 14px; border: 1px solid var(--obs-line); border-radius: var(--obs-r); background: var(--obs-bg1); }',
		'.sm-wrap .sm-ctx-search { flex: 1 1 230px; min-width: 190px; }',
		'.sm-wrap .sm-ctx-pills { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }',
		'.sm-wrap .sm-pill-rm { display: inline-flex; align-items: center; gap: 5px; padding: 3px 9px; border-radius: 999px; font-family: var(--obs-sans); font-size: 12px; font-weight: 600; border: 1px solid var(--obs-cyan); background: var(--sm-accent-subtle); color: var(--obs-cyan); cursor: pointer; user-select: none; white-space: nowrap; }',
		'.sm-wrap .sm-pill-rm:hover { background: var(--sm-danger-bg); border-color: var(--obs-red); color: var(--obs-red); }',

		/* Legacy Slide-Over Drawer -> Observatory Drawer Tokens */
		'.sm-wrap .sm-drawer-backdrop { position: fixed; inset: 0; background: var(--obs-backdrop); backdrop-filter: blur(3px); z-index: 9990; display: flex; justify-content: flex-end; }',
		'.sm-wrap .sm-drawer { width: min(var(--sm-drawer-w, 430px), 100vw); max-width: 100vw; position: relative; height: 100%; background: var(--obs-bg1); border-left: 1px solid var(--obs-line2); box-shadow: none; display: flex; flex-direction: column; overflow: hidden; color: var(--obs-text); }',
		'.sm-wrap .sm-drawer-resizer { position: absolute; left: 0; top: 0; bottom: 0; width: 8px; cursor: ew-resize; z-index: 5; background: transparent; transition: background-color 0.12s ease; }',
		'.sm-wrap .sm-drawer-resizer:hover, .sm-wrap .sm-drawer-resizer.is-resizing, .sm-wrap .sm-drawer-resizer:focus-visible { background: var(--sm-accent-subtle); border-left: 2px solid var(--obs-cyan); outline: none; }',
		'.sm-wrap .sm-drawer-size-btns { display: inline-flex; align-items: center; gap: 3px; margin-right: 4px; }',
		'.sm-wrap .sm-drawer-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 18px; background: var(--obs-bg1); border-bottom: 1px solid var(--obs-line); }',
		'.sm-wrap .sm-drawer-body { flex: 1; overflow-y: auto; padding: 14px 18px; display: flex; flex-direction: column; gap: 14px; }',
		'.sm-wrap .sm-drawer-sec { border: none; border-radius: 0; padding: 0; background: transparent; margin-bottom: 10px; }',
		'.sm-wrap .sm-drawer-sec-title { font-family: var(--obs-sans); font-size: 11px; font-weight: 600; text-transform: none; letter-spacing: 0.04em; color: var(--obs-text3); margin-bottom: 9px; display: flex; align-items: center; justify-content: space-between; gap: 6px; }',
		'@media (max-width: 680px) { .sm-wrap .sm-drawer { width: 100vw; max-width: 100vw; border-left: none; } }',

		/* Inline 2-step Confirmation */
		'.sm-wrap .sm-confirm-wrap, .sm-wrap .obs-confirm-wrap { display: inline-flex; align-items: center; gap: var(--sm-space-1); flex-wrap: wrap; }',
		'.sm-wrap .sm-confirm-prompt { font-family: var(--obs-sans); font-size: 12px; font-weight: 600; color: var(--obs-red); white-space: nowrap; }',
		'.sm-wrap .sm-confirm-warn { font-family: var(--obs-sans); font-size: 11px; font-weight: 700; color: var(--obs-amber); background: var(--sm-warning-bg); border: 1px solid var(--sm-warning-border); border-radius: 4px; padding: 1px 5px; }',

		/* Attribution & Kernel Badges */
		'.sm-wrap .sm-attr-badge, .sm-wrap .sm-kern-badge { display: inline-flex; align-items: center; padding: 1px 6px; border-radius: 3px; font-size: 12px; font-weight: 700; letter-spacing: 0.03em; border: 1px solid; white-space: nowrap; font-family: var(--obs-sans); }',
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
		'.sm-wrap .sm-conn-detail-row td { padding: 10px 14px; white-space: normal; background: var(--obs-bg2); border-bottom: 1px solid var(--obs-line); font-size: 12px; }',
		'.sm-wrap .sm-table-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sm-space-2); padding: var(--sm-space-2) 14px; border-top: 1px solid var(--obs-line); font-size: 12px; background: var(--obs-bg2); }',

		/* Proxy / Clash API Tab */
		'.sm-wrap .sm-badge-rule { display: inline-flex; align-items: center; gap: 3px; padding: 1px 6px; border-radius: 3px; font-size: 11px; font-weight: 600; border: 1px solid var(--sm-info-border); background: var(--sm-info-bg); color: var(--obs-cyan); font-family: var(--obs-sans); white-space: nowrap; max-width: 240px; overflow: hidden; text-overflow: ellipsis; }',
		'.sm-wrap .sm-proxy-topbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }',
		'.sm-wrap .sm-proxy-groups-list { display: flex; flex-direction: column; gap: 10px; padding: var(--sm-space-3) 14px; }',
		'.sm-wrap .sm-proxy-group-box { border: 1px solid var(--obs-line); border-radius: var(--obs-r); padding: 10px var(--sm-space-3); background: var(--obs-bg2); }',
		'.sm-wrap .sm-proxy-group-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sm-space-2); margin-bottom: var(--sm-space-2); }',
		'.sm-wrap .sm-proxy-nodes { display: flex; flex-wrap: wrap; gap: 6px; }',
		'.sm-wrap .sm-proxy-nodes.scrollable { max-height: 220px; overflow-y: auto; padding-right: var(--sm-space-1); }',
		'.sm-wrap .sm-proxy-node-pill { display: inline-flex; align-items: center; gap: 5px; padding: var(--sm-space-1) var(--sm-space-2); border-radius: 6px; font-family: var(--obs-sans); font-size: 12px; border: 1px solid var(--obs-line2); background: var(--obs-bg1); color: var(--obs-text); cursor: pointer; user-select: none; transition: border-color 0.12s ease, background 0.12s ease; }',
		'.sm-wrap .sm-proxy-node-pill:hover { border-color: var(--obs-cyan); }',
		'.sm-wrap .sm-proxy-node-pill.active, .sm-wrap .sm-proxy-node-pill.is-active { border-color: var(--obs-magenta); background: var(--sm-violet-bg); color: var(--obs-magenta); font-weight: 600; }',
		'.sm-wrap .sm-proxy-node-pill.readonly { cursor: default; }',
		'.sm-wrap .sm-proxy-node-test { display: inline-flex; align-items: center; justify-content: center; border: none; background: transparent; cursor: pointer; padding: 0 2px; font-size: 12px; opacity: 0.72; color: inherit; }',
		'.sm-wrap .sm-proxy-node-test:hover { opacity: 1; }',
		'.sm-wrap .sm-proxy-analytics-item { display: flex; flex-direction: column; gap: var(--sm-space-1); padding: 6px var(--sm-space-2); border: 1px solid transparent; border-radius: 6px; cursor: pointer; transition: background 0.12s ease, border-color 0.12s ease; }',
		'.sm-wrap .sm-proxy-analytics-item:hover { background: var(--sm-accent-subtle); }',
		'.sm-wrap .sm-proxy-analytics-item.active, .sm-wrap .sm-proxy-analytics-item.is-active { background: var(--sm-accent-subtle); border-color: var(--sm-info-border); }',
		'.sm-wrap .sm-proxy-table-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; max-width: 100%; max-height: 520px; overflow-y: auto; }',
		'.sm-wrap .sm-proxy-subtabs { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 14px; }',
		'.sm-wrap .sm-proxy-chart-box { position: relative; width: 100%; height: 195px; padding: 6px var(--sm-space-2); }',
		'.sm-wrap .sm-proxy-row { cursor: pointer; }',
		'.sm-wrap .sm-proxy-row.expanded td { background: var(--sm-accent-subtle); }',
		'.sm-wrap .sm-proxy-detail-row td { padding: 10px 14px; white-space: normal; background: var(--obs-bg2); border-bottom: 1px solid var(--obs-line); font-size: 12px; }',
		'.sm-wrap .sm-proxy-test-box { margin-top: 10px; padding: 10px 12px; border: 1px solid var(--obs-line2); border-radius: var(--obs-r); background: var(--obs-bg2); display: flex; flex-direction: column; gap: 8px; font-size: 12px; }',
		'.sm-wrap .sm-provider-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: var(--sm-space-3); padding: 12px 14px; }',
		'.sm-wrap .sm-provider-card { border: 1px solid var(--obs-line2); border-radius: var(--obs-r); background: var(--obs-bg2); padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }',
		'.sm-wrap .sm-proxy-log-box { max-height: 480px; overflow: auto; padding: 8px 10px; background: var(--obs-bg0); font-family: var(--obs-sans); font-size: 12px; line-height: 1.45; border-top: 1px solid var(--obs-line); display: flex; flex-direction: column; gap: 2px; }',
		'.sm-wrap .sm-proxy-log-line { display: flex; align-items: flex-start; gap: 8px; padding: 3px 6px; border-radius: 4px; border-bottom: 1px dashed var(--obs-line); word-break: break-word; }',
		'.sm-wrap .sm-proxy-log-line:last-child { border-bottom: none; }',
		'.sm-wrap .lvl-error { color: var(--obs-red); }',
		'.sm-wrap .lvl-warn { color: var(--obs-amber); }',
		'.sm-wrap .lvl-info { color: var(--obs-text); }',
		'.sm-wrap .sm-proxy-log-line.lvl-error { background: var(--sm-danger-bg); border-color: var(--sm-danger-border); }',
		'.sm-wrap .sm-proxy-log-line.lvl-warn { background: var(--sm-warning-bg); border-color: var(--sm-warning-border); }',
		'.sm-wrap .sm-proxy-log-line.lvl-info { background: transparent; }',

		/* Unified Proxy Design System (.obs-px-*) */
		'.sm-wrap .obs-px-topbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 14px; padding: 10px 14px; background: var(--obs-bg1); border: 1px solid var(--obs-line); border-radius: var(--obs-r); margin-bottom: 10px; }',
		'.sm-wrap .obs-px-topbar-main { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; min-width: 0; flex: 1 1 auto; }',
		'.sm-wrap .obs-px-topbar-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; font-size: 12px; color: var(--obs-text2); }',
		'.sm-wrap .obs-px-topbar-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; flex: 0 0 auto; }',
		'.sm-wrap .obs-px-divider { width: 1px; height: 18px; background: var(--obs-line2); margin: 0 2px; flex: none; }',
		'.sm-wrap .obs-px-menu-wrap { position: relative; display: inline-flex; align-items: center; }',
		'.sm-wrap .obs-px-menu-pop { position: absolute; right: 0; top: calc(100% + 6px); z-index: 240; min-width: 210px; max-width: min(300px, 92vw); padding: 6px; background: var(--obs-bg1); border: 1px solid var(--obs-line2); border-radius: var(--obs-r); box-shadow: var(--obs-shadow-lg); display: flex; flex-direction: column; gap: 2px; }',
		'.sm-wrap .obs-px-menu-pop[hidden] { display: none !important; }',
		'.sm-wrap .obs-px-menu-item { appearance: none; display: flex; align-items: center; gap: 8px; width: 100%; text-align: left; padding: 7px 10px; min-height: 32px; border-radius: 6px; border: 1px solid transparent; background: transparent; color: var(--obs-text2); font-family: var(--obs-sans); font-size: 12px; font-weight: 500; cursor: pointer; transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease; }',
		'.sm-wrap .obs-px-menu-item:hover { background: var(--obs-row-hover); color: var(--obs-text); border-color: var(--obs-line); }',
		'.sm-wrap .obs-px-menu-item.danger { color: var(--obs-red); }',
		'.sm-wrap .obs-px-menu-item.danger:hover { background: var(--sm-danger-bg); border-color: var(--sm-danger-border); color: var(--obs-red); }',
		'.sm-wrap .obs-px-menu-item:disabled { opacity: 0.5; cursor: not-allowed; }',
		'.sm-wrap .obs-px-subtabs { display: flex; align-items: center; gap: 2px; padding: 0 8px; margin-bottom: 12px; background: var(--obs-bg1); border: 1px solid var(--obs-line); border-radius: var(--obs-r); overflow-x: auto; }',
		'.sm-wrap .obs-px-subtabs .obs-tab { padding: 8px 13px 7px; }',
		'.sm-wrap .obs-px-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-bottom: 12px; align-items: start; }',
		'.sm-wrap .obs-px-grid-2 > * { min-width: 0; }',
		'.sm-wrap .obs-px-cards-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 10px; padding: 12px; }',
		'.sm-wrap .obs-px-card { background: var(--obs-bg2); border: 1px solid var(--obs-line); border-radius: var(--obs-r); padding: 12px 13px; display: flex; flex-direction: column; gap: 9px; box-shadow: inset 0 1px 0 var(--obs-row-hover); transition: border-color 150ms ease, background-color 150ms ease, opacity 150ms ease; }',
		'.sm-wrap .obs-px-card:hover { border-color: var(--sm-info-border); background: color-mix(in srgb, var(--obs-bg2) 94%, var(--obs-cyan)); }',
		'.sm-wrap .obs-px-card.is-active, .sm-wrap .obs-px-card[aria-selected="true"] { border-color: var(--obs-accent); background: var(--sm-accent-subtle); }',
		'.sm-wrap .obs-px-card.is-disabled { opacity: 0.62; border-style: dashed; }',
		'.sm-wrap .obs-px-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px 12px; }',
		'.sm-wrap .obs-px-card-title { min-width: 0; overflow-wrap: anywhere; }',
		'.sm-wrap .obs-px-card-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12px; color: var(--obs-text2); }',
		'.sm-wrap .obs-px-card-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding-top: 9px; border-top: 1px solid var(--obs-line); margin-top: auto; }',
		'.sm-wrap .obs-px-card-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 6px; margin-left: auto; }',
		'.sm-wrap .obs-px-editor { padding: 14px 16px; border-top: 1px solid var(--obs-line); background: var(--obs-bg2); display: flex; flex-direction: column; gap: 13px; }',
		'.sm-wrap .obs-px-editor-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }',
		'.sm-wrap .obs-px-form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 14px; }',
		'.sm-wrap .obs-px-form-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; }',
		'.sm-wrap .obs-px-form-row > input, .sm-wrap .obs-px-form-row > select { flex: 1 1 180px; min-width: 0; }',
		'.sm-wrap .obs-px-field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }',
		'.sm-wrap .obs-px-field > input:not([type="checkbox"]):not([type="radio"]):not([type="file"]), .sm-wrap .obs-px-field > select, .sm-wrap .obs-px-field > textarea,',
		'.sm-wrap .obs-px-field .obs-px-input, .sm-wrap .obs-px-field .obs-px-select, .sm-wrap .obs-px-field .obs-px-textarea,',
		'.sm-wrap .obs-px-input-with-icon > input, .sm-wrap .obs-px-input-with-icon > textarea,',
		'.sm-wrap .obs-px-validated-field > input, .sm-wrap .obs-px-validated-field > select, .sm-wrap .obs-px-validated-field > textarea { width: 100%; max-width: 100%; box-sizing: border-box; }',
		'.sm-wrap .obs-px-toolbar input:not([type="checkbox"]):not([type="radio"]):not([type="file"]), .sm-wrap .obs-px-toolbar select { width: auto; min-width: 150px; max-width: 100%; }',
		'.sm-wrap .obs-px-field-span { grid-column: 1 / -1; }',
		'.sm-wrap .obs-px-field-label { display: flex; align-items: center; gap: 6px; font-family: var(--obs-sans); font-size: 11px; font-weight: 650; letter-spacing: 0.035em; color: var(--obs-text2); }',
		'.sm-wrap .obs-px-field-hint { font-size: 11.5px; color: var(--obs-text3); line-height: 1.45; }',
		'.sm-wrap .obs-px-field-error { display: block; font-family: var(--obs-sans); font-size: 11.5px; font-weight: 600; color: var(--obs-red); line-height: 1.45; }',
		'.sm-wrap .obs-px-field-warning { display: block; font-family: var(--obs-sans); font-size: 11.5px; color: var(--obs-amber); line-height: 1.45; }',
		'.sm-wrap .obs-px-field-error[hidden], .sm-wrap .obs-px-field-warning[hidden] { display: none; }',
		'.sm-wrap .obs-px-editor-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; padding-top: 11px; border-top: 1px solid var(--obs-line); }',
		'.sm-wrap .obs-px-import-bar { border-color: var(--obs-line2); }',
		'.sm-wrap .obs-px-import-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 14px; }',
		'.sm-wrap .obs-px-input-with-icon { position: relative; min-width: 0; }',
		'.sm-wrap .obs-px-input-with-icon > .obs-icon { position: absolute; left: 11px; top: 11px; z-index: 1; color: var(--obs-text3); pointer-events: none; }',
		'.sm-wrap .obs-px-input-with-icon > textarea { padding-left: 35px; }',
		'.sm-wrap .obs-px-code-block { margin: 0; padding: 10px 11px; background: var(--obs-bg0); border: 1px solid var(--obs-line); border-radius: var(--obs-r-sm); font-size: 11px; line-height: 1.5; max-height: 180px; overflow: auto; }',
		'.sm-wrap .obs-px-subscription-url { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
		'.sm-wrap .obs-px-engine-ctrl { align-items: flex-start; flex-wrap: wrap; }',
		'.sm-wrap .obs-px-engine-ctrl .obs-pill { white-space: normal; overflow-wrap: anywhere; line-height: 1.45; }',
		'.sm-wrap .obs-px-validated-field { width: 100%; }',
		'.sm-wrap .obs-px-upload-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px 14px; align-items: end; }',
		'.sm-wrap .obs-px-dropzone { position: relative; display: flex; align-items: center; gap: 8px; width: 100%; height: 36px; min-height: 36px; padding: 0 10px 0 6px; border: 1px dashed var(--obs-line2); border-radius: var(--obs-r-sm); background: var(--obs-bg0); background: color-mix(in srgb, var(--obs-bg0) 88%, var(--obs-bg1)); box-shadow: inset 0 1px 2px var(--obs-backdrop); cursor: pointer; overflow: hidden; transition: border-color 150ms ease, background-color 150ms ease, box-shadow 150ms ease; }',
		'.sm-wrap .obs-px-dropzone:hover { border-color: var(--sm-border-strong); }',
		'.sm-wrap .obs-px-dropzone.is-dragover, .sm-wrap .obs-px-dropzone:focus-within { border-color: var(--obs-accent); border-style: solid; background: var(--sm-accent-subtle); box-shadow: 0 0 0 3px var(--obs-accent-hover-bg); }',
		'.sm-wrap .obs-px-dropzone.has-file { border-style: solid; border-color: var(--obs-cyan); }',
		'.sm-wrap .obs-px-dropzone .obs-px-file-input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; margin: 0; padding: 0; cursor: pointer; z-index: 2; }',
		'.sm-wrap .obs-px-dropzone-btn { flex: 0 0 auto; display: inline-flex; align-items: center; height: 24px; padding: 0 9px; border-radius: calc(var(--obs-r-sm) - 2px); background: var(--obs-bg2); border: 1px solid var(--obs-line2); color: var(--obs-text); font-family: var(--obs-sans); font-size: 11.5px; font-weight: 600; white-space: nowrap; pointer-events: none; }',
		'.sm-wrap .obs-px-dropzone-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--obs-sans); font-size: 12px; color: var(--obs-text3); pointer-events: none; }',
		'.sm-wrap .obs-px-dropzone.has-file .obs-px-dropzone-name { color: var(--obs-text); font-family: var(--obs-mono); font-size: 11.5px; }',
		'.sm-wrap .obs-px-tag-list { border: 1px solid var(--obs-line); border-radius: var(--obs-r-sm); overflow: auto; background: var(--obs-bg0); }',
		'.sm-wrap .obs-px-tag-list .obs-tbl th { background: var(--obs-bg1); }',
		'.sm-wrap .obs-px-group-box { border: 1px solid var(--obs-line); border-radius: var(--obs-r); padding: 10px 12px; background: var(--obs-bg2); display: flex; flex-direction: column; gap: 8px; }',
		'.sm-wrap .obs-px-group-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }',
		'.sm-wrap .obs-px-nodes-wrap { display: flex; flex-wrap: wrap; gap: 6px; }',
		'.sm-wrap .obs-px-nodes-wrap.scrollable { max-height: 220px; overflow-y: auto; padding-right: 4px; }',
		'.sm-wrap .obs-px-node-pill { display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px; min-height: 32px; border-radius: 6px; font-family: var(--obs-sans); font-size: 12px; border: 1px solid var(--obs-line2); background: var(--obs-bg1); color: var(--obs-text); cursor: pointer; user-select: none; transition: border-color 0.12s ease, background-color 0.12s ease, color 0.12s ease; }',
		'.sm-wrap .obs-px-node-pill:hover { border-color: var(--obs-cyan); }',
		'.sm-wrap .obs-px-node-pill.is-active, .sm-wrap .obs-px-node-pill[aria-pressed="true"] { border-color: var(--obs-cyan); background: var(--sm-accent-subtle); color: var(--obs-cyan); font-weight: 600; }',
		'.sm-wrap .obs-px-node-pill.readonly { cursor: default; }',
		'.sm-wrap .obs-px-analytics-list { display: flex; flex-direction: column; gap: 4px; }',
		'.sm-wrap .obs-px-analytics-item { display: flex; flex-direction: column; gap: 4px; padding: 6px 8px; border: 1px solid transparent; border-radius: 6px; cursor: pointer; transition: background-color 0.12s ease, border-color 0.12s ease; }',
		'.sm-wrap .obs-px-analytics-item:hover { background: var(--obs-row-hover); }',
		'.sm-wrap .obs-px-analytics-item.is-active { background: var(--sm-accent-subtle); border-color: var(--sm-info-border); }',
		'.sm-wrap .obs-px-chart-box { position: relative; width: 100%; height: 195px; padding: 6px 8px; }',
		'.sm-wrap .obs-px-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 12px; border-bottom: 1px solid var(--obs-line); background: var(--obs-bg2); }',
		'.sm-wrap .obs-px-filter-chips { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }',
		'.sm-wrap .obs-px-table-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; max-width: 100%; max-height: 520px; overflow-y: auto; }',
		'.sm-wrap .obs-px-detail-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 8px 12px; }',
		'.sm-wrap .obs-px-detail-cell { display: flex; flex-direction: column; gap: 2px; min-width: 0; }',
		'.sm-wrap .obs-px-empty { padding: 18px 14px; text-align: center; font-size: 12.5px; color: var(--obs-text3); }',
		'.sm-wrap .obs-px-banner { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; padding: 9px 12px; border-radius: var(--obs-r); border: 1px solid var(--obs-line); border-left: 3px solid var(--obs-cyan); background: var(--obs-bg1); font-size: 12px; color: var(--obs-text); margin-bottom: 10px; }',
		'.sm-wrap .obs-px-banner.warn { border-color: var(--sm-warning-border); border-left-color: var(--obs-amber); background: var(--sm-warning-bg); }',
		'.sm-wrap .obs-px-banner.crit { border-color: var(--sm-danger-border); border-left-color: var(--obs-red); background: var(--sm-danger-bg); }',
		'.sm-wrap .obs-px-banner.ok { border-color: var(--sm-success-border); border-left-color: var(--obs-mint); background: var(--sm-success-bg); }',
		'.sm-wrap .obs-px-log-box { max-height: 480px; overflow: auto; padding: 8px 10px; background: var(--obs-bg0); font-size: 12px; line-height: 1.45; border-top: 1px solid var(--obs-line); display: flex; flex-direction: column; gap: 2px; }',
		'.sm-wrap .obs-px-log-line { display: flex; align-items: flex-start; gap: 8px; padding: 3px 6px; border-radius: 4px; border-bottom: 1px dashed var(--obs-line); word-break: break-word; font-family: var(--obs-mono); font-size: 11.5px; }',
		'.sm-wrap .obs-px-log-line:last-child { border-bottom: none; }',
		'.sm-wrap .obs-px-log-line.lvl-error { background: var(--sm-danger-bg); border-color: var(--sm-danger-border); }',
		'.sm-wrap .obs-px-log-line.lvl-warn { background: var(--sm-warning-bg); border-color: var(--sm-warning-border); }',
		'@media (max-width: 960px) { .sm-wrap .obs-px-grid-2 { grid-template-columns: minmax(0, 1fr); } }',

		/* ---------- Typography, Controls & Shared UI Contracts ---------- */
		'.sm-wrap .obs-mono, .sm-wrap .mono, .sm-wrap .sm-mono, .sm-wrap .num, .sm-wrap .obs-num,',
		'.sm-wrap .obs-hstat .v, .sm-wrap .obs-kpi .v, .sm-wrap .sm-kpi-main,',
		'.sm-wrap .obs-bar-row .bv, .sm-wrap .obs-watch .mono-sm, .sm-wrap .obs-tl-scale, .sm-wrap .obs-sk-val,',
		'.sm-wrap .obs-log-line, .sm-wrap .obs-px-log-line, .sm-wrap .sm-proxy-log-line,',
		'.sm-wrap time, .sm-wrap code, .sm-wrap pre, .sm-wrap kbd, .sm-wrap samp, .sm-wrap .sm-kbd,',
		'.sm-wrap .obs-inp.obs-mono, .sm-wrap .sm-input.obs-mono, .sm-wrap .sm-input.sm-mono,',
		'.sm-wrap input.obs-inp[type="number"], .sm-wrap input.sm-input[type="number"] {',
		'  font-family: var(--obs-mono); font-variant-numeric: tabular-nums;',
		'}',
		'.sm-wrap .obs-tbl td, .sm-wrap .sm-table td, .sm-wrap .sm-dns-table td, .sm-wrap .obs-kv .v, .sm-wrap .sm-insp-v { font-variant-numeric: tabular-nums; }',
		'.sm-wrap code { background: var(--obs-bg2); color: var(--obs-cyan); border: 1px solid var(--obs-line); border-radius: 4px; padding: 1px 5px; font-size: 0.92em; }',
		'.sm-wrap pre code { background: transparent; color: inherit; border: none; padding: 0; font-size: inherit; }',

		'.sm-wrap .obs-chip, .sm-wrap button.obs-chip, .sm-wrap .obs-btn, .sm-wrap button.obs-btn,',
		'.sm-wrap .sm-chip, .sm-wrap .sm-btn, .sm-wrap .btn.cbi-button.sm-btn, .sm-wrap .sm-seg-btn,',
		'.sm-wrap .sm-day-btn, .sm-wrap .sm-type-btn, .sm-wrap .sm-pill-rm, .sm-wrap .sm-proxy-node-pill,',
		'.sm-wrap .obs-layer-item, .sm-wrap .sm-proxy-node-test, .sm-wrap .sm-anomaly-ack, .sm-wrap details.sm-chart-cfg-more > summary { min-height: 32px; }',
		'.sm-wrap select.obs-inp, .sm-wrap input.obs-inp, .sm-wrap .obs-inp,',
		'.sm-wrap .sm-input, .sm-wrap .sm-select, .sm-wrap input.sm-input, .sm-wrap select.sm-select { min-height: 32px; }',
		'.sm-wrap .sm-proxy-node-test, .sm-wrap .sm-anomaly-ack { min-width: 32px; }',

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

		'.sm-wrap .obs-navigation { position: sticky; top: 44px; z-index: 110; display: flex; flex-direction: row; align-items: center; gap: 8px; margin: 0 !important; padding-right: 12px; background: var(--obs-bg1); border-top: 0 !important; border-bottom: 1px solid var(--obs-line); box-shadow: none !important; }',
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
		'.sm-wrap .obs-settings-extra-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; margin-top: 14px; align-items: start; }',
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
		'  .sm-wrap .sm-legend { font-size: 11px; gap: 6px; max-width: calc(100% - 20px); }',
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
		'  .sm-wrap table.sm-table.sm-table-responsive-cards td[data-label]::before { content: attr(data-label); font-family: var(--obs-sans); font-size: 11px; font-weight: 600; text-transform: none; letter-spacing: 0.03em; color: var(--obs-text3); text-align: left; flex: 0 0 auto; max-width: 42%; padding-top: 2px; }',
		'  .sm-wrap table.sm-table.sm-table-responsive-cards td[data-label] > * { max-width: 100%; min-width: 0; }',
		'  .sm-wrap table.sm-table.sm-table-responsive-cards td[data-label] > div { justify-content: flex-end; flex-wrap: wrap; }',
		'  .sm-wrap table.sm-table.sm-table-responsive-cards td[colspan] { display: block; text-align: left; border-bottom: none; padding: 4px 0; white-space: normal; height: auto; }',
		'  .sm-wrap table.sm-table.sm-table-responsive-cards td[colspan]::before { display: none; }',
		'}',

		/* Settings Theme Picker */
		'.sm-wrap .sm-theme-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(175px, 1fr)); gap: 8px; }',
		'.sm-wrap .sm-theme-card { display: flex; flex-direction: column; align-items: stretch; gap: 6px; padding: 9px 10px; border: 1px solid var(--obs-line2); border-radius: var(--obs-r); background: var(--obs-bg2); color: var(--obs-text); cursor: pointer; text-align: left; transition: border-color 0.14s ease, background-color 0.14s ease; box-shadow: none; }',
		'.sm-wrap .sm-theme-card:hover { border-color: var(--obs-cyan); background: var(--obs-bg1); }',
		'.sm-wrap .sm-theme-card.is-active { border-color: var(--obs-cyan); background: var(--sm-accent-subtle); box-shadow: inset 0 0 0 1px var(--obs-cyan); }',
		'.sm-wrap .sm-theme-card-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 12px; font-weight: 600; color: var(--obs-text); }',
		'.sm-wrap .sm-theme-swatches { display: flex; gap: 4px; align-items: center; height: 12px; }',
		'.sm-wrap .sm-theme-swatch { flex: 1; height: 100%; border-radius: 3px; border: 1px solid var(--obs-line2); }',
		'.sm-wrap .obs-theme-grid.obs-theme-grid-compact { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; }',
		'.sm-wrap .obs-theme-grid-compact .obs-theme-card, .sm-wrap .obs-theme-grid-compact .obs-set-theme-card {',
		'  display: flex; flex-direction: row; align-items: center; justify-content: flex-start; gap: 8px; width: 100%; min-width: 0; min-height: 40px; height: 40px;',
		'  padding: 5px 8px; border: 1px solid var(--obs-line2); border-radius: var(--obs-r-sm); background: var(--obs-bg1); color: var(--obs-text2); cursor: pointer; text-align: left; transition: border-color 150ms ease, background-color 150ms ease, color 150ms ease;',
		'}',
		'.sm-wrap .obs-theme-grid-compact .obs-theme-card:hover, .sm-wrap .obs-theme-grid-compact .obs-set-theme-card:hover { border-color: var(--obs-accent); color: var(--obs-text); background: var(--obs-bg2); }',
		'.sm-wrap .obs-theme-grid-compact .obs-theme-card.is-active, .sm-wrap .obs-theme-grid-compact .obs-theme-card[aria-pressed="true"],',
		'.sm-wrap .obs-theme-grid-compact .obs-set-theme-card.is-active, .sm-wrap .obs-theme-grid-compact .obs-set-theme-card[aria-pressed="true"] { border-color: var(--obs-accent); background: var(--sm-accent-subtle); color: var(--obs-accent); box-shadow: inset 0 0 0 1px var(--obs-accent); }',
		'.sm-wrap .obs-theme-grid-compact .obs-theme-swatches, .sm-wrap .obs-theme-grid-compact .obs-set-theme-swatches { display: flex; flex: 0 0 42px; gap: 0; width: 42px; height: 12px; border: 1px solid var(--obs-line2); border-radius: 3px; overflow: hidden; }',
		'.sm-wrap .obs-theme-grid-compact .obs-theme-swatch, .sm-wrap .obs-theme-grid-compact .obs-set-theme-swatches i { flex: 1; min-width: 0; height: 100%; border: 0; border-radius: 0; }',
		'.sm-wrap .obs-theme-grid-compact .obs-theme-card > div:first-child { width: auto !important; flex: 0 0 auto; }',
		'.sm-wrap .obs-theme-grid-compact .obs-theme-name, .sm-wrap .obs-theme-grid-compact .obs-set-theme-card b { flex: 1 1 auto; width: auto !important; min-width: 0; margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--obs-sans); font-size: 11.5px; font-weight: 600; }',
		'@media (max-width: 1200px) { .sm-wrap .obs-theme-grid.obs-theme-grid-compact { grid-template-columns: repeat(4, minmax(0, 1fr)); } }',
		'@media (max-width: 900px) { .sm-wrap .obs-theme-grid.obs-theme-grid-compact { grid-template-columns: repeat(3, minmax(0, 1fr)); } }',
		'@media (max-width: 640px) { .sm-wrap .obs-theme-grid.obs-theme-grid-compact { grid-template-columns: repeat(2, minmax(0, 1fr)); } }',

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
		'  border-radius: 999px; font-family: var(--obs-mono); font-size: 11px; font-weight: 700; line-height: 1;',
		'}',
		'.sm-wrap .obs-dns-grid { align-items: stretch; }',
		'.sm-wrap .obs-dns-live-panel { display: flex; flex-direction: column; height: 100%; }',
		'.sm-wrap .obs-dns-list { flex: 1 1 auto; min-height: 360px; max-height: 680px; overflow-y: auto; }',
		'@keyframes obs-dns-row-in { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: translateY(0); } }',
		'.sm-wrap .obs-dns-row.is-new { animation: obs-dns-row-in 0.22s ease-out; }',

		/* Firewall Zone Forwarding Matrix & Edit Modal */
		'.sm-wrap .obs-fw-matrix { width: 100%; border-collapse: collapse; font-family: var(--obs-mono); font-size: 12px; }',
		'.sm-wrap .obs-fw-matrix th, .sm-wrap .obs-fw-matrix td { padding: 6px 8px; border: 1px solid var(--obs-line); text-align: center; vertical-align: middle; }',
		'.sm-wrap .obs-fw-matrix th { background: var(--obs-bg2); color: var(--obs-text2); font-family: var(--obs-sans); font-weight: 600; font-size: 11.5px; white-space: nowrap; }',
		'.sm-wrap .obs-fw-mcell {',
		'  display: inline-flex; align-items: center; justify-content: center;',
		'  min-width: 32px; height: 28px; min-height: 28px; padding: 0 8px; border-radius: 5px;',
		'  border: 1px solid var(--obs-line2); background: var(--obs-bg2); color: var(--obs-text3);',
		'  font-family: var(--obs-mono); font-size: 12px; font-weight: 700; cursor: pointer; transition: all 0.14s ease;',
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
		'  padding: 5px 11px; min-height: 30px; font-family: var(--obs-mono); font-size: 11.5px; font-weight: 600;',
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
		'  position: sticky; top: 96px; display: flex; flex-direction: column; gap: 4px;',
		'  background: var(--obs-bg1); border: 1px solid var(--obs-line); border-radius: var(--obs-r); padding: 8px;',
		'}',
		'.sm-wrap .obs-set-nav-item {',
		'  appearance: none; display: flex; align-items: center; gap: 8px; width: 100%; text-align: left;',
		'  padding: 8px 10px; min-height: 34px; border-radius: 6px; border: 1px solid transparent;',
		'  background: transparent; background-image: none; box-shadow: none;',
		'  font-family: var(--obs-sans); font-size: 12.5px; font-weight: 500; color: var(--obs-text2);',
		'  cursor: pointer; transition: background-color 0.14s ease, color 0.14s ease, border-color 0.14s ease;',
		'}',
		'.sm-wrap .obs-set-nav-item:hover { background: var(--obs-bg2); color: var(--obs-text); }',
		'.sm-wrap .obs-set-nav-item[aria-current="true"], .sm-wrap .obs-set-nav-item.is-active {',
		'  background: var(--sm-accent-subtle); border-color: var(--sm-info-border); color: var(--obs-cyan); font-weight: 600;',
		'}',
		'.sm-wrap .obs-set-nav-sep { height: 1px; background: var(--obs-line); margin: 4px 2px; }',
		'.sm-wrap .obs-set-content { display: flex; flex-direction: column; gap: 16px; min-width: 0; max-width: 920px; }',
		'.sm-wrap .obs-set-section { scroll-margin-top: 102px; }',
		'.sm-wrap .obs-set-section.is-hidden { display: none; }',
		'.sm-wrap .obs-set-theme-wrap { padding: 14px; border-bottom: 1px solid var(--obs-line); display: flex; flex-direction: column; gap: 14px; }',
		'.sm-wrap .obs-set-theme-group { display: flex; flex-direction: column; gap: 8px; }',
		'.sm-wrap .obs-set-theme-group-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }',
		'.sm-wrap .obs-set-theme-group-title { font-family: var(--obs-sans); font-size: 12px; font-weight: 700; letter-spacing: 0.03em; color: var(--obs-text2); }',
		'.sm-wrap .obs-set-theme-group-badge { display: inline-flex; align-items: center; padding: 1px 7px; border-radius: 999px; font-family: var(--obs-sans); font-size: 10.5px; font-weight: 600; background: var(--sm-accent-subtle); color: var(--obs-cyan); }',
		'.sm-wrap .obs-set-theme-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }',
		'.sm-wrap .obs-set-theme-grid.is-calm { grid-template-columns: repeat(2, minmax(0, 1fr)); }',
		'.sm-wrap .obs-set-theme-card {',
		'  display: flex; flex-direction: column; gap: 10px; text-align: left; width: 100%;',
		'  background: var(--obs-bg2); background-image: none; border: 1px solid var(--obs-line2); border-radius: var(--obs-r); box-shadow: none;',
		'  padding: 12px 13px; color: var(--obs-text); cursor: pointer; transition: border-color 0.15s ease, background-color 0.15s ease;',
		'  font-family: var(--obs-sans);',
		'}',
		'.sm-wrap .obs-set-theme-card:hover { border-color: var(--obs-cyan); }',
		'.sm-wrap .obs-set-theme-card[aria-pressed="true"] { border-color: var(--obs-cyan); background: var(--sm-accent-subtle); box-shadow: 0 0 0 1px var(--obs-cyan) inset; }',
		'.sm-wrap .obs-set-theme-swatches { display: flex; gap: 0; height: 14px; border-radius: 4px; overflow: hidden; border: 1px solid var(--obs-line2); }',
		'.sm-wrap .obs-set-theme-swatches i { flex: 1; display: block; height: 100%; }',
		'.sm-wrap .obs-set-theme-card b { display: block; font-family: var(--obs-sans); font-size: 13px; font-weight: 600; color: var(--obs-text); margin-bottom: 3px; }',
		'.sm-wrap .obs-set-theme-card span { display: block; font-family: var(--obs-sans); font-size: 12px; color: var(--obs-text3); line-height: 1.45; }',
		'.sm-wrap .obs-set-row {',
		'  display: flex; align-items: center; justify-content: space-between; gap: 16px;',
		'  padding: 12px 14px; border-bottom: 1px solid var(--obs-line); font-family: var(--obs-sans);',
		'}',
		'.sm-wrap .obs-set-row:last-child { border-bottom: none; }',
		'.sm-wrap .obs-set-row.obs-set-row-stacked { flex-direction: column; align-items: stretch; gap: 8px; }',
		'.sm-wrap .obs-set-row-info { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px; }',
		'.sm-wrap .obs-set-title { font-family: var(--obs-sans); font-size: 13px; font-weight: 600; color: var(--obs-text); line-height: 1.35; }',
		'.sm-wrap .obs-set-desc { font-family: var(--obs-sans); font-size: 12px; color: var(--obs-text3); line-height: 1.45; }',
		'.sm-wrap .obs-set-ctrl { flex: 0 0 auto; min-width: 0; max-width: 100%; display: flex; align-items: center; gap: 8px; }',
		'.sm-wrap .obs-set-ctrl .obs-px-validated-field { min-width: 240px; width: min(360px, 100%); }',
		'.sm-wrap .obs-set-input-row { display: flex; align-items: center; gap: 8px; width: 100%; }',
		'.sm-wrap .obs-set-input-row .obs-inp { flex: 1 1 auto; min-width: 0; width: 100%; }',
		'.sm-wrap .obs-set-select { width: auto; min-width: 260px; max-width: min(440px, 100%); font-family: var(--obs-sans); }',
		'.sm-wrap .obs-set-switch {',
		'  appearance: none; display: inline-flex; align-items: center; gap: 8px;',
		'  padding: 5px 10px 5px 6px; min-height: 32px; border-radius: 999px;',
		'  background: var(--obs-bg2); background-image: none; border: 1px solid var(--obs-line2); box-shadow: none;',
		'  font-family: var(--obs-sans); font-size: 12px; font-weight: 600; color: var(--obs-text2);',
		'  cursor: pointer; transition: all 0.15s ease; white-space: nowrap;',
		'}',
		'.sm-wrap .obs-set-switch:hover { border-color: var(--obs-cyan); color: var(--obs-text); }',
		'.sm-wrap .obs-set-switch .track {',
		'  width: 30px; height: 16px; border-radius: 999px; background: var(--obs-bg3); border: 1px solid var(--obs-line2);',
		'  position: relative; flex: none; transition: all 0.15s ease;',
		'}',
		'.sm-wrap .obs-set-switch .track::after {',
		'  content: ""; position: absolute; top: 2px; left: 2px; width: 10px; height: 10px; border-radius: 50%;',
		'  background: var(--obs-text3); transition: all 0.15s ease;',
		'}',
		'.sm-wrap .obs-set-switch .lbl { display: inline-block; font-family: var(--obs-sans); line-height: 1.2; }',
		'.sm-wrap .obs-set-switch[aria-pressed="true"] { background: var(--sm-accent-subtle); border-color: var(--obs-cyan); color: var(--obs-cyan); }',
		'.sm-wrap .obs-set-switch[aria-pressed="true"] .track { background: var(--obs-switch-track-on); border-color: var(--obs-cyan); }',
		'.sm-wrap .obs-set-switch[aria-pressed="true"] .track::after { left: 16px; background: var(--obs-cyan); }',
		'.sm-wrap .obs-set-thresholds { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; width: 100%; }',
		'.sm-wrap .obs-set-thresh-item { display: flex; flex-direction: column; gap: 5px; min-width: 0; }',
		'.sm-wrap .obs-set-thresh-item .obs-inp { width: 100%; }',
		'.sm-wrap .obs-set-actions-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 12px 14px; border-top: 1px solid var(--obs-line); background: var(--obs-bg2); }',
		'.sm-wrap .obs-set-diag-grid { display: flex; flex-wrap: wrap; gap: 6px; padding: 14px; }',
		'.sm-wrap .obs-set-clash-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 10px 14px; border-bottom: 1px solid var(--obs-line); background: var(--obs-bg2); font-family: var(--obs-sans); font-size: 12px; }',

		/* ---------- Responsive Shell, Grids & Touch Targets ---------- */
		'@media (max-width: 1100px) {',
		'  .sm-wrap .obs-luci-bar { position: relative; height: auto; min-height: 44px; flex-wrap: wrap; padding: 6px 16px; overflow: visible; }',
		'  .sm-wrap .obs-luci-right { flex: 1 1 auto; flex-wrap: wrap; justify-content: flex-end; row-gap: 6px; }',
		'  .sm-wrap .obs-shell-status { flex: 1 1 auto; justify-content: flex-end; }',
		'  .sm-wrap .obs-shell-actions-toggle { display: inline-flex; align-items: center; justify-content: center; }',
		'  .sm-wrap .obs-shell-actions-toggle[aria-expanded="true"] { border-color: var(--obs-cyan); color: var(--obs-cyan); }',
		'  .sm-wrap .obs-shell-actions-menu {',
		'    position: absolute; top: calc(100% + 6px); right: 0; z-index: 130;',
		'    min-width: 230px; max-width: min(360px, calc(100vw - 24px)); max-height: calc(100vh - 90px); overflow-y: auto;',
		'    padding: 8px; background: var(--obs-bg2); border: 1px solid var(--obs-line2); border-radius: var(--obs-r);',
		'    box-shadow: var(--obs-shadow); flex-direction: column; align-items: stretch; flex-wrap: nowrap;',
		'  }',
		'  .sm-wrap .obs-shell-actions-menu[hidden] { display: none !important; }',
		'  .sm-wrap .obs-shell-actions-menu .obs-chip { width: 100%; justify-content: flex-start; }',
		'  .sm-wrap .obs-shell-actions-menu .obs-theme-picker { width: 100%; }',
		'  .sm-wrap .obs-shell-actions-menu .obs-theme-pop { position: static; width: 100%; max-height: 280px; margin-top: 4px; box-shadow: none; }',
		'  .sm-wrap .obs-navigation { top: 0; }',
		'  .sm-wrap .obs-grid-overview {',
		'    grid-template-columns: minmax(0, 1fr); grid-template-rows: auto;',
		'    grid-template-areas: "primary" "talkers" "alerts" "protocols";',
		'  }',
		'  .sm-wrap .obs-topo-grid { grid-template-columns: minmax(0, 1fr); grid-template-areas: "main" "layers" "inspector"; }',
		'}',
		'@media (max-width: 900px) {',
		'  .sm-wrap .obs-settings-extra-grid { grid-template-columns: minmax(0, 1fr); }',
		'  .sm-wrap .obs-set-shell { grid-template-columns: minmax(0, 1fr); gap: 12px; }',
		'  .sm-wrap .obs-set-nav { position: static; flex-direction: row; overflow-x: auto; flex-wrap: nowrap; padding: 6px; gap: 6px; }',
		'  .sm-wrap .obs-set-nav-item { width: auto; white-space: nowrap; flex: 0 0 auto; }',
		'  .sm-wrap .obs-set-nav-sep { display: none; }',
		'  .sm-wrap .obs-set-theme-grid, .sm-wrap .obs-set-theme-grid.is-calm { grid-template-columns: minmax(0, 1fr); }',
		'}',
		'@media (max-width: 640px) {',
		'  .sm-wrap .obs-set-row { flex-direction: column; align-items: stretch; gap: 10px; }',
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
		'  .sm-wrap .obs-luci-bar { min-height: 36px; padding: 4px 10px; gap: 6px; }',
		'  .sm-wrap .obs-luci-brand, .sm-wrap .obs-luci-right { flex: 1 1 100%; flex-wrap: wrap; row-gap: 4px; }',
		'  .sm-wrap .obs-shell-status { justify-content: flex-start; }',
		'  .sm-wrap .obs-shell-actions { margin-left: auto; }',
		'  .sm-wrap .obs-navigation { flex-wrap: wrap; padding-right: 0; gap: 0; }',
		'  .sm-wrap .obs-navigation .obs-tabs-row { flex: 1 1 100%; }',
		'  .sm-wrap .obs-navigation .obs-range-row { flex: 1 1 100%; justify-content: flex-start; overflow-x: auto; padding: 4px 8px; border-top: 1px solid var(--obs-line); }',
		'  .sm-wrap .obs-kpis, .sm-wrap .sm-kpis, .sm-wrap .sm-kpis-5 { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-bottom: 12px; }',
		'  .sm-wrap .obs-kpi, .sm-wrap .sm-kpi-card { padding: 10px 10px 9px; }',
		'  .sm-wrap .obs-kpi .label, .sm-wrap .obs-kpi .obs-label { margin-bottom: 5px; }',
		'  .sm-wrap .obs-kpi .d { font-size: 11px; }',
		'  .sm-wrap .obs-app-header { margin: 0 !important; padding: 8px 12px 4px; gap: 8px; }',
		'  .sm-wrap .obs-brand { gap: 10px; }',
		'  .sm-wrap .obs-radar { width: 32px; height: 32px; }',
		'  .sm-wrap .obs-brand h1 { font-size: 17px; }',
		'  .sm-wrap .obs-brand .sub { display: none; }',
		'  .sm-wrap .obs-header-stats { width: 100%; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px 8px; }',
		'  .sm-wrap .obs-hstat .label, .sm-wrap .obs-hstat .obs-label { font-size: 10px; }',
		'  .sm-wrap .obs-hstat .v { font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
		'  .sm-wrap .obs-main { padding: 10px 10px 20px; }',
		'}',

		/* ---------- Observatory UI Density Tiers (compact / dense) ---------- */
		'.sm-wrap .obs-density-seg { display: inline-flex; flex-wrap: wrap; gap: 6px; align-items: center; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-luci-bar, .sm-wrap[data-sm-density="compact"] .obs-luci-bar { height: 36px; padding: 0 14px; font-size: 11.5px; gap: 12px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-navigation, .sm-wrap[data-sm-density="compact"] .obs-navigation, :root[data-sm-density="compact"] .sm-wrap .obs-tabs, .sm-wrap[data-sm-density="compact"] .obs-tabs { top: 36px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-app-header, .sm-wrap[data-sm-density="compact"] .obs-app-header { padding: 6px 14px 4px; gap: 10px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-radar, .sm-wrap[data-sm-density="compact"] .obs-radar { width: 34px; height: 34px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-brand h1, .sm-wrap[data-sm-density="compact"] .obs-brand h1 { font-size: 17px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-brand .sub, .sm-wrap[data-sm-density="compact"] .obs-brand .sub { font-size: 11px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-header-stats, .sm-wrap[data-sm-density="compact"] .obs-header-stats { gap: 18px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-hstat .v, .sm-wrap[data-sm-density="compact"] .obs-hstat .v { font-size: 13.5px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-tab, .sm-wrap[data-sm-density="compact"] .obs-tab { padding: 6px 11px 5px; font-size: 11.5px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-ticker-track, .sm-wrap[data-sm-density="compact"] .obs-ticker-track { padding: 4px 0; font-size: 11.5px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-main, .sm-wrap[data-sm-density="compact"] .obs-main { padding: 8px 12px 14px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-panel-head, .sm-wrap[data-sm-density="compact"] .obs-panel-head { padding: 6px 10px; gap: 6px 8px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-panel-body, .sm-wrap[data-sm-density="compact"] .obs-panel-body { padding: 8px 10px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-grid-overview, .sm-wrap[data-sm-density="compact"] .obs-grid-overview, :root[data-sm-density="compact"] .sm-wrap .obs-col-stack, .sm-wrap[data-sm-density="compact"] .obs-col-stack, :root[data-sm-density="compact"] .sm-wrap .sm-dash-grid, .sm-wrap[data-sm-density="compact"] .sm-dash-grid { gap: 8px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-ctx-bar, .sm-wrap[data-sm-density="compact"] .obs-ctx-bar { padding: 4px 8px; margin-bottom: 8px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-kpis, .sm-wrap[data-sm-density="compact"] .obs-kpis { gap: 6px; margin-bottom: 8px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-kpi, .sm-wrap[data-sm-density="compact"] .obs-kpi { padding: 7px 10px 6px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-kpi .v, .sm-wrap[data-sm-density="compact"] .obs-kpi .v { font-size: 19px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-kpi .d, .sm-wrap[data-sm-density="compact"] .obs-kpi .d { font-size: 11px; margin-top: 2px; }',
		':root[data-sm-density="compact"] .sm-wrap .sm-chart-box, .sm-wrap[data-sm-density="compact"] .sm-chart-box { height: 185px; min-height: 185px; padding: 4px 6px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-alert, .sm-wrap[data-sm-density="compact"] .obs-alert { padding: 6px 10px; font-size: 12px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-alerts-scroll, .sm-wrap[data-sm-density="compact"] .obs-alerts-scroll { max-height: 210px; }',
		':root[data-sm-density="compact"] .sm-wrap table.obs-tbl th, .sm-wrap[data-sm-density="compact"] table.obs-tbl th, :root[data-sm-density="compact"] .sm-wrap table.obs-tbl td, .sm-wrap[data-sm-density="compact"] table.obs-tbl td, :root[data-sm-density="compact"] .sm-wrap .sm-table th, .sm-wrap[data-sm-density="compact"] .sm-table th, :root[data-sm-density="compact"] .sm-wrap .sm-table td, .sm-wrap[data-sm-density="compact"] .sm-table td { padding: 4px 8px; font-size: 11.5px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-talker-row, .sm-wrap[data-sm-density="compact"] .obs-talker-row { height: 38px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-bar-row, .sm-wrap[data-sm-density="compact"] .obs-bar-row { padding: 4px 0; font-size: 11.5px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-chip, .sm-wrap[data-sm-density="compact"] .obs-chip, :root[data-sm-density="compact"] .sm-wrap button.obs-chip, .sm-wrap[data-sm-density="compact"] button.obs-chip, :root[data-sm-density="compact"] .sm-wrap .obs-btn, .sm-wrap[data-sm-density="compact"] .obs-btn, :root[data-sm-density="compact"] .sm-wrap button.obs-btn, .sm-wrap[data-sm-density="compact"] button.obs-btn, :root[data-sm-density="compact"] .sm-wrap .sm-chip, .sm-wrap[data-sm-density="compact"] .sm-chip, :root[data-sm-density="compact"] .sm-wrap .sm-btn, .sm-wrap[data-sm-density="compact"] .sm-btn, :root[data-sm-density="compact"] .sm-wrap .btn.cbi-button.sm-btn, .sm-wrap[data-sm-density="compact"] .btn.cbi-button.sm-btn, :root[data-sm-density="compact"] .sm-wrap .sm-seg-btn, .sm-wrap[data-sm-density="compact"] .sm-seg-btn, :root[data-sm-density="compact"] .sm-wrap .obs-inp, .sm-wrap[data-sm-density="compact"] .obs-inp, :root[data-sm-density="compact"] .sm-wrap .sm-input, .sm-wrap[data-sm-density="compact"] .sm-input, :root[data-sm-density="compact"] .sm-wrap .sm-select, .sm-wrap[data-sm-density="compact"] .sm-select { min-height: 26px; font-size: 11.5px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-chip, .sm-wrap[data-sm-density="compact"] .obs-chip, :root[data-sm-density="compact"] .sm-wrap button.obs-chip, .sm-wrap[data-sm-density="compact"] button.obs-chip { padding: 2px 9px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-btn, .sm-wrap[data-sm-density="compact"] .obs-btn, :root[data-sm-density="compact"] .sm-wrap button.obs-btn, .sm-wrap[data-sm-density="compact"] button.obs-btn { padding: 4px 10px; }',
		':root[data-sm-density="compact"] .sm-wrap select.obs-inp, .sm-wrap[data-sm-density="compact"] select.obs-inp, :root[data-sm-density="compact"] .sm-wrap input.obs-inp, .sm-wrap[data-sm-density="compact"] input.obs-inp, :root[data-sm-density="compact"] .sm-wrap .obs-inp, .sm-wrap[data-sm-density="compact"] .obs-inp { padding: 3px 8px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-set-row, .sm-wrap[data-sm-density="compact"] .obs-set-row { padding: 9px 12px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-set-nav, .sm-wrap[data-sm-density="compact"] .obs-set-nav { top: 82px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-px-topbar, .sm-wrap[data-sm-density="compact"] .obs-px-topbar { padding: 7px 10px; gap: 6px 10px; margin-bottom: 8px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-px-subtabs, .sm-wrap[data-sm-density="compact"] .obs-px-subtabs { margin-bottom: 8px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-px-grid-2, .sm-wrap[data-sm-density="compact"] .obs-px-grid-2 { gap: 8px; margin-bottom: 8px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-px-cards-grid, .sm-wrap[data-sm-density="compact"] .obs-px-cards-grid { gap: 8px; padding: 8px 10px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-px-card, .sm-wrap[data-sm-density="compact"] .obs-px-card, :root[data-sm-density="compact"] .sm-wrap .obs-px-group-box, .sm-wrap[data-sm-density="compact"] .obs-px-group-box { padding: 8px 10px; gap: 6px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-px-node-pill, .sm-wrap[data-sm-density="compact"] .obs-px-node-pill { padding: 3px 8px; min-height: 26px; font-size: 11.5px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-px-toolbar, .sm-wrap[data-sm-density="compact"] .obs-px-toolbar { padding: 6px 10px; gap: 6px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-px-chart-box, .sm-wrap[data-sm-density="compact"] .obs-px-chart-box { height: 170px; }',

		':root[data-sm-density="dense"] .sm-wrap .obs-luci-bar, .sm-wrap[data-sm-density="dense"] .obs-luci-bar { height: 32px; padding: 0 10px; font-size: 11px; gap: 8px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-navigation, .sm-wrap[data-sm-density="dense"] .obs-navigation, :root[data-sm-density="dense"] .sm-wrap .obs-tabs, .sm-wrap[data-sm-density="dense"] .obs-tabs { top: 32px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-app-header, .sm-wrap[data-sm-density="dense"] .obs-app-header { padding: 4px 10px 2px; gap: 8px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-radar, .sm-wrap[data-sm-density="dense"] .obs-radar { width: 28px; height: 28px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-brand h1, .sm-wrap[data-sm-density="dense"] .obs-brand h1 { font-size: 15px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-brand .sub, .sm-wrap[data-sm-density="dense"] .obs-brand .sub { display: none; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-header-stats, .sm-wrap[data-sm-density="dense"] .obs-header-stats { gap: 14px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-hstat .v, .sm-wrap[data-sm-density="dense"] .obs-hstat .v { font-size: 12.5px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-tab, .sm-wrap[data-sm-density="dense"] .obs-tab { padding: 4px 9px 4px; font-size: 11px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-ticker-track, .sm-wrap[data-sm-density="dense"] .obs-ticker-track { padding: 3px 0; font-size: 11px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-main, .sm-wrap[data-sm-density="dense"] .obs-main { padding: 6px 10px 10px; max-width: none; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-panel-head, .sm-wrap[data-sm-density="dense"] .obs-panel-head { padding: 4px 8px; gap: 4px 6px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-panel-body, .sm-wrap[data-sm-density="dense"] .obs-panel-body { padding: 6px 8px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-grid-overview, .sm-wrap[data-sm-density="dense"] .obs-grid-overview, :root[data-sm-density="dense"] .sm-wrap .obs-col-stack, .sm-wrap[data-sm-density="dense"] .obs-col-stack, :root[data-sm-density="dense"] .sm-wrap .sm-dash-grid, .sm-wrap[data-sm-density="dense"] .sm-dash-grid { gap: 6px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-ctx-bar, .sm-wrap[data-sm-density="dense"] .obs-ctx-bar { padding: 3px 6px; margin-bottom: 6px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-kpis, .sm-wrap[data-sm-density="dense"] .obs-kpis { grid-template-columns: repeat(auto-fit, minmax(145px, 1fr)); gap: 5px; margin-bottom: 6px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-kpi, .sm-wrap[data-sm-density="dense"] .obs-kpi { padding: 5px 8px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-kpi .label, .sm-wrap[data-sm-density="dense"] .obs-kpi .label, :root[data-sm-density="dense"] .sm-wrap .obs-kpi .obs-label, .sm-wrap[data-sm-density="dense"] .obs-kpi .obs-label { margin-bottom: 2px; font-size: 10.5px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-kpi .v, .sm-wrap[data-sm-density="dense"] .obs-kpi .v { font-size: 17px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-kpi .d, .sm-wrap[data-sm-density="dense"] .obs-kpi .d { font-size: 10.5px; margin-top: 1px; }',
		':root[data-sm-density="dense"] .sm-wrap .sm-chart-box, .sm-wrap[data-sm-density="dense"] .sm-chart-box { height: 160px; min-height: 160px; padding: 3px 5px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-alert, .sm-wrap[data-sm-density="dense"] .obs-alert { padding: 4px 8px; font-size: 11.5px; gap: 8px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-alerts-scroll, .sm-wrap[data-sm-density="dense"] .obs-alerts-scroll { max-height: 180px; }',
		':root[data-sm-density="dense"] .sm-wrap table.obs-tbl th, .sm-wrap[data-sm-density="dense"] table.obs-tbl th, :root[data-sm-density="dense"] .sm-wrap table.obs-tbl td, .sm-wrap[data-sm-density="dense"] table.obs-tbl td, :root[data-sm-density="dense"] .sm-wrap .sm-table th, .sm-wrap[data-sm-density="dense"] .sm-table th, :root[data-sm-density="dense"] .sm-wrap .sm-table td, .sm-wrap[data-sm-density="dense"] .sm-table td { padding: 3px 6px; font-size: 11px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-talker-row, .sm-wrap[data-sm-density="dense"] .obs-talker-row { height: 32px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-bar-row, .sm-wrap[data-sm-density="dense"] .obs-bar-row { padding: 3px 0; font-size: 11px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-chip, .sm-wrap[data-sm-density="dense"] .obs-chip, :root[data-sm-density="dense"] .sm-wrap button.obs-chip, .sm-wrap[data-sm-density="dense"] button.obs-chip, :root[data-sm-density="dense"] .sm-wrap .obs-btn, .sm-wrap[data-sm-density="dense"] .obs-btn, :root[data-sm-density="dense"] .sm-wrap button.obs-btn, .sm-wrap[data-sm-density="dense"] button.obs-btn, :root[data-sm-density="dense"] .sm-wrap .sm-chip, .sm-wrap[data-sm-density="dense"] .sm-chip, :root[data-sm-density="dense"] .sm-wrap .sm-btn, .sm-wrap[data-sm-density="dense"] .sm-btn, :root[data-sm-density="dense"] .sm-wrap .btn.cbi-button.sm-btn, .sm-wrap[data-sm-density="dense"] .btn.cbi-button.sm-btn, :root[data-sm-density="dense"] .sm-wrap .sm-seg-btn, .sm-wrap[data-sm-density="dense"] .sm-seg-btn, :root[data-sm-density="dense"] .sm-wrap .obs-inp, .sm-wrap[data-sm-density="dense"] .obs-inp, :root[data-sm-density="dense"] .sm-wrap .sm-input, .sm-wrap[data-sm-density="dense"] .sm-input, :root[data-sm-density="dense"] .sm-wrap .sm-select, .sm-wrap[data-sm-density="dense"] .sm-select { min-height: 24px; font-size: 11px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-chip, .sm-wrap[data-sm-density="dense"] .obs-chip, :root[data-sm-density="dense"] .sm-wrap button.obs-chip, .sm-wrap[data-sm-density="dense"] button.obs-chip { padding: 1px 7px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-btn, .sm-wrap[data-sm-density="dense"] .obs-btn, :root[data-sm-density="dense"] .sm-wrap button.obs-btn, .sm-wrap[data-sm-density="dense"] button.obs-btn { padding: 3px 8px; }',
		':root[data-sm-density="dense"] .sm-wrap select.obs-inp, .sm-wrap[data-sm-density="dense"] select.obs-inp, :root[data-sm-density="dense"] .sm-wrap input.obs-inp, .sm-wrap[data-sm-density="dense"] input.obs-inp, :root[data-sm-density="dense"] .sm-wrap .obs-inp, .sm-wrap[data-sm-density="dense"] .obs-inp { padding: 2px 7px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-set-row, .sm-wrap[data-sm-density="dense"] .obs-set-row { padding: 6px 10px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-set-nav, .sm-wrap[data-sm-density="dense"] .obs-set-nav { top: 72px; }',
		':root[data-sm-density="dense"] .sm-wrap .sm-topo-head, .sm-wrap[data-sm-density="dense"] .sm-topo-head { padding: 6px 10px; gap: 4px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-px-topbar, .sm-wrap[data-sm-density="dense"] .obs-px-topbar { padding: 5px 8px; gap: 5px 8px; margin-bottom: 6px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-px-subtabs, .sm-wrap[data-sm-density="dense"] .obs-px-subtabs { margin-bottom: 6px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-px-grid-2, .sm-wrap[data-sm-density="dense"] .obs-px-grid-2 { gap: 6px; margin-bottom: 6px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-px-cards-grid, .sm-wrap[data-sm-density="dense"] .obs-px-cards-grid { gap: 6px; padding: 6px 8px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-px-card, .sm-wrap[data-sm-density="dense"] .obs-px-card, :root[data-sm-density="dense"] .sm-wrap .obs-px-group-box, .sm-wrap[data-sm-density="dense"] .obs-px-group-box { padding: 6px 8px; gap: 4px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-px-node-pill, .sm-wrap[data-sm-density="dense"] .obs-px-node-pill { padding: 2px 7px; min-height: 24px; font-size: 11px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-px-toolbar, .sm-wrap[data-sm-density="dense"] .obs-px-toolbar { padding: 4px 8px; gap: 5px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-px-chart-box, .sm-wrap[data-sm-density="dense"] .obs-px-chart-box { height: 150px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-px-editor, .sm-wrap[data-sm-density="dense"] .obs-px-editor { padding: 8px 10px; gap: 8px; }',
		':root[data-sm-density="compact"] .sm-wrap .obs-inp, :root[data-sm-density="compact"] .sm-wrap .obs-px-input, :root[data-sm-density="compact"] .sm-wrap .obs-px-select, :root[data-sm-density="compact"] .sm-wrap .obs-px-dropzone,',
		':root[data-sm-density="compact"] .sm-wrap .obs-px-editor input:not([type="checkbox"]):not([type="radio"]):not([type="file"]), :root[data-sm-density="compact"] .sm-wrap .obs-px-editor select,',
		':root[data-sm-density="compact"] .sm-wrap .obs-px-toolbar input:not([type="checkbox"]):not([type="radio"]):not([type="file"]), :root[data-sm-density="compact"] .sm-wrap .obs-px-toolbar select,',
		':root[data-sm-density="compact"] .sm-wrap .obs-set-row input:not([type="checkbox"]):not([type="radio"]):not([type="file"]), :root[data-sm-density="compact"] .sm-wrap .obs-set-row select { height: 32px; min-height: 32px; padding-top: 0; padding-bottom: 0; font-size: 11.5px; }',
		':root[data-sm-density="compact"] .sm-wrap select, :root[data-sm-density="compact"] .sm-wrap .obs-px-select { padding-right: 32px; }',
		':root[data-sm-density="compact"] .sm-wrap textarea.obs-inp, :root[data-sm-density="compact"] .sm-wrap .obs-px-textarea, :root[data-sm-density="compact"] .sm-wrap .obs-px-editor textarea { height: auto; min-height: 72px; padding: 8px 10px; }',
		':root[data-sm-density="dense"] .sm-wrap .obs-inp, :root[data-sm-density="dense"] .sm-wrap .obs-px-input, :root[data-sm-density="dense"] .sm-wrap .obs-px-select, :root[data-sm-density="dense"] .sm-wrap .obs-px-dropzone,',
		':root[data-sm-density="dense"] .sm-wrap .obs-px-editor input:not([type="checkbox"]):not([type="radio"]):not([type="file"]), :root[data-sm-density="dense"] .sm-wrap .obs-px-editor select,',
		':root[data-sm-density="dense"] .sm-wrap .obs-px-toolbar input:not([type="checkbox"]):not([type="radio"]):not([type="file"]), :root[data-sm-density="dense"] .sm-wrap .obs-px-toolbar select,',
		':root[data-sm-density="dense"] .sm-wrap .obs-set-row input:not([type="checkbox"]):not([type="radio"]):not([type="file"]), :root[data-sm-density="dense"] .sm-wrap .obs-set-row select { height: 28px; min-height: 28px; padding-top: 0; padding-bottom: 0; font-size: 11px; }',
		':root[data-sm-density="dense"] .sm-wrap select, :root[data-sm-density="dense"] .sm-wrap .obs-px-select { padding-right: 32px; }',
		':root[data-sm-density="dense"] .sm-wrap textarea.obs-inp, :root[data-sm-density="dense"] .sm-wrap .obs-px-textarea, :root[data-sm-density="dense"] .sm-wrap .obs-px-editor textarea { height: auto; min-height: 64px; padding: 7px 9px; }',

		'@media (max-width: 1100px) {',
		'  :root[data-sm-density] .sm-wrap .obs-navigation, .sm-wrap[data-sm-density] .obs-navigation { top: 0; }',
		'}',
		'@media (max-width: 768px), (pointer: coarse) {',
		'  .sm-wrap button:not(.obs-fw-toggle), .sm-wrap .obs-chip, .sm-wrap .obs-btn,',
		'  .sm-wrap .sm-chip, .sm-wrap .sm-btn, .sm-wrap .btn.cbi-button, .sm-wrap .btn.cbi-button.sm-btn,',
		'  .sm-wrap .sm-day-btn, .sm-wrap .sm-type-btn, .sm-wrap .sm-pill-rm,',
		'  .sm-wrap .sm-proxy-node-pill, .sm-wrap .obs-px-node-pill, .sm-wrap .obs-px-menu-item, .sm-wrap .obs-layer-item, .sm-wrap details.sm-chart-cfg-more > summary,',
		'  :root[data-sm-density] .sm-wrap .obs-chip, :root[data-sm-density] .sm-wrap .obs-btn, :root[data-sm-density] .sm-wrap .obs-px-node-pill, :root[data-sm-density] .sm-wrap .obs-tab { min-height: 44px; }',
		'  .sm-wrap input:not([type="checkbox"]):not([type="radio"]), .sm-wrap select, .sm-wrap select.obs-inp, .sm-wrap select.sm-select, .sm-wrap textarea, .sm-wrap .obs-px-dropzone,',
		'  :root[data-sm-density] .sm-wrap input:not([type="checkbox"]):not([type="radio"]), :root[data-sm-density] .sm-wrap select, :root[data-sm-density] .sm-wrap textarea, :root[data-sm-density] .sm-wrap .obs-px-dropzone,',
		'  :root[data-sm-density] .sm-wrap .obs-inp, :root[data-sm-density] .sm-wrap .obs-px-input, :root[data-sm-density] .sm-wrap .obs-px-select, :root[data-sm-density] .sm-wrap .obs-px-textarea { min-height: 44px; font-size: 16px; }',
		'  .sm-wrap .obs-fw-toggle::before { content: ""; position: absolute; inset: -13px -5px; }',
		'}',

		/* Reduced Motion */
		'@media (prefers-reduced-motion: reduce) {',
		'  .sm-wrap.obs-fullscreen::before { display: none; }',
		'  .sm-wrap .obs-icon-spin { animation: none !important; }',
		'  .sm-wrap *, .sm-wrap *::before, .sm-wrap *::after, .sm-wrap .sm-drawer *, .sm-wrap .obs-drawer *, .sm-wrap .sm-live-dot {',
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

return baseclass.extend({
	THEMES: THEMES,
	DEFAULT_THEME_ID: DEFAULT_THEME_ID,
	DENSITIES: DENSITIES,
	getThemeMeta: getThemeMeta,
	normalizeThemeId: normalizeThemeId,
	applyTheme: applyTheme,
	normalizeDensityId: normalizeDensityId,
	applyDensity: applyDensity,
	applyFullscreen: applyFullscreen,
	applyAnim: applyAnim,
	injectStyles: injectStyles
});
