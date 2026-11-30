'use strict';

import * as fs from 'fs';
import * as uci from 'uci';
import { DEFAULT_HISTORY_PATH, HISTORY_FLUSH_SEC, MAX_BUCKETS_1D, MAX_BUCKETS_1H, MAX_BUCKETS_5M, MAX_BUCKET_CLIENTS, MAX_BUCKET_DOMAINS, MAX_BUCKET_UPLINKS, S } from 'observatory.state';
import { ensure_uci_file, parent_dirname, validate_history_path } from 'observatory.common';
function get_history_path() {
	ensure_uci_file();
	let cur = uci.cursor();
	let hp = cur.get('observatory', 'settings', 'history_path');
	if (!hp || trim('' + hp) == '') {
		cur.foreach('observatory', 'main', function(s) {
			if ((!hp || trim('' + hp) == '') && s.history_path)
				hp = '' + s.history_path;
		});
	}
	if (hp) {
		hp = trim('' + hp);
		if (validate_history_path(hp))
			return hp;
	}
	return DEFAULT_HISTORY_PATH;
}

function empty_history_state() {
	return {
		series_5m: [],
		series_1h: [],
		series_1d: []
	};
}

function sanitize_series(arr, max_len) {
	if (type(arr) != 'array')
		return [];
	let out = [];
	for (let i = 0; i < length(arr); i++) {
		let b = arr[i];
		if (type(b) != 'object' || b.ts == null)
			continue;
		push(out, {
			ts: int(b.ts),
			rx_bytes: int(b.rx_bytes || 0),
			tx_bytes: int(b.tx_bytes || 0),
			clients: (type(b.clients) == 'object') ? b.clients : {},
			uplinks: (type(b.uplinks) == 'object') ? b.uplinks : {},
			domains: (type(b.domains) == 'object') ? b.domains : {}
		});
	}
	sort(out, function(a, b) { return a.ts - b.ts; });
	if (length(out) > max_len)
		out = slice(out, length(out) - max_len);
	return out;
}

function ensure_history_loaded(path) {
	if (S.history_loaded && S.history_loaded_path == path)
		return;
	S.history_state = empty_history_state();
	if (fs.access(path, 'r')) {
		let st = fs.stat(path);
		if (st && st.type == 'file' && st.size > 0 && st.size <= 2097152) {
			let raw = fs.readfile(path);
			if (raw && trim(raw) != '') {
				let parsed = null;
				try {
					parsed = json(trim(raw));
				} catch (e) {
					parsed = null;
				}
				if (type(parsed) == 'object') {
					S.history_state = {
						series_5m: sanitize_series(parsed.series_5m, MAX_BUCKETS_5M),
						series_1h: sanitize_series(parsed.series_1h, MAX_BUCKETS_1H),
						series_1d: sanitize_series(parsed.series_1d, MAX_BUCKETS_1D)
					};
				}
			}
		}
	}
	S.history_loaded = true;
	S.history_loaded_path = path;
}

function prune_bucket_map(m, max_items) {
	let ks = keys(m);
	if (length(ks) <= max_items)
		return;
	sort(ks, function(a, b) {
		let va = (m[a].rx || 0) + (m[a].tx || 0);
		let vb = (m[b].rx || 0) + (m[b].tx || 0);
		return vb - va;
	});
	for (let i = max_items; i < length(ks); i++)
		delete m[ks[i]];
}

function merge_bucket_traffic(dst_map, src_map, kind_or_name_key, max_items) {
	let ks = keys(src_map);
	for (let i = 0; i < length(ks); i++) {
		let k = ks[i];
		let s = src_map[k];
		let rx = int(s.rx || 0);
		let tx = int(s.tx || 0);
		if (rx <= 0 && tx <= 0)
			continue;
		if (!exists(dst_map, k)) {
			let rec = { rx: 0, tx: 0 };
			if (kind_or_name_key)
				rec[kind_or_name_key] = s[kind_or_name_key] || '';
			dst_map[k] = rec;
		} else if (kind_or_name_key && s[kind_or_name_key]) {
			dst_map[k][kind_or_name_key] = s[kind_or_name_key];
		}
		dst_map[k].rx += rx;
		dst_map[k].tx += tx;
	}
	prune_bucket_map(dst_map, max_items);
}

function upsert_history_bucket(series, width_sec, max_buckets, now_s, rx_d, tx_d, h_clients, h_uplinks, h_domains) {
	let bts = int(now_s / width_sec) * width_sec;
	let b = null;
	let created = false;
	for (let i = length(series) - 1; i >= 0; i--) {
		if (series[i].ts == bts) {
			b = series[i];
			break;
		}
	}
	if (!b) {
		b = {
			ts: bts,
			rx_bytes: 0,
			tx_bytes: 0,
			clients: {},
			uplinks: {},
			domains: {}
		};
		push(series, b);
		sort(series, function(x, y) { return x.ts - y.ts; });
		if (length(series) > max_buckets) {
			let trimmed = slice(series, length(series) - max_buckets);
			while (length(series) > 0) pop(series);
			for (let i = 0; i < length(trimmed); i++)
				push(series, trimmed[i]);
		}
		created = true;
	}
	if (rx_d > 0) b.rx_bytes += rx_d;
	if (tx_d > 0) b.tx_bytes += tx_d;
	merge_bucket_traffic(b.clients, h_clients, 'name', MAX_BUCKET_CLIENTS);
	merge_bucket_traffic(b.uplinks, h_uplinks, 'kind', MAX_BUCKET_UPLINKS);
	merge_bucket_traffic(b.domains, h_domains, null, MAX_BUCKET_DOMAINS);
	return created;
}

function flush_history(path, force) {
	if (!S.history_dirty && !force)
		return false;
	let now_s = time();
	if (!force && (now_s - S.last_history_flush_ts) < HISTORY_FLUSH_SEC)
		return false;
	let pdir = parent_dirname(path);
	if (pdir != '') {
		let pst = fs.stat(pdir);
		if (!pst || pst.type != 'directory')
			fs.mkdir(pdir);
	}
	let tmp_path = path + '.tmp';
	let payload = sprintf('%J', S.history_state);
	let written = fs.writefile(tmp_path, payload);
	if (written != null && written > 0) {
		if (fs.rename(tmp_path, path) == true) {
			S.last_history_flush_ts = now_s;
			S.history_dirty = false;
			return true;
		}
		fs.unlink(tmp_path);
	}
	return false;
}

function get_history_metrics(path) {
	let bcount = length(S.history_state.series_5m) + length(S.history_state.series_1h) + length(S.history_state.series_1d);
	let sbytes = 0;
	let st = fs.stat(path);
	if (st && st.type == 'file')
		sbytes = int(st.size || 0);
	return {
		buckets_count: bcount,
		storage_bytes: sbytes
	};
}

function record_history_deltas(now_s, rx_d, tx_d, h_clients, h_uplinks, h_domains) {
	let path = get_history_path();
	ensure_history_loaded(path);

	let has_data = (rx_d > 0 || tx_d > 0 ||
		length(keys(h_clients)) > 0 ||
		length(keys(h_uplinks)) > 0 ||
		length(keys(h_domains)) > 0);

	let c1 = upsert_history_bucket(S.history_state.series_5m, 300, MAX_BUCKETS_5M, now_s, rx_d, tx_d, h_clients, h_uplinks, h_domains);
	let c2 = upsert_history_bucket(S.history_state.series_1h, 3600, MAX_BUCKETS_1H, now_s, rx_d, tx_d, h_clients, h_uplinks, h_domains);
	let c3 = upsert_history_bucket(S.history_state.series_1d, 86400, MAX_BUCKETS_1D, now_s, rx_d, tx_d, h_clients, h_uplinks, h_domains);

	if (has_data || c1 || c2 || c3)
		S.history_dirty = true;

	flush_history(path, false);
}

function format_bucket_label(ts, mode) {
	let lt = localtime(ts);
	if (!lt)
		return '' + ts;
	if (mode == 'md')
		return sprintf('%02d.%02d', lt.mday, lt.mon);
	return sprintf('%02d:%02d', lt.hour, lt.min);
}

function build_history_response(range_arg) {
	let path = get_history_path();
	ensure_history_loaded(path);

	let r = lc(trim('' + (range_arg || '1h')));
	if (r != '1h' && r != '24h' && r != '7d' && r != '30d')
		r = '1h';

	let now_s = time();
	let src_series = S.history_state.series_5m;
	let cutoff = (int(now_s / 300) * 300) - ((MAX_BUCKETS_5M - 1) * 300);
	let label_mode = 'hm';

	if (r == '24h') {
		src_series = S.history_state.series_1h;
		cutoff = (int(now_s / 3600) * 3600) - ((MAX_BUCKETS_1H - 1) * 3600);
	} else if (r == '7d') {
		src_series = S.history_state.series_1d;
		cutoff = (int(now_s / 86400) * 86400) - (6 * 86400);
		label_mode = 'md';
	} else if (r == '30d') {
		src_series = S.history_state.series_1d;
		cutoff = (int(now_s / 86400) * 86400) - ((MAX_BUCKETS_1D - 1) * 86400);
		label_mode = 'md';
	}

	let series = [];
	let total_rx = 0;
	let total_tx = 0;
	let agg_clients = {};
	let agg_uplinks = {};
	let agg_domains = {};

	for (let i = 0; i < length(src_series); i++) {
		let b = src_series[i];
		if (b.ts < cutoff)
			continue;
		let brx = int(b.rx_bytes || 0);
		let btx = int(b.tx_bytes || 0);
		total_rx += brx;
		total_tx += btx;
		push(series, {
			ts: b.ts,
			label: format_bucket_label(b.ts, label_mode),
			rx_bytes: brx,
			tx_bytes: btx
		});

		let ckeys = keys(b.clients || {});
		for (let j = 0; j < length(ckeys); j++) {
			let cip = ckeys[j];
			let cs = b.clients[cip];
			if (!exists(agg_clients, cip))
				agg_clients[cip] = { ip: cip, name: cs.name || cip, rx_bytes: 0, tx_bytes: 0 };
			else if (cs.name && cs.name != cip)
				agg_clients[cip].name = cs.name;
			agg_clients[cip].rx_bytes += int(cs.rx || 0);
			agg_clients[cip].tx_bytes += int(cs.tx || 0);
		}

		let ukeys = keys(b.uplinks || {});
		for (let j = 0; j < length(ukeys); j++) {
			let udev = ukeys[j];
			let us = b.uplinks[udev];
			if (!exists(agg_uplinks, udev))
				agg_uplinks[udev] = { dev: udev, kind: us.kind || 'wan', rx_bytes: 0, tx_bytes: 0 };
			else if (us.kind)
				agg_uplinks[udev].kind = us.kind;
			agg_uplinks[udev].rx_bytes += int(us.rx || 0);
			agg_uplinks[udev].tx_bytes += int(us.tx || 0);
		}

		let dkeys = keys(b.domains || {});
		for (let j = 0; j < length(dkeys); j++) {
			let dom = dkeys[j];
			let ds = b.domains[dom];
			if (!exists(agg_domains, dom))
				agg_domains[dom] = { domain: dom, rx_bytes: 0, tx_bytes: 0 };
			agg_domains[dom].rx_bytes += int(ds.rx || 0);
			agg_domains[dom].tx_bytes += int(ds.tx || 0);
		}
	}

	let top_clients = values(agg_clients);
	for (let i = 0; i < length(top_clients); i++)
		top_clients[i].total_bytes = top_clients[i].rx_bytes + top_clients[i].tx_bytes;
	sort(top_clients, function(a, b) { return b.total_bytes - a.total_bytes; });
	if (length(top_clients) > 15)
		top_clients = slice(top_clients, 0, 15);

	let top_uplinks = values(agg_uplinks);
	for (let i = 0; i < length(top_uplinks); i++)
		top_uplinks[i].total_bytes = top_uplinks[i].rx_bytes + top_uplinks[i].tx_bytes;
	sort(top_uplinks, function(a, b) { return b.total_bytes - a.total_bytes; });
	if (length(top_uplinks) > 10)
		top_uplinks = slice(top_uplinks, 0, 10);

	let top_domains = values(agg_domains);
	for (let i = 0; i < length(top_domains); i++)
		top_domains[i].bytes = top_domains[i].rx_bytes + top_domains[i].tx_bytes;
	sort(top_domains, function(a, b) { return b.bytes - a.bytes; });
	if (length(top_domains) > 15)
		top_domains = slice(top_domains, 0, 15);

	let metrics = get_history_metrics(path);

	return {
		ok: true,
		range: r,
		history_path: path,
		storage_bytes: metrics.storage_bytes,
		total_rx_bytes: total_rx,
		total_tx_bytes: total_tx,
		series: series,
		top_clients: top_clients,
		top_uplinks: top_uplinks,
		top_domains: top_domains
	};
}

export { get_history_path, empty_history_state, sanitize_series, ensure_history_loaded, prune_bucket_map, merge_bucket_traffic, upsert_history_bucket, flush_history, get_history_metrics, record_history_deltas, format_bucket_label, build_history_response };
