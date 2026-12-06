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

function yaml_unquote(s) {
	s = trim('' + (s == null ? '' : s));
	let n = length(s);
	if (n >= 2) {
		let f = substr(s, 0, 1);
		let l = substr(s, n - 1, 1);
		if ((f == '"' && l == '"') || (f == "'" && l == "'"))
			return substr(s, 1, n - 2);
	}
	return s;
}

function parse_flow_map(text) {
	let obj = {};
	let s = trim(text);
	if (length(s) >= 2 && substr(s, 0, 1) == '{' && substr(s, length(s) - 1, 1) == '}')
		s = trim(substr(s, 1, length(s) - 2));
	if (s == '')
		return obj;
	let parts = [];
	let cur = '';
	let depth = 0;
	let in_q = '';
	let n = length(s);
	for (let i = 0; i < n; i++) {
		let ch = substr(s, i, 1);
		if (in_q != '') {
			cur += ch;
			if (ch == in_q && (i == 0 || substr(s, i - 1, 1) != '\\'))
				in_q = '';
			continue;
		}
		if (ch == '"' || ch == "'") {
			in_q = ch;
			cur += ch;
		} else if (ch == '{' || ch == '[') {
			depth++;
			cur += ch;
		} else if (ch == '}' || ch == ']') {
			if (depth > 0) depth--;
			cur += ch;
		} else if (ch == ',' && depth == 0) {
			push(parts, cur);
			cur = '';
		} else {
			cur += ch;
		}
	}
	if (trim(cur) != '')
		push(parts, cur);
	for (let i = 0; i < length(parts); i++) {
		let item = trim(parts[i]);
		let col = index(item, ':');
		if (col < 1)
			continue;
		let k = lc(yaml_unquote(substr(item, 0, col)));
		let v = trim(substr(item, col + 1));
		if (substr(v, 0, 1) == '{' && substr(v, length(v) - 1, 1) == '}')
			obj[k] = parse_flow_map(v);
		else if (substr(v, 0, 1) == '[' && substr(v, length(v) - 1, 1) == ']') {
			let inner = trim(substr(v, 1, length(v) - 2));
			let arr = [];
			if (inner != '') {
				let a = split(inner, ',');
				for (let j = 0; j < length(a); j++) {
					let av = yaml_unquote(a[j]);
					if (av != '') push(arr, av);
				}
			}
			obj[k] = arr;
		} else {
			obj[k] = yaml_unquote(v);
		}
	}
	return obj;
}

function clash_proxy_to_outbound(p) {
	if (type(p) != 'object')
		return null;
	let t = lc('' + (p.type || ''));
	let host = '' + (p.server || '');
	let port = int(p.port || 0);
	if (t == '' || host == '' || port < 1 || port > 65535)
		return null;
	let tag = default_name(p.name ? ('' + p.name) : '', host, port);

	let build_clash_tls = function(force) {
		let ro = (type(p['reality-opts']) == 'object') ? p['reality-opts'] : null;
		let enabled = force || is_true(p.tls) || ro != null;
		if (!enabled)
			return null;
		let tls = { enabled: true };
		let sni = p.servername || p.sni || p.peer || '';
		if (sni != '')
			tls.server_name = '' + sni;
		else if (!is_valid_ip(host))
			tls.server_name = host;
		if (is_true(p['skip-cert-verify']))
			tls.insecure = true;
		if (type(p.alpn) == 'array' && length(p.alpn) > 0)
			tls.alpn = p.alpn;
		let fp = p['client-fingerprint'] || (ro ? 'chrome' : '');
		if (fp != '' && fp != 'none')
			tls.utls = { enabled: true, fingerprint: '' + fp };
		if (ro) {
			tls.reality = {
				enabled: true,
				public_key: '' + (ro['public-key'] || ''),
				short_id: '' + (ro['short-id'] || '')
			};
		}
		return tls;
	};

	let build_clash_transport = function() {
		let net = lc('' + (p.network || 'tcp'));
		if (net == 'ws') {
			let wo = (type(p['ws-opts']) == 'object') ? p['ws-opts'] : {};
			let tr = { type: 'ws', path: '' + (wo.path || '/') };
			let wh = (type(wo.headers) == 'object') ? wo.headers : null;
			if (wh && (wh.host || wh.Host))
				tr.headers = { Host: '' + (wh.Host || wh.host) };
			return tr;
		}
		if (net == 'grpc') {
			let go = (type(p['grpc-opts']) == 'object') ? p['grpc-opts'] : {};
			return { type: 'grpc', service_name: '' + (go['grpc-service-name'] || go['service-name'] || '') };
		}
		if (net == 'h2' || net == 'http') {
			let ho = (type(p['h2-opts']) == 'object') ? p['h2-opts'] : {};
			let tr = { type: 'http', path: '' + (ho.path || '/') };
			if (type(ho.host) == 'array' && length(ho.host) > 0)
				tr.host = ho.host;
			else if (type(ho.host) == 'string' && ho.host != '')
				tr.host = [ho.host];
			return tr;
		}
		return null;
	};

	if (t == 'vless') {
		if (!p.uuid) return null;
		let ob = { type: 'vless', tag: tag, server: host, server_port: port, uuid: '' + p.uuid };
		if (p.flow) ob.flow = '' + p.flow;
		let tls = build_clash_tls(false);
		if (tls) ob.tls = tls;
		let tr = build_clash_transport();
		if (tr) ob.transport = tr;
		return ob;
	}
	if (t == 'vmess') {
		if (!p.uuid) return null;
		let ob = {
			type: 'vmess', tag: tag, server: host, server_port: port,
			uuid: '' + p.uuid,
			security: p.cipher ? ('' + p.cipher) : 'auto',
			alter_id: int(p.alterid || p.alterId || 0)
		};
		let tls = build_clash_tls(false);
		if (tls) ob.tls = tls;
		let tr = build_clash_transport();
		if (tr) ob.transport = tr;
		return ob;
	}
	if (t == 'trojan') {
		if (!p.password) return null;
		let ob = { type: 'trojan', tag: tag, server: host, server_port: port, password: '' + p.password };
		ob.tls = build_clash_tls(true);
		let tr = build_clash_transport();
		if (tr) ob.transport = tr;
		return ob;
	}
	if (t == 'ss') {
		if (!p.cipher || !p.password) return null;
		return {
			type: 'shadowsocks', tag: tag, server: host, server_port: port,
			method: '' + p.cipher, password: '' + p.password
		};
	}
	if (t == 'hysteria2') {
		if (!p.password) return null;
		let ob = { type: 'hysteria2', tag: tag, server: host, server_port: port, password: '' + p.password };
		if (p.obfs && p.obfs != 'none')
			ob.obfs = { type: '' + p.obfs, password: '' + (p['obfs-password'] || '') };
		ob.tls = build_clash_tls(true);
		if (!ob.tls.alpn) ob.tls.alpn = ['h3'];
		return ob;
	}
	if (t == 'tuic') {
		if (!p.uuid) return null;
		let ob = {
			type: 'tuic', tag: tag, server: host, server_port: port,
			uuid: '' + p.uuid, password: '' + (p.password || '')
		};
		if (p['congestion-controller']) ob.congestion_control = '' + p['congestion-controller'];
		if (p['udp-relay-mode']) ob.udp_relay_mode = '' + p['udp-relay-mode'];
		ob.tls = build_clash_tls(true);
		return ob;
	}
	if (t == 'socks5' || t == 'socks' || t == 'http') {
		let ob = { type: (t == 'http') ? 'http' : 'socks', tag: tag, server: host, server_port: port };
		if (ob.type == 'socks') ob.version = '5';
		if (p.username) ob.username = '' + p.username;
		if (p.password) ob.password = '' + p.password;
		let tls = build_clash_tls(false);
		if (tls) ob.tls = tls;
		return ob;
	}
	return null;
}

function parse_clash_payload(body, res) {
	// Support JSON Clash payload { proxies: [...] } as well as YAML proxies:
	let first = substr(body, 0, 1);
	if (first == '{') {
		let j = null;
		try { j = json(body); } catch (e) { j = null; }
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
	let lines = split(replace(body, '\r', ''), '\n');
	let in_proxies = false;
	let entries = [];
	let cur = null;
	let sub_key = null;
	let sub_indent = -1;
	for (let i = 0; i < length(lines); i++) {
		let raw = lines[i];
		let tline = trim(raw);
		if (tline == '' || substr(tline, 0, 1) == '#')
			continue;
		let indent = 0;
		while (indent < length(raw) && (substr(raw, indent, 1) == ' ' || substr(raw, indent, 1) == '\t'))
			indent++;
		if (indent == 0 && match(tline, /^[A-Za-z0-9_-]+:/)) {
			if (match(tline, /^proxies:[ \t]*$/)) {
				in_proxies = true;
				continue;
			}
			if (in_proxies)
				break;
			continue;
		}
		if (!in_proxies)
			continue;
		if (substr(tline, 0, 2) == '- ') {
			let rest = trim(substr(tline, 2));
			sub_key = null;
			sub_indent = -1;
			if (substr(rest, 0, 1) == '{') {
				cur = parse_flow_map(rest);
				push(entries, cur);
				cur = null;
			} else {
				cur = {};
				push(entries, cur);
				let col = index(rest, ':');
				if (col > 0) {
					let k = lc(yaml_unquote(substr(rest, 0, col)));
					let v = trim(substr(rest, col + 1));
					if (v == '') {
						cur[k] = {};
						sub_key = k;
						sub_indent = indent + 2;
					} else {
						cur[k] = yaml_unquote(v);
					}
				}
			}
		} else if (cur != null) {
			let col = index(tline, ':');
			if (col < 1)
				continue;
			let k = lc(yaml_unquote(substr(tline, 0, col)));
			let v = trim(substr(tline, col + 1));
			if (sub_key != null && indent > sub_indent) {
				if (type(cur[sub_key]) != 'object')
					cur[sub_key] = {};
				if (substr(v, 0, 1) == '{' && substr(v, length(v) - 1, 1) == '}')
					cur[sub_key][k] = parse_flow_map(v);
				else
					cur[sub_key][k] = yaml_unquote(v);
			} else {
				sub_key = null;
				sub_indent = -1;
				if (v == '') {
					cur[k] = {};
					sub_key = k;
					sub_indent = indent;
				} else if (substr(v, 0, 1) == '{' && substr(v, length(v) - 1, 1) == '}') {
					cur[k] = parse_flow_map(v);
				} else {
					cur[k] = yaml_unquote(v);
				}
			}
		}
	}
	if (!length(entries))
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
		if (match(dbody, /(^|\n)proxies:[ \t]*(\r?\n|$)/) != null && parse_clash_payload(dbody, res))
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
	if (match(body, /(^|\n)proxies:[ \t]*(\r?\n|$)/) != null && parse_clash_payload(body, res))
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
	if (index(dbody, '://') >= 0) {
		res.format = 'base64-uri-list';
		parse_uri_lines(dbody, res.outbounds, res.errors);
		res.ok = length(res.outbounds) > 0;
		return res;
	}
	if (match(dbody, /(^|\n)proxies:[ \t]*(\r?\n|$)/) != null && parse_clash_payload(dbody, res))
		return res;
	push(res.errors, { error: 'not a recognized subscription format' });
	return res;
}

export { parse_proxy_uri, parse_subscription_payload };
