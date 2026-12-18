'use strict';

import * as fs from 'fs';
import * as uci from 'uci';
import { FAST_RING_MIN_INTERVAL_MS, HW_ERR_STATS, MAX_FAST_RING, S, WG_CACHE_TTL_SEC } from 'observatory.state';
import { calc_cpu_detail, calc_cpu_pct, classify_iface_kind, compute_iface_role, find_bin, freq_to_channel, is_valid_ifname, is_valid_ip, is_valid_mac, normalize_ip, now_ms, parse_nud_state, read_basic_sys_metrics, read_cpu_detail, read_cpu_stat, read_softnet_stats, read_sysfs_phy, read_trimmed, round1, round2, run_cmd, sh_single_quote, split_host_port } from 'observatory.common';

function is_safe_ifname_arg(name) {
	return (type(name) == 'string' && name != '' && name != '.' && name != '..' &&
		index(name, '..') < 0 && substr(name, 0, 1) != '-' &&
		match(name, /^[a-zA-Z0-9_.:@-]+$/) != null);
}
function parse_wg_dump_output(raw, tool_name, by_dev, now_s) {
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
		if (exists(by_dev, dev) && by_dev[dev].tool != tool_name)
			continue;
		if (!exists(by_dev, dev)) {
			by_dev[dev] = {
				tool: tool_name,
				listen_port: 0,
				fwmark: null,
				wg_role: 'uplink',
				peer_count: 0,
				active_peers: 0,
				latest_handshake_ts: 0,
				active_endpoint: null,
				fallback_endpoint: null,
				underlay_dev: null,
				underlay_via: null,
				transfer_rx: 0,
				transfer_tx: 0,
				has_keepalive: false,
				peers: []
			};
		}
		let entry = by_dev[dev];

		let is_peer = (length(cols) >= 9) &&
			match(cols[5], /^[0-9]+$/) &&
			match(cols[6], /^[0-9]+$/) &&
			match(cols[7], /^[0-9]+$/) &&
			(cols[8] == 'off' || match(cols[8], /^[0-9]+$/)) &&
			(cols[3] == '(none)' || index(cols[3], ':') >= 0);

		// Support both WireGuard (5 cols) and AmneziaWG (14+ cols) interface header lines
		if (!is_peer && length(cols) >= 5 && index(cols[3], ':') < 0 && cols[3] != '(none)' &&
			(cols[3] == 'off' || match(cols[3], /^[0-9]+$/))) {
			if (match(cols[3], /^[0-9]+$/))
				entry.listen_port = int(cols[3]);
			if (cols[4] != 'off' && cols[4] != '(none)' && cols[4] != '')
				entry.fwmark = cols[4];
			continue;
		}
		if (!is_peer)
			continue;

		let pub = trim(cols[1]);
		let pubkey_short = (length(pub) > 10) ? (substr(pub, 0, 8) + '...') : pub;
		let ep = (cols[3] != '(none)' && cols[3] != '') ? cols[3] : null;
		let ep_ip = null;
		let ep_port = null;
		if (ep != null) {
			let sp = split_host_port(ep);
			if (sp.ip != '' && is_valid_ip(sp.ip))
				ep_ip = sp.ip;
			if (sp.port > 0)
				ep_port = sp.port;
		}

		let allowed_ips = [];
		let tunnel_ips = [];
		if (cols[4] && cols[4] != '(none)') {
			let ap = split(cols[4], ',');
			for (let j = 0; j < length(ap); j++) {
				let item = trim(ap[j]);
				if (item == '' || item == '(none)')
					continue;
				push(allowed_ips, item);
				let sl = index(item, '/');
				let hip = (sl > 0) ? substr(item, 0, sl) : item;
				let plen = (sl > 0) ? int(substr(item, sl + 1)) : (index(hip, ':') >= 0 ? 128 : 32);
				if (is_valid_ip(hip) && ((index(hip, ':') >= 0 && plen == 128) || (index(hip, ':') < 0 && plen == 32)))
					push(tunnel_ips, hip);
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
			if (entry.latest_handshake_ts == 0 || hs > entry.latest_handshake_ts)
				entry.latest_handshake_ts = hs;
		}
		let trx = int(cols[6]);
		let ttx = int(cols[7]);
		let ka = match(cols[8], /^[0-9]+$/) ? int(cols[8]) : 0;
		if (ka > 0)
			entry.has_keepalive = true;

		entry.peer_count++;
		entry.transfer_rx += trx;
		entry.transfer_tx += ttx;
		if (ep != null && entry.fallback_endpoint == null)
			entry.fallback_endpoint = ep;
		if (active) {
			entry.active_peers++;
			if (entry.active_endpoint == null && ep != null)
				entry.active_endpoint = ep;
		}

		push(entry.peers, {
			pubkey_short: pubkey_short,
			endpoint: ep,
			endpoint_ip: ep_ip,
			endpoint_port: ep_port,
			allowed_ips: allowed_ips,
			tunnel_ips: tunnel_ips,
			latest_handshake_ts: hs,
			latest_handshake_sec: lhs,
			active: active,
			transfer_rx: trx,
			transfer_tx: ttx,
			keepalive_sec: ka,
			underlay_dev: null,
			underlay_via: null
		});
	}
}

function refresh_wg_ages(now_s) {
	let devs = keys(S.wg_cache_data);
	for (let i = 0; i < length(devs); i++) {
		let e = S.wg_cache_data[devs[i]];
		let act_cnt = 0;
		for (let j = 0; j < length(e.peers); j++) {
			let p = e.peers[j];
			if (p.latest_handshake_ts > 0) {
				let age = now_s - p.latest_handshake_ts;
				if (age < 0) age = 0;
				p.latest_handshake_sec = age;
				p.active = (age <= 180);
				if (p.active) act_cnt++;
			}
		}
		e.active_peers = act_cnt;
	}
	let wp = S.wg_cache_meta.wg_peers || [];
	for (let i = 0; i < length(wp); i++) {
		let p = wp[i];
		if (p._hs_ts && p._hs_ts > 0) {
			let age = now_s - p._hs_ts;
			if (age < 0) age = 0;
			p.latest_handshake_sec = age;
			p.active = (age <= 180);
		}
	}
}

function get_wg_dump_cached() {
	let now_s = time();
	if (S.wg_cache_ts > 0 && (now_s - S.wg_cache_ts) < WG_CACHE_TTL_SEC) {
		refresh_wg_ages(now_s);
		return S.wg_cache_data;
	}

	let by_dev = {};
	let awg_bin = find_bin(['/usr/bin/awg', '/usr/sbin/awg', '/bin/awg', '/sbin/awg']);
	if (awg_bin)
		parse_wg_dump_output(run_cmd(awg_bin + ' show all dump 2>/dev/null'), 'awg', by_dev, now_s);

	let wg_bin = find_bin(['/usr/bin/wg', '/usr/sbin/wg', '/bin/wg', '/sbin/wg']);
	if (wg_bin)
		parse_wg_dump_output(run_cmd(wg_bin + ' show all dump 2>/dev/null'), 'wg', by_dev, now_s);

	let ip_bin = find_bin(['/sbin/ip', '/usr/sbin/ip', '/bin/ip']);
	let route_cache = {};
	let wg_server_peer_map = {};
	let endpoint_underlay_map = {};
	let wg_endpoint_map = {};
	let wg_peers = [];

	let devs = keys(by_dev);
	sort(devs);
	for (let i = 0; i < length(devs); i++) {
		let dev = devs[i];
		let entry = by_dev[dev];
		let has_broad = false;
		for (let j = 0; j < length(entry.peers); j++) {
			let p = entry.peers[j];
			for (let k = 0; k < length(p.allowed_ips); k++) {
				let aip = p.allowed_ips[k];
				if (aip == '0.0.0.0/0' || aip == '::/0' || aip == '0.0.0.0/1' ||
					aip == '128.0.0.0/1' || aip == '::/1' || aip == '8000::/1') {
					has_broad = true;
					break;
				}
			}
			if (has_broad)
				break;
		}
		entry.wg_role = (entry.listen_port > 0 && !has_broad) ? 'server' : 'uplink';

		for (let j = 0; j < length(entry.peers); j++) {
			let p = entry.peers[j];
			if (ip_bin && p.endpoint_ip && is_valid_ip(p.endpoint_ip)) {
				if (!exists(route_cache, p.endpoint_ip)) {
					let rraw = run_cmd(ip_bin + ' route get ' + p.endpoint_ip + ' 2>/dev/null') || '';
					let dm = match(rraw, /dev[ \t]+([^ \t\n]+)/);
					let vm = match(rraw, /via[ \t]+([^ \t\n]+)/);
					route_cache[p.endpoint_ip] = {
						dev: dm ? dm[1] : null,
						via: vm ? vm[1] : null
					};
				}
				p.underlay_dev = route_cache[p.endpoint_ip].dev;
				p.underlay_via = route_cache[p.endpoint_ip].via;
				if ((p.active && entry.underlay_dev == null) || entry.underlay_dev == null) {
					if (p.underlay_dev != null)
						entry.underlay_dev = p.underlay_dev;
					if (p.underlay_via != null)
						entry.underlay_via = p.underlay_via;
				}
			}

			if (entry.wg_role == 'server') {
				for (let t = 0; t < length(p.tunnel_ips); t++) {
					let tip = p.tunnel_ips[t];
					let sp_obj = {
						dev: dev,
						tunnel_ip: tip,
						endpoint: p.endpoint,
						endpoint_ip: p.endpoint_ip,
						endpoint_port: p.endpoint_port,
						pubkey_short: p.pubkey_short,
						allowed_ips: p.allowed_ips,
						latest_handshake_ts: p.latest_handshake_ts,
						latest_handshake_sec: p.latest_handshake_sec,
						active: p.active,
						transfer_rx: p.transfer_rx,
						transfer_tx: p.transfer_tx,
						underlay_dev: p.underlay_dev,
						underlay_via: p.underlay_via
					};
					wg_server_peer_map[tip] = sp_obj;
					wg_server_peer_map[normalize_ip(tip)] = sp_obj;
				}
				if (p.endpoint_ip && length(p.tunnel_ips) > 0) {
					let prev_ep = exists(wg_endpoint_map, p.endpoint_ip) ? wg_endpoint_map[p.endpoint_ip] : null;
					if (!prev_ep || (!prev_ep.active && p.active) || (p.latest_handshake_ts > (prev_ep.latest_handshake_ts || 0))) {
						let ep_badge = {
							dev: dev,
							tunnel_ip: p.tunnel_ips[0],
							pubkey_short: p.pubkey_short,
							active: p.active,
							latest_handshake_ts: p.latest_handshake_ts
						};
						wg_endpoint_map[p.endpoint_ip] = ep_badge;
						wg_endpoint_map[normalize_ip(p.endpoint_ip)] = ep_badge;
					}
				}
			} else {
				if (p.endpoint_ip) {
					let eu_obj = {
						dev: dev,
						endpoint: p.endpoint,
						endpoint_ip: p.endpoint_ip,
						underlay_dev: p.underlay_dev,
						underlay_via: p.underlay_via
					};
					endpoint_underlay_map[p.endpoint_ip] = eu_obj;
					endpoint_underlay_map[normalize_ip(p.endpoint_ip)] = eu_obj;
				}
			}

			push(wg_peers, {
				dev: dev,
				tool: entry.tool,
				wg_role: entry.wg_role,
				listen_port: entry.listen_port,
				pubkey_short: p.pubkey_short,
				endpoint: p.endpoint,
				endpoint_ip: p.endpoint_ip,
				endpoint_port: p.endpoint_port,
				allowed_ips: p.allowed_ips,
				tunnel_ips: p.tunnel_ips,
				_hs_ts: p.latest_handshake_ts,
				latest_handshake_sec: p.latest_handshake_sec,
				active: p.active,
				transfer_rx: p.transfer_rx,
				transfer_tx: p.transfer_tx,
				underlay_dev: p.underlay_dev,
				underlay_via: p.underlay_via
			});
		}
	}

	S.wg_cache_data = by_dev;
	S.wg_cache_meta = {
		wg_server_peer_map: wg_server_peer_map,
		endpoint_underlay_map: endpoint_underlay_map,
		wg_endpoint_map: wg_endpoint_map,
		wg_peers: wg_peers
	};
	S.wg_cache_ts = now_s;
	return S.wg_cache_data;
}

function get_wg_meta_cached() {
	get_wg_dump_cached();
	return S.wg_cache_meta;
}

function list_bridge_topology() {
	let bridges = {};
	let slave_to_br = {};
	let vlan_filtering = {};
	let bridge_vlans = {};
	let entries = fs.lsdir('/sys/class/net');
	if (!entries)
		return { bridges: bridges, slave_to_br: slave_to_br, vlan_filtering: vlan_filtering, bridge_vlans: bridge_vlans };

	for (let i = 0; i < length(entries); i++) {
		let dev = entries[i];
		if (dev == '.' || dev == '..' || dev == 'lo')
			continue;
		if (!match(dev, /^[a-zA-Z0-9._-]+$/))
			continue;
		if (fs.stat('/sys/class/net/' + dev + '/bridge') == null)
			continue;
		let brif = fs.lsdir('/sys/class/net/' + dev + '/brif');
		let ports = [];
		if (brif) {
			for (let j = 0; j < length(brif); j++) {
				let p = brif[j];
				if (p == '.' || p == '..')
					continue;
				push(ports, p);
				slave_to_br[p] = dev;
			}
			sort(ports);
		}
		bridges[dev] = ports;
		let vf_raw = read_trimmed('/sys/class/net/' + dev + '/bridge/vlan_filtering');
		vlan_filtering[dev] = (vf_raw == '1');
		bridge_vlans[dev] = [];
	}

	let br_bin = find_bin(['/sbin/bridge', '/usr/sbin/bridge', '/bin/bridge', '/usr/bin/bridge']);
	if (br_bin && length(keys(bridges)) > 0) {
		let vraw = run_cmd(br_bin + ' vlan show 2>/dev/null');
		if (vraw) {
			let lines = split(vraw, '\n');
			let cur_port = '';
			let vid_map_by_br = {};
			for (let i = 0; i < length(lines); i++) {
				let raw_l = lines[i];
				if (trim(raw_l) == '')
					continue;
				let tl = trim(raw_l);
				if (match(lc(tl), /^port[ \t]+vlan/))
					continue;
				let rest = '';
				let pm = match(raw_l, /^([^ \t]+)[ \t]+(.+)$/);
				if (pm) {
					cur_port = pm[1];
					rest = trim(pm[2]);
				} else {
					let cm = match(raw_l, /^[ \t]+(.+)$/);
					if (!cm || cur_port == '')
						continue;
					rest = trim(cm[1]);
				}
				let vm = match(rest, /^([0-9]+(-[0-9]+)?)(.*)$/);
				if (!vm)
					continue;
				let vid_str = vm[1];
				let tail_lc = lc(vm[3] || '');
				let pvid = (index(tail_lc, 'pvid') >= 0);
				let untagged = (index(tail_lc, 'untagged') >= 0);
				let br_name = exists(bridges, cur_port) ? cur_port : (exists(slave_to_br, cur_port) ? slave_to_br[cur_port] : null);
				if (!br_name)
					continue;
				if (!exists(vid_map_by_br, br_name))
					vid_map_by_br[br_name] = {};
				if (!exists(vid_map_by_br[br_name], vid_str)) {
					let vid_val = (index(vid_str, '-') < 0) ? int(vid_str) : vid_str;
					let sort_id = (index(vid_str, '-') < 0) ? int(vid_str) : int(split(vid_str, '-')[0]);
					vid_map_by_br[br_name][vid_str] = {
						vid: vid_val,
						_sort: sort_id,
						ports: []
					};
				}
				push(vid_map_by_br[br_name][vid_str].ports, {
					dev: cur_port,
					pvid: pvid,
					untagged: untagged
				});
			}
			let bkeys = keys(vid_map_by_br);
			for (let b = 0; b < length(bkeys); b++) {
				let bn = bkeys[b];
				let vlist = values(vid_map_by_br[bn]);
				sort(vlist, function(a, c) { return a._sort - c._sort; });
				let clean = [];
				for (let k = 0; k < length(vlist); k++)
					push(clean, { vid: vlist[k].vid, ports: vlist[k].ports });
				bridge_vlans[bn] = clean;
			}
		}
	}

	return {
		bridges: bridges,
		slave_to_br: slave_to_br,
		vlan_filtering: vlan_filtering,
		bridge_vlans: bridge_vlans
	};
}

function get_router_net_meta() {
	let cache_now = now_ms();
	if (S.router_net_meta_cache.data != null && S.router_net_meta_cache.ts > 0 &&
		(cache_now - S.router_net_meta_cache.ts) >= 0 && (cache_now - S.router_net_meta_cache.ts) < 4000)
		return S.router_net_meta_cache.data;
	let ips = { '127.0.0.1': 'lo', '::1': 'lo' };
	let router_ips_list = [];
	let router_ips_seen = {};
	let dev_meta = {};
	let dev_to_logical = {};
	let logical_zone = {};
	let logical_proto = {};
	let dev_proto = {};
	let dev_zone = {};

	let cur = uci.cursor();
	cur.foreach('firewall', 'zone', function(z) {
		let zname = lc(trim('' + (z.name || '')));
		if (zname == '')
			return;
		let nets = [];
		if (type(z.network) == 'array') {
			for (let i = 0; i < length(z.network); i++)
				push(nets, '' + z.network[i]);
		} else if (z.network) {
			let np = split('' + z.network, /[ \t]+/);
			for (let i = 0; i < length(np); i++)
				if (np[i] != '') push(nets, np[i]);
		}
		for (let i = 0; i < length(nets); i++)
			logical_zone[nets[i]] = zname;
	});

	cur.foreach('network', 'interface', function(s) {
		let lnames = s['.name'];
		if (!lnames || lnames == 'loopback')
			return;
		let proto = lc(trim('' + (s.proto || '')));
		logical_proto[lnames] = proto;
		let zone = exists(logical_zone, lnames) ? logical_zone[lnames] : '';

		let candidates = [];
		if (s.device)
			push(candidates, '' + s.device);
		if (s.ifname) {
			let parts = split('' + s.ifname, /[ \t]+/);
			for (let i = 0; i < length(parts); i++)
				if (parts[i] != '') push(candidates, parts[i]);
		}
		if (proto == 'pppoe')
			push(candidates, 'pppoe-' + lnames);
		if (proto == 'wireguard' || proto == 'none')
			push(candidates, lnames);
		if (s.type == 'bridge')
			push(candidates, 'br-' + lnames);

		for (let i = 0; i < length(candidates); i++) {
			let d = candidates[i];
			if (!exists(dev_to_logical, d))
				dev_to_logical[d] = [];
			if (index(dev_to_logical[d], lnames) < 0)
				push(dev_to_logical[d], lnames);
			if (proto != '' && !exists(dev_proto, d))
				dev_proto[d] = proto;
			if (zone != '' && !exists(dev_zone, d))
				dev_zone[d] = zone;
		}
	});

	let br_topo = list_bridge_topology();

	// Detect DSA conduits & slaves from sysfs (/sys/class/net/<dev>/dsa and lower_<dev>)
	let dsa_conduits = {};
	let slave_to_conduit = {};
	let add_dsa_pair = function(conduit, slave) {
		if (!conduit || conduit == '' || conduit == 'lo' || conduit == slave)
			return;
		if (!exists(dsa_conduits, conduit))
			dsa_conduits[conduit] = [];
		if (slave && slave != '' && index(dsa_conduits[conduit], slave) < 0) {
			push(dsa_conduits[conduit], slave);
			slave_to_conduit[slave] = conduit;
		}
	};

	let net_entries = fs.lsdir('/sys/class/net');
	if (net_entries) {
		for (let i = 0; i < length(net_entries); i++) {
			let d = net_entries[i];
			if (d == '.' || d == '..' || d == 'lo' || !match(d, /^[a-zA-Z0-9._-]+$/))
				continue;
			if (fs.stat('/sys/class/net/' + d + '/dsa') != null)
				add_dsa_pair(d, null);
		}
		for (let i = 0; i < length(net_entries); i++) {
			let sl = net_entries[i];
			if (sl == '.' || sl == '..' || sl == 'lo' || !match(sl, /^[a-zA-Z0-9._-]+$/))
				continue;
			if (fs.stat('/sys/class/net/' + sl + '/bridge') != null ||
				fs.stat('/sys/class/net/' + sl + '/phy80211') != null ||
				fs.stat('/sys/class/net/' + sl + '/wireless') != null)
				continue;
			let phys_sw = read_trimmed('/sys/class/net/' + sl + '/phys_switch_id');
			let sub = fs.lsdir('/sys/class/net/' + sl);
			if (!sub)
				continue;
			for (let j = 0; j < length(sub); j++) {
				if (substr(sub[j], 0, 6) != 'lower_')
					continue;
				let parent = substr(sub[j], 6);
				if (parent == '' || parent == sl)
					continue;
				// Skip VLAN dot subinterfaces like eth1.10 unless parent is already a DSA conduit
				let is_vlan_dot = (substr(sl, 0, length(parent) + 1) == (parent + '.')) &&
					match(substr(sl, length(parent) + 1), /^[0-9]+$/);
				if (is_vlan_dot)
					continue;
				if (exists(dsa_conduits, parent) || (phys_sw != null && phys_sw != ''))
					add_dsa_pair(parent, sl);
			}
		}
	}

	let ensure_dev = function(d) {
		if (!exists(dev_meta, d)) {
			let oper = read_trimmed('/sys/class/net/' + d + '/operstate');
			dev_meta[d] = {
				logical: exists(dev_to_logical, d) ? dev_to_logical[d] : [],
				ips: [],
				up: (oper != null && (oper == 'up' || oper == 'unknown')),
				proto: exists(dev_proto, d) ? dev_proto[d] : '',
				zone: exists(dev_zone, d) ? dev_zone[d] : '',
				master: exists(br_topo.slave_to_br, d) ? br_topo.slave_to_br[d] : null,
				br_ports: exists(br_topo.bridges, d) ? br_topo.bridges[d] : [],
				is_dsa_conduit: exists(dsa_conduits, d),
				dsa_slaves: exists(dsa_conduits, d) ? dsa_conduits[d] : [],
				dsa_conduit: exists(slave_to_conduit, d) ? slave_to_conduit[d] : null
			};
		}
		return dev_meta[d];
	};

	let ip_bin = find_bin(['/sbin/ip', '/usr/sbin/ip', '/bin/ip']);
	let gateways = [];
	let gw_seen = {};
	let gw_devs = {};
	let default_wan_dev = '';

	if (ip_bin) {
		let raw = run_cmd(ip_bin + ' addr show 2>/dev/null');
		if (raw) {
			let lines = split(raw, '\n');
			let cur_dev = '';
			for (let i = 0; i < length(lines); i++) {
				let raw_line = lines[i];
				let hm = match(raw_line, /^[0-9]+:[ \t]+([^:@ \t]+)(@([^: \t]+))?:/);
				if (hm) {
					cur_dev = hm[1];
					let link_parent = hm[3] || '';
					if (cur_dev != 'lo' && link_parent != '' && link_parent != 'NONE' && link_parent != 'ifb0') {
						let is_vlan_dot = (substr(cur_dev, 0, length(link_parent) + 1) == (link_parent + '.')) &&
							match(substr(cur_dev, length(link_parent) + 1), /^[0-9]+$/);
						let is_bridge_or_wifi = (fs.stat('/sys/class/net/' + cur_dev + '/bridge') != null ||
							fs.stat('/sys/class/net/' + cur_dev + '/phy80211') != null);
						if (!is_vlan_dot && !is_bridge_or_wifi &&
							(exists(dsa_conduits, link_parent) ||
							 match(lc(cur_dev), /^lan[0-9]+$/) ||
							 (fs.stat('/sys/class/net/' + cur_dev + '/lower_' + link_parent) != null &&
							  read_trimmed('/sys/class/net/' + cur_dev + '/phys_switch_id') != null))) {
							add_dsa_pair(link_parent, cur_dev);
						}
					}
					if (cur_dev != 'lo')
						ensure_dev(cur_dev);
					continue;
				}
				if (cur_dev == '')
					continue;
				let line = trim(raw_line);
				let am = match(line, /^(inet6?)[ \t]+([^ \t]+)/);
				if (!am)
					continue;
				let cidr = am[2];
				let slash = index(cidr, '/');
				let addr = (slash > 0) ? substr(cidr, 0, slash) : cidr;
				if (!addr || addr == '')
					continue;
				ips[addr] = cur_dev;
				ips[normalize_ip(addr)] = cur_dev;
				if (cur_dev != 'lo') {
					let dm = ensure_dev(cur_dev);
					if (addr != '127.0.0.1' && addr != '::1' && substr(lc(addr), 0, 4) != 'fe80') {
						if (index(dm.ips, cidr) < 0)
							push(dm.ips, cidr);
						if (!exists(router_ips_seen, addr)) {
							router_ips_seen[addr] = true;
							push(router_ips_list, addr);
						}
					}
				}
			}
		}

		let route_cmds = [
			{ cmd: ip_bin + ' route show 2>/dev/null', l3: 'ipv4' },
			{ cmd: ip_bin + ' -6 route show 2>/dev/null', l3: 'ipv6' }
		];
		for (let r = 0; r < length(route_cmds); r++) {
			let rraw = run_cmd(route_cmds[r].cmd);
			if (!rraw) continue;
			let rlines = split(rraw, '\n');
			for (let i = 0; i < length(rlines); i++) {
				let rl = trim(rlines[i]);
				if (rl == '' || substr(rl, 0, 7) != 'default')
					continue;
				let gw_ip = '';
				let dev = '';
				let metric = 0;
				let gm = match(rl, /via[ \t]+([^ \t]+)/);
				if (gm) gw_ip = gm[1];
				let dm2 = match(rl, /dev[ \t]+([^ \t]+)/);
				if (dm2) dev = dm2[1];
				let mm = match(rl, /metric[ \t]+([0-9]+)/);
				if (mm) metric = int(mm[1]);
				if (dev == '' || dev == 'lo')
					continue;
				gw_devs[dev] = true;
				let gkey = route_cmds[r].l3 + '|' + dev + '|' + gw_ip;
				if (!exists(gw_seen, gkey)) {
					gw_seen[gkey] = true;
					push(gateways, {
						l3: route_cmds[r].l3,
						dev: dev,
						gw_ip: gw_ip,
						metric: metric
					});
				}
				if (default_wan_dev == '' && route_cmds[r].l3 == 'ipv4')
					default_wan_dev = dev;
			}
		}
	}

	let ld = keys(dev_to_logical);
	for (let i = 0; i < length(ld); i++)
		ensure_dev(ld[i]);

	let bd = keys(br_topo.bridges);
	for (let i = 0; i < length(bd); i++)
		ensure_dev(bd[i]);

	let dc_keys = keys(dsa_conduits);
	for (let i = 0; i < length(dc_keys); i++) {
		let cdev = dc_keys[i];
		sort(dsa_conduits[cdev]);
		ensure_dev(cdev);
	}

	// Sync DSA metadata on all dev_meta entries
	let all_dm_devs = keys(dev_meta);
	for (let i = 0; i < length(all_dm_devs); i++) {
		let d = all_dm_devs[i];
		dev_meta[d].is_dsa_conduit = exists(dsa_conduits, d);
		dev_meta[d].dsa_slaves = exists(dsa_conduits, d) ? dsa_conduits[d] : [];
		dev_meta[d].dsa_conduit = exists(slave_to_conduit, d) ? slave_to_conduit[d] : null;
	}

	// Collect WAN devs, WAN neighbor IPs, and neighbor states
	let wan_devs = {};
	let wan_neighbor_ips = {};
	let neigh_states = {};
	let gw_keys = keys(gw_devs);
	for (let i = 0; i < length(gw_keys); i++)
		wan_devs[gw_keys[i]] = true;
	for (let i = 0; i < length(all_dm_devs); i++) {
		let d = all_dm_devs[i];
		if (classify_iface_kind(d, dev_meta[d], gw_devs) == 'wan')
			wan_devs[d] = true;
	}
	for (let i = 0; i < length(gateways); i++) {
		let gip = gateways[i].gw_ip;
		if (gip && gip != '' && is_valid_ip(gip)) {
			wan_neighbor_ips[gip] = true;
			wan_neighbor_ips[normalize_ip(gip)] = true;
		}
	}
	if (ip_bin) {
		let wkeys = keys(wan_devs);
		for (let i = 0; i < length(wkeys); i++) {
			let wdev = wkeys[i];
			if (!match(wdev, /^[a-zA-Z0-9._-]+$/))
				continue;
			neigh_states[wdev] = {};
			let nraw = run_cmd(ip_bin + ' neigh show dev ' + wdev + ' 2>/dev/null');
			if (!nraw)
				continue;
			let nlines = split(nraw, '\n');
			for (let j = 0; j < length(nlines); j++) {
				let nl = trim(nlines[j]);
				if (nl == '')
					continue;
				let parts = split(nl, /[ \t]+/);
				if (length(parts) >= 2 && is_valid_ip(parts[0])) {
					let nip = parts[0];
					let nud = parse_nud_state(parts);
					wan_neighbor_ips[nip] = true;
					wan_neighbor_ips[normalize_ip(nip)] = true;
					neigh_states[wdev][nip] = nud;
					neigh_states[wdev][normalize_ip(nip)] = nud;
				}
			}
		}
	}

	// Collect LAN CIDRs from br-lan and LAN bridges / LAN-zone interfaces
	let lan_cidrs = [];
	let lan_cidr_seen = {};
	let lan_primary_dev = 'br-lan';
	let add_lan_dev_cidrs = function(d) {
		if (!exists(dev_meta, d))
			return;
		let dm = dev_meta[d];
		let kind = classify_iface_kind(d, dm, gw_devs);
		if (kind == 'wan' || kind == 'vpn' || dm.is_dsa_conduit || exists(wan_devs, d))
			return;
		let dips = dm.ips || [];
		for (let k = 0; k < length(dips); k++) {
			let c = dips[k];
			if (!exists(lan_cidr_seen, c)) {
				lan_cidr_seen[c] = true;
				push(lan_cidrs, c);
			}
		}
	};
	if (exists(dev_meta, 'br-lan') && length(dev_meta['br-lan'].ips || []) > 0) {
		add_lan_dev_cidrs('br-lan');
	}
	for (let i = 0; i < length(all_dm_devs); i++) {
		let d = all_dm_devs[i];
		if (d == 'br-lan') continue;
		let dm = dev_meta[d];
		let is_br = (fs.stat('/sys/class/net/' + d + '/bridge') != null);
		let is_lan_zone = (dm.zone == 'lan');
		let has_lan_logical = false;
		let lg = dm.logical || [];
		for (let j = 0; j < length(lg); j++) {
			if (lg[j] == 'lan' || substr(lg[j], 0, 3) == 'lan') {
				has_lan_logical = true;
				break;
			}
		}
		if ((is_br && dm.zone != 'wan') || is_lan_zone || has_lan_logical) {
			let prev_len = length(lan_cidrs);
			add_lan_dev_cidrs(d);
			if (prev_len == 0 && length(lan_cidrs) > 0 && !exists(dev_meta, 'br-lan'))
				lan_primary_dev = d;
		}
	}

	let meta_out = {
		ips: ips,
		router_ips_list: router_ips_list,
		dev_meta: dev_meta,
		gateways: gateways,
		default_wan_dev: default_wan_dev,
		bridges: br_topo.bridges,
		slave_to_br: br_topo.slave_to_br,
		vlan_filtering: br_topo.vlan_filtering,
		bridge_vlans: br_topo.bridge_vlans,
		dsa_conduits: dsa_conduits,
		slave_to_conduit: slave_to_conduit,
		wan_devs: wan_devs,
		wan_neighbor_ips: wan_neighbor_ips,
		neigh_states: neigh_states,
		lan_cidrs: lan_cidrs,
		lan_primary_dev: lan_primary_dev
	};
	S.router_net_meta_cache = { ts: now_ms(), data: meta_out };
	return meta_out;
}

function parse_proc_net_dev() {
	let raw = fs.readfile('/proc/net/dev');
	let rows = [];
	if (!raw)
		return rows;
	let lines = split(raw, '\n');
	for (let i = 2; i < length(lines); i++) {
		let line = trim(lines[i]);
		if (line == '')
			continue;
		let colon = index(line, ':');
		if (colon < 0)
			continue;
		let ifname = trim(substr(line, 0, colon));
		if (ifname == 'lo' || !is_valid_ifname(ifname))
			continue;
		let rest = trim(substr(line, colon + 1));
		let cols = split(rest, /[ \t]+/);
		if (length(cols) < 12)
			continue;
		push(rows, {
			name: ifname,
			rx_bytes: int(cols[0]),
			rx_packets: int(cols[1]),
			rx_errors: int(cols[2]),
			rx_drops: int(cols[3]),
			tx_bytes: int(cols[8]),
			tx_packets: int(cols[9]),
			tx_errors: int(cols[10]),
			tx_drops: int(cols[11])
		});
	}
	return rows;
}

function compute_iface_rate_deltas(row, prev_entry, dt_sec, min_dt_sec) {
	let total_errs = row.rx_errors + row.tx_errors;
	let total_drops = row.rx_drops + row.tx_drops;
	let rx_bps = 0;
	let tx_bps = 0;
	let rx_pps = 0.0;
	let tx_pps = 0.0;
	let drx_pos = 0;
	let dtx_pos = 0;
	let err_delta = 0;
	let drop_delta = 0;
	let err_rate = 0.0;
	let drop_rate = 0.0;

	if (dt_sec > min_dt_sec && prev_entry != null) {
		let drx = row.rx_bytes - prev_entry.rx;
		let dtx = row.tx_bytes - prev_entry.tx;
		if (drx > 0) {
			drx_pos = drx;
			rx_bps = int(drx / dt_sec);
		}
		if (dtx > 0) {
			dtx_pos = dtx;
			tx_bps = int(dtx / dt_sec);
		}
		if (prev_entry.rx_pkts != null) {
			let drx_pkts = row.rx_packets - prev_entry.rx_pkts;
			if (drx_pkts > 0)
				rx_pps = round1(drx_pkts / dt_sec);
		}
		if (prev_entry.tx_pkts != null) {
			let dtx_pkts = row.tx_packets - prev_entry.tx_pkts;
			if (dtx_pkts > 0)
				tx_pps = round1(dtx_pkts / dt_sec);
		}
		let de = total_errs - (prev_entry.errs || 0);
		let dd = total_drops - (prev_entry.drops || 0);
		if (de > 0) {
			err_delta = de;
			err_rate = round2(de / dt_sec);
		}
		if (dd > 0) {
			drop_delta = dd;
			drop_rate = round2(dd / dt_sec);
		}
	}

	return {
		total_errs: total_errs,
		total_drops: total_drops,
		rx_bps: rx_bps,
		tx_bps: tx_bps,
		rx_pps: rx_pps,
		tx_pps: tx_pps,
		drx_pos: drx_pos,
		dtx_pos: dtx_pos,
		err_delta: err_delta,
		drop_delta: drop_delta,
		err_rate: err_rate,
		drop_rate: drop_rate
	};
}

function sort_iface_list(list) {
	sort(list, function(a, b) {
		let sa = a.rx_bps + a.tx_bps;
		let sb = b.rx_bps + b.tx_bps;
		if (sb != sa) return sb - sa;
		let ua = (a.state == 'up') ? 1 : 0;
		let ub = (b.state == 'up') ? 1 : 0;
		if (ub != ua) return ub - ua;
		return (b.rx_bytes + b.tx_bytes) - (a.rx_bytes + a.tx_bytes);
	});
	return list;
}

function get_interfaces(dt_sec, dev_meta, gateways, out_iface_deltas, wg_by_dev) {
	let rows = parse_proc_net_dev();
	let list = [];
	let new_prev = {};
	if (length(rows) == 0)
		return list;

	let gw_devs = {};
	for (let i = 0; i < length(gateways || []); i++)
		gw_devs[gateways[i].dev] = true;

	for (let i = 0; i < length(rows); i++) {
		let r = rows[i];
		let ifname = r.name;

		let has_sys_rx = (read_trimmed('/sys/class/net/' + ifname + '/statistics/rx_bytes') != null);
		let has_hw_stats = false;
		let hw_errors = 0;
		for (let h = 0; h < length(HW_ERR_STATS); h++) {
			let st_raw = read_trimmed('/sys/class/net/' + ifname + '/statistics/' + HW_ERR_STATS[h]);
			if (st_raw != null && match(st_raw, /^[0-9]+$/)) {
				has_hw_stats = true;
				hw_errors += int(st_raw);
			}
		}
		if (!has_hw_stats)
			hw_errors = r.rx_errors + r.tx_errors;

		let p = exists(S.prev_ifaces, ifname) ? S.prev_ifaces[ifname] : null;
		let d = compute_iface_rate_deltas(r, p, dt_sec, 0.05);
		let hw_err_delta = 0;
		if (dt_sec > 0.05 && p != null) {
			let dhw = hw_errors - (p.hw_errs != null ? p.hw_errs : hw_errors);
			if (dhw > 0)
				hw_err_delta = dhw;
		}
		new_prev[ifname] = {
			rx: r.rx_bytes,
			tx: r.tx_bytes,
			rx_pkts: r.rx_packets,
			tx_pkts: r.tx_packets,
			errs: d.total_errs,
			hw_errs: hw_errors,
			drops: d.total_drops
		};

		let oper = read_trimmed('/sys/class/net/' + ifname + '/operstate') || 'unknown';
		let meta = exists(dev_meta, ifname) ? dev_meta[ifname] : null;
		if (oper == 'unknown' && meta && (meta.up || length(meta.ips) > 0))
			oper = 'up';

		let car_raw = read_trimmed('/sys/class/net/' + ifname + '/carrier');
		let carrier = (car_raw == '0') ? 0 : ((car_raw == '1') ? 1 : null);

		// IFF_UP is the low bit of the sysfs flags; operstate alone cannot tell
		// whether an interface in DOWN is administratively disabled.
		let flags = (oper == 'down') ? read_trimmed('/sys/class/net/' + ifname + '/flags') : null;
		let admin_up = (flags && match(flags, /^0x[0-9a-fA-F]+$/)) ? !!(int(flags, 16) & 1) : null;

		let sp_raw = read_trimmed('/sys/class/net/' + ifname + '/speed');
		let speed_mbps = (sp_raw && match(sp_raw, /^[0-9]+$/)) ? int(sp_raw) : 0;
		if (speed_mbps <= 0 || speed_mbps == 65535 || speed_mbps > 400000)
			speed_mbps = 0;
		let duplex = read_trimmed('/sys/class/net/' + ifname + '/duplex');
		if (duplex != 'full' && duplex != 'half')
			duplex = null;
		let mtu_raw = read_trimmed('/sys/class/net/' + ifname + '/mtu');
		let mtu = (mtu_raw && match(mtu_raw, /^[0-9]+$/)) ? int(mtu_raw) : 0;
		let mac = lc(read_trimmed('/sys/class/net/' + ifname + '/address') || '');
		let is_bridge = fs.stat('/sys/class/net/' + ifname + '/bridge') != null;
		let is_dsa_conduit = (meta && meta.is_dsa_conduit) || (fs.stat('/sys/class/net/' + ifname + '/dsa') != null);
		let dsa_slaves = (meta && meta.dsa_slaves) ? meta.dsa_slaves : [];
		let kind = classify_iface_kind(ifname, meta, gw_devs);
		let wg = (wg_by_dev && exists(wg_by_dev, ifname)) ? wg_by_dev[ifname] : null;
		let wg_role = wg ? wg.wg_role : null;
		let role = compute_iface_role(ifname, kind, is_dsa_conduit, wg_by_dev);

		if (out_iface_deltas && (d.drx_pos > 0 || d.dtx_pos > 0) &&
			!is_dsa_conduit && !(is_bridge && kind == 'bridge') && role != 'vpn_server')
			out_iface_deltas[ifname] = { rx: d.drx_pos, tx: d.dtx_pos, kind: kind, role: role };

		push(list, {
			name: ifname,
			logical: meta ? join(', ', meta.logical) : '',
			ips: meta ? meta.ips : [],
			state: oper,
			carrier: carrier,
			admin_up: admin_up,
			kind: kind,
			role: role,
			wg_role: wg_role,
			is_dsa_conduit: is_dsa_conduit,
			dsa_slaves: dsa_slaves,
			zone: meta ? meta.zone : '',
			proto: meta ? meta.proto : '',
			master: meta ? meta.master : null,
			is_bridge: is_bridge,
			br_ports: meta ? meta.br_ports : [],
			speed_mbps: speed_mbps,
			duplex: duplex,
			mtu: mtu,
			mac: mac,
			rx_bps: d.rx_bps,
			tx_bps: d.tx_bps,
			rx_pps: d.rx_pps,
			tx_pps: d.tx_pps,
			rx_bytes: r.rx_bytes,
			tx_bytes: r.tx_bytes,
			rx_packets: r.rx_packets,
			tx_packets: r.tx_packets,
			rx_errors: r.rx_errors,
			tx_errors: r.tx_errors,
			hw_errors: hw_errors,
			rx_drops: r.rx_drops,
			tx_drops: r.tx_drops,
			err_delta: d.err_delta,
			hw_err_delta: hw_err_delta,
			drop_delta: d.drop_delta,
			err_rate: d.err_rate,
			drop_rate: d.drop_rate,
			has_sys_stats: (has_sys_rx || has_hw_stats)
		});
	}
	S.prev_ifaces = new_prev;
	return sort_iface_list(list);
}

function push_fast_ring_sample(now_t, router_obj, ifaces) {
	if (length(ifaces) == 0)
		return;
	if (S.fast_ring_last_push_ms > 0 && (now_t - S.fast_ring_last_push_ms) < FAST_RING_MIN_INTERVAL_MS)
		return;
	let iface_map = {};
	for (let i = 0; i < length(ifaces); i++) {
		let x = ifaces[i];
		iface_map[x.name] = {
			rx_bps: x.rx_bps,
			tx_bps: x.tx_bps,
			rx_pps: x.rx_pps,
			tx_pps: x.tx_pps,
			err_rate: x.err_rate,
			drop_rate: x.drop_rate
		};
	}
	push(S.fast_ring, {
		ts_ms: now_t,
		sys: {
			cpu_pct: router_obj.cpu_pct,
			mem_used_pct: router_obj.mem_used_pct,
			load: router_obj.load,
			conntrack_count: router_obj.conntrack_count,
			conntrack_max: router_obj.conntrack_max
		},
		ifaces: iface_map
	});
	if (length(S.fast_ring) > MAX_FAST_RING)
		S.fast_ring = slice(S.fast_ring, length(S.fast_ring) - MAX_FAST_RING);
	S.fast_ring_last_push_ms = now_t;
}

function get_fast_stats(include_ring) {
	if (S.fast_prev_ts_ms == 0 && S.prev_ts_ms > 0 && length(keys(S.prev_ifaces)) > 0) {
		S.fast_prev_ts_ms = S.prev_ts_ms;
		let pkeys = keys(S.prev_ifaces);
		for (let i = 0; i < length(pkeys); i++) {
			let k = pkeys[i];
			let sp = S.prev_ifaces[k];
			S.fast_prev_ifaces[k] = {
				rx: sp.rx,
				tx: sp.tx,
				rx_pkts: sp.rx_pkts,
				tx_pkts: sp.tx_pkts,
				errs: sp.errs,
				drops: sp.drops
			};
		}
		if (S.fast_prev_cpu == null && S.prev_cpu != null) {
			S.fast_prev_cpu = {
				total: S.prev_cpu.total,
				idle: S.prev_cpu.idle
			};
		}
	}

	let now_t = now_ms();
	let had_fast_prev = (S.fast_prev_ts_ms > 0 && length(keys(S.fast_prev_ifaces)) > 0);
	let dt_sec = (S.fast_prev_ts_ms > 0) ? ((now_t - S.fast_prev_ts_ms) / 1000.0) : 0;
	S.fast_prev_ts_ms = now_t;

	let cur_cpu = read_cpu_stat();
	let cpu_pct = calc_cpu_pct(cur_cpu, S.fast_prev_cpu);
	if (cur_cpu)
		S.fast_prev_cpu = cur_cpu;

	let cur_cpu_d = read_cpu_detail();
	let cpu_detail = null;
	if (cur_cpu_d && S.prev_cpu_detail && S.last_cpu_detail_res != null &&
		cur_cpu_d.total.sum <= S.prev_cpu_detail.total.sum) {
		cpu_detail = S.last_cpu_detail_res;
	} else {
		cpu_detail = calc_cpu_detail(S.prev_cpu_detail, cur_cpu_d);
		if (cur_cpu_d) {
			S.prev_cpu_detail = cur_cpu_d;
			S.last_cpu_detail_res = cpu_detail;
		}
	}
	let softnet = read_softnet_stats();

	let sysm = read_basic_sys_metrics();
	let router_obj = {
		uptime: sysm.uptime,
		load: sysm.load,
		cpu_pct: cpu_pct,
		mem_used_pct: sysm.mem_used_pct,
		conntrack_count: sysm.conntrack_count,
		conntrack_max: sysm.conntrack_max
	};

	let rows = parse_proc_net_dev();
	let ifaces = [];
	let new_fast_prev = {};
	for (let i = 0; i < length(rows); i++) {
		let r = rows[i];
		let ifname = r.name;
		if (!is_valid_ifname(ifname))
			continue;
		let p = exists(S.fast_prev_ifaces, ifname) ? S.fast_prev_ifaces[ifname] : null;
		let d = compute_iface_rate_deltas(r, p, dt_sec, 0.02);

		new_fast_prev[ifname] = {
			rx: r.rx_bytes,
			tx: r.tx_bytes,
			rx_pkts: r.rx_packets,
			tx_pkts: r.tx_packets,
			errs: d.total_errs,
			drops: d.total_drops
		};

		let oper = read_trimmed('/sys/class/net/' + ifname + '/operstate') || 'unknown';
		push(ifaces, {
			name: ifname,
			state: oper,
			rx_bps: d.rx_bps,
			tx_bps: d.tx_bps,
			rx_pps: d.rx_pps,
			tx_pps: d.tx_pps,
			rx_bytes: r.rx_bytes,
			tx_bytes: r.tx_bytes,
			rx_packets: r.rx_packets,
			tx_packets: r.tx_packets,
			rx_errors: r.rx_errors,
			tx_errors: r.tx_errors,
			rx_drops: r.rx_drops,
			tx_drops: r.tx_drops,
			err_delta: d.err_delta,
			drop_delta: d.drop_delta,
			err_rate: d.err_rate,
			drop_rate: d.drop_rate
		});
	}
	if (length(rows) > 0)
		S.fast_prev_ifaces = new_fast_prev;
	sort_iface_list(ifaces);

	if (dt_sec > 0.02 && had_fast_prev)
		push_fast_ring_sample(now_t, router_obj, ifaces);

	let res = {
		timestamp_ms: now_t,
		router: router_obj,
		interfaces: ifaces,
		data_plane: {
			cpu: cpu_detail,
			softnet: softnet,
			top_net_procs: S.net_procs_cache || [],
			fastpath: S.truba_nft_cache.data || {
				available: false,
				truba_active: false,
				intercept_mode: 'tproxy',
				intercept_scope: 'selective',
				effective_scope: null,
				dns_mode: null,
				tproxy_bytes_delta: 0,
				fastpath_bytes_delta: 0,
				wan_bytes_delta: 0,
				tproxy_pkts_delta: 0,
				fastpath_pkts_delta: 0,
				proxy_new_delta: 0,
				fastpath_new_delta: 0,
				fastpath_pct: 0.0,
				tproxy_pct: 0.0,
				tproxy_vs_wan_pct: 0.0,
				hits: { fakeip: 0, cidr: 0, dyn: 0, client: 0, port: 0, sched_block: 0 }
			},
			hints: []
		}
	};
	if (include_ring)
		res.ring = S.fast_ring;
	return res;
}

function list_wifi_netdevs() {
	let list = [];
	let entries = fs.lsdir('/sys/class/net');
	if (!entries)
		return list;
	for (let i = 0; i < length(entries); i++) {
		let ifname = entries[i];
		if (ifname == '.' || ifname == '..' || ifname == 'lo')
			continue;
		if (substr(ifname, 0, 4) == 'mon.')
			continue;
		if (!match(ifname, /^[a-zA-Z0-9._-]+$/))
			continue;
		let has_phy = fs.stat('/sys/class/net/' + ifname + '/phy80211') != null;
		let has_wext = fs.stat('/sys/class/net/' + ifname + '/wireless') != null;
		if (!has_phy && !has_wext)
			continue;
		let oper = read_trimmed('/sys/class/net/' + ifname + '/operstate');
		if (oper == 'down')
			continue;
		push(list, ifname);
	}
	return list;
}

function band_from_freq(freq) {
	if (freq >= 5900) return '6 GHz';
	if (freq >= 4900) return '5 GHz';
	if (freq > 0) return '2.4 GHz';
	return 'Wi-Fi';
}

function parse_iw_survey_dump(iw_bin, ifname, active_freq) {
	if (!iw_bin || !is_safe_ifname_arg(ifname))
		return { channel_busy_pct: null, noise_dbm: null };
	let ckey = ifname + ':' + (active_freq || 0);
	let now_t = now_ms();
	if (exists(S.wifi_survey_cache, ckey)) {
		let ce = S.wifi_survey_cache[ckey];
		if (ce && ce.ts > 0 && (now_t - ce.ts) >= 0 && (now_t - ce.ts) < 15000)
			return ce.data;
	}
	let raw = run_cmd(iw_bin + ' dev ' + sh_single_quote(ifname) + ' survey dump 2>/dev/null');
	if (!raw) {
		let empty_sv = { channel_busy_pct: null, noise_dbm: null };
		S.wifi_survey_cache[ckey] = { ts: now_t, data: empty_sv };
		return empty_sv;
	}

	let lines = split(raw, '\n');
	let best = null;
	let freq_match = null;
	let cur = null;

	let commit_block = function(b) {
		if (!b) return;
		if (b.in_use)
			best = b;
		else if (active_freq > 0 && b.freq == active_freq && freq_match == null)
			freq_match = b;
	};

	for (let i = 0; i < length(lines); i++) {
		let line = trim(lines[i]);
		if (line == '') continue;
		let fm = match(line, /^frequency:[ \t]+([0-9]+)[ \t]+MHz(.*)$/);
		if (fm) {
			commit_block(cur);
			cur = {
				freq: int(fm[1]),
				in_use: (index(fm[2] || '', '[in use]') >= 0),
				noise_dbm: null,
				active_ms: null,
				busy_ms: null
			};
			continue;
		}
		if (!cur) continue;
		let nm = match(line, /^noise:[ \t]+(-?[0-9]+)/);
		if (nm) {
			cur.noise_dbm = int(nm[1]);
			continue;
		}
		let am = match(line, /^channel active time:[ \t]+([0-9]+)/);
		if (am) {
			cur.active_ms = int(am[1]);
			continue;
		}
		let bm = match(line, /^channel busy time:[ \t]+([0-9]+)/);
		if (bm) {
			cur.busy_ms = int(bm[1]);
			continue;
		}
	}
	commit_block(cur);

	let picked = best || freq_match;
	if (!picked) {
		let miss_sv = { channel_busy_pct: null, noise_dbm: null };
		S.wifi_survey_cache[ckey] = { ts: now_t, data: miss_sv };
		return miss_sv;
	}

	let busy_pct = null;
	if (picked.active_ms != null && picked.active_ms > 0 && picked.busy_ms != null && picked.busy_ms >= 0) {
		busy_pct = int(((picked.busy_ms * 100.0) / picked.active_ms) * 10.0 + 0.5) / 10.0;
		if (busy_pct > 100.0) busy_pct = 100.0;
	}
	let sv_res = {
		channel_busy_pct: busy_pct,
		noise_dbm: picked.noise_dbm
	};
	S.wifi_survey_cache[ckey] = { ts: now_t, data: sv_res };
	return sv_res;
}

function parse_iw_station_dump(iw_bin, ifname, by_mac, ap_meta) {
	if (!iw_bin || !is_safe_ifname_arg(ifname))
		return;
	let st_raw = run_cmd(iw_bin + ' dev ' + sh_single_quote(ifname) + ' station dump 2>/dev/null');
	if (!st_raw)
		return;
	let lines = split(st_raw, '\n');
	let cur_mac = null;
	let cur_tx_pkts = null;

	let finalize_station = function(mac, tx_pkts) {
		if (!mac || !exists(by_mac, mac))
			return;
		let st = by_mac[mac];
		if (tx_pkts != null && tx_pkts > 0 && st.tx_retries != null) {
			let rpct = int(((st.tx_retries * 100.0) / tx_pkts) * 100.0 + 0.5) / 100.0;
			if (rpct > 100.0) rpct = 100.0;
			st.retry_pct = rpct;
		}
	};

	for (let j = 0; j < length(lines); j++) {
		let line = trim(lines[j]);
		if (line == '')
			continue;
		let stm = match(line, /^Station[ \t]+([0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){5})/);
		if (stm) {
			finalize_station(cur_mac, cur_tx_pkts);
			cur_mac = lc(stm[1]);
			cur_tx_pkts = null;
			if (!exists(by_mac, cur_mac)) {
				by_mac[cur_mac] = {
					iface: ifname,
					ssid: ap_meta.ssid,
					band: ap_meta.band,
					freq: ap_meta.freq,
					channel: ap_meta.channel,
					center_channel: ap_meta.center_channel,
					htmode: ap_meta.htmode,
					phy: ap_meta.phy,
					txpower_dbm: ap_meta.txpower_dbm,
					signal: 0,
					noise: -95,
					rx_rate: 0,
					tx_rate: 0,
					retry_pct: null,
					tx_retries: null,
					tx_failed: null
				};
			}
			continue;
		}
		if (!cur_mac || !exists(by_mac, cur_mac))
			continue;
		let sm = match(line, /^signal:[ \t]+(-?[0-9]+)/);
		if (sm) {
			if (by_mac[cur_mac].signal == 0)
				by_mac[cur_mac].signal = int(sm[1]);
			continue;
		}
		let rxm = match(line, /^rx bitrate:[ \t]+([0-9]+)/);
		if (rxm) {
			if (by_mac[cur_mac].rx_rate == 0)
				by_mac[cur_mac].rx_rate = int(rxm[1]);
			continue;
		}
		let txm = match(line, /^tx bitrate:[ \t]+([0-9]+)/);
		if (txm) {
			if (by_mac[cur_mac].tx_rate == 0)
				by_mac[cur_mac].tx_rate = int(txm[1]);
			continue;
		}
		let tpm = match(line, /^tx packets:[ \t]+([0-9]+)/);
		if (tpm) {
			cur_tx_pkts = int(tpm[1]);
			continue;
		}
		let trm = match(line, /^tx retries:[ \t]+([0-9]+)/);
		if (trm) {
			by_mac[cur_mac].tx_retries = int(trm[1]);
			continue;
		}
		let tfm = match(line, /^tx failed:[ \t]+([0-9]+)/);
		if (tfm) {
			by_mac[cur_mac].tx_failed = int(tfm[1]);
			continue;
		}
	}
	finalize_station(cur_mac, cur_tx_pkts);
}

function get_wifi_info(slave_to_br) {
	let cache_now = now_ms();
	if (S.wifi_info_cache.data != null && S.wifi_info_cache.ts > 0 &&
		(cache_now - S.wifi_info_cache.ts) >= 0 && (cache_now - S.wifi_info_cache.ts) < 5000)
		return S.wifi_info_cache.data;
	let by_mac = {};
	let aps = [];
	let wifi_devs = list_wifi_netdevs();
	if (length(wifi_devs) == 0) {
		let empty_res = { by_mac: by_mac, aps: aps };
		S.wifi_info_cache = { ts: cache_now, data: empty_res };
		return empty_res;
	}

	let iwinfo_bin = find_bin(['/usr/bin/iwinfo', '/bin/iwinfo', '/usr/sbin/iwinfo']);
	let iw_bin = find_bin(['/usr/sbin/iw', '/sbin/iw', '/usr/bin/iw']);

	for (let i = 0; i < length(wifi_devs); i++) {
		let ifname = wifi_devs[i];
		if (!is_safe_ifname_arg(ifname))
			continue;
		let ssid = ifname;
		let freq = 0;
		let channel = 0;
		let center_channel = null;
		let htmode = null;
		let phy = read_sysfs_phy(ifname);
		let txpower_dbm = null;
		let used_iwinfo = false;

		if (iwinfo_bin) {
			used_iwinfo = true;
			let info_raw = run_cmd(iwinfo_bin + ' ' + sh_single_quote(ifname) + ' info 2>/dev/null') || '';
			let em = match(info_raw, /ESSID:[ \t]+"([^"]*)"/);
			if (em && em[1] != '')
				ssid = em[1];
			let cm = match(info_raw, /Channel:[ \t]+([0-9]+)/);
			if (cm)
				channel = int(cm[1]);
			let fm = match(info_raw, /\(([0-9]+)\.([0-9]+)[ \t]+GHz\)/);
			if (fm) {
				let frac = substr(fm[2] + '000', 0, 3);
				freq = (int(fm[1]) * 1000) + int(frac);
			}
			let pm = match(info_raw, /PHY name:[ \t]+([a-zA-Z0-9_-]+)/);
			if (pm && pm[1] != '')
				phy = pm[1];
			let hm = match(info_raw, /HT Mode:[ \t]+([a-zA-Z0-9_-]+)/);
			if (hm && hm[1] != '' && lc(hm[1]) != 'unknown')
				htmode = hm[1];
			let ccm = match(info_raw, /Center Channel 1:[ \t]+([0-9]+)/);
			if (ccm)
				center_channel = int(ccm[1]);
			let tpm = match(info_raw, /Tx-Power:[ \t]+([0-9]+)/);
			if (tpm)
				txpower_dbm = int(tpm[1]);
		}

		if (iw_bin && (!used_iwinfo || channel == 0 || htmode == null || phy == null || center_channel == null || txpower_dbm == null)) {
			let info_raw = run_cmd(iw_bin + ' dev ' + sh_single_quote(ifname) + ' info 2>/dev/null') || '';
			let info_lines = split(info_raw, '\n');
			for (let j = 0; j < length(info_lines); j++) {
				let il = trim(info_lines[j]);
				let em = match(il, /^ssid[ \t]+(.+)$/);
				if (em && trim(em[1]) != '' && ssid == ifname)
					ssid = trim(em[1]);
				let wm = match(il, /^wiphy[ \t]+([0-9]+)/);
				if (wm && phy == null)
					phy = 'phy' + wm[1];
				let cm2 = match(il, /^channel[ \t]+([0-9]+)/);
				if (cm2 && channel == 0)
					channel = int(cm2[1]);
				let fm = match(il, /\(([0-9]+)[ \t]+MHz\)/);
				if (fm && freq == 0)
					freq = int(fm[1]);
				if (htmode == null) {
					let wdm = match(il, /width:[ \t]+([0-9]+)[ \t]+MHz/);
					if (wdm)
						htmode = (index(il, 'no HT') >= 0) ? 'NOHT' : (wdm[1] + 'MHz');
				}
				if (center_channel == null) {
					let c1m = match(il, /center1:[ \t]+([0-9]+)[ \t]+MHz/);
					if (c1m)
						center_channel = freq_to_channel(int(c1m[1]));
				}
				if (txpower_dbm == null) {
					let txpm = match(il, /^txpower[ \t]+([0-9]+)/);
					if (txpm)
						txpower_dbm = int(txpm[1]);
				}
			}
		}

		if (freq == 0 && channel > 0)
			freq = (channel >= 36) ? 5180 : 2412;
		let band = band_from_freq(freq);
		let master = (slave_to_br && exists(slave_to_br, ifname)) ? slave_to_br[ifname] : null;
		let survey = parse_iw_survey_dump(iw_bin, ifname, freq);
		let ap_meta = {
			dev: ifname,
			ssid: ssid,
			band: band,
			freq: freq,
			channel: channel,
			center_channel: center_channel,
			htmode: htmode,
			phy: phy,
			txpower_dbm: txpower_dbm,
			channel_busy_pct: survey.channel_busy_pct,
			noise_dbm: survey.noise_dbm,
			master: master
		};

		push(aps, ap_meta);

		if (used_iwinfo) {
			let assoc_raw = run_cmd(iwinfo_bin + ' ' + sh_single_quote(ifname) + ' assoclist 2>/dev/null');
			if (assoc_raw) {
				let lines = split(assoc_raw, '\n');
				let cur_mac = null;
				for (let j = 0; j < length(lines); j++) {
					let line = trim(lines[j]);
					if (line == '')
						continue;
					let hm = match(line, /^([0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){5})[ \t]+(.*)$/);
					if (hm) {
						cur_mac = lc(hm[1]);
						let rest = hm[3];
						let sig = 0;
						let noise = -95;
						let sm = match(rest, /(-?[0-9]+)[ \t]+dBm/);
						if (sm)
							sig = int(sm[1]);
						let nm = match(rest, /\/[ \t]*(-?[0-9]+)[ \t]+dBm/);
						if (nm)
							noise = int(nm[1]);
						by_mac[cur_mac] = {
							iface: ifname,
							ssid: ssid,
							band: band,
							freq: freq,
							channel: channel,
							center_channel: center_channel,
							htmode: htmode,
							phy: phy,
							txpower_dbm: txpower_dbm,
							signal: sig,
							noise: noise,
							rx_rate: 0,
							tx_rate: 0,
							retry_pct: null,
							tx_retries: null,
							tx_failed: null
						};
						continue;
					}
					if (!cur_mac || !exists(by_mac, cur_mac))
						continue;
					let rxm = match(line, /^RX:[ \t]+([0-9]+)(\.[0-9]+)?[ \t]+([mMkKgG]?)[bB]it\/s/);
					if (rxm) {
						let rv = int(rxm[1]);
						let ru = lc(rxm[3] || '');
						if (ru == 'k') rv = int(rv / 1000);
						else if (ru == 'g') rv = rv * 1000;
						by_mac[cur_mac].rx_rate = rv;
						continue;
					}
					let txm = match(line, /^TX:[ \t]+([0-9]+)(\.[0-9]+)?[ \t]+([mMkKgG]?)[bB]it\/s/);
					if (txm) {
						let tv = int(txm[1]);
						let tu = lc(txm[3] || '');
						if (tu == 'k') tv = int(tv / 1000);
						else if (tu == 'g') tv = tv * 1000;
						by_mac[cur_mac].tx_rate = tv;
					}
				}
			}
			if (iw_bin)
				parse_iw_station_dump(iw_bin, ifname, by_mac, ap_meta);
			continue;
		}

		if (iw_bin)
			parse_iw_station_dump(iw_bin, ifname, by_mac, ap_meta);
	}
	let wifi_out = { by_mac: by_mac, aps: aps };
	S.wifi_info_cache = { ts: now_ms(), data: wifi_out };
	return wifi_out;
}

function get_bridge_fdb(bridges) {
	let cache_now = now_ms();
	if (S.bridge_fdb_cache.data != null && S.bridge_fdb_cache.ts > 0 &&
		(cache_now - S.bridge_fdb_cache.ts) >= 0 && (cache_now - S.bridge_fdb_cache.ts) < 3000)
		return S.bridge_fdb_cache.data;
	let fdb = {};
	let available = false;
	let tool = 'none';
	let br_bin = find_bin(['/sbin/bridge', '/usr/sbin/bridge', '/bin/bridge', '/usr/bin/bridge']);
	if (br_bin) {
		available = true;
		tool = 'ip-bridge';
		let raw = run_cmd(br_bin + ' fdb show 2>/dev/null');
		if (raw) {
			let lines = split(raw, '\n');
			for (let i = 0; i < length(lines); i++) {
				let line = trim(lines[i]);
				if (line == '')
					continue;
				if (index(line, ' permanent') >= 0 || index(line, ' router') >= 0)
					continue;
				let mm = match(line, /^([0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){5})[ \t]+dev[ \t]+([^ \t]+)(.*)$/);
				if (!mm)
					continue;
				let mac = lc(mm[1]);
				let port = mm[3];
				let rest = mm[4] || '';
				let master = null;
				let master_m = match(rest, /master[ \t]+([^ \t]+)/);
				if (master_m)
					master = master_m[1];
				// Ignore entries pointing directly to the bridge itself when a slave port entry exists
				if (!master && exists(bridges || {}, port))
					continue;
				fdb[mac] = { port: port, master: master };
			}
		}
		let fdb_out = { by_mac: fdb, available: available, tool: tool };
		S.bridge_fdb_cache = { ts: now_ms(), data: fdb_out };
		return fdb_out;
	}

	let brctl_bin = find_bin(['/usr/sbin/brctl', '/sbin/brctl', '/bin/brctl']);
	if (brctl_bin && bridges) {
		available = true;
		tool = 'brctl';
		let bnames = keys(bridges);
		for (let i = 0; i < length(bnames); i++) {
			let bname = bnames[i];
			if (!is_safe_ifname_arg(bname))
				continue;
			let pmap = {};
			let plist = bridges[bname] || [];
			for (let j = 0; j < length(plist); j++) {
				let pno_raw = read_trimmed('/sys/class/net/' + bname + '/brif/' + plist[j] + '/port_no');
				if (pno_raw) {
					let pno = (substr(pno_raw, 0, 2) == '0x') ? hex(substr(pno_raw, 2)) : int(pno_raw);
					if (pno > 0)
						pmap['' + pno] = plist[j];
				}
			}
			let raw = run_cmd(brctl_bin + ' showmacs ' + sh_single_quote(bname) + ' 2>/dev/null');
			if (!raw) continue;
			let lines = split(raw, '\n');
			for (let k = 1; k < length(lines); k++) {
				let cols = split(trim(lines[k]), /[ \t]+/);
				if (length(cols) >= 3 && cols[2] != 'yes') {
					let pno_k = '' + int(cols[0]);
					let mac = lc(cols[1]);
					if (is_valid_mac(mac) && exists(pmap, pno_k))
						fdb[mac] = { port: pmap[pno_k], master: bname };
				}
			}
		}
	}
	let fdb_out_fb = { by_mac: fdb, available: available, tool: tool };
	S.bridge_fdb_cache = { ts: now_ms(), data: fdb_out_fb };
	return fdb_out_fb;
}

function classify_client_conn(dev, port, wifi, fdb) {
	if (wifi)
		return 'wifi';
	let p = lc(port || dev || '');
	if (substr(p, 0, 2) == 'wg' || substr(p, 0, 3) == 'awg' || substr(p, 0, 3) == 'tun' || substr(p, 0, 3) == 'tap' || substr(p, 0, 4) == 'ppp')
		return 'vpn';
	if (fdb || substr(p, 0, 3) == 'lan' || substr(p, 0, 3) == 'eth' || substr(p, 0, 3) == 'sfp' || substr(p, 0, 2) == 'br')
		return 'wired';
	return 'unknown';
}

export { parse_wg_dump_output, refresh_wg_ages, get_wg_dump_cached, get_wg_meta_cached, list_bridge_topology, get_router_net_meta, parse_proc_net_dev, compute_iface_rate_deltas, sort_iface_list, get_interfaces, push_fast_ring_sample, get_fast_stats, list_wifi_netdevs, band_from_freq, parse_iw_survey_dump, parse_iw_station_dump, get_wifi_info, get_bridge_fdb, classify_client_conn };
