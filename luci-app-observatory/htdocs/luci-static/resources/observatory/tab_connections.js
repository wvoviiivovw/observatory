'use strict';
'require baseclass';
'require ui';
'require observatory.api as api';
'require observatory.utils as utils';
'require observatory.icons as icons';
'require observatory.truba_api as truba_api';

return baseclass.extend({
	create: function(ctx) {
		var _dohBannerCache = null;
		var _acctBannerCache = null;

		function ensureConnTrubaLoaded() {
			if (ctx._trubaConnProbed) return;
			ctx._trubaConnProbed = true;
			truba_api.detectAvailable(false).then(function(avail) {
				ctx.state.trubaAvailable = !!avail;
				if (!avail) return;
				if (!ctx.state.trubaConfig && !ctx.state.trubaConfigLoading) {
					ctx.state.trubaConfigLoading = true;
					truba_api.getConfig().then(function(cfg) {
						ctx.state.trubaConfigLoading = false;
						if (cfg && typeof cfg === 'object' && cfg.ok !== false) {
							ctx.state.trubaConfig = cfg;
							ctx.state.trubaConfigSeq = (Number(ctx.state.trubaConfigSeq) || 0) + 1;
							if (!isConnPaused()) refreshConnectionsBodyInPlace();
						}
					}).catch(function() {
						ctx.state.trubaConfigLoading = false;
					});
				} else if (!isConnPaused()) {
					refreshConnectionsBodyInPlace();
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

		function getDefaultTrubaSection() {
			var cfg = ctx.state.trubaConfig || {};
			var sections = Array.isArray(cfg.sections) ? cfg.sections : [];
			if (!sections.length) return null;
			if (ctx.state.trubaQuickAddSecId) {
				for (var i = 0; i < sections.length; i++) {
					var sid = sections[i].id || sections[i]['.name'];
					if (sid === ctx.state.trubaQuickAddSecId) return sections[i];
				}
			}
			for (var j = 0; j < sections.length; j++) {
				if (sections[j].enabled !== '0' && sections[j].enabled !== false) return sections[j];
			}
			return sections[0];
		}

		function runTrubaQuickAdd(domain, targetType) {
			var cleanDom = String(domain || '').trim().replace(/\.$/, '');
			if (!cleanDom) return;
			var sec = getDefaultTrubaSection();
			var secId = sec ? (sec.id || sec['.name'] || '') : '';
			var secName = sec ? (sec.name || secId) : '';
			if (targetType === 'section' && !secId) {
				ui.addNotification(null, E('p', 'Сначала создайте секцию маршрутизации во вкладке Proxy → Секции и порты'), 'warning');
				ctx.state.proxySubTab = 'sections';
				if (ctx.switchTab) ctx.switchTab('proxy');
				return;
			}
			truba_api.quickAddDomain(cleanDom, targetType, secId).then(function(res) {
				if (res && res.ok === false) {
					ui.addNotification(null, E('p', 'Ошибка truba-proxy: ' + (res.error || '')), 'danger');
					return;
				}
				var msg = targetType === 'direct'
					? ('Домен «' + cleanDom + '» добавлен в Direct (нажмите «Применить» во вкладке Proxy)')
					: ('Домен «' + cleanDom + '» добавлен в секцию «' + secName + '» (нажмите «Применить» во вкладке Proxy)');
				ui.addNotification(null, E('p', msg), 'info');
				truba_api.getConfig().then(function(nc) {
					if (nc && typeof nc === 'object' && nc.ok !== false) {
						ctx.state.trubaConfig = nc;
						ctx.state.trubaConfigSeq = (Number(ctx.state.trubaConfigSeq) || 0) + 1;
					}
				}).catch(function() {});
			}).catch(function(err) {
				ui.addNotification(null, E('p', 'Ошибка quickAddDomain: ' + (err ? err.message : '')), 'danger');
			});
		}

		function buildDohAlertBanner(snap) {
			var clients = (snap && snap.clients) || [];
			var sum = (snap && snap.summary) || {};
			var ext53Clients = clients.filter(function(c) { return (c.ext_dns53_conns || 0) > 0; });
			var suspects = clients.filter(function(c) { return !!c.doh_suspect; });
			var ext53Conns = sum.ext_dns53_conns || 0;
			var dotDohConns = sum.dot_doh_conns || 0;
			if (!suspects.length && !ext53Clients.length && !ext53Conns && !dotDohConns) {
				_dohBannerCache = null;
				return null;
			}

			var fp = [
				ext53Conns,
				dotDohConns,
				ext53Clients.length,
				ext53Clients.slice(0, 6).map(function(c) {
					return c.ip + ':' + (c.hostname || '') + ':' + (c.ext_dns53_conns || 0);
				}).join(','),
				suspects.length,
				suspects.slice(0, 8).map(function(c) {
					return c.ip + ':' + (c.hostname || '') + ':' + (c.dot_doh_conns || 0) + ':' + (c.unmatched_ext_conns || 0);
				}).join(',')
			].join('|');
			if (_dohBannerCache && _dohBannerCache.fp === fp)
				return _dohBannerCache.el;

			var parts = [];
			if (ext53Clients.length || ext53Conns > 0) {
				parts.push(E('div', {}, [
					E('strong', {}, 'Внешний DNS :53 в обход dnsmasq (' + (ext53Clients.length || 1) + ' кл., ' + ext53Conns + ' поток.): '),
					E('span', { 'style': 'color:var(--obs-text3);' }, 'видны клиент и сервер назначения (без имён доменов).')
				]));
			}
			if (suspects.length || dotDohConns > 0) {
				parts.push(E('div', {}, [
					E('strong', {}, 'Вероятный DoH/DoT обход DNS (' + suspects.length + ' кл., ' + dotDohConns + ' поток.): '),
					E('span', { 'style': 'color:var(--obs-text3);' }, 'шифрованный DNS (853/443) или внешние потоки без DNS-ответа dnsmasq; имена доменов недоступны.')
				]));
			}

			var chips = [];
			ext53Clients.slice(0, 6).forEach(function(c) {
				chips.push(E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'title': 'Показать потоки :53 клиента ' + c.ip,
					'click': function() {
						ctx.state.connOnlyDoh = false;
						ctx.state.connOnlyDns53 = true;
						ctx.setClientFilter(c.ip);
					}
				}, (c.hostname || c.ip) + ' · :53 (' + (c.ext_dns53_conns || 0) + ')'));
			});
			suspects.slice(0, 8).forEach(function(c) {
				chips.push(E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'title': 'Фильтровать по клиенту ' + c.ip,
					'click': function() { ctx.setClientFilter(c.ip); }
				}, (c.hostname || c.ip) + ' · DoT/DoH:' + (c.dot_doh_conns || 0) + ' / без DNS:' + (c.unmatched_ext_conns || 0)));
			});

			var el = E('div', { 'class': 'obs-panel obs-global-alert-box', 'style': 'margin-bottom:12px;overflow:hidden;' }, [
				E('div', { 'class': 'obs-alert warn' }, [
					E('span', { 'class': 'sev' }, 'WARN'),
					E('div', { 'style': 'flex:1;min-width:0;display:flex;flex-direction:column;gap:6px;' }, utils.notNull([
						E('div', { 'style': 'font-weight:600;color:var(--obs-text);' }, 'Обнаружен DNS в обход dnsmasq'),
						E('div', { 'style': 'display:flex;flex-direction:column;gap:2px;font-size:var(--obs-text-sm);' }, parts),
						chips.length ? E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;margin-top:2px;' }, chips) : null
					]))
				])
			]);
			if (el && el.dataset) el.dataset.smBannerFp = fp;
			_dohBannerCache = { fp: fp, el: el };
			return el;
		}

		function buildConnAccountingBanner(snap) {
			if (!snap) {
				_acctBannerCache = null;
				return null;
			}
			var r = snap.router || {};
			var s = snap.summary || {};
			var topo = snap.topology || {};
			var notes = [];
			var offloadConns = Number(s.offload_conns) || 0;
			if (r.acct_enabled === false) {
				notes.push('nf_conntrack_acct=0 — ядро не отдаёт байты и скорость для потоков.');
			}
			if (r.flow_offloading || r.flow_offloading_hw || r.any_flow_offloading || offloadConns > 0) {
				notes.push('Активен Flow Offloading (' + (offloadConns > 0 ? (offloadConns + ' потоков OFFLOAD') : 'firewall') + ') — ускоренные соединения могут частично не учитываться в conntrack.');
			}
			if ((Number(s.missing_iface_stats_count) || 0) > 0) {
				notes.push('Отсутствуют счётчики /sys/class/net/*/statistics для: ' + ((s.missing_iface_stats_devs || []).join(', ') || s.missing_iface_stats_count) + '.');
			}
			var proxyOn = !!(topo.proxy && topo.proxy.detected);
			var clashOk = !!(r.clash_status && r.clash_status.reachable);
			var estConns = Number(s.attr_estimate_conns) || 0;
			if (proxyOn && (!clashOk || estConns > 0)) {
				notes.push(!clashOk
					? 'Прокси активен, но Clash API недоступен — атрибуция доменов/прокси выполняется эвристически (метка «оценка»).'
					: ('Для ' + estConns + ' прокси/FakeIP потоков нет прямого совпадения в Clash API (метка «оценка»).'));
			}
			if (!notes.length) {
				_acctBannerCache = null;
				return null;
			}
			var fp = notes.join('\n');
			if (_acctBannerCache && _acctBannerCache.fp === fp)
				return _acctBannerCache.el;

			var el = E('div', { 'class': 'obs-panel obs-global-alert-box', 'style': 'margin-bottom:12px;overflow:hidden;' }, [
				E('div', { 'class': 'obs-alert info' }, [
					E('span', { 'class': 'sev' }, 'INFO'),
					E('div', { 'style': 'flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;' }, [
						E('div', { 'style': 'font-weight:600;color:var(--obs-text);' }, 'Ограничения полноты учёта и атрибуции потоков'),
						E('div', { 'style': 'display:flex;flex-direction:column;gap:2px;font-size:var(--obs-text-sm);color:var(--obs-text2);' },
							notes.map(function(n) { return E('div', {}, '• ' + n); }))
					])
				])
			]);
			if (el && el.dataset) el.dataset.smBannerFp = fp;
			_acctBannerCache = { fp: fp, el: el };
			return el;
		}

		function isConnPaused() {
			return !!(ctx.state.connHoverPaused || ctx.state.connManualPaused);
		}

		var PAUSE_PILL_STYLE = 'display:inline-flex;align-items:center;justify-content:center;gap:4px;min-width:56px;height:22px;padding:0 8px;white-space:nowrap;flex-shrink:0;font-variant-numeric:tabular-nums;';

		function renderPauseBadgeEl(badge, paused, hasQueued, reasonText) {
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

		function syncConnPauseBadge() {
			var badge = document.getElementById('sm-conn-pause-badge');
			var btn = document.getElementById('sm-conn-manual-pause-btn');
			if (badge) {
				var hasQ = !!ctx.state.connNeedsRefreshOnResume;
				if (ctx.state.connManualPaused) {
					renderPauseBadgeEl(badge, true, hasQ, 'Пауза (ручная)' + (hasQ ? ' · есть обновления' : ''));
				} else if (ctx.state.connHoverPaused) {
					renderPauseBadgeEl(badge, true, hasQ, 'Пауза (наведение)' + (hasQ ? ' · есть обновления' : ''));
				} else {
					renderPauseBadgeEl(badge, false, false, 'Live — автообновление активно (наведите на таблицу для паузы)');
				}
			}
			if (btn) {
				btn.textContent = ctx.state.connManualPaused ? 'возобновить' : 'пауза';
				btn.setAttribute('aria-pressed', ctx.state.connManualPaused ? 'true' : 'false');
			}
		}

		function refreshConnectionsBodyInPlace() {
			var bodyEl = document.getElementById('sm-conn-body');
			if (bodyEl) {
				ctx.state.connNeedsRefreshOnResume = false;
				L.dom.content(bodyEl, buildConnectionsTableBody());
				syncConnPauseBadge();
			}
		}

		function matchesLocalConnFilters(c) {
			if (!c) return false;
			var pFlt = ctx.state.connProtoFilter || 'all';
			if (pFlt !== 'all') {
				var cp = String(c.proto || '').toUpperCase();
				if (pFlt === 'OTHER') {
					if (cp === 'TCP' || cp === 'UDP' || cp === 'ICMP' || cp === 'ICMPV6') return false;
				} else if (pFlt === 'ICMP') {
					if (cp !== 'ICMP' && cp !== 'ICMPV6') return false;
				} else if (cp !== pFlt) {
					return false;
				}
			}
			var sFlt = ctx.state.connStateFilter || 'all';
			if (sFlt !== 'all') {
				var cs = String(c.state || '').toUpperCase();
				if (cs !== sFlt) return false;
			}
			var q = String(ctx.state.connSearch || '').trim().toLowerCase();
			if (q) {
				var hay = [
					c.client_name, c.client_ip, c.src, c.dst, c.local_ip, c.remote_ip,
					c.fake_ip, c.real_ip, c.domain, c.service, c.proto, c.state,
					c.proxy_name, c.proxy_chain, c.clash_rule, c.egress_dev, c.process,
					c.sport, c.dport, c.local_port, c.remote_port
				].join(' ').toLowerCase();
				if (hay.indexOf(q) < 0) return false;
			}
			return true;
		}

		function protoColor(proto) {
			var p = String(proto || '').toUpperCase();
			if (p === 'TCP') return 'var(--obs-cyan)';
			if (p === 'UDP') return 'var(--obs-mint)';
			return 'var(--obs-amber)';
		}

		function stateColor(st) {
			var s = String(st || '').toUpperCase();
			if (s === 'ESTABLISHED' || s === 'ASSURED' || s === 'LISTEN') return 'var(--obs-mint)';
			if (s === 'TIME_WAIT') return 'var(--obs-amber)';
			if (s === 'SYN_SENT' || s === 'SYN_RECV') return 'var(--obs-cyan)';
			if (s === 'UNREPLIED') return 'var(--obs-text3)';
			return 'var(--obs-text2)';
		}

		function buildConnectionsTableBody() {
			var snap = ctx.state.snapshot || {};
			var topo = snap.topology || {};
			var ifByName = {};
			(snap.interfaces || []).forEach(function(inf) { if (inf && inf.name) ifByName[inf.name] = inf; });

			var filteredConns = (snap.connections || []).filter(ctx.matchesFilters).filter(matchesLocalConnFilters);
			var hiddenMgmtCount = 0;
			var hiddenUnderlayCount = 0;
			var conns = filteredConns.filter(function(c) {
				if (!ctx.state.connShowMgmt && utils.isManagementConn(c, topo)) { hiddenMgmtCount++; return false; }
				if (!ctx.state.connShowUnderlay && c && c.underlay_for) { hiddenUnderlayCount++; return false; }
				return true;
			});

			var sockets = (snap.local_sockets || []).filter(ctx.matchesFilters).filter(matchesLocalConnFilters);
			var dohClientMap = {};
			var clientsByIp = {};
			(snap.clients || []).forEach(function(cl) {
				if (cl && cl.ip) clientsByIp[cl.ip] = cl;
				if (cl && cl.doh_suspect && cl.ip) dohClientMap[cl.ip] = cl;
			});

			var footStyle = 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:8px 14px;border-top:1px solid var(--obs-line);font-size:var(--obs-text-xs);background:var(--obs-bg2);';

			if (ctx.state.ssMode === 'sockets') {
				var sockTotal = sockets.length;
				var sockFilterState = ctx.state.connSockState || 'ALL';
				var sockList = sockets.filter(function(s) {
					var stUp = String(s.state || '').toUpperCase();
					var isListen = (s.is_listen === true) || stUp === 'LISTEN';
					if (sockFilterState === 'LISTEN') return isListen;
					if (sockFilterState === 'ESTAB') return !isListen && stUp.indexOf('ESTAB') !== -1;
					return true;
				});
				var sockPills = [
					{ id: 'ALL', lbl: 'Все (' + sockTotal + ')' },
					{ id: 'LISTEN', lbl: 'LISTEN' },
					{ id: 'ESTAB', lbl: 'ESTAB' }
				].map(function(sp) {
					return E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'aria-pressed': sockFilterState === sp.id ? 'true' : 'false',
						'click': function() {
							ctx.state.connSockState = sp.id;
							refreshConnectionsBodyInPlace();
						}
					}, sp.lbl);
				});
				var shownSockets = sockList.slice(0, ctx.state.connLimit || 200);
				var sockFoot = sockList.length > 0 ? E('div', { 'style': footStyle }, [
					E('span', { 'class': 'obs-mono', 'style': 'color:var(--obs-text3);' }, 'Показано ' + shownSockets.length + ' из ' + sockList.length + ' сокетов'),
					E('div', { 'style': 'display:flex;gap:6px;flex-wrap:wrap;' }, utils.notNull([
						sockList.length > shownSockets.length ? E('button', {
							'type': 'button',
							'class': 'obs-chip',
							'click': function() { ctx.state.connLimit = (ctx.state.connLimit || 200) + 200; refreshConnectionsBodyInPlace(); }
						}, '+200') : null,
						sockList.length > shownSockets.length ? E('button', {
							'type': 'button',
							'class': 'obs-chip',
							'click': function() { ctx.state.connLimit = sockList.length; refreshConnectionsBodyInPlace(); }
						}, 'Показать все (' + sockList.length + ')') : null,
						(ctx.state.connLimit > 200 && sockList.length > 200) ? E('button', {
							'type': 'button',
							'class': 'obs-chip',
							'click': function() { ctx.state.connLimit = 200; refreshConnectionsBodyInPlace(); }
						}, 'Свернуть до 200') : null
					]))
				]) : null;

				return E('div', {}, utils.notNull([
					E('div', { 'style': 'display:flex;align-items:center;gap:8px;padding:8px 14px;border-bottom:1px solid var(--obs-line);background:var(--obs-bg2);flex-wrap:wrap;' }, [
						E('span', { 'class': 'obs-label' }, 'Состояние сокета:'),
						E('div', { 'style': 'display:flex;gap:6px;flex-wrap:wrap;', 'role': 'group', 'aria-label': 'Фильтр состояния сокета' }, sockPills)
					]),
					E('div', { 'style': 'overflow-x:auto;' }, [
						E('table', { 'class': 'obs-tbl obs-tbl-fixed', 'style': 'table-layout:fixed;width:100%;min-width:820px;' }, [
							E('colgroup', {}, [
								E('col', { 'style': 'width:14%;' }),
								E('col', { 'style': 'width:18%;' }),
								E('col', { 'style': 'width:20%;' }),
								E('col', { 'style': 'width:27%;' }),
								E('col', { 'style': 'width:11%;' }),
								E('col', { 'style': 'width:10%;' })
							]),
							E('thead', {}, E('tr', {}, [
								E('th', {}, 'Прот. / Статус'),
								E('th', {}, 'Процесс (PID)'),
								E('th', {}, 'Локальный адрес'),
								E('th', {}, 'Удалённый узел'),
								E('th', { 'class': 'num', 'style': 'font-variant-numeric:tabular-nums;' }, 'Очереди (R/S)'),
								E('th', {}, 'Действия')
							])),
							E('tbody', {}, shownSockets.length ? shownSockets.map(function(s) {
								var stUp = String(s.state || '').toUpperCase();
								var isListen = (s.is_listen === true) || stUp === 'LISTEN';
								var remIp = String(s.remote_ip || '');
								var canKillSock = !isListen && String(s.proto || '').toLowerCase() === 'tcp' &&
									remIp && remIp !== '*' && remIp !== '0.0.0.0' && remIp !== '::' && remIp !== '[::]';
								var sockKey = 'kill_sock_' + s.proto + '_' + s.local_ip + ':' + s.local_port + '_' + remIp + ':' + s.remote_port;
								var warnTxt = canKillSock ? utils.getKillSafetyWarning({
									proto: s.proto,
									src: s.local_ip,
									sport: s.local_port,
									dst: remIp,
									dport: s.remote_port
								}, topo) : '';
								var procText = s.process ? (s.process + (s.pid ? ' [' + s.pid + ']' : '')) : 'kernel';
								var locAddr = (s.local_ip || '—') + ':' + (s.local_port != null ? s.local_port : '—');
								var remAddr = (remIp || '—') + ':' + (s.remote_port != null ? s.remote_port : '—') + (s.service ? (' · ' + s.service) : '');
								return E('tr', {}, [
									E('td', { 'style': 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' }, [
										E('span', { 'style': 'font-weight:600;color:' + protoColor(s.proto) }, String(s.proto || 'ip').toUpperCase()),
										' ',
										E('span', { 'style': 'color:' + stateColor(s.state) }, s.state || '—')
									]),
									E('td', { 'class': 'h', 'style': 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', 'title': procText }, procText),
									E('td', { 'style': 'font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', 'title': locAddr }, locAddr),
									E('td', { 'style': 'overflow:hidden;' }, utils.notNull([
										s.domain ? E('div', { 'class': 'h', 'style': 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', 'title': s.domain }, s.domain) : null,
										E('div', { 'style': 'color:var(--obs-text3);font-size:var(--obs-text-xs);font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', 'title': remAddr }, remAddr)
									])),
									E('td', { 'class': 'num', 'style': 'font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;' }, (s.recv_q != null ? s.recv_q : 0) + ' / ' + (s.send_q != null ? s.send_q : 0)),
									E('td', { 'style': 'white-space:nowrap;' }, canKillSock ? ctx.renderConfirmBtn({
										key: sockKey,
										label: 'Kill',
										btnClass: 'obs-chip danger',
										title: 'Закрыть TCP-сокет через ss -K',
										warnText: warnTxt,
										onConfirm: function() {
											api.callKillConnection(s.proto, s.local_ip, s.local_port, remIp, s.remote_port).then(function(res) {
												ui.addNotification(null, E('p', (res && res.message) || 'Готово'), (res && res.ok) ? 'info' : 'warning');
												ctx.pollOnce();
											}).catch(function(err) {
												ui.addNotification(null, E('p', 'Ошибка: ' + err.message), 'danger');
											});
										}
									}) : E('span', { 'style': 'color:var(--obs-text3);font-size:var(--obs-text-xs);' }, '—'))
								]);
							}) : [E('tr', {}, E('td', { 'colspan': '6', 'style': 'padding:20px;text-align:center;color:var(--obs-text3);' }, 'Сокеты по выбранному фильтру состояния или поиску не найдены'))])
						])
					]),
					sockFoot
				]));
			}

			if (ctx.state.ssMode === 'by_domain' || ctx.state.ssMode === 'by_client') {
				var grp = {};
				conns.forEach(function(c) {
					var key = ctx.state.ssMode === 'by_domain' ? (c.domain || c.remote_ip) : ((c.client_name || c.client_ip) + ' (' + c.client_ip + ')');
					if (!grp[key]) grp[key] = { key: key, clientIp: c.client_ip, clientName: c.client_name, domain: c.domain || c.remote_ip, count: 0, dohCount: 0, rx_bps: 0, tx_bps: 0, rx_bytes: 0, tx_bytes: 0 };
					grp[key].count++;
					if (utils.isDoHOrDoTConn(c)) grp[key].dohCount++;
					grp[key].rx_bps += (Number(c.rx_bps) || 0);
					grp[key].tx_bps += (Number(c.tx_bps) || 0);
					grp[key].rx_bytes += (Number(c.rx_bytes) || 0);
					grp[key].tx_bytes += (Number(c.tx_bytes) || 0);
				});
				var bySort = ctx.state.connBySort || { col: 'bps', dir: 'desc' };
				var byDirMul = bySort.dir === 'asc' ? 1 : -1;
				var glist = Object.keys(grp).map(function(k) { return grp[k]; }).sort(function(a, b) {
					if (bySort.col === 'key') return byDirMul * String(a.key).localeCompare(String(b.key));
					if (bySort.col === 'count') return byDirMul * (a.count - b.count);
					if (bySort.col === 'bytes') return byDirMul * ((a.rx_bytes + a.tx_bytes) - (b.rx_bytes + b.tx_bytes));
					return byDirMul * ((a.rx_bps + a.tx_bps) - (b.rx_bps + b.tx_bps));
				});

				function bySortTh(col, label, extraCls) {
					var arrow = bySort.col === col ? (bySort.dir === 'desc' ? ' ▼' : ' ▲') : '';
					return E('th', {
						'class': extraCls || '',
						'style': 'cursor:pointer;user-select:none;' + (bySort.col === col ? 'color:var(--obs-cyan);' : ''),
						'click': function() {
							if (bySort.col === col) bySort.dir = (bySort.dir === 'desc' ? 'asc' : 'desc');
							else { bySort.col = col; bySort.dir = col === 'key' ? 'asc' : 'desc'; }
							ctx.state.connBySort = bySort;
							refreshConnectionsBodyInPlace();
						}
					}, label + arrow);
				}

				var byTargetLbl = ctx.state.ssMode === 'by_domain' ? 'Домен / Хост' : 'Клиент';
				return E('div', { 'style': 'overflow-x:auto;' }, [
					E('table', { 'class': 'obs-tbl obs-tbl-fixed', 'style': 'table-layout:fixed;width:100%;min-width:820px;' }, [
						E('colgroup', {}, [
							E('col', { 'style': 'width:35%;' }),
							E('col', { 'style': 'width:9%;' }),
							E('col', { 'style': 'width:23%;' }),
							E('col', { 'style': 'width:19%;' }),
							E('col', { 'style': 'width:14%;' })
						]),
						E('thead', {}, E('tr', {}, [
							bySortTh('key', byTargetLbl),
							bySortTh('count', 'Потоков', 'num'),
							bySortTh('bps', 'Скорость ↓ RX / ↑ TX', 'num'),
							bySortTh('bytes', 'Объём за сессию', 'num'),
							E('th', {}, 'Действия')
						])),
						E('tbody', {}, glist.length ? glist.map(function(g) {
							var dc = (ctx.state.ssMode === 'by_client') ? dohClientMap[g.clientIp] : null;
							var clRowObj = (ctx.state.ssMode === 'by_client' && g.clientIp) ? clientsByIp[g.clientIp] : null;
							var clAttrQ = clRowObj ? utils.getClientAttrQualityMeta(clRowObj, ctx.state.snapshot) : null;
							var clAttrTxt = clAttrQ ? (clAttrQ.quality === 'estimate' ? 'Оценка' : clAttrQ.label) : '';
							var isDohDom = (ctx.state.ssMode === 'by_domain') && (g.dohCount > 0 || utils.isDoHDomain(g.domain) || !!utils.KNOWN_DOH_IPS[g.domain]);
							return E('tr', {}, [
								E('td', { 'class': 'h', 'style': 'overflow:hidden;' }, [
									E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;overflow:hidden;' }, utils.notNull([
										E('span', {
											'style': 'cursor:pointer;color:var(--obs-cyan);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%;',
											'title': g.key,
											'click': function() {
												if (ctx.state.ssMode === 'by_domain') {
													ctx.openEntityDrawer('domain', g.domain, g.domain, { domain: g.domain });
												} else {
													var clObj = clientsByIp[g.clientIp] || { ip: g.clientIp, hostname: g.clientName };
													ctx.openEntityDrawer('client', g.clientIp, g.clientName || g.clientIp, clObj);
												}
											}
										}, g.key),
										dc ? E('span', { 'class': 'obs-pill warn' }, 'DoH/DoT') : null,
										clAttrQ ? E('span', { 'class': 'obs-pill ' + (clAttrQ.quality === 'clash_api' ? 'violet' : (clAttrQ.quality === 'estimate' ? 'warn' : 'dim')) }, clAttrTxt) : null,
										isDohDom ? E('span', { 'class': 'obs-pill warn' }, 'DoH/DoT') : null
									]))
								]),
								E('td', { 'class': 'num', 'style': 'font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;' }, String(g.count)),
								E('td', { 'class': 'num', 'style': 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums;' }, [
									E('span', { 'style': 'color:var(--obs-cyan);' }, '↓ ' + utils.fmtBitsSpeed(g.rx_bps)),
									' · ',
									E('span', { 'style': 'color:var(--obs-mint);' }, '↑ ' + utils.fmtBitsSpeed(g.tx_bps))
								]),
								E('td', { 'class': 'num', 'style': 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums;' }, '↓ ' + utils.fmtBytes(g.rx_bytes) + ' · ↑ ' + utils.fmtBytes(g.tx_bytes)),
								E('td', { 'style': 'white-space:nowrap;' }, E('div', { 'style': 'display:flex;gap:5px;flex-wrap:nowrap;' }, utils.notNull([
									E('button', {
										'type': 'button',
										'class': 'obs-chip',
										'click': function() {
											if (ctx.state.ssMode === 'by_domain') ctx.setDomainFilter(g.domain);
											else ctx.setClientFilter(g.clientIp);
										}
									}, 'Потоки'),
									ctx.state.ssMode === 'by_domain' ? E('button', {
										'type': 'button',
										'class': 'obs-chip danger',
										'aria-pressed': 'true',
										'click': function() { ctx.prefillBlockDomain(g.domain, 'all'); }
									}, 'Блок') : null,
									(ctx.state.ssMode === 'by_domain' && truba_api.isAvailableCached() && isValidRoutableDomain(g.domain)) ? E('button', {
										'type': 'button',
										'class': 'obs-chip',
										'title': 'Добавить ' + g.domain + ' в секцию проксирования truba-proxy',
										'click': function() { runTrubaQuickAdd(g.domain, 'section'); }
									}, '+ Прокси') : null,
									(ctx.state.ssMode === 'by_domain' && truba_api.isAvailableCached() && isValidRoutableDomain(g.domain)) ? E('button', {
										'type': 'button',
										'class': 'obs-chip',
										'title': 'Добавить ' + g.domain + ' в исключения (Direct) truba-proxy',
										'click': function() { runTrubaQuickAdd(g.domain, 'direct'); }
									}, '+ Direct') : null
								])))
							]);
						}) : [E('tr', {}, E('td', { 'colspan': '5', 'style': 'padding:20px;text-align:center;color:var(--obs-text3);' }, 'Активных соединений по текущему фильтру не найдено'))])
					])
				]);
			}

			var list = conns.slice();
			list.sort(function(a, b) {
				var d = ctx.state.sortDir;
				if (ctx.state.sortBy === 'speed') return d * ((a.rx_bps + a.tx_bps) - (b.rx_bps + b.tx_bps));
				if (ctx.state.sortBy === 'bytes') return d * ((a.rx_bytes + a.tx_bytes) - (b.rx_bytes + b.tx_bytes));
				if (ctx.state.sortBy === 'ttl') return d * (a.ttl - b.ttl);
				if (ctx.state.sortBy === 'client') return d * String(a.client_name || '').localeCompare(String(b.client_name || ''));
				if (ctx.state.sortBy === 'domain') return d * String(a.domain || a.remote_ip || '').localeCompare(String(b.domain || b.remote_ip || ''));
				return 0;
			});

			function sortTh(key, label, extraCls) {
				var arrow = ctx.state.sortBy === key ? (ctx.state.sortDir < 0 ? ' ▼' : ' ▲') : '';
				return E('th', {
					'class': extraCls || '',
					'style': 'cursor:pointer;user-select:none;' + (ctx.state.sortBy === key ? 'color:var(--obs-cyan);' : ''),
					'click': function() {
						if (ctx.state.sortBy === key) ctx.state.sortDir *= -1;
						else { ctx.state.sortBy = key; ctx.state.sortDir = -1; }
						refreshConnectionsBodyInPlace();
					}
				}, label + arrow);
			}

			var shownConns = list.slice(0, ctx.state.connLimit || 200);
			var hiddenNotes = [];
			if (hiddenMgmtCount > 0) hiddenNotes.push(hiddenMgmtCount + ' UI HTTP');
			if (hiddenUnderlayCount > 0) hiddenNotes.push(hiddenUnderlayCount + ' Underlay');

			var ctBodyRows = [];
			if (!shownConns.length) {
				ctBodyRows.push(E('tr', {}, E('td', { 'colspan': '7', 'style': 'text-align:center;color:var(--obs-text3);padding:22px;' },
					hiddenNotes.length ? ('По текущим фильтрам пусто (скрыто служебных потоков: ' + hiddenNotes.join(', ') + ').') : 'под фильтр ничего не попало')));
			} else {
				shownConns.forEach(function(c) {
					var rowKey = utils.getConnRowKey(c);
					var isExp = !!(ctx.state.connExpanded && ctx.state.connExpanded[rowKey]);
					var dc = dohClientMap[c.client_ip];
					var isDns53Flow = utils.isExtDns53Conn(c);
					var isDohFlow = utils.isDoHOrDoTConn(c);
					var isUnmatchedSuspect = (!c.domain && Number(c.remote_port) === 443 && !!dc);
					var isMgmt = utils.isManagementConn(c, topo);
					var isLoc = utils.isLocalEgressConn(c, topo, ifByName) || c.egress_dev === 'br-lan';
					var ulTag = c.underlay_for ? E('span', { 'class': 'obs-pill violet', 'title': 'Underlay-трафик туннеля ' + c.underlay_for }, 'underlay: ' + c.underlay_for) : null;
					var mgmtTag = isMgmt ? E('span', { 'class': 'obs-pill dim' }, 'UI HTTP') : null;
					var locTag = (!isMgmt && isLoc) ? E('span', { 'class': 'obs-pill dim' }, 'local') : null;
					var ipInfo = utils.formatConnIpInfo(c);
					var proxyTag = c.via_proxy ? E('span', {
						'class': 'obs-pill violet',
						'title': 'Через прокси ' + (c.proxy_name || 'Proxy') + (c.proxy_chain ? (' (' + c.proxy_chain + ')') : '')
					}, 'via ' + (c.proxy_name || 'Proxy') + (c.proxy_chain ? (' → ' + c.proxy_chain) : '')) : null;
					var fakeIpTag = ipInfo.isFake ? E('span', {
						'class': 'obs-pill info',
						'title': 'FakeIP отображён в реальный адрес: ' + ipInfo.displayIp
					}, 'FakeIP' + (ipInfo.realIp ? (' → ' + ipInfo.realIp) : '')) : null;
					var clObj = clientsByIp[c.client_ip];
					var anomalyTag = (clObj && clObj.subnet_anomaly) ? E('span', { 'class': 'obs-pill warn', 'title': clObj.anomaly_reason || 'IP вне подсети br-lan' }, [icons.svg('alert', { class: 'obs-inline-icon' }), 'Вне подсети']) : null;
					var attrMeta = utils.getConnAttrMeta(c);
					var attrTone = attrMeta ? (attrMeta.cls === 'clash' ? 'violet' : (attrMeta.cls === 'dns' ? 'ok' : 'dim')) : 'dim';
					var attrTag = attrMeta ? E('span', {
						'class': 'obs-pill ' + attrTone,
						'title': attrMeta.title + ' · Источник: ' + (attrMeta.quality === 'estimate' ? 'Оценка (эвристика)' : attrMeta.qualityLabel)
					}, attrMeta.label) : null;
					var offloadTag = c.offload ? E('span', { 'class': 'obs-pill info', 'title': 'Аппаратный/программный offload ядра: ' + String(c.offload) }, 'OFFLOAD') : null;
					var natTag = (c.nat_type && c.nat_type !== 'none' && c.nat_type !== 'direct') ? E('span', { 'class': 'obs-pill warn', 'title': 'NAT: ' + c.nat_type }, 'NAT:' + String(c.nat_type).toUpperCase()) : null;
					var protoName = String(c.proto || 'ip').toUpperCase();

					function toggleConnRow(restoreFocus) {
						ctx.state.connExpanded[rowKey] = !ctx.state.connExpanded[rowKey];
						refreshConnectionsBodyInPlace();
						if (restoreFocus) {
							var cBody = document.getElementById('sm-conn-body');
							if (cBody) {
								var targetRow = Array.prototype.find.call(
									cBody.querySelectorAll('tr[data-conn-key]'),
									function(el) { return el.getAttribute('data-conn-key') === rowKey; }
								);
								if (targetRow && targetRow.focus) targetRow.focus({ preventScroll: true });
							}
						}
					}

					ctBodyRows.push(E('tr', {
						'tabindex': '0',
						'role': 'button',
						'aria-expanded': isExp ? 'true' : 'false',
						'data-conn-key': rowKey,
						'style': 'cursor:pointer;' + (isExp ? 'background:var(--sm-accent-subtle);' : ''),
						'title': 'Нажмите, чтобы раскрыть детали ядра и атрибуции',
						'click': function() { toggleConnRow(false); },
						'keydown': function(ev) {
							if ((ev.key === 'Enter' || ev.key === ' ') && ev.target === ev.currentTarget) {
								ev.preventDefault();
								toggleConnRow(true);
							}
						}
					}, [
						E('td', { 'style': 'font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:' + protoColor(protoName) }, [
							E('span', { 'style': 'margin-right:4px;color:var(--obs-text3);' }, icons.svg(isExp ? 'close' : 'expand', { class: 'obs-inline-icon' })),
							protoName
						]),
						E('td', { 'class': 'h', 'style': 'overflow:hidden;' }, [
							E('div', { 'style': 'display:flex;align-items:center;gap:5px;flex-wrap:wrap;min-width:0;overflow:hidden;' }, utils.notNull([
								E('span', {
									'style': 'cursor:pointer;color:var(--obs-cyan);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%;',
									'title': c.client_name || c.client_ip || '',
									'click': function(ev) {
										ev.stopPropagation();
										ctx.openEntityDrawer('client', c.client_ip, c.client_name || c.client_ip, clObj || { ip: c.client_ip, hostname: c.client_name });
									}
								}, c.client_name || c.client_ip || '—'),
								mgmtTag,
								locTag,
								anomalyTag,
								(clObj && (clObj.ext_dns53_conns || 0) > 0) ? E('span', { 'class': 'obs-pill warn' }, 'DNS :53') : null,
								dc ? E('span', { 'class': 'obs-pill warn' }, 'DoH/DoT') : null
							])),
							E('div', { 'style': 'font-size:var(--obs-text-xs);font-weight:400;color:var(--obs-text3);font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' }, (c.src || c.client_ip || '—') + ':' + (c.sport != null ? c.sport : '—'))
						]),
						E('td', { 'style': 'overflow:hidden;' }, [
							E('div', { 'style': 'display:flex;align-items:center;gap:5px;flex-wrap:wrap;min-width:0;overflow:hidden;' }, utils.notNull([
								c.domain
									? E('span', {
										'class': 'h',
										'style': 'cursor:pointer;color:var(--obs-cyan);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%;',
										'title': c.domain,
										'click': function(ev) {
											ev.stopPropagation();
											ctx.openEntityDrawer('domain', c.domain, c.domain, { domain: c.domain });
										}
									}, c.domain)
									: E('span', { 'class': 'h', 'style': 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%;' }, ipInfo.displayIp || c.remote_ip || '—'),
								attrTag,
								proxyTag,
								fakeIpTag,
								ulTag,
								isDns53Flow ? E('span', { 'class': 'obs-pill warn' }, 'Внешний DNS :53')
									: (isDohFlow ? E('span', { 'class': 'obs-pill warn' }, Number(c.remote_port) === 853 ? 'DoT :853' : 'DoH :443')
									: (isUnmatchedSuspect ? E('span', { 'class': 'obs-pill warn' }, 'без DNS') : null))
							])),
							E('div', { 'style': 'font-size:var(--obs-text-xs);color:var(--obs-text3);font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' },
								(ipInfo.displayIp || c.remote_ip || '—') + ':' + (c.remote_port != null ? c.remote_port : '—') + ' · ' + (c.service || protoName) + ((c.dns_cname || c.cname) ? ' ↪ ' + (c.dns_cname || c.cname) : '') + (c.egress_dev && c.egress_dev !== 'br-lan' ? (' · via ' + c.egress_dev) : ''))
						]),
						E('td', { 'style': 'overflow:hidden;' }, [
							E('div', { 'style': 'display:flex;gap:4px;flex-wrap:wrap;align-items:center;min-width:0;overflow:hidden;' }, utils.notNull([
								E('span', { 'style': 'font-weight:600;color:' + stateColor(c.state) }, c.state || '—'),
								offloadTag,
								natTag
							])),
							E('div', { 'style': 'font-size:var(--obs-text-2xs);color:var(--obs-text3);font-variant-numeric:tabular-nums;white-space:nowrap;' }, 'TTL ' + (c.ttl != null ? c.ttl : 0) + 'с')
						]),
						E('td', { 'class': 'num', 'style': 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums;' }, [
							E('div', { 'style': 'color:var(--obs-cyan);white-space:nowrap;' }, '↓ ' + utils.fmtBitsSpeed(c.rx_bps)),
							E('div', { 'style': 'font-size:var(--obs-text-xs);color:var(--obs-mint);white-space:nowrap;' }, '↑ ' + utils.fmtBitsSpeed(c.tx_bps))
						]),
						E('td', { 'class': 'num', 'style': 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums;' }, [
							E('div', { 'style': 'white-space:nowrap;' }, '↓ ' + utils.fmtBytes(c.rx_bytes)),
							E('div', { 'style': 'font-size:var(--obs-text-xs);color:var(--obs-text3);white-space:nowrap;' }, '↑ ' + utils.fmtBytes(c.tx_bytes))
						]),
						E('td', {
							'style': 'white-space:nowrap;',
							'click': function(ev) { ev.stopPropagation(); }
						}, E('div', { 'style': 'display:inline-flex;gap:4px;flex-wrap:nowrap;align-items:center;' }, utils.notNull([
							ctx.renderConfirmBtn({
								key: 'kill_ct_' + rowKey,
								label: 'Kill',
								btnClass: 'obs-chip danger',
								title: 'Сбросить поток conntrack',
								warnText: utils.getKillSafetyWarning(c, topo),
								onConfirm: function() {
									api.callKillConnection(c.proto, c.src, c.sport, c.dst, c.dport).then(function(res) {
										ui.addNotification(null, E('p', (res && res.message) || 'Готово'), (res && res.ok) ? 'info' : 'warning');
										ctx.pollOnce();
									}).catch(function(err) {
										ui.addNotification(null, E('p', 'Ошибка: ' + err.message), 'danger');
									});
								}
							}),
							c.domain ? E('button', {
								'type': 'button',
								'class': 'obs-chip',
								'click': function() { ctx.state.filterDomain = c.domain; ctx.switchTab('dns'); }
							}, 'DNS') : null,
							(truba_api.isAvailableCached() && isValidRoutableDomain(c.domain)) ? E('button', {
								'type': 'button',
								'class': 'obs-chip',
								'style': 'padding:2px 6px;font-size:var(--obs-text-2xs);',
								'title': 'Добавить ' + c.domain + ' в секцию проксирования truba-proxy',
								'click': function() { runTrubaQuickAdd(c.domain, 'section'); }
							}, '+ Прокси') : null,
							(truba_api.isAvailableCached() && isValidRoutableDomain(c.domain)) ? E('button', {
								'type': 'button',
								'class': 'obs-chip',
								'style': 'padding:2px 6px;font-size:var(--obs-text-2xs);',
								'title': 'Добавить ' + c.domain + ' в исключения (Direct) truba-proxy',
								'click': function() { runTrubaQuickAdd(c.domain, 'direct'); }
							}, '+ Direct') : null
						])))
					]));

					if (isExp) {
						var origTuple = (c.src || c.client_ip || '—') + ':' + (c.sport != null ? c.sport : '—') + ' → ' + (c.dst || c.remote_ip || '—') + ':' + (c.dport != null ? c.dport : '—');
						var replyTuple = (c.reply_src || c.dst || c.remote_ip || '—') + ':' + (c.reply_sport != null ? c.reply_sport : (c.dport != null ? c.dport : '—')) +
							' → ' + (c.reply_dst || c.src || '—') + ':' + (c.reply_dport != null ? c.reply_dport : (c.sport != null ? c.sport : '—'));
						var cnameVal = c.dns_cname || c.cname || '';
						var attrChain = [
							ipInfo.isFake ? ('FakeIP ' + c.remote_ip + ' → ' + ipInfo.displayIp) : null,
							'Домен: ' + (c.domain || '—') + (cnameVal ? (' (CNAME: ' + cnameVal + ')') : ''),
							c.clash_rule ? ('Правило: ' + c.clash_rule) : null,
							(c.clash_node || c.proxy_name) ? ('Узел: ' + (c.clash_node || c.proxy_name)) : null
						].filter(Boolean).join(' → ');

						ctBodyRows.push(E('tr', {}, [
							E('td', { 'colspan': '7', 'style': 'background:var(--obs-bg2);padding:10px 14px;white-space:normal;' }, [
								E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;' }, [
									E('div', {}, [
										E('div', { 'class': 'obs-label', 'style': 'margin-bottom:4px;' }, 'Кортежи Conntrack (Original / Reply)'),
										E('div', { 'class': 'obs-mono', 'style': 'font-size:var(--obs-text-xs);' }, 'Orig: ' + origTuple),
										E('div', { 'class': 'obs-mono', 'style': 'font-size:var(--obs-text-xs);' }, 'Reply: ' + replyTuple),
										E('div', { 'class': 'obs-mono', 'style': 'font-size:var(--obs-text-xs);color:var(--obs-text3);' }, 'NAT: ' + (c.nat_type || '—') + ' · Egress: ' + (c.egress_dev || '—'))
									]),
									E('div', {}, [
										E('div', { 'class': 'obs-label', 'style': 'margin-bottom:4px;' }, 'Состояние ядра & Атрибуция L7'),
										E('div', { 'class': 'obs-mono', 'style': 'font-size:var(--obs-text-xs);' },
											'Offload: ' + (c.offload ? String(c.offload) : 'Нет') + ' · Mark: ' + (c.mark != null ? String(c.mark) : '—') + ' · TTL: ' + (c.timeout_sec != null ? c.timeout_sec : (c.ttl || 0)) + 's'),
										E('div', { 'class': 'obs-mono', 'style': 'font-size:var(--obs-text-xs);margin-top:2px;' }, attrChain || 'Нет данных атрибуции'),
										E('div', { 'style': 'display:flex;gap:5px;flex-wrap:wrap;margin-top:6px;' }, utils.notNull([
											E('button', {
												'type': 'button',
												'class': 'obs-chip',
												'click': function() { ctx.openEntityDrawer('client', c.client_ip, c.client_name || c.client_ip, clObj || { ip: c.client_ip, hostname: c.client_name }); }
											}, 'Инспектор клиента'),
											c.domain ? E('button', {
												'type': 'button',
												'class': 'obs-chip',
												'click': function() { ctx.openEntityDrawer('domain', c.domain, c.domain, { domain: c.domain }); }
											}, 'Инспектор домена') : null,
											c.domain ? E('button', {
												'type': 'button',
												'class': 'obs-chip danger',
												'aria-pressed': 'true',
												'click': function() { ctx.prefillBlockDomain(c.domain, 'all'); }
											}, 'Заблокировать домен') : null,
											c.domain ? E('button', {
												'type': 'button',
												'class': 'obs-chip',
												'click': function() { ctx.state.filterDomain = c.domain; ctx.switchTab('dns'); }
											}, 'DNS') : null,
											(truba_api.isAvailableCached() && isValidRoutableDomain(c.domain)) ? E('button', {
												'type': 'button',
												'class': 'obs-chip',
												'click': function() { runTrubaQuickAdd(c.domain, 'section'); }
											}, '+ Прокси') : null,
											(truba_api.isAvailableCached() && isValidRoutableDomain(c.domain)) ? E('button', {
												'type': 'button',
												'class': 'obs-chip',
												'click': function() { runTrubaQuickAdd(c.domain, 'direct'); }
											}, '+ Direct') : null
										]))
									])
								])
							])
						]));
					}
				});
			}

			var ctFoot = (list.length > 0 || hiddenNotes.length > 0) ? E('div', { 'style': footStyle }, [
				E('span', { 'class': 'obs-mono', 'style': 'color:var(--obs-text3);' },
					'Показано ' + shownConns.length + ' из ' + list.length + ' соединений' +
					(hiddenNotes.length ? (' · скрыто: ' + hiddenNotes.join(', ')) : '')),
				E('div', { 'style': 'display:flex;gap:6px;flex-wrap:wrap;' }, utils.notNull([
					list.length > shownConns.length ? E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'click': function() { ctx.state.connLimit = (ctx.state.connLimit || 200) + 200; refreshConnectionsBodyInPlace(); }
					}, '+200') : null,
					list.length > shownConns.length ? E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'click': function() { ctx.state.connLimit = list.length; refreshConnectionsBodyInPlace(); }
					}, 'Показать все (' + list.length + ')') : null,
					(ctx.state.connLimit > 200 && list.length > 200) ? E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'click': function() { ctx.state.connLimit = 200; refreshConnectionsBodyInPlace(); }
					}, 'Свернуть до 200') : null
				]))
			]) : null;

			return E('div', {}, utils.notNull([
				E('div', { 'style': 'overflow-x:auto;' }, [
					E('table', { 'class': 'obs-tbl obs-tbl-fixed', 'id': 'conns-tbl', 'style': 'table-layout:fixed;width:100%;min-width:920px;' }, [
						E('colgroup', {}, [
							E('col', { 'style': 'width:7%;' }),
							E('col', { 'style': 'width:21%;' }),
							E('col', { 'style': 'width:31%;' }),
							E('col', { 'style': 'width:13%;' }),
							E('col', { 'style': 'width:10%;' }),
							E('col', { 'style': 'width:9%;' }),
							E('col', { 'style': 'width:9%;' })
						]),
						E('thead', {}, E('tr', {}, [
							E('th', {}, 'Прот.'),
							sortTh('client', 'Источник'),
							sortTh('domain', 'Назначение'),
							sortTh('ttl', 'Состояние'),
							sortTh('speed', 'Скорость', 'num'),
							sortTh('bytes', 'Байты', 'num'),
							E('th', {}, 'Действия')
						])),
						E('tbody', {}, ctBodyRows)
					])
				]),
				ctFoot
			]));
		}

		function buildConnectionsTab() {
			setTimeout(ensureConnTrubaLoaded, 0);
			if (!ctx.state.snapshot) {
				return E('div', { 'class': 'obs-panel' }, [
					E('div', { 'class': 'obs-alert info' }, [
						E('span', { 'class': 'sev' }, 'INFO'),
						E('div', {}, [
							E('div', { 'style': 'font-weight:600;' }, 'Ожидание данных о соединениях'),
							E('div', { 'style': 'color:var(--obs-text3);font-size:var(--obs-text-sm);' }, 'Получение первого снимка активных потоков (conntrack) и локальных сокетов (ss)...')
						])
					])
				]);
			}

			var modeBtns = [
				{ id: 'conntrack', lbl: 'Conntrack' },
				{ id: 'sockets', lbl: 'Сокеты (ss)' },
				{ id: 'by_domain', lbl: 'По доменам' },
				{ id: 'by_client', lbl: 'По клиентам' }
			].map(function(m) {
				return E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'aria-pressed': ctx.state.ssMode === m.id ? 'true' : 'false',
					'click': function() { ctx.state.ssMode = m.id; ctx.renderTab(); }
				}, m.lbl);
			});

			var pauseBadge = E('span', {
				'id': 'sm-conn-pause-badge',
				'class': 'obs-pill obs-pause-pill ok'
			});
			renderPauseBadgeEl(
				pauseBadge,
				isConnPaused(),
				!!ctx.state.connNeedsRefreshOnResume,
				ctx.state.connManualPaused
					? ('Пауза (ручная)' + (ctx.state.connNeedsRefreshOnResume ? ' · есть обновления' : ''))
					: (ctx.state.connHoverPaused
						? ('Пауза (наведение)' + (ctx.state.connNeedsRefreshOnResume ? ' · есть обновления' : ''))
						: 'Live — автообновление активно (наведите на таблицу для паузы)')
			);

			var manualPauseBtn = E('button', {
				'id': 'sm-conn-manual-pause-btn',
				'type': 'button',
				'class': 'obs-chip',
				'aria-pressed': ctx.state.connManualPaused ? 'true' : 'false',
				'title': 'Зафиксировать таблицу соединений на паузе',
				'click': function() {
					ctx.state.connManualPaused = !ctx.state.connManualPaused;
					syncConnPauseBadge();
					if (!isConnPaused() && ctx.state.connNeedsRefreshOnResume) refreshConnectionsBodyInPlace();
				}
			}, ctx.state.connManualPaused ? 'возобновить' : 'пауза');

			var protoSelect = E('select', {
				'id': 'sm-conn-proto',
				'class': 'obs-inp',
				'change': function(ev) {
					ctx.state.connProtoFilter = ev.target.value;
					refreshConnectionsBodyInPlace();
				}
			}, [
				{ v: 'all', l: 'все протоколы' },
				{ v: 'TCP', l: 'TCP' },
				{ v: 'UDP', l: 'UDP' },
				{ v: 'ICMP', l: 'ICMP' },
				{ v: 'OTHER', l: 'Другие' }
			].map(function(o) {
				var opt = E('option', { 'value': o.v }, o.l);
				if ((ctx.state.connProtoFilter || 'all') === o.v) opt.selected = true;
				return opt;
			}));

			var stateSelect = ctx.state.ssMode === 'sockets' ? null : E('select', {
				'id': 'sm-conn-state',
				'class': 'obs-inp',
				'change': function(ev) {
					ctx.state.connStateFilter = ev.target.value;
					refreshConnectionsBodyInPlace();
				}
			}, [
				{ v: 'all', l: 'все состояния' },
				{ v: 'ESTABLISHED', l: 'ESTABLISHED' },
				{ v: 'ASSURED', l: 'ASSURED' },
				{ v: 'TIME_WAIT', l: 'TIME_WAIT' },
				{ v: 'SYN_SENT', l: 'SYN_SENT' },
				{ v: 'UNREPLIED', l: 'UNREPLIED' }
			].map(function(o) {
				var opt = E('option', { 'value': o.v }, o.l);
				if ((ctx.state.connStateFilter || 'all') === o.v) opt.selected = true;
				return opt;
			}));

			var searchInp = E('input', {
				'id': 'sm-conn-search',
				'type': 'search',
				'class': 'obs-inp',
				'placeholder': 'фильтр по адресу',
				'style': 'width:190px;',
				'value': ctx.state.connSearch || '',
				'input': function(ev) {
					ctx.state.connSearch = ev.target.value || '';
					refreshConnectionsBodyInPlace();
				}
			});

			function mkToggleBtn(label, active, title, onToggle) {
				return E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'aria-pressed': active ? 'true' : 'false',
					'title': title,
					'click': onToggle
				}, label);
			}

			var mgmtToggleBtn = mkToggleBtn('UI HTTP', !!ctx.state.connShowMgmt, 'Показывать служебные HTTP/RPC подключения интерфейса LuCI', function() {
				ctx.state.connShowMgmt = !ctx.state.connShowMgmt;
				ctx.renderTab();
			});
			var underlayToggleBtn = mkToggleBtn('Underlay', !!ctx.state.connShowUnderlay, 'Показывать шифрованный underlay-транспорт VPN туннелей', function() {
				ctx.state.connShowUnderlay = !ctx.state.connShowUnderlay;
				ctx.renderTab();
			});
			var dns53ToggleBtn = mkToggleBtn('Внешний DNS :53', !!ctx.state.connOnlyDns53, 'Фильтровать прямые потоки на внешний порт 53 в обход dnsmasq', function() {
				ctx.state.connOnlyDns53 = !ctx.state.connOnlyDns53;
				if (ctx.state.connOnlyDns53) ctx.state.connOnlyDoh = false;
				ctx.updateContextBar();
				ctx.renderTab();
			});
			var dohToggleBtn = mkToggleBtn('Только DoH/DoT', !!ctx.state.connOnlyDoh, 'Фильтровать только DoH/DoT трафик (имена запросов недоступны)', function() {
				ctx.state.connOnlyDoh = !ctx.state.connOnlyDoh;
				if (ctx.state.connOnlyDoh) ctx.state.connOnlyDns53 = false;
				ctx.updateContextBar();
				ctx.renderTab();
			});

			var subToolbar = E('div', {
				'style': 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px;padding:8px 14px;border-bottom:1px solid var(--obs-line);background:var(--obs-bg2);'
			}, [
				E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' }, modeBtns),
				E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' }, [
					mgmtToggleBtn,
					underlayToggleBtn,
					dns53ToggleBtn,
					dohToggleBtn
				])
			]);

			var dohBanner = buildDohAlertBanner(ctx.state.snapshot);
			var acctBanner = buildConnAccountingBanner(ctx.state.snapshot);
			var dohBannerWrap = E('div', { 'id': 'sm-conn-doh-banner' }, utils.notNull([acctBanner, dohBanner]));
			var bodyWrap = E('div', { 'id': 'sm-conn-body' }, [buildConnectionsTableBody()]);

			bodyWrap.addEventListener('mouseenter', function() {
				if (!ctx.state.connHoverPaused) {
					ctx.state.connHoverPaused = true;
					syncConnPauseBadge();
				}
			});
			bodyWrap.addEventListener('mouseleave', function() {
				if (ctx.state.connHoverPaused) {
					ctx.state.connHoverPaused = false;
					syncConnPauseBadge();
					if (!isConnPaused() && ctx.state.connNeedsRefreshOnResume) refreshConnectionsBodyInPlace();
				}
			});

			var panelTitle = ctx.state.ssMode === 'sockets'
				? 'Локальные сокеты роутера · ss'
				: (ctx.state.ssMode === 'by_domain'
					? 'Соединения по доменам'
					: (ctx.state.ssMode === 'by_client' ? 'Соединения по клиентам' : 'Активные соединения · conntrack'));

			return E('div', {}, [
				dohBannerWrap,
				E('div', { 'class': 'obs-panel' }, [
					E('div', { 'class': 'obs-panel-head' }, [
						E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
							E('span', { 'class': 'obs-label' }, panelTitle),
							pauseBadge
						]),
						E('div', { 'class': 'right' }, utils.notNull([
							protoSelect,
							stateSelect,
							searchInp,
							manualPauseBtn
						]))
					]),
					subToolbar,
					bodyWrap
				])
			]);
		}

		return {
			buildDohAlertBanner: buildDohAlertBanner,
			buildConnAccountingBanner: buildConnAccountingBanner,
			isConnPaused: isConnPaused,
			syncConnPauseBadge: syncConnPauseBadge,
			refreshConnectionsBodyInPlace: refreshConnectionsBodyInPlace,
			buildConnectionsTableBody: buildConnectionsTableBody,
			buildConnectionsTab: buildConnectionsTab
		};
	}
});
