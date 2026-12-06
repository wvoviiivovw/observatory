'use strict';
'require baseclass';
'require rpc';

function declare(method, params) {
	return rpc.declare({ object: 'luci.observatory', method: method, params: params || [] });
}

var getVpnData = declare('getVpnData');
var vpnExportConf = declare('vpnExportConf', ['name']);
var vpnParseConf = declare('vpnParseConf', ['raw']);
var vpnGenKeypair = declare('vpnGenKeypair', ['proto']);
var vpnTestInterface = declare('vpnTestInterface', ['name', 'url']);
var warpscoutStatus = declare('warpscoutStatus');
var vpnGetJobStatus = declare('vpnGetJobStatus', ['job_id']);
var warpscoutGenerateConf = declare('warpscoutGenerateConf', ['params']);
var vpnSaveInterface = declare('vpnSaveInterface', ['iface']);
var vpnDeleteInterface = declare('vpnDeleteInterface', ['name', 'remove_fw_rules']);
var vpnControlInterface = declare('vpnControlInterface', ['name', 'action']);
var vpnTogglePeer = declare('vpnTogglePeer', ['name', 'peer_id', 'disabled']);
var vpnStartJob = declare('vpnStartJob', ['op', 'params']);
var vpnCancelJob = declare('vpnCancelJob', ['job_id', 'signal']);
var warpscoutCreateInterface = declare('warpscoutCreateInterface', ['params']);
var warpscoutDeleteAccount = declare('warpscoutDeleteAccount');

function buildCancelledResult(st) {
	if (st && st.result && typeof st.result === 'object') {
		return Object.assign({ _cancelled: true, _jobStatus: st }, st.result);
	}
	return Object.assign({ _cancelled: true, _jobStatus: st }, st || {});
}

function pollVpnJob(jobId, opts) {
	opts = opts || {};
	var timer = null;
	var startedAt = Date.now();
	var timeoutMs = Number(opts.timeoutMs) || 1800000;
	var consecutiveErrors = 0;

	return new Promise(function(resolve, reject) {
		function finish(fn, value) {
			if (timer) clearTimeout(timer);
			timer = null;
			fn(value);
		}
		function poll() {
			if ((Date.now() - startedAt) > timeoutMs) {
				vpnCancelJob(jobId, 'TERM').catch(function() {});
				finish(reject, new Error('Превышено время ожидания задачи'));
				return;
			}
			vpnGetJobStatus(jobId).then(function(st) {
				consecutiveErrors = 0;
				if (!st || typeof st !== 'object') {
					timer = setTimeout(poll, 700);
					return;
				}
				if (typeof opts.onProgress === 'function') {
					try { opts.onProgress(st); } catch (_) {}
				}
				if (st.state === 'done') {
					finish(resolve, st.result !== undefined ? st.result : st);
					return;
				}
				if (st.state === 'cancelled') {
					finish(resolve, buildCancelledResult(st));
					return;
				}
				if (st.state === 'error' || st.ok === false) {
					var err = new Error(st.error || st.step || 'Фоновая задача завершилась с ошибкой');
					err.jobStatus = st;
					finish(reject, err);
					return;
				}
				timer = setTimeout(poll, 700);
			}).catch(function(err) {
				consecutiveErrors++;
				if (consecutiveErrors <= 8) timer = setTimeout(poll, 700);
				else finish(reject, err);
			});
		}
		timer = setTimeout(poll, opts.immediate ? 50 : 700);
	});
}

function runVpnJob(op, params, opts) {
	opts = opts || {};
	var jobId = '';
	var cancelled = false;
	var cancelSignal = 'TERM';

	var promise = vpnStartJob(String(op || ''), params || {}).then(function(started) {
		if (!started || started.ok !== true || !started.job_id)
			throw new Error((started && (started.error || started.message)) || 'vpnStartJob: пустой ответ');
		jobId = String(started.job_id);
		if (typeof opts.onProgress === 'function') {
			try { opts.onProgress(started); } catch (_) {}
		}
		if (cancelled) {
			vpnCancelJob(jobId, cancelSignal).catch(function() {});
		}
		return pollVpnJob(jobId, opts);
	});
	promise.cancel = function(signal) {
		cancelled = true;
		cancelSignal = signal === 'INT' ? 'INT' : 'TERM';
		if (!jobId) return Promise.resolve({ ok: true, signaled: false, pending: true });
		return vpnCancelJob(jobId, cancelSignal);
	};
	promise.getJobId = function() { return jobId; };
	return promise;
}

function attachVpnJob(jobId, opts) {
	opts = opts || {};
	var id = String(jobId || '');
	if (!id) {
		var failed = Promise.reject(new Error('attachVpnJob: пустой job_id'));
		failed.cancel = function() { return Promise.resolve({ ok: false, error: 'missing_job_id' }); };
		failed.getJobId = function() { return ''; };
		return failed;
	}
	var pollOpts = Object.assign({}, opts, { immediate: true });
	var promise = pollVpnJob(id, pollOpts);
	promise.cancel = function(signal) {
		return vpnCancelJob(id, signal === 'INT' ? 'INT' : 'TERM');
	};
	promise.getJobId = function() { return id; };
	return promise;
}

return baseclass.extend({
	getVpnData: getVpnData,
	callGetVpnData: getVpnData,
	vpnExportConf: vpnExportConf,
	vpnParseConf: vpnParseConf,
	vpnGenKeypair: vpnGenKeypair,
	vpnTestInterface: vpnTestInterface,
	warpscoutStatus: warpscoutStatus,
	vpnGetJobStatus: vpnGetJobStatus,
	warpscoutGenerateConf: warpscoutGenerateConf,
	vpnSaveInterface: vpnSaveInterface,
	vpnDeleteInterface: vpnDeleteInterface,
	vpnControlInterface: vpnControlInterface,
	vpnTogglePeer: vpnTogglePeer,
	vpnStartJob: vpnStartJob,
	vpnCancelJob: vpnCancelJob,
	warpscoutCreateInterface: warpscoutCreateInterface,
	warpscoutDeleteAccount: warpscoutDeleteAccount,
	runVpnJob: runVpnJob,
	attachVpnJob: attachVpnJob
});
