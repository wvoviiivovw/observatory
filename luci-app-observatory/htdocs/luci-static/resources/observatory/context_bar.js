'use strict';
'require baseclass';
'require observatory.utils as utils';
'require observatory.icons as icons';

return baseclass.extend({
	create: function(ctx) {
		function hasAnyActiveContextFilter() {
			var st = (ctx && ctx.state) ? ctx.state : {};
			return !!(
				(st.search && String(st.search).trim() !== '') ||
				st.filterClientIp ||
				st.filterDomain ||
				st.filterIface ||
				st.filterSubnet ||
				st.filterUplink ||
				st.filterService ||
				st.connOnlyDoh ||
				st.connOnlyDns53 ||
				st.dnsSelfFilter
			);
		}

		function shouldShowContextBar() {
			var st = (ctx && ctx.state) ? ctx.state : {};
			return !!(st.searchBarOpen || hasAnyActiveContextFilter());
		}

		function syncContextBarVisibility() {
			if (!ctx || !ctx.ctxBarEl) return;
			ctx.ctxBarEl.style.display = shouldShowContextBar() ? 'flex' : 'none';
		}

		function clearAllContextFilters() {
			if (!ctx || !ctx.state) return;
			ctx.state.search = '';
			ctx.state.filterClientIp = null;
			ctx.state.filterIface = '';
			ctx.state.filterSubnet = '';
			ctx.state.filterUplink = '';
			ctx.state.filterDomain = null;
			ctx.state.filterService = '';
			ctx.state.connOnlyDoh = false;
			ctx.state.connOnlyDns53 = false;
			ctx.state.dnsSelfFilter = false;
			updateContextBar();
			if (typeof ctx.renderTab === 'function')
				ctx.renderTab();
		}

		function makeFilterPill(label, title, onClick) {
			return E('button', {
				'type': 'button',
				'class': 'obs-chip obs-pill-rm',
				'aria-pressed': 'true',
				'title': title,
				'click': onClick
			}, [
				E('span', {}, label),
				E('span', { 'aria-hidden': 'true', 'style': 'opacity:0.75;' }, icons.svg('close', { class: 'obs-inline-icon' }))
			]);
		}

		function updateContextBarPills() {
			if (!ctx || !ctx.ctxPillsEl) return;
			ctx.ctxPillsEl.className = 'obs-ctx-pills sm-ctx-pills';
			ctx.ctxPillsEl.innerHTML = '';
			var st = ctx.state || {};
			var pills = [];

			if (st.filterClientIp) {
				var cObj = ((st.snapshot && st.snapshot.clients) || []).filter(function(c) { return c && c.ip === st.filterClientIp; })[0];
				pills.push(makeFilterPill(
					'Клиент: ' + (cObj && cObj.hostname ? cObj.hostname : st.filterClientIp),
					'Снять фильтр клиента',
					function() { st.filterClientIp = null; updateContextBar(); if (ctx.renderTab) ctx.renderTab(); }
				));
			}
			if (st.filterIface) {
				pills.push(makeFilterPill(
					'Интерфейс: ' + st.filterIface,
					'Снять фильтр интерфейса',
					function() { st.filterIface = ''; updateContextBar(); if (ctx.renderTab) ctx.renderTab(); }
				));
			}
			if (st.filterSubnet) {
				pills.push(makeFilterPill(
					'Подсеть: ' + st.filterSubnet,
					'Снять фильтр подсети',
					function() { st.filterSubnet = ''; updateContextBar(); if (ctx.renderTab) ctx.renderTab(); }
				));
			}
			if (st.filterUplink) {
				pills.push(makeFilterPill(
					'Аплинк: ' + st.filterUplink,
					'Снять фильтр аплинка',
					function() { st.filterUplink = ''; updateContextBar(); if (ctx.renderTab) ctx.renderTab(); }
				));
			}
			if (st.filterDomain) {
				pills.push(makeFilterPill(
					'Домен: ' + st.filterDomain,
					'Снять фильтр домена/IP',
					function() { st.filterDomain = null; updateContextBar(); if (ctx.renderTab) ctx.renderTab(); }
				));
			}
			if (st.filterService) {
				pills.push(makeFilterPill(
					'Сервис: ' + st.filterService,
					'Снять фильтр сервиса',
					function() { st.filterService = ''; updateContextBar(); if (ctx.renderTab) ctx.renderTab(); }
				));
			}
			if (st.connOnlyDoh) {
				pills.push(makeFilterPill(
					'Только DoH/DoT',
					'Снять фильтр DoH/DoT',
					function() { st.connOnlyDoh = false; updateContextBar(); if (ctx.renderTab) ctx.renderTab(); }
				));
			}
			if (st.connOnlyDns53) {
				pills.push(makeFilterPill(
					'Только внешний DNS :53',
					'Снять фильтр внешнего DNS :53',
					function() { st.connOnlyDns53 = false; updateContextBar(); if (ctx.renderTab) ctx.renderTab(); }
				));
			}
			if (st.dnsSelfFilter) {
				pills.push(makeFilterPill(
					'Клиент: OpenWRT (self)',
					'Снять фильтр OpenWRT (self)',
					function() { st.dnsSelfFilter = false; updateContextBar(); if (ctx.renderTab) ctx.renderTab(); }
				));
			}
			if (hasAnyActiveContextFilter()) {
				pills.push(E('button', {
					'type': 'button',
					'class': 'obs-chip danger',
					'aria-pressed': 'true',
					'title': 'Сбросить все активные фильтры и поиск',
					'click': clearAllContextFilters
				}, 'Сбросить всё'));
			}
			pills.forEach(function(p) { ctx.ctxPillsEl.appendChild(p); });
			syncContextBarVisibility();
		}

		function ensureContextBarShortcuts() {
			if (!ctx || !ctx.ctxBarEl) return;
			var bar = ctx.ctxBarEl;
			bar.className = 'obs-ctx-bar';
			if (ctx.ctxSearchIn)
				ctx.ctxSearchIn.className = 'obs-inp obs-ctx-search';
			if (ctx.ctxPillsEl)
				ctx.ctxPillsEl.className = 'obs-ctx-pills sm-ctx-pills';

			if (!ctx.ctxKbdHintEl) {
				ctx.ctxKbdHintEl = E('kbd', {
					'id': 'sm-ctx-kbd-hint',
					'class': 'obs-pill dim',
					'title': 'Нажмите / для быстрого фокуса на поиске',
					'style': 'cursor:pointer;user-select:none;flex:none;',
					'click': function() {
						if (ctx.ctxSearchIn && typeof ctx.ctxSearchIn.focus === 'function') {
							ctx.ctxSearchIn.focus();
							if (typeof ctx.ctxSearchIn.select === 'function')
								ctx.ctxSearchIn.select();
						}
					}
				}, '/');
			}
			if (!ctx.ctxKbdHintEl.parentNode) {
				if (ctx.ctxPillsEl && ctx.ctxPillsEl.parentNode === bar)
					bar.insertBefore(ctx.ctxKbdHintEl, ctx.ctxPillsEl);
				else
					bar.appendChild(ctx.ctxKbdHintEl);
			}
			if (!ctx.ctxShortcutsBtnEl) {
				ctx.ctxShortcutsBtnEl = E('button', {
					'id': 'sm-ctx-shortcuts-btn',
					'type': 'button',
					'class': 'obs-chip',
					'title': 'Горячие клавиши (?)',
					'aria-label': 'Горячие клавиши (?)',
					'aria-expanded': ctx.state && ctx.state.shortcutsModalOpen ? 'true' : 'false',
					'style': 'margin-left:auto;',
					'click': function(ev) {
						if (ev && ev.stopPropagation) ev.stopPropagation();
						if (typeof ctx.toggleShortcutsModal === 'function')
							ctx.toggleShortcutsModal();
						else if (ctx.state)
							ctx.state.shortcutsModalOpen = !ctx.state.shortcutsModalOpen;
					}
				}, icons.svg('help', { class: 'obs-inline-icon' }));
			}
			if (!ctx.ctxShortcutsBtnEl.parentNode) {
				bar.appendChild(ctx.ctxShortcutsBtnEl);
			}
			if (!ctx.ctxCloseBtnEl) {
				ctx.ctxCloseBtnEl = E('button', {
					'id': 'sm-ctx-close-btn',
					'type': 'button',
					'class': 'obs-chip',
					'title': 'Скрыть панель поиска',
					'aria-label': 'Скрыть панель поиска',
					'click': function(ev) {
						if (ev && ev.stopPropagation) ev.stopPropagation();
						if (!ctx.state) return;
						ctx.state.searchBarOpen = false;
						if (hasAnyActiveContextFilter())
							clearAllContextFilters();
						else
							updateContextBar();
					}
				}, icons.svg('close', { class: 'obs-inline-icon' }));
			}
			if (!ctx.ctxCloseBtnEl.parentNode) {
				bar.appendChild(ctx.ctxCloseBtnEl);
			}
			var modalOpen = !!(ctx.state && ctx.state.shortcutsModalOpen);
			ctx.ctxShortcutsBtnEl.className = 'obs-chip';
			ctx.ctxShortcutsBtnEl.setAttribute('aria-pressed', modalOpen ? 'true' : 'false');
			ctx.ctxShortcutsBtnEl.setAttribute('aria-expanded', modalOpen ? 'true' : 'false');
			syncContextBarVisibility();
		}

		function updateContextBar() {
			ensureContextBarShortcuts();
			if (ctx && ctx.ctxSearchIn && ctx.state) {
				var curSearch = ctx.state.search || '';
				if (document.activeElement !== ctx.ctxSearchIn && ctx.ctxSearchIn.value !== curSearch)
					ctx.ctxSearchIn.value = curSearch;
			}
			updateContextBarPills();
			syncContextBarVisibility();
		}

		function buildContextBar() {
			ensureContextBarShortcuts();
			updateContextBar();
			return ctx.ctxBarEl;
		}

		ensureContextBarShortcuts();

		if (ctx && ctx.store && typeof ctx.store.subscribe === 'function') {
			ctx.store.subscribe([
				'searchBarOpen', 'search', 'filterClientIp', 'filterDomain',
				'filterIface', 'filterSubnet', 'filterUplink', 'filterService',
				'connOnlyDoh', 'connOnlyDns53', 'dnsSelfFilter'
			], function() {
				updateContextBar();
			});
		}

		function clearPendingConfirm(key) {
			var cur = ctx.state.pendingConfirms[key];
			if (cur && cur.timer) clearTimeout(cur.timer);
			delete ctx.state.pendingConfirms[key];
		}

		function renderConfirmBtn(opts) {
			var o = opts || {};
			var key = o.key || ('cf_' + Math.random());
			var wrap = E('span', { 'class': 'obs-confirm-wrap sm-confirm-wrap' });

			var baseBtnCls = String(o.btnClass || o.cls || 'obs-btn danger');
			var isChipConfirm = baseBtnCls.indexOf('obs-chip') >= 0;
			var isXuiSmConfirm = baseBtnCls.indexOf('xui-btn') >= 0 && baseBtnCls.indexOf('sm') >= 0;
			var confirmCls = isChipConfirm ? 'obs-chip danger' : (isXuiSmConfirm ? 'xui-btn sm danger' : 'obs-btn danger');
			var cancelCls = isChipConfirm ? 'obs-chip' : (isXuiSmConfirm ? 'xui-btn sm ghost' : 'obs-btn ghost');

			function drawConfirmState() {
				wrap.innerHTML = '';
				var entry = ctx.state.pendingConfirms[key];
				if (entry && entry.expiresAt > Date.now()) {
					if (o.warnText)
						wrap.appendChild(E('span', { 'class': 'obs-pill warn' }, [icons.svg('alert', { class: 'obs-inline-icon' }), o.warnText]));
					wrap.appendChild(E('span', { 'class': 'sm-confirm-prompt' }, o.promptText || 'Точно?'));
					wrap.appendChild(E('button', {
						'type': 'button',
						'class': confirmCls,
						'click': function(ev) {
							if (ev && ev.stopPropagation) ev.stopPropagation();
							clearPendingConfirm(key);
							drawConfirmState();
							if (typeof o.onConfirm === 'function') o.onConfirm();
						}
					}, o.confirmLabel || 'Да'));
					wrap.appendChild(E('button', {
						'type': 'button',
						'class': cancelCls,
						'click': function(ev) {
							if (ev && ev.stopPropagation) ev.stopPropagation();
							clearPendingConfirm(key);
							drawConfirmState();
						}
					}, o.cancelLabel || 'Нет'));
				} else {
					if (entry) clearPendingConfirm(key);
					wrap.appendChild(E('button', {
						'type': 'button',
						'class': baseBtnCls,
						'title': o.title || '',
						'click': function(ev) {
							if (ev && ev.stopPropagation) ev.stopPropagation();
							clearPendingConfirm(key);
							var timer = setTimeout(function() {
								delete ctx.state.pendingConfirms[key];
								if (wrap.isConnected) drawConfirmState();
							}, 4000);
							ctx.state.pendingConfirms[key] = { timer: timer, expiresAt: Date.now() + 4000 };
							drawConfirmState();
						}
					}, o.label || 'Удалить'));
				}
			}
			drawConfirmState();
			return wrap;
		}

		function setClientFilter(ip) {
			ctx.state.filterClientIp = (ctx.state.filterClientIp === ip) ? null : ip;
			updateContextBar();
			ctx.renderTab();
		}

		function setDomainFilter(dom) {
			ctx.state.filterDomain = (ctx.state.filterDomain === dom) ? null : dom;
			updateContextBar();
			ctx.renderTab();
		}

		function prefillClientLimit(c, ruleType) {
			if (!c) return;
			var rt = ruleType || 'speed';
			var tgt = (c.mac && c.mac !== '') ? c.mac : (c.ip || '');
			var baseName = (c.hostname && c.hostname !== '') ? c.hostname : (c.ip || '');
			var prefix = rt === 'block_dns' ? 'Блок DNS: ' : (rt === 'block_internet' ? 'Нет WAN: ' : '');
			ctx.state.editingRuleId = '';
			ctx.state.limitsFormOpen = true;
			ctx.state.limitsScrollPending = true;
			ctx.state.prefillLimit = {
				rule_type: rt,
				target: tgt,
				name: prefix + baseName
			};
			if (typeof ctx.switchTab === 'function')
				ctx.switchTab('limits');
		}

		function prefillBlockDomain(domain, target) {
			if (!domain) return;
			ctx.state.editingRuleId = '';
			ctx.state.limitsFormOpen = true;
			ctx.state.limitsScrollPending = true;
			ctx.state.prefillLimit = {
				rule_type: 'block_domains',
				target: target || 'all',
				domains: domain,
				name: 'Блок: ' + domain
			};
			if (typeof ctx.switchTab === 'function')
				ctx.switchTab('limits');
		}

		function matchesClientGlobalFilter(c) {
			if (!c) return false;
			if (ctx.state.filterClientIp && c.ip !== ctx.state.filterClientIp)
				return false;
			if (ctx.state.filterIface) {
				var fi = String(ctx.state.filterIface).toLowerCase();
				var ifHay = [c.port, c.dev, c.master, c.wifi && c.wifi.ssid, c.wg_client_badge && c.wg_client_badge.dev].join(' ').toLowerCase();
				if (ifHay.indexOf(fi) < 0) return false;
			}
			if (ctx.state.filterSubnet && !utils.ipMatchesSubnet(c.ip, ctx.state.filterSubnet))
				return false;
			if (ctx.state.filterUplink) {
				var hasUp = Array.isArray(c.uplink_stats) && c.uplink_stats.some(function(u) { return u && u.dev === ctx.state.filterUplink; });
				if (!hasUp) return false;
			}
			var s = String(ctx.state.search || '').trim().toLowerCase();
			if (s !== '') {
				var hay = [
					c.hostname, c.ip, c.mac, c.port, c.dev, c.vendor,
					c.wifi && c.wifi.ssid, c.wg_client_badge && c.wg_client_badge.dev
				].join(' ').toLowerCase();
				if (hay.indexOf(s) < 0) return false;
			}
			return true;
		}

		function matchesFilters(item) {
			if (!item) return false;
			var s = String(ctx.state.search || '').trim().toLowerCase();
			if (ctx.state.filterClientIp) {
				if (item.client_ip !== ctx.state.filterClientIp && item.local_ip !== ctx.state.filterClientIp)
					return false;
			}
			if (ctx.state.filterIface) {
				var fi = String(ctx.state.filterIface).toLowerCase();
				var itemIf = [item.egress_dev, item.ingress_dev, item.dev, item.ifname, item.iface].join(' ').toLowerCase();
				if (itemIf.indexOf(fi) < 0)
					return false;
			}
			if (ctx.state.filterSubnet) {
				var cip = item.client_ip || item.local_ip || item.src || '';
				if (!utils.ipMatchesSubnet(cip, ctx.state.filterSubnet))
					return false;
			}
			if (ctx.state.filterUplink) {
				var fu = ctx.state.filterUplink;
				if (item.qtype === undefined) {
					if (item.egress_dev !== fu && item.underlay_for !== fu && item.proxy_name !== fu)
						return false;
				} else {
					if (item.proxy_outbound !== fu && String(item.upstream || '').indexOf(fu) < 0)
						return false;
				}
			}
			if (ctx.state.filterDomain) {
				var fd = ctx.state.filterDomain.toLowerCase();
				var dom = (item.domain || '').toLowerCase();
				var rip = (item.remote_ip || '').toLowerCase();
				var cnm = (item.dns_cname || item.cname || '').toLowerCase();
				var ans = Array.isArray(item.answers) ? item.answers.join(',').toLowerCase() : '';
				if (dom.indexOf(fd) < 0 && rip.indexOf(fd) < 0 && cnm.indexOf(fd) < 0 && ans.indexOf(fd) < 0)
					return false;
			}
			if (ctx.state.filterService) {
				var fs = ctx.state.filterService.toLowerCase();
				var svc = String(item.service || '').toLowerCase();
				var protoStr = String(item.proto || '').toLowerCase();
				var dportStr = String(item.dport != null ? item.dport : (item.remote_port != null ? item.remote_port : ''));
				var lportStr = String(item.local_port != null ? item.local_port : '');
				if (svc !== fs && protoStr !== fs && dportStr !== fs && lportStr !== fs && svc.indexOf(fs) < 0)
					return false;
			}
			if (ctx.state.connOnlyDoh && item.qtype === undefined) {
				if (!utils.isDoHOrDoTConn(item))
					return false;
			}
			if (ctx.state.connOnlyDns53 && item.qtype === undefined) {
				if (!utils.isExtDns53Conn(item))
					return false;
			}
			if (s !== '') {
				var hay = [
					item.client_name, item.client_ip, item.src, item.dst, item.remote_ip,
					item.fake_ip, item.real_ip, item.proxy_name, item.proxy_chain,
					item.clash_rule, item.clash_node, item.attr_source,
					item.domain, item.cname, item.dns_cname, item.service, item.proto, item.state,
					item.process, item.sport, item.dport, item.remote_port, item.local_port,
					item.qtype, item.upstream, item.egress_dev,
					Array.isArray(item.answers) ? item.answers.join(' ') : '',
					Array.isArray(item.cname_chain) ? item.cname_chain.join(' ') : ''
				].join(' ').toLowerCase();
				if (hay.indexOf(s) < 0)
					return false;
			}
			return true;
		}

		function buildFilterStrip() {
			return E('div', { 'style': 'display:none;' });
		}

		return {
			hasAnyActiveContextFilter: hasAnyActiveContextFilter,
			clearAllContextFilters: clearAllContextFilters,
			updateContextBarPills: updateContextBarPills,
			updateContextBar: updateContextBar,
			buildContextBar: buildContextBar,
			ensureContextBarShortcuts: ensureContextBarShortcuts,
			clearPendingConfirm: clearPendingConfirm,
			renderConfirmBtn: renderConfirmBtn,
			setClientFilter: setClientFilter,
			setDomainFilter: setDomainFilter,
			prefillClientLimit: prefillClientLimit,
			prefillBlockDomain: prefillBlockDomain,
			matchesClientGlobalFilter: matchesClientGlobalFilter,
			matchesFilters: matchesFilters,
			buildFilterStrip: buildFilterStrip
		};
	}
});
