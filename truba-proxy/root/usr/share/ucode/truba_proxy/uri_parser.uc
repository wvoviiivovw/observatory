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

// ---------- public API ----------

export function parse_proxy_uri(raw) {
	if (type(raw) != 'string')
		return fail('input is not a string');
	raw = trim(raw);
	if (raw == '')
		return fail('empty input');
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

const NON_PROXY_TYPES = { selector: 1, urltest: 1, direct: 1, block: 1, dns: 1 };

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

export function parse_subscription_payload(raw_body, headers_str) {
	let res = { ok: false, format: 'unknown', outbounds: [], sub_info: parse_userinfo_header(headers_str), errors: [] };
	if (type(raw_body) != 'string' || trim(raw_body) == '') {
		push(res.errors, { error: 'empty body' });
		return res;
	}
	let body = trim(raw_body);
	let first = substr(body, 0, 1);
	if (first == '{' || first == '[') {
		let j = null;
		try { j = json(body); } catch (e) { j = null; }
		let list = null;
		if (type(j) == 'object' && type(j.outbounds) == 'array')
			list = j.outbounds;
		else if (type(j) == 'array')
			list = j;
		if (list == null) {
			push(res.errors, { error: 'JSON without outbounds array' });
			return res;
		}
		res.format = 'singbox-json';
		for (let i = 0; i < length(list); i++) {
			let o = list[i];
			if (type(o) == 'object' && o.type && !NON_PROXY_TYPES[o.type] && o.tag)
				push(res.outbounds, o);
		}
		res.ok = length(res.outbounds) > 0;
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
	if (index(body, '://') >= 0) {
		res.format = 'uri-list';
		parse_uri_lines(body, res.outbounds, res.errors);
		res.ok = length(res.outbounds) > 0;
		return res;
	}
	let dec = base64_decode(body);
	if (dec == null || index(dec, '://') < 0) {
		push(res.errors, { error: 'not a recognized subscription format' });
		return res;
	}
	res.format = 'base64-uri-list';
	parse_uri_lines(dec, res.outbounds, res.errors);
	res.ok = length(res.outbounds) > 0;
	return res;
}
