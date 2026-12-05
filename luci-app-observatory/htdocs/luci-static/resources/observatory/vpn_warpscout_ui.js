'use strict';
'require baseclass';
'require ui';
'require observatory.utils as utils';
'require observatory.icons as icons';
'require observatory.vpn_api as vpn_api';
'require observatory.truba_api as truba_api';

function createWarpscoutUi(ctx, h) {
	var state = ctx.state;
	state.warpscoutJobs = state.warpscoutJobs || {};
	state.wsInstall = state.wsInstall || { storage: 'flash' };
	state.wsAccount = state.wsAccount || { proxy_url: '', relay_url: '', bind_interface: '', ipv6: false };
	state.wsFindJunk = state.wsFindJunk || { gen_i1: 'quic', i1_sni: '', sample: 100, threshold: 95, jt: 3 };
	state.wsFindSni = state.wsFindSni || { transport: 'masque', threshold: 70, masque_attempts: 3, jt: 3 };
	state.wsScan = state.wsScan || {
		proto: 'awg', tun_ping: true, speed: false, ipv6: false, full: false, samples: 5,
		country: '', node: '', exclude_country: '', exclude_node: '', through: false, outer_endpoint: '', inner_proto: 'awg',
		gen_i1: 'quic', i1_sni: '', i1: '', gen_junk: true, jc: 6, jmin: 10, jmax: 50,
		padding: '16-128', rekey_after: '', rekey_timeout: '', reject_after: '', keepalive_timeout: '', max_handshakes: '', random_trailers: true, disable_cookies: false,
		masque_sni: '', masque_attempts: 3, target: '', port: '', sweep_ports: 'none', ping_target: '', tun_ping_count: 3,
		best_by: 'ping', timeout: 5, tunnel_jobs: 3, interface: ''
	};
	state.wsResultFilter = state.wsResultFilter || 'working';
	state.wsResultSort = state.wsResultSort || 'tun_ping';
	state.wsResultSearch = state.wsResultSearch || '';

	function isMasque(proto) { return String(proto || state.wsScan.proto).indexOf('masque') === 0; }
	function isAwg(proto) { var p = String(proto || state.wsScan.proto); return p === 'awg' || p === 'awg31'; }
	function field(obj, key, label, opts) {
		opts = opts || {};
		return h.formRow(label, h.inputField(obj, key, opts), opts.hint || '');
	}
	function select(obj, key, label, choices, onChange) { return h.formRow(label, h.selectField(obj, key, choices, onChange)); }
	function toggle(obj, key, label, onChange) {
		var cb = E('input', { 'type': 'checkbox', 'class': 'xui-cb' }); cb.checked = !!obj[key];
		cb.addEventListener('change', function() { obj[key] = cb.checked; if (onChange) onChange(cb.checked); });
		return E('label', { 'class': 'xui-checkbox obs-ws-toggle' }, [cb, E('span', {}, label)]);
	}
	function badge(text, cls) { return E('span', { 'class': 'obs-pill ' + (cls || 'dim') }, text); }
	function section(title, subtitle, children, actions) {
		return E('section', { 'class': 'xui-card obs-ws-section' }, utils.notNull([
			E('div', { 'class': 'xui-card-head' }, utils.notNull([
				E('div', { 'class': 'obs-ws-head-main' }, utils.notNull([
					E('div', { 'class': 'xui-section-title' }, title),
					subtitle ? E('div', { 'class': 'xui-card-sub' }, subtitle) : null
				])),
				actions ? E('div', { 'class': 'xui-toolbar-right' }, actions) : null
			])),
			E('div', { 'class': 'xui-card-body xui-wrap' }, utils.notNull(children))
		]));
	}
	function currentJob(key) { return state.warpscoutJobs[key] || null; }
	function jobRunning(key) { var j = currentJob(key); return j && j.status && j.status.state === 'running'; }
	function updateJobDom(key) {
		var job = currentJob(key);
		if (!job) return;
		var st = job.status || {};
		var root = document.getElementById('sm-ws-job-' + key);
		if (!root) return;
		var pct = st.progress != null ? Math.max(0, Math.min(100, Number(st.progress) || 0)) : (st.total > 0 ? Math.round((Number(st.done) || 0) * 100 / st.total) : 0);
		var bar = root.querySelector('.xui-progress > span'); if (bar) bar.style.width = pct + '%';
		var progress = root.querySelector('[data-job-progress]'); if (progress) progress.textContent = (st.done != null ? st.done : 0) + ' / ' + (st.total != null ? st.total : '…') + ' · ' + pct + '%';
		var phase = root.querySelector('[data-job-phase]'); if (phase) { phase.textContent = st.step || st.phase || st.state || 'running'; phase.className = 'obs-pill ' + (st.state === 'error' ? 'crit' : (st.state === 'done' ? 'ok' : 'info')); }
		var log = root.querySelector('[data-job-log]'); if (log) { log.textContent = (st.log_tail || []).join('\n'); log.scrollTop = log.scrollHeight; }
		if (st.state !== 'running') {
			root.querySelectorAll('[data-job-cancel]').forEach(function(b) { b.disabled = true; });
			if (st.result) {
				var result = root.querySelector('[data-job-result]');
				if (result && !result.childNodes.length) result.appendChild(buildJobResult(key, st.result));
			}
		}
		if (key === 'scan') updateResultsTable();
	}
	function runJob(key, op, params) {
		if (jobRunning(key)) return currentJob(key).promise;
		var job = state.warpscoutJobs[key] = { op: op, params: params || {}, status: { ok: true, op: op, state: 'running', progress: 0, done: 0, log_tail: [], endpoints: [] }, promise: null };
		h.refreshPanel(true);
		job.promise = vpn_api.runVpnJob(op, params || {}, {
			onProgress: function(st) {
				job.status = st || {};
				updateJobDom(key);
			}
		});
		job.promise.then(function(res) {
			job.result = res || {};
			if (!job.status || job.status.state === 'running') job.status = Object.assign({}, job.status, { state: 'done', result: res, progress: 100 });
			ui.addNotification(null, E('p', {}, op + ': операция завершена'), 'info');
			h.fetchWarpscoutStatus(true);
			if (op === 'warpscout-register' || op === 'warpscout-install') h.fetchVpnData(true);
			updateJobDom(key);
			if (key === 'scan') updateResultsTable();
		}).catch(function(err) {
			job.error = h.errorText(err);
			job.status = Object.assign({}, job.status, { state: 'error', error: job.error });
			h.notifyError('Ошибка ' + op, err);
			updateJobDom(key);
		});
		return job.promise;
	}
	function cancelJob(key, signal) {
		var job = currentJob(key);
		if (!job || !job.promise || !job.promise.cancel) return;
		job.promise.cancel(signal || 'TERM').then(function(res) {
			ui.addNotification(null, E('p', {}, res && res.signaled === false ? 'Остановка будет отправлена после запуска задачи' : 'Сигнал остановки отправлен'), 'warning');
		}).catch(function(err) { h.notifyError('Не удалось остановить задачу', err); });
	}
	function buildJobResult(key, result) {
		var box = E('div', { 'class': 'xui-alert info obs-ws-job-result' });
		if (result && result.ok === false) box.appendChild(E('div', {}, result.error || 'Операция завершилась с ошибкой'));
		else if (key === 'find-junk') {
			var best = result.best || result.awg || result;
			box.appendChild(E('div', {}, 'Лучшие AWG-параметры найдены и готовы к применению.'));
			box.appendChild(E('pre', { 'class': 'obs-px-code-block obs-mono' }, JSON.stringify(best, null, 2)));
			box.appendChild(E('button', { 'type': 'button', 'class': 'xui-btn primary', 'click': function() {
				['gen_i1', 'i1_sni', 'i1', 'jc', 'jmin', 'jmax'].forEach(function(k) { if (best[k] !== undefined && best[k] !== '') state.wsScan[k] = best[k]; });
				if (best.jc != null && Number(best.jc) > 0) state.wsScan.gen_junk = false;
				if (best.i1 === 'none') state.wsScan.gen_i1 = 'none';
				else if (best.i1) state.wsScan.gen_i1 = 'custom';
				h.refreshPanel(true); ui.addNotification(null, E('p', {}, 'Параметры применены к сканеру (автогенерация junk отключена)'), 'info');
			} }, 'Применить к сканеру'));
		} else if (key === 'find-sni') {
			var sni = result.sni || result.masque_sni || (result.best && result.best.sni) || '';
			box.appendChild(E('div', {}, 'Найденный SNI: ' + (sni || 'см. результат ниже')));
			box.appendChild(E('pre', { 'class': 'obs-px-code-block obs-mono' }, JSON.stringify(result, null, 2)));
			if (sni) box.appendChild(E('button', { 'type': 'button', 'class': 'xui-btn primary', 'click': function() { state.wsScan.masque_sni = sni; if (result.proto) state.wsScan.proto = result.proto; h.refreshPanel(true); ui.addNotification(null, E('p', {}, 'SNI применён к сканеру'), 'info'); } }, 'Применить SNI к сканеру'));
		} else if (key === 'scan' && result && result.warning) {
			box.className = 'xui-alert warn obs-ws-job-result';
			box.appendChild(E('div', {}, result.warning));
		} else if (key !== 'scan') box.appendChild(E('pre', { 'class': 'obs-px-code-block obs-mono' }, JSON.stringify(result, null, 2)));
		return box;
	}
	function buildJobPanel(key) {
		var job = currentJob(key);
		if (!job) return null;
		var st = job.status || {};
		var pct = st.progress != null ? Math.max(0, Math.min(100, Number(st.progress) || 0)) : 0;
		return E('div', { 'id': 'sm-ws-job-' + key, 'class': 'obs-ws-job' }, utils.notNull([
			E('div', { 'class': 'xui-toolbar' }, [
				E('div', { 'class': 'xui-toolbar-left' }, [E('span', { 'class': 'obs-pill ' + (st.state === 'error' ? 'crit' : (st.state === 'done' ? 'ok' : 'info')), 'data-job-phase': '' }, st.step || st.phase || st.state || 'running')]),
				E('div', { 'class': 'xui-toolbar-right' }, [E('span', { 'data-job-progress': '', 'class': 'obs-mono' }, (st.done || 0) + ' / ' + (st.total != null ? st.total : '…') + ' · ' + pct + '%'), E('button', { 'type': 'button', 'class': 'xui-btn sm danger', 'data-job-cancel': '', 'disabled': st.state !== 'running' ? 'disabled' : null, 'click': function() { cancelJob(key, key === 'scan' ? 'TERM' : 'INT'); } }, key === 'scan' ? '■ Остановить' : 'Остановить и взять лучший (SIGINT)')])
			]),
			E('div', { 'class': 'xui-progress', 'role': 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct) }, E('span', { 'style': 'width:' + pct + '%;' })),
			E('pre', { 'class': 'obs-ws-log obs-mono', 'data-job-log': '' }, (st.log_tail || []).join('\n')),
			st.result ? E('div', { 'data-job-result': '' }, buildJobResult(key, st.result)) : E('div', { 'data-job-result': '' }),
			st.error ? E('div', { 'class': 'xui-alert err' }, st.error) : null
		]));
	}
	function buildInstallSection() {
		var st = state.warpscoutStatus || {};
		var caps = (state.vpnData && state.vpnData.capabilities) || {};
		var installed = !!st.installed;
		var actions = [E('button', { 'type': 'button', 'class': 'xui-btn primary', 'disabled': jobRunning('install') || st.arch_supported === false ? 'disabled' : null, 'click': function() { runJob('install', 'warpscout-install', { storage: state.wsInstall.storage }); } }, installed ? 'Обновить WARP Scout' : 'Установить WARP Scout')];
		return section('Статус и установка WARP Scout', 'Регистрация WARP, поиск обхода DPI и потоковое сканирование эндпоинтов.', [
			st.error ? E('div', { 'class': 'xui-alert err' }, st.error) : null,
			E('div', { 'class': 'obs-ws-status-grid' }, [				E('div', {}, [E('span', { 'class': 'obs-label' }, 'Состояние'), E('div', {}, installed ? badge(st.version || 'установлен', 'ok') : badge('не установлен', 'warn'))]),
				E('div', {}, [E('span', { 'class': 'obs-label' }, 'Путь / хранилище'), E('code', {}, (st.path || '—') + ' · ' + String(st.storage || 'none').toUpperCase())]),
				E('div', {}, [E('span', { 'class': 'obs-label' }, 'Архитектура'), E('div', { 'class': 'obs-ws-arch' }, utils.notNull([badge(st.arch || st.arch_raw || 'unknown', st.arch_supported === false ? 'crit' : 'info'), st.arch_raw && st.arch_raw !== st.arch ? E('small', { 'class': 'sm-text-muted' }, ' (' + st.arch_raw + ')') : null]))]),
				E('div', {}, [E('span', { 'class': 'obs-label' }, 'Свободно'), E('div', { 'class': 'obs-mono' }, 'Flash ' + utils.fmtBytes((st.flash_free_kb != null ? st.flash_free_kb : caps.flash_free_kb || 0) * 1024) + ' · RAM ' + utils.fmtBytes((st.ram_free_kb != null ? st.ram_free_kb : caps.ram_free_kb || 0) * 1024))])
			]),
			st.arch_supported === false ? E('div', { 'class': 'xui-alert warn' }, 'Для этой архитектуры нет готового бинарника WARP Scout (например, armv7 не поддерживается).') : null,
			E('div', { 'class': 'obs-vpn-form-grid' }, [select(state.wsInstall, 'storage', 'Куда установить', [['flash', 'Flash — /usr/bin/warpscout (постоянно)'], ['ram', 'RAM — /tmp/warpscout (экономит Flash, до перезагрузки)']])]),
			buildJobPanel('install')
		], actions);
	}
	function register(fresh) {
		var p = {
			fresh: !!fresh,
			proxy: state.wsAccount.proxy_url || '',
			relay: state.wsAccount.relay_url || '',
			iface: state.wsAccount.bind_interface || '',
			ipv6: !!state.wsAccount.ipv6
		};
		runJob('register', 'warpscout-register', p);
	}
	function deleteAccount() {
		var del = E('button', { 'type': 'button', 'class': 'xui-btn danger' }, 'Удалить аккаунт');
		var modal = h.openModal({ title: 'Удалить WARP-аккаунт?', content: E('div', { 'class': 'xui-alert warn' }, 'Файл аккаунта и зарегистрированные ключи будут удалены с роутера.'), footer: [E('button', { 'type': 'button', 'class': 'xui-btn ghost', 'click': function() { modal.close(); } }, 'Отмена'), del] });
		del.addEventListener('click', function() {
			del.disabled = true;
			vpn_api.warpscoutDeleteAccount().then(function(res) { h.checkResponse(res, 'Удаление не выполнено'); modal.close(); ui.addNotification(null, E('p', {}, 'WARP-аккаунт удалён'), 'info'); h.fetchWarpscoutStatus(true); }).catch(function(err) { h.notifyError('Ошибка удаления аккаунта', err); del.disabled = false; });
		});
	}
	function buildAccountSection() {
		var account = (state.warpscoutStatus || {}).account || {};
		function profile(name, present, ip4, ip6) {
			return E('div', { 'class': 'obs-ws-profile' }, [E('div', {}, [badge(name, present ? 'ok' : 'dim'), E('strong', {}, present ? ' зарегистрирован' : ' нет')]), E('div', { 'class': 'obs-mono sm-text-muted' }, (ip4 || 'IPv4 —') + ' · ' + (ip6 || 'IPv6 —'))]);
		}
		return section('WARP-аккаунт', account.path || '/etc/observatory/warpscout-account.json', [
			!account.exists ? E('div', { 'class': 'xui-alert info' }, 'Аккаунт ещё не создан. Зарегистрируйте его перед сканированием.') : null,
			E('div', { 'class': 'obs-ws-profile-grid' }, [profile('WG / AWG', account.has_wg, account.ipv4, account.ipv6), profile('MASQUE', account.has_masque, account.masque_ipv4, account.masque_ipv6), profile('Outer · WARP-in-WARP', account.has_outer, account.outer_ipv4, account.outer_ipv6)]),
			account.id ? E('div', { 'class': 'obs-px-field-hint obs-mono' }, 'Account ID: ' + account.id) : null,
			E('div', { 'class': 'xui-toolbar-left' }, [
				E('button', { 'type': 'button', 'class': 'xui-btn primary', 'disabled': jobRunning('register') ? 'disabled' : null, 'click': function() { register(false); } }, 'Зарегистрировать / Ротировать ключи'),
				E('button', { 'type': 'button', 'class': 'xui-btn', 'disabled': jobRunning('register') ? 'disabled' : null, 'click': function() { register(true); } }, 'Создать с нуля (-fresh)'),
				E('button', { 'type': 'button', 'class': 'xui-btn danger', 'disabled': !account.exists ? 'disabled' : null, 'click': deleteAccount }, 'Удалить аккаунт')
			]),
			h.detailsBox('Обход блокировки API Cloudflare', [E('div', { 'class': 'obs-vpn-form-grid' }, [
				field(state.wsAccount, 'proxy_url', 'Proxy URL (-x)', { placeholder: 'socks5://127.0.0.1:10809', hint: 'SOCKS5/HTTP proxy только для API регистрации.' }),
				field(state.wsAccount, 'relay_url', 'Relay URL (-relay)', { placeholder: 'пусто = default; none = отключить' }),
				field(state.wsAccount, 'bind_interface', 'Bind interface (-I)', { placeholder: 'wan или eth0' })
			]), E('div', { 'class': 'xui-toolbar-left' }, [E('button', { 'type': 'button', 'class': 'xui-chip', 'click': function() { state.wsAccount.proxy_url = 'socks5://127.0.0.1:10809'; h.refreshPanel(true); } }, 'SOCKS5 127.0.0.1:10809'), toggle(state.wsAccount, 'ipv6', 'Использовать IPv6 (-6)')])], false),
			buildJobPanel('register')
		]);
	}
	function buildFinders() {
		return section('Поиск обхода DPI', 'Подбор junk-пакетов AmneziaWG или рабочего SNI для MASQUE. SIGINT сохраняет лучший найденный вариант.', [
			E('div', { 'class': 'obs-ws-finder-grid' }, [
				E('div', { 'class': 'obs-ws-finder' }, utils.notNull([E('strong', {}, 'AWG · find-junk'), E('div', { 'class': 'obs-vpn-form-grid' }, [
					select(state.wsFindJunk, 'gen_i1', 'Генератор I1 (-gen-i1)', [['quic', 'QUIC'], ['dns', 'DNS'], ['sip', 'SIP'], ['stun', 'STUN'], ['random', 'Random'], ['none', 'None'], ['custom', 'Custom']]),
					field(state.wsFindJunk, 'i1_sni', 'I1 SNI (-i1-sni)', { placeholder: 'cloudflare.com' }),
					field(state.wsFindJunk, 'sample', 'Сэмплов (-sample)', { type: 'number', min: 1 }),
					field(state.wsFindJunk, 'threshold', 'Порог успеха %', { type: 'number', min: 1, max: 100 }),
					field(state.wsFindJunk, 'jt', 'Потоки (-jt)', { type: 'number', min: 1, max: 64 })
				]), E('button', { 'type': 'button', 'class': 'xui-btn primary', 'disabled': jobRunning('find-junk') ? 'disabled' : null, 'click': function() {
					var fj = state.wsFindJunk;
					var p = { sample: fj.sample, threshold: fj.threshold, tunnel_jobs: fj.jt, i1_sni: fj.i1_sni || '' };
					if (fj.gen_i1 === 'none') p.i1 = 'none';
					else if (fj.gen_i1 !== 'custom') p.gen_i1 = fj.gen_i1;
					runJob('find-junk', 'warpscout-find-junk', p);
				} }, 'Найти junk-параметры'), buildJobPanel('find-junk')])),
				E('div', { 'class': 'obs-ws-finder' }, utils.notNull([E('strong', {}, 'MASQUE · find-sni'), E('div', { 'class': 'obs-vpn-form-grid' }, [
					select(state.wsFindSni, 'transport', 'Транспорт', [['masque', 'MASQUE H3 (QUIC)'], ['masque-h2', 'MASQUE H2 (TCP)']]),
					field(state.wsFindSni, 'threshold', 'Порог успеха %', { type: 'number', min: 1, max: 100 }),
					field(state.wsFindSni, 'masque_attempts', 'Попытки (-masque-attempts)', { type: 'number', min: 1, max: 20 }),
					field(state.wsFindSni, 'jt', 'Потоки (-jt)', { type: 'number', min: 1, max: 64 })
				]), E('button', { 'type': 'button', 'class': 'xui-btn primary', 'disabled': jobRunning('find-sni') ? 'disabled' : null, 'click': function() {
					var fs = state.wsFindSni;
					runJob('find-sni', 'warpscout-find-sni', { proto: fs.transport, threshold: fs.threshold, masque_attempts: fs.masque_attempts, tunnel_jobs: fs.jt });
				} }, 'Найти SNI'), buildJobPanel('find-sni')]))
			])
		]);
	}
	function scanParams() {
		var p = Object.assign({}, state.wsScan);
		p.sample = p.samples;
		p.iface = p.interface || '';
		if (p.gen_i1 === 'none') { p.gen_i1 = ''; p.i1 = 'none'; }
		else if (p.gen_i1 === 'custom') { p.gen_i1 = ''; }
		if (p.port === '' || p.port == null || Number(p.port) <= 0) delete p.port;
		if (isMasque(p.proto)) { p.country = ''; p.node = ''; p.exclude_country = ''; p.exclude_node = ''; p.through = ''; p.outer_endpoint = ''; }
		else if (!p.through) { p.through = ''; p.outer_endpoint = ''; p.inner_proto = ''; }
		else { p.through = p.outer_endpoint || ''; }
		return p;
	}
	function buildAwgObj() {
		return isAwg() ? { jc: state.wsScan.jc, jmin: state.wsScan.jmin, jmax: state.wsScan.jmax, i1: state.wsScan.gen_i1 === 'none' ? 'none' : (state.wsScan.i1 || '') } : {};
	}
	function buildAwg31Obj() {
		if (state.wsScan.proto !== 'awg31') return {};
		return {
			content_padding_addition: state.wsScan.padding,
			rekey_after_time: state.wsScan.rekey_after,
			rekey_timeout: state.wsScan.rekey_timeout,
			reject_after_time: state.wsScan.reject_after,
			keepalive_timeout: state.wsScan.keepalive_timeout,
			max_handshake_attempts: state.wsScan.max_handshakes,
			random_trailers: !!state.wsScan.random_trailers,
			disable_cookies: !!state.wsScan.disable_cookies
		};
	}
	function buildScannerConfig() {
		var cfg = state.wsScan;
		var masque = isMasque(cfg.proto);
		var locationFields = E('div', { 'class': 'obs-vpn-form-grid' + (masque ? ' obs-ws-disabled' : ''), 'title': masque ? 'MASQUE использует один выходной узел на запуск; фильтры локаций доступны только WG/AWG.' : '' }, [
			field(cfg, 'country', 'Страны (-country)', { placeholder: 'DE,NL,FI', disabled: masque }),
			field(cfg, 'node', 'Узлы IATA (-node)', { placeholder: 'FRA,AMS', disabled: masque }),
			field(cfg, 'exclude_country', 'Исключить страны', { placeholder: 'RU,US', disabled: masque }),
			field(cfg, 'exclude_node', 'Исключить узлы', { placeholder: 'SJC', disabled: masque })
		]);
		var advanced = [
			E('div', { 'class': 'obs-vpn-form-grid' }, [
				field(cfg, 'target', 'Target IP/CIDR (-target)', { placeholder: '162.159.192.0/24' }),
				field(cfg, 'port', 'Порт (-port)', { type: 'number', min: 1, max: 65535 }),
				select(cfg, 'sweep_ports', 'Sweep ports', [['none', 'none'], ['open', 'open'], ['all', 'all']]),
				field(cfg, 'ping_target', 'Ping target', { placeholder: '1.1.1.1' }),
				field(cfg, 'tun_ping_count', 'TUN ping count', { type: 'number', min: 1, max: 20 }),
				select(cfg, 'best_by', 'Лучшие по', [['ping', 'Ping'], ['speed', 'Speed']]),
				field(cfg, 'timeout', 'Timeout, сек', { type: 'number', min: 1, max: 120 }),
				field(cfg, 'tunnel_jobs', 'Tunnel jobs', { type: 'number', min: 1, max: 64 }),
				field(cfg, 'interface', 'Interface (-interface)', { placeholder: 'автоматически' })
			])
		];
		if (isAwg(cfg.proto)) advanced.unshift(E('div', { 'class': 'obs-vpn-form-grid' }, [
			select(cfg, 'gen_i1', 'I1 generator', [['quic', 'quic'], ['dns', 'dns'], ['sip', 'sip'], ['stun', 'stun'], ['random', 'random'], ['none', 'none'], ['custom', 'custom']]),
			field(cfg, 'i1_sni', 'I1 SNI'), field(cfg, 'i1', 'I1 custom'), field(cfg, 'jc', 'Jc', { type: 'number' }),
			field(cfg, 'jmin', 'Jmin', { type: 'number' }), field(cfg, 'jmax', 'Jmax', { type: 'number' })
		]), E('div', { 'class': 'xui-toolbar-left' }, [toggle(cfg, 'gen_junk', 'Генерировать junk (-gen-junk)')]));
		if (cfg.proto === 'awg31') advanced.unshift(E('div', { 'class': 'obs-vpn-form-grid' }, [
			field(cfg, 'padding', 'Padding (-padding)'), field(cfg, 'rekey_after', 'Rekey after'), field(cfg, 'rekey_timeout', 'Rekey timeout'),
			field(cfg, 'reject_after', 'Reject after'), field(cfg, 'keepalive_timeout', 'Keepalive timeout'), field(cfg, 'max_handshakes', 'Max handshakes', { type: 'number' })
		]), E('div', { 'class': 'xui-toolbar-left' }, [toggle(cfg, 'random_trailers', 'Random trailers'), toggle(cfg, 'disable_cookies', 'Disable cookies')]));
		if (masque) advanced.unshift(E('div', { 'class': 'obs-vpn-form-grid' }, [field(cfg, 'masque_sni', 'MASQUE SNI'), field(cfg, 'masque_attempts', 'MASQUE attempts', { type: 'number', min: 1, max: 20 })]));
		return section('Сканер эндпоинтов', 'Потоковые результаты scan -stream-json: TUN ping, потери и скорость появляются сразу.', [
			E('div', { 'class': 'xui-seg obs-ws-proto-seg' }, [['wg', 'WG'], ['awg', 'AmneziaWG'], ['awg31', 'AWG 3.1'], ['masque', 'MASQUE (H3)'], ['masque-h2', 'MASQUE H2 (TCP)']].map(function(p) {
				return E('button', { 'type': 'button', 'class': 'xui-seg-btn' + (cfg.proto === p[0] ? ' active' : ''), 'click': function() { cfg.proto = p[0]; h.refreshPanel(true); } }, p[1]);
			})),
			E('div', { 'class': 'obs-ws-quick-toggles' }, [toggle(cfg, 'tun_ping', 'TUN Ping & Loss (-P) · рекомендуется'), toggle(cfg, 'speed', 'Тест скорости (-speed)'), toggle(cfg, 'ipv6', 'IPv6 (-6)'), toggle(cfg, 'full', 'Полный скан (-f)')]),
			!cfg.full ? field(cfg, 'samples', 'Сэмплов на подсеть (-n)', { type: 'number', min: 1, max: 10000 }) : null,
			locationFields,
			E('div', { 'class': 'obs-ws-through' }, utils.notNull([toggle(cfg, 'through', 'WARP-in-WARP (-through)', function() { h.refreshPanel(true); }), cfg.through ? E('div', { 'class': 'obs-vpn-form-grid' }, [field(cfg, 'outer_endpoint', 'Outer endpoint ip:port', { placeholder: '162.159.192.1:2408' }), select(cfg, 'inner_proto', 'Внутренний протокол', [['wg', 'WG'], ['awg', 'AWG'], ['awg31', 'AWG 3.1']])]) : null, cfg.through ? E('small', { 'class': 'sm-text-muted' }, 'Можно нажать «Через этот узел» в любой строке результатов WG/AWG.') : null])),
			h.detailsBox('Параметры протокола и обхода', advanced, false),
			E('div', { 'class': 'xui-toolbar-left' }, [E('button', { 'type': 'button', 'class': 'xui-btn primary', 'disabled': jobRunning('scan') ? 'disabled' : null, 'click': function() { runJob('scan', 'warpscout-scan', scanParams()); } }, [icons.svg('play', { class: 'obs-inline-icon' }), 'Запустить скан']), E('button', { 'type': 'button', 'class': 'xui-btn danger', 'disabled': !jobRunning('scan') ? 'disabled' : null, 'click': function() { cancelJob('scan', 'TERM'); } }, [icons.svg('stop', { class: 'obs-inline-icon' }), 'Остановить'])]),
			buildJobPanel('scan')
		]);
	}
	function endpointOf(ep) {
		var direct = ep.endpoint || ep.address;
		if (direct) return String(direct);
		var host = ep.ip || ep.host || '';
		if (!host) return '—';
		return String(ep.port ? host + ':' + ep.port : host);
	}
	function numValue(obj, keys) { for (var i = 0; i < keys.length; i++) { if (obj[keys[i]] != null && obj[keys[i]] !== '') { var n = Number(obj[keys[i]]); if (isFinite(n)) return n; } } return 0; }
	function resultRows() {
		var job = currentJob('scan');
		var st = (job && job.status) || {};
		var res = (st.result && typeof st.result === 'object') ? st.result : ((job && job.result && typeof job.result === 'object') ? job.result : null);
		var pickSet = {};
		if (res && Array.isArray(res.picks)) res.picks.forEach(function(p) { if (p) pickSet[endpointOf(p)] = true; });
		var bestEp = (res && typeof res.best === 'string') ? res.best : '';
		var rawList = [];
		if (res && (Array.isArray(res.working) || Array.isArray(res.torn)) && st.state !== 'running') {
			rawList = (res.working || []).concat(res.torn || []);
		} else if (Array.isArray(st.endpoints)) {
			rawList = st.endpoints;
		}
		var list = rawList.map(function(ep) {
			if (!ep) return null;
			var key = endpointOf(ep);
			var isPick = !!(ep.pick || ep.is_pick || pickSet[key]);
			var isBest = !!(ep.best || (bestEp && key === bestEp));
			if (isPick === !!ep.pick && isBest === !!ep.best) return ep;
			return Object.assign({}, ep, { pick: isPick, best: isBest });
		});
		var q = state.wsResultSearch.toLowerCase();
		return list.filter(function(ep) {
			if (!ep) return false;
			if (state.wsResultFilter === 'picks' && !(ep.pick || ep.best || ep.is_pick)) return false;
			if (state.wsResultFilter === 'torn' && !(ep.torn || ep.is_torn)) return false;
			if (state.wsResultFilter === 'working' && (ep.working === false || ep.ok === false || ep.torn)) return false;
			return !q || JSON.stringify(ep).toLowerCase().indexOf(q) >= 0;
		}).sort(function(a, b) {
			var key = state.wsResultSort;
			var av = key === 'loss' ? numValue(a, ['loss_pct', 'loss']) : key === 'speed' ? numValue(a, ['speed_mbps', 'mbps', 'speed']) : key === 'ep_ping' ? numValue(a, ['ping_ms', 'ep_ping_ms', 'ep_ping', 'endpoint_ping']) : numValue(a, ['tun_ping_ms', 'tun_ping', 'ping_ms', 'ping']);
			var bv = key === 'loss' ? numValue(b, ['loss_pct', 'loss']) : key === 'speed' ? numValue(b, ['speed_mbps', 'mbps', 'speed']) : key === 'ep_ping' ? numValue(b, ['ping_ms', 'ep_ping_ms', 'ep_ping', 'endpoint_ping']) : numValue(b, ['tun_ping_ms', 'tun_ping', 'ping_ms', 'ping']);
			return key === 'speed' ? bv - av : av - bv;
		});
	}
	function fmtMs(ep, tun) { var n = tun ? numValue(ep, ['tun_ping_ms', 'tun_ping']) : numValue(ep, ['ping_ms', 'ep_ping_ms', 'ep_ping', 'endpoint_ping']); return n > 0 ? Math.round(n) + ' мс' : '—'; }
	function createInterfaceFromResult(ep) {
		var endpoint = endpointOf(ep);
		if (isMasque()) { openExportConfig(ep); return; }
		var draft = { name: state.wsScan.proto === 'wg' ? 'wg_warp' : 'awg_warp', outer_name: state.wsScan.through ? 'awg_outer' : '', proto: state.wsScan.proto, endpoint: endpoint, outer_endpoint: state.wsScan.through ? state.wsScan.outer_endpoint : '', outer_proto: state.wsScan.through ? 'awg' : '', inner_proto: state.wsScan.inner_proto || state.wsScan.proto, ipv6: state.wsScan.ipv6, mtu: 1280, route_mode: 'isolated', firewall_zone: 'obs_vpn', add_proxy_outbound: true, awg: buildAwgObj(), awg31: buildAwg31Obj() };
		var save = E('button', { 'type': 'button', 'class': 'xui-btn primary' }, 'Создать интерфейс');
		var result = E('div', {});
		var modal = h.openModal({ title: 'WARP ' + endpoint, content: E('div', { 'class': 'xui-form' }, utils.notNull([E('div', { 'class': 'xui-alert info' }, 'Будет создан OpenWrt kernel WG/AWG интерфейс с ключами зарегистрированного WARP-аккаунта.'), E('div', { 'class': 'obs-vpn-form-grid' }, [field(draft, 'name', 'Имя интерфейса', { maxlength: 15, hint: '1..15 символов [a-zA-Z0-9_], начинается с буквы' }), field(draft, 'mtu', 'MTU', { type: 'number' }), select(draft, 'route_mode', 'Маршрутизация', [['isolated', 'Изолированный (для Proxy)'], ['default', 'Весь трафик роутера'], ['manual', 'Вручную']]), field(draft, 'firewall_zone', 'Firewall zone')]), draft.outer_endpoint ? E('div', { 'class': 'xui-alert info' }, 'WARP-in-WARP через ' + draft.outer_endpoint) : null, h.checkboxField(draft, 'add_proxy_outbound', 'Добавить в Proxy Outbounds'), result])), footer: [E('button', { 'type': 'button', 'class': 'xui-btn ghost', 'click': function() { modal.close(); } }, 'Закрыть'), save] });
		save.addEventListener('click', function() {
			if (!/^[a-zA-Z][a-zA-Z0-9_]{0,14}$/.test(String(draft.name || ''))) { ui.addNotification(null, E('p', {}, 'Некорректное имя интерфейса (используйте только буквы, цифры и _)'), 'warning'); return; }
			save.disabled = true; save.textContent = 'Создание…';
			vpn_api.warpscoutCreateInterface(draft).then(function(res) {
				h.checkResponse(res, 'Создание не выполнено');
				result.innerHTML = ''; result.appendChild(E('div', { 'class': 'xui-alert info' }, ['Создан ' + res.name + ' · table ' + (res.ip4table || 'auto') + '. ', E('button', { 'type': 'button', 'class': 'xui-btn sm', 'click': function() { modal.close(); state.vpnSubTab = 'interfaces'; ctx.renderTab(); h.fetchVpnData(true); } }, 'Открыть интерфейсы')]));
				h.fetchVpnData(true);
			}).catch(function(err) { h.notifyError('Ошибка создания интерфейса', err); }).then(function() { save.disabled = false; save.textContent = 'Создать интерфейс'; });
		});
	}
	function addResultToProxy(ep, draftObj, currentRes) {
		if (!truba_api.saveOutbound) return;
		var proto = state.wsScan.proto === 'wg' ? 'wireguard' : 'amneziawg';
		var getConf = (currentRes && draftObj.format === 'native' && currentRes.content)
			? Promise.resolve(currentRes.content)
			: vpn_api.warpscoutGenerateConf(Object.assign({}, draftObj, { format: 'native', outer_endpoint: '' })).then(function(r) { h.checkResponse(r, 'Генерация .conf не выполнена'); return r.content || ''; });
		getConf.then(function(confText) {
			return truba_api.saveOutbound({ name: 'WARP ' + endpointOf(ep), type: proto, raw_uri: confText, server: endpointOf(ep).replace(/:\d+$/, ''), enabled: '1' });
		}).then(function(r) {
			h.checkResponse(r, 'saveOutbound не выполнен'); ui.addNotification(null, E('p', {}, 'WARP-эндпоинт добавлен в Proxy Outbounds'), 'info');
		}).catch(function(err) { h.notifyError('Ошибка добавления в Proxy', err); });
	}
	function openExportConfig(ep) {
		var draft = { format: 'native', proto: state.wsScan.proto, endpoint: endpointOf(ep), outer_endpoint: state.wsScan.through ? state.wsScan.outer_endpoint : '', outer_proto: state.wsScan.through ? 'awg' : '', inner_proto: state.wsScan.inner_proto || '', ipv6: state.wsScan.ipv6, mtu: 1280, dns: '1.1.1.1,1.0.0.1', no_dns: false, table_off: true, awg: buildAwgObj(), awg31: buildAwg31Obj(), masque_sni: state.wsScan.masque_sni };
		var area = E('textarea', { 'class': 'obs-inp obs-mono', 'rows': '18', 'readonly': 'readonly' }, 'Генерация…');
		var hint = E('div', { 'class': 'obs-px-field-hint' });
		var current = null;
		var formats = [['native', isMasque() ? 'usque.json' : '.conf'], ['singbox', 'sing-box JSON'], ['mihomo', 'Mihomo YAML'], ['mihomo-json', 'Mihomo JSON']];
		if (isMasque()) formats.push(['usque', 'usque CLI']);
		var seg = E('div', { 'class': 'xui-seg' }, formats.map(function(f) { return E('button', { 'type': 'button', 'class': 'xui-seg-btn' + (draft.format === f[0] ? ' active' : ''), 'data-format': f[0], 'click': function() { draft.format = f[0]; generate(); } }, f[1]); }));
		var modal = h.openModal({ title: 'Конфиг · ' + endpointOf(ep), wide: true, content: E('div', { 'class': 'xui-form' }, utils.notNull([isMasque() ? E('div', { 'class': 'xui-alert info' }, 'MASQUE не создаёт kernel WG/AWG-интерфейс OpenWrt. Экспортируйте usque.json, sing-box-extended или Mihomo конфиг для пользовательского стека.') : null, seg, E('div', { 'class': 'obs-vpn-form-grid' }, [field(draft, 'mtu', 'MTU', { type: 'number' }), field(draft, 'dns', 'DNS')]), E('div', { 'class': 'xui-toolbar-left' }, [toggle(draft, 'no_dns', 'Без DNS'), toggle(draft, 'table_off', 'Table = off')]), area, hint])), footer: [
			E('button', { 'type': 'button', 'class': 'xui-btn', 'click': function() { if (current && current.outbound_json) h.copyWithNotice(typeof current.outbound_json === 'string' ? current.outbound_json : JSON.stringify(current.outbound_json, null, 2), 'sing-box outbound'); else h.copyWithNotice(area.value, 'Конфиг'); } }, [icons.svg('copy', { class: 'obs-inline-icon' }), 'Копировать']),
			E('button', { 'type': 'button', 'class': 'xui-btn', 'disabled': isMasque() || !((state.vpnData || {}).capabilities || {}).truba_proxy_installed ? 'disabled' : null, 'click': function() { addResultToProxy(ep, draft, current); } }, '+ В Proxy'),
			E('button', { 'type': 'button', 'class': 'xui-btn primary', 'click': function() { if (current) h.downloadText(current.filename || ('warp-' + draft.format + '.txt'), current.content || area.value, draft.format === 'mihomo' ? 'text/yaml' : (draft.format === 'native' ? 'text/plain' : 'application/json')); } }, [icons.svg('download', { class: 'obs-inline-icon' }), 'Скачать'])
		] });
		function generate() {
			area.value = 'Генерация…'; current = null;
			seg.querySelectorAll('button').forEach(function(b) { b.className = 'xui-seg-btn' + (b.getAttribute('data-format') === draft.format ? ' active' : ''); });
			vpn_api.warpscoutGenerateConf(Object.assign({}, draft)).then(function(res) {
				h.checkResponse(res, 'Генерация конфига не выполнена'); current = res; area.value = res.content || ''; hint.textContent = res.run_cmd_hint || '';
			}).catch(function(err) { area.value = 'Ошибка: ' + h.errorText(err); });
		}
		generate();
	}
	function probeResult(ep) {
		var params = { endpoint: endpointOf(ep), proto: state.wsScan.proto, check_url: 'https://www.gstatic.com/generate_204', through: state.wsScan.through ? state.wsScan.outer_endpoint : '', inner_proto: state.wsScan.through ? state.wsScan.inner_proto : '', iface: state.wsScan.interface || '', awg: buildAwgObj(), awg31: buildAwg31Obj(), masque_sni: state.wsScan.masque_sni };
		var out = E('div', { 'class': 'xui-alert info' }, 'Проверка ещё не запущена.');
		var run = E('button', { 'type': 'button', 'class': 'xui-btn primary' }, 'Запустить тест');
		var modal = h.openModal({ title: 'SOCKS-тест · ' + endpointOf(ep), content: E('div', { 'class': 'xui-form' }, [field(params, 'check_url', 'URL проверки'), out]), footer: [E('button', { 'type': 'button', 'class': 'xui-btn ghost', 'click': function() { modal.close(); } }, 'Закрыть'), run] });
		run.addEventListener('click', function() {
			run.disabled = true; out.className = 'xui-alert info'; out.textContent = 'Запуск SOCKS-пробы…';
			var job = vpn_api.runVpnJob('warpscout-probe', params, { onProgress: function(st) { out.textContent = st.step || st.phase || 'Проверка…'; } });
			job.then(function(res) {
				var r = res || {};
				var ms = r.check_url_ms != null && r.check_url_ms > 0 ? r.check_url_ms : r.delay_ms;
				var httpCode = r.check_url_status != null && r.check_url_status > 0 ? r.check_url_status : r.http_status;
				out.className = 'xui-alert ' + (r.ok === false || r.reachable === false ? 'err' : 'info'); out.innerHTML = '';
				out.appendChild(E('div', {}, r.ok === false || r.reachable === false ? (r.error || 'Проверка не прошла') : 'Exit IP: ' + (r.exit_ip || '—') + ' · ' + [r.country, r.city, r.asn_org].filter(Boolean).join(', ') + (ms != null ? ' · ' + ms + ' мс' : '') + (httpCode ? ' · HTTP ' + httpCode : '')));
				out.appendChild(E('pre', { 'class': 'obs-px-code-block obs-mono' }, JSON.stringify(r, null, 2)));
			}).catch(function(err) { out.className = 'xui-alert err'; out.textContent = h.errorText(err); }).then(function() { run.disabled = false; });
		});
	}
	function useAsOuter(ep) { state.wsScan.through = true; state.wsScan.outer_endpoint = endpointOf(ep); state.wsScan.inner_proto = state.wsScan.proto === 'wg' ? 'wg' : (state.wsScan.proto === 'awg31' ? 'awg31' : 'awg'); h.refreshPanel(true); ui.addNotification(null, E('p', {}, endpointOf(ep) + ' выбран как Outer для WARP-in-WARP'), 'info'); }
	function buildResultRow(ep) {
		var node = [ep.node || ep.iata, ep.node_city || ep.city, ep.node_country].filter(Boolean).join(' · ') || '—';
		var seen = ep.seen_as || ep.exit_ip || ep.seenAs || '—';
		var speed = numValue(ep, ['speed_mbps', 'mbps', 'speed']);
		return E('tr', {}, [
			E('td', { 'class': 'h obs-mono' }, [E('div', {}, endpointOf(ep)), E('div', { 'class': 'xui-node-meta' }, utils.notNull([ep.best ? badge('BEST', 'ok') : null, ep.pick ? badge('PICK', 'ok') : null, ep.torn ? badge('TORN', 'crit') : null]))]),
			E('td', {}, node), E('td', { 'class': 'obs-mono' }, seen), E('td', { 'class': 'obs-num' }, fmtMs(ep, false)), E('td', { 'class': 'obs-num' }, fmtMs(ep, true)),
			E('td', { 'class': 'obs-num' }, (numValue(ep, ['loss_pct', 'loss']) || 0) + '%'), E('td', { 'class': 'obs-num' }, speed > 0 ? speed.toFixed(1) + ' Мбит/с' : '—'),
			E('td', {}, E('div', { 'class': 'obs-ws-row-actions' }, utils.notNull([
				E('button', { 'type': 'button', 'class': 'xui-btn sm primary', 'click': function() { createInterfaceFromResult(ep); } }, isMasque() ? 'Экспорт MASQUE' : 'Создать интерфейс'),
				E('button', { 'type': 'button', 'class': 'xui-btn sm', 'click': function() { openExportConfig(ep); } }, 'Конфиг'),
				E('button', { 'type': 'button', 'class': 'xui-btn sm', 'click': function() { probeResult(ep); } }, 'Тест (socks)'),
				!isMasque() ? E('button', { 'type': 'button', 'class': 'xui-btn sm ghost', 'title': 'Использовать как Outer endpoint', 'click': function() { useAsOuter(ep); } }, 'Через этот узел') : null
			])))
		]);
	}
	function updateResultsTable() {
		var body = document.getElementById('sm-ws-results-body');
		if (!body) return;
		var rows = resultRows(); body.innerHTML = '';
		if (!rows.length) body.appendChild(E('tr', {}, E('td', { 'colspan': '8', 'class': 'xui-empty' }, 'Результаты появятся здесь во время сканирования.')));
		else rows.forEach(function(ep) { body.appendChild(buildResultRow(ep)); });
		var count = document.getElementById('sm-ws-results-count'); if (count) count.textContent = String(rows.length);
	}
	function buildResults() {
		var search = E('input', { 'type': 'search', 'class': 'obs-inp', 'placeholder': 'Поиск endpoint, узла, выхода…', 'value': state.wsResultSearch });
		search.addEventListener('input', function() { state.wsResultSearch = search.value; updateResultsTable(); });
		var sort = E('select', { 'class': 'obs-inp' }, [['tun_ping', 'TUN Ping'], ['ep_ping', 'EP Ping'], ['loss', 'Loss'], ['speed', 'Speed']].map(function(s) { return E('option', { 'value': s[0], 'selected': state.wsResultSort === s[0] ? 'selected' : null }, s[1]); }));
		sort.addEventListener('change', function() { state.wsResultSort = sort.value; updateResultsTable(); });
		return section('Результаты сканирования', 'Picks — лучшие по узлам; Torn — туннель поднялся, но связь разорвалась.', [
			E('div', { 'class': 'xui-toolbar' }, [E('div', { 'class': 'xui-toolbar-left' }, [['working', 'Все рабочие'], ['picks', 'Лучшие по узлам (Picks)'], ['torn', 'Разорванные (Torn)'], ['all', 'Все']].map(function(f) { return E('button', { 'type': 'button', 'class': 'xui-chip' + (state.wsResultFilter === f[0] ? ' active' : ''), 'click': function(ev) { state.wsResultFilter = f[0]; ev.currentTarget.parentNode.querySelectorAll('button').forEach(function(b) { b.className = 'xui-chip'; }); ev.currentTarget.className = 'xui-chip active'; updateResultsTable(); } }, f[1]); })), E('div', { 'class': 'xui-toolbar-right' }, [search, sort])]),
			E('div', { 'class': 'xui-table-wrap obs-ws-results-wrap' }, E('table', { 'class': 'xui-table obs-ws-results' }, [E('thead', {}, E('tr', {}, ['Endpoint', 'Узел', 'Выход (Seen As)', 'EP Ping', 'TUN Ping', 'Loss %', 'Скорость', 'Действия'].map(function(t) { return E('th', {}, t); }))), E('tbody', { 'id': 'sm-ws-results-body' }, resultRows().map(buildResultRow))]))
		], [E('span', { 'id': 'sm-ws-results-count', 'class': 'xui-tag count' }, String(resultRows().length))]);
	}
	function buildPanel() {
		return E('div', { 'class': 'xui-wrap obs-ws-root' }, [buildInstallSection(), buildAccountSection(), buildFinders(), buildScannerConfig(), buildResults()]);
	}
	function updateInPlace() {
		Object.keys(state.warpscoutJobs || {}).forEach(updateJobDom);
	}
	return { buildPanel: buildPanel, updateInPlace: updateInPlace };
}

return baseclass.extend({ create: createWarpscoutUi });
