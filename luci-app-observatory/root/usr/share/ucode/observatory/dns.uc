'use strict';

import * as fs from 'fs';
import * as uci from 'uci';
import { DNS_PROBE_CACHE_TTL_SEC, MAX_CNAME_MAP, MAX_DNS_HISTORY, MAX_IP_DNS_MAP, S } from 'observatory.state';
import { find_bin, get_active_dnsmasq_conf_dirs, is_fake_ip_addr, is_loopback_ip, is_self_ip, is_valid_ip, is_valid_ipv4, normalize_ip, now_ms, parse_float_2, read_small_conf, round2, run_cmd, strip_dot } from 'observatory.common';
function file_has_log_queries(path) {
	let raw = read_small_conf(path);
	if (!raw) return false;
	let lines = split(raw, '\n');
	for (let i = 0; i < length(lines); i++) {
		let line = trim(lines[i]);
		if (line == '' || substr(line, 0, 1) == '#')
			continue;
		if (match(line, /^log-queries(=|$|[ \t])/))
			return true;
	}
	return false;
}

function file_get_log_facility(path) {
	let raw = read_small_conf(path);
	if (!raw) return null;
	let found = null;
	let lines = split(raw, '\n');
	for (let i = 0; i < length(lines); i++) {
		let line = trim(lines[i]);
		if (line == '' || substr(line, 0, 1) == '#')
			continue;
		let m = match(line, /^log-facility=([^ \t#]+)/);
		if (m && substr(m[1], 0, 1) == '/' && m[1] != '-')
			found = m[1];
	}
	return found;
}

function find_dnsmasq_log_file() {
	let now_s = time();
	if (S.cached_dns_log_ts > 0 && (now_s - S.cached_dns_log_ts) < 15) {
		if (!S.cached_dns_log_file || fs.access(S.cached_dns_log_file, 'r'))
			return S.cached_dns_log_file;
	}

	let found = null;
	let cur = uci.cursor();
	cur.foreach('dhcp', 'dnsmasq', function(s) {
		if (s.logfacility && substr('' + s.logfacility, 0, 1) == '/' && '' + s.logfacility != '-')
			found = '' + s.logfacility;
	});

	let var_etc = fs.lsdir('/var/etc');
	if (var_etc) {
		for (let i = 0; i < length(var_etc); i++) {
			let fn = var_etc[i];
			if (substr(fn, 0, 12) == 'dnsmasq.conf') {
				let lf = file_get_log_facility('/var/etc/' + fn);
				if (lf) found = lf;
			}
		}
	}

	let etc_lf = file_get_log_facility('/etc/dnsmasq.conf');
	if (etc_lf) found = etc_lf;

	let dirs = get_active_dnsmasq_conf_dirs(false);
	for (let i = 0; i < length(dirs); i++) {
		let d = dirs[i];
		let files = fs.lsdir(d);
		if (!files) continue;
		for (let j = 0; j < length(files); j++) {
			let fn = files[j];
			if (length(fn) > 5 && substr(fn, length(fn) - 5) == '.conf') {
				let lf = file_get_log_facility(d + '/' + fn);
				if (lf) found = lf;
			}
		}
	}

	S.cached_dns_log_file = found;
	S.cached_dns_log_ts = now_s;
	return found;
}

function is_dns_logging_enabled() {
	let cur = uci.cursor();
	let uci_on = false;
	cur.foreach('dhcp', 'dnsmasq', function(s) {
		let lq = s.logqueries;
		if (lq == '1' || lq == 1 || lq == true || lq == 'extra')
			uci_on = true;
	});
	if (uci_on)
		return true;

	let var_etc = fs.lsdir('/var/etc');
	if (var_etc) {
		for (let i = 0; i < length(var_etc); i++) {
			let fn = var_etc[i];
			if (substr(fn, 0, 12) == 'dnsmasq.conf' && file_has_log_queries('/var/etc/' + fn))
				return true;
		}
	}

	if (file_has_log_queries('/etc/dnsmasq.conf'))
		return true;

	let dirs = get_active_dnsmasq_conf_dirs(false);
	for (let i = 0; i < length(dirs); i++) {
		let d = dirs[i];
		if (file_has_log_queries(d + '/observatory_dns.conf'))
			return true;
		let files = fs.lsdir(d);
		if (!files) continue;
		for (let j = 0; j < length(files); j++) {
			let fn = files[j];
			if (length(fn) > 5 && substr(fn, length(fn) - 5) == '.conf' && file_has_log_queries(d + '/' + fn))
				return true;
		}
	}
	return false;
}

function is_local_noise_query(domain, status) {
	if (status == 'LOCAL')
		return true;
	if (!domain || type(domain) != 'string')
		return false;
	let d = lc(trim(domain));
	if (d == 'localhost' || d == 'localhost.localdomain')
		return true;
	if (length(d) > 10 && substr(d, length(d) - 10) == '.localhost')
		return true;
	if (length(d) > 22 && substr(d, length(d) - 22) == '.localhost.localdomain')
		return true;
	if (d == '127.in-addr.arpa' || match(d, /\.127\.in-addr\.arpa$/) != null)
		return true;
	if (match(d, /^1(\.0){31}\.ip6\.arpa$/) != null || match(d, /^0(\.0){31}\.ip6\.arpa$/) != null)
		return true;
	return false;
}

function prune_ip_dns_map() {
	let all_keys = keys(S.ip_dns_map);
	let total = length(all_keys);
	if (total <= MAX_IP_DNS_MAP)
		return;
	sort(all_keys, function(a, b) {
		return (S.ip_dns_map[a].ts || 0) - (S.ip_dns_map[b].ts || 0);
	});
	let to_remove = total - MAX_IP_DNS_MAP;
	for (let i = 0; i < to_remove; i++)
		delete S.ip_dns_map[all_keys[i]];
}

function prune_cname_map() {
	let ks = keys(S.cname_root_map);
	if (length(ks) <= MAX_CNAME_MAP)
		return;
	let to_del = length(ks) - MAX_CNAME_MAP;
	for (let i = 0; i < to_del; i++)
		delete S.cname_root_map[ks[i]];
}

function resolve_cname_root(dom) {
	let cur = strip_dot(dom);
	let hops = 0;
	while (cur && exists(S.cname_root_map, cur) && hops < 6) {
		let parent = S.cname_root_map[cur];
		if (!parent || parent == cur)
			break;
		cur = parent;
		hops++;
	}
	return cur;
}

function lookup_ip_dns(ip) {
	if (!ip) return null;
	let k = normalize_ip(ip);
	if (exists(S.ip_dns_map, k))
		return S.ip_dns_map[k];
	if (exists(S.ip_dns_map, ip))
		return S.ip_dns_map[ip];
	return null;
}

function record_ip_dns(ip, domain, cname, client_ip, qtype, ts) {
	if (!ip || ip == '0.0.0.0' || ip == '::' || ip == '<CNAME>' || ip == 'NXDOMAIN' || substr(ip, 0, 6) == 'NODATA')
		return;
	let nip_raw = trim(ip);
	if (!is_valid_ip(nip_raw))
		return;
	let dom = strip_dot(domain);
	let cn = cname ? strip_dot(cname) : null;
	if (!dom || dom == '')
		return;
	let key = normalize_ip(nip_raw);
	S.ip_dns_map[key] = {
		domain: dom,
		cname: cn,
		client_ip: client_ip,
		qtype: qtype,
		ts: ts
	};
}

function seed_static_hosts() {
	if (S.static_hosts_seeded)
		return;
	S.static_hosts_seeded = true;
	let now_t = time() - 3600;
	let host_files = ['/etc/hosts'];
	let tmp_hosts = fs.lsdir('/tmp/hosts');
	if (tmp_hosts) {
		for (let i = 0; i < length(tmp_hosts); i++) {
			let fn = tmp_hosts[i];
			if (fn != '.' && fn != '..')
				push(host_files, '/tmp/hosts/' + fn);
		}
	}
	for (let f = 0; f < length(host_files); f++) {
		let raw = read_small_conf(host_files[f]);
		if (!raw) continue;
		let lines = split(raw, '\n');
		for (let i = 0; i < length(lines); i++) {
			let line = trim(lines[i]);
			if (line == '' || substr(line, 0, 1) == '#')
				continue;
			let hp = index(line, '#');
			if (hp >= 0)
				line = trim(substr(line, 0, hp));
			let parts = split(line, /[ \t]+/);
			if (length(parts) >= 2 && is_valid_ip(parts[0])) {
				let ip = parts[0];
				if (ip == '127.0.0.1' || ip == '::1' || ip == '0.0.0.0' || ip == '::')
					continue;
				if (!lookup_ip_dns(ip))
					record_ip_dns(ip, parts[1], null, null, 'HOST', now_t);
			}
		}
	}
}

function read_dns_log_lines(deep_seed) {
	let max_bytes = deep_seed ? 524288 : 98304;
	let max_lines = deep_seed ? 4500 : 750;
	let log_file = find_dnsmasq_log_file();
	if (log_file && fs.access(log_file, 'r')) {
		let st = fs.stat(log_file);
		if (st && st.type == 'file') {
			if (st.size == 0)
				return [];
			let f = fs.open(log_file, 'r');
			if (f) {
				let offset = 0;
				if (st.size > max_bytes) {
					offset = st.size - max_bytes;
					f.seek(offset, 0);
				}
				let content = f.read('all');
				f.close();
				if (content) {
					let all = split(content, '\n');
					if (offset > 0 && length(all) > 1)
						all = slice(all, 1);
					if (length(all) > max_lines)
						all = slice(all, length(all) - max_lines);
					return all;
				}
			}
		}
	}

	let logread_bin = find_bin(['/sbin/logread', '/usr/sbin/logread', '/bin/logread', '/usr/bin/logread']);
	if (!logread_bin)
		return null;
	let lr_limit = deep_seed ? '1500' : '500';
	let raw = run_cmd(logread_bin + ' -l ' + lr_limit + ' 2>/dev/null');
	if (!raw)
		return null;
	return split(raw, '\n');
}

function hms_to_sec(str) {
	if (!str || str == '')
		return null;
	let m = match(str, /^([0-9]{2}):([0-9]{2}):([0-9]{2})$/);
	if (!m)
		return null;
	return int(m[1]) * 3600 + int(m[2]) * 60 + int(m[3]);
}

function parse_dns_logs() {
	seed_static_hosts();
	let deep_seed = (S.last_dns_watermark == '');
	let lines = read_dns_log_lines(deep_seed);
	if (!lines || length(lines) == 0)
		return;

	let start_idx = 0;
	if (!deep_seed) {
		let matched = false;
		if (S.last_dns_watermark_prev != '') {
			for (let i = length(lines) - 1; i >= 1; i--) {
				if (trim(lines[i]) != S.last_dns_watermark)
					continue;
				for (let j = i - 1; j >= 0; j--) {
					let prev_l = trim(lines[j]);
					if (prev_l == '')
						continue;
					if (prev_l == S.last_dns_watermark_prev) {
						start_idx = i + 1;
						matched = true;
					}
					break;
				}
				if (matched)
					break;
			}
		}
		if (!matched && S.last_dns_watermark_prev == '') {
			for (let i = length(lines) - 1; i >= 0; i--) {
				if (trim(lines[i]) == S.last_dns_watermark) {
					start_idx = i + 1;
					matched = true;
					break;
				}
			}
		}
		// Rotation/truncation fallback: if watermark not found, start_idx remains 0
	}

	let prev_non_empty = '';
	let last_non_empty = '';
	let current_ts = time();
	let lt_now = localtime(current_ts);
	let now_sec = lt_now ? (lt_now.hour * 3600 + lt_now.min * 60 + lt_now.sec) : null;
	let pending_by_domain = {};

	for (let i = start_idx; i < length(lines); i++) {
		let line = trim(lines[i]);
		if (line == '')
			continue;
		if (last_non_empty != '')
			prev_non_empty = last_non_empty;
		last_non_empty = line;

		let dm = match(line, /^(.*[ \t]+)?dnsmasq(\[[0-9]+\])?:[ \t]+(.*)$/);
		if (!dm)
			continue;

		let prefix = dm[1] || '';
		let body = dm[3];

		let time_str = '';
		let tm = match(prefix, /([0-9]{2}:[0-9]{2}:[0-9]{2})(\.([0-9]{1,6}))?/);
		if (tm)
			time_str = tm[1];
		let line_has_subsec = !!(tm && tm[3] && tm[3] != '');
		let subsec_ms = line_has_subsec ? int(substr(tm[3] + '000', 0, 3)) : 0;
		let line_sec = hms_to_sec(time_str);
		let line_ms = (line_sec != null) ? (line_sec * 1000 + subsec_ms) : null;
		let entry_ts = current_ts;
		if (line_sec != null && now_sec != null) {
			let delta = now_sec - line_sec;
			if (delta < -60) delta += 86400;
			if (delta < 0) delta = 0;
			entry_ts = current_ts - delta;
		}
		if (time_str == '' && lt_now)
			time_str = sprintf('%02d:%02d:%02d', lt_now.hour, lt_now.min, lt_now.sec);

		// Check if log-queries=extra format: "<serial> <client_ip>/<port> <rest>"
		let serial = null;
		let extra_client = null;
		let em = match(body, /^([0-9]+)[ \t]+([^ \t\/]+)\/[0-9]+[ \t]+(.*)$/);
		if (em) {
			serial = em[1];
			extra_client = em[2];
			body = em[3];
		}

		// 1) query[TYPE] <domain> from <client_ip>
		let qm = match(body, /^query\[([^\]]+)\][ \t]+([^ \t]+)[ \t]+from[ \t]+([^ \t]+)$/);
		if (qm) {
			let qtype = qm[1];
			let domain = strip_dot(qm[2]);
			let client_ip = extra_client || qm[3];
			S.dns_seq_counter++;
			let entry = {
				id: S.dns_seq_counter,
				serial: serial,
				ts: entry_ts,
				last_fwd_ts: null,
				time_str: time_str,
				query_sec: line_sec,
				query_ms: line_ms,
				query_has_subsec: line_has_subsec,
				duration_ms: null,
				duration_precise: false,
				duration_coarse: false,
				client_ip: client_ip,
				qtype: qtype,
				domain: domain,
				status: 'PENDING',
				answers: [],
				cname_chain: [],
				upstream: null
			};
			push(S.dns_history, entry);
			if (length(S.dns_history) > MAX_DNS_HISTORY)
				S.dns_history = slice(S.dns_history, length(S.dns_history) - MAX_DNS_HISTORY);

			if (serial)
				S.dns_pending_by_serial[serial] = entry;
			pending_by_domain[domain] = entry;
			continue;
		}

		let find_entry = function(dom) {
			if (serial && exists(S.dns_pending_by_serial, serial))
				return S.dns_pending_by_serial[serial];
			let d = strip_dot(dom);
			let root = resolve_cname_root(d);
			if (exists(pending_by_domain, root))
				return pending_by_domain[root];
			if (exists(pending_by_domain, d))
				return pending_by_domain[d];
			for (let j = length(S.dns_history) - 1; j >= 0 && j >= length(S.dns_history) - 40; j--) {
				if (S.dns_history[j].domain == root || S.dns_history[j].domain == d)
					return S.dns_history[j];
			}
			return null;
		};

		// 2) forwarded <domain> to <upstream>
		let fm = match(body, /^forwarded[ \t]+([^ \t]+)[ \t]+to[ \t]+([^ \t]+)/);
		if (fm) {
			let e = find_entry(fm[1]);
			if (e) {
				e.was_forwarded = true;
				e.upstream = fm[2];
				if (type(e.upstreams) != 'array')
					e.upstreams = [];
				if (index(e.upstreams, fm[2]) < 0 && length(e.upstreams) < 8)
					push(e.upstreams, fm[2]);
				e.last_fwd_ts = entry_ts;
				if (e.status == 'PENDING' || e.status == 'TIMEOUT')
					e.status = 'FORWARDED';
			} else {
				let dom_clean = strip_dot(fm[1]);
				S.dns_seq_counter++;
				let syn = {
					id: S.dns_seq_counter,
					serial: serial,
					ts: entry_ts,
					last_fwd_ts: entry_ts,
					time_str: time_str,
					query_sec: line_sec,
					query_ms: line_ms,
					query_has_subsec: line_has_subsec,
					duration_ms: null,
					duration_precise: false,
					duration_coarse: false,
					client_ip: extra_client || '127.0.0.1',
					qtype: 'FWD',
					domain: dom_clean,
					status: 'FORWARDED',
					answers: [],
					cname_chain: [],
					upstream: fm[2],
					upstreams: [fm[2]],
					was_forwarded: true,
					is_synthetic_forward: true
				};
				push(S.dns_history, syn);
				if (length(S.dns_history) > MAX_DNS_HISTORY)
					S.dns_history = slice(S.dns_history, length(S.dns_history) - MAX_DNS_HISTORY);
				if (serial)
					S.dns_pending_by_serial[serial] = syn;
				pending_by_domain[dom_clean] = syn;
			}
			continue;
		}

		// 3) cached[-stale] <domain> is <answer>
		let cm = match(body, /^cached(-stale)?[ \t]+([^ \t]+)[ \t]+is[ \t]+([^ \t]+)/);
		if (cm) {
			let dom = strip_dot(cm[2]);
			let ans = strip_dot(cm[3]);
			let ans_uc = uc(ans);
			let e = find_entry(dom);
			if (ans == '<CNAME>') {
				if (e && e.status == 'PENDING')
					e.status = 'CACHED';
				if (e && e.duration_ms == null)
					e.duration_ms = 0;
				continue;
			}
			if (e) {
				if (e.duration_ms == null)
					e.duration_ms = 0;
				if (!e.upstream)
					e.upstream = 'Local Cache';
				if (ans == '0.0.0.0' || ans == '::') {
					e.status = 'BLOCKED';
					if (index(e.answers, ans) < 0)
						push(e.answers, ans);
				} else if (substr(ans_uc, 0, 8) == 'NXDOMAIN') {
					e.status = 'NXDOMAIN';
				} else if (substr(ans_uc, 0, 6) == 'NODATA') {
					if (e.status == 'PENDING' || e.status == 'FORWARDED' || e.status == 'TIMEOUT')
						e.status = 'NODATA';
				} else if (substr(ans_uc, 0, 8) == 'SERVFAIL') {
					e.status = 'SERVFAIL';
				} else if (substr(ans_uc, 0, 7) == 'REFUSED') {
					e.status = 'REFUSED';
				} else if (is_valid_ip(ans)) {
					e.status = 'CACHED';
					if (index(e.answers, ans) < 0)
						push(e.answers, ans);
					record_ip_dns(ans, e.domain, (e.domain != dom ? dom : null), e.client_ip, e.qtype, entry_ts);
				} else if (substr(ans, 0, 1) == '<') {
					e.status = 'CACHED';
				} else if (ans != '#') {
					e.status = 'CACHED';
					if (e.qtype == 'PTR' || e.qtype == 'SRV' || e.qtype == 'MX' || e.qtype == 'NS') {
						if (index(e.answers, ans) < 0)
							push(e.answers, ans);
					} else {
						if (index(e.cname_chain, ans) < 0)
							push(e.cname_chain, ans);
						S.cname_root_map[ans] = e.domain;
					}
				}
			} else if (is_valid_ip(ans)) {
				let root = resolve_cname_root(dom);
				record_ip_dns(ans, root, (root != dom ? dom : null), extra_client, 'A', entry_ts);
			} else if (substr(ans, 0, 1) != '<' && substr(ans_uc, 0, 8) != 'NXDOMAIN' && substr(ans_uc, 0, 6) != 'NODATA' && substr(ans_uc, 0, 8) != 'SERVFAIL' && substr(ans_uc, 0, 7) != 'REFUSED' && ans != '#') {
				S.cname_root_map[ans] = resolve_cname_root(dom);
			}
			continue;
		}

		// 4) reply <domain> is <answer>
		let rm = match(body, /^reply[ \t]+([^ \t]+)[ \t]+is[ \t]+([^ \t]+)/);
		if (rm) {
			let dom = strip_dot(rm[1]);
			let ans = strip_dot(rm[2]);
			let ans_uc = uc(ans);
			let e = find_entry(dom);
			if (!e && dom == 'error' && (substr(ans_uc, 0, 8) == 'SERVFAIL' || substr(ans_uc, 0, 7) == 'REFUSED')) {
				for (let j = length(S.dns_history) - 1; j >= 0 && j >= length(S.dns_history) - 20; j--) {
					let cand = S.dns_history[j];
					if ((cand.status == 'FORWARDED' || cand.status == 'PENDING') && (entry_ts - cand.ts) <= 5) {
						e = cand;
						break;
					}
				}
			}
			if (e && e.duration_ms == null && e.query_sec != null && line_sec != null) {
				if (e.query_has_subsec && line_has_subsec && e.query_ms != null && line_ms != null) {
					let dms = line_ms - e.query_ms;
					if (dms < 0) dms += 86400000;
					if (dms >= 0 && dms <= 30000) {
						e.duration_ms = dms;
						e.duration_precise = true;
					}
				} else {
					let ds = line_sec - e.query_sec;
					if (ds < 0) ds += 86400;
					// Ignore ds == 0..1 on 1-second syslog resolution to avoid false 1000ms spikes across second boundaries
					if (ds >= 2 && ds <= 30) {
						e.duration_ms = ds * 1000;
						e.duration_coarse = true;
					}
				}
			}
			if (ans == '<CNAME>')
				continue;
			if (e) {
				if (ans == '0.0.0.0' || ans == '::') {
					e.status = 'BLOCKED';
					if (index(e.answers, ans) < 0)
						push(e.answers, ans);
				} else if (substr(ans_uc, 0, 8) == 'NXDOMAIN') {
					e.status = 'NXDOMAIN';
				} else if (substr(ans_uc, 0, 6) == 'NODATA') {
					if (length(e.answers) == 0)
						e.status = 'NODATA';
				} else if (substr(ans_uc, 0, 8) == 'SERVFAIL') {
					e.status = 'SERVFAIL';
				} else if (substr(ans_uc, 0, 7) == 'REFUSED') {
					e.status = 'REFUSED';
				} else if (is_valid_ip(ans)) {
					e.status = 'RESOLVED';
					if (index(e.answers, ans) < 0)
						push(e.answers, ans);
					record_ip_dns(ans, e.domain, (e.domain != dom ? dom : null), e.client_ip, e.qtype, entry_ts);
				} else if (substr(ans, 0, 1) == '<') {
					e.status = 'RESOLVED';
				} else if (ans != '#') {
					if (e.qtype == 'PTR' || e.qtype == 'SRV' || e.qtype == 'MX' || e.qtype == 'NS') {
						e.status = 'RESOLVED';
						if (index(e.answers, ans) < 0)
							push(e.answers, ans);
					} else {
						if (index(e.cname_chain, ans) < 0)
							push(e.cname_chain, ans);
						S.cname_root_map[ans] = e.domain;
					}
				}
			} else if (is_valid_ip(ans)) {
				let root = resolve_cname_root(dom);
				record_ip_dns(ans, root, (root != dom ? dom : null), extra_client, 'A', entry_ts);
			} else if (substr(ans, 0, 1) != '<' && substr(ans_uc, 0, 8) != 'NXDOMAIN' && substr(ans_uc, 0, 6) != 'NODATA' && substr(ans_uc, 0, 8) != 'SERVFAIL' && substr(ans_uc, 0, 7) != 'REFUSED' && ans != '#') {
				S.cname_root_map[ans] = resolve_cname_root(dom);
			}
			continue;
		}

		// 5) config / hosts / DHCP resolution
		let cfm = match(body, /^(config|\/etc\/hosts|\/tmp\/hosts[^ \t]*|DHCP)[ \t]+([^ \t]+)[ \t]+is[ \t]+([^ \t]+)/);
		if (cfm) {
			let dom = strip_dot(cfm[2]);
			let ans = strip_dot(cfm[3]);
			let ans_uc = uc(ans);
			let e = find_entry(dom);
			if (e) {
				if (e.duration_ms == null)
					e.duration_ms = 0;
				if (!e.upstream)
					e.upstream = 'Local Policy';
				if (ans == '0.0.0.0' || ans == '::' || substr(ans_uc, 0, 8) == 'NXDOMAIN') {
					e.status = 'BLOCKED';
					if ((ans == '0.0.0.0' || ans == '::') && index(e.answers, ans) < 0)
						push(e.answers, ans);
				} else if (substr(ans_uc, 0, 6) == 'NODATA') {
					e.status = 'NODATA';
				} else {
					e.status = 'LOCAL';
					if (is_valid_ip(ans) && index(e.answers, ans) < 0)
						push(e.answers, ans);
				}
			}
			if (is_valid_ip(ans))
				record_ip_dns(ans, dom, null, extra_client, 'A', entry_ts);
			continue;
		}
	}

	if (last_non_empty != '') {
		S.last_dns_watermark_prev = (prev_non_empty != '') ? prev_non_empty : S.last_dns_watermark;
		S.last_dns_watermark = last_non_empty;
	}

	let skeys = keys(S.dns_pending_by_serial);
	if (length(skeys) > 600) {
		for (let i = 0; i < length(skeys) - 300; i++)
			delete S.dns_pending_by_serial[skeys[i]];
	}
	prune_cname_map();
	prune_ip_dns_map();
}

function parse_dns_addr_port(raw) {
	if (!raw || type(raw) != 'string')
		return null;
	let s = trim(raw);
	if (s == '' || s == 'Local Cache' || s == 'Local Policy')
		return null;
	let hash = index(s, '#');
	let ip = (hash >= 0) ? trim(substr(s, 0, hash)) : s;
	let port = null;
	if (hash >= 0) {
		let p = int(trim(substr(s, hash + 1)));
		if (p > 0 && p <= 65535)
			port = p;
	}
	if (!is_valid_ip(ip))
		return null;
	return { ip: ip, port: port };
}

function get_upstream_dns_targets(proxy_info) {
	let first_any = null;
	let first_ext = null;

	for (let i = length(S.dns_history) - 1; i >= 0 && i >= length(S.dns_history) - 80; i--) {
		let parsed = parse_dns_addr_port(S.dns_history[i].upstream);
		if (!parsed)
			continue;
		let is_lb = is_loopback_ip(parsed.ip);
		let is_plain_local_dns = (parsed.ip == '127.0.0.1' && (parsed.port == null || parsed.port == 53));
		if (first_any == null && !is_plain_local_dns)
			first_any = parsed;
		if (first_ext == null && !is_lb)
			first_ext = parsed;
		if (first_any != null && first_ext != null)
			break;
	}

	if (first_any == null && proxy_info && proxy_info.dns_upstream) {
		let pp = parse_dns_addr_port(proxy_info.dns_upstream);
		if (pp)
			first_any = pp;
	}

	if (first_ext == null) {
		let rfiles = ['/tmp/resolv.conf.d/resolv.conf.auto', '/etc/resolv.conf'];
		for (let f = 0; f < length(rfiles); f++) {
			let txt = fs.readfile(rfiles[f]);
			if (!txt) continue;
			let lines = split(txt, '\n');
			for (let i = 0; i < length(lines); i++) {
				let m = match(trim(lines[i]), /^nameserver[ \t]+([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)/);
				if (m && is_valid_ipv4(m[1]) && !is_loopback_ip(m[1])) {
					first_ext = { ip: m[1], port: 53 };
					break;
				}
			}
			if (first_ext != null)
				break;
		}
	}

	let probe_target = first_any || first_ext;
	let probe_ip = probe_target ? probe_target.ip : null;
	let probe_port = (probe_target && probe_target.port != null) ? probe_target.port : 53;
	let probe_label = probe_ip ? ((probe_port && probe_port != 53) ? (probe_ip + '#' + probe_port) : probe_ip) : null;
	let proxy_up_raw = (proxy_info && proxy_info.dns_upstream) ? proxy_info.dns_upstream : null;
	let probe_is_local_proxy = false;
	if (probe_ip) {
		if (is_loopback_ip(probe_ip))
			probe_is_local_proxy = true;
		else if (proxy_up_raw && (probe_label == proxy_up_raw || probe_ip == proxy_up_raw))
			probe_is_local_proxy = true;
	}

	let ping_ip = null;
	let ping_note = null;
	if (probe_ip && !probe_is_local_proxy && !is_loopback_ip(probe_ip)) {
		ping_ip = probe_ip;
	} else if (first_ext && !is_loopback_ip(first_ext.ip) && !probe_is_local_proxy) {
		ping_ip = first_ext.ip;
	} else if (probe_is_local_proxy) {
		ping_note = 'dnsmasq пересылает запросы в локальный прокси (' + (probe_label || '127.0.0.x') + '); реальный внешний DNS скрыт за прокси, поэтому ICMP ping не отражает путь до резолвера';
	} else {
		ping_note = 'Внешний IP upstream DNS не обнаружен (только локальный кэш или loopback)';
	}

	return {
		probe_ip: probe_ip,
		probe_port: probe_port,
		probe_label: probe_label,
		probe_is_local_proxy: probe_is_local_proxy,
		ping_ip: ping_ip,
		ping_note: ping_note
	};
}

function get_default_upstream_dns() {
	let t = get_upstream_dns_targets(null);
	return t.probe_ip;
}

function measure_dns_cmd_ms(cmd) {
	let t0 = now_ms();
	let rc = system(cmd);
	let dt = now_ms() - t0;
	if (dt < 0) dt = 0;
	if (rc == 0)
		return dt;
	return null;
}

function probe_dns_latency_cached(now_queries_len, proxy_info) {
	let now_s = time();
	if (S.dns_probe_cache.ts > 0 && (now_s - S.dns_probe_cache.ts) < DNS_PROBE_CACHE_TTL_SEC)
		return S.dns_probe_cache;

	let ns_bin = find_bin(['/usr/bin/nslookup', '/bin/nslookup']);
	let to_bin = find_bin(['/usr/bin/timeout', '/bin/timeout']);
	let targets = get_upstream_dns_targets(proxy_info);
	let up_ip = targets.probe_ip;
	let up_port = targets.probe_port;
	let local_ms = null;
	let probe_dns_ms = null;
	let upstream_ping_ms = null;

	if (ns_bin) {
		let lcmd = to_bin
			? [to_bin, '1', ns_bin, 'localhost', '127.0.0.1']
			: [ns_bin, 'localhost', '127.0.0.1'];
		local_ms = measure_dns_cmd_ms(lcmd);

		if (up_ip) {
			let ucmd = null;
			if (up_port && up_port != 53) {
				ucmd = to_bin
					? [to_bin, '1', ns_bin, '-port=' + up_port, 'openwrt.org', up_ip]
					: [ns_bin, '-port=' + up_port, 'openwrt.org', up_ip];
			} else {
				ucmd = to_bin
					? [to_bin, '1', ns_bin, 'openwrt.org', up_ip]
					: [ns_bin, 'openwrt.org', up_ip];
			}
			probe_dns_ms = measure_dns_cmd_ms(ucmd);
		}
	}

	if (targets.ping_ip && !is_loopback_ip(targets.ping_ip)) {
		let ping_bin = find_bin(['/bin/ping', '/usr/bin/ping', '/sbin/ping']);
		if (ping_bin) {
			let praw = run_cmd(ping_bin + ' -n -q -c 1 -W 1 ' + targets.ping_ip + ' 2>/dev/null');
			if (praw) {
				let rm = match(praw, /(round-trip|rtt)[^=]*=[ \t]*([0-9]+(\.[0-9]+)?)\/([0-9]+(\.[0-9]+)?)\//);
				if (rm)
					upstream_ping_ms = parse_float_2(rm[4]);
			}
		}
	}

	let lt = localtime();
	let tstr = sprintf('%02d:%02d:%02d', lt.hour, lt.min, lt.sec);
	push(S.dns_probe_cache.samples, {
		ts: now_s,
		time_str: tstr,
		local_ms: local_ms,
		probe_dns_ms: probe_dns_ms,
		upstream_ms: probe_dns_ms,
		upstream_ping_ms: upstream_ping_ms,
		upstream_is_local_proxy: targets.probe_is_local_proxy,
		total_queries: now_queries_len
	});
	if (length(S.dns_probe_cache.samples) > 24)
		S.dns_probe_cache.samples = slice(S.dns_probe_cache.samples, length(S.dns_probe_cache.samples) - 24);

	S.dns_probe_cache.ts = now_s;
	S.dns_probe_cache.local_ms = local_ms;
	S.dns_probe_cache.probe_dns_ms = probe_dns_ms;
	S.dns_probe_cache.probe_dns_ok = (probe_dns_ms != null);
	S.dns_probe_cache.upstream_ms = probe_dns_ms;
	S.dns_probe_cache.upstream_ip = up_ip;
	S.dns_probe_cache.upstream_label = targets.probe_label;
	S.dns_probe_cache.upstream_is_local_proxy = targets.probe_is_local_proxy;
	S.dns_probe_cache.upstream_ping_ms = upstream_ping_ms;
	S.dns_probe_cache.upstream_ping_target = targets.ping_ip;
	S.dns_probe_cache.upstream_ping_note = targets.ping_note;
	return S.dns_probe_cache;
}

function calc_percentile(sorted_vals, pct) {
	let n = length(sorted_vals);
	if (n == 0)
		return null;
	if (pct == 0.5) {
		if (n % 2 == 1)
			return round2(sorted_vals[int(n / 2)]);
		return round2((sorted_vals[int(n / 2) - 1] + sorted_vals[int(n / 2)]) / 2.0);
	}
	let idx = int((pct * (n - 1)) + 0.5);
	if (idx < 0) idx = 0;
	if (idx >= n) idx = n - 1;
	return round2(sorted_vals[idx]);
}

function build_dns_bypass_summary(clients_by_ip, ct_res, dnsmasq_queries, dnsmasq_clients_count) {
	let sum = (ct_res && ct_res.summary) ? ct_res.summary : null;
	let ext53_clients = [];
	let dot_doh_clients = [];
	let unmatched_ext_clients = 0;

	if (clients_by_ip) {
		let cips = keys(clients_by_ip);
		for (let i = 0; i < length(cips); i++) {
			let c = clients_by_ip[cips[i]];
			if (!c) continue;
			if ((c.ext_dns53_conns || 0) > 0) {
				push(ext53_clients, {
					ip: c.ip,
					hostname: c.hostname || c.ip,
					count: c.ext_dns53_conns || 0,
					servers: c.ext_dns53_servers || []
				});
			}
			if ((c.dot_doh_conns || 0) > 0 || c.doh_suspect) {
				push(dot_doh_clients, {
					ip: c.ip,
					hostname: c.hostname || c.ip,
					dot_doh_conns: c.dot_doh_conns || 0,
					ext_conns: c.ext_conns || 0,
					dns_matched_ext_conns: c.dns_matched_ext_conns || 0,
					heuristic_only: ((c.dot_doh_conns || 0) == 0 && c.doh_suspect) ? true : false,
					servers: c.doh_servers || []
				});
			}
			if (c.doh_suspect && (c.dot_doh_conns || 0) == 0)
				unmatched_ext_clients++;
		}
		sort(ext53_clients, function(a, b) { return b.count - a.count; });
		sort(dot_doh_clients, function(a, b) {
			return (b.dot_doh_conns - a.dot_doh_conns) || (b.ext_conns - a.ext_conns);
		});
	}

	return {
		dnsmasq_queries: dnsmasq_queries || 0,
		dnsmasq_clients: dnsmasq_clients_count || 0,
		dnsmasq_matched_conns: sum ? (sum.dns_only_matched_conns != null ? sum.dns_only_matched_conns : (sum.dns_matched_conns || 0)) : 0,
		ext_dns53_conns: sum ? (sum.ext_dns53_conns || 0) : 0,
		ext_dns53_clients: ext53_clients,
		ext_dns53_servers: sum ? (sum.ext_dns53_servers || []) : [],
		dot_doh_conns: sum ? (sum.dot_doh_conns || 0) : 0,
		dot_853_conns: sum ? (sum.dot_853_conns || 0) : 0,
		doh_443_conns: sum ? (sum.doh_443_conns || 0) : 0,
		doh_suspect_clients: sum ? (sum.doh_suspect_clients || 0) : length(dot_doh_clients),
		unmatched_ext_clients: unmatched_ext_clients,
		doh_servers: sum ? (sum.doh_servers || []) : [],
		dot_doh_clients: dot_doh_clients,
		encrypted_dns_note: 'Для DoH/DoT имена запрашиваемых доменов недоступны без расшифровки TLS: видны только клиент, IP сервера и порт/SNI (или отсутствие совпадений с dnsmasq).',
		dns53_note: 'Для внешнего DNS на порту 53 conntrack фиксирует клиента и сервер назначения, но без разбора пакетов имена доменов не извлекаются.'
	};
}

function discover_configured_upstreams(proxy_info) {
	let out = [];
	let seen = {};
	let add_u = function(val) {
		if (!val || type(val) != 'string') return;
		let s = trim(val);
		if (s == '' || s == 'local' || s == 'system' || seen[s] || length(out) >= 16) return;
		seen[s] = true;
		push(out, s);
	};
	if (proxy_info && proxy_info.dns_upstream)
		add_u(proxy_info.dns_upstream);
	let tp = fs.readfile('/etc/config/truba_proxy');
	if (tp) {
		let lines = split(tp, '\n');
		for (let i = 0; i < length(lines); i++) {
			let m = match(trim(lines[i]), /^(option|list)[ \t]+(remote_dns|bootstrap_dns|dns_servers|direct_dns)[ \t]+['"]?([^'"#]+)['"]?/);
			if (m) {
				let toks = split(trim(m[3]), /[ \t,]+/);
				for (let j = 0; j < length(toks); j++)
					add_u(toks[j]);
			}
		}
	}
	let dfiles = ['/etc/dnsmasq.conf'];
	let ve = fs.lsdir('/var/etc') || [];
	for (let i = 0; i < length(ve); i++) {
		if (substr(ve[i], 0, 12) == 'dnsmasq.conf')
			push(dfiles, '/var/etc/' + ve[i]);
	}
	for (let f = 0; f < length(dfiles); f++) {
		let txt = fs.readfile(dfiles[f]);
		if (!txt) continue;
		let lines = split(txt, '\n');
		for (let i = 0; i < length(lines); i++) {
			let l = trim(lines[i]);
			if (substr(l, 0, 7) == 'server=' && substr(l, 7, 1) != '/') {
				let v = trim(substr(l, 7));
				let sp = index(v, ' ');
				if (sp >= 0) v = trim(substr(v, 0, sp));
				add_u(v);
			}
		}
	}
	let rfiles = ['/tmp/resolv.conf.d/resolv.conf.auto', '/etc/resolv.conf'];
	for (let f = 0; f < length(rfiles); f++) {
		let txt = fs.readfile(rfiles[f]);
		if (!txt) continue;
		let lines = split(txt, '\n');
		for (let i = 0; i < length(lines); i++) {
			let m = match(trim(lines[i]), /^nameserver[ \t]+([^ \t#]+)/);
			if (m && m[1] != '127.0.0.1' && m[1] != '::1')
				add_u(m[1]);
		}
	}
	return out;
}

function build_dns_payload(clients_by_ip, do_probe, router_ips, proxy_info, clash_info, ct_res) {
	if (!do_probe && S.dns_payload_cache.data != null) {
		let cached_stats = S.dns_payload_cache.data.stats;
		if (cached_stats && ct_res) {
			let dcnt = cached_stats.bypass ? cached_stats.bypass.dnsmasq_clients : 0;
			cached_stats.bypass = build_dns_bypass_summary(clients_by_ip, ct_res, cached_stats.total || 0, dcnt);
		}
		return {
			queries: [],
			top_domains: S.dns_payload_cache.data.top_domains || [],
			stats: cached_stats
		};
	}
	let now_s = time();
	let queries = [];
	let domain_counts = {};
	let client_counts = {};
	let qtype_counts = {};
	let upstream_counts = {};
	let forwarded_upstream_counts = {};
	let blocked_err_counts = {};
	let non_noise_entries = [];

	let non_noise_total = 0;
	let noise_count = 0;
	let qpm_count = 0;
	let forwarded_total_count = 0;
	let self_total_count = 0;
	let cached_count = 0;
	let resolved_count = 0;
	let blocked_count = 0;
	let nxdomain_count = 0;
	let nodata_count = 0;
	let servfail_count = 0;
	let refused_count = 0;
	let timeout_count = 0;
	let pending_fwd_count = 0;

	let fakeip_cidr = (proxy_info && proxy_info.fakeip_cidr) ? proxy_info.fakeip_cidr : '198.18.0.0/15';
	let proxy_detected = proxy_info ? (proxy_info.detected || (clash_info && clash_info.reachable)) : false;
	let proxy_engine = proxy_info ? (proxy_info.engine || proxy_info.package || null) : null;
	let proxy_dns_up = proxy_info ? proxy_info.dns_upstream : null;

	let format_upstream_label = function(up_raw, st) {
		if (st == 'CACHED')
			return 'Local Cache';
		if (st == 'LOCAL')
			return up_raw || 'Local Policy';
		if (!up_raw || up_raw == '')
			return (st == 'BLOCKED') ? 'Local Policy' : null;
		if (up_raw == 'Local Cache' || up_raw == 'Local Policy')
			return up_raw;
		let hash = index(up_raw, '#');
		let up_ip = (hash >= 0) ? substr(up_raw, 0, hash) : up_raw;
		let up_port = (hash >= 0) ? substr(up_raw, hash + 1) : '';
		let up_disp = (up_port != '' && up_port != '53') ? (up_ip + '#' + up_port) : up_ip;

		let is_proxy_up = (proxy_dns_up != null && (up_disp == proxy_dns_up || up_ip == proxy_dns_up)) ||
			(substr(up_ip, 0, 8) == '127.0.0.' && up_ip != '127.0.0.1') ||
			(proxy_detected && (up_ip == '127.0.0.1' || up_ip == '::1'));
		if (is_proxy_up) {
			if (proxy_engine)
				return proxy_engine + ' (' + up_disp + ')';
			if (proxy_info && proxy_info.name && proxy_info.name != '')
				return proxy_info.name + ' (' + up_disp + ')';
			return 'local proxy (' + up_disp + ')';
		}
		return up_disp;
	};

	let probe = do_probe ? probe_dns_latency_cached(length(S.dns_history), proxy_info) : S.dns_probe_cache;
	let syslog_reply_durs = [];
	let syslog_cnt = 0;

	for (let i = length(S.dns_history) - 1; i >= 0; i--) {
		let q = S.dns_history[i];
		let st = q.status;
		if (st == 'PENDING' || st == 'FORWARDED') {
			let ref_ts = q.last_fwd_ts || q.ts || now_s;
			if ((now_s - ref_ts) > 5) {
				st = 'TIMEOUT';
				q.status = 'TIMEOUT';
			} else {
				st = 'FORWARDED';
			}
		}

		let is_self = !!q.is_synthetic_forward || is_self_ip(q.client_ip, router_ips);
		let was_fwd = !!(q.was_forwarded || (q.upstream && q.upstream != 'Local Cache' && q.upstream != 'Local Policy' && q.upstream != 'Local Config'));
		let upstreams_arr = (type(q.upstreams) == 'array' && length(q.upstreams) > 0) ? q.upstreams : (was_fwd && q.upstream ? [q.upstream] : []);
		let is_noise = is_local_noise_query(q.domain, st);
		let c_obj = (!is_self && q.client_ip && exists(clients_by_ip, q.client_ip)) ? clients_by_ip[q.client_ip] : null;
		let cname = is_self ? 'OpenWRT (self)' : (c_obj ? c_obj.hostname : (q.client_ip || 'OpenWRT (self)'));

		let has_fake_ip = false;
		for (let a = 0; a < length(q.answers); a++) {
			if (is_fake_ip_addr(q.answers[a], fakeip_cidr)) {
				has_fake_ip = true;
				break;
			}
		}

		let real_ips = [];
		let proxy_outbound = null;
		if (clash_info) {
			let ldom = lc(q.domain || '');
			if (ldom != '' && exists(clash_info.by_domain_ips, ldom)) {
				let rips = clash_info.by_domain_ips[ldom];
				for (let k = 0; k < length(rips); k++) {
					if (index(real_ips, rips[k]) < 0)
						push(real_ips, rips[k]);
				}
			}
			if (ldom != '' && exists(clash_info.by_domain_outbound, ldom))
				proxy_outbound = clash_info.by_domain_outbound[ldom];
			if (length(real_ips) == 0 || proxy_outbound == null) {
				for (let c = 0; c < length(q.cname_chain); c++) {
					let lc_cn = lc(q.cname_chain[c]);
					if (length(real_ips) == 0 && exists(clash_info.by_domain_ips, lc_cn)) {
						let crips = clash_info.by_domain_ips[lc_cn];
						for (let k = 0; k < length(crips); k++) {
							if (index(real_ips, crips[k]) < 0)
								push(real_ips, crips[k]);
						}
					}
					if (proxy_outbound == null && exists(clash_info.by_domain_outbound, lc_cn))
						proxy_outbound = clash_info.by_domain_outbound[lc_cn];
				}
			}
		}

		let upstream_label = format_upstream_label(q.upstream, st);

		if (is_noise) {
			noise_count++;
		} else {
			non_noise_total++;
			if (was_fwd) forwarded_total_count++;
			if (is_self) self_total_count++;
			if ((now_s - q.ts) <= 60)
				qpm_count++;
			if (c_obj)
				c_obj.dns_count++;

			if (st == 'CACHED') cached_count++;
			else if (st == 'RESOLVED') resolved_count++;
			else if (st == 'BLOCKED') blocked_count++;
			else if (st == 'NXDOMAIN') nxdomain_count++;
			else if (st == 'NODATA') nodata_count++;
			else if (st == 'SERVFAIL') servfail_count++;
			else if (st == 'REFUSED') refused_count++;
			else if (st == 'TIMEOUT') timeout_count++;
			else if (st == 'FORWARDED') pending_fwd_count++;

			domain_counts[q.domain] = (domain_counts[q.domain] || 0) + 1;
			let qt = q.qtype || 'A';
			qtype_counts[qt] = (qtype_counts[qt] || 0) + 1;
			let upk = upstream_label || q.upstream || (st == 'CACHED' ? 'Local Cache' : 'System');
			upstream_counts[upk] = (upstream_counts[upk] || 0) + 1;
			if (was_fwd && q.upstream && q.upstream != 'Local Cache' && q.upstream != 'Local Policy' && q.upstream != 'Local Config') {
				forwarded_upstream_counts[q.upstream] = (forwarded_upstream_counts[q.upstream] || 0) + 1;
			}

			let cip_key = is_self ? 'self' : (q.client_ip || 'self');
			let ckey = cip_key + '|' + cname;
			if (!exists(client_counts, ckey))
				client_counts[ckey] = { name: cname, ip: is_self ? '127.0.0.1' : (q.client_ip || '127.0.0.1'), count: 0, is_self_client: is_self };
			client_counts[ckey].count++;

			if (st == 'BLOCKED' || st == 'NXDOMAIN' || st == 'SERVFAIL' || st == 'REFUSED' || st == 'TIMEOUT') {
				let bek = q.domain + '|' + st;
				if (!exists(blocked_err_counts, bek))
					blocked_err_counts[bek] = { domain: q.domain, count: 0, status: st };
				blocked_err_counts[bek].count++;
			}

			push(non_noise_entries, { ts: q.ts, status: st });

			if (q.duration_ms != null && q.duration_precise === true) {
				syslog_cnt++;
				if (st == 'RESOLVED' || st == 'NXDOMAIN' || st == 'NODATA' || st == 'SERVFAIL' || st == 'REFUSED')
					push(syslog_reply_durs, q.duration_ms);
			}
		}

		// Collapse sequential identical queries (same client_ip, domain, qtype, status) within a 4s window
		let collapsed = false;
		if (length(queries) > 0) {
			let prev_q = queries[length(queries) - 1];
			let dt_dup = prev_q.ts - q.ts;
			if (dt_dup < 0) dt_dup = -dt_dup;
			if (prev_q.client_ip == q.client_ip && prev_q.domain == q.domain &&
				prev_q.qtype == q.qtype && prev_q.status == st && dt_dup <= 4) {
				prev_q.repeat_count++;
				for (let a = 0; a < length(q.answers); a++) {
					if (index(prev_q.answers, q.answers[a]) < 0)
						push(prev_q.answers, q.answers[a]);
				}
				for (let a = 0; a < length(real_ips); a++) {
					if (index(prev_q.real_ips, real_ips[a]) < 0)
						push(prev_q.real_ips, real_ips[a]);
				}
				if (has_fake_ip) prev_q.has_fake_ip = true;
				if (prev_q.proxy_outbound == null && proxy_outbound != null)
					prev_q.proxy_outbound = proxy_outbound;
				if (prev_q.duration_ms == null && q.duration_ms != null) {
					prev_q.duration_ms = q.duration_ms;
					prev_q.duration_precise = !!q.duration_precise;
					prev_q.duration_coarse = !!q.duration_coarse;
				}
				collapsed = true;
			}
		}

		if (!collapsed) {
			push(queries, {
				id: q.id,
				ts: q.ts,
				time_str: q.time_str,
				client_ip: q.client_ip,
				client_name: cname,
				is_self_client: is_self,
				is_local_noise: is_noise,
				qtype: q.qtype,
				domain: q.domain,
				status: st,
				repeat_count: 1,
				duration_ms: q.duration_ms,
				duration_precise: !!q.duration_precise,
				duration_coarse: !!q.duration_coarse,
				answers: q.answers,
				cname_chain: q.cname_chain,
				has_fake_ip: has_fake_ip,
				real_ips: real_ips,
				proxy_outbound: proxy_outbound,
				upstream: q.upstream,
				upstream_label: upstream_label,
				was_forwarded: was_fwd,
				is_synthetic_forward: !!q.is_synthetic_forward,
				upstreams: upstreams_arr
			});
		}
	}

	let dnsmasq_log_precision = (length(syslog_reply_durs) > 0) ? 'ms' : ((non_noise_total > 0) ? '1s' : 'none');
	let latency_source = (dnsmasq_log_precision == 'ms') ? 'syslog_ms' : ((dnsmasq_log_precision == '1s') ? 'syslog_1s' : 'none');
	let avg_ms = null;
	let min_ms = null;
	let max_ms = null;
	let median_ms = null;
	let p95_ms = null;

	// Metric 1: Ответ dnsmasq — strictly from DNS log timestamps with real precision (no probe/ping fallback)
	if (length(syslog_reply_durs) > 0) {
		sort(syslog_reply_durs, function(a, b) { return a - b; });
		let ssum = 0.0;
		for (let i = 0; i < length(syslog_reply_durs); i++)
			ssum += syslog_reply_durs[i];
		avg_ms = round2(ssum / length(syslog_reply_durs));
		min_ms = round2(syslog_reply_durs[0]);
		max_ms = round2(syslog_reply_durs[length(syslog_reply_durs) - 1]);
		median_ms = calc_percentile(syslog_reply_durs, 0.5);
		p95_ms = calc_percentile(syslog_reply_durs, 0.95);
	}

	// Metric 2: Проверочный DNS-запрос (nslookup) stats strictly from DNS probes
	let probe_vals = [];
	let ping_vals = [];
	let psamples = probe.samples || [];
	for (let i = 0; i < length(psamples); i++) {
		let pv = (psamples[i].probe_dns_ms != null) ? psamples[i].probe_dns_ms : psamples[i].upstream_ms;
		if (pv != null) push(probe_vals, pv);
		if (psamples[i].upstream_ping_ms != null) push(ping_vals, psamples[i].upstream_ping_ms);
	}
	let probe_median_ms = null;
	let probe_p95_ms = null;
	if (length(probe_vals) > 0) {
		sort(probe_vals, function(a, b) { return a - b; });
		probe_median_ms = calc_percentile(probe_vals, 0.5);
		probe_p95_ms = calc_percentile(probe_vals, 0.95);
	}
	let upstream_ping_median_ms = null;
	if (length(ping_vals) > 0) {
		sort(ping_vals, function(a, b) { return a - b; });
		upstream_ping_median_ms = calc_percentile(ping_vals, 0.5);
	}

	let dkeys = keys(domain_counts);
	sort(dkeys, function(a, b) { return domain_counts[b] - domain_counts[a]; });
	let top_domains = [];
	for (let i = 0; i < length(dkeys) && i < 15; i++)
		push(top_domains, { domain: dkeys[i], count: domain_counts[dkeys[i]] });

	let clist = values(client_counts);
	sort(clist, function(a, b) { return b.count - a.count; });
	let top_clients = (length(clist) > 10) ? slice(clist, 0, 10) : clist;

	let top_blocked_errors = values(blocked_err_counts);
	sort(top_blocked_errors, function(a, b) { return b.count - a.count; });
	if (length(top_blocked_errors) > 15)
		top_blocked_errors = slice(top_blocked_errors, 0, 15);

	// Build 24 timeline_buckets over active query span
	let num_buckets = 24;
	let min_ts = now_s - 240;
	if (length(non_noise_entries) > 0) {
		min_ts = non_noise_entries[0].ts;
		for (let i = 1; i < length(non_noise_entries); i++) {
			if (non_noise_entries[i].ts < min_ts)
				min_ts = non_noise_entries[i].ts;
		}
	}
	let span = now_s - min_ts;
	if (span < 240) span = 240;
	let bw = int((span + num_buckets - 1) / num_buckets);
	if (bw < 10) bw = 10;
	let last_bts = now_s - (now_s % bw);
	let first_bts = last_bts - ((num_buckets - 1) * bw);

	let timeline_buckets = [];
	for (let k = 0; k < num_buckets; k++) {
		let bts = first_bts + (k * bw);
		let blt = localtime(bts);
		let btstr = blt
			? ((bw >= 60) ? sprintf('%02d:%02d', blt.hour, blt.min) : sprintf('%02d:%02d:%02d', blt.hour, blt.min, blt.sec))
			: ('' + bts);
		push(timeline_buckets, {
			time_str: btstr,
			ts: bts,
			cached: 0,
			resolved: 0,
			blocked: 0,
			error: 0,
			nodata: 0,
			total: 0
		});
	}
	for (let i = 0; i < length(non_noise_entries); i++) {
		let e = non_noise_entries[i];
		let b_idx = int((e.ts - first_bts) / bw);
		if (b_idx < 0) b_idx = 0;
		if (b_idx >= num_buckets) b_idx = num_buckets - 1;
		let b = timeline_buckets[b_idx];
		b.total++;
		if (e.status == 'CACHED') b.cached++;
		else if (e.status == 'RESOLVED') b.resolved++;
		else if (e.status == 'BLOCKED') b.blocked++;
		else if (e.status == 'NODATA') b.nodata++;
		else if (e.status == 'NXDOMAIN' || e.status == 'SERVFAIL' || e.status == 'REFUSED' || e.status == 'TIMEOUT') b.error++;
	}

	let error_count = nxdomain_count + servfail_count + refused_count + timeout_count;
	let fwd_count = resolved_count + pending_fwd_count;

	let upstreams_list = [];
	let uk = keys(forwarded_upstream_counts);
	for (let i = 0; i < length(uk); i++) {
		let srv = uk[i];
		push(upstreams_list, {
			server: srv,
			label: format_upstream_label(srv, 'RESOLVED') || srv,
			count: forwarded_upstream_counts[srv]
		});
	}
	sort(upstreams_list, function(a, b) { return b.count - a.count; });
	let configured_upstreams = discover_configured_upstreams(proxy_info);

	let bypass_summary = build_dns_bypass_summary(clients_by_ip, ct_res, non_noise_total, length(keys(client_counts)));

	let dns_out = {
		queries: queries,
		top_domains: top_domains,
		stats: {
			queries_per_min: qpm_count,
			total: non_noise_total,
			noise_count: noise_count,
			cached: cached_count,
			resolved: resolved_count,
			blocked: blocked_count,
			nxdomain: nxdomain_count,
			nodata: nodata_count,
			servfail: servfail_count,
			refused: refused_count,
			timeout: timeout_count,
			forwarded: fwd_count,
			error_count: error_count,
			unique_domains: length(dkeys),
			ip_map_size: length(keys(S.ip_dns_map)),
			avg_duration_ms: avg_ms,
			min_duration_ms: min_ms,
			max_duration_ms: max_ms,
			median_duration_ms: median_ms,
			p95_duration_ms: p95_ms,
			dnsmasq_avg_ms: avg_ms,
			dnsmasq_min_ms: min_ms,
			dnsmasq_max_ms: max_ms,
			dnsmasq_median_ms: median_ms,
			dnsmasq_p95_ms: p95_ms,
			dnsmasq_log_precision: dnsmasq_log_precision,
			dnsmasq_measured_count: syslog_cnt,
			latency_source: latency_source,
			local_rtt_ms: probe.local_ms,
			probe_dns_ms: (probe.probe_dns_ms != null) ? probe.probe_dns_ms : probe.upstream_ms,
			probe_dns_ok: (probe.probe_dns_ms != null || probe.upstream_ms != null),
			probe_median_ms: probe_median_ms,
			probe_p95_ms: probe_p95_ms,
			probe_sample_count: length(probe_vals),
			upstream_rtt_ms: (probe.probe_dns_ms != null) ? probe.probe_dns_ms : probe.upstream_ms,
			probe_upstream: probe.upstream_label || probe.upstream_ip,
			probe_upstream_ip: probe.upstream_ip,
			probe_upstream_is_local_proxy: probe.upstream_is_local_proxy ? true : false,
			upstream_ping_ms: probe.upstream_ping_ms,
			upstream_ping_median_ms: upstream_ping_median_ms,
			upstream_ping_target: probe.upstream_ping_target,
			upstream_ping_note: probe.upstream_ping_note,
			syslog_measured_count: syslog_cnt,
			latency_samples: probe.samples || [],
			bypass: bypass_summary,
			top_clients: top_clients,
			top_blocked_errors: top_blocked_errors,
			timeline_buckets: timeline_buckets,
			qtype_counts: qtype_counts,
			upstream_counts: upstream_counts,
			forwarded_count: forwarded_total_count,
			self_count: self_total_count,
			upstreams: upstreams_list,
			configured_upstreams: configured_upstreams
		}
	};
	S.dns_payload_cache = {
		ts: now_s,
		data: {
			top_domains: top_domains,
			stats: dns_out.stats
		}
	};
	return dns_out;
}

export { file_has_log_queries, file_get_log_facility, find_dnsmasq_log_file, is_dns_logging_enabled, is_local_noise_query, prune_ip_dns_map, prune_cname_map, resolve_cname_root, lookup_ip_dns, record_ip_dns, seed_static_hosts, read_dns_log_lines, hms_to_sec, parse_dns_logs, get_upstream_dns_targets, get_default_upstream_dns, measure_dns_cmd_ms, probe_dns_latency_cached, calc_percentile, build_dns_bypass_summary, build_dns_payload };
