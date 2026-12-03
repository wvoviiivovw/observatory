'use strict';
'require baseclass';
'require ui';
'require observatory.api as api';
'require observatory.utils as utils';
'require observatory.icons as icons';
'require observatory.proxy_panels as proxy_panels';
'require observatory.truba_api as truba_api';
'require observatory.proxy_sections_ui as proxy_sections_ui';
'require observatory.proxy_nodes_ui as proxy_nodes_ui';
'require observatory.proxy_geo_ui as proxy_geo_ui';
'require observatory.proxy_dns_ui as proxy_dns_ui';
'require observatory.proxy_settings_ui as proxy_settings_ui';

return baseclass.extend({
	create: function(ctx) {
		var _logsAutoRefreshAtMs = 0;
		var _maintMenuOpen = false;
		var _maintMenuCleanup = null;

		function cleanupMaintMenu() {
			_maintMenuOpen = false;
			if (typeof _maintMenuCleanup === 'function') {
				try { _maintMenuCleanup(); } catch (_) {}
				_maintMenuCleanup = null;
			}
		}

		function normalizeProxySubTab(subTabId) {
			var id = String(subTabId || 'overview');
			if (id === 'nodes') return 'outbounds';
			if (id === 'sections' || id === 'geo' || id === 'rules') return 'routing';
			if (id === 'devices') return 'clients';
			if (id === 'core' || id === 'logs' || id === 'providers') return 'settings';
			return (id === 'overview' || id === 'outbounds' || id === 'routing' || id === 'clients' || id === 'dns' || id === 'settings') ? id : 'overview';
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
			if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'rules')
				renderSubTabPanel();
			api.callGetProxyRules().then(function(res) {
				ctx.proxyRulesInFlight = false;
				ctx.state.proxyRulesLoading = false;
				if (!ctx.root.isConnected) return;
				ctx.state.proxyRulesData = res || { ok: false, rules: [], total: 0, error: 'Пустой ответ' };
				if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'rules')
					renderSubTabPanel();
			}).catch(function(err) {
				ctx.proxyRulesInFlight = false;
				ctx.state.proxyRulesLoading = false;
				if (!ctx.root.isConnected) return;
				ctx.state.proxyRulesData = { ok: false, rules: [], total: 0, error: err ? err.message : 'Ошибка загрузки правил' };
				if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'rules')
					renderSubTabPanel();
			});
		}

		function fetchProxyProviders(force) {
			if (!isClashMonitoringEnabled()) return Promise.resolve(ctx.state.proxyProvidersData);
			if (ctx.proxyProvidersInFlight && !force) return;
			ctx.proxyProvidersInFlight = true;
			ctx.state.proxyProvidersLoading = true;
			if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'providers')
				renderSubTabPanel();
			api.callGetProxyProviders().then(function(res) {
				ctx.proxyProvidersInFlight = false;
				ctx.state.proxyProvidersLoading = false;
				if (!ctx.root.isConnected) return;
				ctx.state.proxyProvidersData = res || { ok: false, error: 'Пустой ответ' };
				if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'providers')
					renderSubTabPanel();
			}).catch(function(err) {
				ctx.proxyProvidersInFlight = false;
				ctx.state.proxyProvidersLoading = false;
				if (!ctx.root.isConnected) return;
				ctx.state.proxyProvidersData = { ok: false, error: err ? err.message : 'Ошибка загрузки провайдеров' };
				if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'providers')
					renderSubTabPanel();
			});
		}

		function fetchProxyLogs(force) {
			if (!isClashMonitoringEnabled()) return Promise.resolve(ctx.state.proxyLogsData);
			if (ctx.proxyLogsInFlight && !force) return;
			ctx.proxyLogsInFlight = true;
			ctx.state.proxyLogsLoading = true;
			var lvl = ctx.state.proxyLogsLevel || 'info';
			if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'settings' && !ctx.state.proxyLogsData)
				renderSubTabPanel();
			api.callGetProxyLogs(lvl, 150).then(function(res) {
				ctx.proxyLogsInFlight = false;
				ctx.state.proxyLogsLoading = false;
				if (!ctx.root.isConnected) return;
				ctx.state.proxyLogsData = res || { ok: false, source: '', level: lvl, lines: [], error: 'Пустой ответ' };
				if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'settings')
					renderSubTabPanel();
			}).catch(function(err) {
				ctx.proxyLogsInFlight = false;
				ctx.state.proxyLogsLoading = false;
				if (!ctx.root.isConnected) return;
				ctx.state.proxyLogsData = { ok: false, source: '', level: lvl, lines: [], error: err ? err.message : 'Ошибка загрузки логов' };
				if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'settings')
					renderSubTabPanel();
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
			isClashMonitoringEnabled: isClashMonitoringEnabled,
			switchProxySubTab: function(id) { switchProxySubTab(id); }
		};

		function getSubTabDefs() {
			return [
				{ id: 'overview', label: 'Дашборд' },
				{ id: 'outbounds', label: 'Outbounds' },
				{ id: 'routing', label: 'Маршрутизация' },
				{ id: 'clients', label: 'Клиенты' },
				{ id: 'dns', label: 'DNS' },
				{ id: 'settings', label: 'Настройки' }
			];
		}

		function getSubTabsSig() {
			return 'proxy-6-tabs';
		}

		function rebuildSubTabsBar(scopeNode, force) {
			var rootNode = (scopeNode && scopeNode.querySelector) ? scopeNode : ctx.contentEl;
			var proxyRoot = (rootNode && rootNode.id === 'sm-proxy-root') ? rootNode : (rootNode ? rootNode.querySelector('#sm-proxy-root') : null);
			if (!proxyRoot) return;
			var barHost = proxyRoot.querySelector('#sm-proxy-subtabs');
			if (!barHost) return;
			var sig = getSubTabsSig();
			if (!force && barHost.getAttribute('data-subtabs-sig') === sig && barHost.childNodes.length > 0)
				return;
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
		}

		function probeTrubaAvailable() {
			if (ctx.trubaProbeInFlight) return;
			ctx.trubaProbeInFlight = true;
			truba_api.detectAvailable(false).then(function(avail) {
				ctx.trubaProbeInFlight = false;
				if (!ctx.root.isConnected) return;
				var changed = (ctx.state.trubaAvailable !== avail);
				ctx.state.trubaAvailable = !!avail;
				if (avail) {
					ctx.state.trubaStatus = truba_api.getLastStatus();
					if (!ctx.state.trubaConfig && !ctx.state.trubaConfigLoading)
						fetchTrubaConfig(false);
					if (!ctx.state.trubaCatalog && !ctx.state.trubaCatalogLoading)
						fetchTrubaCatalog(false);
				}
				if (changed && ctx.state.activeTab === 'proxy') {
					rebuildSubTabsBar(ctx.contentEl, true);
					updateProxyInPlace(ctx.contentEl, ctx.state.proxyData);
				}
			}).catch(function() {
				ctx.trubaProbeInFlight = false;
			});
		}

		function fetchTrubaStatus(force) {
			if (ctx.state.trubaStatusLoading && !force) return;
			ctx.state.trubaStatusLoading = true;
			truba_api.getStatus().then(function(res) {
				ctx.state.trubaStatusLoading = false;
				if (!ctx.root.isConnected) return;
				if (res && res.ok === true) {
					ctx.state.trubaAvailable = true;
					ctx.state.trubaStatus = res;
				}
				if (ctx.state.activeTab === 'proxy') {
					rebuildSubTabsBar(ctx.contentEl, false);
					updateProxyTopbarInPlace(ctx.contentEl, ctx.state.proxyData);
					if (getProxySubTab() === 'settings')
						renderSubTabPanel();
				}
			}).catch(function() {
				ctx.state.trubaStatusLoading = false;
			});
		}

		function fetchTrubaConfig(force) {
			if (ctx.state.trubaConfigLoading && !force)
				return ctx.state.trubaConfigPromise || Promise.resolve(ctx.state.trubaConfig);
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
					if (getProxySubTab() !== 'overview')
						renderSubTabPanel();
					else if (ctx.state.proxyData)
						updateProxyInPlace(ctx.contentEl, ctx.state.proxyData);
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
				}
				if (ctx.state.activeTab === 'proxy') {
					var curSub = getProxySubTab();
					if (curSub === 'routing' || curSub === 'settings')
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

		function renderSubTabPanel(scopeNode) {
			var rootNode = (scopeNode && scopeNode.querySelector) ? scopeNode : ctx.contentEl;
			var proxyRoot = (rootNode && rootNode.id === 'sm-proxy-root') ? rootNode : (rootNode ? rootNode.querySelector('#sm-proxy-root') : null);
			if (!proxyRoot) return;
			var subHost = proxyRoot.querySelector('#sm-proxy-subpanel-wrap');
			if (!subHost) return;

			var activeEl = (typeof document !== 'undefined') ? document.activeElement : null;
			var activeInPanel = !!(activeEl && subHost.contains(activeEl));
			var activeId = (activeInPanel && activeEl.id) ? activeEl.id : '';
			var activeFocusKey = (activeInPanel && typeof activeEl.getAttribute === 'function') ? (activeEl.getAttribute('data-focus-key') || '') : '';
			var selStart = (activeEl && typeof activeEl.selectionStart === 'number') ? activeEl.selectionStart : null;
			var selEnd = (activeEl && typeof activeEl.selectionEnd === 'number') ? activeEl.selectionEnd : null;

			var subTab = getProxySubTab();
			subHost.innerHTML = '';
			if ((subTab === 'outbounds' || subTab === 'routing' || subTab === 'clients' || subTab === 'dns') && !ctx.state.trubaAvailable) {
				subHost.appendChild(E('div', { 'class': 'xui-wrap' }, [
					E('div', { 'class': 'xui-alert info' }, [
						icons.svg('alert', { class: 'obs-inline-icon' }),
						E('div', {}, 'Пакет оркестратора truba-proxy не обнаружен на роутере. Установите truba-proxy для управления Outbounds, маршрутизацией, клиентами и DNS.')
					]),
					E('div', {}, E('button', {
						'type': 'button',
						'class': 'xui-btn primary',
						'click': function() { switchProxySubTab('settings'); }
					}, 'Открыть Настройки'))
				]));
			} else if (subTab === 'outbounds') {
				subHost.appendChild(proxy_nodes_ui.buildProxyNodesPanel(ctx, panelHelpers));
			} else if (subTab === 'routing') {
				subHost.appendChild(proxy_sections_ui.buildProxySectionsPanel(ctx, panelHelpers));
			} else if (subTab === 'clients') {
				subHost.appendChild(proxy_settings_ui.buildProxyDevicesPanel(ctx, panelHelpers));
			} else if (subTab === 'dns') {
				subHost.appendChild(proxy_dns_ui.buildProxyDnsPanel(ctx, panelHelpers));
			} else if (subTab === 'settings') {
				subHost.appendChild(proxy_settings_ui.buildProxyCoreSettingsPanel(ctx, panelHelpers));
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
			if (ctx.state.proxySubTab === 'settings' && !ctx.state.proxyLogsData && !ctx.state.proxyLogsLoading)
				fetchProxyLogs(false);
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

		function protoDisplayMeta(rawType) {
			var t = String(rawType || '').toLowerCase();
			if (t === 'direct') return { label: 'DIRECT', cls: 'direct' };
			if (t === 'block' || t === 'reject') return { label: 'BLOCK', cls: 'block' };
			if (t === 'vless') return { label: 'VLESS', cls: 'net' };
			if (t === 'vmess') return { label: 'VMESS', cls: 'net' };
			if (t === 'trojan') return { label: 'TROJAN', cls: 'net' };
			if (t === 'shadowsocks' || t === 'ss') return { label: 'SS', cls: 'net' };
			if (t === 'hysteria2' || t === 'hy2') return { label: 'HY2', cls: 'net' };
			if (t === 'tuic') return { label: 'TUIC', cls: 'net' };
			if (t === 'wireguard' || t === 'wg') return { label: 'WG', cls: 'net' };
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
				return { tag: '', name: '—', proto: '', protoCls: 'muted', sub: '', isDirect: false, isBlock: false, isGlobal: false, isGroup: false, configFound: false };
			}
			if (lc === 'direct') {
				return { tag: tag, name: 'Direct (напрямую)', shortName: 'Direct', proto: 'DIRECT', protoCls: 'direct', sub: 'Прямой выход через WAN', isDirect: true, isBlock: false, isGlobal: false, isGroup: false, configFound: true };
			}
			if (lc === 'block' || lc === 'reject') {
				return { tag: tag, name: 'Block (блокировка)', shortName: 'Block', proto: 'BLOCK', protoCls: 'block', sub: 'Сброс трафика', isDirect: false, isBlock: true, isGlobal: false, isGroup: false, configFound: true };
			}
			if (lc === 'global') {
				return { tag: tag, name: 'GLOBAL', shortName: 'GLOBAL', proto: 'GROUP', protoCls: 'muted', sub: 'Системная группа sing-box', isDirect: false, isBlock: false, isGlobal: true, isGroup: true, configFound: true };
			}
			var cfg = ctx.state.trubaConfig || {};
			var outbounds = Array.isArray(cfg.outbounds) ? cfg.outbounds : [];
			for (var i = 0; i < outbounds.length; i++) {
				var o = outbounds[i];
				if (!o) continue;
				var oid = String(o.id || o['.name'] || '');
				if (oid === tag || (o.name && String(o.name) === tag)) {
					var pm = protoDisplayMeta(o.type);
					var subTxt = '';
					if (o.type === 'interface') {
						subTxt = 'Интерфейс: ' + (o.bind_interface || o.server || '—');
					} else if (o.server) {
						subTxt = o.server + (o.port ? (':' + o.port) : '');
					} else if (o.type === 'selector' || o.type === 'urltest') {
						var mc = Array.isArray(o.members) ? o.members.length : 0;
						subTxt = 'Группа · ' + mc + ' узл.';
					} else if (o.bind_interface) {
						subTxt = 'Интерфейс: ' + o.bind_interface;
					} else {
						subTxt = 'ID: ' + oid;
					}
					var hName = String(o.name || '').trim() || oid;
					return {
						tag: tag,
						name: hName,
						shortName: hName,
						proto: pm.label,
						protoCls: pm.cls,
						sub: subTxt,
						isDirect: o.type === 'direct',
						isBlock: o.type === 'block',
						isGlobal: false,
						isGroup: o.type === 'selector' || o.type === 'urltest',
						groupMode: (o.type === 'selector' || o.type === 'urltest') ? o.type : '',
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
						isDirect: false,
						isBlock: false,
						isGlobal: false,
						isGroup: true,
						groupMode: s.group_mode || 'urltest',
						enabled: s.enabled !== '0' && s.enabled !== false,
						configFound: true
					};
				}
			}
			return {
				tag: tag,
				name: tag,
				shortName: tag,
				proto: 'PROXY',
				protoCls: 'net',
				sub: /^node_|^sub_|^iface_/.test(tag) ? ('ID: ' + tag) : 'Узел прокси',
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

		function formatProxyRuleShort(ruleStr) {
			var s = String(ruleStr || '').trim();
			if (!s) return '';
			if (s.toLowerCase() === 'final' || s.toLowerCase() === 'match')
				return 'По умолчанию';
			var rsMatch = s.match(/rule_set=\[([^\]]*)\]/i);
			if (rsMatch) {
				var items = rsMatch[1].trim().split(/[\s,]+/).filter(Boolean);
				var routeMatch = s.match(/=>\s*route\(([^)]+)\)/i) || s.match(/=>\s*([^\s(]+(?:\([^)]*\))?)/i);
				var targetRaw = routeMatch ? String(routeMatch[1] || '').trim() : '';
				var targetHuman = targetRaw ? resolveProxyNodeMeta(targetRaw).shortName : '';
				var label = items.length === 1
					? resolveRulesetLabel(items[0])
					: (resolveRulesetLabel(items[0]) + ' +' + (items.length - 1));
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
				lhs = lhs.replace(/^domain_suffix=/i, 'домен ').replace(/^domain=/i, 'домен ').replace(/^ip_cidr=/i, 'IP ');
				return utils.middleTruncate(lhs, 24) + ' → ' + tgtHuman;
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
					renderProxyPauseBadgeEl(badge, true, hasQ, 'Пауза (наведение/скролл)' + (hasQ ? ' · есть обновления' : ''));
				} else {
					renderProxyPauseBadgeEl(badge, false, false, 'Live — автообновление активно (наведите или прокрутите таблицу для паузы)');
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
			else if (st === 'outbounds')
				renderSubTabPanel();
		}

		function runProxyDelayTest(targetName) {
			if (!isClashMonitoringEnabled()) {
				ui.addNotification(null, E('p', 'Мониторинг Clash API отключён'), 'info');
				return;
			}
			if (!targetName || ctx.state.proxyDelaysTesting[targetName]) return;
			var dispLabel = resolveProxyNodeMeta(targetName).name;
			ctx.state.proxyDelaysTesting[targetName] = true;
			refreshAfterDelayUpdate();
			api.callTestProxyDelay(targetName, 'https://www.gstatic.com/generate_204', 3000).then(function(res) {
				delete ctx.state.proxyDelaysTesting[targetName];
				if (!ctx.root.isConnected) return;
				if (!ctx.state.proxyData) ctx.state.proxyData = {};
				if (!ctx.state.proxyData.nodes_delay) ctx.state.proxyData.nodes_delay = {};
				if (res && res.status === 'ok' && res.delay != null && Number(res.delay) > 0) {
					ctx.state.proxyData.nodes_delay[targetName] = Number(res.delay);
					ui.addNotification(null, E('p', dispLabel + ': ' + Math.round(Number(res.delay)) + ' мс'), 'info');
					refreshAfterDelayUpdate();
					fetchProxyData(true);
				} else {
					ctx.state.proxyData.nodes_delay[targetName] = 0;
					ui.addNotification(null, E('p', (res && res.message) || ('Таймаут замера задержки для ' + dispLabel)), 'warning');
					refreshAfterDelayUpdate();
				}
			}).catch(function(err) {
				delete ctx.state.proxyDelaysTesting[targetName];
				if (!ctx.root.isConnected) return;
				ui.addNotification(null, E('p', 'Ошибка теста задержки: ' + (err ? err.message : '')), 'danger');
				refreshAfterDelayUpdate();
			});
		}

		function buildProxyClientMap(data) {
			var map = {};
			var snapClients = (ctx.state.snapshot && ctx.state.snapshot.clients) || [];
			snapClients.forEach(function(cl) {
				if (cl && cl.ip && cl.hostname) map[cl.ip] = cl.hostname;
			});
			((data && data.by_client) || []).forEach(function(bc) {
				if (bc && bc.ip && bc.name) map[bc.ip] = bc.name;
			});
			return map;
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
				ui.addNotification(null, E('p', 'Ошибка (' + label + '): ' + (err ? err.message : '')), 'danger');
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
						'role': 'menuitem',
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
			}

			draw();
			return host;
		}

		function buildProxyTopbarEl(data) {
			cleanupMaintMenu();
			var cs = (data && data.status) || {};
			var tStat = ctx.state.trubaStatus || truba_api.getLastStatus() || {};
			var tCfgG = (ctx.state.trubaConfig && ctx.state.trubaConfig.global) || {};
			var managedEngine = (tStat.engine && typeof tStat.engine === 'object') ? tStat.engine : null;
			var engineLbl = formatCleanEngineVersion(cs, tStat);
			if (managedEngine && managedEngine.version_family) engineLbl += ' [' + managedEngine.version_family + ']';

			var isRunning = !!(tStat.running || (cs.reachable && cs.auth_ok !== false));
			var stBadge = isRunning
				? E('span', { 'class': 'xui-tag direct' }, '● Работает')
				: E('span', { 'class': 'xui-tag muted' }, '○ Остановлен');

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
			var trubaStopTopBtn = null;
			if (ctx.state.trubaAvailable) {
				var iModeTxt = String(tCfgG.intercept_mode || (tStat.low_ram_effective ? 'tproxy' : 'tun')).toUpperCase();
				trubaModePill = E('span', {
					'role': 'button',
					'tabindex': '0',
					'class': 'xui-tag ' + (tStat.low_ram_effective ? 'warn' : 'net'),
					'style': 'cursor:pointer;',
					'title': 'Режим перехвата трафика (' + iModeTxt + ') — нажмите для перехода в Настройки',
					'click': function() { switchProxySubTab('settings'); },
					'keydown': function(ev) {
						if (ev.key === 'Enter' || ev.key === ' ') {
							ev.preventDefault();
							switchProxySubTab('settings');
						}
					}
				}, iModeTxt + (tStat.low_ram_effective ? ' · Low-RAM' : ''));

				trubaApplyTopBtn = E('button', {
					'type': 'button',
					'class': 'xui-btn primary',
					'disabled': (ctx.state.trubaApplying || ctx.state.trubaStopping) ? 'disabled' : null,
					'title': 'Скомпилировать, проверить и запустить/применить конфигурацию прокси (с 15с авто-откатом)',
					'click': function() {
						ctx.state.trubaApplying = true;
						ctx.state.trubaApplyStep = 'Запуск сборки...';
						updateProxyTopbarInPlace(ctx.contentEl, ctx.state.proxyData);
						truba_api.saveGlobal({ mode: 'managed', enabled: '1' }).then(function() {
							return truba_api.applyConfig({
								onProgress: function(st) {
									if (!ctx.root.isConnected || !st || !st.step) return;
									ctx.state.trubaApplyStep = String(st.step);
									updateProxyTopbarInPlace(ctx.contentEl, ctx.state.proxyData);
								}
							});
						}).then(function(res) {
							ctx.state.trubaApplying = false;
							ctx.state.trubaApplyStep = '';
							if (!ctx.root.isConnected) return;
							if (!res || res.ok === false) {
								ui.addNotification(null, E('p', 'Ошибка применения конфигурации: ' + ((res && (res.error || (res.errors && res.errors[0]) || res.message)) || 'авто-откат')), 'danger');
							} else {
								ui.addNotification(null, E('p', 'Конфигурация прокси применена и запущена!'), 'info');
							}
							fetchTrubaStatus(true);
							fetchTrubaConfig(true);
							fetchProxyData(true);
						}).catch(function(err) {
							ctx.state.trubaApplying = false;
							ctx.state.trubaApplyStep = '';
							if (!ctx.root.isConnected) return;
							ui.addNotification(null, E('p', 'Ошибка применения: ' + (err ? err.message : '')), 'danger');
							updateProxyTopbarInPlace(ctx.contentEl, ctx.state.proxyData);
						});
					}
				}, ctx.state.trubaApplying
					? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), ctx.state.trubaApplyStep || 'Применение...']
					: [icons.svg('play', { class: 'obs-inline-icon' }), 'Применить']);

				trubaStopTopBtn = E('button', {
					'type': 'button',
					'class': 'xui-btn danger',
					'disabled': (ctx.state.trubaStopping || ctx.state.trubaApplying || !tStat.running) ? 'disabled' : null,
					'title': 'Остановить прокси-ядро и вернуть прямой интернет (настройки сохраняются)',
					'click': function() {
						ctx.state.trubaStopping = true;
						updateProxyTopbarInPlace(ctx.contentEl, ctx.state.proxyData);
						var stopCall = (typeof truba_api.stopProxy === 'function')
							? truba_api.stopProxy()
							: truba_api.saveGlobal({ enabled: '0' }).then(function() { return truba_api.restoreNativeInternet(); });
						stopCall.then(function(res) {
							ctx.state.trubaStopping = false;
							if (!ctx.root.isConnected) return;
							if (res && res.ok === false) {
								ui.addNotification(null, E('p', 'Ошибка остановки прокси: ' + (res.error || '')), 'danger');
							} else {
								ui.addNotification(null, E('p', 'Прокси остановлен, восстановлен прямой WAN'), 'warning');
							}
							fetchTrubaStatus(true);
							fetchTrubaConfig(true);
							fetchProxyData(true);
						}).catch(function(err) {
							ctx.state.trubaStopping = false;
							if (!ctx.root.isConnected) return;
							ui.addNotification(null, E('p', 'Ошибка остановки: ' + (err ? err.message : '')), 'danger');
							updateProxyTopbarInPlace(ctx.contentEl, ctx.state.proxyData);
						});
					}
				}, ctx.state.trubaStopping
					? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Остановка...']
					: [icons.svg('pause', { class: 'obs-inline-icon' }), 'Остановить']);
			}

			// Maintenance dropdown menu (fixed-position portal on document.body so it never collides with subtabs)
			var menuWrap = E('div', { 'class': 'xui-dropdown' });
			var menuTrigger = E('button', {
				'id': 'sm-proxy-maint-trigger',
				'type': 'button',
				'class': 'xui-btn ghost',
				'aria-haspopup': 'menu',
				'aria-expanded': 'false',
				'title': 'Обслуживание и дополнительные действия Proxy'
			}, [
				icons.svg('moreHorizontal', { class: 'obs-inline-icon' }),
				'Обслуживание',
				icons.svg('chevronDown', { class: 'obs-inline-icon' })
			]);
			var menuPop = E('div', {
				'id': 'sm-proxy-maint-menu',
				'class': 'xui-dropdown-portal',
				'role': 'menu',
				'hidden': 'hidden'
			});

			function applyThemeToPortal(el) {
				if (!el || typeof document === 'undefined') return;
				var src = document.querySelector('.sm-wrap') || document.documentElement;
				if (!src || typeof src.getAttribute !== 'function') return;
				var theme = src.getAttribute('data-sm-theme') || (document.documentElement && document.documentElement.getAttribute('data-sm-theme'));
				var mode = src.getAttribute('data-sm-mode') || (document.documentElement && document.documentElement.getAttribute('data-sm-mode'));
				if (theme) el.setAttribute('data-sm-theme', theme);
				if (mode) el.setAttribute('data-sm-mode', mode);
			}

			function positionPortal(el, triggerEl) {
				if (!el || !triggerEl || typeof window === 'undefined') return;
				var rect = triggerEl.getBoundingClientRect();
				var vw = window.innerWidth || document.documentElement.clientWidth || 1024;
				var vh = window.innerHeight || document.documentElement.clientHeight || 768;
				var pad = 8;
				var gap = 4;
				el.style.visibility = 'hidden';
				el.style.top = '0px';
				el.style.left = '0px';
				el.hidden = false;
				var mRect = el.getBoundingClientRect();
				var mw = mRect.width || 240;
				var mh = mRect.height || 200;
				var left = Math.max(pad, Math.min(rect.right - mw, vw - mw - pad));
				var spaceBelow = vh - rect.bottom - gap - pad;
				var spaceAbove = rect.top - gap - pad;
				var top;
				if (spaceBelow >= mh || spaceBelow >= spaceAbove) {
					top = rect.bottom + gap;
					if (top + mh > vh - pad) top = Math.max(pad, vh - mh - pad);
				} else {
					top = rect.top - mh - gap;
					if (top < pad) top = pad;
				}
				el.style.left = Math.round(left) + 'px';
				el.style.top = Math.round(top) + 'px';
				el.style.visibility = '';
			}

			function closeMenu(returnFocus) {
				menuPop.hidden = true;
				if (menuPop.parentNode) menuPop.parentNode.removeChild(menuPop);
				menuTrigger.setAttribute('aria-expanded', 'false');
				cleanupMaintMenu();
				if (typeof window !== 'undefined' && window._xuiActiveDropdownClose === closeMenu)
					window._xuiActiveDropdownClose = null;
				if (returnFocus && menuTrigger.isConnected && typeof menuTrigger.focus === 'function')
					menuTrigger.focus({ preventScroll: true });
			}

			function openMenu() {
				if (typeof window !== 'undefined' && typeof window._xuiActiveDropdownClose === 'function' && window._xuiActiveDropdownClose !== closeMenu) {
					try { window._xuiActiveDropdownClose(); } catch (_) {}
				}
				cleanupMaintMenu();
				applyThemeToPortal(menuPop);
				document.body.appendChild(menuPop);
				positionPortal(menuPop, menuTrigger);
				menuTrigger.setAttribute('aria-expanded', 'true');
				_maintMenuOpen = true;
				if (typeof window !== 'undefined') window._xuiActiveDropdownClose = closeMenu;
				var onDocClick = function(ev) {
					if (!menuWrap.isConnected) {
						closeMenu(false);
						return;
					}
					if (!menuWrap.contains(ev.target) && !menuPop.contains(ev.target))
						closeMenu(false);
				};
				var onDocKey = function(ev) {
					if (!menuWrap.isConnected) {
						closeMenu(false);
						return;
					}
					if (ev.key === 'Escape') {
						ev.preventDefault();
						closeMenu(true);
					}
				};
				var onScrollOrResize = function(ev) {
					if (ev && ev.type === 'scroll' && ev.target && (ev.target === menuPop || (menuPop.contains && menuPop.contains(ev.target))))
						return;
					closeMenu(false);
				};
				document.addEventListener('click', onDocClick);
				document.addEventListener('keydown', onDocKey);
				window.addEventListener('scroll', onScrollOrResize, true);
				window.addEventListener('resize', onScrollOrResize);
				_maintMenuCleanup = function() {
					document.removeEventListener('click', onDocClick);
					document.removeEventListener('keydown', onDocKey);
					window.removeEventListener('scroll', onScrollOrResize, true);
					window.removeEventListener('resize', onScrollOrResize);
					if (menuPop.parentNode) menuPop.parentNode.removeChild(menuPop);
				};
			}

			menuTrigger.addEventListener('click', function(ev) {
				if (ev && ev.stopPropagation) ev.stopPropagation();
				if (menuPop.hidden) openMenu();
				else closeMenu(false);
			});

			var zUrl = utils.resolveZashboardUrl(cs);
			if (zUrl) {
				menuPop.appendChild(E('button', {
					'type': 'button',
					'role': 'menuitem',
					'class': 'xui-dropdown-item',
					'title': 'Открыть веб-интерфейс Zashboard (' + zUrl + ')',
					'click': function() {
						closeMenu(false);
						window.open(zUrl, '_blank', 'noopener,noreferrer');
					}
				}, [icons.svg('externalLink', { class: 'obs-inline-icon' }), 'Открыть Zashboard (/ui/)']));
			}

			menuPop.appendChild(E('button', {
				'type': 'button',
				'role': 'menuitem',
				'class': 'xui-dropdown-item',
				'click': function() {
					closeMenu(false);
					openProxyCore();
				}
			}, [icons.svg('sliders', { class: 'obs-inline-icon' }), 'Настройки ядра']));

			if (apiReady) {
				menuPop.appendChild(E('div', { 'class': 'xui-dropdown-sep', 'role': 'separator' }));
				menuPop.appendChild(E('button', {
					'type': 'button',
					'role': 'menuitem',
					'class': 'xui-dropdown-item',
					'title': 'Очистить пул FakeIP в ядре прокси',
					'click': function(ev) {
						closeMenu(false);
						runMaintenanceAction('flush_fakeip', 'Сброс FakeIP', ev.currentTarget);
					}
				}, [icons.svg('refresh', { class: 'obs-inline-icon' }), 'Сбросить FakeIP']));

				menuPop.appendChild(E('button', {
					'type': 'button',
					'role': 'menuitem',
					'class': 'xui-dropdown-item',
					'title': 'Сбросить внутренний DNS кэш прокси-ядра',
					'click': function(ev) {
						closeMenu(false);
						runMaintenanceAction('flush_dns', 'Сброс DNS кэша', ev.currentTarget);
					}
				}, [icons.svg('refresh', { class: 'obs-inline-icon' }), 'Сбросить DNS кэш']));

				menuPop.appendChild(buildMenuConfirmItem({
					key: 'proxy_maint_reload',
					label: 'Reload конфига',
					promptText: 'Reload конфига?',
					icon: 'refresh',
					title: 'Перезагрузить конфигурацию прокси без полного рестарта',
					onConfirm: function() { runMaintenanceAction('reload_config', 'Reload конфига'); }
				}, closeMenu));

				menuPop.appendChild(buildMenuConfirmItem({
					key: 'proxy_maint_restart',
					label: 'Рестарт прокси',
					promptText: 'Рестарт ядра?',
					icon: 'alert',
					danger: true,
					title: 'Перезапустить сервис прокси-ядра',
					onConfirm: function() { runMaintenanceAction('restart_service', 'Рестарт прокси'); }
				}, closeMenu));

				menuPop.appendChild(buildMenuConfirmItem({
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
				}, closeMenu));
			}

			if (ctx.state.trubaAvailable) {
				menuPop.appendChild(E('div', { 'class': 'xui-dropdown-sep', 'role': 'separator' }));
				menuPop.appendChild(buildMenuConfirmItem({
					key: 'truba_top_restore',
					label: 'Прямой WAN',
					promptText: 'Сбросить прокси?',
					icon: 'shield',
					danger: true,
					title: 'Аварийный сброс перехвата truba-proxy и возврат прямого доступа в интернет (< 2 сек)',
					onConfirm: function() {
						truba_api.restoreNativeInternet().then(function() {
							ui.addNotification(null, E('p', 'Прямой доступ в WAN восстановлен'), 'warning');
							fetchTrubaStatus(true);
							fetchProxyData(true);
						}).catch(function(err) {
							ui.addNotification(null, E('p', 'Ошибка Прямой WAN: ' + (err ? err.message : '')), 'danger');
						});
					}
				}, closeMenu));
			}

			menuWrap.appendChild(menuTrigger);

			return E('div', { 'class': 'obs-px-topbar xui-card' }, [
				E('div', { 'class': 'obs-px-topbar-main' }, [
					E('div', { 'class': 'obs-px-topbar-meta' }, utils.notNull([
						E('span', { 'class': 'xui-tag balancer' }, engineLbl),
						trubaModePill,
						stBadge
					]))
				]),
				E('div', { 'class': 'obs-px-topbar-controls' }, utils.notNull([
					apiReady ? E('div', { 'class': 'xui-seg', 'role': 'group', 'aria-label': 'Режим маршрутизации' }, modeBtns) : null,
					trubaApplyTopBtn ? E('span', { 'class': 'obs-px-divider', 'aria-hidden': 'true' }) : null,
					trubaApplyTopBtn,
					trubaStopTopBtn,
					E('span', { 'class': 'obs-px-divider', 'aria-hidden': 'true' }),
					menuWrap
				]))
			]);
		}

		function buildProxyDiagCardEl(data, errText) {
			var tStat = ctx.state.trubaStatus || truba_api.getLastStatus() || {};
			var title;
			var desc;
			if (!tStat.running) {
				title = 'Прокси-ядро остановлено';
				desc = 'Добавьте узлы или подписки во вкладке «Outbounds», настройте правила в «Маршрутизация» и нажмите «Применить» вверху для запуска.';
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
				}, 'Перейти в Outbounds'),
				E('button', {
					'type': 'button',
					'class': 'xui-btn ghost',
					'click': function() { switchProxySubTab('routing'); }
				}, 'Маршрутизация'),
				E('button', {
					'type': 'button',
					'class': 'xui-btn ghost',
					'click': openProxyCore
				}, 'Настройки'),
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
					E('div', { 'class': 'xui-dash-kpi-val' }, [
						E('span', { 'id': 'sm-proxy-kpi-dl-bps', 'class': 'sm-text-rx' }, '↓ ' + utils.fmtBitsSpeed(sum.dl_bps)),
						E('span', { 'id': 'sm-proxy-kpi-ul-bps', 'class': 'sm-text-tx' }, '↑ ' + utils.fmtBitsSpeed(sum.ul_bps))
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
					E('div', { 'class': 'xui-dash-kpi-val' }, [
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

			var nodeOrder = [];
			var seenTags = {};
			function registerTag(t) {
				var tag = String(t || '').trim();
				if (!tag || seenTags[tag] || tag.toLowerCase() === 'global') return;
				seenTags[tag] = true;
				nodeOrder.push(tag);
			}

			var cfgOutbounds = Array.isArray(cfg.outbounds) ? cfg.outbounds : [];
			cfgOutbounds.forEach(function(o) {
				if (!o || o.enabled === '0' || o.enabled === false) return;
				if (o.type === 'block') return;
				registerTag(o.id || o['.name']);
			});
			var cfgSubs = Array.isArray(cfg.subscriptions) ? cfg.subscriptions : [];
			cfgSubs.forEach(function(s) {
				if (!s || s.enabled === '0' || s.enabled === false) return;
				registerTag(s.id || s['.name']);
			});
			byOut.forEach(function(item) {
				if (item && item.name) registerTag(item.name);
			});
			groups.forEach(function(grp) {
				if (!grp) return;
				if (grp.now) registerTag(grp.now);
				if (Array.isArray(grp.all)) {
					grp.all.forEach(function(n) { registerTag(n); });
				}
			});

			var activeInGroup = {};
			groups.forEach(function(grp) {
				if (grp && grp.now) activeInGroup[grp.now] = true;
			});

			var testableTags = [];
			var nodeEntries = nodeOrder.map(function(tag) {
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
				var canTest = !meta.isDirect && !meta.isBlock;
				if (canTest) testableTags.push(tag);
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
					isReady: isReady,
					canTest: canTest
				};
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
				'title': 'Проверить задержку всех прокси-узлов',
				'click': function() {
					testableTags.forEach(function(t) { runProxyDelayTest(t); });
				}
			}, anyTesting
				? [icons.svg('spinner', { size: 12, class: 'obs-inline-icon obs-icon-spin' }), 'Проверка...']
				: [icons.svg('zap', { size: 12, class: 'obs-inline-icon' }), 'Проверить все']) : null;

			var nodeCards = nodeEntries.map(function(n) {
				var isFiltered = ctx.state.proxyOutboundFilter === n.tag;
				var dotCls = 'xui-dash-dot';
				var statusBadge;
				if (n.isTesting) {
					dotCls += ' warn';
					statusBadge = E('span', { 'class': 'xui-tag warn' }, 'Тест…');
				} else if (n.isTimeout) {
					dotCls += ' err';
					statusBadge = E('span', { 'class': 'xui-tag block' }, 'Таймаут');
				} else if (n.hasTraffic) {
					dotCls += ' working';
					statusBadge = E('span', { 'class': 'xui-tag direct' }, 'Работает · ' + n.actConns + ' сес.');
				} else if (n.isReady) {
					dotCls += ' ok';
					statusBadge = E('span', { 'class': 'xui-tag ' + (n.delayMeta ? n.delayMeta.tagCls : 'direct') }, 'Готов · ' + n.delayMeta.text);
				} else if (n.meta.isDirect) {
					dotCls += ' ok';
					statusBadge = E('span', { 'class': 'xui-tag muted' }, 'Прямой');
				} else {
					statusBadge = E('span', { 'class': 'xui-tag muted' }, 'Ожидание');
				}

				var delayChip = (n.hasTraffic && n.delayMeta && !n.isTesting)
					? E('span', { 'class': 'xui-tag addr ' + (n.delayMeta.tagCls || 'muted') }, n.delayMeta.text)
					: null;

				var testBtn = n.canTest ? E('button', {
					'type': 'button',
					'class': 'xui-icon-btn',
					'style': 'width:24px;height:24px;min-width:24px;min-height:24px;',
					'title': 'Проверить задержку узла «' + n.meta.name + '»',
					'disabled': n.isTesting ? 'disabled' : null,
					'click': function(ev) {
						if (ev && ev.stopPropagation) ev.stopPropagation();
						runProxyDelayTest(n.tag);
					}
				}, icons.svg(n.isTesting ? 'spinner' : 'zap', { size: 12, class: 'obs-inline-icon' + (n.isTesting ? ' obs-icon-spin' : '') })) : null;

				var cardCls = 'xui-dash-node is-clickable'
					+ (n.hasTraffic ? ' is-working' : '')
					+ (n.isTimeout ? ' is-error' : '')
					+ (isFiltered ? ' is-selected' : '');

				var leftFoot;
				if (n.dlBps > 0 || n.ulBps > 0) {
					leftFoot = E('span', {}, [
						E('span', { 'class': 'sm-text-rx' }, '↓ ' + utils.fmtBitsSpeed(n.dlBps)),
						' · ',
						E('span', { 'class': 'sm-text-tx' }, '↑ ' + utils.fmtBitsSpeed(n.ulBps))
					]);
				} else if (n.dlBytes > 0 || n.ulBytes > 0) {
					leftFoot = E('span', { 'class': 'sm-text-muted' }, '↓ ' + utils.fmtBytes(n.dlBytes) + ' · ↑ ' + utils.fmtBytes(n.ulBytes));
				} else {
					leftFoot = E('span', { 'class': 'sm-text-muted' }, 'Нет активного трафика');
				}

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
						E('span', { 'class': 'xui-tag ' + n.meta.protoCls }, n.meta.proto)
					]),
					E('div', { 'class': 'xui-dash-node-sub', 'title': n.meta.sub }, n.meta.sub),
					E('div', { 'class': 'xui-dash-node-foot' }, [
						leftFoot,
						E('div', { 'class': 'xui-dash-tags' }, utils.notNull([
							delayChip,
							statusBadge,
							testBtn
						]))
					])
				]);
			});

			// Interactive Selector groups (exclude non-selector fallback GLOBAL to avoid noise)
			var selectorGroups = groups.filter(function(grp) {
				if (!grp || !Array.isArray(grp.all) || grp.all.length < 2) return false;
				var gType = String(grp.type || '').toLowerCase();
				if (gType !== 'selector') return false;
				if (String(grp.name || '').toLowerCase() === 'global' && grp.all.length <= 2) return false;
				return true;
			});

			var selectorSections = selectorGroups.map(function(grp) {
				var gName = grp.name || 'Proxy';
				var gMeta = resolveProxyNodeMeta(gName);
				var gNow = grp.now || '';
				var gNowMeta = resolveProxyNodeMeta(gNow);
				var allNodes = Array.isArray(grp.all) ? grp.all : [];
				var isExpanded = !!ctx.state.proxyGroupExpanded[gName];
				var isLarge = allNodes.length > 18;
				var visibleNodes = allNodes;
				if (isLarge && !isExpanded) {
					visibleNodes = allNodes.slice(0, 18);
					if (gNow && visibleNodes.indexOf(gNow) < 0 && allNodes.indexOf(gNow) >= 0) {
						visibleNodes[visibleNodes.length - 1] = gNow;
					}
				}
				var toggleBtn = isLarge ? E('button', {
					'type': 'button',
					'class': 'xui-btn sm ghost',
					'click': function() {
						ctx.state.proxyGroupExpanded[gName] = !isExpanded;
						updateProxyGroupsInPlace(ctx.contentEl, ctx.state.proxyData);
					}
				}, isExpanded ? 'Свернуть' : ('Показать все (' + allNodes.length + ')')) : null;

				var chips = visibleNodes.map(function(nodeTag) {
					var isCur = nodeTag === gNow;
					var nm = resolveProxyNodeMeta(nodeTag);
					var dm = getProxyDelayMeta(nodesDelay[nodeTag], !!ctx.state.proxyDelaysTesting[nodeTag]);
					return E('button', {
						'type': 'button',
						'class': 'xui-chip' + (isCur ? ' active' : ''),
						'aria-pressed': isCur ? 'true' : 'false',
						'title': isCur ? ('Выбран: ' + nm.name) : ('Переключить «' + gMeta.name + '» → «' + nm.name + '»'),
						'click': function() {
							if (isCur) return;
							api.callSelectProxyNode(gName, nodeTag).then(function(res) {
								if (!ctx.root.isConnected) return;
								if (res && res.status === 'error') {
									ui.addNotification(null, E('p', res.message || ('Не удалось выбрать ' + nm.name)), 'warning');
								} else {
									grp.now = nodeTag;
									ui.addNotification(null, E('p', gMeta.name + ' → ' + nm.name), 'info');
								}
								fetchProxyData(true);
							}).catch(function(err) {
								ui.addNotification(null, E('p', 'Ошибка выбора узла: ' + (err ? err.message : '')), 'danger');
							});
						}
					}, utils.notNull([
						isCur ? icons.svg('check', { size: 12, class: 'obs-inline-icon' }) : null,
						E('span', {}, utils.middleTruncate(nm.shortName, 26)),
						dm ? E('span', { 'class': 'xui-tag addr ' + (dm.tagCls || 'muted') }, dm.text) : null
					]));
				});

				return E('div', { 'class': 'xui-dash-group-section' }, [
					E('div', { 'class': 'xui-dash-group-bar' }, [
						E('div', { 'class': 'xui-dash-head-left' }, utils.notNull([
							E('strong', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, 'Переключатель: ' + gMeta.name),
							E('span', { 'class': 'xui-tag balancer' }, 'Selector'),
							gNow ? E('span', { 'class': 'xui-tag direct' }, 'Активен: ' + utils.middleTruncate(gNowMeta.shortName, 22)) : null
						])),
						toggleBtn
					]),
					E('div', {
						'data-proxy-group': gName,
						'data-proxy-scrollable': (isExpanded && isLarge) ? '1' : '0',
						'class': 'xui-dash-tags'
					}, chips)
				]);
			});

			var bodyChildren = [];
			if (nodeCards.length) {
				bodyChildren.push(E('div', { 'class': 'xui-dash-nodes-grid' }, nodeCards));
			} else {
				bodyChildren.push(E('div', { 'class': 'xui-dash-empty' }, 'Нет настроенных прокси-узлов. Добавьте сервер или подписку во вкладке «Outbounds».'));
			}
			selectorSections.forEach(function(sec) { bodyChildren.push(sec); });

			return E('div', { 'class': 'xui-card' }, [
				E('div', { 'class': 'xui-card-head' }, [
					E('div', { 'class': 'xui-dash-head-left' }, [
						E('span', {}, 'Узлы и статус работы'),
						E('span', { 'class': 'xui-tag ' + (workingCount > 0 ? 'direct' : 'muted') },
							'Активно: ' + workingCount + ' / ' + nodeEntries.length)
					]),
					E('div', { 'class': 'xui-dash-head-right' }, utils.notNull([testAllBtn]))
				]),
				E('div', { 'class': 'xui-card-body', 'style': 'display:flex;flex-direction:column;gap:12px;' }, bodyChildren)
			]);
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

			return E('div', { 'class': 'xui-dash-list' }, list.slice(0, 12).map(function(it) {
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

			var clientsListEl = byClient.length ? E('div', { 'class': 'xui-dash-list' }, byClient.slice(0, 12).map(function(cl) {
				var ip = cl.ip || '';
				var dispName = cl.name || clientNameByIp[ip] || ip || '—';
				var active = !!ip && ctx.state.proxyClientFilter === ip;
				var outMeta = cl.top_outbound ? resolveProxyNodeMeta(cl.top_outbound) : null;
				return E('div', {
					'class': 'xui-dash-row' + (active ? ' is-active' : ''),
					'title': 'Нажмите для фильтрации соединений клиента ' + dispName,
					'click': function() {
						if (!ip) return;
						ctx.state.proxyClientFilter = active ? '' : ip;
						refreshProxyConnsOnly();
					}
				}, [
					E('div', { 'class': 'xui-dash-row-line' }, [
						E('div', { 'class': 'xui-dash-row-left' }, utils.notNull([
							E('span', { 'class': 'xui-dash-row-title' }, utils.middleTruncate(dispName, 22)),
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

			var clientsCard = E('div', { 'class': 'xui-card' }, [
				E('div', { 'class': 'xui-card-head' }, [
					E('div', { 'class': 'xui-dash-head-left' }, [
						E('span', {}, 'Клиенты через Proxy'),
						E('span', { 'class': 'xui-tag count' }, String(byClient.length))
					])
				]),
				clientsListEl
			]);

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

			var breakdownCard = E('div', { 'class': 'xui-card' }, [
				E('div', { 'class': 'xui-card-head' }, [
					E('span', {}, 'Распределение трафика'),
					E('div', { 'class': 'xui-dash-head-right' }, [modeToggle])
				]),
				buildProxyShareBarList(mode === 'rule' ? byRule : byOutbound, mode)
			]);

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
					var cName = c.client_name || clientNameByIp[c.src_ip] || '';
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
					var an = a.client_name || clientNameByIp[a.src_ip] || a.src_ip || '';
					var bn = b.client_name || clientNameByIp[b.src_ip] || b.src_ip || '';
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

			var rows = [];
			if (list.length) {
				list.forEach(function(c) {
					var cName = c.client_name || clientNameByIp[c.src_ip] || '';
					var hostRaw = c.host || c.sniff_host || c.dst_ip || '';
					var hostMain = hostRaw || '—';
					var dstSub = (c.dst_ip || '—') + (c.dst_port != null && c.dst_port !== '' ? (':' + c.dst_port) : '');
					var netUpper = String(c.network || 'tcp').toUpperCase();
					var ruleStr = formatProxyConnRule(c);
					var ruleShort = formatProxyRuleShort(ruleStr);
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
						'class': 'xui-tag addr sm-clickable',
						'style': 'max-width:100%;overflow:hidden;text-overflow:ellipsis;',
						'title': ruleStr,
						'click': function(ev) {
							if (ev && ev.stopPropagation) ev.stopPropagation();
							ctx.state.proxyRuleFilter = (ctx.state.proxyRuleFilter === ruleStr) ? '' : ruleStr;
							refreshProxyConnsOnly();
						}
					}, utils.middleTruncate(ruleShort, 28)) : null;

					var nodeBadge = E('span', {
						'class': 'xui-tag ' + (finalMeta.isDirect ? 'direct' : (finalMeta.isBlock ? 'block' : 'net')) + ' sm-clickable',
						'style': 'max-width:100%;overflow:hidden;text-overflow:ellipsis;',
						'title': chainHuman + (chainHuman !== chainRaw ? (' (' + chainRaw + ')') : ''),
						'click': function(ev) {
							if (ev && ev.stopPropagation) ev.stopPropagation();
							if (!finalTag) return;
							ctx.state.proxyOutboundFilter = (ctx.state.proxyOutboundFilter === finalTag) ? '' : finalTag;
							refreshProxyConnsOnly();
							updateProxyGroupsInPlace(ctx.contentEl, ctx.state.proxyData);
						}
					}, utils.middleTruncate(chainHuman, 24));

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
							'style': 'width:26px;height:26px;min-width:26px;min-height:26px;',
							'title': 'Закрыть proxy-соединение',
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
												'class': 'xui-btn sm danger',
												'click': function(ev) {
													if (ev && ev.stopPropagation) ev.stopPropagation();
													ctx.prefillBlockDomain(hostMain, 'all');
												}
											}, 'Заблокировать') : null,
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

			var wrap = E('div', {
				'id': 'sm-proxy-conns-table-wrap',
				'class': 'xui-dash-conns-wrap'
			}, [
				E('table', { 'class': 'xui-table' }, [
					E('colgroup', {}, [
						E('col', { 'style': 'width:15%;' }),
						E('col', { 'style': 'width:26%;' }),
						E('col', { 'style': 'width:15%;' }),
						E('col', { 'style': 'width:15%;' }),
						E('col', { 'style': 'width:10%;' }),
						E('col', { 'style': 'width:9%;' }),
						E('col', { 'style': 'width:6%;' }),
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

			wrap.addEventListener('scroll', function() {
				ctx.state.proxyScrollTop = wrap.scrollTop;
				var wasScrollPaused = ctx.state.proxyScrollPaused;
				ctx.state.proxyScrollPaused = wrap.scrollTop > 0;
				syncProxyPauseBadge();
				if (wasScrollPaused && !ctx.state.proxyScrollPaused && !isProxyPaused() && ctx.state.proxyNeedsRefreshOnResume) {
					ctx.state.proxyNeedsRefreshOnResume = false;
					updateProxyInPlace(ctx.contentEl, ctx.state.proxyData);
				}
			});
			if (ctx.state.proxyScrollTop > 0) {
				setTimeout(function() {
					if (wrap.isConnected) wrap.scrollTop = ctx.state.proxyScrollTop;
				}, 0);
			}

			return { wrap: wrap, shown: list.length, total: res.total, list: list };
		}

		function updateProxyTopbarInPlace(containerEl, data) {
			var rootNode = (containerEl && containerEl.querySelector) ? containerEl : ctx.contentEl;
			var openMenuEl = (typeof document !== 'undefined') ? document.getElementById('sm-proxy-maint-menu') : null;
			if (_maintMenuOpen && openMenuEl && openMenuEl.isConnected && !openMenuEl.hidden)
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
			host.innerHTML = '';
			if (data || ctx.state.trubaAvailable) host.appendChild(buildProxyTopbarEl(data));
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
			if (elDl) elDl.textContent = '↓ ' + utils.fmtBitsSpeed(dlBps);
			var elUl = proxyRoot.querySelector('#sm-proxy-kpi-ul-bps');
			if (elUl) elUl.textContent = '↑ ' + utils.fmtBitsSpeed(ulBps);
			var elConns = proxyRoot.querySelector('#sm-proxy-kpi-conns');
			if (elConns) elConns.textContent = String(actConns);
			var elTotBadge = proxyRoot.querySelector('#sm-proxy-kpi-total-badge');
			if (elTotBadge) elTotBadge.textContent = utils.fmtBytes(totDl + totUl);
			var elTotDl = proxyRoot.querySelector('#sm-proxy-kpi-total-dl');
			if (elTotDl) elTotDl.textContent = '↓ ' + utils.fmtBytes(totDl);
			var elTotUl = proxyRoot.querySelector('#sm-proxy-kpi-total-ul');
			if (elTotUl) elTotUl.textContent = '↑ ' + utils.fmtBytes(totUl);

			var cDl = proxyRoot.querySelector('#sm-proxy-chart-dl-badge');
			if (cDl) cDl.textContent = '↓ ' + utils.fmtBitsSpeed(dlBps);
			var cUl = proxyRoot.querySelector('#sm-proxy-chart-ul-badge');
			if (cUl) cUl.textContent = '↑ ' + utils.fmtBitsSpeed(ulBps);
			var cConns = proxyRoot.querySelector('#sm-proxy-chart-conns-badge');
			if (cConns) cConns.textContent = String(actConns) + ' сес.';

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
			if (curSubTab === 'settings' && !ctx.state.proxyLogsPaused && !ctx.proxyLogsInFlight) {
				var nowMs = Date.now();
				if ((nowMs - _logsAutoRefreshAtMs) >= 4000) {
					_logsAutoRefreshAtMs = nowMs;
					fetchProxyLogs(true);
				}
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
						? ('Пауза (наведение/скролл)' + (ctx.state.proxyNeedsRefreshOnResume ? ' · есть обновления' : ''))
						: 'Live — автообновление активно (наведите или прокрутите таблицу для паузы)')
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

			var liveChartPanel = E('div', { 'id': 'sm-proxy-live-chart-panel', 'class': 'xui-card' }, [
				E('div', { 'class': 'xui-card-head' }, [
					E('div', { 'class': 'xui-dash-head-left' }, [
						E('span', {}, 'Трафик в реальном времени'),
						E('span', { 'id': 'sm-proxy-chart-dl-badge', 'class': 'xui-tag net addr' }, '↓ 0 bit/s'),
						E('span', { 'id': 'sm-proxy-chart-ul-badge', 'class': 'xui-tag direct addr' }, '↑ 0 bit/s'),
						E('span', { 'id': 'sm-proxy-chart-conns-badge', 'class': 'xui-tag count' }, '0 сес.')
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
						E('span', {}, 'Активные соединения'),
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

			rebuildSubTabsBar(proxyRoot, true);

			if (ctx._proxyOnResize && typeof window !== 'undefined' && window.removeEventListener) {
				window.removeEventListener('resize', ctx._proxyOnResize);
				ctx._proxyOnResize = null;
			}
			var onResize = function() {
				if (!proxyRoot.isConnected) {
					cleanupMaintMenu();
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
