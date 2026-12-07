'use strict';
'require baseclass';
'require ui';
'require observatory.api as api';
'require observatory.utils as utils';
'require observatory.icons as icons';
'require observatory.vpn_api as vpn_api';
'require observatory.truba_api as truba_api';
'require observatory.vpn_warpscout_ui as vpn_warpscout_ui';

var DEFAULT_TEST_URL = 'https://www.gstatic.com/generate_204';

var AWG_PRESETS = [
	{
		id: 'awg10',
		label: 'AWG 1.0 (стандарт)',
		vals: {
			jc: 4, jmin: 40, jmax: 70, s1: 0, s2: 0, s3: 0, s4: 0,
			h1: 1, h2: 2, h3: 3, h4: 4,
			i1: '', i2: '', i3: '', i4: '', i5: '',
			content_padding_addition: '', random_trailers: false, disable_cookies: false
		}
	},
	{
		id: 'awg20',
		label: 'AWG 2.0 + I1 QUIC',
		vals: {
			jc: 6, jmin: 10, jmax: 50, s1: 0, s2: 0, s3: 0, s4: 0,
			h1: 1, h2: 2, h3: 3, h4: 4,
			i1: '<b 0xc700000001><r 8><b 0x00000000><r 16>',
			i2: '', i3: '', i4: '', i5: '',
			content_padding_addition: '', random_trailers: false, disable_cookies: false
		}
	},
	{
		id: 'awg31',
		label: 'AWG 3.1 + Padding',
		vals: {
			jc: 6, jmin: 10, jmax: 50, s1: 0, s2: 0, s3: 0, s4: 0,
			h1: 1, h2: 2, h3: 3, h4: 4,
			i1: '<b 0xc700000001><r 8><b 0x00000000><r 16>',
			i2: '', i3: '', i4: '', i5: '',
			content_padding_addition: '16-128',
			random_trailers: true, disable_cookies: false
		}
	},
	{
		id: 'clear',
		label: 'Очистить',
		vals: {
			jc: 0, jmin: 0, jmax: 0, s1: 0, s2: 0, s3: 0, s4: 0,
			h1: 1, h2: 2, h3: 3, h4: 4,
			i1: '', i2: '', i3: '', i4: '', i5: '',
			content_padding_addition: '', rekey_after_time: '', rekey_timeout: '',
			reject_after_time: '', keepalive_timeout: '', max_handshake_attempts: '',
			header_protection_key: '', random_trailers: false, disable_cookies: false
		}
	}
];

function createVpnTab(ctx) {
	var state = ctx.state;
	var warpscout = null;
	state.vpnData = state.vpnData || null;
	state.vpnSubTab = state.vpnSubTab || 'interfaces';
	state.vpnFilter = state.vpnFilter || 'all';
	state.vpnSearch = state.vpnSearch || '';
	state.vpnExpandedPeers = state.vpnExpandedPeers || {};
	state.vpnTestResults = state.vpnTestResults || {};
	state.vpnTestUrls = state.vpnTestUrls || {};
	state.vpnTestUrlOpen = state.vpnTestUrlOpen || {};
	state.vpnBusy = state.vpnBusy || {};
	state.vpnPeerBusy = state.vpnPeerBusy || {};
	state.vpnPkgWsStorage = state.vpnPkgWsStorage || 'flash';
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
		var curVal = draft[key] == null ? '' : String(draft[key]);
		var el = E('select', { 'class': 'obs-inp' }, choices.map(function(c) {
			return E('option', { 'value': c[0], 'selected': curVal === c[0] ? 'selected' : null }, c[1]);
		}));
		el.addEventListener('change', function() { draft[key] = el.value; if (onChange) onChange(el.value); });
		return el;
	}
	function checkboxField(draft, key, label, onChange) {
		var cb = E('input', { 'type': 'checkbox', 'class': 'xui-cb' });
		cb.checked = !!draft[key];
		cb.addEventListener('change', function() {
			draft[key] = cb.checked;
			if (onChange) onChange(cb.checked);
		});
		return E('label', { 'class': 'xui-checkbox' }, [cb, E('span', {}, label)]);
	}
	function detailsBox(title, children, open) {
		return E('details', { 'class': 'obs-vpn-details', 'open': open ? 'open' : null }, [
			E('summary', {}, title),
			E('div', { 'class': 'obs-vpn-details-body' }, utils.notNull(children))
		]);
	}
	function firewallZoneChoices(currentVal) {
		var data = state.vpnData || {};
		var detail = Array.isArray(data.firewall_zones_detail) ? data.firewall_zones_detail : [];
		var plain = Array.isArray(data.firewall_zones) ? data.firewall_zones : [];
		var seen = {};
		var obsExists = null;
		detail.forEach(function(z) {
			if (z && z.name === 'obs_vpn') obsExists = z;
		});
		if (!obsExists && plain.indexOf('obs_vpn') >= 0) obsExists = { name: 'obs_vpn', masq: true };
		var choices = [
			['obs_vpn', obsExists
				? ('obs_vpn (существует' + (obsExists.masq ? ', masq' : '') + ')')
				: 'obs_vpn (создать с NAT и MTU-fix)']
		];
		seen['obs_vpn'] = true;
		if (detail.length) {
			detail.forEach(function(z) {
				if (!z || !z.name || seen[z.name]) return;
				seen[z.name] = true;
				var tags = [];
				if (z.masq) tags.push('masq');
				if (z.mtu_fix) tags.push('mtu-fix');
				choices.push([z.name, z.name + (tags.length ? ' (' + tags.join(', ') + ')' : '')]);
			});
		} else {
			plain.forEach(function(z) {
				var name = typeof z === 'string' ? z : (z && z.name);
				if (!name || seen[name]) return;
				seen[name] = true;
				choices.push([name, name]);
			});
		}
		if (currentVal && !seen[currentVal]) {
			choices.push([currentVal, currentVal]);
		}
		choices.push(['', 'Без зоны (не менять firewall)']);
		return choices;
	}
	function wanInterfaceChoices(currentVal) {
		var data = state.vpnData || {};
		var list = Array.isArray(data.wan_interfaces) ? data.wan_interfaces : [];
		var choices = [['', 'Авто (маршрут по умолчанию)']];
		var seen = { '': true };
		list.forEach(function(w) {
			if (!w) return;
			var val = String(w.device || w.name || '').trim();
			if (!val || seen[val]) return;
			seen[val] = true;
			var parts = [w.name || val];
			if (w.device && w.device !== w.name) parts[0] += ' (' + w.device + ')';
			if (w.zone) parts.push(w.zone);
			if (Array.isArray(w.ips) && w.ips.length) parts.push(w.ips[0]);
			if (w.up === false) parts.push('DOWN');
			choices.push([val, parts.join(' · ')]);
		});
		if (currentVal && !seen[currentVal]) {
			choices.push([currentVal, currentVal]);
		}
		return choices;
	}
	function isBusy() {
		return ctx.hasOpenModal ? ctx.hasOpenModal() : !!document.querySelector('.xui-modal-backdrop');
	}
	function canRender() {
		return !isBusy() && !(ctx.isFormControlFocused && ctx.isFormControlFocused(ctx.contentEl));
	}
	function isWgProto(iface) {
		var p = String((iface && iface.proto) || '').toLowerCase();
		return p === 'wireguard' || p === 'amneziawg';
	}
	function isUciInterface(iface) {
		if (!iface) return false;
		if (iface.uci === false || iface.is_uci === false || iface.unmanaged === true || iface.source === 'kernel') return false;
		if (iface.uci === true || iface.is_uci === true || iface.source === 'uci') return true;
		if (iface.managed_by_obs || iface.private_key_set || iface.firewall_zone || iface.ip4table || iface.ip6table || iface.tunlink || iface.disabled) return true;
		var peers = Array.isArray(iface.peers) ? iface.peers : [];
		if (peers.some(function(p) { return p && p.id && String(p.id).indexOf('live_') !== 0; })) return true;
		if (iface.uptime && Number(iface.uptime) > 0) return true;
		return false;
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
			updateTopbarPills();
			if (state.activeTab === 'vpn' && state.vpnSubTab === 'warpscout' && canRender()) refreshPanel(true);
			return res;
		}).catch(function(err) {
			ctx.warpscoutStatusInFlight = false;
			state.warpscoutStatus = { ok: false, installed: false, error: errorText(err) };
			updateTopbarPills();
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
	function buildCapPills() {
		var caps = (state.vpnData && state.vpnData.capabilities) || {};
		var ws = state.warpscoutStatus || {};
		var hasWg = !!(caps.has_wg_kmod || caps.has_wg);
		var hasAwg = !!(caps.has_awg_kmod || caps.has_awg);
		var hasWs = !!(caps.has_warpscout || ws.installed);
		var wsVer = caps.warpscout_version || ws.version || '';
		var pills = utils.notNull([
			hasWg ? E('span', { 'class': 'obs-pill ok' }, 'WG') : null,
			hasAwg ? E('span', { 'class': 'obs-pill ok' }, caps.has_awg31 ? 'AWG 3.1' : 'AWG') : null,
			hasWs ? E('span', { 'class': 'obs-pill info' }, 'WARP Scout' + (wsVer ? ' ' + (wsVer.charAt(0) === 'v' ? wsVer : 'v' + wsVer) : '')) : null
		]);
		if (!pills.length) {
			pills.push(E('span', { 'class': 'obs-pill dim' }, 'WireGuard · AmneziaWG · WARP'));
		}
		return pills;
	}
	function updateTopbarPills() {
		var host = document.getElementById('sm-vpn-cap-pills');
		if (host) {
			host.innerHTML = '';
			buildCapPills().forEach(function(el) { host.appendChild(el); });
		}
		var wsLive = document.getElementById('sm-vpn-ws-live');
		if (wsLive) {
			var jobs = state.warpscoutJobs || {};
			var anyRunning = Object.keys(jobs).some(function(k) { return jobs[k] && jobs[k].status && jobs[k].status.state === 'running'; });
			var activeBackend = !!(state.warpscoutStatus && state.warpscoutStatus.active_job && state.warpscoutStatus.active_job.job_id);
			wsLive.hidden = !(anyRunning || activeBackend);
		}
	}
	function updateKpis() {
		var list = (state.vpnData && state.vpnData.interfaces) || [];
		var active = list.filter(function(i) { return i && i.up; }).length;
		var healthy = list.filter(function(i) { return i && i.up && i.handshake_ok; }).length;
		var rx = list.reduce(function(sum, i) { return sum + (Number(i.rx_bytes) || 0); }, 0);
		var tx = list.reduce(function(sum, i) { return sum + (Number(i.tx_bytes) || 0); }, 0);
		var rxBps = list.reduce(function(sum, i) { return sum + (Number(i.rx_bps) || 0); }, 0);
		var txBps = list.reduce(function(sum, i) { return sum + (Number(i.tx_bps) || 0); }, 0);
		var values = {
			total: list.length,
			active: active + ' / ' + list.length,
			handshake: healthy + ' / ' + active,
			traffic: '↓ ' + utils.fmtBytes(rx) + ' · ↑ ' + utils.fmtBytes(tx)
		};
		Object.keys(values).forEach(function(k) {
			var el = document.getElementById('sm-vpn-kpi-' + k);
			if (el) el.textContent = String(values[k]);
		});
		var sub = document.getElementById('sm-vpn-kpi-traffic-sub');
		if (sub) {
			sub.textContent = '↓ ' + utils.fmtSpeed(rxBps) + ' · ↑ ' + utils.fmtSpeed(txBps);
		}
		var tabCount = document.getElementById('sm-vpn-tab-count');
		if (tabCount) tabCount.textContent = String(list.length);
		updateTopbarPills();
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
	function protoCategory(iface) {
		var p = String((iface && iface.proto) || '').toLowerCase();
		if (p.indexOf('amnezia') >= 0 || p === 'awg') return 'amneziawg';
		if (p.indexOf('wireguard') >= 0 || p === 'wg') return 'wireguard';
		return 'other';
	}
	function handshakeMeta(sec, up) {
		if (!up) return { text: 'нет handshake', cls: 'dim' };
		if (sec == null || sec === '' || Number(sec) < 0) return { text: 'нет handshake', cls: 'dim' };
		var n = Number(sec);
		var text = n < 60 ? Math.round(n) + 'с назад' : (n < 3600 ? Math.floor(n / 60) + 'м назад' : Math.floor(n / 3600) + 'ч назад');
		return { text: text, cls: n <= 180 ? 'ok' : 'warn' };
	}
	function routePillMeta(iface) {
		var mode = iface.route_mode || 'manual';
		if (mode === 'isolated') return { text: 'table ' + (iface.ip4table || 'auto'), cls: 'info' };
		if (mode === 'default') return { text: 'default', cls: 'dim' };
		return { text: 'manual', cls: 'dim' };
	}
	function computeDuplicateIps(interfaces) {
		var ipToIfaces = {};
		(interfaces || []).forEach(function(iface) {
			if (!iface || !iface.up) return;
			(iface.addresses || []).forEach(function(addr) {
				var ip = String(addr || '').split('/')[0].trim().toLowerCase();
				if (!ip) return;
				if (!ipToIfaces[ip]) ipToIfaces[ip] = [];
				if (ipToIfaces[ip].indexOf(iface.name) < 0) ipToIfaces[ip].push(iface.name);
			});
		});
		var conflictsByIface = {};
		Object.keys(ipToIfaces).forEach(function(ip) {
			var names = ipToIfaces[ip];
			if (names.length >= 2) {
				names.forEach(function(n) {
					if (!conflictsByIface[n]) conflictsByIface[n] = [];
					conflictsByIface[n].push(ip + ' (' + names.join(', ') + ')');
				});
			}
		});
		return conflictsByIface;
	}
	function buildSavePayloadFromInterface(iface, peersOverride) {
		var srcPeers = Array.isArray(peersOverride) ? peersOverride : (iface.peers || []);
		var cleanPeers = srcPeers.map(function(p) {
			var out = {
				id: p.id || '',
				description: p.description || '',
				public_key: p.public_key || '',
				preshared_key: p.preshared_key || '',
				clear_preshared_key: !!p.clear_preshared_key,
				endpoint_host: p.endpoint_host || '',
				endpoint_port: p.endpoint_port || '',
				allowed_ips: Array.isArray(p.allowed_ips) ? p.allowed_ips.slice() : [],
				route_allowed_ips: !!p.route_allowed_ips,
				persistent_keepalive: p.persistent_keepalive != null ? p.persistent_keepalive : 25,
				disabled: !!p.disabled
			};
			if (out.id && String(out.id).indexOf('live_') === 0) out.id = '';
			return out;
		});
		var fwZone = iface.firewall_zone == null ? '' : String(iface.firewall_zone);
		return {
			original_name: iface.name || '',
			name: iface.name || '',
			proto: iface.proto || 'wireguard',
			addresses: Array.isArray(iface.addresses) ? iface.addresses.slice() : [],
			dns: Array.isArray(iface.dns) ? iface.dns.slice() : [],
			peerdns: iface.peerdns !== undefined ? !!iface.peerdns : false,
			mtu: iface.mtu || 1420,
			listen_port: iface.listen_port || '',
			private_key: '',
			private_key_set: !!iface.private_key_set,
			route_mode: iface.route_mode || 'isolated',
			ip4table: iface.route_mode === 'isolated' ? (iface.ip4table || '') : '',
			tunlink: iface.tunlink || '',
			fwmark: iface.fwmark || '',
			metric: iface.metric != null ? iface.metric : '',
			nohostroute: !!iface.nohostroute,
			firewall_zone: fwZone,
			create_fw_zone: fwZone === 'obs_vpn',
			disabled: !!iface.disabled,
			awg: Object.assign({}, iface.awg || {}),
			peers: cleanPeers
		};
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
	function testInterface(iface, customUrl) {
		var url = String(customUrl != null ? customUrl : (state.vpnTestUrls[iface.name] || DEFAULT_TEST_URL)).trim() || DEFAULT_TEST_URL;
		state.vpnTestUrls[iface.name] = url;
		state.vpnTestResults[iface.name] = { loading: true, url: url };
		refreshPanel(true);
		vpn_api.vpnTestInterface(iface.name, url).then(function(res) {
			if (!res || typeof res !== 'object' || (res.ok === undefined && res.reachable === undefined)) {
				state.vpnTestResults[iface.name] = { ok: false, reachable: false, url: url, error: 'Пустой ответ RPC или таймаут проверки' };
			} else {
				state.vpnTestResults[iface.name] = Object.assign({ url: url }, res);
			}
			refreshPanel(true);
		}).catch(function(err) {
			state.vpnTestResults[iface.name] = { ok: false, reachable: false, url: url, error: errorText(err) };
			refreshPanel(true);
		});
	}
	function togglePeerLive(iface, peer) {
		if (!peer || !peer.id || String(peer.id).indexOf('live_') === 0) return;
		var key = iface.name + ':' + peer.id;
		if (state.vpnPeerBusy[key]) return;
		var nextDisabled = !peer.disabled;
		state.vpnPeerBusy[key] = true;
		refreshPanel(true);
		vpn_api.vpnTogglePeer(iface.name, peer.id, nextDisabled).then(function(res) {
			checkResponse(res, 'Не удалось изменить состояние пира');
			ui.addNotification(null, E('p', {}, (peer.description || 'Пир') + ': ' + (nextDisabled ? 'отключён' : 'включён')), 'info');
			return fetchVpnData(true);
		}).catch(function(err) {
			notifyError('Ошибка переключения пира', err);
		}).then(function() {
			delete state.vpnPeerBusy[key];
			refreshPanel(true);
		});
	}
	function openPeerEditorModal(iface, peerIdx) {
		var isNew = peerIdx < 0;
		var src = (!isNew && iface.peers && iface.peers[peerIdx]) ? iface.peers[peerIdx] : null;
		var peerDraft = {
			id: src ? (src.id || '') : '',
			description: src ? (src.description || '') : '',
			public_key: src ? (src.public_key || '') : '',
			preshared_key: '',
			preshared_key_set: src ? !!src.preshared_key_set : false,
			clear_preshared_key: false,
			endpoint_host: src ? (src.endpoint_host || '') : '',
			endpoint_port: src ? (src.endpoint_port || '') : 51820,
			allowed_ips: src && Array.isArray(src.allowed_ips) ? src.allowed_ips.slice() : ['0.0.0.0/0'],
			allowed_ips_text: src && Array.isArray(src.allowed_ips) ? src.allowed_ips.join(', ') : '0.0.0.0/0',
			route_allowed_ips: src ? !!src.route_allowed_ips : false,
			persistent_keepalive: src && src.persistent_keepalive != null ? src.persistent_keepalive : 25,
			disabled: src ? !!src.disabled : false
		};
		var saving = false;
		var pskInput = inputField(peerDraft, 'preshared_key', {
			placeholder: peerDraft.preshared_key_set ? '•••••• (установлен)' : 'необязательно'
		});
		var genPskBtn = E('button', {
			'type': 'button',
			'class': 'xui-btn sm',
			'title': 'Сгенерировать PresharedKey',
			'click': function() {
				genPskBtn.disabled = true;
				vpn_api.vpnGenKeypair(iface.proto).then(function(res) {
					checkResponse(res, 'Генерация PSK не выполнена');
					if (res.preshared_key) {
						peerDraft.preshared_key = res.preshared_key;
						peerDraft.clear_preshared_key = false;
						pskInput.value = res.preshared_key;
						ui.addNotification(null, E('p', {}, 'PresharedKey сгенерирован'), 'info');
					}
				}).catch(function(err) { notifyError('Ошибка генерации PSK', err); }).then(function() { genPskBtn.disabled = false; });
			}
		}, [icons.svg('key', { size: 13, class: 'obs-inline-icon' }), 'Сгенерировать']);

		var saveBtn = E('button', { 'type': 'button', 'class': 'xui-btn primary' }, isNew ? 'Добавить пира' : 'Сохранить пира');
		var content = E('div', { 'class': 'xui-form' }, [
			E('div', { 'class': 'obs-vpn-form-grid' }, utils.notNull([
				formRow('Описание', inputField(peerDraft, 'description', { mono: false, placeholder: 'Основной сервер / Телефон' })),
				formRow('PublicKey', inputField(peerDraft, 'public_key', { placeholder: 'Base64 PublicKey пира' })),
				formRow('PresharedKey (опц.)', E('div', { 'class': 'xui-input-group' }, [pskInput, genPskBtn])),
				peerDraft.preshared_key_set ? formRow('Сброс PSK', checkboxField(peerDraft, 'clear_preshared_key', 'Очистить сохранённый PSK')) : null,
				formRow('Endpoint host', inputField(peerDraft, 'endpoint_host', { placeholder: 'vpn.example.com или IP' })),
				formRow('Endpoint port', inputField(peerDraft, 'endpoint_port', { type: 'number', min: 1, max: 65535 })),
				formRow('AllowedIPs', inputField(peerDraft, 'allowed_ips_text', {
					placeholder: '0.0.0.0/0, ::/0',
					onInput: function(v) { peerDraft.allowed_ips = v.split(/[\s,]+/).filter(Boolean); }
				})),
				formRow('PersistentKeepalive (сек)', inputField(peerDraft, 'persistent_keepalive', { type: 'number', min: 0, max: 65535 })),
				formRow('Маршрутизация пира', checkboxField(peerDraft, 'route_allowed_ips', 'Маршрутизировать AllowedIPs')),
				formRow('Состояние', checkboxField(peerDraft, 'disabled', 'Отключить этого пира'))
			]))
		]);
		var modal = openModal({
			title: (isNew ? 'Новый пир · ' : 'Редактировать пира · ') + iface.name,
			wide: true,
			content: content,
			footer: [
				E('button', { 'type': 'button', 'class': 'xui-btn ghost', 'click': function() { if (!saving) modal.close(); } }, 'Отмена'),
				saveBtn
			]
		});
		saveBtn.addEventListener('click', function() {
			if (saving) return;
			if (!String(peerDraft.public_key || '').trim()) {
				ui.addNotification(null, E('p', {}, 'Укажите PublicKey пира'), 'warning');
				return;
			}
			saving = true;
			saveBtn.disabled = true;
			saveBtn.textContent = 'Сохранение…';
			var nextPeers = (iface.peers || []).map(function(p) { return Object.assign({}, p); });
			if (isNew) nextPeers.push(peerDraft);
			else nextPeers[peerIdx] = peerDraft;
			var payload = buildSavePayloadFromInterface(iface, nextPeers);
			vpn_api.vpnSaveInterface(payload).then(function(res) {
				checkResponse(res, 'Сохранение пира не выполнено');
				modal.close();
				ui.addNotification(null, E('p', {}, (isNew ? 'Пир добавлен в ' : 'Пир обновлён в ') + iface.name), 'info');
				fetchVpnData(true);
			}).catch(function(err) {
				notifyError('Ошибка сохранения пира', err);
			}).then(function() {
				saving = false;
				saveBtn.disabled = false;
				saveBtn.textContent = isNew ? 'Добавить пира' : 'Сохранить пира';
			});
		});
		return modal;
	}
	function confirmDeletePeer(iface, peerIdx) {
		var peer = (iface.peers || [])[peerIdx];
		if (!peer) return;
		var label = peer.description || ('Пир #' + (peerIdx + 1));
		var delBtn = E('button', { 'type': 'button', 'class': 'xui-btn danger' }, 'Удалить пира');
		var modal = openModal({
			title: 'Удалить пира ' + label + '?',
			content: E('div', { 'class': 'xui-alert warn' }, 'Пир будет удалён из интерфейса ' + iface.name + '. Действие нельзя отменить.'),
			footer: [
				E('button', { 'type': 'button', 'class': 'xui-btn ghost', 'click': function() { modal.close(); } }, 'Отмена'),
				delBtn
			]
		});
		delBtn.addEventListener('click', function() {
			delBtn.disabled = true;
			var nextPeers = (iface.peers || []).filter(function(_, i) { return i !== peerIdx; });
			var payload = buildSavePayloadFromInterface(iface, nextPeers);
			vpn_api.vpnSaveInterface(payload).then(function(res) {
				checkResponse(res, 'Удаление пира не выполнено');
				modal.close();
				ui.addNotification(null, E('p', {}, 'Пир «' + label + '» удалён из ' + iface.name), 'info');
				fetchVpnData(true);
			}).catch(function(err) {
				notifyError('Ошибка удаления пира', err);
				delBtn.disabled = false;
			});
		});
	}
	function parseIpv4Int(ipStr) {
		var parts = String(ipStr || '').trim().split('.');
		if (parts.length !== 4) return null;
		var n = 0;
		for (var i = 0; i < 4; i++) {
			var oct = Number(parts[i]);
			if (!isFinite(oct) || oct < 0 || oct > 255 || !/^\d+$/.test(parts[i])) return null;
			n = ((n << 8) | oct) >>> 0;
		}
		return n;
	}
	function intToIpv4(n) {
		return [((n >>> 24) & 255), ((n >>> 16) & 255), ((n >>> 8) & 255), (n & 255)].join('.');
	}
	function suggestNextClientIp(iface) {
		var addrs = Array.isArray(iface.addresses) ? iface.addresses : [];
		var baseAddr = null;
		for (var i = 0; i < addrs.length; i++) {
			var m = String(addrs[i] || '').trim().match(/^(\d+\.\d+\.\d+\.\d+)(?:\/(\d+))?$/);
			if (m) { baseAddr = { ip: m[1], prefix: m[2] != null ? Number(m[2]) : 32 }; break; }
		}
		if (!baseAddr) return '10.10.0.2/32';
		var baseInt = parseIpv4Int(baseAddr.ip);
		if (baseInt == null) return '10.10.0.2/32';
		var used = {};
		addrs.forEach(function(a) {
			var p = String(a || '').split('/')[0].trim();
			if (p) used[p] = true;
		});
		(iface.peers || []).forEach(function(peer) {
			(peer.allowed_ips || []).forEach(function(a) {
				var p = String(a || '').split('/')[0].trim();
				if (p) used[p] = true;
			});
		});
		var prefix = Math.max(16, Math.min(30, baseAddr.prefix >= 31 ? 24 : baseAddr.prefix));
		var mask = (0xffffffff << (32 - prefix)) >>> 0;
		var net = (baseInt & mask) >>> 0;
		var bcast = (net | (~mask >>> 0)) >>> 0;
		var limit = Math.min(bcast - 1, net + 254);
		for (var cand = net + 2; cand <= limit; cand++) {
			var s = intToIpv4(cand);
			if (!used[s]) return s + '/32';
		}
		return intToIpv4(net + 2) + '/32';
	}
	function buildClientConfText(iface, clientDraft, keypair) {
		var lines = ['[Interface]'];
		lines.push('PrivateKey = ' + (keypair.private_key || ''));
		lines.push('Address = ' + String(clientDraft.client_address || '').trim());
		if (String(clientDraft.client_dns || '').trim()) {
			lines.push('DNS = ' + String(clientDraft.client_dns).trim());
		}
		if (iface.mtu && Number(iface.mtu) > 0) {
			lines.push('MTU = ' + Number(iface.mtu));
		}
		if (String(iface.proto || '').toLowerCase() === 'amneziawg' && iface.awg) {
			var awgMap = [
				['jc', 'Jc'], ['jmin', 'Jmin'], ['jmax', 'Jmax'],
				['s1', 'S1'], ['s2', 'S2'], ['s3', 'S3'], ['s4', 'S4'],
				['h1', 'H1'], ['h2', 'H2'], ['h3', 'H3'], ['h4', 'H4'],
				['i1', 'I1'], ['i2', 'I2'], ['i3', 'I3'], ['i4', 'I4'], ['i5', 'I5'],
				['content_padding_addition', 'ContentPaddingAddition'],
				['rekey_after_time', 'RekeyAfterTime'],
				['rekey_timeout', 'RekeyTimeout'],
				['reject_after_time', 'RejectAfterTime'],
				['keepalive_timeout', 'KeepaliveTimeout'],
				['max_handshake_attempts', 'MaxHandshakeAttempts'],
				['header_protection_key', 'HeaderProtectionKey']
			];
			awgMap.forEach(function(pair) {
				var v = iface.awg[pair[0]];
				if (v !== undefined && v !== null && String(v).trim() !== '') {
					lines.push(pair[1] + ' = ' + String(v).trim());
				}
			});
			if (iface.awg.random_trailers) lines.push('RandomTrailers = true');
			if (iface.awg.disable_cookies) lines.push('DisableCookies = true');
		}
		lines.push('');
		lines.push('[Peer]');
		lines.push('PublicKey = ' + (iface.public_key || 'REPLACE_WITH_SERVER_PUBLIC_KEY'));
		if (clientDraft.use_psk && keypair.preshared_key) {
			lines.push('PresharedKey = ' + keypair.preshared_key);
		}
		var host = String(clientDraft.router_host || '').trim();
		var port = String(clientDraft.router_port || iface.listen_port || 51820).trim();
		if (host) {
			var ep = host.indexOf(':') >= 0 && host.charAt(0) !== '[' ? ('[' + host + ']:' + port) : (host + ':' + port);
			lines.push('Endpoint = ' + ep);
		}
		lines.push('AllowedIPs = ' + (String(clientDraft.allowed_ips || '0.0.0.0/0, ::/0').trim() || '0.0.0.0/0, ::/0'));
		lines.push('PersistentKeepalive = 25');
		return lines.join('\n') + '\n';
	}
	function openAddClientModal(iface) {
		var keypair = { private_key: '', public_key: '', preshared_key: '' };
		var clientDraft = {
			name: 'Client ' + ((iface.peers || []).length + 1),
			client_address: suggestNextClientIp(iface),
			router_host: (window.location && window.location.hostname) ? window.location.hostname : '',
			router_port: iface.listen_port || 51820,
			allowed_ips: '0.0.0.0/0, ::/0',
			client_dns: '1.1.1.1, 1.0.0.1',
			use_psk: true
		};
		var statusBox = E('div', { 'class': 'xui-alert info' }, [
			icons.svg('spinner', { size: 14, class: 'obs-inline-icon obs-icon-spin' }),
			'Генерация клиентской пары ключей и PSK…'
		]);
		var confHost = E('div', { 'class': 'obs-vpn-client-conf-host' });
		var createBtn = E('button', { 'type': 'button', 'class': 'xui-btn primary', 'disabled': 'disabled' }, [
			icons.svg('user', { size: 14, class: 'obs-inline-icon' }),
			'Создать клиента и конфиг'
		]);
		var modal = openModal({
			title: 'Новый клиент (.conf) · ' + iface.name,
			wide: true,
			content: E('div', { 'class': 'xui-form' }, utils.notNull([
				!iface.public_key ? E('div', { 'class': 'xui-alert warn' }, 'У интерфейса отсутствует PublicKey — клиентский .conf потребует ручного указания PublicKey роутера.') : null,
				statusBox,
				E('div', { 'class': 'obs-vpn-form-grid' }, [
					formRow('Имя клиента', inputField(clientDraft, 'name', { mono: false, placeholder: 'iPhone / Laptop' })),
					formRow('Туннельный IP клиента', inputField(clientDraft, 'client_address', { placeholder: '10.10.0.2/32' }), 'Будет добавлен в AllowedIPs пира на роутере.'),
					formRow('Внешний хост роутера (Endpoint)', inputField(clientDraft, 'router_host', { placeholder: 'router.example.com или IP' }), 'Домен или внешний белый IP роутера.'),
					formRow('Порт роутера', inputField(clientDraft, 'router_port', { type: 'number', min: 1, max: 65535 })),
					formRow('AllowedIPs клиента', inputField(clientDraft, 'allowed_ips', { placeholder: '0.0.0.0/0, ::/0' })),
					formRow('DNS клиента', inputField(clientDraft, 'client_dns', { placeholder: '1.1.1.1, 1.0.0.1' }))
				]),
				checkboxField(clientDraft, 'use_psk', 'Использовать PresharedKey (дополнительная защита)'),
				confHost
			])),
			footer: [
				E('button', { 'type': 'button', 'class': 'xui-btn ghost', 'click': function() { modal.close(); } }, 'Закрыть'),
				createBtn
			]
		});
		vpn_api.vpnGenKeypair(iface.proto).then(function(res) {
			checkResponse(res, 'Не удалось сгенерировать ключи клиента');
			keypair = res;
			statusBox.className = 'xui-alert info';
			statusBox.innerHTML = '';
			statusBox.appendChild(E('span', {}, 'Ключи клиента готовы · PublicKey: '));
			statusBox.appendChild(E('code', { 'class': 'obs-mono' }, String(res.public_key || '').slice(0, 22) + '…'));
			createBtn.disabled = false;
		}).catch(function(err) {
			statusBox.className = 'xui-alert err';
			statusBox.textContent = 'Ошибка генерации ключей: ' + errorText(err);
		});
		createBtn.addEventListener('click', function() {
			if (!keypair.public_key || !keypair.private_key) return;
			var addr = String(clientDraft.client_address || '').trim();
			if (!addr) {
				ui.addNotification(null, E('p', {}, 'Укажите туннельный IP клиента'), 'warning');
				return;
			}
			var peerIp = addr.indexOf('/') >= 0 ? addr : (addr + '/32');
			createBtn.disabled = true;
			createBtn.textContent = 'Сохранение пира…';
			var nextPeers = (iface.peers || []).map(function(p) { return Object.assign({}, p); });
			nextPeers.push({
				description: String(clientDraft.name || 'Client').trim(),
				public_key: keypair.public_key,
				preshared_key: clientDraft.use_psk ? (keypair.preshared_key || '') : '',
				endpoint_host: '',
				endpoint_port: '',
				allowed_ips: [peerIp],
				route_allowed_ips: false,
				persistent_keepalive: 25,
				disabled: false
			});
			var payload = buildSavePayloadFromInterface(iface, nextPeers);
			vpn_api.vpnSaveInterface(payload).then(function(res) {
				checkResponse(res, 'Не удалось добавить пира клиента');
				var confText = buildClientConfText(iface, clientDraft, keypair);
				var safeName = String(clientDraft.name || 'client').toLowerCase().replace(/[^a-z0-9_-]+/g, '_') || 'client';
				var area = E('textarea', { 'class': 'obs-inp obs-mono', 'rows': '15', 'readonly': 'readonly' }, confText);
				confHost.innerHTML = '';
				confHost.appendChild(E('div', { 'class': 'xui-alert info' }, 'Клиент добавлен в ' + iface.name + '. Импортируйте конфигурацию ниже в приложение WireGuard / AmneziaWG.'));
				confHost.appendChild(area);
				confHost.appendChild(E('div', { 'class': 'xui-toolbar-left' }, [
					E('button', { 'type': 'button', 'class': 'xui-btn', 'click': function() { copyWithNotice(confText, 'Клиентский .conf'); } }, [icons.svg('copy', { size: 14, class: 'obs-inline-icon' }), 'Копировать .conf']),
					E('button', { 'type': 'button', 'class': 'xui-btn primary', 'click': function() { downloadText(iface.name + '-' + safeName + '.conf', confText); } }, [icons.svg('download', { size: 14, class: 'obs-inline-icon' }), 'Скачать .conf'])
				]));
				createBtn.textContent = '✓ Клиент создан';
				ui.addNotification(null, E('p', {}, 'Клиент «' + clientDraft.name + '» создан и добавлен в ' + iface.name), 'info');
				fetchVpnData(true);
			}).catch(function(err) {
				notifyError('Ошибка создания клиента', err);
				createBtn.disabled = false;
				createBtn.textContent = 'Создать клиента и конфиг';
			});
		});
		return modal;
	}
	function openExport(iface) {
		var area = E('textarea', { 'class': 'obs-inp obs-mono', 'rows': '18', 'readonly': 'readonly' }, 'Загрузка конфигурации…');
		var modal = openModal({
			title: 'Экспорт ' + iface.name,
			wide: true,
			content: area,
			footer: [
				E('button', { 'type': 'button', 'class': 'xui-btn', 'click': function() { copyWithNotice(area.value, 'Конфигурация'); } }, [icons.svg('copy', { class: 'obs-inline-icon' }), 'Копировать']),
				E('button', { 'type': 'button', 'class': 'xui-btn primary', 'click': function() { downloadText(iface.name + '.conf', area.value); } }, [icons.svg('download', { class: 'obs-inline-icon' }), 'Скачать .conf'])
			]
		});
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
		var modal = openModal({
			title: 'Удалить ' + iface.name + '?',
			content: E('div', { 'class': 'xui-form' }, [
				E('div', { 'class': 'xui-alert warn' }, 'Конфигурация интерфейса и его пиры будут удалены. Действие нельзя отменить.'),
				E('label', { 'class': 'xui-checkbox' }, [removeFw, E('span', {}, 'Очистить привязку к зоне Firewall')])
			]),
			footer: [
				E('button', { 'type': 'button', 'class': 'xui-btn ghost', 'click': function() { modal.close(); } }, 'Отмена'),
				removeBtn
			]
		});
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
	function buildPeers(iface, canEdit) {
		var peers = Array.isArray(iface.peers) ? iface.peers : [];
		if (!peers.length && !canEdit) return null;
		var expanded = !!state.vpnExpandedPeers[iface.name];
		var activeCount = peers.filter(function(p) { return p && p.active; }).length;
		var list = E('div', { 'class': 'obs-vpn-peer-list', 'hidden': expanded ? null : 'hidden' },
			peers.length
				? peers.map(function(p, idx) {
					var hs = handshakeMeta(p.latest_handshake_sec, !p.disabled);
					var hasUciId = !!(p.id && String(p.id).indexOf('live_') !== 0);
					var peerBusy = !!state.vpnPeerBusy[iface.name + ':' + p.id];
					var toggleBtn = hasUciId ? E('button', {
						'type': 'button',
						'class': 'obs-vpn-peer-toggle' + (!p.disabled ? ' is-on' : '') + (peerBusy ? ' is-busy' : ''),
						'role': 'switch',
						'aria-checked': !p.disabled ? 'true' : 'false',
						'title': p.disabled ? 'Включить пира' : 'Отключить пира',
						'disabled': peerBusy ? 'disabled' : null,
						'click': function() { togglePeerLive(iface, p); }
					}, E('span', { 'class': 'obs-vpn-peer-toggle-knob' })) : null;
					var pubShort = p.public_key ? (String(p.public_key).slice(0, 14) + '…') : '—';
					return E('div', { 'class': 'obs-vpn-peer-row' + (p.disabled ? ' is-disabled' : '') }, utils.notNull([
						toggleBtn,
						E('div', { 'class': 'obs-vpn-peer-info' }, [
							E('div', { 'class': 'obs-vpn-peer-head' }, utils.notNull([
								E('strong', {}, p.description || ('Пир #' + (idx + 1))),
								E('span', { 'class': 'obs-pill ' + (p.active ? 'ok' : hs.cls) }, p.active ? 'активен' : hs.text),
								p.disabled ? E('span', { 'class': 'obs-pill warn' }, 'откл.') : null,
								p.preshared_key_set ? E('span', { 'class': 'obs-pill info' }, 'PSK') : null,
								p.route_allowed_ips ? E('span', { 'class': 'obs-pill dim' }, 'route') : null,
								E('span', { 'class': 'obs-vpn-peer-key obs-mono', 'title': p.public_key || '' }, pubShort),
								p.public_key ? E('button', {
									'type': 'button',
									'class': 'xui-icon-btn obs-vpn-copy-btn',
									'title': 'Копировать PublicKey пира',
									'aria-label': 'Копировать PublicKey пира',
									'click': function() { copyWithNotice(p.public_key, 'PublicKey пира'); }
								}, icons.svg('copy', { size: 12 })) : null
							])),
							E('div', { 'class': 'obs-vpn-peer-meta obs-mono' },
								(p.endpoint_host ? p.endpoint_host + ':' + (p.endpoint_port || '—') : 'endpoint не задан') +
								' · ' + ((p.allowed_ips || []).join(', ') || 'AllowedIPs —') +
								' · ↓ ' + utils.fmtBytes(p.transfer_rx) + ' ↑ ' + utils.fmtBytes(p.transfer_tx) +
								(p.persistent_keepalive ? ' · ka ' + p.persistent_keepalive + 'с' : '')
							)
						]),
						canEdit ? E('div', { 'class': 'obs-vpn-peer-actions' }, [
							E('button', {
								'type': 'button',
								'class': 'xui-icon-btn',
								'title': 'Редактировать пира',
								'aria-label': 'Редактировать пира',
								'click': function() { openPeerEditorModal(iface, idx); }
							}, icons.svg('edit', { size: 13 })),
							E('button', {
								'type': 'button',
								'class': 'xui-icon-btn danger',
								'title': 'Удалить пира',
								'aria-label': 'Удалить пира',
								'click': function() { confirmDeletePeer(iface, idx); }
							}, icons.svg('trash', { size: 13 }))
						]) : null
					]));
				})
				: [E('div', { 'class': 'obs-vpn-peer-empty' }, 'Пиры не настроены. Нажмите «+ Добавить пира» или «+ Клиент (.conf)».')]
		);

		var labelText = 'Пиры: ' + peers.length + ' (' + activeCount + ' акт.)';
		var chevWrap = E('span', { 'class': 'obs-vpn-peers-chev' }, icons.svg(expanded ? 'chevronUp' : 'chevronDown', { size: 13 }));
		var toggle = E('button', {
			'type': 'button',
			'class': 'xui-btn sm ghost obs-vpn-peers-toggle',
			'aria-expanded': expanded ? 'true' : 'false',
			'click': function() {
				var cur = !!state.vpnExpandedPeers[iface.name];
				var next = !cur;
				state.vpnExpandedPeers[iface.name] = next;
				list.hidden = !next;
				toggle.setAttribute('aria-expanded', next ? 'true' : 'false');
				chevWrap.innerHTML = '';
				chevWrap.appendChild(icons.svg(next ? 'chevronUp' : 'chevronDown', { size: 13 }));
			}
		}, [chevWrap, E('span', {}, labelText)]);

		var headRight = canEdit ? E('div', { 'class': 'obs-vpn-peers-head-actions' }, [
			E('button', { 'type': 'button', 'class': 'xui-btn sm', 'click': function() { openPeerEditorModal(iface, -1); } }, [icons.svg('plus', { size: 12, class: 'obs-inline-icon' }), 'Добавить пира']),
			E('button', { 'type': 'button', 'class': 'xui-btn sm', 'click': function() { openAddClientModal(iface); } }, [icons.svg('user', { size: 12, class: 'obs-inline-icon' }), 'Клиент (.conf)'])
		]) : null;

		return E('div', { 'class': 'obs-vpn-peers' }, [
			E('div', { 'class': 'obs-vpn-peers-head' }, utils.notNull([toggle, headRight])),
			list
		]);
	}
	function buildTestSection(iface) {
		var test = state.vpnTestResults[iface.name];
		var urlOpen = !!state.vpnTestUrlOpen[iface.name];
		if (!test && !urlOpen) return null;
		var curUrl = state.vpnTestUrls[iface.name] || DEFAULT_TEST_URL;
		var urlInput = E('input', {
			'type': 'url',
			'class': 'obs-inp obs-mono',
			'value': curUrl,
			'placeholder': DEFAULT_TEST_URL
		});
		urlInput.addEventListener('input', function() { state.vpnTestUrls[iface.name] = urlInput.value; });
		urlInput.addEventListener('keydown', function(ev) {
			if (ev.key === 'Enter') { ev.preventDefault(); testInterface(iface, urlInput.value); }
		});
		var alertEl = null;
		if (test && test.loading) {
			alertEl = E('div', { 'class': 'xui-alert info obs-vpn-test-alert' }, [
				icons.svg('spinner', { size: 14, class: 'obs-inline-icon obs-icon-spin' }),
				E('span', {}, 'Проверка связи через ' + iface.name + ' (' + (test.url || curUrl) + ')…')
			]);
		} else if (test) {
			var ok = test.ok === true && test.reachable === true;
			var latText = (test.delay_ms != null && test.delay_ms !== '' && Number(test.delay_ms) > 0)
				? (Math.round(Number(test.delay_ms)) + ' мс')
				: ((test.delay_ms === 0 || test.delay_ms === '0') ? '<1 мс' : '—');
			var httpTag = (test.http_code != null && Number(test.http_code) > 0) ? ('HTTP ' + Number(test.http_code)) : '';
			var geoInfo = [test.country, test.city, test.asn_org].filter(Boolean).join(', ');
			var summary;
			if (ok) {
				var okParts = ['Доступен', latText];
				if (httpTag) okParts.push(httpTag);
				okParts.push('выход ' + (test.exit_ip || '—'));
				if (geoInfo) okParts.push(geoInfo);
				summary = okParts.join(' · ');
			} else {
				var errParts = [test.error || 'Интерфейс недоступен'];
				if (httpTag) errParts.push(httpTag);
				summary = errParts.join(' · ');
			}
			alertEl = E('div', { 'class': 'xui-alert ' + (ok ? 'info' : 'err') + ' obs-vpn-test-alert' }, [
				E('span', { 'class': 'obs-vpn-test-msg' }, summary),
				E('div', { 'class': 'obs-vpn-test-alert-btns' }, [
					E('button', {
						'type': 'button',
						'class': 'xui-btn sm ghost',
						'click': function() {
							state.vpnTestUrlOpen[iface.name] = !state.vpnTestUrlOpen[iface.name];
							refreshPanel(true);
						}
					}, 'URL теста'),
					E('button', {
						'type': 'button',
						'class': 'xui-icon-btn',
						'aria-label': 'Скрыть результат',
						'click': function() {
							delete state.vpnTestResults[iface.name];
							refreshPanel(true);
						}
					}, icons.svg('close', { size: 13 }))
				])
			]);
		}
		var urlRow = urlOpen ? E('div', { 'class': 'obs-vpn-test-url-row' }, [
			urlInput,
			E('button', {
				'type': 'button',
				'class': 'xui-btn sm primary',
				'disabled': test && test.loading ? 'disabled' : null,
				'click': function() { testInterface(iface, urlInput.value); }
			}, [icons.svg('zap', { size: 13, class: 'obs-inline-icon' }), 'Проверить'])
		]) : null;
		return E('div', { 'class': 'obs-vpn-test-bar' }, utils.notNull([alertEl, urlRow]));
	}
	function buildInterfaceCard(iface, dupConflicts) {
		var hs = handshakeMeta(iface.latest_handshake_sec, iface.up);
		var route = routePillMeta(iface);
		var test = state.vpnTestResults[iface.name];
		var caps = (state.vpnData && state.vpnData.capabilities) || {};
		var isUci = isUciInterface(iface);
		var canEdit = isWgProto(iface) && isUci;
		var canDelete = isUci;
		var canControl = isUci;
		var firstPeer = (iface.peers && iface.peers[0]) || null;
		var endpoint = firstPeer && firstPeer.endpoint_host ? firstPeer.endpoint_host + ':' + (firstPeer.endpoint_port || '—') : '—';
		var dupList = (dupConflicts && dupConflicts[iface.name]) || [];
		var dnsList = Array.isArray(iface.dns) ? iface.dns.filter(Boolean) : [];
		var metaExtra = [];
		if (iface.fwmark) metaExtra.push('fwmark ' + iface.fwmark);
		if (iface.metric !== undefined && iface.metric !== null && iface.metric !== '') metaExtra.push('metric ' + iface.metric);

		var quickActions = utils.notNull([
			canControl ? E('button', {
				'type': 'button',
				'class': 'xui-btn sm' + (iface.up ? '' : ' primary'),
				'disabled': state.vpnBusy[iface.name + ':' + (iface.up ? 'down' : 'up')] ? 'disabled' : null,
				'title': iface.up ? 'Остановить интерфейс' : 'Запустить интерфейс',
				'click': function() { controlInterface(iface, iface.up ? 'down' : 'up'); }
			}, [icons.svg(iface.up ? 'stop' : 'play', { size: 13, class: 'obs-inline-icon' }), iface.up ? 'Стоп' : 'Старт']) : null,
			canControl ? E('button', {
				'type': 'button',
				'class': 'xui-icon-btn',
				'disabled': state.vpnBusy[iface.name + ':restart'] ? 'disabled' : null,
				'title': 'Перезапуск',
				'aria-label': 'Перезапуск',
				'click': function() { controlInterface(iface, 'restart'); }
			}, icons.svg('refresh', { size: 14 })) : null,
			E('button', {
				'type': 'button',
				'class': 'xui-btn sm',
				'disabled': test && test.loading ? 'disabled' : null,
				'title': 'Проверить связность туннеля',
				'click': function() { testInterface(iface); }
			}, [icons.svg(test && test.loading ? 'spinner' : 'zap', { size: 13, class: 'obs-inline-icon' + (test && test.loading ? ' obs-icon-spin' : '') }), 'Тест']),
			E('button', {
				'type': 'button',
				'class': 'xui-icon-btn',
				'title': 'Настроить URL теста',
				'aria-label': 'Настроить URL теста',
				'click': function() {
					state.vpnTestUrlOpen[iface.name] = !state.vpnTestUrlOpen[iface.name];
					refreshPanel(true);
				}
			}, icons.svg('sliders', { size: 13 })),
			canEdit ? E('button', {
				'type': 'button',
				'class': 'xui-icon-btn',
				'title': 'Редактировать',
				'aria-label': 'Редактировать',
				'click': function() { openVpnEditor(iface, false); }
			}, icons.svg('edit', { size: 14 })) : null,
			canEdit ? E('button', {
				'type': 'button',
				'class': 'xui-icon-btn',
				'title': 'Экспорт .conf',
				'aria-label': 'Экспорт .conf',
				'click': function() { openExport(iface); }
			}, icons.svg('download', { size: 14 })) : null,
			canDelete ? E('button', {
				'type': 'button',
				'class': 'xui-icon-btn danger',
				'title': 'Удалить интерфейс',
				'aria-label': 'Удалить интерфейс',
				'click': function() { deleteInterface(iface); }
			}, icons.svg('trash', { size: 14 })) : null
		]);

		var pubCellContent = iface.public_key
			? E('div', { 'class': 'obs-vpn-key-val' }, [
				E('span', { 'class': 'obs-mono', 'title': iface.public_key }, String(iface.public_key).slice(0, 18) + '…'),
				E('button', {
					'type': 'button',
					'class': 'xui-icon-btn obs-vpn-copy-btn',
					'title': 'Копировать PublicKey',
					'aria-label': 'Копировать PublicKey',
					'click': function() { copyWithNotice(iface.public_key, 'PublicKey ' + iface.name); }
				}, icons.svg('copy', { size: 12 }))
			])
			: E('div', { 'class': 'obs-mono' }, '—');

		return E('article', { 'class': 'obs-panel obs-vpn-card' + (iface.disabled ? ' is-disabled' : '') }, [
			E('div', { 'class': 'obs-panel-head obs-vpn-card-head' }, [
				E('div', { 'class': 'obs-vpn-head-main' }, [
					E('div', { 'class': 'obs-vpn-title' }, utils.notNull([
						E('span', { 'class': 'obs-vpn-status-dot ' + (iface.up ? 'up' : 'down') }),
						E('strong', {}, iface.name),
						(iface.device && iface.device !== iface.name) ? E('code', {}, iface.device) : null
					])),
					E('div', { 'class': 'obs-vpn-badges' }, utils.notNull([
						E('span', { 'class': 'obs-pill ' + (iface.up ? 'ok' : 'dim') }, iface.up ? 'UP' : 'DOWN'),
						E('span', { 'class': 'obs-pill info' }, protoLabel(iface)),
						E('span', { 'class': 'obs-pill ' + hs.cls }, hs.text),
						E('span', { 'class': 'obs-pill ' + route.cls }, route.text),
						iface.firewall_zone ? E('span', { 'class': 'obs-pill dim' }, 'fw: ' + iface.firewall_zone) : null,
						iface.tunlink ? E('span', { 'class': 'obs-pill info' }, 'via ' + iface.tunlink) : null,
						iface.managed_by_obs ? E('span', { 'class': 'obs-pill violet' }, 'Observatory') : null,
						!isUci ? E('span', { 'class': 'obs-pill dim', 'title': 'Неуправляемый системный интерфейс (вне UCI network)' }, 'kernel') : null,
						iface.disabled ? E('span', { 'class': 'obs-pill warn' }, 'отключён') : null,
						dupList.length ? E('span', { 'class': 'obs-pill warn', 'title': 'Совпадающий туннельный IP среди активных интерфейсов: ' + dupList.join('; ') }, 'конфликт IP') : null,
						iface.proxy_outbound_id
							? E('span', { 'class': 'obs-pill ok' }, '✓ в Proxy')
							: (caps.truba_proxy_installed
								? E('button', { 'type': 'button', 'class': 'xui-chip obs-vpn-proxy-chip', 'click': function(ev) { addToProxy(iface, ev.currentTarget); } }, '+ В Proxy')
								: null)
					]))
				]),
				E('div', { 'class': 'obs-vpn-head-right' }, [
					E('div', { 'class': 'obs-vpn-live' }, [
						E('span', { 'class': 'sm-text-rx' }, '↓ ' + utils.fmtSpeed(iface.rx_bps)),
						E('span', { 'class': 'obs-vpn-live-sep' }, '·'),
						E('span', { 'class': 'sm-text-tx' }, '↑ ' + utils.fmtSpeed(iface.tx_bps))
					]),
					E('div', { 'class': 'obs-vpn-quick-actions' }, quickActions)
				])
			]),
			E('div', { 'class': 'obs-vpn-card-body' }, utils.notNull([
				E('div', { 'class': 'obs-vpn-meta-grid' }, [
					E('div', {}, utils.notNull([
						E('span', { 'class': 'obs-label' }, 'Туннельный IP'),
						E('div', { 'class': 'obs-mono' }, (iface.addresses || []).join(', ') || '—'),
						dnsList.length ? E('div', { 'class': 'obs-vpn-meta-sub obs-mono' }, 'DNS: ' + dnsList.join(', ')) : null
					])),
					E('div', {}, utils.notNull([
						E('span', { 'class': 'obs-label' }, 'Endpoint / Порт'),
						E('div', { 'class': 'obs-mono' }, endpoint),
						iface.listen_port ? E('div', { 'class': 'obs-vpn-meta-sub obs-mono' }, 'Listen :' + iface.listen_port) : null
					])),
					E('div', {}, [
						E('span', { 'class': 'obs-label' }, 'PublicKey'),
						pubCellContent
					]),
					E('div', {}, utils.notNull([
						E('span', { 'class': 'obs-label' }, 'Трафик / MTU / Пиры'),
						E('div', { 'class': 'obs-mono' }, '↓ ' + utils.fmtBytes(iface.rx_bytes) + ' · ↑ ' + utils.fmtBytes(iface.tx_bytes)),
						E('div', { 'class': 'obs-vpn-meta-sub obs-mono' },
							'MTU ' + (iface.mtu || '—') + ' · ' + (iface.active_peers || 0) + '/' + (iface.peer_count || (iface.peers || []).length) +
							(metaExtra.length ? ' · ' + metaExtra.join(' · ') : '')
						)
					]))
				]),
				buildTestSection(iface),
				buildPeers(iface, canEdit)
			]))
		]);
	}
	function filterInterfaces(list) {
		var f = state.vpnFilter || 'all';
		var q = String(state.vpnSearch || '').trim().toLowerCase();
		return (list || []).filter(function(iface) {
			if (!iface) return false;
			if (f === 'active' && !iface.up) return false;
			if (f === 'wireguard' && protoCategory(iface) !== 'wireguard') return false;
			if (f === 'amneziawg' && protoCategory(iface) !== 'amneziawg') return false;
			if (f === 'other' && protoCategory(iface) !== 'other') return false;
			if (!q) return true;
			var hay = [
				iface.name, iface.device, iface.proto, iface.firewall_zone, iface.tunlink,
				(iface.addresses || []).join(' '), (iface.dns || []).join(' '), iface.public_key
			];
			(iface.peers || []).forEach(function(p) {
				if (!p) return;
				hay.push(p.description, p.endpoint_host, p.endpoint_port, p.public_key, (p.allowed_ips || []).join(' '));
			});
			return hay.filter(Boolean).join(' ').toLowerCase().indexOf(q) >= 0;
		});
	}
	function renderInterfacesGridInto(host, list) {
		host.innerHTML = '';
		var filtered = filterInterfaces(list);
		if (!filtered.length) {
			host.appendChild(E('div', { 'class': 'xui-empty' }, [
				E('p', {}, 'Нет интерфейсов, подходящих под текущий фильтр или поиск.'),
				E('button', {
					'type': 'button',
					'class': 'xui-btn sm',
					'click': function() { state.vpnFilter = 'all'; state.vpnSearch = ''; refreshPanel(true); }
				}, 'Сбросить фильтр')
			]));
			return;
		}
		var dupConflicts = computeDuplicateIps(list);
		host.appendChild(E('div', { 'class': 'obs-vpn-grid' }, filtered.map(function(iface) {
			return buildInterfaceCard(iface, dupConflicts);
		})));
	}
	function buildInterfacesPanel() {
		var data = state.vpnData;
		if (!data && state.vpnLoading) return E('div', { 'class': 'xui-alert info' }, [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Загрузка VPN-интерфейсов…']);
		if (state.vpnError && !data) return E('div', { 'class': 'xui-alert err' }, state.vpnError);
		var list = (data && data.interfaces) || [];
		if (!list.length) return E('div', { 'class': 'xui-empty' }, [
			E('p', {}, 'VPN-интерфейсы пока не настроены.'),
			E('div', { 'class': 'xui-toolbar-left' }, [
				E('button', { 'type': 'button', 'class': 'xui-btn primary', 'click': function() { openVpnEditor(null, false); } }, '+ Создать первый VPN'),
				E('button', { 'type': 'button', 'class': 'xui-btn', 'click': function() { openVpnEditor(null, true); } }, 'Импорт .conf')
			])
		]);

		var gridHost = E('div', { 'id': 'sm-vpn-grid-host' });
		var filters = [
			['all', 'Все'],
			['active', 'Активные'],
			['wireguard', 'WireGuard'],
			['amneziawg', 'AmneziaWG'],
			['other', 'Прочие']
		];
		var chipsWrap = E('div', { 'class': 'obs-vpn-filter-chips' });
		filters.forEach(function(f) {
			chipsWrap.appendChild(E('button', {
				'type': 'button',
				'class': 'xui-chip' + (state.vpnFilter === f[0] ? ' active' : ''),
				'click': function(ev) {
					state.vpnFilter = f[0];
					var btns = chipsWrap.querySelectorAll('button');
					for (var i = 0; i < btns.length; i++) btns[i].className = 'xui-chip';
					ev.currentTarget.className = 'xui-chip active';
					renderInterfacesGridInto(gridHost, list);
				}
			}, f[1]));
		});
		var searchInput = E('input', {
			'type': 'search',
			'class': 'obs-inp obs-vpn-search',
			'placeholder': 'Имя, IP, endpoint, пир…',
			'aria-label': 'Поиск VPN-интерфейсов',
			'autocomplete': 'off',
			'spellcheck': 'false',
			'value': state.vpnSearch || ''
		});
		searchInput.addEventListener('input', function() {
			state.vpnSearch = searchInput.value;
			renderInterfacesGridInto(gridHost, list);
		});
		var filterBar = E('div', { 'class': 'obs-vpn-filter-bar' }, [
			chipsWrap,
			E('div', { 'class': 'obs-vpn-search-wrap' }, [
				icons.svg('search', { size: 14, class: 'obs-vpn-search-icon' }),
				searchInput
			])
		]);
		renderInterfacesGridInto(gridHost, list);
		return E('div', { 'class': 'xui-wrap' }, [filterBar, gridHost]);
	}
	function defaultDraft(iface) {
		var editing = !!iface;
		var src = iface || {};
		var dnsArr = Array.isArray(src.dns) ? src.dns.slice() : [];
		return {
			original_name: src.name || '',
			name: src.name || '',
			device: src.device || '',
			proto: src.proto || 'wireguard',
			addresses: (src.addresses || []).slice(),
			addresses_text: (src.addresses || []).join(', '),
			dns: dnsArr,
			dns_text: dnsArr.join(', '),
			peerdns: src.peerdns !== undefined ? !!src.peerdns : false,
			private_key: '',
			private_key_set: !!src.private_key_set,
			public_key: src.public_key || '',
			mtu: src.mtu || 1420,
			listen_port: src.listen_port || '',
			route_mode: src.route_mode || 'isolated',
			ip4table: src.ip4table || '',
			tunlink: src.tunlink || '',
			fwmark: src.fwmark || '',
			metric: src.metric != null ? src.metric : '',
			nohostroute: !!src.nohostroute,
			firewall_zone: editing ? (src.firewall_zone == null ? '' : String(src.firewall_zone)) : 'obs_vpn',
			add_proxy_outbound: false,
			disabled: !!src.disabled,
			awg: Object.assign({
				jc: 3, jmin: 10, jmax: 50, s1: 0, s2: 0, s3: 0, s4: 0,
				h1: 1, h2: 2, h3: 3, h4: 4,
				i1: '', i2: '', i3: '', i4: '', i5: '',
				content_padding_addition: '', rekey_after_time: '', rekey_timeout: '',
				reject_after_time: '', keepalive_timeout: '', max_handshake_attempts: '',
				header_protection_key: '', random_trailers: false, disable_cookies: false
			}, src.awg || {}),
			peers: (src.peers || [{
				description: 'Основной пир',
				public_key: '',
				preshared_key: '',
				preshared_key_set: false,
				clear_preshared_key: false,
				endpoint_host: '',
				endpoint_port: 51820,
				allowed_ips: ['0.0.0.0/0', '::/0'],
				route_allowed_ips: false,
				persistent_keepalive: 25,
				disabled: false
			}]).map(function(p) {
				return Object.assign({
					preshared_key: '',
					preshared_key_set: !!p.preshared_key_set,
					clear_preshared_key: false,
					route_allowed_ips: !!p.route_allowed_ips,
					disabled: !!p.disabled
				}, p, {
					preshared_key: '',
					allowed_ips: (p.allowed_ips || []).slice()
				});
			})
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
		var modal = openModal({
			title: editing ? 'Редактировать ' + iface.name : 'Новый VPN-интерфейс',
			wide: true,
			onClose: function() { if (parseTimer) clearTimeout(parseTimer); },
			footer: [
				E('button', { 'type': 'button', 'class': 'xui-btn ghost', 'click': function() { if (!saving) modal.close(); } }, 'Отмена'),
				saveBtn
			]
		});
		function renderMode() {
			modal.body.innerHTML = '';
			modal.body.appendChild(E('div', { 'class': 'xui-seg obs-vpn-editor-mode' }, [
				{ id: 'constructor', label: 'Конструктор' },
				{ id: 'import', label: 'Импорт .conf' }
			].map(function(m) {
				return E('button', {
					'type': 'button',
					'class': 'xui-seg-btn' + (mode === m.id ? ' active' : ''),
					'click': function() { mode = m.id; renderMode(); }
				}, m.label);
			})));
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
			draft.dns = Array.isArray(inf.dns) ? inf.dns.slice() : [];
			draft.dns_text = draft.dns.join(', ');
			draft.awg = Object.assign(draft.awg, inf.awg || {});
			draft.peers = (res.peers || []).map(function(p) {
				return Object.assign({
					description: 'Импортированный пир',
					preshared_key: '',
					preshared_key_set: false,
					clear_preshared_key: false,
					route_allowed_ips: false,
					allowed_ips: [],
					disabled: false
				}, p);
			});
			if (!draft.peers.length) draft.peers = defaultDraft(null).peers;
			if (inf.table === 'off') draft.route_mode = 'manual';
			if (!draft.name) draft.name = draft.proto === 'amneziawg' ? 'awg0' : 'wg0';
			mode = 'constructor';
			renderMode();
			ui.addNotification(null, E('p', {}, 'Конфигурация разобрана: проверьте поля и сохраните'), 'info');
		}
		function renderImport() {
			var preview = E('div', { 'class': 'xui-alert info' }, 'Вставьте WireGuard/AmneziaWG .conf или перетащите файл в поле. Разбор выполняется автоматически или кнопкой ниже.');
			var area = E('textarea', { 'class': 'obs-inp obs-mono obs-vpn-import-area', 'rows': '15', 'placeholder': '[Interface]\nPrivateKey = …\nAddress = 10.0.0.2/32\n\n[Peer]\nPublicKey = …' });
			var file = E('input', { 'type': 'file', 'class': 'obs-inp', 'accept': '.conf,.txt' });
			function parse(explicit) {
				var raw = area.value.trim();
				if (!raw) {
					if (explicit) { preview.className = 'xui-alert warn'; preview.textContent = 'Вставьте содержимое .conf файла.'; }
					return;
				}
				if (!explicit && raw.indexOf('[Interface]') < 0) return;
				var seq = ++parseSeq;
				preview.className = 'xui-alert info';
				preview.textContent = 'Разбор конфигурации…';
				vpn_api.vpnParseConf(raw).then(function(res) {
					if (seq !== parseSeq) return;
					checkResponse(res, 'Не удалось разобрать .conf');
					applyParsed(res);
				}).catch(function(err) {
					if (seq === parseSeq) { preview.className = 'xui-alert err'; preview.textContent = errorText(err); }
				});
			}
			area.addEventListener('input', function() { if (parseTimer) clearTimeout(parseTimer); parseTimer = setTimeout(function() { parse(false); }, 500); });
			area.addEventListener('dragover', function(ev) { ev.preventDefault(); area.classList.add('dragover'); });
			area.addEventListener('dragleave', function() { area.classList.remove('dragover'); });
			area.addEventListener('drop', function(ev) { ev.preventDefault(); area.classList.remove('dragover'); if (ev.dataTransfer.files[0]) readFile(ev.dataTransfer.files[0]); });
			function readFile(f) { var reader = new FileReader(); reader.onload = function() { area.value = String(reader.result || ''); parse(true); }; reader.readAsText(f); }
			file.addEventListener('change', function() { if (file.files[0]) readFile(file.files[0]); });
			var parseBtn = E('button', { 'type': 'button', 'class': 'xui-btn primary', 'click': function() { parse(true); } }, [
				icons.svg('upload', { size: 14, class: 'obs-inline-icon' }),
				'Разобрать конфигурацию'
			]);
			modal.body.appendChild(E('div', { 'class': 'xui-form' }, [
				file,
				area,
				E('div', { 'class': 'xui-toolbar-left' }, [parseBtn]),
				preview
			]));
		}
		function renderConstructor() {
			var caps = (state.vpnData && state.vpnData.capabilities) || {};
			var form = E('div', { 'class': 'xui-form' });
			var nameInput = inputField(draft, 'name', {
				placeholder: draft.proto === 'amneziawg' ? 'awg0' : 'wg0',
				maxlength: 15,
				disabled: editing,
				onInput: function(value, el) {
					var valid = /^[a-zA-Z][a-zA-Z0-9_]{0,14}$/.test(value);
					el.setAttribute('aria-invalid', value && !valid ? 'true' : 'false');
				}
			});
			var baseGrid = E('div', { 'class': 'obs-vpn-form-grid' }, utils.notNull([
				formRow('Имя интерфейса', nameInput, '1..15 символов [a-zA-Z0-9_], начинается с буквы: wg0, awg0, vpn_home.'),
				formRow('Протокол', selectField(draft, 'proto', (['wireguard', 'amneziawg'].indexOf(draft.proto) < 0 ? [[draft.proto, protoLabel(draft)]] : []).concat([['wireguard', 'WireGuard'], ['amneziawg', 'AmneziaWG']]), function() { renderMode(); }), draft.proto === 'amneziawg' && !caps.has_awg_kmod ? 'Внимание: kmod-amneziawg не обнаружен.' : 'AmneziaWG добавляет маскировку пакетов.'),
				formRow('Адреса туннеля', inputField(draft, 'addresses_text', { placeholder: '10.0.0.2/32, fd00::2/128', onInput: function(v) { draft.addresses = v.split(/[\s,]+/).filter(Boolean); } }), 'IP-адреса внутри туннеля через запятую.'),
				formRow('DNS (опц.)', inputField(draft, 'dns_text', { placeholder: '1.1.1.1, 1.0.0.1', onInput: function(v) { draft.dns = v.split(/[\s,]+/).filter(Boolean); } }), 'DNS-серверы интерфейса через запятую.'),
				formRow('MTU', inputField(draft, 'mtu', { type: 'number', min: 576, max: 9000, placeholder: '1420' }), 'Обычно 1420; для WARP часто 1280.'),
				formRow('Порт прослушивания (опц.)', inputField(draft, 'listen_port', { type: 'number', min: 1, max: 65535, placeholder: '51820' })),
				formRow('Состояние запуска', checkboxField(draft, 'disabled', 'Отключить интерфейс (не запускать автоматически)'))
			]));
			form.appendChild(baseGrid);

			if (draft.public_key) {
				form.appendChild(formRow('Публичный ключ (PublicKey)', E('div', { 'class': 'xui-input-group' }, [
					E('input', { 'type': 'text', 'class': 'obs-inp obs-mono', 'value': draft.public_key, 'readonly': 'readonly' }),
					E('button', { 'type': 'button', 'class': 'xui-btn', 'click': function() { copyWithNotice(draft.public_key, 'Публичный ключ'); } }, [icons.svg('copy', { size: 13, class: 'obs-inline-icon' }), 'Копировать'])
				])));
			}

			var keyInput = inputField(draft, 'private_key', { placeholder: editing && draft.private_key_set ? '•••••• (ключ уже сохранён)' : 'PrivateKey' });
			var publicHost = E('div', { 'class': 'obs-vpn-public-key' });
			form.appendChild(formRow('Приватный ключ', E('div', { 'class': 'xui-input-group' }, [
				keyInput,
				E('button', {
					'type': 'button',
					'class': 'xui-btn',
					'click': function() {
						vpn_api.vpnGenKeypair(draft.proto).then(function(res) {
							checkResponse(res, 'Генерация ключей не выполнена');
							draft.private_key = res.private_key || '';
							draft.public_key = res.public_key || draft.public_key;
							keyInput.value = draft.private_key;
							draft.private_key_set = true;
							publicHost.innerHTML = '';
							publicHost.appendChild(E('div', { 'class': 'xui-alert info obs-vpn-genkey-box' }, utils.notNull([
								E('div', { 'class': 'obs-vpn-genkey-row' }, [
									E('span', {}, 'PublicKey: '),
									E('code', { 'class': 'obs-mono' }, res.public_key || '—'),
									E('button', { 'type': 'button', 'class': 'xui-btn sm', 'click': function() { copyWithNotice(res.public_key, 'Публичный ключ'); } }, 'Копировать')
								]),
								res.preshared_key ? E('div', { 'class': 'obs-vpn-genkey-row' }, [
									E('span', {}, 'PSK: '),
									E('code', { 'class': 'obs-mono' }, res.preshared_key),
									E('button', { 'type': 'button', 'class': 'xui-btn sm', 'click': function() { copyWithNotice(res.preshared_key, 'PresharedKey'); } }, 'Копировать'),
									draft.peers && draft.peers[0] ? E('button', {
										'type': 'button',
										'class': 'xui-btn sm',
										'click': function() {
											draft.peers[0].preshared_key = res.preshared_key;
											draft.peers[0].clear_preshared_key = false;
											renderPeers();
											ui.addNotification(null, E('p', {}, 'PSK применён к первому пиру'), 'info');
										}
									}, 'Применить к пиру 1') : null
								]) : null
							])));
						}).catch(function(err) { notifyError('Ошибка генерации ключей', err); });
					}
				}, [icons.svg('key', { class: 'obs-inline-icon' }), 'Сгенерировать ключи'])
			])));
			form.appendChild(publicHost);

			var tableRowWrap = E('div', { 'class': 'obs-vpn-table-wrap', 'hidden': draft.route_mode === 'isolated' ? null : 'hidden' }, [
				formRow('Таблица маршрутизации (120..149)', inputField(draft, 'ip4table', { type: 'number', min: 120, max: 149, placeholder: 'авто' }), 'Оставьте пустым для автоматического выделения свободной таблицы.')
			]);
			form.appendChild(E('fieldset', { 'class': 'obs-vpn-fieldset' }, [
				E('legend', {}, 'Маршрутизация и Firewall'),
				E('div', { 'class': 'obs-vpn-route-options' }, [
					['isolated', 'Изолированный (для Proxy / выборочной маршрутизации)', 'Рекомендуется: основной WAN не меняется, создаётся отдельная таблица 120..149.'],
					['default', 'Весь трафик роутера', 'Туннель становится маршрутом по умолчанию для всего роутера.'],
					['manual', 'Вручную (без авто-маршрутов)', 'Только интерфейс; маршруты настраиваются отдельно.']
				].map(function(r) {
					var radio = E('input', { 'type': 'radio', 'name': 'obs-vpn-route', 'value': r[0] });
					radio.checked = draft.route_mode === r[0];
					radio.addEventListener('change', function() {
						if (radio.checked) {
							draft.route_mode = r[0];
							tableRowWrap.hidden = (r[0] !== 'isolated');
						}
					});
					return E('label', { 'class': 'obs-vpn-route-option' }, [radio, E('span', {}, [E('strong', {}, r[1]), E('small', {}, r[2])])]);
				})),
				tableRowWrap
			]));

			var otherVpns = [['', 'Нет (обычный маршрут)']];
			(((state.vpnData || {}).interfaces) || []).forEach(function(other) {
				if (other && other.name && other.name !== draft.name) {
					otherVpns.push([other.name, other.name + ' (' + protoLabel(other) + ')']);
				}
			});
			if (draft.tunlink && !otherVpns.some(function(c) { return c[0] === draft.tunlink; })) {
				otherVpns.push([draft.tunlink, draft.tunlink]);
			}
			var zones = firewallZoneChoices(draft.firewall_zone);
			form.appendChild(E('div', { 'class': 'obs-vpn-form-grid' }, utils.notNull([
				formRow('Firewall зона', selectField(draft, 'firewall_zone', zones), 'Определяет NAT и разрешённый транзит.'),
				formRow('Каскад (tunlink)', selectField(draft, 'tunlink', otherVpns), 'Направить внешний трафик этого туннеля через другой VPN.'),
				caps.truba_proxy_installed ? formRow('Интеграция Proxy', checkboxField(draft, 'add_proxy_outbound', 'Добавить интерфейс в Proxy Outbounds')) : null
			])));

			form.appendChild(detailsBox('Расширенные сетевые параметры', [
				E('div', { 'class': 'obs-vpn-form-grid' }, [
					formRow('fwmark', inputField(draft, 'fwmark', { placeholder: '0x51820' }), 'Метка пакетов для policy routing.'),
					formRow('metric', inputField(draft, 'metric', { type: 'number', min: 0, max: 65535, placeholder: 'авто' }), 'Метрика маршрута интерфейса.'),
					formRow('nohostroute', checkboxField(draft, 'nohostroute', 'Не создавать маршрут до endpoint (nohostroute)')),
					formRow('peerdns', checkboxField(draft, 'peerdns', 'Использовать DNS туннеля (peerdns)'))
				])
			], false));

			if (draft.proto === 'amneziawg') {
				var baseKeys = ['jc', 'jmin', 'jmax', 's1', 's2', 's3', 's4', 'h1', 'h2', 'h3', 'h4', 'i1', 'i2', 'i3', 'i4', 'i5'];
				var awg31Keys = ['content_padding_addition', 'rekey_after_time', 'rekey_timeout', 'reject_after_time', 'keepalive_timeout', 'max_handshake_attempts', 'header_protection_key'];
				var awgWarn = E('div', { 'class': 'xui-alert warn', 'hidden': 'hidden' }, 'Ошибка валидации: Jmin не может быть больше Jmax.');
				function checkJminJmax() {
					var jmin = Number(draft.awg.jmin);
					var jmax = Number(draft.awg.jmax);
					awgWarn.hidden = !(isFinite(jmin) && isFinite(jmax) && jmin > jmax);
				}
				checkJminJmax();
				var presetChips = E('div', { 'class': 'obs-vpn-awg-presets' }, AWG_PRESETS.map(function(pr) {
					return E('button', {
						'type': 'button',
						'class': 'xui-chip',
						'click': function() {
							Object.assign(draft.awg, pr.vals);
							renderMode();
						}
					}, pr.label);
				}));
				form.appendChild(detailsBox('Параметры AmneziaWG', [
					presetChips,
					awgWarn,
					E('div', { 'class': 'obs-vpn-awg-grid' }, baseKeys.map(function(k) {
						var isInit = (k === 'i1' || k === 'i2' || k === 'i3' || k === 'i4' || k === 'i5');
						return formRow(k.toUpperCase(), inputField(draft.awg, k, {
							placeholder: isInit ? 'не задано' : '0',
							onInput: (k === 'jmin' || k === 'jmax') ? checkJminJmax : null
						}));
					})),
					detailsBox('AmneziaWG 3.1', [
						E('div', { 'class': 'obs-vpn-awg-grid obs-vpn-awg-grid-extended' }, awg31Keys.map(function(k) {
							return formRow(k, inputField(draft.awg, k));
						})),
						E('div', { 'class': 'xui-toolbar-left' }, [
							checkboxField(draft.awg, 'random_trailers', 'RandomTrailers'),
							checkboxField(draft.awg, 'disable_cookies', 'DisableCookies')
						])
					], false)
				], true));
			}

			var peersHost = E('div', { 'class': 'obs-vpn-peer-editor-list' });
			function renderPeers() {
				peersHost.innerHTML = '';
				draft.peers.forEach(function(p, idx) {
					if (p.allowed_ips_text === undefined) p.allowed_ips_text = (p.allowed_ips || []).join(', ');
					var pskField = inputField(p, 'preshared_key', {
						placeholder: p.preshared_key_set ? '•••••• (установлен)' : 'необязательно'
					});
					var genPsk = E('button', {
						'type': 'button',
						'class': 'xui-btn sm',
						'click': function() {
							genPsk.disabled = true;
							vpn_api.vpnGenKeypair(draft.proto).then(function(res) {
								checkResponse(res, 'Генерация PSK не выполнена');
								if (res.preshared_key) {
									p.preshared_key = res.preshared_key;
									p.clear_preshared_key = false;
									pskField.value = res.preshared_key;
								}
							}).catch(function(err) { notifyError('Ошибка генерации PSK', err); }).then(function() { genPsk.disabled = false; });
						}
					}, [icons.svg('key', { size: 12, class: 'obs-inline-icon' }), 'Сгенерировать']);

					peersHost.appendChild(E('div', { 'class': 'obs-vpn-peer-editor' }, [
						E('div', { 'class': 'xui-toolbar' }, [
							E('strong', {}, 'Пир ' + (idx + 1) + (p.description ? ' · ' + p.description : '')),
							E('button', {
								'type': 'button',
								'class': 'xui-icon-btn danger',
								'title': 'Удалить пира',
								'click': function() { draft.peers.splice(idx, 1); renderPeers(); }
							}, icons.svg('trash', { size: 14 }))
						]),
						E('div', { 'class': 'obs-vpn-form-grid' }, utils.notNull([
							formRow('Описание', inputField(p, 'description', { mono: false, placeholder: 'Основной сервер' })),
							formRow('PublicKey', inputField(p, 'public_key')),
							formRow('PresharedKey (опц.)', E('div', { 'class': 'xui-input-group' }, [pskField, genPsk])),
							p.preshared_key_set ? formRow('Сброс PSK', checkboxField(p, 'clear_preshared_key', 'Очистить PSK')) : null,
							formRow('Endpoint host', inputField(p, 'endpoint_host', { placeholder: 'vpn.example.com или IP' })),
							formRow('Endpoint port', inputField(p, 'endpoint_port', { type: 'number', min: 1, max: 65535 })),
							formRow('AllowedIPs', inputField(p, 'allowed_ips_text', { placeholder: '0.0.0.0/0, ::/0', onInput: function(v) { p.allowed_ips = v.split(/[\s,]+/).filter(Boolean); } })),
							formRow('PersistentKeepalive', inputField(p, 'persistent_keepalive', { type: 'number', min: 0, max: 65535 })),
							formRow('Маршрут пира', checkboxField(p, 'route_allowed_ips', 'Маршрутизировать AllowedIPs')),
							formRow('Состояние', checkboxField(p, 'disabled', 'Отключить этого пира'))
						]))
					]));
				});
			}
			draft.peers.forEach(function(p) { p.allowed_ips_text = (p.allowed_ips || []).join(', '); });
			renderPeers();
			form.appendChild(E('fieldset', { 'class': 'obs-vpn-fieldset' }, [
				E('legend', {}, 'Пиры'),
				peersHost,
				E('button', {
					'type': 'button',
					'class': 'xui-btn sm',
					'click': function() {
						draft.peers.push({
							description: '',
							public_key: '',
							preshared_key: '',
							preshared_key_set: false,
							clear_preshared_key: false,
							endpoint_host: '',
							endpoint_port: 51820,
							allowed_ips: ['0.0.0.0/0'],
							allowed_ips_text: '0.0.0.0/0',
							route_allowed_ips: false,
							persistent_keepalive: 25,
							disabled: false
						});
						renderPeers();
					}
				}, '+ Добавить пира')
			]));
			modal.body.appendChild(form);
		}
		saveBtn.addEventListener('click', function() {
			if (saving) return;
			if (mode === 'import') { ui.addNotification(null, E('p', {}, 'Сначала вставьте и разберите .conf'), 'warning'); return; }
			if (!/^[a-zA-Z][a-zA-Z0-9_]{0,14}$/.test(String(draft.name || ''))) {
				ui.addNotification(null, E('p', {}, 'Укажите корректное имя интерфейса (1..15 символов [a-zA-Z0-9_], начинается с буквы)'), 'warning');
				return;
			}
			if (draft.proto === 'amneziawg' && Number(draft.awg.jmin) > Number(draft.awg.jmax)) {
				ui.addNotification(null, E('p', {}, 'AmneziaWG: Jmin не может быть больше Jmax'), 'warning');
				return;
			}
			saving = true; saveBtn.disabled = true; saveBtn.textContent = 'Сохранение…';
			var dnsList = String(draft.dns_text || '').split(/[\s,]+/).filter(Boolean);
			var addrList = String(draft.addresses_text || '').split(/[\s,]+/).filter(Boolean);
			var fwZone = draft.firewall_zone == null ? '' : String(draft.firewall_zone);
			var cleanPeers = (draft.peers || []).map(function(p) {
				var aips = p.allowed_ips_text != null ? String(p.allowed_ips_text).split(/[\s,]+/).filter(Boolean) : (p.allowed_ips || []);
				var out = {
					id: (p.id && String(p.id).indexOf('live_') !== 0) ? p.id : '',
					description: p.description || '',
					public_key: p.public_key || '',
					preshared_key: p.preshared_key || '',
					clear_preshared_key: !!p.clear_preshared_key,
					endpoint_host: p.endpoint_host || '',
					endpoint_port: p.endpoint_port || '',
					allowed_ips: aips,
					route_allowed_ips: !!p.route_allowed_ips,
					persistent_keepalive: p.persistent_keepalive != null ? p.persistent_keepalive : 25,
					disabled: !!p.disabled
				};
				return out;
			});
			var payload = {
				original_name: draft.original_name || '',
				name: String(draft.name || '').trim(),
				proto: draft.proto || 'wireguard',
				addresses: addrList,
				dns: dnsList,
				peerdns: !!draft.peerdns,
				mtu: draft.mtu,
				listen_port: draft.listen_port,
				private_key: draft.private_key || '',
				private_key_set: !!draft.private_key_set,
				route_mode: draft.route_mode || 'isolated',
				ip4table: draft.route_mode === 'isolated' ? String(draft.ip4table || '').trim() : '',
				tunlink: String(draft.tunlink || '').trim(),
				fwmark: String(draft.fwmark || '').trim(),
				metric: draft.metric !== '' && draft.metric != null ? draft.metric : '',
				nohostroute: !!draft.nohostroute,
				firewall_zone: fwZone,
				create_fw_zone: fwZone === 'obs_vpn',
				add_proxy_outbound: !!draft.add_proxy_outbound,
				disabled: !!draft.disabled,
				awg: draft.proto === 'amneziawg' ? Object.assign({}, draft.awg) : {},
				peers: cleanPeers
			};
			vpn_api.vpnSaveInterface(payload).then(function(res) {
				checkResponse(res, 'Сохранение не выполнено');
				modal.close();
				ui.addNotification(null, E('p', {}, 'Интерфейс ' + (res.name || draft.name) + ' сохранён' + ((res.warnings || []).length ? '; предупреждения: ' + res.warnings.join('; ') : '')), (res.warnings || []).length ? 'warning' : 'info');
				fetchVpnData(true);
			}).catch(function(err) {
				notifyError('Ошибка сохранения VPN', err);
			}).then(function() {
				saving = false; saveBtn.disabled = false; saveBtn.textContent = editing ? 'Сохранить изменения' : 'Создать VPN';
			});
		});
		renderMode();
		return modal;
	}
	function packageInstalled(packages, name) {
		if (!packages) return null;
		var list = Array.isArray(packages) ? packages : (packages.packages || packages.items || packages.installed || packages.components || []);
		if (!Array.isArray(list)) return null;
		for (var i = 0; i < list.length; i++) {
			var p = list[i];
			if (p === name || (p && (p.pkg === name || p.name === name))) return typeof p === 'object' && p.installed !== undefined ? !!p.installed : true;
		}
		return false;
	}
	function buildPackagesPanel() {
		var caps = (state.vpnData && state.vpnData.capabilities) || {};
		var ws = state.warpscoutStatus || {};
		var wsInstalled = !!(caps.has_warpscout || ws.installed);
		var wsVer = caps.warpscout_version || ws.version || '';
		var wsStorage = caps.warpscout_storage || ws.storage || '';
		var defs = [
			{ name: 'kmod-wireguard', title: 'Kernel WireGuard', desc: 'Модуль ядра Linux для WireGuard', installed: !!caps.has_wg_kmod, api: true },
			{ name: 'wireguard-tools', title: 'WireGuard Tools', desc: 'Утилита wg, генерация ключей и диагностика', installed: !!caps.has_wg, api: true },
			{ name: 'kmod-amneziawg', title: 'Kernel AmneziaWG', desc: 'Модуль ядра AmneziaWG с обфускацией пакетов', installed: !!caps.has_awg_kmod, api: true },
			{ name: 'amneziawg-tools', title: 'AmneziaWG Tools', desc: 'Утилита awg и генерация ключей', installed: !!caps.has_awg, api: true },
			{ name: 'openvpn-openssl', title: 'OpenVPN (OpenSSL)', desc: 'Поддержка классических OpenVPN-туннелей', installed: !!caps.has_openvpn, api: true },
			{ name: 'warpscout', title: 'WARP Scout', desc: 'Регистрация WARP, подбор обхода DPI и сканер эндпоинтов', installed: wsInstalled, job: true, detail: wsInstalled ? ((wsVer || 'установлен') + (wsStorage ? ' · ' + String(wsStorage).toUpperCase() : '')) : '' }
		];

		var diagPills = [
			E('span', { 'class': 'obs-pill info' }, 'Flash свободно: ' + utils.fmtBytes((caps.flash_free_kb || 0) * 1024)),
			E('span', { 'class': 'obs-pill info' }, 'RAM свободно: ' + utils.fmtBytes((caps.ram_free_kb || 0) * 1024)),
			E('span', { 'class': 'obs-pill dim' }, 'Всего RAM: ' + utils.fmtBytes((caps.mem_total_kb || 0) * 1024)),
			E('span', { 'class': 'obs-pill ' + (caps.warpscout_arch_supported === false ? 'crit' : 'info') }, 'Arch: ' + (caps.warpscout_arch || caps.warpscout_arch_raw || 'unknown')),
			E('span', { 'class': 'obs-pill ' + (caps.has_awg31 ? 'ok' : 'dim') }, 'AWG 3.1 netifd: ' + (caps.has_awg31 ? 'да' : 'нет')),
			E('span', { 'class': 'obs-pill ' + (caps.has_awg_go ? 'ok' : 'dim') }, 'amneziawg-go: ' + (caps.has_awg_go ? 'да' : 'нет')),
			E('span', { 'class': 'obs-pill ' + (caps.has_usque ? 'ok' : 'dim') }, 'usque: ' + (caps.has_usque ? 'да' : 'нет')),
			E('span', { 'class': 'obs-pill ' + (caps.truba_proxy_installed ? 'ok' : 'dim') }, 'truba-proxy: ' + (caps.truba_proxy_installed ? 'установлен' : 'нет'))
		];

		var rows = defs.map(function(p) {
			var installed = p.installed || packageInstalled(state.sysPackagesData, p.name) === true;
			var btnLabel = installed ? (p.job ? 'Обновить' : '✓ Установлен') : 'Установить';
			var btnDisabled = p.job ? (caps.warpscout_arch_supported === false) : installed;
			var btn = E('button', {
				'type': 'button',
				'class': 'xui-btn sm' + (installed ? (p.job ? '' : ' ghost') : ' primary'),
				'disabled': btnDisabled ? 'disabled' : null,
				'click': function() {
					if (btnDisabled) return;
					btn.disabled = true;
					btn.textContent = 'Установка…';
					var promise = p.job
						? vpn_api.runVpnJob('warpscout-install', { storage: state.vpnPkgWsStorage || 'flash' })
						: api.callInstallSystemPackages([p.name], '', true);
					Promise.resolve(promise).then(function(res) {
						checkResponse(res, 'Установка не выполнена');
						ui.addNotification(null, E('p', {}, p.name + ' установлен'), 'info');
						return Promise.all([fetchVpnData(true), fetchWarpscoutStatus(true), fetchPackages(true)]);
					}).catch(function(err) {
						notifyError('Ошибка установки ' + p.name, err);
						btn.disabled = false;
						btn.textContent = btnLabel;
					});
				}
			}, btnLabel);

			var actionCell;
			if (p.job) {
				var storageSel = E('select', { 'class': 'obs-inp obs-vpn-pkg-storage' }, [
					E('option', { 'value': 'flash', 'selected': state.vpnPkgWsStorage === 'flash' ? 'selected' : null }, 'Flash (/usr/bin)'),
					E('option', { 'value': 'ram', 'selected': state.vpnPkgWsStorage === 'ram' ? 'selected' : null }, 'RAM (/tmp)')
				]);
				storageSel.addEventListener('change', function() { state.vpnPkgWsStorage = storageSel.value; });
				actionCell = E('div', { 'class': 'obs-vpn-pkg-action' }, [storageSel, btn]);
			} else {
				actionCell = btn;
			}

			return E('tr', {}, [
				E('td', { 'class': 'h' }, [
					E('div', { 'class': 'obs-vpn-pkg-title' }, p.title),
					E('div', { 'class': 'obs-mono obs-vpn-pkg-code' }, p.name)
				]),
				E('td', {}, p.desc),
				E('td', {}, utils.notNull([
					E('span', { 'class': 'obs-pill ' + (installed ? 'ok' : 'warn') }, installed ? 'установлен' : 'отсутствует'),
					p.detail ? E('div', { 'class': 'obs-mono obs-vpn-meta-sub' }, p.detail) : null
				])),
				E('td', {}, actionCell)
			]);
		});

		return E('div', { 'class': 'xui-wrap' }, utils.notNull([
			state.vpnPackagesError ? E('div', { 'class': 'xui-alert warn' }, state.vpnPackagesError) : null,
			E('section', { 'class': 'obs-panel' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					E('span', { 'class': 'obs-label' }, 'Возможности системы и диагностика'),
					E('div', { 'class': 'right' }, [
						E('button', {
							'type': 'button',
							'class': 'xui-btn sm',
							'click': function() { fetchVpnData(true); fetchWarpscoutStatus(true); fetchPackages(true); }
						}, [icons.svg('refresh', { size: 13, class: 'obs-inline-icon' }), 'Перепроверить'])
					])
				]),
				E('div', { 'class': 'obs-vpn-diag-body' }, [
					E('div', { 'class': 'obs-vpn-diag-pills' }, diagPills)
				])
			]),
			E('section', { 'class': 'obs-panel' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					E('span', { 'class': 'obs-label' }, 'VPN пакеты и утилиты'),
					E('div', { 'class': 'right' }, [
						E('span', { 'class': 'obs-pill dim' }, 'OpenWrt / WARP Scout')
					])
				]),
				E('div', { 'class': 'obs-vpn-pkg-table-wrap' }, [
					E('table', { 'class': 'obs-tbl' }, [
						E('thead', {}, E('tr', {}, [
							E('th', {}, 'Компонент / Пакет'),
							E('th', {}, 'Назначение'),
							E('th', {}, 'Статус'),
							E('th', {}, 'Действие')
						])),
						E('tbody', {}, rows)
					])
				])
			])
		]));
	}
	function buildVpnTab() {
		if (!warpscout) warpscout = vpn_warpscout_ui.create(ctx, {
			openModal: openModal, formRow: formRow, inputField: inputField, selectField: selectField, checkboxField: checkboxField,
			detailsBox: detailsBox, copyText: copyText, copyWithNotice: copyWithNotice, downloadText: downloadText,
			refreshPanel: refreshPanel, fetchVpnData: fetchVpnData, fetchWarpscoutStatus: fetchWarpscoutStatus,
			notifyError: notifyError, checkResponse: checkResponse, errorText: errorText,
			switchSubTab: switchSubTab, firewallZoneChoices: firewallZoneChoices, wanInterfaceChoices: wanInterfaceChoices
		});
		var root = E('div', { 'id': 'sm-vpn-root', 'class': 'xui-wrap' });
		var topbar = E('div', { 'class': 'obs-px-topbar xui-card obs-vpn-topbar' }, [
			E('div', { 'class': 'obs-px-topbar-main' }, [
				E('div', { 'class': 'obs-vpn-topbar-title' }, [
					icons.svg('vpn', { size: 17, class: 'obs-inline-icon' }),
					E('strong', {}, 'VPN Control Center')
				]),
				E('div', { 'id': 'sm-vpn-cap-pills', 'class': 'obs-px-topbar-meta' }, buildCapPills())
			]),
			E('div', { 'class': 'obs-px-topbar-controls' }, [
				E('button', { 'type': 'button', 'class': 'xui-btn primary', 'click': function() { openVpnEditor(null, false); } }, [icons.svg('plus', { class: 'obs-inline-icon' }), 'Новый VPN']),
				E('button', { 'type': 'button', 'class': 'xui-btn', 'click': function() { openVpnEditor(null, true); } }, [icons.svg('upload', { class: 'obs-inline-icon' }), 'Импорт .conf']),
				E('button', { 'type': 'button', 'class': 'xui-btn icon-only', 'title': 'Обновить', 'aria-label': 'Обновить', 'click': function() { fetchVpnData(true); fetchWarpscoutStatus(true); } }, icons.svg('refresh', { size: 15 }))
			])
		]);
		root.appendChild(topbar);
		root.appendChild(E('div', { 'class': 'obs-kpis' }, [
			E('div', { 'class': 'obs-kpi cyan' }, [E('span', { 'class': 'obs-label' }, 'VPN интерфейсы'), E('div', { 'id': 'sm-vpn-kpi-total', 'class': 'v' }, '—')]),
			E('div', { 'class': 'obs-kpi mint' }, [E('span', { 'class': 'obs-label' }, 'Активные (UP)'), E('div', { 'id': 'sm-vpn-kpi-active', 'class': 'v' }, '—')]),
			E('div', { 'class': 'obs-kpi mint' }, [E('span', { 'class': 'obs-label' }, 'Handshake OK'), E('div', { 'id': 'sm-vpn-kpi-handshake', 'class': 'v' }, '—')]),
			E('div', { 'class': 'obs-kpi cyan' }, [
				E('span', { 'class': 'obs-label' }, 'Трафик RX / TX'),
				E('div', { 'id': 'sm-vpn-kpi-traffic', 'class': 'v' }, '—'),
				E('div', { 'id': 'sm-vpn-kpi-traffic-sub', 'class': 'd obs-mono' }, '↓ 0 B/s · ↑ 0 B/s')
			])
		]));
		var subtabs = [
			{ id: 'interfaces', label: 'Интерфейсы', badge: E('span', { 'id': 'sm-vpn-tab-count', 'class': 'obs-pill dim' }, '0') },
			{ id: 'warpscout', label: 'WARP Scout', badge: E('span', { 'id': 'sm-vpn-ws-live', 'class': 'obs-pill info', 'hidden': 'hidden' }, 'активен') },
			{ id: 'packages', label: 'Пакеты и диагностика', badge: null }
		];
		root.appendChild(E('div', { 'class': 'xui-subtabs', 'role': 'tablist', 'aria-label': 'Разделы VPN' }, subtabs.map(function(t) {
			var active = state.vpnSubTab === t.id;
			return E('button', {
				'type': 'button',
				'role': 'tab',
				'class': 'xui-subtab' + (active ? ' active' : ''),
				'data-vpn-subtab': t.id,
				'aria-selected': active ? 'true' : 'false',
				'click': function() { switchSubTab(t.id); }
			}, utils.notNull([E('span', {}, t.label), t.badge]));
		})));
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
