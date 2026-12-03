(() => {
  'use strict';

  const KNOWN_THEMES = ['calm-slate', 'nord-mist', 'light', 'warm-paper'];
  const LEGACY_THEME_MAP = {
    dark: 'calm-slate',
    radar: 'calm-slate',
    midnight: 'calm-slate',
    slate: 'calm-slate',
    terminal: 'calm-slate',
    amber: 'calm-slate',
    crimson: 'calm-slate',
    graphite: 'calm-slate',
    emerald: 'nord-mist',
    nord: 'nord-mist',
    'sage-dusk': 'nord-mist',
    warm: 'warm-paper',
    sand: 'warm-paper',
    daylight: 'light',
    'clean-light': 'light'
  };

  function normalizeTheme(t) {
    const id = String(t || '').toLowerCase().trim();
    if (KNOWN_THEMES.includes(id)) return id;
    if (LEGACY_THEME_MAP[id]) return LEGACY_THEME_MAP[id];
    return 'calm-slate';
  }

  function readStoredTheme() {
    try {
      const ui = localStorage.getItem('sm_ui_theme_v1');
      if (ui) return normalizeTheme(ui);
      const v1 = localStorage.getItem('sm_theme_v1');
      if (v1) return normalizeTheme(v1);
      const legacy = localStorage.getItem('sm_theme');
      if (legacy) return normalizeTheme(legacy);
    } catch (_) {}
    return 'calm-slate';
  }

  const KNOWN_FONTS = ['inter', 'system', 'mono'];
  const KNOWN_FONT_SIZES = ['sm', 'md', 'lg', 'xl'];

  function normalizeFont(f) {
    const id = String(f || '').toLowerCase().trim();
    return KNOWN_FONTS.includes(id) ? id : 'inter';
  }

  function normalizeFontSize(sz) {
    const id = String(sz || '').toLowerCase().trim();
    return KNOWN_FONT_SIZES.includes(id) ? id : 'md';
  }

  function readStoredFont() {
    try {
      const v = localStorage.getItem('sm_ui_font_v1');
      if (v) return normalizeFont(v);
    } catch (_) {}
    return 'inter';
  }

  function readStoredFontSize() {
    try {
      const v = localStorage.getItem('sm_ui_font_size_v1');
      if (v) return normalizeFontSize(v);
    } catch (_) {}
    return 'md';
  }

  const STATE = {
    tab: localStorage.getItem('sm_tab') || 'overview',
    theme: readStoredTheme(),
    font: readStoredFont(),
    fontSize: readStoredFontSize(),
    search: '',
    showDsaConduit: false,
    connFilter: 'all',
    session: sessionStorage.getItem('sm_sid') || '',
    wsState: 'connecting',
    wsConnecting: false,
    wsRetryMs: 600,
    ws: null,
    pollMs: 1000,
    schemaVersion: 1,
    fast: null,
    conntrack: null,
    dns: null,
    slow: null,
    perf: null,
    ring: [], // { ts, wanRxBps, wanTxBps, cpu, mem, ct }
    clientPerf: {
      dom: [],
      canvas: [],
      wsGap: []
    },
    lastWsMsgTs: 0,
    lastTabDomRenderTs: 0,
    hoverIdx: -1,
    rafPending: false,
    fullRenderTab: '',
    perfTriggerEl: null,
    triageHtml: ''
  };

  const $ = (id) => document.getElementById(id);

  function esc(v) {
    if (v === null || v === undefined) return '';
    return String(v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  const ICON_ALERT_SVG = '<svg class="lite-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';
  const ICON_CLOSE_SVG = '<svg class="lite-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

  function fmtBps(bytesPerSec) {
    const bits = Math.max(0, Number(bytesPerSec) || 0) * 8;
    if (bits >= 1e9) return (bits / 1e9).toFixed(2) + ' Гбит/с';
    if (bits >= 1e6) return (bits / 1e6).toFixed(2) + ' Мбит/с';
    if (bits >= 1e3) return (bits / 1e3).toFixed(1) + ' Кбит/с';
    return Math.round(bits) + ' бит/с';
  }

  function fmtBytes(b) {
    let v = Math.max(0, Number(b) || 0);
    const units = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];
    let i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return (i === 0 ? Math.round(v) : v.toFixed(i >= 2 ? 2 : 1)) + ' ' + units[i];
  }

  function fmtUptime(sec) {
    let s = Math.max(0, Math.floor(Number(sec) || 0));
    const d = Math.floor(s / 86400); s %= 86400;
    const h = Math.floor(s / 3600); s %= 3600;
    const m = Math.floor(s / 60);
    if (d > 0) return `${d}д ${h}ч ${m}м`;
    if (h > 0) return `${h}ч ${m}м`;
    return `${m}м ${s % 60}с`;
  }

  function pushSample(arr, val, cap = 120) {
    if (!Number.isFinite(val)) return;
    arr.push(val);
    if (arr.length > cap) arr.shift();
  }

  function summarize(arr) {
    if (!arr || !arr.length) return { last: 0, p50: 0, p95: 0, max: 0, n: 0 };
    const s = arr.slice().sort((a, b) => a - b);
    const idx95 = Math.min(s.length - 1, Math.floor(s.length * 0.95));
    return {
      last: arr[arr.length - 1],
      p50: s[Math.floor(s.length / 2)],
      p95: s[idx95],
      max: s[s.length - 1],
      n: s.length
    };
  }

  function toast(msg, ok = true) {
    const box = $('toasts');
    if (!box) return;
    if (!box.hasAttribute('aria-live')) box.setAttribute('aria-live', 'polite');
    const el = document.createElement('div');
    el.className = 'toast ' + (ok ? 'ok' : 'err');
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }

  function applyTheme(t, persist = true) {
    STATE.theme = normalizeTheme(t);
    const mode = (STATE.theme === 'light' || STATE.theme === 'warm-paper') ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', STATE.theme);
    document.documentElement.setAttribute('data-sm-theme', STATE.theme);
    document.documentElement.setAttribute('data-sm-mode', mode);
    if (persist) {
      try {
        localStorage.setItem('sm_ui_theme_v1', STATE.theme);
        localStorage.setItem('sm_theme_v1', STATE.theme);
        localStorage.setItem('sm_theme', STATE.theme);
      } catch (_) {}
    }
    const sel = $('theme-select');
    if (sel && sel.value !== STATE.theme) sel.value = STATE.theme;
  }

  function applyFont(f, persist = false) {
    STATE.font = normalizeFont(f);
    document.documentElement.setAttribute('data-sm-font', STATE.font);
    if (persist) {
      try {
        localStorage.setItem('sm_ui_font_v1', STATE.font);
      } catch (_) {}
    }
  }

  function applyFontSize(sz, persist = false) {
    STATE.fontSize = normalizeFontSize(sz);
    document.documentElement.setAttribute('data-sm-font-size', STATE.fontSize);
    if (persist) {
      try {
        localStorage.setItem('sm_ui_font_size_v1', STATE.fontSize);
      } catch (_) {}
    }
  }

  function colorWithAlpha(color, alpha) {
    const c = String(color || '').trim();
    if (c.startsWith('#')) {
      let hex = c.slice(1);
      if (hex.length === 3) hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
      if (hex.length === 6) {
        const r = parseInt(hex.slice(0, 2), 16);
        const g = parseInt(hex.slice(2, 4), 16);
        const b = parseInt(hex.slice(4, 6), 16);
        if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
          return `rgba(${r},${g},${b},${alpha})`;
        }
      }
    }
    const m = c.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (m) return `rgba(${m[1]},${m[2]},${m[3]},${alpha})`;
    return c || `rgba(109,163,216,${alpha})`;
  }

  function getThemePalette() {
    const cs = getComputedStyle(document.documentElement);
    const read = (name, fallback) => {
      const v = cs.getPropertyValue(name);
      return (v && v.trim()) ? v.trim() : fallback;
    };
    const isLight = STATE.theme === 'light' || STATE.theme === 'warm-paper';
    const rx = read('--rx', '#6da3d8');
    const tx = read('--tx', '#63b38f');
    const accent = read('--accent', rx);
    const accent2 = read('--accent-2', '#a58cd4');
    const green = read('--green', '#63b38f');
    const amber = read('--amber', '#d6a456');
    const red = read('--red', '#dc7378');
    const textMuted = read('--text-muted', isLight ? '#475569' : '#a9b3c4');
    const border = read('--border', isLight ? '#dfe4ec' : '#2b323e');
    const bgHover = read('--bg-hover', isLight ? 'rgba(27,36,50,0.045)' : 'rgba(169,179,196,0.08)');
    return {
      isLight, rx, tx, accent, accent2, green, amber, red, textMuted, border, bgHover,
      rxFill: colorWithAlpha(rx, isLight ? 0.14 : 0.13),
      txFill: colorWithAlpha(tx, isLight ? 0.12 : 0.11),
      greenFill: colorWithAlpha(green, isLight ? 0.13 : 0.12),
      amberFill: colorWithAlpha(amber, isLight ? 0.11 : 0.09),
      accentFill: colorWithAlpha(accent, isLight ? 0.12 : 0.13),
      accent2Fill: colorWithAlpha(accent2, isLight ? 0.13 : 0.14),
      crosshair: colorWithAlpha(textMuted, 0.5)
    };
  }

  function initSessionFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const sid = params.get('session') || params.get('sid');
    if (sid) {
      STATE.session = sid;
      sessionStorage.setItem('sm_sid', sid);
      params.delete('session');
      params.delete('sid');
      const qs = params.toString();
      const cleanUrl = window.location.pathname + (qs ? '?' + qs : '') + window.location.hash;
      window.history.replaceState({}, '', cleanUrl);
    }
    const host = window.location.hostname || '192.168.1.1';
    const proto = window.location.protocol === 'https:' ? 'https:' : 'http:';
    const luciLink = $('luci-fallback-link');
    if (luciLink) {
      luciLink.href = `${proto}//${host}/cgi-bin/luci/admin/status/observatory?classic=1`;
    }
    const luciPill = $('luci-header-pill');
    if (luciPill) {
      luciPill.href = `${proto}//${host}/cgi-bin/luci/admin/status/observatory`;
    }
  }

  async function apiFetch(path, opts = {}) {
    const headers = Object.assign({ 'Accept': 'application/json' }, opts.headers || {});
    if (STATE.session) headers['X-Session-Id'] = STATE.session;
    const resp = await fetch(path, Object.assign({ credentials: 'same-origin', headers }, opts));
    if (resp.status === 401) {
      showLoginModal(true);
      throw new Error('Требуется авторизация OpenWrt');
    }
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || data.ok === false) {
      throw new Error(data.error || data.detail || `HTTP ${resp.status}`);
    }
    return data;
  }

  async function rpcCall(method, params = {}) {
    const res = await apiFetch('/api/rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method, params })
    });
    return res.result || res;
  }

  function showLoginModal(show) {
    const m = $('login-modal');
    if (!m) return;
    m.classList.toggle('hidden', !show);
    if (show) setTimeout(() => $('login-pass')?.focus(), 50);
  }

  function setWsPill(mode, text) {
    STATE.wsState = mode;
    const pill = $('ws-pill');
    const lbl = $('ws-status-text');
    if (pill) {
      pill.classList.remove('live', 'connecting', 'error');
      pill.classList.add(mode);
    }
    if (lbl) lbl.textContent = text;
  }

  function ingestFast(fast, isHello = false) {
    if (!fast || !fast.router) return;
    STATE.fast = fast;
    if (isHello && Array.isArray(fast.ring) && fast.ring.length) {
      STATE.ring = fast.ring.map((s) => ({
        ts: s.ts_ms || Date.now(),
        wanRxBps: s.wan_rx_bps || 0,
        wanTxBps: s.wan_tx_bps || 0,
        cpu: s.cpu_pct || 0,
        mem: s.mem_used_pct || 0,
        ct: s.conntrack_count || 0
      }));
    } else {
      STATE.ring.push({
        ts: fast.timestamp_ms || Date.now(),
        wanRxBps: fast.wan_rx_bps || 0,
        wanTxBps: fast.wan_tx_bps || 0,
        cpu: fast.router.cpu_pct || 0,
        mem: fast.router.mem_used_pct || 0,
        ct: fast.router.conntrack_count || 0
      });
      if (STATE.ring.length > 180) STATE.ring.shift();
    }
  }

  function handleServerMessage(raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch (_) { return; }
    const now = performance.now();
    if (STATE.lastWsMsgTs > 0 && msg.type === 'fast') {
      pushSample(STATE.clientPerf.wsGap, now - STATE.lastWsMsgTs, 100);
    }
    if (msg.type === 'fast' || msg.type === 'hello') {
      STATE.lastWsMsgTs = now;
    }

    if (msg.schema_version != null) {
      STATE.schemaVersion = msg.schema_version;
    }

    if (msg.type === 'hello') {
      if (msg.poll_ms) {
        STATE.pollMs = msg.poll_ms;
        const sel = $('poll-select');
        if (sel) sel.value = String(msg.poll_ms);
      }
      if (msg.fast) ingestFast(msg.fast, true);
      if (msg.conntrack) STATE.conntrack = msg.conntrack;
      if (msg.dns) STATE.dns = msg.dns;
      if (msg.slow) STATE.slow = msg.slow;
      if (msg.perf) STATE.perf = msg.perf;
      STATE.lastTabDomRenderTs = 0;
      setWsPill('live', `LIVE WS • ${STATE.pollMs}мс`);
    } else if (msg.type === 'fast') {
      if (msg.data) ingestFast(msg.data, false);
      if (msg.perf) STATE.perf = msg.perf;
      setWsPill('live', `LIVE WS • ${STATE.pollMs}мс`);
    } else if (msg.type === 'conntrack') {
      STATE.conntrack = msg.data;
    } else if (msg.type === 'dns') {
      STATE.dns = msg.data;
    } else if (msg.type === 'slow') {
      STATE.slow = msg.data;
    } else if (msg.type === 'alerts') {
      const list = Array.isArray(msg.alerts) ? msg.alerts : [];
      if (list.length > 0) {
        const latest = list[0];
        if (latest && latest.title && !latest.acked) {
          toast(`${latest.title}${latest.detail ? ': ' + latest.detail : ''}`, latest.severity !== 'critical');
        }
      }
    }
    scheduleRender();
  }

  async function requestWsTicket(timeoutMs = 1500) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const headers = { 'Accept': 'application/json' };
      if (STATE.session) headers['X-Session-Id'] = STATE.session;
      const resp = await fetch('/api/ws-ticket', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        signal: ctrl ? ctrl.signal : undefined
      });
      if (!resp.ok) return '';
      const data = await resp.json().catch(() => ({}));
      return (data && data.ok && data.ticket) ? String(data.ticket) : '';
    } catch (_) {
      return '';
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function connectWs() {
    if (STATE.wsConnecting) return;
    if (STATE.ws && (STATE.ws.readyState === WebSocket.OPEN || STATE.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    STATE.wsConnecting = true;
    setWsPill('connecting', 'Подключение WS…');
    try {
      const ticket = await requestWsTicket(1500);
      if (STATE.ws && (STATE.ws.readyState === WebSocket.OPEN || STATE.ws.readyState === WebSocket.CONNECTING)) {
        return;
      }
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const q = ticket
        ? `?ticket=${encodeURIComponent(ticket)}`
        : (STATE.session ? `?session=${encodeURIComponent(STATE.session)}` : '');
      const url = `${proto}//${window.location.host}/ws${q}`;

      const ws = new WebSocket(url);
      STATE.ws = ws;
      ws.onopen = () => {
        STATE.wsRetryMs = 600;
        setWsPill('live', `LIVE WS • ${STATE.pollMs}мс`);
      };
      ws.onmessage = (ev) => handleServerMessage(ev.data);
      ws.onerror = () => setWsPill('error', 'Ошибка WS');
      ws.onclose = () => {
        STATE.ws = null;
        setWsPill('error', 'Переподключение…');
        // Check if we need login
        fetch('/api/perf', {
          credentials: 'same-origin',
          headers: STATE.session ? { 'X-Session-Id': STATE.session } : {}
        }).then((r) => {
          if (r.status === 401) showLoginModal(true);
        }).catch(() => {});

        const wait = STATE.wsRetryMs;
        STATE.wsRetryMs = Math.min(4000, Math.round(STATE.wsRetryMs * 1.5));
        setTimeout(connectWs, wait);
      };
    } finally {
      STATE.wsConnecting = false;
    }
  }

  async function fetchInitialSnapshot() {
    try {
      const snap = await apiFetch('/api/snapshot');
      if (snap.schema_version != null) STATE.schemaVersion = snap.schema_version;
      if (snap.poll_ms) {
        STATE.pollMs = snap.poll_ms;
        const sel = $('poll-select');
        if (sel) sel.value = String(snap.poll_ms);
      }
      if (snap.fast) ingestFast(snap.fast, true);
      if (snap.conntrack) STATE.conntrack = snap.conntrack;
      if (snap.dns) STATE.dns = snap.dns;
      if (snap.slow) STATE.slow = snap.slow;
      if (snap.perf) STATE.perf = snap.perf;
      STATE.lastTabDomRenderTs = 0;
      scheduleRender();
      connectWs();
    } catch (_) {
      // Login modal may have opened on 401
    }
  }

  function scheduleRender() {
    if (STATE.rafPending) return;
    STATE.rafPending = true;
    requestAnimationFrame(() => {
      STATE.rafPending = false;
      renderAll();
    });
  }

  function updateChrome() {
    const r = STATE.fast?.router;
    if (r) {
      const bm = $('brand-model');
      if (bm) bm.textContent = r.model || r.hostname || 'OpenWrt';
      $('side-uptime').textContent = fmtUptime(r.uptime);
      $('side-load').textContent = r.load || '—';
      $('side-ct').textContent = `${r.conntrack_count || 0} / ${r.conntrack_max || 0}`;
    }
    const ifaces = STATE.fast?.interfaces || [];
    const visibleIfaces = STATE.showDsaConduit ? ifaces : ifaces.filter((x) => !x.is_dsa_conduit);
    $('badge-ifaces').textContent = String(visibleIfaces.length);
    $('badge-clients').textContent = String((STATE.conntrack?.clients || []).filter((c) => c.online).length);
    $('badge-conns').textContent = String(STATE.conntrack?.summary?.total_flows || 0);
    $('badge-dns').textContent = String(STATE.dns?.total_queries || 0);

    const pf = STATE.perf;
    if (pf) {
      const fMs = pf.fast?.p50_ms ?? 0;
      const cMs = pf.conntrack?.p50_ms ?? 0;
      $('perf-pill-text').textContent = `Fast ${fMs.toFixed(1)}ms • CT ${cMs.toFixed(1)}ms`;
    }

    // Warnings banner (Offload / nf_conntrack_acct)
    const banner = $('warnings-banner');
    if (banner) {
      const warns = [];
      const sum = STATE.conntrack?.summary;
      if (r?.flow_offloading || (sum && sum.offloaded_flows > 0)) {
        const hw = r?.flow_offloading_hw ? 'HW + SW' : 'SW';
        warns.push(`Flow Offloading (${hw}) активен: часть потоков (${sum?.offloaded_flows || 0}) обходит учёт байтов conntrack.`);
      }
      if (r && r.nf_conntrack_acct === 0) {
        warns.push('nf_conntrack_acct=0: счётчики байтов по потокам и клиентам отключены в ядре.');
      }
      if (warns.length) {
        banner.innerHTML = warns.map((w) => `<span class="lite-inline-icon">${ICON_ALERT_SVG}<span>${esc(w)}</span></span>`).join('');
        banner.classList.remove('hidden');
      } else {
        banner.classList.add('hidden');
      }
    }
  }

  function drawLineChart(canvasId, seriesList, yFormatter, isPercent = false) {
    const t0 = performance.now();
    const canvas = $(canvasId);
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 20) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(rect.width * dpr);
    const h = Math.round(rect.height * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.scale(dpr, dpr);
    const cw = rect.width;
    const ch = rect.height;
    ctx.clearRect(0, 0, cw, ch);

    const ring = STATE.ring;
    const n = ring.length;

    let maxY = isPercent ? 100 : 1024;
    if (!isPercent && n > 0) {
      for (let i = 0; i < n; i++) {
        for (const s of seriesList) {
          const val = s.get(ring[i]);
          if (val > maxY) maxY = val;
        }
      }
      maxY *= 1.15;
    }

    const pal = getThemePalette();
    const gridCol = pal.border;
    const textCol = pal.textMuted;

    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    let maxLabelW = 0;
    for (let g = 0; g <= 4; g++) {
      const lblW = ctx.measureText(yFormatter(maxY * (1 - g / 4))).width;
      if (lblW > maxLabelW) maxLabelW = lblW;
    }
    const padL = Math.max(76, Math.ceil(maxLabelW) + 12);
    const padR = 12, padT = 10, padB = 22;
    const pw = Math.max(10, cw - padL - padR);
    const ph = Math.max(10, ch - padT - padB);
    canvas._padL = padL;

    ctx.fillStyle = textCol;
    ctx.strokeStyle = gridCol;
    ctx.lineWidth = 1;

    for (let g = 0; g <= 4; g++) {
      const y = padT + (ph * g) / 4;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(cw - padR, y);
      ctx.stroke();
      const val = maxY * (1 - g / 4);
      ctx.textAlign = 'right';
      ctx.fillText(yFormatter(val), padL - 6, y + 3.5);
    }

    if (n >= 2) {
      const xAt = (idx) => padL + (pw * idx) / (n - 1);
      const yAt = (val) => padT + ph - (Math.min(maxY, Math.max(0, val)) / maxY) * ph;

      for (const s of seriesList) {
        ctx.beginPath();
        for (let i = 0; i < n; i++) {
          const x = xAt(i);
          const y = yAt(s.get(ring[i]));
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = s.color;
        ctx.lineWidth = 2;
        ctx.stroke();

        // Subtle fill
        ctx.lineTo(xAt(n - 1), padT + ph);
        ctx.lineTo(xAt(0), padT + ph);
        ctx.closePath();
        ctx.fillStyle = s.fill;
        ctx.fill();
      }

      // Hover crosshair
      if (STATE.hoverIdx >= 0 && STATE.hoverIdx < n) {
        const idx = STATE.hoverIdx;
        const hx = xAt(idx);
        ctx.beginPath();
        ctx.moveTo(hx, padT);
        ctx.lineTo(hx, padT + ph);
        ctx.strokeStyle = pal.crosshair;
        ctx.setLineDash([4, 4]);
        ctx.stroke();
        ctx.setLineDash([]);

        const pt = ring[idx];
        const tsStr = new Date(pt.ts).toLocaleTimeString();
        const tip = `${tsStr}  ` + seriesList.map((s) => `${s.label}: ${yFormatter(s.get(pt))}`).join('  |  ');
        ctx.textAlign = 'left';
        ctx.fillStyle = textCol;
        ctx.fillText(tip, padL, ch - 5);
      } else {
        const firstT = new Date(ring[0].ts).toLocaleTimeString();
        const lastT = new Date(ring[n - 1].ts).toLocaleTimeString();
        ctx.textAlign = 'left';
        ctx.fillText(firstT, padL, ch - 5);
        ctx.textAlign = 'right';
        ctx.fillText(lastT, cw - padR, ch - 5);
      }
    }

    ctx.restore();
    pushSample(STATE.clientPerf.canvas, performance.now() - t0, 120);
  }

  function bindChartHover(canvasId) {
    const c = $(canvasId);
    if (!c || c._hoverBound) return;
    c._hoverBound = true;
    c.addEventListener('mousemove', (ev) => {
      const rect = c.getBoundingClientRect();
      const padL = c._padL || 76, padR = 12;
      const pw = Math.max(10, rect.width - padL - padR);
      const x = ev.clientX - rect.left - padL;
      const n = STATE.ring.length;
      if (x < 0 || x > pw || n < 2) {
        STATE.hoverIdx = -1;
      } else {
        STATE.hoverIdx = Math.round((x / pw) * (n - 1));
      }
      renderOverviewCharts();
    });
    c.addEventListener('mouseleave', () => {
      STATE.hoverIdx = -1;
      renderOverviewCharts();
    });
  }

  function renderOverviewCharts() {
    const pal = getThemePalette();
    drawLineChart('chart-wan', [
      { label: 'RX', color: pal.rx, fill: pal.rxFill, get: (p) => p.wanRxBps },
      { label: 'TX', color: pal.tx, fill: pal.txFill, get: (p) => p.wanTxBps }
    ], (v) => fmtBps(v), false);
    drawLineChart('chart-sys', [
      { label: 'CPU', color: pal.green, fill: pal.greenFill, get: (p) => p.cpu },
      { label: 'RAM', color: pal.amber, fill: pal.amberFill, get: (p) => p.mem }
    ], (v) => Math.round(v) + '%', true);
    bindChartHover('chart-wan');
    bindChartHover('chart-sys');
  }

  function matchSearch(...fields) {
    if (!STATE.search) return true;
    const q = STATE.search;
    for (const f of fields) {
      if (f && String(f).toLowerCase().includes(q)) return true;
    }
    return false;
  }

  function qualityTag(q) {
    if (q === 'clash_api') return '<span class="tag tag-purple">Clash API</span>';
    if (q === 'estimate') return '<span class="tag tag-amber">Оценка</span>';
    return '<span class="tag tag-blue">Conntrack</span>';
  }

  function renderOverviewTab(root) {
    const f = STATE.fast || {};
    const r = f.router || {};
    const sum = STATE.conntrack?.summary || {};
    const clients = (STATE.conntrack?.clients || []).filter((c) => c.online).slice(0, 8);
    const ifaces = (f.interfaces || []).filter((x) => !x.is_dsa_conduit).slice(0, 6);

    if (STATE.fullRenderTab !== 'overview') {
      root.innerHTML = `
        <div class="kpi-grid">
          <div class="card kpi-card">
            <div class="kpi-label"><span>WAN интерфейс</span><span id="ov-wan-if" class="tag tag-blue"></span></div>
            <div id="ov-wan-val" class="kpi-val mono">—</div>
            <div id="ov-wan-sub" class="kpi-sub">источник: счётчики /proc/net/dev</div>
          </div>
          <div class="card kpi-card">
            <div class="kpi-label"><span>Трафик клиентов (транзит)</span><span class="tag tag-green">Conntrack</span></div>
            <div id="ov-ct-val" class="kpi-val mono">—</div>
            <div id="ov-ct-sub" class="kpi-sub">без управления и локальных сервисов</div>
          </div>
          <div class="card kpi-card">
            <div class="kpi-label"><span>Туннели и сервис роутера</span><span class="tag tag-purple">Underlay/VPN</span></div>
            <div id="ov-svc-val" class="kpi-val mono">—</div>
            <div id="ov-svc-sub" class="kpi-sub">отдельно от клиентского транзита</div>
          </div>
          <div class="card kpi-card">
            <div class="kpi-label"><span>CPU / RAM / Потоки</span><span id="ov-ct-cnt" class="tag"></span></div>
            <div id="ov-sys-val" class="kpi-val mono">—</div>
            <div id="ov-sys-sub" class="kpi-sub"></div>
          </div>
        </div>

        <div class="two-col">
          <div class="card">
            <div class="card-head">
              <div>
                <div class="card-title">WAN пропускная способность <span id="ov-chart-wan-src" class="tag tag-blue"></span></div>
                <div class="card-sub">Один явный источник — счётчик WAN-интерфейса (без суммирования LAN+WAN)</div>
              </div>
              <div class="chart-legend">
                <span><span class="legend-dot" style="background:var(--rx)"></span>RX</span>
                <span><span class="legend-dot" style="background:var(--tx)"></span>TX</span>
              </div>
            </div>
            <div class="chart-wrap"><canvas id="chart-wan"></canvas></div>
          </div>
          <div class="card">
            <div class="card-head">
              <div>
                <div class="card-title">Нагрузка роутера (CPU и RAM)</div>
                <div class="card-sub">Быстрый поток procfs</div>
              </div>
              <div class="chart-legend">
                <span><span class="legend-dot" style="background:var(--green)"></span>CPU %</span>
                <span><span class="legend-dot" style="background:var(--amber)"></span>RAM %</span>
              </div>
            </div>
            <div class="chart-wrap"><canvas id="chart-sys"></canvas></div>
          </div>
        </div>

        <div class="two-col">
          <div class="card">
            <div class="card-head">
              <div class="card-title">Топ клиентов онлайн</div>
              <button class="btn btn-ghost btn-sm" data-goto="clients">Все →</button>
            </div>
            <div class="table-wrap"><table><thead><tr><th>Клиент</th><th>Down</th><th>Up</th><th>Точность</th></tr></thead><tbody id="ov-clients-body"></tbody></table></div>
          </div>
          <div class="card">
            <div class="card-head">
              <div class="card-title">Активные интерфейсы</div>
              <button class="btn btn-ghost btn-sm" data-goto="interfaces">Все →</button>
            </div>
            <div class="table-wrap"><table><thead><tr><th>Интерфейс</th><th>Роль</th><th>RX</th><th>TX</th></tr></thead><tbody id="ov-ifaces-body"></tbody></table></div>
          </div>
        </div>`;
      STATE.fullRenderTab = 'overview';
    }

    $('ov-wan-if').textContent = f.wan_iface || 'wan';
    $('ov-chart-wan-src').textContent = f.wan_iface || 'WAN';
    $('ov-wan-val').innerHTML = `↓ ${esc(fmtBps(f.wan_rx_bps))} <span class="muted" style="font-size:var(--text-md)">↑ ${esc(fmtBps(f.wan_tx_bps))}</span>`;
    $('ov-ct-val').innerHTML = `↓ ${esc(fmtBps(sum.wan_transit_rx_bps))} <span class="muted" style="font-size:var(--text-md)">↑ ${esc(fmtBps(sum.wan_transit_tx_bps))}</span>`;
    $('ov-ct-sub').textContent = `Всего за сессию: ↓ ${fmtBytes(sum.wan_transit_rx_bytes)} / ↑ ${fmtBytes(sum.wan_transit_tx_bytes)}`;
    $('ov-svc-val').innerHTML = `↓ ${esc(fmtBps(sum.service_tunnel_rx_bps || f.service_rx_bps))} <span class="muted" style="font-size:var(--text-md)">↑ ${esc(fmtBps(sum.service_tunnel_tx_bps || f.service_tx_bps))}</span>`;
    $('ov-ct-cnt').textContent = `${r.conntrack_count || 0} потоков`;
    $('ov-sys-val').textContent = `CPU ${(r.cpu_pct || 0).toFixed(1)}% • RAM ${(r.mem_used_pct || 0).toFixed(1)}%`;
    const rClash = STATE.slow?.ubus_snapshot?.router?.clash_status || {};
    const pStatus = STATE.slow?.proxy?.status || {};
    const topoProxy = STATE.slow?.ubus_snapshot?.topology?.proxy || {};
    const clashReachable = !!(rClash.reachable || pStatus.reachable || sum.clash_connected);
    const hasTruba = isTrubaProxyDetected();
    const engineName = rClash.engine || pStatus.engine || topoProxy.engine || rClash.name || topoProxy.name || '';
    const proxyLabel = hasTruba
      ? (engineName && !String(engineName).toLowerCase().includes('truba') ? `truba-proxy (${engineName})` : 'truba-proxy')
      : (engineName || 'Clash');
    const proxyStateTxt = !isClashMonitoringEnabled()
      ? 'мониторинг выкл.'
      : (clashReachable ? 'подключён' : 'не обнаружен');
    $('ov-sys-sub').textContent = `${r.hostname || 'OpenWrt'} • ${proxyLabel} ${proxyStateTxt} • Offload ${sum.offloaded_flows || 0}`;

    $('ov-clients-body').innerHTML = clients.length ? clients.map((c) => `
      <tr>
        <td><strong>${esc(c.name)}</strong><div class="muted mono" style="font-size:var(--text-xs)">${esc(c.ip)}</div></td>
        <td class="mono">${esc(fmtBps(c.down_bps))}</td>
        <td class="mono">${esc(fmtBps(c.up_bps))}</td>
        <td>${qualityTag(c.attr_quality)}</td>
      </tr>`).join('') : '<tr><td colspan="4" class="muted">Нет активных клиентов</td></tr>';

    $('ov-ifaces-body').innerHTML = ifaces.length ? ifaces.map((i) => `
      <tr>
        <td><strong>${esc(i.name)}</strong> <span class="tag ${i.state === 'up' ? 'tag-green' : ''}">${esc(i.state)}</span></td>
        <td><span class="tag">${esc(i.role)}</span></td>
        <td class="mono">${esc(fmtBps(i.rx_bps))}</td>
        <td class="mono">${esc(fmtBps(i.tx_bps))}</td>
      </tr>`).join('') : '<tr><td colspan="4" class="muted">Ожидание данных…</td></tr>';

    renderOverviewCharts();
  }

  function renderInterfacesTab(root) {
    const all = STATE.fast?.interfaces || [];
    const list = all.filter((i) => (STATE.showDsaConduit || !i.is_dsa_conduit) && matchSearch(i.name, i.role, i.mac, i.master));
    STATE.fullRenderTab = 'interfaces';
    root.innerHTML = `
      <div class="card">
        <div class="card-head">
          <div>
            <div class="card-title">Сетевые интерфейсы (/proc/net/dev)</div>
            <div class="card-sub">Скорости по счётчикам ядра. По умолчанию DSA conduit скрыт.</div>
          </div>
          <label class="check-field">
            <input type="checkbox" id="chk-dsa" ${STATE.showDsaConduit ? 'checked' : ''} />
            <span>Показывать DSA conduit</span>
          </label>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr>
              <th>Интерфейс</th><th>Статус / Роль</th><th>RX скорость</th><th>TX скорость</th>
              <th>PPS (RX/TX)</th><th>Всего RX / TX</th><th>Ошибки / Дропы</th>
            </tr></thead>
            <tbody>
              ${list.map((i) => `
                <tr>
                  <td><strong>${esc(i.name)}</strong>${i.is_default_gw ? ' <span class="tag tag-blue">GW</span>' : ''}<div class="muted mono" style="font-size:var(--text-xs)">${esc(i.mac || i.master || '')}</div></td>
                  <td><span class="tag ${i.state === 'up' ? 'tag-green' : ''}">${esc(i.state)}</span> <span class="tag">${esc(i.role)}</span></td>
                  <td class="mono">${esc(fmtBps(i.rx_bps))}</td>
                  <td class="mono">${esc(fmtBps(i.tx_bps))}</td>
                  <td class="mono">${Math.round(i.rx_pps || 0)} / ${Math.round(i.tx_pps || 0)}</td>
                  <td class="mono">${esc(fmtBytes(i.rx_bytes))} / ${esc(fmtBytes(i.tx_bytes))}</td>
                  <td class="mono ${(i.err_delta || i.drop_delta) ? 'tag-red' : ''}">${i.rx_errors + i.tx_errors} err / ${i.rx_drops + i.tx_drops} drop</td>
                </tr>`).join('') || '<tr><td colspan="7" class="muted">Нет совпадений</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>`;
  }

  function renderClientsTab(root) {
    const clients = (STATE.conntrack?.clients || []).filter((c) =>
      matchSearch(c.name, c.ip, c.mac, (c.top_domains || []).join(' ')));
    STATE.fullRenderTab = 'clients';
    root.innerHTML = `
      <div class="card">
        <div class="card-head">
          <div>
            <div class="card-title">Клиенты сети (${clients.length})</div>
            <div class="card-sub">Агрегация по conntrack, ARP и DHCP leases</div>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr>
              <th>Устройство</th><th>IP / MAC</th><th>Статус</th><th>Потоки</th>
              <th>Down / Up</th><th>Трафик (Down / Up)</th><th>Атрибуция</th><th>Домены</th>
            </tr></thead>
            <tbody>
              ${clients.map((c) => `
                <tr>
                  <td><strong>${esc(c.name)}</strong>${c.is_router ? ' <span class="tag tag-purple">Router</span>' : ''}</td>
                  <td class="mono"><div>${esc(c.ip)}</div><div class="muted" style="font-size:var(--text-xs)">${esc(c.mac || '—')}</div></td>
                  <td><span class="tag ${c.online ? 'tag-green' : ''}">${c.online ? 'online' : 'offline'}</span></td>
                  <td class="mono">${c.active_flows || 0}</td>
                  <td class="mono">↓ ${esc(fmtBps(c.down_bps))}<br>↑ ${esc(fmtBps(c.up_bps))}</td>
                  <td class="mono">↓ ${esc(fmtBytes(c.down_bytes))}<br>↑ ${esc(fmtBytes(c.up_bytes))}</td>
                  <td>${qualityTag(c.attr_quality)}</td>
                  <td class="wrap muted">${esc((c.top_domains || []).join(', ') || '—')}</td>
                </tr>`).join('') || '<tr><td colspan="8" class="muted">Нет клиентов</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>`;
  }

  function renderConnectionsTab(root) {
    const all = STATE.conntrack?.connections || [];
    const list = all.filter((f) => {
      if (STATE.connFilter === 'transit' && (f.is_management || f.is_local_service || f.is_underlay)) return false;
      if (STATE.connFilter === 'clash' && !f.is_clash_proxied) return false;
      if (STATE.connFilter === 'dns' && !(f.remote_port === 53 || f.is_ext_dns53 || f.is_dot_doh)) return false;
      if (STATE.connFilter === 'offload' && !f.offloaded) return false;
      return matchSearch(f.client_name, f.client_ip, f.remote_ip, f.domain, f.service, f.clash_chain, f.clash_rule, f.proto, f.remote_port);
    });

    STATE.fullRenderTab = 'connections';
    const chips = [
      ['all', 'Все'],
      ['transit', 'WAN транзит'],
      ['clash', 'Clash / Прокси'],
      ['dns', 'DNS / DoH'],
      ['offload', 'Offloaded']
    ];
    root.innerHTML = `
      <div class="card">
        <div class="card-head">
          <div>
            <div class="card-title">Активные потоки conntrack (топ ${all.length} из ${STATE.conntrack?.summary?.total_flows || 0})</div>
            <div class="card-sub">Мгновенная обработка на C++ в обход rpcd</div>
          </div>
          <div class="chip-row">
            ${chips.map(([k, l]) => `<button class="chip ${STATE.connFilter === k ? 'active' : ''}" data-cfilter="${k}">${l}</button>`).join('')}
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr>
              <th>Клиент</th><th>Назначение / Домен</th><th>Прото / Состояние</th>
              <th>Скорость ↓ / ↑</th><th>Объём ↓ / ↑</th><th>Источник / Прокси</th><th></th>
            </tr></thead>
            <tbody>
              ${list.map((f) => `
                <tr>
                  <td><strong>${esc(f.client_name || f.client_ip)}</strong><div class="muted mono" style="font-size:var(--text-xs)">${esc(f.orig_src)}:${f.orig_sport}</div></td>
                  <td class="wrap">
                    <strong>${esc(f.domain || f.remote_ip)}</strong>:${f.remote_port}
                    ${f.service ? `<span class="tag">${esc(f.service)}</span>` : ''}
                    ${f.is_ext_dns53 ? ' <span class="tag tag-red">Внешн. DNS :53</span>' : ''}
                    ${f.is_dot_doh ? ' <span class="tag tag-amber">Вероятный DoT/DoH</span>' : ''}
                    <div class="muted mono" style="font-size:var(--text-xs)">${esc(f.orig_dst)}:${f.orig_dport}</div>
                  </td>
                  <td>
                    <span class="tag">${esc(f.proto.toUpperCase())}</span>
                    ${f.state ? `<span class="tag">${esc(f.state)}</span>` : ''}
                    ${f.offloaded ? '<span class="tag tag-amber">OFFLOAD</span>' : ''}
                  </td>
                  <td class="mono">↓ ${esc(fmtBps(f.down_bps))}<br>↑ ${esc(fmtBps(f.up_bps))}</td>
                  <td class="mono">↓ ${esc(fmtBytes(f.down_bytes))}<br>↑ ${esc(fmtBytes(f.up_bytes))}</td>
                  <td>
                    ${qualityTag(f.attr_quality)}
                    ${f.clash_chain ? `<div class="muted" style="font-size:var(--text-xs)">${esc(f.clash_chain)} ${f.clash_rule ? '• ' + esc(f.clash_rule) : ''}</div>` : ''}
                  </td>
                  <td>
                    <button class="btn btn-danger btn-sm" aria-label="Завершить поток" title="Завершить поток" data-kill-flow='${esc(JSON.stringify({ proto: f.proto, src: f.orig_src, dst: f.orig_dst, sport: f.orig_sport, dport: f.orig_dport }))}'>${ICON_CLOSE_SVG}</button>
                  </td>
                </tr>`).join('') || '<tr><td colspan="7" class="muted">Нет потоков по фильтру</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>`;
  }

  function renderDnsTab(root) {
    const d = STATE.dns || {};
    const p = STATE.slow?.dns_probe || {};
    const sum = STATE.conntrack?.summary || {};
    const queries = (d.queries || []).filter((q) => matchSearch(q.domain, q.client_ip, q.status, q.upstream, (q.answers || []).join(' ')));
    const topDoms = (d.top_domains || []).filter((x) => matchSearch(x.domain));

    const logPrecisionTag = d.has_subsec_timing
      ? '<span class="tag tag-green">точность лога: мс</span>'
      : (d.avg_log_rtt_ms != null ? '<span class="tag tag-amber">точность лога: 1с (грубо)</span>' : '<span class="tag">нет RTT в логе</span>');

    STATE.fullRenderTab = 'dns';
    root.innerHTML = `
      <div class="kpi-grid">
        <div class="card">
          <div class="kpi-label"><span>1. Ответ dnsmasq (из лога)</span>${logPrecisionTag}</div>
          <div class="kpi-val mono">${d.avg_log_rtt_ms != null ? `${d.avg_log_rtt_ms.toFixed(1)} мс` : '—'}</div>
          <div class="kpi-sub">P95: ${d.p95_log_rtt_ms != null ? d.p95_log_rtt_ms.toFixed(1) + ' мс' : '—'} • Выборка: ${d.rtt_sample_count || 0} • Источник: ${esc(d.log_source || 'none')}</div>
        </div>
        <div class="card">
          <div class="kpi-label"><span>2. Проверочный DNS-запрос</span><span class="tag tag-blue">${esc(p.probe_target || '127.0.0.1:53')}</span></div>
          <div class="kpi-val mono">${p.probe_rtt_ms != null ? `${p.probe_rtt_ms.toFixed(2)} мс` : 'Таймаут'}</div>
          <div class="kpi-sub">Нативный UDP-запрос для ${esc(p.probe_domain || 'one.one.one.one')}</div>
        </div>
        <div class="card">
          <div class="kpi-label"><span>3. Ping до upstream (ICMP)</span><span class="tag">${esc(p.upstream_target || '—')}</span></div>
          <div class="kpi-val mono">${p.upstream_is_local ? 'Локальный прокси' : (p.upstream_icmp_rtt_ms != null ? `${p.upstream_icmp_rtt_ms.toFixed(2)} мс` : '—')}</div>
          <div class="kpi-sub">${p.upstream_is_local ? '127.0.0.x — локальный прокси, ICMP не отражает внешний резолвер' : 'Отдельная вспомогательная метрика (не подмешивается в DNS RTT)'}</div>
        </div>
        <div class="card">
          <div class="kpi-label"><span>Контроль обхода DNS</span><span class="tag ${sum.ext_dns53_flows ? 'tag-red' : 'tag-green'}">Conntrack + dnsmasq</span></div>
          <div class="kpi-val mono">${d.total_queries || 0} / ${sum.ext_dns53_flows || 0} / ${sum.dot_doh_flows || 0}</div>
          <div class="kpi-sub">dnsmasq: ${d.total_queries || 0} (кэш ${(d.cache_hit_pct || 0).toFixed(0)}%) • внешн. :53: ${sum.ext_dns53_flows || 0} • вероятный DoT/DoH: ${sum.dot_doh_flows || 0} (имена запросов недоступны)</div>
        </div>
      </div>

      <div class="toolbar">
        <div class="chip-row">
          <span class="tag tag-green">Кэш: ${d.cached_queries || 0}</span>
          <span class="tag tag-blue">Forwarded: ${d.forwarded_queries || 0}</span>
          <span class="tag tag-amber">Blocked: ${d.blocked_queries || 0}</span>
          <span class="tag tag-red">NXDOMAIN/Err: ${(d.nxdomain_queries || 0) + (d.error_queries || 0)}</span>
        </div>
        <button id="btn-clear-dns" class="btn btn-sm">Очистить кэш DNS</button>
      </div>

      <div class="two-col">
        <div class="card">
          <div class="card-head"><div class="card-title">Последние DNS-запросы (${queries.length})</div></div>
          <div class="table-wrap"><table>
            <thead><tr><th>Время</th><th>Клиент</th><th>Тип</th><th>Домен</th><th>Статус</th><th>RTT / Upstream</th></tr></thead>
            <tbody>
              ${queries.slice(0, 80).map((q) => `
                <tr>
                  <td class="mono muted">${esc(q.time)}</td>
                  <td class="mono">${esc(q.client_ip)}</td>
                  <td><span class="tag">${esc(q.qtype)}</span></td>
                  <td class="wrap"><strong>${esc(q.domain)}</strong><div class="muted mono" style="font-size:var(--text-xs)">${esc((q.answers || []).slice(0, 2).join(', '))}</div></td>
                  <td><span class="tag ${q.status === 'BLOCKED' ? 'tag-red' : (q.status === 'CACHED' ? 'tag-green' : 'tag-blue')}">${esc(q.status)}</span></td>
                  <td class="mono">${q.duration_ms != null ? q.duration_ms + ' мс' + (q.duration_coarse ? ' (~)' : '') : '—'}<div class="muted" style="font-size:var(--text-xs)">${esc(q.upstream)}</div></td>
                </tr>`).join('') || '<tr><td colspan="6" class="muted">Записей пока нет</td></tr>'}
            </tbody>
          </table></div>
        </div>
        <div class="card">
          <div class="card-head"><div class="card-title">Топ доменов</div></div>
          <div class="table-wrap"><table>
            <thead><tr><th>Домен</th><th>Запросов</th><th>Кэш</th><th>Блок</th><th>Последний RTT</th></tr></thead>
            <tbody>
              ${topDoms.map((x) => `
                <tr>
                  <td class="wrap"><strong>${esc(x.domain)}</strong></td>
                  <td class="mono">${x.count}</td>
                  <td class="mono">${x.cached}</td>
                  <td class="mono">${x.blocked}</td>
                  <td class="mono">${x.last_duration_ms != null ? x.last_duration_ms + ' мс' : '—'}</td>
                </tr>`).join('') || '<tr><td colspan="5" class="muted">Нет данных</td></tr>'}
            </tbody>
          </table></div>
        </div>
      </div>`;
  }

  function isClashMonitoringEnabled() {
    const cfg = STATE.slow?.ubus_snapshot?.config || {};
    const px = STATE.slow?.proxy || {};
    const values = [cfg.monitoring_enabled, cfg.clash_monitor_enabled, px.monitoring_enabled, px.status?.monitoring_enabled];
    for (const value of values) {
      if (value === undefined || value === null || value === '') continue;
      return !(value === false || value === 0 || value === '0' || value === 'false' || value === 'off');
    }
    return true;
  }

  function isTrubaProxyDetected() {
    const px = STATE.slow?.proxy || {};
    const usnap = STATE.slow?.ubus_snapshot || {};
    const topoPx = usnap.topology?.proxy || {};
    const rClash = usnap.router?.clash_status || STATE.fast?.router?.clash_status || {};
    return !!(
      px.pkg === 'truba-proxy' ||
      px.status?.pkg === 'truba-proxy' ||
      topoPx.pkg === 'truba-proxy' ||
      topoPx.name === 'truba-proxy' ||
      rClash.pkg === 'truba-proxy'
    );
  }

  function renderProxyTab(root) {
    const existingForm = $('proxy-cfg-form');
    if (STATE.fullRenderTab === 'proxy' && existingForm?.dataset.dirty === '1') return;
    const px = STATE.slow?.proxy || {};
    const ps = px.status || {};
    const cfg = STATE.slow?.ubus_snapshot?.config || {};
    const groups = Array.isArray(px.groups) ? px.groups : (Array.isArray(px.proxies) ? px.proxies : []);
    const mode = ps.mode || px.mode || 'rule';
    const monitoring = isClashMonitoringEnabled();
    const reachable = ps.reachable !== undefined ? ps.reachable === true : !!(px.reachable ?? px.available);
    const authOk = ps.auth_ok !== undefined ? ps.auth_ok : px.auth_ok;
    const apiUrl = ps.api_url || px.api_url || '';
    const hasTruba = isTrubaProxyDetected();
    const host = window.location.hostname || '192.168.1.1';
    const proto = window.location.protocol === 'https:' ? 'https:' : 'http:';
    const luciCfgUrl = `${proto}//${host}/cgi-bin/luci/admin/status/observatory`;
    const statusText = !monitoring
      ? 'Мониторинг Clash API отключён'
      : (reachable && authOk !== false
        ? `Clash API подключён: ${apiUrl || 'адрес обнаружен автоматически'}`
        : (reachable
          ? 'Clash API требует Secret'
          : (hasTruba ? 'Телеметрия / Clash API недоступны — это не отказ Managed-ядра' : 'Clash API недоступен или не настроен')));
    STATE.fullRenderTab = 'proxy';
    root.innerHTML = `
      <div class="card">
        <div class="card-head">
          <div>
            <div class="card-title">Clash / Sing-box Прокси ${hasTruba ? '<span class="tag tag-purple">truba-proxy</span>' : ''}</div>
            <div class="card-sub"><span class="tag ${monitoring && reachable && authOk !== false ? 'tag-green' : (monitoring ? 'tag-amber' : '')}">${esc(statusText)}</span> <span class="tag">Mode: ${esc(String(mode).toUpperCase())}</span></div>
          </div>
          <div class="chip-row" style="align-items:center">
            ${hasTruba ? `<a class="btn btn-sm" href="${esc(luciCfgUrl)}" title="Полный конфигуратор Managed-ядра, DNS, секций, портов, подписок и Geo">Ядро, DNS и конфигуратор в LuCI →</a>` : ''}
            ${['rule', 'global', 'direct'].map((m) => `<button class="chip ${String(mode).toLowerCase() === m ? 'active' : ''}" data-proxy-mode="${m}" ${monitoring ? '' : 'disabled'}>${m.toUpperCase()}</button>`).join('')}
          </div>
        </div>
        ${!monitoring ? '<p class="muted">Мониторинг Clash API отключён. Live-данные и API-действия остановлены; Managed-ядро продолжает работать.</p>' : (groups.length ? groups.map((g) => `
          <div class="card" style="margin-top:10px">
            <div class="card-head">
              <div class="card-title">${esc(g.name)} <span class="tag">${esc(g.type || 'Selector')}</span></div>
              <span class="tag tag-purple">Выбрано: ${esc(g.now || '—')}</span>
            </div>
            <div class="chip-row">
              ${(g.all || []).slice(0, 40).map((node) => `
                <button class="chip ${g.now === node ? 'active' : ''}" data-proxy-group="${esc(g.name)}" data-proxy-node="${esc(node)}">
                  ${esc(node)}
                </button>`).join('')}
            </div>
          </div>`).join('') : '<p class="muted">Группы прокси не найдены. Проверьте external-controller; при Managed-режиме это затрагивает телеметрию, а не обязательно само ядро.</p>')}
      </div>
      <div class="card">
        <div class="card-head"><div>
          <div class="card-title">Clash API и мониторинг</div>
          <div class="card-sub">Настройки Observatory сохраняются отдельно от конфигурации truba-proxy</div>
        </div></div>
        <form id="proxy-cfg-form" class="form-stack">
          <div class="form-grid">
            <label class="field"><span>Clash API URL (пусто = автоопределение)</span><input id="proxy-clash-url" placeholder="http://127.0.0.1:9090" value="${esc(cfg.clash_api_url || '')}" /></label>
            <label class="field"><span>Clash API Secret (пусто = без изменений)</span><input id="proxy-clash-sec" type="password" autocomplete="off" placeholder="${cfg.clash_secret_set ? 'Secret сохранён' : 'Оставьте пустым, если без изменений'}" /></label>
          </div>
          <label class="check-field"><input id="proxy-clash-monitor" type="checkbox" ${monitoring ? 'checked' : ''} /><span>Включить мониторинг Clash API (не управляет Managed-ядром или watchdog)</span></label>
          <label class="check-field"><input id="proxy-clash-clear" type="checkbox" /><span>Явно очистить сохранённый Clash API Secret</span></label>
          <div><button type="submit" class="btn btn-primary">Сохранить и применить</button></div>
        </form>
      </div>`;
  }

  function formatEventTime(ev) {
    if (!ev) return '—';
    if (ev.time) return String(ev.time);
    const raw = Number(ev.ts_ms || ev.ts || 0);
    if (!Number.isFinite(raw) || raw <= 0) return '—';
    const ms = raw > 1e12 ? raw : raw * 1000;
    try { return new Date(ms).toLocaleTimeString(); } catch (_) { return '—'; }
  }

  function renderTopologyTab(root) {
    const usnap = STATE.slow?.ubus_snapshot || {};
    const rawHealth = usnap.uplink_health;
    const uplinks = Array.isArray(rawHealth)
      ? rawHealth
      : (Array.isArray(rawHealth?.uplinks) ? rawHealth.uplinks : (Array.isArray(usnap.uplinks) ? usnap.uplinks : []));
    const incObj = STATE.slow?.incidents || {};
    const stateEvents = Array.isArray(incObj.state_events)
      ? incObj.state_events
      : (Array.isArray(usnap.state_incidents) ? usnap.state_incidents : []);
    const syslogEvents = Array.isArray(incObj.syslog_events) ? incObj.syslog_events : [];
    const mergedEvents = stateEvents.concat(syslogEvents);
    const incidents = mergedEvents.length
      ? mergedEvents.slice().sort((a, b) => {
          const ta = Number(a?.ts_ms || a?.ts || 0);
          const tb = Number(b?.ts_ms || b?.ts || 0);
          return (tb > 1e12 ? tb : tb * 1000) - (ta > 1e12 ? ta : ta * 1000);
        })
      : (Array.isArray(incObj.incidents) ? incObj.incidents : (Array.isArray(usnap.incidents) ? usnap.incidents : []));
    const hostname = STATE.fast?.router?.hostname || 'OpenWrt';
    const wanIf = STATE.fast?.wan_iface || 'wan';
    const ifaces = (STATE.fast?.interfaces || []).filter((i) => !i.is_dsa_conduit && (i.role === 'wan' || i.role === 'vpn_uplink' || i.role === 'bridge'));
    const pal = getThemePalette();

    STATE.fullRenderTab = 'topology';
    root.innerHTML = `
      <div class="card">
        <div class="card-head">
          <div>
            <div class="card-title">Топология аплинков и диагностика сбоев</div>
            <div class="card-sub">LAN → ${esc(hostname)} → WAN / VPN аплинки</div>
          </div>
          <button id="btn-triage" class="btn btn-primary btn-sm">Запустить диагностику сбоя</button>
        </div>
        <div style="overflow-x:auto;padding:8px 0">
          <svg viewBox="0 0 760 220" style="width:100%;max-width:760px;height:210px;display:block">
            <rect x="20" y="78" width="130" height="64" rx="12" fill="${esc(pal.accentFill)}" stroke="${esc(pal.accent)}" stroke-width="1.5"/>
            <text x="85" y="106" text-anchor="middle" fill="currentColor" font-size="13" font-weight="700">LAN Клиенты</text>
            <text x="85" y="126" text-anchor="middle" fill="${esc(pal.textMuted)}" font-size="11">${(STATE.conntrack?.clients || []).filter((c) => c.online).length} онлайн</text>

            <line x1="150" y1="110" x2="275" y2="110" stroke="${esc(pal.accent)}" stroke-width="2"/>
            <rect x="275" y="68" width="170" height="84" rx="14" fill="${esc(pal.accent2Fill)}" stroke="${esc(pal.accent2)}" stroke-width="1.8"/>
            <text x="360" y="104" text-anchor="middle" fill="currentColor" font-size="14" font-weight="700">${esc(hostname)}</text>
            <text x="360" y="126" text-anchor="middle" fill="${esc(pal.textMuted)}" font-size="11">WAN: ${esc(wanIf)}</text>

            ${ifaces.slice(0, 4).map((inf, idx) => {
              const y = 26 + idx * 52;
              const col = inf.state === 'up' ? pal.green : pal.red;
              return `
                <line x1="445" y1="110" x2="545" y2="${y + 18}" stroke="${esc(col)}" stroke-width="1.6"/>
                <rect x="545" y="${y}" width="195" height="36" rx="9" fill="${esc(pal.bgHover)}" stroke="${esc(col)}" stroke-width="1.3"/>
                <text x="557" y="${y + 15}" fill="currentColor" font-size="12" font-weight="700">${esc(inf.name)} (${esc(inf.role)})</text>
                <text x="557" y="${y + 29}" fill="${esc(pal.textMuted)}" font-size="10.5">↓ ${esc(fmtBps(inf.rx_bps))}  ↑ ${esc(fmtBps(inf.tx_bps))}</text>
              `;
            }).join('')}
          </svg>
        </div>
        <div id="triage-result" class="muted" style="font-size:var(--text-sm)" aria-live="polite">${STATE.triageHtml || ''}</div>
      </div>

      <div class="two-col">
        <div class="card">
          <div class="card-head"><div class="card-title">Здоровье аплинков</div></div>
          <div class="table-wrap"><table>
            <thead><tr><th>Аплинк</th><th>Статус</th><th>Детали</th></tr></thead>
            <tbody>
              ${uplinks.map((u) => {
                const name = u.dev || u.iface || u.name || '—';
                const hs = String(u.health_status || '').toLowerCase();
                const isCrit = hs === 'err' || hs === 'down' || (u.reachable === false && hs !== 'icmp_filtered');
                const isWarn = !isCrit && (hs === 'warn' || hs === 'stale' || hs === 'icmp_filtered' || (u.loss_pct != null && Number(u.loss_pct) > 0));
                const isOk = !isCrit && !isWarn && (hs === 'ok' || u.reachable === true || u.ok || u.up);
                const tagCls = isCrit ? 'tag-red' : (isWarn ? 'tag-amber' : (isOk ? 'tag-green' : ''));
                const statusTxt = u.status_label || u.status || (isCrit ? 'Offline' : (isOk ? 'OK' : 'Check'));
                const detailParts = [];
                if (u.rtt_ms != null && Number.isFinite(Number(u.rtt_ms))) detailParts.push(`RTT ${Number(u.rtt_ms).toFixed(1)} мс`);
                if (u.loss_pct != null && Number.isFinite(Number(u.loss_pct))) detailParts.push(`Loss ${Number(u.loss_pct)}%`);
                if (u.gateway) detailParts.push(String(u.gateway));
                else if (u.endpoint) detailParts.push(String(u.endpoint));
                else if (u.detail) detailParts.push(String(u.detail));
                return `
                <tr>
                  <td><strong>${esc(name)}</strong></td>
                  <td><span class="tag ${tagCls}">${esc(statusTxt)}</span></td>
                  <td class="wrap muted">${esc(detailParts.join(' · ') || '—')}</td>
                </tr>`;
              }).join('') || '<tr><td colspan="3" class="muted">Сведения об аплинках подгружаются с фона…</td></tr>'}
            </tbody>
          </table></div>
        </div>
        <div class="card">
          <div class="card-head"><div class="card-title">Недавние инциденты</div></div>
          <div class="table-wrap"><table>
            <thead><tr><th>Время</th><th>Событие</th><th>Описание</th></tr></thead>
            <tbody>
              ${incidents.slice(0, 20).map((ev) => {
                const sev = String(ev.severity || '').toLowerCase();
                const sevCls = (sev === 'err' || sev === 'error' || sev === 'crit' || sev === 'critical')
                  ? 'tag-red'
                  : ((sev === 'warn' || sev === 'warning')
                    ? 'tag-amber'
                    : ((sev === 'ok' || sev === 'success') ? 'tag-green' : 'tag-blue'));
                const tagLabel = ev.tag || ev.type || ev.severity || 'info';
                return `
                <tr>
                  <td class="mono muted">${esc(formatEventTime(ev))}</td>
                  <td><span class="tag ${sevCls}">${esc(tagLabel)}</span></td>
                  <td class="wrap">${esc(ev.message || ev.summary || '—')}</td>
                </tr>`;
              }).join('') || '<tr><td colspan="3" class="muted">Инцидентов не зафиксировано</td></tr>'}
            </tbody>
          </table></div>
        </div>
      </div>`;
  }

  function renderLimitsTab(root) {
    const lim = STATE.slow?.limits || {};
    const rules = Array.isArray(lim.rules) ? lim.rules : [];
    const flowOn = STATE.fast?.router?.flow_offloading;

    if (STATE.fullRenderTab !== 'limits') {
      STATE.fullRenderTab = 'limits';
      root.innerHTML = `
        <div id="limits-offload-warn"></div>
        <div class="card">
          <div class="card-head">
            <div>
              <div class="card-title">Добавить правило ограничения скорости (tc-HTB)</div>
              <div class="card-sub">Ограничение по IP или подсети CIDR</div>
            </div>
            <button id="btn-apply-limits" class="btn btn-sm">Применить tc сейчас</button>
          </div>
          <form id="limit-form" class="form-grid">
            <label class="field"><span>IP / CIDR цель</span><input id="lim-target" placeholder="192.168.1.50" required /></label>
            <label class="field"><span>Скачивание (Кбит/с, 0 = без лимита)</span><input id="lim-down" type="number" min="0" value="50000" /></label>
            <label class="field"><span>Отдача (Кбит/с, 0 = без лимита)</span><input id="lim-up" type="number" min="0" value="20000" /></label>
            <label class="field"><span>Название / комментарий</span><input id="lim-note" placeholder="Гостевой ПК" /></label>
            <div style="display:flex;align-items:flex-end"><button type="submit" class="btn btn-primary full-w">Сохранить правило</button></div>
          </form>
        </div>
        <div class="card">
          <div class="card-head"><div id="limits-rules-title" class="card-title">Активные правила (0)</div></div>
          <div class="table-wrap"><table>
            <thead><tr><th>Цель</th><th>Скачивание</th><th>Отдача</th><th>Название</th><th>Статус</th><th></th></tr></thead>
            <tbody id="limits-rules-body"></tbody>
          </table></div>
        </div>`;
    }

    const warnEl = $('limits-offload-warn');
    if (warnEl) {
      warnEl.innerHTML = flowOn
        ? '<div class="card" style="border-color:color-mix(in srgb, var(--amber) 45%, transparent)"><strong style="color:var(--amber)">Внимание: Flow Offloading включён</strong><p class="muted" style="margin:4px 0 0">Аппаратное/программное ускорение пакетов может обходить шейпер tc-HTB. Для гарантированного соблюдения лимитов скорости отключите Flow Offloading в Настройках (с возможным ростом нагрузки на CPU).</p></div>'
        : '';
    }
    const titleEl = $('limits-rules-title');
    if (titleEl) titleEl.textContent = `Активные правила (${rules.length})`;
    const bodyEl = $('limits-rules-body');
    if (bodyEl) {
      bodyEl.innerHTML = rules.map((r) => {
        const dlKbps = Number(r.dl_kbps ?? r.down_kbps) || 0;
        const ulKbps = Number(r.ul_kbps ?? r.up_kbps) || 0;
        const ruleName = r.name || r.comment || '—';
        return `
          <tr>
            <td class="mono"><strong>${esc(r.target)}</strong></td>
            <td class="mono">${dlKbps ? dlKbps + ' Кбит/с' : '∞'}</td>
            <td class="mono">${ulKbps ? ulKbps + ' Кбит/с' : '∞'}</td>
            <td>${esc(ruleName)}</td>
            <td><span class="tag ${r.enabled ? 'tag-green' : ''}">${r.enabled ? 'Вкл' : 'Выкл'}</span></td>
            <td><button class="btn btn-danger btn-sm" data-del-limit="${esc(r.id)}">Удалить</button></td>
          </tr>`;
      }).join('') || '<tr><td colspan="6" class="muted">Правила не заданы</td></tr>';
    }
  }

  function renderSettingsTab(root) {
    const r = STATE.fast?.router || {};
    const existingForm = $('cfg-form');
    if (STATE.fullRenderTab === 'settings' && existingForm) {
      if (existingForm.dataset.dirty === '1' || existingForm.dataset.hydrated === '1') return;
    }
    STATE.fullRenderTab = 'settings';
    root.innerHTML = `
      <div class="card">
        <div class="card-head">
          <div>
            <div class="card-title">Настройки телеметрии и демона C++</div>
            <div class="card-sub">Сохраняются в /etc/config/observatory и применяются мгновенно</div>
          </div>
          <button type="button" class="btn btn-sm" data-goto="proxy">Clash API и мониторинг в Proxy →</button>
        </div>
        <form id="cfg-form" class="form-stack">
          <div class="form-grid">
            <label class="field">
              <span>Интервал быстрого опроса (мс)</span>
              <input id="cfg-poll" type="number" min="250" max="10000" value="${Number(STATE.pollMs) || 1000}" />
            </label>
          </div>
          <label class="check-field"><input id="cfg-dns-log" type="checkbox" ${STATE.dns?.logging_enabled ? 'checked' : ''} /><span>Включить логирование DNS в dnsmasq (log-queries)</span></label>
          <label class="check-field"><input id="cfg-acct" type="checkbox" ${r.nf_conntrack_acct !== 0 ? 'checked' : ''} /><span>Включить учёт байтов ядра (net.netfilter.nf_conntrack_acct = 1)</span></label>
          ${(r.flow_offloading || r.flow_offloading_hw)
            ? '<label class="check-field"><input id="cfg-no-offload" type="checkbox" /><span>Отключить Flow Offloading для полного учёта трафика (предупреждение: увеличивает нагрузку на CPU)</span></label>'
            : '<label class="check-field"><input id="cfg-no-offload" type="checkbox" checked disabled /><span>Flow Offloading уже отключён (полный учёт трафика активен)</span></label>'}
          <div><button type="submit" class="btn btn-primary">Сохранить и применить</button></div>
        </form>
      </div>`;
    const newForm = $('cfg-form');
    if (newForm && STATE.fast) newForm.dataset.hydrated = '1';
  }

  function renderAll(force = false) {
    const t0 = performance.now();
    updateChrome();

    const root = $('content');
    if (!root) return;
    const activeEl = document.activeElement;
    const hasFormFocus = !!(activeEl && root.contains(activeEl) &&
      (activeEl.tagName === 'INPUT' || activeEl.tagName === 'SELECT' || activeEl.tagName === 'TEXTAREA'));
    const editingForm = hasFormFocus || !!(activeEl && root.contains(activeEl) && activeEl.closest('form'));

    // Live-patching tabs (overview) only rebuild once; full-rebuild tabs skip while focused/selecting and throttle cleanly
    if (STATE.tab === 'overview') {
      renderOverviewTab(root);
    } else if (STATE.tab === 'limits') {
      if (force || !(STATE.fullRenderTab === 'limits' && editingForm)) renderLimitsTab(root);
    } else if (STATE.tab === 'settings') {
      if (force || !(STATE.fullRenderTab === 'settings' && editingForm)) renderSettingsTab(root);
    } else {
      const sameTab = STATE.fullRenderTab === STATE.tab;
      if (!force && sameTab) {
        if (hasFormFocus || editingForm) {
          pushSample(STATE.clientPerf.dom, performance.now() - t0, 120);
          if (!$('perf-modal')?.classList.contains('hidden')) renderPerfModal();
          return;
        }
        const sel = window.getSelection ? window.getSelection() : null;
        if (sel && !sel.isCollapsed && sel.anchorNode && root.contains(sel.anchorNode)) {
          pushSample(STATE.clientPerf.dom, performance.now() - t0, 120);
          if (!$('perf-modal')?.classList.contains('hidden')) renderPerfModal();
          return;
        }
        if (t0 - STATE.lastTabDomRenderTs < 1500) {
          pushSample(STATE.clientPerf.dom, performance.now() - t0, 120);
          if (!$('perf-modal')?.classList.contains('hidden')) renderPerfModal();
          return;
        }
      }

      const prevWinX = window.scrollX;
      const prevWinY = window.scrollY;
      const prevWrapScrolls = sameTab
        ? Array.from(root.querySelectorAll('.table-wrap')).map((el) => [el.scrollLeft, el.scrollTop])
        : [];

      if (STATE.tab === 'interfaces') renderInterfacesTab(root);
      else if (STATE.tab === 'clients') renderClientsTab(root);
      else if (STATE.tab === 'connections') renderConnectionsTab(root);
      else if (STATE.tab === 'dns') renderDnsTab(root);
      else if (STATE.tab === 'proxy') renderProxyTab(root);
      else if (STATE.tab === 'topology') renderTopologyTab(root);

      STATE.lastTabDomRenderTs = t0;
      if (sameTab) {
        const nextWraps = root.querySelectorAll('.table-wrap');
        for (let i = 0; i < prevWrapScrolls.length && i < nextWraps.length; i++) {
          nextWraps[i].scrollLeft = prevWrapScrolls[i][0];
          nextWraps[i].scrollTop = prevWrapScrolls[i][1];
        }
        if (window.scrollX !== prevWinX || window.scrollY !== prevWinY) {
          window.scrollTo(prevWinX, prevWinY);
        }
      }
    }

    pushSample(STATE.clientPerf.dom, performance.now() - t0, 120);
    if (!$('perf-modal')?.classList.contains('hidden')) renderPerfModal();
  }

  function renderPerfModal() {
    const body = $('perf-modal-body');
    if (!body) return;
    const p = STATE.perf || {};
    const dom = summarize(STATE.clientPerf.dom);
    const cvs = summarize(STATE.clientPerf.canvas);
    const gap = summarize(STATE.clientPerf.wsGap);
    const fmtStat = (s) => s ? `${(s.p50_ms || 0).toFixed(2)} / ${(s.p95_ms || 0).toFixed(2)} / ${(s.max_ms || 0).toFixed(2)} мс (N=${s.count || 0})` : '—';

    body.innerHTML = `
      <div class="two-col">
        <div class="card">
          <div class="card-title" style="margin-bottom:8px">Роутер — C++ демон (observatory_d)</div>
          <div class="form-stack mono" style="font-size:var(--text-sm)">
            <div>Fast procfs: <strong>${fmtStat(p.fast)}</strong></div>
            <div>Conntrack + Clash: <strong>${fmtStat(p.conntrack)}</strong></div>
            <div>DNS log tail: <strong>${fmtStat(p.dns)}</strong></div>
            <div>Slow ubus bg: <strong>${fmtStat(p.slow)}</strong></div>
            <div>WS клиентов: <strong>${p.ws_clients ?? 0}</strong></div>
          </div>
        </div>
        <div class="card">
          <div class="card-title" style="margin-bottom:8px">Браузер — UI и графики</div>
          <div class="form-stack mono" style="font-size:var(--text-sm)">
            <div>DOM patch: <strong>${dom.p50.toFixed(2)} / ${dom.p95.toFixed(2)} / ${dom.max.toFixed(2)} мс (N=${dom.n})</strong></div>
            <div>Canvas draw: <strong>${cvs.p50.toFixed(2)} / ${cvs.p95.toFixed(2)} / ${cvs.max.toFixed(2)} мс (N=${cvs.n})</strong></div>
            <div>WS шаг: <strong>${gap.p50.toFixed(0)} / ${gap.p95.toFixed(0)} / ${gap.max.toFixed(0)} мс (цель ${STATE.pollMs} мс)</strong></div>
          </div>
        </div>
      </div>`;
  }

  function switchTab(tab) {
    STATE.tab = tab;
    STATE.fullRenderTab = '';
    STATE.lastTabDomRenderTs = 0;
    localStorage.setItem('sm_tab', tab);
    document.querySelectorAll('.nav-item').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-tab') === tab);
    });
    $('sidebar')?.classList.remove('open');
    renderAll(true);
  }

  function bindGlobalEvents() {
    applyTheme(STATE.theme, false);
    applyFont(STATE.font, false);
    applyFontSize(STATE.fontSize, false);
    initSessionFromUrl();
    $('toasts')?.setAttribute('aria-live', 'polite');
    $('warnings-banner')?.setAttribute('aria-live', 'polite');
    $('ws-pill')?.setAttribute('aria-live', 'polite');
    $('login-error')?.setAttribute('aria-live', 'polite');
    switchTab(STATE.tab);

    $('nav-list')?.addEventListener('click', (ev) => {
      const btn = ev.target.closest('.nav-item');
      if (btn) switchTab(btn.getAttribute('data-tab'));
    });

    $('btn-menu')?.addEventListener('click', () => $('sidebar')?.classList.toggle('open'));
    $('theme-select')?.addEventListener('change', (ev) => {
      applyTheme(ev.target.value, true);
      renderAll(true);
    });
    $('btn-theme')?.addEventListener('click', () => {
      const idx = KNOWN_THEMES.indexOf(STATE.theme);
      applyTheme(KNOWN_THEMES[(idx + 1) % KNOWN_THEMES.length], true);
      renderAll(true);
    });
    window.addEventListener('storage', (ev) => {
      if (!ev) return;
      if (ev.key === null || ev.key === 'sm_ui_theme_v1' || ev.key === 'sm_theme_v1' || ev.key === 'sm_theme') {
        const nextTheme = (ev.key && ev.newValue) ? normalizeTheme(ev.newValue) : readStoredTheme();
        if (nextTheme !== STATE.theme) {
          applyTheme(nextTheme, false);
          renderAll(true);
        }
      }
      if (ev.key === null || ev.key === 'sm_ui_font_v1') {
        const nextFont = ev.key ? normalizeFont(ev.newValue) : readStoredFont();
        if (nextFont !== STATE.font) {
          applyFont(nextFont, false);
        }
      }
      if (ev.key === null || ev.key === 'sm_ui_font_size_v1') {
        const nextFontSize = ev.key ? normalizeFontSize(ev.newValue) : readStoredFontSize();
        if (nextFontSize !== STATE.fontSize) {
          applyFontSize(nextFontSize, false);
        }
      }
    });

    $('global-search')?.addEventListener('input', (ev) => {
      STATE.search = (ev.target.value || '').trim().toLowerCase();
      STATE.fullRenderTab = '';
      STATE.lastTabDomRenderTs = 0;
      renderAll(true);
    });

    function openPerfModal(triggerEl) {
      STATE.perfTriggerEl = triggerEl || document.activeElement || $('btn-perf');
      $('perf-modal')?.classList.remove('hidden');
      renderPerfModal();
      setTimeout(() => $('btn-perf-close')?.focus(), 0);
    }

    function closePerfModal() {
      const pm = $('perf-modal');
      if (!pm || pm.classList.contains('hidden')) return;
      pm.classList.add('hidden');
      const target = (STATE.perfTriggerEl && typeof STATE.perfTriggerEl.focus === 'function')
        ? STATE.perfTriggerEl
        : $('btn-perf');
      STATE.perfTriggerEl = null;
      target?.focus();
    }

    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        const pm = $('perf-modal');
        if (pm && !pm.classList.contains('hidden')) {
          ev.preventDefault();
          closePerfModal();
          return;
        }
      }
      if (ev.key === '/' && document.activeElement?.tagName !== 'INPUT') {
        ev.preventDefault();
        $('global-search')?.focus();
      }
    });

    $('poll-select')?.addEventListener('change', async (ev) => {
      const ms = Number(ev.target.value) || 1000;
      STATE.pollMs = ms;
      if (STATE.ws && STATE.ws.readyState === WebSocket.OPEN) {
        STATE.ws.send(JSON.stringify({ cmd: 'set_poll_ms', poll_ms: ms }));
      }
      try {
        await rpcCall('setConfig', { poll_ms: ms });
        toast(`Интервал обновлён: ${ms} мс`);
      } catch (e) {
        toast(e.message, false);
      }
    });

    $('btn-perf')?.addEventListener('click', (ev) => openPerfModal(ev.currentTarget));
    $('btn-perf-close')?.addEventListener('click', closePerfModal);
    $('btn-perf-reset')?.addEventListener('click', async () => {
      STATE.clientPerf = { dom: [], canvas: [], wsGap: [] };
      try { await apiFetch('/api/perf/reset', { method: 'POST' }); } catch (_) {}
      renderPerfModal();
    });

    $('login-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const err = $('login-error');
      err?.classList.add('hidden');
      try {
        const res = await fetch('/api/login', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: $('login-user').value, password: $('login-pass').value })
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'Неверный логин или пароль');
        STATE.session = data.sid;
        sessionStorage.setItem('sm_sid', data.sid);
        showLoginModal(false);
        toast('Вход выполнен');
        fetchInitialSnapshot();
      } catch (e) {
        if (err) { err.textContent = e.message; err.classList.remove('hidden'); }
      }
    });

    // Delegated content events
    $('content')?.addEventListener('click', async (ev) => {
      const goto = ev.target.closest('[data-goto]');
      if (goto) { switchTab(goto.getAttribute('data-goto')); return; }

      const cf = ev.target.closest('[data-cfilter]');
      if (cf) { STATE.connFilter = cf.getAttribute('data-cfilter'); renderAll(true); return; }

      const killBtn = ev.target.closest('[data-kill-flow]');
      if (killBtn) {
        try {
          const payload = JSON.parse(killBtn.getAttribute('data-kill-flow'));
          await rpcCall('killConnection', payload);
          toast('Соединение разорвано');
        } catch (e) { toast(e.message, false); }
        return;
      }

      if (ev.target.id === 'btn-clear-dns') {
        try { await rpcCall('clearDnsCache', {}); toast('Кэш DNS очищен'); }
        catch (e) { toast(e.message, false); }
        return;
      }

      const pm = ev.target.closest('[data-proxy-mode]');
      if (pm) {
        if (!isClashMonitoringEnabled()) { toast('Мониторинг Clash API отключён'); return; }
        try {
          await rpcCall('setProxyMode', { mode: pm.getAttribute('data-proxy-mode') });
          toast('Режим прокси обновлён');
        } catch (e) { toast(e.message, false); }
        return;
      }

      const pn = ev.target.closest('[data-proxy-node]');
      if (pn) {
        if (!isClashMonitoringEnabled()) { toast('Мониторинг Clash API отключён'); return; }
        try {
          await rpcCall('selectProxyNode', {
            group: pn.getAttribute('data-proxy-group'),
            node: pn.getAttribute('data-proxy-node')
          });
          toast('Узел переключён');
        } catch (e) { toast(e.message, false); }
        return;
      }

      if (ev.target.id === 'btn-triage') {
        const out = $('triage-result');
        if (out) out.textContent = 'Выполняется диагностика…';
        try {
          const res = await rpcCall('runOutageTriage', {});
          let html = '';
          if (res && (res.verdict || Array.isArray(res.steps))) {
            const v = res.verdict || {};
            const sevTag = v.severity === 'err' ? 'tag-red' : (v.severity === 'warn' ? 'tag-amber' : 'tag-green');
            const stepsHtml = Array.isArray(res.steps) && res.steps.length
              ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px">${res.steps.map((st) => {
                  const cls = st.status === 'err' ? 'tag-red' : (st.status === 'warn' ? 'tag-amber' : (st.status === 'ok' ? 'tag-green' : ''));
                  return `<span class="tag ${cls}" title="${esc(st.summary || '')}">${esc(st.title || st.id)}: ${esc(st.summary || st.status || '—')}</span>`;
                }).join('')}</div>`
              : '';
            html =
              `<div style="margin-top:8px;padding:10px 12px;border-radius:var(--radius-sm);border:1px solid var(--border);background:var(--bg-elev)">` +
              `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">` +
              `<span class="tag ${sevTag}">${esc(v.layer || v.severity || 'RESULT')}</span>` +
              `<strong>${esc(v.title || 'Диагностика завершена')}</strong>` +
              `</div>` +
              (v.detail ? `<div class="muted" style="margin-top:4px">${esc(v.detail)}</div>` : '') +
              stepsHtml +
              `</div>`;
          } else {
            html = `<span>${esc(res?.summary || JSON.stringify(res))}</span>`;
          }
          STATE.triageHtml = html;
          if (out) out.innerHTML = html;
          toast('Диагностика завершена');
        } catch (e) { toast(e.message, false); }
        return;
      }

      if (ev.target.id === 'btn-apply-limits') {
        try {
          await rpcCall('applyLimitsNow', {});
          toast('Правила tc применены');
          const updated = await rpcCall('getLimits', {}).catch(() => null);
          if (updated && Array.isArray(updated.rules)) {
            STATE.slow = Object.assign({}, STATE.slow || {}, { limits: updated });
            if (STATE.tab === 'limits') renderLimitsTab($('content'));
          }
        } catch (e) { toast(e.message, false); }
        return;
      }

      const delLim = ev.target.closest('[data-del-limit]');
      if (delLim) {
        try {
          await rpcCall('deleteLimitRule', { id: delLim.getAttribute('data-del-limit') });
          toast('Правило удалено');
          const updated = await rpcCall('getLimits', {}).catch(() => null);
          if (updated && Array.isArray(updated.rules)) {
            STATE.slow = Object.assign({}, STATE.slow || {}, { limits: updated });
            if (STATE.tab === 'limits') renderLimitsTab($('content'));
          }
        } catch (e) { toast(e.message, false); }
      }
    });

    $('content')?.addEventListener('input', (ev) => {
      const form = ev.target.closest?.('form');
      if (form) form.dataset.dirty = '1';
    });

    $('content')?.addEventListener('change', (ev) => {
      const form = ev.target.closest?.('form');
      if (form) form.dataset.dirty = '1';
      if (ev.target.id === 'chk-dsa') {
        STATE.showDsaConduit = ev.target.checked;
        renderAll(true);
      }
    });

    $('content')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (ev.target.id === 'limit-form') {
        try {
          const targetVal = $('lim-target').value.trim();
          const noteVal = $('lim-note').value.trim();
          await rpcCall('saveLimitRule', {
            target: targetVal,
            dl_kbps: Number($('lim-down').value) || 0,
            ul_kbps: Number($('lim-up').value) || 0,
            name: noteVal || targetVal,
            rule_type: 'speed',
            enabled: true
          });
          ev.target.dataset.dirty = '';
          toast('Правило сохранено');
          const updated = await rpcCall('getLimits', {}).catch(() => null);
          if (updated && Array.isArray(updated.rules)) {
            STATE.slow = Object.assign({}, STATE.slow || {}, { limits: updated });
            if (STATE.tab === 'limits') renderLimitsTab($('content'));
          }
        } catch (e) { toast(e.message, false); }
      } else if (ev.target.id === 'proxy-cfg-form') {
        const submitBtn = ev.target.querySelector('button[type="submit"]');
        if (submitBtn) submitBtn.disabled = true;
        try {
          const payload = {
            clash_api_url: $('proxy-clash-url').value.trim(),
            clash_monitor_enabled: $('proxy-clash-monitor').checked
          };
          const sec = $('proxy-clash-sec').value.trim();
          if (sec) payload.clash_secret = sec;
          if ($('proxy-clash-clear').checked) payload.clear_clash_secret = true;
          const res = await rpcCall('setConfig', payload);
          if (!res || res.ok !== true) throw new Error(res?.message || res?.error || 'RPC не подтвердил сохранение (ok != true)');
          const responseCfg = res.config || {};
          const nextCfg = Object.assign({}, STATE.slow?.ubus_snapshot?.config || {}, responseCfg, {
            clash_api_url: responseCfg.clash_api_url !== undefined ? responseCfg.clash_api_url : payload.clash_api_url,
            clash_monitor_enabled: payload.clash_monitor_enabled,
            monitoring_enabled: payload.clash_monitor_enabled
          });
          if (payload.clear_clash_secret) nextCfg.clash_secret_set = false;
          else if (sec) nextCfg.clash_secret_set = true;
          STATE.slow = Object.assign({}, STATE.slow || {});
          STATE.slow.ubus_snapshot = Object.assign({}, STATE.slow.ubus_snapshot || {}, { config: nextCfg });
          STATE.slow.proxy = Object.assign({}, STATE.slow.proxy || {}, {
            monitoring_enabled: payload.clash_monitor_enabled,
            status: Object.assign({}, STATE.slow.proxy?.status || {}, { monitoring_enabled: payload.clash_monitor_enabled })
          });
          ev.target.dataset.dirty = '';
          STATE.fullRenderTab = '';
          renderAll(true);
          toast(res.message || 'Настройки Clash API применены');
        } catch (e) { toast(e.message, false); }
        finally { if (submitBtn) submitBtn.disabled = false; }
      } else if (ev.target.id === 'cfg-form') {
        try {
          const rNow = STATE.fast?.router || {};
          const offloadCurrentlyOn = !!(rNow.flow_offloading || rNow.flow_offloading_hw);
          const noOffloadEl = $('cfg-no-offload');
          const payload = {
            poll_ms: Number($('cfg-poll').value) || 1000,
            enable_dns_log: $('cfg-dns-log').checked,
            enable_acct: $('cfg-acct').checked
          };
          if (offloadCurrentlyOn && noOffloadEl && !noOffloadEl.disabled && noOffloadEl.checked) {
            payload.disable_flow_offloading = true;
          }
          await rpcCall('setConfig', payload);
          ev.target.dataset.dirty = '';
          STATE.pollMs = payload.poll_ms;
          if (payload.disable_flow_offloading) {
            STATE.fullRenderTab = '';
            renderAll(true);
          }
          toast('Настройки применены');
        } catch (e) { toast(e.message, false); }
      }
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindGlobalEvents();
    fetchInitialSnapshot();
  });
})();
