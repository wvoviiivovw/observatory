'use strict';
'require baseclass';
'require ui';
'require observatory.utils as utils';
'require observatory.truba_api as truba_api';

return baseclass.extend({
	create: function(ctx, env) {
		env = env || (ctx && ctx._topoEnv) || {};
		var graphCtrl = env.graphCtrl || (ctx && ctx.graphCtrl) || { customPos: {}, nodes: [], edges: [], nodeMap: {} };

		function ensureTopoTrubaLoaded() {
			if (ctx._trubaTopoProbed) return;
			ctx._trubaTopoProbed = true;
			truba_api.detectAvailable(false).then(function(avail) {
				ctx.state.trubaAvailable = !!avail;
				if (!avail) return;
				if (!ctx.state.trubaConfig && !ctx.state.trubaConfigLoading) {
					ctx.state.trubaConfigLoading = true;
					truba_api.getConfig().then(function(cfg) {
						ctx.state.trubaConfigLoading = false;
						if (cfg && typeof cfg === 'object' && cfg.ok !== false) {
							ctx.state.trubaConfig = cfg;
							ctx.state.trubaConfigSeq = (Number(ctx.state.trubaConfigSeq) || 0) + 1;
							updateInspectorInPlace();
						}
					}).catch(function() {
						ctx.state.trubaConfigLoading = false;
					});
				} else {
					updateInspectorInPlace();
				}
			}).catch(function() {});
		}

		function rebuildGraphData(opts) { if (env.rebuildGraphData) return env.rebuildGraphData(opts); }
		function fitGraphToContent() { if (env.fitGraphToContent) return env.fitGraphToContent(); }
		function scheduleGraphRedraw() { if (env.scheduleGraphRedraw) return env.scheduleGraphRedraw(); }

function getSelectedTopoNode() {
		return ctx.state.selectedNodeId ? (graphCtrl.nodeMap[ctx.state.selectedNodeId] || null) : null;
	}

function canNodeOpenDrawer(node) {
		if (!node) return false;
		if (node.kind === 'client' && node.ip && node.ip !== '__other__') return true;
		if (node.kind === 'domain' && node.key && node.key !== '__other__' && !(node.meta && node.meta.isOtherBucket)) return true;
		return false;
	}

function openNodeInDrawer(node) {
		if (!canNodeOpenDrawer(node)) return false;
		if (node.kind === 'client') {
			ctx.openEntityDrawer('client', node.ip, node.label || node.ip, (node.meta && node.meta.client) || null);
			return true;
		}
		if (node.kind === 'domain') {
			var domRaw = String(node.key).replace(/\s*\[.*\]$/, '');
			ctx.openEntityDrawer('domain', domRaw, node.label || domRaw);
			return true;
		}
		return false;
	}

function canNodeFilterFlows(node) {
		if (!node) return false;
		if (node.kind === 'client' && node.ip && node.ip !== '__other__') return true;
		if (node.kind === 'domain' && node.key && node.key !== '__other__' && !(node.meta && node.meta.isOtherBucket)) return true;
		if ((node.kind === 'wan' || node.kind === 'vpn' || node.kind === 'vpn_cloud' || node.kind === 'gateway' || node.kind === 'chassis_port' || node.kind === 'vpn_peer_remote') && node.dev && node.dev !== 'unknown' && node.dev.indexOf('proxy:') !== 0 && !(node.meta && node.meta.isRouterSelf)) return true;
		if (node.kind === 'proxy') return true;
		return false;
	}

function showNodeInFlows(node) {
		if (!canNodeFilterFlows(node)) return false;
		if (node.kind === 'client' && node.ip) {
			ctx.state.filterClientIp = node.ip;
		} else if (node.kind === 'domain' && node.key) {
			ctx.state.filterDomain = String(node.key).replace(/\s*\[.*\]$/, '');
		} else if (node.kind === 'proxy') {
			ctx.state.filterProxy = 'proxy';
		} else if (node.dev) {
			ctx.state.filterUplink = node.dev;
		}
		ctx.updateContextBar();
		ctx.switchTab('connections');
		return true;
	}

function syncA11yNodeSelect() {
		var sel = graphCtrl.a11ySelect || (typeof document !== 'undefined' ? document.getElementById('sm-topo-node-select') : null);
		var selNode = getSelectedTopoNode();
		if (sel) {
			var targetVal = selNode ? selNode.id : '';
			if (sel.value !== targetVal) sel.value = targetVal;
		}
		var dBtn = graphCtrl.a11yDrawerBtn || (typeof document !== 'undefined' ? document.getElementById('sm-topo-a11y-drawer') : null);
		if (dBtn) {
			dBtn.style.display = canNodeOpenDrawer(selNode) ? '' : 'none';
		}
		var fBtn = graphCtrl.a11yFlowsBtn || (typeof document !== 'undefined' ? document.getElementById('sm-topo-a11y-flows') : null);
		if (fBtn) {
			fBtn.style.display = canNodeFilterFlows(selNode) ? '' : 'none';
		}
	}

function populateA11yNodeSelect() {
		var sel = graphCtrl.a11ySelect || (typeof document !== 'undefined' ? document.getElementById('sm-topo-node-select') : null);
		if (!sel || typeof document === 'undefined') return;
		var nodes = graphCtrl.nodes || [];
		var sig = nodes.map(function(n) { return n.id + '|' + (n.label || '') + '|' + (n.sub || ''); }).join('\n');
		if (sel._smSig !== sig) {
			sel._smSig = sig;
			sel.innerHTML = '';
			var emptyOpt = document.createElement('option');
			emptyOpt.value = '';
			emptyOpt.textContent = '— Выберите узел (' + nodes.length + ') —';
			sel.appendChild(emptyOpt);

			var groups = [
				{ label: 'Маршрутизатор и аплинки', kinds: { router: 1, chassis_port: 1, gateway: 1, vpn_peer_remote: 1, wan: 1, vpn: 1, vpn_cloud: 1, local_svc: 1 }, items: [] },
				{ label: 'Порты, мосты и VPN-серверы', kinds: { bridge: 1, wifi_ap: 1, lan_port: 1, vpn_server: 1 }, items: [] },
				{ label: 'Клиенты', kinds: { client: 1, client_agg: 1 }, items: [] },
				{ label: 'Домены и прокси', kinds: { domain: 1, dest_agg: 1, proxy: 1 }, items: [] }
			];
			nodes.forEach(function(n) {
				var placed = false;
				for (var gi = 0; gi < groups.length; gi++) {
					if (groups[gi].kinds[n.kind]) {
						groups[gi].items.push(n);
						placed = true;
						break;
					}
				}
				if (!placed) groups[0].items.push(n);
			});

			groups.forEach(function(g) {
				if (!g.items.length) return;
				var og = document.createElement('optgroup');
				og.label = g.label;
				g.items.forEach(function(n) {
					var opt = document.createElement('option');
					opt.value = n.id;
					var lbl = String(n.label || n.id);
					var sub = n.sub ? (' — ' + String(n.sub)) : '';
					opt.textContent = utils.middleTruncate(lbl + sub, 64);
					og.appendChild(opt);
				});
				sel.appendChild(og);
			});
		}
		syncA11yNodeSelect();
	}

function buildInspectorContent() {
		var snap = ctx.state.snapshot || {};
		var topo = snap.topology || {};
		var ifaces = snap.interfaces || [];
		var ifByName = {};
		ifaces.forEach(function(i) { if (i && i.name) ifByName[i.name] = i; });
		var conns = snap.connections || [];
		var node = ctx.state.selectedNodeId ? graphCtrl.nodeMap[ctx.state.selectedNodeId] : null;
		if (!node) node = graphCtrl.nodeMap['router:core'] || graphCtrl.nodes[0] || null;
		if (!node) {
			return [utils.renderEmptyState({
				type: 'empty',
				compact: true,
				title: 'Узел не выбран',
				body: 'Нажмите на любой узел на карте, чтобы увидеть его телеметрию, загрузку порта и активные потоки.'
			})];
		}

		var pal = utils.getChartPalette();
		var els = [];
		var meta = node.meta || {};
		var stBadgeCls = utils.isInactiveState(node.state) ? 'muted' : 'ok';
		if (node.healthStatus === 'icmp_filtered') stBadgeCls = 'icmp';
		else if (node.healthStatus === 'err' || node.healthStatus === 'down') stBadgeCls = 'err';
		else if (node.healthStatus === 'warn' || node.healthStatus === 'stale') stBadgeCls = 'warn';

		var stBadge = E('span', { 'class': 'sm-badge xs ' + stBadgeCls },
			node.healthStatus === 'icmp_filtered' ? 'ICMP filtered' : String(node.state || 'up').toUpperCase());
		var dohHdrBadge = (meta.client && meta.client.doh_suspect)
			? E('span', { 'class': 'sm-badge xs warn', 'title': 'Обнаружен DoT/DoH или неразрешённый внешний трафик' }, 'DoH/DoT')
			: null;
		var wgHdrBadge = (node.wgBadge || (meta.client && meta.client.entity_type === 'vpn_peer'))
			? E('span', { 'class': 'sm-badge xs violet' }, node.wgBadge || 'VPN peer')
			: null;
		els.push(E('div', { 'class': 'sm-insp-head' }, [
			E('div', {}, [
				E('div', { 'style': 'font-weight:700;font-size:var(--obs-text-md);' }, node.label || node.id),
				E('div', { 'class': 'sm-mono', 'style': 'font-size:var(--obs-text-xs);color:var(--sm-text-secondary);' }, node.sub || node.kind)
			]),
			E('div', { 'style': 'display:flex;gap:4px;align-items:center;flex-wrap:wrap;' }, utils.notNull([wgHdrBadge, dohHdrBadge, stBadge]))
		]));

		function kv(k, v) {
			return E('div', { 'class': 'sm-insp-kv' }, [
				E('span', { 'class': 'sm-insp-k' }, k),
				E('span', { 'class': 'sm-insp-v sm-mono' }, String(v != null ? v : '—'))
			]);
		}

		var dispRx = node.isLanSide ? (node.tx_bps || 0) : (node.rx_bps || 0);
		var dispTx = node.isLanSide ? (node.rx_bps || 0) : (node.tx_bps || 0);
		els.push(kv(node.isLanSide ? '↓ К клиенту (TX)' : '↓ Загрузка (RX)', utils.fmtBitsSpeed(dispRx)));
		els.push(kv(node.isLanSide ? '↑ От клиента (RX)' : '↑ Отдача (TX)', utils.fmtBitsSpeed(dispTx)));

		if (meta.isRouterSelf && meta.selfIps) {
			var selfEntries = Object.keys(meta.selfIps).map(function(ip) {
				return { ip: ip, bps: meta.selfIps[ip] };
			}).sort(function(a, b) { return b.bps - a.bps; });
			els.push(E('div', { 'style': 'margin-top:6px;font-weight:600;font-size:var(--obs-text-xs);' }, 'Исходные IP маршрутизатора (' + selfEntries.length + ')'));
			selfEntries.slice(0, 8).forEach(function(se) {
				els.push(kv(se.ip, utils.fmtBitsSpeed(se.bps)));
			});
		}

		if (meta.wgPeer) {
			var wp = meta.wgPeer;
			els.push(kv('Удалённый Peer', wp.endpoint || ((wp.endpoint_ip || '—') + (wp.endpoint_port ? (':' + wp.endpoint_port) : ''))));
			if (meta.underlayDev || wp.underlay_dev)
				els.push(kv('Underlay', (meta.underlayDev || wp.underlay_dev) + (wp.underlay_via ? (' (' + wp.underlay_via + ')') : '')));
			els.push(kv('Handshake', utils.fmtHandshakeAge(wp.latest_handshake_sec)));
			if (wp.allowed_ips && wp.allowed_ips.length)
				els.push(kv('Allowed IPs', wp.allowed_ips.slice(0, 4).join(', ')));
			if ((wp.transfer_rx || 0) > 0 || (wp.transfer_tx || 0) > 0)
				els.push(kv('WG передано', '↓ ' + utils.fmtBytes(wp.transfer_rx || 0) + ' · ↑ ' + utils.fmtBytes(wp.transfer_tx || 0)));
		}

		if (meta.iface) {
			var inf = meta.iface;
			if (inf.speed_mbps) {
				var utilPct = Math.min(100, ((((inf.rx_bps || 0) + (inf.tx_bps || 0)) / (inf.speed_mbps * 125000)) * 100)).toFixed(1);
				els.push(kv('Линк / Утилиз.', inf.speed_mbps + ' Mbps ' + (inf.duplex || '') + ' (' + utilPct + '%)'));
			}
			if (inf.ips && inf.ips.length) els.push(kv('IP-адреса', inf.ips.join(', ')));
			var hwErrDelta = utils.ifaceHwErrDelta(inf);
			var hwErrSum = utils.ifaceHwErrSum(inf);
			var dropDelta = Number(inf.drop_delta) || 0;
			var dropSum = (inf.rx_drops || 0) + (inf.tx_drops || 0);
			var errLine = hwErrSum + (hwErrDelta > 0 ? (' (▲ +' + hwErrDelta + ' hw err)') : '');
			var dropLine = dropSum + (dropDelta > 0 ? (' (+' + dropDelta + ' sys/s)') : '');
			els.push(E('div', { 'class': 'sm-insp-kv' }, [
				E('span', { 'class': 'sm-insp-k' }, 'Ошибки (HW)'),
				E('span', { 'class': 'sm-insp-v sm-mono' + ((hwErrSum > 0 || hwErrDelta > 0) ? ' sm-text-err' : ''), 'style': (hwErrSum > 0 || hwErrDelta > 0) ? 'font-weight:700;' : '' }, errLine)
			]));
			els.push(E('div', { 'class': 'sm-insp-kv' }, [
				E('span', { 'class': 'sm-insp-k', 'title': 'Системные/буферные дропы (txqueuelen/burst/GSO/VPN encap), не аппаратные ошибки' }, 'Дропы (sys)'),
				E('span', { 'class': 'sm-insp-v sm-mono', 'style': 'color:var(--sm-text-secondary);' }, dropLine)
			]));
			els.push(kv('Трафик всего', '↓ ' + utils.fmtBytes(node.isLanSide ? inf.tx_bytes : inf.rx_bytes) + ' · ↑ ' + utils.fmtBytes(node.isLanSide ? inf.rx_bytes : inf.tx_bytes)));
		}

		var uh = meta.health || null;
		if (!uh && (node.dev || node.key)) {
			var uhAll = (snap && snap.uplink_health) ? snap.uplink_health : [];
			for (var uiIdx = 0; uiIdx < uhAll.length; uiIdx++) {
				if (uhAll[uiIdx].dev === node.dev || uhAll[uiIdx].dev === node.key) {
					uh = uhAll[uiIdx];
					break;
				}
			}
		}
		if (uh) {
			var mUh = utils.resolveUplinkHealthMeta(uh, snap);
			if (mUh.isServer) {
				els.push(kv('Режим WG', 'VPN Сервер' + (uh.listen_port ? (' · Listen :' + uh.listen_port) : '')));
				els.push(kv('VPN пиры', (uh.active_peers != null ? uh.active_peers : 0) + ' / ' + (uh.peer_count != null ? uh.peer_count : 0) + ' активных'));
				els.push(kv('Handshake', utils.fmtHandshakeAge(uh.latest_handshake_sec)));
				if ((uh.transfer_rx || 0) > 0 || (uh.transfer_tx || 0) > 0)
					els.push(kv('VPN передано', '↓ ' + utils.fmtBytes(uh.transfer_rx || 0) + ' · ↑ ' + utils.fmtBytes(uh.transfer_tx || 0)));
			} else {
				if (mUh.healthStatus === 'icmp_filtered') {
					els.push(kv('ICMP Статус', 'ICMP filtered (линк UP)'));
					if (uh.gw_neigh_state) els.push(kv('GW ARP / NDP', uh.gw_neigh_state));
				} else if (uh.rtt_ms != null || (!mUh.isVpnUplink && uh.loss_pct != null)) {
					var rttLbl = 'RTT / Loss' + (uh.target_ip ? (' (' + uh.target_ip + ')') : '');
					var rttVal = utils.fmtRtt(uh.rtt_ms) + ' · loss ' + (uh.loss_pct != null ? Number(uh.loss_pct).toFixed(0) + '%' : '—');
					els.push(kv(rttLbl, rttVal));
					if (uh.gw_neigh_state) els.push(kv('GW ARP / NDP', uh.gw_neigh_state));
				} else if (mUh.isVpnUplink) {
					els.push(kv('RTT', 'n/a (' + mUh.statusLabel + ')'));
				}
				if (uh.underlay_dev)
					els.push(kv('Underlay', uh.underlay_dev + (uh.underlay_via ? (' (' + uh.underlay_via + ')') : '')));
				if (uh.tool || (uh.peer_count || 0) > 0 || uh.active_peers != null || uh.endpoint || uh.latest_handshake_sec != null) {
					var toolSuffix = uh.tool ? (' (' + String(uh.tool).toUpperCase() + ')') : '';
					els.push(kv('VPN пиры' + toolSuffix, (uh.active_peers != null ? uh.active_peers : 0) + ' / ' + (uh.peer_count != null ? uh.peer_count : 0) + ' активных'));
					els.push(kv('Handshake', utils.fmtHandshakeAge(uh.latest_handshake_sec)));
					if (uh.endpoint) els.push(kv('Endpoint', uh.endpoint));
					if ((uh.transfer_rx || 0) > 0 || (uh.transfer_tx || 0) > 0)
						els.push(kv('VPN передано', '↓ ' + utils.fmtBytes(uh.transfer_rx || 0) + ' · ↑ ' + utils.fmtBytes(uh.transfer_tx || 0)));
				}
			}
		}

		if (meta.ap) {
			var apBand = utils.localizeBand(meta.ap.band) || 'Wi-Fi';
			var apCh = meta.ap.channel ? (' ch' + meta.ap.channel) : '';
			var apHt = meta.ap.htmode ? (' ' + meta.ap.htmode) : '';
			var apPhy = meta.ap.phy ? (' · ' + meta.ap.phy) : '';
			els.push(kv('SSID / Радио', (meta.ap.ssid || '—') + ' (' + apBand + apCh + apHt + apPhy + ')'));
			els.push(kv('Клиентов AP', meta.ap.client_count || 0));
			if (meta.ap.channel_busy_pct != null || meta.ap.noise_dbm != null) {
				els.push(kv('Эфир / Шум', (meta.ap.channel_busy_pct != null ? ('Занятость: ' + meta.ap.channel_busy_pct + '%') : 'Занятость: —') + ' · ' + (meta.ap.noise_dbm != null ? ('Шум: ' + meta.ap.noise_dbm + ' dBm') : 'Шум: —')));
			}
		}

		if (meta.bridge) {
			var br = meta.bridge;
			if (br.logical || br.dev)
				els.push(kv('Сегмент L2', (br.dev || '') + (br.logical && br.logical !== br.dev ? (' (' + br.logical + ')') : '')));
			if (br.ips && br.ips.length)
				els.push(kv('Подсети / IP', br.ips.slice(0, 4).join(', ')));
			if (typeof br.vlan_filtering === 'boolean')
				els.push(kv('VLAN filtering', br.vlan_filtering ? 'ON' : 'OFF'));
			if (br.vlans && br.vlans.length) {
				var vlanStr = br.vlans.slice(0, 6).map(function(v) {
					var pNames = (v.ports || []).map(function(vp) { return vp.dev + (vp.untagged ? '' : 't'); }).join(',');
					return 'VID ' + v.vid + (pNames ? (' [' + pNames + ']') : '');
				}).join('; ');
				els.push(kv('VLAN ID', vlanStr));
			}
			if (meta.fdbTool)
				els.push(kv('FDB инструмент', meta.fdbTool + ((meta.fdbTool === 'brctl' || meta.fdbTool === 'none') ? ' (рек. apk add ip-bridge)' : '')));
			var fdbMissCnt = (meta.clients || []).length;
			if (fdbMissCnt > 0)
				els.push(kv('FDB miss клиенты', fdbMissCnt + ' (порт свитча не найден в FDB)'));
		}

		if (node.kind === 'client_agg' && meta.hiddenClients) {
			els.push(kv('Скрыто клиентов', meta.hiddenClients.length));
			els.push(kv('Суммарный объём', '↓ ' + utils.fmtBytes(meta.rx_bytes || 0) + ' · ↑ ' + utils.fmtBytes(meta.tx_bytes || 0)));
			els.push(E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;margin:6px 0;' }, utils.notNull([
				E('button', {
					'type': 'button', 'class': 'sm-btn primary sm',
					'click': function() {
						ctx.state.topoClientLimit = (ctx.state.topoClientLimit || 24) + 24;
						rebuildGraphData();
						fitGraphToContent();
						scheduleGraphRedraw();
						updateInspectorInPlace();
					}
				}, 'Показать +24'),
				E('button', {
					'type': 'button', 'class': 'sm-btn sm',
					'click': function() {
						ctx.state.topoClientLimit = 9999;
						rebuildGraphData();
						fitGraphToContent();
						scheduleGraphRedraw();
						updateInspectorInPlace();
					}
				}, 'Все (' + ((ctx.state.topoClientLimit || 24) + meta.hiddenClients.length) + ')'),
				(ctx.state.topoClientLimit || 24) > 24 ? E('button', {
					'type': 'button', 'class': 'sm-btn sm',
					'click': function() {
						ctx.state.topoClientLimit = 24;
						rebuildGraphData();
						fitGraphToContent();
						scheduleGraphRedraw();
						updateInspectorInPlace();
					}
				}, 'Свернуть (24)') : null
			])));
			els.push(E('div', { 'style': 'margin-top:6px;font-weight:600;font-size:var(--obs-text-xs);' }, 'Скрытые клиенты (топ):'));
			meta.hiddenClients.slice(0, 8).forEach(function(hc) {
				els.push(E('div', { 'class': 'sm-insp-kv' }, [
					E('span', { 'class': 'sm-clickable sm-mono', 'click': function() { ctx.state.filterClientIp = hc.ip; ctx.updateContextBar(); ctx.switchTab('connections'); } }, hc.hostname || hc.ip),
					E('span', { 'class': 'sm-insp-v sm-mono' }, utils.fmtBitsSpeed((hc.rx_bps || 0) + (hc.tx_bps || 0)))
				]));
			});
		}

		if ((node.kind === 'dest_agg' || meta.isOtherBucket) && meta.items) {
			els.push(kv('Элементов в группе', meta.hiddenCount || meta.items.length));
			if (meta.connsCount != null) els.push(kv('Активных потоков', meta.connsCount));
			els.push(kv('Суммарный объём', '↓ ' + utils.fmtBytes(meta.rx_bytes || 0) + ' · ↑ ' + utils.fmtBytes(meta.tx_bytes || 0)));
			els.push(E('div', { 'style': 'margin-top:6px;font-weight:600;font-size:var(--obs-text-xs);' }, 'В составе группы (топ):'));
			meta.items.slice(0, 8).forEach(function(it) {
				var lbl = it.label || it.ip || it.key || '—';
				els.push(E('div', { 'class': 'sm-insp-kv' }, [
					E('span', {
						'class': 'sm-clickable sm-mono',
						'click': function() {
							if (meta.bucketType === 'clients' && it.ip) ctx.state.filterClientIp = it.ip;
							else if (it.key) ctx.state.filterDomain = it.key;
							ctx.updateContextBar();
							ctx.switchTab('connections');
						}
					}, utils.middleTruncate(lbl, 26)),
					E('span', { 'class': 'sm-insp-v sm-mono' }, utils.fmtBitsSpeed((it.rx_bps || 0) + (it.tx_bps || 0)))
				]));
			});
		}

		if (meta.client) {
			var c = meta.client;
			els.push(kv('IP / MAC', (c.ip || '—') + ' / ' + (c.mac || '—')));
			ensureTopoTrubaLoaded();
			if (truba_api.isAvailableCached() && ctx.state.trubaConfig) {
				var tCfg = ctx.state.trubaConfig;
				var tSecs = Array.isArray(tCfg.sections) ? tCfg.sections : [];
				var tPols = Array.isArray(tCfg.client_policies) ? tCfg.client_policies : [];
				var cipLow = c.ip ? String(c.ip).trim().toLowerCase() : '';
				var cmacLow = c.mac ? String(c.mac).trim().toLowerCase() : '';
				var mPol = null;
				for (var pi = 0; pi < tPols.length; pi++) {
					var candP = tPols[pi];
					if (!candP || !candP.target) continue;
					var ptLow = String(candP.target).trim().toLowerCase();
					if ((cipLow && ptLow === cipLow) || (cmacLow && ptLow === cmacLow)) {
						mPol = candP;
						break;
					}
				}
				var curPolVal = 'default';
				if (mPol && mPol.mode && mPol.mode !== 'default') {
					curPolVal = (mPol.mode === 'section' && mPol.section_id) ? ('section:' + mPol.section_id) : mPol.mode;
				}
				var polOpts = [
					E('option', { 'value': 'default', 'selected': curPolVal === 'default' ? 'selected' : null }, 'По секциям (default)')
				];
				tSecs.forEach(function(s) {
					var sid = s.id || s['.name'];
					if (!sid) return;
					var sv = 'section:' + sid;
					polOpts.push(E('option', {
						'value': sv,
						'selected': curPolVal === sv ? 'selected' : null
					}, 'Весь трафик → ' + (s.name || sid)));
				});
				polOpts.push(E('option', { 'value': 'direct', 'selected': curPolVal === 'direct' ? 'selected' : null }, 'Напрямую (Direct)'));
				polOpts.push(E('option', { 'value': 'block', 'selected': curPolVal === 'block' ? 'selected' : null }, 'Блокировать'));

				var polSelEl = E('select', {
					'class': 'obs-inp',
					'style': 'font-size:var(--obs-text-xs);padding:2px 6px;max-width:175px;'
				}, polOpts);
				polSelEl.addEventListener('change', function() {
					var v = polSelEl.value || 'default';
					var tgt = c.ip || c.mac;
					if (!tgt) return;
					var exId = mPol && (mPol.id || mPol['.name']);
					var reloadCfg = function() {
						truba_api.getConfig().then(function(nc) {
							if (nc && typeof nc === 'object' && nc.ok !== false) {
								ctx.state.trubaConfig = nc;
								ctx.state.trubaConfigSeq = (Number(ctx.state.trubaConfigSeq) || 0) + 1;
								updateInspectorInPlace();
							}
						});
					};
					if (v === 'default') {
						if (!exId) return;
						truba_api.deleteClientPolicy(exId).then(function() {
							ui.addNotification(null, E('p', 'Политика прокси для ' + (c.hostname || tgt) + ' сброшена'), 'info');
							reloadCfg();
						});
						return;
					}
					var mode = v.indexOf('section:') === 0 ? 'section' : v;
					var secId = v.indexOf('section:') === 0 ? v.slice(8) : '';
					truba_api.saveClientPolicy({
						id: exId || undefined,
						target: tgt,
						mode: mode,
						section_id: secId,
						comment: c.hostname || tgt
					}).then(function(res) {
						if (res && res.ok === false) {
							ui.addNotification(null, E('p', 'Ошибка: ' + (res.error || '')), 'danger');
							return;
						}
						ui.addNotification(null, E('p', 'Политика прокси для ' + (c.hostname || tgt) + ' сохранена'), 'info');
						reloadCfg();
					});
				});
				els.push(E('div', { 'class': 'sm-insp-kv', 'style': 'align-items:center;' }, [
					E('span', { 'class': 'sm-insp-k' }, 'Политика прокси'),
					polSelEl
				]));
			}
			var fdbLabel = (c.entity_type === 'vpn_peer')
				? 'VPN peer'
				: (c.fdb_verified === true ? 'FDB подтверждён' : (c.fdb_verified === false ? 'FDB miss (ARP/SVI)' : 'auto'));
			els.push(kv('Порт / FDB', (c.port || c.dev || '—') + ' (' + (c.conn_type || 'lan') + ' · ' + fdbLabel + ')'));
			var brTag = node.bridgeDev || c.bridge || c.br_dev || null;
			if (brTag || c.vlan)
				els.push(kv('Bridge / VLAN', (brTag || '—') + (c.vlan ? (' · VLAN ' + c.vlan) : '')));
			if (c.wg_client_badge && c.wg_client_badge.dev)
				els.push(kv('VPN туннель', c.wg_client_badge.dev + (c.wg_client_badge.tunnel_ip ? (' (' + c.wg_client_badge.tunnel_ip + ')') : '')));
			if (c.wifi) {
				var rxR = Number(c.wifi.rx_rate) || 0;
				var txR = Number(c.wifi.tx_rate) || 0;
				var minR = (rxR > 0 && txR > 0) ? Math.min(rxR, txR) : (rxR || txR);
				var effWifi = minR > 0 ? Math.round(0.6 * minR) : 0;
				els.push(kv('Wi-Fi SSID', (c.wifi.ssid || '—') + ' (' + (utils.localizeBand(c.wifi.band) || 'Wi-Fi') + ')'));
				els.push(kv('Сигнал / PHY', (c.wifi.signal != null ? c.wifi.signal + ' dBm' : '—') + ' · PHY ' + rxR + '/' + txR + 'M (≈' + effWifi + 'M полезн.)'));
				if (c.wifi.retry_pct != null || c.wifi.tx_retries != null || c.wifi.tx_failed != null) {
					var retDet = (c.wifi.tx_retries != null || c.wifi.tx_failed != null)
						? (' (retries: ' + (c.wifi.tx_retries != null ? c.wifi.tx_retries : '—') + ', failed: ' + (c.wifi.tx_failed != null ? c.wifi.tx_failed : '—') + ')')
						: '';
					els.push(kv('Wi-Fi Retries', (c.wifi.retry_pct != null ? (c.wifi.retry_pct + '%') : '—') + retDet));
				}
			}
			if ((c.ext_dns53_conns || 0) > 0 || c.doh_suspect) {
				var dnsBypassParts = [];
				if ((c.ext_dns53_conns || 0) > 0)
					dnsBypassParts.push('Внешний :53: ' + (c.ext_dns53_conns || 0));
				if (c.doh_suspect)
					dnsBypassParts.push('DoT/DoH: ' + (c.dot_doh_conns || 0) + ' · без DNS: ' + (c.unmatched_ext_conns || 0) + ' (имена недоступны)');
				els.push(utils.renderCallout({
					type: 'warning',
					compact: true,
					style: 'margin:6px 0;',
					title: 'Обход локального DNS (dnsmasq)',
					body: E('span', { 'class': 'sm-mono' }, dnsBypassParts.join(' · '))
				}));
			}
			if (c.subnet_anomaly) {
				els.push(utils.renderCallout({
					type: 'error',
					compact: true,
					style: 'margin:6px 0;',
					title: 'IP вне подсети br-lan',
					body: E('span', { 'class': 'sm-mono' }, c.anomaly_reason || ('IP ' + (c.ip || '') + ' не входит в подсети br-lan'))
				}));
			}
			var clShares = utils.computeUplinkShares(c.uplink_stats);
			if (clShares.length) {
				var devCols = { 'eth1': pal.total, 'awg0': pal.violet, 'warp': pal.rx, 'wg1': pal.cached };
				els.push(E('div', { 'style': 'margin-top:8px;font-weight:600;font-size:var(--obs-text-xs);' }, 'Распределение по аплинкам'));
				clShares.forEach(function(sh) {
					var bc = devCols[sh.dev] || pal.nodata;
					els.push(E('div', { 'style': 'margin-top:4px;' }, [
						E('div', { 'style': 'display:flex;justify-content:space-between;font-size:var(--obs-text-xs);', 'class': 'sm-mono' }, [
							E('span', { 'style': 'font-weight:600;' }, sh.dev + ' (' + sh.share + '%)'),
							E('span', { 'style': 'color:var(--sm-text-secondary);' }, utils.fmtBitsSpeed(sh.bps) + ' · ' + utils.fmtBytes(sh.bytes) + (sh.conns ? (' · ' + sh.conns + ' соед.') : ''))
						]),
						E('div', { 'class': 'sm-bar-track', 'style': 'height:4px;margin-top:2px;' }, [
							E('div', { 'class': 'sm-bar-fill', 'style': 'width:' + Math.max(2, Math.min(100, sh.share)) + '%;background:' + bc + ';' })
						])
					]));
				});
			}
		}

		if (node.kind === 'proxy' && meta.proxy) {
			var px = meta.proxy;
			els.push(kv('Прокси ядро', (px.name || 'Proxy') + (px.type ? (' (' + px.type + ')') : '')));
			if (px.clash_api_url) {
				els.push(kv('Clash API', px.clash_api_url + (px.clash_api_reachable === false ? ' (недоступен)' : ' (OK)')));
			}
			if (px.active_connections != null) els.push(kv('Активн. соед.', px.active_connections));
			if (px.dns_upstream) els.push(kv('DNS upstream', px.dns_upstream));
			if (px.fakeip_cidr) els.push(kv('FakeIP CIDR', px.fakeip_cidr));
		}

		if (meta.router) {
			if (meta.router.cpu_pct !== undefined && meta.router.cpu_pct !== null)
				els.push(kv('CPU', Number(meta.router.cpu_pct).toFixed(1) + '%'));
			els.push(kv('Load / RAM', (meta.router.load || '0') + ' · ' + (meta.router.mem_used_pct || 0) + '%'));
			els.push(kv('Conntrack', (meta.router.conntrack_count || 0) + ' / ' + (meta.router.conntrack_max || 0)));
			var rSum = meta.summary || {};
			var wanTrRx = Number(rSum.wan_transit_rx_bps) || 0;
			var wanTrTx = Number(rSum.wan_transit_tx_bps) || 0;
			var locRtrRx = Number(rSum.local_router_rx_bps) || 0;
			var locRtrTx = Number(rSum.local_router_tx_bps) || 0;
			var ulRx = Number(rSum.underlay_rx_bps) || 0;
			var ulTx = Number(rSum.underlay_tx_bps) || 0;
			if (wanTrRx > 0 || wanTrTx > 0 || rSum.wan_transit_rx_bps != null) {
				els.push(kv('WAN транзит', '↓ ' + utils.fmtBitsSpeed(wanTrRx) + ' · ↑ ' + utils.fmtBitsSpeed(wanTrTx)));
			}
			if (locRtrRx > 0 || locRtrTx > 0 || rSum.local_router_rx_bps != null) {
				els.push(kv('Локальный (к роутеру)', '↓ ' + utils.fmtBitsSpeed(locRtrRx) + ' · ↑ ' + utils.fmtBitsSpeed(locRtrTx)));
			}
			if (ulRx > 0 || ulTx > 0 || rSum.underlay_rx_bps != null) {
				els.push(kv('Underlay (туннель)', '↓ ' + utils.fmtBitsSpeed(ulRx) + ' · ↑ ' + utils.fmtBitsSpeed(ulTx)));
			}
			if (topo.lan_cidrs && topo.lan_cidrs.length) {
				els.push(kv('Подсети LAN', topo.lan_cidrs.join(', ')));
			}
			if (topo.proxy && topo.proxy.detected) {
				var tp = topo.proxy;
				els.push(E('div', { 'class': 'sm-text-violet', 'style': 'margin-top:6px;font-weight:600;font-size:var(--obs-text-xs);' }, 'Прокси / Туннелирующий движок'));
				els.push(kv('Прокси', (tp.name || 'Proxy') + (tp.clash_api_reachable === false ? ' · API недоступен' : (tp.clash_api_reachable ? ' · API OK' : ''))));
				if (tp.clash_api_url) els.push(kv('Clash API URL', tp.clash_api_url));
				if (tp.active_connections != null) els.push(kv('Clash соед.', tp.active_connections));
				if (tp.dns_upstream) els.push(kv('Proxy DNS', tp.dns_upstream));
				if (tp.fakeip_cidr) els.push(kv('FakeIP CIDR', tp.fakeip_cidr));
			}
			if (meta.dsaConduits && meta.dsaConduits.length) {
				els.push(kv('DSA CPU порт', meta.dsaConduits.map(function(d) {
					if (typeof d === 'string') {
						var dIface = null;
						for (var di = 0; meta.ifaces && di < meta.ifaces.length; di++) {
							if (meta.ifaces[di] && meta.ifaces[di].name === d) { dIface = meta.ifaces[di]; break; }
						}
						return d + ((dIface && dIface.speed_mbps) ? (' ' + dIface.speed_mbps + 'M') : '');
					}
					var dName = d.dev || d.name || 'eth0';
					var dSp = d.speed_mbps || 0;
					return dName + (dSp ? (' ' + dSp + 'M') : '');
				}).join(', ')));
			}
			if (meta.bridges && meta.bridges.length) {
				meta.bridges.forEach(function(mBr) {
					var vCount = (mBr.vlans && mBr.vlans.length) ? (' · ' + mBr.vlans.length + ' VLAN') : '';
					var brState = typeof mBr.vlan_filtering === 'boolean' ? (mBr.vlan_filtering ? 'filtering ON' : 'filtering OFF') : (mBr.state || 'up');
					els.push(kv((mBr.dev || 'br') + (mBr.logical && mBr.logical !== mBr.dev ? (' (' + mBr.logical + ')') : ''), brState + vCount));
				});
			}
			if (meta.fdbMissCount > 0) els.push(kv('FDB miss клиенты', meta.fdbMissCount));
			if (meta.fdbTip) els.push(kv('Совет FDB', meta.fdbTip));
			var mgmtR = meta.summary ? ((Number(meta.summary.management_rx_bps) || 0) + (Number(meta.summary.management_tx_bps) || 0)) : 0;
			if (mgmtR > 0) els.push(kv('UI опрос (искл.)', utils.fmtBitsSpeed(mgmtR)));
		}

		// Related top active flows for this node
		var visibleConns = ctx.state.topoShowMgmt ? conns : conns.filter(function(f) { return !utils.isManagementConn(f, topo); });
		var relConns = visibleConns.filter(function(f) {
			var fpChain = f.proxy_chain || f.clash_chain || '';
			if (meta.isRouterSelf) return utils.isRouterSourceConn(f, topo);
			if (meta.isUnknownEgress) return !f.egress_dev && !(f.via_proxy && fpChain && fpChain !== 'DIRECT');
			if (meta.proxyChain) return !f.egress_dev && f.via_proxy && fpChain === meta.proxyChain;
			if (node.kind === 'proxy') return !!f.via_proxy;
			if (node.kind === 'client') return f.client_ip === node.ip;
			if (node.kind === 'local_svc') return utils.isLocalEgressConn(f, topo, ifByName);
			if (node.kind === 'wan' || node.kind === 'vpn' || node.kind === 'vpn_cloud' || node.kind === 'chassis_port' || node.kind === 'vpn_peer_remote' || node.kind === 'gateway')
				return f.egress_dev === node.dev || f.underlay_for === node.dev;
			if (node.kind === 'lan_port' || node.kind === 'wifi_ap' || node.kind === 'vpn_server')
				return f.client_port === node.dev || f.client_dev === node.dev;
			if (node.kind === 'bridge')
				return f.client_dev === node.dev || (meta.bridge && meta.bridge.dev && f.client_dev === meta.bridge.dev);
			if (node.kind === 'domain')
				return (f.domain || f.remote_ip) === node.key || ((f.domain || f.remote_ip) + (f.underlay_for ? (' [' + f.underlay_for + ']') : '')) === node.key || (f.service + ' (' + f.remote_port + ')') === node.key;
			return true;
		}).slice(0, 6);

		els.push(E('div', { 'style': 'margin-top:10px;font-weight:600;font-size:var(--obs-text-xs);' }, 'Активные потоки узла (' + relConns.length + ')'));
		if (relConns.length) {
			relConns.forEach(function(f) {
				var pChain = f.proxy_chain || f.clash_chain || '';
				var ulInfo = f.underlay_for ? (' · underlay: ' + f.underlay_for) : '';
				var ipInfo = utils.formatConnIpInfo(f);
				var proxyInfo = f.via_proxy ? (' · via ' + (f.proxy_name || 'Proxy') + (pChain ? (' → ' + pChain) : '')) : '';
				var fakeInfo = ipInfo.isFake ? (' · FakeIP ' + ipInfo.displayIp) : '';
				var attrMeta = utils.getConnAttrMeta(f);
				var flowBadges = [];
				if (attrMeta) {
					flowBadges.push(E('span', { 'class': 'sm-attr-badge ' + attrMeta.cls, 'title': attrMeta.title }, attrMeta.code));
					flowBadges.push(E('span', {
						'class': 'sm-badge xs sm-mono ' + (attrMeta.quality === 'clash_api' ? 'violet' : (attrMeta.quality === 'estimate' ? 'warn' : 'muted')),
						'title': attrMeta.qualityTitle
					}, attrMeta.qualityLabel));
				}
				if (f.offload) {
					flowBadges.push(E('span', { 'class': 'sm-kern-badge offload', 'title': 'Fast-path / Flow Offload' }, 'Offload'));
				}
				if (f.nat_type) {
					flowBadges.push(E('span', { 'class': 'sm-kern-badge nat', 'title': 'Тип трансляции адресов (NAT)' }, String(f.nat_type)));
				}
				els.push(E('div', { 'class': 'sm-insp-kv', 'style': 'flex-direction:column;gap:2px;' }, [
					E('div', { 'style': 'display:flex;justify-content:space-between;gap:6px;align-items:center;' }, [
						E('span', { 'class': 'sm-mono', 'style': 'font-weight:600;overflow:hidden;text-overflow:ellipsis;max-width:168px;', 'title': f.domain || ipInfo.displayIp || '—' }, utils.middleTruncate(f.domain || ipInfo.displayIp || '—', 26)),
						E('span', { 'class': 'sm-mono sm-text-rx' }, utils.fmtBitsSpeed((f.rx_bps || 0) + (f.tx_bps || 0)))
					]),
					E('div', { 'class': 'sm-mono', 'style': 'font-size:var(--obs-text-2xs);color:var(--sm-text-secondary);' },
						(f.client_name || f.client_ip || '—') + ' → ' + (f.egress_dev || (pChain ? ('proxy:' + pChain) : '—')) + ' · ' + (f.service || f.proto || '') + proxyInfo + fakeInfo + ulInfo),
					flowBadges.length ? E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:4px;margin-top:2px;' }, flowBadges) : null
				].filter(Boolean)));
			});
		} else {
			els.push(E('div', { 'style': 'font-size:var(--obs-text-xs);color:var(--sm-text-secondary);padding:4px 0;' }, 'Нет активных потоков'));
		}

		// Quick contextual action buttons
		var btns = [];
		if (node.kind === 'client' && node.ip) {
			btns.push(E('button', {
				'type': 'button', 'class': 'sm-btn primary sm',
				'click': function() { ctx.openEntityDrawer('client', node.ip, node.label || node.ip, meta.client || null); }
			}, 'Открыть в Drawer'));
			btns.push(E('button', {
				'type': 'button', 'class': 'sm-btn sm',
				'click': function() { ctx.state.filterClientIp = node.ip; ctx.updateContextBar(); ctx.switchTab('connections'); }
			}, 'Фильтровать в Connections'));
			btns.push(E('button', {
				'type': 'button', 'class': 'sm-btn sm',
				'click': function() { ctx.prefillClientLimit(meta.client || { ip: node.ip, hostname: node.label }); }
			}, 'Задать лимит'));
		} else if (node.kind === 'domain' && node.key && !meta.isOtherBucket) {
			var domRaw = String(node.key).replace(/\s*\[.*\]$/, '');
			btns.push(E('button', {
				'type': 'button', 'class': 'sm-btn primary sm',
				'click': function() { ctx.openEntityDrawer('domain', domRaw, node.label || domRaw); }
			}, 'Открыть в Drawer'));
			btns.push(E('button', {
				'type': 'button', 'class': 'sm-btn sm',
				'click': function() { ctx.state.filterDomain = domRaw; ctx.updateContextBar(); ctx.switchTab('connections'); }
			}, 'Фильтровать в Connections'));
			if (domRaw.indexOf('.') > 0 && !/^\d+\.\d+\.\d+\.\d+$/.test(domRaw) && domRaw.indexOf(':') < 0) {
				btns.push(E('button', {
					'type': 'button', 'class': 'sm-btn danger sm',
					'click': function() { ctx.prefillBlockDomain(domRaw); }
				}, 'Блокировать домен'));
			}
		} else if ((node.kind === 'wan' || node.kind === 'vpn' || node.kind === 'vpn_cloud' || node.kind === 'gateway' || node.kind === 'chassis_port') && node.dev && !meta.isRouterSelf) {
			btns.push(E('button', {
				'type': 'button', 'class': 'sm-btn primary sm',
				'click': function() { ctx.state.filterUplink = node.dev; ctx.updateContextBar(); ctx.switchTab('connections'); }
			}, 'Фильтровать в Connections'));
		} else if (node.kind === 'proxy') {
			btns.push(E('button', {
				'type': 'button', 'class': 'sm-btn primary sm',
				'click': function() { ctx.switchTab('proxy'); }
			}, 'Открыть вкладку Proxy'));
			btns.push(E('button', {
				'type': 'button', 'class': 'sm-btn sm',
				'click': function() { ctx.state.filterProxy = 'proxy'; ctx.updateContextBar(); ctx.switchTab('connections'); }
			}, 'Фильтровать Proxy в Connections'));
		}
		if (graphCtrl.customPos[node.id]) {
			btns.push(E('button', {
				'type': 'button', 'class': 'sm-btn sm',
				'click': function() { delete graphCtrl.customPos[node.id]; rebuildGraphData(); scheduleGraphRedraw(); updateInspectorInPlace(); }
			}, 'Сбросить позицию'));
		}
		if (btns.length)
			els.push(E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;margin-top:10px;' }, btns));

		return els;
	}

function updateInspectorInPlace() {
		var box = document.getElementById('sm-topo-inspector');
		if (!box) return;
		box.innerHTML = '';
		buildInspectorContent().forEach(function(el) { box.appendChild(el); });
	}

		var api = {
			getSelectedTopoNode: getSelectedTopoNode,
			canNodeOpenDrawer: canNodeOpenDrawer,
			openNodeInDrawer: openNodeInDrawer,
			canNodeFilterFlows: canNodeFilterFlows,
			showNodeInFlows: showNodeInFlows,
			syncA11yNodeSelect: syncA11yNodeSelect,
			populateA11yNodeSelect: populateA11yNodeSelect,
			buildInspectorContent: buildInspectorContent,
			updateInspectorInPlace: updateInspectorInPlace
		};
		Object.assign(env, api);
		return api;
	}
});
