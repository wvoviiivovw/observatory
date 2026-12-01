'use strict';
'require baseclass';
'require ui';
'require observatory.api as api';
'require observatory.truba_api as truba_api';
'require observatory.utils as utils';
'require observatory.icons as icons';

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

function configFlagEnabled(value) {
	return !(value === false || value === 0 || value === '0' || value === 'false' || value === 'off');
}

var DNS_PRESETS = {
	remote_dns: [
		{ label: 'Cloudflare DoH · 1.1.1.1', value: 'https://1.1.1.1/dns-query' },
		{ label: 'Quad9 DoH · 9.9.9.9', value: 'https://9.9.9.9/dns-query' },
		{ label: 'Google DoH', value: 'https://dns.google/dns-query' },
		{ label: 'Cloudflare DoT · tls://1.1.1.1', value: 'tls://1.1.1.1' },
		{ label: 'Cloudflare UDP · 1.1.1.1', value: 'udp://1.1.1.1' }
	],
	local_dns: [
		{ label: 'Роутер · udp://192.168.1.1', value: 'udp://192.168.1.1' },
		{ label: 'Loopback · udp://127.0.0.1', value: 'udp://127.0.0.1' },
		{ label: 'Cloudflare UDP · 1.1.1.1', value: 'udp://1.1.1.1' },
		{ label: 'Google UDP · 8.8.8.8', value: 'udp://8.8.8.8' },
		{ label: 'Quad9 UDP · 9.9.9.9', value: 'udp://9.9.9.9' }
	],
	bootstrap_dns: [
		{ label: 'Cloudflare · 1.1.1.1', value: '1.1.1.1' },
		{ label: 'Cloudflare · 1.0.0.1', value: '1.0.0.1' },
		{ label: 'Quad9 · 9.9.9.9', value: '9.9.9.9' },
		{ label: 'Quad9 · 149.112.112.112', value: '149.112.112.112' },
		{ label: 'Google · 8.8.8.8', value: '8.8.8.8' },
		{ label: 'Google · 8.8.4.4', value: '8.8.4.4' }
	]
};

function buildDnsInputWithPreset(draft, key, input) {
	var presets = DNS_PRESETS[key] || [];
	var select = E('select', {
		'class': 'obs-inp',
		'style': 'flex:0 1 230px;min-width:170px;',
		'aria-label': 'Готовый пресет для ' + key,
		'title': 'Выбор пресета меняет только существующее поле ' + key + '; для ручного значения используется Custom'
	}, [E('option', { 'value': '' }, 'Custom / вручную')].concat(presets.map(function(p) {
		return E('option', { 'value': p.value, 'selected': input.value === p.value ? 'selected' : null }, p.label);
	})));
	input.addEventListener('input', function() { select.value = ''; });
	select.addEventListener('change', function() {
		if (!select.value) return;
		draft[key] = select.value;
		input.value = select.value;
	});
	return E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;' }, [
		select,
		E('div', { 'style': 'flex:1 1 280px;min-width:220px;' }, input)
	]);
}

function buildPolicyChoices(sections) {
	var opts = [
		{ value: 'default', label: 'По секциям (Общие правила)' }
	];
	(sections || []).forEach(function(s) {
		var sid = s.id || s['.name'];
		if (!sid) return;
		opts.push({
			value: 'section:' + sid,
			label: 'Весь трафик → ' + (s.name || sid)
		});
	});
	opts.push({ value: 'direct', label: 'Напрямую в WAN (Direct)' });
	opts.push({ value: 'block', label: 'Блокировать прокси (Block)' });
	return opts;
}

function encodePolicyValue(pol) {
	if (!pol || !pol.mode || pol.mode === 'default')
		return 'default';
	if (pol.mode === 'section' && pol.section_id)
		return 'section:' + pol.section_id;
	if (pol.mode === 'direct')
		return 'direct';
	if (pol.mode === 'block')
		return 'block';
	return 'default';
}

function decodePolicyValue(val) {
	var s = String(val || 'default');
	if (s.indexOf('section:') === 0) {
		return { mode: 'section', section_id: s.slice(8) };
	}
	if (s === 'direct' || s === 'block')
		return { mode: s, section_id: '' };
	return { mode: 'default', section_id: '' };
}

function buildProxyDevicesPanel(ctx, helpers) {
	var h = helpers || {};
	var state = ctx.state || {};

	if (!state.trubaConfig && !state.trubaConfigLoading && typeof h.fetchTrubaConfig === 'function')
		h.fetchTrubaConfig(false);

	var cfg = state.trubaConfig || {};
	var sections = Array.isArray(cfg.sections) ? cfg.sections : [];
	var policies = Array.isArray(cfg.client_policies) ? cfg.client_policies : [];
	var snapClients = (state.snapshot && Array.isArray(state.snapshot.clients)) ? state.snapshot.clients : [];

	var policyByTarget = {};
	policies.forEach(function(p) {
		if (!p || !p.target) return;
		policyByTarget[String(p.target).toLowerCase()] = p;
	});

	var policyOpts = buildPolicyChoices(sections);

	function applyClientPolicy(targetStr, commentStr, encodedVal, existingPol) {
		var dec = decodePolicyValue(encodedVal);
		var existingId = existingPol && (existingPol.id || existingPol['.name']);
		if (dec.mode === 'default') {
			if (!existingId) return;
			truba_api.deleteClientPolicy(existingId).then(function() {
				ui.addNotification(null, E('p', 'Политика для ' + targetStr + ' сброшена («По секциям»)'), 'info');
				if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
			});
			return;
		}
		truba_api.saveClientPolicy({
			id: existingId || undefined,
			target: targetStr,
			mode: dec.mode,
			section_id: dec.section_id || '',
			comment: commentStr || ''
		}).then(function(res) {
			if (res && res.ok === false) {
				ui.addNotification(null, E('p', 'Ошибка сохранения политики устройства: ' + (res.error || '')), 'danger');
				return;
			}
			ui.addNotification(null, E('p', 'Политика маршрутизации для ' + (commentStr || targetStr) + ' обновлена'), 'info');
			if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
		}).catch(function(err) {
			ui.addNotification(null, E('p', 'Ошибка RPC saveClientPolicy: ' + (err ? err.message : '')), 'danger');
		});
	}

	var searchIn = E('input', {
		'type': 'search',
		'class': 'obs-inp',
		'style': 'width:260px;max-width:100%;',
		'placeholder': 'Поиск устройства по имени, IP, MAC...',
		'value': state.trubaDevicesSearch || ''
	});
	searchIn.addEventListener('input', function() {
		state.trubaDevicesSearch = searchIn.value;
		if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
	});

	var q = String(state.trubaDevicesSearch || '').trim().toLowerCase();
	var filteredClients = snapClients.filter(function(cl) {
		if (!cl || !cl.ip) return false;
		if (!q) return true;
		var hay = [cl.hostname, cl.ip, cl.mac, cl.iface].join(' ').toLowerCase();
		return hay.indexOf(q) >= 0;
	});

	var clientRows = [];
	if (!filteredClients.length) {
		clientRows.push(E('tr', {}, E('td', { 'colspan': '5', 'style': 'padding:18px;text-align:center;color:var(--obs-text3);' },
			snapClients.length ? 'Устройства по запросу не найдены' : 'Список активных LAN/Wi-Fi клиентов пуст — вы можете добавить политику по IP/MAC/CIDR вручную ниже.')));
	} else {
		filteredClients.forEach(function(cl) {
			var ip = String(cl.ip || '');
			var mac = String(cl.mac || '').toUpperCase();
			var name = cl.hostname || ip;
			var matchedPol = policyByTarget[ip.toLowerCase()] || (mac ? policyByTarget[mac.toLowerCase()] : null) || null;
			var curVal = encodePolicyValue(matchedPol);

			var modeBadge;
			if (!matchedPol || matchedPol.mode === 'default') modeBadge = obsTintPill('По секциям', 'dim');
			else if (matchedPol.mode === 'direct') modeBadge = obsTintPill('Напрямую (Direct)', 'ok');
			else if (matchedPol.mode === 'block') modeBadge = obsTintPill('Блокирован', 'crit');
			else modeBadge = obsTintPill('Весь трафик → ' + (matchedPol.section_id || 'Секция'), 'violet');

			var polSel = E('select', {
				'class': 'obs-inp',
				'style': 'font-size:12px;min-width:210px;'
			}, policyOpts.map(function(o) {
				return E('option', {
					'value': o.value,
					'selected': o.value === curVal ? 'selected' : null
				}, o.label);
			}));
			polSel.addEventListener('change', function() {
				applyClientPolicy(ip, name, polSel.value, matchedPol);
			});

			clientRows.push(E('tr', {}, [
				E('td', {}, [
					E('strong', { 'style': 'color:var(--obs-text);' }, name),
					cl.iface ? E('span', { 'class': 'obs-pill dim', 'style': 'margin-left:6px;' }, cl.iface) : null
				]),
				E('td', { 'class': 'obs-mono' }, ip),
				E('td', { 'class': 'obs-mono', 'style': 'font-size:11px;color:var(--obs-text3);' }, mac || '—'),
				E('td', {}, modeBadge),
				E('td', {}, polSel)
			]));
		});
	}

	// Manual IP / MAC / CIDR policy creator
	var manTargetIn = E('input', {
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'style': 'flex:1 1 180px;',
		'placeholder': 'IP, MAC или CIDR (напр. 192.168.1.50, AA:BB:CC:DD:EE:FF, 192.168.10.0/24)',
		'value': state.trubaManPolTarget || ''
	});
	manTargetIn.addEventListener('input', function() { state.trubaManPolTarget = manTargetIn.value; });

	var manCommentIn = E('input', {
		'type': 'text',
		'class': 'obs-inp',
		'style': 'flex:1 1 150px;',
		'placeholder': 'Комментарий (напр. Apple TV)',
		'value': state.trubaManPolComment || ''
	});
	manCommentIn.addEventListener('input', function() { state.trubaManPolComment = manCommentIn.value; });

	var manPolSel = E('select', { 'class': 'obs-inp' }, policyOpts.filter(function(o) { return o.value !== 'default'; }).map(function(o) {
		return E('option', {
			'value': o.value,
			'selected': state.trubaManPolVal === o.value ? 'selected' : null
		}, o.label);
	}));
	manPolSel.addEventListener('change', function() { state.trubaManPolVal = manPolSel.value; });

	var addManPolBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn',
		'click': function() {
			var tgt = String(state.trubaManPolTarget || '').trim();
			if (!tgt) {
				ui.addNotification(null, E('p', 'Укажите IP, MAC или подсеть CIDR клиента'), 'warning');
				manTargetIn.focus();
				return;
			}
			var val = manPolSel.value || 'direct';
			applyClientPolicy(tgt, String(state.trubaManPolComment || '').trim(), val, policyByTarget[tgt.toLowerCase()]);
			state.trubaManPolTarget = '';
			state.trubaManPolComment = '';
		}
	}, [icons.svg('plus', { class: 'obs-inline-icon' }), 'Сохранить политику']);

	var savedPolRows = policies.map(function(p) {
		var pid = p.id || p['.name'] || '';
		return E('tr', {}, [
			E('td', { 'class': 'obs-mono', 'style': 'font-weight:600;' }, p.target || '—'),
			E('td', {}, p.comment || '—'),
			E('td', {}, p.mode === 'direct'
				? obsTintPill('Напрямую (Direct)', 'ok')
				: (p.mode === 'block'
					? obsTintPill('Блокировать', 'crit')
					: obsTintPill('Весь трафик → ' + (p.section_id || 'Секция'), 'violet'))),
			E('td', {}, E('button', {
				'type': 'button',
				'class': 'obs-chip danger',
				'click': function() {
					truba_api.deleteClientPolicy(pid).then(function() {
						ui.addNotification(null, E('p', 'Политика клиента удалена'), 'info');
						if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
					});
				}
			}, 'Удалить'))
		]);
	});

	var container = E('div', { 'id': 'sm-proxy-devices-panel' });

	container.appendChild(E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:14px;' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('div', { 'style': 'display:flex;align-items:center;gap:8px;' }, [
				E('span', { 'class': 'obs-label' }, 'Политики маршрутизации для устройств сети (LAN / Wi-Fi / VPN)'),
				E('span', { 'class': 'obs-pill dim' }, String(filteredClients.length))
			]),
			E('div', { 'class': 'right' }, [searchIn])
		]),
		E('div', { 'style': 'overflow-x:auto;max-height:480px;overflow-y:auto;' }, [
			E('table', { 'class': 'obs-tbl' }, [
				E('thead', {}, E('tr', {}, [
					E('th', {}, 'Устройство'),
					E('th', {}, 'IP-адрес'),
					E('th', {}, 'MAC'),
					E('th', {}, 'Текущий режим'),
					E('th', {}, 'Быстрый выбор политики')
				])),
				E('tbody', {}, clientRows)
			])
		])
	]));

	container.appendChild(E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:14px;' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('div', { 'style': 'display:flex;align-items:center;gap:8px;' }, [
				E('span', { 'class': 'obs-label' }, 'Ручные правила клиентов (IP / MAC / CIDR)'),
				E('span', { 'class': 'obs-pill dim' }, String(policies.length))
			])
		]),
		E('div', { 'class': 'obs-panel-body', 'style': 'display:flex;flex-direction:column;gap:10px;' }, utils.notNull([
			E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;' }, [
				manTargetIn,
				manCommentIn,
				manPolSel,
				addManPolBtn
			]),
			savedPolRows.length ? E('div', { 'style': 'overflow-x:auto;' }, [
				E('table', { 'class': 'obs-tbl' }, [
					E('thead', {}, E('tr', {}, [
						E('th', {}, 'IP / MAC / CIDR'),
						E('th', {}, 'Комментарий'),
						E('th', {}, 'Режим'),
						E('th', {}, 'Действие')
					])),
					E('tbody', {}, savedPolRows)
				])
			]) : null
		]))
	]));

	return container;
}

function buildSetupWizardEl(ctx, helpers) {
	var h = helpers || {};
	var state = ctx.state || {};

	var uriIn = E('input', {
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'style': 'width:100%;',
		'placeholder': 'Шаг 1: Вставьте ссылку vless://, hysteria2://, trojan://, ss:// или URL подписки https://...',
		'value': state.trubaWizInput || ''
	});
	uriIn.addEventListener('input', function() { state.trubaWizInput = uriIn.value; });

	var defaultPresets = ['youtube', 'discord', 'openai', 'anthropic_claude', 'ru_blocked'];
	if (!Array.isArray(state.trubaWizPresets))
		state.trubaWizPresets = defaultPresets.slice();

	var presetChoices = [
		{ id: 'youtube', label: 'YouTube' },
		{ id: 'discord', label: 'Discord (+ Voice UDP)' },
		{ id: 'openai', label: 'OpenAI / ChatGPT' },
		{ id: 'anthropic_claude', label: 'Claude AI' },
		{ id: 'gemini_ai', label: 'Google Gemini' },
		{ id: 'ru_blocked', label: 'Заблокированные в РФ (itdoginfo)' },
		{ id: 'telegram', label: 'Telegram' },
		{ id: 'instagram', label: 'Instagram / Meta' }
	];

	var chipsHost = E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;' });
	function renderWizChips() {
		chipsHost.innerHTML = '';
		presetChoices.forEach(function(p) {
			var act = state.trubaWizPresets.indexOf(p.id) >= 0;
			chipsHost.appendChild(E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'aria-pressed': act ? 'true' : 'false',
				'click': function() {
					var idx = state.trubaWizPresets.indexOf(p.id);
					if (idx >= 0) state.trubaWizPresets.splice(idx, 1);
					else state.trubaWizPresets.push(p.id);
					renderWizChips();
				}
			}, (act ? '✓ ' : '+ ') + p.label));
		});
	}
	renderWizChips();

	var runWizBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn',
		'disabled': state.trubaWizRunning ? 'disabled' : null,
		'click': function() {
			var raw = String(state.trubaWizInput || '').trim();
			if (!raw) {
				ui.addNotification(null, E('p', 'Вставьте ссылку на узел или URL подписки в Шаге 1'), 'warning');
				uriIn.focus();
				return;
			}
			state.trubaWizRunning = true;
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();

			var isHttpSub = /^https?:\/\//i.test(raw);
			var step1Promise = isHttpSub
				? truba_api.saveSubscription({
					name: 'Main Subscription',
					enabled: '1',
					url: raw,
					format: 'auto',
					update_interval_h: '12',
					filter_exclude: 'Traffic|Expire'
				})
				: truba_api.parseUri(raw).then(function(parsed) {
					if (!parsed || !parsed.ok)
						throw new Error((parsed && parsed.error) || 'Не удалось разобрать URI узла');
					var ob = parsed.outbound || {};
					return truba_api.saveOutbound({
						name: parsed.name || ob.tag || 'Main-Node',
						enabled: '1',
						type: parsed.type || ob.type || 'vless',
						raw_uri: raw,
						server: String(ob.server || ''),
						port: String(ob.server_port || ob.port || '')
					});
				});

			step1Promise.then(function(savedTarget) {
				if (!savedTarget || typeof savedTarget !== 'object' || savedTarget.ok === false)
					throw new Error((savedTarget && (savedTarget.error || savedTarget.message)) || 'RPC сохранения узла/подписки вернул пустой или некорректный ответ');
				var refId = (savedTarget && savedTarget.id) || (isHttpSub ? 'sub_main' : 'node_main');
				var hasDiscord = state.trubaWizPresets.indexOf('discord') >= 0;
				return truba_api.saveSection({
					name: 'Основной обход',
					enabled: '1',
					priority: '10',
					outbound_ref: refId,
					rulesets: state.trubaWizPresets.slice(),
					ports: hasDiscord ? ['50000-50100'] : [],
					port_proto: 'udp'
				});
			}).then(function() {
				return truba_api.saveGlobal({
					mode: 'managed',
					enabled: '1'
				});
			}).then(function() {
				state.trubaWizRunning = false;
				state.trubaWizCollapsed = true;
				ui.addNotification(null, E('p', 'Мастер быстрой настройки завершён! Проверьте параметры и нажмите «Применить и проверить».'), 'info');
				if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
				if (typeof h.fetchTrubaStatus === 'function') h.fetchTrubaStatus(true);
			}).catch(function(err) {
				state.trubaWizRunning = false;
				ui.addNotification(null, E('p', 'Ошибка мастера настройки: ' + (err ? err.message : '')), 'danger');
				if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			});
		}
	}, state.trubaWizRunning
		? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Настройка...']
		: [icons.svg('zap', { class: 'obs-inline-icon' }), 'Создать секцию и переключить в Managed']);

	return E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:14px;border:1px solid var(--obs-cyan);' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('div', { 'style': 'display:flex;align-items:center;gap:8px;' }, [
				E('span', { 'class': 'obs-label' }, 'Мастер первичной настройки truba-proxy (Quick Setup Wizard)'),
				obsTintPill('Быстрый старт за 30 секунд', 'info')
			]),
			E('div', { 'class': 'right' }, [
				E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'click': function() {
						state.trubaWizCollapsed = !state.trubaWizCollapsed;
						if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
					}
				}, state.trubaWizCollapsed ? 'Развернуть мастер' : 'Свернуть')
			])
		]),
		state.trubaWizCollapsed ? null : E('div', { 'class': 'obs-panel-body', 'style': 'display:flex;flex-direction:column;gap:10px;' }, [
			E('div', { 'style': 'font-size:12px;color:var(--obs-text2);' },
				'Вставьте ссылку вашего прокси-узла (VLESS/REALITY/XHTTP/Hysteria2) или подписки, отметьте сервисы для обхода, и мастер автоматически создаст узел, секцию маршрутизации и подготовит Managed-режим.'),
			uriIn,
			E('div', {}, [
				E('div', { 'style': 'font-size:11.5px;font-weight:600;color:var(--obs-text2);margin-bottom:6px;' }, 'Шаг 2: Выберите сервисы для проксирования (РФ трафик пойдёт напрямую):'),
				chipsHost
			]),
			E('div', { 'style': 'display:flex;justify-content:flex-end;' }, [runWizBtn])
		])
	]);
}

function buildObservatoryProxyPanel(ctx, helpers) {
	var h = helpers || {};
	var state = ctx.state || {};
	var snap = state.snapshot || {};
	var cfg = snap.config || state.config || {};
	var router = snap.router || state.routerStatus || {};
	var proxyStatus = (state.proxyData && state.proxyData.status) || {};
	var configuredMonitoring = cfg.monitoring_enabled !== undefined ? cfg.monitoring_enabled : cfg.clash_monitor_enabled;
	if (configuredMonitoring === undefined && proxyStatus.monitoring_enabled !== undefined)
		configuredMonitoring = proxyStatus.monitoring_enabled;

	if (!state.observatoryProxyDraft || !state.observatoryProxyDraftDirty) {
		state.observatoryProxyDraft = {
			url: cfg.clash_api_url !== undefined ? String(cfg.clash_api_url || '') : String(router.clash_api_url || ''),
			secret: '',
			secretSet: !!(cfg.clash_secret_set !== undefined ? cfg.clash_secret_set : router.clash_secret_set),
			clearSecret: false,
			monitoring: configFlagEnabled(configuredMonitoring)
		};
	}
	var draft = state.observatoryProxyDraft;
	var fieldLblStyle = 'font-size:11.5px;font-weight:600;color:var(--obs-text2);margin-bottom:4px;display:block;';
	var statusHost = E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;' });

	function renderMonitorStatus() {
		statusHost.innerHTML = '';
		if (!draft.monitoring) {
			statusHost.appendChild(obsTintPill('Мониторинг Clash API отключён', 'dim'));
			return;
		}
		if (proxyStatus.reachable && proxyStatus.auth_ok !== false) {
			statusHost.appendChild(obsTintPill('Clash API доступен', 'ok'));
		} else if (proxyStatus.reachable && proxyStatus.auth_ok === false) {
			statusHost.appendChild(obsTintPill('Clash API: требуется Secret', 'warn'));
		} else if (proxyStatus.detected || proxyStatus.api_url || draft.url) {
			statusHost.appendChild(obsTintPill('Телеметрия / Clash API недоступны', 'warn', 'Это не означает отказ Managed-ядра'));
		} else {
			statusHost.appendChild(obsTintPill('Clash API не обнаружен', 'dim'));
		}
		if (proxyStatus.api_url || draft.url)
			statusHost.appendChild(obsTintPill(proxyStatus.api_url || draft.url, 'info'));
	}

	var urlIn = E('input', {
		'type': 'text',
		'id': 'sm-proxy-observatory-clash-url',
		'class': 'obs-inp obs-mono',
		'style': 'width:100%;',
		'placeholder': 'Пусто = автоматическое обнаружение (например http://127.0.0.1:9090)',
		'value': draft.url
	});
	urlIn.addEventListener('input', function() {
		draft.url = urlIn.value;
		state.observatoryProxyDraftDirty = true;
	});

	var secretIn = E('input', {
		'type': 'password',
		'id': 'sm-proxy-observatory-clash-secret',
		'class': 'obs-inp obs-mono',
		'style': 'flex:1 1 240px;min-width:180px;',
		'placeholder': draft.secretSet ? '•••••••• (сохранён; пусто = без изменений)' : 'Пусто = без изменений',
		'value': draft.secret,
		'autocomplete': 'off'
	});
	secretIn.addEventListener('input', function() {
		draft.secret = secretIn.value;
		draft.clearSecret = false;
		state.observatoryProxyDraftDirty = true;
	});

	var showSecretBtn = E('button', {
		'type': 'button',
		'class': 'obs-chip',
		'click': function() {
			var show = secretIn.type === 'password';
			secretIn.type = show ? 'text' : 'password';
			showSecretBtn.textContent = show ? 'Скрыть' : 'Показать';
		}
	}, 'Показать');

	var clearSecretBtn = E('button', {
		'type': 'button',
		'class': 'obs-chip danger',
		'disabled': state.observatoryProxySaving ? 'disabled' : null,
		'title': 'Явно удалить сохранённый Secret после нажатия «Сохранить и применить»',
		'click': function() {
			if (state.observatoryProxySaving) return;
			draft.secret = '';
			draft.clearSecret = true;
			state.observatoryProxyDraftDirty = true;
			secretIn.value = '';
			secretIn.placeholder = 'Secret будет очищен после сохранения';
		}
	}, 'Очистить Secret');

	var monitorChk = E('input', {
		'type': 'checkbox',
		'id': 'sm-proxy-clash-monitor-enabled',
		'checked': draft.monitoring ? 'checked' : null
	});
	monitorChk.addEventListener('change', function() {
		draft.monitoring = !!monitorChk.checked;
		state.observatoryProxyDraftDirty = true;
		renderMonitorStatus();
	});

	var saveBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn',
		'disabled': state.observatoryProxySaving ? 'disabled' : null,
		'click': function() {
			if (state.observatoryProxySaving) return;
			state.observatoryProxySaving = true;
			saveBtn.disabled = true;
			clearSecretBtn.disabled = true;
			saveBtn.replaceChildren.apply(saveBtn, [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Сохранение...']);
			var urlVal = String(draft.url || '').trim();
			var secretVal = String(draft.secret || '');
			var extraOpts = { clash_monitor_enabled: !!draft.monitoring };
			if (draft.clearSecret) extraOpts.clear_clash_secret = true;
			api.callSetConfig(undefined, undefined, undefined, undefined, undefined, urlVal, secretVal ? secretVal : undefined, extraOpts).then(function(res) {
				if (!res || typeof res !== 'object' || Array.isArray(res) || res.ok !== true)
					throw new Error((res && (res.error || res.message)) || 'Пустой или некорректный ответ setConfig');
				var nextSecretSet = draft.clearSecret ? false : (secretVal ? true : !!draft.secretSet);
				var responseCfg = (res.config && typeof res.config === 'object') ? res.config : {};
				var responseMonitoring = responseCfg.monitoring_enabled !== undefined
					? responseCfg.monitoring_enabled
					: (responseCfg.clash_monitor_enabled !== undefined ? responseCfg.clash_monitor_enabled : draft.monitoring);
				var cfgPatch = {
					clash_api_url: responseCfg.clash_api_url !== undefined ? responseCfg.clash_api_url : urlVal,
					clash_secret_set: responseCfg.clash_secret_set !== undefined ? !!responseCfg.clash_secret_set : nextSecretSet,
					clash_monitor_enabled: responseCfg.clash_monitor_enabled !== undefined ? responseCfg.clash_monitor_enabled : !!draft.monitoring,
					monitoring_enabled: configFlagEnabled(responseMonitoring)
				};
				state.config = Object.assign(state.config || {}, cfgPatch);
				if (state.snapshot)
					state.snapshot.config = Object.assign(state.snapshot.config || {}, cfgPatch);
				draft.url = String(cfgPatch.clash_api_url || '');
				draft.secret = '';
				draft.secretSet = cfgPatch.clash_secret_set;
				draft.clearSecret = false;
				draft.monitoring = configFlagEnabled(responseMonitoring);
				state.observatoryProxyDraftDirty = false;
				urlIn.value = draft.url;
				secretIn.value = '';
				secretIn.placeholder = draft.secretSet ? '•••••••• (сохранён; пусто = без изменений)' : 'Пусто = без изменений';
				monitorChk.checked = draft.monitoring;
				if (res.status) {
					state.routerStatus = res.status;
					if (state.snapshot) state.snapshot.router = res.status;
				}
				ui.addNotification(null, E('p', res.message || 'Настройки Clash API и мониторинга сохранены'), 'info');
				if (typeof h.fetchProxyData === 'function')
					return Promise.resolve(h.fetchProxyData(true)).catch(function(err) {
						ui.addNotification(null, E('p', 'Настройки сохранены, но статус Proxy не обновлён: ' + (err ? err.message : '')), 'warning');
					});
			}).catch(function(err) {
				ui.addNotification(null, E('p', 'Ошибка сохранения Clash API: ' + (err ? err.message : '')), 'danger');
			}).then(function() {
				state.observatoryProxySaving = false;
				saveBtn.disabled = false;
				clearSecretBtn.disabled = false;
				saveBtn.replaceChildren.apply(saveBtn, [icons.svg('check', { class: 'obs-inline-icon' }), 'Сохранить и применить']);
				renderMonitorStatus();
			});
		}
	}, state.observatoryProxySaving
		? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Сохранение...']
		: [icons.svg('check', { class: 'obs-inline-icon' }), 'Сохранить и применить']);

	renderMonitorStatus();
	return E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:14px;' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
				E('span', { 'class': 'obs-label' }, 'Clash API и мониторинг Observatory'),
				statusHost
			])
		]),
		E('div', { 'class': 'obs-panel-body', 'style': 'display:flex;flex-direction:column;gap:12px;' }, [
			E('div', {}, [
				E('label', { 'style': fieldLblStyle, 'for': 'sm-proxy-observatory-clash-url' }, 'Clash / Mihomo API URL'),
				urlIn,
				E('div', { 'style': 'font-size:11px;color:var(--obs-text3);margin-top:4px;' }, 'Пустое поле включает auto-discovery. Это настройка Observatory, а не listen-адрес Managed-ядра.')
			]),
			E('div', {}, [
				E('label', { 'style': fieldLblStyle, 'for': 'sm-proxy-observatory-clash-secret' }, 'Clash API Secret'),
				E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;' }, [secretIn, showSecretBtn, clearSecretBtn])
			]),
			E('label', { 'style': 'display:flex;align-items:flex-start;gap:8px;font-size:12px;cursor:pointer;' }, [
				monitorChk,
				E('span', {}, [
					E('strong', { 'style': 'display:block;color:var(--obs-text);' }, 'Мониторинг Clash API'),
					E('span', { 'style': 'display:block;color:var(--obs-text3);margin-top:3px;' }, 'Отключение останавливает live/proxy-опросы и действия телеметрии. Не связано с truba watchdog_enabled и не останавливает Managed-ядро.')
				])
			]),
			E('div', { 'style': 'display:flex;justify-content:flex-end;' }, [saveBtn])
		])
	]);
}

function buildProxyCoreSettingsPanel(ctx, helpers) {
	var h = helpers || {};
	var state = ctx.state || {};
	var hasTruba = state.trubaAvailable === true;
	var container = E('div', { 'id': 'sm-proxy-core-settings-panel' });
	container.appendChild(buildObservatoryProxyPanel(ctx, h));
	if (!hasTruba) return container;

	if (!state.trubaConfig && !state.trubaConfigLoading && typeof h.fetchTrubaConfig === 'function')
		h.fetchTrubaConfig(false);
	if (!state.trubaStatus && !state.trubaStatusLoading && typeof h.fetchTrubaStatus === 'function')
		h.fetchTrubaStatus(false);

	var cfg = state.trubaConfig || {};
	var g = cfg.global || {};
	var st = state.trubaStatus || truba_api.getLastStatus() || {};
	var outs = Array.isArray(cfg.outbounds) ? cfg.outbounds : [];
	var subs = Array.isArray(cfg.subscriptions) ? cfg.subscriptions : [];
	var secs = Array.isArray(cfg.sections) ? cfg.sections : [];

	if (!state.trubaGlobalDraft || state.trubaGlobalDraftSyncSeq !== state.trubaConfigSeq) {
		state.trubaGlobalDraftSyncSeq = state.trubaConfigSeq;
		state.trubaGlobalDraft = {
			mode: g.mode || 'external',
			enabled: g.enabled !== '0' && g.enabled !== false && g.enabled !== 0 ? '1' : '0',
			engine: g.engine || 'auto',
			low_ram_mode: g.low_ram_mode || 'auto',
			gomemlimit: g.gomemlimit || '32MiB',
			intercept_mode: g.intercept_mode || 'tun',
			tun_iface: g.tun_iface || 'singtun0',
			tun_stack: g.tun_stack || 'mixed',
			tproxy_port: g.tproxy_port || '10805',
			clash_api_listen: g.clash_api_listen || '127.0.0.1:9090',
			clash_api_secret: g.clash_api_secret || '',
			dns_mode: g.dns_mode || 'fakeip',
			fakeip_range: g.fakeip_range || '198.18.0.0/15',
			dns_hijack: g.dns_hijack !== '0' ? '1' : '0',
			block_doh: g.block_doh !== '0' ? '1' : '0',
			block_quic_on_proxy: g.block_quic_on_proxy === '1' ? '1' : '0',
			ipv6_mode: g.ipv6_mode || 'prefer_v4',
			remote_dns: g.remote_dns || 'https://1.1.1.1/dns-query',
			local_dns: g.local_dns || 'udp://192.168.1.1',
			bootstrap_dns: g.bootstrap_dns || '1.1.1.1',
			exclude_ru_default: g.exclude_ru_default !== '0' ? '1' : '0',
			geo_storage: g.geo_storage || 'tmp',
			auto_update_cron: g.auto_update_cron || '0 4 * * *',
			watchdog_enabled: g.watchdog_enabled !== '0' ? '1' : '0',
			log_level: g.log_level || 'warn'
		};
	}

	var draft = state.trubaGlobalDraft;

	// Show Primary Setup Wizard if external & no outbounds/subs/sections yet
	if ((g.mode || 'external') === 'external' && outs.length === 0 && subs.length === 0 && secs.length === 0) {
		container.appendChild(buildSetupWizardEl(ctx, h));
	}

	// Conflicts warning box
	var conflicts = Array.isArray(st.conflicts) ? st.conflicts.filter(function(c) { return c && c.active; }) : [];
	if (conflicts.length > 0) {
		container.appendChild(E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:14px;overflow:hidden;' }, [
			E('div', { 'class': 'obs-alert warn' }, [
				E('span', { 'class': 'sev' }, 'WARN'),
				E('div', { 'style': 'flex:1;display:flex;flex-direction:column;gap:6px;' }, [
					E('div', { 'style': 'font-weight:600;color:var(--obs-text);' },
						'Обнаружены активные сторонние прокси-сервисы (' + conflicts.map(function(c) { return c.service; }).join(', ') + ')'),
					E('div', { 'style': 'font-size:12px;color:var(--obs-text2);' },
						'Перед включением Managed-режима truba-proxy рекомендуется остановить конкурирующий сервис, чтобы избежать конфликта портов TPROXY/TUN и таблиц nftables. Настройки стороннего сервиса не удаляются.'),
					E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;margin-top:2px;' }, conflicts.map(function(c) {
						return E('button', {
							'type': 'button',
							'class': 'obs-btn',
							'click': function(ev) {
								var btn = ev.currentTarget;
								if (btn) btn.disabled = true;
								truba_api.stopConflictingService(c.service).then(function(res) {
									if (btn) btn.disabled = false;
									if (res && res.ok === false) {
										ui.addNotification(null, E('p', 'Не удалось остановить ' + c.service + ': ' + (res.error || '')), 'warning');
									} else {
										ui.addNotification(null, E('p', 'Сервис ' + c.service + ' остановлен'), 'info');
									}
									if (typeof h.fetchTrubaStatus === 'function') h.fetchTrubaStatus(true);
								});
							}
						}, 'Остановить сервис ' + c.service);
					}))
				])
			])
		]));
	}

	var fieldLblStyle = 'font-size:11.5px;font-weight:600;color:var(--obs-text2);margin-bottom:4px;display:block;';

	// Mode & Interception Panel
	var modeBtns = [
		{ id: 'external', label: 'External (Только мониторинг внешнего Clash API)' },
		{ id: 'managed', label: 'Managed (Полное управление truba-proxy)' }
	].map(function(m) {
		var act = draft.mode === m.id;
		return E('button', {
			'type': 'button',
			'class': 'obs-chip',
			'aria-pressed': act ? 'true' : 'false',
			'click': function() {
				draft.mode = m.id;
				if (m.id === 'managed') draft.enabled = '1';
				if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			}
		}, m.label);
	});

	var enabledChk = E('input', {
		'type': 'checkbox',
		'checked': draft.enabled === '1' ? 'checked' : null
	});
	enabledChk.addEventListener('change', function() {
		draft.enabled = enabledChk.checked ? '1' : '0';
	});

	var interceptSel = E('select', { 'class': 'obs-inp', 'style': 'width:100%;' }, [
		E('option', { 'value': 'tun', 'selected': draft.intercept_mode === 'tun' ? 'selected' : null }, 'TUN (виртуальный интерфейс singtun0 — универсальный TCP/UDP)'),
		E('option', { 'value': 'tproxy', 'selected': draft.intercept_mode === 'tproxy' ? 'selected' : null }, 'TPROXY (прозрачный перехват nftables fwmark 0x1/0xff — минимум ОЗУ)')
	]);
	interceptSel.addEventListener('change', function() { draft.intercept_mode = interceptSel.value; });

	var tunStackSel = E('select', { 'class': 'obs-inp', 'style': 'width:100%;' }, [
		E('option', { 'value': 'mixed', 'selected': draft.tun_stack === 'mixed' ? 'selected' : null }, 'mixed (system TCP + gVisor UDP)'),
		E('option', { 'value': 'system', 'selected': draft.tun_stack === 'system' ? 'selected' : null }, 'system (ядро Linux — высокая скорость и меньше RAM)'),
		E('option', { 'value': 'gvisor', 'selected': draft.tun_stack === 'gvisor' ? 'selected' : null }, 'gvisor (userspace стек)')
	]);
	tunStackSel.addEventListener('change', function() { draft.tun_stack = tunStackSel.value; });

	var tproxyPortIn = E('input', {
		'type': 'number',
		'class': 'obs-inp obs-mono',
		'style': 'width:100%;',
		'min': '1024',
		'max': '65535',
		'value': draft.tproxy_port
	});
	tproxyPortIn.addEventListener('input', function() { draft.tproxy_port = tproxyPortIn.value; });

	var engineSel = E('select', { 'class': 'obs-inp', 'style': 'width:100%;' }, [
		E('option', { 'value': 'auto', 'selected': draft.engine === 'auto' ? 'selected' : null }, 'Автовыбор (sing-box-extended / podkop-engine → sing-box)'),
		E('option', { 'value': 'sing-box-extended', 'selected': draft.engine === 'sing-box-extended' ? 'selected' : null }, 'sing-box-extended (XHTTP, REALITY, AmneziaWG)'),
		E('option', { 'value': 'podkop-engine', 'selected': draft.engine === 'podkop-engine' ? 'selected' : null }, 'podkop-engine'),
		E('option', { 'value': 'sing-box', 'selected': draft.engine === 'sing-box' ? 'selected' : null }, 'Стоковый sing-box (OpenWrt packages)')
	]);
	engineSel.addEventListener('change', function() { draft.engine = engineSel.value; });

	var lowRamSel = E('select', { 'class': 'obs-inp', 'style': 'width:100%;' }, [
		E('option', { 'value': 'auto', 'selected': draft.low_ram_mode === 'auto' ? 'selected' : null }, 'Авто (включается при ОЗУ ≤ 128 МБ)'),
		E('option', { 'value': '1', 'selected': draft.low_ram_mode === '1' ? 'selected' : null }, 'Принудительно Вкл (TPROXY + GOGC=20 + GOMEMLIMIT)'),
		E('option', { 'value': '0', 'selected': draft.low_ram_mode === '0' ? 'selected' : null }, 'Выкл (полный профиль)')
	]);
	lowRamSel.addEventListener('change', function() { draft.low_ram_mode = lowRamSel.value; });

	var gomemIn = E('input', {
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'style': 'width:100%;',
		'placeholder': '32MiB (или 24MiB)',
		'value': draft.gomemlimit
	});
	gomemIn.addEventListener('input', function() { draft.gomemlimit = gomemIn.value; });

	var memMb = st.mem_total_kb ? Math.round(Number(st.mem_total_kb) / 1024) : null;
	var hasEngineInfo = !!(st.engine && typeof st.engine === 'object');
	var engInfo = hasEngineInfo ? st.engine : {};
	var engVersion = engInfo.version ? String(engInfo.version).trim() : '';
	var engText = !hasEngineInfo
		? 'Статус ядра загружается'
		: (engInfo.found
			? ((engInfo.engine_variant || 'sing-box') + (engVersion ? (' ' + (/^v/i.test(engVersion) ? engVersion : 'v' + engVersion)) : '') + (engInfo.version_family ? (' [' + engInfo.version_family + ']') : ''))
			: 'Бинарник sing-box не найден');
	var engCapabilities = [];
	if (engInfo.features && typeof engInfo.features === 'object') {
		Object.keys(engInfo.features).forEach(function(k) {
			if (engInfo.features[k]) engCapabilities.push(k);
		});
	}
	(Array.isArray(engInfo.tags) ? engInfo.tags : []).forEach(function(tag) {
		var t = String(tag || '').trim();
		if (t && engCapabilities.indexOf(t) < 0) engCapabilities.push(t);
	});

	var corePanel = E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:14px;' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, utils.notNull([
				E('span', { 'class': 'obs-label' }, 'Ядро, перехват трафика (TUN / TPROXY) и Low-RAM профиль'),
				obsTintPill('Выбор: ' + (draft.engine || 'auto'), 'dim', 'Настроенное предпочтение; ниже показан фактически найденный бинарник'),
				obsTintPill(engText, engInfo.found ? 'violet' : (hasEngineInfo ? 'warn' : 'dim')),
				engInfo.path ? obsTintPill(engInfo.path, 'info', 'Точный путь обнаруженного бинарника') : null,
				engCapabilities.length ? obsTintPill(engCapabilities.slice(0, 10).join(' · '), 'ok', 'Capabilities / build tags') : null,
				memMb ? obsTintPill('RAM: ' + memMb + ' МБ' + (st.low_ram_effective ? ' · Low-RAM активен' : ''), st.low_ram_effective ? 'warn' : 'ok') : null,
				obsTintPill('fwmark mask: ' + (st.mark_mask || '0x000000ff') + ' (QoS-safe)', 'info', 'Не пересекается с маской 0x0fff0000 шейпера observatory_qos.uc')
			])),
			E('div', { 'class': 'right' }, [
				E('label', { 'style': 'display:inline-flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;' }, [
					enabledChk,
					E('span', {}, 'Сервис активен')
				])
			])
		]),
		E('div', { 'class': 'obs-panel-body', 'style': 'display:flex;flex-direction:column;gap:12px;' }, [
			E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;' }, [
				E('span', { 'style': 'font-size:12px;font-weight:600;color:var(--obs-text2);' }, 'Режим оркестратора:'),
				E('div', { 'style': 'display:inline-flex;flex-wrap:wrap;gap:6px;' }, modeBtns)
			]),
			E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;' }, [
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Режим перехвата трафика'),
					interceptSel
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Стек TUN (для режима TUN)'),
					tunStackSel
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Локальный порт TPROXY'),
					tproxyPortIn
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Движок прокси-ядра'),
					engineSel
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Профиль экономии памяти (64–128 МБ RAM)'),
					lowRamSel
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Лимит Go Runtime (GOMEMLIMIT)'),
					gomemIn
				])
			])
		])
	]);
	container.appendChild(corePanel);

	// Split-DNS & Automation Panel
	var dnsModeSel = E('select', { 'class': 'obs-inp', 'style': 'width:100%;' }, [
		E('option', { 'value': 'fakeip', 'selected': draft.dns_mode === 'fakeip' ? 'selected' : null }, 'FakeIP (198.18.0.0/15 — мгновенная маршрутизация без DNS-утечек)'),
		E('option', { 'value': 'realip', 'selected': draft.dns_mode === 'realip' ? 'selected' : null }, 'Real-IP + Sniffing (реальные IP с перехватом TLS SNI)')
	]);
	dnsModeSel.addEventListener('change', function() { draft.dns_mode = dnsModeSel.value; });

	var fakeipRangeIn = E('input', {
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'style': 'width:100%;',
		'value': draft.fakeip_range
	});
	fakeipRangeIn.addEventListener('input', function() { draft.fakeip_range = fakeipRangeIn.value; });

	var ipv6Sel = E('select', { 'class': 'obs-inp', 'style': 'width:100%;' }, [
		E('option', { 'value': 'prefer_v4', 'selected': draft.ipv6_mode === 'prefer_v4' ? 'selected' : null }, 'Предпочитать IPv4 (prefer_v4)'),
		E('option', { 'value': 'disable', 'selected': draft.ipv6_mode === 'disable' ? 'selected' : null }, 'Отключить IPv6 в прокси (ipv4_only)'),
		E('option', { 'value': 'dual', 'selected': draft.ipv6_mode === 'dual' ? 'selected' : null }, 'Dual-Stack (IPv4 + IPv6)')
	]);
	ipv6Sel.addEventListener('change', function() { draft.ipv6_mode = ipv6Sel.value; });

	var remoteDnsIn = E('input', {
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'style': 'width:100%;',
		'placeholder': 'https://1.1.1.1/dns-query',
		'value': draft.remote_dns
	});
	remoteDnsIn.addEventListener('input', function() { draft.remote_dns = remoteDnsIn.value; });

	var localDnsIn = E('input', {
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'style': 'width:100%;',
		'placeholder': 'udp://192.168.1.1',
		'value': draft.local_dns
	});
	localDnsIn.addEventListener('input', function() { draft.local_dns = localDnsIn.value; });

	var bootDnsIn = E('input', {
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'style': 'width:100%;',
		'placeholder': '1.1.1.1',
		'value': draft.bootstrap_dns
	});
	bootDnsIn.addEventListener('input', function() { draft.bootstrap_dns = bootDnsIn.value; });

	var cronIn = E('input', {
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'style': 'width:100%;',
		'placeholder': '0 4 * * *',
		'value': draft.auto_update_cron
	});
	cronIn.addEventListener('input', function() { draft.auto_update_cron = cronIn.value; });

	function makeFlagToggle(key, label) {
		var chk = E('input', {
			'type': 'checkbox',
			'checked': draft[key] === '1' ? 'checked' : null
		});
		chk.addEventListener('change', function() {
			draft[key] = chk.checked ? '1' : '0';
		});
		return E('label', {
			'style': 'display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border-radius:6px;background:var(--obs-bg2);border:1px solid var(--obs-line2);font-size:12px;cursor:pointer;'
		}, [chk, E('span', {}, label)]);
	}

	var dnsPanel = E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:14px;' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('span', { 'class': 'obs-label' }, 'Split-DNS, Защита от утечек и Автоматизация')
		]),
		E('div', { 'class': 'obs-panel-body', 'style': 'display:flex;flex-direction:column;gap:12px;' }, [
			E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;' }, [
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Режим DNS (Split-DNS)'),
					dnsModeSel
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Диапазон FakeIP'),
					fakeipRangeIn
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Политика IPv6'),
					ipv6Sel
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Удалённый DNS через прокси (DoH/DoT/UDP)'),
					buildDnsInputWithPreset(draft, 'remote_dns', remoteDnsIn)
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Локальный / РФ DNS (Direct)'),
					buildDnsInputWithPreset(draft, 'local_dns', localDnsIn)
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Bootstrap DNS (только IP, для резолва узлов)'),
					buildDnsInputWithPreset(draft, 'bootstrap_dns', bootDnsIn)
				]),
				E('div', {}, [
					E('label', { 'style': fieldLblStyle }, 'Расписание автообновления списков (Cron)'),
					cronIn
				])
			]),
			E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:8px;' }, [
				makeFlagToggle('dns_hijack', 'Перехват LAN DNS :53 (DNS Hijack)'),
				makeFlagToggle('block_doh', 'Блокировать внешний DoH клиентов (анти-обход Split-DNS)'),
				makeFlagToggle('block_quic_on_proxy', 'Принудительно отключать QUIC/HTTP3 на проксируемых доменах'),
				makeFlagToggle('exclude_ru_default', 'Авто-исключение .ru / .рф / РФ IP в Direct'),
				makeFlagToggle('watchdog_enabled', 'Watchdog авто-перезапуска ядра в observatory_d')
			])
		])
	]);
	container.appendChild(dnsPanel);

	// Action Bar + Preview + Backup + Panic Restore
	var saveGlobalBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn ghost',
		'click': function() {
			saveGlobalBtn.disabled = true;
			truba_api.saveGlobal(draft).then(function(res) {
				saveGlobalBtn.disabled = false;
				if (res && res.ok === false) {
					ui.addNotification(null, E('p', 'Ошибка сохранения настроек: ' + (res.error || '')), 'danger');
					return;
				}
				ui.addNotification(null, E('p', 'Настройки Ядра и DNS сохранены в UCI'), 'info');
				if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
				if (typeof h.fetchTrubaStatus === 'function') h.fetchTrubaStatus(true);
			}).catch(function(err) {
				saveGlobalBtn.disabled = false;
				ui.addNotification(null, E('p', 'Ошибка saveGlobal: ' + (err ? err.message : '')), 'danger');
			});
		}
	}, [icons.svg('check', { class: 'obs-inline-icon' }), 'Сохранить настройки']);

	var applyBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn',
		'disabled': state.trubaApplying ? 'disabled' : null,
		'click': function() {
			state.trubaApplying = true;
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			truba_api.saveGlobal(draft).then(function() {
				return truba_api.applyConfig();
			}).then(function(res) {
				state.trubaApplying = false;
				if (!res || res.ok === false) {
					var errMsg = (res && (res.error || res.message)) || 'Проверка не пройдена (выполнен автоматический откат к last_good)';
					ui.addNotification(null, E('p', 'Ошибка применения конфига: ' + errMsg), 'danger');
				} else {
					ui.addNotification(null, E('p', 'Конфигурация успешно скомпилирована, проверена и применена!'), 'info');
				}
				if (typeof h.fetchTrubaStatus === 'function') h.fetchTrubaStatus(true);
				if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
				if (typeof h.fetchProxyData === 'function') h.fetchProxyData(true);
			}).catch(function(err) {
				state.trubaApplying = false;
				ui.addNotification(null, E('p', 'Ошибка applyConfig: ' + (err ? err.message : '')), 'danger');
				if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			});
		}
	}, state.trubaApplying
		? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Компиляция и проверка (15с защита)...']
		: [icons.svg('play', { class: 'obs-inline-icon' }), 'Применить и проверить (Zero-Brick Apply)']);

	var previewBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn ghost',
		'click': function() {
			state.trubaPreviewLoading = true;
			state.trubaPreviewOpen = true;
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			truba_api.previewConfig().then(function(res) {
				state.trubaPreviewLoading = false;
				state.trubaPreviewData = res || { ok: false, error: 'Пустой ответ previewConfig' };
				if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			}).catch(function(err) {
				state.trubaPreviewLoading = false;
				state.trubaPreviewData = { ok: false, error: err ? err.message : 'Ошибка предпросмотра' };
				if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			});
		}
	}, 'Предпросмотр JSON / nftables');

	var exportBtn = E('button', {
		'type': 'button',
		'class': 'obs-chip',
		'click': function() {
			truba_api.exportBackup().then(function(res) {
				var dataStr = JSON.stringify(res || cfg, null, 2);
				var blob = new Blob([dataStr], { type: 'application/json' });
				var url = URL.createObjectURL(blob);
				var a = document.createElement('a');
				a.href = url;
				a.download = 'truba_proxy_backup_' + new Date().toISOString().slice(0, 10) + '.json';
				document.body.appendChild(a);
				a.click();
				document.body.removeChild(a);
				URL.revokeObjectURL(url);
				ui.addNotification(null, E('p', 'JSON-бэкап конфигурации экспортирован'), 'info');
			}).catch(function(err) {
				ui.addNotification(null, E('p', 'Ошибка экспорта: ' + (err ? err.message : '')), 'danger');
			});
		}
	}, 'Экспорт JSON бэкапа');

	var importFileIn = E('input', {
		'type': 'file',
		'accept': '.json',
		'style': 'display:none;'
	});
	importFileIn.addEventListener('change', function() {
		var f = importFileIn.files && importFileIn.files[0];
		if (!f) return;
		var reader = new FileReader();
		reader.onload = function() {
			try {
				var parsed = JSON.parse(String(reader.result || '{}'));
				truba_api.importBackup(parsed).then(function(res) {
					if (res && res.ok === false) {
						ui.addNotification(null, E('p', 'Ошибка импорта бэкапа: ' + (res.error || '')), 'danger');
						return;
					}
					ui.addNotification(null, E('p', 'Конфигурация truba-proxy успешно восстановлена из бэкапа'), 'info');
					if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
				});
			} catch (e) {
				ui.addNotification(null, E('p', 'Некорректный JSON файл бэкапа'), 'danger');
			}
		};
		reader.readAsText(f);
	});

	var importBtn = E('button', {
		'type': 'button',
		'class': 'obs-chip',
		'click': function() { importFileIn.click(); }
	}, 'Импорт JSON бэкапа');

	var panicBtn = ctx.renderConfirmBtn ? ctx.renderConfirmBtn({
		key: 'truba_panic_restore',
		label: 'Аварийный прямой WAN (Panic Restore)',
		promptText: 'Сбросить перехват и вернуть прямой WAN?',
		btnClass: 'obs-btn danger',
		title: 'Немедленно удалить таблицу inet truba_proxy, очистить ip rule 100..119, убрать dnsmasq drop-in и остановить ядро прокси (< 2 сек)',
		onConfirm: function() {
			truba_api.restoreNativeInternet().then(function(res) {
				var acts = (res && Array.isArray(res.actions)) ? res.actions.join('; ') : 'Прямой доступ в интернет восстановлен';
				ui.addNotification(null, E('p', 'Аварийный сброс выполнен: ' + acts), 'warning');
				if (typeof h.fetchTrubaStatus === 'function') h.fetchTrubaStatus(true);
				if (typeof h.fetchProxyData === 'function') h.fetchProxyData(true);
			}).catch(function(err) {
				ui.addNotification(null, E('p', 'Ошибка restoreNativeInternet: ' + (err ? err.message : '')), 'danger');
			});
		}
	}) : E('button', {
		'type': 'button',
		'class': 'obs-btn danger',
		'click': function() {
			truba_api.restoreNativeInternet().then(function() {
				ui.addNotification(null, E('p', 'Прямой WAN восстановлен'), 'warning');
				if (typeof h.fetchTrubaStatus === 'function') h.fetchTrubaStatus(true);
			});
		}
	}, 'Аварийный прямой WAN');

	var actionPanel = E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:14px;' }, [
		E('div', { 'class': 'obs-panel-body', 'style': 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;' }, [
			E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;' }, [
				saveGlobalBtn,
				applyBtn,
				previewBtn,
				exportBtn,
				importBtn,
				importFileIn
			]),
			E('div', { 'style': 'display:flex;align-items:center;gap:8px;' }, [
				panicBtn
			])
		])
	]);
	container.appendChild(actionPanel);

	// Preview Config Modal / Panel
	if (state.trubaPreviewOpen) {
		var pData = state.trubaPreviewData || {};
		var jsonStr = typeof pData.singbox_json === 'string'
			? pData.singbox_json
			: (pData.config ? JSON.stringify(pData.config, null, 2) : (pData.json || JSON.stringify(pData, null, 2)));
		var nftStr = pData.nft_script || pData.nftables || pData.nft || '# Таблица inet truba_proxy';
		var dnsStr = pData.dnsmasq_conf || pData.dnsmasq || '';

		container.appendChild(E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:14px;border:1px solid var(--obs-cyan);' }, [
			E('div', { 'class': 'obs-panel-head' }, [
				E('span', { 'class': 'obs-label' }, 'Предпросмотр сгенерированного конфига (sing-box config.json & nftables inet truba_proxy)'),
				E('div', { 'class': 'right' }, [
					E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'click': function() {
							state.trubaPreviewOpen = false;
							if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
						}
					}, [icons.svg('close', { class: 'obs-inline-icon' }), 'Закрыть'])
				])
			]),
			state.trubaPreviewLoading
				? E('div', { 'class': 'obs-panel-body' }, 'Генерация предпросмотра...')
				: E('div', { 'class': 'obs-panel-body', 'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px;' }, utils.notNull([
					E('div', {}, [
						E('div', { 'class': 'obs-label', 'style': 'margin-bottom:6px;' }, '/tmp/truba_proxy/config.json'),
						E('pre', {
							'class': 'obs-mono',
							'style': 'margin:0;padding:10px;background:var(--obs-bg0);border-radius:6px;font-size:11px;max-height:380px;overflow:auto;'
						}, jsonStr)
					]),
					E('div', {}, utils.notNull([
						E('div', { 'class': 'obs-label', 'style': 'margin-bottom:6px;' }, '/tmp/truba_proxy/truba_proxy.nft (маска 0x000000ff)'),
						E('pre', {
							'class': 'obs-mono',
							'style': 'margin:0;padding:10px;background:var(--obs-bg0);border-radius:6px;font-size:11px;max-height:260px;overflow:auto;'
						}, nftStr),
						dnsStr ? E('div', { 'style': 'margin-top:10px;' }, [
							E('div', { 'class': 'obs-label', 'style': 'margin-bottom:6px;' }, 'dnsmasq Split-DNS drop-in'),
							E('pre', {
								'class': 'obs-mono',
								'style': 'margin:0;padding:10px;background:var(--obs-bg0);border-radius:6px;font-size:11px;max-height:110px;overflow:auto;'
							}, dnsStr)
						]) : null
					]))
				]))
		]));
	}

	return container;
}

return baseclass.extend({
	buildProxyDevicesPanel: buildProxyDevicesPanel,
	buildProxyCoreSettingsPanel: buildProxyCoreSettingsPanel
});
