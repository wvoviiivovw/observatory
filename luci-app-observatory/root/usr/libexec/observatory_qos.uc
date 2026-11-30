#!/usr/bin/ucode
'use strict';

import * as fs from 'fs';
import * as uci from 'uci';

const UCI_CONFIG_PATH = '/etc/config/observatory';
const NFT_TMP_PATH = '/tmp/observatory_qos.nft';
const NFT_SIG_PATH = '/tmp/observatory_qos.sig';
const TC_SIG_PATH = '/tmp/observatory_tc.sig';
const TC_DEVS_PATH = '/tmp/observatory_tc_devs.json';
const QOS_STATE_PATH = '/tmp/observatory_qos_state.json';
const DOM_CACHE_PATH = '/tmp/observatory_dom_ips.json';
const QOS_LOCK_PATH = '/tmp/observatory_qos.lock';
const CRON_FILE = '/etc/crontabs/root';
const CRON_TAG = '/usr/libexec/observatory_qos.uc';
const DNSMASQ_BLOCK_FILENAME = 'observatory_block.conf';
const DOM_RESOLVE_TTL = 300;
const DOM_IP_EXPIRY = 7200;
const CT_MARK_MASK_HEX = '0x0fff0000';
const CT_MARK_CLEAR_HEX = '0xf000ffff';
const CT_MARK_SHIFT = 16;
const SCHEMA_VERSION = 2;

const WDAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const DOH_IPV4_LIST = [
	'1.1.1.1', '1.0.0.1',
	'8.8.8.8', '8.8.4.4',
	'9.9.9.9', '149.112.112.112',
	'94.140.14.14', '94.140.15.15',
	'208.67.222.222', '208.67.220.220',
	'76.76.2.0', '76.76.10.0'
];

const DOH_IPV6_LIST = [
	'2606:4700:4700::1111', '2606:4700:4700::1001',
	'2001:4860:4860::8888', '2001:4860:4860::8844',
	'2620:fe::fe', '2620:fe::9'
];

function find_bin(candidates) {
	for (let i = 0; i < length(candidates); i++) {
		if (fs.access(candidates[i], 'x'))
			return candidates[i];
	}
	return null;
}

function run_cmd(cmd) {
	let p = fs.popen(cmd, 'r');
	if (!p)
		return null;
	let out = p.read('all');
	p.close();
	return out;
}

function acquire_qos_lock(max_wait_ms) {
	let deadline_loops = int((max_wait_ms || 5000) / 100);
	if (deadline_loops < 1) deadline_loops = 1;
	for (let i = 0; i < deadline_loops; i++) {
		let made = false;
		try { made = (fs.mkdir(QOS_LOCK_PATH) == true); } catch (e) { made = false; }
		if (made)
			return true;
		let st = null;
		try { st = fs.stat(QOS_LOCK_PATH); } catch (e) { st = null; }
		if (st && (time() - int(st.mtime || 0)) >= 30) {
			try { fs.rmdir(QOS_LOCK_PATH); } catch (e) {}
			try { made = (fs.mkdir(QOS_LOCK_PATH) == true); } catch (e) { made = false; }
			if (made)
				return true;
		}
		if (i + 1 < deadline_loops) {
			if (type(sleep) == 'function')
				sleep(100);
			else
				system(['sleep', '1']);
		}
	}
	return false;
}

function release_qos_lock() {
	try { fs.rmdir(QOS_LOCK_PATH); } catch (e) {}
}

function calc_wday_0_sun(y, m, d) {
	let t = [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4];
	if (m < 3) y -= 1;
	let w = (y + int(y / 4) - int(y / 100) + int(y / 400) + t[m - 1] + d) % 7;
	if (w < 0) w += 7;
	return w;
}

function get_router_now() {
	// Prefer /bin/date so OpenWrt /etc/TZ / system timezone matches BusyBox cron & UI
	let date_bin = find_bin(['/bin/date', '/usr/bin/date']);
	if (date_bin) {
		let raw = run_cmd(date_bin + ' "+%Y %m %d %H %M %w" 2>/dev/null');
		if (raw) {
			let m = match(trim(raw), /^([0-9]{4})[ \t]+([0-9]{1,2})[ \t]+([0-9]{1,2})[ \t]+([0-9]{1,2})[ \t]+([0-9]{1,2})[ \t]+([0-6])$/);
			if (m) {
				let yr = int(m[1]);
				let mo = int(m[2]);
				let dy = int(m[3]);
				let hr = int(m[4]);
				let mn = int(m[5]);
				let wd = calc_wday_0_sun(yr, mo, dy);
				return {
					year: yr, mon: mo, mday: dy,
					hour: hr, min: mn, wday0: wd,
					day_name: WDAY_NAMES[wd],
					time_str: sprintf('%02d:%02d', hr, mn)
				};
			}
		}
	}
	let now = localtime();
	let wd = calc_wday_0_sun(now.year, now.mon, now.mday);
	return {
		year: now.year,
		mon: now.mon,
		mday: now.mday,
		hour: now.hour,
		min: now.min,
		wday0: wd,
		day_name: WDAY_NAMES[wd],
		time_str: sprintf('%02d:%02d', now.hour, now.min)
	};
}

function ensure_uci_file() {
	if (!fs.access(UCI_CONFIG_PATH, 'r')) {
		fs.writefile(UCI_CONFIG_PATH, "config global 'settings'\n\toption poll_ms '2000'\n\n");
	}
}

function uci_err_msg(cur) {
	if (cur && type(cur.error) == 'function') {
		let e = cur.error();
		if (e) return '' + e;
	}
	if (type(uci.error) == 'function') {
		let e = uci.error();
		if (e) return '' + e;
	}
	return 'unknown error';
}

function is_valid_mac(mac) {
	if (type(mac) != 'string')
		return false;
	return match(mac, /^[0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){5}$/) != null;
}

function is_valid_ipv4(ip) {
	if (type(ip) != 'string' || ip == '')
		return false;
	let m4 = match(ip, /^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$/);
	if (!m4)
		return false;
	for (let i = 1; i <= 4; i++) {
		let oct = int(m4[i]);
		if (oct < 0 || oct > 255)
			return false;
	}
	return true;
}

function is_valid_ipv6(ip) {
	if (type(ip) != 'string' || ip == '' || is_valid_mac(ip))
		return false;
	if (index(ip, ':') < 0 || match(ip, /^[0-9a-fA-F:]+$/) == null)
		return false;
	return (index(ip, '::') >= 0 || length(split(ip, ':')) == 8);
}

function is_valid_ip(ip) {
	return is_valid_ipv4(ip) || is_valid_ipv6(ip);
}

function is_valid_cidr(cidr) {
	if (type(cidr) != 'string')
		return false;
	let sl = index(cidr, '/');
	if (sl <= 0)
		return false;
	let net = substr(cidr, 0, sl);
	let pfx_str = substr(cidr, sl + 1);
	if (!match(pfx_str, /^[0-9]{1,3}$/))
		return false;
	let pfx = int(pfx_str);
	if (is_valid_ipv4(net))
		return pfx >= 0 && pfx <= 32;
	if (is_valid_ipv6(net))
		return pfx >= 0 && pfx <= 128;
	return false;
}

function normalize_rule_type(raw) {
	let rtype = lc(trim('' + (raw || 'speed')));
	if (rtype == 'block_internet' || rtype == 'block_dns' ||
		rtype == 'block_domains' || rtype == 'block_ports' || rtype == 'block_doh')
		return rtype;
	return 'speed';
}

function normalize_domains_list(raw) {
	if (type(raw) != 'string')
		return [];
	let toks = split(trim(raw), /[,;\t\r\n ]+/);
	let out = [];
	let seen = {};
	for (let i = 0; i < length(toks) && length(out) < 200; i++) {
		let d = lc(trim(toks[i]));
		if (d == '') continue;
		if (substr(d, 0, 8) == 'https://') d = substr(d, 8);
		else if (substr(d, 0, 7) == 'http://') d = substr(d, 7);
		let sl = index(d, '/');
		if (sl >= 0) d = substr(d, 0, sl);
		let col = index(d, ':');
		if (col >= 0) d = substr(d, 0, col);
		if (substr(d, 0, 2) == '*.') d = substr(d, 2);
		while (length(d) > 0 && substr(d, 0, 1) == '.')
			d = substr(d, 1);
		while (length(d) > 0 && substr(d, length(d) - 1) == '.')
			d = substr(d, 0, length(d) - 1);
		if (d == '') continue;
		if (!match(d, /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/))
			continue;
		if (!exists(seen, d)) {
			seen[d] = true;
			push(out, d);
		}
	}
	return out;
}

function normalize_ports_list(raw) {
	if (type(raw) != 'string')
		return [];
	let toks = split(trim(raw), /[,;\t\r\n ]+/);
	let out = [];
	let seen = {};
	for (let i = 0; i < length(toks) && length(out) < 32; i++) {
		let tok = trim(toks[i]);
		if (tok == '') continue;
		let m = match(tok, /^([0-9]{1,5})(-([0-9]{1,5}))?$/);
		if (!m) continue;
		let p1 = int(m[1]);
		if (p1 < 1 || p1 > 65535) continue;
		let spec = '' + p1;
		if (m[3] && m[3] != '') {
			let p2 = int(m[3]);
			if (p2 < p1 || p2 > 65535) continue;
			if (p2 > p1) spec = p1 + '-' + p2;
		}
		if (!exists(seen, spec)) {
			seen[spec] = true;
			push(out, spec);
		}
	}
	return out;
}

function get_active_dnsmasq_conf_dirs() {
	let dirs = [];
	let seen = {};
	let add_dir = function(d) {
		if (!d) return;
		d = trim('' + d);
		if (d == '' || exists(seen, d))
			return;
		seen[d] = true;
		push(dirs, d);
	};

	let var_etc = fs.lsdir('/var/etc');
	if (var_etc) {
		for (let i = 0; i < length(var_etc); i++) {
			let fn = var_etc[i];
			if (substr(fn, 0, 12) != 'dnsmasq.conf')
				continue;
			let raw = fs.readfile('/var/etc/' + fn);
			if (!raw) continue;
			let lines = split(raw, '\n');
			for (let j = 0; j < length(lines); j++) {
				let cm = match(trim(lines[j]), /^conf-dir=([^,]+)/);
				if (cm)
					add_dir(cm[1]);
			}
		}
	}

	let cur = uci.cursor();
	cur.foreach('dhcp', 'dnsmasq', function(s) {
		if (type(s.confdir) == 'array') {
			for (let i = 0; i < length(s.confdir); i++)
				add_dir(s.confdir[i]);
		} else if (s.confdir) {
			add_dir(s.confdir);
		}
		if (s['.name'])
			add_dir('/tmp/dnsmasq.' + s['.name'] + '.d');
	});

	if (length(dirs) == 0)
		add_dir('/tmp/dnsmasq.d');

	return dirs;
}

function is_blockable_ip(ip) {
	if (!is_valid_ip(ip))
		return false;
	if (index(ip, ':') >= 0) {
		let l = lc(ip);
		if (l == '::' || l == '::1')
			return false;
		if (substr(l, 0, 4) == 'fe80' || substr(l, 0, 2) == 'ff')
			return false;
		return true;
	}
	if (ip == '0.0.0.0' || ip == '255.255.255.255')
		return false;
	if (substr(ip, 0, 4) == '127.' || substr(ip, 0, 8) == '169.254.')
		return false;
	return true;
}

function make_domain_set_base(sec_id) {
	let clean = replace('' + (sec_id || ''), /[^a-zA-Z0-9_]/g, '_');
	if (length(clean) > 24)
		clean = substr(clean, 0, 24);
	return 'dom_' + clean;
}

function make_counter_name(sec_id, used_counters, seq) {
	let clean = replace('' + (sec_id || ''), /[^a-zA-Z0-9_]/g, '_');
	if (clean == '')
		clean = 'rule_' + seq;
	if (length(clean) > 36)
		clean = substr(clean, 0, 36) + '_' + sprintf('%04d', seq);
	let base = 'sm_cnt_' + clean;
	let name = base;
	let suffix = 2;
	while (exists(used_counters, name)) {
		name = base + '_' + suffix;
		suffix++;
	}
	used_counters[name] = true;
	return name;
}

function check_dnsmasq_nftset_support() {
	let bin = find_bin(['/usr/sbin/dnsmasq', '/sbin/dnsmasq', '/usr/bin/dnsmasq', '/bin/dnsmasq']);
	if (!bin)
		return false;
	let out = run_cmd(bin + ' --version 2>/dev/null');
	if (!out)
		return false;
	let m = match(out, /(^|[^a-zA-Z0-9_-])nftset([^a-zA-Z0-9_-]|$)/);
	let no_m = match(out, /no-nftset/);
	return (m != null && no_m == null);
}

function read_dom_cache() {
	let raw = fs.readfile(DOM_CACHE_PATH);
	if (!raw || trim(raw) == '')
		return { domains: {} };
	try {
		let obj = json(raw);
		if (type(obj) == 'object' && type(obj.domains) == 'object')
			return obj;
	} catch (e) {}
	return { domains: {} };
}

function write_dom_cache(cache) {
	if (type(cache) != 'object' || type(cache.domains) != 'object')
		return;
	let tmp = DOM_CACHE_PATH + '.tmp';
	let txt = sprintf('%J', cache);
	try {
		fs.writefile(tmp, txt);
		if (fs.rename(tmp, DOM_CACHE_PATH) != true)
			fs.writefile(DOM_CACHE_PATH, txt);
	} catch (e) {}
}

function read_live_nft_domain_sets(nft_bin, state_out) {
	let sets = {};
	if (state_out)
		state_out.table_exists = false;
	if (!nft_bin)
		return sets;
	let raw = run_cmd(nft_bin + ' list table inet observatory_qos 2>/dev/null');
	if (!raw || trim(raw) == '')
		return sets;
	if (state_out)
		state_out.table_exists = true;
	let lines = split(raw, '\n');
	let cur_set = null;
	let in_elems = false;
	for (let i = 0; i < length(lines); i++) {
		let l = trim(lines[i]);
		let sm = match(l, /^set\s+(dom_[a-zA-Z0-9_]+_(v4|v6))\s*\{$/);
		if (sm) {
			cur_set = sm[1];
			if (!exists(sets, cur_set))
				sets[cur_set] = [];
			in_elems = false;
			continue;
		}
		if (!cur_set)
			continue;
		if (index(l, 'elements = {') >= 0)
			in_elems = true;
		if (in_elems) {
			let body = replace(l, /^.*elements\s*=\s*\{/, '');
			let end_br = index(body, '}');
			if (end_br >= 0) {
				body = substr(body, 0, end_br);
				in_elems = false;
			}
			let items = split(body, ',');
			for (let j = 0; j < length(items); j++) {
				let it = trim(items[j]);
				if (it == '') continue;
				let toks = split(it, /[ \t]+/);
				let ip = toks[0];
				if (is_blockable_ip(ip) && index(sets[cur_set], ip) < 0 && length(sets[cur_set]) < 512)
					push(sets[cur_set], ip);
			}
			continue;
		}
		if (l == '}') {
			cur_set = null;
			in_elems = false;
		}
	}
	return sets;
}

function resolve_domain_ips(dom) {
	let ips_v4 = [];
	let ips_v6 = [];
	if (type(dom) != 'string' || !match(dom, /^[a-z0-9][a-z0-9.-]*$/))
		return { v4: ips_v4, v6: ips_v6 };

	let add_ip = function(cand) {
		let s = trim('' + (cand || ''));
		if (!is_blockable_ip(s))
			return;
		if (index(s, ':') >= 0) {
			let l = lc(s);
			if (index(ips_v6, l) < 0 && length(ips_v6) < 64)
				push(ips_v6, l);
		} else {
			if (index(ips_v4, s) < 0 && length(ips_v4) < 64)
				push(ips_v4, s);
		}
	};

	let resip_bin = find_bin(['/usr/bin/resolveip', '/bin/resolveip']);
	if (resip_bin) {
		let raw = run_cmd(resip_bin + ' -t 2 -- ' + dom + ' 2>/dev/null');
		if (raw) {
			let lines = split(raw, '\n');
			for (let i = 0; i < length(lines); i++)
				add_ip(lines[i]);
		}
	}

	if (length(ips_v4) == 0 && length(ips_v6) == 0) {
		let nslookup_bin = find_bin(['/usr/bin/nslookup', '/bin/nslookup']);
		if (nslookup_bin) {
			let raw = run_cmd(nslookup_bin + ' -- ' + dom + ' 2>/dev/null');
			if (raw) {
				let lines = split(raw, '\n');
				let in_answer = false;
				for (let i = 0; i < length(lines); i++) {
					let l = trim(lines[i]);
					if (l == '') continue;
					if (substr(l, 0, 5) == 'Name:') {
						in_answer = true;
						continue;
					}
					if (!in_answer)
						continue;
					let am = match(l, /^Address(?:\s+[0-9]+)?:\s*([^\s#]+)/);
					if (am) {
						let tok = trim(am[1]);
						let v4p = match(tok, /^([0-9]{1,3}(?:\.[0-9]{1,3}){3}):[0-9]+$/);
						if (v4p)
							tok = v4p[1];
						add_ip(tok);
					}
				}
			}
		}
	}

	return { v4: ips_v4, v6: ips_v6 };
}

function is_dom_or_sub(dom, parent) {
	if (dom == parent)
		return true;
	let lp = length(parent);
	let ld = length(dom);
	if (ld > lp + 1 && substr(dom, ld - lp - 1) == ('.' + parent))
		return true;
	return false;
}

function sync_dnsmasq_blocks(global_domains, nftset_map) {
	let dirs = get_active_dnsmasq_conf_dirs();
	let lines = [];
	if (length(global_domains) > 0) {
		push(lines, '# Global DNS sinkhole rules (observatory_qos.uc)');
		for (let i = 0; i < length(global_domains); i++)
			push(lines, 'address=/' + global_domains[i] + '/#');
	}

	let nft_doms = keys(nftset_map || {});
	if (length(nft_doms) > 0) {
		sort(nft_doms);
		push(lines, '# Per-device dnsmasq nftset rules (observatory_qos.uc)');
		for (let i = 0; i < length(nft_doms); i++) {
			let d = nft_doms[i];
			// Skip domains already blocked globally via address=/.../#
			let covered_global = false;
			for (let g = 0; g < length(global_domains); g++) {
				if (is_dom_or_sub(d, global_domains[g])) {
					covered_global = true;
					break;
				}
			}
			if (covered_global)
				continue;

			// Merge parent domain nftsets so longer subdomain rules also populate parent rules
			let merged_bases = [];
			for (let k = 0; k < length(nft_doms); k++) {
				let p = nft_doms[k];
				if (is_dom_or_sub(d, p)) {
					let bases = nftset_map[p] || [];
					for (let b = 0; b < length(bases); b++) {
						if (index(merged_bases, bases[b]) < 0)
							push(merged_bases, bases[b]);
					}
				}
			}

			if (length(merged_bases) > 0) {
				let specs = [];
				for (let b = 0; b < length(merged_bases); b++) {
					push(specs, '4#inet#observatory_qos#' + merged_bases[b] + '_v4');
					push(specs, '6#inet#observatory_qos#' + merged_bases[b] + '_v6');
				}
				push(lines, 'nftset=/' + d + '/' + join(',', specs));
			}
		}
	}

	let new_content = (length(lines) > 0) ? (join('\n', lines) + '\n') : '';
	let changed = false;

	for (let i = 0; i < length(dirs); i++) {
		let d = dirs[i];
		let fp = d + '/' + DNSMASQ_BLOCK_FILENAME;
		let prev = fs.readfile(fp) || '';
		if (new_content != '') {
			if (prev != new_content) {
				let st = fs.stat(d);
				if (!st || st.type != 'directory')
					fs.mkdir(d);
				fs.writefile(fp, new_content);
				changed = true;
			}
		} else {
			if (fs.access(fp, 'r')) {
				fs.unlink(fp);
				changed = true;
			}
		}
	}

	let restart_err = null;
	if (changed && fs.access('/etc/init.d/dnsmasq', 'x')) {
		let p = fs.popen('/etc/init.d/dnsmasq restart 2>&1', 'r');
		if (p) {
			let restart_out = p.read('all');
			let rc = p.close();
			if (rc != 0) {
				restart_err = 'dnsmasq restart failed (code ' + rc + ')' + (restart_out ? (': ' + trim(restart_out)) : '');
			}
		}
	}

	return { changed: changed, error: restart_err };
}

function calc_rate_burst(kbps) {
	let kbs = int((kbps + 7) / 8);
	if (kbs < 1) kbs = 1;
	let burst = int(kbs / 2);
	if (burst < 32) burst = 32;
	if (burst > 2048) burst = 2048;
	return { kbs: kbs, burst: burst };
}

function resolve_mac_map() {
	let map = {};
	let add_mac_ip = function(mac, ip) {
		if (!is_valid_mac(mac) || !is_valid_ip(ip))
			return;
		let ml = lc(mac);
		if (ml == '00:00:00:00:00:00')
			return;
		let li = lc(ip);
		if (substr(li, 0, 4) == 'fe80')
			return;
		if (!exists(map, ml)) map[ml] = [];
		if (index(map[ml], ip) < 0) push(map[ml], ip);
	};

	let dcur = uci.cursor();
	if (dcur && dcur.load('dhcp')) {
		dcur.foreach('dhcp', 'host', function(h) {
			let hip = trim('' + (h.ip || ''));
			if (hip == '') return;
			if (type(h.mac) == 'array') {
				for (let i = 0; i < length(h.mac); i++) {
					let parts = split(trim('' + h.mac[i]), /[ \t,]+/);
					for (let j = 0; j < length(parts); j++)
						add_mac_ip(parts[j], hip);
				}
			} else if (h.mac) {
				let parts = split(trim('' + h.mac), /[ \t,]+/);
				for (let j = 0; j < length(parts); j++)
					add_mac_ip(parts[j], hip);
			}
		});
	}

	let leases = fs.readfile('/tmp/dhcp.leases');
	if (leases) {
		let lines = split(leases, '\n');
		for (let i = 0; i < length(lines); i++) {
			let line = trim(lines[i]);
			if (line == '') continue;
			let parts = split(line, /[ \t]+/);
			if (length(parts) >= 3)
				add_mac_ip(parts[1], parts[2]);
		}
	}
	let arp = fs.readfile('/proc/net/arp');
	if (arp) {
		let lines = split(arp, '\n');
		for (let i = 1; i < length(lines); i++) {
			let line = trim(lines[i]);
			if (line == '') continue;
			let parts = split(line, /[ \t]+/);
			if (length(parts) >= 4)
				add_mac_ip(parts[3], parts[0]);
		}
	}
	let ip_bin = find_bin(['/sbin/ip', '/usr/sbin/ip', '/bin/ip']);
	if (ip_bin) {
		let ncmds = [ip_bin + ' -4 neigh show 2>/dev/null', ip_bin + ' -6 neigh show 2>/dev/null'];
		for (let c = 0; c < length(ncmds); c++) {
			let nraw = run_cmd(ncmds[c]);
			if (!nraw) continue;
			let nlines = split(nraw, '\n');
			for (let i = 0; i < length(nlines); i++) {
				let line = trim(nlines[i]);
				if (line == '') continue;
				if (index(line, 'FAILED') >= 0 || index(line, 'INCOMPLETE') >= 0) continue;
				let parts = split(line, /[ \t]+/);
				let ip = parts[0];
				let lladdr = null;
				for (let j = 1; j < length(parts) - 1; j++) {
					if (parts[j] == 'lladdr') {
						lladdr = parts[j + 1];
						break;
					}
				}
				if (lladdr)
					add_mac_ip(lladdr, ip);
			}
		}
	}
	return map;
}

function parse_hhmm(str) {
	if (type(str) != 'string')
		return null;
	let m = match(trim(str), /^([0-9]{1,2}):([0-9]{2})$/);
	if (!m)
		return null;
	let hh = int(m[1]);
	let mm = int(m[2]);
	if (hh < 0 || hh > 23 || mm < 0 || mm > 59)
		return null;
	return hh * 60 + mm;
}

function day_in_list(day_name, days_str) {
	if (!days_str || trim(days_str) == '')
		return false;
	let norm = lc(trim(days_str));
	if (norm == 'all' || norm == '*')
		return true;
	let parts = split(norm, /[, ]+/);
	return index(parts, day_name) >= 0;
}

function is_rule_currently_active(rule, rnow) {
	if (rule.enabled != '1' && rule.enabled !== true && rule.enabled !== 1)
		return { active: false, reason: 'disabled' };

	let rtype = normalize_rule_type(rule.rule_type);
	if (rtype == 'speed') {
		let dl = int(rule.dl_kbps || 0);
		let ul = int(rule.ul_kbps || 0);
		if (dl <= 0 && ul <= 0)
			return { active: false, reason: 'no_limit' };
	} else if (rtype == 'block_domains') {
		if (length(normalize_domains_list('' + (rule.domains || ''))) == 0)
			return { active: false, reason: 'empty_domains' };
	} else if (rtype == 'block_ports') {
		if (length(normalize_ports_list('' + (rule.ports || ''))) == 0)
			return { active: false, reason: 'empty_ports' };
	}

	if (rule.schedule_enabled != '1' && rule.schedule_enabled !== true && rule.schedule_enabled !== 1)
		return { active: true, reason: 'always' };

	let now_min = (rnow.hour * 60) + rnow.min;
	let today_idx = rnow.wday0; // 0=sun .. 6=sat
	let prev_idx = (today_idx == 0) ? 6 : (today_idx - 1);
	let today_name = WDAY_NAMES[today_idx];
	let prev_name = WDAY_NAMES[prev_idx];

	let start_min = parse_hhmm(rule.start_time || '00:00');
	let end_min = parse_hhmm(rule.end_time || '23:59');
	if (start_min == null || end_min == null)
		return { active: true, reason: 'always' };

	// If start_time == end_time, the window is zero duration (inactive)
	if (start_min == end_min) {
		return { active: false, reason: 'outside_schedule' };
	}

	// Standard daytime window: [start_min, end_min) on selected days.
	// Note: Cron runs once a minute (* * * * *). An interval [start_min, end_min) is inclusive of the start
	// minute (e.g. 09:00) and exclusive of the end minute (at 17:00 the rule deactivates).
	if (start_min < end_min) {
		if (now_min >= start_min && now_min < end_min && day_in_list(today_name, rule.days))
			return { active: true, reason: 'scheduled_active' };
		return { active: false, reason: 'outside_schedule' };
	}

	// Overnight window (e.g. 22:00 -> 07:00):
	// Active if current minute is in evening part of today (if today is in days),
	// or in morning part of today (if previous evening was in days).
	if (now_min >= start_min && day_in_list(today_name, rule.days))
		return { active: true, reason: 'scheduled_active' };
	if (now_min < end_min && day_in_list(prev_name, rule.days))
		return { active: true, reason: 'scheduled_active' };

	return { active: false, reason: 'outside_schedule' };
}

function get_cron_line() {
	let ucode_bin = find_bin(['/usr/bin/ucode', '/bin/ucode', '/usr/local/bin/ucode']) || '/usr/bin/ucode';
	return '* * * * * ' + ucode_bin + ' ' + CRON_TAG + ' cron >/dev/null 2>&1';
}

function sync_cron(has_scheduled) {
	let cron_line = get_cron_line();
	let existing = fs.readfile(CRON_FILE) || '';
	let lines = split(existing, '\n');
	let kept = [];
	let found = false;

	for (let i = 0; i < length(lines); i++) {
		let l = trim(lines[i]);
		if (l == '') continue;
		if (index(l, CRON_TAG) >= 0) {
			found = true;
			if (has_scheduled)
				push(kept, cron_line);
		} else {
			push(kept, lines[i]);
		}
	}

	if (has_scheduled && !found)
		push(kept, cron_line);

	let new_content = length(kept) > 0 ? (join('\n', kept) + '\n') : '';
	if (new_content != existing) {
		let st = fs.stat('/etc/crontabs');
		if (!st || st.type != 'directory')
			fs.mkdir('/etc/crontabs');
		fs.writefile(CRON_FILE, new_content);
		if (fs.access('/etc/init.d/cron', 'x')) {
			if (has_scheduled) {
				system(['/etc/init.d/cron', 'enable']);
				system(['/etc/init.d/cron', 'restart']);
			} else {
				system(['/etc/init.d/cron', 'reload']);
			}
		}
	} else if (has_scheduled && fs.access('/etc/init.d/cron', 'x')) {
		let rc = system(['/etc/init.d/cron', 'running']);
		if (rc != 0) {
			system(['/etc/init.d/cron', 'enable']);
			system(['/etc/init.d/cron', 'start']);
		}
	}
}

function ipv4_to_network_cidr(ip, pfx) {
	if (!is_valid_ipv4(ip) || pfx < 1 || pfx > 32)
		return null;
	let parts = split(ip, '.');
	let addr = ((int(parts[0]) & 0xff) << 24) |
		((int(parts[1]) & 0xff) << 16) |
		((int(parts[2]) & 0xff) << 8) |
		(int(parts[3]) & 0xff);
	let mask = (0xffffffff << (32 - pfx)) & 0xffffffff;
	let net = addr & mask;
	return sprintf('%d.%d.%d.%d/%d',
		(net >> 24) & 0xff,
		(net >> 16) & 0xff,
		(net >> 8) & 0xff,
		net & 0xff,
		pfx);
}

function netmask_to_prefix(mask_str) {
	if (!is_valid_ipv4(mask_str))
		return null;
	let parts = split(mask_str, '.');
	let bits = 0;
	let zero_seen = false;
	for (let i = 0; i < 4; i++) {
		let oct = int(parts[i]);
		for (let b = 7; b >= 0; b--) {
			let on = ((oct >> b) & 1) == 1;
			if (on) {
				if (zero_seen)
					return null;
				bits++;
			} else {
				zero_seen = true;
			}
		}
	}
	return bits;
}

function detect_lan_context() {
	let lan_ifaces = [];
	let lan_nets = [];
	let lan_v4 = [];
	let lan_v6 = [];
	let add_uniq = function(arr, val) {
		if (!val || val == '')
			return;
		if (index(arr, val) < 0)
			push(arr, val);
	};

	let ucur = uci.cursor();
	if (ucur && ucur.load('firewall')) {
		ucur.foreach('firewall', 'zone', function(z) {
			if (lc(trim('' + (z.name || ''))) != 'lan')
				return;
			if (type(z.network) == 'array') {
				for (let i = 0; i < length(z.network); i++)
					add_uniq(lan_nets, trim('' + z.network[i]));
			} else if (z.network) {
				let parts = split(trim('' + z.network), /[ \t,]+/);
				for (let i = 0; i < length(parts); i++)
					add_uniq(lan_nets, parts[i]);
			}
			if (type(z.device) == 'array') {
				for (let i = 0; i < length(z.device); i++)
					add_uniq(lan_ifaces, trim('' + z.device[i]));
			} else if (z.device) {
				let parts = split(trim('' + z.device), /[ \t,]+/);
				for (let i = 0; i < length(parts); i++)
					add_uniq(lan_ifaces, parts[i]);
			}
		});
	}
	if (length(lan_nets) == 0)
		push(lan_nets, 'lan');

	let ncur = uci.cursor();
	if (ncur && ncur.load('network')) {
		for (let i = 0; i < length(lan_nets); i++) {
			let nname = lan_nets[i];
			let sec = ncur.get_all('network', nname);
			if (type(sec) != 'object')
				continue;
			let dev = trim('' + (sec.device || sec.ifname || ''));
			if (dev != '') {
				let parts = split(dev, /[ \t,]+/);
				for (let j = 0; j < length(parts); j++) {
					let d = trim(parts[j]);
					if (d != '' && d != 'lo')
						add_uniq(lan_ifaces, d);
				}
			} else if (sec.type == 'bridge' || nname == 'lan') {
				add_uniq(lan_ifaces, 'br-' + nname);
			}
			if (sec.ipaddr && is_valid_ipv4('' + sec.ipaddr)) {
				let pfx = sec.netmask ? netmask_to_prefix('' + sec.netmask) : 24;
				if (pfx != null && pfx >= 1 && pfx <= 32) {
					let cidr = ipv4_to_network_cidr('' + sec.ipaddr, pfx);
					if (cidr && substr(cidr, 0, 4) != '127.' && substr(cidr, 0, 8) != '169.254.')
						add_uniq(lan_v4, cidr);
				}
			}
			if (sec.ip6addr && is_valid_cidr('' + sec.ip6addr)) {
				let c6 = lc(trim('' + sec.ip6addr));
				if (substr(c6, 0, 4) != 'fe80' && substr(c6, 0, 2) != 'ff' && c6 != '::/0')
					add_uniq(lan_v6, c6);
			}
		}
	}

	if (length(lan_ifaces) == 0)
		push(lan_ifaces, 'br-lan');

	let ip_bin = find_bin(['/sbin/ip', '/usr/sbin/ip', '/bin/ip']);
	if (ip_bin) {
		for (let i = 0; i < length(lan_ifaces); i++) {
			let ifn = lan_ifaces[i];
			if (!match(ifn, /^[a-zA-Z0-9._-]+$/))
				continue;
			let r4 = run_cmd(ip_bin + ' -4 -o addr show dev ' + ifn + ' 2>/dev/null');
			if (r4) {
				let lines = split(r4, '\n');
				for (let j = 0; j < length(lines); j++) {
					let am = match(lines[j], /\binet\s+([0-9.]+)\/([0-9]{1,2})\b/);
					if (am) {
						let cidr = ipv4_to_network_cidr(am[1], int(am[2]));
						if (cidr && substr(cidr, 0, 4) != '127.' && substr(cidr, 0, 8) != '169.254.')
							add_uniq(lan_v4, cidr);
					}
				}
			}
			let r6 = run_cmd(ip_bin + ' -6 -o route show dev ' + ifn + ' proto kernel 2>/dev/null');
			if (r6) {
				let lines = split(r6, '\n');
				for (let j = 0; j < length(lines); j++) {
					let l = trim(lines[j]);
					if (l == '' || substr(l, 0, 7) == 'default')
						continue;
					let toks = split(l, /[ \t]+/);
					let pfx6 = lc(trim(toks[0] || ''));
					if (pfx6 != '' && is_valid_cidr(pfx6) &&
						substr(pfx6, 0, 4) != 'fe80' && substr(pfx6, 0, 2) != 'ff' && pfx6 != '::/0') {
						add_uniq(lan_v6, pfx6);
					}
				}
			}
		}
	}

	return {
		lan_ifaces: lan_ifaces,
		lan_v4: lan_v4,
		lan_v6: lan_v6
	};
}

function read_trimmed_qos(path) {
	let content = fs.readfile(path);
	if (content == null)
		return null;
	return trim(content);
}

function normalize_qos_engine(raw) {
	let qe = lc(trim('' + (raw || 'auto')));
	if (qe == 'tc' || qe == 'nft')
		return qe;
	return 'auto';
}

function write_json_atomic(path, obj) {
	let tmp = path + '.tmp';
	let txt = sprintf('%J', obj);
	try {
		fs.writefile(tmp, txt);
		if (fs.rename(tmp, path) != true)
			fs.writefile(path, txt);
	} catch (e) {}
}

function read_json_safe(path) {
	let raw = fs.readfile(path);
	if (!raw || trim(raw) == '')
		return null;
	try {
		let obj = json(raw);
		if (type(obj) == 'object')
			return obj;
	} catch (e) {}
	return null;
}

function check_kmod_avail(mod_name, proc_mods, kver, modprobe_bin) {
	if (fs.stat('/sys/module/' + mod_name) != null)
		return true;
	if (proc_mods) {
		let lines = split(proc_mods, '\n');
		let pfx = mod_name + ' ';
		let pfx_len = length(pfx);
		for (let i = 0; i < length(lines); i++) {
			if (substr(lines[i], 0, pfx_len) == pfx)
				return true;
		}
	}
	if (kver && kver != '') {
		let exts = ['.ko', '.ko.gz', '.ko.xz', '.ko.zst'];
		for (let i = 0; i < length(exts); i++) {
			if (fs.access('/lib/modules/' + kver + '/' + mod_name + exts[i], 'r'))
				return true;
		}
		let builtin = fs.readfile('/lib/modules/' + kver + '/modules.builtin');
		if (builtin && index(builtin, '/' + mod_name + '.ko') >= 0)
			return true;
	}
	if (modprobe_bin && system([modprobe_bin, '-n', '-q', mod_name]) == 0)
		return true;
	return false;
}

function probe_tc_capabilities(tc_bin) {
	if (!tc_bin) {
		return {
			has_tc: false,
			has_htb: false,
			has_fq_codel: false,
			has_cake: false,
			has_cls_fw: false,
			has_ifb: false,
			ready: false,
			reason: 'tc binary not found'
		};
	}

	let htb_help = run_cmd(tc_bin + ' qdisc add htb help 2>&1') || '';
	let fqc_help = run_cmd(tc_bin + ' qdisc add fq_codel help 2>&1') || '';
	let cake_help = run_cmd(tc_bin + ' qdisc add cake help 2>&1') || '';
	let fw_help = run_cmd(tc_bin + ' filter add fw help 2>&1') || '';

	let tc_htb_ok = (index(htb_help, 'htb') >= 0 && index(htb_help, 'Unknown') < 0 && index(htb_help, 'Cannot find') < 0);
	let tc_fqc_ok = (index(fqc_help, 'fq_codel') >= 0 && index(fqc_help, 'Unknown') < 0 && index(fqc_help, 'Cannot find') < 0);
	let tc_cake_ok = (index(cake_help, 'cake') >= 0 && index(cake_help, 'Unknown') < 0 && index(cake_help, 'Cannot find') < 0);
	let tc_fw_ok = ((index(fw_help, 'classid') >= 0 || index(fw_help, 'fw') >= 0) && index(fw_help, 'Unknown') < 0 && index(fw_help, 'Cannot find') < 0);

	let proc_mods = fs.readfile('/proc/modules');
	let kver = read_trimmed_qos('/proc/sys/kernel/osrelease') || '';
	let modprobe_bin = find_bin(['/sbin/modprobe', '/usr/sbin/modprobe', '/bin/modprobe']);
	let has_mod_dir = (kver != '' && fs.stat('/lib/modules/' + kver) != null);

	let has_htb = tc_htb_ok;
	let has_fq_codel = tc_fqc_ok;
	let has_cake = tc_cake_ok;
	let has_cls_fw = tc_fw_ok;
	let has_ifb = false;

	if (has_mod_dir || proc_mods) {
		if (tc_htb_ok)
			has_htb = check_kmod_avail('sch_htb', proc_mods, kver, modprobe_bin);
		if (tc_fqc_ok)
			has_fq_codel = check_kmod_avail('sch_fq_codel', proc_mods, kver, modprobe_bin);
		if (tc_cake_ok)
			has_cake = check_kmod_avail('sch_cake', proc_mods, kver, modprobe_bin);
		if (tc_fw_ok)
			has_cls_fw = check_kmod_avail('cls_fw', proc_mods, kver, modprobe_bin);
		has_ifb = check_kmod_avail('ifb', proc_mods, kver, modprobe_bin);
	}

	let ready = (has_htb && has_cls_fw);
	let reason = null;
	if (!ready) {
		let missing = [];
		if (!has_htb) push(missing, 'sch_htb');
		if (!has_cls_fw) push(missing, 'cls_fw');
		reason = 'Missing kernel/tc support: ' + join(', ', missing);
	}

	return {
		has_tc: true,
		has_htb: has_htb,
		has_fq_codel: has_fq_codel,
		has_cake: has_cake,
		has_cls_fw: has_cls_fw,
		has_ifb: has_ifb,
		ready: ready,
		reason: reason
	};
}

function is_live_qos_dev(dev) {
	if (!dev || dev == '' || dev == 'lo' || !match(dev, /^[a-zA-Z0-9._-]+$/))
		return false;
	if (fs.stat('/sys/class/net/' + dev) == null)
		return false;
	let op = lc(read_trimmed_qos('/sys/class/net/' + dev + '/operstate') || '');
	if (op == 'down')
		return false;
	return true;
}

function detect_qos_egress_devs(lan_ctx) {
	let dl_devs = [];
	let dl_seen = {};
	let ul_devs = [];
	let ul_seen = {};

	let add_dl = function(d) {
		if (!is_live_qos_dev(d) || exists(dl_seen, d))
			return;
		dl_seen[d] = true;
		push(dl_devs, d);
	};

	for (let i = 0; i < length(lan_ctx.lan_ifaces || []); i++)
		add_dl(lan_ctx.lan_ifaces[i]);
	if (length(dl_devs) == 0 && is_live_qos_dev('br-lan'))
		add_dl('br-lan');

	let add_ul = function(d) {
		if (!is_live_qos_dev(d) || exists(dl_seen, d) || exists(ul_seen, d))
			return;
		if (fs.stat('/sys/class/net/' + d + '/bridge') != null)
			return;
		ul_seen[d] = true;
		push(ul_devs, d);
	};

	let ip_bin = find_bin(['/sbin/ip', '/usr/sbin/ip', '/bin/ip']);
	if (ip_bin) {
		let rcmds = [ip_bin + ' -4 route show default 2>/dev/null', ip_bin + ' -6 route show default 2>/dev/null'];
		for (let c = 0; c < length(rcmds); c++) {
			let raw = run_cmd(rcmds[c]);
			if (!raw) continue;
			let lines = split(raw, '\n');
			for (let i = 0; i < length(lines); i++) {
				let dm = match(lines[i], /\bdev[ \t]+([^ \t\n]+)/);
				if (dm)
					add_ul(trim(dm[1]));
			}
		}
	}

	let wan_nets = [];
	let fw_cur = uci.cursor();
	if (fw_cur && fw_cur.load('firewall')) {
		fw_cur.foreach('firewall', 'zone', function(z) {
			let zn = lc(trim('' + (z.name || '')));
			if (zn != 'wan' && substr(zn, 0, 3) != 'wan')
				return;
			if (type(z.network) == 'array') {
				for (let i = 0; i < length(z.network); i++)
					push(wan_nets, trim('' + z.network[i]));
			} else if (z.network) {
				let parts = split(trim('' + z.network), /[ \t,]+/);
				for (let i = 0; i < length(parts); i++)
					push(wan_nets, parts[i]);
			}
			if (type(z.device) == 'array') {
				for (let i = 0; i < length(z.device); i++)
					add_ul(trim('' + z.device[i]));
			} else if (z.device) {
				let parts = split(trim('' + z.device), /[ \t,]+/);
				for (let i = 0; i < length(parts); i++)
					add_ul(parts[i]);
			}
		});
	}

	let ncur = uci.cursor();
	if (ncur && ncur.load('network')) {
		for (let i = 0; i < length(wan_nets); i++) {
			let nn = wan_nets[i];
			if (!nn || nn == '') continue;
			let sec = ncur.get_all('network', nn);
			if (type(sec) != 'object')
				continue;
			if (sec.proto == 'pppoe')
				add_ul('pppoe-' + nn);
			let dev = trim('' + (sec.device || sec.ifname || ''));
			if (dev != '') {
				let parts = split(dev, /[ \t,]+/);
				for (let j = 0; j < length(parts); j++)
					add_ul(trim(parts[j]));
			}
		}
	}

	return { dl_devs: dl_devs, ul_devs: ul_devs };
}

function run_tc(cmd) {
	let raw = run_cmd(cmd + ' 2>&1; printf "\n__RC:%d\n" $?');
	let rc = -1;
	let detail = '';
	if (raw) {
		let sp = split(raw, '__RC:');
		if (length(sp) >= 2) {
			detail = trim(sp[0]);
			rc = int(trim(sp[length(sp) - 1]));
		} else {
			detail = trim(raw);
		}
	}
	return { ok: (rc == 0), rc: rc, detail: detail };
}

function is_sm_managed_tc_dev(tc_bin, dev) {
	if (!tc_bin || !dev || !match(dev, /^[a-zA-Z0-9._-]+$/))
		return false;
	let raw = run_cmd(tc_bin + ' qdisc show dev ' + dev + ' 2>/dev/null') || '';
	if (index(raw, 'qdisc htb 1: root') < 0)
		return false;
	return (index(raw, 'default 999') >= 0 || index(raw, 'default 0x999') >= 0);
}

function has_third_party_qdisc(tc_bin, dev) {
	if (!tc_bin || !dev || !match(dev, /^[a-zA-Z0-9._-]+$/))
		return false;
	let raw = run_cmd(tc_bin + ' qdisc show dev ' + dev + ' 2>/dev/null') || '';
	let lines = split(raw, '\n');
	for (let i = 0; i < length(lines); i++) {
		let l = trim(lines[i]);
		if (index(l, ' root ') < 0)
			continue;
		if (is_sm_managed_tc_dev(tc_bin, dev))
			return false;
		if (match(l, /^qdisc[ \t]+(noqueue|fq_codel|pfifo_fast|mq|prio|clsact)[ \t]+0:[ \t]+root/))
			return false;
		if (match(l, /^qdisc[ \t]+(htb|cake|hfsc|tbf|netem)[ \t]+/))
			return true;
	}
	return false;
}

function cleanup_tc_devs(tc_bin, ip_bin, extra_devs) {
	let saved = read_json_safe(TC_DEVS_PATH);
	let devs = [];
	let seen = {};
	let saved_set = {};
	let add_d = function(d, from_saved) {
		if (!d || d == '' || !match(d, /^[a-zA-Z0-9._-]+$/))
			return;
		if (from_saved)
			saved_set[d] = true;
		if (!exists(seen, d)) {
			seen[d] = true;
			push(devs, d);
		}
	};

	if (saved && type(saved.devs) == 'array') {
		for (let i = 0; i < length(saved.devs); i++)
			add_d(saved.devs[i], true);
	}
	if (type(extra_devs) == 'array') {
		for (let i = 0; i < length(extra_devs); i++)
			add_d(extra_devs[i], false);
	}

	if (tc_bin) {
		for (let i = 0; i < length(devs); i++) {
			let d = devs[i];
			if (d == 'ifb_sm0') {
				run_cmd(tc_bin + ' qdisc del dev ifb_sm0 root >/dev/null 2>&1');
				if (ip_bin) {
					run_cmd(ip_bin + ' link set dev ifb_sm0 down >/dev/null 2>&1');
					run_cmd(ip_bin + ' link del dev ifb_sm0 >/dev/null 2>&1');
				}
			} else if (exists(saved_set, d) || is_sm_managed_tc_dev(tc_bin, d)) {
				run_cmd(tc_bin + ' qdisc del dev ' + d + ' root >/dev/null 2>&1');
			}
		}
		if (saved && type(saved.ifb_wan_devs) == 'array') {
			for (let i = 0; i < length(saved.ifb_wan_devs); i++) {
				let wd = saved.ifb_wan_devs[i];
				if (wd && match(wd, /^[a-zA-Z0-9._-]+$/))
					run_cmd(tc_bin + ' qdisc del dev ' + wd + ' ingress >/dev/null 2>&1');
			}
		}
	}

	if (fs.access(TC_DEVS_PATH, 'r'))
		fs.unlink(TC_DEVS_PATH);
	if (fs.access(TC_SIG_PATH, 'r'))
		fs.unlink(TC_SIG_PATH);
}

function get_dev_link_mbit(dev) {
	let sp = int(read_trimmed_qos('/sys/class/net/' + dev + '/speed') || '0');
	if (sp > 1000 && sp <= 100000)
		return sp;
	return 1000;
}

function setup_tc_device(tc_bin, dev, rules_for_dir, dir_key, tc_caps) {
	let link_mbit = get_dev_link_mbit(dev);
	let def_mbit = int(link_mbit / 2);
	if (def_mbit < 100) def_mbit = 100;

	run_cmd(tc_bin + ' qdisc del dev ' + dev + ' root >/dev/null 2>&1');

	let r = run_tc(tc_bin + ' qdisc replace dev ' + dev + ' root handle 1: htb default 999 r2q 100');
	if (!r.ok) return r;

	r = run_tc(sprintf('%s class replace dev %s parent 1: classid 1:1000 htb rate %dmbit ceil %dmbit', tc_bin, dev, link_mbit, link_mbit));
	if (!r.ok) return r;

	r = run_tc(sprintf('%s class replace dev %s parent 1:1000 classid 1:999 htb rate %dmbit ceil %dmbit', tc_bin, dev, def_mbit, link_mbit));
	if (!r.ok) return r;

	let leaf_qdisc = tc_caps.has_fq_codel ? 'fq_codel' : (tc_caps.has_cake ? 'cake' : null);
	if (leaf_qdisc) {
		let lr = run_tc(tc_bin + ' qdisc replace dev ' + dev + ' parent 1:999 handle 999: ' + leaf_qdisc);
		if (!lr.ok && leaf_qdisc == 'fq_codel' && tc_caps.has_cake)
			run_tc(tc_bin + ' qdisc replace dev ' + dev + ' parent 1:999 handle 999: cake');
	}

	for (let i = 0; i < length(rules_for_dir); i++) {
		let item = rules_for_dir[i];
		let kbps = (dir_key == 'dl') ? item.dl_kbps : item.ul_kbps;
		if (kbps <= 0)
			continue;
		let hex_id = sprintf('%x', item.tc_id);
		let q_handle = sprintf('%x:', 0x1000 + item.tc_id);
		let mark_hex = sprintf('0x%08x', item.tc_id << CT_MARK_SHIFT);
		let q_opt = (kbps < 1200) ? ' quantum 1500' : '';

		r = run_tc(sprintf('%s class replace dev %s parent 1:1000 classid 1:%s htb rate %dkbit ceil %dkbit%s',
			tc_bin, dev, hex_id, kbps, kbps, q_opt));
		if (!r.ok) return r;

		if (leaf_qdisc) {
			r = run_tc(sprintf('%s qdisc replace dev %s parent 1:%s handle %s %s',
				tc_bin, dev, hex_id, q_handle, leaf_qdisc));
			if (!r.ok) return r;
		}

		r = run_tc(sprintf('%s filter replace dev %s parent 1: protocol all prio 10 handle %s/%s fw classid 1:%s',
			tc_bin, dev, mark_hex, CT_MARK_MASK_HEX, hex_id));
		if (!r.ok) return r;
	}

	return { ok: true, rc: 0, detail: '' };
}

function apply_tc_plan(tc_bin, ip_bin, tc_caps, dl_devs, ul_devs, dl_rules, ul_rules, use_ifb_dl, force_reload) {
	let targets = [];
	let active_devs = [];
	let ifb_wan_devs = [];

	if (length(dl_rules) > 0) {
		if (use_ifb_dl) {
			push(targets, { dev: 'ifb_sm0', rules: dl_rules, dir: 'dl', is_ifb: true, wan_devs: ul_devs });
			push(active_devs, 'ifb_sm0');
			for (let i = 0; i < length(ul_devs); i++)
				push(ifb_wan_devs, ul_devs[i]);
		} else {
			for (let i = 0; i < length(dl_devs); i++) {
				push(targets, { dev: dl_devs[i], rules: dl_rules, dir: 'dl', is_ifb: false });
				push(active_devs, dl_devs[i]);
			}
		}
	}
	if (length(ul_rules) > 0) {
		for (let i = 0; i < length(ul_devs); i++) {
			push(targets, { dev: ul_devs[i], rules: ul_rules, dir: 'ul', is_ifb: false });
			push(active_devs, ul_devs[i]);
		}
	}

	if (length(targets) == 0) {
		cleanup_tc_devs(tc_bin, ip_bin, []);
		return { ok: true, tc_devs: [], error: null };
	}

	let sig_parts = [tc_caps.has_fq_codel ? 'fqc' : (tc_caps.has_cake ? 'cake' : 'fifo')];
	for (let i = 0; i < length(targets); i++) {
		let t = targets[i];
		let rs = [];
		for (let j = 0; j < length(t.rules); j++) {
			let r = t.rules[j];
			push(rs, r.tc_id + ':' + ((t.dir == 'dl') ? r.dl_kbps : r.ul_kbps));
		}
		push(sig_parts, t.dev + '(' + t.dir + ')=' + join(',', rs));
	}
	let tc_sig = join('|', sig_parts);

	if (!force_reload && fs.readfile(TC_SIG_PATH) == tc_sig) {
		let all_live = true;
		for (let i = 0; i < length(active_devs); i++) {
			if (!is_sm_managed_tc_dev(tc_bin, active_devs[i])) {
				all_live = false;
				break;
			}
		}
		if (all_live)
			return { ok: true, tc_devs: active_devs, error: null };
	}

	let saved = read_json_safe(TC_DEVS_PATH);
	let saved_set = {};
	if (saved && type(saved.devs) == 'array') {
		for (let i = 0; i < length(saved.devs); i++)
			saved_set[saved.devs[i]] = true;
	}

	for (let i = 0; i < length(active_devs); i++) {
		let d = active_devs[i];
		if (d != 'ifb_sm0' && !exists(saved_set, d) && has_third_party_qdisc(tc_bin, d)) {
			return { ok: false, tc_devs: [], error: 'Third-party qdisc active on ' + d };
		}
	}

	cleanup_tc_devs(tc_bin, ip_bin, active_devs);

	for (let i = 0; i < length(targets); i++) {
		let t = targets[i];
		if (t.is_ifb) {
			if (!ip_bin) {
				cleanup_tc_devs(tc_bin, ip_bin, active_devs);
				return { ok: false, tc_devs: [], error: 'ip binary required for ifb fallback' };
			}
			let ir = run_tc(ip_bin + ' link add name ifb_sm0 type ifb');
			if (!ir.ok) {
				cleanup_tc_devs(tc_bin, ip_bin, active_devs);
				return { ok: false, tc_devs: [], error: 'ifb create failed: ' + ir.detail };
			}
			ir = run_tc(ip_bin + ' link set dev ifb_sm0 up');
			if (!ir.ok) {
				cleanup_tc_devs(tc_bin, ip_bin, active_devs);
				return { ok: false, tc_devs: [], error: 'ifb up failed: ' + ir.detail };
			}
			for (let w = 0; w < length(t.wan_devs); w++) {
				let wd = t.wan_devs[w];
				let wr = run_tc(tc_bin + ' qdisc replace dev ' + wd + ' handle ffff: ingress');
				if (!wr.ok) {
					cleanup_tc_devs(tc_bin, ip_bin, active_devs);
					return { ok: false, tc_devs: [], error: 'ingress qdisc failed on ' + wd + ': ' + wr.detail };
				}
				wr = run_tc(tc_bin + ' filter replace dev ' + wd + ' parent ffff: protocol all matchall action connmark action mirred egress redirect dev ifb_sm0');
				if (!wr.ok) {
					cleanup_tc_devs(tc_bin, ip_bin, active_devs);
					return { ok: false, tc_devs: [], error: 'ifb mirred redirect failed on ' + wd + ': ' + wr.detail };
				}
			}
		}

		let res = setup_tc_device(tc_bin, t.dev, t.rules, t.dir, tc_caps);
		if (!res.ok) {
			cleanup_tc_devs(tc_bin, ip_bin, active_devs);
			return { ok: false, tc_devs: [], error: 'tc setup failed on ' + t.dev + ': ' + (res.detail || ('code ' + res.rc)) };
		}
	}

	write_tc_devs_state({ devs: active_devs, ifb_wan_devs: ifb_wan_devs });
	fs.writefile(TC_SIG_PATH, tc_sig);
	return { ok: true, tc_devs: active_devs, error: null };
}

function write_tc_devs_state(st) {
	write_json_atomic(TC_DEVS_PATH, st);
}

function emit_directional_speed_rules(nft_fwd_rules, limit_defs, item, use_tc_mode, lan_ctx) {
	let pfx = '';
	if (item.target_is_mac && item.mac_mark_match)
		pfx = item.mac_mark_match + ' ';
	if (use_tc_mode && item.is_all)
		pfx += 'meta mark & ' + CT_MARK_MASK_HEX + ' == 0 ';

	let mark_hex = sprintf('0x%08x', item.tc_id << CT_MARK_SHIFT);
	let dl_act = null;
	let ul_act = null;
	if (use_tc_mode) {
		if (item.dl_kbps > 0)
			dl_act = item.cnt_stmt + 'meta mark set meta mark & ' + CT_MARK_CLEAR_HEX + ' | ' + mark_hex;
		if (item.ul_kbps > 0)
			ul_act = item.cnt_stmt + 'meta mark set meta mark & ' + CT_MARK_CLEAR_HEX + ' | ' + mark_hex;
	} else {
		if (item.dl_kbps > 0) {
			let rb_dl = calc_rate_burst(item.dl_kbps);
			let dl_name = 'sm_lim_dl_' + item.rule_seq;
			push(limit_defs, { name: dl_name, kbs: rb_dl.kbs, burst: rb_dl.burst });
			dl_act = 'limit name "' + dl_name + '" ' + item.cnt_stmt + 'drop';
		}
		if (item.ul_kbps > 0) {
			let rb_ul = calc_rate_burst(item.ul_kbps);
			let ul_name = 'sm_lim_ul_' + item.rule_seq;
			push(limit_defs, { name: ul_name, kbs: rb_ul.kbs, burst: rb_ul.burst });
			ul_act = 'limit name "' + ul_name + '" ' + item.cnt_stmt + 'drop';
		}
	}

	if (item.is_all || (item.target_is_mac && item.mac_mark_match)) {
		let has_v4 = length(lan_ctx.lan_v4) > 0;
		let has_v6 = length(lan_ctx.lan_v6) > 0;
		if (has_v4) {
			if (dl_act)
				push(nft_fwd_rules, sprintf('\t\t%sip saddr != @lan_v4 ip daddr @lan_v4 %s', pfx, dl_act));
			if (ul_act)
				push(nft_fwd_rules, sprintf('\t\t%sip saddr @lan_v4 ip daddr != @lan_v4 %s', pfx, ul_act));
		}
		if (has_v6) {
			if (dl_act)
				push(nft_fwd_rules, sprintf('\t\t%sip6 saddr != @lan_v6 ip6 daddr @lan_v6 %s', pfx, dl_act));
			if (ul_act)
				push(nft_fwd_rules, sprintf('\t\t%sip6 saddr @lan_v6 ip6 daddr != @lan_v6 %s', pfx, ul_act));
		}
		if (!has_v4 && !has_v6) {
			if (length(lan_ctx.lan_ifaces) > 0) {
				let if_set = '{ "' + join('", "', lan_ctx.lan_ifaces) + '" }';
				if (dl_act)
					push(nft_fwd_rules, sprintf('\t\t%soifname %s iifname != %s %s', pfx, if_set, if_set, dl_act));
				if (ul_act)
					push(nft_fwd_rules, sprintf('\t\t%siifname %s oifname != %s %s', pfx, if_set, if_set, ul_act));
			} else {
				if (dl_act)
					push(nft_fwd_rules, sprintf('\t\t%sct direction reply %s', pfx, dl_act));
				if (ul_act)
					push(nft_fwd_rules, sprintf('\t\t%sct direction original %s', pfx, ul_act));
			}
		}
		return true;
	}

	for (let i = 0; i < length(item.ips); i++) {
		let ip = item.ips[i];
		let fam = (index(ip, ':') >= 0) ? 'ip6' : 'ip';
		if (dl_act)
			push(nft_fwd_rules, sprintf('\t\t%s daddr %s %s', fam, ip, dl_act));
		if (ul_act)
			push(nft_fwd_rules, sprintf('\t\t%s saddr %s %s', fam, ip, ul_act));
	}
	return false;
}

function build_nft_script_and_sig(has_table_items, counter_defs, limit_defs, need_doh_sets, need_lan_sets, lan_ctx, dom_set_defs, nft_prerouting_rules, nft_input_rules, nft_fwd_rules, qos_engine_active) {
	let set_names = [];
	for (let i = 0; i < length(dom_set_defs); i++)
		push(set_names, dom_set_defs[i].set_v4 + ',' + dom_set_defs[i].set_v6);
	let limit_sig = [];
	for (let i = 0; i < length(limit_defs); i++)
		push(limit_sig, limit_defs[i].name + ':' + limit_defs[i].kbs + ':' + limit_defs[i].burst);
	let rules_sig = join('|', [
		qos_engine_active || 'nft_police',
		need_doh_sets ? '1' : '0',
		need_lan_sets ? ('1:' + join(',', lan_ctx.lan_v4) + ':' + join(',', lan_ctx.lan_v6) + ':' + join(',', lan_ctx.lan_ifaces)) : '0',
		join(',', counter_defs),
		join(',', limit_sig),
		join(',', set_names),
		join('\n', nft_prerouting_rules),
		join('\n', nft_input_rules),
		join('\n', nft_fwd_rules)
	]);

	let script = 'table inet observatory_qos\ndelete table inet observatory_qos\n';
	if (has_table_items) {
		script += 'table inet observatory_qos {\n';
		for (let i = 0; i < length(counter_defs); i++)
			script += '\tcounter ' + counter_defs[i] + ' {}\n';
		for (let i = 0; i < length(limit_defs); i++) {
			let ld = limit_defs[i];
			script += sprintf('\tlimit %s {\n\t\trate over %d kbytes/second burst %d kbytes\n\t}\n', ld.name, ld.kbs, ld.burst);
		}
		if (need_lan_sets) {
			if (length(lan_ctx.lan_v4) > 0)
				script += '\tset lan_v4 {\n\t\ttype ipv4_addr\n\t\tflags interval\n\t\tauto-merge\n\t\telements = { ' + join(', ', lan_ctx.lan_v4) + ' }\n\t}\n';
			if (length(lan_ctx.lan_v6) > 0)
				script += '\tset lan_v6 {\n\t\ttype ipv6_addr\n\t\tflags interval\n\t\tauto-merge\n\t\telements = { ' + join(', ', lan_ctx.lan_v6) + ' }\n\t}\n';
		}
		if (need_doh_sets) {
			script += '\tset doh_v4 {\n\t\ttype ipv4_addr\n\t\telements = { ' + join(', ', DOH_IPV4_LIST) + ' }\n\t}\n';
			script += '\tset doh_v6 {\n\t\ttype ipv6_addr\n\t\telements = { ' + join(', ', DOH_IPV6_LIST) + ' }\n\t}\n';
		}
		for (let i = 0; i < length(dom_set_defs); i++) {
			let ds = dom_set_defs[i];
			script += '\tset ' + ds.set_v4 + ' {\n\t\ttype ipv4_addr\n\t\tflags timeout\n\t\ttimeout 2h\n';
			if (length(ds.v4) > 0)
				script += '\t\telements = { ' + join(', ', ds.v4) + ' }\n';
			script += '\t}\n';
			script += '\tset ' + ds.set_v6 + ' {\n\t\ttype ipv6_addr\n\t\tflags timeout\n\t\ttimeout 2h\n';
			if (length(ds.v6) > 0)
				script += '\t\telements = { ' + join(', ', ds.v6) + ' }\n';
			script += '\t}\n';
		}
		if (length(nft_prerouting_rules) > 0) {
			script += '\tchain prerouting_qos {\n';
			script += '\t\ttype filter hook prerouting priority -15; policy accept;\n';
			script += join('\n', nft_prerouting_rules) + '\n';
			script += '\t}\n';
		}
		if (length(nft_input_rules) > 0) {
			script += '\tchain input_qos {\n';
			script += '\t\ttype filter hook input priority -10; policy accept;\n';
			script += '\t\tiifname "lo" accept\n';
			script += join('\n', nft_input_rules) + '\n';
			script += '\t}\n';
		}
		if (length(nft_fwd_rules) > 0) {
			script += '\tchain forward_qos {\n';
			script += '\t\ttype filter hook forward priority -10; policy accept;\n';
			script += join('\n', nft_fwd_rules) + '\n';
			script += '\t}\n';
		}
		script += '}\n';
	}
	return { script: script, sig: rules_sig };
}

function apply_rules(action) {
	ensure_uci_file();
	let rnow = get_router_now();
	let cur = uci.cursor();
	let nft_bin = find_bin(['/usr/sbin/nft', '/sbin/nft', '/usr/bin/nft', '/bin/nft', '/opt/sbin/nft', '/opt/bin/nft']);
	let ct_bin = find_bin(['/usr/sbin/conntrack', '/sbin/conntrack', '/usr/bin/conntrack', '/bin/conntrack', '/opt/sbin/conntrack', '/opt/bin/conntrack']);
	let tc_bin = find_bin(['/usr/sbin/tc', '/sbin/tc', '/usr/bin/tc', '/bin/tc', '/opt/sbin/tc', '/opt/bin/tc']);
	let ip_bin = find_bin(['/sbin/ip', '/usr/sbin/ip', '/bin/ip']);
	let tc_caps = probe_tc_capabilities(tc_bin);

	if (action == 'stop' || action == 'clear') {
		cleanup_tc_devs(tc_bin, ip_bin, []);
		if (nft_bin)
			run_cmd(nft_bin + ' delete table inet observatory_qos >/dev/null 2>&1');
		if (fs.access(NFT_SIG_PATH, 'r'))
			fs.unlink(NFT_SIG_PATH);
		sync_dnsmasq_blocks([], {});
		let stop_state = {
			schema_version: SCHEMA_VERSION,
			qos_engine_configured: 'auto',
			qos_engine_active: tc_caps.ready ? 'tc_htb' : 'nft_police',
			qos_fallback_reason: tc_caps.ready ? null : tc_caps.reason,
			has_tc: tc_caps.has_tc,
			has_fq_codel: tc_caps.has_fq_codel,
			has_cake: tc_caps.has_cake,
			tc_devs: []
		};
		write_json_atomic(QOS_STATE_PATH, stop_state);
		return {
			ok: true,
			schema_version: SCHEMA_VERSION,
			applied_count: 0,
			applied_nft_count: 0,
			dnsmasq_blocked_domains: 0,
			nftset_domains_count: 0,
			has_dnsmasq_nftset: check_dnsmasq_nftset_support(),
			cron_active: false,
			rules: [],
			has_nft: (nft_bin != null),
			has_conntrack: (ct_bin != null),
			has_tc: tc_caps.has_tc,
			has_fq_codel: tc_caps.has_fq_codel,
			has_cake: tc_caps.has_cake,
			qos_engine_configured: stop_state.qos_engine_configured,
			qos_engine_active: stop_state.qos_engine_active,
			qos_fallback_reason: stop_state.qos_fallback_reason,
			tc_devs: [],
			router_time: rnow.time_str,
			router_day: rnow.day_name,
			error: null
		};
	}

	if (!cur.load('observatory')) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			applied_count: 0,
			rules: [],
			has_nft: (nft_bin != null),
			has_conntrack: (ct_bin != null),
			has_tc: tc_caps.has_tc,
			has_fq_codel: tc_caps.has_fq_codel,
			has_cake: tc_caps.has_cake,
			qos_engine_configured: 'auto',
			qos_engine_active: 'nft_police',
			qos_fallback_reason: 'Failed to load UCI config',
			tc_devs: [],
			router_time: rnow.time_str,
			router_day: rnow.day_name,
			error: 'Failed to load UCI config: ' + uci_err_msg(cur)
		};
	}

	let qos_engine_configured = normalize_qos_engine(cur.get('observatory', 'settings', 'qos_engine'));
	let mac_map = resolve_mac_map();
	let lan_ctx = detect_lan_context();
	let has_nftset = check_dnsmasq_nftset_support();
	let live_nft_state = { table_exists: false };
	let live_nft_sets = nft_bin ? read_live_nft_domain_sets(nft_bin, live_nft_state) : {};
	let is_apply_mode = (action == 'apply' || action == 'cron');
	let force_reload = (action == 'apply');
	let dom_cache = read_dom_cache();
	let now_ts = time();
	let cache_dirty = false;
	let fresh_resolves = 0;

	// Prune expired entries in domain cache
	let ckeys = keys(dom_cache.domains);
	for (let i = 0; i < length(ckeys); i++) {
		let k = ckeys[i];
		let ent = dom_cache.domains[k];
		if (type(ent) != 'object' || (now_ts - int(ent.ts || 0)) > DOM_IP_EXPIRY) {
			delete dom_cache.domains[k];
			cache_dirty = true;
		}
	}

	let rules_out = [];
	let nft_prerouting_rules = [];
	let nft_fwd_rules = [];
	let nft_input_rules = [];
	let counter_defs = [];
	let limit_defs = [];
	let speed_items = [];
	let speed_tc_seq = 0;
	let used_counters = {};
	let mac_marks = {};
	let mac_mark_seq = 0;
	let rule_seq = 0;
	let kill_ct_ips = [];
	let kill_ct_dns_ips = [];
	let blocked_domains = [];
	let blocked_domains_seen = {};
	let nftset_map = {};
	let dom_set_defs = [];
	let need_doh_sets = false;
	let need_lan_sets = false;
	let flush_global_dns = false;
	let has_scheduled = false;

	cur.foreach('observatory', 'limit_rule', function(s) {
		rule_seq++;
		let sched_on = (s.schedule_enabled == '1');
		if (s.enabled == '1' && sched_on)
			has_scheduled = true;

		let rtype = normalize_rule_type(s.rule_type);
		let st = is_rule_currently_active(s, rnow);
		let target = trim('' + (s.target || ''));
		if (target == '' || lc(target) == 'all' || target == '*')
			target = 'all';

		let is_all = (target == 'all');
		let is_cidr = (!is_all && is_valid_cidr(target));
		let target_is_mac = (!is_all && !is_cidr && is_valid_mac(target));
		let ips = [];
		if (is_cidr || is_valid_ip(target)) {
			push(ips, target);
		} else if (target_is_mac) {
			let ml = lc(target);
			if (exists(mac_map, ml))
				ips = mac_map[ml];
		}

		let dl_kbps = int(s.dl_kbps || 0);
		let ul_kbps = int(s.ul_kbps || 0);
		let dom_list = (rtype == 'block_domains') ? normalize_domains_list('' + (s.domains || '')) : [];
		let port_list = (rtype == 'block_ports') ? normalize_ports_list('' + (s.ports || '')) : [];
		let proto = lc(trim('' + (s.proto || 'tcpudp')));
		if (proto != 'tcp' && proto != 'udp' && proto != 'tcpudp')
			proto = 'tcpudp';
		let use_doh = (s.block_doh != '0');
		let rule_dom_ips_count = 0;
		let cnt_name = null;

		if (st.active) {
			cnt_name = make_counter_name(s['.name'], used_counters, rule_seq);
			push(counter_defs, cnt_name);
			let cnt_stmt = 'counter name "' + cnt_name + '" ';

			let mac_mark_match = null;
			if (target_is_mac) {
				let ml = lc(target);
				if (!exists(mac_marks, ml) && mac_mark_seq < 4095) {
					mac_mark_seq++;
					mac_marks[ml] = mac_mark_seq;
					let mark_hex = sprintf('0x%08x', mac_mark_seq << CT_MARK_SHIFT);
					push(nft_prerouting_rules, sprintf('\t\tether saddr %s ct mark set ct mark & %s | %s', ml, CT_MARK_CLEAR_HEX, mark_hex));
				}
				if (exists(mac_marks, ml))
					mac_mark_match = sprintf('ct mark & %s == 0x%08x', CT_MARK_MASK_HEX, mac_marks[ml] << CT_MARK_SHIFT);
			}

			if (!is_all && rtype == 'block_internet') {
				for (let i = 0; i < length(ips); i++) {
					if (is_valid_ip(ips[i]) && index(kill_ct_ips, ips[i]) < 0)
						push(kill_ct_ips, ips[i]);
				}
			} else if (!is_all && (rtype == 'block_dns' || rtype == 'block_doh')) {
				for (let i = 0; i < length(ips); i++) {
					if (is_valid_ip(ips[i]) && index(kill_ct_dns_ips, ips[i]) < 0)
						push(kill_ct_dns_ips, ips[i]);
				}
			}

			if (rtype == 'speed') {
				if (is_all || (target_is_mac && mac_mark_match) || length(ips) > 0) {
					if (speed_tc_seq < 2000) {
						speed_tc_seq++;
						push(speed_items, {
							rule_seq: rule_seq,
							tc_id: speed_tc_seq,
							is_all: is_all,
							target_is_mac: target_is_mac,
							mac_mark_match: mac_mark_match,
							ips: ips,
							dl_kbps: dl_kbps,
							ul_kbps: ul_kbps,
							cnt_stmt: cnt_stmt
						});
					}
				}
			} else if (rtype == 'block_internet') {
				if (is_all) {
					push(nft_fwd_rules, '\t\t' + cnt_stmt + 'drop');
				} else if (target_is_mac && mac_mark_match) {
					push(nft_fwd_rules, '\t\t' + mac_mark_match + ' ' + cnt_stmt + 'drop');
				} else if (length(ips) > 0) {
					for (let i = 0; i < length(ips); i++) {
						let ip = ips[i];
						let fam = (index(ip, ':') >= 0) ? 'ip6' : 'ip';
						push(nft_fwd_rules, sprintf('\t\t%s saddr %s %sdrop', fam, ip, cnt_stmt));
						push(nft_fwd_rules, sprintf('\t\t%s daddr %s %sdrop', fam, ip, cnt_stmt));
					}
				}
			} else if (rtype == 'block_dns' || rtype == 'block_doh') {
				let block_input = (rtype == 'block_dns');
				let block_doh_ips = (rtype == 'block_doh') ? true : use_doh;
				if (block_doh_ips)
					need_doh_sets = true;
				if (is_all) {
					flush_global_dns = true;
					if (block_input) {
						push(nft_input_rules, '\t\tudp dport 53 ' + cnt_stmt + 'drop');
						push(nft_input_rules, '\t\ttcp dport 53 ' + cnt_stmt + 'drop');
					}
					push(nft_fwd_rules, '\t\tudp dport 53 ' + cnt_stmt + 'drop');
					push(nft_fwd_rules, '\t\ttcp dport 53 ' + cnt_stmt + 'drop');
					push(nft_fwd_rules, '\t\ttcp dport 853 ' + cnt_stmt + 'drop');
					push(nft_fwd_rules, '\t\tudp dport 853 ' + cnt_stmt + 'drop');
					if (block_doh_ips) {
						push(nft_fwd_rules, '\t\tip daddr @doh_v4 tcp dport 443 ' + cnt_stmt + 'drop');
						push(nft_fwd_rules, '\t\tip daddr @doh_v4 udp dport 443 ' + cnt_stmt + 'drop');
						push(nft_fwd_rules, '\t\tip6 daddr @doh_v6 tcp dport 443 ' + cnt_stmt + 'drop');
						push(nft_fwd_rules, '\t\tip6 daddr @doh_v6 udp dport 443 ' + cnt_stmt + 'drop');
					}
				} else if (target_is_mac && mac_mark_match) {
					let mpfx = mac_mark_match + ' ';
					if (block_input) {
						push(nft_input_rules, '\t\t' + mpfx + 'udp dport 53 ' + cnt_stmt + 'drop');
						push(nft_input_rules, '\t\t' + mpfx + 'tcp dport 53 ' + cnt_stmt + 'drop');
					}
					push(nft_fwd_rules, '\t\t' + mpfx + 'udp dport 53 ' + cnt_stmt + 'drop');
					push(nft_fwd_rules, '\t\t' + mpfx + 'tcp dport 53 ' + cnt_stmt + 'drop');
					push(nft_fwd_rules, '\t\t' + mpfx + 'tcp dport 853 ' + cnt_stmt + 'drop');
					push(nft_fwd_rules, '\t\t' + mpfx + 'udp dport 853 ' + cnt_stmt + 'drop');
					if (block_doh_ips) {
						push(nft_fwd_rules, '\t\t' + mpfx + 'ip daddr @doh_v4 tcp dport 443 ' + cnt_stmt + 'drop');
						push(nft_fwd_rules, '\t\t' + mpfx + 'ip daddr @doh_v4 udp dport 443 ' + cnt_stmt + 'drop');
						push(nft_fwd_rules, '\t\t' + mpfx + 'ip6 daddr @doh_v6 tcp dport 443 ' + cnt_stmt + 'drop');
						push(nft_fwd_rules, '\t\t' + mpfx + 'ip6 daddr @doh_v6 udp dport 443 ' + cnt_stmt + 'drop');
					}
				} else if (length(ips) > 0) {
					for (let i = 0; i < length(ips); i++) {
						let ip = ips[i];
						let fam = (index(ip, ':') >= 0) ? 'ip6' : 'ip';
						let pfx = fam + ' saddr ' + ip + ' ';
						if (block_input) {
							push(nft_input_rules, '\t\t' + pfx + 'udp dport 53 ' + cnt_stmt + 'drop');
							push(nft_input_rules, '\t\t' + pfx + 'tcp dport 53 ' + cnt_stmt + 'drop');
						}
						push(nft_fwd_rules, '\t\t' + pfx + 'udp dport 53 ' + cnt_stmt + 'drop');
						push(nft_fwd_rules, '\t\t' + pfx + 'tcp dport 53 ' + cnt_stmt + 'drop');
						push(nft_fwd_rules, '\t\t' + pfx + 'tcp dport 853 ' + cnt_stmt + 'drop');
						push(nft_fwd_rules, '\t\t' + pfx + 'udp dport 853 ' + cnt_stmt + 'drop');
						if (block_doh_ips) {
							if (fam == 'ip') {
								push(nft_fwd_rules, '\t\t' + pfx + 'ip daddr @doh_v4 tcp dport 443 ' + cnt_stmt + 'drop');
								push(nft_fwd_rules, '\t\t' + pfx + 'ip daddr @doh_v4 udp dport 443 ' + cnt_stmt + 'drop');
							} else {
								push(nft_fwd_rules, '\t\t' + pfx + 'ip6 daddr @doh_v6 tcp dport 443 ' + cnt_stmt + 'drop');
								push(nft_fwd_rules, '\t\t' + pfx + 'ip6 daddr @doh_v6 udp dport 443 ' + cnt_stmt + 'drop');
							}
						}
					}
				}
			} else if (rtype == 'block_ports') {
				let protos = (proto == 'tcp') ? ['tcp'] : ((proto == 'udp') ? ['udp'] : ['tcp', 'udp']);
				let prefixes = [];
				if (is_all) {
					push(prefixes, '');
				} else if (target_is_mac && mac_mark_match) {
					push(prefixes, mac_mark_match + ' ');
				} else if (length(ips) > 0) {
					for (let i = 0; i < length(ips); i++) {
						let ip = ips[i];
						let fam = (index(ip, ':') >= 0) ? 'ip6' : 'ip';
						push(prefixes, fam + ' saddr ' + ip + ' ');
					}
				}
				for (let pi = 0; pi < length(prefixes); pi++) {
					for (let l4 = 0; l4 < length(protos); l4++) {
						for (let pk = 0; pk < length(port_list); pk++)
							push(nft_fwd_rules, '\t\t' + prefixes[pi] + protos[l4] + ' dport ' + port_list[pk] + ' ' + cnt_stmt + 'drop');
					}
				}
			} else if (rtype == 'block_domains') {
				if (is_all) {
					for (let i = 0; i < length(dom_list); i++) {
						let d = dom_list[i];
						if (!exists(blocked_domains_seen, d)) {
							blocked_domains_seen[d] = true;
							push(blocked_domains, d);
						}
					}
				} else if (length(dom_list) > 0) {
					let set_base = make_domain_set_base(s['.name']);
					let set_v4 = set_base + '_v4';
					let set_v6 = set_base + '_v6';
					let v4_seed = [];
					let v6_seed = [];
					let add_seed_ip = function(ip) {
						if (!is_blockable_ip(ip))
							return;
						if (index(ip, ':') >= 0) {
							let l = lc(ip);
							if (index(v6_seed, l) < 0 && length(v6_seed) < 256)
								push(v6_seed, l);
						} else {
							if (index(v4_seed, ip) < 0 && length(v4_seed) < 256)
								push(v4_seed, ip);
						}
					};

					// 1) Preserve live elements already accumulated in kernel nft set
					let live4 = live_nft_sets[set_v4] || [];
					for (let i = 0; i < length(live4); i++)
						add_seed_ip(live4[i]);
					let live6 = live_nft_sets[set_v6] || [];
					for (let i = 0; i < length(live6); i++)
						add_seed_ip(live6[i]);

					// 2) Pre-resolve / read from shared domain cache
					let cached_keys = keys(dom_cache.domains);
					let resolve_targets = [];
					for (let i = 0; i < length(dom_list); i++) {
						let d = dom_list[i];
						push(resolve_targets, d);
						if (length(dom_list) <= 12 && index(d, '.') > 0 && substr(d, 0, 4) != 'www.')
							push(resolve_targets, 'www.' + d);

						for (let k = 0; k < length(cached_keys); k++) {
							let ck = cached_keys[k];
							if (is_dom_or_sub(ck, d)) {
								let ent = dom_cache.domains[ck];
								if (type(ent) == 'object') {
									let cv4 = type(ent.v4) == 'array' ? ent.v4 : [];
									let cv6 = type(ent.v6) == 'array' ? ent.v6 : [];
									for (let x = 0; x < length(cv4); x++) add_seed_ip(cv4[x]);
									for (let x = 0; x < length(cv6); x++) add_seed_ip(cv6[x]);
								}
							}
						}

						if (has_nftset) {
							if (!exists(nftset_map, d))
								nftset_map[d] = [];
							if (index(nftset_map[d], set_base) < 0)
								push(nftset_map[d], set_base);
						}
					}

					if (is_apply_mode) {
						for (let i = 0; i < length(resolve_targets) && fresh_resolves < 20; i++) {
							let rdom = resolve_targets[i];
							let ent = dom_cache.domains[rdom];
							let need_res = (!ent || (now_ts - int(ent.resolved_ts || 0)) > DOM_RESOLVE_TTL);
							if (!need_res)
								continue;
							fresh_resolves++;
							let res_ips = resolve_domain_ips(rdom);
							let prev_v4 = (ent && type(ent.v4) == 'array') ? ent.v4 : [];
							let prev_v6 = (ent && type(ent.v6) == 'array') ? ent.v6 : [];
							let merged4 = [];
							let merged6 = [];
							for (let j = 0; j < length(res_ips.v4); j++) {
								if (index(merged4, res_ips.v4[j]) < 0) push(merged4, res_ips.v4[j]);
								add_seed_ip(res_ips.v4[j]);
							}
							for (let j = 0; j < length(prev_v4) && length(merged4) < 64; j++) {
								if (index(merged4, prev_v4[j]) < 0) push(merged4, prev_v4[j]);
							}
							for (let j = 0; j < length(res_ips.v6); j++) {
								if (index(merged6, res_ips.v6[j]) < 0) push(merged6, res_ips.v6[j]);
								add_seed_ip(res_ips.v6[j]);
							}
							for (let j = 0; j < length(prev_v6) && length(merged6) < 64; j++) {
								if (index(merged6, prev_v6[j]) < 0) push(merged6, prev_v6[j]);
							}
							dom_cache.domains[rdom] = {
								v4: merged4,
								v6: merged6,
								ts: now_ts,
								resolved_ts: now_ts
							};
							cache_dirty = true;
						}
					}

					rule_dom_ips_count = length(v4_seed) + length(v6_seed);
					push(dom_set_defs, {
						set_v4: set_v4,
						set_v6: set_v6,
						v4: v4_seed,
						v6: v6_seed
					});

					if (target_is_mac && mac_mark_match) {
						let mpfx = mac_mark_match + ' ';
						push(nft_fwd_rules, '\t\t' + mpfx + 'ip daddr @' + set_v4 + ' ' + cnt_stmt + 'drop');
						push(nft_fwd_rules, '\t\t' + mpfx + 'ip saddr @' + set_v4 + ' ' + cnt_stmt + 'drop');
						push(nft_fwd_rules, '\t\t' + mpfx + 'ip6 daddr @' + set_v6 + ' ' + cnt_stmt + 'drop');
						push(nft_fwd_rules, '\t\t' + mpfx + 'ip6 saddr @' + set_v6 + ' ' + cnt_stmt + 'drop');
					} else if (length(ips) > 0) {
						for (let i = 0; i < length(ips); i++) {
							let ip = ips[i];
							let fam = (index(ip, ':') >= 0) ? 'ip6' : 'ip';
							if (fam == 'ip') {
								push(nft_fwd_rules, sprintf('\t\tip saddr %s ip daddr @%s %sdrop', ip, set_v4, cnt_stmt));
								push(nft_fwd_rules, sprintf('\t\tip daddr %s ip saddr @%s %sdrop', ip, set_v4, cnt_stmt));
							} else {
								push(nft_fwd_rules, sprintf('\t\tip6 saddr %s ip6 daddr @%s %sdrop', ip, set_v6, cnt_stmt));
								push(nft_fwd_rules, sprintf('\t\tip6 daddr %s ip6 saddr @%s %sdrop', ip, set_v6, cnt_stmt));
							}
						}
					}
				}
			}
		}

		push(rules_out, {
			id: s['.name'],
			counter_name: cnt_name,
			name: s.name || target,
			enabled: (s.enabled == '1'),
			rule_type: rtype,
			target: target,
			resolved_ips: ips,
			domain_ips_count: rule_dom_ips_count,
			dl_kbps: dl_kbps,
			ul_kbps: ul_kbps,
			domains: join(',', dom_list),
			ports: join(',', port_list),
			proto: proto,
			block_doh: use_doh,
			schedule_enabled: sched_on,
			days: s.days || 'mon,tue,wed,thu,fri,sat,sun',
			start_time: s.start_time || '22:00',
			end_time: s.end_time || '07:00',
			active_now: st.active,
			status_reason: st.reason
		});
	});

	if (cache_dirty)
		write_dom_cache(dom_cache);

	sync_cron(has_scheduled);

	// Order specific speed rules before 'all' speed rules so 'all' never overrides per-device limits
	let ordered_speed = [];
	for (let i = 0; i < length(speed_items); i++) {
		if (!speed_items[i].is_all)
			push(ordered_speed, speed_items[i]);
	}
	for (let i = 0; i < length(speed_items); i++) {
		if (speed_items[i].is_all)
			push(ordered_speed, speed_items[i]);
	}

	let dl_speed_rules = [];
	let ul_speed_rules = [];
	for (let i = 0; i < length(ordered_speed); i++) {
		if (ordered_speed[i].dl_kbps > 0) push(dl_speed_rules, ordered_speed[i]);
		if (ordered_speed[i].ul_kbps > 0) push(ul_speed_rules, ordered_speed[i]);
	}

	let tc_candidate = (qos_engine_configured == 'tc' || (qos_engine_configured == 'auto' && tc_caps.ready));
	let qos_engine_active = 'nft_police';
	let qos_fallback_reason = null;
	let tc_devs = [];

	if (qos_engine_configured != 'nft' && !tc_caps.ready) {
		qos_fallback_reason = tc_caps.reason || 'tc HTB/fw unavailable';
		tc_candidate = false;
	}

	if (length(ordered_speed) == 0) {
		cleanup_tc_devs(tc_bin, ip_bin, []);
		qos_engine_active = tc_candidate ? 'tc_htb' : 'nft_police';
	} else if (tc_candidate) {
		let egress = detect_qos_egress_devs(lan_ctx);
		let need_dl = (length(dl_speed_rules) > 0);
		let need_ul = (length(ul_speed_rules) > 0);
		let use_ifb_dl = false;
		if (need_dl && length(egress.dl_devs) == 0 && length(egress.ul_devs) > 0 && tc_caps.has_ifb)
			use_ifb_dl = true;

		if (need_dl && length(egress.dl_devs) == 0 && !use_ifb_dl) {
			cleanup_tc_devs(tc_bin, ip_bin, []);
			qos_engine_active = 'nft_police';
			qos_fallback_reason = 'No active LAN egress device for tc download shaping';
		} else if (need_ul && length(egress.ul_devs) == 0) {
			cleanup_tc_devs(tc_bin, ip_bin, []);
			qos_engine_active = 'nft_police';
			qos_fallback_reason = 'No active WAN egress device for tc upload shaping';
		} else {
			let tc_res = apply_tc_plan(tc_bin, ip_bin, tc_caps, egress.dl_devs, egress.ul_devs, dl_speed_rules, ul_speed_rules, use_ifb_dl, force_reload);
			if (tc_res.ok) {
				qos_engine_active = 'tc_htb';
				qos_fallback_reason = null;
				tc_devs = tc_res.tc_devs;
			} else {
				qos_engine_active = 'nft_police';
				qos_fallback_reason = tc_res.error || 'tc HTB setup failed';
				tc_devs = [];
			}
		}
	} else {
		cleanup_tc_devs(tc_bin, ip_bin, []);
		qos_engine_active = 'nft_police';
	}

	let use_tc_mode = (qos_engine_active == 'tc_htb');
	for (let i = 0; i < length(ordered_speed); i++) {
		if (emit_directional_speed_rules(nft_fwd_rules, limit_defs, ordered_speed[i], use_tc_mode, lan_ctx))
			need_lan_sets = true;
	}

	let applied = false;
	let err_msg = null;
	let total_nft_rules = length(nft_fwd_rules) + length(nft_input_rules) + length(nft_prerouting_rules);
	let has_table_items = (total_nft_rules > 0 || length(dom_set_defs) > 0 || length(counter_defs) > 0 || length(limit_defs) > 0);

	if (nft_bin) {
		let built = build_nft_script_and_sig(has_table_items, counter_defs, limit_defs, need_doh_sets, need_lan_sets, lan_ctx, dom_set_defs, nft_prerouting_rules, nft_input_rules, nft_fwd_rules, qos_engine_active);
		let prev_sig = fs.readfile(NFT_SIG_PATH);
		let can_skip_reload = false;
		if (!force_reload) {
			if (!has_table_items && !live_nft_state.table_exists)
				can_skip_reload = true;
			else if (has_table_items && live_nft_state.table_exists && prev_sig == built.sig && fresh_resolves == 0)
				can_skip_reload = true;
		}

		if (can_skip_reload) {
			applied = true;
		} else {
			fs.writefile(NFT_TMP_PATH, built.script);
			let raw = run_cmd(nft_bin + ' -f ' + NFT_TMP_PATH + ' 2>&1; printf "\n__RC:%d\n" $?');
			let rc = -1;
			let detail = '';
			if (raw) {
				let sp = split(raw, '__RC:');
				if (length(sp) >= 2) {
					detail = trim(sp[0]);
					rc = int(trim(sp[length(sp) - 1]));
				} else {
					detail = trim(raw);
				}
			}
			if (rc == 0) {
				applied = true;
				if (has_table_items)
					fs.writefile(NFT_SIG_PATH, built.sig);
				else if (fs.access(NFT_SIG_PATH, 'r'))
					fs.unlink(NFT_SIG_PATH);
				if (is_apply_mode && ct_bin) {
					for (let i = 0; i < length(kill_ct_ips) && i < 24; i++) {
						let tip = kill_ct_ips[i];
						if (is_valid_ip(tip)) {
							system([ct_bin, '-D', '-s', tip]);
							system([ct_bin, '-D', '-d', tip]);
						}
					}
					for (let i = 0; i < length(kill_ct_dns_ips) && i < 24; i++) {
						let tip = kill_ct_dns_ips[i];
						if (is_valid_ip(tip)) {
							system([ct_bin, '-D', '-s', tip, '-p', 'udp', '--dport', '53']);
							system([ct_bin, '-D', '-s', tip, '-p', 'tcp', '--dport', '53']);
							system([ct_bin, '-D', '-s', tip, '-p', 'tcp', '--dport', '853']);
						}
					}
					if (flush_global_dns) {
						system([ct_bin, '-D', '-p', 'udp', '--dport', '53']);
						system([ct_bin, '-D', '-p', 'tcp', '--dport', '53']);
						system([ct_bin, '-D', '-p', 'tcp', '--dport', '853']);
					}
				}
			} else {
				err_msg = (detail != '') ? ('nft: ' + detail) : ('nft exited with code ' + rc);
			}
		}
	} else {
		err_msg = 'nft binary not found';
	}

	// Sync dnsmasq conf AFTER creating nft sets so nftset= targets exist immediately
	let dns_res = sync_dnsmasq_blocks(blocked_domains, nftset_map);
	if (dns_res && dns_res.error) {
		err_msg = (err_msg ? (err_msg + '; ') : '') + dns_res.error;
	}

	write_json_atomic(QOS_STATE_PATH, {
		schema_version: SCHEMA_VERSION,
		qos_engine_configured: qos_engine_configured,
		qos_engine_active: qos_engine_active,
		qos_fallback_reason: qos_fallback_reason,
		has_tc: tc_caps.has_tc,
		has_fq_codel: tc_caps.has_fq_codel,
		has_cake: tc_caps.has_cake,
		tc_devs: tc_devs
	});

	return {
		ok: applied || (!has_table_items && nft_bin != null && !err_msg),
		schema_version: SCHEMA_VERSION,
		applied_count: total_nft_rules + length(blocked_domains),
		applied_nft_count: total_nft_rules,
		dnsmasq_blocked_domains: length(blocked_domains),
		nftset_domains_count: length(keys(nftset_map)),
		has_dnsmasq_nftset: has_nftset,
		cron_active: has_scheduled,
		rules: rules_out,
		has_nft: (nft_bin != null),
		has_conntrack: (ct_bin != null),
		has_tc: tc_caps.has_tc,
		has_htb: tc_caps.has_htb,
		has_fq_codel: tc_caps.has_fq_codel,
		has_cake: tc_caps.has_cake,
		has_cls_fw: tc_caps.has_cls_fw,
		qos_engine_configured: qos_engine_configured,
		qos_engine_active: qos_engine_active,
		qos_fallback_reason: qos_fallback_reason,
		tc_devs: tc_devs,
		router_time: rnow.time_str,
		router_day: rnow.day_name,
		error: err_msg
	};
}

let action = (type(ARGV) == 'array' && length(ARGV) > 0) ? ARGV[0] : 'status';
let need_lock = (action == 'apply' || action == 'cron' || action == 'stop' || action == 'clear');
let locked = need_lock ? acquire_qos_lock(5000) : false;
if (need_lock && !locked) {
	printf('%J\n', {
		ok: false,
		schema_version: SCHEMA_VERSION,
		applied_count: 0,
		rules: [],
		error: 'QoS lock busy (' + QOS_LOCK_PATH + ')'
	});
} else {
	let res = null;
	let caught_err = null;
	try {
		res = apply_rules(action);
	} catch (e) {
		caught_err = '' + e;
	}
	if (locked)
		release_qos_lock();
	if (caught_err != null) {
		printf('%J\n', {
			ok: false,
			schema_version: SCHEMA_VERSION,
			applied_count: 0,
			rules: [],
			error: caught_err
		});
	} else if (action == 'status' || action == 'apply' || action == 'stop' || action == 'clear') {
		printf('%J\n', res);
	}
}
