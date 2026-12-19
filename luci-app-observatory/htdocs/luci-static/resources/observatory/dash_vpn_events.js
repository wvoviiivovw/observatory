'use strict';
'require baseclass';
'require observatory.ui_kit as ui_kit';
'require observatory.utils as utils';

function isInternalProxyTun(dev) {
	var d = String(dev || '').toLowerCase();
	return d.indexOf('sing') === 0 || d.indexOf('clash') === 0 || d.indexOf('meta') === 0 || d.indexOf('utun') === 0;
}

function readVpnEvents(snap, incidents) {
	var events = Array.isArray(snap.state_incidents) ? snap.state_incidents : incidents && incidents.state_events;
	if (!Array.isArray(events)) return [];
	var uplinks = Array.isArray(snap.uplink_health) ? snap.uplink_health : [];
	var devices = new Set(uplinks.filter(function(uplink) {
		return utils.resolveUplinkHealthMeta(uplink, snap).isVpnUplink && !isInternalProxyTun(uplink.dev);
	}).map(function(uplink) { return uplink.dev; }));
	return events.filter(function(event) {
		if (!event || event.source !== 'state' || !isFinite(Number(event.ts)) || Number(event.ts) <= 0)
			return false;
		if (isInternalProxyTun(event.tag))
			return false;
		return Boolean(event.vpn || (devices.has(event.tag) && String(event.message || '').indexOf('Статус ' + event.tag + ': ') === 0));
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

function showUplink(container, dev) {
	var row = Array.from(container.querySelectorAll('[data-uplink-dev]')).find(function(el) {
		return el.getAttribute('data-uplink-dev') === dev;
	});
	if (!row) return;
	var panel = row.closest('.obs-panel');
	if (panel) {
		panel.setAttribute('tabindex', '-1');
		panel.focus({ preventScroll: true });
	}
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

		function buildPanel() {
			var list = E('div', { 'class': 'obs-vpn-event-list', 'role': 'group', 'aria-label': 'Последние события VPN' });
			var details = E('div', { 'id': 'obs-vpn-event-detail', 'class': 'obs-vpn-event-detail', 'hidden': '' });
			var panel = E('section', { 'class': 'obs-vpn-events', 'aria-label': 'События VPN', 'hidden': '' }, [
				ui_kit.makeHeading(3, 'События VPN'), list, details
			]);
			var items = [];
			var rendered = '';

			function select(event) {
				selectedKey = event ? event.key : null;
				items.forEach(function(item) {
					var active = item.event.key === selectedKey ? 'true' : 'false';
					item.button.setAttribute('aria-expanded', active);
				});
				details.hidden = !event;
				if (!event) return;
				var vpn = event.vpn || {};
				var observations = [];
				if (vpn.handshake_age_sec != null)
					observations.push([event.dev, 'Последний handshake ' + utils.fmtHandshakeAge(vpn.handshake_age_sec)]);
				var underlay = vpn.underlay_dev || 'Нет данных';
				if (vpn.underlay_status) underlay += ' · ' + vpn.underlay_status;
				observations.push(['Базовый интерфейс', underlay]);
				var dns = (vpn.dns && vpn.dns.rtt_ms != null)
					? utils.fmtRtt(vpn.dns.rtt_ms) + ' · ' + vpn.dns.age_sec + ' с до события'
					: 'Нет замера рядом с событием';
				observations.push(['Проба DNS', dns]);
				var canOpenUplink = (ctx.state.snapshot.uplink_health || []).some(function(u) { return u.dev === event.dev; }) &&
					ctx.state.dashLayout.sections.some(function(section) {
						return (section.id === 'uplinkTable' || section.id === 'uplinks') && section.visible && !section.collapsed;
					});
				L.dom.content(details, [
					E('div', { 'class': 'obs-vpn-event-head' }, [
						ui_kit.makeStatus(event.tone, vpn.from && vpn.to ? vpn.from + ' → ' + vpn.to : event.message),
						timestamp(event.ts, true)
					]),
					E('dl', { 'class': 'obs-vpn-observations' }, observations.map(function(row) {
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
					return item.button === document.activeElement;
				});
				items = events.map(function(event) {
					function toggle() { select(selectedKey === event.key ? null : event); }
					var label = event.dev + ' · ' + utils.fmtTimeClock(event.ts);
					var attrs = { 'type': 'button', 'aria-controls': details.id, 'aria-expanded': 'false', 'title': event.message, 'click': toggle };
					var button = E('button', Object.assign({ 'class': 'obs-chip' }, attrs), ui_kit.makeStatus(event.tone, label));
					return { event: event, button: button };
				});
				panel.hidden = !items.length;
				L.dom.content(list, items.map(function(item) { return item.button; }));
				select(events.find(function(event) { return event.key === selectedKey; }));
				if (focused && items.length) {
					var replacement = items.find(function(item) { return item.event.key === focused.event.key; }) || items[0];
					replacement.button.focus();
				}
			};
			syncView(ctx.state.snapshot);
			return { panel: panel };
		}

		return {
			attach: buildPanel,
			panel: buildPanel,
			sync: function(snap) { if (syncView) syncView(snap); }
		};
	}
});
