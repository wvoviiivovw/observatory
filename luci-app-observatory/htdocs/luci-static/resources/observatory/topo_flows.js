'use strict';
'require baseclass';
'require observatory.utils as utils';

return baseclass.extend({
	create: function(ctx, env) {
		env = env || (ctx && ctx._topoEnv) || {};
		var graphCtrl = env.graphCtrl || (ctx && ctx.graphCtrl) || { customPos: {}, nodes: [], edges: [], nodeMap: {}, domainBoxes: [], domainBoxRects: {}, ssidBoxes: [] };
		var HOLD_TTL_MS = env.HOLD_TTL_MS || 12000;
		var flowStab = env.flowStab || { sig: '', lastIngestMs: 0, clients: {}, proxies: {}, uplinks: {}, dests: {}, edgeCU: {}, edgeCP: {}, edgePU: {}, edgeUD: {}, prevOrder: { clients: [], proxies: [], uplinks: [], dests: [] }, prevVisible: { clients: {}, proxies: {}, uplinks: {}, dests: {} }, height: { curH: 0, shrinkSinceMs: 0 } };

		function getTopoFilterSignature(mode) { return env.getTopoFilterSignature ? env.getTopoFilterSignature(mode) : ''; }
		function resetTopoStability(mode) { if (env.resetTopoStability) return env.resetTopoStability(mode); }
		function computeEmaParams(lastMs, nowMs) { return env.computeEmaParams ? env.computeEmaParams(lastMs, nowMs) : { firstSample: true, dtSec: 1, alpha: 1 }; }
		function stabilizeColumnKeys(a, b, c, d, e, f, g) { return env.stabilizeColumnKeys(a, b, c, d, e, f, g); }
		function applyTopoCanvasHeight(desiredH) { if (env.applyTopoCanvasHeight) return env.applyTopoCanvasHeight(desiredH); }
		function addOrthoEdge(edges, fromNode, toNode, rx_bps, tx_bps, opts, palArg) { if (env.addOrthoEdge) return env.addOrthoEdge(edges, fromNode, toNode, rx_bps, tx_bps, opts, palArg); }
		function rebuildGraphData(opts) { if (env.rebuildGraphData) return env.rebuildGraphData(opts); }
		function fitGraphToContent() { if (env.fitGraphToContent) return env.fitGraphToContent(); }
		function syncRouterChassisGeometry(rNode) { if (env.syncRouterChassisGeometry) return env.syncRouterChassisGeometry(rNode); }
		function isReducedMotion() { return env.isReducedMotion ? env.isReducedMotion() : false; }
		function stopGraphAnim() { if (env.stopGraphAnim) return env.stopGraphAnim(); }

function ingestFlowRateMap(stabMap, rawMap, nowMs, alpha, isEdge) {
		Object.keys(rawMap).forEach(function(k) {
			var r = rawMap[k];
			var rx = Number(isEdge ? r.rx : r.rx_bps) || 0;
			var tx = Number(isEdge ? r.tx : r.tx_bps) || 0;
			var cur = stabMap[k];
			if (!cur) {
				stabMap[k] = {
					emaRx: alpha * rx,
					emaTx: alpha * tx,
					rxBytes: Number(r.rx_bytes) || 0,
					txBytes: Number(r.tx_bytes) || 0,
					lastActiveMs: (rx + tx > 0) ? nowMs : 0,
					count: r.count || 0,
					present: true,
					template: r
				};
			} else {
				cur.emaRx = cur.emaRx + alpha * (rx - cur.emaRx);
				cur.emaTx = cur.emaTx + alpha * (tx - cur.emaTx);
				if (r.rx_bytes != null) cur.rxBytes = Number(r.rx_bytes) || 0;
				if (r.tx_bytes != null) cur.txBytes = Number(r.tx_bytes) || 0;
				if (rx + tx > 0) cur.lastActiveMs = nowMs;
				cur.count = r.count || 0;
				cur.present = true;
				cur.template = r;
			}
		});
		Object.keys(stabMap).forEach(function(k) {
			if (rawMap[k]) return;
			var cur = stabMap[k];
			cur.emaRx = cur.emaRx * (1 - alpha);
			cur.emaTx = cur.emaTx * (1 - alpha);
			cur.count = 0;
			cur.present = false;
			var keep = cur.lastActiveMs > 0 && (nowMs - cur.lastActiveMs <= HOLD_TTL_MS) && ((cur.emaRx + cur.emaTx) > 0.5);
			if (!keep) delete stabMap[k];
		});
	}

function materializeFlowNodes(stabMap) {
		var out = {};
		Object.keys(stabMap).forEach(function(k) {
			var cur = stabMap[k];
			var node = Object.assign({}, cur.template, {
				rx_bps: cur.emaRx,
				tx_bps: cur.emaTx,
				count: cur.count
			});
			if (cur.template && cur.template.rx_bytes != null) {
				node.rx_bytes = cur.rxBytes;
				node.tx_bytes = cur.txBytes;
			}
			out[k] = node;
		});
		return out;
	}

function materializeFlowEdges(stabMap) {
		var out = {};
		Object.keys(stabMap).forEach(function(k) {
			var cur = stabMap[k];
			out[k] = Object.assign({}, cur.template, {
				rx: cur.emaRx,
				tx: cur.emaTx
			});
		});
		return out;
	}

function rebuildFlowsGraphData(opts) {
		if (!graphCtrl.canvas || !ctx.state.snapshot) return;
		var pal = utils.getChartPalette();
		var snap = ctx.state.snapshot;
		var topo = snap.topology || {};
		var ifaces = snap.interfaces || [];
		var ifByName = {};
		ifaces.forEach(function(i) { ifByName[i.name] = i; });
		var healthByDev = {};
		(snap.uplink_health || []).forEach(function(uh) {
			if (uh && uh.dev) healthByDev[uh.dev] = uh;
		});

		var sig = getTopoFilterSignature('graph');
		if (sig !== flowStab.sig) {
			resetTopoStability('graph');
			flowStab.sig = sig;
		}

		graphCtrl.domainBoxes = [];
		graphCtrl.domainBoxRects = {};
		graphCtrl.ssidBoxes = [];
		graphCtrl.flowsFilteredInfo = null;

		var allConns = (snap.connections || []).filter(ctx.matchesFilters);
		var nonMgmtConns = ctx.state.topoShowMgmt ? allConns : allConns.filter(function(c) { return !utils.isManagementConn(c, topo); });
		var hiddenUnderlayCount = 0;
		var conns = ctx.state.showUnderlayFlows ? nonMgmtConns : nonMgmtConns.filter(function(c) {
			if (utils.isUnderlayConn(c)) { hiddenUnderlayCount++; return false; }
			return true;
		});
		if (allConns.length > 0 && conns.length === 0) {
			graphCtrl.flowsFilteredInfo = {
				hiddenMgmtCount: allConns.length - nonMgmtConns.length,
				hiddenUnderlayCount: hiddenUnderlayCount,
				mode: 'graph'
			};
		}

		var relayoutOnly = !!(opts && opts.relayoutOnly && flowStab.lastIngestMs > 0);
		if (!relayoutOnly) {
			var rawClientAgg = {};
			var rawProxyAgg = {};
			var rawUplinkAgg = {};
			var rawDestAgg = {};
			var rawEdgeCU = {};
			var rawEdgeCP = {};
			var rawEdgePU = {};
			var rawEdgeUD = {};
			var clientsByIp = {};
			(snap.clients || []).forEach(function(c) { clientsByIp[c.ip] = c; });

			conns.forEach(function(c) {
			var isSelf = utils.isRouterSourceConn(c, topo);
			var srcIp = c.client_ip || c.src || '';
			var cKey = isSelf ? 'router_self' : srcIp;
			if (!rawClientAgg[cKey]) {
				if (isSelf) {
					rawClientAgg[cKey] = {
						id: 'c:router_self',
						kind: 'router',
						shape: 'card',
						w: 162, h: 46,
						ip: 'router',
						label: 'OpenWRT (self)',
						sub: 'Маршрутизатор · исходные IP',
						healthSub: '',
						dohSuspect: false,
						state: 'up',
						wifi: null,
						rx_bps: 0, tx_bps: 0, count: 0,
						meta: { isRouterSelf: true, selfIps: {}, fullLabel: 'OpenWRT (self)' }
					};
				} else {
					var info = clientsByIp[cKey];
					var cShares = info ? utils.computeUplinkShares(info.uplink_stats) : [];
					var cUpSub = cShares.slice(0, 2).map(function(u) { return u.dev + ' ' + u.share + '%'; }).join(' · ');
					var rawCLabel = (info && info.hostname ? info.hostname : c.client_name) || cKey;
					var isAnom = !!(info && info.subnet_anomaly);
					var anomTxt = (info && info.anomaly_reason) || (isAnom ? 'IP вне подсети br-lan' : '');
					var cPortSub = info && info.port ? (' · ' + utils.middleTruncate(info.port, 12)) : '';
					rawClientAgg[cKey] = {
						id: 'c:' + cKey,
						kind: 'client',
						shape: 'card',
						w: 162, h: (cUpSub || isAnom) ? 52 : 44,
						ip: cKey,
						label: utils.middleTruncate(rawCLabel, 18),
						sub: cKey + cPortSub,
						healthSub: isAnom ? ('⚠ ' + anomTxt) : cUpSub,
						healthStatus: isAnom ? 'warn' : null,
						dohSuspect: !!(info && info.doh_suspect),
						subnetAnomaly: isAnom,
						anomalyReason: anomTxt,
						wgBadge: (info && info.wg_client_badge && info.wg_client_badge.dev) ? ('WG→' + info.wg_client_badge.dev) : '',
						state: 'up',
						wifi: info ? info.wifi : null,
						rx_bps: 0, tx_bps: 0, count: 0,
						meta: { client: info, fullLabel: rawCLabel }
					};
				}
			}
			if (isSelf && srcIp) {
				var sMap = rawClientAgg[cKey].meta.selfIps;
				sMap[srcIp] = (sMap[srcIp] || 0) + (c.rx_bps || 0) + (c.tx_bps || 0);
			}
			rawClientAgg[cKey].rx_bps += c.rx_bps || 0;
			rawClientAgg[cKey].tx_bps += c.tx_bps || 0;
			rawClientAgg[cKey].count++;

			var pChain = c.proxy_chain || c.clash_chain || '';
			var rawEg = c.egress_dev || (c.via_proxy && pChain && pChain !== 'DIRECT' ? ('proxy:' + pChain) : '') || 'unknown';
			var isLocal = !c.via_proxy && (utils.isLocalEgressConn(c, topo, ifByName) || rawEg === 'br-lan');
			var uKey = isLocal ? 'local' : rawEg;
			if (!rawUplinkAgg[uKey]) {
				if (uKey === 'local') {
					rawUplinkAgg[uKey] = {
						id: 'u:local',
						kind: 'local_svc',
						shape: 'card',
						w: 162, h: 48,
						dev: 'local',
						label: 'Local / Router',
						sub: 'Локальный сервис',
						healthSub: '',
						healthStatus: 'ok',
						state: 'up',
						speed_mbps: 0,
						rx_bps: 0, tx_bps: 0, count: 0,
						meta: { isLocal: true }
					};
				} else if (uKey === 'unknown') {
					rawUplinkAgg[uKey] = {
						id: 'u:unknown',
						kind: 'wan',
						shape: 'card',
						w: 176, h: 48,
						dev: 'unknown',
						label: 'Выход не определён',
						sub: c.via_proxy ? 'Прокси (интерфейс скрыт)' : 'Интерфейс не определён',
						healthSub: '',
						healthStatus: null,
						state: 'unknown',
						speed_mbps: 0,
						rx_bps: 0, tx_bps: 0, count: 0,
						meta: { isUnknownEgress: true }
					};
				} else if (uKey.indexOf('proxy:') === 0) {
					var chainLabel = uKey.slice(6);
					rawUplinkAgg[uKey] = {
						id: 'u:' + uKey,
						kind: 'proxy',
						shape: 'card',
						w: 176, h: 48,
						dev: uKey,
						label: utils.middleTruncate(chainLabel, 20),
						sub: 'Proxy Chain (выход не опр.)',
						healthSub: '',
						healthStatus: null,
						state: 'up',
						speed_mbps: 0,
						rx_bps: 0, tx_bps: 0, count: 0,
						meta: { proxyChain: chainLabel }
					};
				} else {
					var uIf = ifByName[uKey];
					var uHealth = healthByDev[uKey] || null;
					var metaH = utils.resolveUplinkHealthMeta(uHealth, snap);
					var isVpn = metaH.isVpn || (uIf && uIf.kind === 'vpn');
					var uPeerSub = '';
					if (uHealth) {
						if (metaH.isServer) {
							uPeerSub = 'VPN Сервер' + (uHealth.listen_port ? (' :' + uHealth.listen_port) : '');
						} else if (isVpn || metaH.isVpnUplink) {
							uPeerSub = metaH.statusLabel +
								(uHealth.underlay_dev ? (' · via ' + uHealth.underlay_dev) : '');
						} else if (metaH.healthStatus === 'icmp_filtered') {
							uPeerSub = 'ICMP filtered' + (uHealth.gw_neigh_state ? (' · ARP ' + uHealth.gw_neigh_state) : '');
						} else {
							uPeerSub = (uHealth.rtt_ms != null ? utils.fmtRtt(uHealth.rtt_ms) : 'RTT —') +
								(uHealth.loss_pct != null ? (' · loss ' + uHealth.loss_pct + '%') : '');
						}
					}
					rawUplinkAgg[uKey] = {
						id: 'u:' + uKey,
						kind: isVpn ? 'vpn' : 'wan',
						shape: 'card',
						w: 166, h: uPeerSub ? 54 : 48,
						dev: uKey,
						label: utils.middleTruncate((uIf && uIf.logical) ? (uKey + ' (' + uIf.logical + ')') : uKey, 20),
						sub: (isVpn ? 'VPN Overlay' : 'WAN Uplink') + (uIf && uIf.speed_mbps ? (' · ' + uIf.speed_mbps + 'M') : ''),
						healthSub: uPeerSub,
						healthStatus: metaH.healthStatus === 'down' ? 'err' : ((metaH.healthStatus === 'icmp_filtered' || metaH.healthStatus === 'stale') ? 'warn' : (uHealth ? 'ok' : null)),
						state: uIf ? uIf.state : 'up',
						speed_mbps: uIf ? (uIf.speed_mbps || 0) : 0,
						rx_bps: 0, tx_bps: 0, count: 0,
						meta: { iface: uIf, health: uHealth, healthMeta: metaH }
					};
				}
			}
			rawUplinkAgg[uKey].rx_bps += c.rx_bps || 0;
			rawUplinkAgg[uKey].tx_bps += c.tx_bps || 0;
			rawUplinkAgg[uKey].count++;

			var svcStr = c.service || String(c.proto || 'ip').toUpperCase();
			var ipInfo = utils.formatConnIpInfo(c);
			var ulTag = c.underlay_for ? (' · underlay: ' + c.underlay_for) : '';
			var pxTag = c.via_proxy ? (' · ' + ipInfo.proxyBadge) : '';
			var dKey = (c.domain || c.remote_ip) + (c.underlay_for ? (' [' + c.underlay_for + ']') : '');
			var rawDLabel = c.domain || c.remote_ip || 'unknown';
			var dSub = (c.domain ? (ipInfo.displayIp + ' · ' + svcStr) : (ipInfo.displayIp + ' · ' + svcStr)) + pxTag + ulTag;
			if (ctx.state.graphGrouping === 'ip') {
				dKey = (ipInfo.realIp || c.remote_ip) + (c.underlay_for ? (' [' + c.underlay_for + ']') : '');
				rawDLabel = ipInfo.displayIp;
				dSub = (c.domain ? (utils.middleTruncate(c.domain, 20) + ' · ') : '') + svcStr + pxTag + ulTag;
			} else if (ctx.state.graphGrouping === 'service') {
				dKey = svcStr + ' (' + (c.remote_port || 0) + ')';
				rawDLabel = dKey;
				dSub = String(c.proto || 'ip').toUpperCase() + ' порт ' + (c.remote_port || 0) + pxTag + ulTag;
			}

			if (!rawDestAgg[dKey]) {
				rawDestAgg[dKey] = {
					id: 'd:' + dKey,
					kind: 'domain',
					shape: 'card',
					w: 184, h: (ipInfo.isFake || c.via_proxy) ? 52 : 44,
					key: dKey,
					label: utils.middleTruncate(rawDLabel, 22),
					sub: utils.middleTruncate(dSub, 28),
					healthSub: ipInfo.isFake ? ('FakeIP: ' + ipInfo.fakeIp + (ipInfo.realIp ? (' → ' + ipInfo.realIp) : '')) : (c.via_proxy ? ipInfo.proxyBadge : ''),
					state: 'up',
					rx_bps: 0, tx_bps: 0, rx_bytes: 0, tx_bytes: 0, count: 0,
					color: c.underlay_for ? pal.violet : utils.protoColor(c),
					meta: {
						conn: c,
						fullLabel: rawDLabel,
						fullSub: dSub,
						underlayFor: c.underlay_for || null,
						isFakeIp: ipInfo.isFake,
						fakeIpInfo: ipInfo.isFake ? ipInfo.displayIp : '',
						viaProxy: !!c.via_proxy,
						proxyBadge: ipInfo.proxyBadge
					}
				};
			}
			rawDestAgg[dKey].rx_bps += c.rx_bps || 0;
			rawDestAgg[dKey].tx_bps += c.tx_bps || 0;
			rawDestAgg[dKey].rx_bytes += c.rx_bytes || 0;
			rawDestAgg[dKey].tx_bytes += c.tx_bytes || 0;
			rawDestAgg[dKey].count++;

			if (c.via_proxy) {
				var pName = c.proxy_name || (topo.proxy && topo.proxy.name) || 'Proxy';
				var pKey = 'proxy:' + pName;
				if (!rawProxyAgg[pKey]) {
					rawProxyAgg[pKey] = {
						id: 'p:' + pKey,
						kind: 'proxy',
						shape: 'card',
						w: 156, h: 48,
						dev: pName,
						label: 'Proxy: ' + utils.middleTruncate(pName, 14),
						sub: (topo.proxy && topo.proxy.clash_api_reachable) ? 'TPROXY · Clash API' : 'TPROXY / Proxy',
						state: 'up',
						rx_bps: 0, tx_bps: 0, count: 0,
						meta: { proxy: topo.proxy || { name: pName }, fullLabel: 'Proxy: ' + pName }
					};
				}
				rawProxyAgg[pKey].rx_bps += c.rx_bps || 0;
				rawProxyAgg[pKey].tx_bps += c.tx_bps || 0;
				rawProxyAgg[pKey].count++;

				var kCP = cKey + '->' + pKey;
				if (!rawEdgeCP[kCP]) rawEdgeCP[kCP] = { from: 'c:' + cKey, to: 'p:' + pKey, rx: 0, tx: 0 };
				rawEdgeCP[kCP].rx += c.rx_bps || 0;
				rawEdgeCP[kCP].tx += c.tx_bps || 0;

				var kPU = pKey + '->' + uKey;
				var isUOverlay = uKey !== 'local' && ((uKey.indexOf('proxy:') === 0) || !!(ifByName[uKey] && ifByName[uKey].kind === 'vpn'));
				if (!rawEdgePU[kPU]) rawEdgePU[kPU] = {
					from: 'p:' + pKey,
					to: 'u:' + uKey,
					rx: 0, tx: 0,
					isOverlay: isUOverlay,
					isDashed: uKey === 'unknown',
					label: pChain ? ('chain: ' + pChain) : ''
				};
				rawEdgePU[kPU].rx += c.rx_bps || 0;
				rawEdgePU[kPU].tx += c.tx_bps || 0;
			} else {
				var k1 = cKey + '->' + uKey;
				var isCUOverlay = uKey !== 'local' && ((uKey.indexOf('proxy:') === 0) || !!(ifByName[uKey] && ifByName[uKey].kind === 'vpn'));
				if (!rawEdgeCU[k1]) rawEdgeCU[k1] = { from: 'c:' + cKey, to: 'u:' + uKey, rx: 0, tx: 0, isOverlay: isCUOverlay, isDashed: uKey === 'unknown' };
				rawEdgeCU[k1].rx += c.rx_bps || 0;
				rawEdgeCU[k1].tx += c.tx_bps || 0;
			}

			var k2 = uKey + '->' + dKey;
			if (!rawEdgeUD[k2]) rawEdgeUD[k2] = { from: 'u:' + uKey, to: 'd:' + dKey, rx: 0, tx: 0, isOverlay: !!c.underlay_for || (uKey !== 'local' && ((uKey.indexOf('proxy:') === 0) || !!(ifByName[uKey] && ifByName[uKey].kind === 'vpn'))), isDashed: uKey === 'unknown', color: c.underlay_for ? pal.violet : utils.protoColor(c) };
			rawEdgeUD[k2].rx += c.rx_bps || 0;
			rawEdgeUD[k2].tx += c.tx_bps || 0;
			});

			var nowIngestMs = Date.now();
			var emaP = computeEmaParams(flowStab.lastIngestMs, nowIngestMs);
			flowStab.lastIngestMs = nowIngestMs;
			ingestFlowRateMap(flowStab.clients, rawClientAgg, nowIngestMs, emaP.alpha, false);
			ingestFlowRateMap(flowStab.proxies, rawProxyAgg, nowIngestMs, emaP.alpha, false);
			ingestFlowRateMap(flowStab.uplinks, rawUplinkAgg, nowIngestMs, emaP.alpha, false);
			ingestFlowRateMap(flowStab.dests, rawDestAgg, nowIngestMs, emaP.alpha, false);
			ingestFlowRateMap(flowStab.edgeCU, rawEdgeCU, nowIngestMs, emaP.alpha, true);
			ingestFlowRateMap(flowStab.edgeCP, rawEdgeCP, nowIngestMs, emaP.alpha, true);
			ingestFlowRateMap(flowStab.edgePU, rawEdgePU, nowIngestMs, emaP.alpha, true);
			ingestFlowRateMap(flowStab.edgeUD, rawEdgeUD, nowIngestMs, emaP.alpha, true);
		}

		var clientAgg = materializeFlowNodes(flowStab.clients);
		var proxyAgg = materializeFlowNodes(flowStab.proxies);
		var uplinkAgg = materializeFlowNodes(flowStab.uplinks);
		var destAgg = materializeFlowNodes(flowStab.dests);
		var edgeCU = materializeFlowEdges(flowStab.edgeCU);
		var edgeCP = materializeFlowEdges(flowStab.edgeCP);
		var edgePU = materializeFlowEdges(flowStab.edgePU);
		var edgeUD = materializeFlowEdges(flowStab.edgeUD);

		var MAX_FLOW_CLIENTS = 10;
		var cStab = stabilizeColumnKeys(
			Object.keys(clientAgg),
			function(k) { return (clientAgg[k].rx_bps || 0) + (clientAgg[k].tx_bps || 0); },
			function(k) { return clientAgg[k].count || 0; },
			flowStab.prevOrder.clients,
			flowStab.prevVisible.clients,
			MAX_FLOW_CLIENTS,
			false
		);
		flowStab.prevOrder.clients = cStab.nextOrder;
		flowStab.prevVisible.clients = cStab.nextVisible;
		var cRemap = {};
		var cList = cStab.chosen.map(function(k) { return clientAgg[k]; });
		if (cStab.tail.length > 0) {
			var cOtherRx = 0, cOtherTx = 0, cOtherCnt = 0;
			var cTailNodes = cStab.tail.map(function(k) {
				var cn = clientAgg[k];
				cOtherRx += cn.rx_bps || 0;
				cOtherTx += cn.tx_bps || 0;
				cOtherCnt += cn.count || 0;
				cRemap[cn.id] = 'c:__other__';
				return cn;
			});
			cList.push({
				id: 'c:__other__',
				kind: 'client_agg',
				shape: 'card',
				w: 162, h: 48,
				ip: '__other__',
				label: '+' + cTailNodes.length + ' клиентов',
				sub: 'остальное · ' + cOtherCnt + ' пот.',
				healthSub: '',
				state: 'up',
				rx_bps: cOtherRx,
				tx_bps: cOtherTx,
				count: cOtherCnt,
				meta: { isOtherBucket: true, bucketType: 'clients', items: cTailNodes, fullLabel: '+' + cTailNodes.length + ' клиентов (остальное)' }
			});
		}
		if (cList.length > 0) graphCtrl.flowsFilteredInfo = null;

		var pStab = stabilizeColumnKeys(
			Object.keys(proxyAgg),
			function(k) { return (proxyAgg[k].rx_bps || 0) + (proxyAgg[k].tx_bps || 0); },
			function(k) { return proxyAgg[k].count || 0; },
			flowStab.prevOrder.proxies,
			flowStab.prevVisible.proxies,
			Infinity,
			false
		);
		flowStab.prevOrder.proxies = pStab.nextOrder;
		flowStab.prevVisible.proxies = pStab.nextVisible;
		var pList = pStab.chosen.map(function(k) { return proxyAgg[k]; });

		var uStab = stabilizeColumnKeys(
			Object.keys(uplinkAgg),
			function(k) { return (uplinkAgg[k].rx_bps || 0) + (uplinkAgg[k].tx_bps || 0); },
			function(k) { return uplinkAgg[k].count || 0; },
			flowStab.prevOrder.uplinks,
			flowStab.prevVisible.uplinks,
			Infinity,
			false
		);
		flowStab.prevOrder.uplinks = uStab.nextOrder;
		flowStab.prevVisible.uplinks = uStab.nextVisible;
		var uList = uStab.chosen.map(function(k) { return uplinkAgg[k]; });

		var MAX_FLOW_DESTS = 10;
		var dStab = stabilizeColumnKeys(
			Object.keys(destAgg),
			function(k) {
				var dn = destAgg[k];
				return (dn.rx_bps || 0) + (dn.tx_bps || 0) + ((dn.rx_bytes || 0) + (dn.tx_bytes || 0)) * 0.0001;
			},
			function(k) { return destAgg[k].count || 0; },
			flowStab.prevOrder.dests,
			flowStab.prevVisible.dests,
			MAX_FLOW_DESTS,
			false
		);
		flowStab.prevOrder.dests = dStab.nextOrder;
		flowStab.prevVisible.dests = dStab.nextVisible;
		var dRemap = {};
		var dList = dStab.chosen.map(function(k) { return destAgg[k]; });
		if (dStab.tail.length > 0) {
			var dOtherRx = 0, dOtherTx = 0, dOtherRxB = 0, dOtherTxB = 0, dOtherCnt = 0;
			var dTailNodes = dStab.tail.map(function(k) {
				var dn = destAgg[k];
				dOtherRx += dn.rx_bps || 0;
				dOtherTx += dn.tx_bps || 0;
				dOtherRxB += dn.rx_bytes || 0;
				dOtherTxB += dn.tx_bytes || 0;
				dOtherCnt += dn.count || 0;
				dRemap[dn.id] = 'd:__other__';
				return dn;
			});
			dList.push({
				id: 'd:__other__',
				kind: 'dest_agg',
				shape: 'card',
				w: 184, h: 48,
				key: '__other__',
				label: '+' + dTailNodes.length + ' назначений',
				sub: 'остальное · ' + dOtherCnt + ' пот.',
				healthSub: '',
				state: 'up',
				rx_bps: dOtherRx,
				tx_bps: dOtherTx,
				rx_bytes: dOtherRxB,
				tx_bytes: dOtherTxB,
				count: dOtherCnt,
				color: pal.nodata,
				meta: { isOtherBucket: true, bucketType: 'dests', items: dTailNodes, fullLabel: '+' + dTailNodes.length + ' назначений (остальное)' }
			});
		}

		var maxColLen = Math.max(1, cList.length, pList.length, uList.length, dList.length);
		var desiredH = Math.max(440, Math.min(720, maxColLen * 62 + 86));
		graphCtrl.desiredHeight = desiredH;
		applyTopoCanvasHeight(desiredH);

		var w = Math.max(760, graphCtrl.canvas.clientWidth || 920);
		var h = Math.max(420, graphCtrl.canvas.clientHeight || desiredH);

		function layoutCol(list, xPos) {
			var padY = 44;
			var availH = Math.max(240, h - padY * 2);
			var step = list.length > 1 ? availH / (list.length - 1) : 0;
			list.forEach(function(n, idx) {
				n.autoX = xPos;
				n.autoY = list.length === 1 ? (h / 2) : (padY + idx * step);
				var cp = graphCtrl.customPos[n.id];
				n.x = cp ? cp.x : n.autoX;
				n.y = cp ? cp.y : n.autoY;
			});
		}

		if (pList.length > 0) {
			layoutCol(cList, Math.max(96, w * 0.12));
			layoutCol(pList, w * 0.35);
			layoutCol(uList, w * 0.59);
			layoutCol(dList, Math.min(w - 108, w * 0.86));
		} else {
			layoutCol(cList, Math.max(105, w * 0.14));
			layoutCol(uList, w * 0.48);
			layoutCol(dList, Math.min(w - 115, w * 0.84));
		}

		var nodeMap = {};
		cList.concat(pList, uList, dList).forEach(function(n) { nodeMap[n.id] = n; });

		// Merge edges mapped through cRemap / dRemap so mass & edge totals stay 100% consistent
		var mergedCU = {};
		Object.keys(edgeCU).forEach(function(k) {
			var e = edgeCU[k];
			var fid = cRemap[e.from] || e.from;
			var mk = fid + '->' + e.to;
			if (!mergedCU[mk]) mergedCU[mk] = { from: fid, to: e.to, rx: 0, tx: 0, isOverlay: e.isOverlay, isDashed: e.isDashed };
			mergedCU[mk].rx += e.rx;
			mergedCU[mk].tx += e.tx;
		});
		var mergedCP = {};
		Object.keys(edgeCP).forEach(function(k) {
			var e = edgeCP[k];
			var fid = cRemap[e.from] || e.from;
			var mk = fid + '->' + e.to;
			if (!mergedCP[mk]) mergedCP[mk] = { from: fid, to: e.to, rx: 0, tx: 0 };
			mergedCP[mk].rx += e.rx;
			mergedCP[mk].tx += e.tx;
		});
		var mergedUD = {};
		Object.keys(edgeUD).forEach(function(k) {
			var e = edgeUD[k];
			var tid = dRemap[e.to] || e.to;
			var mk = e.from + '->' + tid;
			if (!mergedUD[mk]) mergedUD[mk] = { from: e.from, to: tid, rx: 0, tx: 0, isOverlay: e.isOverlay, isDashed: e.isDashed, color: tid === 'd:__other__' ? pal.nodata : e.color };
			else if (tid !== 'd:__other__' && e.color) mergedUD[mk].color = e.color;
			mergedUD[mk].rx += e.rx;
			mergedUD[mk].tx += e.tx;
		});

		var edges = [];
		Object.keys(mergedCU).forEach(function(k) {
			var e = mergedCU[k];
			addOrthoEdge(edges, nodeMap[e.from], nodeMap[e.to], e.rx, e.tx, { isOverlay: e.isOverlay, isDashed: e.isDashed }, pal);
		});
		Object.keys(mergedCP).forEach(function(k) {
			var e = mergedCP[k];
			addOrthoEdge(edges, nodeMap[e.from], nodeMap[e.to], e.rx, e.tx, { isOverlay: false }, pal);
		});
		Object.keys(edgePU).forEach(function(k) {
			var e = edgePU[k];
			addOrthoEdge(edges, nodeMap[e.from], nodeMap[e.to], e.rx, e.tx, { isOverlay: e.isOverlay, isDashed: e.isDashed, label: e.label }, pal);
		});
		Object.keys(mergedUD).forEach(function(k) {
			var e = mergedUD[k];
			var un = nodeMap[e.from];
			addOrthoEdge(edges, un, nodeMap[e.to], e.rx, e.tx, {
				capMbps: un ? un.speed_mbps : 0,
				isOverlay: e.isOverlay,
				isDashed: e.isDashed,
				color: e.color
			}, pal);
		});

		graphCtrl.nodes = cList.concat(pList, uList, dList);
		graphCtrl.nodeMap = nodeMap;
		graphCtrl.edges = edges;
		if (graphCtrl.dragNode && graphCtrl.dragNode.id)
			graphCtrl.dragNode = nodeMap[graphCtrl.dragNode.id] || null;
	}

function drawCardGlyph(c2d, kind, x, y, color) {
		c2d.save();
		c2d.strokeStyle = color;
		c2d.fillStyle = color;
		c2d.lineWidth = 1.6;
		c2d.translate(x, y);
		if (kind === 'gateway' || kind === 'vpn_cloud') {
			c2d.beginPath();
			c2d.arc(-4, 2, 4.5, Math.PI * 0.5, Math.PI * 1.5);
			c2d.arc(0, -2, 5.5, Math.PI, Math.PI * 2);
			c2d.arc(5, 2, 4, Math.PI * 1.5, Math.PI * 0.5);
			c2d.closePath();
			c2d.stroke();
		} else if (kind === 'proxy') {
			c2d.beginPath();
			c2d.moveTo(0, -7);
			c2d.lineTo(6.5, 0);
			c2d.lineTo(0, 7);
			c2d.lineTo(-6.5, 0);
			c2d.closePath();
			c2d.stroke();
			c2d.beginPath();
			c2d.arc(0, 0, 2, 0, Math.PI * 2);
			c2d.fill();
		} else if (kind === 'vpn_peer_remote') {
			c2d.beginPath();
			c2d.arc(0, -1, 6.2, 0, Math.PI * 2);
			c2d.stroke();
			c2d.strokeRect(-3, -1, 6, 4.5);
			c2d.beginPath();
			c2d.arc(0, -1.5, 2, Math.PI, 0);
			c2d.stroke();
		} else if (kind === 'router') {
			c2d.strokeRect(-7, -5, 14, 10);
			c2d.beginPath();
			c2d.moveTo(-4, 0); c2d.lineTo(4, 0);
			c2d.moveTo(0, -3); c2d.lineTo(0, 3);
			c2d.stroke();
		} else if (kind === 'wifi_ap') {
			c2d.beginPath();
			c2d.arc(0, 4, 2, 0, Math.PI * 2);
			c2d.fill();
			c2d.beginPath();
			c2d.arc(0, 4, 5.5, Math.PI * 1.25, Math.PI * 1.75);
			c2d.stroke();
			c2d.beginPath();
			c2d.arc(0, 4, 9, Math.PI * 1.25, Math.PI * 1.75);
			c2d.stroke();
		} else if (kind === 'lan_port' || kind === 'bridge') {
			c2d.strokeRect(-7, -5, 14, 10);
			c2d.beginPath();
			c2d.moveTo(-3, 5); c2d.lineTo(-3, 1);
			c2d.moveTo(0, 5); c2d.lineTo(0, 1);
			c2d.moveTo(3, 5); c2d.lineTo(3, 1);
			c2d.stroke();
		} else if (kind === 'vpn' || kind === 'vpn_server') {
			c2d.strokeRect(-5, -1, 10, 7);
			c2d.beginPath();
			c2d.arc(0, -1, 3.5, Math.PI, 0);
			c2d.stroke();
		} else if (kind === 'wan') {
			c2d.beginPath();
			c2d.arc(0, 0, 6.5, 0, Math.PI * 2);
			c2d.stroke();
			c2d.beginPath();
			c2d.moveTo(-6.5, 0); c2d.lineTo(6.5, 0);
			c2d.moveTo(0, -6.5); c2d.lineTo(0, 6.5);
			c2d.stroke();
		} else if (kind === 'domain') {
			c2d.beginPath();
			c2d.arc(0, 0, 6, 0, Math.PI * 2);
			c2d.stroke();
		} else if (kind === 'local_svc') {
			c2d.strokeRect(-6, -5, 12, 4);
			c2d.strokeRect(-6, 1, 12, 4);
		} else if (kind === 'client_agg' || kind === 'dest_agg') {
			c2d.strokeRect(-6, -4, 9, 7);
			c2d.strokeRect(-3, -1, 9, 7);
		} else {
			c2d.strokeRect(-6, -5, 12, 8);
			c2d.beginPath();
			c2d.moveTo(-4, 6); c2d.lineTo(4, 6);
			c2d.stroke();
		}
		c2d.restore();
	}

function roundRectPath(c2d, x, y, w, h, r) {
		c2d.beginPath();
		c2d.moveTo(x + r, y);
		c2d.lineTo(x + w - r, y);
		c2d.quadraticCurveTo(x + w, y, x + w, y + r);
		c2d.lineTo(x + w, y + h - r);
		c2d.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
		c2d.lineTo(x + r, y + h);
		c2d.quadraticCurveTo(x, y + h, x, y + h - r);
		c2d.lineTo(x, y + r);
		c2d.quadraticCurveTo(x, y, x + r, y);
		c2d.closePath();
	}

function computeTopoFocusSet(focusId) {
		if (!focusId || !graphCtrl.nodeMap[focusId]) return null;
		var visNodes = {};
		var visEdges = {};
		var fwd = {};
		var rev = {};
		graphCtrl.edges.forEach(function(e, idx) {
			var fid = e.from ? e.from.id : (e.fromDomainBoxId ? 'router:core' : null);
			var tid = e.to ? e.to.id : null;
			if (!fid || !tid) return;
			if (!fwd[fid]) fwd[fid] = [];
			fwd[fid].push({ edge: e, idx: idx });
			if (!rev[tid]) rev[tid] = [];
			rev[tid].push({ edge: e, idx: idx });
		});

		var focusNode = graphCtrl.nodeMap[focusId];
		var activeClientUplinks = null;
		var snap = ctx.state.snapshot;
		var conns = (snap && snap.connections) || [];

		if (ctx.state.topoMode === 'map' && focusNode) {
			if (focusNode.kind === 'client' && focusNode.meta && focusNode.meta.client) {
				var cl = focusNode.meta.client;
				var upMap = {};
				(cl.uplink_stats || []).forEach(function(u) {
					if (u && u.dev && ((u.rx_bps || 0) + (u.tx_bps || 0) > 0 || (u.rx_bytes || 0) + (u.tx_bytes || 0) > 0 || (u.conns || 0) > 0))
						upMap[u.dev] = true;
				});
				conns.forEach(function(c) {
					if (c && c.client_ip === cl.ip && c.egress_dev) upMap[c.egress_dev] = true;
				});
				if (Object.keys(upMap).length > 0) activeClientUplinks = upMap;
			} else if (focusNode.kind === 'domain' && focusNode.meta && focusNode.meta.domainStat && focusNode.meta.domainStat.egress) {
				activeClientUplinks = {};
				activeClientUplinks[focusNode.meta.domainStat.egress] = true;
			}
		}

		// Upstream BFS (to -> from)
		var qUp = [focusId];
		visNodes[focusId] = true;
		while (qUp.length) {
			var cur = qUp.shift();
			var inc = rev[cur] || [];
			for (var i = 0; i < inc.length; i++) {
				var item = inc[i];
				visEdges[item.idx] = true;
				var fid = item.edge.from ? item.edge.from.id : 'router:core';
				if (!visNodes[fid]) {
					visNodes[fid] = true;
					qUp.push(fid);
				}
			}
			if (ctx.state.topoMode === 'map' && cur === 'router:core') {
				var cpList = graphCtrl.nodes.filter(function(n) { return n.kind === 'chassis_port'; });
				var matchedCp = activeClientUplinks
					? cpList.filter(function(cp) { return !!activeClientUplinks[cp.dev]; })
					: cpList;
				if (matchedCp.length === 0) matchedCp = cpList;
				matchedCp.forEach(function(cp) {
					if (!visNodes[cp.id]) {
						visNodes[cp.id] = true;
						qUp.push(cp.id);
					}
				});
			}
		}

		// Downstream BFS (from -> to)
		var isUplinkFocus = ctx.state.topoMode === 'map' && focusNode &&
			(focusNode.kind === 'chassis_port' || focusNode.kind === 'gateway' || focusNode.kind === 'vpn_peer_remote') &&
			focusNode.dev;
		var matchedClientIds = null;
		if (isUplinkFocus) {
			var uDev = focusNode.dev;
			var tmpClients = {};
			graphCtrl.nodes.forEach(function(n) {
				if (n.kind !== 'client' || !n.meta || !n.meta.client) return;
				var cl = n.meta.client;
				var uses = Array.isArray(cl.uplink_stats) && cl.uplink_stats.some(function(u) { return u && u.dev === uDev; });
				if (!uses) {
					for (var ci = 0; ci < conns.length; ci++) {
						if (conns[ci] && conns[ci].client_ip === cl.ip && (conns[ci].egress_dev === uDev || conns[ci].underlay_for === uDev)) {
							uses = true; break;
						}
					}
				}
				if (uses) tmpClients[n.id] = true;
			});
			if (Object.keys(tmpClients).length > 0) matchedClientIds = tmpClients;
		}

		if (matchedClientIds) {
			if (graphCtrl.nodeMap['router:core']) visNodes['router:core'] = true;
			// Walk upstream from each matched client up to router:core
			var qCl = Object.keys(matchedClientIds);
			qCl.forEach(function(cid) { visNodes[cid] = true; });
			while (qCl.length) {
				var cCur = qCl.shift();
				if (cCur === 'router:core') continue;
				var cInc = rev[cCur] || [];
				for (var j = 0; j < cInc.length; j++) {
					var it = cInc[j];
					visEdges[it.idx] = true;
					var pfid = it.edge.from ? it.edge.from.id : 'router:core';
					if (!visNodes[pfid]) {
						visNodes[pfid] = true;
						qCl.push(pfid);
					}
				}
			}
		} else {
			var qDn = [focusId];
			while (qDn.length) {
				var curD = qDn.shift();
				if (ctx.state.topoMode === 'map' && graphCtrl.nodeMap[curD] && graphCtrl.nodeMap[curD].kind === 'chassis_port') {
					if (graphCtrl.nodeMap['router:core'] && !visNodes['router:core']) {
						visNodes['router:core'] = true;
						qDn.push('router:core');
					}
				}
				var out = fwd[curD] || [];
				for (var k = 0; k < out.length; k++) {
					var oItem = out[k];
					visEdges[oItem.idx] = true;
					var tid = oItem.edge.to ? oItem.edge.to.id : null;
					if (tid && !visNodes[tid]) {
						visNodes[tid] = true;
						qDn.push(tid);
					}
				}
			}
		}

		return { nodes: visNodes, edges: visEdges };
	}

function evalCubicBezier1D(p0, p1, p2, p3, t) {
		var u = 1 - t;
		return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
	}

function strokeRoundedPolyline(c2d, pts, radius) {
		if (!pts || pts.length < 2) return;
		c2d.beginPath();
		c2d.moveTo(pts[0].x, pts[0].y);
		if (pts.length === 2) {
			c2d.lineTo(pts[1].x, pts[1].y);
			c2d.stroke();
			return;
		}
		var r = Math.max(0, Number(radius) || 7);
		for (var i = 1; i < pts.length - 1; i++) {
			var pPrev = pts[i - 1];
			var pCur = pts[i];
			var pNext = pts[i + 1];
			var dx1 = pCur.x - pPrev.x, dy1 = pCur.y - pPrev.y;
			var dx2 = pNext.x - pCur.x, dy2 = pNext.y - pCur.y;
			var len1 = Math.hypot(dx1, dy1);
			var len2 = Math.hypot(dx2, dy2);
			if (len1 < 1e-3 || len2 < 1e-3) {
				c2d.lineTo(pCur.x, pCur.y);
				continue;
			}
			var cr = Math.min(r, len1 * 0.45, len2 * 0.45);
			var ax = pCur.x - (dx1 / len1) * cr;
			var ay = pCur.y - (dy1 / len1) * cr;
			var bx = pCur.x + (dx2 / len2) * cr;
			var by = pCur.y + (dy2 / len2) * cr;
			c2d.lineTo(ax, ay);
			c2d.quadraticCurveTo(pCur.x, pCur.y, bx, by);
		}
		var last = pts[pts.length - 1];
		c2d.lineTo(last.x, last.y);
		c2d.stroke();
	}

function evalPolylinePoint(pts, t) {
		if (!pts || !pts.length) return { x: 0, y: 0 };
		if (pts.length === 1) return { x: pts[0].x, y: pts[0].y };
		var totalLen = 0;
		var segLens = [];
		for (var i = 0; i < pts.length - 1; i++) {
			var l = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
			segLens.push(l);
			totalLen += l;
		}
		if (totalLen < 1e-3) return { x: pts[0].x, y: pts[0].y };
		var target = Math.max(0, Math.min(1, t)) * totalLen;
		var acc = 0;
		for (var j = 0; j < segLens.length; j++) {
			var sl = segLens[j];
			if (acc + sl >= target || j === segLens.length - 1) {
				var frac = sl > 1e-6 ? ((target - acc) / sl) : 0;
				return {
					x: pts[j].x + (pts[j + 1].x - pts[j].x) * frac,
					y: pts[j].y + (pts[j + 1].y - pts[j].y) * frac
				};
			}
			acc += sl;
		}
		return { x: pts[pts.length - 1].x, y: pts[pts.length - 1].y };
	}

function renderGraphFrame(nowMs) {
		if (ctx.state.activeTab !== 'topology' || ctx.state.topoMode === 'sankey' || !graphCtrl.canvas || !ctx.root.isConnected) {
			graphCtrl.rafId = null;
			return;
		}
		graphCtrl.lastFrameMs = nowMs;

		var canvas = graphCtrl.canvas;
		var dpr = window.devicePixelRatio || 1;
		var w = canvas.clientWidth || 900;
		var h = canvas.clientHeight || 540;
		if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
			canvas.width = w * dpr;
			canvas.height = h * dpr;
			rebuildGraphData({ relayoutOnly: true });
			w = canvas.clientWidth || w;
			h = canvas.clientHeight || h;
		}
		if (graphCtrl.needsFit && graphCtrl.nodes && graphCtrl.nodes.length) {
			graphCtrl.needsFit = false;
			fitGraphToContent();
		}

		// Sync top chassis perimeter ports & RJ45 bottom-pin anchors to router:core live position
		var rCore = graphCtrl.nodeMap['router:core'];
		if (rCore) {
			syncRouterChassisGeometry(rCore);
			graphCtrl.nodes.forEach(function(n) {
				if (n.kind === 'chassis_port' && n.parentRouterId === 'router:core') {
					n.x = rCore.x + (n.offsetX || 0);
					n.y = rCore.y + (n.offsetY || 0);
				}
			});
		}

		var pal = utils.getChartPalette();
		var tokens = utils.getThemeTokens();
		var dark = pal.dark;
		var cardBg = tokens.surface;
		var labelFill = tokens.textPrimary;
		var subFill = tokens.textSecondary;
		var pillBg = tokens.surfaceOverlay;
		var fontSans = tokens.fontSans;
		var fontMono = tokens.fontMono;

		var c2d = canvas.getContext('2d');
		c2d.setTransform(dpr, 0, 0, dpr, 0, 0);
		c2d.clearRect(0, 0, w, h);

		// Subtle OpManager-style dot grid background
		c2d.fillStyle = pal.grid;
		var gs = 24;
		for (var gx = (graphCtrl.panX % gs + gs) % gs; gx < w; gx += gs) {
			for (var gy = (graphCtrl.panY % gs + gs) % gs; gy < h; gy += gs) {
				c2d.fillRect(gx, gy, 1, 1);
			}
		}

		c2d.save();
		c2d.translate(graphCtrl.panX + w / 2, graphCtrl.panY + h / 2);
		c2d.scale(graphCtrl.zoom, graphCtrl.zoom);
		c2d.translate(-w / 2, -h / 2);

		var hover = graphCtrl.hoverNode;
		var selectedId = ctx.state.selectedNodeId;
		var focusId = (hover && hover.id) || selectedId;
		var focusSet = computeTopoFocusSet(focusId);

		// 0. Draw L2 Broadcast Domain & SSID Group Containers
		graphCtrl.domainBoxRects = {};
		(graphCtrl.domainBoxes || []).forEach(function(box) {
			var members = box.nodeIds.map(function(id) { return graphCtrl.nodeMap[id]; }).filter(Boolean);
			var bx, by, bw, bh;
			if (members.length) {
				var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
				members.forEach(function(m) {
					minX = Math.min(minX, m.x - (m.w || 140) / 2);
					maxX = Math.max(maxX, m.x + (m.w || 140) / 2);
					minY = Math.min(minY, m.y - (m.h || 48) / 2);
					maxY = Math.max(maxY, m.y + (m.h || 48) / 2);
				});
				bx = minX - 18;
				by = minY - 26;
				bw = (maxX - minX) + 36;
				bh = (maxY - minY) + 38;
			} else if (box.fallbackAnchor) {
				bx = box.fallbackAnchor.x;
				by = box.fallbackAnchor.y;
				bw = box.fallbackAnchor.w;
				bh = box.fallbackAnchor.h;
			} else {
				return;
			}
			graphCtrl.domainBoxRects[box.id] = { x: bx, y: by, w: bw, h: bh, bottomY: by + bh };
			var boxHasFocus = !focusSet || members.some(function(m) { return !!focusSet.nodes[m.id]; });
			c2d.save();
			if (!boxHasFocus) c2d.globalAlpha = 0.35;
			roundRectPath(c2d, bx, by, bw, bh, 9);
			c2d.fillStyle = utils.colorWithAlpha(tokens.surfaceRaised, dark ? 0.56 : 0.78);
			c2d.fill();
			c2d.setLineDash([6, 4]);
			c2d.strokeStyle = tokens.borderDefault;
			c2d.lineWidth = 1.25;
			c2d.stroke();
			c2d.setLineDash([]);
			c2d.font = '700 10px ' + fontSans;
			c2d.fillStyle = tokens.textSecondary;
			c2d.textAlign = 'left';
			c2d.textBaseline = 'top';
			c2d.fillText(utils.fitMiddleText(c2d, String(box.label || ''), bw - 20), bx + 10, by + 6);
			c2d.restore();
		});

		(graphCtrl.ssidBoxes || []).forEach(function(sbox) {
			var members = sbox.nodeIds.map(function(id) { return graphCtrl.nodeMap[id]; }).filter(Boolean);
			if (!members.length) return;
			var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
			members.forEach(function(m) {
				minX = Math.min(minX, m.x - (m.w || 140) / 2);
				maxX = Math.max(maxX, m.x + (m.w || 140) / 2);
				minY = Math.min(minY, m.y - (m.h || 48) / 2);
				maxY = Math.max(maxY, m.y + (m.h || 48) / 2);
			});
			var sx = minX - 8, sy = minY - 15, sw = (maxX - minX) + 16, sh = (maxY - minY) + 22;
			var sboxFocus = !focusSet || members.some(function(m) { return !!focusSet.nodes[m.id]; });
			c2d.save();
			if (!sboxFocus) c2d.globalAlpha = 0.35;
			roundRectPath(c2d, sx, sy, sw, sh, 6);
			c2d.fillStyle = utils.colorWithAlpha(pal.rtt || tokens.accent, dark ? 0.06 : 0.04);
			c2d.fill();
			c2d.setLineDash([4, 3]);
			c2d.strokeStyle = utils.colorWithAlpha(pal.rtt || tokens.accent, dark ? 0.52 : 0.45);
			c2d.lineWidth = 1;
			c2d.stroke();
			c2d.setLineDash([]);
			c2d.font = '600 8.5px ' + fontMono;
			c2d.fillStyle = pal.rtt;
			c2d.textAlign = 'right';
			c2d.textBaseline = 'top';
			c2d.fillText(utils.fitMiddleText(c2d, String(sbox.label || ''), sw - 12), sx + sw - 6, sy + 2);
			c2d.restore();
		});

		// 1. Edges (Attach cleanly to RJ45 bottom-pins / card edges — NEVER cut through chassis or card interiors!)
		var placedPills = [];
		graphCtrl.edges.forEach(function(e, eIdx) {
			var fx = e.from ? e.from.x : e.to.x;
			var fy = e.from ? e.from.y : e.to.y;
			var txPt = e.to.x;
			var tyPt = e.to.y;
			var polyPts = null;

			if (ctx.state.topoMode === 'map') {
				var rm = e.routeMeta;
				var notDragged = (!e.from || !graphCtrl.customPos[e.from.id]) && !graphCtrl.customPos[e.to.id];
				if (e.from && e.from.kind === 'router' && e.fromPort && e.from._swPortAnchors && e.from._swPortAnchors[e.fromPort]) {
					var anc = e.from._swPortAnchors[e.fromPort];
					fx = anc.x;
					fy = anc.bottomY;
				} else if (e.from) {
					var fhh = (e.from.h || 44) / 2;
					if (e.to.y >= e.from.y) {
						fy = e.from.y + fhh;
						if (e.from.kind === 'router') {
							if (rm && rm.kind === 'router_bus' && notDragged && rm.srcOffsetX != null) {
								fx = e.from.x + rm.srcOffsetX;
							} else {
								var fhw = Math.max(16, (e.from.w || 480) / 2 - 22);
								fx = Math.max(e.from.x - fhw, Math.min(e.from.x + fhw, e.to.x));
							}
						}
					} else {
						fy = e.from.y - fhh;
					}
				} else if (e.fromDomainBoxId && graphCtrl.domainBoxRects[e.fromDomainBoxId]) {
					var dRect = graphCtrl.domainBoxRects[e.fromDomainBoxId];
					fx = Math.max(dRect.x + 18, Math.min(dRect.x + dRect.w - 18, e.to.x));
					fy = dRect.bottomY;
				}
				var thh = (e.to.h || 44) / 2;
				var thw = (e.to.w || 184) / 2;
				tyPt = (e.to.y >= fy) ? (e.to.y - thh) : (e.to.y + thh);

				if (rm && notDragged && e.from) {
					if (rm.kind === 'router_bus' && e.to.y > fy) {
						var busY = fy + (rm.busOffsetY || 24);
						if (busY > tyPt - 10) busY = (fy + tyPt) * 0.5;
						if (Math.abs(txPt - fx) <= 6) {
							polyPts = [{ x: fx, y: fy }, { x: txPt, y: tyPt }];
						} else {
							polyPts = [{ x: fx, y: fy }, { x: fx, y: busY }, { x: txPt, y: busY }, { x: txPt, y: tyPt }];
						}
					} else if (rm.kind === 'grid_child') {
						fx = e.from.x + (rm.srcOffsetX || 0);
						var branchY = fy + (rm.trunkDropY || 18);
						if (rm.rowIdx >= 1 && (rm.entrySide === 'left' || rm.entrySide === 'right')) {
							var gutterX = e.from.x + (rm.gutterOffsetX || 0);
							var sideX = rm.entrySide === 'right' ? (e.to.x + thw) : (e.to.x - thw);
							var sideY = e.to.y;
							txPt = sideX;
							tyPt = sideY;
							polyPts = [
								{ x: fx, y: fy },
								{ x: fx, y: branchY },
								{ x: gutterX, y: branchY },
								{ x: gutterX, y: sideY },
								{ x: sideX, y: sideY }
							];
						} else if (rm.cols === 3 && rm.colIdx !== 1 && rm.gutterOffsetX) {
							var gx0 = e.from.x + rm.gutterOffsetX;
							var dropY0 = fy + 12;
							polyPts = [
								{ x: fx, y: fy },
								{ x: fx, y: dropY0 },
								{ x: gx0, y: dropY0 },
								{ x: gx0, y: branchY },
								{ x: txPt, y: branchY },
								{ x: txPt, y: tyPt }
							];
						} else if (Math.abs(txPt - fx) <= 4) {
							polyPts = [{ x: fx, y: fy }, { x: txPt, y: tyPt }];
						} else {
							polyPts = [{ x: fx, y: fy }, { x: fx, y: branchY }, { x: txPt, y: branchY }, { x: txPt, y: tyPt }];
						}
					}
				}
			} else {
				if (e.from) fx = e.from.x + (e.from.w || 160) / 2;
				txPt = e.to.x - (e.to.w || 160) / 2;
			}

			var related = !focusSet || !!focusSet.edges[eIdx];
			c2d.save();
			c2d.globalAlpha = related ? (focusSet ? 0.96 : (e.total_bps > 0 ? 0.9 : (e.isL7Domain ? 0.65 : 0.52))) : 0.14;
			c2d.strokeStyle = e.color;
			c2d.lineWidth = (focusSet && related) ? Math.max(e.lw, 2.2) : e.lw;
			if (e.isL7Domain)
				c2d.setLineDash([2, 4]);
			else if (e.isDown || e.isFdbMiss || e.isDashed)
				c2d.setLineDash([4, 4]);
			else if (e.isOverlay)
				c2d.setLineDash([8, 4]);
			else if (ctx.state.topoAnimMode === 'pulse' && e.total_bps > 0 && !ctx.state.paused && !isReducedMotion()) {
				c2d.setLineDash([10, 6]);
				var pSpeed = Math.min(140, 18 + Math.log10(1 + e.total_bps / 1024) * 26);
				var dir = e.rx_bps >= e.tx_bps ? -1 : 1;
				c2d.lineDashOffset = (nowMs / 1000) * pSpeed * dir;
			}

			var cp1x, cp1y, cp2x, cp2y;
			if (polyPts) {
				strokeRoundedPolyline(c2d, polyPts, 7);
			} else {
				if (ctx.state.topoMode === 'map') {
					var my = (fy + tyPt) * 0.5;
					cp1x = fx; cp1y = my;
					cp2x = txPt; cp2y = my;
				} else {
					var mx = (fx + txPt) * 0.5;
					cp1x = mx; cp1y = fy;
					cp2x = mx; cp2y = tyPt;
				}
				c2d.beginPath();
				c2d.moveTo(fx, fy);
				c2d.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, txPt, tyPt);
				c2d.stroke();
			}
			c2d.restore();

			// Compact overlay/FDB-miss/throughput/health pill with Bezier/polyline + node & pill collision avoidance
			var hasLinkWarnOrErr = !!(e.hasErr || (e.dropDelta || 0) > 0);
			var showLabelPill = !!(e.healthLabel || hasLinkWarnOrErr || (e.label && (e.isL7Domain || e.isOverlay || e.isFdbMiss || e.isDashed || e.isDown)) || e.total_bps >= 2048);
			if (related && showLabelPill) {
				var isSpeedMode = (ctx.state.topoEdgeMetric || 'speed') !== 'health';
				var txt = e.healthLabel;
				var pillStroke = e.color;
				if (!txt) {
					if (e.label && (e.isL7Domain || e.isOverlay || e.isFdbMiss || e.isDashed || e.isDown || e.total_bps < 2048)) {
						txt = String(e.label);
					} else if (e.total_bps >= 2048) {
						txt = utils.fmtBitsSpeed(e.total_bps);
						if (e.capMbps > 0) {
							var pct = Math.min(100, Math.round((e.total_bps / (e.capMbps * 125000)) * 100));
							if (pct >= 1) txt += (e.isCapApprox ? ' (~' : ' (') + pct + '%)';
						}
					}
				}
				if (isSpeedMode && hasLinkWarnOrErr) {
					var errPrefix = e.hasErr ? '⚠ Err' : 'Drop';
					txt = txt ? (errPrefix + ' · ' + txt) : errPrefix;
					pillStroke = e.hasErr ? pal.danger : pal.warning;
				} else if (e.isOverlay) {
					pillStroke = pal.violet;
				}
				if (txt) {
					c2d.font = '600 9.5px ' + fontMono;
					var tw = c2d.measureText(txt).width + 8;
					var phHalf = 8;
					var tVals = polyPts ? [0.5, 0.35, 0.65, 0.25, 0.75, 0.18, 0.82] : [0.5, 0.36, 0.64, 0.28, 0.72];
					var tryShifts = [0, -14, 14, -28, 28];
					var samplePt = function(tVal) {
						return polyPts ? evalPolylinePoint(polyPts, tVal) : {
							x: evalCubicBezier1D(fx, cp1x, cp2x, txPt, tVal),
							y: evalCubicBezier1D(fy, cp1y, cp2y, tyPt, tVal)
						};
					};
					var bestDef = samplePt(0.5);
					var bestX = bestDef.x;
					var bestY = bestDef.y;
					var foundSpot = false;
					var pillOverlapsNode = function(cx, cy) {
						var halfW = tw * 0.5 + 3;
						var halfH = phHalf + 3;
						for (var ni = 0; ni < graphCtrl.nodes.length; ni++) {
							var nd = graphCtrl.nodes[ni];
							var nhw = (nd.w || 140) * 0.5;
							var nhh = (nd.h || 44) * 0.5;
							if (Math.abs(cx - nd.x) < (halfW + nhw) && Math.abs(cy - nd.y) < (halfH + nhh)) {
								return true;
							}
						}
						return false;
					};
					for (var ti = 0; ti < tVals.length && !foundSpot; ti++) {
						var bPt = samplePt(tVals[ti]);
						for (var si = 0; si < tryShifts.length; si++) {
							var candY = bPt.y + tryShifts[si];
							var collides = placedPills.some(function(pp) {
								return Math.abs(bPt.x - pp.x) < (tw + pp.w) * 0.5 + 4 && Math.abs(candY - pp.y) < 16;
							}) || pillOverlapsNode(bPt.x, candY);
							if (!collides) {
								bestX = bPt.x;
								bestY = candY;
								foundSpot = true;
								break;
							}
						}
					}
					placedPills.push({ x: bestX, y: bestY, w: tw });
					c2d.fillStyle = pillBg;
					roundRectPath(c2d, bestX - tw / 2, bestY - 8, tw, 15, 3);
					c2d.fill();
					c2d.strokeStyle = pillStroke;
					c2d.lineWidth = 0.8;
					c2d.stroke();
					c2d.fillStyle = labelFill;
					c2d.textAlign = 'center';
					c2d.textBaseline = 'middle';
					c2d.fillText(txt, bestX, bestY - 0.5);
				}
			}
		});

		// 2. Structured Auvik/OpManager Nodes (Chassis, Top Port Pills, Cards)
		c2d.globalAlpha = 1;
		graphCtrl.nodes.forEach(function(n) {
			var cw = n.w || 140;
			var ch = n.h || 44;
			var x0 = n.x - cw / 2;
			var y0 = n.y - ch / 2;
			var isSel = (selectedId === n.id);
			var isHov = (hover && hover.id === n.id);
			var nodeRelated = !focusSet || !!focusSet.nodes[n.id];
			var isDown = utils.isInactiveState(n.state);
			var hasErr = (n.errors || 0) > 0 || n.healthStatus === 'err';
			var isIcmpFiltered = n.healthStatus === 'icmp_filtered';
			var hasWarn = n.healthStatus === 'warn' || isIcmpFiltered || !!n.dohSuspect || !!n.subnetAnomaly;

			if (n.shape === 'chassis') {
				var meta = n.meta || {};
				var headerY = y0 + 6;

				c2d.save();
				if (!nodeRelated) c2d.globalAlpha = 0.22;
				if (isSel || isHov) {
					c2d.shadowColor = utils.colorWithAlpha(tokens.accent, dark ? 0.45 : 0.22);
					c2d.shadowBlur = 12;
				}
				roundRectPath(c2d, x0, y0, cw, ch, 8);
				c2d.fillStyle = tokens.surfaceRaised;
				c2d.fill();
				if (isSel) {
					c2d.fillStyle = tokens.accentSubtle;
					c2d.fill();
				}
				c2d.shadowBlur = 0;
				c2d.lineWidth = (isSel || isHov) ? 2.4 : 1.6;
				c2d.strokeStyle = (isSel || isHov) ? tokens.accent : pal.info;
				c2d.stroke();

				// Header Band positioned cleanly BELOW top port pills
				c2d.fillStyle = tokens.surfaceMuted;
				roundRectPath(c2d, x0 + 4, headerY, cw - 8, 24, 5);
				c2d.fill();

				drawCardGlyph(c2d, 'router', x0 + 18, headerY + 12, pal.rx);
				c2d.font = '700 11.5px ' + fontSans;
				c2d.fillStyle = labelFill;
				c2d.textAlign = 'left';
				c2d.textBaseline = 'middle';
				c2d.fillText(utils.fitMiddleText(c2d, String(n.label || 'OpenWrt Router'), Math.max(80, cw * 0.42)), x0 + 32, headerY + 12);

				c2d.font = '10px ' + fontMono;
				c2d.fillStyle = subFill;
				c2d.textAlign = 'right';
				c2d.fillText(String(n.sub || ''), x0 + cw - 22, headerY + 12);
				c2d.beginPath();
				c2d.arc(x0 + cw - 12, headerY + 12, 3.2, 0, Math.PI * 2);
				c2d.fillStyle = pal.success;
				c2d.fill();

				// Interior Telemetry Pills (wrapping onto multiple rows if needed)
				var pills = Array.isArray(meta.chassisPills) ? meta.chassisPills : [];
				var px = x0 + 12;
				var py = headerY + 30;
				pills.forEach(function(pl) {
					c2d.font = '600 9.5px ' + fontMono;
					var pw = Math.min(cw - 24, c2d.measureText(pl.text).width + 12);
					if (px > x0 + 12 && px + pw > x0 + cw - 10) {
						px = x0 + 12;
						py += 22;
					}
					roundRectPath(c2d, px, py, pw, 18, 4);
					c2d.fillStyle = pl.tone === 'vpn' ? utils.colorWithAlpha(pal.violet, dark ? 0.20 : 0.10)
						: (pl.tone === 'proxy' ? utils.colorWithAlpha(pal.rtt, dark ? 0.18 : 0.12)
						: (pl.tone === 'warn' ? utils.colorWithAlpha(pal.warning, dark ? 0.18 : 0.14)
						: utils.colorWithAlpha(tokens.textSecondary, dark ? 0.14 : 0.06)));
					c2d.fill();
					c2d.strokeStyle = pl.tone === 'vpn' ? pal.violet
						: (pl.tone === 'proxy' ? pal.rtt
						: (pl.tone === 'warn' ? pal.warning : tokens.borderDefault));
					c2d.lineWidth = 0.9;
					c2d.stroke();
					c2d.fillStyle = pl.tone === 'warn' ? pal.warning
						: (pl.tone === 'proxy' ? pal.rtt : labelFill);
					c2d.textAlign = 'left';
					c2d.textBaseline = 'middle';
					c2d.fillText(utils.fitMiddleText(c2d, pl.text, pw - 10), px + 6, py + 9);
					px += pw + 6;
				});

				// Bottom RJ45 Switch Panel Strip (aligned with n._swPortAnchors)
				var swPorts = meta.lanSwitchPorts || [];
				if (swPorts.length > 0) {
					var tileW = n._swTileW || 54, tileH = n._swTileH || 24, tileGap = n._swTileGap || 6;
					var totalStripW = swPorts.length * tileW + Math.max(0, swPorts.length - 1) * tileGap;
					var sx = n.x - totalStripW / 2;
					var sy = y0 + ch - 30;
					swPorts.forEach(function(sp) {
						var pDown = utils.isInactiveState(sp.state) || sp.carrier === 0;
						var pErr = (sp.hw_err_delta || 0) > 0;
						c2d.save();
						roundRectPath(c2d, sx, sy, tileW, tileH, 4);
						c2d.fillStyle = pDown ? tokens.surfaceMuted : utils.colorWithAlpha(pal.success, dark ? 0.16 : 0.12);
						c2d.fill();
						if (pDown) c2d.setLineDash([3, 2]);
						c2d.strokeStyle = pDown ? pal.nodata : (pErr ? pal.danger : pal.success);
						c2d.lineWidth = 1;
						c2d.stroke();
						c2d.setLineDash([]);
						c2d.beginPath();
						c2d.arc(sx + 8, sy + 8, 2.5, 0, Math.PI * 2);
						c2d.fillStyle = pDown ? pal.nodata : (pErr ? pal.danger : pal.success);
						c2d.fill();
						c2d.font = '700 9px ' + fontMono;
						c2d.fillStyle = pDown ? subFill : labelFill;
						c2d.textAlign = 'left';
						c2d.textBaseline = 'middle';
						c2d.fillText(utils.fitMiddleText(c2d, String(sp.dev || ''), tileW - 16), sx + 14, sy + 8.5);
						var spLbl = pDown ? 'DOWN' : (sp.speed_mbps ? (sp.speed_mbps >= 1000 ? (sp.speed_mbps / 1000) + 'G' : sp.speed_mbps + 'M') : 'UP');
						c2d.font = '8.5px ' + fontMono;
						c2d.fillStyle = subFill;
						c2d.textAlign = 'center';
						c2d.fillText(spLbl, sx + tileW / 2, sy + 18);
						// Bottom-edge RJ45 pin tick
						if (!pDown) {
							c2d.beginPath();
							c2d.moveTo(sx + tileW / 2, sy + tileH);
							c2d.lineTo(sx + tileW / 2, y0 + ch);
							c2d.strokeStyle = pErr ? pal.danger : pal.success;
							c2d.lineWidth = 1.4;
							c2d.stroke();
						}
						c2d.restore();
						sx += tileW + tileGap;
					});
				}
				c2d.restore();
				return;
			}

			if (n.shape === 'port_pill') {
				var pAccent = isDown ? pal.nodata : (hasErr ? pal.danger : (isIcmpFiltered ? pal.warning : (n.subKind === 'vpn' ? pal.violet : pal.success)));
				c2d.save();
				if (!nodeRelated) c2d.globalAlpha = 0.20;
				if (rCore && n.parentRouterId === 'router:core') {
					var stemY1 = y0 + ch;
					var stemY2 = rCore.y - (rCore.h || 88) / 2;
					if (stemY2 > stemY1) {
						c2d.beginPath();
						if (isDown) c2d.setLineDash([3, 2]);
						c2d.strokeStyle = pAccent;
						c2d.lineWidth = 1.3;
						c2d.moveTo(n.x, stemY1);
						c2d.lineTo(n.x, stemY2);
						c2d.stroke();
						c2d.setLineDash([]);
					}
				}
				if (isSel || isHov) {
					c2d.shadowColor = utils.colorWithAlpha(tokens.accent, dark ? 0.45 : 0.22);
					c2d.shadowBlur = 8;
				}
				roundRectPath(c2d, x0, y0, cw, ch, 5);
				c2d.fillStyle = cardBg;
				c2d.fill();
				if (isSel) {
					c2d.fillStyle = tokens.accentSubtle;
					c2d.fill();
				}
				c2d.shadowBlur = 0;
				if (isDown) c2d.setLineDash([4, 3]);
				c2d.lineWidth = (isSel || isHov) ? 2 : 1.3;
				c2d.strokeStyle = (isSel || isHov) ? tokens.accent : pAccent;
				c2d.stroke();
				c2d.setLineDash([]);

				c2d.beginPath();
				c2d.arc(x0 + 9, y0 + 9, 2.8, 0, Math.PI * 2);
				c2d.fillStyle = isDown ? pal.nodata : (hasErr ? pal.danger : (isIcmpFiltered ? pal.warning : pal.success));
				c2d.fill();

				var badgeSpace = hasErr ? 26 : (isIcmpFiltered ? 38 : 20);
				c2d.font = '700 9.5px ' + fontMono;
				c2d.fillStyle = isDown ? subFill : labelFill;
				c2d.textAlign = 'left';
				c2d.textBaseline = 'top';
				c2d.fillText(utils.fitMiddleText(c2d, String(n.label || ''), Math.max(24, cw - badgeSpace)), x0 + 16, y0 + 3.5);

				c2d.font = '8.5px ' + fontMono;
				c2d.fillStyle = (n.rx_bps + n.tx_bps) > 0 ? pal.rx : subFill;
				var pSub = (n.rx_bps + n.tx_bps) > 0 ? ('↓' + utils.fmtBitsSpeed(n.rx_bps) + ' ↑' + utils.fmtBitsSpeed(n.tx_bps)) : String(n.sub || '');
				c2d.fillText(utils.fitMiddleText(c2d, pSub, Math.max(24, cw - 14)), x0 + 8, y0 + 15.5);

				if (hasErr) {
					c2d.fillStyle = pal.danger;
					c2d.font = 'bold 9.5px ' + fontSans;
					c2d.textAlign = 'right';
					c2d.fillText('⚠', x0 + cw - 4, y0 + 3);
				} else if (isIcmpFiltered) {
					c2d.fillStyle = pal.warning;
					c2d.font = '700 7.5px ' + fontMono;
					c2d.textAlign = 'right';
					c2d.fillText('ICMP', x0 + cw - 4, y0 + 4);
				}
				c2d.restore();
				return;
			}

			// Standard Card Renderer (DOWN links/nodes are grey dashed, NEVER red!)
			var accent = pal.rx;
			if (isDown) accent = pal.nodata;
			else if (hasErr) accent = pal.danger;
			else if (isIcmpFiltered || n.subnetAnomaly) accent = pal.warning;
			else if (n.kind === 'proxy') accent = pal.rtt;
			else if (n.kind === 'vpn' || n.kind === 'vpn_cloud' || n.kind === 'vpn_peer_remote' || n.kind === 'vpn_server') accent = pal.violet;
			else if (n.kind === 'wifi_ap') accent = pal.rtt;
			else if (n.kind === 'router') accent = pal.info;
			else if (n.kind === 'lan_port' || n.kind === 'bridge' || n.kind === 'client') accent = pal.success;
			else if (n.kind === 'domain' || n.kind === 'local_svc') accent = pal.cached;
			else if (n.kind === 'client_agg' || n.kind === 'dest_agg') accent = pal.nodata;

			c2d.save();
			if (!nodeRelated) c2d.globalAlpha = 0.19;
			else if (isDown) c2d.globalAlpha = 0.82;
			if (isSel || isHov) {
				c2d.shadowColor = utils.colorWithAlpha(tokens.accent, dark ? 0.45 : 0.22);
				c2d.shadowBlur = 10;
			}
			roundRectPath(c2d, x0, y0, cw, ch, 5);
			c2d.fillStyle = cardBg;
			c2d.fill();
			if (isSel) {
				c2d.fillStyle = tokens.accentSubtle;
				c2d.fill();
			}
			c2d.shadowBlur = 0;

			if (isDown) c2d.setLineDash([4, 3]);
			c2d.lineWidth = (isSel || isHov) ? 2.2 : 1.25;
			c2d.strokeStyle = (isSel || isHov) ? tokens.accent : (isDown ? pal.nodata : (hasErr ? pal.danger : ((n.dohSuspect || n.subnetAnomaly || isIcmpFiltered) ? pal.warning : tokens.borderDefault)));
			c2d.stroke();
			c2d.setLineDash([]);

			// Left accent status strip
			c2d.fillStyle = accent;
			roundRectPath(c2d, x0, y0, 4, ch, 2);
			c2d.fill();

			// Health LED (grey when DOWN/idle, never red when DOWN!)
			c2d.beginPath();
			c2d.arc(x0 + cw - 9, y0 + 9, 3.2, 0, Math.PI * 2);
			c2d.fillStyle = isDown ? pal.nodata : (hasErr ? pal.danger : (hasWarn ? pal.warning : ((n.rx_bps + n.tx_bps) > 0 ? pal.success : pal.nodata)));
			c2d.fill();

			var rightBadgeOffset = 18;
			if (n.subnetAnomaly) {
				c2d.fillStyle = utils.colorWithAlpha(pal.warning, dark ? 0.20 : 0.28);
				roundRectPath(c2d, x0 + cw - rightBadgeOffset - 28, y0 + 3, 28, 12, 2);
				c2d.fill();
				c2d.strokeStyle = pal.warning;
				c2d.lineWidth = 0.8;
				c2d.stroke();
				c2d.fillStyle = pal.warning;
				c2d.font = '700 7.5px ' + fontMono;
				c2d.textAlign = 'center';
				c2d.textBaseline = 'middle';
				c2d.fillText('⚠ IP', x0 + cw - rightBadgeOffset - 14, y0 + 9.5);
				rightBadgeOffset += 31;
			} else if (hasErr && n.kind !== 'gateway') {
				c2d.fillStyle = utils.colorWithAlpha(pal.danger, dark ? 0.22 : 0.14);
				roundRectPath(c2d, x0 + cw - rightBadgeOffset - 28, y0 + 3, 28, 12, 2);
				c2d.fill();
				c2d.strokeStyle = pal.danger;
				c2d.lineWidth = 0.8;
				c2d.stroke();
				c2d.fillStyle = pal.danger;
				c2d.font = '700 7.5px ' + fontMono;
				c2d.textAlign = 'center';
				c2d.textBaseline = 'middle';
				c2d.fillText('⚠Err', x0 + cw - rightBadgeOffset - 14, y0 + 9.5);
				rightBadgeOffset += 31;
			}
			if (n.dohSuspect) {
				c2d.fillStyle = utils.colorWithAlpha(pal.warning, dark ? 0.20 : 0.26);
				roundRectPath(c2d, x0 + cw - rightBadgeOffset - 24, y0 + 3, 24, 12, 2);
				c2d.fill();
				c2d.strokeStyle = pal.warning;
				c2d.lineWidth = 0.8;
				c2d.stroke();
				c2d.fillStyle = pal.warning;
				c2d.font = '700 8px ' + fontMono;
				c2d.textAlign = 'center';
				c2d.textBaseline = 'middle';
				c2d.fillText('DoH', x0 + cw - rightBadgeOffset - 12, y0 + 9.5);
				rightBadgeOffset += 27;
			}
			if (n.wgBadge) {
				c2d.font = '700 7.5px ' + fontMono;
				var wgW = Math.min(44, c2d.measureText(n.wgBadge).width + 6);
				var wgX = x0 + cw - rightBadgeOffset - wgW - 2;
				c2d.fillStyle = utils.colorWithAlpha(pal.violet, dark ? 0.20 : 0.12);
				roundRectPath(c2d, wgX, y0 + 3, wgW, 12, 2);
				c2d.fill();
				c2d.strokeStyle = pal.violet;
				c2d.lineWidth = 0.7;
				c2d.stroke();
				c2d.fillStyle = pal.violet;
				c2d.textAlign = 'center';
				c2d.textBaseline = 'middle';
				c2d.fillText(n.wgBadge, wgX + wgW / 2, y0 + 9.5);
				rightBadgeOffset += wgW + 4;
			}

			// Glyph icon
			drawCardGlyph(c2d, n.kind, x0 + 18, y0 + ch / 2, accent);

			// Label + Normalized Speed + Health sub (middle-truncated cleanly)
			var tx = x0 + 32;
			var maxTextW = Math.max(40, cw - 36 - rightBadgeOffset);
			c2d.textAlign = 'left';
			c2d.textBaseline = 'top';
			c2d.font = '600 11px ' + fontSans;
			c2d.fillStyle = isDown ? subFill : labelFill;
			c2d.fillText(utils.fitMiddleText(c2d, String(n.label || ''), maxTextW), tx, y0 + 6);

			var dispRx = n.isLanSide ? (n.tx_bps || 0) : (n.rx_bps || 0);
			var dispTx = n.isLanSide ? (n.rx_bps || 0) : (n.tx_bps || 0);
			c2d.font = '10px ' + fontMono;
			c2d.fillStyle = (dispRx + dispTx) > 0 ? pal.rx : subFill;
			var infoLine = (dispRx + dispTx) > 0
				? ('↓' + utils.fmtBitsSpeed(dispRx) + ' ↑' + utils.fmtBitsSpeed(dispTx))
				: String(n.sub || '');
			c2d.fillText(utils.fitMiddleText(c2d, infoLine, cw - 38), tx, y0 + 21);

			if (n.healthSub && ch >= 50 && ((dispRx + dispTx) > 0 || n.healthSub !== n.sub)) {
				c2d.font = '9.5px ' + fontMono;
				c2d.fillStyle = n.healthStatus === 'err' ? pal.danger : ((n.healthStatus === 'warn' || n.healthStatus === 'icmp_filtered') ? pal.warning : subFill);
				c2d.fillText(utils.fitMiddleText(c2d, String(n.healthSub), cw - 38), tx, y0 + 35);
			}

			c2d.restore();
		});

		c2d.restore();

		if (ctx.state.topoMode === 'graph' && graphCtrl.flowsFilteredInfo && (graphCtrl.flowsFilteredInfo.hiddenMgmtCount > 0 || graphCtrl.flowsFilteredInfo.hiddenUnderlayCount > 0)) {
			c2d.save();
			c2d.font = '13px ' + fontSans;
			c2d.fillStyle = subFill;
			c2d.textAlign = 'center';
			c2d.textBaseline = 'middle';
			var partsMsg = [];
			if (graphCtrl.flowsFilteredInfo.hiddenMgmtCount > 0)
				partsMsg.push(graphCtrl.flowsFilteredInfo.hiddenMgmtCount + ' служебных HTTP');
			if (graphCtrl.flowsFilteredInfo.hiddenUnderlayCount > 0)
				partsMsg.push(graphCtrl.flowsFilteredInfo.hiddenUnderlayCount + ' инкапсуляций (underlay)');
			c2d.fillText('Скрыто потоков: ' + partsMsg.join(', ') + '.', w / 2, h / 2);
			c2d.restore();
		}

		if (ctx.state.topoAnimMode === 'pulse' && !ctx.state.paused && !isReducedMotion())
			graphCtrl.rafId = requestAnimationFrame(renderGraphFrame);
		else
			graphCtrl.rafId = null;
	}

function scheduleGraphRedraw() {
		if (ctx.state.activeTab !== 'topology' || ctx.state.topoMode === 'sankey' || !graphCtrl.canvas)
			return;
		if (ctx.state.topoAnimMode === 'pulse' && !ctx.state.paused && !isReducedMotion()) {
			if (!graphCtrl.rafId)
				graphCtrl.rafId = requestAnimationFrame(renderGraphFrame);
		} else {
			stopGraphAnim();
			renderGraphFrame(typeof performance !== 'undefined' ? performance.now() : Date.now());
		}
	}

function screenToGraph(mx, my) {
		var canvas = graphCtrl.canvas;
		var w = canvas.clientWidth || 900;
		var h = canvas.clientHeight || 540;
		return {
			x: ((mx - graphCtrl.panX - w / 2) / graphCtrl.zoom) + w / 2,
			y: ((my - graphCtrl.panY - h / 2) / graphCtrl.zoom) + h / 2
		};
	}

function hitTestGraphNode(gx, gy) {
		for (var i = graphCtrl.nodes.length - 1; i >= 0; i--) {
			var n = graphCtrl.nodes[i];
			var hw = (n.w || 140) / 2 + 4;
			var hh = (n.h || 44) / 2 + 4;
			if (gx >= n.x - hw && gx <= n.x + hw && gy >= n.y - hh && gy <= n.y + hh)
				return n;
		}
		return null;
	}

		var api = {
			ingestFlowRateMap: ingestFlowRateMap,
			materializeFlowNodes: materializeFlowNodes,
			materializeFlowEdges: materializeFlowEdges,
			rebuildFlowsGraphData: rebuildFlowsGraphData,
			drawCardGlyph: drawCardGlyph,
			roundRectPath: roundRectPath,
			computeTopoFocusSet: computeTopoFocusSet,
			evalCubicBezier1D: evalCubicBezier1D,
			renderGraphFrame: renderGraphFrame,
			scheduleGraphRedraw: scheduleGraphRedraw,
			screenToGraph: screenToGraph,
			hitTestGraphNode: hitTestGraphNode
		};
		Object.assign(env, api);
		return api;
	}
});
