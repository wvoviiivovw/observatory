'use strict';
'require baseclass';

var SVG_NS = 'http://www.w3.org/2000/svg';

var ICON_NODES = {
	search: [
		['circle', { cx: 11, cy: 11, r: 8 }],
		['line', { x1: 21, y1: 21, x2: 16.65, y2: 16.65 }]
	],
	refresh: [
		['polyline', { points: '23 4 23 10 17 10' }],
		['polyline', { points: '1 20 1 14 7 14' }],
		['path', { d: 'M20.49 9A9 9 0 0 0 5.64 5.64L1 10m22 4-4.64 4.36A9 9 0 0 1 3.51 15' }]
	],
	pause: [
		['rect', { x: 6, y: 4, width: 4, height: 16, rx: 1 }],
		['rect', { x: 14, y: 4, width: 4, height: 16, rx: 1 }]
	],
	play: [
		['polygon', { points: '5 3 19 12 5 21 5 3' }]
	],
	help: [
		['circle', { cx: 12, cy: 12, r: 10 }],
		['path', { d: 'M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3' }],
		['line', { x1: 12, y1: 17, x2: 12.01, y2: 17 }]
	],
	menu: [
		['line', { x1: 3, y1: 6, x2: 21, y2: 6 }],
		['line', { x1: 3, y1: 12, x2: 21, y2: 12 }],
		['line', { x1: 3, y1: 18, x2: 21, y2: 18 }]
	],
	fullscreen: [
		['path', { d: 'M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3' }]
	],
	close: [
		['line', { x1: 18, y1: 6, x2: 6, y2: 18 }],
		['line', { x1: 6, y1: 6, x2: 18, y2: 18 }]
	],
	settings: [
		['circle', { cx: 12, cy: 12, r: 3 }],
		['path', { d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z' }]
	],
	zap: [
		['polygon', { points: '13 2 3 14 12 14 11 22 21 10 12 10 13 2' }]
	],
	spinner: [
		['line', { x1: 12, y1: 2, x2: 12, y2: 6 }],
		['line', { x1: 12, y1: 18, x2: 12, y2: 22 }],
		['line', { x1: 4.93, y1: 4.93, x2: 7.76, y2: 7.76 }],
		['line', { x1: 16.24, y1: 16.24, x2: 19.07, y2: 19.07 }],
		['line', { x1: 2, y1: 12, x2: 6, y2: 12 }],
		['line', { x1: 18, y1: 12, x2: 22, y2: 12 }],
		['line', { x1: 4.93, y1: 19.07, x2: 7.76, y2: 16.24 }],
		['line', { x1: 16.24, y1: 7.76, x2: 19.07, y2: 4.93 }]
	],
	check: [
		['polyline', { points: '20 6 9 17 4 12' }]
	],
	alert: [
		['path', { d: 'M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z' }],
		['line', { x1: 12, y1: 9, x2: 12, y2: 13 }],
		['line', { x1: 12, y1: 17, x2: 12.01, y2: 17 }]
	],
	globe: [
		['circle', { cx: 12, cy: 12, r: 10 }],
		['line', { x1: 2, y1: 12, x2: 22, y2: 12 }],
		['path', { d: 'M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z' }]
	],
	expand: [
		['path', { d: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7' }]
	],
	plus: [
		['line', { x1: 12, y1: 5, x2: 12, y2: 19 }],
		['line', { x1: 5, y1: 12, x2: 19, y2: 12 }]
	],
	minus: [
		['line', { x1: 5, y1: 12, x2: 19, y2: 12 }]
	]
};

return baseclass.extend({
	svg: function(name, attrs) {
		if (!Object.prototype.hasOwnProperty.call(ICON_NODES, name))
			throw new Error('Unknown observatory icon: ' + name);

		var opts = attrs || {};
		var size = opts.size != null ? opts.size : 16;
		var el = document.createElementNS(SVG_NS, 'svg');
		var baseAttrs = {
			width: size,
			height: size,
			viewBox: '0 0 24 24',
			fill: 'none',
			stroke: 'currentColor',
			'stroke-width': 2,
			'stroke-linecap': 'round',
			'stroke-linejoin': 'round',
			'class': 'obs-icon' + (opts.class ? ' ' + opts.class : ''),
			focusable: 'false'
		};
		Object.keys(baseAttrs).forEach(function(key) {
			el.setAttribute(key, String(baseAttrs[key]));
		});

		if (opts.title != null && opts.title !== '') {
			el.setAttribute('role', 'img');
			el.setAttribute('aria-label', String(opts.title));
			var title = document.createElementNS(SVG_NS, 'title');
			title.textContent = String(opts.title);
			el.appendChild(title);
		} else {
			el.setAttribute('aria-hidden', 'true');
		}

		ICON_NODES[name].forEach(function(def) {
			var node = document.createElementNS(SVG_NS, def[0]);
			Object.keys(def[1]).forEach(function(key) {
				node.setAttribute(key, String(def[1][key]));
			});
			el.appendChild(node);
		});
		return el;
	}
});
