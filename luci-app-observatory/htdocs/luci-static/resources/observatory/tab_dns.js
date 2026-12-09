'use strict';
'require baseclass';
'require ui';
'require observatory.api as api';
'require observatory.utils as utils';
'require observatory.icons as icons';
'require observatory.truba_api as truba_api';

return baseclass.extend({
	create: function(ctx) {
		function ensureDnsStreamStyles() {
			if (document.getElementById('obs-dns-stream-grid-style')) return;
			var css = [
				'.sm-wrap { --obs-dns-stream-columns: 68px 86px 52px minmax(180px, 1fr) minmax(130px, 190px) 152px minmax(110px, 160px) 58px; --obs-dns-stream-min: 920px; }',
				'.sm-wrap .obs-dns-live-panel.show-upstream { --obs-dns-stream-columns: 68px 86px 52px minmax(165px, 1fr) minmax(120px, 170px) minmax(115px, 165px) 148px minmax(100px, 145px) 58px; --obs-dns-stream-min: 1040px; }',
				'.sm-wrap .obs-dns-cell-upstream { display:flex;align-items:center;gap:4px;overflow:hidden;font-family:var(--obs-mono);font-size:var(--obs-text-xs); }',
				'.sm-wrap .obs-dns-cell-upstream .obs-pill { max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }',
				'.sm-wrap .obs-dns-upstream-strip { padding:10px 14px;border-bottom:1px solid var(--obs-line);background:var(--obs-bg2);display:flex;flex-direction:column;gap:8px; }',
				'.sm-wrap .obs-dns-upstream-row { display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:var(--obs-text-xs); }',
				'.sm-wrap .obs-dns-upstream-lbl { font-weight:700;color:var(--obs-text2);white-space:nowrap; }',
				'.sm-wrap .obs-dns-rflows { display:flex;flex-wrap:wrap;gap:6px; }',
				'.sm-wrap .obs-dns-rflow-card { display:inline-flex;align-items:center;gap:6px;padding:3px 8px;border:1px solid var(--obs-line2);border-radius:var(--obs-r-sm);background:var(--obs-bg1);font-family:var(--obs-mono);font-size:var(--obs-text-2xs); }',
				'.sm-wrap .obs-dns-summary-grid { display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--obs-gap);align-items:stretch;margin-bottom:14px; }',
				'.sm-wrap .obs-dns-summary-grid > .obs-panel { display:flex;flex-direction:column;min-width:0;overflow:hidden; }',
				'.sm-wrap .obs-dns-summary-grid .obs-panel-body { min-height:0;max-height:292px;overflow-y:auto; }',
				'.sm-wrap .obs-dns-stream-scroll { display:flex;flex-direction:column;flex:1 1 auto;min-height:0;max-width:100%;overflow-x:auto; }',
				'.sm-wrap .obs-dns-stream-grid, .sm-wrap .obs-stream .obs-dns-row.obs-dns-stream-grid { display:grid;grid-template-columns:var(--obs-dns-stream-columns);column-gap:8px;align-items:center;width:100%;min-width:var(--obs-dns-stream-min); }',
				'.sm-wrap .obs-dns-stream-head { position:sticky;top:0;z-index:4;flex:0 0 auto;padding:7px 12px;border-bottom:1px solid var(--obs-line2);background:var(--obs-bg2);color:var(--obs-text3);font-family:var(--obs-sans);font-size:var(--obs-text-2xs);font-weight:700;letter-spacing:.03em;white-space:nowrap; }',
				'.sm-wrap .obs-dns-stream-scroll .obs-dns-list { width:100%;min-width:var(--obs-dns-stream-min);overflow-x:hidden; }',
				'.sm-wrap .obs-stream .obs-dns-row.obs-dns-stream-grid { min-height:32px; }',
				'.sm-wrap .obs-dns-cell { min-width:0; }',
				'.sm-wrap .obs-dns-cell-time, .sm-wrap .obs-dns-cell-type, .sm-wrap .obs-dns-cell-latency { font-family:var(--obs-mono);font-variant-numeric:tabular-nums;white-space:nowrap; }',
				'.sm-wrap .obs-dns-cell-time { overflow:hidden;text-overflow:ellipsis; }',
				'.sm-wrap .obs-dns-cell-status .obs-rcode { width:100%;min-width:0;overflow:hidden;justify-content:center; }',
				'.sm-wrap .obs-dns-cell-type { text-align:center; }',
				'.sm-wrap .obs-dns-cell-domain { display:flex;align-items:center;gap:4px;overflow:hidden; }',
				'.sm-wrap .obs-stream .obs-dns-row .obs-dns-cell-domain .dom { flex:1 1 auto;min-width:0; }',
				'.sm-wrap .obs-dns-domain-meta { display:flex;align-items:center;gap:3px;flex:0 0 auto;max-width:55%;overflow:hidden; }',
				'.sm-wrap .obs-dns-domain-meta .obs-pill { max-width:96px;overflow:hidden;text-overflow:ellipsis; }',
				'.sm-wrap .obs-dns-cell-answer { display:flex;align-items:center;overflow:hidden; }',
				'.sm-wrap .obs-dns-cell-answer .obs-pill { display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis; }',
				'.sm-wrap .obs-dns-cell-actions { display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px; }',
				'.sm-wrap .obs-dns-action-slot { display:flex;min-width:0; }',
				'.sm-wrap .obs-dns-action-slot .obs-chip { width:100%;justify-content:center;padding:1px 4px;font-size:var(--obs-text-2xs); }',
				'.sm-wrap .obs-dns-cell-client, .sm-wrap .obs-dns-cell-client .src { display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }',
				'.sm-wrap .obs-dns-cell-latency { text-align:right; }',
				'.sm-wrap .obs-dns-head-center { text-align:center; }',
				'.sm-wrap .obs-dns-head-right { text-align:right; }',
				'.obs-dns-proxy-popover { position:fixed;z-index:10000;box-sizing:border-box;padding:10px;background:var(--obs-bg1);color:var(--obs-text);border:1px solid var(--obs-line2);border-radius:var(--obs-r);box-shadow:var(--obs-shadow-lg);font-family:var(--obs-sans);font-size:var(--obs-text-sm);max-height:min(440px,calc(100vh - 16px));overflow-y:auto; }',
				'.obs-dns-proxy-popover * { box-sizing:border-box; }',
				'.obs-dns-proxy-head { padding:2px 4px 9px;margin-bottom:6px;border-bottom:1px solid var(--obs-line); }',
				'.obs-dns-proxy-title { font-weight:700;color:var(--obs-text); }',
				'.obs-dns-proxy-domain { margin-top:3px;color:var(--obs-cyan);font-family:var(--obs-mono);font-size:var(--obs-text-xs);overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }',
				'.obs-dns-proxy-list { display:flex;flex-direction:column;gap:4px; }',
				'.obs-dns-proxy-choice { appearance:none;display:block;width:100%;padding:8px 9px;text-align:left;background:var(--obs-bg2);color:var(--obs-text);border:1px solid var(--obs-line);border-radius:var(--obs-r-sm);font-family:var(--obs-sans);cursor:pointer; }',
				'.obs-dns-proxy-choice:hover, .obs-dns-proxy-choice:focus-visible { background:var(--obs-row-hover);border-color:var(--obs-cyan);outline:none; }',
				'.obs-dns-proxy-choice-top { display:flex;align-items:center;justify-content:space-between;gap:8px; }',
				'.obs-dns-proxy-choice-name { min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600; }',
				'.obs-dns-proxy-choice-count { flex:none;color:var(--obs-text3);font-size:var(--obs-text-xs);font-variant-numeric:tabular-nums; }',
				'.obs-dns-proxy-badge { display:inline-flex;margin-top:5px;padding:1px 7px;border-radius:999px;background:var(--sm-info-bg);color:var(--obs-cyan);font-size:var(--obs-text-2xs);font-weight:700; }',
				'.obs-dns-proxy-badge.ok { background:var(--sm-success-bg);color:var(--obs-mint); }',
				'.obs-dns-proxy-badge.crit { background:var(--sm-danger-bg);color:var(--obs-red); }',
				'.obs-dns-proxy-status { padding:12px 6px;text-align:center;color:var(--obs-text3); }',
				'.obs-dns-proxy-status.err { color:var(--obs-red); }',
				'.obs-dns-proxy-foot { margin-top:8px;padding:8px 4px 0;border-top:1px solid var(--obs-line);color:var(--obs-text3);font-size:var(--obs-text-xs); }',
				'@media (max-width:900px) { .sm-wrap { --obs-dns-stream-columns:60px 80px 44px minmax(150px,1fr) minmax(105px,145px) 136px minmax(90px,120px) 52px;--obs-dns-stream-min:780px; } .sm-wrap .obs-dns-live-panel.show-upstream { --obs-dns-stream-columns:60px 80px 44px minmax(140px,1fr) minmax(95px,130px) minmax(95px,130px) 132px minmax(85px,115px) 52px;--obs-dns-stream-min:890px; } .sm-wrap .obs-dns-summary-grid { grid-template-columns:1fr; } .sm-wrap .obs-dns-stream-grid, .sm-wrap .obs-stream .obs-dns-row.obs-dns-stream-grid { column-gap:6px; } }',
				'@media (max-width:640px) { .obs-dns-proxy-popover { max-height:calc(100vh - 16px); } }'
			].join('\n');
			document.head.appendChild(E('style', { 'id': 'obs-dns-stream-grid-style' }, css));
		}

		function ensureDnsTrubaLoaded() {
			if (ctx._trubaDnsProbed) return;
			ctx._trubaDnsProbed = true;
			truba_api.detectAvailable(false).then(function(avail) {
				ctx.state.trubaAvailable = !!avail;
				if (!avail) return;
				if (!ctx.state.trubaConfig && !ctx.state.trubaConfigLoading) {
					ctx.state.trubaConfigLoading = true;
					truba_api.getConfig().then(function(cfg) {
						ctx.state.trubaConfigLoading = false;
						if (cfg && typeof cfg === 'object' && cfg.ok !== false) {
							ctx.state.trubaConfig = cfg;
							ctx.state.dnsTrubaConfigAt = Date.now();
							ctx.state.trubaConfigSeq = (Number(ctx.state.trubaConfigSeq) || 0) + 1;
							refreshDnsTableOnly();
						}
					}).catch(function() {
						ctx.state.trubaConfigLoading = false;
					});
				} else {
					refreshDnsTableOnly();
				}
			}).catch(function() {});
		}

		function isValidRoutableDomain(dom) {
			if (!dom) return false;
			var d = String(dom).trim().toLowerCase().replace(/\.$/, '');
			if (!d || d === '—' || d.indexOf('.') <= 0 || d.indexOf(':') >= 0) return false;
			if (/^\d+\.\d+\.\d+\.\d+$/.test(d)) return false;
			if (/\.(lan|local|home|arpa|internal)$/i.test(d)) return false;
			return true;
		}

		function loadDnsTrubaConfig(force) {
			var cached = ctx.state.trubaConfig;
			if (!force && cached && Date.now() - (Number(ctx.state.dnsTrubaConfigAt) || 0) < 10000)
				return Promise.resolve(cached);
			if (ctx.state.dnsTrubaConfigPromise) return ctx.state.dnsTrubaConfigPromise;

			var promise = truba_api.detectAvailable(false).then(function(avail) {
				if (!avail) throw new Error('truba-proxy недоступен');
				return truba_api.getConfig();
			}).then(function(cfg) {
				ctx.state.dnsTrubaConfigPromise = null;
				if (!cfg || typeof cfg !== 'object' || cfg.ok === false)
					throw new Error((cfg && cfg.error) || 'Не удалось получить конфигурацию');
				ctx.state.trubaConfig = cfg;
				ctx.state.dnsTrubaConfigAt = Date.now();
				ctx.state.trubaAvailable = true;
				ctx.state.trubaConfigSeq = (Number(ctx.state.trubaConfigSeq) || 0) + 1;
				return cfg;
			}, function(err) {
				ctx.state.dnsTrubaConfigPromise = null;
				throw err;
			});
			ctx.state.dnsTrubaConfigPromise = promise;
			return promise;
		}

		var dnsProxyPopover = null;
		var dnsProxyPopoverAnchor = null;

		function closeDnsProxyPopover(restoreFocus) {
			if (!dnsProxyPopover) return;
			var pop = dnsProxyPopover;
			var anchor = dnsProxyPopoverAnchor;
			document.removeEventListener('mousedown', pop._onOutside, true);
			document.removeEventListener('keydown', pop._onKey, true);
			document.removeEventListener('scroll', pop._onPosition, true);
			window.removeEventListener('resize', pop._onPosition);
			if (pop.parentNode) pop.parentNode.removeChild(pop);
			if (anchor) {
				anchor.setAttribute('aria-expanded', 'false');
				if (restoreFocus && anchor.isConnected) anchor.focus({ preventScroll: true });
			}
			dnsProxyPopover = null;
			dnsProxyPopoverAnchor = null;
		}

		function positionDnsProxyPopover() {
			var pop = dnsProxyPopover;
			var anchor = dnsProxyPopoverAnchor;
			if (!pop || !anchor) return;
			if (!anchor.isConnected) {
				closeDnsProxyPopover(false);
				return;
			}
			var vw = window.innerWidth || document.documentElement.clientWidth;
			var vh = window.innerHeight || document.documentElement.clientHeight;
			var width = Math.min(340, Math.max(0, vw - 16));
			pop.style.width = width + 'px';
			var rect = anchor.getBoundingClientRect();
			var height = pop.offsetHeight;
			var left = vw <= 640
				? (vw - width) / 2
				: Math.max(8, Math.min(rect.right - width, vw - width - 8));
			var top = rect.bottom + 6;
			if (vw <= 640) {
				top = Math.max(8, (vh - height) / 2);
			} else if (top + height > vh - 8) {
				top = Math.max(8, rect.top - height - 6);
			}
			pop.style.left = Math.round(left) + 'px';
			pop.style.top = Math.round(top) + 'px';
		}

		function openDnsProxyPicker(domain, btn) {
			if (dnsProxyPopover && dnsProxyPopoverAnchor === btn) {
				closeDnsProxyPopover(true);
				return;
			}
			closeDnsProxyPopover(false);
			var cleanDom = String(domain || '').trim().replace(/\.$/, '');
			if (!cleanDom || !btn) return;

			var pop = E('div', {
				'class': 'xui-dropdown-portal obs-dns-proxy-popover',
				'role': 'dialog',
				'aria-label': 'Выбор секции проксирования',
				'tabindex': '-1'
			});
			var themeSource = document.querySelector('.sm-wrap') || document.documentElement;
			['data-sm-theme', 'data-sm-mode', 'data-sm-density', 'data-sm-font', 'data-sm-font-size'].forEach(function(attr) {
				var val = themeSource.getAttribute(attr) || document.documentElement.getAttribute(attr);
				if (val) pop.setAttribute(attr, val);
			});
			var list = E('div', { 'class': 'obs-dns-proxy-list' });
			pop.appendChild(E('div', { 'class': 'obs-dns-proxy-head' }, [
				E('div', { 'class': 'obs-dns-proxy-title' }, 'Добавить в пресет'),
				E('div', { 'class': 'obs-dns-proxy-domain', 'title': cleanDom }, cleanDom)
			]));
			pop.appendChild(list);
			pop.appendChild(E('div', { 'class': 'obs-dns-proxy-foot' }, 'После добавления нажмите «Применить» во вкладке Proxy.'));

			function chooseSection(sec) {
				closeDnsProxyPopover(false);
				runTrubaQuickAdd(cleanDom, 'proxy', sec);
			}

			function makeChoice(sec, fallback) {
				var secId = sec.id || sec['.name'] || '';
				var secName = sec.name || secId || 'Основная секция';
				var outbound = sec.outbound_ref || sec.action || (typeof sec.outbound === 'string' ? sec.outbound : '') || 'proxy';
				var outboundLc = String(outbound).toLowerCase();
				var tone = outboundLc.indexOf('block') >= 0 ? 'crit' : (outboundLc.indexOf('direct') >= 0 ? 'ok' : '');
				var rawCount = sec.domain_count != null ? sec.domain_count : sec.domains_count;
				var domains = sec.domains || sec.domain_list || sec.domain;
				var count = rawCount != null ? Number(rawCount) : (Array.isArray(domains) ? domains.length : null);
				return E('button', {
					'type': 'button',
					'class': 'obs-dns-proxy-choice',
					'title': fallback ? 'Добавить без явно выбранной секции' : (secName + ' · ' + outbound),
					'click': function() { chooseSection(sec); }
				}, [
					E('span', { 'class': 'obs-dns-proxy-choice-top' }, [
						E('span', { 'class': 'obs-dns-proxy-choice-name' }, fallback ? 'Создать / добавить в основную секцию' : secName),
						count != null && isFinite(count) ? E('span', { 'class': 'obs-dns-proxy-choice-count' }, fmtInt(count) + ' дом.') : null
					]),
					E('span', { 'class': 'obs-dns-proxy-badge ' + tone }, outbound)
				]);
			}

			function renderConfig(cfg) {
				if (dnsProxyPopover !== pop) return;
				var sections = (cfg && Array.isArray(cfg.sections) ? cfg.sections : []).filter(function(sec) {
					return sec && typeof sec === 'object';
				});
				list.innerHTML = '';
				if (sections.length) {
					sections.forEach(function(sec) { list.appendChild(makeChoice(sec, false)); });
				} else {
					list.appendChild(makeChoice({ id: '', name: 'Основная секция', outbound_ref: 'proxy' }, true));
				}
				positionDnsProxyPopover();
			}

			function loadSections(force) {
				if (dnsProxyPopover !== pop) return;
				list.innerHTML = '';
				list.appendChild(E('div', { 'class': 'obs-dns-proxy-status' }, 'Загрузка секций…'));
				positionDnsProxyPopover();
				loadDnsTrubaConfig(force).then(renderConfig).catch(function(err) {
					if (dnsProxyPopover !== pop) return;
					list.innerHTML = '';
					list.appendChild(E('div', { 'class': 'obs-dns-proxy-status err' }, 'Ошибка: ' + ((err && err.message) || 'конфигурация недоступна')));
					list.appendChild(E('button', {
						'type': 'button',
						'class': 'obs-dns-proxy-choice',
						'click': function() { loadSections(true); }
					}, 'Повторить загрузку'));
					positionDnsProxyPopover();
				});
			}

			dnsProxyPopover = pop;
			dnsProxyPopoverAnchor = btn;
			btn.setAttribute('aria-expanded', 'true');
			pop._onOutside = function(ev) {
				if (!pop.contains(ev.target) && ev.target !== btn && !btn.contains(ev.target))
					closeDnsProxyPopover(false);
			};
			pop._onKey = function(ev) {
				if (ev.key === 'Escape') {
					ev.preventDefault();
					closeDnsProxyPopover(true);
				}
			};
			pop._onPosition = positionDnsProxyPopover;
			document.addEventListener('mousedown', pop._onOutside, true);
			document.addEventListener('keydown', pop._onKey, true);
			document.addEventListener('scroll', pop._onPosition, true);
			window.addEventListener('resize', pop._onPosition);
			document.body.appendChild(pop);
			loadSections(false);
			pop.focus({ preventScroll: true });
		}

		function runTrubaQuickAdd(domain, targetType, section) {
			var cleanDom = String(domain || '').trim().replace(/\.$/, '');
			if (!cleanDom) return;
			var isDirect = targetType === 'direct';
			var secId = !isDirect && section ? (section.id || section['.name'] || '') : '';
			var secName = !isDirect && section ? (section.name || secId || 'Основная секция') : '';
			truba_api.quickAddDomain(cleanDom, targetType, secId).then(function(res) {
				if (res && res.ok === false) {
					ui.addNotification(null, E('p', 'Ошибка truba-proxy: ' + (res.error || '')), 'danger');
					return;
				}
				var msg = isDirect
					? ('Домен «' + cleanDom + '» добавлен в Direct (нажмите «Применить» во вкладке Proxy)')
					: ('Домен «' + cleanDom + '» добавлен в пресет «' + secName + '» (нажмите «Применить» во вкладке Proxy)');
				ui.addNotification(null, E('p', msg), 'info');
				truba_api.getConfig().then(function(nc) {
					if (nc && typeof nc === 'object' && nc.ok !== false) {
						ctx.state.trubaConfig = nc;
						ctx.state.dnsTrubaConfigAt = Date.now();
						ctx.state.trubaConfigSeq = (Number(ctx.state.trubaConfigSeq) || 0) + 1;
					}
				}).catch(function() {});
			}).catch(function(err) {
				ui.addNotification(null, E('p', 'Ошибка quickAddDomain: ' + (err ? err.message : '')), 'danger');
			});
		}
		function fmtInt(n) {
			var num = Math.round(Number(n) || 0);
			try { return num.toLocaleString('ru-RU'); } catch (e) { return String(num); }
		}

		function getDnsQueryKey(q) {
			if (!q) return '';
			if (q._key) return q._key;
			var idPart = (q.serial != null && q.serial !== '') ? String(q.serial) : (q.id != null ? String(q.id) : '');
			q._key = [
				q.ts_ms != null ? String(q.ts_ms) : (q.ts != null ? String(q.ts) : ''),
				idPart,
				q.client_ip || '',
				q.domain || '',
				q.qtype || '',
				q.status || ''
			].join('|');
			return q._key;
		}

		function isDnsPaused() {
			return !!(ctx.state.dnsHoverPaused || ctx.state.dnsScrollPaused || ctx.state.dnsManualPaused);
		}

		function fmtDnsTime(q) {
			if (!q) return '--:--:--';
			if (q.time_ms_str) return q.time_ms_str;
			if (q.time_str) {
				if (q.ms != null && String(q.time_str).indexOf('.') < 0)
					return String(q.time_str) + '.' + String(Math.floor(Number(q.ms) || 0) % 1000).padStart(3, '0');
				return q.time_str;
			}
			if (q.time) return q.time;
			var rawTs = q.ts_ms != null ? Number(q.ts_ms) : Number(q.ts);
			if (isFinite(rawTs) && rawTs > 0) {
				var msVal = rawTs > 1e12 ? rawTs : (rawTs * 1000);
				var d = new Date(msVal);
				var pad2 = function(n) { return n < 10 ? ('0' + n) : String(n); };
				var pad3 = function(n) { return n < 10 ? ('00' + n) : (n < 100 ? ('0' + n) : String(n)); };
				var base = pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
				if (q.ts_ms != null || Math.floor(rawTs) !== rawTs)
					return base + '.' + pad3(d.getMilliseconds());
				return base;
			}
			return '--:--:--';
		}

		var PAUSE_PILL_STYLE = 'display:inline-flex;align-items:center;justify-content:center;gap:4px;min-width:56px;height:22px;padding:0 8px;white-space:nowrap;flex-shrink:0;font-variant-numeric:tabular-nums;';

		function renderDnsPauseBadgeEl(badge, paused, hasQueued, reasonText) {
			if (!badge) return;
			badge.className = 'obs-pill obs-pause-pill ' + (paused ? 'warn' : 'ok');
			badge.style.cssText = PAUSE_PILL_STYLE;
			badge.title = reasonText;
			badge.setAttribute('aria-label', reasonText);
			var sig = (paused ? '1' : '0') + ':' + (hasQueued ? '1' : '0');
			if (badge._smPauseSig === sig) return;
			badge._smPauseSig = sig;
			if (paused) {
				var nodes = [icons.svg('pause', { size: 11, class: 'obs-inline-icon' })];
				if (hasQueued) {
					nodes.push(E('span', {
						'style': 'width:5px;height:5px;border-radius:50%;background:currentColor;display:inline-block;flex:none;'
					}));
				}
				badge.replaceChildren.apply(badge, nodes);
			} else {
				badge.textContent = 'Live';
			}
		}

		function syncDnsPauseBadge() {
			var badge = document.getElementById('sm-dns-pause-badge');
			if (badge) {
				var hasQ = !!ctx.state.dnsNeedsRefreshOnResume;
				if (ctx.state.dnsHoverPaused || ctx.state.dnsScrollPaused) {
					renderDnsPauseBadgeEl(badge, true, hasQ, 'Пауза (наведение/скролл)' + (hasQ ? ' · есть обновления' : ''));
				} else if (ctx.state.dnsManualPaused) {
					renderDnsPauseBadgeEl(badge, true, hasQ, 'Пауза (ручная)' + (hasQ ? ' · есть обновления' : ''));
				} else {
					renderDnsPauseBadgeEl(badge, false, false, 'Live — автообновление активно (наведите или прокрутите список для паузы)');
				}
			}
			var btn = document.getElementById('sm-dns-manual-pause-btn');
			if (btn) {
				btn.textContent = ctx.state.dnsManualPaused ? 'возобновить' : 'пауза';
				btn.setAttribute('aria-pressed', ctx.state.dnsManualPaused ? 'true' : 'false');
			}
		}

		function getDnsStatusClass(st) {
			if (st === 'RESOLVED') return 'ok';
			if (st === 'CACHED') return 'info';
			if (st === 'BLOCKED' || st === 'SERVFAIL' || st === 'REFUSED') return 'err';
			if (st === 'NXDOMAIN' || st === 'TIMEOUT') return 'warn';
			return 'muted';
		}

		function getDnsRcodeClass(st) {
			if (st === 'CACHED') return 'cached';
			if (st === 'BLOCKED') return 'blocked';
			if (st === 'SERVFAIL' || st === 'REFUSED') return 'servfail';
			if (st === 'NXDOMAIN' || st === 'NODATA' || st === 'TIMEOUT') return 'nxdomain';
			return 'noerror';
		}

		function isDnsQueryForwarded(q) {
			if (!q) return false;
			if (q.was_forwarded) return true;
			if (Array.isArray(q.upstreams) && q.upstreams.length > 0) return true;
			var u = String(q.upstream || '').trim();
			return !!(u && u !== 'Local Cache' && u !== 'Local Policy' && u !== 'Local Config');
		}

		function formatDnsUpstreamShort(q, proxyInfo) {
			if (!q) return { text: '—', title: 'Нет пересылки', forwarded: false };
			var upList = Array.isArray(q.upstreams) ? q.upstreams.filter(Boolean) : [];
			var raw = String(q.upstream || '').trim();
			var lbl = String(q.upstream_label || '').trim();
			var forwarded = isDnsQueryForwarded(q);
			if (!forwarded) {
				var loc = lbl || raw || (q.status === 'CACHED' ? 'Кэш' : (q.status === 'LOCAL' ? 'Локально' : '—'));
				return { text: loc === 'Local Cache' ? 'Кэш' : loc, title: loc, forwarded: false };
			}
			var disp = lbl || raw || upList[0] || 'Upstream';
			if (!lbl && raw && proxyInfo && proxyInfo.detected && proxyInfo.dns_upstream && raw.indexOf(proxyInfo.dns_upstream) >= 0) {
				disp = (proxyInfo.engine || proxyInfo.name || 'proxy') + ' (' + raw + ')';
			}
			var title = upList.length > 1 ? ('Переслано на: ' + upList.join(', ')) : ('Переслано на: ' + disp);
			return {
				text: '→ ' + disp + (upList.length > 1 ? (' (+' + (upList.length - 1) + ')') : ''),
				title: title,
				forwarded: true
			};
		}

		function getDnsFilteredQueries(snap) {
			var allQueries = (snap && snap.dns_queries) || [];
			var localQ = String(ctx.state.dnsSearch || '').trim().toLowerCase();
			var showRouterUp = !!ctx.state.dnsShowRouterUpstream;
			return allQueries.filter(function(q) {
				if (!ctx.state.dnsShowNoise && q.is_local_noise) return false;
				if (!showRouterUp && q.is_synthetic_forward) return false;
				if (ctx.state.dnsSelfFilter && !q.is_self_client) return false;
				if (ctx.state.dnsUpstreamOnlyFilter && !isDnsQueryForwarded(q)) return false;
				if (!ctx.matchesFilters(q)) return false;
				if (localQ) {
					var hay = [q.domain, q.client_name, q.client_ip, q.qtype, q.status, q.upstream, q.upstream_label, (q.upstreams || []).join(' '), q.proxy_outbound, (q.answers || []).join(' ')].join(' ').toLowerCase();
					if (hay.indexOf(localQ) < 0) return false;
				}
				if (ctx.state.dnsTypeFilter !== 'ALL' && q.qtype !== ctx.state.dnsTypeFilter) return false;
				if (ctx.state.dnsStatusFilter !== 'ALL' && q.status !== ctx.state.dnsStatusFilter) return false;
				if (ctx.state.dnsFilter === 'with_ip' && (q.answers || []).length === 0) return false;
				if (ctx.state.dnsFilter === 'cname' && (q.cname_chain || []).length === 0) return false;
				if (ctx.state.dnsFilter === 'blocked' && q.status !== 'BLOCKED') return false;
				return true;
			});
		}

		function drawDnsTimelineChart(canvas, buckets, hoverIdx) {
			if (!canvas) return;
			var dpr = window.devicePixelRatio || 1;
			var w = canvas.clientWidth || 560;
			var h = canvas.clientHeight || 205;
			var targetW = Math.max(1, Math.round(w * dpr));
			var targetH = Math.max(1, Math.round(h * dpr));
			if (canvas.width !== targetW || canvas.height !== targetH) {
				canvas.width = targetW;
				canvas.height = targetH;
			}
			var c2d = canvas.getContext('2d');
			c2d.setTransform(dpr, 0, 0, dpr, 0, 0);
			c2d.clearRect(0, 0, w, h);

			var pal = utils.getChartPalette();
			var tokens = utils.getThemeTokens();
			var dark = pal.dark;
			var textColor = pal.text;
			var gridColor = pal.grid;
			var list = (buckets || []).slice(-24);

			if (!list.length) {
				c2d.fillStyle = textColor;
				c2d.font = '12px ' + tokens.fontSans;
				c2d.textAlign = 'center';
				c2d.textBaseline = 'middle';
				c2d.fillText('Накопление временных бакетов DNS...', w / 2, h / 2);
				return;
			}

			var maxTotal = 4;
			for (var i = 0; i < list.length; i++) {
				var b = list[i];
				var tot = (Number(b.cached) || 0) + (Number(b.resolved) || 0) + (Number(b.nodata) || 0) + (Number(b.blocked) || 0) + (Number(b.error) || 0);
				if (b.total != null && Number(b.total) > tot) tot = Number(b.total);
				if (tot > maxTotal) maxTotal = tot;
			}
			maxTotal = Math.ceil(maxTotal * 1.15);
			if (maxTotal < 4) maxTotal = 4;

			var seriesDefs = [
				{ key: 'cached', color: pal.cached, label: 'Cached' },
				{ key: 'resolved', color: pal.resolved, label: 'Resolved' },
				{ key: 'nodata', color: pal.nodata, label: 'NODATA' },
				{ key: 'blocked', color: pal.blocked, label: 'Blocked' },
				{ key: 'error', color: pal.error, label: 'Error' }
			];
			var padL = 42, padR = 12, padB = 24;
			c2d.font = '10.5px ' + tokens.fontSans;
			var legRows = 1, testX = padL + 2;
			var legPositions = [];
			seriesDefs.forEach(function(sd) {
				var itemW = 11 + c2d.measureText(sd.label).width + 12;
				if (testX > padL + 2 && testX + itemW > w - padR) {
					legRows++;
					testX = padL + 2;
				}
				legPositions.push({ sd: sd, x: testX, row: legRows - 1 });
				testX += itemW;
			});
			var padT = legRows > 1 ? (10 + legRows * 14) : 22;
			var plotW = Math.max(80, w - padL - padR);
			var plotH = Math.max(60, h - padT - padB);

			c2d.font = '10.5px ' + tokens.fontMono;
			c2d.textAlign = 'right';
			c2d.textBaseline = 'middle';
			for (var g = 0; g <= 4; g++) {
				var val = Math.round((maxTotal * (4 - g)) / 4);
				var y = padT + (plotH * g) / 4;
				c2d.strokeStyle = gridColor;
				c2d.lineWidth = 1;
				c2d.beginPath();
				c2d.moveTo(padL, y);
				c2d.lineTo(w - padR, y);
				c2d.stroke();
				c2d.fillStyle = textColor;
				c2d.fillText(String(val), padL - 6, y);
			}

			var slotW = plotW / Math.max(1, list.length);
			var barW = Math.max(4, Math.min(24, slotW * 0.68));

			list.forEach(function(b, idx) {
				var cx = padL + idx * slotW + slotW * 0.5;
				if (hoverIdx === idx) {
					c2d.fillStyle = pal.accentSubtle || utils.colorWithAlpha(pal.info, 0.08);
					c2d.fillRect(padL + idx * slotW, padT, slotW, plotH);
				}
				var curY = padT + plotH;
				seriesDefs.forEach(function(sd) {
					var v = Number(b[sd.key]) || 0;
					if (v <= 0) return;
					var bh = (v / maxTotal) * plotH;
					if (bh < 1) bh = 1;
					c2d.fillStyle = sd.color;
					c2d.fillRect(cx - barW * 0.5, curY - bh, barW, bh);
					curY -= bh;
				});
			});

			c2d.font = '10.5px ' + tokens.fontSans;
			c2d.textAlign = 'left';
			c2d.textBaseline = 'middle';
			legPositions.forEach(function(lp) {
				var ly = 9 + lp.row * 14;
				c2d.fillStyle = lp.sd.color;
				c2d.fillRect(lp.x, ly - 4, 8, 8);
				c2d.fillStyle = textColor;
				c2d.fillText(lp.sd.label, lp.x + 11, ly);
			});

			c2d.fillStyle = textColor;
			c2d.font = '10px ' + tokens.fontMono;
			c2d.textAlign = 'center';
			c2d.textBaseline = 'top';
			var stepLbl = Math.max(1, Math.ceil(list.length / 6));
			for (var xi = 0; xi < list.length; xi += stepLbl) {
				var tx = padL + xi * slotW + slotW * 0.5;
				c2d.fillText(String(list[xi].time_str || ''), tx, padT + plotH + 6);
			}
			if ((list.length - 1) % stepLbl !== 0 && list.length > 1) {
				var lastX = padL + (list.length - 1) * slotW + slotW * 0.5;
				c2d.fillText(String(list[list.length - 1].time_str || ''), lastX, padT + plotH + 6);
			}

			if (hoverIdx != null && hoverIdx >= 0 && hoverIdx < list.length) {
				var hx = padL + hoverIdx * slotW + slotW * 0.5;
				c2d.save();
				c2d.strokeStyle = pal.zeroAxis;
				c2d.setLineDash([3, 3]);
				c2d.beginPath();
				c2d.moveTo(hx, padT);
				c2d.lineTo(hx, padT + plotH);
				c2d.stroke();
				c2d.restore();
			}
		}

		function drawDnsLatencyChart(canvas, samples, hoverIdx) {
			if (!canvas) return;
			var dpr = window.devicePixelRatio || 1;
			var w = canvas.clientWidth || 560;
			var h = canvas.clientHeight || 205;
			var targetW = Math.max(1, Math.round(w * dpr));
			var targetH = Math.max(1, Math.round(h * dpr));
			if (canvas.width !== targetW || canvas.height !== targetH) {
				canvas.width = targetW;
				canvas.height = targetH;
			}
			var c2d = canvas.getContext('2d');
			c2d.setTransform(dpr, 0, 0, dpr, 0, 0);
			c2d.clearRect(0, 0, w, h);

			var pal = utils.getChartPalette();
			var tokens = utils.getThemeTokens();
			var dark = pal.dark;
			var textColor = pal.text;
			var gridColor = pal.grid;
			var probeColor = pal.rx || pal.info;
			var pingColor = pal.warning;
			var localColor = pal.resolved;
			var list = (samples || []).slice(-24);

			if (!list.length) {
				c2d.fillStyle = textColor;
				c2d.font = '12px ' + tokens.fontSans;
				c2d.textAlign = 'center';
				c2d.textBaseline = 'middle';
				c2d.fillText('Сбор замеров времени ответа DNS (ms)...', w / 2, h / 2);
				return;
			}

			var maxMs = 4;
			for (var i = 0; i < list.length; i++) {
				var p = Number(list[i].probe_dns_ms != null ? list[i].probe_dns_ms : list[i].upstream_ms);
				var g = Number(list[i].upstream_ping_ms);
				var l = Number(list[i].local_ms);
				if (!isNaN(p) && p > maxMs) maxMs = p;
				if (!isNaN(g) && g > maxMs) maxMs = g;
				if (!isNaN(l) && l > maxMs) maxMs = l;
			}
			maxMs = Math.ceil(maxMs * 1.18);

			var padL = 50, padR = 14, padB = 24;
			c2d.font = '10.5px ' + tokens.fontSans;
			var latLeg1 = '● Проба DNS (nslookup)';
			var latLeg2 = '◆ Ping upstream (ICMP)';
			var latLeg3 = '■ Лок. dnsmasq';
			var latLeg1W = c2d.measureText(latLeg1).width;
			var latLeg2W = c2d.measureText(latLeg2).width;
			var latLeg3W = c2d.measureText(latLeg3).width;
			var latWrap = (padL + 4 + latLeg1W + 12 + latLeg2W + 12 + latLeg3W) > (w - padR);
			var padT = latWrap ? 34 : 20;
			var plotW = Math.max(80, w - padL - padR);
			var plotH = Math.max(60, h - padT - padB);

			c2d.font = '10.5px ' + tokens.fontMono;
			c2d.textAlign = 'right';
			c2d.textBaseline = 'middle';
			for (var g = 0; g <= 4; g++) {
				var val = (maxMs * (4 - g)) / 4;
				var y = padT + (plotH * g) / 4;
				c2d.strokeStyle = gridColor;
				c2d.lineWidth = 1;
				c2d.beginPath();
				c2d.moveTo(padL, y);
				c2d.lineTo(w - padR, y);
				c2d.stroke();
				c2d.fillStyle = textColor;
				c2d.fillText(fmtDnsMs(val) + ' ms', padL - 6, y);
			}

			var stepX = list.length > 1 ? plotW / (list.length - 1) : plotW;
			var barW = Math.max(4, Math.min(18, (plotW / Math.max(1, list.length)) * 0.45));

			list.forEach(function(pt, idx) {
				if (pt.local_ms == null) return;
				var x = padL + (list.length > 1 ? idx * stepX : plotW * 0.5);
				var bh = Math.max(2, (Number(pt.local_ms) / maxMs) * plotH);
				c2d.save();
				c2d.globalAlpha = dark ? 0.45 : 0.32;
				c2d.fillStyle = localColor;
				c2d.fillRect(x - barW * 0.5, padT + plotH - bh, barW, bh);
				c2d.restore();
			});

			var ptsPing = [];
			list.forEach(function(pt, idx) {
				if (pt.upstream_ping_ms != null) {
					ptsPing.push({
						x: padL + (list.length > 1 ? idx * stepX : plotW * 0.5),
						y: padT + plotH - (Number(pt.upstream_ping_ms) / maxMs) * plotH,
						v: Number(pt.upstream_ping_ms)
					});
				}
			});
			if (ptsPing.length >= 2) {
				c2d.save();
				c2d.strokeStyle = pingColor;
				c2d.lineWidth = 1.6;
				c2d.setLineDash([4, 3]);
				c2d.beginPath();
				ptsPing.forEach(function(p, i) {
					if (i === 0) c2d.moveTo(p.x, p.y);
					else c2d.lineTo(p.x, p.y);
				});
				c2d.stroke();
				c2d.restore();
			}
			ptsPing.forEach(function(p) {
				c2d.save();
				c2d.fillStyle = pingColor;
				c2d.beginPath();
				c2d.moveTo(p.x, p.y - 3.5);
				c2d.lineTo(p.x + 3.5, p.y);
				c2d.lineTo(p.x, p.y + 3.5);
				c2d.lineTo(p.x - 3.5, p.y);
				c2d.closePath();
				c2d.fill();
				c2d.restore();
			});

			var ptsUp = [];
			list.forEach(function(pt, idx) {
				var pv = (pt.probe_dns_ms != null) ? pt.probe_dns_ms : pt.upstream_ms;
				if (pv != null) {
					ptsUp.push({
						x: padL + (list.length > 1 ? idx * stepX : plotW * 0.5),
						y: padT + plotH - (Number(pv) / maxMs) * plotH,
						v: Number(pv)
					});
				}
			});
			if (ptsUp.length >= 2) {
				c2d.save();
				c2d.strokeStyle = probeColor;
				c2d.lineWidth = 2;
				c2d.beginPath();
				ptsUp.forEach(function(p, i) {
					if (i === 0) c2d.moveTo(p.x, p.y);
					else c2d.lineTo(p.x, p.y);
				});
				c2d.stroke();
				c2d.restore();
			}
			ptsUp.forEach(function(p) {
				c2d.beginPath();
				c2d.arc(p.x, p.y, 3, 0, Math.PI * 2);
				c2d.fillStyle = probeColor;
				c2d.fill();
			});

			c2d.font = '10.5px ' + tokens.fontSans;
			c2d.textAlign = 'left';
			c2d.textBaseline = 'middle';
			c2d.fillStyle = probeColor;
			c2d.fillText(latLeg1, padL + 4, 9);
			c2d.fillStyle = pingColor;
			if (latWrap) {
				c2d.fillText(latLeg2, padL + 4, 23);
				c2d.fillStyle = localColor;
				c2d.fillText(latLeg3, padL + 4 + latLeg2W + 12, 23);
			} else {
				c2d.fillText(latLeg2, padL + 4 + latLeg1W + 12, 9);
				c2d.fillStyle = localColor;
				c2d.fillText(latLeg3, padL + 4 + latLeg1W + 12 + latLeg2W + 12, 9);
			}

			c2d.fillStyle = textColor;
			c2d.font = '10px ' + tokens.fontMono;
			c2d.textAlign = 'center';
			c2d.textBaseline = 'top';
			[0, Math.floor((list.length - 1) / 2), list.length - 1].forEach(function(idx) {
				if (idx < 0 || idx >= list.length) return;
				var x = padL + (list.length > 1 ? idx * stepX : plotW * 0.5);
				c2d.fillText(String(list[idx].time_str || ''), x, padT + plotH + 6);
			});

			if (hoverIdx != null && hoverIdx >= 0 && hoverIdx < list.length) {
				var hx = padL + (list.length > 1 ? hoverIdx * stepX : plotW * 0.5);
				c2d.save();
				c2d.strokeStyle = pal.zeroAxis;
				c2d.setLineDash([3, 3]);
				c2d.beginPath();
				c2d.moveTo(hx, padT);
				c2d.lineTo(hx, padT + plotH);
				c2d.stroke();
				c2d.restore();
			}
		}

		function formatDnsDurationText(q, stats) {
			if (q.duration_ms != null) {
				var d = Number(q.duration_ms);
				if (d === 0) return { text: '0 мс', title: 'Мгновенный ответ из локального кэша / политики dnsmasq' };
				var isCoarse = !!q.duration_coarse && !q.duration_precise;
				return {
					text: (isCoarse ? '~' : '') + Math.round(d) + ' мс',
					title: isCoarse ? 'Грубая оценка по секундному логу syslog (>= 2 сек)' : 'Длительность ответа по точным меткам времени'
				};
			}
			if (q.status === 'CACHED' || q.status === 'LOCAL' || q.status === 'BLOCKED')
				return { text: '0 мс', title: 'Локальный ответ dnsmasq (кэш / политика)' };
			if (q.status === 'TIMEOUT')
				return { text: '>5с', title: 'Ответ от upstream не получен более 5с' };
			if (q.status === 'FORWARDED')
				return { text: '--', title: 'Ответ пока не сопоставлен в логе' };
			var probeVal = (stats && stats.probe_dns_ms != null) ? stats.probe_dns_ms : (stats ? stats.upstream_rtt_ms : null);
			return {
				text: '--',
				title: (probeVal != null)
					? ('Точность syslog OpenWrt — 1с; проверочный DNS: ' + Math.round(probeVal) + ' мс')
					: 'Время ответа в мс не пишется в стандартный syslog OpenWrt (шаг 1с)'
			};
		}

		function formatDnsDurationCell(q, stats) {
			var info = formatDnsDurationText(q, stats);
			var tone = 'dim';
			if (q.duration_ms != null) {
				var d = Number(q.duration_ms);
				tone = d >= 1000 ? 'warn' : (d >= 150 ? 'info' : 'ok');
			} else if (q.status === 'CACHED' || q.status === 'LOCAL' || q.status === 'BLOCKED') {
				tone = 'ok';
			} else if (q.status === 'TIMEOUT') {
				tone = 'warn';
			}
			var attrs = { 'class': 'obs-pill ' + tone };
			if (info.title) attrs.title = info.title;
			return E('span', attrs, info.text);
		}

		function refreshDnsTableOnly() {
			var cWrap = document.getElementById('sm-dns-chips');
			if (cWrap) {
				cWrap.innerHTML = '';
				cWrap.appendChild(buildDnsChipBar(ctx.state.snapshot || {}));
			}
			var streamEl = document.getElementById('sm-dns-stream');
			var pagerEl = document.getElementById('sm-dns-pager');
			if (streamEl && streamEl.isConnected && pagerEl && pagerEl.isConnected) {
				populateDnsStream(streamEl, pagerEl, false);
			} else {
				var sHost = document.getElementById('sm-dns-stream-host');
				if (sHost) {
					sHost.innerHTML = '';
					sHost.appendChild(buildDnsStreamContent());
				}
			}
			var sideHost = document.getElementById('sm-dns-side-host');
			if (sideHost) {
				sideHost.innerHTML = '';
				buildDnsSidePanels(ctx.state.snapshot || {}).forEach(function(el) { sideHost.appendChild(el); });
			}
		}

		function buildDnsChipBar(snap) {
			var allQ = (snap && snap.dns_queries) || [];
			var ds = (snap && snap.dns_stats) || {};
			var feedNonNoiseCnt = allQ.filter(function(q) { return !q.is_local_noise; }).length;
			var feedNoiseCnt = allQ.length - feedNonNoiseCnt;
			var rawNoiseCnt = ds.noise_count != null ? ds.noise_count : feedNoiseCnt;

			var statusCounts = {};
			var qtypeCounts = {};
			allQ.forEach(function(q) {
				if (!ctx.state.dnsShowNoise && q.is_local_noise) return;
				var st = q.status || 'FORWARDED';
				statusCounts[st] = (statusCounts[st] || 0) + 1;
				var qt = q.qtype || 'A';
				qtypeCounts[qt] = (qtypeCounts[qt] || 0) + 1;
			});

			var statuses = [
				{ id: 'ALL', label: 'Все', danger: false },
				{ id: 'CACHED', label: 'CACHED', danger: false },
				{ id: 'RESOLVED', label: 'RESOLVED', danger: false },
				{ id: 'BLOCKED', label: 'BLOCKED', danger: true },
				{ id: 'NXDOMAIN', label: 'NXDOMAIN', danger: false },
				{ id: 'NODATA', label: 'NODATA', danger: false },
				{ id: 'SERVFAIL', label: 'SERVFAIL', danger: true },
				{ id: 'REFUSED', label: 'REFUSED', danger: true },
				{ id: 'TIMEOUT', label: 'TIMEOUT', danger: false },
				{ id: 'FORWARDED', label: 'FORWARDED', danger: false }
			];

			var compactChipPad = 'padding:3px 9px;font-size:var(--obs-text-xs);line-height:1.25;';
			var statusChips = statuses.map(function(s) {
				var cnt = s.id === 'ALL' ? (ctx.state.dnsShowNoise ? allQ.length : feedNonNoiseCnt) : (statusCounts[s.id] || 0);
				if (s.id !== 'ALL' && cnt === 0 && ctx.state.dnsStatusFilter !== s.id && ['CACHED', 'RESOLVED', 'BLOCKED', 'NXDOMAIN'].indexOf(s.id) < 0)
					return null;
				var active = ctx.state.dnsStatusFilter === s.id;
				var dimZero = (s.id !== 'ALL' && cnt === 0 && !active) ? 'opacity:0.52;' : '';
				return E('button', {
					'type': 'button',
					'class': 'obs-chip' + (s.danger ? ' danger' : ''),
					'style': compactChipPad + dimZero,
					'aria-pressed': active ? 'true' : 'false',
					'click': function() {
						ctx.state.dnsStatusFilter = (ctx.state.dnsStatusFilter === s.id && s.id !== 'ALL') ? 'ALL' : s.id;
						ctx.state.dnsFilter = 'all';
						ctx.state.dnsDisplayLimit = 200;
						refreshDnsTableOnly();
					}
				}, s.label + (cnt > 0 || s.id === 'ALL' ? (' (' + cnt + ')') : ''));
			});

			var noiseChip = E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'style': compactChipPad + 'margin-left:auto;' + (!ctx.state.dnsShowNoise ? 'opacity:0.82;' : ''),
				'aria-pressed': ctx.state.dnsShowNoise ? 'true' : 'false',
				'title': 'Показывать/скрывать localhost, localhost.localdomain, 127.*/::1 PTR и LOCAL шум',
				'click': function() {
					ctx.state.dnsShowNoise = !ctx.state.dnsShowNoise;
					ctx.state.dnsDisplayLimit = 200;
					refreshDnsTableOnly();
				}
			}, ctx.state.dnsShowNoise ? ('Шум показан (' + rawNoiseCnt + ')') : ('скрыто шума: ' + rawNoiseCnt));

			var baseTypes = ['ALL', 'A', 'AAAA', 'HTTPS', 'PTR', 'SRV', 'CNAME', 'TXT'];
			Object.keys(qtypeCounts).forEach(function(qt) {
				if (baseTypes.indexOf(qt) < 0) baseTypes.push(qt);
			});

			var typeChips = baseTypes.map(function(t) {
				var cnt = qtypeCounts[t] || 0;
				if (t !== 'ALL' && cnt === 0 && ['A', 'AAAA', 'HTTPS', 'PTR'].indexOf(t) < 0 && ctx.state.dnsTypeFilter !== t)
					return null;
				var active = ctx.state.dnsTypeFilter === t;
				var dimZero = (t !== 'ALL' && cnt === 0 && !active) ? 'opacity:0.52;' : '';
				return E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'style': compactChipPad + dimZero,
					'aria-pressed': active ? 'true' : 'false',
					'click': function() {
						ctx.state.dnsTypeFilter = (ctx.state.dnsTypeFilter === t && t !== 'ALL') ? 'ALL' : t;
						ctx.state.dnsDisplayLimit = 200;
						refreshDnsTableOnly();
					}
				}, (t === 'ALL' ? 'Тип: Все' : t) + (t !== 'ALL' && cnt > 0 ? (' ' + cnt) : ''));
			});

			var activeExtras = [];
			var fwdMatchCount = 0;
			var selfMatchCount = 0;
			allQ.forEach(function(q) {
				if (!q || (!ctx.state.dnsShowNoise && q.is_local_noise)) return;
				if (isDnsQueryForwarded(q)) fwdMatchCount++;
				if (q.is_self_client) selfMatchCount++;
			});
			if (ctx.state.dnsShowRouterUpstream) {
				activeExtras.push(E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'style': compactChipPad,
					'aria-pressed': ctx.state.dnsUpstreamOnlyFilter ? 'true' : 'false',
					'title': 'Показать только запросы, отправленные роутером на внешний/upstream DNS-сервер',
					'click': function() {
						ctx.state.dnsUpstreamOnlyFilter = !ctx.state.dnsUpstreamOnlyFilter;
						ctx.state.dnsDisplayLimit = 200;
						refreshDnsTableOnly();
					}
				}, 'К Upstream' + (fwdMatchCount > 0 ? (' ' + fwdMatchCount) : '')));
				activeExtras.push(E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'style': compactChipPad,
					'aria-pressed': ctx.state.dnsSelfFilter ? 'true' : 'false',
					'title': 'Показать только запросы, инициированные самим роутером (OpenWRT self)',
					'click': function() {
						ctx.state.dnsSelfFilter = !ctx.state.dnsSelfFilter;
						ctx.state.dnsDisplayLimit = 200;
						refreshDnsTableOnly();
					}
				}, 'От роутера' + (selfMatchCount > 0 ? (' ' + selfMatchCount) : '')));
			} else if (ctx.state.dnsSelfFilter) {
				activeExtras.push(E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'style': compactChipPad,
					'aria-pressed': 'true',
					'click': function() { ctx.state.dnsSelfFilter = false; refreshDnsTableOnly(); }
				}, ['Клиент: OpenWRT (self) ', icons.svg('close', { class: 'obs-inline-icon' })]));
			}
			if (ctx.state.dnsStatusFilter !== 'ALL' || ctx.state.dnsTypeFilter !== 'ALL' || ctx.state.dnsSelfFilter || ctx.state.dnsUpstreamOnlyFilter || ctx.state.dnsFilter !== 'all' || ctx.state.dnsSearch) {
				activeExtras.push(E('button', {
					'type': 'button',
					'class': 'obs-chip danger',
					'style': compactChipPad,
					'aria-pressed': 'true',
					'click': function() {
						ctx.state.dnsStatusFilter = 'ALL';
						ctx.state.dnsTypeFilter = 'ALL';
						ctx.state.dnsFilter = 'all';
						ctx.state.dnsSelfFilter = false;
						ctx.state.dnsUpstreamOnlyFilter = false;
						ctx.state.dnsSearch = '';
						var sIn = document.getElementById('sm-dns-search');
						if (sIn) sIn.value = '';
						ctx.state.dnsDisplayLimit = 200;
						refreshDnsTableOnly();
					}
				}, 'Сбросить'));
			}

			var chipBarStyle = 'display:flex;flex-wrap:wrap;align-items:center;gap:4px;padding:6px 14px;border-bottom:1px solid var(--obs-line);background:var(--obs-bg2);';
			return E('div', { 'style': 'flex:0 0 auto;' }, [
				E('div', { 'style': chipBarStyle }, utils.notNull(statusChips)),
				E('div', { 'style': chipBarStyle }, utils.notNull(typeChips).concat(activeExtras).concat([noiseChip]))
			]);
		}

		function findMatchingDnsConns(q, connections) {
			if (!q || !connections || !connections.length) return [];
			var qDom = (q.domain || '').toLowerCase();
			var qIps = {};
			(q.answers || []).forEach(function(ip) { if (ip) qIps[ip] = true; });
			(q.real_ips || []).forEach(function(ip) { if (ip) qIps[ip] = true; });
			return connections.filter(function(c) {
				if (!c) return false;
				var matchTarget = false;
				if (qDom && c.domain && c.domain.toLowerCase() === qDom) matchTarget = true;
				if (c.remote_ip && qIps[c.remote_ip]) matchTarget = true;
				if (c.real_ip && qIps[c.real_ip]) matchTarget = true;
				if (!matchTarget) return false;
				if (q.client_ip && !q.is_self_client && c.client_ip && c.client_ip !== q.client_ip && c.local_ip !== q.client_ip)
					return false;
				return true;
			}).slice(0, 6);
		}

		function getDnsFilterSig() {
			return [
				ctx.state.dnsShowNoise ? '1' : '0',
				ctx.state.dnsShowRouterUpstream ? '1' : '0',
				ctx.state.dnsUpstreamOnlyFilter ? '1' : '0',
				ctx.state.dnsSelfFilter ? '1' : '0',
				ctx.state.dnsSearch || '',
				ctx.state.dnsTypeFilter || 'ALL',
				ctx.state.dnsStatusFilter || 'ALL',
				ctx.state.dnsFilter || 'all',
				ctx.state.filterClientIp || '',
				ctx.state.filterDomain || '',
				ctx.state.dnsDisplayLimit || 200,
				truba_api.isAvailableCached() ? '1' : '0'
			].join('\x01');
		}

		function buildDnsDetailEl(q, snap, activeIps, dstats, proxyInfo, rep) {
			var answers = q.answers || [];
			var realIps = q.real_ips || [];
			var upText = q.upstream_label || q.upstream || (q.status === 'CACHED' ? 'Local Cache' : '—');
			if (!q.upstream_label && q.upstream && proxyInfo.detected && proxyInfo.dns_upstream && q.upstream.indexOf(proxyInfo.dns_upstream) >= 0) {
				upText = (proxyInfo.engine || proxyInfo.name || 'proxy') + ' (' + q.upstream + ')';
			}
			var matchedConns = findMatchingDnsConns(q, snap.connections || []);
			return E('div', {
				'style': 'padding:10px 14px;background:var(--obs-bg2);border-bottom:1px solid var(--obs-line2);font-size:var(--obs-text-sm);'
			}, [
				E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;' }, [
					E('div', {}, [
						E('div', { 'class': 'obs-label', 'style': 'margin-bottom:5px;' }, 'Детали резолва'),
						E('div', { 'class': 'obs-mono', 'style': 'margin-bottom:3px;font-size:var(--obs-text-xs);' }, 'Клиент: ' + (q.client_name || '—') + ' (' + (q.client_ip || '—') + ')' + (rep > 1 ? (' · повторов: ×' + rep) : '')),
						E('div', { 'class': 'obs-mono', 'style': 'margin-bottom:3px;font-size:var(--obs-text-xs);' }, 'CNAME: ' + ((q.cname_chain && q.cname_chain.length) ? q.cname_chain.join(' → ') : '—')),
						E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin-bottom:3px;' },
							[E('span', {}, 'IP-ответы:')].concat(answers.length ? answers.map(function(ip) {
								var tone = utils.isFakeIpAddr(ip) ? 'violet' : (activeIps[ip] ? 'ok' : 'info');
								var pill = E('span', { 'class': 'obs-pill ' + tone }, ip + (activeIps[ip] ? ' ●' : ''));
								pill.style.cursor = 'pointer';
								pill.addEventListener('click', function(ev) { ev.stopPropagation(); ctx.state.filterDomain = ip; ctx.switchTab('connections'); });
								return pill;
							}) : [E('span', { 'style': 'color:var(--obs-text3);' }, 'нет')])
						),
						realIps.length ? E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin-bottom:3px;' },
							[E('span', {}, 'Real IPs (Clash):')].concat(realIps.map(function(ip) {
								var pill = E('span', { 'class': 'obs-pill ok' }, ip);
								pill.style.cursor = 'pointer';
								pill.addEventListener('click', function(ev) { ev.stopPropagation(); ctx.state.filterDomain = ip; ctx.switchTab('connections'); });
								return pill;
							}))
						) : null,
						E('div', { 'class': 'obs-mono', 'style': 'font-size:var(--obs-text-xs);' }, 'Upstream: ' + upText + ((Array.isArray(q.upstreams) && q.upstreams.length > 1) ? (' (все: ' + q.upstreams.join(', ') + ')') : '') + (q.proxy_outbound ? (' · Proxy outbound: ' + q.proxy_outbound) : '')),
						q.domain ? E('div', { 'style': 'display:flex;gap:5px;flex-wrap:wrap;margin-top:6px;' }, utils.notNull([
							E('button', {
								'type': 'button',
								'class': 'obs-chip',
								'click': function(ev) { ev.stopPropagation(); ctx.openEntityDrawer('domain', q.domain, q.domain, { domain: q.domain }); }
							}, 'Инспектор домена'),
							E('button', {
								'type': 'button',
								'class': 'obs-chip',
								'click': function(ev) { ev.stopPropagation(); ctx.setDomainFilter(q.domain); }
							}, 'Фильтр домена'),
							(truba_api.isAvailableCached() && isValidRoutableDomain(q.domain)) ? E('button', {
								'type': 'button',
								'class': 'obs-chip',
								'aria-haspopup': 'dialog',
								'aria-expanded': 'false',
								'title': 'Выбрать секцию проксирования truba-proxy',
								'click': function(ev) { ev.stopPropagation(); openDnsProxyPicker(q.domain, ev.currentTarget); }
							}, '+ Прокси') : null,
							(truba_api.isAvailableCached() && isValidRoutableDomain(q.domain)) ? E('button', {
								'type': 'button',
								'class': 'obs-chip',
								'title': 'Добавить домен в исключения (Direct) truba-proxy',
								'click': function(ev) { ev.stopPropagation(); runTrubaQuickAdd(q.domain, 'direct'); }
							}, '+ Direct') : null
						])) : null
					]),
					E('div', {}, [
						E('div', { 'class': 'obs-label', 'style': 'margin-bottom:5px;' }, 'Активные соединения conntrack (' + matchedConns.length + ')'),
						matchedConns.length ? E('div', { 'style': 'display:flex;flex-direction:column;gap:3px;' }, matchedConns.map(function(c) {
							var ipInfo = utils.formatConnIpInfo(c);
							var totBps = (c.rx_bps || 0) + (c.tx_bps || 0);
							return E('div', { 'class': 'obs-mono', 'style': 'display:flex;justify-content:space-between;gap:8px;font-size:var(--obs-text-xs);' }, [
								E('span', {}, (c.proto || 'TCP').toUpperCase() + ' ' + (c.client_name || c.client_ip || '') + ' → ' + ipInfo.displayIp + (c.remote_port ? (':' + c.remote_port) : '') + (c.egress_dev ? (' [' + c.egress_dev + ']') : '') + (c.proxy_chain ? (' (' + c.proxy_chain + ')') : '')),
								E('span', { 'style': 'font-weight:600;' }, utils.fmtBitsSpeed(totBps))
							]);
						})) : E('div', { 'style': 'color:var(--obs-text3);' }, 'Совпадающих активных потоков сейчас нет')
					])
				])
			]);
		}

		function createDnsRowEntry(q, qKey, snap, activeIps, dstats, proxyInfo, isNew, isExp) {
			var rcCls = getDnsRcodeClass(q.status);
			var answers = q.answers || [];
			var realIps = q.real_ips || [];
			var hasFake = !!(q.has_fake_ip || answers.some(utils.isFakeIpAddr));
			var hasLive = answers.some(function(ip) { return activeIps[ip]; }) || realIps.some(function(ip) { return activeIps[ip]; });
			var rep = Number(q.repeat_count) || 1;
			var durInfo = formatDnsDurationText(q, dstats);

			function toggleDnsRow(restoreFocus) {
				if (ctx.state.dnsExpandedKeys[qKey])
					delete ctx.state.dnsExpandedKeys[qKey];
				else
					ctx.state.dnsExpandedKeys[qKey] = true;
				refreshDnsTableOnly();
				if (restoreFocus) {
					var sHost = document.getElementById('sm-dns-stream-host');
					if (sHost) {
						var targetRow = Array.prototype.find.call(
							sHost.querySelectorAll('.row[data-dns-key]'),
							function(el) { return el.getAttribute('data-dns-key') === qKey; }
						);
						if (targetRow && targetRow.focus) targetRow.focus({ preventScroll: true });
					}
				}
			}

			var clientNode = q.is_self_client
				? E('span', {
					'class': 'src',
					'style': 'cursor:pointer;color:var(--obs-cyan);',
					'title': 'Фильтровать OpenWRT (self)',
					'click': function(ev) {
						ev.stopPropagation();
						ctx.state.dnsSelfFilter = !ctx.state.dnsSelfFilter;
						ctx.state.filterClientIp = null;
						refreshDnsTableOnly();
					}
				}, 'OpenWRT (self)')
				: E('span', {
					'class': 'src',
					'style': 'cursor:pointer;',
					'title': (q.client_name || q.client_ip || 'Router') + (q.client_ip ? (' (' + q.client_ip + ')') : ''),
					'click': function(ev) {
						ev.stopPropagation();
						if (q.client_ip) {
							ctx.state.dnsSelfFilter = false;
							ctx.setClientFilter(q.client_ip);
						}
					}
				}, utils.middleTruncate(q.client_name || q.client_ip || 'Router', 18));

			var answerCell;
			if (answers.length) {
				var ansTxt = hasFake && realIps.length ? (answers[0] + ' → ' + realIps[0]) : answers[0];
				answerCell = E('span', { 'class': 'obs-dns-cell obs-dns-cell-answer' }, [
					E('span', { 'class': 'obs-pill ' + (hasLive ? 'ok' : 'dim'), 'title': answers.join(', ') }, utils.middleTruncate(ansTxt, 24))
				]);
			} else {
				answerCell = E('span', { 'class': 'obs-dns-cell obs-dns-cell-answer', 'style': 'color:var(--obs-text3);' }, '—');
			}

			var timeEl = E('time', { 'class': 'obs-dns-cell obs-dns-cell-time' }, fmtDnsTime(q));
			var domEl = E('span', { 'class': 'dom', 'title': q.domain || '' }, q.domain || '—');
			var repPillEl = E('span', {
				'class': 'obs-pill dim',
				'title': 'Повторов: ' + rep,
				'style': rep > 1 ? '' : 'display:none;'
			}, '×' + rep);
			var domainCell = E('span', { 'class': 'obs-dns-cell obs-dns-cell-domain' }, [
				domEl,
				E('span', { 'class': 'obs-dns-domain-meta' }, utils.notNull([
					repPillEl,
					hasFake ? E('span', { 'class': 'obs-pill violet' }, 'FakeIP') : null,
					utils.isDoHDomain(q.domain) ? E('span', { 'class': 'obs-pill warn' }, 'DoH') : null,
					q.proxy_outbound ? E('span', { 'class': 'obs-pill violet', 'title': q.proxy_outbound }, q.proxy_outbound) : null
				]))
			]);
			var canRoute = truba_api.isAvailableCached() && isValidRoutableDomain(q.domain);
			var proxyBtn = canRoute ? E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'aria-haspopup': 'dialog',
				'aria-expanded': 'false',
				'title': 'Выбрать секцию проксирования для ' + q.domain,
				'click': function(ev) { ev.stopPropagation(); openDnsProxyPicker(q.domain, ev.currentTarget); }
			}, '+ Прокси') : E('span', { 'aria-hidden': 'true' });
			var directBtn = canRoute ? E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'title': 'Добавить ' + q.domain + ' в исключения (Direct) truba-proxy',
				'click': function(ev) { ev.stopPropagation(); runTrubaQuickAdd(q.domain, 'direct'); }
			}, '+ Direct') : E('span', { 'aria-hidden': 'true' });

			var showUpCol = !!ctx.state.dnsShowRouterUpstream;
			var upCell = null;
			if (showUpCol) {
				var upShort = formatDnsUpstreamShort(q, proxyInfo);
				upCell = E('span', { 'class': 'obs-dns-cell obs-dns-cell-upstream', 'title': upShort.title }, [
					E('span', { 'class': 'obs-pill ' + (upShort.forwarded ? 'info' : 'dim') }, utils.middleTruncate(upShort.text, 22))
				]);
			}

			var rowCls = 'row obs-dns-row obs-dns-stream-grid' + (isNew ? ' is-new' : '') + (q.status === 'BLOCKED' ? ' blocked' : '');
			var rowEl = E('div', {
				'class': rowCls,
				'tabindex': '0',
				'role': 'button',
				'aria-expanded': isExp ? 'true' : 'false',
				'data-dns-key': qKey,
				'style': 'cursor:pointer;' + (!isNew ? 'animation:none;' : '') + (isExp ? 'background:var(--sm-accent-subtle);' : ''),
				'title': 'Нажмите для деталей резолва и активных соединений',
				'click': function() { toggleDnsRow(false); },
				'keydown': function(ev) {
					if ((ev.key === 'Enter' || ev.key === ' ') && ev.target === ev.currentTarget) {
						ev.preventDefault();
						toggleDnsRow(true);
					}
				}
			}, utils.notNull([
				timeEl,
				E('span', { 'class': 'obs-dns-cell obs-dns-cell-status' }, E('span', { 'class': 'obs-rcode ' + rcCls }, q.status || 'FORWARDED')),
				E('span', { 'class': 'obs-dns-cell obs-dns-cell-type' }, q.qtype || 'A'),
				domainCell,
				answerCell,
				upCell,
				E('span', { 'class': 'obs-dns-cell obs-dns-cell-actions' }, [
					E('span', { 'class': 'obs-dns-action-slot' }, proxyBtn),
					E('span', { 'class': 'obs-dns-action-slot' }, directBtn)
				]),
				E('span', { 'class': 'obs-dns-cell obs-dns-cell-client' }, clientNode),
				E('span', { 'class': 'obs-dns-cell obs-dns-cell-latency', 'title': durInfo.title }, durInfo.text)
			]));

			var detailEl = isExp ? buildDnsDetailEl(q, snap, activeIps, dstats, proxyInfo, rep) : null;
			return {
				qKey: qKey,
				rowEl: rowEl,
				timeEl: timeEl,
				domEl: domEl,
				repPillEl: repPillEl,
				repCount: rep,
				detailEl: detailEl
			};
		}

		function updateDnsPagerEl(pager, shownLen, totalFiltered, totalAll, cap) {
			if (!pager) return;
			var infoEl = pager.querySelector('#sm-dns-pager-info');
			if (infoEl) {
				infoEl.textContent = 'Показано ' + shownLen + ' из ' + totalFiltered + (totalAll !== totalFiltered ? (' (всего в буфере: ' + totalAll + ')') : '');
			}
			var btnsEl = pager.querySelector('#sm-dns-pager-btns');
			if (btnsEl) {
				var pagerBtns = [];
				if (totalFiltered > shownLen) {
					pagerBtns.push(E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'click': function() {
							ctx.state.dnsDisplayLimit = (ctx.state.dnsDisplayLimit || 200) + 200;
							refreshDnsTableOnly();
						}
					}, '+200'));
					pagerBtns.push(E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'click': function() {
							ctx.state.dnsDisplayLimit = 999999;
							refreshDnsTableOnly();
						}
					}, 'Показать все (' + totalFiltered + ')'));
				} else if (totalFiltered > 200 && cap > 200) {
					pagerBtns.push(E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'click': function() {
							ctx.state.dnsDisplayLimit = 200;
							refreshDnsTableOnly();
						}
					}, 'Свернуть до 200'));
				}
				btnsEl.replaceChildren.apply(btnsEl, pagerBtns);
			}
		}

		function populateDnsStream(streamEl, pager, animateNew) {
			var snap = ctx.state.snapshot || {};
			var allQueries = snap.dns_queries || [];
			var dstats = snap.dns_stats || {};
			var proxyInfo = (snap.topology && snap.topology.proxy) || {};
			var activeIps = {};
			(snap.connections || []).forEach(function(c) {
				if (c.remote_ip) activeIps[c.remote_ip] = true;
				if (c.real_ip) activeIps[c.real_ip] = true;
			});

			var filtered = getDnsFilteredQueries(snap);
			var totalFiltered = filtered.length;
			var cap = ctx.state.dnsDisplayLimit || 200;
			var shown = filtered.slice(0, cap);

			var filterSig = getDnsFilterSig();
			var filtersChanged = (streamEl._smFilterSig !== filterSig);
			var allowAnim = !!(animateNew && !filtersChanged && !streamEl._smEmptyState && streamEl._smHasMountedRows);

			if (!shown.length) {
				var emptyKind = 'filtered';
				var emptyTitle = '';
				var emptyBody = '';
				if (allQueries.length === 0 && !(snap.router && snap.router.dns_log_enabled)) {
					emptyKind = 'disabled';
					emptyTitle = 'Логирование DNS отключено';
					emptyBody = 'Включите «DNS Log» выше, чтобы dnsmasq начал записывать DNS-запросы клиентов.';
				} else if (allQueries.length === 0) {
					emptyKind = 'waiting';
					emptyTitle = 'Ожидание DNS-запросов через dnsmasq';
					emptyBody = 'Клиенты, использующие DoH/DoT или внешний DNS в обход роутера, в эту ленту не попадают.';
				} else {
					emptyTitle = 'Нет DNS записей по фильтру';
					emptyBody = 'По текущим фильтрам и чипам совпадений не найдено.';
				}
				if (!streamEl._smEmptyState || streamEl._smEmptyKind !== emptyKind) {
					streamEl.innerHTML = '';
					streamEl.appendChild(E('div', { 'class': 'obs-alert info' }, [
						E('span', { 'class': 'sev' }, 'INFO'),
						E('div', {}, [
							E('div', { 'style': 'font-weight:600;' }, emptyTitle),
							E('div', { 'style': 'font-size:var(--obs-text-sm);color:var(--obs-text3);' }, emptyBody)
						])
					]));
					streamEl._smEmptyState = true;
					streamEl._smEmptyKind = emptyKind;
					streamEl._smRowMap = {};
					streamEl._smHasMountedRows = false;
				}
				streamEl._smFilterSig = filterSig;
				updateDnsPagerEl(pager, 0, totalFiltered, allQueries.length, cap);
				return;
			}

			if (streamEl._smEmptyState || filtersChanged) {
				streamEl.innerHTML = '';
				streamEl._smEmptyState = false;
				streamEl._smEmptyKind = null;
				streamEl._smRowMap = {};
				allowAnim = false;
			}

			var prevMap = streamEl._smRowMap || {};
			var newMap = {};
			var usedKeys = {};
			var desiredNodes = [];

			shown.forEach(function(q) {
				var baseKey = getDnsQueryKey(q);
				var seenN = usedKeys[baseKey] || 0;
				usedKeys[baseKey] = seenN + 1;
				var qKey = seenN > 0 ? (baseKey + '#' + seenN) : baseKey;
				var isExp = !!ctx.state.dnsExpandedKeys[qKey];
				var rep = Number(q.repeat_count) || 1;

				var entry = prevMap[qKey];
				if (entry) {
					entry.rowEl.classList.remove('is-new');
					entry.rowEl.className = 'row obs-dns-row obs-dns-stream-grid' + (q.status === 'BLOCKED' ? ' blocked' : '');
					entry.rowEl.style.animation = 'none';
					entry.rowEl.setAttribute('aria-expanded', isExp ? 'true' : 'false');
					entry.rowEl.style.background = isExp ? 'var(--sm-accent-subtle)' : '';
					if (rep !== entry.repCount) {
						entry.repCount = rep;
						if (entry.timeEl) entry.timeEl.textContent = fmtDnsTime(q);
						if (entry.repPillEl) {
							entry.repPillEl.textContent = '×' + rep;
							entry.repPillEl.title = 'Повторов: ' + rep;
							entry.repPillEl.style.display = rep > 1 ? '' : 'none';
						}
					}
					if (isExp) {
						if (!entry.detailEl)
							entry.detailEl = buildDnsDetailEl(q, snap, activeIps, dstats, proxyInfo, rep);
					} else {
						entry.detailEl = null;
					}
					newMap[qKey] = entry;
				} else {
					entry = createDnsRowEntry(q, qKey, snap, activeIps, dstats, proxyInfo, allowAnim, isExp);
					newMap[qKey] = entry;
				}
				desiredNodes.push(entry.rowEl);
				if (entry.detailEl) desiredNodes.push(entry.detailEl);
			});

			for (var ki = 0; ki < desiredNodes.length; ki++)
				desiredNodes[ki]._smKeep = true;
			var existingChildren = [];
			var rawCh = streamEl.children || [];
			for (var ci = 0; ci < rawCh.length; ci++)
				existingChildren.push(rawCh[ci]);
			for (var ri = existingChildren.length - 1; ri >= 0; ri--) {
				var ch = existingChildren[ri];
				if (!ch._smKeep) streamEl.removeChild(ch);
			}
			for (var di = 0; di < desiredNodes.length; di++) {
				var target = desiredNodes[di];
				target._smKeep = false;
				var atSlot = (streamEl.children && streamEl.children[di]) || null;
				if (atSlot !== target)
					streamEl.insertBefore(target, atSlot);
			}

			streamEl._smRowMap = newMap;
			streamEl._smFilterSig = filterSig;
			streamEl._smHasMountedRows = true;
			updateDnsPagerEl(pager, shown.length, totalFiltered, allQueries.length, cap);
		}

		function buildRouterUpstreamStrip(snap) {
			if (!ctx.state.dnsShowRouterUpstream) return null;
			var dstats = (snap && snap.dns_stats) || {};
			var cfgUps = Array.isArray(dstats.configured_upstreams) ? dstats.configured_upstreams : [];
			var observedUps = Array.isArray(dstats.upstreams) ? dstats.upstreams : [];
			var routerDnsConns = ((snap && snap.connections) || []).filter(function(c) { return c && c.is_router_dns; });

			var cfgRow = E('div', { 'class': 'obs-dns-upstream-row' }, [
				E('span', { 'class': 'obs-dns-upstream-lbl' }, 'Настроенные DNS-серверы: ')
			].concat(cfgUps.length ? cfgUps.map(function(srv) {
				return E('span', { 'class': 'obs-pill dim obs-mono', 'title': 'Настроенный upstream DNS-сервер маршрутизатора' }, srv);
			}) : [E('span', { 'style': 'color:var(--obs-text3);' }, dstats.active_upstream || 'системный резолвер / DHCP WAN')]));

			var obsRow = E('div', { 'class': 'obs-dns-upstream-row' }, [
				E('span', { 'class': 'obs-dns-upstream-lbl' }, 'Пересылки dnsmasq → сервер: ')
			].concat(observedUps.length ? observedUps.slice(0, 8).map(function(u) {
				var srv = (u && u.server) ? String(u.server) : '';
				var lbl = (u && u.label) ? String(u.label) : srv;
				var cnt = (u && u.count != null) ? Number(u.count) : 0;
				var active = ctx.state.dnsSearch && ctx.state.dnsSearch.toLowerCase() === srv.toLowerCase();
				return E('button', {
					'type': 'button',
					'class': 'obs-chip obs-mono',
					'style': 'padding:2px 8px;font-size:var(--obs-text-2xs);',
					'aria-pressed': active ? 'true' : 'false',
					'title': 'Фильтровать поток по upstream-серверу ' + lbl,
					'click': function() {
						ctx.state.dnsSearch = active ? '' : srv;
						var sIn = document.getElementById('sm-dns-search');
						if (sIn) sIn.value = ctx.state.dnsSearch;
						ctx.state.dnsDisplayLimit = 200;
						refreshDnsTableOnly();
					}
				}, lbl + ' · ' + cnt);
			}) : [E('span', { 'style': 'color:var(--obs-text3);' }, 'пока нет пересылок (ответы идут из кэша или лог пуст)')]));

			var rFlowsRow = E('div', { 'class': 'obs-dns-upstream-row' }, [
				E('span', { 'class': 'obs-dns-upstream-lbl' }, 'Соединения роутера → DNS (conntrack): '),
				routerDnsConns.length ? E('div', { 'class': 'obs-dns-rflows' }, routerDnsConns.slice(0, 10).map(function(c) {
					var pr = String(c.proto || 'udp').toUpperCase();
					var port = Number(c.remote_port || c.dport || 0);
					var tag = port === 853 ? (pr === 'UDP' ? 'DoQ/853' : 'DoT/853') : (port === 443 ? (pr === 'UDP' ? 'DoH3/443' : 'DoH/443') : (pr + '/' + port));
					var tgt = (c.domain ? (c.domain + ' (' + c.remote_ip + ')') : c.remote_ip);
					var dev = c.egress_dev ? (' · ' + c.egress_dev) : '';
					var bytes = (Number(c.rx_bytes) || 0) + (Number(c.tx_bytes) || 0);
					return E('span', {
						'class': 'obs-dns-rflow-card',
						'title': 'Исходящее соединение роутера к внешнему DNS-серверу (' + tag + ')'
					}, [
						E('span', { 'class': 'obs-pill info', 'style': 'padding:0 5px;font-size:var(--obs-text-2xs);' }, tag),
						E('span', {}, utils.middleTruncate(tgt, 34) + dev),
						bytes > 0 ? E('span', { 'style': 'color:var(--obs-text3);' }, utils.fmtBytes(bytes)) : null
					]);
				})) : E('span', { 'style': 'color:var(--obs-text3);' }, 'нет активных L4-сессий к внешним DNS-серверам в данный момент')
			]);

			return E('div', { 'class': 'obs-dns-upstream-strip' }, [cfgRow, obsRow, rFlowsRow]);
		}

		function buildDnsStreamContent() {
			ensureDnsStreamStyles();
			var showUpCol = !!ctx.state.dnsShowRouterUpstream;
			var streamHeader = E('div', {
				'class': 'obs-dns-stream-grid obs-dns-stream-head',
				'role': 'row'
			}, utils.notNull([
				E('span', { 'role': 'columnheader' }, 'Время'),
				E('span', { 'role': 'columnheader', 'class': 'obs-dns-head-center' }, 'Статус'),
				E('span', { 'role': 'columnheader', 'class': 'obs-dns-head-center' }, 'Тип'),
				E('span', { 'role': 'columnheader' }, 'Домен'),
				E('span', { 'role': 'columnheader' }, 'Ответ / IP'),
				showUpCol ? E('span', { 'role': 'columnheader' }, 'Upstream (Роутер → DNS)') : null,
				E('span', { 'role': 'columnheader', 'class': 'obs-dns-head-center' }, 'Действия'),
				E('span', { 'role': 'columnheader' }, 'Клиент'),
				E('span', { 'role': 'columnheader', 'class': 'obs-dns-head-right' }, 'Задержка')
			]));
			var streamEl = E('div', {
				'class': 'obs-stream obs-dns-list',
				'id': 'sm-dns-stream',
				'style': 'flex:1 1 auto;min-height:360px;max-height:680px;overflow-y:auto;'
			});

			streamEl.addEventListener('mouseenter', function() {
				ctx.state.dnsHoverPaused = true;
				syncDnsPauseBadge();
			});
			streamEl.addEventListener('mouseleave', function() {
				ctx.state.dnsHoverPaused = false;
				syncDnsPauseBadge();
				if (!isDnsPaused() && ctx.state.dnsNeedsRefreshOnResume) {
					ctx.state.dnsNeedsRefreshOnResume = false;
					updateDnsInPlace();
				}
			});
			streamEl.addEventListener('scroll', function() {
				ctx.state.dnsScrollTop = streamEl.scrollTop;
				var wasScrollPaused = ctx.state.dnsScrollPaused;
				ctx.state.dnsScrollPaused = streamEl.scrollTop > 0;
				syncDnsPauseBadge();
				if (wasScrollPaused && !ctx.state.dnsScrollPaused && !isDnsPaused() && ctx.state.dnsNeedsRefreshOnResume) {
					ctx.state.dnsNeedsRefreshOnResume = false;
					updateDnsInPlace();
				}
			});

			var pager = E('div', {
				'id': 'sm-dns-pager',
				'style': 'flex:0 0 auto;margin-top:auto;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:8px 14px;border-top:1px solid var(--obs-line);font-size:var(--obs-text-xs);background:var(--obs-bg2);'
			}, [
				E('span', { 'id': 'sm-dns-pager-info', 'class': 'obs-mono', 'style': 'color:var(--obs-text3);' }, ''),
				E('div', { 'id': 'sm-dns-pager-btns', 'style': 'display:flex;gap:6px;align-items:center;' })
			]);

			populateDnsStream(streamEl, pager, false);

			var streamScroll = E('div', { 'class': 'obs-dns-stream-scroll' }, [streamHeader, streamEl]);

			if (ctx.state.dnsScrollTop > 0) {
				setTimeout(function() {
					if (streamEl.isConnected) streamEl.scrollTop = ctx.state.dnsScrollTop;
				}, 0);
			}

			return E('div', { 'style': 'display:flex;flex-direction:column;flex:1 1 auto;min-height:0;' }, [streamScroll, pager]);
		}

		function buildDnsTableBody() {
			return buildDnsStreamContent();
		}

		function buildDnsSidePanels(snap) {
			var allQ = (snap && snap.dns_queries) || [];
			var nonNoiseQ = allQ.filter(function(q) { return !q.is_local_noise; });
			var ds = (snap && snap.dns_stats) || {};

			var topDoms = ((snap && snap.top_domains) || []).slice(0, 8);
			if (!topDoms.length && nonNoiseQ.length) {
				var domCounts = {};
				nonNoiseQ.forEach(function(q) {
					if (q.domain) domCounts[q.domain] = (domCounts[q.domain] || 0) + (Number(q.repeat_count) || 1);
				});
				topDoms = Object.keys(domCounts).map(function(d) { return { domain: d, count: domCounts[d] }; })
					.sort(function(a, b) { return b.count - a.count; }).slice(0, 8);
			}
			var maxDom = topDoms.length ? Math.max(1, topDoms[0].count) : 1;

			var topDomainsCard = E('div', { 'class': 'obs-panel' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					E('span', { 'class': 'obs-label' }, [
						'Топ доменов · ',
						E('span', { 'data-fixed-range': '1', 'style': 'font-family:var(--obs-sans);font-variant-numeric:tabular-nums;color:var(--obs-mint);' }, 'live')
					]),
					E('div', { 'class': 'right' }, [E('span', { 'class': 'obs-pill dim' }, String(topDoms.length))])
				]),
				E('div', { 'class': 'obs-panel-body', 'id': 'obs-dns-top' }, topDoms.length ? topDoms.map(function(d) {
					var active = ctx.state.filterDomain === d.domain;
					return E('div', {
						'class': 'obs-bar-row',
						'style': 'cursor:pointer;border-radius:4px;padding:6px 4px;' + (active ? 'background:var(--sm-accent-subtle);' : ''),
						'title': 'Фильтровать по домену ' + d.domain,
						'click': function() { ctx.setDomainFilter(d.domain); }
					}, [
						E('span', { 'class': 'bl', 'style': 'flex:0 0 150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' }, d.domain),
						E('span', { 'class': 'bt' }, E('span', { 'class': 'bf', 'style': 'width:' + Math.max(3, Math.round((d.count / maxDom) * 100)) + '%;background:var(--obs-cyan);' })),
						E('span', { 'class': 'bv', 'style': 'flex:0 0 56px;' }, fmtInt(d.count))
					]);
				}) : [E('div', { 'style': 'color:var(--obs-text3);font-size:var(--obs-text-sm);' }, 'Пока нет запросов')])
			]);

			var topBlkErr = (ds.top_blocked_errors && ds.top_blocked_errors.length) ? ds.top_blocked_errors.slice(0, 6) : (function() {
				var byBe = {};
				nonNoiseQ.forEach(function(q) {
					var st = q.status;
					if (st === 'BLOCKED' || st === 'NXDOMAIN' || st === 'SERVFAIL' || st === 'REFUSED' || st === 'TIMEOUT') {
						var key = (q.domain || '') + '|' + st;
						if (!byBe[key]) byBe[key] = { domain: q.domain, status: st, count: 0 };
						byBe[key].count += (Number(q.repeat_count) || 1);
					}
				});
				return Object.keys(byBe).map(function(k) { return byBe[k]; })
					.sort(function(a, b) { return b.count - a.count; }).slice(0, 6);
			})();
			var maxBe = topBlkErr.length ? Math.max(1, topBlkErr[0].count) : 1;

			var qtypeMap = {};
			nonNoiseQ.forEach(function(q) {
				var qt = q.qtype || 'A';
				qtypeMap[qt] = (qtypeMap[qt] || 0) + (Number(q.repeat_count) || 1);
			});
			var topTypes = Object.keys(qtypeMap).map(function(t) { return { qtype: t, count: qtypeMap[t] }; })
				.sort(function(a, b) { return b.count - a.count; }).slice(0, 5);
			var maxQt = topTypes.length ? Math.max(1, topTypes[0].count) : 1;

			var blkItems = topBlkErr.map(function(item) {
				var active = (ctx.state.filterDomain === item.domain && ctx.state.dnsStatusFilter === item.status);
				var col = item.status === 'BLOCKED' ? 'var(--obs-red)' : 'var(--obs-amber)';
				return E('div', {
					'class': 'obs-bar-row',
					'style': 'cursor:pointer;border-radius:4px;padding:6px 4px;' + (active ? 'background:var(--sm-accent-subtle);' : ''),
					'title': 'Фильтровать по ' + item.domain + ' (' + item.status + ')',
					'click': function() {
						if (active) {
							ctx.state.filterDomain = null;
							ctx.state.dnsStatusFilter = 'ALL';
						} else {
							ctx.state.filterDomain = item.domain;
							ctx.state.dnsStatusFilter = item.status || 'ALL';
						}
						ctx.state.dnsDisplayLimit = 200;
						ctx.renderTab();
					}
				}, [
					E('span', { 'class': 'bl', 'style': 'flex:0 0 130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' }, item.domain),
					E('span', { 'class': 'obs-rcode ' + getDnsRcodeClass(item.status), 'style': 'margin-right:4px;' }, item.status),
					E('span', { 'class': 'bt' }, E('span', { 'class': 'bf', 'style': 'width:' + Math.max(3, Math.round((item.count / maxBe) * 100)) + '%;background:' + col + ';' })),
					E('span', { 'class': 'bv', 'style': 'flex:0 0 42px;' }, fmtInt(item.count))
				]);
			});

			var typeRows = topTypes.map(function(t) {
				var activeT = ctx.state.dnsTypeFilter === t.qtype;
				return E('div', {
					'class': 'obs-bar-row',
					'style': 'cursor:pointer;border-radius:4px;padding:6px 4px;' + (activeT ? 'background:var(--sm-accent-subtle);' : ''),
					'title': 'Фильтровать тип ' + t.qtype,
					'click': function() {
						ctx.state.dnsTypeFilter = (ctx.state.dnsTypeFilter === t.qtype) ? 'ALL' : t.qtype;
						ctx.state.dnsDisplayLimit = 200;
						refreshDnsTableOnly();
					}
				}, [
					E('span', { 'class': 'bl', 'style': 'flex:0 0 64px;' }, t.qtype),
					E('span', { 'class': 'bt' }, E('span', { 'class': 'bf', 'style': 'width:' + Math.max(3, Math.round((t.count / maxQt) * 100)) + '%;background:var(--obs-mint);' })),
					E('span', { 'class': 'bv', 'style': 'flex:0 0 52px;' }, fmtInt(t.count))
				]);
			});

			var blockedAndTypesBody = [];
			if (blkItems.length) {
				blockedAndTypesBody = blockedAndTypesBody.concat(blkItems);
			} else {
				blockedAndTypesBody.push(E('div', { 'style': 'color:var(--obs-text3);font-size:var(--obs-text-sm);margin-bottom:8px;' }, 'Блокировок и ошибок не зафиксировано'));
			}
			if (typeRows.length) {
				blockedAndTypesBody.push(E('div', { 'class': 'obs-label', 'style': 'margin:10px 0 4px;padding-top:8px;border-top:1px solid var(--obs-line);' }, 'Типы запросов'));
				blockedAndTypesBody = blockedAndTypesBody.concat(typeRows);
			}

			var blockedCard = E('div', { 'class': 'obs-panel' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					E('span', { 'class': 'obs-label' }, 'Блокировки по спискам'),
					E('div', { 'class': 'right' }, [
						E('span', { 'class': 'obs-pill ' + (topBlkErr.length ? 'crit' : 'dim') }, String(topBlkErr.length))
					])
				]),
				E('div', { 'class': 'obs-panel-body', 'id': 'obs-dns-blocked' }, blockedAndTypesBody)
			]);

			return [topDomainsCard, blockedCard];
		}

		function buildDnsNoticeContent(r) {
			if (r && r.dns_log_enabled) return null;
			var enableBtn = E('button', {
				'type': 'button',
				'class': 'obs-btn',
				'click': function() {
					enableBtn.disabled = true;
					api.callSetConfig(true, null, null).then(function(res) {
						enableBtn.disabled = false;
						if (ctx.state.snapshot && res && res.status)
							ctx.state.snapshot.router = res.status;
						ui.addNotification(null, E('p', (res && res.message) || 'DNS-логирование включено'), 'info');
						ctx.renderTab();
						ctx.pollOnce();
					}).catch(function(err) {
						enableBtn.disabled = false;
						ui.addNotification(null, E('p', 'Ошибка включения DNS Log: ' + (err && err.message ? err.message : err)), 'danger');
					});
				}
			}, 'Включить DNS Log');
			return E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:14px;overflow:hidden;' }, [
				E('div', { 'class': 'obs-alert warn' }, [
					E('span', { 'class': 'sev' }, 'WARN'),
					E('div', { 'style': 'flex:1;min-width:0;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;' }, [
						E('div', {}, [
							E('div', { 'style': 'font-weight:600;' }, 'Логирование DNS отключено'),
							E('div', { 'style': 'font-size:var(--obs-text-sm);color:var(--obs-text3);' }, 'Логирование DNS-запросов (log-queries) в dnsmasq отключено. Включите его, чтобы видеть запросы и ответы клиентов.')
						]),
						enableBtn
					])
				])
			]);
		}

		function computeDnsMetrics(snap) {
			var allQ = (snap && snap.dns_queries) || [];
			var ds = (snap && snap.dns_stats) || {};
			var sum = (snap && snap.summary) || {};
			var r = (snap && snap.router) || {};
			var nonNoiseFallback = allQ.filter(function(q) { return !q.is_local_noise; });
			var total = ds.total != null ? Number(ds.total) : (sum.dns_queries_total != null ? Number(sum.dns_queries_total) : nonNoiseFallback.length);
			var noiseCnt = ds.noise_count != null ? Number(ds.noise_count) : Math.max(0, allQ.length - nonNoiseFallback.length);
			var qpm;
			if (ds.queries_per_min != null && (Number(ds.queries_per_min) > 0 || total === 0)) {
				qpm = Math.round(Number(ds.queries_per_min));
			} else {
				var nowSec = Date.now() / 1000;
				var latestTs = 0;
				for (var qi = 0; qi < allQ.length; qi++) {
					var qts = Number(allQ[qi].ts);
					if (isFinite(qts) && qts > 0) {
						if (qts > 1e12) qts = qts / 1000;
						if (qts > latestTs) latestTs = qts;
					}
				}
				var refSec = latestTs > 0 ? Math.max(nowSec, latestTs) : nowSec;
				var recent60 = 0;
				for (var qi2 = 0; qi2 < allQ.length; qi2++) {
					var qObj = allQ[qi2];
					if (qObj.is_local_noise) continue;
					var qts2 = Number(qObj.ts);
					if (isFinite(qts2) && qts2 > 0) {
						if (qts2 > 1e12) qts2 = qts2 / 1000;
						if (qts2 >= refSec - 60) recent60++;
					}
				}
				qpm = recent60 > 0 ? recent60 : (ds.queries_per_min != null ? Math.round(Number(ds.queries_per_min)) : total);
			}
			var cached = ds.cached != null ? Number(ds.cached) : (Number(sum.dns_cached) || 0);
			var blocked = ds.blocked != null ? Number(ds.blocked) : 0;
			var nxd = Number(ds.nxdomain) || 0;
			var sf = Number(ds.servfail) || 0;
			var ref = Number(ds.refused) || 0;
			var to = Number(ds.timeout) || 0;
			var errCnt = Math.max(Number(ds.error_count) || 0, nxd + sf + ref + to);
			var ipMapCnt = ds.ip_map_size || sum.ip_dns_map_size || 0;
			var uniqueClients = ds.unique_clients != null ? Number(ds.unique_clients) || 0 : 0;
			if (ipMapCnt <= 0 && uniqueClients <= 0 && allQ.length > 0) {
				var cliSeen = {};
				for (var ci = 0; ci < allQ.length; ci++) {
					var cip = allQ[ci].client_ip || allQ[ci].client;
					if (cip && !cliSeen[cip]) {
						cliSeen[cip] = true;
						uniqueClients++;
					}
				}
			}
			var cachePct = total > 0 ? Math.round((cached / total) * 100) : 0;
			var errPct = total > 0 ? ((errCnt / total) * 100).toFixed(1).replace(/\.0$/, '') : '0';
			var blockPct = total > 0 ? ((blocked / total) * 100).toFixed(1).replace(/\.0$/, '') : '0';

			var rawPrec = ds.dnsmasq_log_precision;
			var dnsmasqPrec = (ds.has_subsec_timing || rawPrec === 'ms' || ds.latency_source === 'syslog' || ds.latency_source === 'syslog_ms')
				? 'ms'
				: ((rawPrec && rawPrec !== 'none') ? rawPrec : (total > 0 ? '1s' : 'none'));
			var medMs = ds.dnsmasq_median_ms != null ? ds.dnsmasq_median_ms : (dnsmasqPrec === 'ms' ? ds.median_duration_ms : null);
			var p95Ms = ds.dnsmasq_p95_ms != null ? ds.dnsmasq_p95_ms : (dnsmasqPrec === 'ms' ? ds.p95_duration_ms : null);
			var probeMs = ds.probe_dns_ms != null ? ds.probe_dns_ms : (ds.probe_rtt_ms != null ? ds.probe_rtt_ms : ds.upstream_rtt_ms);
			var probeTarget = ds.probe_upstream || ds.probe_target || ds.probe_upstream_ip || 'upstream';

			return {
				r: r, ds: ds, total: total, noiseCnt: noiseCnt, qpm: qpm, cached: cached, blocked: blocked,
				nxd: nxd, sf: sf, ref: ref, to: to, errCnt: errCnt, ipMapCnt: ipMapCnt, uniqueClients: uniqueClients,
				cachePct: cachePct, errPct: errPct, blockPct: blockPct,
				dnsmasqPrec: dnsmasqPrec, medMs: medMs, p95Ms: p95Ms, probeMs: probeMs, probeTarget: probeTarget
			};
		}

		function fmtDnsMs(v) {
			if (v == null) return '—';
			var n = Number(v);
			if (!isFinite(n) || n < 0) return '—';
			if (n > 0 && n < 0.05) return '<0.1';
			if (n < 10) return (Math.round(n * 10) / 10).toFixed(1).replace(/\.0$/, '');
			return String(Math.round(n));
		}

		function buildDnsKpiStrip(snap) {
			var m = computeDnsMetrics(snap);
			var rttMain = (m.dnsmasqPrec === 'ms' && m.medMs != null)
				? (fmtDnsMs(m.medMs) + ' мс')
				: (m.probeMs != null ? (fmtDnsMs(m.probeMs) + ' мс') : (m.dnsmasqPrec === '1s' ? 'шаг 1с' : '—'));
			var rttSub = (m.dnsmasqPrec === 'ms' && m.p95Ms != null)
				? ('лог p95: ' + fmtDnsMs(m.p95Ms) + ' мс · ' + m.probeTarget)
				: ('проба ' + m.probeTarget + (m.ds.upstream_ping_ms != null ? (' · ping ' + fmtDnsMs(m.ds.upstream_ping_ms) + ' мс') : ''));

			return E('div', { 'class': 'obs-dns-stats' }, [
				E('div', { 'class': 'obs-kpi magenta' }, [
					E('div', { 'class': 'obs-label' }, 'Запросы (без шума)'),
					E('div', { 'class': 'v' }, fmtInt(m.total)),
					E('div', { 'class': 'd' }, m.qpm + ' запр/мин' + (m.noiseCnt > 0 ? (' · шум: ' + m.noiseCnt) : ''))
				]),
				E('div', { 'class': 'obs-kpi amber' }, [
					E('div', { 'class': 'obs-label' }, 'Заблокировано'),
					E('div', { 'class': 'v' }, fmtInt(m.blocked)),
					E('div', { 'class': 'd' }, m.blockPct + '% от всех · ошибок: ' + m.errCnt + ' (' + m.errPct + '%)')
				]),
				E('div', { 'class': 'obs-kpi cyan' }, [
					E('div', { 'class': 'obs-label' }, m.dnsmasqPrec === 'ms' ? 'Ответ dnsmasq' : 'Проба DNS RTT'),
					E('div', { 'class': 'v' }, rttMain),
					E('div', { 'class': 'd' }, rttSub)
				]),
				E('div', { 'class': 'obs-kpi mint' }, [
					E('div', { 'class': 'obs-label' }, 'Кэш-хит и резолвер'),
					E('div', { 'class': 'v' }, m.cachePct + '%'),
					E('div', { 'class': 'd' }, 'кэш ' + fmtInt(m.cached) + ' · ' + (m.r.dns_log_enabled ? 'dnsmasq активен' : 'лог выкл.') + ' · IP карта: ' + m.ipMapCnt)
				])
			]);
		}

		function buildDnsMetricsAndBypassSection(snap) {
			var ds = (snap && snap.dns_stats) || {};
			var byp = ds.bypass || {};
			var sum = (snap && snap.summary) || {};
			var total = ds.total != null ? ds.total : (sum.dns_queries_total || 0);

			var rawPrec = ds.dnsmasq_log_precision;
			var dnsmasqPrec = (ds.has_subsec_timing || rawPrec === 'ms' || ds.latency_source === 'syslog' || ds.latency_source === 'syslog_ms')
				? 'ms'
				: ((rawPrec && rawPrec !== 'none') ? rawPrec : (total > 0 ? '1s' : 'none'));
			var medMs = ds.dnsmasq_median_ms != null ? ds.dnsmasq_median_ms : (dnsmasqPrec === 'ms' ? ds.median_duration_ms : null);
			var p95Ms = ds.dnsmasq_p95_ms != null ? ds.dnsmasq_p95_ms : (dnsmasqPrec === 'ms' ? ds.p95_duration_ms : null);
			var dnsmasqValStr = (dnsmasqPrec === 'ms' && (medMs != null || p95Ms != null))
				? ('Median ' + (medMs != null ? fmtDnsMs(medMs) : '—') + ' ms · p95 ' + (p95Ms != null ? fmtDnsMs(p95Ms) : '—') + ' ms')
				: (dnsmasqPrec === '1s' ? 'Недостаточная точность лога (шаг 1с)' : 'Нет DNS-записей в логе');
			var dnsmasqNote = (dnsmasqPrec === 'ms')
				? ('Точные мс из лога dnsmasq (' + (ds.dnsmasq_measured_count || ds.syslog_measured_count || 0) + ' отв.).')
				: 'Стандартный syslog OpenWrt пишет время до секунд — ответы <1с не имеют мс (в ленте помечаются как --, ≥2с как ~Xs).';

			var probeMs = ds.probe_dns_ms != null ? ds.probe_dns_ms : (ds.probe_rtt_ms != null ? ds.probe_rtt_ms : ds.upstream_rtt_ms);
			var probeTarget = ds.probe_upstream || ds.probe_target || ds.probe_upstream_ip || 'не определён';
			var isLocalProxy = !!(ds.probe_upstream_is_local_proxy || ds.upstream_is_local);
			var probeValStr = (probeMs != null)
				? (fmtDnsMs(probeMs) + ' ms' + (ds.probe_median_ms != null ? (' (мед. ' + fmtDnsMs(ds.probe_median_ms) + ' ms)') : ''))
				: ((ds.probe_upstream || ds.probe_target) ? 'таймаут / ошибка nslookup' : 'нет цели для проверки');
			var probeSubParts = ['До: ' + probeTarget];
			if (ds.local_rtt_ms != null)
				probeSubParts.push('Лок. dnsmasq (127.0.0.1): ' + fmtDnsMs(ds.local_rtt_ms) + ' ms');
			if (isLocalProxy)
				probeSubParts.push('127.0.0.x — локальный прокси на роутере');

			var pingMs = ds.upstream_ping_ms != null ? ds.upstream_ping_ms : ds.upstream_icmp_rtt_ms;
			var pingTarget = ds.upstream_ping_target || ds.upstream_target;
			var pingValStr = pingTarget
				? (pingMs != null ? (fmtDnsMs(pingMs) + ' ms') : 'нет ICMP-ответа')
				: 'не измеряется';
			var pingSub = pingTarget
				? ('ICMP до ' + pingTarget + ' — вспомогательная метрика задержки до сервера, не является временем DNS-ответа.')
				: (ds.upstream_ping_note || 'Не подмешивается в DNS RTT.');

			var latCard = E('div', { 'class': 'obs-panel' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					E('span', { 'class': 'obs-label' }, 'Раздельные метрики задержки DNS'),
					E('div', { 'class': 'right' }, [E('span', { 'class': 'obs-pill ok' }, 'DNS ≠ Ping')])
				]),
				E('div', { 'class': 'obs-panel-body', 'style': 'display:flex;flex-direction:column;gap:8px;' }, [
					E('div', { 'class': 'obs-kv', 'style': 'flex-direction:column;align-items:stretch;' }, [
						E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:8px;' }, [
							E('strong', { 'style': 'font-size:var(--obs-text-sm);' }, '1. Ответ dnsmasq (из DNS-логов)'),
							E('span', { 'class': 'obs-pill ' + (dnsmasqPrec === 'ms' ? 'ok' : 'dim') }, dnsmasqPrec === 'ms' ? 'Лог · мс' : (dnsmasqPrec === '1s' ? 'Лог · 1с' : 'нет данных'))
						]),
						E('div', { 'class': 'obs-mono', 'style': 'font-size:var(--obs-text-sm);font-weight:700;margin-top:3px;' }, dnsmasqValStr),
						E('div', { 'style': 'font-size:var(--obs-text-xs);color:var(--obs-text3);margin-top:2px;' }, dnsmasqNote)
					]),
					E('div', { 'class': 'obs-kv', 'style': 'flex-direction:column;align-items:stretch;' }, [
						E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:8px;' }, [
							E('strong', { 'style': 'font-size:var(--obs-text-sm);' }, '2. Проверочный DNS-запрос (nslookup)'),
							E('span', { 'class': 'obs-pill ' + (probeMs != null ? 'ok' : 'warn') }, probeTarget)
						]),
						E('div', { 'class': 'obs-mono', 'style': 'font-size:var(--obs-text-sm);font-weight:700;margin-top:3px;color:' + (probeMs != null ? 'var(--obs-cyan)' : 'var(--obs-amber)') + ';' }, probeValStr),
						E('div', { 'style': 'font-size:var(--obs-text-xs);color:var(--obs-text3);margin-top:2px;' }, probeSubParts.join(' · '))
					]),
					E('div', { 'class': 'obs-kv', 'style': 'flex-direction:column;align-items:stretch;' }, [
						E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:8px;' }, [
							E('strong', { 'style': 'font-size:var(--obs-text-sm);' }, '3. Ping до upstream (ICMP, отдельно)'),
							E('span', { 'class': 'obs-pill dim' }, pingTarget || 'скрыт / нет')
						]),
						E('div', { 'class': 'obs-mono', 'style': 'font-size:var(--obs-text-sm);font-weight:700;margin-top:3px;color:' + (pingMs != null ? 'var(--obs-amber)' : 'var(--obs-text3)') + ';' }, pingValStr),
						E('div', { 'style': 'font-size:var(--obs-text-xs);color:var(--obs-text3);margin-top:2px;' }, pingSub)
					])
				])
			]);

			var dnsmasqConns = byp.dnsmasq_matched_conns != null ? byp.dnsmasq_matched_conns : (sum.dns_only_matched_conns || 0);
			var dnsmasqQueriesCnt = (byp.dnsmasq_queries != null && (Number(byp.dnsmasq_queries) > 0 || total === 0))
				? byp.dnsmasq_queries
				: total;
			var dnsmasqCli = (byp.dnsmasq_clients != null && (Number(byp.dnsmasq_clients) > 0 || !ds.unique_clients))
				? byp.dnsmasq_clients
				: (ds.unique_clients || 0);
			var ext53Conns = byp.ext_dns53_conns != null ? byp.ext_dns53_conns : (sum.ext_dns53_conns || 0);
			var ext53Clients = byp.ext_dns53_clients || [];
			var ext53Servers = byp.ext_dns53_servers || sum.ext_dns53_servers || [];
			var dotDohConns = byp.dot_doh_conns != null ? byp.dot_doh_conns : (sum.dot_doh_conns || 0);
			var dot853 = byp.dot_853_conns != null ? byp.dot_853_conns : (sum.dot_853_conns || 0);
			var doh443 = byp.doh_443_conns != null ? byp.doh_443_conns : (sum.doh_443_conns || 0);
			var dohClients = byp.dot_doh_clients || [];
			var dohSuspectCnt = byp.doh_suspect_clients != null ? byp.doh_suspect_clients : (sum.doh_suspect_clients || 0);
			var dohServers = byp.doh_servers || sum.doh_servers || [];

			var ext53Preview = ext53Clients.slice(0, 3).map(function(c) { return (c.hostname || c.ip) + ' (' + c.count + ')'; }).join(', ');
			if (!ext53Preview && ext53Servers.length) ext53Preview = 'серверы: ' + ext53Servers.slice(0, 3).map(function(s) { return s.ip; }).join(', ');
			var dohPreview = dohClients.slice(0, 3).map(function(c) { return (c.hostname || c.ip) + (c.dot_doh_conns > 0 ? (' (' + c.dot_doh_conns + ')') : ' (эвр.)'); }).join(', ');
			if (!dohPreview && dohServers.length) dohPreview = 'серверы: ' + dohServers.slice(0, 3).map(function(s) { return s.ip; }).join(', ');

			var covCard = E('div', { 'class': 'obs-panel' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					E('span', { 'class': 'obs-label' }, 'Покрытие и обход DNS'),
					E('div', { 'class': 'right' }, [
						E('span', { 'class': 'obs-pill ' + ((ext53Conns > 0 || dotDohConns > 0 || dohSuspectCnt > 0) ? 'warn' : 'ok') },
							(ext53Conns > 0 || dotDohConns > 0 || dohSuspectCnt > 0) ? 'Обнаружен обход' : 'Через dnsmasq')
					])
				]),
				E('div', { 'class': 'obs-panel-body', 'style': 'display:flex;flex-direction:column;gap:8px;' }, [
					E('div', { 'class': 'obs-kv', 'style': 'flex-direction:column;align-items:stretch;' }, [
						E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:8px;' }, [
							E('strong', { 'style': 'font-size:var(--obs-text-sm);' }, '1. DNS через dnsmasq'),
							E('span', { 'class': 'obs-pill ok' }, 'имена доменов доступны')
						]),
						E('div', { 'class': 'obs-mono', 'style': 'font-size:var(--obs-text-sm);margin-top:3px;' },
							'Запросов в логе: ' + dnsmasqQueriesCnt + ' · Клиентов: ' + dnsmasqCli + ' · Потоков с DNS-атрибуцией: ' + dnsmasqConns)
					]),
					E('div', { 'class': 'obs-kv', 'style': 'flex-direction:column;align-items:stretch;' }, [
						E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;' }, [
							E('strong', { 'style': 'font-size:var(--obs-text-sm);' }, '2. Внешний DNS :53 (в обход dnsmasq)'),
							E('div', { 'style': 'display:flex;gap:4px;align-items:center;' }, utils.notNull([
								E('span', { 'class': 'obs-pill ' + (ext53Conns > 0 ? 'warn' : 'dim') }, ext53Conns + ' поток(ов)'),
								ext53Conns > 0 ? E('button', {
									'type': 'button',
									'class': 'obs-chip',
									'click': function() {
										ctx.state.connOnlyDoh = false;
										ctx.state.connOnlyDns53 = true;
										ctx.state.ssMode = 'conntrack';
										if (ctx.updateContextBar) ctx.updateContextBar();
										ctx.switchTab('connections');
									}
								}, 'Потоки :53') : null
							]))
						]),
						E('div', { 'style': 'font-size:var(--obs-text-xs);color:var(--obs-text3);margin-top:3px;' },
							ext53Conns > 0
								? ('Клиенты/серверы: ' + (ext53Preview || 'активные потоки на внешний :53'))
								: 'Прямых потоков клиентов на внешний UDP/TCP :53 не обнаружено.')
					]),
					E('div', { 'class': 'obs-kv', 'style': 'flex-direction:column;align-items:stretch;' }, [
						E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;' }, [
							E('strong', { 'style': 'font-size:var(--obs-text-sm);' }, '3. Вероятный DoH / DoT'),
							E('div', { 'style': 'display:flex;gap:4px;align-items:center;' }, utils.notNull([
								E('span', { 'class': 'obs-pill ' + ((dotDohConns > 0 || dohSuspectCnt > 0) ? 'crit' : 'dim') },
									dotDohConns + ' поток(ов) · ' + dohSuspectCnt + ' кл.'),
								(dotDohConns > 0 || dohSuspectCnt > 0) ? E('button', {
									'type': 'button',
									'class': 'obs-chip',
									'click': function() {
										ctx.state.connOnlyDns53 = false;
										ctx.state.connOnlyDoh = true;
										ctx.state.ssMode = 'conntrack';
										if (ctx.updateContextBar) ctx.updateContextBar();
										ctx.switchTab('connections');
									}
								}, 'Потоки DoH/DoT') : null
							]))
						]),
						E('div', { 'style': 'font-size:var(--obs-text-xs);color:var(--obs-text3);margin-top:3px;' },
							(dotDohConns > 0 || dohSuspectCnt > 0)
								? ('DoT :853: ' + dot853 + ' · DoH :443: ' + doh443 + (dohPreview ? (' · ' + dohPreview) : ''))
								: 'Признаков DoT (:853), известных DoH IP/доменов и клиентов без DNS-совпадений не выявлено.')
					])
				])
			]);

			return E('div', {
				'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:14px;margin-bottom:14px;align-items:stretch;'
			}, [latCard, covCard]);
		}

		function buildDnsAnalyticsGrid(snap) {
			var ds = (snap && snap.dns_stats) || {};
			var chartCanvas = E('canvas', { 'id': 'sm-dns-chart-canvas', 'style': 'width:100%;height:100%;display:block;' });
			var chartTip = E('div', {
				'id': 'sm-dns-chart-tip',
				'style': 'position:absolute;pointer-events:none;background:var(--obs-bg2);border:1px solid var(--obs-line2);border-radius:6px;padding:6px 10px;font-size:var(--obs-text-xs);color:var(--obs-text);box-shadow:var(--obs-shadow);z-index:16;display:none;white-space:nowrap;'
			});
			var buckets = (ds.timeline_buckets || []).slice(-24);
			var hasBucketsData = buckets.some(function(b) {
				return b && (Number(b.total) > 0 || Number(b.cached) > 0 || Number(b.resolved) > 0 ||
					Number(b.blocked) > 0 || Number(b.nodata) > 0 || Number(b.error) > 0);
			});
			if (!hasBucketsData && Array.isArray(snap && snap.dns_queries) &&
				snap.dns_queries.some(function(q) { return q && !q.is_local_noise && q.status !== 'LOCAL'; }) &&
				api.buildDnsTimelineBucketsFromQueries) {
				buckets = api.buildDnsTimelineBucketsFromQueries(snap.dns_queries).slice(-24);
			}
			var samples = (ds.latency_samples || []).slice(-24);
			if (!samples.length && (ds.probe_dns_ms != null || ds.probe_rtt_ms != null || ds.upstream_ping_ms != null || ds.upstream_icmp_rtt_ms != null || ds.local_rtt_ms != null)) {
				var nowS = Math.floor(Date.now() / 1000);
				var dNow = new Date(nowS * 1000);
				var pad2 = function(n) { return n < 10 ? ('0' + n) : String(n); };
				var pVal = ds.probe_dns_ms != null ? ds.probe_dns_ms : ds.probe_rtt_ms;
				var gVal = ds.upstream_ping_ms != null ? ds.upstream_ping_ms : ds.upstream_icmp_rtt_ms;
				samples = [{
					ts: nowS,
					time_str: pad2(dNow.getHours()) + ':' + pad2(dNow.getMinutes()) + ':' + pad2(dNow.getSeconds()),
					probe_dns_ms: pVal,
					upstream_ms: pVal,
					upstream_ping_ms: gVal,
					local_ms: ds.local_rtt_ms,
					upstream_is_local_proxy: !!(ds.probe_upstream_is_local_proxy || ds.upstream_is_local)
				}];
			}
			var isTimeline = ctx.state.dnsChartMode !== 'latency';

			chartCanvas.addEventListener('mouseenter', function() { ctx.state.dnsChartHovering = true; });
			chartCanvas.addEventListener('mousemove', function(ev) {
				var rect = chartCanvas.getBoundingClientRect();
				var mx = ev.clientX - rect.left;
				if (isTimeline) {
					if (!buckets.length) return;
					var padL = 42, padR = 12;
					var plotW = Math.max(80, rect.width - padL - padR);
					var slotW = plotW / Math.max(1, buckets.length);
					var idx = Math.max(0, Math.min(buckets.length - 1, Math.floor((mx - padL) / slotW)));
					drawDnsTimelineChart(chartCanvas, buckets, idx);
					var b = buckets[idx];
					chartTip.innerHTML = '<div class="obs-mono" style="font-weight:700;margin-bottom:2px;">' + utils.esc(b.time_str || '') + ' (всего: ' + utils.esc(Number(b.total) || 0) + ' запр.)</div>' +
						'<div class="obs-mono" style="color:var(--obs-cyan);">Cached: ' + utils.esc(Number(b.cached) || 0) + ' запр.</div>' +
						'<div class="obs-mono" style="color:var(--obs-mint);">Resolved: ' + utils.esc(Number(b.resolved) || 0) + ' запр.</div>' +
						'<div class="obs-mono" style="color:var(--obs-text3);">NODATA: ' + utils.esc(Number(b.nodata) || 0) + ' запр.</div>' +
						'<div class="obs-mono" style="color:var(--obs-red);">Blocked: ' + utils.esc(Number(b.blocked) || 0) + ' запр.</div>' +
						'<div class="obs-mono" style="color:var(--obs-amber);">Error: ' + utils.esc(Number(b.error) || 0) + ' запр.</div>';
					chartTip.style.display = 'block';
					chartTip.style.left = Math.min(Math.max(8, mx + 12), Math.max(8, rect.width - 170)) + 'px';
					chartTip.style.top = '10px';
				} else {
					if (!samples.length) return;
					var padL2 = 50, padR2 = 14;
					var plotW2 = Math.max(80, rect.width - padL2 - padR2);
					var rel = Math.max(0, Math.min(1, (mx - padL2) / plotW2));
					var idx2 = Math.max(0, Math.min(samples.length - 1, Math.round(rel * (samples.length - 1))));
					drawDnsLatencyChart(chartCanvas, samples, idx2);
					var pt = samples[idx2];
					var pVal = (pt.probe_dns_ms != null) ? pt.probe_dns_ms : pt.upstream_ms;
					var upLabel = ds.probe_upstream ? (' (' + ds.probe_upstream + ')') : '';
					var isPx = !!(pt.upstream_is_local_proxy || ds.probe_upstream_is_local_proxy);
					var pTxt = (pVal != null && isFinite(Number(pVal))) ? (fmtDnsMs(pVal) + ' ms') : 'ошибка/таймаут';
					var pingTxt = (pt.upstream_ping_ms != null && isFinite(Number(pt.upstream_ping_ms))) ? (fmtDnsMs(pt.upstream_ping_ms) + ' ms') : '';
					var locTxt = (pt.local_ms != null && isFinite(Number(pt.local_ms))) ? (fmtDnsMs(pt.local_ms) + ' ms') : '';
					chartTip.innerHTML = '<div class="obs-mono" style="font-weight:700;margin-bottom:2px;">' + utils.esc(pt.time_str || '') + '</div>' +
						'<div class="obs-mono" style="color:var(--obs-cyan);">Проба DNS' + utils.esc(upLabel) + ': ' + utils.esc(pTxt) + (isPx ? ' (лок. прокси)' : '') + '</div>' +
						(pingTxt ? ('<div class="obs-mono" style="color:var(--obs-amber);">Ping upstream' + (ds.upstream_ping_target ? (' (' + utils.esc(ds.upstream_ping_target) + ')') : '') + ': ' + utils.esc(pingTxt) + '</div>') : '') +
						(locTxt ? ('<div class="obs-mono" style="color:var(--obs-mint);">Лок. dnsmasq (127.0.0.1): ' + utils.esc(locTxt) + '</div>') : '');
					chartTip.style.display = 'block';
					chartTip.style.left = Math.min(Math.max(8, mx + 12), Math.max(8, rect.width - 180)) + 'px';
					chartTip.style.top = '10px';
				}
			});
			chartCanvas.addEventListener('mouseleave', function() {
				ctx.state.dnsChartHovering = false;
				chartTip.style.display = 'none';
				if (isTimeline) drawDnsTimelineChart(chartCanvas, buckets, null);
				else drawDnsLatencyChart(chartCanvas, samples, null);
			});
			if (ctx.charts && ctx.charts.observeCanvasResize) {
				ctx.charts.observeCanvasResize(chartCanvas, function() {
					if (isTimeline) drawDnsTimelineChart(chartCanvas, buckets, null);
					else drawDnsLatencyChart(chartCanvas, samples, null);
				});
			}

			var drawActiveChart = function() {
				if (!chartCanvas.isConnected) return;
				if (isTimeline) drawDnsTimelineChart(chartCanvas, buckets, null);
				else drawDnsLatencyChart(chartCanvas, samples, null);
			};
			var raf = window.requestAnimationFrame || function(fn) { return setTimeout(fn, 0); };
			raf(function() {
				if (!chartCanvas.isConnected) return;
				if (chartCanvas.clientWidth === 0) {
					setTimeout(drawActiveChart, 60);
				} else {
					drawActiveChart();
				}
			});

			var modeChips = [
				E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'aria-pressed': isTimeline ? 'true' : 'false',
					'click': function() {
						if (isTimeline) return;
						ctx.state.dnsChartMode = 'timeline';
						var aWrap = document.getElementById('sm-dns-analytics');
						if (aWrap) {
							aWrap.innerHTML = '';
							aWrap.appendChild(buildDnsAnalyticsGrid(ctx.state.snapshot || {}));
						}
					}
				}, 'Stacked Timeline'),
				E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'aria-pressed': !isTimeline ? 'true' : 'false',
					'click': function() {
						if (!isTimeline) return;
						ctx.state.dnsChartMode = 'latency';
						var aWrap = document.getElementById('sm-dns-analytics');
						if (aWrap) {
							aWrap.innerHTML = '';
							aWrap.appendChild(buildDnsAnalyticsGrid(ctx.state.snapshot || {}));
						}
					}
				}, 'Проба DNS и Ping')
			];

			var latBadgeTxt = isTimeline
				? ((ds.dnsmasq_log_precision === 'ms' || ds.latency_source === 'syslog_ms' || ds.latency_source === 'syslog') ? 'Лог · мс' : 'Лог · 1с')
				: 'Замер · nslookup + ICMP';

			var chartPanel = E('div', { 'class': 'obs-panel' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					E('span', { 'class': 'obs-label' }, isTimeline ? 'DNS запросы по времени (по статусу)' : 'Проверочный DNS и Ping до upstream'),
					E('div', { 'class': 'right' }, [
						E('span', { 'class': 'obs-pill dim' }, latBadgeTxt)
					].concat(modeChips))
				]),
				E('div', { 'style': 'position:relative;width:100%;height:210px;padding:6px 8px;' }, [chartCanvas, chartTip])
			]);

			return E('div', {}, [
				buildDnsMetricsAndBypassSection(snap),
				chartPanel
			]);
		}

		function updateDnsInPlace() {
			var snap = ctx.state.snapshot;
			if (!snap) return;
			var r = snap.router || {};

			var kWrap = document.getElementById('sm-dns-kpi');
			if (kWrap) {
				kWrap.innerHTML = '';
				kWrap.appendChild(buildDnsKpiStrip(snap));
			}
			var nWrap = document.getElementById('sm-dns-notice');
			if (nWrap) {
				nWrap.innerHTML = '';
				var nc = buildDnsNoticeContent(r);
				if (nc) nWrap.appendChild(nc);
			}
			var dBanWrap = document.getElementById('sm-dns-doh-banner');
			if (dBanWrap) {
				dBanWrap.innerHTML = '';
				var db = ctx.buildDohAlertBanner(snap);
				if (db) dBanWrap.appendChild(db);
			}
			var pausedNow = isDnsPaused();
			var aWrap = document.getElementById('sm-dns-analytics');
			if (aWrap && !ctx.state.dnsChartHovering && !pausedNow && ctx.state.dnsShowSummary) {
				aWrap.innerHTML = '';
				aWrap.appendChild(buildDnsAnalyticsGrid(snap));
			}

			var logToggleBtn = document.getElementById('sm-dns-log-toggle');
			if (logToggleBtn) {
				logToggleBtn.setAttribute('aria-pressed', r.dns_log_enabled ? 'true' : 'false');
				logToggleBtn.textContent = r.dns_log_enabled ? 'DNS Log: ВКЛ' : 'DNS Log: ВЫКЛ';
			}

			var dBody = document.getElementById('sm-dns-body');
			if (dBody) {
				if (pausedNow) {
					ctx.state.dnsNeedsRefreshOnResume = true;
					syncDnsPauseBadge();
				} else {
					ctx.state.dnsNeedsRefreshOnResume = false;
					var cWrap = document.getElementById('sm-dns-chips');
					if (cWrap) {
						cWrap.innerHTML = '';
						cWrap.appendChild(buildDnsChipBar(snap));
					}
					var upHost = document.getElementById('sm-dns-upstream-host');
					if (upHost) {
						var upStrip = buildRouterUpstreamStrip(snap);
						upHost.innerHTML = '';
						if (upStrip) upHost.appendChild(upStrip);
					}
					var upBtn = document.getElementById('sm-dns-router-upstream-btn');
					if (upBtn) {
						upBtn.setAttribute('aria-pressed', ctx.state.dnsShowRouterUpstream ? 'true' : 'false');
						upBtn.textContent = ctx.state.dnsShowRouterUpstream ? 'Роутер → DNS: ВКЛ' : 'Роутер → DNS: ВЫКЛ';
					}
					var livePanel = document.getElementById('sm-dns-live-panel');
					var upstreamChanged = false;
					if (livePanel) {
						var wantUp = !!ctx.state.dnsShowRouterUpstream;
						var hadUp = livePanel.classList.contains('show-upstream');
						if (hadUp !== wantUp) {
							livePanel.classList.toggle('show-upstream', wantUp);
							upstreamChanged = true;
						}
					}
					var streamEl = document.getElementById('sm-dns-stream');
					var pagerEl = document.getElementById('sm-dns-pager');
					if (upstreamChanged) {
						var sHost = document.getElementById('sm-dns-stream-host');
						if (sHost) {
							sHost.innerHTML = '';
							sHost.appendChild(buildDnsStreamContent());
						}
					} else if (streamEl && streamEl.isConnected && pagerEl && pagerEl.isConnected) {
						populateDnsStream(streamEl, pagerEl, true);
					} else {
						var sHost = document.getElementById('sm-dns-stream-host');
						if (sHost) {
							sHost.innerHTML = '';
							sHost.appendChild(buildDnsStreamContent());
						} else {
							dBody.innerHTML = '';
							dBody.appendChild(buildDnsStreamContent());
						}
					}
					var sideHost = document.getElementById('sm-dns-side-host');
					if (sideHost) {
						sideHost.innerHTML = '';
						buildDnsSidePanels(snap).forEach(function(el) { sideHost.appendChild(el); });
					}
					syncDnsPauseBadge();
				}
			}
		}

		function buildDnsTab() {
			var snap = ctx.state.snapshot;
			if (!snap) {
				return E('div', { 'class': 'obs-panel' }, [
					E('div', { 'class': 'obs-alert info' }, [
						E('span', { 'class': 'sev' }, 'INFO'),
						E('div', {}, [
							E('div', { 'style': 'font-weight:600;' }, 'Ожидание данных DNS'),
							E('div', { 'style': 'font-size:var(--obs-text-sm);color:var(--obs-text3);' }, 'Получение первого снимка телеметрии от маршрутизатора...')
						])
					])
				]);
			}

			var r = snap.router || {};
			var kpiWrap = E('div', { 'id': 'sm-dns-kpi' }, [buildDnsKpiStrip(snap)]);
			var nc = buildDnsNoticeContent(r);
			var dnsNotice = E('div', { 'id': 'sm-dns-notice' }, nc ? [nc] : []);
			var db = ctx.buildDohAlertBanner(snap);
			var dohBanner = E('div', { 'id': 'sm-dns-doh-banner' }, db ? [db] : []);

			var pauseBadge = E('span', {
				'id': 'sm-dns-pause-badge',
				'class': 'obs-pill obs-pause-pill ok'
			});
			renderDnsPauseBadgeEl(
				pauseBadge,
				isDnsPaused(),
				!!ctx.state.dnsNeedsRefreshOnResume,
				(ctx.state.dnsHoverPaused || ctx.state.dnsScrollPaused)
					? ('Пауза (наведение/скролл)' + (ctx.state.dnsNeedsRefreshOnResume ? ' · есть обновления' : ''))
					: (ctx.state.dnsManualPaused
						? ('Пауза (ручная)' + (ctx.state.dnsNeedsRefreshOnResume ? ' · есть обновления' : ''))
						: 'Live — автообновление активно (наведите или прокрутите список для паузы)')
			);

			var searchInput = E('input', {
				'id': 'sm-dns-search',
				'type': 'search',
				'class': 'obs-inp',
				'placeholder': 'фильтр домена',
				'style': 'width:180px;',
				'value': ctx.state.dnsSearch || '',
				'input': function(ev) {
					ctx.state.dnsSearch = ev.target.value || '';
					ctx.state.dnsDisplayLimit = 200;
					refreshDnsTableOnly();
				}
			});

			var manualPauseBtn = E('button', {
				'id': 'sm-dns-manual-pause-btn',
				'type': 'button',
				'class': 'obs-chip',
				'aria-pressed': ctx.state.dnsManualPaused ? 'true' : 'false',
				'click': function() {
					ctx.state.dnsManualPaused = !ctx.state.dnsManualPaused;
					syncDnsPauseBadge();
					if (!isDnsPaused() && ctx.state.dnsNeedsRefreshOnResume) {
						ctx.state.dnsNeedsRefreshOnResume = false;
						updateDnsInPlace();
					}
				}
			}, ctx.state.dnsManualPaused ? 'возобновить' : 'пауза');

			var dnsLogToggleBtn = E('button', {
				'id': 'sm-dns-log-toggle',
				'type': 'button',
				'class': 'obs-chip',
				'aria-pressed': r.dns_log_enabled ? 'true' : 'false',
				'title': 'Включить/выключить логирование запросов dnsmasq (log-queries)',
				'click': function() {
					var curR = (ctx.state.snapshot && ctx.state.snapshot.router) || r || {};
					var nextLog = !curR.dns_log_enabled;
					dnsLogToggleBtn.disabled = true;
					api.callSetConfig(nextLog, null, null).then(function(res) {
						dnsLogToggleBtn.disabled = false;
						if (ctx.state.snapshot && res && res.status)
							ctx.state.snapshot.router = res.status;
						ui.addNotification(null, E('p', (res && res.message) || (nextLog ? 'DNS-логирование включено' : 'DNS-логирование выключено')), 'info');
						ctx.renderTab();
						ctx.pollOnce();
					}).catch(function(err) {
						dnsLogToggleBtn.disabled = false;
						ui.addNotification(null, E('p', 'Ошибка: ' + (err && err.message ? err.message : err)), 'danger');
					});
				}
			}, r.dns_log_enabled ? 'DNS Log: ВКЛ' : 'DNS Log: ВЫКЛ');

			var clearBtn = ctx.renderConfirmBtn({
				key: 'clear_dns_tab',
				label: 'Очистить кэш',
				btnClass: 'obs-chip danger',
				title: 'Очистить кэш и буфер DNS-журнала',
				onConfirm: function() {
					api.callClearDnsCache().then(function() { ctx.pollOnce(); });
				}
			});

			var routerUpstreamToggleBtn = E('button', {
				'id': 'sm-dns-router-upstream-btn',
				'type': 'button',
				'class': 'obs-chip',
				'aria-pressed': ctx.state.dnsShowRouterUpstream ? 'true' : 'false',
				'title': 'Показывать запросы роутера к настроенному upstream DNS-серверу (столбец Upstream, статистика пересылок и L4-соединения роутера к DNS)',
				'click': function() {
					var nextVal = !ctx.state.dnsShowRouterUpstream;
					if (typeof ctx.setDnsShowRouterUpstream === 'function') {
						ctx.setDnsShowRouterUpstream(nextVal);
					} else {
						ctx.state.dnsShowRouterUpstream = nextVal;
						if (!nextVal) ctx.state.dnsUpstreamOnlyFilter = false;
					}
					routerUpstreamToggleBtn.setAttribute('aria-pressed', ctx.state.dnsShowRouterUpstream ? 'true' : 'false');
					routerUpstreamToggleBtn.textContent = ctx.state.dnsShowRouterUpstream ? 'Роутер → DNS: ВКЛ' : 'Роутер → DNS: ВЫКЛ';
					streamPanel.classList.toggle('show-upstream', !!ctx.state.dnsShowRouterUpstream);
					var upHost = document.getElementById('sm-dns-upstream-host');
					if (upHost) {
						var upStrip = buildRouterUpstreamStrip(ctx.state.snapshot || {});
						upHost.innerHTML = '';
						if (upStrip) upHost.appendChild(upStrip);
					}
					var cWrap2 = document.getElementById('sm-dns-chips');
					if (cWrap2) {
						cWrap2.innerHTML = '';
						cWrap2.appendChild(buildDnsChipBar(ctx.state.snapshot || {}));
					}
					var sHost = document.getElementById('sm-dns-stream-host');
					if (sHost) {
						sHost.innerHTML = '';
						sHost.appendChild(buildDnsStreamContent());
					}
				}
			}, ctx.state.dnsShowRouterUpstream ? 'Роутер → DNS: ВКЛ' : 'Роутер → DNS: ВЫКЛ');

			var chipsWrap = E('div', { 'id': 'sm-dns-chips', 'style': 'flex:0 0 auto;' }, [buildDnsChipBar(snap)]);
			var upStripInit = buildRouterUpstreamStrip(snap);
			var upstreamHost = E('div', { 'id': 'sm-dns-upstream-host', 'style': 'flex:0 0 auto;' }, upStripInit ? [upStripInit] : []);
			var streamHost = E('div', { 'id': 'sm-dns-stream-host', 'style': 'display:flex;flex-direction:column;flex:1 1 auto;min-height:0;' }, [buildDnsStreamContent()]);

			var streamPanel = E('div', { 'id': 'sm-dns-live-panel', 'class': 'obs-panel obs-dns-live-panel' + (ctx.state.dnsShowRouterUpstream ? ' show-upstream' : ''), 'style': 'display:flex;flex-direction:column;width:100%;min-width:0;overflow:hidden;' }, [
				E('div', { 'class': 'obs-panel-head', 'style': 'flex:0 0 auto;' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
						E('span', { 'class': 'obs-label' }, 'Живой поток запросов · dnsmasq'),
						pauseBadge
					]),
					E('div', { 'class': 'right' }, [
						searchInput,
						routerUpstreamToggleBtn,
						manualPauseBtn,
						dnsLogToggleBtn,
						clearBtn
					])
				]),
				chipsWrap,
				upstreamHost,
				streamHost
			]);

			var sideCol = E('div', { 'id': 'sm-dns-side-host', 'class': 'obs-dns-summary-grid' }, buildDnsSidePanels(snap));

			var bodyWrap = E('div', { 'id': 'sm-dns-body' }, [sideCol, streamPanel]);

			var analyticsBody = E('div', {
				'id': 'sm-dns-analytics',
				'class': 'obs-panel-body',
				'style': ctx.state.dnsShowSummary ? '' : 'display:none;'
			}, ctx.state.dnsShowSummary ? [buildDnsAnalyticsGrid(snap)] : []);

			function dnsSummaryToggleChildren(open) {
				return [icons.svg(open ? 'close' : 'expand', { class: 'obs-inline-icon' }), open ? 'Скрыть графики' : 'Показать графики'];
			}

			var summaryToggleBtn = E('button', {
				'type': 'button',
				'class': 'obs-chip'
			}, dnsSummaryToggleChildren(ctx.state.dnsShowSummary));

			var summaryStatusEl = E('span', { 'class': 'obs-pill dim' }, ctx.state.dnsShowSummary ? 'развёрнуто' : 'свёрнуто');

			var summaryPanel = E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:14px;' }, [
				E('div', {
					'class': 'obs-panel-head',
					'style': 'cursor:pointer;user-select:none;',
					'click': function() {
						ctx.state.dnsShowSummary = !ctx.state.dnsShowSummary;
						ctx.persistDnsSummary();
						summaryToggleBtn.replaceChildren.apply(summaryToggleBtn, dnsSummaryToggleChildren(ctx.state.dnsShowSummary));
						summaryStatusEl.textContent = ctx.state.dnsShowSummary ? 'развёрнуто' : 'свёрнуто';
						analyticsBody.style.display = ctx.state.dnsShowSummary ? '' : 'none';
						if (ctx.state.dnsShowSummary) {
							L.dom.content(analyticsBody, buildDnsAnalyticsGrid(ctx.state.snapshot || {}));
						}
					}
				}, [
					E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
						E('span', { 'class': 'obs-label' }, 'Аналитика DNS: таймлайн, RTT проба / Ping и обход DoH/DoT'),
						summaryStatusEl
					]),
					E('div', { 'class': 'right' }, [summaryToggleBtn])
				]),
				analyticsBody
			]);

			setTimeout(syncDnsPauseBadge, 0);
			setTimeout(ensureDnsTrubaLoaded, 0);
			return E('div', {}, utils.notNull([kpiWrap, dnsNotice, dohBanner, bodyWrap, summaryPanel]));
		}

		return {
			getDnsQueryKey: getDnsQueryKey,
			isDnsPaused: isDnsPaused,
			syncDnsPauseBadge: syncDnsPauseBadge,
			getDnsStatusClass: getDnsStatusClass,
			getDnsFilteredQueries: getDnsFilteredQueries,
			drawDnsTimelineChart: drawDnsTimelineChart,
			drawDnsLatencyChart: drawDnsLatencyChart,
			formatDnsDurationCell: formatDnsDurationCell,
			refreshDnsTableOnly: refreshDnsTableOnly,
			buildDnsChipBar: buildDnsChipBar,
			findMatchingDnsConns: findMatchingDnsConns,
			buildDnsTableBody: buildDnsTableBody,
			buildDnsNoticeContent: buildDnsNoticeContent,
			buildDnsKpiStrip: buildDnsKpiStrip,
			buildDnsAnalyticsGrid: buildDnsAnalyticsGrid,
			updateDnsInPlace: updateDnsInPlace,
			buildDnsTab: buildDnsTab
		};
	}
});
