'use strict';
'require baseclass';
'require observatory.utils as utils';

return baseclass.extend({
	create: function(ctx, env) {
		env = env || (ctx && ctx._topoEnv) || {};
		var graphCtrl = env.graphCtrl || (ctx && ctx.graphCtrl) || { customPos: {}, nodes: [], edges: [], nodeMap: {}, domainBoxes: [], domainBoxRects: {}, ssidBoxes: [] };

		function rebuildGraphData(opts) { if (env.rebuildGraphData) return env.rebuildGraphData(opts); }
		function fitGraphToContent() { if (env.fitGraphToContent) return env.fitGraphToContent(); }
		function syncRouterChassisGeometry(rNode) { if (env.syncRouterChassisGeometry) return env.syncRouterChassisGeometry(rNode); }
		function isReducedMotion() { return env.isReducedMotion ? env.isReducedMotion() : false; }
		function stopGraphAnim() { if (env.stopGraphAnim) return env.stopGraphAnim(); }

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
