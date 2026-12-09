'use strict';

import * as fs from 'fs';
import * as uci from 'uci';
import { KNOWN_DOH_IPS, S, TCP_STATE_HEX } from 'observatory.state';
import { classify_iface_kind, decode_hex_ipv4, decode_hex_ipv6, find_bin, ip_in_cidrs, is_doh_domain, is_fake_ip_addr, is_multicast_or_bcast, is_private_ip, is_valid_ip, is_valid_mac, lookup_map_ip, normalize_ip, run_cmd, service_label, split_host_port } from 'observatory.common';
import { classify_client_conn, get_bridge_fdb, get_wg_dump_cached, get_wg_meta_cached, get_wifi_info } from 'observatory.net_meta';
import { resolve_egress_from_chains } from 'observatory.proxy';
import { lookup_ip_dns } from 'observatory.dns';
function update_client_subnet_flags(c, lan_cidrs, lan_primary_dev, seen_in_arp_neigh) {
	if (!c) return;
	if (c.entity_type == 'vpn_peer') {
		c.in_lan_subnet = false;
		c.subnet_anomaly = false;
		c.anomaly_reason = null;
		return;
	}
	let has_cidrs = (type(lan_cidrs) == 'array' && length(lan_cidrs) > 0);
	let in_sub = has_cidrs ? ip_in_cidrs(c.ip, lan_cidrs) : false;
	c.in_lan_subnet = in_sub;
	let has_l2 = is_valid_mac(c.mac) && (c.fdb_verified || seen_in_arp_neigh);
	if (has_cidrs && !in_sub && has_l2) {
		c.subnet_anomaly = true;
		c.anomaly_reason = 'IP вне подсети ' + (lan_primary_dev || 'br-lan');
	} else {
		c.subnet_anomaly = false;
		c.anomaly_reason = null;
	}
}

function make_client_entry(ip, mac, hostname, dev, wifi_by_mac, fdb_by_mac, slave_to_br, wg_server_peer_map, lan_cidrs, lan_primary_dev, seen_in_arp_neigh) {
	let m = lc(trim('' + (mac || '')));
	let wg_peer = lookup_map_ip(wg_server_peer_map, ip);
	if (wg_peer) {
		return {
			ip: ip,
			mac: m,
			hostname: hostname || ip,
			dev: wg_peer.dev,
			port: wg_peer.dev,
			master: wg_peer.dev,
			conn_type: 'vpn',
			entity_type: 'vpn_peer',
			fdb_verified: true,
			arp_verified: false,
			in_lan_subnet: false,
			subnet_anomaly: false,
			anomaly_reason: null,
			wg_endpoint_ip: wg_peer.endpoint_ip || null,
			wg_client_badge: null,
			is_wifi: false,
			wifi: null,
			rx_bps: 0,
			tx_bps: 0,
			rx_bytes: 0,
			tx_bytes: 0,
			conn_count: 0,
			dns_count: 0,
			top_domains: [],
			uplink_stats: [],
			ext_conns: 0,
			dns_matched_ext_conns: 0,
			unmatched_ext_conns: 0,
			ext_dns53_conns: 0,
			ext_dns53_servers: [],
			dot_doh_conns: 0,
			doh_servers: [],
			doh_suspect: false,
			offload_conns: 0,
			has_offload_flows: false,
			attr_clash_conns: 0,
			attr_conntrack_conns: 0,
			attr_estimate_conns: 0,
			attr_quality: 'conntrack'
		};
	}

	let wifi = (m != '' && exists(wifi_by_mac, m)) ? wifi_by_mac[m] : null;
	let fdb = (!wifi && m != '' && fdb_by_mac && exists(fdb_by_mac, m)) ? fdb_by_mac[m] : null;
	let arp_verified = seen_in_arp_neigh ? true : false;
	let raw_dev = dev || '';
	let port = wifi ? wifi.iface : (fdb ? fdb.port : (arp_verified ? raw_dev : ''));
	let master = wifi ? ((slave_to_br && exists(slave_to_br, wifi.iface)) ? slave_to_br[wifi.iface] : (raw_dev != '' ? raw_dev : null))
		: (fdb ? (fdb.master || ((slave_to_br && exists(slave_to_br, fdb.port)) ? slave_to_br[fdb.port] : (raw_dev != '' ? raw_dev : null)))
			: ((raw_dev != '' && slave_to_br && exists(slave_to_br, raw_dev)) ? slave_to_br[raw_dev] : null));
	if (raw_dev == '')
		raw_dev = master || port || '';
	let entry = {
		ip: ip,
		mac: m,
		hostname: hostname || ip,
		dev: raw_dev,
		port: port,
		master: master,
		conn_type: classify_client_conn(raw_dev, port, wifi, fdb),
		entity_type: 'lan',
		fdb_verified: (wifi != null || fdb != null),
		arp_verified: arp_verified,
		in_lan_subnet: false,
		subnet_anomaly: false,
		anomaly_reason: null,
		wg_endpoint_ip: null,
		wg_client_badge: null,
		is_wifi: (wifi != null),
		wifi: wifi,
		rx_bps: 0,
		tx_bps: 0,
		rx_bytes: 0,
		tx_bytes: 0,
		conn_count: 0,
		dns_count: 0,
		top_domains: [],
		uplink_stats: [],
		ext_conns: 0,
		dns_matched_ext_conns: 0,
		unmatched_ext_conns: 0,
		ext_dns53_conns: 0,
		ext_dns53_servers: [],
		dot_doh_conns: 0,
		doh_servers: [],
		doh_suspect: false,
		offload_conns: 0,
		has_offload_flows: false,
		attr_clash_conns: 0,
		attr_conntrack_conns: 0,
		attr_estimate_conns: 0,
		attr_quality: 'conntrack'
	};
	update_client_subnet_flags(entry, lan_cidrs, lan_primary_dev, seen_in_arp_neigh ? true : false);
	return entry;
}

function get_clients(router_ips, meta) {
	let clients_by_ip = {};
	let mac_to_info = {};
	let seen_arp_by_ip = {};
	let slave_to_br = meta ? (meta.slave_to_br || {}) : {};
	let bridges = meta ? (meta.bridges || {}) : {};
	let wan_devs = meta ? (meta.wan_devs || {}) : {};
	let wan_neighbor_ips = meta ? (meta.wan_neighbor_ips || {}) : {};
	let dsa_conduits = meta ? (meta.dsa_conduits || {}) : {};
	let dev_meta = meta ? (meta.dev_meta || {}) : {};
	let lan_cidrs = meta ? (meta.lan_cidrs || []) : [];
	let lan_primary_dev = meta ? (meta.lan_primary_dev || 'br-lan') : 'br-lan';
	let wg_meta = (meta && meta.wg_meta) ? meta.wg_meta : get_wg_meta_cached();
	let wg_server_peer_map = wg_meta ? (wg_meta.wg_server_peer_map || {}) : {};
	let wg_endpoint_map = wg_meta ? (wg_meta.wg_endpoint_map || {}) : {};

	let is_excluded_ip = function(ip) {
		if (!ip || ip == '' || ip == '0.0.0.0' || ip == '::' || ip == '127.0.0.1' || ip == '::1')
			return true;
		if (!is_valid_ip(ip))
			return true;
		if (substr(ip, 0, 4) == '127.' || substr(ip, 0, 8) == '169.254.')
			return true;
		if (substr(lc(ip), 0, 4) == 'fe80' || is_multicast_or_bcast(ip) || is_fake_ip_addr(ip, '198.18.0.0/15'))
			return true;
		if (lookup_map_ip(router_ips, ip) != null)
			return true;
		if (lookup_map_ip(wan_neighbor_ips, ip) != null)
			return true;
		return false;
	};

	let wifi_res = get_wifi_info(slave_to_br);
	let raw_wifi_by_mac = wifi_res.by_mac || {};
	let wifi_by_mac = {};
	let raw_wkeys = keys(raw_wifi_by_mac);
	for (let i = 0; i < length(raw_wkeys); i++) {
		let wk = lc(trim('' + raw_wkeys[i]));
		if (wk != '')
			wifi_by_mac[wk] = raw_wifi_by_mac[raw_wkeys[i]];
	}
	let fdb_res = get_bridge_fdb(bridges);
	let raw_fdb_by_mac = fdb_res.by_mac || {};
	let fdb_by_mac = {};
	let raw_fkeys = keys(raw_fdb_by_mac);
	for (let i = 0; i < length(raw_fkeys); i++) {
		let fk = lc(trim('' + raw_fkeys[i]));
		if (fk != '')
			fdb_by_mac[fk] = raw_fdb_by_mac[raw_fkeys[i]];
	}
	let ip_to_mac = {};
	let record_ip_mac = function(ip, mac) {
		let cm = lc(trim('' + (mac || '')));
		if (ip && is_valid_mac(cm) && cm != '00:00:00:00:00:00' && cm != 'ff:ff:ff:ff:ff:ff')
			ip_to_mac[ip] = cm;
	};

	let has_lan_l2_mac = function(mac) {
		let cm = lc(trim('' + (mac || '')));
		return is_valid_mac(cm) && (exists(wifi_by_mac, cm) || exists(fdb_by_mac, cm));
	};

	let can_seed_client = function(ip, mac) {
		if (lookup_map_ip(wg_server_peer_map, ip) != null)
			return true;
		if (ip_in_cidrs(ip, lan_cidrs))
			return true;
		if (has_lan_l2_mac(mac))
			return true;
		return false;
	};

	// Seed active WG server peers (so tunnel clients always attach to wgX, never br-lan)
	let sp_keys = keys(wg_server_peer_map);
	for (let i = 0; i < length(sp_keys); i++) {
		let sp = wg_server_peer_map[sp_keys[i]];
		let tip = sp.tunnel_ip;
		if (!tip || exists(clients_by_ip, tip) || is_excluded_ip(tip))
			continue;
		if (sp.active || sp.latest_handshake_sec != null || sp.endpoint_ip != null || (sp.transfer_rx + sp.transfer_tx) > 0)
			clients_by_ip[tip] = make_client_entry(tip, '', tip, sp.dev, wifi_by_mac, fdb_by_mac, slave_to_br, wg_server_peer_map, lan_cidrs, lan_primary_dev, false);
	}

	// 0. Static DHCP host hints from UCI (/etc/config/dhcp) and /etc/ethers
	let cur = uci.cursor();
	cur.foreach('dhcp', 'host', function(s) {
		let hname = s.name ? trim('' + s.name) : '';
		let hip = s.ip ? trim('' + s.ip) : '';
		let macs = [];
		if (type(s.mac) == 'array') {
			for (let j = 0; j < length(s.mac); j++)
				push(macs, lc(trim('' + s.mac[j])));
		} else if (s.mac) {
			let mp = split(trim('' + s.mac), /[ \t]+/);
			for (let j = 0; j < length(mp); j++)
				if (mp[j] != '') push(macs, lc(mp[j]));
		}
		for (let j = 0; j < length(macs); j++) {
			let mac = lc(trim('' + macs[j]));
			if (!is_valid_mac(mac))
				continue;
			if (hname != '')
				mac_to_info[mac] = { name: hname };
			if (hip != '' && is_valid_ip(hip) && !is_excluded_ip(hip) && can_seed_client(hip, mac)) {
				record_ip_mac(hip, mac);
				clients_by_ip[hip] = make_client_entry(hip, mac, hname || hip, ip_in_cidrs(hip, lan_cidrs) ? lan_primary_dev : '', wifi_by_mac, fdb_by_mac, slave_to_br, wg_server_peer_map, lan_cidrs, lan_primary_dev, false);
			}
		}
	});

	let ethers = fs.readfile('/etc/ethers');
	if (ethers) {
		let lines = split(ethers, '\n');
		for (let i = 0; i < length(lines); i++) {
			let line = trim(lines[i]);
			if (line == '' || substr(line, 0, 1) == '#')
				continue;
			let parts = split(line, /[ \t]+/);
			if (length(parts) >= 2 && is_valid_mac(parts[0])) {
				let mac = lc(trim(parts[0]));
				let val = parts[1];
				if (is_valid_ip(val)) {
					if (!is_excluded_ip(val) && !exists(clients_by_ip, val) && can_seed_client(val, mac)) {
						record_ip_mac(val, mac);
						let known_name = exists(mac_to_info, mac) ? mac_to_info[mac].name : '';
						clients_by_ip[val] = make_client_entry(val, mac, known_name || val, ip_in_cidrs(val, lan_cidrs) ? lan_primary_dev : '', wifi_by_mac, fdb_by_mac, slave_to_br, wg_server_peer_map, lan_cidrs, lan_primary_dev, false);
					}
				} else if (!exists(mac_to_info, mac) || mac_to_info[mac].name == '') {
					mac_to_info[mac] = { name: val };
				}
			}
		}
	}

	// 1. DHCP leases: <expiry> <mac> <ip> <hostname> <duid>
	let leases = fs.readfile('/tmp/dhcp.leases');
	if (leases) {
		let lines = split(leases, '\n');
		for (let i = 0; i < length(lines); i++) {
			let line = trim(lines[i]);
			if (line == '')
				continue;
			let parts = split(line, /[ \t]+/);
			if (length(parts) >= 4) {
				let mac = lc(trim(parts[1]));
				let ip = parts[2];
				let name = (parts[3] && parts[3] != '*') ? parts[3] : '';
				if (is_valid_mac(mac) && (!exists(mac_to_info, mac) || mac_to_info[mac].name == ''))
					mac_to_info[mac] = { name: name };
				if (!is_excluded_ip(ip) && can_seed_client(ip, mac)) {
					record_ip_mac(ip, mac);
					clients_by_ip[ip] = make_client_entry(ip, mac, name || (exists(mac_to_info, mac) ? mac_to_info[mac].name : '') || ip, ip_in_cidrs(ip, lan_cidrs) ? lan_primary_dev : '', wifi_by_mac, fdb_by_mac, slave_to_br, wg_server_peer_map, lan_cidrs, lan_primary_dev, false);
				}
			}
		}
	}

	// 1b. DHCPv6 / SLAAC hostnames from /tmp/hosts/odhcpd
	let odhcpd_ip_names = {};
	let odhcpd_raw = fs.readfile('/tmp/hosts/odhcpd');
	if (odhcpd_raw) {
		let lines = split(odhcpd_raw, '\n');
		for (let i = 0; i < length(lines); i++) {
			let line = trim(lines[i]);
			if (line == '' || substr(line, 0, 1) == '#')
				continue;
			let parts = split(line, /[ \t]+/);
			if (length(parts) >= 2) {
				let ip = parts[0];
				let nip = normalize_ip(ip);
				let hname = parts[1];
				if (!is_valid_ip(ip) || hname == '' || hname == '*')
					continue;
				odhcpd_ip_names[ip] = hname;
				odhcpd_ip_names[nip] = hname;
				if (exists(clients_by_ip, ip) && (clients_by_ip[ip].hostname == ip || clients_by_ip[ip].hostname == ''))
					clients_by_ip[ip].hostname = hname;
			}
		}
	}

	let is_non_lan_arp_dev = function(dev) {
		if (!dev || dev == '' || dev == 'lo')
			return true;
		if (exists(wan_devs, dev) || exists(dsa_conduits, dev))
			return true;
		let dm = exists(dev_meta, dev) ? dev_meta[dev] : null;
		let kind = classify_iface_kind(dev, dm, {});
		if (kind == 'wan' || kind == 'vpn')
			return true;
		return false;
	};

	// 2. /proc/net/arp (exclude WAN, VPN & DSA conduits)
	let arp = fs.readfile('/proc/net/arp');
	if (arp) {
		let lines = split(arp, '\n');
		for (let i = 1; i < length(lines); i++) {
			let line = trim(lines[i]);
			if (line == '')
				continue;
			let parts = split(line, /[ \t]+/);
			if (length(parts) >= 6) {
				let ip = trim(parts[0]);
				let flags = parts[2];
				let mac = lc(trim(parts[3]));
				let dev = trim(parts[5]);
				if (exists(wan_devs, dev)) {
					if (is_valid_ip(ip)) {
						wan_neighbor_ips[ip] = true;
						wan_neighbor_ips[normalize_ip(ip)] = true;
					}
					continue;
				}
				if (is_non_lan_arp_dev(dev))
					continue;
				if (!is_valid_mac(mac) || mac == '00:00:00:00:00:00' || mac == 'ff:ff:ff:ff:ff:ff' || flags == '0x0')
					continue;
				if (is_excluded_ip(ip))
					continue;
				record_ip_mac(ip, mac);
				seen_arp_by_ip[ip] = true;
				if (!exists(clients_by_ip, ip)) {
					let known_name = exists(mac_to_info, mac) ? mac_to_info[mac].name : '';
					clients_by_ip[ip] = make_client_entry(ip, mac, known_name || ip, dev, wifi_by_mac, fdb_by_mac, slave_to_br, wg_server_peer_map, lan_cidrs, lan_primary_dev, true);
				} else {
					let cur_c = clients_by_ip[ip];
					if (cur_c.entity_type == 'vpn_peer')
						continue;
					cur_c.dev = dev;
					if (!is_valid_mac(cur_c.mac) || cur_c.mac == '00:00:00:00:00:00')
						cur_c.mac = mac;
					let cmac = lc(trim('' + (cur_c.mac || '')));
					cur_c.mac = cmac;
					if (!cur_c.wifi && cmac != '' && exists(wifi_by_mac, cmac)) {
						cur_c.wifi = wifi_by_mac[cmac];
						cur_c.is_wifi = true;
					}
					let fdb = (!cur_c.is_wifi && cmac != '' && exists(fdb_by_mac, cmac)) ? fdb_by_mac[cmac] : null;
					cur_c.port = cur_c.wifi ? cur_c.wifi.iface : (fdb ? fdb.port : dev);
					cur_c.master = cur_c.wifi ? ((slave_to_br && exists(slave_to_br, cur_c.wifi.iface)) ? slave_to_br[cur_c.wifi.iface] : (dev || 'br-lan'))
						: (fdb ? (fdb.master || ((slave_to_br && exists(slave_to_br, fdb.port)) ? slave_to_br[fdb.port] : dev))
							: ((slave_to_br && exists(slave_to_br, dev)) ? slave_to_br[dev] : null));
					cur_c.conn_type = classify_client_conn(dev, cur_c.port, cur_c.wifi, fdb);
					cur_c.fdb_verified = (cur_c.wifi != null || fdb != null);
					cur_c.arp_verified = true;
					update_client_subnet_flags(cur_c, lan_cidrs, lan_primary_dev, true);
				}
			}
		}
	}

	// 3. IPv6 neighbors via ip -6 neigh (exclude WAN, VPN & DSA conduits)
	let ip_bin = find_bin(['/sbin/ip', '/usr/sbin/ip', '/bin/ip']);
	if (ip_bin) {
		let neigh = run_cmd(ip_bin + ' -6 neigh show 2>/dev/null');
		if (neigh) {
			let lines = split(neigh, '\n');
			for (let i = 0; i < length(lines); i++) {
				let m = match(lines[i], /^([0-9a-fA-F:]+)[ \t]+dev[ \t]+([^ \t]+)[ \t]+lladdr[ \t]+([0-9a-fA-F:]+)[ \t]+([^ \t]+)/);
				if (m) {
					let ip6 = trim(m[1]);
					let dev = trim(m[2]);
					let mac = lc(trim(m[3]));
					let state = uc(trim(m[4]));
					if (exists(wan_devs, dev)) {
						if (is_valid_ip(ip6)) {
							wan_neighbor_ips[ip6] = true;
							wan_neighbor_ips[normalize_ip(ip6)] = true;
						}
						continue;
					}
					if (is_non_lan_arp_dev(dev))
						continue;
					if (!is_valid_mac(mac) || mac == '00:00:00:00:00:00' || mac == 'ff:ff:ff:ff:ff:ff' ||
						state == 'FAILED' || state == 'INCOMPLETE' || substr(lc(ip6), 0, 4) == 'fe80')
						continue;
					if (is_excluded_ip(ip6))
						continue;
					record_ip_mac(ip6, mac);
					seen_arp_by_ip[ip6] = true;
					let odhcpd_name = exists(odhcpd_ip_names, ip6) ? odhcpd_ip_names[ip6] : (exists(odhcpd_ip_names, normalize_ip(ip6)) ? odhcpd_ip_names[normalize_ip(ip6)] : '');
					if (!exists(clients_by_ip, ip6)) {
						let known_name = odhcpd_name || (exists(mac_to_info, mac) ? mac_to_info[mac].name : '');
						clients_by_ip[ip6] = make_client_entry(ip6, mac, known_name || ip6, dev, wifi_by_mac, fdb_by_mac, slave_to_br, wg_server_peer_map, lan_cidrs, lan_primary_dev, true);
					} else {
						let cur_c = clients_by_ip[ip6];
						cur_c.arp_verified = true;
						if (odhcpd_name != '' && (cur_c.hostname == ip6 || cur_c.hostname == ''))
							cur_c.hostname = odhcpd_name;
						if (cur_c.entity_type != 'vpn_peer') {
							if (!is_valid_mac(cur_c.mac) || cur_c.mac == '00:00:00:00:00:00')
								cur_c.mac = mac;
							if (cur_c.dev == '')
								cur_c.dev = dev;
							update_client_subnet_flags(cur_c, lan_cidrs, lan_primary_dev, true);
						}
					}
				}
			}
		}
	}

	// 4. Final reconciliation pass: Wi-Fi AP, Bridge FDB, and WG server peer badges
	let cips = keys(clients_by_ip);
	for (let i = 0; i < length(cips); i++) {
		let c = clients_by_ip[cips[i]];
		if (!c || c.entity_type == 'vpn_peer')
			continue;
		let cmac = lc(trim('' + (c.mac || '')));
		if ((!is_valid_mac(cmac) || cmac == '00:00:00:00:00:00') && exists(ip_to_mac, c.ip))
			cmac = ip_to_mac[c.ip];
		c.mac = cmac;
		if (is_valid_mac(cmac)) {
			if (exists(mac_to_info, cmac) && mac_to_info[cmac].name != '' && (c.hostname == c.ip || c.hostname == ''))
				c.hostname = mac_to_info[cmac].name;
			if (exists(wifi_by_mac, cmac)) {
				let w = wifi_by_mac[cmac];
				c.is_wifi = true;
				c.wifi = w;
				c.port = w.iface;
				c.master = (slave_to_br && exists(slave_to_br, w.iface) && slave_to_br[w.iface]) ? slave_to_br[w.iface] : 'br-lan';
				if (c.dev == '')
					c.dev = c.master || w.iface;
				c.conn_type = 'wifi';
				c.fdb_verified = true;
			} else if (!c.is_wifi && exists(fdb_by_mac, cmac)) {
				let f = fdb_by_mac[cmac];
				c.port = f.port;
				c.master = f.master || ((slave_to_br && exists(slave_to_br, f.port)) ? slave_to_br[f.port] : (c.master || null));
				if (c.dev == '')
					c.dev = c.master || f.port;
				c.conn_type = classify_client_conn(c.dev, c.port, null, f);
				c.fdb_verified = true;
			}
			update_client_subnet_flags(c, lan_cidrs, lan_primary_dev, c.arp_verified ? true : false);
		}
		if (c.entity_type == 'lan') {
			let ep_hit = lookup_map_ip(wg_endpoint_map, c.ip);
			if (ep_hit)
				c.wg_client_badge = { dev: ep_hit.dev, tunnel_ip: ep_hit.tunnel_ip };
		}
	}

	return {
		clients: clients_by_ip,
		wifi_by_mac: wifi_by_mac,
		wifi_aps: wifi_res.aps,
		fdb_by_mac: fdb_by_mac,
		fdb_available: fdb_res.available,
		fdb_tool: fdb_res.tool
	};
}

function parse_conntrack(dt_sec, now_t, clients_by_ip, meta, wifi_by_mac, fdb_by_mac, iface_kind_by_dev, dns_log_enabled, proxy_info, clash_info, proxy_socket_5tuples) {
	let router_ips = meta.ips;
	let default_wan_dev = meta.default_wan_dev || '';
	let slave_to_br = meta.slave_to_br || {};
	let wan_neighbor_ips = meta.wan_neighbor_ips || {};
	let lan_cidrs = meta.lan_cidrs || [];
	let lan_primary_dev = meta.lan_primary_dev || 'br-lan';
	let wg_by_dev = meta.wg_by_dev || get_wg_dump_cached();
	let wg_meta = meta.wg_meta || get_wg_meta_cached();
	let wg_server_peer_map = wg_meta ? (wg_meta.wg_server_peer_map || {}) : {};
	let endpoint_underlay_map = wg_meta ? (wg_meta.endpoint_underlay_map || {}) : {};
	let wg_endpoint_map = wg_meta ? (wg_meta.wg_endpoint_map || {}) : {};
	let proxy_detected = proxy_info ? (proxy_info.detected || (clash_info && clash_info.reachable)) : false;
	let proxy_label = proxy_info ? (proxy_info.name || '') : '';
	let fakeip_cidr = (proxy_info && proxy_info.fakeip_cidr) ? proxy_info.fakeip_cidr : '198.18.0.0/15';
	let gw_devs = {};
	for (let i = 0; i < length(meta.gateways || []); i++)
		gw_devs[meta.gateways[i].dev] = true;
	let raw = fs.readfile('/proc/net/nf_conntrack');
	let connections = [];
	let new_prev = {};

	let total_rx_bps = 0;
	let total_tx_bps = 0;
	let total_rx_bytes = 0;
	let total_tx_bytes = 0;
	let management_rx_bps = 0;
	let management_tx_bps = 0;
	let wan_transit_rx_bps = 0;
	let wan_transit_tx_bps = 0;
	let local_router_rx_bps = 0;
	let local_router_tx_bps = 0;
	let underlay_rx_bps = 0;
	let underlay_tx_bps = 0;
	let tcp_count = 0;
	let udp_count = 0;
	let other_count = 0;
	let dns_matched_conns = 0;
	let dns_only_matched_conns = 0;
	let dns_external_conns = 0;
	let ext_dns53_conns = 0;
	let dot_doh_conns = 0;
	let dot_853_conns = 0;
	let doh_443_conns = 0;
	let offload_conns = 0;
	let hw_offload_conns = 0;
	let offload_rx_bps = 0;
	let offload_tx_bps = 0;
	let attr_clash_conns = 0;
	let attr_conntrack_conns = 0;
	let attr_estimate_conns = 0;
	let proxy_unmatched_conns = 0;
	let ext_dns53_server_counts = {};
	let doh_server_counts = {};
	let client_ext53_servers = {};
	let client_doh_servers = {};
	let hist_clients = {};
	let hist_domains = {};
	let ct_rx_delta = 0;
	let ct_tx_delta = 0;

	if (!raw) {
		S.prev_conntrack = {};
		S.conntrack_seeded = false;
		return {
			connections: connections,
			summary: {
				rx_bps: 0, tx_bps: 0,
				total_rx_bytes: 0, total_tx_bytes: 0,
				management_rx_bps: 0, management_tx_bps: 0,
				wan_transit_rx_bps: 0, wan_transit_tx_bps: 0,
				local_router_rx_bps: 0, local_router_tx_bps: 0,
				underlay_rx_bps: 0, underlay_tx_bps: 0,
				tcp_count: 0, udp_count: 0, other_count: 0,
				dns_matched_conns: 0, dns_only_matched_conns: 0, dns_external_conns: 0,
				ext_dns53_conns: 0, ext_dns53_servers: [],
				dot_doh_conns: 0, dot_853_conns: 0, doh_443_conns: 0, doh_servers: [],
				doh_suspect_clients: 0,
				offload_conns: 0, hw_offload_conns: 0,
				offload_rx_bps: 0, offload_tx_bps: 0,
				attr_clash_conns: 0, attr_conntrack_conns: 0, attr_estimate_conns: 0,
				proxy_unmatched_conns: 0,
				clash_reachable: (clash_info && clash_info.reachable) ? true : false
			},
			hist_clients: hist_clients,
			hist_domains: hist_domains,
			ct_rx_delta: 0,
			ct_tx_delta: 0
		};
	}

	let is_known_client_ip = function(ip) {
		if (!ip || ip == '')
			return false;
		if (exists(clients_by_ip, ip))
			return true;
		if (lookup_map_ip(wg_server_peer_map, ip) != null)
			return true;
		if (ip_in_cidrs(ip, lan_cidrs) &&
			lookup_map_ip(wan_neighbor_ips, ip) == null &&
			lookup_map_ip(router_ips, ip) == null)
			return true;
		return false;
	};

	let client_domain_bytes = {};
	let client_uplink_map = {};
	let lines = split(raw, '\n');

	for (let i = 0; i < length(lines); i++) {
		let line = trim(lines[i]);
		if (line == '')
			continue;

		let parts = split(line, /[ \t]+/);
		if (length(parts) < 6)
			continue;

		let l3 = parts[0];
		let proto = parts[2];
		let ttl = int(parts[4] || '0');

		let state = '';
		let idx = 5;
		if (proto == 'tcp' && idx < length(parts) && index(parts[idx], '=') < 0) {
			state = parts[idx];
			idx++;
		}

		let orig = { src: '', dst: '', sport: 0, dport: 0, packets: 0, bytes: 0 };
		let reply = { src: '', dst: '', sport: 0, dport: 0, packets: 0, bytes: 0 };
		let seen_src = 0;
		let seen_dst = 0;
		let seen_sport = 0;
		let seen_dport = 0;
		let seen_pkt = 0;
		let seen_byt = 0;
		let flags = [];
		let mark_raw = null;

		for (let j = idx; j < length(parts); j++) {
			let tok = parts[j];
			let eq = index(tok, '=');
			if (eq < 0) {
				if (substr(tok, 0, 1) == '[')
					push(flags, substr(tok, 1, length(tok) - 2));
				continue;
			}
			let k = substr(tok, 0, eq);
			let v = substr(tok, eq + 1);
			if (k == 'src') {
				if (seen_src == 0) orig.src = v; else reply.src = v;
				seen_src++;
			} else if (k == 'dst') {
				if (seen_dst == 0) orig.dst = v; else reply.dst = v;
				seen_dst++;
			} else if (k == 'sport') {
				if (seen_sport == 0) orig.sport = int(v); else reply.sport = int(v);
				seen_sport++;
			} else if (k == 'dport') {
				if (seen_dport == 0) orig.dport = int(v); else reply.dport = int(v);
				seen_dport++;
			} else if (k == 'packets') {
				if (seen_pkt == 0) orig.packets = int(v); else reply.packets = int(v);
				seen_pkt++;
			} else if (k == 'bytes') {
				if (seen_byt == 0) orig.bytes = int(v); else reply.bytes = int(v);
				seen_byt++;
			} else if (k == 'mark') {
				mark_raw = v;
			}
		}

		if (orig.src == '' || orig.dst == '')
			continue;

		if (orig.src == '127.0.0.1' || orig.dst == '127.0.0.1' || orig.src == '::1' || orig.dst == '::1')
			continue;

		let hw_offload = (index(flags, 'HW_OFFLOAD') >= 0);
		let offload = (index(flags, 'OFFLOAD') >= 0 || hw_offload);
		let mark_val = null;
		if (mark_raw != null && mark_raw != '' && !match(lc(mark_raw), /^(0x)?0+$/)) {
			if (substr(lc(mark_raw), 0, 2) == '0x')
				mark_val = lc(mark_raw);
			else if (match(mark_raw, /^[0-9]+$/))
				mark_val = sprintf('0x%x', int(mark_raw));
			else
				mark_val = mark_raw;
		}
		let reply_src = (reply.src != '') ? reply.src : null;
		let reply_dst = (reply.dst != '') ? reply.dst : null;
		let reply_sport = (reply.src != '' || reply.sport > 0) ? reply.sport : null;
		let reply_dport = (reply.dst != '' || reply.dport > 0) ? reply.dport : null;
		let has_snat = (reply.dst != '' && (reply.dst != orig.src || (orig.sport > 0 && reply.dport != orig.sport)));
		let has_dnat = (reply.src != '' && (reply.src != orig.dst || (orig.dport > 0 && reply.sport != orig.dport)));
		let nat_src = has_snat ? reply.dst : null;
		let nat_dst = has_dnat ? reply.src : null;
		let nat_sport = has_snat ? reply.dport : null;
		let nat_dport = has_dnat ? reply.sport : null;
		let nat_type = (has_snat && has_dnat) ? 'SNAT+DNAT' : (has_snat ? 'SNAT' : (has_dnat ? 'DNAT' : null));

		if (state == '') {
			if (index(flags, 'ASSURED') >= 0)
				state = 'ASSURED';
			else if (index(flags, 'UNREPLIED') >= 0)
				state = 'UNREPLIED';
			else
				state = 'ACTIVE';
		}

		if (proto == 'tcp') tcp_count++;
		else if (proto == 'udp') udp_count++;
		else other_count++;

		let key = proto + '|' + orig.src + '|' + orig.sport + '|' + orig.dst + '|' + orig.dport;
		let tx_bps = 0;
		let rx_bps = 0;
		let d_orig = 0;
		let d_reply = 0;

		if (S.conntrack_seeded && dt_sec > 0.05) {
			if (exists(S.prev_conntrack, key)) {
				let p = S.prev_conntrack[key];
				let diff_tx = orig.bytes - p.b_orig;
				let diff_rx = reply.bytes - p.b_reply;
				if (diff_tx > 0) {
					d_orig = diff_tx;
					tx_bps = int(diff_tx / dt_sec);
				}
				if (diff_rx > 0) {
					d_reply = diff_rx;
					rx_bps = int(diff_rx / dt_sec);
				}
			} else if (dt_sec <= 60 && orig.bytes <= 20971520 && reply.bytes <= 20971520) {
				d_orig = orig.bytes;
				d_reply = reply.bytes;
				if (orig.bytes > 0)
					tx_bps = int(orig.bytes / dt_sec);
				if (reply.bytes > 0)
					rx_bps = int(reply.bytes / dt_sec);
			}
		}

		new_prev[key] = {
			b_orig: orig.bytes,
			b_reply: reply.bytes,
			ts: now_t
		};

		let is_router_orig = lookup_map_ip(router_ips, orig.src) != null;
		let is_router_dst = lookup_map_ip(router_ips, orig.dst) != null;
		let is_dnat_to_client = is_router_dst && reply.src != '' && reply.src != orig.dst &&
			lookup_map_ip(router_ips, reply.src) == null && is_known_client_ip(reply.src);

		let src_is_local = is_known_client_ip(orig.src);
		let dst_is_local = is_known_client_ip(orig.dst);

		let client_ip = orig.src;
		let client_port = orig.sport;
		let remote_ip = orig.dst;
		let remote_port = orig.dport;
		let c_rx_bps = rx_bps;
		let c_tx_bps = tx_bps;
		let c_rx_bytes = reply.bytes;
		let c_tx_bytes = orig.bytes;
		let c_rx_pkts = reply.packets;
		let c_tx_pkts = orig.packets;
		let c_d_rx = d_reply;
		let c_d_tx = d_orig;
		let is_router_flow = is_router_orig;

		if (is_dnat_to_client) {
			client_ip = reply.src;
			client_port = reply.sport;
			remote_ip = orig.src;
			remote_port = orig.sport;
			c_rx_bps = tx_bps;
			c_tx_bps = rx_bps;
			c_rx_bytes = orig.bytes;
			c_tx_bytes = reply.bytes;
			c_rx_pkts = orig.packets;
			c_tx_pkts = reply.packets;
			c_d_rx = d_orig;
			c_d_tx = d_reply;
			is_router_flow = false;
		} else if (!src_is_local && (dst_is_local || is_router_dst)) {
			client_ip = orig.dst;
			client_port = orig.dport;
			remote_ip = orig.src;
			remote_port = orig.sport;
			c_rx_bps = tx_bps;
			c_tx_bps = rx_bps;
			c_rx_bytes = orig.bytes;
			c_tx_bytes = reply.bytes;
			c_rx_pkts = orig.packets;
			c_tx_pkts = reply.packets;
			c_d_rx = d_orig;
			c_d_tx = d_reply;
			if (is_router_dst && !exists(clients_by_ip, client_ip))
				is_router_flow = true;
		}

		// Register unseen LAN/VPN-peer clients ONLY if replied/assured AND in lan_cidrs or wg_server_peer_map (prevents phantom [UNREPLIED] scan IPs)
		let ct_replied = (index(flags, 'UNREPLIED') < 0) && (reply.packets > 0 || index(flags, 'ASSURED') >= 0);
		let can_register = ct_replied &&
			!exists(clients_by_ip, client_ip) &&
			is_valid_ip(client_ip) &&
			client_ip != '0.0.0.0' && client_ip != '::' &&
			substr(client_ip, 0, 4) != '127.' &&
			substr(client_ip, 0, 8) != '169.254.' &&
			substr(lc(client_ip), 0, 4) != 'fe80' &&
			!is_multicast_or_bcast(client_ip) &&
			!is_fake_ip_addr(client_ip, fakeip_cidr) &&
			lookup_map_ip(router_ips, client_ip) == null &&
			lookup_map_ip(wan_neighbor_ips, client_ip) == null &&
			(lookup_map_ip(wg_server_peer_map, client_ip) != null || ip_in_cidrs(client_ip, lan_cidrs));
		if (can_register) {
			let nc = make_client_entry(client_ip, '', client_ip, ip_in_cidrs(client_ip, lan_cidrs) ? lan_primary_dev : '', wifi_by_mac, fdb_by_mac, slave_to_br, wg_server_peer_map, lan_cidrs, lan_primary_dev, false);
			if (nc.entity_type == 'lan') {
				let ep_hit = lookup_map_ip(wg_endpoint_map, client_ip);
				if (ep_hit)
					nc.wg_client_badge = { dev: ep_hit.dev, tunnel_ip: ep_hit.tunnel_ip };
			}
			clients_by_ip[client_ip] = nc;
		}

		// Determine real kernel egress uplink device, forcing 'local' for router/LAN-local flows
		let resolved_dev = default_wan_dev || '';
		if (is_router_dst && !is_dnat_to_client) {
			resolved_dev = 'local';
		} else if (reply.dst != '' && reply.dst != client_ip && lookup_map_ip(router_ips, reply.dst) != null) {
			resolved_dev = lookup_map_ip(router_ips, reply.dst);
		} else if (is_router_orig && lookup_map_ip(router_ips, orig.src) != null) {
			resolved_dev = lookup_map_ip(router_ips, orig.src);
		} else if (is_dnat_to_client && lookup_map_ip(router_ips, orig.dst) != null) {
			resolved_dev = lookup_map_ip(router_ips, orig.dst);
		} else if (src_is_local && dst_is_local && !is_router_orig && !is_router_dst) {
			resolved_dev = 'local';
		}

		let resolved_kind = (resolved_dev == 'local' || resolved_dev == 'lo') ? 'local' : (
			(iface_kind_by_dev && exists(iface_kind_by_dev, resolved_dev))
				? iface_kind_by_dev[resolved_dev]
				: classify_iface_kind(resolved_dev, (meta.dev_meta && exists(meta.dev_meta, resolved_dev)) ? meta.dev_meta[resolved_dev] : null, gw_devs)
		);
		let resolved_is_conduit = (meta.dsa_conduits && exists(meta.dsa_conduits, resolved_dev)) ||
			(meta.dev_meta && exists(meta.dev_meta, resolved_dev) && meta.dev_meta[resolved_dev].is_dsa_conduit);
		let resolved_wg = (wg_by_dev && exists(wg_by_dev, resolved_dev)) ? wg_by_dev[resolved_dev] : null;
		let resolved_is_wg_server = (resolved_wg && resolved_wg.wg_role == 'server');

		let egress_dev = resolved_dev;
		if (resolved_dev == 'local' || resolved_dev == 'lo' ||
			resolved_kind == 'bridge' || resolved_kind == 'lan_port' || resolved_kind == 'wifi_ap' ||
			resolved_is_conduit || resolved_is_wg_server) {
			egress_dev = 'local';
		}

		let fake_hit = is_fake_ip_addr(remote_ip, fakeip_cidr);
		let is_fake_ip = fake_hit ? true : false;
		let fake_ip = fake_hit ? remote_ip : null;
		let real_ip = null;
		let via_proxy = false;
		let proxy_name = null;
		let proxy_chain = null;
		let clash_rule = null;
		let clash_node = null;
		let attr_source = 'l4_port';

		let dns_hit = lookup_ip_dns(remote_ip);
		let domain = dns_hit ? dns_hit.domain : null;
		let cname = dns_hit ? dns_hit.cname : null;

		let c_src_norm = normalize_ip(client_ip);
		let clash_conn = null;
		if (!is_router_flow && clash_info && clash_info.reachable) {
			let ck4 = proto + '|' + c_src_norm + '|' + client_port + '|' + remote_port;
			let ck3 = proto + '|' + c_src_norm + '|' + client_port;
			if (exists(clash_info.by_flow, ck4))
				clash_conn = clash_info.by_flow[ck4];
			else if (exists(clash_info.by_flow_noport, ck3))
				clash_conn = clash_info.by_flow_noport[ck3];
		}

		if (clash_conn != null) {
			via_proxy = true;
			proxy_name = (proxy_label != '') ? proxy_label : 'proxy';
			proxy_chain = clash_conn.chain_str;
			clash_rule = clash_conn.clash_rule || null;
			clash_node = clash_conn.clash_node || clash_conn.chain_str || null;
			if (clash_conn.host != '' && (domain == null || is_fake_ip))
				domain = clash_conn.host;
			if (clash_conn.dest_ip != '' && is_valid_ip(clash_conn.dest_ip) && !is_fake_ip_addr(clash_conn.dest_ip, fakeip_cidr))
				real_ip = clash_conn.dest_ip;

			let ov_dev = resolve_egress_from_chains(clash_conn.chains, meta, iface_kind_by_dev, wg_by_dev, default_wan_dev);
			if (ov_dev) {
				egress_dev = ov_dev;
				resolved_kind = (iface_kind_by_dev && exists(iface_kind_by_dev, ov_dev))
					? iface_kind_by_dev[ov_dev]
					: classify_iface_kind(ov_dev, (meta.dev_meta && exists(meta.dev_meta, ov_dev)) ? meta.dev_meta[ov_dev] : null, gw_devs);
			} else {
				let is_reject = false;
				let is_direct = false;
				for (let ci = 0; ci < length(clash_conn.chains); ci++) {
					let lc_c = lc(trim('' + clash_conn.chains[ci]));
					if (lc_c == 'block' || lc_c == 'reject' || lc_c == 'dns-out')
						is_reject = true;
					if (lc_c == 'direct' || lc_c == 'direct-out' || lc_c == 'bypass')
						is_direct = true;
				}
				if (is_direct && default_wan_dev != '' && !(src_is_local && dst_is_local)) {
					egress_dev = default_wan_dev;
					resolved_kind = (iface_kind_by_dev && exists(iface_kind_by_dev, default_wan_dev))
						? iface_kind_by_dev[default_wan_dev] : 'wan';
				} else if (!is_reject && !(src_is_local && dst_is_local)) {
					egress_dev = null;
					resolved_kind = 'unknown';
				}
			}
		} else if (is_fake_ip) {
			via_proxy = true;
			proxy_name = (proxy_label != '') ? proxy_label : 'proxy';
			if (domain && clash_info) {
				let ldom = lc(domain);
				if (exists(clash_info.by_domain_outbound, ldom))
					proxy_chain = clash_info.by_domain_outbound[ldom];
				if (clash_info.by_domain_rule && exists(clash_info.by_domain_rule, ldom))
					clash_rule = clash_info.by_domain_rule[ldom];
				if (clash_info.by_domain_node && exists(clash_info.by_domain_node, ldom))
					clash_node = clash_info.by_domain_node[ldom];
				if (exists(clash_info.by_domain_ips, ldom) && length(clash_info.by_domain_ips[ldom]) > 0)
					real_ip = clash_info.by_domain_ips[ldom][0];
			}
			let fake_ov_dev = (proxy_chain != null && proxy_chain != '')
				? resolve_egress_from_chains([proxy_chain], meta, iface_kind_by_dev, wg_by_dev, default_wan_dev)
				: null;
			if (fake_ov_dev) {
				egress_dev = fake_ov_dev;
				resolved_kind = (iface_kind_by_dev && exists(iface_kind_by_dev, fake_ov_dev))
					? iface_kind_by_dev[fake_ov_dev]
					: classify_iface_kind(fake_ov_dev, (meta.dev_meta && exists(meta.dev_meta, fake_ov_dev)) ? meta.dev_meta[fake_ov_dev] : null, gw_devs);
			} else if (!(src_is_local && dst_is_local)) {
				egress_dev = null;
				resolved_kind = 'unknown';
			}
		}

		if (domain == null && real_ip != null) {
			let rdns = lookup_ip_dns(real_ip);
			if (rdns) {
				domain = rdns.domain;
				if (cname == null) cname = rdns.cname;
			}
		}

		if (clash_conn != null && clash_conn.host != '')
			attr_source = 'clash_sni';
		else if (domain != null)
			attr_source = 'dns';
		else if (clash_conn != null || is_fake_ip)
			attr_source = 'clash_rule';
		else
			attr_source = 'l4_port';

		let clash_reachable = (clash_info && clash_info.reachable) ? true : false;
		let attr_quality = 'conntrack';
		if (clash_conn != null)
			attr_quality = 'clash_api';
		else if (proxy_detected && (is_fake_ip || (!clash_reachable && !is_router_flow && attr_source == 'l4_port')))
			attr_quality = 'estimate';

		let is_local_service = (egress_dev == 'local');
		let mgmt_port = (orig.dport == 80 || orig.dport == 443 || orig.dport == 8080 || orig.dport == 22 ||
			orig.sport == 80 || orig.sport == 443 || orig.sport == 8080 || orig.sport == 22);
		let touches_router = is_router_orig || is_router_dst;
		let is_management = is_local_service && mgmt_port && touches_router;

		let underlay_hit = lookup_map_ip(endpoint_underlay_map, remote_ip);
		let underlay_for = underlay_hit ? underlay_hit.dev : null;
		let is_underlay = (underlay_for != null);

		let rip_norm = normalize_ip(remote_ip);
		let orig_key5 = proto + '|' + normalize_ip(orig.src) + '|' + orig.sport + '|' + normalize_ip(orig.dst) + '|' + orig.dport;
		let has_active_proxy_clients = clash_info ? (clash_info.active_connections > 0 || !clash_info.reachable) : true;
		let is_proxy_egress_dup = is_router_flow && !is_local_service && !is_underlay && !is_management && proxy_detected && (
			(clash_info && exists(clash_info.dest_ip_ports, proto + '|' + rip_norm + '|' + remote_port)) ||
			(proxy_socket_5tuples && exists(proxy_socket_5tuples, orig_key5) && has_active_proxy_clients)
		);
		if (is_proxy_egress_dup && underlay_for == null)
			underlay_for = (proxy_label != '') ? proxy_label : 'proxy';

		let is_ext = !is_local_service && !is_underlay && !is_proxy_egress_dup &&
			lookup_map_ip(router_ips, remote_ip) == null &&
			!is_private_ip(remote_ip) &&
			!is_multicast_or_bcast(remote_ip);
		let is_dnat_to_router = (reply && reply.src != '' && (
			lookup_map_ip(router_ips, reply.src) != null || reply.src == '127.0.0.1' || reply.src == '::1'
		));
		let is_ext_dns53 = !is_router_flow && !is_local_service && !is_underlay && !is_proxy_egress_dup &&
			!is_dnat_to_router &&
			remote_port == 53 &&
			lookup_map_ip(router_ips, remote_ip) == null &&
			!is_private_ip(remote_ip) &&
			!is_multicast_or_bcast(remote_ip);
		let is_dot_doh = !is_router_flow && !is_local_service && !is_underlay && !is_proxy_egress_dup &&
			!is_dnat_to_router &&
			lookup_map_ip(router_ips, remote_ip) == null && (
				(remote_port == 853) ||
				(remote_port == 443 && (exists(KNOWN_DOH_IPS, remote_ip) || exists(KNOWN_DOH_IPS, rip_norm))) ||
				((remote_port == 443 || remote_port == 8443) && domain != null && is_doh_domain(domain))
			);
		let is_dot_853 = is_dot_doh && (remote_port == 853);
		let is_doh_443 = is_dot_doh && (remote_port != 853);
		let dns_bypass_type = is_ext_dns53 ? 'ext_dns53' : (is_dot_853 ? 'dot' : (is_doh_443 ? 'doh' : null));
		let is_router_dns = is_router_flow && !is_local_service && !is_management &&
			lookup_map_ip(router_ips, remote_ip) == null &&
			!is_private_ip(remote_ip) &&
			!is_multicast_or_bcast(remote_ip) && (
				remote_port == 53 ||
				remote_port == 853 ||
				(remote_port == 443 && (exists(KNOWN_DOH_IPS, remote_ip) || exists(KNOWN_DOH_IPS, rip_norm) || (domain != null && is_doh_domain(domain))))
			);

		if (!is_local_service && !is_underlay && !is_proxy_egress_dup && !is_private_ip(remote_ip) && lookup_map_ip(router_ips, remote_ip) == null) {
			dns_external_conns++;
			if (domain)
				dns_matched_conns++;
			if (attr_source == 'dns')
				dns_only_matched_conns++;
		}
		if (is_ext_dns53) {
			ext_dns53_conns++;
			ext_dns53_server_counts[remote_ip] = (ext_dns53_server_counts[remote_ip] || 0) + 1;
		}
		if (is_dot_doh) {
			dot_doh_conns++;
			if (is_dot_853) dot_853_conns++;
			else doh_443_conns++;
			let doh_srv_key = domain ? (remote_ip + ' (' + domain + ')') : remote_ip;
			doh_server_counts[doh_srv_key] = (doh_server_counts[doh_srv_key] || 0) + 1;
		}

		let uplink_kind = is_local_service ? 'local' : resolved_kind;

		let client_obj = exists(clients_by_ip, client_ip) ? clients_by_ip[client_ip] : null;
		let client_name = client_obj ? client_obj.hostname : (is_router_flow ? 'Router (Local)' : client_ip);

		if (client_obj) {
			if (!is_management && !is_underlay && !is_proxy_egress_dup) {
				client_obj.rx_bps += c_rx_bps;
				client_obj.tx_bps += c_tx_bps;
				client_obj.rx_bytes += c_rx_bytes;
				client_obj.tx_bytes += c_tx_bytes;
				client_obj.conn_count++;
				if (offload) {
					client_obj.offload_conns++;
					client_obj.has_offload_flows = true;
				}
				if (attr_quality == 'clash_api')
					client_obj.attr_clash_conns++;
				else if (attr_quality == 'estimate')
					client_obj.attr_estimate_conns++;
				else
					client_obj.attr_conntrack_conns++;

				if (is_ext) {
					client_obj.ext_conns++;
					if (domain)
						client_obj.dns_matched_ext_conns++;
					else
						client_obj.unmatched_ext_conns++;
				}
				if (is_ext_dns53) {
					client_obj.ext_dns53_conns++;
					if (!exists(client_ext53_servers, client_ip))
						client_ext53_servers[client_ip] = {};
					client_ext53_servers[client_ip][remote_ip] = true;
				}
				if (is_dot_doh) {
					client_obj.dot_doh_conns++;
					if (!exists(client_doh_servers, client_ip))
						client_doh_servers[client_ip] = {};
					let dsrv = domain ? (remote_ip + ' (' + domain + ')') : (remote_ip + ':' + remote_port);
					client_doh_servers[client_ip][dsrv] = true;
				}

				if (!is_local_service && egress_dev && egress_dev != '' && egress_dev != 'local') {
					if (!exists(client_uplink_map, client_ip))
						client_uplink_map[client_ip] = {};
					if (!exists(client_uplink_map[client_ip], egress_dev)) {
						client_uplink_map[client_ip][egress_dev] = {
							dev: egress_dev,
							kind: uplink_kind,
							rx_bps: 0,
							tx_bps: 0,
							rx_bytes: 0,
							tx_bytes: 0,
							conns: 0
						};
					}
					let cu = client_uplink_map[client_ip][egress_dev];
					cu.rx_bps += c_rx_bps;
					cu.tx_bps += c_tx_bps;
					cu.rx_bytes += c_rx_bytes;
					cu.tx_bytes += c_tx_bytes;
					cu.conns++;
				}

				let dom_key = domain || remote_ip;
				if (!exists(client_domain_bytes, client_ip))
					client_domain_bytes[client_ip] = {};
				client_domain_bytes[client_ip][dom_key] = (client_domain_bytes[client_ip][dom_key] || 0) + c_rx_bytes + c_tx_bytes;

				if (c_d_rx > 0 || c_d_tx > 0) {
					if (!exists(hist_clients, client_ip))
						hist_clients[client_ip] = { name: client_name, rx: 0, tx: 0 };
					hist_clients[client_ip].rx += c_d_rx;
					hist_clients[client_ip].tx += c_d_tx;
					ct_rx_delta += c_d_rx;
					ct_tx_delta += c_d_tx;
					if (domain) {
						if (!exists(hist_domains, domain))
							hist_domains[domain] = { rx: 0, tx: 0 };
						hist_domains[domain].rx += c_d_rx;
						hist_domains[domain].tx += c_d_tx;
					}
				}
			}
		}

		if (is_management) {
			management_rx_bps += c_rx_bps;
			management_tx_bps += c_tx_bps;
		} else if (is_underlay) {
			underlay_rx_bps += c_rx_bps;
			underlay_tx_bps += c_tx_bps;
		} else if (!is_proxy_egress_dup) {
			if (offload) {
				offload_conns++;
				if (hw_offload) hw_offload_conns++;
				offload_rx_bps += c_rx_bps;
				offload_tx_bps += c_tx_bps;
			}
			if (attr_quality == 'clash_api')
				attr_clash_conns++;
			else if (attr_quality == 'estimate') {
				attr_estimate_conns++;
				if (proxy_detected && clash_conn == null && (via_proxy || is_fake_ip || !is_router_flow))
					proxy_unmatched_conns++;
			} else
				attr_conntrack_conns++;
			total_rx_bps += c_rx_bps;
			total_tx_bps += c_tx_bps;
			total_rx_bytes += c_rx_bytes;
			total_tx_bytes += c_tx_bytes;
			if (!is_router_flow && !is_local_service) {
				wan_transit_rx_bps += c_rx_bps;
				wan_transit_tx_bps += c_tx_bps;
			} else {
				local_router_rx_bps += c_rx_bps;
				local_router_tx_bps += c_tx_bps;
			}
		}

		let fallback_dev = is_router_flow ? (lookup_map_ip(router_ips, client_ip) || 'local') : 'remote';
		push(connections, {
			id: key,
			source: 'conntrack',
			l3: l3,
			proto: proto,
			state: state,
			ttl: ttl,
			timeout_sec: ttl,
			offload: offload,
			hw_offload: hw_offload,
			mark: mark_val,
			reply_src: reply_src,
			reply_dst: reply_dst,
			reply_sport: reply_sport,
			reply_dport: reply_dport,
			nat_src: nat_src,
			nat_dst: nat_dst,
			nat_sport: nat_sport,
			nat_dport: nat_dport,
			nat_type: nat_type,
			client_ip: client_ip,
			client_name: client_name,
			client_dev: client_obj ? client_obj.dev : fallback_dev,
			client_port: client_obj ? client_obj.port : fallback_dev,
			egress_dev: egress_dev,
			src: orig.src,
			sport: orig.sport,
			dst: orig.dst,
			dport: orig.dport,
			remote_ip: remote_ip,
			remote_port: remote_port,
			domain: domain,
			cname: cname,
			dns_cname: cname,
			attr_source: attr_source,
			attr_quality: attr_quality,
			service: service_label(proto, remote_port),
			is_dot_doh: is_dot_doh,
			is_ext_dns53: is_ext_dns53,
			is_router_dns: is_router_dns,
			dns_bypass_type: dns_bypass_type,
			is_local_service: is_local_service,
			is_management: is_management,
			underlay_for: underlay_for,
			is_underlay: is_underlay,
			via_proxy: via_proxy,
			proxy_name: proxy_name,
			proxy_chain: proxy_chain,
			clash_chain: proxy_chain,
			clash_rule: clash_rule,
			clash_node: clash_node,
			is_fake_ip: is_fake_ip,
			fake_ip: fake_ip,
			real_ip: real_ip,
			is_proxy_egress: is_proxy_egress_dup,
			rx_bps: c_rx_bps,
			tx_bps: c_tx_bps,
			rx_bytes: c_rx_bytes,
			tx_bytes: c_tx_bytes,
			rx_pkts: c_rx_pkts,
			tx_pkts: c_tx_pkts,
			is_router: is_router_flow
		});
	}

	S.prev_conntrack = new_prev;
	S.conntrack_seeded = true;

	let cips = keys(client_domain_bytes);
	for (let i = 0; i < length(cips); i++) {
		let cip = cips[i];
		let dmap = client_domain_bytes[cip];
		let dkeys = keys(dmap);
		sort(dkeys, function(a, b) { return dmap[b] - dmap[a]; });
		if (length(dkeys) > 6)
			dkeys = slice(dkeys, 0, 6);
		if (exists(clients_by_ip, cip))
			clients_by_ip[cip].top_domains = dkeys;
	}

	let uips = keys(client_uplink_map);
	for (let i = 0; i < length(uips); i++) {
		let cip = uips[i];
		if (!exists(clients_by_ip, cip))
			continue;
		let ulist = values(client_uplink_map[cip]);
		sort(ulist, function(a, b) {
			let sa = (a.rx_bps || 0) + (a.tx_bps || 0);
			let sb = (b.rx_bps || 0) + (b.tx_bps || 0);
			if (sb != sa) return sb - sa;
			let ba = (a.rx_bytes || 0) + (a.tx_bytes || 0);
			let bb = (b.rx_bytes || 0) + (b.tx_bytes || 0);
			if (bb != ba) return bb - ba;
			return (b.conns || 0) - (a.conns || 0);
		});
		clients_by_ip[cip].uplink_stats = ulist;
	}

	let doh_suspect_clients = 0;
	let all_cips = keys(clients_by_ip);
	for (let i = 0; i < length(all_cips); i++) {
		let cip = all_cips[i];
		let c = clients_by_ip[cip];
		if (exists(client_ext53_servers, cip)) {
			let s53 = keys(client_ext53_servers[cip]);
			if (length(s53) > 8) s53 = slice(s53, 0, 8);
			c.ext_dns53_servers = s53;
		}
		if (exists(client_doh_servers, cip)) {
			let sdoh = keys(client_doh_servers[cip]);
			if (length(sdoh) > 8) sdoh = slice(sdoh, 0, 8);
			c.doh_servers = sdoh;
		}
		c.doh_suspect = (c.dot_doh_conns > 0 || (dns_log_enabled && c.ext_conns >= 5 && c.dns_matched_ext_conns == 0));
		if (c.doh_suspect)
			doh_suspect_clients++;
		if ((c.attr_estimate_conns || 0) > 0)
			c.attr_quality = 'estimate';
		else if ((c.attr_clash_conns || 0) > 0)
			c.attr_quality = 'clash_api';
		else
			c.attr_quality = 'conntrack';
	}

	let ext_dns53_servers = [];
	let s53_keys = keys(ext_dns53_server_counts);
	sort(s53_keys, function(a, b) { return ext_dns53_server_counts[b] - ext_dns53_server_counts[a]; });
	for (let i = 0; i < length(s53_keys) && i < 10; i++)
		push(ext_dns53_servers, { ip: s53_keys[i], count: ext_dns53_server_counts[s53_keys[i]] });

	let doh_servers = [];
	let doh_keys = keys(doh_server_counts);
	sort(doh_keys, function(a, b) { return doh_server_counts[b] - doh_server_counts[a]; });
	for (let i = 0; i < length(doh_keys) && i < 10; i++)
		push(doh_servers, { ip: doh_keys[i], count: doh_server_counts[doh_keys[i]] });

	sort(connections, function(a, b) {
		let sa = a.rx_bps + a.tx_bps;
		let sb = b.rx_bps + b.tx_bps;
		if (sb != sa) return sb - sa;
		return (b.rx_bytes + b.tx_bytes) - (a.rx_bytes + a.tx_bytes);
	});

	if (length(connections) > 500)
		connections = slice(connections, 0, 500);

	return {
		connections: connections,
		summary: {
			rx_bps: total_rx_bps,
			tx_bps: total_tx_bps,
			total_rx_bytes: total_rx_bytes,
			total_tx_bytes: total_tx_bytes,
			management_rx_bps: management_rx_bps,
			management_tx_bps: management_tx_bps,
			wan_transit_rx_bps: wan_transit_rx_bps,
			wan_transit_tx_bps: wan_transit_tx_bps,
			local_router_rx_bps: local_router_rx_bps,
			local_router_tx_bps: local_router_tx_bps,
			underlay_rx_bps: underlay_rx_bps,
			underlay_tx_bps: underlay_tx_bps,
			tcp_count: tcp_count,
			udp_count: udp_count,
			other_count: other_count,
			dns_matched_conns: dns_matched_conns,
			dns_only_matched_conns: dns_only_matched_conns,
			dns_external_conns: dns_external_conns,
			ext_dns53_conns: ext_dns53_conns,
			ext_dns53_servers: ext_dns53_servers,
			dot_doh_conns: dot_doh_conns,
			dot_853_conns: dot_853_conns,
			doh_443_conns: doh_443_conns,
			doh_servers: doh_servers,
			doh_suspect_clients: doh_suspect_clients,
			offload_conns: offload_conns,
			hw_offload_conns: hw_offload_conns,
			offload_rx_bps: offload_rx_bps,
			offload_tx_bps: offload_tx_bps,
			attr_clash_conns: attr_clash_conns,
			attr_conntrack_conns: attr_conntrack_conns,
			attr_estimate_conns: attr_estimate_conns,
			proxy_unmatched_conns: proxy_unmatched_conns,
			clash_reachable: (clash_info && clash_info.reachable) ? true : false
		},
		hist_clients: hist_clients,
		hist_domains: hist_domains,
		ct_rx_delta: ct_rx_delta,
		ct_tx_delta: ct_tx_delta
	};
}

function parse_proc_net_sockets() {
	let sockets = [];
	let files = [
		{ path: '/proc/net/tcp', proto: 'tcp', v6: false },
		{ path: '/proc/net/udp', proto: 'udp', v6: false },
		{ path: '/proc/net/tcp6', proto: 'tcp', v6: true },
		{ path: '/proc/net/udp6', proto: 'udp', v6: true }
	];
	for (let f = 0; f < length(files); f++) {
		let raw = fs.readfile(files[f].path);
		if (!raw)
			continue;
		let lines = split(raw, '\n');
		for (let i = 1; i < length(lines); i++) {
			let line = trim(lines[i]);
			if (line == '')
				continue;
			let parts = split(line, /[ \t]+/);
			if (length(parts) < 8)
				continue;
			let lparts = split(parts[1], ':');
			let rparts = split(parts[2], ':');
			if (length(lparts) != 2 || length(rparts) != 2)
				continue;
			let lip = '';
			let rip = '';
			if (files[f].v6) {
				if (length(lparts[0]) != 32 || length(rparts[0]) != 32)
					continue;
				lip = decode_hex_ipv6(lparts[0]);
				rip = decode_hex_ipv6(rparts[0]);
			} else {
				if (length(lparts[0]) != 8 || length(rparts[0]) != 8)
					continue;
				lip = decode_hex_ipv4(lparts[0]);
				rip = decode_hex_ipv4(rparts[0]);
			}
			let lport = hex(lparts[1]);
			let rport = hex(rparts[1]);
			let st_hex = uc(parts[3]);
			let state = exists(TCP_STATE_HEX, st_hex) ? TCP_STATE_HEX[st_hex] : st_hex;
			let qparts = split(parts[4], ':');
			let tx_q = length(qparts) == 2 ? hex(qparts[0]) : 0;
			let rx_q = length(qparts) == 2 ? hex(qparts[1]) : 0;
			if ((lip == '127.0.0.1' && rip == '127.0.0.1') || (lip == '::1' && rip == '::1'))
				continue;
			let dns_hit = lookup_ip_dns(rip);
			push(sockets, {
				proto: files[f].proto,
				state: state,
				recv_q: rx_q,
				send_q: tx_q,
				local_ip: lip,
				local_port: lport,
				remote_ip: rip,
				remote_port: rport,
				domain: dns_hit ? dns_hit.domain : null,
				service: service_label(files[f].proto, rport > 0 ? rport : lport),
				process: null,
				pid: null
			});
		}
	}
	return sockets;
}

function get_local_sockets() {
	let ss_bin = find_bin(['/usr/sbin/ss', '/sbin/ss', '/bin/ss', '/usr/bin/ss']);
	if (!ss_bin)
		return parse_proc_net_sockets();

	let raw = run_cmd(ss_bin + ' -tupnaH 2>/dev/null');
	if (raw == null || trim(raw) == '')
		return parse_proc_net_sockets();

	let sockets = [];
	let lines = split(raw, '\n');
	for (let i = 0; i < length(lines); i++) {
		let line = trim(lines[i]);
		if (line == '')
			continue;
		let parts = split(line, /[ \t]+/);
		if (length(parts) < 5)
			continue;
		let p0_lc = lc(parts[0]);
		if (p0_lc == 'netid' || p0_lc == 'state')
			continue;

		let col_off = 0;
		let proto = p0_lc;
		let state = '';
		if (match(parts[1], /^[0-9]+$/)) {
			// Fallback if Netid column was omitted by a compact ss build
			state = uc(parts[0]);
			proto = (index(parts[3] || '', '[') >= 0 || index(parts[3] || '', ':') >= 0) ? 'tcp' : 'unknown';
			col_off = -1;
		} else {
			if (length(parts) < 6)
				continue;
			state = uc(parts[1]);
		}

		if (state == 'ESTAB') state = 'ESTABLISHED';
		else if (state == 'UNCONN') state = 'UNCONNECTED';
		else if (state == 'TIME-WAIT') state = 'TIME_WAIT';
		else if (state == 'SYN-SENT') state = 'SYN_SENT';
		else if (state == 'SYN-RECV') state = 'SYN_RECV';
		else if (state == 'FIN-WAIT-1') state = 'FIN_WAIT1';
		else if (state == 'FIN-WAIT-2') state = 'FIN_WAIT2';
		else if (state == 'CLOSE-WAIT') state = 'CLOSE_WAIT';
		else if (state == 'LAST-ACK') state = 'LAST_ACK';
		if (state == '')
			state = 'UNKNOWN';

		let recv_q = int(parts[2 + col_off] || '0');
		let send_q = int(parts[3 + col_off] || '0');
		let local = split_host_port(parts[4 + col_off]);
		let remote = split_host_port(parts[5 + col_off]);

		if (local.ip == '127.0.0.1' && remote.ip == '127.0.0.1')
			continue;

		let proc_name = null;
		let pid = null;
		if (length(parts) >= (7 + col_off)) {
			let tail = join(' ', slice(parts, 6 + col_off));
			let pm = match(tail, /\(\("([^"]+)",pid=([0-9]+)/);
			if (pm) {
				proc_name = pm[1];
				pid = int(pm[2]);
			}
		}

		let dns_hit = (remote.ip != '' && remote.ip != '*' && remote.ip != '0.0.0.0')
			? lookup_ip_dns(remote.ip)
			: null;

		push(sockets, {
			proto: proto,
			state: state,
			recv_q: recv_q,
			send_q: send_q,
			local_ip: local.ip,
			local_port: local.port,
			remote_ip: remote.ip,
			remote_port: remote.port,
			domain: dns_hit ? dns_hit.domain : null,
			service: service_label(proto, remote.port > 0 ? remote.port : local.port),
			process: proc_name,
			pid: pid
		});
	}

	if (length(sockets) > 300)
		sockets = slice(sockets, 0, 300);
	return sockets;
}

export { update_client_subnet_flags, make_client_entry, get_clients, parse_conntrack, parse_proc_net_sockets, get_local_sockets };
