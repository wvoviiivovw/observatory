'use strict';
'require baseclass';
'require ui';
'require observatory.utils as utils';
'require observatory.icons as icons';
'require observatory.vpn_api as vpn_api';
'require observatory.truba_api as truba_api';

var WS_HISTORY_KEY = 'obs_warpscout_history_v1';
var WS_HISTORY_MAX_RUNS = 20;
var WS_HISTORY_MAX_ENDPOINTS = 60;
var DEFAULT_PROBE_URL = 'https://www.gstatic.com/generate_204';

var SCAN_PRESETS = [
	{
		id: 'fast',
		label: 'Быстрый',
		desc: 'AWG · 3 сэмпла · TUN Ping (2)',
		apply: { proto: 'awg', samples: 3, full: false, tun_ping: true, tun_ping_count: 2, speed: false }
	},
	{
		id: 'standard',
		label: 'Стандарт',
		desc: 'AWG · 5 сэмплов · TUN Ping (5)',
		apply: { proto: 'awg', samples: 5, full: false, tun_ping: true, tun_ping_count: 5, speed: false }
	},
	{
		id: 'reliable',
		label: 'Надёжный',
		desc: 'AWG · 10 сэмплов · TUN Ping (5) + Скорость',
		apply: { proto: 'awg', samples: 10, full: false, tun_ping: true, tun_ping_count: 5, speed: true }
	},
	{
		id: 'full',
		label: 'Полный',
		desc: 'AWG · Полный скан (-f) · TUN Ping (5)',
		apply: { proto: 'awg', full: true, tun_ping: true, tun_ping_count: 5, speed: false }
	},
	{
		id: 'masque',
		label: 'MASQUE H3',
		desc: 'MASQUE H3 · 5 сэмплов · TUN Ping (5)',
		apply: { proto: 'masque', samples: 5, full: false, tun_ping: true, tun_ping_count: 5, speed: false }
	}
];

function createWarpscoutUi(ctx, h) {
	var state = ctx.state;
	state.warpscoutJobs = state.warpscoutJobs || {};
	state.wsView = state.wsView || 'scan';
	state.wsPreset = state.wsPreset || 'standard';
	state.wsExpertMode = !!state.wsExpertMode;
	state.wsSelectedEndpoint = state.wsSelectedEndpoint || '';
	state.wsHistoryRecordedJobs = state.wsHistoryRecordedJobs || {};
	state.wsDismissedJobIds = state.wsDismissedJobIds || {};
	state.wsInstall = state.wsInstall || { storage: 'flash' };
	state.wsAccount = state.wsAccount || { proxy_url: '', relay_url: '', bind_interface: '', ipv6: false };
	state.wsFindJunk = state.wsFindJunk || { gen_i1: 'quic', i1: '', i1_sni: '', sample: 100, threshold: 95, jt: 3, iface: '' };
	state.wsFindSni = state.wsFindSni || { transport: 'masque', threshold: 70, masque_attempts: 3, jt: 3, iface: '' };
	state.wsQuickProbe = state.wsQuickProbe || { endpoint: '', proto: 'awg', check_url: DEFAULT_PROBE_URL, iface: '', busy: false, result: null, error: null };
	state.wsScan = state.wsScan || {
		proto: 'awg', tun_ping: true, speed: false, ipv6: false, full: false, samples: 5,
		country: '', node: '', exclude_country: '', exclude_node: '', through: false, outer_endpoint: '', inner_proto: 'awg',
		gen_i1: 'quic', i1_sni: '', i1: '', gen_junk: true, jc: 6, jmin: 10, jmax: 50,
		padding: '16-128', rekey_after: '', rekey_timeout: '', reject_after: '', keepalive_timeout: '', max_handshakes: '', random_trailers: true, disable_cookies: false,
		masque_sni: '', masque_attempts: 3, target: '', port: '', sweep_ports: 'none', ping_target: '', tun_ping_count: 5,
		best_by: 'ping', timeout: 5, tunnel_jobs: 3, interface: ''
	};
	state.wsResultFilter = state.wsResultFilter || 'working';
	state.wsResultSort = state.wsResultSort || 'tun_ping';
	state.wsResultSearch = state.wsResultSearch || '';

	function isMasque(proto) { return String(proto || state.wsScan.proto).indexOf('masque') === 0; }
	function isAwg(proto) { var p = String(proto || state.wsScan.proto); return p === 'awg' || p === 'awg31'; }
	function protoLabel(proto) {
		var p = String(proto || state.wsScan.proto || '');
		if (p === 'wg') return 'WireGuard';
		if (p === 'awg') return 'AmneziaWG';
		if (p === 'awg31') return 'AWG 3.1';
		if (p === 'masque') return 'MASQUE H3';
		if (p === 'masque-h2') return 'MASQUE H2';
		return p || 'AWG';
	}
	function opToJobKey(op) {
		var s = String(op || '');
		if (s === 'warpscout-scan') return 'scan';
		if (s === 'warpscout-find-junk') return 'find-junk';
		if (s === 'warpscout-find-sni') return 'find-sni';
		if (s === 'warpscout-register') return 'register';
		if (s === 'warpscout-install') return 'install';
		if (s === 'warpscout-probe') return 'probe';
		return s || 'scan';
	}
	function wanChoices(currentVal) {
		if (typeof h.wanInterfaceChoices === 'function') return h.wanInterfaceChoices(currentVal);
		var data = state.vpnData || {};
		var list = Array.isArray(data.wan_interfaces) ? data.wan_interfaces : [];
		var choices = [['', 'Авто (маршрут по умолчанию)']];
		var seen = { '': true };
		list.forEach(function(w) {
			if (!w) return;
			var val = String(w.device || w.name || '').trim();
			if (!val || seen[val]) return;
			seen[val] = true;
			var parts = [w.name || val];
			if (w.device && w.device !== w.name) parts[0] += ' (' + w.device + ')';
			if (w.zone) parts.push(w.zone);
			if (Array.isArray(w.ips) && w.ips.length) parts.push(w.ips[0]);
			choices.push([val, parts.join(' · ')]);
		});
		if (currentVal && !seen[currentVal]) choices.push([currentVal, currentVal]);
		return choices;
	}
	function fwZoneChoices(currentVal) {
		if (typeof h.firewallZoneChoices === 'function') return h.firewallZoneChoices(currentVal);
		var data = state.vpnData || {};
		var detail = Array.isArray(data.firewall_zones_detail) ? data.firewall_zones_detail : [];
		var plain = Array.isArray(data.firewall_zones) ? data.firewall_zones : [];
		var seen = { 'obs_vpn': true };
		var choices = [['obs_vpn', 'obs_vpn (создать с NAT и MTU-fix)']];
		if (detail.length) {
			detail.forEach(function(z) {
				if (z && z.name && !seen[z.name]) { seen[z.name] = true; choices.push([z.name, z.name + (z.masq ? ' (masq)' : '')]); }
			});
		} else {
			plain.forEach(function(z) {
				var name = typeof z === 'string' ? z : (z && z.name);
				if (name && !seen[name]) { seen[name] = true; choices.push([name, name]); }
			});
		}
		if (currentVal && !seen[currentVal]) choices.push([currentVal, currentVal]);
		choices.push(['', 'Без зоны (не менять firewall)']);
		return choices;
	}
	function field(obj, key, label, opts) {
		opts = opts || {};
		return h.formRow(label, h.inputField(obj, key, opts), opts.hint || '');
	}
	function select(obj, key, label, choices, onChange, hint) {
		return h.formRow(label, h.selectField(obj, key, choices, onChange), hint || '');
	}
	function toggle(obj, key, label, onChange) {
		var cb = E('input', { 'type': 'checkbox', 'class': 'xui-cb' }); cb.checked = !!obj[key];
		cb.addEventListener('change', function() { obj[key] = cb.checked; if (onChange) onChange(cb.checked); });
		return E('label', { 'class': 'xui-checkbox obs-ws-toggle' }, [cb, E('span', {}, label)]);
	}
	function badge(text, cls) { return E('span', { 'class': 'obs-pill ' + (cls || 'dim') }, text); }
	function panel(title, subtitle, children, actions, extraClass) {
		return E('section', { 'class': 'obs-panel obs-ws-section' + (extraClass ? ' ' + extraClass : '') }, utils.notNull([
			E('div', { 'class': 'obs-panel-head' }, utils.notNull([
				E('div', { 'class': 'obs-ws-head-main' }, utils.notNull([
					E('span', { 'class': 'obs-label' }, title),
					subtitle ? E('div', { 'class': 'obs-ws-sub' }, subtitle) : null
				])),
				actions ? E('div', { 'class': 'right' }, actions) : null
			])),
			E('div', { 'class': 'obs-ws-panel-body' }, utils.notNull(children))
		]));
	}
	function currentJob(key) { return state.warpscoutJobs[key] || null; }
	function jobRunning(key) { var j = currentJob(key); return !!(j && j.status && j.status.state === 'running'); }
	function anyRunningJob() {
		var keys = Object.keys(state.warpscoutJobs || {});
		for (var i = 0; i < keys.length; i++) {
			if (jobRunning(keys[i])) return { key: keys[i], job: state.warpscoutJobs[keys[i]] };
		}
		return null;
	}

	/* ---------- History Storage ---------- */
	function loadHistory() {
		try {
			var raw = window.localStorage && window.localStorage.getItem(WS_HISTORY_KEY);
			if (!raw) return [];
			var parsed = JSON.parse(raw);
			return Array.isArray(parsed) ? parsed : [];
		} catch (_) {
			return [];
		}
	}
	function saveHistory(list) {
		try {
			if (!window.localStorage) return;
			var trimmed = (Array.isArray(list) ? list : []).slice(0, WS_HISTORY_MAX_RUNS);
			window.localStorage.setItem(WS_HISTORY_KEY, JSON.stringify(trimmed));
		} catch (_) {}
	}
	function endpointOf(ep) {
		if (!ep) return '—';
		if (typeof ep === 'string') return ep;
		var direct = ep.endpoint || ep.address;
		if (direct) return String(direct);
		var host = ep.ip || ep.host || '';
		if (!host) return '—';
		return String(ep.port ? host + ':' + ep.port : host);
	}
	function numValue(obj, keys) {
		if (!obj) return 0;
		for (var i = 0; i < keys.length; i++) {
			if (obj[keys[i]] != null && obj[keys[i]] !== '') {
				var n = Number(obj[keys[i]]);
				if (isFinite(n)) return n;
			}
		}
		return 0;
	}
	function pingClass(ms) {
		var n = Number(ms);
		if (!isFinite(n) || n <= 0) return '';
		if (n < 90) return 'obs-ws-ping-ok';
		if (n <= 180) return 'obs-ws-ping-warn';
		return 'obs-ws-ping-crit';
	}
	function fmtMsNum(ms) {
		var n = Number(ms);
		return (isFinite(n) && n > 0) ? (Math.round(n) + ' мс') : '—';
	}
	function fmtMs(ep, tun) {
		var n = tun ? numValue(ep, ['tun_ping_ms', 'tun_ping']) : numValue(ep, ['ping_ms', 'ep_ping_ms', 'ep_ping', 'endpoint_ping']);
		return fmtMsNum(n);
	}
	function rawScanEndpoints(job) {
		if (!job) return [];
		var st = job.status || {};
		var res = (st.result && typeof st.result === 'object') ? st.result : ((job.result && typeof job.result === 'object') ? job.result : null);
		var pickSet = {};
		if (res && Array.isArray(res.picks)) res.picks.forEach(function(p) { if (p) pickSet[endpointOf(p)] = true; });
		var bestEp = (res && typeof res.best === 'string') ? res.best : (res && res.best && typeof res.best === 'object' ? endpointOf(res.best) : '');
		var rawList = [];
		if (res && (Array.isArray(res.working) || Array.isArray(res.torn)) && st.state !== 'running') {
			rawList = (res.working || []).concat(res.torn || []);
		} else if (res && Array.isArray(res.endpoints) && st.state !== 'running') {
			rawList = res.endpoints;
		} else if (Array.isArray(st.endpoints)) {
			rawList = st.endpoints;
		}
		return rawList.filter(Boolean).map(function(ep) {
			var key = endpointOf(ep);
			var isPick = !!(ep.pick || ep.is_pick || pickSet[key]);
			var isBest = !!(ep.best || (bestEp && key === bestEp));
			if (isPick === !!ep.pick && isBest === !!ep.best) return ep;
			return Object.assign({}, ep, { pick: isPick, best: isBest });
		});
	}
	function recordScanHistory(job, cancelled) {
		if (!job) return;
		var eps = rawScanEndpoints(job);
		if (cancelled && eps.length < 1) return;
		var jid = job.jobId || (job.promise && job.promise.getJobId ? job.promise.getJobId() : '') || (job.status && job.status.job_id) || '';
		if (jid && state.wsHistoryRecordedJobs[jid]) return;
		var list = loadHistory();
		if (jid && list.some(function(item) { return item && item.job_id === jid; })) {
			state.wsHistoryRecordedJobs[jid] = true;
			return;
		}
		var working = eps.filter(function(e) { return e && e.working !== false && e.ok !== false && !e.torn; });
		var picks = eps.filter(function(e) { return e && (e.pick || e.best || e.is_pick); });
		var sorted = working.slice().sort(function(a, b) {
			var av = numValue(a, ['tun_ping_ms', 'tun_ping', 'ping_ms', 'ping']) || 99999;
			var bv = numValue(b, ['tun_ping_ms', 'tun_ping', 'ping_ms', 'ping']) || 99999;
			return av - bv;
		});
		var bestObj = eps.find(function(e) { return e && e.best; }) || sorted[0] || eps[0] || null;
		var bestPing = bestObj ? numValue(bestObj, ['tun_ping_ms', 'tun_ping', 'ping_ms', 'ping']) : 0;
		var proto = (job.params && job.params.proto) || state.wsScan.proto || 'awg';
		var entry = {
			id: 'run_' + Date.now() + '_' + Math.floor(Math.random() * 10000),
			job_id: jid,
			ts: Date.now(),
			proto: proto,
			preset: job.preset || state.wsPreset || '',
			samples: (job.params && job.params.full) ? 'full' : ((job.params && (job.params.sample || job.params.samples)) || state.wsScan.samples || 5),
			params: Object.assign({}, job.scanSnapshot || state.wsScan),
			total_count: eps.length,
			working_count: working.length,
			picks_count: picks.length,
			best_endpoint: bestObj ? endpointOf(bestObj) : '',
			best_node: bestObj ? ([bestObj.node || bestObj.iata, bestObj.node_city || bestObj.city, bestObj.node_country].filter(Boolean).join(' · ')) : '',
			best_tun_ping: bestPing,
			cancelled: !!cancelled,
			endpoints: eps.slice(0, WS_HISTORY_MAX_ENDPOINTS)
		};
		if (jid) state.wsHistoryRecordedJobs[jid] = true;
		list.unshift(entry);
		saveHistory(list);
		updateHistoryCountBadge();
	}
	function updateHistoryCountBadge() {
		var el = document.getElementById('sm-ws-history-count');
		if (el) el.textContent = String(loadHistory().length);
	}
	function fmtTime(ts) {
		if (!ts) return '—';
		try {
			var d = new Date(Number(ts));
			return d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
		} catch (_) {
			return String(ts);
		}
	}

	/* ---------- Job Tracking & Re-attach ---------- */
	function wireJobPromise(key, op, job, promise) {
		job.promise = promise;
		promise.then(function(res) {
			var isCancelled = !!(res && res._cancelled);
			job.result = res || {};
			if (promise.getJobId && promise.getJobId()) job.jobId = String(promise.getJobId());
			if (job._dismissed) {
				if (job.jobId) state.wsDismissedJobIds[job.jobId] = true;
				return;
			}
			var nextState = isCancelled ? 'cancelled' : 'done';
			job.status = Object.assign({}, job.status, {
				state: nextState,
				result: res,
				progress: isCancelled ? (job.status && job.status.progress != null ? job.status.progress : 0) : 100
			});
			if (state.warpscoutJobs[key] !== job) return;
			if (key === 'scan') recordScanHistory(job, isCancelled);
			ui.addNotification(null, E('p', {}, op + (isCancelled ? ': задача остановлена' : ': операция завершена')), isCancelled ? 'warning' : 'info');
			h.fetchWarpscoutStatus(true);
			if (op === 'warpscout-register' || op === 'warpscout-install') h.fetchVpnData(true);
			updateJobDom(key);
			if (key === 'scan') updateResultsAndHero();
			updateBarActiveJob();
			h.refreshPanel(true);
		}).catch(function(err) {
			if (promise.getJobId && promise.getJobId()) job.jobId = String(promise.getJobId());
			if (job._dismissed) {
				if (job.jobId) state.wsDismissedJobIds[job.jobId] = true;
				return;
			}
			job.error = h.errorText(err);
			job.status = Object.assign({}, job.status, { state: 'error', error: job.error });
			if (state.warpscoutJobs[key] !== job) return;
			h.notifyError('Ошибка ' + op, err);
			updateJobDom(key);
			updateBarActiveJob();
			h.refreshPanel(true);
		});
		return promise;
	}
	function runJob(key, op, params) {
		if (jobRunning(key)) return currentJob(key).promise;
		var job = state.warpscoutJobs[key] = {
			op: op,
			jobId: '',
			preset: key === 'scan' ? state.wsPreset : '',
			scanSnapshot: key === 'scan' ? Object.assign({}, state.wsScan) : null,
			params: params || {},
			status: { ok: true, op: op, state: 'running', progress: 0, done: 0, log_tail: [], endpoints: [] },
			promise: null
		};
		if (key === 'scan') state.wsSelectedEndpoint = '';
		h.refreshPanel(true);
		var promise = vpn_api.runVpnJob(op, params || {}, {
			onProgress: function(st) {
				if (st && st.job_id) {
					job.jobId = String(st.job_id);
					if (job._dismissed) state.wsDismissedJobIds[job.jobId] = true;
				}
				if (job._dismissed || state.warpscoutJobs[key] !== job) return;
				job.status = st || {};
				updateJobDom(key);
				updateBarActiveJob();
			}
		});
		return wireJobPromise(key, op, job, promise);
	}
	function ensureActiveJobAttached() {
		var st = state.warpscoutStatus || {};
		var active = st.active_job;
		if (!active || !active.job_id) return;
		if (active.state && active.state !== 'running') return;
		var jid = String(active.job_id);
		if (state.wsDismissedJobIds[jid]) return;
		var op = String(active.op || 'warpscout-scan');
		var key = opToJobKey(op);
		var existing = currentJob(key);
		if (existing && (existing.jobId === jid || (existing.promise && existing.promise.getJobId && existing.promise.getJobId() === jid))) {
			return;
		}
		if (existing && jobRunning(key)) return;
		var job = state.warpscoutJobs[key] = {
			op: op,
			jobId: jid,
			preset: '',
			scanSnapshot: key === 'scan' ? Object.assign({}, state.wsScan) : null,
			params: active.params || {},
			status: Object.assign({ ok: true, op: op, state: 'running', progress: 0, done: 0, log_tail: [], endpoints: [] }, active),
			promise: null
		};
		var promise = vpn_api.attachVpnJob(jid, {
			onProgress: function(prog) {
				if (prog && prog.job_id) {
					job.jobId = String(prog.job_id);
					if (job._dismissed) state.wsDismissedJobIds[job.jobId] = true;
				}
				if (job._dismissed || state.warpscoutJobs[key] !== job) return;
				job.status = prog || {};
				updateJobDom(key);
				updateBarActiveJob();
			}
		});
		wireJobPromise(key, op, job, promise);
	}
	function cancelJob(key, signal) {
		var job = currentJob(key);
		if (!job || !job.promise || !job.promise.cancel) return;
		job.promise.cancel(signal || 'TERM').then(function(res) {
			ui.addNotification(null, E('p', {}, res && res.signaled === false ? 'Остановка будет отправлена после запуска задачи' : 'Сигнал остановки отправлен'), 'warning');
		}).catch(function(err) { h.notifyError('Не удалось остановить задачу', err); });
	}
	function resetJob(key) {
		var job = currentJob(key);
		if (!job) return;
		job._dismissed = true;
		if (job.status && job.status.state === 'running') {
			try { cancelJob(key, key === 'scan' ? 'TERM' : 'INT'); } catch (_) {}
		}
		var jid = job.jobId || (job.promise && job.promise.getJobId ? job.promise.getJobId() : '') || (job.status && job.status.job_id) || '';
		if (jid) state.wsDismissedJobIds[String(jid)] = true;
		delete state.warpscoutJobs[key];
		if (key === 'scan') state.wsSelectedEndpoint = '';
		updateBarActiveJob();
		h.refreshPanel(true);
	}
	function updateBarActiveJob() {
		var pill = document.getElementById('sm-ws-bar-active-job');
		if (!pill) return;
		var running = anyRunningJob();
		if (!running) {
			pill.hidden = true;
			return;
		}
		var st = running.job.status || {};
		var pct = st.progress != null ? Math.max(0, Math.min(100, Number(st.progress) || 0)) : 0;
		pill.hidden = false;
		pill.textContent = (running.job.op || running.key) + ' · ' + pct + '%';
	}
	function updateJobDom(key) {
		var job = currentJob(key);
		if (!job) return;
		var st = job.status || {};
		var root = document.getElementById('sm-ws-job-' + key);
		if (!root) return;
		var pct = st.progress != null ? Math.max(0, Math.min(100, Number(st.progress) || 0)) : (st.total > 0 ? Math.round((Number(st.done) || 0) * 100 / st.total) : 0);
		var bar = root.querySelector('.xui-progress > span'); if (bar) bar.style.width = pct + '%';
		var progress = root.querySelector('[data-job-progress]'); if (progress) progress.textContent = (st.done != null ? st.done : 0) + ' / ' + (st.total != null ? st.total : '…') + ' · ' + pct + '%';
		var foundEl = root.querySelector('[data-job-found]');
		if (foundEl) {
			var epsCount = rawScanEndpoints(job).length;
			foundEl.textContent = 'Найдено: ' + epsCount;
		}
		var phase = root.querySelector('[data-job-phase]');
		if (phase) {
			phase.textContent = st.step || st.phase || st.state || 'running';
			var cls = st.state === 'error' ? 'crit' : (st.state === 'done' ? 'ok' : (st.state === 'cancelled' ? 'warn' : 'info'));
			phase.className = 'obs-pill ' + cls;
		}
		var log = root.querySelector('[data-job-log]');
		if (log) { log.textContent = (st.log_tail || []).join('\n'); log.scrollTop = log.scrollHeight; }
		if (st.state !== 'running') {
			root.querySelectorAll('[data-job-cancel]').forEach(function(b) { b.disabled = true; });
			var resPayload = st.result || job.result;
			if (resPayload) {
				var resultHost = root.querySelector('[data-job-result]');
				if (resultHost && !resultHost.childNodes.length) {
					var built = buildJobResult(key, resPayload);
					if (built) resultHost.appendChild(built);
				}
			}
		}
		if (key === 'scan') updateResultsAndHero();
	}
	function buildJobResult(key, result) {
		if (!result || typeof result !== 'object') return null;
		var isCancelled = !!result._cancelled;
		if (result.ok === false && !isCancelled) {
			return E('div', { 'class': 'xui-alert err obs-ws-job-result' }, [
				E('div', {}, result.error || result.message || 'Операция завершилась с ошибкой')
			]);
		}
		if (key === 'find-junk') {
			var best = result.best || result.awg || result;
			var hasParams = best && (best.jc != null || best.jmin != null || best.jmax != null || best.i1 != null || best.gen_i1 != null);
			var boxJunk = E('div', { 'class': 'xui-alert ' + (isCancelled ? 'warn' : 'info') + ' obs-ws-job-result' }, utils.notNull([
				E('div', {}, isCancelled
					? (hasParams ? 'Остановлено (SIGINT) — сохранён лучший найденный набор AWG-параметров.' : 'Поиск остановлен до нахождения рабочего набора.')
					: 'Лучшие AWG-параметры найдены и готовы к применению.'),
				hasParams ? E('pre', { 'class': 'obs-px-code-block obs-mono' }, JSON.stringify(best, null, 2)) : null,
				hasParams ? E('div', { 'class': 'xui-toolbar-left' }, [
					E('button', {
						'type': 'button',
						'class': 'xui-btn primary',
						'click': function() {
							['gen_i1', 'i1_sni', 'i1', 'jc', 'jmin', 'jmax'].forEach(function(k) {
								if (best[k] !== undefined && best[k] !== '') state.wsScan[k] = best[k];
							});
							if (best.jc != null && Number(best.jc) > 0) state.wsScan.gen_junk = false;
							if (best.i1 === 'none') state.wsScan.gen_i1 = 'none';
							else if (best.i1) state.wsScan.gen_i1 = 'custom';
							state.wsView = 'scan';
							h.refreshPanel(true);
							ui.addNotification(null, E('p', {}, 'Параметры применены к сканеру (автогенерация junk отключена)'), 'info');
						}
					}, 'Применить к сканеру')
				]) : null
			]));
			return boxJunk;
		}
		if (key === 'find-sni') {
			var sni = result.sni || result.masque_sni || (result.best && result.best.sni) || '';
			return E('div', { 'class': 'xui-alert ' + (isCancelled ? 'warn' : 'info') + ' obs-ws-job-result' }, utils.notNull([
				E('div', {}, (isCancelled ? 'Остановлено (SIGINT) · ' : '') + 'Найденный SNI: ' + (sni || 'не найден')),
				E('pre', { 'class': 'obs-px-code-block obs-mono' }, JSON.stringify(result, null, 2)),
				sni ? E('div', { 'class': 'xui-toolbar-left' }, [
					E('button', {
						'type': 'button',
						'class': 'xui-btn primary',
						'click': function() {
							state.wsScan.masque_sni = sni;
							if (result.proto) state.wsScan.proto = result.proto;
							else if (!isMasque(state.wsScan.proto)) state.wsScan.proto = state.wsFindSni.transport || 'masque';
							state.wsView = 'scan';
							h.refreshPanel(true);
							ui.addNotification(null, E('p', {}, 'SNI применён к сканеру'), 'info');
						}
					}, 'Применить SNI')
				]) : null
			]));
		}
		if (key === 'scan') {
			if (result.warning) {
				return E('div', { 'class': 'xui-alert warn obs-ws-job-result' }, [E('div', {}, result.warning)]);
			}
			if (isCancelled) {
				return E('div', { 'class': 'xui-alert warn obs-ws-job-result' }, [
					E('div', {}, 'Сканирование остановлено досрочно — показаны собранные результаты.')
				]);
			}
			return null;
		}
		return E('div', { 'class': 'xui-alert info obs-ws-job-result' }, [
			E('pre', { 'class': 'obs-px-code-block obs-mono' }, JSON.stringify(result, null, 2))
		]);
	}
	function buildJobPanel(key) {
		var job = currentJob(key);
		if (!job) return null;
		var st = job.status || {};
		var pct = st.progress != null ? Math.max(0, Math.min(100, Number(st.progress) || 0)) : 0;
		var stateCls = st.state === 'error' ? 'crit' : (st.state === 'done' ? 'ok' : (st.state === 'cancelled' ? 'warn' : 'info'));
		var resPayload = st.result || job.result;
		var builtResult = resPayload ? buildJobResult(key, resPayload) : null;
		var logText = (st.log_tail || []).join('\n');
		var openByDefault = (key === 'find-junk' || key === 'find-sni' || key === 'register' || key === 'install' || key !== 'scan');
		var copyLogBtn = E('button', {
			'type': 'button',
			'class': 'xui-btn sm ghost',
			'style': 'margin-left:auto;',
			'title': 'Скопировать CLI лог',
			'click': function(ev) {
				ev.preventDefault();
				ev.stopPropagation();
				var curJob = currentJob(key);
				var tail = (curJob && curJob.status && Array.isArray(curJob.status.log_tail)) ? curJob.status.log_tail : [];
				var txt = tail.join('\n');
				if (!txt) {
					var preEl = document.querySelector('#sm-ws-job-' + key + ' [data-job-log]');
					if (preEl) txt = preEl.textContent || '';
				}
				if (!txt) {
					ui.addNotification(null, E('p', {}, 'CLI лог пока пуст'), 'warning');
					return;
				}
				h.copyWithNotice(txt, 'CLI лог');
			}
		}, [icons.svg('copy', { size: 12, class: 'obs-inline-icon' }), 'Копировать лог']);
		var logDetails = E('details', { 'class': 'obs-ws-log-details', 'open': openByDefault ? 'open' : null }, [
			E('summary', { 'style': 'display:flex;align-items:center;gap:6px;' }, [
				icons.svg('terminal', { size: 13, class: 'obs-inline-icon' }),
				E('span', {}, 'CLI лог'),
				copyLogBtn
			]),
			E('pre', { 'class': 'obs-ws-log obs-mono', 'data-job-log': '' }, logText)
		]);
		return E('div', { 'id': 'sm-ws-job-' + key, 'class': 'obs-ws-job' }, utils.notNull([
			E('div', { 'class': 'xui-toolbar' }, [
				E('div', { 'class': 'xui-toolbar-left' }, utils.notNull([
					E('span', { 'class': 'obs-pill ' + stateCls, 'data-job-phase': '' }, st.step || st.phase || st.state || 'running'),
					key === 'scan' ? E('span', { 'class': 'obs-pill dim obs-mono', 'data-job-found': '' }, 'Найдено: ' + rawScanEndpoints(job).length) : null
				])),
				E('div', { 'class': 'xui-toolbar-right' }, utils.notNull([
					E('span', { 'data-job-progress': '', 'class': 'obs-mono' }, (st.done || 0) + ' / ' + (st.total != null ? st.total : '…') + ' · ' + pct + '%'),
					E('button', {
						'type': 'button',
						'class': 'xui-btn sm danger',
						'data-job-cancel': '',
						'disabled': st.state !== 'running' ? 'disabled' : null,
						'click': function() { cancelJob(key, key === 'scan' ? 'TERM' : 'INT'); }
					}, key === 'scan' ? '■ Остановить' : 'Остановить и взять лучший (SIGINT)'),
					st.state !== 'running' ? E('button', {
						'type': 'button',
						'class': 'xui-btn sm primary',
						'click': function() { runJob(key, job.op, Object.assign({}, job.params || {})); }
					}, [icons.svg('refresh', { size: 12, class: 'obs-inline-icon' }), 'Повторить']) : null,
					E('button', {
						'type': 'button',
						'class': 'xui-btn sm ghost',
						'title': 'Сбросить задачу без перезагрузки страницы',
						'click': function() { resetJob(key); }
					}, [icons.svg('close', { size: 12, class: 'obs-inline-icon' }), 'Сбросить'])
				]))
			]),
			E('div', { 'class': 'xui-progress', 'role': 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct) }, E('span', { 'style': 'width:' + pct + '%;' })),
			logDetails,
			E('div', { 'data-job-result': '' }, utils.notNull([builtResult])),
			st.error ? E('div', { 'class': 'xui-alert err' }, st.error) : null
		]));
	}

	/* ---------- Status Strip & Onboarding ---------- */
	function buildStatusStrip() {
		var st = state.warpscoutStatus || {};
		var caps = (state.vpnData && state.vpnData.capabilities) || {};
		var account = st.account || {};
		var installed = !!st.installed;
		var verStr = st.version ? (String(st.version).charAt(0) === 'v' ? st.version : 'v' + st.version) : '';
		var storageStr = st.storage ? String(st.storage).toUpperCase() : '';
		var running = anyRunningJob();
		var runPct = running && running.job.status && running.job.status.progress != null ? Math.round(Number(running.job.status.progress) || 0) : 0;

		return E('div', { 'class': 'obs-panel obs-ws-bar' }, [
			E('div', { 'class': 'obs-ws-bar-left' }, utils.notNull([
				installed
					? badge('warpscout ' + [verStr, storageStr].filter(Boolean).join(' · '), 'ok')
					: badge('warpscout: не установлен', 'warn'),
				badge('WG/AWG', account.has_wg ? 'ok' : 'dim'),
				badge('MASQUE', account.has_masque ? 'ok' : 'dim'),
				badge('Outer', account.has_outer ? 'ok' : 'dim'),
				E('span', {
					'id': 'sm-ws-bar-active-job',
					'class': 'obs-pill info obs-ws-active-job-pill',
					'hidden': running ? null : 'hidden'
				}, running ? ((running.job.op || running.key) + ' · ' + runPct + '%') : '')
			])),
			E('div', { 'class': 'obs-ws-bar-meta obs-mono' }, [
				E('span', { 'class': 'obs-ws-meta-tag' }, 'arch: ' + (st.arch || st.arch_raw || caps.warpscout_arch || '—')),
				E('span', { 'class': 'obs-ws-meta-tag' }, 'Flash ' + utils.fmtBytes((st.flash_free_kb != null ? st.flash_free_kb : caps.flash_free_kb || 0) * 1024)),
				E('span', { 'class': 'obs-ws-meta-tag' }, 'RAM ' + utils.fmtBytes((st.ram_free_kb != null ? st.ram_free_kb : caps.ram_free_kb || 0) * 1024))
			])
		]);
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
	function buildApiBypassDetails() {
		return h.detailsBox('Обход блокировки API Cloudflare', [
			E('div', { 'class': 'obs-ws-form-grid' }, [
				field(state.wsAccount, 'proxy_url', 'Proxy URL (-x)', { placeholder: 'socks5://127.0.0.1:10809', hint: 'SOCKS5/HTTP proxy только для API регистрации.' }),
				field(state.wsAccount, 'relay_url', 'Relay URL (-relay)', { placeholder: 'пусто = default; none = отключить' }),
				select(state.wsAccount, 'bind_interface', 'WAN-интерфейс (-I)', wanChoices(state.wsAccount.bind_interface))
			]),
			E('div', { 'class': 'xui-toolbar-left' }, [
				E('button', { 'type': 'button', 'class': 'xui-chip', 'click': function() { state.wsAccount.proxy_url = 'socks5://127.0.0.1:10809'; h.refreshPanel(true); } }, 'SOCKS5 127.0.0.1:10809'),
				toggle(state.wsAccount, 'ipv6', 'Использовать IPv6 (-6)')
			])
		], false);
	}
	function buildOnboardingBanner() {
		var st = state.warpscoutStatus || {};
		var account = st.account || {};
		if (st.installed && account.exists) return null;

		var step1 = E('div', { 'class': 'obs-ws-step' + (st.installed ? ' is-done' : '') }, utils.notNull([
			E('div', { 'class': 'obs-ws-step-head' }, [
				E('span', { 'class': 'obs-ws-step-num' }, st.installed ? '✓' : '1'),
				E('strong', {}, 'Шаг 1 · Установка WARP Scout'),
				badge(st.installed ? (st.version || 'установлен') : 'требуется', st.installed ? 'ok' : 'warn')
			]),
			!st.installed ? E('div', { 'class': 'obs-ws-step-body' }, utils.notNull([
				st.arch_supported === false ? E('div', { 'class': 'xui-alert warn' }, 'Для архитектуры ' + (st.arch_raw || 'unknown') + ' нет готового бинарника WARP Scout.') : null,
				E('div', { 'class': 'obs-ws-step-controls' }, [
					h.selectField(state.wsInstall, 'storage', [
						['flash', 'Flash — /usr/bin/warpscout (постоянно)'],
						['ram', 'RAM — /tmp/warpscout (до перезагрузки)']
					]),
					E('button', {
						'type': 'button',
						'class': 'xui-btn primary',
						'disabled': jobRunning('install') || st.arch_supported === false ? 'disabled' : null,
						'click': function() { runJob('install', 'warpscout-install', { storage: state.wsInstall.storage }); }
					}, [icons.svg('download', { size: 14, class: 'obs-inline-icon' }), 'Установить'])
				]),
				buildJobPanel('install')
			])) : null
		]));

		var step2 = E('div', { 'class': 'obs-ws-step' + (account.exists ? ' is-done' : '') + (!st.installed ? ' is-locked' : '') }, utils.notNull([
			E('div', { 'class': 'obs-ws-step-head' }, [
				E('span', { 'class': 'obs-ws-step-num' }, account.exists ? '✓' : '2'),
				E('strong', {}, 'Шаг 2 · Регистрация WARP-аккаунта'),
				badge(account.exists ? 'готов' : (st.installed ? 'требуется' : 'ожидание шага 1'), account.exists ? 'ok' : 'dim')
			]),
			!account.exists ? E('div', { 'class': 'obs-ws-step-body' }, utils.notNull([
				E('div', { 'class': 'obs-ws-step-controls' }, [
					E('button', {
						'type': 'button',
						'class': 'xui-btn primary',
						'disabled': !st.installed || jobRunning('register') ? 'disabled' : null,
						'click': function() { register(false); }
					}, [icons.svg('key', { size: 14, class: 'obs-inline-icon' }), 'Создать аккаунт'])
				]),
				buildApiBypassDetails(),
				buildJobPanel('register')
			])) : null
		]));

		return E('section', { 'class': 'obs-panel obs-ws-onboarding' }, [
			E('div', { 'class': 'obs-panel-head' }, [
				E('span', { 'class': 'obs-label' }, 'Быстрый старт WARP Scout'),
				E('div', { 'class': 'right' }, [badge('2 шага до сканирования', 'info')])
			]),
			E('div', { 'class': 'obs-ws-onboarding-grid' }, [step1, step2])
		]);
	}

	/* ---------- Navigation ---------- */
	function buildNav() {
		var histCount = loadHistory().length;
		var views = [
			{ id: 'scan', label: 'Сканер', icon: 'radar' },
			{ id: 'tools', label: 'DPI-инструменты', icon: 'sliders' },
			{ id: 'history', label: 'История', icon: 'clock', badge: E('span', { 'id': 'sm-ws-history-count', 'class': 'obs-pill dim' }, String(histCount)) },
			{ id: 'account', label: 'Аккаунт и бинарник', icon: 'user' }
		];
		return E('div', { 'class': 'obs-ws-nav-wrap' }, [
			E('div', { 'class': 'xui-seg obs-ws-nav', 'role': 'tablist', 'aria-label': 'Режимы WARP Scout' }, views.map(function(v) {
				var active = state.wsView === v.id;
				return E('button', {
					'type': 'button',
					'role': 'tab',
					'aria-selected': active ? 'true' : 'false',
					'class': 'xui-seg-btn' + (active ? ' active' : ''),
					'click': function() { state.wsView = v.id; h.refreshPanel(true); }
				}, utils.notNull([
					icons.svg(v.icon, { size: 14, class: 'obs-inline-icon' }),
					E('span', {}, v.label),
					v.badge || null
				]));
			}))
		]);
	}

	/* ---------- AWG / Scan Parameters ---------- */
	function scanParams() {
		var p = Object.assign({}, state.wsScan);
		p.sample = p.samples;
		p.iface = p.interface || '';
		if (p.gen_i1 === 'none') { p.gen_i1 = ''; p.i1 = 'none'; }
		else if (p.gen_i1 === 'custom') { p.gen_i1 = ''; }
		if (p.port === '' || p.port == null || Number(p.port) <= 0) delete p.port;
		if (isMasque(p.proto)) {
			p.country = ''; p.node = ''; p.exclude_country = ''; p.exclude_node = '';
			p.through = ''; p.outer_endpoint = '';
		} else if (!p.through) {
			p.through = ''; p.outer_endpoint = ''; p.inner_proto = '';
		} else {
			p.through = p.outer_endpoint || '';
		}
		return p;
	}
	function buildAwgObj(protoOverride) {
		if (!isAwg(protoOverride)) return {};
		var obj = {
			jc: state.wsScan.jc,
			jmin: state.wsScan.jmin,
			jmax: state.wsScan.jmax
		};
		if (state.wsScan.gen_i1 === 'none') {
			obj.i1 = 'none';
		} else if (state.wsScan.i1 && String(state.wsScan.i1).trim() !== '') {
			obj.i1 = String(state.wsScan.i1).trim();
		}
		return obj;
	}
	function buildAwg31Obj(protoOverride) {
		var p = protoOverride || state.wsScan.proto;
		if (p !== 'awg31') return {};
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

	/* ---------- Results, Hero & Actions ---------- */
	function activeScanProto() {
		var job = currentJob('scan');
		return (job && job.params && job.params.proto) || state.wsScan.proto || 'awg';
	}
	function allResultRows() {
		return rawScanEndpoints(currentJob('scan'));
	}
	function resultRows() {
		var list = allResultRows();
		var q = String(state.wsResultSearch || '').trim().toLowerCase();
		return list.filter(function(ep) {
			if (!ep) return false;
			if (state.wsResultFilter === 'picks' && !(ep.pick || ep.best || ep.is_pick)) return false;
			if (state.wsResultFilter === 'torn' && !(ep.torn || ep.is_torn)) return false;
			if (state.wsResultFilter === 'working' && (ep.working === false || ep.ok === false || ep.torn)) return false;
			return !q || JSON.stringify(ep).toLowerCase().indexOf(q) >= 0;
		}).sort(function(a, b) {
			var key = state.wsResultSort;
			var av = key === 'loss' ? numValue(a, ['loss_pct', 'loss'])
				: key === 'speed' ? numValue(a, ['speed_mbps', 'mbps', 'speed'])
				: key === 'ep_ping' ? numValue(a, ['ping_ms', 'ep_ping_ms', 'ep_ping', 'endpoint_ping'])
				: numValue(a, ['tun_ping_ms', 'tun_ping', 'ping_ms', 'ping']);
			var bv = key === 'loss' ? numValue(b, ['loss_pct', 'loss'])
				: key === 'speed' ? numValue(b, ['speed_mbps', 'mbps', 'speed'])
				: key === 'ep_ping' ? numValue(b, ['ping_ms', 'ep_ping_ms', 'ep_ping', 'endpoint_ping'])
				: numValue(b, ['tun_ping_ms', 'tun_ping', 'ping_ms', 'ping']);
			if (key !== 'speed' && key !== 'loss') {
				if (av <= 0) av = 999999;
				if (bv <= 0) bv = 999999;
			}
			return key === 'speed' ? bv - av : av - bv;
		});
	}
	function pickHeroEndpoint() {
		var all = allResultRows();
		if (!all.length) return null;
		if (state.wsSelectedEndpoint) {
			var found = all.find(function(e) { return endpointOf(e) === state.wsSelectedEndpoint; });
			if (found) return found;
		}
		var best = all.find(function(e) { return e && e.best; });
		if (best) return best;
		var working = all.filter(function(e) { return e && e.working !== false && e.ok !== false && !e.torn; });
		var pool = working.length ? working : all;
		return pool.slice().sort(function(a, b) {
			var av = numValue(a, ['tun_ping_ms', 'tun_ping', 'ping_ms', 'ping']) || 999999;
			var bv = numValue(b, ['tun_ping_ms', 'tun_ping', 'ping_ms', 'ping']) || 999999;
			return av - bv;
		})[0] || null;
	}
	function createInterfaceFromResult(ep, protoOverride) {
		var proto = protoOverride || activeScanProto();
		var endpoint = endpointOf(ep);
		if (isMasque(proto)) { openExportConfig(ep, proto); return; }
		var draft = {
			name: proto === 'wg' ? 'wg_warp' : 'awg_warp',
			outer_name: state.wsScan.through ? 'awg_outer' : '',
			proto: proto,
			endpoint: endpoint,
			outer_endpoint: state.wsScan.through ? state.wsScan.outer_endpoint : '',
			outer_proto: state.wsScan.through ? 'awg' : '',
			inner_proto: state.wsScan.inner_proto || proto,
			ipv6: state.wsScan.ipv6,
			mtu: 1280,
			route_mode: 'isolated',
			firewall_zone: 'obs_vpn',
			add_proxy_outbound: true,
			awg: buildAwgObj(proto),
			awg31: buildAwg31Obj(proto)
		};
		var save = E('button', { 'type': 'button', 'class': 'xui-btn primary' }, 'Создать интерфейс');
		var result = E('div', {});
		var modal = h.openModal({
			title: 'WARP · ' + endpoint,
			content: E('div', { 'class': 'xui-form' }, utils.notNull([
				E('div', { 'class': 'xui-alert info' }, 'Будет создан OpenWrt kernel WG/AWG интерфейс с ключами зарегистрированного WARP-аккаунта.'),
				E('div', { 'class': 'obs-vpn-form-grid' }, [
					field(draft, 'name', 'Имя интерфейса', { maxlength: 15, hint: '1..15 символов [a-zA-Z0-9_], начинается с буквы' }),
					field(draft, 'mtu', 'MTU', { type: 'number' }),
					select(draft, 'route_mode', 'Маршрутизация', [
						['isolated', 'Изолированный (для Proxy)'],
						['default', 'Весь трафик роутера'],
						['manual', 'Вручную']
					]),
					select(draft, 'firewall_zone', 'Firewall зона', fwZoneChoices(draft.firewall_zone))
				]),
				draft.outer_endpoint ? E('div', { 'class': 'xui-alert info' }, 'WARP-in-WARP через ' + draft.outer_endpoint) : null,
				h.checkboxField(draft, 'add_proxy_outbound', 'Добавить в Proxy Outbounds'),
				result
			])),
			footer: [
				E('button', { 'type': 'button', 'class': 'xui-btn ghost', 'click': function() { modal.close(); } }, 'Закрыть'),
				save
			]
		});
		save.addEventListener('click', function() {
			if (!/^[a-zA-Z][a-zA-Z0-9_]{0,14}$/.test(String(draft.name || ''))) {
				ui.addNotification(null, E('p', {}, 'Некорректное имя интерфейса (используйте только буквы, цифры и _)'), 'warning');
				return;
			}
			save.disabled = true; save.textContent = 'Создание…';
			var payload = Object.assign({}, draft, { create_fw_zone: draft.firewall_zone === 'obs_vpn' });
			vpn_api.warpscoutCreateInterface(payload).then(function(res) {
				h.checkResponse(res, 'Создание не выполнено');
				result.innerHTML = '';
				result.appendChild(E('div', { 'class': 'xui-alert info' }, [
					'Создан ' + res.name + ' · table ' + (res.ip4table || 'auto') + '. ',
					E('button', {
						'type': 'button',
						'class': 'xui-btn sm',
						'click': function() {
							modal.close();
							if (typeof h.switchSubTab === 'function') h.switchSubTab('interfaces');
							else { state.vpnSubTab = 'interfaces'; ctx.renderTab(); }
							h.fetchVpnData(true);
						}
					}, 'Открыть интерфейсы')
				]));
				h.fetchVpnData(true);
			}).catch(function(err) { h.notifyError('Ошибка создания интерфейса', err); }).then(function() {
				save.disabled = false; save.textContent = 'Создать интерфейс';
			});
		});
	}
	function buildGenConfParams(ep, protoOverride, format) {
		var proto = protoOverride || activeScanProto();
		return {
			format: format || 'native',
			proto: proto,
			endpoint: endpointOf(ep),
			outer_endpoint: state.wsScan.through ? state.wsScan.outer_endpoint : '',
			outer_proto: state.wsScan.through ? 'awg' : '',
			inner_proto: state.wsScan.inner_proto || '',
			ipv6: state.wsScan.ipv6,
			mtu: 1280,
			dns: '1.1.1.1,1.0.0.1',
			no_dns: false,
			table_off: true,
			awg: buildAwgObj(proto),
			awg31: buildAwg31Obj(proto),
			masque_sni: state.wsScan.masque_sni
		};
	}
	function copyNativeConfQuick(ep, btn, protoOverride) {
		if (btn) btn.disabled = true;
		vpn_api.warpscoutGenerateConf(buildGenConfParams(ep, protoOverride, 'native')).then(function(res) {
			h.checkResponse(res, 'Генерация .conf не выполнена');
			return h.copyWithNotice(res.content || '', isMasque(protoOverride || activeScanProto()) ? 'usque.json' : 'Конфиг .conf');
		}).catch(function(err) {
			h.notifyError('Ошибка генерации конфига', err);
		}).then(function() {
			if (btn) btn.disabled = false;
		});
	}
	function addResultToProxy(ep, draftObj, currentRes, protoOverride) {
		if (!truba_api.saveOutbound) return;
		var proto = protoOverride || (draftObj && draftObj.proto) || activeScanProto();
		if (isMasque(proto)) return;
		var outType = proto === 'wg' ? 'wireguard' : 'amneziawg';
		var baseDraft = draftObj || buildGenConfParams(ep, proto, 'native');
		var getConf = (currentRes && baseDraft.format === 'native' && currentRes.content)
			? Promise.resolve(currentRes.content)
			: vpn_api.warpscoutGenerateConf(Object.assign({}, baseDraft, { format: 'native', outer_endpoint: '' })).then(function(r) {
				h.checkResponse(r, 'Генерация .conf не выполнена');
				return r.content || '';
			});
		getConf.then(function(confText) {
			return truba_api.saveOutbound({
				name: 'WARP ' + endpointOf(ep),
				type: outType,
				raw_uri: confText,
				server: endpointOf(ep).replace(/:\d+$/, ''),
				enabled: '1'
			});
		}).then(function(r) {
			h.checkResponse(r, 'saveOutbound не выполнен');
			ui.addNotification(null, E('p', {}, 'WARP-эндпоинт добавлен в Proxy Outbounds'), 'info');
		}).catch(function(err) { h.notifyError('Ошибка добавления в Proxy', err); });
	}
	function openExportConfig(ep, protoOverride) {
		var proto = protoOverride || activeScanProto();
		var masque = isMasque(proto);
		var draft = buildGenConfParams(ep, proto, 'native');
		var area = E('textarea', { 'class': 'obs-inp obs-mono obs-ws-export-textarea', 'rows': '18', 'readonly': 'readonly', 'style': 'width:100%;min-height:360px;box-sizing:border-box;white-space:pre;overflow:auto;' }, 'Генерация…');
		var hint = E('div', { 'class': 'obs-px-field-hint' });
		var current = null;
		var formats = [['native', masque ? 'usque.json' : '.conf'], ['singbox', 'sing-box JSON'], ['mihomo', 'Mihomo YAML'], ['mihomo-json', 'Mihomo JSON']];
		if (masque) formats.push(['usque', 'usque CLI']);
		var seg = E('div', { 'class': 'xui-seg' }, formats.map(function(f) {
			return E('button', {
				'type': 'button',
				'class': 'xui-seg-btn' + (draft.format === f[0] ? ' active' : ''),
				'data-format': f[0],
				'click': function() { draft.format = f[0]; generate(); }
			}, f[1]);
		}));
		var modal = h.openModal({
			title: 'Конфиг · ' + endpointOf(ep),
			wide: true,
			content: E('div', { 'class': 'xui-form' }, utils.notNull([
				masque ? E('div', { 'class': 'xui-alert info' }, 'MASQUE не создаёт kernel WG/AWG-интерфейс OpenWrt. Экспортируйте usque.json, sing-box-extended или Mihomo конфиг для пользовательского стека.') : null,
				seg,
				E('div', { 'class': 'obs-vpn-form-grid' }, [
					field(draft, 'mtu', 'MTU', { type: 'number' }),
					field(draft, 'dns', 'DNS')
				]),
				E('div', { 'class': 'xui-toolbar-left' }, [
					toggle(draft, 'no_dns', 'Без DNS', function() { generate(); }),
					toggle(draft, 'table_off', 'Table = off', function() { generate(); })
				]),
				area,
				hint
			])),
			footer: [
				E('button', {
					'type': 'button',
					'class': 'xui-btn',
					'click': function() {
						if (current && current.outbound_json) h.copyWithNotice(typeof current.outbound_json === 'string' ? current.outbound_json : JSON.stringify(current.outbound_json, null, 2), 'sing-box outbound');
						else h.copyWithNotice(area.value, 'Конфиг');
					}
				}, [icons.svg('copy', { class: 'obs-inline-icon' }), 'Копировать']),
				E('button', {
					'type': 'button',
					'class': 'xui-btn',
					'disabled': masque || !((state.vpnData || {}).capabilities || {}).truba_proxy_installed ? 'disabled' : null,
					'click': function() { addResultToProxy(ep, draft, current, proto); }
				}, '+ В Proxy'),
				E('button', {
					'type': 'button',
					'class': 'xui-btn primary',
					'click': function() {
						if (current) h.downloadText(current.filename || ('warp-' + draft.format + '.txt'), current.content || area.value, draft.format === 'mihomo' ? 'text/yaml' : (draft.format === 'native' ? 'text/plain' : 'application/json'));
					}
				}, [icons.svg('download', { class: 'obs-inline-icon' }), 'Скачать'])
			]
		});
		function generate() {
			area.value = 'Генерация…'; current = null;
			seg.querySelectorAll('button').forEach(function(b) { b.className = 'xui-seg-btn' + (b.getAttribute('data-format') === draft.format ? ' active' : ''); });
			vpn_api.warpscoutGenerateConf(Object.assign({}, draft)).then(function(res) {
				h.checkResponse(res, 'Генерация конфига не выполнена');
				current = res;
				area.value = res.content || '';
				hint.textContent = res.run_cmd_hint || '';
			}).catch(function(err) { area.value = 'Ошибка: ' + h.errorText(err); });
		}
		generate();
		return modal;
	}
	function probeResult(ep, protoOverride) {
		var proto = protoOverride || activeScanProto();
		var params = {
			endpoint: endpointOf(ep),
			proto: proto,
			check_url: DEFAULT_PROBE_URL,
			through: state.wsScan.through ? state.wsScan.outer_endpoint : '',
			inner_proto: state.wsScan.through ? state.wsScan.inner_proto : '',
			iface: state.wsScan.interface || '',
			awg: buildAwgObj(proto),
			awg31: buildAwg31Obj(proto),
			masque_sni: state.wsScan.masque_sni
		};
		var out = E('div', { 'class': 'xui-alert info' }, 'Проверка ещё не запущена.');
		var run = E('button', { 'type': 'button', 'class': 'xui-btn primary' }, 'Запустить тест');
		var modal = h.openModal({
			title: 'SOCKS-тест · ' + endpointOf(ep),
			content: E('div', { 'class': 'xui-form' }, [
				E('div', { 'class': 'obs-vpn-form-grid' }, [
					field(params, 'check_url', 'URL проверки'),
					select(params, 'iface', 'WAN-интерфейс (-I)', wanChoices(params.iface))
				]),
				out
			]),
			footer: [
				E('button', { 'type': 'button', 'class': 'xui-btn ghost', 'click': function() { modal.close(); } }, 'Закрыть'),
				run
			]
		});
		run.addEventListener('click', function() {
			run.disabled = true; out.className = 'xui-alert info'; out.textContent = 'Запуск SOCKS-пробы…';
			var job = vpn_api.runVpnJob('warpscout-probe', params, {
				onProgress: function(st) { out.textContent = st.step || st.phase || 'Проверка…'; }
			});
			job.then(function(res) {
				var r = res || {};
				var ms = r.check_url_ms != null && r.check_url_ms > 0 ? r.check_url_ms : r.delay_ms;
				var httpCode = r.check_url_status != null && r.check_url_status > 0 ? r.check_url_status : r.http_status;
				out.className = 'xui-alert ' + (r.ok === false || r.reachable === false ? 'err' : 'info');
				out.innerHTML = '';
				out.appendChild(E('div', {}, r.ok === false || r.reachable === false
					? (r.error || 'Проверка не прошла')
					: 'Exit IP: ' + (r.exit_ip || '—') + ' · ' + [r.country, r.city, r.asn_org].filter(Boolean).join(', ') + (ms != null ? ' · ' + ms + ' мс' : '') + (httpCode ? ' · HTTP ' + httpCode : '')));
				out.appendChild(E('pre', { 'class': 'obs-px-code-block obs-mono' }, JSON.stringify(r, null, 2)));
			}).catch(function(err) {
				out.className = 'xui-alert err';
				out.textContent = h.errorText(err);
			}).then(function() { run.disabled = false; });
		});
	}
	function useAsOuter(ep) {
		state.wsScan.through = true;
		state.wsScan.outer_endpoint = endpointOf(ep);
		state.wsScan.inner_proto = state.wsScan.proto === 'wg' ? 'wg' : (state.wsScan.proto === 'awg31' ? 'awg31' : 'awg');
		state.wsExpertMode = true;
		h.refreshPanel(true);
		ui.addNotification(null, E('p', {}, endpointOf(ep) + ' выбран как Outer для WARP-in-WARP'), 'info');
	}
	function exportLogbookReport() {
		var rows = resultRows();
		if (!rows.length) {
			ui.addNotification(null, E('p', {}, 'Нет строк результатов для экспорта отчёта'), 'warning');
			return;
		}
		var now = new Date();
		var proto = activeScanProto();
		var lines = [
			'WARP Scout Field Measurement Logbook',
			'Date: ' + now.toISOString(),
			'Protocol: ' + protoLabel(proto) + ' (' + proto + ')',
			'Filter: ' + state.wsResultFilter + ' · Sort: ' + state.wsResultSort + ' · Count: ' + rows.length,
			'--------------------------------------------------------------------------------',
			'ENDPOINT                | NODE / LOCATION        | SEEN AS          | EP / TUN PING    | LOSS | SPEED'
		];
		rows.forEach(function(ep) {
			var addr = endpointOf(ep) + (ep.best ? ' [BEST]' : (ep.pick ? ' [PICK]' : (ep.torn ? ' [TORN]' : '')));
			var node = [ep.node || ep.iata, ep.node_city || ep.city, ep.node_country].filter(Boolean).join(' · ') || '—';
			var seen = ep.seen_as || ep.exit_ip || ep.seenAs || '—';
			var epMs = fmtMs(ep, false);
			var tunMs = fmtMs(ep, true);
			var loss = (numValue(ep, ['loss_pct', 'loss']) || 0) + '%';
			var spd = numValue(ep, ['speed_mbps', 'mbps', 'speed']);
			var spdStr = spd > 0 ? spd.toFixed(1) + ' Mbps' : '—';
			lines.push([addr, node, seen, epMs + ' / ' + tunMs, loss, spdStr].join(' | '));
		});
		var text = lines.join('\n') + '\n';
		var stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
		h.downloadText('warpscout-report-' + stamp + '.txt', text, 'text/plain;charset=utf-8');
		ui.addNotification(null, E('p', {}, 'Отчёт сохранён (' + rows.length + ' строк)'), 'info');
	}
	function buildHeroCard(ep) {
		if (!ep) return null;
		var proto = activeScanProto();
		var masque = isMasque(proto);
		var caps = (state.vpnData && state.vpnData.capabilities) || {};
		var endpoint = endpointOf(ep);
		var node = [ep.node || ep.iata, ep.node_city || ep.city, ep.node_country].filter(Boolean).join(' · ') || '—';
		var seen = ep.seen_as || ep.exit_ip || ep.seenAs || '—';
		var tunMs = numValue(ep, ['tun_ping_ms', 'tun_ping']);
		var epMs = numValue(ep, ['ping_ms', 'ep_ping_ms', 'ep_ping', 'endpoint_ping']);
		var loss = numValue(ep, ['loss_pct', 'loss']);
		var speed = numValue(ep, ['speed_mbps', 'mbps', 'speed']);
		var copyBtn = E('button', {
			'type': 'button',
			'class': 'xui-btn sm',
			'click': function() { copyNativeConfQuick(ep, copyBtn, proto); }
		}, [icons.svg('copy', { size: 13, class: 'obs-inline-icon' }), masque ? 'Копировать usque.json' : 'Копировать .conf']);

		return E('section', { 'class': 'obs-panel obs-ws-hero' }, [
			E('div', { 'class': 'obs-panel-head obs-ws-hero-head' }, [
				E('div', { 'class': 'obs-ws-hero-title' }, utils.notNull([
					E('span', { 'class': 'obs-mono obs-ws-hero-ep' }, endpoint),
					ep.best ? badge('BEST', 'ok') : null,
					ep.pick ? badge('PICK', 'ok') : null,
					ep.torn ? badge('TORN', 'crit') : null,
					badge(protoLabel(proto), 'info')
				])),
				E('div', { 'class': 'obs-ws-hero-loc' }, [
					E('span', {}, node),
					E('span', { 'class': 'obs-ws-hero-sep' }, '·'),
					E('span', { 'class': 'obs-mono' }, 'выход: ' + seen)
				])
			]),
			E('div', { 'class': 'obs-ws-hero-body' }, [
				E('div', { 'class': 'obs-ws-hero-metrics' }, [
					E('div', { 'class': 'obs-ws-hero-metric' }, [
						E('span', { 'class': 'obs-label' }, 'TUN Ping'),
						E('div', { 'class': 'obs-mono obs-ws-hero-val ' + pingClass(tunMs) }, fmtMsNum(tunMs))
					]),
					E('div', { 'class': 'obs-ws-hero-metric' }, [
						E('span', { 'class': 'obs-label' }, 'EP Ping'),
						E('div', { 'class': 'obs-mono obs-ws-hero-val ' + pingClass(epMs) }, fmtMsNum(epMs))
					]),
					E('div', { 'class': 'obs-ws-hero-metric' }, [
						E('span', { 'class': 'obs-label' }, 'Loss %'),
						E('div', { 'class': 'obs-mono obs-ws-hero-val' + (loss > 0 ? ' obs-ws-ping-warn' : '') }, (loss || 0) + '%')
					]),
					E('div', { 'class': 'obs-ws-hero-metric' }, [
						E('span', { 'class': 'obs-label' }, 'Скорость'),
						E('div', { 'class': 'obs-mono obs-ws-hero-val' }, speed > 0 ? speed.toFixed(1) + ' Мбит/с' : '—')
					])
				]),
				E('div', { 'class': 'obs-ws-hero-actions' }, utils.notNull([
					E('button', {
						'type': 'button',
						'class': 'xui-btn sm primary',
						'click': function() { createInterfaceFromResult(ep, proto); }
					}, [icons.svg('plus', { size: 13, class: 'obs-inline-icon' }), masque ? 'Экспорт MASQUE' : 'Создать интерфейс']),
					E('button', {
						'type': 'button',
						'class': 'xui-btn sm',
						'click': function() { openExportConfig(ep, proto); }
					}, [icons.svg('download', { size: 13, class: 'obs-inline-icon' }), 'Конфиг / Экспорт']),
					copyBtn,
					(!masque && caps.truba_proxy_installed) ? E('button', {
						'type': 'button',
						'class': 'xui-btn sm',
						'click': function() { addResultToProxy(ep, null, null, proto); }
					}, '+ В Proxy') : null,
					E('button', {
						'type': 'button',
						'class': 'xui-btn sm',
						'click': function() { probeResult(ep, proto); }
					}, [icons.svg('zap', { size: 13, class: 'obs-inline-icon' }), 'SOCKS-тест'])
				]))
			])
		]);
	}
	function updateHeroCard() {
		var host = document.getElementById('sm-ws-hero-host');
		if (!host) return;
		host.innerHTML = '';
		var ep = pickHeroEndpoint();
		if (ep) {
			var card = buildHeroCard(ep);
			if (card) host.appendChild(card);
		}
	}
	function buildResultRow(ep) {
		var proto = activeScanProto();
		var masque = isMasque(proto);
		var key = endpointOf(ep);
		var heroEp = pickHeroEndpoint();
		var isSelected = heroEp && endpointOf(heroEp) === key;
		var node = [ep.node || ep.iata, ep.node_city || ep.city, ep.node_country].filter(Boolean).join(' · ') || '—';
		var seen = ep.seen_as || ep.exit_ip || ep.seenAs || '—';
		var epMs = numValue(ep, ['ping_ms', 'ep_ping_ms', 'ep_ping', 'endpoint_ping']);
		var tunMs = numValue(ep, ['tun_ping_ms', 'tun_ping']);
		var loss = numValue(ep, ['loss_pct', 'loss']);
		var speed = numValue(ep, ['speed_mbps', 'mbps', 'speed']);
		var tr = E('tr', {
			'class': 'obs-ws-result-row' + (isSelected ? ' is-selected' : ''),
			'data-ws-ep': key,
			'click': function() {
				state.wsSelectedEndpoint = key;
				var tbody = document.getElementById('sm-ws-results-body');
				if (tbody) {
					var trs = tbody.querySelectorAll('tr.obs-ws-result-row');
					for (var i = 0; i < trs.length; i++) {
						trs[i].classList.toggle('is-selected', trs[i].getAttribute('data-ws-ep') === key);
					}
				}
				updateHeroCard();
			}
		}, [
			E('td', { 'class': 'h obs-mono' }, [
				E('div', {}, key),
				E('div', { 'class': 'obs-ws-row-badges' }, utils.notNull([
					ep.best ? badge('BEST', 'ok') : null,
					ep.pick ? badge('PICK', 'ok') : null,
					ep.torn ? badge('TORN', 'crit') : null
				]))
			]),
			E('td', {}, node),
			E('td', { 'class': 'obs-mono' }, seen),
			E('td', { 'class': 'obs-num obs-mono' }, [
				E('span', { 'class': pingClass(epMs) }, fmtMsNum(epMs)),
				E('span', { 'class': 'obs-ws-ping-sep' }, ' / '),
				E('strong', { 'class': pingClass(tunMs) }, fmtMsNum(tunMs))
			]),
			E('td', { 'class': 'obs-num obs-mono' + (loss > 0 ? ' obs-ws-ping-warn' : '') }, (loss || 0) + '%'),
			E('td', { 'class': 'obs-num obs-mono' }, speed > 0 ? speed.toFixed(1) + ' Мбит/с' : '—'),
			E('td', {}, E('div', { 'class': 'obs-ws-row-actions' }, utils.notNull([
				E('button', { 'type': 'button', 'class': 'xui-btn sm primary', 'click': function(ev) { ev.stopPropagation(); createInterfaceFromResult(ep, proto); } }, masque ? 'Экспорт' : 'Интерфейс'),
				E('button', { 'type': 'button', 'class': 'xui-btn sm', 'click': function(ev) { ev.stopPropagation(); openExportConfig(ep, proto); } }, 'Конфиг'),
				E('button', { 'type': 'button', 'class': 'xui-btn sm', 'click': function(ev) { ev.stopPropagation(); probeResult(ep, proto); } }, 'Тест'),
				!masque ? E('button', { 'type': 'button', 'class': 'xui-btn sm ghost', 'title': 'Использовать как Outer endpoint', 'click': function(ev) { ev.stopPropagation(); useAsOuter(ep); } }, 'Outer') : null
			])))
		]);
		return tr;
	}
	function updateResultsAndHero() {
		updateHeroCard();
		var body = document.getElementById('sm-ws-results-body');
		if (!body) return;
		var rows = resultRows();
		body.innerHTML = '';
		if (!rows.length) {
			body.appendChild(E('tr', {}, E('td', { 'colspan': '7', 'class': 'xui-empty' }, 'Результаты появятся здесь во время сканирования.')));
		} else {
			rows.forEach(function(ep) { body.appendChild(buildResultRow(ep)); });
		}
		var count = document.getElementById('sm-ws-results-count');
		if (count) count.textContent = String(rows.length);
	}

	/* ---------- View 1: Scanner ---------- */
	function buildScanView() {
		var st = state.warpscoutStatus || {};
		var account = st.account || {};
		var cfg = state.wsScan;
		var masque = isMasque(cfg.proto);
		var canStart = !!st.installed && !!account.exists && !jobRunning('scan');
		var disabledReason = !st.installed
			? 'Сначала установите бинарник WARP Scout.'
			: (!account.exists ? 'Сначала зарегистрируйте WARP-аккаунт.' : '');

		var presetsBar = E('div', { 'class': 'obs-ws-presets' }, [
			E('span', { 'class': 'obs-label' }, 'Пресеты:'),
			E('div', { 'class': 'obs-ws-preset-chips' }, SCAN_PRESETS.map(function(pr) {
				return E('button', {
					'type': 'button',
					'class': 'xui-chip' + (state.wsPreset === pr.id ? ' active' : ''),
					'title': pr.desc,
					'click': function() {
						state.wsPreset = pr.id;
						Object.assign(state.wsScan, pr.apply);
						h.refreshPanel(true);
					}
				}, pr.label);
			}))
		]);

		var protoSeg = E('div', { 'class': 'xui-seg obs-ws-proto-seg', 'role': 'group', 'aria-label': 'Протокол сканирования' }, [
			['wg', 'WG'], ['awg', 'AmneziaWG'], ['awg31', 'AWG 3.1'], ['masque', 'MASQUE (H3)'], ['masque-h2', 'MASQUE H2 (TCP)']
		].map(function(p) {
			return E('button', {
				'type': 'button',
				'class': 'xui-seg-btn' + (cfg.proto === p[0] ? ' active' : ''),
				'click': function() { cfg.proto = p[0]; state.wsPreset = ''; h.refreshPanel(true); }
			}, p[1]);
		}));

		var quickToggles = E('div', { 'class': 'obs-ws-quick-toggles' }, [
			toggle(cfg, 'tun_ping', 'TUN Ping (-P)'),
			toggle(cfg, 'speed', 'Тест скорости (-speed)'),
			toggle(cfg, 'ipv6', 'IPv6 (-6)'),
			toggle(cfg, 'full', 'Полный скан (-f)', function() { h.refreshPanel(true); }),
			toggle(state, 'wsExpertMode', 'Режим эксперта', function() { h.refreshPanel(true); })
		]);

		var locTitle = masque ? 'MASQUE использует один выходной узел на запуск; фильтры локаций доступны только для WG/AWG.' : '';
		var mainGrid = E('div', { 'class': 'obs-ws-form-grid obs-ws-form-grid-4' }, utils.notNull([
			E('div', { 'class': masque ? 'obs-ws-disabled' : '', 'title': locTitle }, [
				field(cfg, 'country', 'Страны (-country)', { placeholder: 'DE,NL,FI', disabled: masque })
			]),
			E('div', { 'class': masque ? 'obs-ws-disabled' : '', 'title': locTitle }, [
				field(cfg, 'node', 'Узлы IATA (-node)', { placeholder: 'FRA,AMS', disabled: masque })
			]),
			select(cfg, 'interface', 'WAN-интерфейс (-I)', wanChoices(cfg.interface)),
			!cfg.full
				? field(cfg, 'samples', 'Сэмплов (-n)', { type: 'number', min: 1, max: 10000 })
				: E('div', { 'class': 'xui-form-row obs-ws-disabled' }, [
					E('label', { 'class': 'xui-form-label' }, 'Сэмплов (-n)'),
					E('div', { 'class': 'xui-form-ctrl' }, E('input', { 'type': 'text', 'class': 'obs-inp', 'value': 'Полный диапазон (-f)', 'disabled': 'disabled' }))
				])
		]));

		var expertPanel = null;
		if (state.wsExpertMode) {
			var expertBlocks = [
				E('div', { 'class': 'obs-ws-form-grid' }, utils.notNull([
					E('div', { 'class': masque ? 'obs-ws-disabled' : '', 'title': locTitle }, [
						field(cfg, 'exclude_country', 'Исключить страны', { placeholder: 'RU,US', disabled: masque })
					]),
					E('div', { 'class': masque ? 'obs-ws-disabled' : '', 'title': locTitle }, [
						field(cfg, 'exclude_node', 'Исключить узлы', { placeholder: 'SJC', disabled: masque })
					]),
					field(cfg, 'target', 'Target IP/CIDR (-target)', { placeholder: '162.159.192.0/24' }),
					field(cfg, 'port', 'Порт (-port)', { type: 'number', min: 1, max: 65535 }),
					select(cfg, 'sweep_ports', 'Sweep ports', [['none', 'none'], ['open', 'open'], ['all', 'all']]),
					field(cfg, 'ping_target', 'Ping target', { placeholder: '1.1.1.1' }),
					field(cfg, 'tun_ping_count', 'TUN ping count', { type: 'number', min: 1, max: 20 }),
					select(cfg, 'best_by', 'Лучшие по', [['ping', 'Ping'], ['speed', 'Speed']]),
					field(cfg, 'timeout', 'Timeout, сек', { type: 'number', min: 1, max: 120 }),
					field(cfg, 'tunnel_jobs', 'Tunnel jobs', { type: 'number', min: 1, max: 64 })
				]))
			];
			if (isAwg(cfg.proto)) {
				expertBlocks.push(E('div', { 'class': 'obs-ws-expert-sub' }, [
					E('div', { 'class': 'obs-label' }, 'Параметры AmneziaWG'),
					E('div', { 'class': 'obs-ws-form-grid' }, [
						select(cfg, 'gen_i1', 'I1 generator', [['quic', 'quic'], ['dns', 'dns'], ['sip', 'sip'], ['stun', 'stun'], ['random', 'random'], ['none', 'none'], ['custom', 'custom']]),
						field(cfg, 'i1_sni', 'I1 SNI', { placeholder: 'cloudflare.com' }),
						field(cfg, 'i1', 'I1 custom', { placeholder: '<b 0xc7...>' }),
						field(cfg, 'jc', 'Jc', { type: 'number' }),
						field(cfg, 'jmin', 'Jmin', { type: 'number' }),
						field(cfg, 'jmax', 'Jmax', { type: 'number' })
					]),
					E('div', { 'class': 'xui-toolbar-left' }, [toggle(cfg, 'gen_junk', 'Генерировать junk (-gen-junk)')])
				]));
			}
			if (cfg.proto === 'awg31') {
				expertBlocks.push(E('div', { 'class': 'obs-ws-expert-sub' }, [
					E('div', { 'class': 'obs-label' }, 'Параметры AmneziaWG 3.1'),
					E('div', { 'class': 'obs-ws-form-grid' }, [
						field(cfg, 'padding', 'Padding (-padding)'),
						field(cfg, 'rekey_after', 'Rekey after'),
						field(cfg, 'rekey_timeout', 'Rekey timeout'),
						field(cfg, 'reject_after', 'Reject after'),
						field(cfg, 'keepalive_timeout', 'Keepalive timeout'),
						field(cfg, 'max_handshakes', 'Max handshakes', { type: 'number' })
					]),
					E('div', { 'class': 'xui-toolbar-left' }, [
						toggle(cfg, 'random_trailers', 'Random trailers'),
						toggle(cfg, 'disable_cookies', 'Disable cookies')
					])
				]));
			}
			if (masque) {
				expertBlocks.push(E('div', { 'class': 'obs-ws-expert-sub' }, [
					E('div', { 'class': 'obs-label' }, 'Параметры MASQUE'),
					E('div', { 'class': 'obs-ws-form-grid' }, [
						field(cfg, 'masque_sni', 'MASQUE SNI', { placeholder: 'cloudflare.com' }),
						field(cfg, 'masque_attempts', 'MASQUE attempts', { type: 'number', min: 1, max: 20 })
					])
				]));
			}
			if (!masque) {
				expertBlocks.push(E('div', { 'class': 'obs-ws-through' }, utils.notNull([
					toggle(cfg, 'through', 'WARP-in-WARP (-through)', function() { h.refreshPanel(true); }),
					cfg.through ? E('div', { 'class': 'obs-ws-form-grid' }, [
						field(cfg, 'outer_endpoint', 'Outer endpoint ip:port', { placeholder: '162.159.192.1:2408' }),
						select(cfg, 'inner_proto', 'Внутренний протокол', [['wg', 'WG'], ['awg', 'AWG'], ['awg31', 'AWG 3.1']])
					]) : null,
					cfg.through ? E('small', { 'class': 'sm-text-muted' }, 'Можно также нажать «Outer» в любой строке результатов WG/AWG.') : null
				])));
			}
			expertPanel = E('div', { 'class': 'obs-ws-expert-panel' }, expertBlocks);
		}

		var actionBar = E('div', { 'class': 'obs-ws-action-bar' }, utils.notNull([
			E('button', {
				'type': 'button',
				'class': 'xui-btn primary',
				'disabled': !canStart ? 'disabled' : null,
				'title': disabledReason,
				'click': function() { runJob('scan', 'warpscout-scan', scanParams()); }
			}, [icons.svg('play', { size: 14, class: 'obs-inline-icon' }), 'Запустить скан']),
			E('button', {
				'type': 'button',
				'class': 'xui-btn danger',
				'disabled': !jobRunning('scan') ? 'disabled' : null,
				'click': function() { cancelJob('scan', 'TERM'); }
			}, [icons.svg('stop', { size: 14, class: 'obs-inline-icon' }), 'Остановить']),
			disabledReason ? E('span', { 'class': 'obs-ws-disabled-reason' }, disabledReason) : null
		]));

		var scannerSection = panel(
			'Сканер эндпоинтов WARP',
			'Потоковый scan -stream-json: TUN ping, потери и скорость обновляются в реальном времени.',
			[presetsBar, protoSeg, quickToggles, mainGrid, expertPanel, actionBar, buildJobPanel('scan')]
		);

		var heroHost = E('div', { 'id': 'sm-ws-hero-host' }, utils.notNull([buildHeroCard(pickHeroEndpoint())]));

		var search = E('input', {
			'type': 'search',
			'class': 'obs-inp',
			'placeholder': 'Поиск endpoint, узла, выхода…',
			'value': state.wsResultSearch
		});
		search.addEventListener('input', function() { state.wsResultSearch = search.value; updateResultsAndHero(); });
		var sort = E('select', { 'class': 'obs-inp' }, [
			['tun_ping', 'Сорт: TUN Ping'],
			['ep_ping', 'Сорт: EP Ping'],
			['loss', 'Сорт: Loss %'],
			['speed', 'Сорт: Скорость']
		].map(function(s) {
			return E('option', { 'value': s[0], 'selected': state.wsResultSort === s[0] ? 'selected' : null }, s[1]);
		}));
		sort.addEventListener('change', function() { state.wsResultSort = sort.value; updateResultsAndHero(); });

		var rows = resultRows();
		var resultsPanel = panel(
			'Журнал замеров (Field Measurement Logbook)',
			'Клик по строке выбирает эндпоинт в карточке выше. Picks — лучшие по узлам; Torn — обрыв после поднятия.',
			[
				E('div', { 'class': 'obs-ws-results-toolbar' }, [
					E('div', { 'class': 'obs-ws-filter-chips' }, [
						['working', 'Рабочие'],
						['picks', 'Picks'],
						['torn', 'Torn'],
						['all', 'Все']
					].map(function(f) {
						return E('button', {
							'type': 'button',
							'class': 'xui-chip' + (state.wsResultFilter === f[0] ? ' active' : ''),
							'click': function(ev) {
								state.wsResultFilter = f[0];
								ev.currentTarget.parentNode.querySelectorAll('button').forEach(function(b) { b.className = 'xui-chip'; });
								ev.currentTarget.className = 'xui-chip active';
								updateResultsAndHero();
							}
						}, f[1]);
					})),
					E('div', { 'class': 'obs-ws-results-controls' }, [
						search,
						sort,
						E('button', {
							'type': 'button',
							'class': 'xui-btn sm',
							'click': exportLogbookReport
						}, [icons.svg('fileText', { size: 13, class: 'obs-inline-icon' }), 'Отчёт (.txt)'])
					])
				]),
				E('div', { 'class': 'xui-table-wrap obs-ws-results-wrap' }, [
					E('table', { 'class': 'obs-tbl obs-ws-results' }, [
						E('thead', {}, E('tr', {}, [
							E('th', {}, 'Endpoint'),
							E('th', {}, 'Узел / Локация'),
							E('th', {}, 'Выход (Seen As)'),
							E('th', { 'class': 'obs-num' }, 'EP / TUN Ping'),
							E('th', { 'class': 'obs-num' }, 'Loss %'),
							E('th', { 'class': 'obs-num' }, 'Скорость'),
							E('th', {}, 'Действия')
						])),
						E('tbody', { 'id': 'sm-ws-results-body' }, rows.length
							? rows.map(buildResultRow)
							: [E('tr', {}, E('td', { 'colspan': '7', 'class': 'xui-empty' }, 'Результаты появятся здесь во время сканирования.'))])
					])
				])
			],
			[E('span', { 'id': 'sm-ws-results-count', 'class': 'obs-pill info obs-mono' }, String(rows.length))],
			'obs-ws-results-panel'
		);

		return E('div', { 'class': 'xui-wrap' }, [scannerSection, heroHost, resultsPanel]);
	}

	/* ---------- View 2: DPI Tools & Quick Probe ---------- */
	function buildToolsView() {
		var fj = state.wsFindJunk;
		var fs = state.wsFindSni;
		var qp = state.wsQuickProbe;
		var st = state.warpscoutStatus || {};
		var canRun = !!st.installed;

		var junkCard = E('section', { 'class': 'obs-panel obs-ws-finder' }, [
			E('div', { 'class': 'obs-panel-head' }, [
				E('span', { 'class': 'obs-label' }, 'AWG · find-junk'),
				E('div', { 'class': 'right' }, [badge('SIGINT → лучший результат', 'dim')])
			]),
			E('div', { 'class': 'obs-ws-panel-body' }, utils.notNull([
				E('div', { 'class': 'obs-ws-form-grid' }, utils.notNull([
					select(fj, 'gen_i1', 'Генератор I1 (-gen-i1)', [
						['quic', 'QUIC'], ['dns', 'DNS'], ['sip', 'SIP'], ['stun', 'STUN'],
						['random', 'Random'], ['none', 'None'], ['custom', 'Custom']
					], function() { h.refreshPanel(true); }),
					fj.gen_i1 === 'custom' ? field(fj, 'i1', 'Custom I1 (-i1)', { placeholder: '<b 0xc700000001><r 8>' }) : null,
					field(fj, 'i1_sni', 'I1 SNI (-i1-sni)', { placeholder: 'cloudflare.com' }),
					field(fj, 'sample', 'Сэмплов (-sample)', { type: 'number', min: 1 }),
					field(fj, 'threshold', 'Порог успеха %', { type: 'number', min: 1, max: 100 }),
					field(fj, 'jt', 'Потоки (-jt)', { type: 'number', min: 1, max: 64 }),
					select(fj, 'iface', 'WAN-интерфейс (-I)', wanChoices(fj.iface))
				])),
				E('div', { 'class': 'xui-toolbar-left' }, [
					E('button', {
						'type': 'button',
						'class': 'xui-btn primary',
						'disabled': !canRun || jobRunning('find-junk') ? 'disabled' : null,
						'click': function() {
							var p = {
								sample: fj.sample,
								threshold: fj.threshold,
								tunnel_jobs: fj.jt,
								i1_sni: fj.i1_sni || '',
								iface: fj.iface || ''
							};
							if (fj.gen_i1 === 'none') p.i1 = 'none';
							else if (fj.gen_i1 === 'custom') p.i1 = fj.i1 || '';
							else p.gen_i1 = fj.gen_i1;
							runJob('find-junk', 'warpscout-find-junk', p);
						}
					}, [icons.svg('play', { size: 13, class: 'obs-inline-icon' }), 'Найти junk-параметры'])
				]),
				buildJobPanel('find-junk')
			]))
		]);

		var sniCard = E('section', { 'class': 'obs-panel obs-ws-finder' }, [
			E('div', { 'class': 'obs-panel-head' }, [
				E('span', { 'class': 'obs-label' }, 'MASQUE · find-sni'),
				E('div', { 'class': 'right' }, [badge('SIGINT → лучший SNI', 'dim')])
			]),
			E('div', { 'class': 'obs-ws-panel-body' }, utils.notNull([
				E('div', { 'class': 'obs-ws-form-grid' }, [
					select(fs, 'transport', 'Транспорт', [['masque', 'MASQUE H3 (QUIC)'], ['masque-h2', 'MASQUE H2 (TCP)']]),
					field(fs, 'threshold', 'Порог успеха %', { type: 'number', min: 1, max: 100 }),
					field(fs, 'masque_attempts', 'Попытки (-masque-attempts)', { type: 'number', min: 1, max: 20 }),
					field(fs, 'jt', 'Потоки (-jt)', { type: 'number', min: 1, max: 64 }),
					select(fs, 'iface', 'WAN-интерфейс (-I)', wanChoices(fs.iface))
				]),
				E('div', { 'class': 'xui-toolbar-left' }, [
					E('button', {
						'type': 'button',
						'class': 'xui-btn primary',
						'disabled': !canRun || jobRunning('find-sni') ? 'disabled' : null,
						'click': function() {
							runJob('find-sni', 'warpscout-find-sni', {
								proto: fs.transport,
								threshold: fs.threshold,
								masque_attempts: fs.masque_attempts,
								tunnel_jobs: fs.jt,
								iface: fs.iface || ''
							});
						}
					}, [icons.svg('play', { size: 13, class: 'obs-inline-icon' }), 'Найти SNI'])
				]),
				buildJobPanel('find-sni')
			]))
		]);

		var probeOut = null;
		if (qp.busy) {
			probeOut = E('div', { 'class': 'xui-alert info' }, [
				icons.svg('spinner', { size: 14, class: 'obs-inline-icon obs-icon-spin' }),
				'Выполняется SOCKS-проверка ' + qp.endpoint + '…'
			]);
		} else if (qp.error) {
			probeOut = E('div', { 'class': 'xui-alert err' }, qp.error);
		} else if (qp.result) {
			var r = qp.result;
			var ok = r.ok !== false && r.reachable !== false;
			var ms = r.check_url_ms != null && r.check_url_ms > 0 ? r.check_url_ms : r.delay_ms;
			var code = r.check_url_status != null && r.check_url_status > 0 ? r.check_url_status : r.http_status;
			probeOut = E('div', { 'class': 'xui-alert ' + (ok ? 'info' : 'err') + ' obs-ws-job-result' }, [
				E('div', {}, ok
					? ('Exit IP: ' + (r.exit_ip || '—') + ' · ' + [r.country, r.city, r.asn_org].filter(Boolean).join(', ') + (ms != null ? ' · ' + ms + ' мс' : '') + (code ? ' · HTTP ' + code : ''))
					: (r.error || 'Проверка не прошла')),
				E('pre', { 'class': 'obs-px-code-block obs-mono' }, JSON.stringify(r, null, 2))
			]);
		}

		var probeCard = panel(
			'Быстрая SOCKS-проверка эндпоинта',
			'Поднимает временный локальный SOCKS5-туннель к указанному IP:port без изменения конфигурации роутера.',
			[
				E('div', { 'class': 'obs-ws-form-grid obs-ws-form-grid-4' }, [
					field(qp, 'endpoint', 'Endpoint (ip:port)', { placeholder: '162.159.192.1:2408' }),
					select(qp, 'proto', 'Протокол', [['wg', 'WG'], ['awg', 'AmneziaWG'], ['awg31', 'AWG 3.1'], ['masque', 'MASQUE H3'], ['masque-h2', 'MASQUE H2']]),
					field(qp, 'check_url', 'URL проверки', { placeholder: DEFAULT_PROBE_URL }),
					select(qp, 'iface', 'WAN-интерфейс (-I)', wanChoices(qp.iface))
				]),
				E('div', { 'class': 'xui-toolbar-left' }, utils.notNull([
					E('button', {
						'type': 'button',
						'class': 'xui-btn primary',
						'disabled': !canRun || qp.busy ? 'disabled' : null,
						'click': function() {
							var epStr = String(qp.endpoint || '').trim();
							if (!epStr) {
								ui.addNotification(null, E('p', {}, 'Укажите endpoint в формате ip:port'), 'warning');
								return;
							}
							var reqSeq = (qp._reqSeq || 0) + 1;
							qp._reqSeq = reqSeq;
							qp.busy = true;
							qp.error = null;
							qp.result = null;
							h.refreshPanel(true);
							vpn_api.runVpnJob('warpscout-probe', {
								endpoint: epStr,
								proto: qp.proto || 'awg',
								check_url: qp.check_url || DEFAULT_PROBE_URL,
								iface: qp.iface || '',
								awg: buildAwgObj(qp.proto),
								awg31: buildAwg31Obj(qp.proto),
								masque_sni: state.wsScan.masque_sni
							}).then(function(res) {
								if (qp._reqSeq !== reqSeq) return;
								qp.busy = false;
								qp.result = res || {};
								h.refreshPanel(true);
							}).catch(function(err) {
								if (qp._reqSeq !== reqSeq) return;
								qp.busy = false;
								qp.error = h.errorText(err);
								h.refreshPanel(true);
							});
						}
					}, [icons.svg('zap', { size: 13, class: 'obs-inline-icon' }), 'Проверить']),
					(qp.busy || qp.error || qp.result) ? E('button', {
						'type': 'button',
						'class': 'xui-btn ghost',
						'click': function() {
							qp._reqSeq = (qp._reqSeq || 0) + 1;
							qp.busy = false;
							qp.error = null;
							qp.result = null;
							h.refreshPanel(true);
						}
					}, [icons.svg('close', { size: 13, class: 'obs-inline-icon' }), 'Сбросить']) : null
				])),
				probeOut
			],
			null,
			'obs-ws-probe-card'
		);

		return E('div', { 'class': 'xui-wrap' }, [
			E('div', { 'class': 'obs-ws-finder-grid' }, [junkCard, sniCard]),
			probeCard
		]);
	}

	/* ---------- View 3: History ---------- */
	function buildHistoryView() {
		var list = loadHistory();
		var clearBtn = list.length ? E('button', {
			'type': 'button',
			'class': 'xui-btn sm danger',
			'click': function() {
				saveHistory([]);
				updateHistoryCountBadge();
				h.refreshPanel(true);
				ui.addNotification(null, E('p', {}, 'История сканирований очищена'), 'info');
			}
		}, [icons.svg('trash', { size: 13, class: 'obs-inline-icon' }), 'Очистить историю']) : null;

		var items = list.length
			? E('div', { 'class': 'obs-ws-history-list' }, list.map(function(run) {
				var bestEpObj = (run.endpoints || []).find(function(e) { return e && endpointOf(e) === run.best_endpoint; }) || (run.endpoints && run.endpoints[0]) || null;
				return E('div', { 'class': 'obs-panel obs-ws-history-item' }, [
					E('div', { 'class': 'obs-ws-history-main' }, [
						E('div', { 'class': 'obs-ws-history-head' }, utils.notNull([
							E('strong', { 'class': 'obs-mono' }, fmtTime(run.ts)),
							badge(protoLabel(run.proto), 'info'),
							run.preset ? badge(run.preset, 'dim') : null,
							badge('сэмплов: ' + (run.samples || '—'), 'dim'),
							badge('рабочих: ' + (run.working_count || 0), run.working_count > 0 ? 'ok' : 'dim'),
							run.picks_count > 0 ? badge('picks: ' + run.picks_count, 'ok') : null,
							run.cancelled ? badge('прерван', 'warn') : null
						])),
						E('div', { 'class': 'obs-ws-history-best obs-mono' }, utils.notNull([
							E('span', { 'class': 'sm-text-muted' }, 'Лучший: '),
							E('strong', {}, run.best_endpoint || '—'),
							run.best_node ? E('span', { 'class': 'sm-text-muted' }, ' (' + run.best_node + ')') : null,
							run.best_tun_ping > 0 ? E('span', { 'class': 'obs-ws-history-ping ' + pingClass(run.best_tun_ping) }, ' · ' + Math.round(run.best_tun_ping) + ' мс') : null
						]))
					]),
					E('div', { 'class': 'obs-ws-history-actions' }, utils.notNull([
						E('button', {
							'type': 'button',
							'class': 'xui-btn sm primary',
							'click': function() {
								state.warpscoutJobs.scan = {
									op: 'warpscout-scan',
									jobId: run.job_id || run.id,
									params: Object.assign({ proto: run.proto }, run.params || {}),
									status: {
										ok: true,
										op: 'warpscout-scan',
										state: 'done',
										progress: 100,
										done: run.total_count || 0,
										total: run.total_count || 0,
										log_tail: ['Загружено из истории сканирований (' + fmtTime(run.ts) + ')'],
										endpoints: (run.endpoints || []).slice()
									},
									result: {
										ok: true,
										best: run.best_endpoint || '',
										endpoints: (run.endpoints || []).slice()
									}
								};
								state.wsSelectedEndpoint = run.best_endpoint || '';
								state.wsView = 'scan';
								h.refreshPanel(true);
							}
						}, 'Открыть результаты'),
						E('button', {
							'type': 'button',
							'class': 'xui-btn sm',
							'click': function() {
								if (run.params && typeof run.params === 'object') {
									Object.assign(state.wsScan, run.params);
								}
								if (run.proto) state.wsScan.proto = run.proto;
								state.wsView = 'scan';
								h.refreshPanel(true);
								ui.addNotification(null, E('p', {}, 'Параметры сканирования восстановлены'), 'info');
							}
						}, 'Повторить параметры'),
						bestEpObj ? E('button', {
							'type': 'button',
							'class': 'xui-btn sm',
							'click': function() { openExportConfig(bestEpObj, run.proto); }
						}, 'Конфиг лучшего') : null,
						E('button', {
							'type': 'button',
							'class': 'xui-icon-btn danger',
							'title': 'Удалить запись',
							'aria-label': 'Удалить запись',
							'click': function() {
								var next = loadHistory().filter(function(item) { return item && item.id !== run.id; });
								saveHistory(next);
								updateHistoryCountBadge();
								h.refreshPanel(true);
							}
						}, icons.svg('trash', { size: 14 }))
					]))
				]);
			}))
			: E('div', { 'class': 'xui-empty' }, [
				E('p', {}, 'История сканирований пуста. Завершённые запуски сохраняются автоматически в браузере (до 20 запусков).')
			]);

		return panel(
			'История сканирований',
			'Локальный журнал запусков (хранится в браузере, до ' + WS_HISTORY_MAX_RUNS + ' запусков).',
			[items],
			utils.notNull([badge(list.length + ' / ' + WS_HISTORY_MAX_RUNS, 'dim'), clearBtn])
		);
	}

	/* ---------- View 4: Account & Binary ---------- */
	function deleteAccount() {
		var del = E('button', { 'type': 'button', 'class': 'xui-btn danger' }, 'Удалить аккаунт');
		var modal = h.openModal({
			title: 'Удалить WARP-аккаунт?',
			content: E('div', { 'class': 'xui-alert warn' }, 'Файл аккаунта и зарегистрированные ключи будут удалены с роутера.'),
			footer: [
				E('button', { 'type': 'button', 'class': 'xui-btn ghost', 'click': function() { modal.close(); } }, 'Отмена'),
				del
			]
		});
		del.addEventListener('click', function() {
			del.disabled = true;
			vpn_api.warpscoutDeleteAccount().then(function(res) {
				h.checkResponse(res, 'Удаление не выполнено');
				modal.close();
				ui.addNotification(null, E('p', {}, 'WARP-аккаунт удалён'), 'info');
				h.fetchWarpscoutStatus(true);
			}).catch(function(err) { h.notifyError('Ошибка удаления аккаунта', err); del.disabled = false; });
		});
	}
	function buildAccountView() {
		var st = state.warpscoutStatus || {};
		var caps = (state.vpnData && state.vpnData.capabilities) || {};
		var account = st.account || {};
		var installed = !!st.installed;

		function profile(name, present, ip4, ip6) {
			return E('div', { 'class': 'obs-ws-profile' }, [
				E('div', { 'class': 'obs-ws-profile-head' }, [
					badge(name, present ? 'ok' : 'dim'),
					E('strong', {}, present ? 'зарегистрирован' : 'нет')
				]),
				E('div', { 'class': 'obs-mono sm-text-muted' }, (ip4 || 'IPv4 —') + ' · ' + (ip6 || 'IPv6 —'))
			]);
		}

		var accountSection = panel(
			'WARP-аккаунт',
			account.path || '/etc/observatory/warpscout-account.json',
			[
				!account.exists ? E('div', { 'class': 'xui-alert info' }, 'Аккаунт ещё не создан. Зарегистрируйте его перед сканированием.') : null,
				E('div', { 'class': 'obs-ws-profile-grid' }, [
					profile('WG / AWG', account.has_wg, account.ipv4, account.ipv6),
					profile('MASQUE', account.has_masque, account.masque_ipv4, account.masque_ipv6),
					profile('Outer · WARP-in-WARP', account.has_outer, account.outer_ipv4, account.outer_ipv6)
				]),
				account.id ? E('div', { 'class': 'obs-px-field-hint obs-mono' }, 'Account ID: ' + account.id) : null,
				E('div', { 'class': 'xui-toolbar-left' }, [
					E('button', { 'type': 'button', 'class': 'xui-btn primary', 'disabled': !installed || jobRunning('register') ? 'disabled' : null, 'click': function() { register(false); } }, 'Зарегистрировать / Ротировать ключи'),
					E('button', { 'type': 'button', 'class': 'xui-btn', 'disabled': !installed || jobRunning('register') ? 'disabled' : null, 'click': function() { register(true); } }, 'Создать с нуля (-fresh)'),
					E('button', { 'type': 'button', 'class': 'xui-btn danger', 'disabled': !account.exists ? 'disabled' : null, 'click': deleteAccount }, 'Удалить аккаунт')
				]),
				buildApiBypassDetails(),
				buildJobPanel('register')
			]
		);

		var installActions = [
			E('button', {
				'type': 'button',
				'class': 'xui-btn primary',
				'disabled': jobRunning('install') || st.arch_supported === false ? 'disabled' : null,
				'click': function() { runJob('install', 'warpscout-install', { storage: state.wsInstall.storage }); }
			}, installed ? 'Обновить WARP Scout' : 'Установить WARP Scout')
		];

		var binarySection = panel(
			'Бинарник WARP Scout',
			'Управление установкой и обновлением бинарного файла warpscout.',
			[
				st.error ? E('div', { 'class': 'xui-alert err' }, st.error) : null,
				E('div', { 'class': 'obs-ws-status-grid' }, [
					E('div', {}, [E('span', { 'class': 'obs-label' }, 'Состояние'), E('div', {}, installed ? badge(st.version || 'установлен', 'ok') : badge('не установлен', 'warn'))]),
					E('div', {}, [E('span', { 'class': 'obs-label' }, 'Путь / хранилище'), E('code', { 'class': 'obs-mono' }, (st.path || '—') + ' · ' + String(st.storage || 'none').toUpperCase())]),
					E('div', {}, [E('span', { 'class': 'obs-label' }, 'Архитектура'), E('div', { 'class': 'obs-ws-arch' }, utils.notNull([badge(st.arch || st.arch_raw || 'unknown', st.arch_supported === false ? 'crit' : 'info'), st.arch_raw && st.arch_raw !== st.arch ? E('small', { 'class': 'sm-text-muted' }, ' (' + st.arch_raw + ')') : null]))]),
					E('div', {}, [E('span', { 'class': 'obs-label' }, 'Свободно'), E('div', { 'class': 'obs-mono' }, 'Flash ' + utils.fmtBytes((st.flash_free_kb != null ? st.flash_free_kb : caps.flash_free_kb || 0) * 1024) + ' · RAM ' + utils.fmtBytes((st.ram_free_kb != null ? st.ram_free_kb : caps.ram_free_kb || 0) * 1024))])
				]),
				st.arch_supported === false ? E('div', { 'class': 'xui-alert warn' }, 'Для этой архитектуры нет готового бинарника WARP Scout (например, armv7 не поддерживается).') : null,
				E('div', { 'class': 'obs-ws-form-grid' }, [
					select(state.wsInstall, 'storage', 'Куда установить', [
						['flash', 'Flash — /usr/bin/warpscout (постоянно)'],
						['ram', 'RAM — /tmp/warpscout (экономит Flash, до перезагрузки)']
					])
				]),
				buildJobPanel('install')
			],
			installActions
		);

		return E('div', { 'class': 'xui-wrap' }, [accountSection, binarySection]);
	}

	/* ---------- Root Panel ---------- */
	function buildPanel() {
		ensureActiveJobAttached();
		var bodyView = state.wsView === 'tools'
			? buildToolsView()
			: (state.wsView === 'history'
				? buildHistoryView()
				: (state.wsView === 'account' ? buildAccountView() : buildScanView()));
		return E('div', { 'class': 'xui-wrap obs-ws-root' }, utils.notNull([
			buildStatusStrip(),
			buildOnboardingBanner(),
			buildNav(),
			bodyView
		]));
	}
	function updateInPlace() {
		ensureActiveJobAttached();
		Object.keys(state.warpscoutJobs || {}).forEach(updateJobDom);
		updateBarActiveJob();
	}
	return { buildPanel: buildPanel, updateInPlace: updateInPlace };
}

return baseclass.extend({ create: createWarpscoutUi });
