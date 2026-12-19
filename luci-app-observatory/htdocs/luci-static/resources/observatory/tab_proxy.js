'use strict';
'require baseclass';
'require ui';
'require observatory.api as api';
'require observatory.utils as utils';
'require observatory.icons as icons';
'require observatory.ui_kit as ui_kit';
'require observatory.proxy_panels as proxy_panels';
'require observatory.truba_api as truba_api';
'require observatory.proxy_sections_ui as proxy_sections_ui';
'require observatory.proxy_nodes_ui as proxy_nodes_ui';
'require observatory.proxy_geo_ui as proxy_geo_ui';
'require observatory.proxy_dns_ui as proxy_dns_ui';
'require observatory.proxy_diag_ui as proxy_diag_ui';
'require observatory.proxy_settings_ui as proxy_settings_ui';

return baseclass.extend({
	create: function(ctx) {
		var _panelLogsTimer = null;
		var _trubaProbeRetryTimer = null;
		var _maintMenuHandle = null;
		var _localSelectInteractEl = null;
		var _localSelectInteractAtMs = 0;

		var BUSY_BTN_BG = 'color-mix(in oklab, var(--obs-amber, #f59e0b) 28%, var(--obs-bg2))';
		var BUSY_BTN_COLOR = 'var(--obs-amber, #f59e0b)';
		var BUSY_BTN_STYLE = 'background:' + BUSY_BTN_BG + ';border-color:' + BUSY_BTN_COLOR + ';color:' + BUSY_BTN_COLOR + ';';

		function isInteractiveFormSubTab(subTabId) {
			var st = normalizeProxySubTab(subTabId);
			return st === 'settings' || st === 'dns' || st === 'diagnostics';
		}

		function hasOpenModal() {
			if (ctx && typeof ctx.hasOpenModal === 'function' && ctx.hasOpenModal())
				return true;
			if (typeof document === 'undefined' || !document.querySelector) return false;
			var m = document.querySelector('dialog.obs-dialog[open]');
			return !!(m && m.isConnected && !m.hidden);
		}

		function isFormControlEl(el) {
			if (!el || typeof el !== 'object') return false;
			var tag = String(el.tagName || '').toUpperCase();
			if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT')
				return true;
			if (el.isContentEditable)
				return true;
			if (typeof el.getAttribute === 'function') {
				var ce = el.getAttribute('contenteditable');
				if (ce === '' || ce === 'true' || ce === 'plaintext-only')
					return true;
			}
			return false;
		}

		function isFormControlFocused(root) {
			var scope = (root && typeof root.contains === 'function') ? root : getSubPanelHost();
			if (!scope) return false;
			if (ctx && typeof ctx.isFormControlFocused === 'function' && ctx.isFormControlFocused(scope))
				return true;
			if (typeof document === 'undefined') return false;
			var act = document.activeElement;
			if (act && scope.contains(act) && isFormControlEl(act))
				return true;
			if (_localSelectInteractEl && _localSelectInteractEl.isConnected && scope.contains(_localSelectInteractEl)) {
				if ((Date.now() - _localSelectInteractAtMs) < 1500)
					return true;
			}
			return false;
		}

		function getSubPanelHost(scopeNode) {
			var rootNode = (scopeNode && scopeNode.querySelector) ? scopeNode : ctx.contentEl;
			var proxyRoot = (rootNode && rootNode.id === 'sm-proxy-root') ? rootNode : (rootNode ? rootNode.querySelector('#sm-proxy-root') : null);
			return proxyRoot ? proxyRoot.querySelector('#sm-proxy-subpanel-wrap') : null;
		}

		function canBackgroundRenderSubPanel(opts) {
			opts = opts || {};
			var subHost = getSubPanelHost(opts.scopeNode);
			if (!subHost) return false;
			if (isFormControlFocused(subHost) || hasOpenModal() || ui_kit.hasOpenPopover(subHost)) {
				ctx.state._proxySubpanelRenderDeferred = true;
				return false;
			}
			if (isInteractiveFormSubTab(getProxySubTab()) && !opts.allowInteractive) {
				ctx.state._proxySubpanelRenderDeferred = true;
				return false;
			}
			return true;
		}

		function setActionBtnBusy(btn, busy) {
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

		function cleanupMaintMenu() {
			if (_maintMenuHandle && typeof _maintMenuHandle.close === 'function') {
				try { _maintMenuHandle.close(); } catch (_) {}
			}
			_maintMenuHandle = null;
		}

		function stopPanelLogsTimer() {
			if (_panelLogsTimer) {
				clearInterval(_panelLogsTimer);
				_panelLogsTimer = null;
			}
		}

		function normalizeProxySubTab(subTabId) {
			var id = String(subTabId || 'overview');
			if (id === 'nodes') return 'outbounds';
			if (id === 'sections' || id === 'geo' || id === 'rules') return 'routing';
			if (id === 'devices' || id === 'clients') return 'overview';
			if (id === 'schedule') return 'schedules';
			if (id === 'diag' || id === 'diagnostic') return 'diagnostics';
			if (id === 'logs') return 'logs';
			if (id === 'core' || id === 'providers') return 'settings';
			return (id === 'overview' || id === 'outbounds' || id === 'routing' || id === 'schedules' || id === 'dns' || id === 'diagnostics' || id === 'logs' || id === 'settings') ? id : 'overview';
		}

		function getProxySubTab() {
			var normalized = normalizeProxySubTab(ctx.state.proxySubTab);
			ctx.state.proxySubTab = normalized;
			return normalized;
		}

		function isTrubaManagedMode() {
			return !!ctx.state.trubaAvailable;
		}

		function isTrubaExternalQuietMode() {
			return false;
		}

		function isClashMonitoringEnabled() {
			return true;
		}

		function isProxyApiReady(data) {
			var d = (data !== undefined) ? data : ctx.state.proxyData;
			if (!d) return false;
			var cs = d.status || {};
			return !!(isClashMonitoringEnabled(d) && cs.reachable && cs.auth_ok !== false);
		}

		function openProxyCore() {
			ctx.state.proxySubTab = 'settings';
			if (ctx.state.activeTab === 'proxy')
				switchProxySubTab('settings');
			else
				ctx.switchTab('proxy');
		}

		function recordProxyHistoryFallback(data) {
			if (!isClashMonitoringEnabled(data) || !data || !data.summary) return;
			var cs = data.status || {};
			if (!cs.reachable || cs.auth_ok === false) return;
			if (!Array.isArray(ctx.state.proxyHistory)) ctx.state.proxyHistory = [];
			var hist = ctx.state.proxyHistory;
			var nowMs = Date.now();
			var last = hist.length ? hist[hist.length - 1] : null;
			if (last && Math.abs(nowMs - (Number(last.ts_ms) || 0)) < 200) return;
			var sum = data.summary || {};
			var conns = Array.isArray(data.connections) ? data.connections : [];
			hist.push({
				ts_ms: nowMs,
				dl_bps: Number(sum.dl_bps) || 0,
				ul_bps: Number(sum.ul_bps) || 0,
				active_conns: sum.active_connections != null ? Number(sum.active_connections) : conns.length
			});
			if (hist.length > 62) hist.splice(0, hist.length - 62);
			if (!ctx.lastProxyLiveSampleMs || (nowMs - ctx.lastProxyLiveSampleMs) > 2500)
				ctx.lastProxyLiveSampleMs = nowMs;
			if (ctx.syncChartAnimLoop) ctx.syncChartAnimLoop();
		}

		function fetchProxyData(force) {
			var monitoringEnabled = isClashMonitoringEnabled();
			if (api.setProxyMonitoringEnabled) api.setProxyMonitoringEnabled(monitoringEnabled);
			if (!monitoringEnabled) {
				ctx.proxyFetchSeq = (Number(ctx.proxyFetchSeq) || 0) + 1;
				ctx.proxyInFlight = false;
				ctx.state.proxyLoading = false;
				ctx.state.proxyError = null;
				var prev = ctx.state.proxyData || {};
				var neutralStatus = Object.assign({}, prev.status || {}, {
					reachable: false,
					auth_ok: null,
					error: null,
					monitoring_enabled: false
				});
				ctx.state.proxyData = Object.assign({}, prev, {
					monitoring_enabled: false,
					status: neutralStatus,
					summary: { active_connections: 0, dl_bps: 0, ul_bps: 0, total_dl_bytes: 0, total_ul_bytes: 0, memory_inuse: 0 },
					groups: [], connections: [], by_client: [], by_outbound: [], by_rule: []
				});
				ctx.state.proxyHistory = [];
				if (ctx.state.activeTab === 'proxy') updateProxyInPlace(ctx.contentEl, ctx.state.proxyData);
				return Promise.resolve(ctx.state.proxyData);
			}
			if (ctx.proxyInFlight && !force) return Promise.resolve(ctx.state.proxyData);
			ctx.proxyInFlight = true;
			ctx.proxyFetchSeq = (Number(ctx.proxyFetchSeq) || 0) + 1;
			var mySeq = ctx.proxyFetchSeq;
			if (!ctx.state.proxyData) ctx.state.proxyLoading = true;
			return api.callGetProxyData().then(function(res) {
				if (!ctx.root.isConnected || mySeq !== ctx.proxyFetchSeq) return null;
				ctx.proxyInFlight = false;
				ctx.state.proxyLoading = false;
				if (res && typeof res === 'object') {
					ctx.state.proxyData = res;
					ctx.state.proxyError = null;
					recordProxyHistoryFallback(res);
				} else {
					ctx.state.proxyError = 'Пустой ответ от getProxyData';
				}
				if (ctx.state.activeTab === 'proxy')
					updateProxyInPlace(ctx.contentEl, ctx.state.proxyData);
				return res;
			}).catch(function(err) {
				if (!ctx.root.isConnected || mySeq !== ctx.proxyFetchSeq) return null;
				ctx.proxyInFlight = false;
				ctx.state.proxyLoading = false;
				ctx.state.proxyError = err ? err.message : 'Ошибка вызова getProxyData';
				if (ctx.state.activeTab === 'proxy')
					updateProxyInPlace(ctx.contentEl, ctx.state.proxyData);
				return null;
			});
		}

		function fetchProxyRules(force) {
			if (!isClashMonitoringEnabled()) return Promise.resolve(ctx.state.proxyRulesData);
			if (ctx.proxyRulesInFlight && !force) return;
			ctx.proxyRulesInFlight = true;
			ctx.state.proxyRulesLoading = true;
			if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'rules' && canBackgroundRenderSubPanel())
				renderSubTabPanel();
			api.callGetProxyRules().then(function(res) {
				ctx.proxyRulesInFlight = false;
				ctx.state.proxyRulesLoading = false;
				if (!ctx.root.isConnected) return;
				ctx.state.proxyRulesData = res || { ok: false, rules: [], total: 0, error: 'Пустой ответ' };
				if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'rules' && canBackgroundRenderSubPanel())
					renderSubTabPanel();
			}).catch(function(err) {
				ctx.proxyRulesInFlight = false;
				ctx.state.proxyRulesLoading = false;
				if (!ctx.root.isConnected) return;
				ctx.state.proxyRulesData = { ok: false, rules: [], total: 0, error: err ? err.message : 'Ошибка загрузки правил' };
				if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'rules' && canBackgroundRenderSubPanel())
					renderSubTabPanel();
			});
		}

		function fetchProxyProviders(force) {
			if (!isClashMonitoringEnabled()) return Promise.resolve(ctx.state.proxyProvidersData);
			if (ctx.proxyProvidersInFlight && !force) return;
			ctx.proxyProvidersInFlight = true;
			ctx.state.proxyProvidersLoading = true;
			if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'providers' && canBackgroundRenderSubPanel())
				renderSubTabPanel();
			api.callGetProxyProviders().then(function(res) {
				ctx.proxyProvidersInFlight = false;
				ctx.state.proxyProvidersLoading = false;
				if (!ctx.root.isConnected) return;
				ctx.state.proxyProvidersData = res || { ok: false, error: 'Пустой ответ' };
				if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'providers' && canBackgroundRenderSubPanel())
					renderSubTabPanel();
			}).catch(function(err) {
				ctx.proxyProvidersInFlight = false;
				ctx.state.proxyProvidersLoading = false;
				if (!ctx.root.isConnected) return;
				ctx.state.proxyProvidersData = { ok: false, error: err ? err.message : 'Ошибка загрузки провайдеров' };
				if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'providers' && canBackgroundRenderSubPanel())
					renderSubTabPanel();
			});
		}

		function formatProxyLogSourceLabel(src) {
			var s = String(src || '');
			if (s === 'clash_api') return 'Clash API';
			if (s === 'logread') return 'logread';
			if (s === 'file') return 'лог-файл';
			return s || '—';
		}

		function getProxyLogLevelClass(lvl) {
			var l = String(lvl || '').toLowerCase();
			if (l === 'error' || l === 'err' || l === 'fatal' || l === 'panic') return 'lvl-error';
			if (l === 'warn' || l === 'warning') return 'lvl-warn';
			if (l === 'debug' || l === 'trace') return 'lvl-debug';
			return 'lvl-info';
		}

		function updateProxyLogsInPlace() {
			var subHost = getSubPanelHost();
			if (!subHost) return;
			var allRefreshBtn = subHost.querySelector('#sm-panel-logs-refresh-btn');
			if (allRefreshBtn) allRefreshBtn.disabled = !!(ctx.trubaPanelLogsInFlight || ctx.proxyLogsInFlight);
			var panel = subHost.querySelector('#sm-proxy-logs-panel');
			if (!panel) return;
			var coreRefreshBtn = panel.querySelector('#sm-proxy-logs-refresh-btn');
			if (coreRefreshBtn) {
				coreRefreshBtn.disabled = !!ctx.state.proxyLogsLoading;
				coreRefreshBtn.replaceChildren.apply(coreRefreshBtn, ctx.state.proxyLogsLoading
					? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Загрузка...']
					: [icons.svg('refresh', { class: 'obs-inline-icon' }), 'Обновить']);
			}
			var logBox = panel.querySelector('#sm-proxy-log-box');
			if (!logBox) return;

			var state = ctx.state || {};
			var d = state.proxyLogsData || null;
			var countBadge = panel.querySelector('#sm-proxy-logs-count');
			var srcBadge = panel.querySelector('#sm-proxy-logs-src');
			if (srcBadge) {
				srcBadge.className = 'obs-pill ' + (d && d.ok === false ? 'crit' : (d && d.source ? 'ok' : 'dim'));
				srcBadge.textContent = formatProxyLogSourceLabel(d && d.source);
			}

			var prevScroll = logBox.scrollTop || Number(state.proxyLogsScrollTop) || 0;
			logBox.innerHTML = '';

			if (state.proxyLogsLoading && !d) {
				if (countBadge) countBadge.textContent = '...';
				logBox.appendChild(E('div', { 'class': 'obs-px-empty' }, 'Загрузка логов Proxy-ядра (Clash API / logread)...'));
				return;
			}

			if (d && d.ok === false && d.error) {
				if (countBadge) countBadge.textContent = '0';
				logBox.appendChild(E('div', { 'class': 'xui-alert err' }, [
					E('div', {}, 'Не удалось получить логи: ' + String(d.error))
				]));
				return;
			}

			var lines = (d && Array.isArray(d.lines)) ? d.lines : [];
			var q = String(state.proxyLogsSearch || '').trim().toLowerCase();
			var filtered = lines.filter(function(ln) {
				if (!ln) return false;
				if (!q) return true;
				var hay = [ln.ts, ln.level, ln.payload].join(' ').toLowerCase();
				return hay.indexOf(q) >= 0;
			});

			if (countBadge)
				countBadge.textContent = q ? (filtered.length + ' / ' + lines.length) : String(lines.length);

			if (!filtered.length) {
				logBox.appendChild(E('div', { 'class': 'obs-px-empty' },
					lines.length ? 'Совпадений в логах нет — измените поисковый запрос или уровень важности.' : 'Нет записей для выбранного уровня.'));
				return;
			}

			filtered.forEach(function(ln) {
				var lvlCls = getProxyLogLevelClass(ln.level);
				var lvlPillCls = lvlCls === 'lvl-error' ? 'crit' : (lvlCls === 'lvl-warn' ? 'warn' : 'ok');
				var lvlText = String(ln.level || 'info').toUpperCase();
				logBox.appendChild(E('div', {
					'class': 'obs-px-log-line ' + lvlCls
				}, utils.notNull([
					ln.ts ? E('span', { 'class': 'sm-text-muted' }, String(ln.ts)) : null,
					E('span', { 'class': 'obs-pill ' + lvlPillCls }, lvlText),
					E('span', {}, String(ln.payload || ''))
				])));
			});

			if (prevScroll > 0) {
				logBox.scrollTop = prevScroll;
			}
		}

		function fetchProxyLogs(force) {
			if (!isClashMonitoringEnabled()) return Promise.resolve(ctx.state.proxyLogsData);
			if (ctx.proxyLogsInFlight && !force) return Promise.resolve(ctx.state.proxyLogsData);
			ctx.proxyLogsInFlight = true;
			ctx.state.proxyLogsLoading = true;
			var lvl = ctx.state.proxyLogsLevel || 'info';
			if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'logs')
				updateProxyLogsInPlace();
			return api.callGetProxyLogs(lvl, 150).then(function(res) {
				ctx.proxyLogsInFlight = false;
				ctx.state.proxyLogsLoading = false;
				if (!ctx.root.isConnected) return ctx.state.proxyLogsData;
				ctx.state.proxyLogsData = res || { ok: false, source: '', level: lvl, lines: [], error: 'Пустой ответ' };
				if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'logs')
					updateProxyLogsInPlace();
				return ctx.state.proxyLogsData;
			}).catch(function(err) {
				ctx.proxyLogsInFlight = false;
				ctx.state.proxyLogsLoading = false;
				if (!ctx.root.isConnected) return ctx.state.proxyLogsData;
				ctx.state.proxyLogsData = { ok: false, source: '', level: lvl, lines: [], error: err ? err.message : 'Ошибка загрузки логов' };
				if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'logs')
					updateProxyLogsInPlace();
				return ctx.state.proxyLogsData;
			});
		}

		function runTestDomain() {
			if (!isClashMonitoringEnabled()) {
				ui.addNotification(null, E('p', 'Мониторинг Clash API отключён'), 'info');
				return;
			}
			var target = String(ctx.state.proxyTestTarget || '').trim();
			var qtype = ctx.state.proxyTestQtype || 'A';
			if (!target) return;
			ctx.state.proxyTestLoading = true;
			if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'rules')
				renderSubTabPanel();
			api.callTestProxyDomain(target, qtype).then(function(res) {
				ctx.state.proxyTestLoading = false;
				if (!ctx.root.isConnected) return;
				ctx.state.proxyTestResult = res || { ok: false, target: target, qtype: qtype, error: 'Пустой ответ' };
				if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'rules')
					renderSubTabPanel();
			}).catch(function(err) {
				ctx.state.proxyTestLoading = false;
				if (!ctx.root.isConnected) return;
				ctx.state.proxyTestResult = { ok: false, target: target, qtype: qtype, error: err ? err.message : 'Ошибка проверки домена' };
				if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'rules')
					renderSubTabPanel();
			});
		}

		function openPanelLogs() {
			ctx.state.proxySubTab = 'logs';
			if (ctx.state.activeTab === 'proxy') {
				switchProxySubTab('logs');
				fetchPanelLogs(true);
			} else {
				ctx.switchTab('proxy');
			}
		}

		function notifyActionError(prefix, message) {
			var msgText = String(message || 'неизвестная ошибка');
			ctx.state.trubaLastActionError = {
				prefix: String(prefix || 'Ошибка операции'),
				message: msgText,
				at: Date.now()
			};
			if (ctx.state.activeTab === 'proxy')
				updateProxyTopbarInPlace(ctx.contentEl, ctx.state.proxyData);
			ui.addNotification(null, E('div', {}, [
				E('p', { 'style': 'margin:0 0 6px;' }, (prefix ? (prefix + ': ') : '') + msgText),
				E('button', {
					'type': 'button',
					'class': 'btn cbi-button',
					'style': 'margin-top:4px;',
					'click': function() { openPanelLogs(); }
				}, 'Открыть логи панели')
			]), 'danger');
		}

		function fetchPanelLogs(force) {
			if (!ctx.state.trubaAvailable || typeof truba_api.getPanelLogs !== 'function')
				return Promise.resolve(ctx.state.trubaPanelLogsData || null);
			if (ctx.trubaPanelLogsInFlight && !force)
				return Promise.resolve(ctx.state.trubaPanelLogsData || null);
			ctx.trubaPanelLogsInFlight = true;
			if (!ctx.state.trubaPanelLogsData) ctx.state.trubaPanelLogsLoading = true;
			if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'logs')
				updatePanelLogsInPlace();
			return truba_api.getPanelLogs(200, false).then(function(res) {
				ctx.trubaPanelLogsInFlight = false;
				ctx.state.trubaPanelLogsLoading = false;
				if (!ctx.root.isConnected) return res;
				if (!res || typeof res !== 'object') {
					ctx.state.trubaPanelLogsError = 'Пустой ответ getPanelLogs';
				} else if (res.ok === false) {
					ctx.state.trubaPanelLogsError = String(res.detail || res.error || res.message || 'Ошибка чтения логов панели');
					ctx.state.trubaPanelLogsData = res;
				} else {
					ctx.state.trubaPanelLogsData = res;
					ctx.state.trubaPanelLogsError = null;
				}
				if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'logs')
					updatePanelLogsInPlace();
				return res;
			}).catch(function(err) {
				ctx.trubaPanelLogsInFlight = false;
				ctx.state.trubaPanelLogsLoading = false;
				if (!ctx.root.isConnected) return null;
				ctx.state.trubaPanelLogsError = String((err && err.message) || err || 'Ошибка RPC getPanelLogs');
				if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'logs')
					updatePanelLogsInPlace();
				return null;
			});
		}

		function ensurePanelLogsTimer() {
			var shouldRun = !!(ctx.root.isConnected && ctx.state.activeTab === 'proxy' &&
				getProxySubTab() === 'logs' && ctx.state.trubaAvailable &&
				ctx.state.trubaPanelLogsAuto !== false);
			if (!shouldRun) {
				stopPanelLogsTimer();
				return;
			}
			if (_panelLogsTimer) return;
			_panelLogsTimer = setInterval(function() {
				if (!ctx.root.isConnected || ctx.state.activeTab !== 'proxy' ||
					getProxySubTab() !== 'logs' || ctx.state.trubaPanelLogsAuto === false) {
					stopPanelLogsTimer();
					return;
				}
				fetchPanelLogs(false);
				if (!ctx.state.proxyLogsPaused) fetchProxyLogs(false);
			}, 3000);
		}

		function renderActionBtnState(btn) {
			setActionBtnBusy(btn, true);
		}

		function restoreActionBtnState(btn) {
			setActionBtnBusy(btn, false);
		}

		function runProxyAction(op, opts) {
			opts = opts || {};
			if (ctx.state.trubaActionBusy) {
				if (typeof opts.onError === 'function') {
					try { opts.onError(new Error('Операция уже выполняется')); } catch (_) {}
				}
				return Promise.resolve({ ok: false, error: 'Операция уже выполняется' });
			}

			var normOp = String(op || 'apply').toLowerCase();
			var defaultInit = normOp === 'apply' ? 'Компиляция...'
				: ((normOp === 'stop' || normOp === 'stop-proxy') ? 'Остановка прокси...'
					: (normOp === 'restore' || normOp === 'restore-native') ? 'Восстановление прямого WAN...'
						: 'Перезапуск ядра...');
			var initText = String(opts.initialMessage || defaultInit);
			var btnEl = opts.btnEl || null;

			ctx.state.trubaActionBusy = true;
			ctx.state.trubaActionOp = normOp;
			ctx.state.trubaActionStage = normOp;
			ctx.state.trubaActionText = initText;
			ctx.state.trubaActionProgress = 0;
			ctx.state.trubaLastActionError = null;
			ctx.state.trubaApplying = (normOp === 'apply' || normOp === 'restart');
			ctx.state.trubaApplyStep = ctx.state.trubaApplying ? initText : '';
			ctx.state.trubaStopping = (normOp === 'stop' || normOp === 'stop-proxy' || normOp === 'restore' || normOp === 'restore-native');

			renderActionBtnState(btnEl);
			if (ctx.state.activeTab === 'proxy')
				updateProxyTopbarInPlace(ctx.contentEl, ctx.state.proxyData);

			var prep = (typeof opts.beforeRun === 'function') ? Promise.resolve().then(opts.beforeRun) : Promise.resolve();
			return prep.then(function() {
				return truba_api.runTrackedAction(op, {
					params: opts.params,
					fallbackFn: opts.fallbackFn,
					initialMessage: initText,
					onProgress: function(prog) {
						if (!ctx.root.isConnected || !prog) return;
						var msg = String(prog.message || prog.step || '').trim();
						if (msg) {
							ctx.state.trubaActionText = msg;
							if (ctx.state.trubaApplying) ctx.state.trubaApplyStep = msg;
						}
						if (prog.stage) ctx.state.trubaActionStage = String(prog.stage);
						if (prog.progress != null && isFinite(Number(prog.progress)))
							ctx.state.trubaActionProgress = Number(prog.progress);
						renderActionBtnState(btnEl);
						if (ctx.state.activeTab === 'proxy')
							updateProxyTopbarInPlace(ctx.contentEl, ctx.state.proxyData);
						if (typeof opts.onProgress === 'function') {
							try { opts.onProgress(prog); } catch (_) {}
						}
					}
				});
			}).then(function(res) {
				ctx.state.trubaActionBusy = false;
				ctx.state.trubaActionOp = '';
				ctx.state.trubaActionStage = '';
				ctx.state.trubaActionText = '';
				ctx.state.trubaActionProgress = 0;
				ctx.state.trubaApplying = false;
				ctx.state.trubaApplyStep = '';
				ctx.state.trubaStopping = false;

				if (!ctx.root.isConnected) return res;
				restoreActionBtnState(btnEl);

				var actionFailed = (!res || res.ok === false);
				if (actionFailed) {
					var errMsg = (res && (res.detail || res.error || (res.errors && res.errors[0]) || res.message)) || 'Операция завершилась с ошибкой';
					var errPrefix = opts.errorPrefix || (normOp === 'apply' ? 'Ошибка применения конфигурации'
						: (normOp === 'stop' || normOp === 'stop-proxy') ? 'Ошибка остановки прокси'
							: (normOp === 'restore' || normOp === 'restore-native') ? 'Ошибка восстановления WAN'
								: 'Ошибка перезапуска прокси');
					notifyActionError(errPrefix, errMsg);
				} else {
					ctx.state.trubaLastActionError = null;
					if (!opts.silentSuccess) {
						var okMsg = opts.successMessage || (normOp === 'apply' ? 'Конфигурация прокси применена и запущена!'
							: (normOp === 'stop' || normOp === 'stop-proxy') ? 'Прокси остановлен, восстановлен прямой WAN'
								: (normOp === 'restore' || normOp === 'restore-native') ? 'Прямой доступ в WAN восстановлен'
									: 'Прокси-ядро перезапущено');
						var okType = opts.successType || ((normOp === 'stop' || normOp === 'stop-proxy' || normOp === 'restore' || normOp === 'restore-native') ? 'warning' : 'info');
						ui.addNotification(null, E('p', okMsg), okType);
					}
				}
				fetchTrubaStatus(true);
				fetchTrubaConfig(true);
				fetchProxyData(true);
				if (getProxySubTab() === 'schedules') fetchScheduleStatus(true);
				if (getProxySubTab() === 'logs') fetchPanelLogs(true);
				updateProxyTopbarInPlace(ctx.contentEl, ctx.state.proxyData);
				if (actionFailed) {
					if (typeof opts.onError === 'function') {
						try { opts.onError(res || { ok: false, error: errMsg }); } catch (_) {}
					}
				} else if (typeof opts.onSuccess === 'function') {
					try { opts.onSuccess(res); } catch (_) {}
				}
				return res;
			}).catch(function(err) {
				ctx.state.trubaActionBusy = false;
				ctx.state.trubaActionOp = '';
				ctx.state.trubaActionStage = '';
				ctx.state.trubaActionText = '';
				ctx.state.trubaActionProgress = 0;
				ctx.state.trubaApplying = false;
				ctx.state.trubaApplyStep = '';
				ctx.state.trubaStopping = false;

				if (!ctx.root.isConnected) return { ok: false, error: err ? err.message : '' };
				restoreActionBtnState(btnEl);
				var errMsg = (err && (err.detail || err.message)) || 'неизвестная ошибка';
				var errPrefix = opts.errorPrefix || 'Ошибка выполнения операции';
				notifyActionError(errPrefix, errMsg);
				if (getProxySubTab() === 'logs') fetchPanelLogs(true);
				updateProxyTopbarInPlace(ctx.contentEl, ctx.state.proxyData);
				if (typeof opts.onError === 'function') {
					try { opts.onError(err); } catch (_) {}
				}
				return { ok: false, error: errMsg };
			});
		}

		var panelHelpers = {
			fetchProxyRules: fetchProxyRules,
			fetchProxyProviders: fetchProxyProviders,
			fetchProxyLogs: fetchProxyLogs,
			fetchProxyData: fetchProxyData,
			runTestDomain: runTestDomain,
			runProxyDelayTest: function(targetName) { return runProxyDelayTest(targetName); },
			renderSubTabPanel: renderSubTabPanel,
			fetchTrubaStatus: fetchTrubaStatus,
			fetchTrubaConfig: fetchTrubaConfig,
			fetchTrubaCatalog: fetchTrubaCatalog,
			fetchScheduleStatus: fetchScheduleStatus,
			fetchDiagnostics: fetchDiagnostics,
			retryTrubaDetection: function() {
				return probeTrubaAvailable(true).then(function() {
					if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'settings')
						renderSubTabPanel();
				});
			},
			isClashMonitoringEnabled: isClashMonitoringEnabled,
			isFormControlFocused: isFormControlFocused,
			setActionBtnBusy: setActionBtnBusy,
			switchProxySubTab: function(id) { switchProxySubTab(id); },
			runProxyAction: runProxyAction,
			openPanelLogs: openPanelLogs,
			notifyActionError: notifyActionError,
			fetchPanelLogs: fetchPanelLogs,
			copyProxyLogs: copyProxyLogs
		};

		function getSubTabDefs() {
			return [
				{ id: 'overview', label: 'Состояние' },
				{ id: 'outbounds', label: 'Узлы и подписки' },
				{ id: 'routing', label: 'Маршруты' },
				{ id: 'schedules', label: 'Расписания' },
				{ id: 'dns', label: 'Proxy DNS' },
				{ id: 'diagnostics', label: 'Диагностика' },
				{ id: 'logs', label: 'Журнал' },
				{ id: 'settings', label: 'Параметры ядра' }
			];
		}

		function getSubTabsSig() {
			return 'proxy-8-tabs-v2';
		}

		function syncLogsSubTabErrorBadge(scopeNode) {
			var rootNode = (scopeNode && scopeNode.querySelector) ? scopeNode : ctx.contentEl;
			var proxyRoot = (rootNode && rootNode.id === 'sm-proxy-root') ? rootNode : (rootNode ? rootNode.querySelector('#sm-proxy-root') : null);
			if (!proxyRoot) return;
			var logsBtn = proxyRoot.querySelector('#sm-proxy-subtab-logs');
			if (!logsBtn) return;
			var lastErr = ctx.state.trubaLastActionError;
			var hasErr = !!(lastErr && lastErr.message);
			var existing = logsBtn.querySelector('[data-proxy-logs-err-badge="1"]');
			if (hasErr) {
				var errTxt = (lastErr.prefix ? (lastErr.prefix + ': ') : '') + lastErr.message;
				if (!existing) {
					logsBtn.appendChild(E('span', {
						'data-proxy-logs-err-badge': '1',
						'class': 'xui-tag block',
						'style': 'padding:0 5px;min-height:16px;font-size:10px;line-height:16px;',
						'aria-label': 'Есть ошибка последней операции'
					}, 'ERR'));
				}
				logsBtn.setAttribute('title', 'Журнал — ошибка: ' + errTxt);
			} else {
				if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
				logsBtn.removeAttribute('title');
			}
		}

		function rebuildSubTabsBar(scopeNode, force) {
			var rootNode = (scopeNode && scopeNode.querySelector) ? scopeNode : ctx.contentEl;
			var proxyRoot = (rootNode && rootNode.id === 'sm-proxy-root') ? rootNode : (rootNode ? rootNode.querySelector('#sm-proxy-root') : null);
			if (!proxyRoot) return;
			var barHost = proxyRoot.querySelector('#sm-proxy-subtabs');
			if (!barHost) return;
			var sig = getSubTabsSig();
			if (!force && barHost.getAttribute('data-subtabs-sig') === sig && barHost.childNodes.length > 0) {
				syncLogsSubTabErrorBadge(proxyRoot);
				return;
			}
			barHost.setAttribute('data-subtabs-sig', sig);
			barHost.innerHTML = '';
			var defs = getSubTabDefs();
			var curSub = getProxySubTab();
			defs.forEach(function(st) {
				if (st.sep) {
					barHost.appendChild(E('span', { 'class': 'obs-px-divider', 'aria-hidden': 'true' }));
					barHost.appendChild(E('span', {
						'class': 'obs-pill dim',
						'title': 'Разделы оркестратора truba-proxy (активны в режиме Managed)'
					}, st.label));
					return;
				}
				var active = curSub === st.id;
				barHost.appendChild(E('button', {
					'type': 'button',
					'id': 'sm-proxy-subtab-' + st.id,
					'role': 'tab',
					'data-proxy-subtab': st.id,
					'data-focus-key': 'proxy-subtab-' + st.id,
					'data-managed-only': st.managedOnly ? '1' : null,
					'class': 'xui-subtab' + (active ? ' active' : ''),
					'aria-selected': active ? 'true' : 'false',
					'aria-controls': 'sm-proxy-subpanel-wrap',
					'tabindex': active ? '0' : '-1',
					'title': st.managedOnly ? 'Раздел оркестратора truba-proxy (режим Managed)' : null,
					'click': function() { switchProxySubTab(st.id, proxyRoot); },
					'keydown': function(ev) {
						var tabs = Array.prototype.slice.call(barHost.querySelectorAll('[role="tab"]'));
						var currentIdx = tabs.indexOf(ev.currentTarget);
						var nextIdx = currentIdx;
						if (ev.key === 'ArrowRight') nextIdx = (currentIdx + 1) % tabs.length;
						else if (ev.key === 'ArrowLeft') nextIdx = (currentIdx - 1 + tabs.length) % tabs.length;
						else if (ev.key === 'Home') nextIdx = 0;
						else if (ev.key === 'End') nextIdx = tabs.length - 1;
						else return;
						ev.preventDefault();
						var nextTab = tabs[nextIdx];
						if (!nextTab) return;
						switchProxySubTab(nextTab.getAttribute('data-proxy-subtab'), proxyRoot);
						nextTab.focus({ preventScroll: true });
					}
				}, st.label));
			});
			syncLogsSubTabErrorBadge(proxyRoot);
			ui_kit.attachScrollFadeFallback(barHost);
		}

		function probeTrubaAvailable(force) {
			if (ctx.trubaProbeInFlight) return Promise.resolve(!!ctx.state.trubaAvailable);
			ctx.trubaProbeInFlight = true;
			return truba_api.detectAvailable(!!force).then(function(avail) {
				ctx.trubaProbeInFlight = false;
				if (!ctx.root.isConnected) return !!avail;
				var changed = (ctx.state.trubaAvailable !== avail);
				ctx.state.trubaAvailable = !!avail;
				if (avail) {
					if (_trubaProbeRetryTimer) {
						clearTimeout(_trubaProbeRetryTimer);
						_trubaProbeRetryTimer = null;
					}
					ctx.state.trubaStatus = truba_api.getLastStatus();
					if (!ctx.state.trubaConfig && !ctx.state.trubaConfigLoading)
						fetchTrubaConfig(false);
					if (!ctx.state.trubaCatalog && !ctx.state.trubaCatalogLoading)
						fetchTrubaCatalog(false);
					if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'diagnostics' && !ctx.state.trubaDiagData && !ctx.state.trubaDiagLoading)
						fetchDiagnostics(true, false);
				} else if (!_trubaProbeRetryTimer && ctx.state.activeTab === 'proxy') {
					_trubaProbeRetryTimer = setTimeout(function() {
						_trubaProbeRetryTimer = null;
						if (ctx.root.isConnected && ctx.state.activeTab === 'proxy' && !ctx.state.trubaAvailable)
							probeTrubaAvailable(false);
					}, 10000);
				}
				if (changed && ctx.state.activeTab === 'proxy') {
					rebuildSubTabsBar(ctx.contentEl, true);
					updateProxyInPlace(ctx.contentEl, ctx.state.proxyData);
				}
				return !!avail;
			}).catch(function() {
				ctx.trubaProbeInFlight = false;
				return false;
			});
		}

		function fetchTrubaStatus(force) {
			if (ctx.state.trubaStatusLoading && !force) return;
			ctx.state.trubaStatusLoading = true;
			var hadStatus = !!ctx.state.trubaStatus;
			truba_api.getStatus().then(function(res) {
				ctx.state.trubaStatusLoading = false;
				if (!ctx.root.isConnected) return;
				if (res && res.ok === true) {
					ctx.state.trubaAvailable = true;
					ctx.state.trubaStatus = res;
					var ruRule = ctx.contentEl.querySelector('.obs-ru-direct');
					if (ruRule && ruRule.syncStatus) ruRule.syncStatus(res);
				}
				if (ctx.state.activeTab === 'proxy') {
					rebuildSubTabsBar(ctx.contentEl, false);
					updateProxyTopbarInPlace(ctx.contentEl, ctx.state.proxyData);
					if (getProxySubTab() === 'settings' && !hadStatus && canBackgroundRenderSubPanel({ allowInteractive: true }))
						renderSubTabPanel();
					else if (getProxySubTab() === 'schedules' && canBackgroundRenderSubPanel())
						fetchScheduleStatus(false);
				}
			}).catch(function() {
				ctx.state.trubaStatusLoading = false;
			});
		}

		function fetchScheduleStatus(force) {
			if (!ctx.state.trubaAvailable || typeof truba_api.getScheduleStatus !== 'function')
				return Promise.resolve(ctx.state.trubaScheduleStatus || null);
			if (ctx.state.trubaScheduleStatusLoading && !force)
				return Promise.resolve(ctx.state.trubaScheduleStatus || null);
			ctx.state.trubaScheduleStatusLoading = true;
			return truba_api.getScheduleStatus().then(function(res) {
				ctx.state.trubaScheduleStatusLoading = false;
				ctx.state.trubaScheduleStatusAttempted = true;
				if (!ctx.root.isConnected) return res;
				if (res && typeof res === 'object') {
					ctx.state.trubaScheduleStatus = res;
				}
				if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'schedules' && canBackgroundRenderSubPanel()) {
					renderSubTabPanel();
				}
				return res;
			}).catch(function() {
				ctx.state.trubaScheduleStatusLoading = false;
				ctx.state.trubaScheduleStatusAttempted = true;
				return null;
			});
		}

		function fetchDiagnostics(liveProbes, force) {
			if (!ctx.state.trubaAvailable || typeof truba_api.runDiagnostics !== 'function')
				return Promise.resolve(ctx.state.trubaDiagData || null);
			if (ctx.state.trubaDiagLoading && !force)
				return Promise.resolve(ctx.state.trubaDiagData || null);
			var reqId = (Number(ctx.state.trubaDiagRequestId) || 0) + 1;
			ctx.state.trubaDiagRequestId = reqId;
			ctx.state.trubaDiagLoading = true;
			ctx.state.trubaDiagError = '';
			if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'diagnostics')
				renderSubTabPanel();
			return truba_api.runDiagnostics(liveProbes !== false).then(function(res) {
				if (reqId !== ctx.state.trubaDiagRequestId) return null;
				ctx.state.trubaDiagLoading = false;
				if (!ctx.root.isConnected) return res;
				if (!res || typeof res !== 'object' || res.ok === false) {
					ctx.state.trubaDiagError = String((res && (res.detail || res.error || res.message)) || 'Не удалось выполнить диагностику');
				} else {
					ctx.state.trubaDiagData = res;
					ctx.state.trubaDiagError = '';
				}
				if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'diagnostics')
					renderSubTabPanel();
				return res;
			}).catch(function(err) {
				if (reqId !== ctx.state.trubaDiagRequestId) return null;
				ctx.state.trubaDiagLoading = false;
				if (!ctx.root.isConnected) return null;
				ctx.state.trubaDiagError = String((err && (err.detail || err.message)) || err || 'Ошибка RPC runDiagnostics');
				if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'diagnostics')
					renderSubTabPanel();
				return null;
			});
		}

		function fetchTrubaConfig(force, opts) {
			opts = opts || {};
			if (ctx.state.trubaConfigLoading && !force)
				return ctx.state.trubaConfigPromise || Promise.resolve(ctx.state.trubaConfig);
			var hadConfig = !!ctx.state.trubaConfig;
			var requestId = (Number(ctx.state.trubaConfigRequestId) || 0) + 1;
			ctx.state.trubaConfigRequestId = requestId;
			ctx.state.trubaConfigLoading = true;
			var requestPromise = Promise.resolve().then(function() {
				return truba_api.getConfig();
			}).then(function(res) {
				if (requestId !== ctx.state.trubaConfigRequestId) return null;
				ctx.state.trubaConfigLoading = false;
				if (!ctx.root.isConnected) return res;
				if (!res || typeof res !== 'object' || Array.isArray(res) || res.ok === false) {
					var responseErr = String((res && (res.error || res.message)) || 'Пустой или некорректный ответ getConfig');
					ctx.state.trubaConfigError = responseErr;
					ui.addNotification(null, E('p', 'Не удалось обновить конфигурацию truba-proxy: ' + responseErr), 'danger');
				} else {
					ctx.state.trubaConfig = res;
					ctx.state.trubaConfigError = null;
					ctx.state.trubaConfigSeq = (Number(ctx.state.trubaConfigSeq) || 0) + 1;
				}
				if (ctx.state.activeTab === 'proxy') {
					rebuildSubTabsBar(ctx.contentEl, false);
					updateProxyTopbarInPlace(ctx.contentEl, ctx.state.proxyData);
					var curSub = getProxySubTab();
					if (curSub === 'overview') {
						if (ctx.state.proxyData) updateProxyInPlace(ctx.contentEl, ctx.state.proxyData);
					} else if (curSub !== 'logs') {
						var subHost = getSubPanelHost();
						var forceNow = !!opts.forceRender || (!!force && (!isInteractiveFormSubTab(curSub) || !isFormControlFocused(subHost)));
						if (forceNow) {
							ctx.state._proxySubpanelRenderDeferred = false;
							renderSubTabPanel();
						} else if (canBackgroundRenderSubPanel({ allowInteractive: !hadConfig })) {
							ctx.state._proxySubpanelRenderDeferred = false;
							renderSubTabPanel();
						}
					} else if (curSub === 'logs') {
						if (!hadConfig) {
							renderSubTabPanel();
						} else if (ctx.state.trubaConfig && ctx.state.trubaConfig.global && !ctx.state.trubaCoreLogLevelDirty) {
							var syncedLvl = String(ctx.state.trubaConfig.global.log_level || 'warn').toLowerCase();
							ctx.state.trubaCoreLogLevelDraft = syncedLvl;
							var logsHost = getSubPanelHost();
							var lvlSel = logsHost && logsHost.querySelector('#sm-proxy-core-log-level');
							if (lvlSel && document.activeElement !== lvlSel) {
								lvlSel.value = syncedLvl;
								var lvlTag = logsHost.querySelector('#sm-proxy-core-log-level-status');
								if (lvlTag) {
									lvlTag.className = 'xui-tag muted';
									lvlTag.textContent = 'Применено: ' + syncedLvl;
								}
							}
						}
					}
				}
				return res;
			}).catch(function(err) {
				if (requestId !== ctx.state.trubaConfigRequestId) return null;
				ctx.state.trubaConfigLoading = false;
				var errText = String((err && err.message) || err || 'Ошибка вызова getConfig');
				ctx.state.trubaConfigError = errText;
				if (ctx.root.isConnected)
					ui.addNotification(null, E('p', 'Ошибка обновления конфигурации truba-proxy: ' + errText), 'danger');
				return { ok: false, error: errText };
			});
			ctx.state.trubaConfigPromise = requestPromise;
			return requestPromise;
		}

		function fetchTrubaCatalog(force) {
			if (ctx.state.trubaCatalogLoading && !force) return;
			ctx.state.trubaCatalogLoading = true;
			truba_api.getRulesetCatalog().then(function(res) {
				ctx.state.trubaCatalogLoading = false;
				if (!ctx.root.isConnected) return;
				if (res && typeof res === 'object') {
					ctx.state.trubaCatalog = res;
					if (res.statuses && typeof res.statuses === 'object')
						ctx.state.trubaRulesetStatuses = Object.assign({}, ctx.state.trubaRulesetStatuses || {}, res.statuses);
					if (res.custom_statuses && typeof res.custom_statuses === 'object')
						ctx.state.trubaCustomRulesetStatuses = Object.assign({}, ctx.state.trubaCustomRulesetStatuses || {}, res.custom_statuses);
				}
				if (ctx.state.activeTab === 'proxy') {
					var curSub = getProxySubTab();
					if (curSub === 'routing' && canBackgroundRenderSubPanel())
						renderSubTabPanel();
					else if (curSub === 'overview' && ctx.state.proxyData)
						updateProxyInPlace(ctx.contentEl, ctx.state.proxyData);
				}
			}).catch(function() {
				ctx.state.trubaCatalogLoading = false;
			});
		}

		function injectTrubaTestActions(rulesPanelNode) {
			if (!ctx.state.trubaAvailable || !rulesPanelNode) return;
			var res = ctx.state.proxyTestResult;
			if (!res || ctx.state.proxyTestLoading || !res.target) return;
			var host = rulesPanelNode.querySelector('#sm-proxy-test-result-host');
			if (!host) return;
			var targetStr = String(res.target || '').trim();
			if (!targetStr) return;

			var cfg = ctx.state.trubaConfig || {};
			var sections = Array.isArray(cfg.sections) ? cfg.sections : [];
			var curSecId = ctx.state.trubaQuickAddSecId || (sections.length ? (sections[0].id || sections[0]['.name']) : '');

			var secSel = sections.length ? E('select', {
				'class': 'obs-inp'
			}, sections.map(function(s) {
				var sid = s.id || s['.name'];
				return E('option', {
					'value': sid,
					'selected': sid === curSecId ? 'selected' : null
				}, 'Секция: ' + (s.name || sid));
			})) : null;

			if (secSel) {
				secSel.addEventListener('change', function() {
					ctx.state.trubaQuickAddSecId = secSel.value;
				});
			}

			var addToSecBtn = E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'disabled': !sections.length ? 'disabled' : null,
				'title': sections.length ? ('Добавить ' + targetStr + ' в выбранную секцию truba-proxy') : 'Сначала создайте секцию во вкладке «Секции и порты»',
				'click': function() {
					var sid = (secSel && secSel.value) || curSecId;
					if (!sid) return;
					truba_api.quickAddDomain(targetStr, 'section', sid).then(function(r) {
						if (r && r.ok === false) {
							ui.addNotification(null, E('p', 'Ошибка добавления в секцию: ' + (r.error || '')), 'danger');
							return;
						}
						ui.addNotification(null, E('p', 'Домен/IP «' + targetStr + '» добавлен в секцию'), 'info');
						fetchTrubaConfig(true);
					}).catch(function(err) {
						ui.addNotification(null, E('p', 'Ошибка quickAddDomain: ' + (err ? err.message : '')), 'danger');
					});
				}
			}, [icons.svg('plus', { class: 'obs-inline-icon' }), 'В секцию']);

			var addToDirectBtn = E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'title': 'Добавить ' + targetStr + ' в исключения (Direct)',
				'click': function() {
					var sid = (secSel && secSel.value) || curSecId || '';
					truba_api.quickAddDomain(targetStr, 'direct', sid).then(function(r) {
						if (r && r.ok === false) {
							ui.addNotification(null, E('p', 'Ошибка добавления в Direct: ' + (r.error || '')), 'danger');
							return;
						}
						ui.addNotification(null, E('p', 'Домен/IP «' + targetStr + '» добавлен в Direct (исключения)'), 'info');
						fetchTrubaConfig(true);
					}).catch(function(err) {
						ui.addNotification(null, E('p', 'Ошибка quickAddDomain: ' + (err ? err.message : '')), 'danger');
					});
				}
			}, [icons.svg('plus', { class: 'obs-inline-icon' }), 'В Direct']);

			host.appendChild(E('div', { 'class': 'obs-px-banner' }, [
				E('strong', { 'class': 'obs-px-topbar-main' }, 'Быстрое правило truba-proxy для ' + targetStr + ':'),
				E('div', { 'class': 'obs-px-filter-chips' }, utils.notNull([
					secSel,
					addToSecBtn,
					addToDirectBtn
				]))
			]));
		}

		function normalizePanelLogLevel(raw) {
			var s = String(raw || 'info').trim().toUpperCase();
			if (s === 'OK' || s === 'SUCCESS' || s === 'DONE') return 'OK';
			if (s === 'WARN' || s === 'WARNING') return 'WARN';
			if (s === 'ERR' || s === 'ERROR' || s === 'CRIT' || s === 'FATAL' || s === 'FAIL') return 'ERR';
			return 'INFO';
		}

		function formatPanelLogTs(raw) {
			if (raw == null || raw === '') return '—';
			if (typeof raw === 'number' || /^\d+(?:\.\d+)?$/.test(String(raw).trim())) {
				var n = Number(raw);
				var ms = n < 1000000000000 ? n * 1000 : n;
				var d = new Date(ms);
				if (isFinite(d.getTime())) {
					var p = function(x) { return x < 10 ? '0' + x : String(x); };
					return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
				}
			}
			var s = String(raw).trim();
			var m = s.match(/(\d{2}:\d{2}:\d{2})/);
			return m ? m[1] : s;
		}

		function normalizePanelLogEntry(item, idx) {
			if (typeof item === 'string') {
				var trimmed = item.trim();
				if (trimmed.charAt(0) === '{') {
					try {
						var parsed = JSON.parse(trimmed);
						if (parsed && typeof parsed === 'object') item = parsed;
					} catch (_) {}
				}
			}
			if (!item || typeof item !== 'object') {
				var txt = String(item == null ? '' : item);
				var infLvl = /\b(err|error|fatal|fail)\b/i.test(txt) ? 'ERR' : (/\b(warn|warning)\b/i.test(txt) ? 'WARN' : 'INFO');
				return {
					key: 'str_' + idx,
					ts: '',
					level: infLvl,
					op: 'log',
					stage: '',
					message: txt,
					detail: ''
				};
			}
			var ts = item.ts || item.time || item.timestamp || item.at || '';
			var level = normalizePanelLogLevel(item.level || item.lvl || item.severity || (item.ok === false ? 'ERR' : (item.ok === true ? 'OK' : 'INFO')));
			var op = String(item.op || item.stage || item.category || item.action || 'panel').trim();
			var message = String(item.message || item.msg || item.text || item.step || '').trim();
			var detailRaw = item.detail != null ? item.detail : (item.details != null ? item.details : (item.stderr || ''));
			var detail = (typeof detailRaw === 'string') ? detailRaw : (detailRaw ? JSON.stringify(detailRaw, null, 2) : '');
			return {
				key: String(item.id || (String(ts) + '|' + op + '|' + idx)),
				ts: formatPanelLogTs(ts),
				rawTs: String(ts || ''),
				level: level,
				op: op,
				stage: String(item.stage || '').trim(),
				message: message,
				detail: String(detail || '').trim()
			};
		}

		function copyLogsToClipboard(text, label) {
			var str = String(text || '');
			if (!str) {
				ui.addNotification(null, E('p', 'Нет записей для копирования'), 'info');
				return;
			}
			var done = function() {
				ui.addNotification(null, E('p', (label || 'Логи') + ' скопированы в буфер обмена'), 'info');
			};
			if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
				navigator.clipboard.writeText(str).then(done).catch(function() {
					fallbackCopyText(str, done);
				});
			} else {
				fallbackCopyText(str, done);
			}
		}

		function fallbackCopyText(str, onDone) {
			try {
				var ta = document.createElement('textarea');
				ta.value = str;
				ta.setAttribute('readonly', 'readonly');
				ta.style.position = 'fixed';
				ta.style.left = '-9999px';
				document.body.appendChild(ta);
				ta.select();
				document.execCommand('copy');
				document.body.removeChild(ta);
				if (typeof onDone === 'function') onDone();
			} catch (_) {
				ui.addNotification(null, E('p', 'Не удалось скопировать в буфер обмена'), 'warning');
			}
		}

		function getPanelLogCategory(entry) {
			var op = String((entry && entry.op) || '').toLowerCase();
			if (op === 'update-subs') return 'subs';
			if (op === 'install-engine' || op === 'check-engine-updates') return 'engine';
			if (op === 'update-geo' || op === 'update-rulesets' || op === 'update-all') return 'geo';
			if (op === 'config') return 'config';
			if (op === 'dns' || op === 'test-dns') return 'dns';
			if (op === 'apply' || op === 'restart' || op === 'stop' || op === 'restore' || op === 'apply-net' || op === 'stop-net' || op === 'compile' || op === 'sync-fw4') return 'apply';
			return '';
		}

		function getFilteredPanelLogsState() {
			var state = ctx.state;
			var data = state.trubaPanelLogsData || {};
			var rawLogs = Array.isArray(data.logs) ? data.logs
				: (Array.isArray(data.entries) ? data.entries
					: (Array.isArray(data.panel_logs) ? data.panel_logs
						: (Array.isArray(data.items) ? data.items : [])));
			var entries = rawLogs.map(normalizePanelLogEntry);
			var lvlFilter = String(state.trubaPanelLogsLevel || 'all').toLowerCase();
			var catFilter = String(state.trubaPanelLogsCat || 'all').toLowerCase();
			var q = String(state.trubaPanelLogsSearch || '').trim().toLowerCase();
			var viewMode = state.trubaPanelLogsView || 'both';

			var filteredEntries = entries.filter(function(e) {
				if (lvlFilter !== 'all' && e.level.toLowerCase() !== lvlFilter) return false;
				if (catFilter !== 'all' && getPanelLogCategory(e) !== catFilter) return false;
				if (!q) return true;
				return [e.ts, e.level, e.op, e.stage, e.message, e.detail].join(' ').toLowerCase().indexOf(q) >= 0;
			});

			return {
				entries: entries,
				lvlFilter: lvlFilter,
				catFilter: catFilter,
				q: q,
				viewMode: viewMode,
				filteredEntries: filteredEntries
			};
		}

		function getFilteredProxyLogLines() {
			var data = ctx.state.proxyLogsData || {};
			var lines = Array.isArray(data.lines) ? data.lines : [];
			var q = String(ctx.state.proxyLogsSearch || '').trim().toLowerCase();
			if (!q) return lines;
			return lines.filter(function(line) {
				return line && [line.ts, line.level, line.payload].join(' ').toLowerCase().indexOf(q) >= 0;
			});
		}

		function formatProxyLogLines(lines) {
			return lines.map(function(line) {
				return '[' + (line.ts || '—') + '] [' + String(line.level || 'info').toUpperCase() + '] ' + String(line.payload || '');
			}).join('\n');
		}

		function copyProxyLogs() {
			copyLogsToClipboard(formatProxyLogLines(getFilteredProxyLogLines()), 'Логи ядра');
		}

		function buildPanelLogsListNode(st) {
			var state = ctx.state;
			if (state.trubaPanelLogsLoading && !st.entries.length) {
				return E('div', { 'class': 'xui-empty' }, 'Загрузка журнала операций панели...');
			}
			if (!st.filteredEntries.length) {
				return E('div', { 'class': 'xui-empty' }, st.entries.length
					? 'Нет записей, соответствующих фильтру.'
					: 'Журнал операций панели пуст. Запустите «Применить», «Остановить» или «Перезапустить», чтобы увидеть пошаговый трассинг.');
			}
			var rows = st.filteredEntries.slice().reverse().map(function(entry) {
				var lvlCls = entry.level === 'OK' ? 'direct'
					: (entry.level === 'WARN' ? 'warn'
						: (entry.level === 'ERR' ? 'block' : 'net'));
				var hasDetail = !!entry.detail;
				var hasStage = !!(entry.stage && entry.stage !== entry.op);
				var opLabel = hasStage ? (entry.op + ' · ' + entry.stage) : entry.op;
				var isOpen = (entry.level === 'ERR') ? (state.trubaPanelLogsExpanded[entry.key] !== false) : !!state.trubaPanelLogsExpanded[entry.key];
				var detailPre = hasDetail ? E('pre', {
					'class': 'obs-mono obs-px-code-block',
					'hidden': isOpen ? null : 'hidden',
					'style': 'margin:6px 0 0;max-height:240px;overflow:auto;white-space:pre-wrap;word-break:break-word;font-size:var(--xui-text-xs);'
				}, entry.detail) : null;
				var toggleBtn = hasDetail ? E('button', {
					'type': 'button',
					'class': 'xui-btn sm ghost',
					'aria-expanded': isOpen ? 'true' : 'false',
					'click': function() {
						var next = !state.trubaPanelLogsExpanded[entry.key];
						state.trubaPanelLogsExpanded[entry.key] = next;
						if (detailPre) detailPre.hidden = !next;
						toggleBtn.setAttribute('aria-expanded', next ? 'true' : 'false');
						toggleBtn.textContent = next ? 'Скрыть детали ▴' : 'Детали ▾';
					}
				}, isOpen ? 'Скрыть детали ▴' : 'Детали ▾') : null;
				var copyEntryBtn = hasDetail ? E('button', {
					'type': 'button',
					'class': 'xui-btn sm ghost',
					'title': 'Скопировать запись',
					'aria-label': 'Скопировать запись журнала',
					'click': function() {
						var head = '[' + (entry.ts || '—') + '] [' + entry.level + '] '
							+ '[' + (entry.op || 'panel') + (hasStage ? ('/' + entry.stage) : '') + '] '
							+ (entry.message || '');
						copyLogsToClipboard(head + (entry.detail ? ('\n' + entry.detail) : ''), 'Запись журнала');
					}
				}, [icons.svg('copy', { size: 12, class: 'obs-inline-icon' })]) : null;

				return E('div', {
					'style': 'padding:8px 10px;border-bottom:1px solid var(--obs-line);display:flex;flex-direction:column;gap:4px;'
				}, utils.notNull([
					E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, utils.notNull([
						E('span', { 'class': 'obs-mono sm-text-muted', 'title': entry.rawTs || '', 'style': 'font-size:var(--xui-text-xs);min-width:64px;' }, entry.ts || '—'),
						E('span', { 'class': 'xui-tag ' + lvlCls }, entry.level),
						E('span', { 'class': 'xui-tag addr obs-mono' }, opLabel),
						E('span', { 'style': 'flex:1 1 240px;min-width:0;word-break:break-word;font-size:var(--xui-text-sm);color:var(--obs-text);' }, entry.message || '—'),
						toggleBtn,
						copyEntryBtn
					])),
					detailPre
				]));
			});
			return E('div', {
				'id': 'sm-panel-logs-list',
				'style': 'max-height:420px;overflow:auto;border:1px solid var(--obs-line);border-radius:8px;background:var(--obs-bg0);'
			}, rows);
		}

		function updatePanelLogsInPlace() {
			var subHost = getSubPanelHost();
			if (!subHost) return;
			var panelRoot = subHost.querySelector('#sm-proxy-panel-logs');
			if (!panelRoot) return;

			var state = ctx.state;
			var st = getFilteredPanelLogsState();

			var errHost = panelRoot.querySelector('#sm-panel-logs-error-host');
			if (errHost) {
				errHost.innerHTML = '';
				if (state.trubaPanelLogsError) {
					errHost.style.display = '';
					errHost.appendChild(E('div', { 'class': 'xui-alert warn' }, [
						icons.svg('alert', { size: 15, class: 'obs-inline-icon' }),
						E('div', {}, 'Предупреждение getPanelLogs: ' + state.trubaPanelLogsError)
					]));
				} else {
					errHost.style.display = 'none';
				}
			}

			var refreshBtn = panelRoot.querySelector('#sm-panel-logs-refresh-btn');
			if (refreshBtn) {
				refreshBtn.disabled = !!(ctx.trubaPanelLogsInFlight || ctx.proxyLogsInFlight);
			}

			var panelBody = panelRoot.querySelector('#sm-panel-logs-body');
			if (panelBody) {
				var prevList = panelBody.querySelector('#sm-panel-logs-list');
				var prevScroll = prevList ? prevList.scrollTop : null;
				panelBody.innerHTML = '';
				panelBody.appendChild(buildPanelLogsListNode(st));
				if (prevScroll != null) {
					var nextList = panelBody.querySelector('#sm-panel-logs-list');
					if (nextList) nextList.scrollTop = prevScroll;
				}
			}
			var panelCount = panelRoot.querySelector('#sm-panel-logs-count');
			if (panelCount) panelCount.textContent = st.filteredEntries.length + ' / ' + st.entries.length;

		}

		function buildPanelLogsTabEl() {
			var state = ctx.state;
			if (!state.trubaAvailable) {
				return E('div', { 'class': 'xui-wrap' }, [
					E('div', { 'class': 'xui-alert info' }, [
						icons.svg('alert', { class: 'obs-inline-icon' }),
						E('div', {}, 'Пакет truba-proxy не обнаружен на роутере. Журнал операций панели недоступен.')
					])
				]);
			}

			if (state.trubaPanelLogsAuto === undefined) state.trubaPanelLogsAuto = true;
			if (!state.trubaPanelLogsLevel) state.trubaPanelLogsLevel = 'all';
			if (!state.trubaPanelLogsCat) state.trubaPanelLogsCat = 'all';
			if (!state.trubaPanelLogsView) state.trubaPanelLogsView = 'both';
			if (!state.trubaPanelLogsExpanded) state.trubaPanelLogsExpanded = {};

			if (!state.trubaPanelLogsData && !ctx.trubaPanelLogsInFlight)
				fetchPanelLogs(false);
			if (!state.proxyLogsData && !ctx.proxyLogsInFlight)
				fetchProxyLogs(false);

			var st = getFilteredPanelLogsState();
			var lvlFilter = st.lvlFilter;
			var viewMode = st.viewMode;

			var viewSeg = E('div', { 'class': 'xui-seg', 'role': 'group', 'aria-label': 'Раздел логов' }, [
				{ id: 'both', label: 'Оба журнала' },
				{ id: 'panel', label: 'Логи панели' },
				{ id: 'engine', label: 'Логи ядра' }
			].map(function(v) {
				var act = viewMode === v.id;
				return E('button', {
					'type': 'button',
					'class': 'xui-seg-btn' + (act ? ' active' : ''),
					'aria-pressed': act ? 'true' : 'false',
					'click': function() {
						state.trubaPanelLogsView = v.id;
						renderSubTabPanel();
					}
				}, v.label);
			}));

			var lvlChips = E('div', {
				'class': 'obs-px-filter-chips',
				'style': viewMode === 'engine' ? 'display:none;' : null
			}, [E('span', { 'class': 'obs-label' }, 'Уровень панели:')].concat([
				{ id: 'all', label: 'Все' },
				{ id: 'ok', label: 'OK' },
				{ id: 'info', label: 'INFO' },
				{ id: 'warn', label: 'WARN' },
				{ id: 'err', label: 'ERR' }
			].map(function(lv) {
				var act = lvlFilter === lv.id;
				return E('button', {
					'type': 'button',
					'class': 'xui-chip',
					'aria-pressed': act ? 'true' : 'false',
					'click': function(ev) {
						state.trubaPanelLogsLevel = lv.id;
						var curBtn = ev && ev.currentTarget;
						var btns = lvlChips.querySelectorAll('button');
						for (var i = 0; i < btns.length; i++) {
							btns[i].setAttribute('aria-pressed', btns[i] === curBtn ? 'true' : 'false');
						}
						updatePanelLogsInPlace();
					}
				}, lv.label);
			})));

			var catChips = E('div', {
				'class': 'obs-px-filter-chips',
				'style': viewMode === 'engine' ? 'display:none;' : null
			}, [E('span', { 'class': 'obs-label' }, 'Категория:')].concat([
				{ id: 'all', label: 'Все' },
				{ id: 'subs', label: 'Подписки' },
				{ id: 'apply', label: 'Применение' },
				{ id: 'engine', label: 'Движок' },
				{ id: 'geo', label: 'Geo / Списки' },
				{ id: 'config', label: 'Конфиг' },
				{ id: 'dns', label: 'DNS' }
			].map(function(cat) {
				var act = (st.catFilter || 'all') === cat.id;
				return E('button', {
					'type': 'button',
					'class': 'xui-chip',
					'aria-pressed': act ? 'true' : 'false',
					'click': function(ev) {
						state.trubaPanelLogsCat = cat.id;
						var curBtn = ev && ev.currentTarget;
						var btns = catChips.querySelectorAll('button');
						for (var i = 0; i < btns.length; i++) {
							btns[i].setAttribute('aria-pressed', btns[i] === curBtn ? 'true' : 'false');
						}
						updatePanelLogsInPlace();
					}
				}, cat.label);
			})));

			var searchIn = E('input', {
				'id': 'sm-truba-panel-logs-search',
				'data-focus-key': 'truba-panel-logs-search',
				'type': 'search',
				'class': 'xui-inp obs-inp',
				'aria-label': 'Поиск по логам панели',
				'style': 'width:240px;max-width:100%;' + (viewMode === 'engine' ? 'display:none;' : ''),
				'placeholder': 'Поиск по панели: compile, nft, error...',
				'value': state.trubaPanelLogsSearch || ''
			});
			searchIn.addEventListener('input', function() {
				state.trubaPanelLogsSearch = searchIn.value;
				updatePanelLogsInPlace();
			});

			var autoOn = state.trubaPanelLogsAuto !== false;
			var autoBtn = E('button', {
				'type': 'button',
				'class': 'xui-chip',
				'aria-pressed': autoOn ? 'true' : 'false',
				'title': 'Автообновление каждые 3 секунды, пока открыта вкладка Логи',
				'click': function() {
					state.trubaPanelLogsAuto = !autoOn;
					ensurePanelLogsTimer();
					renderSubTabPanel();
				}
			}, [icons.svg(autoOn ? 'pause' : 'play', { size: 12, class: 'obs-inline-icon' }), autoOn ? 'Авто 3с: Вкл' : 'Авто 3с: Выкл']);

			var refreshBtn = E('button', {
				'id': 'sm-panel-logs-refresh-btn',
				'type': 'button',
				'class': 'xui-btn sm',
				'disabled': (ctx.trubaPanelLogsInFlight || ctx.proxyLogsInFlight) ? 'disabled' : null,
				'click': function() {
					fetchPanelLogs(true);
					fetchProxyLogs(true);
				}
			}, [icons.svg('refresh', { size: 13, class: 'obs-inline-icon' }), 'Обновить всё']);

			var copyBtn = E('button', {
				'type': 'button',
				'class': 'xui-btn sm',
				'click': function() {
					var cur = getFilteredPanelLogsState();
					var parts = [];
					if (cur.viewMode !== 'engine' && cur.filteredEntries.length) {
						parts.push('=== ЛОГИ ПАНЕЛИ (truba-proxy) ===');
						cur.filteredEntries.forEach(function(e) {
							parts.push('[' + (e.rawTs || e.ts || '—') + '] [' + e.level + '] [' + e.op + '] ' + e.message + (e.detail ? ('\n' + e.detail) : ''));
						});
					}
					var coreLines = getFilteredProxyLogLines();
					if (cur.viewMode !== 'panel' && coreLines.length) {
						parts.push('=== ЛОГИ ЯДРА (sing-box / Clash API / logread) ===');
						parts.push(formatProxyLogLines(coreLines));
					}
					copyLogsToClipboard(parts.join('\n'), 'Логи');
				}
			}, [icons.svg('copy', { size: 13, class: 'obs-inline-icon' }), 'Копировать видимые']);

			function doClearPanelLogs() {
				if (typeof truba_api.clearPanelLogs !== 'function') return;
				truba_api.clearPanelLogs().then(function(res) {
					if (res && res.ok === false) {
						ui.addNotification(null, E('p', 'Ошибка очистки логов: ' + (res.error || res.message || '')), 'danger');
						return;
					}
					state.trubaPanelLogsExpanded = {};
					state.trubaLastActionError = null;
					ui.addNotification(null, E('p', 'Журнал операций панели очищен'), 'info');
					updateProxyTopbarInPlace(ctx.contentEl, ctx.state.proxyData);
					fetchPanelLogs(true);
				}).catch(function(err) {
					ui.addNotification(null, E('p', 'Ошибка clearPanelLogs: ' + (err ? err.message : '')), 'danger');
				});
			}

			var clearBtn = ctx.renderConfirmBtn ? ctx.renderConfirmBtn({
				key: 'truba_clear_panel_logs',
				label: 'Очистить панель',
				promptText: 'Очистить логи панели? Логи ядра не будут изменены.',
				btnClass: 'xui-btn sm danger',
				onConfirm: doClearPanelLogs
			}) : E('button', {
				'type': 'button',
				'class': 'xui-btn sm danger',
				'click': doClearPanelLogs
			}, [icons.svg('trash', { size: 13, class: 'obs-inline-icon' }), 'Очистить']);

			var globalConfig = (state.trubaConfig && state.trubaConfig.global) || null;
			var configuredLogLevel = String((globalConfig && globalConfig.log_level) || 'warn').toLowerCase();
			if (globalConfig && !state.trubaCoreLogLevelDirty)
				state.trubaCoreLogLevelDraft = configuredLogLevel;
			var selectLogLevel = globalConfig ? (state.trubaCoreLogLevelDraft || configuredLogLevel) : configuredLogLevel;
			var coreLogLevelStatus = E('span', { 'id': 'sm-proxy-core-log-level-status', 'class': 'xui-tag muted' }, '');
			var coreLogLevelSelect = E('select', {
				'id': 'sm-proxy-core-log-level',
				'data-focus-key': 'proxy-core-log-level',
				'class': 'xui-select obs-inp',
				'aria-label': 'Уровень логирования ядра sing-box',
				'disabled': globalConfig ? null : 'disabled'
			}, [
				{ value: 'trace', label: 'trace — максимальная детализация' },
				{ value: 'debug', label: 'debug' },
				{ value: 'info', label: 'info' },
				{ value: 'warn', label: 'warn — рекомендуется' },
				{ value: 'error', label: 'error' },
				{ value: 'fatal', label: 'fatal' },
				{ value: 'panic', label: 'panic' }
			].map(function(opt) {
				return E('option', {
					'value': opt.value,
					'selected': selectLogLevel === opt.value ? 'selected' : null
				}, opt.label);
			}));
			var coreLogLevelApplyBtn = E('button', {
				'id': 'sm-proxy-core-log-level-apply',
				'type': 'button',
				'class': 'xui-btn sm primary',
				'click': function() {
					if (state.trubaCoreLogLevelSaving || state.trubaActionBusy || !state.trubaCoreLogLevelDirty) return;
					state.trubaCoreLogLevelSaving = true;
					syncCoreLogLevelControls();
					truba_api.saveGlobal({ log_level: state.trubaCoreLogLevelDraft }).then(function(saveRes) {
						if (!saveRes || saveRes.ok !== true)
							throw new Error((saveRes && (saveRes.error || saveRes.message)) || 'Некорректный ответ saveGlobal');
						return runProxyAction('apply', {
							btnEl: coreLogLevelApplyBtn,
							successMessage: 'Уровень логирования ядра сохранён и применён',
							errorPrefix: 'Ошибка применения уровня логирования ядра'
						});
					}).then(function(res) {
						if (res && res.ok === true) {
							configuredLogLevel = state.trubaCoreLogLevelDraft;
							state.trubaCoreLogLevelDirty = false;
							if (state.trubaConfig && state.trubaConfig.global)
								state.trubaConfig.global.log_level = configuredLogLevel;
							fetchTrubaConfig(true);
						}
						state.trubaCoreLogLevelSaving = false;
						setActionBtnBusy(coreLogLevelApplyBtn, false);
						syncCoreLogLevelControls();
						fetchPanelLogs(true);
						fetchProxyLogs(true);
					}).catch(function(err) {
						state.trubaCoreLogLevelSaving = false;
						setActionBtnBusy(coreLogLevelApplyBtn, false);
						syncCoreLogLevelControls();
						notifyActionError('Ошибка сохранения уровня логирования ядра', (err && err.message) || String(err));
					});
				}
			}, [icons.svg('check', { size: 13, class: 'obs-inline-icon' }), 'Сохранить и применить']);

			function syncCoreLogLevelControls() {
				var dirty = !!state.trubaCoreLogLevelDirty;
				var busy = !!state.trubaCoreLogLevelSaving || !!state.trubaActionBusy;
				var displayVal = globalConfig ? (state.trubaCoreLogLevelDraft || configuredLogLevel) : configuredLogLevel;
				coreLogLevelSelect.disabled = !globalConfig || busy;
				if (coreLogLevelSelect.value !== displayVal)
					coreLogLevelSelect.value = displayVal;
				coreLogLevelApplyBtn.disabled = !globalConfig || !dirty || busy;
				coreLogLevelStatus.className = 'xui-tag ' + (dirty ? 'warn' : 'muted');
				coreLogLevelStatus.textContent = dirty ? 'Не применено' : ('Применено: ' + configuredLogLevel);
			}

			coreLogLevelSelect.addEventListener('change', function() {
				state.trubaCoreLogLevelDraft = coreLogLevelSelect.value;
				state.trubaCoreLogLevelDirty = state.trubaCoreLogLevelDraft !== configuredLogLevel;
				syncCoreLogLevelControls();
			});
			syncCoreLogLevelControls();

			var coreLogSettingsCard = E('section', { 'class': 'xui-card obs-proxy-core-log-settings' }, [
				E('div', { 'class': 'xui-card-body' }, [
					E('div', { 'class': 'xui-toolbar' }, [
						E('div', { 'class': 'xui-toolbar-left' }, [
							E('label', { 'for': 'sm-proxy-core-log-level' }, 'Уровень логирования ядра (log_level)'),
							coreLogLevelSelect,
							coreLogLevelStatus
						]),
						E('div', { 'class': 'xui-toolbar-right' }, [coreLogLevelApplyBtn])
					]),
					E('div', { 'class': 'sm-caption' }, 'Настройка определяет, какие события sing-box записывает в журнал. Фильтр «Уровень ядра» ниже влияет только на отображение уже полученных записей.')
				])
			]);

			var panelNodes = [];
			panelNodes.push(E('div', { 'class': 'xui-card', 'style': 'padding:12px;' }, [
				E('div', { 'class': 'xui-toolbar', 'style': 'margin-bottom:8px;' }, [
					E('div', { 'class': 'xui-toolbar-left' }, [viewSeg, lvlChips, catChips]),
					E('div', { 'class': 'xui-toolbar-right' }, [searchIn, autoBtn, refreshBtn, copyBtn, clearBtn])
				])
			]));

			var errHost = E('div', {
				'id': 'sm-panel-logs-error-host',
				'style': state.trubaPanelLogsError ? '' : 'display:none;'
			}, state.trubaPanelLogsError ? [
				E('div', { 'class': 'xui-alert warn' }, [
					icons.svg('alert', { size: 15, class: 'obs-inline-icon' }),
					E('div', {}, 'Предупреждение getPanelLogs: ' + state.trubaPanelLogsError)
				])
			] : []);
			panelNodes.push(errHost);

			if (viewMode === 'both' || viewMode === 'panel') {
				panelNodes.push(E('section', { 'class': 'xui-card' }, [
					E('div', { 'class': 'xui-card-head' }, [
						E('div', { 'class': 'xui-toolbar-left' }, [
							ui_kit.makeHeading(3, 'Логи панели (truba-proxy)'),
							E('span', { 'id': 'sm-panel-logs-count', 'class': 'xui-tag count' }, st.filteredEntries.length + ' / ' + st.entries.length)
						]),
						E('div', { 'class': 'xui-toolbar-right' }, [
							E('span', { 'class': 'xui-tag muted' }, 'подписки · конфиг · движок · apply · net · dns')
						])
					]),
					E('div', { 'id': 'sm-panel-logs-body', 'class': 'xui-card-body' }, [buildPanelLogsListNode(st)])
				]));
			}

			if (viewMode === 'both' || viewMode === 'engine') {
				panelNodes.push(coreLogSettingsCard);
				panelNodes.push(proxy_panels.buildProxyLogsPanel(ctx, panelHelpers));
			}

			return E('div', {
				'id': 'sm-proxy-panel-logs',
				'class': 'xui-wrap',
				'style': 'display:flex;flex-direction:column;gap:12px;'
			}, panelNodes);
		}

		function renderSubTabPanel(scopeNode) {
			var rootNode = (scopeNode && scopeNode.querySelector) ? scopeNode : ctx.contentEl;
			var proxyRoot = (rootNode && rootNode.id === 'sm-proxy-root') ? rootNode : (rootNode ? rootNode.querySelector('#sm-proxy-root') : null);
			if (!proxyRoot) return;
			var subHost = proxyRoot.querySelector('#sm-proxy-subpanel-wrap');
			if (!subHost || ui_kit.hasOpenPopover(subHost)) return;

			var activeEl = (typeof document !== 'undefined') ? document.activeElement : null;
			var activeInPanel = !!(activeEl && subHost.contains(activeEl));
			var activeId = (activeInPanel && activeEl.id) ? activeEl.id : '';
			var activeFocusKey = (activeInPanel && typeof activeEl.getAttribute === 'function') ? (activeEl.getAttribute('data-focus-key') || '') : '';
			var selStart = (activeEl && typeof activeEl.selectionStart === 'number') ? activeEl.selectionStart : null;
			var selEnd = (activeEl && typeof activeEl.selectionEnd === 'number') ? activeEl.selectionEnd : null;
			var prevPanelLogsScroll = subHost.querySelector('#sm-panel-logs-list') ? subHost.querySelector('#sm-panel-logs-list').scrollTop : null;
			var prevProxyLogsScroll = subHost.querySelector('#sm-proxy-log-box') ? subHost.querySelector('#sm-proxy-log-box').scrollTop : null;

			var subTab = getProxySubTab();
			subHost.innerHTML = '';
			if ((subTab === 'outbounds' || subTab === 'routing' || subTab === 'schedules' || subTab === 'dns' || subTab === 'diagnostics' || subTab === 'logs') && !ctx.state.trubaAvailable) {
				subHost.appendChild(E('div', { 'class': 'xui-wrap' }, [
					E('div', { 'class': 'xui-alert info' }, [
						icons.svg('alert', { class: 'obs-inline-icon' }),
						E('div', {}, 'Пакет оркестратора truba-proxy не обнаружен на роутере. Установите truba-proxy для управления Outbounds, маршрутизацией, расписаниями, DNS, диагностикой и логами.')
					]),
					E('div', {}, E('button', {
						'type': 'button',
						'class': 'xui-btn primary',
						'click': function() { switchProxySubTab('settings'); }
					}, 'Открыть Параметры ядра'))
				]));
			} else if (subTab === 'outbounds') {
				subHost.appendChild(proxy_nodes_ui.buildProxyNodesPanel(ctx, panelHelpers));
			} else if (subTab === 'routing') {
				subHost.appendChild(proxy_sections_ui.buildProxySectionsPanel(ctx, panelHelpers));
			} else if (subTab === 'schedules') {
				subHost.appendChild(proxy_panels.buildProxySchedulesPanel(ctx, panelHelpers));
			} else if (subTab === 'dns') {
				subHost.appendChild(proxy_dns_ui.buildProxyDnsPanel(ctx, panelHelpers));
			} else if (subTab === 'diagnostics') {
				subHost.appendChild(proxy_diag_ui.buildProxyDiagnosticsPanel(ctx, panelHelpers));
			} else if (subTab === 'logs') {
				subHost.appendChild(buildPanelLogsTabEl());
			} else if (subTab === 'settings') {
				subHost.appendChild(proxy_settings_ui.buildProxyCoreSettingsPanel(ctx, panelHelpers));
			}

			if (prevPanelLogsScroll != null) {
				var nextPanelList = subHost.querySelector('#sm-panel-logs-list');
				if (nextPanelList) nextPanelList.scrollTop = prevPanelLogsScroll;
			}
			if (prevProxyLogsScroll != null) {
				var nextProxyLogBox = subHost.querySelector('#sm-proxy-log-box');
				if (nextProxyLogBox) nextProxyLogBox.scrollTop = prevProxyLogsScroll;
			}

			var restored = activeId ? subHost.querySelector('#' + activeId) : null;
			if (!restored && activeFocusKey) {
				var keyed = subHost.querySelectorAll('[data-focus-key]');
				for (var fi = 0; fi < keyed.length; fi++) {
					if (keyed[fi].getAttribute('data-focus-key') === activeFocusKey) {
						restored = keyed[fi];
						break;
					}
				}
			}
			if (restored && typeof restored.focus === 'function') {
				restored.focus({ preventScroll: true });
				if (selStart != null && typeof restored.setSelectionRange === 'function') {
					try { restored.setSelectionRange(selStart, selEnd != null ? selEnd : selStart); } catch (_) {}
				}
			}
		}

		function syncSubTabsVisibility(proxyRoot, data) {
			if (!proxyRoot) return;
			var subTab = getProxySubTab();
			var btns = proxyRoot.querySelectorAll('#sm-proxy-subtabs [data-proxy-subtab]');
			for (var i = 0; i < btns.length; i++) {
				var id = btns[i].getAttribute('data-proxy-subtab');
				var act = (id === subTab);
				btns[i].className = 'xui-subtab' + (act ? ' active' : '');
				btns[i].setAttribute('aria-selected', act ? 'true' : 'false');
				btns[i].setAttribute('tabindex', act ? '0' : '-1');
				btns[i].setAttribute('aria-controls', 'sm-proxy-subpanel-wrap');
			}
			var apiReady = isProxyApiReady(data);
			var ovWrap = proxyRoot.querySelector('#sm-proxy-overview-wrap');
			var subWrap = proxyRoot.querySelector('#sm-proxy-subpanel-wrap');
			if (ovWrap) ovWrap.style.display = (subTab === 'overview' && apiReady) ? '' : 'none';
			if (subWrap) subWrap.style.display = (subTab === 'overview') ? 'none' : '';
		}

		function switchProxySubTab(subTabId, proxyRoot) {
			ctx.state.proxySubTab = normalizeProxySubTab(subTabId);
			var rootNode = proxyRoot || (ctx.contentEl ? ctx.contentEl.querySelector('#sm-proxy-root') : null);
			syncSubTabsVisibility(rootNode, ctx.state.proxyData);
			var activeSubBtn = rootNode ? rootNode.querySelector('#sm-proxy-subtab-' + ctx.state.proxySubTab) : null;
			if (activeSubBtn && typeof activeSubBtn.scrollIntoView === 'function') {
				try {
					activeSubBtn.scrollIntoView({ block: 'nearest', inline: 'nearest', container: 'nearest' });
				} catch (_) {
					try {
						activeSubBtn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
					} catch (__) {}
				}
			}
			ensurePanelLogsTimer();
			if (ctx.state.proxySubTab === 'overview') {
				if (ctx.state.proxyData) updateProxyInPlace(rootNode || ctx.contentEl, ctx.state.proxyData);
				setTimeout(function() {
					if (isProxyApiReady(ctx.state.proxyData)) {
						updateProxyLiveInPlace(rootNode || ctx.contentEl);
						if (ctx.syncChartAnimLoop) ctx.syncChartAnimLoop();
					}
				}, 0);
				return;
			}
			if (ctx.syncChartAnimLoop) ctx.syncChartAnimLoop();
			if (ctx.state.proxySubTab === 'logs' && ctx.state.trubaAvailable && !ctx.state.trubaPanelLogsData && !ctx.trubaPanelLogsInFlight)
				fetchPanelLogs(false);
			if (ctx.state.proxySubTab === 'logs' && !ctx.state.proxyLogsData && !ctx.proxyLogsInFlight)
				fetchProxyLogs(false);
			if (ctx.state.proxySubTab === 'schedules' && ctx.state.trubaAvailable && !ctx.state.trubaScheduleStatusLoading)
				fetchScheduleStatus(true);
			if (ctx.state.proxySubTab === 'diagnostics' && ctx.state.trubaAvailable && !ctx.state.trubaDiagData && !ctx.state.trubaDiagLoading)
				fetchDiagnostics(true, false);
			if (ctx.state.trubaAvailable && ctx.state.proxySubTab !== 'overview' && !ctx.state.trubaConfig && !ctx.state.trubaConfigLoading)
				fetchTrubaConfig(false);
			renderSubTabPanel(rootNode);
		}

		function getProxyDelayMeta(delayMs, isTesting) {
			if (isTesting)
				return { text: '...', cls: 'info', pillCls: 'dim', tagCls: 'muted' };
			if (delayMs == null || delayMs === '')
				return null;
			var d = Number(delayMs);
			if (!isFinite(d) || d <= 0)
				return { text: 'таймаут', cls: 'err', pillCls: 'crit', tagCls: 'block' };
			if (d < 100)
				return { text: Math.round(d) + ' мс', cls: 'ok', pillCls: 'ok', tagCls: 'direct' };
			if (d <= 300)
				return { text: Math.round(d) + ' мс', cls: 'warn', pillCls: 'warn', tagCls: 'warn' };
			return { text: Math.round(d) + ' мс', cls: 'err', pillCls: 'crit', tagCls: 'block' };
		}

		function formatCleanEngineVersion(cs, tStat) {
			var eng = (tStat && tStat.engine && typeof tStat.engine === 'object') ? tStat.engine : null;
			if (eng && eng.found) {
				var eName = eng.engine_variant || 'sing-box';
				var eVer = String(eng.version || '').trim();
				if (eVer) {
					eVer = /^v/i.test(eVer) ? eVer : (/^\d/.test(eVer) ? ('v' + eVer) : eVer);
					return eName + ' ' + eVer;
				}
				return eName;
			}
			var raw = String((cs && cs.version) || '').trim();
			raw = raw.replace(/^Mihomo\s+(sing-box)/i, '$1');
			if (!raw) return String((cs && cs.engine) || 'sing-box');
			if (/^\d/.test(raw)) return (cs && cs.engine ? (cs.engine + ' ') : '') + 'v' + raw;
			return raw;
		}

		function parseOutboundRawJson(o) {
			if (!o || !o.raw_json) return null;
			if (typeof o.raw_json === 'object' && !Array.isArray(o.raw_json)) return o.raw_json;
			var s = String(o.raw_json).trim();
			if (!s) return null;
			try {
				var parsed = JSON.parse(s);
				return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : null;
			} catch (_) {
				return null;
			}
		}

		function protoDisplayMeta(rawType) {
			var t = String(rawType || '').toLowerCase();
			if (t === 'direct') return { label: 'DIRECT', cls: 'direct' };
			if (t === 'block' || t === 'blackhole' || t === 'reject') return { label: 'BLOCK', cls: 'block' };
			if (t === 'vless') return { label: 'VLESS', cls: 'net' };
			if (t === 'vmess') return { label: 'VMESS', cls: 'net' };
			if (t === 'trojan') return { label: 'TROJAN', cls: 'net' };
			if (t === 'shadowsocks' || t === 'ss') return { label: 'SS', cls: 'net' };
			if (t === 'hysteria2' || t === 'hy2') return { label: 'HY2', cls: 'net' };
			if (t === 'hysteria' || t === 'hy1' || t === 'hy') return { label: 'HY1', cls: 'net' };
			if (t === 'tuic') return { label: 'TUIC', cls: 'net' };
			if (t === 'masque') return { label: 'MASQUE', cls: 'net' };
			if (t === 'trusttunnel') return { label: 'TRUSTTUNNEL', cls: 'net' };
			if (t === 'anytls') return { label: 'ANYTLS', cls: 'net' };
			if (t === 'shadowtls') return { label: 'SHADOWTLS', cls: 'net' };
			if (t === 'wireguard' || t === 'wg') return { label: 'WG', cls: 'net' };
			if (t === 'amneziawg' || t === 'awg') return { label: 'AWG', cls: 'net' };
			if (t === 'ssh') return { label: 'SSH', cls: 'transport' };
			if (t === 'tor') return { label: 'TOR', cls: 'tls' };
			if (t === 'tailscale') return { label: 'TAILSCALE', cls: 'net' };
			if (t === 'naive') return { label: 'NAIVE', cls: 'net' };
			if (t === 'chain') return { label: 'CHAIN', cls: 'balancer' };
			if (t === 'socks' || t === 'socks5') return { label: 'SOCKS', cls: 'transport' };
			if (t === 'http') return { label: 'HTTP', cls: 'transport' };
			if (t === 'interface') return { label: 'IFACE', cls: 'transport' };
			if (t === 'selector') return { label: 'SELECTOR', cls: 'balancer' };
			if (t === 'urltest') return { label: 'URLTEST', cls: 'balancer' };
			if (t === 'subscription') return { label: 'ПОДПИСКА', cls: 'balancer' };
			return t ? { label: t.toUpperCase(), cls: 'muted' } : { label: 'PROXY', cls: 'net' };
		}

		function resolveProxyNodeMeta(rawTag) {
			var tag = String(rawTag || '').trim();
			var lc = tag.toLowerCase();
			if (!tag) {
				return { tag: '', name: '—', proto: '', protoCls: 'muted', sub: '', domain: 'proxy', isDirect: false, isBlock: false, isGlobal: false, isGroup: false, hasRawJson: false, configFound: false };
			}
			if (lc === 'direct') {
				return { tag: tag, name: 'Direct (напрямую)', shortName: 'Direct', proto: 'DIRECT', protoCls: 'direct', sub: 'Прямой выход через WAN', domain: 'system', isDirect: true, isBlock: false, isGlobal: false, isGroup: false, hasRawJson: false, configFound: true };
			}
			if (lc === 'block' || lc === 'reject') {
				return { tag: tag, name: 'Block (блокировка)', shortName: 'Block', proto: 'BLOCK', protoCls: 'block', sub: 'Сброс трафика', domain: 'system', isDirect: false, isBlock: true, isGlobal: false, isGroup: false, hasRawJson: false, configFound: true };
			}
			if (lc === 'global') {
				return { tag: tag, name: 'GLOBAL', shortName: 'GLOBAL', proto: 'GROUP', protoCls: 'muted', sub: 'Системная группа sing-box', domain: 'subscription', isDirect: false, isBlock: false, isGlobal: true, isGroup: true, hasRawJson: false, configFound: true };
			}
			var cfg = ctx.state.trubaConfig || {};
			var outbounds = Array.isArray(cfg.outbounds) ? cfg.outbounds : [];
			for (var i = 0; i < outbounds.length; i++) {
				var o = outbounds[i];
				if (!o) continue;
				var oid = String(o.id || o['.name'] || '');
				if (oid === tag || (o.name && String(o.name) === tag)) {
					var jsonObj = parseOutboundRawJson(o);
					var effType = String(o.type || (jsonObj && jsonObj.type) || '').toLowerCase();
					var pm = protoDisplayMeta(effType);
					var subTxt = '';
					var srv = o.server || (jsonObj && (jsonObj.server || jsonObj.address || (Array.isArray(jsonObj.peers) && jsonObj.peers[0] && (jsonObj.peers[0].address || jsonObj.peers[0].server)))) || '';
					var prt = o.port || o.server_port || (jsonObj && (jsonObj.server_port || jsonObj.port || (Array.isArray(jsonObj.peers) && jsonObj.peers[0] && jsonObj.peers[0].port))) || '';
					if (effType === 'interface') {
						subTxt = 'Интерфейс: ' + (o.bind_interface || o.server || '—');
					} else if (srv) {
						subTxt = srv + (prt ? (':' + prt) : '');
					} else if (effType === 'selector' || effType === 'urltest') {
						var mc = Array.isArray(o.members) ? o.members.length : 0;
						subTxt = 'Группа · ' + mc + ' узл.';
					} else if (o.bind_interface) {
						subTxt = 'Интерфейс: ' + o.bind_interface;
					} else if (jsonObj && jsonObj.uri) {
						subTxt = String(jsonObj.uri);
					} else if (jsonObj && jsonObj.hostname) {
						subTxt = 'Tailscale: ' + jsonObj.hostname;
					} else if (effType === 'tor') {
						subTxt = 'Tor local proxy';
					} else if (jsonObj) {
						subTxt = 'JSON (sing-box)';
					} else {
						subTxt = 'ID: ' + oid;
					}
					var hName = String(o.name || o.tag || (jsonObj && jsonObj.tag) || '').trim() || oid;
					var isDir = effType === 'direct';
					var isBlk = effType === 'block' || effType === 'blackhole';
					var isGrp = effType === 'selector' || effType === 'urltest';
					var isIface = effType === 'interface' || /^iface_(.+)/.test(tag);
					var nodeDomain = (isDir || isBlk) ? 'system'
						: (isIface ? 'interface'
						: ((isGrp || effType === 'subscription') ? 'subscription' : 'proxy'));
					return {
						tag: tag,
						name: hName,
						shortName: hName,
						proto: pm.label,
						protoCls: pm.cls,
						sub: subTxt,
						domain: nodeDomain,
						isDirect: isDir,
						isBlock: isBlk,
						isGlobal: false,
						isGroup: isGrp,
						groupMode: isGrp ? effType : '',
						hasRawJson: !!(jsonObj || (o.raw_json && String(o.raw_json).trim())),
						enabled: o.enabled !== '0' && o.enabled !== false,
						configFound: true
					};
				}
			}
			var subs = Array.isArray(cfg.subscriptions) ? cfg.subscriptions : [];
			for (var j = 0; j < subs.length; j++) {
				var s = subs[j];
				if (!s) continue;
				var sid = String(s.id || s['.name'] || '');
				if (sid === tag || (s.name && String(s.name) === tag)) {
					var sName = String(s.name || '').trim() || sid;
					var nCnt = Number(s.nodes_count) || 0;
					return {
						tag: tag,
						name: sName,
						shortName: sName,
						proto: 'ПОДПИСКА',
						protoCls: 'balancer',
						sub: (s.group_mode === 'selector' ? 'Selector' : 'URLTest') + (nCnt > 0 ? (' · ' + nCnt + ' узл.') : ''),
						domain: 'subscription',
						isDirect: false,
						isBlock: false,
						isGlobal: false,
						isGroup: true,
						isSubscription: true,
						groupMode: s.group_mode || 'urltest',
						enabled: s.enabled !== '0' && s.enabled !== false,
						configFound: true
					};
				}
			}
			if (/^iface_(.+)/.test(tag)) {
				var dev = tag.slice(6);
				return {
					tag: tag,
					name: dev || tag,
					shortName: dev || tag,
					proto: 'IFACE',
					protoCls: 'muted',
					sub: 'Интерфейс: ' + dev,
					domain: 'interface',
					isDirect: false,
					isBlock: false,
					isGlobal: false,
					isGroup: false,
					configFound: false
				};
			}
			return {
				tag: tag,
				name: tag,
				shortName: tag,
				proto: 'PROXY',
				protoCls: 'net',
				sub: /^node_|^sub_/.test(tag) ? ('ID: ' + tag) : 'Узел прокси',
				domain: 'proxy',
				isDirect: false,
				isBlock: false,
				isGlobal: false,
				isGroup: false,
				configFound: false
			};
		}

		function resolveRulesetLabel(rsTag) {
			var raw = String(rsTag || '').trim();
			if (!raw) return '';
			var cat = ctx.state.trubaCatalog;
			var catItems = (cat && Array.isArray(cat.items)) ? cat.items : [];
			if (raw.indexOf('rs_') === 0) {
				var cid = raw.slice(3);
				for (var i = 0; i < catItems.length; i++) {
					if (catItems[i] && catItems[i].id === cid)
						return catItems[i].name || catItems[i].title || cid;
				}
				return cid.replace(/_/g, ' ');
			}
			if (raw.indexOf('cs_') === 0) {
				var csid = raw.slice(3);
				var customRs = (ctx.state.trubaConfig && Array.isArray(ctx.state.trubaConfig.custom_rulesets)) ? ctx.state.trubaConfig.custom_rulesets : [];
				for (var j = 0; j < customRs.length; j++) {
					if (customRs[j] && (customRs[j].id === csid || customRs[j]['.name'] === csid))
						return customRs[j].name || csid;
				}
				return csid.replace(/_/g, ' ');
			}
			if (raw.indexOf('gd_') === 0) {
				var gdid = raw.slice(3).replace(/^(geosite|geoip)(_ru)?_/i, '');
				return (gdid || raw.slice(3)).replace(/_/g, ' ');
			}
			var cleaned = raw.replace(/^(geoip|geosite|ext)[._:-]+/i, '');
			return cleaned || raw;
		}

		function formatHumanChain(chains, fallbackNode) {
			var arr = Array.isArray(chains) ? chains.filter(Boolean) : [];
			if (!arr.length && fallbackNode) arr = [fallbackNode];
			if (!arr.length) return '—';
			var filtered = arr.length > 1 ? arr.filter(function(t) { return String(t).toLowerCase() !== 'global'; }) : arr;
			if (!filtered.length) filtered = arr;
			return filtered.map(function(t) { return resolveProxyNodeMeta(t).shortName; }).join(' → ');
		}

		function formatProxyConnRule(c) {
			if (!c || !c.rule) return '';
			return c.rule_payload ? (c.rule + '(' + c.rule_payload + ')') : String(c.rule);
		}

		function formatProxyRuleShort(ruleStr, includeTarget) {
			var s = String(ruleStr || '').trim();
			if (!s) return '';
			var withTarget = includeTarget !== false;
			if (s.toLowerCase() === 'final' || s.toLowerCase() === 'match')
				return 'По умолчанию';
			var rsMatch = s.match(/rule_set=\[([^\]]*)\]/i) || s.match(/rule_set=([^\s),=>]+)/i);
			if (rsMatch) {
				var items = rsMatch[1].trim().split(/[\s,]+/).filter(Boolean);
				var routeMatch = s.match(/=>\s*route\(([^)]+)\)/i) || s.match(/=>\s*([^\s(]+(?:\([^)]*\))?)/i);
				var targetRaw = routeMatch ? String(routeMatch[1] || '').trim() : '';
				var targetHuman = (withTarget && targetRaw) ? resolveProxyNodeMeta(targetRaw).shortName : '';
				var label = items.length === 1
					? resolveRulesetLabel(items[0])
					: (items.length > 1 ? (resolveRulesetLabel(items[0]) + ' +' + (items.length - 1)) : 'rule_set');
				return targetHuman ? (label + ' → ' + targetHuman) : label;
			}
			var parenRs = s.match(/^rule_set\(\[?([^\])]*)\]?\)$/i);
			if (parenRs) {
				var pItems = parenRs[1].trim().split(/[\s,]+/).filter(Boolean);
				if (pItems.length === 1) return resolveRulesetLabel(pItems[0]);
				if (pItems.length > 1) return resolveRulesetLabel(pItems[0]) + ' +' + (pItems.length - 1);
			}
			if (s.indexOf('=>') >= 0) {
				var parts = s.split('=>');
				var lhs = parts[0].trim();
				var rhs = parts.slice(1).join('=>').trim();
				var rM = rhs.match(/^route\(([^)]+)\)$/i);
				var tgtRaw = rM ? rM[1].trim() : rhs;
				var tgtHuman = resolveProxyNodeMeta(tgtRaw).shortName;
				lhs = lhs
					.replace(/^domain_suffix=/i, 'домен ')
					.replace(/^domain=/i, 'домен ')
					.replace(/^ip_cidr=/i, 'IP ')
					.replace(/^port=/i, 'порт ')
					.replace(/^\[([^\]]+)\]$/, '$1');
				return withTarget ? (lhs + ' → ' + tgtHuman) : lhs;
			}
			return s;
		}

		function matchesProxyRuleFilter(c, rf) {
			if (!rf) return true;
			var r = String(c.rule || '');
			var rp = String(c.rule_payload || '');
			if (r === rf) return true;
			if (rp && (
				r + '(' + rp + ')' === rf ||
				r + ' (' + rp + ')' === rf ||
				r + ':' + rp === rf ||
				r + ': ' + rp === rf ||
				r + ' · ' + rp === rf
			))
				return true;
			return false;
		}

		function isProxyPaused() {
			return !!(ctx.state.proxyConnsPaused || ctx.state.proxyHoverPaused || ctx.state.proxyScrollPaused);
		}

		function proxyPauseBtnContent(paused) {
			return [icons.svg(paused ? 'play' : 'pause', { class: 'obs-inline-icon' }), paused ? 'Возобновить' : 'Пауза'];
		}

		function renderProxyPauseBadgeEl(badge, paused, hasQueued, reasonText) {
			if (!badge) return;
			badge.className = 'xui-tag ' + (paused ? 'warn' : 'direct');
			badge.title = reasonText;
			badge.setAttribute('aria-label', reasonText);
			var sig = (paused ? '1' : '0') + ':' + (hasQueued ? '1' : '0');
			if (badge._smPauseSig === sig) return;
			badge._smPauseSig = sig;
			if (paused) {
				var nodes = [icons.svg('pause', { size: 11, class: 'obs-inline-icon' }), 'Пауза'];
				if (hasQueued)
					nodes.push(icons.svg('refresh', { size: 10, class: 'obs-inline-icon' }));
				badge.replaceChildren.apply(badge, nodes);
			} else {
				badge.textContent = '● Live';
			}
		}

		function syncProxyPauseBadge(scopeNode) {
			var rootEl = (scopeNode && scopeNode.querySelector) ? scopeNode : ctx.contentEl;
			var badge = rootEl ? rootEl.querySelector('#sm-proxy-pause-badge') : document.getElementById('sm-proxy-pause-badge');
			var btn = rootEl ? rootEl.querySelector('#sm-proxy-pause-btn') : document.getElementById('sm-proxy-pause-btn');
			if (badge) {
				var hasQ = !!ctx.state.proxyNeedsRefreshOnResume;
				if (ctx.state.proxyConnsPaused) {
					renderProxyPauseBadgeEl(badge, true, hasQ, 'Пауза (ручная)' + (hasQ ? ' · есть обновления' : ''));
				} else if (ctx.state.proxyHoverPaused || ctx.state.proxyScrollPaused) {
					renderProxyPauseBadgeEl(badge, true, hasQ, 'Пауза (наведение)' + (hasQ ? ' · есть обновления' : ''));
				} else {
					renderProxyPauseBadgeEl(badge, false, false, 'Live — автообновление активно (наведите на таблицу для паузы)');
				}
			}
			if (btn) {
				btn.replaceChildren.apply(btn, proxyPauseBtnContent(ctx.state.proxyConnsPaused));
				btn.className = 'xui-btn sm ghost';
				btn.setAttribute('aria-pressed', ctx.state.proxyConnsPaused ? 'true' : 'false');
			}
		}

		function refreshAfterDelayUpdate() {
			if (ctx.state.activeTab !== 'proxy') return;
			var st = getProxySubTab();
			if (st === 'overview')
				updateProxyGroupsInPlace(ctx.contentEl, ctx.state.proxyData);
			else if (st === 'outbounds' && canBackgroundRenderSubPanel())
				renderSubTabPanel();
		}

		function clearOutboundDelayShadow(targetName) {
			if (!targetName) return;
			if (ctx.state.proxyOutboundDelays && ctx.state.proxyOutboundDelays[targetName] != null)
				delete ctx.state.proxyOutboundDelays[targetName];
			if (ctx.state.proxyOutboundErrors && ctx.state.proxyOutboundErrors[targetName] != null)
				delete ctx.state.proxyOutboundErrors[targetName];
			var cfg = ctx.state.trubaConfig || {};
			var subs = Array.isArray(cfg.subscriptions) ? cfg.subscriptions : [];
			subs.forEach(function(sub) {
				var sid = String((sub && (sub.id || sub['.name'])) || '');
				var nodes = Array.isArray(sub && sub.nodes) ? sub.nodes : [];
				nodes.forEach(function(n, idx) {
					if (!n || typeof n !== 'object') return;
					var ref = String(n.ref || n.id || (sid ? ('subnode:' + sid + ':' + idx) : ''));
					if (ref && (n.tag === targetName || n.name === targetName)) {
						if (ctx.state.proxyOutboundDelays) delete ctx.state.proxyOutboundDelays[ref];
						if (ctx.state.proxyOutboundErrors) delete ctx.state.proxyOutboundErrors[ref];
					}
				});
			});
		}

		function runProxyDelayTest(targetName, opts) {
			var options = opts || {};
			if (!isClashMonitoringEnabled()) {
				if (!options.quiet)
					ui.addNotification(null, E('p', 'Мониторинг Clash API отключён'), 'info');
				return Promise.resolve({ status: 'error', error: 'api_offline', delay: 0 });
			}
			if (!targetName || ctx.state.proxyDelaysTesting[targetName]) return Promise.resolve(null);
			var timeoutMs = (options.timeout != null && Number(options.timeout) > 0) ? Number(options.timeout) : 4000;
			var testUrl = options.url || 'https://www.gstatic.com/generate_204';
			ctx.state.proxyDelaysTesting[targetName] = true;
			refreshAfterDelayUpdate();
			return api.callTestProxyDelay(targetName, testUrl, timeoutMs).then(function(res) {
				delete ctx.state.proxyDelaysTesting[targetName];
				if (!ctx.root.isConnected) return res;
				if (!ctx.state.proxyData) ctx.state.proxyData = {};
				if (!ctx.state.proxyData.nodes_delay) ctx.state.proxyData.nodes_delay = {};
				clearOutboundDelayShadow(targetName);
				if (res && res.status === 'ok' && res.delay != null && Number(res.delay) > 0) {
					ctx.state.proxyData.nodes_delay[targetName] = Number(res.delay);
				} else {
					ctx.state.proxyData.nodes_delay[targetName] = 0;
				}
				refreshAfterDelayUpdate();
				if (!options.skipFetch) fetchProxyData(true);
				return res;
			}).catch(function(err) {
				delete ctx.state.proxyDelaysTesting[targetName];
				if (!ctx.root.isConnected) return { status: 'error', error: (err && err.message) || 'request_failed', delay: 0 };
				if (!ctx.state.proxyData) ctx.state.proxyData = {};
				if (!ctx.state.proxyData.nodes_delay) ctx.state.proxyData.nodes_delay = {};
				clearOutboundDelayShadow(targetName);
				ctx.state.proxyData.nodes_delay[targetName] = 0;
				refreshAfterDelayUpdate();
				return { status: 'error', error: (err && err.message) || 'request_failed', delay: 0 };
			});
		}

		function runBatchProxyDelayTests(tags) {
			if (!isClashMonitoringEnabled()) {
				ui.addNotification(null, E('p', 'Мониторинг Clash API отключён'), 'info');
				return;
			}
			var queue = [];
			var seen = {};
			(Array.isArray(tags) ? tags : []).forEach(function(t) {
				var tag = String(t || '').trim();
				if (!tag || seen[tag] || ctx.state.proxyDelaysTesting[tag]) return;
				seen[tag] = true;
				queue.push(tag);
			});
			if (!queue.length) return;
			var idx = 0;
			var workers = [];
			var concurrency = Math.min(5, queue.length);
			function next() {
				if (idx >= queue.length || !ctx.root.isConnected) return Promise.resolve();
				var tag = queue[idx++];
				return runProxyDelayTest(tag, { skipFetch: true }).then(next, next);
			}
			for (var w = 0; w < concurrency; w++) workers.push(next());
			Promise.all(workers).then(function() {
				if (ctx.root.isConnected) fetchProxyData(true);
			});
		}

		function buildProxyClientMap(data) {
			var map = {};
			var snapClients = (ctx.state.snapshot && ctx.state.snapshot.clients) || [];
			snapClients.forEach(function(cl) {
				if (!cl) return;
				var cname = String(cl.hostname || cl.name || cl.host || '').trim();
				if (!cname || cname === 'unknown') return;
				if (cl.ip && cname !== cl.ip) map[cl.ip] = cname;
				if (Array.isArray(cl.ips)) {
					cl.ips.forEach(function(altIp) {
						if (altIp && cname !== altIp && !map[altIp]) map[altIp] = cname;
					});
				}
			});
			((data && data.connections) || []).forEach(function(conn) {
				if (!conn || !conn.src_ip) return;
				var cn = String(conn.client_name || '').trim();
				if (cn && cn !== conn.src_ip && cn !== 'unknown' && !map[conn.src_ip])
					map[conn.src_ip] = cn;
			});
			((data && data.by_client) || []).forEach(function(bc) {
				if (!bc || !bc.ip) return;
				var bn = String(bc.name || '').trim();
				if (bn && bn !== bc.ip && bn !== 'unknown')
					map[bc.ip] = bn;
			});
			return map;
		}

		function resolveConnClientName(conn, clientNameByIp) {
			if (!conn) return '';
			var ip = String(conn.src_ip || '').trim();
			var raw = String(conn.client_name || '').trim();
			if (raw && raw !== ip && raw !== 'unknown') return raw;
			return (ip && clientNameByIp && clientNameByIp[ip]) ? clientNameByIp[ip] : '';
		}

		function runMaintenanceAction(action, label, btnEl) {
			if (!isClashMonitoringEnabled()) {
				ui.addNotification(null, E('p', 'Мониторинг Clash API отключён'), 'info');
				return;
			}
			if (btnEl) btnEl.disabled = true;
			api.callProxyMaintenance(action).then(function(res) {
				if (btnEl) btnEl.disabled = false;
				if (!ctx.root.isConnected) return;
				var ok = !res || (res.ok !== false && res.status !== 'error');
				ui.addNotification(null, E('p', (res && res.message) || (label + ': выполнено')), ok ? 'info' : 'warning');
				if (action === 'reload_config' || action === 'restart_service') {
					ctx.state.proxyRulesData = null;
					ctx.state.proxyProvidersData = null;
				}
				fetchProxyData(true);
				if (getProxySubTab() === 'rules' && (action === 'reload_config' || action === 'restart_service'))
					fetchProxyRules(true);
				else if (getProxySubTab() === 'providers' && (action === 'reload_config' || action === 'restart_service'))
					fetchProxyProviders(true);
			}).catch(function(err) {
				if (btnEl) btnEl.disabled = false;
				if (!ctx.root.isConnected) return;
				notifyActionError('Ошибка (' + label + ')', (err && (err.detail || err.message)) || '');
			});
		}

		function buildMenuConfirmItem(opts, closeMenuFn) {
			var key = opts.key;
			var host = E('div', { 'class': 'obs-px-detail-cell' });

			function clearKey() {
				var cur = ctx.state.pendingConfirms && ctx.state.pendingConfirms[key];
				if (cur && cur.timer) clearTimeout(cur.timer);
				if (ctx.state.pendingConfirms) delete ctx.state.pendingConfirms[key];
			}

			function draw() {
				var focused = host.contains(document.activeElement);
				host.innerHTML = '';
				var pc = ctx.state.pendingConfirms || {};
				var entry = pc[key];
				if (entry && entry.expiresAt > Date.now()) {
					host.appendChild(E('div', { 'class': 'xui-toolbar', 'style': 'padding:6px 8px;' }, [
						E('span', { 'class': 'sm-confirm-prompt' }, opts.promptText || 'Подтвердить?'),
						E('div', { 'class': 'xui-toolbar-right' }, [
							E('button', {
								'type': 'button',
								'class': 'xui-btn sm danger',
								'click': function(ev) {
									if (ev && ev.stopPropagation) ev.stopPropagation();
									clearKey();
									if (typeof closeMenuFn === 'function') closeMenuFn();
									if (typeof opts.onConfirm === 'function') opts.onConfirm();
								}
							}, 'Да'),
							E('button', {
								'type': 'button',
								'class': 'xui-btn sm ghost',
								'click': function(ev) {
									if (ev && ev.stopPropagation) ev.stopPropagation();
									clearKey();
									draw();
								}
							}, 'Нет')
						])
					]));
				} else {
					if (entry) clearKey();
					host.appendChild(E('button', {
						'type': 'button',
						'class': 'xui-dropdown-item' + (opts.danger ? ' danger' : ''),
						'title': opts.title || '',
						'click': function(ev) {
							if (ev && ev.stopPropagation) ev.stopPropagation();
							clearKey();
							if (!ctx.state.pendingConfirms) ctx.state.pendingConfirms = {};
							var timer = setTimeout(function() {
								if (ctx.state.pendingConfirms) delete ctx.state.pendingConfirms[key];
								if (host.isConnected) draw();
							}, 4000);
							ctx.state.pendingConfirms[key] = { timer: timer, expiresAt: Date.now() + 4000 };
							draw();
						}
					}, utils.notNull([
						opts.icon ? icons.svg(opts.icon, { class: 'obs-inline-icon' }) : null,
						opts.label
					])));
				}
				if (focused) (host.querySelector('.ghost') || host.querySelector('button')).focus();
			}

			draw();
			return host;
		}

		function buildProxyTopbarEl(data) {
			cleanupMaintMenu();
			var cs = (data && data.status) || {};
			var tStat = ctx.state.trubaStatus || truba_api.getLastStatus() || {};
			var tCfgG = (ctx.state.trubaConfig && ctx.state.trubaConfig.global) || {};

			var isRunning = !!(tStat.running || (cs.reachable && cs.auth_ok !== false));
			var stBadge;
			if (isRunning) stBadge = ui_kit.makeStatus('ok', 'Работает');
			else if (tStat.running === false) stBadge = ui_kit.makeStatus('dim', 'Остановлен');
			else if (cs.reachable && cs.auth_ok === false) stBadge = ui_kit.makeStatus('warn', 'Ошибка авторизации API');
			else if (cs.reachable === false && (cs.detected || cs.api_url)) stBadge = ui_kit.makeStatus('warn', 'API не отвечает');
			else stBadge = ui_kit.makeStatus('dim', 'Нет данных о запуске');

			var curMode = String(cs.mode || '').toLowerCase();
			var apiReady = !!(cs.reachable && cs.auth_ok !== false);
			var modeBtns = [
				{ id: 'rule', label: 'Rule' },
				{ id: 'global', label: 'Global' },
				{ id: 'direct', label: 'Direct' }
			].map(function(m) {
				var active = curMode === m.id;
				return E('button', {
					'type': 'button',
					'id': 'sm-proxy-mode-' + m.id,
					'data-focus-key': 'proxy-mode-' + m.id,
					'class': 'xui-seg-btn' + (active ? ' active' : ''),
					'aria-pressed': active ? 'true' : 'false',
					'disabled': (!apiReady || ctx.state.proxyModePending) ? 'disabled' : null,
					'title': 'Переключить режим маршрутизации в ' + m.label,
					'click': function() {
						if (!apiReady || ctx.state.proxyModePending || active) return;
						ctx.state.proxyModePending = true;
						updateProxyTopbarInPlace(ctx.contentEl, ctx.state.proxyData);
						api.callSetProxyMode(m.id).then(function(res) {
							ctx.state.proxyModePending = false;
							if (!ctx.root.isConnected) return;
							if (res && res.status === 'error') {
								ui.addNotification(null, E('p', res.message || 'Не удалось сменить режим прокси'), 'warning');
							} else {
								if (ctx.state.proxyData && ctx.state.proxyData.status)
									ctx.state.proxyData.status.mode = m.id;
								ui.addNotification(null, E('p', (res && res.message) || ('Режим прокси переключён: ' + m.label)), 'info');
							}
							fetchProxyData(true);
						}).catch(function(err) {
							ctx.state.proxyModePending = false;
							if (!ctx.root.isConnected) return;
							ui.addNotification(null, E('p', 'Ошибка смены режима: ' + (err ? err.message : '')), 'danger');
							if (ctx.state.activeTab === 'proxy')
								updateProxyTopbarInPlace(ctx.contentEl, ctx.state.proxyData);
						});
					}
				}, m.label);
			});

			var trubaModePill = null;
			var trubaApplyTopBtn = null;
			var stopAction = null;
			if (ctx.state.trubaAvailable) {
				var rawIMode = String(tStat.active_intercept_mode || tStat.intercept_mode || (tStat.low_ram_effective ? 'tproxy' : (tCfgG.intercept_mode || 'tproxy')));
				var iModeTxt = rawIMode === 'tun_auto' ? 'TUN AUTO' : rawIMode.toUpperCase();
				var effScope = String(tStat.effective_scope || '');
				var rawScope = String(tStat.intercept_scope || tCfgG.intercept_scope || 'selective');
				var scopeLbl = (effScope === 'all' || effScope === 'all_fallback' || (!effScope && rawScope === 'all'))
					? 'Full'
					: (effScope === 'selective_realip_ru_bypass' ? 'Fast Path · GeoIP RU' : 'Fast Path');
				var modePillCls = (effScope === 'all_fallback') ? 'warn' : (tStat.low_ram_effective ? 'warn' : 'net');
				var openDiagOnClick = (effScope === 'all_fallback' || effScope === 'selective_realip_ru_bypass' || tStat.config_applied_match === false);
				var modePillTargetTab = openDiagOnClick ? 'diagnostics' : 'settings';
				var effReason = String(tStat.effective_scope_reason || '').trim();
				var modePillTitle = 'Режим перехвата трафика (' + iModeTxt + ' · ' + scopeLbl + (effScope ? (', ' + effScope) : '') + ')' +
					(effReason ? (': ' + effReason) : '') +
					(openDiagOnClick ? ' — нажмите для диагностики' : ' — нажмите для перехода в Параметры ядра');
				trubaModePill = E('span', {
					'role': 'button',
					'tabindex': '0',
					'class': 'xui-tag ' + modePillCls,
					'style': 'cursor:pointer;',
					'title': modePillTitle,
					'click': function() { switchProxySubTab(modePillTargetTab); },
					'keydown': function(ev) {
						if (ev.key === 'Enter' || ev.key === ' ') {
							ev.preventDefault();
							switchProxySubTab(modePillTargetTab);
						}
					}
				}, iModeTxt + ' · ' + scopeLbl + (tStat.low_ram_effective ? ' · Low-RAM' : ''));

				var applyIsBusy = !!(ctx.state.trubaApplying || (ctx.state.trubaActionBusy && (ctx.state.trubaActionOp === 'apply' || ctx.state.trubaActionOp === 'restart')));
				var needsApply = tStat.config_applied_match === false;

				trubaApplyTopBtn = E('button', {
					'type': 'button',
					'id': 'sm-proxy-apply-top-btn',
					'class': 'xui-btn' + (needsApply ? ' primary' : '') + (applyIsBusy ? ' is-busy' : ''),
					'disabled': (ctx.state.trubaActionBusy || ctx.state.trubaApplying || ctx.state.trubaStopping) ? 'disabled' : null,
					'aria-busy': applyIsBusy ? 'true' : null,
					'style': applyIsBusy ? BUSY_BTN_STYLE : null,
					'title': 'Скомпилировать, проверить и запустить/применить конфигурацию прокси (с 15с авто-откатом)',
					'click': function() {
						runProxyAction('apply', {
							initialMessage: 'Запуск сборки...',
							beforeRun: function() {
								return truba_api.saveGlobal({ mode: 'managed', enabled: '1' });
							},
							successMessage: 'Конфигурация прокси применена и запущена!',
							errorPrefix: 'Ошибка применения конфигурации'
						});
					}
				}, [icons.svg('play', { class: 'obs-inline-icon' }), needsApply ? 'Применить изменения' : 'Применить']);

				stopAction = {
					label: 'Остановить',
					icon: 'pause',
					danger: true,
					disabled: ctx.state.trubaActionBusy || ctx.state.trubaStopping || ctx.state.trubaApplying || !tStat.running,
					title: 'Остановить прокси-ядро и вернуть прямой интернет (настройки сохраняются)',
					onClick: function() {
						runProxyAction('stop-proxy', {
							initialMessage: 'Остановка прокси...',
							fallbackFn: function() {
								return (typeof truba_api.stopProxy === 'function')
									? truba_api.stopProxy()
									: truba_api.saveGlobal({ enabled: '0' }).then(function() { return truba_api.restoreNativeInternet(); });
							},
							successMessage: 'Прокси остановлен, восстановлен прямой WAN',
							successType: 'warning',
							errorPrefix: 'Ошибка остановки прокси'
						});
					}
				};
			}

			// Maintenance popover menu via ui_kit.buildPopoverMenu
			var menuTrigger = E('button', {
				'id': 'sm-proxy-maint-trigger',
				'type': 'button',
				'class': 'xui-icon-btn',
				'aria-label': 'Обслуживание Proxy',
				'title': 'Обслуживание и дополнительные действия Proxy'
			}, icons.svg('moreHorizontal', { size: 18, class: 'obs-inline-icon' }));

			var menuItems = [];
			var zUrl = utils.resolveZashboardUrl(cs);
			if (zUrl) {
				menuItems.push({
					label: 'Открыть Zashboard (/ui/)',
					icon: 'externalLink',
					title: 'Открыть веб-интерфейс Zashboard (' + zUrl + ')',
					onClick: function() {
						window.open(zUrl, '_blank', 'noopener,noreferrer');
					}
				});
			}

			menuItems.push({
				label: 'Параметры ядра',
				icon: 'sliders',
				onClick: function() {
					openProxyCore();
				}
			});

			if (apiReady) {
				menuItems.push({ sep: true });
				menuItems.push({
					label: 'Сбросить FakeIP',
					icon: 'refresh',
					title: 'Очистить пул FakeIP в ядре прокси',
					onClick: function(ev) {
						runMaintenanceAction('flush_fakeip', 'Сброс FakeIP', ev && ev.currentTarget);
					}
				});
				menuItems.push({
					label: 'Сбросить DNS кэш',
					icon: 'refresh',
					title: 'Сбросить внутренний DNS кэш прокси-ядра',
					onClick: function(ev) {
						runMaintenanceAction('flush_dns', 'Сброс DNS кэша', ev && ev.currentTarget);
					}
				});
				menuItems.push({
					render: function(popApi) {
						return buildMenuConfirmItem({
							key: 'proxy_maint_reload',
							label: 'Reload конфига',
							promptText: 'Reload конфига?',
							icon: 'refresh',
							title: 'Перезагрузить конфигурацию прокси без полного рестарта',
							onConfirm: function() { runMaintenanceAction('reload_config', 'Reload конфига'); }
						}, popApi.close);
					}
				});
				menuItems.push({
					render: function(popApi) {
						return buildMenuConfirmItem({
							key: 'proxy_maint_restart',
							label: 'Рестарт прокси',
							promptText: 'Рестарт ядра?',
							icon: 'alert',
							danger: true,
							title: 'Перезапустить сервис прокси-ядра',
							onConfirm: function() {
								if (ctx.state.trubaAvailable) {
									runProxyAction('restart', {
										initialMessage: 'Перезапуск ядра...',
										fallbackFn: function() { return api.callProxyMaintenance('restart_service'); },
										successMessage: 'Прокси-ядро перезапущено',
										errorPrefix: 'Ошибка перезапуска прокси'
									});
								} else {
									runMaintenanceAction('restart_service', 'Рестарт прокси');
								}
							}
						}, popApi.close);
					}
				});
				menuItems.push({
					render: function(popApi) {
						return buildMenuConfirmItem({
							key: 'proxy_close_all',
							label: 'Сбросить все сессии',
							promptText: 'Закрыть все?',
							icon: 'close',
							danger: true,
							title: 'Закрыть все активные соединения в Clash/Sing-box',
							onConfirm: function() {
								api.callCloseProxyConn('all').then(function(res) {
									if (res && res.status === 'error') {
										ui.addNotification(null, E('p', res.message || 'Не удалось закрыть сессии'), 'warning');
									} else {
										ui.addNotification(null, E('p', (res && res.message) || 'Все активные proxy-сессии закрыты'), 'info');
									}
									fetchProxyData(true);
								}).catch(function(err) {
									ui.addNotification(null, E('p', 'Ошибка сброса сессий: ' + (err ? err.message : '')), 'danger');
								});
							}
						}, popApi.close);
					}
				});
			}

			if (stopAction) {
				menuItems.push({ sep: true }, stopAction);
				menuItems.push({
					render: function(popApi) {
						return buildMenuConfirmItem({
							key: 'truba_top_restore',
							label: 'Прямой WAN',
							promptText: 'Сбросить прокси?',
							icon: 'shield',
							danger: true,
							title: 'Аварийный сброс перехвата truba-proxy и возврат прямого доступа в интернет (< 2 сек)',
							onConfirm: function() {
								runProxyAction('restore', {
									initialMessage: 'Восстановление прямого WAN...',
									successMessage: 'Прямой доступ в WAN восстановлен',
									successType: 'warning',
									errorPrefix: 'Ошибка Прямой WAN'
								});
							}
						}, popApi.close);
					}
				});
			}

			var menuHandle = ui_kit.buildPopoverMenu(menuTrigger, menuItems, {
				right: true,
				label: 'Обслуживание Proxy'
			});
			_maintMenuHandle = menuHandle;

			var liveActionBadge = ctx.state.trubaActionBusy ? E('span', {
				'id': 'sm-proxy-action-status',
				'class': 'xui-tag net',
				'title': 'Текущий шаг выполнения операции'
			}, [
				icons.svg('spinner', { size: 12, class: 'obs-inline-icon obs-icon-spin' }),
				String(ctx.state.trubaActionText || 'Выполнение...') +
					(ctx.state.trubaActionProgress > 0 ? (' · ' + Math.round(ctx.state.trubaActionProgress) + '%') : '')
			]) : null;

			var topbarCard = E('div', { 'class': 'obs-px-topbar xui-card' }, [
				E('div', { 'class': 'obs-px-topbar-main' }, [
					E('div', { 'class': 'obs-px-topbar-meta' }, utils.notNull([
						trubaModePill,
						stBadge,
						liveActionBadge
					]))
				]),
				E('div', { 'class': 'obs-px-topbar-controls' }, utils.notNull([
					apiReady ? E('div', { 'class': 'xui-seg', 'role': 'group', 'aria-label': 'Режим маршрутизации' }, modeBtns) : null,
					(apiReady && trubaApplyTopBtn) ? E('span', { 'class': 'obs-px-divider', 'aria-hidden': 'true' }) : null,
					trubaApplyTopBtn,
					(apiReady || trubaApplyTopBtn) ? E('span', { 'class': 'obs-px-divider', 'aria-hidden': 'true' }) : null,
					menuHandle.wrap
				]))
			]);

			if (ctx.state.trubaLastActionError && ctx.state.trubaLastActionError.message) {
				var lastErr = ctx.state.trubaLastActionError;
				var errBanner = E('div', {
					'id': 'sm-proxy-action-error',
					'class': 'xui-alert err',
					'style': 'justify-content:space-between;align-items:center;flex-wrap:wrap;margin-top:8px;'
				}, [
					E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex:1 1 280px;min-width:0;' }, [
						icons.svg('alert', { size: 15, class: 'obs-inline-icon' }),
						E('div', { 'style': 'word-break:break-word;' }, (lastErr.prefix ? (lastErr.prefix + ': ') : '') + lastErr.message)
					]),
					E('div', { 'class': 'xui-toolbar-right' }, [
						E('button', {
							'type': 'button',
							'class': 'xui-btn sm',
							'click': function() { openPanelLogs(); }
						}, 'Открыть логи панели'),
						E('button', {
							'type': 'button',
							'class': 'xui-icon-btn',
							'aria-label': 'Скрыть ошибку',
							'click': function() {
								ctx.state.trubaLastActionError = null;
								updateProxyTopbarInPlace(ctx.contentEl, ctx.state.proxyData);
							}
						}, icons.svg('close', { size: 14 }))
					])
				]);
				return E('div', {}, [topbarCard, errBanner]);
			}

			return topbarCard;
		}

		function buildProxyDiagCardEl(data, errText) {
			var tStat = ctx.state.trubaStatus || truba_api.getLastStatus() || {};
			var title;
			var desc;
			if (!tStat.running) {
				title = 'Прокси-ядро остановлено';
				desc = 'Добавьте узлы или подписки во вкладке «Узлы и подписки», настройте правила в «Маршруты» и нажмите «Применить» вверху для запуска.';
			} else if (errText && !data) {
				title = 'Ожидание статистики от прокси-ядра';
				desc = 'Ядро запущено, сбор live-метрик инициализируется…';
			} else {
				title = 'Ожидание live-метрик прокси-ядра';
				desc = 'Ядро работает; телеметрия подключений появится сразу после инициализации внутреннего контроллера.';
			}

			var actions = utils.notNull([
				E('button', {
					'type': 'button',
					'class': 'xui-btn primary',
					'click': function() { switchProxySubTab('outbounds'); }
				}, 'Узлы и подписки'),
				E('button', {
					'type': 'button',
					'class': 'xui-btn ghost',
					'click': function() { switchProxySubTab('routing'); }
				}, 'Маршруты'),
				E('button', {
					'type': 'button',
					'class': 'xui-btn ghost',
					'click': openProxyCore
				}, 'Параметры ядра'),
				E('button', {
					'type': 'button',
					'class': 'xui-btn ghost',
					'click': function() { fetchTrubaStatus(true); fetchProxyData(true); }
				}, 'Обновить')
			]);

			return E('div', { 'class': 'xui-alert info', 'style': 'margin-bottom:12px;flex-direction:column;gap:10px;' }, [
				E('div', { 'style': 'display:flex;align-items:center;gap:8px;font-size:var(--xui-text-md);font-weight:600;color:var(--obs-text);' }, [
					icons.svg('alert', { size: 15, class: 'obs-inline-icon' }),
					title
				]),
				E('div', { 'style': 'color:var(--obs-text2);font-size:var(--xui-text-sm);' }, desc),
				E('div', { 'class': 'xui-toolbar-left' }, actions)
			]);
		}

		function setKpiSpeed(el, direction, bps) {
			var parts = utils.fmtBitsSpeed(bps).split(' ');
			el.replaceChildren(document.createTextNode(direction + ' ' + parts[0] + ' '),
				E('span', { 'class': 'xui-speed-unit' }, parts[1]));
			return el;
		}

		function buildProxyKpiEl(data) {
			var sum = (data && data.summary) || {};
			var cs = (data && data.status) || {};
			var tStat = ctx.state.trubaStatus || truba_api.getLastStatus() || {};
			var conns = (data && Array.isArray(data.connections)) ? data.connections : [];
			var byOut = (data && Array.isArray(data.by_outbound)) ? data.by_outbound : [];
			var topOut = byOut.length ? byOut[0] : null;
			var topOutMeta = topOut ? resolveProxyNodeMeta(topOut.name) : null;
			var actConns = sum.active_connections != null ? Number(sum.active_connections) : conns.length;
			var totDl = Number(sum.total_dl_bytes) || 0;
			var totUl = Number(sum.total_ul_bytes) || 0;
			var memInUse = Number(sum.memory_inuse) || 0;
			var modeTxt = cs.mode ? String(cs.mode).toUpperCase() : 'RULE';
			var cleanEngineVer = formatCleanEngineVersion(cs, tStat);

			return E('div', { 'class': 'xui-dash-kpis' }, [
				E('div', { 'class': 'xui-dash-kpi' }, [
					E('div', { 'class': 'xui-dash-kpi-head' }, [
						E('span', { 'class': 'xui-dash-kpi-label' }, 'Скорость Proxy'),
						E('span', { 'class': 'xui-tag net' }, 'Live')
					]),
					E('div', { 'class': 'xui-dash-kpi-val xui-kpi-pair' }, [
						setKpiSpeed(E('span', { 'id': 'sm-proxy-kpi-dl-bps', 'class': 'sm-text-rx' }), '↓', sum.dl_bps),
						setKpiSpeed(E('span', { 'id': 'sm-proxy-kpi-ul-bps', 'class': 'sm-text-tx' }), '↑', sum.ul_bps)
					]),
					E('div', { 'class': 'xui-dash-kpi-sub' }, 'Суммарная текущая скорость')
				]),
				E('div', { 'class': 'xui-dash-kpi' }, [
					E('div', { 'class': 'xui-dash-kpi-head' }, [
						E('span', { 'class': 'xui-dash-kpi-label' }, 'Активные сессии'),
						topOutMeta ? E('span', { 'class': 'xui-tag ' + (topOutMeta.isDirect ? 'direct' : 'net'), 'title': topOut.name }, utils.middleTruncate(topOutMeta.shortName, 16)) : null
					]),
					E('div', { 'id': 'sm-proxy-kpi-conns', 'class': 'xui-dash-kpi-val' }, String(actConns)),
					E('div', { 'class': 'xui-dash-kpi-sub', 'title': topOut ? (topOutMeta.name + ' (' + topOut.name + ')') : '' },
						topOut ? ('Лидер: ' + utils.middleTruncate(topOutMeta.shortName, 20) + ' · ' + (topOut.active_conns || 0) + ' сес.') : 'Нет активных соединений')
				]),
				E('div', { 'class': 'xui-dash-kpi' }, [
					E('div', { 'class': 'xui-dash-kpi-head' }, [
						E('span', { 'class': 'xui-dash-kpi-label' }, 'Суммарный трафик'),
						E('span', { 'id': 'sm-proxy-kpi-total-badge', 'class': 'xui-tag count' }, utils.fmtBytes(totDl + totUl))
					]),
					E('div', { 'class': 'xui-dash-kpi-val xui-kpi-pair' }, [
						E('span', { 'id': 'sm-proxy-kpi-total-dl', 'class': 'sm-text-rx' }, '↓ ' + utils.fmtBytes(totDl)),
						E('span', { 'id': 'sm-proxy-kpi-total-ul', 'class': 'sm-text-tx' }, '↑ ' + utils.fmtBytes(totUl))
					]),
					E('div', { 'class': 'xui-dash-kpi-sub' }, 'Накоплено с запуска ядра')
				]),
				E('div', { 'class': 'xui-dash-kpi' }, [
					E('div', { 'class': 'xui-dash-kpi-head' }, [
						E('span', { 'class': 'xui-dash-kpi-label' }, 'Память и ядро'),
						E('span', { 'class': 'xui-tag direct' }, modeTxt)
					]),
					E('div', { 'class': 'xui-dash-kpi-val' }, memInUse > 0 ? utils.fmtBytes(memInUse) : modeTxt),
					E('div', { 'class': 'xui-dash-kpi-sub', 'title': cleanEngineVer }, cleanEngineVer)
				])
			]);
		}

		function buildProxyGroupsEl(data) {
			var groups = (data && Array.isArray(data.groups)) ? data.groups : [];
			var nodesDelay = (data && data.nodes_delay) || {};
			var byOut = (data && Array.isArray(data.by_outbound)) ? data.by_outbound : [];
			var cfg = ctx.state.trubaConfig || {};

			var statsByTag = {};
			byOut.forEach(function(item) {
				if (item && item.name) statsByTag[item.name] = item;
			});

			var cfgOutbounds = Array.isArray(cfg.outbounds) ? cfg.outbounds : [];
			var standaloneOutboundTags = {};
			var explicitGroupTags = {};
			cfgOutbounds.forEach(function(o) {
				if (!o || o.enabled === '0' || o.enabled === false) return;
				var oid = String(o.id || o['.name'] || '').trim();
				if (!oid || o.type === 'block') return;
				var ot = String(o.type || '').toLowerCase();
				if (ot === 'selector' || ot === 'urltest') {
					explicitGroupTags[oid] = true;
				} else {
					standaloneOutboundTags[oid] = true;
				}
			});

			var cfgSubs = Array.isArray(cfg.subscriptions) ? cfg.subscriptions : [];
			var subByTag = {};
			cfgSubs.forEach(function(s) {
				if (!s || s.enabled === '0' || s.enabled === false) return;
				var sid = String(s.id || s['.name'] || '').trim();
				if (sid) subByTag[sid] = s;
			});

			var groupByName = {};
			groups.forEach(function(grp) {
				if (!grp || !grp.name) return;
				groupByName[grp.name] = grp;
			});

			// Ownership mapping: link child nodes from subscriptions/groups inside their parent container
			// so dynamic subscription nodes (e.g. without_white_list under anasma) render INSIDE the subscription.
			var subOwnerOf = {};
			var containerChildTags = {};
			function assignChildrenForContainer(containerTag) {
				var grp = groupByName[containerTag];
				if (!grp) return;
				var list = [];
				var seenLocal = {};
				if (Array.isArray(grp.all)) {
					grp.all.forEach(function(n) {
						var nt = String(n || '').trim();
						if (!nt || seenLocal[nt] || nt.toLowerCase() === 'global') return;
						seenLocal[nt] = true;
						list.push(nt);
					});
				}
				if (grp.now) {
					var nw = String(grp.now).trim();
					if (nw && !seenLocal[nw] && nw.toLowerCase() !== 'global') {
						seenLocal[nw] = true;
						list.unshift(nw);
					}
				}
				containerChildTags[containerTag] = list;
				list.forEach(function(nt) {
					var lc = nt.toLowerCase();
					if (lc === 'direct' || lc === 'block' || lc === 'reject') return;
					if (subByTag[nt] || explicitGroupTags[nt] || standaloneOutboundTags[nt] || /^iface_/.test(nt)) return;
					if (!subOwnerOf[nt] || (grp.now === nt && subByTag[containerTag])) {
						subOwnerOf[nt] = containerTag;
					}
				});
			}
			cfgSubs.forEach(function(s) {
				if (!s || s.enabled === '0' || s.enabled === false) return;
				var sid = String(s.id || s['.name'] || '').trim();
				if (sid) assignChildrenForContainer(sid);
			});
			groups.forEach(function(grp) {
				if (!grp || !grp.name) return;
				if (String(grp.name).toLowerCase() === 'global') return;
				if (!subByTag[grp.name]) assignChildrenForContainer(grp.name);
			});

			var nodeOrder = [];
			var seenTags = {};
			function registerTag(t) {
				var tag = String(t || '').trim();
				if (!tag || seenTags[tag] || tag.toLowerCase() === 'global') return;
				seenTags[tag] = true;
				nodeOrder.push(tag);
			}

			cfgOutbounds.forEach(function(o) {
				if (!o || o.enabled === '0' || o.enabled === false) return;
				if (o.type === 'block') return;
				registerTag(o.id || o['.name']);
			});
			cfgSubs.forEach(function(s) {
				if (!s || s.enabled === '0' || s.enabled === false) return;
				registerTag(s.id || s['.name']);
			});
			groups.forEach(function(grp) {
				if (!grp || !grp.name) return;
				if (String(grp.name).toLowerCase() === 'global') return;
				registerTag(grp.name);
			});
			byOut.forEach(function(item) {
				if (item && item.name && !subOwnerOf[item.name]) registerTag(item.name);
			});
			groups.forEach(function(grp) {
				if (!grp) return;
				if (grp.now && !subOwnerOf[grp.now]) registerTag(grp.now);
				if (Array.isArray(grp.all)) {
					grp.all.forEach(function(n) {
						if (n && !subOwnerOf[n]) registerTag(n);
					});
				}
			});

			var activeInGroup = {};
			groups.forEach(function(grp) {
				if (grp && grp.now) activeInGroup[grp.now] = true;
			});

			var testableTags = [];
			var seenTestable = {};
			function addTestableTag(tag, meta) {
				if (!tag || seenTestable[tag]) return;
				if (!meta) meta = resolveProxyNodeMeta(tag);
				if (meta.isDirect || meta.isBlock || meta.isGlobal) return;
				var children = containerChildTags[tag];
				if (meta.isGroup && Array.isArray(children) && children.length) {
					children.forEach(function(ct) { addTestableTag(ct, resolveProxyNodeMeta(ct)); });
					return;
				}
				seenTestable[tag] = true;
				testableTags.push(tag);
			}

			function buildNodeStats(tag) {
				var meta = resolveProxyNodeMeta(tag);
				var st = statsByTag[tag] || null;
				var actConns = st ? (Number(st.active_conns) || 0) : 0;
				var dlBps = st ? (Number(st.dl_bps) || 0) : 0;
				var ulBps = st ? (Number(st.ul_bps) || 0) : 0;
				var dlBytes = st ? (Number(st.dl_bytes) || 0) : 0;
				var ulBytes = st ? (Number(st.ul_bytes) || 0) : 0;
				var hasTraffic = actConns > 0 || (dlBps + ulBps) > 0;
				var delayVal = nodesDelay[tag];
				var isTesting = !!ctx.state.proxyDelaysTesting[tag];
				var delayMeta = getProxyDelayMeta(delayVal, isTesting);
				var isTimeout = !isTesting && delayVal !== undefined && delayVal !== '' && Number(delayVal) <= 0;
				var isReady = !isTesting && delayVal !== undefined && Number(delayVal) > 0;
				return {
					tag: tag,
					meta: meta,
					actConns: actConns,
					dlBps: dlBps,
					ulBps: ulBps,
					dlBytes: dlBytes,
					ulBytes: ulBytes,
					hasTraffic: hasTraffic,
					isSelectedInGroup: !!activeInGroup[tag],
					delayVal: delayVal,
					isTesting: isTesting,
					delayMeta: delayMeta,
					isTimeout: isTimeout,
					isReady: isReady
				};
			}

			var nodeEntries = nodeOrder.map(function(tag) {
				var entry = buildNodeStats(tag);
				addTestableTag(tag, entry.meta);
				if (entry.meta.isGroup && containerChildTags[tag]) {
					var grp = groupByName[tag];
					var cTags = containerChildTags[tag];
					var seenAgg = {};
					seenAgg[tag] = true;
					var childEntries = [];
					var bestChildDelay = null;
					var anyChildTesting = false;
					var anyChildTimeout = false;
					cTags.forEach(function(ct) {
						var ce = buildNodeStats(ct);
						childEntries.push(ce);
						if (!seenAgg[ct]) {
							seenAgg[ct] = true;
							entry.actConns += ce.actConns;
							entry.dlBps += ce.dlBps;
							entry.ulBps += ce.ulBps;
							entry.dlBytes += ce.dlBytes;
							entry.ulBytes += ce.ulBytes;
						}
						if (ce.isTesting) anyChildTesting = true;
						if (ce.isReady && (bestChildDelay == null || Number(ce.delayVal) < bestChildDelay)) {
							bestChildDelay = Number(ce.delayVal);
						} else if (ce.isTimeout) {
							anyChildTimeout = true;
						}
					});
					entry.childEntries = childEntries;
					entry.groupInfo = grp || null;
					entry.hasTraffic = entry.actConns > 0 || (entry.dlBps + entry.ulBps) > 0;
					var activeChild = (grp && grp.now) ? childEntries.find(function(ce) { return ce.tag === grp.now; }) : null;
					if (activeChild && (activeChild.isTesting || activeChild.delayMeta)) {
						entry.delayVal = activeChild.delayVal;
						entry.isTesting = activeChild.isTesting;
						entry.delayMeta = activeChild.delayMeta;
						entry.isTimeout = activeChild.isTimeout;
						entry.isReady = activeChild.isReady;
					} else if (!entry.delayMeta && !entry.isTesting) {
						if (anyChildTesting) {
							entry.isTesting = true;
							entry.delayMeta = getProxyDelayMeta(null, true);
						} else if (bestChildDelay != null) {
							entry.delayVal = bestChildDelay;
							entry.isReady = true;
							entry.delayMeta = getProxyDelayMeta(bestChildDelay, false);
						} else if (anyChildTimeout) {
							entry.isTimeout = true;
							entry.delayMeta = getProxyDelayMeta(0, false);
						}
					}
				}
				return entry;
			});

			nodeEntries.sort(function(a, b) {
				if (a.meta.isDirect !== b.meta.isDirect) return a.meta.isDirect ? 1 : -1;
				if (a.meta.isBlock !== b.meta.isBlock) return a.meta.isBlock ? 1 : -1;
				if (a.hasTraffic !== b.hasTraffic) return a.hasTraffic ? -1 : 1;
				if (a.actConns !== b.actConns) return b.actConns - a.actConns;
				if (a.isReady !== b.isReady) return a.isReady ? -1 : 1;
				if (a.isTimeout !== b.isTimeout) return a.isTimeout ? 1 : -1;
				return a.meta.name.localeCompare(b.meta.name);
			});

			var workingCount = nodeEntries.filter(function(n) { return n.hasTraffic || n.isReady; }).length;
			var anyTesting = testableTags.some(function(t) { return !!ctx.state.proxyDelaysTesting[t]; });

			var testAllBtn = testableTags.length ? E('button', {
				'type': 'button',
				'class': 'xui-btn sm ghost',
				'disabled': anyTesting ? 'disabled' : null,
				'title': 'Проверить задержку всех прокси-узлов (результаты появятся рядом с секциями)',
				'click': function() {
					runBatchProxyDelayTests(testableTags);
				}
			}, anyTesting
				? [icons.svg('spinner', { size: 12, class: 'obs-inline-icon obs-icon-spin' }), 'Проверка...']
				: [icons.svg('zap', { size: 12, class: 'obs-inline-icon' }), 'Проверить все']) : null;

			function buildSectionPingBadge(list) {
				var tags = [];
				var seenSec = {};
				(list || []).forEach(function(n) {
					if (Array.isArray(n.childEntries) && n.childEntries.length) {
						n.childEntries.forEach(function(ce) {
							if (ce.tag && !seenSec[ce.tag] && !ce.meta.isDirect && !ce.meta.isBlock) {
								seenSec[ce.tag] = true;
								tags.push(ce.tag);
							}
						});
					} else if (n.tag && !seenSec[n.tag] && !n.meta.isDirect && !n.meta.isBlock) {
						seenSec[n.tag] = true;
						tags.push(n.tag);
					}
				});
				if (!tags.length) return null;
				var testingCnt = 0;
				var readyDelays = [];
				var timeoutCnt = 0;
				tags.forEach(function(t) {
					if (ctx.state.proxyDelaysTesting[t]) {
						testingCnt++;
					} else {
						var dv = nodesDelay[t];
						if (dv !== undefined && dv !== '') {
							if (Number(dv) > 0) readyDelays.push(Number(dv));
							else timeoutCnt++;
						}
					}
				});
				if (testingCnt > 0) {
					var done = readyDelays.length + timeoutCnt;
					return E('span', { 'class': 'xui-tag warn' },
						tags.length > 1 ? ('Пинг: ' + done + '/' + tags.length + '…') : 'Тест…');
				}
				if (readyDelays.length > 0) {
					var minMs = Math.min.apply(null, readyDelays);
					var dm = getProxyDelayMeta(minMs, false);
					var lbl = tags.length === 1 ? dm.text : ('Пинг: от ' + dm.text);
					return E('span', {
						'class': 'xui-tag ' + (dm ? dm.tagCls : 'direct'),
						'title': 'Результаты замера секции (' + readyDelays.length + '/' + tags.length + ' доступно)'
					}, lbl);
				}
				if (timeoutCnt > 0) {
					return E('span', { 'class': 'xui-tag block' }, 'Пинг: таймаут');
				}
				return null;
			}

			function formatCompactRates(n) {
				if (n.dlBps > 0 || n.ulBps > 0) {
					return E('span', { 'class': 'xui-dash-node-rates' }, [
						E('span', { 'class': 'sm-text-rx' }, '↓ ' + utils.fmtBitsSpeed(n.dlBps)),
						E('span', { 'class': 'sm-text-muted' }, '·'),
						E('span', { 'class': 'sm-text-tx' }, '↑ ' + utils.fmtBitsSpeed(n.ulBps))
					]);
				}
				if (n.dlBytes > 0 || n.ulBytes > 0) {
					return E('span', { 'class': 'xui-dash-node-rates sm-text-muted' },
						'↓ ' + utils.fmtBytes(n.dlBytes) + ' · ↑ ' + utils.fmtBytes(n.ulBytes));
				}
				return E('span', { 'class': 'xui-dash-node-rates sm-text-muted' }, 'Ожидание');
			}

			function buildDelayTag(delayMeta, isTesting) {
				if (isTesting) return E('span', { 'class': 'xui-tag warn' }, 'Тест…');
				if (!delayMeta) return null;
				if (delayMeta.text === 'таймаут') return E('span', { 'class': 'xui-tag block' }, 'таймаут');
				return E('span', { 'class': 'xui-tag addr ' + (delayMeta.tagCls || 'muted') }, delayMeta.text);
			}

			function renderNodeCard(n) {
				var isFiltered = ctx.state.proxyOutboundFilter === n.tag;
				var dotCls = 'xui-dash-dot';
				var statusBadge;
				if (n.isTesting) {
					dotCls += ' warn';
					statusBadge = null;
				} else if (n.isTimeout) {
					dotCls += ' err';
					statusBadge = null;
				} else if (n.hasTraffic) {
					dotCls += ' working';
					statusBadge = E('span', { 'class': 'xui-tag direct' }, 'Работает · ' + n.actConns);
				} else if (n.isReady) {
					dotCls += ' ok';
					statusBadge = E('span', { 'class': 'xui-tag direct' }, 'Готов');
				} else if (n.meta.isDirect) {
					dotCls += ' ok';
					statusBadge = E('span', { 'class': 'xui-tag muted' }, 'Прямой');
				} else {
					statusBadge = E('span', { 'class': 'xui-tag muted' }, 'Ожидание');
				}

				var delayChip = buildDelayTag(n.delayMeta, n.isTesting);
				var cardCls = 'xui-dash-node is-clickable'
					+ (n.hasTraffic ? ' is-working' : '')
					+ (n.isTimeout ? ' is-error' : '')
					+ (isFiltered ? ' is-selected' : '');

				return E('div', {
					'role': 'button',
					'tabindex': '0',
					'class': cardCls,
					'title': n.meta.name + (n.meta.name !== n.tag ? (' (' + n.tag + ')') : '') + ' — нажмите для фильтрации соединений',
					'click': function() {
						ctx.state.proxyOutboundFilter = isFiltered ? '' : n.tag;
						refreshProxyConnsOnly();
						updateProxyGroupsInPlace(ctx.contentEl, ctx.state.proxyData);
					},
					'keydown': function(ev) {
						if ((ev.key === 'Enter' || ev.key === ' ') && ev.target === ev.currentTarget) {
							ev.preventDefault();
							ctx.state.proxyOutboundFilter = isFiltered ? '' : n.tag;
							refreshProxyConnsOnly();
							updateProxyGroupsInPlace(ctx.contentEl, ctx.state.proxyData);
						}
					}
				}, [
					E('div', { 'class': 'xui-dash-node-top' }, [
						E('div', { 'class': 'xui-dash-node-title' }, [
							E('span', { 'class': dotCls, 'aria-hidden': 'true' }),
							E('span', { 'class': 'xui-dash-node-name' }, n.meta.name)
						]),
						E('div', { 'class': 'xui-dash-tags' }, utils.notNull([
							delayChip,
							n.meta.hasRawJson ? E('span', { 'class': 'xui-tag attr', 'title': 'Настроено через JSON (sing-box)' }, 'JSON') : null,
							E('span', { 'class': 'xui-tag ' + n.meta.protoCls }, n.meta.proto)
						]))
					]),
					E('div', { 'class': 'xui-dash-node-sub', 'title': n.meta.sub }, n.meta.sub),
					E('div', { 'class': 'xui-dash-node-foot' }, [
						formatCompactRates(n),
						E('div', { 'class': 'xui-dash-tags' }, utils.notNull([statusBadge]))
					])
				]);
			}

			function renderSubscriptionCard(n) {
				var grp = n.groupInfo || null;
				var gName = (grp && grp.name) ? grp.name : n.tag;
				var gNow = (grp && grp.now) ? grp.now : '';
				var gType = String((grp && grp.type) || n.meta.groupMode || '').toLowerCase();
				var isSelector = (gType === 'selector');
				var modeLabel = isSelector ? 'Selector' : (gType === 'urltest' ? 'URLTest' : '');
				var children = Array.isArray(n.childEntries) ? n.childEntries : [];
				var isFiltered = (ctx.state.proxyOutboundFilter === n.tag) || (gNow && ctx.state.proxyOutboundFilter === gNow);

				var dotCls = 'xui-dash-dot';
				if (n.isTesting) dotCls += ' warn';
				else if (n.isTimeout && !n.hasTraffic) dotCls += ' err';
				else if (n.hasTraffic) dotCls += ' working';
				else if (n.isReady) dotCls += ' ok';

				var statusBadge = n.hasTraffic
					? E('span', { 'class': 'xui-tag direct' }, 'Работает · ' + n.actConns)
					: (n.isReady
						? E('span', { 'class': 'xui-tag direct' }, 'Готов')
						: (n.isTimeout ? null : E('span', { 'class': 'xui-tag muted' }, 'Ожидание')));
				var delayBadge = buildDelayTag(n.delayMeta, n.isTesting);

				var isExpanded = !!ctx.state.proxyGroupExpanded[gName];
				var groupLimit = 5;
				var isLarge = children.length > groupLimit;
				var visibleChildren = children;
				if (isLarge && !isExpanded) {
					visibleChildren = children.slice(0, groupLimit);
					if (gNow) {
						var hasActiveInSlice = visibleChildren.some(function(ce) { return ce.tag === gNow; });
						if (!hasActiveInSlice) {
							var activeCe = children.find(function(ce) { return ce.tag === gNow; });
							if (activeCe) visibleChildren[visibleChildren.length - 1] = activeCe;
						}
					}
				}
				var toggleBtn = isLarge ? E('button', {
					'type': 'button',
					'class': 'xui-btn sm ghost',
					'style': 'padding:2px 7px;min-height:22px;font-size:11px;',
					'click': function(ev) {
						if (ev && ev.stopPropagation) ev.stopPropagation();
						ctx.state.proxyGroupExpanded[gName] = !isExpanded;
						updateProxyGroupsInPlace(ctx.contentEl, ctx.state.proxyData);
					}
				}, isExpanded ? 'Свернуть' : ('+' + (children.length - visibleChildren.length))) : null;

				var cardCls = 'xui-dash-subcard'
					+ (n.hasTraffic ? ' is-working' : '')
					+ (isFiltered ? ' is-selected' : '');

				var childNodesEl = children.length ? E('div', {
					'class': 'xui-dash-subnodes',
					'data-proxy-group': gName,
					'data-proxy-scrollable': (isExpanded && isLarge) ? '1' : '0'
				}, visibleChildren.map(function(ce) {
					var isCur = (ce.tag === gNow);
					var isChildFiltered = (ctx.state.proxyOutboundFilter === ce.tag);
					var cDot = 'xui-dash-dot';
					if (ce.isTesting) cDot += ' warn';
					else if (ce.isTimeout) cDot += ' err';
					else if (ce.hasTraffic) cDot += ' working';
					else if (ce.isReady || isCur) cDot += ' ok';
					var cDelayBadge = buildDelayTag(ce.delayMeta, ce.isTesting);
					var cInfoParts = [];
					if (ce.actConns > 0) cInfoParts.push(ce.actConns + ' сес.');
					if (ce.dlBps > 0 || ce.ulBps > 0) {
						if (ce.dlBps > 0) cInfoParts.push('↓ ' + utils.fmtBitsSpeed(ce.dlBps));
						if (ce.ulBps > 0) cInfoParts.push('↑ ' + utils.fmtBitsSpeed(ce.ulBps));
					}
					var chipTitle = isSelector
						? (isCur ? ('Активный узел · нажмите для фильтрации «' + ce.meta.name + '»') : ('Переключить «' + n.meta.name + '» → «' + ce.meta.name + '»'))
						: ('Нажмите для фильтрации соединений «' + ce.meta.name + '»');

					return E('button', {
						'type': 'button',
						'class': 'xui-dash-subnode' + (isCur ? ' is-active' : '') + (isChildFiltered ? ' is-filtered' : '') + (ce.isTimeout ? ' is-error' : ''),
						'aria-pressed': isCur ? 'true' : 'false',
						'title': chipTitle,
						'click': function(ev) {
							if (ev && ev.stopPropagation) ev.stopPropagation();
							if (isSelector && !isCur) {
								api.callSelectProxyNode(gName, ce.tag).then(function(res) {
									if (!ctx.root.isConnected) return;
									if (res && res.status === 'error') {
										ui.addNotification(null, E('p', res.message || ('Не удалось выбрать ' + ce.meta.name)), 'warning');
									} else if (grp) {
										grp.now = ce.tag;
									}
									fetchProxyData(true);
								}).catch(function(err) {
									ui.addNotification(null, E('p', 'Ошибка выбора узла: ' + (err ? err.message : '')), 'danger');
								});
							} else {
								ctx.state.proxyOutboundFilter = isChildFiltered ? '' : ce.tag;
								refreshProxyConnsOnly();
								updateProxyGroupsInPlace(ctx.contentEl, ctx.state.proxyData);
							}
						}
					}, utils.notNull([
						isCur && isSelector ? icons.svg('check', { size: 11, class: 'obs-inline-icon' }) : E('span', { 'class': cDot, 'style': 'margin:0;', 'aria-hidden': 'true' }),
						E('span', { 'class': 'xui-dash-subnode-name' }, ce.meta.shortName || ce.meta.name),
						cInfoParts.length ? E('span', { 'class': 'xui-dash-subnode-meta' }, cInfoParts.join(' · ')) : null,
						cDelayBadge
					]));
				})) : null;

				return E('div', { 'class': cardCls }, utils.notNull([
					E('div', { 'class': 'xui-dash-subcard-head' }, [
						E('div', {
							'class': 'xui-dash-subcard-left',
							'role': 'button',
							'tabindex': '0',
							'title': 'Нажмите для фильтрации соединений «' + n.meta.name + '»',
							'click': function() {
								var filterKey = n.tag;
								ctx.state.proxyOutboundFilter = (ctx.state.proxyOutboundFilter === filterKey) ? '' : filterKey;
								refreshProxyConnsOnly();
								updateProxyGroupsInPlace(ctx.contentEl, ctx.state.proxyData);
							}
						}, utils.notNull([
							E('span', { 'class': dotCls, 'style': 'margin:0;', 'aria-hidden': 'true' }),
							E('strong', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, n.meta.name),
							E('span', { 'class': 'xui-tag ' + n.meta.protoCls }, n.meta.proto),
							modeLabel ? E('span', { 'class': 'xui-tag count' }, modeLabel) : null,
							children.length ? E('span', { 'class': 'xui-tag muted' }, String(children.length) + ' узл.') : null
						])),
						E('div', { 'class': 'xui-dash-subcard-right' }, utils.notNull([
							formatCompactRates(n),
							delayBadge,
							statusBadge,
							toggleBtn
						]))
					]),
					childNodesEl
				]));
			}

			var domainDefs = [
				{ key: 'proxy', title: 'Прокси-узлы' },
				{ key: 'subscription', title: 'Подписки и группы' },
				{ key: 'interface', title: 'Интерфейсы роутера' },
				{ key: 'system', title: 'Прямой выход' }
			];
			var domainBuckets = { proxy: [], subscription: [], interface: [], system: [] };
			nodeEntries.forEach(function(n) {
				var dk = (n.meta && n.meta.domain && domainBuckets[n.meta.domain]) ? n.meta.domain : 'proxy';
				domainBuckets[dk].push(n);
			});
			var domainSections = [];
			domainDefs.forEach(function(def) {
				var list = domainBuckets[def.key];
				if (!list || !list.length) return;
				var domWorking = list.filter(function(n) { return n.hasTraffic || n.isReady; }).length;
				var secPingBadge = buildSectionPingBadge(list);
				var bodyEl = (def.key === 'subscription')
					? E('div', { 'class': 'xui-dash-subcards' }, list.map(renderSubscriptionCard))
					: E('div', { 'class': 'xui-dash-nodes-grid' }, list.map(renderNodeCard));
				domainSections.push(E('div', { 'class': 'xui-dash-domain-sec' }, [
					E('div', { 'class': 'xui-dash-domain-head' }, [
						E('span', { 'class': 'xui-dash-domain-title' }, def.title),
						E('div', { 'class': 'xui-dash-tags' }, utils.notNull([
							secPingBadge,
							E('span', { 'class': 'xui-tag ' + (domWorking > 0 ? 'direct' : 'muted') }, 'Активно: ' + domWorking + ' / ' + list.length)
						]))
					]),
					bodyEl
				]));
			});

			var needSpecial = [];
			cfgOutbounds.forEach(function(o) {
				if (!o || o.enabled === '0' || o.enabled === false || o.enabled === 0) return;
				var jo = parseOutboundRawJson(o);
				var pt = String(o.type || (jo && jo.type) || '').toLowerCase();
				var isAwg = pt === 'amneziawg' || (pt === 'wireguard' && jo && (jo.jc != null || jo.jmin != null || jo.s1 != null || jo.h1 != null));
				if (pt === 'masque' && needSpecial.indexOf('masque') < 0) needSpecial.push('masque');
				if (pt === 'trusttunnel' && needSpecial.indexOf('trusttunnel') < 0) needSpecial.push('trusttunnel');
				if (isAwg && needSpecial.indexOf('AWG') < 0) needSpecial.push('AWG');
			});
			var engineHintEl = null;
			if (needSpecial.length) {
				var tStat = ctx.state.trubaStatus || truba_api.getLastStatus() || {};
				var eng = (tStat.engine && typeof tStat.engine === 'object') ? tStat.engine : {};
				var engVar = String(eng.engine_variant || '').toLowerCase();
				var feats = (eng.features && typeof eng.features === 'object') ? eng.features : {};
				var isLx = engVar.indexOf('sing-box-lx') >= 0;
				var isExt = engVar.indexOf('sing-box-extended') >= 0;
				var missingLx = (needSpecial.indexOf('trusttunnel') >= 0 && !isLx && !feats.trusttunnel) ||
					((needSpecial.indexOf('masque') >= 0 || needSpecial.indexOf('AWG') >= 0) && !isLx && !isExt && !feats.masque && !feats.amnezia);
				if (eng.found && missingLx) {
					engineHintEl = E('div', { 'class': 'xui-alert warn', 'style': 'margin-bottom:8px;justify-content:space-between;flex-wrap:wrap;gap:8px;' }, [
						E('span', {}, 'Узлы (' + needSpecial.join(' / ') + ') требуют движок sing-box-lx (поддерживает masque / trusttunnel / AWG). Текущий движок: ' + (eng.engine_variant || 'sing-box') + '.'),
						E('button', { 'type': 'button', 'class': 'xui-btn sm', 'click': openProxyCore }, 'Настройки ядра')
					]);
				}
			}

			var bodyChildren = [];
			if (engineHintEl) bodyChildren.push(engineHintEl);
			if (domainSections.length) {
				domainSections.forEach(function(sec) { bodyChildren.push(sec); });
			} else {
				bodyChildren.push(E('div', { 'class': 'xui-dash-empty' }, 'Нет настроенных прокси-узлов. Добавьте сервер или подписку во вкладке «Узлы и подписки».'));
			}

			return E('div', { 'class': 'xui-card' }, [
				E('div', { 'class': 'xui-card-head' }, [
					E('div', { 'class': 'xui-dash-head-left' }, [
						ui_kit.makeHeading(3, 'Узлы и статус работы'),
						E('span', { 'class': 'xui-tag ' + (workingCount > 0 ? 'direct' : 'muted') },
							'Активно: ' + workingCount + ' / ' + nodeEntries.length)
					]),
					E('div', { 'class': 'xui-dash-head-right' }, utils.notNull([testAllBtn]))
				]),
				E('div', { 'class': 'xui-card-body', 'style': 'display:flex;flex-direction:column;gap:8px;' }, bodyChildren)
			]);
		}

		function analyticsRows(items, key) {
			return ctx.state['proxyExpanded_' + key] ? items : items.slice(0, 5);
		}

		function analyticsToggle(items, key) {
			if (items.length <= 5) return null;
			var expanded = !!ctx.state['proxyExpanded_' + key];
			return E('button', {
				'type': 'button',
				'class': 'xui-btn sm ghost',
				'aria-expanded': expanded ? 'true' : 'false',
				'click': function() {
					ctx.state['proxyExpanded_' + key] = !expanded;
					updateProxyAnalyticsInPlace(ctx.contentEl, ctx.state.proxyData);
				}
			}, expanded ? 'Свернуть до 5' : 'Показать все (' + items.length + ')');
		}

		function buildProxyShareBarList(items, mode) {
			var list = Array.isArray(items) ? items : [];
			if (!list.length) {
				return E('div', { 'class': 'xui-dash-empty' }, 'Нет активного трафика');
			}
			var totalSpeed = 0;
			var totalBytes = 0;
			list.forEach(function(it) {
				totalSpeed += (Number(it.dl_bps) || 0) + (Number(it.ul_bps) || 0);
				totalBytes += (Number(it.dl_bytes) || 0) + (Number(it.ul_bytes) || 0);
			});
			var useSpeed = totalSpeed > 0;
			var denom = Math.max(1, useSpeed ? totalSpeed : totalBytes);

			return E('div', { 'class': 'xui-dash-list' }, analyticsRows(list, mode).map(function(it) {
				var key = mode === 'rule' ? (it.rule || '—') : (it.name || '—');
				var nodeMeta = mode === 'rule' ? null : resolveProxyNodeMeta(key);
				var dispKey = mode === 'rule' ? formatProxyRuleShort(key) : nodeMeta.name;
				var isActive = mode === 'rule' ? (ctx.state.proxyRuleFilter === key) : (ctx.state.proxyOutboundFilter === key);
				var spd = (Number(it.dl_bps) || 0) + (Number(it.ul_bps) || 0);
				var byt = (Number(it.dl_bytes) || 0) + (Number(it.ul_bytes) || 0);
				var rawPct = Math.round(((useSpeed ? spd : byt) / denom) * 100);
				var pct = Math.max(2, Math.min(100, rawPct));
				var barColor = mode === 'rule'
					? 'var(--obs-accent)'
					: (nodeMeta && nodeMeta.isDirect ? 'var(--obs-mint)' : 'var(--obs-accent)');

				return E('div', {
					'class': 'xui-dash-row' + (isActive ? ' is-active' : ''),
					'title': dispKey + (dispKey !== key ? (' (' + key + ')') : '') + ' — нажмите для фильтрации соединений',
					'click': function() {
						if (mode === 'rule')
							ctx.state.proxyRuleFilter = isActive ? '' : key;
						else
							ctx.state.proxyOutboundFilter = isActive ? '' : key;
						refreshProxyConnsOnly();
						if (mode !== 'rule')
							updateProxyGroupsInPlace(ctx.contentEl, ctx.state.proxyData);
					}
				}, [
					E('div', { 'class': 'xui-dash-row-line' }, [
						E('div', { 'class': 'xui-dash-row-left' }, utils.notNull([
							nodeMeta ? E('span', { 'class': 'xui-dash-dot ' + ((Number(it.active_conns) || 0) > 0 ? 'working' : 'ok') }) : null,
							E('span', { 'class': 'xui-dash-row-title' }, utils.middleTruncate(dispKey, 34)),
							nodeMeta ? E('span', { 'class': 'xui-tag ' + nodeMeta.protoCls }, nodeMeta.proto) : null
						])),
						E('div', { 'class': 'xui-dash-row-right' }, [
							E('span', { 'class': 'xui-tag count' }, String(it.active_conns || 0) + ' сес.'),
							E('span', { 'class': 'sm-text-rx' }, '↓ ' + utils.fmtBitsSpeed(it.dl_bps)),
							E('span', { 'class': 'sm-text-tx' }, '↑ ' + utils.fmtBitsSpeed(it.ul_bps))
						])
					]),
					E('div', { 'class': 'xui-dash-bar-track' }, E('span', {
						'class': 'xui-dash-bar-fill',
						'style': 'width:' + pct + '%;background:' + barColor + ';'
					})),
					E('div', { 'class': 'xui-dash-row-line' }, [
						E('span', { 'class': 'xui-dash-row-meta' }, '↓ ' + utils.fmtBytes(it.dl_bytes) + ' · ↑ ' + utils.fmtBytes(it.ul_bytes)),
						E('span', { 'class': 'xui-dash-row-meta' }, rawPct + '%')
					])
				]);
			}));
		}

		function buildProxyAnalyticsEl(data) {
			var byClient = (data && Array.isArray(data.by_client)) ? data.by_client : [];
			var byOutbound = (data && Array.isArray(data.by_outbound)) ? data.by_outbound : [];
			var byRule = (data && Array.isArray(data.by_rule)) ? data.by_rule : [];
			var clientNameByIp = buildProxyClientMap(data);

			var clientsListEl = byClient.length ? E('div', { 'class': 'xui-dash-list' }, analyticsRows(byClient, 'clients').map(function(cl) {
				var ip = cl.ip || '';
				var rawCliName = String(cl.name || '').trim();
				var resolvedHost = (rawCliName && rawCliName !== ip && rawCliName !== 'unknown')
					? rawCliName
					: (clientNameByIp[ip] || '');
				var dispName = resolvedHost || ip || '—';
				var active = !!ip && ctx.state.proxyClientFilter === ip;
				var outMeta = cl.top_outbound ? resolveProxyNodeMeta(cl.top_outbound) : null;
				return E('div', {
					'class': 'xui-dash-row' + (active ? ' is-active' : ''),
					'title': 'Нажмите для фильтрации соединений клиента ' + dispName + (ip && dispName !== ip ? (' (' + ip + ')') : ''),
					'click': function() {
						if (!ip) return;
						ctx.state.proxyClientFilter = active ? '' : ip;
						refreshProxyConnsOnly();
					}
				}, [
					E('div', { 'class': 'xui-dash-row-line' }, [
						E('div', { 'class': 'xui-dash-row-left' }, utils.notNull([
							E('span', { 'class': 'xui-dash-row-title' }, utils.middleTruncate(dispName, 26)),
							(ip && dispName !== ip) ? E('span', { 'class': 'xui-dash-row-meta' }, ip) : null
						])),
						E('div', { 'class': 'xui-dash-row-right' }, utils.notNull([
							outMeta ? E('span', {
								'class': 'xui-tag ' + (outMeta.isDirect ? 'direct' : 'net'),
								'title': outMeta.name + (outMeta.name !== outMeta.tag ? (' (' + outMeta.tag + ')') : '')
							}, utils.middleTruncate(outMeta.shortName, 16)) : null,
							E('span', { 'class': 'xui-tag count' }, String(cl.active_conns || 0))
						]))
					]),
					E('div', { 'class': 'xui-dash-row-line' }, [
						E('div', { 'class': 'xui-dash-row-right' }, [
							E('span', { 'class': 'sm-text-rx' }, '↓ ' + utils.fmtBitsSpeed(cl.dl_bps)),
							E('span', { 'class': 'sm-text-muted' }, '·'),
							E('span', { 'class': 'sm-text-tx' }, '↑ ' + utils.fmtBitsSpeed(cl.ul_bps))
						]),
						E('span', { 'class': 'xui-dash-row-meta' }, '↓ ' + utils.fmtBytes(cl.dl_bytes) + ' · ↑ ' + utils.fmtBytes(cl.ul_bytes))
					])
				]);
			})) : E('div', { 'class': 'xui-dash-empty' }, 'Нет клиентов через Proxy');

			var clientsCard = E('div', { 'class': 'xui-card' }, utils.notNull([
				E('div', { 'class': 'xui-card-head' }, [
					E('div', { 'class': 'xui-dash-head-left' }, [
						ui_kit.makeHeading(3, 'Клиенты через Proxy'),
						E('span', { 'class': 'xui-tag count' }, String(byClient.length))
					])
				]),
				clientsListEl,
				analyticsToggle(byClient, 'clients')
			]));

			var mode = ctx.state.proxyBreakdownMode === 'rule' ? 'rule' : 'outbound';
			var modeToggle = E('div', { 'class': 'xui-seg sm', 'role': 'group', 'aria-label': 'Группировка трафика' }, [
				E('button', {
					'type': 'button',
					'class': 'xui-seg-btn' + (mode === 'outbound' ? ' active' : ''),
					'aria-pressed': mode === 'outbound' ? 'true' : 'false',
					'click': function() {
						ctx.state.proxyBreakdownMode = 'outbound';
						updateProxyAnalyticsInPlace(ctx.contentEl, ctx.state.proxyData);
					}
				}, 'Узлы'),
				E('button', {
					'type': 'button',
					'class': 'xui-seg-btn' + (mode === 'rule' ? ' active' : ''),
					'aria-pressed': mode === 'rule' ? 'true' : 'false',
					'click': function() {
						ctx.state.proxyBreakdownMode = 'rule';
						updateProxyAnalyticsInPlace(ctx.contentEl, ctx.state.proxyData);
					}
				}, 'Правила')
			]);

			var breakdownItems = mode === 'rule' ? byRule : byOutbound;
			var breakdownCard = E('div', { 'class': 'xui-card' }, utils.notNull([
				E('div', { 'class': 'xui-card-head' }, [
					ui_kit.makeHeading(3, 'Распределение трафика'),
					E('div', { 'class': 'xui-dash-head-right' }, [modeToggle])
				]),
				buildProxyShareBarList(breakdownItems, mode),
				analyticsToggle(breakdownItems, mode)
			]));

			return E('div', { 'class': 'xui-dash-grid-2' }, [clientsCard, breakdownCard]);
		}

		function getFilteredProxyConns(data) {
			var raw = (data && Array.isArray(data.connections)) ? data.connections : [];
			var clientNameByIp = buildProxyClientMap(data);
			var qLocal = (ctx.state.proxySearch || '').trim().toLowerCase();
			var qGlobal = (ctx.state.search || '').trim().toLowerCase();

			var filtered = raw.filter(function(c) {
				if (!c) return false;
				if (ctx.state.proxyClientFilter && c.src_ip !== ctx.state.proxyClientFilter)
					return false;
				if (ctx.state.proxyOutboundFilter) {
					var chains = Array.isArray(c.chains) ? c.chains : [];
					if (c.final_node !== ctx.state.proxyOutboundFilter && c.outbound !== ctx.state.proxyOutboundFilter && chains.indexOf(ctx.state.proxyOutboundFilter) < 0)
						return false;
				}
				if (ctx.state.proxyRuleFilter && !matchesProxyRuleFilter(c, ctx.state.proxyRuleFilter))
					return false;
				if (qLocal !== '' || qGlobal !== '') {
					var cName = resolveConnClientName(c, clientNameByIp);
					var humanChain = formatHumanChain(c.chains, c.final_node || c.outbound);
					var humanRule = formatProxyRuleShort(formatProxyConnRule(c));
					var hay = [
						cName, c.src_ip, c.src_port, c.host, c.sniff_host, c.dst_ip, c.dst_port,
						c.network, c.type, c.rule, c.rule_payload, humanRule,
						Array.isArray(c.chains) ? c.chains.join(' ') : '',
						humanChain, c.outbound, c.final_node, c.process
					].join(' ').toLowerCase();
					if (qLocal !== '' && hay.indexOf(qLocal) < 0) return false;
					if (qGlobal !== '' && hay.indexOf(qGlobal) < 0) return false;
				}
				return true;
			});

			var col = ctx.state.proxySortCol || 'rate';
			var dir = ctx.state.proxySortDir === 'asc' ? 1 : -1;
			filtered.sort(function(a, b) {
				if (col === 'client') {
					var an = resolveConnClientName(a, clientNameByIp) || a.src_ip || '';
					var bn = resolveConnClientName(b, clientNameByIp) || b.src_ip || '';
					return dir * String(an).localeCompare(String(bn));
				}
				if (col === 'host') {
					var ah = a.host || a.sniff_host || a.dst_ip || '';
					var bh = b.host || b.sniff_host || b.dst_ip || '';
					return dir * String(ah).localeCompare(String(bh));
				}
				if (col === 'rule') {
					return dir * formatProxyRuleShort(formatProxyConnRule(a)).localeCompare(formatProxyRuleShort(formatProxyConnRule(b)));
				}
				if (col === 'chain') {
					var ac = formatHumanChain(a.chains, a.final_node || a.outbound);
					var bc = formatHumanChain(b.chains, b.final_node || b.outbound);
					return dir * String(ac).localeCompare(String(bc));
				}
				if (col === 'bytes') {
					return dir * (((Number(a.dl_bytes) || 0) + (Number(a.ul_bytes) || 0)) - ((Number(b.dl_bytes) || 0) + (Number(b.ul_bytes) || 0)));
				}
				if (col === 'duration') {
					var at = Date.parse(a.start || '') || 0;
					var bt = Date.parse(b.start || '') || 0;
					var adur = at > 0 ? (Date.now() - at) : 0;
					var bdur = bt > 0 ? (Date.now() - bt) : 0;
					return dir * (adur - bdur);
				}
				return dir * (((Number(a.dl_bps) || 0) + (Number(a.ul_bps) || 0)) - ((Number(b.dl_bps) || 0) + (Number(b.ul_bps) || 0)));
			});

			return { list: filtered, total: raw.length, clientNameByIp: clientNameByIp };
		}

		function hasActiveProxyFilter() {
			return !!(
				ctx.state.proxyClientFilter ||
				ctx.state.proxyOutboundFilter ||
				ctx.state.proxyRuleFilter ||
				(ctx.state.proxySearch && ctx.state.proxySearch.trim() !== '') ||
				(ctx.state.search && ctx.state.search.trim() !== '')
			);
		}

		function syncProxyBatchCloseBtn(rootNode, filteredList, data) {
			if (ctx.state.pendingConfirms['proxy_close_batch'] && ctx.state.pendingConfirms['proxy_close_batch'].expiresAt > Date.now())
				return;
			var scope = (rootNode && rootNode.querySelector) ? rootNode : ctx.contentEl;
			var host = scope ? scope.querySelector('#sm-proxy-batch-close-host') : null;
			if (!host) return;
			host.innerHTML = '';
			var apiReady = isProxyApiReady(data);
			var list = Array.isArray(filteredList) ? filteredList : [];
			var ids = list.map(function(c) { return c && c.id; }).filter(Boolean);
			if (!apiReady || !hasActiveProxyFilter() || list.length <= 0 || ids.length <= 0)
				return;

			host.appendChild(ctx.renderConfirmBtn({
				key: 'proxy_close_batch',
				label: 'Закрыть показанные (' + list.length + ')',
				promptText: 'Закрыть ' + ids.length + '?',
				btnClass: 'xui-btn sm danger',
				title: 'Закрыть отфильтрованные proxy-соединения (' + ids.length + ')',
				onConfirm: function() {
					if (!isClashMonitoringEnabled()) {
						ui.addNotification(null, E('p', 'Мониторинг Clash API отключён'), 'info');
						return;
					}
					api.callCloseProxyConns(ids).then(function(resClose) {
						if (!ctx.root.isConnected) return;
						var ok = !resClose || resClose.ok !== false;
						var msg = (resClose && resClose.message) || ('Закрыто сессий: ' + (resClose && resClose.closed != null ? resClose.closed : ids.length));
						ui.addNotification(null, E('p', msg), ok ? 'info' : 'warning');
						if (ctx.state.proxyData && Array.isArray(ctx.state.proxyData.connections)) {
							var idSet = {};
							ids.forEach(function(id) { idSet[id] = true; });
							ctx.state.proxyData.connections = ctx.state.proxyData.connections.filter(function(item) { return item && !idSet[item.id]; });
						}
						refreshProxyConnsOnly();
						fetchProxyData(true);
					}).catch(function(err) {
						if (!ctx.root.isConnected) return;
						ui.addNotification(null, E('p', 'Ошибка пакетного закрытия: ' + (err ? err.message : '')), 'danger');
					});
				}
			}));
		}

		function buildProxyFilterChipsEl(data) {
			var clientNameByIp = buildProxyClientMap(data);
			var chips = [];
			if (ctx.state.proxyClientFilter) {
				var cLbl = clientNameByIp[ctx.state.proxyClientFilter] || ctx.state.proxyClientFilter;
				chips.push(E('button', {
					'type': 'button',
					'class': 'xui-chip active',
					'aria-pressed': 'true',
					'click': function() { ctx.state.proxyClientFilter = ''; refreshProxyConnsOnly(); }
				}, ['Клиент: ' + cLbl, icons.svg('close', { size: 12, class: 'obs-inline-icon' })]));
			}
			if (ctx.state.proxyOutboundFilter) {
				var outLbl = resolveProxyNodeMeta(ctx.state.proxyOutboundFilter).shortName;
				chips.push(E('button', {
					'type': 'button',
					'class': 'xui-chip active',
					'aria-pressed': 'true',
					'title': ctx.state.proxyOutboundFilter,
					'click': function() {
						ctx.state.proxyOutboundFilter = '';
						refreshProxyConnsOnly();
						updateProxyGroupsInPlace(ctx.contentEl, ctx.state.proxyData);
					}
				}, ['Узел: ' + outLbl, icons.svg('close', { size: 12, class: 'obs-inline-icon' })]));
			}
			if (ctx.state.proxyRuleFilter) {
				chips.push(E('button', {
					'type': 'button',
					'class': 'xui-chip active',
					'aria-pressed': 'true',
					'title': ctx.state.proxyRuleFilter,
					'click': function() { ctx.state.proxyRuleFilter = ''; refreshProxyConnsOnly(); }
				}, ['Правило: ' + utils.middleTruncate(formatProxyRuleShort(ctx.state.proxyRuleFilter), 32), icons.svg('close', { size: 12, class: 'obs-inline-icon' })]));
			}
			if (ctx.state.proxyClientFilter || ctx.state.proxyOutboundFilter || ctx.state.proxyRuleFilter || (ctx.state.proxySearch && ctx.state.proxySearch.trim() !== '')) {
				chips.push(E('button', {
					'type': 'button',
					'class': 'xui-btn sm danger',
					'click': function() {
						ctx.state.proxyClientFilter = '';
						ctx.state.proxyOutboundFilter = '';
						ctx.state.proxyRuleFilter = '';
						ctx.state.proxySearch = '';
						var sIn = document.getElementById('sm-proxy-search');
						if (sIn) sIn.value = '';
						refreshProxyConnsOnly();
						updateProxyGroupsInPlace(ctx.contentEl, ctx.state.proxyData);
					}
				}, 'Сбросить'));
			}
			return chips;
		}

		function buildProxyConnsTableEl(data) {
			var res = getFilteredProxyConns(data);
			var list = res.list;
			var clientNameByIp = res.clientNameByIp;
			if (!ctx.state.proxyExpandedConns) ctx.state.proxyExpandedConns = {};

			function sortTh(colKey, label, extraCls) {
				var isActive = ctx.state.proxySortCol === colKey;
				var sortIcon = isActive
					? icons.svg(ctx.state.proxySortDir === 'desc' ? 'chevronDown' : 'chevronUp', { size: 12, class: 'obs-inline-icon' })
					: null;
				return E('th', {
					'class': [extraCls || '', 'sortable', isActive ? 'sm-text-accent' : ''].filter(Boolean).join(' '),
					'click': function() {
						if (ctx.state.proxySortCol === colKey)
							ctx.state.proxySortDir = (ctx.state.proxySortDir === 'desc' ? 'asc' : 'desc');
						else {
							ctx.state.proxySortCol = colKey;
							ctx.state.proxySortDir = (colKey === 'client' || colKey === 'host' || colKey === 'rule' || colKey === 'chain') ? 'asc' : 'desc';
						}
						refreshProxyConnsOnly();
					}
				}, utils.notNull([label, sortIcon ? ' ' : null, sortIcon]));
			}

			var DEFAULT_CONNS_CAP = 10;
			var showAllConns = !!ctx.state.proxyConnsShowAll;
			var hasOverflow = list.length > DEFAULT_CONNS_CAP;
			var visibleList = (hasOverflow && !showAllConns) ? list.slice(0, DEFAULT_CONNS_CAP) : list;

			var rows = [];
			if (visibleList.length) {
				visibleList.forEach(function(c) {
					var cName = resolveConnClientName(c, clientNameByIp);
					var hostRaw = c.host || c.sniff_host || c.dst_ip || '';
					var hostMain = hostRaw || '—';
					var dstSub = (c.dst_ip || '—') + (c.dst_port != null && c.dst_port !== '' ? (':' + c.dst_port) : '');
					var netUpper = String(c.network || 'tcp').toUpperCase();
					var ruleStr = formatProxyConnRule(c);
					var ruleShort = formatProxyRuleShort(ruleStr, false);
					var chainRaw = (Array.isArray(c.chains) && c.chains.length) ? c.chains.join(' → ') : (c.final_node || c.outbound || '—');
					var chainHuman = formatHumanChain(c.chains, c.final_node || c.outbound);
					var finalTag = c.final_node || c.outbound || ((Array.isArray(c.chains) && c.chains.length) ? c.chains[0] : '');
					var finalMeta = resolveProxyNodeMeta(finalTag);
					var connId = c.id != null ? String(c.id) : '';
					var isExp = !!(connId && ctx.state.proxyExpandedConns[connId]);

					function toggleProxyRow(restoreFocus) {
						if (!connId) return;
						ctx.state.proxyExpandedConns[connId] = !ctx.state.proxyExpandedConns[connId];
						refreshProxyConnsOnly();
						if (restoreFocus) {
							var cBody = document.getElementById('sm-proxy-conns-body');
							if (cBody) {
								var targetRow = Array.prototype.find.call(
									cBody.querySelectorAll('tr[data-proxy-conn-id]'),
									function(el) { return el.getAttribute('data-proxy-conn-id') === connId; }
								);
								if (targetRow && targetRow.focus) targetRow.focus({ preventScroll: true });
							}
						}
					}

					var ruleBadge = ruleStr ? E('span', {
						'class': 'xui-tag rule-source sm-clickable',
						'title': ruleShort + (ruleShort !== ruleStr ? (' · ' + ruleStr) : ''),
						'click': function(ev) {
							if (ev && ev.stopPropagation) ev.stopPropagation();
							ctx.state.proxyRuleFilter = (ctx.state.proxyRuleFilter === ruleStr) ? '' : ruleStr;
							refreshProxyConnsOnly();
						}
					}, ruleShort) : null;

					var nodeBadge = E('span', {
						'class': 'xui-tag ' + (finalMeta.isDirect ? 'direct' : (finalMeta.isBlock ? 'block' : 'node')) + ' sm-clickable',
						'title': chainHuman + (chainHuman !== chainRaw ? (' (' + chainRaw + ')') : ''),
						'click': function(ev) {
							if (ev && ev.stopPropagation) ev.stopPropagation();
							if (!finalTag) return;
							ctx.state.proxyOutboundFilter = (ctx.state.proxyOutboundFilter === finalTag) ? '' : finalTag;
							refreshProxyConnsOnly();
							updateProxyGroupsInPlace(ctx.contentEl, ctx.state.proxyData);
						}
					}, chainHuman);

					rows.push(E('tr', {
						'tabindex': connId ? '0' : null,
						'role': connId ? 'button' : null,
						'aria-expanded': connId ? (isExp ? 'true' : 'false') : null,
						'data-proxy-conn-id': connId,
						'class': 'sm-proxy-row' + (isExp ? ' expanded' : ''),
						'title': 'Нажмите, чтобы раскрыть детали соединения',
						'click': function() { toggleProxyRow(false); },
						'keydown': function(ev) {
							if ((ev.key === 'Enter' || ev.key === ' ') && ev.target === ev.currentTarget) {
								ev.preventDefault();
								toggleProxyRow(true);
							}
						}
					}, [
						E('td', { 'data-label': 'Клиент' }, [
							E('div', { 'class': 'xui-dash-row-left' }, [
								icons.svg(isExp ? 'chevronUp' : 'chevronDown', { size: 12, class: 'obs-inline-icon sm-text-muted' }),
								E('span', {
									'class': 'xui-dash-cell-main sm-clickable',
									'title': 'Фильтровать по клиенту ' + (cName || c.src_ip || ''),
									'click': function(ev) {
										if (ev && ev.stopPropagation) ev.stopPropagation();
										if (!c.src_ip) return;
										ctx.state.proxyClientFilter = (ctx.state.proxyClientFilter === c.src_ip) ? '' : c.src_ip;
										refreshProxyConnsOnly();
									}
								}, cName || c.src_ip || '—')
							]),
							E('div', { 'class': 'xui-dash-cell-mono' },
								(c.src_ip || '—') + (c.src_port != null && c.src_port !== '' ? (':' + c.src_port) : ''))
						]),
						E('td', { 'data-label': 'Хост / SNI' }, [
							E('div', { 'class': 'xui-dash-cell-main obs-mono', 'title': hostMain }, hostMain),
							E('div', { 'class': 'xui-dash-tags', 'style': 'margin-top:3px;' }, utils.notNull([
								E('span', { 'class': 'xui-dash-cell-mono', 'title': dstSub }, dstSub),
								E('span', { 'class': 'xui-tag ' + (netUpper === 'UDP' ? 'balancer' : 'net') }, netUpper),
								c.type ? E('span', { 'class': 'xui-tag muted' }, String(c.type)) : null,
								(c.sniff_host && c.host && c.sniff_host !== c.host) ? E('span', { 'class': 'xui-tag muted', 'title': 'SNI: ' + c.sniff_host }, 'SNI') : null,
								c.process ? E('span', { 'class': 'xui-tag muted' }, utils.middleTruncate(c.process, 14)) : null
							]))
						]),
						E('td', { 'data-label': 'Правило' }, ruleBadge || E('span', { 'class': 'sm-text-muted' }, '—')),
						E('td', { 'data-label': 'Узел' }, nodeBadge),
						E('td', { 'class': 'num obs-mono', 'data-label': 'Скорость' }, [
							E('div', { 'class': 'sm-text-rx', 'style': 'font-size:var(--xui-text-xs);' }, '↓ ' + utils.fmtBitsSpeed(c.dl_bps)),
							E('div', { 'class': 'sm-text-tx', 'style': 'font-size:var(--xui-text-xs);' }, '↑ ' + utils.fmtBitsSpeed(c.ul_bps))
						]),
						E('td', { 'class': 'num obs-mono', 'data-label': 'Трафик' }, [
							E('div', { 'style': 'font-size:var(--xui-text-xs);' }, '↓ ' + utils.fmtBytes(c.dl_bytes)),
							E('div', { 'class': 'sm-text-muted', 'style': 'font-size:var(--xui-text-xs);' }, '↑ ' + utils.fmtBytes(c.ul_bytes))
						]),
						E('td', { 'class': 'num obs-mono', 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text2);', 'data-label': 'Время' }, utils.fmtIsoDuration(c.start)),
						E('td', {
							'class': 'num',
							'data-label': 'Действие',
							'click': function(ev) { if (ev && ev.stopPropagation) ev.stopPropagation(); }
						}, E('button', {
							'type': 'button',
							'class': 'xui-icon-btn danger',
							'title': 'Закрыть proxy-соединение',
							'aria-label': 'Закрыть proxy-соединение',
							'click': function(ev) {
								if (ev && ev.stopPropagation) ev.stopPropagation();
								if (!isClashMonitoringEnabled()) {
									ui.addNotification(null, E('p', 'Мониторинг Clash API отключён'), 'info');
									return;
								}
								var btn = ev.currentTarget;
								if (btn) btn.disabled = true;
								api.callCloseProxyConn(c.id).then(function(resClose) {
									if (!ctx.root.isConnected) return;
									if (resClose && resClose.status === 'error') {
										ui.addNotification(null, E('p', resClose.message || 'Не удалось закрыть соединение'), 'warning');
										if (btn) btn.disabled = false;
									} else {
										if (ctx.state.proxyData && Array.isArray(ctx.state.proxyData.connections)) {
											ctx.state.proxyData.connections = ctx.state.proxyData.connections.filter(function(item) { return item && item.id !== c.id; });
										}
										refreshProxyConnsOnly();
										fetchProxyData(true);
									}
								}).catch(function(err) {
									if (btn) btn.disabled = false;
									ui.addNotification(null, E('p', 'Ошибка закрытия соединения: ' + (err ? err.message : '')), 'danger');
								});
							}
						}, icons.svg('close', { size: 12, class: 'obs-inline-icon' })))
					]));

					if (isExp) {
						var srcTuple = (c.src_ip || '—') + ':' + (c.src_port != null && c.src_port !== '' ? c.src_port : '—');
						var dstTuple = (c.dst_ip || '—') + ':' + (c.dst_port != null && c.dst_port !== '' ? c.dst_port : '—');
						var hasHostTarget = !!hostRaw;
						rows.push(E('tr', { 'class': 'sm-proxy-detail-row' }, [
							E('td', { 'colspan': '8' }, [
								E('div', { 'class': 'obs-px-detail-grid' }, [
									E('div', { 'class': 'obs-px-detail-cell' }, [
										E('div', { 'class': 'xui-dash-kpi-label' }, 'Маршрут и параметры'),
										E('div', { 'class': 'xui-dash-cell-mono' }, 'Источник: ' + srcTuple + ' → Назначение: ' + dstTuple),
										E('div', { 'class': 'xui-dash-cell-mono' }, 'Сеть / Тип: ' + netUpper + (c.type ? (' · ' + c.type) : '') + (c.process ? (' · Процесс: ' + c.process) : '')),
										E('div', { 'class': 'xui-dash-cell-mono' }, 'Узел: ' + chainHuman + (chainHuman !== chainRaw ? (' (' + chainRaw + ')') : '')),
										E('div', { 'class': 'xui-dash-cell-mono', 'style': 'white-space:normal;word-break:break-word;' }, 'Правило: ' + (ruleStr || '—'))
									]),
									E('div', { 'class': 'obs-px-detail-cell' }, [
										E('div', { 'class': 'xui-dash-kpi-label' }, 'SNI / Host и действия'),
										E('div', { 'class': 'xui-dash-cell-mono' }, 'Host: ' + (c.host || '—') + ' · SNI: ' + (c.sniff_host || '—')),
										E('div', { 'class': 'xui-dash-cell-mono' },
											'Upload: ↑ ' + utils.fmtBytes(c.ul_bytes) + ' (' + utils.fmtBitsSpeed(c.ul_bps) + ') · Download: ↓ ' + utils.fmtBytes(c.dl_bytes) + ' (' + utils.fmtBitsSpeed(c.dl_bps) + ')'),
										E('div', { 'class': 'xui-dash-tags', 'style': 'margin-top:6px;' }, utils.notNull([
											c.src_ip ? E('button', {
												'type': 'button',
												'class': 'xui-btn sm ghost',
												'click': function(ev) {
													if (ev && ev.stopPropagation) ev.stopPropagation();
													ctx.openEntityDrawer('client', c.src_ip, cName || c.src_ip, { ip: c.src_ip, hostname: cName });
												}
											}, 'Клиент') : null,
											hasHostTarget ? E('button', {
												'type': 'button',
												'class': 'xui-btn sm ghost',
												'click': function(ev) {
													if (ev && ev.stopPropagation) ev.stopPropagation();
													ctx.openEntityDrawer('domain', hostMain, hostMain, { domain: hostMain });
												}
											}, 'Домен') : null,
											hasHostTarget ? E('button', {
												'type': 'button',
												'class': 'xui-btn sm ghost',
												'click': function(ev) {
													if (ev && ev.stopPropagation) ev.stopPropagation();
													ctx.state.filterDomain = hostMain;
													ctx.switchTab('dns');
												}
											}, 'В DNS') : null,
											hasHostTarget ? E('button', {
												'type': 'button',
												'class': 'xui-btn sm ghost',
												'click': function(ev) {
													if (ev && ev.stopPropagation) ev.stopPropagation();
													ctx.state.filterDomain = hostMain;
													ctx.switchTab('connections');
												}
											}, 'В Потоках') : null
										]))
									])
								])
							])
						]));
					}
				});
			} else {
				rows.push(E('tr', {}, E('td', { 'colspan': '8', 'class': 'xui-dash-empty' },
					res.total === 0 ? 'Нет активных proxy-соединений' : 'Нет соединений по текущему фильтру')));
			}

			var tableWrap = E('div', {
				'id': 'sm-proxy-conns-table-wrap',
				'class': 'xui-dash-conns-wrap'
			}, [
				E('table', { 'class': 'xui-table' }, [
					E('colgroup', {}, [
						E('col', { 'style': 'width:14%;' }),
						E('col', { 'style': 'width:25%;' }),
						E('col', { 'style': 'width:18%;' }),
						E('col', { 'style': 'width:15%;' }),
						E('col', { 'style': 'width:10%;' }),
						E('col', { 'style': 'width:9%;' }),
						E('col', { 'style': 'width:5%;' }),
						E('col', { 'style': 'width:4%;' })
					]),
					E('thead', {}, E('tr', {}, [
						sortTh('client', 'Клиент'),
						sortTh('host', 'Хост / SNI'),
						sortTh('rule', 'Правило'),
						sortTh('chain', 'Узел'),
						sortTh('rate', 'Скорость', 'num'),
						sortTh('bytes', 'Трафик', 'num'),
						sortTh('duration', 'Время', 'num'),
						E('th', { 'class': 'num' }, '')
					])),
					E('tbody', {}, rows)
				])
			]);

			var wrap = tableWrap;
			if (hasOverflow) {
				var capBar = E('div', {
					'class': 'xui-toolbar',
					'style': 'padding:8px 14px;border-top:1px solid var(--obs-line);background:var(--obs-bg1);'
				}, [
					E('span', { 'class': 'sm-caption', 'style': 'margin:0;' },
						showAllConns
							? ('Показаны все ' + list.length + ' соединений')
							: ('Показано ' + visibleList.length + ' из ' + list.length + ' соединений')),
					E('button', {
						'type': 'button',
						'id': 'sm-proxy-conns-toggle-all',
						'class': 'xui-btn sm ghost',
						'click': function() {
							ctx.state.proxyConnsShowAll = !ctx.state.proxyConnsShowAll;
							refreshProxyConnsOnly();
						}
					}, showAllConns ? ('Свернуть до ' + DEFAULT_CONNS_CAP) : ('Показать все (' + list.length + ')'))
				]);
				wrap = E('div', {}, [tableWrap, capBar]);
			}

			ctx.state.proxyScrollPaused = false;
			return { wrap: wrap, shown: list.length, total: res.total, list: list };
		}

		function computeProxyTopbarSig(data) {
			var cs = (data && data.status) || {};
			var tStat = ctx.state.trubaStatus || truba_api.getLastStatus() || {};
			var tCfgG = (ctx.state.trubaConfig && ctx.state.trubaConfig.global) || {};
			var isRunning = !!(tStat.running || (cs.reachable && cs.auth_ok !== false));
			var apiReady = !!(cs.reachable && cs.auth_ok !== false);
			var lastErr = ctx.state.trubaLastActionError;
			return [
				data ? '1' : '0',
				ctx.state.trubaAvailable ? '1' : '0',
				isRunning ? '1' : '0',
				apiReady ? '1' : '0',
				String(cs.mode || ''),
				String(tCfgG.intercept_mode || ''),
				String(tStat.intercept_mode || ''),
				String(tStat.active_intercept_mode || ''),
				String(tCfgG.intercept_scope || ''),
				String(tStat.intercept_scope || ''),
				String(tStat.effective_scope || ''),
				String(tStat.effective_scope_reason_code || ''),
				String(tStat.effective_scope_reason || ''),
				tStat.config_applied_match === false ? '0' : '1',
				tStat.low_ram_effective ? '1' : '0',
				tStat.running ? '1' : '0',
				ctx.state.proxyModePending ? '1' : '0',
				ctx.state.trubaActionBusy ? '1' : '0',
				ctx.state.trubaApplying ? '1' : '0',
				ctx.state.trubaStopping ? '1' : '0',
				String(ctx.state.trubaActionOp || ''),
				lastErr && lastErr.message ? (String(lastErr.prefix || '') + '|' + String(lastErr.message)) : ''
			].join('|');
		}

		function updateProxyTopbarInPlace(containerEl, data) {
			var rootNode = (containerEl && containerEl.querySelector) ? containerEl : ctx.contentEl;
			syncLogsSubTabErrorBadge(rootNode);
			if (_maintMenuHandle && _maintMenuHandle.trigger.getAttribute('aria-expanded') === 'true')
				return;
			var pc = ctx.state.pendingConfirms || {};
			var now = Date.now();
			if ((pc['proxy_close_all'] && pc['proxy_close_all'].expiresAt > now) ||
				(pc['proxy_maint_reload'] && pc['proxy_maint_reload'].expiresAt > now) ||
				(pc['proxy_maint_restart'] && pc['proxy_maint_restart'].expiresAt > now) ||
				(pc['truba_top_restore'] && pc['truba_top_restore'].expiresAt > now))
				return;
			var host = rootNode ? rootNode.querySelector('#sm-proxy-topbar') : null;
			if (!host) return;
			var nextSig = computeProxyTopbarSig(data);
			var prevSig = host.getAttribute('data-topbar-sig') || '';
			if (prevSig === nextSig && host.childNodes.length > 0) {
				if (ctx.state.trubaActionBusy) {
					var statusBadge = host.querySelector('#sm-proxy-action-status');
					if (statusBadge) {
						var badgeText = String(ctx.state.trubaActionText || 'Выполнение...') +
							(ctx.state.trubaActionProgress > 0 ? (' · ' + Math.round(ctx.state.trubaActionProgress) + '%') : '');
						statusBadge.replaceChildren(
							icons.svg('spinner', { size: 12, class: 'obs-inline-icon obs-icon-spin' }),
							document.createTextNode(badgeText)
						);
					}
				}
				return;
			}
			var restorePopover = ui_kit.beforePopoverRender(host);
			host.setAttribute('data-topbar-sig', nextSig);
			host.innerHTML = '';
			if (data || ctx.state.trubaAvailable) host.appendChild(buildProxyTopbarEl(data));
			if (restorePopover) restorePopover();
		}

		function updateProxyGroupsInPlace(containerEl, data) {
			var rootNode = (containerEl && containerEl.querySelector) ? containerEl : ctx.contentEl;
			var host = rootNode ? rootNode.querySelector('#sm-proxy-groups') : null;
			if (!host) return;
			var scrollByGroup = {};
			var prevBoxes = host.querySelectorAll('[data-proxy-scrollable="1"]');
			for (var i = 0; i < prevBoxes.length; i++) {
				var g = prevBoxes[i].getAttribute('data-proxy-group');
				if (g) scrollByGroup[g] = prevBoxes[i].scrollTop;
			}
			host.innerHTML = '';
			host.appendChild(buildProxyGroupsEl(data));
			var nextBoxes = host.querySelectorAll('[data-proxy-scrollable="1"]');
			for (var j = 0; j < nextBoxes.length; j++) {
				var gn = nextBoxes[j].getAttribute('data-proxy-group');
				if (gn && scrollByGroup[gn] > 0) nextBoxes[j].scrollTop = scrollByGroup[gn];
			}
		}

		function updateProxyAnalyticsInPlace(containerEl, data) {
			var rootNode = (containerEl && containerEl.querySelector) ? containerEl : ctx.contentEl;
			var host = rootNode ? rootNode.querySelector('#sm-proxy-analytics') : null;
			if (!host) return;
			host.innerHTML = '';
			host.appendChild(buildProxyAnalyticsEl(data));
		}

		function refreshProxyConnsOnly() {
			var rootNode = ctx.contentEl.querySelector('#sm-proxy-root');
			if (!rootNode) return;
			var data = ctx.state.proxyData;
			updateProxyAnalyticsInPlace(rootNode, data);

			var chipsEl = rootNode.querySelector('#sm-proxy-filter-chips');
			if (chipsEl) {
				chipsEl.innerHTML = '';
				buildProxyFilterChipsEl(data).forEach(function(ch) { chipsEl.appendChild(ch); });
			}

			var bodyEl = rootNode.querySelector('#sm-proxy-conns-body');
			if (bodyEl) {
				var prevWrap = bodyEl.querySelector('#sm-proxy-conns-table-wrap');
				if (prevWrap) ctx.state.proxyScrollTop = prevWrap.scrollTop;
				var tbl = buildProxyConnsTableEl(data);
				bodyEl.innerHTML = '';
				bodyEl.appendChild(tbl.wrap);
				var cntBadge = rootNode.querySelector('#sm-proxy-conns-count');
				if (cntBadge)
					cntBadge.textContent = tbl.shown === tbl.total ? String(tbl.total) : (tbl.shown + ' / ' + tbl.total);
				syncProxyBatchCloseBtn(rootNode, tbl.list, data);
			}
			syncProxyPauseBadge(rootNode);
		}

		function drawProxyLiveChartFrame(phase) {
			var canvas = ctx.contentEl ? ctx.contentEl.querySelector('#sm-proxy-live-chart') : null;
			if (!canvas || !canvas.isConnected || canvas.clientWidth <= 0) return;
			if (getProxySubTab() !== 'overview' || !isProxyApiReady(ctx.state.proxyData)) return;
			var hist = Array.isArray(ctx.state.proxyHistory) ? ctx.state.proxyHistory : [];
			proxy_panels.drawProxyLiveChart(canvas, hist, ctx.state.proxyHoverIdx, phase);
		}

		function updateProxyLiveInPlace(containerEl) {
			var scope = (containerEl && containerEl.querySelector) ? containerEl : ctx.contentEl;
			if (!scope) return;
			var proxyRoot = (scope.id === 'sm-proxy-root') ? scope : scope.querySelector('#sm-proxy-root');
			if (!proxyRoot) return;

			var data = ctx.state.proxyData || {};
			var sum = data.summary || {};
			var hist = Array.isArray(ctx.state.proxyHistory) ? ctx.state.proxyHistory : [];
			var latest = hist.length ? hist[hist.length - 1] : null;
			var dlBps = sum.dl_bps != null ? Number(sum.dl_bps) : (latest ? Number(latest.dl_bps) : 0);
			var ulBps = sum.ul_bps != null ? Number(sum.ul_bps) : (latest ? Number(latest.ul_bps) : 0);
			var conns = Array.isArray(data.connections) ? data.connections : [];
			var actConns = sum.active_connections != null ? Number(sum.active_connections) : (latest && latest.active_conns != null ? Number(latest.active_conns) : conns.length);
			var totDl = Number(sum.total_dl_bytes) || 0;
			var totUl = Number(sum.total_ul_bytes) || 0;

			var elDl = proxyRoot.querySelector('#sm-proxy-kpi-dl-bps');
			if (elDl) setKpiSpeed(elDl, '↓', dlBps);
			var elUl = proxyRoot.querySelector('#sm-proxy-kpi-ul-bps');
			if (elUl) setKpiSpeed(elUl, '↑', ulBps);
			var elConns = proxyRoot.querySelector('#sm-proxy-kpi-conns');
			if (elConns) elConns.textContent = String(actConns);
			var elTotBadge = proxyRoot.querySelector('#sm-proxy-kpi-total-badge');
			if (elTotBadge) elTotBadge.textContent = utils.fmtBytes(totDl + totUl);
			var elTotDl = proxyRoot.querySelector('#sm-proxy-kpi-total-dl');
			if (elTotDl) elTotDl.textContent = '↓ ' + utils.fmtBytes(totDl);
			var elTotUl = proxyRoot.querySelector('#sm-proxy-kpi-total-ul');
			if (elTotUl) elTotUl.textContent = '↑ ' + utils.fmtBytes(totUl);

			if (getProxySubTab() === 'overview' && isProxyApiReady(data)) {
				var canvas = proxyRoot.querySelector('#sm-proxy-live-chart');
				if (canvas && canvas.clientWidth > 0) {
					var curPhase = ctx.getProxyAnimPhase ? ctx.getProxyAnimPhase() : null;
					proxy_panels.drawProxyLiveChart(canvas, hist, ctx.state.proxyHoverIdx, curPhase);
				}
			}
		}

		function updateProxyInPlace(contentNode, data) {
			var scope = (contentNode && contentNode.querySelector) ? contentNode : ctx.contentEl;
			var proxyRoot = (scope.id === 'sm-proxy-root') ? scope : scope.querySelector('#sm-proxy-root');
			if (!proxyRoot) {
				scope.innerHTML = '';
				scope.appendChild(buildProxyTab(data));
				return;
			}

			var loadingEl = proxyRoot.querySelector('#sm-proxy-loading');
			var topbarEl = proxyRoot.querySelector('#sm-proxy-topbar');
			var diagEl = proxyRoot.querySelector('#sm-proxy-diag');
			var activeWrap = proxyRoot.querySelector('#sm-proxy-active-wrap');

			if (!data) {
				if (ctx.state.proxyError) {
					if (loadingEl) loadingEl.style.display = 'none';
					if (topbarEl) {
						topbarEl.style.display = '';
						updateProxyTopbarInPlace(proxyRoot, null);
					}
					if (diagEl) {
						diagEl.style.display = '';
						diagEl.innerHTML = '';
						diagEl.appendChild(buildProxyDiagCardEl(null, ctx.state.proxyError));
					}
				} else {
					if (loadingEl) loadingEl.style.display = '';
					if (topbarEl) topbarEl.style.display = 'none';
					if (diagEl) diagEl.style.display = 'none';
				}
				if (activeWrap) activeWrap.style.display = '';
				syncSubTabsVisibility(proxyRoot, null);
				return;
			}

			if (loadingEl) loadingEl.style.display = 'none';
			if (topbarEl) {
				topbarEl.style.display = '';
				updateProxyTopbarInPlace(proxyRoot, data);
			}

			var apiReady = isProxyApiReady(data);
			if (!apiReady) {
				if (diagEl) {
					diagEl.style.display = '';
					diagEl.innerHTML = '';
					diagEl.appendChild(buildProxyDiagCardEl(data, null));
				}
				if (activeWrap) activeWrap.style.display = '';
				syncSubTabsVisibility(proxyRoot, data);
				return;
			}

			if (diagEl) diagEl.style.display = 'none';
			if (activeWrap) activeWrap.style.display = '';

			syncSubTabsVisibility(proxyRoot, data);

			var curSubTab = getProxySubTab();
			if (curSubTab !== 'overview') {
				return;
			}

			var kpiEl = proxyRoot.querySelector('#sm-proxy-kpi');
			if (kpiEl) {
				kpiEl.innerHTML = '';
				kpiEl.appendChild(buildProxyKpiEl(data));
			}
			updateProxyLiveInPlace(proxyRoot);
			updateProxyGroupsInPlace(proxyRoot, data);
			updateProxyAnalyticsInPlace(proxyRoot, data);

			var searchIn = proxyRoot.querySelector('#sm-proxy-search');
			if (searchIn && document.activeElement !== searchIn && searchIn.value !== (ctx.state.proxySearch || ''))
				searchIn.value = ctx.state.proxySearch || '';

			var chipsEl = proxyRoot.querySelector('#sm-proxy-filter-chips');
			if (chipsEl) {
				chipsEl.innerHTML = '';
				buildProxyFilterChipsEl(data).forEach(function(ch) { chipsEl.appendChild(ch); });
			}

			var bodyEl = proxyRoot.querySelector('#sm-proxy-conns-body');
			if (bodyEl) {
				if (isProxyPaused()) {
					ctx.state.proxyNeedsRefreshOnResume = true;
					syncProxyPauseBadge(proxyRoot);
					var filteredRes = getFilteredProxyConns(data);
					syncProxyBatchCloseBtn(proxyRoot, filteredRes.list, data);
				} else {
					ctx.state.proxyNeedsRefreshOnResume = false;
					var tbl = buildProxyConnsTableEl(data);
					bodyEl.innerHTML = '';
					bodyEl.appendChild(tbl.wrap);
					var cntBadge = proxyRoot.querySelector('#sm-proxy-conns-count');
					if (cntBadge)
						cntBadge.textContent = tbl.shown === tbl.total ? String(tbl.total) : (tbl.shown + ' / ' + tbl.total);
					syncProxyBatchCloseBtn(proxyRoot, tbl.list, data);
					syncProxyPauseBadge(proxyRoot);
				}
			}
		}

		function buildProxyTab(data) {
			var curData = (data !== undefined) ? data : ctx.state.proxyData;
			var searchIn = E('input', {
				'id': 'sm-proxy-search',
				'type': 'search',
				'class': 'xui-inp',
				'placeholder': 'Поиск: хост, SNI, IP, клиент, правило, узел...',
				'value': ctx.state.proxySearch || ''
			});
			searchIn.addEventListener('input', function() {
				ctx.state.proxySearch = searchIn.value;
				refreshProxyConnsOnly();
			});

			var pauseBadge = E('span', {
				'id': 'sm-proxy-pause-badge',
				'class': 'xui-tag direct'
			});
			renderProxyPauseBadgeEl(
				pauseBadge,
				isProxyPaused(),
				!!ctx.state.proxyNeedsRefreshOnResume,
				ctx.state.proxyConnsPaused
					? ('Пауза (ручная)' + (ctx.state.proxyNeedsRefreshOnResume ? ' · есть обновления' : ''))
					: ((ctx.state.proxyHoverPaused || ctx.state.proxyScrollPaused)
						? ('Пауза (наведение)' + (ctx.state.proxyNeedsRefreshOnResume ? ' · есть обновления' : ''))
						: 'Live — автообновление активно (наведите на таблицу для паузы)')
			);

			var pauseBtn = E('button', {
				'id': 'sm-proxy-pause-btn',
				'type': 'button',
				'class': 'xui-btn sm ghost',
				'aria-pressed': ctx.state.proxyConnsPaused ? 'true' : 'false',
				'click': function() {
					ctx.state.proxyConnsPaused = !ctx.state.proxyConnsPaused;
					syncProxyPauseBadge(proxyRoot);
					if (!isProxyPaused() && ctx.state.proxyNeedsRefreshOnResume) {
						ctx.state.proxyNeedsRefreshOnResume = false;
						updateProxyInPlace(proxyRoot, ctx.state.proxyData);
					}
				}
			}, proxyPauseBtnContent(ctx.state.proxyConnsPaused));

			var connsBodyWrap = E('div', { 'id': 'sm-proxy-conns-body' });
			connsBodyWrap.addEventListener('mouseenter', function() {
				if (!ctx.state.proxyHoverPaused) {
					ctx.state.proxyHoverPaused = true;
					syncProxyPauseBadge(proxyRoot);
				}
			});
			connsBodyWrap.addEventListener('mouseleave', function() {
				if (ctx.state.proxyHoverPaused) {
					ctx.state.proxyHoverPaused = false;
					syncProxyPauseBadge(proxyRoot);
					if (!isProxyPaused() && ctx.state.proxyNeedsRefreshOnResume) {
						ctx.state.proxyNeedsRefreshOnResume = false;
						updateProxyInPlace(proxyRoot, ctx.state.proxyData);
					}
				}
			});

			var liveChartCanvas = E('canvas', { 'id': 'sm-proxy-live-chart', 'class': 'sm-canvas' });
			var liveChartTip = E('div', {
				'id': 'sm-proxy-live-chart-tip',
				'class': 'obs-chart-tip',
				'hidden': 'hidden'
			});

			liveChartCanvas.addEventListener('mousemove', function(ev) {
				var hist = liveChartCanvas._smProxyHistory || ctx.state.proxyHistory || [];
				var geom = liveChartCanvas._smProxyGeom;
				if (!Array.isArray(hist) || hist.length < 2 || !geom) {
					ctx.state.proxyHoverIdx = null;
					liveChartTip.hidden = true;
					return;
				}
				var rect = liveChartCanvas.getBoundingClientRect();
				var mx = ev.clientX - rect.left;
				var rel = Math.max(0, Math.min(1, (mx - geom.padL) / Math.max(1, geom.plotW)));
				var idx = utils.getChartIndexAtRel
					? utils.getChartIndexAtRel(rel, hist.length, geom.winSlots || 60, geom.hasAnim, geom.phase)
					: Math.max(0, Math.min(hist.length - 1, Math.round(rel * (hist.length - 1))));
				ctx.state.proxyHoverIdx = idx;
				var curPhase = ctx.getProxyAnimPhase ? ctx.getProxyAnimPhase() : null;
				proxy_panels.drawProxyLiveChart(liveChartCanvas, hist, idx, curPhase);
				var pt = hist[idx];
				if (!pt) return;
				liveChartTip.innerHTML =
					'<div class="tt obs-mono">' + utils.esc(utils.fmtTimeClock(pt.ts_ms || Date.now())) + '</div>' +
					'<div class="rx obs-mono">↓ DL: ' + utils.esc(utils.fmtBitsSpeed(pt.dl_bps)) + '</div>' +
					'<div class="tx obs-mono">↑ UL: ' + utils.esc(utils.fmtBitsSpeed(pt.ul_bps)) + '</div>' +
					'<div class="tt obs-mono">Сессий: ' + utils.esc(pt.active_conns != null ? String(pt.active_conns) : '—') + '</div>';
				liveChartTip.hidden = false;
				liveChartTip.style.left = Math.min(Math.max(8, mx + 12), Math.max(8, rect.width - 175)) + 'px';
				liveChartTip.style.top = '10px';
			});
			liveChartCanvas.addEventListener('mouseleave', function() {
				ctx.state.proxyHoverIdx = null;
				liveChartTip.hidden = true;
				var hist = liveChartCanvas._smProxyHistory || ctx.state.proxyHistory || [];
				var curPhase = ctx.getProxyAnimPhase ? ctx.getProxyAnimPhase() : null;
				proxy_panels.drawProxyLiveChart(liveChartCanvas, hist, null, curPhase);
			});
			if (ctx.charts && ctx.charts.observeCanvasResize) {
				ctx.charts.observeCanvasResize(liveChartCanvas, function() {
					var hist = liveChartCanvas._smProxyHistory || ctx.state.proxyHistory || [];
					var curPhase = ctx.getProxyAnimPhase ? ctx.getProxyAnimPhase() : null;
					proxy_panels.drawProxyLiveChart(liveChartCanvas, hist, ctx.state.proxyHoverIdx, curPhase);
				});
			}

			var liveChartPanel = E('div', { 'id': 'sm-proxy-live-chart-panel', 'class': 'xui-card obs-px-live-card' }, [
				E('div', { 'class': 'xui-card-head' }, [
					E('div', { 'class': 'xui-dash-head-left' }, [
						ui_kit.makeHeading(3, 'Трафик в реальном времени')
					]),
					E('div', { 'class': 'xui-dash-head-right' }, [
						E('span', { 'class': 'xui-tag muted addr' }, '1 Гц · /traffic')
					])
				]),
				E('div', { 'class': 'obs-px-chart-box' }, [
					liveChartCanvas,
					liveChartTip
				])
			]);

			var subTabsBar = E('div', {
				'id': 'sm-proxy-subtabs',
				'class': 'xui-subtabs',
				'role': 'tablist',
				'aria-label': 'Разделы Proxy'
			});

			var connsPanel = E('div', { 'id': 'sm-proxy-conns-panel', 'class': 'xui-card' }, [
				E('div', { 'class': 'xui-card-head' }, [
					E('div', { 'class': 'xui-dash-head-left' }, [
						ui_kit.makeHeading(3, 'Соединения через Proxy'),
						E('span', { 'id': 'sm-proxy-conns-count', 'class': 'xui-tag count' }, '0'),
						pauseBadge
					]),
					E('div', { 'class': 'xui-dash-head-right' }, [
						E('span', { 'id': 'sm-proxy-batch-close-host' }),
						pauseBtn
					])
				]),
				E('div', { 'class': 'xui-dash-table-bar' }, [
					searchIn,
					E('div', { 'id': 'sm-proxy-filter-chips', 'class': 'xui-dash-tags' })
				]),
				connsBodyWrap
			]);

			var loadingBox = E('div', { 'id': 'sm-proxy-loading', 'class': 'xui-alert info', 'style': 'margin-bottom:12px;' }, [
				icons.svg('spinner', { size: 15, class: 'obs-inline-icon obs-icon-spin' }),
				E('div', {}, [
					E('div', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, 'Загрузка данных Proxy'),
					E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text2);margin-top:2px;' }, 'Запрос активных узлов, задержек и сессий...')
				])
			]);

			var proxyRoot = E('div', { 'id': 'sm-proxy-root' }, [
				loadingBox,
				E('div', { 'id': 'sm-proxy-topbar' }),
				E('div', { 'id': 'sm-proxy-diag' }),
				E('div', { 'id': 'sm-proxy-active-wrap' }, [
					subTabsBar,
					E('div', { 'id': 'sm-proxy-overview-wrap', 'class': 'xui-dash-stack' }, [
						E('div', { 'id': 'sm-proxy-kpi' }),
						liveChartPanel,
						E('div', { 'id': 'sm-proxy-groups' }),
						E('div', { 'id': 'sm-proxy-analytics' }),
						connsPanel
					]),
					E('div', { 'id': 'sm-proxy-subpanel-wrap', 'style': 'display:none;' })
				])
			]);

			var onSelectInteract = function(ev) {
				var tgt = ev && ev.target;
				if (!tgt || !tgt.tagName) return;
				var sel = (String(tgt.tagName).toUpperCase() === 'SELECT')
					? tgt
					: (typeof tgt.closest === 'function' ? tgt.closest('select') : null);
				if (sel) {
					_localSelectInteractEl = sel;
					_localSelectInteractAtMs = Date.now();
				} else if (_localSelectInteractEl && tgt !== _localSelectInteractEl && !_localSelectInteractEl.contains(tgt)) {
					_localSelectInteractEl = null;
					_localSelectInteractAtMs = 0;
				}
			};
			proxyRoot.addEventListener('pointerdown', onSelectInteract, true);
			proxyRoot.addEventListener('mousedown', onSelectInteract, true);
			proxyRoot.addEventListener('change', function(ev) {
				if (ev && ev.target && _localSelectInteractEl === ev.target)
					_localSelectInteractAtMs = 0;
			}, true);

			rebuildSubTabsBar(proxyRoot, true);

			if (ctx._proxyOnResize && typeof window !== 'undefined' && window.removeEventListener) {
				window.removeEventListener('resize', ctx._proxyOnResize);
				ctx._proxyOnResize = null;
			}
			var onResize = function() {
				if (!proxyRoot.isConnected) {
					cleanupMaintMenu();
					stopPanelLogsTimer();
					if (typeof window !== 'undefined' && window.removeEventListener)
						window.removeEventListener('resize', onResize);
					if (ctx._proxyOnResize === onResize) ctx._proxyOnResize = null;
					return;
				}
				if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'overview') {
					drawProxyLiveChartFrame(ctx.getProxyAnimPhase ? ctx.getProxyAnimPhase() : null);
				}
			};
			ctx._proxyOnResize = onResize;
			if (typeof window !== 'undefined' && window.addEventListener)
				window.addEventListener('resize', onResize);

			updateProxyInPlace(proxyRoot, curData);
			if (getProxySubTab() !== 'overview') {
				switchProxySubTab(getProxySubTab(), proxyRoot);
			} else {
				setTimeout(function() {
					if (proxyRoot.isConnected && getProxySubTab() === 'overview' && isProxyApiReady(ctx.state.proxyData))
						drawProxyLiveChartFrame(ctx.getProxyAnimPhase ? ctx.getProxyAnimPhase() : null);
				}, 0);
			}
			if (!curData && !ctx.proxyInFlight)
				setTimeout(function() { fetchProxyData(false); }, 0);
			setTimeout(function() { probeTrubaAvailable(); }, 0);
			return proxyRoot;
		}

		return {
			fetchProxyData: fetchProxyData,
			getProxyDelayMeta: getProxyDelayMeta,
			formatProxyConnRule: formatProxyConnRule,
			formatProxyRuleShort: formatProxyRuleShort,
			matchesProxyRuleFilter: matchesProxyRuleFilter,
			isProxyPaused: isProxyPaused,
			syncProxyPauseBadge: syncProxyPauseBadge,
			runProxyDelayTest: runProxyDelayTest,
			buildProxyClientMap: buildProxyClientMap,
			buildProxyTopbarEl: buildProxyTopbarEl,
			buildProxyDiagCardEl: buildProxyDiagCardEl,
			buildProxyKpiEl: buildProxyKpiEl,
			buildProxyGroupsEl: buildProxyGroupsEl,
			buildProxyShareBarList: buildProxyShareBarList,
			buildProxyAnalyticsEl: buildProxyAnalyticsEl,
			getFilteredProxyConns: getFilteredProxyConns,
			buildProxyFilterChipsEl: buildProxyFilterChipsEl,
			buildProxyConnsTableEl: buildProxyConnsTableEl,
			updateProxyTopbarInPlace: updateProxyTopbarInPlace,
			updateProxyGroupsInPlace: updateProxyGroupsInPlace,
			updateProxyAnalyticsInPlace: updateProxyAnalyticsInPlace,
			refreshProxyConnsOnly: refreshProxyConnsOnly,
			updateProxyInPlace: updateProxyInPlace,
			updateProxyLiveInPlace: updateProxyLiveInPlace,
			drawProxyLiveChartFrame: drawProxyLiveChartFrame,
			buildProxyTab: buildProxyTab
		};
	}
});
