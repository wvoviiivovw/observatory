'use strict';
'require baseclass';
'require ui';
'require observatory.api as api';
'require observatory.truba_api as truba_api';
'require observatory.utils as utils';
'require observatory.icons as icons';

function toArray(val) {
	if (Array.isArray(val))
		return val.map(function(x) { return String(x || '').trim(); }).filter(Boolean);
	if (val == null || val === '')
		return [];
	return String(val).split(/[\n,;]+/).map(function(x) { return x.trim(); }).filter(Boolean);
}

function saveResponseError(res, fallback) {
	if (!res || typeof res !== 'object' || Array.isArray(res))
		return fallback || 'Пустой или некорректный ответ RPC';
	if (res.ok !== true)
		return String(res.error || res.message || fallback || 'RPC не подтвердил сохранение (ok != true)');
	return '';
}

function refreshAfterSave(helpers) {
	if (!helpers || typeof helpers.fetchTrubaConfig !== 'function')
		return Promise.resolve();
	try {
		return Promise.resolve(helpers.fetchTrubaConfig(true));
	} catch (err) {
		return Promise.reject(err);
	}
}

function setSwitchState(btn, checked, onLabel, offLabel) {
	if (!btn) return;
	var on = !!checked;
	btn._smChecked = on;
	btn.setAttribute('aria-pressed', on ? 'true' : 'false');
	var lblEl = btn.querySelector('.lbl');
	if (lblEl) {
		lblEl.textContent = on ? (onLabel || 'Вкл') : (offLabel || 'Выкл');
	}
}

function makeSwitchBtn(opts) {
	opts = opts || {};
	var onLabel = opts.onLabel || 'Вкл';
	var offLabel = opts.offLabel || 'Выкл';
	var lblEl = E('span', { 'class': 'lbl' }, opts.checked ? onLabel : offLabel);
	var attrs = {
		'type': 'button',
		'class': 'obs-set-switch',
		'aria-pressed': opts.checked ? 'true' : 'false'
	};
	if (opts.id) attrs.id = opts.id;
	if (opts.title) attrs.title = opts.title;
	if (opts.disabled) attrs.disabled = 'disabled';
	var btn = E('button', attrs, [
		E('span', { 'class': 'track', 'aria-hidden': 'true' }),
		lblEl
	]);
	btn._smChecked = !!opts.checked;
	btn._smOnLabel = onLabel;
	btn._smOffLabel = offLabel;
	btn.addEventListener('click', function() {
		var next = !btn._smChecked;
		setSwitchState(btn, next, onLabel, offLabel);
		if (typeof opts.onChange === 'function') opts.onChange(next, btn);
	});
	return btn;
}

function parseSubInfo(raw) {
	if (!raw) return null;
	if (typeof raw === 'object') {
		if (Number(raw.total) > 0 || Number(raw.download) > 0 || Number(raw.upload) > 0)
			return raw;
		return null;
	}
	var s = String(raw).trim();
	if (!s) return null;
	if (s.charAt(0) === '{') {
		try {
			var j = JSON.parse(s);
			if (j && (Number(j.total) > 0 || Number(j.download) > 0 || Number(j.upload) > 0))
				return j;
		} catch (_) {}
	}
	var out = {};
	s.split(/[;,]/).forEach(function(part) {
		var kv = part.split('=');
		if (kv.length === 2) {
			var k = kv[0].trim().toLowerCase();
			var v = Number(kv[1].trim());
			if (isFinite(v)) out[k] = v;
		}
	});
	if (Number(out.total) > 0 || Number(out.download) > 0 || Number(out.upload) > 0)
		return out;
	return null;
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

function formatDateTime(val) {
	if (val == null || val === '') return '';
	var ts = NaN;
	var s = String(val).trim();
	if (!s) return '';
	if (/^\d+(\.\d+)?$/.test(s)) {
		var n = Number(s);
		if (isFinite(n) && n > 0)
			ts = n < 1e12 ? n * 1000 : n;
	} else {
		ts = Date.parse(s);
	}
	if (!isFinite(ts) || ts <= 0) return s;
	var d = new Date(ts);
	if (!isFinite(d.getTime())) return s;
	var pad = function(x) { return x < 10 ? ('0' + x) : String(x); };
	return pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear() + ' ' +
		pad(d.getHours()) + ':' + pad(d.getMinutes());
}

function buildDetourChoices(cfg, excludeId) {
	var list = [{ value: '', label: 'Без цепочки (напрямую в WAN)' }];
	var outs = (cfg && Array.isArray(cfg.outbounds)) ? cfg.outbounds : [];
	outs.forEach(function(o) {
		var oid = o.id || o['.name'] || o.tag || o.name;
		if (!oid || oid === excludeId) return;
		var typ = String(o.type || '').toLowerCase();
		if (typ === 'direct' || typ === 'block') return;
		list.push({
			value: oid,
			label: 'Через ' + (o.name || oid) + ' (' + (o.type || 'node') + ')'
		});
	});
	return list;
}

function buildQuickPasteCard(ctx, helpers) {
	var state = ctx.state || {};
	var cfg = state.trubaConfig || {};
	var preview = state.trubaUriPreview || null;

	var rawArea = E('textarea', {
		'id': 'sm-truba-uri-paste',
		'data-focus-key': 'truba-uri-paste',
		'class': 'obs-inp obs-px-textarea obs-px-mono',
		'aria-labelledby': 'sm-truba-uri-paste-label',
		'rows': '3',
		'placeholder': 'Вставьте ссылку vless://, vmess://, trojan://, ss://, hysteria2://, tuic://, socks:// или конфиг WireGuard / AmneziaWG ([Interface] ... [Peer] ...)'
	}, state.trubaUriRaw || '');
	rawArea.addEventListener('input', function() {
		state.trubaUriRaw = rawArea.value;
	});

	var customNameIn = E('input', {
		'type': 'text',
		'id': 'sm-truba-uri-alias',
		'data-focus-key': 'truba-uri-alias',
		'class': 'obs-inp obs-px-input',
		'placeholder': 'Например: Frankfurt 01',
		'value': state.trubaUriCustomName || ''
	});
	customNameIn.addEventListener('input', function() {
		state.trubaUriCustomName = customNameIn.value;
	});

	var detourOpts = buildDetourChoices(cfg, '');
	var detourSel = E('select', {
		'id': 'sm-truba-uri-detour',
		'data-focus-key': 'truba-uri-detour',
		'class': 'obs-inp obs-px-select',
		'title': 'Цепочка проксирования (Detour), например VLESS поверх WARP'
	},
		detourOpts.map(function(d) {
			return E('option', {
				'value': d.value,
				'selected': (state.trubaUriDetour || '') === d.value ? 'selected' : null
			}, d.label);
		})
	);
	detourSel.addEventListener('change', function() {
		state.trubaUriDetour = detourSel.value;
	});

	function doParse(saveImmediately) {
		if (state.trubaUriParsing || state.trubaUriSaving) return;
		var raw = String(state.trubaUriRaw || '').trim();
		if (!raw) {
			ui.addNotification(null, E('p', 'Вставьте ссылку прокси или конфиг WireGuard/AmneziaWG'), 'warning');
			rawArea.focus();
			return;
		}
		state.trubaUriParsing = true;
		if (helpers && typeof helpers.renderSubTabPanel === 'function')
			helpers.renderSubTabPanel();

		truba_api.parseUri(raw).then(function(res) {
			state.trubaUriParsing = false;
			if (!res || res.ok === false) {
				state.trubaUriPreview = { ok: false, error: (res && res.error) ? res.error : 'Не удалось разобрать URI' };
				if (helpers && typeof helpers.renderSubTabPanel === 'function')
					helpers.renderSubTabPanel();
				return;
			}
			state.trubaUriPreview = res;
			if (!state.trubaUriCustomName && res.name)
				state.trubaUriCustomName = res.name;
			if (saveImmediately) {
				saveParsedNode(res);
			} else if (helpers && typeof helpers.renderSubTabPanel === 'function') {
				helpers.renderSubTabPanel();
			}
		}).catch(function(err) {
			state.trubaUriParsing = false;
			state.trubaUriPreview = { ok: false, error: err ? err.message : 'Ошибка вызова parseUri' };
			if (helpers && typeof helpers.renderSubTabPanel === 'function')
				helpers.renderSubTabPanel();
		});
	}

	function saveParsedNode(parsed) {
		var p = parsed || state.trubaUriPreview;
		if (!p || !p.ok || state.trubaUriSaving) return;
		var ob = p.outbound || {};
		var nodeName = String(state.trubaUriCustomName || p.name || ob.tag || 'Node').trim();
		var payload = {
			name: nodeName,
			enabled: '1',
			type: p.type || ob.type || 'vless',
			raw_uri: String(state.trubaUriRaw || '').trim(),
			server: String(ob.server || (ob.peers && ob.peers[0] && ob.peers[0].address) || ''),
			port: String(ob.server_port || ob.port || (ob.peers && ob.peers[0] && ob.peers[0].port) || ''),
			detour: state.trubaUriDetour || ''
		};
		state.trubaUriSaving = true;
		if (helpers && typeof helpers.renderSubTabPanel === 'function') helpers.renderSubTabPanel();
		truba_api.saveOutbound(payload).then(function(res) {
			var saveErr = saveResponseError(res, 'RPC saveOutbound вернул пустой ответ');
			if (saveErr) throw new Error(saveErr);
			ui.addNotification(null, E('p', 'Узел «' + nodeName + '» (' + payload.type.toUpperCase() + ') добавлен'), 'info');
			state.trubaUriRaw = '';
			state.trubaUriCustomName = '';
			state.trubaUriPreview = null;
			return refreshAfterSave(helpers).catch(function(err) {
				ui.addNotification(null, E('p', 'Узел сохранён, но список не обновлён: ' + (err ? err.message : '')), 'warning');
			});
		}).catch(function(err) {
			ui.addNotification(null, E('p', 'Ошибка сохранения узла: ' + (err ? err.message : '')), 'danger');
		}).then(function() {
			state.trubaUriSaving = false;
			if (helpers && typeof helpers.renderSubTabPanel === 'function') helpers.renderSubTabPanel();
		});
	}

	var parseBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn ghost',
		'disabled': (state.trubaUriParsing || state.trubaUriSaving) ? 'disabled' : null,
		'click': function() { doParse(false); }
	}, state.trubaUriParsing ? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Разбор...'] : 'Проверить / Предпросмотр');

	var addNowBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn',
		'disabled': (state.trubaUriParsing || state.trubaUriSaving) ? 'disabled' : null,
		'click': function() { doParse(true); }
	}, state.trubaUriSaving
		? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Сохранение...']
		: [icons.svg('plus', { class: 'obs-inline-icon' }), 'Добавить узел']);

	var previewEl = null;
	if (preview) {
		if (preview.ok === false) {
			previewEl = E('div', { 'class': 'obs-px-banner crit' }, [
				E('span', { 'class': 'obs-pill crit' }, 'ERROR'),
				E('span', {}, 'Ошибка парсера URI: ' + String(preview.error || 'неверный формат'))
			]);
		} else {
			var ob = preview.outbound || {};
			var srv = ob.server || (ob.peers && ob.peers[0] && ob.peers[0].address) || '—';
			var prt = ob.server_port || ob.port || (ob.peers && ob.peers[0] && ob.peers[0].port) || '—';
			var tlsInfo = (ob.tls && ob.tls.enabled) ? ((ob.tls.reality && ob.tls.reality.enabled) ? 'REALITY' : 'TLS') + (ob.tls.server_name ? (' (' + ob.tls.server_name + ')') : '') : 'Без TLS';
			var trInfo = (ob.transport && ob.transport.type) ? String(ob.transport.type).toUpperCase() : 'TCP/Native';

			previewEl = E('div', { 'class': 'obs-px-card' }, [
				E('div', { 'class': 'obs-px-card-head' }, [
					E('div', { 'class': 'obs-px-card-meta' }, [
						E('span', { 'class': 'obs-pill violet' }, String(preview.type || ob.type || 'NODE').toUpperCase()),
						E('strong', { 'class': 'obs-mono' }, preview.name || ob.tag || srv),
						E('span', { 'class': 'obs-pill info' }, srv + ':' + prt),
						E('span', { 'class': 'obs-pill ok' }, tlsInfo),
						E('span', { 'class': 'obs-pill dim' }, trInfo)
					]),
					E('button', {
						'type': 'button',
						'class': 'obs-btn',
						'disabled': state.trubaUriSaving ? 'disabled' : null,
						'click': function() { saveParsedNode(preview); }
					}, state.trubaUriSaving
						? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Сохранение...']
						: [icons.svg('check', { class: 'obs-inline-icon' }), 'Сохранить в конфигурацию'])
				]),
				E('pre', {
					'class': 'obs-mono obs-px-code-block'
				}, JSON.stringify(ob, null, 2))
			]);
		}
	}

	return E('div', { 'class': 'obs-panel obs-px-import-bar' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('span', { 'class': 'obs-label' }, 'Быстрый импорт узла'),
			E('div', { 'class': 'right' }, [
				E('span', { 'class': 'obs-pill info' }, 'URI · WireGuard · AmneziaWG')
			])
		]),
		E('div', { 'class': 'obs-px-editor' }, utils.notNull([
			E('div', { 'class': 'obs-px-field' }, [
				E('label', { 'id': 'sm-truba-uri-paste-label', 'class': 'obs-px-field-label', 'for': 'sm-truba-uri-paste' }, 'Ссылка узла или конфигурация'),
				E('div', { 'class': 'obs-px-input-with-icon' }, [
					icons.svg('externalLink', { size: 15 }),
					rawArea
				]),
				E('div', { 'class': 'obs-px-field-hint' }, 'Поддерживаются VLESS, VMess, Trojan, Shadowsocks, Hysteria2, TUIC, SOCKS и текстовые конфиги WG/AWG.')
			]),
			E('div', { 'class': 'obs-px-import-options' }, [
				E('div', { 'class': 'obs-px-field' }, [
					E('label', { 'class': 'obs-px-field-label', 'for': 'sm-truba-uri-alias' }, 'Псевдоним (необязательно)'),
					customNameIn
				]),
				E('div', { 'class': 'obs-px-field' }, [
					E('label', { 'class': 'obs-px-field-label', 'for': 'sm-truba-uri-detour' }, 'Цепочка Detour'),
					detourSel
				])
			]),
			E('div', { 'class': 'obs-px-editor-foot' }, [parseBtn, addNowBtn]),
			previewEl
		]))
	]);
}

function buildGroupCreatorEl(ctx, helpers, editGroup, onClose) {
	var state = ctx.state || {};
	var cfg = state.trubaConfig || {};
	var grp = editGroup || {};
	var gid = grp.id || grp['.name'] || '';
	var isNew = !gid;

	var draft = {
		id: gid,
		name: grp.name || '',
		enabled: grp.enabled !== '0' && grp.enabled !== false && grp.enabled !== 0,
		type: (grp.type === 'selector' || grp.type === 'urltest') ? grp.type : 'urltest',
		members: toArray(grp.members),
		detour: grp.detour || ''
	};

	var nameIn = E('input', {
		'type': 'text',
		'class': 'obs-inp',
		'placeholder': 'Например: Auto-Fastest или Выбор локации',
		'value': draft.name
	});
	nameIn.addEventListener('input', function() { draft.name = nameIn.value; });

	var typeSel = E('select', { 'class': 'obs-inp' }, [
		E('option', { 'value': 'urltest', 'selected': draft.type === 'urltest' ? 'selected' : null }, 'URLTest (автовыбор по минимальному пингу)'),
		E('option', { 'value': 'selector', 'selected': draft.type === 'selector' ? 'selected' : null }, 'Selector (ручное переключение в UI)')
	]);
	typeSel.addEventListener('change', function() { draft.type = typeSel.value; });

	var enabledSw = makeSwitchBtn({
		checked: draft.enabled,
		onLabel: 'Включена',
		offLabel: 'Отключена',
		onChange: function(next) { draft.enabled = next; }
	});

	var candidates = [];
	((cfg && cfg.outbounds) || []).forEach(function(o) {
		var oid = o.id || o['.name'] || o.tag || o.name;
		if (!oid || oid === gid) return;
		candidates.push({ id: oid, label: (o.name || oid) + ' [' + String(o.type || 'node').toUpperCase() + ']' });
	});
	((cfg && cfg.subscriptions) || []).forEach(function(s) {
		var sid = s.id || s['.name'];
		if (!sid) return;
		candidates.push({ id: sid, label: 'Подписка: ' + (s.name || sid) });
	});

	var membersHost = E('div', { 'class': 'obs-px-filter-chips' });
	function renderMembers() {
		membersHost.innerHTML = '';
		if (!candidates.length) {
			membersHost.appendChild(E('span', { 'class': 'obs-px-field-hint' }, 'Сначала добавьте узлы или подписки.'));
			return;
		}
		candidates.forEach(function(c) {
			var active = draft.members.indexOf(c.id) >= 0;
			membersHost.appendChild(E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'aria-pressed': active ? 'true' : 'false',
				'click': function() {
					var idx = draft.members.indexOf(c.id);
					if (idx >= 0) draft.members.splice(idx, 1);
					else draft.members.push(c.id);
					renderMembers();
				}
			}, [
				icons.svg(active ? 'check' : 'plus', { size: 12, class: 'obs-inline-icon' }),
				c.label
			]));
		});
	}
	renderMembers();

	var savePending = false;
	var cancelBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn ghost',
		'click': function() { if (!savePending && typeof onClose === 'function') onClose(); }
	}, 'Отмена');
	var saveBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn',
		'click': function() {
			if (savePending) return;
			var nm = String(draft.name || '').trim();
			if (!nm) {
				ui.addNotification(null, E('p', 'Укажите название группы'), 'warning');
				nameIn.focus();
				return;
			}
			if (!draft.members.length) {
				ui.addNotification(null, E('p', 'Выберите хотя бы один узел или подписку для группы'), 'warning');
				return;
			}
			savePending = true;
			saveBtn.disabled = true;
			cancelBtn.disabled = true;
			saveBtn.replaceChildren.apply(saveBtn, [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Сохранение...']);
			truba_api.saveOutbound({
				id: draft.id || undefined,
				name: nm,
				enabled: draft.enabled ? '1' : '0',
				type: draft.type,
				group_mode: draft.type,
				members: draft.members.slice()
			}).then(function(res) {
				var saveErr = saveResponseError(res, 'RPC saveOutbound вернул пустой ответ');
				if (saveErr) throw new Error(saveErr);
				ui.addNotification(null, E('p', 'Группа «' + nm + '» сохранена'), 'info');
				return refreshAfterSave(helpers).catch(function(err) {
					ui.addNotification(null, E('p', 'Группа сохранена, но список не обновлён: ' + (err ? err.message : '')), 'warning');
				});
			}).then(function() {
				if (typeof onClose === 'function') onClose();
			}).catch(function(err) {
				ui.addNotification(null, E('p', 'Ошибка сохранения группы: ' + (err ? err.message : '')), 'danger');
			}).then(function() {
				savePending = false;
				saveBtn.disabled = false;
				cancelBtn.disabled = false;
				saveBtn.replaceChildren.apply(saveBtn, [icons.svg('check', { class: 'obs-inline-icon' }), isNew ? 'Создать группу' : 'Сохранить группу']);
			});
		}
	}, [icons.svg('check', { class: 'obs-inline-icon' }), isNew ? 'Создать группу' : 'Сохранить группу']);

	return E('div', { 'class': 'obs-panel' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('span', { 'class': 'obs-label' }, isNew ? 'Создание группы узлов (URLTest / Selector)' : ('Редактирование группы: ' + draft.name)),
			E('div', { 'class': 'right' }, [enabledSw, E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'aria-label': 'Закрыть редактор группы',
				'click': function() { if (!savePending && typeof onClose === 'function') onClose(); }
			}, [icons.svg('close', { class: 'obs-inline-icon' }), 'Закрыть'])])
		]),
		E('div', { 'class': 'obs-px-editor' }, [
			E('div', { 'class': 'obs-px-form-grid' }, [
				E('div', { 'class': 'obs-px-field' }, [
					E('label', { 'class': 'obs-px-field-label' }, 'Название группы'),
					nameIn
				]),
				E('div', { 'class': 'obs-px-field' }, [
					E('label', { 'class': 'obs-px-field-label' }, 'Тип группы'),
					typeSel
				])
			]),
			E('div', { 'class': 'obs-px-field' }, [
				E('label', { 'class': 'obs-px-field-label' }, 'Участники группы (узлы и подписки)'),
				membersHost
			]),
			E('div', { 'class': 'obs-px-editor-foot' }, [
				cancelBtn,
				saveBtn
			])
		])
	]);
}

function buildSubscriptionEditorEl(ctx, helpers, editSub, onClose) {
	var state = ctx.state || {};
	var cfg = state.trubaConfig || {};
	var sub = editSub || {};
	var sid = sub.id || sub['.name'] || '';
	var isNew = !sid;

	var draft = {
		id: sid,
		name: sub.name || '',
		enabled: sub.enabled !== '0' && sub.enabled !== false && sub.enabled !== 0,
		url: sub.url || '',
		format: sub.format || 'auto',
		group_mode: (sub.group_mode === 'selector' || sub.group_mode === 'urltest') ? sub.group_mode : 'urltest',
		update_interval_h: sub.update_interval_h != null ? String(sub.update_interval_h) : '12',
		filter_include: sub.filter_include || '',
		filter_exclude: sub.filter_exclude != null ? sub.filter_exclude : 'Traffic|Expire',
		detour: sub.detour || ''
	};

	var nameIn = E('input', {
		'type': 'text',
		'id': 'sm-truba-sub-name',
		'data-focus-key': 'truba-sub-name',
		'class': 'obs-inp obs-px-input',
		'placeholder': 'Например: Main Provider',
		'autocomplete': 'off',
		'value': draft.name
	});
	nameIn.addEventListener('input', function() { draft.name = nameIn.value; });

	var urlIn = E('input', {
		'type': 'url',
		'id': 'sm-truba-sub-url',
		'data-focus-key': 'truba-sub-url',
		'class': 'obs-inp obs-px-input obs-px-mono',
		'placeholder': 'https://provider.example/subscription?token=…',
		'autocomplete': 'off',
		'spellcheck': 'false',
		'value': draft.url
	});
	urlIn.addEventListener('input', function() { draft.url = urlIn.value; });

	var fmtSel = E('select', { 'id': 'sm-truba-sub-format', 'class': 'obs-inp obs-px-select' }, [
		E('option', { 'value': 'auto', 'selected': draft.format === 'auto' ? 'selected' : null }, 'Автоопределение (auto)'),
		E('option', { 'value': 'base64', 'selected': draft.format === 'base64' ? 'selected' : null }, 'Base64 / URI-список'),
		E('option', { 'value': 'singbox', 'selected': draft.format === 'singbox' ? 'selected' : null }, 'Sing-box JSON'),
		E('option', { 'value': 'clash', 'selected': draft.format === 'clash' ? 'selected' : null }, 'Clash / Mihomo')
	]);
	fmtSel.addEventListener('change', function() { draft.format = fmtSel.value; });

	var groupModeSel = E('select', { 'id': 'sm-truba-sub-group-mode', 'class': 'obs-inp obs-px-select' }, [
		E('option', { 'value': 'urltest', 'selected': draft.group_mode === 'urltest' ? 'selected' : null }, 'URLTest (автовыбор по пингу)'),
		E('option', { 'value': 'selector', 'selected': draft.group_mode === 'selector' ? 'selected' : null }, 'Selector (ручной выбор узла)')
	]);
	groupModeSel.addEventListener('change', function() { draft.group_mode = groupModeSel.value; });

	var intIn = E('input', {
		'type': 'number',
		'id': 'sm-truba-sub-update-interval',
		'class': 'obs-inp obs-px-input obs-px-mono',
		'min': '1',
		'max': '720',
		'value': draft.update_interval_h
	});
	intIn.addEventListener('input', function() { draft.update_interval_h = intIn.value; });

	var incIn = E('input', {
		'type': 'text',
		'id': 'sm-truba-sub-filter-include',
		'class': 'obs-inp obs-px-input obs-px-mono',
		'placeholder': 'Regex включения (например NL|DE|FI)',
		'value': draft.filter_include
	});
	incIn.addEventListener('input', function() { draft.filter_include = incIn.value; });

	var excIn = E('input', {
		'type': 'text',
		'id': 'sm-truba-sub-filter-exclude',
		'class': 'obs-inp obs-px-input obs-px-mono',
		'placeholder': 'Traffic|Expire|RU',
		'value': draft.filter_exclude
	});
	excIn.addEventListener('input', function() { draft.filter_exclude = excIn.value; });

	var detourOpts = buildDetourChoices(cfg, '');
	var detourSel = E('select', { 'id': 'sm-truba-sub-detour', 'class': 'obs-inp obs-px-select' }, detourOpts.map(function(d) {
		return E('option', {
			'value': d.value,
			'selected': draft.detour === d.value ? 'selected' : null
		}, d.label);
	}));
	detourSel.addEventListener('change', function() { draft.detour = detourSel.value; });

	var enabledSw = makeSwitchBtn({
		checked: draft.enabled,
		onLabel: 'Включена',
		offLabel: 'Отключена',
		onChange: function(next) { draft.enabled = next; }
	});

	var savePending = false;
	var cancelBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn ghost',
		'click': function() { if (!savePending && typeof onClose === 'function') onClose(); }
	}, 'Отмена');

	function setSavePending(pending) {
		savePending = !!pending;
		saveBtn.disabled = savePending;
		cancelBtn.disabled = savePending;
		saveBtn.replaceChildren.apply(saveBtn, savePending
			? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Сохранение...']
			: [icons.svg('check', { class: 'obs-inline-icon' }), isNew ? 'Добавить подписку' : 'Сохранить подписку']);
	}

	var saveBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn',
		'click': function() {
			if (savePending) return;
			var nm = String(draft.name || '').trim();
			var u = String(draft.url || '').trim();
			if (!nm || !u) {
				ui.addNotification(null, E('p', 'Укажите название и URL подписки'), 'warning');
				return;
			}
			setSavePending(true);
			truba_api.saveSubscription({
				id: draft.id || undefined,
				name: nm,
				enabled: draft.enabled ? '1' : '0',
				url: u,
				format: draft.format || 'auto',
				group_mode: draft.group_mode || 'urltest',
				update_interval_h: String(Number(draft.update_interval_h) || 12),
				filter_include: String(draft.filter_include || '').trim(),
				filter_exclude: String(draft.filter_exclude || '').trim(),
				detour: draft.detour || ''
			}).then(function(res) {
				var saveErr = saveResponseError(res, 'RPC saveSubscription вернул пустой ответ');
				if (saveErr) throw new Error(saveErr);
				ui.addNotification(null, E('p', 'Подписка «' + nm + '» сохранена'), 'info');
				return refreshAfterSave(helpers).catch(function(err) {
					ui.addNotification(null, E('p', 'Подписка сохранена, но список не обновлён: ' + (err ? err.message : '')), 'warning');
				});
			}).then(function() {
				if (typeof onClose === 'function') onClose();
			}).catch(function(err) {
				ui.addNotification(null, E('p', 'Ошибка сохранения подписки: ' + (err ? err.message : '')), 'danger');
			}).then(function() {
				setSavePending(false);
			});
		}
	}, [icons.svg('check', { class: 'obs-inline-icon' }), isNew ? 'Добавить подписку' : 'Сохранить подписку']);

	var closeBtn = E('button', {
		'type': 'button',
		'class': 'obs-chip',
		'aria-label': 'Закрыть редактор подписки',
		'title': 'Закрыть редактор',
		'click': function() { if (!savePending && typeof onClose === 'function') onClose(); }
	}, [icons.svg('close', { class: 'obs-inline-icon' }), 'Закрыть']);

	return E('div', { 'class': 'obs-panel' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('span', { 'class': 'obs-label' }, isNew ? 'Новая подписка' : ('Редактирование: ' + draft.name)),
			E('div', { 'class': 'right' }, [enabledSw, closeBtn])
		]),
		E('div', { 'class': 'obs-px-editor' }, [
			E('div', { 'class': 'obs-px-form-grid' }, [
				E('div', { 'class': 'obs-px-field' }, [
					E('label', { 'class': 'obs-px-field-label', 'for': 'sm-truba-sub-name' }, 'Название подписки'),
					nameIn,
					E('div', { 'class': 'obs-px-field-hint' }, 'Короткое имя провайдера для карточек и групп.')
				]),
				E('div', { 'class': 'obs-px-field' }, [
					E('label', { 'class': 'obs-px-field-label', 'for': 'sm-truba-sub-format' }, 'Формат'),
					fmtSel,
					E('div', { 'class': 'obs-px-field-hint' }, 'Auto распознаёт Base64, Sing-box и Clash.')
				])
			]),
			E('div', { 'class': 'obs-px-field' }, [
				E('label', { 'class': 'obs-px-field-label', 'for': 'sm-truba-sub-url' }, 'URL подписки'),
				urlIn,
				E('div', { 'class': 'obs-px-field-hint' }, 'Полная HTTPS-ссылка провайдера; токен остаётся только в конфигурации роутера.')
			]),
			E('div', { 'class': 'obs-px-form-grid' }, [
				E('div', { 'class': 'obs-px-field' }, [
					E('label', { 'class': 'obs-px-field-label', 'for': 'sm-truba-sub-group-mode' }, 'Режим группы узлов'),
					groupModeSel,
					E('div', { 'class': 'obs-px-field-hint' }, 'URLTest выбирает быстрый узел, Selector — ручной выбор.')
				]),
				E('div', { 'class': 'obs-px-field' }, [
					E('label', { 'class': 'obs-px-field-label', 'for': 'sm-truba-sub-update-interval' }, 'Автообновление, часов'),
					intIn,
					E('div', { 'class': 'obs-px-field-hint' }, 'От 1 до 720 часов; переключатель выше включает подписку.')
				])
			]),
			E('div', { 'class': 'obs-px-form-grid' }, [
				E('div', { 'class': 'obs-px-field' }, [
					E('label', { 'class': 'obs-px-field-label', 'for': 'sm-truba-sub-filter-include' }, 'Фильтр включения (Regex)'),
					incIn
				]),
				E('div', { 'class': 'obs-px-field' }, [
					E('label', { 'class': 'obs-px-field-label', 'for': 'sm-truba-sub-filter-exclude' }, 'Фильтр исключения (Regex)'),
					excIn
				])
			]),
			E('div', { 'class': 'obs-px-field' }, [
				E('label', { 'class': 'obs-px-field-label', 'for': 'sm-truba-sub-detour' }, 'Цепочка Detour для узлов подписки'),
				detourSel
			]),
			E('div', { 'class': 'obs-px-editor-foot' }, [
				cancelBtn,
				saveBtn
			])
		])
	]);
}

function buildProxyNodesPanel(ctx, helpers) {
	var h = helpers || {};
	var state = ctx.state || {};

	if (!state.trubaConfig && !state.trubaConfigLoading && typeof h.fetchTrubaConfig === 'function')
		h.fetchTrubaConfig(false);

	var cfg = state.trubaConfig || {};
	var outbounds = Array.isArray(cfg.outbounds) ? cfg.outbounds : [];
	var subscriptions = Array.isArray(cfg.subscriptions) ? cfg.subscriptions : [];
	var nodesDelay = (state.proxyData && state.proxyData.nodes_delay) || {};
	if (!state.proxyDelaysTesting) state.proxyDelaysTesting = {};
	if (!state.trubaSubRefreshing) state.trubaSubRefreshing = {};

	var container = E('div', {
		'id': 'sm-proxy-nodes-panel',
		'style': 'display:flex;flex-direction:column;gap:12px;'
	});

	// 1) Quick Paste Box
	container.appendChild(buildQuickPasteCard(ctx, h));

	// Group / Node Editor Host
	if (state.trubaEditingGroup) {
		container.appendChild(E('div', { 'id': 'sm-truba-group-editor-host' }, [
			buildGroupCreatorEl(ctx, h, state.trubaEditingGroup === '__new__' ? {} : state.trubaEditingGroup, function() {
				state.trubaEditingGroup = null;
				if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			})
		]));
	}

	// 2) Outbounds & Groups Table
	var addGroupBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn ghost',
		'click': function() {
			state.trubaEditingGroup = '__new__';
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
		}
	}, [icons.svg('plus', { class: 'obs-inline-icon' }), 'Создать группу (URLTest / Selector)']);

	var warpBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn',
		'disabled': state.trubaWarpGenerating ? 'disabled' : null,
		'title': 'Автоматически зарегистрировать бесплатный Cloudflare WARP WireGuard профиль (удобно использовать как выход или Detour-цепочку)',
		'click': function() {
			if (state.trubaWarpGenerating) return;
			state.trubaWarpGenerating = true;
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			truba_api.generateWarp().then(function(res) {
				if (!res || res.ok !== true) {
					var errMsg = (res && (res.hint || res.error || res.message)) || 'ошибка API';
					throw new Error(errMsg);
				}
				if (res.saved === true) {
					var savedLabel = (res.name || 'Cloudflare WARP') + (res.id ? (' (' + res.id + ')') : '');
					ui.addNotification(null, E('p', 'Профиль Cloudflare WARP сохранён: ' + savedLabel), 'info');
					return refreshAfterSave(h);
				}
				if (res.outbound || res.raw_uri) {
					var obSrc = (res.outbound && typeof res.outbound === 'object') ? res.outbound : {};
					var fbName = String(res.name || obSrc.name || obSrc.tag || 'Cloudflare WARP').trim();
					var fbPayload = {
						name: fbName,
						enabled: '1',
						type: obSrc.type || 'warp',
						raw_uri: res.raw_uri || obSrc.raw_uri || '',
						server: String(obSrc.server || (obSrc.peers && obSrc.peers[0] && obSrc.peers[0].address) || ''),
						port: String(obSrc.server_port || obSrc.port || (obSrc.peers && obSrc.peers[0] && obSrc.peers[0].port) || '')
					};
					return truba_api.saveOutbound(fbPayload).then(function(saveRes) {
						var saveErr = saveResponseError(saveRes, 'Не удалось сохранить сгенерированный профиль WARP');
						if (saveErr) throw new Error(saveErr);
						var savedId = (saveRes && saveRes.id) || '';
						ui.addNotification(null, E('p', 'Профиль Cloudflare WARP сохранён: ' + fbName + (savedId ? (' (' + savedId + ')') : '')), 'info');
						return refreshAfterSave(h);
					});
				}
				throw new Error((res.hint || res.error || res.message) || 'WARP профиль не был сохранён сервером');
			}).catch(function(err) {
				ui.addNotification(null, E('p', 'Не удалось создать WARP: ' + (err ? err.message : '')), 'danger');
			}).then(function() {
				state.trubaWarpGenerating = false;
				if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			});
		}
	}, state.trubaWarpGenerating
		? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Генерация WARP...']
		: [icons.svg('zap', { class: 'obs-inline-icon' }), 'Сгенерировать Cloudflare WARP']);

	var obRows = [];
	if (!outbounds.length) {
		obRows.push(E('tr', {}, E('td', { 'colspan': '6' }, E('div', { 'class': 'obs-px-empty' },
			'Нет сохранённых узлов. Вставьте ссылку VLESS/Hysteria2/WireGuard выше или нажмите «Сгенерировать Cloudflare WARP».'))));
	} else {
		outbounds.forEach(function(ob) {
			var oid = ob.id || ob['.name'] || ob.tag || ob.name || '';
			var obName = ob.name || oid;
			var testKey = oid || obName;
			var typ = String(ob.type || 'vless').toLowerCase();
			var isGroup = (typ === 'urltest' || typ === 'selector');
			var isEn = ob.enabled !== '0' && ob.enabled !== false && ob.enabled !== 0;
			var members = toArray(ob.members);
			var endpointTxt = isGroup
				? ('Участники (' + members.length + '): ' + members.join(', '))
				: ((ob.server || '—') + (ob.port ? (':' + ob.port) : ''));

			var detourChoices = buildDetourChoices(cfg, oid);
			var detourSel = !isGroup ? E('select', {
				'class': 'obs-inp',
				'title': 'Выбрать узел-посредник (Detour) для цепочки проксирования'
			}, detourChoices.map(function(d) {
				return E('option', {
					'value': d.value,
					'selected': (ob.detour || '') === d.value ? 'selected' : null
				}, d.label);
			})) : E('span', { 'class': 'sm-text-muted' }, 'Группа');

			if (!isGroup) {
				detourSel.addEventListener('change', function() {
					var prevVal = ob.detour || '';
					var copy = Object.assign({}, ob, { id: oid, detour: detourSel.value });
					detourSel.disabled = true;
					truba_api.saveOutbound(copy).then(function(res) {
						detourSel.disabled = false;
						if (!res || res.ok === false) {
							detourSel.value = prevVal;
							ui.addNotification(null, E('p', 'Ошибка смены Detour: ' + ((res && (res.error || res.message)) || 'некорректный ответ')), 'danger');
							return;
						}
						ui.addNotification(null, E('p', 'Цепочка Detour для «' + obName + '» обновлена'), 'info');
						if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
					}).catch(function(err) {
						detourSel.disabled = false;
						detourSel.value = prevVal;
						ui.addNotification(null, E('p', 'Ошибка RPC saveOutbound: ' + (err ? err.message : '')), 'danger');
					});
				});
			}

			var dVal = (oid && nodesDelay[oid] != null) ? nodesDelay[oid] : nodesDelay[obName];
			var isTesting = !!((oid && state.proxyDelaysTesting[oid]) || state.proxyDelaysTesting[obName]);
			var delayBadge = null;
			if (isTesting) {
				delayBadge = E('span', { 'class': 'obs-pill info' }, '...');
			} else if (dVal != null) {
				var dn = Number(dVal);
				if (dn > 0) delayBadge = E('span', { 'class': 'obs-pill ' + (dn < 120 ? 'ok' : (dn <= 300 ? 'warn' : 'crit')) }, Math.round(dn) + ' ms');
				else delayBadge = E('span', { 'class': 'obs-pill crit' }, 'timeout');
			}

			var testBtn = E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'disabled': isTesting ? 'disabled' : null,
				'title': 'Проверить задержку через Clash API (tag: ' + testKey + ')',
				'click': function() {
					if (typeof h.runProxyDelayTest === 'function') {
						h.runProxyDelayTest(testKey);
						if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
						return;
					}
					state.proxyDelaysTesting[testKey] = true;
					if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
					api.callTestProxyDelay(testKey, 'https://www.gstatic.com/generate_204', 3000).then(function(res) {
						delete state.proxyDelaysTesting[testKey];
						if (!state.proxyData) state.proxyData = {};
						if (!state.proxyData.nodes_delay) state.proxyData.nodes_delay = {};
						state.proxyData.nodes_delay[testKey] = (res && res.delay > 0) ? Number(res.delay) : 0;
						if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
					}).catch(function(err) {
						delete state.proxyDelaysTesting[testKey];
						ui.addNotification(null, E('p', 'Ошибка замера задержки: ' + (err ? err.message : '')), 'danger');
						if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
					});
				}
			}, [icons.svg(isTesting ? 'spinner' : 'zap', { class: 'obs-inline-icon' + (isTesting ? ' obs-icon-spin' : '') }), 'Пинг']);

			var toggleSw = makeSwitchBtn({
				checked: isEn,
				onLabel: 'Вкл',
				offLabel: 'Выкл',
				onChange: function(next, btn) {
					btn.disabled = true;
					var copy = Object.assign({}, ob, { id: oid, enabled: next ? '1' : '0' });
					truba_api.saveOutbound(copy).then(function(res) {
						btn.disabled = false;
						if (!res || res.ok === false) {
							setSwitchState(btn, isEn, btn._smOnLabel, btn._smOffLabel);
							ui.addNotification(null, E('p', 'Ошибка переключения узла: ' + ((res && (res.error || res.message)) || 'некорректный ответ')), 'danger');
							return;
						}
						if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
					}).catch(function(err) {
						btn.disabled = false;
						setSwitchState(btn, isEn, btn._smOnLabel, btn._smOffLabel);
						ui.addNotification(null, E('p', 'Ошибка RPC saveOutbound: ' + (err ? err.message : '')), 'danger');
					});
				}
			});

			function doDeleteOutbound() {
				truba_api.deleteOutbound(oid).then(function(res) {
					if (!res || res.ok === false) {
						ui.addNotification(null, E('p', 'Ошибка удаления узла: ' + ((res && (res.error || res.message)) || 'некорректный ответ')), 'danger');
						return;
					}
					ui.addNotification(null, E('p', 'Узел удалён'), 'info');
					if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
				}).catch(function(err) {
					ui.addNotification(null, E('p', 'Ошибка RPC deleteOutbound: ' + (err ? err.message : '')), 'danger');
				});
			}

			var delBtn = ctx.renderConfirmBtn ? ctx.renderConfirmBtn({
				key: 'del_ob_' + oid,
				label: 'Удалить',
				promptText: 'Удалить?',
				btnClass: 'obs-chip danger',
				onConfirm: doDeleteOutbound
			}) : E('button', {
				'type': 'button',
				'class': 'obs-chip danger',
				'click': doDeleteOutbound
			}, [icons.svg('trash', { size: 13, class: 'obs-inline-icon' }), 'Удалить']);

			obRows.push(E('tr', { 'class': isEn ? '' : 'obs-rule-off' }, [
				E('td', { 'class': 'h', 'data-label': 'Имя узла / Тег' }, E('div', { 'class': 'obs-px-card-meta' }, utils.notNull([
					E('strong', {}, obName),
					(oid && oid !== obName) ? E('span', { 'class': 'obs-pill dim obs-mono', 'title': 'sing-box tag / UCI ID' }, oid) : null,
					!isEn ? E('span', { 'class': 'obs-pill dim' }, 'Выкл') : null
				]))),
				E('td', { 'data-label': 'Протокол' }, E('span', { 'class': 'obs-pill ' + (isGroup ? 'info' : 'violet') }, typ.toUpperCase())),
				E('td', { 'class': 'obs-mono', 'data-label': 'Сервер : Порт / Состав' }, endpointTxt),
				E('td', { 'data-label': 'Цепочка (Detour)' }, detourSel),
				E('td', { 'data-label': 'Задержка' }, E('div', { 'class': 'obs-px-form-row' }, utils.notNull([
					delayBadge,
					testBtn
				]))),
				E('td', { 'data-label': 'Действия' }, E('div', { 'class': 'obs-px-form-row' }, utils.notNull([
					isGroup ? E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'click': function() {
							state.trubaEditingGroup = ob;
							if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
						}
					}, [icons.svg('edit', { size: 13, class: 'obs-inline-icon' }), 'Изменить']) : null,
					toggleSw,
					delBtn
				])))
			]));
		});
	}

	container.appendChild(E('div', { 'class': 'obs-panel' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('span', { 'class': 'obs-label' }, 'Узлы, цепочки Detour и группы (Outbounds)'),
			E('span', { 'class': 'obs-pill dim' }, String(outbounds.length)),
			E('div', { 'class': 'right' }, [
				warpBtn,
				addGroupBtn
			])
		]),
		E('div', { 'class': 'obs-px-table-wrap' }, [
			E('table', { 'class': 'obs-tbl sm-table sm-table-responsive-cards' }, [
				E('thead', {}, E('tr', {}, [
					E('th', {}, 'Имя узла / Тег'),
					E('th', {}, 'Протокол'),
					E('th', {}, 'Сервер : Порт / Состав'),
					E('th', {}, 'Цепочка (Detour)'),
					E('th', {}, 'Задержка'),
					E('th', {}, 'Действия')
				])),
				E('tbody', {}, obRows)
			])
		])
	]));

	// Subscription Editor Host
	if (state.trubaEditingSub) {
		container.appendChild(E('div', { 'id': 'sm-truba-sub-editor-host' }, [
			buildSubscriptionEditorEl(ctx, h, state.trubaEditingSub === '__new__' ? {} : state.trubaEditingSub, function() {
				state.trubaEditingSub = null;
				if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			})
		]));
	}

	// 3) Subscriptions Panel
	var addSubBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn',
		'click': function() {
			state.trubaEditingSub = '__new__';
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
		}
	}, [icons.svg('plus', { class: 'obs-inline-icon' }), 'Добавить подписку']);

	var subBody;
	if (!subscriptions.length) {
		subBody = E('div', { 'class': 'obs-px-empty' },
			'Подписки пока не добавлены. Нажмите «Добавить подписку», чтобы подключить URL провайдера (Base64 / Sing-box / Clash) с автоматической фильтрацией и обновлением.');
	} else {
		subBody = E('div', { 'class': 'obs-px-cards-grid' }, subscriptions.map(function(sub) {
			var sid = sub.id || sub['.name'] || '';
			var isEn = sub.enabled !== '0' && sub.enabled !== false && sub.enabled !== 0;
			var isRef = !!state.trubaSubRefreshing[sid];
			var sInfo = parseSubInfo(sub.sub_info);
			var lastUpdStr = formatDateTime(sub.last_updated);
			var gMode = (sub.group_mode === 'selector' || sub.group_mode === 'urltest') ? sub.group_mode : 'urltest';

			var trafficEl = null;
			if (sInfo && Number(sInfo.total) > 0) {
				var used = (Number(sInfo.upload) || 0) + (Number(sInfo.download) || 0);
				var tot = Number(sInfo.total) || 1;
				var pct = Math.min(100, Math.max(0, Math.round((used / tot) * 100)));
				var expStr = formatExpireDate(sInfo.expire);
				var fillCol = pct >= 95 ? 'var(--obs-red)' : (pct >= 80 ? 'var(--obs-amber)' : 'var(--obs-cyan)');
				trafficEl = E('div', { 'class': 'obs-px-field' }, utils.notNull([
					E('div', { 'class': 'obs-bar-row' }, [
						E('span', {
							'class': 'bt',
							'role': 'progressbar',
							'aria-label': 'Использовано трафика',
							'aria-valuemin': '0',
							'aria-valuemax': '100',
							'aria-valuenow': String(pct)
						}, E('span', { 'class': 'bf', 'style': 'width:' + pct + '%;background:' + fillCol + ';' }))
					]),
					E('div', { 'class': 'obs-px-card-head obs-mono' }, utils.notNull([
						E('span', { 'class': 'obs-px-field-hint' }, utils.fmtBytes(used) + ' / ' + utils.fmtBytes(tot) + ' (' + pct + '%)'),
						expStr ? E('span', { 'class': 'obs-px-field-hint' }, 'До ' + expStr) : null
					]))
				]));
			}

			var refreshBtn = E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'disabled': isRef ? 'disabled' : null,
				'click': function() {
					state.trubaSubRefreshing[sid] = true;
					if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
					truba_api.refreshSubscription(sid).then(function(res) {
						delete state.trubaSubRefreshing[sid];
						if (!res || res.ok === false) {
							ui.addNotification(null, E('p', 'Ошибка обновления подписки: ' + ((res && (res.error || res.message)) || 'некорректный ответ')), 'warning');
						} else {
							ui.addNotification(null, E('p', 'Подписка «' + (sub.name || sid) + '» обновлена'), 'info');
						}
						if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
					}).catch(function(err) {
						delete state.trubaSubRefreshing[sid];
						ui.addNotification(null, E('p', 'Ошибка: ' + (err ? err.message : '')), 'danger');
						if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
					});
				}
			}, isRef ? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Обновление...'] : [icons.svg('refresh', { class: 'obs-inline-icon' }), 'Обновить']);

			function doDeleteSub() {
				truba_api.deleteSubscription(sid).then(function(res) {
					if (!res || res.ok === false) {
						ui.addNotification(null, E('p', 'Ошибка удаления подписки: ' + ((res && (res.error || res.message)) || 'некорректный ответ')), 'danger');
						return;
					}
					ui.addNotification(null, E('p', 'Подписка удалена'), 'info');
					if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
				}).catch(function(err) {
					ui.addNotification(null, E('p', 'Ошибка RPC deleteSubscription: ' + (err ? err.message : '')), 'danger');
				});
			}

			var delBtn = ctx.renderConfirmBtn ? ctx.renderConfirmBtn({
				key: 'del_sub_' + sid,
				label: 'Удалить',
				promptText: 'Удалить?',
				btnClass: 'obs-chip danger',
				onConfirm: doDeleteSub
			}) : E('button', {
				'type': 'button',
				'class': 'obs-chip danger',
				'click': doDeleteSub
			}, [icons.svg('trash', { size: 13, class: 'obs-inline-icon' }), 'Удалить']);

			return E('div', { 'class': 'obs-px-card' + (isEn ? ' is-active' : ' is-disabled') }, utils.notNull([
				E('div', { 'class': 'obs-px-card-head' }, [
					E('strong', { 'class': 'obs-set-title obs-px-card-title' }, sub.name || sid),
					E('div', { 'class': 'obs-px-card-meta' }, [
						E('span', { 'class': 'obs-pill ' + (isEn ? 'ok' : 'dim') }, isEn ? 'Вкл' : 'Выкл'),
						E('span', { 'class': 'obs-pill violet' }, String(sub.node_count != null ? sub.node_count : 0) + ' узлов')
					])
				]),
				E('div', { 'class': 'obs-px-field-hint obs-mono obs-px-subscription-url', 'title': sub.url || '' },
					utils.middleTruncate(sub.url || '—', 52)),
				E('div', { 'class': 'obs-px-card-meta' }, utils.notNull([
					E('span', { 'class': 'obs-pill info' }, 'Формат: ' + (sub.format || 'auto')),
					E('span', { 'class': 'obs-pill cyan' }, gMode === 'selector' ? 'Selector' : 'URLTest'),
					sub.filter_include ? E('span', { 'class': 'obs-pill ok' }, 'Inc: ' + sub.filter_include) : null,
					sub.filter_exclude ? E('span', { 'class': 'obs-pill dim' }, 'Exc: ' + sub.filter_exclude) : null,
					sub.detour ? E('span', { 'class': 'obs-pill violet' }, 'Detour → ' + sub.detour) : null
				])),
				lastUpdStr ? E('div', { 'class': 'obs-px-field-hint obs-mono' }, 'Обновлено: ' + lastUpdStr) : null,
				trafficEl,
				E('div', { 'class': 'obs-px-card-foot' }, [
					refreshBtn,
					E('div', { 'class': 'obs-px-card-actions' }, [
						E('button', {
							'type': 'button',
							'class': 'obs-chip',
							'click': function() {
								state.trubaEditingSub = sub;
								if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
							}
						}, [icons.svg('edit', { size: 13, class: 'obs-inline-icon' }), 'Редактировать']),
						delBtn
					])
				])
			]));
		}));
	}

	container.appendChild(E('div', { 'class': 'obs-panel' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('span', { 'class': 'obs-label' }, 'Подписки (Subscriptions)'),
			E('span', { 'class': 'obs-pill dim' }, String(subscriptions.length)),
			E('div', { 'class': 'right' }, [addSubBtn])
		]),
		subBody
	]));

	return container;
}

return baseclass.extend({
	buildProxyNodesPanel: buildProxyNodesPanel
});
