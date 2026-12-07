'use strict';

import { url_decode, url_decode_plus, base64_decode, is_valid_ip } from 'truba_proxy.common';

// ---------- generic helpers ----------

function parse_query(qs) {
	let q = {};
	if (type(qs) != 'string' || qs == '')
		return q;
	let parts = split(qs, '&');
	for (let i = 0; i < length(parts); i++) {
		if (parts[i] == '')
			continue;
		let eq = index(parts[i], '=');
		let k = eq >= 0 ? substr(parts[i], 0, eq) : parts[i];
		let v = eq >= 0 ? substr(parts[i], eq + 1) : '';
		q[lc(url_decode(k))] = url_decode(v);
	}
	return q;
}

// scheme://[userinfo@]host[:port][/path][?query][#fragment]
function split_url(raw) {
	let r = { ok: false };
	let p = index(raw, '://');
	if (p < 1)
		return r;
	r.scheme = lc(substr(raw, 0, p));
	let rest = substr(raw, p + 3);
	let h = index(rest, '#');
	r.fragment = '';
	if (h >= 0) {
		r.fragment = url_decode_plus(substr(rest, h + 1));
		rest = substr(rest, 0, h);
	}
	let qm = index(rest, '?');
	r.query = {};
	r.query_raw = '';
	if (qm >= 0) {
		r.query_raw = substr(rest, qm + 1);
		r.query = parse_query(r.query_raw);
		rest = substr(rest, 0, qm);
	}
	let sl = index(rest, '/');
	r.path = '';
	if (sl >= 0) {
		r.path = substr(rest, sl);
		rest = substr(rest, 0, sl);
	}
	let at = rindex(rest, '@');
	r.userinfo = '';
	if (at >= 0) {
		r.userinfo = substr(rest, 0, at);
		rest = substr(rest, at + 1);
	}
	r.authority = rest;
	let host = rest;
	let port = null;
	if (substr(rest, 0, 1) == '[') {
		let rb = index(rest, ']');
		if (rb < 0)
			return r;
		host = substr(rest, 1, rb - 1);
		let tail = substr(rest, rb + 1);
		if (substr(tail, 0, 1) == ':')
			port = substr(tail, 1);
	} else {
		let c = rindex(rest, ':');
		if (c >= 0) {
			host = substr(rest, 0, c);
			port = substr(rest, c + 1);
		}
	}
	r.host = host;
	r.port = null;
	if (port != null && port != '') {
		if (!match(port, /^[0-9]{1,5}$/) || int(port) < 1 || int(port) > 65535)
			return r;
		r.port = int(port);
	}
	r.ok = (host != '');
	return r;
}

function qget(q, key, def) {
	let v = q[key];
	return (v == null || v == '') ? def : v;
}

function is_true(v) {
	if (v == null)
		return false;
	v = lc('' + v);
	return v == '1' || v == 'true' || v == 'yes';
}

function csv(s) {
	let out = [];
	if (type(s) != 'string')
		return out;
	let parts = split(s, ',');
	for (let i = 0; i < length(parts); i++) {
		let t = trim(parts[i]);
		if (t != '')
			push(out, t);
	}
	return out;
}

function fail(msg) {
	return { ok: false, type: null, name: null, outbound: null, meta: {}, error: msg };
}

function done(typ, name, ob, meta) {
	return { ok: true, type: typ, name: name, outbound: ob, meta: meta || {}, error: null };
}

function default_name(name, host, port) {
	if (name != null && name != '')
		return name;
	return host + ':' + port;
}

function build_tls(q, host, security) {
	let tls = { enabled: true };
	let sni = qget(q, 'sni', qget(q, 'peer', qget(q, 'servername', null)));
	if (sni != null)
		tls.server_name = sni;
	else if (!is_valid_ip(host))
		tls.server_name = host;
	if (is_true(qget(q, 'insecure', qget(q, 'allowinsecure', '0'))))
		tls.insecure = true;
	let alpn = csv(qget(q, 'alpn', ''));
	if (length(alpn))
		tls.alpn = alpn;
	let fp = qget(q, 'fp', null);
	if (security == 'reality' && fp == null)
		fp = 'chrome';
	if (fp != null && fp != 'none')
		tls.utls = { enabled: true, fingerprint: fp };
	if (security == 'reality') {
		tls.reality = { enabled: true, public_key: qget(q, 'pbk', ''), short_id: qget(q, 'sid', '') };
	}
	return tls;
}

function build_transport(q, nettype, host) {
	let t = lc(nettype || 'tcp');
	let hosthdr = qget(q, 'host', null);
	let path = qget(q, 'path', null);
	if (t == 'ws') {
		let tr = { type: 'ws', path: path || '/' };
		if (hosthdr != null)
			tr.headers = { Host: hosthdr };
		return tr;
	}
	if (t == 'grpc') {
		return { type: 'grpc', service_name: qget(q, 'servicename', qget(q, 'service_name', path || '')) };
	}
	if (t == 'httpupgrade') {
		let tr = { type: 'httpupgrade', path: path || '/' };
		if (hosthdr != null)
			tr.host = hosthdr;
		return tr;
	}
	if (t == 'xhttp' || t == 'splithttp') {
		let tr = { type: 'xhttp', path: path || '/' };
		if (hosthdr != null)
			tr.host = hosthdr;
		let mode = qget(q, 'mode', null);
		if (mode != null)
			tr.mode = mode;
		return tr;
	}
	if (t == 'h2' || t == 'http') {
		let tr = { type: 'http', path: path || '/' };
		if (hosthdr != null)
			tr.host = csv(hosthdr);
		return tr;
	}
	return null;
}

// ---------- per-protocol parsers ----------

function parse_vless(u) {
	if (u.userinfo == '' || u.port == null)
		return fail('vless: missing uuid or port');
	let q = u.query;
	let ob = {
		type: 'vless',
		tag: default_name(u.fragment, u.host, u.port),
		server: u.host,
		server_port: u.port,
		uuid: url_decode_plus(u.userinfo)
	};
	let flow = qget(q, 'flow', null);
	if (flow != null)
		ob.flow = flow;
	let pe = qget(q, 'packetencoding', qget(q, 'packet_encoding', null));
	if (pe != null && pe != 'none')
		ob.packet_encoding = pe;
	let sec = lc(qget(q, 'security', 'none'));
	if (sec == 'tls' || sec == 'reality')
		ob.tls = build_tls(q, u.host, sec);
	let tr = build_transport(q, qget(q, 'type', 'tcp'), u.host);
	if (tr)
		ob.transport = tr;
	return done('vless', ob.tag, ob, { security: sec, network: qget(q, 'type', 'tcp') });
}

function parse_vmess(raw) {
	let body = substr(raw, 8);
	let h = index(body, '#');
	if (h >= 0)
		body = substr(body, 0, h);
	let dec = base64_decode(trim(body));
	if (dec == null)
		return fail('vmess: invalid base64');
	let j = null;
	try { j = json(dec); } catch (e) { j = null; }
	if (type(j) != 'object')
		return fail('vmess: invalid JSON');
	let port = int(j.port);
	if (!j.add || !j.id || port < 1 || port > 65535)
		return fail('vmess: missing add/id/port');
	let ob = {
		type: 'vmess',
		tag: default_name(j.ps, j.add, port),
		server: '' + j.add,
		server_port: port,
		uuid: '' + j.id,
		security: (j.scy && j.scy != '') ? '' + j.scy : 'auto',
		alter_id: int(j.aid || 0)
	};
	let q = { host: j.host, path: j.path, sni: j.sni, alpn: j.alpn, fp: j.fp };
	let qk = keys(q);
	for (let i = 0; i < length(qk); i++) {
		if (q[qk[i]] == null || q[qk[i]] == '')
			delete q[qk[i]];
	}
	let net = j.net || 'tcp';
	if (net == 'grpc' && j.path)
		q.servicename = j.path;
	if (j.tls == 'tls' || j.tls == '1' || j.tls == true)
		ob.tls = build_tls(q, ob.server, 'tls');
	let tr = build_transport(q, net, ob.server);
	if (tr)
		ob.transport = tr;
	return done('vmess', ob.tag, ob, { network: net });
}

function parse_trojan(u) {
	if (u.userinfo == '' || u.port == null)
		return fail('trojan: missing password or port');
	let q = u.query;
	let ob = {
		type: 'trojan',
		tag: default_name(u.fragment, u.host, u.port),
		server: u.host,
		server_port: u.port,
		password: url_decode_plus(u.userinfo)
	};
	let sec = lc(qget(q, 'security', 'tls'));
	if (sec == 'tls' || sec == 'reality')
		ob.tls = build_tls(q, u.host, sec);
	let tr = build_transport(q, qget(q, 'type', 'tcp'), u.host);
	if (tr)
		ob.transport = tr;
	return done('trojan', ob.tag, ob, { security: sec });
}

function parse_ss(raw) {
	let body = substr(raw, 5);
	let name = '';
	let h = index(body, '#');
	if (h >= 0) {
		name = url_decode_plus(substr(body, h + 1));
		body = substr(body, 0, h);
	}
	let qs = '';
	let qm = index(body, '?');
	if (qm >= 0) {
		qs = substr(body, qm + 1);
		body = substr(body, 0, qm);
	}
	while (length(body) > 0 && substr(body, length(body) - 1) == '/')
		body = substr(body, 0, length(body) - 1);
	let method, password, host, port;
	let at = rindex(body, '@');
	if (at >= 0) {
		let ui = substr(body, 0, at);
		let hp = split_url('ss://' + substr(body, at + 1));
		if (!hp.ok || hp.port == null)
			return fail('ss: bad host/port');
		host = hp.host;
		port = hp.port;
		let dec = null;
		if (index(ui, ':') < 0 || match(ui, /^[A-Za-z0-9_=-]+$/))
			dec = base64_decode(ui);
		if (dec == null || index(dec, ':') < 0)
			dec = url_decode_plus(ui);
		let c = index(dec, ':');
		if (c < 0)
			return fail('ss: bad userinfo');
		method = substr(dec, 0, c);
		password = substr(dec, c + 1);
	} else {
		let dec = base64_decode(body);
		if (dec == null)
			return fail('ss: invalid base64');
		let at2 = rindex(dec, '@');
		if (at2 < 0)
			return fail('ss: bad legacy format');
		let hp = split_url('ss://' + substr(dec, at2 + 1));
		if (!hp.ok || hp.port == null)
			return fail('ss: bad host/port');
		host = hp.host;
		port = hp.port;
		let ui = substr(dec, 0, at2);
		let c = index(ui, ':');
		if (c < 0)
			return fail('ss: bad userinfo');
		method = substr(ui, 0, c);
		password = substr(ui, c + 1);
	}
	let ob = {
		type: 'shadowsocks',
		tag: default_name(name, host, port),
		server: host,
		server_port: port,
		method: method,
		password: password
	};
	let q = parse_query(qs);
	if (q.plugin) {
		let semi = index(q.plugin, ';');
		if (semi < 0) {
			ob.plugin = q.plugin;
		} else {
			ob.plugin = substr(q.plugin, 0, semi);
			ob.plugin_opts = substr(q.plugin, semi + 1);
		}
	}
	return done('ss', ob.tag, ob, {});
}

function parse_hy2(u) {
	if (u.port == null) {
		// hy2 allows multi-port "host:1234,5000-6000"; fall back to first port
		let m = match(u.authority, /^(.*):([0-9]{1,5})[,-]/);
		if (m) {
			u.host = m[1];
			u.port = int(m[2]);
		} else
			return fail('hysteria2: missing port');
	}
	let q = u.query;
	let ob = {
		type: 'hysteria2',
		tag: default_name(u.fragment, u.host, u.port),
		server: u.host,
		server_port: u.port,
		password: url_decode_plus(u.userinfo)
	};
	let obfs = qget(q, 'obfs', null);
	if (obfs != null && obfs != 'none')
		ob.obfs = { type: obfs, password: qget(q, 'obfs-password', '') };
	let up = qget(q, 'up', qget(q, 'upmbps', qget(q, 'up_mbps', null)));
	let down = qget(q, 'down', qget(q, 'downmbps', qget(q, 'down_mbps', null)));
	if (up != null && int(up) > 0)
		ob.up_mbps = int(up);
	if (down != null && int(down) > 0)
		ob.down_mbps = int(down);
	ob.tls = build_tls(q, u.host, 'tls');
	if (!ob.tls.alpn)
		ob.tls.alpn = ['h3'];
	return done('hysteria2', ob.tag, ob, {});
}

function parse_tuic(u) {
	if (u.userinfo == '' || u.port == null)
		return fail('tuic: missing credentials or port');
	let c = index(u.userinfo, ':');
	let uuid = c >= 0 ? substr(u.userinfo, 0, c) : u.userinfo;
	let pw = c >= 0 ? url_decode_plus(substr(u.userinfo, c + 1)) : '';
	let q = u.query;
	let ob = {
		type: 'tuic',
		tag: default_name(u.fragment, u.host, u.port),
		server: u.host,
		server_port: u.port,
		uuid: url_decode_plus(uuid),
		password: pw
	};
	let cc = qget(q, 'congestion_control', null);
	if (cc != null)
		ob.congestion_control = cc;
	let ur = qget(q, 'udp_relay_mode', null);
	if (ur != null)
		ob.udp_relay_mode = ur;
	ob.tls = build_tls(q, u.host, 'tls');
	return done('tuic', ob.tag, ob, {});
}

function parse_socks_http(u) {
	if (u.port == null)
		return fail(u.scheme + ': missing port');
	let ob = {
		type: (u.scheme == 'http' || u.scheme == 'https') ? 'http' : 'socks',
		tag: default_name(u.fragment, u.host, u.port),
		server: u.host,
		server_port: u.port
	};
	if (ob.type == 'socks')
		ob.version = (u.scheme == 'socks4') ? '4' : '5';
	if (u.userinfo != '') {
		let ui = url_decode_plus(u.userinfo);
		let c = index(ui, ':');
		if (c < 0) {
			let d = base64_decode(u.userinfo);
			if (d != null && index(d, ':') >= 0) {
				ui = d;
				c = index(ui, ':');
			}
		}
		if (c >= 0) {
			ob.username = substr(ui, 0, c);
			ob.password = substr(ui, c + 1);
		} else
			ob.username = ui;
	}
	if (u.scheme == 'https')
		ob.tls = { enabled: true };
	return done(ob.type, ob.tag, ob, {});
}

// ---------- WireGuard / AmneziaWG ----------

function parse_wg_conf(raw) {
	let lines = split(replace(raw, '\r', ''), '\n');
	let section = '';
	let iface = {};
	let peers = [];
	let cur = null;
	for (let i = 0; i < length(lines); i++) {
		let l = trim(lines[i]);
		if (l == '' || substr(l, 0, 1) == '#' || substr(l, 0, 1) == ';')
			continue;
		let sm = match(l, /^\[([A-Za-z]+)\]$/);
		if (sm) {
			section = lc(sm[1]);
			if (section == 'peer') {
				cur = {};
				push(peers, cur);
			}
			continue;
		}
		let eq = index(l, '=');
		if (eq < 0)
			continue;
		let k = lc(trim(substr(l, 0, eq)));
		let v = trim(substr(l, eq + 1));
		if (section == 'interface')
			iface[k] = v;
		else if (section == 'peer' && cur)
			cur[k] = v;
	}
	if (!iface.privatekey)
		return fail('wireguard: missing [Interface] PrivateKey');
	if (!length(peers) || !peers[0].publickey || !peers[0].endpoint)
		return fail('wireguard: missing [Peer] PublicKey/Endpoint');
	let ep = split_url('wg://' + peers[0].endpoint);
	if (!ep.ok || ep.port == null)
		return fail('wireguard: bad Endpoint');
	let addrs = csv(iface.address || '');
	let local_address = [];
	for (let i = 0; i < length(addrs); i++)
		push(local_address, addrs[i]);
	let pk = peers[0];
	let ob = {
		type: 'wireguard',
		tag: default_name('', ep.host, ep.port),
		server: ep.host,
		server_port: ep.port,
		local_address: local_address,
		private_key: iface.privatekey,
		peer_public_key: pk.publickey
	};
	if (pk.presharedkey)
		ob.pre_shared_key = pk.presharedkey;
	if (iface.mtu && int(iface.mtu) > 0)
		ob.mtu = int(iface.mtu);
	let amnezia = null;
	let ak = ['jc', 'jmin', 'jmax', 's1', 's2', 'h1', 'h2', 'h3', 'h4'];
	for (let i = 0; i < length(ak); i++) {
		if (iface[ak[i]] != null && iface[ak[i]] != '') {
			if (!amnezia)
				amnezia = {};
			amnezia[ak[i]] = int(iface[ak[i]]);
		}
	}
	if (amnezia)
		ob.amnezia = amnezia;
	let peer_list = [];
	for (let i = 0; i < length(peers); i++) {
		let p = peers[i];
		let pep = split_url('wg://' + (p.endpoint || ''));
		let po = {
			public_key: p.publickey,
			allowed_ips: csv(p.allowedips || '0.0.0.0/0, ::/0')
		};
		if (pep.ok) {
			po.address = pep.host;
			po.port = pep.port;
		}
		if (p.presharedkey)
			po.pre_shared_key = p.presharedkey;
		if (p.persistentkeepalive && int(p.persistentkeepalive) > 0)
			po.persistent_keepalive_interval = int(p.persistentkeepalive);
		push(peer_list, po);
	}
	let ob_ep = {
		type: 'wireguard',
		tag: ob.tag,
		address: local_address,
		private_key: iface.privatekey,
		peers: peer_list
	};
	if (ob.mtu)
		ob_ep.mtu = ob.mtu;
	if (amnezia)
		ob_ep.amnezia = amnezia;
	return done(amnezia ? 'amneziawg' : 'wireguard', ob.tag, ob, { kind: 'endpoint', endpoint: ob_ep });
}

const NON_PROXY_TYPES = { selector: 1, urltest: 1, direct: 1, block: 1, dns: 1 };

function parse_anytls(u) {
	if (u.userinfo == '' || u.port == null)
		return fail('anytls: missing password or port');
	let q = u.query;
	let ob = {
		type: 'anytls',
		tag: default_name(u.fragment, u.host, u.port),
		server: u.host,
		server_port: u.port,
		password: url_decode_plus(u.userinfo)
	};
	let chk = qget(q, 'idle_session_check_interval', qget(q, 'idle-session-check-interval', null));
	if (chk != null)
		ob.idle_session_check_interval = chk;
	let ito = qget(q, 'idle_session_timeout', qget(q, 'idle-session-timeout', null));
	if (ito != null)
		ob.idle_session_timeout = ito;
	let mis = qget(q, 'min_idle_session', qget(q, 'min-idle-session', null));
	if (mis != null && match(mis, /^[0-9]+$/))
		ob.min_idle_session = int(mis);
	let sec = lc(qget(q, 'security', 'tls'));
	if (sec != 'none')
		ob.tls = build_tls(q, u.host, sec == 'reality' ? 'reality' : 'tls');
	return done('anytls', ob.tag, ob, { security: sec });
}

function parse_hysteria(u) {
	if (u.port == null)
		return fail('hysteria: missing port');
	let q = u.query;
	let ob = {
		type: 'hysteria',
		tag: default_name(u.fragment, u.host, u.port),
		server: u.host,
		server_port: u.port
	};
	let auth = qget(q, 'auth', qget(q, 'auth_str', u.userinfo != '' ? url_decode_plus(u.userinfo) : null));
	if (auth != null)
		ob.auth_str = auth;
	let up = qget(q, 'upmbps', qget(q, 'up_mbps', qget(q, 'up', null)));
	let down = qget(q, 'downmbps', qget(q, 'down_mbps', qget(q, 'down', null)));
	let up_n = (up != null) ? int(up) : 0;
	let down_n = (down != null) ? int(down) : 0;
	ob.up_mbps = up_n > 0 ? up_n : 10;
	ob.down_mbps = down_n > 0 ? down_n : 50;
	let obfs_param = qget(q, 'obfsparam', qget(q, 'obfs_param', qget(q, 'obfs-password', null)));
	let obfs_raw = qget(q, 'obfs', null);
	if (obfs_param != null)
		ob.obfs = obfs_param;
	else if (obfs_raw != null && lc(obfs_raw) != 'none' && lc(obfs_raw) != 'xplus')
		ob.obfs = obfs_raw;
	let rwc = qget(q, 'recv_window_conn', null);
	if (rwc != null && int(rwc) > 0)
		ob.recv_window_conn = int(rwc);
	let rw = qget(q, 'recv_window', null);
	if (rw != null && int(rw) > 0)
		ob.recv_window = int(rw);
	if (is_true(qget(q, 'disable_mtu_discovery', '0')))
		ob.disable_mtu_discovery = true;
	ob.tls = build_tls(q, u.host, 'tls');
	if (!ob.tls.alpn)
		ob.tls.alpn = ['h3'];
	return done('hysteria', ob.tag, ob, {});
}

function parse_ssh(u) {
	let port = (u.port != null) ? u.port : 22;
	let q = u.query;
	let ob = {
		type: 'ssh',
		tag: default_name(u.fragment, u.host, port),
		server: u.host,
		server_port: port
	};
	if (u.userinfo != '') {
		let c = index(u.userinfo, ':');
		if (c >= 0) {
			ob.user = url_decode_plus(substr(u.userinfo, 0, c));
			ob.password = url_decode_plus(substr(u.userinfo, c + 1));
		} else {
			ob.user = url_decode_plus(u.userinfo);
		}
	}
	if (!ob.user) {
		let qu = qget(q, 'user', qget(q, 'username', null));
		if (qu != null)
			ob.user = qu;
	}
	if (!ob.password) {
		let qp = qget(q, 'password', qget(q, 'pass', null));
		if (qp != null)
			ob.password = qp;
	}
	let pk = qget(q, 'private_key', null);
	if (pk != null)
		ob.private_key = pk;
	let pkp = qget(q, 'private_key_path', null);
	if (pkp != null)
		ob.private_key_path = pkp;
	let pkpp = qget(q, 'private_key_passphrase', qget(q, 'passphrase', null));
	if (pkpp != null)
		ob.private_key_passphrase = pkpp;
	let hk = csv(qget(q, 'host_key', ''));
	if (length(hk))
		ob.host_key = hk;
	let hka = csv(qget(q, 'host_key_algorithms', ''));
	if (length(hka))
		ob.host_key_algorithms = hka;
	let cv = qget(q, 'client_version', null);
	if (cv != null)
		ob.client_version = cv;
	return done('ssh', ob.tag, ob, {});
}

function parse_trusttunnel(u) {
	let port = (u.port != null) ? u.port : 443;
	let q = u.query;
	let ob = {
		type: 'trusttunnel',
		tag: default_name(u.fragment, u.host, port),
		server: u.host,
		server_port: port
	};
	if (u.userinfo != '') {
		let c = index(u.userinfo, ':');
		if (c >= 0) {
			ob.username = url_decode_plus(substr(u.userinfo, 0, c));
			ob.password = url_decode_plus(substr(u.userinfo, c + 1));
		} else {
			ob.username = url_decode_plus(u.userinfo);
		}
	}
	if (!ob.username) {
		let qu = qget(q, 'username', qget(q, 'user', null));
		if (qu != null)
			ob.username = qu;
	}
	if (!ob.password) {
		let qp = qget(q, 'password', qget(q, 'pass', null));
		if (qp != null)
			ob.password = qp;
	}
	if (is_true(qget(q, 'quic', '0')) || lc(qget(q, 'transport', qget(q, 'protocol', ''))) == 'quic')
		ob.quic = true;
	let cc = qget(q, 'quic_congestion_control', qget(q, 'congestion_control', null));
	if (cc != null)
		ob.quic_congestion_control = cc;
	if (q['health_check'] != null && q['health_check'] != '')
		ob.health_check = is_true(q['health_check']);
	let sec = lc(qget(q, 'security', 'tls'));
	if (sec != 'none')
		ob.tls = build_tls(q, u.host, sec == 'reality' ? 'reality' : 'tls');
	return done('trusttunnel', ob.tag, ob, { security: sec, quic: ob.quic == true });
}

// ---------- raw sing-box JSON ----------

function normalize_raw_type(obj) {
	let lt = lc(trim('' + (obj.type || '')));
	if (lt == 'shadowsocks')
		return 'ss';
	if (lt == 'wireguard' && type(obj.amnezia) == 'object')
		return 'amneziawg';
	return lt;
}

function extract_json_convenience(obj) {
	let raw_type = lc(trim('' + (obj.type || '')));
	let norm_type = normalize_raw_type(obj);
	let srv = '';
	let port = null;
	if (type(obj.server) == 'string' && trim(obj.server) != '')
		srv = trim(obj.server);
	else if (type(obj.peers) == 'array' && length(obj.peers) > 0 && type(obj.peers[0]) == 'object' && type(obj.peers[0].address) == 'string')
		srv = trim(obj.peers[0].address);
	let p_raw = obj.server_port != null ? obj.server_port : obj.port;
	if (p_raw == null && type(obj.peers) == 'array' && length(obj.peers) > 0 && type(obj.peers[0]) == 'object')
		p_raw = obj.peers[0].port;
	if (p_raw != null && match(trim('' + p_raw), /^[0-9]{1,5}$/)) {
		let pn = int(p_raw);
		if (pn >= 1 && pn <= 65535)
			port = pn;
	}
	let name = (type(obj.tag) == 'string' && trim(obj.tag) != '') ? trim(obj.tag) : '';
	if (name == '') {
		if (srv != '' && port != null)
			name = srv + ':' + port;
		else if (srv != '')
			name = srv;
		else
			name = norm_type || raw_type || 'custom';
	}
	let is_ep = (raw_type == 'tailscale') || (raw_type == 'wireguard' && type(obj.peers) == 'array');
	let compact = sprintf('%J', obj);
	return {
		type: norm_type,
		raw_type: raw_type,
		name: name,
		server: srv,
		server_port: port,
		is_endpoint: is_ep,
		raw_json: compact
	};
}

function build_raw_json_result(obj, extra_meta) {
	let info = extract_json_convenience(obj);
	let meta = {
		is_raw_json: true,
		raw_json: info.raw_json,
		kind: info.is_endpoint ? 'endpoint' : 'outbound'
	};
	if (info.is_endpoint)
		meta.endpoint = obj;
	if (type(extra_meta) == 'object') {
		let ks = keys(extra_meta);
		for (let i = 0; i < length(ks); i++)
			meta[ks[i]] = extra_meta[ks[i]];
	}
	let res = done(info.type, info.name, obj, meta);
	res.raw_json = info.raw_json;
	res.server = info.server;
	res.server_port = info.server_port;
	return res;
}

function parse_raw_json(raw) {
	let j = null;
	try { j = json(raw); } catch (e) { j = null; }
	if (type(j) != 'object')
		return fail('json: invalid JSON object');
	if (type(j.outbounds) == 'array' || type(j.endpoints) == 'array') {
		let collected = [];
		let items = [];
		let add_list = function(list, force_ep) {
			if (type(list) != 'array')
				return;
			for (let i = 0; i < length(list); i++) {
				let o = list[i];
				if (type(o) != 'object' || type(o.type) != 'string' || trim(o.type) == '')
					continue;
				let lt = lc(trim(o.type));
				if (NON_PROXY_TYPES[lt])
					continue;
				let info = extract_json_convenience(o);
				push(collected, o);
				push(items, {
					type: info.type,
					name: info.name,
					server: info.server,
					server_port: info.server_port,
					raw_json: info.raw_json,
					outbound: o,
					kind: (force_ep || info.is_endpoint) ? 'endpoint' : 'outbound'
				});
			}
		};
		add_list(j.outbounds, false);
		add_list(j.endpoints, true);
		if (!length(collected))
			return fail('json: no proxy outbounds or endpoints found');
		return build_raw_json_result(collected[0], { source: 'singbox-config', count: length(collected), items: items });
	}
	if (type(j.type) == 'string' && trim(j.type) != '')
		return build_raw_json_result(j, { source: 'singbox-object' });
	return fail('json: object must contain "type", "outbounds", or "endpoints"');
}

// ---------- Mihomo / Clash YAML subset parser ----------

function yaml_strip_comment(line) {
	let in_sq = false;
	let in_dq = false;
	let n = length(line);
	for (let i = 0; i < n; i++) {
		let ch = substr(line, i, 1);
		if (in_sq) {
			if (ch == "'") {
				if (i + 1 < n && substr(line, i + 1, 1) == "'")
					i++;
				else
					in_sq = false;
			}
			continue;
		}
		if (in_dq) {
			if (ch == '\\') {
				i++;
				continue;
			}
			if (ch == '"')
				in_dq = false;
			continue;
		}
		if (ch == "'") {
			in_sq = true;
		} else if (ch == '"') {
			in_dq = true;
		} else if (ch == '#') {
			let prev = (i > 0) ? substr(line, i - 1, 1) : '';
			if (i == 0 || prev == ' ' || prev == '\t')
				return substr(line, 0, i);
		}
	}
	return line;
}

function yaml_unescape_dq(s) {
	let out = '';
	let n = length(s);
	for (let i = 0; i < n; i++) {
		let ch = substr(s, i, 1);
		if (ch == '\\' && i + 1 < n) {
			let nx = substr(s, i + 1, 1);
			if (nx == 'n') out += '\n';
			else if (nx == 'r') out += '\r';
			else if (nx == 't') out += '\t';
			else if (nx == '0') out += '';
			else out += nx;
			i++;
		} else {
			out += ch;
		}
	}
	return out;
}

function yaml_parse_scalar(raw) {
	let s = trim('' + (raw == null ? '' : raw));
	let n = length(s);
	if (n == 0 || s == '~' || s == 'null' || s == 'Null' || s == 'NULL')
		return null;
	if (n >= 2 && substr(s, 0, 1) == "'" && substr(s, n - 1, 1) == "'")
		return replace(substr(s, 1, n - 2), "''", "'");
	if (n >= 2 && substr(s, 0, 1) == '"' && substr(s, n - 1, 1) == '"')
		return yaml_unescape_dq(substr(s, 1, n - 2));
	let ls = lc(s);
	if (ls == 'true')
		return true;
	if (ls == 'false')
		return false;
	if (match(s, /^-?[0-9]+$/) != null && n <= 15)
		return int(s);
	return s;
}

function yaml_find_colon(s, allow_no_space) {
	let in_sq = false;
	let in_dq = false;
	let depth = 0;
	let n = length(s);
	for (let i = 0; i < n; i++) {
		let ch = substr(s, i, 1);
		if (in_sq) {
			if (ch == "'") {
				if (i + 1 < n && substr(s, i + 1, 1) == "'")
					i++;
				else
					in_sq = false;
			}
			continue;
		}
		if (in_dq) {
			if (ch == '\\') {
				i++;
				continue;
			}
			if (ch == '"')
				in_dq = false;
			continue;
		}
		if (ch == "'") {
			in_sq = true;
		} else if (ch == '"') {
			in_dq = true;
		} else if (ch == '{' || ch == '[') {
			depth++;
		} else if (ch == '}' || ch == ']') {
			if (depth > 0) depth--;
		} else if (ch == ':' && depth == 0) {
			if (allow_no_space) {
				if (substr(s, i, 3) != '://')
					return i;
			} else {
				if (i == n - 1)
					return i;
				let nx = substr(s, i + 1, 1);
				if (nx == ' ' || nx == '\t')
					return i;
			}
		}
	}
	return -1;
}

function yaml_split_flow(inner) {
	let parts = [];
	let cur = '';
	let depth = 0;
	let in_sq = false;
	let in_dq = false;
	let n = length(inner);
	for (let i = 0; i < n; i++) {
		let ch = substr(inner, i, 1);
		if (in_sq) {
			cur += ch;
			if (ch == "'") {
				if (i + 1 < n && substr(inner, i + 1, 1) == "'") {
					cur += "'";
					i++;
				} else {
					in_sq = false;
				}
			}
			continue;
		}
		if (in_dq) {
			cur += ch;
			if (ch == '\\' && i + 1 < n) {
				cur += substr(inner, i + 1, 1);
				i++;
			} else if (ch == '"') {
				in_dq = false;
			}
			continue;
		}
		if (ch == "'") {
			in_sq = true;
			cur += ch;
		} else if (ch == '"') {
			in_dq = true;
			cur += ch;
		} else if (ch == '{' || ch == '[') {
			depth++;
			cur += ch;
		} else if (ch == '}' || ch == ']') {
			if (depth > 0) depth--;
			cur += ch;
		} else if (ch == ',' && depth == 0) {
			let tp = trim(cur);
			if (tp != '')
				push(parts, tp);
			cur = '';
		} else {
			cur += ch;
		}
	}
	let tail = trim(cur);
	if (tail != '')
		push(parts, tail);
	return parts;
}

function yaml_parse_flow(text) {
	let s = trim('' + (text == null ? '' : text));
	let n = length(s);
	if (n >= 2 && substr(s, 0, 1) == '{' && substr(s, n - 1, 1) == '}') {
		let obj = {};
		let inner = trim(substr(s, 1, n - 2));
		if (inner == '')
			return obj;
		let parts = yaml_split_flow(inner);
		for (let i = 0; i < length(parts); i++) {
			let item = parts[i];
			let col = yaml_find_colon(item, true);
			if (col < 1)
				continue;
			let k = '' + yaml_parse_scalar(substr(item, 0, col));
			let v = trim(substr(item, col + 1));
			obj[k] = yaml_parse_flow(v);
		}
		return obj;
	}
	if (n >= 2 && substr(s, 0, 1) == '[' && substr(s, n - 1, 1) == ']') {
		let arr = [];
		let inner = trim(substr(s, 1, n - 2));
		if (inner == '')
			return arr;
		let parts = yaml_split_flow(inner);
		for (let i = 0; i < length(parts); i++)
			push(arr, yaml_parse_flow(parts[i]));
		return arr;
	}
	return yaml_parse_scalar(s);
}

function yaml_flow_balance(s) {
	let depth = 0;
	let in_sq = false;
	let in_dq = false;
	let n = length(s);
	for (let i = 0; i < n; i++) {
		let ch = substr(s, i, 1);
		if (in_sq) {
			if (ch == "'") {
				if (i + 1 < n && substr(s, i + 1, 1) == "'")
					i++;
				else
					in_sq = false;
			}
			continue;
		}
		if (in_dq) {
			if (ch == '\\') {
				i++;
				continue;
			}
			if (ch == '"')
				in_dq = false;
			continue;
		}
		if (ch == "'") in_sq = true;
		else if (ch == '"') in_dq = true;
		else if (ch == '{' || ch == '[') depth++;
		else if (ch == '}' || ch == ']') depth--;
	}
	return depth;
}

function yaml_preprocess_lines(raw_text) {
	let raw_lines = split(replace('' + (raw_text || ''), '\r', ''), '\n');
	let out = [];
	for (let i = 0; i < length(raw_lines); i++) {
		let line = yaml_strip_comment(raw_lines[i]);
		let indent = 0;
		let n = length(line);
		while (indent < n) {
			let ch = substr(line, indent, 1);
			if (ch == ' ') indent++;
			else if (ch == '\t') indent += 2;
			else break;
		}
		let t = trim(line);
		if (t == '' || t == '---' || t == '...')
			continue;
		let check_part = t;
		if (substr(t, 0, 2) == '- ' || substr(t, 0, 2) == '-\t')
			check_part = trim(substr(t, 1));
		let col = yaml_find_colon(check_part, false);
		let flow_part = (col >= 0) ? trim(substr(check_part, col + 1)) : check_part;
		if (length(flow_part) > 0 && (substr(flow_part, 0, 1) == '{' || substr(flow_part, 0, 1) == '[')) {
			let bal = yaml_flow_balance(flow_part);
			while (bal > 0 && i + 1 < length(raw_lines)) {
				i++;
				let nt = trim(yaml_strip_comment(raw_lines[i]));
				if (nt == '')
					continue;
				t += ' ' + nt;
				bal += yaml_flow_balance(nt);
			}
		}
		push(out, { indent: indent, text: t });
	}
	return out;
}

function yaml_is_seq_line(t) {
	return t == '-' || substr(t, 0, 2) == '- ' || substr(t, 0, 2) == '-\t';
}

function yaml_parse_block(lines, start_idx, min_indent) {
	let total = length(lines);
	if (start_idx >= total)
		return { val: null, next_idx: start_idx };
	let base_indent = lines[start_idx].indent;
	if (base_indent < min_indent)
		return { val: null, next_idx: start_idx };
	let first_text = lines[start_idx].text;

	if (yaml_is_seq_line(first_text)) {
		let arr = [];
		let i = start_idx;
		while (i < total) {
			let ln = lines[i];
			if (ln.indent < base_indent || ln.indent > base_indent)
				break;
			if (!yaml_is_seq_line(ln.text))
				break;
			let dash_len = 1;
			while (dash_len < length(ln.text) && (substr(ln.text, dash_len, 1) == ' ' || substr(ln.text, dash_len, 1) == '\t'))
				dash_len++;
			let rest = trim(substr(ln.text, dash_len));
			if (rest == '') {
				if (i + 1 < total && lines[i + 1].indent > base_indent) {
					let sub = yaml_parse_block(lines, i + 1, base_indent + 1);
					push(arr, sub.val);
					i = sub.next_idx;
				} else {
					push(arr, null);
					i++;
				}
			} else if (substr(rest, 0, 1) == '{' || substr(rest, 0, 1) == '[') {
				push(arr, yaml_parse_flow(rest));
				i++;
			} else {
				let col = yaml_find_colon(rest, false);
				if (col > 0) {
					let item_map_indent = base_indent + dash_len;
					let obj = {};
					let k = '' + yaml_parse_scalar(substr(rest, 0, col));
					let v_raw = trim(substr(rest, col + 1));
					i++;
					if (v_raw == '') {
						if (i < total && (lines[i].indent > item_map_indent || (lines[i].indent == item_map_indent && yaml_is_seq_line(lines[i].text)))) {
							let sub = yaml_parse_block(lines, i, item_map_indent);
							obj[k] = sub.val;
							i = sub.next_idx;
						} else {
							obj[k] = null;
						}
					} else if (substr(v_raw, 0, 1) == '{' || substr(v_raw, 0, 1) == '[') {
						obj[k] = yaml_parse_flow(v_raw);
					} else {
						obj[k] = yaml_parse_scalar(v_raw);
					}
					if (i < total && lines[i].indent > base_indent && !yaml_is_seq_line(lines[i].text) && yaml_find_colon(lines[i].text, false) > 0) {
						let rest_map = yaml_parse_block(lines, i, base_indent + 1);
						if (type(rest_map.val) == 'object') {
							let rks = keys(rest_map.val);
							for (let ri = 0; ri < length(rks); ri++)
								obj[rks[ri]] = rest_map.val[rks[ri]];
						}
						i = rest_map.next_idx;
					}
					push(arr, obj);
				} else {
					push(arr, yaml_parse_scalar(rest));
					i++;
				}
			}
		}
		return { val: arr, next_idx: i };
	}

	if (yaml_find_colon(first_text, false) > 0) {
		let obj = {};
		let i = start_idx;
		while (i < total) {
			let ln = lines[i];
			if (ln.indent < base_indent)
				break;
			if (ln.indent > base_indent) {
				i++;
				continue;
			}
			if (yaml_is_seq_line(ln.text))
				break;
			let col = yaml_find_colon(ln.text, false);
			if (col < 1) {
				i++;
				continue;
			}
			let k = '' + yaml_parse_scalar(substr(ln.text, 0, col));
			let v_raw = trim(substr(ln.text, col + 1));
			i++;
			if (v_raw == '') {
				if (i < total && (lines[i].indent > base_indent || (lines[i].indent == base_indent && yaml_is_seq_line(lines[i].text)))) {
					let sub = yaml_parse_block(lines, i, base_indent);
					obj[k] = sub.val;
					i = sub.next_idx;
				} else {
					obj[k] = null;
				}
			} else if (substr(v_raw, 0, 1) == '{' || substr(v_raw, 0, 1) == '[') {
				obj[k] = yaml_parse_flow(v_raw);
			} else {
				obj[k] = yaml_parse_scalar(v_raw);
			}
		}
		return { val: obj, next_idx: i };
	}

	if (substr(first_text, 0, 1) == '{' || substr(first_text, 0, 1) == '[')
		return { val: yaml_parse_flow(first_text), next_idx: start_idx + 1 };
	return { val: yaml_parse_scalar(first_text), next_idx: start_idx + 1 };
}

function parse_yaml_doc(raw_text) {
	let lines = yaml_preprocess_lines(raw_text);
	if (!length(lines))
		return null;
	return yaml_parse_block(lines, 0, 0).val;
}

function mihomo_norm_keys(val, preserve_headers) {
	if (type(val) == 'array') {
		let out = [];
		for (let i = 0; i < length(val); i++)
			push(out, mihomo_norm_keys(val[i], preserve_headers));
		return out;
	}
	if (type(val) != 'object')
		return val;
	let out = {};
	let ks = keys(val);
	for (let i = 0; i < length(ks); i++) {
		let k = ks[i];
		if (preserve_headers) {
			out[k] = val[k];
		} else {
			let lk = lc(k);
			out[lk] = mihomo_norm_keys(val[k], lk == 'headers');
		}
	}
	return out;
}

function mihomo_parse_mbps(v) {
	if (v == null)
		return 0;
	if (type(v) == 'int')
		return v > 0 ? v : 0;
	let s = trim('' + v);
	let m = match(s, /^([0-9]+)/);
	if (m) {
		let n = int(m[1]);
		if (n > 0)
			return n;
	}
	return 0;
}

function mihomo_str_list(v) {
	if (type(v) == 'array') {
		let out = [];
		for (let i = 0; i < length(v); i++) {
			if (v[i] != null && trim('' + v[i]) != '')
				push(out, trim('' + v[i]));
		}
		return out;
	}
	if (type(v) == 'string' && trim(v) != '')
		return csv(v);
	return [];
}

function mihomo_duration(v) {
	if (v == null || v == '')
		return null;
	if (type(v) == 'int')
		return '' + v + 's';
	let s = trim('' + v);
	if (s == '')
		return null;
	if (match(s, /^[0-9]+$/) != null)
		return s + 's';
	return s;
}

function mihomo_cidr(addr, default_prefix) {
	let s = trim('' + (addr || ''));
	if (s == '')
		return '';
	if (index(s, '/') >= 0)
		return s;
	return s + default_prefix;
}

function clash_proxy_to_outbound(raw_p) {
	if (type(raw_p) != 'object')
		return null;
	let p = mihomo_norm_keys(raw_p, false);
	let t = lc(trim('' + (p.type || '')));
	if (t == '')
		return null;

	let host = trim('' + (p.server || ''));
	let port = 0;
	if (p.port != null && match(trim('' + p.port), /^[0-9]{1,5}$/) != null)
		port = int(p.port);
	if (port == 0 && t == 'ssh')
		port = 22;
	if (port == 0 && t == 'masque')
		port = 443;

	let apply_common = function(ob) {
		if (type(p['dialer-proxy']) == 'string' && trim(p['dialer-proxy']) != '')
			ob.detour = trim(p['dialer-proxy']);
		if (type(p['interface-name']) == 'string' && trim(p['interface-name']) != '')
			ob.bind_interface = trim(p['interface-name']);
		return ob;
	};

	let build_clash_tls = function(force, allow_utls) {
		let ro = (type(p['reality-opts']) == 'object') ? p['reality-opts'] : null;
		let enabled = force || is_true(p.tls) || ro != null;
		if (!enabled)
			return null;
		let tls = { enabled: true };
		let sni = p.servername || p.sni || p.peer || '';
		if (sni != '')
			tls.server_name = '' + sni;
		else if (host != '' && !is_valid_ip(host))
			tls.server_name = host;
		if (is_true(p['skip-cert-verify']))
			tls.insecure = true;
		let alpn = mihomo_str_list(p.alpn);
		if (length(alpn) > 0)
			tls.alpn = alpn;
		if (allow_utls) {
			let fp = p['client-fingerprint'] || p.fingerprint || (ro ? 'chrome' : '');
			if (fp != '' && fp != 'none')
				tls.utls = { enabled: true, fingerprint: '' + fp };
		}
		if (ro) {
			tls.reality = {
				enabled: true,
				public_key: '' + (ro['public-key'] || ''),
				short_id: ro['short-id'] != null ? ('' + ro['short-id']) : ''
			};
		}
		return tls;
	};

	let build_clash_transport = function() {
		let net = lc('' + (p.network || 'tcp'));
		let wo = (type(p['ws-opts']) == 'object') ? p['ws-opts'] : null;
		if (net == 'httpupgrade' || (net == 'ws' && wo && is_true(wo['v2ray-http-upgrade']))) {
			let uo = (type(p['httpupgrade-opts']) == 'object') ? p['httpupgrade-opts'] : (wo || {});
			let tr = { type: 'httpupgrade', path: '' + (uo.path || '/') };
			let uh = (type(uo.headers) == 'object') ? uo.headers : null;
			let hval = uo.host || (uh && (uh.Host || uh.host)) || '';
			if (hval != '')
				tr.host = '' + hval;
			return tr;
		}
		if (net == 'ws') {
			let w = wo || {};
			let tr = { type: 'ws', path: '' + (w.path || '/') };
			let wh = (type(w.headers) == 'object') ? w.headers : null;
			if (wh && (wh.Host || wh.host))
				tr.headers = { Host: '' + (wh.Host || wh.host) };
			if (w['max-early-data'] != null && match('' + w['max-early-data'], /^[0-9]+$/) != null && int(w['max-early-data']) > 0)
				tr.max_early_data = int(w['max-early-data']);
			if (w['early-data-header-name'])
				tr.early_data_header_name = '' + w['early-data-header-name'];
			return tr;
		}
		if (net == 'grpc') {
			let go = (type(p['grpc-opts']) == 'object') ? p['grpc-opts'] : {};
			return { type: 'grpc', service_name: '' + (go['grpc-service-name'] || go['service-name'] || '') };
		}
		if (net == 'h2' || net == 'http') {
			let ho = (type(p['h2-opts']) == 'object') ? p['h2-opts'] : ((type(p['http-opts']) == 'object') ? p['http-opts'] : {});
			let path_v = (type(ho.path) == 'array') ? (ho.path[0] || '/') : (ho.path || '/');
			let tr = { type: 'http', path: '' + path_v };
			let hlist = mihomo_str_list(ho.host);
			if (!length(hlist) && type(ho.headers) == 'object' && (ho.headers.Host || ho.headers.host))
				hlist = mihomo_str_list(ho.headers.Host || ho.headers.host);
			if (length(hlist) > 0)
				tr.host = hlist;
			if (net == 'http' && ho.method)
				tr.method = '' + ho.method;
			return tr;
		}
		if (net == 'xhttp' || net == 'splithttp') {
			let xo = (type(p['xhttp-opts']) == 'object') ? p['xhttp-opts'] : ((type(p['splithttp-opts']) == 'object') ? p['splithttp-opts'] : {});
			let tr = { type: 'xhttp', path: '' + (xo.path || '/') };
			let xh = (type(xo.headers) == 'object') ? xo.headers : null;
			let xhost = xo.host || (xh && (xh.Host || xh.host)) || '';
			if (xhost != '')
				tr.host = '' + xhost;
			if (xo.mode)
				tr.mode = '' + xo.mode;
			return tr;
		}
		return null;
	};

	if (t == 'wireguard' || t == 'wg') {
		if (!p['private-key'] && !p.private_key)
			return null;
		let priv = '' + (p['private-key'] || p.private_key);
		let addrs = [];
		let add_addr = function(v, def_sfx) {
			if (type(v) == 'array') {
				for (let i = 0; i < length(v); i++) {
					let c = mihomo_cidr(v[i], def_sfx);
					if (c != '') push(addrs, c);
				}
			} else if (v != null && trim('' + v) != '') {
				let parts = csv('' + v);
				for (let i = 0; i < length(parts); i++) {
					let c = mihomo_cidr(parts[i], index(parts[i], ':') >= 0 ? '/128' : def_sfx);
					if (c != '') push(addrs, c);
				}
			}
		};
		add_addr(p.ip, '/32');
		add_addr(p.ipv6, '/128');
		add_addr(p.address, '/32');
		add_addr(p.addresses, '/32');

		let peer_list = [];
		let add_wg_peer = function(mp) {
			if (type(mp) != 'object')
				return;
			let psrv = trim('' + (mp.server || mp.address || host || ''));
			let pport = 0;
			if (mp.port != null && match(trim('' + mp.port), /^[0-9]{1,5}$/) != null)
				pport = int(mp.port);
			else
				pport = port;
			let ppub = trim('' + (mp['public-key'] || mp.public_key || ''));
			if (psrv == '' || pport < 1 || pport > 65535 || ppub == '')
				return;
			let aips = mihomo_str_list(mp['allowed-ips'] != null ? mp['allowed-ips'] : mp.allowed_ips);
			if (!length(aips))
				aips = ['0.0.0.0/0', '::/0'];
			let po = {
				address: psrv,
				port: pport,
				public_key: ppub,
				allowed_ips: aips
			};
			let psk = mp['pre-shared-key'] || mp['preshared-key'] || mp.pre_shared_key || '';
			if (psk != '')
				po.pre_shared_key = '' + psk;
			let rsv = (mp.reserved != null) ? mp.reserved : p.reserved;
			if (type(rsv) == 'array' && length(rsv) > 0) {
				let rarr = [];
				for (let ri = 0; ri < length(rsv); ri++)
					push(rarr, int(rsv[ri]));
				po.reserved = rarr;
			} else if (type(rsv) == 'string' && trim(rsv) != '') {
				po.reserved = trim(rsv);
			}
			let pka = mp['persistent-keepalive'] != null ? mp['persistent-keepalive'] : mp.persistent_keepalive_interval;
			if (pka != null && match('' + pka, /^[0-9]+$/) != null && int(pka) > 0)
				po.persistent_keepalive_interval = int(pka);
			push(peer_list, po);
		};

		if (type(p.peers) == 'array' && length(p.peers) > 0) {
			for (let i = 0; i < length(p.peers); i++)
				add_wg_peer(p.peers[i]);
		} else {
			add_wg_peer({
				server: host,
				port: port,
				'public-key': p['public-key'] || p.public_key,
				'pre-shared-key': p['pre-shared-key'] || p['preshared-key'] || p.pre_shared_key,
				'allowed-ips': p['allowed-ips'] || p.allowed_ips,
				reserved: p.reserved,
				'persistent-keepalive': p['persistent-keepalive']
			});
		}
		if (!length(peer_list))
			return null;

		let wg_tag = default_name(p.name ? ('' + p.name) : '', peer_list[0].address, peer_list[0].port);
		let ep = {
			type: 'wireguard',
			tag: wg_tag,
			address: addrs,
			private_key: priv,
			peers: peer_list
		};
		if (p.mtu != null && match('' + p.mtu, /^[0-9]+$/) != null && int(p.mtu) > 0)
			ep.mtu = int(p.mtu);

		let awg = (type(p['amnezia-wg-option']) == 'object') ? p['amnezia-wg-option'] : null;
		if (awg) {
			let amn = {};
			let int_map = [
				['jc', 'jc'], ['jmin', 'jmin'], ['jmax', 'jmax'],
				['s1', 's1'], ['s2', 's2'], ['s3', 's3'], ['s4', 's4'],
				['h1', 'h1'], ['h2', 'h2'], ['h3', 'h3'], ['h4', 'h4'],
				['content-padding-addition', 'content_padding_addition'],
				['rekey-after-time', 'rekey_after_time'],
				['rekey-timeout', 'rekey_timeout'],
				['reject-after-time', 'reject_after_time'],
				['keepalive-timeout', 'keepalive_timeout'],
				['max-handshake-attempts', 'max_handshake_attempts']
			];
			for (let i = 0; i < length(int_map); i++) {
				let mk = int_map[i][0];
				let sk = int_map[i][1];
				if (awg[mk] != null && awg[mk] !== '') {
					let sv = trim('' + awg[mk]);
					if (mk == 'content-padding-addition' || mk == 'rekey-after-time' || mk == 'rekey-timeout' || mk == 'reject-after-time' || mk == 'keepalive-timeout') {
						if (match(sv, /^[0-9]+$/) != null && mk == 'content-padding-addition')
							amn[sk] = int(sv);
						else
							amn[sk] = sv;
					} else if (match(sv, /^-?[0-9]+$/) != null) {
						amn[sk] = int(sv);
					}
				}
			}
			let str_keys = ['i1', 'i2', 'i3', 'i4', 'i5'];
			for (let i = 0; i < length(str_keys); i++) {
				let ik = str_keys[i];
				if (awg[ik] != null && trim('' + awg[ik]) != '')
					amn[ik] = '' + awg[ik];
			}
			if (awg['disable-cookies'] != null)
				amn.disable_cookies = is_true(awg['disable-cookies']);
			if (awg['random-trailers'] != null)
				amn.random_trailers = is_true(awg['random-trailers']);
			if (length(keys(amn)) > 0)
				ep.amnezia = amn;
		}
		return apply_common(ep);
	}

	if (host == '' || port < 1 || port > 65535)
		return null;
	let tag = default_name(p.name ? ('' + p.name) : '', host, port);

	if (t == 'masque') {
		let net = lc(trim('' + (p.network || '')));
		let vhttp = (net == 'h2' || net == 'http2') ? 'h2' : ((net == 'h3' || net == 'http3') ? 'h3' : (p.vhttp ? lc('' + p.vhttp) : ''));
		let has_cf_keys = (p['private-key'] || p['public-key'] || p.ip || p.ipv6);
		let ob = {
			type: 'masque',
			tag: tag,
			profile: p.profile ? ('' + p.profile) : (has_cf_keys ? 'cloudflare' : 'standard'),
			vhttp: vhttp != '' ? vhttp : (has_cf_keys ? 'h3' : 'auto'),
			server: host,
			server_port: port
		};
		if (p.uri)
			ob.uri = '' + p.uri;
		else if (ob.profile == 'cloudflare')
			ob.uri = 'https://cloudflareaccess.com';
		if (p['private-key']) ob.private_key = '' + p['private-key'];
		if (p['public-key']) ob.public_key = '' + p['public-key'];
		if (p.ip) ob.ip = '' + p.ip;
		if (p.ipv6) ob.ipv6 = '' + p.ipv6;
		if (p.mtu != null && match('' + p.mtu, /^[0-9]+$/) != null && int(p.mtu) > 0)
			ob.mtu = int(p.mtu);
		let has_tls_opts = (p.sni || p.servername || p.peer || is_true(p.tls) || is_true(p['skip-cert-verify']) || p.alpn != null || ob.profile == 'standard');
		if (has_tls_opts) {
			let tls = build_clash_tls(true, false);
			if (ob.profile == 'standard' && !tls.alpn)
				tls.alpn = ['h3', 'h2'];
			ob.tls = tls;
		}
		return apply_common(ob);
	}

	if (t == 'vless') {
		if (!p.uuid) return null;
		let ob = { type: 'vless', tag: tag, server: host, server_port: port, uuid: '' + p.uuid };
		if (p.flow) ob.flow = '' + p.flow;
		let pe = p['packet-encoding'];
		if (pe && pe != 'none') ob.packet_encoding = '' + pe;
		let tls = build_clash_tls(false, true);
		if (tls) ob.tls = tls;
		let tr = build_clash_transport();
		if (tr) ob.transport = tr;
		return apply_common(ob);
	}
	if (t == 'vmess') {
		if (!p.uuid) return null;
		let ob = {
			type: 'vmess', tag: tag, server: host, server_port: port,
			uuid: '' + p.uuid,
			security: p.cipher ? ('' + p.cipher) : 'auto',
			alter_id: int(p.alterid != null ? p.alterid : 0)
		};
		let pe = p['packet-encoding'];
		if (pe && pe != 'none') ob.packet_encoding = '' + pe;
		let tls = build_clash_tls(false, true);
		if (tls) ob.tls = tls;
		let tr = build_clash_transport();
		if (tr) ob.transport = tr;
		return apply_common(ob);
	}
	if (t == 'trojan') {
		if (!p.password) return null;
		let ob = { type: 'trojan', tag: tag, server: host, server_port: port, password: '' + p.password };
		ob.tls = build_clash_tls(true, true);
		let tr = build_clash_transport();
		if (tr) ob.transport = tr;
		return apply_common(ob);
	}
	if (t == 'ss' || t == 'shadowsocks') {
		let method = p.cipher || p.method || '';
		if (method == '' || !p.password) return null;
		let ob = {
			type: 'shadowsocks', tag: tag, server: host, server_port: port,
			method: '' + method, password: '' + p.password
		};
		if (p.plugin) {
			let pl = '' + p.plugin;
			if (pl == 'obfs')
				pl = 'obfs-local';
			ob.plugin = pl;
			let po = p['plugin-opts'];
			if (type(po) == 'string' && trim(po) != '') {
				ob.plugin_opts = trim(po);
			} else if (type(po) == 'object') {
				let parts = [];
				let pks = keys(po);
				for (let i = 0; i < length(pks); i++) {
					let pk = pks[i];
					let pv = po[pk];
					if (pv == null || pv === false)
						continue;
					if (pl == 'obfs-local') {
						if (pk == 'mode') push(parts, 'obfs=' + pv);
						else if (pk == 'host') push(parts, 'obfs-host=' + pv);
						else if (pv === true) push(parts, pk);
						else push(parts, pk + '=' + pv);
					} else {
						if (pv === true) push(parts, pk);
						else push(parts, pk + '=' + pv);
					}
				}
				if (length(parts) > 0)
					ob.plugin_opts = join(';', parts);
			}
		}
		return apply_common(ob);
	}
	if (t == 'hysteria2' || t == 'hy2') {
		if (!p.password) return null;
		let ob = { type: 'hysteria2', tag: tag, server: host, server_port: port, password: '' + p.password };
		let up = mihomo_parse_mbps(p.up != null ? p.up : (p['up-mbps'] != null ? p['up-mbps'] : p.up_mbps));
		let down = mihomo_parse_mbps(p.down != null ? p.down : (p['down-mbps'] != null ? p['down-mbps'] : p.down_mbps));
		if (up > 0) ob.up_mbps = up;
		if (down > 0) ob.down_mbps = down;
		if (p.obfs && lc('' + p.obfs) != 'none')
			ob.obfs = { type: '' + p.obfs, password: '' + (p['obfs-password'] || '') };
		ob.tls = build_clash_tls(true, false);
		if (!ob.tls.alpn) ob.tls.alpn = ['h3'];
		return apply_common(ob);
	}
	if (t == 'hysteria' || t == 'hy') {
		let ob = { type: 'hysteria', tag: tag, server: host, server_port: port };
		let auth = p['auth-str'] || p.auth_str || p.auth || '';
		if (auth != '') ob.auth_str = '' + auth;
		let up = mihomo_parse_mbps(p.up != null ? p.up : (p['up-mbps'] != null ? p['up-mbps'] : p.up_mbps));
		let down = mihomo_parse_mbps(p.down != null ? p.down : (p['down-mbps'] != null ? p['down-mbps'] : p.down_mbps));
		ob.up_mbps = up > 0 ? up : 10;
		ob.down_mbps = down > 0 ? down : 50;
		if (p['obfs-str'] || (p.obfs && lc('' + p.obfs) != 'none' && lc('' + p.obfs) != 'xplus'))
			ob.obfs = '' + (p['obfs-str'] || p.obfs);
		if (p.protocol) ob.protocol = '' + p.protocol;
		if (p['recv-window-conn'] != null && int(p['recv-window-conn']) > 0)
			ob.recv_window_conn = int(p['recv-window-conn']);
		if (p['recv-window'] != null && int(p['recv-window']) > 0)
			ob.recv_window = int(p['recv-window']);
		if (is_true(p['disable-mtu-discovery']) || is_true(p.disable_mtu_discovery))
			ob.disable_mtu_discovery = true;
		ob.tls = build_clash_tls(true, false);
		if (!ob.tls.alpn) ob.tls.alpn = ['h3'];
		return apply_common(ob);
	}
	if (t == 'tuic') {
		if (!p.uuid) return null;
		let ob = {
			type: 'tuic', tag: tag, server: host, server_port: port,
			uuid: '' + p.uuid, password: '' + (p.password || '')
		};
		let cc = p['congestion-controller'] || p['congestion-control'] || p.congestion_control;
		if (cc) ob.congestion_control = '' + cc;
		let ur = p['udp-relay-mode'] || p.udp_relay_mode;
		if (ur) ob.udp_relay_mode = '' + ur;
		if (is_true(p['zero-rtt-handshake']))
			ob.zero_rtt_handshake = true;
		if (p['heartbeat-interval'] != null) {
			let hb = p['heartbeat-interval'];
			if (type(hb) == 'int' && hb >= 1000) ob.heartbeat = '' + int(hb / 1000) + 's';
			else if ('' + hb != '') ob.heartbeat = '' + hb;
		}
		ob.tls = build_clash_tls(true, false);
		return apply_common(ob);
	}
	if (t == 'anytls') {
		if (!p.password) return null;
		let ob = {
			type: 'anytls', tag: tag, server: host, server_port: port,
			password: '' + p.password
		};
		let chk = mihomo_duration(p['idle-session-check-interval'] != null ? p['idle-session-check-interval'] : p.idle_session_check_interval);
		if (chk != null) ob.idle_session_check_interval = chk;
		let ito = mihomo_duration(p['idle-session-timeout'] != null ? p['idle-session-timeout'] : p.idle_session_timeout);
		if (ito != null) ob.idle_session_timeout = ito;
		let mis = p['min-idle-session'] != null ? p['min-idle-session'] : p.min_idle_session;
		if (mis != null && match('' + mis, /^[0-9]+$/) != null)
			ob.min_idle_session = int(mis);
		ob.tls = build_clash_tls(true, true);
		return apply_common(ob);
	}
	if (t == 'socks5' || t == 'socks' || t == 'http' || t == 'https') {
		let ob = { type: (t == 'http' || t == 'https') ? 'http' : 'socks', tag: tag, server: host, server_port: port };
		if (ob.type == 'socks') ob.version = '5';
		if (p.username) ob.username = '' + p.username;
		if (p.password) ob.password = '' + p.password;
		let tls = build_clash_tls(t == 'https', true);
		if (tls) ob.tls = tls;
		return apply_common(ob);
	}
	if (t == 'ssh') {
		let ob = { type: 'ssh', tag: tag, server: host, server_port: port };
		if (p.username || p.user) ob.user = '' + (p.username || p.user);
		if (p.password) ob.password = '' + p.password;
		if (p['private-key']) ob.private_key = '' + p['private-key'];
		if (p['private-key-passphrase']) ob.private_key_passphrase = '' + p['private-key-passphrase'];
		let hk = mihomo_str_list(p['host-key']);
		if (length(hk)) ob.host_key = hk;
		let hka = mihomo_str_list(p['host-key-algorithms']);
		if (length(hka)) ob.host_key_algorithms = hka;
		if (p['client-version']) ob.client_version = '' + p['client-version'];
		return apply_common(ob);
	}
	return null;
}

function parse_clash_payload(body, res) {
	// Support JSON Clash payload { proxies: [...] } as well as YAML proxies: or single/list proxy YAML
	let trimmed = trim('' + (body || ''));
	let first = substr(trimmed, 0, 1);
	if (first == '{') {
		let j = null;
		try { j = json(trimmed); } catch (e) { j = null; }
		if (type(j) == 'object' && type(j.proxies) == 'array') {
			res.format = 'clash-json';
			for (let i = 0; i < length(j.proxies); i++) {
				let ob = clash_proxy_to_outbound(j.proxies[i]);
				if (ob) push(res.outbounds, ob);
			}
			res.ok = length(res.outbounds) > 0;
			return true;
		}
		return false;
	}
	let doc = parse_yaml_doc(trimmed);
	let entries = null;
	if (type(doc) == 'object') {
		if (type(doc.proxies) == 'array') {
			entries = doc.proxies;
		} else if (type(doc.Proxies) == 'array') {
			entries = doc.Proxies;
		} else {
			let norm = mihomo_norm_keys(doc, false);
			if (type(norm.proxies) == 'array')
				entries = norm.proxies;
			else if (norm.type != null)
				entries = [doc];
		}
	} else if (type(doc) == 'array') {
		entries = doc;
	}
	if (!entries || !length(entries))
		return false;
	res.format = 'clash-yaml';
	for (let i = 0; i < length(entries); i++) {
		let ob = clash_proxy_to_outbound(entries[i]);
		if (ob)
			push(res.outbounds, ob);
	}
	res.ok = length(res.outbounds) > 0;
	return true;
}

function looks_like_mihomo_yaml(raw) {
	if (match(raw, /(^|\n)[ \t]*proxies:[ \t]*(#[^\n]*)?(\r?\n|$)/i) != null)
		return true;
	if (match(raw, /^[A-Za-z0-9+.-]+:\/\//) != null)
		return false;
	if (match(raw, /(^|\n)[ \t]*(-[ \t]+)?type:[ \t]*[A-Za-z0-9_-]+/i) != null &&
		match(raw, /(^|\n)[ \t]*(-[ \t]+)?(server|peers):/i) != null)
		return true;
	if (match(raw, /(^|\n)[ \t]*-[ \t]*\{[^\n]*type[ \t]*:/i) != null)
		return true;
	return false;
}

// ---------- public API ----------

function parse_proxy_uri(raw) {
	if (type(raw) != 'string')
		return fail('input is not a string');
	raw = trim(raw);
	if (raw == '')
		return fail('empty input');
	if (substr(raw, 0, 1) == '{')
		return parse_raw_json(raw);
	if (index(raw, '[Interface]') >= 0 || index(raw, '[interface]') >= 0)
		return parse_wg_conf(raw);
	if (looks_like_mihomo_yaml(raw)) {
		let yres = { ok: false, format: 'unknown', outbounds: [], errors: [] };
		if (!parse_clash_payload(raw, yres) || !length(yres.outbounds))
			return fail('mihomo-yaml: no supported proxy nodes found');
		let first = yres.outbounds[0];
		let info = extract_json_convenience(first);
		let meta = {
			format: 'mihomo-yaml',
			count: length(yres.outbounds),
			kind: info.is_endpoint ? 'endpoint' : 'outbound',
			raw_json: info.raw_json
		};
		if (info.is_endpoint)
			meta.endpoint = first;
		let out = done(info.type, info.name, first, meta);
		out.outbounds = yres.outbounds;
		out.raw_json = info.raw_json;
		out.server = info.server;
		out.server_port = info.server_port;
		return out;
	}
	let p = index(raw, '://');
	if (p < 1)
		return fail('unsupported or malformed URI');
	let scheme = lc(substr(raw, 0, p));
	if (scheme == 'vmess')
		return parse_vmess(raw);
	if (scheme == 'ss')
		return parse_ss(raw);
	let u = split_url(raw);
	if (!u.ok && !(scheme == 'hysteria2' || scheme == 'hy2'))
		return fail('malformed URI');
	if (scheme == 'vless') return parse_vless(u);
	if (scheme == 'trojan') return parse_trojan(u);
	if (scheme == 'hysteria2' || scheme == 'hy2') return parse_hy2(u);
	if (scheme == 'hysteria' || scheme == 'hy') return parse_hysteria(u);
	if (scheme == 'anytls') return parse_anytls(u);
	if (scheme == 'ssh') return parse_ssh(u);
	if (scheme == 'trusttunnel') return parse_trusttunnel(u);
	if (scheme == 'tuic') return parse_tuic(u);
	if (scheme == 'socks' || scheme == 'socks5' || scheme == 'socks4' || scheme == 'http' || scheme == 'https')
		return parse_socks_http(u);
	return fail('unsupported scheme: ' + scheme);
}

function parse_userinfo_header(headers_str) {
	let info = {};
	if (type(headers_str) != 'string')
		return info;
	let lines = split(replace(headers_str, '\r', ''), '\n');
	for (let i = 0; i < length(lines); i++) {
		let m = match(lines[i], /^[Ss]ubscription-[Uu]serinfo:[ \t]*(.*)$/);
		if (!m)
			continue;
		let parts = split(m[1], ';');
		for (let j = 0; j < length(parts); j++) {
			let kv = match(trim(parts[j]), /^([A-Za-z_]+)=([0-9]+)$/);
			if (kv)
				info[lc(kv[1])] = int(kv[2]);
		}
	}
	return info;
}

function parse_uri_lines(text, outbounds, errors) {
	let lines = split(replace(text, '\r', ''), '\n');
	let n = 0;
	for (let i = 0; i < length(lines); i++) {
		let l = trim(lines[i]);
		if (l == '' || substr(l, 0, 1) == '#' || index(l, '://') < 1)
			continue;
		n++;
		let r = parse_proxy_uri(l);
		if (r.ok)
			push(outbounds, r.outbound);
		else
			push(errors, { line: i + 1, error: r.error });
	}
	return n;
}

function parse_singbox_json_body(body, res) {
	let j = null;
	try { j = json(body); } catch (e) { j = null; }
	let lists = [];
	if (type(j) == 'object' && (type(j.outbounds) == 'array' || type(j.endpoints) == 'array')) {
		if (type(j.outbounds) == 'array')
			push(lists, j.outbounds);
		if (type(j.endpoints) == 'array')
			push(lists, j.endpoints);
	} else if (type(j) == 'array') {
		push(lists, j);
	} else if (type(j) == 'object' && type(j.type) == 'string' && trim(j.type) != '' && !NON_PROXY_TYPES[lc(trim(j.type))]) {
		push(lists, [j]);
	}
	if (!length(lists))
		return false;
	res.format = 'singbox-json';
	for (let li = 0; li < length(lists); li++) {
		let list = lists[li];
		for (let i = 0; i < length(list); i++) {
			let o = list[i];
			if (type(o) != 'object' || type(o.type) != 'string' || trim(o.type) == '')
				continue;
			if (NON_PROXY_TYPES[lc(trim(o.type))])
				continue;
			if (!o.tag || trim('' + o.tag) == '') {
				let info = extract_json_convenience(o);
				let clone = json(sprintf('%J', o));
				clone.tag = info.name;
				push(res.outbounds, clone);
			} else {
				push(res.outbounds, o);
			}
		}
	}
	res.ok = length(res.outbounds) > 0;
	if (!res.ok)
		push(res.errors, { error: 'singbox-json: no proxy outbounds found' });
	return true;
}

function parse_subscription_payload(raw_body, headers_str, format_hint) {
	let res = { ok: false, format: 'unknown', outbounds: [], sub_info: parse_userinfo_header(headers_str), errors: [] };
	if (type(raw_body) != 'string' || trim(raw_body) == '') {
		push(res.errors, { error: 'empty body' });
		return res;
	}
	let body = trim(raw_body);
	let fmt = (type(format_hint) == 'string' && trim(format_hint) != '') ? lc(trim(format_hint)) : 'auto';

	if (fmt == 'singbox') {
		if (!parse_singbox_json_body(body, res))
			push(res.errors, { error: 'singbox: JSON without outbounds array' });
		return res;
	}

	if (fmt == 'base64') {
		let dec = base64_decode(body);
		if (dec == null || trim(dec) == '') {
			push(res.errors, { error: 'base64: invalid base64 payload' });
			return res;
		}
		let dbody = trim(dec);
		let dfirst = substr(dbody, 0, 1);
		if (dfirst == '{' || dfirst == '[') {
			if (parse_singbox_json_body(dbody, res))
				return res;
			if (parse_clash_payload(dbody, res))
				return res;
		}
		if (looks_like_mihomo_yaml(dbody) && parse_clash_payload(dbody, res))
			return res;
		if (index(dbody, '://') >= 0) {
			res.format = 'base64-uri-list';
			parse_uri_lines(dbody, res.outbounds, res.errors);
			res.ok = length(res.outbounds) > 0;
			return res;
		}
		push(res.errors, { error: 'base64: decoded payload contains no recognized proxy URIs or Clash/sing-box nodes' });
		return res;
	}

	if (fmt == 'clash') {
		if (parse_clash_payload(body, res)) {
			if (!res.ok)
				push(res.errors, { error: 'clash: no supported proxies found' });
			return res;
		}
		push(res.errors, { error: 'clash: proxies section not found' });
		return res;
	}

	// Auto-detect
	let first = substr(body, 0, 1);
	if (first == '{' || first == '[') {
		if (parse_singbox_json_body(body, res))
			return res;
		if (parse_clash_payload(body, res))
			return res;
		push(res.errors, { error: 'JSON without outbounds or proxies array' });
		return res;
	}
	if (index(body, '[Interface]') >= 0) {
		let r = parse_proxy_uri(body);
		res.format = 'wireguard-conf';
		if (r.ok)
			push(res.outbounds, r.outbound);
		else
			push(res.errors, { error: r.error });
		res.ok = r.ok;
		return res;
	}
	if (looks_like_mihomo_yaml(body) && parse_clash_payload(body, res))
		return res;
	if (index(body, '://') >= 0) {
		res.format = 'uri-list';
		parse_uri_lines(body, res.outbounds, res.errors);
		res.ok = length(res.outbounds) > 0;
		return res;
	}
	let dec = base64_decode(body);
	if (dec == null) {
		push(res.errors, { error: 'not a recognized subscription format' });
		return res;
	}
	let dbody = trim(dec);
	let dfirst = substr(dbody, 0, 1);
	if (dfirst == '{' || dfirst == '[') {
		if (parse_singbox_json_body(dbody, res))
			return res;
		if (parse_clash_payload(dbody, res))
			return res;
	}
	if (looks_like_mihomo_yaml(dbody) && parse_clash_payload(dbody, res))
		return res;
	if (index(dbody, '://') >= 0) {
		res.format = 'base64-uri-list';
		parse_uri_lines(dbody, res.outbounds, res.errors);
		res.ok = length(res.outbounds) > 0;
		return res;
	}
	push(res.errors, { error: 'not a recognized subscription format' });
	return res;
}

export { parse_proxy_uri, parse_subscription_payload };
