'use strict';
'require baseclass';
'require ui';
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

function splitTokens(val) {
	if (!val) return [];
	return String(val).split(/[\n,;\s]+/).map(function(x) { return x.trim(); }).filter(Boolean);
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

function buildOutboundOptions(cfg) {
	var opts = [];
	var subs = (cfg && Array.isArray(cfg.subscriptions)) ? cfg.subscriptions : [];
	var outs = (cfg && Array.isArray(cfg.outbounds)) ? cfg.outbounds : [];
	subs.forEach(function(s) {
		var id = s.id || s['.name'] || s.name;
		if (!id) return;
		opts.push({ value: id, label: 'Подписка: ' + (s.name || id) });
	});
	outs.forEach(function(o) {
		var id = o.id || o['.name'] || o.tag || o.name;
		if (!id) return;
		var typ = String(o.type || 'node').toUpperCase();
		opts.push({ value: id, label: typ + ': ' + (o.name || id) });
	});
	opts.push({ value: 'direct', label: 'Напрямую (Direct)' });
	opts.push({ value: 'block', label: 'Блокировать (Reject / Block)' });
	return opts;
}

function resolveOutboundLabel(cfg, ref) {
	if (!ref) return '—';
	if (ref === 'direct') return 'Напрямую (Direct)';
	if (ref === 'block' || ref === 'reject') return 'Блокировать';
	var subs = (cfg && Array.isArray(cfg.subscriptions)) ? cfg.subscriptions : [];
	for (var i = 0; i < subs.length; i++) {
		var sid = subs[i].id || subs[i]['.name'];
		if (sid === ref) return 'Подписка: ' + (subs[i].name || sid);
	}
	var outs = (cfg && Array.isArray(cfg.outbounds)) ? cfg.outbounds : [];
	for (var j = 0; j < outs.length; j++) {
		var oid = outs[j].id || outs[j]['.name'] || outs[j].tag;
		if (oid === ref) return (outs[j].name || oid) + ' (' + (outs[j].type || 'node') + ')';
	}
	return String(ref);
}

function getCatalogItems(state) {
	var cat = state.trubaCatalog;
	if (!cat) return [];
	if (Array.isArray(cat.items)) return cat.items;
	if (Array.isArray(cat.rulesets)) return cat.rulesets;
	return [];
}

function buildSectionEditorEl(ctx, helpers, editItem, onClose) {
	var state = ctx.state || {};
	var cfg = state.trubaConfig || {};
	var item = editItem || {};
	var isNew = !(item.id || item['.name']);
	var secId = item.id || item['.name'] || '';

	var outOpts = buildOutboundOptions(cfg);
	var defaultOut = item.outbound_ref || (outOpts.length ? outOpts[0].value : 'direct');

	var draft = {
		id: secId,
		name: item.name || '',
		enabled: item.enabled !== '0' && item.enabled !== false && item.enabled !== 0,
		priority: item.priority != null ? String(item.priority) : '10',
		outbound_ref: defaultOut,
		rulesets: toArray(item.rulesets),
		custom_rulesets: toArray(item.custom_rulesets),
		domains: toArray(item.domains).join('\n'),
		subnets: toArray(item.subnets).join('\n'),
		ports: toArray(item.ports).join(', '),
		port_proto: item.port_proto || 'both',
		exclude_domains: toArray(item.exclude_domains).join('\n'),
		exclude_subnets: toArray(item.exclude_subnets).join('\n'),
		full_route_clients: toArray(item.full_route_clients).join(', '),
		exclude_clients: toArray(item.exclude_clients).join(', ')
	};

	var nameIn = E('input', {
		'type': 'text',
		'class': 'obs-inp',
		'style': 'width:100%;',
		'placeholder': 'Например: AI и Медиа, Игры, Стриминг...',
		'value': draft.name
	});
	nameIn.addEventListener('input', function() { draft.name = nameIn.value; });

	var prioIn = E('input', {
		'type': 'number',
		'class': 'obs-inp',
		'style': 'width:100px;',
		'min': '1',
		'max': '999',
		'value': draft.priority
	});
	prioIn.addEventListener('input', function() { draft.priority = prioIn.value; });

	var enabledChk = E('input', {
		'type': 'checkbox',
		'checked': draft.enabled ? 'checked' : null
	});
	enabledChk.addEventListener('change', function() { draft.enabled = !!enabledChk.checked; });

	var outSel = E('select', { 'class': 'obs-inp', 'style': 'width:100%;' }, outOpts.map(function(o) {
		return E('option', {
			'value': o.value,
			'selected': o.value === draft.outbound_ref ? 'selected' : null
		}, o.label);
	}));
	outSel.addEventListener('change', function() { draft.outbound_ref = outSel.value; });

	var portsIn = E('input', {
		'type': 'text',
		'class': 'obs-inp',
		'style': 'flex:1;min-width:160px;',
		'placeholder': 'Порты секции: 443, 50000-50100',
		'value': draft.ports
	});
	portsIn.addEventListener('input', function() { draft.ports = portsIn.value; });

	var portProtoSel = E('select', { 'class': 'obs-inp' }, [
		E('option', { 'value': 'both', 'selected': draft.port_proto === 'both' ? 'selected' : null }, 'TCP + UDP'),
		E('option', { 'value': 'tcp', 'selected': draft.port_proto === 'tcp' ? 'selected' : null }, 'Только TCP'),
		E('option', { 'value': 'udp', 'selected': draft.port_proto === 'udp' ? 'selected' : null }, 'Только UDP')
	]);
	portProtoSel.addEventListener('change', function() { draft.port_proto = portProtoSel.value; });

	var catItems = getCatalogItems(state);
	var catChipsHost = E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;' });
	function renderCatChips() {
		catChipsHost.innerHTML = '';
		if (!catItems.length) {
			catChipsHost.appendChild(E('span', { 'style': 'font-size:12px;color:var(--obs-text3);' }, 'Каталог пресетов загружается или пуст...'));
			return;
		}
		catItems.forEach(function(ci) {
			var cid = ci.id;
			var active = draft.rulesets.indexOf(cid) >= 0;
			var btn = E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'aria-pressed': active ? 'true' : 'false',
				'title': (ci.desc || ci.title || cid) + (ci.suggested_ports ? (' · Рекомендуемые порты: ' + ci.suggested_ports.join(', ')) : ''),
				'click': function() {
					var idx = draft.rulesets.indexOf(cid);
					if (idx >= 0) {
						draft.rulesets.splice(idx, 1);
					} else {
						draft.rulesets.push(cid);
						if (cid === 'discord' && (!draft.ports || draft.ports.indexOf('50000-50100') < 0)) {
							draft.ports = draft.ports ? (draft.ports + ', 50000-50100') : '50000-50100';
							portsIn.value = draft.ports;
						}
					}
					renderCatChips();
				}
			}, (active ? '✓ ' : '+ ') + (ci.title || cid));
			catChipsHost.appendChild(btn);
		});
	}
	renderCatChips();

	var customRulesets = (cfg && Array.isArray(cfg.custom_rulesets)) ? cfg.custom_rulesets : [];
	var customChipsHost = E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;' });
	function renderCustomChips() {
		customChipsHost.innerHTML = '';
		if (!customRulesets.length) {
			customChipsHost.appendChild(E('span', { 'style': 'font-size:12px;color:var(--obs-text3);' }, 'Нет пользовательских наборов (создаются во вкладке «Списки и Geo»)'));
			return;
		}
		customRulesets.forEach(function(cr) {
			var crId = cr.id || cr['.name'];
			if (!crId) return;
			var active = draft.custom_rulesets.indexOf(crId) >= 0;
			customChipsHost.appendChild(E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'aria-pressed': active ? 'true' : 'false',
				'click': function() {
					var idx = draft.custom_rulesets.indexOf(crId);
					if (idx >= 0) draft.custom_rulesets.splice(idx, 1);
					else draft.custom_rulesets.push(crId);
					renderCustomChips();
				}
			}, (active ? '✓ ' : '+ ') + (cr.name || crId) + ' (' + (cr.type || 'srs') + ')'));
		});
	}
	renderCustomChips();

	var domainsArea = E('textarea', {
		'class': 'obs-inp obs-mono',
		'rows': '3',
		'style': 'width:100%;font-size:11.5px;',
		'placeholder': 'chatgpt.com\nopenai.com\n*.claude.ai'
	}, draft.domains);
	domainsArea.addEventListener('input', function() { draft.domains = domainsArea.value; });

	var subnetsArea = E('textarea', {
		'class': 'obs-inp obs-mono',
		'rows': '3',
		'style': 'width:100%;font-size:11.5px;',
		'placeholder': '149.154.160.0/20\n91.108.4.0/22'
	}, draft.subnets);
	subnetsArea.addEventListener('input', function() { draft.subnets = subnetsArea.value; });

	var excDomainsArea = E('textarea', {
		'class': 'obs-inp obs-mono',
		'rows': '2',
		'style': 'width:100%;font-size:11.5px;',
		'placeholder': 'Домены-исключения (пойдут в Direct)...'
	}, draft.exclude_domains);
	excDomainsArea.addEventListener('input', function() { draft.exclude_domains = excDomainsArea.value; });

	var excSubnetsArea = E('textarea', {
		'class': 'obs-inp obs-mono',
		'rows': '2',
		'style': 'width:100%;font-size:11.5px;',
		'placeholder': 'Подсети-исключения (CIDR)...'
	}, draft.exclude_subnets);
	excSubnetsArea.addEventListener('input', function() { draft.exclude_subnets = excSubnetsArea.value; });

	var fullClientsIn = E('input', {
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'style': 'width:100%;',
		'placeholder': 'IP/MAC клиентов для полного маршрута через эту секцию (например 192.168.1.50)',
		'value': draft.full_route_clients
	});
	fullClientsIn.addEventListener('input', function() { draft.full_route_clients = fullClientsIn.value; });

	var excClientsIn = E('input', {
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'style': 'width:100%;',
		'placeholder': 'IP/MAC клиентов, исключённых из этой секции',
		'value': draft.exclude_clients
	});
	excClientsIn.addEventListener('input', function() { draft.exclude_clients = excClientsIn.value; });

	var saveBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn',
		'click': function() {
			var nm = String(draft.name || '').trim();
			if (!nm) {
				ui.addNotification(null, E('p', 'Укажите название секции маршрутизации'), 'warning');
				nameIn.focus();
				return;
			}
			saveBtn.disabled = true;
			var payload = {
				id: draft.id || undefined,
				name: nm,
				enabled: draft.enabled ? '1' : '0',
				priority: String(Number(draft.priority) || 10),
				outbound_ref: draft.outbound_ref || 'direct',
				rulesets: draft.rulesets.slice(),
				custom_rulesets: draft.custom_rulesets.slice(),
				domains: splitTokens(draft.domains),
				subnets: splitTokens(draft.subnets),
				ports: splitTokens(draft.ports),
				port_proto: draft.port_proto || 'both',
				exclude_domains: splitTokens(draft.exclude_domains),
				exclude_subnets: splitTokens(draft.exclude_subnets),
				full_route_clients: splitTokens(draft.full_route_clients),
				exclude_clients: splitTokens(draft.exclude_clients)
			};
			truba_api.saveSection(payload).then(function(res) {
				saveBtn.disabled = false;
				if (res && res.ok === false) {
					ui.addNotification(null, E('p', 'Ошибка сохранения секции: ' + (res.error || '')), 'danger');
					return;
				}
				ui.addNotification(null, E('p', 'Секция «' + nm + '» сохранена'), 'info');
				if (typeof onClose === 'function') onClose();
				if (helpers && typeof helpers.fetchTrubaConfig === 'function')
					helpers.fetchTrubaConfig(true);
			}).catch(function(err) {
				saveBtn.disabled = false;
				ui.addNotification(null, E('p', 'Ошибка RPC saveSection: ' + (err ? err.message : '')), 'danger');
			});
		}
	}, [icons.svg('check', { class: 'obs-inline-icon' }), isNew ? 'Создать секцию' : 'Сохранить секцию']);

	var cancelBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn ghost',
		'click': function() { if (typeof onClose === 'function') onClose(); }
	}, 'Отмена');

	var fieldLblStyle = 'font-size:11.5px;font-weight:600;color:var(--obs-text2);margin-bottom:4px;display:block;';

	return E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:14px;border:1px solid var(--obs-cyan);' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('span', { 'class': 'obs-label' }, isNew ? 'Новая секция маршрутизации' : ('Редактирование секции: ' + (item.name || secId))),
			E('div', { 'class': 'right' }, [
				E('label', { 'style': 'display:inline-flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;' }, [
					enabledChk,
					E('span', {}, 'Включена')
				])
			])
		]),
		E('div', { 'class': 'obs-panel-body', 'style': 'display:flex;flex-direction:column;gap:12px;' }, [
			E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;' }, [
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Название секции'),
					nameIn
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Целевой Outbound / Подписка'),
					outSel
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Приоритет (меньше = выше)'),
					prioIn
				])
			]),
			E('div', {}, [
				E('label', { 'style': fieldLblStyle }, 'Готовые списки правил (Forkozz Community Rule-Sets, .srs)'),
				catChipsHost
			]),
			E('div', {}, [
				E('label', { 'style': fieldLblStyle }, 'Свои списки и категории Geo (.dat / .srs / .txt)'),
				customChipsHost
			]),
			E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;' }, [
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Свои домены (по одному в строке или через запятую)'),
					domainsArea
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Свои IP / CIDR подсети назначения'),
					subnetsArea
				])
			]),
			E('div', {}, [
				E('label', { 'style': fieldLblStyle }, 'Локальные порты секции (опционально, например 50000-50100 для голосовых чатов)'),
				E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;' }, [
					portsIn,
					portProtoSel
				])
			]),
			E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;' }, [
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Исключить домены (Exclude → Direct)'),
					excDomainsArea
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Исключить подсети (Exclude CIDR → Direct)'),
					excSubnetsArea
				])
			]),
			E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;' }, [
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Устройства с полным маршрутом в секцию (IP/MAC)'),
					fullClientsIn
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Устройства-исключения для секции (IP/MAC)'),
					excClientsIn
				])
			]),
			E('div', { 'style': 'display:flex;justify-content:flex-end;gap:8px;padding-top:6px;border-top:1px solid var(--obs-line);' }, [
				cancelBtn,
				saveBtn
			])
		])
	]);
}

function buildPortRuleEditorEl(ctx, helpers, editRule, onClose) {
	var state = ctx.state || {};
	var cfg = state.trubaConfig || {};
	var rule = editRule || {};
	var isNew = !(rule.id || rule['.name']);
	var ruleId = rule.id || rule['.name'] || '';

	var outOpts = buildOutboundOptions(cfg);
	var sections = (cfg && Array.isArray(cfg.sections)) ? cfg.sections : [];
	sections.forEach(function(s) {
		var sid = s.id || s['.name'];
		if (sid) outOpts.push({ value: sid, label: 'Секция: ' + (s.name || sid) });
	});

	var draft = {
		id: ruleId,
		name: rule.name || '',
		enabled: rule.enabled !== '0' && rule.enabled !== false && rule.enabled !== 0,
		priority: rule.priority != null ? String(rule.priority) : '5',
		proto: rule.proto || 'udp',
		direction: rule.direction || 'dst',
		ports: toArray(rule.ports).join(', '),
		clients: toArray(rule.clients).join(', '),
		dst_cidrs: toArray(rule.dst_cidrs).join(', '),
		action: rule.action || 'route',
		outbound_ref: rule.outbound_ref || (outOpts.length ? outOpts[0].value : 'direct'),
		bypass_kernel: rule.bypass_kernel === '1' || rule.bypass_kernel === true || rule.bypass_kernel === 1
	};

	var nameIn = E('input', {
		'type': 'text',
		'class': 'obs-inp',
		'style': 'width:100%;',
		'placeholder': 'Например: Discord Voice UDP, SSH Direct, Торренты...',
		'value': draft.name
	});
	nameIn.addEventListener('input', function() { draft.name = nameIn.value; });

	var prioIn = E('input', {
		'type': 'number',
		'class': 'obs-inp',
		'style': 'width:90px;',
		'min': '1',
		'max': '999',
		'value': draft.priority
	});
	prioIn.addEventListener('input', function() { draft.priority = prioIn.value; });

	var enabledChk = E('input', {
		'type': 'checkbox',
		'checked': draft.enabled ? 'checked' : null
	});
	enabledChk.addEventListener('change', function() { draft.enabled = !!enabledChk.checked; });

	var protoSel = E('select', { 'class': 'obs-inp', 'style': 'width:100%;' }, [
		E('option', { 'value': 'tcp', 'selected': draft.proto === 'tcp' ? 'selected' : null }, 'TCP'),
		E('option', { 'value': 'udp', 'selected': draft.proto === 'udp' ? 'selected' : null }, 'UDP'),
		E('option', { 'value': 'both', 'selected': draft.proto === 'both' ? 'selected' : null }, 'TCP + UDP (both)')
	]);
	protoSel.addEventListener('change', function() { draft.proto = protoSel.value; });

	var dirSel = E('select', { 'class': 'obs-inp', 'style': 'width:100%;' }, [
		E('option', { 'value': 'dst', 'selected': draft.direction === 'dst' ? 'selected' : null }, 'Порт назначения (dst)'),
		E('option', { 'value': 'src', 'selected': draft.direction === 'src' ? 'selected' : null }, 'Порт источника (src)')
	]);
	dirSel.addEventListener('change', function() { draft.direction = dirSel.value; });

	var portsIn = E('input', {
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'style': 'width:100%;',
		'placeholder': '22, 443, 25565, 27015-27030, 50000-50100',
		'value': draft.ports
	});
	portsIn.addEventListener('input', function() { draft.ports = portsIn.value; });

	var clientsIn = E('input', {
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'style': 'width:100%;',
		'placeholder': 'Пусто = вся LAN, либо IP/MAC/CIDR (192.168.1.10, 192.168.1.0/24)',
		'value': draft.clients
	});
	clientsIn.addEventListener('input', function() { draft.clients = clientsIn.value; });

	var dstCidrsIn = E('input', {
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'style': 'width:100%;',
		'placeholder': 'Пусто = любой IP назначения, либо CIDR',
		'value': draft.dst_cidrs
	});
	dstCidrsIn.addEventListener('input', function() { draft.dst_cidrs = dstCidrsIn.value; });

	var outSel = E('select', { 'class': 'obs-inp', 'style': 'width:100%;' }, outOpts.map(function(o) {
		return E('option', {
			'value': o.value,
			'selected': o.value === draft.outbound_ref ? 'selected' : null
		}, o.label);
	}));
	outSel.addEventListener('change', function() { draft.outbound_ref = outSel.value; });

	var bypassChk = E('input', {
		'type': 'checkbox',
		'checked': draft.bypass_kernel ? 'checked' : null
	});
	bypassChk.addEventListener('change', function() { draft.bypass_kernel = !!bypassChk.checked; });

	var actionSel = E('select', { 'class': 'obs-inp', 'style': 'width:100%;' }, [
		E('option', { 'value': 'route', 'selected': draft.action === 'route' ? 'selected' : null }, 'В прокси / Outbound (route)'),
		E('option', { 'value': 'direct', 'selected': draft.action === 'direct' ? 'selected' : null }, 'Напрямую мимо прокси (direct)'),
		E('option', { 'value': 'reject', 'selected': draft.action === 'reject' ? 'selected' : null }, 'Блокировать порт (reject)')
	]);
	actionSel.addEventListener('change', function() {
		draft.action = actionSel.value;
		outSel.disabled = (draft.action !== 'route');
	});
	outSel.disabled = (draft.action !== 'route');

	var saveBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn',
		'click': function() {
			var nm = String(draft.name || '').trim();
			var pts = splitTokens(draft.ports);
			if (!nm) {
				ui.addNotification(null, E('p', 'Укажите название правила порта'), 'warning');
				nameIn.focus();
				return;
			}
			if (!pts.length) {
				ui.addNotification(null, E('p', 'Укажите хотя бы один порт или диапазон портов (например 443 или 50000-50100)'), 'warning');
				portsIn.focus();
				return;
			}
			saveBtn.disabled = true;
			var payload = {
				id: draft.id || undefined,
				name: nm,
				enabled: draft.enabled ? '1' : '0',
				priority: String(Number(draft.priority) || 5),
				proto: draft.proto || 'udp',
				direction: draft.direction || 'dst',
				ports: pts,
				clients: splitTokens(draft.clients),
				dst_cidrs: splitTokens(draft.dst_cidrs),
				action: draft.action || 'route',
				outbound_ref: draft.action === 'route' ? (draft.outbound_ref || 'direct') : draft.action,
				bypass_kernel: draft.bypass_kernel ? '1' : '0'
			};
			truba_api.savePortRule(payload).then(function(res) {
				saveBtn.disabled = false;
				if (res && res.ok === false) {
					ui.addNotification(null, E('p', 'Ошибка сохранения правила портов: ' + (res.error || '')), 'danger');
					return;
				}
				ui.addNotification(null, E('p', 'Правило портов «' + nm + '» сохранено'), 'info');
				if (typeof onClose === 'function') onClose();
				if (helpers && typeof helpers.fetchTrubaConfig === 'function')
					helpers.fetchTrubaConfig(true);
			}).catch(function(err) {
				saveBtn.disabled = false;
				ui.addNotification(null, E('p', 'Ошибка RPC savePortRule: ' + (err ? err.message : '')), 'danger');
			});
		}
	}, [icons.svg('check', { class: 'obs-inline-icon' }), isNew ? 'Добавить правило портов' : 'Сохранить правило']);

	var cancelBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn ghost',
		'click': function() { if (typeof onClose === 'function') onClose(); }
	}, 'Отмена');

	var fieldLblStyle = 'font-size:11.5px;font-weight:600;color:var(--obs-text2);margin-bottom:4px;display:block;';

	return E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:14px;border:1px solid var(--obs-magenta);' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('span', { 'class': 'obs-label' }, isNew ? 'Новое правило портов (Port-Based Routing)' : ('Редактирование правила: ' + (rule.name || ruleId))),
			E('div', { 'class': 'right' }, [
				E('label', { 'style': 'display:inline-flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;' }, [
					enabledChk,
					E('span', {}, 'Включено')
				])
			])
		]),
		E('div', { 'class': 'obs-panel-body', 'style': 'display:flex;flex-direction:column;gap:12px;' }, [
			E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;' }, [
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Название правила'),
					nameIn
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Протокол'),
					protoSel
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Направление портов'),
					dirSel
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Приоритет'),
					prioIn
				])
			]),
			E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;' }, [
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Порты и диапазоны (через запятую)'),
					portsIn
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Действие'),
					actionSel
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Целевой Outbound / Подписка'),
					outSel
				])
			]),
			E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;' }, [
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Фильтр клиентов источника (IP / MAC / CIDR)'),
					clientsIn
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Фильтр подсетей назначения (CIDR)'),
					dstCidrsIn
				])
			]),
			E('label', {
				'style': 'display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border-radius:6px;background:var(--obs-bg2);border:1px solid var(--obs-line2);cursor:pointer;font-size:12px;',
				'title': 'При включении и действии Direct трафик этих портов пропускается напрямую в таблице nftables (ct mark 0x2) до попадания в TUN/TPROXY, полностью разгружая процессор роутера и userspace sing-box.'
			}, [
				bypassChk,
				E('div', {}, [
					E('strong', { 'style': 'color:var(--obs-text);' }, 'Kernel Fast-Path Bypass в nftables (bypass_kernel)'),
					E('div', { 'style': 'font-size:11px;color:var(--obs-text3);margin-top:2px;' },
						'Пропускать трафик напрямую через ядро Linux в таблице inet truba_proxy до попадания в TUN/TPROXY (идеально для торрентов, Steam загрузок, iperf и бэкапов при действии Direct).')
				])
			]),
			E('div', { 'style': 'display:flex;justify-content:flex-end;gap:8px;padding-top:6px;border-top:1px solid var(--obs-line);' }, [
				cancelBtn,
				saveBtn
			])
		])
	]);
}

function buildProxySectionsPanel(ctx, helpers) {
	var h = helpers || {};
	var state = ctx.state || {};

	if (!state.trubaConfig && !state.trubaConfigLoading && typeof h.fetchTrubaConfig === 'function')
		h.fetchTrubaConfig(false);
	if (!state.trubaCatalog && !state.trubaCatalogLoading && typeof h.fetchTrubaCatalog === 'function')
		h.fetchTrubaCatalog(false);

	var cfg = state.trubaConfig || {};
	var sections = Array.isArray(cfg.sections) ? cfg.sections.slice() : [];
	var portRules = Array.isArray(cfg.port_rules) ? cfg.port_rules.slice() : [];

	sections.sort(function(a, b) {
		return (Number(a.priority) || 10) - (Number(b.priority) || 10);
	});
	portRules.sort(function(a, b) {
		return (Number(a.priority) || 5) - (Number(b.priority) || 5);
	});

	var container = E('div', { 'id': 'sm-proxy-sections-panel' });

	// Priority explainer banner
	container.appendChild(E('div', {
		'class': 'obs-panel',
		'style': 'margin-bottom:14px;padding:10px 14px;background:var(--obs-bg2);display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;font-size:11.5px;'
	}, [
		E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' }, [
			E('strong', { 'style': 'color:var(--obs-text);' }, 'Порядок приоритетов маршрутизации:'),
			obsTintPill('1. Safety Guards (LAN/роутер)', 'dim'),
			E('span', {}, '→'),
			obsTintPill('2. Политики устройств', 'info'),
			E('span', {}, '→'),
			obsTintPill('3. Правила портов', 'violet'),
			E('span', {}, '→'),
			obsTintPill('4. Секции маршрутизации', 'ok'),
			E('span', {}, '→'),
			obsTintPill('5. РФ Direct / Fallback', 'dim')
		]),
		E('button', {
			'type': 'button',
			'class': 'obs-chip',
			'click': function() {
				if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
			}
		}, [icons.svg('refresh', { class: 'obs-inline-icon' }), 'Обновить'])
	]));

	// Section editor host
	var secEditorHost = E('div', { 'id': 'sm-truba-section-editor-host' });
	if (state.trubaEditingSection) {
		secEditorHost.appendChild(buildSectionEditorEl(ctx, h, state.trubaEditingSection === '__new__' ? {} : state.trubaEditingSection, function() {
			state.trubaEditingSection = null;
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
		}));
	}
	container.appendChild(secEditorHost);

	// 1) Routing Sections Cards
	var addSecBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn',
		'click': function() {
			state.trubaEditingSection = '__new__';
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
		}
	}, [icons.svg('plus', { class: 'obs-inline-icon' }), 'Добавить секцию']);

	var secGridStyle = 'display:grid;grid-template-columns:repeat(auto-fill,minmax(310px,1fr));gap:12px;padding:14px;';
	var secCardStyle = 'border:1px solid var(--obs-line2);border-radius:var(--obs-r);background:var(--obs-bg2);padding:12px 14px;display:flex;flex-direction:column;gap:8px;';

	var secBody;
	if (state.trubaConfigLoading && !state.trubaConfig) {
		secBody = E('div', { 'class': 'obs-panel-body', 'style': 'color:var(--obs-text3);font-size:12px;' }, 'Загрузка секций маршрутизации...');
	} else if (!sections.length) {
		secBody = E('div', { 'class': 'obs-panel-body', 'style': 'color:var(--obs-text3);font-size:12px;' },
			'Секции маршрутизации пока не созданы. Нажмите «Добавить секцию», чтобы направить выбранные сервисы (YouTube, Discord, OpenAI и др.), домены или порты в нужный узел или подписку.');
	} else {
		secBody = E('div', { 'style': secGridStyle }, sections.map(function(sec) {
			var sid = sec.id || sec['.name'] || '';
			var isEn = sec.enabled !== '0' && sec.enabled !== false && sec.enabled !== 0;
			var rsets = toArray(sec.rulesets);
			var crsets = toArray(sec.custom_rulesets);
			var doms = toArray(sec.domains);
			var subs = toArray(sec.subnets);
			var pts = toArray(sec.ports);
			var fClients = toArray(sec.full_route_clients);

			var toggleBtn = E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'aria-pressed': isEn ? 'true' : 'false',
				'click': function() {
					var copy = Object.assign({}, sec, { id: sid, enabled: isEn ? '0' : '1' });
					truba_api.saveSection(copy).then(function() {
						if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
					});
				}
			}, isEn ? 'Вкл' : 'Выкл');

			var editBtn = E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'click': function() {
					state.trubaEditingSection = sec;
					if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
				}
			}, 'Изменить');

			var delBtn = ctx.renderConfirmBtn ? ctx.renderConfirmBtn({
				key: 'del_sec_' + sid,
				label: 'Удалить',
				promptText: 'Удалить?',
				btnClass: 'obs-chip danger',
				onConfirm: function() {
					truba_api.deleteSection(sid).then(function(res) {
						if (res && res.ok === false) {
							ui.addNotification(null, E('p', 'Ошибка удаления: ' + (res.error || '')), 'danger');
							return;
						}
						ui.addNotification(null, E('p', 'Секция удалена'), 'info');
						if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
					});
				}
			}) : E('button', {
				'type': 'button',
				'class': 'obs-chip danger',
				'click': function() {
					truba_api.deleteSection(sid).then(function() {
						if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
					});
				}
			}, 'Удалить');

			return E('div', { 'style': secCardStyle + (isEn ? '' : 'opacity:0.65;') }, utils.notNull([
				E('div', { 'style': 'display:flex;justify-content:space-between;align-items:flex-start;gap:8px;' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' }, [
						E('strong', { 'style': 'font-size:13.5px;color:var(--obs-text);' }, sec.name || sid),
						obsTintPill('Prio ' + (sec.priority != null ? sec.priority : 10), 'dim')
					]),
					obsTintPill(isEn ? 'Активна' : 'Отключена', isEn ? 'ok' : 'dim')
				]),
				E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;' }, [
					E('span', { 'style': 'color:var(--obs-text3);' }, 'Маршрут →'),
					obsTintPill(resolveOutboundLabel(cfg, sec.outbound_ref), 'violet')
				]),
				(rsets.length || crsets.length) ? E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:4px;' },
					rsets.map(function(r) { return obsTintPill(r, 'info'); }).concat(
						crsets.map(function(cr) { return obsTintPill(cr, 'violet'); })
					)
				) : null,
				E('div', { 'class': 'obs-mono', 'style': 'font-size:11px;color:var(--obs-text2);display:flex;flex-wrap:wrap;gap:8px;' }, utils.notNull([
					doms.length ? E('span', {}, 'Доменов: ' + doms.length) : null,
					subs.length ? E('span', {}, 'Подсетей: ' + subs.length) : null,
					pts.length ? E('span', {}, 'Порты (' + (sec.port_proto || 'both').toUpperCase() + '): ' + pts.join(', ')) : null,
					fClients.length ? E('span', {}, 'Клиентов: ' + fClients.length) : null
				])),
				E('div', { 'style': 'display:flex;justify-content:flex-end;gap:6px;margin-top:auto;padding-top:6px;border-top:1px dashed var(--obs-line2);' }, [
					toggleBtn,
					editBtn,
					delBtn
				])
			]));
		}));
	}

	var sectionsPanel = E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:14px;' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('div', { 'style': 'display:flex;align-items:center;gap:8px;' }, [
				E('span', { 'class': 'obs-label' }, 'Секции маршрутизации (Routing Sections)'),
				E('span', { 'class': 'obs-pill dim' }, String(sections.length))
			]),
			E('div', { 'class': 'right' }, [addSecBtn])
		]),
		secBody
	]);
	container.appendChild(sectionsPanel);

	// Port rule editor host
	var prEditorHost = E('div', { 'id': 'sm-truba-portrule-editor-host' });
	if (state.trubaEditingPortRule) {
		prEditorHost.appendChild(buildPortRuleEditorEl(ctx, h, state.trubaEditingPortRule === '__new__' ? {} : state.trubaEditingPortRule, function() {
			state.trubaEditingPortRule = null;
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
		}));
	}
	container.appendChild(prEditorHost);

	// 2) Dedicated Port Rules Table
	var addPrBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn',
		'click': function() {
			state.trubaEditingPortRule = '__new__';
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
		}
	}, [icons.svg('plus', { class: 'obs-inline-icon' }), 'Добавить правило портов']);

	var prRows = [];
	if (!portRules.length) {
		prRows.push(E('tr', {}, E('td', { 'colspan': '8', 'style': 'padding:18px;text-align:center;color:var(--obs-text3);' },
			'Нет выделенных правил портов. Добавьте правило для точечной маршрутизации TCP/UDP портов и диапазонов (например UDP 50000-50100 для Discord Voice или Direct bypass_kernel для торрентов).')));
	} else {
		portRules.forEach(function(pr) {
			var pid = pr.id || pr['.name'] || '';
			var isEn = pr.enabled !== '0' && pr.enabled !== false && pr.enabled !== 0;
			var pts = toArray(pr.ports).join(', ');
			var cls = toArray(pr.clients).join(', ') || 'Вся LAN';
			var cdrs = toArray(pr.dst_cidrs).join(', ');
			var act = pr.action || 'route';
			var isBypass = pr.bypass_kernel === '1' || pr.bypass_kernel === true || pr.bypass_kernel === 1;

			var actPill;
			if (act === 'direct') actPill = obsTintPill('Direct', 'ok');
			else if (act === 'reject') actPill = obsTintPill('Reject', 'crit');
			else actPill = obsTintPill('→ ' + resolveOutboundLabel(cfg, pr.outbound_ref), 'violet');

			var delBtn = ctx.renderConfirmBtn ? ctx.renderConfirmBtn({
				key: 'del_pr_' + pid,
				label: 'Удалить',
				promptText: 'Удалить?',
				btnClass: 'obs-chip danger',
				onConfirm: function() {
					truba_api.deletePortRule(pid).then(function() {
						ui.addNotification(null, E('p', 'Правило портов удалено'), 'info');
						if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
					});
				}
			}) : E('button', {
				'type': 'button',
				'class': 'obs-chip danger',
				'click': function() {
					truba_api.deletePortRule(pid).then(function() {
						if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
					});
				}
			}, 'Удалить');

			prRows.push(E('tr', { 'style': isEn ? '' : 'opacity:0.6;' }, [
				E('td', { 'class': 'obs-mono' }, String(pr.priority != null ? pr.priority : 5)),
				E('td', {}, [
					E('strong', { 'style': 'color:var(--obs-text);' }, pr.name || pid),
					!isEn ? E('span', { 'class': 'obs-pill dim', 'style': 'margin-left:6px;' }, 'Выкл') : null
				]),
				E('td', {}, [
					obsTintPill(String(pr.proto || 'udp').toUpperCase(), pr.proto === 'udp' ? 'violet' : 'info'),
					' ',
					obsTintPill(pr.direction === 'src' ? 'SRC' : 'DST', 'dim')
				]),
				E('td', { 'class': 'obs-mono', 'style': 'font-weight:600;' }, pts || '—'),
				E('td', { 'class': 'obs-mono', 'style': 'font-size:11px;' }, cls + (cdrs ? (' → ' + cdrs) : '')),
				E('td', {}, actPill),
				E('td', {}, isBypass ? obsTintPill('nft fast-path (0x2)', 'ok', 'Прямой пропуск в ядре Linux через nftables до TUN/TPROXY') : E('span', { 'style': 'color:var(--obs-text3);font-size:11px;' }, 'Через ядро прокси')),
				E('td', { 'style': 'white-space:nowrap;' }, [
					E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'style': 'margin-right:4px;',
						'click': function() {
							state.trubaEditingPortRule = pr;
							if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
						}
					}, 'Изменить'),
					delBtn
				])
			]));
		});
	}

	var portRulesPanel = E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:14px;' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('div', { 'style': 'display:flex;align-items:center;gap:8px;' }, [
				E('span', { 'class': 'obs-label' }, 'Правила портов (Port-Based Routing & Kernel Bypass)'),
				E('span', { 'class': 'obs-pill dim' }, String(portRules.length))
			]),
			E('div', { 'class': 'right' }, [addPrBtn])
		]),
		E('div', { 'style': 'overflow-x:auto;' }, [
			E('table', { 'class': 'obs-tbl' }, [
				E('thead', {}, E('tr', {}, [
					E('th', {}, 'Prio'),
					E('th', {}, 'Название'),
					E('th', {}, 'Протокол / Напр.'),
					E('th', {}, 'Порты / Диапазоны'),
					E('th', {}, 'Клиенты / Назначение'),
					E('th', {}, 'Действие / Маршрут'),
					E('th', { 'title': 'Прямой пропуск трафика через nftables на уровне ядра Linux до попадания в TUN/TPROXY' }, 'Kernel Bypass'),
					E('th', {}, 'Управление')
				])),
				E('tbody', {}, prRows)
			])
		])
	]);

	container.appendChild(portRulesPanel);
	return container;
}

return baseclass.extend({
	buildProxySectionsPanel: buildProxySectionsPanel
});
