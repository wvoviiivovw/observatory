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

function obsTintPill(text, tone, title) {
	var style = '';
	if (tone === 'violet') style = 'background:var(--sm-violet-bg);color:var(--obs-magenta);';
	else if (tone === 'info') style = 'background:var(--sm-info-bg);color:var(--obs-cyan);';
	var cls = 'obs-pill ' + (tone === 'ok' || tone === 'warn' || tone === 'crit' ? tone : 'dim');
	var attrs = { 'class': cls };
	if (style) attrs.style = style;
	if (title) attrs.title = title;
	return E('span', attrs, text);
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
		'class': 'obs-inp obs-mono',
		'rows': '3',
		'style': 'width:100%;font-size:11.5px;',
		'placeholder': 'Вставьте ссылку vless://, vmess://, trojan://, ss://, hysteria2://, tuic://, socks:// или конфиг WireGuard / AmneziaWG ([Interface] ... [Peer] ...)'
	}, state.trubaUriRaw || '');
	rawArea.addEventListener('input', function() {
		state.trubaUriRaw = rawArea.value;
	});

	var customNameIn = E('input', {
		'type': 'text',
		'class': 'obs-inp',
		'style': 'flex:1 1 180px;min-width:150px;',
		'placeholder': 'Имя узла (необязательно — из ссылки)',
		'value': state.trubaUriCustomName || ''
	});
	customNameIn.addEventListener('input', function() {
		state.trubaUriCustomName = customNameIn.value;
	});

	var detourOpts = buildDetourChoices(cfg, '');
	var detourSel = E('select', { 'class': 'obs-inp', 'title': 'Цепочка проксирования (Detour), например VLESS поверх WARP' },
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
		: [icons.svg('plus', { class: 'obs-inline-icon' }), 'Разобрать и добавить узел']);

	var previewEl = null;
	if (preview) {
		if (preview.ok === false) {
			previewEl = E('div', { 'class': 'obs-alert crit', 'style': 'margin-top:10px;border-radius:6px;' }, [
				E('span', { 'class': 'sev' }, 'ERROR'),
				E('div', {}, 'Ошибка парсера URI: ' + String(preview.error || 'неверный формат'))
			]);
		} else {
			var ob = preview.outbound || {};
			var srv = ob.server || (ob.peers && ob.peers[0] && ob.peers[0].address) || '—';
			var prt = ob.server_port || ob.port || (ob.peers && ob.peers[0] && ob.peers[0].port) || '—';
			var tlsInfo = (ob.tls && ob.tls.enabled) ? ((ob.tls.reality && ob.tls.reality.enabled) ? 'REALITY' : 'TLS') + (ob.tls.server_name ? (' (' + ob.tls.server_name + ')') : '') : 'Без TLS';
			var trInfo = (ob.transport && ob.transport.type) ? String(ob.transport.type).toUpperCase() : 'TCP/Native';

			previewEl = E('div', {
				'style': 'margin-top:10px;padding:10px 12px;border:1px solid var(--obs-cyan);border-radius:var(--obs-r);background:var(--obs-bg2);display:flex;flex-direction:column;gap:8px;'
			}, [
				E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' }, [
						obsTintPill(String(preview.type || ob.type || 'NODE').toUpperCase(), 'violet'),
						E('strong', { 'class': 'obs-mono' }, preview.name || ob.tag || srv),
						obsTintPill(srv + ':' + prt, 'info'),
						obsTintPill(tlsInfo, 'ok'),
						obsTintPill(trInfo, 'dim')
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
					'class': 'obs-mono',
					'style': 'margin:0;padding:8px;background:var(--obs-bg0);border-radius:4px;font-size:11px;max-height:160px;overflow:auto;'
				}, JSON.stringify(ob, null, 2))
			]);
		}
	}

	return E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:14px;' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('span', { 'class': 'obs-label' }, 'Быстрый импорт узла (URI / WireGuard / AmneziaWG)'),
			E('div', { 'class': 'right' }, [
				obsTintPill('VLESS · XHTTP · REALITY · HY2 · TUIC · WG/AWG', 'info')
			])
		]),
		E('div', { 'class': 'obs-panel-body', 'style': 'display:flex;flex-direction:column;gap:8px;' }, utils.notNull([
			rawArea,
			E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;' }, [
				customNameIn,
				detourSel,
				parseBtn,
				addNowBtn
			]),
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
		'style': 'width:100%;',
		'placeholder': 'Например: Auto-Fastest или Выбор локации',
		'value': draft.name
	});
	nameIn.addEventListener('input', function() { draft.name = nameIn.value; });

	var typeSel = E('select', { 'class': 'obs-inp', 'style': 'width:100%;' }, [
		E('option', { 'value': 'urltest', 'selected': draft.type === 'urltest' ? 'selected' : null }, 'URLTest (автовыбор по минимальному пингу)'),
		E('option', { 'value': 'selector', 'selected': draft.type === 'selector' ? 'selected' : null }, 'Selector (ручное переключение в UI)')
	]);
	typeSel.addEventListener('change', function() { draft.type = typeSel.value; });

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

	var membersHost = E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;' });
	function renderMembers() {
		membersHost.innerHTML = '';
		if (!candidates.length) {
			membersHost.appendChild(E('span', { 'style': 'font-size:12px;color:var(--obs-text3);' }, 'Сначала добавьте узлы или подписки.'));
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
			}, (active ? '✓ ' : '+ ') + c.label));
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

	var fieldLblStyle = 'font-size:11.5px;font-weight:600;color:var(--obs-text2);margin-bottom:4px;display:block;';

	return E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:14px;border:1px solid var(--obs-cyan);' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('span', { 'class': 'obs-label' }, isNew ? 'Создание группы узлов (URLTest / Selector)' : ('Редактирование группы: ' + draft.name))
		]),
		E('div', { 'class': 'obs-panel-body', 'style': 'display:flex;flex-direction:column;gap:12px;' }, [
			E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;' }, [
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Название группы'),
					nameIn
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Тип группы'),
					typeSel
				])
			]),
			E('div', {}, [
				E('label', { 'style': fieldLblStyle }, 'Участники группы (узлы и подписки)'),
				membersHost
			]),
			E('div', { 'style': 'display:flex;justify-content:flex-end;gap:8px;' }, [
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
		update_interval_h: sub.update_interval_h != null ? String(sub.update_interval_h) : '12',
		filter_include: sub.filter_include || '',
		filter_exclude: sub.filter_exclude != null ? sub.filter_exclude : 'Traffic|Expire',
		detour: sub.detour || ''
	};

	var nameIn = E('input', {
		'type': 'text',
		'class': 'obs-inp',
		'style': 'width:100%;',
		'placeholder': 'Например: Main Provider',
		'value': draft.name
	});
	nameIn.addEventListener('input', function() { draft.name = nameIn.value; });

	var urlIn = E('input', {
		'type': 'url',
		'class': 'obs-inp obs-mono',
		'style': 'width:100%;',
		'placeholder': 'https://example.com/sub/...',
		'value': draft.url
	});
	urlIn.addEventListener('input', function() { draft.url = urlIn.value; });

	var fmtSel = E('select', { 'class': 'obs-inp', 'style': 'width:100%;' }, [
		E('option', { 'value': 'auto', 'selected': draft.format === 'auto' ? 'selected' : null }, 'Автоопределение (auto)'),
		E('option', { 'value': 'base64', 'selected': draft.format === 'base64' ? 'selected' : null }, 'Base64 / URI-список'),
		E('option', { 'value': 'singbox', 'selected': draft.format === 'singbox' ? 'selected' : null }, 'Sing-box JSON'),
		E('option', { 'value': 'clash', 'selected': draft.format === 'clash' ? 'selected' : null }, 'Clash / Mihomo')
	]);
	fmtSel.addEventListener('change', function() { draft.format = fmtSel.value; });

	var intIn = E('input', {
		'type': 'number',
		'class': 'obs-inp',
		'style': 'width:100%;',
		'min': '1',
		'max': '720',
		'value': draft.update_interval_h
	});
	intIn.addEventListener('input', function() { draft.update_interval_h = intIn.value; });

	var incIn = E('input', {
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'style': 'width:100%;',
		'placeholder': 'Regex включения (например NL|DE|FI)',
		'value': draft.filter_include
	});
	incIn.addEventListener('input', function() { draft.filter_include = incIn.value; });

	var excIn = E('input', {
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'style': 'width:100%;',
		'placeholder': 'Traffic|Expire|RU',
		'value': draft.filter_exclude
	});
	excIn.addEventListener('input', function() { draft.filter_exclude = excIn.value; });

	var detourOpts = buildDetourChoices(cfg, '');
	var detourSel = E('select', { 'class': 'obs-inp', 'style': 'width:100%;' }, detourOpts.map(function(d) {
		return E('option', {
			'value': d.value,
			'selected': draft.detour === d.value ? 'selected' : null
		}, d.label);
	}));
	detourSel.addEventListener('change', function() { draft.detour = detourSel.value; });

	var enabledChk = E('input', {
		'type': 'checkbox',
		'checked': draft.enabled ? 'checked' : null
	});
	enabledChk.addEventListener('change', function() { draft.enabled = !!enabledChk.checked; });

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

	var fieldLblStyle = 'font-size:11.5px;font-weight:600;color:var(--obs-text2);margin-bottom:4px;display:block;';

	return E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:14px;border:1px solid var(--obs-magenta);' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('span', { 'class': 'obs-label' }, isNew ? 'Новая подписка (Subscription)' : ('Редактирование подписки: ' + draft.name)),
			E('div', { 'class': 'right' }, [
				E('label', { 'style': 'display:inline-flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;' }, [
					enabledChk,
					E('span', {}, 'Включена')
				])
			])
		]),
		E('div', { 'class': 'obs-panel-body', 'style': 'display:flex;flex-direction:column;gap:12px;' }, [
			E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;' }, [
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Название подписки'),
					nameIn
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Формат'),
					fmtSel
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Интервал автообновления (часов)'),
					intIn
				])
			]),
			E('div', {}, [
				E('label', { 'style': fieldLblStyle }, 'URL подписки'),
				urlIn
			]),
			E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;' }, [
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Фильтр включения (Regex)'),
					incIn
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Фильтр исключения (Regex)'),
					excIn
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Цепочка Detour для узлов подписки'),
					detourSel
				])
			]),
			E('div', { 'style': 'display:flex;justify-content:flex-end;gap:8px;' }, [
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

	var container = E('div', { 'id': 'sm-proxy-nodes-panel' });

	// 1) Quick Paste Box
	container.appendChild(buildQuickPasteCard(ctx, h));

	// Group / Node Editor Host
	var grpEditorHost = E('div', { 'id': 'sm-truba-group-editor-host' });
	if (state.trubaEditingGroup) {
		grpEditorHost.appendChild(buildGroupCreatorEl(ctx, h, state.trubaEditingGroup === '__new__' ? {} : state.trubaEditingGroup, function() {
			state.trubaEditingGroup = null;
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
		}));
	}
	container.appendChild(grpEditorHost);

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
			state.trubaWarpGenerating = true;
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			truba_api.generateWarp().then(function(res) {
				state.trubaWarpGenerating = false;
				if (!res || res.ok === false) {
					ui.addNotification(null, E('p', 'Не удалось сгенерировать WARP: ' + ((res && res.error) || 'ошибка API')), 'warning');
					if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
					return;
				}
				ui.addNotification(null, E('p', 'Профиль Cloudflare WARP успешно создан'), 'info');
				if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
			}).catch(function(err) {
				state.trubaWarpGenerating = false;
				ui.addNotification(null, E('p', 'Ошибка generateWarp: ' + (err ? err.message : '')), 'danger');
				if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			});
		}
	}, state.trubaWarpGenerating
		? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Генерация WARP...']
		: [icons.svg('zap', { class: 'obs-inline-icon' }), 'Сгенерировать Cloudflare WARP']);

	var obRows = [];
	if (!outbounds.length) {
		obRows.push(E('tr', {}, E('td', { 'colspan': '6', 'style': 'padding:20px;text-align:center;color:var(--obs-text3);' },
			'Нет сохранённых узлов. Вставьте ссылку VLESS/Hysteria2/WireGuard выше или нажмите «Сгенерировать Cloudflare WARP».')));
	} else {
		outbounds.forEach(function(ob) {
			var oid = ob.id || ob['.name'] || ob.tag || ob.name || '';
			var obName = ob.name || oid;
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
				'style': 'font-size:11.5px;padding:3px 6px;max-width:210px;',
				'title': 'Выбрать узел-посредник (Detour) для цепочки проксирования'
			}, detourChoices.map(function(d) {
				return E('option', {
					'value': d.value,
					'selected': (ob.detour || '') === d.value ? 'selected' : null
				}, d.label);
			})) : E('span', { 'style': 'font-size:11px;color:var(--obs-text3);' }, 'Группа');

			if (!isGroup) {
				detourSel.addEventListener('change', function() {
					var copy = Object.assign({}, ob, { id: oid, detour: detourSel.value });
					truba_api.saveOutbound(copy).then(function(res) {
						if (res && res.ok === false) {
							ui.addNotification(null, E('p', 'Ошибка смены Detour: ' + (res.error || '')), 'danger');
							return;
						}
						ui.addNotification(null, E('p', 'Цепочка Detour для «' + obName + '» обновлена'), 'info');
						if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
					});
				});
			}

			var dVal = nodesDelay[obName];
			var isTesting = !!state.proxyDelaysTesting[obName];
			var delayBadge = null;
			if (isTesting) {
				delayBadge = obsTintPill('...', 'info');
			} else if (dVal != null) {
				var dn = Number(dVal);
				if (dn > 0) delayBadge = obsTintPill(Math.round(dn) + ' ms', dn < 120 ? 'ok' : (dn <= 300 ? 'warn' : 'crit'));
				else delayBadge = obsTintPill('timeout', 'crit');
			}

			var testBtn = E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'disabled': isTesting ? 'disabled' : null,
				'title': 'Проверить задержку через Clash API (' + obName + ')',
				'click': function() {
					if (typeof h.runProxyDelayTest === 'function') {
						h.runProxyDelayTest(obName);
						return;
					}
					state.proxyDelaysTesting[obName] = true;
					if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
					api.callTestProxyDelay(obName, 'https://www.gstatic.com/generate_204', 3000).then(function(res) {
						delete state.proxyDelaysTesting[obName];
						if (!state.proxyData) state.proxyData = {};
						if (!state.proxyData.nodes_delay) state.proxyData.nodes_delay = {};
						state.proxyData.nodes_delay[obName] = (res && res.delay > 0) ? Number(res.delay) : 0;
						if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
					}).catch(function() {
						delete state.proxyDelaysTesting[obName];
						if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
					});
				}
			}, [icons.svg(isTesting ? 'spinner' : 'zap', { class: 'obs-inline-icon' + (isTesting ? ' obs-icon-spin' : '') }), 'Пинг']);

			var delBtn = ctx.renderConfirmBtn ? ctx.renderConfirmBtn({
				key: 'del_ob_' + oid,
				label: 'Удалить',
				promptText: 'Удалить?',
				btnClass: 'obs-chip danger',
				onConfirm: function() {
					truba_api.deleteOutbound(oid).then(function() {
						ui.addNotification(null, E('p', 'Узел удалён'), 'info');
						if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
					});
				}
			}) : E('button', {
				'type': 'button',
				'class': 'obs-chip danger',
				'click': function() {
					truba_api.deleteOutbound(oid).then(function() {
						if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
					});
				}
			}, 'Удалить');

			obRows.push(E('tr', { 'style': isEn ? '' : 'opacity:0.6;' }, [
				E('td', {}, [
					E('strong', { 'style': 'color:var(--obs-text);' }, obName),
					!isEn ? E('span', { 'class': 'obs-pill dim', 'style': 'margin-left:6px;' }, 'Выкл') : null
				]),
				E('td', {}, obsTintPill(typ.toUpperCase(), isGroup ? 'info' : 'violet')),
				E('td', { 'class': 'obs-mono', 'style': 'font-size:11.5px;word-break:break-all;' }, endpointTxt),
				E('td', {}, detourSel),
				E('td', {}, E('div', { 'style': 'display:inline-flex;align-items:center;gap:6px;' }, utils.notNull([
					delayBadge,
					testBtn
				]))),
				E('td', { 'style': 'white-space:nowrap;' }, utils.notNull([
					isGroup ? E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'style': 'margin-right:4px;',
						'click': function() {
							state.trubaEditingGroup = ob;
							if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
						}
					}, 'Изменить') : null,
					E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'style': 'margin-right:4px;',
						'click': function() {
							var copy = Object.assign({}, ob, { id: oid, enabled: isEn ? '0' : '1' });
							truba_api.saveOutbound(copy).then(function() {
								if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
							});
						}
					}, isEn ? 'Откл' : 'Вкл'),
					delBtn
				]))
			]));
		});
	}

	var outboundsPanel = E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:14px;' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('div', { 'style': 'display:flex;align-items:center;gap:8px;' }, [
				E('span', { 'class': 'obs-label' }, 'Узлы, цепочки Detour и группы (Outbounds)'),
				E('span', { 'class': 'obs-pill dim' }, String(outbounds.length))
			]),
			E('div', { 'class': 'right', 'style': 'display:flex;gap:6px;flex-wrap:wrap;' }, [
				warpBtn,
				addGroupBtn
			])
		]),
		E('div', { 'style': 'overflow-x:auto;' }, [
			E('table', { 'class': 'obs-tbl' }, [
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
	]);
	container.appendChild(outboundsPanel);

	// Subscription Editor Host
	var subEditorHost = E('div', { 'id': 'sm-truba-sub-editor-host' });
	if (state.trubaEditingSub) {
		subEditorHost.appendChild(buildSubscriptionEditorEl(ctx, h, state.trubaEditingSub === '__new__' ? {} : state.trubaEditingSub, function() {
			state.trubaEditingSub = null;
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
		}));
	}
	container.appendChild(subEditorHost);

	// 3) Subscriptions Panel
	var addSubBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn',
		'click': function() {
			state.trubaEditingSub = '__new__';
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
		}
	}, [icons.svg('plus', { class: 'obs-inline-icon' }), 'Добавить подписку']);

	var subGridStyle = 'display:grid;grid-template-columns:repeat(auto-fill,minmax(310px,1fr));gap:12px;padding:14px;';
	var subCardStyle = 'border:1px solid var(--obs-line2);border-radius:var(--obs-r);background:var(--obs-bg2);padding:12px 14px;display:flex;flex-direction:column;gap:8px;';

	var subBody;
	if (!subscriptions.length) {
		subBody = E('div', { 'class': 'obs-panel-body', 'style': 'color:var(--obs-text3);font-size:12px;' },
			'Подписки пока не добавлены. Нажмите «Добавить подписку», чтобы подключить URL провайдера (Base64 / Sing-box / Clash) с автоматической фильтрацией и обновлением.');
	} else {
		subBody = E('div', { 'style': subGridStyle }, subscriptions.map(function(sub) {
			var sid = sub.id || sub['.name'] || '';
			var isRef = !!state.trubaSubRefreshing[sid];
			var sInfo = parseSubInfo(sub.sub_info);
			var trafficEl = null;
			if (sInfo && Number(sInfo.total) > 0) {
				var used = (Number(sInfo.upload) || 0) + (Number(sInfo.download) || 0);
				var tot = Number(sInfo.total) || 1;
				var pct = Math.min(100, Math.max(0, Math.round((used / tot) * 100)));
				var expStr = formatExpireDate(sInfo.expire);
				var fillCol = pct >= 95 ? 'var(--obs-red)' : (pct >= 80 ? 'var(--obs-amber)' : 'var(--obs-cyan)');
				trafficEl = E('div', { 'style': 'display:flex;flex-direction:column;gap:4px;padding-top:6px;border-top:1px dashed var(--obs-line2);' }, utils.notNull([
					E('div', { 'class': 'obs-bar-row', 'style': 'padding:0;' }, [
						E('span', { 'class': 'bt', 'style': 'background:var(--obs-bg0);' },
							E('span', { 'class': 'bf', 'style': 'width:' + pct + '%;background:' + fillCol + ';' }))
					]),
					E('div', { 'class': 'obs-mono', 'style': 'display:flex;justify-content:space-between;font-size:11px;' }, [
						E('span', {}, utils.fmtBytes(used) + ' / ' + utils.fmtBytes(tot) + ' (' + pct + '%)'),
						expStr ? E('span', { 'style': 'color:var(--obs-text3);' }, 'До ' + expStr) : null
					])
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
						if (res && res.ok === false) {
							ui.addNotification(null, E('p', 'Ошибка обновления подписки: ' + (res.error || '')), 'warning');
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

			var delBtn = ctx.renderConfirmBtn ? ctx.renderConfirmBtn({
				key: 'del_sub_' + sid,
				label: 'Удалить',
				promptText: 'Удалить?',
				btnClass: 'obs-chip danger',
				onConfirm: function() {
					truba_api.deleteSubscription(sid).then(function() {
						ui.addNotification(null, E('p', 'Подписка удалена'), 'info');
						if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
					});
				}
			}) : E('button', {
				'type': 'button',
				'class': 'obs-chip danger',
				'click': function() {
					truba_api.deleteSubscription(sid).then(function() {
						if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
					});
				}
			}, 'Удалить');

			return E('div', { 'style': subCardStyle }, utils.notNull([
				E('div', { 'style': 'display:flex;justify-content:space-between;align-items:flex-start;gap:8px;' }, [
					E('strong', { 'style': 'font-size:13.5px;color:var(--obs-text);' }, sub.name || sid),
					obsTintPill(String(sub.node_count != null ? sub.node_count : 0) + ' узлов', 'violet')
				]),
				E('div', { 'class': 'obs-mono', 'style': 'font-size:11px;color:var(--obs-text3);word-break:break-all;' },
					utils.middleTruncate(sub.url || '—', 52)),
				E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:5px;' }, utils.notNull([
					obsTintPill('Формат: ' + (sub.format || 'auto'), 'info'),
					sub.filter_include ? obsTintPill('Inc: ' + sub.filter_include, 'ok') : null,
					sub.filter_exclude ? obsTintPill('Exc: ' + sub.filter_exclude, 'dim') : null,
					sub.detour ? obsTintPill('Detour → ' + sub.detour, 'violet') : null
				])),
				sub.last_updated ? E('div', { 'class': 'obs-mono', 'style': 'font-size:11px;color:var(--obs-text3);' }, 'Обновлено: ' + sub.last_updated) : null,
				trafficEl,
				E('div', { 'style': 'display:flex;justify-content:flex-end;gap:6px;margin-top:auto;padding-top:6px;border-top:1px dashed var(--obs-line2);' }, [
					refreshBtn,
					E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'click': function() {
							state.trubaEditingSub = sub;
							if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
						}
					}, 'Изменить'),
					delBtn
				])
			]));
		}));
	}

	var subsPanel = E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:14px;' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('div', { 'style': 'display:flex;align-items:center;gap:8px;' }, [
				E('span', { 'class': 'obs-label' }, 'Подписки (Subscriptions)'),
				E('span', { 'class': 'obs-pill dim' }, String(subscriptions.length))
			]),
			E('div', { 'class': 'right' }, [addSubBtn])
		]),
		subBody
	]);
	container.appendChild(subsPanel);

	return container;
}

return baseclass.extend({
	buildProxyNodesPanel: buildProxyNodesPanel
});
