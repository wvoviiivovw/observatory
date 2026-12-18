'use strict';
'require baseclass';
'require ui';
'require observatory.api as api';
'require observatory.utils as utils';
'require observatory.styles as styles';
'require observatory.icons as icons';
'require observatory.dash_widgets as dash_widgets';
'require observatory.ui_kit as ui_kit';

return baseclass.extend({
	create: function(ctx) {
		var activeCategory = 'all';
		var widgets = dash_widgets.create(ctx, {
			onResetPerf: updateSettingsPerfInPlace
		});

		function obsAlertBox(severity, title, body, actions) {
			var sevCls = severity === 'error' ? 'crit' : (severity === 'warn' ? 'warn' : 'info');
			var sevTag = severity === 'error' ? 'ERROR' : (severity === 'warn' ? 'WARN' : 'INFO');
			return E('div', { 'class': 'obs-panel', 'style': 'overflow:hidden;' }, [
				E('div', { 'class': 'obs-alert ' + sevCls }, [
					E('span', { 'class': 'sev' }, sevTag),
					E('div', { 'style': 'flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;' }, utils.notNull([
						title ? E('div', { 'style': 'font-weight:600;color:var(--obs-text);' }, title) : null,
						body ? E('div', { 'style': 'font-size:var(--obs-text-sm);color:var(--obs-text2);' }, body) : null,
						(actions && actions.length) ? E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;margin-top:4px;' }, actions) : null
					]))
				])
			]);
		}

		var settingRowUid = 0;

		function setSwitchState(btn, checked, onLabel, offLabel) {
			if (!btn) return;
			ui_kit.setSwitchState(btn, checked, onLabel, offLabel);
		}

		function makeSwitchBtn(opts) {
			opts = opts || {};
			return ui_kit.makeSwitch(opts);
		}

		function isGenericSwitchLabel(lbl, btn) {
			var s = String(lbl || '').trim();
			if (!s) return true;
			var onLbl = btn && btn._smOnLabel ? String(btn._smOnLabel).trim() : '';
			var offLbl = btn && btn._smOffLabel ? String(btn._smOffLabel).trim() : '';
			if (s === onLbl || s === offLbl) return true;
			return /^(Вкл|Выкл|Включено|Отключено|Включён|Выключен|Включена|Выключена|Показана|Скрыта|Показаны|Скрыты|Активны|На паузе)$/i.test(s);
		}

		function makeSettingRow(title, desc, controlEl, opts) {
			opts = opts || {};
			var stacked = !!opts.stacked;
			var titleText = (typeof title === 'string') ? title.trim() : '';
			var singleEl = (controlEl && !Array.isArray(controlEl) && controlEl.nodeType === 1) ? controlEl : null;
			var tagName = singleEl && singleEl.tagName ? String(singleEl.tagName).toUpperCase() : '';
			var isSingleFormField = (tagName === 'INPUT' || tagName === 'SELECT' || tagName === 'TEXTAREA');
			var isSingleSwitch = !!(singleEl && singleEl.getAttribute && singleEl.getAttribute('role') === 'switch');

			var titleId = 'obs-set-title-' + (++settingRowUid);
			var titleEl;

			if (isSingleFormField) {
				if (!singleEl.id) singleEl.id = 'obs-set-ctrl-' + settingRowUid;
				titleEl = E('label', {
					'class': 'obs-set-title',
					'id': titleId,
					'for': singleEl.id,
					'style': 'display:block;margin:0;cursor:pointer;'
				}, title);
				if (!singleEl.getAttribute('aria-labelledby')) {
					singleEl.setAttribute('aria-labelledby', titleId);
				}
			} else {
				titleEl = E('div', { 'class': 'obs-set-title', 'id': titleId }, title);
			}

			if (isSingleSwitch && titleText) {
				var curMetaLabel = (singleEl._obsSwitchMeta && singleEl._obsSwitchMeta.label) ? String(singleEl._obsSwitchMeta.label).trim() : '';
				var curAriaLabel = (singleEl.getAttribute('aria-label') || '').trim();
				if (!curMetaLabel || isGenericSwitchLabel(curMetaLabel, singleEl) || isGenericSwitchLabel(curAriaLabel, singleEl)) {
					ui_kit.setSwitchState(singleEl, !!singleEl._smChecked, { label: titleText });
				}
				if (!singleEl.getAttribute('aria-labelledby')) {
					singleEl.setAttribute('aria-labelledby', titleId);
				}
			}

			var descEl = null;
			if (desc) {
				var descId = 'obs-set-desc-' + settingRowUid;
				descEl = E('div', { 'class': 'obs-set-desc', 'id': descId }, desc);
				if (isSingleFormField || isSingleSwitch) {
					var existingDesc = (singleEl.getAttribute('aria-describedby') || '').trim();
					if (!existingDesc) singleEl.setAttribute('aria-describedby', descId);
				}
			}

			var infoEl = E('div', { 'class': 'obs-set-row-info' }, utils.notNull([
				titleEl,
				descEl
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

		function buildSettingsDiagBadges(r) {
			var info = r || {};
			var snap = ctx.state.snapshot || {};
			var diag = snap.diagnostics || {};
			var hist = ctx.state.historyData || {};
			var ds = (api.getDaemonState && api.getDaemonState()) || {};

			var ctActive = !!(info.ctnetlink_active || diag.ctnetlink_active);
			var ebpfActive = !!(info.ebpf_active || diag.ebpf_active);
			var histBackend = hist.storage || info.history_backend || diag.history_backend || (ds.active ? 'daemon_bin_ring' : 'ucode_json');
			var ubusBackend = info.ubus_backend || diag.ubus_backend || (ds.active ? 'libubus' : 'cli');
			var schemaVer = snap.schema_version || info.schema_version || diag.schema_version || (ds.active ? 2 : 1);

			return [
				E('span', { 'class': 'obs-pill ' + (info.has_ss ? 'ok' : 'warn') }, 'ss (iproute2): ' + (info.has_ss ? 'найден' : 'fallback /proc/net')),
				E('span', { 'class': 'obs-pill ' + (info.has_conntrack ? 'ok' : 'warn') }, 'conntrack CLI: ' + (info.has_conntrack ? 'найден' : 'не установлен')),
				E('span', { 'class': 'obs-pill ' + (info.has_nft ? 'ok' : 'crit') }, 'nftables: ' + (info.has_nft ? 'найден' : 'не найден')),
				E('span', { 'class': 'obs-pill ' + (info.has_tc ? 'ok' : 'info') }, 'tc (iproute2): ' + (info.has_tc ? 'найден' : 'опционально')),
				E('span', { 'class': 'obs-pill ' + (info.has_bridge_fdb ? 'ok' : 'dim') }, 'ip-bridge (FDB): ' + (info.has_bridge_fdb ? 'найден' : 'не найден')),
				E('span', { 'class': 'obs-pill ' + (info.has_iwinfo ? 'ok' : 'dim') }, 'iwinfo (Wi-Fi): ' + (info.has_iwinfo ? 'найден' : 'не найден')),
				E('span', { 'class': 'obs-pill ' + (info.has_wg ? 'ok' : 'dim') }, 'wg (WireGuard): ' + (info.has_wg ? 'найден' : 'не найден')),
				E('span', { 'class': 'obs-pill ' + (info.has_awg ? 'ok' : 'dim') }, 'awg (AmneziaWG): ' + (info.has_awg ? 'найден' : 'не найден')),
				E('span', { 'class': 'obs-pill ' + (ctActive ? 'ok' : 'info') }, 'ctnetlink: ' + (ctActive ? 'active' : 'polling')),
				E('span', { 'class': 'obs-pill ' + (ebpfActive ? 'ok' : 'dim') }, 'eBPF: ' + (ebpfActive ? 'loaded' : 'standby/conntrack')),
				E('span', { 'class': 'obs-pill ' + (histBackend === 'daemon_bin_ring' ? 'ok' : 'info') }, 'История: ' + histBackend),
				E('span', { 'class': 'obs-pill ' + ((schemaVer >= 2 || ubusBackend === 'libubus') ? 'ok' : 'info') }, 'Schema v' + schemaVer + ' · ubus: ' + ubusBackend)
			];
		}

		function buildSettingsClashStatusEl(r) {
			var info = r || {};
			var snapDiag = (ctx.state.snapshot && ctx.state.snapshot.diagnostics) || {};
			var cs = info.clash_status || snapDiag.clash_status || (ctx.state.proxyData && ctx.state.proxyData.status) || null;
			if (!cs || (!cs.detected && !cs.reachable && !cs.api_url)) {
				return E('div', { 'class': 'obs-set-clash-bar' }, [
					E('strong', { 'style': 'font-size:var(--obs-text-sm);color:var(--obs-text);' }, 'Clash / Mihomo API:'),
					E('span', { 'class': 'obs-pill dim' }, 'Не обнаружен на маршрутизаторе')
				]);
			}
			var stBadge;
			if (cs.reachable && cs.auth_ok !== false) {
				stBadge = E('span', { 'class': 'obs-pill ok' }, 'Доступен · Auth OK');
			} else if (cs.reachable && cs.auth_ok === false) {
				stBadge = E('span', { 'class': 'obs-pill crit' }, 'Ошибка авторизации (401/403)');
			} else {
				stBadge = E('span', { 'class': 'obs-pill warn' }, 'API недоступен');
			}
			var engineLbl = [cs.engine, cs.pkg].filter(Boolean).join(' / ') || 'Clash';
			var uiUrl = (cs.reachable || cs.api_url) ? utils.resolveZashboardUrl(cs) : '';
			return E('div', { 'class': 'obs-set-clash-bar' }, utils.notNull([
				E('strong', { 'style': 'font-size:var(--obs-text-sm);color:var(--obs-text);' }, 'Clash / Mihomo API:'),
				E('span', { 'class': 'obs-pill violet' }, engineLbl),
				stBadge,
				cs.api_url ? E('span', { 'class': 'obs-pill info' }, cs.api_url) : null,
				uiUrl ? E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'click': function() {
						window.open(uiUrl, '_blank', 'noopener,noreferrer');
					}
				}, 'Открыть Zashboard (/ui/)') : null,
				(cs.reachable || cs.detected) ? E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'click': function() {
						ctx.switchTab('proxy');
					}
				}, 'Вкладка Proxy') : null,
				cs.error ? E('span', { 'class': 'obs-mono', 'style': 'font-size:var(--obs-text-xs);color:var(--obs-text3);' }, String(cs.error)) : null
			]));
		}

		function resolveThemeProbeInfo() {
			var probe = (styles.getProbeInfo && typeof styles.getProbeInfo === 'function') ? styles.getProbeInfo() : null;
			var meta = (styles.getThemeMeta && typeof styles.getThemeMeta === 'function') ? styles.getThemeMeta('openwrt') : null;
			var cs = null;
			if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
				var target = ctx.root || (document.querySelector ? document.querySelector('.sm-wrap') : null) || document.documentElement;
				if (target) {
					try { cs = window.getComputedStyle(target); } catch (e) {}
				}
			}
			function readVar(names) {
				if (!cs) return '';
				for (var i = 0; i < names.length; i++) {
					var v = cs.getPropertyValue(names[i]);
					if (v && v.trim()) return v.trim();
				}
				return '';
			}
			var modeRaw = (probe && probe.mode) || (meta && meta.mode) ||
				(ctx.root && ctx.root.getAttribute && ctx.root.getAttribute('data-obs-mode')) ||
				(document.documentElement && document.documentElement.getAttribute && document.documentElement.getAttribute('data-obs-mode')) ||
				'dark';
			var isLight = (modeRaw === 'light') || !!(probe && probe.isLight);
			var swObj = (probe && probe.swatches && !Array.isArray(probe.swatches)) ? probe.swatches : null;
			var swArr = (probe && Array.isArray(probe.swatches)) ? probe.swatches
				: ((meta && Array.isArray(meta.swatches)) ? meta.swatches : []);
			var bg0 = (probe && (probe.bg0 || probe.pageBg || probe.bg)) || (swObj && (swObj.bg0 || swObj.bg || swObj.pageBg)) || readVar(['--obs-bg0', '--obs-bg']) || swArr[0] || (isLight ? '#f1f3f6' : '#16191e');
			var bg1 = (probe && (probe.bg1 || probe.cardBg || probe.card || probe.surface)) || (swObj && (swObj.bg1 || swObj.card || swObj.surface)) || readVar(['--obs-bg1', '--obs-surface']) || swArr[1] || (isLight ? '#ffffff' : '#1d2128');
			var accent = (probe && (probe.accent || probe.cyan || probe.primary)) || (swObj && (swObj.accent || swObj.cyan || swObj.primary)) || readVar(['--obs-accent', '--obs-cyan']) || swArr[2] || (isLight ? '#0069d6' : '#4da3ff');
			var border = (probe && (probe.border || probe.line)) || (swObj && (swObj.border || swObj.line)) || readVar(['--obs-line', '--obs-border']) || swArr[3] || (isLight ? '#dfe4ec' : '#2d333f');
			var radiusRaw = (probe && (probe.radius != null ? probe.radius : (probe.radiusPx != null ? probe.radiusPx : probe.cornerRadius))) || readVar(['--obs-r']) || '12px';
			var radiusStr = (typeof radiusRaw === 'number' || /^\d+(\.\d+)?$/.test(String(radiusRaw).trim()))
				? (String(radiusRaw).trim() + 'px')
				: String(radiusRaw).trim();
			var probedAccent = (probe && probe.probedAccent) || accent;
			var isCustomAccent = !!(probe && probe.isCustomAccent);
			return {
				isLight: isLight,
				modeLabel: isLight ? 'Светлая тема' : 'Тёмная тема',
				radiusStr: radiusStr || '12px',
				accent: accent,
				probedAccent: probedAccent,
				isCustomAccent: isCustomAccent,
				swatches: [
					{ label: 'Фон', color: bg0 },
					{ label: 'Карточка', color: bg1 },
					{ label: isCustomAccent ? 'Акцент (свой)' : 'Акцент', color: accent },
					{ label: 'Граница', color: border }
				]
			};
		}

		function buildThemeStatusChildren() {
			var info = resolveThemeProbeInfo();
			return [
				E('div', { 'class': 'obs-theme-status-head', 'style': 'display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;' }, [
					E('div', { 'style': 'display:flex;align-items:center;flex-wrap:wrap;gap:6px;' }, utils.notNull([
						E('span', { 'class': 'obs-pill ' + (info.isLight ? 'info' : 'dim') }, info.modeLabel),
						E('span', { 'class': 'obs-pill dim obs-mono' }, 'Скругление: ' + info.radiusStr),
						info.isCustomAccent ? E('span', { 'class': 'obs-pill info obs-mono' }, 'Акцент: ' + info.accent) : null
					])),
					E('button', {
						'type': 'button',
						'id': 'sm-set-reprobe-btn',
						'class': 'obs-btn ghost',
						'click': function() {
							if (typeof ctx.reprobeTheme === 'function') ctx.reprobeTheme();
							else if (styles.reprobeTheme) styles.reprobeTheme(ctx.root);
							else if (styles.applyTheme) styles.applyTheme('openwrt', ctx.root);
							updateThemeStatusInPlace();
						}
					}, 'Пересчитать палитру')
				]),
				E('div', { 'class': 'obs-theme-swatches', 'style': 'display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;' }, info.swatches.map(function(sw) {
					return E('span', {
						'class': 'obs-theme-swatch',
						'title': sw.label + ': ' + sw.color,
						'style': 'display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:999px;border:1px solid var(--obs-line);background:var(--obs-bg2);font-size:var(--obs-text-xs);color:var(--obs-text2);'
					}, [
						E('span', {
							'class': 'obs-theme-swatch-dot',
							'aria-hidden': 'true',
							'style': 'display:inline-block;width:11px;height:11px;border-radius:3px;border:1px solid var(--obs-line2);background:' + sw.color + ';flex:none;'
						}),
						E('span', {}, sw.label)
					]);
				}))
			];
		}

		function updateThemeStatusInPlace() {
			var statusEl = document.getElementById('sm-set-theme-status');
			if (!statusEl) return;
			statusEl.innerHTML = '';
			buildThemeStatusChildren().forEach(function(ch) {
				statusEl.appendChild(ch);
			});
		}

		function syncBrowserPrefControls() {
			updateThemeStatusInPlace();
			var densityListEl = document.getElementById('sm-set-density-seg');
			if (densityListEl) {
				var curDensity = styles.normalizeDensityId ? styles.normalizeDensityId(ctx.state.uiDensity) : (ctx.state.uiDensity || 'normal');
				var dBtns = densityListEl.querySelectorAll('[data-density-id]');
				for (var di = 0; di < dBtns.length; di++) {
					var did = dBtns[di].getAttribute('data-density-id');
					dBtns[di].setAttribute('aria-pressed', did === curDensity ? 'true' : 'false');
				}
			}
			var fontListEl = document.getElementById('sm-set-font-seg');
			if (fontListEl) {
				var curFont = styles.normalizeFontId ? styles.normalizeFontId(ctx.state.uiFont) : (ctx.state.uiFont || 'inherit');
				var fBtns = fontListEl.querySelectorAll('[data-font-id]');
				for (var fi = 0; fi < fBtns.length; fi++) {
					var fid = fBtns[fi].getAttribute('data-font-id');
					fBtns[fi].setAttribute('aria-pressed', fid === curFont ? 'true' : 'false');
				}
			}
			var fontSizeListEl = document.getElementById('sm-set-fontsize-seg');
			if (fontSizeListEl) {
				var curSize = styles.normalizeFontSizeId ? styles.normalizeFontSizeId(ctx.state.uiFontSize) : (ctx.state.uiFontSize || 'md');
				var sBtns = fontSizeListEl.querySelectorAll('[data-fontsize-id]');
				for (var si = 0; si < sBtns.length; si++) {
					var sid = sBtns[si].getAttribute('data-fontsize-id');
					sBtns[si].setAttribute('aria-pressed', sid === curSize ? 'true' : 'false');
				}
			}
			var accentCtrlEl = document.getElementById('sm-set-accent-ctrl');
			if (accentCtrlEl) {
				var curAccent = styles.normalizeAccent ? styles.normalizeAccent(ctx.state.uiAccent) : (ctx.state.uiAccent || 'auto');
				var probeInf = resolveThemeProbeInfo();
				var aBtns = accentCtrlEl.querySelectorAll('[data-accent-id]');
				for (var ai = 0; ai < aBtns.length; ai++) {
					var aid = aBtns[ai].getAttribute('data-accent-id');
					aBtns[ai].setAttribute('aria-pressed', aid === curAccent ? 'true' : 'false');
				}
				var autoDot = accentCtrlEl.querySelector('.obs-accent-auto-dot');
				if (autoDot && probeInf.probedAccent) autoDot.style.background = probeInf.probedAccent;
				var picker = document.getElementById('sm-set-accent-picker');
				var hexVal = (curAccent !== 'auto') ? curAccent : (probeInf.accent || '#2563eb');
				if (picker && /^#[0-9a-f]{6}$/i.test(hexVal) && document.activeElement !== picker) {
					picker.value = hexVal;
				}
				var hexLbl = document.getElementById('sm-set-accent-hex');
				if (hexLbl) {
					hexLbl.textContent = (curAccent === 'auto') ? ('авто · ' + (probeInf.probedAccent || hexVal)) : curAccent;
				}
				var resetBtn = document.getElementById('sm-set-accent-reset');
				if (resetBtn) resetBtn.style.display = (curAccent === 'auto') ? 'none' : '';
			}
			setSwitchState(document.getElementById('sm-set-smooth'), !!ctx.state.chartSmoothAnim);
			setSwitchState(document.getElementById('sm-set-anim'), ctx.state.obsAnim !== false);
			setSwitchState(document.getElementById('sm-set-ticker'), !!ctx.state.showTicker);
			setSwitchState(document.getElementById('sm-set-alerts'), ctx.state.showAlerts !== false);
			setSwitchState(document.getElementById('sm-set-notify-auto'), ctx.state.notifyAutoDismiss !== false);
			setSwitchState(document.getElementById('sm-set-live'), !ctx.state.paused);
			setSwitchState(document.getElementById('sm-set-dns-router-upstream'), !!ctx.state.dnsShowRouterUpstream);

			var pollSel = document.getElementById('sm-set-poll');
			var nextPollVal = String(Number(ctx.state.pollMs) || 2000);
			if (pollSel && document.activeElement !== pollSel &&
				!(ctx.isFormControlFocused && ctx.isFormControlFocused(pollSel)) &&
				pollSel.value !== nextPollVal) {
				pollSel.value = nextPollVal;
			}
			var sankeySel = document.getElementById('sm-set-sankey');
			var nextSankeyVal = (ctx.state.sankeyScale === 'linear') ? 'linear' : 'sqrt';
			if (sankeySel && document.activeElement !== sankeySel &&
				!(ctx.isFormControlFocused && ctx.isFormControlFocused(sankeySel)) &&
				sankeySel.value !== nextSankeyVal) {
				sankeySel.value = nextSankeyVal;
			}
		}

		function syncTransportBadgeEl(el) {
			if (!el) return;
			var ds = (api && typeof api.getDaemonState === 'function') ? api.getDaemonState() : null;
			if (!ds) {
				el.className = 'sm-badge muted sm-mono';
				el.textContent = 'RPCD / init';
				el.title = 'Состояние транспорта телеметрии';
				return;
			}
			var trMode = ds.wsOpen ? 'ws' : (ds.mode || 'init');
			var trErr = ds.wsLastError || ds.lastError || '';
			if (trMode === 'init') {
				el.className = 'sm-badge muted sm-mono';
				el.textContent = 'Инициализация...';
				el.title = 'Определение активного транспорта';
			} else if (trMode === 'ws') {
				el.className = 'sm-badge ok sm-mono';
				el.textContent = 'WS';
				el.title = trErr || ('WebSocket (C++ демон :' + ds.port + ')');
			} else if (trMode === 'http') {
				el.className = 'sm-badge ok sm-mono';
				el.textContent = 'HTTP';
				el.title = trErr || ('HTTP (C++ демон :' + ds.port + ')');
			} else if (trMode === 'cgi') {
				el.className = 'sm-badge info sm-mono';
				el.textContent = 'CGI';
				el.title = trErr || 'Same-Origin CGI мост';
			} else {
				el.className = 'sm-badge warn sm-mono';
				el.textContent = 'RPCD';
				el.title = trErr || 'Fallback на ubus rpcd';
			}
		}

		function syncProxyBadgeEl(el) {
			if (!el) return;
			var snap = ctx.state.snapshot;
			var r = (snap && snap.router) || ctx.state.routerStatus || null;
			var csTop = r ? (r.clash_status || (snap && snap.diagnostics && snap.diagnostics.clash_status) || (ctx.state.proxyData && ctx.state.proxyData.status) || null) : null;
			if (csTop && (csTop.detected || csTop.reachable)) {
				el.className = (csTop.reachable && csTop.auth_ok !== false)
					? 'sm-badge ok sm-mono sm-clickable'
					: (csTop.reachable && csTop.auth_ok === false ? 'sm-badge err sm-mono sm-clickable' : 'sm-badge warn sm-mono sm-clickable');
				el.textContent = 'Proxy: ' + (csTop.engine || csTop.pkg || 'Clash') + (csTop.reachable ? (csTop.auth_ok === false ? ' (401)' : (csTop.mode ? ' · ' + csTop.mode : ' · OK')) : ' (offline)');
			} else {
				el.className = 'sm-badge muted sm-mono sm-clickable';
				el.textContent = 'Proxy: не обнаружен';
			}
			el.title = 'Открыть вкладку Proxy / Туннелирование';
		}

		function syncPerfBtnEl(btn) {
			if (!btn) return;
			var ps = ctx.state.perfStats || {};
			var fastRpc = utils.calcLatencyStats(ps.fastRpc);
			var snapRpc = utils.calcLatencyStats(ps.snapRpc);
			var ds = (api && typeof api.getDaemonState === 'function') ? api.getDaemonState() : null;
			var wsDetail = (!ds || ds.wsOpen || ds.mode === 'ws') ? '' : widgets.formatWsErrDetail(ds);
			var modeTag = ds ? (ds.wsOpen ? 'WS' : ((ds.mode || 'rpcd').toUpperCase() + (wsDetail ? ' · WS!' : ''))) : '';
			btn.setAttribute('aria-pressed', ctx.state.dashPerfOpen ? 'true' : 'false');
			var tipParts = ['Показать профиль длительности getFastStats, getSnapshot, этапов backend и DOM/графиков (p50 / P95 / max)'];
			if (ds && ds.lastError) tipParts.push(String(ds.lastError));
			if (wsDetail && (!ds || wsDetail !== ds.lastError)) tipParts.push('WS: ' + wsDetail);
			btn.title = tipParts.join(' · ');
			var perfLabel = (fastRpc.count || snapRpc.count)
				? ('Профиль' + (modeTag ? (' [' + modeTag + ']') : '') + ': Fast ' + widgets.fmtPerfMs(fastRpc.p50) + ' · Snap ' + widgets.fmtPerfMs(snapRpc.p50))
				: ('Профиль' + (modeTag ? (' [' + modeTag + ']') : ''));
			if (btn._smPerfLabel !== perfLabel) {
				btn._smPerfLabel = perfLabel;
				btn.innerHTML = '';
				btn.appendChild(E('span', { 'class': 'obs-inline-icon' }, [icons.svg('zap'), perfLabel]));
			}
		}

		function updateSettingsPerfInPlace() {
			syncPerfBtnEl(document.getElementById('sm-set-perf-btn'));
			var wrap = document.getElementById('sm-set-perf-panel');
			if (wrap) {
				wrap.style.display = ctx.state.dashPerfOpen ? '' : 'none';
				if (ctx.state.dashPerfOpen) {
					wrap.innerHTML = '';
					wrap.appendChild(widgets.buildDashPerfPanel(updateSettingsPerfInPlace));
				}
			}
		}

		function updateSettingsLiveInPlace() {
			syncTransportBadgeEl(document.getElementById('sm-set-transport-badge'));
			syncProxyBadgeEl(document.getElementById('sm-set-proxy-badge'));
			updateSettingsPerfInPlace();
		}

		function isControlSafeToSync(el) {
			if (!el || document.activeElement === el || el._smDirty) return false;
			if (ctx.isFormControlFocused && ctx.isFormControlFocused(el)) return false;
			return true;
		}

		function updateSettingsInPlace() {
			var r = (ctx.state.snapshot && ctx.state.snapshot.router) || ctx.state.routerStatus || {};
			var cfg = (ctx.state.snapshot && ctx.state.snapshot.config) || ctx.state.config || {};
			var diagEl = document.getElementById('sm-settings-diag');
			if (diagEl) {
				diagEl.innerHTML = '';
				buildSettingsDiagBadges(r).forEach(function(badge) {
					diagEl.appendChild(badge);
				});
			}
			if (r.dns_log_enabled !== undefined) {
				var dnsEl = document.getElementById('sm-settings-dns-chk');
				if (isControlSafeToSync(dnsEl))
					setSwitchState(dnsEl, !!r.dns_log_enabled);
			}
			if (r.acct_enabled !== undefined) {
				var acctEl = document.getElementById('sm-settings-acct-chk');
				if (isControlSafeToSync(acctEl))
					setSwitchState(acctEl, !!r.acct_enabled);
			}
			var histPathEl = document.getElementById('sm-settings-history-path');
			if (isControlSafeToSync(histPathEl) && r.history_path !== undefined) {
				var nextHistPath = r.history_path || '/tmp/observatory_history.json';
				if (histPathEl.value !== nextHistPath) histPathEl.value = nextHistPath;
			}
			function syncAlertSwitch(id, key) {
				var el = document.getElementById(id);
				if (isControlSafeToSync(el) && cfg[key] !== undefined)
					setSwitchState(el, !!cfg[key]);
			}
			function syncAlertVal(id, key) {
				var el = document.getElementById(id);
				if (isControlSafeToSync(el) && cfg[key] !== undefined) {
					var nextVal = cfg[key] != null ? String(cfg[key]) : '';
					if (el.value !== nextVal) el.value = nextVal;
				}
			}
			syncAlertSwitch('sm-settings-alerts-enabled', 'alerts_enabled');
			syncAlertSwitch('sm-settings-alert-syslog', 'alert_syslog');
			syncAlertSwitch('sm-settings-alert-wan-down', 'alert_wan_down');
			syncAlertSwitch('sm-settings-alert-new-client', 'alert_new_client');
			syncAlertVal('sm-settings-alert-webhook', 'alert_webhook_url');
			syncAlertVal('sm-settings-alert-rtt', 'alert_rtt_ms');
			syncAlertVal('sm-settings-alert-doh', 'alert_doh_threshold');
			syncAlertVal('sm-settings-alert-ct', 'alert_ct_pct');
			syncBrowserPrefControls();
			updateSettingsLiveInPlace();
		}

		function buildSettingsTab() {
			var r = (ctx.state.snapshot && ctx.state.snapshot.router) || ctx.state.routerStatus || {};
			var curCfg = (ctx.state.snapshot && ctx.state.snapshot.config) || ctx.state.config || {};

			// ==================== UCI Form Controls (with dirty protection) ====================
			var acctSw = makeSwitchBtn({
				id: 'sm-settings-acct-chk',
				checked: !!r.acct_enabled,
				onLabel: 'Включён',
				offLabel: 'Выключен',
				markDirty: true
			});

			var dnsSw = makeSwitchBtn({
				id: 'sm-settings-dns-chk',
				checked: !!r.dns_log_enabled,
				onLabel: 'Включено',
				offLabel: 'Выключено',
				markDirty: true
			});

			var historyPathIn = E('input', {
				'type': 'text',
				'id': 'sm-settings-history-path',
				'class': 'obs-inp obs-mono',
				'style': 'width:100%;',
				'placeholder': '/tmp/observatory_history.json',
				'value': r.history_path || '/tmp/observatory_history.json'
			});
			historyPathIn.addEventListener('input', function() { historyPathIn._smDirty = true; });

			var alertsEnabledSw = makeSwitchBtn({
				id: 'sm-settings-alerts-enabled',
				checked: (curCfg.alerts_enabled !== undefined) ? !!curCfg.alerts_enabled : true,
				onLabel: 'Включён',
				offLabel: 'Выключен',
				markDirty: true
			});

			var alertSyslogSw = makeSwitchBtn({
				id: 'sm-settings-alert-syslog',
				checked: (curCfg.alert_syslog !== undefined) ? !!curCfg.alert_syslog : true,
				onLabel: 'Включена',
				offLabel: 'Выключена',
				markDirty: true
			});

			var alertWanDownSw = makeSwitchBtn({
				id: 'sm-settings-alert-wan-down',
				checked: (curCfg.alert_wan_down !== undefined) ? !!curCfg.alert_wan_down : true,
				onLabel: 'Вкл',
				offLabel: 'Выкл',
				markDirty: true
			});

			var alertNewClientSw = makeSwitchBtn({
				id: 'sm-settings-alert-new-client',
				checked: (curCfg.alert_new_client !== undefined) ? !!curCfg.alert_new_client : true,
				onLabel: 'Вкл',
				offLabel: 'Выкл',
				markDirty: true
			});

			var alertWebhookIn = E('input', {
				'type': 'text',
				'id': 'sm-settings-alert-webhook',
				'class': 'obs-inp obs-mono',
				'style': 'width:100%;',
				'placeholder': 'https://hooks.example.com/observatory (POST JSON, опционально)',
				'value': (curCfg.alert_webhook_url !== undefined && curCfg.alert_webhook_url != null) ? String(curCfg.alert_webhook_url) : ''
			});
			alertWebhookIn.addEventListener('input', function() { alertWebhookIn._smDirty = true; });

			var alertRttIn = E('input', {
				'type': 'number',
				'id': 'sm-settings-alert-rtt',
				'class': 'obs-inp obs-mono',
				'min': '10',
				'max': '10000',
				'value': String(curCfg.alert_rtt_ms != null ? curCfg.alert_rtt_ms : 150)
			});
			alertRttIn.addEventListener('input', function() { alertRttIn._smDirty = true; });

			var alertDohIn = E('input', {
				'type': 'number',
				'id': 'sm-settings-alert-doh',
				'class': 'obs-inp obs-mono',
				'min': '1',
				'max': '1000',
				'value': String(curCfg.alert_doh_threshold != null ? curCfg.alert_doh_threshold : 5)
			});
			alertDohIn.addEventListener('input', function() { alertDohIn._smDirty = true; });

			var alertCtIn = E('input', {
				'type': 'number',
				'id': 'sm-settings-alert-ct',
				'class': 'obs-inp obs-mono',
				'min': '10',
				'max': '100',
				'value': String(curCfg.alert_ct_pct != null ? curCfg.alert_ct_pct : 80)
			});
			alertCtIn.addEventListener('input', function() { alertCtIn._smDirty = true; });

			function saveSettingsConfig(disableFlowOffloading) {
				var newPoll = Number(ctx.state.pollMs) || 2000;
				var histPath = historyPathIn.value.trim() || '/tmp/observatory_history.json';
				var webhookUrlVal = alertWebhookIn.value.trim();
				if (webhookUrlVal !== '' && !/^https?:\/\/[^\s]+$/i.test(webhookUrlVal)) {
					ui.addNotification(null, E('p', 'Webhook URL должен начинаться с http:// или https://'), 'warning');
					return;
				}
				var extraOpts = {
					alerts_enabled: !!alertsEnabledSw._smChecked,
					alert_syslog: !!alertSyslogSw._smChecked,
					alert_webhook_url: webhookUrlVal,
					alert_wan_down: !!alertWanDownSw._smChecked,
					alert_new_client: !!alertNewClientSw._smChecked,
					alert_rtt_ms: Math.max(10, Math.min(10000, parseInt(alertRttIn.value, 10) || 150)),
					alert_doh_threshold: Math.max(1, Math.min(1000, parseInt(alertDohIn.value, 10) || 5)),
					alert_ct_pct: Math.max(10, Math.min(100, parseInt(alertCtIn.value, 10) || 80))
				};
				api.callSetConfig(
					!!dnsSw._smChecked,
					!!acctSw._smChecked,
					newPoll,
					histPath,
					!!disableFlowOffloading,
					undefined,
					undefined,
					extraOpts
				).then(function(res) {
					if (res && res.ok === false) {
						ui.addNotification(null, E('p', res.message || 'Ошибка сохранения настроек'), 'danger');
						return;
					}
					if (Number(ctx.state.pollMs) !== Number(newPoll) && ctx.resetChartAnimClock)
						ctx.resetChartAnimClock(1);
					ctx.state.pollMs = newPoll;
					acctSw._smDirty = false;
					dnsSw._smDirty = false;
					historyPathIn._smDirty = false;
					alertsEnabledSw._smDirty = false;
					alertSyslogSw._smDirty = false;
					alertWebhookIn._smDirty = false;
					alertWanDownSw._smDirty = false;
					alertNewClientSw._smDirty = false;
					alertRttIn._smDirty = false;
					alertDohIn._smDirty = false;
					alertCtIn._smDirty = false;
					ctx.state.config = Object.assign(ctx.state.config || {}, extraOpts);
					if (ctx.state.snapshot) {
						ctx.state.snapshot.config = Object.assign(ctx.state.snapshot.config || {}, extraOpts);
					}
					if (res && res.status) {
						ctx.state.routerStatus = res.status;
						if (ctx.state.snapshot) ctx.state.snapshot.router = res.status;
					}
					ui.addNotification(null, E('p', (res && res.message) || 'Настройки сохранены'), 'info');
					ctx.nextFastDueMs = 0;
					ctx.fastStartedAtMs = 0;
					if (ctx.fastTimer) { clearTimeout(ctx.fastTimer); ctx.fastTimer = null; }
					if (ctx.pollTimer) { clearTimeout(ctx.pollTimer); ctx.pollTimer = null; }
					if (ctx.syncChartAnimLoop) ctx.syncChartAnimLoop();
					if (ctx.fetchHistory) ctx.fetchHistory(true);
					if (ctx.pollOnce) ctx.pollOnce(true);
					if (ctx.fastSupported && !ctx.state.paused && ctx.state.snapshot && ctx.fastPollOnce)
						ctx.fastPollOnce();
				}).catch(function(err) {
					ui.addNotification(null, E('p', 'Ошибка сохранения настроек: ' + (err && err.message ? err.message : String(err))), 'danger');
				});
			}

			// ==================== Section 1: Оформление и интерфейс ====================
			var themeStatusEl = E('div', {
				'class': 'obs-theme-status',
				'id': 'sm-set-theme-status'
			}, buildThemeStatusChildren());

			var smoothSw = makeSwitchBtn({
				id: 'sm-set-smooth',
				checked: !!ctx.state.chartSmoothAnim,
				onLabel: 'Вкл (60 FPS)',
				offLabel: 'Выкл',
				onChange: function(next) {
					ctx.state.chartSmoothAnim = next;
					if (next && ctx.resetChartAnimClock) ctx.resetChartAnimClock(1);
					if (ctx.persistChartSmoothAnim) ctx.persistChartSmoothAnim();
					if (ctx.syncChartAnimLoop) ctx.syncChartAnimLoop();
					syncBrowserPrefControls();
				}
			});

			var animSw = makeSwitchBtn({
				id: 'sm-set-anim',
				checked: ctx.state.obsAnim !== false,
				onLabel: 'Включены',
				offLabel: 'Отключены',
				onChange: function(next) {
					if (ctx.setObsAnim) ctx.setObsAnim(next);
					else {
						ctx.state.obsAnim = next;
						if (styles.applyAnim) styles.applyAnim(next);
					}
					syncBrowserPrefControls();
				}
			});

			var tickerSw = makeSwitchBtn({
				id: 'sm-set-ticker',
				checked: !!ctx.state.showTicker,
				onLabel: 'Показана',
				offLabel: 'Скрыта',
				onChange: function(next) {
					if (ctx.setShowTicker) ctx.setShowTicker(next);
					else ctx.state.showTicker = next;
					syncBrowserPrefControls();
				}
			});

			var alertsUiSw = makeSwitchBtn({
				id: 'sm-set-alerts',
				checked: ctx.state.showAlerts !== false,
				onLabel: 'Показаны',
				offLabel: 'Скрыты',
				onChange: function(next) {
					if (ctx.setShowAlerts) ctx.setShowAlerts(next);
					else ctx.state.showAlerts = next;
					syncBrowserPrefControls();
				}
			});

			var notifyAutoSw = makeSwitchBtn({
				id: 'sm-set-notify-auto',
				checked: ctx.state.notifyAutoDismiss !== false,
				onLabel: 'Вкл',
				offLabel: 'Выкл',
				onChange: function(next) {
					if (ctx.setNotifyAutoDismiss) ctx.setNotifyAutoDismiss(next);
					else {
						ctx.state.notifyAutoDismiss = next;
						if (styles.setNotifyAutoDismiss) styles.setNotifyAutoDismiss(next);
					}
					syncBrowserPrefControls();
				}
			});

			var sankeyScaleSel = E('select', {
				'id': 'sm-set-sankey',
				'class': 'obs-inp obs-set-select',
				'change': function() {
					ctx.state.sankeyScale = sankeyScaleSel.value === 'linear' ? 'linear' : 'sqrt';
					if (ctx.persistSankeyScale) ctx.persistSankeyScale();
				}
			}, [
				{ v: 'sqrt', lbl: '√ Корень (баланс потоков)' },
				{ v: 'linear', lbl: 'Линейный (точная скорость)' }
			].map(function(o) {
				var opt = E('option', { 'value': o.v }, o.lbl);
				if ((ctx.state.sankeyScale || 'sqrt') === o.v) opt.selected = true;
				return opt;
			}));

			var curDensityId = styles.normalizeDensityId ? styles.normalizeDensityId(ctx.state.uiDensity) : (ctx.state.uiDensity || 'normal');
			var densityList = (styles.DENSITIES && styles.DENSITIES.length)
				? styles.DENSITIES
				: [
					{ id: 'normal', name: 'Обычная' },
					{ id: 'compact', name: 'Компактная' },
					{ id: 'dense', name: 'Плотная (NOC)' }
				];
			var densitySegEl = E('div', { 'id': 'sm-set-density-seg', 'class': 'obs-density-seg', 'role': 'group', 'aria-label': 'Плотность интерфейса' }, densityList.map(function(d) {
				return E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'data-density-id': d.id,
					'aria-pressed': d.id === curDensityId ? 'true' : 'false',
					'title': d.desc || '',
					'click': function() {
						if (ctx.setUiDensity) ctx.setUiDensity(d.id);
						else {
							ctx.state.uiDensity = d.id;
							if (styles.applyDensity) styles.applyDensity(d.id, ctx.root);
						}
						syncBrowserPrefControls();
					}
				}, d.name || d.id);
			}));

			var curFontId = styles.normalizeFontId ? styles.normalizeFontId(ctx.state.uiFont) : (ctx.state.uiFont || 'inherit');
			var fontList = (styles.FONTS && styles.FONTS.length)
				? styles.FONTS
				: [
					{ id: 'inherit', name: 'Шрифт темы OpenWrt (авто)' },
					{ id: 'mono', name: 'Моноширинный (NOC)' }
				];
			var fontSegEl = E('div', { 'id': 'sm-set-font-seg', 'class': 'obs-density-seg', 'role': 'group', 'aria-label': 'Шрифт интерфейса' }, fontList.map(function(f) {
				return E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'data-font-id': f.id,
					'aria-pressed': f.id === curFontId ? 'true' : 'false',
					'title': f.desc || '',
					'click': function() {
						if (ctx.setUiFont) ctx.setUiFont(f.id);
						else {
							ctx.state.uiFont = f.id;
							if (styles.applyFont) styles.applyFont(f.id, ctx.root);
						}
						syncBrowserPrefControls();
					}
				}, f.name || f.id);
			}));

			var curFontSizeId = styles.normalizeFontSizeId ? styles.normalizeFontSizeId(ctx.state.uiFontSize) : (ctx.state.uiFontSize || 'md');
			var fontSizeList = (styles.FONT_SIZES && styles.FONT_SIZES.length)
				? styles.FONT_SIZES
				: [
					{ id: 'sm', name: 'Мелкий', pct: '90%' },
					{ id: 'md', name: 'Обычный', pct: '100%' },
					{ id: 'lg', name: 'Крупный', pct: '112%' },
					{ id: 'xl', name: 'Максимум', pct: '124%' }
				];
			var fontSizeSegEl = E('div', { 'id': 'sm-set-fontsize-seg', 'class': 'obs-density-seg', 'role': 'group', 'aria-label': 'Размер шрифта' }, fontSizeList.map(function(s) {
				return E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'data-fontsize-id': s.id,
					'aria-pressed': s.id === curFontSizeId ? 'true' : 'false',
					'title': s.desc || '',
					'click': function() {
						if (ctx.setUiFontSize) ctx.setUiFontSize(s.id);
						else {
							ctx.state.uiFontSize = s.id;
							if (styles.applyFontSize) styles.applyFontSize(s.id, ctx.root);
						}
						syncBrowserPrefControls();
					}
				}, s.name + (s.pct ? (' · ' + s.pct) : ''));
			}));

			var curAccentInit = styles.normalizeAccent ? styles.normalizeAccent(ctx.state.uiAccent) : (ctx.state.uiAccent || 'auto');
			var probeInfoInit = resolveThemeProbeInfo();
			var accentPresets = Array.isArray(styles.ACCENT_PRESETS) ? styles.ACCENT_PRESETS : [
				{ id: 'auto', name: 'Авто (OpenWrt)', hex: null },
				{ id: '#2563eb', name: 'Синий', hex: '#2563eb' },
				{ id: '#0ea5e9', name: 'Небесный', hex: '#0ea5e9' },
				{ id: '#10b981', name: 'Изумрудный', hex: '#10b981' },
				{ id: '#8b5cf6', name: 'Фиолетовый', hex: '#8b5cf6' },
				{ id: '#f97316', name: 'Оранжевый', hex: '#f97316' },
				{ id: '#ef4444', name: 'Красный', hex: '#ef4444' }
			];
			function applyUserAccent(val) {
				if (ctx.setUiAccent) ctx.setUiAccent(val);
				else {
					var normA = styles.normalizeAccent ? styles.normalizeAccent(val) : (val || 'auto');
					ctx.state.uiAccent = normA;
					if (styles.applyAccent) styles.applyAccent(normA, ctx.root);
					if (utils.invalidateThemeCache) utils.invalidateThemeCache();
				}
				syncBrowserPrefControls();
			}
			var accentColorPicker = E('input', {
				'type': 'color',
				'id': 'sm-set-accent-picker',
				'class': 'obs-accent-picker',
				'aria-label': 'Выбрать произвольный цвет акцента',
				'title': 'Выбрать произвольный цвет акцента',
				'value': (curAccentInit !== 'auto') ? curAccentInit : (probeInfoInit.accent || '#2563eb'),
				'input': function(ev) {
					if (ev && ev.target && ev.target.value) applyUserAccent(ev.target.value);
				},
				'change': function(ev) {
					if (ev && ev.target && ev.target.value) applyUserAccent(ev.target.value);
				}
			});
			var accentControlEl = E('div', { 'id': 'sm-set-accent-ctrl', 'class': 'obs-accent-ctrl' }, [
				E('div', { 'class': 'obs-accent-swatches', 'role': 'group', 'aria-label': 'Цвет акцента' }, accentPresets.map(function(p) {
					if (p.id === 'auto') {
						return E('button', {
							'type': 'button',
							'class': 'obs-chip obs-accent-auto-btn',
							'data-accent-id': 'auto',
							'aria-pressed': curAccentInit === 'auto' ? 'true' : 'false',
							'title': 'Использовать акцент активной темы OpenWrt / LuCI',
							'click': function() { applyUserAccent('auto'); }
						}, [
							E('span', {
								'class': 'obs-accent-auto-dot',
								'aria-hidden': 'true',
								'style': 'background:' + (probeInfoInit.probedAccent || '#2563eb') + ';'
							}),
							E('span', {}, 'Авто')
						]);
					}
					return E('button', {
						'type': 'button',
						'class': 'obs-accent-swatch',
						'data-accent-id': p.id,
						'aria-label': p.name,
						'aria-pressed': curAccentInit === p.id ? 'true' : 'false',
						'title': p.name + ' (' + p.hex + ')',
						'style': '--swatch-bg:' + p.hex + ';',
						'click': function() { applyUserAccent(p.id); }
					});
				})),
				E('div', { 'class': 'obs-accent-custom' }, [
					E('label', { 'class': 'obs-accent-picker-wrap', 'for': 'sm-set-accent-picker', 'title': 'Свой цвет (HEX)' }, [
						accentColorPicker,
						E('span', { 'id': 'sm-set-accent-hex', 'class': 'obs-mono obs-accent-hex' }, curAccentInit === 'auto' ? ('авто · ' + (probeInfoInit.probedAccent || '#2563eb')) : curAccentInit)
					]),
					E('button', {
						'type': 'button',
						'id': 'sm-set-accent-reset',
						'class': 'obs-chip',
						'style': curAccentInit === 'auto' ? 'display:none;' : '',
						'title': 'Вернуть цвет акцента темы OpenWrt',
						'click': function() { applyUserAccent('auto'); }
					}, 'Сбросить')
				])
			]);

			var secUi = E('section', { 'class': 'obs-panel obs-set-section', 'data-set-cat': 'ui', 'id': 'obs-set-sec-ui' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					ui_kit.makeHeading(3, 'Оформление и интерфейс', { 'class': 'obs-label' })
				]),
				makeSettingRow(
					'Синхронизация с темой OpenWrt',
					'Observatory автоматически наследует палитру, режим (светлый/тёмный) и скругление активной темы LuCI.',
					themeStatusEl,
					{ stacked: true }
				),
				makeSettingRow(
					'Цвет акцента',
					'Переопределяет основной акцентный цвет активных вкладок, кнопок, переключателей, фокуса и графиков (с автоматической коррекцией контраста).',
					accentControlEl,
					{ stacked: true }
				),
				makeSettingRow(
					'Плотность интерфейса',
					'Регулирует отступы карточек, высоту шапки, кнопок, инпутов и таблиц во всех вкладках, включая Proxy.',
					densitySegEl
				),
				makeSettingRow(
					'Шрифт',
					'Использует шрифт активной темы OpenWrt или моноширинную гарнитуру NOC (технические поля, IP и порты всегда отображаются в моноширинном шрифте).',
					fontSegEl
				),
				makeSettingRow(
					'Масштаб текста',
					'Масштабирует размер текста по всему интерфейсу независимо от плотности.',
					fontSizeSegEl
				),
				makeSettingRow(
					'Плавная анимация графиков (60 FPS)',
					'Интерполирует кривые скорости между тиками опроса. Отключите для экономии заряда или CPU браузера.',
					smoothSw
				),
				makeSettingRow(
					'Анимации интерфейса',
					'Включает движение пакетов на карте топологии, радар и плавные переходы интерфейса.',
					animSw
				),
				makeSettingRow(
					'Бегущая строка событий',
					'Лента системных событий, алертов, VPN и счётчиков под панелью вкладок.',
					tickerSw
				),
				makeSettingRow(
					'Панель предупреждений и аномалий',
					'Показывает верхнюю полосу активных аномалий и глобальные предупреждения (Flow Offloading, обходной DNS).',
					alertsUiSw
				),
				makeSettingRow(
					'Автоскрытие уведомлений',
					'Автоматически скрывает баннеры уведомлений LuCI через несколько секунд (пауза при наведении курсора).',
					notifyAutoSw
				),
				makeSettingRow(
					'Масштаб диаграммы Sankey',
					'Способ расчёта толщины линий потоков: квадратный корень делает малые потоки более читаемыми.',
					sankeyScaleSel
				)
			]);

			// ==================== Section 2: Мониторинг, транспорт и диагностика ====================
			var transportBadgeEl = E('span', { 'id': 'sm-set-transport-badge', 'class': 'sm-badge muted sm-mono' }, '');
			syncTransportBadgeEl(transportBadgeEl);

			var proxyBadgeEl = E('button', {
				'id': 'sm-set-proxy-badge',
				'type': 'button',
				'class': 'sm-badge muted sm-mono sm-clickable',
				'style': 'border:1px solid transparent;',
				'click': function() {
					ctx.switchTab('proxy');
				}
			}, '');
			syncProxyBadgeEl(proxyBadgeEl);

			var perfBtn = E('button', {
				'id': 'sm-set-perf-btn',
				'type': 'button',
				'class': 'obs-chip',
				'aria-pressed': ctx.state.dashPerfOpen ? 'true' : 'false',
				'click': function() {
					ctx.state.dashPerfOpen = !ctx.state.dashPerfOpen;
					updateSettingsPerfInPlace();
				}
			}, '');
			syncPerfBtnEl(perfBtn);

			var perfPanelWrap = E('div', {
				'id': 'sm-set-perf-panel',
				'style': 'padding:12px 14px 0;border-bottom:1px solid var(--obs-line);' + (ctx.state.dashPerfOpen ? '' : 'display:none;')
			}, ctx.state.dashPerfOpen ? [widgets.buildDashPerfPanel(updateSettingsPerfInPlace)] : []);

			var pollOptions = [
				{ v: 250, lbl: '0.25 с · турбо' },
				{ v: 500, lbl: '0.5 с · агрессивно' },
				{ v: 1000, lbl: '1 с · по умолчанию' },
				{ v: 2000, lbl: '2 с · умеренно' },
				{ v: 3000, lbl: '3 с · стандарт' },
				{ v: 5000, lbl: '5 с · экономно' },
				{ v: 10000, lbl: '10 с · минимум' }
			];
			var curPollVal = Number(ctx.state.pollMs) || 2000;
			var pollSel = E('select', {
				'id': 'sm-set-poll',
				'class': 'obs-inp obs-set-select',
				'change': function() {
					var val = Math.max(250, Number(pollSel.value) || 2000);
				ctx.state.pollMs = val;
				if (ctx.resetChartAnimClock) ctx.resetChartAnimClock(1);
				if (ctx.store && typeof ctx.store.persist === 'function')
						ctx.store.persist('pollMs', val);
					else {
						try { localStorage.setItem('sm_poll_ms_v1', String(val)); } catch (e) {}
					}
					if (ctx.daemonWsSetPollMs) ctx.daemonWsSetPollMs(val);
					if (ctx.fastTimer) { clearTimeout(ctx.fastTimer); ctx.fastTimer = null; }
					if (ctx.pollTimer) { clearTimeout(ctx.pollTimer); ctx.pollTimer = null; }
					api.callSetConfig(null, null, val).catch(function() {});
					if (ctx.scheduleNext) ctx.scheduleNext(Date.now());
					if (ctx.scheduleFastNext) ctx.scheduleFastNext();
					if (ctx.syncChartAnimLoop) ctx.syncChartAnimLoop();
					updateSettingsPerfInPlace();
				}
			}, pollOptions.map(function(o) {
				var opt = E('option', { 'value': String(o.v) }, o.lbl);
				if (curPollVal === o.v) opt.selected = true;
				return opt;
			}));

			var liveSw = makeSwitchBtn({
				id: 'sm-set-live',
				checked: !ctx.state.paused,
				onLabel: 'Активны',
				offLabel: 'На паузе',
				onChange: function() {
					if (ctx.pauseBtn && typeof ctx.pauseBtn.click === 'function') {
						ctx.pauseBtn.click();
					} else {
					ctx.state.paused = !ctx.state.paused;
					if (!ctx.state.paused && ctx.resetChartAnimClock) ctx.resetChartAnimClock(1);
					if (ctx.syncChartAnimLoop) ctx.syncChartAnimLoop();
					}
					syncBrowserPrefControls();
				}
			});

			var resetLocalBtn = ctx.renderConfirmBtn({
				key: 'settings_reset_local',
				label: 'Сбросить локальные настройки',
				promptText: 'Сбросить настройки UI?',
				btnClass: 'obs-btn ghost',
				title: 'Сбросить локальные настройки интерфейса (localStorage) к значениям по умолчанию',
				onConfirm: function() {
					if (ctx.resetLocalPrefs) {
						ctx.resetLocalPrefs();
						return;
					}
					[
						'sm_dash_charts_v1', 'sm_dash_cols_v1', 'sm_dash_tall_v1', 'sm_topo_tall_v1',
						'sm_iface_cols_v1', 'sm_iface_sort_v1', 'sm_dash_smooth_v1',
						'sm_dash_svc_mode_v1', 'sm_dns_summary_v1', 'sm_dns_router_upstream_v1', 'sm_sankey_scale_v1',
						'sm_poll_ms_v1', 'sm_theme_v1', 'sm_theme_v2', 'sm_ui_theme_v1', 'sm_ui_density_v1', 'sm_ui_font_v1', 'sm_ui_font_v2', 'sm_ui_font_size_v1', 'sm_ui_accent_v1',
						'sm_dash_layout_v1', 'sm_dash_layout_v2', 'sm_dash_preset_v1',
						'obs_fullscreen_v1', 'obs_anim_v1',
						'sm_show_ticker_v1', 'sm_show_ticker_v2', 'sm_show_alerts_v1', 'sm_notify_auto_v1'
					].forEach(function(k) {
						try { if (window.localStorage) window.localStorage.removeItem(k); } catch (e) {}
					});
					var defaultTheme = styles.DEFAULT_THEME_ID || 'openwrt';
					if (ctx.setUiAccent) ctx.setUiAccent('auto');
					else if (styles.applyAccent) styles.applyAccent('auto', ctx.root);
					if (ctx.setDnsShowRouterUpstream) ctx.setDnsShowRouterUpstream(false);
					else ctx.state.dnsShowRouterUpstream = false;
					if (ctx.setUiTheme) ctx.setUiTheme(defaultTheme);
					else styles.applyTheme(defaultTheme, ctx.root);
					if (ctx.setUiDensity) ctx.setUiDensity('normal');
					else if (styles.applyDensity) styles.applyDensity('normal', ctx.root);
					if (ctx.setUiFont) ctx.setUiFont('inherit');
					else if (styles.applyFont) styles.applyFont('inherit', ctx.root);
					if (ctx.setUiFontSize) ctx.setUiFontSize('md');
					else if (styles.applyFontSize) styles.applyFontSize('md', ctx.root);
					if (ctx.setObsAnim) ctx.setObsAnim(true);
					if (ctx.setShowTicker) ctx.setShowTicker(false);
					if (ctx.setShowAlerts) ctx.setShowAlerts(true);
					ctx.state.pollMs = 2000;
					api.callSetConfig(null, null, 2000).catch(function() {});
					ui.addNotification(null, E('p', 'Локальные настройки интерфейса сброшены к значениям по умолчанию'), 'info');
					ctx.renderTab();
				}
			});

			var secPolling = E('section', { 'class': 'obs-panel obs-set-section', 'data-set-cat': 'polling', 'id': 'obs-set-sec-polling' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					ui_kit.makeHeading(3, 'Мониторинг, транспорт и диагностика', { 'class': 'obs-label' })
				]),
				makeSettingRow(
					'Транспорт и статус подсистем',
					'Активный канал доставки телеметрии (WS / HTTP / CGI / RPCD) и состояние прокси-движка (клик открывает вкладку Proxy).',
					[transportBadgeEl, proxyBadgeEl]
				),
				makeSettingRow(
					'Период опроса телеметрии',
					[
						'Влияет на KPI, графики, conntrack, DNS и счётчики фаервола (интервал ',
						E('code', { 'class': 'obs-mono' }, 'observatory.poll()'),
						'). На устройствах со 128 МБ ОЗУ рекомендуется 2–5 с.'
					],
					pollSel
				),
				makeSettingRow(
					'Живые обновления',
					'Приостанавливает фоновые обновления данных во всех вкладках для удобного анализа снимка.',
					liveSw
				),
				makeSettingRow(
					'Профиль производительности',
					'Диагностика длительности getFastStats, getSnapshot, этапов backend и отрисовки графиков (p50 / P95 / max).',
					perfBtn
				),
				perfPanelWrap,
				makeSettingRow(
					'Локальное хранилище браузера (localStorage)',
					'Цвет акцента, плотность, шрифт, масштаб, макет Обзора, фильтр DNS роутера, период опроса, тикер и алерты сохраняются локально в этом браузере.',
					resetLocalBtn
				)
			]);

			// ==================== Section 3: Телеметрия и DNS ====================
			var sumHist = (ctx.state.snapshot && ctx.state.snapshot.summary) || {};
			var histSizeTxt = sumHist.history_storage_bytes != null
				? (' · на диске: ' + utils.fmtBytes(sumHist.history_storage_bytes) + ' (' + (sumHist.history_buckets_count || 0) + ' бакетов)')
				: '';

			var flowOffloadActive = !!(r.flow_offloading || r.flow_offloading_hw);
			var disableFoBtn = flowOffloadActive ? E('button', {
				'type': 'button',
				'class': 'obs-btn danger',
				'click': function() { saveSettingsConfig(true); }
			}, 'Отключить Flow Offloading') : null;

			var clearDnsBtn = ctx.renderConfirmBtn({
				key: 'settings_clear_dns',
				label: 'Очистить буфер DNS',
				promptText: 'Очистить буфер DNS?',
				btnClass: 'obs-chip danger',
				title: 'Очистить таблицу DNS и карту IP→Домен',
				onConfirm: function() {
					api.callClearDnsCache().then(function() {
						ui.addNotification(null, E('p', 'Кэш DNS монитора очищен'), 'info');
						if (ctx.pollOnce) ctx.pollOnce(true);
					});
				}
			});

			var clearHistoryBtn = ctx.renderConfirmBtn({
				key: 'settings_clear_history',
				label: 'Очистить историю трафика',
				promptText: 'Удалить всю историю?',
				btnClass: 'obs-chip danger',
				title: 'Удалить накопленные бакеты истории трафика',
				onConfirm: function() {
					api.callClearHistory().then(function(res) {
						if (res && res.ok === false) {
							ui.addNotification(null, E('p', res.message || 'Не удалось очистить историю трафика'), 'warning');
							return;
						}
						ctx.state.historyData = null;
						ctx.state.lastHistoryFetchMs = 0;
						ui.addNotification(null, E('p', (res && res.message) || 'История трафика очищена'), 'info');
						if (ctx.fetchHistory) ctx.fetchHistory(true);
						if (ctx.pollOnce) ctx.pollOnce(true);
					}).catch(function(err) {
						ui.addNotification(null, E('p', 'Ошибка очистки истории: ' + err.message), 'danger');
					});
				}
			});

			var dnsRouterUpstreamSw = makeSwitchBtn({
				id: 'sm-set-dns-router-upstream',
				checked: !!ctx.state.dnsShowRouterUpstream,
				onLabel: 'Показаны',
				offLabel: 'Скрыты',
				title: 'Показывать во вкладке DNS запросы роутера к настроенному upstream DNS-серверу (столбец Upstream, пересылки и L4-сессии conntrack)',
				onChange: function(next) {
					if (ctx.setDnsShowRouterUpstream) ctx.setDnsShowRouterUpstream(next);
					else ctx.state.dnsShowRouterUpstream = next;
					syncBrowserPrefControls();
				}
			});

			var secTelemetry = E('section', { 'class': 'obs-panel obs-set-section', 'data-set-cat': 'telemetry', 'id': 'obs-set-sec-telemetry' }, utils.notNull([
				E('div', { 'class': 'obs-panel-head' }, [
					ui_kit.makeHeading(3, 'Телеметрия и DNS (UCI)', { 'class': 'obs-label' }),
					E('div', { 'class': 'right' }, [
						E('button', {
							'type': 'button',
							'class': 'obs-btn',
							'click': function() { saveSettingsConfig(false); }
						}, 'Применить и сохранить')
					])
				]),
				makeSettingRow(
					'Учёт трафика потоков (nf_conntrack_acct)',
					'Включает счётчики байт и пакетов в conntrack — необходимо для живой скорости (bit/s) и объёма каждого соединения.',
					acctSw
				),
				makeSettingRow(
					'Логирование DNS-запросов (log-queries=extra)',
					'Включает расширенное логирование в dnsmasq (при сохранении dnsmasq кратковременно перезапускается на 1–2 с).',
					dnsSw
				),
				makeSettingRow(
					'Запросы роутера к настроенному DNS-серверу',
					'Отображает во вкладке DNS исходящие запросы роутера к upstream-серверу: отдельный столбец Upstream, сводку пересылок и активные L4-соединения роутера к DNS/DoT/DoH (дублирует кнопку во вкладке DNS).',
					dnsRouterUpstreamSw
				),
				makeSettingRow(
					'Путь хранения истории трафика',
					[
						'Разрешены директории ',
						E('code', { 'class': 'obs-mono' }, '/tmp/'), ', ',
						E('code', { 'class': 'obs-mono' }, '/etc/'), ', ',
						E('code', { 'class': 'obs-mono' }, '/mnt/'), ', ',
						E('code', { 'class': 'obs-mono' }, '/overlay/'),
						histSizeTxt ? E('span', { 'class': 'obs-mono' }, histSizeTxt) : ''
					],
					historyPathIn,
					{ stacked: true }
				),
				flowOffloadActive ? E('div', { 'style': 'padding:12px 14px;border-bottom:1px solid var(--obs-line);' }, [
					obsAlertBox(
						'warn',
						'Включён Flow Offloading',
						'Ускоренные потоки обходят счётчики conntrack.',
						[disableFoBtn]
					)
				]) : null,
				E('div', { 'class': 'obs-set-actions-bar' }, [
					clearDnsBtn,
					clearHistoryBtn
				])
			]));

			// ==================== Section 4: Алерты демона ====================
			var secProxyAlerts = E('section', { 'class': 'obs-panel obs-set-section', 'data-set-cat': 'proxy_alerts', 'id': 'obs-set-sec-proxy-alerts' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					ui_kit.makeHeading(3, 'Алерты демона', { 'class': 'obs-label' }),
					E('div', { 'class': 'right' }, [
						E('button', {
							'type': 'button',
							'class': 'obs-btn',
							'click': function() { saveSettingsConfig(false); }
						}, 'Применить и сохранить')
					])
				]),
				makeSettingRow(
					'Движок алертов в демоне',
					'Автоматический мониторинг падений WAN/VPN, новых устройств, всплесков DoH и переполнения conntrack.',
					alertsEnabledSw
				),
				makeSettingRow(
					'Запись алертов в Syslog / logread',
					'Дублирует срабатывания правил мониторинга в системный журнал OpenWrt.',
					alertSyslogSw
				),
				makeSettingRow(
					'Оповещать о падении WAN / VPN',
					'Фиксировать потерю связности основного аплинка или WireGuard/AmneziaWG туннеля.',
					alertWanDownSw
				),
				makeSettingRow(
					'Оповещать о новом устройстве в LAN',
					'Создавать событие при появлении ранее неизвестного MAC-адреса в локальной сети.',
					alertNewClientSw
				),
				makeSettingRow(
					'Webhook URL (POST JSON)',
					'Внешний HTTP/HTTPS endpoint для отправки JSON-уведомлений при срабатывании алертов.',
					alertWebhookIn,
					{ stacked: true }
				),
				makeSettingRow(
					'Пороги срабатывания алертов',
					'Значения, при превышении которых демон генерирует предупреждение.',
					E('div', { 'class': 'obs-set-thresholds' }, [
						E('label', { 'class': 'obs-set-thresh-item' }, [
							E('span', { 'class': 'obs-label' }, 'WAN RTT, мс'),
							alertRttIn
						]),
						E('label', { 'class': 'obs-set-thresh-item' }, [
							E('span', { 'class': 'obs-label' }, 'DoH/DoT потоков'),
							alertDohIn
						]),
						E('label', { 'class': 'obs-set-thresh-item' }, [
							E('span', { 'class': 'obs-label' }, 'Conntrack, %'),
							alertCtIn
						])
					]),
					{ stacked: true }
				)
			]);

			// ==================== Section 5: Система и пакеты ====================
			function copyCmdToClipboard(txt) {
				if (!txt) return;
				if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
					navigator.clipboard.writeText(txt).then(function() {
						ui.addNotification(null, E('p', 'Команда скопирована в буфер обмена'), 'info');
					}).catch(function() {
						ui.addNotification(null, E('p', 'Скопируйте команду вручную: ' + txt), 'info');
					});
					return;
				}
				try {
					var ta = document.createElement('textarea');
					ta.value = txt;
					ta.style.position = 'fixed';
					ta.style.opacity = '0';
					document.body.appendChild(ta);
					ta.select();
					document.execCommand('copy');
					document.body.removeChild(ta);
					ui.addNotification(null, E('p', 'Команда скопирована в буфер обмена'), 'info');
				} catch (e) {
					ui.addNotification(null, E('p', 'Скопируйте команду вручную: ' + txt), 'info');
				}
			}

			var PKG_GROUP_LABELS = {
				topo_l2: 'Топология и диагностика',
				dns_full: 'Расширенный DNS',
				proxy_core: 'Прокси-оркестратор (truba-proxy / sing-box)',
				vpn_core: 'VPN-туннели (WireGuard / AmneziaWG / OpenVPN)'
			};

			function renderPackagesPanelInner() {
				var data = ctx.state.sysPackagesData;
				var isLoading = !!ctx.state.sysPackagesLoading;
				var operation = ctx.state.sysPackagesOperation || null;
				var isOperating = !!operation;
				var pkgMgr = (data && data.pkg_manager) ? String(data.pkg_manager) : '';
				var kver = (data && data.kver) ? String(data.kver) : '';
				var flashFreeKb = (data && data.flash_free_kb != null) ? Number(data.flash_free_kb) : 0;
				var comps = (data && Array.isArray(data.components)) ? data.components : [];

				var mgrBadgeTone = pkgMgr === 'apk' || pkgMgr === 'opkg' ? 'info' : (pkgMgr === 'none' ? 'warn' : 'dim');
				var mgrBadgeTxt = pkgMgr === 'apk' ? 'apk (OpenWrt 25.12+)' : (pkgMgr === 'opkg' ? 'opkg' : (pkgMgr === 'none' ? 'не найден' : 'проверка...'));

				var refreshBtn = E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'disabled': (isLoading || isOperating) ? 'disabled' : null,
					'click': function() { fetchSystemPackages(true); }
				}, isLoading ? E('span', { 'class': 'obs-inline-icon' }, [icons.svg('spinner', { 'class': 'obs-icon-spin' }), 'Обновление...']) : 'Обновить статус');

				var headEl = E('div', { 'class': 'obs-panel-head' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;' }, utils.notNull([
						ui_kit.makeHeading(3, 'Компоненты и пакеты OpenWrt', { 'class': 'obs-label' }),
						E('span', { 'class': 'obs-pill ' + mgrBadgeTone }, mgrBadgeTxt),
						kver ? E('span', { 'class': 'obs-pill dim' }, 'kernel ' + kver) : null,
						flashFreeKb > 0 ? E('span', {
							'class': 'obs-pill ' + (flashFreeKb < 49152 ? 'warn' : 'dim'),
							'title': 'Свободное место во flash-памяти (overlay)'
						}, 'flash: ' + Math.round(flashFreeKb / 1024) + ' МБ') : null
					])),
					E('div', { 'class': 'right' }, refreshBtn)
				]);

				var bodyChildren = [];
				if (isLoading && !data) {
					bodyChildren.push(E('div', { 'class': 'obs-panel-body', 'style': 'color:var(--obs-text3);' },
						E('span', { 'class': 'obs-inline-icon' }, [icons.svg('spinner', { 'class': 'obs-icon-spin' }), 'Проверка установленных пакетов и модулей ядра...'])));
				} else if (data && data.ok === false && !comps.length) {
					bodyChildren.push(E('div', { 'class': 'obs-panel-body' }, [
						obsAlertBox('warn', 'Не удалось получить список компонентов', data.message || data.error || 'Проверьте доступность rpcd / getSystemPackages.', null)
					]));
				} else if (!comps.length) {
					bodyChildren.push(E('div', { 'class': 'obs-panel-body', 'style': 'color:var(--obs-text3);' }, 'Нажмите «Обновить статус» для проверки компонентов OpenWrt.'));
				} else {
					var groupOrder = ['topo_l2', 'dns_full'];
					var grouped = {};
					comps.forEach(function(c) {
						var g = c.group || 'other';
						if (!grouped[g]) {
							grouped[g] = [];
							if (groupOrder.indexOf(g) < 0) groupOrder.push(g);
						}
						grouped[g].push(c);
					});

					var rows = [];
					groupOrder.forEach(function(gKey) {
						var list = grouped[gKey];
						if (!list || !list.length) return;
						rows.push(E('tr', { 'style': 'background:var(--obs-bg2);' }, [
							E('td', { 'colspan': '4', 'style': 'font-family:var(--obs-sans);font-weight:700;font-size:var(--obs-text-xs);padding:7px 12px;color:var(--obs-text);' }, PKG_GROUP_LABELS[gKey] || gKey)
						]));
						list.forEach(function(comp) {
							var ok = !!comp.runtime_ok;
							var statusBadge = E('span', { 'class': 'obs-pill ' + (ok ? 'ok' : 'warn') }, ok ? 'Установлен' : 'Не установлен');
							var variantPill = (comp.installed_pkg && comp.installed_pkg !== comp.pkg)
								? E('div', { 'style': 'margin-top:3px;' }, E('span', { 'class': 'obs-pill dim' }, 'вариант: ' + comp.installed_pkg))
								: null;
							var detailEl = comp.runtime_detail ? E('div', { 'class': 'obs-mono', 'style': 'font-size:var(--obs-text-2xs);margin-top:3px;color:var(--obs-text3);' }, String(comp.runtime_detail)) : null;

							var actionEl;
							var isInstalling = operation && operation.type === 'install' && operation.pkg === comp.pkg;
							var isRemoving = operation && operation.type === 'remove' && operation.pkg === comp.pkg;
							var isProtectedPkg = !!(comp.installed_pkg && (comp.removable === false || comp.one_click_safe === false || comp.pkg === 'ca-bundle' || comp.pkg === 'curl'));
							if (comp.installed_pkg && !isProtectedPkg && pkgMgr !== 'none') {
								actionEl = isOperating ? E('button', {
									'type': 'button',
									'class': 'obs-btn danger',
									'disabled': 'disabled'
								}, isRemoving ? E('span', { 'class': 'obs-inline-icon' }, [icons.svg('spinner', { 'class': 'obs-icon-spin' }), 'Удаление...']) : 'Удалить') : ctx.renderConfirmBtn({
									key: 'settings_remove_pkg_' + comp.pkg,
									label: 'Удалить',
									promptText: 'Удалить ' + comp.installed_pkg + '?',
									confirmLabel: 'Удалить',
									cancelLabel: 'Отмена',
									btnClass: 'obs-btn danger',
									title: 'Удалить пакет ' + comp.installed_pkg,
									onConfirm: function() { runSystemPackageAction('remove', [comp.installed_pkg], comp.pkg); }
								});
							} else if (ok || isProtectedPkg) {
								actionEl = isProtectedPkg
									? E('span', {
										'style': 'font-family:var(--obs-sans);font-size:var(--obs-text-xs);color:var(--obs-text3);',
										'title': 'Системный компонент защищён от удаления через панель'
									}, 'Защищён')
									: E('span', { 'style': 'font-family:var(--obs-sans);font-size:var(--obs-text-xs);color:var(--obs-text3);' }, 'Готово');
							} else if (comp.one_click_safe && pkgMgr !== 'none') {
								if (Array.isArray(comp.variants) && comp.variants.length > 1) {
									var variantSel = E('select', {
										'class': 'obs-inp',
										'style': 'font-size:var(--obs-text-xs);padding:3px 6px;max-width:260px;'
									}, comp.variants.map(function(v) {
										var lbl = (v.title || v.pkg) +
											(v.approx_kb ? ' · ~' + Math.round(v.approx_kb / 1024) + ' МБ' : '') +
											(v.recommended ? ' — рекомендуется' : '') +
											(v.fits === false ? ' — может не хватить места' : '');
										return E('option', { 'value': v.pkg, 'title': v.note || '' }, lbl);
									}));
									var recVariant = null;
									comp.variants.forEach(function(v) { if (v.recommended && !recVariant) recVariant = v; });
									variantSel.value = recVariant ? recVariant.pkg : comp.variants[0].pkg;
									actionEl = E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' }, [
										variantSel,
										E('button', {
											'type': 'button',
											'class': 'obs-btn',
											'disabled': (isLoading || isOperating) ? 'disabled' : null,
											'click': function() { runSystemPackageAction('install', [comp.pkg + '@' + variantSel.value], comp.pkg); }
										}, isInstalling ? E('span', { 'class': 'obs-inline-icon' }, [icons.svg('spinner', { 'class': 'obs-icon-spin' }), 'Установка...']) : 'Установить')
									]);
								} else {
									actionEl = E('button', {
										'type': 'button',
										'class': 'obs-btn',
										'disabled': (isLoading || isOperating) ? 'disabled' : null,
										'click': function() { runSystemPackageAction('install', [comp.pkg], comp.pkg); }
									}, isInstalling ? E('span', { 'class': 'obs-inline-icon' }, [icons.svg('spinner', { 'class': 'obs-icon-spin' }), 'Установка...']) : 'Установить');
								}
							} else if (!comp.one_click_safe) {
								var cmd = comp.manual_cmd || (pkgMgr === 'apk' ? comp.manual_cmd_apk : comp.manual_cmd_opkg) || '';
								actionEl = cmd ? E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' }, [
									E('code', { 'class': 'obs-mono', 'style': 'font-size:var(--obs-text-2xs);padding:2px 6px;border-radius:4px;background:var(--obs-bg2);border:1px solid var(--obs-line);' }, cmd),
									E('button', {
										'type': 'button',
										'class': 'obs-chip',
										'click': function() { copyCmdToClipboard(cmd); }
									}, 'Копировать')
								]) : E('span', { 'style': 'font-family:var(--obs-sans);font-size:var(--obs-text-xs);color:var(--obs-text3);' }, 'Ручная установка');
							} else {
								actionEl = E('span', { 'style': 'font-family:var(--obs-sans);font-size:var(--obs-text-xs);color:var(--obs-text3);' }, 'Нет apk/opkg');
							}

							rows.push(E('tr', {}, [
								E('td', { 'class': 'h', 'style': 'vertical-align:top;' }, [
									E('div', { 'style': 'font-family:var(--obs-sans);font-weight:600;font-size:var(--obs-text-sm);' }, comp.title || comp.label || comp.pkg),
									E('div', { 'class': 'obs-mono', 'style': 'font-size:var(--obs-text-2xs);color:var(--obs-text3);font-weight:400;' }, comp.pkg || '')
								]),
								E('td', { 'style': 'font-family:var(--obs-sans);vertical-align:top;font-size:var(--obs-text-sm);white-space:normal;' }, comp.desc || ''),
								E('td', { 'style': 'vertical-align:top;' }, utils.notNull([statusBadge, variantPill, detailEl])),
								E('td', { 'style': 'vertical-align:top;' }, actionEl)
							]));
						});
					});

					bodyChildren.push(E('div', { 'style': 'overflow-x:auto;' }, [
						E('table', { 'class': 'obs-tbl' }, [
							E('thead', {}, E('tr', {}, [
								E('th', {}, 'Компонент / Пакет'),
								E('th', {}, 'Назначение'),
								E('th', {}, 'Статус'),
								E('th', {}, 'Действие')
							])),
							E('tbody', {}, rows)
						])
					]));
				}

				if (ctx.state.sysPackagesLog) {
					bodyChildren.push(E('div', { 'style': 'padding:10px 14px 12px;border-top:1px solid var(--obs-line);' }, [
						E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;' }, [
							E('strong', { 'style': 'font-size:var(--obs-text-sm);' }, 'Журнал операций с пакетами'),
							E('button', {
								'type': 'button',
								'class': 'obs-chip',
								'click': function() {
									ctx.state.sysPackagesLog = '';
									refreshPackagesPanel();
								}
							}, 'Скрыть лог')
						]),
						E('pre', {
							'class': 'obs-mono',
							'style': 'margin:0;padding:8px 10px;border-radius:6px;background:var(--obs-bg0);border:1px solid var(--obs-line);font-size:var(--obs-text-xs);line-height:1.4;max-height:220px;overflow:auto;white-space:pre-wrap;word-break:break-word;'
						}, String(ctx.state.sysPackagesLog))
					]));
				}

				return [headEl].concat(bodyChildren);
			}

			function refreshPackagesPanel() {
				var panel = document.getElementById('sm-settings-packages-panel');
				if (panel) {
					L.dom.content(panel, renderPackagesPanelInner());
				}
			}

			function fetchSystemPackages(force) {
				if (ctx.state.sysPackagesLoading && !force) return;
				if (!api.callGetSystemPackages) return;
				ctx.state.sysPackagesLoading = true;
				refreshPackagesPanel();
				api.callGetSystemPackages().then(function(res) {
					ctx.state.sysPackagesLoading = false;
					if (res && typeof res === 'object') {
						ctx.state.sysPackagesData = res;
					}
					refreshPackagesPanel();
				}).catch(function(err) {
					ctx.state.sysPackagesLoading = false;
					ctx.state.sysPackagesData = { ok: false, error: err && err.message ? err.message : 'rpc_error', components: [] };
					refreshPackagesPanel();
				});
			}

			function runSystemPackageAction(action, packages, componentPkg) {
				if (ctx.state.sysPackagesOperation) return;
				var isRemove = action === 'remove';
				var apiFn = isRemove ? api.callRemoveSystemPackages : api.callInstallSystemPackages;
				if (typeof apiFn !== 'function') return;
				ctx.state.sysPackagesOperation = { type: isRemove ? 'remove' : 'install', pkg: componentPkg };
				refreshPackagesPanel();
				var request = isRemove ? apiFn(packages) : apiFn(packages, '', true);
				request.then(function(res) {
					ctx.state.sysPackagesOperation = null;
					if (res && res.output_log != null) {
						ctx.state.sysPackagesLog = String(res.output_log);
					} else if (res && res.log != null) {
						ctx.state.sysPackagesLog = String(res.log);
					}
					if (res && res.packages_state) {
						ctx.state.sysPackagesData = res.packages_state;
					} else {
						fetchSystemPackages(true);
					}
					if (res && res.ok === false) {
						ui.addNotification(null, E('p', res.message || res.error || (isRemove ? 'Ошибка удаления пакета' : 'Ошибка установки пакетов')), 'warning');
					} else {
						ui.addNotification(null, E('p', (res && res.message) || (isRemove ? 'Компонент удалён' : 'Компоненты установлены')), 'info');
						if (ctx.pollOnce) ctx.pollOnce();
					}
					refreshPackagesPanel();
				}).catch(function(err) {
					ctx.state.sysPackagesOperation = null;
					ctx.state.sysPackagesLog = 'Ошибка RPC: ' + (err && err.message ? err.message : String(err));
					ui.addNotification(null, E('p', (isRemove ? 'Ошибка удаления пакета: ' : 'Ошибка установки пакетов: ') + (err && err.message ? err.message : String(err))), 'danger');
					refreshPackagesPanel();
				});
			}

			var diagPanel = E('div', { 'class': 'obs-panel' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					ui_kit.makeHeading(3, 'Диагностика утилит маршрутизатора', { 'class': 'obs-label' })
				]),
				E('div', { 'id': 'sm-settings-diag', 'class': 'obs-set-diag-grid' }, buildSettingsDiagBadges(r))
			]);

			var packagesPanel = E('div', { 'id': 'sm-settings-packages-panel', 'class': 'obs-panel' }, renderPackagesPanelInner());

			var secSystem = E('section', { 'class': 'obs-col-stack obs-set-section', 'data-set-cat': 'system', 'id': 'obs-set-sec-system' }, [
				diagPanel,
				packagesPanel
			]);

			// ==================== Left Category Sidebar + Single Column Content ====================
			var CATEGORIES = [
				{ id: 'all', label: 'Все разделы' },
				{ id: 'ui', label: 'Оформление и интерфейс' },
				{ id: 'polling', label: 'Мониторинг и транспорт' },
				{ id: 'telemetry', label: 'Телеметрия и DNS' },
				{ id: 'proxy_alerts', label: 'Алерты демона' },
				{ id: 'system', label: 'Система и пакеты' }
			];

			var sections = [secUi, secPolling, secTelemetry, secProxyAlerts, secSystem];
			var navBtns = {};

			function applyActiveCategory(catId) {
				activeCategory = catId || 'all';
				Object.keys(navBtns).forEach(function(k) {
					var isAct = (k === activeCategory);
					navBtns[k].setAttribute('aria-current', isAct ? 'true' : 'false');
					navBtns[k].classList.toggle('is-active', isAct);
				});
				sections.forEach(function(sec) {
					var secCat = sec.getAttribute('data-set-cat');
					var visible = (activeCategory === 'all' || secCat === activeCategory);
					sec.classList.toggle('is-hidden', !visible);
				});
			}

			var navChildren = [];
			CATEGORIES.forEach(function(cat, idx) {
				var btn = E('button', {
					'type': 'button',
					'class': 'obs-set-nav-item' + (cat.id === activeCategory ? ' is-active' : ''),
					'aria-current': cat.id === activeCategory ? 'true' : 'false',
					'click': function() {
						applyActiveCategory(cat.id);
					}
				}, cat.label);
				navBtns[cat.id] = btn;
				navChildren.push(btn);
				if (idx === 0) {
					navChildren.push(E('div', { 'class': 'obs-set-nav-sep', 'aria-hidden': 'true' }));
				}
			});

			var navEl = E('nav', { 'class': 'obs-set-nav', 'aria-label': 'Разделы настроек' }, navChildren);
			var contentCol = E('div', { 'class': 'obs-set-content' }, sections);

			if (!ctx.state.sysPackagesData && !ctx.state.sysPackagesLoading) {
				setTimeout(function() { fetchSystemPackages(false); }, 0);
			}
			if (ctx.state.settingsFocusPackages) {
				ctx.state.settingsFocusPackages = false;
				activeCategory = 'system';
				setTimeout(function() {
					var el = document.getElementById('sm-settings-packages-panel');
					if (el) {
						try { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { el.scrollIntoView(true); }
						var prevShadow = el.style.boxShadow;
						el.style.transition = 'box-shadow 0.35s ease';
						el.style.boxShadow = '0 0 0 2px var(--obs-cyan)';
						setTimeout(function() { el.style.boxShadow = prevShadow; }, 1800);
					}
				}, 80);
			}

			applyActiveCategory(activeCategory);

			return E('div', { 'class': 'obs-set-shell' }, [
				navEl,
				contentCol
			]);
		}

		return {
			buildSettingsDiagBadges: buildSettingsDiagBadges,
			buildSettingsClashStatusEl: buildSettingsClashStatusEl,
			updateSettingsInPlace: updateSettingsInPlace,
			updateSettingsLiveInPlace: updateSettingsLiveInPlace,
			buildSettingsTab: buildSettingsTab
		};
	}
});
