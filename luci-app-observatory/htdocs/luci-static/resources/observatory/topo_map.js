'use strict';
'require baseclass';
'require observatory.utils as utils';

return baseclass.extend({
	create: function(ctx, env) {
		env = env || (ctx && ctx._topoEnv) || {};
		var graphCtrl = env.graphCtrl || (ctx && ctx.graphCtrl) || { customPos: {}, nodes: [], edges: [], nodeMap: {}, domainBoxes: [], domainBoxRects: {}, ssidBoxes: [] };

		function applyTopoCanvasHeight(desiredH) {
			if (env.applyTopoCanvasHeight) return env.applyTopoCanvasHeight(desiredH);
		}

function linkThicknessFromLoad(bps, capMbps, opts) {
		var total = Number(bps) || 0;
		var o = opts || {};
		if (ctx.state.topoEdgeMetric === 'health') {
			if (o.hasErr || (o.health && o.health.reachable === false)) return 3.2;
			if ((o.dropDelta || 0) > 0 || (o.health && ((o.health.loss_pct || 0) > 0 || (o.health.rtt_ms || 0) > 120))) return 2.8;
			if (o.isDown || o.isFdbMiss) return 1.5;
			return total > 0 ? Math.max(2.0, Math.min(5.0, 2.0 + Math.log10(1 + total / 1024) * 0.7)) : 1.8;
		}
		if (total <= 0) return 1.3;
		if (capMbps && capMbps > 0) {
			var capBytes = capMbps * 125000;
			var util = Math.min(1, total / capBytes);
			return 2.0 + Math.sqrt(util) * 7.0;
		}
		return Math.min(8.5, 1.8 + Math.log10(1 + total / 1024) * 1.45);
	}

function isReducedMotion() {
		return !!(typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
	}

function linkColorFromHealth(bps, capMbps, isDown, optsOrHasErr, fallbackColor, palArg) {
		var opts = (optsOrHasErr && typeof optsOrHasErr === 'object') ? optsOrHasErr : { hasErr: !!optsOrHasErr };
		var pal = palArg || opts.pal || utils.getChartPalette();

		if (ctx.state.topoEdgeMetric === 'health') {
			if (opts.isL7Domain) return pal.cached;
			if (isDown || opts.isFdbMiss || opts.isDashed) return pal.nodata;
			var uh = opts.health || null;
			var hm = opts.healthMeta || null;
			var loss = (uh && uh.loss_pct != null) ? Number(uh.loss_pct) : 0;
			var rtt = (uh && uh.rtt_ms != null) ? Number(uh.rtt_ms) : null;
			if (opts.hasErr || (hm && hm.healthStatus === 'err') || (uh && (uh.reachable === false && (!hm || hm.healthStatus !== 'icmp_filtered'))) || loss >= 20 || opts.healthStatus === 'err' || opts.healthStatus === 'down')
				return pal.danger;
			if ((opts.dropDelta || 0) > 0 || (hm && (hm.healthStatus === 'icmp_filtered' || hm.healthStatus === 'warn')) || loss > 0 || (rtt !== null && rtt > 120) || opts.healthStatus === 'warn' || opts.healthStatus === 'icmp_filtered')
				return pal.warning;
			return pal.success;
		}

		// Speed mode: stroke color represents utilization/load ONLY (link type & errors use dash pattern + pill)
		var total = Number(bps) || 0;
		if (isDown || total <= 0) return pal.nodata;
		if (capMbps && capMbps > 0) {
			var util = total / (capMbps * 125000);
			if (util >= 0.8) return pal.danger;
			if (util >= 0.5) return pal.warning;
			return pal.success;
		}
		if (total >= 80 * 125000) return pal.danger;
		if (total >= 20 * 125000) return pal.warning;
		return opts.isL7Domain ? pal.cached : pal.success;
	}

function fitGraphToContent() {
		if (!graphCtrl.canvas || !graphCtrl.nodes || !graphCtrl.nodes.length) return;
		var w = graphCtrl.canvas.clientWidth || 900;
		var h = graphCtrl.canvas.clientHeight || 540;
		var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
		graphCtrl.nodes.forEach(function(n) {
			var hw = (n.w || 140) / 2;
			var hh = (n.h || 44) / 2;
			minX = Math.min(minX, n.x - hw);
			maxX = Math.max(maxX, n.x + hw);
			minY = Math.min(minY, n.y - hh);
			maxY = Math.max(maxY, n.y + hh);
		});
		(graphCtrl.ssidBoxes || []).forEach(function(sbox) {
			var members = (sbox.nodeIds || []).map(function(id) { return graphCtrl.nodeMap[id]; }).filter(Boolean);
			if (!members.length) return;
			members.forEach(function(m) {
				minX = Math.min(minX, m.x - (m.w || 140) / 2 - 8);
				maxX = Math.max(maxX, m.x + (m.w || 140) / 2 + 8);
				minY = Math.min(minY, m.y - (m.h || 48) / 2 - 15);
				maxY = Math.max(maxY, m.y + (m.h || 48) / 2 + 7);
			});
		});
		(graphCtrl.domainBoxes || []).forEach(function(box) {
			var members = (box.nodeIds || []).map(function(id) { return graphCtrl.nodeMap[id]; }).filter(Boolean);
			if (members.length) {
				members.forEach(function(m) {
					minX = Math.min(minX, m.x - (m.w || 140) / 2 - 18);
					maxX = Math.max(maxX, m.x + (m.w || 140) / 2 + 18);
					minY = Math.min(minY, m.y - (m.h || 48) / 2 - 26);
					maxY = Math.max(maxY, m.y + (m.h || 48) / 2 + 12);
				});
			} else if (box.fallbackAnchor) {
				minX = Math.min(minX, box.fallbackAnchor.x);
				maxX = Math.max(maxX, box.fallbackAnchor.x + box.fallbackAnchor.w);
				minY = Math.min(minY, box.fallbackAnchor.y);
				maxY = Math.max(maxY, box.fallbackAnchor.y + box.fallbackAnchor.h);
			}
		});
		if (!isFinite(minX) || !isFinite(maxX)) return;
		var padX = 34, padTop = 28, padBot = 46;
		var contentW = Math.max(80, (maxX - minX) + padX * 2);
		var contentH = Math.max(80, (maxY - minY) + padTop + padBot);
		var z = Math.max(0.30, Math.min(1.30, Math.min(w / contentW, h / contentH)));
		var cx = (minX + maxX) / 2;
		var cy = (minY + maxY) / 2;
		graphCtrl.zoom = Math.round(z * 100) / 100;
		graphCtrl.panX = -graphCtrl.zoom * (cx - w / 2);
		graphCtrl.panY = -graphCtrl.zoom * (cy - h / 2) - 8;
		var zb = document.getElementById('sm-topo-zoom-btn');
		if (zb) zb.textContent = Math.round(graphCtrl.zoom * 100) + '%';
	}

function layoutRow(list, yPos, w, minGap, cardW) {
		var count = list.length;
		if (!count) return;
		var span = Math.max((cardW + minGap) * (count - 1), Math.min(w - 140, (count - 1) * (cardW + 26)));
		var startX = (w - span) / 2;
		var step = count > 1 ? (span / (count - 1)) : 0;
		list.forEach(function(n, idx) {
			n.autoX = count === 1 ? (w / 2) : (startX + idx * step);
			n.autoY = yPos;
			var cp = graphCtrl.customPos[n.id];
			n.x = cp ? cp.x : n.autoX;
			n.y = cp ? cp.y : n.autoY;
		});
	}

function syncRouterChassisGeometry(rNode) {
		if (!rNode || rNode.shape !== 'chassis') return;
		var meta = rNode.meta || {};
		var swPorts = meta.lanSwitchPorts || [];
		var cw = rNode.w || 480;
		var ch = rNode.h || 88;
		rNode._swPortAnchors = {};
		if (swPorts.length > 0) {
			var tileGap = 6;
			var tileW = Math.min(54, Math.max(40, Math.floor((cw - 24) / swPorts.length) - tileGap));
			var tileH = 24;
			var totalStripW = swPorts.length * tileW + Math.max(0, swPorts.length - 1) * tileGap;
			var sx = rNode.x - totalStripW / 2;
			var sy = (rNode.y - ch / 2) + ch - 30;
			rNode._swTileW = tileW;
			rNode._swTileH = tileH;
			rNode._swTileGap = tileGap;
			swPorts.forEach(function(sp, idx) {
				var cx = sx + idx * (tileW + tileGap) + tileW / 2;
				rNode._swPortAnchors[sp.dev] = {
					x: cx,
					y: sy + tileH,
					bottomY: rNode.y + ch / 2,
					tileX: sx + idx * (tileW + tileGap),
					tileY: sy
				};
			});
		}
	}

function addOrthoEdge(edges, fromNode, toNode, rx_bps, tx_bps, opts, palArg) {
		opts = opts || {};
		if ((!fromNode && !opts.fromDomainBoxId) || !toNode) return;
		var total = (rx_bps || 0) + (tx_bps || 0);
		var cap = opts.capMbps || 0;
		var isDown = !!opts.isDown;
		var hasErr = !!opts.hasErr;
		var isOverlay = !!opts.isOverlay;
		var isL7Domain = !!opts.isL7Domain;
		var isFdbMiss = !!opts.isFdbMiss;
		var isDashed = !!opts.isDashed;
		var isWifiLink = !!opts.isWifiLink;
		var isCapApprox = !!opts.isCapApprox;
		var fromId = opts.fromDomainBoxId || (fromNode ? fromNode.id : 'dom');
		var healthLabel = opts.healthLabel || '';
		if (ctx.state.topoEdgeMetric === 'health' && !healthLabel) {
			var uh = opts.health || null;
			if (hasErr) healthLabel = 'HW Err';
			else if ((opts.dropDelta || 0) > 0) healthLabel = 'Drop +' + opts.dropDelta + '/s';
			else if (uh) {
				if (opts.healthMeta && opts.healthMeta.healthStatus === 'icmp_filtered') healthLabel = 'ICMP filt.';
				else if (uh.reachable === false) healthLabel = 'offline';
				else if (uh.rtt_ms != null) healthLabel = utils.fmtRtt(uh.rtt_ms) + (uh.loss_pct != null && uh.loss_pct > 0 ? (' · ' + uh.loss_pct + '%') : '');
			} else if (opts.wifiSignal != null) {
				healthLabel = opts.wifiSignal + ' dBm';
			}
		}
		edges.push({
			id: opts.id || (fromId + (opts.fromPort ? (':' + opts.fromPort) : '') + '->' + toNode.id),
			from: fromNode || null,
			fromPort: opts.fromPort || null,
			fromDomainBoxId: opts.fromDomainBoxId || null,
			to: toNode,
			rx_bps: rx_bps || 0,
			tx_bps: tx_bps || 0,
			total_bps: total,
			capMbps: cap,
			isDown: isDown,
			hasErr: hasErr,
			dropDelta: opts.dropDelta || 0,
			isOverlay: isOverlay,
			isL7Domain: isL7Domain,
			isFdbMiss: isFdbMiss,
			isDashed: isDashed,
			isWifiLink: isWifiLink,
			isCapApprox: isCapApprox,
			lw: isL7Domain ? 1.4 : linkThicknessFromLoad(total, cap, opts),
			color: linkColorFromHealth(total, cap, isDown, opts, opts.color, palArg || opts.pal),
			label: opts.label || '',
			healthLabel: healthLabel,
			health: opts.health || null,
			healthMeta: opts.healthMeta || null,
			healthStatus: opts.healthStatus || null,
			routeMeta: opts.routeMeta || null
		});
	}

function rebuildNetworkMapData() {
		if (!graphCtrl.canvas || !ctx.state.snapshot) return;
		var pal = utils.getChartPalette();
		var w = Math.max(760, graphCtrl.canvas.clientWidth || 920);
		var snap = ctx.state.snapshot;
		var topo = snap.topology || {};
		var ifaces = snap.interfaces || [];
		var clients = snap.clients || [];
		var allConns = (snap.connections || []).filter(ctx.matchesFilters);
		var conns = ctx.state.topoShowMgmt ? allConns : allConns.filter(function(c) { return !utils.isManagementConn(c, topo); });

		graphCtrl.domainBoxes = [];
		graphCtrl.ssidBoxes = [];
		graphCtrl.flowsFilteredInfo = null;

		var ifByName = {};
		ifaces.forEach(function(i) { ifByName[i.name] = i; });
		var healthByDev = {};
		(snap.uplink_health || []).forEach(function(uh) {
			if (uh && uh.dev) healthByDev[uh.dev] = uh;
		});

		var routerIpSet = {};
		(topo.router_ips || []).forEach(function(ip) { if (ip) routerIpSet[String(ip)] = true; });
		ifaces.forEach(function(i) {
			(i.ips || []).forEach(function(cidr) {
				var ip = String(cidr).split('/')[0];
				if (ip) routerIpSet[ip] = true;
			});
		});

		var nodes = [];
		var nodeMap = {};
		var pushNode = function(n) {
			nodeMap[n.id] = n;
			nodes.push(n);
			return n;
		};

		// Compute real flow counts & traffic per non-local egress_dev
		var egressFlowTraffic = {};
		conns.forEach(function(c) {
			if (utils.isLocalEgressConn(c, topo, ifByName)) return;
			if (!c.egress_dev) return;
			var ed = c.egress_dev;
			if (!egressFlowTraffic[ed]) egressFlowTraffic[ed] = { rx: 0, tx: 0, count: 0 };
			egressFlowTraffic[ed].rx += c.rx_bps || 0;
			egressFlowTraffic[ed].tx += c.tx_bps || 0;
			egressFlowTraffic[ed].count++;
		});

		// Tier 1A: ISP Gateways (Physical L3 Gateways)
		var gwNodes = [];
		var gwByDev = {};
		var seenCloud = {};
		(topo.gateways || []).forEach(function(gw) {
			var cid = 'gw:' + (gw.gw_ip || gw.dev);
			if (seenCloud[cid]) return;
			seenCloud[cid] = true;
			var iface = ifByName[gw.dev];
			var uh = healthByDev[gw.dev] || null;
			var metaH = utils.resolveUplinkHealthMeta(uh, snap);
			var gwHealthStatus = null;
			var gwHealthSub = '';
			if (uh) {
				if (metaH.healthStatus === 'icmp_filtered') {
					gwHealthStatus = 'icmp_filtered';
					gwHealthSub = 'ICMP filtered' + (uh.gw_neigh_state ? (' · ARP ' + uh.gw_neigh_state) : '');
				} else if (metaH.healthStatus === 'down' || metaH.healthStatus === 'err' || uh.reachable === false) {
					gwHealthStatus = 'err';
					gwHealthSub = (metaH.statusLabel || 'Offline') + (uh.gw_neigh_state ? (' · ARP ' + uh.gw_neigh_state) : '');
				} else {
					gwHealthStatus = (uh.loss_pct != null && uh.loss_pct > 0) ? 'warn' : 'ok';
					gwHealthSub = (uh.rtt_ms != null ? utils.fmtRtt(uh.rtt_ms) : 'RTT —') +
						(uh.loss_pct != null ? (' · loss ' + uh.loss_pct + '%') : '');
				}
			}
			var gNode = pushNode({
				id: cid,
				kind: 'gateway',
				shape: 'card',
				w: 196, h: gwHealthSub ? 52 : 44,
				label: gw.gw_ip ? ('ISP GW ' + gw.gw_ip) : ('ISP via ' + gw.dev),
				sub: String(gw.l3 || 'ipv4').toUpperCase() + ' · dev ' + gw.dev,
				healthSub: gwHealthSub,
				healthStatus: gwHealthStatus,
				state: iface ? iface.state : 'up',
				rx_bps: iface ? (iface.rx_bps || 0) : 0,
				tx_bps: iface ? (iface.tx_bps || 0) : 0,
				dev: gw.dev,
				meta: { gw: gw, iface: iface, health: uh, healthMeta: metaH }
			});
			gwNodes.push(gNode);
			if (gw.dev && !gwByDev[gw.dev]) gwByDev[gw.dev] = gNode;
		});

		if (gwNodes.length === 0) {
			gwNodes.push(pushNode({
				id: 'gw:internet',
				kind: 'gateway',
				shape: 'card',
				w: 196, h: 48,
				label: 'Internet / ISP',
				sub: 'Default Uplink',
				state: 'up',
				rx_bps: snap.summary ? (snap.summary.rx_bps || 0) : 0,
				tx_bps: snap.summary ? (snap.summary.tx_bps || 0) : 0,
				meta: {}
			}));
		}

		// Tier 1B: Individual Remote VPN Uplink Peer cards
		var peerNodes = [];
		var peerNodesByDev = {};
		var addedPeerKeys = {};
		var addRemotePeerNode = function(p, key) {
			if (addedPeerKeys[key]) return null;
			var iface = ifByName[p.dev];
			var uh = healthByDev[p.dev] || null;
			var role = iface ? utils.getIfaceRole(iface, snap) : (p.wg_role === 'server' ? 'vpn_server' : 'vpn_uplink');
			if (role === 'vpn_server' || p.wg_role === 'server') return null;
			if (!p.endpoint && p.allowed_ips && p.allowed_ips.length > 0 && p.allowed_ips.every(function(a) { return /\/(32|128)$/.test(a); }) && uh && uh.listen_port > 0)
				return null;
			var isDown = iface ? utils.isInactiveState(iface.state) : (!p.active && (p.latest_handshake_sec == null || p.latest_handshake_sec < 0));
			if (!ctx.state.topoShowInactive && isDown && !p.active && (!iface || ((iface.rx_bps || 0) + (iface.tx_bps || 0)) === 0) && !egressFlowTraffic[p.dev])
				return null;
			addedPeerKeys[key] = true;
			var ep = p.endpoint || (p.endpoint_ip ? (p.endpoint_ip + (p.endpoint_port ? (':' + p.endpoint_port) : '')) : '');
			var underlay = p.underlay_dev || (uh && uh.underlay_dev) || '';
			var hsText = (p.latest_handshake_sec != null && p.latest_handshake_sec >= 0) ? ('HS ' + utils.fmtHandshakeAge(p.latest_handshake_sec)) : 'нет HS';
			var hStatus = isDown ? 'down' : (p.active ? 'ok' : ((p.latest_handshake_sec != null && p.latest_handshake_sec >= 0) ? 'warn' : 'down'));
			var pNode = pushNode({
				id: 'peer:' + key,
				kind: 'vpn_peer_remote',
				shape: 'card',
				w: 210, h: 52,
				label: p.dev + ' · ' + (ep || 'Remote Peer'),
				sub: hsText + (underlay ? (' · via ' + underlay) : ''),
				healthSub: (p.allowed_ips && p.allowed_ips.length) ? p.allowed_ips.slice(0, 2).join(', ') : '',
				healthStatus: hStatus,
				state: iface ? iface.state : (p.active ? 'up' : 'down'),
				rx_bps: iface ? (iface.rx_bps || 0) : 0,
				tx_bps: iface ? (iface.tx_bps || 0) : 0,
				dev: p.dev,
				meta: { wgPeer: p, iface: iface, health: uh, underlayDev: underlay }
			});
			peerNodes.push(pNode);
			if (!peerNodesByDev[p.dev]) peerNodesByDev[p.dev] = [];
			peerNodesByDev[p.dev].push(pNode);
			return pNode;
		};

		(topo.wg_peers || []).forEach(function(p, idx) {
			if (!p || !p.dev) return;
			var key = p.dev + ':' + (p.endpoint || p.public_key || idx);
			addRemotePeerNode(p, key);
		});

		// Determine chassis top ports (WAN + VPN uplinks; NEVER bridges, DSA conduits, lan ports, or vpn servers)
		var topPortCandidates = [];
		var seenTopPort = {};
		var addTopCandidate = function(devName) {
			if (!devName || seenTopPort[devName] || devName === 'local' || devName === 'br-lan') return;
			var iface = ifByName[devName];
			if (!iface) return;
			if (utils.isDsaConduitIface(iface, topo)) return;
			var role = utils.getIfaceRole(iface, snap);
			if (role === 'wan' || role === 'vpn_uplink') {
				seenTopPort[devName] = true;
				topPortCandidates.push(devName);
			}
		};
		(topo.gateways || []).forEach(function(g) { addTopCandidate(g.dev); });
		(topo.uplinks || []).forEach(addTopCandidate);
		Object.keys(egressFlowTraffic).forEach(addTopCandidate);
		ifaces.forEach(function(i) { addTopCandidate(i.name); });

		var visibleTopPorts = topPortCandidates.filter(function(uname) {
			var iface = ifByName[uname];
			if (!iface) return false;
			var isVpn = utils.getIfaceRole(iface, snap) === 'vpn_uplink';
			var hasPeers = isVpn && peerNodesByDev[uname] && peerNodesByDev[uname].length > 0;
			var hasGw = !!gwByDev[uname];
			if (hasGw || hasPeers || egressFlowTraffic[uname]) return true;
			if (ctx.state.topoShowInactive) return true;
			return !utils.isInactiveState(iface.state) || ((iface.rx_bps || 0) + (iface.tx_bps || 0)) > 0;
		});

		// Fallback remote peer card if old backend lacks topo.wg_peers
		visibleTopPorts.forEach(function(uname) {
			var iface = ifByName[uname];
			if (iface && utils.getIfaceRole(iface, snap) === 'vpn_uplink' && !peerNodesByDev[uname]) {
				var uh = healthByDev[uname] || null;
				addRemotePeerNode({
					dev: uname,
					wg_role: 'uplink',
					endpoint: (uh && uh.endpoint) || '',
					latest_handshake_sec: uh ? uh.latest_handshake_sec : null,
					active: uh ? !!uh.reachable : !utils.isInactiveState(iface.state),
					underlay_dev: uh ? uh.underlay_dev : '',
					allowed_ips: []
				}, uname + ':fallback');
			}
		});

		// Order visibleTopPorts cleanly to match gwNodes + peerNodes (WAN first, VPN next) so Tier 1->2 links never cross
		var gwDevOrder = {};
		gwNodes.forEach(function(g, gi) {
			if (g.dev && gwDevOrder[g.dev] == null) gwDevOrder[g.dev] = gi;
		});
		var peerDevOrder = {};
		peerNodes.forEach(function(p, pi) {
			if (p.dev && peerDevOrder[p.dev] == null) peerDevOrder[p.dev] = pi;
		});
		visibleTopPorts.sort(function(a, b) {
			var ia = ifByName[a];
			var ib = ifByName[b];
			var va = (ia && utils.getIfaceRole(ia, snap) === 'vpn_uplink') ? 1 : 0;
			var vb = (ib && utils.getIfaceRole(ib, snap) === 'vpn_uplink') ? 1 : 0;
			if (va !== vb) return va - vb;
			if (va === 0) {
				var ga = gwDevOrder[a] != null ? gwDevOrder[a] : 9999;
				var gb = gwDevOrder[b] != null ? gwDevOrder[b] : 9999;
				if (ga !== gb) return ga - gb;
			} else {
				var pa = peerDevOrder[a] != null ? peerDevOrder[a] : 9999;
				var pb = peerDevOrder[b] != null ? peerDevOrder[b] : 9999;
				if (pa !== pb) return pa - pb;
			}
			return utils.natCompare(a, b);
		});

		// Tier 0 (optional toggle): Top Active Domains above Tier 1 (L7 flow dotted edges)
		var domainNodes = [];
		if (ctx.state.topoShowDomains) {
			var domAgg = {};
			conns.forEach(function(c) {
				var dk = c.domain || c.remote_ip;
				if (!dk) return;
				if (!domAgg[dk]) domAgg[dk] = { key: dk, isDomain: !!c.domain, rx: 0, tx: 0, egress: c.egress_dev || null, count: 0 };
				else if (!domAgg[dk].egress && c.egress_dev) domAgg[dk].egress = c.egress_dev;
				domAgg[dk].rx += c.rx_bps || 0;
				domAgg[dk].tx += c.tx_bps || 0;
				domAgg[dk].count++;
			});
			Object.keys(domAgg).map(function(k) { return domAgg[k]; })
				.sort(function(a, b) { return (b.rx + b.tx) - (a.rx + a.tx); })
				.slice(0, 8).forEach(function(d) {
					domainNodes.push({
						node: pushNode({
							id: 'dom:' + d.key,
							kind: 'domain',
							shape: 'card',
							w: 148, h: 38,
							label: d.key,
							sub: (d.isDomain ? 'Домен · ' : 'IP · ') + d.count + ' пот.',
							state: 'up',
							key: d.key,
							rx_bps: d.rx,
							tx_bps: d.tx,
							meta: { domainStat: d }
						}),
						egress: d.egress
					});
				});
		}

		// Multi-Bridge Enumeration (graceful fallback if topo.bridges is absent)
		var bridgesList = (Array.isArray(topo.bridges) && topo.bridges.length)
			? topo.bridges.slice()
			: [{
				dev: 'br-lan',
				logical: 'lan',
				ips: (ifByName['br-lan'] && ifByName['br-lan'].ips) ? ifByName['br-lan'].ips : [],
				ports: [],
				vlan_filtering: false,
				vlans: []
			}];

		var brByDev = {};
		var portToBridge = {};
		var apByDev = {};
		(topo.wifi_aps || []).forEach(function(ap) { if (ap && ap.dev) apByDev[ap.dev] = ap; });
		bridgesList.forEach(function(br) {
			if (!br || !br.dev) return;
			brByDev[br.dev] = br;
			(br.ports || []).forEach(function(p) {
				if (p && p.dev && !portToBridge[p.dev]) portToBridge[p.dev] = br.dev;
			});
		});
		var primaryBrDev = bridgesList[0].dev || 'br-lan';

		// Tier 2: Central Router Chassis Container + Top Port Pills + Bottom RJ45 Strip
		var rInfo = snap.router || {};
		var dsaConduits = (topo.dsa_conduits && topo.dsa_conduits.length)
			? topo.dsa_conduits
			: ifaces.filter(function(i) { return utils.isDsaConduitIface(i, topo); });

		var vpnServerDevs = [];
		var seenVpnSrv = {};
		ifaces.forEach(function(i) {
			if (utils.getIfaceRole(i, snap) === 'vpn_server' && !seenVpnSrv[i.name]) {
				seenVpnSrv[i.name] = true;
				vpnServerDevs.push(i.name);
			}
		});
		(snap.uplink_health || []).forEach(function(uh) {
			if (uh && uh.wg_role === 'server' && uh.dev && !seenVpnSrv[uh.dev]) {
				seenVpnSrv[uh.dev] = true;
				vpnServerDevs.push(uh.dev);
			}
		});

		var lanSwitchPorts = [];
		var swPortByDev = {};
		bridgesList.forEach(function(br) {
			(br.ports || []).forEach(function(p) {
				if (!p || !p.dev || apByDev[p.dev] || swPortByDev[p.dev]) return;
				var pIf = ifByName[p.dev] || {};
				var spObj = {
					dev: p.dev,
					bridge: br.dev,
					state: pIf.state || p.state || 'unknown',
					carrier: p.carrier != null ? p.carrier : pIf.carrier,
					speed_mbps: p.speed_mbps || pIf.speed_mbps || 0,
					duplex: p.duplex || pIf.duplex || '',
					rx_bps: pIf.rx_bps != null ? pIf.rx_bps : (p.rx_bps || 0),
					tx_bps: pIf.tx_bps != null ? pIf.tx_bps : (p.tx_bps || 0),
					hw_err_delta: utils.ifaceHwErrDelta(pIf) || utils.ifaceHwErrDelta(p),
					drop_delta: Number(pIf.drop_delta || p.drop_delta) || 0,
					rawPort: p,
					iface: pIf
				};
				swPortByDev[p.dev] = spObj;
				lanSwitchPorts.push(spObj);
			});
		});
		lanSwitchPorts.sort(function(a, b) { return utils.natCompare(a.dev, b.dev); });

		var nTopPorts = visibleTopPorts.length;
		var chassisW = Math.max(480, Math.min(760, nTopPorts * 144 + 44), lanSwitchPorts.length * 60 + 48);
		var fdbTool = topo.fdb_tool || null;
		var fdbTip = (fdbTool === 'brctl' || fdbTool === 'none') ? ('FDB: ' + fdbTool + ' -> apk add ip-bridge') : '';

		var chassisPills = [];
		(dsaConduits || []).forEach(function(d) {
			var nm = typeof d === 'string' ? d : (d.dev || d.name || 'eth0');
			var dIf = (typeof d === 'object' && d) ? d : ifByName[nm];
			var spVal = (dIf && dIf.speed_mbps) ? dIf.speed_mbps : 0;
			var sp = spVal ? (' ' + (spVal >= 1000 ? (spVal / 1000) + 'G' : spVal + 'M')) : '';
			chassisPills.push({ text: nm + ' CPU' + sp + ' (DSA)', tone: 'muted' });
		});
		bridgesList.slice(0, 4).forEach(function(br) {
			var bIf = ifByName[br.dev] || {};
			var bip = (br.ips && br.ips[0]) ? (' ' + br.ips[0]) : ((bIf.ips && bIf.ips[0]) ? (' ' + bIf.ips[0]) : '');
			var vf = (typeof br.vlan_filtering === 'boolean') ? (' · VLAN ' + (br.vlan_filtering ? 'ON' : 'OFF')) : '';
			chassisPills.push({ text: br.dev + bip + vf, tone: 'info' });
		});
		if (bridgesList.length > 4) {
			chassisPills.push({ text: '+' + (bridgesList.length - 4) + ' bridge', tone: 'info' });
		}
		if (topo.proxy && topo.proxy.detected) {
			chassisPills.push({
				text: 'Proxy: ' + (topo.proxy.name || topo.proxy.engine || 'Active') + (topo.proxy.clash_api_reachable ? ' · API' : ''),
				tone: 'proxy'
			});
		}
		if (fdbTip) chassisPills.push({ text: fdbTip, tone: 'warn' });
		(vpnServerDevs || []).forEach(function(sd) {
			chassisPills.push({ text: sd + ' Server', tone: 'vpn' });
		});

		function estimateChassisPillRows(pills, availW) {
			if (!pills || !pills.length) return 0;
			var rows = 1, curX = 0;
			pills.forEach(function(pl) {
				var pw = (String(pl.text || '').length * 6.1) + 14;
				if (curX > 0 && curX + pw > availW) {
					rows++;
					curX = pw + 6;
				} else {
					curX += pw + 6;
				}
			});
			return rows;
		}

		var portH = 28;
		var portGap = 10;
		var topZoneH = 6;
		var headerH = 24;
		var pillRows = estimateChassisPillRows(chassisPills, chassisW - 24);
		var pillsBlockH = pillRows > 0 ? (6 + pillRows * 18 + Math.max(0, pillRows - 1) * 4 + 4) : 4;
		var switchBlockH = lanSwitchPorts.length > 0 ? 34 : 6;
		var chassisH = Math.max(88, topZoneH + headerH + pillsBlockH + switchBlockH);

		var routerCpuPart = (rInfo.cpu_pct !== undefined && rInfo.cpu_pct !== null)
			? ('CPU ' + Number(rInfo.cpu_pct).toFixed(1) + '% · ')
			: '';
		var routerNode = pushNode({
			id: 'router:core',
			kind: 'router',
			shape: 'chassis',
			w: chassisW, h: chassisH,
			label: rInfo.hostname || 'OpenWrt Router',
			sub: routerCpuPart + 'Load ' + (rInfo.load || '0.00') + ' · RAM ' + (rInfo.mem_used_pct || 0) + '% · ' + conns.length + ' потоков',
			state: 'up',
			rx_bps: snap.summary ? (snap.summary.rx_bps || 0) : 0,
			tx_bps: snap.summary ? (snap.summary.tx_bps || 0) : 0,
			meta: {
				router: rInfo,
				summary: snap.summary,
				proxy: topo.proxy || null,
				lanCidrs: topo.lan_cidrs || [],
				dsaConduits: dsaConduits,
				bridges: bridgesList,
				fdbTool: fdbTool,
				fdbTip: fdbTip,
				vpnServers: vpnServerDevs,
				lanSwitchPorts: lanSwitchPorts,
				chassisPills: chassisPills,
				hasTopPorts: nTopPorts > 0,
				topPortH: portH,
				ifaces: ifaces
			}
		});

		// Top Perimeter Chassis Ports (docked on chassis top edge)
		var chassisPortNodes = [];
		var portW = Math.max(76, Math.min(158, Math.floor((chassisW - 24) / Math.max(1, nTopPorts)) - 8));
		var totalPortsW = nTopPorts * portW + Math.max(0, nTopPorts - 1) * 8;
		var startPortX = -totalPortsW / 2 + portW / 2;
		visibleTopPorts.forEach(function(uname, idx) {
			var iface = ifByName[uname];
			var isVpn = utils.getIfaceRole(iface, snap) === 'vpn_uplink';
			var uh = healthByDev[uname] || null;
			var metaH = utils.resolveUplinkHealthMeta(uh, snap);
			var spStr = iface.speed_mbps ? (iface.speed_mbps >= 1000 ? (iface.speed_mbps / 1000) + 'G' : iface.speed_mbps + 'M') : '';
			var ipShort = (iface.ips && iface.ips[0]) ? iface.ips[0].split('/')[0] : (isVpn ? 'WG overlay' : (iface.proto || 'wan'));
			var offsetX = startPortX + idx * (portW + 8);
			var offsetY = -(chassisH / 2 + portH / 2 + portGap);
			var cpNode = pushNode({
				id: 'cport:' + uname,
				kind: 'chassis_port',
				subKind: isVpn ? 'vpn' : 'wan',
				shape: 'port_pill',
				w: portW, h: portH,
				offsetX: offsetX,
				offsetY: offsetY,
				parentRouterId: 'router:core',
				label: uname + (spStr ? (' ' + spStr) : ''),
				sub: ipShort,
				state: iface.state,
				speed_mbps: iface.speed_mbps || 0,
				rx_bps: iface.rx_bps || 0,
				tx_bps: iface.tx_bps || 0,
				errors: utils.ifaceHwErrDelta(iface),
				dropDelta: Number(iface.drop_delta) || 0,
				healthStatus: metaH ? metaH.healthStatus : null,
				dev: uname,
				meta: { iface: iface, flows: egressFlowTraffic[uname] || null, health: uh, healthMeta: metaH, isVpn: isVpn }
			});
			chassisPortNodes.push(cpNode);
		});

		// Classify clients BEFORE Tier 3 so we know FDB hits, FDB misses, bridge membership, and VPN peers
		var filteredClients = clients.filter(function(c) {
			if (!c) return false;
			if (c.is_router || c.entity_type === 'router' || routerIpSet[c.ip]) return false;
			if (ctx.state.filterClientIp && c.ip !== ctx.state.filterClientIp) return false;
			if (ctx.state.search.trim() !== '') {
				var q = ctx.state.search.trim().toLowerCase();
				var hay = [c.hostname, c.ip, c.mac, c.port, c.dev, c.master, c.wifi && c.wifi.ssid, c.wg_client_badge && c.wg_client_badge.dev].join(' ').toLowerCase();
				if (hay.indexOf(q) < 0) return false;
			}
			return true;
		});

		var sortedClients = filteredClients.slice().sort(function(a, b) {
			var sa = (a.rx_bps || 0) + (a.tx_bps || 0);
			var sb = (b.rx_bps || 0) + (b.tx_bps || 0);
			if (sb !== sa) return sb - sa;
			return (b.conn_count || 0) - (a.conn_count || 0);
		});

		var MAX_VISIBLE_CLIENTS = Math.max(12, Number(ctx.state.topoClientLimit) || 24);
		var shownClients = sortedClients.slice(0, MAX_VISIBLE_CLIENTS);
		var hiddenClients = sortedClients.slice(MAX_VISIBLE_CLIENTS);

		var fdbClientMap = {};
		var fdbMissByBridge = {};
		var unverifiedClients = [];
		var vpnPeerClients = {};
		var totalFdbMissCount = 0;

		function resolveClientBridge(c, pDev) {
			if (c && c.master && brByDev[c.master]) return c.master;
			if (pDev && apByDev[pDev] && apByDev[pDev].master && brByDev[apByDev[pDev].master]) return apByDev[pDev].master;
			if (pDev && portToBridge[pDev]) return portToBridge[pDev];
			if (pDev && brByDev[pDev]) return pDev;
			if (c && c.dev && brByDev[c.dev]) return c.dev;
			if (c && c.ip) {
				for (var bi = 0; bi < bridgesList.length; bi++) {
					var br = bridgesList[bi];
					if (!br || !br.dev) continue;
					var brIps = (Array.isArray(br.ips) && br.ips.length)
						? br.ips
						: ((ifByName[br.dev] && Array.isArray(ifByName[br.dev].ips)) ? ifByName[br.dev].ips : []);
					for (var ii = 0; ii < brIps.length; ii++) {
						if (utils.ipMatchesSubnet(c.ip, brIps[ii])) return br.dev;
					}
				}
			}
			return null;
		}

		shownClients.forEach(function(c) {
			var isVpnPeer = (c.entity_type === 'vpn_peer' || c.conn_type === 'vpn');
			if (isVpnPeer) {
				var vDev = c.port || c.dev || (vpnServerDevs[0] || 'wg1');
				if (!vpnPeerClients[vDev]) vpnPeerClients[vDev] = [];
				vpnPeerClients[vDev].push(c);
				if (!seenVpnSrv[vDev]) {
					seenVpnSrv[vDev] = true;
					vpnServerDevs.push(vDev);
				}
				return;
			}
			var hasFdbField = (typeof c.fdb_verified === 'boolean');
			var pDev = c.port || c.dev || '';
			var verified = hasFdbField ? c.fdb_verified : !!(c.is_wifi || (pDev && !brByDev[pDev] && pDev !== 'unknown'));
			if (verified && pDev && !brByDev[pDev]) {
				if (!fdbClientMap[pDev]) fdbClientMap[pDev] = [];
				fdbClientMap[pDev].push(c);
			} else {
				totalFdbMissCount++;
				var brKey = resolveClientBridge(c, pDev);
				if (brKey) {
					if (!fdbMissByBridge[brKey]) fdbMissByBridge[brKey] = [];
					fdbMissByBridge[brKey].push(c);
				} else {
					unverifiedClients.push(c);
				}
			}
		});

		var hiddenByBridge = {};
		var hiddenByVpn = {};
		var hiddenUnverified = [];
		hiddenClients.forEach(function(hc) {
			var isVpnH = (hc.entity_type === 'vpn_peer' || hc.conn_type === 'vpn');
			if (isVpnH) {
				var vDev = hc.port || hc.dev || (vpnServerDevs[0] || 'vpn');
				if (!hiddenByVpn[vDev]) hiddenByVpn[vDev] = [];
				hiddenByVpn[vDev].push(hc);
				if (!seenVpnSrv[vDev]) {
					seenVpnSrv[vDev] = true;
					vpnServerDevs.push(vDev);
				}
				return;
			}
			var hBr = resolveClientBridge(hc, hc.port || hc.dev || '');
			if (hBr) {
				if (!hiddenByBridge[hBr]) hiddenByBridge[hBr] = [];
				hiddenByBridge[hBr].push(hc);
			} else {
				hiddenUnverified.push(hc);
			}
		});
		routerNode.meta.fdbMissCount = totalFdbMissCount;

		function makeClientCardNode(c, bridgeDev) {
			var isVpnPeer = (c.entity_type === 'vpn_peer' || c.conn_type === 'vpn');
			var pDev = c.port || c.dev || '';
			var hasFdbField = (typeof c.fdb_verified === 'boolean');
			var fdbVerified = !isVpnPeer && (hasFdbField ? c.fdb_verified : !!(c.is_wifi || (pDev && !brByDev[pDev] && pDev !== 'unknown')));
			var shares = utils.computeUplinkShares(c.uplink_stats);
			var upShort = shares.slice(0, 2).map(function(u) { return u.dev + ' ' + u.share + '%'; }).join(' · ');
			var isAnomaly = !!c.subnet_anomaly;
			var anomalyTxt = c.anomaly_reason || (bridgeDev ? ('IP вне подсети ' + bridgeDev) : 'IP вне известных подсетей');
			var wgBadgeTxt = (c.wg_client_badge && c.wg_client_badge.dev) ? ('WG→' + c.wg_client_badge.dev) : (isVpnPeer ? 'VPN' : '');
			var unverifiedSub = bridgeDev ? 'Порт не определён' : 'Порт/bridge не опр.';
			var wifiSub = (!fdbVerified && !isVpnPeer)
				? unverifiedSub
				: ((c.is_wifi && c.wifi)
					? ((c.wifi.band ? utils.localizeBand(c.wifi.band) + ' · ' : '') + (c.wifi.signal != null ? (c.wifi.signal + 'dBm') : 'Wi-Fi') + (c.wifi.retry_pct != null ? (' · ret ' + c.wifi.retry_pct + '%') : ''))
					: (pDev && fdbVerified ? pDev : (isVpnPeer ? 'VPN peer' : unverifiedSub)));
			var cardHealthSub = isAnomaly ? ('⚠ ' + anomalyTxt) : upShort;

			var hasHostname = !!(c.hostname && c.hostname !== c.ip);
			return pushNode({
				id: 'cli:' + c.ip,
				kind: 'client',
				shape: 'card',
				w: 184, h: cardHealthSub ? 50 : 44,
				label: hasHostname ? c.hostname : c.ip,
				sub: hasHostname ? (c.ip + (wifiSub ? (' · ' + wifiSub) : '')) : (wifiSub || c.ip),
				healthSub: cardHealthSub,
				healthStatus: isAnomaly ? 'warn' : null,
				dohSuspect: !!c.doh_suspect,
				subnetAnomaly: isAnomaly,
				anomalyReason: isAnomaly ? anomalyTxt : '',
				wgBadge: wgBadgeTxt,
				bridgeDev: bridgeDev || null,
				state: 'up',
				ip: c.ip,
				rx_bps: c.rx_bps || 0,
				tx_bps: c.tx_bps || 0,
				conn_type: c.conn_type,
				meta: { client: c, bridge: bridgeDev ? brByDev[bridgeDev] : null }
			});
		}

		function makeHiddenAggNode(id, label, bridgeDev, list) {
			var hidRx = 0, hidTx = 0, hidRxB = 0, hidTxB = 0, hidConns = 0;
			list.forEach(function(hc) {
				hidRx += Number(hc.rx_bps) || 0;
				hidTx += Number(hc.tx_bps) || 0;
				hidRxB += Number(hc.rx_bytes) || 0;
				hidTxB += Number(hc.tx_bytes) || 0;
				hidConns += Number(hc.conn_count) || 0;
			});
			return pushNode({
				id: id,
				kind: 'client_agg',
				shape: 'card',
				w: CLIENT_W, h: 48,
				label: label,
				sub: list.length + ' кл. · ' + hidConns + ' пот.',
				state: 'up',
				rx_bps: hidRx,
				tx_bps: hidTx,
				bridgeDev: bridgeDev || null,
				meta: { hiddenClients: list, rx_bytes: hidRxB, tx_bytes: hidTxB, conn_count: hidConns }
			});
		}

		// Helper: compute optimal compact 2D sub-grid dimensions
		function gridColsFor(count) {
			if (count <= 1) return 1;
			if (count <= 6) return 2;
			return 3;
		}

		var CLIENT_W = 184;
		var CLIENT_H = 50;
		var GRID_GAP_X = 26;
		var GRID_GAP_Y = 20;
		var PARENT_CHILD_GAP_Y = 44;
		var BRANCH_GAP_X = 28;
		var GROUP_GAP_X = 44;
		var GROUP_GAP_Y = 34;

		var swPortOrder = {};
		lanSwitchPorts.forEach(function(sp, idx) {
			if (sp && sp.dev && swPortOrder[sp.dev] == null) swPortOrder[sp.dev] = idx;
		});

		// Build per-bridge clusters (Multi-bridge / VLAN containers + zero duplicate lanX cards!)
		var bridgeGroups = [];
		var clientEdgeSpecs = []; // { fromNode, fromPort, fromDomainBoxId, toNode, edgeOpts, isChildGridEdge, clusterRef }
		var accessEdgeSpecs = []; // { fromNode, fromPort, toNode, edgeOpts }
		var allSsidGroups = {}; // bridgeDev + '::' + ssid -> { ssid, nodeIds }
		var consumedFdbDevs = {};

		bridgesList.forEach(function(br) {
			var brDev = br.dev;
			var brBoxId = 'dombox:' + brDev;
			var brNodeIds = [];
			var clusters = [];

			// 1. Wi-Fi AP clusters belonging to this bridge (keep APs with same SSID contiguous)
			var ssidClusterRank = {};
			var nextSsidRank = 0;
			var wifiClusters = [];
			(topo.wifi_aps || []).forEach(function(ap, apIdx) {
				var apBridge = (ap.master && brByDev[ap.master]) ? ap.master : (portToBridge[ap.dev] || primaryBrDev);
				if (apBridge !== brDev) return;
				consumedFdbDevs[ap.dev] = true;
				var attached = fdbClientMap[ap.dev] || [];
				var apIf = ifByName[ap.dev] || {};
				var isDown = utils.isInactiveState(ap.state);
				if (!ctx.state.topoShowInactive && isDown && attached.length === 0)
					return;

				var bandTxt = utils.localizeBand(ap.band) || 'Wi-Fi';
				var chHt = [ap.channel ? ('ch' + ap.channel) : '', ap.htmode || ''].filter(Boolean).join(' ');
				var apHeader = [bandTxt, chHt].filter(Boolean).join(' · ');
				var phyDev = (ap.phy ? (ap.phy + ' · ') : '') + ap.dev + ' (' + attached.length + ')';
				var apAir = [
					ap.channel_busy_pct != null ? ('busy ' + ap.channel_busy_pct + '%') : '',
					ap.noise_dbm != null ? (ap.noise_dbm + 'dBm') : ''
				].filter(Boolean).join(' · ');
				var wn = pushNode({
					id: 'acc:' + ap.dev,
					kind: 'wifi_ap',
					shape: 'card',
					w: 196, h: 52,
					label: apHeader || ('AP: ' + (ap.ssid || ap.dev)),
					sub: phyDev + (apAir ? (' · ' + apAir) : ''),
					healthSub: (ap.ssid ? ('SSID: ' + ap.ssid + ' · ') : '') + phyDev + (apAir ? (' · ' + apAir) : ''),
					healthStatus: isDown ? 'warn' : null,
					state: ap.state || 'up',
					rx_bps: ap.rx_bps || 0,
					tx_bps: ap.tx_bps || 0,
					isLanSide: true,
					errors: utils.ifaceHwErrDelta(apIf),
					dropDelta: Number(apIf.drop_delta) || 0,
					dev: ap.dev,
					bridgeDev: brDev,
					meta: { ap: ap, iface: apIf, bridge: br, clients: attached }
				});
				brNodeIds.push(wn.id);
				accessEdgeSpecs.push({
					fromNode: routerNode,
					toNode: wn,
					edgeOpts: {
						isDown: isDown,
						hasErr: (wn.errors || 0) > 0,
						dropDelta: wn.dropDelta || 0
					}
				});

				var ssidKey = ap.ssid || ('__ap_' + apIdx);
				if (ssidClusterRank[ssidKey] == null) ssidClusterRank[ssidKey] = nextSsidRank++;
				if (ap.ssid) {
					var sk = brDev + '::' + ap.ssid;
					if (!allSsidGroups[sk]) allSsidGroups[sk] = { ssid: ap.ssid, nodeIds: [] };
					allSsidGroups[sk].nodeIds.push(wn.id);
				}

				var apChildren = [];
				var apClusterObj = {
					parentNode: wn,
					children: apChildren,
					cols: 1,
					rows: 0,
					w: wn.w,
					h: wn.h,
					sortGroup: 0,
					sortOrder: ssidClusterRank[ssidKey] * 1000 + apIdx
				};
				attached.forEach(function(c) {
					var cNode = makeClientCardNode(c, brDev);
					brNodeIds.push(cNode.id);
					apChildren.push(cNode);
					var rxR = Number(c.wifi && c.wifi.rx_rate) || 0;
					var txR = Number(c.wifi && c.wifi.tx_rate) || 0;
					var minR = (rxR > 0 && txR > 0) ? Math.min(rxR, txR) : (rxR || txR);
					var effWifiCap = minR > 0 ? Math.round(0.6 * minR) : 0;
					clientEdgeSpecs.push({
						fromNode: wn,
						toNode: cNode,
						clusterRef: apClusterObj,
						edgeOpts: {
							capMbps: effWifiCap,
							isWifiLink: true,
							isCapApprox: effWifiCap > 0,
							wifiSignal: (c.wifi && c.wifi.signal != null) ? c.wifi.signal : null
						}
					});
				});

				var cols = gridColsFor(apChildren.length);
				var rows = Math.ceil(apChildren.length / cols);
				var gridW = apChildren.length ? (cols * CLIENT_W + (cols - 1) * GRID_GAP_X) : 0;
				apClusterObj.cols = cols;
				apClusterObj.rows = rows;
				apClusterObj.w = Math.max(wn.w, gridW);
				apClusterObj.h = wn.h + (rows > 0 ? (PARENT_CHILD_GAP_Y + rows * CLIENT_H + (rows - 1) * GRID_GAP_Y) : 0);
				wifiClusters.push(apClusterObj);
			});
			wifiClusters.sort(function(a, b) { return a.sortOrder - b.sortOrder; });
			wifiClusters.forEach(function(wc) { clusters.push(wc); });

			// 2. Switch / Wired ports on this bridge (ordered by chassis RJ45 swPortOrder to prevent edge crossings)
			(br.ports || []).forEach(function(p, pIdx) {
				if (!p || !p.dev || apByDev[p.dev]) return;
				consumedFdbDevs[p.dev] = true;
				var attached = fdbClientMap[p.dev] || [];
				var pIf = ifByName[p.dev] || p;
				var isDown = utils.isInactiveState(p.state) || (p.carrier === 0) || (pIf && utils.isInactiveState(pIf.state));
				var spSpeed = p.speed_mbps || pIf.speed_mbps || 0;
				var pErr = utils.ifaceHwErrDelta(pIf) || utils.ifaceHwErrDelta(p);
				var pDrop = Number(pIf.drop_delta || p.drop_delta) || 0;
				var pOrder = (swPortOrder[p.dev] != null) ? swPortOrder[p.dev] : (1000 + pIdx);

				if (attached.length === 1) {
					// Direct RJ45 port-pin -> client in its own dedicated 1-row cluster (never hides behind Row 1!)
					var cObj = attached[0];
					var cNode = makeClientCardNode(cObj, brDev);
					brNodeIds.push(cNode.id);
					clientEdgeSpecs.push({
						fromNode: routerNode,
						fromPort: p.dev,
						toNode: cNode,
						edgeOpts: {
							capMbps: spSpeed,
							isDown: isDown,
							hasErr: pErr > 0,
							dropDelta: pDrop,
							label: p.dev
						}
					});
					clusters.push({
						parentNode: null,
						children: [cNode],
						cols: 1,
						rows: 1,
						w: CLIENT_W,
						h: CLIENT_H,
						sortGroup: 1,
						sortOrder: pOrder
					});
				} else if (attached.length >= 2 || ctx.state.topoShowIdlePorts || (isDown && ctx.state.topoShowInactive)) {
					// Multi-client switch/hub on port OR explicitly requested idle port card
					var sp = spSpeed ? (spSpeed >= 1000 ? (spSpeed / 1000) + 'G' : spSpeed + 'M') : '';
					var branchLbl = attached.length >= 2 ? ('Switch: ' + p.dev) : ('Port: ' + p.dev);
					var ln = pushNode({
						id: 'acc:' + p.dev,
						kind: 'lan_port',
						shape: 'card',
						w: 176, h: 48,
						label: branchLbl,
						sub: (isDown ? 'DOWN' : (sp ? (sp + (p.duplex === 'full' ? ' Full' : '')) : (p.state || 'up'))) + ' · ' + brDev + ' (' + attached.length + ')',
						state: isDown ? 'down' : (p.state || 'up'),
						speed_mbps: spSpeed,
						rx_bps: pIf.rx_bps != null ? pIf.rx_bps : (p.rx_bps || 0),
						tx_bps: pIf.tx_bps != null ? pIf.tx_bps : (p.tx_bps || 0),
						isLanSide: true,
						errors: pErr,
						dropDelta: pDrop,
						dev: p.dev,
						bridgeDev: brDev,
						meta: { port: p, bridge: br, iface: pIf, clients: attached }
					});
					brNodeIds.push(ln.id);
					accessEdgeSpecs.push({
						fromNode: routerNode,
						fromPort: p.dev,
						toNode: ln,
						edgeOpts: {
							capMbps: spSpeed,
							isDown: isDown,
							hasErr: pErr > 0,
							dropDelta: pDrop
						}
					});
					var swChildren = [];
					var swClusterObj = {
						parentNode: ln,
						children: swChildren,
						cols: 1,
						rows: 0,
						w: ln.w,
						h: ln.h,
						sortGroup: 1,
						sortOrder: pOrder
					};
					attached.forEach(function(cObj) {
						var cNode = makeClientCardNode(cObj, brDev);
						brNodeIds.push(cNode.id);
						swChildren.push(cNode);
						clientEdgeSpecs.push({
							fromNode: ln,
							toNode: cNode,
							clusterRef: swClusterObj,
							edgeOpts: { capMbps: spSpeed }
						});
					});
					var swCols = gridColsFor(swChildren.length);
					var swRows = Math.ceil(swChildren.length / swCols);
					var swGridW = swChildren.length ? (swCols * CLIENT_W + (swCols - 1) * GRID_GAP_X) : 0;
					swClusterObj.cols = swCols;
					swClusterObj.rows = swRows;
					swClusterObj.w = Math.max(ln.w, swGridW);
					swClusterObj.h = ln.h + (swRows > 0 ? (PARENT_CHILD_GAP_Y + swRows * CLIENT_H + (swRows - 1) * GRID_GAP_Y) : 0);
					clusters.push(swClusterObj);
				}
			});

			// 2b. Safety catch for FDB-verified ports not listed in br.ports / wifi_aps
			Object.keys(fdbClientMap).forEach(function(pDev, exIdx) {
				if (consumedFdbDevs[pDev]) return;
				var listP = fdbClientMap[pDev] || [];
				if (!listP.length) return;
				if (resolveClientBridge(listP[0], pDev) !== brDev) return;
				consumedFdbDevs[pDev] = true;
				var pIf = ifByName[pDev] || {};
				var ln = pushNode({
					id: 'acc:' + pDev,
					kind: 'lan_port',
					shape: 'card',
					w: 176, h: 48,
					label: 'Port: ' + pDev,
					sub: (pIf.state || 'up') + ' · ' + brDev + ' (' + listP.length + ')',
					state: pIf.state || 'up',
					speed_mbps: pIf.speed_mbps || 0,
					rx_bps: pIf.rx_bps || 0,
					tx_bps: pIf.tx_bps || 0,
					isLanSide: true,
					errors: utils.ifaceHwErrDelta(pIf),
					dropDelta: Number(pIf.drop_delta) || 0,
					dev: pDev,
					bridgeDev: brDev,
					meta: { bridge: br, iface: pIf, clients: listP }
				});
				brNodeIds.push(ln.id);
				accessEdgeSpecs.push({
					fromNode: routerNode,
					toNode: ln,
					edgeOpts: { capMbps: pIf.speed_mbps || 0, hasErr: (ln.errors || 0) > 0, dropDelta: ln.dropDelta || 0 }
				});
				var exChildren = [];
				var exClusterObj = {
					parentNode: ln,
					children: exChildren,
					cols: 1,
					rows: 0,
					w: ln.w,
					h: ln.h,
					sortGroup: 2,
					sortOrder: exIdx
				};
				listP.forEach(function(cObj) {
					var cNode = makeClientCardNode(cObj, brDev);
					brNodeIds.push(cNode.id);
					exChildren.push(cNode);
					clientEdgeSpecs.push({
						fromNode: ln,
						toNode: cNode,
						clusterRef: exClusterObj,
						edgeOpts: { capMbps: pIf.speed_mbps || 0 }
					});
				});
				var eCols = gridColsFor(exChildren.length);
				var eRows = Math.ceil(exChildren.length / eCols);
				exClusterObj.cols = eCols;
				exClusterObj.rows = eRows;
				exClusterObj.w = Math.max(ln.w, eCols * CLIENT_W + (eCols - 1) * GRID_GAP_X);
				exClusterObj.h = ln.h + (eRows > 0 ? (PARENT_CHILD_GAP_Y + eRows * CLIENT_H + (eRows - 1) * GRID_GAP_Y) : 0);
				clusters.push(exClusterObj);
			});

			// 3. FDB-miss / Bridge-direct clients in this bridge (outer right of bridge)
			var fdbRawList = fdbMissByBridge[brDev] || [];
			var brHidden = hiddenByBridge[brDev] || [];
			var fdbNodes = fdbRawList.map(function(cObj) {
				var cn = makeClientCardNode(cObj, brDev);
				brNodeIds.push(cn.id);
				return cn;
			});

			// Append per-bridge +N overflow card to this specific bridge
			var aggNode = null;
			if (brHidden.length > 0) {
				aggNode = makeHiddenAggNode(
					'cli:__more__:' + brDev,
					'+' + brHidden.length + ' ещё (' + brDev + ')',
					brDev,
					brHidden
				);
				brNodeIds.push(aggNode.id);
				fdbNodes.push(aggNode);
			}

			if (fdbNodes.length === 1) {
				var singleFdb = fdbNodes[0];
				clientEdgeSpecs.push({
					fromNode: routerNode,
					toNode: singleFdb,
					edgeOpts: {
						isFdbMiss: singleFdb !== aggNode,
						isDashed: true,
						label: singleFdb === aggNode ? ('+' + brHidden.length + ' кл.') : 'Порт не опр.'
					}
				});
				clusters.push({
					parentNode: null,
					children: fdbNodes,
					cols: 1,
					rows: 1,
					w: CLIENT_W,
					h: CLIENT_H,
					sortGroup: 3,
					sortOrder: 0
				});
			} else if (fdbNodes.length >= 2) {
				// Use a bridge L2 hub parent so gutter-routed edges never cut through lower-row client cards
				// and the "Порт не опр." label appears once on the trunk instead of stacking per client.
				var fdbRxSum = 0, fdbTxSum = 0;
				fdbNodes.forEach(function(fn) {
					fdbRxSum += Number(fn.rx_bps) || 0;
					fdbTxSum += Number(fn.tx_bps) || 0;
				});
				var brIfObj = ifByName[brDev] || null;
				var fdbHub = pushNode({
					id: 'acc:fdb:' + brDev,
					kind: 'bridge',
					shape: 'card',
					w: 204, h: 46,
					label: brDev + ' · FDB не опр.',
					sub: fdbNodes.length + ' кл. · общий L2 мост',
					state: (brIfObj && brIfObj.state) ? brIfObj.state : 'up',
					rx_bps: fdbRxSum,
					tx_bps: fdbTxSum,
					isLanSide: true,
					dev: brDev,
					bridgeDev: brDev,
					meta: { bridge: br, iface: brIfObj, fdbTool: fdbTool, clients: fdbRawList }
				});
				brNodeIds.push(fdbHub.id);
				accessEdgeSpecs.push({
					fromNode: routerNode,
					toNode: fdbHub,
					edgeOpts: { isFdbMiss: true, isDashed: true, label: 'Порт не опр.' }
				});
				var fCols = gridColsFor(fdbNodes.length);
				var fRows = Math.ceil(fdbNodes.length / fCols);
				var fGridW = fCols * CLIENT_W + (fCols - 1) * GRID_GAP_X;
				var fdbClusterObj = {
					parentNode: fdbHub,
					children: fdbNodes,
					cols: fCols,
					rows: fRows,
					w: Math.max(fdbHub.w, fGridW),
					h: fdbHub.h + PARENT_CHILD_GAP_Y + fRows * CLIENT_H + (fRows - 1) * GRID_GAP_Y,
					sortGroup: 3,
					sortOrder: 0
				};
				fdbNodes.forEach(function(fn) {
					clientEdgeSpecs.push({
						fromNode: fdbHub,
						toNode: fn,
						clusterRef: fdbClusterObj,
						edgeOpts: {
							isFdbMiss: fn !== aggNode,
							isDashed: true,
							label: fn === aggNode ? ('+' + brHidden.length + ' кл.') : ''
						}
					});
				});
				clusters.push(fdbClusterObj);
			}

			clusters.sort(function(a, b) {
				if ((a.sortGroup || 0) !== (b.sortGroup || 0))
					return (a.sortGroup || 0) - (b.sortGroup || 0);
				return (a.sortOrder || 0) - (b.sortOrder || 0);
			});

			// Build dombox label with bridge IP, VLAN filtering & VLAN IDs
			var bIf = ifByName[brDev] || {};
			var brIpStr = (br.ips && br.ips[0]) ? br.ips[0] : ((bIf.ips && bIf.ips[0]) ? bIf.ips[0] : '');
			var vlanIds = Array.isArray(br.vlans) ? br.vlans.map(function(v) { return v.vid; }).filter(function(v) { return v != null; }) : [];
			var vlanPart = '';
			if (typeof br.vlan_filtering === 'boolean') {
				vlanPart = ' · VLAN ' + (br.vlan_filtering ? 'ON' : 'OFF');
			}
			if (vlanIds.length > 0) {
				vlanPart += ' [VID ' + vlanIds.slice(0, 4).join(',') + (vlanIds.length > 4 ? '…' : '') + ']';
			}
			var brLabel = brDev + (br.logical ? (' (' + br.logical + ')') : '') + (brIpStr ? (' · ' + brIpStr) : '') + vlanPart;

			if (clusters.length > 0 || brDev === primaryBrDev || !utils.isInactiveState(br.state)) {
				bridgeGroups.push({
					kind: 'bridge',
					id: brBoxId,
					bridge: br,
					label: brLabel,
					nodeIds: brNodeIds,
					clusters: clusters
				});
			}
		});

		// Build SSID visual boxes inside bridges
		Object.keys(allSsidGroups).forEach(function(sk) {
			var g = allSsidGroups[sk];
			if (g.nodeIds.length >= 1) {
				graphCtrl.ssidBoxes.push({
					label: 'SSID: ' + g.ssid,
					nodeIds: g.nodeIds
				});
			}
		});

		// Build VPN Server Access Groups OUTSIDE bridges
		vpnServerDevs.forEach(function(sdev) {
			var sIf = ifByName[sdev] || {};
			var sUh = healthByDev[sdev] || null;
			var attachedVpn = vpnPeerClients[sdev] || [];
			var vpnHidden = hiddenByVpn[sdev] || [];
			var isDown = sIf.state ? utils.isInactiveState(sIf.state) : false;
			if (!ctx.state.topoShowInactive && isDown && attachedVpn.length === 0 && vpnHidden.length === 0 && ((sIf.rx_bps || 0) + (sIf.tx_bps || 0)) === 0)
				return;
			var srvIp = (sIf.ips && sIf.ips[0]) ? sIf.ips[0] : 'VPN Subnet';
			var lPort = sUh && sUh.listen_port ? (':' + sUh.listen_port) : '';
			var vsNode = pushNode({
				id: 'acc:' + sdev,
				kind: 'vpn_server',
				shape: 'card',
				w: 184, h: 48,
				label: sdev + ' (VPN Server)',
				sub: srvIp + (lPort ? (' · ' + lPort) : '') + ' (' + (attachedVpn.length + vpnHidden.length) + ')',
				state: sIf.state || 'up',
				rx_bps: sIf.rx_bps || 0,
				tx_bps: sIf.tx_bps || 0,
				isLanSide: true,
				errors: utils.ifaceHwErrDelta(sIf),
				dropDelta: Number(sIf.drop_delta) || 0,
				dev: sdev,
				meta: { iface: sIf, health: sUh, clients: attachedVpn }
			});
			accessEdgeSpecs.push({
				fromNode: routerNode,
				toNode: vsNode,
				edgeOpts: {
					isDown: isDown,
					hasErr: (vsNode.errors || 0) > 0,
					dropDelta: vsNode.dropDelta || 0,
					isOverlay: true,
					label: 'WG server'
				}
			});

			var vpnClusterObj = {
				parentNode: vsNode,
				children: [],
				cols: 1,
				rows: 0,
				w: vsNode.w,
				h: vsNode.h
			};
			var vpnChildren = attachedVpn.map(function(c) {
				var cn = makeClientCardNode(c, null);
				clientEdgeSpecs.push({
					fromNode: vsNode,
					toNode: cn,
					clusterRef: vpnClusterObj,
					edgeOpts: {
						isOverlay: true,
						label: (c.wg_client_badge && c.wg_client_badge.dev) ? ('via ' + c.wg_client_badge.dev) : 'WG peer'
					}
				});
				return cn;
			});
			if (vpnHidden.length > 0) {
				var vpnAggNode = makeHiddenAggNode(
					'cli:__more__:vpn:' + sdev,
					'+' + vpnHidden.length + ' ещё (VPN)',
					null,
					vpnHidden
				);
				vpnChildren.push(vpnAggNode);
				clientEdgeSpecs.push({
					fromNode: vsNode,
					toNode: vpnAggNode,
					clusterRef: vpnClusterObj,
					edgeOpts: { isOverlay: true, isDashed: true, label: '+' + vpnHidden.length + ' кл.' }
				});
			}
			var vCols = gridColsFor(vpnChildren.length);
			var vRows = Math.ceil(vpnChildren.length / vCols);
			var vGridW = vpnChildren.length ? (vCols * CLIENT_W + (vCols - 1) * GRID_GAP_X) : 0;
			vpnClusterObj.children = vpnChildren;
			vpnClusterObj.cols = vCols;
			vpnClusterObj.rows = vRows;
			vpnClusterObj.w = Math.max(vsNode.w, vGridW);
			vpnClusterObj.h = vsNode.h + (vRows > 0 ? (PARENT_CHILD_GAP_Y + vRows * CLIENT_H + (vRows - 1) * GRID_GAP_Y) : 0);
			bridgeGroups.push({
				kind: 'vpn_cluster',
				clusters: [vpnClusterObj]
			});
		});

		// Build Unverified Clients Group OUTSIDE verified bridge containers
		if (unverifiedClients.length > 0 || hiddenUnverified.length > 0) {
			var unvNodeIds = [];
			var unvNodes = unverifiedClients.map(function(cObj) {
				var cn = makeClientCardNode(cObj, null);
				unvNodeIds.push(cn.id);
				return cn;
			});
			var unvAggNode = null;
			if (hiddenUnverified.length > 0) {
				unvAggNode = makeHiddenAggNode(
					'cli:__more__:unverified',
					'+' + hiddenUnverified.length + ' ещё (не опр.)',
					null,
					hiddenUnverified
				);
				unvNodeIds.push(unvAggNode.id);
				unvNodes.push(unvAggNode);
			}
			var unvClusters = [];
			if (unvNodes.length === 1) {
				var singleUnv = unvNodes[0];
				clientEdgeSpecs.push({
					fromNode: routerNode,
					toNode: singleUnv,
					edgeOpts: { isFdbMiss: true, isDashed: true, label: singleUnv === unvAggNode ? ('+' + hiddenUnverified.length + ' кл.') : 'Не определён' }
				});
				unvClusters.push({
					parentNode: null,
					children: unvNodes,
					cols: 1,
					rows: 1,
					w: CLIENT_W,
					h: CLIENT_H
				});
			} else if (unvNodes.length >= 2) {
				var unvRxSum = 0, unvTxSum = 0;
				unvNodes.forEach(function(un) {
					unvRxSum += Number(un.rx_bps) || 0;
					unvTxSum += Number(un.tx_bps) || 0;
				});
				var unvHub = pushNode({
					id: 'acc:fdb:__unverified__',
					kind: 'bridge',
					shape: 'card',
					w: 204, h: 46,
					label: 'Порт / bridge не опр.',
					sub: unvNodes.length + ' кл. · без FDB',
					state: 'up',
					rx_bps: unvRxSum,
					tx_bps: unvTxSum,
					isLanSide: true,
					meta: { fdbTool: fdbTool, clients: unverifiedClients }
				});
				unvNodeIds.push(unvHub.id);
				accessEdgeSpecs.push({
					fromNode: routerNode,
					toNode: unvHub,
					edgeOpts: { isFdbMiss: true, isDashed: true, label: 'Не определён' }
				});
				var uCols = gridColsFor(unvNodes.length);
				var uRows = Math.ceil(unvNodes.length / uCols);
				var uGridW = uCols * CLIENT_W + (uCols - 1) * GRID_GAP_X;
				var unvClusterObj = {
					parentNode: unvHub,
					children: unvNodes,
					cols: uCols,
					rows: uRows,
					w: Math.max(unvHub.w, uGridW),
					h: unvHub.h + PARENT_CHILD_GAP_Y + uRows * CLIENT_H + (uRows - 1) * GRID_GAP_Y
				};
				unvNodes.forEach(function(un) {
					clientEdgeSpecs.push({
						fromNode: unvHub,
						toNode: un,
						clusterRef: unvClusterObj,
						edgeOpts: { isFdbMiss: true, isDashed: true, label: un === unvAggNode ? ('+' + hiddenUnverified.length + ' кл.') : '' }
					});
				});
				unvClusters.push(unvClusterObj);
			}
			bridgeGroups.push({
				kind: 'unverified',
				id: 'dombox:__unverified__',
				label: 'Порт / bridge не определён',
				nodeIds: unvNodeIds,
				clusters: unvClusters
			});
		}

		// Layout Top Tiers (Tier 0, Tier 1 aligned with top chassis ports, Tier 2 Chassis)
		var rowY = ctx.state.topoShowDomains ? 44 : 50;
		var tier1Nodes = [];
		var usedTier1Ids = {};
		chassisPortNodes.forEach(function(cp) {
			if (cp.subKind === 'vpn') {
				(peerNodesByDev[cp.dev] || []).forEach(function(pn) {
					if (!usedTier1Ids[pn.id]) {
						usedTier1Ids[pn.id] = true;
						tier1Nodes.push(pn);
					}
				});
			} else {
				gwNodes.forEach(function(gn) {
					if (gn.dev === cp.dev && !usedTier1Ids[gn.id]) {
						usedTier1Ids[gn.id] = true;
						tier1Nodes.push(gn);
					}
				});
			}
		});
		gwNodes.forEach(function(gn) {
			if (!usedTier1Ids[gn.id]) { usedTier1Ids[gn.id] = true; tier1Nodes.unshift(gn); }
		});
		peerNodes.forEach(function(pn) {
			if (!usedTier1Ids[pn.id]) { usedTier1Ids[pn.id] = true; tier1Nodes.push(pn); }
		});
		if (ctx.state.topoShowDomains && domainNodes.length) {
			var t1Rank = {};
			tier1Nodes.forEach(function(n, idx) {
				if (n.dev && t1Rank[n.dev] == null) t1Rank[n.dev] = idx;
			});
			domainNodes.sort(function(a, b) {
				var ra = (a.egress && t1Rank[a.egress] != null) ? t1Rank[a.egress] : 9999;
				var rb = (b.egress && t1Rank[b.egress] != null) ? t1Rank[b.egress] : 9999;
				if (ra !== rb) return ra - rb;
				return (b.node.rx_bps + b.node.tx_bps) - (a.node.rx_bps + a.node.tx_bps);
			});
			layoutRow(domainNodes.map(function(x) { return x.node; }), rowY, w, 14, 148);
			rowY += 80;
		}
		layoutRow(tier1Nodes, rowY, w, 24, 200);
		rowY += Math.ceil(chassisH / 2) + (nTopPorts > 0 ? (portH + portGap) : 0) + 74;

		layoutRow([routerNode], rowY, w, 24, chassisW);
		syncRouterChassisGeometry(routerNode);
		chassisPortNodes.forEach(function(cp) {
			cp.autoX = routerNode.autoX + cp.offsetX;
			cp.autoY = routerNode.autoY + cp.offsetY;
			cp.x = routerNode.x + cp.offsetX;
			cp.y = routerNode.y + cp.offsetY;
		});
		var routerEdgeTotal = accessEdgeSpecs.length + clientEdgeSpecs.filter(function(sp) { return sp.fromNode === routerNode; }).length;
		var busCorridorH = Math.max(108, Math.min(185, 58 + routerEdgeTotal * 9));
		rowY += Math.ceil(chassisH / 2) + busCorridorH;

		// Measure each Bridge Group / VPN Cluster in a SINGLE horizontal sub-row (zero vertical wrapping!)
		bridgeGroups.forEach(function(grp) {
			if (grp.clusters.length === 0) {
				grp.boxW = 220;
				grp.boxH = 44;
				return;
			}
			var rowW = grp.clusters.reduce(function(acc, cl, idx) { return acc + cl.w + (idx > 0 ? BRANCH_GAP_X : 0); }, 0);
			var rowH = grp.clusters.reduce(function(mx, cl) { return Math.max(mx, cl.h); }, 0);
			grp.subRows = [{ items: grp.clusters, w: rowW, h: rowH }];
			var isBoxGrp = (grp.kind === 'bridge' || grp.kind === 'unverified');
			grp.boxW = isBoxGrp ? Math.max(220, rowW + 36) : rowW;
			grp.boxH = isBoxGrp ? (rowH + 44) : rowH;
		});

		// Keep ALL top-level groups (bridges, wg1 VPN server, unverified) on ONE horizontal tier so wg1 NEVER drops under Wi-Fi cards
		var packedRows = [];
		if (bridgeGroups.length > 0) {
			var totalPackW = bridgeGroups.reduce(function(acc, grp, idx) { return acc + grp.boxW + (idx > 0 ? GROUP_GAP_X : 0); }, 0);
			var totalPackH = bridgeGroups.reduce(function(mx, grp) { return Math.max(mx, grp.boxH); }, 0);
			packedRows.push({ groups: bridgeGroups, w: totalPackW, h: totalPackH });
		}

		function setNodePos(n, ax, ay) {
			n.autoX = ax;
			n.autoY = ay;
			var cp = graphCtrl.customPos[n.id];
			n.x = cp ? cp.x : ax;
			n.y = cp ? cp.y : ay;
		}

		var gridChildRouteByNodeId = {};
		var curTopY = rowY;
		packedRows.forEach(function(pRow) {
			var gx = (w - pRow.w) / 2;
			pRow.groups.forEach(function(grp) {
				var isBr = (grp.kind === 'bridge' || grp.kind === 'unverified');
				var innerStartY = curTopY + (isBr ? 30 : 0);
				if (isBr && grp.clusters.length === 0) {
					graphCtrl.domainBoxes.push({
						id: grp.id,
						label: grp.label,
						nodeIds: [],
						isUnverified: grp.kind === 'unverified',
						fallbackAnchor: { x: gx, y: curTopY, w: grp.boxW, h: grp.boxH }
					});
				} else {
					var sy = innerStartY;
					(grp.subRows || []).forEach(function(sr) {
						var cx = gx + (grp.boxW - sr.w) / 2;
						sr.items.forEach(function(cl) {
							var clusterCenterX = cx + cl.w / 2;
							var childStartY = sy;
							if (cl.parentNode) {
								setNodePos(cl.parentNode, clusterCenterX, sy + cl.parentNode.h / 2);
								childStartY = sy + cl.parentNode.h + PARENT_CHILD_GAP_Y;
							}
							if (cl.children && cl.children.length > 0) {
								var gridTotalW = cl.cols * CLIENT_W + (cl.cols - 1) * GRID_GAP_X;
								var gridStartX = clusterCenterX - gridTotalW / 2;
								cl.children.forEach(function(cn, idx) {
									var colIdx = idx % cl.cols;
									var rowIdx = Math.floor(idx / cl.cols);
									var nx = gridStartX + colIdx * (CLIENT_W + GRID_GAP_X) + CLIENT_W / 2;
									var ny = childStartY + rowIdx * (CLIENT_H + GRID_GAP_Y) + CLIENT_H / 2;
									setNodePos(cn, nx, ny);
									if (cl.parentNode) {
										var gutterOffsetX = 0;
										var srcOffX = 0;
										var entrySide = 'top';
										if (rowIdx >= 1) {
											if (cl.cols === 2) {
												gutterOffsetX = colIdx === 0 ? -4 : 4;
												entrySide = colIdx === 0 ? 'right' : 'left';
											} else if (cl.cols === 3) {
												var g01 = -(CLIENT_W / 2 + GRID_GAP_X / 2);
												var g12 = (CLIENT_W / 2 + GRID_GAP_X / 2);
												if (colIdx === 0) {
													gutterOffsetX = g01 - 4;
													srcOffX = -10;
													entrySide = 'right';
												} else if (colIdx === 1) {
													gutterOffsetX = g01 + 4;
													srcOffX = -10;
													entrySide = 'left';
												} else {
													gutterOffsetX = g12;
													srcOffX = 10;
													entrySide = 'left';
												}
											}
										} else if (cl.cols === 2) {
											srcOffX = colIdx === 0 ? -6 : 6;
										} else if (cl.cols === 3) {
											if (colIdx === 0) {
												srcOffX = -10;
												gutterOffsetX = -(CLIENT_W / 2 + GRID_GAP_X / 2);
											} else if (colIdx === 2) {
												srcOffX = 10;
												gutterOffsetX = (CLIENT_W / 2 + GRID_GAP_X / 2);
											}
										}
										gridChildRouteByNodeId[cn.id] = {
											kind: 'grid_child',
											colIdx: colIdx,
											rowIdx: rowIdx,
											cols: cl.cols,
											rows: cl.rows,
											srcOffsetX: srcOffX,
											gutterOffsetX: gutterOffsetX,
											entrySide: entrySide,
											trunkDropY: rowIdx >= 1 ? 12 : (cl.cols === 3 && colIdx !== 1 ? 26 : 22)
										};
									}
								});
							}
							cx += cl.w + BRANCH_GAP_X;
						});
						sy += sr.h + 24;
					});
					if (isBr) {
						graphCtrl.domainBoxes.push({
							id: grp.id,
							label: grp.label,
							nodeIds: grp.nodeIds,
							isUnverified: grp.kind === 'unverified'
						});
					}
				}
				gx += grp.boxW + GROUP_GAP_X;
			});
			curTopY += pRow.h + GROUP_GAP_Y;
		});

		// Compute crossing-free VLSI river-routing bus lanes for ALL downward routerNode edges
		var downwardRouterSpecs = [];
		accessEdgeSpecs.forEach(function(sp) {
			if (sp.fromNode === routerNode) downwardRouterSpecs.push(sp);
		});
		clientEdgeSpecs.forEach(function(sp) {
			if (sp.fromNode === routerNode) downwardRouterSpecs.push(sp);
		});
		if (downwardRouterSpecs.length > 0) {
			downwardRouterSpecs.sort(function(a, b) {
				return (a.toNode.autoX || 0) - (b.toNode.autoX || 0);
			});
			var swMinX = Infinity, swMaxX = -Infinity;
			if (routerNode._swPortAnchors) {
				Object.keys(routerNode._swPortAnchors).forEach(function(pk) {
					var a = routerNode._swPortAnchors[pk];
					if (a) {
						swMinX = Math.min(swMinX, a.x);
						swMaxX = Math.max(swMaxX, a.x);
					}
				});
			}
			var rBottomHalf = Math.max(20, (routerNode.w || 480) / 2 - 20);
			var rMinX = routerNode.autoX - rBottomHalf;
			var rMaxX = routerNode.autoX + rBottomHalf;
			var firstSwIdx = -1;
			var lastSwIdx = -1;
			downwardRouterSpecs.forEach(function(sp, idx) {
				if (sp.fromPort && routerNode._swPortAnchors && routerNode._swPortAnchors[sp.fromPort]) {
					if (firstSwIdx < 0) firstSwIdx = idx;
					lastSwIdx = idx;
				}
			});
			if (firstSwIdx >= 0) {
				var leftSlice = downwardRouterSpecs.slice(0, firstSwIdx);
				var leftAvailMax = Math.max(rMinX + 10, swMinX - 16);
				leftSlice.forEach(function(sp, li) {
					var frac = (li + 1) / (leftSlice.length + 1);
					sp._srcX = rMinX + frac * (leftAvailMax - rMinX);
				});
				for (var mi = firstSwIdx; mi <= lastSwIdx; mi++) {
					var msp = downwardRouterSpecs[mi];
					if (msp.fromPort && routerNode._swPortAnchors[msp.fromPort]) {
						msp._srcX = routerNode._swPortAnchors[msp.fromPort].x;
					} else {
						msp._srcX = Math.max(swMinX, Math.min(swMaxX, msp.toNode.autoX));
					}
				}
				var rightSlice = downwardRouterSpecs.slice(lastSwIdx + 1);
				var rightAvailMin = Math.min(rMaxX - 10, swMaxX + 16);
				rightSlice.forEach(function(sp, ri) {
					var frac = (ri + 1) / (rightSlice.length + 1);
					sp._srcX = rightAvailMin + frac * (rMaxX - rightAvailMin);
				});
			} else {
				downwardRouterSpecs.forEach(function(sp, idx) {
					var frac = (idx + 1) / (downwardRouterSpecs.length + 1);
					sp._srcX = rMinX + frac * (rMaxX - rMinX);
				});
			}

			var leftGoing = [];
			var rightGoing = [];
			var straightDown = [];
			downwardRouterSpecs.forEach(function(sp) {
				var tx = sp.toNode.autoX;
				var fx = sp._srcX;
				if (tx < fx - 6) leftGoing.push(sp);
				else if (tx > fx + 6) rightGoing.push(sp);
				else straightDown.push(sp);
			});
			// River-routing order: outermost edges run in the highest bus lane closest to router bottom
			leftGoing.sort(function(a, b) { return a.toNode.autoX - b.toNode.autoX; });
			rightGoing.sort(function(a, b) { return b.toNode.autoX - a.toNode.autoX; });

			var maxLanes = Math.max(leftGoing.length, rightGoing.length, 1);
			var busPadTop = 20;
			var busPadBot = 30;
			var availCorridor = Math.max(24, busCorridorH - busPadTop - busPadBot);
			var laneStep = Math.max(7, Math.min(12, availCorridor / Math.max(1, maxLanes)));

			leftGoing.forEach(function(sp, idx) {
				sp._routeMeta = {
					kind: 'router_bus',
					srcOffsetX: sp._srcX - routerNode.autoX,
					busOffsetY: busPadTop + idx * laneStep
				};
			});
			rightGoing.forEach(function(sp, idx) {
				sp._routeMeta = {
					kind: 'router_bus',
					srcOffsetX: sp._srcX - routerNode.autoX,
					busOffsetY: busPadTop + idx * laneStep
				};
			});
			straightDown.forEach(function(sp) {
				sp._routeMeta = {
					kind: 'router_bus',
					srcOffsetX: sp._srcX - routerNode.autoX,
					busOffsetY: busPadTop
				};
			});
		}

		graphCtrl.desiredHeight = Math.max(460, Math.min(760, Math.ceil(curTopY + 18)));
		applyTopoCanvasHeight(graphCtrl.desiredHeight);

		// Build Real Links
		var edges = [];
		if (ctx.state.topoShowDomains) {
			domainNodes.forEach(function(dn) {
				var targetT1 = dn.egress
					? ((peerNodesByDev[dn.egress] && peerNodesByDev[dn.egress][0]) || gwByDev[dn.egress] || routerNode)
					: routerNode;
				addOrthoEdge(edges, dn.node, targetT1, dn.node.rx_bps, dn.node.tx_bps, {
					isL7Domain: true,
					label: dn.egress ? 'L7 поток' : 'L7 (выход не опр.)'
				}, pal);
			});
		}

		chassisPortNodes.forEach(function(cp) {
			var uh = cp.meta.health;
			var metaH = cp.meta.healthMeta;
			var isDown = utils.isInactiveState(cp.state);
			var hasErr = (cp.errors || 0) > 0;
			if (cp.subKind === 'vpn') {
				var peers = peerNodesByDev[cp.dev] || [];
				peers.forEach(function(pn) {
					var underlay = pn.meta.underlayDev || '';
					addOrthoEdge(edges, pn, cp, cp.rx_bps, cp.tx_bps, {
						capMbps: cp.speed_mbps,
						isDown: isDown,
						hasErr: hasErr,
						dropDelta: cp.dropDelta || 0,
						isOverlay: true,
						label: underlay ? ('via ' + underlay) : 'VPN overlay',
						health: uh,
						healthMeta: metaH,
						healthStatus: pn.healthStatus
					}, pal);
				});
			} else {
				var matchedGw = gwByDev[cp.dev] || gwNodes[0];
				var hLabel = '';
				if (uh) {
					if (metaH && metaH.healthStatus === 'icmp_filtered') {
						hLabel = ctx.state.topoEdgeMetric === 'health' ? 'ICMP filt.' : '';
					} else if (uh.rtt_ms != null) {
						hLabel = utils.fmtRtt(uh.rtt_ms) + (uh.loss_pct != null ? (' · loss ' + uh.loss_pct + '%') : '');
					} else if (uh.reachable === false) {
						hLabel = 'offline';
					}
				}
				addOrthoEdge(edges, matchedGw, cp, cp.rx_bps, cp.tx_bps, {
					capMbps: cp.speed_mbps,
					isDown: isDown,
					hasErr: hasErr,
					dropDelta: cp.dropDelta || 0,
					healthLabel: hLabel,
					health: uh,
					healthMeta: metaH
				}, pal);
			}
		});

		accessEdgeSpecs.forEach(function(sp) {
			addOrthoEdge(edges, sp.fromNode, sp.toNode, sp.toNode.rx_bps, sp.toNode.tx_bps, Object.assign({}, sp.edgeOpts, {
				fromPort: sp.fromPort || null,
				routeMeta: sp._routeMeta || null
			}), pal);
		});

		clientEdgeSpecs.forEach(function(sp) {
			var rMeta = sp._routeMeta || (sp.clusterRef ? (gridChildRouteByNodeId[sp.toNode.id] || null) : null);
			addOrthoEdge(edges, sp.fromNode, sp.toNode, sp.toNode.rx_bps, sp.toNode.tx_bps, Object.assign({}, sp.edgeOpts, {
				fromPort: sp.fromPort || null,
				fromDomainBoxId: sp.fromDomainBoxId || null,
				routeMeta: rMeta
			}), pal);
		});

		graphCtrl.nodes = nodes;
		graphCtrl.nodeMap = nodeMap;
		graphCtrl.edges = edges;
		if (graphCtrl.dragNode && graphCtrl.dragNode.id)
			graphCtrl.dragNode = nodeMap[graphCtrl.dragNode.id] || null;
	}

		var api = {
			linkThicknessFromLoad: linkThicknessFromLoad,
			isReducedMotion: isReducedMotion,
			linkColorFromHealth: linkColorFromHealth,
			fitGraphToContent: fitGraphToContent,
			layoutRow: layoutRow,
			syncRouterChassisGeometry: syncRouterChassisGeometry,
			addOrthoEdge: addOrthoEdge,
			rebuildNetworkMapData: rebuildNetworkMapData
		};
		Object.assign(env, api);
		return api;
	}
});
