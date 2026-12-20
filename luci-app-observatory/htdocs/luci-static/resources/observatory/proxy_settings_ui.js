'use strict';
'require baseclass';
'require observatory.ui_kit as ui_kit';
'require dom';
'require ui';
'require observatory.api as api';
'require observatory.truba_api as truba_api';
'require observatory.utils as utils';
'require observatory.icons as icons';
'require observatory.proxy_geo_ui as proxy_geo_ui';
'require observatory.proxy_panels as proxy_panels';

var BUSY_BTN_BG = 'color-mix(in srgb, var(--obs-amber, #f59e0b) 28%, var(--obs-bg2))';
var BUSY_BTN_COLOR = 'var(--obs-amber, #f59e0b)';
var BUSY_BTN_STYLE = 'background:' + BUSY_BTN_BG + ';border-color:' + BUSY_BTN_COLOR + ';color:' + BUSY_BTN_COLOR + ';';

function setBusyBtnState(btn, busy) {
	if (!btn || !btn.isConnected) return;
	if (busy) {
		btn.disabled = true;
		btn.setAttribute('aria-busy', 'true');
		if (btn.classList) btn.classList.add('is-busy');
		btn.style.background = BUSY_BTN_BG;
		btn.style.borderColor = BUSY_BTN_COLOR;
		btn.style.color = BUSY_BTN_COLOR;
	} else {
		btn.disabled = false;
		btn.removeAttribute('aria-busy');
		if (btn.classList) btn.classList.remove('is-busy');
		btn.style.background = '';
		btn.style.borderColor = '';
		btn.style.color = '';
	}
}

function configFlagEnabled(value) {
	return !(value === false || value === 0 || value === '0' || value === 'false' || value === 'off');
}

function makeSettingRow(title, desc, controlEl, settingKey) {
	var fields = E('div', { 'class': 'obs-set-input-row', 'style': 'flex:1 1 220px;min-width:0;' },
		Array.isArray(controlEl) ? controlEl : [controlEl]);
	return ui_kit.formRow(title, fields, desc, { settingKey: settingKey, hintClass: 'obs-set-desc' });
}

function buildSettingsCollapse(ctx, id, title, content, expanded, meta, cardKeys, iconName) {
	var sectionsState = ctx.state.proxySettingsSections || {};
	ctx.state.proxySettingsSections = sectionsState;
	var open = sectionsState[id] != null ? !!sectionsState[id] : expanded !== false;
	var body = E('div', { 'class': 'xui-collapse-body', 'hidden': open ? null : 'hidden' });
	if (Array.isArray(content)) content.forEach(function(el) { if (el) body.appendChild(el); });
	else if (content) body.appendChild(content);
	var dirtyBadge = E('span', { 'class': 'xui-dirty-badge', 'hidden': 'hidden' });
	var titleNode = iconName
		? E('span', { 'class': 'xui-collapse-title' }, [
			icons.svg(iconName, { size: 15, class: 'obs-inline-icon' }),
			E('span', {}, title)
		])
		: E('span', { 'class': 'xui-collapse-title' }, title);
	var head = E('button', {
		'type': 'button',
		'class': 'xui-collapse-head',
		'aria-expanded': open ? 'true' : 'false',
		'aria-controls': 'sm-settings-' + id,
		'data-card-keys': Array.isArray(cardKeys) && cardKeys.length ? cardKeys.join(',') : null,
		'click': function() {
			open = !open;
			sectionsState[id] = open;
			body.hidden = !open;
			head.setAttribute('aria-expanded', open ? 'true' : 'false');
			var marker = head.querySelector('.xui-collapse-marker');
			if (marker) marker.textContent = open ? '▴' : '▾';
		}
	}, [
		titleNode,
		E('span', { 'class': 'xui-toolbar-right' }, utils.notNull([
			dirtyBadge,
			meta ? E('span', { 'class': 'xui-tag muted' }, meta) : null,
			E('span', { 'class': 'xui-collapse-marker', 'aria-hidden': 'true' }, open ? '▴' : '▾')
		]))
	]);
	body.id = 'sm-settings-' + id;
	return E('div', { 'class': 'xui-collapse' }, [head, body]);
}

function cloneGlobalDraft(src) {
	var out = {};
	if (!src || typeof src !== 'object') return out;
	Object.keys(src).forEach(function(k) {
		var v = src[k];
		out[k] = Array.isArray(v) ? v.slice() : v;
	});
	return out;
}

function isValidTcpPort(value) {
	var s = String(value == null ? '' : value).trim();
	return /^\d+$/.test(s) && Number(s) >= 1 && Number(s) <= 65535;
}

function isValidHostPort(value) {
	var m = String(value == null ? '' : value).trim().match(/^(?:\[([0-9A-Fa-f:.]+)\]|([A-Za-z0-9_.-]+)):(\d+)$/);
	if (!m || !isValidTcpPort(m[3])) return false;
	var host = m[1] || m[2] || '';
	if (m[1]) return host.indexOf(':') >= 0;
	if (/^\d+(?:\.\d+){3}$/.test(host))
		return host.split('.').every(function(part) { return Number(part) >= 0 && Number(part) <= 255; });
	return !/^\d+(?:\.\d+)+$/.test(host);
}

function isValidIPv4Cidr(value) {
	var m = String(value == null ? '' : value).trim().match(/^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/);
	return !!m && m[1].split('.').every(function(part) {
		return /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255;
	}) && Number(m[2]) >= 0 && Number(m[2]) <= 32;
}

function isValidGoMemLimit(value) {
	var s = String(value == null ? '' : value).trim();
	if (!s) return true;
	var low = s.toLowerCase();
	if (low === 'auto' || low === 'off' || low === 'none' || low === '0') return true;
	return /^[1-9]\d{0,3}(KiB|MiB|GiB|KB|MB|GB|B)$/.test(s);
}

function isValidTunMtu(value) {
	var s = String(value == null ? '' : value).trim();
	return /^\d+$/.test(s) && Number(s) >= 1280 && Number(s) <= 9000;
}

function parseFwmarkInput(value) {
	var s = String(value == null ? '' : value).trim();
	if (!s) return null;
	if (/^0[xX][0-9a-fA-F]+$/.test(s)) {
		var hx = parseInt(s, 16);
		return (isFinite(hx) && hx >= 1 && hx <= 0xffffffff) ? hx : null;
	}
	if (/^\d+$/.test(s)) {
		var dc = parseInt(s, 10);
		return (isFinite(dc) && dc >= 1 && dc <= 0xffffffff) ? dc : null;
	}
	return null;
}

function isValidIntInRange(value, minVal, maxVal) {
	var s = String(value == null ? '' : value).trim();
	if (!/^\d+$/.test(s)) return false;
	var n = parseInt(s, 10);
	return isFinite(n) && n >= minVal && n <= maxVal;
}

var OFFLOAD_MODES = ['auto', 'sw_offload', 'hw_offload', 'off'];

function normalizeOffloadMode(value) {
	var s = String(value == null ? '' : value).trim();
	return OFFLOAD_MODES.indexOf(s) >= 0 ? s : 'auto';
}

var DEFAULT_ENGINE_CATALOG = [
	{
		id: 'sing-box-extended',
		name: 'sing-box-extended (Full)',
		family: 'extended',
		tier: 'full',
		source_kind: 'github_pkg',
		source_label: 'GitHub · shtorm-7/sing-box-extended',
		repo: 'shtorm-7/sing-box-extended',
		pkg: 'sing-box-extended',
		flash_mb: '~20–25 МБ',
		ram_note: 'Стандарт',
		upx: false,
		protocols: ['XHTTP', 'AWG', 'MASQUE', 'WireGuard', 'gVisor'],
		summary: 'Полный OpenWrt-пакет с XHTTP, REALITY, AmneziaWG и MASQUE',
		recommended_for: 'Универсальный'
	},
	{
		id: 'sing-box-extended-lite',
		name: 'sing-box-extended-lite (ELF)',
		family: 'extended-lite',
		tier: 'full',
		source_kind: 'github_raw',
		source_label: 'GitHub · MANCrimSon/sing-box-extended-lite',
		repo: 'MANCrimSon/sing-box-extended-lite',
		pkg: '',
		flash_mb: '~45 МБ',
		ram_note: 'Стандарт',
		upx: false,
		protocols: ['XHTTP', 'AWG', 'WireGuard', 'gVisor'],
		summary: 'Статический бинарник без зависимостей opkg/apk',
		recommended_for: 'Без пакетного менеджера'
	},
	{
		id: 'sing-box-extended-lite-upx',
		name: 'sing-box-extended-lite (UPX)',
		family: 'extended-lite',
		tier: 'compact',
		source_kind: 'github_raw',
		source_label: 'GitHub · MANCrimSon/sing-box-extended-lite',
		repo: 'MANCrimSon/sing-box-extended-lite',
		pkg: '',
		flash_mb: '~10 МБ',
		ram_note: 'UPX (+45 МБ RAM при старте)',
		upx: true,
		protocols: ['XHTTP', 'AWG', 'WireGuard', 'gVisor'],
		summary: 'Сжатый UPX-бинарник для экономии Flash',
		recommended_for: 'Малый Flash'
	},
	{
		id: 'sing-box-lx',
		name: 'sing-box-lx (Full)',
		family: 'lx',
		tier: 'full',
		source_kind: 'github_raw',
		source_label: 'GitHub · Leadaxe/sing-box-lx',
		repo: 'Leadaxe/sing-box-lx',
		pkg: '',
		flash_mb: '~80 МБ',
		ram_note: 'Повышенный',
		upx: false,
		protocols: ['XHTTP', 'AWG', 'MASQUE', 'TrustTunnel', 'DNS-Group', 'WireGuard', 'gVisor'],
		summary: 'Максимальный набор протоколов + нативные DNS-группы',
		recommended_for: 'Макс. протоколов'
	},
	{
		id: 'sing-box-lx-upx',
		name: 'sing-box-lx (UPX)',
		family: 'lx',
		tier: 'compact',
		source_kind: 'github_raw',
		source_label: 'GitHub · Leadaxe/sing-box-lx',
		repo: 'Leadaxe/sing-box-lx',
		pkg: '',
		flash_mb: '~17 МБ',
		ram_note: 'UPX (+80 МБ RAM при старте)',
		upx: true,
		protocols: ['XHTTP', 'AWG', 'MASQUE', 'TrustTunnel', 'DNS-Group', 'WireGuard', 'gVisor'],
		summary: 'Сжатый UPX-бинарник sing-box-lx (arm64 / mipsle)',
		recommended_for: 'Малый Flash (arm64/mipsle)'
	},
	{
		id: 'podkop-engine-full',
		name: 'podkop-engine (Full)',
		family: 'podkop',
		tier: 'full',
		source_kind: 'github_pkg',
		source_label: 'GitHub · podkop-net/podkop-engine',
		repo: 'podkop-net/podkop-engine',
		pkg: 'podkop-engine-full',
		flash_mb: '~15 МБ',
		ram_note: 'Стандарт',
		upx: false,
		protocols: ['XHTTP', 'AWG', 'NaiveProxy', 'WireGuard', 'gVisor'],
		summary: 'Сборка Podkop с поддержкой всех протоколов',
		recommended_for: 'Полный пакет'
	},
	{
		id: 'podkop-engine-slim',
		name: 'podkop-engine (Slim)',
		family: 'podkop',
		tier: 'compact',
		source_kind: 'github_pkg',
		source_label: 'GitHub · podkop-net/podkop-engine',
		repo: 'podkop-net/podkop-engine',
		pkg: 'podkop-engine',
		flash_mb: '~8 МБ',
		ram_note: 'Низкий',
		upx: false,
		protocols: ['XHTTP', 'AWG', 'gVisor'],
		summary: 'Компактный OpenWrt-пакет без VMess и NaiveProxy',
		recommended_for: 'Малый Flash'
	},
	{
		id: 'sing-box',
		name: 'sing-box (OpenWrt)',
		family: 'stock',
		tier: 'stock',
		source_kind: 'openwrt_feed',
		source_label: 'OpenWrt Feed',
		repo: '',
		pkg: 'sing-box',
		flash_mb: '~40 МБ',
		ram_note: 'Стандарт',
		upx: false,
		protocols: ['WireGuard', 'gVisor'],
		summary: 'Официальный пакет из репозитория OpenWrt',
		recommended_for: 'Официальный'
	},
	{
		id: 'sing-box-tiny',
		name: 'sing-box-tiny (OpenWrt)',
		family: 'stock',
		tier: 'compact',
		source_kind: 'openwrt_feed',
		source_label: 'OpenWrt Feed',
		repo: '',
		pkg: 'sing-box-tiny',
		flash_mb: '~29 МБ',
		ram_note: 'Низкий',
		upx: false,
		protocols: ['gVisor'],
		summary: 'Облегчённый официальный пакет OpenWrt без WireGuard',
		recommended_for: 'Официальный компактный'
	}
];

function formatCheckedAt(ts) {
	if (ts == null || ts === '' || ts === 0) return 'Не проверялось';
	var d;
	if (typeof ts === 'number' || /^\d+$/.test(String(ts))) {
		var n = Number(ts);
		if (!n || isNaN(n)) return 'Не проверялось';
		d = new Date(n < 1e12 ? n * 1000 : n);
	} else {
		d = new Date(String(ts));
	}
	if (isNaN(d.getTime())) return String(ts);
	try {
		return d.toLocaleString('ru-RU', {
			day: '2-digit',
			month: '2-digit',
			hour: '2-digit',
			minute: '2-digit'
		});
	} catch (e) {
		return d.toISOString().slice(0, 16).replace('T', ' ');
	}
}

function describeOffloadVerdict(offload) {
	if (!offload || typeof offload !== 'object') {
		return { label: 'Нет данных', cls: 'muted', alertCls: 'info' };
	}
	var v = String(offload.verdict || '').trim().toLowerCase();
	var compat = offload.compatible;
	if (v === 'ok' || v === 'compatible' || v === 'optimal' || v === 'bypass_active') {
		return {
			label: offload.fw4_bypass_active ? 'Bypass активен' : 'Совместимо',
			cls: 'direct',
			alertCls: 'info'
		};
	}
	if (v === 'off' || v === 'disabled' || v === 'none' || v === 'inactive') {
		return { label: 'Offload выкл', cls: 'muted', alertCls: 'info' };
	}
	if (v === 'warn' || v === 'warning' || v === 'partial' || v === 'degraded' || v === 'hw_warning' || v === 'caution') {
		return { label: 'Внимание', cls: 'warn', alertCls: 'warn' };
	}
	if (v === 'conflict' || v === 'incompatible' || v === 'error' || v === 'blocked') {
		return { label: 'Конфликт', cls: 'block', alertCls: 'err' };
	}
	if (compat === false) return { label: offload.verdict ? String(offload.verdict) : 'Конфликт', cls: 'block', alertCls: 'err' };
	if (compat === true) return { label: offload.verdict ? String(offload.verdict) : 'Совместимо', cls: 'direct', alertCls: 'info' };
	return { label: offload.verdict ? String(offload.verdict) : 'Авто', cls: 'muted', alertCls: 'info' };
}

function geoStorageMetaLabel(mode) {
	if (mode === 'tmp') return 'RAM tmpfs';
	if (mode === 'custom') return 'Custom (0 RAM для .dat)';
	return 'Flash (0 RAM для .dat)';
}

var DNS_PRESETS = {
	remote_dns: [
		{ label: 'Cloudflare DoH · 1.1.1.1', value: 'https://1.1.1.1/dns-query' },
		{ label: 'Quad9 DoH · 9.9.9.9', value: 'https://9.9.9.9/dns-query' },
		{ label: 'Google DoH', value: 'https://dns.google/dns-query' },
		{ label: 'Cloudflare DoT · tls://1.1.1.1', value: 'tls://1.1.1.1' },
		{ label: 'Cloudflare UDP · 1.1.1.1', value: 'udp://1.1.1.1' }
	],
	local_dns: [
		{ label: 'Роутер · udp://192.168.1.1', value: 'udp://192.168.1.1' },
		{ label: 'Loopback · udp://127.0.0.1', value: 'udp://127.0.0.1' },
		{ label: 'Cloudflare UDP · 1.1.1.1', value: 'udp://1.1.1.1' },
		{ label: 'Google UDP · 8.8.8.8', value: 'udp://8.8.8.8' },
		{ label: 'Quad9 UDP · 9.9.9.9', value: 'udp://9.9.9.9' }
	],
	bootstrap_dns: [
		{ label: 'Cloudflare · 1.1.1.1', value: '1.1.1.1' },
		{ label: 'Cloudflare · 1.0.0.1', value: '1.0.0.1' },
		{ label: 'Quad9 · 9.9.9.9', value: '9.9.9.9' },
		{ label: 'Quad9 · 149.112.112.112', value: '149.112.112.112' },
		{ label: 'Google · 8.8.8.8', value: '8.8.8.8' },
		{ label: 'Google · 8.8.4.4', value: '8.8.4.4' }
	]
};

function buildDnsInputWithPreset(draft, key, input) {
	var presets = DNS_PRESETS[key] || [];
	var select = E('select', {
		'class': 'xui-select obs-inp obs-set-select',
		'aria-label': 'Готовый пресет для ' + key,
		'title': 'Выбор пресета меняет только существующее поле ' + key + '; для ручного значения используется Custom'
	}, [E('option', { 'value': '' }, 'Custom / вручную')].concat(presets.map(function(p) {
		return E('option', { 'value': p.value, 'selected': input.value === p.value ? 'selected' : null }, p.label);
	})));
	input.addEventListener('input', function() { select.value = ''; });
	select.addEventListener('change', function() {
		if (!select.value) return;
		draft[key] = select.value;
		input.value = select.value;
	});
	return E('div', { 'class': 'obs-px-form-row' }, [
		select,
		input
	]);
}

function asStringArray(val, fallback) {
	var arr;
	if (Array.isArray(val))
		arr = val.map(function(x) { return String(x == null ? '' : x).trim(); }).filter(Boolean);
	else if (val == null || val === '')
		arr = [];
	else
		arr = String(val).split(/[\n,;\s]+/).map(function(x) { return x.trim(); }).filter(Boolean);
	if (!arr.length && Array.isArray(fallback)) return fallback.slice();
	return arr;
}

function openConfigPreviewModal() {
	var modal = ui_kit.openDialog({
		title: 'Предпросмотр sing-box / nftables',
		wide: true,
		content: E('div', { 'class': 'xui-alert info' }, 'Генерация предпросмотра…'),
		footer: [
			E('span', { 'class': 'obs-px-field-hint' }, 'Предпросмотр не изменяет конфигурацию'),
			E('button', { 'type': 'button', 'class': 'xui-btn', 'click': function() { modal.close(); } }, 'Закрыть')
		]
	});
	var body = modal.body;
	truba_api.previewConfig().then(function(res) {
		var data = res || { ok: false, error: 'Пустой ответ previewConfig' };
		var rawJson = data.config_json != null ? data.config_json : (data.singbox_json != null ? data.singbox_json : (data.config != null ? data.config : data.json));
		var jsonStr = typeof rawJson === 'string' ? rawJson : JSON.stringify(rawJson != null ? rawJson : data, null, 2);
		var nftStr = data.nft || data.nft_script || data.nftables || '# Таблица inet truba_proxy';
		var dnsStr = data.dns_conf || data.dnsmasq_conf || data.dnsmasq || '';
		var errors = Array.isArray(data.errors) ? data.errors : (data.error ? [data.error] : []);
		var warnings = Array.isArray(data.warnings) ? data.warnings : [];
		body.innerHTML = '';
		errors.forEach(function(msg) { body.appendChild(E('div', { 'class': 'xui-alert err' }, String(msg))); });
		warnings.forEach(function(msg) { body.appendChild(E('div', { 'class': 'xui-alert warn' }, String(msg))); });
		body.appendChild(E('div', { 'class': 'xui-settings-grid' }, [
			E('div', {}, [
				E('div', { 'class': 'obs-px-field-label' }, '/tmp/truba_proxy/config.json'),
				E('pre', { 'class': 'obs-mono obs-px-code-block', 'style': 'max-height:55vh;overflow:auto;' }, jsonStr)
			]),
			E('div', {}, utils.notNull([
				E('div', { 'class': 'obs-px-field-label' }, '/tmp/truba_proxy/truba_proxy.nft'),
				E('pre', { 'class': 'obs-mono obs-px-code-block', 'style': 'max-height:38vh;overflow:auto;' }, nftStr),
				dnsStr ? E('div', { 'class': 'obs-px-field-label' }, 'dnsmasq Split-DNS drop-in') : null,
				dnsStr ? E('pre', { 'class': 'obs-mono obs-px-code-block', 'style': 'max-height:20vh;overflow:auto;' }, dnsStr) : null
			]))
		]));
	}).catch(function(err) {
		body.innerHTML = '';
		body.appendChild(E('div', { 'class': 'xui-alert err' }, 'Ошибка предпросмотра: ' + (err ? err.message : '')));
	});
}

function buildSetupWizardEl(ctx, helpers) {
	var h = helpers || {};
	var state = ctx.state || {};

	var uriIn = E('input', {
		'type': 'text',
		'class': 'xui-inp obs-inp obs-mono',
		'placeholder': 'Шаг 1: Вставьте ссылку vless://, hysteria2://, trojan://, ss:// или URL подписки https://...',
		'value': state.trubaWizInput || ''
	});
	uriIn.addEventListener('input', function() { state.trubaWizInput = uriIn.value; });

	var defaultPresets = ['youtube', 'discord', 'openai', 'anthropic_claude', 'ru_blocked'];
	if (!Array.isArray(state.trubaWizPresets))
		state.trubaWizPresets = defaultPresets.slice();

	var presetChoices = [
		{ id: 'youtube', label: 'YouTube' },
		{ id: 'discord', label: 'Discord (+ Voice UDP)' },
		{ id: 'openai', label: 'OpenAI / ChatGPT' },
		{ id: 'anthropic_claude', label: 'Claude AI' },
		{ id: 'gemini_ai', label: 'Google Gemini' },
		{ id: 'ru_blocked', label: 'Заблокированные в РФ (itdoginfo)' },
		{ id: 'telegram', label: 'Telegram' },
		{ id: 'instagram', label: 'Instagram / Meta' }
	];

	var chipsHost = E('div', { 'class': 'xui-node-meta' });
	function renderWizChips() {
		chipsHost.innerHTML = '';
		presetChoices.forEach(function(p) {
			var act = state.trubaWizPresets.indexOf(p.id) >= 0;
			chipsHost.appendChild(E('button', {
				'type': 'button',
				'class': 'xui-chip',
				'aria-pressed': act ? 'true' : 'false',
				'click': function() {
					var idx = state.trubaWizPresets.indexOf(p.id);
					if (idx >= 0) state.trubaWizPresets.splice(idx, 1);
					else state.trubaWizPresets.push(p.id);
					renderWizChips();
				}
			}, [
				icons.svg(act ? 'check' : 'plus', { size: 12, class: 'obs-inline-icon' }),
				p.label
			]));
		});
	}
	renderWizChips();

	var runWizBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn primary',
		'disabled': state.trubaWizRunning ? 'disabled' : null,
		'click': function() {
			var raw = String(state.trubaWizInput || '').trim();
			if (!raw) {
				ui.addNotification(null, E('p', 'Вставьте ссылку на узел или URL подписки в Шаге 1'), 'warning');
				uriIn.focus();
				return;
			}
			state.trubaWizRunning = true;
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();

			var isHttpSub = /^https?:\/\//i.test(raw);
			var step1Promise = isHttpSub
				? truba_api.saveSubscription({
					name: 'Main Subscription',
					enabled: '1',
					url: raw,
					format: 'auto',
					update_interval_h: '12',
					filter_exclude: 'Traffic|Expire'
				})
				: truba_api.parseUri(raw).then(function(parsed) {
					if (!parsed || !parsed.ok)
						throw new Error((parsed && parsed.error) || 'Не удалось разобрать URI узла');
					var ob = parsed.outbound || {};
					return truba_api.saveOutbound({
						name: parsed.name || ob.tag || 'Main-Node',
						enabled: '1',
						type: parsed.type || ob.type || 'vless',
						raw_uri: raw,
						server: String(ob.server || ''),
						port: String(ob.server_port || ob.port || '')
					});
				});

			step1Promise.then(function(savedTarget) {
				if (!savedTarget || typeof savedTarget !== 'object' || savedTarget.ok === false)
					throw new Error((savedTarget && (savedTarget.error || savedTarget.message)) || 'RPC сохранения узла/подписки вернул пустой или некорректный ответ');
				var refId = (savedTarget && savedTarget.id) || (isHttpSub ? 'sub_main' : 'node_main');
				var hasDiscord = state.trubaWizPresets.indexOf('discord') >= 0;
				return truba_api.saveSection({
					name: 'Основной обход',
					enabled: '1',
					priority: '10',
					outbound_ref: refId,
					rulesets: state.trubaWizPresets.slice(),
					ports: hasDiscord ? ['50000-50100'] : [],
					port_proto: 'udp'
				});
			}).then(function(secRes) {
				if (!secRes || secRes.ok === false)
					throw new Error((secRes && (secRes.error || secRes.message)) || 'Ошибка создания секции маршрутизации');
				return truba_api.saveGlobal({
					mode: 'managed',
					enabled: '1'
				});
			}).then(function(globRes) {
				if (!globRes || globRes.ok === false)
					throw new Error((globRes && (globRes.error || globRes.message)) || 'Ошибка переключения в Managed-режим');
				state.trubaWizRunning = false;
				state.trubaWizCollapsed = true;
				ui.addNotification(null, E('p', 'Мастер быстрой настройки завершён! Проверьте параметры и нажмите «Применить и проверить».'), 'info');
				if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
				if (typeof h.fetchTrubaStatus === 'function') h.fetchTrubaStatus(true);
			}).catch(function(err) {
				state.trubaWizRunning = false;
				ui.addNotification(null, E('p', 'Ошибка мастера настройки: ' + (err ? err.message : '')), 'danger');
				if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			});
		}
	}, state.trubaWizRunning
		? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Настройка...']
		: [icons.svg('zap', { class: 'obs-inline-icon' }), 'Создать секцию и переключить в Managed']);

	return E('section', { 'class': 'xui-card' }, utils.notNull([
		E('div', { 'class': 'xui-card-head' }, [
			E('div', { 'class': 'xui-toolbar-left' }, [
				E('span', {}, 'Мастер первичной настройки truba-proxy'),
				E('span', { 'class': 'xui-tag net' }, 'Быстрый старт')
			]),
			E('button', {
				'type': 'button',
				'class': 'xui-btn sm ghost',
				'click': function() {
					state.trubaWizCollapsed = !state.trubaWizCollapsed;
					if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
				}
			}, state.trubaWizCollapsed ? 'Развернуть мастер' : 'Свернуть')
		]),
		state.trubaWizCollapsed ? null : E('div', { 'class': 'xui-card-body xui-form' }, [
			E('div', { 'class': 'xui-card-sub' },
				'Вставьте ссылку вашего прокси-узла (VLESS/REALITY/XHTTP/Hysteria2) или подписки, отметьте сервисы для обхода, и мастер автоматически создаст узел, секцию маршрутизации и подготовит Managed-режим.'),
			E('div', { 'class': 'obs-px-field' }, [
				E('label', { 'class': 'obs-px-field-label' }, 'Шаг 1: Ссылка узла или URL подписки'),
				uriIn
			]),
			E('div', { 'class': 'obs-px-field' }, [
				E('label', { 'class': 'obs-px-field-label' }, 'Шаг 2: Сервисы для проксирования (РФ трафик пойдёт напрямую)'),
				chipsHost
			]),
			E('div', { 'class': 'xui-toolbar' }, [
				E('span', {}),
				runWizBtn
			])
		])
	]));
}

function buildProxyCoreSettingsPanel(ctx, helpers) {
	var h = helpers || {};
	var state = ctx.state || {};
	var hasTruba = state.trubaAvailable === true;
	var container = E('div', {
		'id': 'sm-proxy-core-settings-panel',
		'class': 'xui-wrap'
	});
	if (!hasTruba) {
		var detectError = (typeof truba_api.getLastDetectError === 'function') ? truba_api.getLastDetectError() : null;
		var aclIssue = detectError && String(detectError).indexOf('Access denied') >= 0;
		var retryBtn = E('button', {
			'type': 'button',
			'class': 'xui-btn sm',
			'click': function() {
				if (typeof h.retryTrubaDetection !== 'function') return;
				retryBtn.disabled = true;
				retryBtn.textContent = 'Проверка...';
				Promise.resolve(h.retryTrubaDetection()).then(function() {
					retryBtn.disabled = false;
					retryBtn.textContent = 'Проверить снова';
				});
			}
		}, 'Проверить снова');
		container.appendChild(E('div', { 'class': 'xui-alert warn' }, utils.notNull([
			E('div', {}, 'truba-proxy недоступен: пакет не установлен или RPC ещё не отвечает. Управление ядром, перехватом, Geofiles и DNS станет доступно после успешной проверки.'),
			E('div', { 'style': 'margin-top:6px;color:var(--obs-text3);' }, aclIssue
				? 'Сессия LuCI была создана до установки truba-proxy или до регистрации его RPC. Выйдите из LuCI и войдите снова, затем откройте эту страницу.'
				: 'Если установка только что завершилась, подождите несколько секунд — проверка также повторяется автоматически каждые 10 секунд.'),
			detectError ? E('div', { 'class': 'obs-mono', 'style': 'margin-top:6px;font-size:var(--obs-text-xs);word-break:break-word;' }, 'RPC: ' + detectError) : null,
			E('div', { 'style': 'margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;' }, utils.notNull([
				retryBtn,
				aclIssue ? E('a', { 'class': 'xui-btn sm', 'href': '/cgi-bin/luci/admin/logout' }, 'Выйти из LuCI') : null
			]))
		])));
		return container;
	}

	if (!state.trubaConfig && !state.trubaConfigLoading && typeof h.fetchTrubaConfig === 'function')
		h.fetchTrubaConfig(false);
	if (!state.trubaStatus && !state.trubaStatusLoading && typeof h.fetchTrubaStatus === 'function')
		h.fetchTrubaStatus(false);

	var cfg = state.trubaConfig || {};
	if (!Array.isArray(cfg.system_interfaces) && !state.trubaSysIfaces && !state.trubaSysIfacesLoading && typeof truba_api.getSystemInterfaces === 'function') {
		state.trubaSysIfacesLoading = true;
		truba_api.getSystemInterfaces().then(function(res) {
			state.trubaSysIfacesLoading = false;
			if (res && Array.isArray(res.interfaces)) state.trubaSysIfaces = res.interfaces;
			else if (Array.isArray(res)) state.trubaSysIfaces = res;
			else state.trubaSysIfaces = [];
			var isFocused = (typeof h.isFormControlFocused === 'function' && h.isFormControlFocused(container)) ||
				(ctx && typeof ctx.isFormControlFocused === 'function' && ctx.isFormControlFocused(container));
			var modalOpen = !!(ctx && typeof ctx.hasOpenModal === 'function' && ctx.hasOpenModal());
			if (!isFocused && !modalOpen && typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
		}).catch(function() {
			state.trubaSysIfacesLoading = false;
			state.trubaSysIfaces = [];
		});
	}

	var g = cfg.global || {};
	var st = state.trubaStatus || truba_api.getLastStatus() || {};
	var outs = Array.isArray(cfg.outbounds) ? cfg.outbounds : [];
	var subs = Array.isArray(cfg.subscriptions) ? cfg.subscriptions : [];
	var secs = Array.isArray(cfg.sections) ? cfg.sections : [];

	if (!state.trubaGlobalDraft || state.trubaGlobalDraftSyncSeq !== state.trubaConfigSeq) {
		state.trubaGlobalDraftSyncSeq = state.trubaConfigSeq;
		state.trubaGlobalDraft = {
			mode: 'managed',
			enabled: g.enabled !== '0' && g.enabled !== false && g.enabled !== 0 ? '1' : '0',
			engine: g.engine || 'auto',
			low_ram_mode: g.low_ram_mode || 'auto',
			gomemlimit: g.gomemlimit != null ? String(g.gomemlimit) : 'auto',
			source_ifaces: asStringArray(g.source_ifaces, ['br-lan']),
			wan_iface: String(g.wan_iface || ''),
			restart_on_wan_up: g.restart_on_wan_up !== '0' && g.restart_on_wan_up !== false && g.restart_on_wan_up !== 0 ? '1' : '0',
			skip_dnsmasq: (g.skip_dnsmasq === '1' || g.skip_dnsmasq === true || g.skip_dnsmasq === 1) ? '1' : '0',
			intercept_scope: g.intercept_scope === 'all' ? 'all' : 'selective',
			intercept_mode: g.intercept_mode || 'tproxy',
			tun_iface: g.tun_iface || 'singtun0',
			tun_stack: g.tun_stack || 'mixed',
			tun_auto_stack: g.tun_auto_stack || 'system',
			tun_multi_queue: (g.tun_multi_queue === true || String(g.tun_multi_queue) === '1') ? '1' : '0',
			udp_nat_max: String(g.udp_nat_max || '0'),
			tun_auto_nfqueue: String(g.tun_auto_nfqueue || '0'),
			tun_auto_strict_route: (g.tun_auto_strict_route === '1' || g.tun_auto_strict_route === true || g.tun_auto_strict_route === 1) ? '1' : '0',
			tun_auto_table_index: (g.tun_auto_table_index != null && String(g.tun_auto_table_index).trim() !== '') ? String(g.tun_auto_table_index).trim() : '107',
			tun_auto_rule_index: (g.tun_auto_rule_index != null && String(g.tun_auto_rule_index).trim() !== '') ? String(g.tun_auto_rule_index).trim() : '9000',
			tun_auto_fallback_rule_index: (g.tun_auto_fallback_rule_index != null && String(g.tun_auto_fallback_rule_index).trim() !== '') ? String(g.tun_auto_fallback_rule_index).trim() : '32768',
			tun_auto_input_mark: (g.tun_auto_input_mark != null && String(g.tun_auto_input_mark).trim() !== '') ? String(g.tun_auto_input_mark).trim() : '0x10',
			tun_auto_output_mark: (g.tun_auto_output_mark != null && String(g.tun_auto_output_mark).trim() !== '') ? String(g.tun_auto_output_mark).trim() : '0x40',
			tun_auto_reset_mark: (g.tun_auto_reset_mark != null && String(g.tun_auto_reset_mark).trim() !== '') ? String(g.tun_auto_reset_mark).trim() : '0x80',
			tun_auto_exclude_ifaces: Array.isArray(g.tun_auto_exclude_ifaces) ? g.tun_auto_exclude_ifaces.join(', ') : String(g.tun_auto_exclude_ifaces || ''),
			tun_auto_exclude_address: Array.isArray(g.tun_auto_exclude_address) ? g.tun_auto_exclude_address.join(', ') : String(g.tun_auto_exclude_address || ''),
			tun_auto_exclude_mptcp: (g.tun_auto_exclude_mptcp === '1' || g.tun_auto_exclude_mptcp === true || g.tun_auto_exclude_mptcp === 1) ? '1' : '0',
			tproxy_port: g.tproxy_port || '10805',
			clash_api_listen: g.clash_api_listen || '127.0.0.1:9090',
			clash_api_secret: g.clash_api_secret || '',
			dns_mode: g.dns_mode || 'fakeip',
			fakeip_range: g.fakeip_range || '198.18.0.0/15',
			dns_hijack: g.dns_hijack !== '0' ? '1' : '0',
			block_doh: g.block_doh !== '0' ? '1' : '0',
			block_quic_on_proxy: g.block_quic_on_proxy === '1' ? '1' : '0',
			ipv6_mode: g.ipv6_mode || 'prefer_v4',
			remote_dns: g.remote_dns || 'https://1.1.1.1/dns-query',
			local_dns: g.local_dns || 'udp://192.168.1.1',
			bootstrap_dns: g.bootstrap_dns || '1.1.1.1',
			geo_storage: g.geo_storage || 'flash',
			geo_custom_dir: g.geo_custom_dir || '',
			auto_update_enabled: configFlagEnabled(g.auto_update_enabled) ? '1' : '0',
			auto_update_geofiles: configFlagEnabled(g.auto_update_geofiles) ? '1' : '0',
			auto_update_rulesets: configFlagEnabled(g.auto_update_rulesets) ? '1' : '0',
			auto_update_subs: configFlagEnabled(g.auto_update_subs) ? '1' : '0',
			auto_update_cron: g.auto_update_cron || '0 4 * * *',
			github_mirror_mode: g.github_mirror_mode || 'auto',
			github_mirror_custom: g.github_mirror_custom || '',
			geo_update_outbound: g.geo_update_outbound || '',
			ru_direct_source: g.ru_direct_source || 'auto',
			catalog_default_source: g.catalog_default_source || 'auto',
			catalog_enabled_sources: Array.isArray(g.catalog_enabled_sources)
				? g.catalog_enabled_sources.filter(Boolean)
				: (g.catalog_enabled_sources ? String(g.catalog_enabled_sources).split(/[\s,]+/).filter(Boolean) : []),
			watchdog_enabled: g.watchdog_enabled !== '0' ? '1' : '0',
			offload_mode: normalizeOffloadMode(g.offload_mode),
			tcp_fast_open: (g.tcp_fast_open === '1' || g.tcp_fast_open === true || g.tcp_fast_open === 1) ? '1' : '0',
			udp_fragment: (g.udp_fragment === '1' || g.udp_fragment === true || g.udp_fragment === 1) ? '1' : '0',
			tcp_multi_path: (g.tcp_multi_path === '1' || g.tcp_multi_path === true || g.tcp_multi_path === 1) ? '1' : '0',
			tun_mtu: (g.tun_mtu != null && String(g.tun_mtu).trim() !== '') ? String(g.tun_mtu).trim() : '1500',
			router_traffic_mode: (g.router_traffic_mode === 'direct' || g.router_traffic_mode === 'proxy') ? g.router_traffic_mode : 'sections',
			router_traffic_outbound: String(g.router_traffic_outbound || ''),
			router_bypass_lan: g.router_bypass_lan !== '0' && g.router_bypass_lan !== false && g.router_bypass_lan !== 0 ? '1' : '0',
			router_bypass_ports: Array.isArray(g.router_bypass_ports) ? g.router_bypass_ports.join(', ') : String(g.router_bypass_ports || '')
		};
		state.trubaGlobalBaseline = cloneGlobalDraft(state.trubaGlobalDraft);
	}

	var draft = state.trubaGlobalDraft;
	if (!state.trubaGlobalBaseline) state.trubaGlobalBaseline = cloneGlobalDraft(draft);
	var baseline = state.trubaGlobalBaseline;
	if (!Array.isArray(draft.source_ifaces)) draft.source_ifaces = asStringArray(draft.source_ifaces, ['br-lan']);
	if (draft.intercept_scope !== 'all' && draft.intercept_scope !== 'selective') draft.intercept_scope = 'selective';
	if (draft.wan_iface == null) draft.wan_iface = '';
	if (!draft.router_traffic_mode) draft.router_traffic_mode = 'sections';
	if (draft.router_traffic_outbound == null) draft.router_traffic_outbound = '';
	if (draft.router_bypass_lan == null) draft.router_bypass_lan = '1';
	if (draft.router_bypass_ports == null) draft.router_bypass_ports = '';
	draft.offload_mode = normalizeOffloadMode(draft.offload_mode);
	if (draft.tcp_fast_open == null) draft.tcp_fast_open = '0';
	if (draft.udp_fragment == null) draft.udp_fragment = '0';
	if (draft.tcp_multi_path == null) draft.tcp_multi_path = '0';
	if (draft.tun_mtu == null || String(draft.tun_mtu).trim() === '') draft.tun_mtu = '1500';

	function normScalar(v) {
		if (v === true) return '1';
		if (v === false) return '0';
		return String(v == null ? '' : v).trim();
	}

	function isFieldDirty(key) {
		if (!key) return false;
		var cur = draft[key];
		var base = baseline[key];
		if (Array.isArray(cur) || Array.isArray(base)) {
			var a = asStringArray(cur).slice().sort();
			var b = asStringArray(base).slice().sort();
			if (a.length !== b.length) return true;
			for (var i = 0; i < a.length; i++) {
				if (a[i] !== b[i]) return true;
			}
			return false;
		}
		return normScalar(cur) !== normScalar(base);
	}

	function getDirtyKeys() {
		var keys = {};
		Object.keys(baseline).forEach(function(k) { keys[k] = true; });
		Object.keys(draft).forEach(function(k) { keys[k] = true; });
		return Object.keys(keys).filter(function(k) { return isFieldDirty(k); });
	}

	function openCoreProfile() {
		if (getDirtyKeys().length) {
			ui.addNotification(null, E('p', 'Сохраните или сбросьте правки перед автонастройкой. Подбор проверяет сохранённую конфигурацию.'), 'warning');
			return;
		}
		var configSeq = state.trubaConfigSeq;
		var modeLabels = { tproxy: 'TPROXY', tun: 'TUN Manual', tun_auto: 'TUN Auto Redirect' };
		var dnsLabels = { fakeip: 'FakeIP', realip: 'RealIP' };
		var fields = {
			intercept_mode: 'Способ перехвата', dns_mode: 'Ответы DNS', tun_mtu: 'MTU TUN',
			tun_stack: 'Стек TUN Manual', tun_auto_stack: 'Стек TUN Auto'
		};
		var proposed = {};
		var dns = E('select', { 'class': 'xui-select obs-inp obs-set-select', 'aria-label': 'Предпочтение DNS' }, [
			E('option', { 'value': 'auto' }, 'Авто'),
			E('option', { 'value': 'fakeip' }, 'FakeIP'),
			E('option', { 'value': 'realip' }, 'RealIP')
		]);
		var output = E('div', { 'aria-live': 'polite' });
		var calculate = E('button', { 'type': 'button', 'class': 'xui-btn' }, 'Рассчитать');
		var use = E('button', { 'type': 'button', 'class': 'xui-btn primary', 'disabled': 'disabled' }, 'Перенести в настройки');
		var modal = ui_kit.openDialog({
			title: 'Автонастройка ядра',
			content: [
				E('p', {}, 'Подбор учитывает возможности роутера, сохранённый охват перехвата и правила. В режиме «Авто» сохраняется текущий тип DNS, если он совместим.'),
				ui_kit.formRow('Предпочтение DNS', dns),
				output
			],
			footer: [calculate, use]
		});

		function displayValue(key, value) {
			if (key === 'intercept_mode') return modeLabels[value] || value;
			if (key === 'dns_mode') return dnsLabels[value] || value;
			return value;
		}

		function calculateProfile() {
			proposed = {};
			use.disabled = true;
			calculate.disabled = true;
			dns.disabled = true;
			dom.content(output, E('p', {}, 'Проверка возможностей роутера…'));
			truba_api.runTrackedAction('core-profile', {
				params: { dns: dns.value },
				initialMessage: 'Проверка возможностей роутера…',
				onProgress: function(progress) {
					if (progress.message) output.textContent = progress.message;
				}
			}).then(function(res) {
				if (!res || (!res.facts && res.ok !== true)) {
					throw new Error((res && (res.detail || res.error)) || 'Пустой ответ от роутера');
				}
				var facts = res.facts || {};
				var profile = res.profile || {};
				var hardware = [
					facts.singbox ? 'sing-box ' + facts.singbox : '',
					facts.linux ? 'Linux ' + facts.linux : '',
					facts.mem_total_kb ? Math.round(facts.mem_total_kb / 1024) + ' МиБ ОЗУ' : '',
					facts.low_ram ? 'Low-RAM' : '',
					facts.gomemlimit ? 'GOMEMLIMIT=' + facts.gomemlimit : '',
					facts.uplink ? facts.uplink.iface + ' MTU ' + facts.uplink.mtu : ''
				].filter(Boolean).join(' · ');
				var nodes = hardware ? [E('p', { 'class': 'obs-px-field-hint' }, hardware)] : [];
				var changes = Object.keys(fields).filter(function(key) {
					return res.changes && typeof res.changes[key] === 'string' && draft[key] !== res.changes[key];
				});
				if (res.ok === true && profile.mode) {
					nodes.push(E('p', {}, [
						modeLabels[profile.mode] || profile.mode, ' · ', dnsLabels[profile.dns] || profile.dns,
						profile.scope === 'all' ? ' · полный перехват' : ' · выборочный перехват',
						profile.stack ? ' · ' + profile.stack + ' · MTU ' + profile.mtu : ''
					]));
					if (changes.length) {
						nodes.push(E('ul', {}, changes.map(function(key) {
							proposed[key] = res.changes[key];
							return E('li', {}, fields[key] + ' · ' + displayValue(key, draft[key]) + ' → ' + displayValue(key, proposed[key]));
						})));
						nodes.push(E('p', { 'class': 'obs-px-field-hint' }, 'После переноса можно проверить значения и нажать «Сохранить и применить».'));
					} else {
						nodes.push(E('p', {}, 'Текущие значения уже соответствуют профилю.'));
					}
					use.disabled = changes.length === 0;
				} else {
					nodes.push(E('p', { 'class': 'xui-alert err' }, res.detail || res.error || 'Не удалось подобрать профиль.'));
				}
				if (Array.isArray(res.rejected) && res.rejected.length) {
					nodes.push(E('details', { 'open': res.ok ? null : '' }, [
						E('summary', {}, 'Почему другие варианты не подошли'),
						E('ul', {}, res.rejected.map(function(item) {
							return E('li', {}, (modeLabels[item.mode] || item.mode) + ' / ' + (dnsLabels[item.dns] || item.dns) + ' · ' + item.detail);
						}))
					]));
				}
				if (Array.isArray(res.warnings) && res.warnings.length) {
					nodes.push(E('details', { 'open': changes.indexOf('dns_mode') >= 0 ? '' : null }, [
						E('summary', {}, 'Замечания к профилю'),
						E('ul', {}, res.warnings.map(function(message) { return E('li', {}, message); }))
					]));
				}
				dom.content(output, nodes);
			}).catch(function(err) {
				var message = err && err.message;
				if (message === 'invalid_job_op') message = 'Обновите пакет truba-proxy, чтобы включить автонастройку.';
				dom.content(output, E('p', { 'class': 'xui-alert err' }, message || 'Расчёт не выполнен.'));
			}).finally(function() {
				calculate.disabled = false;
				dns.disabled = false;
			});
		}

		dns.addEventListener('change', function() {
			proposed = {};
			use.disabled = true;
			output.textContent = 'Нажмите «Рассчитать», чтобы проверить выбранный режим DNS.';
		});
		calculate.addEventListener('click', calculateProfile);
		use.addEventListener('click', function() {
			if (configSeq !== state.trubaConfigSeq || draft !== state.trubaGlobalDraft || getDirtyKeys().length) {
				dom.content(output, E('p', { 'class': 'xui-alert warn' }, 'Конфигурация изменилась во время подбора. Откройте автонастройку заново.'));
				use.disabled = true;
				calculate.disabled = true;
				return;
			}
			Object.assign(draft, proposed);
			modal.close();
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
		});
		calculateProfile();
	}

	var footerStatusHost = E('div', { 'class': 'xui-toolbar-left' });

	function syncDirtyUi() {
		var dirtyKeys = getDirtyKeys();
		var dirtyCount = dirtyKeys.length;

		var rows = container.querySelectorAll('[data-setting-key]');
		for (var i = 0; i < rows.length; i++) {
			var row = rows[i];
			var rawKey = row.getAttribute('data-setting-key') || '';
			var rowKeys = rawKey.split(',').map(function(s) { return s.trim(); }).filter(Boolean);
			var dirty = rowKeys.some(isFieldDirty);
			if (dirty) row.setAttribute('data-dirty', 'true');
			else row.removeAttribute('data-dirty');
			row.classList.toggle('xui-field-dirty', dirty);
			var dot = row.querySelector('.xui-dirty-dot');
			if (dot) dot.hidden = !dirty;
		}

		var cards = container.querySelectorAll('[data-card-keys]');
		for (var j = 0; j < cards.length; j++) {
			var cardHead = cards[j];
			var cKeys = String(cardHead.getAttribute('data-card-keys') || '').split(',').map(function(s) { return s.trim(); }).filter(Boolean);
			var cCount = 0;
			for (var k = 0; k < cKeys.length; k++) {
				if (isFieldDirty(cKeys[k])) cCount++;
			}
			var badge = cardHead.querySelector('.xui-dirty-badge');
			if (badge) {
				if (cCount > 0) {
					badge.hidden = false;
					badge.replaceChildren(
						E('span', { 'class': 'xui-dirty-dot', 'aria-hidden': 'true' }),
						document.createTextNode(cCount + ' изм.')
					);
				} else {
					badge.hidden = true;
					badge.textContent = '';
				}
			}
		}

		footerStatusHost.innerHTML = '';
		if (dirtyCount > 0) {
			footerStatusHost.appendChild(E('span', { 'class': 'xui-dirty-badge' }, [
				E('span', { 'class': 'xui-dirty-dot', 'aria-hidden': 'true' }),
				'Изменено параметров: ' + dirtyCount
			]));
			footerStatusHost.appendChild(E('button', {
				'type': 'button',
				'class': 'xui-btn sm ghost',
				'title': 'Отменить все несохранённые изменения на странице Настройки',
				'click': function() {
					state.trubaGlobalDraft = cloneGlobalDraft(state.trubaGlobalBaseline);
					if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
				}
			}, 'Сбросить'));
		} else {
			footerStatusHost.appendChild(E('span', { 'class': 'obs-px-field-hint' }, 'Все изменения сохранены'));
		}
	}

	function setCoreFieldError(input, errorEl, message) {
		var msg = String(message || '');
		errorEl.textContent = msg;
		errorEl.hidden = !msg;
		if (msg) input.setAttribute('aria-invalid', 'true');
		else input.removeAttribute('aria-invalid');
	}

	function wrapCoreControl(input, errorEl, hintEl) {
		return E('div', { 'class': 'obs-px-field obs-px-validated-field' }, utils.notNull([input, hintEl, errorEl]));
	}

	// Show Primary Setup Wizard if external & no outbounds/subs/sections yet
	if ((g.mode || 'external') === 'external' && outs.length === 0 && subs.length === 0 && secs.length === 0) {
		container.appendChild(buildSetupWizardEl(ctx, h));
	}

	// Conflicts warning box
	var conflicts = Array.isArray(st.conflicts) ? st.conflicts.filter(function(c) { return c && c.active; }) : [];
	if (conflicts.length > 0) {
		container.appendChild(E('div', { 'class': 'xui-alert warn', 'style': 'justify-content:space-between;align-items:center;flex-wrap:wrap;' }, [
			E('div', { 'style': 'flex:1 1 320px;min-width:0;' }, [
				E('div', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;margin-bottom:2px;' },
					'Обнаружены активные сторонние прокси-сервисы (' + conflicts.map(function(c) { return c.service; }).join(', ') + ')'),
				E('div', { 'style': 'font-size:var(--xui-text-xs);opacity:.9;' },
					'Перед включением Managed-режима truba-proxy рекомендуется остановить конкурирующий сервис, чтобы избежать конфликта портов TPROXY/TUN и таблиц nftables. Настройки стороннего сервиса не удаляются.')
			]),
			E('div', { 'class': 'xui-toolbar-right' }, conflicts.map(function(c) {
				return E('button', {
					'type': 'button',
					'class': 'xui-btn primary',
					'click': function(ev) {
						var btn = ev.currentTarget;
						if (btn) btn.disabled = true;
						truba_api.stopConflictingService(c.service).then(function(res) {
							if (btn) btn.disabled = false;
							if (!res || res.ok !== true) {
								ui.addNotification(null, E('p', 'Не удалось остановить ' + c.service + ': ' + ((res && (res.error || res.message)) || 'некорректный ответ')), 'warning');
							} else {
								ui.addNotification(null, E('p', 'Сервис ' + c.service + ' остановлен'), 'info');
							}
							if (typeof h.fetchTrubaStatus === 'function') h.fetchTrubaStatus(true);
						}).catch(function(err) {
							if (btn) btn.disabled = false;
							ui.addNotification(null, E('p', 'Ошибка остановки ' + c.service + ': ' + (err ? err.message : '')), 'danger');
						});
					}
				}, 'Остановить сервис ' + c.service);
			}))
		]));
	}

	// Interception, Engine & Offload controls
	var hasEngineInfo = !!(st.engine && typeof st.engine === 'object');
	var engInfo = hasEngineInfo ? st.engine : {};
	var engVersion = engInfo.version ? String(engInfo.version).trim() : '';
	var engVersionLabel = engVersion ? (/^v/i.test(engVersion) ? engVersion : 'v' + engVersion) : '';
	var engVariant = String(engInfo.engine_variant || 'sing-box');
	var engPath = String(engInfo.path || '');
	var memMb = st.mem_total_kb ? Math.round(Number(st.mem_total_kb) / 1024) : null;
	var flashFreeKb = (st.flash_free_kb != null && Number(st.flash_free_kb) >= 0) ? Number(st.flash_free_kb) : null;
	var flashFreeMb = flashFreeKb != null ? Math.round(flashFreeKb / 1024) : null;
	var effGomem = st.gomemlimit_effective != null ? String(st.gomemlimit_effective).trim() : '';
	var offloadData = (st.offload && typeof st.offload === 'object') ? st.offload : null;

	function getEngineUpdatesState() {
		return [state.trubaEngineUpdates, st.engine_updates].filter(function(check) {
			return check && (!check.installed_variant || check.installed_variant === engVariant) &&
				(!check.installed_version || check.installed_version === engVersion) &&
				(!check.installed_release || check.installed_release === engInfo.release);
		}).sort(function(a, b) { return b.checked_at - a.checked_at; })[0] || null;
	}

	function latestEngineVersion(upd, id) {
		if (!upd) return '';
		if (id.indexOf('podkop-engine') === 0 && upd.latest_tag) return upd.latest_tag;
		return upd.latest_version || upd.latest_tag || '';
	}

	function getEffectiveScopeMeta() {
		var eff = String(st.effective_scope || '').trim();
		var effReason = String(st.effective_scope_reason || '').trim();
		var suffixParts = [];
		if (st.proxy_cidrs_count != null) suffixParts.push('CIDR: ' + st.proxy_cidrs_count);
		if (st.nftset_domains_count != null) suffixParts.push('nftset: ' + st.nftset_domains_count);
		var extra = suffixParts.length ? (' (' + suffixParts.join(', ') + ')') : '';
		var reasonSuffix = effReason ? (' — ' + effReason) : '';
		if (eff === 'selective_fakeip')
			return { label: 'Fast Path · FakeIP', cls: 'direct', title: 'Активный режим: Selective Fast Path (FakeIP)' + extra };
		if (eff === 'selective_realip_nftset')
			return { label: 'Fast Path · RealIP nftset', cls: 'direct', title: 'Активный режим: Selective Fast Path (RealIP через dnsmasq nftset)' + extra };
		if (eff === 'selective_realip_ru_bypass')
			return { label: 'Fast Path · RU Bypass', cls: 'net', title: 'Активный режим: Selective Fast Path с обходом RU-префиксов' + extra + reasonSuffix };
		if (eff === 'all_fallback')
			return { label: 'Full TPROXY (Fallback)', cls: 'warn', title: 'Включён fallback на полный перехват трафика через sing-box' + extra + reasonSuffix };
		if (eff === 'all')
			return { label: 'Full TPROXY', cls: 'net', title: 'Весь трафик направляется через sing-box (Sniff)' + extra };
		return draft.intercept_scope === 'all'
			? { label: 'Full TPROXY', cls: 'net', title: 'Выбран полный перехват всего трафика через sing-box' }
			: { label: 'Fast Path', cls: 'direct', title: 'Выбран выборочный Fast Path перехват' };
	}

	// Top 4-Card Summary Strip
	var summaryGrid = E('div', { 'class': 'sm-px-set-summary-grid' });
	function renderSummaryStrip() {
		var updates = getEngineUpdatesState();
		var uItems = (updates && updates.items && typeof updates.items === 'object') ? updates.items : {};
		var activeUpd = (hasEngineInfo && engInfo.found && uItems[engVariant]) ? uItems[engVariant] : null;
		var hasActiveUpdate = !!(activeUpd && activeUpd.update_available === true);
		var engPillCls = !hasEngineInfo ? 'muted' : (!engInfo.found ? 'block' : (hasActiveUpdate ? 'warn' : 'direct'));
		var engPillText = !hasEngineInfo
			? 'Загрузка'
			: (!engInfo.found
				? 'Не найден'
				: (hasActiveUpdate ? ('Обновление → ' + (latestEngineVersion(activeUpd, engVariant) || 'новое')) : 'Установлен'));
		var engValText = !hasEngineInfo
			? 'Загрузка…'
			: (engInfo.found ? (engVariant + (engVersionLabel ? ' ' + engVersionLabel : '')) : 'Не установлен');
		var engSubText = (draft.engine === 'auto' ? 'Автовыбор' : ('Выбран: ' + draft.engine)) + (engPath ? (' · ' + engPath) : '');

		var effMeta = getEffectiveScopeMeta();
		var isTunAutoMode = draft.intercept_mode === 'tun_auto';
		var isTunMode = draft.intercept_mode === 'tun';
		var activeModeStr = String(st.active_intercept_mode || (st.running ? st.intercept_mode : '') || '').trim();
		var interceptValText = isTunAutoMode
			? ('TUN Auto · ' + (draft.tun_iface || 'singtun0'))
			: (isTunMode
				? ('TUN · ' + (draft.tun_iface || 'singtun0'))
				: ('TPROXY :' + (draft.tproxy_port || '10805')));
		var interceptSubText = isTunAutoMode
			? ('Стек: ' + (draft.tun_auto_stack || 'system') + ' · MTU ' + (draft.tun_mtu || '1500') + (activeModeStr && activeModeStr !== draft.intercept_mode ? (' · активно: ' + activeModeStr) : ''))
			: (isTunMode
				? ('Стек: ' + (draft.tun_stack || 'mixed') + ' · MTU ' + (draft.tun_mtu || '1500'))
				: ('fwmark ' + (st.mark_mask || '0x000000ff') + ' · IPv6: ' + (draft.ipv6_mode || 'prefer_v4')));

		var offVerdict = describeOffloadVerdict(offloadData);
		var offValText = 'Стандарт (CPU)';
		if (offloadData) {
			if (offloadData.fw_hw || offloadData.fw4_hw_flag) offValText = 'HW + SW Offload';
			else if (offloadData.fw_sw || offloadData.fw4_flowtable) offValText = 'SW Flow Offload';
		} else {
			offValText = draft.offload_mode === 'off' ? 'Отключён' : 'Нет телеметрии';
		}
		var offSubParts = [];
		if (offloadData && offloadData.hw_crypto_label) offSubParts.push(String(offloadData.hw_crypto_label));
		else if (offloadData && offloadData.hw_crypto) offSubParts.push(String(offloadData.hw_crypto));
		else offSubParts.push('Режим: ' + (draft.offload_mode || 'auto'));
		if (offloadData && offloadData.offload_conns != null && Number(offloadData.offload_conns) > 0)
			offSubParts.push('потоков: ' + offloadData.offload_conns);

		var ramPillCls = st.low_ram_effective ? 'warn' : (memMb != null ? 'direct' : 'muted');
		var ramPillText = st.low_ram_effective ? 'Low-RAM (GOGC=20)' : (memMb != null ? 'Стандарт RAM' : '—');
		var resValText = (memMb != null ? (memMb + ' МБ RAM') : 'RAM —') + ' · ' + (flashFreeMb != null ? (flashFreeMb + ' МБ Flash') : 'Flash —');
		var resSubText = 'GOMEMLIMIT: ' + (effGomem || draft.gomemlimit || 'auto') + (st.arch ? (' · ' + st.arch) : '');

		summaryGrid.replaceChildren(
			E('div', { 'class': 'sm-px-set-summary-card' }, [
				E('div', { 'class': 'sm-px-set-summary-head' }, [
					E('span', { 'class': 'sm-px-set-summary-label' }, [icons.svg('server', { size: 13, class: 'obs-inline-icon' }), 'Движок']),
					E('span', { 'class': 'xui-tag ' + engPillCls }, engPillText)
				]),
				E('div', { 'class': 'sm-px-set-summary-val', 'title': engValText }, engValText),
				E('div', { 'class': 'sm-px-set-summary-sub', 'title': engSubText }, engSubText)
			]),
			E('div', { 'class': 'sm-px-set-summary-card' }, [
				E('div', { 'class': 'sm-px-set-summary-head' }, [
					E('span', { 'class': 'sm-px-set-summary-label' }, [icons.svg('layers', { size: 13, class: 'obs-inline-icon' }), 'Перехват']),
					E('span', { 'class': 'xui-tag ' + effMeta.cls, 'title': effMeta.title }, effMeta.label)
				]),
				E('div', { 'class': 'sm-px-set-summary-val', 'title': interceptValText }, interceptValText),
				E('div', { 'class': 'sm-px-set-summary-sub', 'title': interceptSubText }, interceptSubText)
			]),
			E('div', { 'class': 'sm-px-set-summary-card' }, [
				E('div', { 'class': 'sm-px-set-summary-head' }, [
					E('span', { 'class': 'sm-px-set-summary-label' }, [icons.svg('zap', { size: 13, class: 'obs-inline-icon' }), 'Ускорение (Offload)']),
					E('span', { 'class': 'xui-tag ' + offVerdict.cls, 'title': (offloadData && offloadData.note) || '' }, offVerdict.label)
				]),
				E('div', { 'class': 'sm-px-set-summary-val', 'title': offValText }, offValText),
				E('div', { 'class': 'sm-px-set-summary-sub', 'title': offSubParts.join(' · ') }, offSubParts.join(' · '))
			]),
			E('div', { 'class': 'sm-px-set-summary-card' }, [
				E('div', { 'class': 'sm-px-set-summary-head' }, [
					E('span', { 'class': 'sm-px-set-summary-label' }, [icons.svg('sliders', { size: 13, class: 'obs-inline-icon' }), 'Ресурсы']),
					E('span', { 'class': 'xui-tag ' + ramPillCls }, ramPillText)
				]),
				E('div', { 'class': 'sm-px-set-summary-val', 'title': resValText }, resValText),
				E('div', { 'class': 'sm-px-set-summary-sub', 'title': resSubText }, resSubText)
			])
		);
	}
	renderSummaryStrip();
	container.appendChild(summaryGrid);

	var tunIfaceRow = null;
	var tunStackRow = null;
	var tunAutoStackRow = null;
	var multiQueueRow = null;
	var tunMtuInterceptRow = null;
	var tproxyPortRow = null;
	var tunAutoAdvCollapse = null;
	var interceptModeInfoHost = E('div', { 'style': 'display:flex;flex-direction:column;gap:6px;' });

	function renderInterceptModeInfo() {
		var fmtIssue = function(it) {
			if (!it) return '';
			if (typeof it === 'string') return it;
			var t = it.title ? String(it.title).trim() : '';
			var d = (it.detail || it.message) ? String(it.detail || it.message).trim() : '';
			if (t && d) return t + ': ' + d;
			return t || d || String(it.code || '');
		};
		var m = draft.intercept_mode || 'tproxy';
		var ma = (st.mode_availability && typeof st.mode_availability === 'object') ? st.mode_availability : {};
		var taCaps = (st.tun_auto_capabilities && typeof st.tun_auto_capabilities === 'object') ? st.tun_auto_capabilities : null;
		var savedPolicy = g.intercept_mode === 'tun_auto' &&
			!['intercept_scope', 'dns_mode', 'router_traffic_mode'].some(isFieldDirty);
		var taCompat = savedPolicy && st.tun_auto_compat;
		var activeMode = String(st.active_intercept_mode || (st.running ? (st.intercept_mode || '') : '')).trim();
		var modeDescMap = {
			tproxy: 'Прозрачный перехват TCP/UDP через nftables (TPROXY). Не создаёт виртуальный интерфейс, экономит RAM и поддерживает Low-RAM и полный набор Fast Path счётчиков.',
			tun: 'Ручной режим TUN: Observatory сам управляет таблицей inet truba_proxy, policy routing (table 106, fwmark 0x2) и правилами fw4.',
			tun_auto: 'Нативный режим sing-box (auto_route + auto_redirect): sing-box сам создаёт inet sing-box и хук fw4. Минимизирует дублирование правил; прямой трафик остаётся в ядре при selective FakeIP.'
		};
		var modeLabelMap = { tproxy: 'TPROXY', tun: 'TUN Manual', tun_auto: 'TUN Auto' };
		var availBadges = ['tproxy', 'tun', 'tun_auto'].map(function(k) {
			var info = ma[k];
			var avail = info ? (info.available !== false) : true;
			var activeHere = st.running && activeMode === k;
			var cls = activeHere ? 'direct' : (avail ? 'muted' : 'warn');
			var suffix = activeHere ? ' · активно' : (avail ? '' : ' · недоступен');
			var title = (info && Array.isArray(info.reasons) && info.reasons.length)
				? info.reasons.map(fmtIssue).filter(Boolean).join('; ')
				: (avail ? 'Режим поддерживается системой' : 'Недостаточно возможностей системы');
			return E('span', { 'class': 'xui-tag ' + cls, 'title': title }, modeLabelMap[k] + suffix);
		});

		var blocks = [];
		blocks.push(E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' }, availBadges.concat([
			st.running && activeMode && activeMode !== m
				? E('span', { 'class': 'xui-tag warn' }, 'Не применено (активно: ' + (modeLabelMap[activeMode] || activeMode) + ')')
				: null
		]).filter(Boolean)));
		blocks.push(E('div', { 'class': 'obs-set-desc', 'style': 'margin:0;color:var(--obs-text2);line-height:1.4;' }, modeDescMap[m] || ''));

		if (m === 'tun_auto') {
			var blockingMsgs = [];
			var warnMsgs = [];
			if (taCaps && taCaps.available === false && Array.isArray(taCaps.reasons)) {
				taCaps.reasons.forEach(function(r) { var s = fmtIssue(r); if (s) blockingMsgs.push('Система: ' + s); });
			}
			if (taCompat && Array.isArray(taCompat.blocking)) {
				taCompat.blocking.forEach(function(b) { var s = fmtIssue(b); if (s && blockingMsgs.indexOf('Система: ' + s) < 0 && blockingMsgs.indexOf(s) < 0) blockingMsgs.push(s); });
			}
			if (taCompat && Array.isArray(taCompat.warnings)) {
				taCompat.warnings.forEach(function(w) { var s = fmtIssue(w); if (s && warnMsgs.indexOf(s) < 0) warnMsgs.push(s); });
			}
			if (draft.intercept_scope === 'selective' && draft.dns_mode === 'realip') {
				var realipMsg = 'Selective + RealIP (dnsmasq nftset) несовместим с TUN Auto Redirect: переключите DNS на FakeIP или выберите полный перехват (или режим TPROXY / TUN Manual).';
				if (!blockingMsgs.some(function(x) { return x.indexOf('RealIP') >= 0 || x.indexOf('realip') >= 0; }))
					blockingMsgs.unshift(realipMsg);
			}
			if (st.low_ram_effective && !blockingMsgs.some(function(x) { return x.indexOf('Low-RAM') >= 0; })) {
				blockingMsgs.unshift('Профиль Low-RAM активен: для TUN Auto Redirect требуется отключить Low-RAM или использовать TPROXY.');
			}
			if (blockingMsgs.length) {
				blocks.push(E('div', { 'class': 'xui-alert err', 'style': 'margin:2px 0 0;' }, [
					icons.svg('alert', { size: 15, class: 'obs-inline-icon' }),
					E('div', { 'style': 'display:flex;flex-direction:column;gap:3px;' }, [
						E('strong', {}, 'Обнаружены несовместимости TUN Auto Redirect (применение будет заблокировано):')
					].concat(blockingMsgs.map(function(msg) {
						return E('div', { 'style': 'font-size:var(--xui-text-xs);' }, '• ' + msg);
					})))
				]));
			}
			if (warnMsgs.length) {
				blocks.push(E('div', { 'class': 'xui-alert warn', 'style': 'margin:2px 0 0;' }, [
					icons.svg('alert', { size: 15, class: 'obs-inline-icon' }),
					E('div', { 'style': 'display:flex;flex-direction:column;gap:3px;' }, warnMsgs.map(function(msg) {
						return E('div', { 'style': 'font-size:var(--xui-text-xs);' }, '• ' + msg);
					}))
				]));
			}
			if (!blockingMsgs.length && taCaps && taCaps.available !== false) {
				var kverStr = (taCaps.kernel && typeof taCaps.kernel === 'object') ? (taCaps.kernel.raw || '') : String(taCaps.kernel || '');
				var verInfo = (engInfo && engInfo.version ? ('sing-box v' + engInfo.version) : 'sing-box') +
					(kverStr ? (' · Linux ' + kverStr) : '') +
					(taCaps.has_nfqueue ? ' · nfqueue ✓' : ' · nfqueue нет (pre-match отключён)');
				blocks.push(E('div', { 'class': 'obs-px-field-hint' }, verInfo +
					(activeMode === 'tun_auto' && st.active_tun_stack ? ' · активный стек ' + st.active_tun_stack : '')));
			}
		}
		dom.content(interceptModeInfoHost, blocks);
	}

	function syncInterceptModeRows() {
		var isTun = draft.intercept_mode === 'tun';
		var isTunAuto = draft.intercept_mode === 'tun_auto';
		var isTunLike = isTun || isTunAuto;
		if (tunIfaceRow) tunIfaceRow.hidden = !isTunLike;
		if (tunStackRow) tunStackRow.hidden = !isTun;
		if (tunAutoStackRow) tunAutoStackRow.hidden = !isTunAuto;
		if (multiQueueRow) multiQueueRow.hidden = !isTunLike || (isTunAuto ? draft.tun_auto_stack : draft.tun_stack) !== 'native';
		if (tunMtuInterceptRow) tunMtuInterceptRow.hidden = !isTunLike;
		if (tproxyPortRow) tproxyPortRow.hidden = isTunLike;
		if (tunAutoAdvCollapse) tunAutoAdvCollapse.hidden = !isTunAuto;
		renderInterceptModeInfo();
	}

	var interceptSel = E('select', { 'class': 'xui-select obs-inp obs-set-select' }, [
		E('option', { 'value': 'tproxy', 'selected': draft.intercept_mode === 'tproxy' ? 'selected' : null }, 'TPROXY · nftables'),
		E('option', { 'value': 'tun', 'selected': draft.intercept_mode === 'tun' ? 'selected' : null }, 'TUN · TCP/UDP'),
		E('option', { 'value': 'tun_auto', 'selected': draft.intercept_mode === 'tun_auto' ? 'selected' : null }, 'TUN Auto · native')
	]);
	interceptSel.addEventListener('change', function() {
		draft.intercept_mode = interceptSel.value;
		syncInterceptModeRows();
		renderSummaryStrip();
		syncDirtyUi();
	});

	var tuningCaps = st.tun_auto_capabilities;

	function nativeStackOption(key) {
		return E('option', {
			'value': 'native',
			'selected': draft[key] === 'native' ? 'selected' : null,
			'disabled': tuningCaps && tuningCaps.sb_native_tun === false && draft[key] !== 'native' ? 'disabled' : null
		}, 'Нативный sing-tun (1.15+)');
	}

	function tuningNumber(key, maximum) {
		var input = E('input', {
			'type': 'number', 'class': 'xui-inp obs-inp obs-mono',
			'min': '0', 'max': String(maximum), 'value': draft[key]
		});
		input.addEventListener('input', function() {
			draft[key] = input.value;
			syncDirtyUi();
		});
		return input;
	}

	var udpNatMaxIn = tuningNumber('udp_nat_max', 2147483647);
	var nfqueueIn = tuningNumber('tun_auto_nfqueue', 65535);
	var tunAutoStackSel = E('select', { 'class': 'xui-select obs-inp obs-set-select' }, [
		E('option', { 'value': 'system', 'selected': draft.tun_auto_stack === 'system' ? 'selected' : null }, 'system (рекомендуется для Auto Redirect)'),
		E('option', { 'value': 'mixed', 'selected': draft.tun_auto_stack === 'mixed' ? 'selected' : null }, 'mixed (system TCP + gVisor UDP)'),
		E('option', { 'value': 'gvisor', 'selected': draft.tun_auto_stack === 'gvisor' ? 'selected' : null }, 'gvisor (userspace стек)'),
		nativeStackOption('tun_auto_stack')
	]);
	tunAutoStackSel.addEventListener('change', function() {
		draft.tun_auto_stack = tunAutoStackSel.value;
		syncInterceptModeRows();
		renderSummaryStrip();
		syncDirtyUi();
	});

	var tunAutoTableIn = E('input', { 'type': 'number', 'class': 'xui-inp obs-inp obs-mono', 'min': '100', 'max': '65000', 'value': draft.tun_auto_table_index });
	var tunAutoTableErr = E('div', { 'class': 'obs-px-field-error', 'role': 'alert', 'hidden': 'hidden' });
	tunAutoTableIn.addEventListener('input', function() {
		draft.tun_auto_table_index = tunAutoTableIn.value;
		if (tunAutoTableIn.getAttribute('aria-invalid') === 'true')
			setCoreFieldError(tunAutoTableIn, tunAutoTableErr, isValidIntInRange(draft.tun_auto_table_index, 100, 65000) ? '' : 'Индекс таблицы: 100–65000.');
		syncDirtyUi();
	});

	var tunAutoRuleIn = E('input', { 'type': 'number', 'class': 'xui-inp obs-inp obs-mono', 'min': '100', 'max': '32000', 'value': draft.tun_auto_rule_index });
	var tunAutoRuleErr = E('div', { 'class': 'obs-px-field-error', 'role': 'alert', 'hidden': 'hidden' });
	tunAutoRuleIn.addEventListener('input', function() {
		draft.tun_auto_rule_index = tunAutoRuleIn.value;
		if (tunAutoRuleIn.getAttribute('aria-invalid') === 'true')
			setCoreFieldError(tunAutoRuleIn, tunAutoRuleErr, isValidIntInRange(draft.tun_auto_rule_index, 100, 32000) ? '' : 'Приоритет ip rule: 100–32000.');
		syncDirtyUi();
	});

	var tunAutoFbRuleIn = E('input', { 'type': 'number', 'class': 'xui-inp obs-inp obs-mono', 'min': '32768', 'max': '65000', 'value': draft.tun_auto_fallback_rule_index });
	var tunAutoFbRuleErr = E('div', { 'class': 'obs-px-field-error', 'role': 'alert', 'hidden': 'hidden' });
	tunAutoFbRuleIn.addEventListener('input', function() {
		draft.tun_auto_fallback_rule_index = tunAutoFbRuleIn.value;
		if (tunAutoFbRuleIn.getAttribute('aria-invalid') === 'true')
			setCoreFieldError(tunAutoFbRuleIn, tunAutoFbRuleErr, isValidIntInRange(draft.tun_auto_fallback_rule_index, 32768, 65000) ? '' : 'Fallback rule: 32768–65000.');
		syncDirtyUi();
	});

	var tunAutoInMarkIn = E('input', { 'type': 'text', 'class': 'xui-inp obs-inp obs-mono', 'placeholder': '0x10', 'value': draft.tun_auto_input_mark });
	var tunAutoInMarkErr = E('div', { 'class': 'obs-px-field-error', 'role': 'alert', 'hidden': 'hidden' });
	tunAutoInMarkIn.addEventListener('input', function() { draft.tun_auto_input_mark = tunAutoInMarkIn.value; syncDirtyUi(); });

	var tunAutoOutMarkIn = E('input', { 'type': 'text', 'class': 'xui-inp obs-inp obs-mono', 'placeholder': '0x40', 'value': draft.tun_auto_output_mark });
	var tunAutoOutMarkErr = E('div', { 'class': 'obs-px-field-error', 'role': 'alert', 'hidden': 'hidden' });
	tunAutoOutMarkIn.addEventListener('input', function() { draft.tun_auto_output_mark = tunAutoOutMarkIn.value; syncDirtyUi(); });

	var tunAutoResetMarkIn = E('input', { 'type': 'text', 'class': 'xui-inp obs-inp obs-mono', 'placeholder': '0x80', 'value': draft.tun_auto_reset_mark });
	var tunAutoResetMarkErr = E('div', { 'class': 'obs-px-field-error', 'role': 'alert', 'hidden': 'hidden' });
	tunAutoResetMarkIn.addEventListener('input', function() { draft.tun_auto_reset_mark = tunAutoResetMarkIn.value; syncDirtyUi(); });

	var tunAutoExIfIn = E('input', { 'type': 'text', 'class': 'xui-inp obs-inp obs-mono', 'placeholder': 'wg0, tailscale0', 'value': draft.tun_auto_exclude_ifaces });
	tunAutoExIfIn.addEventListener('input', function() { draft.tun_auto_exclude_ifaces = tunAutoExIfIn.value; syncDirtyUi(); });

	var tunAutoExAddrIn = E('input', { 'type': 'text', 'class': 'xui-inp obs-inp obs-mono', 'placeholder': '10.10.0.0/16, 192.168.50.0/24', 'value': draft.tun_auto_exclude_address });
	tunAutoExAddrIn.addEventListener('input', function() { draft.tun_auto_exclude_address = tunAutoExAddrIn.value; syncDirtyUi(); });

	var tunIfaceIn = E('input', {
		'type': 'text',
		'class': 'xui-inp obs-inp obs-mono',
		'placeholder': 'singtun0',
		'value': draft.tun_iface
	});
	tunIfaceIn.addEventListener('input', function() {
		draft.tun_iface = tunIfaceIn.value;
		renderSummaryStrip();
		syncDirtyUi();
	});

	var tunStackSel = E('select', { 'class': 'xui-select obs-inp obs-set-select' }, [
		E('option', { 'value': 'mixed', 'selected': draft.tun_stack === 'mixed' ? 'selected' : null }, 'mixed (system TCP + gVisor UDP)'),
		E('option', { 'value': 'system', 'selected': draft.tun_stack === 'system' ? 'selected' : null }, 'system (ядро Linux — меньше RAM)'),
		E('option', { 'value': 'gvisor', 'selected': draft.tun_stack === 'gvisor' ? 'selected' : null }, 'gvisor (userspace стек)'),
		nativeStackOption('tun_stack')
	]);
	tunStackSel.addEventListener('change', function() {
		draft.tun_stack = tunStackSel.value;
		syncInterceptModeRows();
		renderSummaryStrip();
		syncDirtyUi();
	});

	var tproxyPortIn = E('input', {
		'type': 'number',
		'id': 'sm-proxy-tproxy-port',
		'data-focus-key': 'proxy-tproxy-port',
		'class': 'xui-inp obs-inp obs-mono',
		'min': '1',
		'max': '65535',
		'aria-describedby': 'sm-proxy-tproxy-port-error',
		'value': draft.tproxy_port
	});
	var tproxyPortError = E('div', { 'id': 'sm-proxy-tproxy-port-error', 'class': 'obs-px-field-error', 'role': 'alert', 'hidden': 'hidden' });
	tproxyPortIn.addEventListener('input', function() {
		draft.tproxy_port = tproxyPortIn.value;
		if (tproxyPortIn.getAttribute('aria-invalid') === 'true')
			setCoreFieldError(tproxyPortIn, tproxyPortError, isValidTcpPort(draft.tproxy_port) ? '' : 'Укажите целый порт от 1 до 65535.');
		renderSummaryStrip();
		syncDirtyUi();
	});

	// Single TUN MTU editor (shown inside Перехват трафика → TUN; preserved when switching to TPROXY)
	var tunMtuPresets = ['1500', '4064', '9000'];
	var tunMtuInterceptIn = E('input', {
		'type': 'number',
		'id': 'sm-proxy-tun-mtu',
		'data-focus-key': 'proxy-tun-mtu',
		'class': 'xui-inp obs-inp obs-mono',
		'min': '1280',
		'max': '9000',
		'placeholder': '1500',
		'aria-describedby': 'sm-proxy-tun-mtu-error',
		'value': draft.tun_mtu
	});
	var tunMtuInterceptError = E('div', { 'id': 'sm-proxy-tun-mtu-error', 'class': 'obs-px-field-error', 'role': 'alert', 'hidden': 'hidden' });
	var tunMtuChipEntries = [];

	function syncTunMtuChips() {
		var cur = String(draft.tun_mtu == null ? '' : draft.tun_mtu).trim();
		tunMtuChipEntries.forEach(function(item) {
			item.btn.setAttribute('aria-pressed', cur === item.val ? 'true' : 'false');
		});
	}

	function applyTunMtuValue(nextVal, sourceEl) {
		draft.tun_mtu = String(nextVal == null ? '' : nextVal);
		if (sourceEl !== tunMtuInterceptIn) tunMtuInterceptIn.value = draft.tun_mtu;
		if (tunMtuInterceptIn.getAttribute('aria-invalid') === 'true') {
			var errMsg = isValidTunMtu(draft.tun_mtu) ? '' : 'Укажите целое значение MTU от 1280 до 9000.';
			setCoreFieldError(tunMtuInterceptIn, tunMtuInterceptError, errMsg);
		}
		syncTunMtuChips();
		renderSummaryStrip();
		syncDirtyUi();
	}

	function buildTunMtuChipsHost() {
		return E('div', { 'class': 'xui-node-meta', 'style': 'margin-top:6px;' }, tunMtuPresets.map(function(val) {
			var btn = E('button', {
				'type': 'button',
				'class': 'xui-chip obs-mono',
				'aria-pressed': String(draft.tun_mtu).trim() === val ? 'true' : 'false',
				'click': function() {
					setCoreFieldError(tunMtuInterceptIn, tunMtuInterceptError, '');
					applyTunMtuValue(val, null);
				}
			}, val === '1500' ? '1500 (стандарт)' : (val === '4064' ? '4064 (gVisor/TUN)' : '9000 (Jumbo)'));
			tunMtuChipEntries.push({ val: val, btn: btn });
			return btn;
		}));
	}
	var tunMtuInterceptChipsHost = buildTunMtuChipsHost();
	syncTunMtuChips();

	tunMtuInterceptIn.addEventListener('input', function() { applyTunMtuValue(tunMtuInterceptIn.value, tunMtuInterceptIn); });

	// Engine Manager & Update Checker
	var engineCatalog = (Array.isArray(st.engine_catalog) && st.engine_catalog.length) ? st.engine_catalog : DEFAULT_ENGINE_CATALOG;
	if (!state.trubaEngineFilter) state.trubaEngineFilter = 'all';

	var engineInstallProgressEl = E('div', { 'class': 'sm-engine-progress', 'hidden': 'hidden', 'role': 'status', 'aria-live': 'polite' });
	var engineAutoToggleBtn = E('button', { 'type': 'button', 'class': 'xui-chip', 'aria-pressed': draft.engine === 'auto' ? 'true' : 'false' });
	var engineCheckUpdatesBtn = E('button', { 'type': 'button', 'class': 'xui-btn sm' });
	var engineLastCheckedEl = E('span', { 'class': 'obs-px-field-hint' });
	var engineFilterChipsHost = E('div', { 'class': 'sm-engine-filters' });
	var engineGridEl = E('div', { 'class': 'sm-engine-grid' });

	function stopEngineInstallPoll() {
		if (state.trubaEngineInstallTimer) {
			clearInterval(state.trubaEngineInstallTimer);
			state.trubaEngineInstallTimer = null;
		}
	}

	function syncEngineAutoToggle() {
		var isAuto = String(draft.engine || 'auto') === 'auto';
		engineAutoToggleBtn.setAttribute('aria-pressed', isAuto ? 'true' : 'false');
		engineAutoToggleBtn.classList.toggle('active', isAuto);
		var autoTargetLabel = (hasEngineInfo && engInfo.found) ? ('Авто → ' + engVariant) : 'Автовыбор движка';
		dom.content(engineAutoToggleBtn, [
			icons.svg(isAuto ? 'check' : 'zap', { size: 12, class: 'obs-inline-icon' }),
			isAuto ? autoTargetLabel : 'Автовыбор движка'
		]);
	}

	engineAutoToggleBtn.addEventListener('click', function() {
		var isAuto = String(draft.engine || 'auto') === 'auto';
		draft.engine = isAuto ? ((hasEngineInfo && engInfo.found && engVariant) ? engVariant : 'sing-box') : 'auto';
		syncEngineAutoToggle();
		renderEngineCards();
		renderSummaryStrip();
		syncDirtyUi();
	});

	function syncEngineCheckUpdatesBtn() {
		var checking = !!state.trubaEngineCheckingUpdates;
		engineCheckUpdatesBtn.disabled = checking || !!state.trubaEngineInstalling;
		engineCheckUpdatesBtn.classList.toggle('is-busy', checking);
		dom.content(engineCheckUpdatesBtn, checking
			? [icons.svg('spinner', { size: 14, class: 'obs-inline-icon obs-icon-spin' }), 'Проверка…']
			: [icons.svg('refresh', { size: 14, class: 'obs-inline-icon' }), 'Проверить обновления']);
		var updates = getEngineUpdatesState();
		var checkedText = updates && updates.checked_at ? formatCheckedAt(updates.checked_at) : 'Не проверялось';
		engineLastCheckedEl.textContent = 'Проверено: ' + checkedText + (updates && updates.cached ? ' (кэш)' : '');
	}

	function renderEngineProgress() {
		syncEngineCheckUpdatesBtn();
		var inst = state.trubaEngineInstall;
		var installing = !!state.trubaEngineInstalling || (inst && inst.state === 'running');
		if (installing) {
			var stepText = (inst && (inst.step || inst.detail)) || ('Установка ' + ((inst && inst.target) || '') + '…');
			engineInstallProgressEl.hidden = false;
			engineInstallProgressEl.className = 'sm-engine-progress xui-alert info';
			dom.content(engineInstallProgressEl, [
				icons.svg('spinner', { size: 15, class: 'obs-inline-icon obs-icon-spin' }),
				E('div', {}, stepText)
			]);
		} else if (inst && inst.state === 'error') {
			engineInstallProgressEl.hidden = false;
			engineInstallProgressEl.className = 'sm-engine-progress xui-alert err';
			dom.content(engineInstallProgressEl, [
				icons.svg('alert', { size: 15, class: 'obs-inline-icon' }),
				E('div', {}, 'Ошибка установки: ' + (inst.detail || inst.error || 'неизвестная ошибка'))
			]);
		} else {
			engineInstallProgressEl.hidden = true;
			engineInstallProgressEl.innerHTML = '';
		}
	}

	function startEngineInstall(targetId) {
		if (!targetId || state.trubaEngineInstalling || state.trubaEngineCheckingUpdates) return;
		state.trubaEngineInstalling = true;
		state.trubaEngineInstall = { state: 'running', target: targetId, step: 'Запуск установки ' + targetId + '…' };
		renderEngineProgress();
		renderEngineCards();
		truba_api.installEngine(targetId).then(function(res) {
			if (!res || res.ok !== true) {
				state.trubaEngineInstalling = false;
				state.trubaEngineInstall = res || { state: 'error', error: 'ошибка RPC' };
				ui.addNotification(null, E('p', 'Не удалось запустить установку ' + targetId + ': ' + ((res && (res.detail || res.error)) || 'ошибка RPC')), 'danger');
				renderEngineProgress();
				renderEngineCards();
				return;
			}
			state.trubaEngineInstall = res;
			renderEngineProgress();
			renderEngineCards();
			pollEngineInstallStatus();
		}).catch(function(err) {
			state.trubaEngineInstalling = false;
			state.trubaEngineInstall = { state: 'error', error: err ? err.message : '' };
			ui.addNotification(null, E('p', 'Ошибка RPC installEngine: ' + (err ? err.message : '')), 'danger');
			renderEngineProgress();
			renderEngineCards();
		});
	}

	function pollEngineInstallStatus() {
		if (state.trubaEngineInstallTimer) return;
		var pending = false;
		state.trubaEngineInstallTimer = setInterval(function() {
			if (pending) return;
			pending = true;
			truba_api.getEngineInstallStatus().then(function(res) {
				if (!res || typeof res !== 'object') return;
				if (res.state === 'running') {
					state.trubaEngineInstall = res;
					renderEngineProgress();
					renderEngineCards();
					return;
				}
				stopEngineInstallPoll();
				state.trubaEngineInstalling = false;
				state.trubaEngineInstall = res;
				state.trubaEngineUpdates = null;
				st.engine_updates = null;
				if (state.trubaStatus) state.trubaStatus.engine_updates = null;
				if (res.engine && state.trubaStatus) state.trubaStatus.engine = res.engine;
				if (res.state === 'done' && res.ok !== false) {
					var newEng = res.engine || {};
					var label = (newEng.engine_variant || res.target || 'sing-box') + (newEng.version ? (' v' + newEng.version) : '');
					draft.engine = res.target || draft.engine;
					ui.addNotification(null, E('p', 'Движок прокси-ядра установлен: ' + label + (res.restarted ? ' (Managed-прокси перезапущен)' : (res.restart_error ? (' · предупреждение запуска: ' + res.restart_error) : ''))), res.restart_error ? 'warning' : 'info');
				} else if (res.state === 'error' || res.ok === false) {
					ui.addNotification(null, E('p', 'Ошибка установки движка: ' + (res.detail || res.error || 'неизвестная ошибка')), 'danger');
				}
				renderEngineProgress();
				renderEngineCards();
				renderSummaryStrip();
				return Promise.all([
					truba_api.getStatus().then(function(newSt) {
						if (newSt && newSt.engine) state.trubaStatus = newSt;
					}).catch(function() {}),
					(res.state === 'done' && typeof h.fetchTrubaConfig === 'function') ? h.fetchTrubaConfig(true) : Promise.resolve()
				]).then(function() {
					if (ctx.contentEl && ctx.contentEl.querySelector('#sm-proxy-core-settings-panel') && typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
				});
			}).catch(function() {}).finally(function() { pending = false; });
		}, 1500);
	}

	function matchEngineFilter(item, filterKey) {
		if (!item) return false;
		if (filterKey === 'recommended') return item.tier === 'full';
		if (filterKey === 'extended') return item.source_kind !== 'openwrt_feed' && item.id !== 'sing-box-beta';
		if (filterKey === 'stock_light') return item.source_kind === 'openwrt_feed' || item.tier === 'compact' || item.id === 'sing-box-beta';
		return true;
	}

	function renderEngineFilterChips() {
		var cats = [
			{ id: 'all', label: 'Все' },
			{ id: 'recommended', label: 'Рекомендуемые' },
			{ id: 'extended', label: 'Расширенные' },
			{ id: 'stock_light', label: 'Официальные / Лёгкие' }
		];
		engineFilterChipsHost.replaceChildren.apply(engineFilterChipsHost, cats.map(function(cat) {
			var active = state.trubaEngineFilter === cat.id;
			return E('button', {
				'type': 'button',
				'class': 'xui-chip' + (active ? ' active' : ''),
				'aria-pressed': active ? 'true' : 'false',
				'click': function() {
					state.trubaEngineFilter = cat.id;
					renderEngineFilterChips();
					renderEngineCards();
				}
			}, cat.label);
		}));
	}

	function sourceKindLabel(kind) {
		if (kind === 'openwrt_feed') return 'Пакет OpenWrt';
		if (kind === 'github_pkg') return 'GitHub .ipk/.apk';
		return 'GitHub бинарник';
	}

	function renderEngineCards() {
		var updates = getEngineUpdatesState();
		var uItems = (updates && updates.items && typeof updates.items === 'object') ? updates.items : {};
		var installing = !!state.trubaEngineInstalling || (state.trubaEngineInstall && state.trubaEngineInstall.state === 'running');
		var installTarget = (state.trubaEngineInstall && state.trubaEngineInstall.target) || '';
		var filterKey = state.trubaEngineFilter || 'all';
		var filtered = engineCatalog.filter(function(item) { return matchEngineFilter(item, filterKey); });

		if (!filtered.length) {
			engineGridEl.replaceChildren(E('div', { 'class': 'xui-empty' }, 'Нет движков для выбранного фильтра.'));
			return;
		}

		var groups = new Map();
		filtered.forEach(function(item) {
			var isInstalled = hasEngineInfo && engInfo.found && engVariant === item.id;
			var isSelected = String(draft.engine || 'auto') === item.id;
			var upd = uItems[item.id] || null;
			var isBeta = item.id === 'sing-box-beta';
			var archSupported = !(upd && upd.arch_supported === false) && !(isBeta && st.engine_beta_supported === false);
			var hasUpdate = !!(isInstalled && upd && upd.update_available === true);
			var curVer = isInstalled ? (engVersionLabel || (updates && updates.installed_version) || '') : '';
			if (isInstalled && item.source_kind === 'openwrt_feed' && engInfo.release) curVer = engInfo.release;
			var latestVer = latestEngineVersion(upd, item.id);
			var versionText = 'Не проверено';
			var versionTitle = '';
			if (upd && upd.error) {
				versionText = (curVer ? curVer + ' · ' : '') + 'Ошибка проверки';
				versionTitle = String(upd.error);
			} else if (isInstalled && latestVer && hasUpdate) {
				versionText = (curVer || 'тек.') + ' → ' + latestVer;
			} else if (isInstalled && latestVer) {
				versionText = (curVer || latestVer) + (upd.compare === 0 ? ' · актуальна' : (upd.compare > 0 ? ' · новее релиза' : ''));
			} else if (latestVer) {
				versionText = latestVer;
			} else if (isInstalled && curVer) {
				versionText = curVer;
			}

			var statusPillCls = 'muted';
			var statusPillText = 'Доступен';
			if (!archSupported) {
				statusPillCls = 'block';
				statusPillText = 'Несовм. арх.';
			} else if (isBeta && !isInstalled) {
				statusPillCls = 'warn';
				statusPillText = 'Бета';
			} else if (hasUpdate && isInstalled) {
				statusPillCls = 'warn';
				statusPillText = 'Обновление';
			} else if (isInstalled) {
				statusPillCls = 'direct';
				statusPillText = 'Установлен';
			} else if (isSelected) {
				statusPillCls = 'net';
				statusPillText = 'Выбран';
			} else if (hasUpdate) {
				statusPillCls = 'warn';
				statusPillText = 'Обновление';
			}

			var isThisInstalling = installing && installTarget === item.id;
			var selectBtn = isBeta ? null : E('button', {
				'type': 'button',
				'class': 'xui-btn sm ' + (isSelected ? 'active' : 'ghost'),
				'disabled': (isSelected || installing || !archSupported) ? 'disabled' : null,
				'aria-pressed': isSelected ? 'true' : 'false',
				'click': function() {
					draft.engine = item.id;
					syncEngineAutoToggle();
					renderEngineCards();
					renderSummaryStrip();
					syncDirtyUi();
				}
			}, isSelected ? [icons.svg('check', { size: 13, class: 'obs-inline-icon' }), 'Выбран'] : 'Выбрать');

			var installBtnCls = !archSupported
				? 'xui-btn sm ghost'
				: (isInstalled && !hasUpdate ? 'xui-btn sm' : 'xui-btn sm primary');
			var installBtnContent = isThisInstalling
				? [icons.svg('spinner', { size: 13, class: 'obs-inline-icon obs-icon-spin' }), 'Установка…']
				: (!archSupported
					? 'Несовм. арх.'
					: (isInstalled && hasUpdate
						? [icons.svg('download', { size: 13, class: 'obs-inline-icon' }), 'Обновить']
						: (isInstalled
							? [icons.svg('refresh', { size: 13, class: 'obs-inline-icon' }), 'Переустановить']
							: [icons.svg('download', { size: 13, class: 'obs-inline-icon' }), 'Установить'])));
			var installBtn = E('button', {
				'type': 'button',
				'class': installBtnCls,
				'disabled': (installing || !archSupported) ? 'disabled' : null,
				'click': function() { startEngineInstall(item.id); }
			}, installBtnContent);

			var repoUrl = (upd && upd.release_url) || (item.repo ? ('https://github.com/' + item.repo) : '');
			var releaseLink = repoUrl ? E('a', {
				'class': 'xui-icon-btn',
				'href': repoUrl,
				'target': '_blank',
				'rel': 'noopener noreferrer',
				'title': 'Открыть релиз / репозиторий',
				'aria-label': 'Открыть релиз ' + item.name
			}, icons.svg('externalLink', { size: 14 })) : null;

			var cardClasses = ['sm-engine-card'];
			if (isSelected) cardClasses.push('is-selected');
			if (isInstalled) cardClasses.push('is-installed');
			if (!archSupported) cardClasses.push('is-incompatible');

			var protocolsText = (Array.isArray(item.protocols) && item.protocols.length) ? item.protocols.join(', ') : 'Стандарт';

			var provider = item.repo ? item.repo.split('/')[0] : 'OpenWrt';
			if (!groups.has(provider)) {
				groups.set(provider, E('section', { 'class': 'sm-engine-provider', 'aria-label': provider }, [
					E('div', { 'class': 'sm-engine-provider-title' }, [
						E('strong', {}, provider),
						E('span', { 'class': 'xui-tag rule-source', 'title': item.source_label || item.repo || 'OpenWrt Feed' }, sourceKindLabel(item.source_kind))
					]),
					E('div', { 'class': 'sm-engine-variants' })
				]));
			}
			groups.get(provider).lastElementChild.appendChild(E('div', { 'class': cardClasses.join(' '), 'data-engine-id': item.id }, [
				E('div', { 'class': 'sm-engine-head' }, [
					E('strong', { 'class': 'sm-engine-name' }, item.name),
					E('div', { 'class': 'sm-engine-badges' }, [
						E('span', { 'class': 'xui-tag ' + statusPillCls }, statusPillText),
						E('span', { 'class': 'obs-mono', 'title': versionTitle || versionText }, versionText)
					])
				]),
				E('div', { 'class': 'sm-engine-desc' }, [
					E('div', { 'class': 'sm-engine-summary' }, item.summary || ''),
					E('div', { 'class': 'sm-engine-meta' }, utils.notNull([
						item.recommended_for ? E('span', { 'class': 'sm-engine-rec' }, item.recommended_for) : null,
						E('span', {}, 'Flash ' + (item.flash_mb || '—') + ' · RAM ' + (item.ram_note || 'Стандарт'))
					])),
					E('div', { 'class': 'sm-engine-protocols' }, protocolsText)
				]),
				E('div', { 'class': 'sm-engine-foot' }, utils.notNull([selectBtn, installBtn, releaseLink]))
			]));
		});
		engineGridEl.replaceChildren.apply(engineGridEl, Array.from(groups.values()));
	}

	engineCheckUpdatesBtn.addEventListener('click', function() {
		if (state.trubaEngineCheckingUpdates || state.trubaEngineInstalling) return;
		state.trubaEngineCheckingUpdates = true;
		syncEngineCheckUpdatesBtn();
		truba_api.checkEngineUpdates('', true).then(function(res) {
			state.trubaEngineCheckingUpdates = false;
			if (!res || res.ok === false) {
				ui.addNotification(null, E('p', 'Ошибка проверки обновлений движков: ' + ((res && (res.error || res.detail || res.message)) || 'некорректный ответ')), 'danger');
				syncEngineCheckUpdatesBtn();
				return;
			}
			state.trubaEngineUpdates = res;
			if (state.trubaStatus && typeof state.trubaStatus === 'object') state.trubaStatus.engine_updates = res;
			st.engine_updates = res;
			var itemsMap = (res.items && typeof res.items === 'object') ? res.items : {};
			var updCount = 0;
			var errCount = 0;
			Object.keys(itemsMap).forEach(function(k) {
				var it = itemsMap[k];
				if (!it) return;
				if (it.update_available === true) updCount++;
				if (it.error) errCount++;
			});
			if (updCount > 0) {
				ui.addNotification(null, E('p', 'Проверка обновлений завершена: доступно обновлений — ' + updCount + (errCount > 0 ? (' (ошибок: ' + errCount + ')') : '')), 'info');
			} else if (errCount > 0) {
				ui.addNotification(null, E('p', 'Проверка обновлений завершена с ошибками (' + errCount + ')'), 'warning');
			} else {
				ui.addNotification(null, E('p', 'Все движки актуальны — обновлений не найдено'), 'info');
			}
			syncEngineCheckUpdatesBtn();
			renderEngineCards();
			renderSummaryStrip();
		}).catch(function(err) {
			state.trubaEngineCheckingUpdates = false;
			ui.addNotification(null, E('p', 'Ошибка RPC checkEngineUpdates: ' + (err ? err.message : '')), 'danger');
			syncEngineCheckUpdatesBtn();
		});
	});

	if (state.trubaEngineInstalling || (state.trubaEngineInstall && state.trubaEngineInstall.state === 'running')) {
		pollEngineInstallStatus();
	}

	syncEngineAutoToggle();
	renderEngineFilterChips();
	renderEngineProgress();
	renderEngineCards();

	var engineManagerBlock = E('div', { 'class': 'sm-engine-manager', 'data-setting-key': 'engine' }, [
		E('div', { 'class': 'sm-engine-toolbar' }, [
			E('div', { 'class': 'sm-engine-toolbar-top' }, [
				E('div', { 'class': 'xui-toolbar-left' }, [
					E('span', { 'class': 'xui-dirty-dot', 'hidden': 'hidden', 'aria-hidden': 'true' }),
					E('strong', {}, 'Менеджер движков'),
					engineAutoToggleBtn
				]),
				E('div', { 'class': 'xui-toolbar-right' }, [
					engineLastCheckedEl,
					engineCheckUpdatesBtn
				])
			]),
			E('div', { 'class': 'sm-engine-toolbar-meta' }, utils.notNull([
				hasEngineInfo && engInfo.found
					? E('span', { 'class': 'xui-tag direct' }, engVariant + (engVersionLabel ? ' ' + engVersionLabel : ''))
					: E('span', { 'class': 'xui-tag ' + (hasEngineInfo ? 'block' : 'muted') }, hasEngineInfo ? 'Движок не установлен' : 'Проверка…'),
				engPath ? E('span', { 'class': 'xui-tag addr' }, engPath) : null,
				st.arch ? E('span', { 'class': 'xui-tag muted' }, 'Arch: ' + st.arch) : null,
				st.pkg_mgr ? E('span', { 'class': 'xui-tag muted' }, 'PKG: ' + st.pkg_mgr) : null,
				flashFreeMb != null ? E('span', { 'class': 'xui-tag ' + (flashFreeMb < 20 ? 'warn' : 'muted') }, 'Flash свободно: ' + flashFreeMb + ' МБ') : null
			])),
			engineFilterChipsHost
		]),
		engineInstallProgressEl,
		engineGridEl
	]);

	var lowRamSel = E('select', { 'class': 'xui-select obs-inp obs-set-select' }, [
		E('option', { 'value': 'auto', 'selected': draft.low_ram_mode === 'auto' ? 'selected' : null }, 'Авто (ОЗУ ≤ 128 МБ)'),
		E('option', { 'value': '1', 'selected': draft.low_ram_mode === '1' ? 'selected' : null }, 'Принудительно включён'),
		E('option', { 'value': '0', 'selected': draft.low_ram_mode === '0' ? 'selected' : null }, 'Выключен')
	]);
	lowRamSel.addEventListener('change', function() { draft.low_ram_mode = lowRamSel.value; syncDirtyUi(); });

	var gomemIn = E('input', {
		'type': 'text',
		'id': 'sm-proxy-gomemlimit',
		'data-focus-key': 'proxy-gomemlimit',
		'class': 'xui-inp obs-inp obs-mono',
		'placeholder': 'auto / 64MiB / off',
		'aria-describedby': 'sm-proxy-gomemlimit-error',
		'value': draft.gomemlimit
	});
	var gomemError = E('div', { 'id': 'sm-proxy-gomemlimit-error', 'class': 'obs-px-field-error', 'role': 'alert', 'hidden': 'hidden' });
	var gomemPresets = ['auto', '32MiB', '64MiB', '128MiB', '256MiB', 'off'];
	var gomemPresetBtns = [];
	function syncGomemPresetChips() {
		var cur = String(draft.gomemlimit == null ? '' : draft.gomemlimit).trim();
		gomemPresetBtns.forEach(function(item) {
			var act = cur.toLowerCase() === item.val.toLowerCase() || (item.val === 'auto' && cur === '');
			item.btn.setAttribute('aria-pressed', act ? 'true' : 'false');
		});
	}
	var gomemChipsHost = E('div', { 'class': 'xui-node-meta', 'style': 'margin-top:6px;' }, gomemPresets.map(function(val) {
		var btn = E('button', {
			'type': 'button',
			'class': 'xui-chip',
			'aria-pressed': 'false',
			'click': function() {
				draft.gomemlimit = val;
				gomemIn.value = val;
				setCoreFieldError(gomemIn, gomemError, '');
				syncGomemPresetChips();
				renderSummaryStrip();
				syncDirtyUi();
			}
		}, val === 'auto' ? 'Авто' : (val === 'off' ? 'Выкл (off)' : val));
		gomemPresetBtns.push({ val: val, btn: btn });
		return btn;
	}));
	syncGomemPresetChips();
	gomemIn.addEventListener('input', function() {
		draft.gomemlimit = gomemIn.value;
		if (gomemIn.getAttribute('aria-invalid') === 'true')
			setCoreFieldError(gomemIn, gomemError, isValidGoMemLimit(draft.gomemlimit) ? '' : 'Укажите значение вида 32MiB, 64MiB, 128MiB, auto или off.');
		syncGomemPresetChips();
		renderSummaryStrip();
		syncDirtyUi();
	});

	var clashListenIn = E('input', {
		'type': 'text',
		'id': 'sm-proxy-clash-api-listen',
		'data-focus-key': 'proxy-clash-api-listen',
		'class': 'xui-inp obs-inp obs-mono',
		'placeholder': '127.0.0.1:9090',
		'aria-describedby': 'sm-proxy-clash-listen-warning sm-proxy-clash-listen-error',
		'value': draft.clash_api_listen
	});
	var clashListenError = E('div', { 'id': 'sm-proxy-clash-listen-error', 'class': 'obs-px-field-error', 'role': 'alert', 'hidden': 'hidden' });
	var clashListenWarning = E('div', {
		'id': 'sm-proxy-clash-listen-warning',
		'class': 'obs-px-field-warning',
		'hidden': String(draft.clash_api_listen || '').trim().indexOf('0.0.0.0:') === 0 ? null : 'hidden'
	}, 'Внимание: 0.0.0.0 открывает Clash API всей локальной сети — задайте секрет');
	clashListenIn.addEventListener('input', function() {
		draft.clash_api_listen = clashListenIn.value;
		clashListenWarning.hidden = String(draft.clash_api_listen || '').trim().indexOf('0.0.0.0:') !== 0;
		if (clashListenIn.getAttribute('aria-invalid') === 'true')
			setCoreFieldError(clashListenIn, clashListenError, isValidHostPort(draft.clash_api_listen) ? '' : 'Укажите адрес в формате host:port; порт должен быть от 1 до 65535.');
		syncDirtyUi();
	});

	var clashSecretIn = E('input', {
		'type': 'password',
		'class': 'xui-inp obs-inp obs-mono',
		'placeholder': 'Пусто = без пароля',
		'autocomplete': 'off',
		'value': draft.clash_api_secret
	});
	clashSecretIn.addEventListener('input', function() { draft.clash_api_secret = clashSecretIn.value; syncDirtyUi(); });

	var toggleCoreSecretBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn sm',
		'aria-pressed': 'false',
		'aria-label': 'Показать Clash API Secret ядра',
		'click': function() {
			var show = clashSecretIn.type === 'password';
			clashSecretIn.type = show ? 'text' : 'password';
			toggleCoreSecretBtn.textContent = show ? 'Скрыть' : 'Показать';
			toggleCoreSecretBtn.setAttribute('aria-pressed', show ? 'true' : 'false');
			toggleCoreSecretBtn.setAttribute('aria-label', show ? 'Скрыть Clash API Secret ядра' : 'Показать Clash API Secret ядра');
		}
	}, 'Показать');

	var geoStorageSel = E('select', {
		'id': 'sm-proxy-geo-storage',
		'data-focus-key': 'proxy-geo-storage',
		'class': 'xui-select obs-inp obs-set-select'
	}, [
		E('option', { 'value': 'flash', 'selected': draft.geo_storage === 'flash' ? 'selected' : null }, 'Flash — прямое чтение .dat (/etc/truba_proxy/geo — персистентно, 0 МБ RAM, рекомендуется)'),
		E('option', { 'value': 'custom', 'selected': draft.geo_storage === 'custom' ? 'selected' : null }, 'Пользовательский каталог — прямое чтение .dat (USB/SD — персистентно, 0 МБ RAM)'),
		E('option', { 'value': 'tmp', 'selected': draft.geo_storage === 'tmp' ? 'selected' : null }, 'Только RAM tmpfs (/tmp/truba_proxy/geo — занимает ОЗУ, очищается при перезагрузке)')
	]);
	var geoCustomDirRow = null;
	var geoCollapseMetaEl = null;
	geoStorageSel.addEventListener('change', function() {
		draft.geo_storage = geoStorageSel.value;
		if (geoCustomDirRow) geoCustomDirRow.hidden = (draft.geo_storage !== 'custom');
		if (geoCollapseMetaEl) geoCollapseMetaEl.textContent = geoStorageMetaLabel(draft.geo_storage);
		syncDirtyUi();
	});

	var geoCustomDirIn = E('input', {
		'type': 'text',
		'class': 'xui-inp obs-inp obs-mono',
		'placeholder': '/mnt/usb/truba_geo',
		'value': draft.geo_custom_dir
	});
	geoCustomDirIn.addEventListener('input', function() { draft.geo_custom_dir = geoCustomDirIn.value; syncDirtyUi(); });

	var engText = !hasEngineInfo
		? 'Загрузка...'
		: (engInfo.found
			? ((engInfo.engine_variant || 'sing-box') + (engVersion ? (' ' + (/^v/i.test(engVersion) ? engVersion : 'v' + engVersion)) : '') + (engInfo.version_family ? (' [' + engInfo.version_family + ']') : ''))
			: 'sing-box не найден');
	var engCapabilities = [];
	if (engInfo.features && typeof engInfo.features === 'object') {
		Object.keys(engInfo.features).forEach(function(k) {
			if (engInfo.features[k]) engCapabilities.push(k);
		});
	}
	(Array.isArray(engInfo.tags) ? engInfo.tags : []).forEach(function(tag) {
		var t = String(tag || '').trim();
		if (t && engCapabilities.indexOf(t) < 0) engCapabilities.push(t);
	});

	var summaryMetaPills = utils.notNull([
		memMb ? E('span', { 'class': 'xui-tag ' + (st.low_ram_effective ? 'warn' : 'direct') }, 'RAM: ' + memMb + ' МБ' + (st.low_ram_effective ? ' · Low-RAM (GOGC=20)' : '')) : null,
		st.gomemlimit_effective != null ? E('span', {
			'class': 'xui-tag ' + (effGomem ? 'direct' : 'muted'),
			'title': effGomem ? ('Активный мягкий лимит Go runtime, передаваемый в sing-box: GOMEMLIMIT=' + effGomem) : 'Лимит GOMEMLIMIT отключён (Go GC работает без ограничения)'
		}, 'GOMEMLIMIT: ' + (effGomem || 'выкл')) : null,
		E('span', { 'class': 'xui-tag net', 'title': 'Использует только младшие биты fwmark/ctmark (0x000000ff), не затрагивает старшие биты сторонних сервисов' }, 'fwmark: ' + (st.mark_mask || '0x000000ff')),
		engCapabilities.length ? E('span', { 'class': 'xui-tag muted', 'title': 'Capabilities / build tags: ' + engCapabilities.join(', ') }, 'Tags: ' + engCapabilities.slice(0, 6).join(' · ') + (engCapabilities.length > 6 ? ' +' + (engCapabilities.length - 6) : '')) : null
	]);

	var corePanel = E('div', { 'class': 'xui-form' }, utils.notNull([
		summaryMetaPills.length ? E('div', { 'class': 'xui-node-meta' }, summaryMetaPills) : null,
		engineManagerBlock,
		makeSettingRow(
			'Профиль экономии памяти (Low-RAM, ≤ 128 МБ ОЗУ)',
			'Включает агрессивный сборщик мусора (GOGC=20) и рекомендует TPROXY на слабых роутерах. Заданный ниже GOMEMLIMIT применяется всегда, независимо от этого профиля.',
			lowRamSel,
			'low_ram_mode'
		),
		makeSettingRow(
			'Лимит памяти ядра Go (GOMEMLIMIT)',
			'Мягкий предел ОЗУ для sing-box — действует в любом профиле RAM. Режим auto подбирает лимит по объёму памяти (32MiB ≤128 МБ · 64MiB ≤512 МБ · 96MiB >512 МБ); off отключает лимит. Применяется после «Применить и проверить».',
			wrapCoreControl(gomemIn, gomemError, gomemChipsHost),
			'gomemlimit'
		),
		makeFlagRow('watchdog_enabled', 'Watchdog авто-перезапуска ядра', 'Контролирует работу процесса sing-box в observatory_d и перезапускает его при сбое.')
	]));
	container.appendChild(buildSettingsCollapse(ctx, 'core', 'Ядро и ресурсы', corePanel, true, engText, ['engine', 'low_ram_mode', 'gomemlimit', 'watchdog_enabled'], 'server'));

	// Software & Hardware Offloading / Acceleration Card
	var offloadModeSel = E('select', { 'class': 'xui-select obs-inp obs-set-select' }, [
		E('option', { 'value': 'auto', 'selected': draft.offload_mode === 'auto' ? 'selected' : null }, 'Авто (адаптация под fw4)'),
		E('option', { 'value': 'sw_offload', 'selected': draft.offload_mode === 'sw_offload' ? 'selected' : null }, 'Режим SW Flow Offload'),
		E('option', { 'value': 'hw_offload', 'selected': draft.offload_mode === 'hw_offload' ? 'selected' : null }, 'Режим HW Flow Offload'),
		E('option', { 'value': 'off', 'selected': draft.offload_mode === 'off' ? 'selected' : null }, 'Выкл (не управлять fw4 bypass)')
	]);
	offloadModeSel.addEventListener('change', function() {
		draft.offload_mode = normalizeOffloadMode(offloadModeSel.value);
		renderSummaryStrip();
		syncDirtyUi();
	});

	var offloadVerdictMeta = describeOffloadVerdict(offloadData);
	var offloadTelemetryGrid = E('div', { 'class': 'sm-offload-grid' }, offloadData ? [
		E('div', { 'class': 'sm-offload-stat' }, [
			E('span', { 'class': 'sm-offload-stat-k' }, 'fw4 Flow Offload'),
			E('span', { 'class': 'sm-offload-stat-v' },
				(offloadData.fw_hw || offloadData.fw4_hw_flag)
					? 'HW + SW Offload'
					: ((offloadData.fw_sw || offloadData.fw4_flowtable) ? 'SW Flow Offload' : 'Выключен')),
			E('span', { 'class': 'sm-offload-stat-sub' },
				'flowtable: ' + (offloadData.fw4_flowtable ? 'да' : 'нет') + ' · hw flag: ' + (offloadData.fw4_hw_flag ? 'да' : 'нет'))
		]),
		E('div', { 'class': 'sm-offload-stat' }, [
			E('span', { 'class': 'sm-offload-stat-k' }, 'truba_proxy Bypass'),
			E('span', { 'class': 'sm-offload-stat-v' },
				offloadData.fw4_bypass_active ? 'Активен' : 'Не активен'),
			E('span', { 'class': 'sm-offload-stat-sub' },
				'правил bypass: ' + (offloadData.fw4_bypass_count != null ? offloadData.fw4_bypass_count : '0'))
		]),
		E('div', { 'class': 'sm-offload-stat' }, [
			E('span', { 'class': 'sm-offload-stat-k' }, 'Offload-соединения'),
			E('span', { 'class': 'sm-offload-stat-v' },
				String(offloadData.offload_conns != null ? offloadData.offload_conns : 0)),
			E('span', { 'class': 'sm-offload-stat-sub' },
				'HW offload: ' + (offloadData.hw_offload_conns != null ? offloadData.hw_offload_conns : 0))
		]),
		E('div', { 'class': 'sm-offload-stat' }, [
			E('span', { 'class': 'sm-offload-stat-k' }, 'Аппаратное крипто'),
			E('span', { 'class': 'sm-offload-stat-v' },
				offloadData.hw_crypto_label || (offloadData.hw_crypto ? String(offloadData.hw_crypto) : 'CPU (нет HW)')),
			E('span', { 'class': 'sm-offload-stat-sub' },
				'TCP CC: ' + (offloadData.congestion_control || '—') + ' · TFO sysctl: ' + (offloadData.tcp_fastopen_sysctl != null ? offloadData.tcp_fastopen_sysctl : '—'))
		])
	] : [
		E('div', { 'class': 'sm-offload-stat' }, [
			E('span', { 'class': 'sm-offload-stat-k' }, 'Телеметрия Offloading'),
			E('span', { 'class': 'sm-offload-stat-v' }, 'Ожидание данных…'),
			E('span', { 'class': 'sm-offload-stat-sub' }, 'Проверьте статус службы truba-proxy')
		])
	]);

	var offloadBanner = E('div', {
		'class': 'sm-offload-verdict xui-alert ' + offloadVerdictMeta.alertCls
	}, [
		icons.svg(offloadVerdictMeta.alertCls === 'err' || offloadVerdictMeta.alertCls === 'warn' ? 'alert' : 'zap', { size: 15, class: 'obs-inline-icon' }),
		E('div', {}, [
			E('strong', {}, offloadVerdictMeta.label + ': '),
			(offloadData && offloadData.note)
				? String(offloadData.note)
				: 'В режиме «Авто» truba-proxy автоматически добавляет bypass-правила для помеченного прокси-трафика, сохраняя совместимость с fw4 Flow Offloading.'
		])
	]);

	var offloadPanel = E('div', { 'class': 'xui-form' }, [
		offloadTelemetryGrid,
		offloadBanner,
		makeSettingRow(
			'Режим управления Offloading (offload_mode)',
			'Определяет, как truba-proxy взаимодействует с netfilter fw4 Flow Offloading: защита проксируемого трафика от обхода sing-box и адаптация под SW/HW offload.',
			offloadModeSel,
			'offload_mode'
		),
		E('div', { 'style': 'display:flex;flex-direction:column;gap:8px;padding-top:10px;border-top:1px solid var(--obs-line);' }, [
			E('div', { 'style': 'font-size:var(--xui-text-md);font-weight:600;color:var(--obs-text);' }, 'Транспорт'),
			makeFlagRow(
				'tcp_fast_open',
				'TCP Fast Open (TFO)',
				'Уменьшает задержку повторных TCP-соединений (0-RTT SYN+data) для поддерживаемых прокси-узлов и inbound.'
			),
			makeFlagRow(
				'udp_fragment',
				'Разрешить фрагментацию UDP (udp_fragment)',
				'Позволяет фрагментировать крупные UDP-дейтаграммы (QUIC, Hysteria2, WireGuard) при прохождении через каналы с пониженным MTU.'
			),
			makeSettingRow('Лимит сессий UDP NAT', 'Для sing-box 1.14+. Значение 0 оставляет автоматический лимит sing-box. При ручном лимите вытесняются давно не использованные сессии.', udpNatMaxIn, 'udp_nat_max'),
			makeFlagRow(
				'tcp_multi_path',
				'Multipath TCP (MPTCP)',
				'Включает MPTCP для исходящих прокси-подключений. Внимание: требует обязательной поддержки MPTCP на стороне удалённого сервера и ядра Linux — при отсутствии поддержки подключения могут не устанавливаться.'
			)
		])
	]);
	var offloadCollapse = buildSettingsCollapse(
		ctx,
		'offload',
		'Производительность сети',
		offloadPanel,
		true,
		offloadVerdictMeta.label,
		['offload_mode', 'tcp_fast_open', 'udp_fragment', 'tcp_multi_path', 'udp_nat_max'],
		'zap'
	);

	// Network & Traffic Sources collapsible card
	var rawSysIfaces = (Array.isArray(cfg.system_interfaces) && cfg.system_interfaces.length)
		? cfg.system_interfaces
		: ((Array.isArray(state.trubaSysIfaces) && state.trubaSysIfaces.length)
			? state.trubaSysIfaces
			: [{ device: 'br-lan', network: 'lan', type: 'мост', kind: 'lan', up: true }]);
	var excludedDevs = { 'lo': true, 'singtun0': true };
	if (draft.tun_iface) excludedDevs[String(draft.tun_iface).trim()] = true;

	function isIfaceUp(it) {
		if (!it) return false;
		if (it.up === false || it.up === 0 || it.up === '0') return false;
		if (String(it.state || '').toUpperCase() === 'DOWN') return false;
		return true;
	}

	function formatIfaceSubtitle(it) {
		var parts = [];
		if (it.network) parts.push('сеть ' + it.network);
		if (it.type) parts.push(it.type);
		else if (it.proto) parts.push(it.proto);
		if (it.ip || it.ipv4 || it.address) parts.push(it.ip || it.ipv4 || it.address);
		return parts.join(' · ') || 'интерфейс';
	}

	var sourceCandidates = [];
	var seenSource = {};
	rawSysIfaces.forEach(function(it) {
		if (!it) return;
		var dev = String(it.device || it.name || '').trim();
		var kind = String(it.kind || '').toLowerCase();
		if (!dev || excludedDevs[dev] || kind === 'loopback' || kind === 'wan' || seenSource[dev]) return;
		seenSource[dev] = true;
		sourceCandidates.push({
			device: dev,
			network: it.network || '',
			type: it.type || it.proto || (kind === 'vpn' ? 'VPN' : (dev.indexOf('br-') === 0 ? 'мост' : '')),
			ip: it.ip || it.ipv4 || it.address || '',
			kind: kind || 'lan',
			up: isIfaceUp(it)
		});
	});
	draft.source_ifaces.forEach(function(dev) {
		var clean = String(dev || '').trim();
		if (!clean || excludedDevs[clean] || seenSource[clean]) return;
		seenSource[clean] = true;
		sourceCandidates.push({
			device: clean,
			network: '',
			type: 'добавлен вручную',
			ip: '',
			kind: 'custom',
			up: false
		});
	});
	if (!sourceCandidates.length) {
		sourceCandidates.push({ device: 'br-lan', network: 'lan', type: 'мост', ip: '', kind: 'lan', up: true });
	}

	var networkCollapseMetaEl = null;
	function syncNetworkMeta() {
		if (networkCollapseMetaEl)
			networkCollapseMetaEl.textContent = draft.source_ifaces.join(', ') + ' → ' + (draft.wan_iface || 'WAN авто');
	}

	var sourceGrid = E('div', { 'class': 'xui-iface-grid' }, sourceCandidates.map(function(it) {
		var selected = draft.source_ifaces.indexOf(it.device) >= 0;
		var checkEl = E('span', { 'class': 'xui-iface-check', 'aria-hidden': 'true', 'hidden': selected ? null : 'hidden' }, '✓');
		var cardBtn = E('button', {
			'type': 'button',
			'class': 'xui-iface-card' + (selected ? ' selected' : ''),
			'aria-pressed': selected ? 'true' : 'false',
			'click': function() {
				var idx = draft.source_ifaces.indexOf(it.device);
				if (idx >= 0) {
					if (draft.source_ifaces.length <= 1) {
						ui.addNotification(null, E('p', 'Нужен хотя бы один интерфейс-источник трафика'), 'warning');
						return;
					}
					draft.source_ifaces.splice(idx, 1);
				} else {
					draft.source_ifaces.push(it.device);
				}
				var nowSel = draft.source_ifaces.indexOf(it.device) >= 0;
				cardBtn.classList.toggle('selected', nowSel);
				cardBtn.setAttribute('aria-pressed', nowSel ? 'true' : 'false');
				checkEl.hidden = !nowSel;
				syncNetworkMeta();
				syncDirtyUi();
			}
		}, [
			checkEl,
			E('div', { 'class': 'xui-iface-top' }, [
				E('span', { 'class': 'xui-iface-name' }, it.device),
				E('span', { 'class': 'xui-tag ' + (it.up ? 'direct' : 'muted') }, it.up ? 'активен' : 'выкл')
			]),
			E('div', { 'class': 'xui-iface-meta' }, formatIfaceSubtitle(it))
		]);
		return cardBtn;
	}));

	var manualSourceIn = E('input', {
		'type': 'text',
		'class': 'xui-inp obs-inp obs-mono',
		'placeholder': 'Интерфейс вручную (br-guest, wg1)'
	});
	function addManualSourceIface() {
		var dev = String(manualSourceIn.value || '').trim();
		if (!dev) return;
		if (!/^[a-zA-Z0-9._:@-]{1,32}$/.test(dev)) {
			ui.addNotification(null, E('p', 'Некорректное имя интерфейса'), 'warning');
			return;
		}
		if (draft.source_ifaces.indexOf(dev) < 0)
			draft.source_ifaces.push(dev);
		manualSourceIn.value = '';
		syncDirtyUi();
		if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
	}
	manualSourceIn.addEventListener('keydown', function(ev) {
		if (ev.key === 'Enter') {
			ev.preventDefault();
			addManualSourceIface();
		}
	});
	var manualSourceRow = E('div', { 'class': 'xui-input-group', 'style': 'max-width:460px;margin-top:8px;' }, [
		manualSourceIn,
		E('button', {
			'type': 'button',
			'class': 'xui-btn',
			'click': addManualSourceIface
		}, '+ Добавить')
	]);

	var wanCandidates = [{
		device: '',
		title: 'Авто (как у роутера)',
		meta: 'Определяется автоматически по маршруту по умолчанию',
		up: true,
		isAuto: true
	}];
	var seenWan = { '': true };
	rawSysIfaces.forEach(function(it) {
		if (!it) return;
		var dev = String(it.device || it.name || '').trim();
		var kind = String(it.kind || '').toLowerCase();
		if (!dev || excludedDevs[dev] || kind === 'loopback' || seenWan[dev]) return;
		var looksLikeUplink = kind === 'wan' || /^(wan|pppoe|usb|wwan|lte|modem|eth\d)/i.test(dev);
		if (!looksLikeUplink || dev.indexOf('br-') === 0) return;
		seenWan[dev] = true;
		wanCandidates.push({
			device: dev,
			title: dev,
			meta: formatIfaceSubtitle(it),
			up: isIfaceUp(it),
			isAuto: false
		});
	});
	if (draft.wan_iface && !seenWan[draft.wan_iface]) {
		seenWan[draft.wan_iface] = true;
		wanCandidates.push({
			device: draft.wan_iface,
			title: draft.wan_iface,
			meta: 'задан вручную',
			up: false,
			isAuto: false
		});
	}

	var wanCardEntries = [];
	var wanGrid = E('div', { 'class': 'xui-iface-grid' }, wanCandidates.map(function(it) {
		var selected = String(draft.wan_iface || '') === it.device;
		var checkEl = E('span', { 'class': 'xui-iface-check', 'aria-hidden': 'true', 'hidden': selected ? null : 'hidden' }, '✓');
		var cardBtn = E('button', {
			'type': 'button',
			'class': 'xui-iface-card' + (selected ? ' selected' : ''),
			'aria-pressed': selected ? 'true' : 'false',
			'click': function() {
				draft.wan_iface = it.device;
				wanCardEntries.forEach(function(entry) {
					var isSel = String(draft.wan_iface || '') === entry.device;
					entry.btn.classList.toggle('selected', isSel);
					entry.btn.setAttribute('aria-pressed', isSel ? 'true' : 'false');
					entry.check.hidden = !isSel;
				});
				syncNetworkMeta();
				syncDirtyUi();
			}
		}, [
			checkEl,
			E('div', { 'class': 'xui-iface-top' }, utils.notNull([
				E('span', { 'class': it.isAuto ? 'xui-dns-card-name' : 'xui-iface-name' }, it.title),
				it.isAuto
					? E('span', { 'class': 'xui-tag net' }, 'авто')
					: E('span', { 'class': 'xui-tag ' + (it.up ? 'direct' : 'muted') }, it.up ? 'активен' : 'выкл')
			])),
			E('div', { 'class': 'xui-iface-meta' }, it.meta)
		]);
		wanCardEntries.push({ device: it.device, btn: cardBtn, check: checkEl });
		return cardBtn;
	}));

	var networkMeta = draft.source_ifaces.join(', ') + ' → ' + (draft.wan_iface || 'WAN авто');
	var networkPanel = E('div', { 'style': 'display:flex;flex-direction:column;gap:10px;padding-top:10px;border-top:1px solid var(--obs-line);' }, [
		E('div', { 'style': 'display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;' }, [
			E('div', { 'style': 'font-size:var(--xui-text-md);font-weight:600;color:var(--obs-text);' }, 'Входные и WAN-интерфейсы'),
			E('span', { 'class': 'xui-tag muted' }, networkMeta)
		]),
		E('div', { 'data-setting-key': 'source_ifaces', 'style': 'display:flex;flex-direction:column;gap:8px;' }, [
			E('div', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);display:flex;align-items:center;gap:6px;' }, [
				E('span', { 'class': 'xui-dirty-dot', 'hidden': 'hidden', 'aria-hidden': 'true' }),
				'Откуда принимать трафик'
			]),
			E('div', { 'class': 'xui-card-sub' }, 'Интерфейсы локальной сети, гостевых VLAN и VPN-серверов, с которых truba-proxy перехватывает трафик.'),
			sourceGrid,
			manualSourceRow
		]),
		E('div', { 'data-setting-key': 'wan_iface', 'style': 'display:flex;flex-direction:column;gap:8px;padding-top:10px;border-top:1px solid var(--obs-line);' }, [
			E('div', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);display:flex;align-items:center;gap:6px;' }, [
				E('span', { 'class': 'xui-dirty-dot', 'hidden': 'hidden', 'aria-hidden': 'true' }),
				'Выход в интернет'
			]),
			E('div', { 'class': 'xui-card-sub' }, 'Внешний WAN-интерфейс роутера, через который уходит исходящий трафик.'),
			wanGrid
		]),
		E('div', { 'style': 'display:flex;flex-direction:column;gap:10px;padding-top:10px;border-top:1px solid var(--obs-line);' }, [
			makeFlagRow('restart_on_wan_up', 'Перезапускать при переподключении интернета', 'При повторном поднятии WAN/модема прокси перезапускается автоматически.'),
			makeFlagRow('skip_dnsmasq', 'Не менять настройки DNS роутера', 'Для опытных: truba-proxy не будет перенаправлять dnsmasq на себя.')
		])
	]);
	networkCollapseMetaEl = networkPanel.querySelector('.xui-tag.muted');

	var ipv6Sel = E('select', { 'class': 'xui-select obs-inp obs-set-select' }, [
		E('option', { 'value': 'prefer_v4', 'selected': draft.ipv6_mode === 'prefer_v4' ? 'selected' : null }, 'Предпочитать IPv4 (prefer_v4)'),
		E('option', { 'value': 'disable', 'selected': draft.ipv6_mode === 'disable' ? 'selected' : null }, 'Отключить IPv6 в прокси (ipv4_only)'),
		E('option', { 'value': 'dual', 'selected': draft.ipv6_mode === 'dual' ? 'selected' : null }, 'Dual-Stack (IPv4 + IPv6)')
	]);
	ipv6Sel.addEventListener('change', function() {
		draft.ipv6_mode = ipv6Sel.value;
		renderSummaryStrip();
		syncDirtyUi();
	});

	var effScopeMeta = getEffectiveScopeMeta();
	var scopeActiveBadge = E('span', {
		'class': 'xui-tag ' + effScopeMeta.cls,
		'title': effScopeMeta.title
	}, effScopeMeta.label);

	var scopeSelectiveBtn = E('button', {
		'type': 'button',
		'class': 'xui-seg-btn' + (draft.intercept_scope === 'selective' ? ' active' : ''),
		'aria-pressed': draft.intercept_scope === 'selective' ? 'true' : 'false',
		'click': function() {
			if (draft.intercept_scope === 'selective') return;
			draft.intercept_scope = 'selective';
			syncInterceptScopeUi();
			renderInterceptModeInfo();
			renderSummaryStrip();
			syncDirtyUi();
		}
	}, 'Selective (Fast Path)');

	var scopeAllBtn = E('button', {
		'type': 'button',
		'class': 'xui-seg-btn' + (draft.intercept_scope === 'all' ? ' active' : ''),
		'aria-pressed': draft.intercept_scope === 'all' ? 'true' : 'false',
		'click': function() {
			if (draft.intercept_scope === 'all') return;
			draft.intercept_scope = 'all';
			syncInterceptScopeUi();
			renderInterceptModeInfo();
			renderSummaryStrip();
			syncDirtyUi();
		}
	}, 'Full TPROXY (Sniff)');

	var scopeSeg = E('div', {
		'class': 'xui-seg',
		'role': 'group',
		'aria-label': 'Область перехвата'
	}, [scopeSelectiveBtn, scopeAllBtn]);

	var scopeDescEl = E('div', { 'class': 'obs-set-desc', 'style': 'flex:1 1 100%;' });
	var scopeWarningsHost = E('div', { 'style': 'display:flex;flex-direction:column;gap:8px;' });

	function syncInterceptScopeUi() {
		var isSelective = draft.intercept_scope !== 'all';
		scopeSelectiveBtn.classList.toggle('active', isSelective);
		scopeSelectiveBtn.setAttribute('aria-pressed', isSelective ? 'true' : 'false');
		scopeAllBtn.classList.toggle('active', !isSelective);
		scopeAllBtn.setAttribute('aria-pressed', !isSelective ? 'true' : 'false');

		scopeDescEl.textContent = isSelective
			? 'Selective (Fast Path) — прямой трафик идёт напрямую через ядро, в sing-box попадает только проксируемый трафик.'
			: 'Full TPROXY (Sniff) — перехват всего трафика через sing-box (fallback для полного TLS SNI sniff).';

		scopeWarningsHost.innerHTML = '';
		var effScope = String(st.effective_scope || '').trim();
		var effReasonCode = String(st.effective_scope_reason_code || '').trim();
		var effReason = String(st.effective_scope_reason || '').trim();
		var showScopeReasonAlert = isSelective && (effScope === 'all_fallback' || effScope === 'selective_realip_ru_bypass');
		if (showScopeReasonAlert) {
			var isFallback = effScope === 'all_fallback';
			var defaultReasonText = isFallback
				? 'Активен fallback на полный перехват трафика (Full TPROXY) вместо Selective Fast Path. Откройте диагностику, чтобы увидеть точную причину и варианты исправления.'
				: 'Selective Fast Path работает в режиме обхода RU-префиксов (RU Bypass) вместо dnsmasq nftset. Откройте диагностику для подробностей.';
			scopeWarningsHost.appendChild(E('div', { 'class': 'xui-alert ' + (isFallback ? 'warn' : 'info') }, [
				icons.svg('alert', { size: 15, class: 'obs-inline-icon' }),
				E('div', { 'style': 'display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;flex:1;' }, [
					E('div', { 'style': 'flex:1 1 260px;' }, [
						E('strong', {}, isFallback ? 'Активен fallback (Full TPROXY): ' : 'Режим Selective (RU Bypass): '),
						effReason || defaultReasonText
					]),
					E('button', {
						'type': 'button',
						'class': 'xui-btn sm',
						'click': function() {
							if (typeof h.switchProxySubTab === 'function')
								h.switchProxySubTab('diagnostics');
						}
					}, 'Открыть диагностику')
				])
			]));
		}
		if (isSelective && (draft.dns_hijack === '0' || draft.block_doh === '0')) {
			var disabledFlags = [];
			if (draft.dns_hijack === '0') disabledFlags.push('DNS Hijack');
			if (draft.block_doh === '0') disabledFlags.push('Блокировка DoH');
			scopeWarningsHost.appendChild(E('div', { 'class': 'xui-alert warn' }, [
				icons.svg('alert', { size: 15, class: 'obs-inline-icon' }),
				E('div', {}, [
					E('strong', {}, 'Предупреждение Selective (Fast Path): '),
					'отключена настройка ' + disabledFlags.join(' и ') + '. Клиенты смогут обходить DNS роутера (DoH / сторонний порт 53) и не попадут в выборочный перехват. Включите DNS Hijack и Блокировку DoH во вкладке DNS или используйте Full TPROXY (Sniff).'
				])
			]));
		}
		if (isSelective && draft.dns_mode === 'realip' && st.dnsmasq_nftset === false && !(showScopeReasonAlert && effReasonCode === 'no_dnsmasq_nftset')) {
			scopeWarningsHost.appendChild(E('div', { 'class': 'xui-alert warn' }, [
				icons.svg('alert', { size: 15, class: 'obs-inline-icon' }),
				E('div', {}, [
					E('strong', {}, 'RealIP без dnsmasq-full (nftset): '),
					'пакет dnsmasq-full с поддержкой nftset не установлен, поэтому RealIP работает в fallback-режиме (RU Bypass или Full). Для полноценного Selective Fast Path рекомендуется переключиться на FakeIP или установить dnsmasq-full.'
				])
			]));
		}
		if (st.config_applied_match === false) {
			scopeWarningsHost.appendChild(E('div', { 'class': 'xui-alert info' }, [
				icons.svg('alert', { size: 15, class: 'obs-inline-icon' }),
				E('div', {}, 'Есть неприменённые изменения конфигурации — нажмите «Применить», чтобы они вступили в силу.')
			]));
		}
		scopeWarningsHost.hidden = scopeWarningsHost.childNodes.length === 0;
	}
	syncInterceptScopeUi();

	var scopeRow = ui_kit.formRow('Область перехвата', [
		E('div', { 'class': 'obs-set-input-row', 'style': 'flex:1 1 220px;min-width:0;flex-wrap:wrap;gap:8px;' }, [
			scopeSeg, scopeActiveBadge
		]),
		scopeDescEl
	], null, { settingKey: 'intercept_scope' });

	tunIfaceRow = makeSettingRow('Интерфейс TUN (tun_iface)', 'Имя виртуального интерфейса для режимов TUN / TUN Auto (по умолчанию singtun0).', tunIfaceIn, 'tun_iface');
	tunStackRow = makeSettingRow('Стек TUN', 'Сетевой стек sing-box для ручного TUN-режима (mixed, system или gvisor).', tunStackSel, 'tun_stack');
	tunAutoStackRow = makeSettingRow('Стек TUN Auto', 'Сетевой стек sing-box для Auto Redirect. По умолчанию system. Для mixed и gvisor нужна сборка с with_gvisor.', tunAutoStackSel, 'tun_auto_stack');
	multiQueueRow = makeFlagRow('tun_multi_queue', 'Несколько очередей TUN', 'Использует multi_queue нативного стека sing-tun. Включайте для сравнительного теста на установленном sing-box 1.15+.');
	tunMtuInterceptRow = makeSettingRow('MTU интерфейса TUN (tun_mtu)', 'Размер MTU виртуального интерфейса TUN (1280–9000, по умолчанию 1500). При переключении на TPROXY значение сохраняется.', wrapCoreControl(tunMtuInterceptIn, tunMtuInterceptError, tunMtuInterceptChipsHost), 'tun_mtu');
	tproxyPortRow = makeSettingRow('Локальный порт TPROXY', 'TCP/UDP порт прозрачного перехвата nftables при режиме TPROXY.', wrapCoreControl(tproxyPortIn, tproxyPortError), 'tproxy_port');
	var tunAutoAdvContent = E('div', { 'class': 'xui-form' }, [
		makeFlagRow('tun_auto_strict_route', 'Строгая маршрутизация (strict_route)', 'Ограничивает утечки трафика мимо TUN; включайте осторожно при наличии VPN/LAN-маршрутов.'),
		makeSettingRow('Таблица маршрутизации (iproute2_table_index)', 'Изолированный индекс таблицы маршрутизации (по умолчанию 107; не конфликтует с 105/106).', wrapCoreControl(tunAutoTableIn, tunAutoTableErr), 'tun_auto_table_index'),
		makeSettingRow('Приоритет ip rule (iproute2_rule_index)', 'Начальный индекс ip rule для sing-box (по умолчанию 9000, занимает 3 слота).', wrapCoreControl(tunAutoRuleIn, tunAutoRuleErr), 'tun_auto_rule_index'),
		makeSettingRow('Fallback ip rule (sing-box 1.13+)', 'Приоритет резервного правила iproute2 (32768–65000, по умолчанию 32768).', wrapCoreControl(tunAutoFbRuleIn, tunAutoFbRuleErr), 'tun_auto_fallback_rule_index'),
		makeSettingRow('Номер очереди NFQUEUE', 'Для pre-match в sing-box 1.13+. Значение 0 оставляет очередь по умолчанию (100). Занятый другим слушателем номер будет отклонён.', nfqueueIn, 'tun_auto_nfqueue'),
		makeSettingRow('auto_redirect_input_mark', 'fwmark входящего перехвата (внутри битов 0..7, не пересекается с QoS 0x0fff0000). По умолчанию 0x10.', wrapCoreControl(tunAutoInMarkIn, tunAutoInMarkErr), 'tun_auto_input_mark'),
		makeSettingRow('auto_redirect_output_mark', 'fwmark исходящего/прямого трафика (внутри битов 0..7). По умолчанию 0x40.', wrapCoreControl(tunAutoOutMarkIn, tunAutoOutMarkErr), 'tun_auto_output_mark'),
		makeSettingRow('auto_redirect_reset_mark (sing-box 1.13+)', 'fwmark для сброса соединений (внутри битов 0..7). По умолчанию 0x80.', wrapCoreControl(tunAutoResetMarkIn, tunAutoResetMarkErr), 'tun_auto_reset_mark'),
		makeSettingRow('Исключённые интерфейсы (exclude_interface)', 'Список сетевых интерфейсов через запятую (например wg0, tailscale0), исключаемых из перехвата.', tunAutoExIfIn, 'tun_auto_exclude_ifaces'),
		makeSettingRow('Исключённые подсети (route_exclude_address)', 'Дополнительные CIDR через запятую, исключаемые на уровне ядра из перенаправления в sing-box.', tunAutoExAddrIn, 'tun_auto_exclude_address'),
		makeFlagRow('tun_auto_exclude_mptcp', 'Исключить MPTCP (sing-box 1.13+)', 'Передаёт multipath TCP в обход Auto Redirect для совместимости с клиентами.')
	]);
	tunAutoAdvCollapse = buildSettingsCollapse(
		ctx,
		'tun-auto-advanced',
		'Расширенные параметры TUN Auto Redirect',
		tunAutoAdvContent,
		false,
		'iproute2 / fwmark',
		['tun_auto_strict_route', 'tun_auto_table_index', 'tun_auto_rule_index', 'tun_auto_fallback_rule_index', 'tun_auto_input_mark', 'tun_auto_output_mark', 'tun_auto_reset_mark', 'tun_auto_exclude_ifaces', 'tun_auto_exclude_address', 'tun_auto_exclude_mptcp', 'tun_auto_nfqueue'],
		'sliders'
	);
	syncInterceptModeRows();

	var interceptDnsContent = E('div', { 'class': 'xui-form' }, [
		makeSettingRow('Быстрая настройка ядра', 'Подобрать способ перехвата, DNS и параметры TUN под этот роутер.', E('button', {
			'type': 'button',
			'class': 'xui-btn',
			'disabled': !cfg.global || g.mode === 'external' ? 'disabled' : null,
			'click': openCoreProfile
		}, 'Автонастройка')),
		scopeRow,
		scopeWarningsHost,
		makeSettingRow(
			'Способ перехвата',
			'Выберите механизм перехвата трафика: TPROXY (nftables), ручной TUN или нативный TUN Auto Redirect (sing-box).',
			interceptSel,
			'intercept_mode'
		),
		interceptModeInfoHost,
		tunIfaceRow,
		tunStackRow,
		tunAutoStackRow,
		multiQueueRow,
		tunMtuInterceptRow,
		tproxyPortRow,
		tunAutoAdvCollapse,
		makeSettingRow('Политика IPv6', 'Поведение маршрутизации для IPv6 соединений.', ipv6Sel, 'ipv6_mode'),
		makeFlagRow('block_quic_on_proxy', 'Отключать QUIC/HTTP3 на проксируемых доменах', 'Принудительно переводит браузеры с UDP/443 QUIC на TCP/TLS для стабильной маршрутизации.'),
		networkPanel
	]);
	container.appendChild(buildSettingsCollapse(ctx, 'intercept-dns', 'Перехват трафика', interceptDnsContent, true, effScopeMeta.label, ['intercept_scope', 'intercept_mode', 'tun_iface', 'tun_stack', 'tun_auto_stack', 'tun_mtu', 'tun_multi_queue', 'tproxy_port', 'tun_auto_strict_route', 'tun_auto_table_index', 'tun_auto_rule_index', 'tun_auto_fallback_rule_index', 'tun_auto_input_mark', 'tun_auto_output_mark', 'tun_auto_reset_mark', 'tun_auto_exclude_ifaces', 'tun_auto_exclude_address', 'tun_auto_exclude_mptcp', 'tun_auto_nfqueue', 'ipv6_mode', 'block_quic_on_proxy', 'source_ifaces', 'wan_iface', 'restart_on_wan_up', 'skip_dnsmasq'], 'layers'));

	// Router Self-Traffic (OUTPUT) settings
	var routerModeSel = E('select', { 'class': 'xui-select obs-inp obs-set-select' }, [
		E('option', { 'value': 'sections', 'selected': draft.router_traffic_mode === 'sections' ? 'selected' : null }, 'По секциям (Рекомендуется — FakeIP и GitHub/apk работают с роутера)'),
		E('option', { 'value': 'direct', 'selected': draft.router_traffic_mode === 'direct' ? 'selected' : null }, 'Direct (Напрямую через WAN, с защитой FakeIP)'),
		E('option', { 'value': 'proxy', 'selected': draft.router_traffic_mode === 'proxy' ? 'selected' : null }, 'Через выбранный Outbound (весь внешний трафик роутера)')
	]);

	var routerOutboundChoices = [
		{ value: '', label: 'Авто (основной прокси)' }
	];
	var seenRouterOut = { '': true };
	outs.forEach(function(ob) {
		if (!ob || truba_api.isBuiltinClientOutbound(ob)) return;
		var oid = String(ob.id || ob['.name'] || ob.tag || '').trim();
		if (!oid || seenRouterOut[oid]) return;
		seenRouterOut[oid] = true;
		var lbl = String(ob.name || ob.tag || oid).trim() + ' (' + String(ob.type || 'proxy').trim() + ')';
		routerOutboundChoices.push({ value: oid, label: lbl });
	});
	if (draft.router_traffic_outbound && !seenRouterOut[draft.router_traffic_outbound]) {
		routerOutboundChoices.push({
			value: draft.router_traffic_outbound,
			label: draft.router_traffic_outbound + ' (сохранённый)'
		});
	}

	var routerOutboundSel = E('select', {
		'class': 'xui-select obs-inp obs-set-select',
		'disabled': draft.router_traffic_mode !== 'proxy' ? 'disabled' : null
	}, routerOutboundChoices.map(function(o) {
		return E('option', {
			'value': o.value,
			'selected': String(draft.router_traffic_outbound || '') === o.value ? 'selected' : null
		}, o.label);
	}));
	routerOutboundSel.addEventListener('change', function() {
		draft.router_traffic_outbound = routerOutboundSel.value;
		syncDirtyUi();
	});

	var routerOutboundRow = makeSettingRow(
		'Outbound для трафика роутера',
		'Используется при режиме «Через выбранный Outbound». При значении «Авто» выбирается основной активный прокси.',
		routerOutboundSel,
		'router_traffic_outbound'
	);
	routerOutboundRow.hidden = draft.router_traffic_mode !== 'proxy';

	routerModeSel.addEventListener('change', function() {
		draft.router_traffic_mode = routerModeSel.value;
		var isProxyMode = draft.router_traffic_mode === 'proxy';
		routerOutboundRow.hidden = !isProxyMode;
		routerOutboundSel.disabled = !isProxyMode;
		syncDirtyUi();
	});

	var routerBypassPortsIn = E('input', {
		'type': 'text',
		'class': 'xui-inp obs-inp obs-mono',
		'placeholder': '123, 51820',
		'value': draft.router_bypass_ports || ''
	});
	routerBypassPortsIn.addEventListener('input', function() {
		draft.router_bypass_ports = routerBypassPortsIn.value;
		syncDirtyUi();
	});

	var routerTrafficMeta = draft.router_traffic_mode === 'direct'
		? 'Direct'
		: (draft.router_traffic_mode === 'proxy' ? ('Outbound: ' + (draft.router_traffic_outbound || 'Авто')) : 'По секциям');
	var routerTrafficContent = E('div', { 'class': 'xui-form' }, [
		E('div', { 'class': 'xui-alert info' }, [
			icons.svg('shield', { size: 15, class: 'obs-inline-icon' }),
			E('div', {}, 'Исходящий трафик самого роутера (git, apk/opkg, curl) защищён от петель антипетлевой меткой routing_mark (0x04) и сохраняет корректную обработку FakeIP.')
		]),
		makeSettingRow(
			'Режим трафика самого роутера',
			'Определяет, как маршрутизируются подключения самого OpenWrt-роутера (OUTPUT): по общим секциям (GitHub/apk), напрямую в WAN или принудительно через Outbound.',
			routerModeSel,
			'router_traffic_mode'
		),
		routerOutboundRow,
		makeFlagRow(
			'router_bypass_lan',
			'Всегда обходить LAN / RFC1918 и локальные адреса',
			'Локальные подсети (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16) и link-local адреса всегда идут напрямую без проксирования.'
		),
		makeSettingRow(
			'Исключённые порты роутера (direct, через запятую, напр. 123, 51820)',
			'Исходящие порты самого роутера (например NTP 123, WireGuard 51820), которые всегда идут напрямую через WAN.',
			routerBypassPortsIn,
			'router_bypass_ports'
		)
	]);
	container.appendChild(buildSettingsCollapse(
		ctx,
		'router-traffic',
		'Трафик роутера',
		routerTrafficContent,
		true,
		routerTrafficMeta,
		['router_traffic_mode', 'router_traffic_outbound', 'router_bypass_lan', 'router_bypass_ports'],
		'shield'
	));

	container.appendChild(offloadCollapse);

	geoCustomDirRow = makeSettingRow('Пользовательская директория Geo (geo_custom_dir)', 'Абсолютный путь в /etc/truba_proxy/, /mnt/ или /tmp/truba_proxy/.', geoCustomDirIn, 'geo_custom_dir');
	geoCustomDirRow.hidden = (draft.geo_storage !== 'custom');
	var geoSettings = E('div', { 'class': 'xui-form' }, [
		makeSettingRow(
			'Хранилище Geo-файлов и Rule-Sets (geo_storage)',
			'Крупные .dat базы хранятся постоянно и читаются напрямую с диска (только чтение, без износа Flash и без копирования в RAM). В RAM (/tmp/truba_proxy) размещаются только компактные скомпилированные .srs rule-set (~1–2 МБ), подписки и кэш FakeIP.',
			geoStorageSel,
			'geo_storage'
		),
		geoCustomDirRow
	]);
	var geoStorageCollapse = buildSettingsCollapse(ctx, 'geo-storage', 'Геоданные и обслуживание', geoSettings, true, geoStorageMetaLabel(draft.geo_storage || 'flash'), ['geo_storage', 'geo_custom_dir'], 'layers');
	geoCollapseMetaEl = geoStorageCollapse.querySelector('.xui-collapse-head .xui-tag.muted');
	container.appendChild(geoStorageCollapse);

	var geoHelpers = Object.assign({}, h, {
		settingsDraft: draft,
		isFieldDirty: isFieldDirty,
		onDraftChange: syncDirtyUi
	});

	var geofilesCard = (proxy_geo_ui && typeof proxy_geo_ui.buildGeofilesCard === 'function')
		? proxy_geo_ui.buildGeofilesCard(ctx, geoHelpers)
		: E('div', { 'class': 'xui-alert warn' }, 'Модуль Geofiles недоступен.');
	container.appendChild(geofilesCard);

	if (proxy_geo_ui && typeof proxy_geo_ui.buildCustomRulesetsCard === 'function') {
		var customRulesetsCard = proxy_geo_ui.buildCustomRulesetsCard(ctx, geoHelpers);
		if (customRulesetsCard) container.appendChild(customRulesetsCard);
	}

	var geoAutoCard = (proxy_geo_ui && typeof proxy_geo_ui.buildGeoAutoUpdateCard === 'function')
		? proxy_geo_ui.buildGeoAutoUpdateCard(ctx, geoHelpers)
		: E('div', { 'class': 'xui-alert warn' }, 'Модуль автообновления Geodata недоступен.');
	if (geoAutoCard && geoAutoCard.querySelector) {
		var autoHead = geoAutoCard.querySelector('.xui-collapse-head');
		if (autoHead && !autoHead.hasAttribute('data-card-keys')) {
			autoHead.setAttribute('data-card-keys', 'auto_update_enabled,auto_update_geofiles,auto_update_rulesets,auto_update_subs,auto_update_cron,github_mirror_mode,github_mirror_custom,geo_update_outbound,ru_direct_source,catalog_default_source,catalog_enabled_sources');
			if (!autoHead.querySelector('.xui-dirty-badge')) {
				var autoRight = autoHead.querySelector('.xui-toolbar-right') || autoHead;
				autoRight.insertBefore(E('span', { 'class': 'xui-dirty-badge', 'hidden': 'hidden' }), autoRight.firstChild);
			}
		}
	}
	container.appendChild(geoAutoCard);

	function validateCoreSettings(focusFirst) {
		var tuningInputs = [udpNatMaxIn];
		if (draft.intercept_mode === 'tun_auto') tuningInputs.push(nfqueueIn);
		for (var input of tuningInputs) {
			if (!isValidIntInRange(input.value, 0, Number(input.max))) {
				ui.addNotification(null, E('p', 'Укажите целое значение от 0 до ' + input.max + ' для ' + (input === nfqueueIn ? 'NFQUEUE.' : 'UDP NAT.')), 'warning');
				return false;
			}
		}
		var firstInvalid = null;
		var isTunLike = (draft.intercept_mode === 'tun' || draft.intercept_mode === 'tun_auto');
		if (!isTunLike) {
			var portValid = isValidTcpPort(draft.tproxy_port);
			setCoreFieldError(tproxyPortIn, tproxyPortError, portValid ? '' : 'Укажите целый порт от 1 до 65535.');
			if (!portValid && !firstInvalid) firstInvalid = tproxyPortIn;
		} else {
			setCoreFieldError(tproxyPortIn, tproxyPortError, '');
		}
		var gomemValid = isValidGoMemLimit(draft.gomemlimit);
		setCoreFieldError(gomemIn, gomemError, gomemValid ? '' : 'Укажите значение вида 32MiB, 64MiB, 128MiB, auto или off.');
		if (!gomemValid && !firstInvalid) firstInvalid = gomemIn;
		if (isTunLike) {
			var mtuValid = isValidTunMtu(draft.tun_mtu);
			setCoreFieldError(tunMtuInterceptIn, tunMtuInterceptError, mtuValid ? '' : 'Укажите целое значение MTU от 1280 до 9000.');
			if (!mtuValid && !firstInvalid) firstInvalid = tunMtuInterceptIn;
		} else {
			setCoreFieldError(tunMtuInterceptIn, tunMtuInterceptError, '');
		}
		if (draft.intercept_mode === 'tun_auto') {
			var tblOk = isValidIntInRange(draft.tun_auto_table_index, 100, 65000);
			setCoreFieldError(tunAutoTableIn, tunAutoTableErr, tblOk ? '' : 'Индекс таблицы: 100–65000.');
			if (!tblOk && !firstInvalid) firstInvalid = tunAutoTableIn;
			var ruleOk = isValidIntInRange(draft.tun_auto_rule_index, 100, 32000);
			setCoreFieldError(tunAutoRuleIn, tunAutoRuleErr, ruleOk ? '' : 'Приоритет ip rule: 100–32000.');
			if (!ruleOk && !firstInvalid) firstInvalid = tunAutoRuleIn;
			var fbOk = isValidIntInRange(draft.tun_auto_fallback_rule_index, 32768, 65000);
			setCoreFieldError(tunAutoFbRuleIn, tunAutoFbRuleErr, fbOk ? '' : 'Fallback rule: 32768–65000.');
			if (!fbOk && !firstInvalid) firstInvalid = tunAutoFbRuleIn;
			var mIn = parseFwmarkInput(draft.tun_auto_input_mark);
			var mOut = parseFwmarkInput(draft.tun_auto_output_mark);
			var mRst = parseFwmarkInput(draft.tun_auto_reset_mark);
			var qosMask = 0x0fff0000;
			var checkMark = function(val, el, errEl) {
				var msg = '';
				if (val == null) msg = 'Укажите hex (напр. 0x10) или число 1..4294967295.';
				else if ((val & qosMask) !== 0) msg = 'Конфликт с битами QoS (0x0fff0000). Используйте биты 0..7.';
				setCoreFieldError(el, errEl, msg);
				if (msg && !firstInvalid) firstInvalid = el;
			};
			checkMark(mIn, tunAutoInMarkIn, tunAutoInMarkErr);
			checkMark(mOut, tunAutoOutMarkIn, tunAutoOutMarkErr);
			checkMark(mRst, tunAutoResetMarkIn, tunAutoResetMarkErr);
			if (mIn != null && mOut != null && mIn === mOut) {
				setCoreFieldError(tunAutoOutMarkIn, tunAutoOutMarkErr, 'Метка output должна отличаться от input.');
				if (!firstInvalid) firstInvalid = tunAutoOutMarkIn;
			}
			if (mRst != null && (mRst === mIn || mRst === mOut)) {
				setCoreFieldError(tunAutoResetMarkIn, tunAutoResetMarkErr, 'Метка reset должна отличаться от input/output.');
				if (!firstInvalid) firstInvalid = tunAutoResetMarkIn;
			}
		} else {
			setCoreFieldError(tunAutoTableIn, tunAutoTableErr, '');
			setCoreFieldError(tunAutoRuleIn, tunAutoRuleErr, '');
			setCoreFieldError(tunAutoFbRuleIn, tunAutoFbRuleErr, '');
			setCoreFieldError(tunAutoInMarkIn, tunAutoInMarkErr, '');
			setCoreFieldError(tunAutoOutMarkIn, tunAutoOutMarkErr, '');
			setCoreFieldError(tunAutoResetMarkIn, tunAutoResetMarkErr, '');
		}
		if (firstInvalid && focusFirst) {
			var parentBody = firstInvalid.closest ? firstInvalid.closest('.xui-collapse-body') : null;
			if (parentBody && parentBody.hidden) {
				var parentCollapse = parentBody.parentNode;
				var parentHead = parentCollapse ? parentCollapse.querySelector('.xui-collapse-head') : null;
				if (parentHead) parentHead.click();
			}
			firstInvalid.focus();
		}
		if (firstInvalid) return false;
		var cronVal = String(draft.auto_update_cron || '').trim();
		if (cronVal && cronVal.split(/\s+/).length !== 5) {
			ui.addNotification(null, E('p', 'Cron-расписание автообновления должно содержать 5 полей, например: 0 4 * * *'), 'warning');
			return false;
		}
		return true;
	}

	function makeFlagRow(key, title, desc) {
		return makeSettingRow(title, desc, ui_kit.makeSwitch({
			checked: draft[key] === '1',
			onLabel: 'Вкл',
			offLabel: 'Выкл',
			onChange: function(next) { draft[key] = next ? '1' : '0'; syncDirtyUi(); }
		}), key);
	}

	// Single Unified Action Bar + Preview + Backup + Panic Restore
	var saveGlobalBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn',
		'click': function() {
			if (!validateCoreSettings(true)) return;
			saveGlobalBtn.disabled = true;
			truba_api.saveGlobal(draft).then(function(res) {
				saveGlobalBtn.disabled = false;
				if (!res || res.ok !== true) {
					ui.addNotification(null, E('p', 'Ошибка сохранения настроек: ' + ((res && (res.error || res.message)) || 'некорректный ответ')), 'danger');
					return;
				}
				state.trubaGlobalBaseline = cloneGlobalDraft(draft);
				baseline = state.trubaGlobalBaseline;
				syncDirtyUi();
				ui.addNotification(null, E('p', 'Настройки сохранены в UCI'), 'info');
				if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
				if (typeof h.fetchTrubaStatus === 'function') h.fetchTrubaStatus(true);
			}).catch(function(err) {
				saveGlobalBtn.disabled = false;
				ui.addNotification(null, E('p', 'Ошибка saveGlobal: ' + (err ? err.message : '')), 'danger');
			});
		}
	}, [icons.svg('check', { class: 'obs-inline-icon' }), 'Сохранить']);

	function showSettingsActionError(prefix, message) {
		if (typeof h.notifyActionError === 'function') {
			h.notifyActionError(prefix, message);
			return;
		}
		var actions = [E('p', { 'style': 'margin:0 0 6px;' }, prefix + ': ' + message)];
		if (typeof h.openPanelLogs === 'function' || typeof h.switchProxySubTab === 'function') {
			actions.push(E('button', {
				'type': 'button',
				'class': 'btn cbi-button',
				'style': 'margin-top:4px;',
				'click': function() {
					if (typeof h.openPanelLogs === 'function') h.openPanelLogs();
					else if (typeof h.switchProxySubTab === 'function') h.switchProxySubTab('logs');
				}
			}, 'Открыть логи панели'));
		}
		ui.addNotification(null, E('div', {}, actions), 'danger');
	}

	var applyIsBusy = !!(state.trubaApplying || (state.trubaActionBusy && state.trubaActionOp === 'apply'));
	var applyBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn primary' + (applyIsBusy ? ' is-busy' : ''),
		'disabled': (state.trubaApplying || state.trubaActionBusy) ? 'disabled' : null,
		'aria-busy': applyIsBusy ? 'true' : null,
		'style': applyIsBusy ? BUSY_BTN_STYLE : null,
		'title': 'Сохранить все настройки, скомпилировать конфиг, проверить и применить (с 15с авто-откатом)',
		'click': function() {
			if (state.trubaApplying || state.trubaActionBusy || !validateCoreSettings(true)) return;
			var runApply = function() {
				return truba_api.saveGlobal(draft).then(function(saveRes) {
					if (!saveRes || saveRes.ok !== true) {
						throw new Error('Сохранение настроек не выполнено: ' + ((saveRes && (saveRes.error || saveRes.message)) || 'некорректный ответ saveGlobal'));
					}
					state.trubaGlobalBaseline = cloneGlobalDraft(draft);
					baseline = state.trubaGlobalBaseline;
					syncDirtyUi();
					if (typeof h.runProxyAction === 'function') {
						return h.runProxyAction('apply', {
							btnEl: applyBtn,
							successMessage: 'Конфигурация успешно скомпилирована, проверена и применена!',
							errorPrefix: 'Ошибка применения конфига'
						});
					}
					state.trubaApplying = true;
					state.trubaApplyStep = 'Сохранение и сборка...';
					setBusyBtnState(applyBtn, true);
					return truba_api.runTrackedAction('apply', {
						onProgress: function(st) {
							var msg = st && (st.message || st.step);
							if (!msg) return;
							state.trubaApplyStep = String(msg);
						}
					}).then(function(res) {
						state.trubaApplying = false;
						state.trubaApplyStep = '';
						setBusyBtnState(applyBtn, false);
						if (!res || res.ok !== true) {
							var errMsg = (res && (res.detail || res.error || (res.errors && res.errors[0]) || res.message)) || 'Проверка не пройдена (выполнен автоматический откат к last_good)';
							showSettingsActionError('Ошибка применения конфига', errMsg);
						} else {
							ui.addNotification(null, E('p', 'Конфигурация успешно скомпилирована, проверена и применена!'), 'info');
						}
						if (typeof h.fetchTrubaStatus === 'function') h.fetchTrubaStatus(true);
						if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
						if (typeof h.fetchProxyData === 'function') h.fetchProxyData(true);
					});
				});
			};

			runApply().catch(function(err) {
				state.trubaApplying = false;
				state.trubaApplyStep = '';
				setBusyBtnState(applyBtn, false);
				showSettingsActionError('Ошибка applyConfig', (err && (err.detail || err.message)) || 'неизвестная ошибка');
			});
		}
	}, [icons.svg('play', { class: 'obs-inline-icon' }), 'Сохранить и применить']);

	var previewBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn ghost',
		'title': 'Предпросмотр сгенерированного sing-box JSON и nftables',
		'click': openConfigPreviewModal
	}, [icons.svg('search', { class: 'obs-inline-icon' }), 'Предпросмотр']);

	var exportBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn sm',
		'click': function() {
			truba_api.exportBackup().then(function(res) {
				if (!res || typeof res !== 'object' || res.ok === false) {
					throw new Error((res && (res.error || res.message)) || 'Сервер не вернул данные бэкапа');
				}
				var payload = (res.backup && typeof res.backup === 'object') ? res.backup : res;
				if (payload.schema !== 'truba_proxy_backup') {
					throw new Error('Некорректный формат бэкапа (отсутствует schema: truba_proxy_backup)');
				}
				var dataStr = JSON.stringify(payload, null, 2);
				var blob = new Blob([dataStr], { type: 'application/json' });
				var url = URL.createObjectURL(blob);
				var a = document.createElement('a');
				a.href = url;
				a.download = 'truba_proxy_backup_' + new Date().toISOString().slice(0, 10) + '.json';
				document.body.appendChild(a);
				a.click();
				document.body.removeChild(a);
				URL.revokeObjectURL(url);
				ui.addNotification(null, E('p', 'JSON-бэкап конфигурации экспортирован'), 'info');
			}).catch(function(err) {
				ui.addNotification(null, E('p', 'Ошибка экспорта бэкапа: ' + (err ? err.message : '')), 'danger');
			});
		}
	}, [icons.svg('download', { size: 13, class: 'obs-inline-icon' }), 'Экспорт JSON бэкапа']);

	var importFileIn = E('input', {
		'type': 'file',
		'accept': '.json',
		'style': 'display:none;'
	});
	importFileIn.addEventListener('change', function() {
		var f = importFileIn.files && importFileIn.files[0];
		importFileIn.value = '';
		if (!f) return;
		var reader = new FileReader();
		reader.onload = function() {
			var parsed;
			try {
				parsed = JSON.parse(String(reader.result || '{}'));
			} catch (e) {
				ui.addNotification(null, E('p', 'Некорректный JSON файл бэкапа'), 'danger');
				return;
			}
			truba_api.importBackup(parsed).then(function(res) {
				if (!res || res.ok !== true) {
					ui.addNotification(null, E('p', 'Ошибка импорта бэкапа: ' + ((res && (res.error || res.message)) || 'некорректный ответ')), 'danger');
					return;
				}
				ui.addNotification(null, E('p', 'Конфигурация truba-proxy успешно восстановлена из бэкапа'), 'info');
				if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
			}).catch(function(err) {
				ui.addNotification(null, E('p', 'Ошибка RPC importBackup: ' + (err ? err.message : '')), 'danger');
			});
		};
		reader.readAsText(f);
	});

	var importBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn sm',
		'click': function() { importFileIn.click(); }
	}, [icons.svg('upload', { size: 13, class: 'obs-inline-icon' }), 'Импорт JSON бэкапа']);

	var panicBtn = null;

	function doPanicRestore() {
		var targetBtn = (panicBtn && panicBtn.tagName === 'BUTTON') ? panicBtn : (panicBtn ? panicBtn.querySelector('button') : null);
		if (typeof h.runProxyAction === 'function') {
			h.runProxyAction('restore', {
				btnEl: targetBtn,
				errorPrefix: 'Ошибка аварийного сброса'
			});
			return;
		}
		state.trubaRestoring = true;
		state.trubaRestoreStep = 'Восстановление прямого WAN...';
		setBusyBtnState(targetBtn, true);
		truba_api.runTrackedAction('restore', {
			onProgress: function(st) {
				var msg = st && (st.message || st.step);
				if (!msg) return;
				state.trubaRestoreStep = String(msg);
			}
		}).then(function(res) {
			state.trubaRestoring = false;
			state.trubaRestoreStep = '';
			setBusyBtnState(targetBtn, false);
			if (res && res.ok === false) {
				showSettingsActionError('Ошибка аварийного сброса', res.detail || res.error || res.message || '');
				return;
			}
			var acts = (res && Array.isArray(res.actions)) ? res.actions.join('; ') : 'Прямой доступ в интернет восстановлен';
			ui.addNotification(null, E('p', 'Аварийный сброс выполнен: ' + acts), 'warning');
			if (typeof h.fetchTrubaStatus === 'function') h.fetchTrubaStatus(true);
			if (typeof h.fetchProxyData === 'function') h.fetchProxyData(true);
		}).catch(function(err) {
			state.trubaRestoring = false;
			state.trubaRestoreStep = '';
			setBusyBtnState(targetBtn, false);
			showSettingsActionError('Ошибка restoreNativeInternet', (err && (err.detail || err.message)) || '');
		});
	}

	var panicIsBusy = !!((state.trubaActionBusy && state.trubaActionOp === 'restore') || state.trubaRestoring);
	panicBtn = panicIsBusy
		? E('button', {
			'type': 'button',
			'class': 'xui-btn danger is-busy',
			'disabled': 'disabled',
			'aria-busy': 'true',
			'style': BUSY_BTN_STYLE
		}, [icons.svg('alert', { class: 'obs-inline-icon' }), 'Аварийный прямой WAN (Panic Restore)'])
		: (ctx.renderConfirmBtn ? ctx.renderConfirmBtn({
			key: 'truba_panic_restore',
			label: 'Аварийный прямой WAN (Panic Restore)',
			promptText: 'Сбросить перехват и вернуть прямой WAN?',
			btnClass: 'xui-btn danger',
			title: 'Немедленно удалить таблицу inet truba_proxy, очистить ip rule 100..119, убрать dnsmasq drop-in и остановить ядро прокси (< 2 сек)',
			onConfirm: doPanicRestore
		}) : E('button', {
			'type': 'button',
			'class': 'xui-btn danger',
			'click': doPanicRestore
		}, [icons.svg('alert', { class: 'obs-inline-icon' }), 'Аварийный прямой WAN']));

	var maintenanceContent = E('div', { 'class': 'xui-form' }, [
		E('div', { 'class': 'xui-toolbar' }, [
			E('div', { 'class': 'xui-toolbar-left' }, [exportBtn, importBtn, importFileIn]),
			E('div', { 'class': 'xui-toolbar-right' }, [panicBtn])
		])
	]);
	container.appendChild(buildSettingsCollapse(ctx, 'maintenance', 'Резервное копирование и аварийное восстановление', maintenanceContent, true, null, null, 'settings'));
	container.appendChild(E('div', { 'class': 'xui-settings-actions' }, [
		footerStatusHost,
		E('div', { 'class': 'xui-toolbar-right' }, [previewBtn, saveGlobalBtn, applyBtn])
	]));

	syncDirtyUi();
	return container;
}

return baseclass.extend({
	buildProxyCoreSettingsPanel: buildProxyCoreSettingsPanel
});
