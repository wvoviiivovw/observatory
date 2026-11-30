'use strict';

// Shared constants and mutable runtime state for luci.observatory

export const DNSMASQ_CONF_PATH = '/tmp/dnsmasq.d/observatory_dns.conf';

export const CONTRACK_ACCT_PATH = '/proc/sys/net/netfilter/nf_conntrack_acct';

export const UCI_CONFIG_PATH = '/etc/config/observatory';

export const SCHEMA_VERSION = 2;

export const QOS_SCRIPT_PATH = '/usr/libexec/observatory_qos.uc';

export const QOS_STATE_PATH = '/tmp/observatory_qos_state.json';

export const DOM_CACHE_PATH = '/tmp/observatory_dom_ips.json';

export const DOM_NFT_ADD_TMP_PATH = '/tmp/observatory_dom_add.nft';

export const QOS_LOCK_PATH = '/tmp/observatory_qos.lock';

export const DOM_IP_EXPIRY = 7200;

export const DEFAULT_HISTORY_PATH = '/tmp/observatory_history.json';

export const MAX_IP_DNS_MAP = 6000;

export const MAX_DNS_HISTORY = 500;

export const MAX_CNAME_MAP = 3000;

export const WG_CACHE_TTL_SEC = 6;

export const PING_CACHE_TTL_SEC = 15;

export const PING_BUDGET_MS = 150;

export const DNS_PROBE_CACHE_TTL_SEC = 10;

export const PROXY_META_CACHE_TTL_SEC = 10;

export const CLASH_PROBE_BACKOFF_MS = 12000;

export const HISTORY_FLUSH_SEC = 60;

export const MAX_BUCKETS_5M = 12;

export const MAX_BUCKETS_1H = 24;

export const MAX_BUCKETS_1D = 30;

export const MAX_BUCKET_CLIENTS = 20;

export const MAX_BUCKET_UPLINKS = 12;

export const MAX_BUCKET_DOMAINS = 25;

export const MAX_FAST_RING = 180;

export const FAST_RING_MIN_INTERVAL_MS = 200;

export const HW_ERR_STATS = [
	'rx_crc_errors',
	'rx_frame_errors',
	'rx_fifo_errors',
	'rx_missed_errors',
	'tx_aborted_errors',
	'tx_carrier_errors'
];

export const SERVICE_PORTS = {
	'20': 'FTP-DATA',
	'21': 'FTP',
	'22': 'SSH',
	'23': 'Telnet',
	'25': 'SMTP',
	'53': 'DNS',
	'67': 'DHCP',
	'68': 'DHCP',
	'80': 'HTTP',
	'123': 'NTP',
	'143': 'IMAP',
	'161': 'SNMP',
	'443': 'HTTPS',
	'445': 'SMB',
	'465': 'SMTPS',
	'587': 'SMTP',
	'853': 'DoT',
	'993': 'IMAPS',
	'995': 'POP3S',
	'1080': 'SOCKS',
	'1194': 'OpenVPN',
	'1883': 'MQTT',
	'3306': 'MySQL',
	'3389': 'RDP',
	'3478': 'STUN',
	'5060': 'SIP',
	'5222': 'XMPP',
	'5228': 'FCM',
	'5353': 'mDNS',
	'5432': 'Postgres',
	'6379': 'Redis',
	'6881': 'BitTorrent',
	'7890': 'Proxy',
	'8080': 'HTTP-Alt',
	'8443': 'HTTPS-Alt',
	'8883': 'MQTTS',
	'9000': 'Portainer',
	'10808': 'Proxy',
	'27015': 'Steam',
	'51820': 'WireGuard'
};

export const TCP_STATE_HEX = {
	'01': 'ESTABLISHED',
	'02': 'SYN_SENT',
	'03': 'SYN_RECV',
	'04': 'FIN_WAIT1',
	'05': 'FIN_WAIT2',
	'06': 'TIME_WAIT',
	'07': 'CLOSE',
	'08': 'CLOSE_WAIT',
	'09': 'LAST_ACK',
	'0A': 'LISTEN',
	'0B': 'CLOSING'
};

export const KNOWN_DOH_IPS = {
	'1.1.1.1': true,
	'1.0.0.1': true,
	'8.8.8.8': true,
	'8.8.4.4': true,
	'9.9.9.9': true,
	'149.112.112.112': true,
	'94.140.14.14': true,
	'94.140.15.15': true,
	'208.67.222.222': true,
	'208.67.220.220': true,
	'45.90.28.0': true,
	'45.90.30.0': true,
	'76.76.2.0': true,
	'76.76.10.0': true,
	'2606:4700:4700:0000:0000:0000:0000:1111': true,
	'2606:4700:4700:0000:0000:0000:0000:1001': true,
	'2001:4860:4860:0000:0000:0000:0000:8888': true,
	'2001:4860:4860:0000:0000:0000:0000:8844': true,
	'2620:00fe:0000:0000:0000:0000:0000:00fe': true,
	'2620:00fe:0000:0000:0000:0000:0000:0009': true,
	'2a10:50c0:0000:0000:0000:0000:0ad1:00ff': true,
	'2a10:50c0:0000:0000:0000:0000:0ad2:00ff': true,
	'2620:0119:0035:0000:0000:0000:0000:0035': true,
	'2620:0119:0053:0000:0000:0000:0000:0053': true
};

export const S = {
	prev_conntrack: {},
	conntrack_seeded: false,
	prev_ifaces: {},
	prev_ts_ms: 0,
	prev_cpu: null,
	status_prev_cpu: null,
	fast_prev_ifaces: {},
	fast_prev_ts_ms: 0,
	fast_prev_cpu: null,
	fast_ring: [],
	fast_ring_last_push_ms: 0,
	last_snapshot_cache: { ts: 0, include_dns: null, include_sockets: null, include_topology: null, data: null },
	listen_ports_cache: { ts: 0, data: null },
	ip_dns_map: {},
	dns_history: [],
	dns_seq_counter: 0,
	last_dns_watermark: '',
	last_dns_watermark_prev: '',
	dns_pending_by_serial: {},
	per_dev_dom_rules_cache: [],
	per_dev_dom_rules_ts: 0,
	pushed_dom_set_ips: {},
	pushed_dom_set_reset_ts: 0,
	pending_nft_dom_adds: {},
	pending_cache_dom_adds: {},
	cname_root_map: {},
	static_hosts_seeded: false,
	wg_cache_ts: 0,
	wg_cache_data: {},
	wg_cache_meta: {
	wg_server_peer_map: {},
	endpoint_underlay_map: {},
	wg_endpoint_map: {},
	wg_peers: []
},
	uplink_ping_cache: {},
	uplink_ping_inflight: {},
	uplink_sli_history: {},
	prev_kernel_snmp: null,
	prev_qdisc_stats: {},
	qdisc_cache: { ts: 0, data: [] },
	incident_events: [],
	prev_incident_state: {
	initialized: false,
	uplinks: {},
	clash_ok: null,
	ct_high: false,
	retx_high: false
},
	logread_incidents_cache: { ts: 0, data: [] },
	outage_triage_cache: {
	ts: 0,
	data: null
},
	ping_rr_cursor: 0,
	dns_probe_cache: {
		ts: 0,
		local_ms: null,
		probe_dns_ms: null,
		probe_dns_ok: false,
		upstream_ms: null,
		upstream_ip: null,
		upstream_label: null,
		upstream_is_local_proxy: false,
		upstream_ping_ms: null,
		upstream_ping_target: null,
		upstream_ping_note: null,
		samples: []
	},
	proxy_meta_cache: {
	ts: 0,
	data: null
},
	clash_backoff_until_ms: 0,
	clash_working_url: null,
	clash_prev_conns: {},
	clash_prev_ts_ms: 0,
	clash_prev_totals: null,
	clash_last_full: null,
	clash_api_cache: {
	ts_ms: 0,
	data: null,
	version: null
},
	clash_probe_status_cache: {
	ts: 0,
	api_url: null,
	ui_url: null,
	reachable: false,
	auth_ok: null,
	error: null
},
	local_ips_cache: {
	ts: 0,
	ips: []
},
	router_hostname_cache: {
	ts: 0,
	name: null
},
	router_net_meta_cache: {
	ts: 0,
	data: null
},
	wifi_info_cache: {
	ts: 0,
	data: null
},
	wifi_survey_cache: {},
	bridge_fdb_cache: {
	ts: 0,
	data: null
},
	clash_probe_result_cache: {
	ts_ms: 0,
	data: null
},
	dns_payload_cache: {
	ts: 0,
	data: null
},
	history_loaded: false,
	history_loaded_path: '',
	history_dirty: false,
	last_history_flush_ts: 0,
	history_state: {
	series_5m: [],
	series_1h: [],
	series_1d: []
},
	cached_dns_log_file: null,
	cached_dns_log_ts: 0
};
