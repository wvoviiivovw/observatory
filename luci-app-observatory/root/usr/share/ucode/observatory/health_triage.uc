'use strict';

import * as fs from 'fs';
import * as uci from 'uci';
import { DNS_PROBE_CACHE_TTL_SEC, PING_CACHE_TTL_SEC, SCHEMA_VERSION, S } from 'observatory.state';
import { calc_cpu_detail, calc_cpu_pct, classify_iface_kind, compute_iface_role, ensure_acct_enabled, ensure_uci_file, find_bin, is_neigh_alive, is_valid_ip, is_valid_ipv4, is_valid_ipv6, lookup_map_ip, now_ms, parse_float_2, parse_json_relaxed, parse_nud_state, read_basic_sys_metrics, read_cpu_detail, read_cpu_stat, read_observatory_proxy_settings, read_softnet_stats, read_sysfs_phy, read_trimmed, round1, run_cmd, url_encode_component } from 'observatory.common';
import { get_history_path } from 'observatory.history';
import { get_router_net_meta, get_wg_dump_cached, get_wg_meta_cached } from 'observatory.net_meta';
import { build_clash_status, compute_clash_ui_url, curl_clash_api, detect_proxy_meta_cached, probe_clash_api, scan_listening_ports } from 'observatory.proxy';
import { is_dns_logging_enabled, probe_dns_latency_cached } from 'observatory.dns';
function read_uci_bool(cur, opt, def_val) {
	let raw = cur.get('observatory', 'settings', opt);
	if (raw == null || raw == '')
		return def_val;
	let l = lc(trim('' + raw));
	return !(l == '0' || l == 'false' || l == 'no' || l == 'off');
}

function get_router_info(pinfo, use_status_cpu) {
	let hostname = read_trimmed('/proc/sys/kernel/hostname') || 'OpenWrt';
	let sysm = read_basic_sys_metrics();
	let cur_cpu = read_cpu_stat();
	let cpu_pct = null;
	if (use_status_cpu) {
		if (S.status_prev_cpu == null && S.prev_cpu != null)
			S.status_prev_cpu = { total: S.prev_cpu.total, idle: S.prev_cpu.idle };
		cpu_pct = calc_cpu_pct(cur_cpu, S.status_prev_cpu);
		if (cur_cpu)
			S.status_prev_cpu = cur_cpu;
	} else {
		cpu_pct = calc_cpu_pct(cur_cpu, S.prev_cpu);
		if (cur_cpu)
			S.prev_cpu = cur_cpu;
	}

	let acct_ok = ensure_acct_enabled();
	let has_ss = find_bin(['/usr/sbin/ss', '/sbin/ss', '/usr/bin/ss', '/bin/ss', '/opt/sbin/ss', '/opt/bin/ss']) != null;
	let has_conntrack = find_bin(['/usr/sbin/conntrack', '/sbin/conntrack', '/usr/bin/conntrack', '/bin/conntrack', '/opt/sbin/conntrack', '/opt/bin/conntrack']) != null;
	let has_nft = find_bin(['/usr/sbin/nft', '/sbin/nft', '/usr/bin/nft', '/bin/nft', '/opt/sbin/nft', '/opt/bin/nft']) != null;
	let has_tc = find_bin(['/usr/sbin/tc', '/sbin/tc', '/usr/bin/tc', '/bin/tc', '/opt/sbin/tc', '/opt/bin/tc']) != null;
	let has_bridge_fdb = find_bin(['/sbin/bridge', '/usr/sbin/bridge', '/bin/bridge', '/usr/bin/bridge']) != null;
	let has_iwinfo = find_bin(['/usr/bin/iwinfo', '/bin/iwinfo', '/usr/sbin/iwinfo']) != null;
	let has_wg = find_bin(['/usr/bin/wg', '/sbin/wg', '/usr/sbin/wg', '/bin/wg']) != null;
	let has_awg = find_bin(['/usr/bin/awg', '/usr/sbin/awg', '/bin/awg', '/sbin/awg']) != null;
	let clash_status = build_clash_status(pinfo);
	let diagnostics = {
		has_ss: has_ss,
		has_conntrack: has_conntrack,
		has_nft: has_nft,
		has_tc: has_tc,
		has_bridge_fdb: has_bridge_fdb,
		has_iwinfo: has_iwinfo,
		has_wg: has_wg,
		has_awg: has_awg,
		clash_status: clash_status
	};

	ensure_uci_file();
	let cur = uci.cursor();
	let poll_ms = int(cur.get('observatory', 'settings', 'poll_ms') || '2000');
	let de_raw = cur.get('observatory', 'settings', 'daemon_enabled');
	let daemon_enabled = (de_raw == null || de_raw == '') ? true : !(de_raw == '0' || lc('' + de_raw) == 'false' || lc('' + de_raw) == 'no' || lc('' + de_raw) == 'off');
	let daemon_port = int(cur.get('observatory', 'settings', 'daemon_port') || '9095');
	if (daemon_port < 1 || daemon_port > 65535)
		daemon_port = 9095;
	let daemon_bind = trim('' + (cur.get('observatory', 'settings', 'daemon_bind') || ''));
	if (daemon_bind == '')
		daemon_bind = '0.0.0.0';
	let daemon_installed = fs.access('/usr/sbin/observatory_d', 'x') ? true : false;
	let alerts_enabled = read_uci_bool(cur, 'alerts_enabled', true);
	let alert_syslog = read_uci_bool(cur, 'alert_syslog', true);
	let alert_webhook_url = trim('' + (cur.get('observatory', 'settings', 'alert_webhook_url') || ''));
	let alert_wan_down = read_uci_bool(cur, 'alert_wan_down', true);
	let alert_new_client = read_uci_bool(cur, 'alert_new_client', true);
	let alert_doh_threshold = int(cur.get('observatory', 'settings', 'alert_doh_threshold') || '5');
	if (alert_doh_threshold < 1) alert_doh_threshold = 1;
	let alert_rtt_ms = int(cur.get('observatory', 'settings', 'alert_rtt_ms') || '150');
	if (alert_rtt_ms < 10) alert_rtt_ms = 10;
	let alert_ct_pct = int(cur.get('observatory', 'settings', 'alert_ct_pct') || '80');
	if (alert_ct_pct < 10) alert_ct_pct = 10;
	if (alert_ct_pct > 99) alert_ct_pct = 99;

	let fo_sw = (cur.get('firewall', '@defaults[0]', 'flow_offloading') == '1');
	let fo_hw = (cur.get('firewall', '@defaults[0]', 'flow_offloading_hw') == '1');
	diagnostics.acct_enabled = acct_ok;
	diagnostics.flow_offloading = fo_sw;
	diagnostics.flow_offloading_hw = fo_hw;

	return {
		schema_version: SCHEMA_VERSION,
		hostname: hostname,
		uptime: sysm.uptime,
		load: sysm.load,
		cpu_pct: cpu_pct,
		mem_used_pct: sysm.mem_used_pct,
		conntrack_count: sysm.conntrack_count,
		conntrack_max: sysm.conntrack_max,
		acct_enabled: acct_ok,
		flow_offloading: fo_sw,
		flow_offloading_hw: fo_hw,
		any_flow_offloading: (fo_sw || fo_hw),
		dns_log_enabled: is_dns_logging_enabled(),
		has_ss: has_ss,
		has_conntrack: has_conntrack,
		has_nft: has_nft,
		has_tc: has_tc,
		has_bridge_fdb: has_bridge_fdb,
		has_iwinfo: has_iwinfo,
		has_wg: has_wg,
		has_awg: has_awg,
		alerts_enabled: alerts_enabled,
		alert_syslog: alert_syslog,
		alert_webhook_url: alert_webhook_url,
		alert_wan_down: alert_wan_down,
		alert_new_client: alert_new_client,
		alert_doh_threshold: alert_doh_threshold,
		alert_rtt_ms: alert_rtt_ms,
		alert_ct_pct: alert_ct_pct,
		clash_status: clash_status,
		diagnostics: diagnostics,
		poll_ms: poll_ms,
		daemon_enabled: daemon_enabled,
		daemon_port: daemon_port,
		daemon_bind: daemon_bind,
		daemon_installed: daemon_installed,
		history_path: get_history_path()
	};
}

function build_topology_payload(router_info, meta, ifaces, client_list, cinfo, ct_res, proxy_info, clash_info) {
	let wg_by_dev = (meta && meta.wg_by_dev) ? meta.wg_by_dev : get_wg_dump_cached();
	let wg_meta = (meta && meta.wg_meta) ? meta.wg_meta : get_wg_meta_cached();
	let iface_by_name = {};
	for (let i = 0; i < length(ifaces); i++)
		iface_by_name[ifaces[i].name] = ifaces[i];

	// Count clients and aggregate live bps per physical port / Wi-Fi AP
	let port_stats = {};
	let add_port_stat = function(pname, c) {
		if (!pname || pname == '') return;
		if (!exists(port_stats, pname))
			port_stats[pname] = { clients: 0, rx_bps: 0, tx_bps: 0 };
		port_stats[pname].clients++;
		port_stats[pname].rx_bps += c.rx_bps || 0;
		port_stats[pname].tx_bps += c.tx_bps || 0;
	};
	for (let i = 0; i < length(client_list); i++) {
		let c = client_list[i];
		add_port_stat(c.port || c.dev, c);
	}

	// Collect active uplink devs (WANs, VPN uplinks, default gateways; NEVER wg_role=='server', conduits, bridges, or 'local')
	let uplink_seen = {};
	let uplink_devs = [];
	let add_uplink = function(d) {
		if (!d || d == '' || d == 'lo' || d == 'local' || exists(uplink_seen, d))
			return;
		let iobj = exists(iface_by_name, d) ? iface_by_name[d] : null;
		if (iobj && (iobj.is_dsa_conduit || iobj.role == 'dsa_conduit' || iobj.role == 'vpn_server' ||
			iobj.kind == 'bridge' || iobj.kind == 'lan_port' || iobj.kind == 'wifi_ap'))
			return;
		let wg = exists(wg_by_dev, d) ? wg_by_dev[d] : null;
		if (wg && wg.wg_role == 'server')
			return;
		uplink_seen[d] = true;
		push(uplink_devs, d);
	};

	for (let i = 0; i < length(meta.gateways || []); i++)
		add_uplink(meta.gateways[i].dev);
	for (let i = 0; i < length(ifaces); i++) {
		if ((ifaces[i].kind == 'wan' || ifaces[i].kind == 'vpn') && ifaces[i].wg_role != 'server' && !ifaces[i].is_dsa_conduit)
			add_uplink(ifaces[i].name);
	}
	let conns = ct_res.connections || [];
	for (let i = 0; i < length(conns); i++) {
		if (conns[i].is_local_service)
			continue;
		let ed = conns[i].egress_dev;
		if (ed && ed != 'br-lan' && ed != 'local' && exists(iface_by_name, ed) &&
			iface_by_name[ed].kind != 'bridge' && iface_by_name[ed].kind != 'lan_port' && iface_by_name[ed].kind != 'wifi_ap')
			add_uplink(ed);
	}

	// Build bridges with their physical switch ports, carrier, HW errors, and VLAN tables
	let bridges_list = [];
	let br_map = meta.bridges || {};
	let vf_map = meta.vlan_filtering || {};
	let bvlan_map = meta.bridge_vlans || {};
	let br_names = keys(br_map);
	sort(br_names);
	for (let i = 0; i < length(br_names); i++) {
		let bdev = br_names[i];
		let b_if = exists(iface_by_name, bdev) ? iface_by_name[bdev] : null;
		let pnames = br_map[bdev] || [];
		let ports = [];
		for (let j = 0; j < length(pnames); j++) {
			let pn = pnames[j];
			let pif = exists(iface_by_name, pn) ? iface_by_name[pn] : null;
			let pst = exists(port_stats, pn) ? port_stats[pn] : null;
			push(ports, {
				dev: pn,
				kind: pif ? pif.kind : 'lan_port',
				role: pif ? pif.role : 'lan_port',
				state: pif ? pif.state : 'unknown',
				carrier: pif ? pif.carrier : null,
				speed_mbps: pif ? pif.speed_mbps : 0,
				duplex: pif ? pif.duplex : null,
				rx_bps: pif ? pif.rx_bps : 0,
				tx_bps: pif ? pif.tx_bps : 0,
				rx_errors: pif ? pif.rx_errors : 0,
				tx_errors: pif ? pif.tx_errors : 0,
				hw_errors: pif ? (pif.hw_errors || 0) : 0,
				rx_drops: pif ? pif.rx_drops : 0,
				tx_drops: pif ? pif.tx_drops : 0,
				err_delta: pif ? (pif.err_delta || 0) : 0,
				hw_err_delta: pif ? (pif.hw_err_delta || 0) : 0,
				drop_delta: pif ? (pif.drop_delta || 0) : 0,
				client_count: pst ? pst.clients : 0
			});
		}
		push(bridges_list, {
			dev: bdev,
			logical: b_if ? b_if.logical : '',
			ips: b_if ? b_if.ips : [],
			state: b_if ? b_if.state : 'up',
			carrier: b_if ? b_if.carrier : null,
			rx_bps: b_if ? b_if.rx_bps : 0,
			tx_bps: b_if ? b_if.tx_bps : 0,
			hw_errors: b_if ? (b_if.hw_errors || 0) : 0,
			hw_err_delta: b_if ? (b_if.hw_err_delta || 0) : 0,
			vlan_filtering: exists(vf_map, bdev) ? (vf_map[bdev] ? true : false) : false,
			vlans: exists(bvlan_map, bdev) ? bvlan_map[bdev] : [],
			ports: ports
		});
	}

	// Build DSA conduits list
	let dsa_conduits = [];
	let dc_map = meta.dsa_conduits || {};
	let dc_devs = keys(dc_map);
	sort(dc_devs);
	for (let i = 0; i < length(dc_devs); i++) {
		let cdev = dc_devs[i];
		let cif = exists(iface_by_name, cdev) ? iface_by_name[cdev] : null;
		let slaves = dc_map[cdev] || [];
		sort(slaves);
		push(dsa_conduits, {
			dev: cdev,
			state: cif ? cif.state : 'unknown',
			carrier: cif ? cif.carrier : null,
			speed_mbps: cif ? cif.speed_mbps : 0,
			duplex: cif ? cif.duplex : null,
			rx_bps: cif ? cif.rx_bps : 0,
			tx_bps: cif ? cif.tx_bps : 0,
			hw_errors: cif ? (cif.hw_errors || 0) : 0,
			hw_err_delta: cif ? (cif.hw_err_delta || 0) : 0,
			slaves: slaves
		});
	}

	// Enrich Wi-Fi AP entries with PHY / HT mode / center channel / client count / HW errors
	let wifi_aps = [];
	let raw_aps = cinfo.wifi_aps || [];
	for (let i = 0; i < length(raw_aps); i++) {
		let ap = raw_aps[i];
		let pif = exists(iface_by_name, ap.dev) ? iface_by_name[ap.dev] : null;
		let pst = exists(port_stats, ap.dev) ? port_stats[ap.dev] : null;
		push(wifi_aps, {
			dev: ap.dev,
			ssid: ap.ssid,
			band: ap.band,
			freq: ap.freq,
			channel: ap.channel,
			center_channel: ap.center_channel || null,
			htmode: ap.htmode || null,
			phy: ap.phy || read_sysfs_phy(ap.dev),
			txpower_dbm: ap.txpower_dbm,
			master: ap.master,
			state: pif ? pif.state : 'up',
			carrier: pif ? pif.carrier : null,
			rx_bps: pif ? pif.rx_bps : (pst ? pst.rx_bps : 0),
			tx_bps: pif ? pif.tx_bps : (pst ? pst.tx_bps : 0),
			hw_errors: pif ? (pif.hw_errors || 0) : 0,
			hw_err_delta: pif ? (pif.hw_err_delta || 0) : 0,
			client_count: pst ? pst.clients : 0
		});
	}

	let wg_peers_out = [];
	let raw_wgp = (wg_meta && wg_meta.wg_peers) ? wg_meta.wg_peers : [];
	for (let i = 0; i < length(raw_wgp); i++) {
		let wp = raw_wgp[i];
		push(wg_peers_out, {
			dev: wp.dev,
			tool: wp.tool,
			wg_role: wp.wg_role,
			listen_port: wp.listen_port,
			pubkey_short: wp.pubkey_short,
			endpoint: wp.endpoint,
			endpoint_ip: wp.endpoint_ip,
			endpoint_port: wp.endpoint_port,
			allowed_ips: wp.allowed_ips,
			tunnel_ips: wp.tunnel_ips,
			latest_handshake_sec: wp.latest_handshake_sec,
			active: wp.active,
			transfer_rx: wp.transfer_rx,
			transfer_tx: wp.transfer_tx,
			underlay_dev: wp.underlay_dev,
			underlay_via: wp.underlay_via
		});
	}

	let pinfo = proxy_info || {};
	let c_api = clash_info || {};
	let proxy_detected = (pinfo.detected || c_api.reachable) ? true : false;
	let proxy_name = pinfo.name || (c_api.reachable ? 'clash-api' : '');

	return {
		hostname: router_info.hostname,
		default_wan_dev: meta.default_wan_dev || '',
		lan_cidrs: meta.lan_cidrs || [],
		router_ips: meta.router_ips_list || [],
		gateways: meta.gateways || [],
		uplinks: uplink_devs,
		dsa_conduits: dsa_conduits,
		bridges: bridges_list,
		wifi_aps: wifi_aps,
		wg_peers: wg_peers_out,
		fdb_available: cinfo.fdb_available ? true : false,
		fdb_tool: cinfo.fdb_tool || 'none',
		dns_matched_conns: ct_res.summary.dns_matched_conns || 0,
		dns_external_conns: ct_res.summary.dns_external_conns || 0,
		proxy: {
			detected: proxy_detected,
			name: proxy_name,
			engine: pinfo.engine || null,
			package: pinfo.package || null,
			clash_api_url: S.clash_working_url || pinfo.clash_api_url || 'http://127.0.0.1:9090',
			ui_url: S.clash_probe_status_cache.ui_url || compute_clash_ui_url(S.clash_working_url || pinfo.clash_api_url || 'http://127.0.0.1:9090'),
			clash_api_reachable: c_api.reachable ? true : false,
			dns_upstream: pinfo.dns_upstream || null,
			fakeip_cidr: pinfo.fakeip_cidr || '198.18.0.0/15',
			active_connections: c_api.active_connections || 0
		}
	};
}

function record_uplink_sli_sample(dev, p_res) {
	if (!dev || !p_res)
		return;
	if (!exists(S.uplink_sli_history, dev))
		S.uplink_sli_history[dev] = [];
	let arr = S.uplink_sli_history[dev];
	push(arr, {
		ts: p_res.ts || time(),
		ok: (p_res.reachable && p_res.loss_pct != null && p_res.loss_pct < 100),
		rtt_ms: p_res.rtt_ms
	});
	if (length(arr) > 30)
		S.uplink_sli_history[dev] = slice(arr, length(arr) - 30);
}

function compute_uplink_sli(dev) {
	if (!dev || !exists(S.uplink_sli_history, dev))
		return { sli_samples: 0, sli_loss_pct: null, sli_p50_ms: null, sli_p95_ms: null, sli_jitter_ms: null };
	let arr = S.uplink_sli_history[dev];
	let total = length(arr);
	if (total == 0)
		return { sli_samples: 0, sli_loss_pct: null, sli_p50_ms: null, sli_p95_ms: null, sli_jitter_ms: null };

	let lost = 0;
	let rtts = [];
	let j_sum = 0.0;
	let j_cnt = 0;
	let prev_rtt = null;
	for (let i = 0; i < total; i++) {
		let s = arr[i];
		if (!s.ok) {
			lost++;
			prev_rtt = null;
		} else if (s.rtt_ms != null) {
			let r = 0.0 + s.rtt_ms;
			push(rtts, r);
			if (prev_rtt != null) {
				let diff = r - prev_rtt;
				if (diff < 0) diff = -diff;
				j_sum += diff;
				j_cnt++;
			}
			prev_rtt = r;
		}
	}
	let loss_pct = int((lost * 100.0 / total) + 0.5);
	let p50 = null;
	let p95 = null;
	let n_rtt = length(rtts);
	if (n_rtt > 0) {
		sort(rtts, function(a, b) { return (a < b) ? -1 : ((a > b) ? 1 : 0); });
		let i50 = int((n_rtt - 1) * 0.50);
		let i95 = int((n_rtt - 1) * 0.95);
		p50 = int(rtts[i50] * 10.0 + 0.5) / 10.0;
		p95 = int(rtts[i95] * 10.0 + 0.5) / 10.0;
	}
	let jitter = (j_cnt > 0) ? (int((j_sum / j_cnt) * 10.0 + 0.5) / 10.0) : null;
	return {
		sli_samples: total,
		sli_loss_pct: loss_pct,
		sli_p50_ms: p50,
		sli_p95_ms: p95,
		sli_jitter_ms: jitter
	};
}

function parse_ping_probe_raw(raw, target_ip, now_s) {
	if (!raw || trim(raw) == '')
		return { target_ip: target_ip, rtt_ms: null, loss_pct: 100, reachable: false, ts: now_s };

	let loss_pct = null;
	let lm = match(raw, /([0-9]+)%[ \t]+packet[ \t]+loss/);
	if (lm)
		loss_pct = int(lm[1]);

	let rtt_ms = null;
	let rm = match(raw, /(round-trip|rtt)[^=]*=[ \t]*([0-9]+(\.[0-9]+)?)\/([0-9]+(\.[0-9]+)?)\//);
	if (rm)
		rtt_ms = parse_float_2(rm[4]);

	let reachable = (loss_pct != null && loss_pct < 100);
	if (loss_pct == null)
		loss_pct = reachable ? 0 : 100;

	return {
		target_ip: target_ip,
		rtt_ms: rtt_ms,
		loss_pct: loss_pct,
		reachable: reachable,
		ts: now_s
	};
}

function poll_async_uplink_ping(dev, target_ip, ping_bin, now_s) {
	if (!ping_bin || !dev || !match(dev, /^[a-zA-Z0-9._-]+$/) || !is_valid_ipv4(target_ip))
		return;
	let out_f = '/tmp/sm_uping_' + dev + '.out';
	let tmp_f = out_f + '.tmp';
	if (fs.access(out_f, 'r')) {
		let raw = fs.readfile(out_f);
		try { fs.unlink(out_f); } catch (e) {}
		let infl = exists(S.uplink_ping_inflight, dev) ? S.uplink_ping_inflight[dev] : null;
		let p_target = (infl && infl.target_ip) ? infl.target_ip : target_ip;
		if (exists(S.uplink_ping_inflight, dev))
			delete S.uplink_ping_inflight[dev];
		let p_res = parse_ping_probe_raw(raw, p_target, now_s);
		S.uplink_ping_cache[dev] = p_res;
		record_uplink_sli_sample(dev, p_res);
	}
	let c = exists(S.uplink_ping_cache, dev) ? S.uplink_ping_cache[dev] : null;
	let needs_new = (!c || c.target_ip != target_ip || (now_s - c.ts) >= PING_CACHE_TTL_SEC);
	let infl2 = exists(S.uplink_ping_inflight, dev) ? S.uplink_ping_inflight[dev] : null;
	if (needs_new && (!infl2 || (now_s - infl2.ts) >= 3)) {
		S.uplink_ping_inflight[dev] = { ts: now_s, target_ip: target_ip };
		run_cmd('(' + ping_bin + ' -n -q -c 1 -W 1 -I ' + dev + ' ' + target_ip + ' > ' + tmp_f + ' 2>/dev/null; mv -f ' + tmp_f + ' ' + out_f + ') >/dev/null 2>&1 &');
	}
}

function probe_uplink_ping(dev, target_ip, ping_bin) {
	if (!ping_bin || !match(dev, /^[a-zA-Z0-9._-]+$/) || !is_valid_ipv4(target_ip))
		return { target_ip: target_ip, rtt_ms: null, loss_pct: null, reachable: false, ts: time() };
	let raw = run_cmd(ping_bin + ' -n -q -c 1 -W 1 -I ' + dev + ' ' + target_ip + ' 2>/dev/null');
	return parse_ping_probe_raw(raw, target_ip, time());
}

function build_uplink_health(ifaces, meta) {
	let now_s = time();
	let wg_by_dev = (meta && meta.wg_by_dev) ? meta.wg_by_dev : get_wg_dump_cached();
	let neigh_states = (meta && meta.neigh_states) ? meta.neigh_states : {};
	let ip_bin = find_bin(['/sbin/ip', '/usr/sbin/ip', '/bin/ip']);

	let iface_by_name = {};
	for (let i = 0; i < length(ifaces); i++)
		iface_by_name[ifaces[i].name] = ifaces[i];

	let gw_ip_by_dev = {};
	let gw_metric_by_dev = {};
	let gw_devs = {};
	for (let i = 0; i < length(meta.gateways || []); i++) {
		let g = meta.gateways[i];
		if (!g || !g.dev || g.dev == 'lo')
			continue;
		gw_devs[g.dev] = true;
		if (g.gw_ip && is_valid_ip(g.gw_ip)) {
			let gm = int(g.metric || 0);
			let cur_gw = exists(gw_ip_by_dev, g.dev) ? gw_ip_by_dev[g.dev] : null;
			let prefer_v4 = cur_gw && is_valid_ipv6(cur_gw) && is_valid_ipv4(g.gw_ip);
			let same_fam = !cur_gw || (is_valid_ipv4(cur_gw) == is_valid_ipv4(g.gw_ip));
			if (!cur_gw || prefer_v4 || (same_fam && gm < gw_metric_by_dev[g.dev])) {
				gw_ip_by_dev[g.dev] = g.gw_ip;
				gw_metric_by_dev[g.dev] = gm;
			}
		}
	}

	let seen = {};
	let devs = [];
	let add_dev = function(d) {
		if (!d || d == '' || d == 'lo' || exists(seen, d))
			return;
		seen[d] = true;
		push(devs, d);
	};

	for (let i = 0; i < length(meta.gateways || []); i++)
		add_dev(meta.gateways[i].dev);
	for (let i = 0; i < length(ifaces); i++) {
		if (ifaces[i].is_dsa_conduit)
			continue;
		if (ifaces[i].kind == 'wan' || ifaces[i].kind == 'vpn')
			add_dev(ifaces[i].name);
	}
	let wg_devs = keys(wg_by_dev);
	for (let i = 0; i < length(wg_devs); i++)
		add_dev(wg_devs[i]);

	let entries = [];
	let need_probe = [];
	for (let i = 0; i < length(devs); i++) {
		let dev = devs[i];
		let iface = exists(iface_by_name, dev) ? iface_by_name[dev] : null;
		if (iface && iface.is_dsa_conduit)
			continue;
		let dmeta = (meta.dev_meta && exists(meta.dev_meta, dev)) ? meta.dev_meta[dev] : null;
		let kind = iface ? iface.kind : classify_iface_kind(dev, dmeta, gw_devs);
		let wg = exists(wg_by_dev, dev) ? wg_by_dev[dev] : null;
		let wg_role = wg ? wg.wg_role : (iface ? iface.wg_role : null);
		let role = iface ? iface.role : compute_iface_role(dev, kind, false, wg_by_dev);
		let listen_port = wg ? wg.listen_port : null;
		let state = iface ? iface.state : 'unknown';
		let carrier = iface ? iface.carrier : null;
		if (carrier == null && match(dev, /^[a-zA-Z0-9._-]+$/)) {
			let cr = read_trimmed('/sys/class/net/' + dev + '/carrier');
			carrier = (cr == '0') ? 0 : ((cr == '1') ? 1 : null);
		}
		let rx_bps = iface ? (iface.rx_bps || 0) : 0;
		let tx_bps = iface ? (iface.tx_bps || 0) : 0;
		let has_ip = iface ? (length(iface.ips || []) > 0) : false;
		let is_up = (state == 'up') || (state == 'unknown' && (has_ip || (wg != null && wg.peer_count > 0)));
		let gw_ip = exists(gw_ip_by_dev, dev) ? gw_ip_by_dev[dev] : null;

		let gw_neigh_state = null;
		if (gw_ip != null && kind == 'wan') {
			if (exists(neigh_states, dev)) {
				gw_neigh_state = lookup_map_ip(neigh_states[dev], gw_ip) || 'NONE';
			} else if (ip_bin && match(dev, /^[a-zA-Z0-9._-]+$/)) {
				let nraw = run_cmd(ip_bin + ' neigh show dev ' + dev + ' ' + gw_ip + ' 2>/dev/null');
				if (nraw && trim(nraw) != '') {
					let nlines = split(trim(nraw), '\n');
					let parts = split(trim(nlines[0]), /[ \t]+/);
					gw_neigh_state = (length(parts) >= 2) ? parse_nud_state(parts) : 'NONE';
				} else {
					gw_neigh_state = 'NONE';
				}
			}
		}

		let lhs = null;
		if (wg && wg.latest_handshake_ts > 0) {
			lhs = now_s - wg.latest_handshake_ts;
			if (lhs < 0) lhs = 0;
		}

		let target_ip = null;
		if (wg_role == 'server') {
			if (exists(S.uplink_ping_cache, dev))
				delete S.uplink_ping_cache[dev];
		} else if (kind == 'wan') {
			if (state == 'up' && carrier !== 0) {
				let c = exists(S.uplink_ping_cache, dev) ? S.uplink_ping_cache[dev] : null;
				if (!c) {
					target_ip = '1.1.1.1';
				} else if ((now_s - c.ts) >= PING_CACHE_TTL_SEC) {
					target_ip = (c.target_ip == '1.1.1.1' && !c.reachable) ? '8.8.8.8'
						: ((c.target_ip == '8.8.8.8' && c.reachable) ? '8.8.8.8' : '1.1.1.1');
				} else {
					target_ip = c.target_ip;
				}
				if (!c || (now_s - c.ts) >= PING_CACHE_TTL_SEC)
					push(need_probe, { dev: dev, target_ip: target_ip, priority: 0 });
			} else if (exists(S.uplink_ping_cache, dev)) {
				delete S.uplink_ping_cache[dev];
			}
		} else if (wg_role == 'uplink') {
			if (is_up && carrier !== 0 && lhs != null && lhs <= 300) {
				let c = exists(S.uplink_ping_cache, dev) ? S.uplink_ping_cache[dev] : null;
				target_ip = c ? c.target_ip : '1.1.1.1';
				if (!c || (now_s - c.ts) >= PING_CACHE_TTL_SEC) {
					if (c && (now_s - c.ts) >= PING_CACHE_TTL_SEC && c.target_ip == '1.1.1.1' && !c.reachable)
						target_ip = '8.8.8.8';
					else if (c && (now_s - c.ts) >= PING_CACHE_TTL_SEC && c.target_ip != '8.8.8.8')
						target_ip = '1.1.1.1';
					push(need_probe, { dev: dev, target_ip: target_ip, priority: 1 });
				}
			} else if (exists(S.uplink_ping_cache, dev)) {
				delete S.uplink_ping_cache[dev];
			}
		} else {
			let ldev_probe = lc(dev);
			let is_virtual_tun = (substr(ldev_probe, 0, 3) == 'tun' || substr(ldev_probe, 0, 3) == 'tap' ||
				substr(ldev_probe, 0, 4) == 'sing' || substr(ldev_probe, 0, 5) == 'clash' ||
				substr(ldev_probe, 0, 4) == 'meta' || substr(ldev_probe, 0, 4) == 'utun');
			if (is_up && carrier !== 0 && !is_virtual_tun && (kind == 'vpn' || kind == 'wan')) {
				let c = exists(S.uplink_ping_cache, dev) ? S.uplink_ping_cache[dev] : null;
				target_ip = gw_ip ? gw_ip : (c ? c.target_ip : '1.1.1.1');
				if (!c || c.target_ip != target_ip || (now_s - c.ts) >= PING_CACHE_TTL_SEC)
					push(need_probe, { dev: dev, target_ip: target_ip, priority: 1 });
			} else if (exists(S.uplink_ping_cache, dev)) {
				delete S.uplink_ping_cache[dev];
			}
		}

		push(entries, {
			dev: dev,
			kind: kind,
			role: role,
			wg_role: wg_role,
			listen_port: listen_port,
			state: state,
			carrier: carrier,
			rx_bps: rx_bps,
			tx_bps: tx_bps,
			is_up: is_up,
			gw_ip: gw_ip,
			gw_neigh_state: gw_neigh_state,
			target_ip: target_ip,
			lhs: lhs,
			wg: wg
		});
	}

	let ping_bin = (length(need_probe) > 0) ? find_bin(['/bin/ping', '/usr/bin/ping', '/sbin/ping', '/usr/sbin/ping']) : null;
	if (ping_bin && length(need_probe) > 0) {
		sort(need_probe, function(a, b) {
			let ap = exists(S.uplink_ping_cache, a.dev) ? 1 : 0;
			let bp = exists(S.uplink_ping_cache, b.dev) ? 1 : 0;
			if (ap != bp) return ap - bp;
			return a.priority - b.priority;
		});
		let n = length(need_probe);
		for (let i = 0; i < n; i++) {
			let item = need_probe[i];
			poll_async_uplink_ping(item.dev, item.target_ip, ping_bin, now_s);
		}
	}

	let result = [];
	for (let i = 0; i < length(entries); i++) {
		let e = entries[i];
		let pc = (e.wg_role != 'server' && e.is_up && e.carrier !== 0 && exists(S.uplink_ping_cache, e.dev))
			? S.uplink_ping_cache[e.dev] : null;
		let wg = e.wg;
		let lhs = e.lhs;

		let health_status = 'idle';
		let status_label = 'Idle';
		let reachable = false;
		let rtt_ms = pc ? pc.rtt_ms : null;
		let loss_pct = pc ? pc.loss_pct : null;

		if (e.wg_role == 'server') {
			health_status = (wg && wg.active_peers > 0) ? 'ok' : 'idle';
			status_label = 'Server';
			reachable = true;
			rtt_ms = null;
			loss_pct = null;
		} else if (e.kind == 'wan') {
			if (e.state != 'up' || e.carrier === 0 || e.gw_neigh_state == 'FAILED') {
				health_status = 'err';
				status_label = 'Offline';
				reachable = false;
				rtt_ms = null;
				loss_pct = null;
			} else if (pc && pc.reachable && pc.loss_pct === 0) {
				health_status = (pc.rtt_ms != null && pc.rtt_ms > 150) ? 'warn' : 'ok';
				status_label = (health_status == 'warn') ? 'Slow' : 'OK';
				reachable = true;
			} else if (pc && pc.loss_pct != null && pc.loss_pct > 0 && pc.loss_pct < 100) {
				health_status = 'warn';
				status_label = 'Loss ' + pc.loss_pct + '%';
				reachable = true;
			} else if (e.carrier !== 0 && (is_neigh_alive(e.gw_neigh_state) || (e.rx_bps + e.tx_bps) > 0)) {
				health_status = 'icmp_filtered';
				status_label = 'ICMP filtered';
				reachable = true;
				rtt_ms = null;
				loss_pct = null;
			} else {
				health_status = 'err';
				status_label = 'Offline';
				reachable = false;
				rtt_ms = null;
				loss_pct = null;
			}
		} else if (e.wg_role == 'uplink') {
			if (!e.is_up || e.carrier === 0) {
				health_status = 'err';
				status_label = 'Down';
				reachable = false;
				rtt_ms = null;
				loss_pct = null;
			} else if (lhs != null && lhs <= 180) {
				health_status = 'ok';
				status_label = 'OK';
				reachable = true;
				if (!pc || !pc.reachable || (pc.loss_pct != null && pc.loss_pct >= 100)) {
					rtt_ms = null;
					loss_pct = null;
				}
			} else if (lhs != null && lhs <= 300) {
				health_status = 'warn';
				status_label = 'Stale HS';
				reachable = true;
				if (!pc || !pc.reachable || (pc.loss_pct != null && pc.loss_pct >= 100)) {
					rtt_ms = null;
					loss_pct = null;
				}
			} else if (lhs != null && lhs > 300 && wg && (wg.has_keepalive || wg.peer_count > 0)) {
				health_status = 'err';
				status_label = 'Down';
				reachable = false;
				rtt_ms = null;
				loss_pct = null;
			} else if (wg && (wg.transfer_rx + wg.transfer_tx) == 0 && (e.rx_bps + e.tx_bps) == 0) {
				health_status = 'idle';
				status_label = 'Idle';
				reachable = false;
				rtt_ms = null;
				loss_pct = null;
			} else if (pc && pc.reachable) {
				health_status = (pc.loss_pct === 0 && (pc.rtt_ms == null || pc.rtt_ms <= 150)) ? 'ok' : 'warn';
				status_label = (health_status == 'ok') ? 'OK' : 'Degraded';
				reachable = true;
			} else {
				health_status = (wg && wg.has_keepalive) ? 'err' : 'idle';
				status_label = (health_status == 'err') ? 'Down' : 'Idle';
				reachable = false;
				rtt_ms = null;
				loss_pct = null;
			}
		} else {
			if (!e.is_up || e.carrier === 0) {
				health_status = 'err';
				status_label = 'Down';
				reachable = false;
				rtt_ms = null;
				loss_pct = null;
			} else if (pc && pc.reachable && pc.loss_pct === 0) {
				health_status = (pc.rtt_ms != null && pc.rtt_ms > 150) ? 'warn' : 'ok';
				status_label = (health_status == 'warn') ? 'Slow' : 'OK';
				reachable = true;
			} else if (pc && pc.loss_pct != null && pc.loss_pct > 0 && pc.loss_pct < 100) {
				health_status = 'warn';
				status_label = 'Loss ' + pc.loss_pct + '%';
				reachable = true;
			} else if ((e.rx_bps + e.tx_bps) > 0) {
				health_status = 'icmp_filtered';
				status_label = 'ICMP filtered';
				reachable = true;
				rtt_ms = null;
				loss_pct = null;
			} else {
				health_status = 'idle';
				status_label = 'Idle';
				reachable = false;
				rtt_ms = null;
				loss_pct = null;
			}
		}

		let sli = compute_uplink_sli(e.dev);
		push(result, {
			dev: e.dev,
			kind: e.kind,
			role: e.role,
			wg_role: e.wg_role,
			listen_port: e.listen_port,
			state: e.state,
			carrier: e.carrier,
			gw_ip: e.gw_ip,
			gw_neigh_state: e.gw_neigh_state,
			target_ip: e.target_ip,
			health_status: health_status,
			status_label: status_label,
			rtt_ms: rtt_ms,
			loss_pct: loss_pct,
			sli_samples: sli.sli_samples,
			sli_loss_pct: sli.sli_loss_pct,
			sli_p50_ms: sli.sli_p50_ms,
			sli_p95_ms: sli.sli_p95_ms,
			sli_jitter_ms: sli.sli_jitter_ms,
			reachable: reachable,
			tool: wg ? wg.tool : null,
			peer_count: wg ? wg.peer_count : 0,
			active_peers: wg ? wg.active_peers : 0,
			latest_handshake_sec: lhs,
			endpoint: wg ? (wg.active_endpoint || wg.fallback_endpoint || null) : null,
			underlay_dev: wg ? wg.underlay_dev : null,
			underlay_via: wg ? wg.underlay_via : null,
			transfer_rx: wg ? wg.transfer_rx : 0,
			transfer_tx: wg ? wg.transfer_tx : 0
		});
	}

	let def_wan = meta.default_wan_dev || '';
	sort(result, function(a, b) {
		if (a.dev == def_wan && b.dev != def_wan) return -1;
		if (b.dev == def_wan && a.dev != def_wan) return 1;
		let ka = (a.kind == 'wan') ? 0 : ((a.wg_role == 'server' || a.role == 'vpn_server') ? 2 : ((a.kind == 'vpn') ? 1 : 3));
		let kb = (b.kind == 'wan') ? 0 : ((b.wg_role == 'server' || b.role == 'vpn_server') ? 2 : ((b.kind == 'vpn') ? 1 : 3));
		if (ka != kb) return ka - kb;
		let ua = (a.state == 'up') ? 0 : 1;
		let ub = (b.state == 'up') ? 0 : 1;
		if (ua != ub) return ua - ub;
		return (a.dev < b.dev) ? -1 : ((a.dev > b.dev) ? 1 : 0);
	});

	return result;
}

function read_qdisc_stats() {
	let now_s = time();
	if ((now_s - S.qdisc_cache.ts) < 4)
		return S.qdisc_cache.data;
	let tc_bin = find_bin(['/sbin/tc', '/usr/sbin/tc']);
	if (!tc_bin) {
		S.qdisc_cache = { ts: now_s, data: [] };
		return [];
	}
	let raw = run_cmd(tc_bin + ' -s qdisc show 2>/dev/null');
	if (!raw) {
		S.qdisc_cache = { ts: now_s, data: [] };
		return [];
	}
	let lines = split(raw, '\n');
	let agg_map = {};
	let agg_order = [];
	let cur = null;
	let flush_cur = function() {
		if (!cur) return;
		if (cur.kind != 'noqueue' && cur.kind != 'clsact' && cur.kind != 'ingress') {
			let key = cur.dev + ':' + cur.kind;
			if (!exists(agg_map, key)) {
				agg_map[key] = {
					dev: cur.dev,
					kind: cur.kind,
					queues: 1,
					dropped: cur.dropped,
					overlimits: cur.overlimits,
					requeues: cur.requeues,
					backlog_bytes: cur.backlog_bytes,
					backlog_pkts: cur.backlog_pkts,
					dropped_delta: 0,
					overlimits_delta: 0
				};
				push(agg_order, key);
			} else {
				let agg = agg_map[key];
				agg.queues += 1;
				agg.dropped += cur.dropped;
				agg.overlimits += cur.overlimits;
				agg.requeues += cur.requeues;
				agg.backlog_bytes += cur.backlog_bytes;
				agg.backlog_pkts += cur.backlog_pkts;
			}
		}
		cur = null;
	};
	for (let i = 0; i < length(lines); i++) {
		let ln = lines[i];
		let hm = match(ln, /^qdisc[ \t]+([a-zA-Z0-9_.-]+)[ \t]+[^ \t]+[ \t]+dev[ \t]+([^ \t]+)/);
		if (hm) {
			flush_cur();
			cur = {
				dev: hm[2],
				kind: hm[1],
				dropped: 0,
				overlimits: 0,
				requeues: 0,
				backlog_bytes: 0,
				backlog_pkts: 0
			};
			continue;
		}
		if (!cur) continue;
		let sm = match(ln, /dropped[ \t]+([0-9]+),[ \t]+overlimits[ \t]+([0-9]+),[ \t]+requeues[ \t]+([0-9]+)/);
		if (sm) {
			cur.dropped = int(sm[1]);
			cur.overlimits = int(sm[2]);
			cur.requeues = int(sm[3]);
		}
		let bm = match(ln, /backlog[ \t]+([0-9]+)b[ \t]+([0-9]+)p/);
		if (bm) {
			cur.backlog_bytes = int(bm[1]);
			cur.backlog_pkts = int(bm[2]);
		}
	}
	flush_cur();

	let items = [];
	for (let i = 0; i < length(agg_order); i++) {
		let key = agg_order[i];
		let agg = agg_map[key];
		let is_sqm = (agg.kind == 'cake' || agg.kind == 'fq_codel' || agg.kind == 'htb' || agg.kind == 'hfsc' || agg.kind == 'tbf');
		if (is_sqm || agg.dropped > 0 || agg.overlimits > 0 || agg.backlog_bytes > 0) {
			let prev = exists(S.prev_qdisc_stats, key) ? S.prev_qdisc_stats[key] : null;
			agg.dropped_delta = (prev && agg.dropped >= prev.dropped) ? (agg.dropped - prev.dropped) : 0;
			agg.overlimits_delta = (prev && agg.overlimits >= prev.overlimits) ? (agg.overlimits - prev.overlimits) : 0;
			S.prev_qdisc_stats[key] = { dropped: agg.dropped, overlimits: agg.overlimits };
			push(items, agg);
		}
	}
	S.qdisc_cache = { ts: now_s, data: items };
	return items;
}

function push_incident_event(ts_s, source, severity, tag, message, vpn) {
	let event = {
		ts: ts_s,
		source: source,
		severity: severity,
		tag: tag,
		message: message
	};
	if (vpn) event.vpn = vpn;
	push(S.incident_events, event);
	if (length(S.incident_events) > 80)
		S.incident_events = slice(S.incident_events, length(S.incident_events) - 80);
}

function record_state_incidents(uplink_health, cstatus, kernel_net, data_plane) {
	let now_s = time();
	let cur_up = {};
	let uplink_by_dev = {};
	for (let i = 0; i < length(uplink_health || []); i++) {
		let u = uplink_health[i];
		if (u && u.dev) uplink_by_dev[u.dev] = u;
	}
	for (let i = 0; i < length(uplink_health || []); i++) {
		let u = uplink_health[i];
		if (!u || !u.dev || u.wg_role == 'server') continue;
		cur_up[u.dev] = {
			status: u.health_status,
			label: u.status_label
		};
		if (S.prev_incident_state.initialized && exists(S.prev_incident_state.uplinks, u.dev)) {
			let prev_u = S.prev_incident_state.uplinks[u.dev];
			if (prev_u.status != u.health_status) {
				let sev = (u.health_status == 'err') ? 'err' : ((u.health_status == 'warn' || u.health_status == 'idle') ? 'warn' : 'ok');
				let vpn = null;
				let ldev = lc(u.dev);
				let is_proxy_tun = (substr(ldev, 0, 4) == 'sing' || substr(ldev, 0, 5) == 'clash' ||
					substr(ldev, 0, 4) == 'meta' || substr(ldev, 0, 4) == 'utun');
				if (u.wg_role == 'uplink' || (u.kind == 'vpn' && !is_proxy_tun)) {
					let underlay = u.underlay_dev ? uplink_by_dev[u.underlay_dev] : null;
					vpn = {
						from: prev_u.label || prev_u.status,
						to: u.status_label || u.health_status,
						underlay_dev: u.underlay_dev,
						underlay_status: underlay ? (underlay.status_label || underlay.health_status) : null
					};
					if (u.wg_role == 'uplink' && u.latest_handshake_sec != null)
						vpn.handshake_age_sec = u.latest_handshake_sec;
					let dns = S.dns_probe_cache;
					let dns_age = now_s - dns.ts;
					if (dns.ts > 0 && dns_age >= 0 && dns_age <= DNS_PROBE_CACHE_TTL_SEC && dns.probe_dns_ms != null)
						vpn.dns = { rtt_ms: dns.probe_dns_ms, age_sec: dns_age };
				}
				push_incident_event(now_s, 'state', sev, u.dev, 'Статус ' + u.dev + ': ' + (prev_u.label || prev_u.status) + ' → ' + (u.status_label || u.health_status), vpn);
			}
		}
	}
	S.prev_incident_state.uplinks = cur_up;

	let clash_ok = (cstatus && cstatus.monitoring_enabled !== false && cstatus.detected) ? (cstatus.reachable ? true : false) : null;
	if (S.prev_incident_state.initialized && clash_ok != null && S.prev_incident_state.clash_ok != null && S.prev_incident_state.clash_ok != clash_ok) {
		push_incident_event(now_s, 'state', clash_ok ? 'ok' : 'err', 'proxy', clash_ok ? 'Clash API восстановлен' : 'Clash API перестал отвечать');
	}
	S.prev_incident_state.clash_ok = clash_ok;

	let ct_high = (kernel_net && kernel_net.conntrack_pct >= 85) ? true : false;
	if (S.prev_incident_state.initialized && ct_high != S.prev_incident_state.ct_high) {
		push_incident_event(now_s, 'state', ct_high ? 'err' : 'ok', 'conntrack',
			ct_high ? ('Таблица conntrack заполнена на ' + kernel_net.conntrack_pct + '%') : 'Заполнение conntrack вернулось в норму');
	}
	S.prev_incident_state.ct_high = ct_high;

	let retx_high = (kernel_net && kernel_net.retrans_pct >= 5.0 && kernel_net.out_segs_delta >= 20) ? true : false;
	if (S.prev_incident_state.initialized && retx_high != S.prev_incident_state.retx_high) {
		push_incident_event(now_s, 'state', retx_high ? 'warn' : 'ok', 'tcp',
			retx_high ? ('Высокие TCP-ретрансмиты: ' + kernel_net.retrans_pct + '%') : 'TCP-ретрансмиты вернулись в норму');
	}
	S.prev_incident_state.retx_high = retx_high;

	if (data_plane && data_plane.softnet && data_plane.softnet.dropped_delta > 0) {
		let last_sn_ts = S.prev_incident_state.softnet_drop_ts || 0;
		if (S.prev_incident_state.initialized && (now_s - last_sn_ts) >= 60) {
			let dd = data_plane.softnet.dropped_delta;
			push_incident_event(now_s, 'state', (dd >= 10) ? 'err' : 'warn', 'softnet',
				'Дропы очереди softnet: +' + dd + ' (всего ' + (data_plane.softnet.dropped_total || 0) + ')');
			S.prev_incident_state.softnet_drop_ts = now_s;
		}
	}

	S.prev_incident_state.initialized = true;
}

function normalize_incident_pattern(ln) {
	let s = trim('' + (ln || ''));
	// Strip standard OpenWrt logread / syslog timestamp + facility prefix
	let pm = match(s, /^[A-Z][a-z]{2}[ \t]+[A-Z][a-z]{2}[ \t]+[0-9]+[ \t]+[0-9]{2}:[0-9]{2}:[0-9]{2}[ \t]+[0-9]{4}[ \t]+[^ \t]+[ \t]+(.*)$/);
	if (pm) {
		s = pm[1];
	} else {
		let pm2 = match(s, /^[A-Z][a-z]{2}[ \t]+[0-9]+[ \t]+[0-9]{2}:[0-9]{2}:[0-9]{2}[ \t]+[^ \t]+[ \t]+(.*)$/);
		if (pm2) {
			s = pm2[1];
		} else {
			let pm3 = match(s, /^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9:.+-]+Z?[ \t]+(.*)$/);
			if (pm3)
				s = pm3[1];
		}
	}
	// Strip kernel uptime brackets [12345.678901] and process PIDs [1234]
	s = replace(s, /\[[0-9]+\.[0-9]+\][ \t]*/g, '');
	s = replace(s, /\[[0-9]+\]/g, '');
	// Normalize dnsmasq extra-log query serial + ephemeral client port (e.g. "dnsmasq: 814 192.168.1.208/58088 reply error is REFUSED")
	let dm = match(s, /^(dnsmasq[^:]*):[ \t]+(.*)$/i);
	if (dm) {
		let body = dm[2];
		let em = match(body, /^[0-9]+[ \t]+([^ \t\/]+)\/[0-9]+[ \t]+(.*)$/);
		if (em) {
			s = lc(dm[1]) + ': ' + em[1] + ' ' + em[2];
		} else {
			let qm = match(body, /^[0-9]+[ \t]+(.*)$/);
			if (qm)
				s = lc(dm[1]) + ': ' + qm[1];
		}
	}
	// Normalize transient ephemeral ports, numeric IDs, and hex addresses
	s = replace(s, /\/[0-9]{4,5}/g, '/*');
	s = replace(s, /(sport|dport|port|pid|seq|id)=[0-9]+/gi, '=*');
	s = replace(s, /0x[0-9a-fA-F]+/g, '0x*');
	s = replace(s, /[ \t]+/g, ' ');
	return lc(trim(s));
}

function read_system_incidents(force) {
	let now_s = time();
	if (!force && (now_s - S.logread_incidents_cache.ts) < 8)
		return S.logread_incidents_cache.data;
	let lr_bin = find_bin(['/sbin/logread', '/usr/sbin/logread', '/bin/logread']);
	if (!lr_bin) {
		S.logread_incidents_cache = { ts: now_s, data: [] };
		return [];
	}
	let raw = run_cmd(lr_bin + ' -l 150 2>/dev/null');
	if (!raw) {
		S.logread_incidents_cache = { ts: now_s, data: [] };
		return [];
	}
	let lines = split(raw, '\n');
	let sev_rank = { err: 3, warn: 2, ok: 1, info: 0 };
	let by_key = {};
	let entries = [];
	for (let i = 0; i < length(lines); i++) {
		let ln = trim(lines[i]);
		if (ln == '') continue;
		let is_net_rel = (match(ln, /(netifd|pppd|udhcpc|odhcp6c|sing-box|wireguard|amneziawg|nf_conntrack|link is down|link becomes ready|carrier|out of memory|oom-killer|killed process)/i) != null)
			|| (match(ln, /dnsmasq.*(failed|timeout|REFUSED|SERVFAIL|nameserver)/i) != null);
		if (!is_net_rel) continue;
		let sev = 'info';
		if (match(ln, /(down|failed|error|table full|out of memory|killed process|timeout|refused|servfail|lost)/i) != null)
			sev = 'err';
		else if (match(ln, /(warn|retry|stale|renew|deconfig|lease)/i) != null)
			sev = 'warn';
		else if (match(ln, /(ready|up|connected|bound|started)/i) != null)
			sev = 'ok';
		let tag = 'syslog';
		let tm_prog = match(ln, /[ \t]([a-zA-Z0-9_.-]+)(\[[0-9]+\])?:[ \t]/);
		if (tm_prog) {
			tag = tm_prog[1];
		} else {
			let tm = match(ln, /[0-9]{2}:[0-9]{2}:[0-9]{2}[^ ]*[ \t]+[^ \t]+[ \t]+([a-zA-Z0-9_.-]+)/);
			if (tm) tag = tm[1];
		}
		let msg = (length(ln) > 220) ? (substr(ln, 0, 217) + '...') : ln;
		let norm_key = lc(tag) + '|' + normalize_incident_pattern(ln);
		if (exists(by_key, norm_key)) {
			let prev = by_key[norm_key];
			prev.repeat_count += 1;
			prev.ts = now_s;
			prev.message = msg;
			prev.last_idx = i;
			if ((sev_rank[sev] || 0) >= (sev_rank[prev.severity] || 0))
				prev.severity = sev;
		} else {
			let ev = {
				ts: now_s,
				source: 'logread',
				severity: sev,
				tag: tag,
				repeat_count: 1,
				message: msg,
				last_idx: i
			};
			by_key[norm_key] = ev;
			push(entries, ev);
		}
	}
	sort(entries, function(a, b) {
		return a.last_idx - b.last_idx;
	});
	let out = [];
	for (let i = 0; i < length(entries); i++) {
		let e = entries[i];
		push(out, {
			ts: e.ts,
			source: e.source,
			severity: e.severity,
			tag: e.tag,
			repeat_count: e.repeat_count,
			message: e.message
		});
	}
	if (length(out) > 30)
		out = slice(out, length(out) - 30);
	S.logread_incidents_cache = { ts: now_s, data: out };
	return out;
}

function parse_proc_kv_pair(raw, prefix) {
	if (!raw) return {};
	let lines = split(raw, '\n');
	let plen = length(prefix);
	for (let i = 0; i < length(lines) - 1; i++) {
		if (substr(lines[i], 0, plen) == prefix && substr(lines[i + 1], 0, plen) == prefix) {
			let hdr = split(trim(substr(lines[i], plen)), /[ \t]+/);
			let vals = split(trim(substr(lines[i + 1], plen)), /[ \t]+/);
			let m = {};
			let n = (length(hdr) < length(vals)) ? length(hdr) : length(vals);
			for (let j = 0; j < n; j++)
				m[hdr[j]] = int(vals[j]);
			return m;
		}
	}
	return {};
}

function read_kernel_net_health() {
	let snmp_raw = fs.readfile('/proc/net/snmp');
	let netstat_raw = fs.readfile('/proc/net/netstat');
	let tcp = parse_proc_kv_pair(snmp_raw, 'Tcp:');
	let tcp_ext = parse_proc_kv_pair(netstat_raw, 'TcpExt:');

	let out_segs = tcp.OutSegs || 0;
	let retrans_segs = tcp.RetransSegs || 0;
	let in_errs = tcp.InErrs || 0;
	let out_rsts = tcp.OutRsts || 0;
	let tcp_timeouts = tcp_ext.TCPTimeouts || 0;
	let syn_retrans = tcp_ext.TCPSynRetrans || 0;
	let listen_drops = (tcp_ext.ListenDrops || 0) + (tcp_ext.ListenOverflows || 0);

	let out_delta = 0;
	let retrans_delta = 0;
	let in_errs_delta = 0;
	let out_rsts_delta = 0;
	let timeouts_delta = 0;
	let syn_retrans_delta = 0;
	let listen_drops_delta = 0;

	if (S.prev_kernel_snmp != null) {
		out_delta = (out_segs >= S.prev_kernel_snmp.out_segs) ? (out_segs - S.prev_kernel_snmp.out_segs) : 0;
		retrans_delta = (retrans_segs >= S.prev_kernel_snmp.retrans_segs) ? (retrans_segs - S.prev_kernel_snmp.retrans_segs) : 0;
		in_errs_delta = (in_errs >= S.prev_kernel_snmp.in_errs) ? (in_errs - S.prev_kernel_snmp.in_errs) : 0;
		out_rsts_delta = (out_rsts >= S.prev_kernel_snmp.out_rsts) ? (out_rsts - S.prev_kernel_snmp.out_rsts) : 0;
		timeouts_delta = (tcp_timeouts >= S.prev_kernel_snmp.tcp_timeouts) ? (tcp_timeouts - S.prev_kernel_snmp.tcp_timeouts) : 0;
		syn_retrans_delta = (syn_retrans >= S.prev_kernel_snmp.syn_retrans) ? (syn_retrans - S.prev_kernel_snmp.syn_retrans) : 0;
		listen_drops_delta = (listen_drops >= S.prev_kernel_snmp.listen_drops) ? (listen_drops - S.prev_kernel_snmp.listen_drops) : 0;
	}
	S.prev_kernel_snmp = {
		out_segs: out_segs,
		retrans_segs: retrans_segs,
		in_errs: in_errs,
		out_rsts: out_rsts,
		tcp_timeouts: tcp_timeouts,
		syn_retrans: syn_retrans,
		listen_drops: listen_drops
	};

	let retrans_pct = (out_delta > 0) ? (int((retrans_delta * 1000.0 / out_delta) + 0.5) / 10.0) : 0.0;
	let ct_count = int(read_trimmed('/proc/sys/net/netfilter/nf_conntrack_count') || '0');
	let ct_max = int(read_trimmed('/proc/sys/net/netfilter/nf_conntrack_max') || '16384');
	let ct_pct = (ct_max > 0) ? int((ct_count * 100.0 / ct_max) + 0.5) : 0;

	let fd_used = 0;
	let fd_max = 0;
	let fd_raw = read_trimmed('/proc/sys/fs/file-nr');
	if (fd_raw) {
		let fdp = split(fd_raw, /[ \t]+/);
		if (length(fdp) >= 3) {
			fd_used = int(fdp[0]);
			fd_max = int(fdp[2]);
		}
	}
	let fd_pct = (fd_max > 0) ? int((fd_used * 100.0 / fd_max) + 0.5) : 0;

	return {
		out_segs_delta: out_delta,
		retrans_delta: retrans_delta,
		retrans_pct: retrans_pct,
		retrans_total: retrans_segs,
		in_errs_delta: in_errs_delta,
		out_rsts_delta: out_rsts_delta,
		timeouts_delta: timeouts_delta,
		syn_retrans_delta: syn_retrans_delta,
		listen_drops_delta: listen_drops_delta,
		conntrack_count: ct_count,
		conntrack_max: ct_max,
		conntrack_pct: ct_pct,
		fd_used: fd_used,
		fd_max: fd_max,
		fd_pct: fd_pct,
		qdiscs: read_qdisc_stats()
	};
}

function is_net_proc_comm(comm) {
	if (!comm || comm == '')
		return false;
	let lc_c = lc(comm);
	if (substr(lc_c, 0, 8) == 'sing-box' || substr(lc_c, 0, 13) == 'podkop-engine' ||
		lc_c == 'openvpn' || lc_c == 'xray' || lc_c == 'mihomo' ||
		lc_c == 'dnsmasq' || lc_c == 'observatory_d' || lc_c == 'clash' || lc_c == 'clash-meta' ||
		lc_c == 'hysteria' || lc_c == 'v2ray' || lc_c == 'tailscaled' || lc_c == 'zerotier-one' ||
		lc_c == 'pppd')
		return true;
	if (substr(lc_c, 0, 5) == 'napi/' || substr(lc_c, 0, 10) == 'ksoftirqd/' ||
		substr(lc_c, 0, 8) == 'wg-crypt' || substr(lc_c, 0, 9) == 'awg-crypt' ||
		substr(lc_c, 0, 2) == 'wg' || substr(lc_c, 0, 3) == 'awg' || substr(lc_c, 0, 3) == 'tun')
		return true;
	return false;
}

function read_top_net_procs(cores) {
	let now_t = now_ms();
	if (S.prev_net_procs_ts_ms > 0 && (now_t - S.prev_net_procs_ts_ms) >= 0 && (now_t - S.prev_net_procs_ts_ms) < 1000)
		return S.net_procs_cache || [];

	let entries = fs.lsdir('/proc');
	if (!entries)
		return S.net_procs_cache || [];

	let dt_sec = (S.prev_net_procs_ts_ms > 0) ? ((now_t - S.prev_net_procs_ts_ms) / 1000.0) : 0.0;
	let dt_ticks = dt_sec * 100.0;
	let n_cores = (cores && cores > 0) ? cores : 1;
	let new_prev = {};
	let out = [];

	for (let i = 0; i < length(entries); i++) {
		let pid_str = entries[i];
		if (!match(pid_str, /^[0-9]+$/))
			continue;
		let s = fs.readfile('/proc/' + pid_str + '/stat');
		if (!s)
			continue;
		let lp = index(s, '(');
		let rp = rindex(s, ')');
		if (lp < 0 || rp <= lp)
			continue;
		let comm = substr(s, lp + 1, rp - lp - 1);
		if (!is_net_proc_comm(comm))
			continue;
		let tail = trim(substr(s, rp + 2));
		if (tail == '')
			continue;
		let fields = split(tail, /[ \t]+/);
		if (length(fields) <= 19)
			continue;
		let ticks = int(fields[11] || 0) + int(fields[12] || 0);
		let starttime = '' + (fields[19] || '0');
		new_prev[pid_str] = { ticks: ticks, starttime: starttime };

		if (dt_ticks > 0.5 && exists(S.prev_net_procs, pid_str)) {
			let pr = S.prev_net_procs[pid_str];
			if (pr && pr.starttime == starttime && ticks >= pr.ticks) {
				let cpu_pct = round1(((ticks - pr.ticks) * 100.0) / dt_ticks);
				let max_cap = n_cores * 100.0;
				if (cpu_pct < 0.0) cpu_pct = 0.0;
				if (cpu_pct > max_cap) cpu_pct = max_cap;
				let cpu_tot = round1(cpu_pct / n_cores);
				if (cpu_tot < 0.0) cpu_tot = 0.0;
				if (cpu_tot > 100.0) cpu_tot = 100.0;
				push(out, {
					pid: int(pid_str),
					name: comm,
					cpu_pct: cpu_pct,
					cpu_total_pct: cpu_tot
				});
			}
		}
	}

	S.prev_net_procs = new_prev;
	S.prev_net_procs_ts_ms = now_t;

	sort(out, function(a, b) {
		if (b.cpu_pct != a.cpu_pct)
			return (b.cpu_pct > a.cpu_pct) ? 1 : -1;
		return a.pid - b.pid;
	});
	if (length(out) > 8)
		out = slice(out, 0, 8);
	S.net_procs_cache = out;
	return out;
}

function empty_fastpath_stats(truba_active, intercept_mode, intercept_scope, effective_scope, dns_mode) {
	return {
		available: false,
		truba_active: truba_active ? true : false,
		intercept_mode: intercept_mode || 'tproxy',
		intercept_scope: intercept_scope || 'selective',
		effective_scope: effective_scope,
		dns_mode: dns_mode,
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
	};
}

function read_fastpath_stats(wan_bytes_total) {
	let now_s = time();
	if (S.truba_nft_cache.data != null && S.truba_nft_cache.ts > 0 && (now_s - S.truba_nft_cache.ts) < 4)
		return S.truba_nft_cache.data;

	let truba_active = false;
	let intercept_mode = '';
	let intercept_scope = 'selective';
	if (fs.stat('/etc/config/truba_proxy') != null) {
		try {
			let cur = uci.cursor();
			if (cur) {
				let mode = trim('' + (cur.get('truba_proxy', 'settings', 'mode') || ''));
				let en = lc(trim('' + (cur.get('truba_proxy', 'settings', 'enabled') || '1')));
				let im = lc(trim('' + (cur.get('truba_proxy', 'settings', 'intercept_mode') || '')));
				let isc = lc(trim('' + (cur.get('truba_proxy', 'settings', 'intercept_scope') || '')));
				if (im != '') intercept_mode = im;
				if (isc != '') intercept_scope = isc;
				truba_active = (mode == 'managed' && en != '0' && en != 'false' && en != 'no' && en != 'off');
			}
		} catch (e) {}
	}

	let effective_scope = null;
	let dns_mode = null;
	let net_raw = fs.readfile('/tmp/truba_proxy/net.json');
	if (net_raw) {
		let nj = parse_json_relaxed(net_raw);
		if (type(nj) == 'object') {
			if (nj.effective_scope != null && nj.effective_scope != '')
				effective_scope = '' + nj.effective_scope;
			if (nj.dns_mode != null && nj.dns_mode != '')
				dns_mode = '' + nj.dns_mode;
			if (intercept_mode == '' && nj.mode != null && nj.mode != '')
				intercept_mode = lc('' + nj.mode);
			else if (intercept_mode == '' && nj.intercept_mode != null && nj.intercept_mode != '')
				intercept_mode = lc('' + nj.intercept_mode);
		}
	}
	if (intercept_mode == '')
		intercept_mode = 'tproxy';
	if (effective_scope == null && truba_active)
		effective_scope = intercept_scope;

	let wan_bytes_delta = 0;
	if (wan_bytes_total != null) {
		if (S.prev_dp_wan_bytes != null && wan_bytes_total >= S.prev_dp_wan_bytes)
			wan_bytes_delta = wan_bytes_total - S.prev_dp_wan_bytes;
		S.prev_dp_wan_bytes = wan_bytes_total;
	}

	let fp = empty_fastpath_stats(truba_active, intercept_mode, intercept_scope, effective_scope, dns_mode);
	fp.wan_bytes_delta = wan_bytes_delta;

	let nft_bin = find_bin(['/usr/sbin/nft', '/sbin/nft', '/usr/bin/nft', '/bin/nft']);
	if (!nft_bin) {
		S.prev_truba_nft = null;
		S.truba_nft_cache = { ts: now_s, data: fp };
		return fp;
	}

	let raw = run_cmd(nft_bin + ' -j list counters table inet truba_proxy 2>/dev/null');
	if (!raw || trim(raw) == '') {
		S.prev_truba_nft = null;
		S.truba_nft_cache = { ts: now_s, data: fp };
		return fp;
	}

	let parsed = parse_json_relaxed(raw);
	if (type(parsed) != 'object' || type(parsed.nftables) != 'array') {
		S.prev_truba_nft = null;
		S.truba_nft_cache = { ts: now_s, data: fp };
		return fp;
	}

	let cur_c = {};
	let found_any = false;
	for (let i = 0; i < length(parsed.nftables); i++) {
		let item = parsed.nftables[i];
		if (type(item) != 'object' || type(item.counter) != 'object')
			continue;
		let c = item.counter;
		if (c.name != null && c.name != '') {
			found_any = true;
			cur_c['' + c.name] = {
				packets: int(c.packets || 0),
				bytes: int(c.bytes || 0)
			};
		}
	}
	if (!found_any) {
		S.prev_truba_nft = null;
		S.truba_nft_cache = { ts: now_s, data: fp };
		return fp;
	}

	fp.available = true;
	let d_pkts = function(k) {
		if (!exists(cur_c, k)) return 0;
		if (S.prev_truba_nft == null) return 0;
		let pv = exists(S.prev_truba_nft, k) ? S.prev_truba_nft[k].packets : 0;
		let cv = cur_c[k].packets;
		return (cv >= pv) ? (cv - pv) : cv;
	};
	let d_bytes = function(k) {
		if (!exists(cur_c, k)) return 0;
		if (S.prev_truba_nft == null) return 0;
		let pv = exists(S.prev_truba_nft, k) ? S.prev_truba_nft[k].bytes : 0;
		let cv = cur_c[k].bytes;
		return (cv >= pv) ? (cv - pv) : cv;
	};

	if (S.prev_truba_nft != null) {
		let tp_b = d_bytes('cnt_proxy_pkts') + d_bytes('cnt_proxy_output');
		let fp_b = d_bytes('cnt_fastpath_pkts') + d_bytes('cnt_fastpath_bypass');
		let tp_p = d_pkts('cnt_proxy_pkts') + d_pkts('cnt_proxy_output');
		let fp_p = d_pkts('cnt_fastpath_pkts') + d_pkts('cnt_fastpath_bypass');
		let tp_n = d_pkts('cnt_proxy_new');
		let fp_n = d_pkts('cnt_fastpath_new');

		fp.tproxy_bytes_delta = tp_b;
		fp.fastpath_bytes_delta = fp_b;
		fp.tproxy_pkts_delta = tp_p;
		fp.fastpath_pkts_delta = fp_p;
		fp.proxy_new_delta = tp_n;
		fp.fastpath_new_delta = fp_n;

		let tot_b = tp_b + fp_b;
		if (tot_b > 0) {
			fp.tproxy_pct = round1((tp_b * 100.0) / tot_b);
			fp.fastpath_pct = round1(100.0 - fp.tproxy_pct);
		}
		if (wan_bytes_delta > 0) {
			let tvw = round1((tp_b * 100.0) / wan_bytes_delta);
			fp.tproxy_vs_wan_pct = (tvw > 100.0) ? 100.0 : tvw;
		}
		fp.hits = {
			fakeip: d_pkts('cnt_hit_fakeip'),
			cidr: d_pkts('cnt_hit_cidr'),
			dyn: d_pkts('cnt_hit_dyn'),
			client: d_pkts('cnt_hit_client'),
			port: d_pkts('cnt_hit_port'),
			sched_block: d_pkts('cnt_sched_block')
		};
	}

	S.prev_truba_nft = cur_c;
	S.truba_nft_cache = { ts: now_s, data: fp };
	return fp;
}

function build_data_plane_hints(dp) {
	let hints = [];
	if (!dp)
		return hints;
	let sn = dp.softnet || {};
	let cpu = dp.cpu || {};
	let fp = dp.fastpath || {};
	let procs = dp.top_net_procs || [];

	if ((sn.dropped_delta || 0) > 0) {
		push(hints, {
			id: 'softnet_dropped',
			severity: ((sn.dropped_delta || 0) >= 10) ? 'err' : 'warn',
			title: 'Дропы очереди softnet (+' + sn.dropped_delta + ', всего ' + (sn.dropped_total || 0) + ')',
			detail: 'Переполнение netdev backlog при обработке входящих пакетов. Увеличьте net.core.netdev_max_backlog, включите RPS/XPS или Selective Fast Path.'
		});
	}
	if ((sn.time_squeeze_delta || 0) > 0) {
		push(hints, {
			id: 'softnet_squeeze',
			severity: 'warn',
			title: 'Нехватка бюджета NAPI softnet (+' + sn.time_squeeze_delta + ')',
			detail: 'SoftIRQ не успевает обработать очередь за один цикл NAPI. Проверьте загрузку ядер или увеличьте net.core.netdev_budget.'
		});
	}

	let sb_cpu = 0.0;
	for (let i = 0; i < length(procs); i++) {
		if (procs[i]) {
			let pn = lc(procs[i].name || '');
			if ((substr(pn, 0, 8) == 'sing-box' || substr(pn, 0, 13) == 'podkop-engine') && (procs[i].cpu_pct || 0.0) > sb_cpu) {
				sb_cpu = procs[i].cpu_pct || 0.0;
			}
		}
	}
	let is_all_scope = (fp.intercept_scope == 'all' || fp.effective_scope == 'all' || fp.effective_scope == 'all_fallback');
	if (sb_cpu > 70.0 && fp.truba_active && is_all_scope) {
		let det = (fp.effective_scope == 'all_fallback')
			? 'Весь трафик идёт через userspace sing-box (активен all_fallback из-за DNS-режима). Включите FakeIP и Selective (Fast Path) в настройках Proxy.'
			: ((fp.intercept_mode == 'tun_auto')
				? 'Весь LAN-трафик перехватывается через TUN Auto Redirect (all). Переключитесь на Selective с FakeIP, чтобы прямой трафик обходил sing-box на уровне ядра через route_address.'
				: 'Весь LAN-трафик перехватывается в userspace. Включите Selective (Fast Path) в настройках Proxy для обхода прямого трафика через ядро.');
		push(hints, {
			id: 'singbox_high_cpu_all',
			severity: 'warn',
			title: 'Высокая нагрузка sing-box (' + sb_cpu + '% ядра) в режиме All',
			detail: det
		});
	}

	if ((cpu.max_core_busy_pct || 0.0) >= 85.0 && (cpu.softirq_pct || 0.0) >= 35.0) {
		push(hints, {
			id: 'softirq_saturation',
			severity: 'warn',
			title: 'Насыщение SoftIRQ (ядро #' + (cpu.max_core_idx || 0) + ': ' + cpu.max_core_busy_pct + '%, SoftIRQ ' + cpu.softirq_pct + '%)',
			detail: 'Сетевые прерывания перегружают ядро CPU. Проверьте IRQ affinity / RPS или включите Selective (Fast Path) в настройках Proxy.'
		});
	}

	return hints;
}

function read_data_plane_health(wan_bytes_total) {
	let cur_cpu_d = read_cpu_detail();
	let cpu = null;
	if (cur_cpu_d && S.prev_cpu_detail && S.last_cpu_detail_res != null &&
		cur_cpu_d.total.sum <= S.prev_cpu_detail.total.sum) {
		cpu = S.last_cpu_detail_res;
	} else {
		cpu = calc_cpu_detail(S.prev_cpu_detail, cur_cpu_d);
		if (cur_cpu_d) {
			S.prev_cpu_detail = cur_cpu_d;
			S.last_cpu_detail_res = cpu;
		}
	}
	let softnet = read_softnet_stats();
	let top_net_procs = read_top_net_procs(cpu.cores);
	let fastpath = read_fastpath_stats(wan_bytes_total);
	let dp = {
		cpu: cpu,
		softnet: softnet,
		top_net_procs: top_net_procs,
		fastpath: fastpath,
		hints: []
	};
	dp.hints = build_data_plane_hints(dp);
	return dp;
}

function refresh_data_plane_meta(dp, wan_bytes_total) {
	if (type(dp) != 'object')
		return dp;
	let cores = (dp.cpu && dp.cpu.cores) ? dp.cpu.cores : 1;
	dp.top_net_procs = read_top_net_procs(cores);
	dp.fastpath = read_fastpath_stats(wan_bytes_total);
	dp.hints = build_data_plane_hints(dp);
	return dp;
}

function parse_ping_ttl_hop_raw(raw, ttl, elapsed) {
	if (!raw)
		return { ttl: ttl, ip: null, rtt_ms: null, reached: false };

	let reached = (match(raw, /1 packets received|1 received|bytes from/) != null);
	let hop_ip = null;
	let fm = match(raw, /[Ff]rom[ \t]+([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)/);
	if (fm)
		hop_ip = fm[1];
	let rtt_ms = null;
	let tm = match(raw, /time[=<]([0-9]+(\.[0-9]+)?)[ \t]*ms/);
	if (tm)
		rtt_ms = parse_float_2(tm[1]);
	else if (reached || hop_ip)
		rtt_ms = elapsed;

	return {
		ttl: ttl,
		ip: hop_ip,
		rtt_ms: rtt_ms,
		reached: reached
	};
}

function probe_ping_ttl_hop(ping_bin, target_ip, ttl, dev) {
	if (!ping_bin || !is_valid_ipv4(target_ip))
		return { ttl: ttl, ip: null, rtt_ms: null, reached: false };
	let dev_arg = (dev && match(dev, /^[a-zA-Z0-9._-]+$/)) ? (' -I ' + dev) : '';
	let t0 = now_ms();
	let raw = run_cmd(ping_bin + ' -n -c 1 -W 1 -t ' + ttl + dev_arg + ' ' + target_ip + ' 2>&1');
	let elapsed = now_ms() - t0;
	return parse_ping_ttl_hop_raw(raw, ttl, elapsed);
}

function probe_ping_ttl_hops_parallel(ping_bin, target_ip, max_ttl, dev) {
	let hops = [];
	if (!ping_bin || !is_valid_ipv4(target_ip) || max_ttl < 1)
		return hops;
	let dev_arg = (dev && match(dev, /^[a-zA-Z0-9._-]+$/)) ? (' -I ' + dev) : '';
	let prefix = '/tmp/sm_hop_' + now_ms() + '_';
	let cmds = [];
	for (let t = 1; t <= max_ttl; t++)
		push(cmds, ping_bin + ' -n -c 1 -W 1 -t ' + t + dev_arg + ' ' + target_ip + ' > ' + prefix + t + ' 2>&1 &');
	let t0 = now_ms();
	run_cmd(join(' ', cmds) + ' wait');
	let elapsed = now_ms() - t0;

	let stop = false;
	for (let t = 1; t <= max_ttl; t++) {
		let fpath = prefix + t;
		let raw = fs.readfile(fpath);
		try { fs.unlink(fpath); } catch (e) {}
		if (stop)
			continue;
		let hp = parse_ping_ttl_hop_raw(raw, t, elapsed);
		push(hops, hp);
		if (hp.reached)
			stop = true;
	}
	return hops;
}

function probe_mtu_df(ping_bin, target_ip, size_bytes, dev) {
	if (!ping_bin || !is_valid_ipv4(target_ip))
		return { ok: false, supported: false, size: size_bytes };
	let dev_arg = (dev && match(dev, /^[a-zA-Z0-9._-]+$/)) ? (' -I ' + dev) : '';
	let raw = run_cmd(ping_bin + ' -n -q -c 1 -W 1 -M do -s ' + size_bytes + dev_arg + ' ' + target_ip + ' 2>&1');
	if (!raw)
		return { ok: false, supported: true, size: size_bytes };
	if (match(raw, /invalid option|unrecognized option|BusyBox/) != null && match(raw, /bytes from|packets transmitted/) == null)
		return { ok: false, supported: false, size: size_bytes };
	let ok = (match(raw, /1 packets received|1 received|0% packet loss/) != null);
	return { ok: ok, supported: true, size: size_bytes };
}

function read_truba_managed_status() {
	if (!fs.access('/usr/libexec/truba_proxy.uc', 'x') || fs.stat('/etc/config/truba_proxy') == null)
		return null;
	let mode = null;
	try {
		let cur = uci.cursor();
		if (cur)
			mode = cur.get('truba_proxy', 'settings', 'mode');
	} catch (e) { mode = null; }
	if (mode != 'managed')
		return null;
	let out = run_cmd('/usr/libexec/truba_proxy.uc status 2>/dev/null');
	if (!out || trim(out) == '')
		return null;
	let j = null;
	try { j = json(trim(out)); } catch (e) { j = null; }
	return (type(j) == 'object' && j.ok) ? j : null;
}

function run_outage_triage(force) {
	let now_s = time();
	if (!force && S.outage_triage_cache.data != null && (now_s - S.outage_triage_cache.ts) < 5)
		return S.outage_triage_cache.data;

	let ip_bin = find_bin(['/sbin/ip', '/usr/sbin/ip', '/bin/ip']);
	let ping_bin = find_bin(['/bin/ping', '/usr/bin/ping', '/sbin/ping', '/usr/sbin/ping']);
	let meta = get_router_net_meta();
	let wg_by_dev = get_wg_dump_cached();
	let listen_ports = scan_listening_ports();
	let proxy_info = detect_proxy_meta_cached(null, listen_ports);
	let clash_info = probe_clash_api(proxy_info, listen_ports);
	let cstatus = build_clash_status(proxy_info);
	let kernel_net = read_kernel_net_health();
	let data_plane = read_data_plane_health(null);

	let wan_dev = meta.default_wan_dev || '';
	if (wan_dev == '' && meta.dev_meta) {
		let dkeys = keys(meta.dev_meta);
		for (let i = 0; i < length(dkeys); i++) {
			let dm = meta.dev_meta[dkeys[i]];
			if (dm && dm.zone == 'wan') {
				wan_dev = dkeys[i];
				break;
			}
		}
	}
	let wg_uplink_dev = '';
	let wkeys = keys(wg_by_dev);
	for (let i = 0; i < length(wkeys); i++) {
		let w = wg_by_dev[wkeys[i]];
		if (w && w.wg_role == 'uplink') {
			wg_uplink_dev = wkeys[i];
			break;
		}
	}

	let gw_ip = null;
	for (let i = 0; i < length(meta.gateways || []); i++) {
		let g = meta.gateways[i];
		if (g && g.dev == wan_dev && g.gw_ip && is_valid_ipv4(g.gw_ip)) {
			gw_ip = g.gw_ip;
			break;
		}
	}
	let gw_neigh = (wan_dev != '' && gw_ip && exists(meta.neigh_states, wan_dev))
		? (lookup_map_ip(meta.neigh_states[wan_dev], gw_ip) || 'NONE')
		: null;

	// Step 1: L1 Link (read sysfs directly without mutating prev_ifaces)
	let wan_opstate = '';
	let wan_carrier = null;
	let wan_speed = 0;
	if (wan_dev != '' && match(wan_dev, /^[a-zA-Z0-9._-]+$/)) {
		wan_opstate = lc(read_trimmed('/sys/class/net/' + wan_dev + '/operstate') || '');
		let cr = read_trimmed('/sys/class/net/' + wan_dev + '/carrier');
		wan_carrier = (cr == '0') ? 0 : ((cr == '1') ? 1 : null);
		wan_speed = int(read_trimmed('/sys/class/net/' + wan_dev + '/speed') || '0');
	}
	let l1_up = (wan_dev != '' && (wan_opstate == 'up' || wan_opstate == 'unknown') && wan_carrier !== 0);
	let l1_status = (wan_dev == '') ? 'err' : (!l1_up ? 'err' : 'ok');
	let l1_summary = (wan_dev == '') ? 'WAN не найден' : (l1_up ? (wan_dev + ' UP' + (wan_speed > 0 ? (' · ' + wan_speed + 'M') : '')) : (wan_dev + ' DOWN / нет линка'));

	// Step 2: L2 Gateway & ARP
	let gw_ping = (l1_up && gw_ip && ping_bin) ? probe_uplink_ping(wan_dev, gw_ip, ping_bin) : null;
	let l2_ok = l1_up && (gw_ip == null || (gw_neigh != 'FAILED' && (!gw_ping || gw_ping.reachable || is_neigh_alive(gw_neigh))));
	let l2_status = !l1_up ? 'err' : (!gw_ip ? 'warn' : (l2_ok ? ((gw_ping && gw_ping.reachable) ? 'ok' : 'warn') : 'err'));
	let l2_summary = !gw_ip ? 'Шлюз IPv4 не назначен' : (gw_ip + (gw_neigh ? (' · ARP ' + gw_neigh) : '') + (gw_ping && gw_ping.rtt_ms != null ? (' · ' + gw_ping.rtt_ms + 'ms') : ''));

	// Step 3: L3 Dual-stack routes & first 3 hops
	let v4_def = ip_bin ? trim(run_cmd(ip_bin + ' -4 route show default 2>/dev/null') || '') : '';
	let v6_def = ip_bin ? trim(run_cmd(ip_bin + ' -6 route show default 2>/dev/null') || '') : '';
	let has_v4 = (v4_def != '');
	let has_v6 = (v6_def != '');
	let hops = [];
	if (l1_up && has_v4 && ping_bin)
		hops = probe_ping_ttl_hops_parallel(ping_bin, '1.1.1.1', 3, wan_dev);
	let l3_status = (!has_v4 && !has_v6) ? 'err' : (has_v4 ? 'ok' : 'warn');
	let l3_summary = 'IPv4: ' + (has_v4 ? 'OK' : 'нет маршрута') + ' · IPv6: ' + (has_v6 ? 'OK' : 'нет');

	// Step 4: Bypass WAN vs Tunnel
	let wan_ext = (l1_up && has_v4 && ping_bin) ? probe_uplink_ping(wan_dev, '1.1.1.1', ping_bin) : null;
	let wan_ok = (wan_ext != null && wan_ext.reachable);
	let bypass_status = !l1_up || !has_v4 ? 'err' : (wan_ok ? 'ok' : 'err');
	let bypass_summary = wan_ext ? (wan_ok ? ('1.1.1.1 OK · ' + (wan_ext.rtt_ms != null ? (wan_ext.rtt_ms + 'ms') : '')) : '1.1.1.1 недоступен напрямую') : 'Не проверено';

	let tunnel_status = 'info';
	let tunnel_summary = 'Туннель не настроен';
	let clash_delay_ms = null;
	if (cstatus.monitoring_enabled === false) {
		tunnel_status = 'info';
		tunnel_summary = 'Мониторинг Clash API отключён';
	} else if (cstatus.detected) {
		if (!cstatus.reachable) {
			tunnel_status = 'warn';
			tunnel_summary = (cstatus.engine || 'Proxy') + ': Clash API / телеметрия недоступны';
		} else {
			let p_resp = curl_clash_api(cstatus.api_url, (read_observatory_proxy_settings()).clash_secret || null, 'GET', '/proxies', null, 1.5);
			let active_node = null;
			if (p_resp && p_resp.ok && p_resp.data && p_resp.data.proxies) {
				let pmap = p_resp.data.proxies;
				let pkeys = keys(pmap);
				for (let i = 0; i < length(pkeys); i++) {
					let pr = pmap[pkeys[i]];
					if (pr && (pr.type == 'Selector' || pr.type == 'URLTest') && pr.now) {
						active_node = pr.now;
						break;
					}
				}
			}
			if (active_node) {
				let d_resp = curl_clash_api(cstatus.api_url, (read_observatory_proxy_settings()).clash_secret || null, 'GET', '/proxies/' + url_encode_component(active_node) + '/delay?timeout=2000&url=http://www.gstatic.com/generate_204', null, 2.5);
				if (d_resp && d_resp.ok && d_resp.data && d_resp.data.delay != null) {
					clash_delay_ms = int(d_resp.data.delay);
					tunnel_status = (clash_delay_ms > 800) ? 'warn' : 'ok';
					tunnel_summary = active_node + ' · ' + clash_delay_ms + 'ms';
				} else {
					tunnel_status = 'err';
					tunnel_summary = active_node + ' не отвечает';
				}
			} else {
				tunnel_status = 'ok';
				tunnel_summary = (cstatus.engine || 'Proxy') + ' API OK';
			}
		}
	} else if (wg_uplink_dev != '') {
		let wg_ext = ping_bin ? probe_uplink_ping(wg_uplink_dev, '1.1.1.1', ping_bin) : null;
		let wg_ok = (wg_ext != null && wg_ext.reachable);
		tunnel_status = wg_ok ? 'ok' : 'err';
		tunnel_summary = wg_uplink_dev + (wg_ok ? (' OK · ' + (wg_ext.rtt_ms != null ? (wg_ext.rtt_ms + 'ms') : '')) : ' нет ответа');
	}

	let truba_st = read_truba_managed_status();
	if (truba_st != null) {
		let eng = (type(truba_st.engine) == 'object') ? truba_st.engine : {};
		let eng_name = eng.engine_variant || 'sing-box';
		let imode = uc(truba_st.intercept_mode || 'tun');
		let badge = 'truba-proxy (' + eng_name + ' · ' + imode + (truba_st.low_ram_effective ? ' · Low-RAM' : '') + ')';
		if (!eng.found) {
			tunnel_status = 'err';
			tunnel_summary = 'truba-proxy: бинарник sing-box не найден — установите sing-box / sing-box-extended';
		} else if (!truba_st.running) {
			tunnel_status = 'err';
			tunnel_summary = badge + ': процесс sing-box не запущен' + (truba_st.last_good ? ' (доступен last_good откат)' : '');
		} else if (!truba_st.nft_table) {
			if (tunnel_status != 'err')
				tunnel_status = 'warn';
			tunnel_summary = badge + ': таблица nft inet truba_proxy отсутствует' + (tunnel_summary != 'Туннель не настроен' ? (' · ' + tunnel_summary) : '');
		} else {
			if (tunnel_status == 'info')
				tunnel_status = 'ok';
			tunnel_summary = badge + ' · nft OK' + (tunnel_summary != 'Туннель не настроен' ? (' · ' + tunnel_summary) : '');
		}
	}

	// Step 5: MTU / PMTUD
	let mtu_res = { supported: false, ok_1472: null, ok_1280: null };
	let mtu_status = 'info';
	let mtu_summary = 'Не поддерживается ping';
	if (l1_up && has_v4 && ping_bin && wan_ok) {
		let m1 = probe_mtu_df(ping_bin, '1.1.1.1', 1472, wan_dev);
		if (m1.supported) {
			mtu_res.supported = true;
			mtu_res.ok_1472 = m1.ok;
			if (m1.ok) {
				mtu_status = 'ok';
				mtu_summary = '1472B DF OK (MTU 1500)';
			} else {
				let m2 = probe_mtu_df(ping_bin, '1.1.1.1', 1280, wan_dev);
				mtu_res.ok_1280 = m2.ok;
				mtu_status = m2.ok ? 'warn' : 'err';
				mtu_summary = m2.ok ? 'PMTUD blackhole: 1280B OK, 1472B drop' : 'DF пакеты не проходят';
			}
		}
	}

	// Step 6: DNS
	let dns_p = probe_dns_latency_cached(length(S.dns_history), proxy_info);
	let dns_ok = (dns_p && dns_p.local_ms != null);
	let dns_status = dns_ok ? ((dns_p.local_ms > 200) ? 'warn' : 'ok') : 'err';
	let up_target = dns_p ? (dns_p.upstream_label || dns_p.upstream_ip) : null;
	let probe_val = dns_p ? ((dns_p.probe_dns_ms != null) ? dns_p.probe_dns_ms : dns_p.upstream_ms) : null;
	let probe_str = up_target
		? (' · Проба DNS (' + up_target + (dns_p.upstream_is_local_proxy ? ', лок. прокси' : '') + '): ' + (probe_val != null ? (probe_val + 'ms') : 'таймаут/ошибка'))
		: '';
	let ping_str = (dns_p && dns_p.upstream_ping_target)
		? (' · Ping (' + dns_p.upstream_ping_target + '): ' + (dns_p.upstream_ping_ms != null ? (dns_p.upstream_ping_ms + 'ms') : 'нет ответа'))
		: '';
	let dns_summary = dns_ok ? ('dnsmasq 127.0.0.1: ' + dns_p.local_ms + 'ms' + probe_str + ping_str) : 'Локальный DNS не отвечает';

	// Step 8: Data Plane / CPU
	let dp_cpu = data_plane.cpu || {};
	let dp_sn = data_plane.softnet || {};
	let dp_fp = data_plane.fastpath || {};
	let dp_hints = data_plane.hints || [];
	let dp_status = 'ok';
	for (let i = 0; i < length(dp_hints); i++) {
		if (dp_hints[i].severity == 'err') {
			dp_status = 'err';
			break;
		}
		if (dp_hints[i].severity == 'warn')
			dp_status = 'warn';
	}
	let dp_summary = 'CPU ' + (dp_cpu.busy_pct || 0) + '% (SoftIRQ ' + (dp_cpu.softirq_pct || 0) + '%, Max #' + (dp_cpu.max_core_idx || 0) + ' ' + (dp_cpu.max_core_busy_pct || 0) + '%)';
	if (dp_fp.truba_active && dp_fp.available)
		dp_summary += ' · Fast Path ' + (dp_fp.fastpath_pct || 0) + '%';
	if ((dp_sn.dropped_delta || 0) > 0)
		dp_summary += ' · softnet drop +' + dp_sn.dropped_delta;
	if ((dp_sn.time_squeeze_delta || 0) > 0)
		dp_summary += ' · squeeze +' + dp_sn.time_squeeze_delta;

	// Verdict
	let verdict = { severity: 'ok', layer: 'OK', title: 'Все слои сети работают штатно', detail: 'Физика, шлюз, маршрут, внешний WAN, DNS и туннель в норме.' };
	if (l1_status == 'err') {
		verdict = { severity: 'err', layer: 'L1_LINK', title: 'Нет физического линка на WAN (' + (wan_dev || '—') + ')', detail: 'Проверьте кабель, порт ONT/модема или питание устройства.' };
	} else if (!has_v4 && !has_v6) {
		verdict = { severity: 'err', layer: 'L3_ROUTE', title: 'Отсутствует default route (IPv4/IPv6)', detail: 'Линк есть, но роутер не получил маршрут по умолчанию — проверьте DHCP/PPPoE-сессию.' };
	} else if (l2_status == 'err') {
		verdict = { severity: 'err', layer: 'L2_GATEWAY', title: 'Шлюз провайдера недоступен (' + (gw_ip || '—') + ')', detail: 'ARP/пинг до шлюза не проходит — возможен сбой на ближайшем узле провайдера/ONT.' };
	} else if (bypass_status == 'err') {
		let hop1 = (length(hops) > 0 && hops[0].ip) ? ('Хоп 1 (' + hops[0].ip + ') отвечает') : 'Нет ответа даже от первых хопов';
		verdict = { severity: 'err', layer: 'L3_ISP', title: 'Нет прямого выхода в интернет через WAN', detail: 'Шлюз доступен, но внешний 1.1.1.1 не отвечает. ' + hop1 + '.' };
	} else if (dns_status == 'err') {
		verdict = { severity: 'err', layer: 'DNS', title: 'Прямой WAN работает, но сломан DNS', detail: 'Пакеты ходят по IP, но dnsmasq/upstream не резолвит домены.' };
	} else if (tunnel_status == 'err') {
		verdict = { severity: 'warn', layer: 'TUNNEL', title: 'WAN и DNS работают, сломан только Proxy/VPN туннель', detail: tunnel_summary + '. Проверьте активный узел или handshake.' };
	} else if (mtu_status == 'warn' || mtu_status == 'err') {
		verdict = { severity: 'warn', layer: 'MTU', title: 'Обнаружен PMTUD / MTU Blackhole', detail: 'Мелкие пакеты проходят, а 1472B DF теряются — уменьшите MTU/MSS на WAN или туннеле.' };
	} else if (kernel_net.conntrack_pct >= 90 || kernel_net.retrans_pct >= 5.0) {
		verdict = { severity: 'warn', layer: 'KERNEL', title: 'Деградация на уровне ядра (Retransmit/Conntrack)', detail: 'Ретрансмиты TCP: ' + kernel_net.retrans_pct + '%, Conntrack: ' + kernel_net.conntrack_pct + '%.' };
	} else if (dp_status == 'err' || dp_status == 'warn') {
		let dp_h = (length(dp_hints) > 0) ? dp_hints[0] : null;
		verdict = {
			severity: dp_status,
			layer: 'DATA_PLANE',
			title: dp_h ? dp_h.title : 'Перегрузка Data Plane / CPU роутера',
			detail: dp_h ? dp_h.detail : dp_summary
		};
	}

	let out = {
		ok: true,
		ts: now_s,
		wan_dev: wan_dev,
		ipv4_default: has_v4,
		ipv6_default: has_v6,
		hops: hops,
		mtu: mtu_res,
		kernel_net: kernel_net,
		data_plane: data_plane,
		verdict: verdict,
		steps: [
			{ id: 'l1_link', title: 'L1 Физика', status: l1_status, summary: l1_summary },
			{ id: 'l2_gw', title: 'L2 Шлюз', status: l2_status, summary: l2_summary },
			{ id: 'l3_route', title: 'L3 Маршрут', status: l3_status, summary: l3_summary },
			{ id: 'bypass_wan', title: 'WAN Выход', status: bypass_status, summary: bypass_summary },
			{ id: 'mtu', title: 'MTU / DF', status: mtu_status, summary: mtu_summary },
			{ id: 'dns', title: 'DNS', status: dns_status, summary: dns_summary },
			{ id: 'tunnel', title: 'Proxy / VPN', status: tunnel_status, summary: tunnel_summary },
			{ id: 'dataplane', title: 'Data Plane / CPU', status: dp_status, summary: dp_summary }
		]
	};
	if (truba_st != null)
		out.truba_proxy = truba_st;
	S.outage_triage_cache = { ts: now_s, data: out };
	return out;
}

export { get_router_info, build_topology_payload, record_uplink_sli_sample, compute_uplink_sli, parse_ping_probe_raw, poll_async_uplink_ping, probe_uplink_ping, build_uplink_health, read_qdisc_stats, push_incident_event, record_state_incidents, read_system_incidents, parse_proc_kv_pair, read_kernel_net_health, read_top_net_procs, read_fastpath_stats, build_data_plane_hints, read_data_plane_health, refresh_data_plane_meta, parse_ping_ttl_hop_raw, probe_ping_ttl_hop, probe_ping_ttl_hops_parallel, probe_mtu_df, run_outage_triage };
