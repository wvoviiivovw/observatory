'use strict';
'require baseclass';
'require ui';
'require observatory.utils as utils';
'require observatory.icons as icons';
'require observatory.truba_api as truba_api';

function copyText(text, okMsg) {
	var str = String(text || '');
	if (!str) return;
	var done = function() {
		ui.addNotification(null, E('p', okMsg || 'Скопировано в буфер обмена'), 'info');
	};
	if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
		navigator.clipboard.writeText(str).then(done).catch(function() {
			fallbackCopy(str, done);
		});
		return;
	}
	fallbackCopy(str, done);
}

function fallbackCopy(str, cb) {
	try {
		var ta = document.createElement('textarea');
		ta.value = str;
		ta.style.position = 'fixed';
		ta.style.left = '-9999px';
		document.body.appendChild(ta);
		ta.select();
		document.execCommand('copy');
		document.body.removeChild(ta);
		if (typeof cb === 'function') cb();
	} catch (_) {
		ui.addNotification(null, E('p', 'Не удалось скопировать в буфер обмена'), 'warning');
	}
}

function fmtClockTime(tsSec) {
	if (!tsSec) return '—';
	try {
		var d = new Date(Number(tsSec) * 1000);
		var p = function(n) { return n < 10 ? ('0' + n) : String(n); };
		return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
	} catch (_) {
		return '—';
	}
}

function statusTagMeta(status) {
	var s = String(status || 'info');
	if (s === 'ok') return { cls: 'direct', label: 'OK', icon: 'check' };
	if (s === 'warn') return { cls: 'warn', label: 'Внимание', icon: 'alert' };
	if (s === 'error') return { cls: 'block', label: 'Ошибка', icon: 'close' };
	return { cls: 'net', label: 'Инфо', icon: 'help' };
}

function severityBadgeMeta(sev) {
	var s = String(sev || 'info');
	if (s === 'recommended') return { cls: 'direct', label: 'Рекомендуется' };
	if (s === 'fix') return { cls: 'block', label: 'Исправление' };
	if (s === 'alternative') return { cls: 'net', label: 'Альтернатива' };
	return { cls: 'muted', label: 'Совет' };
}

function sourceKindLabel(kind) {
	if (kind === 'catalog') return 'Каталог';
	if (kind === 'custom') return 'Свой список';
	if (kind === 'geo') return 'Geo';
	if (kind === 'inline') return 'Встроенные';
	return kind || 'Список';
}

function fmtBytesSafe(n) {
	if (utils && typeof utils.fmtBytes === 'function')
		return utils.fmtBytes(Number(n) || 0);
	var v = Number(n) || 0;
	if (v < 1024) return v + ' Б';
	if (v < 1048576) return (v / 1024).toFixed(1) + ' КБ';
	if (v < 1073741824) return (v / 1048576).toFixed(1) + ' МБ';
	return (v / 1073741824).toFixed(2) + ' ГБ';
}

function buildPlainTextReport(diag) {
	if (!diag || typeof diag !== 'object') return '';
	var sum = diag.summary || {};
	var md = diag.mode_decision || {};
	var lines = [];
	lines.push('=== Truba Proxy Diagnostics Report ===');
	lines.push('Time: ' + fmtClockTime(diag.generated_at) + ' (' + (diag.duration_ms || 0) + ' ms)');
	lines.push('Verdict: [' + String(sum.status || 'info').toUpperCase() + '] ' + (sum.headline || ''));
	lines.push('Checks: ok=' + (sum.ok_count || 0) + ', warn=' + (sum.warn_count || 0) + ', error=' + (sum.error_count || 0));
	lines.push('');
	lines.push('--- Active Mode & Decision ---');
	lines.push('Running: ' + (md.service_running ? ('yes (PID ' + md.pid + ')') : 'no') + ' | Enabled: ' + (md.service_enabled ? 'yes' : 'no'));
	lines.push('Intercept: ' + String(md.intercept_mode_active || '').toUpperCase() + ' | Requested scope: ' + (md.intercept_scope_cfg || '') + ' | Effective scope: ' + (md.effective_scope || '') + ' (' + (md.effective_scope_label || '') + ')');
	lines.push('DNS mode: ' + (md.dns_mode_active || '') + ' (UCI: ' + (md.dns_mode_cfg || '') + ') | dnsmasq: ' + (md.dnsmasq_version || '?') + ' nftset=' + (md.dnsmasq_nftset ? 'yes' : 'no') + ' | skip_dnsmasq=' + (md.skip_dnsmasq ? '1' : '0'));
	lines.push('Low-RAM: ' + (md.low_ram_effective ? 'on' : 'off') + ' (cfg=' + (md.low_ram_mode || 'auto') + ', RAM=' + (md.mem_total_mb || 0) + ' MB)');
	if (md.reason_code) lines.push('Reason: [' + md.reason_code + '] ' + (md.reason_detail || md.reason_title || ''));
	if (Array.isArray(md.unapplied_diffs) && md.unapplied_diffs.length) {
		lines.push('Unapplied diffs:');
		md.unapplied_diffs.forEach(function(d) { lines.push('  - ' + d); });
	}
	if (Array.isArray(md.decision_steps) && md.decision_steps.length) {
		lines.push('Decision trace:');
		md.decision_steps.forEach(function(st, i) {
			lines.push('  ' + (i + 1) + '. [' + String(st.status || 'info').toUpperCase() + '] ' + st.step + ': ' + st.value + (st.note ? (' — ' + st.note) : ''));
		});
	}
	if (Array.isArray(md.per_source) && md.per_source.length) {
		lines.push('');
		lines.push('--- Domain Sources (budget: ' + (md.domains_counted || 0) + '/' + (md.domain_budget || 0) + ') ---');
		md.per_source.forEach(function(s) {
			var flags = [];
			if (s.failed) flags.push('DECOMPILE_FAILED');
			if (s.missing) flags.push('MISSING');
			if (s.has_unsupported) flags.push('UNSUPPORTED:' + (s.unsupported_field || 'regex/kw') + (s.unsupported_sample ? ('=' + s.unsupported_sample) : ''));
			if (s.over_cap) flags.push('OVER_BUDGET');
			lines.push('  - ' + (s.title || s.tag) + ' [' + s.tag + '] domains=' + (s.domains || 0) + (flags.length ? (' !! ' + flags.join(', ')) : ' OK'));
		});
	}
	if (Array.isArray(diag.checks) && diag.checks.length) {
		lines.push('');
		lines.push('--- Subsystem Checks ---');
		diag.checks.forEach(function(ch) {
			lines.push('[' + String(ch.status || 'info').toUpperCase() + '] ' + ch.title + ': ' + (ch.summary || ''));
			(ch.details || []).forEach(function(row) {
				lines.push('    ' + row.k + ': ' + row.v);
			});
		});
	}
	if (Array.isArray(diag.solutions) && diag.solutions.length) {
		lines.push('');
		lines.push('--- Suggested Solutions ---');
		diag.solutions.forEach(function(sol, idx) {
			lines.push('  ' + (idx + 1) + '. [' + (sol.severity || 'info') + '] ' + sol.title + ' — ' + sol.desc);
		});
	}
	return lines.join('\n');
}

function buildCollapsibleDump(ctx, key, title, subtitle, text) {
	var state = (ctx && ctx.state) || {};
	if (!state._proxyDiagDumpsOpen || typeof state._proxyDiagDumpsOpen !== 'object')
		state._proxyDiagDumpsOpen = {};
	var open = !!state._proxyDiagDumpsOpen[key];
	var body = E('div', { 'class': 'xui-collapse-body', 'hidden': open ? null : 'hidden' }, [
		E('div', { 'style': 'display:flex;justify-content:flex-end;' }, [
			E('button', {
				'type': 'button',
				'class': 'xui-btn sm',
				'click': function() { copyText(text, 'Скопировано: ' + title); }
			}, [icons.svg('copy', { size: 13, class: 'obs-inline-icon' }), 'Копировать'])
		]),
		E('pre', { 'class': 'obs-diag-pre obs-mono' }, text || '(пусто)')
	]);
	var chev = icons.svg(open ? 'chevronUp' : 'chevronDown', { size: 15 });
	var head = E('button', {
		'type': 'button',
		'class': 'xui-collapse-head',
		'aria-expanded': open ? 'true' : 'false',
		'click': function() {
			open = !open;
			state._proxyDiagDumpsOpen[key] = open;
			body.hidden = !open;
			head.setAttribute('aria-expanded', open ? 'true' : 'false');
			var nextChev = icons.svg(open ? 'chevronUp' : 'chevronDown', { size: 15 });
			if (chev.parentNode) chev.parentNode.replaceChild(nextChev, chev);
			chev = nextChev;
		}
	}, [
		E('div', { 'style': 'display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap;' }, utils.notNull([
			icons.svg('terminal', { size: 15, class: 'obs-inline-icon' }),
			E('span', {}, title),
			subtitle ? E('span', { 'class': 'xui-tag muted' }, subtitle) : null
		])),
		chev
	]);
	return E('div', { 'class': 'xui-collapse' }, [head, body]);
}

function buildFastPathCard(nftCheck) {
	if (!nftCheck || !nftCheck.counters) return null;
	var c = nftCheck.counters || {};
	var sets = nftCheck.sets || {};
	var fpPct = nftCheck.fastpath_share_pct;
	var fpBytes = Number(nftCheck.fastpath_bytes) || 0;
	var pxBytes = Number(nftCheck.proxy_bytes) || 0;
	var totalBytes = fpBytes + pxBytes;
	var pctNum = (fpPct != null && isFinite(Number(fpPct))) ? Math.max(0, Math.min(100, Number(fpPct))) : null;

	var getPkts = function(name) { return (c[name] && c[name].packets != null) ? Number(c[name].packets) : 0; };
	var getBytes = function(name) { return (c[name] && c[name].bytes != null) ? Number(c[name].bytes) : 0; };

	var hitRows = [
		{ label: 'FakeIP (198.18/15)', pkts: getPkts('cnt_hit_fakeip'), bytes: getBytes('cnt_hit_fakeip') },
		{ label: 'Real-IP @proxy_dyn', pkts: getPkts('cnt_hit_dyn'), bytes: getBytes('cnt_hit_dyn') },
		{ label: 'Статические @proxy_cidrs', pkts: getPkts('cnt_hit_cidr'), bytes: getBytes('cnt_hit_cidr') },
		{ label: 'Full-клиенты', pkts: getPkts('cnt_hit_client'), bytes: getBytes('cnt_hit_client') },
		{ label: 'Правила портов', pkts: getPkts('cnt_hit_port'), bytes: getBytes('cnt_hit_port') },
		{ label: 'Catch-all (Full)', pkts: getPkts('cnt_hit_catchall'), bytes: getBytes('cnt_hit_catchall') },
		{ label: 'Расписание: блок', pkts: getPkts('cnt_sched_block'), bytes: getBytes('cnt_sched_block') },
		{ label: 'Bypass / LAN / RU', pkts: getPkts('cnt_fastpath_bypass'), bytes: getBytes('cnt_fastpath_bypass') }
	];

	var setPills = [
		{ k: '@proxy_dyn4', v: sets.proxy_dyn4 || 0 },
		{ k: '@proxy_dyn6', v: sets.proxy_dyn6 || 0 },
		{ k: '@proxy_cidrs4', v: sets.proxy_cidrs4 || 0 },
		{ k: '@proxy_cidrs6', v: sets.proxy_cidrs6 || 0 },
		{ k: '@bypass_ru4', v: sets.bypass_ru4 || 0 },
		{ k: '@full_proxy_clients4', v: sets.full_proxy_clients4 || 0 },
		{ k: '@direct_clients4', v: sets.direct_clients4 || 0 },
		{ k: '@sched_block_clients4', v: sets.sched_block_clients4 || 0 }
	];

	return E('section', { 'class': 'xui-card' }, [
		E('div', { 'class': 'xui-card-head' }, [
			E('div', { 'style': 'display:flex;align-items:center;gap:8px;' }, [
				icons.svg('zap', { size: 15, class: 'obs-inline-icon' }),
				E('span', {}, 'Счётчики Data Plane (Fast Path vs Userspace TPROXY)')
			]),
			pctNum != null
				? E('span', { 'class': 'xui-tag ' + (pctNum >= 60 ? 'direct' : (pctNum >= 20 ? 'warn' : 'block')) }, 'Fast Path: ' + pctNum.toFixed(1) + '%')
				: E('span', { 'class': 'xui-tag muted' }, 'Нет трафика после старта')
		]),
		E('div', { 'class': 'xui-card-body', 'style': 'display:flex;flex-direction:column;gap:12px;' }, [
			E('div', { 'class': 'obs-diag-fp-bar-wrap' }, [
				E('div', { 'class': 'obs-diag-fp-bar-meta' }, [
					E('span', {}, 'Ядро (Fast Path): ' + fmtBytesSafe(fpBytes) + (pctNum != null ? (' · ' + pctNum.toFixed(1) + '%') : '')),
					E('span', {}, 'sing-box (Userspace): ' + fmtBytesSafe(pxBytes) + (pctNum != null ? (' · ' + (100 - pctNum).toFixed(1) + '%') : ''))
				]),
				E('div', { 'class': 'obs-diag-fp-track' }, [
					E('div', {
						'class': 'obs-diag-fp-fill',
						'style': 'width:' + (totalBytes > 0 ? pctNum.toFixed(1) : '0') + '%;'
					})
				])
			]),
			E('div', { 'class': 'obs-diag-kv-grid' }, hitRows.map(function(r) {
				var active = r.pkts > 0;
				return E('div', { 'class': 'obs-diag-kv-chip' + (active ? ' is-active' : '') }, [
					E('span', { 'class': 'obs-diag-kv-k' }, r.label),
					E('span', { 'class': 'obs-diag-kv-v obs-mono' }, r.pkts + ' пкт · ' + fmtBytesSafe(r.bytes))
				]);
			})),
			E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;' }, [
				E('span', { 'class': 'obs-set-desc', 'style': 'margin-right:4px;' }, 'Элементов в nft-сетах:')
			].concat(setPills.map(function(sp) {
				return E('span', { 'class': 'xui-tag ' + (sp.v > 0 ? 'net' : 'muted') + ' obs-mono' }, sp.k + ': ' + sp.v);
			})))
		])
	]);
}

function buildRouteTesterCard(ctx, h) {
	var state = (ctx && ctx.state) || {};
	if (!state._proxyDiagRoute || typeof state._proxyDiagRoute !== 'object') {
		state._proxyDiagRoute = { target: '', source_ip: '', port: '443', network: 'tcp', loading: false, result: null, error: '' };
	}
	var rt = state._proxyDiagRoute;

	var targetInp = E('input', {
		'id': 'sm-proxy-diag-route-target',
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'style': 'flex:2 1 220px;min-width:160px;',
		'placeholder': 'Домен или IP (например: youtube.com, ya.ru, 1.1.1.1)',
		'value': rt.target || ''
	});
	var srcInp = E('input', {
		'id': 'sm-proxy-diag-route-src',
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'style': 'flex:1 1 130px;min-width:110px;',
		'placeholder': 'IP клиента (опц.)',
		'value': rt.source_ip || ''
	});
	var portInp = E('input', {
		'id': 'sm-proxy-diag-route-port',
		'type': 'number',
		'class': 'obs-inp obs-mono',
		'style': 'width:82px;flex:0 0 auto;',
		'min': '1',
		'max': '65535',
		'value': rt.port || '443'
	});
	var protoSel = E('select', {
		'id': 'sm-proxy-diag-route-proto',
		'class': 'obs-inp',
		'style': 'width:86px;flex:0 0 auto;'
	}, [
		E('option', { 'value': 'tcp', 'selected': rt.network !== 'udp' ? 'selected' : null }, 'TCP'),
		E('option', { 'value': 'udp', 'selected': rt.network === 'udp' ? 'selected' : null }, 'UDP')
	]);

	var resultHost = E('div', { 'style': 'margin-top:8px;' });

	function renderResult() {
		resultHost.innerHTML = '';
		if (rt.loading) {
			resultHost.appendChild(E('div', { 'class': 'xui-alert info' }, [
				icons.svg('spinner', { size: 15, class: 'obs-inline-icon obs-icon-spin' }),
				E('div', {}, 'Проверяю маршрут для ' + rt.target + '...')
			]));
			return;
		}
		if (rt.error) {
			resultHost.appendChild(E('div', { 'class': 'xui-alert err' }, [
				icons.svg('alert', { size: 15, class: 'obs-inline-icon' }),
				E('div', {}, rt.error)
			]));
			return;
		}
		if (!rt.result) return;
		var r = rt.result;
		var act = String(r.action || 'direct');
		var actTagCls = act === 'block' ? 'block' : (act === 'direct' ? 'direct' : 'net');
		var actLabel = act === 'block' ? 'Блокировка (Reject)' : (act === 'direct' ? 'Напрямую (Direct)' : ('Прокси → ' + (r.outbound_name || r.outbound || 'proxy')));
		resultHost.appendChild(E('div', { 'class': 'obs-diag-route-res' }, [
			E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
				E('span', { 'class': 'obs-mono', 'style': 'font-weight:600;' }, (r.target || rt.target) + ':' + (r.port || 443) + '/' + String(r.network || 'tcp').toUpperCase()),
				E('span', { 'class': 'xui-tag ' + actTagCls }, actLabel),
				r.matched_by ? E('span', { 'class': 'xui-tag muted obs-mono' }, r.matched_by) : null
			]),
			E('div', { 'class': 'obs-set-desc', 'style': 'margin-top:4px;' },
				'Сработало правило: ' + (r.rule_name || r.rule_id || '—') +
				(r.evaluated_rules != null ? (' (проверено правил: ' + r.evaluated_rules + ')') : ''))
		]));
	}

	function runCheck() {
		var t = String(targetInp.value || '').trim();
		rt.target = t;
		rt.source_ip = String(srcInp.value || '').trim();
		rt.port = String(portInp.value || '443').trim();
		rt.network = protoSel.value === 'udp' ? 'udp' : 'tcp';
		if (!t) {
			rt.error = 'Введите домен или IP-адрес для проверки маршрута.';
			rt.result = null;
			renderResult();
			return;
		}
		rt.loading = true;
		rt.error = '';
		runBtn.disabled = true;
		renderResult();
		truba_api.testRoute({
			target: rt.target,
			port: Number(rt.port) || 443,
			network: rt.network,
			source_ip: rt.source_ip
		}).then(function(res) {
			rt.loading = false;
			runBtn.disabled = false;
			if (!res || res.ok === false) {
				rt.result = null;
				rt.error = (res && (res.detail || res.error || res.message)) || 'Ошибка проверки маршрута';
			} else {
				rt.result = res;
				rt.error = '';
			}
			if (resultHost.isConnected) renderResult();
			else if (h && typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
		}).catch(function(err) {
			rt.loading = false;
			runBtn.disabled = false;
			rt.result = null;
			rt.error = 'Ошибка RPC testRoute: ' + ((err && err.message) || err || '');
			if (resultHost.isConnected) renderResult();
			else if (h && typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
		});
	}

	var runBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn primary',
		'disabled': rt.loading ? 'disabled' : null,
		'click': runCheck
	}, [icons.svg('search', { size: 14, class: 'obs-inline-icon' }), 'Проверить маршрут']);

	targetInp.addEventListener('input', function() { rt.target = targetInp.value; });
	srcInp.addEventListener('input', function() { rt.source_ip = srcInp.value; });
	portInp.addEventListener('input', function() { rt.port = portInp.value; });
	protoSel.addEventListener('change', function() { rt.network = protoSel.value; });
	targetInp.addEventListener('keydown', function(ev) {
		if (ev.key === 'Enter') { ev.preventDefault(); runCheck(); }
	});

	renderResult();

	return E('section', { 'class': 'xui-card' }, [
		E('div', { 'class': 'xui-card-head' }, [
			E('div', { 'style': 'display:flex;align-items:center;gap:8px;' }, [
				icons.svg('radar', { size: 15, class: 'obs-inline-icon' }),
				E('span', {}, 'Симулятор маршрута домена / IP')
			]),
			E('span', { 'class': 'obs-set-desc' }, 'Проверка правил секций, исключений и политик клиентов')
		]),
		E('div', { 'class': 'xui-card-body' }, [
			E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;' }, [
				targetInp, srcInp, portInp, protoSel, runBtn
			]),
			resultHost
		])
	]);
}

function buildProxyDiagnosticsPanel(ctx, h) {
	var state = (ctx && ctx.state) || {};
	var diag = state.trubaDiagData || null;
	var loading = !!state.trubaDiagLoading;
	var errText = state.trubaDiagError || '';

	function triggerRun(liveProbes) {
		if (typeof h.fetchDiagnostics === 'function')
			h.fetchDiagnostics(liveProbes !== false, true);
	}

	function executeSolutionAction(sol, btn) {
		if (!sol) return;
		var at = sol.action_type || 'none';
		if (at === 'navigate' && sol.target_subtab) {
			if (typeof h.switchProxySubTab === 'function')
				h.switchProxySubTab(sol.target_subtab);
			return;
		}
		if (at === 'command' && sol.command) {
			copyText(sol.command, 'Команда скопирована в буфер обмена');
			return;
		}
		if (at === 'apply_config') {
			if (typeof h.runProxyAction === 'function') {
				h.runProxyAction('apply', {
					btnEl: btn,
					initialMessage: 'Применение конфигурации прокси...',
					beforeRun: function() {
						return truba_api.saveGlobal({ mode: 'managed', enabled: '1' });
					},
					successMessage: 'Конфигурация применена, обновляю диагностику...',
					errorPrefix: 'Ошибка применения конфигурации',
					onSuccess: function() { triggerRun(true); }
				});
			}
			return;
		}
		if (at === 'apply_settings' && sol.settings_patch) {
			if (typeof h.setActionBtnBusy === 'function') h.setActionBtnBusy(btn, true);
			else if (btn) btn.disabled = true;
			var patch = Object.assign({ mode: 'managed', enabled: '1' }, sol.settings_patch);
			if (typeof h.runProxyAction === 'function') {
				h.runProxyAction('apply', {
					btnEl: btn,
					initialMessage: 'Сохранение настроек и пересборка конфигурации...',
					beforeRun: function() {
						return truba_api.saveGlobal(patch).then(function(sr) {
							if (!sr || sr.ok === false)
								throw new Error((sr && (sr.error || sr.detail || sr.message)) || 'saveGlobal failed');
							return sr;
						});
					},
					successMessage: 'Настройки сохранены и применены!',
					errorPrefix: 'Не удалось применить решение',
					onSuccess: function() {
						if (typeof h.setActionBtnBusy === 'function') h.setActionBtnBusy(btn, false);
						else if (btn) btn.disabled = false;
						if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
						triggerRun(true);
					},
					onError: function() {
						if (typeof h.setActionBtnBusy === 'function') h.setActionBtnBusy(btn, false);
						else if (btn) btn.disabled = false;
					}
				});
			} else {
				truba_api.saveGlobal(patch).then(function() {
					return truba_api.applyConfig();
				}).then(function() {
					if (btn) btn.disabled = false;
					triggerRun(true);
				}).catch(function(err) {
					if (btn) btn.disabled = false;
					ui.addNotification(null, E('p', 'Ошибка: ' + ((err && err.message) || err || '')), 'danger');
				});
			}
			return;
		}
		if (at === 'update_rulesets' || at === 'update_geo') {
			if (typeof h.setActionBtnBusy === 'function') h.setActionBtnBusy(btn, true);
			else if (btn) btn.disabled = true;
			var fn = (at === 'update_geo') ? truba_api.updateGeoAsset('') : truba_api.updateRulesets('');
			fn.then(function(res) {
				if (typeof h.setActionBtnBusy === 'function') h.setActionBtnBusy(btn, false);
				else if (btn) btn.disabled = false;
				if (!res || res.ok === false) {
					ui.addNotification(null, E('p', 'Ошибка обновления: ' + ((res && (res.detail || res.error)) || 'неизвестная ошибка')), 'danger');
					return;
				}
				var warns = Array.isArray(res.warnings) ? res.warnings.filter(Boolean) : [];
				if (warns.length) {
					ui.addNotification(null, E('p', 'Обновление завершено с предупреждениями: ' + warns.slice(0, 3).join('; ')), 'warning');
				} else {
					ui.addNotification(null, E('p', (at === 'update_geo' ? 'Geo-базы обновлены. ' : 'Списки правил обновлены. ') + 'Нажмите «Применить» для активации.'), 'info');
				}
				triggerRun(true);
			}).catch(function(err) {
				if (typeof h.setActionBtnBusy === 'function') h.setActionBtnBusy(btn, false);
				else if (btn) btn.disabled = false;
				ui.addNotification(null, E('p', 'Ошибка обновления: ' + ((err && err.message) || err || '')), 'danger');
			});
			return;
		}
		if (at === 'sync_schedules') {
			if (typeof h.setActionBtnBusy === 'function') h.setActionBtnBusy(btn, true);
			else if (btn) btn.disabled = true;
			truba_api.syncSchedules(true).then(function(res) {
				if (typeof h.setActionBtnBusy === 'function') h.setActionBtnBusy(btn, false);
				else if (btn) btn.disabled = false;
				if (!res || res.ok === false) {
					ui.addNotification(null, E('p', 'Ошибка синхронизации расписаний: ' + ((res && (res.detail || res.error)) || 'неизвестная ошибка')), 'danger');
					return;
				}
				if (res.skipped) {
					ui.addNotification(null, E('p', 'Синхронизация расписаний пропущена: ' + (res.reason || 'прокси отключён')), 'warning');
				} else {
					ui.addNotification(null, E('p', 'Расписания синхронизированы'), 'info');
				}
				triggerRun(true);
			}).catch(function(err) {
				if (typeof h.setActionBtnBusy === 'function') h.setActionBtnBusy(btn, false);
				else if (btn) btn.disabled = false;
				ui.addNotification(null, E('p', 'Ошибка синхронизации расписаний: ' + ((err && err.message) || err || '')), 'danger');
			});
			return;
		}
		if (at === 'stop_conflict' && sol.service) {
			if (typeof h.setActionBtnBusy === 'function') h.setActionBtnBusy(btn, true);
			else if (btn) btn.disabled = true;
			truba_api.stopConflictingService(sol.service).then(function(res) {
				if (typeof h.setActionBtnBusy === 'function') h.setActionBtnBusy(btn, false);
				else if (btn) btn.disabled = false;
				if (res && res.ok)
					ui.addNotification(null, E('p', 'Сервис ' + sol.service + ' остановлен и отключён'), 'info');
				else
					ui.addNotification(null, E('p', 'Не удалось остановить ' + sol.service), 'warning');
				triggerRun(true);
			}).catch(function(err) {
				if (typeof h.setActionBtnBusy === 'function') h.setActionBtnBusy(btn, false);
				else if (btn) btn.disabled = false;
				ui.addNotification(null, E('p', 'Ошибка: ' + ((err && err.message) || err || '')), 'danger');
			});
		}
	}

	var runFullBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn primary',
		'disabled': loading ? 'disabled' : null,
		'click': function() { triggerRun(true); }
	}, [
		icons.svg(loading ? 'spinner' : 'play', { size: 14, class: 'obs-inline-icon' + (loading ? ' obs-icon-spin' : '') }),
		loading ? 'Диагностика...' : 'Запустить диагностику'
	]);

	var runQuickBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn',
		'disabled': loading ? 'disabled' : null,
		'title': 'Мгновенная локальная проверка (без DNS/GitHub сетевых зондов)',
		'click': function() { triggerRun(false); }
	}, [icons.svg('zap', { size: 14, class: 'obs-inline-icon' }), 'Быстрая (без сети)']);

	var copyReportBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn',
		'disabled': (!diag || loading) ? 'disabled' : null,
		'title': 'Скопировать очищенный от секретов текстовый отчёт диагностики',
		'click': function() { copyText(buildPlainTextReport(diag), 'Отчёт диагностики скопирован в буфер обмена'); }
	}, [icons.svg('copy', { size: 14, class: 'obs-inline-icon' }), 'Скопировать отчёт']);

	var sum = (diag && diag.summary) ? diag.summary : null;
	var rightBadges = [];
	if (sum) {
		rightBadges.push(E('span', { 'class': 'xui-tag direct' }, 'OK: ' + (sum.ok_count || 0)));
		if ((sum.warn_count || 0) > 0)
			rightBadges.push(E('span', { 'class': 'xui-tag warn' }, 'Внимание: ' + sum.warn_count));
		if ((sum.error_count || 0) > 0)
			rightBadges.push(E('span', { 'class': 'xui-tag block' }, 'Ошибки: ' + sum.error_count));
		rightBadges.push(E('span', { 'class': 'xui-tag muted obs-mono' },
			fmtClockTime(diag.generated_at) + (diag.duration_ms != null ? (' · ' + diag.duration_ms + ' мс') : '')));
	}

	var topToolbarCard = E('section', { 'class': 'xui-card' }, [
		E('div', { 'class': 'xui-card-body' }, [
			E('div', { 'class': 'xui-toolbar' }, [
				E('div', { 'class': 'xui-toolbar-left' }, [runFullBtn, runQuickBtn, copyReportBtn]),
				E('div', { 'class': 'xui-toolbar-right' }, rightBadges)
			])
		])
	]);

	var sections = [topToolbarCard];

	if (errText) {
		sections.push(E('div', { 'class': 'xui-alert err' }, [
			icons.svg('alert', { size: 16, class: 'obs-inline-icon' }),
			E('div', {}, [E('strong', {}, 'Ошибка запуска диагностики: '), errText])
		]));
	}

	if (!diag) {
		sections.push(E('section', { 'class': 'xui-card' }, [
			E('div', { 'class': 'xui-empty' }, loading ? [
				E('div', { 'style': 'display:inline-flex;align-items:center;gap:8px;font-weight:600;color:var(--obs-text);' }, [
					icons.svg('spinner', { size: 16, class: 'obs-inline-icon obs-icon-spin' }),
					'Выполняется диагностика прокси, nftables, dnsmasq и списков правил...'
				])
			] : [
				E('div', { 'style': 'font-size:var(--xui-text-md);font-weight:600;color:var(--obs-text);margin-bottom:6px;' }, 'Диагностика ещё не запускалась'),
				E('div', { 'style': 'max-width:560px;margin:0 auto 14px;color:var(--obs-text2);line-height:1.5;' },
					'Нажмите «Запустить диагностику», чтобы проверить активный режим перехвата (Fast Path / Full), узнать точную причину fallback, проверить dnsmasq-full, nftables-счётчики, FakeIP/Real-IP DNS и получить готовые решения.'),
				runFullBtn.cloneNode ? E('button', {
					'type': 'button',
					'class': 'xui-btn primary',
					'click': function() { triggerRun(true); }
				}, [icons.svg('play', { size: 14, class: 'obs-inline-icon' }), 'Запустить диагностику']) : null
			])
		]));
		sections.push(buildRouteTesterCard(ctx, h));
		return E('div', { 'id': 'sm-proxy-diag-panel', 'class': 'xui-wrap' }, utils.notNull(sections));
	}

	// 1. Verdict & Mode Decision Card
	var md = diag.mode_decision || {};
	var sumMeta = statusTagMeta(sum ? sum.status : 'info');
	var scopePillCls = md.is_true_selective ? 'direct' : (md.effective_scope === 'all_fallback' ? 'warn' : 'net');

	var verdictBody = [];

	// Active pills strip
	verdictBody.push(E('div', { 'class': 'obs-diag-pills' }, utils.notNull([
		E('span', { 'class': 'xui-tag ' + (md.service_running ? 'direct' : 'block') }, md.service_running ? ('Работает · PID ' + md.pid) : 'Остановлен'),
		E('span', { 'class': 'xui-tag ' + scopePillCls }, String(md.intercept_mode_active || 'tproxy').toUpperCase() + ' · ' + (md.effective_scope_label || md.effective_scope || '—')),
		E('span', { 'class': 'xui-tag net' }, 'DNS: ' + (md.dns_mode_active === 'realip' ? 'Real-IP' : 'FakeIP')),
		E('span', { 'class': 'xui-tag ' + (md.dnsmasq_nftset ? 'direct' : 'warn') },
			md.dnsmasq_found
				? ('dnsmasq ' + (md.dnsmasq_version || '') + (md.dnsmasq_nftset ? ' · nftset ✓' : ' · без nftset'))
				: 'dnsmasq не найден'),
		E('span', { 'class': 'xui-tag ' + (md.low_ram_effective ? 'warn' : 'muted') }, 'Low-RAM: ' + (md.low_ram_effective ? 'вкл' : 'выкл') + (md.mem_total_mb ? (' (' + md.mem_total_mb + ' МБ)') : '')),
		md.config_applied_match === false
			? E('span', { 'class': 'xui-tag warn' }, 'Есть неприменённые изменения')
			: E('span', { 'class': 'xui-tag muted' }, 'Конфиг применён')
	])));

	// Unapplied diffs banner
	if (Array.isArray(md.unapplied_diffs) && md.unapplied_diffs.length) {
		verdictBody.push(E('div', { 'class': 'xui-alert warn' }, [
			icons.svg('alert', { size: 15, class: 'obs-inline-icon' }),
			E('div', {}, [
				E('strong', {}, 'Настройки в UCI отличаются от запущенного состояния: '),
				md.unapplied_diffs.join('; ')
			])
		]));
	}

	// Reason callout when fallback or partial
	if (md.reason_detail && (md.effective_scope === 'all_fallback' || md.effective_scope === 'selective_realip_ru_bypass' || !md.is_true_selective)) {
		var rAlertCls = md.effective_scope === 'all_fallback' ? 'warn' : 'info';
		verdictBody.push(E('div', { 'class': 'xui-alert ' + rAlertCls }, [
			icons.svg('alert', { size: 15, class: 'obs-inline-icon' }),
			E('div', {}, [
				E('strong', {}, (md.reason_title || 'Причина выбора режима') + ': '),
				md.reason_detail
			])
		]));
	}

	// Decision steps stepper
	var steps = Array.isArray(md.decision_steps) ? md.decision_steps : [];
	if (steps.length) {
		verdictBody.push(E('div', { 'class': 'obs-diag-section-title' }, 'Как компилятор выбрал режим (пошагово)'));
		verdictBody.push(E('div', { 'class': 'obs-diag-steps' }, steps.map(function(st, idx) {
			var sm = statusTagMeta(st.status);
			return E('div', { 'class': 'obs-diag-step is-' + (st.status || 'info') }, [
				E('div', { 'class': 'obs-diag-step-num' }, String(idx + 1)),
				E('div', { 'class': 'obs-diag-step-main' }, [
					E('div', { 'class': 'obs-diag-step-top' }, [
						E('span', { 'class': 'obs-diag-step-name' }, st.step || ''),
						E('span', { 'class': 'xui-tag ' + sm.cls }, st.value || '')
					]),
					st.note ? E('div', { 'class': 'obs-diag-step-note' }, st.note) : null
				])
			]);
		})));
	}

	// Domain sources breakdown (when Real-IP / selective domain sources were evaluated)
	var perSource = Array.isArray(md.per_source) ? md.per_source : [];
	if (perSource.length) {
		var budget = Number(md.domain_budget) || 8000;
		var counted = Number(md.domains_counted) || 0;
		var overAny = counted > budget || perSource.some(function(x) { return x.over_cap; });
		var pctBudget = budget > 0 ? Math.min(100, Math.round((counted * 100) / budget)) : 0;

		verdictBody.push(E('div', { 'class': 'obs-diag-section-title', 'style': 'margin-top:4px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;' }, [
			E('span', {}, 'Источники доменов для Real-IP dnsmasq nftset'),
			E('span', { 'class': 'xui-tag ' + (overAny ? 'block' : 'direct') + ' obs-mono' },
				(overAny ? ('>' + budget) : counted) + ' / ' + budget + ' доменов' + (md.low_ram_effective ? ' (Low-RAM)' : ''))
		]));
		verdictBody.push(E('div', { 'class': 'obs-diag-budget-track' }, [
			E('div', {
				'class': 'obs-diag-budget-fill' + (overAny ? ' is-over' : ''),
				'style': 'width:' + (overAny ? 100 : pctBudget) + '%;'
			})
		]));
		verdictBody.push(E('div', { 'class': 'xui-table-wrap' }, [
			E('table', { 'class': 'xui-table' }, [
				E('thead', {}, E('tr', {}, [
					E('th', {}, 'Источник'),
					E('th', {}, 'Секции'),
					E('th', { 'class': 'num' }, 'Доменов'),
					E('th', {}, 'Совместимость с nftset')
				])),
				E('tbody', {}, perSource.map(function(src) {
					var compatEl;
					if (src.failed) {
						compatEl = E('span', { 'class': 'xui-tag block', 'title': src.error || '' }, 'Ошибка распаковки' + (src.error ? (': ' + src.error) : ''));
					} else if (src.missing) {
						compatEl = E('span', { 'class': 'xui-tag block' }, 'Файл .srs отсутствует');
					} else if (src.has_unsupported) {
						var uTxt = (src.unsupported_field || 'regex/keyword') + (src.unsupported_sample ? (': ' + src.unsupported_sample) : '');
						compatEl = E('span', { 'class': 'xui-tag warn obs-mono', 'title': uTxt }, 'Несовместимо: ' + uTxt);
					} else if (src.over_cap) {
						compatEl = E('span', { 'class': 'xui-tag warn' }, 'Превышает лимит ' + budget);
					} else {
						compatEl = E('span', { 'class': 'xui-tag direct' }, 'Совместимо ✓');
					}
					var secsTxt = (Array.isArray(src.section_names) && src.section_names.length) ? src.section_names.join(', ') : '—';
					return E('tr', {}, [
						E('td', {}, [
							E('div', { 'style': 'font-weight:500;' }, src.title || src.tag),
							E('div', { 'class': 'obs-set-desc obs-mono' }, sourceKindLabel(src.kind) + ' · ' + src.tag)
						]),
						E('td', {}, secsTxt),
						E('td', { 'class': 'num obs-mono' }, src.over_cap ? ('>' + (src.domains || budget)) : String(src.domains || 0)),
						E('td', {}, compatEl)
					]);
				}))
			])
		]));
	}

	// Offending catch-all sections if any
	if (Array.isArray(md.offending_sections) && md.offending_sections.length) {
		verdictBody.push(E('div', { 'class': 'xui-alert warn' }, [
			icons.svg('alert', { size: 15, class: 'obs-inline-icon' }),
			E('div', {}, [
				E('strong', {}, 'Секции с глобальным перехватом (catch-all): '),
				md.offending_sections.map(function(s) { return s.name + ' (' + s.reason + ')'; }).join('; ')
			])
		]));
	}

	sections.push(E('section', { 'class': 'xui-card obs-diag-verdict is-' + (sum ? sum.status : 'info') }, [
		E('div', { 'class': 'xui-card-head' }, [
			E('div', { 'style': 'display:flex;align-items:center;gap:8px;min-width:0;' }, [
				icons.svg(sumMeta.icon, { size: 16, class: 'obs-inline-icon' }),
				E('span', {}, (sum && sum.headline) ? sum.headline : 'Результат диагностики')
			]),
			E('span', { 'class': 'xui-tag ' + sumMeta.cls }, sumMeta.label)
		]),
		E('div', { 'class': 'xui-card-body', 'style': 'display:flex;flex-direction:column;gap:12px;' }, verdictBody)
	]));

	// 2. Actionable Solutions Card
	var solutions = Array.isArray(diag.solutions) ? diag.solutions : [];
	if (solutions.length) {
		sections.push(E('section', { 'class': 'xui-card' }, [
			E('div', { 'class': 'xui-card-head' }, [
				E('div', { 'style': 'display:flex;align-items:center;gap:8px;' }, [
					icons.svg('sliders', { size: 15, class: 'obs-inline-icon' }),
					E('span', {}, 'Варианты решений (' + solutions.length + ')')
				]),
				E('span', { 'class': 'obs-set-desc' }, 'Рекомендации на основе текущей конфигурации и проверок')
			]),
			E('div', { 'class': 'xui-card-body', 'style': 'display:flex;flex-direction:column;gap:10px;' }, solutions.map(function(sol) {
				var sm = severityBadgeMeta(sol.severity);
				var btnCls = (sol.severity === 'recommended' || sol.severity === 'fix') ? 'xui-btn primary sm' : 'xui-btn sm';
				var actBtn = (sol.action_type && sol.action_type !== 'none')
					? E('button', {
						'type': 'button',
						'class': btnCls,
						'click': function(ev) { executeSolutionAction(sol, ev.currentTarget); }
					}, sol.action_label || 'Выполнить')
					: null;
				return E('div', { 'class': 'obs-diag-sol is-' + (sol.severity || 'info') }, [
					E('div', { 'class': 'obs-diag-sol-main' }, utils.notNull([
						E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px;' }, [
							E('span', { 'class': 'xui-tag ' + sm.cls }, sm.label),
							E('strong', { 'style': 'font-size:var(--xui-text-sm);color:var(--obs-text);' }, sol.title || '')
						]),
						E('div', { 'class': 'obs-set-desc', 'style': 'color:var(--obs-text2);line-height:1.45;' }, sol.desc || ''),
						sol.command ? E('code', { 'class': 'obs-diag-cmd obs-mono' }, sol.command) : null
					])),
					actBtn ? E('div', { 'class': 'obs-diag-sol-act' }, actBtn) : null
				]);
			}))
		]));
	}

	// 3. Fast-Path Counters Card (if nftables exists)
	var checks = Array.isArray(diag.checks) ? diag.checks : [];
	var nftCheck = null;
	for (var ci = 0; ci < checks.length; ci++) {
		if (checks[ci] && checks[ci].id === 'nftables') {
			nftCheck = checks[ci];
			break;
		}
	}
	var fpCard = buildFastPathCard(nftCheck);
	if (fpCard) sections.push(fpCard);

	// 4. Subsystem Checks Grid (Podkop-style cards)
	if (checks.length) {
		sections.push(E('div', { 'class': 'obs-diag-grid' }, checks.map(function(ch) {
			var cm = statusTagMeta(ch.status);
			var details = Array.isArray(ch.details) ? ch.details : [];
			return E('section', { 'class': 'xui-card obs-diag-check is-' + (ch.status || 'info') }, [
				E('div', { 'class': 'xui-card-head' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:7px;min-width:0;' }, [
						icons.svg(cm.icon, { size: 14, class: 'obs-inline-icon' }),
						E('span', { 'style': 'font-size:var(--xui-text-sm);' }, ch.title || ch.id)
					]),
					E('span', { 'class': 'xui-tag ' + cm.cls }, cm.label)
				]),
				E('div', { 'class': 'xui-card-body', 'style': 'display:flex;flex-direction:column;gap:8px;' }, [
					E('div', { 'class': 'obs-diag-check-sum' }, ch.summary || '—'),
					E('div', { 'class': 'obs-diag-kv-list' }, details.map(function(row) {
						return E('div', { 'class': 'obs-diag-kv-row' }, [
							E('span', { 'class': 'obs-diag-kv-row-k' }, row.k || ''),
							E('span', { 'class': 'obs-diag-kv-row-v obs-mono' }, row.v != null ? String(row.v) : '—')
						]);
					}))
				])
			]);
		})));
	}

	// 5. Inline Route Tester
	sections.push(buildRouteTesterCard(ctx, h));

	// 6. Technical Inspection Dumps (collapsible, Podkop check_nft / check_dns style)
	var raw = diag.raw_dump || {};
	var dumpNodes = [];
	if (raw.nft_ruleset)
		dumpNodes.push(buildCollapsibleDump(ctx, 'nft', 'Таблица nftables (inet truba_proxy)', 'nft -t list table', raw.nft_ruleset));
	if (raw.dnsmasq_conf)
		dumpNodes.push(buildCollapsibleDump(ctx, 'dnsmasq', 'Конфиг dnsmasq drop-in', raw.dnsmasq_conf_path || 'truba_proxy_dns.conf', raw.dnsmasq_conf));
	if (raw.ip_rules || raw.ip_routes) {
		var rtTxt = '=== ip rule ===\n' + (raw.ip_rules || '(пусто)') + '\n\n=== ip route (truba table) ===\n' + (raw.ip_routes || '(пусто)');
		dumpNodes.push(buildCollapsibleDump(ctx, 'ip_rules', 'Policy Routing (ip rule / ip route)', 'fwmark 0x000000ff', rtTxt));
	}
	if (raw.net_json || (Array.isArray(raw.warnings) && raw.warnings.length)) {
		var metaTxt = '';
		if (Array.isArray(raw.warnings) && raw.warnings.length)
			metaTxt += '=== Предупреждения компилятора ===\n' + raw.warnings.join('\n') + '\n\n';
		if (raw.net_json)
			metaTxt += '=== /tmp/truba_proxy/net.json ===\n' + JSON.stringify(raw.net_json, null, 2);
		dumpNodes.push(buildCollapsibleDump(ctx, 'net_json', 'Метаданные net.json и предупреждения', '/tmp/truba_proxy/net.json', metaTxt));
	}
	if (dumpNodes.length) {
		sections.push(E('div', { 'style': 'display:flex;flex-direction:column;gap:8px;' }, dumpNodes));
	}

	return E('div', { 'id': 'sm-proxy-diag-panel', 'class': 'xui-wrap' }, sections);
}

return baseclass.extend({
	buildProxyDiagnosticsPanel: buildProxyDiagnosticsPanel
});
