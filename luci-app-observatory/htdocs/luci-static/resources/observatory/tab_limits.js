'use strict';
'require baseclass';
'require ui';
'require observatory.api as api';
'require observatory.utils as utils';
'require observatory.icons as icons';

return baseclass.extend({
	create: function(ctx) {
		var state = ctx.state;

		function obsTintPill(text, tone, title) {
			var style = '';
			if (tone === 'violet') style = 'background:var(--sm-violet-bg);color:var(--obs-magenta);';
			else if (tone === 'info') style = 'background:var(--sm-info-bg);color:var(--obs-cyan);';
			var cls = 'obs-pill ' + (tone === 'ok' || tone === 'warn' || tone === 'crit' ? tone : 'dim');
			var attrs = { 'class': cls };
			if (style) attrs.style = style;
			if (title) attrs.title = title;
			return E('span', attrs, text);
		}

		function obsAlertBox(severity, title, body, actions, marginBottom) {
			var sevCls = severity === 'error' ? 'crit' : (severity === 'warn' ? 'warn' : 'info');
			var sevTag = severity === 'error' ? 'ERROR' : (severity === 'warn' ? 'WARN' : 'INFO');
			var style = marginBottom ? ('margin-bottom:' + marginBottom + ';overflow:hidden;') : 'overflow:hidden;';
			return E('div', { 'class': 'obs-panel', 'style': style }, [
				E('div', { 'class': 'obs-alert ' + sevCls }, [
					E('span', { 'class': 'sev' }, sevTag),
					E('div', { 'style': 'flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;' }, utils.notNull([
						title ? E('div', { 'style': 'font-weight:600;color:var(--obs-text);' }, title) : null,
						body ? E('div', { 'style': 'font-size:12px;color:var(--obs-text2);' }, body) : null,
						(actions && actions.length) ? E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;margin-top:4px;' }, actions) : null
					]))
				])
			]);
		}

		function buildLimitsTab() {
			var snap = ctx.state.snapshot || {};
			var rtr = snap.router || {};
			var clients = snap.clients || [];
			var lim = ctx.state.limitsData || { rules: [], flow_offloading: false, has_nft: true };

			var disableFoBtn = E('button', {
				'type': 'button',
				'class': 'obs-btn',
				'click': function() {
					var isAcct = !!(rtr.acct_enabled != null ? rtr.acct_enabled : (rtr.nf_conntrack_acct !== 0));
					var clashUrl = rtr.clash_api_url || (snap.diagnostics && snap.diagnostics.clash_status && snap.diagnostics.clash_status.api_url) || null;
					var clashSec = rtr.clash_secret || null;
					api.callSetConfig(
						!!rtr.dns_log_enabled,
						isAcct,
						ctx.state.pollMs,
						rtr.history_path || '/tmp/observatory_history.json',
						true,
						clashUrl,
						clashSec
					).then(function(res) {
						ui.addNotification(null, E('p', (res && res.message) || 'Flow Offloading отключен, QoS переприменён'), 'info');
						ctx.fetchLimits();
						ctx.pollOnce();
					}).catch(function(err) {
						ui.addNotification(null, E('p', 'Ошибка отключения Flow Offloading: ' + err.message), 'danger');
					});
				}
			}, 'Отключить Flow Offloading и применить QoS');

			var warningBox = lim.flow_offloading ? obsAlertBox(
				'warn',
				'Включён Flow Offloading — правила QoS и блокировки обходятся',
				'В настройках Firewall включён Software/Hardware Flow Offloading: ускоренные соединения обходят правила nftables. Отключите его, чтобы ограничения скорости и сетевые блокировки работали стабильно.',
				[disableFoBtn],
				'12px'
			) : null;

			var nftWarningBox = (lim.has_nft === false) ? obsAlertBox(
				'warn',
				'Утилита nft (nftables) не обнаружена',
				'Ограничения сохраняются в UCI, но не могут быть применены в ядре до установки nftables.',
				null,
				'12px'
			) : null;

			var limErrBox = lim.error ? obsAlertBox(
				'error',
				'Ошибка QoS / UCI',
				String(lim.error),
				null,
				'12px'
			) : null;

			function renderQosFallbackBox() {
				var curLim = ctx.state.limitsData || lim || {};
				var needFallback = !!(
					(curLim.qos_fallback_reason && String(curLim.qos_fallback_reason).trim() !== '') ||
					(curLim.qos_engine_active === 'nft_police' && curLim.qos_engine_configured !== 'nft' && !curLim.has_tc)
				);
				if (!needFallback) return null;
				var reasonTxt = curLim.qos_fallback_reason ? ('Причина: ' + curLim.qos_fallback_reason + '. ') : '';
				var installBtn = E('button', {
					'type': 'button',
					'class': 'obs-btn',
					'click': function() {
						if (ctx.openSettingsPackages) ctx.openSettingsPackages();
						else ctx.switchTab('settings');
					}
				}, 'Установить компоненты QoS в Настройках →');
				return obsAlertBox(
					'warn',
					'Шейпинг tc HTB недоступен — используется резервный режим nftables policing',
					reasonTxt + 'Установите пакеты OpenWrt kmod-sched-core, kmod-ifb и tc-tiny. Режим nftables policing ограничивает скорость отбрасыванием лишних пакетов, тогда как tc HTB обеспечивает плавный шейпинг трафика.',
					[installBtn],
					'12px'
				);
			}
			var qosFallbackWrap = E('div', { 'id': 'sm-limits-qos-fallback-wrap' }, utils.notNull([renderQosFallbackBox()]));

			var editRule = ctx.state.editingRuleId ? (lim.rules || []).filter(function(r) { return r.id === ctx.state.editingRuleId; })[0] : null;
			var pre = (!editRule && ctx.state.prefillLimit) ? ctx.state.prefillLimit : null;

			function findRuleMeta(rt) {
				for (var i = 0; i < utils.RULE_TYPES.length; i++) {
					if (utils.RULE_TYPES[i].id === rt) return utils.RULE_TYPES[i];
				}
				return utils.RULE_TYPES[0];
			}

			var currentRuleType = findRuleMeta((editRule && editRule.rule_type) ? editRule.rule_type : ((pre && pre.rule_type) ? pre.rule_type : 'speed')).id;
			var currentUnit = utils.SPEED_UNITS[ctx.state.limitSpeedUnit] ? ctx.state.limitSpeedUnit : 'kbps';
			var domainsHintEl = null;

			if (ctx.state.lastEditRuleId !== ctx.state.editingRuleId) {
				ctx.state.lastEditRuleId = ctx.state.editingRuleId;
				delete ctx.state.limitsDraftDays;
			}
			var selDays = ctx.state.limitsDraftDays;
			if (!selDays) {
				selDays = {};
				((editRule && editRule.days) ? editRule.days : 'mon,tue,wed,thu,fri,sat,sun').split(/[,\s]+/).forEach(function(d) {
					if (d) selDays[d.toLowerCase()] = true;
				});
				ctx.state.limitsDraftDays = selDays;
			}

			var initialTarget = editRule ? (editRule.target || '') : (pre ? (pre.target || '') : '');

			var allOpt = E('option', { 'value': 'all' }, '🌐 Вся сеть (все LAN-клиенты / 0.0.0.0/0)');
			if (initialTarget === 'all') allOpt.selected = true;
			var clientOpts = [
				E('option', { 'value': '' }, '— Выберите устройство или область —'),
				allOpt
			];
			clients.forEach(function(c) {
				var val = c.mac && c.mac !== '' ? c.mac : c.ip;
				var lbl = (c.hostname || c.ip) + ' (' + c.ip + (c.mac ? (' / ' + c.mac) : '') + ')';
				var opt = E('option', { 'value': val }, lbl);
				if (initialTarget && (val === initialTarget || c.ip === initialTarget))
					opt.selected = true;
				clientOpts.push(opt);
			});

			var hintStyle = 'font-size:11.5px;color:var(--obs-text3);margin-top:3px;';
			var fieldLabelStyle = 'display:block;margin-bottom:4px;';

			var nameIn = E('input', {
				'type': 'text',
				'class': 'obs-inp',
				'style': 'width:100%;',
				'placeholder': 'Например: Детский YouTube на ночь',
				'value': editRule ? editRule.name : (pre ? (pre.name || '') : '')
			});
			var targetHint = E('div', { 'style': hintStyle }, '');

			function refreshTargetModeHints() {
				if (currentRuleType === 'block_domains') {
					var tv = targetIn ? targetIn.value.trim().toLowerCase() : '';
					var isAllTarget = (tv === '' || tv === 'all' || tv === '*');
					if (isAllTarget) {
						targetHint.textContent = 'all = глобальный dnsmasq Sinkhole; или выберите устройство слева для фильтрации только его трафика.';
						if (domainsHintEl)
							domainsHintEl.textContent = 'Режим «Вся сеть (all)»: dnsmasq отдаёт 0.0.0.0 / :: на домен и все поддомены во всей сети. Чтобы браузеры не обходили правило через DoH/DoT, добавьте также Anti-DoH/DoT.';
					} else {
						targetHint.textContent = 'Выбрано устройство/подсеть: домены блокируются через nftables только для этой цели (остальная сеть работает как обычно).';
						if (domainsHintEl) {
							domainsHintEl.textContent = lim.has_dnsmasq_nftset
								? 'Режим устройства (dnsmasq-full nftset + nftables): IP домена и его поддоменов динамически добавляются в nftables для выбранной цели. Рекомендуется также Anti-DoH/DoT для этого устройства.'
								: 'Режим устройства (nftables IP-набор): IP собираются через резолв и живой DNS-лог dnsmasq (включите логирование DNS в Настройках или установите dnsmasq-full для мгновенного nftset поддоменов).';
						}
					}
				} else {
					targetHint.textContent = 'Поддерживаются: all, IPv4/IPv6, подсеть CIDR или MAC.';
				}
			}

			var targetIn = E('input', {
				'type': 'text',
				'class': 'obs-inp obs-mono',
				'style': 'width:100%;',
				'placeholder': 'all, IP (192.168.1.x), подсеть (/24) или MAC',
				'value': initialTarget,
				'input': refreshTargetModeHints
			});
			var clientPick = E('select', {
				'class': 'obs-inp',
				'style': 'width:100%;',
				'change': function(ev) {
					if (ev.target.value) {
						targetIn.value = ev.target.value;
						if (nameIn.value.trim() === '') {
							if (ev.target.value === 'all') {
								nameIn.value = findRuleMeta(currentRuleType).badge + ' (Вся сеть)';
							} else {
								var picked = clients.filter(function(c) { return (c.mac === ev.target.value || c.ip === ev.target.value); })[0];
								if (picked) nameIn.value = picked.hostname || picked.ip;
							}
						}
						refreshTargetModeHints();
					}
				}
			}, clientOpts);

			var initDlKbps = editRule ? (Number(editRule.dl_kbps) || 0) : 10000;
			var initUlKbps = editRule ? (Number(editRule.ul_kbps) || 0) : 5000;

			var dlLabel = E('span', { 'class': 'obs-label', 'style': fieldLabelStyle }, 'Лимит Download (' + utils.SPEED_UNITS[currentUnit].label + ', 0=нет)');
			var ulLabel = E('span', { 'class': 'obs-label', 'style': fieldLabelStyle }, 'Лимит Upload (' + utils.SPEED_UNITS[currentUnit].label + ', 0=нет)');
			var dlHint = E('div', { 'class': 'obs-mono', 'style': hintStyle }, '');
			var ulHint = E('div', { 'class': 'obs-mono', 'style': hintStyle }, '');

			function formatEquivHint(rawVal, unitKey) {
				var k = utils.unitToKbps(rawVal, unitKey);
				if (k <= 0) return '0 = без ограничения';
				var kbs = k / 8;
				var bytesStr = (kbs >= 1000)
					? ((Math.round((kbs / 1000) * 100) / 100) + ' МБ/с')
					: ((Math.round(kbs * 10) / 10) + ' КБ/с');
				var bitsStr = (k >= 1000)
					? (k + ' Кбит/с · ' + (Math.round((k / 1000) * 100) / 100) + ' Мбит/с')
					: (k + ' Кбит/с');
				return '= ' + bitsStr + ' · ' + bytesStr;
			}

			var dlIn = E('input', {
				'type': 'number',
				'min': '0',
				'step': 'any',
				'class': 'obs-inp obs-mono',
				'style': 'width:100%;',
				'value': utils.kbpsToUnitStr(initDlKbps, currentUnit),
				'input': function() { dlHint.textContent = formatEquivHint(dlIn.value, currentUnit); }
			});
			var ulIn = E('input', {
				'type': 'number',
				'min': '0',
				'step': 'any',
				'class': 'obs-inp obs-mono',
				'style': 'width:100%;',
				'value': utils.kbpsToUnitStr(initUlKbps, currentUnit),
				'input': function() { ulHint.textContent = formatEquivHint(ulIn.value, currentUnit); }
			});

			function refreshSpeedLabelsAndHints() {
				var u = utils.SPEED_UNITS[currentUnit] || utils.SPEED_UNITS.kbps;
				dlLabel.textContent = 'Лимит Download (' + u.label + ', 0=нет)';
				ulLabel.textContent = 'Лимит Upload (' + u.label + ', 0=нет)';
				dlHint.textContent = formatEquivHint(dlIn.value, currentUnit);
				ulHint.textContent = formatEquivHint(ulIn.value, currentUnit);
			}
			refreshSpeedLabelsAndHints();

			var speedCellUpdaters = [];
			var unitSel = E('select', {
				'class': 'obs-inp',
				'style': 'width:100%;',
				'change': function(ev) {
					var newUnit = utils.SPEED_UNITS[ev.target.value] ? ev.target.value : 'kbps';
					var dlK = utils.unitToKbps(dlIn.value, currentUnit);
					var ulK = utils.unitToKbps(ulIn.value, currentUnit);
					currentUnit = newUnit;
					ctx.state.limitSpeedUnit = newUnit;
					try { localStorage.setItem('sm_limit_unit_v1', newUnit); } catch (e) {}
					dlIn.value = utils.kbpsToUnitStr(dlK, currentUnit);
					ulIn.value = utils.kbpsToUnitStr(ulK, currentUnit);
					refreshSpeedLabelsAndHints();
					speedCellUpdaters.forEach(function(fn) { fn(currentUnit); });
				}
			}, ['kbps', 'mbps', 'KBps', 'MBps'].map(function(uk) {
				var o = E('option', { 'value': uk }, utils.SPEED_UNITS[uk].label);
				if (uk === currentUnit) o.selected = true;
				return o;
			}));

			var speedRow = E('div', {
				'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;padding:0 14px 14px;'
			}, [
				E('div', {}, [E('span', { 'class': 'obs-label', 'style': fieldLabelStyle }, 'Единица измерения'), unitSel]),
				E('div', {}, [dlLabel, dlIn, dlHint]),
				E('div', {}, [ulLabel, ulIn, ulHint])
			]);

			var domainsIn = E('textarea', {
				'class': 'obs-inp obs-mono',
				'rows': '3',
				'style': 'width:100%;resize:vertical;line-height:1.45;',
				'placeholder': 'youtube.com, tiktok.com, vk.com, doubleclick.net'
			}, (editRule && editRule.domains) ? editRule.domains : ((pre && pre.domains) ? pre.domains : ''));

			function mergeCsvTokens(existingStr, addedStr) {
				var seen = {};
				var out = [];
				function addPart(s) {
					String(s || '').split(/[\s,;]+/).forEach(function(tok) {
						var t = tok.trim().toLowerCase();
						if (t && !seen[t]) {
							seen[t] = true;
							out.push(t);
						}
					});
				}
				addPart(existingStr);
				addPart(addedStr);
				return out.join(', ');
			}

			domainsHintEl = E('div', { 'style': hintStyle }, '');
			var domainsSection = E('div', { 'style': 'padding:0 14px 14px;' }, [
				E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px;align-items:center;' }, [
					E('span', { 'class': 'obs-label', 'style': 'margin-right:4px;' }, 'Категории:')
				].concat(utils.DOMAIN_PRESETS.map(function(p) {
					return E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'click': function() {
							domainsIn.value = mergeCsvTokens(domainsIn.value, p.domains);
							if (nameIn.value.trim() === '') nameIn.value = 'Блок: ' + p.label;
						}
					}, [icons.svg('plus', { class: 'obs-inline-icon' }), p.label]);
				})).concat([
					E('button', {
						'type': 'button',
						'class': 'obs-chip danger',
						'aria-pressed': 'true',
						'click': function() { domainsIn.value = ''; }
					}, 'Очистить')
				])),
				E('div', {}, [
					E('span', { 'class': 'obs-label', 'style': fieldLabelStyle }, 'Домены для блокировки (через запятую или с новой строки)'),
					domainsIn,
					domainsHintEl
				])
			]);

			var portsIn = E('input', {
				'type': 'text',
				'class': 'obs-inp obs-mono',
				'style': 'width:100%;',
				'placeholder': '80,443,6881-6999',
				'value': (editRule && editRule.ports) ? editRule.ports : ''
			});
			var protoSel = E('select', { 'class': 'obs-inp', 'style': 'width:100%;' }, [
				E('option', { 'value': 'tcpudp' }, 'TCP + UDP'),
				E('option', { 'value': 'tcp' }, 'Только TCP'),
				E('option', { 'value': 'udp' }, 'Только UDP')
			]);
			protoSel.value = (editRule && editRule.proto) ? editRule.proto : 'tcpudp';

			var portsSection = E('div', { 'style': 'padding:0 14px 14px;' }, [
				E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px;align-items:center;' }, [
					E('span', { 'class': 'obs-label', 'style': 'margin-right:4px;' }, 'Пресеты:')
				].concat(utils.PORT_PRESETS.map(function(p) {
					return E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'click': function() {
							var hadPorts = portsIn.value.trim() !== '';
							portsIn.value = mergeCsvTokens(portsIn.value, p.ports).replace(/,\s+/g, ',');
							if (!hadPorts)
								protoSel.value = p.proto;
							else if (protoSel.value !== p.proto)
								protoSel.value = 'tcpudp';
							if (nameIn.value.trim() === '') nameIn.value = 'Порты: ' + p.label;
						}
					}, [icons.svg('plus', { class: 'obs-inline-icon' }), p.label]);
				})).concat([
					E('button', {
						'type': 'button',
						'class': 'obs-chip danger',
						'aria-pressed': 'true',
						'click': function() { portsIn.value = ''; }
					}, 'Очистить')
				])),
				E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:10px;' }, [
					E('div', { 'style': 'flex:0 0 180px;min-width:150px;' }, [E('span', { 'class': 'obs-label', 'style': fieldLabelStyle }, 'Протокол'), protoSel]),
					E('div', { 'style': 'flex:1 1 280px;min-width:220px;' }, [
						E('span', { 'class': 'obs-label', 'style': fieldLabelStyle }, 'Порты или диапазоны через запятую (до 24 шт.)'),
						portsIn,
						E('div', { 'style': hintStyle }, 'Примеры: 443 или 6881-6999,51413')
					])
				])
			]);

			var blockDohChk = E('input', { 'type': 'checkbox' });
			blockDohChk.checked = editRule ? !!editRule.block_doh : true;
			var dnsNoteEl = E('div', {});
			var dnsChkWrap = E('label', { 'style': 'display:flex;align-items:center;gap:6px;margin-top:8px;cursor:pointer;font-size:12px;' }, [
				blockDohChk,
				'Дополнительно блокировать известные DoH-серверы (8.8.8.8, 1.1.1.1, 9.9.9.9, AdGuard, Quad9, NextDNS и др.) по IPv4/IPv6:443'
			]);
			var dnsOptsSection = E('div', { 'style': 'padding:0 14px 14px;' }, [dnsNoteEl, dnsChkWrap]);

			var inetNoteSection = E('div', { 'style': 'padding:0 14px 14px;' }, [
				obsAlertBox(
					'warn',
					'Полный Kill Switch (блокировка доступа в интернет)',
					'Блокирует весь транзитный трафик (WAN и VPN-туннели) для указанного устройства, подсети или всей сети. После применения доступ в интернет пропадёт, но локальная сеть LAN и веб-интерфейс роутера останутся доступны.',
					null,
					null
				)
			]);

			var typeDescNote = E('div', { 'style': 'font-size:11.5px;color:var(--obs-text3);padding:10px 14px 0;' }, '');
			var typeBtns = {};

			function syncRuleTypeUI() {
				var meta = findRuleMeta(currentRuleType);
				Object.keys(typeBtns).forEach(function(k) {
					typeBtns[k].setAttribute('aria-pressed', k === currentRuleType ? 'true' : 'false');
				});
				typeDescNote.textContent = meta.desc;

				speedRow.style.display = (currentRuleType === 'speed') ? '' : 'none';
				domainsSection.style.display = (currentRuleType === 'block_domains') ? '' : 'none';
				portsSection.style.display = (currentRuleType === 'block_ports') ? '' : 'none';
				dnsOptsSection.style.display = (currentRuleType === 'block_dns' || currentRuleType === 'block_doh') ? '' : 'none';
				inetNoteSection.style.display = (currentRuleType === 'block_internet') ? '' : 'none';

				targetIn.disabled = false;
				clientPick.disabled = false;
				if (currentRuleType === 'block_domains' && targetIn.value.trim() === '') {
					targetIn.value = 'all';
					clientPick.value = 'all';
				}
				refreshTargetModeHints();

				if (currentRuleType === 'block_dns') {
					dnsChkWrap.style.display = 'flex';
					dnsNoteEl.innerHTML = '';
					dnsNoteEl.appendChild(obsAlertBox(
						'warn',
						'Полная блокировка DNS для устройства',
						'Блокирует клиентский порт 53 к самому роутеру (chain input_qos) и наружу (chain forward_qos), а также DoT (порт 853). Без DNS устройство не сможет разрешать новые доменные имена и открывать сайты.',
						null,
						null
					));
				} else if (currentRuleType === 'block_doh') {
					dnsChkWrap.style.display = 'none';
					dnsNoteEl.innerHTML = '';
					dnsNoteEl.appendChild(obsAlertBox(
						'info',
						'Принудительный локальный DNS (Anti-Bypass)',
						'Разрешает штатный локальный DNS роутера (dnsmasq), но жёстко режет прямой выход к внешним DNS:53, DoT:853 и встроенному списку публичных DoH-серверов (Google, Cloudflare, Quad9, AdGuard, OpenDNS, NextDNS).',
						null,
						null
					));
				}
			}

			var typeBar = E('div', {
				'style': 'display:flex;flex-wrap:wrap;gap:6px;padding:10px 14px;border-bottom:1px solid var(--obs-line);background:var(--obs-bg2);'
			}, utils.RULE_TYPES.map(function(rt) {
				var btn = E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'aria-pressed': rt.id === currentRuleType ? 'true' : 'false',
					'click': function() {
						currentRuleType = rt.id;
						syncRuleTypeUI();
					}
				}, rt.label);
				typeBtns[rt.id] = btn;
				return btn;
			}));

			var schedChk = E('input', { 'type': 'checkbox' });
			schedChk.checked = editRule ? !!editRule.schedule_enabled : false;

			var startIn = E('input', { 'type': 'time', 'class': 'obs-inp obs-mono', 'value': editRule ? editRule.start_time : '22:00' });
			var endIn = E('input', { 'type': 'time', 'class': 'obs-inp obs-mono', 'value': editRule ? editRule.end_time : '07:00' });

			var daysWrap = E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:4px;' }, utils.DAYS_ORDER.map(function(d) {
				var btn = E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'aria-pressed': selDays[d.key] ? 'true' : 'false',
					'click': function() {
						selDays[d.key] = !selDays[d.key];
						btn.setAttribute('aria-pressed', selDays[d.key] ? 'true' : 'false');
					}
				}, d.label);
				return btn;
			}));

			var saveBtn = E('button', {
				'type': 'button',
				'class': 'obs-btn',
				'click': function() {
					var rt = currentRuleType;
					var target = targetIn.value.trim();
					if (!target && rt === 'block_domains')
						target = 'all';
					if (!target) {
						ui.addNotification(null, E('p', 'Укажите цель: all, IP, подсеть (CIDR) или MAC'), 'warning');
						return;
					}

					var dlKbps = 0;
					var ulKbps = 0;
					var domainsStr = '';
					var portsStr = '';
					var protoStr = 'tcpudp';
					var blockDohVal = false;

					if (rt === 'speed') {
						dlKbps = utils.unitToKbps(dlIn.value, currentUnit);
						ulKbps = utils.unitToKbps(ulIn.value, currentUnit);
						if (dlKbps <= 0 && ulKbps <= 0) {
							ui.addNotification(null, E('p', 'Укажите лимит Download или Upload больше 0'), 'warning');
							return;
						}
					} else if (rt === 'block_domains') {
						domainsStr = mergeCsvTokens(domainsIn.value, '').replace(/,\s+/g, ',');
						if (!domainsStr) {
							ui.addNotification(null, E('p', 'Укажите хотя бы один домен для блокировки или выберите категорию'), 'warning');
							return;
						}
					} else if (rt === 'block_ports') {
						portsStr = String(portsIn.value || '').trim();
						protoStr = protoSel.value || 'tcpudp';
						if (!portsStr) {
							ui.addNotification(null, E('p', 'Укажите хотя бы один порт или диапазон (например 80,443)'), 'warning');
							return;
						}
						var portTokens = portsStr.split(/[,;\s]+/).filter(Boolean);
						var invalidToken = null;
						for (var pi = 0; pi < portTokens.length; pi++) {
							var ptok = portTokens[pi];
							var pm = ptok.match(/^([0-9]{1,5})(-([0-9]{1,5}))?$/);
							if (!pm) { invalidToken = ptok; break; }
							var p1 = parseInt(pm[1], 10);
							if (p1 < 1 || p1 > 65535) { invalidToken = ptok; break; }
							if (pm[3]) {
								var p2 = parseInt(pm[3], 10);
								if (p2 < p1 || p2 > 65535) { invalidToken = ptok; break; }
							}
						}
						if (invalidToken) {
							ui.addNotification(null, E('p', 'Неверный порт или диапазон: "' + invalidToken + '". Порты должны быть от 1 до 65535, а начало диапазона не больше конца (например: 80,443,1000-2000).'), 'danger');
							return;
						}
						portsStr = portTokens.join(',');
					} else if (rt === 'block_dns') {
						blockDohVal = !!blockDohChk.checked;
					} else if (rt === 'block_doh') {
						blockDohVal = true;
					}

					var daysList = utils.DAYS_ORDER.filter(function(d) { return selDays[d.key]; }).map(function(d) { return d.key; }).join(',');
					if (schedChk.checked && !daysList) {
						ui.addNotification(null, E('p', 'Выберите хотя бы один день недели для расписания или отключите расписание'), 'warning');
						return;
					}
					var defaultRuleName = findRuleMeta(rt).badge + (target === 'all' ? ' (Вся сеть)' : (' ' + target));
					api.callSaveLimitRule(
						ctx.state.editingRuleId || '',
						nameIn.value.trim() || defaultRuleName,
						true,
						rt,
						target,
						dlKbps,
						ulKbps,
						domainsStr,
						portsStr,
						protoStr,
						blockDohVal,
						schedChk.checked,
						daysList || 'mon,tue,wed,thu,fri,sat,sun',
						startIn.value || '22:00',
						endIn.value || '07:00'
					).then(function(res) {
						var okSaved = !!(res && (res.ok !== false || res.id));
						var notifType = (res && res.ok === false) ? 'danger' : 'info';
						ui.addNotification(null, E('p', (res && res.message) || (okSaved ? 'Правило сохранено' : 'Не удалось сохранить правило')), notifType);
						if (res && res.limits && Array.isArray(res.limits.rules))
							ctx.state.limitsData = res.limits;
						if (okSaved) {
							delete ctx.state.limitsDraftDays;
							ctx.state.editingRuleId = '';
							ctx.state.prefillLimit = null;
							ctx.state.limitsFormOpen = false;
							if (!(res && res.limits && Array.isArray(res.limits.rules)))
								ctx.fetchLimits();
							ctx.renderTab();
						}
					}).catch(function(err) {
						ui.addNotification(null, E('p', 'Ошибка сохранения: ' + err.message), 'danger');
					});
				}
			}, editRule ? 'Сохранить изменения' : 'Добавить правило');

			var isFormVisible = !!(ctx.state.limitsFormOpen || editRule || pre);
			var cancelEditBtn = isFormVisible ? E('button', {
				'type': 'button',
				'class': 'obs-btn ghost',
				'click': function() {
					delete ctx.state.limitsDraftDays;
					ctx.state.editingRuleId = '';
					ctx.state.prefillLimit = null;
					ctx.state.limitsFormOpen = false;
					ctx.renderTab();
				}
			}, editRule ? 'Отмена' : (pre ? 'Сброс' : 'Свернуть')) : null;

			syncRuleTypeUI();

			function renderQosEngineBadge(curLim) {
				var engineActive = curLim.qos_engine_active || (curLim.has_tc ? 'tc_htb' : 'nft_police');
				var isTc = (engineActive === 'tc_htb' || engineActive === 'tc');
				var qdiscLabel = curLim.has_cake ? ' + cake' : (curLim.has_fq_codel ? ' + fq_codel' : '');
				var engineLabel = isTc ? ('Shaping: tc HTB' + qdiscLabel) : 'Policing: nftables limit';
				var engineContent = [engineLabel];
				if (curLim.qos_fallback_reason) engineContent.push(icons.svg('alert', { class: 'obs-inline-icon' }));
				var tone = curLim.qos_fallback_reason ? 'warn' : (isTc ? 'ok' : 'info');
				var engineTitle = curLim.qos_fallback_reason
					? ('Fallback: ' + curLim.qos_fallback_reason + ' — tc HTB недоступен, используется nftables policing')
					: (isTc
						? 'tc HTB + fq_codel сглаживает всплески трафика без жёсткого сброса пакетов (избегает TCP sawtooth)'
						: 'nftables limit policing: жёсткое отбрасывание пакетов при превышении порога');
				return obsTintPill(engineContent, tone, engineTitle);
			}

			function renderQosEngineSelector(curLim) {
				var configured = curLim.qos_engine_configured || 'auto';
				var opts = [
					{ id: 'auto', label: 'Авто (tc → nft)' },
					{ id: 'tc', label: 'tc Shaping' },
					{ id: 'nft', label: 'nft Policing' }
				];
				return E('div', {
					'style': 'display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap;',
					'title': 'Выбор движка QoS: tc Shaping (HTB + fq_codel) сглаживает очередь и избегает TCP sawtooth / потерь пакетов, в отличие от nftables policing'
				}, opts.map(function(opt) {
					var active = (configured === opt.id);
					return E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'aria-pressed': active ? 'true' : 'false',
						'click': function() {
							if (active) return;
							var curSnap = ctx.state.snapshot || {};
							var curRtr = curSnap.router || ctx.state.routerStatus || {};
							var curCfg = curSnap.config || ctx.state.config || {};
							var isAcct = !!(curRtr.acct_enabled != null ? curRtr.acct_enabled : (curRtr.nf_conntrack_acct !== 0));
							var clashUrl = curCfg.clash_api_url || curRtr.clash_api_url || (curSnap.diagnostics && curSnap.diagnostics.clash_status && curSnap.diagnostics.clash_status.api_url) || null;
							var clashSec = curCfg.clash_secret || curRtr.clash_secret || null;
							api.callSetConfig(
								!!curRtr.dns_log_enabled,
								isAcct,
								ctx.state.pollMs,
								curRtr.history_path || '/tmp/observatory_history.json',
								false,
								clashUrl,
								clashSec,
								{ qos_engine: opt.id }
							).then(function(res) {
								if (res && res.ok === false) {
									ui.addNotification(null, E('p', res.message || 'Не удалось сменить движок QoS'), 'danger');
									return;
								}
								ui.addNotification(null, E('p', 'Режим QoS обновлён: ' + opt.label), 'info');
								ctx.fetchLimits();
								ctx.pollOnce();
							}).catch(function(err) {
								ui.addNotification(null, E('p', 'Ошибка смены QoS: ' + err.message), 'danger');
							});
						}
					}, opt.label);
				}));
			}

			function renderHeadBadges() {
				var curLim = ctx.state.limitsData || lim;
				var curClk = curLim.router_time
					? ('Время роутера: ' + curLim.router_time + (curLim.router_day ? (' (' + utils.formatDaysLabel(curLim.router_day) + ')') : ''))
					: '';
				var curNftCount = (curLim.applied_nft_count != null) ? curLim.applied_nft_count : (curLim.applied_count || 0);
				return utils.notNull([
					renderQosEngineBadge(curLim),
					curClk ? obsTintPill(curClk, 'info') : null,
					curLim.cron_active ? obsTintPill('Cron расписание активно', 'ok') : null,
					obsTintPill('nftables: ' + curNftCount + ' прав.', 'info'),
					(curLim.dnsmasq_blocked_domains && curLim.dnsmasq_blocked_domains > 0)
						? obsTintPill('dnsmasq sinkhole: ' + curLim.dnsmasq_blocked_domains + ' дом.', 'warn')
						: null,
					(curLim.nftset_domains_count && curLim.nftset_domains_count > 0)
						? obsTintPill('dnsmasq nftset: ' + curLim.nftset_domains_count + ' дом.', 'violet')
						: null
				]);
			}

			var formPanel = isFormVisible ? E('div', { 'id': 'sm-limits-form-panel', 'class': 'obs-panel', 'style': 'margin-bottom:14px;' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					E('span', { 'class': 'obs-label' }, editRule ? 'Редактирование правила ограничения' : 'Новое правило ограничения или блокировки'),
					E('div', { 'id': 'sm-limits-head-badges', 'class': 'right' }, renderHeadBadges())
				]),
				typeBar,
				typeDescNote,
				E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;padding:14px;' }, [
					E('div', {}, [E('span', { 'class': 'obs-label', 'style': fieldLabelStyle }, 'Область / устройство'), clientPick]),
					E('div', {}, [E('span', { 'class': 'obs-label', 'style': fieldLabelStyle }, 'Цель (all, IP, CIDR или MAC)'), targetIn, targetHint]),
					E('div', {}, [E('span', { 'class': 'obs-label', 'style': fieldLabelStyle }, 'Название правила'), nameIn])
				]),
				speedRow,
				domainsSection,
				portsSection,
				dnsOptsSection,
				inetNoteSection,
				E('div', { 'style': 'padding:12px 14px 14px;display:flex;flex-wrap:wrap;gap:14px;align-items:center;border-top:1px solid var(--obs-line);' }, [
					E('label', { 'style': 'display:flex;align-items:center;gap:6px;font-weight:600;cursor:pointer;font-size:12.5px;' }, [schedChk, 'Применять по расписанию']),
					E('div', { 'style': 'display:flex;align-items:center;gap:6px;' }, ['С:', startIn, 'До:', endIn]),
					daysWrap,
					E('div', { 'style': 'margin-left:auto;display:flex;gap:8px;' }, utils.notNull([saveBtn, cancelEditBtn]))
				])
			]) : null;

			if (isFormVisible && ctx.state.limitsScrollPending) {
				ctx.state.limitsScrollPending = false;
				if (ctx.state.limitsScrollTimer) {
					clearTimeout(ctx.state.limitsScrollTimer);
					ctx.state.limitsScrollTimer = null;
				}
				ctx.state.limitsScrollTimer = setTimeout(function() {
					ctx.state.limitsScrollTimer = null;
					var fp = document.getElementById('sm-limits-form-panel');
					if (fp && fp.scrollIntoView) fp.scrollIntoView({ behavior: 'smooth', block: 'start' });
				}, 30);
			}

			var rules = lim.rules || [];

			function renderRulesRows() {
				var q = String(ctx.state.limitsSearch || '').trim().toLowerCase();
				var filteredRules = q ? rules.filter(function(r) {
					var hay = [r.name, r.target, r.rule_type, r.domains, r.ports, r.status_reason, (r.resolved_ips || []).join(' ')].join(' ').toLowerCase();
					return hay.indexOf(q) !== -1;
				}) : rules;
				if (!filteredRules.length) {
					return [E('tr', {}, E('td', { 'colspan': '6', 'style': 'text-align:center;color:var(--obs-text3);padding:22px;' }, q ? 'Нет правил по поисковому запросу' : 'Правил ограничений и блокировок пока нет'))];
				}
				return filteredRules.map(function(r) {
					var rt = r.rule_type || 'speed';
					var meta = findRuleMeta(rt);
					var isMac = /^([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$/.test(String(r.target || ''));
					var noIpResolved = r.enabled && r.active_now && isMac && (!r.resolved_ips || r.resolved_ips.length === 0);
					var statusTitle = r.status_reason || (noIpResolved ? 'MAC-адрес сейчас отсутствует в ARP/DHCP/ip neigh — правило сработает когда устройство получит IP' : '');
					var stBadge = !r.enabled
						? obsTintPill('Выкл', 'dim', statusTitle)
						: (noIpResolved
							? obsTintPill('Нет IP', 'warn', statusTitle)
							: (r.active_now
								? obsTintPill('Активно', 'ok', statusTitle)
								: obsTintPill('Ожидание (расп.)', 'warn', statusTitle)));

					var paramCell;
					if (rt === 'speed') {
						var spdSpan = E('span', {}, '↓ ' + utils.fmtKbps(r.dl_kbps, currentUnit) + ' / ↑ ' + utils.fmtKbps(r.ul_kbps, currentUnit));
						speedCellUpdaters.push((function(el, dlVal, ulVal) {
							return function(u) {
								el.textContent = '↓ ' + utils.fmtKbps(dlVal, u) + ' / ↑ ' + utils.fmtKbps(ulVal, u);
							};
						})(spdSpan, r.dl_kbps, r.ul_kbps));
						paramCell = E('td', { 'class': 'obs-mono' }, spdSpan);
					} else if (rt === 'block_domains') {
						var domArr = String(r.domains || '').split(/[,\s]+/).filter(Boolean);
						var domPreview = domArr.slice(0, 4).join(', ') + (domArr.length > 4 ? (' +' + (domArr.length - 4)) : '');
						var isGlobalDom = !r.target || r.target === 'all';
						var domSub = isGlobalDom
							? ('dnsmasq Sinkhole (' + domArr.length + ' дом. → 0.0.0.0 / ::)')
							: ('nftables IP-набор' + (lim && lim.has_dnsmasq_nftset ? ' (dnsmasq nftset)' : '') + ' · ' + domArr.length + ' дом. (' + (r.domain_ips_count || 0) + ' IP)');
						paramCell = E('td', {}, [
							E('div', { 'class': 'obs-mono', 'style': 'font-size:11.5px;' }, domPreview || '—'),
							E('div', { 'style': 'font-size:10.5px;color:var(--obs-text3);' }, domSub)
						]);
					} else if (rt === 'block_dns') {
						paramCell = E('td', {}, [
							E('div', { 'style': 'font-size:11.5px;font-weight:600;' }, 'Порт 53 (input + forward) + DoT 853'),
							r.block_doh ? E('div', { 'style': 'font-size:10.5px;color:var(--obs-text3);' }, '+ Блокировка DoH IPv4/IPv6 (:443)') : null
						].filter(Boolean));
					} else if (rt === 'block_doh') {
						paramCell = E('td', {}, [
							E('div', { 'style': 'font-size:11.5px;font-weight:600;' }, 'Внешний 53 + DoT 853 + DoH IP'),
							E('div', { 'style': 'font-size:10.5px;color:var(--obs-text3);' }, 'Принудительный локальный DNS роутера')
						]);
					} else if (rt === 'block_ports') {
						paramCell = E('td', {}, [
							E('div', { 'class': 'obs-mono', 'style': 'font-size:11.5px;font-weight:600;' }, ((r.proto || 'tcpudp').toUpperCase()) + ': ' + (r.ports || '—')),
							E('div', { 'style': 'font-size:10.5px;color:var(--obs-text3);' }, 'Блокировка портов (forward)')
						]);
					} else {
						paramCell = E('td', {}, [
							E('div', { 'style': 'font-size:11.5px;font-weight:600;' }, 'Полная блокировка интернета (WAN/VPN)'),
							E('div', { 'style': 'font-size:10.5px;color:var(--obs-text3);' }, 'Локальная сеть LAN и роутер доступны')
						]);
					}

					var targetText = (r.target === 'all') ? 'all (вся сеть)' : r.target;
					if (r.resolved_ips && r.resolved_ips.length && r.target !== 'all')
						targetText += ' → ' + r.resolved_ips.join(', ');

					var hasHits = r.hits_pkts != null || r.hits_bytes != null;
					var isDropCounter = (rt === 'speed' || r.type === 'speed');
					var hitsCell = hasHits
						? E('td', {
							'class': 'obs-mono',
							'style': 'font-size:11px;',
							'title': isDropCounter ? 'Пакеты, превысившие лимит скорости и отброшенные (drop) шейпером' : ''
						}, utils.notNull([
							E('div', {}, String(Number(r.hits_pkts) || 0) + ' пак.'),
							E('div', { 'style': 'color:var(--obs-text3);' }, utils.fmtBytes(Number(r.hits_bytes) || 0)),
							isDropCounter ? E('div', { 'style': 'font-size:10px;font-weight:600;color:var(--obs-amber);' }, 'срезано (drop)') : null
						]))
						: E('td', { 'class': 'obs-mono', 'style': 'color:var(--obs-text3);' }, '—');

					var metaTone = meta.badgeCls === 'err' ? 'crit' : (meta.badgeCls || 'info');

					return E('tr', { 'class': r.enabled ? '' : 'obs-rule-off' }, [
						E('td', { 'class': 'h' }, [
							E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-weight:600;' }, [
								E('span', {}, r.name),
								obsTintPill(meta.badge, metaTone)
							]),
							E('div', { 'class': 'obs-mono', 'style': 'font-size:11px;margin-top:2px;color:var(--obs-text3);font-weight:400;' }, targetText)
						]),
						paramCell,
						E('td', {}, r.schedule_enabled
							? E('div', {}, [
								E('span', { 'class': 'obs-mono', 'style': 'font-weight:600;' }, r.start_time + ' – ' + r.end_time),
								E('div', { 'style': 'font-size:11px;color:var(--obs-text3);' }, utils.formatDaysLabel(r.days))
							])
							: E('span', { 'style': 'color:var(--obs-text3);' }, 'Постоянно')),
						E('td', {}, utils.notNull([
							stBadge,
							r.status_reason ? E('div', { 'style': 'font-size:10.5px;margin-top:2px;max-width:170px;color:var(--obs-text3);' }, r.status_reason) : null
						])),
						hitsCell,
						E('td', {}, E('div', { 'style': 'display:flex;gap:5px;flex-wrap:wrap;align-items:center;' }, [
							E('button', {
								'type': 'button',
								'class': 'obs-fw-toggle',
								'aria-pressed': r.enabled ? 'true' : 'false',
								'aria-label': (r.enabled ? 'Выключить' : 'Включить') + ' правило ' + (r.name || ''),
								'title': r.enabled ? 'Выключить правило' : 'Включить правило',
								'click': function() {
									api.callSaveLimitRule(
										r.id, r.name, !r.enabled, rt, r.target,
										r.dl_kbps || 0, r.ul_kbps || 0, r.domains || '',
										r.ports || '', r.proto || 'tcpudp', !!r.block_doh,
										!!r.schedule_enabled, r.days, r.start_time, r.end_time
									).then(function(res) {
										if (res && res.ok === false) {
											ui.addNotification(null, E('p', res.message || 'Не удалось переключить правило'), 'danger');
											return;
										}
										if (res && res.limits && Array.isArray(res.limits.rules)) ctx.state.limitsData = res.limits;
										else ctx.fetchLimits();
										ctx.renderTab();
									}).catch(function(err) {
										ui.addNotification(null, E('p', 'Ошибка переключения: ' + err.message), 'danger');
									});
								}
							}),
							E('button', {
								'type': 'button',
								'class': 'obs-chip',
								'click': function() {
									ctx.state.prefillLimit = null;
									ctx.state.editingRuleId = r.id;
									ctx.state.limitsFormOpen = true;
									ctx.state.limitsScrollPending = true;
									ctx.renderTab();
								}
							}, 'Изм.'),
							ctx.renderConfirmBtn({
								key: 'del_rule_' + r.id,
								label: 'Удалить',
								btnClass: 'obs-chip danger',
								title: 'Удалить правило ограничения',
								onConfirm: function() {
									api.callDeleteLimitRule(r.id).then(function(res) {
										if (res && res.ok === false) {
											ui.addNotification(null, E('p', res.message || 'Не удалось удалить правило'), 'danger');
											return;
										}
										if (res && res.limits && Array.isArray(res.limits.rules)) ctx.state.limitsData = res.limits;
										else ctx.fetchLimits();
										ctx.renderTab();
									}).catch(function(err) {
										ui.addNotification(null, E('p', 'Ошибка удаления: ' + err.message), 'danger');
									});
								}
							})
						]))
					]);
				});
			}

			var rulesSearchInput = E('input', {
				'type': 'search',
				'class': 'obs-inp',
				'style': 'min-width:190px;',
				'placeholder': 'Поиск правил (имя, IP, домен)...',
				'value': ctx.state.limitsSearch || '',
				'input': function(ev) {
					ctx.state.limitsSearch = ev.target.value;
					var tb = document.getElementById('sm-limits-tbody');
					if (tb) L.dom.content(tb, renderRulesRows());
				}
			});

			var toggleFormBtn = E('button', {
				'type': 'button',
				'class': isFormVisible ? 'obs-chip' : 'obs-btn',
				'aria-pressed': isFormVisible ? 'true' : 'false',
				'click': function() {
					if (isFormVisible) {
						delete ctx.state.limitsDraftDays;
						ctx.state.editingRuleId = '';
						ctx.state.prefillLimit = null;
						ctx.state.limitsFormOpen = false;
					} else {
						ctx.state.limitsFormOpen = true;
						ctx.state.limitsScrollPending = true;
					}
					ctx.renderTab();
				}
			}, [icons.svg(isFormVisible ? 'close' : 'plus', { class: 'obs-inline-icon' }), isFormVisible ? 'Скрыть форму' : 'Добавить правило']);

			function renderEngineBar() {
				var curLim = ctx.state.limitsData || lim;
				return [renderQosEngineBadge(curLim), renderQosEngineSelector(curLim)];
			}

			var rulesPanel = E('div', { 'class': 'obs-panel' }, [
				E('div', { 'class': 'obs-panel-head' }, [
					E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;' }, [
						E('span', { 'class': 'obs-label' }, 'Ограничения QoS (' + rules.length + ')'),
						E('div', { 'id': 'sm-limits-engine-bar', 'style': 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;' }, renderEngineBar())
					]),
					E('div', { 'class': 'right' }, [
						rulesSearchInput,
						toggleFormBtn,
						E('button', {
							'type': 'button',
							'class': 'obs-btn ghost',
							'click': function() {
								api.callApplyLimitsNow().then(function(res) {
									if (res && res.ok === false) {
										ui.addNotification(null, E('p', res.message || res.error || 'Ошибка применения правил'), 'danger');
										return;
									}
									if (res && Array.isArray(res.rules)) ctx.state.limitsData = res;
									else ctx.fetchLimits();
									var nftCnt = (res && (res.applied_nft_count != null ? res.applied_nft_count : res.applied_count)) || 0;
									var dnsCnt = (res && res.dnsmasq_blocked_domains) ? (', dnsmasq доменов: ' + res.dnsmasq_blocked_domains) : '';
									var nftsetCnt = (res && res.nftset_domains_count) ? (', nftset доменов: ' + res.nftset_domains_count) : '';
									ui.addNotification(null, E('p', 'Правила перепроверены и применены (nft: ' + nftCnt + dnsCnt + nftsetCnt + ')'), 'info');
									ctx.renderTab();
								}).catch(function(err) {
									ui.addNotification(null, E('p', 'Ошибка применения: ' + err.message), 'danger');
								});
							}
						}, 'Применить сейчас')
					])
				]),
				E('div', { 'style': 'overflow-x:auto;' }, [
					E('table', { 'class': 'obs-tbl' }, [
						E('thead', {}, E('tr', {}, [
							E('th', {}, 'Имя / Тип / Цель'),
							E('th', {}, 'Параметры ограничения'),
							E('th', {}, 'Расписание'),
							E('th', {}, 'Статус'),
							E('th', {}, 'Сработало'),
							E('th', {}, 'Действия')
						])),
						E('tbody', { 'id': 'sm-limits-tbody' }, renderRulesRows())
					])
				])
			]);

			ctx.lastLimitsRenderRulesRows = renderRulesRows;
			ctx.lastLimitsRenderHeadBadges = renderHeadBadges;
			ctx.lastLimitsRenderEngineBar = renderEngineBar;
			ctx.lastLimitsRenderQosFallback = function() {
				return utils.notNull([renderQosFallbackBox()]);
			};

			return E('div', {}, utils.notNull([warningBox, nftWarningBox, qosFallbackWrap, limErrBox, formPanel, rulesPanel]));
		}

		ctx.updateLimitsInPlace = function() {
			var qfb = document.getElementById('sm-limits-qos-fallback-wrap');
			if (qfb && ctx.lastLimitsRenderQosFallback) {
				L.dom.content(qfb, ctx.lastLimitsRenderQosFallback());
			}
			var tb = document.getElementById('sm-limits-tbody');
			if (tb && ctx.lastLimitsRenderRulesRows) {
				L.dom.content(tb, ctx.lastLimitsRenderRulesRows());
			}
			var hb = document.getElementById('sm-limits-head-badges');
			if (hb && ctx.lastLimitsRenderHeadBadges) {
				L.dom.content(hb, ctx.lastLimitsRenderHeadBadges());
			}
			var eb = document.getElementById('sm-limits-engine-bar');
			if (eb && ctx.lastLimitsRenderEngineBar) {
				L.dom.content(eb, ctx.lastLimitsRenderEngineBar());
			}
		};

		return {
			buildLimitsTab: buildLimitsTab,
			updateLimitsInPlace: ctx.updateLimitsInPlace
		};
	}
});
