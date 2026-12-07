'use strict';

import * as fs from 'fs';
import * as uci from 'uci';
import { SCHEMA_VERSION, S, UCI_CONFIG_PATH } from 'observatory.state';
import { ensure_uci_file, find_bin, is_private_ip, is_valid_cidr, is_valid_ip, is_valid_ipv4, is_valid_ipv6, normalize_ip, now_ms, parse_json_relaxed, read_trimmed, run_cmd, sh_single_quote, split_host_port, uci_err_msg, uci_get_safe } from 'observatory.common';

const WARPSCOUT_ACCOUNT_PATH = '/etc/observatory/warpscout-account.json';
const OBSERVATORY_ETC_DIR = '/etc/observatory';
const VPN_RUN_DIR = '/tmp/observatory_vpn';
const VPN_BIN_DIR = '/tmp/observatory_vpn/bin';
const VPN_JOBS_DIR = '/tmp/observatory_vpn/jobs';
const VPN_WORKER_BIN = '/usr/libexec/observatory_vpn_worker.uc';
const VPN_TABLE_MIN = 120;
const VPN_TABLE_MAX = 149;

const DEFAULT_I1_PROBE = '<r 2><b 0x858000010001000000000669636c6f756403636f6d0000010001c00c000100010000105a00044d583737>';
const DEFAULT_WARP_PUBKEY = 'bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=';
const DEFAULT_WARP_IPV4 = '172.16.0.2';
const DEFAULT_WARP_IPV6 = '2606:4700:110:8d87:b0ba:4148:5a61:4873';
const CHAIN_INNER_IPV4 = '172.16.0.3';
const DEFAULT_MASQUE_SNI = 'consumer-masque.cloudflareclient.com';
const DEFAULT_MASQUE_V4 = '162.159.198.2';
const DEFAULT_MASQUE_V6 = '2606:4700:104::2';

const RESERVED_IFACES = {
	lo: true,
	lan: true,
	wan: true,
	wan6: true,
	loopback: true,
	'br-lan': true,
	globals: true,
	singtun0: true,
	all: true,
	'default': true
};

const AWG_UCI_FIELDS = [
	{ key: 'jc', uci: 'awg_jc', conf: 'Jc', kind: 'int_or_str' },
	{ key: 'jmin', uci: 'awg_jmin', conf: 'Jmin', kind: 'int_or_str' },
	{ key: 'jmax', uci: 'awg_jmax', conf: 'Jmax', kind: 'int_or_str' },
	{ key: 's1', uci: 'awg_s1', conf: 'S1', kind: 'int_or_str' },
	{ key: 's2', uci: 'awg_s2', conf: 'S2', kind: 'int_or_str' },
	{ key: 's3', uci: 'awg_s3', conf: 'S3', kind: 'int_or_str' },
	{ key: 's4', uci: 'awg_s4', conf: 'S4', kind: 'int_or_str' },
	{ key: 'h1', uci: 'awg_h1', conf: 'H1', kind: 'str_or_int' },
	{ key: 'h2', uci: 'awg_h2', conf: 'H2', kind: 'str_or_int' },
	{ key: 'h3', uci: 'awg_h3', conf: 'H3', kind: 'str_or_int' },
	{ key: 'h4', uci: 'awg_h4', conf: 'H4', kind: 'str_or_int' },
	{ key: 'i1', uci: 'awg_i1', conf: 'I1', kind: 'str' },
	{ key: 'i2', uci: 'awg_i2', conf: 'I2', kind: 'str' },
	{ key: 'i3', uci: 'awg_i3', conf: 'I3', kind: 'str' },
	{ key: 'i4', uci: 'awg_i4', conf: 'I4', kind: 'str' },
	{ key: 'i5', uci: 'awg_i5', conf: 'I5', kind: 'str' },
	{ key: 'header_protection_key', uci: 'awg_header_protection_key', conf: 'HeaderProtectionKey', kind: 'str' },
	{ key: 'content_padding_addition', uci: 'awg_content_padding_addition', conf: 'ContentPaddingAddition', kind: 'str' },
	{ key: 'rekey_after_time', uci: 'awg_rekey_after_time', conf: 'RekeyAfterTime', kind: 'str' },
	{ key: 'rekey_timeout', uci: 'awg_rekey_timeout', conf: 'RekeyTimeout', kind: 'str' },
	{ key: 'reject_after_time', uci: 'awg_reject_after_time', conf: 'RejectAfterTime', kind: 'str' },
	{ key: 'keepalive_timeout', uci: 'awg_keepalive_timeout', conf: 'KeepaliveTimeout', kind: 'str' },
	{ key: 'max_handshake_attempts', uci: 'awg_max_handshake_attempts', conf: 'MaxHandshakeAttempts', kind: 'str' },
	{ key: 'random_trailers', uci: 'awg_random_trailers', conf: 'RandomTrailers', kind: 'bool' },
	{ key: 'disable_cookies', uci: 'awg_disable_cookies', conf: 'DisableCookies', kind: 'bool' }
];

const JOB_OPS_ALLOWLIST = [
	'warpscout-install',
	'warpscout-register',
	'warpscout-find-junk',
	'warpscout-find-sni',
	'warpscout-scan',
	'warpscout-probe'
];

let vpn_job_seq = 0;

function ensure_dir(path) {
	if (type(path) != 'string' || path == '')
		return;
	let parts = split(path, '/');
	let cur = '';
	for (let i = 0; i < length(parts); i++) {
		if (parts[i] == '')
			continue;
		cur += '/' + parts[i];
		try { fs.mkdir(cur); } catch (e) {}
	}
}

function parse_bool_val(v, def_val) {
	if (v == null)
		return def_val;
	if (type(v) == 'bool')
		return v;
	if (type(v) == 'int')
		return v != 0;
	let s = lc(trim('' + v));
	if (s == '')
		return def_val;
	if (s == '1' || s == 'true' || s == 'yes' || s == 'on')
		return true;
	if (s == '0' || s == 'false' || s == 'no' || s == 'off')
		return false;
	return def_val;
}

function to_str_list(v) {
	let out = [];
	if (type(v) == 'array') {
		for (let i = 0; i < length(v); i++) {
			let s = trim('' + (v[i] != null ? v[i] : ''));
			if (s != '')
				push(out, s);
		}
	} else if (v != null) {
		let parts = split(trim('' + v), /[, \t\r\n]+/);
		for (let i = 0; i < length(parts); i++) {
			let s = trim(parts[i]);
			if (s != '')
				push(out, s);
		}
	}
	return out;
}

function push_unique(arr, val) {
	if (val == null || val == '')
		return;
	for (let i = 0; i < length(arr); i++) {
		if (arr[i] == val)
			return;
	}
	push(arr, val);
}

function is_valid_vpn_ifname(name, allow_dash) {
	if (type(name) != 'string')
		return false;
	let s = trim(name);
	if (s != name || length(s) < 1 || length(s) > 15)
		return false;
	let re = allow_dash ? /^[a-zA-Z][a-zA-Z0-9_-]{0,14}$/ : /^[a-zA-Z][a-zA-Z0-9_]{0,14}$/;
	if (match(s, re) == null)
		return false;
	if (exists(RESERVED_IFACES, lc(s)))
		return false;
	return true;
}

function is_vpn_proto(proto) {
	let p = lc(trim('' + (proto || '')));
	return (p == 'wireguard' || p == 'amneziawg' || p == 'openvpn' || p == 'openconnect');
}

function is_valid_job_id(id) {
	return type(id) == 'string' && match(id, /^[A-Za-z0-9_-]{4,64}$/) != null;
}

function is_allowed_job_op(op) {
	if (type(op) != 'string')
		return false;
	for (let i = 0; i < length(JOB_OPS_ALLOWLIST); i++) {
		if (JOB_OPS_ALLOWLIST[i] == op)
			return true;
	}
	return false;
}

function has_no_ctrl_chars(s) {
	if (type(s) != 'string')
		return false;
	return index(s, '\r') < 0 && index(s, '\n') < 0 && index(s, chr(0)) < 0;
}

function extract_http_url_host(url) {
	if (type(url) != 'string')
		return '';
	let s = trim(url);
	let ls = lc(s);
	if (substr(ls, 0, 7) == 'http://')
		s = substr(s, 7);
	else if (substr(ls, 0, 8) == 'https://')
		s = substr(s, 8);
	else
		return '';
	let cut = length(s);
	for (let i = 0; i < length(s); i++) {
		let c = substr(s, i, 1);
		if (c == '/' || c == '?' || c == '#') {
			cut = i;
			break;
		}
	}
	let auth = substr(s, 0, cut);
	let at = rindex(auth, '@');
	if (at >= 0)
		auth = substr(auth, at + 1);
	if (auth == '')
		return '';
	if (substr(auth, 0, 1) == '[') {
		let rb = index(auth, ']');
		if (rb <= 1)
			return '';
		return lc(substr(auth, 1, rb - 1));
	}
	let col = index(auth, ':');
	if (col >= 0)
		auth = substr(auth, 0, col);
	return lc(auth);
}

function is_ssrf_blocked_url(url) {
	let host = extract_http_url_host(url);
	if (host == '')
		return true;
	while (length(host) > 0 && substr(host, length(host) - 1) == '.')
		host = substr(host, 0, length(host) - 1);
	if (host == '')
		return true;
	let pct = index(host, '%');
	if (pct >= 0)
		host = substr(host, 0, pct);
	if (host == 'localhost' || host == 'localhost.localdomain' ||
		(length(host) > 10 && substr(host, length(host) - 10) == '.localhost') ||
		host == '0.0.0.0' || host == '::' || host == '::1')
		return true;
	if (substr(host, 0, 4) == '127.' || substr(host, 0, 8) == '169.254.' || substr(host, 0, 2) == '0.')
		return true;
	if (is_valid_ip(host) && is_private_ip(host))
		return true;
	if (substr(host, 0, 7) == '::ffff:') {
		let mapped = substr(host, 7);
		if (substr(mapped, 0, 4) == '127.' || substr(mapped, 0, 8) == '169.254.' ||
			mapped == '0.0.0.0' || substr(mapped, 0, 2) == '0.' ||
			(is_valid_ip(mapped) && is_private_ip(mapped)))
			return true;
	}
	if (index(host, ':') >= 0) {
		let nip = normalize_ip(host);
		if (nip == '0000:0000:0000:0000:0000:0000:0000:0001' ||
			nip == '0000:0000:0000:0000:0000:0000:0000:0000')
			return true;
		let p4 = substr(nip, 0, 4);
		if (substr(p4, 0, 2) == 'fe') {
			let c3 = substr(p4, 2, 1);
			if (c3 == '8' || c3 == '9' || c3 == 'a' || c3 == 'b')
				return true;
		}
		if (substr(nip, 0, 25) == '0000:0000:0000:0000:ffff:') {
			let v4h = substr(nip, 25);
			if (substr(v4h, 0, 2) == '7f' || substr(v4h, 0, 4) == 'a9fe' ||
				v4h == '0000:0000' || substr(v4h, 0, 2) == '00')
				return true;
		}
	}
	if (match(host, /^(0x[0-9a-f]+|[0-9]+)$/) != null || match(host, /^0[0-7]+\./) != null)
		return true;
	return false;
}

function read_mem_total_kb() {
	let raw = fs.readfile('/proc/meminfo');
	if (!raw)
		return 0;
	let m = match(raw, /MemTotal:[ \t]+([0-9]+)[ \t]+kB/);
	return m ? int(m[1]) : 0;
}

function free_kb_for_dir(dir) {
	let probe = (type(dir) == 'string' && dir != '') ? dir : '/';
	while (probe != '' && probe != '/' && !fs.access(probe, 'r')) {
		let sl = rindex(probe, '/');
		probe = (sl > 0) ? substr(probe, 0, sl) : '/';
	}
	let out = run_cmd('df -k ' + sh_single_quote(probe) + ' 2>/dev/null') || '';
	let lines = split(trim(out), '\n');
	if (length(lines) < 2)
		return 0;
	let cols = split(trim(lines[length(lines) - 1]), /[ \t]+/);
	if (length(cols) >= 4 && match(cols[3], /^[0-9]+$/))
		return int(cols[3]);
	return 0;
}

function check_kmod_avail(mod_name) {
	if (fs.stat('/sys/module/' + mod_name) != null)
		return true;
	let proc_mods = fs.readfile('/proc/modules');
	if (proc_mods) {
		let lines = split(proc_mods, '\n');
		let pfx = mod_name + ' ';
		let plen = length(pfx);
		for (let i = 0; i < length(lines); i++) {
			if (substr(lines[i], 0, plen) == pfx)
				return true;
		}
	}
	let kver = read_trimmed('/proc/sys/kernel/osrelease') || '';
	if (kver == '')
		kver = trim(run_cmd('uname -r 2>/dev/null') || '');
	if (kver != '') {
		let exts = ['.ko', '.ko.gz', '.ko.xz', '.ko.zst'];
		for (let i = 0; i < length(exts); i++) {
			if (fs.access('/lib/modules/' + kver + '/' + mod_name + exts[i], 'r'))
				return true;
		}
		let needle = '/' + mod_name + '.ko';
		let mb = fs.readfile('/lib/modules/' + kver + '/modules.builtin');
		if (mb && index(mb, needle) >= 0)
			return true;
		let md = fs.readfile('/lib/modules/' + kver + '/modules.dep');
		if (md && index(md, needle) >= 0)
			return true;
	}
	let modprobe_bin = find_bin(['/sbin/modprobe', '/usr/sbin/modprobe', '/bin/modprobe', '/usr/bin/modprobe']);
	if (modprobe_bin && system([modprobe_bin, '-n', '-q', mod_name]) == 0)
		return true;
	return false;
}

function detect_elf_little_endian(path) {
	let f = null;
	let hdr = null;
	try {
		f = fs.open(path, 'r');
		if (f) {
			hdr = f.read(8);
			f.close();
		}
	} catch (e) {
		hdr = null;
	}
	if (!hdr || length(hdr) < 6)
		return null;
	if (ord(hdr, 0) != 0x7f || ord(hdr, 1) != 0x45 || ord(hdr, 2) != 0x4c || ord(hdr, 3) != 0x46)
		return null;
	let ei_data = ord(hdr, 5);
	if (ei_data == 1)
		return true;
	if (ei_data == 2)
		return false;
	return null;
}

function detect_warpscout_arch() {
	let uname_m = trim(run_cmd('uname -m 2>/dev/null') || '');
	let rel = '';
	try { rel = fs.readfile('/etc/openwrt_release') || ''; } catch (e) { rel = ''; }
	let dm = match(rel, /DISTRIB_ARCH=['"]?([A-Za-z0-9_.-]+)['"]?/);
	let distrib_arch = dm ? dm[1] : '';
	let raw = (uname_m != '') ? uname_m : distrib_arch;
	let ul = lc(uname_m);
	let dl = lc(distrib_arch);

	if (ul == 'x86_64' || ul == 'amd64' || dl == 'x86_64' || dl == 'amd64')
		return { arch: 'amd64', raw: raw, supported: true };

	if (ul == 'aarch64' || ul == 'arm64' || substr(dl, 0, 7) == 'aarch64' || substr(dl, 0, 5) == 'arm64')
		return { arch: 'arm64', raw: raw, supported: true };

	if (substr(ul, 0, 6) == 'mips64' || substr(dl, 0, 6) == 'mips64')
		return { arch: '', raw: raw, supported: false };

	if (substr(ul, 0, 4) == 'mips' || substr(dl, 0, 4) == 'mips') {
		if (index(ul, 'mipsel') >= 0 || index(dl, 'mipsel') >= 0)
			return { arch: 'mipsle', raw: raw, supported: true };
		let le = detect_elf_little_endian('/bin/sh');
		if (le == true)
			return { arch: 'mipsle', raw: raw, supported: true };
		return { arch: 'mips', raw: raw, supported: true };
	}

	return { arch: '', raw: raw, supported: false };
}

function find_warpscout_bin() {
	let cands = ['/usr/bin/warpscout', VPN_BIN_DIR + '/warpscout', '/usr/local/bin/warpscout'];
	for (let i = 0; i < length(cands); i++) {
		if (fs.access(cands[i], 'x')) {
			let st = (substr(cands[i], 0, 5) == '/tmp/') ? 'ram' : 'flash';
			return { path: cands[i], storage: st };
		}
	}
	return { path: null, storage: 'none' };
}

function detect_vpn_capabilities() {
	let wg_bin = find_bin(['/usr/bin/wg', '/sbin/wg', '/usr/sbin/wg', '/bin/wg']);
	let awg_bin = find_bin(['/usr/bin/awg', '/sbin/awg', '/usr/sbin/awg', '/bin/awg']);
	let awg_go_bin = find_bin(['/usr/bin/amneziawg-go', '/usr/sbin/amneziawg-go', '/sbin/amneziawg-go', '/bin/amneziawg-go']);
	let ovpn_bin = find_bin(['/usr/sbin/openvpn', '/usr/bin/openvpn', '/sbin/openvpn', '/bin/openvpn']);
	let usque_bin = find_bin(['/usr/bin/usque', VPN_BIN_DIR + '/usque', '/usr/local/bin/usque', '/opt/bin/usque']);

	let has_awg31 = false;
	let awg_proto_sh = null;
	try { awg_proto_sh = fs.readfile('/lib/netifd/proto/amneziawg.sh'); } catch (e) { awg_proto_sh = null; }
	if (awg_proto_sh && index(awg_proto_sh, 'awg_content_padding_addition') >= 0)
		has_awg31 = true;

	let ws = find_warpscout_bin();
	let ws_ver = null;
	if (ws.path) {
		let vraw = trim(run_cmd(sh_single_quote(ws.path) + ' version 2>/dev/null') || '');
		if (vraw != '') {
			let vlines = split(vraw, '\n');
			ws_ver = trim(vlines[0]);
		}
	}

	let arch_info = detect_warpscout_arch();
	let truba_installed = fs.access('/etc/config/truba_proxy', 'r') || fs.access('/usr/libexec/truba_proxy.uc', 'r');

	return {
		has_wg: (wg_bin != null),
		has_wg_kmod: check_kmod_avail('wireguard'),
		has_awg: (awg_bin != null),
		has_awg_kmod: check_kmod_avail('amneziawg'),
		has_awg_go: (awg_go_bin != null),
		has_awg31: has_awg31,
		has_openvpn: (ovpn_bin != null),
		has_usque: (usque_bin != null),
		has_warpscout: (ws.path != null),
		warpscout_path: ws.path,
		warpscout_storage: ws.storage,
		warpscout_version: ws_ver,
		warpscout_arch: arch_info.arch,
		warpscout_arch_raw: arch_info.raw,
		warpscout_arch_supported: arch_info.supported,
		truba_proxy_installed: truba_installed ? true : false,
		mem_total_kb: read_mem_total_kb(),
		flash_free_kb: free_kb_for_dir('/etc/observatory'),
		ram_free_kb: free_kb_for_dir('/tmp')
	};
}

function read_json_file_safe(path) {
	let raw = null;
	try { raw = fs.readfile(path); } catch (e) { raw = null; }
	if (!raw || trim(raw) == '')
		return null;
	let parsed = null;
	try { parsed = json(raw); } catch (e) { parsed = null; }
	return parsed;
}

function write_json_atomic(path, obj) {
	let sl = rindex(path, '/');
	if (sl > 0)
		ensure_dir(substr(path, 0, sl));
	let tmp = path + '.tmp';
	try {
		fs.writefile(tmp, sprintf('%J\n', obj));
		fs.rename(tmp, path);
		return true;
	} catch (e) {
		try { fs.unlink(tmp); } catch (e2) {}
		return false;
	}
}

function read_warpscout_account_raw() {
	let j = read_json_file_safe(WARPSCOUT_ACCOUNT_PATH);
	if (type(j) != 'object')
		return null;
	if (!j.private_key || !j.peer_public_key)
		return null;
	return j;
}

function summarize_warpscout_account() {
	let st = null;
	try { st = fs.stat(WARPSCOUT_ACCOUNT_PATH); } catch (e) { st = null; }
	if (!st) {
		return {
			exists: false,
			path: WARPSCOUT_ACCOUNT_PATH,
			id: null,
			ipv4: null,
			ipv6: null,
			has_wg: false,
			has_masque: false,
			has_outer: false,
			masque_ipv4: null,
			masque_ipv6: null,
			outer_ipv4: null,
			outer_ipv6: null,
			mtime: 0
		};
	}
	let j = read_json_file_safe(WARPSCOUT_ACCOUNT_PATH);
	if (type(j) != 'object') {
		return {
			exists: true,
			path: WARPSCOUT_ACCOUNT_PATH,
			id: null,
			ipv4: null,
			ipv6: null,
			has_wg: false,
			has_masque: false,
			has_outer: false,
			masque_ipv4: null,
			masque_ipv6: null,
			outer_ipv4: null,
			outer_ipv6: null,
			mtime: int(st.mtime || 0)
		};
	}
	let has_wg = (type(j.private_key) == 'string' && j.private_key != '' && type(j.peer_public_key) == 'string' && j.peer_public_key != '');
	let has_masque = (type(j.masque) == 'object' && type(j.masque.private_key) == 'string' && j.masque.private_key != '');
	let has_outer = (type(j.outer) == 'object' && type(j.outer.private_key) == 'string' && j.outer.private_key != '');
	return {
		exists: true,
		path: WARPSCOUT_ACCOUNT_PATH,
		id: j.id || null,
		ipv4: j.ipv4 || null,
		ipv6: j.ipv6 || null,
		has_wg: has_wg,
		has_masque: has_masque,
		has_outer: has_outer,
		masque_ipv4: has_masque ? (j.masque.ipv4 || null) : null,
		masque_ipv6: has_masque ? (j.masque.ipv6 || null) : null,
		outer_ipv4: has_outer ? (j.outer.ipv4 || null) : null,
		outer_ipv6: has_outer ? (j.outer.ipv6 || null) : null,
		mtime: int(st.mtime || 0)
	};
}

function read_job_json(id) {
	if (!is_valid_job_id(id))
		return { ok: false, state: 'error', error: 'invalid_job_id' };
	let p = VPN_JOBS_DIR + '/' + id + '.json';
	let st = read_json_file_safe(p);
	if (type(st) != 'object')
		return { ok: false, state: 'error', error: 'job_not_found', job_id: id };
	if (st.state == 'running') {
		let pid = int(st.pid || 0);
		let age = time() - int(st.updated_at || st.started_at || 0);
		if ((pid > 0 && !fs.access('/proc/' + pid, 'r')) || (pid == 0 && age > 20)) {
			st.state = 'error';
			st.ok = false;
			st.error = st.error || 'job_worker_exited';
			st.step = 'Фоновая задача завершилась неожиданно';
			st.updated_at = time();
			write_json_atomic(p, st);
		}
	}
	return st;
}

function find_active_vpn_job(target_op) {
	let list = null;
	try { list = fs.lsdir(VPN_JOBS_DIR); } catch (e) { list = null; }
	if (!list)
		return null;
	for (let i = 0; i < length(list); i++) {
		let fn = list[i];
		if (length(fn) < 6 || substr(fn, length(fn) - 5) != '.json')
			continue;
		if (length(fn) > 10 && substr(fn, length(fn) - 10) == '.args.json')
			continue;
		let jid = substr(fn, 0, length(fn) - 5);
		let st = read_job_json(jid);
		if (type(st) == 'object' && st.state == 'running') {
			if (!target_op || st.op == target_op)
				return st;
		}
	}
	return null;
}

function compute_wg_pubkey(priv_key, preferred_proto) {
	if (type(priv_key) != 'string' || trim(priv_key) == '')
		return '';
	let candidates = (preferred_proto == 'amneziawg')
		? ['/usr/bin/awg', '/sbin/awg', '/usr/sbin/awg', '/bin/awg', '/usr/bin/wg', '/sbin/wg', '/usr/sbin/wg', '/bin/wg']
		: ['/usr/bin/wg', '/sbin/wg', '/usr/sbin/wg', '/bin/wg', '/usr/bin/awg', '/sbin/awg', '/usr/sbin/awg', '/bin/awg'];
	let bin = find_bin(candidates);
	if (!bin)
		return '';
	let out = run_cmd('printf %s ' + sh_single_quote(trim(priv_key)) + ' | ' + sh_single_quote(bin) + ' pubkey 2>/dev/null');
	return out ? trim(out) : '';
}

function parse_full_wg_dump_into(raw, tool, out_by_dev, now_s) {
	if (!raw || trim(raw) == '')
		return;
	let lines = split(raw, '\n');
	for (let i = 0; i < length(lines); i++) {
		let line = lines[i];
		if (!line || trim(line) == '')
			continue;
		let cols = split(line, '\t');
		if (length(cols) < 5)
			continue;
		let dev = trim(cols[0]);
		if (dev == '' || !match(dev, /^[a-zA-Z0-9._-]+$/))
			continue;
		if (exists(out_by_dev, dev) && out_by_dev[dev].tool != tool)
			continue;
		if (!exists(out_by_dev, dev)) {
			out_by_dev[dev] = {
				tool: tool,
				public_key: '',
				listen_port: 0,
				peers_by_pub: {},
				peers_list: []
			};
		}
		let entry = out_by_dev[dev];
		let is_peer = (length(cols) >= 9) &&
			match(cols[5], /^[0-9]+$/) &&
			match(cols[6], /^[0-9]+$/) &&
			match(cols[7], /^[0-9]+$/) &&
			(cols[8] == 'off' || match(cols[8], /^[0-9]+$/)) &&
			(cols[3] == '(none)' || index(cols[3], ':') >= 0);

		if (!is_peer && length(cols) >= 5 && index(cols[3], ':') < 0 && cols[3] != '(none)' &&
			(cols[3] == 'off' || match(cols[3], /^[0-9]+$/))) {
			if (cols[2] && cols[2] != '(none)')
				entry.public_key = trim(cols[2]);
			if (match(cols[3], /^[0-9]+$/))
				entry.listen_port = int(cols[3]);
			continue;
		}
		if (!is_peer)
			continue;

		let pub = trim(cols[1]);
		let ep = (cols[3] != '(none)' && cols[3] != '') ? cols[3] : '';
		let sp = (ep != '') ? split_host_port(ep) : { ip: '', port: 0 };
		let aips = [];
		if (cols[4] && cols[4] != '(none)') {
			let ap = split(cols[4], ',');
			for (let j = 0; j < length(ap); j++) {
				let item = trim(ap[j]);
				if (item != '' && item != '(none)')
					push(aips, item);
			}
		}
		let hs = int(cols[5]);
		let lhs = null;
		let active = false;
		if (hs > 0) {
			lhs = now_s - hs;
			if (lhs < 0) lhs = 0;
			if (lhs <= 180)
				active = true;
		}
		let pinfo = {
			public_key: pub,
			preshared_key_set: (cols[2] != '(none)' && cols[2] != ''),
			endpoint_host: sp.ip || '',
			endpoint_port: sp.port || 0,
			allowed_ips: aips,
			latest_handshake_sec: lhs,
			active: active,
			transfer_rx: int(cols[6]),
			transfer_tx: int(cols[7]),
			persistent_keepalive: match(cols[8], /^[0-9]+$/) ? int(cols[8]) : 0
		};
		entry.peers_by_pub[pub] = pinfo;
		push(entry.peers_list, pinfo);
	}
}

function collect_live_wg_dump() {
	let by_dev = {};
	let now_s = time();
	let awg_bin = find_bin(['/usr/bin/awg', '/sbin/awg', '/usr/sbin/awg', '/bin/awg']);
	if (awg_bin)
		parse_full_wg_dump_into(run_cmd(sh_single_quote(awg_bin) + ' show all dump 2>/dev/null'), 'awg', by_dev, now_s);
	let wg_bin = find_bin(['/usr/bin/wg', '/sbin/wg', '/usr/sbin/wg', '/bin/wg']);
	if (wg_bin)
		parse_full_wg_dump_into(run_cmd(sh_single_quote(wg_bin) + ' show all dump 2>/dev/null'), 'wg', by_dev, now_s);
	return by_dev;
}

function read_ubus_netifd_dump() {
	let out = {};
	let raw = run_cmd('ubus call network.interface dump 2>/dev/null');
	if (!raw)
		return out;
	let j = null;
	try { j = json(trim(raw)); } catch (e) { j = null; }
	if (type(j) != 'object' || type(j.interface) != 'array')
		return out;
	for (let i = 0; i < length(j.interface); i++) {
		let it = j.interface[i];
		if (type(it) == 'object' && it.interface)
			out[it.interface] = it;
	}
	return out;
}

function read_sys_net_bytes(dev) {
	if (!dev || dev == '' || match(dev, /^[a-zA-Z0-9._-]+$/) == null)
		return { rx: 0, tx: 0, exists: false };
	let rx_s = read_trimmed('/sys/class/net/' + dev + '/statistics/rx_bytes');
	let tx_s = read_trimmed('/sys/class/net/' + dev + '/statistics/tx_bytes');
	if (rx_s == null && tx_s == null)
		return { rx: 0, tx: 0, exists: false };
	return { rx: int(rx_s || 0), tx: int(tx_s || 0), exists: true };
}

function read_awg_from_uci_sec(sec) {
	let out = {};
	if (type(sec) != 'object')
		return out;
	for (let i = 0; i < length(AWG_UCI_FIELDS); i++) {
		let f = AWG_UCI_FIELDS[i];
		let v = sec[f.uci];
		if (v == null || trim('' + v) == '')
			continue;
		let sv = trim('' + v);
		if (f.kind == 'bool') {
			out[f.key] = parse_bool_val(sv, false);
		} else if (f.kind == 'int_or_str') {
			out[f.key] = match(sv, /^[0-9]+$/) ? int(sv) : sv;
		} else if (f.kind == 'str_or_int') {
			out[f.key] = match(sv, /^[0-9]+$/) ? int(sv) : sv;
		} else {
			out[f.key] = sv;
		}
	}
	return out;
}

function read_truba_interface_outbounds() {
	let by_dev = {};
	if (!fs.access('/etc/config/truba_proxy', 'r'))
		return by_dev;
	let cur = uci.cursor();
	if (!cur || !cur.load('truba_proxy'))
		return by_dev;
	cur.foreach('truba_proxy', 'outbound', function(s) {
		if (lc(trim('' + (s.type || ''))) != 'interface')
			return;
		let dev = trim('' + (s.bind_interface || s.server || ''));
		if (dev != '' && s['.name'])
			by_dev[dev] = s['.name'];
	});
	return by_dev;
}

function read_managed_vpn_set() {
	let set = {};
	let cur = uci.cursor();
	if (!cur || !cur.load('observatory'))
		return set;
	let v = uci_get_safe(cur, 'observatory', 'settings', 'managed_vpn_ifaces');
	let list = to_str_list(v);
	for (let i = 0; i < length(list); i++)
		set[list[i]] = true;
	return set;
}

function is_kernel_vpn_dev(dev) {
	if (!dev || dev == '' || dev == 'lo' || dev == 'singtun0')
		return false;
	let ld = lc(dev);
	if (substr(ld, 0, 2) == 'wg' || substr(ld, 0, 3) == 'awg' ||
		substr(ld, 0, 3) == 'tun' || substr(ld, 0, 3) == 'tap' ||
		substr(ld, 0, 4) == 'ovpn' || substr(ld, 0, 5) == 'usque')
		return true;
	return false;
}

function detect_vpn_kind(proto, dev) {
	let p = lc(proto || '');
	let d = lc(dev || '');
	if (p == 'amneziawg' || substr(d, 0, 3) == 'awg')
		return 'amneziawg';
	if (p == 'wireguard' || substr(d, 0, 2) == 'wg')
		return 'wireguard';
	if (substr(d, 0, 5) == 'usque')
		return 'usque';
	if (p == 'openconnect')
		return 'openconnect';
	if (p == 'openvpn' || substr(d, 0, 3) == 'tun' || substr(d, 0, 3) == 'tap' || substr(d, 0, 4) == 'ovpn')
		return 'openvpn';
	return p != '' ? p : 'vpn';
}

function get_dev_ips_live(dev) {
	let ips = [];
	if (!dev || match(dev, /^[a-zA-Z0-9._-]+$/) == null)
		return ips;
	let ip_bin = find_bin(['/sbin/ip', '/usr/sbin/ip', '/bin/ip']);
	if (!ip_bin)
		return ips;
	let raw = run_cmd(ip_bin + ' -o addr show dev ' + sh_single_quote(dev) + ' 2>/dev/null') || '';
	let lines = split(raw, '\n');
	for (let i = 0; i < length(lines); i++) {
		let m = match(lines[i], /inet6?[ \t]+([^ \t]+)/);
		if (m) {
			let addr = m[1];
			if (substr(lc(addr), 0, 4) != 'fe80')
				push_unique(ips, addr);
		}
	}
	return ips;
}

function get_vpn_data() {
	let caps = detect_vpn_capabilities();
	let now_t = now_ms();
	let prev_state = (exists(S, 'vpn_prev_stats') && type(S.vpn_prev_stats) == 'object') ? S.vpn_prev_stats : { ts_ms: 0, devs: {} };
	let dt_sec = (prev_state.ts_ms > 0 && now_t > prev_state.ts_ms) ? ((now_t - prev_state.ts_ms) / 1000.0) : 0;
	let new_prev_devs = {};

	let fw_zones = [];
	let fw_zones_detail = [];
	let net_to_zone = {};
	let fw_cur = uci.cursor();
	if (fw_cur && fw_cur.load('firewall')) {
		fw_cur.foreach('firewall', 'zone', function(z) {
			let zname = trim('' + (z.name || z['.name'] || ''));
			if (zname == '')
				return;
			push_unique(fw_zones, zname);
			let nets = to_str_list(z.network);
			push(fw_zones_detail, {
				name: zname,
				input: trim('' + (z.input || '')),
				output: trim('' + (z.output || '')),
				forward: trim('' + (z.forward || '')),
				masq: parse_bool_val(z.masq, false),
				mtu_fix: parse_bool_val(z.mtu_fix, false),
				networks: nets
			});
			for (let i = 0; i < length(nets); i++) {
				if (!exists(net_to_zone, nets[i]))
					net_to_zone[nets[i]] = zname;
			}
		});
	}

	let netifd = read_ubus_netifd_dump();
	let wg_dump = collect_live_wg_dump();
	let truba_obs = read_truba_interface_outbounds();
	let managed_set = read_managed_vpn_set();

	// Collect non-loopback non-VPN system interfaces for WARP Scout -I binding
	let wan_interfaces = [];
	let wan_seen_devs = {};
	let netifd_keys = keys(netifd);
	sort(netifd_keys);
	for (let i = 0; i < length(netifd_keys); i++) {
		let ifname = netifd_keys[i];
		let it = netifd[ifname];
		if (ifname == 'loopback' || ifname == 'lan')
			continue;
		let proto = lc(trim('' + (it.proto || '')));
		let dev = trim('' + (it.l3_device || it.device || ''));
		if (dev == '' || dev == 'lo' || dev == 'singtun0' || dev == 'br-lan')
			continue;
		if (is_vpn_proto(proto) || is_kernel_vpn_dev(dev))
			continue;
		if (exists(wan_seen_devs, dev))
			continue;
		wan_seen_devs[dev] = true;
		let ips = [];
		let a4 = (type(it['ipv4-address']) == 'array') ? it['ipv4-address'] : [];
		for (let k = 0; k < length(a4); k++) {
			if (a4[k] && a4[k].address)
				push(ips, a4[k].address + (a4[k].mask != null ? ('/' + a4[k].mask) : ''));
		}
		push(wan_interfaces, {
			name: ifname,
			device: dev,
			proto: proto,
			up: (it.up == true),
			zone: exists(net_to_zone, ifname) ? net_to_zone[ifname] : '',
			ips: ips
		});
	}
	// Also include active physical Ethernet/WWAN devices not already listed
	let sys_devs = null;
	try { sys_devs = fs.lsdir('/sys/class/net'); } catch (e) { sys_devs = null; }
	if (sys_devs) {
		sort(sys_devs);
		for (let i = 0; i < length(sys_devs); i++) {
			let d = sys_devs[i];
			if (d == '.' || d == '..' || d == 'lo' || d == 'singtun0' || exists(wan_seen_devs, d))
				continue;
			if (match(d, /^(sit|ip6tnl|gre|gretap|erspan|ifb|teql|miireg|veth|docker|br-|wlan|phy|ap)/))
				continue;
			if (is_kernel_vpn_dev(d) || fs.stat('/sys/class/net/' + d + '/bridge') != null)
				continue;
			if (fs.stat('/sys/class/net/' + d + '/master') != null)
				continue;
			let oper = read_trimmed('/sys/class/net/' + d + '/operstate') || '';
			if (oper != 'up' && oper != 'unknown')
				continue;
			let ips = get_dev_ips_live(d);
			if (length(ips) == 0)
				continue;
			wan_seen_devs[d] = true;
			push(wan_interfaces, {
				name: d,
				device: d,
				proto: 'kernel',
				up: true,
				zone: '',
				ips: ips
			});
		}
	}

	// Collect UCI VPN interfaces + peer sections
	let uci_ifaces = {};
	let uci_order = [];
	let uci_peers = {};
	let net_cur = uci.cursor();
	if (net_cur && net_cur.load('network')) {
		let all_net = null;
		try { all_net = net_cur.get_all('network'); } catch (e) { all_net = null; }
		if (type(all_net) == 'object') {
			let sids = keys(all_net);
			for (let i = 0; i < length(sids); i++) {
				let sid = sids[i];
				let s = all_net[sid];
				if (type(s) != 'object')
					continue;
				let stype = s['.type'] || '';
				if (stype == 'interface') {
					let proto = lc(trim('' + (s.proto || '')));
					if (!is_vpn_proto(proto))
						continue;
					uci_ifaces[sid] = s;
					push(uci_order, sid);
				} else if (substr(stype, 0, 10) == 'wireguard_' || substr(stype, 0, 10) == 'amneziawg_') {
					let parent = substr(stype, 10);
					if (!exists(uci_peers, parent))
						uci_peers[parent] = [];
					push(uci_peers[parent], s);
				}
			}
		}
	}

	let interfaces = [];
	let seen_devs = {};

	for (let i = 0; i < length(uci_order); i++) {
		let name = uci_order[i];
		let s = uci_ifaces[name];
		let proto = lc(trim('' + (s.proto || '')));
		let ub = exists(netifd, name) ? netifd[name] : null;
		let dev = (ub && (ub.l3_device || ub.device))
			? trim('' + (ub.l3_device || ub.device))
			: trim('' + (s.device || s.ifname || name));
		if (dev != '')
			seen_devs[dev] = true;

		let addrs = to_str_list(s.addresses);
		if (length(addrs) == 0 && s.ipaddr)
			addrs = to_str_list(s.ipaddr);
		if (length(addrs) == 0 && ub) {
			let a4 = (type(ub['ipv4-address']) == 'array') ? ub['ipv4-address'] : [];
			for (let k = 0; k < length(a4); k++) {
				if (a4[k] && a4[k].address)
					push(addrs, a4[k].address + '/' + (a4[k].mask != null ? a4[k].mask : 32));
			}
			let a6 = (type(ub['ipv6-address']) == 'array') ? ub['ipv6-address'] : [];
			for (let k = 0; k < length(a6); k++) {
				if (a6[k] && a6[k].address)
					push(addrs, a6[k].address + '/' + (a6[k].mask != null ? a6[k].mask : 128));
			}
		}

		let live_wg = exists(wg_dump, dev) ? wg_dump[dev] : (exists(wg_dump, name) ? wg_dump[name] : null);
		let priv_set = (type(s.private_key) == 'string' && trim(s.private_key) != '');
		let pubkey = (live_wg && live_wg.public_key != '') ? live_wg.public_key : (priv_set ? compute_wg_pubkey(s.private_key, proto) : '');

		let raw_peers = exists(uci_peers, name) ? uci_peers[name] : [];
		let peers = [];
		let any_route_allowed = false;
		let min_hs = null;
		let active_peers = 0;
		let matched_pubs = {};

		for (let p = 0; p < length(raw_peers); p++) {
			let ps = raw_peers[p];
			let p_pub = trim('' + (ps.public_key || ''));
			let p_route = parse_bool_val(ps.route_allowed_ips, false);
			if (p_route)
				any_route_allowed = true;
			let lp = (live_wg && p_pub != '' && exists(live_wg.peers_by_pub, p_pub)) ? live_wg.peers_by_pub[p_pub] : null;
			if (p_pub != '')
				matched_pubs[p_pub] = true;
			let lhs = lp ? lp.latest_handshake_sec : null;
			let act = lp ? lp.active : false;
			if (act)
				active_peers++;
			if (lhs != null && (min_hs == null || lhs < min_hs))
				min_hs = lhs;
			push(peers, {
				id: ps['.name'] || ('peer_' + p),
				description: trim('' + (ps.description || '')),
				disabled: parse_bool_val(ps.disabled, false),
				public_key: p_pub,
				preshared_key_set: (type(ps.preshared_key) == 'string' && trim(ps.preshared_key) != ''),
				endpoint_host: trim('' + (ps.endpoint_host || (lp ? lp.endpoint_host : '') || '')),
				endpoint_port: int(ps.endpoint_port || (lp ? lp.endpoint_port : 0) || 0),
				allowed_ips: to_str_list(ps.allowed_ips),
				route_allowed_ips: p_route,
				persistent_keepalive: int(ps.persistent_keepalive || 0),
				latest_handshake_sec: lhs,
				active: act,
				transfer_rx: lp ? lp.transfer_rx : 0,
				transfer_tx: lp ? lp.transfer_tx : 0
			});
		}
		if (live_wg) {
			for (let p = 0; p < length(live_wg.peers_list); p++) {
				let lp = live_wg.peers_list[p];
				if (exists(matched_pubs, lp.public_key))
					continue;
				if (lp.active)
					active_peers++;
				if (lp.latest_handshake_sec != null && (min_hs == null || lp.latest_handshake_sec < min_hs))
					min_hs = lp.latest_handshake_sec;
				push(peers, {
					id: 'live_' + p,
					description: '',
					disabled: false,
					public_key: lp.public_key,
					preshared_key_set: lp.preshared_key_set,
					endpoint_host: lp.endpoint_host,
					endpoint_port: lp.endpoint_port,
					allowed_ips: lp.allowed_ips,
					route_allowed_ips: false,
					persistent_keepalive: lp.persistent_keepalive,
					latest_handshake_sec: lp.latest_handshake_sec,
					active: lp.active,
					transfer_rx: lp.transfer_rx,
					transfer_tx: lp.transfer_tx
				});
			}
		}

		let ip4table = trim('' + (s.ip4table || ''));
		let ip6table = trim('' + (s.ip6table || ''));
		let route_mode = (ip4table != '' || ip6table != '')
			? 'isolated'
			: ((any_route_allowed || (proto != 'wireguard' && proto != 'amneziawg')) ? 'default' : 'manual');

		let stats = read_sys_net_bytes(dev);
		let rx_bps = 0;
		let tx_bps = 0;
		if (stats.exists) {
			if (dt_sec > 0.05 && exists(prev_state.devs, dev)) {
				let pr = prev_state.devs[dev];
				let drx = stats.rx - pr.rx;
				let dtx = stats.tx - pr.tx;
				if (drx > 0) rx_bps = int(drx / dt_sec);
				if (dtx > 0) tx_bps = int(dtx / dt_sec);
			}
			new_prev_devs[dev] = { rx: stats.rx, tx: stats.tx };
		}

		let proxy_id = exists(truba_obs, dev) ? truba_obs[dev] : (exists(truba_obs, name) ? truba_obs[name] : null);
		let up = ub ? (ub.up == true) : stats.exists;

		push(interfaces, {
			name: name,
			device: dev,
			proto: proto,
			kind: detect_vpn_kind(proto, dev),
			managed_by_obs: exists(managed_set, name),
			up: up,
			disabled: parse_bool_val(s.disabled, false),
			auto: parse_bool_val(s.auto, !parse_bool_val(s.disabled, false)),
			uptime: ub ? int(ub.uptime || 0) : 0,
			addresses: addrs,
			dns: to_str_list(s.dns),
			peerdns: parse_bool_val(s.peerdns, false),
			fwmark: trim('' + (s.fwmark || '')),
			metric: int(s.metric || 0),
			nohostroute: parse_bool_val(s.nohostroute, false),
			mtu: int(s.mtu || 0),
			listen_port: int(s.listen_port || (live_wg ? live_wg.listen_port : 0) || 0),
			private_key_set: priv_set,
			public_key: pubkey,
			ip4table: ip4table,
			ip6table: ip6table,
			tunlink: trim('' + (s.tunlink || '')),
			firewall_zone: exists(net_to_zone, name) ? net_to_zone[name] : '',
			route_mode: route_mode,
			rx_bytes: stats.rx,
			tx_bytes: stats.tx,
			rx_bps: rx_bps,
			tx_bps: tx_bps,
			latest_handshake_sec: min_hs,
			handshake_ok: (min_hs != null && min_hs <= 180),
			peer_count: length(peers),
			active_peers: active_peers,
			awg: (proto == 'amneziawg') ? read_awg_from_uci_sec(s) : {},
			peers: peers,
			proxy_outbound_id: proxy_id
		});
	}

	// Discover any active kernel VPN devices not covered by UCI network
	let extra_devs = {};
	let wg_devs = keys(wg_dump);
	for (let i = 0; i < length(wg_devs); i++) {
		if (!exists(seen_devs, wg_devs[i]))
			extra_devs[wg_devs[i]] = true;
	}
	if (sys_devs) {
		for (let i = 0; i < length(sys_devs); i++) {
			let d = sys_devs[i];
			if (is_kernel_vpn_dev(d) && !exists(seen_devs, d))
				extra_devs[d] = true;
		}
	}
	let extra_list = sort(keys(extra_devs));
	for (let i = 0; i < length(extra_list); i++) {
		let dev = extra_list[i];
		let live_wg = exists(wg_dump, dev) ? wg_dump[dev] : null;
		let proto = live_wg ? ((live_wg.tool == 'awg') ? 'amneziawg' : 'wireguard') : detect_vpn_kind('', dev);
		let stats = read_sys_net_bytes(dev);
		let rx_bps = 0;
		let tx_bps = 0;
		if (stats.exists) {
			if (dt_sec > 0.05 && exists(prev_state.devs, dev)) {
				let pr = prev_state.devs[dev];
				let drx = stats.rx - pr.rx;
				let dtx = stats.tx - pr.tx;
				if (drx > 0) rx_bps = int(drx / dt_sec);
				if (dtx > 0) tx_bps = int(dtx / dt_sec);
			}
			new_prev_devs[dev] = { rx: stats.rx, tx: stats.tx };
		}
		let peers = [];
		let min_hs = null;
		let active_peers = 0;
		if (live_wg) {
			for (let p = 0; p < length(live_wg.peers_list); p++) {
				let lp = live_wg.peers_list[p];
				if (lp.active)
					active_peers++;
				if (lp.latest_handshake_sec != null && (min_hs == null || lp.latest_handshake_sec < min_hs))
					min_hs = lp.latest_handshake_sec;
				push(peers, {
					id: 'live_' + p,
					description: '',
					disabled: false,
					public_key: lp.public_key,
					preshared_key_set: lp.preshared_key_set,
					endpoint_host: lp.endpoint_host,
					endpoint_port: lp.endpoint_port,
					allowed_ips: lp.allowed_ips,
					route_allowed_ips: false,
					persistent_keepalive: lp.persistent_keepalive,
					latest_handshake_sec: lp.latest_handshake_sec,
					active: lp.active,
					transfer_rx: lp.transfer_rx,
					transfer_tx: lp.transfer_tx
				});
			}
		}
		push(interfaces, {
			name: dev,
			device: dev,
			proto: proto,
			kind: detect_vpn_kind(proto, dev),
			managed_by_obs: false,
			up: true,
			disabled: false,
			auto: true,
			uptime: 0,
			addresses: get_dev_ips_live(dev),
			dns: [],
			peerdns: false,
			fwmark: '',
			metric: 0,
			nohostroute: false,
			mtu: int(read_trimmed('/sys/class/net/' + dev + '/mtu') || 0),
			listen_port: live_wg ? live_wg.listen_port : 0,
			private_key_set: false,
			public_key: live_wg ? live_wg.public_key : '',
			ip4table: '',
			ip6table: '',
			tunlink: '',
			firewall_zone: '',
			route_mode: 'manual',
			rx_bytes: stats.rx,
			tx_bytes: stats.tx,
			rx_bps: rx_bps,
			tx_bps: tx_bps,
			latest_handshake_sec: min_hs,
			handshake_ok: (min_hs != null && min_hs <= 180),
			peer_count: length(peers),
			active_peers: active_peers,
			awg: {},
			peers: peers,
			proxy_outbound_id: exists(truba_obs, dev) ? truba_obs[dev] : null
		});
	}

	S.vpn_prev_stats = { ts_ms: now_t, devs: new_prev_devs };

	return {
		ok: true,
		schema_version: SCHEMA_VERSION,
		capabilities: caps,
		firewall_zones: fw_zones,
		firewall_zones_detail: fw_zones_detail,
		wan_interfaces: wan_interfaces,
		interfaces: interfaces
	};
}

function format_endpoint_host_port(host, port) {
	let h = trim('' + (host || ''));
	let p = int(port || 0);
	if (h == '')
		return '';
	if (p <= 0)
		return h;
	if (index(h, ':') >= 0 && substr(h, 0, 1) != '[')
		return '[' + h + ']:' + p;
	return h + ':' + p;
}

function vpn_export_conf(name) {
	let ifname = trim('' + (name || ''));
	if (!is_valid_vpn_ifname(ifname, true))
		return { ok: false, error: 'invalid_interface', message: 'Некорректное имя интерфейса' };
	let cur = uci.cursor();
	if (!cur || !cur.load('network'))
		return { ok: false, error: 'uci_load_failed', message: 'Не удалось загрузить UCI network: ' + uci_err_msg(cur) };
	let all = null;
	try { all = cur.get_all('network'); } catch (e) { all = null; }
	let s = (type(all) == 'object' && type(all[ifname]) == 'object') ? all[ifname] : null;
	if (!s || s['.type'] != 'interface')
		return { ok: false, error: 'not_found', message: 'Интерфейс не найден в UCI network: ' + ifname };
	let proto = lc(trim('' + (s.proto || '')));
	if (proto != 'wireguard' && proto != 'amneziawg')
		return { ok: false, error: 'unsupported_proto', message: 'Экспорт .conf поддерживается только для WireGuard и AmneziaWG' };

	let lines = ['[Interface]'];
	if (s.private_key && trim('' + s.private_key) != '')
		push(lines, 'PrivateKey = ' + trim('' + s.private_key));
	let addrs = to_str_list(s.addresses);
	if (length(addrs) > 0)
		push(lines, 'Address = ' + join(', ', addrs));
	if (s.listen_port && int(s.listen_port) > 0)
		push(lines, 'ListenPort = ' + int(s.listen_port));
	if (s.mtu && int(s.mtu) > 0)
		push(lines, 'MTU = ' + int(s.mtu));
	let dns_list = to_str_list(s.dns);
	if (length(dns_list) > 0)
		push(lines, 'DNS = ' + join(', ', dns_list));
	if (s.ip4table && trim('' + s.ip4table) != '')
		push(lines, 'Table = ' + trim('' + s.ip4table));

	let any_route = false;
	let peers = [];
	let peer_stype = proto + '_' + ifname;
	let alt_stype = (proto == 'amneziawg' ? 'wireguard_' : 'amneziawg_') + ifname;
	let sids = keys(all);
	for (let i = 0; i < length(sids); i++) {
		let ps = all[sids[i]];
		if (type(ps) == 'object' && (ps['.type'] == peer_stype || ps['.type'] == alt_stype)) {
			push(peers, ps);
			if (parse_bool_val(ps.route_allowed_ips, false))
				any_route = true;
		}
	}
	if (!s.ip4table && !any_route)
		push(lines, 'Table = off');

	if (proto == 'amneziawg') {
		for (let i = 0; i < length(AWG_UCI_FIELDS); i++) {
			let f = AWG_UCI_FIELDS[i];
			let v = s[f.uci];
			if (v == null || trim('' + v) == '')
				continue;
			let sv = trim('' + v);
			if (f.kind == 'bool') {
				if (parse_bool_val(sv, false))
					push(lines, f.conf + ' = on');
			} else {
				push(lines, f.conf + ' = ' + sv);
			}
		}
	}

	for (let i = 0; i < length(peers); i++) {
		let p = peers[i];
		if (parse_bool_val(p.disabled, false))
			continue;
		push(lines, '');
		push(lines, '[Peer]');
		if (p.description && trim('' + p.description) != '')
			push(lines, '# ' + trim('' + p.description));
		if (p.public_key && trim('' + p.public_key) != '')
			push(lines, 'PublicKey = ' + trim('' + p.public_key));
		if (p.preshared_key && trim('' + p.preshared_key) != '')
			push(lines, 'PresharedKey = ' + trim('' + p.preshared_key));
		let ep = format_endpoint_host_port(p.endpoint_host, p.endpoint_port);
		if (ep != '')
			push(lines, 'Endpoint = ' + ep);
		let aips = to_str_list(p.allowed_ips);
		if (length(aips) > 0)
			push(lines, 'AllowedIPs = ' + join(', ', aips));
		if (p.persistent_keepalive && int(p.persistent_keepalive) > 0)
			push(lines, 'PersistentKeepalive = ' + int(p.persistent_keepalive));
	}

	return {
		ok: true,
		name: ifname,
		proto: proto,
		conf: join('\n', lines) + '\n'
	};
}

function vpn_parse_conf(raw) {
	if (type(raw) != 'string' || length(raw) > 131072)
		return { ok: false, error: 'invalid_input', message: 'Некорректные входные данные конфигурации' };
	let text = replace(raw, '\r', '');
	let lines = split(text, '\n');
	let section = '';
	let iface_raw = {};
	let peers_raw = [];
	let cur_peer = null;

	for (let i = 0; i < length(lines); i++) {
		let line = trim(lines[i]);
		if (line == '' || substr(line, 0, 1) == '#' || substr(line, 0, 1) == ';')
			continue;
		let sm = match(line, /^\[([A-Za-z]+)\]$/);
		if (sm) {
			section = lc(sm[1]);
			if (section == 'peer') {
				cur_peer = {};
				push(peers_raw, cur_peer);
			}
			continue;
		}
		let eq = index(line, '=');
		if (eq <= 0)
			continue;
		let k = lc(trim(substr(line, 0, eq)));
		let v = trim(substr(line, eq + 1));
		if (section == 'interface')
			iface_raw[k] = v;
		else if (section == 'peer' && cur_peer != null)
			cur_peer[k] = v;
	}

	let conf_key_map = {};
	for (let i = 0; i < length(AWG_UCI_FIELDS); i++) {
		let f = AWG_UCI_FIELDS[i];
		conf_key_map[lc(f.conf)] = f;
	}

	let awg = {};
	let has_awg = false;
	let is_awg31 = false;
	let awg31_keys = {
		s3: true, s4: true,
		i1: true, i2: true, i3: true, i4: true, i5: true,
		header_protection_key: true, content_padding_addition: true,
		rekey_after_time: true, rekey_timeout: true, reject_after_time: true,
		keepalive_timeout: true, max_handshake_attempts: true,
		random_trailers: true, disable_cookies: true
	};

	let iks = keys(iface_raw);
	for (let i = 0; i < length(iks); i++) {
		let ck = iks[i];
		if (!exists(conf_key_map, ck))
			continue;
		let f = conf_key_map[ck];
		let val = iface_raw[ck];
		if (val == '')
			continue;
		has_awg = true;
		if (f.kind == 'bool') {
			awg[f.key] = parse_bool_val(val, false);
		} else if (f.kind == 'int_or_str' || f.kind == 'str_or_int') {
			awg[f.key] = match(val, /^[0-9]+$/) ? int(val) : val;
		} else {
			awg[f.key] = val;
		}
		if (exists(awg31_keys, f.key))
			is_awg31 = true;
		if ((f.key == 'h1' || f.key == 'h2' || f.key == 'h3' || f.key == 'h4') && index(val, '-') >= 0)
			is_awg31 = true;
	}

	let peers = [];
	for (let i = 0; i < length(peers_raw); i++) {
		let pr = peers_raw[i];
		let ep_str = pr.endpoint || '';
		let sp = (ep_str != '') ? split_host_port(ep_str) : { ip: '', port: 0 };
		push(peers, {
			public_key: pr.publickey || '',
			preshared_key: pr.presharedkey || '',
			endpoint_host: sp.ip || '',
			endpoint_port: sp.port || 0,
			allowed_ips: to_str_list(pr.allowedips || ''),
			persistent_keepalive: pr.persistentkeepalive ? int(pr.persistentkeepalive) : 0
		});
	}

	let proto = has_awg ? 'amneziawg' : 'wireguard';
	return {
		ok: true,
		proto: proto,
		is_awg31: is_awg31,
		'interface': {
			addresses: to_str_list(iface_raw.address || ''),
			private_key: iface_raw.privatekey || '',
			mtu: iface_raw.mtu ? int(iface_raw.mtu) : 0,
			listen_port: iface_raw.listenport ? int(iface_raw.listenport) : 0,
			dns: to_str_list(iface_raw.dns || ''),
			table: iface_raw.table || '',
			awg: awg
		},
		peers: peers
	};
}

function vpn_gen_keypair(proto) {
	let p = lc(trim('' + (proto || 'wireguard')));
	let cands = (p == 'amneziawg')
		? ['/usr/bin/awg', '/sbin/awg', '/usr/sbin/awg', '/bin/awg', '/usr/bin/wg', '/sbin/wg', '/usr/sbin/wg', '/bin/wg']
		: ['/usr/bin/wg', '/sbin/wg', '/usr/sbin/wg', '/bin/wg', '/usr/bin/awg', '/sbin/awg', '/usr/sbin/awg', '/bin/awg'];
	let bin = find_bin(cands);
	if (!bin)
		return { ok: false, error: 'missing_tools', message: 'Установите пакет wireguard-tools или amneziawg-tools (утилиты wg/awg не найдены)' };

	let priv = trim(run_cmd(sh_single_quote(bin) + ' genkey 2>/dev/null') || '');
	if (priv == '')
		return { ok: false, error: 'genkey_failed', message: 'Не удалось сгенерировать приватный ключ' };
	let pub = trim(run_cmd('printf %s ' + sh_single_quote(priv) + ' | ' + sh_single_quote(bin) + ' pubkey 2>/dev/null') || '');
	if (pub == '')
		return { ok: false, error: 'pubkey_failed', message: 'Не удалось вычислить публичный ключ' };
	let psk = trim(run_cmd(sh_single_quote(bin) + ' genpsk 2>/dev/null') || '');

	return {
		ok: true,
		private_key: priv,
		public_key: pub,
		preshared_key: psk
	};
}

function is_nonpublic_or_fake_ipv4(ip) {
	if (!is_valid_ipv4(ip))
		return true;
	let parts = split(ip, '.');
	if (length(parts) != 4)
		return true;
	let o1 = int(parts[0]);
	let o2 = int(parts[1]);
	if (o1 == 0 || o1 == 10 || o1 == 127 || o1 >= 224)
		return true;
	if (o1 == 169 && o2 == 254)
		return true;
	if (o1 == 172 && o2 >= 16 && o2 <= 31)
		return true;
	if (o1 == 192 && o2 == 168)
		return true;
	if (o1 == 198 && (o2 == 18 || o2 == 19))
		return true;
	return false;
}

function extract_http_url_host_port(url) {
	let empty = { host: '', port: 0, is_ipv6: false };
	if (type(url) != 'string')
		return empty;
	let s = trim(url);
	let ls = lc(s);
	let port = 0;
	if (substr(ls, 0, 7) == 'http://') {
		s = substr(s, 7);
		port = 80;
	} else if (substr(ls, 0, 8) == 'https://') {
		s = substr(s, 8);
		port = 443;
	} else {
		return empty;
	}
	let cut = length(s);
	for (let i = 0; i < length(s); i++) {
		let c = substr(s, i, 1);
		if (c == '/' || c == '?' || c == '#') {
			cut = i;
			break;
		}
	}
	let auth = substr(s, 0, cut);
	let at = rindex(auth, '@');
	if (at >= 0)
		auth = substr(auth, at + 1);
	if (auth == '')
		return empty;
	if (substr(auth, 0, 1) == '[') {
		let rb = index(auth, ']');
		if (rb <= 1)
			return empty;
		let host = lc(substr(auth, 1, rb - 1));
		if (substr(auth, rb + 1, 1) == ':') {
			let ps = substr(auth, rb + 2);
			if (match(ps, /^[0-9]{1,5}$/)) {
				let p = int(ps);
				if (p >= 1 && p <= 65535)
					port = p;
			}
		}
		return { host: host, port: port, is_ipv6: true };
	}
	let col = index(auth, ':');
	if (col >= 0) {
		let ps = substr(auth, col + 1);
		if (match(ps, /^[0-9]{1,5}$/)) {
			let p = int(ps);
			if (p >= 1 && p <= 65535)
				port = p;
		}
		auth = substr(auth, 0, col);
	}
	return { host: lc(auth), port: port, is_ipv6: false };
}

function parse_nslookup_ipv4(out) {
	if (type(out) != 'string' || out == '')
		return '';
	let lines = split(out, '\n');
	let in_answer = false;
	for (let i = 0; i < length(lines); i++) {
		let line = trim(lines[i]);
		if (line == '')
			continue;
		if (match(line, /^Name[ \t]*:/i) || match(line, /^Non-authoritative answer/i) || match(line, /^Authoritative answers/i)) {
			in_answer = true;
			continue;
		}
		if (!in_answer)
			continue;
		let am = match(line, /^Address([ \t]+[0-9]+)?[ \t]*:[ \t]*([^\r\n]+)$/i);
		if (!am)
			continue;
		let rest = trim(am[2]);
		let toks = split(rest, /[ \t#]+/);
		let tok = (length(toks) > 0) ? toks[0] : '';
		let col = index(tok, ':');
		if (col > 0 && index(substr(tok, col + 1), ':') < 0)
			tok = substr(tok, 0, col);
		if (is_valid_ipv4(tok) && !is_nonpublic_or_fake_ipv4(tok))
			return tok;
	}
	return '';
}

function parse_doh_json_ipv4(out) {
	if (type(out) != 'string' || trim(out) == '')
		return '';
	let obj = null;
	try { obj = json(trim(out)); } catch (e) { obj = null; }
	if (type(obj) != 'object' || type(obj.Answer) != 'array')
		return '';
	for (let i = 0; i < length(obj.Answer); i++) {
		let ans = obj.Answer[i];
		if (type(ans) != 'object' || int(ans.type) != 1)
			continue;
		let ip = trim('' + (ans.data || ''));
		if (is_valid_ipv4(ip) && !is_nonpublic_or_fake_ipv4(ip))
			return ip;
	}
	return '';
}

function dev_has_global_ipv6(dev) {
	if (type(dev) != 'string' || dev == '')
		return false;
	let ip_bin = find_bin(['/sbin/ip', '/usr/sbin/ip', '/bin/ip', '/usr/bin/ip']);
	if (!ip_bin)
		return false;
	let out = run_cmd(sh_single_quote(ip_bin) + ' -6 -o addr show dev ' + sh_single_quote(dev) + ' scope global 2>/dev/null') || '';
	return trim(out) != '';
}

function resolve_real_ipv4_for_test(host, dev, ipv4_only) {
	let h = lc(trim('' + (host || '')));
	while (length(h) > 0 && substr(h, length(h) - 1) == '.')
		h = substr(h, 0, length(h) - 1);
	if (h == '')
		return '';
	if (is_valid_ipv4(h))
		return h;
	if (index(h, ':') >= 0 || match(h, /^[a-z0-9._-]+$/) == null)
		return '';

	let use_v4 = (ipv4_only != null) ? !!ipv4_only : ((type(dev) == 'string' && dev != '') ? !dev_has_global_ipv6(dev) : false);
	let v4_flag = use_v4 ? ' -4' : '';
	let curl_bin = find_bin(['/usr/bin/curl', '/bin/curl', '/opt/bin/curl']);
	let cf_url = 'https://1.1.1.1/dns-query?name=' + h + '&type=A';

	// 1) Try DoH directly over the tunnel interface FIRST (bypasses router FakeIP & block_doh nftables)
	if (curl_bin && type(dev) == 'string' && dev != '') {
		let doh_cmd = sh_single_quote(curl_bin) + v4_flag + ' -fsS --connect-timeout 2 --max-time 3 --interface ' +
			sh_single_quote(dev) + ' -H ' + sh_single_quote('accept: application/dns-json') + ' ' +
			sh_single_quote(cf_url) + ' 2>/dev/null';
		let jout = run_cmd(doh_cmd) || '';
		let ip = parse_doh_json_ipv4(jout);
		if (ip != '')
			return ip;
	}

	// 2) Fast dig/nslookup fallback capped at 2s total
	let dig_bin = find_bin(['/usr/bin/dig', '/bin/dig', '/opt/bin/dig']);
	let nslookup_bin = find_bin(['/usr/bin/nslookup', '/bin/nslookup', '/opt/bin/nslookup']);
	if (dig_bin || nslookup_bin) {
		let dns_t0 = now_ms();
		let servers = ['1.1.1.1', '8.8.8.8'];
		for (let i = 0; i < length(servers); i++) {
			if ((now_ms() - dns_t0) >= 2000)
				break;
			let dns = servers[i];
			if (dig_bin) {
				let dout = run_cmd(sh_single_quote(dig_bin) + ' +short +time=1 +tries=1 A ' + sh_single_quote(h) + ' @' + dns + ' 2>/dev/null') || '';
				let dlines = split(dout, '\n');
				for (let k = 0; k < length(dlines); k++) {
					let cand = trim(dlines[k]);
					if (is_valid_ipv4(cand) && !is_nonpublic_or_fake_ipv4(cand))
						return cand;
				}
			} else if (nslookup_bin) {
				let ncmd = '(' + sh_single_quote(nslookup_bin) + ' ' + sh_single_quote(h) + ' ' + dns +
					' 2>/dev/null & p=$!; (sleep 1 && kill $p 2>/dev/null) </dev/null >/dev/null 2>&1 & w=$!; wait $p 2>/dev/null; kill $w 2>/dev/null)';
				let nout = run_cmd(ncmd) || '';
				let ip = parse_nslookup_ipv4(nout);
				if (ip != '')
					return ip;
			}
		}
	}

	// 3) Fallback to direct DoH if no tunnel interface was specified
	if (curl_bin && (type(dev) != 'string' || dev == '')) {
		let jout = run_cmd(sh_single_quote(curl_bin) + ' -fsS --connect-timeout 2 --max-time 2 -H ' +
			sh_single_quote('accept: application/dns-json') + ' ' + sh_single_quote(cf_url) + ' 2>/dev/null') || '';
		let ip = parse_doh_json_ipv4(jout);
		if (ip != '')
			return ip;
	}
	return '';
}

function format_vpn_curl_error(rc, http_code, stderr_raw) {
	let detail = trim(replace('' + (stderr_raw || ''), /__OBS_CURL__:[^\n]*/g, ''));
	detail = trim(replace(detail, /[\r\n\t ]+/g, ' '));
	detail = trim(replace(detail, /^curl:[ \t]*\([0-9]+\)[ \t]*/i, ''));
	if (length(detail) > 160)
		detail = substr(detail, 0, 160);

	let base = '';
	if (http_code > 0)
		base = 'HTTP ' + http_code;
	else if (rc == 6)
		base = 'Ошибка DNS (curl 6)';
	else if (rc == 7)
		base = 'Нет маршрута или соединение отклонено (curl 7)';
	else if (rc == 28)
		base = 'Таймаут соединения через туннель (curl 28)';
	else if (rc == 45)
		base = 'Не удалось привязаться к интерфейсу (curl 45)';
	else if (rc == 35 || rc == 51 || rc == 58 || rc == 60)
		base = 'Ошибка TLS/SSL (curl ' + rc + ')';
	else if (rc > 0)
		base = 'Таймаут или нет маршрута через туннель (curl ' + rc + ')';
	else
		base = 'Таймаут или нет маршрута через туннель';

	return (detail != '') ? (base + ': ' + detail) : base;
}

function vpn_test_interface(name, custom_url) {
	let ifname = '';
	try {
		ifname = trim('' + (name || ''));
		if (!is_valid_vpn_ifname(ifname, true))
			return { ok: false, error: 'invalid_interface', message: 'Некорректное имя интерфейса' };

		let test_url = (type(custom_url) == 'string') ? trim(custom_url) : '';
		if (test_url == '')
			test_url = 'https://www.gstatic.com/generate_204';
		if (match(test_url, /^https?:\/\/[^ \t\r\n]+$/) == null)
			return { ok: false, error: 'invalid_url', message: 'Некорректный URL проверки' };
		if (is_ssrf_blocked_url(test_url))
			return { ok: false, error: 'ssrf_blocked', message: 'Локальные и приватные адреса запрещены для проверки' };

		let netifd = read_ubus_netifd_dump();
		let ub = exists(netifd, ifname) ? netifd[ifname] : null;
		let dev = '';
		let is_up = false;

		if (ub) {
			dev = trim('' + (ub.l3_device || ub.device || ifname));
			is_up = (ub.up == true);
		} else {
			let cur = uci.cursor();
			if (cur && cur.load('network')) {
				let sec_proto = uci_get_safe(cur, 'network', ifname, 'proto');
				if (sec_proto != null && !is_vpn_proto(sec_proto))
					return { ok: false, error: 'not_vpn', message: 'Интерфейс ' + ifname + ' не является VPN' };
				dev = trim('' + (uci_get_safe(cur, 'network', ifname, 'device') || ifname));
			} else {
				dev = ifname;
			}
			if (is_kernel_vpn_dev(dev) && fs.stat('/sys/class/net/' + dev) != null)
				is_up = true;
		}

		if (!is_up || dev == '' || fs.stat('/sys/class/net/' + dev) == null) {
			return {
				ok: true,
				name: ifname,
				reachable: false,
				delay_ms: 0,
				http_code: 0,
				exit_ip: '',
				country: '',
				city: '',
				asn_org: '',
				error: 'Интерфейс ' + ifname + ' не активен (DOWN)'
			};
		}

		let curl_bin = find_bin(['/usr/bin/curl', '/bin/curl', '/opt/bin/curl']);
		if (!curl_bin)
			return { ok: false, error: 'curl_missing', message: 'Утилита curl не установлена' };

		let test_t0 = now_ms();
		let ipv4_only = !dev_has_global_ipv6(dev);
		let v4_flag = ipv4_only ? ' -4' : '';

		let lat_hp = extract_http_url_host_port(test_url);
		let lat_ip = (lat_hp.host != '' && !lat_hp.is_ipv6) ? resolve_real_ipv4_for_test(lat_hp.host, dev, ipv4_only) : '';
		let lat_resolve_arg = (lat_ip != '' && !is_valid_ipv4(lat_hp.host))
			? (' --resolve ' + sh_single_quote(lat_hp.host + ':' + lat_hp.port + ':' + lat_ip))
			: '';

		let lat_cmd = sh_single_quote(curl_bin) + v4_flag + ' --interface ' + sh_single_quote(dev) + lat_resolve_arg +
			' -sS --connect-timeout 3 --max-time 5 -o /dev/null -w ' + sh_single_quote('\n__OBS_CURL__:%{http_code} %{time_total}\n') +
			' ' + sh_single_quote(test_url) + ' 2>&1';
		let t0 = now_ms();
		let p_lat = fs.popen(lat_cmd, 'r');
		let lat_raw = '';
		let lat_rc = -1;
		if (p_lat) {
			lat_raw = p_lat.read('all') || '';
			let rc_val = p_lat.close();
			lat_rc = (rc_val == null) ? -1 : rc_val;
		}
		let wall_ms = now_ms() - t0;
		if (wall_ms < 0) wall_ms = 0;

		let reachable = false;
		let delay_ms = 0;
		let lat_err = '';
		let http_code = 0;
		let time_str = '';
		let cm = match(lat_raw, /__OBS_CURL__:([0-9]+)[ \t]+([0-9]+(?:\.[0-9]+)?)/);
		if (cm) {
			http_code = int(cm[1]);
			time_str = cm[2];
		}
		if (lat_rc == 0 && http_code >= 200 && http_code < 500) {
			reachable = true;
			if (time_str != '') {
				let sec_parts = split(time_str, '.');
				let whole = int(sec_parts[0]);
				let frac_str = (length(sec_parts) > 1) ? substr(sec_parts[1] + '000', 0, 3) : '000';
				delay_ms = (whole * 1000) + int(frac_str);
			}
			if (delay_ms <= 0 && wall_ms > 0)
				delay_ms = wall_ms;
		} else {
			lat_err = format_vpn_curl_error(lat_rc, http_code, lat_raw);
		}

		let exit_ip = '';
		let country = '';
		let city = '';
		let asn_org = '';

		// 1) Fast zero-DNS exit IP & country via Cloudflare trace
		let trace_t0 = now_ms();
		let trace_cmd = sh_single_quote(curl_bin) + v4_flag + ' --interface ' + sh_single_quote(dev) +
			' -fsS --connect-timeout 2 --max-time 4 ' + sh_single_quote('https://1.1.1.1/cdn-cgi/trace') + ' 2>/dev/null';
		let trace_raw = run_cmd(trace_cmd) || '';
		let trace_wall_ms = now_ms() - trace_t0;
		if (trace_wall_ms < 0) trace_wall_ms = 0;
		if (trace_raw != '') {
			let tlines = split(trace_raw, '\n');
			for (let i = 0; i < length(tlines); i++) {
				let tl = trim(tlines[i]);
				if (substr(tl, 0, 3) == 'ip=') {
					let tip = trim(substr(tl, 3));
					if (is_valid_ip(tip))
						exit_ip = tip;
				} else if (substr(tl, 0, 4) == 'loc=') {
					let tloc = trim(substr(tl, 4));
					if (tloc != '' && tloc != 'XX')
						country = tloc;
				}
			}
			if (exit_ip != '') {
				if (!reachable) {
					reachable = true;
					lat_err = '';
				}
				if (delay_ms <= 0 && trace_wall_ms > 0)
					delay_ms = trace_wall_ms;
			}
		}

		// 2) Enrich city/asn_org (or recover exit_ip if trace failed) within tight time budget
		if ((reachable || exit_ip != '' || (now_ms() - test_t0) < 6000)) {
			let geo_endpoints = [
				{ host: 'ipwho.is', url: 'https://ipwho.is/' },
				{ host: 'ifconfig.co', url: 'https://ifconfig.co/json' }
			];
			for (let gi = 0; gi < length(geo_endpoints); gi++) {
				if ((now_ms() - test_t0) >= 9500)
					break;
				let ep = geo_endpoints[gi];
				let geo_ip = resolve_real_ipv4_for_test(ep.host, dev, ipv4_only);
				let geo_resolve_arg = (geo_ip != '')
					? (' --resolve ' + sh_single_quote(ep.host + ':443:' + geo_ip))
					: '';
				let geo_cmd = sh_single_quote(curl_bin) + v4_flag + ' --interface ' + sh_single_quote(dev) + geo_resolve_arg +
					' -fsS --connect-timeout 2 --max-time 3 ' + sh_single_quote(ep.url) + ' 2>/dev/null';
				let geo_raw = run_cmd(geo_cmd) || '';
				let geo = parse_json_relaxed(geo_raw);
				if (type(geo) == 'object' && geo.success != false) {
					let g_ip = trim('' + (geo.ip || ''));
					if (exit_ip == '' && is_valid_ip(g_ip))
						exit_ip = g_ip;
					let g_cc = trim('' + (geo.country_code || geo.country_iso || geo.country || ''));
					if (country == '' && g_cc != '')
						country = g_cc;
					let g_city = trim('' + (geo.city || ''));
					if (city == '' && g_city != '')
						city = g_city;
					let g_asn = '';
					if (type(geo.connection) == 'object')
						g_asn = trim('' + (geo.connection.org || geo.connection.isp || ''));
					if (g_asn == '')
						g_asn = trim('' + (geo.asn_org || geo.asn || ''));
					if (asn_org == '' && g_asn != '')
						asn_org = g_asn;
					if (!reachable && exit_ip != '') {
						reachable = true;
						lat_err = '';
					}
					if (city != '' || asn_org != '')
						break;
				}
			}
		}

		return {
			ok: true,
			name: ifname,
			reachable: reachable,
			delay_ms: delay_ms,
			http_code: http_code,
			exit_ip: exit_ip,
			country: country,
			city: city,
			asn_org: asn_org,
			error: reachable ? '' : lat_err
		};
	} catch (e) {
		return {
			ok: false,
			name: ifname,
			reachable: false,
			delay_ms: 0,
			exit_ip: '',
			error: 'Ошибка теста: ' + e
		};
	}
}

function warpscout_status() {
	let caps = detect_vpn_capabilities();
	let acct = summarize_warpscout_account();
	let active = find_active_vpn_job(null);
	return {
		ok: true,
		installed: caps.has_warpscout,
		path: caps.warpscout_path,
		storage: caps.warpscout_storage,
		version: caps.warpscout_version,
		arch: caps.warpscout_arch,
		arch_raw: caps.warpscout_arch_raw,
		arch_supported: caps.warpscout_arch_supported,
		flash_free_kb: caps.flash_free_kb,
		ram_free_kb: caps.ram_free_kb,
		mem_total_kb: caps.mem_total_kb,
		account: acct,
		active_job: active
	};
}

function vpn_get_job_status(job_id) {
	return read_job_json(trim('' + (job_id || '')));
}

function normalize_awg_params(awg_in, awg31_in, is_awg31) {
	let a = (type(awg_in) == 'object') ? awg_in : {};
	let a31 = (type(awg31_in) == 'object') ? awg31_in : {};
	let raw_i1 = (a.i1 != null) ? trim('' + a.i1) : '';
	let eff_i1 = (raw_i1 == '') ? DEFAULT_I1_PROBE : ((lc(raw_i1) == 'none') ? '' : raw_i1);
	let out = {
		jc: (a.jc != null && a.jc != '') ? int(a.jc) : 6,
		jmin: (a.jmin != null && a.jmin != '') ? int(a.jmin) : 10,
		jmax: (a.jmax != null && a.jmax != '') ? int(a.jmax) : 50,
		s1: (a.s1 != null && a.s1 != '') ? int(a.s1) : 0,
		s2: (a.s2 != null && a.s2 != '') ? int(a.s2) : 0,
		h1: (a.h1 != null && a.h1 != '') ? a.h1 : 1,
		h2: (a.h2 != null && a.h2 != '') ? a.h2 : 2,
		h3: (a.h3 != null && a.h3 != '') ? a.h3 : 3,
		h4: (a.h4 != null && a.h4 != '') ? a.h4 : 4,
		i1: eff_i1
	};
	for (let k = 2; k <= 5; k++) {
		let ik = 'i' + k;
		let iv = (a[ik] != null && trim('' + a[ik]) != '') ? trim('' + a[ik]) : ((a31[ik] != null) ? trim('' + a31[ik]) : '');
		if (iv != '')
			out[ik] = iv;
	}
	if (is_awg31) {
		let s3 = (a31.s3 != null && a31.s3 != '') ? a31.s3 : a.s3;
		let s4 = (a31.s4 != null && a31.s4 != '') ? a31.s4 : a.s4;
		if (s3 != null && s3 != '') out.s3 = int(s3);
		if (s4 != null && s4 != '') out.s4 = int(s4);
		let pad = (a31.content_padding_addition != null) ? a31.content_padding_addition : ((a31.padding != null) ? a31.padding : a.content_padding_addition);
		out.content_padding_addition = (pad != null && trim('' + pad) != '') ? trim('' + pad) : '16-128';
		if (out.content_padding_addition == '0')
			delete out.content_padding_addition;
		let rkeys = [
			['rekey_after_time', 'rekey_after'],
			['rekey_timeout', 'rekey_timeout'],
			['reject_after_time', 'reject_after'],
			['keepalive_timeout', 'keepalive_timeout'],
			['max_handshake_attempts', 'max_handshakes']
		];
		for (let i = 0; i < length(rkeys); i++) {
			let fk = rkeys[i][0];
			let ak = rkeys[i][1];
			let rv = (a31[fk] != null && a31[fk] != '') ? a31[fk] : ((a31[ak] != null && a31[ak] != '') ? a31[ak] : a[fk]);
			if (rv != null && trim('' + rv) != '')
				out[fk] = trim('' + rv);
		}
		let dc = (a31.disable_cookies != null) ? a31.disable_cookies : a.disable_cookies;
		let rt = (a31.random_trailers != null) ? a31.random_trailers : a.random_trailers;
		out.disable_cookies = parse_bool_val(dc, false);
		out.random_trailers = parse_bool_val(rt, true);
	}
	return out;
}

function strip_pem_headers(pem_str) {
	let lines = split(replace('' + (pem_str || ''), '\r', ''), '\n');
	let out = [];
	for (let i = 0; i < length(lines); i++) {
		let l = trim(lines[i]);
		if (l == '' || substr(l, 0, 5) == '-----')
			continue;
		push(out, l);
	}
	return join('', out);
}

function render_wg_conf_block(acct_obj, endpoint, proto, ipv6, mtu, dns_str, table_off, awg_norm) {
	let lines = ['[Interface]'];
	if (ipv6)
		push(lines, 'Address = ' + (acct_obj.ipv6 || DEFAULT_WARP_IPV6) + '/128');
	else
		push(lines, 'Address = ' + (acct_obj.ipv4 || DEFAULT_WARP_IPV4) + '/32');
	push(lines, 'PrivateKey = ' + acct_obj.private_key);
	if (dns_str != '')
		push(lines, 'DNS = ' + dns_str);
	if (mtu > 0)
		push(lines, 'MTU = ' + mtu);
	if (table_off)
		push(lines, 'Table = off');
	if (proto == 'awg' || proto == 'awg31') {
		push(lines, 'Jc = ' + awg_norm.jc);
		push(lines, 'Jmin = ' + awg_norm.jmin);
		push(lines, 'Jmax = ' + awg_norm.jmax);
		if (awg_norm.i1 != '')
			push(lines, 'I1 = ' + awg_norm.i1);
		if (proto == 'awg31') {
			if (awg_norm.content_padding_addition)
				push(lines, 'ContentPaddingAddition = ' + awg_norm.content_padding_addition);
			if (awg_norm.rekey_after_time)
				push(lines, 'RekeyAfterTime = ' + awg_norm.rekey_after_time);
			if (awg_norm.rekey_timeout)
				push(lines, 'RekeyTimeout = ' + awg_norm.rekey_timeout);
			if (awg_norm.reject_after_time)
				push(lines, 'RejectAfterTime = ' + awg_norm.reject_after_time);
			if (awg_norm.keepalive_timeout)
				push(lines, 'KeepaliveTimeout = ' + awg_norm.keepalive_timeout);
			if (awg_norm.max_handshake_attempts)
				push(lines, 'MaxHandshakeAttempts = ' + awg_norm.max_handshake_attempts);
			if (awg_norm.disable_cookies)
				push(lines, 'DisableCookies = on');
			if (awg_norm.random_trailers)
				push(lines, 'RandomTrailers = on');
		}
	}
	push(lines, '');
	push(lines, '[Peer]');
	push(lines, 'PublicKey = ' + (acct_obj.peer_public_key || DEFAULT_WARP_PUBKEY));
	push(lines, 'Endpoint = ' + endpoint);
	push(lines, 'AllowedIPs = ' + (ipv6 ? '::/0' : '0.0.0.0/0'));
	push(lines, 'PersistentKeepalive = 25');
	return join('\n', lines) + '\n';
}

function build_singbox_wg_endpoint(tag, acct_obj, endpoint, proto, ipv6, mtu, awg_norm) {
	let sp = split_host_port(endpoint);
	let ep_host = (sp.ip != '') ? sp.ip : endpoint;
	let ep_port = (sp.port > 0) ? sp.port : 2408;
	let addr = ipv6 ? ((acct_obj.ipv6 || DEFAULT_WARP_IPV6) + '/128') : ((acct_obj.ipv4 || DEFAULT_WARP_IPV4) + '/32');
	let obj = {
		type: 'wireguard',
		tag: tag,
		address: [addr],
		private_key: acct_obj.private_key,
		peers: [
			{
				address: ep_host,
				port: ep_port,
				public_key: acct_obj.peer_public_key || DEFAULT_WARP_PUBKEY,
				allowed_ips: [ipv6 ? '::/0' : '0.0.0.0/0'],
				persistent_keepalive_interval: 25
			}
		],
		mtu: (mtu > 0) ? mtu : 1280
	};
	if (proto == 'awg' || proto == 'awg31') {
		let amn = {
			jc: awg_norm.jc,
			jmin: awg_norm.jmin,
			jmax: awg_norm.jmax,
			s1: awg_norm.s1 || 0,
			s2: awg_norm.s2 || 0,
			h1: awg_norm.h1 || 1,
			h2: awg_norm.h2 || 2,
			h3: awg_norm.h3 || 3,
			h4: awg_norm.h4 || 4
		};
		if (awg_norm.i1 != '')
			amn.i1 = awg_norm.i1;
		for (let k = 2; k <= 5; k++) {
			let ik = 'i' + k;
			if (awg_norm[ik])
				amn[ik] = awg_norm[ik];
		}
		if (proto == 'awg31') {
			if (awg_norm.s3 != null) amn.s3 = awg_norm.s3;
			if (awg_norm.s4 != null) amn.s4 = awg_norm.s4;
			if (awg_norm.content_padding_addition) amn.content_padding_addition = awg_norm.content_padding_addition;
			if (awg_norm.rekey_after_time) amn.rekey_after_time = awg_norm.rekey_after_time;
			if (awg_norm.rekey_timeout) amn.rekey_timeout = awg_norm.rekey_timeout;
			if (awg_norm.reject_after_time) amn.reject_after_time = awg_norm.reject_after_time;
			if (awg_norm.keepalive_timeout) amn.keepalive_timeout = awg_norm.keepalive_timeout;
			if (awg_norm.max_handshake_attempts) amn.max_handshake_attempts = awg_norm.max_handshake_attempts;
			amn.random_trailers = awg_norm.random_trailers ? true : false;
			amn.disable_cookies = awg_norm.disable_cookies ? true : false;
		}
		obj.amnezia = amn;
	}
	return obj;
}

function mihomo_proto_name(proto) {
	if (proto == 'awg' || proto == 'awg31') return 'AWG WARP';
	if (proto == 'masque') return 'MASQUE H3 WARP';
	if (proto == 'masque-h2') return 'MASQUE H2 WARP';
	return 'WG WARP';
}

function build_mihomo_proxy_obj(name, acct_full, acct_wg, endpoint, proto, ipv6, mtu, dns_list, awg_norm, masque_sni) {
	let sp = split_host_port(endpoint);
	let host = (sp.ip != '') ? sp.ip : endpoint;
	let port = (sp.port > 0) ? sp.port : ((proto == 'masque' || proto == 'masque-h2') ? 443 : 2408);
	let obj = { name: name };

	if (proto == 'masque' || proto == 'masque-h2') {
		let m = acct_full.masque;
		obj.type = 'masque';
		obj.server = host;
		obj.port = port;
		if (proto == 'masque-h2')
			obj.network = 'h2';
		obj.sni = masque_sni;
		obj['private-key'] = m.private_key;
		obj['public-key'] = strip_pem_headers(m.peer_public_key);
		if (ipv6) obj.ipv6 = m.ipv6;
		else obj.ip = m.ipv4;
	} else {
		obj.type = 'wireguard';
		obj['private-key'] = acct_wg.private_key;
		if (ipv6) obj.ipv6 = acct_wg.ipv6 || DEFAULT_WARP_IPV6;
		else obj.ip = acct_wg.ipv4 || DEFAULT_WARP_IPV4;
		obj.peers = [
			{
				server: host,
				port: port,
				'public-key': acct_wg.peer_public_key || DEFAULT_WARP_PUBKEY,
				'allowed-ips': [ipv6 ? '::/0' : '0.0.0.0/0'],
				'persistent-keepalive': 25
			}
		];
		if (proto == 'awg' || proto == 'awg31') {
			let awg_opt = {};
			if (proto == 'awg31')
				awg_opt.version = 3;
			awg_opt.jc = awg_norm.jc;
			awg_opt.jmin = awg_norm.jmin;
			awg_opt.jmax = awg_norm.jmax;
			awg_opt.s1 = awg_norm.s1 || 0;
			awg_opt.s2 = awg_norm.s2 || 0;
			awg_opt.h1 = awg_norm.h1 || 1;
			awg_opt.h2 = awg_norm.h2 || 2;
			awg_opt.h3 = awg_norm.h3 || 3;
			awg_opt.h4 = awg_norm.h4 || 4;
			if (awg_norm.i1 != '')
				awg_opt.i1 = awg_norm.i1;
			if (proto == 'awg31') {
				if (awg_norm.content_padding_addition) awg_opt['content-padding-addition'] = awg_norm.content_padding_addition;
				if (awg_norm.rekey_after_time) awg_opt['rekey-after-time'] = awg_norm.rekey_after_time;
				if (awg_norm.rekey_timeout) awg_opt['rekey-timeout'] = awg_norm.rekey_timeout;
				if (awg_norm.reject_after_time) awg_opt['reject-after-time'] = awg_norm.reject_after_time;
				if (awg_norm.keepalive_timeout) awg_opt['keepalive-timeout'] = awg_norm.keepalive_timeout;
				if (awg_norm.max_handshake_attempts) awg_opt['max-handshake-attempts'] = awg_norm.max_handshake_attempts;
				if (awg_norm.disable_cookies) awg_opt['disable-cookies'] = true;
				if (awg_norm.random_trailers) awg_opt['random-trailers'] = true;
			}
			obj['amnezia-wg-option'] = awg_opt;
		}
	}

	if (mtu > 0)
		obj.mtu = mtu;
	obj.udp = true;
	if (length(dns_list) > 0) {
		obj['remote-dns-resolve'] = true;
		obj.dns = dns_list;
	}
	return obj;
}

function render_mihomo_yaml_value(v, indent) {
	if (type(v) == 'array') {
		if (length(v) == 0)
			return '[]';
		if (type(v[0]) != 'object') {
			let items = [];
			for (let i = 0; i < length(v); i++)
				push(items, "'" + replace('' + v[i], "'", "''") + "'");
			return '[' + join(', ', items) + ']';
		}
	}
	if (type(v) == 'bool')
		return v ? 'true' : 'false';
	if (type(v) == 'int')
		return '' + v;
	let s = '' + v;
	if (match(s, /^[A-Za-z0-9._:\/-]+$/) != null && s != 'true' && s != 'false' && s != 'null')
		return s;
	return sprintf('%J', s);
}

function render_mihomo_yaml_obj(lines, obj, indent, lead) {
	let pad = indent + ((lead != '') ? '  ' : '');
	let ks = keys(obj);
	for (let i = 0; i < length(ks); i++) {
		let k = ks[i];
		let v = obj[k];
		let prefix = (i == 0) ? (indent + lead) : pad;
		if (type(v) == 'object') {
			push(lines, prefix + k + ':');
			render_mihomo_yaml_obj(lines, v, pad + '  ', '');
		} else if (type(v) == 'array' && length(v) > 0 && type(v[0]) == 'object') {
			push(lines, prefix + k + ':');
			for (let j = 0; j < length(v); j++)
				render_mihomo_yaml_obj(lines, v[j], pad + '  ', '- ');
		} else {
			push(lines, prefix + k + ': ' + render_mihomo_yaml_value(v, pad));
		}
	}
}

function warpscout_generate_conf(args) {
	let a = (type(args) == 'object') ? args : {};
	let acct = read_warpscout_account_raw();
	if (!acct)
		return { ok: false, error: 'account_missing', message: 'WARP-аккаунт не найден (/etc/observatory/warpscout-account.json). Сначала выполните регистрацию.' };

	let fmt = lc(trim('' + (a.format || 'native')));
	if (fmt != 'native' && fmt != 'singbox' && fmt != 'mihomo' && fmt != 'mihomo-json' && fmt != 'usque')
		return { ok: false, error: 'invalid_format', message: 'Неподдерживаемый формат: ' + fmt };

	let proto = lc(trim('' + (a.proto || 'wg')));
	if (proto != 'wg' && proto != 'awg' && proto != 'awg31' && proto != 'masque' && proto != 'masque-h2')
		return { ok: false, error: 'invalid_proto', message: 'Неподдерживаемый протокол: ' + proto };

	let is_masque = (proto == 'masque' || proto == 'masque-h2');
	if ((is_masque || fmt == 'usque') && (type(acct.masque) != 'object' || !acct.masque.private_key))
		return { ok: false, error: 'masque_missing', message: 'В аккаунте отсутствует MASQUE-профиль. Перерегистрируйте аккаунт.' };

	let ipv6 = parse_bool_val(a.ipv6, false);
	let endpoint = trim('' + (a.endpoint || ''));
	if (endpoint == '')
		endpoint = is_masque ? '162.159.198.1:443' : '162.159.192.1:2408';

	let outer_endpoint = trim('' + (a.outer_endpoint || ''));
	let outer_proto = lc(trim('' + (a.outer_proto || 'awg')));
	if (outer_proto != 'wg' && outer_proto != 'awg' && outer_proto != 'awg31')
		outer_proto = 'awg';
	let inner_proto = lc(trim('' + (a.inner_proto || proto)));
	if (outer_endpoint != '' && !is_masque && inner_proto != 'wg' && inner_proto != 'awg' && inner_proto != 'awg31')
		inner_proto = proto;

	let mtu = (a.mtu != null && int(a.mtu) > 0) ? int(a.mtu) : 1280;
	let no_dns = parse_bool_val(a.no_dns, false);
	let table_off = parse_bool_val(a.table_off, false);
	let dns_str = '';
	let dns_list = [];
	if (!no_dns) {
		let raw_dns = trim('' + (a.dns || ''));
		if (raw_dns != '') {
			dns_list = to_str_list(raw_dns);
			dns_str = join(', ', dns_list);
		} else {
			dns_str = ipv6 ? '2606:4700:4700::1111, 2606:4700:4700::1001' : '1.1.1.1, 1.0.0.1';
			dns_list = to_str_list(dns_str);
		}
	}

	let masque_sni = trim('' + (a.masque_sni || DEFAULT_MASQUE_SNI));
	if (masque_sni == '')
		masque_sni = DEFAULT_MASQUE_SNI;

	let awg_norm = normalize_awg_params(a.awg, a.awg31, (proto == 'awg31' || outer_proto == 'awg31' || inner_proto == 'awg31'));
	let inner_awg = normalize_awg_params(a.awg, a.awg31, (inner_proto == 'awg31'));
	let outer_awg = normalize_awg_params(a.awg, a.awg31, (outer_proto == 'awg31'));

	if (fmt == 'usque' || (fmt == 'native' && is_masque)) {
		let m = acct.masque;
		let sp = split_host_port(endpoint);
		let host = (sp.ip != '') ? sp.ip : endpoint;
		let h2 = (proto == 'masque-h2');
		let is_v6_ep = (index(host, ':') >= 0);
		let uconf = {
			private_key: m.private_key,
			endpoint_v4: (!h2 && !is_v6_ep) ? host : DEFAULT_MASQUE_V4,
			endpoint_v6: (!h2 && is_v6_ep) ? host : DEFAULT_MASQUE_V6,
			endpoint_pub_key: m.peer_public_key,
			id: m.id,
			access_token: m.token,
			ipv4: m.ipv4,
			ipv6: m.ipv6
		};
		if (h2) {
			if (is_v6_ep)
				uconf.endpoint_h2_v6 = host;
			else
				uconf.endpoint_h2_v4 = host;
		}
		let hint = 'usque socks -c usque.json -P 8443 -s ' + masque_sni + (h2 ? ' --http2' : '');
		return {
			ok: true,
			format: fmt,
			filename: 'usque.json',
			content: sprintf('%J\n', uconf),
			run_cmd_hint: hint,
			outbound_json: null,
			secondary_outbound_json: null
		};
	}

	if (fmt == 'native') {
		let content = '';
		if (outer_endpoint != '') {
			let outer_acct = (type(acct.outer) == 'object' && acct.outer.private_key) ? acct.outer : acct;
			let inner_acct = acct;
			if (!ipv6 && (inner_acct.ipv4 || DEFAULT_WARP_IPV4) == (outer_acct.ipv4 || DEFAULT_WARP_IPV4)) {
				inner_acct = {
					private_key: acct.private_key,
					peer_public_key: acct.peer_public_key,
					ipv4: CHAIN_INNER_IPV4,
					ipv6: acct.ipv6
				};
			}
			let hdr = '# WARP-in-WARP chain: split into two interfaces (outer + inner)\n\n' +
				'# --- outer: ' + outer_endpoint + ' (' + outer_proto + ') ---\n';
			let oblock = render_wg_conf_block(outer_acct, outer_endpoint, outer_proto, ipv6, mtu, '', table_off, outer_awg);
			let ihdr = '\n# --- inner: ' + endpoint + ' (' + inner_proto + '), inside outer tunnel ---\n';
			let iblock = render_wg_conf_block(inner_acct, endpoint, inner_proto, ipv6, mtu - 60, dns_str, table_off, inner_awg);
			content = hdr + oblock + ihdr + iblock;
		} else {
			content = render_wg_conf_block(acct, endpoint, proto, ipv6, mtu, dns_str, table_off, awg_norm);
		}
		return {
			ok: true,
			format: 'native',
			filename: 'warp-' + proto + '.conf',
			content: content,
			run_cmd_hint: '',
			outbound_json: null,
			secondary_outbound_json: null
		};
	}

	if (fmt == 'singbox') {
		if (is_masque) {
			let m = acct.masque;
			let sp = split_host_port(endpoint);
			let host = (sp.ip != '') ? sp.ip : endpoint;
			let port = (sp.port > 0) ? sp.port : 443;
			let mob = {
				type: 'masque',
				tag: 'warp-' + proto,
				address: host,
				port: port,
				use_http2: (proto == 'masque-h2'),
				tls: {
					server_name: masque_sni
				},
				profile: {
					id: m.id,
					auth_token: m.token
				}
			};
			return {
				ok: true,
				format: 'singbox',
				filename: 'singbox-' + proto + '.json',
				content: sprintf('%J\n', mob),
				run_cmd_hint: '',
				outbound_json: mob,
				secondary_outbound_json: null
			};
		}

		if (outer_endpoint != '') {
			let outer_acct = (type(acct.outer) == 'object' && acct.outer.private_key) ? acct.outer : acct;
			let inner_acct = acct;
			if (!ipv6 && (inner_acct.ipv4 || DEFAULT_WARP_IPV4) == (outer_acct.ipv4 || DEFAULT_WARP_IPV4)) {
				inner_acct = {
					private_key: acct.private_key,
					peer_public_key: acct.peer_public_key,
					ipv4: CHAIN_INNER_IPV4,
					ipv6: acct.ipv6
				};
			}
			let outer_ep = build_singbox_wg_endpoint('warp-outer', outer_acct, outer_endpoint, outer_proto, ipv6, mtu, outer_awg);
			let inner_ep = build_singbox_wg_endpoint('warp-inner', inner_acct, endpoint, inner_proto, ipv6, mtu - 60, inner_awg);
			inner_ep.detour = 'warp-outer';
			return {
				ok: true,
				format: 'singbox',
				filename: 'singbox-warp-in-warp.json',
				content: sprintf('%J\n', { endpoints: [outer_ep, inner_ep] }),
				run_cmd_hint: '',
				outbound_json: inner_ep,
				secondary_outbound_json: outer_ep
			};
		}

		let single_ep = build_singbox_wg_endpoint('warp-' + proto, acct, endpoint, proto, ipv6, mtu, awg_norm);
		return {
			ok: true,
			format: 'singbox',
			filename: 'singbox-warp-' + proto + '.json',
			content: sprintf('%J\n', single_ep),
			run_cmd_hint: '',
			outbound_json: single_ep,
			secondary_outbound_json: null
		};
	}

	// mihomo / mihomo-json
	let proxies = [];
	if (outer_endpoint != '' && !is_masque) {
		let outer_acct = (type(acct.outer) == 'object' && acct.outer.private_key) ? acct.outer : acct;
		let outer_name = mihomo_proto_name(outer_proto) + ' OUTER';
		let inner_name = mihomo_proto_name(inner_proto) + '-in-WARP';
		let op = build_mihomo_proxy_obj(outer_name, acct, outer_acct, outer_endpoint, outer_proto, ipv6, mtu, [], outer_awg, masque_sni);
		let ip = build_mihomo_proxy_obj(inner_name, acct, acct, endpoint, inner_proto, ipv6, mtu - 60, dns_list, inner_awg, masque_sni);
		ip['dialer-proxy'] = outer_name;
		proxies = [op, ip];
	} else {
		let pname = mihomo_proto_name(proto);
		let sp_obj = build_mihomo_proxy_obj(pname, acct, acct, endpoint, proto, ipv6, mtu, dns_list, awg_norm, masque_sni);
		proxies = [sp_obj];
	}

	if (fmt == 'mihomo-json') {
		return {
			ok: true,
			format: 'mihomo-json',
			filename: 'mihomo-warp.json',
			content: sprintf('%J\n', proxies),
			run_cmd_hint: '',
			outbound_json: proxies[length(proxies) - 1],
			secondary_outbound_json: (length(proxies) > 1) ? proxies[0] : null
		};
	}

	let ylines = ['proxies:'];
	for (let i = 0; i < length(proxies); i++)
		render_mihomo_yaml_obj(ylines, proxies[i], '  ', '- ');
	return {
		ok: true,
		format: 'mihomo',
		filename: 'mihomo-warp.yaml',
		content: join('\n', ylines) + '\n',
		run_cmd_hint: '',
		outbound_json: null,
		secondary_outbound_json: null
	};
}

function allocate_free_vpn_table(net_cur, self_ifname, preferred_tbl) {
	let used = {};
	let all = null;
	try { all = net_cur.get_all('network'); } catch (e) { all = null; }
	if (type(all) == 'object') {
		let sids = keys(all);
		for (let i = 0; i < length(sids); i++) {
			let sid = sids[i];
			let s = all[sid];
			if (type(s) != 'object')
				continue;
			if (s['.type'] == 'interface' && sid != self_ifname) {
				if (s.ip4table && match('' + s.ip4table, /^[0-9]+$/))
					used[int(s.ip4table)] = true;
				if (s.ip6table && match('' + s.ip6table, /^[0-9]+$/))
					used[int(s.ip6table)] = true;
			} else if ((s['.type'] == 'rule' || s['.type'] == 'rule6') &&
				sid != ('rule_obs_' + self_ifname) && sid != ('rule6_obs_' + self_ifname)) {
				if (s.lookup && match('' + s.lookup, /^[0-9]+$/)) {
					let lk = int(s.lookup);
					if (lk >= VPN_TABLE_MIN && lk <= VPN_TABLE_MAX)
						used[lk] = true;
				}
			}
		}
	}
	if (preferred_tbl >= VPN_TABLE_MIN && preferred_tbl <= VPN_TABLE_MAX && !exists(used, preferred_tbl))
		return preferred_tbl;
	for (let t = VPN_TABLE_MIN; t <= VPN_TABLE_MAX; t++) {
		if (!exists(used, t))
			return t;
	}
	return 0;
}

function add_managed_vpn_iface(ifname) {
	ensure_uci_file();
	let cur = uci.cursor();
	if (!cur || !cur.load('observatory'))
		return;
	if (!cur.get('observatory', 'settings'))
		cur.set('observatory', 'settings', 'global');
	let list = to_str_list(uci_get_safe(cur, 'observatory', 'settings', 'managed_vpn_ifaces'));
	push_unique(list, ifname);
	cur.set('observatory', 'settings', 'managed_vpn_ifaces', list);
	cur.save('observatory');
	cur.commit('observatory');
}

function remove_managed_vpn_iface(ifname) {
	if (!fs.access(UCI_CONFIG_PATH, 'r'))
		return;
	let cur = uci.cursor();
	if (!cur || !cur.load('observatory'))
		return;
	let list = to_str_list(uci_get_safe(cur, 'observatory', 'settings', 'managed_vpn_ifaces'));
	let kept = [];
	for (let i = 0; i < length(list); i++) {
		if (list[i] != ifname)
			push(kept, list[i]);
	}
	if (length(kept) > 0)
		cur.set('observatory', 'settings', 'managed_vpn_ifaces', kept);
	else
		cur.delete('observatory', 'settings', 'managed_vpn_ifaces');
	cur.save('observatory');
	cur.commit('observatory');
}

function sync_firewall_for_vpn_iface(ifname, target_zone, create_fw_zone) {
	let fw_cur = uci.cursor();
	if (!fw_cur || !fw_cur.load('firewall'))
		return false;

	let changed = false;
	let zone_sid = null;
	let zname_actual = target_zone;

	fw_cur.foreach('firewall', 'zone', function(z) {
		let sid = z['.name'] || '';
		let zn = trim('' + (z.name || sid));
		let nets = to_str_list(z.network);
		let is_target = (target_zone != '' && (zn == target_zone || sid == target_zone));
		if (is_target) {
			zone_sid = sid;
			zname_actual = zn;
			let has_it = false;
			for (let i = 0; i < length(nets); i++) {
				if (nets[i] == ifname) {
					has_it = true;
					break;
				}
			}
			if (!has_it) {
				push(nets, ifname);
				fw_cur.set('firewall', sid, 'network', nets);
				changed = true;
			}
		} else {
			let filtered = [];
			let removed = false;
			for (let i = 0; i < length(nets); i++) {
				if (nets[i] == ifname)
					removed = true;
				else
					push(filtered, nets[i]);
			}
			if (removed) {
				if (length(filtered) > 0)
					fw_cur.set('firewall', sid, 'network', filtered);
				else
					fw_cur.delete('firewall', sid, 'network');
				changed = true;
			}
		}
	});

	if (target_zone != '' && !zone_sid && create_fw_zone) {
		let new_z = fw_cur.add('firewall', 'zone');
		if (new_z) {
			fw_cur.set('firewall', new_z, 'name', target_zone);
			fw_cur.set('firewall', new_z, 'input', 'REJECT');
			fw_cur.set('firewall', new_z, 'output', 'ACCEPT');
			fw_cur.set('firewall', new_z, 'forward', 'REJECT');
			fw_cur.set('firewall', new_z, 'masq', '1');
			fw_cur.set('firewall', new_z, 'mtu_fix', '1');
			fw_cur.set('firewall', new_z, 'network', [ifname]);
			changed = true;

			let has_fwd = false;
			fw_cur.foreach('firewall', 'forwarding', function(f) {
				if (trim('' + (f.src || '')) == 'lan' && trim('' + (f.dest || '')) == target_zone)
					has_fwd = true;
			});
			if (!has_fwd) {
				let new_f = fw_cur.add('firewall', 'forwarding');
				if (new_f) {
					fw_cur.set('firewall', new_f, 'src', 'lan');
					fw_cur.set('firewall', new_f, 'dest', target_zone);
				}
			}
		}
	}

	if (changed) {
		fw_cur.save('firewall');
		fw_cur.commit('firewall');
	}
	return changed;
}

function ensure_truba_interface_outbound(ifname) {
	if (!fs.access('/etc/config/truba_proxy', 'r'))
		return null;
	let cur = uci.cursor();
	if (!cur || !cur.load('truba_proxy'))
		return null;
	let existing_id = null;
	cur.foreach('truba_proxy', 'outbound', function(s) {
		if (lc(trim('' + (s.type || ''))) != 'interface')
			return;
		let dev = trim('' + (s.bind_interface || s.server || ''));
		if (dev == ifname && s['.name'])
			existing_id = s['.name'];
	});
	if (existing_id) {
		cur.set('truba_proxy', existing_id, 'enabled', '1');
		cur.set('truba_proxy', existing_id, 'bind_interface', ifname);
		cur.set('truba_proxy', existing_id, 'server', ifname);
		cur.save('truba_proxy');
		cur.commit('truba_proxy');
		return existing_id;
	}
	let new_id = 'vpn_' + ifname;
	if (cur.get('truba_proxy', new_id) != null)
		new_id = cur.add('truba_proxy', 'outbound');
	else
		cur.set('truba_proxy', new_id, 'outbound');
	if (!new_id)
		return null;
	cur.set('truba_proxy', new_id, 'name', 'VPN: ' + ifname);
	cur.set('truba_proxy', new_id, 'enabled', '1');
	cur.set('truba_proxy', new_id, 'type', 'interface');
	cur.set('truba_proxy', new_id, 'bind_interface', ifname);
	cur.set('truba_proxy', new_id, 'server', ifname);
	cur.save('truba_proxy');
	cur.commit('truba_proxy');
	return new_id;
}

function vpn_save_interface(iface_arg) {
	let iface = (type(iface_arg) == 'object') ? iface_arg : {};
	let name = trim('' + (iface.name || ''));
	if (!is_valid_vpn_ifname(name, false))
		return { ok: false, error: 'invalid_name', message: 'Имя интерфейса должно начинаться с буквы, содержать 1..15 символов [a-zA-Z0-9_] и не быть зарезервированным' };

	let proto = lc(trim('' + (iface.proto || 'wireguard')));
	if (proto != 'wireguard' && proto != 'amneziawg' && proto != 'openvpn' && proto != 'openconnect')
		return { ok: false, error: 'invalid_proto', message: 'Неподдерживаемый протокол: ' + proto };

	let route_mode = lc(trim('' + (iface.route_mode || 'isolated')));
	if (route_mode != 'isolated' && route_mode != 'default' && route_mode != 'manual')
		return { ok: false, error: 'invalid_route_mode', message: 'Некорректный route_mode (ожидается isolated, default или manual)' };

	let net_cur = uci.cursor();
	if (!net_cur || !net_cur.load('network'))
		return { ok: false, error: 'uci_load_failed', message: 'Не удалось загрузить UCI network: ' + uci_err_msg(net_cur) };

	let existing_type = net_cur.get('network', name);
	let existing_proto = (existing_type == 'interface') ? lc(trim('' + (uci_get_safe(net_cur, 'network', name, 'proto') || ''))) : '';
	if (existing_type == 'interface' && existing_proto != '' && !is_vpn_proto(existing_proto))
		return { ok: false, error: 'not_vpn_interface', message: 'Интерфейс ' + name + ' не является VPN (' + existing_proto + ')' };
	if (existing_type != null && existing_type != 'interface')
		return { ok: false, error: 'uci_conflict', message: 'Секция network.' + name + ' уже занята другим типом (' + existing_type + ')' };

	let raw_addrs = to_str_list(iface.addresses);
	let addresses = [];
	let first_v4 = '';
	let first_v6 = '';
	for (let i = 0; i < length(raw_addrs); i++) {
		let item = raw_addrs[i];
		if (is_valid_ipv4(item))
			item = item + '/32';
		else if (is_valid_ipv6(item))
			item = item + '/128';
		if (!is_valid_cidr(item))
			return { ok: false, error: 'invalid_address', message: 'Некорректный адрес интерфейса: ' + item };
		push(addresses, item);
		let sl = index(item, '/');
		let ip_only = (sl > 0) ? substr(item, 0, sl) : item;
		if (index(ip_only, ':') >= 0) {
			if (first_v6 == '') first_v6 = ip_only;
		} else {
			if (first_v4 == '') first_v4 = ip_only;
		}
	}

	let priv_key = (iface.private_key != null) ? trim('' + iface.private_key) : '';
	if (priv_key == '' && existing_type == 'interface')
		priv_key = trim('' + (uci_get_safe(net_cur, 'network', name, 'private_key') || ''));
	if ((proto == 'wireguard' || proto == 'amneziawg') && priv_key == '')
		return { ok: false, error: 'missing_private_key', message: 'Укажите PrivateKey интерфейса' };
	if (priv_key != '' && !has_no_ctrl_chars(priv_key))
		return { ok: false, error: 'invalid_private_key', message: 'Некорректные символы в PrivateKey' };

	let mtu = (iface.mtu != null && iface.mtu != '') ? int(iface.mtu) : 0;
	if (mtu != 0 && (mtu < 576 || mtu > 9000))
		return { ok: false, error: 'invalid_mtu', message: 'MTU должен быть в диапазоне 576..9000' };

	let listen_port = (iface.listen_port != null && iface.listen_port != '') ? int(iface.listen_port) : 0;
	if (listen_port != 0 && (listen_port < 1 || listen_port > 65535))
		return { ok: false, error: 'invalid_listen_port', message: 'ListenPort должен быть в диапазоне 1..65535' };

	let tunlink = trim('' + (iface.tunlink || ''));
	if (tunlink != '' && (!is_valid_vpn_ifname(tunlink, true) || tunlink == name))
		return { ok: false, error: 'invalid_tunlink', message: 'Некорректный tunlink: ' + tunlink };

	let dns_list = to_str_list(iface.dns);
	for (let i = 0; i < length(dns_list); i++) {
		if (!is_valid_ip(dns_list[i]))
			return { ok: false, error: 'invalid_dns', message: 'Некорректный DNS IP: ' + dns_list[i] };
	}

	let fwmark = trim('' + (iface.fwmark || ''));
	if (fwmark != '' && match(fwmark, /^([0-9]+|0x[0-9a-fA-F]+)$/) == null)
		return { ok: false, error: 'invalid_fwmark', message: 'Некорректный fwmark (ожидается число или 0xHEX): ' + fwmark };

	let metric = 0;
	if (iface.metric != null && trim('' + iface.metric) != '') {
		let ms = trim('' + iface.metric);
		if (match(ms, /^-?[0-9]+$/) == null)
			return { ok: false, error: 'invalid_metric', message: 'Метрика должна быть целым числом 0..65535' };
		metric = int(ms);
		if (metric < 0 || metric > 65535)
			return { ok: false, error: 'invalid_metric', message: 'Метрика должна быть в диапазоне 0..65535' };
	}

	let nohostroute = parse_bool_val(iface.nohostroute, false);

	let disabled = parse_bool_val(iface.disabled, false);

	// Collect existing peer PSKs so edit without re-entering PSK preserves them
	let old_psk_by_id = {};
	let old_psk_by_pub = {};
	let old_peer_ids = [];
	let all_net = null;
	try { all_net = net_cur.get_all('network'); } catch (e) { all_net = null; }
	if (type(all_net) == 'object') {
		let sids = keys(all_net);
		for (let i = 0; i < length(sids); i++) {
			let sid = sids[i];
			let s = all_net[sid];
			if (type(s) != 'object')
				continue;
			let st = s['.type'] || '';
			if (st == ('wireguard_' + name) || st == ('amneziawg_' + name)) {
				push(old_peer_ids, sid);
				if (s.preshared_key && trim('' + s.preshared_key) != '') {
					old_psk_by_id[sid] = trim('' + s.preshared_key);
					if (s.public_key)
						old_psk_by_pub[trim('' + s.public_key)] = trim('' + s.preshared_key);
				}
			}
		}
	}

	// Validate peers before mutating UCI
	let in_peers = (type(iface.peers) == 'array') ? iface.peers : [];
	let clean_peers = [];
	let has_v6_allowed = false;
	for (let i = 0; i < length(in_peers); i++) {
		let p = in_peers[i];
		if (type(p) != 'object')
			continue;
		let pub = trim('' + (p.public_key || ''));
		if (pub == '' || !has_no_ctrl_chars(pub) || index(pub, ' ') >= 0)
			return { ok: false, error: 'invalid_peer_pubkey', message: 'Некорректный PublicKey пира #' + (i + 1) };

		let psk = (p.preshared_key != null) ? trim('' + p.preshared_key) : '';
		if (psk == '' && !parse_bool_val(p.clear_preshared_key, false)) {
			if (p.id && exists(old_psk_by_id, '' + p.id))
				psk = old_psk_by_id['' + p.id];
			else if (exists(old_psk_by_pub, pub))
				psk = old_psk_by_pub[pub];
		}
		if (psk != '' && (!has_no_ctrl_chars(psk) || index(psk, ' ') >= 0))
			return { ok: false, error: 'invalid_peer_psk', message: 'Некорректный PresharedKey пира #' + (i + 1) };

		let ep_host = trim('' + (p.endpoint_host || ''));
		let ep_port = (p.endpoint_port != null && p.endpoint_port != '') ? int(p.endpoint_port) : 0;
		if (ep_host != '' && (!has_no_ctrl_chars(ep_host) || match(ep_host, /[ \t]/) != null))
			return { ok: false, error: 'invalid_endpoint_host', message: 'Некорректный Endpoint пира #' + (i + 1) };
		if (ep_port != 0 && (ep_port < 1 || ep_port > 65535))
			return { ok: false, error: 'invalid_endpoint_port', message: 'Некорректный порт пира #' + (i + 1) };

		let raw_aips = to_str_list(p.allowed_ips);
		if (length(raw_aips) == 0)
			raw_aips = ['0.0.0.0/0'];
		for (let j = 0; j < length(raw_aips); j++) {
			if (!is_valid_cidr(raw_aips[j]))
				return { ok: false, error: 'invalid_allowed_ips', message: 'Некорректный AllowedIPs: ' + raw_aips[j] };
			if (index(raw_aips[j], ':') >= 0)
				has_v6_allowed = true;
		}

		let ka = (p.persistent_keepalive != null && p.persistent_keepalive != '') ? int(p.persistent_keepalive) : 0;
		if (ka < 0 || ka > 65535)
			return { ok: false, error: 'invalid_keepalive', message: 'Некорректный PersistentKeepalive' };

		let route_aips = (p.route_allowed_ips != null)
			? (parse_bool_val(p.route_allowed_ips, false) ? '1' : '0')
			: ((route_mode == 'isolated' || route_mode == 'default') ? '1' : '0');
		push(clean_peers, {
			description: has_no_ctrl_chars('' + (p.description || '')) ? trim('' + (p.description || '')) : '',
			disabled: parse_bool_val(p.disabled, false),
			public_key: pub,
			preshared_key: psk,
			endpoint_host: ep_host,
			endpoint_port: ep_port,
			allowed_ips: raw_aips,
			route_allowed_ips: route_aips,
			persistent_keepalive: ka
		});
	}

	let tbl_id = 0;
	if (route_mode == 'isolated') {
		let cur_tbl_s = trim('' + (iface.ip4table || uci_get_safe(net_cur, 'network', name, 'ip4table') || '0'));
		let pref_tbl = match(cur_tbl_s, /^[0-9]+$/) ? int(cur_tbl_s) : 0;
		tbl_id = allocate_free_vpn_table(net_cur, name, pref_tbl);
		if (tbl_id <= 0)
			return { ok: false, error: 'no_free_table', message: 'Все таблицы маршрутизации VPN (120..149) заняты' };
	}

	// Write interface section
	net_cur.set('network', name, 'interface');
	net_cur.set('network', name, 'proto', proto);
	if (priv_key != '')
		net_cur.set('network', name, 'private_key', priv_key);
	if (length(addresses) > 0)
		net_cur.set('network', name, 'addresses', addresses);
	else
		net_cur.delete('network', name, 'addresses');

	if (mtu > 0) net_cur.set('network', name, 'mtu', '' + mtu);
	else net_cur.delete('network', name, 'mtu');

	if (listen_port > 0) net_cur.set('network', name, 'listen_port', '' + listen_port);
	else net_cur.delete('network', name, 'listen_port');

	if (tunlink != '') net_cur.set('network', name, 'tunlink', tunlink);
	else net_cur.delete('network', name, 'tunlink');

	if (length(dns_list) > 0) net_cur.set('network', name, 'dns', dns_list);
	else net_cur.delete('network', name, 'dns');

	if (iface.peerdns != null && parse_bool_val(iface.peerdns, false))
		net_cur.set('network', name, 'peerdns', '1');
	else if (iface.peerdns != null)
		net_cur.delete('network', name, 'peerdns');

	if (fwmark != '') net_cur.set('network', name, 'fwmark', fwmark);
	else net_cur.delete('network', name, 'fwmark');

	if (metric > 0) net_cur.set('network', name, 'metric', '' + metric);
	else net_cur.delete('network', name, 'metric');

	if (nohostroute) net_cur.set('network', name, 'nohostroute', '1');
	else net_cur.delete('network', name, 'nohostroute');

	if (disabled) {
		net_cur.set('network', name, 'disabled', '1');
		net_cur.set('network', name, 'auto', '0');
	} else {
		net_cur.delete('network', name, 'disabled');
		let auto_val = (iface.auto != null) ? (parse_bool_val(iface.auto, true) ? '1' : '0') : '1';
		net_cur.set('network', name, 'auto', auto_val);
	}

	if (route_mode == 'isolated') {
		net_cur.set('network', name, 'ip4table', '' + tbl_id);
		if (first_v6 != '' || has_v6_allowed)
			net_cur.set('network', name, 'ip6table', '' + tbl_id);
		else
			net_cur.delete('network', name, 'ip6table');
	} else {
		net_cur.delete('network', name, 'ip4table');
		net_cur.delete('network', name, 'ip6table');
	}

	// Write or clear AWG options
	let awg_in = (type(iface.awg) == 'object') ? iface.awg : {};
	for (let i = 0; i < length(AWG_UCI_FIELDS); i++) {
		let f = AWG_UCI_FIELDS[i];
		if (proto != 'amneziawg' || !exists(awg_in, f.key) || awg_in[f.key] == null || trim('' + awg_in[f.key]) == '') {
			net_cur.delete('network', name, f.uci);
			continue;
		}
		if (f.kind == 'bool') {
			net_cur.set('network', name, f.uci, parse_bool_val(awg_in[f.key], false) ? '1' : '0');
		} else {
			let sv = trim('' + awg_in[f.key]);
			if (!has_no_ctrl_chars(sv))
				return { ok: false, error: 'invalid_awg_option', message: 'Некорректное значение опции ' + f.key };
			net_cur.set('network', name, f.uci, sv);
		}
	}

	// Rewrite peer sections
	for (let i = 0; i < length(old_peer_ids); i++)
		net_cur.delete('network', old_peer_ids[i]);

	let peer_stype = ((proto == 'amneziawg') ? 'amneziawg_' : 'wireguard_') + name;
	for (let i = 0; i < length(clean_peers); i++) {
		let cp = clean_peers[i];
		let psid = net_cur.add('network', peer_stype);
		if (!psid)
			return { ok: false, error: 'uci_add_peer_failed', message: 'Не удалось добавить секцию пира: ' + uci_err_msg(net_cur) };
		if (cp.description != '') net_cur.set('network', psid, 'description', cp.description);
		if (cp.disabled) net_cur.set('network', psid, 'disabled', '1');
		net_cur.set('network', psid, 'public_key', cp.public_key);
		if (cp.preshared_key != '') net_cur.set('network', psid, 'preshared_key', cp.preshared_key);
		if (cp.endpoint_host != '') net_cur.set('network', psid, 'endpoint_host', cp.endpoint_host);
		if (cp.endpoint_port > 0) net_cur.set('network', psid, 'endpoint_port', '' + cp.endpoint_port);
		net_cur.set('network', psid, 'allowed_ips', cp.allowed_ips);
		net_cur.set('network', psid, 'route_allowed_ips', cp.route_allowed_ips);
		if (cp.persistent_keepalive > 0) net_cur.set('network', psid, 'persistent_keepalive', '' + cp.persistent_keepalive);
	}

	// Rewrite isolated policy routing rules
	let r4_name = 'rule_obs_' + name;
	let r6_name = 'rule6_obs_' + name;
	if (net_cur.get('network', r4_name) != null)
		net_cur.delete('network', r4_name);
	if (net_cur.get('network', r6_name) != null)
		net_cur.delete('network', r6_name);

	if (route_mode == 'isolated') {
		if (first_v4 != '') {
			net_cur.set('network', r4_name, 'rule');
			net_cur.set('network', r4_name, 'src', first_v4 + '/32');
			net_cur.set('network', r4_name, 'lookup', '' + tbl_id);
			net_cur.set('network', r4_name, 'priority', '2000');
		}
		if (first_v6 != '') {
			net_cur.set('network', r6_name, 'rule6');
			net_cur.set('network', r6_name, 'src', first_v6 + '/128');
			net_cur.set('network', r6_name, 'lookup', '' + tbl_id);
			net_cur.set('network', r6_name, 'priority', '2000');
		}
	}

	if (!net_cur.save('network') || !net_cur.commit('network'))
		return { ok: false, error: 'uci_commit_failed', message: 'Не удалось сохранить UCI network: ' + uci_err_msg(net_cur) };

	let fw_zone = (iface.firewall_zone != null) ? trim('' + iface.firewall_zone) : 'obs_vpn';
	let create_fw = parse_bool_val(iface.create_fw_zone, (fw_zone == 'obs_vpn'));
	let fw_changed = sync_firewall_for_vpn_iface(name, fw_zone, create_fw);
	add_managed_vpn_iface(name);

	if (fs.access('/etc/init.d/network', 'x'))
		system(['/etc/init.d/network', 'reload']);
	else
		system(['ubus', 'call', 'network', 'reload']);

	if (fw_changed && fs.access('/etc/init.d/firewall', 'x'))
		system(['/etc/init.d/firewall', 'reload']);

	if (disabled) {
		if (fs.access('/sbin/ifdown', 'x'))
			system(['/sbin/ifdown', name]);
	} else {
		if (fs.access('/sbin/ifup', 'x'))
			system(['/sbin/ifup', name]);
	}

	let proxy_outbound_id = null;
	if (parse_bool_val(iface.add_proxy_outbound, false))
		proxy_outbound_id = ensure_truba_interface_outbound(name);

	S.wg_cache_ts = 0;
	S.router_net_meta_cache.ts = 0;
	S.last_snapshot_cache.ts = 0;

	return {
		ok: true,
		name: name,
		proto: proto,
		route_mode: route_mode,
		ip4table: (tbl_id > 0) ? ('' + tbl_id) : '',
		firewall_zone: fw_zone,
		proxy_outbound_id: proxy_outbound_id,
		message: 'Интерфейс ' + name + ' сохранён' + (disabled ? ' (отключён)' : ' и запущен')
	};
}

function vpn_delete_interface(name, remove_fw_rules) {
	let ifname = trim('' + (name || ''));
	if (!is_valid_vpn_ifname(ifname, true))
		return { ok: false, error: 'invalid_name', message: 'Некорректное или системное имя интерфейса' };

	let net_cur = uci.cursor();
	if (!net_cur || !net_cur.load('network'))
		return { ok: false, error: 'uci_load_failed', message: 'Не удалось загрузить UCI network: ' + uci_err_msg(net_cur) };

	let sec_type = net_cur.get('network', ifname);
	if (sec_type != 'interface')
		return { ok: false, error: 'not_found', message: 'Интерфейс ' + ifname + ' не найден в UCI network' };
	let proto = lc(trim('' + (uci_get_safe(net_cur, 'network', ifname, 'proto') || '')));
	if (!is_vpn_proto(proto))
		return { ok: false, error: 'not_vpn', message: 'Запрещено удалять не-VPN интерфейс: ' + ifname };

	if (fs.access('/sbin/ifdown', 'x'))
		system(['/sbin/ifdown', ifname]);

	let to_del = [ifname, 'rule_obs_' + ifname, 'rule6_obs_' + ifname];
	let all_net = null;
	try { all_net = net_cur.get_all('network'); } catch (e) { all_net = null; }
	if (type(all_net) == 'object') {
		let sids = keys(all_net);
		for (let i = 0; i < length(sids); i++) {
			let s = all_net[sids[i]];
			if (type(s) != 'object')
				continue;
			let st = s['.type'] || '';
			if (st == ('wireguard_' + ifname) || st == ('amneziawg_' + ifname))
				push(to_del, sids[i]);
		}
	}
	for (let i = 0; i < length(to_del); i++) {
		if (net_cur.get('network', to_del[i]) != null)
			net_cur.delete('network', to_del[i]);
	}
	if (!net_cur.save('network') || !net_cur.commit('network'))
		return { ok: false, error: 'uci_commit_failed', message: 'Не удалось удалить интерфейс из UCI network: ' + uci_err_msg(net_cur) };

	let fw_changed = false;
	if (parse_bool_val(remove_fw_rules, true)) {
		let fw_cur = uci.cursor();
		if (fw_cur && fw_cur.load('firewall')) {
			let del_obs_zone = false;
			fw_cur.foreach('firewall', 'zone', function(z) {
				let sid = z['.name'] || '';
				let zn = trim('' + (z.name || sid));
				let nets = to_str_list(z.network);
				let filtered = [];
				let removed = false;
				for (let i = 0; i < length(nets); i++) {
					if (nets[i] == ifname) removed = true;
					else push(filtered, nets[i]);
				}
				if (removed) {
					fw_changed = true;
					if (length(filtered) > 0) {
						fw_cur.set('firewall', sid, 'network', filtered);
					} else if (zn == 'obs_vpn') {
						fw_cur.delete('firewall', sid);
						del_obs_zone = true;
					} else {
						fw_cur.delete('firewall', sid, 'network');
					}
				}
			});
			if (del_obs_zone) {
				let fwd_del = [];
				fw_cur.foreach('firewall', 'forwarding', function(f) {
					let f_src = trim('' + (f.src || ''));
					let f_dest = trim('' + (f.dest || ''));
					if ((f_src == 'obs_vpn' || f_dest == 'obs_vpn') && f['.name'])
						push(fwd_del, f['.name']);
				});
				for (let i = 0; i < length(fwd_del); i++)
					fw_cur.delete('firewall', fwd_del[i]);
			}
			if (fw_changed) {
				fw_cur.save('firewall');
				fw_cur.commit('firewall');
			}
		}
	}

	remove_managed_vpn_iface(ifname);

	if (fs.access('/etc/init.d/network', 'x'))
		system(['/etc/init.d/network', 'reload']);
	else
		system(['ubus', 'call', 'network', 'reload']);
	if (fw_changed && fs.access('/etc/init.d/firewall', 'x'))
		system(['/etc/init.d/firewall', 'reload']);

	S.wg_cache_ts = 0;
	S.router_net_meta_cache.ts = 0;
	S.last_snapshot_cache.ts = 0;

	return {
		ok: true,
		name: ifname,
		message: 'Интерфейс ' + ifname + ' удалён'
	};
}

function vpn_control_interface(name, action) {
	let ifname = trim('' + (name || ''));
	let act = lc(trim('' + (action || '')));
	if (!is_valid_vpn_ifname(ifname, true))
		return { ok: false, error: 'invalid_name', message: 'Некорректное имя интерфейса' };
	if (act != 'up' && act != 'down' && act != 'restart')
		return { ok: false, error: 'invalid_action', message: 'Ожидается action: up, down или restart' };

	let cur = uci.cursor();
	if (!cur || !cur.load('network'))
		return { ok: false, error: 'uci_load_failed', message: 'Не удалось загрузить UCI network' };
	if (cur.get('network', ifname) != 'interface')
		return { ok: false, error: 'not_found', message: 'Интерфейс ' + ifname + ' не найден в UCI network' };
	let proto = lc(trim('' + (uci_get_safe(cur, 'network', ifname, 'proto') || '')));
	if (!is_vpn_proto(proto))
		return { ok: false, error: 'not_vpn', message: 'Интерфейс ' + ifname + ' не является VPN' };

	let rc = 0;
	if (proto == 'openvpn' && fs.access('/etc/init.d/openvpn', 'x')) {
		let ov_cur = uci.cursor();
		let has_ov_sec = (ov_cur && ov_cur.load('openvpn') && ov_cur.get('openvpn', ifname) != null);
		if (has_ov_sec) {
			let svc_act = (act == 'up') ? 'start' : ((act == 'down') ? 'stop' : 'restart');
			rc = system(['/etc/init.d/openvpn', svc_act, ifname]);
		} else {
			if (act == 'up') rc = system(['/sbin/ifup', ifname]);
			else if (act == 'down') rc = system(['/sbin/ifdown', ifname]);
			else { system(['/sbin/ifdown', ifname]); system(['sleep', '1']); rc = system(['/sbin/ifup', ifname]); }
		}
	} else {
		if (act == 'up') {
			rc = system(['/sbin/ifup', ifname]);
		} else if (act == 'down') {
			rc = system(['/sbin/ifdown', ifname]);
		} else {
			system(['/sbin/ifdown', ifname]);
			if (type(sleep) == 'function') sleep(1000);
			else system(['sleep', '1']);
			rc = system(['/sbin/ifup', ifname]);
		}
	}

	let up_now = false;
	let st_raw = run_cmd('ubus call network.interface.' + sh_single_quote(ifname) + ' status 2>/dev/null');
	if (st_raw) {
		let st_j = null;
		try { st_j = json(trim(st_raw)); } catch (e) { st_j = null; }
		if (type(st_j) == 'object')
			up_now = (st_j.up == true);
	}

	S.wg_cache_ts = 0;
	S.last_snapshot_cache.ts = 0;

	return {
		ok: (rc == 0),
		name: ifname,
		action: act,
		up: up_now,
		exit_code: rc,
		message: (rc == 0) ? ('Выполнено ' + act + ' для ' + ifname) : ('Команда ' + act + ' завершилась с кодом ' + rc)
	};
}

function vpn_toggle_peer(name, peer_id, disabled) {
	let ifname = trim('' + (name || ''));
	if (!is_valid_vpn_ifname(ifname, true))
		return { ok: false, error: 'invalid_name', message: 'Некорректное имя интерфейса' };

	let pid = trim('' + (peer_id || ''));
	if (pid == '' || !has_no_ctrl_chars(pid))
		return { ok: false, error: 'invalid_peer_id', message: 'Некорректный идентификатор пира' };

	let net_cur = uci.cursor();
	if (!net_cur || !net_cur.load('network'))
		return { ok: false, error: 'uci_load_failed', message: 'Не удалось загрузить UCI network: ' + uci_err_msg(net_cur) };

	if (net_cur.get('network', ifname) != 'interface')
		return { ok: false, error: 'not_found', message: 'Интерфейс ' + ifname + ' не найден в UCI network' };

	let proto = lc(trim('' + (uci_get_safe(net_cur, 'network', ifname, 'proto') || '')));
	if (!is_vpn_proto(proto))
		return { ok: false, error: 'not_vpn', message: 'Интерфейс ' + ifname + ' не является VPN' };

	let all_net = null;
	try { all_net = net_cur.get_all('network'); } catch (e) { all_net = null; }
	let target_sid = null;
	let fallback_sid = null;
	let wg_type = 'wireguard_' + ifname;
	let awg_type = 'amneziawg_' + ifname;

	if (type(all_net) == 'object') {
		let sids = keys(all_net);
		for (let i = 0; i < length(sids); i++) {
			let sid = sids[i];
			let s = all_net[sid];
			if (type(s) != 'object')
				continue;
			let st = s['.type'] || '';
			if (st != wg_type && st != awg_type)
				continue;
			let sname = s['.name'] || sid;
			if (sname == pid || sid == pid) {
				target_sid = sname;
				break;
			}
			if (fallback_sid == null && s.public_key && trim('' + s.public_key) == pid)
				fallback_sid = sname;
		}
	}
	if (target_sid == null)
		target_sid = fallback_sid;
	if (target_sid == null)
		return { ok: false, error: 'peer_not_found', message: 'Пир не найден: ' + pid };

	let is_dis = parse_bool_val(disabled, false);
	if (is_dis)
		net_cur.set('network', target_sid, 'disabled', '1');
	else
		net_cur.delete('network', target_sid, 'disabled');

	if (!net_cur.save('network') || !net_cur.commit('network'))
		return { ok: false, error: 'uci_commit_failed', message: 'Не удалось сохранить UCI network: ' + uci_err_msg(net_cur) };

	let dev = trim('' + (uci_get_safe(net_cur, 'network', ifname, 'device') || uci_get_safe(net_cur, 'network', ifname, 'ifname') || ifname));
	let was_up = false;
	let st_raw = run_cmd('ubus call network.interface.' + sh_single_quote(ifname) + ' status 2>/dev/null');
	if (st_raw) {
		let st_j = null;
		try { st_j = json(trim(st_raw)); } catch (e) { st_j = null; }
		if (type(st_j) == 'object') {
			was_up = (st_j.up == true);
			if (st_j.l3_device || st_j.device)
				dev = trim('' + (st_j.l3_device || st_j.device));
		}
	}
	if (!was_up && dev != '' && fs.stat('/sys/class/net/' + dev) != null)
		was_up = true;

	if (fs.access('/etc/init.d/network', 'x'))
		system(['/etc/init.d/network', 'reload']);
	else
		system(['ubus', 'call', 'network', 'reload']);

	if (was_up && fs.access('/sbin/ifup', 'x'))
		system(['/sbin/ifup', ifname]);

	S.wg_cache_ts = 0;
	S.router_net_meta_cache.ts = 0;
	S.last_snapshot_cache.ts = 0;

	return {
		ok: true,
		name: ifname,
		peer_id: target_sid,
		disabled: is_dis,
		message: 'Пир ' + target_sid + (is_dis ? ' отключён' : ' включён')
	};
}

function vpn_start_job(op_raw, params_raw) {
	let op = trim('' + (op_raw || ''));
	if (!is_allowed_job_op(op))
		return { ok: false, error: 'invalid_job_op', message: 'Неизвестная фоновая операция: ' + op };

	let params = (type(params_raw) == 'object') ? params_raw : {};
	let existing = find_active_vpn_job(op);
	if (existing && existing.job_id) {
		return {
			ok: true,
			job_id: existing.job_id,
			op: op,
			state: 'running',
			already_running: true,
			step: existing.step || ''
		};
	}

	if (!fs.access(VPN_WORKER_BIN, 'x'))
		return { ok: false, error: 'worker_missing', message: 'Исполняемый скрипт ' + VPN_WORKER_BIN + ' не найден' };

	ensure_dir(VPN_RUN_DIR);
	ensure_dir(VPN_JOBS_DIR);
	vpn_job_seq++;
	let job_id = replace(op, /[^A-Za-z0-9_]/g, '_') + '_' + time() + '_' + vpn_job_seq;
	let st_path = VPN_JOBS_DIR + '/' + job_id + '.json';
	let args_path = VPN_JOBS_DIR + '/' + job_id + '.args.json';

	write_json_atomic(args_path, params);
	write_json_atomic(st_path, {
		ok: true,
		job_id: job_id,
		op: op,
		state: 'running',
		pid: 0,
		child_pid: 0,
		phase: 'start',
		done: 0,
		total: 0,
		progress: 0,
		step: 'Запуск фоновой задачи...',
		log_tail: [],
		endpoints: [],
		result: null,
		error: null,
		started_at: time(),
		updated_at: time()
	});

	system(['sh', '-c', sh_single_quote(VPN_WORKER_BIN) + ' run-job ' + sh_single_quote(job_id) + ' ' + sh_single_quote(op) + ' ' + sh_single_quote(args_path) + ' >/dev/null 2>&1 &']);
	return {
		ok: true,
		job_id: job_id,
		op: op,
		state: 'running'
	};
}

function vpn_cancel_job(job_id_raw, signal_raw) {
	let job_id = trim('' + (job_id_raw || ''));
	if (!is_valid_job_id(job_id))
		return { ok: false, error: 'invalid_job_id', message: 'Некорректный ID задачи' };

	let sig = uc(trim('' + (signal_raw || 'INT')));
	if (sig != 'INT' && sig != 'TERM' && sig != 'KILL')
		sig = 'INT';

	let st = read_job_json(job_id);
	if (type(st) != 'object' || st.error == 'job_not_found')
		return { ok: false, error: 'job_not_found', message: 'Задача не найдена: ' + job_id };
	if (st.state != 'running')
		return { ok: true, job_id: job_id, already_finished: true, state: st.state, signaled: false };

	let cancel_flag = VPN_JOBS_DIR + '/' + job_id + '.cancel';
	try { fs.writefile(cancel_flag, sig + '\n'); } catch (e) {}

	let cpid = int(st.child_pid || 0);
	let wpid = int(st.pid || 0);
	let signaled = false;

	if (cpid > 1 && fs.access('/proc/' + cpid, 'r')) {
		if (system(['kill', '-' + sig, '' + cpid]) == 0)
			signaled = true;
	}
	if ((!signaled || sig == 'TERM' || sig == 'KILL') && wpid > 1 && fs.access('/proc/' + wpid, 'r')) {
		if (sig != 'INT' || cpid <= 1) {
			if (system(['kill', '-' + sig, '' + wpid]) == 0)
				signaled = true;
		}
	}

	return {
		ok: true,
		job_id: job_id,
		signal: sig,
		child_pid: cpid,
		pid: wpid,
		signaled: signaled
	};
}

function warpscout_create_interface(args) {
	let a = (type(args) == 'object') ? args : {};
	let acct = read_warpscout_account_raw();
	if (!acct)
		return { ok: false, error: 'account_missing', message: 'WARP-аккаунт не найден (/etc/observatory/warpscout-account.json). Сначала выполните регистрацию.' };

	let proto_raw = lc(trim('' + (a.proto || 'awg')));
	if (proto_raw == 'masque' || proto_raw == 'masque-h2')
		return { ok: false, error: 'masque_not_netifd', message: 'OpenWrt netifd не поддерживает протокол MASQUE напрямую — используйте экспорт в sing-box / Mihomo / usque.json' };
	if (proto_raw != 'wg' && proto_raw != 'awg' && proto_raw != 'awg31')
		return { ok: false, error: 'invalid_proto', message: 'Неподдерживаемый протокол: ' + proto_raw };

	let endpoint = trim('' + (a.endpoint || ''));
	if (endpoint == '')
		return { ok: false, error: 'missing_endpoint', message: 'Укажите endpoint WARP (например 162.159.192.1:2408)' };

	let sp_in = split_host_port(endpoint);
	let ep_host = (sp_in.ip != '') ? sp_in.ip : endpoint;
	let ep_port = (sp_in.port > 0) ? sp_in.port : 2408;

	let name = trim('' + (a.name || 'warp0'));
	if (!is_valid_vpn_ifname(name, false))
		return { ok: false, error: 'invalid_name', message: 'Некорректное имя интерфейса: ' + name };

	let ipv6 = parse_bool_val(a.ipv6, false);
	let base_mtu = (a.mtu != null && int(a.mtu) > 0) ? int(a.mtu) : 1280;
	let route_mode = lc(trim('' + (a.route_mode || 'isolated')));
	if (route_mode != 'isolated' && route_mode != 'default' && route_mode != 'manual')
		route_mode = 'isolated';
	let fw_zone = (a.firewall_zone != null) ? trim('' + a.firewall_zone) : 'obs_vpn';
	let create_fw = parse_bool_val(a.create_fw_zone, (fw_zone == 'obs_vpn'));
	let add_proxy = parse_bool_val(a.add_proxy_outbound, false);

	let outer_endpoint = trim('' + (a.outer_endpoint || ''));
	if (outer_endpoint != '') {
		let outer_name = trim('' + (a.outer_name || ''));
		if (outer_name == '')
			outer_name = substr(name + '_out', 0, 15);
		if (!is_valid_vpn_ifname(outer_name, false) || outer_name == name)
			return { ok: false, error: 'invalid_outer_name', message: 'Некорректное имя внешнего интерфейса: ' + outer_name };

		let outer_proto_raw = lc(trim('' + (a.outer_proto || 'awg')));
		if (outer_proto_raw != 'wg' && outer_proto_raw != 'awg' && outer_proto_raw != 'awg31')
			outer_proto_raw = 'awg';
		let inner_proto_raw = lc(trim('' + (a.inner_proto || proto_raw)));
		if (inner_proto_raw != 'wg' && inner_proto_raw != 'awg' && inner_proto_raw != 'awg31')
			inner_proto_raw = proto_raw;

		let outer_uci_proto = (outer_proto_raw == 'wg') ? 'wireguard' : 'amneziawg';
		let inner_uci_proto = (inner_proto_raw == 'wg') ? 'wireguard' : 'amneziawg';
		let outer_acct = (type(acct.outer) == 'object' && acct.outer.private_key) ? acct.outer : acct;

		let sp_out = split_host_port(outer_endpoint);
		let out_host = (sp_out.ip != '') ? sp_out.ip : outer_endpoint;
		let out_port = (sp_out.port > 0) ? sp_out.port : 2408;

		let outer_addr = ipv6 ? ((outer_acct.ipv6 || DEFAULT_WARP_IPV6) + '/128') : ((outer_acct.ipv4 || DEFAULT_WARP_IPV4) + '/32');
		let inner_v4 = acct.ipv4 || DEFAULT_WARP_IPV4;
		if (inner_v4 == (outer_acct.ipv4 || DEFAULT_WARP_IPV4))
			inner_v4 = CHAIN_INNER_IPV4;
		let inner_addr = ipv6 ? ((acct.ipv6 || DEFAULT_WARP_IPV6) + '/128') : (inner_v4 + '/32');

		let outer_awg = (outer_uci_proto == 'amneziawg') ? normalize_awg_params(a.awg, a.awg31, (outer_proto_raw == 'awg31')) : {};
		let inner_awg = (inner_uci_proto == 'amneziawg') ? normalize_awg_params(a.awg, a.awg31, (inner_proto_raw == 'awg31')) : {};

		let outer_res = vpn_save_interface({
			name: outer_name,
			proto: outer_uci_proto,
			private_key: outer_acct.private_key,
			addresses: [outer_addr],
			mtu: base_mtu,
			route_mode: route_mode,
			firewall_zone: fw_zone,
			create_fw_zone: create_fw,
			add_proxy_outbound: false,
			awg: outer_awg,
			peers: [
				{
					description: 'WARP Outer (' + outer_endpoint + ')',
					public_key: outer_acct.peer_public_key || DEFAULT_WARP_PUBKEY,
					endpoint_host: out_host,
					endpoint_port: out_port,
					allowed_ips: [ipv6 ? '::/0' : '0.0.0.0/0'],
					persistent_keepalive: 25
				}
			]
		});
		if (!outer_res.ok)
			return outer_res;

		let inner_res = vpn_save_interface({
			name: name,
			proto: inner_uci_proto,
			private_key: acct.private_key,
			addresses: [inner_addr],
			mtu: (base_mtu - 60 >= 576) ? (base_mtu - 60) : 1220,
			tunlink: outer_name,
			route_mode: route_mode,
			firewall_zone: fw_zone,
			create_fw_zone: false,
			add_proxy_outbound: add_proxy,
			awg: inner_awg,
			peers: [
				{
					description: 'WARP Inner (' + endpoint + ')',
					public_key: acct.peer_public_key || DEFAULT_WARP_PUBKEY,
					endpoint_host: ep_host,
					endpoint_port: ep_port,
					allowed_ips: [ipv6 ? '::/0' : '0.0.0.0/0'],
					persistent_keepalive: 25
				}
			]
		});
		if (!inner_res.ok)
			return inner_res;

		return {
			ok: true,
			name: name,
			outer_name: outer_name,
			interfaces: [outer_res, inner_res],
			proxy_outbound_id: inner_res.proxy_outbound_id,
			message: 'Создана цепочка WARP-in-WARP: ' + outer_name + ' → ' + name
		};
	}

	let uci_proto = (proto_raw == 'wg') ? 'wireguard' : 'amneziawg';
	let awg_norm = (uci_proto == 'amneziawg') ? normalize_awg_params(a.awg, a.awg31, (proto_raw == 'awg31')) : {};
	let addr = ipv6 ? ((acct.ipv6 || DEFAULT_WARP_IPV6) + '/128') : ((acct.ipv4 || DEFAULT_WARP_IPV4) + '/32');

	return vpn_save_interface({
		name: name,
		proto: uci_proto,
		private_key: acct.private_key,
		addresses: [addr],
		mtu: base_mtu,
		route_mode: route_mode,
		firewall_zone: fw_zone,
		create_fw_zone: create_fw,
		add_proxy_outbound: add_proxy,
		awg: awg_norm,
		peers: [
			{
				description: 'Cloudflare WARP (' + endpoint + ')',
				public_key: acct.peer_public_key || DEFAULT_WARP_PUBKEY,
				endpoint_host: ep_host,
				endpoint_port: ep_port,
				allowed_ips: [ipv6 ? '::/0' : '0.0.0.0/0'],
				persistent_keepalive: 25
			}
		]
	});
}

function warpscout_delete_account() {
	if (fs.access(WARPSCOUT_ACCOUNT_PATH, 'r')) {
		try { fs.unlink(WARPSCOUT_ACCOUNT_PATH); } catch (e) {
			return { ok: false, error: 'unlink_failed', message: 'Не удалось удалить ' + WARPSCOUT_ACCOUNT_PATH + ': ' + e };
		}
	}
	return { ok: true, message: 'WARP-аккаунт удалён' };
}

export {
	detect_warpscout_arch,
	find_warpscout_bin,
	free_kb_for_dir,
	get_vpn_data,
	read_mem_total_kb,
	summarize_warpscout_account,
	vpn_cancel_job,
	vpn_control_interface,
	vpn_delete_interface,
	vpn_export_conf,
	vpn_gen_keypair,
	vpn_get_job_status,
	vpn_parse_conf,
	vpn_save_interface,
	vpn_start_job,
	vpn_test_interface,
	vpn_toggle_peer,
	warpscout_create_interface,
	warpscout_delete_account,
	warpscout_generate_conf,
	warpscout_status
};
