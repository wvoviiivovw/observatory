'use strict';
'require baseclass';
'require observatory.utils as utils';
'require observatory.icons as icons';
'require observatory.truba_api as truba_api';

function createClientsTab(ctx) {
	var state = ctx.state;

	function ensureTrubaLoaded() {
		if (ctx._trubaClientsProbed) return;
		ctx._trubaClientsProbed = true;
		truba_api.detectAvailable(false).then(function(avail) {
			state.trubaAvailable = !!avail;
			if (!avail) return;
			if (!state.trubaConfig && !state.trubaConfigLoading) {
				state.trubaConfigLoading = true;
				truba_api.getConfig().then(function(cfg) {
					state.trubaConfigLoading = false;
					if (cfg && typeof cfg === 'object' && cfg.ok !== false) {
						state.trubaConfig = cfg;
						state.trubaConfigSeq = (Number(state.trubaConfigSeq) || 0) + 1;
						updateClientsInPlace();
					}
				}).catch(function() {
					state.trubaConfigLoading = false;
				});
			} else {
				updateClientsInPlace();
			}
		}).catch(function() {});
	}

	function getClientTrubaPolicyMeta(c) {
		if (!c || !truba_api.isAvailableCached() || !state.trubaConfig) return null;
		var cfg = state.trubaConfig;
		var policies = Array.isArray(cfg.client_policies) ? cfg.client_policies : [];
		var sections = Array.isArray(cfg.sections) ? cfg.sections : [];
		var secNameById = {};
		sections.forEach(function(s) {
			var sid = s && (s.id || s['.name']);
			if (sid) secNameById[sid] = s.name || sid;
		});

		var cip = c.ip ? String(c.ip).trim().toLowerCase() : '';
		var cmac = c.mac ? String(c.mac).trim().toLowerCase() : '';

		for (var i = 0; i < policies.length; i++) {
			var p = policies[i];
			if (!p || !p.target || !p.mode || p.mode === 'default') continue;
			var t = String(p.target).trim().toLowerCase();
			var match = (cip && t === cip) || (cmac && t === cmac) ||
				(cip && t.indexOf('/') >= 0 && utils.ipMatchesSubnet && utils.ipMatchesSubnet(cip, t));
			if (!match) continue;
			if (p.mode === 'direct')
				return { label: 'Direct', cls: 'ok', title: 'Политика truba-proxy: Напрямую в WAN (Direct)' };
			if (p.mode === 'block')
				return { label: 'Block', cls: 'crit', title: 'Политика truba-proxy: Блокировать прокси' };
			if (p.mode === 'section') {
				var sName = secNameById[p.section_id] || p.section_id || 'Секция';
				return { label: 'Прокси: ' + utils.middleTruncate(sName, 14), cls: 'info', title: 'Политика truba-proxy: Весь трафик → ' + sName };
			}
		}

		for (var j = 0; j < sections.length; j++) {
			var sec = sections[j];
			if (!sec || sec.enabled === '0' || sec.enabled === false) continue;
			var fList = Array.isArray(sec.full_route_clients)
				? sec.full_route_clients
				: (sec.full_route_clients ? String(sec.full_route_clients).split(/[\s,;]+/) : []);
			for (var k = 0; k < fList.length; k++) {
				var ft = String(fList[k] || '').trim().toLowerCase();
				if (!ft) continue;
				if ((cip && ft === cip) || (cmac && ft === cmac) ||
					(cip && ft.indexOf('/') >= 0 && utils.ipMatchesSubnet && utils.ipMatchesSubnet(cip, ft))) {
					var sn = sec.name || sec.id || sec['.name'] || 'Секция';
					return { label: 'Прокси: ' + utils.middleTruncate(sn, 14), cls: 'info', title: 'Полный маршрут через секцию «' + sn + '»' };
				}
			}
		}
		return null;
	}

	function isClientWifi(c) {
		return !!(c && (c.is_wifi || c.wifi || c.conn_type === 'wifi'));
	}

	function isClientVpn(c) {
		return !!(c && (c.entity_type === 'vpn_peer' || c.conn_type === 'vpn' || (c.wg_client_badge && c.wg_client_badge.dev)));
	}

	function isClientGuest(c) {
		if (!c) return false;
		if (c.guest || c.is_guest) return true;
		var txt = [
			c.port,
			c.dev,
			c.master,
			c.network,
			c.zone,
			c.wifi && c.wifi.ssid
		].filter(Boolean).join(' ').toLowerCase();
		return txt.indexOf('guest') >= 0 || txt.indexOf('гост') >= 0;
	}

	function isClientActive(c) {
		if (!c) return false;
		var spd = (Number(c.rx_bps) || 0) + (Number(c.tx_bps) || 0);
		var conns = Number(c.active_conns != null ? c.active_conns : (c.conn_count || 0)) || 0;
		return spd > 0 || conns > 0;
	}

	function getClientName(c) {
		if (!c) return '—';
		if (c.hostname && c.hostname !== c.ip) return c.hostname;
		if (c.name && c.name !== c.ip) return c.name;
		return c.ip || c.mac || '—';
	}

	function getClientVendor(c) {
		if (!c) return '';
		if (c.vendor) return String(c.vendor);
		if (utils.lookupMacVendor && c.mac) return utils.lookupMacVendor(c.mac) || '';
		return '';
	}

	function getClientIfaceText(c) {
		if (!c) return '—';
		if (isClientWifi(c)) {
			var band = (c.wifi && c.wifi.band) ? (utils.localizeBand ? utils.localizeBand(c.wifi.band) : c.wifi.band) : '';
			var ssid = (c.wifi && c.wifi.ssid) ? c.wifi.ssid : '';
			var iface = c.port || c.dev || '';
			return [band || 'Wi-Fi', ssid || iface].filter(Boolean).join(' · ');
		}
		if (isClientVpn(c)) {
			var wgDev = (c.wg_client_badge && c.wg_client_badge.dev) ? c.wg_client_badge.dev : (c.dev || c.port || '');
			return wgDev ? ('VPN · ' + wgDev) : 'VPN';
		}
		return c.port || c.dev || c.master || 'LAN';
	}

	function ruleMatchesClient(r, c) {
		if (!r || !c || !r.target) return false;
		var t = String(r.target).trim().toLowerCase();
		if (!t || t === 'all' || t === '*') return false;
		var cip = c.ip ? String(c.ip).trim().toLowerCase() : '';
		var cmac = c.mac ? String(c.mac).trim().toLowerCase() : '';
		if (cip && t === cip) return true;
		if (cmac && t === cmac) return true;
		if (cip && Array.isArray(r.resolved_ips)) {
			for (var i = 0; i < r.resolved_ips.length; i++) {
				if (String(r.resolved_ips[i] || '').trim().toLowerCase() === cip) return true;
			}
		}
		if (cip && t.indexOf('/') >= 0 && utils.ipMatchesSubnet && utils.ipMatchesSubnet(cip, t))
			return true;
		return false;
	}

	function getClientQosMeta(c) {
		var lim = state.limitsData;
		var rules = (lim && Array.isArray(lim.rules)) ? lim.rules : [];
		if (!rules.length || !c) return { limitLabel: '', limitTitle: '', blocked: !!c.blocked };

		var limitKbps = 0;
		var limitName = '';
		var blocked = !!c.blocked;
		for (var i = 0; i < rules.length; i++) {
			var r = rules[i];
			if (!r || r.enabled === false) continue;
			if (!ruleMatchesClient(r, c)) continue;
			var rt = r.rule_type || 'speed';
			if (rt === 'speed' && r.active_now !== false) {
				var dl = Number(r.dl_kbps) || 0;
				var ul = Number(r.ul_kbps) || 0;
				var val = dl > 0 ? dl : ul;
				if (val > 0 && (limitKbps === 0 || val < limitKbps)) {
					limitKbps = val;
					limitName = r.name || '';
				}
			} else if (rt === 'block_internet' && r.active_now !== false) {
				blocked = true;
			}
		}

		var limitLabel = '';
		if (limitKbps > 0) {
			if (limitKbps >= 1000) {
				var mVal = Math.round((limitKbps / 1000) * 10) / 10;
				limitLabel = String(mVal).replace(/\.0$/, '') + 'M';
			} else {
				limitLabel = Math.round(limitKbps) + 'K';
			}
		}

		return {
			limitLabel: limitLabel,
			limitTitle: limitLabel ? ('Лимит скорости' + (limitName ? (': ' + limitName) : '') + ' (' + limitLabel + ')') : '',
			blocked: blocked
		};
	}

	function getClientStatusMeta(c, qosMeta) {
		if (!c) return { cls: 'dim', label: 'away' };
		if ((qosMeta && qosMeta.blocked) || c.blocked)
			return { cls: 'crit', label: 'blocked' };
		var active = isClientActive(c);
		if (c.online === false) return { cls: 'dim', label: 'away' };
		if (active) return { cls: 'ok', label: 'online' };
		if (c.online === true || c.arp_verified || c.fdb_verified || isClientWifi(c) || isClientVpn(c))
			return { cls: 'warn', label: 'idle' };
		return { cls: 'dim', label: 'away' };
	}

	function getFilteredClients() {
		var snap = state.snapshot || {};
		var all = Array.isArray(snap.clients) ? snap.clients : [];
		var flt = state.clientsFilter || 'all';
		var q = String(state.clientsSearch || '').trim().toLowerCase();

		var list = all.filter(function(c) {
			if (!c || c.is_router) return false;
			if (ctx.matchesClientGlobalFilter && !ctx.matchesClientGlobalFilter(c))
				return false;

			var wifi = isClientWifi(c);
			var vpn = isClientVpn(c);
			if (flt === 'wifi' && !wifi) return false;
			if (flt === 'wired' && (wifi || vpn || isClientGuest(c))) return false;
			if (flt === 'guest' && !isClientGuest(c)) return false;
			if (flt === 'vpn' && !vpn) return false;
			if (flt === 'active' && !isClientActive(c)) return false;

			if (q) {
				var hay = [
					getClientName(c),
					c.ip,
					c.mac,
					getClientVendor(c),
					getClientIfaceText(c),
					c.wifi && c.wifi.ssid,
					c.wg_client_badge && c.wg_client_badge.dev
				].join(' ').toLowerCase();
				if (hay.indexOf(q) < 0) return false;
			}
			return true;
		});

		list.sort(function(a, b) {
			var sa = (Number(a.rx_bps) || 0) + (Number(a.tx_bps) || 0);
			var sb = (Number(b.rx_bps) || 0) + (Number(b.tx_bps) || 0);
			if (sb !== sa) return sb - sa;
			var ca = Number(a.active_conns != null ? a.active_conns : (a.conn_count || 0)) || 0;
			var cb = Number(b.active_conns != null ? b.active_conns : (b.conn_count || 0)) || 0;
			if (cb !== ca) return cb - ca;
			var oa = a.online === false ? 0 : 1;
			var ob = b.online === false ? 0 : 1;
			if (ob !== oa) return ob - oa;
			var ia = utils.parseIpv4Num ? utils.parseIpv4Num(a.ip) : -1;
			var ib = utils.parseIpv4Num ? utils.parseIpv4Num(b.ip) : -1;
			if (ia >= 0 && ib >= 0 && ia !== ib) return ia - ib;
			return String(a.ip || '').localeCompare(String(b.ip || ''));
		});

		return list;
	}

	function renderClientRows() {
		var rows = getFilteredClients();
		if (!rows.length) {
			return [
				E('tr', {}, [
					E('td', {
						'colspan': '9',
						'style': 'text-align:center;color:var(--obs-text3);padding:22px;'
					}, 'ничего не найдено — измените фильтр')
				])
			];
		}

		return rows.map(function(c) {
			var hostName = getClientName(c);
			var vendor = getClientVendor(c);
			var macEl = c.mac
				? [
					E('span', { 'style': 'color:var(--obs-text3);' }, c.mac),
					vendor ? (' · ' + vendor) : ''
				]
				: (vendor || '—');

			var sigVal = (c.wifi && c.wifi.signal != null && isFinite(Number(c.wifi.signal))) ? Number(c.wifi.signal) : null;
			var sigColor = 'var(--obs-text3)';
			if (sigVal !== null) {
				sigColor = sigVal > -55
					? 'var(--obs-mint)'
					: (sigVal > -70 ? 'var(--obs-amber)' : 'var(--obs-red)');
			}
			var retryTxt = (c.wifi && c.wifi.retry_pct != null && isFinite(Number(c.wifi.retry_pct)))
				? (' · ' + Math.round(Number(c.wifi.retry_pct)) + '%')
				: '';

			var qosMeta = getClientQosMeta(c);
			var st = getClientStatusMeta(c, qosMeta);
			var conns = Number(c.active_conns != null ? c.active_conns : (c.conn_count || 0)) || 0;
			var rxBps = Number(c.rx_bps) || 0;
			var txBps = Number(c.tx_bps) || 0;

			var hostBadges = [];
			if (c.doh_suspect) {
				hostBadges.push(E('span', {
					'class': 'obs-pill warn',
					'style': 'margin-left:6px;font-size:var(--obs-text-2xs);padding:1px 6px;',
					'title': 'Обнаружены DoH/DoT или несопоставленные внешние потоки'
				}, 'DoH'));
			}
			if (c.subnet_anomaly) {
				hostBadges.push(E('span', {
					'class': 'obs-pill warn',
					'style': 'margin-left:6px;font-size:var(--obs-text-2xs);padding:1px 6px;',
					'title': c.anomaly_reason || 'IP вне ожидаемой подсети'
				}, [icons.svg('alert', { class: 'obs-inline-icon' }), 'IP']));
			}

			var statusBadges = [E('span', { 'class': 'obs-pill ' + st.cls }, st.label)];
			if (qosMeta.limitLabel) {
				statusBadges.push(E('span', {
					'class': 'obs-pill dim',
					'style': 'margin-left:5px;',
					'title': qosMeta.limitTitle
				}, qosMeta.limitLabel));
			}
			var trubaMeta = getClientTrubaPolicyMeta(c);
			if (trubaMeta) {
				statusBadges.push(E('span', {
					'class': 'obs-pill ' + trubaMeta.cls,
					'style': 'margin-left:5px;cursor:pointer;',
					'title': trubaMeta.title + ' (нажмите для перехода в политики устройств Proxy)',
					'click': function(ev) {
						if (ev && ev.stopPropagation) ev.stopPropagation();
						state.proxySubTab = 'devices';
						state.trubaDevicesSearch = c.ip || c.hostname || '';
						if (ctx.switchTab) ctx.switchTab('proxy');
					}
				}, trubaMeta.label));
			}

			function openDrawer() {
				if (ctx.openEntityDrawer)
					ctx.openEntityDrawer('client', c.ip || c.mac, hostName, c);
			}

			var ifaceTxt = getClientIfaceText(c);
			var macTitle = c.mac ? (c.mac + (vendor ? (' · ' + vendor) : '')) : (vendor || '');
			return E('tr', {
				'data-id': hostName,
				'data-ip': c.ip || '',
				'tabindex': '0',
				'style': 'cursor:pointer;',
				'title': 'Открыть инспектор клиента',
				'click': openDrawer,
				'keydown': function(ev) {
					if ((ev.key === 'Enter' || ev.key === ' ') && ev.target === ev.currentTarget) {
						ev.preventDefault();
						openDrawer();
					}
				}
			}, [
				E('td', { 'class': 'h', 'style': 'overflow:hidden;', 'title': hostName }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:4px;flex-wrap:nowrap;min-width:0;overflow:hidden;' }, [
						E('span', { 'style': 'min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' }, hostName)
					].concat(hostBadges.map(function(b) { if (b && b.style) b.style.flexShrink = '0'; return b; })))
				]),
				E('td', { 'style': 'font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', 'title': c.ip || '' }, c.ip || '—'),
				E('td', { 'style': 'font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', 'title': macTitle }, macEl),
				E('td', { 'style': 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', 'title': ifaceTxt }, ifaceTxt),
				E('td', {
					'class': 'num',
					'style': 'color:' + sigColor + ';white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums;'
				}, sigVal !== null ? (sigVal + ' dBm' + retryTxt) : '—'),
				E('td', {
					'class': 'num',
					'style': 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums;',
					'title': c.rx_bytes != null ? ('Всего RX: ' + utils.fmtBytes(c.rx_bytes)) : ''
				}, utils.fmtBitsSpeed(rxBps)),
				E('td', {
					'class': 'num',
					'style': 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums;',
					'title': c.tx_bytes != null ? ('Всего TX: ' + utils.fmtBytes(c.tx_bytes)) : ''
				}, utils.fmtBitsSpeed(txBps)),
				E('td', { 'class': 'num', 'style': 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums;' }, String(conns)),
				E('td', { 'style': 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;' }, statusBadges)
			]);
		});
	}

	function updateClientsInPlace() {
		var tb = document.getElementById('sm-clients-tbody');
		if (!tb) return;
		var rows = renderClientRows();
		tb.innerHTML = '';
		rows.forEach(function(tr) { tb.appendChild(tr); });

		var cntEl = document.getElementById('sm-clients-count');
		if (cntEl) {
			var snap = state.snapshot || {};
			var total = Array.isArray(snap.clients) ? snap.clients.filter(function(c) { return c && !c.is_router; }).length : 0;
			var shown = getFilteredClients().length;
			cntEl.textContent = shown === total ? String(total) : (shown + ' / ' + total);
		}
	}

	function buildClientsTab() {
		if (!state.clientsFilter) state.clientsFilter = 'all';
		if (!state.limitsData && ctx.fetchLimits && !ctx.limitsSoftFetched) {
			ctx.limitsSoftFetched = true;
			setTimeout(function() { ctx.fetchLimits(); }, 0);
		}
		setTimeout(function() { ensureTrubaLoaded(); }, 0);

		var snap = state.snapshot || {};
		var totalClients = Array.isArray(snap.clients) ? snap.clients.filter(function(c) { return c && !c.is_router; }).length : 0;
		var shownClients = getFilteredClients().length;

		var filterDefs = [
			{ id: 'all', label: 'все' },
			{ id: 'active', label: 'Активные' },
			{ id: 'wifi', label: 'wi-fi' },
			{ id: 'wired', label: 'проводные' },
			{ id: 'vpn', label: 'VPN' },
			{ id: 'guest', label: 'гостевые' }
		];

		var chipEls = {};
		function syncFilterChips() {
			filterDefs.forEach(function(f) {
				if (chipEls[f.id]) {
					chipEls[f.id].setAttribute('aria-pressed', (state.clientsFilter || 'all') === f.id ? 'true' : 'false');
				}
			});
		}

		var filterBtns = filterDefs.map(function(f) {
			var btn = E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'data-cflt': f.id,
				'aria-pressed': (state.clientsFilter || 'all') === f.id ? 'true' : 'false',
				'click': function() {
					state.clientsFilter = f.id;
					syncFilterChips();
					updateClientsInPlace();
				}
			}, f.label);
			chipEls[f.id] = btn;
			return btn;
		});

		var searchIn = E('input', {
			'id': 'sm-clients-search',
			'type': 'search',
			'class': 'obs-inp',
			'style': 'width:210px;max-width:100%;',
			'placeholder': 'поиск: имя / ip / mac',
			'value': state.clientsSearch || '',
			'input': function(ev) {
				state.clientsSearch = ev.target.value;
				updateClientsInPlace();
			}
		});

		var headRight = E('div', { 'class': 'right' }, filterBtns.concat([searchIn]));

		var headEl = E('div', { 'class': 'obs-panel-head' }, [
			E('div', { 'style': 'display:flex;align-items:center;gap:8px;' }, [
				E('span', { 'class': 'obs-label' }, 'Клиенты сети'),
				E('span', { 'id': 'sm-clients-count', 'class': 'obs-pill dim' },
					shownClients === totalClients ? String(totalClients) : (shownClients + ' / ' + totalClients))
			]),
			headRight
		]);

		var tbl = E('table', {
			'class': 'obs-tbl obs-tbl-fixed',
			'id': 'clients-tbl',
			'style': 'table-layout:fixed;width:100%;min-width:920px;'
		}, [
			E('colgroup', {}, [
				E('col', { 'style': 'width:18%;' }),
				E('col', { 'style': 'width:11%;' }),
				E('col', { 'style': 'width:17%;' }),
				E('col', { 'style': 'width:12%;' }),
				E('col', { 'style': 'width:9%;' }),
				E('col', { 'style': 'width:9%;' }),
				E('col', { 'style': 'width:9%;' }),
				E('col', { 'style': 'width:5%;' }),
				E('col', { 'style': 'width:10%;' })
			]),
			E('thead', {}, [
				E('tr', {}, [
					E('th', {}, 'Хост'),
					E('th', {}, 'IP'),
					E('th', {}, 'MAC / вендор'),
					E('th', {}, 'Интерфейс'),
					E('th', { 'class': 'num', 'style': 'font-variant-numeric:tabular-nums;' }, 'Сигнал'),
					E('th', { 'class': 'num', 'style': 'font-variant-numeric:tabular-nums;' }, 'RX ▼'),
					E('th', { 'class': 'num', 'style': 'font-variant-numeric:tabular-nums;' }, 'TX ▲'),
					E('th', { 'class': 'num', 'style': 'font-variant-numeric:tabular-nums;' }, 'Соед.'),
					E('th', {}, 'Статус')
				])
			]),
			E('tbody', { 'id': 'sm-clients-tbody' }, renderClientRows())
		]);

		return E('div', { 'class': 'obs-panel' }, [
			headEl,
			E('div', { 'style': 'overflow-x:auto;' }, [tbl])
		]);
	}

	return {
		buildClientsTab: buildClientsTab,
		updateClientsInPlace: updateClientsInPlace
	};
}

return baseclass.extend({
	create: createClientsTab,
	createClientsTab: createClientsTab
});
