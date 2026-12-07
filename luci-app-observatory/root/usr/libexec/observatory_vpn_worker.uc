#!/usr/bin/ucode
'use strict';

import * as fs from 'fs';
import * as uci from 'uci';
import { find_bin, is_private_ip, is_valid_ip, normalize_ip, now_ms, parse_json_relaxed, read_trimmed, run_cmd, sh_single_quote, uci_get_safe } from 'observatory.common';
import { detect_warpscout_arch, find_warpscout_bin, free_kb_for_dir, read_mem_total_kb, summarize_warpscout_account } from 'observatory.vpn';

const WARPSCOUT_ACCOUNT_PATH = '/etc/observatory/warpscout-account.json';
const OBSERVATORY_ETC_DIR = '/etc/observatory';
const VPN_RUN_DIR = '/tmp/observatory_vpn';
const VPN_BIN_DIR = '/tmp/observatory_vpn/bin';
const VPN_JOBS_DIR = '/tmp/observatory_vpn/jobs';
const FLASH_WARPSCOUT_PATH = '/usr/bin/warpscout';
const RAM_WARPSCOUT_PATH = '/tmp/observatory_vpn/bin/warpscout';
const DEFAULT_MASQUE_SNI = 'consumer-masque.cloudflareclient.com';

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

function self_pid() {
	let s = read_trimmed('/proc/self/stat');
	if (s) {
		let p = split(s, ' ');
		let n = int(p[0]);
		if (n > 0)
			return n;
	}
	return 0;
}

function sleep_ms(ms) {
	if (type(sleep) == 'function') {
		sleep(ms);
	} else {
		let sec = int((ms + 999) / 1000);
		if (sec < 1) sec = 1;
		system(['sleep', '' + sec]);
	}
}

function is_valid_job_id(id) {
	return type(id) == 'string' && match(id, /^[A-Za-z0-9_-]{4,64}$/) != null;
}

function parse_bool(v, def_val) {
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

function has_no_ctrl(s) {
	if (type(s) != 'string')
		return false;
	return index(s, '\r') < 0 && index(s, '\n') < 0 && index(s, chr(0)) < 0;
}

function is_safe_arg_token(s) {
	if (!has_no_ctrl(s))
		return false;
	let t = trim(s);
	if (t == '')
		return false;
	let stripped = replace(replace(t, '[', ''), ']', '');
	return stripped != '' && match(stripped, /^[A-Za-z0-9._:\/,@+=-]+$/) != null;
}

function strip_ansi(s) {
	if (type(s) != 'string')
		return '';
	let len = length(s);
	let parts = [];
	let i = 0;
	while (i < len) {
		let ch = ord(s, i);
		if (ch == 27 && (i + 1) < len && ord(s, i + 1) == 91) {
			i += 2;
			while (i < len) {
				let c2 = ord(s, i);
				i++;
				if ((c2 >= 65 && c2 <= 90) || (c2 >= 97 && c2 <= 122))
					break;
			}
			continue;
		}
		if (ch != 13)
			push(parts, substr(s, i, 1));
		i++;
	}
	return trim(join('', parts));
}

function read_json_file(path) {
	let raw = null;
	try { raw = fs.readfile(path); } catch (e) { raw = null; }
	if (!raw || trim(raw) == '')
		return null;
	let j = null;
	try { j = json(raw); } catch (e) { j = null; }
	return j;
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

function append_log_tail(arr, line, max_lines) {
	let clean = strip_ansi(line);
	if (clean == '')
		return;
	push(arr, clean);
	let cap = max_lines || 60;
	while (length(arr) > cap)
		shift(arr);
}

function prune_old_jobs() {
	let now_t = time();
	let list = null;
	try { list = fs.lsdir(VPN_JOBS_DIR); } catch (e) { list = null; }
	if (!list)
		return;
	for (let i = 0; i < length(list); i++) {
		let fn = list[i];
		let fp = VPN_JOBS_DIR + '/' + fn;
		let st = null;
		try { st = fs.stat(fp); } catch (e) { st = null; }
		if (st && (now_t - int(st.mtime || 0)) > 1800) {
			try { fs.unlink(fp); } catch (e) {}
		}
	}
}

function extract_http_host(url) {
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

function is_ssrf_blocked(url) {
	let host = extract_http_host(url);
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
	if (match(host, /^(0x[0-9a-f]+|[0-9]+)$/) != null || match(host, /^0[0-7]+\./) != null)
		return true;
	return false;
}

function read_github_mirror_settings() {
	let mode = 'auto';
	let custom = '';
	if (fs.access('/etc/config/truba_proxy', 'r')) {
		let cur = uci.cursor();
		if (cur && cur.load('truba_proxy')) {
			let m = uci_get_safe(cur, 'truba_proxy', 'settings', 'github_mirror_mode');
			if (m == null) m = uci_get_safe(cur, 'truba_proxy', 'global', 'github_mirror_mode');
			let c = uci_get_safe(cur, 'truba_proxy', 'settings', 'github_mirror_custom');
			if (c == null) c = uci_get_safe(cur, 'truba_proxy', 'global', 'github_mirror_custom');
			if (m != null && trim('' + m) != '')
				mode = lc(trim('' + m));
			if (c != null)
				custom = trim('' + c);
		}
	}
	if (custom != '' && substr(custom, length(custom) - 1) != '/')
		custom += '/';
	return { mode: mode, custom: custom };
}

function expand_github_urls(base_url, mirror_cfg) {
	let out = [];
	let seen = {};
	let add_u = function(u) {
		if (type(u) != 'string' || u == '' || exists(seen, u))
			return;
		seen[u] = true;
		push(out, u);
	};
	let ghp1 = 'https://ghfast.top/' + base_url;
	let ghp2 = 'https://mirror.ghproxy.com/' + base_url;
	let cust = (mirror_cfg.custom != '') ? (mirror_cfg.custom + base_url) : '';
	if (mirror_cfg.mode == 'direct') {
		add_u(base_url);
	} else if (mirror_cfg.mode == 'ghproxy') {
		add_u(ghp1);
		add_u(ghp2);
		add_u(base_url);
	} else if (mirror_cfg.mode == 'custom') {
		add_u(cust);
		add_u(base_url);
		add_u(ghp1);
	} else {
		add_u(base_url);
		add_u(ghp1);
		add_u(ghp2);
	}
	return out;
}

function download_to_file(url, dest_path, timeout_sec) {
	let tout = int(timeout_sec || 60);
	let curl_bin = find_bin(['/usr/bin/curl', '/bin/curl', '/opt/bin/curl']);
	if (curl_bin) {
		let rc = system([curl_bin, '-fsSL', '--connect-timeout', '10', '--max-time', '' + tout, '-o', dest_path, url]);
		if (rc == 0 && fs.access(dest_path, 'r'))
			return true;
		try { fs.unlink(dest_path); } catch (e) {}
		return false;
	}
	let uc_bin = find_bin(['/bin/uclient-fetch', '/usr/bin/uclient-fetch']);
	if (uc_bin) {
		let rc = system([uc_bin, '-q', '-T', '' + tout, '-O', dest_path, url]);
		if (rc == 0 && fs.access(dest_path, 'r'))
			return true;
		try { fs.unlink(dest_path); } catch (e) {}
	}
	return false;
}

function fetch_text_url(url, timeout_sec) {
	let tout = int(timeout_sec || 10);
	let curl_bin = find_bin(['/usr/bin/curl', '/bin/curl', '/opt/bin/curl']);
	if (curl_bin) {
		let out = run_cmd(sh_single_quote(curl_bin) + ' -fsSL --connect-timeout 6 --max-time ' + tout + ' ' + sh_single_quote(url) + ' 2>/dev/null');
		if (out && trim(out) != '')
			return out;
	}
	let uc_bin = find_bin(['/bin/uclient-fetch', '/usr/bin/uclient-fetch']);
	if (uc_bin) {
		let out = run_cmd(sh_single_quote(uc_bin) + ' -q -T ' + tout + ' -O - ' + sh_single_quote(url) + ' 2>/dev/null');
		if (out && trim(out) != '')
			return out;
	}
	return null;
}

function resolve_latest_warpscout_version(mirror_cfg) {
	let api_urls = expand_github_urls('https://api.github.com/repos/vernette/warpscout/releases/latest', mirror_cfg);
	for (let i = 0; i < length(api_urls); i++) {
		let raw = fetch_text_url(api_urls[i], 10);
		if (!raw)
			continue;
		let j = parse_json_relaxed(raw);
		if (type(j) == 'object' && type(j.tag_name) == 'string' && j.tag_name != '') {
			let v = trim(j.tag_name);
			if (substr(v, 0, 1) == 'v')
				v = substr(v, 1);
			if (match(v, /^[0-9]+\.[0-9]+\.[0-9]+([.-][A-Za-z0-9]+)?$/) != null)
				return v;
		}
	}
	let curl_bin = find_bin(['/usr/bin/curl', '/bin/curl', '/opt/bin/curl']);
	if (curl_bin) {
		let redir = trim(run_cmd(sh_single_quote(curl_bin) + ' -fsSLI --max-time 10 -o /dev/null -w ' + sh_single_quote('%{url_effective}') + ' https://github.com/vernette/warpscout/releases/latest 2>/dev/null') || '');
		let m = match(redir, /\/releases\/tag\/v?([0-9]+\.[0-9]+\.[0-9]+([.-][A-Za-z0-9]+)?)$/);
		if (m)
			return m[1];
	}
	return null;
}

function do_warpscout_install(job_ctx, params) {
	let storage = lc(trim('' + (params.storage || 'flash')));
	if (storage != 'flash' && storage != 'ram')
		storage = 'flash';

	let arch_info = detect_warpscout_arch();
	if (!arch_info.supported || arch_info.arch == '')
		return { ok: false, error: 'unsupported_arch', message: 'Архитектура ' + arch_info.raw + ' не поддерживается официальными бинарниками warpscout' };

	let dest_bin = (storage == 'ram') ? RAM_WARPSCOUT_PATH : FLASH_WARPSCOUT_PATH;
	let dest_dir = (storage == 'ram') ? VPN_BIN_DIR : '/usr/bin';
	let other_bin = (storage == 'ram') ? FLASH_WARPSCOUT_PATH : RAM_WARPSCOUT_PATH;

	ensure_dir(VPN_RUN_DIR);
	ensure_dir(dest_dir);

	job_ctx.update('Проверка свободного места...', 10, 'check');
	let tmp_free = free_kb_for_dir('/tmp');
	let dst_free = free_kb_for_dir(dest_dir);
	if (tmp_free > 0 && tmp_free < 5120)
		return { ok: false, error: 'no_space_tmp', message: 'Недостаточно места в /tmp для загрузки (' + tmp_free + ' КБ)' };
	if (dst_free > 0 && dst_free < 6144)
		return { ok: false, error: 'no_space_dest', message: 'Недостаточно места в ' + dest_dir + ' (' + dst_free + ' КБ). Попробуйте установку в RAM (/tmp).' };

	let mirror_cfg = read_github_mirror_settings();
	let ver = trim('' + (params.version || ''));
	if (substr(ver, 0, 1) == 'v')
		ver = substr(ver, 1);
	if (ver != '' && match(ver, /^[0-9]+\.[0-9]+\.[0-9]+([.-][A-Za-z0-9]+)?$/) == null)
		return { ok: false, error: 'invalid_version', message: 'Некорректная версия: ' + ver };

	if (ver == '') {
		job_ctx.update('Поиск последнего релиза vernette/warpscout...', 20, 'resolve');
		ver = resolve_latest_warpscout_version(mirror_cfg);
		if (!ver)
			return { ok: false, error: 'release_lookup_failed', message: 'Не удалось определить последний релиз warpscout на GitHub' };
	}

	let asset_name = 'warpscout_' + ver + '_linux_' + arch_info.arch + '.tar.gz';
	let dl_base = 'https://github.com/vernette/warpscout/releases/download/v' + ver + '/' + asset_name;
	let urls = expand_github_urls(dl_base, mirror_cfg);

	let tgz_path = '/tmp/obs_ws_dl_' + job_ctx.job_id + '.tar.gz';
	let unpack_dir = '/tmp/obs_ws_unpack_' + job_ctx.job_id;
	try { fs.unlink(tgz_path); } catch (e) {}
	system(['rm', '-rf', unpack_dir]);
	ensure_dir(unpack_dir);

	let downloaded = false;
	for (let i = 0; i < length(urls); i++) {
		job_ctx.update('Скачивание ' + asset_name + ' (' + (i + 1) + '/' + length(urls) + ')...', 35 + (i * 10), 'download');
		if (download_to_file(urls[i], tgz_path, 90)) {
			downloaded = true;
			break;
		}
	}
	if (!downloaded) {
		try { fs.unlink(tgz_path); } catch (e) {}
		system(['rm', '-rf', unpack_dir]);
		return { ok: false, error: 'download_failed', message: 'Не удалось скачать ' + asset_name + ' ни с одного зеркала' };
	}

	job_ctx.update('Распаковка ' + asset_name + '...', 75, 'extract');
	let tar_rc = system(['tar', '-xzf', tgz_path, '-C', unpack_dir]);
	try { fs.unlink(tgz_path); } catch (e) {}
	if (tar_rc != 0) {
		system(['rm', '-rf', unpack_dir]);
		return { ok: false, error: 'extract_failed', message: 'Ошибка распаковки архива (tar rc=' + tar_rc + ')' };
	}

	let tmp_bin = unpack_dir + '/warpscout';
	if (!fs.access(tmp_bin, 'r')) {
		let entries = null;
		try { entries = fs.lsdir(unpack_dir); } catch (e) { entries = null; }
		if (entries) {
			for (let i = 0; i < length(entries); i++) {
				if (entries[i] == '.' || entries[i] == '..') continue;
				let cand = unpack_dir + '/' + entries[i] + '/warpscout';
				if (fs.access(cand, 'r')) {
					tmp_bin = cand;
					break;
				}
			}
		}
	}
	if (!fs.access(tmp_bin, 'r')) {
		system(['rm', '-rf', unpack_dir]);
		return { ok: false, error: 'binary_missing', message: 'Бинарник warpscout не найден внутри архива' };
	}

	system(['chmod', '755', tmp_bin]);
	let test_ver = trim(run_cmd(sh_single_quote(tmp_bin) + ' version 2>/dev/null') || '');
	if (test_ver == '') {
		system(['rm', '-rf', unpack_dir]);
		return { ok: false, error: 'verify_failed', message: 'Скачанный бинарник warpscout не запустился на этой архитектуре' };
	}

	job_ctx.update('Установка в ' + dest_bin + '...', 90, 'install');
	let dst_tmp = dest_bin + '.tmp';
	let mv_rc = system(['cp', '-f', tmp_bin, dst_tmp]);
	system(['rm', '-rf', unpack_dir]);
	if (mv_rc != 0) {
		try { fs.unlink(dst_tmp); } catch (e) {}
		return { ok: false, error: 'install_copy_failed', message: 'Не удалось скопировать warpscout в ' + dest_bin + ' (проверьте свободное место)' };
	}
	system(['chmod', '755', dst_tmp]);
	try { fs.rename(dst_tmp, dest_bin); } catch (e) {
		let mv2 = system(['mv', '-f', dst_tmp, dest_bin]);
		if (mv2 != 0) {
			try { fs.unlink(dst_tmp); } catch (e2) {}
			return { ok: false, error: 'install_rename_failed', message: 'Не удалось переместить warpscout в ' + dest_bin };
		}
	}
	if (other_bin != dest_bin && fs.access(other_bin, 'r')) {
		try { fs.unlink(other_bin); } catch (e) {}
	}

	return {
		ok: true,
		path: dest_bin,
		storage: storage,
		version: split(test_ver, '\n')[0],
		arch: arch_info.arch
	};
}

function build_low_ram_prefix() {
	let mem = read_mem_total_kb();
	if (mem > 0 && mem <= 131072)
		return { low_ram: true, env_export: 'export GOMEMLIMIT=12MiB; ' };
	return { low_ram: false, env_export: '' };
}

function spawn_warpscout_streaming(job_ctx, cmd_args, merge_stderr, err_path, on_line) {
	let mem_info = build_low_ram_prefix();
	let quoted_args = [];
	for (let i = 0; i < length(cmd_args); i++)
		push(quoted_args, sh_single_quote(cmd_args[i]));
	let cmd_str = join(' ', quoted_args);
	if (merge_stderr)
		cmd_str += ' 2>&1';
	else if (err_path && err_path != '')
		cmd_str += ' 2>' + sh_single_quote(err_path);

	let sh_script = 'echo "__OBS_CHILD_PID__:$$"; ' + mem_info.env_export + 'exec ' + cmd_str;
	let p = fs.popen('sh -c ' + sh_single_quote(sh_script), 'r');
	if (!p)
		return { rc: -1, child_pid: 0 };

	let child_pid = 0;
	while (true) {
		let line = p.read('\n');
		if (line == null)
			break;
		if (substr(line, 0, 18) == '__OBS_CHILD_PID__:') {
			child_pid = int(trim(substr(line, 18)));
			if (child_pid > 0)
				job_ctx.set_child_pid(child_pid);
			continue;
		}
		on_line(line);
	}
	let rc = p.close();
	return { rc: (rc == null ? -1 : rc), child_pid: child_pid };
}

function is_valid_gen_i1_profile(v) {
	let s = lc(trim('' + (v || '')));
	return (s == 'quic' || s == 'dns' || s == 'sip' || s == 'stun' || s == 'random');
}

function merge_awg_params(params) {
	let merged = {};
	if (type(params) != 'object')
		return merged;
	if (type(params.awg) == 'object') {
		let ks = keys(params.awg);
		for (let i = 0; i < length(ks); i++)
			merged[ks[i]] = params.awg[ks[i]];
	}
	if (type(params.awg31) == 'object') {
		let ks = keys(params.awg31);
		for (let i = 0; i < length(ks); i++)
			merged[ks[i]] = params.awg31[ks[i]];
	}
	let top_ks = keys(params);
	for (let i = 0; i < length(top_ks); i++) {
		let k = top_ks[i];
		if (k != 'awg' && k != 'awg31' && params[k] != null)
			merged[k] = params[k];
	}
	return merged;
}

function append_awg_flags(argv, p, include_awg31) {
	if (parse_bool(p.gen_junk, false))
		push(argv, '-gen-junk');
	let gi1 = lc(trim('' + (p.gen_i1 || '')));
	if (is_valid_gen_i1_profile(gi1)) {
		push(argv, '-gen-i1');
		push(argv, gi1);
	}
	if (p.i1_sni && is_safe_arg_token('' + p.i1_sni)) {
		push(argv, '-i1-sni');
		push(argv, trim('' + p.i1_sni));
	}
	if (p.jc != null && p.jc != '' && int(p.jc) > 0) {
		push(argv, '-jc');
		push(argv, '' + int(p.jc));
	}
	if (p.jmin != null && p.jmin != '' && int(p.jmin) > 0) {
		push(argv, '-jmin');
		push(argv, '' + int(p.jmin));
	}
	if (p.jmax != null && p.jmax != '' && int(p.jmax) > 0) {
		push(argv, '-jmax');
		push(argv, '' + int(p.jmax));
	}
	let i1_eff = (p.i1 != null && trim('' + p.i1) != '') ? trim('' + p.i1) : ((gi1 == 'none') ? 'none' : '');
	if (i1_eff != '' && has_no_ctrl(i1_eff)) {
		push(argv, '-i1');
		push(argv, i1_eff);
	}
	if (include_awg31) {
		let rmap = [
			['padding', '-padding'],
			['content_padding_addition', '-padding'],
			['rekey_after', '-rekey-after'],
			['rekey_after_time', '-rekey-after'],
			['rekey_timeout', '-rekey-timeout'],
			['reject_after', '-reject-after'],
			['reject_after_time', '-reject-after'],
			['keepalive_timeout', '-keepalive-timeout'],
			['max_handshakes', '-max-handshakes'],
			['max_handshake_attempts', '-max-handshakes']
		];
		let seen_flag = {};
		for (let i = 0; i < length(rmap); i++) {
			let pk = rmap[i][0];
			let fl = rmap[i][1];
			if (exists(seen_flag, fl))
				continue;
			if (p[pk] != null && trim('' + p[pk]) != '' && is_safe_arg_token('' + p[pk])) {
				seen_flag[fl] = true;
				push(argv, fl);
				push(argv, trim('' + p[pk]));
			}
		}
		if (parse_bool(p.disable_cookies, false))
			push(argv, '-disable-cookies');
		if (p.random_trailers === false || p.random_trailers === 0 || p.random_trailers === '0' || p.random_trailers === 'false')
			push(argv, '-random-trailers=false');
	}
}

function do_warpscout_register(job_ctx, params) {
	let ws = find_warpscout_bin();
	if (!ws.path)
		return { ok: false, error: 'warpscout_missing', message: 'Бинарник warpscout не установлен' };
	ensure_dir(OBSERVATORY_ETC_DIR);

	let argv = [ws.path, 'register', '-a', WARPSCOUT_ACCOUNT_PATH, '-plain'];
	if (parse_bool(params.fresh, false))
		push(argv, '-fresh');
	let p_proxy = (params.proxy != null && trim('' + params.proxy) != '') ? trim('' + params.proxy) : trim('' + (params.proxy_url || ''));
	if (p_proxy != '' && has_no_ctrl(p_proxy)) {
		push(argv, '-x');
		push(argv, p_proxy);
	}
	let p_relay = (params.relay != null && trim('' + params.relay) != '') ? trim('' + params.relay) : trim('' + (params.relay_url || ''));
	if (p_relay != '' && has_no_ctrl(p_relay)) {
		push(argv, '-relay');
		push(argv, p_relay);
	}
	let p_iface = (params.iface != null && trim('' + params.iface) != '') ? trim('' + params.iface) : trim('' + (params.bind_interface || ''));
	if (p_iface != '' && is_safe_arg_token(p_iface)) {
		push(argv, '-I');
		push(argv, p_iface);
	}
	if (parse_bool(params.ipv6, false))
		push(argv, '-6');
	append_awg_flags(argv, merge_awg_params(params), false);

	job_ctx.update('Регистрация аккаунта Cloudflare WARP...', 20, 'register');
	let last_err_line = '';
	let res = spawn_warpscout_streaming(job_ctx, argv, true, null, function(line) {
		let cl = strip_ansi(line);
		if (cl == '')
			return;
		append_log_tail(job_ctx.state.log_tail, cl, 50);
		job_ctx.state.step = cl;
		last_err_line = cl;
		if (index(cl, 'Checking') >= 0) job_ctx.state.progress = 25;
		else if (index(cl, 'Registering') >= 0) job_ctx.state.progress = 55;
		else if (index(cl, 'probing') >= 0) job_ctx.state.progress = 70;
		job_ctx.flush(true);
	});

	if (fs.access(WARPSCOUT_ACCOUNT_PATH, 'r'))
		system(['chmod', '600', WARPSCOUT_ACCOUNT_PATH]);

	let acct = summarize_warpscout_account();
	if (res.rc != 0 || !acct.exists) {
		return {
			ok: false,
			error: 'register_failed',
			message: last_err_line != '' ? last_err_line : ('Регистрация завершилась с кодом ' + res.rc)
		};
	}

	return {
		ok: true,
		account: acct
	};
}

function parse_junk_cmd_line(cl) {
	if (index(cl, ' scan ') < 0 || index(cl, '-jc ') < 0)
		return null;
	let jm_jc = match(cl, /-jc[ \t]+([0-9]+)/);
	let jm_jmin = match(cl, /-jmin[ \t]+([0-9]+)/);
	let jm_jmax = match(cl, /-jmax[ \t]+([0-9]+)/);
	if (!jm_jc || !jm_jmin || !jm_jmax)
		return null;
	let i1_val = '';
	let jm_i1n = match(cl, /-i1[ \t]+none([ \t]|$)/);
	if (jm_i1n) {
		i1_val = 'none';
	} else {
		let jm_i1q = match(cl, /-i1[ \t]+"([^"]*)"/);
		if (jm_i1q) {
			i1_val = jm_i1q[1];
		} else {
			let jm_i1sq = match(cl, /-i1[ \t]+'([^']*)'/);
			if (jm_i1sq)
				i1_val = jm_i1sq[1];
		}
	}
	return {
		command: cl,
		jc: int(jm_jc[1]),
		jmin: int(jm_jmin[1]),
		jmax: int(jm_jmax[1]),
		i1: i1_val
	};
}

function do_warpscout_find_junk(job_ctx, params) {
	let ws = find_warpscout_bin();
	if (!ws.path)
		return { ok: false, error: 'warpscout_missing', message: 'Бинарник warpscout не установлен' };
	if (!fs.access(WARPSCOUT_ACCOUNT_PATH, 'r'))
		return { ok: false, error: 'account_missing', message: 'Сначала зарегистрируйте WARP-аккаунт' };

	let mem_info = build_low_ram_prefix();
	let raw_jt = (params.tunnel_jobs != null && int(params.tunnel_jobs) > 0) ? int(params.tunnel_jobs) : ((params.jt != null && int(params.jt) > 0) ? int(params.jt) : 0);
	let jt = (raw_jt > 0) ? raw_jt : (mem_info.low_ram ? 3 : 0);

	let argv = [ws.path, 'find-junk', '-a', WARPSCOUT_ACCOUNT_PATH, '-plain'];
	let fj_gi1 = lc(trim('' + (params.gen_i1 || '')));
	if (is_valid_gen_i1_profile(fj_gi1)) { push(argv, '-gen-i1'); push(argv, fj_gi1); }
	if (params.i1_sni && is_safe_arg_token('' + params.i1_sni)) { push(argv, '-i1-sni'); push(argv, trim('' + params.i1_sni)); }
	let fj_i1 = (params.i1 != null && trim('' + params.i1) != '') ? trim('' + params.i1) : ((fj_gi1 == 'none') ? 'none' : '');
	if (fj_i1 != '' && has_no_ctrl(fj_i1)) { push(argv, '-i1'); push(argv, fj_i1); }
	if (params.sample != null && int(params.sample) > 0) { push(argv, '-n'); push(argv, '' + int(params.sample)); }
	if (params.threshold != null && int(params.threshold) > 0) { push(argv, '-threshold'); push(argv, '' + int(params.threshold)); }
	if (jt > 0) { push(argv, '-jt'); push(argv, '' + jt); }
	if (params.timeout != null && int(params.timeout) > 0) { push(argv, '-t'); push(argv, '' + int(params.timeout)); }
	if (parse_bool(params.ipv6, false)) push(argv, '-6');
	if (params.target && is_safe_arg_token('' + params.target)) { push(argv, '-target'); push(argv, trim('' + params.target)); }
	let fj_iface = (params.iface != null && trim('' + params.iface) != '') ? trim('' + params.iface) : trim('' + (params['interface'] || ''));
	if (fj_iface != '' && is_safe_arg_token(fj_iface)) { push(argv, '-I'); push(argv, fj_iface); }

	job_ctx.update('Подбор AWG junk-параметров...', 5, 'find-junk');
	let parsed_cmd = null;
	let best_working = 0;
	let best_total = 0;
	let cur_jc = 0;
	let cur_jmin = 0;
	let cur_jmax = 0;
	let best_jc = 0;
	let best_jmin = 0;
	let best_jmax = 0;
	let attempt = 0;

	let res = spawn_warpscout_streaming(job_ctx, argv, true, null, function(line) {
		let cl = strip_ansi(line);
		if (cl == '')
			return;
		append_log_tail(job_ctx.state.log_tail, cl, 60);
		let am = match(cl, /^Attempt[ \t]+([0-9]+):/);
		if (am) {
			attempt = int(am[1]);
			job_ctx.state.done = attempt;
			job_ctx.state.step = cl;
		}
		let m_jc = match(cl, /(Jc=|-jc[ \t]+)([0-9]+)/);
		let m_jmin = match(cl, /(Jmin=|-jmin[ \t]+)([0-9]+)/);
		let m_jmax = match(cl, /(Jmax=|-jmax[ \t]+)([0-9]+)/);
		if (m_jc && m_jmin && m_jmax) {
			cur_jc = int(m_jc[2]);
			cur_jmin = int(m_jmin[2]);
			cur_jmax = int(m_jmax[2]);
		}
		let wm = match(cl, /([0-9]+)\/([0-9]+)[ \t]+working/);
		if (wm) {
			let w = int(wm[1]);
			let tot = int(wm[2]);
			if (w >= best_working || best_total == 0) {
				best_working = w;
				best_total = tot;
				if (cur_jc > 0) {
					best_jc = cur_jc;
					best_jmin = cur_jmin;
					best_jmax = cur_jmax;
				}
			}
			job_ctx.state.step = cl;
			if (tot > 0)
				job_ctx.state.progress = int((w * 100) / tot);
		}
		let pc = parse_junk_cmd_line(cl);
		if (pc)
			parsed_cmd = pc;
		job_ctx.flush(true);
	});

	let was_cancelled = job_ctx.force_cancelled || fs.access(job_ctx.cancel_flag_path, 'r');
	if (parsed_cmd) {
		let out = {
			ok: true,
			command: parsed_cmd.command,
			jc: parsed_cmd.jc,
			jmin: parsed_cmd.jmin,
			jmax: parsed_cmd.jmax,
			i1: parsed_cmd.i1,
			working: best_working,
			total: best_total
		};
		if (was_cancelled)
			job_ctx.force_cancelled = true;
		return out;
	}
	if (was_cancelled) {
		job_ctx.force_cancelled = true;
		let fallback_i1 = (best_jc > 0) ? fj_i1 : '';
		let fallback_cmd = (best_jc > 0)
			? ('warpscout scan -p awg -jc ' + best_jc + ' -jmin ' + best_jmin + ' -jmax ' + best_jmax +
				(fallback_i1 != '' ? (' -i1 ' + ((fallback_i1 == 'none') ? 'none' : ('"' + fallback_i1 + '"'))) : ''))
			: '';
		return {
			ok: true,
			command: fallback_cmd,
			jc: best_jc,
			jmin: best_jmin,
			jmax: best_jmax,
			i1: fallback_i1,
			working: best_working,
			total: best_total
		};
	}
	return { ok: false, error: 'find_junk_failed', message: 'Не удалось подобрать AWG-параметры (код ' + res.rc + ')' };
}

function parse_sni_cmd_line(cl, default_proto) {
	if (index(cl, ' scan ') < 0 || (index(cl, '-proto') < 0 && index(cl, ' -p ') < 0))
		return null;
	let pm = match(cl, /(-proto|-p)[ \t]+(masque-h2|masque)/);
	let sm = match(cl, /-masque-sni[ \t]+([^ \t]+)/);
	let sni_val = sm ? replace(replace(sm[1], '"', ''), "'", '') : DEFAULT_MASQUE_SNI;
	return {
		command: cl,
		proto: pm ? pm[2] : default_proto,
		masque_sni: sni_val != '' ? sni_val : DEFAULT_MASQUE_SNI
	};
}

function do_warpscout_find_sni(job_ctx, params) {
	let ws = find_warpscout_bin();
	if (!ws.path)
		return { ok: false, error: 'warpscout_missing', message: 'Бинарник warpscout не установлен' };
	if (!fs.access(WARPSCOUT_ACCOUNT_PATH, 'r'))
		return { ok: false, error: 'account_missing', message: 'Сначала зарегистрируйте WARP-аккаунт' };

	let proto_raw = trim('' + (params.proto || params.transport || 'masque'));
	let proto = (proto_raw == 'masque-h2') ? 'masque-h2' : 'masque';
	let mem_info = build_low_ram_prefix();
	let raw_jt = (params.tunnel_jobs != null && int(params.tunnel_jobs) > 0) ? int(params.tunnel_jobs) : ((params.jt != null && int(params.jt) > 0) ? int(params.jt) : 0);
	let jt = (raw_jt > 0) ? raw_jt : (mem_info.low_ram ? 3 : 0);

	let argv = [ws.path, 'find-sni', '-a', WARPSCOUT_ACCOUNT_PATH, '-plain', '-p', proto];
	if (params.threshold != null && int(params.threshold) > 0) { push(argv, '-threshold'); push(argv, '' + int(params.threshold)); }
	if (params.masque_attempts != null && int(params.masque_attempts) > 0) { push(argv, '-masque-attempts'); push(argv, '' + int(params.masque_attempts)); }
	if (jt > 0) { push(argv, '-jt'); push(argv, '' + jt); }
	if (params.timeout != null && int(params.timeout) > 0) { push(argv, '-t'); push(argv, '' + int(params.timeout)); }
	if (parse_bool(params.ipv6, false)) push(argv, '-6');
	let fs_iface = (params.iface != null && trim('' + params.iface) != '') ? trim('' + params.iface) : trim('' + (params['interface'] || ''));
	if (fs_iface != '' && is_safe_arg_token(fs_iface)) { push(argv, '-I'); push(argv, fs_iface); }

	job_ctx.update('Подбор SNI для ' + proto + '...', 5, 'find-sni');
	let parsed_cmd = null;
	let best_working = 0;
	let best_total = 0;
	let cur_sni = '';
	let best_sni = '';

	let res = spawn_warpscout_streaming(job_ctx, argv, true, null, function(line) {
		let cl = strip_ansi(line);
		if (cl == '')
			return;
		append_log_tail(job_ctx.state.log_tail, cl, 60);
		let sm = match(cl, /^SNI[ \t]+([0-9]+)\/([0-9]+):[ \t]*(.+)$/);
		if (sm) {
			let d = int(sm[1]);
			let tot = int(sm[2]);
			job_ctx.state.done = d;
			job_ctx.state.total = tot;
			job_ctx.state.progress = (tot > 0) ? int((d * 100) / tot) : 0;
			job_ctx.state.step = cl;
			let tok = split(trim(sm[3]), /[ \t]+/)[0] || '';
			if (tok != '' && index(tok, '.') > 0)
				cur_sni = tok;
		}
		let wm = match(cl, /([0-9]+)\/([0-9]+)[ \t]+working/);
		if (wm) {
			let w = int(wm[1]);
			let tot = int(wm[2]);
			if (w > best_working || (w >= best_working && best_sni == '') || best_total == 0) {
				best_working = w;
				best_total = tot;
				if (cur_sni != '' && w > 0)
					best_sni = cur_sni;
			}
			job_ctx.state.step = cl;
		}
		let pc = parse_sni_cmd_line(cl, proto);
		if (pc)
			parsed_cmd = pc;
		job_ctx.flush(true);
	});

	let was_cancelled = job_ctx.force_cancelled || fs.access(job_ctx.cancel_flag_path, 'r');
	if (parsed_cmd) {
		let out = {
			ok: true,
			command: parsed_cmd.command,
			proto: parsed_cmd.proto,
			masque_sni: parsed_cmd.masque_sni,
			working: best_working,
			total: best_total
		};
		if (was_cancelled)
			job_ctx.force_cancelled = true;
		return out;
	}
	if (was_cancelled) {
		job_ctx.force_cancelled = true;
		let fallback_cmd = (best_sni != '') ? ('warpscout scan -p ' + proto + ' -masque-sni ' + best_sni) : '';
		return {
			ok: true,
			command: fallback_cmd,
			proto: proto,
			masque_sni: best_sni,
			working: best_working,
			total: best_total
		};
	}
	return { ok: false, error: 'find_sni_failed', message: 'Не удалось подобрать MASQUE SNI (код ' + res.rc + ')' };
}

function normalize_scan_result(raw_res, fallback_endpoints, proto, params, seen_meta) {
	let out = {};
	if (type(raw_res) == 'object') {
		let ks = keys(raw_res);
		for (let i = 0; i < length(ks); i++)
			out[ks[i]] = raw_res[ks[i]];
	}

	let fb_eps = (type(fallback_endpoints) == 'array') ? fallback_endpoints : [];
	if (type(out.working) != 'array')
		out.working = fb_eps;
	if (type(out.picks) != 'array')
		out.picks = [];
	if (type(out.torn) != 'array')
		out.torn = [];
	if (out.working_count == null)
		out.working_count = length(out.working);
	if (out.total == null)
		out.total = length(out.working);
	if (out.proto == null || out.proto == '')
		out.proto = proto;
	if (out.best == null && length(out.working) > 0 && type(out.working[0]) == 'object')
		out.best = out.working[0].endpoint || null;

	let sm = (type(seen_meta) == 'object') ? seen_meta : {};
	if ((out.command == null || out.command == '') && sm.command)
		out.command = sm.command;

	let awg_obj = (type(out.awg) == 'object') ? out.awg : ((type(sm.awg) == 'object') ? sm.awg : null);
	let awg_params = merge_awg_params(params);
	let jc = (out.jc != null && int(out.jc) > 0) ? int(out.jc)
		: ((awg_obj && awg_obj.jc != null && int(awg_obj.jc) > 0) ? int(awg_obj.jc)
			: ((sm.jc != null && int(sm.jc) > 0) ? int(sm.jc)
				: ((awg_params.jc != null && int(awg_params.jc) > 0) ? int(awg_params.jc) : 0)));
	let jmin = (out.jmin != null && int(out.jmin) > 0) ? int(out.jmin)
		: ((awg_obj && awg_obj.jmin != null && int(awg_obj.jmin) > 0) ? int(awg_obj.jmin)
			: ((sm.jmin != null && int(sm.jmin) > 0) ? int(sm.jmin)
				: ((awg_params.jmin != null && int(awg_params.jmin) > 0) ? int(awg_params.jmin) : 0)));
	let jmax = (out.jmax != null && int(out.jmax) > 0) ? int(out.jmax)
		: ((awg_obj && awg_obj.jmax != null && int(awg_obj.jmax) > 0) ? int(awg_obj.jmax)
			: ((sm.jmax != null && int(sm.jmax) > 0) ? int(sm.jmax)
				: ((awg_params.jmax != null && int(awg_params.jmax) > 0) ? int(awg_params.jmax) : 0)));
	let i1 = (out.i1 != null && trim('' + out.i1) != '') ? trim('' + out.i1)
		: ((awg_obj && awg_obj.i1 != null && trim('' + awg_obj.i1) != '') ? trim('' + awg_obj.i1)
			: ((sm.i1 != null && trim('' + sm.i1) != '') ? trim('' + sm.i1)
				: ((awg_params.i1 != null && trim('' + awg_params.i1) != '') ? trim('' + awg_params.i1) : '')));

	if (awg_obj != null || jc > 0 || jmin > 0 || jmax > 0 || i1 != '') {
		let merged_awg = {};
		if (type(awg_obj) == 'object') {
			let aks = keys(awg_obj);
			for (let i = 0; i < length(aks); i++)
				merged_awg[aks[i]] = awg_obj[aks[i]];
		}
		if (jc > 0 && merged_awg.jc == null) merged_awg.jc = jc;
		if (jmin > 0 && merged_awg.jmin == null) merged_awg.jmin = jmin;
		if (jmax > 0 && merged_awg.jmax == null) merged_awg.jmax = jmax;
		if (i1 != '' && (merged_awg.i1 == null || trim('' + merged_awg.i1) == '')) merged_awg.i1 = i1;
		out.awg = merged_awg;
		if (jc > 0) out.jc = jc;
		if (jmin > 0) out.jmin = jmin;
		if (jmax > 0) out.jmax = jmax;
		if (i1 != '') out.i1 = i1;
	}

	let msni = (out.masque_sni != null && trim('' + out.masque_sni) != '') ? trim('' + out.masque_sni)
		: ((sm.masque_sni != null && trim('' + sm.masque_sni) != '') ? trim('' + sm.masque_sni)
			: (((proto == 'masque' || proto == 'masque-h2') && params && params.masque_sni != null) ? trim('' + params.masque_sni) : ''));
	if (msni != '')
		out.masque_sni = msni;

	out.ok = true;
	out.params = params;
	return out;
}

function do_warpscout_scan(job_ctx, params) {
	let ws = find_warpscout_bin();
	if (!ws.path)
		return { ok: false, error: 'warpscout_missing', message: 'Бинарник warpscout не установлен' };
	if (!fs.access(WARPSCOUT_ACCOUNT_PATH, 'r'))
		return { ok: false, error: 'account_missing', message: 'Сначала зарегистрируйте WARP-аккаунт' };

	let proto = lc(trim('' + (params.proto || 'wg')));
	if (proto != 'wg' && proto != 'awg' && proto != 'awg31' && proto != 'masque' && proto != 'masque-h2')
		return { ok: false, error: 'invalid_proto', message: 'Неподдерживаемый протокол: ' + proto };

	let is_masque = (proto == 'masque' || proto == 'masque-h2');
	let mem_info = build_low_ram_prefix();
	let raw_jt = (params.tunnel_jobs != null && int(params.tunnel_jobs) > 0) ? int(params.tunnel_jobs) : ((params.jt != null && int(params.jt) > 0) ? int(params.jt) : 0);
	let jt = (raw_jt > 0) ? raw_jt : (mem_info.low_ram ? 3 : 0);

	let argv = [ws.path, 'scan', '-a', WARPSCOUT_ACCOUNT_PATH, '-no-report', '-stream-json', '-p', proto];
	let sample_n = (params.sample != null && int(params.sample) > 0) ? int(params.sample) : ((params.samples != null && int(params.samples) > 0) ? int(params.samples) : 0);
	if (parse_bool(params.full, false))
		push(argv, '-f');
	else if (sample_n > 0) {
		push(argv, '-n');
		push(argv, '' + sample_n);
	}

	let use_tun_ping = parse_bool(params.tun_ping, false);
	let ping_tgt = (params.ping_target != null && trim('' + params.ping_target) != '' && is_safe_arg_token('' + params.ping_target)) ? trim('' + params.ping_target) : '';
	let tp_cnt = (params.tun_ping_count != null && int(params.tun_ping_count) > 0) ? int(params.tun_ping_count) : (use_tun_ping ? 5 : 0);
	if (use_tun_ping || ping_tgt != '' || tp_cnt > 0)
		push(argv, '-P');
	if (ping_tgt != '') { push(argv, '-ping-target'); push(argv, ping_tgt); }
	if (tp_cnt > 0) { push(argv, '-tun-ping-count'); push(argv, '' + tp_cnt); }

	if (parse_bool(params.speed, false))
		push(argv, '-speed');
	if (params.best_by == 'speed' || params.best_by == 'ping') {
		push(argv, '-best-by');
		push(argv, params.best_by);
	}
	if (params.port != null && int(params.port) > 0) {
		push(argv, '-port');
		push(argv, '' + int(params.port));
	}
	if (params.sweep_ports == 'open' || params.sweep_ports == 'all') {
		push(argv, '-sweep-ports');
		push(argv, params.sweep_ports);
	}
	if (params.target && is_safe_arg_token('' + params.target)) {
		push(argv, '-target');
		push(argv, trim('' + params.target));
	}
	if (parse_bool(params.ipv6, false))
		push(argv, '-6');
	if (params.timeout != null && int(params.timeout) > 0) {
		push(argv, '-t');
		push(argv, '' + int(params.timeout));
	}
	if (jt > 0) {
		push(argv, '-jt');
		push(argv, '' + jt);
	}
	let scan_iface = (params.iface != null && trim('' + params.iface) != '') ? trim('' + params.iface) : trim('' + (params['interface'] || ''));
	if (scan_iface != '' && is_safe_arg_token(scan_iface)) {
		push(argv, '-I');
		push(argv, scan_iface);
	}

	let needs_awg = (proto == 'awg' || proto == 'awg31' || (params.through && (params.inner_proto == 'awg' || params.inner_proto == 'awg31')));
	if (needs_awg)
		append_awg_flags(argv, merge_awg_params(params), (proto == 'awg31' || params.inner_proto == 'awg31'));

	if (is_masque) {
		if (params.masque_sni && is_safe_arg_token('' + params.masque_sni)) {
			push(argv, '-masque-sni');
			push(argv, trim('' + params.masque_sni));
		}
		if (params.masque_attempts != null && int(params.masque_attempts) > 0) {
			push(argv, '-masque-attempts');
			push(argv, '' + int(params.masque_attempts));
		}
		// Never pass -node/-country/-exclude-node/-exclude-country for MASQUE (warpscout rejects them)
	} else {
		if (params.node && is_safe_arg_token('' + params.node)) { push(argv, '-node'); push(argv, trim('' + params.node)); }
		if (params.country && is_safe_arg_token('' + params.country)) { push(argv, '-country'); push(argv, trim('' + params.country)); }
		if (params.exclude_node && is_safe_arg_token('' + params.exclude_node)) { push(argv, '-exclude-node'); push(argv, trim('' + params.exclude_node)); }
		if (params.exclude_country && is_safe_arg_token('' + params.exclude_country)) { push(argv, '-exclude-country'); push(argv, trim('' + params.exclude_country)); }
	}

	if (params.through && is_safe_arg_token('' + params.through)) {
		push(argv, '-through');
		push(argv, trim('' + params.through));
		if (params.inner_proto == 'wg' || params.inner_proto == 'awg' || params.inner_proto == 'awg31') {
			push(argv, '-inner-proto');
			push(argv, params.inner_proto);
		}
	}

	let err_path = VPN_JOBS_DIR + '/' + job_ctx.job_id + '.err';
	job_ctx.update('Запуск сканирования WARP (' + proto + ')...', 2, 'ports');
	let done_result = null;
	let seen_meta = {
		awg: null,
		jc: 0,
		jmin: 0,
		jmax: 0,
		i1: '',
		command: '',
		masque_sni: is_masque ? trim('' + (params.masque_sni || '')) : ''
	};

	let res = spawn_warpscout_streaming(job_ctx, argv, false, err_path, function(line) {
		let cl = trim(line);
		if (cl == '')
			return;
		let ev = null;
		try { ev = json(cl); } catch (e) { ev = null; }
		if (type(ev) != 'object') {
			append_log_tail(job_ctx.state.log_tail, cl, 50);
			job_ctx.flush(true);
			return;
		}
		if (type(ev.awg) == 'object')
			seen_meta.awg = ev.awg;
		if (ev.i1 != null && trim('' + ev.i1) != '')
			seen_meta.i1 = trim('' + ev.i1);
		if (ev.jc != null && int(ev.jc) > 0) seen_meta.jc = int(ev.jc);
		if (ev.jmin != null && int(ev.jmin) > 0) seen_meta.jmin = int(ev.jmin);
		if (ev.jmax != null && int(ev.jmax) > 0) seen_meta.jmax = int(ev.jmax);
		if (ev.command != null && trim('' + ev.command) != '')
			seen_meta.command = trim('' + ev.command);
		if (ev.masque_sni != null && trim('' + ev.masque_sni) != '')
			seen_meta.masque_sni = trim('' + ev.masque_sni);

		if (ev.event == 'progress') {
			let ph = trim('' + (ev.phase || 'scan'));
			let dn = int(ev.done || 0);
			let tot = int(ev.total || 0);
			job_ctx.state.phase = ph;
			job_ctx.state.done = dn;
			job_ctx.state.total = tot;
			job_ctx.state.progress = (tot > 0) ? int((dn * 100) / tot) : 0;
			let ph_label = (ph == 'ports') ? 'Проверка портов' : ((ph == 'speed') ? 'Тест скорости' : 'Проверка туннелей');
			job_ctx.state.step = ph_label + ': ' + dn + '/' + tot;
			job_ctx.flush(true);
		} else if (ev.event == 'endpoint' && type(ev.endpoint) == 'object') {
			let ep = ev.endpoint;
			if (type(ep.awg) == 'object')
				seen_meta.awg = ep.awg;
			if (ep.i1 != null && trim('' + ep.i1) != '')
				seen_meta.i1 = trim('' + ep.i1);
			if (ep.jc != null && int(ep.jc) > 0) seen_meta.jc = int(ep.jc);
			if (ep.jmin != null && int(ep.jmin) > 0) seen_meta.jmin = int(ep.jmin);
			if (ep.jmax != null && int(ep.jmax) > 0) seen_meta.jmax = int(ep.jmax);
			if (ep.masque_sni != null && trim('' + ep.masque_sni) != '')
				seen_meta.masque_sni = trim('' + ep.masque_sni);
			if (length(job_ctx.state.endpoints) < 500)
				push(job_ctx.state.endpoints, ep);
			job_ctx.flush(true);
		} else if (ev.event == 'error') {
			append_log_tail(job_ctx.state.log_tail, 'WARN: ' + (ev.error || ''), 50);
			job_ctx.flush(true);
		} else if (ev.event == 'done' && type(ev.result) == 'object') {
			done_result = ev.result;
		}
	});

	let err_txt = '';
	try { err_txt = strip_ansi(fs.readfile(err_path) || ''); } catch (e) { err_txt = ''; }
	try { fs.unlink(err_path); } catch (e) {}
	if (err_txt != '') {
		let elines = split(err_txt, '\n');
		for (let i = 0; i < length(elines); i++)
			append_log_tail(job_ctx.state.log_tail, elines[i], 50);
	}

	let was_cancelled = job_ctx.force_cancelled || fs.access(job_ctx.cancel_flag_path, 'r');
	if (was_cancelled) {
		job_ctx.force_cancelled = true;
		return normalize_scan_result(done_result, job_ctx.state.endpoints, proto, params, seen_meta);
	}

	let tail = (length(job_ctx.state.log_tail) > 0) ? job_ctx.state.log_tail[length(job_ctx.state.log_tail) - 1] : '';
	if (done_result == null) {
		return {
			ok: false,
			error: 'scan_failed',
			message: (tail != '') ? tail : ('Сканирование завершилось с ошибкой (код ' + res.rc + ')')
		};
	}

	let out = normalize_scan_result(done_result, job_ctx.state.endpoints, proto, params, seen_meta);
	if (res.rc != 0 && tail != '')
		out.warning = tail;
	return out;
}

function is_tcp_port_used(port) {
	let hex_p = sprintf('%04X', port);
	let raw = fs.readfile('/proc/net/tcp');
	if (!raw)
		return false;
	let lines = split(raw, '\n');
	for (let i = 1; i < length(lines); i++) {
		let l = trim(lines[i]);
		if (l == '') continue;
		let cols = split(l, /[ \t]+/);
		if (length(cols) < 4) continue;
		let la = cols[1];
		let col = index(la, ':');
		if (col >= 0 && uc(substr(la, col + 1)) == hex_p)
			return true;
	}
	return false;
}

function is_tcp_localhost_listening(port) {
	let needle = '0100007F:' + sprintf('%04X', port);
	let raw = fs.readfile('/proc/net/tcp');
	if (!raw)
		return false;
	let lines = split(raw, '\n');
	for (let i = 1; i < length(lines); i++) {
		let l = trim(lines[i]);
		if (l == '') continue;
		let cols = split(l, /[ \t]+/);
		if (length(cols) >= 4 && uc(cols[1]) == needle && uc(cols[3]) == '0A')
			return true;
	}
	return false;
}

function pick_free_socks_port() {
	for (let p = 18080; p <= 18180; p++) {
		if (!is_tcp_port_used(p))
			return p;
	}
	return 18080;
}

function cleanup_socks_proc(socks_pid, pidfile, errfile) {
	if (socks_pid > 1 && fs.access('/proc/' + socks_pid, 'r')) {
		system(['kill', '-TERM', '' + socks_pid]);
		for (let i = 0; i < 6 && fs.access('/proc/' + socks_pid, 'r'); i++)
			sleep_ms(100);
		if (fs.access('/proc/' + socks_pid, 'r'))
			system(['kill', '-KILL', '' + socks_pid]);
	}
	try { fs.unlink(pidfile); } catch (e) {}
	try { fs.unlink(errfile); } catch (e) {}
}

function do_warpscout_probe(job_ctx, params) {
	let ws = find_warpscout_bin();
	if (!ws.path)
		return { ok: false, error: 'warpscout_missing', message: 'Бинарник warpscout не установлен' };
	if (!fs.access(WARPSCOUT_ACCOUNT_PATH, 'r'))
		return { ok: false, error: 'account_missing', message: 'Сначала зарегистрируйте WARP-аккаунт' };

	let endpoint = trim('' + (params.endpoint || ''));
	if (endpoint == '' || !is_safe_arg_token(endpoint))
		return { ok: false, error: 'invalid_endpoint', message: 'Укажите корректный endpoint' };

	let proto = lc(trim('' + (params.proto || 'wg')));
	if (proto != 'wg' && proto != 'awg' && proto != 'awg31' && proto != 'masque' && proto != 'masque-h2')
		proto = 'wg';

	let raw_check_url = (type(params.check_url) == 'string' && trim(params.check_url) != '') ? trim(params.check_url) : ((type(params.url) == 'string') ? trim(params.url) : '');
	let check_url = raw_check_url;
	if (check_url != '') {
		if (match(check_url, /^https?:\/\/[^ \t\r\n]+$/) == null || is_ssrf_blocked(check_url))
			return { ok: false, error: 'invalid_check_url', message: 'Некорректный или запрещённый check_url' };
	}

	let curl_bin = find_bin(['/usr/bin/curl', '/bin/curl', '/opt/bin/curl']);
	if (!curl_bin)
		return { ok: false, error: 'curl_missing', message: 'Утилита curl не установлена' };

	let port = pick_free_socks_port();
	let pidfile = VPN_JOBS_DIR + '/' + job_ctx.job_id + '.socks.pid';
	let errfile = VPN_JOBS_DIR + '/' + job_ctx.job_id + '.socks.err';
	try { fs.unlink(pidfile); } catch (e) {}
	try { fs.unlink(errfile); } catch (e) {}

	let argv = [ws.path, 'socks', '-a', WARPSCOUT_ACCOUNT_PATH, '-e', endpoint, '-l', '127.0.0.1', '-P', '' + port, '-p', proto];
	if (params.timeout != null && int(params.timeout) > 0) { push(argv, '-t'); push(argv, '' + int(params.timeout)); }
	if (params.iface && is_safe_arg_token('' + params.iface)) { push(argv, '-I'); push(argv, trim('' + params.iface)); }
	if (params.through && is_safe_arg_token('' + params.through)) {
		push(argv, '-through');
		push(argv, trim('' + params.through));
		if (params.inner_proto == 'wg' || params.inner_proto == 'awg' || params.inner_proto == 'awg31') {
			push(argv, '-inner-proto');
			push(argv, params.inner_proto);
		}
	}
	if (proto == 'awg' || proto == 'awg31') {
		let awg_merged = {};
		if (type(params.awg) == 'object') {
			let ks = keys(params.awg);
			for (let i = 0; i < length(ks); i++) awg_merged[ks[i]] = params.awg[ks[i]];
		}
		if (type(params.awg31) == 'object') {
			let ks = keys(params.awg31);
			for (let i = 0; i < length(ks); i++) awg_merged[ks[i]] = params.awg31[ks[i]];
		}
		append_awg_flags(argv, awg_merged, (proto == 'awg31'));
	}
	if ((proto == 'masque' || proto == 'masque-h2') && params.masque_sni && is_safe_arg_token('' + params.masque_sni)) {
		push(argv, '-masque-sni');
		push(argv, trim('' + params.masque_sni));
	}

	let mem_info = build_low_ram_prefix();
	let quoted_args = [];
	for (let i = 0; i < length(argv); i++)
		push(quoted_args, sh_single_quote(argv[i]));
	let launch_cmd = 'echo "$$" > ' + sh_single_quote(pidfile) + '; ' + mem_info.env_export + 'exec ' + join(' ', quoted_args) +
		' >/dev/null 2>' + sh_single_quote(errfile);

	job_ctx.update('Поднятие временного SOCKS5-туннеля к ' + endpoint + '...', 20, 'socks');
	system(['sh', '-c', 'sh -c ' + sh_single_quote(launch_cmd) + ' &']);

	let socks_pid = 0;
	for (let i = 0; i < 20; i++) {
		let ps = read_trimmed(pidfile);
		if (ps && match(ps, /^[0-9]+$/)) {
			socks_pid = int(ps);
			break;
		}
		sleep_ms(100);
	}
	if (socks_pid > 0)
		job_ctx.set_child_pid(socks_pid);

	let out_obj = {
		ok: false,
		endpoint: endpoint,
		exit_ip: '',
		country: '',
		city: '',
		asn_org: '',
		check_url_status: 0,
		check_url_ms: 0,
		error: ''
	};

	let caught = null;
	try {
		let ready = false;
		for (let i = 0; i < 40; i++) {
			if (is_tcp_localhost_listening(port)) {
				ready = true;
				break;
			}
			if (socks_pid > 0 && !fs.access('/proc/' + socks_pid, 'r'))
				break;
			sleep_ms(250);
		}
		if (!ready) {
			let serr = strip_ansi(fs.readfile(errfile) || '');
			out_obj.error = (serr != '') ? serr : 'Временный SOCKS5-туннель не запустился за 10 секунд';
		} else {
			job_ctx.update('Проверка выхода (ifconfig.co)...', 65, 'probe');
			let proxy_url = 'socks5h://127.0.0.1:' + port;
			let geo_raw = run_cmd(sh_single_quote(curl_bin) + ' -x ' + sh_single_quote(proxy_url) +
				' -sS --max-time 10 ' + sh_single_quote('https://ifconfig.co/json') + ' 2>/dev/null') || '';
			let geo = parse_json_relaxed(geo_raw);
			if (type(geo) == 'object' && geo.ip) {
				out_obj.ok = true;
				out_obj.exit_ip = trim('' + geo.ip);
				out_obj.country = trim('' + (geo.country_iso || geo.country || ''));
				out_obj.city = trim('' + (geo.city || ''));
				out_obj.asn_org = trim('' + (geo.asn_org || geo.asn || ''));
			} else {
				out_obj.error = 'Не удалось получить внешний IP через ' + endpoint;
			}

			if (check_url != '') {
				job_ctx.update('Проверка URL ' + check_url + '...', 85, 'check_url');
				let p_url = fs.popen(sh_single_quote(curl_bin) + ' -x ' + sh_single_quote(proxy_url) +
					' -sS -o /dev/null --max-time 10 -w ' + sh_single_quote('%{http_code} %{time_total}') +
					' ' + sh_single_quote(check_url) + ' 2>/dev/null', 'r');
				let u_out = '';
				let u_rc = -1;
				if (p_url) {
					u_out = trim(p_url.read('all') || '');
					u_rc = p_url.close();
				}
				let up = split(u_out, /[ \t]+/);
				if (length(up) >= 1 && match(up[0], /^[0-9]+$/))
					out_obj.check_url_status = int(up[0]);
				if (length(up) >= 2 && match(up[1], /^[0-9]+(\.[0-9]+)?$/)) {
					let sp = split(up[1], '.');
					let wh = int(sp[0]);
					let fr = (length(sp) > 1) ? substr(sp[1] + '000', 0, 3) : '000';
					out_obj.check_url_ms = (wh * 1000) + int(fr);
				}
				if (u_rc == 0 && out_obj.check_url_status >= 200 && out_obj.check_url_status < 500)
					out_obj.ok = true;
			}
		}
	} catch (e) {
		caught = '' + e;
	}

	// Always kill warpscout socks process
	cleanup_socks_proc(socks_pid, pidfile, errfile);

	if (caught != null && out_obj.error == '')
		out_obj.error = caught;
	return out_obj;
}

function cmd_run_job(job_id, op, args_path) {
	if (!is_valid_job_id(job_id)) {
		print(sprintf('%J\n', { ok: false, error: 'invalid_job_id' }));
		return;
	}
	ensure_dir(VPN_RUN_DIR);
	ensure_dir(VPN_JOBS_DIR);
	prune_old_jobs();

	let params = {};
	if (args_path && args_path != '' && fs.access(args_path, 'r')) {
		let j = read_json_file(args_path);
		if (type(j) == 'object')
			params = j;
		try { fs.unlink(args_path); } catch (e) {}
	}

	let st_path = VPN_JOBS_DIR + '/' + job_id + '.json';
	let cancel_flag_path = VPN_JOBS_DIR + '/' + job_id + '.cancel';
	try { fs.unlink(cancel_flag_path); } catch (e) {}

	let pid = self_pid();
	let started = time();
	let state_obj = {
		ok: true,
		job_id: job_id,
		op: op,
		state: 'running',
		pid: pid,
		child_pid: 0,
		phase: 'start',
		done: 0,
		total: 0,
		progress: 0,
		step: 'Запуск задачи...',
		log_tail: [],
		endpoints: [],
		result: null,
		error: null,
		started_at: started,
		updated_at: started
	};

	let last_flush_ms = 0;
	let flush_state = function(throttled) {
		let nms = now_ms();
		if (throttled && last_flush_ms > 0 && (nms - last_flush_ms) < 400)
			return;
		last_flush_ms = nms;
		state_obj.updated_at = time();
		write_json_atomic(st_path, state_obj);
	};

	let job_ctx = {
		job_id: job_id,
		cancel_flag_path: cancel_flag_path,
		force_cancelled: false,
		state: state_obj,
		flush: flush_state,
		update: function(step_msg, pct, phase) {
			if (step_msg != null) state_obj.step = step_msg;
			if (pct != null) state_obj.progress = int(pct);
			if (phase != null) state_obj.phase = phase;
			flush_state(false);
		},
		set_child_pid: function(cpid) {
			state_obj.child_pid = int(cpid || 0);
			flush_state(false);
		}
	};

	flush_state(false);

	try {
		if (type(signal) == 'function') {
			let handle_cancel_sig = function(sig_name) {
				job_ctx.force_cancelled = true;
				try { fs.writefile(cancel_flag_path, sig_name + '\n'); } catch (e) {}
				let cpid = int(state_obj.child_pid || 0);
				if (cpid > 1 && fs.access('/proc/' + cpid, 'r'))
					system(['kill', '-' + sig_name, '' + cpid]);
			};
			signal('SIGINT', function() { handle_cancel_sig('INT'); });
			signal('SIGTERM', function() { handle_cancel_sig('TERM'); });
		}
	} catch (e) {}

	let res = null;
	try {
		if (op == 'warpscout-install')
			res = do_warpscout_install(job_ctx, params);
		else if (op == 'warpscout-register')
			res = do_warpscout_register(job_ctx, params);
		else if (op == 'warpscout-find-junk')
			res = do_warpscout_find_junk(job_ctx, params);
		else if (op == 'warpscout-find-sni')
			res = do_warpscout_find_sni(job_ctx, params);
		else if (op == 'warpscout-scan')
			res = do_warpscout_scan(job_ctx, params);
		else if (op == 'warpscout-probe')
			res = do_warpscout_probe(job_ctx, params);
		else
			res = { ok: false, error: 'unsupported_op', message: 'Неподдерживаемая операция: ' + op };
	} catch (e) {
		res = { ok: false, error: 'worker_exception', message: '' + e };
	}

	let was_cancelled = job_ctx.force_cancelled || fs.access(cancel_flag_path, 'r');
	try { fs.unlink(cancel_flag_path); } catch (e) {}

	let ok_res = (type(res) == 'object' && res.ok !== false);
	if (was_cancelled) {
		state_obj.ok = true;
		state_obj.state = 'cancelled';
		state_obj.phase = 'cancelled';
		state_obj.step = 'Операция остановлена пользователем';
		state_obj.result = res;
		state_obj.error = null;
	} else if (ok_res) {
		state_obj.ok = true;
		state_obj.state = 'done';
		state_obj.phase = 'done';
		state_obj.progress = 100;
		state_obj.step = 'Готово';
		state_obj.result = res;
		state_obj.error = null;
	} else {
		state_obj.ok = false;
		state_obj.state = 'error';
		state_obj.phase = 'error';
		state_obj.error = (type(res) == 'object' && (res.message || res.error)) ? (res.message || res.error) : 'error';
		state_obj.step = 'Ошибка: ' + state_obj.error;
		state_obj.result = res;
	}
	flush_state(false);
	print(sprintf('%J\n', state_obj));
}

let argv = (type(ARGV) == 'array') ? ARGV : [];
let sub = argv[0] || '';
if (sub == 'run-job') {
	cmd_run_job(argv[1] || '', argv[2] || '', argv[3] || '');
} else {
	print(sprintf('%J\n', { ok: false, error: 'usage: observatory_vpn_worker.uc run-job <job_id> <op> <args_path>' }));
	exit(1);
}
