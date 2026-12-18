'use strict';
'require baseclass';
'require observatory.icons as icons';
'require observatory.ui_kit as ui_kit';
'require observatory.utils as utils';

function readVpnEvents(snap, incidents) {
	var events = Array.isArray(snap.state_incidents) ? snap.state_incidents : incidents && incidents.state_events;
	if (!Array.isArray(events)) return [];
	var uplinks = Array.isArray(snap.uplink_health) ? snap.uplink_health : [];
	var devices = new Set(uplinks.filter(function(uplink) {
		return utils.resolveUplinkHealthMeta(uplink, snap).isVpnUplink;
	}).map(function(uplink) { return uplink.dev; }));
	return events.filter(function(event) {
		return event && event.source === 'state' && isFinite(Number(event.ts)) && Number(event.ts) > 0 &&
			(event.vpn || (devices.has(event.tag) && String(event.message || '').indexOf('Статус ' + event.tag + ': ') === 0));
	}).map(function(event) {
		var time = Number(event.ts);
		var ts = time > 1e12 ? time : time * 1000;
		return {
			key: JSON.stringify([ts, event.tag, event.message]), ts: ts, dev: event.tag, message: event.message,
			tone: event.severity === 'err' ? 'crit' : (event.severity === 'warn' ? 'warn' : (event.severity === 'ok' ? 'ok' : 'dim')),
			vpn: event.vpn || {}
		};
	}).sort(function(a, b) { return b.ts - a.ts; }).slice(0, 6);
}

function chartX(ts, points, xs) {
	for (var i = 0; i < points.length; i++) {
		var here = Number(points[i].ts_ms);
		var bucketMs = (Number(points[i].pt.bucket_sec) || 0) * 1000;
		if (ts === here || (bucketMs > 0 && ts > here && ts < here + bucketMs)) return xs[i];
		if (ts < here) {
			var before = i > 0 ? Number(points[i - 1].ts_ms) : 0;
			if (!bucketMs && before > 0 && before < ts)
				return xs[i - 1] + (xs[i] - xs[i - 1]) * (ts - before) / (here - before);
			return null;
		}
	}
	return null;
}

function showUplink(container, dev) {
	var row = Array.from(container.querySelectorAll('[data-uplink-dev]')).find(function(el) {
		return el.getAttribute('data-uplink-dev') === dev;
	});
	if (!row) return;
	var panel = row.closest('.obs-panel');
	panel.setAttribute('tabindex', '-1');
	panel.focus({ preventScroll: true });
	row.scrollIntoView({ block: 'nearest' });
	row.classList.add('obs-vpn-uplink-target');
}

function timestamp(ts, includeDate) {
	var date = new Date(ts);
	return E('time', { 'datetime': date.toISOString() }, includeDate ? date.toLocaleString('ru-RU') : utils.fmtTimeClock(ts));
}

return baseclass.extend({
	create: function(ctx, runDiagnostics) {
		var selectedKey = null;
		var syncView = null;

		function attach(canvas) {
			var markers = E('div', { 'class': 'obs-vpn-markers' });
			var list = E('div', { 'class': 'obs-vpn-event-list', 'role': 'group', 'aria-label': 'Последние события VPN' });
			var details = E('div', { 'id': 'obs-vpn-event-detail', 'class': 'obs-vpn-event-detail', 'hidden': '' });
			var panel = E('section', { 'class': 'obs-vpn-events', 'aria-label': 'События VPN', 'hidden': '' }, [
				ui_kit.makeHeading(3, 'События VPN'), list, details
			]);
			var items = [];
			var rendered = '';
			var plot = null;

			function position(points, xs, left, right) {
				plot = { points: points, xs: xs, left: left, right: right };
				var occupied = [];
				var selected = items.find(function(item) { return item.event.key === selectedKey; });
				var ordered = selected ? [selected].concat(items.filter(function(item) { return item !== selected; })) : items;
				ordered.forEach(function(item) {
					var x = chartX(item.event.ts, points, xs);
					var show = x != null && x >= left && x <= right && !occupied.some(function(other) { return Math.abs(x - other) < 32; });
					if (!show && item.marker.contains(document.activeElement)) item.button.focus();
					if (item.marker.hidden === show) item.marker.hidden = !show;
					if (show) {
						occupied.push(x);
						var px = Math.round(x) + 'px';
						if (item.marker.style.left !== px) item.marker.style.left = px;
					}
				});
			}
			canvas._smPositionEvents = position;

			function select(event) {
				selectedKey = event ? event.key : null;
				items.forEach(function(item) {
					var active = item.event.key === selectedKey ? 'true' : 'false';
					item.button.setAttribute('aria-expanded', active);
					item.marker.firstChild.setAttribute('aria-expanded', active);
				});
				details.hidden = !event;
				if (plot) position(plot.points, plot.xs, plot.left, plot.right);
				if (!event) return;
				var vpn = event.vpn;
				var handshake = vpn.handshake_age_sec != null ? 'Последний handshake ' + utils.fmtHandshakeAge(vpn.handshake_age_sec) : 'Нет замера handshake';
				var underlay = vpn.underlay_dev || 'Нет данных';
				if (vpn.underlay_status) underlay += ' · ' + vpn.underlay_status;
				var dns = (vpn.dns && vpn.dns.rtt_ms != null)
					? utils.fmtRtt(vpn.dns.rtt_ms) + ' · ' + vpn.dns.age_sec + ' с до события'
					: 'Нет замера рядом с событием';
				var canOpenUplink = (ctx.state.snapshot.uplink_health || []).some(function(u) { return u.dev === event.dev; }) &&
					ctx.state.dashLayout.sections.some(function(section) {
						return (section.id === 'uplinkTable' || section.id === 'uplinks') && section.visible && !section.collapsed;
					});
				L.dom.content(details, [
					E('div', { 'class': 'obs-vpn-event-head' }, [
						ui_kit.makeStatus(event.tone, vpn.from && vpn.to ? vpn.from + ' → ' + vpn.to : event.message),
						timestamp(event.ts, true)
					]),
					E('dl', { 'class': 'obs-vpn-observations' }, [[event.dev, handshake], ['Базовый интерфейс', underlay], ['Проба DNS', dns]].map(function(row) {
						return E('div', {}, [E('dt', {}, row[0]), E('dd', {}, row[1])]);
					})),
					E('div', { 'class': 'obs-vpn-event-actions' }, utils.notNull([
						canOpenUplink ? E('button', { 'type': 'button', 'class': 'obs-chip', 'click': function() {
							showUplink(ctx.contentEl, event.dev);
						} }, 'Аплинк ' + event.dev) : null,
						E('button', { 'type': 'button', 'class': 'obs-chip', 'click': runDiagnostics }, 'Проверить сеть сейчас')
					]))
				]);
			}

			syncView = function(snap) {
				var events = readVpnEvents(snap, ctx.state.incidentsData);
				var signature = JSON.stringify(events);
				if (signature === rendered) return;
				rendered = signature;
				var focused = items.find(function(item) {
					return item.button === document.activeElement || item.marker.contains(document.activeElement);
				});
				items = events.map(function(event) {
					function toggle() { select(selectedKey === event.key ? null : event); }
					var label = event.dev + ' · ' + utils.fmtTimeClock(event.ts);
					var kind = event.tone === 'ok' ? 'check' : (event.tone === 'dim' ? 'clock' : 'alert');
					var attrs = { 'type': 'button', 'aria-controls': details.id, 'aria-expanded': 'false', 'title': event.message, 'click': toggle };
					var button = E('button', Object.assign({ 'class': 'obs-chip' }, attrs), ui_kit.makeStatus(event.tone, label));
					var marker = E('div', { 'class': 'obs-vpn-marker', 'data-status': event.tone, 'hidden': '' }, E('button',
						Object.assign({ 'aria-label': 'Событие VPN ' + label }, attrs), icons.svg(kind, { size: 14 })));
					return { event: event, button: button, marker: marker };
				});
				panel.hidden = !items.length;
				L.dom.content(list, items.map(function(item) { return item.button; }));
				L.dom.content(markers, items.map(function(item) { return item.marker; }));
				select(events.find(function(event) { return event.key === selectedKey; }));
				if (focused && items.length) {
					var replacement = items.find(function(item) { return item.event.key === focused.event.key; }) || items[0];
					replacement.button.focus();
				}
			};
			syncView(ctx.state.snapshot);
			return { plot: markers, panel: panel };
		}

		return { attach: attach, sync: function(snap) { if (syncView) syncView(snap); } };
	}
});
