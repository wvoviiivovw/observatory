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

		function getProxySubTab() {
			return ctx.state.proxySubTab || 'overview';
		}

		function isTrubaManagedMode() {
			var tStat = ctx.state.trubaStatus || truba_api.getLastStatus() || {};
			var tCfgG = (ctx.state.trubaConfig && ctx.state.trubaConfig.global) || {};
			return String(tCfgG.mode || tStat.mode || '') === 'managed';
		}

		function isTrubaExternalQuietMode() {
			var tStat = ctx.state.trubaStatus || truba_api.getLastStatus() || {};
			return !!ctx.state.trubaAvailable && !isTrubaManagedMode() && !tStat.running;
		}

		function isClashMonitoringEnabled(data) {
			var snapCfg = (ctx.state.snapshot && ctx.state.snapshot.config) || {};
			var stateCfg = ctx.state.config || {};
			var current = ctx.state.proxyData || {};
			var values = [
				data && data.monitoring_enabled,
				data && data.status && data.status.monitoring_enabled,
				data && data.config && data.config.monitoring_enabled,
				data && data.config && data.config.clash_monitor_enabled,
				snapCfg.monitoring_enabled,
				snapCfg.clash_monitor_enabled,
				stateCfg.monitoring_enabled,
				stateCfg.clash_monitor_enabled,
				current.monitoring_enabled,
				current.status && current.status.monitoring_enabled,
				current.config && current.config.monitoring_enabled,
				current.config && current.config.clash_monitor_enabled
			];
			for (var i = 0; i < values.length; i++) {
				var v = values[i];
				if (v === undefined || v === null || v === '') continue;
				return !(v === false || v === 0 || v === '0' || v === 'false' || v === 'off');
			}
			return true;
		}

		function isProxyApiReady(data) {
			var d = (data !== undefined) ? data : ctx.state.proxyData;
			if (!d) return false;
			var cs = d.status || {};
			return !!(isClashMonitoringEnabled(d) && cs.reachable && cs.auth_ok !== false);
		}

		function openProxyCore() {
			ctx.state.proxySubTab = 'core';
			if (ctx.state.activeTab === 'proxy')
				switchProxySubTab('core');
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
			if (hist.length > 60) hist.splice(0, hist.length - 60);
			if (!ctx.lastProxyLiveSampleMs) ctx.lastProxyLiveSampleMs = nowMs;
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
			if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'logs' && !ctx.state.proxyLogsData)
				renderSubTabPanel();
			api.callGetProxyLogs(lvl, 150).then(function(res) {
				ctx.proxyLogsInFlight = false;
				ctx.state.proxyLogsLoading = false;
				if (!ctx.root.isConnected) return;
				ctx.state.proxyLogsData = res || { ok: false, source: '', level: lvl, lines: [], error: 'Пустой ответ' };
				if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'logs')
					renderSubTabPanel();
			}).catch(function(err) {
				ctx.proxyLogsInFlight = false;
				ctx.state.proxyLogsLoading = false;
				if (!ctx.root.isConnected) return;
				ctx.state.proxyLogsData = { ok: false, source: '', level: lvl, lines: [], error: err ? err.message : 'Ошибка загрузки логов' };
				if (ctx.state.activeTab === 'proxy' && getProxySubTab() === 'logs')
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
			if (ctx.state.trubaAvailable) {
				if (isTrubaExternalQuietMode()) {
					return [
						{ id: 'overview', label: 'Обзор и сессии' },
						{ id: 'rules', label: 'Правила и тест' },
						{ id: 'providers', label: 'Провайдеры' },
						{ id: 'logs', label: 'Логи' },
						{ id: 'core', label: 'API, ядро и DNS' },
						{ sep: true, label: 'Managed' },
						{ id: 'sections', label: 'Секции и порты', managedOnly: true },
						{ id: 'nodes', label: 'Узлы и подписки', managedOnly: true },
						{ id: 'geo', label: 'Списки и Geo', managedOnly: true },
						{ id: 'devices', label: 'Устройства', managedOnly: true }
					];
				}
				return [
					{ id: 'overview', label: 'Обзор и сессии' },
					{ id: 'sections', label: 'Секции и порты' },
					{ id: 'nodes', label: 'Узлы и подписки' },
					{ id: 'geo', label: 'Списки и Geo' },
					{ id: 'devices', label: 'Устройства' },
					{ id: 'core', label: 'API, ядро и DNS' },
					{ id: 'rules', label: 'Правила и тест' },
					{ id: 'providers', label: 'Провайдеры' },
					{ id: 'logs', label: 'Логи' }
				];
			}
			return [
				{ id: 'overview', label: 'Обзор и сессии' },
				{ id: 'rules', label: 'Правила и тест' },
				{ id: 'providers', label: 'Провайдеры' },
				{ id: 'logs', label: 'Логи' },
				{ id: 'core', label: 'Clash API' }
			];
		}

		function getSubTabsSig() {
			return (ctx.state.trubaAvailable ? '1' : '0') + ':' + (isTrubaExternalQuietMode() ? 'ext' : 'mng');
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
					'class': 'obs-tab' + (active ? ' active' : '') + (st.managedOnly && !active ? ' sm-text-muted' : ''),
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
					if (getProxySubTab() === 'core')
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
				if (ctx.state.activeTab === 'proxy' && (getProxySubTab() === 'sections' || getProxySubTab() === 'geo'))
					renderSubTabPanel();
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
			if (subTab === 'sections' && ctx.state.trubaAvailable) {
				subHost.appendChild(proxy_sections_ui.buildProxySectionsPanel(ctx, panelHelpers));
			} else if (subTab === 'nodes' && ctx.state.trubaAvailable) {
				subHost.appendChild(proxy_nodes_ui.buildProxyNodesPanel(ctx, panelHelpers));
			} else if (subTab === 'geo' && ctx.state.trubaAvailable) {
				subHost.appendChild(proxy_geo_ui.buildProxyGeoPanel(ctx, panelHelpers));
			} else if (subTab === 'devices' && ctx.state.trubaAvailable) {
				subHost.appendChild(proxy_settings_ui.buildProxyDevicesPanel(ctx, panelHelpers));
			} else if (subTab === 'core') {
				subHost.appendChild(proxy_settings_ui.buildProxyCoreSettingsPanel(ctx, panelHelpers));
			} else if (subTab === 'rules') {
				var rPanel = proxy_panels.buildProxyRulesPanel(ctx, panelHelpers);
				injectTrubaTestActions(rPanel);
				subHost.appendChild(rPanel);
			} else if (subTab === 'providers') {
				subHost.appendChild(proxy_panels.buildProxyProvidersPanel(ctx, panelHelpers));
			} else if (subTab === 'logs') {
				subHost.appendChild(proxy_panels.buildProxyLogsPanel(ctx, panelHelpers));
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
				var isManagedOnly = btns[i].getAttribute('data-managed-only') === '1';
				btns[i].className = 'obs-tab' + (act ? ' active' : '') + (isManagedOnly && !act ? ' sm-text-muted' : '');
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
			ctx.state.proxySubTab = subTabId || 'overview';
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
			if (ctx.state.proxySubTab === 'rules' && !ctx.state.proxyRulesData && !ctx.state.proxyRulesLoading)
				fetchProxyRules(false);
			else if (ctx.state.proxySubTab === 'providers' && !ctx.state.proxyProvidersData && !ctx.state.proxyProvidersLoading)
				fetchProxyProviders(false);
			else if (ctx.state.proxySubTab === 'logs' && !ctx.state.proxyLogsData && !ctx.state.proxyLogsLoading)
				fetchProxyLogs(false);
			else if (ctx.state.trubaAvailable && (ctx.state.proxySubTab === 'sections' || ctx.state.proxySubTab === 'nodes' || ctx.state.proxySubTab === 'geo' || ctx.state.proxySubTab === 'devices' || ctx.state.proxySubTab === 'core') && !ctx.state.trubaConfig && !ctx.state.trubaConfigLoading)
				fetchTrubaConfig(false);
			renderSubTabPanel(rootNode);
		}

		function getProxyDelayMeta(delayMs, isTesting) {
			if (isTesting)
				return { text: '...', cls: 'info', pillCls: 'dim' };
			if (delayMs == null || delayMs === '')
				return null;
			var d = Number(delayMs);
			if (!isFinite(d) || d <= 0)
				return { text: 'timeout', cls: 'err', pillCls: 'crit' };
			if (d < 100)
				return { text: Math.round(d) + ' ms', cls: 'ok', pillCls: 'ok' };
			if (d <= 300)
				return { text: Math.round(d) + ' ms', cls: 'warn', pillCls: 'warn' };
			return { text: Math.round(d) + ' ms', cls: 'err', pillCls: 'crit' };
		}

		function formatProxyConnRule(c) {
			if (!c || !c.rule) return '';
			return c.rule_payload ? (c.rule + '(' + c.rule_payload + ')') : String(c.rule);
		}

		function formatProxyRuleShort(ruleStr) {
			var s = String(ruleStr || '').trim();
			if (!s) return '';
			var rsMatch = s.match(/rule_set=\[([^\]]*)\]/i);
			if (rsMatch) {
				var items = rsMatch[1].trim().split(/[\s,]+/).filter(Boolean);
				var routeMatch = s.match(/=>\s*route\(([^)]+)\)/i) || s.match(/=>\s*([^\s(]+(?:\([^)]*\))?)/i);
				var target = routeMatch ? String(routeMatch[1] || '').trim() : '';
				var label = items.length === 1
					? ('rule_set: ' + items[0])
					: ('rule_set (' + items.length + ')');
				return target ? (label + ' → ' + target) : label;
			}
			var parenRs = s.match(/^rule_set\(\[?([^\])]*)\]?\)$/i);
			if (parenRs) {
				var pItems = parenRs[1].trim().split(/[\s,]+/).filter(Boolean);
				if (pItems.length > 1) return 'rule_set (' + pItems.length + ')';
			}
			if (s.length > 48 && s.indexOf('=>') >= 0) {
				var parts = s.split('=>');
				var lhs = parts[0].trim();
				var rhs = parts.slice(1).join('=>').trim();
				var rM = rhs.match(/^route\(([^)]+)\)$/i);
				var tgt = rM ? rM[1].trim() : rhs;
				return utils.middleTruncate(lhs, 24) + ' → ' + tgt;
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
			badge.className = 'obs-pill obs-pause-pill ' + (paused ? 'warn' : 'ok');
			badge.title = reasonText;
			badge.setAttribute('aria-label', reasonText);
			var sig = (paused ? '1' : '0') + ':' + (hasQueued ? '1' : '0');
			if (badge._smPauseSig === sig) return;
			badge._smPauseSig = sig;
			if (paused) {
				var nodes = [icons.svg('pause', { size: 11, class: 'obs-inline-icon' })];
				if (hasQueued)
					nodes.push(icons.svg('refresh', { size: 10, class: 'obs-inline-icon' }));
				badge.replaceChildren.apply(badge, nodes);
			} else {
				badge.textContent = 'Live';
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
				btn.className = 'obs-chip';
				btn.setAttribute('aria-pressed', ctx.state.proxyConnsPaused ? 'true' : 'false');
			}
		}

		function refreshAfterDelayUpdate() {
			if (ctx.state.activeTab !== 'proxy') return;
			var st = getProxySubTab();
			if (st === 'overview')
				updateProxyGroupsInPlace(ctx.contentEl, ctx.state.proxyData);
			else if (st === 'nodes')
				renderSubTabPanel();
		}

		function runProxyDelayTest(targetName) {
			if (!isClashMonitoringEnabled()) {
				ui.addNotification(null, E('p', 'Мониторинг Clash API отключён'), 'info');
				return;
			}
			if (!targetName || ctx.state.proxyDelaysTesting[targetName]) return;
			ctx.state.proxyDelaysTesting[targetName] = true;
			refreshAfterDelayUpdate();
			api.callTestProxyDelay(targetName, 'https://www.gstatic.com/generate_204', 3000).then(function(res) {
				delete ctx.state.proxyDelaysTesting[targetName];
				if (!ctx.root.isConnected) return;
				if (!ctx.state.proxyData) ctx.state.proxyData = {};
				if (!ctx.state.proxyData.nodes_delay) ctx.state.proxyData.nodes_delay = {};
				if (res && res.status === 'ok' && res.delay != null && Number(res.delay) > 0) {
					ctx.state.proxyData.nodes_delay[targetName] = Number(res.delay);
					ui.addNotification(null, E('p', targetName + ': ' + Math.round(Number(res.delay)) + ' ms'), 'info');
					refreshAfterDelayUpdate();
					fetchProxyData(true);
				} else {
					ctx.state.proxyData.nodes_delay[targetName] = 0;
					ui.addNotification(null, E('p', (res && res.message) || ('Таймаут замера задержки для ' + targetName)), 'warning');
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
					host.appendChild(E('div', { 'class': 'obs-px-group-head' }, [
						E('span', { 'class': 'sm-confirm-prompt' }, opts.promptText || 'Подтвердить?'),
						E('div', { 'class': 'obs-px-filter-chips' }, [
							E('button', {
								'type': 'button',
								'class': 'obs-btn danger',
								'click': function(ev) {
									if (ev && ev.stopPropagation) ev.stopPropagation();
									clearKey();
									if (typeof closeMenuFn === 'function') closeMenuFn();
									if (typeof opts.onConfirm === 'function') opts.onConfirm();
								}
							}, 'Да'),
							E('button', {
								'type': 'button',
								'class': 'obs-btn ghost',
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
						'class': 'obs-px-menu-item' + (opts.danger ? ' danger' : ''),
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
			var isManaged = String(tCfgG.mode || tStat.mode || '') === 'managed';
			var managedEngine = (isManaged && tStat.engine && typeof tStat.engine === 'object') ? tStat.engine : null;
			var engineLbl = managedEngine
				? (managedEngine.engine_variant || managedEngine.path || 'Managed sing-box')
				: ([cs.engine, cs.pkg].filter(Boolean).join(' / ') || 'Proxy');
			var verStr = String((managedEngine && managedEngine.version) || cs.version || '').trim();
			if (verStr) engineLbl += ' ' + (/^v/i.test(verStr) ? verStr : (/^\d/.test(verStr) ? ('v' + verStr) : verStr));
			if (managedEngine && managedEngine.version_family) engineLbl += ' [' + managedEngine.version_family + ']';

			var monitoringEnabled = isClashMonitoringEnabled(data);
			var stBadge;
			if (!monitoringEnabled) {
				stBadge = E('span', { 'class': 'obs-pill dim' }, 'Мониторинг Clash API отключён');
			} else if (cs.reachable && cs.auth_ok !== false) {
				stBadge = E('span', { 'class': 'obs-pill ok' }, 'Подключено');
			} else if (cs.reachable && cs.auth_ok === false) {
				stBadge = E('span', { 'class': 'obs-pill warn' }, 'Требуется Secret (401)');
			} else if (isManaged) {
				stBadge = E('span', { 'class': 'obs-pill warn', 'title': 'Недоступна только телеметрия/Clash API; это не означает отказ Managed-ядра' }, 'Телеметрия API недоступна');
			} else if (!cs.detected && !cs.reachable) {
				stBadge = E('span', { 'class': 'obs-pill dim' }, 'Не обнаружен');
			} else {
				stBadge = E('span', { 'class': 'obs-pill warn', 'title': 'Clash API недоступен — атрибуция прокси-потоков на вкладках Дашборд/Соединения работает в режиме «оценка»' }, 'API недоступен (оценка)');
			}

			var curMode = String(cs.mode || '').toLowerCase();
			var apiReady = !!(monitoringEnabled && cs.reachable && cs.auth_ok !== false);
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
					'class': 'obs-chip',
					'aria-pressed': active ? 'true' : 'false',
					'disabled': (!apiReady || ctx.state.proxyModePending) ? 'disabled' : null,
					'title': 'Переключить режим маршрутизации Clash/Sing-box в ' + m.label,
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
			if (ctx.state.trubaAvailable) {
				var iModeTxt = String(tCfgG.intercept_mode || (tStat.low_ram_effective ? 'tproxy' : 'tun')).toUpperCase();
				var modePillText = isManaged
					? ('Managed ' + iModeTxt + (tStat.low_ram_effective ? ' · Low-RAM' : ''))
					: 'External';
				var modePillCls = isManaged ? (tStat.running ? 'ok' : 'warn') : 'info';
				var modePillTitle = isManaged
					? ('Оркестратор truba-proxy в режиме Managed (' + iModeTxt + ') — нажмите для настройки Ядра и DNS')
					: 'Оркестратор truba-proxy в режиме External — нажмите для перехода в Ядро и DNS';
				trubaModePill = E('span', {
					'role': 'button',
					'tabindex': '0',
					'class': 'obs-pill ' + modePillCls,
					'style': 'cursor:pointer;',
					'title': modePillTitle,
					'click': function() { switchProxySubTab('core'); },
					'keydown': function(ev) {
						if (ev.key === 'Enter' || ev.key === ' ') {
							ev.preventDefault();
							switchProxySubTab('core');
						}
					}
				}, modePillText);

				if (isManaged) {
					trubaApplyTopBtn = E('button', {
						'type': 'button',
						'class': 'obs-btn',
						'disabled': ctx.state.trubaApplying ? 'disabled' : null,
						'title': 'Скомпилировать, проверить и применить конфигурацию truba-proxy (с 15с авто-откатом)',
						'click': function() {
							ctx.state.trubaApplying = true;
							updateProxyTopbarInPlace(ctx.contentEl, ctx.state.proxyData);
							truba_api.applyConfig().then(function(res) {
								ctx.state.trubaApplying = false;
								if (!ctx.root.isConnected) return;
								if (!res || res.ok === false) {
									ui.addNotification(null, E('p', 'Ошибка применения truba-proxy: ' + ((res && (res.error || res.message)) || 'авто-откат')), 'danger');
								} else {
									ui.addNotification(null, E('p', 'Конфигурация truba-proxy успешно применена!'), 'info');
								}
								fetchTrubaStatus(true);
								fetchProxyData(true);
							}).catch(function(err) {
								ctx.state.trubaApplying = false;
								if (!ctx.root.isConnected) return;
								ui.addNotification(null, E('p', 'Ошибка applyConfig: ' + (err ? err.message : '')), 'danger');
								updateProxyTopbarInPlace(ctx.contentEl, ctx.state.proxyData);
							});
						}
					}, ctx.state.trubaApplying
						? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Применение...']
						: [icons.svg('play', { class: 'obs-inline-icon' }), 'Применить']);
				}
			}

			// Maintenance dropdown menu
			var menuWrap = E('div', { 'class': 'obs-px-menu-wrap' });
			var menuTrigger = E('button', {
				'id': 'sm-proxy-maint-trigger',
				'type': 'button',
				'class': 'obs-btn ghost',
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
				'class': 'obs-px-menu-pop',
				'role': 'menu',
				'hidden': 'hidden'
			});

			function closeMenu(returnFocus) {
				menuPop.hidden = true;
				menuTrigger.setAttribute('aria-expanded', 'false');
				cleanupMaintMenu();
				if (returnFocus && menuTrigger.isConnected && typeof menuTrigger.focus === 'function')
					menuTrigger.focus({ preventScroll: true });
			}

			function openMenu() {
				cleanupMaintMenu();
				menuPop.hidden = false;
				menuTrigger.setAttribute('aria-expanded', 'true');
				_maintMenuOpen = true;
				var onDocClick = function(ev) {
					if (!menuWrap.isConnected) {
						cleanupMaintMenu();
						return;
					}
					if (!menuWrap.contains(ev.target))
						closeMenu(false);
				};
				var onDocKey = function(ev) {
					if (!menuWrap.isConnected) {
						cleanupMaintMenu();
						return;
					}
					if (ev.key === 'Escape') {
						ev.preventDefault();
						closeMenu(true);
					}
				};
				document.addEventListener('click', onDocClick);
				document.addEventListener('keydown', onDocKey);
				_maintMenuCleanup = function() {
					document.removeEventListener('click', onDocClick);
					document.removeEventListener('keydown', onDocKey);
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
					'class': 'obs-px-menu-item',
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
				'class': 'obs-px-menu-item',
				'click': function() {
					closeMenu(false);
					openProxyCore();
				}
			}, [icons.svg('sliders', { class: 'obs-inline-icon' }), 'Настроить API']));

			if (apiReady) {
				menuPop.appendChild(E('div', { 'class': 'obs-set-nav-sep', 'role': 'separator' }));
				menuPop.appendChild(E('button', {
					'type': 'button',
					'role': 'menuitem',
					'class': 'obs-px-menu-item',
					'title': 'Очистить пул FakeIP в ядре прокси',
					'click': function(ev) {
						closeMenu(false);
						runMaintenanceAction('flush_fakeip', 'Сброс FakeIP', ev.currentTarget);
					}
				}, [icons.svg('refresh', { class: 'obs-inline-icon' }), 'Сбросить FakeIP']));

				menuPop.appendChild(E('button', {
					'type': 'button',
					'role': 'menuitem',
					'class': 'obs-px-menu-item',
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
				menuPop.appendChild(E('div', { 'class': 'obs-set-nav-sep', 'role': 'separator' }));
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
			menuWrap.appendChild(menuPop);

			return E('div', { 'class': 'obs-px-topbar' }, [
				E('div', { 'class': 'obs-px-topbar-main' }, [
					E('div', { 'class': 'obs-px-topbar-meta' }, utils.notNull([
						E('span', { 'class': 'obs-pill violet' }, engineLbl),
						trubaModePill,
						stBadge,
						cs.api_url ? E('span', { 'class': 'obs-pill dim obs-mono', 'title': 'Clash API URL' }, cs.api_url) : null,
						cs.error ? E('span', { 'class': 'obs-mono sm-text-muted' }, String(cs.error)) : null
					]))
				]),
				E('div', { 'class': 'obs-px-topbar-controls' }, utils.notNull([
					E('div', { 'class': 'obs-px-filter-chips', 'role': 'group', 'aria-label': 'Режим маршрутизации' }, modeBtns),
					trubaApplyTopBtn ? E('span', { 'class': 'obs-px-divider', 'aria-hidden': 'true' }) : null,
					trubaApplyTopBtn,
					E('span', { 'class': 'obs-px-divider', 'aria-hidden': 'true' }),
					menuWrap
				]))
			]);
		}

		function buildProxyDiagCardEl(data, errText) {
			var cs = (data && data.status) || {};
			var zUrl = utils.resolveZashboardUrl(cs);
			var isError = !!(errText && !data);
			var monitoringEnabled = isClashMonitoringEnabled(data);
			var isManaged = isTrubaManagedMode();
			var title;
			var desc;
			if (!monitoringEnabled) {
				title = 'Мониторинг Clash API отключён';
				desc = 'Live/proxy-опросы и API-действия приостановлены. Managed-ядро не останавливается; настройки доступны в разделе Clash API / API, ядро и DNS.';
			} else if (isError) {
				title = 'Ошибка получения телеметрии Proxy / Clash API';
				desc = String(errText);
			} else if (cs.reachable && cs.auth_ok === false) {
				title = 'Требуется авторизация Clash API (HTTP 401/403)';
				desc = 'Контроллер отвечает по адресу ' + (cs.api_url || '—') + ', но отклоняет запросы без верного Secret. Укажите Secret в настройках Proxy или откройте Zashboard.';
			} else if (isManaged) {
				title = 'Телеметрия / Clash API недоступны';
				desc = 'Это не означает отказ Managed-ядра. Проверьте external-controller и Secret; фактическое ядро, его путь и состояние показаны в разделе API, ядро и DNS.' + (cs.error ? (' Ошибка API: ' + cs.error) : '');
			} else if (!cs.detected) {
				title = 'Proxy-движок с Clash API не обнаружен';
				desc = 'Не найден запущенный sing-box / podkop / mihomo с включённым Clash API. Если контроллер работает на другом порту или IP, задайте URL в настройках Proxy.';
			} else {
				title = 'Телеметрия / Clash API временно недоступны';
				desc = 'Не удалось подключиться к ' + (cs.api_url || 'Clash API') + (cs.error ? (': ' + cs.error) : '. Проверьте конфигурацию external-controller и настройки API.');
			}

			var actions = utils.notNull([
				E('button', {
					'type': 'button',
					'class': 'obs-btn',
					'click': openProxyCore
				}, 'Настроить API в Proxy'),
				monitoringEnabled ? E('button', {
					'type': 'button',
					'class': 'obs-btn ghost',
					'click': function() { fetchProxyData(true); }
				}, 'Повторить проверку') : null,
				(monitoringEnabled && zUrl) ? E('button', {
					'type': 'button',
					'class': 'obs-btn ghost',
					'click': function() { window.open(zUrl, '_blank', 'noopener,noreferrer'); }
				}, [icons.svg('externalLink', { class: 'obs-inline-icon' }), 'Открыть Zashboard (/ui/)']) : null
			]);
			var severity = !monitoringEnabled ? 'info' : (isError ? 'crit' : 'warn');

			return E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:10px;overflow:hidden;' }, [
				E('div', { 'class': 'obs-alert ' + severity }, [
					E('span', { 'class': 'sev' }, !monitoringEnabled ? 'INFO' : (isError ? 'ERROR' : 'WARN')),
					E('div', { 'class': 'sm-callout-content' }, [
						E('div', { 'class': 'sm-callout-title' }, title),
						E('div', { 'class': 'sm-callout-body' }, desc),
						E('div', { 'class': 'sm-callout-actions' }, actions)
					])
				])
			]);
		}

		function buildProxyKpiEl(data) {
			var sum = (data && data.summary) || {};
			var cs = (data && data.status) || {};
			var conns = (data && Array.isArray(data.connections)) ? data.connections : [];
			var byOut = (data && Array.isArray(data.by_outbound)) ? data.by_outbound : [];
			var topOut = byOut.length ? byOut[0] : null;
			var actConns = sum.active_connections != null ? Number(sum.active_connections) : conns.length;
			var totDl = Number(sum.total_dl_bytes) || 0;
			var totUl = Number(sum.total_ul_bytes) || 0;
			var memInUse = Number(sum.memory_inuse) || 0;
			var modeTxt = cs.mode ? String(cs.mode).toUpperCase() : '—';

			return E('div', { 'class': 'obs-kpis' }, [
				E('div', { 'class': 'obs-kpi cyan' }, [
					E('div', { 'class': 'obs-label' }, 'Live Proxy Скорость'),
					E('div', { 'class': 'sm-kpi-main obs-mono' }, [
						E('span', { 'id': 'sm-proxy-kpi-dl-bps', 'class': 'sm-text-rx' }, '↓ ' + utils.fmtBitsSpeed(sum.dl_bps)),
						E('span', { 'id': 'sm-proxy-kpi-ul-bps', 'class': 'sm-text-tx' }, '↑ ' + utils.fmtBitsSpeed(sum.ul_bps))
					]),
					E('div', { 'class': 'd' }, 'Суммарная скорость через прокси')
				]),
				E('div', { 'class': 'obs-kpi' }, [
					E('div', { 'class': 'obs-label' }, 'Активные Proxy-сессии'),
					E('div', { 'id': 'sm-proxy-kpi-conns', 'class': 'v obs-mono' }, String(actConns)),
					E('div', { 'class': 'd obs-mono' }, topOut ? ('Лидер: ' + topOut.name + ' (' + (topOut.active_conns || 0) + ')') : 'Открытые соединения Clash API')
				]),
				E('div', { 'class': 'obs-kpi mint' }, [
					E('div', { 'class': 'obs-px-group-head' }, [
						E('span', { 'class': 'obs-label' }, 'Суммарный Proxy-трафик'),
						E('span', { 'id': 'sm-proxy-kpi-total-badge', 'class': 'obs-pill dim' }, utils.fmtBytes(totDl + totUl))
					]),
					E('div', { 'class': 'sm-kpi-main obs-mono' }, [
						E('span', { 'id': 'sm-proxy-kpi-total-dl', 'class': 'sm-text-rx' }, '↓ ' + utils.fmtBytes(totDl)),
						E('span', { 'id': 'sm-proxy-kpi-total-ul', 'class': 'sm-text-tx' }, '↑ ' + utils.fmtBytes(totUl))
					]),
					E('div', { 'class': 'd' }, 'Накоплено процессом с запуска')
				]),
				E('div', { 'class': 'obs-kpi amber' }, [
					E('div', { 'class': 'obs-px-group-head' }, [
						E('span', { 'class': 'obs-label' }, 'Память / Режим'),
						E('span', { 'class': 'obs-pill ok' }, modeTxt)
					]),
					E('div', { 'class': 'v obs-mono' }, memInUse > 0 ? utils.fmtBytes(memInUse) : modeTxt),
					E('div', { 'class': 'd obs-mono' }, 'Режим: ' + modeTxt + (cs.version ? (' · ' + (/^\d/.test(String(cs.version).trim()) ? ('v' + String(cs.version).trim()) : String(cs.version).trim())) : ''))
				])
			]);
		}

		function buildProxyGroupsEl(data) {
			var groups = (data && Array.isArray(data.groups)) ? data.groups : [];
			var nodesDelay = (data && data.nodes_delay) || {};
			if (!groups.length) {
				return E('div', { 'class': 'obs-panel' }, [
					E('div', { 'class': 'obs-panel-head' }, E('span', { 'class': 'obs-label' }, 'Outbound / Proxy группы')),
					E('div', { 'class': 'obs-px-empty' }, 'Нет активных групп прокси (Selector / URLTest / Fallback).')
				]);
			}

			var groupEls = groups.map(function(grp) {
				var gName = grp.name || 'Proxy';
				var gType = grp.type || 'Selector';
				var gNow = grp.now || '';
				var isSelector = String(gType).toLowerCase() === 'selector';
				var allNodes = Array.isArray(grp.all) ? grp.all : [];
				var isExpanded = !!ctx.state.proxyGroupExpanded[gName];
				var isLarge = allNodes.length > 24;
				var visibleNodes = allNodes;
				if (isLarge && !isExpanded) {
					visibleNodes = allNodes.slice(0, 24);
					if (gNow && visibleNodes.indexOf(gNow) < 0 && allNodes.indexOf(gNow) >= 0) {
						visibleNodes[visibleNodes.length - 1] = gNow;
					}
				}

				var activeTarget = gNow || gName;
				var activeTesting = !!ctx.state.proxyDelaysTesting[activeTarget];
				var activeDelayVal = (gNow && nodesDelay[gNow] !== undefined) ? nodesDelay[gNow] : grp.history_delay_ms;
				var activeDelayMeta = getProxyDelayMeta(activeDelayVal, activeTesting);

				var testGroupBtn = E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'disabled': activeTesting ? 'disabled' : null,
					'title': 'Проверить задержку активного узла (' + activeTarget + ')',
					'click': function() { runProxyDelayTest(activeTarget); }
				}, activeTesting ? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Тест...'] : [icons.svg('zap', { class: 'obs-inline-icon' }), 'Тест']);

				var toggleExpandBtn = isLarge ? E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'click': function() {
						ctx.state.proxyGroupExpanded[gName] = !isExpanded;
						updateProxyGroupsInPlace(ctx.contentEl, ctx.state.proxyData);
					}
				}, isExpanded ? 'Свернуть' : ('Показать все (' + allNodes.length + ')')) : null;

				var nodePills = visibleNodes.map(function(nodeName) {
					var isCur = nodeName === gNow;
					var nTesting = !!ctx.state.proxyDelaysTesting[nodeName];
					var nDelayMeta = getProxyDelayMeta(nodesDelay[nodeName], nTesting);

					var testNodeBtn = E('button', {
						'type': 'button',
						'class': 'sm-proxy-node-test',
						'title': 'Замерить задержку узла ' + nodeName,
						'disabled': nTesting ? 'disabled' : null,
						'click': function(ev) {
							if (ev && ev.stopPropagation) ev.stopPropagation();
							runProxyDelayTest(nodeName);
						}
					}, icons.svg(nTesting ? 'spinner' : 'zap', { size: 13, class: 'obs-inline-icon' + (nTesting ? ' obs-icon-spin' : '') }));

					function activateNode() {
						if (isSelector) {
							if (isCur) return;
							if (!isClashMonitoringEnabled()) {
								ui.addNotification(null, E('p', 'Мониторинг Clash API отключён'), 'info');
								return;
							}
							api.callSelectProxyNode(gName, nodeName).then(function(res) {
								if (!ctx.root.isConnected) return;
								if (res && res.status === 'error') {
									ui.addNotification(null, E('p', res.message || ('Не удалось выбрать ' + nodeName)), 'warning');
								} else {
									grp.now = nodeName;
									ui.addNotification(null, E('p', (res && res.message) || (gName + ' → ' + nodeName)), 'info');
								}
								fetchProxyData(true);
							}).catch(function(err) {
								ui.addNotification(null, E('p', 'Ошибка выбора узла: ' + (err ? err.message : '')), 'danger');
							});
						} else {
							runProxyDelayTest(nodeName);
						}
					}

					return E('div', {
						'role': isSelector ? 'button' : null,
						'tabindex': isSelector ? '0' : null,
						'aria-pressed': isSelector ? (isCur ? 'true' : 'false') : null,
						'class': 'obs-px-node-pill' + (isCur ? ' is-active' : '') + (isSelector ? '' : ' readonly'),
						'title': isSelector ? (isCur ? ('Текущий узел: ' + nodeName) : ('Переключить ' + gName + ' → ' + nodeName)) : (gType + ': ' + nodeName + ' (нажмите тест задержки для замера)'),
						'click': activateNode,
						'keydown': isSelector ? function(ev) {
							if ((ev.key === 'Enter' || ev.key === ' ') && ev.target === ev.currentTarget) {
								ev.preventDefault();
								activateNode();
							}
						} : null
					}, utils.notNull([
						isCur ? icons.svg('check', { size: 12, class: 'obs-inline-icon' }) : null,
						E('span', { 'class': 'obs-mono' }, utils.middleTruncate(nodeName, 28)),
						nDelayMeta ? E('span', { 'class': 'obs-pill ' + (nDelayMeta.pillCls || 'dim') }, nDelayMeta.text) : null,
						testNodeBtn
					]));
				});

				return E('div', { 'class': 'obs-px-group-box' }, [
					E('div', { 'class': 'obs-px-group-head' }, [
						E('div', { 'class': 'obs-px-filter-chips' }, utils.notNull([
							E('strong', { 'class': 'obs-set-title' }, gName),
							E('span', { 'class': 'obs-pill ' + (isSelector ? 'ok' : 'dim') }, gType),
							gNow ? E('span', { 'class': 'obs-pill violet' }, gNow) : null,
							activeDelayMeta ? E('span', { 'class': 'obs-pill ' + (activeDelayMeta.pillCls || 'dim') }, activeDelayMeta.text) : null
						])),
						E('div', { 'class': 'obs-px-filter-chips' }, utils.notNull([
							toggleExpandBtn,
							testGroupBtn
						]))
					]),
					E('div', {
						'data-proxy-group': gName,
						'data-proxy-scrollable': (isExpanded && isLarge) ? '1' : '0',
						'class': 'obs-px-nodes-wrap' + (isExpanded && isLarge ? ' scrollable' : '')
					}, nodePills)
				]);
			});

			return E('div', { 'class': 'obs-panel' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					E('span', { 'class': 'obs-label' }, 'Outbound / Proxy группы и тест задержки'),
					E('div', { 'class': 'right' }, [
						E('span', { 'class': 'obs-pill dim' }, groups.length + ' групп')
					])
				]),
				E('div', { 'class': 'obs-panel-body obs-col-stack' }, groupEls)
			]);
		}

		function buildProxyShareBarList(items, mode) {
			var list = Array.isArray(items) ? items : [];
			if (!list.length) {
				return E('div', { 'class': 'obs-px-empty' }, 'Нет активного proxy-трафика');
			}
			var totalSpeed = 0;
			var totalBytes = 0;
			list.forEach(function(it) {
				totalSpeed += (Number(it.dl_bps) || 0) + (Number(it.ul_bps) || 0);
				totalBytes += (Number(it.dl_bytes) || 0) + (Number(it.ul_bytes) || 0);
			});
			var useSpeed = totalSpeed > 0;
			var denom = Math.max(1, useSpeed ? totalSpeed : totalBytes);

			return E('div', { 'class': 'obs-panel-body obs-px-analytics-list' }, list.slice(0, 12).map(function(it) {
				var key = mode === 'rule' ? (it.rule || '—') : (it.name || '—');
				var dispKey = mode === 'rule' ? formatProxyRuleShort(key) : key;
				var isActive = mode === 'rule' ? (ctx.state.proxyRuleFilter === key) : (ctx.state.proxyOutboundFilter === key);
				var spd = (Number(it.dl_bps) || 0) + (Number(it.ul_bps) || 0);
				var byt = (Number(it.dl_bytes) || 0) + (Number(it.ul_bytes) || 0);
				var pct = Math.max(2, Math.round(((useSpeed ? spd : byt) / denom) * 100));
				return E('div', {
					'class': 'obs-px-analytics-item' + (isActive ? ' is-active' : ''),
					'title': 'Нажмите для фильтрации таблицы соединений по ' + key,
					'click': function() {
						if (mode === 'rule')
							ctx.state.proxyRuleFilter = isActive ? '' : key;
						else
							ctx.state.proxyOutboundFilter = isActive ? '' : key;
						refreshProxyConnsOnly();
					}
				}, [
					E('div', { 'class': 'obs-px-group-head' }, [
						E('strong', { 'class': 'obs-mono' }, utils.middleTruncate(dispKey, 36)),
						E('div', { 'class': 'obs-px-filter-chips' }, [
							E('span', { 'class': 'obs-pill dim' }, String(it.active_conns || 0) + ' пот.'),
							E('span', { 'class': 'obs-mono sm-text-rx' }, '↓' + utils.fmtBitsSpeed(it.dl_bps)),
							E('span', { 'class': 'obs-mono sm-text-tx' }, '↑' + utils.fmtBitsSpeed(it.ul_bps))
						])
					]),
					E('div', { 'class': 'obs-bar-row' }, [
						E('span', { 'class': 'bt' }, E('span', {
							'class': 'bf',
							'style': 'width:' + pct + '%;background:' + (mode === 'rule' ? 'var(--obs-cyan)' : 'var(--obs-mint)') + ';'
						})),
						E('span', { 'class': 'bv obs-mono' },
							'↓' + utils.fmtBytes(it.dl_bytes) + ' · ↑' + utils.fmtBytes(it.ul_bytes))
					])
				]);
			}));
		}

		function buildProxyAnalyticsEl(data) {
			var byClient = (data && Array.isArray(data.by_client)) ? data.by_client : [];
			var byOutbound = (data && Array.isArray(data.by_outbound)) ? data.by_outbound : [];
			var byRule = (data && Array.isArray(data.by_rule)) ? data.by_rule : [];
			var clientNameByIp = buildProxyClientMap(data);

			var clientsListEl = byClient.length ? E('div', { 'class': 'obs-panel-body obs-px-analytics-list' }, byClient.slice(0, 12).map(function(cl) {
				var ip = cl.ip || '';
				var dispName = cl.name || clientNameByIp[ip] || ip || '—';
				var active = !!ip && ctx.state.proxyClientFilter === ip;
				return E('div', {
					'class': 'obs-px-analytics-item' + (active ? ' is-active' : ''),
					'title': 'Нажмите для фильтрации соединений клиента ' + dispName,
					'click': function() {
						if (!ip) return;
						ctx.state.proxyClientFilter = active ? '' : ip;
						refreshProxyConnsOnly();
					}
				}, [
					E('div', { 'class': 'obs-px-group-head' }, [
						E('div', { 'class': 'obs-px-filter-chips' }, utils.notNull([
							E('strong', {}, utils.middleTruncate(dispName, 22)),
							(ip && dispName !== ip) ? E('span', { 'class': 'obs-mono sm-text-muted' }, ip) : null
						])),
						E('div', { 'class': 'obs-px-filter-chips' }, utils.notNull([
							cl.top_outbound ? E('span', { 'class': 'obs-pill violet' }, utils.middleTruncate(cl.top_outbound, 16)) : null,
							E('span', { 'class': 'obs-pill info' }, String(cl.active_conns || 0))
						]))
					]),
					E('div', { 'class': 'obs-px-group-head obs-mono' }, [
						E('span', {}, [
							E('span', { 'class': 'sm-text-rx' }, '↓ ' + utils.fmtBitsSpeed(cl.dl_bps)),
							' · ',
							E('span', { 'class': 'sm-text-tx' }, '↑ ' + utils.fmtBitsSpeed(cl.ul_bps))
						]),
						E('span', { 'class': 'sm-text-muted' }, '↓ ' + utils.fmtBytes(cl.dl_bytes) + ' · ↑ ' + utils.fmtBytes(cl.ul_bytes))
					])
				]);
			})) : E('div', { 'class': 'obs-px-empty' }, 'Нет клиентов через Proxy');

			var clientsCard = E('div', { 'class': 'obs-panel' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					E('span', { 'class': 'obs-label' }, 'Клиенты через Proxy (Live)'),
					E('div', { 'class': 'right' }, [
						E('span', { 'class': 'obs-pill dim' }, String(byClient.length))
					])
				]),
				clientsListEl
			]);

			var mode = ctx.state.proxyBreakdownMode === 'rule' ? 'rule' : 'outbound';
			var modeToggle = E('div', { 'class': 'obs-px-filter-chips' }, [
				E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'aria-pressed': mode === 'outbound' ? 'true' : 'false',
					'click': function() {
						ctx.state.proxyBreakdownMode = 'outbound';
						updateProxyAnalyticsInPlace(ctx.contentEl, ctx.state.proxyData);
					}
				}, 'Outbound / Узлы'),
				E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'aria-pressed': mode === 'rule' ? 'true' : 'false',
					'click': function() {
						ctx.state.proxyBreakdownMode = 'rule';
						updateProxyAnalyticsInPlace(ctx.contentEl, ctx.state.proxyData);
					}
				}, 'Правила')
			]);

			var breakdownCard = E('div', { 'class': 'obs-panel' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					E('span', { 'class': 'obs-label' }, 'Распределение по Outbound / Правилам'),
					E('div', { 'class': 'right' }, [modeToggle])
				]),
				buildProxyShareBarList(mode === 'rule' ? byRule : byOutbound, mode)
			]);

			return E('div', { 'class': 'obs-px-grid-2' }, [clientsCard, breakdownCard]);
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
					var hay = [
						cName, c.src_ip, c.src_port, c.host, c.sniff_host, c.dst_ip, c.dst_port,
						c.network, c.type, c.rule, c.rule_payload,
						Array.isArray(c.chains) ? c.chains.join(' ') : '',
						c.outbound, c.final_node, c.process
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
					return dir * formatProxyConnRule(a).localeCompare(formatProxyConnRule(b));
				}
				if (col === 'chain') {
					var ac = (Array.isArray(a.chains) && a.chains.length) ? a.chains.join(' → ') : (a.final_node || a.outbound || '');
					var bc = (Array.isArray(b.chains) && b.chains.length) ? b.chains.join(' → ') : (b.final_node || b.outbound || '');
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
				label: 'Сбросить показанные (' + list.length + ')',
				promptText: 'Закрыть ' + ids.length + '?',
				btnClass: 'obs-chip danger',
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
					'class': 'obs-chip',
					'aria-pressed': 'true',
					'click': function() { ctx.state.proxyClientFilter = ''; refreshProxyConnsOnly(); }
				}, ['Клиент: ' + cLbl, icons.svg('close', { size: 13, class: 'obs-inline-icon' })]));
			}
			if (ctx.state.proxyOutboundFilter) {
				chips.push(E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'aria-pressed': 'true',
					'click': function() { ctx.state.proxyOutboundFilter = ''; refreshProxyConnsOnly(); }
				}, ['Узел: ' + ctx.state.proxyOutboundFilter, icons.svg('close', { size: 13, class: 'obs-inline-icon' })]));
			}
			if (ctx.state.proxyRuleFilter) {
				chips.push(E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'aria-pressed': 'true',
					'title': ctx.state.proxyRuleFilter,
					'click': function() { ctx.state.proxyRuleFilter = ''; refreshProxyConnsOnly(); }
				}, ['Правило: ' + utils.middleTruncate(formatProxyRuleShort(ctx.state.proxyRuleFilter), 32), icons.svg('close', { size: 13, class: 'obs-inline-icon' })]));
			}
			if (ctx.state.proxyClientFilter || ctx.state.proxyOutboundFilter || ctx.state.proxyRuleFilter || (ctx.state.proxySearch && ctx.state.proxySearch.trim() !== '')) {
				chips.push(E('button', {
					'type': 'button',
					'class': 'obs-chip danger',
					'click': function() {
						ctx.state.proxyClientFilter = '';
						ctx.state.proxyOutboundFilter = '';
						ctx.state.proxyRuleFilter = '';
						ctx.state.proxySearch = '';
						var sIn = document.getElementById('sm-proxy-search');
						if (sIn) sIn.value = '';
						refreshProxyConnsOnly();
					}
				}, 'Сбросить фильтры'));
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
					var chainStr = (Array.isArray(c.chains) && c.chains.length) ? c.chains.join(' → ') : (c.final_node || c.outbound || '—');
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
						'class': 'sm-badge-rule sm-clickable',
						'title': ruleStr,
						'click': function(ev) {
							if (ev && ev.stopPropagation) ev.stopPropagation();
							ctx.state.proxyRuleFilter = (ctx.state.proxyRuleFilter === ruleStr) ? '' : ruleStr;
							refreshProxyConnsOnly();
						}
					}, ruleShort) : null;

					rows.push(E('tr', {
						'tabindex': connId ? '0' : null,
						'role': connId ? 'button' : null,
						'aria-expanded': connId ? (isExp ? 'true' : 'false') : null,
						'data-proxy-conn-id': connId,
						'class': 'sm-proxy-row' + (isExp ? ' expanded' : ''),
						'title': 'Нажмите, чтобы раскрыть детали соединения и действия',
						'click': function() { toggleProxyRow(false); },
						'keydown': function(ev) {
							if ((ev.key === 'Enter' || ev.key === ' ') && ev.target === ev.currentTarget) {
								ev.preventDefault();
								toggleProxyRow(true);
							}
						}
					}, [
						E('td', { 'class': 'h', 'data-label': 'Клиент' }, [
							E('div', { 'class': 'obs-px-filter-chips' }, [
								icons.svg(isExp ? 'chevronUp' : 'chevronDown', { size: 13, class: 'obs-inline-icon sm-text-muted' }),
								E('span', {
									'class': 'sm-clickable',
									'title': 'Фильтровать по клиенту ' + (cName || c.src_ip || ''),
									'click': function(ev) {
										if (ev && ev.stopPropagation) ev.stopPropagation();
										if (!c.src_ip) return;
										ctx.state.proxyClientFilter = (ctx.state.proxyClientFilter === c.src_ip) ? '' : c.src_ip;
										refreshProxyConnsOnly();
									}
								}, cName || c.src_ip || '—')
							]),
							E('div', { 'class': 'obs-mono sm-text-muted' },
								(c.src_ip || '—') + (c.src_port != null && c.src_port !== '' ? (':' + c.src_port) : ''))
						]),
						E('td', { 'data-label': 'Хост / SNI' }, [
							E('div', { 'class': 'obs-mono h', 'title': hostMain }, hostMain),
							E('div', { 'class': 'obs-px-filter-chips' }, utils.notNull([
								E('span', { 'class': 'obs-mono sm-text-muted', 'title': dstSub }, dstSub),
								E('span', { 'class': 'obs-pill ' + (netUpper === 'UDP' ? 'violet' : 'info') }, netUpper),
								c.type ? E('span', { 'class': 'obs-pill dim' }, String(c.type)) : null,
								(c.sniff_host && c.host && c.sniff_host !== c.host) ? E('span', { 'class': 'obs-pill dim', 'title': 'SNI: ' + c.sniff_host }, 'SNI') : null,
								c.process ? E('span', { 'class': 'obs-pill dim' }, utils.middleTruncate(c.process, 16)) : null
							]))
						]),
						E('td', { 'data-label': 'Правило' }, ruleBadge || E('span', { 'class': 'sm-text-muted' }, '—')),
						E('td', { 'class': 'obs-mono', 'data-label': 'Цепочка / Узел', 'title': chainStr }, chainStr),
						E('td', { 'class': 'num obs-mono', 'data-label': 'Скорость (↓ / ↑)' }, [
							E('div', { 'class': 'sm-text-rx' }, '↓ ' + utils.fmtBitsSpeed(c.dl_bps)),
							E('div', { 'class': 'sm-text-tx' }, '↑ ' + utils.fmtBitsSpeed(c.ul_bps))
						]),
						E('td', { 'class': 'num obs-mono', 'data-label': 'Трафик (↓ / ↑)' }, [
							E('div', {}, '↓ ' + utils.fmtBytes(c.dl_bytes)),
							E('div', { 'class': 'sm-text-muted' }, '↑ ' + utils.fmtBytes(c.ul_bytes))
						]),
						E('td', { 'class': 'num obs-mono', 'data-label': 'Время' }, utils.fmtIsoDuration(c.start)),
						E('td', {
							'data-label': 'Действие',
							'click': function(ev) { if (ev && ev.stopPropagation) ev.stopPropagation(); }
						}, E('button', {
							'type': 'button',
							'class': 'obs-chip danger',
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
						}, icons.svg('close', { size: 13, class: 'obs-inline-icon' })))
					]));

					if (isExp) {
						var srcTuple = (c.src_ip || '—') + ':' + (c.src_port != null && c.src_port !== '' ? c.src_port : '—');
						var dstTuple = (c.dst_ip || '—') + ':' + (c.dst_port != null && c.dst_port !== '' ? c.dst_port : '—');
						var hasHostTarget = !!hostRaw;
						rows.push(E('tr', { 'class': 'sm-proxy-detail-row' }, [
							E('td', { 'colspan': '8' }, [
								E('div', { 'class': 'obs-px-detail-grid' }, [
									E('div', { 'class': 'obs-px-detail-cell' }, [
										E('div', { 'class': 'obs-label' }, 'Кортежи и маршрут (Clash / Sing-box)'),
										E('div', { 'class': 'obs-mono' }, 'Источник: ' + srcTuple + ' → Назначение: ' + dstTuple),
										E('div', { 'class': 'obs-mono' }, 'Сеть / Тип: ' + netUpper + (c.type ? (' · ' + c.type) : '') + (c.process ? (' · Процесс: ' + c.process) : '')),
										E('div', { 'class': 'obs-mono' }, 'Цепочка: ' + chainStr),
										E('div', { 'class': 'obs-mono sm-text-muted', 'style': 'word-break:break-word;' }, 'Правило: ' + (ruleStr || '—'))
									]),
									E('div', { 'class': 'obs-px-detail-cell' }, [
										E('div', { 'class': 'obs-label' }, 'SNI / Host & Трафик'),
										E('div', { 'class': 'obs-mono' }, 'Host: ' + (c.host || '—') + ' · SNI: ' + (c.sniff_host || '—')),
										E('div', { 'class': 'obs-mono' },
											'Upload: ↑ ' + utils.fmtBytes(c.ul_bytes) + ' (' + utils.fmtBitsSpeed(c.ul_bps) + ') · Download: ↓ ' + utils.fmtBytes(c.dl_bytes) + ' (' + utils.fmtBitsSpeed(c.dl_bps) + ')'),
										E('div', { 'class': 'obs-px-filter-chips' }, utils.notNull([
											c.src_ip ? E('button', {
												'type': 'button',
												'class': 'obs-chip',
												'click': function(ev) {
													if (ev && ev.stopPropagation) ev.stopPropagation();
													ctx.openEntityDrawer('client', c.src_ip, cName || c.src_ip, { ip: c.src_ip, hostname: cName });
												}
											}, 'Клиент (Drawer)') : null,
											hasHostTarget ? E('button', {
												'type': 'button',
												'class': 'obs-chip',
												'click': function(ev) {
													if (ev && ev.stopPropagation) ev.stopPropagation();
													ctx.openEntityDrawer('domain', hostMain, hostMain, { domain: hostMain });
												}
											}, 'Домен (Drawer)') : null,
											hasHostTarget ? E('button', {
												'type': 'button',
												'class': 'obs-chip danger',
												'click': function(ev) {
													if (ev && ev.stopPropagation) ev.stopPropagation();
													ctx.prefillBlockDomain(hostMain, 'all');
												}
											}, 'Заблокировать домен') : null,
											hasHostTarget ? E('button', {
												'type': 'button',
												'class': 'obs-chip',
												'click': function(ev) {
													if (ev && ev.stopPropagation) ev.stopPropagation();
													ctx.state.filterDomain = hostMain;
													ctx.switchTab('dns');
												}
											}, 'В DNS') : null,
											hasHostTarget ? E('button', {
												'type': 'button',
												'class': 'obs-chip',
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
				rows.push(E('tr', {}, E('td', { 'colspan': '8', 'class': 'obs-px-empty' },
					res.total === 0 ? 'Нет активных proxy-соединений' : 'Нет соединений по текущему фильтру')));
			}

			var wrap = E('div', {
				'id': 'sm-proxy-conns-table-wrap',
				'class': 'obs-px-table-wrap'
			}, [
				E('table', { 'class': 'obs-tbl sm-table obs-tbl-fixed sm-table-responsive-cards' }, [
					E('colgroup', {}, [
						E('col', { 'style': 'width:14%;' }),
						E('col', { 'style': 'width:25%;' }),
						E('col', { 'style': 'width:14%;' }),
						E('col', { 'style': 'width:17%;' }),
						E('col', { 'style': 'width:10%;' }),
						E('col', { 'style': 'width:9%;' }),
						E('col', { 'style': 'width:6%;' }),
						E('col', { 'style': 'width:5%;' })
					]),
					E('thead', {}, E('tr', {}, [
						sortTh('client', 'Клиент'),
						sortTh('host', 'Хост / SNI & Порт'),
						sortTh('rule', 'Правило'),
						sortTh('chain', 'Цепочка / Узел'),
						sortTh('rate', 'Скорость (↓ / ↑)', 'num'),
						sortTh('bytes', 'Трафик (↓ / ↑)', 'num'),
						sortTh('duration', 'Время', 'num'),
						E('th', {}, 'Действие')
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
			var openMenuEl = rootNode ? rootNode.querySelector('#sm-proxy-maint-menu') : null;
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
			if (curSubTab === 'logs' && !ctx.state.proxyLogsPaused && !ctx.proxyLogsInFlight) {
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
				'class': 'obs-inp obs-ctx-search',
				'placeholder': 'Поиск по proxy-соединениям: хост, SNI, IP, клиент, правило, узел...',
				'value': ctx.state.proxySearch || ''
			});
			searchIn.addEventListener('input', function() {
				ctx.state.proxySearch = searchIn.value;
				refreshProxyConnsOnly();
			});

			var pauseBadge = E('span', {
				'id': 'sm-proxy-pause-badge',
				'class': 'obs-pill obs-pause-pill ok'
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
				'class': 'obs-chip',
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

			var liveChartPanel = E('div', { 'id': 'sm-proxy-live-chart-panel', 'class': 'obs-panel' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					E('div', { 'class': 'obs-px-filter-chips' }, [
						E('span', { 'class': 'obs-label' }, 'Live Proxy Трафик'),
						E('span', { 'id': 'sm-proxy-chart-dl-badge', 'class': 'obs-pill cyan' }, '↓ 0 bit/s'),
						E('span', { 'id': 'sm-proxy-chart-ul-badge', 'class': 'obs-pill ok' }, '↑ 0 bit/s'),
						E('span', { 'id': 'sm-proxy-chart-conns-badge', 'class': 'obs-pill dim' }, '0 сес.')
					]),
					E('div', { 'class': 'right' }, [
						E('span', { 'class': 'obs-pill dim' }, '1 Гц · /traffic')
					])
				]),
				E('div', { 'class': 'obs-px-chart-box' }, [
					liveChartCanvas,
					liveChartTip
				])
			]);

			var subTabsBar = E('div', {
				'id': 'sm-proxy-subtabs',
				'class': 'obs-px-subtabs',
				'role': 'tablist',
				'aria-label': 'Разделы Proxy'
			});

			var connsPanel = E('div', { 'id': 'sm-proxy-conns-panel', 'class': 'obs-panel' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					E('div', { 'class': 'obs-px-filter-chips' }, [
						E('span', { 'class': 'obs-label' }, 'Активные Proxy-соединения (Clash API)'),
						E('span', { 'id': 'sm-proxy-conns-count', 'class': 'obs-pill dim' }, '0'),
						pauseBadge
					]),
					E('div', { 'class': 'right' }, [
						E('span', { 'id': 'sm-proxy-batch-close-host' }),
						pauseBtn
					])
				]),
				E('div', { 'class': 'obs-px-toolbar' }, [
					searchIn,
					E('div', { 'id': 'sm-proxy-filter-chips', 'class': 'obs-px-filter-chips' })
				]),
				connsBodyWrap
			]);

			var loadingBox = E('div', { 'id': 'sm-proxy-loading', 'class': 'obs-panel', 'style': 'margin-bottom:10px;overflow:hidden;' }, [
				E('div', { 'class': 'obs-alert info' }, [
					E('span', { 'class': 'sev' }, 'INFO'),
					E('div', { 'class': 'sm-callout-content' }, [
						E('div', { 'class': 'sm-callout-title' }, 'Загрузка данных Proxy / Clash API'),
						E('div', { 'class': 'sm-callout-body' }, 'Запрос активных групп, задержек и сессий...')
					])
				])
			]);

			var proxyRoot = E('div', { 'id': 'sm-proxy-root' }, [
				loadingBox,
				E('div', { 'id': 'sm-proxy-topbar' }),
				E('div', { 'id': 'sm-proxy-diag' }),
				E('div', { 'id': 'sm-proxy-active-wrap' }, [
					subTabsBar,
					E('div', { 'id': 'sm-proxy-overview-wrap', 'class': 'obs-col-stack' }, [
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
