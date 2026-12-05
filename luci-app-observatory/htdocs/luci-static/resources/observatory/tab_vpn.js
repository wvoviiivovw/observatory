'use strict';
'require baseclass';
'require ui';
'require observatory.api as api';
'require observatory.utils as utils';
'require observatory.icons as icons';
'require observatory.vpn_api as vpn_api';
'require observatory.truba_api as truba_api';
'require observatory.vpn_warpscout_ui as vpn_warpscout_ui';

function createVpnTab(ctx) {
	var state = ctx.state;
	var warpscout = null;
	state.vpnData = state.vpnData || null;
	state.vpnSubTab = state.vpnSubTab || 'interfaces';
	state.vpnExpandedPeers = state.vpnExpandedPeers || {};
	state.vpnTestResults = state.vpnTestResults || {};
	state.vpnBusy = state.vpnBusy || {};
	state.warpscoutJobs = state.warpscoutJobs || {};

	function errorText(err, fallback) {
		return String((err && (err.detail || err.message || err.error)) || err || fallback || 'Неизвестная ошибка');
	}
	function notifyError(prefix, err) {
		ui.addNotification(null, E('p', {}, prefix + ': ' + errorText(err)), 'danger');
	}
	function checkResponse(res, fallback) {
		if (!res || res.ok !== true) throw new Error((res && (res.error || res.message)) || fallback || 'RPC не подтвердил операцию');
		return res;
	}
	function copyText(text) {
		var value = String(text || '');
		if (navigator.clipboard && navigator.clipboard.writeText)
			return navigator.clipboard.writeText(value);
		return new Promise(function(resolve, reject) {
			var area = E('textarea', { 'style': 'position:fixed;left:-9999px;' }, value);
			document.body.appendChild(area);
			area.select();
			try { document.execCommand('copy') ? resolve() : reject(new Error('copy failed')); }
			catch (err) { reject(err); }
			document.body.removeChild(area);
		});
	}
	function copyWithNotice(text, label) {
		return copyText(text).then(function() {
			ui.addNotification(null, E('p', {}, (label || 'Текст') + ' скопирован'), 'info');
		}).catch(function(err) { notifyError('Не удалось скопировать', err); });
	}
	function downloadText(filename, text, mime) {
		var blob = new Blob([String(text || '')], { type: mime || 'text/plain;charset=utf-8' });
		var url = URL.createObjectURL(blob);
		var link = E('a', { 'href': url, 'download': filename });
		document.body.appendChild(link);
		link.click();
		document.body.removeChild(link);
		setTimeout(function() { URL.revokeObjectURL(url); }, 0);
	}
	function applyTheme(backdrop) {
		var src = document.querySelector('.sm-wrap') || document.documentElement;
		['data-sm-theme', 'data-sm-mode', 'data-sm-density', 'data-sm-font', 'data-sm-font-size'].forEach(function(attr) {
			var value = src && src.getAttribute(attr);
			if (value) backdrop.setAttribute(attr, value);
		});
	}
	function openModal(opts) {
		opts = opts || {};
		var previousFocus = document.activeElement;
		var titleId = 'obs-vpn-modal-title-' + Date.now();
		var body = E('div', { 'class': 'xui-modal-body' });
		var foot = E('div', { 'class': 'xui-modal-foot' });
		var modalEl = E('div', { 'class': 'xui-modal' + (opts.wide ? ' wide' : ''), 'role': 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId });
		var backdrop = E('div', { 'class': 'xui-modal-backdrop obs-vpn-modal' }, modalEl);
		var closed = false;
		applyTheme(backdrop);
		function close() {
			if (closed) return;
			closed = true;
			document.removeEventListener('keydown', onKey);
			if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
			if (previousFocus && previousFocus.isConnected) previousFocus.focus({ preventScroll: true });
			if (opts.onClose) opts.onClose();
			if (state.vpnRenderDeferred && canRender()) refreshPanel(true);
		}
		function onKey(ev) { if (ev.key === 'Escape') { ev.preventDefault(); close(); } }
		modalEl.appendChild(E('div', { 'class': 'xui-modal-head' }, [
			E('span', { 'id': titleId }, opts.title || ''),
			E('button', { 'type': 'button', 'class': 'xui-icon-btn', 'aria-label': 'Закрыть', 'click': close }, icons.svg('close', { size: 15 }))
		]));
		if (opts.content) body.appendChild(opts.content);
		modalEl.appendChild(body);
		(opts.footer || []).forEach(function(el) { if (el) foot.appendChild(el); });
		if (opts.footer && opts.footer.length) modalEl.appendChild(foot);
		backdrop.addEventListener('click', function(ev) { if (ev.target === backdrop && opts.dismissible !== false) close(); });
		document.addEventListener('keydown', onKey);
		document.body.appendChild(backdrop);
		setTimeout(function() {
			var target = body.querySelector('input:not([type="hidden"]), textarea, select, button');
			if (target) target.focus({ preventScroll: true });
		}, 0);
		return { backdrop: backdrop, modal: modalEl, body: body, foot: foot, close: close };
	}
	function formRow(label, control, hint) {
		return E('div', { 'class': 'xui-form-row' }, [
			E('label', { 'class': 'xui-form-label' }, label),
			E('div', { 'class': 'xui-form-ctrl' }, utils.notNull([control, hint ? E('span', { 'class': 'obs-px-field-hint' }, hint) : null]))
		]);
	}
	function inputField(draft, key, opts) {
		opts = opts || {};
		var el = E('input', {
			'type': opts.type || 'text', 'class': 'obs-inp' + (opts.mono === false ? '' : ' obs-mono'),
			'value': draft[key] == null ? '' : String(draft[key]), 'placeholder': opts.placeholder || '',
			'min': opts.min, 'max': opts.max, 'maxlength': opts.maxlength, 'disabled': opts.disabled ? 'disabled' : null
		});
		el.addEventListener('input', function() {
			draft[key] = opts.bool ? el.checked : el.value;
			if (opts.onInput) opts.onInput(el.value, el);
		});
		return el;
	}
	function selectField(draft, key, choices, onChange) {
		var el = E('select', { 'class': 'obs-inp' }, choices.map(function(c) {
			return E('option', { 'value': c[0], 'selected': String(draft[key] || '') === c[0] ? 'selected' : null }, c[1]);
		}));
		el.addEventListener('change', function() { draft[key] = el.value; if (onChange) onChange(el.value); });
		return el;
	}
	function checkboxField(draft, key, label) {
		var cb = E('input', { 'type': 'checkbox', 'class': 'xui-cb' });
		cb.checked = !!draft[key];
		cb.addEventListener('change', function() { draft[key] = cb.checked; });
		return E('label', { 'class': 'xui-checkbox' }, [cb, E('span', {}, label)]);
	}
	function detailsBox(title, children, open) {
		return E('details', { 'class': 'obs-vpn-details', 'open': open ? 'open' : null }, [E('summary', {}, title), E('div', { 'class': 'obs-vpn-details-body' }, children)]);
	}
	function isBusy() {
		return ctx.hasOpenModal ? ctx.hasOpenModal() : !!document.querySelector('.xui-modal-backdrop');
	}
	function canRender() {
		return !isBusy() && !(ctx.isFormControlFocused && ctx.isFormControlFocused(ctx.contentEl));
	}
	function refreshPanel(force) {
		if (state.activeTab !== 'vpn') return;
		if (!force && !canRender()) { state.vpnRenderDeferred = true; return; }
		state.vpnRenderDeferred = false;
		var host = document.getElementById('sm-vpn-subpanel');
		if (!host) return;
		host.innerHTML = '';
		if (state.vpnSubTab === 'warpscout') host.appendChild(warpscout.buildPanel());
		else if (state.vpnSubTab === 'packages') host.appendChild(buildPackagesPanel());
		else host.appendChild(buildInterfacesPanel());
	}
	function switchSubTab(id) {
		state.vpnSubTab = (id === 'warpscout' || id === 'packages') ? id : 'interfaces';
		var root = document.getElementById('sm-vpn-root');
		if (root) {
			var buttons = root.querySelectorAll('[data-vpn-subtab]');
			for (var i = 0; i < buttons.length; i++) {
				var active = buttons[i].getAttribute('data-vpn-subtab') === state.vpnSubTab;
				buttons[i].className = 'xui-subtab' + (active ? ' active' : '');
				buttons[i].setAttribute('aria-selected', active ? 'true' : 'false');
			}
		}
		refreshPanel(true);
		if (state.vpnSubTab === 'warpscout') fetchWarpscoutStatus(false);
		if (state.vpnSubTab === 'packages') fetchPackages(false);
	}
	function fetchVpnData(force) {
		if (ctx.vpnInFlight && !force) return Promise.resolve(state.vpnData);
		ctx.vpnInFlight = true;
		if (!state.vpnData) state.vpnLoading = true;
		return vpn_api.getVpnData().then(function(res) {
			ctx.vpnInFlight = false;
			state.vpnLoading = false;
			if (!ctx.root.isConnected) return res;
			state.vpnData = res || { ok: false, interfaces: [], error: 'Пустой ответ getVpnData' };
			state.vpnError = res && res.ok === false ? (res.error || res.message || 'Ошибка getVpnData') : null;
			updateVpnInPlace();
			return res;
		}).catch(function(err) {
			ctx.vpnInFlight = false;
			state.vpnLoading = false;
			state.vpnError = errorText(err);
			updateVpnInPlace();
			return null;
		});
	}
	function fetchWarpscoutStatus(force) {
		if (ctx.warpscoutStatusInFlight && !force) return Promise.resolve(state.warpscoutStatus);
		ctx.warpscoutStatusInFlight = true;
		return vpn_api.warpscoutStatus().then(function(res) {
			ctx.warpscoutStatusInFlight = false;
			state.warpscoutStatus = res || { ok: false, installed: false };
			if (state.activeTab === 'vpn' && state.vpnSubTab === 'warpscout' && canRender()) refreshPanel(true);
			return res;
		}).catch(function(err) {
			ctx.warpscoutStatusInFlight = false;
			state.warpscoutStatus = { ok: false, installed: false, error: errorText(err) };
			if (state.activeTab === 'vpn' && state.vpnSubTab === 'warpscout' && canRender()) refreshPanel(true);
			return null;
		});
	}
	function fetchPackages(force) {
		if (!api.callGetSystemPackages || (state.vpnPackagesLoading && !force)) return Promise.resolve(state.sysPackagesData);
		state.vpnPackagesLoading = true;
		return api.callGetSystemPackages().then(function(res) {
			state.vpnPackagesLoading = false;
			state.sysPackagesData = res || {};
			if (state.activeTab === 'vpn' && state.vpnSubTab === 'packages' && canRender()) refreshPanel(true);
			return res;
		}).catch(function(err) {
			state.vpnPackagesLoading = false;
			state.vpnPackagesError = errorText(err);
			if (canRender()) refreshPanel(true);
			return null;
		});
	}
	function updateKpis() {
		var list = (state.vpnData && state.vpnData.interfaces) || [];
		var active = list.filter(function(i) { return i && i.up; }).length;
		var healthy = list.filter(function(i) { return i && i.up && i.handshake_ok; }).length;
		var rx = list.reduce(function(sum, i) { return sum + (Number(i.rx_bytes) || 0); }, 0);
		var tx = list.reduce(function(sum, i) { return sum + (Number(i.tx_bytes) || 0); }, 0);
		var values = { total: list.length, active: active + ' / ' + list.length, handshake: healthy + ' / ' + active, traffic: '↓ ' + utils.fmtBytes(rx) + ' · ↑ ' + utils.fmtBytes(tx) };
		Object.keys(values).forEach(function(k) {
			var el = document.getElementById('sm-vpn-kpi-' + k);
			if (el) el.textContent = String(values[k]);
		});
	}
	function updateVpnInPlace() {
		if (state.activeTab !== 'vpn') return;
		updateKpis();
		if (state.vpnSubTab === 'warpscout' && warpscout) {
			warpscout.updateInPlace();
			return;
		}
		if (canRender()) refreshPanel(true);
		else state.vpnRenderDeferred = true;
	}
	function protoLabel(iface) {
		var p = String(iface.proto || '').toLowerCase();
		if (p.indexOf('amnezia') >= 0 || p === 'awg') return 'AmneziaWG';
		if (p.indexOf('wireguard') >= 0 || p === 'wg') return 'WireGuard';
		if (p.indexOf('openvpn') >= 0) return 'OpenVPN';
		return iface.proto || iface.kind || 'TUN/MASQUE';
	}
	function handshakeMeta(sec, up) {
		if (!up) return { text: 'нет handshake', cls: 'dim' };
		if (sec == null || sec === '' || Number(sec) < 0) return { text: 'нет handshake', cls: 'dim' };
		var n = Number(sec);
		var text = n < 60 ? Math.round(n) + 'с назад' : (n < 3600 ? Math.floor(n / 60) + 'м назад' : Math.floor(n / 3600) + 'ч назад');
		return { text: text, cls: n <= 180 ? 'ok' : 'warn' };
	}
	function routeLabel(iface) {
		var mode = iface.route_mode || 'manual';
		if (mode === 'default') return 'default route · весь трафик';
		if (mode === 'isolated') return 'table ' + (iface.ip4table || 'auto') + ' · изолирован';
		return 'без авто-маршрутов';
	}
	function addToProxy(iface, button) {
		var dev = iface.device || iface.name;
		if (!dev || !truba_api.saveOutbound) return;
		button.disabled = true;
		truba_api.saveOutbound({ name: iface.name + ' VPN', type: 'interface', bind_interface: dev, server: dev, enabled: '1' }).then(function(res) {
			checkResponse(res, 'saveOutbound не выполнен');
			iface.proxy_outbound_id = (res && (res.id || res.outbound_id)) || 'interface:' + dev;
			ui.addNotification(null, E('p', {}, 'Интерфейс ' + dev + ' добавлен в Proxy Outbounds'), 'info');
			refreshPanel(true);
		}).catch(function(err) { notifyError('Ошибка добавления в Proxy', err); }).then(function() { button.disabled = false; });
	}
	function controlInterface(iface, action) {
		var key = iface.name + ':' + action;
		if (state.vpnBusy[key]) return;
		state.vpnBusy[key] = true;
		refreshPanel(true);
		vpn_api.vpnControlInterface(iface.name, action).then(function(res) {
			checkResponse(res, 'Действие не выполнено');
			ui.addNotification(null, E('p', {}, iface.name + ': ' + (action === 'up' ? 'запущен' : (action === 'down' ? 'остановлен' : 'перезапущен'))), 'info');
			return fetchVpnData(true);
		}).catch(function(err) { notifyError('Ошибка управления ' + iface.name, err); }).then(function() {
			delete state.vpnBusy[key];
			refreshPanel(true);
		});
	}
	function testInterface(iface) {
		state.vpnTestResults[iface.name] = { loading: true };
		refreshPanel(true);
		vpn_api.vpnTestInterface(iface.name, 'https://www.gstatic.com/generate_204').then(function(res) {
			state.vpnTestResults[iface.name] = res || { ok: false, error: 'Пустой ответ' };
			refreshPanel(true);
		}).catch(function(err) {
			state.vpnTestResults[iface.name] = { ok: false, error: errorText(err) };
			refreshPanel(true);
		});
	}
	function openExport(iface) {
		var area = E('textarea', { 'class': 'obs-inp obs-mono', 'rows': '18', 'readonly': 'readonly' }, 'Загрузка конфигурации…');
		var modal = openModal({ title: 'Экспорт ' + iface.name, wide: true, content: area, footer: [
			E('button', { 'type': 'button', 'class': 'xui-btn', 'click': function() { copyWithNotice(area.value, 'Конфигурация'); } }, [icons.svg('copy', { class: 'obs-inline-icon' }), 'Копировать']),
			E('button', { 'type': 'button', 'class': 'xui-btn primary', 'click': function() { downloadText(iface.name + '.conf', area.value); } }, [icons.svg('download', { class: 'obs-inline-icon' }), 'Скачать .conf'])
		] });
		vpn_api.vpnExportConf(iface.name).then(function(res) {
			checkResponse(res, 'Экспорт не выполнен');
			area.value = res.conf || '';
		}).catch(function(err) { area.value = 'Ошибка экспорта: ' + errorText(err); });
		return modal;
	}
	function deleteInterface(iface) {
		var removeFw = E('input', { 'type': 'checkbox', 'class': 'xui-cb' });
		removeFw.checked = true;
		var removeBtn = E('button', { 'type': 'button', 'class': 'xui-btn danger' }, 'Удалить интерфейс');
		var modal = openModal({ title: 'Удалить ' + iface.name + '?', content: E('div', { 'class': 'xui-form' }, [
			E('div', { 'class': 'xui-alert warn' }, 'Конфигурация интерфейса и его пиры будут удалены. Действие нельзя отменить.'),
			E('label', { 'class': 'xui-checkbox' }, [removeFw, E('span', {}, 'Очистить привязку к зоне Firewall')])
		]), footer: [E('button', { 'type': 'button', 'class': 'xui-btn ghost', 'click': function() { modal.close(); } }, 'Отмена'), removeBtn] });
		removeBtn.addEventListener('click', function() {
			removeBtn.disabled = true;
			vpn_api.vpnDeleteInterface(iface.name, removeFw.checked).then(function(res) {
				checkResponse(res, 'Удаление не выполнено');
				modal.close();
				ui.addNotification(null, E('p', {}, 'Интерфейс ' + iface.name + ' удалён'), 'info');
				fetchVpnData(true);
			}).catch(function(err) { notifyError('Ошибка удаления', err); removeBtn.disabled = false; });
		});
	}
	function buildPeers(iface) {
		var peers = Array.isArray(iface.peers) ? iface.peers : [];
		if (!peers.length) return null;
		var expanded = !!state.vpnExpandedPeers[iface.name];
		var list = E('div', { 'class': 'obs-vpn-peer-list', 'hidden': expanded ? null : 'hidden' }, peers.map(function(p, idx) {
			var hs = handshakeMeta(p.latest_handshake_sec, true);
			return E('div', { 'class': 'obs-vpn-peer' }, [
				E('div', { 'class': 'xui-toolbar' }, [
					E('strong', {}, p.description || ('Пир ' + (idx + 1))),
					E('span', { 'class': 'obs-pill ' + (p.active ? 'ok' : hs.cls) }, p.active ? 'активен' : hs.text),
					E('span', { 'class': 'obs-mono sm-text-muted', 'title': p.public_key || '' }, String(p.public_key || '—').slice(0, 14) + '…')
				]),
				E('div', { 'class': 'obs-px-field-hint obs-mono' }, (p.endpoint_host ? p.endpoint_host + ':' + (p.endpoint_port || '—') : 'endpoint не задан') + ' · ' + ((p.allowed_ips || []).join(', ') || 'AllowedIPs —')),
				E('div', { 'class': 'obs-px-field-hint' }, '↓ ' + utils.fmtBytes(p.transfer_rx) + ' · ↑ ' + utils.fmtBytes(p.transfer_tx) + (p.persistent_keepalive ? ' · keepalive ' + p.persistent_keepalive + 'с' : '') + (p.disabled ? ' · отключён' : ''))
			]);
		}));
		var toggle = E('button', { 'type': 'button', 'class': 'xui-btn sm ghost', 'aria-expanded': expanded ? 'true' : 'false', 'click': function() {
			state.vpnExpandedPeers[iface.name] = !expanded;
			list.hidden = expanded;
			toggle.setAttribute('aria-expanded', !expanded ? 'true' : 'false');
			toggle.textContent = !expanded ? 'Скрыть пиры' : 'Пиры: ' + peers.length;
		} }, expanded ? 'Скрыть пиры' : 'Пиры: ' + peers.length);
		return E('div', { 'class': 'obs-vpn-peers' }, [toggle, list]);
	}
	function buildInterfaceCard(iface) {
		var hs = handshakeMeta(iface.latest_handshake_sec, iface.up);
		var test = state.vpnTestResults[iface.name];
		var caps = (state.vpnData && state.vpnData.capabilities) || {};
		var endpoint = iface.peers && iface.peers[0] && iface.peers[0].endpoint_host ? iface.peers[0].endpoint_host + ':' + (iface.peers[0].endpoint_port || '—') : '—';
		var actions = [
			E('button', { 'type': 'button', 'class': 'xui-btn sm' + (iface.up ? '' : ' primary'), 'disabled': state.vpnBusy[iface.name + ':' + (iface.up ? 'down' : 'up')] ? 'disabled' : null, 'click': function() { controlInterface(iface, iface.up ? 'down' : 'up'); } }, [icons.svg(iface.up ? 'stop' : 'play', { class: 'obs-inline-icon' }), iface.up ? 'Стоп' : 'Старт']),
			E('button', { 'type': 'button', 'class': 'xui-btn sm', 'click': function() { controlInterface(iface, 'restart'); } }, [icons.svg('refresh', { class: 'obs-inline-icon' }), 'Перезапуск']),
			E('button', { 'type': 'button', 'class': 'xui-btn sm', 'disabled': test && test.loading ? 'disabled' : null, 'click': function() { testInterface(iface); } }, [icons.svg(test && test.loading ? 'spinner' : 'zap', { class: 'obs-inline-icon' + (test && test.loading ? ' obs-icon-spin' : '') }), 'Тест связи']),
			E('button', { 'type': 'button', 'class': 'xui-btn sm', 'click': function() { openVpnEditor(iface, false); } }, [icons.svg('edit', { class: 'obs-inline-icon' }), 'Редактировать']),
			E('button', { 'type': 'button', 'class': 'xui-btn sm', 'click': function() { openExport(iface); } }, [icons.svg('download', { class: 'obs-inline-icon' }), 'Экспорт .conf']),
			E('button', { 'type': 'button', 'class': 'xui-btn sm danger', 'click': function() { deleteInterface(iface); } }, [icons.svg('trash', { class: 'obs-inline-icon' }), 'Удалить'])
		];
		return E('article', { 'class': 'xui-card obs-vpn-card' }, [
			E('div', { 'class': 'xui-card-head obs-vpn-card-head' }, [
				E('div', { 'class': 'obs-vpn-head-main' }, [
					E('div', { 'class': 'obs-vpn-title' }, utils.notNull([
						E('span', { 'class': 'obs-vpn-status-dot ' + (iface.up ? 'up' : 'down') }),
						E('strong', {}, iface.name),
						(iface.device && iface.device !== iface.name) ? E('code', {}, iface.device) : null
					])),
					E('div', { 'class': 'xui-node-meta' }, utils.notNull([
						E('span', { 'class': 'xui-tag ' + (iface.up ? 'direct' : 'muted') }, iface.up ? 'UP' : 'DOWN'),
						E('span', { 'class': 'obs-pill ' + hs.cls }, hs.text),
						E('span', { 'class': 'xui-tag proto' }, protoLabel(iface)),
						iface.managed_by_obs ? E('span', { 'class': 'xui-tag net' }, 'Observatory') : null,
						iface.firewall_zone ? E('span', { 'class': 'xui-tag transport' }, 'fw: ' + iface.firewall_zone) : null,
						E('span', { 'class': 'xui-tag addr' }, routeLabel(iface)),
						iface.proxy_outbound_id ? E('span', { 'class': 'obs-pill ok' }, '✓ в Proxy') : (caps.truba_proxy_installed ? E('button', { 'type': 'button', 'class': 'obs-chip', 'click': function(ev) { addToProxy(iface, ev.currentTarget); } }, '+ В Proxy Outbounds') : null)
					]))
				]),
				E('div', { 'class': 'obs-vpn-live' }, [E('span', { 'class': 'sm-text-rx' }, '↓ ' + utils.fmtSpeed(iface.rx_bps)), E('span', { 'class': 'sm-text-tx' }, '↑ ' + utils.fmtSpeed(iface.tx_bps))])
			]),
			E('div', { 'class': 'xui-card-body' }, utils.notNull([
				E('div', { 'class': 'obs-vpn-meta-grid' }, [
					E('div', {}, [E('span', { 'class': 'obs-label' }, 'Туннельный IP'), E('div', { 'class': 'obs-mono' }, (iface.addresses || []).join(', ') || '—')]),
					E('div', {}, [E('span', { 'class': 'obs-label' }, 'Endpoint'), E('div', { 'class': 'obs-mono' }, endpoint)]),
					E('div', {}, [E('span', { 'class': 'obs-label' }, 'Трафик всего'), E('div', { 'class': 'obs-mono' }, '↓ ' + utils.fmtBytes(iface.rx_bytes) + ' · ↑ ' + utils.fmtBytes(iface.tx_bytes))]),
					E('div', {}, [E('span', { 'class': 'obs-label' }, 'MTU / Пиры'), E('div', { 'class': 'obs-mono' }, (iface.mtu || '—') + ' · ' + (iface.active_peers || 0) + ' активных / ' + (iface.peer_count || (iface.peers || []).length))])
				]),
				test && !test.loading ? E('div', { 'class': 'xui-alert ' + (test.ok !== false && test.reachable !== false ? 'info' : 'err') }, test.ok !== false && test.reachable !== false
					? 'Доступен · ' + (test.delay_ms || '—') + ' мс · выход ' + (test.exit_ip || '—') + ' · ' + [test.country, test.city, test.asn_org].filter(Boolean).join(', ')
					: (test.error || 'Интерфейс недоступен')) : null,
				buildPeers(iface),
				E('div', { 'class': 'obs-vpn-actions' }, actions)
			]))
		]);
	}
	function duplicateAddrNotice(list) {
		var owner = {}, dups = [];
		list.forEach(function(i) {
			var name = i && i.name;
			((i && i.addresses) || []).forEach(function(a) {
				var ip = String(a || '').split('/')[0];
				if (!ip) return;
				if (owner[ip] && owner[ip] !== name) { if (dups.indexOf(ip) < 0) dups.push(ip); }
				else owner[ip] = name;
			});
		});
		if (!dups.length) return null;
		return E('div', { 'class': 'xui-alert info obs-vpn-dup-note' }, [
			E('strong', {}, 'Одинаковый туннельный IP у нескольких интерфейсов: ' + dups.join(', ') + '. '),
			E('span', {}, 'Для WARP это нормально — Cloudflare выдаёт всем клиентам 172.16.0.2/32, а таблицы маршрутизации изолированы, конфликта на роутере нет. Но интерфейсы, созданные через WARP Scout, делят одну WARP-идентичность (одни ключи): держите активным только один из них, иначе Cloudflare будет перебрасывать сессию между туннелями.')
		]);
	}
	function buildInterfacesPanel() {
		var data = state.vpnData;
		if (!data && state.vpnLoading) return E('div', { 'class': 'xui-alert info' }, [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Загрузка VPN-интерфейсов…']);
		if (state.vpnError && !data) return E('div', { 'class': 'xui-alert err' }, state.vpnError);
		var list = (data && data.interfaces) || [];
		if (!list.length) return E('div', { 'class': 'xui-empty' }, [
			E('p', {}, 'VPN-интерфейсы пока не настроены.'),
			E('button', { 'type': 'button', 'class': 'xui-btn primary', 'click': function() { openVpnEditor(null, false); } }, '+ Создать первый VPN')
		]);
		return E('div', { 'class': 'xui-wrap' }, utils.notNull([
			duplicateAddrNotice(list),
			E('div', { 'class': 'obs-vpn-grid' }, list.map(buildInterfaceCard))
		]));
	}
	function defaultDraft(iface) {
		var src = iface || {};
		return {
			original_name: src.name || '', name: src.name || '', device: src.device || '', proto: src.proto || 'wireguard',
			addresses: (src.addresses || []).slice(), addresses_text: (src.addresses || []).join(', '), private_key: '', private_key_set: !!src.private_key_set,
			mtu: src.mtu || 1420, listen_port: src.listen_port || '', route_mode: src.route_mode || 'isolated',
			firewall_zone: src.firewall_zone || 'obs_vpn', add_proxy_outbound: false, disabled: !!src.disabled,
			awg: Object.assign({ jc: 3, jmin: 10, jmax: 50, s1: 0, s2: 0, s3: 0, s4: 0, h1: 1, h2: 2, h3: 3, h4: 4, i1: '', i2: '', i3: '', i4: '', i5: '' }, src.awg || {}),
			peers: (src.peers || [{ description: 'Основной пир', public_key: '', preshared_key: '', endpoint_host: '', endpoint_port: 51820, allowed_ips: ['0.0.0.0/0', '::/0'], persistent_keepalive: 25, disabled: false }]).map(function(p) { return Object.assign({}, p, { allowed_ips: (p.allowed_ips || []).slice() }); })
		};
	}
	function openVpnEditor(iface, importMode) {
		var draft = defaultDraft(iface);
		var editing = !!iface;
		var mode = importMode ? 'import' : 'constructor';
		var saving = false;
		var parseTimer = null;
		var parseSeq = 0;
		var saveBtn = E('button', { 'type': 'button', 'class': 'xui-btn primary' }, editing ? 'Сохранить изменения' : 'Создать VPN');
		var modal = openModal({ title: editing ? 'Редактировать ' + iface.name : 'Новый VPN-интерфейс', wide: true, onClose: function() { if (parseTimer) clearTimeout(parseTimer); }, footer: [
			E('button', { 'type': 'button', 'class': 'xui-btn ghost', 'click': function() { if (!saving) modal.close(); } }, 'Отмена'), saveBtn
		] });
		function renderMode() {
			modal.body.innerHTML = '';
			modal.body.appendChild(E('div', { 'class': 'xui-seg obs-vpn-editor-mode' }, [
				{ id: 'import', label: 'Импорт .conf' }, { id: 'constructor', label: 'Конструктор' }
			].map(function(m) { return E('button', { 'type': 'button', 'class': 'xui-seg-btn' + (mode === m.id ? ' active' : ''), 'click': function() { mode = m.id; renderMode(); } }, m.label); })));
			if (mode === 'import') renderImport(); else renderConstructor();
		}
		function applyParsed(res) {
			var inf = res.interface || {};
			draft.proto = res.proto || (res.is_awg31 ? 'amneziawg' : draft.proto);
			draft.addresses = inf.addresses || [];
			draft.addresses_text = draft.addresses.join(', ');
			draft.private_key = inf.private_key || '';
			draft.private_key_set = !!draft.private_key;
			draft.mtu = inf.mtu || draft.mtu;
			draft.listen_port = inf.listen_port || '';
			draft.dns = inf.dns || [];
			draft.awg = Object.assign(draft.awg, inf.awg || {});
			draft.peers = (res.peers || []).map(function(p) { return Object.assign({ description: 'Импортированный пир', allowed_ips: [], disabled: false }, p); });
			if (!draft.peers.length) draft.peers = defaultDraft(null).peers;
			if (inf.table === 'off') draft.route_mode = 'manual';
			if (!draft.name) draft.name = draft.proto === 'amneziawg' ? 'awg0' : 'wg0';
			mode = 'constructor';
			renderMode();
			ui.addNotification(null, E('p', {}, 'Конфигурация разобрана: проверьте поля и сохраните'), 'info');
		}
		function renderImport() {
			var preview = E('div', { 'class': 'xui-alert info' }, 'Вставьте WireGuard/AmneziaWG .conf или перетащите файл в поле. Содержимое будет разобрано автоматически.');
			var area = E('textarea', { 'class': 'obs-inp obs-mono obs-vpn-import-area', 'rows': '15', 'placeholder': '[Interface]\nPrivateKey = …\nAddress = 10.0.0.2/32\n\n[Peer]\nPublicKey = …' });
			var file = E('input', { 'type': 'file', 'class': 'obs-inp', 'accept': '.conf,.txt' });
			function parse() {
				var raw = area.value.trim();
				if (!raw || raw.indexOf('[Interface]') < 0) return;
				var seq = ++parseSeq;
				preview.className = 'xui-alert info';
				preview.textContent = 'Разбор конфигурации…';
				vpn_api.vpnParseConf(raw).then(function(res) {
					if (seq !== parseSeq) return;
					checkResponse(res, 'Не удалось разобрать .conf');
					applyParsed(res);
				}).catch(function(err) { if (seq === parseSeq) { preview.className = 'xui-alert err'; preview.textContent = errorText(err); } });
			}
			area.addEventListener('input', function() { if (parseTimer) clearTimeout(parseTimer); parseTimer = setTimeout(parse, 500); });
			area.addEventListener('dragover', function(ev) { ev.preventDefault(); area.classList.add('dragover'); });
			area.addEventListener('dragleave', function() { area.classList.remove('dragover'); });
			area.addEventListener('drop', function(ev) { ev.preventDefault(); area.classList.remove('dragover'); if (ev.dataTransfer.files[0]) readFile(ev.dataTransfer.files[0]); });
			function readFile(f) { var reader = new FileReader(); reader.onload = function() { area.value = String(reader.result || ''); parse(); }; reader.readAsText(f); }
			file.addEventListener('change', function() { if (file.files[0]) readFile(file.files[0]); });
			modal.body.appendChild(E('div', { 'class': 'xui-form' }, [file, area, preview]));
		}
		function renderConstructor() {
			var caps = (state.vpnData && state.vpnData.capabilities) || {};
			var form = E('div', { 'class': 'xui-form' });
			var nameInput = inputField(draft, 'name', { placeholder: draft.proto === 'amneziawg' ? 'awg0' : 'wg0', maxlength: 15, disabled: editing, onInput: function(value, el) {
				var valid = /^[a-zA-Z][a-zA-Z0-9_]{0,14}$/.test(value);
				el.setAttribute('aria-invalid', value && !valid ? 'true' : 'false');
			} });
			form.appendChild(E('div', { 'class': 'obs-vpn-form-grid' }, [
				formRow('Имя интерфейса', nameInput, '1..15 символов [a-zA-Z0-9_], начинается с буквы: wg0, awg0, vpn_home.'),
				formRow('Протокол', selectField(draft, 'proto', (['wireguard', 'amneziawg'].indexOf(draft.proto) < 0 ? [[draft.proto, protoLabel(draft)]] : []).concat([['wireguard', 'WireGuard'], ['amneziawg', 'AmneziaWG']]), function() { renderMode(); }), draft.proto === 'amneziawg' && !caps.has_awg_kmod ? 'Внимание: kmod-amneziawg не обнаружен.' : 'AmneziaWG добавляет маскировку пакетов.'),
				formRow('Адреса туннеля', inputField(draft, 'addresses_text', { placeholder: '10.0.0.2/32, fd00::2/128', onInput: function(v) { draft.addresses = v.split(/[\s,]+/).filter(Boolean); } }), 'IP-адреса внутри туннеля, через запятую.'),
				formRow('MTU', inputField(draft, 'mtu', { type: 'number', min: 576, max: 9000, placeholder: '1420' }), 'Обычно 1420; для WARP часто 1280.'),
				formRow('Порт прослушивания (опц.)', inputField(draft, 'listen_port', { type: 'number', min: 1, max: 65535, placeholder: '51820' }))
			]));
			var keyInput = inputField(draft, 'private_key', { placeholder: editing && draft.private_key_set ? '•••••• (ключ уже сохранён)' : 'PrivateKey' });
			var publicHost = E('div', { 'class': 'obs-vpn-public-key' });
			form.appendChild(formRow('Приватный ключ', E('div', { 'class': 'xui-input-group' }, [keyInput, E('button', { 'type': 'button', 'class': 'xui-btn', 'click': function() {
				vpn_api.vpnGenKeypair(draft.proto).then(function(res) {
					checkResponse(res, 'Генерация ключей не выполнена');
					draft.private_key = res.private_key || ''; keyInput.value = draft.private_key; draft.private_key_set = true;
					publicHost.innerHTML = '';
					publicHost.appendChild(E('div', { 'class': 'xui-alert info' }, [E('code', {}, res.public_key || '—'), E('button', { 'type': 'button', 'class': 'xui-btn sm', 'click': function() { copyWithNotice(res.public_key, 'Публичный ключ'); } }, 'Копировать')]));
				}).catch(function(err) { notifyError('Ошибка генерации ключей', err); });
			} }, [icons.svg('key', { class: 'obs-inline-icon' }), 'Сгенерировать ключи'])])));
			form.appendChild(publicHost);
			form.appendChild(E('fieldset', { 'class': 'obs-vpn-fieldset' }, [E('legend', {}, 'Маршрутизация'), E('div', { 'class': 'obs-vpn-route-options' }, [
				['isolated', 'Изолированный (для Proxy / выборочной маршрутизации)', 'Рекомендуется: основной WAN не меняется, создаётся отдельная таблица 120..149.'],
				['default', 'Весь трафик роутера', 'Туннель становится маршрутом по умолчанию для всего роутера.'],
				['manual', 'Вручную (без авто-маршрутов)', 'Только интерфейс; маршруты настраиваются отдельно.']
			].map(function(r) {
				var radio = E('input', { 'type': 'radio', 'name': 'obs-vpn-route', 'value': r[0] }); radio.checked = draft.route_mode === r[0];
				radio.addEventListener('change', function() { if (radio.checked) draft.route_mode = r[0]; });
				return E('label', { 'class': 'obs-vpn-route-option' }, [radio, E('span', {}, [E('strong', {}, r[1]), E('small', {}, r[2])])]);
			}))]));
			var zones = [['obs_vpn', 'obs_vpn (создать автоматически с NAT и MTU-fix)']];
			(((state.vpnData || {}).firewall_zones) || []).forEach(function(z) { var name = typeof z === 'string' ? z : z.name; if (name && name !== 'obs_vpn') zones.push([name, name]); });
			form.appendChild(E('div', { 'class': 'obs-vpn-form-grid' }, utils.notNull([
				formRow('Firewall зона', selectField(draft, 'firewall_zone', zones), 'Определяет NAT и разрешённый транзит.'),
				caps.truba_proxy_installed ? formRow('Интеграция', checkboxField(draft, 'add_proxy_outbound', 'Добавить интерфейс в Proxy Outbounds')) : null
			])));
			if (draft.proto === 'amneziawg') {
				var baseKeys = ['jc', 'jmin', 'jmax', 's1', 's2', 's3', 's4', 'h1', 'h2', 'h3', 'h4', 'i1', 'i2', 'i3', 'i4', 'i5'];
				var awg31Keys = ['content_padding_addition', 'rekey_after_time', 'rekey_timeout', 'reject_after_time', 'keepalive_timeout', 'max_handshake_attempts', 'header_protection_key'];
				form.appendChild(detailsBox('Параметры AmneziaWG', [
					E('div', { 'class': 'obs-vpn-awg-grid' }, baseKeys.map(function(k) { return formRow(k.toUpperCase(), inputField(draft.awg, k, { placeholder: k === 'i1' || k === 'i2' || k === 'i3' || k === 'i4' || k === 'i5' ? 'не задано' : '0' })); })),
					detailsBox('AmneziaWG 3.1', [E('div', { 'class': 'obs-vpn-awg-grid' }, awg31Keys.map(function(k) { return formRow(k, inputField(draft.awg, k)); })), E('div', { 'class': 'xui-toolbar-left' }, [checkboxField(draft.awg, 'random_trailers', 'RandomTrailers'), checkboxField(draft.awg, 'disable_cookies', 'DisableCookies')])], false)
				], true));
			}
			var peersHost = E('div', { 'class': 'obs-vpn-peer-editor-list' });
			function renderPeers() {
				peersHost.innerHTML = '';
				draft.peers.forEach(function(p, idx) {
					peersHost.appendChild(E('div', { 'class': 'obs-vpn-peer-editor' }, [
						E('div', { 'class': 'xui-toolbar' }, [E('strong', {}, 'Пир ' + (idx + 1)), E('button', { 'type': 'button', 'class': 'xui-icon-btn danger', 'title': 'Удалить пира', 'click': function() { draft.peers.splice(idx, 1); renderPeers(); } }, icons.svg('trash', { size: 14 }))]),
						E('div', { 'class': 'obs-vpn-form-grid' }, [
							formRow('Описание', inputField(p, 'description', { mono: false, placeholder: 'Основной сервер' })),
							formRow('PublicKey', inputField(p, 'public_key')),
							formRow('PresharedKey (опц.)', inputField(p, 'preshared_key')),
							formRow('Endpoint host', inputField(p, 'endpoint_host', { placeholder: 'vpn.example.com или IP' })),
							formRow('Endpoint port', inputField(p, 'endpoint_port', { type: 'number', min: 1, max: 65535 })),
							formRow('AllowedIPs', inputField(p, 'allowed_ips_text', { placeholder: '0.0.0.0/0, ::/0', onInput: function(v) { p.allowed_ips = v.split(/[\s,]+/).filter(Boolean); } })),
							formRow('PersistentKeepalive', inputField(p, 'persistent_keepalive', { type: 'number', min: 0, max: 65535 })),
							formRow('Состояние', checkboxField(p, 'disabled', 'Отключить этого пира'))
						])
					]));
				});
			}
			draft.peers.forEach(function(p) { p.allowed_ips_text = (p.allowed_ips || []).join(', '); });
			renderPeers();
			form.appendChild(E('fieldset', { 'class': 'obs-vpn-fieldset' }, [E('legend', {}, 'Пиры'), peersHost, E('button', { 'type': 'button', 'class': 'xui-btn sm', 'click': function() { draft.peers.push({ description: '', public_key: '', preshared_key: '', endpoint_host: '', endpoint_port: 51820, allowed_ips: ['0.0.0.0/0'], allowed_ips_text: '0.0.0.0/0', persistent_keepalive: 25, disabled: false }); renderPeers(); } }, '+ Добавить пира')]));
			modal.body.appendChild(form);
		}
		saveBtn.addEventListener('click', function() {
			if (saving) return;
			if (mode === 'import') { ui.addNotification(null, E('p', {}, 'Сначала вставьте и разберите .conf'), 'warning'); return; }
			if (!/^[a-zA-Z][a-zA-Z0-9_]{0,14}$/.test(String(draft.name || ''))) { ui.addNotification(null, E('p', {}, 'Укажите корректное имя интерфейса (1..15 символов [a-zA-Z0-9_], начинается с буквы)'), 'warning'); return; }
			saving = true; saveBtn.disabled = true; saveBtn.textContent = 'Сохранение…';
			var payload = Object.assign({}, draft, { addresses: draft.addresses || [], peers: draft.peers || [] });
			vpn_api.vpnSaveInterface(payload).then(function(res) {
				checkResponse(res, 'Сохранение не выполнено');
				modal.close();
				ui.addNotification(null, E('p', {}, 'Интерфейс ' + (res.name || draft.name) + ' сохранён' + ((res.warnings || []).length ? '; предупреждения: ' + res.warnings.join('; ') : '')), (res.warnings || []).length ? 'warning' : 'info');
				fetchVpnData(true);
			}).catch(function(err) { notifyError('Ошибка сохранения VPN', err); }).then(function() { saving = false; saveBtn.disabled = false; saveBtn.textContent = editing ? 'Сохранить изменения' : 'Создать VPN'; });
		});
		renderMode();
		return modal;
	}
	function packageInstalled(packages, name) {
		if (!packages) return null;
		var list = Array.isArray(packages) ? packages : (packages.packages || packages.items || packages.installed || []);
		if (!Array.isArray(list)) return null;
		for (var i = 0; i < list.length; i++) {
			var p = list[i];
			if (p === name || (p && (p.pkg === name || p.name === name))) return typeof p === 'object' && p.installed !== undefined ? !!p.installed : true;
		}
		return false;
	}
	function buildPackagesPanel() {
		var caps = (state.vpnData && state.vpnData.capabilities) || {};
		var defs = [
			{ name: 'kmod-wireguard', desc: 'Kernel WireGuard', installed: !!caps.has_wg_kmod, api: true },
			{ name: 'wireguard-tools', desc: 'wg, генерация ключей', installed: !!caps.has_wg, api: true },
			{ name: 'kmod-amneziawg', desc: 'Kernel AmneziaWG', installed: !!caps.has_awg_kmod, api: true },
			{ name: 'amneziawg-tools', desc: 'awg и утилиты', installed: !!caps.has_awg, api: true },
			{ name: 'openvpn-openssl', desc: 'OpenVPN с OpenSSL', installed: !!caps.has_openvpn, api: true },
			{ name: 'warpscout', desc: 'WARP регистрация и сканер', installed: !!caps.has_warpscout, job: true }
		];
		return E('div', { 'class': 'xui-wrap' }, utils.notNull([
			E('div', { 'class': 'xui-alert info' }, 'Проверяются реальные возможности роутера. Установка системных пакетов требует свободного Flash; WARP Scout можно временно установить в RAM.'),
			state.vpnPackagesError ? E('div', { 'class': 'xui-alert warn' }, state.vpnPackagesError) : null,
			E('div', { 'class': 'obs-vpn-package-grid' }, defs.map(function(p) {
				var installed = p.installed || packageInstalled(state.sysPackagesData, p.name) === true;
				var btn = E('button', { 'type': 'button', 'class': 'xui-btn sm' + (installed ? ' ghost' : ' primary'), 'disabled': installed ? 'disabled' : null, 'click': function() {
					if (installed) return;
					btn.disabled = true; btn.textContent = 'Установка…';
					var promise = p.job ? vpn_api.runVpnJob('warpscout-install', { storage: 'flash' }) : api.callInstallSystemPackages([p.name], '', true);
					Promise.resolve(promise).then(function(res) { checkResponse(res, 'Установка не выполнена'); ui.addNotification(null, E('p', {}, p.name + ' установлен'), 'info'); return fetchVpnData(true); }).catch(function(err) { notifyError('Ошибка установки ' + p.name, err); btn.disabled = false; btn.textContent = 'Установить'; });
				} }, installed ? '✓ Установлен' : 'Установить');
				return E('section', { 'class': 'xui-card' }, [E('div', { 'class': 'xui-card-head' }, [E('code', {}, p.name), E('span', { 'class': 'obs-pill ' + (installed ? 'ok' : 'warn') }, installed ? 'доступен' : 'отсутствует')]), E('div', { 'class': 'xui-card-body' }, [E('p', {}, p.desc), btn])]);
			})),
			E('div', { 'class': 'xui-card' }, [E('div', { 'class': 'xui-card-body obs-vpn-meta-grid' }, [
				E('div', {}, [E('span', { 'class': 'obs-label' }, 'Flash свободно'), E('strong', {}, utils.fmtBytes((caps.flash_free_kb || 0) * 1024))]),
				E('div', {}, [E('span', { 'class': 'obs-label' }, 'RAM свободно'), E('strong', {}, utils.fmtBytes((caps.ram_free_kb || 0) * 1024))]),
				E('div', {}, [E('span', { 'class': 'obs-label' }, 'Архитектура WARP Scout'), E('strong', {}, caps.warpscout_arch || caps.warpscout_arch_raw || '—')])
			])])
		]));
	}
	function buildVpnTab() {
		if (!warpscout) warpscout = vpn_warpscout_ui.create(ctx, {
			openModal: openModal, formRow: formRow, inputField: inputField, selectField: selectField, checkboxField: checkboxField,
			detailsBox: detailsBox, copyText: copyText, copyWithNotice: copyWithNotice, downloadText: downloadText,
			refreshPanel: refreshPanel, fetchVpnData: fetchVpnData, fetchWarpscoutStatus: fetchWarpscoutStatus,
			notifyError: notifyError, checkResponse: checkResponse, errorText: errorText
		});
		var root = E('div', { 'id': 'sm-vpn-root', 'class': 'xui-wrap' });
		var toolbar = E('div', { 'class': 'xui-toolbar' }, [
			E('div', { 'class': 'xui-toolbar-left' }, [
				E('strong', { 'class': 'xui-section-title' }, [icons.svg('vpn', { class: 'obs-inline-icon' }), ' VPN Control Center']),
				E('span', { 'class': 'obs-pill info' }, 'WireGuard · AmneziaWG · WARP')
			]),
			E('div', { 'class': 'xui-toolbar-right' }, [
				E('button', { 'type': 'button', 'class': 'xui-btn primary', 'click': function() { openVpnEditor(null, false); } }, [icons.svg('plus', { class: 'obs-inline-icon' }), 'Новый VPN']),
				E('button', { 'type': 'button', 'class': 'xui-btn', 'click': function() { openVpnEditor(null, true); } }, [icons.svg('upload', { class: 'obs-inline-icon' }), 'Импорт .conf']),
				E('button', { 'type': 'button', 'class': 'xui-btn', 'click': function() { switchSubTab('warpscout'); } }, [icons.svg('radar', { class: 'obs-inline-icon' }), 'WARP Scout']),
				E('button', { 'type': 'button', 'class': 'xui-btn icon-only', 'title': 'Обновить', 'click': function() { fetchVpnData(true); fetchWarpscoutStatus(true); } }, icons.svg('refresh', { size: 15 }))
			])
		]);
		root.appendChild(toolbar);
		root.appendChild(E('div', { 'class': 'obs-kpis' }, [
			['total', 'VPN интерфейсы', 'cyan'], ['active', 'Активные (UP)', 'mint'], ['handshake', 'Handshake OK', 'mint'], ['traffic', 'Трафик RX / TX', 'cyan']
		].map(function(k) { return E('div', { 'class': 'obs-kpi ' + k[2] }, [E('span', { 'class': 'obs-label' }, k[1]), E('div', { 'id': 'sm-vpn-kpi-' + k[0], 'class': 'v' }, '—')]); })));
		root.appendChild(E('div', { 'class': 'xui-subtabs', 'role': 'tablist', 'aria-label': 'Разделы VPN' }, [
			{ id: 'interfaces', label: 'Интерфейсы' }, { id: 'warpscout', label: 'WARP Scout' }, { id: 'packages', label: 'Пакеты и диагностика' }
		].map(function(t) { return E('button', { 'type': 'button', 'class': 'xui-subtab' + (state.vpnSubTab === t.id ? ' active' : ''), 'data-vpn-subtab': t.id, 'aria-selected': state.vpnSubTab === t.id ? 'true' : 'false', 'click': function() { switchSubTab(t.id); } }, t.label); })));
		root.appendChild(E('div', { 'id': 'sm-vpn-subpanel' }));
		updateKpis();
		refreshPanel(true);
		if (!state.vpnData) setTimeout(function() { fetchVpnData(false); }, 0);
		if (!state.warpscoutStatus) setTimeout(function() { fetchWarpscoutStatus(false); }, 0);
		return root;
	}
	return { buildVpnTab: buildVpnTab, updateVpnInPlace: updateVpnInPlace, fetchVpnData: fetchVpnData, fetchWarpscoutStatus: fetchWarpscoutStatus };
}

return baseclass.extend({ create: createVpnTab });
