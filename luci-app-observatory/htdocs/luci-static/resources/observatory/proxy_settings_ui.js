'use strict';
'require baseclass';
'require dom';
'require ui';
'require observatory.api as api';
'require observatory.truba_api as truba_api';
'require observatory.utils as utils';
'require observatory.icons as icons';

function configFlagEnabled(value) {
	return !(value === false || value === 0 || value === '0' || value === 'false' || value === 'off');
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

function makeSettingRow(title, desc, controlEl, opts) {
	opts = opts || {};
	var stacked = !!opts.stacked;
	var infoEl = E('div', { 'class': 'obs-set-row-info' }, utils.notNull([
		E('div', { 'class': 'obs-set-title' }, title),
		desc ? E('div', { 'class': 'obs-set-desc' }, desc) : null
	]));
	if (stacked) {
		return E('div', { 'class': 'obs-set-row obs-set-row-stacked' }, [
			infoEl,
			controlEl
		]);
	}
	return E('div', { 'class': 'obs-set-row' }, [
		infoEl,
		E('div', { 'class': 'obs-set-ctrl' }, Array.isArray(controlEl) ? controlEl : [controlEl])
	]);
}

function isValidTcpPort(value) {
	var s = String(value == null ? '' : value).trim();
	return /^\d+$/.test(s) && Number(s) >= 1 && Number(s) <= 65535;
}

function isValidHostPort(value) {
	var m = String(value == null ? '' : value).trim().match(/^(?:\[([0-9A-Fa-f:.]+)\]|([A-Za-z0-9_.-]+)):(\d+)$/);
	if (!m || !isValidTcpPort(m[3])) return false;
	var host = m[1] || m[2] || '';
	if (m[1]) return host.indexOf(':') >= 0;
	if (/^\d+(?:\.\d+){3}$/.test(host))
		return host.split('.').every(function(part) { return Number(part) >= 0 && Number(part) <= 255; });
	return !/^\d+(?:\.\d+)+$/.test(host);
}

function isValidIPv4Cidr(value) {
	var m = String(value == null ? '' : value).trim().match(/^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/);
	return !!m && m[1].split('.').every(function(part) {
		return /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255;
	}) && Number(m[2]) >= 0 && Number(m[2]) <= 32;
}

function isValidCron(value) {
	var s = String(value == null ? '' : value).trim();
	if (!s) return true;
	var fields = s.split(/\s+/);
	return fields.length === 5 && fields.every(function(field) { return /^[A-Za-z0-9*\/,\-]+$/.test(field); });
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
		'class': 'obs-inp obs-set-select',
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
	return E('div', { 'class': 'obs-px-form-row' }, [
		select,
		input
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
			truba_api.deleteClientPolicy(existingId).then(function(res) {
				if (!res || res.ok === false) {
					ui.addNotification(null, E('p', 'Ошибка сброса политики: ' + ((res && (res.error || res.message)) || 'некорректный ответ')), 'danger');
					return;
				}
				ui.addNotification(null, E('p', 'Политика для ' + targetStr + ' сброшена («По секциям»)'), 'info');
				if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
			}).catch(function(err) {
				ui.addNotification(null, E('p', 'Ошибка RPC deleteClientPolicy: ' + (err ? err.message : '')), 'danger');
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
			if (!res || res.ok === false) {
				ui.addNotification(null, E('p', 'Ошибка сохранения политики устройства: ' + ((res && (res.error || res.message)) || 'некорректный ответ')), 'danger');
				return;
			}
			ui.addNotification(null, E('p', 'Политика маршрутизации для ' + (commentStr || targetStr) + ' обновлена'), 'info');
			if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
		}).catch(function(err) {
			ui.addNotification(null, E('p', 'Ошибка RPC saveClientPolicy: ' + (err ? err.message : '')), 'danger');
		});
	}

	var searchIn = E('input', {
		'id': 'sm-truba-devices-search',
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
		var hay = [cl.hostname, cl.name, cl.ip, cl.mac, cl.iface].join(' ').toLowerCase();
		return hay.indexOf(q) >= 0;
	});

	var clientRows = [];
	if (!filteredClients.length) {
		clientRows.push(E('tr', {}, E('td', { 'colspan': '5' }, E('div', { 'class': 'obs-px-empty' },
			snapClients.length ? 'Устройства по запросу не найдены' : 'Список активных LAN/Wi-Fi клиентов пуст — вы можете добавить политику по IP/MAC/CIDR вручную ниже.'))));
	} else {
		filteredClients.forEach(function(cl) {
			var ip = String(cl.ip || '');
			var mac = String(cl.mac || '').toUpperCase();
			var name = cl.hostname || cl.name || ip;
			var matchedPol = policyByTarget[ip.toLowerCase()] || (mac ? policyByTarget[mac.toLowerCase()] : null) || null;
			var curVal = encodePolicyValue(matchedPol);

			var modeBadge;
			if (!matchedPol || matchedPol.mode === 'default') modeBadge = E('span', { 'class': 'obs-pill dim' }, 'По секциям');
			else if (matchedPol.mode === 'direct') modeBadge = E('span', { 'class': 'obs-pill ok' }, 'Напрямую (Direct)');
			else if (matchedPol.mode === 'block') modeBadge = E('span', { 'class': 'obs-pill crit' }, 'Блокирован');
			else modeBadge = E('span', { 'class': 'obs-pill violet' }, 'Весь трафик → ' + (matchedPol.section_id || 'Секция'));

			var polSel = E('select', { 'class': 'obs-inp obs-set-select' }, policyOpts.map(function(o) {
				return E('option', {
					'value': o.value,
					'selected': o.value === curVal ? 'selected' : null
				}, o.label);
			}));
			polSel.addEventListener('change', function() {
				var targetToSave = (matchedPol && matchedPol.target) ? matchedPol.target : ip;
				applyClientPolicy(targetToSave, name, polSel.value, matchedPol);
			});

			clientRows.push(E('tr', {}, [
				E('td', { 'class': 'h', 'data-label': 'Устройство' }, E('div', { 'class': 'obs-px-card-meta' }, utils.notNull([
					E('strong', {}, name),
					cl.iface ? E('span', { 'class': 'obs-pill dim' }, cl.iface) : null
				]))),
				E('td', { 'class': 'obs-mono', 'data-label': 'IP-адрес' }, ip),
				E('td', { 'class': 'obs-mono sm-text-muted', 'data-label': 'MAC' }, mac || '—'),
				E('td', { 'data-label': 'Текущий режим' }, modeBadge),
				E('td', { 'data-label': 'Быстрый выбор политики' }, polSel)
			]));
		});
	}

	// Manual IP / MAC / CIDR policy creator
	var manTargetIn = E('input', {
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'style': 'flex:1 1 200px;',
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

		function doDeletePol() {
			truba_api.deleteClientPolicy(pid).then(function(res) {
				if (!res || res.ok === false) {
					ui.addNotification(null, E('p', 'Ошибка удаления политики: ' + ((res && (res.error || res.message)) || 'некорректный ответ')), 'danger');
					return;
				}
				ui.addNotification(null, E('p', 'Политика клиента удалена'), 'info');
				if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
			}).catch(function(err) {
				ui.addNotification(null, E('p', 'Ошибка RPC deleteClientPolicy: ' + (err ? err.message : '')), 'danger');
			});
		}

		var delBtn = ctx.renderConfirmBtn ? ctx.renderConfirmBtn({
			key: 'del_cp_' + pid,
			label: 'Удалить',
			promptText: 'Удалить?',
			btnClass: 'obs-chip danger',
			onConfirm: doDeletePol
		}) : E('button', {
			'type': 'button',
			'class': 'obs-chip danger',
			'click': doDeletePol
		}, [icons.svg('trash', { size: 13, class: 'obs-inline-icon' }), 'Удалить']);

		return E('tr', {}, [
			E('td', { 'class': 'obs-mono h', 'data-label': 'IP / MAC / CIDR' }, p.target || '—'),
			E('td', { 'data-label': 'Комментарий' }, p.comment || '—'),
			E('td', { 'data-label': 'Режим' }, p.mode === 'direct'
				? E('span', { 'class': 'obs-pill ok' }, 'Напрямую (Direct)')
				: (p.mode === 'block'
					? E('span', { 'class': 'obs-pill crit' }, 'Блокировать')
					: E('span', { 'class': 'obs-pill violet' }, 'Весь трафик → ' + (p.section_id || 'Секция')))),
			E('td', { 'data-label': 'Действие' }, delBtn)
		]);
	});

	var container = E('div', {
		'id': 'sm-proxy-devices-panel',
		'style': 'display:flex;flex-direction:column;gap:12px;'
	});

	container.appendChild(E('div', { 'class': 'obs-panel' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('span', { 'class': 'obs-label' }, 'Политики маршрутизации для устройств сети (LAN / Wi-Fi / VPN)'),
			E('span', { 'class': 'obs-pill dim' }, String(filteredClients.length)),
			E('div', { 'class': 'right' }, [searchIn])
		]),
		E('div', { 'class': 'obs-px-table-wrap' }, [
			E('table', { 'class': 'obs-tbl sm-table sm-table-responsive-cards' }, [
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

	container.appendChild(E('div', { 'class': 'obs-panel' }, utils.notNull([
		E('div', { 'class': 'obs-panel-head' }, [
			E('span', { 'class': 'obs-label' }, 'Ручные правила клиентов (IP / MAC / CIDR)'),
			E('span', { 'class': 'obs-pill dim' }, String(policies.length))
		]),
		E('div', { 'class': 'obs-px-toolbar' }, [
			manTargetIn,
			manCommentIn,
			manPolSel,
			addManPolBtn
		]),
		savedPolRows.length ? E('div', { 'class': 'obs-px-table-wrap' }, [
			E('table', { 'class': 'obs-tbl sm-table sm-table-responsive-cards' }, [
				E('thead', {}, E('tr', {}, [
					E('th', {}, 'IP / MAC / CIDR'),
					E('th', {}, 'Комментарий'),
					E('th', {}, 'Режим'),
					E('th', {}, 'Действие')
				])),
				E('tbody', {}, savedPolRows)
			])
		]) : E('div', { 'class': 'obs-px-empty' }, 'Нет сохранённых ручных политик клиентов.')
	])));

	return container;
}

function buildSetupWizardEl(ctx, helpers) {
	var h = helpers || {};
	var state = ctx.state || {};

	var uriIn = E('input', {
		'type': 'text',
		'class': 'obs-inp obs-mono',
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

	var chipsHost = E('div', { 'class': 'obs-px-filter-chips' });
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
			}, [
				icons.svg(act ? 'check' : 'plus', { size: 12, class: 'obs-inline-icon' }),
				p.label
			]));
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
			}).then(function(secRes) {
				if (!secRes || secRes.ok === false)
					throw new Error((secRes && (secRes.error || secRes.message)) || 'Ошибка создания секции маршрутизации');
				return truba_api.saveGlobal({
					mode: 'managed',
					enabled: '1'
				});
			}).then(function(globRes) {
				if (!globRes || globRes.ok === false)
					throw new Error((globRes && (globRes.error || globRes.message)) || 'Ошибка переключения в Managed-режим');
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

	return E('div', { 'class': 'obs-panel' }, utils.notNull([
		E('div', { 'class': 'obs-panel-head' }, [
			E('span', { 'class': 'obs-label' }, 'Мастер первичной настройки truba-proxy'),
			E('span', { 'class': 'obs-pill info' }, 'Быстрый старт'),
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
		state.trubaWizCollapsed ? null : E('div', { 'class': 'obs-px-editor' }, [
			E('div', { 'class': 'obs-px-field-hint' },
				'Вставьте ссылку вашего прокси-узла (VLESS/REALITY/XHTTP/Hysteria2) или подписки, отметьте сервисы для обхода, и мастер автоматически создаст узел, секцию маршрутизации и подготовит Managed-режим.'),
			E('div', { 'class': 'obs-px-field' }, [
				E('label', { 'class': 'obs-px-field-label' }, 'Шаг 1: Ссылка узла или URL подписки'),
				uriIn
			]),
			E('div', { 'class': 'obs-px-field' }, [
				E('label', { 'class': 'obs-px-field-label' }, 'Шаг 2: Сервисы для проксирования (РФ трафик пойдёт напрямую)'),
				chipsHost
			]),
			E('div', { 'class': 'obs-px-editor-foot' }, [runWizBtn])
		])
	]));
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
	var statusHost = E('span', { 'class': 'obs-px-card-meta' });

	function renderMonitorStatus() {
		statusHost.innerHTML = '';
		if (!draft.monitoring) {
			statusHost.appendChild(E('span', { 'class': 'obs-pill dim' }, 'Мониторинг отключён'));
			return;
		}
		if (proxyStatus.reachable && proxyStatus.auth_ok !== false) {
			statusHost.appendChild(E('span', { 'class': 'obs-pill ok' }, 'Clash API доступен'));
		} else if (proxyStatus.reachable && proxyStatus.auth_ok === false) {
			statusHost.appendChild(E('span', { 'class': 'obs-pill warn' }, 'Требуется Secret'));
		} else if (proxyStatus.detected || proxyStatus.api_url || draft.url) {
			statusHost.appendChild(E('span', { 'class': 'obs-pill warn', 'title': 'Это не означает отказ Managed-ядра' }, 'API недоступен'));
		} else {
			statusHost.appendChild(E('span', { 'class': 'obs-pill dim' }, 'Не обнаружен'));
		}
	}

	var urlIn = E('input', {
		'type': 'text',
		'id': 'sm-proxy-observatory-clash-url',
		'class': 'obs-inp obs-mono',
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
		'aria-pressed': 'false',
		'aria-label': 'Показать сохраняемый Clash API Secret',
		'click': function() {
			var show = secretIn.type === 'password';
			secretIn.type = show ? 'text' : 'password';
			showSecretBtn.textContent = show ? 'Скрыть' : 'Показать';
			showSecretBtn.setAttribute('aria-pressed', show ? 'true' : 'false');
			showSecretBtn.setAttribute('aria-label', show ? 'Скрыть Clash API Secret' : 'Показать Clash API Secret');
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

	var monitorSw = makeSwitchBtn({
		id: 'sm-proxy-clash-monitor-enabled',
		checked: draft.monitoring,
		onLabel: 'Включён',
		offLabel: 'Отключён',
		onChange: function(next) {
			draft.monitoring = next;
			state.observatoryProxyDraftDirty = true;
			renderMonitorStatus();
		}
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
				setSwitchState(monitorSw, draft.monitoring, monitorSw._smOnLabel, monitorSw._smOffLabel);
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
	return E('div', { 'class': 'obs-panel' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('span', { 'class': 'obs-label' }, 'Clash API и мониторинг Observatory'),
			statusHost
		]),
		makeSettingRow(
			'Clash / Mihomo API URL',
			'Пустое поле включает auto-discovery. Это клиентский адрес для телеметрии Observatory, а не listen-адрес Managed-ядра.' +
				((proxyStatus.api_url && !draft.url) ? (' Обнаружен: ' + proxyStatus.api_url) : ''),
			E('div', { 'class': 'obs-set-input-row' }, [urlIn]),
			{ stacked: true }
		),
		makeSettingRow(
			'Clash API Secret',
			'Ключ авторизации для запросов телеметрии Observatory к Clash API.',
			E('div', { 'class': 'obs-set-input-row' }, [secretIn, showSecretBtn, clearSecretBtn]),
			{ stacked: true }
		),
		makeSettingRow(
			'Мониторинг Clash API',
			'Отключение останавливает live/proxy-опросы и действия телеметрии. Не связано с truba watchdog_enabled и не останавливает Managed-ядро.',
			monitorSw
		),
		E('div', { 'class': 'obs-set-actions-bar' }, [saveBtn])
	]);
}

function buildProxyCoreSettingsPanel(ctx, helpers) {
	var h = helpers || {};
	var state = ctx.state || {};
	var hasTruba = state.trubaAvailable === true;
	var container = E('div', {
		'id': 'sm-proxy-core-settings-panel',
		'style': 'display:flex;flex-direction:column;gap:12px;'
	});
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
			geo_custom_dir: g.geo_custom_dir || '',
			auto_update_cron: g.auto_update_cron || '0 4 * * *',
			watchdog_enabled: g.watchdog_enabled !== '0' ? '1' : '0',
			log_level: g.log_level || 'warn'
		};
	}

	var draft = state.trubaGlobalDraft;

	function setCoreFieldError(input, errorEl, message) {
		var msg = String(message || '');
		errorEl.textContent = msg;
		errorEl.hidden = !msg;
		if (msg) input.setAttribute('aria-invalid', 'true');
		else input.removeAttribute('aria-invalid');
	}

	function wrapCoreControl(input, errorEl, hintEl) {
		return E('div', { 'class': 'obs-px-field obs-px-validated-field' }, utils.notNull([input, hintEl, errorEl]));
	}

	// Show Primary Setup Wizard if external & no outbounds/subs/sections yet
	if ((g.mode || 'external') === 'external' && outs.length === 0 && subs.length === 0 && secs.length === 0) {
		container.appendChild(buildSetupWizardEl(ctx, h));
	}

	// Conflicts warning box
	var conflicts = Array.isArray(st.conflicts) ? st.conflicts.filter(function(c) { return c && c.active; }) : [];
	if (conflicts.length > 0) {
		container.appendChild(E('div', { 'class': 'obs-px-banner warn' }, [
			E('div', { 'class': 'obs-set-row-info' }, [
				E('div', { 'class': 'obs-set-title' },
					'Обнаружены активные сторонние прокси-сервисы (' + conflicts.map(function(c) { return c.service; }).join(', ') + ')'),
				E('div', { 'class': 'obs-set-desc' },
					'Перед включением Managed-режима truba-proxy рекомендуется остановить конкурирующий сервис, чтобы избежать конфликта портов TPROXY/TUN и таблиц nftables. Настройки стороннего сервиса не удаляются.')
			]),
			E('div', { 'class': 'obs-px-form-row' }, conflicts.map(function(c) {
				return E('button', {
					'type': 'button',
					'class': 'obs-btn',
					'click': function(ev) {
						var btn = ev.currentTarget;
						if (btn) btn.disabled = true;
						truba_api.stopConflictingService(c.service).then(function(res) {
							if (btn) btn.disabled = false;
							if (!res || res.ok === false) {
								ui.addNotification(null, E('p', 'Не удалось остановить ' + c.service + ': ' + ((res && (res.error || res.message)) || 'некорректный ответ')), 'warning');
							} else {
								ui.addNotification(null, E('p', 'Сервис ' + c.service + ' остановлен'), 'info');
							}
							if (typeof h.fetchTrubaStatus === 'function') h.fetchTrubaStatus(true);
						}).catch(function(err) {
							if (btn) btn.disabled = false;
							ui.addNotification(null, E('p', 'Ошибка остановки ' + c.service + ': ' + (err ? err.message : '')), 'danger');
						});
					}
				}, 'Остановить сервис ' + c.service);
			}))
		]));
	}

	// Mode & Interception Panel
	var modeBtns = [
		{ id: 'external', label: 'External (Только мониторинг)' },
		{ id: 'managed', label: 'Managed (Управление truba-proxy)' }
	].map(function(m) {
		var act = draft.mode === m.id;
		return E('button', {
			'type': 'button',
			'id': 'sm-truba-mode-' + m.id,
			'data-focus-key': 'truba-mode-' + m.id,
			'class': 'obs-chip',
			'aria-pressed': act ? 'true' : 'false',
			'click': function() {
				draft.mode = m.id;
				if (m.id === 'managed') draft.enabled = '1';
				if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			}
		}, m.label);
	});

	var enabledSw = makeSwitchBtn({
		checked: draft.enabled === '1',
		onLabel: 'Активен',
		offLabel: 'Отключён',
		onChange: function(next) { draft.enabled = next ? '1' : '0'; }
	});

	var interceptSel = E('select', { 'class': 'obs-inp obs-set-select' }, [
		E('option', { 'value': 'tun', 'selected': draft.intercept_mode === 'tun' ? 'selected' : null }, 'TUN (виртуальный интерфейс — TCP/UDP)'),
		E('option', { 'value': 'tproxy', 'selected': draft.intercept_mode === 'tproxy' ? 'selected' : null }, 'TPROXY (nftables fwmark 0x1/0xff — минимум ОЗУ)')
	]);
	interceptSel.addEventListener('change', function() { draft.intercept_mode = interceptSel.value; });

	var tunIfaceIn = E('input', {
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'placeholder': 'singtun0',
		'value': draft.tun_iface
	});
	tunIfaceIn.addEventListener('input', function() { draft.tun_iface = tunIfaceIn.value; });

	var tunStackSel = E('select', { 'class': 'obs-inp obs-set-select' }, [
		E('option', { 'value': 'mixed', 'selected': draft.tun_stack === 'mixed' ? 'selected' : null }, 'mixed (system TCP + gVisor UDP)'),
		E('option', { 'value': 'system', 'selected': draft.tun_stack === 'system' ? 'selected' : null }, 'system (ядро Linux — меньше RAM)'),
		E('option', { 'value': 'gvisor', 'selected': draft.tun_stack === 'gvisor' ? 'selected' : null }, 'gvisor (userspace стек)')
	]);
	tunStackSel.addEventListener('change', function() { draft.tun_stack = tunStackSel.value; });

	var tproxyPortIn = E('input', {
		'type': 'number',
		'id': 'sm-proxy-tproxy-port',
		'data-focus-key': 'proxy-tproxy-port',
		'class': 'obs-inp obs-px-input obs-px-mono',
		'min': '1',
		'max': '65535',
		'aria-describedby': 'sm-proxy-tproxy-port-error',
		'value': draft.tproxy_port
	});
	var tproxyPortError = E('div', { 'id': 'sm-proxy-tproxy-port-error', 'class': 'obs-px-field-error', 'role': 'alert', 'hidden': 'hidden' });
	tproxyPortIn.addEventListener('input', function() {
		draft.tproxy_port = tproxyPortIn.value;
		if (tproxyPortIn.getAttribute('aria-invalid') === 'true')
			setCoreFieldError(tproxyPortIn, tproxyPortError, isValidTcpPort(draft.tproxy_port) ? '' : 'Укажите целый порт от 1 до 65535.');
	});

	var hasEngineInfo = !!(st.engine && typeof st.engine === 'object');
	var engInfo = hasEngineInfo ? st.engine : {};
	var engVersion = engInfo.version ? String(engInfo.version).trim() : '';
	var engVersionLabel = engVersion ? (/^v/i.test(engVersion) ? engVersion : 'v' + engVersion) : '';
	var engVariant = String(engInfo.engine_variant || 'sing-box');
	var engPath = String(engInfo.path || '');
	function engineOptionLabel(value, label) {
		return label + (engInfo.found && engVariant === value ? (' · установлен' + (engVersionLabel ? ' ' + engVersionLabel : '')) : '');
	}

	var engineSel = E('select', {
		'id': 'sm-proxy-engine',
		'data-focus-key': 'proxy-engine',
		'class': 'obs-inp obs-px-select obs-set-select'
	}, [
		E('option', { 'value': 'auto', 'selected': draft.engine === 'auto' ? 'selected' : null }, 'Автовыбор (sing-box-extended / podkop → sing-box)'),
		E('option', { 'value': 'sing-box-extended', 'selected': draft.engine === 'sing-box-extended' ? 'selected' : null }, engineOptionLabel('sing-box-extended', 'sing-box-extended (XHTTP, REALITY, AmneziaWG)')),
		E('option', { 'value': 'podkop-engine', 'selected': draft.engine === 'podkop-engine' ? 'selected' : null }, engineOptionLabel('podkop-engine', 'podkop-engine')),
		E('option', { 'value': 'sing-box', 'selected': draft.engine === 'sing-box' ? 'selected' : null }, engineOptionLabel('sing-box', 'Стоковый sing-box (OpenWrt packages)'))
	]);
	var engineStatusPill = E('span', { 'class': 'obs-pill dim', 'role': 'status', 'aria-live': 'polite' });
	var engineInstallBtn = E('button', {
		'type': 'button',
		'id': 'sm-proxy-engine-install',
		'data-focus-key': 'proxy-engine-install',
		'class': 'obs-btn',
		'hidden': 'hidden'
	});

	function getInstallTarget(selected) {
		var sel = String(selected || 'auto');
		if (sel === 'auto')
			return (hasEngineInfo && engInfo.found) ? '' : 'sing-box';
		if (hasEngineInfo && engInfo.found && sel === engVariant)
			return '';
		return sel;
	}

	function stopEngineInstallPoll() {
		if (state.trubaEngineInstallTimer) {
			clearInterval(state.trubaEngineInstallTimer);
			state.trubaEngineInstallTimer = null;
		}
	}

	function pollEngineInstallStatus() {
		if (state.trubaEngineInstallTimer) return;
		state.trubaEngineInstallTimer = setInterval(function() {
			truba_api.getEngineInstallStatus().then(function(res) {
				if (!res || typeof res !== 'object') return;
				if (res.state === 'running') {
					state.trubaEngineInstall = res;
					renderEngineStatus();
					return;
				}
				stopEngineInstallPoll();
				state.trubaEngineInstalling = false;
				state.trubaEngineInstall = res;
				if (res.state === 'done' && res.ok !== false) {
					var newEng = res.engine || {};
					var label = (newEng.engine_variant || res.target || 'sing-box') + (newEng.version ? (' v' + newEng.version) : '');
					draft.engine = res.target || draft.engine;
					ui.addNotification(null, E('p', 'Движок прокси-ядра установлен: ' + label + (res.restarted ? ' (Managed-прокси перезапущен)' : (res.restart_error ? (' · предупреждение запуска: ' + res.restart_error) : ''))), res.restart_error ? 'warning' : 'info');
					Promise.all([
						truba_api.getStatus().then(function(newSt) {
							if (newSt && typeof newSt === 'object') state.trubaStatus = newSt;
						}).catch(function() {}),
						(typeof h.fetchTrubaConfig === 'function') ? h.fetchTrubaConfig(true) : Promise.resolve()
					]).then(function() {
						if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
					});
				} else if (res.state === 'error' || res.ok === false) {
					ui.addNotification(null, E('p', 'Ошибка установки движка: ' + (res.detail || res.error || 'неизвестная ошибка')), 'danger');
					renderEngineStatus();
				} else {
					renderEngineStatus();
				}
			}).catch(function() {});
		}, 1500);
	}

	function renderEngineStatus() {
		var selected = String(draft.engine || 'auto');
		var installing = !!state.trubaEngineInstalling || (state.trubaEngineInstall && state.trubaEngineInstall.state === 'running');
		var target = getInstallTarget(selected);
		var tone = 'dim';
		var text = 'Проверка движка на роутере…';

		if (installing) {
			var curStep = (state.trubaEngineInstall && state.trubaEngineInstall.step) || ('Установка ' + (target || selected) + '...');
			tone = 'info';
			text = curStep;
		} else if (hasEngineInfo && engInfo.found) {
			var installed = engVariant + (engVersionLabel ? ' ' + engVersionLabel : '') + (engPath ? ' (' + engPath + ')' : '');
			if (selected === 'auto') {
				tone = 'ok';
				text = 'Авто → ' + installed;
			} else if (selected === engVariant) {
				tone = 'ok';
				text = 'Установлен: ' + installed;
			} else {
				tone = 'warn';
				text = 'Не найден (сейчас: ' + engVariant + (engVersionLabel ? ' ' + engVersionLabel : '') + ')';
			}
		} else if (hasEngineInfo && engInfo.found === false) {
			tone = 'crit';
			text = 'Движок не установлен на роутере';
		}

		engineStatusPill.className = 'obs-pill ' + tone;
		engineStatusPill.textContent = text;

		engineSel.disabled = installing;
		if (installing || target) {
			engineInstallBtn.hidden = false;
			engineInstallBtn.disabled = installing;
			dom.content(engineInstallBtn, installing
				? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Установка…']
				: [icons.svg('download', { class: 'obs-inline-icon' }), 'Установить ' + target]);
		} else {
			engineInstallBtn.hidden = true;
			engineInstallBtn.disabled = false;
		}
	}

	engineInstallBtn.addEventListener('click', function() {
		var target = getInstallTarget(draft.engine);
		if (!target || state.trubaEngineInstalling) return;
		state.trubaEngineInstalling = true;
		state.trubaEngineInstall = { state: 'running', target: target, step: 'Запуск установки ' + target + '...' };
		renderEngineStatus();
		truba_api.installEngine(target).then(function(res) {
			if (!res || res.ok === false) {
				state.trubaEngineInstalling = false;
				state.trubaEngineInstall = res || { state: 'error' };
				ui.addNotification(null, E('p', 'Не удалось запустить установку ' + target + ': ' + ((res && (res.detail || res.error)) || 'ошибка RPC')), 'danger');
				renderEngineStatus();
				return;
			}
			state.trubaEngineInstall = res;
			renderEngineStatus();
			pollEngineInstallStatus();
		}).catch(function(err) {
			state.trubaEngineInstalling = false;
			state.trubaEngineInstall = { state: 'error' };
			ui.addNotification(null, E('p', 'Ошибка RPC installEngine: ' + (err ? err.message : '')), 'danger');
			renderEngineStatus();
		});
	});

	if (state.trubaEngineInstalling || (state.trubaEngineInstall && state.trubaEngineInstall.state === 'running')) {
		pollEngineInstallStatus();
	}

	engineSel.addEventListener('change', function() {
		draft.engine = engineSel.value;
		renderEngineStatus();
	});
	renderEngineStatus();

	var lowRamSel = E('select', { 'class': 'obs-inp obs-set-select' }, [
		E('option', { 'value': 'auto', 'selected': draft.low_ram_mode === 'auto' ? 'selected' : null }, 'Авто (включается при ОЗУ ≤ 128 МБ)'),
		E('option', { 'value': '1', 'selected': draft.low_ram_mode === '1' ? 'selected' : null }, 'Принудительно Вкл (TPROXY + GOGC=20)'),
		E('option', { 'value': '0', 'selected': draft.low_ram_mode === '0' ? 'selected' : null }, 'Выкл (полный профиль)')
	]);
	lowRamSel.addEventListener('change', function() { draft.low_ram_mode = lowRamSel.value; });

	var gomemIn = E('input', {
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'placeholder': '32MiB',
		'value': draft.gomemlimit
	});
	gomemIn.addEventListener('input', function() { draft.gomemlimit = gomemIn.value; });

	var clashListenIn = E('input', {
		'type': 'text',
		'id': 'sm-proxy-clash-api-listen',
		'data-focus-key': 'proxy-clash-api-listen',
		'class': 'obs-inp obs-px-input obs-px-mono',
		'placeholder': '127.0.0.1:9090',
		'aria-describedby': 'sm-proxy-clash-listen-warning sm-proxy-clash-listen-error',
		'value': draft.clash_api_listen
	});
	var clashListenError = E('div', { 'id': 'sm-proxy-clash-listen-error', 'class': 'obs-px-field-error', 'role': 'alert', 'hidden': 'hidden' });
	var clashListenWarning = E('div', {
		'id': 'sm-proxy-clash-listen-warning',
		'class': 'obs-px-field-warning',
		'hidden': String(draft.clash_api_listen || '').trim().indexOf('0.0.0.0:') === 0 ? null : 'hidden'
	}, 'Внимание: 0.0.0.0 открывает Clash API всей локальной сети — задайте секрет');
	clashListenIn.addEventListener('input', function() {
		draft.clash_api_listen = clashListenIn.value;
		clashListenWarning.hidden = String(draft.clash_api_listen || '').trim().indexOf('0.0.0.0:') !== 0;
		if (clashListenIn.getAttribute('aria-invalid') === 'true')
			setCoreFieldError(clashListenIn, clashListenError, isValidHostPort(draft.clash_api_listen) ? '' : 'Укажите адрес в формате host:port; порт должен быть от 1 до 65535.');
	});

	var clashSecretIn = E('input', {
		'type': 'password',
		'class': 'obs-inp obs-mono',
		'placeholder': 'Пусто = без пароля',
		'autocomplete': 'off',
		'value': draft.clash_api_secret
	});
	clashSecretIn.addEventListener('input', function() { draft.clash_api_secret = clashSecretIn.value; });

	var toggleCoreSecretBtn = E('button', {
		'type': 'button',
		'class': 'obs-chip',
		'aria-pressed': 'false',
		'aria-label': 'Показать Clash API Secret ядра',
		'click': function() {
			var show = clashSecretIn.type === 'password';
			clashSecretIn.type = show ? 'text' : 'password';
			toggleCoreSecretBtn.textContent = show ? 'Скрыть' : 'Показать';
			toggleCoreSecretBtn.setAttribute('aria-pressed', show ? 'true' : 'false');
			toggleCoreSecretBtn.setAttribute('aria-label', show ? 'Скрыть Clash API Secret ядра' : 'Показать Clash API Secret ядра');
		}
	}, 'Показать');

	var geoStorageSel = E('select', {
		'id': 'sm-proxy-geo-storage',
		'data-focus-key': 'proxy-geo-storage',
		'class': 'obs-inp obs-px-select obs-set-select'
	}, [
		E('option', { 'value': 'tmp', 'selected': draft.geo_storage === 'tmp' ? 'selected' : null }, 'RAM tmpfs (/tmp/truba_proxy/geo — бережёт Flash)'),
		E('option', { 'value': 'flash', 'selected': draft.geo_storage === 'flash' ? 'selected' : null }, 'Flash (/etc/truba_proxy/geo — персистентно)'),
		E('option', { 'value': 'custom', 'selected': draft.geo_storage === 'custom' ? 'selected' : null }, 'Пользовательский каталог (custom)')
	]);
	geoStorageSel.addEventListener('change', function() {
		draft.geo_storage = geoStorageSel.value;
		if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
	});

	var geoCustomDirIn = E('input', {
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'placeholder': '/mnt/usb/truba_geo',
		'value': draft.geo_custom_dir
	});
	geoCustomDirIn.addEventListener('input', function() { draft.geo_custom_dir = geoCustomDirIn.value; });

	var logLevelSel = E('select', { 'class': 'obs-inp obs-set-select' }, [
		{ v: 'trace', lbl: 'trace (макс. детализация)' },
		{ v: 'debug', lbl: 'debug' },
		{ v: 'info', lbl: 'info' },
		{ v: 'warn', lbl: 'warn (рекомендуется)' },
		{ v: 'error', lbl: 'error' },
		{ v: 'fatal', lbl: 'fatal' },
		{ v: 'panic', lbl: 'panic' }
	].map(function(o) {
		return E('option', { 'value': o.v, 'selected': draft.log_level === o.v ? 'selected' : null }, o.lbl);
	}));
	logLevelSel.addEventListener('change', function() { draft.log_level = logLevelSel.value; });

	var memMb = st.mem_total_kb ? Math.round(Number(st.mem_total_kb) / 1024) : null;
	var engText = !hasEngineInfo
		? 'Загрузка...'
		: (engInfo.found
			? ((engInfo.engine_variant || 'sing-box') + (engVersion ? (' ' + (/^v/i.test(engVersion) ? engVersion : 'v' + engVersion)) : '') + (engInfo.version_family ? (' [' + engInfo.version_family + ']') : ''))
			: 'sing-box не найден');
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

	var summaryMetaPills = utils.notNull([
		E('span', { 'class': 'obs-pill dim', 'title': 'Настроенное предпочтение движка' }, 'Выбор: ' + (draft.engine || 'auto')),
		engInfo.path ? E('span', { 'class': 'obs-pill info obs-mono', 'title': 'Точный путь обнаруженного бинарника' }, engInfo.path) : null,
		memMb ? E('span', { 'class': 'obs-pill ' + (st.low_ram_effective ? 'warn' : 'ok') }, 'RAM: ' + memMb + ' МБ' + (st.low_ram_effective ? ' · Low-RAM' : '')) : null,
		E('span', { 'class': 'obs-pill info', 'title': 'Не пересекается с маской 0x0fff0000 шейпера observatory_qos.uc' }, 'fwmark: ' + (st.mark_mask || '0x000000ff') + ' (QoS-safe)'),
		engCapabilities.length ? E('span', { 'class': 'obs-pill dim', 'title': 'Capabilities / build tags: ' + engCapabilities.join(', ') }, 'Tags: ' + engCapabilities.slice(0, 6).join(' · ') + (engCapabilities.length > 6 ? ' +' + (engCapabilities.length - 6) : '')) : null
	]);

	var corePanel = E('div', { 'class': 'obs-panel' }, utils.notNull([
		E('div', { 'class': 'obs-panel-head' }, [
			E('span', { 'class': 'obs-label' }, 'Ядро, перехват трафика (TUN / TPROXY) и Low-RAM профиль'),
			E('span', { 'class': 'obs-pill ' + (engInfo.found ? 'violet' : (hasEngineInfo ? 'warn' : 'dim')) }, engText),
			E('div', { 'class': 'right' }, [enabledSw])
		]),
		E('div', { 'class': 'obs-px-toolbar' }, summaryMetaPills),
		makeSettingRow(
			'Режим оркестратора',
			'External — только наблюдение за сторонним Clash API; Managed — truba-proxy компилирует конфиг, запускает ядро и управляет nftables.',
			E('div', { 'class': 'obs-px-filter-chips' }, modeBtns)
		),
		makeSettingRow(
			'Режим перехвата трафика',
			'TUN перехватывает весь IP-трафик через виртуальный интерфейс; TPROXY использует прозрачный перехват nftables и экономит ОЗУ.',
			interceptSel
		),
		makeSettingRow(
			'Интерфейс TUN (tun_iface)',
			'Имя виртуального интерфейса для режима TUN (по умолчанию singtun0).',
			tunIfaceIn
		),
		makeSettingRow(
			'Стек TUN',
			'Сетевой стек sing-box для TUN-режима (mixed, system или gvisor).',
			tunStackSel
		),
		makeSettingRow(
			'Локальный порт TPROXY',
			'TCP/UDP порт прозрачного перехвата nftables при режиме TPROXY.',
			wrapCoreControl(tproxyPortIn, tproxyPortError)
		),
		makeSettingRow(
			'Движок прокси-ядра',
			'Предпочитаемый бинарник ядра. При выборе другого движка можно установить его прямо из интерфейса.',
			E('div', { 'class': 'obs-set-input-row obs-px-engine-ctrl' }, [engineSel, engineInstallBtn, engineStatusPill])
		),
		makeSettingRow(
			'Профиль экономии памяти (64–128 МБ RAM)',
			'Ограничивает потребление ОЗУ на роутерах с малым объёмом памяти.',
			lowRamSel
		),
		makeSettingRow(
			'Лимит Go Runtime (GOMEMLIMIT)',
			'Мягкий предел памяти сборщика мусора Go (например 24MiB или 32MiB).',
			gomemIn
		),
		makeSettingRow(
			'Clash API Listen (clash_api_listen)',
			'Адрес и порт встроенного Clash API, который запускает Managed-ядро (например 127.0.0.1:9090 или 0.0.0.0:9090).',
			wrapCoreControl(clashListenIn, clashListenError, clashListenWarning)
		),
		makeSettingRow(
			'Clash API Secret ядра (clash_api_secret)',
			'Секрет, записываемый в конфиг Managed-ядра sing-box (оставьте пустым для доступа без пароля).',
			E('div', { 'class': 'obs-px-form-row' }, [clashSecretIn, toggleCoreSecretBtn])
		),
		makeSettingRow(
			'Хранилище Geo-файлов и Rule-Sets (geo_storage)',
			'Каталог для кэша .srs и .dat файлов; tmpfs бережёт ресурс NAND Flash.',
			geoStorageSel
		),
		draft.geo_storage === 'custom' ? makeSettingRow(
			'Пользовательская директория Geo (geo_custom_dir)',
			'Абсолютный путь в /tmp/truba_proxy/, /etc/truba_proxy/geo/ или /mnt/.',
			geoCustomDirIn
		) : null,
		makeSettingRow(
			'Уровень логирования ядра (log_level)',
			'Детализация журнала sing-box (warn рекомендуется для повседневной работы).',
			logLevelSel
		)
	]));
	container.appendChild(corePanel);

	// Split-DNS & Automation Panel
	var dnsModeSel = E('select', { 'class': 'obs-inp obs-set-select' }, [
		E('option', { 'value': 'fakeip', 'selected': draft.dns_mode === 'fakeip' ? 'selected' : null }, 'FakeIP (198.18.0.0/15 — без DNS-утечек)'),
		E('option', { 'value': 'realip', 'selected': draft.dns_mode === 'realip' ? 'selected' : null }, 'Real-IP + Sniffing (реальные IP + TLS SNI)')
	]);
	dnsModeSel.addEventListener('change', function() { draft.dns_mode = dnsModeSel.value; });

	var fakeipRangeIn = E('input', {
		'type': 'text',
		'id': 'sm-proxy-fakeip-range',
		'data-focus-key': 'proxy-fakeip-range',
		'class': 'obs-inp obs-px-input obs-px-mono',
		'placeholder': '198.18.0.0/15',
		'aria-describedby': 'sm-proxy-fakeip-range-error',
		'value': draft.fakeip_range
	});
	var fakeipRangeError = E('div', { 'id': 'sm-proxy-fakeip-range-error', 'class': 'obs-px-field-error', 'role': 'alert', 'hidden': 'hidden' });
	fakeipRangeIn.addEventListener('input', function() {
		draft.fakeip_range = fakeipRangeIn.value;
		if (fakeipRangeIn.getAttribute('aria-invalid') === 'true')
			setCoreFieldError(fakeipRangeIn, fakeipRangeError, isValidIPv4Cidr(draft.fakeip_range) ? '' : 'Укажите корректную IPv4-подсеть в формате CIDR, например 198.18.0.0/15.');
	});

	var ipv6Sel = E('select', { 'class': 'obs-inp obs-set-select' }, [
		E('option', { 'value': 'prefer_v4', 'selected': draft.ipv6_mode === 'prefer_v4' ? 'selected' : null }, 'Предпочитать IPv4 (prefer_v4)'),
		E('option', { 'value': 'disable', 'selected': draft.ipv6_mode === 'disable' ? 'selected' : null }, 'Отключить IPv6 в прокси (ipv4_only)'),
		E('option', { 'value': 'dual', 'selected': draft.ipv6_mode === 'dual' ? 'selected' : null }, 'Dual-Stack (IPv4 + IPv6)')
	]);
	ipv6Sel.addEventListener('change', function() { draft.ipv6_mode = ipv6Sel.value; });

	var remoteDnsIn = E('input', {
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'style': 'flex:1 1 240px;',
		'placeholder': 'https://1.1.1.1/dns-query',
		'value': draft.remote_dns
	});
	remoteDnsIn.addEventListener('input', function() { draft.remote_dns = remoteDnsIn.value; });

	var localDnsIn = E('input', {
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'style': 'flex:1 1 240px;',
		'placeholder': 'udp://192.168.1.1',
		'value': draft.local_dns
	});
	localDnsIn.addEventListener('input', function() { draft.local_dns = localDnsIn.value; });

	var bootDnsIn = E('input', {
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'style': 'flex:1 1 240px;',
		'placeholder': '1.1.1.1',
		'value': draft.bootstrap_dns
	});
	bootDnsIn.addEventListener('input', function() { draft.bootstrap_dns = bootDnsIn.value; });

	var cronIn = E('input', {
		'type': 'text',
		'id': 'sm-proxy-auto-update-cron',
		'data-focus-key': 'proxy-auto-update-cron',
		'class': 'obs-inp obs-px-input obs-px-mono',
		'placeholder': '0 4 * * *',
		'aria-describedby': 'sm-proxy-auto-update-cron-error',
		'value': draft.auto_update_cron
	});
	var cronError = E('div', { 'id': 'sm-proxy-auto-update-cron-error', 'class': 'obs-px-field-error', 'role': 'alert', 'hidden': 'hidden' });
	cronIn.addEventListener('input', function() {
		draft.auto_update_cron = cronIn.value;
		if (cronIn.getAttribute('aria-invalid') === 'true')
			setCoreFieldError(cronIn, cronError, isValidCron(draft.auto_update_cron) ? '' : 'Оставьте пустым или укажите cron-выражение из 5 полей, например 0 4 * * *.');
	});

	function validateCoreSettings(focusFirst) {
		var firstInvalid = null;
		[
			{ input: clashListenIn, error: clashListenError, valid: isValidHostPort(draft.clash_api_listen), message: 'Укажите адрес в формате host:port; порт должен быть от 1 до 65535.' },
			{ input: tproxyPortIn, error: tproxyPortError, valid: isValidTcpPort(draft.tproxy_port), message: 'Укажите целый порт от 1 до 65535.' },
			{ input: fakeipRangeIn, error: fakeipRangeError, valid: isValidIPv4Cidr(draft.fakeip_range), message: 'Укажите корректную IPv4-подсеть в формате CIDR, например 198.18.0.0/15.' },
			{ input: cronIn, error: cronError, valid: isValidCron(draft.auto_update_cron), message: 'Оставьте пустым или укажите cron-выражение из 5 полей, например 0 4 * * *.' }
		].forEach(function(check) {
			setCoreFieldError(check.input, check.error, check.valid ? '' : check.message);
			if (!check.valid && !firstInvalid) firstInvalid = check.input;
		});
		if (firstInvalid && focusFirst) firstInvalid.focus();
		return !firstInvalid;
	}

	function makeFlagRow(key, title, desc) {
		return makeSettingRow(title, desc, makeSwitchBtn({
			checked: draft[key] === '1',
			onLabel: 'Вкл',
			offLabel: 'Выкл',
			onChange: function(next) { draft[key] = next ? '1' : '0'; }
		}));
	}

	var dnsPanel = E('div', { 'class': 'obs-panel' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('span', { 'class': 'obs-label' }, 'Split-DNS, Защита от утечек и Автоматизация')
		]),
		makeSettingRow(
			'Режим DNS (Split-DNS)',
			'FakeIP ускоряет резолв и исключает утечки; Real-IP отдаёт клиентам настоящие IP-адреса.',
			dnsModeSel
		),
		makeSettingRow(
			'Диапазон FakeIP',
			'CIDR-подсеть для выдачи виртуальных IP в режиме FakeIP (по умолчанию 198.18.0.0/15).',
			wrapCoreControl(fakeipRangeIn, fakeipRangeError)
		),
		makeSettingRow(
			'Политика IPv6',
			'Поведение DNS и маршрутизации для AAAA / IPv6 соединений.',
			ipv6Sel
		),
		makeSettingRow(
			'Удалённый DNS через прокси (DoH / DoT / UDP)',
			'Используется для доменов, направляемых через прокси-секции.',
			buildDnsInputWithPreset(draft, 'remote_dns', remoteDnsIn),
			{ stacked: true }
		),
		makeSettingRow(
			'Локальный / РФ DNS (Direct)',
			'Используется для прямых и российских доменов без проксирования.',
			buildDnsInputWithPreset(draft, 'local_dns', localDnsIn),
			{ stacked: true }
		),
		makeSettingRow(
			'Bootstrap DNS (только IP)',
			'IP-адрес DNS-сервера для первоначального резолва адресов самих прокси-серверов и DoH-хостов.',
			buildDnsInputWithPreset(draft, 'bootstrap_dns', bootDnsIn),
			{ stacked: true }
		),
		makeSettingRow(
			'Расписание автообновления списков (Cron)',
			'5-полевое cron-выражение обновления подписок и Geo-баз (например 0 4 * * *).',
			wrapCoreControl(cronIn, cronError)
		),
		makeFlagRow('dns_hijack', 'Перехват LAN DNS :53 (DNS Hijack)', 'Перенаправляет клиентские UDP/TCP запросы на порт 53 в локальный Split-DNS контур роутера.'),
		makeFlagRow('block_doh', 'Блокировать внешний DoH клиентов', 'Блокирует известные публичные DoH-резолверы, чтобы устройства не обходили Split-DNS.'),
		makeFlagRow('block_quic_on_proxy', 'Отключать QUIC/HTTP3 на проксируемых доменах', 'Принудительно переводит браузеры с UDP/443 QUIC на TCP/TLS для стабильной маршрутизации.'),
		makeFlagRow('exclude_ru_default', 'Авто-исключение .ru / .рф / РФ IP в Direct', 'Автоматически направляет российские домены и IP-подсети напрямую в WAN.'),
		makeFlagRow('watchdog_enabled', 'Watchdog авто-перезапуска ядра', 'Контролирует работу процесса sing-box в observatory_d и перезапускает его при сбое.')
	]);
	container.appendChild(dnsPanel);

	// Action Bar + Preview + Backup + Panic Restore
	var saveGlobalBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn ghost',
		'click': function() {
			if (!validateCoreSettings(true)) return;
			saveGlobalBtn.disabled = true;
			truba_api.saveGlobal(draft).then(function(res) {
				saveGlobalBtn.disabled = false;
				if (!res || res.ok === false) {
					ui.addNotification(null, E('p', 'Ошибка сохранения настроек: ' + ((res && (res.error || res.message)) || 'некорректный ответ')), 'danger');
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
			if (state.trubaApplying || !validateCoreSettings(true)) return;
			state.trubaApplying = true;
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			truba_api.saveGlobal(draft).then(function(saveRes) {
				if (!saveRes || saveRes.ok === false) {
					throw new Error('Сохранение настроек не выполнено: ' + ((saveRes && (saveRes.error || saveRes.message)) || 'некорректный ответ saveGlobal'));
				}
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
	}, [icons.svg('search', { class: 'obs-inline-icon' }), 'Предпросмотр JSON / nftables']);

	var exportBtn = E('button', {
		'type': 'button',
		'class': 'obs-chip',
		'click': function() {
			truba_api.exportBackup().then(function(res) {
				if (!res || typeof res !== 'object' || res.ok === false) {
					throw new Error((res && (res.error || res.message)) || 'Сервер не вернул данные бэкапа');
				}
				var payload = (res.backup && typeof res.backup === 'object') ? res.backup : res;
				if (payload.schema !== 'truba_proxy_backup') {
					throw new Error('Некорректный формат бэкапа (отсутствует schema: truba_proxy_backup)');
				}
				var dataStr = JSON.stringify(payload, null, 2);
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
				ui.addNotification(null, E('p', 'Ошибка экспорта бэкапа: ' + (err ? err.message : '')), 'danger');
			});
		}
	}, [icons.svg('download', { size: 13, class: 'obs-inline-icon' }), 'Экспорт JSON бэкапа']);

	var importFileIn = E('input', {
		'type': 'file',
		'accept': '.json',
		'style': 'display:none;'
	});
	importFileIn.addEventListener('change', function() {
		var f = importFileIn.files && importFileIn.files[0];
		importFileIn.value = '';
		if (!f) return;
		var reader = new FileReader();
		reader.onload = function() {
			var parsed;
			try {
				parsed = JSON.parse(String(reader.result || '{}'));
			} catch (e) {
				ui.addNotification(null, E('p', 'Некорректный JSON файл бэкапа'), 'danger');
				return;
			}
			truba_api.importBackup(parsed).then(function(res) {
				if (!res || res.ok === false) {
					ui.addNotification(null, E('p', 'Ошибка импорта бэкапа: ' + ((res && (res.error || res.message)) || 'некорректный ответ')), 'danger');
					return;
				}
				ui.addNotification(null, E('p', 'Конфигурация truba-proxy успешно восстановлена из бэкапа'), 'info');
				if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
			}).catch(function(err) {
				ui.addNotification(null, E('p', 'Ошибка RPC importBackup: ' + (err ? err.message : '')), 'danger');
			});
		};
		reader.readAsText(f);
	});

	var importBtn = E('button', {
		'type': 'button',
		'class': 'obs-chip',
		'click': function() { importFileIn.click(); }
	}, [icons.svg('upload', { size: 13, class: 'obs-inline-icon' }), 'Импорт JSON бэкапа']);

	function doPanicRestore() {
		truba_api.restoreNativeInternet().then(function(res) {
			if (res && res.ok === false) {
				ui.addNotification(null, E('p', 'Ошибка аварийного сброса: ' + (res.error || res.message || '')), 'danger');
				return;
			}
			var acts = (res && Array.isArray(res.actions)) ? res.actions.join('; ') : 'Прямой доступ в интернет восстановлен';
			ui.addNotification(null, E('p', 'Аварийный сброс выполнен: ' + acts), 'warning');
			if (typeof h.fetchTrubaStatus === 'function') h.fetchTrubaStatus(true);
			if (typeof h.fetchProxyData === 'function') h.fetchProxyData(true);
		}).catch(function(err) {
			ui.addNotification(null, E('p', 'Ошибка restoreNativeInternet: ' + (err ? err.message : '')), 'danger');
		});
	}

	var panicBtn = ctx.renderConfirmBtn ? ctx.renderConfirmBtn({
		key: 'truba_panic_restore',
		label: 'Аварийный прямой WAN (Panic Restore)',
		promptText: 'Сбросить перехват и вернуть прямой WAN?',
		btnClass: 'obs-btn danger',
		title: 'Немедленно удалить таблицу inet truba_proxy, очистить ip rule 100..119, убрать dnsmasq drop-in и остановить ядро прокси (< 2 сек)',
		onConfirm: doPanicRestore
	}) : E('button', {
		'type': 'button',
		'class': 'obs-btn danger',
		'click': doPanicRestore
	}, [icons.svg('alert', { class: 'obs-inline-icon' }), 'Аварийный прямой WAN']);

	container.appendChild(E('div', { 'class': 'obs-panel' }, [
		E('div', { 'class': 'obs-set-actions-bar', 'style': 'justify-content:space-between;border-top:none;' }, [
			E('div', { 'class': 'obs-px-form-row' }, [
				saveGlobalBtn,
				applyBtn,
				previewBtn,
				exportBtn,
				importBtn,
				importFileIn
			]),
			E('div', { 'class': 'obs-px-form-row' }, [
				panicBtn
			])
		])
	]));

	// Preview Config Panel
	if (state.trubaPreviewOpen) {
		var pData = state.trubaPreviewData || {};
		var rawJson = pData.config_json != null ? pData.config_json
			: (pData.singbox_json != null ? pData.singbox_json
				: (pData.config != null ? pData.config : pData.json));
		var jsonStr = typeof rawJson === 'string'
			? rawJson
			: (rawJson != null ? JSON.stringify(rawJson, null, 2) : JSON.stringify(pData, null, 2));
		var nftStr = pData.nft || pData.nft_script || pData.nftables || '# Таблица inet truba_proxy';
		var dnsStr = pData.dns_conf || pData.dnsmasq_conf || pData.dnsmasq || '';
		var pErrors = Array.isArray(pData.errors) ? pData.errors : (pData.error ? [pData.error] : []);
		var pWarnings = Array.isArray(pData.warnings) ? pData.warnings : [];

		container.appendChild(E('div', { 'class': 'obs-panel' }, utils.notNull([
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
				? E('div', { 'class': 'obs-px-empty' }, 'Генерация предпросмотра...')
				: E('div', { 'class': 'obs-panel-body' }, utils.notNull([
					pErrors.length ? E('div', { 'class': 'obs-px-banner crit' }, [
						E('span', { 'class': 'obs-pill crit' }, 'ERROR'),
						E('span', {}, pErrors.join('; '))
					]) : null,
					pWarnings.length ? E('div', { 'class': 'obs-px-banner warn' }, [
						E('span', { 'class': 'obs-pill warn' }, 'WARN'),
						E('span', {}, pWarnings.join('; '))
					]) : null,
					E('div', { 'class': 'obs-px-grid-2' }, [
						E('div', { 'class': 'obs-px-field' }, [
							E('div', { 'class': 'obs-px-field-label' }, '/tmp/truba_proxy/config.json'),
							E('pre', {
								'class': 'obs-mono',
								'style': 'margin:0;padding:10px;background:var(--obs-bg0);border-radius:6px;font-size:11px;max-height:380px;overflow:auto;'
							}, jsonStr)
						]),
						E('div', { 'class': 'obs-px-field' }, utils.notNull([
							E('div', { 'class': 'obs-px-field-label' }, '/tmp/truba_proxy/truba_proxy.nft (маска 0x000000ff)'),
							E('pre', {
								'class': 'obs-mono',
								'style': 'margin:0;padding:10px;background:var(--obs-bg0);border-radius:6px;font-size:11px;max-height:240px;overflow:auto;'
							}, nftStr),
							dnsStr ? E('div', { 'class': 'obs-px-field' }, [
								E('div', { 'class': 'obs-px-field-label' }, 'dnsmasq Split-DNS drop-in'),
								E('pre', {
									'class': 'obs-mono',
									'style': 'margin:0;padding:10px;background:var(--obs-bg0);border-radius:6px;font-size:11px;max-height:130px;overflow:auto;'
								}, dnsStr)
							]) : null
						]))
					])
				]))
		])));
	}

	return container;
}

return baseclass.extend({
	buildProxyDevicesPanel: buildProxyDevicesPanel,
	buildProxyCoreSettingsPanel: buildProxyCoreSettingsPanel
});
