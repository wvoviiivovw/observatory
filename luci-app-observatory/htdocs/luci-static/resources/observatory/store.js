'use strict';
'require baseclass';

var VALID_OBS_RANGES = ['live', '1h', '24h', '7d'];
var VALID_TOPO_LAYOUTS = ['hier', 'radial'];
var VALID_UI_DENSITIES = ['normal', 'compact', 'dense'];
var VALID_UI_FONTS = ['inherit', 'mono'];
var VALID_UI_FONT_SIZES = ['sm', 'md', 'lg', 'xl'];
var VALID_UI_THEMES = ['openwrt'];

var DEFAULT_STATE = {
	obsRange: 'live',
	topoLayout: 'hier',
	obsFullscreen: false,
	obsAnim: true,
	showTicker: false,
	showAlerts: true,
	notifyAutoDismiss: true,
	dnsShowRouterUpstream: false,
	uiDensity: 'normal',
	uiFont: 'inherit',
	uiFontSize: 'md',
	uiAccent: 'auto',
	uiTheme: 'openwrt'
};

function normalizeUiDensity(val, fallback) {
	var s = String(val || '').trim().toLowerCase();
	if (VALID_UI_DENSITIES.indexOf(s) >= 0) return s;
	var fb = String(fallback || DEFAULT_STATE.uiDensity).trim().toLowerCase();
	return VALID_UI_DENSITIES.indexOf(fb) >= 0 ? fb : DEFAULT_STATE.uiDensity;
}

function normalizeUiFont(val, fallback) {
	var s = String(val || '').trim().toLowerCase();
	if (s === 'inter' || s === 'plex' || s === 'system') return 'inherit';
	if (VALID_UI_FONTS.indexOf(s) >= 0) return s;
	var fb = String(fallback || DEFAULT_STATE.uiFont).trim().toLowerCase();
	if (fb === 'inter' || fb === 'plex' || fb === 'system') return 'inherit';
	return VALID_UI_FONTS.indexOf(fb) >= 0 ? fb : DEFAULT_STATE.uiFont;
}

function normalizeUiFontSize(val, fallback) {
	var s = String(val || '').trim().toLowerCase();
	if (VALID_UI_FONT_SIZES.indexOf(s) >= 0) return s;
	var fb = String(fallback || DEFAULT_STATE.uiFontSize).trim().toLowerCase();
	return VALID_UI_FONT_SIZES.indexOf(fb) >= 0 ? fb : DEFAULT_STATE.uiFontSize;
}

function normalizeUiTheme() {
	return 'openwrt';
}

function normalizeUiAccent(val, fallback) {
	var s = String(val || '').trim().toLowerCase();
	if (!s || s === 'auto' || s === 'default' || s === 'theme' || s === 'openwrt') return 'auto';
	if (/^#[0-9a-f]{3}$/.test(s)) return '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
	if (/^#[0-9a-f]{6}$/.test(s)) return s;
	var fb = String(fallback || DEFAULT_STATE.uiAccent).trim().toLowerCase();
	return (/^#[0-9a-f]{6}$/.test(fb)) ? fb : 'auto';
}

function normalizeObsRange(val, fallback) {
	var s = String(val || '').trim();
	if (VALID_OBS_RANGES.indexOf(s) >= 0) return s;
	var fb = String(fallback || DEFAULT_STATE.obsRange).trim();
	return VALID_OBS_RANGES.indexOf(fb) >= 0 ? fb : DEFAULT_STATE.obsRange;
}

function normalizeTopoLayout(val, fallback) {
	var s = String(val || '').trim();
	if (VALID_TOPO_LAYOUTS.indexOf(s) >= 0) return s;
	var fb = String(fallback || DEFAULT_STATE.topoLayout).trim();
	return VALID_TOPO_LAYOUTS.indexOf(fb) >= 0 ? fb : DEFAULT_STATE.topoLayout;
}

function sameValue(a, b) {
	if (a === b) return true;
	return (a !== a && b !== b);
}

function getLocalStorage() {
	try {
		if (typeof window !== 'undefined' && window.localStorage)
			return window.localStorage;
	} catch (e) {}
	return null;
}

var defaultPersistRegistry = {
	charts: {
		storageKey: 'sm_dash_charts_v1',
		serialize: function(v) { return JSON.stringify(v || []); },
		deserialize: function(raw, fallback) {
			var parsed = JSON.parse(raw);
			return (Array.isArray(parsed) && parsed.length > 0) ? parsed : fallback;
		}
	},
	chartCols: {
		storageKey: 'sm_dash_cols_v1',
		serialize: function(v) { return String(v === 1 ? 1 : 2); },
		deserialize: function(raw, fallback) {
			return (raw === '1' || raw === '2') ? Number(raw) : fallback;
		}
	},
	chartTall: {
		storageKey: 'sm_dash_tall_v1',
		serialize: function(v) { return v ? '1' : '0'; },
		deserialize: function(raw) { return raw === '1'; }
	},
	topoTall: {
		storageKey: 'sm_topo_tall_v1',
		serialize: function(v) { return v ? '1' : '0'; },
		deserialize: function(raw) { return raw === '1'; }
	},
	ifaceVisibleCols: {
		storageKey: 'sm_iface_cols_v1',
		serialize: function(v) { return JSON.stringify(v || {}); },
		deserialize: function(raw, fallback) {
			var parsed = JSON.parse(raw);
			return (parsed && typeof parsed === 'object') ? parsed : fallback;
		}
	},
	ifaceSort: {
		storageKey: 'sm_iface_sort_v1',
		serialize: function(v) { return JSON.stringify(v || {}); },
		deserialize: function(raw, fallback) {
			var parsed = JSON.parse(raw);
			return (parsed && typeof parsed === 'object') ? parsed : fallback;
		}
	},
	chartSmoothAnim: {
		storageKey: 'sm_dash_smooth_v1',
		serialize: function(v) { return v ? '1' : '0'; },
		deserialize: function(raw, fallback) {
			if (raw === '0') return false;
			if (raw === '1') return true;
			return fallback !== undefined ? fallback : true;
		}
	},
	dashSvcMode: {
		storageKey: 'sm_dash_svc_mode_v1',
		serialize: function(v) { return String(v || 'bps'); },
		deserialize: function(raw, fallback) {
			return (raw === 'bps' || raw === 'bytes' || raw === 'flows') ? raw : (fallback || 'bps');
		}
	},
	dnsShowSummary: {
		storageKey: 'sm_dns_summary_v1',
		serialize: function(v) { return v ? '1' : '0'; },
		deserialize: function(raw, fallback) {
			if (raw === '0') return false;
			if (raw === '1') return true;
			return fallback !== undefined ? fallback : true;
		}
	},
	dnsShowRouterUpstream: {
		storageKey: 'sm_dns_router_upstream_v1',
		serialize: function(v) { return v ? '1' : '0'; },
		deserialize: function(raw, fallback) {
			if (raw === '1') return true;
			if (raw === '0') return false;
			return fallback !== undefined ? !!fallback : false;
		}
	},
	sankeyScale: {
		storageKey: 'sm_sankey_scale_v1',
		serialize: function(v) { return String(v || 'sqrt'); },
		deserialize: function(raw, fallback) {
			return (raw === 'linear' || raw === 'sqrt') ? raw : (fallback || 'sqrt');
		}
	},
	drawerWidth: {
		storageKey: 'sm_drawer_width',
		serialize: function(v) {
			var nw = Math.max(360, Math.min(960, Math.round(Number(v) || 480)));
			return String(nw);
		},
		deserialize: function(raw, fallback) {
			var n = Number(raw);
			return (isFinite(n) && n >= 360 && n <= 960) ? Math.round(n) : (fallback || 480);
		}
	},
	topoFlowRefreshMs: {
		storageKey: 'sm_topo_flow_refresh_ms_v1',
		serialize: function(v) { return String(Number(v) || 3000); },
		deserialize: function(raw, fallback) {
			var n = Number(raw);
			return ([3000, 5000, 10000].indexOf(n) >= 0) ? n : (fallback || 3000);
		}
	},
	pollMs: {
		storageKey: 'sm_poll_ms_v1',
		serialize: function(v) { return String(Number(v) || 2000); },
		deserialize: function(raw, fallback) {
			var n = Number(raw);
			return ([250, 500, 1000, 2000, 3000, 5000, 10000].indexOf(n) >= 0) ? n : (fallback || 2000);
		}
	},
	dashLayout: {
		storageKey: 'sm_dash_layout_v2',
		serialize: function(v) { return JSON.stringify(v || {}); },
		deserialize: function(raw, fallback) {
			var parsed = JSON.parse(raw);
			return (parsed && typeof parsed === 'object') ? parsed : fallback;
		}
	},
	uiTheme: {
		storageKey: 'sm_theme_v2',
		serialize: function(v) { return normalizeUiTheme(v, DEFAULT_STATE.uiTheme); },
		deserialize: function(raw, fallback) { return normalizeUiTheme(raw, fallback); }
	},
	uiDensity: {
		storageKey: 'sm_ui_density_v1',
		serialize: function(v) { return normalizeUiDensity(v, DEFAULT_STATE.uiDensity); },
		deserialize: function(raw, fallback) { return normalizeUiDensity(raw, fallback); }
	},
	uiFont: {
		storageKey: 'sm_ui_font_v2',
		serialize: function(v) { return normalizeUiFont(v, DEFAULT_STATE.uiFont); },
		deserialize: function(raw, fallback) { return normalizeUiFont(raw, fallback); }
	},
	uiFontSize: {
		storageKey: 'sm_ui_font_size_v1',
		serialize: function(v) { return normalizeUiFontSize(v, DEFAULT_STATE.uiFontSize); },
		deserialize: function(raw, fallback) { return normalizeUiFontSize(raw, fallback); }
	},
	uiAccent: {
		storageKey: 'sm_ui_accent_v1',
		serialize: function(v) { return normalizeUiAccent(v, DEFAULT_STATE.uiAccent); },
		deserialize: function(raw, fallback) { return normalizeUiAccent(raw, fallback); }
	},
	notifyAutoDismiss: {
		storageKey: 'sm_notify_auto_v1',
		serialize: function(v) { return v === false ? '0' : '1'; },
		deserialize: function(raw) { return raw !== '0'; }
	},
	obsFullscreen: {
		storageKey: 'obs_fullscreen_v1',
		serialize: function() { return '0'; },
		deserialize: function() { return false; }
	},
	obsAnim: {
		storageKey: 'obs_anim_v1',
		serialize: function(v) { return v === false ? '0' : '1'; },
		deserialize: function(raw) { return raw !== '0'; }
	},
	showTicker: {
		storageKey: 'sm_show_ticker_v2',
		serialize: function(v) { return v ? '1' : '0'; },
		deserialize: function(raw) { return raw === '1'; }
	},
	showAlerts: {
		storageKey: 'sm_show_alerts_v1',
		serialize: function(v) { return v === false ? '0' : '1'; },
		deserialize: function(raw) { return raw !== '0'; }
	},
	obsRange: {
		storageKey: 'obs_range_v1',
		serialize: function(v) { return normalizeObsRange(v, DEFAULT_STATE.obsRange); },
		deserialize: function(raw, fallback) { return normalizeObsRange(raw, fallback); }
	},
	topoLayout: {
		storageKey: 'obs_topo_layout_v1',
		serialize: function(v) { return normalizeTopoLayout(v, DEFAULT_STATE.topoLayout); },
		deserialize: function(raw, fallback) { return normalizeTopoLayout(raw, fallback); }
	}
};

function createStore(initialState, customRegistry) {
	var raw = (initialState && typeof initialState === 'object') ? initialState : {};
	var registry = Object.assign({}, defaultPersistRegistry, customRegistry || {});
	var listenersByKey = {};
	var wildcardListeners = [];
	var notifyingKeys = {};
	var stateProxy = null;

	function notifyKey(key, newVal, oldVal) {
		if (notifyingKeys[key]) return;
		notifyingKeys[key] = true;
		try {
			var keyList = listenersByKey[key] ? listenersByKey[key].slice() : [];
			for (var i = 0; i < keyList.length; i++) {
				try {
					keyList[i](newVal, oldVal, key, stateProxy);
				} catch (e) {}
			}
			if (wildcardListeners.length > 0) {
				var wildList = wildcardListeners.slice();
				for (var j = 0; j < wildList.length; j++) {
					try {
						wildList[j](newVal, oldVal, key, stateProxy);
					} catch (e) {}
				}
			}
		} finally {
			notifyingKeys[key] = false;
		}
	}

	if (typeof Proxy !== 'undefined') {
		stateProxy = new Proxy(raw, {
			get: function(target, prop) {
				return target[prop];
			},
			set: function(target, prop, value) {
				var prev = target[prop];
				if (sameValue(prev, value)) {
					target[prop] = value;
					return true;
				}
				target[prop] = value;
				notifyKey(String(prop), value, prev);
				return true;
			},
			deleteProperty: function(target, prop) {
				if (!Object.prototype.hasOwnProperty.call(target, prop))
					return true;
				var prev = target[prop];
				delete target[prop];
				notifyKey(String(prop), undefined, prev);
				return true;
			}
		});
	} else {
		stateProxy = raw;
	}

	function get(key, fallback) {
		if (key === undefined || key === null) return raw;
		return raw[key] !== undefined ? raw[key] : fallback;
	}

	function set(key, value) {
		if (!key) return value;
		var prev = raw[key];
		if (sameValue(prev, value)) {
			raw[key] = value;
			return value;
		}
		if (stateProxy !== raw) {
			stateProxy[key] = value;
		} else {
			raw[key] = value;
			notifyKey(String(key), value, prev);
		}
		return value;
	}

	function patch(partial) {
		if (!partial || typeof partial !== 'object') return stateProxy;
		var keys = Object.keys(partial);
		var changed = [];
		for (var i = 0; i < keys.length; i++) {
			var k = keys[i];
			var nextVal = partial[k];
			var prevVal = raw[k];
			if (!sameValue(prevVal, nextVal)) {
				raw[k] = nextVal;
				changed.push({ key: k, next: nextVal, prev: prevVal });
			}
		}
		for (var j = 0; j < changed.length; j++) {
			notifyKey(changed[j].key, changed[j].next, changed[j].prev);
		}
		return stateProxy;
	}

	function subscribe(keysOrArray, fn) {
		var callback = fn;
		var keys = keysOrArray;
		if (typeof keysOrArray === 'function') {
			callback = keysOrArray;
			keys = '*';
		}
		if (typeof callback !== 'function') {
			return function() {};
		}
		if (keys === '*' || keys === null || keys === undefined) {
			wildcardListeners.push(callback);
			return function unsubscribeWildcard() {
				var idx = wildcardListeners.indexOf(callback);
				if (idx >= 0) wildcardListeners.splice(idx, 1);
			};
		}
		var keyArr = Array.isArray(keys) ? keys : [String(keys)];
		var cleanKeys = [];
		for (var i = 0; i < keyArr.length; i++) {
			var k = String(keyArr[i] || '');
			if (!k || cleanKeys.indexOf(k) >= 0) continue;
			cleanKeys.push(k);
			if (!listenersByKey[k]) listenersByKey[k] = [];
			listenersByKey[k].push(callback);
		}
		return function unsubscribeKeys() {
			for (var j = 0; j < cleanKeys.length; j++) {
				var ck = cleanKeys[j];
				var list = listenersByKey[ck];
				if (!list) continue;
				var idx = list.indexOf(callback);
				if (idx >= 0) list.splice(idx, 1);
			}
		};
	}

	function persist(keyOrStorageKey, customVal) {
		var ls = getLocalStorage();
		if (!ls || !keyOrStorageKey) return false;
		try {
			var desc = registry[keyOrStorageKey];
			if (desc && desc.storageKey) {
				var valToSave = (customVal !== undefined) ? customVal : raw[keyOrStorageKey];
				var serialized = (typeof desc.serialize === 'function')
					? desc.serialize(valToSave)
					: (typeof valToSave === 'string' ? valToSave : JSON.stringify(valToSave));
				ls.setItem(desc.storageKey, serialized);
				return true;
			}
			var rawVal = (customVal !== undefined) ? customVal : raw[keyOrStorageKey];
			if (rawVal === undefined) return false;
			var strVal = (typeof rawVal === 'string') ? rawVal : JSON.stringify(rawVal);
			ls.setItem(String(keyOrStorageKey), strVal);
			return true;
		} catch (e) {
			return false;
		}
	}

	function loadPersisted(keyOrStorageKey, fallbackVal, parserFn) {
		var ls = getLocalStorage();
		if (!keyOrStorageKey) {
			var loadedAll = {};
			if (!ls) return loadedAll;
			Object.keys(registry).forEach(function(regKey) {
				var d = registry[regKey];
				if (!d || !d.storageKey) return;
				try {
					var rawItem = ls.getItem(d.storageKey);
					if (rawItem !== null && rawItem !== undefined) {
						var val = (typeof d.deserialize === 'function')
							? d.deserialize(rawItem, raw[regKey])
							: rawItem;
						if (val !== undefined) {
							loadedAll[regKey] = val;
						}
					}
				} catch (e) {}
			});
			return loadedAll;
		}
		if (!ls) return fallbackVal;
		try {
			var desc = registry[keyOrStorageKey];
			var storageKey = (desc && desc.storageKey) ? desc.storageKey : String(keyOrStorageKey);
			var rawStr = ls.getItem(storageKey);
			if (rawStr === null || rawStr === undefined)
				return fallbackVal;
			if (typeof parserFn === 'function') {
				var parsedCustom = parserFn(rawStr, fallbackVal);
				return parsedCustom !== undefined ? parsedCustom : fallbackVal;
			}
			if (desc && typeof desc.deserialize === 'function') {
				var parsedDesc = desc.deserialize(rawStr, fallbackVal);
				return parsedDesc !== undefined ? parsedDesc : fallbackVal;
			}
			return rawStr;
		} catch (e) {
			return fallbackVal;
		}
	}

	if (raw.obsRange === undefined) {
		raw.obsRange = loadPersisted('obsRange', DEFAULT_STATE.obsRange);
	} else {
		raw.obsRange = normalizeObsRange(raw.obsRange, DEFAULT_STATE.obsRange);
	}
	if (raw.topoLayout === undefined) {
		raw.topoLayout = loadPersisted('topoLayout', DEFAULT_STATE.topoLayout);
	} else {
		raw.topoLayout = normalizeTopoLayout(raw.topoLayout, DEFAULT_STATE.topoLayout);
	}
	if (raw.showTicker === undefined) {
		raw.showTicker = loadPersisted('showTicker', DEFAULT_STATE.showTicker);
	} else {
		raw.showTicker = raw.showTicker !== false;
	}
	if (raw.showAlerts === undefined) {
		raw.showAlerts = loadPersisted('showAlerts', DEFAULT_STATE.showAlerts);
	} else {
		raw.showAlerts = raw.showAlerts !== false;
	}
	if (raw.notifyAutoDismiss === undefined) {
		raw.notifyAutoDismiss = loadPersisted('notifyAutoDismiss', DEFAULT_STATE.notifyAutoDismiss);
	} else {
		raw.notifyAutoDismiss = raw.notifyAutoDismiss !== false;
	}
	if (raw.uiFont === undefined) {
		raw.uiFont = loadPersisted('uiFont', DEFAULT_STATE.uiFont);
	} else {
		raw.uiFont = normalizeUiFont(raw.uiFont, DEFAULT_STATE.uiFont);
	}
	if (raw.uiFontSize === undefined) {
		raw.uiFontSize = loadPersisted('uiFontSize', DEFAULT_STATE.uiFontSize);
	} else {
		raw.uiFontSize = normalizeUiFontSize(raw.uiFontSize, DEFAULT_STATE.uiFontSize);
	}
	if (raw.uiAccent === undefined) {
		raw.uiAccent = loadPersisted('uiAccent', DEFAULT_STATE.uiAccent);
	} else {
		raw.uiAccent = normalizeUiAccent(raw.uiAccent, DEFAULT_STATE.uiAccent);
	}
	if (raw.dnsShowRouterUpstream === undefined) {
		raw.dnsShowRouterUpstream = loadPersisted('dnsShowRouterUpstream', DEFAULT_STATE.dnsShowRouterUpstream);
	} else {
		raw.dnsShowRouterUpstream = !!raw.dnsShowRouterUpstream;
	}
	if (raw.uiTheme === undefined) {
		raw.uiTheme = loadPersisted('uiTheme', DEFAULT_STATE.uiTheme);
	} else {
		raw.uiTheme = normalizeUiTheme(raw.uiTheme, DEFAULT_STATE.uiTheme);
	}
	raw.obsFullscreen = false;

	return {
		state: stateProxy,
		raw: raw,
		get: get,
		set: set,
		patch: patch,
		subscribe: subscribe,
		persist: persist,
		loadPersisted: loadPersisted,
		persistRegistry: registry
	};
}

return baseclass.extend({
	DEFAULT_STATE: DEFAULT_STATE,
	VALID_OBS_RANGES: VALID_OBS_RANGES,
	VALID_TOPO_LAYOUTS: VALID_TOPO_LAYOUTS,
	VALID_UI_DENSITIES: VALID_UI_DENSITIES,
	VALID_UI_FONTS: VALID_UI_FONTS,
	VALID_UI_FONT_SIZES: VALID_UI_FONT_SIZES,
	VALID_UI_THEMES: VALID_UI_THEMES,
	normalizeUiAccent: normalizeUiAccent,
	createStore: createStore,
	persistRegistry: defaultPersistRegistry
});
