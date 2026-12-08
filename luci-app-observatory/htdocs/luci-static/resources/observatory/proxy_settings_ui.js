'use strict';
'require baseclass';
'require dom';
'require ui';
'require observatory.api as api';
'require observatory.truba_api as truba_api';
'require observatory.utils as utils';
'require observatory.icons as icons';
'require observatory.proxy_geo_ui as proxy_geo_ui';
'require observatory.proxy_panels as proxy_panels';

var BUSY_BTN_BG = 'color-mix(in srgb, var(--obs-amber, #f59e0b) 28%, var(--obs-bg2))';
var BUSY_BTN_COLOR = 'var(--obs-amber, #f59e0b)';
var BUSY_BTN_STYLE = 'background:' + BUSY_BTN_BG + ';border-color:' + BUSY_BTN_COLOR + ';color:' + BUSY_BTN_COLOR + ';';

function setBusyBtnState(btn, busy) {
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

function configFlagEnabled(value) {
	return !(value === false || value === 0 || value === '0' || value === 'false' || value === 'off');
}

function setSwitchState(btn, checked, onLabel, offLabel) {
	if (!btn) return;
	var on = !!checked;
	btn._smChecked = on;
	btn.setAttribute('aria-pressed', on ? 'true' : 'false');
	btn.setAttribute('aria-label', on ? (onLabel || 'Вкл') : (offLabel || 'Выкл'));
}

function makeSwitchBtn(opts) {
	opts = opts || {};
	var onLabel = opts.onLabel || 'Вкл';
	var offLabel = opts.offLabel || 'Выкл';
	var attrs = {
		'type': 'button',
		'class': 'xui-switch',
		'aria-pressed': opts.checked ? 'true' : 'false',
		'aria-label': opts.checked ? onLabel : offLabel
	};
	if (opts.id) attrs.id = opts.id;
	if (opts.title) attrs.title = opts.title;
	if (opts.disabled) attrs.disabled = 'disabled';
	var btn = E('button', attrs);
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

function makeSettingRow(title, desc, controlEl, settingKey) {
	return E('div', {
		'class': 'xui-form-row',
		'data-setting-key': settingKey || null
	}, [
		E('label', { 'class': 'xui-form-label' }, title),
		E('div', { 'class': 'xui-form-ctrl' }, utils.notNull([
			E('div', { 'class': 'obs-set-input-row', 'style': 'flex:1 1 220px;min-width:0;' }, Array.isArray(controlEl) ? controlEl : [controlEl]),
			desc ? E('div', { 'class': 'obs-set-desc', 'style': 'flex:1 1 100%;' }, desc) : null
		]))
	]);
}

function buildSettingsCollapse(ctx, id, title, content, expanded, meta, cardKeys) {
	var sectionsState = ctx.state.proxySettingsSections || {};
	ctx.state.proxySettingsSections = sectionsState;
	var open = sectionsState[id] != null ? !!sectionsState[id] : expanded !== false;
	var body = E('div', { 'class': 'xui-collapse-body', 'hidden': open ? null : 'hidden' });
	if (Array.isArray(content)) content.forEach(function(el) { if (el) body.appendChild(el); });
	else if (content) body.appendChild(content);
	var dirtyBadge = E('span', { 'class': 'xui-dirty-badge', 'hidden': 'hidden' });
	var head = E('button', {
		'type': 'button',
		'class': 'xui-collapse-head',
		'aria-expanded': open ? 'true' : 'false',
		'aria-controls': 'sm-settings-' + id,
		'data-card-keys': Array.isArray(cardKeys) && cardKeys.length ? cardKeys.join(',') : null,
		'click': function() {
			open = !open;
			sectionsState[id] = open;
			body.hidden = !open;
			head.setAttribute('aria-expanded', open ? 'true' : 'false');
			var marker = head.querySelector('.xui-collapse-marker');
			if (marker) marker.textContent = open ? '▴' : '▾';
		}
	}, [
		E('span', {}, title),
		E('span', { 'class': 'xui-toolbar-right' }, utils.notNull([
			dirtyBadge,
			meta ? E('span', { 'class': 'xui-tag muted' }, meta) : null,
			E('span', { 'class': 'xui-collapse-marker', 'aria-hidden': 'true' }, open ? '▴' : '▾')
		]))
	]);
	body.id = 'sm-settings-' + id;
	return E('div', { 'class': 'xui-collapse' }, [head, body]);
}

function cloneGlobalDraft(src) {
	var out = {};
	if (!src || typeof src !== 'object') return out;
	Object.keys(src).forEach(function(k) {
		var v = src[k];
		out[k] = Array.isArray(v) ? v.slice() : v;
	});
	return out;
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

function isValidGoMemLimit(value) {
	var s = String(value == null ? '' : value).trim();
	if (!s) return true;
	var low = s.toLowerCase();
	if (low === 'auto' || low === 'off' || low === 'none' || low === '0') return true;
	return /^[1-9]\d{0,3}(KiB|MiB|GiB|KB|MB|GB|B)$/.test(s);
}

function geoStorageMetaLabel(mode) {
	if (mode === 'tmp') return 'RAM tmpfs';
	if (mode === 'custom') return 'Custom (0 RAM для .dat)';
	return 'Flash (0 RAM для .dat)';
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
		'class': 'xui-select obs-inp obs-set-select',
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

function asStringArray(val, fallback) {
	var arr;
	if (Array.isArray(val))
		arr = val.map(function(x) { return String(x == null ? '' : x).trim(); }).filter(Boolean);
	else if (val == null || val === '')
		arr = [];
	else
		arr = String(val).split(/[\n,;\s]+/).map(function(x) { return x.trim(); }).filter(Boolean);
	if (!arr.length && Array.isArray(fallback)) return fallback.slice();
	return arr;
}

function openConfigPreviewModal() {
	var body = E('div', { 'class': 'xui-modal-body' }, E('div', { 'class': 'xui-alert info' }, 'Генерация предпросмотра…'));
	var backdrop = null;
	function close() {
		if (backdrop && backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
		document.removeEventListener('keydown', onKey);
	}
	function onKey(ev) { if (ev.key === 'Escape') close(); }
	var modal = E('div', { 'class': 'xui-modal wide', 'role': 'dialog', 'aria-modal': 'true', 'aria-label': 'Предпросмотр конфигурации' }, [
		E('div', { 'class': 'xui-modal-head' }, [
			E('span', {}, 'Предпросмотр sing-box / nftables'),
			E('button', { 'type': 'button', 'class': 'xui-icon-btn', 'aria-label': 'Закрыть', 'click': close }, icons.svg('close', { size: 15 }))
		]),
		body,
		E('div', { 'class': 'xui-modal-foot' }, [
			E('span', { 'class': 'obs-px-field-hint' }, 'Предпросмотр не изменяет конфигурацию'),
			E('button', { 'type': 'button', 'class': 'xui-btn', 'click': close }, 'Закрыть')
		])
	]);
	backdrop = E('div', { 'class': 'xui-modal-backdrop', 'click': function(ev) { if (ev.target === ev.currentTarget) close(); } }, modal);
	applyThemeToBackdrop(backdrop);
	document.addEventListener('keydown', onKey);
	document.body.appendChild(backdrop);
	truba_api.previewConfig().then(function(res) {
		var data = res || { ok: false, error: 'Пустой ответ previewConfig' };
		var rawJson = data.config_json != null ? data.config_json : (data.singbox_json != null ? data.singbox_json : (data.config != null ? data.config : data.json));
		var jsonStr = typeof rawJson === 'string' ? rawJson : JSON.stringify(rawJson != null ? rawJson : data, null, 2);
		var nftStr = data.nft || data.nft_script || data.nftables || '# Таблица inet truba_proxy';
		var dnsStr = data.dns_conf || data.dnsmasq_conf || data.dnsmasq || '';
		var errors = Array.isArray(data.errors) ? data.errors : (data.error ? [data.error] : []);
		var warnings = Array.isArray(data.warnings) ? data.warnings : [];
		body.innerHTML = '';
		errors.forEach(function(msg) { body.appendChild(E('div', { 'class': 'xui-alert err' }, String(msg))); });
		warnings.forEach(function(msg) { body.appendChild(E('div', { 'class': 'xui-alert warn' }, String(msg))); });
		body.appendChild(E('div', { 'class': 'xui-settings-grid' }, [
			E('div', {}, [
				E('div', { 'class': 'obs-px-field-label' }, '/tmp/truba_proxy/config.json'),
				E('pre', { 'class': 'obs-mono obs-px-code-block', 'style': 'max-height:55vh;overflow:auto;' }, jsonStr)
			]),
			E('div', {}, utils.notNull([
				E('div', { 'class': 'obs-px-field-label' }, '/tmp/truba_proxy/truba_proxy.nft'),
				E('pre', { 'class': 'obs-mono obs-px-code-block', 'style': 'max-height:38vh;overflow:auto;' }, nftStr),
				dnsStr ? E('div', { 'class': 'obs-px-field-label' }, 'dnsmasq Split-DNS drop-in') : null,
				dnsStr ? E('pre', { 'class': 'obs-mono obs-px-code-block', 'style': 'max-height:20vh;overflow:auto;' }, dnsStr) : null
			]))
		]));
	}).catch(function(err) {
		body.innerHTML = '';
		body.appendChild(E('div', { 'class': 'xui-alert err' }, 'Ошибка предпросмотра: ' + (err ? err.message : '')));
	});
}

function buildPolicyChoices(outbounds) {
	return truba_api.buildClientPolicyChoices(outbounds);
}

function encodePolicyValue(pol) {
	return truba_api.encodeClientPolicyValue(pol);
}

function decodePolicyValue(val) {
	return truba_api.decodeClientPolicyValue(val);
}

function renderPolicyBadge(pol, outbounds) {
	var desc = truba_api.describeClientPolicy(pol, outbounds);
	return E('span', { 'class': 'xui-tag ' + desc.tagClass }, desc.label);
}

function buildProxyDevicesPanel(ctx, helpers) {
	var h = helpers || {};
	var state = ctx.state || {};

	if (!state.trubaConfig && !state.trubaConfigLoading && typeof h.fetchTrubaConfig === 'function')
		h.fetchTrubaConfig(false);

	var cfg = state.trubaConfig || {};
	var outbounds = Array.isArray(cfg.outbounds) ? cfg.outbounds : [];
	var policies = Array.isArray(cfg.client_policies) ? cfg.client_policies : [];
	var snapClients = (state.snapshot && Array.isArray(state.snapshot.clients)) ? state.snapshot.clients : [];

	var policyByTarget = {};
	policies.forEach(function(p) {
		if (!p || !p.target) return;
		policyByTarget[String(p.target).toLowerCase()] = p;
	});

	var policyOpts = buildPolicyChoices(outbounds);

	function applyClientPolicy(targetStr, commentStr, encodedVal, existingPol, opts) {
		opts = opts || {};
		var dec = decodePolicyValue(encodedVal);
		var existingId = existingPol && (existingPol.id || existingPol['.name']);
		if (dec.mode === 'default') {
			if (!existingId) return;
			truba_api.deleteClientPolicy(existingId).then(function(res) {
				if (!res || res.ok !== true) {
					ui.addNotification(null, E('p', 'Ошибка сброса политики: ' + ((res && (res.error || res.message)) || 'некорректный ответ')), 'danger');
					return;
				}
				ui.addNotification(null, E('p', 'Политика для ' + targetStr + ' сброшена («По секциям»)'), 'info');
				if (typeof opts.onSaved === 'function') opts.onSaved(null);
				if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true, { forceRender: !!opts.forceRender });
			}).catch(function(err) {
				ui.addNotification(null, E('p', 'Ошибка RPC deleteClientPolicy: ' + (err ? err.message : '')), 'danger');
			});
			return;
		}
		truba_api.saveClientPolicy({
			id: existingId || undefined,
			target: targetStr,
			mode: dec.mode,
			outbound_ref: dec.outbound_ref || '',
			comment: commentStr || ''
		}).then(function(res) {
			if (!res || res.ok !== true) {
				ui.addNotification(null, E('p', 'Ошибка сохранения политики устройства: ' + ((res && (res.error || res.message)) || 'некорректный ответ')), 'danger');
				return;
			}
			ui.addNotification(null, E('p', 'Политика маршрутизации для ' + (commentStr || targetStr) + ' обновлена'), 'info');
			if (typeof opts.onSaved === 'function') opts.onSaved({
				id: (res && res.id) || existingId || '',
				target: targetStr,
				mode: dec.mode,
				outbound_ref: dec.outbound_ref || '',
				comment: commentStr || ''
			});
			if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true, { forceRender: !!opts.forceRender });
		}).catch(function(err) {
			ui.addNotification(null, E('p', 'Ошибка RPC saveClientPolicy: ' + (err ? err.message : '')), 'danger');
		});
	}

	var clientsCountBadge = E('span', { 'id': 'sm-proxy-devices-count', 'class': 'xui-tag count' }, '0');
	var clientsTbody = E('tbody', { 'id': 'sm-proxy-devices-tbody' });

	function renderClientTableRows() {
		var curFilterMode = state.trubaDevicesFilterMode === 'custom' ? 'custom' : 'all';
		var q = String(state.trubaDevicesSearch || '').trim().toLowerCase();
		var filteredClients = snapClients.filter(function(cl) {
			if (!cl || !cl.ip) return false;
			var ipL = String(cl.ip || '').toLowerCase();
			var macL = String(cl.mac || '').toLowerCase();
			var hasPol = !!(policyByTarget[ipL] || (macL && policyByTarget[macL]));
			if (curFilterMode === 'custom' && !hasPol) return false;
			if (!q) return true;
			var hay = [cl.hostname, cl.name, cl.ip, cl.mac, cl.iface].join(' ').toLowerCase();
			return hay.indexOf(q) >= 0;
		});

		clientsCountBadge.textContent = String(filteredClients.length);
		clientsTbody.innerHTML = '';

		if (!filteredClients.length) {
			clientsTbody.appendChild(E('tr', {}, E('td', { 'colspan': '5' }, E('div', { 'class': 'xui-empty' },
				snapClients.length ? 'Устройства по текущему фильтру не найдены' : 'Список активных LAN/Wi-Fi клиентов пуст — вы можете добавить политику по IP/MAC/CIDR вручную ниже.'))));
			return;
		}

		filteredClients.forEach(function(cl) {
			var ip = String(cl.ip || '');
			var mac = String(cl.mac || '').toUpperCase();
			var name = cl.hostname || cl.name || ip;
			var matchedPol = policyByTarget[ip.toLowerCase()] || (mac ? policyByTarget[mac.toLowerCase()] : null) || null;
			var curVal = encodePolicyValue(matchedPol);

			var modeCell = E('td', { 'data-label': 'Текущий режим' }, renderPolicyBadge(matchedPol, outbounds));
			var rowChoices = policyOpts.slice();
			if (curVal && curVal !== 'default' && !rowChoices.some(function(o) { return o.value === curVal; })) {
				rowChoices.push({ value: curVal, label: truba_api.describeClientPolicy(matchedPol, outbounds).label });
			}

			var polSel = E('select', { 'class': 'xui-select obs-inp', 'style': 'min-width:210px;width:100%;' }, rowChoices.map(function(o) {
				return E('option', {
					'value': o.value,
					'selected': o.value === curVal ? 'selected' : null
				}, o.label);
			}));
			polSel.addEventListener('change', function() {
				var targetToSave = (matchedPol && matchedPol.target) ? matchedPol.target : ip;
				applyClientPolicy(targetToSave, name, polSel.value, matchedPol, {
					forceRender: false,
					onSaved: function(savedPol) {
						matchedPol = savedPol;
						if (savedPol) policyByTarget[String(targetToSave).toLowerCase()] = savedPol;
						else delete policyByTarget[String(targetToSave).toLowerCase()];
						modeCell.replaceChildren(renderPolicyBadge(savedPol, outbounds));
					}
				});
			});

			clientsTbody.appendChild(E('tr', {}, [
				E('td', { 'data-label': 'Устройство' }, E('div', { 'class': 'xui-node-meta' }, utils.notNull([
					E('strong', {}, name),
					cl.iface ? E('span', { 'class': 'xui-tag muted' }, cl.iface) : null
				]))),
				E('td', { 'data-label': 'IP-адрес' }, E('span', { 'class': 'xui-tag addr' }, ip)),
				E('td', { 'class': 'obs-mono sm-text-muted', 'data-label': 'MAC' }, mac || '—'),
				modeCell,
				E('td', { 'data-label': 'Политика маршрутизации' }, polSel)
			]));
		});
	}

	var filterMode = state.trubaDevicesFilterMode === 'custom' ? 'custom' : 'all';
	var filterSeg = E('div', { 'class': 'xui-seg', 'role': 'group', 'aria-label': 'Фильтр устройств' }, [
		{ id: 'all', label: 'Все' },
		{ id: 'custom', label: 'С политикой' }
	].map(function(m) {
		return E('button', {
			'type': 'button',
			'class': 'xui-seg-btn' + (filterMode === m.id ? ' active' : ''),
			'aria-pressed': filterMode === m.id ? 'true' : 'false',
			'click': function(ev) {
				state.trubaDevicesFilterMode = m.id;
				var btns = filterSeg.querySelectorAll('button');
				for (var bi = 0; bi < btns.length; bi++) {
					var isAct = btns[bi] === ev.currentTarget;
					btns[bi].classList.toggle('active', isAct);
					btns[bi].setAttribute('aria-pressed', isAct ? 'true' : 'false');
				}
				renderClientTableRows();
			}
		}, m.label);
	}));

	var searchIn = E('input', {
		'id': 'sm-truba-devices-search',
		'data-focus-key': 'truba-devices-search',
		'type': 'search',
		'class': 'xui-inp obs-inp',
		'style': 'width:250px;max-width:100%;',
		'placeholder': 'Поиск по имени, IP, MAC...',
		'value': state.trubaDevicesSearch || ''
	});
	searchIn.addEventListener('input', function() {
		state.trubaDevicesSearch = searchIn.value;
		renderClientTableRows();
	});

	renderClientTableRows();

	// Manual IP / MAC / CIDR policy creator
	var manTargetIn = E('input', {
		'type': 'text',
		'class': 'xui-inp obs-inp obs-mono',
		'style': 'flex:1 1 220px;min-width:180px;',
		'placeholder': 'IP, MAC или CIDR (напр. 192.168.1.50, 192.168.10.0/24)',
		'value': state.trubaManPolTarget || ''
	});
	manTargetIn.addEventListener('input', function() { state.trubaManPolTarget = manTargetIn.value; });

	var manCommentIn = E('input', {
		'type': 'text',
		'class': 'xui-inp obs-inp',
		'style': 'flex:1 1 160px;min-width:140px;',
		'placeholder': 'Комментарий (напр. Apple TV)',
		'value': state.trubaManPolComment || ''
	});
	manCommentIn.addEventListener('input', function() { state.trubaManPolComment = manCommentIn.value; });

	var manPolSel = E('select', { 'class': 'xui-select obs-inp', 'style': 'min-width:210px;' }, policyOpts.filter(function(o) { return o.value !== 'default'; }).map(function(o) {
		return E('option', {
			'value': o.value,
			'selected': state.trubaManPolVal === o.value ? 'selected' : null
		}, o.label);
	}));
	manPolSel.addEventListener('change', function() { state.trubaManPolVal = manPolSel.value; });

	var addManPolBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn primary',
		'click': function() {
			var tgt = String(state.trubaManPolTarget || '').trim();
			if (!tgt) {
				ui.addNotification(null, E('p', 'Укажите IP, MAC или подсеть CIDR клиента'), 'warning');
				manTargetIn.focus();
				return;
			}
			var val = manPolSel.value || 'direct';
			applyClientPolicy(tgt, String(state.trubaManPolComment || '').trim(), val, policyByTarget[tgt.toLowerCase()], { forceRender: true });
			state.trubaManPolTarget = '';
			state.trubaManPolComment = '';
		}
	}, [icons.svg('plus', { size: 14, class: 'obs-inline-icon' }), 'Сохранить политику']);

	var savedPolRows = policies.map(function(p) {
		var pid = p.id || p['.name'] || '';

		function doDeletePol() {
			truba_api.deleteClientPolicy(pid).then(function(res) {
				if (!res || res.ok !== true) {
					ui.addNotification(null, E('p', 'Ошибка удаления политики: ' + ((res && (res.error || res.message)) || 'некорректный ответ')), 'danger');
					return;
				}
				ui.addNotification(null, E('p', 'Политика клиента удалена'), 'info');
				if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true, { forceRender: true });
			}).catch(function(err) {
				ui.addNotification(null, E('p', 'Ошибка RPC deleteClientPolicy: ' + (err ? err.message : '')), 'danger');
			});
		}

		var delBtn = ctx.renderConfirmBtn ? ctx.renderConfirmBtn({
			key: 'del_cp_' + pid,
			label: 'Удалить',
			promptText: 'Удалить?',
			btnClass: 'xui-btn sm danger',
			onConfirm: doDeletePol
		}) : E('button', {
			'type': 'button',
			'class': 'xui-btn sm danger',
			'click': doDeletePol
		}, [icons.svg('trash', { size: 13, class: 'obs-inline-icon' }), 'Удалить']);

		return E('tr', {}, [
			E('td', { 'data-label': 'IP / MAC / CIDR' }, E('span', { 'class': 'xui-tag addr' }, p.target || '—')),
			E('td', { 'data-label': 'Комментарий' }, p.comment || '—'),
			E('td', { 'data-label': 'Режим' }, renderPolicyBadge(p, outbounds)),
			E('td', { 'data-label': 'Действие' }, delBtn)
		]);
	});

	var container = E('div', {
		'id': 'sm-proxy-devices-panel',
		'class': 'xui-wrap'
	});

	container.appendChild(E('section', { 'class': 'xui-card' }, [
		E('div', { 'class': 'xui-card-head' }, [
			E('div', { 'class': 'xui-toolbar-left' }, [
				E('span', {}, 'Устройства сети (LAN / Wi-Fi / VPN)'),
				clientsCountBadge
			]),
			E('div', { 'class': 'xui-toolbar-right' }, [filterSeg, searchIn])
		]),
		E('div', { 'class': 'xui-table-wrap' }, [
			E('table', { 'class': 'xui-table' }, [
				E('thead', {}, E('tr', {}, [
					E('th', {}, 'Устройство'),
					E('th', {}, 'IP-адрес'),
					E('th', {}, 'MAC'),
					E('th', {}, 'Текущий режим'),
					E('th', {}, 'Политика маршрутизации')
				])),
				clientsTbody
			])
		])
	]));

	container.appendChild(E('section', { 'class': 'xui-card' }, utils.notNull([
		E('div', { 'class': 'xui-card-head' }, [
			E('div', { 'class': 'xui-toolbar-left' }, [
				E('span', {}, 'Ручные правила клиентов (IP / MAC / CIDR)'),
				E('span', { 'class': 'xui-tag count' }, String(policies.length))
			])
		]),
		E('div', { 'class': 'xui-card-body' }, [
			E('div', { 'class': 'xui-toolbar' }, [
				manTargetIn,
				manCommentIn,
				manPolSel,
				addManPolBtn
			])
		]),
		savedPolRows.length ? E('div', { 'class': 'xui-table-wrap' }, [
			E('table', { 'class': 'xui-table' }, [
				E('thead', {}, E('tr', {}, [
					E('th', {}, 'IP / MAC / CIDR'),
					E('th', {}, 'Комментарий'),
					E('th', {}, 'Режим'),
					E('th', {}, 'Действие')
				])),
				E('tbody', {}, savedPolRows)
			])
		]) : E('div', { 'class': 'xui-empty' }, 'Нет сохранённых ручных политик клиентов.')
	])));

	return container;
}

function buildSetupWizardEl(ctx, helpers) {
	var h = helpers || {};
	var state = ctx.state || {};

	var uriIn = E('input', {
		'type': 'text',
		'class': 'xui-inp obs-inp obs-mono',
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

	var chipsHost = E('div', { 'class': 'xui-node-meta' });
	function renderWizChips() {
		chipsHost.innerHTML = '';
		presetChoices.forEach(function(p) {
			var act = state.trubaWizPresets.indexOf(p.id) >= 0;
			chipsHost.appendChild(E('button', {
				'type': 'button',
				'class': 'xui-chip',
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
		'class': 'xui-btn primary',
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

	return E('section', { 'class': 'xui-card' }, utils.notNull([
		E('div', { 'class': 'xui-card-head' }, [
			E('div', { 'class': 'xui-toolbar-left' }, [
				E('span', {}, 'Мастер первичной настройки truba-proxy'),
				E('span', { 'class': 'xui-tag net' }, 'Быстрый старт')
			]),
			E('button', {
				'type': 'button',
				'class': 'xui-btn sm ghost',
				'click': function() {
					state.trubaWizCollapsed = !state.trubaWizCollapsed;
					if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
				}
			}, state.trubaWizCollapsed ? 'Развернуть мастер' : 'Свернуть')
		]),
		state.trubaWizCollapsed ? null : E('div', { 'class': 'xui-card-body xui-form' }, [
			E('div', { 'class': 'xui-card-sub' },
				'Вставьте ссылку вашего прокси-узла (VLESS/REALITY/XHTTP/Hysteria2) или подписки, отметьте сервисы для обхода, и мастер автоматически создаст узел, секцию маршрутизации и подготовит Managed-режим.'),
			E('div', { 'class': 'obs-px-field' }, [
				E('label', { 'class': 'obs-px-field-label' }, 'Шаг 1: Ссылка узла или URL подписки'),
				uriIn
			]),
			E('div', { 'class': 'obs-px-field' }, [
				E('label', { 'class': 'obs-px-field-label' }, 'Шаг 2: Сервисы для проксирования (РФ трафик пойдёт напрямую)'),
				chipsHost
			]),
			E('div', { 'class': 'xui-toolbar' }, [
				E('span', {}),
				runWizBtn
			])
		])
	]));
}

function buildProxyCoreSettingsPanel(ctx, helpers) {
	var h = helpers || {};
	var state = ctx.state || {};
	var hasTruba = state.trubaAvailable === true;
	var container = E('div', {
		'id': 'sm-proxy-core-settings-panel',
		'class': 'xui-wrap'
	});
	if (!hasTruba) {
		var detectError = (typeof truba_api.getLastDetectError === 'function') ? truba_api.getLastDetectError() : null;
		var aclIssue = detectError && String(detectError).indexOf('Access denied') >= 0;
		var retryBtn = E('button', {
			'type': 'button',
			'class': 'xui-btn sm',
			'click': function() {
				if (typeof h.retryTrubaDetection !== 'function') return;
				retryBtn.disabled = true;
				retryBtn.textContent = 'Проверка...';
				Promise.resolve(h.retryTrubaDetection()).then(function() {
					retryBtn.disabled = false;
					retryBtn.textContent = 'Проверить снова';
				});
			}
		}, 'Проверить снова');
		container.appendChild(E('div', { 'class': 'xui-alert warn' }, utils.notNull([
			E('div', {}, 'truba-proxy недоступен: пакет не установлен или RPC ещё не отвечает. Управление ядром, перехватом, Geofiles и DNS станет доступно после успешной проверки.'),
			E('div', { 'style': 'margin-top:6px;color:var(--obs-text3);' }, aclIssue
				? 'Сессия LuCI была создана до установки truba-proxy или до регистрации его RPC. Выйдите из LuCI и войдите снова, затем откройте эту страницу.'
				: 'Если установка только что завершилась, подождите несколько секунд — проверка также повторяется автоматически каждые 10 секунд.'),
			detectError ? E('div', { 'class': 'obs-mono', 'style': 'margin-top:6px;font-size:var(--obs-text-xs);word-break:break-word;' }, 'RPC: ' + detectError) : null,
			E('div', { 'style': 'margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;' }, utils.notNull([
				retryBtn,
				aclIssue ? E('a', { 'class': 'xui-btn sm', 'href': '/cgi-bin/luci/admin/logout' }, 'Выйти из LuCI') : null
			]))
		])));
		return container;
	}

	if (!state.trubaConfig && !state.trubaConfigLoading && typeof h.fetchTrubaConfig === 'function')
		h.fetchTrubaConfig(false);
	if (!state.trubaStatus && !state.trubaStatusLoading && typeof h.fetchTrubaStatus === 'function')
		h.fetchTrubaStatus(false);

	var cfg = state.trubaConfig || {};
	if (!Array.isArray(cfg.system_interfaces) && !state.trubaSysIfaces && !state.trubaSysIfacesLoading && typeof truba_api.getSystemInterfaces === 'function') {
		state.trubaSysIfacesLoading = true;
		truba_api.getSystemInterfaces().then(function(res) {
			state.trubaSysIfacesLoading = false;
			if (res && Array.isArray(res.interfaces)) state.trubaSysIfaces = res.interfaces;
			else if (Array.isArray(res)) state.trubaSysIfaces = res;
			else state.trubaSysIfaces = [];
			var isFocused = (typeof h.isFormControlFocused === 'function' && h.isFormControlFocused(container)) ||
				(ctx && typeof ctx.isFormControlFocused === 'function' && ctx.isFormControlFocused(container));
			var modalOpen = !!(ctx && typeof ctx.hasOpenModal === 'function' && ctx.hasOpenModal());
			if (!isFocused && !modalOpen && typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
		}).catch(function() {
			state.trubaSysIfacesLoading = false;
			state.trubaSysIfaces = [];
		});
	}

	var g = cfg.global || {};
	var st = state.trubaStatus || truba_api.getLastStatus() || {};
	var outs = Array.isArray(cfg.outbounds) ? cfg.outbounds : [];
	var subs = Array.isArray(cfg.subscriptions) ? cfg.subscriptions : [];
	var secs = Array.isArray(cfg.sections) ? cfg.sections : [];

	if (!state.trubaGlobalDraft || state.trubaGlobalDraftSyncSeq !== state.trubaConfigSeq) {
		state.trubaGlobalDraftSyncSeq = state.trubaConfigSeq;
		state.trubaGlobalDraft = {
			mode: 'managed',
			enabled: g.enabled !== '0' && g.enabled !== false && g.enabled !== 0 ? '1' : '0',
			engine: g.engine || 'auto',
			low_ram_mode: g.low_ram_mode || 'auto',
			gomemlimit: g.gomemlimit != null ? String(g.gomemlimit) : 'auto',
			source_ifaces: asStringArray(g.source_ifaces, ['br-lan']),
			wan_iface: String(g.wan_iface || ''),
			restart_on_wan_up: g.restart_on_wan_up !== '0' && g.restart_on_wan_up !== false && g.restart_on_wan_up !== 0 ? '1' : '0',
			skip_dnsmasq: (g.skip_dnsmasq === '1' || g.skip_dnsmasq === true || g.skip_dnsmasq === 1) ? '1' : '0',
			intercept_scope: g.intercept_scope === 'all' ? 'all' : 'selective',
			intercept_mode: g.intercept_mode || 'tproxy',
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
			geo_storage: g.geo_storage || 'flash',
			geo_custom_dir: g.geo_custom_dir || '',
			auto_update_enabled: configFlagEnabled(g.auto_update_enabled) ? '1' : '0',
			auto_update_geofiles: configFlagEnabled(g.auto_update_geofiles) ? '1' : '0',
			auto_update_rulesets: configFlagEnabled(g.auto_update_rulesets) ? '1' : '0',
			auto_update_subs: configFlagEnabled(g.auto_update_subs) ? '1' : '0',
			auto_update_cron: g.auto_update_cron || '0 4 * * *',
			github_mirror_mode: g.github_mirror_mode || 'auto',
			github_mirror_custom: g.github_mirror_custom || '',
			geo_update_outbound: g.geo_update_outbound || '',
			ru_direct_source: g.ru_direct_source || 'auto',
			catalog_default_source: g.catalog_default_source || 'auto',
			catalog_enabled_sources: Array.isArray(g.catalog_enabled_sources)
				? g.catalog_enabled_sources.filter(Boolean)
				: (g.catalog_enabled_sources ? String(g.catalog_enabled_sources).split(/[\s,]+/).filter(Boolean) : []),
			watchdog_enabled: g.watchdog_enabled !== '0' ? '1' : '0',
			router_traffic_mode: (g.router_traffic_mode === 'direct' || g.router_traffic_mode === 'proxy') ? g.router_traffic_mode : 'sections',
			router_traffic_outbound: String(g.router_traffic_outbound || ''),
			router_bypass_lan: g.router_bypass_lan !== '0' && g.router_bypass_lan !== false && g.router_bypass_lan !== 0 ? '1' : '0',
			router_bypass_ports: Array.isArray(g.router_bypass_ports) ? g.router_bypass_ports.join(', ') : String(g.router_bypass_ports || '')
		};
		state.trubaGlobalBaseline = cloneGlobalDraft(state.trubaGlobalDraft);
	}

	var draft = state.trubaGlobalDraft;
	if (!state.trubaGlobalBaseline) state.trubaGlobalBaseline = cloneGlobalDraft(draft);
	var baseline = state.trubaGlobalBaseline;
	if (!Array.isArray(draft.source_ifaces)) draft.source_ifaces = asStringArray(draft.source_ifaces, ['br-lan']);
	if (draft.intercept_scope !== 'all' && draft.intercept_scope !== 'selective') draft.intercept_scope = 'selective';
	if (draft.wan_iface == null) draft.wan_iface = '';
	if (!draft.router_traffic_mode) draft.router_traffic_mode = 'sections';
	if (draft.router_traffic_outbound == null) draft.router_traffic_outbound = '';
	if (draft.router_bypass_lan == null) draft.router_bypass_lan = '1';
	if (draft.router_bypass_ports == null) draft.router_bypass_ports = '';

	function normScalar(v) {
		if (v === true) return '1';
		if (v === false) return '0';
		return String(v == null ? '' : v).trim();
	}

	function isFieldDirty(key) {
		if (!key) return false;
		var cur = draft[key];
		var base = baseline[key];
		if (Array.isArray(cur) || Array.isArray(base)) {
			var a = asStringArray(cur).slice().sort();
			var b = asStringArray(base).slice().sort();
			if (a.length !== b.length) return true;
			for (var i = 0; i < a.length; i++) {
				if (a[i] !== b[i]) return true;
			}
			return false;
		}
		return normScalar(cur) !== normScalar(base);
	}

	function getDirtyKeys() {
		var keys = {};
		Object.keys(baseline).forEach(function(k) { keys[k] = true; });
		Object.keys(draft).forEach(function(k) { keys[k] = true; });
		return Object.keys(keys).filter(function(k) { return isFieldDirty(k); });
	}

	var footerStatusHost = E('div', { 'class': 'xui-toolbar-left' });

	function syncDirtyUi() {
		var dirtyKeys = getDirtyKeys();
		var dirtyCount = dirtyKeys.length;

		var rows = container.querySelectorAll('[data-setting-key]');
		for (var i = 0; i < rows.length; i++) {
			var row = rows[i];
			var rawKey = row.getAttribute('data-setting-key') || '';
			var rowKeys = rawKey.split(',').map(function(s) { return s.trim(); }).filter(Boolean);
			var dirty = rowKeys.some(isFieldDirty);
			if (dirty) row.setAttribute('data-dirty', 'true');
			else row.removeAttribute('data-dirty');
			row.classList.toggle('xui-field-dirty', dirty);
			var dot = row.querySelector('.xui-dirty-dot');
			if (dot) dot.hidden = !dirty;
		}

		var cards = container.querySelectorAll('[data-card-keys]');
		for (var j = 0; j < cards.length; j++) {
			var cardHead = cards[j];
			var cKeys = String(cardHead.getAttribute('data-card-keys') || '').split(',').map(function(s) { return s.trim(); }).filter(Boolean);
			var cCount = 0;
			for (var k = 0; k < cKeys.length; k++) {
				if (isFieldDirty(cKeys[k])) cCount++;
			}
			var badge = cardHead.querySelector('.xui-dirty-badge');
			if (badge) {
				if (cCount > 0) {
					badge.hidden = false;
					badge.replaceChildren(
						E('span', { 'class': 'xui-dirty-dot', 'aria-hidden': 'true' }),
						document.createTextNode(cCount + ' изм.')
					);
				} else {
					badge.hidden = true;
					badge.textContent = '';
				}
			}
		}

		footerStatusHost.innerHTML = '';
		if (dirtyCount > 0) {
			footerStatusHost.appendChild(E('span', { 'class': 'xui-dirty-badge' }, [
				E('span', { 'class': 'xui-dirty-dot', 'aria-hidden': 'true' }),
				'Изменено параметров: ' + dirtyCount
			]));
			footerStatusHost.appendChild(E('button', {
				'type': 'button',
				'class': 'xui-btn sm ghost',
				'title': 'Отменить все несохранённые изменения на странице Настройки',
				'click': function() {
					state.trubaGlobalDraft = cloneGlobalDraft(state.trubaGlobalBaseline);
					if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
				}
			}, 'Сбросить'));
		} else {
			footerStatusHost.appendChild(E('span', { 'class': 'obs-px-field-hint' }, 'Все изменения сохранены'));
		}
	}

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
		container.appendChild(E('div', { 'class': 'xui-alert warn', 'style': 'justify-content:space-between;align-items:center;flex-wrap:wrap;' }, [
			E('div', { 'style': 'flex:1 1 320px;min-width:0;' }, [
				E('div', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;margin-bottom:2px;' },
					'Обнаружены активные сторонние прокси-сервисы (' + conflicts.map(function(c) { return c.service; }).join(', ') + ')'),
				E('div', { 'style': 'font-size:var(--xui-text-xs);opacity:.9;' },
					'Перед включением Managed-режима truba-proxy рекомендуется остановить конкурирующий сервис, чтобы избежать конфликта портов TPROXY/TUN и таблиц nftables. Настройки стороннего сервиса не удаляются.')
			]),
			E('div', { 'class': 'xui-toolbar-right' }, conflicts.map(function(c) {
				return E('button', {
					'type': 'button',
					'class': 'xui-btn primary',
					'click': function(ev) {
						var btn = ev.currentTarget;
						if (btn) btn.disabled = true;
						truba_api.stopConflictingService(c.service).then(function(res) {
							if (btn) btn.disabled = false;
							if (!res || res.ok !== true) {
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

	// Interception & Engine controls
	var enabledSw = makeSwitchBtn({
		checked: draft.enabled === '1',
		onLabel: 'Активен',
		offLabel: 'Отключён',
		onChange: function(next) { draft.enabled = next ? '1' : '0'; syncDirtyUi(); }
	});

	var interceptSel = E('select', { 'class': 'xui-select obs-inp obs-set-select' }, [
		E('option', { 'value': 'tproxy', 'selected': draft.intercept_mode === 'tproxy' ? 'selected' : null }, 'TPROXY (nftables fwmark 0x1/0xff — минимум ОЗУ)'),
		E('option', { 'value': 'tun', 'selected': draft.intercept_mode === 'tun' ? 'selected' : null }, 'TUN (виртуальный интерфейс — TCP/UDP)')
	]);
	interceptSel.addEventListener('change', function() { draft.intercept_mode = interceptSel.value; syncDirtyUi(); });

	var tunIfaceIn = E('input', {
		'type': 'text',
		'class': 'xui-inp obs-inp obs-mono',
		'placeholder': 'singtun0',
		'value': draft.tun_iface
	});
	tunIfaceIn.addEventListener('input', function() { draft.tun_iface = tunIfaceIn.value; syncDirtyUi(); });

	var tunStackSel = E('select', { 'class': 'xui-select obs-inp obs-set-select' }, [
		E('option', { 'value': 'mixed', 'selected': draft.tun_stack === 'mixed' ? 'selected' : null }, 'mixed (system TCP + gVisor UDP)'),
		E('option', { 'value': 'system', 'selected': draft.tun_stack === 'system' ? 'selected' : null }, 'system (ядро Linux — меньше RAM)'),
		E('option', { 'value': 'gvisor', 'selected': draft.tun_stack === 'gvisor' ? 'selected' : null }, 'gvisor (userspace стек)')
	]);
	tunStackSel.addEventListener('change', function() { draft.tun_stack = tunStackSel.value; syncDirtyUi(); });

	var tproxyPortIn = E('input', {
		'type': 'number',
		'id': 'sm-proxy-tproxy-port',
		'data-focus-key': 'proxy-tproxy-port',
		'class': 'xui-inp obs-inp obs-mono',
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
		syncDirtyUi();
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
		'class': 'xui-select obs-inp obs-set-select'
	}, [
		E('option', { 'value': 'auto', 'selected': draft.engine === 'auto' ? 'selected' : null }, 'Автовыбор (extended / lx / podkop → sing-box)'),
		E('option', { 'value': 'sing-box-extended', 'selected': draft.engine === 'sing-box-extended' ? 'selected' : null }, engineOptionLabel('sing-box-extended', 'sing-box-extended full (XHTTP, REALITY, AWG, MASQUE)')),
		E('option', { 'value': 'sing-box-extended-lite', 'selected': draft.engine === 'sing-box-extended-lite' ? 'selected' : null }, engineOptionLabel('sing-box-extended-lite', 'extended-lite ELF (~45 МБ flash, XHTTP/AWG)')),
		E('option', { 'value': 'sing-box-extended-lite-upx', 'selected': draft.engine === 'sing-box-extended-lite-upx' ? 'selected' : null }, engineOptionLabel('sing-box-extended-lite-upx', 'extended-lite UPX (~10 МБ flash; +45 МБ RAM при старте)')),
		E('option', { 'value': 'sing-box-lx', 'selected': draft.engine === 'sing-box-lx' ? 'selected' : null }, engineOptionLabel('sing-box-lx', 'sing-box-lx full (XHTTP, AWG 3, MASQUE; ~80 МБ)')),
		E('option', { 'value': 'sing-box-lx-upx', 'selected': draft.engine === 'sing-box-lx-upx' ? 'selected' : null }, engineOptionLabel('sing-box-lx-upx', 'sing-box-lx UPX (~17 МБ; arm64/mipsle; +80 МБ RAM)')),
		E('option', { 'value': 'podkop-engine-full', 'selected': draft.engine === 'podkop-engine-full' ? 'selected' : null }, engineOptionLabel('podkop-engine-full', 'podkop-engine-full (все outbounds, NaiveProxy где доступен)')),
		E('option', { 'value': 'podkop-engine-slim', 'selected': draft.engine === 'podkop-engine-slim' ? 'selected' : null }, engineOptionLabel('podkop-engine-slim', 'podkop-engine slim (XHTTP; без VMess/Naive; пакет ~8 МБ)')),
		E('option', { 'value': 'sing-box', 'selected': draft.engine === 'sing-box' ? 'selected' : null }, engineOptionLabel('sing-box', 'Стоковый sing-box (OpenWrt packages, полный)')),
		E('option', { 'value': 'sing-box-tiny', 'selected': draft.engine === 'sing-box-tiny' ? 'selected' : null }, engineOptionLabel('sing-box-tiny', 'Стоковый sing-box-tiny (компактный, для роутеров с малым flash)'))
	]);
	var engineStatusPill = E('span', { 'class': 'xui-tag muted', 'role': 'status', 'aria-live': 'polite' });
	var engineInstallBtn = E('button', {
		'type': 'button',
		'id': 'sm-proxy-engine-install',
		'data-focus-key': 'proxy-engine-install',
		'class': 'xui-btn primary',
		'hidden': 'hidden'
	});

	function getInstallAction(selected) {
		var sel = String(selected || 'auto');
		if (sel === 'auto') {
			if (hasEngineInfo && engInfo.found)
				return { target: engVariant, reinstall: true };
			return { target: 'sing-box', reinstall: false };
		}
		if (hasEngineInfo && engInfo.found && sel === engVariant)
			return { target: sel, reinstall: true };
		return { target: sel, reinstall: false };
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
						var isFocused = (typeof h.isFormControlFocused === 'function' && h.isFormControlFocused(container)) ||
							(ctx && typeof ctx.isFormControlFocused === 'function' && ctx.isFormControlFocused(container));
						var modalOpen = !!(ctx && typeof ctx.hasOpenModal === 'function' && ctx.hasOpenModal());
						if (!isFocused && !modalOpen && typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
						else renderEngineStatus();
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
		var act = getInstallAction(selected);
		var target = act.target;
		var isReinstall = !!act.reinstall;
		var tone = 'muted';
		var text = 'Проверка движка на роутере…';

		if (installing) {
			var curStep = (state.trubaEngineInstall && state.trubaEngineInstall.step) || ('Установка ' + (target || selected) + '...');
			tone = 'net';
			text = curStep;
		} else if (hasEngineInfo && engInfo.found) {
			var installed = engVariant + (engVersionLabel ? ' ' + engVersionLabel : '') + (engPath ? ' (' + engPath + ')' : '');
			if (selected === 'auto') {
				tone = 'direct';
				text = 'Авто → ' + installed;
			} else if (selected === engVariant) {
				tone = 'direct';
				text = 'Установлен: ' + installed;
			} else {
				tone = 'warn';
				text = 'Не найден (сейчас: ' + engVariant + (engVersionLabel ? ' ' + engVersionLabel : '') + ')';
			}
		} else if (hasEngineInfo && engInfo.found === false) {
			tone = 'block';
			text = 'Движок не установлен на роутере';
		}

		engineStatusPill.className = 'xui-tag ' + tone;
		engineStatusPill.textContent = text;

		engineSel.disabled = installing;
		if (installing || target) {
			engineInstallBtn.hidden = false;
			engineInstallBtn.disabled = installing;
			engineInstallBtn.className = isReinstall && !installing ? 'xui-btn ghost' : 'xui-btn primary';
			engineInstallBtn.title = isReinstall
				? ('Переустановить пакет ' + target)
				: ('Установить пакет ' + target);
			dom.content(engineInstallBtn, installing
				? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Установка…']
				: (isReinstall
					? [icons.svg('refresh', { class: 'obs-inline-icon' }), 'Переустановить']
					: [icons.svg('download', { class: 'obs-inline-icon' }), 'Установить ' + target]));
		} else {
			engineInstallBtn.hidden = true;
			engineInstallBtn.disabled = false;
		}
	}

	engineInstallBtn.addEventListener('click', function() {
		var act = getInstallAction(draft.engine);
		var target = act.target;
		if (!target || state.trubaEngineInstalling) return;
		state.trubaEngineInstalling = true;
		state.trubaEngineInstall = { state: 'running', target: target, step: (act.reinstall ? 'Переустановка ' : 'Запуск установки ') + target + '...' };
		renderEngineStatus();
		truba_api.installEngine(target).then(function(res) {
			if (!res || res.ok !== true) {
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
		syncDirtyUi();
	});
	renderEngineStatus();

	var lowRamSel = E('select', { 'class': 'xui-select obs-inp obs-set-select' }, [
		E('option', { 'value': 'auto', 'selected': draft.low_ram_mode === 'auto' ? 'selected' : null }, 'Авто (включается при ОЗУ ≤ 128 МБ)'),
		E('option', { 'value': '1', 'selected': draft.low_ram_mode === '1' ? 'selected' : null }, 'Принудительно Вкл (TPROXY + GOGC=20)'),
		E('option', { 'value': '0', 'selected': draft.low_ram_mode === '0' ? 'selected' : null }, 'Выкл (стандартный профиль)')
	]);
	lowRamSel.addEventListener('change', function() { draft.low_ram_mode = lowRamSel.value; syncDirtyUi(); });

	var gomemIn = E('input', {
		'type': 'text',
		'id': 'sm-proxy-gomemlimit',
		'data-focus-key': 'proxy-gomemlimit',
		'class': 'xui-inp obs-inp obs-mono',
		'placeholder': 'auto / 64MiB / off',
		'aria-describedby': 'sm-proxy-gomemlimit-error',
		'value': draft.gomemlimit
	});
	var gomemError = E('div', { 'id': 'sm-proxy-gomemlimit-error', 'class': 'obs-px-field-error', 'role': 'alert', 'hidden': 'hidden' });
	var gomemPresets = ['auto', '32MiB', '64MiB', '128MiB', '256MiB', 'off'];
	var gomemPresetBtns = [];
	function syncGomemPresetChips() {
		var cur = String(draft.gomemlimit == null ? '' : draft.gomemlimit).trim();
		gomemPresetBtns.forEach(function(item) {
			var act = cur.toLowerCase() === item.val.toLowerCase() || (item.val === 'auto' && cur === '');
			item.btn.setAttribute('aria-pressed', act ? 'true' : 'false');
		});
	}
	var gomemChipsHost = E('div', { 'class': 'xui-node-meta', 'style': 'margin-top:6px;' }, gomemPresets.map(function(val) {
		var btn = E('button', {
			'type': 'button',
			'class': 'xui-chip',
			'aria-pressed': 'false',
			'click': function() {
				draft.gomemlimit = val;
				gomemIn.value = val;
				setCoreFieldError(gomemIn, gomemError, '');
				syncGomemPresetChips();
				syncDirtyUi();
			}
		}, val === 'auto' ? 'Авто' : (val === 'off' ? 'Выкл (off)' : val));
		gomemPresetBtns.push({ val: val, btn: btn });
		return btn;
	}));
	syncGomemPresetChips();
	gomemIn.addEventListener('input', function() {
		draft.gomemlimit = gomemIn.value;
		if (gomemIn.getAttribute('aria-invalid') === 'true')
			setCoreFieldError(gomemIn, gomemError, isValidGoMemLimit(draft.gomemlimit) ? '' : 'Укажите значение вида 32MiB, 64MiB, 128MiB, auto или off.');
		syncGomemPresetChips();
		syncDirtyUi();
	});

	var clashListenIn = E('input', {
		'type': 'text',
		'id': 'sm-proxy-clash-api-listen',
		'data-focus-key': 'proxy-clash-api-listen',
		'class': 'xui-inp obs-inp obs-mono',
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
		syncDirtyUi();
	});

	var clashSecretIn = E('input', {
		'type': 'password',
		'class': 'xui-inp obs-inp obs-mono',
		'placeholder': 'Пусто = без пароля',
		'autocomplete': 'off',
		'value': draft.clash_api_secret
	});
	clashSecretIn.addEventListener('input', function() { draft.clash_api_secret = clashSecretIn.value; syncDirtyUi(); });

	var toggleCoreSecretBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn sm',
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
		'class': 'xui-select obs-inp obs-set-select'
	}, [
		E('option', { 'value': 'flash', 'selected': draft.geo_storage === 'flash' ? 'selected' : null }, 'Flash — прямое чтение .dat (/etc/truba_proxy/geo — персистентно, 0 МБ RAM, рекомендуется)'),
		E('option', { 'value': 'custom', 'selected': draft.geo_storage === 'custom' ? 'selected' : null }, 'Пользовательский каталог — прямое чтение .dat (USB/SD — персистентно, 0 МБ RAM)'),
		E('option', { 'value': 'tmp', 'selected': draft.geo_storage === 'tmp' ? 'selected' : null }, 'Только RAM tmpfs (/tmp/truba_proxy/geo — занимает ОЗУ, очищается при перезагрузке)')
	]);
	var geoCustomDirRow = null;
	var geoCollapseMetaEl = null;
	geoStorageSel.addEventListener('change', function() {
		draft.geo_storage = geoStorageSel.value;
		if (geoCustomDirRow) geoCustomDirRow.hidden = (draft.geo_storage !== 'custom');
		if (geoCollapseMetaEl) geoCollapseMetaEl.textContent = geoStorageMetaLabel(draft.geo_storage);
		syncDirtyUi();
	});

	var geoCustomDirIn = E('input', {
		'type': 'text',
		'class': 'xui-inp obs-inp obs-mono',
		'placeholder': '/mnt/usb/truba_geo',
		'value': draft.geo_custom_dir
	});
	geoCustomDirIn.addEventListener('input', function() { draft.geo_custom_dir = geoCustomDirIn.value; syncDirtyUi(); });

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

	var effGomem = st.gomemlimit_effective != null ? String(st.gomemlimit_effective).trim() : '';
	var summaryMetaPills = utils.notNull([
		E('span', { 'class': 'xui-tag muted', 'title': 'Настроенное предпочтение движка' }, 'Выбор: ' + (draft.engine || 'auto')),
		engInfo.path ? E('span', { 'class': 'xui-tag addr', 'title': 'Точный путь обнаруженного бинарника' }, engInfo.path) : null,
		memMb ? E('span', { 'class': 'xui-tag ' + (st.low_ram_effective ? 'warn' : 'direct') }, 'RAM: ' + memMb + ' МБ' + (st.low_ram_effective ? ' · Low-RAM (GOGC=20)' : '')) : null,
		st.gomemlimit_effective != null ? E('span', {
			'class': 'xui-tag ' + (effGomem ? 'direct' : 'muted'),
			'title': effGomem ? ('Активный мягкий лимит Go runtime, передаваемый в sing-box: GOMEMLIMIT=' + effGomem) : 'Лимит GOMEMLIMIT отключён (Go GC работает без ограничения)'
		}, 'GOMEMLIMIT: ' + (effGomem || 'выкл')) : null,
		E('span', { 'class': 'xui-tag net', 'title': 'Использует только младшие биты fwmark/ctmark (0x000000ff), не затрагивает старшие биты сторонних сервисов' }, 'fwmark: ' + (st.mark_mask || '0x000000ff')),
		engCapabilities.length ? E('span', { 'class': 'xui-tag muted', 'title': 'Capabilities / build tags: ' + engCapabilities.join(', ') }, 'Tags: ' + engCapabilities.slice(0, 6).join(' · ') + (engCapabilities.length > 6 ? ' +' + (engCapabilities.length - 6) : '')) : null
	]);

	var corePanel = E('div', { 'class': 'xui-form' }, utils.notNull([
		E('div', { 'class': 'xui-node-meta' }, summaryMetaPills),
		makeSettingRow(
			'Движок прокси-ядра',
			'Предпочитаемый бинарник ядра. При выборе другого движка можно установить его прямо из интерфейса.',
			E('div', { 'class': 'obs-set-input-row obs-px-engine-ctrl' }, [engineSel, engineInstallBtn, engineStatusPill]),
			'engine'
		),
		makeSettingRow(
			'Профиль экономии памяти (Low-RAM, ≤ 128 МБ ОЗУ)',
			'Включает агрессивный сборщик мусора (GOGC=20) и рекомендует TPROXY на слабых роутерах. Заданный ниже GOMEMLIMIT применяется всегда, независимо от этого профиля.',
			lowRamSel,
			'low_ram_mode'
		),
		makeSettingRow(
			'Лимит памяти ядра Go (GOMEMLIMIT)',
			'Мягкий предел ОЗУ для sing-box — действует в любом профиле RAM. Режим auto подбирает лимит по объёму памяти (32MiB ≤128 МБ · 64MiB ≤512 МБ · 96MiB >512 МБ); off отключает лимит. Применяется после «Применить и проверить».',
			wrapCoreControl(gomemIn, gomemError, gomemChipsHost),
			'gomemlimit'
		),
		makeFlagRow('watchdog_enabled', 'Watchdog авто-перезапуска ядра', 'Контролирует работу процесса sing-box в observatory_d и перезапускает его при сбое.')
	]));
	container.appendChild(buildSettingsCollapse(ctx, 'core', 'Ядро и Производительность', corePanel, true, engText, ['engine', 'low_ram_mode', 'gomemlimit', 'watchdog_enabled']));

	// Network & Traffic Sources collapsible card
	var rawSysIfaces = (Array.isArray(cfg.system_interfaces) && cfg.system_interfaces.length)
		? cfg.system_interfaces
		: ((Array.isArray(state.trubaSysIfaces) && state.trubaSysIfaces.length)
			? state.trubaSysIfaces
			: [{ device: 'br-lan', network: 'lan', type: 'мост', kind: 'lan', up: true }]);
	var excludedDevs = { 'lo': true, 'singtun0': true };
	if (draft.tun_iface) excludedDevs[String(draft.tun_iface).trim()] = true;

	function isIfaceUp(it) {
		if (!it) return false;
		if (it.up === false || it.up === 0 || it.up === '0') return false;
		if (String(it.state || '').toUpperCase() === 'DOWN') return false;
		return true;
	}

	function formatIfaceSubtitle(it) {
		var parts = [];
		if (it.network) parts.push('сеть ' + it.network);
		if (it.type) parts.push(it.type);
		else if (it.proto) parts.push(it.proto);
		if (it.ip || it.ipv4 || it.address) parts.push(it.ip || it.ipv4 || it.address);
		return parts.join(' · ') || 'интерфейс';
	}

	var sourceCandidates = [];
	var seenSource = {};
	rawSysIfaces.forEach(function(it) {
		if (!it) return;
		var dev = String(it.device || it.name || '').trim();
		var kind = String(it.kind || '').toLowerCase();
		if (!dev || excludedDevs[dev] || kind === 'loopback' || kind === 'wan' || seenSource[dev]) return;
		seenSource[dev] = true;
		sourceCandidates.push({
			device: dev,
			network: it.network || '',
			type: it.type || it.proto || (kind === 'vpn' ? 'VPN' : (dev.indexOf('br-') === 0 ? 'мост' : '')),
			ip: it.ip || it.ipv4 || it.address || '',
			kind: kind || 'lan',
			up: isIfaceUp(it)
		});
	});
	draft.source_ifaces.forEach(function(dev) {
		var clean = String(dev || '').trim();
		if (!clean || excludedDevs[clean] || seenSource[clean]) return;
		seenSource[clean] = true;
		sourceCandidates.push({
			device: clean,
			network: '',
			type: 'добавлен вручную',
			ip: '',
			kind: 'custom',
			up: false
		});
	});
	if (!sourceCandidates.length) {
		sourceCandidates.push({ device: 'br-lan', network: 'lan', type: 'мост', ip: '', kind: 'lan', up: true });
	}

	var networkCollapseMetaEl = null;
	function syncNetworkMeta() {
		if (networkCollapseMetaEl)
			networkCollapseMetaEl.textContent = draft.source_ifaces.join(', ') + ' → ' + (draft.wan_iface || 'WAN авто');
	}

	var sourceGrid = E('div', { 'class': 'xui-iface-grid' }, sourceCandidates.map(function(it) {
		var selected = draft.source_ifaces.indexOf(it.device) >= 0;
		var checkEl = E('span', { 'class': 'xui-iface-check', 'aria-hidden': 'true', 'hidden': selected ? null : 'hidden' }, '✓');
		var cardBtn = E('button', {
			'type': 'button',
			'class': 'xui-iface-card' + (selected ? ' selected' : ''),
			'aria-pressed': selected ? 'true' : 'false',
			'click': function() {
				var idx = draft.source_ifaces.indexOf(it.device);
				if (idx >= 0) {
					if (draft.source_ifaces.length <= 1) {
						ui.addNotification(null, E('p', 'Нужен хотя бы один интерфейс-источник трафика'), 'warning');
						return;
					}
					draft.source_ifaces.splice(idx, 1);
				} else {
					draft.source_ifaces.push(it.device);
				}
				var nowSel = draft.source_ifaces.indexOf(it.device) >= 0;
				cardBtn.classList.toggle('selected', nowSel);
				cardBtn.setAttribute('aria-pressed', nowSel ? 'true' : 'false');
				checkEl.hidden = !nowSel;
				syncNetworkMeta();
				syncDirtyUi();
			}
		}, [
			checkEl,
			E('div', { 'class': 'xui-iface-top' }, [
				E('span', { 'class': 'xui-iface-name' }, it.device),
				E('span', { 'class': 'xui-tag ' + (it.up ? 'direct' : 'muted') }, it.up ? 'активен' : 'выкл')
			]),
			E('div', { 'class': 'xui-iface-meta' }, formatIfaceSubtitle(it))
		]);
		return cardBtn;
	}));

	var manualSourceIn = E('input', {
		'type': 'text',
		'class': 'xui-inp obs-inp obs-mono',
		'placeholder': 'Интерфейс вручную (br-guest, wg1)'
	});
	function addManualSourceIface() {
		var dev = String(manualSourceIn.value || '').trim();
		if (!dev) return;
		if (!/^[a-zA-Z0-9._:@-]{1,32}$/.test(dev)) {
			ui.addNotification(null, E('p', 'Некорректное имя интерфейса'), 'warning');
			return;
		}
		if (draft.source_ifaces.indexOf(dev) < 0)
			draft.source_ifaces.push(dev);
		manualSourceIn.value = '';
		syncDirtyUi();
		if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
	}
	manualSourceIn.addEventListener('keydown', function(ev) {
		if (ev.key === 'Enter') {
			ev.preventDefault();
			addManualSourceIface();
		}
	});
	var manualSourceRow = E('div', { 'class': 'xui-input-group', 'style': 'max-width:460px;margin-top:8px;' }, [
		manualSourceIn,
		E('button', {
			'type': 'button',
			'class': 'xui-btn',
			'click': addManualSourceIface
		}, '+ Добавить')
	]);

	var wanCandidates = [{
		device: '',
		title: 'Авто (как у роутера)',
		meta: 'Определяется автоматически по маршруту по умолчанию',
		up: true,
		isAuto: true
	}];
	var seenWan = { '': true };
	rawSysIfaces.forEach(function(it) {
		if (!it) return;
		var dev = String(it.device || it.name || '').trim();
		var kind = String(it.kind || '').toLowerCase();
		if (!dev || excludedDevs[dev] || kind === 'loopback' || seenWan[dev]) return;
		var looksLikeUplink = kind === 'wan' || /^(wan|pppoe|usb|wwan|lte|modem|eth\d)/i.test(dev);
		if (!looksLikeUplink || dev.indexOf('br-') === 0) return;
		seenWan[dev] = true;
		wanCandidates.push({
			device: dev,
			title: dev,
			meta: formatIfaceSubtitle(it),
			up: isIfaceUp(it),
			isAuto: false
		});
	});
	if (draft.wan_iface && !seenWan[draft.wan_iface]) {
		seenWan[draft.wan_iface] = true;
		wanCandidates.push({
			device: draft.wan_iface,
			title: draft.wan_iface,
			meta: 'задан вручную',
			up: false,
			isAuto: false
		});
	}

	var wanCardEntries = [];
	var wanGrid = E('div', { 'class': 'xui-iface-grid' }, wanCandidates.map(function(it) {
		var selected = String(draft.wan_iface || '') === it.device;
		var checkEl = E('span', { 'class': 'xui-iface-check', 'aria-hidden': 'true', 'hidden': selected ? null : 'hidden' }, '✓');
		var cardBtn = E('button', {
			'type': 'button',
			'class': 'xui-iface-card' + (selected ? ' selected' : ''),
			'aria-pressed': selected ? 'true' : 'false',
			'click': function() {
				draft.wan_iface = it.device;
				wanCardEntries.forEach(function(entry) {
					var isSel = String(draft.wan_iface || '') === entry.device;
					entry.btn.classList.toggle('selected', isSel);
					entry.btn.setAttribute('aria-pressed', isSel ? 'true' : 'false');
					entry.check.hidden = !isSel;
				});
				syncNetworkMeta();
				syncDirtyUi();
			}
		}, [
			checkEl,
			E('div', { 'class': 'xui-iface-top' }, utils.notNull([
				E('span', { 'class': it.isAuto ? 'xui-dns-card-name' : 'xui-iface-name' }, it.title),
				it.isAuto
					? E('span', { 'class': 'xui-tag net' }, 'авто')
					: E('span', { 'class': 'xui-tag ' + (it.up ? 'direct' : 'muted') }, it.up ? 'активен' : 'выкл')
			])),
			E('div', { 'class': 'xui-iface-meta' }, it.meta)
		]);
		wanCardEntries.push({ device: it.device, btn: cardBtn, check: checkEl });
		return cardBtn;
	}));

	var networkMeta = draft.source_ifaces.join(', ') + ' → ' + (draft.wan_iface || 'WAN авто');
	var networkPanel = E('div', { 'class': 'xui-form' }, [
		E('div', { 'data-setting-key': 'source_ifaces', 'style': 'display:flex;flex-direction:column;gap:8px;' }, [
			E('div', { 'style': 'font-size:var(--xui-text-md);font-weight:600;color:var(--obs-text);display:flex;align-items:center;gap:6px;' }, [
				E('span', { 'class': 'xui-dirty-dot', 'hidden': 'hidden', 'aria-hidden': 'true' }),
				'Откуда принимать трафик'
			]),
			E('div', { 'class': 'xui-card-sub' }, 'Интерфейсы локальной сети, гостевых VLAN и VPN-серверов, с которых truba-proxy перехватывает трафик.'),
			sourceGrid,
			manualSourceRow
		]),
		E('div', { 'data-setting-key': 'wan_iface', 'style': 'display:flex;flex-direction:column;gap:8px;padding-top:10px;border-top:1px solid var(--obs-line);' }, [
			E('div', { 'style': 'font-size:var(--xui-text-md);font-weight:600;color:var(--obs-text);display:flex;align-items:center;gap:6px;' }, [
				E('span', { 'class': 'xui-dirty-dot', 'hidden': 'hidden', 'aria-hidden': 'true' }),
				'Выход в интернет'
			]),
			E('div', { 'class': 'xui-card-sub' }, 'Внешний WAN-интерфейс роутера, через который уходит исходящий трафик.'),
			wanGrid
		]),
		E('div', { 'style': 'display:flex;flex-direction:column;gap:10px;padding-top:10px;border-top:1px solid var(--obs-line);' }, [
			makeFlagRow('restart_on_wan_up', 'Перезапускать при переподключении интернета', 'При повторном поднятии WAN/модема прокси перезапускается автоматически.'),
			makeFlagRow('skip_dnsmasq', 'Не менять настройки DNS роутера', 'Для опытных: truba-proxy не будет перенаправлять dnsmasq на себя.')
		])
	]);
	var networkCollapse = buildSettingsCollapse(ctx, 'network', 'Сеть и источники трафика', networkPanel, true, networkMeta, ['source_ifaces', 'wan_iface', 'restart_on_wan_up', 'skip_dnsmasq']);
	networkCollapseMetaEl = networkCollapse.querySelector('.xui-collapse-head .xui-tag.muted');
	container.appendChild(networkCollapse);

	var ipv6Sel = E('select', { 'class': 'xui-select obs-inp obs-set-select' }, [
		E('option', { 'value': 'prefer_v4', 'selected': draft.ipv6_mode === 'prefer_v4' ? 'selected' : null }, 'Предпочитать IPv4 (prefer_v4)'),
		E('option', { 'value': 'disable', 'selected': draft.ipv6_mode === 'disable' ? 'selected' : null }, 'Отключить IPv6 в прокси (ipv4_only)'),
		E('option', { 'value': 'dual', 'selected': draft.ipv6_mode === 'dual' ? 'selected' : null }, 'Dual-Stack (IPv4 + IPv6)')
	]);
	ipv6Sel.addEventListener('change', function() { draft.ipv6_mode = ipv6Sel.value; syncDirtyUi(); });

	function getEffectiveScopeMeta() {
		var eff = String(st.effective_scope || '').trim();
		var effReason = String(st.effective_scope_reason || '').trim();
		var suffixParts = [];
		if (st.proxy_cidrs_count != null) suffixParts.push('CIDR: ' + st.proxy_cidrs_count);
		if (st.nftset_domains_count != null) suffixParts.push('nftset: ' + st.nftset_domains_count);
		var extra = suffixParts.length ? (' (' + suffixParts.join(', ') + ')') : '';
		var reasonSuffix = effReason ? (' — ' + effReason) : '';
		if (eff === 'selective_fakeip')
			return { label: 'Fast Path · FakeIP', cls: 'direct', title: 'Активный режим: Selective Fast Path (FakeIP)' + extra };
		if (eff === 'selective_realip_nftset')
			return { label: 'Fast Path · RealIP nftset', cls: 'direct', title: 'Активный режим: Selective Fast Path (RealIP через dnsmasq nftset)' + extra };
		if (eff === 'selective_realip_ru_bypass')
			return { label: 'Fast Path · RU Bypass', cls: 'net', title: 'Активный режим: Selective Fast Path с обходом RU-префиксов' + extra + reasonSuffix };
		if (eff === 'all_fallback')
			return { label: 'Full TPROXY (Fallback)', cls: 'warn', title: 'Включён fallback на полный перехват трафика через sing-box' + extra + reasonSuffix };
		if (eff === 'all')
			return { label: 'Full TPROXY', cls: 'net', title: 'Весь трафик направляется через sing-box (Sniff)' + extra };
		return draft.intercept_scope === 'all'
			? { label: 'Full TPROXY', cls: 'net', title: 'Выбран полный перехват всего трафика через sing-box' }
			: { label: 'Fast Path', cls: 'direct', title: 'Выбран выборочный Fast Path перехват' };
	}

	var effScopeMeta = getEffectiveScopeMeta();
	var scopeActiveBadge = E('span', {
		'class': 'xui-tag ' + effScopeMeta.cls,
		'title': effScopeMeta.title
	}, effScopeMeta.label);

	var scopeSelectiveBtn = E('button', {
		'type': 'button',
		'class': 'xui-seg-btn' + (draft.intercept_scope === 'selective' ? ' active' : ''),
		'aria-pressed': draft.intercept_scope === 'selective' ? 'true' : 'false',
		'click': function() {
			if (draft.intercept_scope === 'selective') return;
			draft.intercept_scope = 'selective';
			syncInterceptScopeUi();
			syncDirtyUi();
		}
	}, 'Selective (Fast Path)');

	var scopeAllBtn = E('button', {
		'type': 'button',
		'class': 'xui-seg-btn' + (draft.intercept_scope === 'all' ? ' active' : ''),
		'aria-pressed': draft.intercept_scope === 'all' ? 'true' : 'false',
		'click': function() {
			if (draft.intercept_scope === 'all') return;
			draft.intercept_scope = 'all';
			syncInterceptScopeUi();
			syncDirtyUi();
		}
	}, 'Full TPROXY (Sniff)');

	var scopeSeg = E('div', {
		'class': 'xui-seg',
		'role': 'group',
		'aria-label': 'Режим перехвата'
	}, [scopeSelectiveBtn, scopeAllBtn]);

	var scopeDescEl = E('div', { 'class': 'obs-set-desc', 'style': 'flex:1 1 100%;' });
	var scopeWarningsHost = E('div', { 'style': 'display:flex;flex-direction:column;gap:8px;' });

	function syncInterceptScopeUi() {
		var isSelective = draft.intercept_scope !== 'all';
		scopeSelectiveBtn.classList.toggle('active', isSelective);
		scopeSelectiveBtn.setAttribute('aria-pressed', isSelective ? 'true' : 'false');
		scopeAllBtn.classList.toggle('active', !isSelective);
		scopeAllBtn.setAttribute('aria-pressed', !isSelective ? 'true' : 'false');

		scopeDescEl.textContent = isSelective
			? 'Selective (Fast Path) — прямой трафик идёт напрямую через ядро, в sing-box попадает только проксируемый трафик.'
			: 'Full TPROXY (Sniff) — перехват всего трафика через sing-box (fallback для полного TLS SNI sniff).';

		scopeWarningsHost.innerHTML = '';
		var effScope = String(st.effective_scope || '').trim();
		var effReasonCode = String(st.effective_scope_reason_code || '').trim();
		var effReason = String(st.effective_scope_reason || '').trim();
		var showScopeReasonAlert = isSelective && (effScope === 'all_fallback' || effScope === 'selective_realip_ru_bypass');
		if (showScopeReasonAlert) {
			var isFallback = effScope === 'all_fallback';
			var defaultReasonText = isFallback
				? 'Активен fallback на полный перехват трафика (Full TPROXY) вместо Selective Fast Path. Откройте диагностику, чтобы увидеть точную причину и варианты исправления.'
				: 'Selective Fast Path работает в режиме обхода RU-префиксов (RU Bypass) вместо dnsmasq nftset. Откройте диагностику для подробностей.';
			scopeWarningsHost.appendChild(E('div', { 'class': 'xui-alert ' + (isFallback ? 'warn' : 'info') }, [
				icons.svg('alert', { size: 15, class: 'obs-inline-icon' }),
				E('div', { 'style': 'display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;flex:1;' }, [
					E('div', { 'style': 'flex:1 1 260px;' }, [
						E('strong', {}, isFallback ? 'Активен fallback (Full TPROXY): ' : 'Режим Selective (RU Bypass): '),
						effReason || defaultReasonText
					]),
					E('button', {
						'type': 'button',
						'class': 'xui-btn sm',
						'click': function() {
							if (typeof h.switchProxySubTab === 'function')
								h.switchProxySubTab('diagnostics');
						}
					}, 'Открыть диагностику')
				])
			]));
		}
		if (isSelective && (draft.dns_hijack === '0' || draft.block_doh === '0')) {
			var disabledFlags = [];
			if (draft.dns_hijack === '0') disabledFlags.push('DNS Hijack');
			if (draft.block_doh === '0') disabledFlags.push('Блокировка DoH');
			scopeWarningsHost.appendChild(E('div', { 'class': 'xui-alert warn' }, [
				icons.svg('alert', { size: 15, class: 'obs-inline-icon' }),
				E('div', {}, [
					E('strong', {}, 'Предупреждение Selective (Fast Path): '),
					'отключена настройка ' + disabledFlags.join(' и ') + '. Клиенты смогут обходить DNS роутера (DoH / сторонний порт 53) и не попадут в выборочный перехват. Включите DNS Hijack и Блокировку DoH во вкладке DNS или используйте Full TPROXY (Sniff).'
				])
			]));
		}
		if (isSelective && draft.dns_mode === 'realip' && st.dnsmasq_nftset === false && !(showScopeReasonAlert && effReasonCode === 'no_dnsmasq_nftset')) {
			scopeWarningsHost.appendChild(E('div', { 'class': 'xui-alert warn' }, [
				icons.svg('alert', { size: 15, class: 'obs-inline-icon' }),
				E('div', {}, [
					E('strong', {}, 'RealIP без dnsmasq-full (nftset): '),
					'пакет dnsmasq-full с поддержкой nftset не установлен, поэтому RealIP работает в fallback-режиме (RU Bypass или Full). Для полноценного Selective Fast Path рекомендуется переключиться на FakeIP или установить dnsmasq-full.'
				])
			]));
		}
		if (st.config_applied_match === false) {
			scopeWarningsHost.appendChild(E('div', { 'class': 'xui-alert info' }, [
				icons.svg('alert', { size: 15, class: 'obs-inline-icon' }),
				E('div', {}, 'Есть неприменённые изменения конфигурации — нажмите «Применить», чтобы они вступили в силу.')
			]));
		}
		scopeWarningsHost.hidden = scopeWarningsHost.childNodes.length === 0;
	}
	syncInterceptScopeUi();

	var scopeRow = E('div', {
		'class': 'xui-form-row',
		'data-setting-key': 'intercept_scope'
	}, [
		E('label', { 'class': 'xui-form-label' }, 'Режим перехвата'),
		E('div', { 'class': 'xui-form-ctrl' }, [
			E('div', { 'class': 'obs-set-input-row', 'style': 'flex:1 1 220px;min-width:0;flex-wrap:wrap;gap:8px;' }, [
				scopeSeg,
				scopeActiveBadge
			]),
			scopeDescEl
		])
	]);

	var interceptDnsContent = E('div', { 'class': 'xui-form' }, [
		scopeRow,
		scopeWarningsHost,
		makeSettingRow(
			'Транспорт перехвата',
			'TUN перехватывает весь IP-трафик через виртуальный интерфейс; TPROXY использует прозрачный перехват nftables и экономит ОЗУ.',
			interceptSel,
			'intercept_mode'
		),
		makeSettingRow('Интерфейс TUN (tun_iface)', 'Имя виртуального интерфейса для режима TUN (по умолчанию singtun0).', tunIfaceIn, 'tun_iface'),
		makeSettingRow('Стек TUN', 'Сетевой стек sing-box для TUN-режима (mixed, system или gvisor).', tunStackSel, 'tun_stack'),
		makeSettingRow('Локальный порт TPROXY', 'TCP/UDP порт прозрачного перехвата nftables при режиме TPROXY.', wrapCoreControl(tproxyPortIn, tproxyPortError), 'tproxy_port'),
		makeSettingRow('Политика IPv6', 'Поведение маршрутизации для IPv6 соединений.', ipv6Sel, 'ipv6_mode'),
		makeFlagRow('block_quic_on_proxy', 'Отключать QUIC/HTTP3 на проксируемых доменах', 'Принудительно переводит браузеры с UDP/443 QUIC на TCP/TLS для стабильной маршрутизации.')
	]);
	container.appendChild(buildSettingsCollapse(ctx, 'intercept-dns', 'Перехват трафика', interceptDnsContent, true, effScopeMeta.label, ['intercept_scope', 'intercept_mode', 'tun_iface', 'tun_stack', 'tproxy_port', 'ipv6_mode', 'block_quic_on_proxy']));

	// Router Self-Traffic (OUTPUT) settings
	var routerModeSel = E('select', { 'class': 'xui-select obs-inp obs-set-select' }, [
		E('option', { 'value': 'sections', 'selected': draft.router_traffic_mode === 'sections' ? 'selected' : null }, 'По секциям (Рекомендуется — FakeIP и GitHub/apk работают с роутера)'),
		E('option', { 'value': 'direct', 'selected': draft.router_traffic_mode === 'direct' ? 'selected' : null }, 'Direct (Напрямую через WAN, с защитой FakeIP)'),
		E('option', { 'value': 'proxy', 'selected': draft.router_traffic_mode === 'proxy' ? 'selected' : null }, 'Через выбранный Outbound (весь внешний трафик роутера)')
	]);

	var routerOutboundChoices = [
		{ value: '', label: 'Авто (основной прокси)' }
	];
	var seenRouterOut = { '': true };
	outs.forEach(function(ob) {
		if (!ob || truba_api.isBuiltinClientOutbound(ob)) return;
		var oid = String(ob.id || ob['.name'] || ob.tag || '').trim();
		if (!oid || seenRouterOut[oid]) return;
		seenRouterOut[oid] = true;
		var lbl = String(ob.name || ob.tag || oid).trim() + ' (' + String(ob.type || 'proxy').trim() + ')';
		routerOutboundChoices.push({ value: oid, label: lbl });
	});
	if (draft.router_traffic_outbound && !seenRouterOut[draft.router_traffic_outbound]) {
		routerOutboundChoices.push({
			value: draft.router_traffic_outbound,
			label: draft.router_traffic_outbound + ' (сохранённый)'
		});
	}

	var routerOutboundSel = E('select', {
		'class': 'xui-select obs-inp obs-set-select',
		'disabled': draft.router_traffic_mode !== 'proxy' ? 'disabled' : null
	}, routerOutboundChoices.map(function(o) {
		return E('option', {
			'value': o.value,
			'selected': String(draft.router_traffic_outbound || '') === o.value ? 'selected' : null
		}, o.label);
	}));
	routerOutboundSel.addEventListener('change', function() {
		draft.router_traffic_outbound = routerOutboundSel.value;
		syncDirtyUi();
	});

	var routerOutboundRow = makeSettingRow(
		'Outbound для трафика роутера',
		'Используется при режиме «Через выбранный Outbound». При значении «Авто» выбирается основной активный прокси.',
		routerOutboundSel,
		'router_traffic_outbound'
	);
	routerOutboundRow.hidden = draft.router_traffic_mode !== 'proxy';

	routerModeSel.addEventListener('change', function() {
		draft.router_traffic_mode = routerModeSel.value;
		var isProxyMode = draft.router_traffic_mode === 'proxy';
		routerOutboundRow.hidden = !isProxyMode;
		routerOutboundSel.disabled = !isProxyMode;
		syncDirtyUi();
	});

	var routerBypassPortsIn = E('input', {
		'type': 'text',
		'class': 'xui-inp obs-inp obs-mono',
		'placeholder': '123, 51820',
		'value': draft.router_bypass_ports || ''
	});
	routerBypassPortsIn.addEventListener('input', function() {
		draft.router_bypass_ports = routerBypassPortsIn.value;
		syncDirtyUi();
	});

	var routerTrafficMeta = draft.router_traffic_mode === 'direct'
		? 'Direct'
		: (draft.router_traffic_mode === 'proxy' ? ('Outbound: ' + (draft.router_traffic_outbound || 'Авто')) : 'По секциям');
	var routerTrafficContent = E('div', { 'class': 'xui-form' }, [
		E('div', { 'class': 'xui-alert info' }, [
			icons.svg('shield', { size: 15, class: 'obs-inline-icon' }),
			E('div', {}, 'Исходящий трафик самого роутера (git, apk/opkg, curl) защищён от петель антипетлевой меткой routing_mark (0x04) и сохраняет корректную обработку FakeIP.')
		]),
		makeSettingRow(
			'Режим трафика самого роутера',
			'Определяет, как маршрутизируются подключения самого OpenWrt-роутера (OUTPUT): по общим секциям (GitHub/apk), напрямую в WAN или принудительно через Outbound.',
			routerModeSel,
			'router_traffic_mode'
		),
		routerOutboundRow,
		makeFlagRow(
			'router_bypass_lan',
			'Всегда обходить LAN / RFC1918 и локальные адреса',
			'Локальные подсети (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16) и link-local адреса всегда идут напрямую без проксирования.'
		),
		makeSettingRow(
			'Исключённые порты роутера (direct, через запятую, напр. 123, 51820)',
			'Исходящие порты самого роутера (например NTP 123, WireGuard 51820), которые всегда идут напрямую через WAN.',
			routerBypassPortsIn,
			'router_bypass_ports'
		)
	]);
	container.appendChild(buildSettingsCollapse(
		ctx,
		'router-traffic',
		'Трафик самого роутера (OUTPUT)',
		routerTrafficContent,
		true,
		routerTrafficMeta,
		['router_traffic_mode', 'router_traffic_outbound', 'router_bypass_lan', 'router_bypass_ports']
	));

	geoCustomDirRow = makeSettingRow('Пользовательская директория Geo (geo_custom_dir)', 'Абсолютный путь в /etc/truba_proxy/, /mnt/ или /tmp/truba_proxy/.', geoCustomDirIn, 'geo_custom_dir');
	geoCustomDirRow.hidden = (draft.geo_storage !== 'custom');
	var geoSettings = E('div', { 'class': 'xui-form' }, [
		makeSettingRow(
			'Хранилище Geo-файлов и Rule-Sets (geo_storage)',
			'Крупные .dat базы хранятся постоянно и читаются напрямую с диска (только чтение, без износа Flash и без копирования в RAM). В RAM (/tmp/truba_proxy) размещаются только компактные скомпилированные .srs rule-set (~1–2 МБ), подписки и кэш FakeIP.',
			geoStorageSel,
			'geo_storage'
		),
		geoCustomDirRow
	]);
	var geoStorageCollapse = buildSettingsCollapse(ctx, 'geo-storage', 'Хранилище Geo-файлов', geoSettings, true, geoStorageMetaLabel(draft.geo_storage || 'flash'), ['geo_storage', 'geo_custom_dir']);
	geoCollapseMetaEl = geoStorageCollapse.querySelector('.xui-collapse-head .xui-tag.muted');
	container.appendChild(geoStorageCollapse);

	var geoHelpers = Object.assign({}, h, {
		settingsDraft: draft,
		isFieldDirty: isFieldDirty,
		onDraftChange: syncDirtyUi
	});

	var geofilesCard = (proxy_geo_ui && typeof proxy_geo_ui.buildGeofilesCard === 'function')
		? proxy_geo_ui.buildGeofilesCard(ctx, geoHelpers)
		: E('div', { 'class': 'xui-alert warn' }, 'Модуль Geofiles недоступен.');
	container.appendChild(geofilesCard);

	if (proxy_geo_ui && typeof proxy_geo_ui.buildCustomRulesetsCard === 'function') {
		var customRulesetsCard = proxy_geo_ui.buildCustomRulesetsCard(ctx, geoHelpers);
		if (customRulesetsCard) container.appendChild(customRulesetsCard);
	}

	var geoAutoCard = (proxy_geo_ui && typeof proxy_geo_ui.buildGeoAutoUpdateCard === 'function')
		? proxy_geo_ui.buildGeoAutoUpdateCard(ctx, geoHelpers)
		: E('div', { 'class': 'xui-alert warn' }, 'Модуль автообновления Geodata недоступен.');
	if (geoAutoCard && geoAutoCard.querySelector) {
		var autoHead = geoAutoCard.querySelector('.xui-collapse-head');
		if (autoHead && !autoHead.hasAttribute('data-card-keys')) {
			autoHead.setAttribute('data-card-keys', 'auto_update_enabled,auto_update_geofiles,auto_update_rulesets,auto_update_subs,auto_update_cron,github_mirror_mode,github_mirror_custom,geo_update_outbound,ru_direct_source,catalog_default_source,catalog_enabled_sources');
			if (!autoHead.querySelector('.xui-dirty-badge')) {
				var autoRight = autoHead.querySelector('.xui-toolbar-right') || autoHead;
				autoRight.insertBefore(E('span', { 'class': 'xui-dirty-badge', 'hidden': 'hidden' }), autoRight.firstChild);
			}
		}
	}
	container.appendChild(geoAutoCard);

	function validateCoreSettings(focusFirst) {
		var firstInvalid = null;
		[
			{ input: tproxyPortIn, error: tproxyPortError, valid: isValidTcpPort(draft.tproxy_port), message: 'Укажите целый порт от 1 до 65535.' },
			{ input: gomemIn, error: gomemError, valid: isValidGoMemLimit(draft.gomemlimit), message: 'Укажите значение вида 32MiB, 64MiB, 128MiB, auto или off.' }
		].forEach(function(check) {
			setCoreFieldError(check.input, check.error, check.valid ? '' : check.message);
			if (!check.valid && !firstInvalid) firstInvalid = check.input;
		});
		if (firstInvalid && focusFirst) firstInvalid.focus();
		if (firstInvalid) return false;
		var cronVal = String(draft.auto_update_cron || '').trim();
		if (cronVal && cronVal.split(/\s+/).length !== 5) {
			ui.addNotification(null, E('p', 'Cron-расписание автообновления должно содержать 5 полей, например: 0 4 * * *'), 'warning');
			return false;
		}
		return true;
	}

	function makeFlagRow(key, title, desc) {
		return makeSettingRow(title, desc, makeSwitchBtn({
			checked: draft[key] === '1',
			onLabel: 'Вкл',
			offLabel: 'Выкл',
			onChange: function(next) { draft[key] = next ? '1' : '0'; syncDirtyUi(); }
		}), key);
	}

	// Single Unified Action Bar + Preview + Backup + Panic Restore
	var saveGlobalBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn',
		'click': function() {
			if (!validateCoreSettings(true)) return;
			saveGlobalBtn.disabled = true;
			truba_api.saveGlobal(draft).then(function(res) {
				saveGlobalBtn.disabled = false;
				if (!res || res.ok !== true) {
					ui.addNotification(null, E('p', 'Ошибка сохранения настроек: ' + ((res && (res.error || res.message)) || 'некорректный ответ')), 'danger');
					return;
				}
				state.trubaGlobalBaseline = cloneGlobalDraft(draft);
				baseline = state.trubaGlobalBaseline;
				syncDirtyUi();
				ui.addNotification(null, E('p', 'Настройки сохранены в UCI'), 'info');
				if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
				if (typeof h.fetchTrubaStatus === 'function') h.fetchTrubaStatus(true);
			}).catch(function(err) {
				saveGlobalBtn.disabled = false;
				ui.addNotification(null, E('p', 'Ошибка saveGlobal: ' + (err ? err.message : '')), 'danger');
			});
		}
	}, [icons.svg('check', { class: 'obs-inline-icon' }), 'Сохранить']);

	function showSettingsActionError(prefix, message) {
		if (typeof h.notifyActionError === 'function') {
			h.notifyActionError(prefix, message);
			return;
		}
		var actions = [E('p', { 'style': 'margin:0 0 6px;' }, prefix + ': ' + message)];
		if (typeof h.openPanelLogs === 'function' || typeof h.switchProxySubTab === 'function') {
			actions.push(E('button', {
				'type': 'button',
				'class': 'btn cbi-button',
				'style': 'margin-top:4px;',
				'click': function() {
					if (typeof h.openPanelLogs === 'function') h.openPanelLogs();
					else if (typeof h.switchProxySubTab === 'function') h.switchProxySubTab('logs');
				}
			}, 'Открыть логи панели'));
		}
		ui.addNotification(null, E('div', {}, actions), 'danger');
	}

	var applyIsBusy = !!(state.trubaApplying || (state.trubaActionBusy && state.trubaActionOp === 'apply'));
	var applyBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn primary' + (applyIsBusy ? ' is-busy' : ''),
		'disabled': (state.trubaApplying || state.trubaActionBusy) ? 'disabled' : null,
		'aria-busy': applyIsBusy ? 'true' : null,
		'style': applyIsBusy ? BUSY_BTN_STYLE : null,
		'title': 'Сохранить все настройки, скомпилировать конфиг, проверить и применить (с 15с авто-откатом)',
		'click': function() {
			if (state.trubaApplying || state.trubaActionBusy || !validateCoreSettings(true)) return;
			var runApply = function() {
				return truba_api.saveGlobal(draft).then(function(saveRes) {
					if (!saveRes || saveRes.ok !== true) {
						throw new Error('Сохранение настроек не выполнено: ' + ((saveRes && (saveRes.error || saveRes.message)) || 'некорректный ответ saveGlobal'));
					}
					state.trubaGlobalBaseline = cloneGlobalDraft(draft);
					baseline = state.trubaGlobalBaseline;
					syncDirtyUi();
					if (typeof h.runProxyAction === 'function') {
						return h.runProxyAction('apply', {
							btnEl: applyBtn,
							successMessage: 'Конфигурация успешно скомпилирована, проверена и применена!',
							errorPrefix: 'Ошибка применения конфига'
						});
					}
					state.trubaApplying = true;
					state.trubaApplyStep = 'Сохранение и сборка...';
					setBusyBtnState(applyBtn, true);
					return truba_api.runTrackedAction('apply', {
						onProgress: function(st) {
							var msg = st && (st.message || st.step);
							if (!msg) return;
							state.trubaApplyStep = String(msg);
						}
					}).then(function(res) {
						state.trubaApplying = false;
						state.trubaApplyStep = '';
						setBusyBtnState(applyBtn, false);
						if (!res || res.ok !== true) {
							var errMsg = (res && (res.detail || res.error || (res.errors && res.errors[0]) || res.message)) || 'Проверка не пройдена (выполнен автоматический откат к last_good)';
							showSettingsActionError('Ошибка применения конфига', errMsg);
						} else {
							ui.addNotification(null, E('p', 'Конфигурация успешно скомпилирована, проверена и применена!'), 'info');
						}
						if (typeof h.fetchTrubaStatus === 'function') h.fetchTrubaStatus(true);
						if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
						if (typeof h.fetchProxyData === 'function') h.fetchProxyData(true);
					});
				});
			};

			runApply().catch(function(err) {
				state.trubaApplying = false;
				state.trubaApplyStep = '';
				setBusyBtnState(applyBtn, false);
				showSettingsActionError('Ошибка applyConfig', (err && (err.detail || err.message)) || 'неизвестная ошибка');
			});
		}
	}, [icons.svg('play', { class: 'obs-inline-icon' }), 'Сохранить и применить']);

	var previewBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn ghost',
		'title': 'Предпросмотр сгенерированного sing-box JSON и nftables',
		'click': openConfigPreviewModal
	}, [icons.svg('search', { class: 'obs-inline-icon' }), 'Предпросмотр']);

	var exportBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn sm',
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
				if (!res || res.ok !== true) {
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
		'class': 'xui-btn sm',
		'click': function() { importFileIn.click(); }
	}, [icons.svg('upload', { size: 13, class: 'obs-inline-icon' }), 'Импорт JSON бэкапа']);

	var panicBtn = null;

	function doPanicRestore() {
		var targetBtn = (panicBtn && panicBtn.tagName === 'BUTTON') ? panicBtn : (panicBtn ? panicBtn.querySelector('button') : null);
		if (typeof h.runProxyAction === 'function') {
			h.runProxyAction('restore', {
				btnEl: targetBtn,
				errorPrefix: 'Ошибка аварийного сброса'
			});
			return;
		}
		state.trubaRestoring = true;
		state.trubaRestoreStep = 'Восстановление прямого WAN...';
		setBusyBtnState(targetBtn, true);
		truba_api.runTrackedAction('restore', {
			onProgress: function(st) {
				var msg = st && (st.message || st.step);
				if (!msg) return;
				state.trubaRestoreStep = String(msg);
			}
		}).then(function(res) {
			state.trubaRestoring = false;
			state.trubaRestoreStep = '';
			setBusyBtnState(targetBtn, false);
			if (res && res.ok === false) {
				showSettingsActionError('Ошибка аварийного сброса', res.detail || res.error || res.message || '');
				return;
			}
			var acts = (res && Array.isArray(res.actions)) ? res.actions.join('; ') : 'Прямой доступ в интернет восстановлен';
			ui.addNotification(null, E('p', 'Аварийный сброс выполнен: ' + acts), 'warning');
			if (typeof h.fetchTrubaStatus === 'function') h.fetchTrubaStatus(true);
			if (typeof h.fetchProxyData === 'function') h.fetchProxyData(true);
		}).catch(function(err) {
			state.trubaRestoring = false;
			state.trubaRestoreStep = '';
			setBusyBtnState(targetBtn, false);
			showSettingsActionError('Ошибка restoreNativeInternet', (err && (err.detail || err.message)) || '');
		});
	}

	var panicIsBusy = !!((state.trubaActionBusy && state.trubaActionOp === 'restore') || state.trubaRestoring);
	panicBtn = panicIsBusy
		? E('button', {
			'type': 'button',
			'class': 'xui-btn danger is-busy',
			'disabled': 'disabled',
			'aria-busy': 'true',
			'style': BUSY_BTN_STYLE
		}, [icons.svg('alert', { class: 'obs-inline-icon' }), 'Аварийный прямой WAN (Panic Restore)'])
		: (ctx.renderConfirmBtn ? ctx.renderConfirmBtn({
			key: 'truba_panic_restore',
			label: 'Аварийный прямой WAN (Panic Restore)',
			promptText: 'Сбросить перехват и вернуть прямой WAN?',
			btnClass: 'xui-btn danger',
			title: 'Немедленно удалить таблицу inet truba_proxy, очистить ip rule 100..119, убрать dnsmasq drop-in и остановить ядро прокси (< 2 сек)',
			onConfirm: doPanicRestore
		}) : E('button', {
			'type': 'button',
			'class': 'xui-btn danger',
			'click': doPanicRestore
		}, [icons.svg('alert', { class: 'obs-inline-icon' }), 'Аварийный прямой WAN']));

	var maintenanceContent = E('div', { 'class': 'xui-form' }, [
		E('div', { 'class': 'xui-toolbar' }, [
			E('div', { 'class': 'xui-toolbar-left' }, [exportBtn, importBtn, importFileIn]),
			E('div', { 'class': 'xui-toolbar-right' }, [panicBtn])
		])
	]);
	container.appendChild(buildSettingsCollapse(ctx, 'maintenance', 'Резервное копирование и аварийное восстановление', maintenanceContent));
	container.appendChild(E('div', { 'class': 'xui-settings-actions' }, [
		footerStatusHost,
		E('div', { 'class': 'xui-toolbar-right' }, [previewBtn, saveGlobalBtn, applyBtn])
	]));

	syncDirtyUi();
	return container;
}

return baseclass.extend({
	buildProxyDevicesPanel: buildProxyDevicesPanel,
	buildProxyCoreSettingsPanel: buildProxyCoreSettingsPanel
});
