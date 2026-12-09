'use strict';
'require baseclass';
'require ui';
'require observatory.truba_api as truba_api';
'require observatory.utils as utils';
'require observatory.icons as icons';
'require observatory.proxy_geo_ui as proxy_geo_ui';

function toArray(val) {
	if (Array.isArray(val))
		return val.map(function(x) { return String(x == null ? '' : x).trim(); }).filter(Boolean);
	if (val == null || val === '') return [];
	return String(val).split(/[\n,;\s]+/).map(function(x) { return x.trim(); }).filter(Boolean);
}

function unique(list) {
	var seen = {};
	return (list || []).filter(function(x) {
		if (!x || seen[x]) return false;
		seen[x] = true;
		return true;
	});
}

function idOf(item) {
	return item && (item.id || item['.name'] || item.tag || '') || '';
}

function enabledOf(item) {
	return item && item.enabled !== '0' && item.enabled !== false && item.enabled !== 0;
}

function errorText(res, fallback) {
	if (res && (res.error || res.message)) return String(res.error || res.message);
	return fallback || 'Некорректный ответ RPC';
}

function notifyError(prefix, err, helpers) {
	var msg = String((err && (err.detail || err.message)) || err || 'неизвестная ошибка');
	if (helpers && typeof helpers.notifyActionError === 'function') {
		helpers.notifyActionError(prefix, msg);
		return;
	}
	var nodes = [E('p', { 'style': 'margin:0 0 6px;' }, prefix + ': ' + msg)];
	if (helpers && (typeof helpers.openPanelLogs === 'function' || typeof helpers.switchProxySubTab === 'function')) {
		nodes.push(E('button', {
			'type': 'button',
			'class': 'btn cbi-button',
			'style': 'margin-top:4px;',
			'click': function() {
				if (typeof helpers.openPanelLogs === 'function') helpers.openPanelLogs();
				else if (typeof helpers.switchProxySubTab === 'function') helpers.switchProxySubTab('logs');
			}
		}, 'Открыть логи панели'));
	}
	ui.addNotification(null, E('div', {}, nodes), 'danger');
}

function refreshConfig(helpers) {
	if (helpers && typeof helpers.fetchTrubaConfig === 'function')
		return Promise.resolve(helpers.fetchTrubaConfig(true, { forceRender: true }));
	return Promise.resolve(null);
}

function renderPanel(helpers) {
	if (helpers && typeof helpers.renderSubTabPanel === 'function') helpers.renderSubTabPanel();
}

function inputEl(opts) {
	opts = opts || {};
	return E('input', {
		'type': opts.type || 'text',
		'class': 'xui-inp xui-input obs-inp' + (opts.mono ? ' obs-mono' : ''),
		'placeholder': opts.placeholder || '',
		'value': opts.value == null ? '' : opts.value,
		'style': opts.style || null,
		'id': opts.id || null,
		'data-focus-key': opts.focusKey || null,
		'maxlength': opts.maxlength || null
	});
}

function selectEl(options, value, style) {
	var sel = E('select', { 'class': 'xui-select obs-inp', 'style': style || null }, options.map(function(o) {
		return E('option', { 'value': o.value }, o.label);
	}));
	if (value != null) sel.value = String(value);
	return sel;
}

function setSwitchState(btn, checked) {
	btn._smChecked = !!checked;
	btn.setAttribute('aria-pressed', checked ? 'true' : 'false');
	var label = btn.querySelector('.lbl');
	if (label) label.textContent = checked ? 'Вкл' : 'Выкл';
}

function makeSwitch(checked, onChange) {
	var btn = E('button', {
		'type': 'button',
		'class': 'xui-switch',
		'aria-label': 'Включить или отключить',
		'aria-pressed': checked ? 'true' : 'false'
	});
	btn._smChecked = !!checked;
	btn.addEventListener('click', function(ev) {
		ev.stopPropagation();
		var next = !btn._smChecked;
		setSwitchState(btn, next);
		if (typeof onChange === 'function') onChange(next, btn);
	});
	return btn;
}

function copyThemeAttrs(el) {
	if (!el || typeof document === 'undefined') return;
	var sourceEl = document.querySelector('.sm-wrap') || document.documentElement;
	var rootEl = document.documentElement;
	if (!sourceEl || typeof sourceEl.getAttribute !== 'function') return;
	['data-sm-theme', 'data-sm-mode', 'data-sm-density', 'data-sm-font', 'data-sm-font-size'].forEach(function(attr) {
		var val = sourceEl.getAttribute(attr) || (rootEl && rootEl.getAttribute(attr));
		if (val) el.setAttribute(attr, val);
	});
}

function mountModal(title, bodyEl, footerEl, wide) {
	var backdrop = E('div', { 'class': 'xui-modal-backdrop' });
	copyThemeAttrs(backdrop);
	var modal = E('section', {
		'class': 'xui-modal' + (wide ? ' wide' : ''),
		'role': 'dialog',
		'aria-modal': 'true',
		'aria-label': title
	});
	var closeBtn = E('button', {
		'type': 'button', 'class': 'xui-icon-btn', 'aria-label': 'Закрыть',
		'click': function() { close(); }
	}, icons.svg('close', { size: 17 }));
	modal.appendChild(E('div', { 'class': 'xui-modal-head' }, [E('strong', {}, title), closeBtn]));
	modal.appendChild(E('div', { 'class': 'xui-modal-body' }, bodyEl));
	if (footerEl) modal.appendChild(E('div', { 'class': 'xui-modal-foot' }, footerEl));
	backdrop.appendChild(modal);
	var mount = document.querySelector('.sm-wrap');
	var ownedMount = null;
	if (!mount) {
		ownedMount = E('div', { 'class': 'sm-wrap' });
		copyThemeAttrs(ownedMount);
		document.body.appendChild(ownedMount);
		mount = ownedMount;
	}
	mount.appendChild(backdrop);
	function onKey(ev) {
		if (ev.key === 'Escape') {
			var all = document.querySelectorAll('.xui-modal-backdrop');
			if (all.length && all[all.length - 1] !== backdrop) return;
			ev.preventDefault();
			close();
		}
	}
	document.addEventListener('keydown', onKey);
	backdrop.addEventListener('click', function(ev) { if (ev.target === backdrop) close(); });
	var closed = false;
	function close() {
		if (closed) return;
		closed = true;
		document.removeEventListener('keydown', onKey);
		if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
		if (ownedMount && ownedMount.parentNode) ownedMount.parentNode.removeChild(ownedMount);
	}
	return { backdrop: backdrop, modal: modal, close: close };
}

function getActiveDropdownClose() {
	return (typeof window !== 'undefined' && typeof window._xuiActiveDropdownClose === 'function')
		? window._xuiActiveDropdownClose : null;
}

function setActiveDropdownClose(fn) {
	if (typeof window !== 'undefined') window._xuiActiveDropdownClose = fn || null;
}

function buildDropdown(triggerContent, items, opts) {
	opts = opts || {};
	var wrap = E('div', { 'class': 'xui-dropdown' });
	var trigger = E('button', {
		'type': 'button',
		'class': opts.className || 'xui-btn ghost sm',
		'aria-haspopup': 'menu',
		'aria-expanded': 'false',
		'title': opts.title || null
	}, triggerContent);
	var portal = null;
	var isOpen = false;
	var docMouseDownHandler = null;
	var docClickHandler = null;
	var keyHandler = null;
	var scrollResizeHandler = null;

	function cleanupListeners() {
		if (docMouseDownHandler) {
			document.removeEventListener('mousedown', docMouseDownHandler, true);
			docMouseDownHandler = null;
		}
		if (docClickHandler) {
			document.removeEventListener('click', docClickHandler, true);
			docClickHandler = null;
		}
		if (keyHandler) {
			document.removeEventListener('keydown', keyHandler, true);
			keyHandler = null;
		}
		if (scrollResizeHandler) {
			window.removeEventListener('resize', scrollResizeHandler);
			window.removeEventListener('scroll', scrollResizeHandler, true);
			scrollResizeHandler = null;
		}
	}

	function close() {
		if (!isOpen && !portal) return;
		isOpen = false;
		cleanupListeners();
		if (portal && portal.parentNode) portal.parentNode.removeChild(portal);
		portal = null;
		trigger.setAttribute('aria-expanded', 'false');
		if (getActiveDropdownClose() === close) setActiveDropdownClose(null);
	}

	function buildPortalMenu() {
		var menu = E('div', {
			'class': 'xui-dropdown-menu xui-dropdown-portal' + (opts.right ? ' right' : ''),
			'role': 'menu',
			'style': 'position:fixed;z-index:1200;margin:0;left:0;top:0;right:auto;bottom:auto;'
		});
		copyThemeAttrs(menu);
		items.forEach(function(item) {
			if (!item) return;
			if (item.sep) {
				menu.appendChild(E('div', { 'class': 'xui-dropdown-sep' }));
				return;
			}
			menu.appendChild(E('button', {
				'type': 'button',
				'class': 'xui-dropdown-item' + (item.danger ? ' danger' : ''),
				'role': 'menuitem',
				'disabled': item.disabled ? 'disabled' : null,
				'click': function(ev) {
					ev.stopPropagation();
					close();
					if (typeof item.onClick === 'function') item.onClick();
				}
			}, item.label));
		});
		return menu;
	}

	function positionPortal(menu) {
		var rect = trigger.getBoundingClientRect();
		var menuRect = menu.getBoundingClientRect();
		var menuW = menuRect.width || menu.offsetWidth || 220;
		var menuH = menuRect.height || menu.offsetHeight || 160;
		var top = rect.bottom + 4;
		if (rect.bottom + menuH + 12 > window.innerHeight) {
			if (rect.top - menuH - 4 >= 8) top = rect.top - menuH - 4;
			else top = Math.max(8, window.innerHeight - menuH - 8);
		}
		var left = opts.right ? (rect.right - menuW) : rect.left;
		left = Math.max(8, Math.min(left, window.innerWidth - menuW - 8));
		menu.style.left = Math.round(left) + 'px';
		menu.style.top = Math.round(top) + 'px';
	}

	trigger.addEventListener('click', function(ev) {
		ev.stopPropagation();
		if (isOpen) {
			close();
			return;
		}
		var prevClose = getActiveDropdownClose();
		if (typeof prevClose === 'function') prevClose();
		portal = buildPortalMenu();
		portal.style.visibility = 'hidden';
		document.body.appendChild(portal);
		positionPortal(portal);
		portal.style.visibility = '';
		isOpen = true;
		setActiveDropdownClose(close);
		trigger.setAttribute('aria-expanded', 'true');

		docMouseDownHandler = function(e) {
			if (!trigger.isConnected) { close(); return; }
			if (portal && (portal.contains(e.target) || trigger.contains(e.target))) return;
			close();
		};
		docClickHandler = function(e) {
			if (!trigger.isConnected) { close(); return; }
			if (portal && (portal.contains(e.target) || trigger.contains(e.target))) return;
			close();
		};
		keyHandler = function(e) {
			if (e.key === 'Escape') {
				e.stopPropagation();
				close();
			}
		};
		scrollResizeHandler = function(ev) {
			if (ev && ev.type === 'scroll' && ev.target && portal &&
				(ev.target === portal || (portal.contains && portal.contains(ev.target)))) {
				return;
			}
			close();
		};
		setTimeout(function() {
			if (!isOpen) return;
			document.addEventListener('mousedown', docMouseDownHandler, true);
			document.addEventListener('click', docClickHandler, true);
			document.addEventListener('keydown', keyHandler, true);
			window.addEventListener('resize', scrollResizeHandler);
			window.addEventListener('scroll', scrollResizeHandler, true);
		}, 0);
	});

	wrap.appendChild(trigger);
	return wrap;
}

function outboundEntries(cfg, includeGroups) {
	var result = [];
	(Array.isArray(cfg.outbounds) ? cfg.outbounds : []).forEach(function(o) {
		var id = idOf(o);
		if (!id) return;
		var type = String(o.type || 'node').toLowerCase();
		var isGroup = type === 'urltest' || type === 'selector';
		if (isGroup !== !!includeGroups) return;
		result.push({ value: id, label: (o.name || id) + ' · ' + type, type: type });
	});
	if (includeGroups) {
		(Array.isArray(cfg.subscriptions) ? cfg.subscriptions : []).forEach(function(s) {
			if (idOf(s)) result.push({ value: idOf(s), label: 'Подписка: ' + (s.name || idOf(s)), type: 'subscription' });
		});
	} else {
		(Array.isArray(cfg.subscriptions) ? cfg.subscriptions : []).forEach(function(sub) {
			var subId = idOf(sub);
			var subName = (sub && (sub.name || subId)) || 'Подписка';
			(sub && Array.isArray(sub.nodes) ? sub.nodes : []).forEach(function(node, idx) {
				if (!node) return;
				var ref = node.ref || ('subnode:' + subId + ':' + idx);
				var tag = node.tag || node.name || ('node-' + (idx + 1));
				var type = node.type || 'node';
				result.push({ value: ref, label: tag + ' · ' + type + ' (' + subName + ')', type: type });
			});
		});
		(Array.isArray(cfg.system_interfaces) ? cfg.system_interfaces : []).forEach(function(iface) {
			if (!iface || iface.kind !== 'vpn') return;
			var dev = iface.device || iface.name || iface.dev;
			if (!dev) return;
			var proto = iface.proto || iface.type || 'vpn';
			var isUp = iface.up === true || iface.up === 1 || iface.up === '1' || iface.state === 'up';
			result.push({
				value: 'iface:' + dev,
				label: dev + ' · ' + proto + ' (' + (isUp ? 'активен' : 'выкл') + ')',
				type: proto
			});
		});
	}
	return result;
}

function findOutbound(cfg, ref) {
	var all = (Array.isArray(cfg.outbounds) ? cfg.outbounds : []).concat(Array.isArray(cfg.subscriptions) ? cfg.subscriptions : []);
	return all.filter(function(o) { return idOf(o) === ref; })[0] || null;
}

function findSubNode(cfg, ref) {
	if (!ref || String(ref).indexOf('subnode:') !== 0) return null;
	var subs = Array.isArray(cfg.subscriptions) ? cfg.subscriptions : [];
	for (var i = 0; i < subs.length; i++) {
		var sub = subs[i];
		var subId = idOf(sub);
		var nodes = (sub && Array.isArray(sub.nodes)) ? sub.nodes : [];
		for (var j = 0; j < nodes.length; j++) {
			var node = nodes[j];
			if (!node) continue;
			var nodeRef = node.ref || ('subnode:' + subId + ':' + j);
			if (nodeRef === ref) return { sub: sub, node: node, idx: j };
		}
	}
	return null;
}

function isBalancerRef(cfg, ref) {
	if (!ref) return false;
	var s = String(ref);
	if (s.indexOf('subnode:') === 0 || s.indexOf('iface:') === 0) return false;
	var found = findOutbound(cfg, s);
	if (found && cfg.subscriptions && cfg.subscriptions.indexOf(found) >= 0) return true;
	var type = String((found || {}).type || '').toLowerCase();
	return type === 'urltest' || type === 'selector';
}

function resolveBalancer(cfg, section) {
	if (section && section.balancer_ref) return section.balancer_ref;
	var outRef = section && section.outbound_ref;
	if (!outRef || String(outRef).indexOf('subnode:') === 0 || String(outRef).indexOf('iface:') === 0) return '';
	return isBalancerRef(cfg, outRef) ? outRef : '';
}

function resolveOutboundLabel(cfg, ref) {
	if (!ref) return '—';
	var s = String(ref);
	if (s === 'direct') return 'direct';
	if (s === 'block' || s === 'reject') return 'block';
	if (s.indexOf('iface:') === 0) return s.slice(6) + ' (VPN)';
	if (s.indexOf('subnode:') === 0) {
		var matched = findSubNode(cfg, s);
		if (matched && matched.node) return matched.node.tag || matched.node.name || s;
		var parts = s.split(':');
		var subId = parts[1] || '';
		var idx = parts[2];
		var sub = (Array.isArray(cfg.subscriptions) ? cfg.subscriptions : []).filter(function(x) { return idOf(x) === subId; })[0];
		if (sub) return (sub.name || subId) + (idx != null ? (' #' + (Number(idx) + 1)) : '');
		return s;
	}
	var found = findOutbound(cfg, s);
	return found ? (found.name || s) : s;
}

function customRulesetName(cfg, id) {
	var list = (cfg && Array.isArray(cfg.custom_rulesets)) ? cfg.custom_rulesets : [];
	var found = list.filter(function(c) { return idOf(c) === id; })[0];
	return found ? (found.name || id) : id;
}

function buildOutboundSelect(cfg, selectedValue) {
	var sel = E('select', { 'class': 'xui-select obs-inp', 'style': 'width:100%;' });
	var seenValues = {};
	function addOption(parent, value, label) {
		var val = String(value);
		seenValues[val] = true;
		var opt = E('option', { 'value': val }, label);
		if (val === String(selectedValue || '')) opt.selected = true;
		parent.appendChild(opt);
	}
	function addGroup(label, items) {
		if (!items.length) return;
		var grp = E('optgroup', { 'label': label });
		items.forEach(function(item) { addOption(grp, item.value, item.label); });
		sel.appendChild(grp);
	}

	addOption(sel, '', '(не выбран)');
	addGroup('Базовые', [
		{ value: 'direct', label: 'direct' },
		{ value: 'block', label: 'blocked' }
	]);

	var userOutbounds = (Array.isArray(cfg.outbounds) ? cfg.outbounds : []).filter(function(o) {
		var id = idOf(o);
		if (!id) return false;
		var type = String(o.type || 'node').toLowerCase();
		return type !== 'selector' && type !== 'urltest';
	}).map(function(o) {
		var id = idOf(o);
		var type = String(o.type || 'node').toLowerCase();
		return { value: id, label: (o.name || id) + ' · ' + type };
	});
	addGroup('Исходящие', userOutbounds);

	var subNodes = [];
	(Array.isArray(cfg.subscriptions) ? cfg.subscriptions : []).forEach(function(sub) {
		var subId = idOf(sub);
		var subName = (sub && (sub.name || subId)) || 'Подписка';
		var nodes = (sub && Array.isArray(sub.nodes)) ? sub.nodes : [];
		nodes.forEach(function(node, idx) {
			if (!node) return;
			var ref = node.ref || ('subnode:' + subId + ':' + idx);
			var tag = node.tag || node.name || ('node-' + (idx + 1));
			var type = node.type || 'node';
			subNodes.push({ value: ref, label: tag + ' · ' + type + ' (' + subName + ')' });
		});
	});
	addGroup('Из подписок', subNodes);

	var vpnIfaces = (Array.isArray(cfg.system_interfaces) ? cfg.system_interfaces : []).filter(function(iface) {
		return iface && iface.kind === 'vpn' && (iface.device || iface.name || iface.dev);
	}).map(function(iface) {
		var dev = iface.device || iface.name || iface.dev;
		var proto = iface.proto || iface.type || 'vpn';
		var isUp = iface.up === true || iface.up === 1 || iface.up === '1' || iface.state === 'up';
		return {
			value: 'iface:' + dev,
			label: dev + ' · ' + proto + ' (' + (isUp ? 'активен' : 'выкл') + ')'
		};
	});
	addGroup('Системные VPN-интерфейсы', vpnIfaces);

	var curVal = String(selectedValue || '');
	if (curVal && !seenValues[curVal]) {
		addGroup('Сохранённое значение', [{ value: curVal, label: resolveOutboundLabel(cfg, curVal) }]);
	}
	sel.value = curVal;
	return sel;
}

function buildBalancerSelect(cfg, selectedValue) {
	var sel = E('select', { 'class': 'xui-select obs-inp', 'style': 'width:100%;' });
	var seenValues = {};
	function addOption(parent, value, label) {
		var val = String(value);
		seenValues[val] = true;
		var opt = E('option', { 'value': val }, label);
		if (val === String(selectedValue || '')) opt.selected = true;
		parent.appendChild(opt);
	}
	function addGroup(label, items) {
		if (!items.length) return;
		var grp = E('optgroup', { 'label': label });
		items.forEach(function(item) { addOption(grp, item.value, item.label); });
		sel.appendChild(grp);
	}

	addOption(sel, '', '(не выбран)');
	var balGroups = (Array.isArray(cfg.outbounds) ? cfg.outbounds : []).filter(function(o) {
		var id = idOf(o);
		if (!id) return false;
		var type = String(o.type || '').toLowerCase();
		return type === 'selector' || type === 'urltest';
	}).map(function(o) {
		var id = idOf(o);
		var type = String(o.type || '').toLowerCase();
		return { value: id, label: (o.name || id) + ' · ' + type };
	});
	addGroup('Группы балансировки', balGroups);

	var subGroups = (Array.isArray(cfg.subscriptions) ? cfg.subscriptions : []).filter(function(s) {
		return !!idOf(s);
	}).map(function(s) {
		var id = idOf(s);
		return { value: id, label: 'Подписка: ' + (s.name || id) };
	});
	addGroup('Группы подписок (автовыбор)', subGroups);

	var curVal = String(selectedValue || '');
	if (curVal && !seenValues[curVal]) {
		addGroup('Сохранённое значение', [{ value: curVal, label: resolveOutboundLabel(cfg, curVal) }]);
	}
	sel.value = curVal;
	return sel;
}

function formRow(label, control, full) {
	return E('div', { 'class': 'xui-form-row' + (full ? ' full align-top' : '') }, [
		E('label', { 'class': 'xui-form-label' }, label),
		E('div', { 'class': 'xui-form-ctrl' }, control)
	]);
}

function lanClients(ctx) {
	var state = (ctx && ctx.state) || {};
	return state.snapshot && Array.isArray(state.snapshot.clients) ? state.snapshot.clients : [];
}

function extractDomainHost(val) {
	var s = String(val || '').trim();
	s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
	s = s.split(/[/?#]/)[0];
	s = s.replace(/^[^@]+@/, '');
	s = s.replace(/:\d+$/, '');
	return s.trim();
}

var DOMAIN_CLASSIFIERS = [
	{ value: 'domain', label: 'Домен (поддомены)', placeholder: 'youtube.com' },
	{ value: 'full', label: 'Точный (full:)', placeholder: 'api.example.com' },
	{ value: 'keyword', label: 'Ключевое слово (keyword:)', placeholder: 'bunkr' },
	{ value: 'zone', label: 'Зона / TLD (.ru)', placeholder: 'de' },
	{ value: 'wildcard', label: 'Поддомены (*.)', placeholder: 'google.com' },
	{ value: 'regexp', label: 'Регулярка (regexp:)', placeholder: '^ads\\..*' },
	{ value: 'geosite', label: 'Geosite (geosite:)', placeholder: 'youtube' }
];

function normalizeDomainQuickToken(kind, raw) {
	var s = String(raw || '').trim();
	if (!s) return '';
	if (kind === 'regexp') {
		s = s.replace(/^regex(?:p)?:/i, '').trim();
		return s ? ('regexp:' + s) : '';
	}
	if (kind === 'keyword') {
		s = s.replace(/^keyword:/i, '').trim();
		return s ? ('keyword:' + s) : '';
	}
	if (kind === 'geosite') {
		s = s.replace(/^geosite:/i, '').trim();
		return s ? ('geosite:' + s) : '';
	}
	if (kind === 'zone') {
		s = s.replace(/^zone:/i, '').trim();
		if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || s.indexOf('/') >= 0) s = extractDomainHost(s);
		s = s.replace(/^(?:\*\.|\.+)/, '').replace(/\.+$/, '').trim();
		return s ? ('.' + s) : '';
	}
	if (kind === 'wildcard') {
		s = s.replace(/^(?:domain|full):/i, '').trim();
		if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || s.indexOf('/') >= 0) s = extractDomainHost(s);
		s = s.replace(/^\*\.?/, '').replace(/^\.+|\.+$/g, '').trim();
		return s ? ('*.' + s) : '';
	}
	if (kind === 'full') {
		s = s.replace(/^full:/i, '').trim();
		if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || s.indexOf('/') >= 0) s = extractDomainHost(s);
		s = s.replace(/^\.+|\.+$/g, '').trim();
		return s ? ('full:' + s) : '';
	}
	s = s.replace(/^domain:/i, '').trim();
	if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || s.indexOf('/') >= 0) s = extractDomainHost(s);
	s = s.replace(/\.+$/, '').trim();
	return s;
}

function openRouteModal(ctx, helpers, editItem) {
	var h = helpers || {};
	var state = (ctx && ctx.state) || {};
	var cfg = state.trubaConfig || {};
	var item = editItem || {};
	var secId = idOf(item);
	var isNew = !secId;
	var initialBalancer = resolveBalancer(cfg, item);
	var initialOutbound = initialBalancer ? '' : (item.outbound_ref || '');
	var sources = unique(toArray(item.source_ips).concat(toArray(item.full_route_clients)));
	var initialNetwork = item.network != null ? String(item.network) : (item.port_proto === 'both' ? 'tcp,udp' : String(item.port_proto || ''));
	var draft = {
		enabled: editItem ? enabledOf(item) : true,
		name: item.name || '',
		sources: sources,
		network: initialNetwork,
		protocols: toArray(item.protocols || item.protocol),
		domainText: unique(toArray(item.domains).concat(toArray(item.geo_domains))).join(' '),
		ipText: unique(toArray(item.subnets).concat(toArray(item.geo_ips))).join(' '),
		ports: toArray(item.ports).join(', '),
		sourcePorts: toArray(item.source_ports).join(', '),
		excludeDomains: toArray(item.exclude_domains).join(' '),
		excludeSubnets: toArray(item.exclude_subnets).join(' '),
		excludeClients: toArray(item.exclude_clients).join(' '),
		bypass: item.bypass_kernel === '1' || item.bypass_kernel === true || item.bypass_kernel === 1,
		outbound: initialOutbound,
		balancer: initialBalancer,
		rulesets: toArray(item.rulesets),
		custom_rulesets: toArray(item.custom_rulesets)
	};

	var enabledSw = makeSwitch(draft.enabled, function(next) { draft.enabled = next; });
	var nameIn = inputEl({ value: draft.name, placeholder: 'Например: YouTube через лучший узел', maxlength: 200, style: 'width:100%;' });
	var nameCount = E('span', { 'class': 'xui-tag muted' }, draft.name.length + ' / 200');
	nameIn.addEventListener('input', function() {
		draft.name = nameIn.value;
		nameCount.textContent = draft.name.length + ' / 200';
	});
	var sourceIn = inputEl({ value: draft.sources.join(', '), placeholder: 'Пусто = все LAN; IP, CIDR или MAC', mono: true });
	sourceIn.addEventListener('input', function() { draft.sources = toArray(sourceIn.value); });
	var clientItems = lanClients(ctx).filter(function(c) { return c && c.ip; }).slice(0, 100).map(function(c) {
		return {
			label: (c.hostname || c.name || c.ip) + ' · ' + c.ip + (c.mac ? ' · ' + c.mac : ''),
			onClick: function() {
				draft.sources = unique(draft.sources.concat([c.ip]));
				sourceIn.value = draft.sources.join(', ');
			}
		};
	});
	if (!clientItems.length) clientItems.push({ label: 'Активные LAN клиенты не обнаружены', disabled: true });
	var sourcePicker = buildDropdown('LAN', clientItems, { right: true, className: 'xui-btn xui-input-addon', title: 'Добавить активного LAN клиента' });
	var networkSel = selectEl([
		{ value: '', label: '(любая)' },
		{ value: 'tcp', label: 'TCP' },
		{ value: 'udp', label: 'UDP' },
		{ value: 'tcp,udp', label: 'TCP + UDP' }
	], draft.network, 'width:100%;');
	networkSel.addEventListener('change', function() { draft.network = networkSel.value; });
	var protocolHost = E('div', { 'style': 'display:flex;gap:6px;flex-wrap:wrap;' });
	['tls', 'http', 'quic', 'dns', 'bittorrent', 'ssh', 'dtls', 'stun'].forEach(function(proto) {
		var isActive = draft.protocols.indexOf(proto) >= 0;
		var btn = E('button', {
			'type': 'button',
			'class': 'xui-chip' + (isActive ? ' active' : ''),
			'aria-pressed': isActive ? 'true' : 'false',
			'click': function() {
				var idx = draft.protocols.indexOf(proto);
				if (idx >= 0) draft.protocols.splice(idx, 1);
				else draft.protocols.push(proto);
				var nextActive = draft.protocols.indexOf(proto) >= 0;
				btn.setAttribute('aria-pressed', nextActive ? 'true' : 'false');
				btn.classList.toggle('active', nextActive);
				btn.textContent = (nextActive ? '✓ ' : '') + proto;
			}
		}, (isActive ? '✓ ' : '') + proto);
		protocolHost.appendChild(btn);
	});
	var ipIn = inputEl({ value: draft.ipText, placeholder: '8.8.8.8, 1.1.1.0/24, geoip:ru, ext:geoip_RU.dat:ru', mono: true });
	ipIn.addEventListener('input', function() { draft.ipText = ipIn.value; });
	var domainIn = inputEl({ value: draft.domainText, placeholder: 'google.com, .ru, *.de, geosite:youtube, ext:geosite_RU.dat:category-gov-ru', mono: true });
	domainIn.addEventListener('input', function() { draft.domainText = domainIn.value; });
	var quickKindSel = selectEl(DOMAIN_CLASSIFIERS.map(function(c) {
		return { value: c.value, label: c.label };
	}), 'domain', 'flex:0 0 auto;width:175px;max-width:100%;');
	var quickValIn = E('input', {
		'type': 'text',
		'class': 'xui-inp xui-input obs-inp obs-mono xui-mono',
		'placeholder': DOMAIN_CLASSIFIERS[0].placeholder,
		'style': 'flex:1 1 180px;min-width:140px;'
	});
	function updateQuickPlaceholder() {
		var cur = DOMAIN_CLASSIFIERS.filter(function(c) { return c.value === quickKindSel.value; })[0];
		quickValIn.placeholder = cur ? cur.placeholder : 'youtube.com';
	}
	quickKindSel.addEventListener('change', function() {
		updateQuickPlaceholder();
		quickValIn.focus();
	});
	function addQuickDomain() {
		var raw = quickValIn.value.trim();
		if (!raw) {
			quickValIn.focus();
			return;
		}
		var kind = quickKindSel.value;
		var parts = kind === 'regexp'
			? [raw]
			: (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) && !/[\s,;]+/.test(raw) ? [raw] : raw.split(/[\n,;\s]+/));
		var tokens = toArray(domainIn.value);
		parts.forEach(function(part) {
			var tok = normalizeDomainQuickToken(kind, part);
			if (tok && tokens.indexOf(tok) < 0) tokens.push(tok);
		});
		if (tokens.length) {
			domainIn.value = tokens.join(', ');
			draft.domainText = domainIn.value;
		}
		quickValIn.value = '';
		quickValIn.focus();
	}
	var quickAddBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn sm',
		'click': addQuickDomain
	}, '+ Добавить');
	quickValIn.addEventListener('keydown', function(ev) {
		if (ev.key === 'Enter') {
			ev.preventDefault();
			ev.stopPropagation();
			addQuickDomain();
		}
	});
	var domainQuickRow = E('div', {
		'style': 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:6px;'
	}, [quickKindSel, quickValIn, quickAddBtn]);
	var portsIn = inputEl({ value: draft.ports, placeholder: '53, 443, 19294-19344', mono: true });
	portsIn.addEventListener('input', function() { draft.ports = portsIn.value; });
	var sourcePortsIn = inputEl({ value: draft.sourcePorts, placeholder: '1024-65535 (необязательно)', mono: true });
	sourcePortsIn.addEventListener('input', function() { draft.sourcePorts = sourcePortsIn.value; });
	var excludeDomainsIn = inputEl({ value: draft.excludeDomains, placeholder: 'Домены или зоны исключения (напр. .ru, bank.ru)', mono: true });
	excludeDomainsIn.addEventListener('input', function() { draft.excludeDomains = excludeDomainsIn.value; });
	var excludeSubnetsIn = inputEl({ value: draft.excludeSubnets, placeholder: 'IP/CIDR исключения', mono: true });
	excludeSubnetsIn.addEventListener('input', function() { draft.excludeSubnets = excludeSubnetsIn.value; });
	var excludeClientsIn = inputEl({ value: draft.excludeClients, placeholder: 'IP/MAC клиентов-исключений', mono: true });
	excludeClientsIn.addEventListener('input', function() { draft.excludeClients = excludeClientsIn.value; });
	var bypassSw = makeSwitch(draft.bypass, function(next) { draft.bypass = next; });
	var advancedBody = E('div', { 'class': 'xui-collapse-body' }, [
		formRow('Порт источника', sourcePortsIn, true),
		formRow('Исключить домены', excludeDomainsIn, true),
		formRow('Исключить IP/подсети', excludeSubnetsIn, true),
		formRow('Исключить LAN клиентов', excludeClientsIn, true),
		formRow('Kernel bypass (nftables, только для Direct)', bypassSw, true)
	]);
	advancedBody.hidden = true;
	var advancedBtn = E('button', {
		'type': 'button', 'class': 'xui-collapse-head',
		'aria-expanded': 'false',
		'click': function() {
			advancedBody.hidden = !advancedBody.hidden;
			advancedBtn.setAttribute('aria-expanded', advancedBody.hidden ? 'false' : 'true');
			advancedBtn.textContent = (advancedBody.hidden ? '▸ ' : '▾ ') + 'Дополнительно';
		}
	}, '▸ Дополнительно');
	var advanced = E('div', { 'class': 'xui-collapse' }, [advancedBtn, advancedBody]);

	var outSel = buildOutboundSelect(cfg, draft.outbound);
	var balSel = buildBalancerSelect(cfg, draft.balancer);
	outSel.addEventListener('change', function() {
		draft.outbound = outSel.value;
		if (draft.outbound) {
			draft.balancer = '';
			balSel.value = '';
		}
	});
	balSel.addEventListener('change', function() {
		draft.balancer = balSel.value;
		if (draft.balancer) {
			draft.outbound = '';
			outSel.value = '';
		}
	});

	var rulesetChips = E('div', { 'style': 'display:flex;gap:5px;flex-wrap:wrap;' });
	function renderRulesets() {
		var liveCfg = (state && state.trubaConfig) || cfg;
		rulesetChips.innerHTML = '';
		if (!draft.rulesets.length && !draft.custom_rulesets.length) {
			rulesetChips.appendChild(E('span', { 'class': 'xui-tag muted' }, 'Списки не подключены'));
			return;
		}
		draft.rulesets.forEach(function(id) {
			rulesetChips.appendChild(E('button', {
				'type': 'button', 'class': 'xui-tag proto', 'title': 'Отключить ' + id,
				'click': function() {
					draft.rulesets = draft.rulesets.filter(function(x) { return x !== id; });
					renderRulesets();
				}
			}, 'SET ' + id + ' ×'));
		});
		draft.custom_rulesets.forEach(function(id) {
			var label = customRulesetName(liveCfg, id);
			rulesetChips.appendChild(E('button', {
				'type': 'button', 'class': 'xui-tag geo-site', 'title': 'Отключить ' + label + ' (' + id + ')',
				'click': function() {
					draft.custom_rulesets = draft.custom_rulesets.filter(function(x) { return x !== id; });
					renderRulesets();
				}
			}, 'LIST ' + label + ' ×'));
		});
	}
	renderRulesets();
	var catalogBtn = E('button', {
		'type': 'button', 'class': 'xui-btn sm',
		'click': function() {
			proxy_geo_ui.openCatalogModal(ctx, h, {
				initialIds: draft.rulesets,
				initialCustomIds: draft.custom_rulesets,
				onApply: function(ids, customIds) {
					draft.rulesets = (ids || []).slice();
					draft.custom_rulesets = (customIds || []).slice();
					renderRulesets();
				}
			});
		}
	}, [icons.svg('plus', { size: 13 }), 'Готовые и свои списки']);
	function geoPickerButton(kind, input, draftKey) {
		return E('button', {
			'type': 'button', 'class': 'xui-btn xui-input-addon',
			'title': kind === 'geoip' ? 'Выбрать категории GeoIP' : 'Выбрать категории GeoSite',
			'aria-label': kind === 'geoip' ? 'Выбрать категории GeoIP' : 'Выбрать категории GeoSite',
			'click': function() {
				proxy_geo_ui.openGeoCategoryModal({
					kind: kind,
					initialTokens: toArray(draft[draftKey]),
					geoAssets: ((state && state.trubaConfig) || cfg).geo_assets || [],
					onApply: function(tokens) {
						draft[draftKey] = tokens.join(' ');
						input.value = draft[draftKey];
					},
					onRefreshAssets: function() { return refreshConfig(h); }
				});
			}
		}, icons.svg('menu', { size: 15 }));
	}

	var form = E('div', { 'class': 'xui-form' }, [
		formRow('Включить', enabledSw),
		formRow('Комментарий', E('div', { 'style': 'width:100%;' }, [nameIn, nameCount])),
		formRow('Источник (LAN)', E('div', { 'class': 'xui-input-group' }, [sourceIn, sourcePicker]), true),
		formRow('Сеть (L4)', networkSel),
		formRow('Протокол (Sniffing)', protocolHost),
		formRow('IP назначения', E('div', { 'style': 'width:100%;' }, [
			E('div', { 'class': 'xui-input-group' }, [ipIn, geoPickerButton('geoip', ipIn, 'ipText')]),
			E('span', { 'class': 'xui-form-hint' }, 'CIDR и geoip-токены можно смешивать')
		]), true),
		formRow('Домен', E('div', { 'style': 'width:100%;' }, [
			E('div', { 'class': 'xui-input-group' }, [domainIn, geoPickerButton('geosite', domainIn, 'domainText')]),
			domainQuickRow,
			E('span', { 'class': 'xui-form-hint' }, 'Домены, зоны (.ru, *.de), full:, keyword:, regexp: и geosite-токены можно смешивать')
		]), true),
		formRow('Списки', E('div', { 'class': 'xui-toolbar', 'style': 'width:100%;' }, [rulesetChips, catalogBtn]), true),
		formRow('Порт назначения', portsIn, true),
		advanced,
		formRow('Тег исходящего', outSel),
		formRow('Тег подписки', balSel)
	]);
	var cancelBtn = E('button', { 'type': 'button', 'class': 'xui-btn' }, 'Отмена');
	var saveBtn = E('button', { 'type': 'button', 'class': 'xui-btn primary' }, isNew ? 'Создать маршрут' : 'Сохранить маршрут');
	var modal = mountModal(isNew ? '+ Маршрутизация' : 'Редактировать маршрут', form, [cancelBtn, saveBtn], true);
	cancelBtn.addEventListener('click', modal.close);
	saveBtn.addEventListener('click', function() {
		var domainTokens = toArray(domainIn.value);
		var ipTokens = toArray(ipIn.value);
		var geoDomains = domainTokens.filter(function(t) { return /^geosite:/i.test(t) || /^ext:.+\.dat:/i.test(t); });
		var domains = domainTokens.filter(function(t) { return geoDomains.indexOf(t) < 0; });
		var geoIps = ipTokens.filter(function(t) { return /^geoip:/i.test(t) || /^ext:.+\.dat:/i.test(t); });
		var subnets = ipTokens.filter(function(t) { return geoIps.indexOf(t) < 0; });
		var payload = Object.assign({}, item, {
			id: secId || undefined,
			name: nameIn.value.trim(),
			enabled: draft.enabled ? '1' : '0',
			priority: item.priority != null ? String(item.priority) : '10',
			network: networkSel.value,
			port_proto: networkSel.value === 'tcp' || networkSel.value === 'udp' ? networkSel.value : 'both',
			protocols: draft.protocols.slice(),
			source_ips: toArray(sourceIn.value),
			full_route_clients: item.full_route_clients != null ? toArray(sourceIn.value) : [],
			domains: domains,
			geo_domains: geoDomains,
			subnets: subnets,
			geo_ips: geoIps,
			ports: toArray(portsIn.value),
			source_ports: toArray(sourcePortsIn.value),
			exclude_domains: toArray(excludeDomainsIn.value),
			exclude_subnets: toArray(excludeSubnetsIn.value),
			exclude_clients: toArray(excludeClientsIn.value),
			bypass_kernel: draft.bypass ? '1' : '0',
			outbound_ref: outSel.value,
			balancer_ref: balSel.value,
			rulesets: draft.rulesets.slice(),
			custom_rulesets: draft.custom_rulesets.slice()
		});
		saveBtn.disabled = true;
		truba_api.saveSection(payload).then(function(res) {
			if (!res || res.ok !== true) throw new Error(errorText(res, 'Не удалось сохранить маршрут'));
			ui.addNotification(null, E('p', {}, 'Маршрут сохранён'), 'info');
			return refreshConfig(h);
		}).then(function() {
			modal.close();
		}).catch(function(err) {
			saveBtn.disabled = false;
			notifyError('Ошибка сохранения маршрута', err);
		});
	});
	return modal;
}

function openLegacyPortRuleModal(ctx, helpers, rule) {
	var h = helpers || {};
	var cfg = (ctx && ctx.state && ctx.state.trubaConfig) || {};
	var item = rule || {};
	var enabledSw = makeSwitch(enabledOf(item), null);
	var nameIn = inputEl({ value: item.name || '', maxlength: 200 });
	var priorityIn = inputEl({ type: 'number', value: item.priority == null ? '5' : item.priority });
	var networkSel = selectEl([
		{ value: 'both', label: 'TCP + UDP' }, { value: 'tcp', label: 'TCP' }, { value: 'udp', label: 'UDP' }
	], item.proto || 'both');
	var directionSel = selectEl([
		{ value: 'dst', label: 'Порт назначения' }, { value: 'src', label: 'Порт источника' }
	], item.direction || 'dst');
	var portsIn = inputEl({ value: toArray(item.ports).join(', '), mono: true });
	var clientsIn = inputEl({ value: toArray(item.clients).join(', '), placeholder: 'Пусто = вся LAN', mono: true });
	var cidrsIn = inputEl({ value: toArray(item.dst_cidrs).join(', '), placeholder: 'CIDR назначения (необязательно)', mono: true });
	var actionSel = selectEl([
		{ value: 'route', label: 'Через outbound' }, { value: 'direct', label: 'Direct' }, { value: 'reject', label: 'Block' }
	], item.action || 'route');
	var outSel = selectEl(outboundEntries(cfg, false), item.outbound_ref || 'direct');
	var bypassSw = makeSwitch(item.bypass_kernel === '1' || item.bypass_kernel === true || item.bypass_kernel === 1, null);
	var body = E('div', { 'class': 'xui-form' }, [
		formRow('Включить', enabledSw),
		formRow('Комментарий', nameIn),
		formRow('Приоритет', priorityIn),
		formRow('Сеть', networkSel),
		formRow('Направление', directionSel),
		formRow('Порты', portsIn),
		formRow('Источник (LAN)', clientsIn, true),
		formRow('IP назначения', cidrsIn, true),
		formRow('Действие', actionSel),
		formRow('Исходящий', outSel),
		formRow('Kernel bypass', bypassSw)
	]);
	var cancelBtn = E('button', { 'type': 'button', 'class': 'xui-btn' }, 'Отмена');
	var saveBtn = E('button', { 'type': 'button', 'class': 'xui-btn primary' }, 'Сохранить legacy-правило');
	var modal = mountModal('Правило порта (legacy)', body, [cancelBtn, saveBtn], true);
	cancelBtn.addEventListener('click', modal.close);
	saveBtn.addEventListener('click', function() {
		if (!toArray(portsIn.value).length) {
			ui.addNotification(null, E('p', {}, 'Укажите хотя бы один порт'), 'warning');
			return;
		}
		saveBtn.disabled = true;
		truba_api.savePortRule({
			id: idOf(item), name: nameIn.value.trim(), enabled: enabledSw._smChecked ? '1' : '0',
			priority: String(Number(priorityIn.value) || 5), proto: networkSel.value,
			direction: directionSel.value, ports: toArray(portsIn.value), clients: toArray(clientsIn.value),
			dst_cidrs: toArray(cidrsIn.value), action: actionSel.value,
			outbound_ref: actionSel.value === 'route' ? outSel.value : actionSel.value,
			bypass_kernel: bypassSw._smChecked ? '1' : '0'
		}).then(function(res) {
			if (!res || res.ok !== true) throw new Error(errorText(res, 'Не удалось сохранить правило порта'));
			return refreshConfig(h);
		}).then(function() { modal.close(); }).catch(function(err) {
			saveBtn.disabled = false;
			notifyError('Ошибка сохранения legacy-правила', err);
		});
	});
}

function sortSectionsByPriority(list) {
	return (Array.isArray(list) ? list.slice() : []).sort(function(a, b) {
		var pa = (a && a.priority != null && a.priority !== '') ? Number(a.priority) : 100;
		var pb = (b && b.priority != null && b.priority !== '') ? Number(b.priority) : 100;
		if (!isFinite(pa)) pa = 100;
		if (!isFinite(pb)) pb = 100;
		if (pa !== pb) return pa - pb;
		var ia = idOf(a), ib = idOf(b);
		return ia < ib ? -1 : (ia > ib ? 1 : 0);
	});
}

function applySectionOrder(ctx, helpers, newIds) {
	var state = (ctx && ctx.state) || {};
	var cfg = state.trubaConfig || {};
	var prevSections = sortSectionsByPriority(cfg.sections);
	if (state.proxyRouteReordering) return Promise.resolve();
	var byId = {};
	prevSections.forEach(function(s) { byId[idOf(s)] = s; });
	var nextSections = [];
	newIds.forEach(function(id) {
		if (byId[id]) {
			nextSections.push(byId[id]);
			delete byId[id];
		}
	});
	prevSections.forEach(function(s) {
		if (byId[idOf(s)]) nextSections.push(s);
	});
	var prevPriorities = prevSections.map(function(s) { return s.priority; });
	nextSections.forEach(function(s, idx) {
		s.priority = String((idx + 1) * 10);
	});
	cfg.sections = nextSections;
	state.proxyRouteReordering = true;
	renderPanel(helpers);
	return truba_api.reorderSections(newIds).then(function(res) {
		if (!res || res.ok !== true) throw new Error(errorText(res, 'Не удалось изменить порядок'));
		ui.addNotification(null, E('p', {}, 'Порядок маршрутов обновлён'), 'info');
		return refreshConfig(helpers);
	}).catch(function(err) {
		prevSections.forEach(function(s, idx) { s.priority = prevPriorities[idx]; });
		cfg.sections = prevSections;
		notifyError('Ошибка изменения порядка маршрутов', err);
		renderPanel(helpers);
	}).then(function() {
		state.proxyRouteReordering = false;
		renderPanel(helpers);
	});
}

function moveSection(ctx, helpers, secId, delta) {
	var state = (ctx && ctx.state) || {};
	var cfg = state.trubaConfig || {};
	var sections = sortSectionsByPriority(cfg.sections);
	var ids = sections.map(idOf);
	var index = ids.indexOf(secId);
	var next = index + delta;
	if (index < 0 || next < 0 || next >= ids.length) return;
	var moved = ids.splice(index, 1)[0];
	ids.splice(next, 0, moved);
	return applySectionOrder(ctx, helpers, ids);
}

function deleteRoute(section, helpers) {
	if (typeof window.confirm === 'function' && !window.confirm('Удалить маршрут «' + (section.name || idOf(section)) + '»?')) return;
	truba_api.deleteSection(idOf(section)).then(function(res) {
		if (!res || res.ok !== true) throw new Error(errorText(res, 'Не удалось удалить маршрут'));
		ui.addNotification(null, E('p', {}, 'Маршрут удалён'), 'info');
		return refreshConfig(helpers);
	}).catch(function(err) { notifyError('Ошибка удаления маршрута', err); });
}

function destinationPills(section, cfg) {
	var pills = [];
	toArray(section.geo_domains).forEach(function(x) { pills.push({ cls: 'geo-site', label: 'DOMAIN ' + x }); });
	toArray(section.domains).forEach(function(x) {
		var s = String(x || '').trim();
		if (s.charAt(0) === '.') {
			var disp = (s.toLowerCase() === '.xn--p1ai') ? '.рф' : s;
			pills.push({ cls: 'net', label: 'ZONE ' + disp, title: 'Доменная зона ' + s });
		} else {
			pills.push({ cls: 'addr', label: 'DOMAIN ' + s });
		}
	});
	toArray(section.geo_ips).forEach(function(x) { pills.push({ cls: 'geo-ip', label: 'IP ' + x }); });
	toArray(section.subnets).forEach(function(x) { pills.push({ cls: 'addr', label: 'IP ' + x }); });
	toArray(section.ports).forEach(function(x) { pills.push({ cls: 'net', label: 'PORT ' + x }); });
	toArray(section.rulesets).forEach(function(x) { pills.push({ cls: 'proto', label: 'SET ' + x }); });
	toArray(section.custom_rulesets).forEach(function(x) {
		var name = customRulesetName(cfg, x);
		pills.push({ cls: 'geo-site', label: 'LIST ' + name, title: 'LIST ' + name + ' (' + x + ')' });
	});
	return pills;
}

function pillList(items, emptyText, opts) {
	if (!items.length) return E('span', { 'class': 'xui-tag muted' }, emptyText || '—');
	var host = E('div', { 'class': 'xui-cell-pills' + (opts && opts.nowrap ? ' nowrap' : '') });
	items.slice(0, 3).forEach(function(item) {
		host.appendChild(E('span', { 'class': 'xui-tag ' + item.cls, 'title': item.title || item.label }, item.label));
	});
	if (items.length > 3) host.appendChild(E('span', { 'class': 'xui-tag count', 'title': items.slice(3).map(function(x) { return x.title || x.label; }).join('\n') }, '+' + (items.length - 3)));
	return host;
}

function networkPills(section) {
	var pills = [];
	var network = section.network != null ? String(section.network) : String(section.port_proto || '');
	if (network) {
		var label = network === 'both' || network === 'tcp,udp' || network === 'any' ? 'TCP+UDP' : network.toUpperCase();
		pills.push({ cls: 'net', label: 'L4 ' + label });
	}
	toArray(section.protocols || section.protocol).forEach(function(proto) {
		pills.push({ cls: 'transport', label: 'PROTOCOL ' + proto });
	});
	return pills;
}

function sourcePills(ctx, section) {
	var clients = lanClients(ctx);
	return unique(toArray(section.source_ips).concat(toArray(section.full_route_clients))).map(function(source) {
		var match = clients.filter(function(c) { return c && (c.ip === source || String(c.mac || '').toLowerCase() === source.toLowerCase()); })[0];
		return { cls: 'addr', label: match ? (match.hostname || match.name || source) : source, title: source + (match && match.mac ? ' · ' + match.mac : '') };
	});
}

function buildRoutesTable(ctx, helpers, cfg) {
	var h = helpers || {};
	var state = (ctx && ctx.state) || {};
	var sections = sortSectionsByPriority(cfg.sections);
	var portRules = sortSectionsByPriority(cfg.port_rules);
	var query = String(state.proxyRouteSearch || '').trim().toLowerCase();
	var activeCount = sections.filter(enabledOf).length;
	var filtered = sections.filter(function(section) {
		if (!query) return true;
		var balRef = resolveBalancer(cfg, section);
		var hay = [
			section.name,
			idOf(section),
			section.outbound_ref,
			resolveOutboundLabel(cfg, section.outbound_ref),
			balRef,
			resolveOutboundLabel(cfg, balRef)
		]
			.concat(destinationPills(section, cfg).map(function(x) { return x.label; }))
			.concat(toArray(section.source_ips)).concat(toArray(section.full_route_clients)).join(' ').toLowerCase();
		return hay.indexOf(query) >= 0;
	});
	var addBtn = E('button', {
		'type': 'button', 'class': 'xui-btn primary',
		'click': function() { openRouteModal(ctx, h, {}); }
	}, [icons.svg('plus', { size: 14 }), 'Маршрутизация']);

	var applyRoutesBtn = null;
	function triggerApplyRoutes() {
		if (state.trubaApplying || state.trubaActionBusy) return;
		if (typeof h.runProxyAction === 'function') {
			h.runProxyAction('apply', {
				btnEl: applyRoutesBtn,
				restoreContent: [icons.svg('play', { class: 'obs-inline-icon' }), 'Применить'],
				successMessage: 'Маршруты применены',
				errorPrefix: 'Ошибка применения маршрутов'
			});
			return;
		}
		state.trubaApplying = true;
		state.trubaApplyStep = 'Применение...';
		if (applyRoutesBtn && applyRoutesBtn.isConnected) {
			applyRoutesBtn.disabled = true;
			applyRoutesBtn.setAttribute('aria-busy', 'true');
			if (applyRoutesBtn.classList) applyRoutesBtn.classList.add('is-busy');
		}
		truba_api.runTrackedAction('apply', {
			onProgress: function(st) {
				var msg = st && (st.message || st.step);
				if (!msg) return;
				state.trubaApplyStep = String(msg);
			}
		}).then(function(res) {
			state.trubaApplying = false;
			state.trubaApplyStep = '';
			if (!res || res.ok === false) throw new Error(errorText(res, 'Не удалось применить маршруты'));
			ui.addNotification(null, E('p', {}, 'Маршруты применены'), 'info');
			if (typeof h.fetchTrubaStatus === 'function') h.fetchTrubaStatus(true);
			if (typeof h.fetchProxyData === 'function') h.fetchProxyData(true);
			renderPanel(h);
		}).catch(function(err) {
			state.trubaApplying = false;
			state.trubaApplyStep = '';
			notifyError('Ошибка применения маршрутов', err, h);
			renderPanel(h);
		});
	}

	var applyRoutesBusy = !!(state.trubaApplying || (state.trubaActionBusy && state.trubaActionOp === 'apply'));
	applyRoutesBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn' + (applyRoutesBusy ? ' is-busy' : ''),
		'disabled': (state.trubaApplying || state.trubaActionBusy) ? 'disabled' : null,
		'aria-busy': applyRoutesBusy ? 'true' : null,
		'title': 'Скомпилировать и применить маршруты (с показом этапов)',
		'click': triggerApplyRoutes
	}, [icons.svg('play', { class: 'obs-inline-icon' }), 'Применить']);

	var more = buildDropdown('⋮ ещё', [
		{ label: 'Каталог готовых пресетов', onClick: function() { proxy_geo_ui.openCatalogModal(ctx, h, {}); } },
		{ label: 'Применить маршруты', onClick: triggerApplyRoutes },
		{ label: 'Управление Geo-базами', onClick: function() {
			if (typeof h.switchProxySubTab === 'function') h.switchProxySubTab('settings');
			setTimeout(function() {
				var target = document.getElementById('sm-truba-geofiles-card') || document.querySelector('.xui-geo-list-card');
				if (target && typeof target.scrollIntoView === 'function')
					target.scrollIntoView({ behavior: 'smooth', block: 'start' });
			}, 120);
		} },
		{ sep: true },
		{ label: 'Удалить отключённые', danger: true, disabled: activeCount === sections.length, onClick: function() {
			var disabled = sections.filter(function(s) { return !enabledOf(s); });
			if (!disabled.length) return;
			if (typeof window.confirm === 'function' && !window.confirm('Удалить отключённые маршруты: ' + disabled.length + '?')) return;
			Promise.all(disabled.map(function(s) { return truba_api.deleteSection(idOf(s)); })).then(function(results) {
				var failed = results.filter(function(r) { return !r || r.ok !== true; });
				if (failed.length) throw new Error(errorText(failed[0], 'Часть маршрутов не удалена'));
				return refreshConfig(h);
			}).catch(function(err) { notifyError('Ошибка удаления отключённых маршрутов', err, h); });
		} }
	], { right: false });
	var searchIn = inputEl({ type: 'search', value: state.proxyRouteSearch || '', placeholder: 'Фильтр маршрутов', style: 'width:190px;', id: 'sm-proxy-route-search', focusKey: 'proxy-route-search' });
	searchIn.addEventListener('input', function() {
		state.proxyRouteSearch = searchIn.value;
		renderPanel(h);
	});
	var badge = E('span', { 'class': 'xui-tag count' }, sections.length + ' всего · ' + activeCount + ' активных');
	var toolbar = E('div', { 'class': 'xui-toolbar' }, [
		E('div', { 'class': 'xui-toolbar-left' }, [addBtn, applyRoutesBtn, more]),
		E('div', { 'class': 'xui-toolbar-right' }, [searchIn, badge])
	]);
	var body = E('tbody');
	var draggedId = '';
	function clearDragClasses() {
		Array.prototype.forEach.call(body.querySelectorAll('tr[data-route-id]'), function(tr) {
			tr.classList.remove('xui-dragging', 'xui-row-dragging', 'xui-drag-over-top', 'xui-drag-over-bottom', 'xui-row-dragover');
		});
	}
	function clearOverClasses(exceptRow) {
		Array.prototype.forEach.call(body.querySelectorAll('tr[data-route-id]'), function(tr) {
			if (tr !== exceptRow) {
				tr.classList.remove('xui-drag-over-top', 'xui-drag-over-bottom', 'xui-row-dragover');
			}
		});
	}
	if (!filtered.length) {
		body.appendChild(E('tr', {}, E('td', { 'colspan': '9' }, E('div', { 'class': 'xui-tag muted', 'style': 'display:block;padding:16px;text-align:center;' },
			sections.length ? 'Маршруты по фильтру не найдены' : 'Маршруты ещё не созданы'))));
	}
	filtered.forEach(function(section) {
		var sid = idOf(section);
		var index = sections.indexOf(section);
		var row = E('tr', {
			'data-route-id': sid,
			'draggable': query ? 'false' : 'true',
			'title': query ? 'Очистите фильтр для изменения порядка' : null
		});
		var handle = E('span', {
			'class': 'xui-drag-handle',
			'style': query ? 'cursor:not-allowed;opacity:0.45;' : 'cursor:grab;',
			'title': query ? 'Очистите фильтр для изменения порядка' : 'Перетащите строку для изменения порядка'
		}, '⋮⋮');
		row.addEventListener('dragstart', function(ev) {
			if (query) { ev.preventDefault(); return; }
			if (ev.target && ev.target.closest && ev.target.closest('button, input, select, textarea, a')) {
				ev.preventDefault();
				return;
			}
			draggedId = sid;
			row.classList.add('xui-dragging', 'xui-row-dragging');
			if (ev.dataTransfer) {
				ev.dataTransfer.effectAllowed = 'move';
				ev.dataTransfer.setData('text/plain', sid);
			}
		});
		row.addEventListener('dragend', function() {
			draggedId = '';
			clearDragClasses();
		});
		function handleDragOver(ev) {
			if (query) return;
			ev.preventDefault();
			if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
			if (!draggedId || draggedId === sid) {
				clearOverClasses(null);
				return;
			}
			clearOverClasses(row);
			var rect = row.getBoundingClientRect();
			var insertAfter = ev.clientY >= (rect.top + rect.height / 2);
			row.classList.toggle('xui-drag-over-top', !insertAfter);
			row.classList.toggle('xui-drag-over-bottom', insertAfter);
		}
		row.addEventListener('dragenter', handleDragOver);
		row.addEventListener('dragover', handleDragOver);
		row.addEventListener('dragleave', function(ev) {
			if (ev.relatedTarget && row.contains(ev.relatedTarget)) return;
			row.classList.remove('xui-drag-over-top', 'xui-drag-over-bottom', 'xui-row-dragover');
		});
		row.addEventListener('drop', function(ev) {
			ev.preventDefault();
			ev.stopPropagation();
			var rect = row.getBoundingClientRect();
			var insertAfter = ev.clientY >= (rect.top + rect.height / 2);
			var sourceId = draggedId || (ev.dataTransfer ? ev.dataTransfer.getData('text/plain') : '');
			draggedId = '';
			clearDragClasses();
			if (query || !sourceId || sourceId === sid) return;
			var oldIds = sections.map(idOf);
			var fromIdx = oldIds.indexOf(sourceId);
			var targetIdx = oldIds.indexOf(sid);
			if (fromIdx < 0 || targetIdx < 0) return;
			var newIds = oldIds.slice();
			newIds.splice(fromIdx, 1);
			var insertAt = newIds.indexOf(sid);
			if (insertAfter) insertAt += 1;
			newIds.splice(insertAt, 0, sourceId);
			var changed = newIds.some(function(id, i) { return id !== oldIds[i]; });
			if (!changed) return;
			applySectionOrder(ctx, h, newIds);
		});
		row.appendChild(E('td', { 'class': 'xui-col-tight' }, E('div', { 'class': 'xui-cell-inline' }, [handle, E('span', { 'class': 'xui-route-idx obs-mono' }, String(index + 1))])));
		var actions = buildDropdown('⋮', [
			{ label: 'Редактировать', onClick: function() { openRouteModal(ctx, h, section); } },
			{ label: 'Дублировать', onClick: function() {
				var copy = Object.assign({}, section, { id: undefined, name: (section.name || sid) + ' (копия)' });
				truba_api.saveSection(copy).then(function(res) {
					if (!res || res.ok !== true) throw new Error(errorText(res, 'Не удалось дублировать маршрут'));
					return refreshConfig(h);
				}).catch(function(err) { notifyError('Ошибка дублирования маршрута', err); });
			} },
			{ label: 'Поднять выше ↑', disabled: index === 0, onClick: function() { moveSection(ctx, h, sid, -1); } },
			{ label: 'Опустить ниже ↓', disabled: index === sections.length - 1, onClick: function() { moveSection(ctx, h, sid, 1); } },
			{ sep: true },
			{ label: 'Удалить', danger: true, onClick: function() { deleteRoute(section, h); } }
		], { className: 'xui-icon-btn', right: true });
		row.appendChild(E('td', { 'class': 'xui-col-tight' }, E('div', { 'class': 'xui-cell-inline' }, [
			E('button', { 'type': 'button', 'class': 'xui-icon-btn', 'aria-label': 'Редактировать', 'click': function() { openRouteModal(ctx, h, section); } }, icons.svg('edit', { size: 14 })),
			actions
		])));
		var toggle = makeSwitch(enabledOf(section), function(next, btn) {
			btn.disabled = true;
			truba_api.saveSection(Object.assign({}, section, { id: sid, enabled: next ? '1' : '0' })).then(function(res) {
				if (!res || res.ok !== true) throw new Error(errorText(res, 'Не удалось переключить маршрут'));
				return refreshConfig(h);
			}).catch(function(err) {
				btn.disabled = false;
				setSwitchState(btn, !next);
				notifyError('Ошибка переключения маршрута', err);
			});
		});
		row.appendChild(E('td', { 'class': 'xui-col-tight' }, toggle));
		row.appendChild(E('td', { 'class': 'h' }, E('div', { 'class': 'xui-route-name', 'title': section.name || null }, section.name || '—')));
		row.appendChild(E('td', {}, pillList(networkPills(section), '—', { nowrap: true })));
		row.appendChild(E('td', {}, pillList(destinationPills(section, cfg), '—')));
		row.appendChild(E('td', {}, pillList(sourcePills(ctx, section), 'Все LAN')));
		var balancer = resolveBalancer(cfg, section);
		var outboundRef = balancer ? '' : section.outbound_ref;
		var outboundPill;
		if (!outboundRef) outboundPill = E('span', { 'class': 'xui-tag muted' }, '—');
		else if (outboundRef === 'direct') outboundPill = E('span', { 'class': 'xui-tag direct', 'title': 'direct' }, '↗ direct');
		else if (outboundRef === 'block' || outboundRef === 'reject') outboundPill = E('span', { 'class': 'xui-tag block', 'title': 'block' }, '× block');
		else {
			var outLabel = resolveOutboundLabel(cfg, outboundRef);
			outboundPill = E('span', { 'class': 'xui-tag proto', 'title': outLabel }, '↗ ' + outLabel);
		}
		var balLabel = balancer ? resolveOutboundLabel(cfg, balancer) : '';
		row.appendChild(E('td', { 'class': 'xui-col-tight' }, outboundPill));
		row.appendChild(E('td', { 'class': 'xui-col-tight' }, balancer
			? E('span', { 'class': 'xui-tag balancer', 'title': balLabel }, '⚖ ' + balLabel)
			: E('span', { 'class': 'xui-tag muted' }, '—')));
		body.appendChild(row);
	});
	var routeHeaders = [
		{ label: '#', tight: true },
		{ label: 'Действия', tight: true },
		{ label: 'Включить', tight: true },
		{ label: 'Комментарий', tight: false },
		{ label: 'Сеть', tight: false },
		{ label: 'Пункт назначения', tight: false },
		{ label: 'Источник (LAN)', tight: false },
		{ label: 'Исходящие', tight: true },
		{ label: 'Тег подписки', tight: true }
	];
	var table = E('div', { 'class': 'xui-table-wrap' }, E('table', { 'class': 'xui-table xui-routes-table' }, [
		E('thead', {}, E('tr', {}, routeHeaders.map(function(col) { return E('th', col.tight ? { 'class': 'xui-col-tight' } : {}, col.label); }))),
		body
	]));
	var wrap = E('section', { 'class': 'xui-card' }, [E('div', { 'class': 'xui-card-body' }, toolbar), table]);
	if (portRules.length) wrap.appendChild(buildLegacyPortRules(ctx, h, cfg, portRules));
	return wrap;
}

function buildLegacyPortRules(ctx, helpers, cfg, portRules) {
	var h = helpers || {};
	var rows = portRules.map(function(rule) {
		var action = rule.action || 'route';
		var outRef = action === 'route' ? rule.outbound_ref : action;
		function migrate() {
			var outbound = action === 'reject' ? 'block' : (action === 'direct' ? 'direct' : rule.outbound_ref);
			var section = {
				name: rule.name || 'Мигрированное правило порта', enabled: enabledOf(rule) ? '1' : '0',
				priority: rule.priority || '5', network: rule.proto === 'both' ? 'tcp,udp' : (rule.proto || ''), port_proto: rule.proto || 'both',
				ports: toArray(rule.ports), source_ports: rule.direction === 'src' ? toArray(rule.ports) : [],
				source_ips: toArray(rule.clients), full_route_clients: toArray(rule.clients),
				subnets: toArray(rule.dst_cidrs), outbound_ref: outbound || 'direct', balancer_ref: '',
				bypass_kernel: rule.bypass_kernel || '0'
			};
			if (rule.direction === 'src') section.ports = [];
			truba_api.saveSection(section).then(function(res) {
				if (!res || res.ok !== true) throw new Error(errorText(res, 'Не удалось создать маршрут'));
				return truba_api.deletePortRule(idOf(rule));
			}).then(function(res) {
				if (!res || res.ok !== true) throw new Error(errorText(res, 'Маршрут создан, но старое правило не удалено'));
				ui.addNotification(null, E('p', {}, 'Правило перенесено в Маршруты'), 'info');
				return refreshConfig(h);
			}).catch(function(err) { notifyError('Ошибка миграции правила порта', err); });
		}
		return E('tr', {}, [
			E('td', { 'class': 'h' }, rule.name || idOf(rule)),
			E('td', {}, E('span', { 'class': 'xui-tag net' }, String(rule.proto || 'both').toUpperCase() + ' · ' + (rule.direction === 'src' ? 'SRC' : 'DST'))),
			E('td', {}, toArray(rule.ports).join(', ') || '—'),
			E('td', {}, toArray(rule.clients).join(', ') || 'Все LAN'),
			E('td', {}, E('span', { 'class': 'xui-tag ' + (outRef === 'direct' ? 'direct' : (outRef === 'reject' ? 'block' : 'proto')) }, resolveOutboundLabel(cfg, outRef))),
			E('td', { 'class': 'xui-col-tight' }, E('div', { 'class': 'xui-cell-inline' }, [
				E('button', { 'type': 'button', 'class': 'xui-btn ghost sm', 'click': function() { openLegacyPortRuleModal(ctx, h, rule); } }, 'Изменить'),
				E('button', { 'type': 'button', 'class': 'xui-btn ghost sm', 'click': migrate }, 'Мигрировать'),
				E('button', { 'type': 'button', 'class': 'xui-btn danger sm', 'click': function() {
					if (typeof window.confirm === 'function' && !window.confirm('Удалить legacy-правило «' + (rule.name || idOf(rule)) + '»?')) return;
					truba_api.deletePortRule(idOf(rule)).then(function(res) {
						if (!res || res.ok !== true) throw new Error(errorText(res, 'Не удалось удалить правило'));
						return refreshConfig(h);
					}).catch(function(err) { notifyError('Ошибка удаления legacy-правила', err); });
				} }, 'Удалить')
			]))
		]);
	});
	return E('div', { 'class': 'xui-card-body', 'style': 'border-top:1px solid var(--obs-line);' }, [
		E('div', { 'class': 'xui-alert info', 'style': 'margin-bottom:8px;' }, 'Существующие правила портов сохранены в формате legacy. Их можно редактировать, удалить или перенести в новую таблицу маршрутов.'),
		E('div', { 'class': 'xui-table-wrap' }, E('table', { 'class': 'xui-table' }, [
			E('thead', {}, E('tr', {}, ['Legacy-правило', 'Сеть', 'Порты', 'Источник', 'Исходящий', 'Действия'].map(function(x) {
				return E('th', x === 'Действия' ? { 'class': 'xui-col-tight' } : {}, x);
			}))),
			E('tbody', {}, rows)
		]))
	]);
}

function isIpTarget(target) {
	return (/^[0-9a-f:.]+$/i.test(target) && target.indexOf('.') >= 0) || target.indexOf(':') >= 0;
}

function buildRouteTester(ctx, helpers, cfg) {
	var h = helpers || {};
	var state = (ctx && ctx.state) || {};
	var result = state.proxyRouteTestResult || null;
	var targetIn = inputEl({ value: state.proxyRouteTestTarget || '', placeholder: 'Домен или IP: youtube.com, 8.8.8.8', mono: true, style: 'flex:2 1 240px;' });
	var portIn = inputEl({ type: 'number', value: state.proxyRouteTestPort || '443', placeholder: 'Порт', style: 'width:90px;flex:0 0 90px;' });
	var networkSel = selectEl([{ value: 'tcp', label: 'TCP' }, { value: 'udp', label: 'UDP' }], state.proxyRouteTestNetwork || 'tcp', 'width:100px;');
	var sourceOptions = [{ value: '', label: 'Любой LAN' }].concat(lanClients(ctx).filter(function(c) { return c && c.ip; }).map(function(c) {
		return { value: c.ip, label: (c.hostname || c.name || c.ip) + ' · ' + c.ip };
	}));
	var sourceSel = selectEl(sourceOptions, state.proxyRouteTestSource || '', 'width:170px;');
	var protocolSel = selectEl([
		{ value: '', label: 'Любой протокол' }, { value: 'tls', label: 'tls' }, { value: 'http', label: 'http' },
		{ value: 'quic', label: 'quic' }, { value: 'dns', label: 'dns' }, { value: 'bittorrent', label: 'bittorrent' }, { value: 'ssh', label: 'ssh' }
	], state.proxyRouteTestProtocol || '', 'width:180px;');
	var testBtn = E('button', {
		'type': 'button', 'class': 'xui-btn primary',
		'disabled': state.proxyRouteTestLoading ? 'disabled' : null,
		'click': runTest
	}, state.proxyRouteTestLoading ? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Проверка…'] : '⌖ Тест маршрута');
	function runTest() {
		var target = targetIn.value.trim();
		var port = Number(portIn.value) || 443;
		if (!target) {
			ui.addNotification(null, E('p', {}, 'Укажите домен или IP для теста'), 'warning');
			targetIn.focus();
			return;
		}
		if (port < 1 || port > 65535) {
			ui.addNotification(null, E('p', {}, 'Порт должен быть в диапазоне 1–65535'), 'warning');
			return;
		}
		state.proxyRouteTestTarget = target;
		state.proxyRouteTestPort = String(port);
		state.proxyRouteTestNetwork = networkSel.value;
		state.proxyRouteTestSource = sourceSel.value;
		state.proxyRouteTestProtocol = protocolSel.value;
		state.proxyRouteTestLoading = true;
		state.proxyRouteTestResult = null;
		renderPanel(h);
		truba_api.testRoute({ target: target, port: port, network: networkSel.value, source_ip: sourceSel.value, protocol: protocolSel.value }).then(function(res) {
			state.proxyRouteTestResult = res || { ok: false, error: 'Пустой ответ testRoute' };
		}).catch(function(err) {
			state.proxyRouteTestResult = { ok: false, error: String((err && err.message) || err) };
		}).then(function() {
			state.proxyRouteTestLoading = false;
			renderPanel(h);
		});
	}
	[targetIn, portIn].forEach(function(input) {
		input.addEventListener('keydown', function(ev) {
			if (ev.key === 'Enter') {
				ev.preventDefault();
				runTest();
			}
		});
	});
	var resultHost = E('div', { 'class': 'xui-route-test-result' });
	if (state.proxyRouteTestLoading) {
		resultHost.appendChild(E('div', { 'class': 'xui-alert info' }, [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), ' Вычисление решения по активным правилам…']));
	} else if (result) {
		if (result.ok === false) {
			resultHost.appendChild(E('div', { 'class': 'xui-alert err' }, errorText(result, 'Тест маршрута завершился ошибкой')));
		} else {
			var action = String(result.action || (result.matched ? 'ROUTE' : 'DIRECT')).toUpperCase();
			var outRef = result.outbound || result.balancer || '';
			var ruleIndex = result.rule_index != null ? (Number(result.rule_index) === 0 ? 1 : result.rule_index) : null;
			var summary = E('div', { 'class': 'xui-toolbar' }, [
				E('div', { 'class': 'xui-toolbar-left' }, [
					E('span', { 'class': 'xui-tag ' + (action === 'BLOCK' || action === 'REJECT' ? 'block' : (action === 'DIRECT' ? 'direct' : 'proto')) }, action),
					E('span', { 'class': 'xui-tag ' + (result.balancer || isBalancerRef(cfg, outRef) ? 'balancer' : (action === 'DIRECT' ? 'direct' : 'proto')) }, outRef ? resolveOutboundLabel(cfg, outRef) : '—'),
					result.matched ? E('span', { 'class': 'xui-tag count' }, '#' + (ruleIndex == null ? '?' : ruleIndex) + ' · ' + (result.rule_name || result.rule_id || 'Правило')) : E('span', { 'class': 'xui-tag muted' }, 'Совпадений нет — используется маршрут по умолчанию')
				]),
				E('span', { 'class': 'xui-tag muted' }, 'Проверено правил: ' + (result.evaluated_rules != null ? result.evaluated_rules : 0))
			]);
			resultHost.appendChild(summary);
			if (result.matched_by) {
				var matchedBy = Array.isArray(result.matched_by) ? result.matched_by : [result.matched_by];
				resultHost.appendChild(E('div', { 'style': 'display:flex;gap:5px;flex-wrap:wrap;margin-top:8px;' }, matchedBy.map(function(x) {
					return E('span', { 'class': 'xui-tag geo-site' }, String(x));
				})));
			}
			var matchedSection = (Array.isArray(cfg.sections) ? cfg.sections : []).filter(function(s) { return idOf(s) === result.rule_id; })[0];
			var quick = E('div', { 'class': 'xui-toolbar-right', 'style': 'margin-top:10px;' }, utils.notNull([
				result.matched && matchedSection ? E('button', {
					'type': 'button', 'class': 'xui-btn ghost sm',
					'click': function() { openRouteModal(ctx, h, matchedSection); }
				}, 'Редактировать правило') : null,
				E('button', {
					'type': 'button', 'class': 'xui-btn ghost sm',
					'click': function() {
						var prefill = {
							name: 'Правило для ' + state.proxyRouteTestTarget,
							enabled: '1', network: state.proxyRouteTestNetwork || 'tcp',
							ports: [state.proxyRouteTestPort || '443'],
							protocols: state.proxyRouteTestProtocol ? [state.proxyRouteTestProtocol] : [],
							source_ips: state.proxyRouteTestSource ? [state.proxyRouteTestSource] : []
						};
						if (isIpTarget(state.proxyRouteTestTarget || '')) prefill.subnets = [state.proxyRouteTestTarget];
						else prefill.domains = [state.proxyRouteTestTarget];
						openRouteModal(ctx, h, prefill);
					}
				}, '+ Создать правило для этого адреса')
			]));
			resultHost.appendChild(quick);
		}
	} else {
		resultHost.appendChild(E('div', { 'class': 'xui-tag muted', 'style': 'display:block;padding:14px;text-align:center;' }, 'Результат появится здесь после запуска теста'));
	}
	return E('section', { 'class': 'xui-card' }, E('div', { 'class': 'xui-card-body' }, [
		E('div', { 'class': 'xui-alert info', 'style': 'margin-bottom:12px;' },
			'Спросите движок маршрутизации truba-proxy / sing-box, через какой исходящий будет обработано соединение. Трафик не отправляется — решение вычисляется напрямую по активным правилам.'),
		E('div', { 'class': 'xui-route-test-bar' }, [targetIn, portIn, networkSel, sourceSel, protocolSel, testBtn]),
		resultHost
	]));
}

function buildProxySectionsPanel(ctx, helpers) {
	var h = helpers || {};
	var state = (ctx && ctx.state) || {};
	if (!state.trubaConfig && !state.trubaConfigLoading && typeof h.fetchTrubaConfig === 'function')
		h.fetchTrubaConfig(false);
	if (!state.trubaCatalog && !state.trubaCatalogLoading && typeof h.fetchTrubaCatalog === 'function')
		h.fetchTrubaCatalog(false);
	var cfg = state.trubaConfig || {};
	var subTab = state.proxyRoutingSubTab === 'test' ? 'test' : 'routes';
	var tabs = E('div', { 'class': 'xui-subtabs', 'role': 'tablist' }, [
		{ id: 'routes', label: 'Маршруты' }, { id: 'test', label: 'Тест маршрута' }
	].map(function(tab) {
		return E('button', {
			'type': 'button', 'class': 'xui-subtab' + (subTab === tab.id ? ' active' : ''),
			'role': 'tab', 'aria-selected': subTab === tab.id ? 'true' : 'false',
			'click': function() {
				state.proxyRoutingSubTab = tab.id;
				renderPanel(h);
			}
		}, tab.label);
	}));
	var content = subTab === 'test' ? buildRouteTester(ctx, h, cfg) : buildRoutesTable(ctx, h, cfg);
	return E('div', { 'id': 'sm-proxy-sections-panel', 'class': 'xui-wrap', 'style': 'display:flex;flex-direction:column;gap:12px;' }, [tabs, content]);
}

return baseclass.extend({
	buildProxySectionsPanel: buildProxySectionsPanel
});
