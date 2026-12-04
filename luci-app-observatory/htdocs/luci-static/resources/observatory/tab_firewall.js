'use strict';
'require baseclass';
'require ui';
'require observatory.api as api';
'require observatory.utils as utils';
'require observatory.icons as icons';

var FW_POLICIES = ['ACCEPT', 'REJECT', 'DROP'];

function createFirewallTab(ctx) {
	var state = ctx.state;
	if (!state.fwToggling) state.fwToggling = {};
	if (!state.fwFwdToggling) state.fwFwdToggling = {};
	if (!state.fwPendingToggle) state.fwPendingToggle = {};

	function clearFwPendingToggle(ruleId) {
		if (!ruleId || !state.fwPendingToggle) return;
		var cur = state.fwPendingToggle[ruleId];
		if (cur && cur.timer) clearTimeout(cur.timer);
		delete state.fwPendingToggle[ruleId];
	}

	var activeModalKeyHandler = null;

	function ensureFirewallData(force) {
		if (ctx.fetchFirewallData) {
			ctx.fetchFirewallData(!!force);
			return;
		}
		if (state.firewallLoading && !force) return;
		if (!api.callGetFirewallData) return;
		state.firewallLoading = true;
		api.callGetFirewallData().then(function(res) {
			state.firewallLoading = false;
			if (res && typeof res === 'object') state.firewallData = res;
			updateFirewallInPlace();
		}).catch(function(err) {
			state.firewallLoading = false;
			state.firewallData = { ok: false, error: (err && err.message) ? err.message : 'rpc_error', zones: [], rules: [] };
			updateFirewallInPlace();
		});
	}

	function zonePolicyCls(act) {
		var a = String(act || '').toLowerCase();
		if (a === 'accept') return 'accept';
		if (a === 'reject') return 'reject';
		if (a === 'drop') return 'drop';
		if (a === 'masq' || a === 'masquerade') return 'masq';
		return 'drop';
	}

	function ruleActionColor(act) {
		var a = String(act || '').toLowerCase();
		if (a === 'accept') return 'var(--obs-mint)';
		if (a === 'drop') return 'var(--obs-red)';
		if (a === 'reject') return 'var(--obs-amber)';
		return 'var(--obs-cyan)';
	}

	function policyAccentStyle(pol, active) {
		if (!active) return null;
		var p = String(pol || '').toUpperCase();
		if (p === 'ACCEPT') return 'background:var(--sm-success-bg);color:var(--obs-mint);';
		if (p === 'REJECT') return 'background:var(--sm-danger-bg);color:var(--obs-red);';
		if (p === 'DROP') return 'background:var(--sm-warning-bg);color:var(--obs-amber);';
		return null;
	}

	function fmtInt(n) {
		var v = Math.round(Number(n) || 0);
		try {
			return v.toLocaleString('ru-RU');
		} catch (e) {
			return String(v);
		}
	}

	function isForwardAllowed(fwData, srcZone, dstName) {
		if (!srcZone || !dstName || srcZone.name === dstName) return false;
		if (Array.isArray(srcZone.forward_to) && srcZone.forward_to.indexOf(dstName) >= 0)
			return true;
		if (Array.isArray(srcZone.forwardings)) {
			for (var i = 0; i < srcZone.forwardings.length; i++) {
				var f = srcZone.forwardings[i];
				if (f && f.dest === dstName && f.enabled) return true;
			}
		}
		if (fwData && Array.isArray(fwData.forwardings)) {
			for (var j = 0; j < fwData.forwardings.length; j++) {
				var g = fwData.forwardings[j];
				if (g && g.src === srcZone.name && g.dest === dstName && g.enabled) return true;
			}
		}
		return false;
	}

	function syncLocalForwardingState(fwData, srcZone, dstName, enabled) {
		if (!srcZone || !dstName) return;
		var list = Array.isArray(srcZone.forward_to) ? srcZone.forward_to.slice() : [];
		var idx = list.indexOf(dstName);
		if (enabled && idx < 0) list.push(dstName);
		if (!enabled && idx >= 0) list.splice(idx, 1);
		srcZone.forward_to = list;

		if (Array.isArray(srcZone.forwardings)) {
			var found = false;
			srcZone.forwardings.forEach(function(f) {
				if (f && f.dest === dstName) {
					f.enabled = !!enabled;
					found = true;
				}
			});
			if (!found && enabled) {
				srcZone.forwardings.push({ id: '', src: srcZone.name, dest: dstName, enabled: true });
			}
		}
		if (fwData && Array.isArray(fwData.forwardings)) {
			var foundTop = false;
			fwData.forwardings.forEach(function(f) {
				if (f && f.src === srcZone.name && f.dest === dstName) {
					f.enabled = !!enabled;
					foundTop = true;
				}
			});
			if (!foundTop && enabled) {
				fwData.forwardings.push({ id: '', src: srcZone.name, dest: dstName, enabled: true });
			}
		}
	}

	function closeZoneEditModal() {
		if (activeModalKeyHandler) {
			document.removeEventListener('keydown', activeModalKeyHandler);
			activeModalKeyHandler = null;
		}
		var existing = document.getElementById('sm-fw-zone-modal-root');
		if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
		state.fwZoneModalOpen = false;
	}

	function openZoneEditModal(zone, fwData) {
		if (!zone) return;
		closeZoneEditModal();

		var allZones = (fwData && Array.isArray(fwData.zones)) ? fwData.zones : [];
		var otherZones = allZones.filter(function(z2) { return z2 && z2.name && z2.name !== zone.name; });

		var draft = {
			id: zone.id || zone.name,
			name: zone.name || zone.id || 'zone',
			input: String(zone.input || 'REJECT').toUpperCase(),
			output: String(zone.output || 'ACCEPT').toUpperCase(),
			forward: String(zone.forward || 'REJECT').toUpperCase(),
			masq: !!zone.masq,
			mtu_fix: !!zone.mtu_fix,
			forward_to: {}
		};
		otherZones.forEach(function(z2) {
			draft.forward_to[z2.name] = isForwardAllowed(fwData, zone, z2.name);
		});

		var saving = false;
		state.fwZoneModalOpen = true;

		function buildPolicyRow(title, hint, fieldKey) {
			var segEl = E('div', { 'class': 'obs-fw-seg', 'role': 'group', 'aria-label': title });
			function refreshBtns() {
				segEl.innerHTML = '';
				FW_POLICIES.forEach(function(pol) {
					var isAct = (draft[fieldKey] === pol);
					var btn = E('button', {
						'type': 'button',
						'class': isAct ? 'active' : '',
						'aria-pressed': isAct ? 'true' : 'false',
						'style': policyAccentStyle(pol, isAct),
						'disabled': saving ? 'disabled' : null,
						'click': function() {
							if (saving) return;
							draft[fieldKey] = pol;
							refreshBtns();
						}
					}, pol);
					segEl.appendChild(btn);
				});
			}
			refreshBtns();

			return E('div', {
				'style': 'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:6px 0;border-bottom:1px solid var(--obs-line);'
			}, [
				E('div', { 'style': 'min-width:0;' }, [
					E('div', { 'style': 'font-size:var(--obs-text-md);font-weight:600;color:var(--obs-text);' }, title),
					E('div', { 'style': 'font-size:var(--obs-text-xs);color:var(--obs-text3);' }, hint)
				]),
				segEl
			]);
		}

		function buildSwitchRow(title, hint, fieldKey) {
			var sw = E('button', {
				'type': 'button',
				'class': 'obs-fw-toggle',
				'aria-pressed': draft[fieldKey] ? 'true' : 'false',
				'aria-label': title,
				'click': function() {
					if (saving) return;
					draft[fieldKey] = !draft[fieldKey];
					sw.setAttribute('aria-pressed', draft[fieldKey] ? 'true' : 'false');
				}
			});
			return E('div', {
				'style': 'display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 0;border-bottom:1px solid var(--obs-line);'
			}, [
				E('div', { 'style': 'min-width:0;' }, [
					E('div', { 'style': 'font-size:var(--obs-text-md);font-weight:600;color:var(--obs-text);' }, title),
					E('div', { 'style': 'font-size:var(--obs-text-xs);color:var(--obs-text3);' }, hint)
				]),
				sw
			]);
		}

		var fwdSection = null;
		if (otherZones.length) {
			var checksWrap = E('div', {
				'style': 'display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;'
			}, otherZones.map(function(z2) {
				var checked = !!draft.forward_to[z2.name];
				var cb = E('input', {
					'type': 'checkbox',
					'checked': checked ? 'checked' : null,
					'style': 'margin:0;accent-color:var(--obs-mint);cursor:pointer;',
					'change': function(ev) {
						if (saving) {
							ev.target.checked = !!draft.forward_to[z2.name];
							return;
						}
						draft.forward_to[z2.name] = !!ev.target.checked;
						lbl.style.borderColor = draft.forward_to[z2.name] ? 'var(--sm-success-border)' : 'var(--obs-line2)';
						lbl.style.background = draft.forward_to[z2.name] ? 'var(--sm-success-bg)' : 'var(--obs-bg2)';
						lbl.style.color = draft.forward_to[z2.name] ? 'var(--obs-mint)' : 'var(--obs-text2)';
					}
				});
				var lbl = E('label', {
					'style': 'display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border-radius:6px;cursor:pointer;user-select:none;font-size:var(--obs-text-sm);font-weight:600;border:1px solid ' +
						(checked ? 'var(--sm-success-border)' : 'var(--obs-line2)') +
						';background:' + (checked ? 'var(--sm-success-bg)' : 'var(--obs-bg2)') +
						';color:' + (checked ? 'var(--obs-mint)' : 'var(--obs-text2)') + ';'
				}, [
					cb,
					E('span', { 'class': 'obs-mono' }, '→ ' + z2.name)
				]);
				return lbl;
			}));

			fwdSection = E('div', { 'style': 'padding-top:4px;' }, [
				E('div', { 'style': 'font-size:var(--obs-text-md);font-weight:600;color:var(--obs-text);' }, 'Пересылка в зоны (forward_to)'),
				E('div', { 'style': 'font-size:var(--obs-text-xs);color:var(--obs-text3);margin-top:2px;' }, 'Разрешить трафику из зоны «' + draft.name + '» пересылаться в выбранные зоны назначения'),
				checksWrap
			]);
		}

		var cancelBtn = E('button', {
			'type': 'button',
			'class': 'obs-btn ghost',
			'click': function() {
				if (!saving) closeZoneEditModal();
			}
		}, 'Отмена');

		var saveBtn = E('button', {
			'type': 'button',
			'class': 'obs-btn',
			'disabled': !api.callSaveFirewallZone ? 'disabled' : null,
			'click': function() {
				if (saving || !api.callSaveFirewallZone) return;
				saving = true;
				saveBtn.disabled = true;
				cancelBtn.disabled = true;
				saveBtn.innerHTML = '';
				saveBtn.appendChild(icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }));
				saveBtn.appendChild(document.createTextNode('Применение...'));

				var fwdTargets = otherZones
					.filter(function(z2) { return !!draft.forward_to[z2.name]; })
					.map(function(z2) { return z2.name; });

				var payload = {
					id: draft.id,
					input: draft.input,
					output: draft.output,
					forward: draft.forward,
					masq: draft.masq,
					mtu_fix: draft.mtu_fix,
					forward_to: fwdTargets
				};

				api.callSaveFirewallZone(payload).then(function(res) {
					saving = false;
					if (res && res.ok === false) {
						saveBtn.disabled = false;
						cancelBtn.disabled = false;
						saveBtn.textContent = 'Сохранить и применить';
						ui.addNotification(null, E('p', res.message || res.error || 'Не удалось сохранить зону фаервола'), 'danger');
						return;
					}
					closeZoneEditModal();
					ui.addNotification(null, E('p', (res && res.message) || ('Зона «' + draft.name + '» сохранена и применена')), 'info');
					ensureFirewallData(true);
					if (ctx.pollOnce) ctx.pollOnce();
				}).catch(function(err) {
					saving = false;
					saveBtn.disabled = false;
					cancelBtn.disabled = false;
					saveBtn.textContent = 'Сохранить и применить';
					ui.addNotification(null, E('p', 'Ошибка сохранения зоны: ' + (err && err.message ? err.message : String(err))), 'danger');
				});
			}
		}, 'Сохранить и применить');

		var closeXBtn = E('button', {
			'type': 'button',
			'class': 'obs-chip',
			'aria-label': 'Закрыть',
			'style': 'padding:3px 9px;',
			'click': function() {
				if (!saving) closeZoneEditModal();
			}
		}, '✕');

		var nets = Array.isArray(zone.networks) ? zone.networks : [];
		var modalEl = E('div', {
			'class': 'obs-fw-modal',
			'role': 'dialog',
			'aria-modal': 'true',
			'aria-label': 'Настройка зоны ' + draft.name,
			'click': function(ev) { ev.stopPropagation(); }
		}, utils.notNull([
			E('div', {
				'style': 'display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding-bottom:10px;border-bottom:1px solid var(--obs-line);'
			}, [
				E('div', { 'style': 'min-width:0;' }, utils.notNull([
					E('div', { 'class': 'obs-label', 'style': 'margin-bottom:3px;' }, 'Редактор зоны фаервола (UCI / fw4)'),
					E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, utils.notNull([
						E('span', { 'style': 'font-size:var(--obs-text-lg);font-weight:700;color:var(--obs-text);' }, draft.name),
						nets.length ? E('span', { 'class': 'obs-pill dim', 'style': 'font-size:var(--obs-text-xs);font-family:var(--obs-mono);' }, nets.join(', ')) : null
					]))
				])),
				closeXBtn
			]),
			E('div', { 'style': 'display:flex;flex-direction:column;gap:4px;' }, [
				buildPolicyRow('INPUT (Входящий)', 'Трафик к самому роутеру из этой зоны', 'input'),
				buildPolicyRow('OUTPUT (Исходящий)', 'Трафик от роутера в эту зону', 'output'),
				buildPolicyRow('FORWARD (Транзит)', 'Внутризонный и транзитный трафик по умолчанию', 'forward'),
				buildSwitchRow('MASQ (NAT)', 'Включить маскарадинг (SNAT) для исходящего трафика через эту зону', 'masq'),
				buildSwitchRow('MTU Fix (MSS clamping)', 'Автоматическая корректировка TCP MSS для PPPoE/VPN туннелей', 'mtu_fix')
			]),
			fwdSection,
			E('div', {
				'style': 'display:flex;align-items:center;justify-content:flex-end;gap:8px;padding-top:10px;border-top:1px solid var(--obs-line);'
			}, [cancelBtn, saveBtn])
		]));

		var backdropEl = E('div', {
			'id': 'sm-fw-zone-modal-root',
			'class': 'obs-fw-modal-backdrop',
			'style': 'position:fixed;inset:0;z-index:9996;display:flex;align-items:center;justify-content:center;padding:16px;',
			'click': function() {
				if (!saving) closeZoneEditModal();
			}
		}, [modalEl]);

		activeModalKeyHandler = function(ev) {
			if (ev.key === 'Escape' && !saving) {
				ev.preventDefault();
				closeZoneEditModal();
			}
		};
		document.addEventListener('keydown', activeModalKeyHandler);

		var host = document.querySelector('.sm-wrap') || document.body;
		host.appendChild(backdropEl);
	}

	function renderZoneCards(fwData) {
		var zones = (fwData && Array.isArray(fwData.zones)) ? fwData.zones : [];
		if (!zones.length) return null;

		return E('div', { 'class': 'obs-zones', 'id': 'sm-fw-zones' }, zones.map(function(z) {
			var inPol = String(z.input || 'REJECT').toUpperCase();
			var outPol = String(z.output || 'ACCEPT').toUpperCase();
			var fwdPol = String(z.forward || 'REJECT').toUpperCase();

			var policyChips = [
				E('span', { 'class': 'obs-zt ' + zonePolicyCls(inPol) }, 'INPUT: ' + inPol),
				E('span', { 'class': 'obs-zt ' + zonePolicyCls(outPol) }, 'OUTPUT: ' + outPol),
				E('span', { 'class': 'obs-zt ' + zonePolicyCls(fwdPol) }, 'FWD: ' + fwdPol)
			];

			var featureChips = [];
			if (z.masq) featureChips.push(E('span', { 'class': 'obs-zt masq' }, 'MASQ'));
			if (z.mtu_fix) featureChips.push(E('span', { 'class': 'obs-zt masq' }, 'MTU Fix'));

			var nets = Array.isArray(z.networks) ? z.networks : [];
			var fwdTo = Array.isArray(z.forward_to) ? z.forward_to : [];

			var editBtn = E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'style': 'padding:2px 9px;font-size:var(--obs-text-xs);flex:none;',
				'title': 'Изменить политики и пересылки зоны ' + (z.name || ''),
				'click': function() {
					openZoneEditModal(z, fwData);
				}
			}, 'Изменить');

			var headRow = E('div', {
				'style': 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;'
			}, [
				E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;' }, [
					E('span', { 'class': 'zn' }, z.name || z.id || 'zone')
				].concat(featureChips)),
				editBtn
			]);

			var netsRow = nets.length ? E('div', {
				'style': 'display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:8px;font-size:var(--obs-text-xs);color:var(--obs-text3);'
			}, [E('span', {}, 'Сети:')].concat(nets.map(function(n) {
				return E('span', {
					'class': 'obs-mono',
					'style': 'padding:1px 6px;border-radius:4px;background:var(--obs-bg2);border:1px solid var(--obs-line);color:var(--obs-text2);font-size:var(--obs-text-xs);'
				}, n);
			}))) : null;

			var fwdRow = E('div', {
				'style': 'display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:7px;font-size:var(--obs-text-xs);color:var(--obs-text3);'
			}, fwdTo.length
				? [E('span', {}, 'Пересылка:')].concat(fwdTo.map(function(dst) {
					return E('span', { 'class': 'obs-zt accept', 'style': 'font-size:var(--obs-text-xs);padding:1px 6px;' }, '→ ' + dst);
				}))
				: [E('span', {}, 'Пересылка: нет')]
			);

			return E('div', { 'class': 'obs-zone', 'style': 'display:flex;flex-direction:column;' }, utils.notNull([
				headRow,
				E('div', { 'class': 'zf', 'style': 'margin-top:0;gap:5px;' }, policyChips),
				netsRow,
				fwdRow
			]));
		}));
	}

	function renderForwardingMatrix(fwData) {
		var zones = (fwData && Array.isArray(fwData.zones)) ? fwData.zones : [];
		if (zones.length < 2) return null;

		var headCells = [
			E('th', { 'style': 'text-align:left;min-width:130px;' }, 'Источник ↓ / Назначение →')
		].concat(zones.map(function(dstZ) {
			return E('th', { 'scope': 'col' }, dstZ.name || dstZ.id || '—');
		}));

		var bodyRows = zones.map(function(srcZ) {
			var rowCells = [
				E('th', { 'scope': 'row', 'style': 'text-align:left;white-space:nowrap;' }, (srcZ.name || srcZ.id || '—') + ' →')
			];

			zones.forEach(function(dstZ) {
				if (srcZ.name === dstZ.name) {
					rowCells.push(E('td', {}, E('span', {
						'class': 'obs-fw-mcell self',
						'title': srcZ.name + ' → ' + dstZ.name + ' (внутризонный трафик задаётся политикой FORWARD)',
						'aria-label': srcZ.name + ' в ' + dstZ.name + ' (та же зона)'
					}, '•')));
					return;
				}

				var cellKey = srcZ.name + '->' + dstZ.name;
				var busy = !!state.fwFwdToggling[cellKey];
				var allowed = isForwardAllowed(fwData, srcZ, dstZ.name);
				var canToggle = !!api.callToggleFirewallForwarding;

				var cellBtn = E('button', {
					'type': 'button',
					'class': 'obs-fw-mcell ' + (allowed ? 'accept' : 'reject'),
					'aria-pressed': allowed ? 'true' : 'false',
					'aria-label': srcZ.name + ' → ' + dstZ.name + ': ' + (allowed ? 'разрешено' : 'запрещено'),
					'title': busy
						? ('Применение ' + srcZ.name + ' → ' + dstZ.name + '...')
						: ((allowed ? 'Разрешено: ' : 'Запрещено: ') + srcZ.name + ' → ' + dstZ.name + ' (нажмите, чтобы ' + (allowed ? 'запретить' : 'разрешить') + ')'),
					'disabled': (busy || !canToggle) ? 'disabled' : null,
					'style': busy ? 'opacity:0.55;cursor:wait;' : null,
					'click': function() {
						if (state.fwFwdToggling[cellKey] || !api.callToggleFirewallForwarding) return;
						var prevAllowed = isForwardAllowed(fwData, srcZ, dstZ.name);
						var nextAllowed = !prevAllowed;
						state.fwFwdToggling[cellKey] = true;
						syncLocalForwardingState(fwData, srcZ, dstZ.name, nextAllowed);
						updateFirewallInPlace();

						api.callToggleFirewallForwarding(srcZ.name, dstZ.name, nextAllowed).then(function(res) {
							delete state.fwFwdToggling[cellKey];
							if (res && res.ok === false) {
								syncLocalForwardingState(fwData, srcZ, dstZ.name, prevAllowed);
								ui.addNotification(null, E('p', res.message || res.error || ('Не удалось изменить пересылку ' + srcZ.name + ' → ' + dstZ.name)), 'danger');
								updateFirewallInPlace();
								return;
							}
							ui.addNotification(null, E('p', (res && res.message) || ('Пересылка ' + srcZ.name + ' → ' + dstZ.name + (nextAllowed ? ' разрешена' : ' запрещена'))), 'info');
							updateFirewallInPlace();
							ensureFirewallData(true);
							if (ctx.pollOnce) ctx.pollOnce();
						}).catch(function(err) {
							delete state.fwFwdToggling[cellKey];
							syncLocalForwardingState(fwData, srcZ, dstZ.name, prevAllowed);
							ui.addNotification(null, E('p', 'Ошибка переключения пересылки: ' + (err && err.message ? err.message : String(err))), 'danger');
							updateFirewallInPlace();
						});
					}
				}, busy ? '…' : (allowed ? '✓' : '✕'));

				rowCells.push(E('td', {}, cellBtn));
			});

			return E('tr', {}, rowCells);
		});

		return E('div', { 'class': 'obs-panel', 'id': 'sm-fw-matrix-panel', 'style': 'margin-bottom:14px;' }, [
			E('div', { 'class': 'obs-panel-head' }, [
				E('span', { 'class': 'obs-label' }, 'Матрица пересылки зон · Источник → Назначение'),
				E('div', { 'class': 'right', 'style': 'font-size:var(--obs-text-xs);color:var(--obs-text3);gap:10px;' }, [
					E('span', { 'style': 'color:var(--obs-mint);font-weight:600;' }, '✓ разрешено'),
					E('span', { 'style': 'color:var(--obs-red);font-weight:600;' }, '✕ запрещено'),
					E('span', {}, 'клик по ячейке переключает правило')
				])
			]),
			E('div', { 'style': 'overflow-x:auto;padding:10px 14px;' }, [
				E('table', { 'class': 'obs-fw-matrix' }, [
					E('thead', {}, E('tr', {}, headCells)),
					E('tbody', {}, bodyRows)
				])
			])
		]);
	}

	function getFilteredRules(fwData) {
		var rules = (fwData && Array.isArray(fwData.rules)) ? fwData.rules : [];
		var hideOff = !!state.fwHideOff;
		var q = String(state.fwSearch || '').trim().toLowerCase();
		var gq = String(state.search || '').trim().toLowerCase();

		return rules.filter(function(r) {
			if (!r) return false;
			if (hideOff && !r.enabled) return false;
			var hay = [r.name, r.id, r.zone_label, r.src, r.dest, r.match, r.action, r.kind].join(' ').toLowerCase();
			if (q && hay.indexOf(q) < 0) return false;
			if (gq && hay.indexOf(gq) < 0) return false;
			return true;
		});
	}

	function renderRuleRows(fwData) {
		if (state.firewallLoading && !fwData) {
			return [
				E('tr', {}, E('td', { 'colspan': '7', 'style': 'padding:20px;text-align:center;color:var(--obs-text3);' },
					'Загрузка зон и счётчиков nftables (fw4)...'))
			];
		}

		var rows = getFilteredRules(fwData);
		if (!rows.length) {
			return [
				E('tr', {}, E('td', {
					'colspan': '7',
					'style': 'text-align:center;color:var(--obs-text3);padding:22px;'
				}, 'Правила не найдены — измените фильтр или обновите таблицу'))
			];
		}

		return rows.map(function(r) {
			var busy = !!(r.id && state.fwToggling[r.id]);
			var canToggle = !!(r.id && api.callToggleFirewallRule);
			var pendingEntry = (r.id && state.fwPendingToggle) ? state.fwPendingToggle[r.id] : null;
			var isConfirming = !!(pendingEntry && pendingEntry.expiresAt > Date.now() && !busy);
			if (pendingEntry && !isConfirming) clearFwPendingToggle(r.id);

			function executeRuleToggle(nextEnabled) {
				if (!r.id || state.fwToggling[r.id] || !api.callToggleFirewallRule) return;
				clearFwPendingToggle(r.id);
				state.fwToggling[r.id] = true;
				updateFirewallInPlace();

				api.callToggleFirewallRule(r.id, nextEnabled).then(function(res) {
					delete state.fwToggling[r.id];
					if (res && res.ok === false) {
						ui.addNotification(null, E('p', res.message || res.error || 'Не удалось переключить правило фаервола'), 'danger');
						updateFirewallInPlace();
						return;
					}
					r.enabled = nextEnabled;
					ui.addNotification(null, E('p', (res && res.message) || ('Правило «' + (r.name || r.id) + '» ' + (nextEnabled ? 'включено' : 'отключено'))), 'info');
					ensureFirewallData(true);
					if (ctx.pollOnce) ctx.pollOnce();
				}).catch(function(err) {
					delete state.fwToggling[r.id];
					ui.addNotification(null, E('p', 'Ошибка переключения правила: ' + (err && err.message ? err.message : String(err))), 'danger');
					updateFirewallInPlace();
				});
			}

			var toggleCellContent;
			if (isConfirming) {
				toggleCellContent = [
					E('span', {
						'class': 'obs-confirm-wrap sm-confirm-wrap',
						'style': 'display:inline-flex;align-items:center;gap:4px;white-space:nowrap;'
					}, [
						E('span', { 'class': 'sm-confirm-prompt', 'style': 'font-size:var(--obs-text-xs);' }, pendingEntry.nextEnabled ? 'Вкл?' : 'Выкл?'),
						E('button', {
							'type': 'button',
							'class': 'obs-btn danger',
							'style': 'padding:3px 8px;font-size:var(--obs-text-2xs);',
							'title': 'Подтвердить переключение правила «' + (r.name || r.id) + '»',
							'click': function(ev) {
								if (ev && ev.stopPropagation) ev.stopPropagation();
								executeRuleToggle(pendingEntry.nextEnabled);
							}
						}, 'Да'),
						E('button', {
							'type': 'button',
							'class': 'obs-btn ghost',
							'style': 'padding:3px 8px;font-size:var(--obs-text-2xs);',
							'click': function(ev) {
								if (ev && ev.stopPropagation) ev.stopPropagation();
								clearFwPendingToggle(r.id);
								refreshFwRowsOnly();
							}
						}, 'Нет')
					])
				];
			} else {
				toggleCellContent = [E('button', {
					'type': 'button',
					'class': 'obs-fw-toggle',
					'aria-pressed': r.enabled ? 'true' : 'false',
					'aria-label': (r.enabled ? 'Выключить' : 'Включить') + ' правило ' + (r.name || r.id || ''),
					'title': busy ? 'Применение правила...' : (r.enabled ? 'Отключить правило (потребуется подтверждение)' : 'Включить правило (потребуется подтверждение)'),
					'disabled': (busy || !canToggle) ? 'disabled' : null,
					'style': busy ? 'opacity:0.5;cursor:wait;' : null,
					'click': function(ev) {
						if (ev && ev.stopPropagation) ev.stopPropagation();
						if (!r.id || state.fwToggling[r.id] || !api.callToggleFirewallRule) return;
						clearFwPendingToggle(r.id);
						var nextEnabled = !r.enabled;
						var timer = setTimeout(function() {
							delete state.fwPendingToggle[r.id];
							refreshFwRowsOnly();
						}, 5000);
						state.fwPendingToggle[r.id] = {
							nextEnabled: nextEnabled,
							expiresAt: Date.now() + 5000,
							timer: timer
						};
						refreshFwRowsOnly();
					}
				})];
			}

			var zoneTxt = r.zone_label || [r.src || '*', r.dest || '*'].join(' → ');
			var actStr = String(r.action || (r.kind === 'redirect' ? 'DNAT' : '—')).toUpperCase();

			return E('tr', { 'class': r.enabled ? '' : 'obs-rule-off' }, [
				E('td', { 'style': 'white-space:nowrap;' }, toggleCellContent),
				E('td', { 'class': 'h' }, utils.notNull([
					E('span', {}, r.name || r.id || '—'),
					r.kind === 'redirect' ? E('span', {
						'class': 'obs-pill dim',
						'style': 'margin-left:6px;font-size:var(--obs-text-2xs);padding:1px 5px;'
					}, 'DNAT') : null
				])),
				E('td', {}, zoneTxt),
				E('td', { 'style': 'color:var(--obs-text3);' }, r.match || '—'),
				E('td', { 'style': 'color:' + ruleActionColor(actStr) + ';font-weight:600;' }, actStr),
				E('td', { 'class': 'num' }, fmtInt(r.packets)),
				E('td', { 'class': 'num' }, utils.fmtBytes(Number(r.bytes) || 0))
			]);
		});
	}

	function renderFwBodyContent() {
		var fwData = state.firewallData;
		var notices = [];

		if (fwData && fwData.ok === false) {
			notices.push(E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:12px;overflow:hidden;' }, [
				E('div', { 'class': 'obs-alert warn' }, [
					E('span', { 'class': 'sev' }, 'WARN'),
					E('div', {}, [
						E('div', { 'style': 'font-weight:600;' }, 'Не удалось получить правила фаервола (fw4)'),
						E('div', { 'style': 'font-size:var(--obs-text-sm);color:var(--obs-text3);' }, fwData.message || fwData.error || 'Проверьте доступность rpcd / getFirewallData.')
					])
				])
			]));
		} else if (fwData && fwData.engine === 'none') {
			notices.push(E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:12px;overflow:hidden;' }, [
				E('div', { 'class': 'obs-alert info' }, [
					E('span', { 'class': 'sev' }, 'INFO'),
					E('div', {}, [
						E('div', { 'style': 'font-weight:600;' }, 'Служба nftables / fw4 не активна'),
						E('div', { 'style': 'font-size:var(--obs-text-sm);color:var(--obs-text3);' }, 'Отображаются правила из /etc/config/firewall без живых счётчиков ядра.')
					])
				])
			]));
		}

		var hideOffBtn = E('button', {
			'type': 'button',
			'id': 'sm-fw-hide-off',
			'class': 'obs-chip',
			'aria-pressed': state.fwHideOff ? 'true' : 'false',
			'click': function() {
				state.fwHideOff = !state.fwHideOff;
				hideOffBtn.setAttribute('aria-pressed', state.fwHideOff ? 'true' : 'false');
				refreshFwRowsOnly();
			}
		}, 'скрыть отключённые');

		var searchIn = E('input', {
			'id': 'sm-fw-search',
			'type': 'search',
			'class': 'obs-inp',
			'style': 'width:200px;max-width:100%;',
			'placeholder': 'поиск правил / зон...',
			'value': state.fwSearch || '',
			'input': function(ev) {
				state.fwSearch = ev.target.value;
				refreshFwRowsOnly();
			}
		});

		var refreshBtn = E('button', {
			'type': 'button',
			'id': 'sm-fw-refresh',
			'class': 'obs-chip',
			'disabled': state.firewallLoading ? 'disabled' : null,
			'click': function() {
				ensureFirewallData(true);
			}
		}, state.firewallLoading ? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Обновление...'] : 'Обновить');

		var sum = (fwData && fwData.summary) || {};
		var dropInfo = (sum.drops_packets != null)
			? (' · drop: ' + fmtInt(sum.drops_packets) + ' пак. (' + utils.fmtBytes(Number(sum.drops_bytes) || 0) + ')')
			: '';

		var rulesPanel = E('div', { 'class': 'obs-panel' }, [
			E('div', { 'class': 'obs-panel-head' }, [
				E('span', { 'class': 'obs-label' }, 'Правила фильтрации · счётчики совпадений живые' + dropInfo),
				E('div', { 'class': 'right' }, [hideOffBtn, searchIn, refreshBtn])
			]),
			E('div', { 'style': 'overflow-x:auto;' }, [
				E('table', { 'class': 'obs-tbl', 'id': 'fw-tbl' }, [
					E('thead', {}, [
						E('tr', {}, [
							E('th', { 'style': 'width:46px;' }, 'Вкл'),
							E('th', {}, 'Имя'),
							E('th', {}, 'Зона →'),
							E('th', {}, 'Совпадение'),
							E('th', {}, 'Действие'),
							E('th', { 'class': 'num' }, 'Пакеты'),
							E('th', { 'class': 'num' }, 'Байты')
						])
					]),
					E('tbody', { 'id': 'sm-fw-rules-tbody' }, renderRuleRows(fwData))
				])
			])
		]);

		return utils.notNull(notices.concat([
			renderZoneCards(fwData),
			renderForwardingMatrix(fwData),
			rulesPanel
		]));
	}

	function refreshFwRowsOnly() {
		var tb = document.getElementById('sm-fw-rules-tbody');
		if (!tb) return;
		var rows = renderRuleRows(state.firewallData);
		tb.innerHTML = '';
		rows.forEach(function(tr) { tb.appendChild(tr); });
	}

	function updateFirewallInPlace() {
		if ((state.firewallSubtab || 'fw') === 'qos') {
			if (ctx.updateLimitsInPlace) ctx.updateLimitsInPlace();
			return;
		}
		if (ctx.hasOpenModal && ctx.hasOpenModal()) {
			return;
		}
		var bodyEl = document.getElementById('sm-fw-body');
		if (!bodyEl) return;
		var searchEl = document.getElementById('sm-fw-search');
		if ((searchEl && document.activeElement === searchEl) ||
			(ctx.isFormControlFocused && ctx.isFormControlFocused(bodyEl))) {
			refreshFwRowsOnly();
			return;
		}
		var nodes = renderFwBodyContent();
		bodyEl.innerHTML = '';
		nodes.forEach(function(n) { bodyEl.appendChild(n); });
	}

	function buildFirewallTab() {
		var subtab = state.firewallSubtab || 'fw';

		var subSwitcher = E('div', {
			'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:14px;'
		}, [
			E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'aria-pressed': subtab !== 'qos' ? 'true' : 'false',
				'click': function() {
					if (state.firewallSubtab === 'fw') return;
					state.firewallSubtab = 'fw';
					if (!state.firewallData && !state.firewallLoading) ensureFirewallData(false);
					if (ctx.renderTab) ctx.renderTab();
				}
			}, 'Фаервол (fw4)'),
			E('button', {
				'type': 'button',
				'class': 'obs-chip',
				'aria-pressed': subtab === 'qos' ? 'true' : 'false',
				'click': function() {
					if (state.firewallSubtab === 'qos') return;
					state.firewallSubtab = 'qos';
					if (ctx.fetchLimits) ctx.fetchLimits();
					if (ctx.renderTab) ctx.renderTab();
				}
			}, 'Ограничения и расписание (QoS)')
		]);

		if (subtab === 'qos') {
			var limitsEl = ctx.buildLimitsTab ? ctx.buildLimitsTab() : E('div', {}, 'QoS Limits недоступны');
			return E('div', {}, [subSwitcher, limitsEl]);
		}

		if (!state.firewallData && !state.firewallLoading) {
			setTimeout(function() { ensureFirewallData(false); }, 0);
		}

		return E('div', {}, [
			subSwitcher,
			E('div', { 'id': 'sm-fw-body' }, renderFwBodyContent())
		]);
	}

	return {
		buildFirewallTab: buildFirewallTab,
		updateFirewallInPlace: updateFirewallInPlace
	};
}

return baseclass.extend({
	create: createFirewallTab,
	createFirewallTab: createFirewallTab
});
