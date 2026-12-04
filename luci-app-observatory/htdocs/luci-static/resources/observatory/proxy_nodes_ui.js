'use strict';
'require baseclass';
'require ui';
'require observatory.truba_api as truba_api';
'require observatory.utils as utils';
'require observatory.icons as icons';

function toArray(val) {
	if (Array.isArray(val))
		return val.map(function(x) { return String(x || '').trim(); }).filter(Boolean);
	if (val == null || val === '') return [];
	return String(val).split(/[\n,;]+/).map(function(x) { return x.trim(); }).filter(Boolean);
}

function outboundId(ob) {
	return String((ob && (ob.id || ob['.name'] || ob.tag || ob.name)) || '');
}

function isBuiltinOutbound(ob) {
	var id = outboundId(ob).toLowerCase();
	var type = String((ob && ob.type) || '').toLowerCase();
	return id === 'direct' || id === 'blocked' || id === 'block' || type === 'direct' || type === 'block';
}

function isBuiltinKind(ob, kind) {
	var id = outboundId(ob).toLowerCase();
	var type = String((ob && ob.type) || '').toLowerCase();
	return kind === 'direct' ? (id === 'direct' || type === 'direct') : (id === 'blocked' || id === 'block' || type === 'block');
}

function saveResponseError(res, fallback) {
	if (!res || typeof res !== 'object' || Array.isArray(res))
		return fallback || 'Пустой или некорректный ответ RPC';
	if (res.ok !== true)
		return String(res.error || res.message || fallback || 'RPC не подтвердил операцию');
	return '';
}

function refreshAfterSave(helpers) {
	if (!helpers || typeof helpers.fetchTrubaConfig !== 'function') return Promise.resolve();
	try { return Promise.resolve(helpers.fetchTrubaConfig(true)); }
	catch (err) { return Promise.reject(err); }
}

function renderPanel(helpers) {
	if (helpers && typeof helpers.renderSubTabPanel === 'function') helpers.renderSubTabPanel();
}

function setSwitchState(btn, checked) {
	if (!btn) return;
	btn._smChecked = !!checked;
	btn.setAttribute('aria-pressed', checked ? 'true' : 'false');
	btn.setAttribute('aria-label', checked ? 'Включено' : 'Отключено');
}

function makeSwitchBtn(opts) {
	opts = opts || {};
	var btn = E('button', {
		'type': 'button',
		'class': 'xui-switch',
		'aria-pressed': opts.checked ? 'true' : 'false',
		'aria-label': opts.checked ? 'Включено' : 'Отключено',
		'title': opts.title || 'Включить или отключить',
		'disabled': opts.disabled ? 'disabled' : null
	});
	btn._smChecked = !!opts.checked;
	btn.addEventListener('click', function() {
		var next = !btn._smChecked;
		setSwitchState(btn, next);
		if (typeof opts.onChange === 'function') opts.onChange(next, btn);
	});
	return btn;
}

function formRow(label, control, hint) {
	return E('div', { 'class': 'xui-form-row' }, [
		E('label', { 'class': 'xui-form-label' }, label),
		E('div', { 'class': 'xui-form-ctrl' }, utils.notNull([
			control,
			hint ? E('span', { 'class': 'obs-px-field-hint' }, hint) : null
		]))
	]);
}

function applyThemeToBackdrop(backdrop) {
	if (!backdrop || typeof document === 'undefined') return;
	var src = document.querySelector('.sm-wrap') || document.documentElement;
	var rootEl = document.documentElement;
	if (!src || typeof src.getAttribute !== 'function') return;
	['data-sm-theme', 'data-sm-mode', 'data-sm-density', 'data-sm-font', 'data-sm-font-size'].forEach(function(attr) {
		var val = src.getAttribute(attr) || (rootEl && rootEl.getAttribute(attr));
		if (val) backdrop.setAttribute(attr, val);
	});
}

function openModal(opts) {
	opts = opts || {};
	var previousFocus = typeof document !== 'undefined' ? document.activeElement : null;
	var titleId = 'xui-modal-title-' + Date.now() + '-' + Math.floor(Math.random() * 1000);
	var body = E('div', { 'class': 'xui-modal-body' });
	var foot = E('div', { 'class': 'xui-modal-foot' });
	var modal = E('div', {
		'class': 'xui-modal' + (opts.wide ? ' wide' : ''),
		'role': 'dialog',
		'aria-modal': 'true',
		'aria-labelledby': titleId
	});
	var backdrop = E('div', { 'class': 'xui-modal-backdrop' }, modal);
	applyThemeToBackdrop(backdrop);
	var closed = false;

	function close() {
		if (closed) return;
		closed = true;
		document.removeEventListener('keydown', onKey);
		if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
		if (previousFocus && previousFocus.isConnected && typeof previousFocus.focus === 'function')
			previousFocus.focus({ preventScroll: true });
		if (typeof opts.onClose === 'function') opts.onClose();
	}

	function onKey(ev) {
		if (ev.key === 'Escape') {
			ev.preventDefault();
			close();
		}
	}

	var closeBtn = E('button', {
		'type': 'button',
		'class': 'xui-icon-btn',
		'aria-label': 'Закрыть окно',
		'click': close
	}, icons.svg('close', { size: 15 }));
	modal.appendChild(E('div', { 'class': 'xui-modal-head' }, [
		E('span', { 'id': titleId }, opts.title || ''),
		closeBtn
	]));
	if (opts.content) body.appendChild(opts.content);
	modal.appendChild(body);
	if (opts.footer && opts.footer.length) {
		opts.footer.forEach(function(el) { if (el) foot.appendChild(el); });
		modal.appendChild(foot);
	}
	backdrop.addEventListener('click', function(ev) {
		if (ev.target === backdrop && opts.dismissible !== false) close();
	});
	document.addEventListener('keydown', onKey);
	document.body.appendChild(backdrop);
	setTimeout(function() {
		var target = body.querySelector('input:not([type="hidden"]), textarea, select, button');
		if (target && typeof target.focus === 'function') target.focus({ preventScroll: true });
		else closeBtn.focus({ preventScroll: true });
	}, 0);
	return { backdrop: backdrop, modal: modal, body: body, foot: foot, close: close };
}

function openConfirm(opts) {
	var confirmBtn = E('button', { 'type': 'button', 'class': 'xui-btn danger' }, opts.confirmLabel || 'Подтвердить');
	var modal = openModal({
		title: opts.title || 'Подтверждение',
		content: E('div', { 'class': 'xui-alert warn' }, opts.message || 'Подтвердите действие.'),
		footer: [
			E('button', { 'type': 'button', 'class': 'xui-btn ghost', 'click': function() { modal.close(); } }, 'Отмена'),
			confirmBtn
		]
	});
	confirmBtn.addEventListener('click', function() {
		modal.close();
		if (typeof opts.onConfirm === 'function') opts.onConfirm();
	});
	return modal;
}

function positionPortalMenu(menu, trigger, alignRight) {
	if (!menu || !trigger || typeof window === 'undefined') return;
	var rect = trigger.getBoundingClientRect();
	var vw = window.innerWidth || document.documentElement.clientWidth || 1024;
	var vh = window.innerHeight || document.documentElement.clientHeight || 768;
	var pad = 8;
	var gap = 4;
	menu.style.visibility = 'hidden';
	menu.style.top = '0px';
	menu.style.left = '0px';
	menu.hidden = false;
	var mRect = menu.getBoundingClientRect();
	var mw = mRect.width || 220;
	var mh = mRect.height || 160;
	var left = alignRight ? (rect.right - mw) : rect.left;
	left = Math.max(pad, Math.min(left, vw - mw - pad));
	var spaceBelow = vh - rect.bottom - gap - pad;
	var spaceAbove = rect.top - gap - pad;
	var top;
	if (spaceBelow >= mh || spaceBelow >= spaceAbove) {
		top = rect.bottom + gap;
		if (top + mh > vh - pad) top = Math.max(pad, vh - mh - pad);
	} else {
		top = rect.top - mh - gap;
		if (top < pad) top = pad;
	}
	menu.style.left = Math.round(left) + 'px';
	menu.style.top = Math.round(top) + 'px';
	menu.style.visibility = '';
}

function buildDropdown(trigger, items, right) {
	var wrap = E('div', { 'class': 'xui-dropdown' });
	var menu = E('div', { 'class': 'xui-dropdown-portal', 'role': 'menu', 'hidden': 'hidden' });
	var open = false;
	trigger.setAttribute('aria-haspopup', 'menu');
	trigger.setAttribute('aria-expanded', 'false');

	function cleanup() {
		document.removeEventListener('click', onDocumentClick);
		document.removeEventListener('keydown', onDocumentKey);
		window.removeEventListener('scroll', onScrollOrResize, true);
		window.removeEventListener('resize', onScrollOrResize);
		if (menu.parentNode) menu.parentNode.removeChild(menu);
		if (typeof window !== 'undefined' && window._xuiActiveDropdownClose === close)
			window._xuiActiveDropdownClose = null;
	}
	function close() {
		open = false;
		menu.hidden = true;
		trigger.setAttribute('aria-expanded', 'false');
		cleanup();
	}
	function onDocumentClick(ev) {
		if (!wrap.isConnected || !trigger.isConnected) { close(); return; }
		if (!wrap.contains(ev.target) && !menu.contains(ev.target)) close();
	}
	function onDocumentKey(ev) {
		if (!trigger.isConnected) { close(); return; }
		if (ev.key === 'Escape') {
			ev.preventDefault();
			close();
			if (trigger.isConnected) trigger.focus({ preventScroll: true });
		}
	}
	function onScrollOrResize(ev) {
		if (ev && ev.type === 'scroll' && ev.target && (ev.target === menu || (menu.contains && menu.contains(ev.target))))
			return;
		close();
	}
	function show() {
		if (typeof window !== 'undefined' && typeof window._xuiActiveDropdownClose === 'function' && window._xuiActiveDropdownClose !== close) {
			try { window._xuiActiveDropdownClose(); } catch (_) {}
		}
		open = true;
		applyThemeToBackdrop(menu);
		document.body.appendChild(menu);
		positionPortalMenu(menu, trigger, !!right);
		trigger.setAttribute('aria-expanded', 'true');
		if (typeof window !== 'undefined') window._xuiActiveDropdownClose = close;
		document.addEventListener('click', onDocumentClick);
		document.addEventListener('keydown', onDocumentKey);
		window.addEventListener('scroll', onScrollOrResize, true);
		window.addEventListener('resize', onScrollOrResize);
	}
	trigger.addEventListener('click', function(ev) {
		ev.stopPropagation();
		if (open) close(); else show();
	});
	items.forEach(function(item) {
		if (!item) return;
		if (item.sep) {
			menu.appendChild(E('div', { 'class': 'xui-dropdown-sep', 'role': 'separator' }));
			return;
		}
		menu.appendChild(E('button', {
			'type': 'button',
			'role': 'menuitem',
			'class': 'xui-dropdown-item' + (item.danger ? ' danger' : ''),
			'disabled': item.disabled ? 'disabled' : null,
			'click': function(ev) {
				ev.stopPropagation();
				if (item.disabled) return;
				close();
				if (typeof item.onClick === 'function') item.onClick();
			}
		}, utils.notNull([
			item.icon ? icons.svg(item.icon, { size: 14, class: 'obs-inline-icon' }) : null,
			E('span', {}, item.label)
		])));
	});
	wrap.appendChild(trigger);
	return wrap;
}

function copyText(text) {
	var value = String(text || '');
	if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText)
		return navigator.clipboard.writeText(value);
	return new Promise(function(resolve, reject) {
		var area = document.createElement('textarea');
		area.value = value;
		area.style.position = 'fixed';
		area.style.opacity = '0';
		document.body.appendChild(area);
		area.select();
		try {
			if (!document.execCommand('copy')) throw new Error('copy failed');
			resolve();
		} catch (err) { reject(err); }
		document.body.removeChild(area);
	});
}

function parseSubInfo(raw) {
	if (!raw) return null;
	if (typeof raw === 'object') return raw;
	var s = String(raw).trim();
	if (!s) return null;
	if (s.charAt(0) === '{') {
		try { return JSON.parse(s); } catch (_) {}
	}
	var out = {};
	s.split(/[;,]/).forEach(function(part) {
		var kv = part.split('=');
		if (kv.length !== 2) return;
		var n = Number(kv[1].trim());
		if (isFinite(n)) out[kv[0].trim().toLowerCase()] = n;
	});
	return out;
}

function formatExpireDate(val) {
	var n = Number(val);
	if (!isFinite(n) || n <= 0) return '';
	var d = new Date(n < 1e12 ? n * 1000 : n);
	if (!isFinite(d.getTime())) return '';
	var pad = function(x) { return x < 10 ? '0' + x : String(x); };
	return pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear();
}

function formatDateTime(val) {
	if (val == null || val === '') return '';
	var s = String(val).trim();
	var ts = /^\d+(\.\d+)?$/.test(s) ? Number(s) : Date.parse(s);
	if (!isFinite(ts) || ts <= 0) return s;
	var d = new Date(ts < 1e12 ? ts * 1000 : ts);
	if (!isFinite(d.getTime())) return s;
	var pad = function(x) { return x < 10 ? '0' + x : String(x); };
	return pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

function buildDetourChoices(cfg, excludeId) {
	var list = [{ value: '', label: 'Без цепочки (напрямую в WAN)' }];
	((cfg && cfg.outbounds) || []).forEach(function(o) {
		var id = outboundId(o);
		if (!id || id === excludeId || isBuiltinOutbound(o)) return;
		list.push({ value: id, label: 'Через ' + (o.name || id) + ' (' + (o.type || 'node') + ')' });
	});
	return list;
}

function buildDetourSelect(cfg, draft, excludeId) {
	var select = E('select', { 'class': 'obs-inp' }, buildDetourChoices(cfg, excludeId).map(function(d) {
		return E('option', { 'value': d.value, 'selected': String(draft.detour || '') === d.value ? 'selected' : null }, d.label);
	}));
	select.addEventListener('change', function() { draft.detour = select.value; });
	return select;
}

function uriQueryValue(raw, key) {
	var match = String(raw || '').match(new RegExp('[?&]' + key + '=([^&#]+)', 'i'));
	if (!match) return '';
	try { return decodeURIComponent(match[1]); } catch (_) { return match[1]; }
}

function outboundProtocol(ob) {
	var type = String(ob.type || '').toLowerCase();
	if (!type && ob.raw_uri) type = String(ob.raw_uri).split(':')[0].toLowerCase();
	return type || 'node';
}

function outboundTags(ob, opts) {
	opts = opts || {};
	var type = outboundProtocol(ob);
	var tags = [];
	if (isBuiltinKind(ob, 'direct')) {
		tags.push({ text: 'direct', cls: 'direct' }, { text: 'freedom', cls: 'muted' });
	} else if (isBuiltinKind(ob, 'block')) {
		tags.push({ text: 'blocked', cls: 'block' }, { text: 'blackhole', cls: 'muted' });
	} else if (type === 'urltest' || type === 'selector') {
		tags.push({ text: type, cls: 'balancer' });
	} else if (type === 'interface') {
		tags.push({ text: 'interface', cls: 'proto' });
		var devName = ob.bind_interface || ob.server || '';
		if (devName) tags.push({ text: String(devName), cls: 'net' });
	} else {
		tags.push({ text: type, cls: 'proto' });
		var transport = String((ob.transport && ob.transport.type) || ob.transport || uriQueryValue(ob.raw_uri, 'type') || '').toLowerCase();
		if (transport && (opts.showTcp || transport !== 'tcp')) tags.push({ text: transport, cls: 'transport' });
		else if (opts.showTcp && !transport && (type === 'vless' || type === 'vmess' || type === 'trojan' || type === 'ss' || type === 'shadowsocks'))
			tags.push({ text: 'tcp', cls: 'transport' });
		var security = String(ob.security || (ob.tls && ob.tls.enabled ? (ob.tls.reality && ob.tls.reality.enabled ? 'reality' : 'tls') : '') || uriQueryValue(ob.raw_uri, 'security') || '').toLowerCase();
		if (security && security !== 'none') tags.push({ text: security, cls: 'tls' });
	}
	var subName = ob.subscription_name || ob.subscription || ob.subscription_id || ob.sub_id;
	if (subName) tags.push({ text: String(subName), cls: opts.mutedSub ? 'muted' : 'net' });
	if (ob.enabled === '0' || ob.enabled === 0 || ob.enabled === false) tags.push({ text: 'off', cls: 'muted' });
	return tags;
}

function outboundAddress(ob) {
	if (isBuiltinOutbound(ob)) return '—';
	var proto = outboundProtocol(ob);
	if (proto === 'urltest' || proto === 'selector')
		return toArray(ob.members).length + ' участников';
	if (proto === 'interface')
		return 'dev: ' + (ob.bind_interface || ob.server || '—');
	var server = ob.server || (ob.peers && ob.peers[0] && ob.peers[0].address) || '';
	var port = ob.port || ob.server_port || (ob.peers && ob.peers[0] && ob.peers[0].port) || '';
	return server ? String(server) + (port ? ':' + port : '') : '—';
}

function countryFlag(code) {
	var cc = String(code || '').trim().toUpperCase();
	if (!/^[A-Z]{2}$/.test(cc) || typeof String.fromCodePoint !== 'function') return '';
	return String.fromCodePoint(127397 + cc.charCodeAt(0), 127397 + cc.charCodeAt(1));
}

function outboundCountry(ob) {
	var code = ob.country_code || ob.countryCode || '';
	var name = ob.country || ob.country_name || '';
	var flag = countryFlag(code);
	if (!name && /^[A-Za-z]{2}$/.test(String(code || ''))) name = String(code).toUpperCase();
	return (flag ? flag + ' ' : '') + (name || '—');
}

function outboundExitIp(ctx, ob) {
	var id = outboundId(ob);
	var name = String(ob.name || id);
	var status = ctx.state.trubaStatus || {};
	var proxy = ctx.state.proxyData || {};
	var maps = [status.exit_ips, status.outbound_ips, proxy.exit_ips, proxy.outbound_ips];
	var value = ob.exit_ip || ob.exitIp || ob.egress_ip || ob.external_ip || '';
	for (var i = 0; !value && i < maps.length; i++) {
		if (maps[i]) value = maps[i][id] || maps[i][name] || '';
	}
	return String(value || '');
}

function outboundTraffic(ctx, ob) {
	var ref = String((ob && ob.ref) || '');
	var id = outboundId(ob);
	var name = String((ob && (ob.name || ob.tag)) || id);
	var rows = (ctx.state.proxyData && Array.isArray(ctx.state.proxyData.by_outbound)) ? ctx.state.proxyData.by_outbound : [];
	for (var i = 0; i < rows.length; i++) {
		var row = rows[i] || {};
		var rowKey = String(row.name || row.tag || row.outbound || '');
		if (!rowKey) continue;
		if (rowKey !== id && rowKey !== name && (!ref || rowKey !== ref)) continue;
		return {
			up: Number(row.ul_bytes != null ? row.ul_bytes : (row.upload_bytes != null ? row.upload_bytes : row.upload)) || 0,
			down: Number(row.dl_bytes != null ? row.dl_bytes : (row.download_bytes != null ? row.download_bytes : row.download)) || 0
		};
	}
	return null;
}

function getStoredDelay(ctx, ob) {
	var ref = String((ob && ob.ref) || '');
	var id = outboundId(ob);
	var name = String((ob && (ob.name || ob.tag)) || id);
	var own = ctx.state.proxyOutboundDelays || {};
	var live = (ctx.state.proxyData && ctx.state.proxyData.nodes_delay) || {};
	if (ref && own[ref] != null) return own[ref];
	if (own[id] != null) return own[id];
	if (own[name] != null) return own[name];
	if (ref && live[ref] != null) return live[ref];
	if (live[id] != null) return live[id];
	return live[name];
}

function testDelayFromResponse(res) {
	if (!res || res.ok === false || res.status === 'error') return 0;
	var nested = res.result || res.test || {};
	var value = res.delay_ms != null ? res.delay_ms
		: (res.latency_ms != null ? res.latency_ms
			: (res.delay != null ? res.delay
				: (res.latency != null ? res.latency : (nested.delay_ms != null ? nested.delay_ms : nested.delay))));
	var n = Number(value);
	return isFinite(n) && n > 0 ? n : 0;
}

function runOutboundTest(ctx, helpers, ob, quiet) {
	var id = String((ob && ob.ref) || outboundId(ob) || '');
	var label = String((ob && (ob.name || ob.tag)) || id);
	if (!id || isBuiltinOutbound(ob)) return Promise.resolve(null);
	if (!ctx.state.proxyOutboundTesting) ctx.state.proxyOutboundTesting = {};
	if (!ctx.state.proxyOutboundDelays) ctx.state.proxyOutboundDelays = {};
	if (ctx.state.proxyOutboundTesting[id]) return Promise.resolve(null);
	var mode = ctx.state.proxyOutboundTestMode || 'tcp';
	ctx.state.proxyOutboundTesting[id] = true;
	renderPanel(helpers);
	return truba_api.testOutbound(id, mode).then(function(res) {
		ctx.state.proxyOutboundDelays[id] = testDelayFromResponse(res);
		if (!ctx.state.proxyData) ctx.state.proxyData = {};
		if (!ctx.state.proxyData.nodes_delay) ctx.state.proxyData.nodes_delay = {};
		ctx.state.proxyData.nodes_delay[id] = ctx.state.proxyOutboundDelays[id];
		if (!quiet) {
			var delay = ctx.state.proxyOutboundDelays[id];
			ui.addNotification(null, E('p', label + ': ' + (delay > 0 ? Math.round(delay) + ' ms' : 'таймаут')), delay > 0 ? 'info' : 'warning');
		}
		return res;
	}).catch(function(err) {
		ctx.state.proxyOutboundDelays[id] = 0;
		if (!quiet) ui.addNotification(null, E('p', 'Ошибка теста ' + label + ': ' + (err ? err.message : '')), 'danger');
		return null;
	}).then(function(result) {
		delete ctx.state.proxyOutboundTesting[id];
		renderPanel(helpers);
		return result;
	});
}

function saveOutbound(ctx, helpers, payload, label, onSaved) {
	return truba_api.saveOutbound(payload).then(function(res) {
		var error = saveResponseError(res, 'RPC saveOutbound вернул пустой ответ');
		if (error) throw new Error(error);
		ui.addNotification(null, E('p', label || 'Исходящий сохранён'), 'info');
		return refreshAfterSave(helpers).then(function() {
			if (typeof onSaved === 'function') onSaved(res);
			return res;
		});
	}).catch(function(err) {
		ui.addNotification(null, E('p', 'Ошибка сохранения исходящего: ' + (err ? err.message : '')), 'danger');
		return null;
	});
}

function openBuiltinInfo(ob) {
	var direct = isBuiltinKind(ob, 'direct');
	openModal({
		title: direct ? 'Встроенный Direct' : 'Встроенный Block',
		content: E('div', { 'class': 'xui-alert info' }, direct
			? 'Direct использует freedom и отправляет трафик напрямую в WAN. Этот системный исходящий нельзя удалить или отключить.'
			: 'Blocked использует blackhole и отбрасывает трафик. Этот системный исходящий нельзя удалить или отключить.')
	});
}

function openOutboundEditor(ctx, helpers, editOb) {
	var cfg = ctx.state.trubaConfig || {};
	var editing = !!editOb;
	var ob = editOb || {};
	var draft = {
		id: outboundId(ob),
		name: ob.name || ob.tag || '',
		enabled: ob.enabled !== '0' && ob.enabled !== false && ob.enabled !== 0,
		type: outboundProtocol(ob),
		raw_uri: ob.raw_uri || '',
		server: ob.server || '',
		port: ob.port || ob.server_port || '',
		bind_interface: ob.bind_interface || (outboundProtocol(ob) === 'interface' ? (ob.server || '') : ''),
		detour: ob.detour || '',
		group_mode: ob.group_mode === 'selector' || ob.type === 'selector' ? 'selector' : 'urltest',
		members: toArray(ob.members)
	};
	var mode = draft.type === 'interface'
		? 'interface'
		: (draft.type === 'urltest' || draft.type === 'selector'
			? 'group'
			: (draft.raw_uri ? 'uri' : (editing && draft.server ? 'manual' : 'uri')));
	var parseTimer = null;
	var parseSeq = 0;
	var saving = false;
	var saveBtn = E('button', { 'type': 'button', 'class': 'xui-btn primary' }, editing ? 'Сохранить' : 'Добавить');
	var modal = openModal({
		title: editing ? 'Редактировать исходящий' : 'Добавить исходящий',
		wide: true,
		footer: [
			E('button', { 'type': 'button', 'class': 'xui-btn ghost', 'click': function() { if (!saving) modal.close(); } }, 'Отмена'),
			saveBtn
		],
		onClose: function() { if (parseTimer) clearTimeout(parseTimer); }
	});

	function setSaving(value) {
		saving = value;
		saveBtn.disabled = value;
		saveBtn.textContent = value ? 'Сохранение…' : (editing ? 'Сохранить' : 'Добавить');
	}

	function basePayload() {
		return {
			id: draft.id || undefined,
			name: String(draft.name || '').trim(),
			enabled: draft.enabled ? '1' : '0',
			detour: draft.detour || ''
		};
	}

	function persist(payload) {
		if (!payload.name) {
			ui.addNotification(null, E('p', 'Укажите название исходящего'), 'warning');
			return;
		}
		setSaving(true);
		saveOutbound(ctx, helpers, payload, 'Исходящий «' + payload.name + '» сохранён', function() { modal.close(); }).then(function() {
			setSaving(false);
		});
	}

	function renderUriMode(host) {
		var raw = E('textarea', {
			'class': 'obs-inp obs-px-textarea obs-mono',
			'rows': '4',
			'placeholder': 'vless://, vmess://, trojan://, ss://, hysteria2://, tuic://, socks://, http:// или WireGuard / AmneziaWG конфиг'
		}, draft.raw_uri);
		var previewHost = E('div', {});
		raw.addEventListener('input', function() {
			draft.raw_uri = raw.value;
			if (parseTimer) clearTimeout(parseTimer);
			parseTimer = setTimeout(parsePreview, 350);
		});

		function parsePreview() {
			var value = String(draft.raw_uri || '').trim();
			var seq = ++parseSeq;
			if (!value) {
				previewHost.innerHTML = '';
				previewHost.appendChild(E('div', { 'class': 'xui-alert info' }, 'Вставьте ссылку для автоматического разбора и предпросмотра.'));
				return;
			}
			previewHost.innerHTML = '';
			previewHost.appendChild(E('div', { 'class': 'xui-alert info' }, 'Разбор ссылки…'));
			truba_api.parseUri(value).then(function(res) {
				if (seq !== parseSeq) return;
				previewHost.innerHTML = '';
				if (!res || res.ok !== true) {
					previewHost.appendChild(E('div', { 'class': 'xui-alert err' }, (res && res.error) || 'Не удалось разобрать ссылку'));
					return;
				}
				var parsed = res.outbound || {};
				draft.type = res.type || parsed.type || draft.type;
				draft.server = parsed.server || (parsed.peers && parsed.peers[0] && parsed.peers[0].address) || '';
				draft.port = parsed.server_port || parsed.port || (parsed.peers && parsed.peers[0] && parsed.peers[0].port) || '';
				if (!draft.name && res.name) draft.name = res.name;
				previewHost.appendChild(E('div', { 'class': 'xui-card' }, [
					E('div', { 'class': 'xui-card-head' }, [
						E('strong', {}, res.name || parsed.tag || draft.name || 'Предпросмотр'),
						E('span', { 'class': 'xui-tag proto' }, String(draft.type || 'node'))
					]),
					E('div', { 'class': 'xui-card-body' }, [
						E('div', { 'class': 'xui-node-meta', 'style': 'margin-bottom:10px;' }, outboundTags({
							type: draft.type,
							raw_uri: value,
							transport: parsed.transport,
							tls: parsed.tls
						}).map(function(tag) { return E('span', { 'class': 'xui-tag ' + tag.cls }, tag.text); })),
						E('pre', { 'class': 'obs-mono obs-px-code-block', 'style': 'max-height:230px;overflow:auto;margin:0;' }, JSON.stringify(parsed, null, 2))
					])
				]));
			}).catch(function(err) {
				if (seq !== parseSeq) return;
				previewHost.innerHTML = '';
				previewHost.appendChild(E('div', { 'class': 'xui-alert err' }, err ? err.message : 'Ошибка parseUri'));
			});
		}

		var nameIn = E('input', { 'type': 'text', 'class': 'obs-inp', 'value': draft.name, 'placeholder': 'Название узла' });
		nameIn.addEventListener('input', function() { draft.name = nameIn.value; });
		host.appendChild(E('div', { 'class': 'xui-form' }, [
			formRow('Ссылка / URI', raw),
			formRow('Название', nameIn),
			formRow('Detour', buildDetourSelect(cfg, draft, draft.id), 'Необязательная цепочка через другой исходящий.'),
			formRow('Состояние', makeSwitchBtn({ checked: draft.enabled, onChange: function(next) { draft.enabled = next; } })),
			previewHost
		]));
		if (draft.raw_uri) parsePreview(); else parsePreview();
	}

	function renderManualMode(host) {
		var nameIn = E('input', { 'type': 'text', 'class': 'xui-input obs-inp', 'value': draft.name, 'placeholder': 'Например: Frankfurt 01' });
		nameIn.addEventListener('input', function() { draft.name = nameIn.value; });
		var types = ['vless', 'vmess', 'trojan', 'ss', 'hysteria2', 'tuic', 'wireguard', 'amneziawg', 'socks', 'http'];
		if (types.indexOf(draft.type) < 0) draft.type = 'vless';
		var typeSel = E('select', { 'class': 'xui-select obs-inp' }, types.map(function(type) {
			return E('option', { 'value': type, 'selected': draft.type === type ? 'selected' : null }, type);
		}));
		typeSel.addEventListener('change', function() { draft.type = typeSel.value; });
		var serverIn = E('input', { 'type': 'text', 'class': 'xui-input obs-inp obs-mono', 'value': draft.server, 'placeholder': 'server.example.com' });
		serverIn.addEventListener('input', function() { draft.server = serverIn.value; });
		var portIn = E('input', { 'type': 'number', 'class': 'xui-input obs-inp obs-mono', 'min': '1', 'max': '65535', 'value': draft.port, 'placeholder': '443' });
		portIn.addEventListener('input', function() { draft.port = portIn.value; });
		host.appendChild(E('div', { 'class': 'xui-form' }, [
			formRow('Название', nameIn),
			formRow('Протокол', typeSel),
			formRow('Сервер', serverIn),
			formRow('Порт', portIn),
			formRow('Detour', buildDetourSelect(cfg, draft, draft.id)),
			formRow('Состояние', makeSwitchBtn({ checked: draft.enabled, onChange: function(next) { draft.enabled = next; } })),
			E('div', { 'class': 'xui-alert info' }, 'Для REALITY, XHTTP и других расширенных параметров используйте режим «Ссылка / URI» — исходная ссылка сохраняется без потери настроек.')
		]));
	}

	function renderGroupMode(host) {
		var nameIn = E('input', { 'type': 'text', 'class': 'xui-input obs-inp', 'value': draft.name, 'placeholder': 'Auto-Fastest или Выбор локации' });
		nameIn.addEventListener('input', function() { draft.name = nameIn.value; });
		var typeSel = E('select', { 'class': 'xui-select obs-inp' }, [
			E('option', { 'value': 'urltest', 'selected': draft.group_mode === 'urltest' ? 'selected' : null }, 'URLTest — автоматический выбор по задержке'),
			E('option', { 'value': 'selector', 'selected': draft.group_mode === 'selector' ? 'selected' : null }, 'Selector — ручной выбор')
		]);
		typeSel.addEventListener('change', function() { draft.group_mode = typeSel.value; });
		var candidates = [];
		(cfg.outbounds || []).forEach(function(item) {
			var id = outboundId(item);
			if (!id || id === draft.id || isBuiltinOutbound(item)) return;
			candidates.push({ id: id, label: (item.name || id) + ' · ' + outboundProtocol(item) });
		});
		(cfg.subscriptions || []).forEach(function(sub) {
			var id = outboundId(sub);
			if (id) candidates.push({ id: id, label: '☁ ' + (sub.name || id) });
		});
		var memberList = E('div', { 'class': 'xui-checkbox-list' });
		if (!candidates.length) memberList.appendChild(E('div', { 'class': 'xui-alert info' }, 'Сначала добавьте исходящие или подписки.'));
		candidates.forEach(function(item) {
			var checkbox = E('input', { 'type': 'checkbox', 'class': 'xui-cb' });
			checkbox.checked = draft.members.indexOf(item.id) >= 0;
			checkbox.addEventListener('change', function() {
				var idx = draft.members.indexOf(item.id);
				if (checkbox.checked && idx < 0) draft.members.push(item.id);
				else if (!checkbox.checked && idx >= 0) draft.members.splice(idx, 1);
			});
			memberList.appendChild(E('label', { 'class': 'xui-checkbox' }, [checkbox, E('span', {}, item.label)]));
		});
		host.appendChild(E('div', { 'class': 'xui-form' }, [
			formRow('Название', nameIn),
			formRow('Тип группы', typeSel),
			formRow('Участники', memberList),
			formRow('Detour', buildDetourSelect(cfg, draft, draft.id)),
			formRow('Состояние', makeSwitchBtn({ checked: draft.enabled, onChange: function(next) { draft.enabled = next; } }))
		]));
	}

	function renderInterfaceMode(host) {
		var allIfaces = Array.isArray(cfg.system_interfaces) ? cfg.system_interfaces.slice() : [];
		var order = { vpn: 0, wan: 1, other: 2, lan: 3 };
		allIfaces.sort(function(a, b) {
			var oa = order[a && a.kind] != null ? order[a.kind] : 9;
			var ob = order[b && b.kind] != null ? order[b.kind] : 9;
			if (oa !== ob) return oa - ob;
			return String((a && a.device) || '').localeCompare(String((b && b.device) || ''));
		});
		var lastAutoName = '';
		var nameIn = E('input', { 'type': 'text', 'class': 'xui-input obs-inp', 'value': draft.name, 'placeholder': 'Например: WireGuard EU (wg0)' });
		nameIn.addEventListener('input', function() { draft.name = nameIn.value; });
		var ifaceIn = E('input', { 'type': 'text', 'class': 'xui-input obs-inp obs-mono', 'value': draft.bind_interface, 'placeholder': 'wg0, awg0, tun0, eth1, pppoe-wan' });
		var cardsHost = E('div', { 'class': 'xui-iface-grid' });

		function renderIfaceCards() {
			cardsHost.innerHTML = '';
			if (!allIfaces.length) {
				cardsHost.appendChild(E('div', { 'class': 'xui-alert info' }, 'Активные интерфейсы роутера не обнаружены — введите имя интерфейса вручную ниже (например, wg0 или tun0).'));
				return;
			}
			allIfaces.forEach(function(ifc) {
				if (!ifc || !ifc.device) return;
				var selected = String(draft.bind_interface || '').trim() === ifc.device;
				var kindCls = ifc.kind === 'vpn' ? 'proto' : (ifc.kind === 'wan' ? 'net' : 'muted');
				var metaParts = [];
				if (ifc.network) metaParts.push('сеть ' + ifc.network);
				if (ifc.ip) metaParts.push(ifc.ip);
				cardsHost.appendChild(E('button', {
					'type': 'button',
					'class': 'xui-iface-card' + (selected ? ' selected' : ''),
					'click': function() {
						draft.bind_interface = ifc.device;
						ifaceIn.value = ifc.device;
						var autoLbl = (ifc.type ? (ifc.type + ' ') : '') + '(' + ifc.device + ')';
						if (!String(draft.name || '').trim() || draft.name === lastAutoName) {
							draft.name = autoLbl;
							nameIn.value = autoLbl;
							lastAutoName = autoLbl;
						}
						renderIfaceCards();
					}
				}, utils.notNull([
					selected ? E('span', { 'class': 'xui-iface-check', 'aria-hidden': 'true' }, '✓') : null,
					E('div', { 'class': 'xui-iface-top' }, [
						E('span', { 'class': 'xui-iface-name' }, [
							E('span', { 'class': 'xui-iface-dot' + (ifc.up ? ' up' : ''), 'title': ifc.up ? 'Активен' : 'Выкл', 'aria-hidden': 'true' }),
							ifc.device
						]),
						E('span', { 'class': 'xui-tag ' + kindCls }, ifc.type || ifc.proto || ifc.kind || 'net')
					]),
					metaParts.length ? E('div', { 'class': 'xui-iface-meta' }, metaParts.join(' · ')) : null
				])));
			});
		}

		ifaceIn.addEventListener('input', function() {
			draft.bind_interface = ifaceIn.value;
			renderIfaceCards();
		});
		renderIfaceCards();

		host.appendChild(E('div', { 'class': 'xui-form' }, [
			formRow('Интерфейсы роутера', cardsHost, 'Выберите существующий интерфейс OpenWrt (WireGuard, AmneziaWG, OpenVPN, WAN и т.д.).'),
			formRow('Имя интерфейса', ifaceIn, 'Можно указать имя интерфейса вручную, даже если он сейчас не поднят.'),
			formRow('Название', nameIn),
			formRow('Состояние', makeSwitchBtn({ checked: draft.enabled, onChange: function(next) { draft.enabled = next; } })),
			E('div', { 'class': 'xui-alert info' }, 'Создаёт исходящий sing-box (direct с bind_interface), направляющий трафик напрямую через выбранный интерфейс роутера. Его можно использовать в Маршрутизации, DNS и группах.')
		]));
	}

	function renderBody() {
		modal.body.innerHTML = '';
		var modes = [
			{ id: 'uri', label: 'Ссылка / URI' },
			{ id: 'interface', label: 'Интерфейс' },
			{ id: 'manual', label: 'Вручную' },
			{ id: 'group', label: 'Балансировщик / Группа' }
		];
		var seg = E('div', { 'class': 'xui-seg', 'style': 'margin-bottom:14px;' }, modes.map(function(item) {
			return E('button', {
				'type': 'button',
				'class': 'xui-seg-btn' + (mode === item.id ? ' active' : ''),
				'click': function() { mode = item.id; renderBody(); }
			}, item.label);
		}));
		modal.body.appendChild(seg);
		var host = E('div', {});
		modal.body.appendChild(host);
		if (mode === 'interface') renderInterfaceMode(host);
		else if (mode === 'manual') renderManualMode(host);
		else if (mode === 'group') renderGroupMode(host);
		else renderUriMode(host);
	}

	saveBtn.addEventListener('click', function() {
		if (saving) return;
		if (mode === 'interface') {
			var dev = String(draft.bind_interface || '').trim();
			if (!dev || !/^[A-Za-z0-9_.@-]{1,15}$/.test(dev)) {
				ui.addNotification(null, E('p', 'Выберите существующий интерфейс роутера или укажите корректное имя (до 15 символов, напр. wg0)'), 'warning');
				return;
			}
			var payload = Object.assign(basePayload(), {
				name: String(draft.name || '').trim() || dev,
				type: 'interface',
				bind_interface: dev,
				server: dev,
				detour: ''
			});
			persist(payload);
			return;
		}
		if (mode === 'group') {
			if (!draft.members.length) {
				ui.addNotification(null, E('p', 'Выберите хотя бы одного участника группы'), 'warning');
				return;
			}
			persist(Object.assign(basePayload(), {
				type: draft.group_mode,
				group_mode: draft.group_mode,
				members: draft.members.slice()
			}));
			return;
		}
		if (mode === 'manual') {
			if (!String(draft.server || '').trim() || !/^\d+$/.test(String(draft.port || '')) || Number(draft.port) < 1 || Number(draft.port) > 65535) {
				ui.addNotification(null, E('p', 'Укажите сервер и порт от 1 до 65535'), 'warning');
				return;
			}
			persist(Object.assign(basePayload(), {
				type: draft.type,
				server: String(draft.server).trim(),
				port: String(draft.port)
			}));
			return;
		}
		var raw = String(draft.raw_uri || '').trim();
		if (!raw) {
			ui.addNotification(null, E('p', 'Вставьте ссылку исходящего'), 'warning');
			return;
		}
		setSaving(true);
		truba_api.parseUri(raw).then(function(res) {
			if (!res || res.ok !== true) throw new Error((res && res.error) || 'Не удалось разобрать ссылку');
			var parsed = res.outbound || {};
			if (!draft.name) draft.name = res.name || parsed.tag || 'Node';
			persist(Object.assign(basePayload(), {
				name: String(draft.name).trim(),
				type: res.type || parsed.type || 'vless',
				raw_uri: raw,
				server: String(parsed.server || (parsed.peers && parsed.peers[0] && parsed.peers[0].address) || ''),
				port: String(parsed.server_port || parsed.port || (parsed.peers && parsed.peers[0] && parsed.peers[0].port) || '')
			}));
		}).catch(function(err) {
			setSaving(false);
			ui.addNotification(null, E('p', 'Ошибка разбора URI: ' + (err ? err.message : '')), 'danger');
		});
	});
	renderBody();
}

function openSubscriptionEditor(ctx, helpers, editSub, onSaved) {
	var cfg = ctx.state.trubaConfig || {};
	var sub = editSub || {};
	var sid = outboundId(sub);
	var draft = {
		id: sid,
		name: sub.name || '',
		enabled: sub.enabled !== '0' && sub.enabled !== false && sub.enabled !== 0,
		url: sub.url || '',
		format: sub.format || 'auto',
		group_mode: sub.group_mode === 'selector' ? 'selector' : 'urltest',
		update_interval_h: sub.update_interval_h != null ? String(sub.update_interval_h) : '12',
		filter_include: sub.filter_include || '',
		filter_exclude: sub.filter_exclude != null ? sub.filter_exclude : 'Traffic|Expire',
		detour: sub.detour || ''
	};
	var saving = false;
	var saveBtn = E('button', { 'type': 'button', 'class': 'xui-btn primary' }, sid ? 'Сохранить подписку' : 'Добавить подписку');
	var modal = openModal({
		title: sid ? 'Редактировать подписку' : 'Новая подписка',
		wide: true,
		footer: [E('button', { 'type': 'button', 'class': 'xui-btn ghost', 'click': function() { if (!saving) modal.close(); } }, 'Отмена'), saveBtn]
	});
	var form = E('div', { 'class': 'xui-form' });
	function input(key, type, placeholder) {
		var el = E('input', { 'type': type || 'text', 'class': 'obs-inp' + (key === 'url' ? ' obs-mono' : ''), 'value': draft[key], 'placeholder': placeholder || '' });
		el.addEventListener('input', function() { draft[key] = el.value; });
		return el;
	}
	var formatSel = E('select', { 'class': 'obs-inp' }, [
		['auto', 'Автоопределение'], ['base64', 'Base64 / URI-список'], ['singbox', 'Sing-box JSON'], ['clash', 'Clash / Mihomo']
	].map(function(item) { return E('option', { 'value': item[0], 'selected': draft.format === item[0] ? 'selected' : null }, item[1]); }));
	formatSel.addEventListener('change', function() { draft.format = formatSel.value; });
	var groupSel = E('select', { 'class': 'obs-inp' }, [
		E('option', { 'value': 'urltest', 'selected': draft.group_mode === 'urltest' ? 'selected' : null }, 'URLTest'),
		E('option', { 'value': 'selector', 'selected': draft.group_mode === 'selector' ? 'selected' : null }, 'Selector')
	]);
	groupSel.addEventListener('change', function() { draft.group_mode = groupSel.value; });
	[
		formRow('Название', input('name', 'text', 'Main Provider')),
		formRow('URL', input('url', 'url', 'https://provider.example/subscription')),
		formRow('Формат', formatSel),
		formRow('Группа узлов', groupSel),
		formRow('Интервал, часов', input('update_interval_h', 'number', '12')),
		formRow('Include Regex', input('filter_include', 'text', 'NL|DE|FI')),
		formRow('Exclude Regex', input('filter_exclude', 'text', 'Traffic|Expire')),
		formRow('Detour', buildDetourSelect(cfg, draft, '')),
		formRow('Состояние', makeSwitchBtn({ checked: draft.enabled, onChange: function(next) { draft.enabled = next; } }))
	].forEach(function(el) { form.appendChild(el); });
	modal.body.appendChild(form);
	saveBtn.addEventListener('click', function() {
		if (saving) return;
		if (!String(draft.name).trim() || !/^https?:\/\//i.test(String(draft.url).trim())) {
			ui.addNotification(null, E('p', 'Укажите название и корректный HTTP(S) URL'), 'warning');
			return;
		}
		try {
			if (draft.filter_include) new RegExp(draft.filter_include);
			if (draft.filter_exclude) new RegExp(draft.filter_exclude);
		} catch (err) {
			ui.addNotification(null, E('p', 'Некорректное regex-выражение: ' + err.message), 'warning');
			return;
		}
		var interval = Number(draft.update_interval_h);
		if (!isFinite(interval) || interval < 1 || interval > 8760) {
			ui.addNotification(null, E('p', 'Интервал должен быть от 1 до 8760 часов'), 'warning');
			return;
		}
		saving = true;
		saveBtn.disabled = true;
		saveBtn.textContent = 'Сохранение…';
		truba_api.saveSubscription({
			id: draft.id || undefined,
			name: String(draft.name).trim(),
			enabled: draft.enabled ? '1' : '0',
			url: String(draft.url).trim(),
			format: draft.format,
			group_mode: draft.group_mode,
			update_interval_h: String(interval),
			filter_include: String(draft.filter_include).trim(),
			filter_exclude: String(draft.filter_exclude).trim(),
			detour: draft.detour || ''
		}).then(function(res) {
			var error = saveResponseError(res, 'RPC saveSubscription вернул пустой ответ');
			if (error) throw new Error(error);
			ui.addNotification(null, E('p', 'Подписка «' + draft.name + '» сохранена'), 'info');
			return refreshAfterSave(helpers).then(function() {
				modal.close();
				if (typeof onSaved === 'function') onSaved();
			});
		}).catch(function(err) {
			ui.addNotification(null, E('p', 'Ошибка сохранения подписки: ' + (err ? err.message : '')), 'danger');
		}).then(function() {
			saving = false;
			saveBtn.disabled = false;
			saveBtn.textContent = sid ? 'Сохранить подписку' : 'Добавить подписку';
		});
	});
}

function refreshSubscription(ctx, helpers, sub, onDone) {
	var sid = outboundId(sub);
	if (!ctx.state.trubaSubRefreshing) ctx.state.trubaSubRefreshing = {};
	if (ctx.state.trubaSubRefreshing[sid]) return;
	ctx.state.trubaSubRefreshing[sid] = true;
	if (typeof onDone === 'function') onDone();
	renderPanel(helpers);
	truba_api.refreshSubscription(sid, {
		onProgress: function(st) {
			if (!st) return;
			var msg = st.message || st.step;
			if (msg) ctx.state.trubaSubStep = String(msg);
		}
	}).then(function(res) {
		if (!res || res.ok !== true) throw new Error((res && (res.detail || res.error || res.message)) || 'Ошибка обновления');
		ui.addNotification(null, E('p', 'Подписка «' + (sub.name || sid) + '» обновлена'), 'info');
		return refreshAfterSave(helpers);
	}).catch(function(err) {
		var msg = (err && (err.detail || err.message)) || '';
		if (helpers && typeof helpers.notifyActionError === 'function') helpers.notifyActionError('Ошибка обновления подписки', msg);
		else ui.addNotification(null, E('p', 'Ошибка обновления подписки: ' + msg), 'danger');
	}).then(function() {
		delete ctx.state.trubaSubRefreshing[sid];
		ctx.state.trubaSubStep = '';
		if (typeof onDone === 'function') onDone();
		renderPanel(helpers);
	});
}

function deleteSubscription(ctx, helpers, sub, onDone) {
	var sid = outboundId(sub);
	openConfirm({
		title: 'Удалить подписку',
		message: 'Удалить подписку «' + (sub.name || sid) + '» и её кэшированные узлы?',
		confirmLabel: 'Удалить',
		onConfirm: function() {
			truba_api.deleteSubscription(sid).then(function(res) {
				var error = saveResponseError(res, 'Не удалось удалить подписку');
				if (error) throw new Error(error);
				ui.addNotification(null, E('p', 'Подписка удалена'), 'info');
				return refreshAfterSave(helpers);
			}).then(function() {
				if (typeof onDone === 'function') onDone();
				renderPanel(helpers);
			}).catch(function(err) {
				ui.addNotification(null, E('p', 'Ошибка удаления подписки: ' + (err ? err.message : '')), 'danger');
			});
		}
	});
}

function openSubscriptionsManager(ctx, helpers) {
	var modal = openModal({ title: 'Подписки', wide: true });
	function draw() {
		var state = ctx.state;
		var subs = (state.trubaConfig && Array.isArray(state.trubaConfig.subscriptions)) ? state.trubaConfig.subscriptions : [];
		modal.body.innerHTML = '';
		var toolbar = E('div', { 'class': 'xui-toolbar', 'style': 'margin-bottom:12px;' }, [
			E('div', { 'class': 'xui-toolbar-left' }, E('span', { 'class': 'xui-tag count' }, subs.length + ' подписок')),
			E('div', { 'class': 'xui-toolbar-right' }, [
				E('button', {
					'type': 'button', 'class': 'xui-btn', 'disabled': (!subs.length || state.trubaSubRefreshingAll) ? 'disabled' : null,
					'click': function(ev) {
						var btn = ev.currentTarget;
						state.trubaSubRefreshingAll = true;
						state.trubaSubRefreshStep = 'Обновление подписок...';
						draw();
						truba_api.refreshSubscription('', {
							onProgress: function(st) {
								var msg = st && (st.message || st.step);
								if (!msg) return;
								state.trubaSubRefreshStep = String(msg);
								if (btn && btn.isConnected) {
									btn.replaceChildren(icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), document.createTextNode(' ' + state.trubaSubRefreshStep));
								}
							}
						}).then(function(res) {
							if (!res || res.ok !== true) throw new Error((res && (res.detail || res.error || res.message)) || 'Ошибка обновления');
							ui.addNotification(null, E('p', 'Все подписки обновлены'), 'info');
							return refreshAfterSave(helpers);
						}).catch(function(err) {
							var msg = (err && (err.detail || err.message)) || '';
							if (helpers && typeof helpers.notifyActionError === 'function') helpers.notifyActionError('Ошибка обновления всех подписок', msg);
							else ui.addNotification(null, E('p', 'Ошибка обновления всех подписок: ' + msg), 'danger');
						}).then(function() {
							state.trubaSubRefreshingAll = false;
							state.trubaSubRefreshStep = '';
							draw();
							renderPanel(helpers);
						});
					}
				}, state.trubaSubRefreshingAll
					? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), state.trubaSubRefreshStep || 'Обновление…']
					: '↻ Обновить все'),
				E('button', { 'type': 'button', 'class': 'xui-btn primary', 'click': function() { openSubscriptionEditor(ctx, helpers, null, draw); } }, '+ Добавить')
			])
		]);
		modal.body.appendChild(toolbar);
		if (!subs.length) {
			modal.body.appendChild(E('div', { 'class': 'xui-empty' }, 'Подписки пока не добавлены.'));
			return;
		}
		var grid = E('div', { 'class': 'xui-subscription-grid' });
		subs.forEach(function(sub) {
			var sid = outboundId(sub);
			var info = parseSubInfo(sub.sub_info) || {};
			var used = (Number(info.upload) || 0) + (Number(info.download) || 0);
			var total = Number(info.total) || 0;
			var pct = total > 0 ? Math.min(100, Math.max(0, Math.round(used / total * 100))) : 0;
			var expiry = formatExpireDate(info.expire);
			var refreshing = !!((state.trubaSubRefreshing || {})[sid]);
			var enabled = sub.enabled !== '0' && sub.enabled !== false && sub.enabled !== 0;
			var children = [
				E('div', { 'class': 'xui-card-head' }, [
					E('div', {}, [
						E('strong', {}, sub.name || sid),
						E('div', { 'class': 'xui-node-meta', 'style': 'margin-top:6px;' }, [
							E('span', { 'class': 'xui-tag ' + (enabled ? 'direct' : 'muted') }, enabled ? 'Вкл' : 'Выкл'),
							E('span', { 'class': 'xui-tag count' }, String(sub.node_count != null ? sub.node_count : ((sub.nodes || []).length)) + ' узлов'),
							E('span', { 'class': 'xui-tag attr' }, sub.format || 'auto')
						])
					]),
					E('button', { 'type': 'button', 'class': 'xui-icon-btn', 'title': 'Обновить подписку', 'disabled': refreshing ? 'disabled' : null, 'click': function() { refreshSubscription(ctx, helpers, sub, draw); } }, icons.svg(refreshing ? 'spinner' : 'refresh', { size: 14, class: refreshing ? 'obs-icon-spin' : '' }))
				])
			];
			var bodyChildren = [
				E('div', { 'class': 'obs-mono obs-px-field-hint', 'title': sub.url || '', 'style': 'overflow-wrap:anywhere;' }, utils.middleTruncate(sub.url || '—', 70)),
				E('div', { 'class': 'obs-px-field-hint' }, 'Обновление каждые ' + (sub.update_interval_h || 12) + ' ч · ' + (sub.group_mode || 'urltest')),
				E('div', { 'class': 'obs-mono obs-px-field-hint' }, 'Include: ' + (sub.filter_include || '—') + ' · Exclude: ' + (sub.filter_exclude || '—'))
			];
			if (total > 0) {
				bodyChildren.push(E('div', { 'class': 'xui-progress', 'role': 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct) }, E('span', { 'style': 'width:' + pct + '%;background:' + (pct >= 95 ? 'var(--obs-red)' : (pct >= 80 ? 'var(--obs-amber)' : 'var(--obs-accent)')) + ';' })));
				bodyChildren.push(E('div', { 'class': 'obs-mono obs-px-field-hint' }, utils.fmtBytes(used) + ' / ' + utils.fmtBytes(total) + ' · ' + pct + '%' + (expiry ? ' · до ' + expiry : '')));
			} else if (expiry) {
				bodyChildren.push(E('div', { 'class': 'obs-px-field-hint' }, 'Действует до ' + expiry));
			}
			if (sub.last_updated) bodyChildren.push(E('div', { 'class': 'obs-px-field-hint' }, 'Обновлено: ' + formatDateTime(sub.last_updated)));
			if (sub.last_error) bodyChildren.push(E('div', { 'class': 'xui-alert err' }, String(sub.last_error)));
			bodyChildren.push(E('div', { 'class': 'xui-toolbar', 'style': 'margin-top:10px;' }, [
				E('button', { 'type': 'button', 'class': 'xui-btn sm', 'click': function() { openSubscriptionEditor(ctx, helpers, sub, draw); } }, 'Редактировать'),
				E('button', { 'type': 'button', 'class': 'xui-btn sm danger', 'click': function() { deleteSubscription(ctx, helpers, sub, draw); } }, 'Удалить')
			]));
			children.push(E('div', { 'class': 'xui-card-body' }, bodyChildren));
			grid.appendChild(E('div', { 'class': 'xui-card' }, children));
		});
		modal.body.appendChild(grid);
	}
	draw();
}

function openImportModal(ctx, helpers) {
	var area = E('textarea', {
		'class': 'obs-inp obs-px-textarea obs-mono',
		'rows': '12',
		'placeholder': 'JSON с массивом outbounds или по одной ссылке на строку'
	});
	var importBtn = E('button', { 'type': 'button', 'class': 'xui-btn primary' }, 'Импортировать');
	var modal = openModal({
		title: 'Импорт исходящих',
		wide: true,
		content: E('div', { 'class': 'xui-form' }, [
			E('div', { 'class': 'xui-alert info' }, 'Можно вставить экспортированный JSON, массив объектов или newline-separated URI.'),
			area
		]),
		footer: [E('button', { 'type': 'button', 'class': 'xui-btn ghost', 'click': function() { modal.close(); } }, 'Отмена'), importBtn]
	});
	importBtn.addEventListener('click', function() {
		var payload = area.value.trim();
		if (!payload) {
			ui.addNotification(null, E('p', 'Вставьте JSON или ссылки для импорта'), 'warning');
			return;
		}
		importBtn.disabled = true;
		importBtn.textContent = 'Импорт…';
		truba_api.importOutbounds(payload).then(function(res) {
			if (!res || res.ok !== true) throw new Error((res && (res.error || res.message)) || 'Импорт не выполнен');
			var errors = Array.isArray(res.errors) ? res.errors : [];
			ui.addNotification(null, E('p', 'Импортировано исходящих: ' + (res.imported || 0) + (errors.length ? '; ошибок: ' + errors.length : '')), errors.length ? 'warning' : 'info');
			modal.close();
			return refreshAfterSave(helpers);
		}).catch(function(err) {
			ui.addNotification(null, E('p', 'Ошибка импорта: ' + (err ? err.message : '')), 'danger');
			importBtn.disabled = false;
			importBtn.textContent = 'Импортировать';
		});
	});
}

function downloadText(filename, text, mime) {
	var blob = new Blob([text], { type: mime || 'application/json' });
	var url = URL.createObjectURL(blob);
	var link = document.createElement('a');
	link.href = url;
	link.download = filename;
	document.body.appendChild(link);
	link.click();
	document.body.removeChild(link);
	URL.revokeObjectURL(url);
}

function openExportModal() {
	var area = E('textarea', { 'class': 'obs-inp obs-px-textarea obs-mono', 'rows': '16', 'readonly': 'readonly' });
	var view = 'json';
	var exportData = null;
	var copyBtn = E('button', { 'type': 'button', 'class': 'xui-btn', 'disabled': 'disabled' }, 'Копировать');
	var downloadBtn = E('button', { 'type': 'button', 'class': 'xui-btn primary', 'disabled': 'disabled' }, 'Скачать .json');
	var jsonBtn = E('button', { 'type': 'button', 'class': 'xui-seg-btn active', 'disabled': 'disabled' }, 'JSON');
	var uriBtn = E('button', { 'type': 'button', 'class': 'xui-seg-btn', 'disabled': 'disabled' }, 'URI list');
	function draw() {
		if (!exportData) { area.value = 'Экспорт…'; return; }
		area.value = view === 'uri' ? String(exportData.uris || '') : JSON.stringify(exportData, null, 2);
		jsonBtn.className = 'xui-seg-btn' + (view === 'json' ? ' active' : '');
		uriBtn.className = 'xui-seg-btn' + (view === 'uri' ? ' active' : '');
	}
	jsonBtn.addEventListener('click', function() { view = 'json'; draw(); });
	uriBtn.addEventListener('click', function() { view = 'uri'; draw(); });
	copyBtn.addEventListener('click', function() {
		copyText(area.value).then(function() { ui.addNotification(null, E('p', 'Экспорт скопирован в буфер обмена'), 'info'); }).catch(function(err) {
			ui.addNotification(null, E('p', 'Не удалось скопировать: ' + (err ? err.message : '')), 'warning');
		});
	});
	downloadBtn.addEventListener('click', function() {
		if (exportData) downloadText('truba_outbounds_' + new Date().toISOString().slice(0, 10) + '.json', JSON.stringify(exportData, null, 2));
	});
	openModal({
		title: 'Экспорт исходящих',
		wide: true,
		content: E('div', { 'class': 'xui-form' }, [E('div', { 'class': 'xui-seg' }, [jsonBtn, uriBtn]), area]),
		footer: [E('span', {}), E('div', { 'class': 'xui-toolbar-right' }, [copyBtn, downloadBtn])]
	});
	draw();
	truba_api.exportOutbounds().then(function(res) {
		if (!res || res.ok === false) throw new Error((res && (res.error || res.message)) || 'Пустой ответ exportOutbounds');
		exportData = res;
		[jsonBtn, uriBtn, copyBtn, downloadBtn].forEach(function(btn) { btn.disabled = false; });
		draw();
	}).catch(function(err) {
		area.value = 'Ошибка экспорта: ' + (err ? err.message : '');
	});
}

function deleteOutbound(ctx, helpers, ob) {
	var id = outboundId(ob);
	openConfirm({
		title: 'Удалить исходящий',
		message: 'Удалить «' + (ob.name || id) + '»? Секции, которые используют его, потребуют другого выхода.',
		confirmLabel: 'Удалить',
		onConfirm: function() {
			truba_api.deleteOutbound(id).then(function(res) {
				var error = saveResponseError(res, 'Не удалось удалить исходящий');
				if (error) throw new Error(error);
				ui.addNotification(null, E('p', 'Исходящий удалён'), 'info');
				return refreshAfterSave(helpers);
			}).catch(function(err) {
				ui.addNotification(null, E('p', 'Ошибка удаления: ' + (err ? err.message : '')), 'danger');
			});
		}
	});
}

function buildOutboundRow(ctx, helpers, ob, index) {
	var state = ctx.state;
	var id = outboundId(ob);
	var name = ob.name || id;
	var builtin = isBuiltinOutbound(ob);
	var testing = !!((state.proxyOutboundTesting || {})[id]);
	var delay = getStoredDelay(ctx, ob);
	var showExit = !!state.proxyOutboundShowExitIp;
	var exitIp = outboundExitIp(ctx, ob);
	var traffic = outboundTraffic(ctx, ob);
	var enabled = ob.enabled !== '0' && ob.enabled !== false && ob.enabled !== 0;
	var tags = outboundTags(ob).map(function(tag) { return E('span', { 'class': 'xui-tag ' + tag.cls }, tag.text); });
	var edit = function() { if (builtin) openBuiltinInfo(ob); else openOutboundEditor(ctx, helpers, ob); };
	var editBtn = E('button', { 'type': 'button', 'class': 'xui-icon-btn', 'title': builtin ? 'Информация о встроенном исходящем' : 'Редактировать ' + name, 'aria-label': 'Редактировать ' + name, 'click': edit }, icons.svg('edit', { size: 13 }));
	var actions = [editBtn];
	if (!builtin) {
		var menuBtn = E('button', { 'type': 'button', 'class': 'xui-icon-btn', 'aria-label': 'Действия с ' + name }, icons.svg('moreHorizontal', { size: 14 }));
		actions.push(buildDropdown(menuBtn, [
			{ label: 'Редактировать', icon: 'edit', onClick: edit },
			{ label: 'Дублировать', icon: 'copy', onClick: function() {
				var copy = Object.assign({}, ob, { id: undefined, name: name + ' (копия)', enabled: '1' });
				delete copy['.name'];
				saveOutbound(ctx, helpers, copy, 'Создана копия «' + name + '»');
			} },
			{ label: enabled ? 'Отключить' : 'Включить', icon: enabled ? 'close' : 'check', onClick: function() {
				saveOutbound(ctx, helpers, Object.assign({}, ob, { id: id, enabled: enabled ? '0' : '1' }), name + (enabled ? ' отключён' : ' включён'));
			} },
			{ label: 'Копировать URI', icon: 'externalLink', disabled: !ob.raw_uri, onClick: function() {
				copyText(ob.raw_uri || '').then(function() { ui.addNotification(null, E('p', 'URI скопирован'), 'info'); }).catch(function(err) {
					ui.addNotification(null, E('p', 'Не удалось скопировать URI: ' + (err ? err.message : '')), 'warning');
				});
			} },
			{ sep: true },
			{ label: 'Удалить', icon: 'trash', danger: true, onClick: function() { deleteOutbound(ctx, helpers, ob); } }
		], true));
	}
	var delayEl;
	if (testing) delayEl = E('span', { 'class': 'xui-latency warn' }, [icons.svg('spinner', { size: 12, class: 'obs-icon-spin' }), ' …']);
	else if (delay == null || delay === '') delayEl = E('span', { 'class': 'sm-text-muted' }, '—');
	else if (!(Number(delay) > 0)) delayEl = E('span', { 'class': 'xui-latency err' }, 'timeout');
	else {
		var n = Number(delay);
		delayEl = E('span', { 'class': 'xui-latency ' + (n < 150 ? 'ok' : (n < 350 ? 'warn' : 'err')) }, Math.round(n) + ' ms');
	}
	var testBtn = E('button', {
		'type': 'button',
		'class': 'xui-icon-btn bolt' + (builtin ? ' disabled' : ''),
		'disabled': (builtin || testing) ? 'disabled' : null,
		'title': builtin ? 'Встроенный исходящий не требует проверки' : 'Проверить ' + name,
		'aria-label': 'Проверить ' + name,
		'click': function() { runOutboundTest(ctx, helpers, ob, false); }
	}, icons.svg(testing ? 'spinner' : 'zap', { size: 14, class: testing ? 'obs-icon-spin' : '' }));
	return E('tr', { 'class': enabled || builtin ? '' : 'obs-rule-off' }, [
		E('td', { 'class': 'xui-col-tight' }, E('div', { 'class': 'xui-node-actions xui-cell-inline' }, [E('span', { 'class': 'xui-route-idx obs-mono' }, String(index))].concat(actions))),
		E('td', {}, [E('strong', { 'class': 'xui-node-name', 'title': id }, name), E('div', { 'class': 'xui-node-meta' }, tags)]),
		E('td', {}, E('span', { 'class': 'xui-tag addr', 'title': outboundAddress(ob) }, outboundAddress(ob))),
		E('td', { 'class': 'obs-mono' }, exitIp ? (showExit ? exitIp : '•••.•••.•••.•••') : '—'),
		E('td', {}, outboundCountry(ob)),
		E('td', {}, traffic ? E('span', { 'class': 'xui-traffic' }, [
			E('span', { 'class': 'up' }, '↑ ' + utils.fmtBytes(traffic.up)),
			E('span', { 'class': 'down' }, '↓ ' + utils.fmtBytes(traffic.down))
		]) : E('span', { 'class': 'sm-text-muted' }, '—')),
		E('td', {}, delayEl),
		E('td', { 'class': 'xui-col-tight' }, testBtn)
	]);
}

function renderDelayEl(testing, delay) {
	if (testing) return E('span', { 'class': 'xui-latency warn' }, [icons.svg('spinner', { size: 12, class: 'obs-icon-spin' }), ' …']);
	if (delay == null || delay === '') return E('span', { 'class': 'sm-text-muted' }, '—');
	if (!(Number(delay) > 0)) return E('span', { 'class': 'xui-latency err' }, 'timeout');
	var n = Number(delay);
	return E('span', { 'class': 'xui-latency ' + (n < 150 ? 'ok' : (n < 350 ? 'warn' : 'err')) }, Math.round(n) + ' ms');
}

function collectSubscriptionNodes(subscriptions) {
	var nodes = [];
	(subscriptions || []).forEach(function(sub) {
		var subId = outboundId(sub);
		var subName = sub.name || subId || 'Подписка';
		(Array.isArray(sub.nodes) ? sub.nodes : []).forEach(function(node, idx) {
			if (!node || typeof node !== 'object') return;
			var ref = String(node.ref || node.id || (subId ? ('sub:' + subId + ':' + idx) : (node.tag || ('node_' + idx))));
			nodes.push({
				sub: sub,
				subName: subName,
				node: node,
				ref: ref,
				testTarget: Object.assign({}, node, {
					ref: ref,
					id: ref,
					name: node.tag || node.name || ref
				})
			});
		});
	});
	return nodes;
}

function buildSubscriptionNodesCard(ctx, helpers, subNodes) {
	if (!subNodes.length) return null;
	var state = ctx.state || {};
	var rows = subNodes.map(function(item, idx) {
		var node = item.node;
		var target = item.testTarget;
		var ref = item.ref;
		var tagLabel = node.tag || node.name || ref || '—';
		var testing = !!((state.proxyOutboundTesting || {})[ref]);
		var delay = getStoredDelay(ctx, target);
		var traffic = outboundTraffic(ctx, target);
		var pseudo = {
			type: node.type,
			transport: node.transport,
			security: node.security,
			tls: node.tls,
			subscription_name: item.subName
		};
		var tags = outboundTags(pseudo, { showTcp: true, mutedSub: true }).map(function(tag) {
			return E('span', { 'class': 'xui-tag ' + tag.cls }, tag.text);
		});
		var testBtn = E('button', {
			'type': 'button',
			'class': 'xui-icon-btn bolt',
			'disabled': testing ? 'disabled' : null,
			'title': 'Проверить ' + tagLabel,
			'aria-label': 'Проверить ' + tagLabel,
			'click': function() { runOutboundTest(ctx, helpers, target, false); }
		}, icons.svg(testing ? 'spinner' : 'zap', { size: 14, class: testing ? 'obs-icon-spin' : '' }));
		return E('tr', {}, [
			E('td', { 'class': 'xui-col-tight obs-mono sm-text-muted' }, String(idx + 1)),
			E('td', {}, [
				E('strong', { 'class': 'xui-node-name', 'title': ref }, tagLabel),
				E('div', { 'class': 'xui-node-meta' }, tags)
			]),
			E('td', {}, E('span', { 'class': 'xui-tag addr', 'title': outboundAddress(node) }, outboundAddress(node))),
			E('td', {}, traffic ? E('span', { 'class': 'xui-traffic' }, [
				E('span', { 'class': 'up' }, '↑ ' + utils.fmtBytes(traffic.up)),
				E('span', { 'class': 'down' }, '↓ ' + utils.fmtBytes(traffic.down))
			]) : E('span', { 'class': 'sm-text-muted' }, '—')),
			E('td', {}, renderDelayEl(testing, delay)),
			E('td', { 'class': 'xui-col-tight' }, testBtn)
		]);
	});

	return E('section', { 'class': 'xui-card' }, [
		E('div', { 'class': 'xui-card-head' }, [
			E('div', {}, [
				E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
					E('span', {}, 'Из подписок исходящих (только для чтения)'),
					E('span', { 'class': 'xui-tag count' }, String(subNodes.length))
				]),
				E('div', { 'class': 'xui-card-sub' }, 'Импортировано из ваших активных подписок. Управление ими доступно на панели «Подписки» выше.')
			])
		]),
		E('div', { 'class': 'xui-table-wrap' }, E('table', { 'class': 'xui-table' }, [
			E('thead', {}, E('tr', {}, [
				E('th', { 'class': 'xui-col-tight' }, '#'),
				E('th', {}, 'Тег'),
				E('th', {}, 'Адрес'),
				E('th', {}, 'Трафик'),
				E('th', {}, 'Задержка'),
				E('th', { 'class': 'xui-col-tight' }, 'Проверить')
			])),
			E('tbody', {}, rows)
		]))
	]);
}

function vpnProtoLabel(iface) {
	var raw = String((iface && (iface.proto || iface.protocol || iface.type)) || '').toLowerCase();
	var dev = String((iface && (iface.device || iface.name)) || '').toLowerCase();
	if (raw.indexOf('amnezia') >= 0 || /^awg/i.test(dev)) return 'AmneziaWG';
	if (raw.indexOf('wireguard') >= 0 || raw === 'wg' || /^wg/i.test(dev)) return 'WireGuard';
	if (raw.indexOf('openvpn') >= 0 || raw.indexOf('ovpn') >= 0 || /^tun/i.test(dev)) return 'OpenVPN';
	return (iface && (iface.type || iface.proto)) ? String(iface.type || iface.proto) : 'VPN';
}

function buildSystemVpnInterfacesCard(sysIfaces) {
	var vpns = (Array.isArray(sysIfaces) ? sysIfaces : []).filter(function(iface) {
		return iface && String(iface.kind || '').toLowerCase() === 'vpn';
	});
	if (!vpns.length) return null;
	var rows = vpns.map(function(iface) {
		var dev = String(iface.device || iface.name || '—');
		var isUp = iface.up === true || iface.up === 1 || iface.up === '1' || String(iface.state || '').toUpperCase() === 'UP';
		var ip = String(iface.ip || iface.ipv4 || iface.address || (Array.isArray(iface.addrs) && iface.addrs[0]) || '—');
		var proto = vpnProtoLabel(iface);
		return E('tr', {}, [
			E('td', {}, E('div', { 'class': 'xui-node-meta' }, utils.notNull([
				E('strong', { 'class': 'obs-mono' }, dev),
				iface.network ? E('span', { 'class': 'xui-tag muted' }, String(iface.network)) : null
			]))),
			E('td', {}, E('span', { 'class': 'xui-tag proto' }, proto)),
			E('td', {}, E('span', { 'class': 'xui-tag ' + (isUp ? 'direct' : 'muted') }, isUp ? 'UP' : 'DOWN')),
			E('td', {}, E('span', { 'class': 'xui-tag addr' }, ip))
		]);
	});
	return E('section', { 'class': 'xui-card' }, [
		E('div', { 'class': 'xui-card-head' }, [
			E('div', {}, [
				E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
					E('span', {}, 'Системные VPN-интерфейсы'),
					E('span', { 'class': 'xui-tag count' }, String(vpns.length))
				]),
				E('div', { 'class': 'xui-card-sub' }, 'Доступны напрямую в Маршрутизации → Тег исходящего')
			])
		]),
		E('div', { 'class': 'xui-table-wrap' }, E('table', { 'class': 'xui-table' }, [
			E('thead', {}, E('tr', {}, [
				E('th', {}, 'Интерфейс'),
				E('th', {}, 'Протокол'),
				E('th', {}, 'Статус'),
				E('th', {}, 'IP-адрес')
			])),
			E('tbody', {}, rows)
		]))
	]);
}

function buildProxyNodesPanel(ctx, helpers) {
	var h = helpers || {};
	var state = ctx.state || {};
	if (!state.trubaConfig && !state.trubaConfigLoading && typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(false);
	if (!state.proxyOutboundTestMode) state.proxyOutboundTestMode = 'tcp';
	if (!state.proxyOutboundTesting) state.proxyOutboundTesting = {};
	if (!state.proxyOutboundDelays) state.proxyOutboundDelays = {};
	var cfg = state.trubaConfig || {};
	if (!Array.isArray(cfg.system_interfaces) && !state.trubaSysIfaces && !state.trubaSysIfacesLoading && typeof truba_api.getSystemInterfaces === 'function') {
		state.trubaSysIfacesLoading = true;
		truba_api.getSystemInterfaces().then(function(res) {
			state.trubaSysIfacesLoading = false;
			if (res && Array.isArray(res.interfaces)) state.trubaSysIfaces = res.interfaces;
			else if (Array.isArray(res)) state.trubaSysIfaces = res;
			else state.trubaSysIfaces = [];
			var isFocused = (typeof h.isFormControlFocused === 'function' && h.isFormControlFocused()) ||
				(ctx && typeof ctx.isFormControlFocused === 'function' && ctx.isFormControlFocused());
			var modalOpen = !!(ctx && typeof ctx.hasOpenModal === 'function' && ctx.hasOpenModal());
			if (!isFocused && !modalOpen) renderPanel(h);
		}).catch(function() {
			state.trubaSysIfacesLoading = false;
			state.trubaSysIfaces = [];
		});
	}
	var sysIfaces = Array.isArray(cfg.system_interfaces) ? cfg.system_interfaces : (Array.isArray(state.trubaSysIfaces) ? state.trubaSysIfaces : []);
	var configured = Array.isArray(cfg.outbounds) ? cfg.outbounds : [];
	var subscriptions = Array.isArray(cfg.subscriptions) ? cfg.subscriptions : [];
	var subNodes = collectSubscriptionNodes(subscriptions);
	var outbounds = configured.filter(function(ob) { return !isBuiltinOutbound(ob); });
	var direct = configured.filter(function(ob) { return isBuiltinKind(ob, 'direct'); })[0] || { id: 'direct', name: 'Direct', type: 'direct', enabled: '1' };
	var blocked = configured.filter(function(ob) { return isBuiltinKind(ob, 'block'); })[0] || { id: 'blocked', name: 'Blocked', type: 'block', enabled: '1' };
	outbounds.push(direct, blocked);
	var container = E('div', { 'id': 'sm-proxy-nodes-panel', 'class': 'xui-wrap' });
	var addBtn = E('button', { 'type': 'button', 'class': 'xui-btn primary', 'click': function() { openOutboundEditor(ctx, h, null); } }, '+ Исходящие');
	var subsBtn = E('button', { 'type': 'button', 'class': 'xui-btn', 'click': function() { openSubscriptionsManager(ctx, h); } }, ['☁ Подписки ', E('span', { 'class': 'xui-tag count' }, String(subscriptions.length))]);
	var moreBtn = E('button', { 'type': 'button', 'class': 'xui-btn' }, '⋮ ещё');
	var moreMenu = buildDropdown(moreBtn, [
		{ label: 'Импорт исходящих', icon: 'upload', onClick: function() { openImportModal(ctx, h); } },
		{ label: 'Экспорт исходящих', icon: 'download', onClick: openExportModal }
	]);
	var testModes = [
		{ id: 'tcp', label: 'TCP' },
		{ id: 'http', label: 'HTTP' },
		{ id: 'real', label: 'Реальная задержка' }
	];
	var modeSeg = E('div', { 'class': 'xui-seg', 'role': 'group', 'aria-label': 'Режим проверки задержки' }, testModes.map(function(item) {
		return E('button', {
			'type': 'button',
			'class': 'xui-seg-btn' + (state.proxyOutboundTestMode === item.id ? ' active' : ''),
			'aria-pressed': state.proxyOutboundTestMode === item.id ? 'true' : 'false',
			'click': function() { state.proxyOutboundTestMode = item.id; renderPanel(h); }
		}, item.label);
	}));
	var testAllBtn = E('button', {
		'type': 'button', 'class': 'xui-btn primary', 'disabled': state.proxyOutboundTestingAll ? 'disabled' : null,
		'click': function() {
			if (state.proxyOutboundTestingAll) return;
			var queue = outbounds.filter(function(ob) { return !isBuiltinOutbound(ob); })
				.concat(subNodes.map(function(item) { return item.testTarget; }));
			if (!queue.length) {
				ui.addNotification(null, E('p', 'Нет пользовательских исходящих для проверки'), 'info');
				return;
			}
			state.proxyOutboundTestingAll = true;
			renderPanel(h);
			function next() {
				if (!queue.length) {
					state.proxyOutboundTestingAll = false;
					ui.addNotification(null, E('p', 'Проверка всех исходящих завершена'), 'info');
					renderPanel(h);
					return Promise.resolve();
				}
				return runOutboundTest(ctx, h, queue.shift(), true).then(next);
			}
			next();
		}
	}, state.proxyOutboundTestingAll ? 'Тестирование…' : '▶ Тестировать все');
	var refreshBtn = E('button', {
		'type': 'button', 'class': 'xui-btn icon-only', 'title': 'Обновить конфигурацию и телеметрию', 'aria-label': 'Обновить',
		'click': function() {
			if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
			if (typeof h.fetchProxyData === 'function') h.fetchProxyData(true);
			if (typeof h.fetchTrubaStatus === 'function') h.fetchTrubaStatus(true);
		}
	}, icons.svg('refresh', { size: 15 }));
	var BUSY_BTN_BG = 'color-mix(in srgb, var(--obs-amber, #f59e0b) 28%, var(--obs-bg2))';
	var BUSY_BTN_COLOR = 'var(--obs-amber, #f59e0b)';
	var BUSY_BTN_STYLE = 'background:' + BUSY_BTN_BG + ';border-color:' + BUSY_BTN_COLOR + ';color:' + BUSY_BTN_COLOR + ';';
	function setApplyNodesBusy(btn, busy) {
		if (!btn || !btn.isConnected) return;
		if (busy) {
			btn.disabled = true;
			btn.setAttribute('aria-busy', 'true');
			if (btn.classList) btn.classList.add('is-busy');
			btn.style.background = BUSY_BTN_BG;
			btn.style.borderColor = BUSY_BTN_COLOR;
			btn.style.color = BUSY_BTN_COLOR;
		} else {
			btn.disabled = false;
			btn.removeAttribute('aria-busy');
			if (btn.classList) btn.classList.remove('is-busy');
			btn.style.background = '';
			btn.style.borderColor = '';
			btn.style.color = '';
		}
	}
	var applyNodesIsBusy = !!(state.trubaApplying || (state.trubaActionBusy && state.trubaActionOp === 'apply'));
	var applyNodesBtn = null;
	applyNodesBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn' + (applyNodesIsBusy ? ' is-busy' : ''),
		'disabled': (state.trubaApplying || state.trubaActionBusy) ? 'disabled' : null,
		'aria-busy': applyNodesIsBusy ? 'true' : null,
		'style': applyNodesIsBusy ? BUSY_BTN_STYLE : null,
		'title': 'Применить изменения Outbounds и перезагрузить конфигурацию прокси',
		'click': function() {
			if (state.trubaApplying || state.trubaActionBusy) return;
			if (typeof h.runProxyAction === 'function') {
				h.runProxyAction('apply', {
					btnEl: applyNodesBtn,
					successMessage: 'Outbounds и конфигурация применены!',
					errorPrefix: 'Ошибка применения конфигурации'
				});
				return;
			}
			state.trubaApplying = true;
			state.trubaApplyStep = 'Применение...';
			setApplyNodesBusy(applyNodesBtn, true);
			truba_api.runTrackedAction('apply', {
				onProgress: function(st) {
					var msg = st && (st.message || st.step);
					if (!msg) return;
					state.trubaApplyStep = String(msg);
				}
			}).then(function(res) {
				state.trubaApplying = false;
				state.trubaApplyStep = '';
				setApplyNodesBusy(applyNodesBtn, false);
				if (!res || res.ok === false) {
					ui.addNotification(null, E('p', 'Ошибка применения: ' + ((res && (res.detail || res.error || res.message)) || '')), 'danger');
				} else {
					ui.addNotification(null, E('p', 'Outbounds и конфигурация применены!'), 'info');
				}
				if (typeof h.fetchTrubaStatus === 'function') h.fetchTrubaStatus(true);
				if (typeof h.fetchProxyData === 'function') h.fetchProxyData(true);
				renderPanel(h);
			}).catch(function(err) {
				state.trubaApplying = false;
				state.trubaApplyStep = '';
				setApplyNodesBusy(applyNodesBtn, false);
				ui.addNotification(null, E('p', 'Ошибка применения: ' + (err ? (err.detail || err.message) : '')), 'danger');
				renderPanel(h);
			});
		}
	}, [icons.svg('play', { class: 'obs-inline-icon' }), 'Применить']);

	container.appendChild(E('div', { 'class': 'xui-toolbar' }, [
		E('div', { 'class': 'xui-toolbar-left' }, [addBtn, subsBtn, applyNodesBtn, moreMenu]),
		E('div', { 'class': 'xui-toolbar-right' }, [modeSeg, testAllBtn, refreshBtn])
	]));
	if (state.trubaConfigError) container.appendChild(E('div', { 'class': 'xui-alert err' }, String(state.trubaConfigError)));
	else if (!state.trubaConfig && state.trubaConfigLoading) container.appendChild(E('div', { 'class': 'xui-alert info' }, 'Загрузка конфигурации Outbounds…'));
	var eyeBtn = E('button', {
		'type': 'button', 'class': 'xui-icon-btn', 'title': state.proxyOutboundShowExitIp ? 'Скрыть exit IP' : 'Показать exit IP',
		'aria-label': state.proxyOutboundShowExitIp ? 'Скрыть exit IP' : 'Показать exit IP',
		'aria-pressed': state.proxyOutboundShowExitIp ? 'true' : 'false',
		'click': function() { state.proxyOutboundShowExitIp = !state.proxyOutboundShowExitIp; renderPanel(h); }
	}, state.proxyOutboundShowExitIp ? '◉' : '◎');
	var rows = outbounds.map(function(ob, index) { return buildOutboundRow(ctx, h, ob, index + 1); });
	container.appendChild(E('div', { 'class': 'xui-table-wrap' }, E('table', { 'class': 'xui-table' }, [
		E('thead', {}, E('tr', {}, [
			E('th', { 'class': 'xui-col-tight' }, '#'), E('th', {}, 'Тег'), E('th', {}, 'Адрес'),
			E('th', {}, E('div', { 'class': 'xui-node-actions xui-cell-inline' }, ['Выход', eyeBtn])),
			E('th', {}, 'Страна'), E('th', {}, 'Трафик'), E('th', {}, 'Задержка'), E('th', { 'class': 'xui-col-tight' }, 'Проверить')
		])),
		E('tbody', {}, rows)
	])));
	var subNodesCard = buildSubscriptionNodesCard(ctx, h, subNodes);
	if (subNodesCard) container.appendChild(subNodesCard);
	var vpnCard = buildSystemVpnInterfacesCard(sysIfaces);
	if (vpnCard) container.appendChild(vpnCard);
	return container;
}

return baseclass.extend({
	buildProxyNodesPanel: buildProxyNodesPanel
});
