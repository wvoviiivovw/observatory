'use strict';

import * as fs from 'fs';
import * as uci from 'uci';
import { CONTRACK_ACCT_PATH, DEFAULT_HISTORY_PATH, DNSMASQ_CONF_PATH, SCHEMA_VERSION, S } from 'observatory.state';
import { ensure_uci_file, find_bin, get_active_dnsmasq_conf_dirs, is_valid_cidr, is_valid_ip, is_valid_mac, normalize_domains_list, normalize_ip, normalize_ports_list, now_ms, read_observatory_proxy_settings, read_sysfs_phy, uci_err_msg, url_encode_component, validate_history_path } from 'observatory.common';
import { build_history_response, empty_history_state, ensure_history_loaded, flush_history, get_history_metrics, get_history_path, record_history_deltas } from 'observatory.history';
import { invoke_qos, seed_dom_cache_for_domains } from 'observatory.qos_bridge';
import { get_fast_stats, get_interfaces, get_router_net_meta, get_wg_dump_cached, get_wg_meta_cached, push_fast_ring_sample } from 'observatory.net_meta';
import { build_clash_status, build_proxy_data, close_proxy_conns, curl_clash_api, detect_proxy_meta_cached, get_active_clash_target, get_proxy_logs, get_proxy_providers, get_proxy_rules, get_proxy_socket_5tuples, normalize_clash_url, probe_clash_api, proxy_maintenance, scan_listening_ports, test_proxy_domain, update_proxy_provider } from 'observatory.proxy';
import { build_dns_payload, is_dns_logging_enabled, parse_dns_logs } from 'observatory.dns';
import { get_clients, get_local_sockets, parse_conntrack } from 'observatory.clients_conntrack';
import { build_topology_payload, build_uplink_health, get_router_info, read_kernel_net_health, read_system_incidents, record_state_incidents, run_outage_triage } from 'observatory.health_triage';
import { get_system_packages, install_system_packages, remove_system_packages } from 'observatory.pkg_manager';
import { get_firewall_data, get_firewall_drop_totals, save_firewall_zone, toggle_firewall_forwarding, toggle_firewall_rule } from 'observatory.firewall';
import { get_vpn_data, vpn_cancel_job, vpn_control_interface, vpn_delete_interface, vpn_export_conf, vpn_gen_keypair, vpn_get_job_status, vpn_parse_conf, vpn_save_interface, vpn_start_job, vpn_test_interface, vpn_toggle_peer, warpscout_create_interface, warpscout_delete_account, warpscout_generate_conf, warpscout_status } from 'observatory.vpn';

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
	if (substr(host, 0, 7) == '::ffff:') {
		let mapped = substr(host, 7);
		if (substr(mapped, 0, 4) == '127.' || substr(mapped, 0, 8) == '169.254.' ||
			mapped == '0.0.0.0' || substr(mapped, 0, 2) == '0.')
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

function parse_bool_arg(v) {
	if (type(v) == 'bool')
		return v;
	if (type(v) == 'int')
		return v != 0;
	let l = lc(trim('' + (v || '')));
	return !(l == '' || l == '0' || l == 'false' || l == 'no' || l == 'off');
}

function merge_qos_into_status(info, qos) {
	if (type(info) != 'object')
		return info;
	info.schema_version = SCHEMA_VERSION;
	if (type(qos) == 'object') {
		info.qos_engine_configured = qos.qos_engine_configured || info.qos_engine || 'auto';
		info.qos_engine_active = qos.qos_engine_active || info.qos_engine_active || 'nft_police';
		info.qos_fallback_reason = exists(qos, 'qos_fallback_reason') ? qos.qos_fallback_reason : null;
		info.has_tc = qos.has_tc ? true : false;
		info.has_fq_codel = qos.has_fq_codel ? true : false;
		info.has_cake = qos.has_cake ? true : false;
		info.tc_devs = (type(qos.tc_devs) == 'array') ? qos.tc_devs : [];
		if (type(info.diagnostics) == 'object') {
			info.diagnostics.qos_engine_configured = info.qos_engine_configured;
			info.diagnostics.qos_engine_active = info.qos_engine_active;
			info.diagnostics.has_tc = info.has_tc;
			info.diagnostics.has_fq_codel = info.has_fq_codel;
			info.diagnostics.has_cake = info.has_cake;
		}
	}
	return info;
}

const methods = {
	getStatus: {
		call: function() {
			let lr = scan_listening_ports();
			let info = get_router_info(detect_proxy_meta_cached(null, lr), true);
			let qos = invoke_qos('status');
			return merge_qos_into_status(info, qos);
		}
	},

	getFastStats: {
		args: {
			include_ring: false
		},
		call: function(req) {
			let t0 = now_ms();
			let include_ring = (req.args && type(req.args.include_ring) == 'bool' && req.args.include_ring) ? true : false;
			let res = get_fast_stats(include_ring);
			let t1 = now_ms();
			if (type(res) == 'object') {
				res.schema_version = SCHEMA_VERSION;
				res.perf = { total_ms: (t1 >= t0) ? (t1 - t0) : 0 };
			}
			return res;
		}
	},

	getDnsLogs: {
		call: function() {
			let t_stage = now_ms();
			parse_dns_logs();
			let meta = get_router_net_meta();
			let t_after_ifaces = now_ms();
			let meta_ifaces_ms = (t_after_ifaces >= t_stage) ? (t_after_ifaces - t_stage) : 0;
			t_stage = t_after_ifaces;

			let cinfo = get_clients(meta.ips, meta);
			let listen_ports = scan_listening_ports();
			let proxy_info = detect_proxy_meta_cached(null, listen_ports);
			let clash_info = probe_clash_api(proxy_info, listen_ports);
			let prev_ct_hint = (S.last_snapshot_cache.data && S.last_snapshot_cache.data.summary) ? { summary: S.last_snapshot_cache.data.summary } : null;
			return build_dns_payload(cinfo.clients, true, meta.ips, proxy_info, clash_info, prev_ct_hint);
		}
	},

	getSnapshot: {
		args: {
			include_dns: true,
			include_sockets: true,
			include_topology: true,
			include_conntrack: true,
			skip_history: false
		},
		call: function(req) {
			let t_snap0 = now_ms();
			let now_t = t_snap0;
			let include_dns = (req.args && type(req.args.include_dns) == 'bool' && !req.args.include_dns) ? false : true;
			let include_sockets = (req.args && type(req.args.include_sockets) == 'bool' && !req.args.include_sockets) ? false : true;
			let include_topology = (req.args && type(req.args.include_topology) == 'bool' && !req.args.include_topology) ? false : true;
			let include_conntrack = (req.args && type(req.args.include_conntrack) == 'bool' && !req.args.include_conntrack) ? false : true;
			let skip_history = (req.args && req.args.skip_history === true) ? true : false;
			if (S.last_snapshot_cache.data != null && S.last_snapshot_cache.ts > 0 &&
				(now_t - S.last_snapshot_cache.ts) >= 0 && (now_t - S.last_snapshot_cache.ts) < 600 &&
				(!include_dns || S.last_snapshot_cache.include_dns) &&
				(!include_sockets || S.last_snapshot_cache.include_sockets) &&
				(!include_topology || S.last_snapshot_cache.include_topology) &&
				(!include_conntrack || S.last_snapshot_cache.include_conntrack)) {
				let cached = {};
				let d = S.last_snapshot_cache.data;
				let d_keys = keys(d);
				for (let i = 0; i < length(d_keys); i++)
					cached[d_keys[i]] = d[d_keys[i]];
				let t_hit = now_ms();
				let orig_perf = (d.perf && type(d.perf) == 'object') ? d.perf : {};
				cached.perf = {
					total_ms: (t_hit >= t_snap0) ? (t_hit - t_snap0) : 0,
					cached: true,
					lightweight_topology: orig_perf.lightweight_topology ? true : false,
					stages: orig_perf.stages || {}
				};
				cached.schema_version = SCHEMA_VERSION;
				return cached;
			}
			let dt_sec = (S.prev_ts_ms > 0) ? ((now_t - S.prev_ts_ms) / 1000.0) : 0;
			S.prev_ts_ms = now_t;

			let t_stage = t_snap0;
			let router_info = get_router_info();
			if (include_dns)
				parse_dns_logs();
			let t_after_router = now_ms();
			let router_info_ms = (t_after_router >= t_stage) ? (t_after_router - t_stage) : 0;
			t_stage = t_after_router;

			let meta = get_router_net_meta();
			meta.wg_by_dev = get_wg_dump_cached();
			meta.wg_meta = get_wg_meta_cached();
			let iface_deltas = {};
			let had_prev_ifaces = (length(keys(S.prev_ifaces)) > 0);
			let ifaces = get_interfaces(dt_sec, meta.dev_meta, meta.gateways, iface_deltas, meta.wg_by_dev);
			let iface_kind_by_dev = {};
			let err_delta_total = 0;
			let hw_err_delta_total = 0;
			let drop_delta_total = 0;
			let wan_iface_rx_bps = 0;
			let wan_iface_tx_bps = 0;
			let wan_iface_devs = [];
			let vpn_uplink_iface_rx_bps = 0;
			let vpn_uplink_iface_tx_bps = 0;
			let vpn_uplink_devs = [];
			let missing_iface_stats_devs = [];
			for (let i = 0; i < length(ifaces); i++) {
				let ifc = ifaces[i];
				iface_kind_by_dev[ifc.name] = ifc.kind;
				err_delta_total += ifc.err_delta || 0;
				if (!ifc.is_bridge)
					hw_err_delta_total += ifc.hw_err_delta || 0;
				drop_delta_total += ifc.drop_delta || 0;
				if (!ifc.has_sys_stats && ifc.kind != 'loopback' && (ifc.state == 'up' || ifc.carrier == 1))
					push(missing_iface_stats_devs, ifc.name);
				if (ifc.role == 'wan') {
					wan_iface_rx_bps += ifc.rx_bps || 0;
					wan_iface_tx_bps += ifc.tx_bps || 0;
					push(wan_iface_devs, ifc.name);
				} else if (ifc.role == 'vpn_uplink') {
					vpn_uplink_iface_rx_bps += ifc.rx_bps || 0;
					vpn_uplink_iface_tx_bps += ifc.tx_bps || 0;
					push(vpn_uplink_devs, ifc.name);
				}
			}
			if (length(wan_iface_devs) == 0) {
				for (let i = 0; i < length(ifaces); i++) {
					let ifc = ifaces[i];
					if (ifc.kind == 'wan' && !ifc.is_bridge && !ifc.is_dsa_conduit) {
						wan_iface_rx_bps += ifc.rx_bps || 0;
						wan_iface_tx_bps += ifc.tx_bps || 0;
						push(wan_iface_devs, ifc.name);
					}
				}
			}

			let t_after_ifaces = now_ms();
			let meta_ifaces_ms = (t_after_ifaces >= t_stage) ? (t_after_ifaces - t_stage) : 0;
			t_stage = t_after_ifaces;

			let cinfo = get_clients(meta.ips, meta);
			let wifi_ap_by_dev = {};
			for (let i = 0; i < length(cinfo.wifi_aps || []); i++)
				wifi_ap_by_dev[cinfo.wifi_aps[i].dev] = cinfo.wifi_aps[i];
			for (let i = 0; i < length(ifaces); i++) {
				if (ifaces[i].kind == 'wifi_ap') {
					let wap = exists(wifi_ap_by_dev, ifaces[i].name) ? wifi_ap_by_dev[ifaces[i].name] : null;
					ifaces[i].phy = (wap && wap.phy) ? wap.phy : read_sysfs_phy(ifaces[i].name);
					ifaces[i].htmode = wap ? wap.htmode : null;
					ifaces[i].channel = wap ? wap.channel : 0;
					ifaces[i].center_channel = wap ? wap.center_channel : null;
					ifaces[i].txpower_dbm = wap ? wap.txpower_dbm : null;
					ifaces[i].channel_busy_pct = wap ? wap.channel_busy_pct : null;
					ifaces[i].noise_dbm = wap ? wap.noise_dbm : null;
					if (wap && wap.ssid) ifaces[i].ssid = wap.ssid;
					if (wap && wap.band) ifaces[i].band = wap.band;
					if (wap && wap.freq) ifaces[i].freq = wap.freq;
				}
			}
			let clients_by_ip = cinfo.clients;
			let t_after_clients = now_ms();
			let clients_ms = (t_after_clients >= t_stage) ? (t_after_clients - t_stage) : 0;
			t_stage = t_after_clients;

			let listen_ports = scan_listening_ports();
			let proxy_info = detect_proxy_meta_cached(null, listen_ports);
			let clash_info = probe_clash_api(proxy_info, listen_ports);
			let cstatus = build_clash_status(proxy_info);
			router_info.clash_status = cstatus;
			if (router_info.diagnostics)
				router_info.diagnostics.clash_status = cstatus;
			let p_cfg = read_observatory_proxy_settings();
			let sockets = include_sockets ? get_local_sockets() : [];
			let proxy_sockets = get_proxy_socket_5tuples(proxy_info.pids, sockets);
			let t_after_proxy = now_ms();
			let proxy_clash_ms = (t_after_proxy >= t_stage) ? (t_after_proxy - t_stage) : 0;
			t_stage = t_after_proxy;

			let ct_res = include_conntrack
				? parse_conntrack(dt_sec, now_t, clients_by_ip, meta, cinfo.wifi_by_mac, cinfo.fdb_by_mac, iface_kind_by_dev, router_info.dns_log_enabled, proxy_info, clash_info, proxy_sockets)
				: { connections: [], summary: {}, hist_clients: {}, hist_domains: {}, ct_rx_delta: 0, ct_tx_delta: 0 };
			let t_after_ct = now_ms();
			let conntrack_ms = (t_after_ct >= t_stage) ? (t_after_ct - t_stage) : 0;
			t_stage = t_after_ct;

			let dns_res = build_dns_payload(clients_by_ip, include_dns, meta.ips, proxy_info, clash_info, ct_res);
			let t_after_dns = now_ms();
			let dns_ms = (t_after_dns >= t_stage) ? (t_after_dns - t_stage) : 0;
			t_stage = t_after_dns;

			let uplink_health = build_uplink_health(ifaces, meta);
			let t_after_uplink = now_ms();
			let uplink_health_ms = (t_after_uplink >= t_stage) ? (t_after_uplink - t_stage) : 0;
			t_stage = t_after_uplink;

			let hpath = router_info.history_path || get_history_path();
			if (!skip_history) {
				ensure_history_loaded(hpath);
				if (dt_sec > 0.05) {
					let hist_uplinks = {};
					let wan_rx_d = 0;
					let wan_tx_d = 0;
					let vpn_rx_d = 0;
					let vpn_tx_d = 0;
					let d_devs = keys(iface_deltas);
					for (let i = 0; i < length(d_devs); i++) {
						let dn = d_devs[i];
						let dd = iface_deltas[dn];
						if (dd.kind == 'wan' || (dd.kind == 'vpn' && dd.role != 'vpn_server')) {
							hist_uplinks[dn] = dd;
							if (dd.kind == 'wan') {
								wan_rx_d += dd.rx;
								wan_tx_d += dd.tx;
							} else {
								vpn_rx_d += dd.rx;
								vpn_tx_d += dd.tx;
							}
						}
					}
					let tot_rx_d = (wan_rx_d > 0 || wan_tx_d > 0) ? wan_rx_d
						: ((vpn_rx_d > 0 || vpn_tx_d > 0) ? vpn_rx_d : (ct_res.ct_rx_delta || 0));
					let tot_tx_d = (wan_rx_d > 0 || wan_tx_d > 0) ? wan_tx_d
						: ((vpn_rx_d > 0 || vpn_tx_d > 0) ? vpn_tx_d : (ct_res.ct_tx_delta || 0));
					record_history_deltas(time(), tot_rx_d, tot_tx_d, ct_res.hist_clients || {}, hist_uplinks, ct_res.hist_domains || {});
				}
			}
			let hmetrics = get_history_metrics(hpath);

			let client_list = values(clients_by_ip);
			sort(client_list, function(a, b) {
				let sa = a.rx_bps + a.tx_bps;
				let sb = b.rx_bps + b.tx_bps;
				if (sb != sa) return sb - sa;
				return (b.rx_bytes + b.tx_bytes) - (a.rx_bytes + a.tx_bytes);
			});
			let t_after_hist = now_ms();
			let history_ms = (t_after_hist >= t_stage) ? (t_after_hist - t_stage) : 0;
			t_stage = t_after_hist;

			let topo = null;
			if (include_topology) {
				topo = build_topology_payload(router_info, meta, ifaces, client_list, cinfo, ct_res, proxy_info, clash_info);
			} else {
				let min_dsa = [];
				for (let i = 0; i < length(ifaces); i++) {
					if (ifaces[i].is_dsa_conduit)
						push(min_dsa, { dev: ifaces[i].name, slaves: ifaces[i].slaves || [] });
				}
				let min_waps = [];
				let raw_waps = cinfo.wifi_aps || [];
				for (let i = 0; i < length(raw_waps); i++) {
					let ap = raw_waps[i];
					push(min_waps, {
						dev: ap.dev,
						ssid: ap.ssid || null,
						band: ap.band || null,
						freq: ap.freq || null,
						channel: ap.channel || 0,
						center_channel: ap.center_channel || null,
						htmode: ap.htmode || null,
						txpower_dbm: ap.txpower_dbm || null
					});
				}
				let pinfo = proxy_info || {};
				let c_api = clash_info || {};
				topo = {
					hostname: router_info.hostname,
					default_wan_dev: meta.default_wan_dev || '',
					dsa_conduits: min_dsa,
					wifi_aps: min_waps,
					lightweight: true,
					proxy: {
						detected: (pinfo.detected || c_api.reachable) ? true : false,
						name: pinfo.name || (c_api.reachable ? 'clash-api' : ''),
						engine: pinfo.engine || null,
						package: pinfo.package || null,
						clash_api_reachable: c_api.reachable ? true : false,
						dns_upstream: pinfo.dns_upstream || null,
						fakeip_cidr: pinfo.fakeip_cidr || '198.18.0.0/15'
					}
				};
			}
			let t_after_topo = now_ms();
			let topology_ms = (t_after_topo >= t_stage) ? (t_after_topo - t_stage) : 0;
			t_stage = t_after_topo;

			let summary = ct_res.summary;
			let kernel_net = read_kernel_net_health();
			record_state_incidents(uplink_health, cstatus, kernel_net);
			let t_after_incidents = now_ms();
			let incidents_ms = (t_after_incidents >= t_stage) ? (t_after_incidents - t_stage) : 0;
			summary.client_count = length(client_list);
			summary.socket_count = length(sockets);
			summary.dns_queries_total = dns_res.stats.total;
			summary.dns_cached = dns_res.stats.cached;
			summary.dns_blocked = dns_res.stats.blocked;
			summary.ip_dns_map_size = dns_res.stats.ip_map_size;
			summary.err_delta_total = err_delta_total;
			summary.hw_err_delta_total = hw_err_delta_total;
			summary.drop_delta_total = drop_delta_total;
			summary.wan_iface_rx_bps = wan_iface_rx_bps;
			summary.wan_iface_tx_bps = wan_iface_tx_bps;
			summary.wan_iface_devs = wan_iface_devs;
			summary.vpn_uplink_iface_rx_bps = vpn_uplink_iface_rx_bps;
			summary.vpn_uplink_iface_tx_bps = vpn_uplink_iface_tx_bps;
			summary.vpn_uplink_devs = vpn_uplink_devs;
			summary.service_tunnel_rx_bps = (summary.management_rx_bps || 0) + (summary.underlay_rx_bps || 0);
			summary.service_tunnel_tx_bps = (summary.management_tx_bps || 0) + (summary.underlay_tx_bps || 0);
			summary.missing_iface_stats_devs = missing_iface_stats_devs;
			summary.missing_iface_stats_count = length(missing_iface_stats_devs);
			summary.history_buckets_count = hmetrics.buckets_count;
			summary.history_storage_bytes = hmetrics.storage_bytes;
			let fw_drops = null;
			try {
				fw_drops = get_firewall_drop_totals();
			} catch (e) {
				fw_drops = null;
			}
			summary.fw_drops_packets = (fw_drops && fw_drops.drops_packets != null) ? fw_drops.drops_packets : 0;
			summary.fw_drops_bytes = (fw_drops && fw_drops.drops_bytes != null) ? fw_drops.drops_bytes : 0;

			if (dt_sec > 0.05 && had_prev_ifaces && (S.fast_prev_ts_ms == 0 || (now_t - S.fast_prev_ts_ms) > 3000))
				push_fast_ring_sample(now_t, router_info, ifaces);

			let t_snap1 = now_ms();
			let perf_obj = {
				total_ms: (t_snap1 >= t_snap0) ? (t_snap1 - t_snap0) : 0,
				cached: false,
				lightweight_topology: !include_topology,
				stages: {
					router_info_ms: router_info_ms,
					meta_ifaces_ms: meta_ifaces_ms,
					clients_ms: clients_ms,
					proxy_clash_ms: proxy_clash_ms,
					conntrack_ms: conntrack_ms,
					dns_ms: dns_ms,
					uplink_health_ms: uplink_health_ms,
					history_ms: history_ms,
					topology_ms: topology_ms,
					incidents_ms: incidents_ms
				}
			};
			let snap = {
				schema_version: SCHEMA_VERSION,
				timestamp_ms: now_t,
				router: router_info,
				diagnostics: router_info.diagnostics,
				config: {
					poll_ms: router_info.poll_ms,
					history_path: hpath,
					clash_api_url: p_cfg.clash_api_url,
					clash_secret_set: (p_cfg.clash_secret != ''),
					clash_monitor_enabled: p_cfg.clash_monitor_enabled,
					monitoring_enabled: p_cfg.monitoring_enabled,
					qos_engine: router_info.qos_engine,
					alerts_enabled: router_info.alerts_enabled,
					alert_syslog: router_info.alert_syslog,
					alert_webhook_url: router_info.alert_webhook_url,
					alert_wan_down: router_info.alert_wan_down,
					alert_new_client: router_info.alert_new_client,
					alert_doh_threshold: router_info.alert_doh_threshold,
					alert_rtt_ms: router_info.alert_rtt_ms,
					alert_ct_pct: router_info.alert_ct_pct
				},
				perf: perf_obj,
				summary: summary,
				kernel_net: kernel_net,
				state_incidents: S.incident_events,
				interfaces: ifaces,
				uplink_health: uplink_health,
				clients: client_list,
				connections: ct_res.connections,
				local_sockets: sockets,
				dns_queries: dns_res.queries,
				top_domains: dns_res.top_domains,
				dns_stats: dns_res.stats,
				topology: topo
			};
			if (include_conntrack)
				S.last_snapshot_cache = { ts: now_t, include_dns: include_dns, include_sockets: include_sockets, include_topology: include_topology, include_conntrack: true, data: snap };
			return snap;
		}
	},

	setConfig: {
		args: {
			enable_dns_log: true,
			enable_acct: true,
			poll_ms: 2000,
			history_path: '',
			disable_flow_offloading: false,
			clash_api_url: '',
			clash_secret: '',
			clear_clash_secret: false,
			qos_engine: '',
			alerts_enabled: true,
			alert_syslog: true,
			alert_webhook_url: '',
			alert_wan_down: true,
			alert_new_client: true,
			alert_doh_threshold: 5,
			alert_rtt_ms: 150,
			alert_ct_pct: 80,
			clash_monitor_enabled: true
		},
		call: function(req) {
			let msgs = [];
			let args = req.args || {};

			let has_hp = exists(args, 'history_path') && args.history_path != null && args.history_path != '';
			let new_hp = '';
			if (has_hp) {
				if (type(args.history_path) != 'string') {
					return {
						ok: false,
						message: 'Invalid history_path type',
						status: get_router_info(null, true)
					};
				}
				new_hp = trim(args.history_path);
				if (new_hp == '')
					new_hp = DEFAULT_HISTORY_PATH;
				if (!validate_history_path(new_hp)) {
					return {
						ok: false,
						message: 'Invalid history_path: must start with /tmp/, /etc/, /mnt/, or /overlay/ without .. or special characters',
						status: get_router_info(null, true)
					};
				}
			}

			let has_cu = exists(args, 'clash_api_url') && args.clash_api_url != null;
			let norm_cu = '';
			if (has_cu) {
				if (type(args.clash_api_url) != 'string') {
					return {
						ok: false,
						message: 'Invalid clash_api_url type',
						status: get_router_info(null, true)
					};
				}
				let raw_cu = trim(args.clash_api_url);
				if (match(raw_cu, /[\r\n]/) != null) {
					return {
						ok: false,
						message: 'Invalid clash_api_url characters',
						status: get_router_info(null, true)
					};
				}
				if (raw_cu != '') {
					norm_cu = normalize_clash_url(raw_cu);
					if (norm_cu == '' || match(norm_cu, /^https?:\/\/[^ \t\r\n]+$/) == null) {
						return {
							ok: false,
							message: 'Invalid clash_api_url: expected host:port or http(s)://host:port',
							status: get_router_info(null, true)
						};
					}
				}
			}

			let clear_cs = (exists(args, 'clear_clash_secret') && args.clear_clash_secret === true);
			let has_cs = exists(args, 'clash_secret') && args.clash_secret != null;
			let raw_cs = '';
			if (has_cs) {
				if (type(args.clash_secret) != 'string') {
					return {
						ok: false,
						message: 'Invalid clash_secret type',
						status: get_router_info(null, true)
					};
				}
				if (match(args.clash_secret, /[\r\n]/) != null) {
					return {
						ok: false,
						message: 'Invalid clash_secret characters',
						status: get_router_info(null, true)
					};
				}
				raw_cs = trim(args.clash_secret);
			}
			let update_cs = (has_cs && raw_cs != '') || clear_cs;
			let has_cm = exists(args, 'clash_monitor_enabled') && args.clash_monitor_enabled != null;

			let has_qe = exists(args, 'qos_engine') && args.qos_engine != null && trim('' + args.qos_engine) != '';
			let new_qe = '';
			if (has_qe) {
				if (type(args.qos_engine) != 'string') {
					return {
						ok: false,
						message: 'Invalid qos_engine type',
						status: get_router_info(null, true)
					};
				}
				new_qe = lc(trim(args.qos_engine));
				if (new_qe != 'auto' && new_qe != 'tc' && new_qe != 'nft') {
					return {
						ok: false,
						message: 'Invalid qos_engine: expected auto, tc, or nft',
						status: get_router_info(null, true)
					};
				}
			}

			let has_wh = exists(args, 'alert_webhook_url') && args.alert_webhook_url != null;
			let raw_wh = '';
			if (has_wh) {
				if (type(args.alert_webhook_url) != 'string') {
					return {
						ok: false,
						message: 'Invalid alert_webhook_url type',
						status: get_router_info(null, true)
					};
				}
				if (match(args.alert_webhook_url, /[\r\n]/) != null) {
					return {
						ok: false,
						message: 'Invalid alert_webhook_url characters',
						status: get_router_info(null, true)
					};
				}
				raw_wh = trim(args.alert_webhook_url);
				if (raw_wh != '' && match(raw_wh, /^https?:\/\/[^ \t\r\n]+$/) == null) {
					return {
						ok: false,
						message: 'Invalid alert_webhook_url: must start with http:// or https://',
						status: get_router_info(null, true)
					};
				}
				if (raw_wh != '' && is_ssrf_blocked_url(raw_wh)) {
					return {
						ok: false,
						message: 'Invalid alert_webhook_url: loopback and link-local hosts are not allowed',
						status: get_router_info(null, true)
					};
				}
			}

			let daemon_cfg_changed = false;
			let qos_changed = false;

			if (exists(args, 'enable_acct') && type(args.enable_acct) == 'bool') {
				let target = args.enable_acct ? '1\n' : '0\n';
				fs.writefile(CONTRACK_ACCT_PATH, target);
				push(msgs, 'nf_conntrack_acct=' + (args.enable_acct ? '1' : '0'));
			}
			if (exists(args, 'enable_dns_log') && type(args.enable_dns_log) == 'bool') {
				let prev_dns_enabled = is_dns_logging_enabled();
				let dirs = get_active_dnsmasq_conf_dirs(true);
				let dhcp_cur = uci.cursor();
				let secs = [];
				let uci_missing_logq = false;
				let uci_has_logq = false;
				dhcp_cur.foreach('dhcp', 'dnsmasq', function(s) {
					if (s['.name']) {
						push(secs, s['.name']);
						let lq = s.logqueries;
						if (lq == '1' || lq == 1 || lq == true || lq == 'extra')
							uci_has_logq = true;
						else
							uci_missing_logq = true;
					}
				});
				let dropin_missing = false;
				let dropin_present = fs.access(DNSMASQ_CONF_PATH, 'r');
				for (let i = 0; i < length(dirs); i++) {
					let fp = dirs[i] + '/observatory_dns.conf';
					if (fs.access(fp, 'r'))
						dropin_present = true;
					else
						dropin_missing = true;
				}
				let explicit_dns_only = !(exists(args, 'enable_acct') && type(args.enable_acct) == 'bool') &&
					!(exists(args, 'poll_ms') && args.poll_ms != null);

				if (args.enable_dns_log) {
					let need_apply = (!prev_dns_enabled) || dropin_missing || uci_missing_logq || explicit_dns_only;
					if (need_apply) {
						for (let i = 0; i < length(dirs); i++) {
							let d = dirs[i];
							let st = fs.stat(d);
							if (!st || st.type != 'directory')
								fs.mkdir(d);
							fs.writefile(d + '/observatory_dns.conf', 'log-queries=extra\n');
						}
						for (let i = 0; i < length(secs); i++)
							dhcp_cur.set('dhcp', secs[i], 'logqueries', '1');
						if (length(secs) > 0)
							dhcp_cur.commit('dhcp');
						if (length(S.dns_history) == 0)
							S.last_dns_watermark = '';
						S.cached_dns_log_ts = 0;
						system(['/etc/init.d/dnsmasq', 'restart']);
						push(msgs, 'dnsmasq log-queries=extra enabled');
					} else {
						push(msgs, 'dnsmasq log-queries=extra already active');
					}
				} else {
					let need_disable = prev_dns_enabled || dropin_present || uci_has_logq || explicit_dns_only;
					if (need_disable) {
						if (fs.access(DNSMASQ_CONF_PATH, 'r'))
							fs.unlink(DNSMASQ_CONF_PATH);
						for (let i = 0; i < length(dirs); i++) {
							let fp = dirs[i] + '/observatory_dns.conf';
							if (fs.access(fp, 'r'))
								fs.unlink(fp);
						}
						for (let i = 0; i < length(secs); i++)
							dhcp_cur.delete('dhcp', secs[i], 'logqueries');
						if (length(secs) > 0)
							dhcp_cur.commit('dhcp');
						S.cached_dns_log_ts = 0;
						system(['/etc/init.d/dnsmasq', 'restart']);
						push(msgs, 'dnsmasq log-queries=extra disabled');
					}
				}
			}
			if (exists(args, 'poll_ms') && args.poll_ms != null) {
				let pms = int(args.poll_ms || 2000);
				if (pms < 250) pms = 250;
				if (pms > 30000) pms = 30000;
				ensure_uci_file();
				let cur = uci.cursor();
				if (!cur.load('observatory'))
					return { ok: false, message: 'Failed to load UCI config: ' + uci_err_msg(cur) };
				if (!cur.get('observatory', 'settings'))
					cur.set('observatory', 'settings', 'global');
				let prev_pms = '' + (cur.get('observatory', 'settings', 'poll_ms') || '');
				if (prev_pms != ('' + pms))
					daemon_cfg_changed = true;
				cur.set('observatory', 'settings', 'poll_ms', '' + pms);
				if (!cur.save('observatory') || !cur.commit('observatory'))
					return { ok: false, message: 'Failed to commit poll_ms: ' + uci_err_msg(cur) };
				push(msgs, 'poll_ms=' + pms);
			}
			if (exists(args, 'disable_flow_offloading') && type(args.disable_flow_offloading) == 'bool' && args.disable_flow_offloading) {
				let fw_cur = uci.cursor();
				if (!fw_cur.load('firewall'))
					return { ok: false, message: 'Failed to load firewall UCI config: ' + uci_err_msg(fw_cur) };
				let def_sec = null;
				fw_cur.foreach('firewall', 'defaults', function(s) {
					if (!def_sec && s['.name']) def_sec = s['.name'];
				});
				if (def_sec) {
					fw_cur.set('firewall', def_sec, 'flow_offloading', '0');
					fw_cur.set('firewall', def_sec, 'flow_offloading_hw', '0');
					if (!fw_cur.save('firewall') || !fw_cur.commit('firewall'))
						return { ok: false, message: 'Failed to commit firewall defaults: ' + uci_err_msg(fw_cur) };
				}
				if (fs.access('/etc/init.d/firewall', 'x'))
					system(['/etc/init.d/firewall', 'reload']);
				invoke_qos('apply');
				push(msgs, 'flow_offloading=0');
			}
			if (has_hp) {
				let old_hp = get_history_path();
				ensure_history_loaded(old_hp);
				ensure_uci_file();
				let cur = uci.cursor();
				if (!cur.load('observatory'))
					return { ok: false, message: 'Failed to load UCI config: ' + uci_err_msg(cur) };
				if (!cur.get('observatory', 'settings'))
					cur.set('observatory', 'settings', 'global');
				cur.set('observatory', 'settings', 'history_path', new_hp);
				cur.foreach('observatory', 'main', function(s) {
					if (s['.name'])
						cur.set('observatory', s['.name'], 'history_path', new_hp);
				});
				if (!cur.save('observatory') || !cur.commit('observatory'))
					return { ok: false, message: 'Failed to commit history_path: ' + uci_err_msg(cur) };
				if (new_hp != old_hp) {
					daemon_cfg_changed = true;
					let has_mem = (length(S.history_state.series_5m) + length(S.history_state.series_1h) + length(S.history_state.series_1d)) > 0;
					if (!has_mem && fs.access(new_hp, 'r')) {
						S.history_loaded = false;
						ensure_history_loaded(new_hp);
					} else {
						S.history_loaded_path = new_hp;
						S.history_dirty = true;
						flush_history(new_hp, true);
					}
				}
				push(msgs, 'history_path=' + new_hp);
			}

			let has_ae = exists(args, 'alerts_enabled') && args.alerts_enabled != null;
			let has_asys = exists(args, 'alert_syslog') && args.alert_syslog != null;
			let has_awd = exists(args, 'alert_wan_down') && args.alert_wan_down != null;
			let has_anc = exists(args, 'alert_new_client') && args.alert_new_client != null;
			let has_adoh = exists(args, 'alert_doh_threshold') && args.alert_doh_threshold != null;
			let has_artt = exists(args, 'alert_rtt_ms') && args.alert_rtt_ms != null;
			let has_act = exists(args, 'alert_ct_pct') && args.alert_ct_pct != null;

			if (has_qe || has_ae || has_asys || has_wh || has_awd || has_anc || has_adoh || has_artt || has_act) {
				ensure_uci_file();
				let q_cur = uci.cursor();
				if (!q_cur.load('observatory'))
					return { ok: false, message: 'Failed to load UCI config: ' + uci_err_msg(q_cur) };
				if (!q_cur.get('observatory', 'settings'))
					q_cur.set('observatory', 'settings', 'global');

				let set_tracked = function(opt, new_val, is_alert) {
					let prev = '' + (q_cur.get('observatory', 'settings', opt) || '');
					if (prev != ('' + new_val)) {
						if (is_alert)
							daemon_cfg_changed = true;
						else
							qos_changed = true;
					}
					q_cur.set('observatory', 'settings', opt, '' + new_val);
				};

				if (has_qe) {
					set_tracked('qos_engine', new_qe, false);
					qos_changed = true;
					push(msgs, 'qos_engine=' + new_qe);
				}
				if (has_ae) {
					let v = parse_bool_arg(args.alerts_enabled) ? '1' : '0';
					set_tracked('alerts_enabled', v, true);
					push(msgs, 'alerts_enabled=' + v);
				}
				if (has_asys) {
					let v = parse_bool_arg(args.alert_syslog) ? '1' : '0';
					set_tracked('alert_syslog', v, true);
					push(msgs, 'alert_syslog=' + v);
				}
				if (has_wh) {
					let prev_wh = '' + (q_cur.get('observatory', 'settings', 'alert_webhook_url') || '');
					if (prev_wh != raw_wh)
						daemon_cfg_changed = true;
					if (raw_wh != '') {
						q_cur.set('observatory', 'settings', 'alert_webhook_url', raw_wh);
						push(msgs, 'alert_webhook_url=updated');
					} else {
						q_cur.delete('observatory', 'settings', 'alert_webhook_url');
						push(msgs, 'alert_webhook_url=cleared');
					}
				}
				if (has_awd) {
					let v = parse_bool_arg(args.alert_wan_down) ? '1' : '0';
					set_tracked('alert_wan_down', v, true);
				}
				if (has_anc) {
					let v = parse_bool_arg(args.alert_new_client) ? '1' : '0';
					set_tracked('alert_new_client', v, true);
				}
				if (has_adoh) {
					let dv = int(args.alert_doh_threshold || 5);
					if (dv < 1) dv = 1;
					if (dv > 10000) dv = 10000;
					set_tracked('alert_doh_threshold', '' + dv, true);
				}
				if (has_artt) {
					let rv = int(args.alert_rtt_ms || 150);
					if (rv < 10) rv = 10;
					if (rv > 60000) rv = 60000;
					set_tracked('alert_rtt_ms', '' + rv, true);
				}
				if (has_act) {
					let cv = int(args.alert_ct_pct || 80);
					if (cv < 10) cv = 10;
					if (cv > 99) cv = 99;
					set_tracked('alert_ct_pct', '' + cv, true);
				}

				if (!q_cur.save('observatory') || !q_cur.commit('observatory'))
					return { ok: false, message: 'Failed to commit QoS/Alert settings: ' + uci_err_msg(q_cur) };
			}

			let qos_out = null;
			if (qos_changed) {
				qos_out = invoke_qos('apply');
			}

			let proxy_changed = false;
			if (has_cu || update_cs || has_cm) {
				ensure_uci_file();
				let p_cur = uci.cursor();
				if (!p_cur.load('observatory'))
					return { ok: false, message: 'Failed to load UCI config: ' + uci_err_msg(p_cur) };
				if (!p_cur.get('observatory', 'settings'))
					p_cur.set('observatory', 'settings', 'global');
				if (has_cu) {
					if (norm_cu != '') {
						p_cur.set('observatory', 'settings', 'clash_api_url', norm_cu);
						push(msgs, 'clash_api_url=' + norm_cu);
					} else {
						p_cur.delete('observatory', 'settings', 'clash_api_url');
						push(msgs, 'clash_api_url=auto');
					}
					daemon_cfg_changed = true;
					proxy_changed = true;
				}
				if (update_cs) {
					if (clear_cs) {
						p_cur.delete('observatory', 'settings', 'clash_secret');
						push(msgs, 'clash_secret=cleared');
					} else if (raw_cs != '') {
						p_cur.set('observatory', 'settings', 'clash_secret', raw_cs);
						push(msgs, 'clash_secret=updated');
					}
					daemon_cfg_changed = true;
					proxy_changed = true;
				}
				if (has_cm) {
					let cm = parse_bool_arg(args.clash_monitor_enabled) ? '1' : '0';
					let prev_cm = p_cur.get('observatory', 'settings', 'clash_monitor_enabled');
					let prev_effective_cm = (prev_cm == null) ? '1' : ('' + prev_cm);
					if (prev_effective_cm != cm)
						daemon_cfg_changed = true;
					p_cur.set('observatory', 'settings', 'clash_monitor_enabled', cm);
					proxy_changed = true;
					push(msgs, 'clash_monitor_enabled=' + cm);
				}
				if (!p_cur.save('observatory') || !p_cur.commit('observatory'))
					return { ok: false, message: 'Failed to commit proxy settings: ' + uci_err_msg(p_cur) };
			}

			if (daemon_cfg_changed && fs.access('/etc/init.d/observatory_d', 'x')) {
				if (system(['/etc/init.d/observatory_d', 'running']) == 0) {
					system(['/etc/init.d/observatory_d', 'reload']);
					push(msgs, 'observatory_d reloaded');
				}
			}

			let ret_pinfo = null;
			let live_proxy_cfg = read_observatory_proxy_settings();
			if (proxy_changed) {
				S.proxy_meta_cache = { ts: 0, data: null };
				S.clash_api_cache = { ts_ms: 0, data: null, version: null };
				S.clash_probe_result_cache = { ts_ms: 0, data: null };
				S.clash_working_url = null;
				S.clash_backoff_until_ms = 0;
				S.clash_prev_conns = {};
				S.clash_prev_ts_ms = 0;
				S.clash_prev_totals = null;
				S.clash_last_full = null;
				S.clash_probe_status_cache = {
					ts: 0,
					api_url: null,
					ui_url: null,
					reachable: false,
					auth_ok: null,
					error: null
				};
				let lr = scan_listening_ports();
				ret_pinfo = detect_proxy_meta_cached(null, lr);
				if (live_proxy_cfg.monitoring_enabled)
					probe_clash_api(ret_pinfo, lr, null, true);
			}
			S.last_snapshot_cache.ts = 0;
			let p_cfg_out = live_proxy_cfg;
			let st_out = merge_qos_into_status(get_router_info(ret_pinfo, true), qos_out || invoke_qos('status'));
			return {
				ok: true,
				schema_version: SCHEMA_VERSION,
				message: join('; ', msgs),
				status: st_out,
				limits: qos_out,
				config: {
					clash_api_url: p_cfg_out.clash_api_url,
					clash_secret_set: (p_cfg_out.clash_secret != ''),
					clash_monitor_enabled: p_cfg_out.clash_monitor_enabled,
					monitoring_enabled: p_cfg_out.monitoring_enabled,
					qos_engine: st_out.qos_engine,
					alerts_enabled: st_out.alerts_enabled,
					alert_syslog: st_out.alert_syslog,
					alert_webhook_url: st_out.alert_webhook_url,
					alert_wan_down: st_out.alert_wan_down,
					alert_new_client: st_out.alert_new_client,
					alert_doh_threshold: st_out.alert_doh_threshold,
					alert_rtt_ms: st_out.alert_rtt_ms,
					alert_ct_pct: st_out.alert_ct_pct
				}
			};
		}
	},

	getHistory: {
		args: {
			range: '1h'
		},
		call: function(req) {
			let args = req.args || {};
			let res = build_history_response(args.range);
			if (type(res) == 'object') {
				res.schema_version = SCHEMA_VERSION;
				if (!res.storage)
					res.storage = 'ucode_json';
			}
			return res;
		}
	},

	clearHistory: {
		call: function() {
			let path = get_history_path();
			S.history_state = empty_history_state();
			S.history_loaded = true;
			S.history_loaded_path = path;
			S.history_dirty = false;
			S.last_history_flush_ts = 0;
			if (fs.access(path, 'r'))
				fs.unlink(path);
			let tmp_path = path + '.tmp';
			if (fs.access(tmp_path, 'r'))
				fs.unlink(tmp_path);
			return {
				ok: true,
				history_path: path,
				storage_bytes: 0,
				message: 'Traffic history cleared'
			};
		}
	},

	killConnection: {
		args: {
			proto: '',
			src: '',
			sport: 0,
			dst: '',
			dport: 0
		},
		call: function(req) {
			let a = req.args || {};
			let proto = lc('' + (a.proto || ''));
			let src = '' + (a.src || '');
			let dst = '' + (a.dst || '');
			let sport = int(a.sport || 0);
			let dport = int(a.dport || 0);

			if (proto != 'tcp' && proto != 'udp' && proto != 'icmp')
				return { ok: false, message: 'Unsupported protocol: ' + proto };
			if (!is_valid_ip(src) || !is_valid_ip(dst))
				return { ok: false, message: 'Invalid source or destination IP' };
			if (sport < 0 || sport > 65535 || dport < 0 || dport > 65535)
				return { ok: false, message: 'Invalid port range' };

			let conntrack_ok = false;
			let ss_ok = false;
			let clash_ok = false;
			let notes = [];

			let ct_bin = find_bin(['/usr/sbin/conntrack', '/sbin/conntrack', '/usr/bin/conntrack', '/bin/conntrack', '/opt/sbin/conntrack', '/opt/bin/conntrack']);
			if (ct_bin) {
				let argv = [ct_bin, '-D', '-p', proto, '-s', src, '-d', dst];
				if (proto == 'tcp' || proto == 'udp') {
					if (sport > 0) { push(argv, '--sport'); push(argv, '' + sport); }
					if (dport > 0) { push(argv, '--dport'); push(argv, '' + dport); }
				}
				let rc = system(argv);
				if (rc == 0) {
					conntrack_ok = true;
					push(notes, 'conntrack');
				}
			}

			if (!conntrack_ok) {
				let ss_bin = find_bin(['/usr/sbin/ss', '/sbin/ss', '/usr/bin/ss', '/bin/ss', '/opt/sbin/ss', '/opt/bin/ss']);
				if (ss_bin && proto == 'tcp' && src != '' && sport > 0 && dst != '' && dport > 0) {
					let rc = system([ss_bin, '-K', 'src', src, 'sport', '=', ':' + sport, 'dst', dst, 'dport', '=', ':' + dport]);
					if (rc == 0) {
						ss_ok = true;
						push(notes, 'ss -K');
					}
				}
			}

			if (S.clash_working_url && S.clash_last_full && type(S.clash_last_full.connections) == 'array') {
				let pinfo_k = S.proxy_meta_cache.data || detect_proxy_meta_cached();
				let sec_k = (pinfo_k && pinfo_k.clash_secret != null) ? ('' + pinfo_k.clash_secret) : '';
				let nsrc = normalize_ip(src);
				let ndst = normalize_ip(dst);
				let closed_clash = 0;
				let conns_k = S.clash_last_full.connections;
				for (let i = 0; i < length(conns_k); i++) {
					let c = conns_k[i];
					if (type(c) != 'object' || c.id == null)
						continue;
					let cid = trim('' + c.id);
					if (cid == '' || match(cid, /^[A-Za-z0-9._-]+$/) == null)
						continue;
					let c_net = lc(trim('' + (c.network || '')));
					if (c_net != '' && proto != '' && c_net != proto)
						continue;
					let csip = trim('' + (c.src_ip || ''));
					let ncsip = (csip != '' && is_valid_ip(csip)) ? normalize_ip(csip) : csip;
					if (ncsip != nsrc)
						continue;
					let cdip = trim('' + (c.dst_ip || ''));
					let ncdip = (cdip != '' && is_valid_ip(cdip)) ? normalize_ip(cdip) : cdip;
					let exact_ip_match = (ncdip == ndst && (sport <= 0 || int(c.src_port || 0) == sport) && (dport <= 0 || int(c.dst_port || 0) == dport));
					let tuple_port_match = (sport > 0 && dport > 0 && int(c.src_port || 0) == sport && int(c.dst_port || 0) == dport);
					if (exact_ip_match || tuple_port_match) {
						let resp = curl_clash_api(S.clash_working_url, sec_k, 'DELETE', '/connections/' + url_encode_component(cid), null, 1.5);
						if (resp.ok)
							closed_clash++;
					}
				}
				if (closed_clash > 0) {
					clash_ok = true;
					S.clash_api_cache.ts_ms = 0;
					push(notes, 'Clash API (' + closed_clash + ')');
				}
			}

			if (conntrack_ok || ss_ok || clash_ok)
				return { ok: true, message: 'Connection terminated via ' + join(' + ', notes) };

			return {
				ok: false,
				message: 'Unable to terminate flow: install "conntrack" (apk add conntrack) or ensure ss -K is supported'
			};
		}
	},

	clearDnsCache: {
		call: function() {
			S.dns_history = [];
			S.ip_dns_map = {};
			S.dns_pending_by_serial = {};
			S.cname_root_map = {};
			S.last_dns_watermark = '';
			S.static_hosts_seeded = false;
			S.dns_payload_cache = { ts: 0, data: null };
			return { ok: true, message: 'In-memory DNS monitor history cleared' };
		}
	},

	getLimits: {
		call: function() {
			let res = invoke_qos('status');
			if (type(res) == 'object')
				res.schema_version = SCHEMA_VERSION;
			return res;
		}
	},

	saveLimitRule: {
		args: {
			id: '',
			name: '',
			enabled: true,
			rule_type: 'speed',
			target: '',
			dl_kbps: 0,
			ul_kbps: 0,
			domains: '',
			ports: '',
			proto: 'tcpudp',
			block_doh: true,
			schedule_enabled: false,
			days: '',
			start_time: '',
			end_time: ''
		},
		call: function(req) {
			let a = req.args || {};
			let rtype = lc(trim('' + (a.rule_type || 'speed')));
			if (rtype != 'speed' && rtype != 'block_internet' && rtype != 'block_dns' &&
				rtype != 'block_domains' && rtype != 'block_ports' && rtype != 'block_doh')
				return { ok: false, message: 'Unsupported rule_type: ' + rtype };

			let target = trim('' + (a.target || ''));
			if (rtype == 'block_domains' && target == '')
				target = 'all';
			if (lc(target) == 'all' || target == '*')
				target = 'all';
			if (target != 'all' && !is_valid_ip(target) && !is_valid_cidr(target) && !is_valid_mac(target))
				return { ok: false, message: 'Target must be a valid IPv4/IPv6, CIDR, MAC, or all' };

			let dl = int(a.dl_kbps || 0);
			let ul = int(a.ul_kbps || 0);
			if (dl < 0 || ul < 0)
				return { ok: false, message: 'Speed limit cannot be negative' };
			if (rtype != 'speed') {
				dl = 0;
				ul = 0;
			}

			let dom_list = (rtype == 'block_domains') ? normalize_domains_list('' + (a.domains || '')) : [];
			if (rtype == 'block_domains' && length(dom_list) == 0)
				return { ok: false, message: 'Specify at least one valid domain to block' };
			let domains_str = join(',', dom_list);

			let port_list = (rtype == 'block_ports') ? normalize_ports_list('' + (a.ports || '')) : [];
			if (rtype == 'block_ports' && length(port_list) == 0)
				return { ok: false, message: 'Specify at least one valid port or range (1-65535)' };
			let ports_str = join(',', port_list);

			let proto = lc(trim('' + (a.proto || 'tcpudp')));
			if (proto != 'tcp' && proto != 'udp' && proto != 'tcpudp')
				proto = 'tcpudp';

			let use_doh = (exists(a, 'block_doh') && a.block_doh !== null) ? !!a.block_doh : true;

			let start_t = trim('' + (a.start_time || '22:00'));
			let end_t = trim('' + (a.end_time || '07:00'));
			if (!match(start_t, /^[0-9]{1,2}:[0-9]{2}$/) || !match(end_t, /^[0-9]{1,2}:[0-9]{2}$/))
				return { ok: false, message: 'Invalid time format (expected HH:MM)' };

			let days_raw = trim('' + (a.days || 'mon,tue,wed,thu,fri,sat,sun'));
			if (!match(days_raw, /^[a-zA-Z0-9,* ]+$/))
				days_raw = 'mon,tue,wed,thu,fri,sat,sun';

			ensure_uci_file();
			let cur = uci.cursor();
			if (!cur.load('observatory'))
				return { ok: false, message: 'Failed to load UCI config: ' + uci_err_msg(cur) };
			let sec_id = trim('' + (a.id || ''));
			if (sec_id != '' && match(sec_id, /^[a-zA-Z0-9_]+$/)) {
				let sec_type = cur.get('observatory', sec_id);
				if (sec_type && sec_type != 'limit_rule')
					return { ok: false, error: 'invalid_section_type', message: 'Section is not a limit_rule' };
				if (!sec_type)
					sec_id = cur.add('observatory', 'limit_rule');
			} else {
				sec_id = cur.add('observatory', 'limit_rule');
			}
			if (!sec_id)
				return { ok: false, message: 'Failed to allocate UCI limit_rule section: ' + uci_err_msg(cur) };

			let set_ok = true;
			if (!cur.set('observatory', sec_id, 'name', trim('' + (a.name || target)))) set_ok = false;
			if (!cur.set('observatory', sec_id, 'enabled', a.enabled ? '1' : '0')) set_ok = false;
			if (!cur.set('observatory', sec_id, 'rule_type', rtype)) set_ok = false;
			if (!cur.set('observatory', sec_id, 'target', target)) set_ok = false;
			if (!cur.set('observatory', sec_id, 'dl_kbps', '' + dl)) set_ok = false;
			if (!cur.set('observatory', sec_id, 'ul_kbps', '' + ul)) set_ok = false;
			if (!cur.set('observatory', sec_id, 'domains', domains_str)) set_ok = false;
			if (!cur.set('observatory', sec_id, 'ports', ports_str)) set_ok = false;
			if (!cur.set('observatory', sec_id, 'proto', proto)) set_ok = false;
			if (!cur.set('observatory', sec_id, 'block_doh', use_doh ? '1' : '0')) set_ok = false;
			if (!cur.set('observatory', sec_id, 'schedule_enabled', a.schedule_enabled ? '1' : '0')) set_ok = false;
			if (!cur.set('observatory', sec_id, 'days', lc(days_raw))) set_ok = false;
			if (!cur.set('observatory', sec_id, 'start_time', start_t)) set_ok = false;
			if (!cur.set('observatory', sec_id, 'end_time', end_t)) set_ok = false;
			if (!set_ok)
				return { ok: false, id: sec_id, message: 'Failed to set UCI options: ' + uci_err_msg(cur) };
			if (!cur.save('observatory'))
				return { ok: false, id: sec_id, message: 'Failed to save UCI config: ' + uci_err_msg(cur) };
			if (!cur.commit('observatory'))
				return { ok: false, id: sec_id, message: 'Failed to commit UCI config: ' + uci_err_msg(cur) };

			let vcur = uci.cursor();
			if (!vcur.load('observatory') || !vcur.get('observatory', sec_id))
				return { ok: false, id: sec_id, message: 'UCI persistence check failed after commit (section not found: ' + sec_id + ')' };

			S.per_dev_dom_rules_ts = 0;
			S.pushed_dom_set_ips = {};
			if (rtype == 'block_domains' && target != 'all' && a.enabled)
				seed_dom_cache_for_domains(dom_list);

			let qos = invoke_qos('apply');
			let found_in_qos = false;
			let qrules = (qos && type(qos.rules) == 'array') ? qos.rules : [];
			for (let i = 0; i < length(qrules); i++) {
				if (qrules[i] && qrules[i].id == sec_id) {
					found_in_qos = true;
					break;
				}
			}
			if (!found_in_qos) {
				return {
					ok: false,
					id: sec_id,
					message: (qos && qos.error) ? ('UCI saved, but QoS reload did not see rule ' + sec_id + ': ' + qos.error) : ('UCI saved, but QoS reload did not see rule ' + sec_id),
					limits: qos
				};
			}
			return {
				ok: qos.ok,
				id: sec_id,
				message: qos.ok ? 'Rule saved and QoS applied' : (qos.error || 'Saved, but failed to apply nft'),
				limits: qos
			};
		}
	},

	deleteLimitRule: {
		args: {
			id: ''
		},
		call: function(req) {
			let sec_id = trim('' + ((req.args && req.args.id) || ''));
			if (sec_id == '' || !match(sec_id, /^[a-zA-Z0-9_]+$/))
				return { ok: false, message: 'Invalid rule id' };
			ensure_uci_file();
			let cur = uci.cursor();
			if (!cur.load('observatory'))
				return { ok: false, message: 'Failed to load UCI config: ' + uci_err_msg(cur) };
			let sec_type = cur.get('observatory', sec_id);
			if (!sec_type)
				return { ok: false, message: 'Limit rule not found: ' + sec_id };
			if (sec_type != 'limit_rule')
				return { ok: false, error: 'invalid_section_type', message: 'Section is not a limit_rule' };
			cur.delete('observatory', sec_id);
			if (!cur.save('observatory') || !cur.commit('observatory'))
				return { ok: false, message: 'Failed to commit UCI deletion: ' + uci_err_msg(cur) };
			let vcur = uci.cursor();
			if (vcur.load('observatory') && vcur.get('observatory', sec_id))
				return { ok: false, message: 'UCI deletion check failed for rule ' + sec_id };
			S.per_dev_dom_rules_ts = 0;
			S.pushed_dom_set_ips = {};
			let qos = invoke_qos('apply');
			return {
				ok: qos ? (qos.ok ? true : false) : true,
				message: (qos && !qos.ok && qos.error) ? ('Rule deleted, but QoS apply reported: ' + qos.error) : 'Rule deleted',
				limits: qos
			};
		}
	},

	applyLimitsNow: {
		call: function() {
			S.per_dev_dom_rules_ts = 0;
			S.pushed_dom_set_ips = {};
			return invoke_qos('apply');
		}
	},

	getProxyData: {
		call: function() {
			return build_proxy_data();
		}
	},

	setProxyMode: {
		args: {
			mode: ''
		},
		call: function(req) {
			let a = req.args || {};
			let mode_raw = (a.mode != null) ? trim('' + a.mode) : '';
			let mode_lc = lc(mode_raw);
			if (mode_lc != 'rule' && mode_lc != 'global' && mode_lc != 'direct') {
				return {
					status: 'error',
					mode: mode_raw,
					message: 'Invalid mode: expected rule, global, or direct'
				};
			}
			let tgt = get_active_clash_target(true);
			if (!tgt.ok) {
				return {
					status: 'error',
					mode: mode_lc,
					message: tgt.error || 'Clash API is not reachable'
				};
			}
			let resp = curl_clash_api(tgt.api_url, tgt.secret, 'PATCH', '/configs', { mode: mode_lc }, 2.0);
			S.clash_api_cache.ts_ms = 0;
			return {
				status: resp.ok ? 'ok' : 'error',
				mode: mode_lc,
				message: resp.ok ? ('Proxy mode switched to ' + mode_lc) : (resp.error || 'Failed to switch proxy mode')
			};
		}
	},

	selectProxyNode: {
		args: {
			group: '',
			node: ''
		},
		call: function(req) {
			let a = req.args || {};
			let grp = (a.group != null) ? trim('' + a.group) : '';
			let node = (a.node != null) ? trim('' + a.node) : '';
			if (grp == '' || node == '') {
				return {
					status: 'error',
					group: grp,
					node: node,
					message: 'Both group and node are required'
				};
			}
			if (match(grp, /[\r\n]/) != null || match(node, /[\r\n]/) != null) {
				return {
					status: 'error',
					group: grp,
					node: node,
					message: 'Invalid control characters in group or node name'
				};
			}
			let tgt = get_active_clash_target(true);
			if (!tgt.ok) {
				return {
					status: 'error',
					group: grp,
					node: node,
					message: tgt.error || 'Clash API is not reachable'
				};
			}
			let path = '/proxies/' + url_encode_component(grp);
			let resp = curl_clash_api(tgt.api_url, tgt.secret, 'PUT', path, { name: node }, 2.0);
			S.clash_api_cache.ts_ms = 0;
			return {
				status: resp.ok ? 'ok' : 'error',
				group: grp,
				node: node,
				message: resp.ok ? (grp + ' -> ' + node) : (resp.error || 'Failed to select proxy node')
			};
		}
	},

	testProxyDelay: {
		args: {
			name: '',
			url: '',
			timeout: 0
		},
		call: function(req) {
			let a = req.args || {};
			let name = (a.name != null) ? trim('' + a.name) : '';
			if (name == '' || match(name, /[\r\n]/) != null) {
				return {
					status: 'error',
					name: name,
					delay: 0,
					message: 'Valid proxy/group name is required'
				};
			}
			let test_url = (a.url != null) ? trim('' + a.url) : '';
			if (test_url == '')
				test_url = 'https://www.gstatic.com/generate_204';
			if (match(test_url, /^https?:\/\/[^ \t\r\n]+$/) == null) {
				return {
					status: 'error',
					name: name,
					delay: 0,
					message: 'Invalid delay test URL'
				};
			}
			if (is_ssrf_blocked_url(test_url)) {
				return {
					status: 'error',
					name: name,
					delay: 0,
					message: 'Delay test URL cannot target loopback or link-local hosts'
				};
			}
			let tout = int(a.timeout || 3000);
			if (tout <= 0) tout = 3000;
			if (tout < 500) tout = 500;
			if (tout > 10000) tout = 10000;

			let tgt = get_active_clash_target(true);
			if (!tgt.ok) {
				return {
					status: 'error',
					name: name,
					delay: 0,
					message: tgt.error || 'Clash API is not reachable'
				};
			}
			let path = '/proxies/' + url_encode_component(name) + '/delay?url=' + url_encode_component(test_url) + '&timeout=' + tout;
			let curl_timeout = (tout / 1000.0) + 2.0;
			let resp = curl_clash_api(tgt.api_url, tgt.secret, 'GET', path, null, curl_timeout);
			let delay_ms = (resp.ok && type(resp.data) == 'object' && resp.data.delay != null) ? int(resp.data.delay || 0) : 0;
			return {
				status: (resp.ok && delay_ms > 0) ? 'ok' : 'error',
				name: name,
				delay: delay_ms,
				message: (resp.ok && delay_ms > 0) ? (delay_ms + ' ms') : (resp.error || 'Delay test timed out')
			};
		}
	},

	closeProxyConn: {
		args: {
			id: ''
		},
		call: function(req) {
			let a = req.args || {};
			let cid = (a.id != null) ? trim('' + a.id) : '';
			let is_all = (cid == '' || cid == 'all');
			if (!is_all && match(cid, /^[A-Za-z0-9._-]+$/) == null) {
				return {
					status: 'error',
					id: cid,
					message: 'Invalid connection ID'
				};
			}
			let tgt = get_active_clash_target(true);
			if (!tgt.ok) {
				return {
					status: 'error',
					id: is_all ? 'all' : cid,
					message: tgt.error || 'Clash API is not reachable'
				};
			}
			let path = is_all ? '/connections' : ('/connections/' + url_encode_component(cid));
			let resp = curl_clash_api(tgt.api_url, tgt.secret, 'DELETE', path, null, 2.0);
			S.clash_api_cache.ts_ms = 0;
			return {
				status: resp.ok ? 'ok' : 'error',
				id: is_all ? 'all' : cid,
				message: resp.ok ? (is_all ? 'All proxy connections closed' : ('Closed connection ' + cid)) : (resp.error || 'Failed to close proxy connection')
			};
		}
	},

	getProxyRules: {
		call: function() {
			return get_proxy_rules();
		}
	},

	testProxyDomain: {
		args: {
			target: '',
			qtype: 'A'
		},
		call: function(req) {
			let a = req.args || {};
			return test_proxy_domain(a.target, a.qtype);
		}
	},

	getProxyProviders: {
		call: function() {
			return get_proxy_providers();
		}
	},

	updateProxyProvider: {
		args: {
			kind: '',
			name: ''
		},
		call: function(req) {
			let a = req.args || {};
			return update_proxy_provider(a.kind, a.name);
		}
	},

	proxyMaintenance: {
		args: {
			action: ''
		},
		call: function(req) {
			let a = req.args || {};
			return proxy_maintenance(a.action);
		}
	},

	closeProxyConns: {
		args: {
			ids: []
		},
		call: function(req) {
			let a = req.args || {};
			return close_proxy_conns(a.ids);
		}
	},

	getProxyLogs: {
		args: {
			level: 'info',
			limit: 150
		},
		call: function(req) {
			let a = req.args || {};
			return get_proxy_logs(a.level, a.limit);
		}
	},

	runOutageTriage: {
		args: {
			force: false
		},
		call: function(req) {
			let a = req.args || {};
			return run_outage_triage(a.force ? true : false);
		}
	},

	getIncidents: {
		args: {
			force: false
		},
		call: function(req) {
			let a = req.args || {};
			let sys_logs = read_system_incidents(a.force ? true : false);
			return {
				ok: true,
				ts: time(),
				state_events: S.incident_events,
				syslog_events: sys_logs
			};
		}
	},

	getSystemPackages: {
		call: function() {
			return get_system_packages();
		}
	},

	installSystemPackages: {
		args: {
			packages: [],
			group: '',
			update_index: true
		},
		call: function(req) {
			let a = req.args || {};
			return install_system_packages(a.packages, a.group, a.update_index);
		}
	},

	removeSystemPackages: {
		args: {
			packages: []
		},
		call: function(req) {
			let a = req.args || {};
			return remove_system_packages(a.packages);
		}
	},

	getFirewallData: {
		call: function() {
			return get_firewall_data();
		}
	},

	toggleFirewallRule: {
		args: {
			id: '',
			enabled: true
		},
		call: function(req) {
			let a = req.args || {};
			return toggle_firewall_rule(a.id, a.enabled);
		}
	},

	saveFirewallZone: {
		args: {
			id: '',
			input: '',
			output: '',
			forward: '',
			masq: false,
			mtu_fix: false,
			forward_to: []
		},
		call: function(req) {
			let a = req.args || {};
			return save_firewall_zone(a.id, a);
		}
	},

	toggleFirewallForwarding: {
		args: {
			src: '',
			dest: '',
			enabled: true
		},
		call: function(req) {
			let a = req.args || {};
			return toggle_firewall_forwarding(a.src, a.dest, a.enabled);
		}
	},

	getVpnData: {
		call: function() {
			return get_vpn_data();
		}
	},

	vpnExportConf: {
		args: {
			name: ''
		},
		call: function(req) {
			let a = req.args || {};
			return vpn_export_conf(a.name);
		}
	},

	vpnParseConf: {
		args: {
			raw: ''
		},
		call: function(req) {
			let a = req.args || {};
			return vpn_parse_conf(a.raw);
		}
	},

	vpnGenKeypair: {
		args: {
			proto: 'wireguard'
		},
		call: function(req) {
			let a = req.args || {};
			return vpn_gen_keypair(a.proto);
		}
	},

	vpnTestInterface: {
		args: {
			name: '',
			url: ''
		},
		call: function(req) {
			let a = req.args || {};
			return vpn_test_interface(a.name, a.url);
		}
	},

	warpscoutStatus: {
		call: function() {
			return warpscout_status();
		}
	},

	vpnGetJobStatus: {
		args: {
			job_id: ''
		},
		call: function(req) {
			let a = req.args || {};
			return vpn_get_job_status(a.job_id);
		}
	},

	warpscoutGenerateConf: {
		args: {
			params: {},
			format: '',
			proto: '',
			endpoint: '',
			outer_endpoint: '',
			outer_proto: '',
			inner_proto: '',
			ipv6: false,
			mtu: 0,
			dns: '',
			no_dns: false,
			table_off: false,
			awg: {},
			awg31: {},
			masque_sni: ''
		},
		call: function(req) {
			let a = req.args || {};
			let p = (type(a.params) == 'object' && length(keys(a.params)) > 0) ? a.params : a;
			return warpscout_generate_conf(p);
		}
	},

	vpnSaveInterface: {
		args: {
			iface: {}
		},
		call: function(req) {
			let a = req.args || {};
			let obj = (type(a.iface) == 'object') ? a.iface : a;
			return vpn_save_interface(obj);
		}
	},

	vpnDeleteInterface: {
		args: {
			name: '',
			remove_fw_rules: true
		},
		call: function(req) {
			let a = req.args || {};
			return vpn_delete_interface(a.name, a.remove_fw_rules);
		}
	},

	vpnControlInterface: {
		args: {
			name: '',
			action: ''
		},
		call: function(req) {
			let a = req.args || {};
			return vpn_control_interface(a.name, a.action);
		}
	},

	vpnTogglePeer: {
		args: {
			name: '',
			peer_id: '',
			disabled: false
		},
		call: function(req) {
			let a = req.args || {};
			return vpn_toggle_peer(a.name, a.peer_id, a.disabled);
		}
	},

	vpnStartJob: {
		args: {
			op: '',
			params: {}
		},
		call: function(req) {
			let a = req.args || {};
			return vpn_start_job(a.op, a.params);
		}
	},

	vpnCancelJob: {
		args: {
			job_id: '',
			signal: 'INT'
		},
		call: function(req) {
			let a = req.args || {};
			return vpn_cancel_job(a.job_id, a.signal);
		}
	},

	warpscoutCreateInterface: {
		args: {
			params: {},
			name: '',
			outer_name: '',
			proto: '',
			outer_proto: '',
			inner_proto: '',
			endpoint: '',
			outer_endpoint: '',
			ipv6: false,
			mtu: 0,
			route_mode: '',
			firewall_zone: '',
			create_fw_zone: false,
			add_proxy_outbound: false,
			awg: {},
			awg31: {},
			masque_sni: ''
		},
		call: function(req) {
			let a = req.args || {};
			let p = (type(a.params) == 'object' && length(keys(a.params)) > 0) ? a.params : a;
			return warpscout_create_interface(p);
		}
	},

	warpscoutDeleteAccount: {
		call: function() {
			return warpscout_delete_account();
		}
	}
};

return { 'luci.observatory': methods };
