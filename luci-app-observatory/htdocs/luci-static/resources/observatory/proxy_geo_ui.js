'use strict';
'require baseclass';
'require ui';
'require observatory.truba_api as truba_api';
'require observatory.utils as utils';
'require observatory.icons as icons';

var BUILTIN_GEO_FILES = [
	{ id: 'geosite_dat', name: 'geosite.dat', kind: 'geosite' },
	{ id: 'geoip_dat', name: 'geoip.dat', kind: 'geoip' },
	{ id: 'geosite_ru_dat', name: 'geosite_RU.dat', kind: 'geosite' },
	{ id: 'geoip_ru_dat', name: 'geoip_RU.dat', kind: 'geoip' }
];

var CATALOG_CATEGORIES = [
	{ id: 'all', label: 'Все категории' },
	{ id: 'base_ru', label: 'Базовые и РФ' },
	{ id: 'video', label: 'Видео и стриминг' },
	{ id: 'social', label: 'Соцсети и мессенджеры' },
	{ id: 'ai_dev', label: 'AI и разработка' },
	{ id: 'gaming', label: 'Игровые платформы' },
	{ id: 'filter', label: 'Фильтрация и торренты' },
	{ id: 'tachyon', label: 'Tachyon (Dushnilin)' }
];

function toArray(val) {
	if (Array.isArray(val))
		return val.map(function(x) { return String(x == null ? '' : x).trim(); }).filter(Boolean);
	if (val == null || val === '') return [];
	return String(val).split(/[\n,;\s]+/).map(function(x) { return x.trim(); }).filter(Boolean);
}

function unique(list) {
	var seen = {};
	return (list || []).filter(function(x) {
		if (!x || seen[x]) return false;
		seen[x] = true;
		return true;
	});
}

function idOf(item) {
	return item && (item.id || item['.name'] || item.tag || '') || '';
}

function flagEnabled(value, fallback) {
	if (value == null || value === '') return fallback !== false;
	return !(value === false || value === 0 || value === '0' || value === 'false' || value === 'no');
}

function fileNameOf(asset) {
	var raw = String((asset && (asset.filename || asset.local_path || asset.url)) || (asset && asset.name) || '');
	raw = raw.split('?')[0].split('#')[0].replace(/\/+$/, '');
	var parts = raw.split('/');
	return parts[parts.length - 1] || String((asset && asset.name) || 'geo.dat');
}

function isBuiltinAsset(asset) {
	var fn = fileNameOf(asset);
	return BUILTIN_GEO_FILES.some(function(b) { return b.name === fn; });
}

function storageDir(cfg) {
	var g = (cfg && cfg.global) || {};
	if (g.geo_storage === 'tmp') return '/tmp/truba_proxy/geo/';
	if (g.geo_storage === 'custom' && g.geo_custom_dir)
		return String(g.geo_custom_dir).replace(/\/+$/, '') + '/';
	return '/etc/truba_proxy/geo/';
}

function normalizeAssets(cfg, supplied) {
	var source = supplied || (cfg && cfg.geo_assets) || [];
	var list = source.map(function(a) {
		var copy = Object.assign({}, a || {});
		copy.filename = fileNameOf(copy);
		copy.kind = copy.kind === 'geoip' || copy.filename.toLowerCase().indexOf('geoip') >= 0 ? 'geoip' : 'geosite';
		copy.builtin = copy.builtin === true || isBuiltinAsset(copy);
		return copy;
	});
	BUILTIN_GEO_FILES.forEach(function(b) {
		var exists = list.some(function(a) { return a.filename === b.name; });
		if (!exists) {
			list.push({
				id: b.id,
				name: b.name,
				filename: b.name,
				kind: b.kind,
				builtin: true,
				source_type: 'url',
				local_path: storageDir(cfg) + b.name,
				present: false,
				size: 0,
				last_updated: ''
			});
		}
	});
	return list;
}

function assetPresent(asset) {
	if (!asset) return false;
	if (asset.present != null) return flagEnabled(asset.present, false);
	if (asset.exists != null) return flagEnabled(asset.exists, false);
	if (asset.file_present != null) return flagEnabled(asset.file_present, false);
	return true;
}

function fmtNumber(value) {
	var n = Number(value);
	if (!isFinite(n)) return '0';
	try { return Math.round(n).toLocaleString('ru-RU'); } catch (_) { return String(Math.round(n)); }
}

function fmtBytes(value) {
	var n = Number(value) || 0;
	if (utils && typeof utils.fmtBytes === 'function') return utils.fmtBytes(n);
	if (n >= 1048576) return (n / 1048576).toFixed(2) + ' MB';
	if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
	return n + ' B';
}

function fmtDateTime(value) {
	if (value == null || value === '') return '';
	var raw = String(value).trim();
	var ts;
	if (/^\d+(\.\d+)?$/.test(raw)) {
		var n = Number(raw);
		ts = n < 1000000000000 ? n * 1000 : n;
	} else {
		ts = Date.parse(raw.replace(' ', 'T'));
	}
	if (!isFinite(ts)) return raw;
	var d = new Date(ts);
	if (!isFinite(d.getTime())) return raw;
	function p(x) { return x < 10 ? '0' + x : String(x); }
	return p(d.getDate()) + '.' + p(d.getMonth() + 1) + '.' + d.getFullYear() + ', ' +
		p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

function errorText(res, fallback) {
	if (res && (res.error || res.message)) return String(res.error || res.message);
	return fallback || 'Некорректный ответ RPC';
}

function notifyError(prefix, err, helpers) {
	var msg = String((err && (err.detail || err.message)) || err || 'неизвестная ошибка');
	if (helpers && typeof helpers.notifyActionError === 'function') {
		helpers.notifyActionError(prefix, msg);
		return;
	}
	var nodes = [E('p', { 'style': 'margin:0 0 6px;' }, prefix + ': ' + msg)];
	if (helpers && (typeof helpers.openPanelLogs === 'function' || typeof helpers.switchProxySubTab === 'function')) {
		nodes.push(E('button', {
			'type': 'button',
			'class': 'btn cbi-button',
			'style': 'margin-top:4px;',
			'click': function() {
				if (typeof helpers.openPanelLogs === 'function') helpers.openPanelLogs();
				else if (typeof helpers.switchProxySubTab === 'function') helpers.switchProxySubTab('logs');
			}
		}, 'Открыть логи панели'));
	}
	ui.addNotification(null, E('div', {}, nodes), 'danger');
}

function refreshConfig(helpers) {
	if (helpers && typeof helpers.fetchTrubaConfig === 'function')
		return Promise.resolve(helpers.fetchTrubaConfig(true));
	return Promise.resolve(null);
}

function copyThemeAttrs(el) {
	if (!el || typeof document === 'undefined') return;
	var sourceEl = document.querySelector('.sm-wrap') || document.documentElement;
	var rootEl = document.documentElement;
	if (!sourceEl || typeof sourceEl.getAttribute !== 'function') return;
	['data-sm-theme', 'data-sm-mode', 'data-sm-density', 'data-sm-font', 'data-sm-font-size'].forEach(function(attr) {
		var val = sourceEl.getAttribute(attr) || (rootEl && rootEl.getAttribute(attr));
		if (val) el.setAttribute(attr, val);
	});
}

function mountModal(title, bodyEl, footerEl, wide) {
	var backdrop = E('div', { 'class': 'xui-modal-backdrop' });
	copyThemeAttrs(backdrop);
	var modal = E('section', {
		'class': 'xui-modal' + (wide === 'catalog' ? ' wide catalog' : (wide ? ' wide' : '')),
		'role': 'dialog',
		'aria-modal': 'true',
		'aria-label': title
	});
	var closeBtn = E('button', {
		'type': 'button',
		'class': 'xui-icon-btn',
		'aria-label': 'Закрыть',
		'click': function() { close(); }
	}, icons.svg('close', { size: 17 }));
	modal.appendChild(E('div', { 'class': 'xui-modal-head' }, [
		E('strong', {}, title), closeBtn
	]));
	modal.appendChild(E('div', { 'class': 'xui-modal-body' }, bodyEl));
	if (footerEl) modal.appendChild(E('div', { 'class': 'xui-modal-foot' }, footerEl));
	backdrop.appendChild(modal);

	var mount = document.querySelector('.sm-wrap');
	var ownedMount = null;
	if (!mount) {
		ownedMount = E('div', { 'class': 'sm-wrap' });
		copyThemeAttrs(ownedMount);
		document.body.appendChild(ownedMount);
		mount = ownedMount;
	}
	mount.appendChild(backdrop);

	function onKey(ev) {
		if (ev.key === 'Escape') {
			var all = document.querySelectorAll('.xui-modal-backdrop');
			if (all.length && all[all.length - 1] !== backdrop) return;
			ev.preventDefault();
			close();
		}
	}
	document.addEventListener('keydown', onKey);
	backdrop.addEventListener('click', function(ev) {
		if (ev.target === backdrop) close();
	});
	var closed = false;
	function close() {
		if (closed) return;
		closed = true;
		document.removeEventListener('keydown', onKey);
		if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
		if (ownedMount && ownedMount.parentNode) ownedMount.parentNode.removeChild(ownedMount);
	}
	return { backdrop: backdrop, modal: modal, close: close, closeButton: closeBtn };
}

function inputEl(opts) {
	opts = opts || {};
	return E('input', {
		'type': opts.type || 'text',
		'class': 'xui-inp xui-input obs-inp' + (opts.mono ? ' obs-mono' : ''),
		'placeholder': opts.placeholder || '',
		'value': opts.value == null ? '' : opts.value,
		'style': opts.style || null,
		'maxlength': opts.maxlength || null
	});
}

function selectEl(options, value, style) {
	var sel = E('select', { 'class': 'xui-select obs-inp', 'style': style || null }, options.map(function(o) {
		return E('option', { 'value': o.value }, o.label);
	}));
	if (value != null) sel.value = String(value);
	return sel;
}

function setSwitchState(btn, checked) {
	if (!btn) return;
	btn._smChecked = !!checked;
	btn.setAttribute('aria-pressed', checked ? 'true' : 'false');
}

function makeSwitch(checked, onChange, ariaLabel) {
	var btn = E('button', {
		'type': 'button',
		'class': 'xui-switch',
		'aria-label': ariaLabel || 'Включить или отключить',
		'aria-pressed': checked ? 'true' : 'false'
	});
	btn._smChecked = !!checked;
	btn.addEventListener('click', function(ev) {
		ev.stopPropagation();
		var next = !btn._smChecked;
		setSwitchState(btn, next);
		if (typeof onChange === 'function') onChange(next, btn);
	});
	return btn;
}

function geoToken(kind, asset, tag, attr) {
	var base;
	if (fileNameOf(asset) === kind + '.dat')
		base = kind + ':' + tag;
	else
		base = 'ext:' + fileNameOf(asset) + ':' + tag;
	return base + (attr ? '@' + attr : '');
}

function openGeoCategoryModal(opts) {
	opts = opts || {};
	var kind = opts.kind === 'geoip' ? 'geoip' : 'geosite';
	var assets = normalizeAssets(null, opts.geoAssets).filter(function(a) { return a.kind === kind; });
	var selected = {};
	toArray(opts.initialTokens).forEach(function(t) { selected[t] = true; });
	var current = null;
	var initialExt = toArray(opts.initialTokens).filter(function(t) { return t.indexOf('ext:') === 0; })[0];
	if (initialExt) {
		var extParts = initialExt.split(':');
		var wanted = extParts[1] || '';
		current = assets.filter(function(a) { return a.filename === wanted; })[0] || null;
	}
	if (!current)
		current = assets.filter(function(a) { return a.filename === kind + '.dat'; })[0] || assets[0] || null;
	if (!current) {
		ui.addNotification(null, E('p', {}, 'Для этого типа нет зарегистрированных Geo-баз'), 'warning');
		return null;
	}

	var inspectData = null;
	var loading = false;
	var loadError = '';
	var query = '';
	var visibleLimit = 250;
	var activeTag = '';
	var previewCache = {};
	var previewSeq = 0;
	var inspectSeq = 0;
	var updating = false;

	var fileSel = selectEl(assets.map(function(a) {
		return { value: idOf(a) || a.local_path || a.filename, label: a.filename };
	}), idOf(current) || current.local_path || current.filename, 'min-width:170px;');
	var searchIn = inputEl({ type: 'search', placeholder: 'Поиск категории', style: 'flex:1 1 220px;min-width:150px;' });
	var markBtn = E('button', { 'type': 'button', 'class': 'xui-btn sm' }, 'Отметить найденные (0)');
	var metaEl = E('span', { 'class': 'xui-tag muted', 'style': 'margin-left:auto;' }, '');
	var listEl = E('div', { 'class': 'xui-geo-list' });
	var previewEl = E('div', { 'class': 'xui-geo-preview' });
	var selectedBar = E('div', {
		'class': 'xui-selected-bar',
		'hidden': 'hidden',
		'style': 'display:none;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 10px;margin-bottom:10px;border:1px solid var(--obs-line);border-radius:8px;background:var(--obs-bg0);'
	});
	var countEl = E('span', { 'class': 'xui-tag count' }, '0 выбрано');
	var body = E('div', { 'class': 'xui-wrap' }, [
		E('div', { 'class': 'xui-toolbar', 'style': 'margin-bottom:10px;' }, [
			E('div', { 'class': 'xui-toolbar-left' }, [fileSel, searchIn, markBtn]), metaEl
		]),
		selectedBar,
		E('div', { 'class': 'xui-geo-browser' }, [listEl, previewEl])
	]);
	var closeBtn = E('button', { 'type': 'button', 'class': 'xui-btn' }, 'Закрыть');
	var applyBtn = E('button', { 'type': 'button', 'class': 'xui-btn primary' }, 'Применить');
	var modal = mountModal('Категории geo-баз', body, [
		E('div', { 'class': 'xui-toolbar-left' }, [
			E('span', { 'class': 'xui-tag muted' }, 'Отметьте категории — они станут токенами правила'), countEl
		]),
		E('div', { 'class': 'xui-toolbar-right' }, utils.notNull([closeBtn, typeof opts.onApply === 'function' ? applyBtn : null]))
	], true);
	closeBtn.addEventListener('click', modal.close);
	applyBtn.addEventListener('click', function() {
		if (typeof opts.onApply === 'function') opts.onApply(Object.keys(selected).filter(function(k) { return selected[k]; }));
		modal.close();
	});

	function selectedTokens() {
		return Object.keys(selected).filter(function(k) { return selected[k]; });
	}

	function selectedCount() {
		return selectedTokens().length;
	}

	function syncVisibleCheckboxes() {
		Array.prototype.forEach.call(listEl.querySelectorAll('[data-geo-token]'), function(el) {
			var tok = el.getAttribute('data-geo-token') || '';
			if (el.tagName === 'INPUT') el.checked = !!selected[tok];
			else el.setAttribute('aria-pressed', selected[tok] ? 'true' : 'false');
		});
	}

	function renderSelectedBar() {
		var tokens = selectedTokens();
		selectedBar.innerHTML = '';
		if (!tokens.length) {
			selectedBar.hidden = true;
			selectedBar.style.display = 'none';
			return;
		}
		selectedBar.hidden = false;
		selectedBar.style.display = 'flex';
		selectedBar.appendChild(E('span', {
			'style': 'font-size:var(--xui-text-xs);font-weight:500;color:var(--obs-text2);white-space:nowrap;'
		}, 'Выбрано (' + fmtNumber(tokens.length) + '):'));
		var pillsHost = E('div', { 'style': 'display:flex;gap:5px;flex-wrap:wrap;flex:1 1 auto;min-width:0;align-items:center;' });
		tokens.forEach(function(token) {
			var removeBtn = E('button', {
				'type': 'button',
				'aria-label': 'Убрать ' + token,
				'style': 'appearance:none;border:none;background:transparent;color:inherit;padding:0 0 0 3px;margin:0;cursor:pointer;font:inherit;line-height:1;',
				'click': function(ev) {
					ev.stopPropagation();
					delete selected[token];
					syncVisibleCheckboxes();
					updateCount();
					updateMarkButton();
				}
			}, '×');
			pillsHost.appendChild(E('span', {
				'class': 'xui-tag set proto',
				'style': 'cursor:pointer;font-size:var(--xui-text-xs);font-weight:500;',
				'title': 'Убрать ' + token,
				'click': function() {
					delete selected[token];
					syncVisibleCheckboxes();
					updateCount();
					updateMarkButton();
				}
			}, [document.createTextNode(token), removeBtn]));
		});
		selectedBar.appendChild(pillsHost);
		selectedBar.appendChild(E('button', {
			'type': 'button',
			'class': 'xui-btn ghost sm',
			'style': 'margin-left:auto;font-size:var(--xui-text-xs);font-weight:500;',
			'click': function() {
				selected = {};
				syncVisibleCheckboxes();
				updateCount();
				updateMarkButton();
			}
		}, 'Очистить'));
	}

	function updateCount() {
		countEl.textContent = fmtNumber(selectedCount()) + ' выбрано';
		renderSelectedBar();
	}

	function currentAssetKey() {
		return idOf(current) || current.local_path || current.filename;
	}

	function allTags() {
		return inspectData && Array.isArray(inspectData.tags) ? inspectData.tags : [];
	}

	function filteredTags() {
		var q = query.trim().toLowerCase();
		return allTags().filter(function(t) {
			if (!t || !t.tag) return false;
			if (!q) return true;
			return String(t.tag).toLowerCase().indexOf(q) >= 0;
		});
	}

	function renderMeta() {
		var total = inspectData && inspectData.tag_count != null ? inspectData.tag_count : allTags().length;
		var size = inspectData && (inspectData.file_size || inspectData.size) || current.size || current.file_size || 0;
		var updated = fmtDateTime(inspectData && (inspectData.last_updated || inspectData.mtime) || current.last_updated || current.mtime);
		var parts = [fmtNumber(total) + ' категорий'];
		if (size) parts.push(fmtBytes(size));
		if (updated) parts.push('обновлено ' + updated);
		metaEl.textContent = parts.join(' · ');
	}

	function renderPreviewEmpty(text) {
		previewEl.innerHTML = '';
		previewEl.appendChild(E('div', { 'class': 'xui-geo-preview-item', 'style': 'padding:18px;display:block;text-align:center;color:var(--obs-text3);' }, text));
	}

	function drawPreview(tag, data) {
		previewEl.innerHTML = '';
		var items = data && Array.isArray(data.items) ? data.items : [];
		var total = data && data.total != null ? data.total : items.length;
		var filter = inputEl({ type: 'search', placeholder: 'Фильтр содержимого', style: 'width:100%;margin:8px 0;' });
		var itemsHost = E('div', { 'class': 'xui-geo-preview-items' });
		previewEl.appendChild(E('div', { 'class': 'xui-toolbar' }, utils.notNull([
			E('strong', { 'class': 'obs-mono' }, tag + ' · ' + fmtNumber(total) + ' записей'),
			data && data.truncated ? E('span', { 'class': 'xui-tag muted' }, 'показаны первые ' + items.length) : null
		])));
		previewEl.appendChild(filter);
		previewEl.appendChild(itemsHost);
		function drawItems() {
			var q = filter.value.trim().toLowerCase();
			var filtered = items.filter(function(item) {
				return !q || String(item.value || '').toLowerCase().indexOf(q) >= 0 || String(item.type || '').toLowerCase().indexOf(q) >= 0;
			});
			itemsHost.innerHTML = '';
			if (!filtered.length) {
				itemsHost.appendChild(E('div', { 'class': 'xui-geo-preview-item', 'style': 'color:var(--obs-text3);' }, 'Записи не найдены'));
				return;
			}
			filtered.forEach(function(item) {
				itemsHost.appendChild(E('div', { 'class': 'xui-geo-preview-item' }, [
					E('span', { 'class': 'xui-tag ' + (kind === 'geoip' ? 'geo-ip' : 'geo-site') }, item.type || (kind === 'geoip' ? 'cidr' : 'domain')),
					E('code', { 'style': 'word-break:break-all;' }, item.value || '—')
				]));
			});
		}
		filter.addEventListener('input', drawItems);
		drawItems();
	}

	function loadPreview(tag) {
		activeTag = tag;
		if (!tag) {
			renderPreviewEmpty('Выберите категорию слева, чтобы посмотреть её содержимое');
			return;
		}
		var key = [current.local_path || current.filename, kind, tag].join('|');
		if (previewCache[key]) {
			drawPreview(tag, previewCache[key]);
			return;
		}
		var seq = ++previewSeq;
		renderPreviewEmpty('Загрузка содержимого ' + tag + '…');
		truba_api.previewGeoTag(current.local_path || current.filename, kind, tag, 200).then(function(res) {
			if (seq !== previewSeq) return;
			if (!res || res.ok === false) {
				renderPreviewEmpty(errorText(res, 'Не удалось прочитать категорию'));
				return;
			}
			previewCache[key] = res;
			drawPreview(tag, res);
		}).catch(function(err) {
			if (seq === previewSeq) renderPreviewEmpty(String((err && err.message) || err));
		});
	}

	function updateMarkButton(filtered) {
		var list = filtered || filteredTags();
		var allMarked = list.length > 0 && list.every(function(t) { return !!selected[geoToken(kind, current, t.tag)]; });
		markBtn.textContent = (allMarked ? 'Снять найденные (' : 'Отметить найденные (') + fmtNumber(list.length) + ')';
		markBtn.disabled = !list.length;
	}

	function renderList() {
		listEl.innerHTML = '';
		updateCount();
		if (loading) {
			listEl.appendChild(E('div', { 'class': 'xui-geo-item' }, [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), ' Чтение категорий…']));
			return;
		}
		if (!assetPresent(current)) {
			var downloadBtn = E('button', {
				'type': 'button',
				'class': 'xui-btn primary',
				'disabled': updating ? 'disabled' : null,
				'click': downloadCurrent
			}, updating ? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Скачивание…'] : 'Скачать ' + current.filename);
			listEl.appendChild(E('div', { 'class': 'xui-alert warn', 'style': 'margin:12px;display:flex;gap:12px;align-items:center;flex-wrap:wrap;' }, [
				E('span', {}, 'Файл ' + current.filename + ' ещё не скачан на роутер.'), downloadBtn
			]));
			return;
		}
		if (loadError) {
			listEl.appendChild(E('div', { 'class': 'xui-alert err', 'style': 'margin:12px;' }, loadError));
			return;
		}
		var filtered = filteredTags();
		updateMarkButton(filtered);
		if (!filtered.length) {
			listEl.appendChild(E('div', { 'class': 'xui-geo-item', 'style': 'color:var(--obs-text3);justify-content:center;padding:16px;' }, 'Категории не найдены'));
			return;
		}
		filtered.slice(0, visibleLimit).forEach(function(t) {
			var tag = String(t.tag);
			var baseToken = geoToken(kind, current, tag);
			var attrs = toArray(t.attrs).map(function(a) { return String(a).replace(/^@/, ''); }).filter(Boolean);
			var cb = E('input', { 'type': 'checkbox', 'class': 'xui-cb', 'data-geo-token': baseToken, 'aria-label': 'Выбрать ' + tag });
			cb.checked = !!selected[baseToken];
			cb.addEventListener('click', function(ev) { ev.stopPropagation(); });
			cb.addEventListener('change', function() {
				if (cb.checked) selected[baseToken] = true;
				else delete selected[baseToken];
				updateCount();
				updateMarkButton(filtered);
			});
			var attrHost = E('div', { 'style': 'display:flex;gap:4px;flex-wrap:wrap;margin-top:4px;' });
			attrs.forEach(function(attr) {
				var token = geoToken(kind, current, tag, attr);
				var attrBtn = E('button', {
					'type': 'button',
					'class': 'xui-tag attr',
					'data-geo-token': token,
					'aria-pressed': selected[token] ? 'true' : 'false',
					'title': token,
					'click': function(ev) {
						ev.stopPropagation();
						if (selected[token]) delete selected[token];
						else selected[token] = true;
						attrBtn.setAttribute('aria-pressed', selected[token] ? 'true' : 'false');
						updateCount();
					}
				}, '@' + attr);
				attrHost.appendChild(attrBtn);
			});
			var row = E('div', {
				'class': 'xui-geo-item' + (activeTag === tag ? ' selected' : ''),
				'click': function(ev) {
					if (ev.target === cb || (ev.target && ev.target.closest && ev.target.closest('button, a, input'))) return;
					Array.prototype.forEach.call(listEl.querySelectorAll('.xui-geo-item.selected'), function(el) {
						el.classList.remove('selected');
					});
					row.classList.add('selected');
					loadPreview(tag);
				},
				'dblclick': function(ev) {
					if (ev.target === cb || (ev.target && ev.target.closest && ev.target.closest('button, a, input'))) return;
					if (selected[baseToken]) delete selected[baseToken];
					else selected[baseToken] = true;
					cb.checked = !!selected[baseToken];
					updateCount();
					updateMarkButton(filtered);
				}
			}, [
				cb,
				E('div', { 'style': 'flex:1 1 auto;min-width:0;' }, utils.notNull([
					E('div', { 'class': 'obs-mono', 'style': 'word-break:break-all;font-size:var(--xui-text-sm);font-weight:500;line-height:1.35;' }, tag),
					attrs.length ? attrHost : null
				])),
				E('span', { 'class': 'xui-tag count', 'style': 'font-size:var(--xui-text-xs);font-weight:500;' }, fmtNumber(t.count != null ? t.count : t.entries || 0))
			]);
			listEl.appendChild(row);
		});
		if (filtered.length > visibleLimit) {
			listEl.appendChild(E('button', {
				'type': 'button',
				'class': 'xui-btn',
				'style': 'margin:8px;width:calc(100% - 16px);',
				'click': function() { visibleLimit += 250; renderList(); }
			}, 'Показать ещё (' + fmtNumber(filtered.length - visibleLimit) + ')'));
		}
	}

	function loadAsset(asset) {
		current = asset || current;
		activeTag = '';
		loadError = '';
		inspectData = null;
		visibleLimit = 250;
		previewSeq++;
		renderPreviewEmpty('Выберите категорию слева, чтобы посмотреть её содержимое');
		renderMeta();
		if (!assetPresent(current)) {
			loading = false;
			renderList();
			return;
		}
		var seq = ++inspectSeq;
		loading = true;
		renderList();
		truba_api.inspectGeoAsset(current.local_path || current.filename, kind).then(function(res) {
			if (seq !== inspectSeq) return;
			loading = false;
			if (!res || res.ok === false) {
				loadError = errorText(res, 'Не удалось прочитать .dat файл');
				inspectData = { tags: [] };
			} else {
				inspectData = res;
			}
			renderMeta();
			renderList();
		}).catch(function(err) {
			if (seq !== inspectSeq) return;
			loading = false;
			loadError = String((err && err.message) || err || 'Ошибка inspectGeoAsset');
			renderList();
		});
	}

	function downloadCurrent() {
		if (updating) return;
		updating = true;
		renderList();
		truba_api.updateGeoAsset(idOf(current)).then(function(res) {
			if (!res || res.ok === false) throw new Error(errorText(res, 'Не удалось скачать Geo-базу'));
			current.present = true;
			if (typeof opts.onRefreshAssets === 'function')
				return Promise.resolve(opts.onRefreshAssets()).then(function(fresh) {
					var freshAssets = Array.isArray(fresh) ? fresh : (fresh && fresh.geo_assets);
					if (Array.isArray(freshAssets)) {
						var updated = freshAssets.filter(function(a) { return idOf(a) === idOf(current) || fileNameOf(a) === current.filename; })[0];
						if (updated) current = Object.assign({}, current, updated, { present: assetPresent(updated) });
					}
				});
			return null;
		}).then(function() {
			updating = false;
			loadAsset(current);
		}).catch(function(err) {
			updating = false;
			loadError = String((err && err.message) || err);
			notifyError('Ошибка скачивания ' + current.filename, err);
			renderList();
		});
	}

	fileSel.addEventListener('change', function() {
		var next = assets.filter(function(a) { return (idOf(a) || a.local_path || a.filename) === fileSel.value; })[0];
		if (next) loadAsset(next);
	});
	searchIn.addEventListener('input', function() {
		query = searchIn.value;
		visibleLimit = 250;
		renderList();
	});
	markBtn.addEventListener('click', function() {
		var filtered = filteredTags();
		var allMarked = filtered.length > 0 && filtered.every(function(t) { return !!selected[geoToken(kind, current, t.tag)]; });
		filtered.forEach(function(t) {
			var token = geoToken(kind, current, t.tag);
			if (allMarked) delete selected[token];
			else selected[token] = true;
		});
		renderList();
	});

	loadAsset(current);
	updateCount();
	return modal;
}

function catalogItems(state) {
	var cat = (state && state.trubaCatalog) || {};
	return Array.isArray(cat.items) ? cat.items : (Array.isArray(cat.rulesets) ? cat.rulesets : []);
}

function customRulesetTypeMeta(type) {
	switch (String(type || '')) {
		case 'remote_srs': return { label: 'URL .srs', cls: 'proto' };
		case 'local_srs': return { label: 'Локальный .srs', cls: 'net' };
		case 'remote_list': return { label: 'URL .lst', cls: 'geo-site' };
		case 'local_list': return { label: 'Локальный .lst', cls: 'transport' };
		case 'geo_dat': return { label: 'Geo .dat', cls: 'balancer' };
		default: return { label: String(type || 'list'), cls: 'muted' };
	}
}

function customRulesetSourceLabel(cs) {
	if (!cs) return '—';
	if (cs.type === 'remote_srs' || cs.type === 'remote_list') return cs.url || '—';
	if (cs.type === 'local_srs' || cs.type === 'local_list') return cs.local_path || '—';
	if (cs.type === 'geo_dat') {
		var tags = toArray(cs.geo_tags);
		return (cs.geo_asset_ref || 'geo.dat') + (tags.length ? (': ' + tags.join(', ')) : '');
	}
	return cs.url || cs.local_path || '—';
}

function openCustomRulesetModal(ctx, helpers, editItem, opts) {
	opts = opts || {};
	var h = helpers || {};
	var state = (ctx && ctx.state) || {};
	var cfg = state.trubaConfig || {};
	var item = editItem || {};
	var isNew = !idOf(item);
	var initialType = String(item.type || 'remote_list');
	var nameIn = inputEl({ value: item.name || '', placeholder: 'Мой список доменов / Custom SRS', style: 'width:100%;', maxlength: 120 });
	var typeOptions = [
		{ value: 'remote_list', label: 'Удалённый текстовый список (.lst / .txt по URL)' },
		{ value: 'local_list', label: 'Локальный текстовый список (.lst / .txt на роутере)' },
		{ value: 'remote_srs', label: 'Удалённый бинарный rule-set (.srs по URL)' },
		{ value: 'local_srs', label: 'Локальный rule-set (.srs / .json на роутере)' }
	];
	if (initialType === 'geo_dat') {
		typeOptions.push({ value: 'geo_dat', label: 'Geo .dat категории' });
	}
	var typeSel = selectEl(typeOptions, initialType, 'width:100%;');
	var urlIn = inputEl({ type: 'url', value: item.url || '', placeholder: 'https://example.com/list.lst', mono: true });
	var mirrorIn = inputEl({ type: 'url', value: item.mirror_url || '', placeholder: 'https://... — используется если основной URL не отвечает', mono: true });
	var intervalOptions = [
		{ value: '6', label: 'Каждые 6 часов' },
		{ value: '12', label: 'Каждые 12 часов' },
		{ value: '24', label: 'Каждые 24 часа' },
		{ value: '72', label: 'Каждые 3 дня (72 ч)' },
		{ value: '168', label: 'Раз в неделю (168 ч)' }
	];
	var initialInterval = String(item.update_interval_h || '24');
	if (initialInterval && !intervalOptions.some(function(o) { return o.value === initialInterval; })) {
		intervalOptions.push({ value: initialInterval, label: 'Каждые ' + initialInterval + ' ч' });
	}
	var intervalSel = selectEl(intervalOptions, initialInterval, 'width:100%;');
	var pathIn = inputEl({ value: item.local_path || '', placeholder: '/etc/truba_proxy/lists/custom.lst', mono: true });
	var geoAssetIn = inputEl({ value: item.geo_asset_ref || '', placeholder: 'geosite_custom.dat', mono: true, style: 'width:100%;' });
	var geoTagsIn = inputEl({ value: toArray(item.geo_tags).join(', '), placeholder: 'youtube, openai', mono: true, style: 'width:100%;' });
	var fileInput = E('input', { 'type': 'file', 'accept': '.srs,.json,.lst,.txt', 'hidden': 'hidden' });
	var uploading = false;
	var uploadBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn xui-input-addon',
		'title': 'Загрузить файл с ПК на роутер',
		'click': function() { if (!uploading) fileInput.click(); }
	}, [icons.svg('upload', { size: 14 }), 'Загрузить файл с ПК']);

	fileInput.addEventListener('change', function() {
		var file = fileInput.files && fileInput.files[0];
		if (!file) return;
		var lower = String(file.name || '').toLowerCase();
		if (!/\.(srs|json|lst|txt)$/.test(lower)) {
			ui.addNotification(null, E('p', {}, 'Поддерживаются файлы .srs, .json, .lst и .txt'), 'warning');
			fileInput.value = '';
			return;
		}
		uploading = true;
		uploadBtn.disabled = true;
		uploadBtn.replaceChildren(icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), document.createTextNode('Загрузка…'));
		truba_api.uploadGeoFile(file, 'auto', (cfg.global && cfg.global.geo_storage) || 'flash', cfg.global && cfg.global.geo_custom_dir).then(function(res) {
			if (!res || res.ok === false) throw new Error(errorText(res, 'Не удалось загрузить файл'));
			pathIn.value = res.path || (storageDir(cfg) + file.name);
			if (!nameIn.value.trim()) nameIn.value = file.name;
			if (/\.(srs|json)$/.test(lower) && typeSel.value === 'local_list') {
				typeSel.value = 'local_srs';
			} else if (/\.(lst|txt)$/.test(lower) && typeSel.value === 'local_srs') {
				typeSel.value = 'local_list';
			}
			ui.addNotification(null, E('p', {}, 'Файл ' + file.name + ' загружен'), 'info');
		}).catch(function(err) {
			notifyError('Ошибка загрузки файла', err);
		}).then(function() {
			uploading = false;
			fileInput.value = '';
			if (uploadBtn.isConnected) {
				uploadBtn.disabled = false;
				uploadBtn.replaceChildren(icons.svg('upload', { size: 14 }), document.createTextNode('Загрузить файл с ПК'));
			}
		});
	});

	var dynamicHost = E('div', { 'style': 'display:flex;flex-direction:column;gap:10px;' });
	function renderDynamic() {
		var t = typeSel.value;
		dynamicHost.innerHTML = '';
		if (t === 'remote_list' || t === 'remote_srs') {
			urlIn.placeholder = t === 'remote_srs' ? 'https://example.com/ruleset.srs' : 'https://example.com/domains.lst';
			dynamicHost.appendChild(E('div', { 'class': 'xui-form-row' }, [
				E('label', { 'class': 'xui-form-label' }, 'Основной URL'),
				E('div', { 'class': 'xui-form-ctrl' }, [
					E('div', { 'style': 'width:100%;display:flex;flex-direction:column;gap:5px;' }, [
						urlIn,
						E('span', { 'class': 'xui-form-hint' }, t === 'remote_srs' ? 'Бинарный .srs файл rule-set (HTTP/HTTPS)' : 'Текстовый список доменов/IP .lst или .txt (HTTP/HTTPS)')
					])
				])
			]));
			dynamicHost.appendChild(E('div', { 'class': 'xui-form-row' }, [
				E('label', { 'class': 'xui-form-label' }, 'Резервное зеркало (URL, необязательно)'),
				E('div', { 'class': 'xui-form-ctrl' }, [
					E('div', { 'style': 'width:100%;display:flex;flex-direction:column;gap:5px;' }, [
						mirrorIn,
						E('span', { 'class': 'xui-form-hint' }, 'Используется автоматически, если основной URL не отвечает')
					])
				])
			]));
			dynamicHost.appendChild(E('div', { 'class': 'xui-form-row' }, [
				E('label', { 'class': 'xui-form-label' }, 'Интервал обновления (часов)'),
				E('div', { 'class': 'xui-form-ctrl' }, intervalSel)
			]));
		} else if (t === 'local_list' || t === 'local_srs') {
			pathIn.placeholder = t === 'local_srs' ? '/etc/truba_proxy/geo/custom.srs' : '/etc/truba_proxy/lists/custom.lst';
			dynamicHost.appendChild(E('div', { 'class': 'xui-form-row' }, [
				E('label', { 'class': 'xui-form-label' }, 'Локальный путь'),
				E('div', { 'class': 'xui-form-ctrl' }, [
					E('div', { 'style': 'width:100%;display:flex;flex-direction:column;gap:6px;' }, [
						E('div', { 'class': 'xui-input-group' }, [pathIn, uploadBtn]),
						fileInput,
						E('span', { 'class': 'xui-form-hint' }, t === 'local_srs' ? 'Путь к .srs / .json на роутере или загрузка с ПК' : 'Путь к .lst / .txt на роутере или загрузка с ПК')
					])
				])
			]));
		} else {
			dynamicHost.appendChild(E('div', { 'class': 'xui-form-row' }, [
				E('label', { 'class': 'xui-form-label' }, 'Geo-база'),
				E('div', { 'class': 'xui-form-ctrl' }, geoAssetIn)
			]));
			dynamicHost.appendChild(E('div', { 'class': 'xui-form-row' }, [
				E('label', { 'class': 'xui-form-label' }, 'Категории'),
				E('div', { 'class': 'xui-form-ctrl' }, geoTagsIn)
			]));
		}
	}
	typeSel.addEventListener('change', renderDynamic);
	renderDynamic();

	var body = E('div', { 'class': 'xui-form' }, [
		E('div', { 'class': 'xui-form-row' }, [E('label', { 'class': 'xui-form-label' }, 'Название'), E('div', { 'class': 'xui-form-ctrl' }, nameIn)]),
		E('div', { 'class': 'xui-form-row' }, [E('label', { 'class': 'xui-form-label' }, 'Тип источника'), E('div', { 'class': 'xui-form-ctrl' }, typeSel)]),
		dynamicHost
	]);
	var cancelBtn = E('button', { 'type': 'button', 'class': 'xui-btn' }, 'Отмена');
	var saveBtn = E('button', { 'type': 'button', 'class': 'xui-btn primary' }, isNew ? 'Добавить список' : 'Сохранить список');
	var modal = mountModal(isNew ? 'Добавить пользовательский список' : 'Редактировать список', body, [
		E('span', { 'class': 'xui-tag muted' }, 'Поддерживаются .srs, .json, .lst и .txt'),
		E('div', { 'class': 'xui-toolbar-right' }, [cancelBtn, saveBtn])
	]);
	cancelBtn.addEventListener('click', modal.close);
	saveBtn.addEventListener('click', function() {
		var name = nameIn.value.trim();
		var curType = typeSel.value;
		var isRemote = curType === 'remote_list' || curType === 'remote_srs';
		var isLocal = curType === 'local_list' || curType === 'local_srs';
		var url = urlIn.value.trim();
		var mirrorUrl = mirrorIn.value.trim();
		var localPath = pathIn.value.trim();
		if (!name) {
			ui.addNotification(null, E('p', {}, 'Укажите название списка'), 'warning');
			nameIn.focus();
			return;
		}
		if (isRemote && !/^https?:\/\/.+/i.test(url)) {
			ui.addNotification(null, E('p', {}, 'Укажите корректный HTTP/HTTPS URL списка'), 'warning');
			urlIn.focus();
			return;
		}
		if (isRemote && mirrorUrl && !/^https?:\/\/.+/i.test(mirrorUrl)) {
			ui.addNotification(null, E('p', {}, 'Укажите корректный HTTP/HTTPS URL зеркала'), 'warning');
			mirrorIn.focus();
			return;
		}
		if (isLocal && !localPath) {
			ui.addNotification(null, E('p', {}, 'Укажите путь к файлу или загрузите его с ПК'), 'warning');
			pathIn.focus();
			return;
		}
		var format = 'text';
		if (curType === 'remote_srs' || curType === 'local_srs') {
			format = /\.json(?:[?#]|$)/i.test(isLocal ? localPath : url) ? 'source' : 'binary';
		} else if (curType === 'geo_dat') {
			format = item.format || 'auto';
		}
		var payload = Object.assign({}, item, {
			id: idOf(item) || undefined,
			name: name,
			enabled: item.enabled != null ? item.enabled : '1',
			type: curType,
			url: isRemote ? url : '',
			mirror_url: isRemote ? mirrorUrl : '',
			update_interval_h: isRemote ? String(intervalSel.value || '24') : '',
			local_path: isLocal ? localPath : '',
			format: format
		});
		if (curType === 'geo_dat') {
			payload.geo_asset_ref = geoAssetIn.value.trim();
			payload.geo_tags = toArray(geoTagsIn.value);
		}
		saveBtn.disabled = true;
		var savedRes = null;
		truba_api.saveCustomRuleset(payload).then(function(res) {
			if (!res || res.ok === false) throw new Error(errorText(res, 'Не удалось сохранить список'));
			savedRes = res;
			ui.addNotification(null, E('p', {}, 'Список «' + name + '» сохранён'), 'info');
			return refreshConfig(h);
		}).then(function() {
			modal.close();
			if (typeof opts.onSaved === 'function') opts.onSaved(savedRes, payload);
		}).catch(function(err) {
			saveBtn.disabled = false;
			notifyError('Ошибка сохранения списка', err);
		});
	});
	return modal;
}

function defaultRouteTarget(cfg, ids, items) {
	var actions = ids.map(function(id) {
		var item = items.filter(function(x) { return x.id === id; })[0];
		return item && item.default_action;
	});
	if (actions.length && actions.every(function(a) { return a === 'direct'; })) return 'direct';
	if (actions.length && actions.every(function(a) { return a === 'reject' || a === 'block'; })) return 'block';
	var outs = (cfg && Array.isArray(cfg.outbounds)) ? cfg.outbounds : [];
	for (var i = 0; i < outs.length; i++) {
		var type = String(outs[i].type || '').toLowerCase();
		if (type !== 'urltest' && type !== 'selector' && idOf(outs[i])) return idOf(outs[i]);
	}
	var subs = (cfg && Array.isArray(cfg.subscriptions)) ? cfg.subscriptions : [];
	if (subs.length) return idOf(subs[0]);
	return 'direct';
}

function openCatalogModal(ctx, helpers, opts) {
	opts = opts || {};
	var h = helpers || {};
	var state = (ctx && ctx.state) || {};
	var cfg = state.trubaConfig || {};
	if (!state.trubaCatalog && !state.trubaCatalogLoading && typeof h.fetchTrubaCatalog === 'function')
		h.fetchTrubaCatalog(false);
	var items = catalogItems(state);
	var selected = {};
	toArray(opts.initialIds).forEach(function(id) { selected[id] = true; });
	var selectedCustom = {};
	toArray(opts.initialCustomIds).forEach(function(id) { selectedCustom[id] = true; });
	var activeTab = opts.initialTab === 'custom' ? 'custom' : 'catalog';
	var category = 'all';
	var query = '';
	var targetId = opts.sectionId || (opts.section && idOf(opts.section)) || '__new__';

	function customItems() {
		var curCfg = (state && state.trubaConfig) || cfg || {};
		return Array.isArray(curCfg.custom_rulesets) ? curCfg.custom_rulesets : [];
	}

	var searchIn = inputEl({ type: 'search', placeholder: 'Поиск: YouTube, Discord, OpenAI, Steam…', style: 'flex:1 1 240px;' });
	var catSel = selectEl(CATALOG_CATEGORIES.map(function(c) { return { value: c.id, label: c.label }; }), category, 'min-width:190px;');
	var addCustomBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn sm',
		'click': function() {
			openCustomRulesetModal(ctx, h, null, {
				onSaved: function(res) {
					if (res && res.id) selectedCustom[res.id] = true;
					render();
				}
			});
		}
	}, [icons.svg('plus', { size: 13 }), 'Добавить свой список']);
	var countEl = E('span', { 'class': 'xui-tag count' }, '0 выбрано');
	var selectedBar = E('div', {
		'class': 'xui-selected-bar',
		'hidden': 'hidden',
		'style': 'display:none;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 10px;margin-bottom:10px;border:1px solid var(--obs-line);border-radius:8px;background:var(--obs-bg0);'
	});
	var listHost = E('div', { 'class': 'xui-geo-list' });
	var previewEl = E('div', { 'class': 'xui-geo-preview' });
	var activePreviewKey = '';
	var previewCache = {};
	var previewSeq = 0;
	var previewSearchTimer = null;

	function renderPreviewEmpty(text, retryFn) {
		previewEl.innerHTML = '';
		var box = E('div', {
			'style': 'display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:24px 14px;text-align:center;color:var(--obs-text3);font-size:var(--xui-text-sm);'
		}, [E('div', {}, text)]);
		if (typeof retryFn === 'function') {
			box.appendChild(E('button', {
				'type': 'button',
				'class': 'xui-btn ghost sm',
				'click': retryFn
			}, [icons.svg('refresh', { size: 13 }), 'Повторить']));
		}
		previewEl.appendChild(box);
	}

	function formatPreviewErr(res) {
		var code = res && res.error ? String(res.error) : '';
		if (code === 'singbox_missing')
			return 'Установите движок sing-box, чтобы просматривать список сайтов внутри бинарных .srs пресетов.';
		if (code === 'download_failed')
			return 'Не удалось скачать .srs файл пресета. Проверьте доступ к GitHub или зеркала в настройках.';
		if (code === 'decompile_failed')
			return 'Не удалось распаковать .srs файл' + (res && res.detail ? (': ' + res.detail) : '.');
		if (code === 'file_not_found')
			return 'Локальный файл списка не найден на роутере.';
		return errorText(res, 'Не удалось загрузить список сайтов');
	}

	function entryTagClass(t) {
		if (t === 'ip_cidr' || t === 'src_cidr') return 'geo-ip';
		if (t === 'domain' || t === 'suffix') return 'geo-site';
		return 'muted';
	}

	function entryTypeLabel(t) {
		if (t === 'suffix') return 'домен';
		if (t === 'domain') return 'точный';
		if (t === 'keyword') return 'ключ';
		if (t === 'regex') return 'regex';
		if (t === 'ip_cidr') return 'IP/CIDR';
		if (t === 'src_cidr') return 'src IP';
		return t || 'rule';
	}

	function drawPresetPreview(meta, data, initialFilter) {
		previewEl.innerHTML = '';
		var listItems = data && Array.isArray(data.items) ? data.items : [];
		var total = data && data.total != null ? Number(data.total) : listItems.length;
		var matched = data && data.matched != null ? Number(data.matched) : listItems.length;
		var counts = (data && data.counts && typeof data.counts === 'object') ? data.counts : {};
		var truncated = !!(data && data.truncated);
		var serverQuery = String((data && data.query) || '');

		var header = E('div', { 'style': 'display:flex;flex-direction:column;gap:6px;margin-bottom:8px;' }, utils.notNull([
			E('div', { 'style': 'display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;' }, [
				E('strong', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;color:var(--obs-text);' }, meta.title || meta.id),
				E('span', { 'class': 'xui-tag count' }, fmtNumber(total) + ' записей')
			]),
			E('div', { 'style': 'display:flex;align-items:center;gap:5px;flex-wrap:wrap;' }, utils.notNull([
				E('code', { 'style': 'font-size:var(--xui-text-xs);' }, meta.id),
				counts.suffix ? E('span', { 'class': 'xui-tag geo-site' }, 'домены: ' + fmtNumber(counts.suffix)) : null,
				counts.domain ? E('span', { 'class': 'xui-tag geo-site' }, 'точные: ' + fmtNumber(counts.domain)) : null,
				counts.ip_cidr ? E('span', { 'class': 'xui-tag geo-ip' }, 'IP/CIDR: ' + fmtNumber(counts.ip_cidr)) : null,
				counts.keyword ? E('span', { 'class': 'xui-tag muted' }, 'ключи: ' + fmtNumber(counts.keyword)) : null,
				counts.regex ? E('span', { 'class': 'xui-tag muted' }, 'regex: ' + fmtNumber(counts.regex)) : null
			]))
		]));

		var filter = inputEl({
			type: 'search',
			value: initialFilter != null ? initialFilter : serverQuery,
			placeholder: truncated ? 'Поиск по всем ' + fmtNumber(total) + ' записям…' : 'Фильтр сайтов и IP…',
			style: 'width:100%;margin-bottom:8px;'
		});
		var statusLine = E('div', { 'style': 'font-size:var(--xui-text-xs);color:var(--obs-text3);margin-bottom:6px;' }, '');
		var itemsHost = E('div', { 'class': 'xui-geo-preview-items' });

		previewEl.appendChild(header);
		previewEl.appendChild(filter);
		previewEl.appendChild(statusLine);
		previewEl.appendChild(itemsHost);

		function drawItems() {
			var q = filter.value.trim().toLowerCase();
			var visible = listItems.filter(function(it) {
				return !q || String(it.value || '').toLowerCase().indexOf(q) >= 0 || String(it.type || '').toLowerCase().indexOf(q) >= 0;
			});
			if (serverQuery) {
				statusLine.textContent = 'Найдено: ' + fmtNumber(matched) + (truncated ? (' (показаны первые ' + fmtNumber(listItems.length) + ')') : '');
			} else if (q && truncated) {
				statusLine.textContent = 'В первых ' + fmtNumber(listItems.length) + ': ' + fmtNumber(visible.length) + ' · поиск по всему списку…';
			} else if (truncated) {
				statusLine.textContent = 'Показаны первые ' + fmtNumber(listItems.length) + ' из ' + fmtNumber(total) + ' (используйте поиск выше)';
			} else {
				statusLine.textContent = q ? ('Найдено: ' + fmtNumber(visible.length) + ' из ' + fmtNumber(total)) : ('Всего: ' + fmtNumber(total));
			}
			itemsHost.innerHTML = '';
			if (!visible.length) {
				itemsHost.appendChild(E('div', { 'class': 'xui-geo-preview-item', 'style': 'color:var(--obs-text3);' },
					total === 0 ? 'Список пуст' : 'По фильтру ничего не найдено'));
				return;
			}
			visible.forEach(function(it) {
				itemsHost.appendChild(E('div', { 'class': 'xui-geo-preview-item' }, [
					E('span', { 'class': 'xui-tag ' + entryTagClass(it.type) }, entryTypeLabel(it.type)),
					E('code', { 'style': 'word-break:break-all;' }, it.value || '—')
				]));
			});
		}

		filter.addEventListener('input', function() {
			drawItems();
			var q = filter.value.trim();
			if (previewSearchTimer) {
				clearTimeout(previewSearchTimer);
				previewSearchTimer = null;
			}
			if (truncated || serverQuery !== '') {
				previewSearchTimer = setTimeout(function() {
					previewSearchTimer = null;
					if (!previewEl.isConnected || activePreviewKey !== (meta.kind + ':' + meta.id)) return;
					loadPresetPreview(meta, q, true);
				}, 320);
			}
		});
		drawItems();
	}

	function loadPresetPreview(meta, searchQ, keepInputFocus) {
		var key = meta.kind + ':' + meta.id;
		var q = String(searchQ || '').trim();
		var cacheKey = key + '|' + q.toLowerCase();
		activePreviewKey = key;
		if (previewCache[cacheKey]) {
			drawPresetPreview(meta, previewCache[cacheKey], q);
			if (keepInputFocus) {
				var fIn = previewEl.querySelector('input[type="search"]');
				if (fIn) { fIn.focus(); fIn.setSelectionRange(fIn.value.length, fIn.value.length); }
			}
			return;
		}
		if (typeof truba_api.previewRuleset !== 'function') {
			renderPreviewEmpty('Метод previewRuleset недоступен.');
			return;
		}
		var seq = ++previewSeq;
		if (!keepInputFocus) {
			previewEl.innerHTML = '';
			previewEl.appendChild(E('div', {
				'style': 'display:flex;align-items:center;justify-content:center;gap:8px;padding:28px 14px;color:var(--obs-text2);font-size:var(--xui-text-sm);'
			}, [
				icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }),
				E('span', {}, 'Загрузка списка сайтов: ' + (meta.title || meta.id) + '…')
			]));
		}
		truba_api.previewRuleset(meta.id, meta.kind, 300, q).then(function(res) {
			if (!previewEl.isConnected || seq !== previewSeq || activePreviewKey !== key) return;
			if (!res || res.ok !== true) {
				renderPreviewEmpty(formatPreviewErr(res), function() { loadPresetPreview(meta, q, false); });
				return;
			}
			previewCache[cacheKey] = res;
			drawPresetPreview(meta, res, q);
			if (keepInputFocus) {
				var fIn2 = previewEl.querySelector('input[type="search"]');
				if (fIn2) { fIn2.focus(); fIn2.setSelectionRange(fIn2.value.length, fIn2.value.length); }
			}
		}).catch(function(err) {
			if (!previewEl.isConnected || seq !== previewSeq || activePreviewKey !== key) return;
			renderPreviewEmpty(String((err && err.message) || err || 'Ошибка загрузки списка'), function() {
				loadPresetPreview(meta, q, false);
			});
		});
	}

	renderPreviewEmpty('Нажмите на пресет слева или кнопку «Сайты», чтобы посмотреть список доменов и IP внутри.');
	var sections = Array.isArray(cfg.sections) ? cfg.sections : [];
	var targetSel = selectEl([{ value: '__new__', label: 'Создать новый маршрут' }].concat(sections.map(function(s) {
		return { value: idOf(s), label: 'В маршрут: ' + (s.name || idOf(s)) };
	})), targetId, 'min-width:220px;');

	var customTabCount = E('span', { 'class': 'xui-tag count' }, String(customItems().length));
	var catalogTabBtn = E('button', {
		'type': 'button',
		'class': 'xui-subtab' + (activeTab === 'catalog' ? ' active' : ''),
		'role': 'tab',
		'aria-selected': activeTab === 'catalog' ? 'true' : 'false',
		'click': function() { switchTab('catalog'); }
	}, 'Готовые пресеты (' + items.length + ')');
	var customTabBtn = E('button', {
		'type': 'button',
		'class': 'xui-subtab' + (activeTab === 'custom' ? ' active' : ''),
		'role': 'tab',
		'aria-selected': activeTab === 'custom' ? 'true' : 'false',
		'click': function() { switchTab('custom'); }
	}, [document.createTextNode('Свои списки (.srs / .lst)'), customTabCount]);
	var tabsBar = E('div', { 'class': 'xui-subtabs', 'role': 'tablist', 'style': 'margin-bottom:10px;' }, [catalogTabBtn, customTabBtn]);

	var body = E('div', { 'class': 'xui-wrap' }, [
		tabsBar,
		E('div', { 'class': 'xui-toolbar', 'style': 'margin-bottom:10px;' }, utils.notNull([
			E('div', { 'class': 'xui-toolbar-left' }, [searchIn, catSel, addCustomBtn, countEl]),
			typeof opts.onApply === 'function' ? null : targetSel
		])),
		selectedBar,
		E('div', { 'class': 'xui-geo-browser catalog' }, [listHost, previewEl])
	]);
	var closeBtn = E('button', { 'type': 'button', 'class': 'xui-btn' }, 'Закрыть');
	var applyBtn = E('button', { 'type': 'button', 'class': 'xui-btn primary' }, 'Применить');
	var modal = mountModal('Каталог пресетов и списков (' + items.length + ')', body, [
		E('span', { 'class': 'xui-tag muted' }, 'Чекбокс — выбрать · клик по строке — посмотреть сайты внутри'),
		E('div', { 'class': 'xui-toolbar-right' }, [closeBtn, applyBtn])
	], 'catalog');
	closeBtn.addEventListener('click', modal.close);

	function chosenIds() {
		return Object.keys(selected).filter(function(id) { return selected[id]; });
	}

	function chosenCustomIds() {
		return Object.keys(selectedCustom).filter(function(id) { return selectedCustom[id]; });
	}

	function syncCatalogCheckboxes() {
		Array.prototype.forEach.call(listHost.querySelectorAll('input[data-catalog-id]'), function(cb) {
			var id = cb.getAttribute('data-catalog-id') || '';
			cb.checked = !!selected[id];
		});
		Array.prototype.forEach.call(listHost.querySelectorAll('input[data-custom-id]'), function(cb) {
			var id = cb.getAttribute('data-custom-id') || '';
			cb.checked = !!selectedCustom[id];
		});
	}

	function renderSelectedBar() {
		var ids = chosenIds();
		var cids = chosenCustomIds();
		var total = ids.length + cids.length;
		selectedBar.innerHTML = '';
		if (!total) {
			selectedBar.hidden = true;
			selectedBar.style.display = 'none';
			return;
		}
		selectedBar.hidden = false;
		selectedBar.style.display = 'flex';
		selectedBar.appendChild(E('span', {
			'style': 'font-size:var(--xui-text-xs);font-weight:500;color:var(--obs-text2);white-space:nowrap;'
		}, 'Выбрано (' + fmtNumber(total) + '):'));
		var pillsHost = E('div', { 'style': 'display:flex;gap:5px;flex-wrap:wrap;flex:1 1 auto;min-width:0;align-items:center;' });
		var customs = customItems();

		function makePill(label, title, cls, onRemove) {
			var removeBtn = E('button', {
				'type': 'button',
				'aria-label': 'Убрать ' + label,
				'style': 'appearance:none;border:none;background:transparent;color:inherit;padding:0 0 0 3px;margin:0;cursor:pointer;font:inherit;line-height:1;',
				'click': function(ev) {
					ev.stopPropagation();
					onRemove();
				}
			}, '×');
			return E('span', {
				'class': 'xui-tag ' + cls,
				'style': 'cursor:pointer;font-size:var(--xui-text-xs);font-weight:500;',
				'title': 'Убрать ' + title,
				'click': onRemove
			}, [document.createTextNode(label), removeBtn]);
		}

		ids.forEach(function(id) {
			var found = items.filter(function(x) { return x && x.id === id; })[0];
			var label = (found && found.title) ? found.title : id;
			pillsHost.appendChild(makePill(label, id, 'set proto', function() {
				delete selected[id];
				syncCatalogCheckboxes();
				updateCounts();
			}));
		});
		cids.forEach(function(cid) {
			var found = customs.filter(function(x) { return idOf(x) === cid; })[0];
			var label = (found && found.name) ? found.name : cid;
			pillsHost.appendChild(makePill(label, cid, 'set geo-site', function() {
				delete selectedCustom[cid];
				syncCatalogCheckboxes();
				updateCounts();
			}));
		});
		selectedBar.appendChild(pillsHost);
		selectedBar.appendChild(E('button', {
			'type': 'button',
			'class': 'xui-btn ghost sm',
			'style': 'margin-left:auto;font-size:var(--xui-text-xs);font-weight:500;',
			'click': function() {
				selected = {};
				selectedCustom = {};
				syncCatalogCheckboxes();
				updateCounts();
			}
		}, 'Очистить'));
	}

	function updateCounts() {
		var total = chosenIds().length + chosenCustomIds().length;
		countEl.textContent = fmtNumber(total) + ' выбрано';
		customTabCount.textContent = String(customItems().length);
		renderSelectedBar();
	}

	function switchTab(next) {
		activeTab = next === 'custom' ? 'custom' : 'catalog';
		catalogTabBtn.classList.toggle('active', activeTab === 'catalog');
		catalogTabBtn.setAttribute('aria-selected', activeTab === 'catalog' ? 'true' : 'false');
		customTabBtn.classList.toggle('active', activeTab === 'custom');
		customTabBtn.setAttribute('aria-selected', activeTab === 'custom' ? 'true' : 'false');
		searchIn.placeholder = activeTab === 'custom'
			? 'Поиск по своим спискам…'
			: 'Поиск: YouTube, Discord, OpenAI, Steam…';
		render();
	}

	function render() {
		var q = query.trim().toLowerCase();
		catSel.hidden = activeTab !== 'catalog';
		addCustomBtn.hidden = activeTab !== 'custom';
		updateCounts();
		listHost.innerHTML = '';

		if (activeTab === 'custom') {
			var customs = customItems();
			var filteredCustom = customs.filter(function(cs) {
				if (!cs || !idOf(cs)) return false;
				if (!q) return true;
				return [idOf(cs), cs.name, cs.type, cs.url, cs.local_path].join(' ').toLowerCase().indexOf(q) >= 0;
			});
			if (!filteredCustom.length) {
				listHost.appendChild(E('div', { 'class': 'xui-geo-item', 'style': 'justify-content:center;padding:18px;gap:10px;flex-wrap:wrap;' }, [
					E('span', { 'class': 'xui-tag muted' }, customs.length ? 'Списки по запросу не найдены' : 'Свои списки ещё не добавлены'),
					E('button', {
						'type': 'button',
						'class': 'xui-btn sm',
						'click': function() { addCustomBtn.click(); }
					}, [icons.svg('plus', { size: 13 }), 'Добавить свой список'])
				]));
				return;
			}
			filteredCustom.forEach(function(cs) {
				var cid = idOf(cs);
				var meta = customRulesetTypeMeta(cs.type);
				var cb = E('input', { 'type': 'checkbox', 'class': 'xui-cb', 'data-custom-id': cid, 'aria-label': 'Выбрать ' + (cs.name || cid) });
				cb.checked = !!selectedCustom[cid];
				cb.addEventListener('click', function(ev) { ev.stopPropagation(); });
				cb.addEventListener('change', function() {
					if (cb.checked) selectedCustom[cid] = true;
					else delete selectedCustom[cid];
					updateCounts();
				});
				var previewCustomBtn = E('button', {
					'type': 'button',
					'class': 'xui-btn ghost sm',
					'title': 'Посмотреть список сайтов и IP внутри ' + (cs.name || cid),
					'click': function(ev) {
						ev.stopPropagation();
						Array.prototype.forEach.call(listHost.querySelectorAll('.xui-geo-item.selected'), function(el) { el.classList.remove('selected'); });
						row.classList.add('selected');
						loadPresetPreview({ id: cid, kind: 'custom', title: cs.name || cid }, '', false);
					}
				}, [icons.svg('search', { size: 12 }), 'Сайты']);
				var editBtn = E('button', {
					'type': 'button',
					'class': 'xui-icon-btn',
					'title': 'Редактировать ' + (cs.name || cid),
					'aria-label': 'Редактировать ' + (cs.name || cid),
					'click': function(ev) {
						ev.stopPropagation();
						openCustomRulesetModal(ctx, h, cs, {
							onSaved: function() { render(); }
						});
					}
				}, icons.svg('edit', { size: 14 }));
				var row = E('div', {
					'class': 'xui-geo-item' + (activePreviewKey === ('custom:' + cid) ? ' selected' : ''),
					'style': 'cursor:pointer;align-items:flex-start;',
					'click': function(ev) {
						if (ev.target === cb || (ev.target && ev.target.closest && ev.target.closest('button, a, input'))) return;
						Array.prototype.forEach.call(listHost.querySelectorAll('.xui-geo-item.selected'), function(el) { el.classList.remove('selected'); });
						row.classList.add('selected');
						loadPresetPreview({ id: cid, kind: 'custom', title: cs.name || cid }, '', false);
					},
					'dblclick': function(ev) {
						if (ev.target === cb || (ev.target && ev.target.closest && ev.target.closest('button, a, input'))) return;
						cb.checked = !cb.checked;
						if (cb.checked) selectedCustom[cid] = true;
						else delete selectedCustom[cid];
						updateCounts();
					}
				}, [
					cb,
					E('div', { 'style': 'flex:1 1 auto;min-width:0;' }, [
						E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' }, [
							E('strong', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;overflow-wrap:anywhere;' }, cs.name || cid),
							E('code', { 'style': 'font-size:var(--xui-text-xs);font-weight:400;overflow-wrap:anywhere;' }, cid)
						]),
						E('div', { 'class': 'xui-geo-desc obs-mono' }, customRulesetSourceLabel(cs))
					]),
					E('div', { 'class': 'xui-cell-inline' }, [
						E('span', { 'class': 'xui-tag ' + meta.cls, 'style': 'font-size:var(--xui-text-xs);font-weight:500;' }, meta.label),
						previewCustomBtn,
						editBtn
					])
				]);
				listHost.appendChild(row);
			});
			return;
		}

		var filtered = items.filter(function(item) {
			if (!item || !item.id) return false;
			if (category !== 'all' && item.category !== category) return false;
			if (!q) return true;
			return [item.id, item.title, item.desc, item.category].join(' ').toLowerCase().indexOf(q) >= 0;
		});
		if (!filtered.length) {
			listHost.appendChild(E('div', { 'class': 'xui-geo-item', 'style': 'color:var(--obs-text3);justify-content:center;padding:16px;' }, items.length ? 'Пресеты не найдены' : 'Каталог загружается…'));
			return;
		}
		filtered.forEach(function(item) {
			var cb = E('input', { 'type': 'checkbox', 'class': 'xui-cb', 'data-catalog-id': item.id, 'aria-label': 'Выбрать ' + item.id });
			cb.checked = !!selected[item.id];
			cb.addEventListener('click', function(ev) { ev.stopPropagation(); });
			cb.addEventListener('change', function() {
				if (cb.checked) selected[item.id] = true;
				else delete selected[item.id];
				updateCounts();
			});
			var catLabel = (CATALOG_CATEGORIES.filter(function(c) { return c.id === item.category; })[0] || {}).label || item.category || '.srs';
			var previewCatBtn = E('button', {
				'type': 'button',
				'class': 'xui-btn ghost sm',
				'title': 'Посмотреть список сайтов и IP внутри ' + (item.title || item.id),
				'click': function(ev) {
					ev.stopPropagation();
					Array.prototype.forEach.call(listHost.querySelectorAll('.xui-geo-item.selected'), function(el) { el.classList.remove('selected'); });
					row.classList.add('selected');
					loadPresetPreview({ id: item.id, kind: 'catalog', title: item.title || item.id }, '', false);
				}
			}, [icons.svg('search', { size: 12 }), 'Сайты']);
			var row = E('div', {
				'class': 'xui-geo-item' + (activePreviewKey === ('catalog:' + item.id) ? ' selected' : ''),
				'style': 'cursor:pointer;align-items:flex-start;',
				'click': function(ev) {
					if (ev.target === cb || (ev.target && ev.target.closest && ev.target.closest('button, a, input'))) return;
					Array.prototype.forEach.call(listHost.querySelectorAll('.xui-geo-item.selected'), function(el) { el.classList.remove('selected'); });
					row.classList.add('selected');
					loadPresetPreview({ id: item.id, kind: 'catalog', title: item.title || item.id }, '', false);
				},
				'dblclick': function(ev) {
					if (ev.target === cb || (ev.target && ev.target.closest && ev.target.closest('button, a, input'))) return;
					cb.checked = !cb.checked;
					if (cb.checked) selected[item.id] = true;
					else delete selected[item.id];
					updateCounts();
				}
			}, [
				cb,
				E('div', { 'style': 'flex:1 1 auto;min-width:0;' }, utils.notNull([
					E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' }, [
						E('strong', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;overflow-wrap:anywhere;' }, item.title || item.id),
						E('code', { 'style': 'font-size:var(--xui-text-xs);font-weight:400;overflow-wrap:anywhere;' }, item.id)
					]),
					item.desc ? E('div', { 'class': 'xui-geo-desc' }, item.desc) : null
				])),
				E('div', { 'style': 'display:flex;gap:5px;flex-wrap:wrap;justify-content:flex-end;align-items:center;flex-shrink:0;' }, [
					E('span', { 'class': 'xui-tag proto', 'style': 'font-size:var(--xui-text-xs);font-weight:500;' }, catLabel),
					E('span', { 'class': 'xui-tag ' + (item.default_action === 'direct' ? 'direct' : (item.default_action === 'reject' ? 'block' : 'balancer')), 'style': 'font-size:var(--xui-text-xs);font-weight:500;' }, item.default_action || 'route'),
					previewCatBtn
				])
			]);
			listHost.appendChild(row);
		});
	}

	searchIn.addEventListener('input', function() { query = searchIn.value; render(); });
	catSel.addEventListener('change', function() { category = catSel.value; render(); });
	targetSel.addEventListener('change', function() { targetId = targetSel.value; });
	applyBtn.addEventListener('click', function() {
		var ids = chosenIds();
		var customIds = chosenCustomIds();
		if (typeof opts.onApply === 'function') {
			opts.onApply(ids, customIds);
			modal.close();
			return;
		}
		if (!ids.length && !customIds.length) {
			ui.addNotification(null, E('p', {}, 'Выберите хотя бы один пресет или список'), 'warning');
			return;
		}
		applyBtn.disabled = true;
		var savePromise;
		if (targetId !== '__new__') {
			var target = sections.filter(function(s) { return idOf(s) === targetId; })[0];
			if (!target) {
				applyBtn.disabled = false;
				ui.addNotification(null, E('p', {}, 'Целевой маршрут не найден'), 'danger');
				return;
			}
			savePromise = truba_api.saveSection(Object.assign({}, target, {
				id: targetId,
				rulesets: unique(toArray(target.rulesets).concat(ids)),
				custom_rulesets: unique(toArray(target.custom_rulesets).concat(customIds))
			}));
		} else {
			savePromise = truba_api.saveSection({
				name: 'Маршрут по пресетам',
				enabled: '1',
				priority: '10',
				outbound_ref: defaultRouteTarget(cfg, ids, items),
				rulesets: ids,
				custom_rulesets: customIds,
				domains: [],
				subnets: [],
				ports: [],
				port_proto: 'both'
			});
		}
		savePromise.then(function(res) {
			if (!res || res.ok !== true) throw new Error(errorText(res, 'Не удалось сохранить маршрут'));
			ui.addNotification(null, E('p', {}, 'Списки подключены: ' + ids.concat(customIds).join(', ')), 'info');
			return refreshConfig(h);
		}).then(function() {
			modal.close();
		}).catch(function(err) {
			applyBtn.disabled = false;
			notifyError('Ошибка подключения списков', err);
		});
	});
	render();
	return modal;
}

function collapseCard(key, title, count, bodyEl, open) {
	var body = E('div', { 'class': 'xui-collapse-body' });
	body.hidden = !open;
	body.appendChild(bodyEl);
	var chevron = icons.svg(open ? 'chevronUp' : 'chevronDown', { size: 15 });
	var head = E('button', {
		'type': 'button',
		'class': 'xui-collapse-head',
		'aria-expanded': open ? 'true' : 'false',
		'click': function() {
			body.hidden = !body.hidden;
			head.setAttribute('aria-expanded', body.hidden ? 'false' : 'true');
			chevron.replaceWith(icons.svg(body.hidden ? 'chevronDown' : 'chevronUp', { size: 15 }));
			chevron = head.querySelector('svg');
		}
	}, utils.notNull([
		E('span', {}, title),
		count != null ? E('span', { 'class': 'xui-tag count' }, String(count)) : null,
		E('span', { 'style': 'margin-left:auto;display:inline-flex;' }, chevron)
	]));
	return E('section', { 'class': 'xui-card xui-collapse', 'data-card': key }, [head, body]);
}

function updateAssetAndRefresh(asset, helpers) {
	return truba_api.updateGeoAsset(idOf(asset)).then(function(res) {
		if (!res || res.ok === false) throw new Error(errorText(res, 'Не удалось обновить Geo-базу'));
		return refreshConfig(helpers);
	});
}

function buildGeofilesCard(ctx, helpers) {
	var h = helpers || {};
	var state = (ctx && ctx.state) || {};
	var cfg = state.trubaConfig || {};
	var assets = normalizeAssets(cfg);
	var body = E('div', { 'class': 'xui-card-body' });
	body.appendChild(E('div', { 'class': 'xui-card-sub', 'style': 'margin-bottom:10px;' },
		'Крупные .dat базы используются только при компиляции правил (.srs) и просмотре категорий — в режиме Flash/Custom они сохраняются после перезагрузки и читаются напрямую с носителя без копирования в ОЗУ.'));
	var list = E('div', { 'class': 'xui-geo-list-card' });

	assets.forEach(function(asset) {
		var filename = asset.filename || fileNameOf(asset);
		var present = assetPresent(asset);
		var size = asset.size || asset.file_size || 0;
		var updated = fmtDateTime(asset.last_updated || asset.mtime);
		var meta = present
			? [(size ? fmtBytes(size) : 'файл доступен'), updated ? 'обновлено ' + updated : ''].filter(Boolean).join(' · ')
			: 'не скачан';
		var viewBtn = E('button', {
			'type': 'button',
			'class': 'xui-btn ghost sm',
			'disabled': present ? null : 'disabled',
			'title': present ? 'Открыть двухпанельный браузер категорий' : 'Сначала скачайте файл',
			'click': function() {
				openGeoCategoryModal({
					kind: asset.kind,
					initialTokens: [],
					geoAssets: normalizeAssets(cfg),
					onRefreshAssets: function() { return refreshConfig(h); }
				});
			}
		}, [icons.svg('search', { size: 13 }), 'Просмотр']);
		var refreshBtn = E('button', {
			'type': 'button',
			'class': 'xui-icon-btn',
			'title': present ? 'Обновить ' + filename : 'Скачать ' + filename,
			'aria-label': present ? 'Обновить ' + filename : 'Скачать ' + filename,
			'click': function() {
				if (refreshBtn.disabled) return;
				refreshBtn.disabled = true;
				refreshBtn.replaceChildren(icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }));
				updateAssetAndRefresh(asset, h).then(function() {
					ui.addNotification(null, E('p', {}, filename + ' обновлён'), 'info');
				}).catch(function(err) {
					refreshBtn.disabled = false;
					refreshBtn.replaceChildren(icons.svg('refresh', { size: 15 }));
					notifyError('Ошибка обновления ' + filename, err, h);
				});
			}
		}, icons.svg(present ? 'refresh' : 'download', { size: 15 }));
		var controls = [viewBtn, refreshBtn];
		if (!asset.builtin) {
			controls.push(E('button', {
				'type': 'button',
				'class': 'xui-icon-btn danger',
				'title': 'Удалить ' + filename,
				'aria-label': 'Удалить ' + filename,
				'click': function() {
					if (typeof window.confirm === 'function' && !window.confirm('Удалить Geo-базу ' + filename + '?')) return;
					truba_api.deleteGeoAsset(idOf(asset)).then(function(res) {
						if (!res || res.ok !== true) throw new Error(errorText(res, 'Не удалось удалить Geo-базу'));
						return refreshConfig(h);
					}).catch(function(err) { notifyError('Ошибка удаления Geo-базы', err); });
				}
			}, icons.svg('trash', { size: 15 })));
		}
		var storBadge = null;
		if (present) {
			if (asset.persisted && !asset.ram_staged)
				storBadge = E('span', { 'class': 'xui-tag direct', 'title': 'Хранится постоянно: ' + (asset.persist_path || asset.local_path || '') + ' — читается напрямую (read-only), не занимает ОЗУ' }, 'Flash (0 RAM)');
			else if (asset.persisted && asset.ram_staged)
				storBadge = E('span', { 'class': 'xui-tag warn', 'title': 'Хранится постоянно (' + (asset.persist_path || asset.local_path || '') + '), но осталась копия в RAM (' + (asset.ram_path || '/tmp/truba_proxy/geo/' + filename) + ') — очистится при следующем применении' }, 'Flash + копия RAM');
			else if (asset.ram_staged)
				storBadge = E('span', { 'class': 'xui-tag warn', 'title': 'Только в RAM: ' + (asset.ram_path || asset.local_path || '') + ' (занимает ОЗУ, очистится при перезагрузке)' }, 'Только RAM');
		}
		list.appendChild(E('div', { 'class': 'xui-geo-row' }, [
			E('div', { 'class': 'xui-toolbar-left' }, utils.notNull([
				E('span', { 'class': 'xui-tag ' + (asset.kind === 'geoip' ? 'geo-ip' : 'geo-site') }, filename),
				storBadge,
				E('span', { 'class': 'xui-tag muted', 'title': asset.local_path || asset.url || '' }, meta),
				asset.mirror_url && String(asset.mirror_url).trim()
					? E('span', { 'class': 'xui-tag net', 'title': 'Зеркало: ' + asset.mirror_url }, '+ зеркало')
					: null
			])),
			E('div', { 'class': 'xui-cell-inline' }, controls)
		]));
	});
	body.appendChild(list);

	var fileInput = E('input', { 'type': 'file', 'accept': '.dat,.srs', 'hidden': 'hidden' });
	var uploadBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn ghost sm',
		'click': function() { fileInput.click(); }
	}, [icons.svg('upload', { size: 14 }), 'Загрузить свой .dat']);
	fileInput.addEventListener('change', function() {
		var file = fileInput.files && fileInput.files[0];
		if (!file) return;
		var lower = file.name.toLowerCase();
		if (!/\.(dat|srs)$/.test(lower)) {
			ui.addNotification(null, E('p', {}, 'Поддерживаются только файлы .dat и .srs'), 'warning');
			fileInput.value = '';
			return;
		}
		uploadBtn.disabled = true;
		uploadBtn.replaceChildren(icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), document.createTextNode('Загрузка…'));
		var kind = lower.indexOf('geoip') >= 0 ? 'geoip' : 'geosite';
		truba_api.uploadGeoFile(file, kind, (cfg.global && cfg.global.geo_storage) || 'flash', cfg.global && cfg.global.geo_custom_dir).then(function(res) {
			if (!res || res.ok === false) throw new Error(errorText(res, 'Не удалось загрузить файл'));
			var path = res.path || storageDir(cfg) + file.name;
			if (/\.srs$/.test(lower)) {
				return truba_api.saveCustomRuleset({
					name: file.name,
					enabled: '1',
					type: 'local_srs',
					local_path: path,
					format: 'binary'
				});
			}
			return truba_api.saveGeoAsset({
				name: file.name,
				kind: (res.inspect && res.inspect.kind) || kind,
				source_type: 'upload',
				local_path: path,
				present: true,
				size: res.size || file.size
			});
		}).then(function(res) {
			if (res && res.ok === false) throw new Error(errorText(res, 'Файл загружен, но не зарегистрирован'));
			ui.addNotification(null, E('p', {}, 'Файл ' + file.name + ' загружен'), 'info');
			return refreshConfig(h);
		}).catch(function(err) {
			notifyError('Ошибка загрузки ' + file.name, err);
		}).then(function() {
			fileInput.value = '';
			if (uploadBtn.isConnected) {
				uploadBtn.disabled = false;
				uploadBtn.replaceChildren(icons.svg('upload', { size: 14 }), document.createTextNode('Загрузить свой .dat'));
			}
		});
	});
	var updateAllBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn ghost sm',
		'click': function() {
			updateAllBtn.disabled = true;
			updateAllBtn.replaceChildren(icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), document.createTextNode('Обновление…'));
			truba_api.updateGeoAsset('', {
				onProgress: function(st) {
					var msg = st && (st.message || st.step);
					if (msg && updateAllBtn.isConnected) {
						updateAllBtn.replaceChildren(icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), document.createTextNode(' ' + String(msg)));
					}
				}
			}).then(function(res) {
				if (!res || res.ok === false) throw new Error(errorText(res, 'Не удалось обновить Geo-базы'));
				ui.addNotification(null, E('p', {}, 'Обновление Geo-баз завершено'), 'info');
				return refreshConfig(h);
			}).catch(function(err) {
				notifyError('Ошибка обновления Geo-баз', err, h);
			}).then(function() {
				if (updateAllBtn.isConnected) {
					updateAllBtn.disabled = false;
					updateAllBtn.replaceChildren(document.createTextNode('Обновить все'));
				}
			});
		}
	}, 'Обновить все');
	body.appendChild(E('div', { 'class': 'xui-toolbar', 'style': 'margin-top:10px;' }, [
		E('div', { 'class': 'xui-toolbar-left' }, [uploadBtn, fileInput]),
		E('div', { 'class': 'xui-toolbar-right' }, [updateAllBtn])
	]));
	var card = collapseCard('geofiles', 'Geo-базы (.dat)', assets.length, body, state.proxyGeoFilesOpen !== false);
	card.id = 'sm-truba-geofiles-card';
	return card;
}

function openCustomGeoSourceModal(ctx, helpers) {
	var state = (ctx && ctx.state) || {};
	var cfg = state.trubaConfig || {};
	var nameIn = inputEl({ placeholder: 'Например: Corporate GeoSite' });
	var urlIn = inputEl({ type: 'url', placeholder: 'https://example.com/geosite_custom.dat', mono: true });
	var mirrorIn = inputEl({ type: 'url', placeholder: 'https://... — используется если основной URL не отвечает', mono: true });
	var kindSel = selectEl([
		{ value: 'geosite', label: 'GeoSite (домены)' },
		{ value: 'geoip', label: 'GeoIP (CIDR)' }
	], 'geosite');
	var customDir = (cfg.global && cfg.global.geo_storage === 'custom' && cfg.global.geo_custom_dir)
		? String(cfg.global.geo_custom_dir).replace(/\/+$/, '')
		: '';
	var storageChoices = [
		{ value: 'flash', label: 'Flash (/etc/truba_proxy/geo — персистентно, 0 МБ RAM)' }
	];
	if (customDir) {
		storageChoices.push({ value: 'custom', label: 'Пользовательский каталог (' + customDir + ' — персистентно, 0 МБ RAM)' });
	}
	storageChoices.push({ value: 'tmp', label: 'Только RAM tmpfs (/tmp — занимает ОЗУ, до перезагрузки)' });
	var defaultStorage = (cfg.global && cfg.global.geo_storage === 'tmp') ? 'tmp' : (customDir ? 'custom' : 'flash');
	var storageSel = selectEl(storageChoices, defaultStorage);
	var body = E('div', { 'class': 'xui-form' }, [
		E('div', { 'class': 'xui-form-row' }, [E('label', { 'class': 'xui-form-label' }, 'Название'), E('div', { 'class': 'xui-form-ctrl' }, nameIn)]),
		E('div', { 'class': 'xui-form-row' }, [E('label', { 'class': 'xui-form-label' }, 'HTTPS URL .dat'), E('div', { 'class': 'xui-form-ctrl' }, urlIn)]),
		E('div', { 'class': 'xui-form-row' }, [E('label', { 'class': 'xui-form-label' }, 'Резервное зеркало (URL)'), E('div', { 'class': 'xui-form-ctrl' }, mirrorIn)]),
		E('div', { 'class': 'xui-form-row' }, [E('label', { 'class': 'xui-form-label' }, 'Тип'), E('div', { 'class': 'xui-form-ctrl' }, kindSel)]),
		E('div', { 'class': 'xui-form-row' }, [E('label', { 'class': 'xui-form-label' }, 'Хранилище'), E('div', { 'class': 'xui-form-ctrl' }, storageSel)])
	]);
	var cancelBtn = E('button', { 'type': 'button', 'class': 'xui-btn' }, 'Отмена');
	var saveBtn = E('button', { 'type': 'button', 'class': 'xui-btn primary' }, 'Добавить');
	var modal = mountModal('Добавить Geo-базу по URL', body, [cancelBtn, saveBtn]);
	cancelBtn.addEventListener('click', modal.close);
	saveBtn.addEventListener('click', function() {
		var name = nameIn.value.trim();
		var url = urlIn.value.trim();
		var mirrorUrl = mirrorIn.value.trim();
		if (!name || !/^https:\/\//i.test(url) || !/\.dat(?:[?#]|$)/i.test(url)) {
			ui.addNotification(null, E('p', {}, 'Укажите название и корректный HTTPS URL файла .dat'), 'warning');
			return;
		}
		if (mirrorUrl && !/^https?:\/\/.+/i.test(mirrorUrl)) {
			ui.addNotification(null, E('p', {}, 'Укажите корректный HTTP/HTTPS URL резервного зеркала'), 'warning');
			mirrorIn.focus();
			return;
		}
		saveBtn.disabled = true;
		var urlName = url.split('?')[0].split('#')[0].split('/').pop() || (kindSel.value + '_custom.dat');
		urlName = urlName.replace(/[^a-zA-Z0-9._-]/g, '_');
		var dir = storageSel.value === 'tmp'
			? '/tmp/truba_proxy/geo/'
			: (storageSel.value === 'custom' && customDir ? (customDir + '/') : '/etc/truba_proxy/geo/');
		truba_api.saveGeoAsset({
			name: name,
			kind: kindSel.value,
			source_type: 'url',
			url: url,
			mirror_url: mirrorUrl,
			local_path: dir + urlName,
			update_interval_h: '24',
			present: false
		}).then(function(res) {
			if (!res || res.ok !== true) throw new Error(errorText(res, 'Не удалось добавить источник'));
			ui.addNotification(null, E('p', {}, 'Источник ' + name + ' добавлен, загрузка базы...'), 'info');
			var newId = res.id || '';
			return (newId ? truba_api.updateGeoAsset(newId).catch(function() { return null; }) : Promise.resolve(null)).then(function() {
				return refreshConfig(helpers);
			});
		}).then(function() {
			modal.close();
		}).catch(function(err) {
			saveBtn.disabled = false;
			notifyError('Ошибка добавления Geo-базы', err);
		});
	});
}

function buildGeoAutoUpdateCard(ctx, helpers) {
	var h = helpers || {};
	var state = (ctx && ctx.state) || {};
	var cfg = state.trubaConfig || {};
	var global = cfg.global || {};
	var customSources = normalizeAssets(cfg).filter(function(a) { return !a.builtin && a.source_type === 'url'; });
	var fallbackDraft = {
		auto_update_enabled: flagEnabled(global.auto_update_enabled, true) ? '1' : '0',
		auto_update_geofiles: flagEnabled(global.auto_update_geofiles, true) ? '1' : '0',
		auto_update_rulesets: flagEnabled(global.auto_update_rulesets, true) ? '1' : '0',
		auto_update_subs: flagEnabled(global.auto_update_subs, true) ? '1' : '0',
		auto_update_cron: global.auto_update_cron || '0 4 * * *',
		github_mirror_mode: global.github_mirror_mode || 'auto',
		github_mirror_custom: global.github_mirror_custom || '',
		geo_update_outbound: global.geo_update_outbound || ''
	};
	var draft = (h && h.settingsDraft) || fallbackDraft;
	Object.keys(fallbackDraft).forEach(function(k) {
		if (draft[k] == null) draft[k] = fallbackDraft[k];
	});

	function isDirty(key) {
		if (h && typeof h.isFieldDirty === 'function') return !!h.isFieldDirty(key);
		return String(draft[key] == null ? '' : draft[key]) !== String(fallbackDraft[key] == null ? '' : fallbackDraft[key]);
	}

	var cardBodyRef = null;
	function syncLocalDirtyDots() {
		if (!cardBodyRef) return;
		Array.prototype.forEach.call(cardBodyRef.querySelectorAll('[data-dirty-dot-for]'), function(dot) {
			var k = dot.getAttribute('data-dirty-dot-for');
			dot.hidden = !isDirty(k);
		});
	}

	function onDraftChange(key) {
		if (h && typeof h.onDraftChange === 'function') h.onDraftChange(key);
		else syncLocalDirtyDots();
	}

	function dirtyLabel(text, key) {
		var dot = E('span', {
			'class': 'xui-dirty-dot',
			'data-dirty-dot-for': key,
			'title': 'Параметр изменён (не сохранён)'
		});
		dot.hidden = !isDirty(key);
		return E('span', { 'style': 'display:inline-flex;align-items:center;gap:6px;' }, [
			document.createTextNode(text),
			dot
		]);
	}

	function makeFlagRow(key, label, hint) {
		var sw = makeSwitch(flagEnabled(draft[key], true), function(next) {
			draft[key] = next ? '1' : '0';
			onDraftChange(key);
		}, label);
		return E('div', { 'class': 'xui-form-row', 'data-setting-key': key }, [
			E('label', { 'class': 'xui-form-label' }, dirtyLabel(label, key)),
			E('div', { 'class': 'xui-form-ctrl' }, utils.notNull([
				sw,
				hint ? E('span', { 'class': 'xui-form-hint' }, hint) : null
			]))
		]);
	}

	var cronPresets = [
		{ value: '0 */6 * * *', label: 'Каждые 6 часов' },
		{ value: '0 */12 * * *', label: 'Каждые 12 часов' },
		{ value: '0 4 * * *', label: 'Ежедневно в 04:00' },
		{ value: '0 4 */3 * *', label: 'Каждые 3 дня (04:00)' },
		{ value: '0 4 * * 0', label: 'Еженедельно (вс 04:00)' },
		{ value: 'custom', label: 'Своё cron-выражение…' }
	];
	var curCron = String(draft.auto_update_cron || '0 4 * * *').trim() || '0 4 * * *';
	var isPresetCron = cronPresets.some(function(p) { return p.value !== 'custom' && p.value === curCron; });
	var cronPresetSel = selectEl(cronPresets, isPresetCron ? curCron : 'custom', 'min-width:210px;');
	var cronIn = inputEl({ value: curCron, placeholder: '0 4 * * *', mono: true, style: 'min-width:150px;' });
	cronIn.hidden = isPresetCron;

	cronPresetSel.addEventListener('change', function() {
		if (cronPresetSel.value === 'custom') {
			cronIn.hidden = false;
			cronIn.focus();
		} else {
			cronIn.hidden = true;
			cronIn.value = cronPresetSel.value;
			draft.auto_update_cron = cronPresetSel.value;
			onDraftChange('auto_update_cron');
		}
	});
	cronIn.addEventListener('input', function() {
		draft.auto_update_cron = cronIn.value.trim();
		var matched = cronPresets.some(function(p) { return p.value !== 'custom' && p.value === draft.auto_update_cron; });
		cronPresetSel.value = matched ? draft.auto_update_cron : 'custom';
		onDraftChange('auto_update_cron');
	});

	var mirrorModes = [
		{ value: 'auto', label: 'Авто (GitHub → jsDelivr / ghfast.top при сбое)' },
		{ value: 'direct', label: 'Только напрямую (без зеркал)' },
		{ value: 'jsdelivr', label: 'Приоритет jsDelivr CDN (fallback: напрямую)' },
		{ value: 'ghproxy', label: 'Приоритет GitHub Proxy (ghfast.top)' },
		{ value: 'custom', label: 'Свой mirror-префикс' }
	];
	var mirrorModeSel = selectEl(mirrorModes, draft.github_mirror_mode || 'auto', 'width:100%;');
	var mirrorCustomIn = inputEl({
		type: 'url',
		value: draft.github_mirror_custom || '',
		placeholder: 'https://ghfast.top/',
		mono: true
	});
	var customMirrorRow = E('div', { 'class': 'xui-form-row', 'data-setting-key': 'github_mirror_custom' }, [
		E('label', { 'class': 'xui-form-label' }, dirtyLabel('Mirror URL-префикс', 'github_mirror_custom')),
		E('div', { 'class': 'xui-form-ctrl' }, mirrorCustomIn)
	]);
	customMirrorRow.hidden = (draft.github_mirror_mode || 'auto') !== 'custom';

	mirrorModeSel.addEventListener('change', function() {
		draft.github_mirror_mode = mirrorModeSel.value;
		customMirrorRow.hidden = mirrorModeSel.value !== 'custom';
		onDraftChange('github_mirror_mode');
	});
	mirrorCustomIn.addEventListener('input', function() {
		draft.github_mirror_custom = mirrorCustomIn.value.trim();
		onDraftChange('github_mirror_custom');
	});

	var outOptions = [{ value: '', label: 'Напрямую (direct)' }];
	(Array.isArray(cfg.outbounds) ? cfg.outbounds : []).forEach(function(o) {
		if (idOf(o)) outOptions.push({ value: idOf(o), label: (o.name || idOf(o)) + ' · ' + (o.type || 'node') });
	});
	(Array.isArray(cfg.subscriptions) ? cfg.subscriptions : []).forEach(function(sub) {
		var subId = idOf(sub);
		var subName = (sub && (sub.name || subId)) || 'Подписка';
		if (subId) outOptions.push({ value: subId, label: 'Подписка: ' + subName });
		(sub && Array.isArray(sub.nodes) ? sub.nodes : []).forEach(function(node, idx) {
			if (!node) return;
			var ref = node.ref || ('subnode:' + subId + ':' + idx);
			var tag = node.tag || node.name || ('node-' + (idx + 1));
			outOptions.push({ value: ref, label: tag + ' · ' + (node.type || 'node') + ' (' + subName + ')' });
		});
	});
	var sysIfaces = Array.isArray(cfg.system_interfaces) ? cfg.system_interfaces : (Array.isArray(state.trubaSysIfaces) ? state.trubaSysIfaces : []);
	sysIfaces.forEach(function(iface) {
		if (!iface || iface.kind !== 'vpn') return;
		var dev = iface.device || iface.name || iface.dev;
		if (!dev) return;
		var proto = iface.proto || iface.type || 'vpn';
		var isUp = iface.up === true || iface.up === 1 || iface.up === '1' || iface.state === 'up';
		outOptions.push({ value: 'iface:' + dev, label: dev + ' · ' + proto + ' (' + (isUp ? 'активен' : 'выкл') + ')' });
	});
	var outboundSel = selectEl(outOptions, draft.geo_update_outbound || '', 'width:100%;');
	outboundSel.addEventListener('change', function() {
		draft.geo_update_outbound = outboundSel.value;
		onDraftChange('geo_update_outbound');
	});

	var sourceHost = E('div', { 'class': 'xui-geo-list-card' });
	if (!customSources.length) {
		sourceHost.appendChild(E('div', { 'class': 'xui-form-hint', 'style': 'margin-top:0;padding:10px;' },
			'Кастомные файлы не добавлены. Штатные базы: geosite.dat, geoip.dat, geosite_RU.dat, geoip_RU.dat. В правилах: ext:geosite_custom.dat:category.'));
	} else {
		customSources.forEach(function(a) {
			sourceHost.appendChild(E('div', { 'class': 'xui-geo-row' }, [
				E('div', { 'style': 'min-width:0;flex:1 1 auto;' }, [
					E('div', { 'class': 'xui-toolbar-left', 'style': 'gap:6px;' }, utils.notNull([
						E('strong', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;overflow-wrap:anywhere;' }, a.name || a.filename),
						a.mirror_url && String(a.mirror_url).trim()
							? E('span', { 'class': 'xui-tag net', 'title': 'Зеркало: ' + a.mirror_url }, '+ зеркало')
							: null
					])),
					E('div', { 'class': 'xui-geo-desc obs-mono' }, a.url || '—')
				]),
				E('span', { 'class': 'xui-tag ' + (a.kind === 'geoip' ? 'geo-ip' : 'geo-site') }, a.filename)
			]));
		});
	}

	var addBtn = E('button', {
		'type': 'button', 'class': 'xui-btn ghost sm',
		'click': function() { openCustomGeoSourceModal(ctx, h); }
	}, [icons.svg('plus', { size: 14 }), 'Добавить .dat источник']);
	var resetBtn = E('button', {
		'type': 'button', 'class': 'xui-btn ghost sm',
		'click': function() {
			resetBtn.disabled = true;
			resetBtn.replaceChildren(icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), document.createTextNode(' Восстановление…'));
			truba_api.resetDefaultGeofiles().then(function(res) {
				if (!res || res.ok === false) throw new Error(errorText(res, 'Не удалось восстановить источники'));
				ui.addNotification(null, E('p', {}, 'Штатные источники Geo-баз восстановлены'), 'info');
				return refreshConfig(h);
			}).catch(function(err) {
				notifyError('Ошибка восстановления источников', err, h);
			}).then(function() {
				if (resetBtn.isConnected) {
					resetBtn.disabled = false;
					resetBtn.replaceChildren(document.createTextNode('Штатные источники'));
				}
			});
		}
	}, 'Штатные источники');
	var updateNowBtn = E('button', {
		'type': 'button', 'class': 'xui-btn sm',
		'click': function() {
			if (updateNowBtn.disabled) return;
			updateNowBtn.disabled = true;
			updateNowBtn.replaceChildren(icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), document.createTextNode('Обновление…'));
			var onStep = function(st) {
				var msg = st && (st.message || st.step);
				if (msg && updateNowBtn.isConnected) {
					updateNowBtn.replaceChildren(icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), document.createTextNode(' ' + String(msg)));
				}
			};
			var rulesetPromise = typeof truba_api.updateRulesets === 'function'
				? truba_api.updateRulesets('', { onProgress: onStep })
				: Promise.reject(new Error('Метод updateRulesets недоступен'));
			Promise.all([truba_api.updateGeoAsset('', { onProgress: onStep }), rulesetPromise]).then(function(results) {
				var geoRes = results[0];
				var rsRes = results[1];
				if (!geoRes || geoRes.ok === false) throw new Error(errorText(geoRes, 'Не удалось обновить Geo-базы'));
				if (!rsRes || rsRes.ok === false) throw new Error(errorText(rsRes, 'Не удалось обновить списки правил'));
				ui.addNotification(null, E('p', {}, 'Geo-базы и списки правил обновлены'), 'info');
				return refreshConfig(h);
			}).catch(function(err) {
				notifyError('Ошибка обновления баз и списков', err, h);
			}).then(function() {
				if (updateNowBtn.isConnected) {
					updateNowBtn.disabled = false;
					updateNowBtn.replaceChildren(icons.svg('refresh', { size: 13 }), document.createTextNode('Обновить базы и списки сейчас'));
				}
			});
		}
	}, [icons.svg('refresh', { size: 13 }), 'Обновить базы и списки сейчас']);

	var body = E('div', { 'class': 'xui-card-body' }, [
		E('div', { 'class': 'xui-alert info', 'style': 'margin-bottom:12px;' },
			'Единое расписание обновления Geo-баз (.dat), списков правил (.srs / .lst) и подписок. Если GitHub не отвечает или блокируется, загрузчик автоматически переключается на выбранное зеркало или резервный URL списка.'),
		E('div', { 'class': 'xui-form' }, [
			makeFlagRow('auto_update_enabled', 'Автообновление по расписанию'),
			makeFlagRow('auto_update_geofiles', 'Geo-базы (.dat)'),
			makeFlagRow('auto_update_rulesets', 'Пользовательские и каталожные списки (.srs / .lst)'),
			makeFlagRow('auto_update_subs', 'Подписки (Outbounds)'),
			E('div', { 'class': 'xui-form-row', 'data-setting-key': 'auto_update_cron' }, [
				E('label', { 'class': 'xui-form-label' }, dirtyLabel('Периодичность', 'auto_update_cron')),
				E('div', { 'class': 'xui-form-ctrl' }, [cronPresetSel, cronIn])
			]),
			E('div', { 'class': 'xui-form-row', 'data-setting-key': 'github_mirror_mode' }, [
				E('label', { 'class': 'xui-form-label' }, dirtyLabel('Зеркала при недоступности GitHub', 'github_mirror_mode')),
				E('div', { 'class': 'xui-form-ctrl' }, [
					E('div', { 'style': 'width:100%;display:flex;flex-direction:column;gap:5px;' }, [
						mirrorModeSel,
						E('span', { 'class': 'xui-form-hint' }, 'При таймауте или ошибке GitHub запросы автоматически перенаправляются через выбранное зеркало (jsDelivr / ghfast.top) или собственный mirror-префикс.')
					])
				])
			]),
			customMirrorRow,
			E('div', { 'class': 'xui-form-row', 'data-setting-key': 'geo_update_outbound' }, [
				E('label', { 'class': 'xui-form-label' }, dirtyLabel('Скачивать через outbound', 'geo_update_outbound')),
				E('div', { 'class': 'xui-form-ctrl' }, outboundSel)
			])
		]),
		E('div', { 'style': 'margin:12px 0 6px;font-size:var(--xui-text-sm);font-weight:600;' }, 'Пользовательские источники .dat'),
		sourceHost,
		E('div', { 'class': 'xui-toolbar', 'style': 'margin-top:12px;' }, [
			E('div', { 'class': 'xui-toolbar-left' }, [addBtn, resetBtn]),
			E('div', { 'class': 'xui-toolbar-right' }, [updateNowBtn])
		])
	]);
	cardBodyRef = body;
	return collapseCard('geo-autoupdate', 'Автообновление баз, списков и зеркала', customSources.length, body, state.proxyGeoAutoUpdateOpen !== false);
}

function buildCustomRulesetsCard(ctx, helpers) {
	var h = helpers || {};
	var state = (ctx && ctx.state) || {};
	var cfg = state.trubaConfig || {};
	var list = Array.isArray(cfg.custom_rulesets) ? cfg.custom_rulesets : [];
	var listCard = E('div', { 'class': 'xui-geo-list-card' });

	if (!list.length) {
		listCard.appendChild(E('div', { 'class': 'xui-form-hint', 'style': 'margin-top:0;padding:12px;' },
			'Пользовательские списки не добавлены. Можно подключить удалённый или локальный .srs, .lst, .txt или .json файл.'));
	} else {
		list.forEach(function(cs) {
			var cid = idOf(cs);
			var name = cs.name || cid;
			var meta = customRulesetTypeMeta(cs.type);
			var source = customRulesetSourceLabel(cs);
			var isRemote = cs.type === 'remote_list' || cs.type === 'remote_srs';
			var intervalH = isRemote ? String(cs.update_interval_h || '24') : '';
			var hasMirror = isRemote && !!(cs.mirror_url && String(cs.mirror_url).trim());
			var updatedStr = fmtDateTime(cs.last_updated || cs.mtime);
			var statusParts = [];
			if (cs.type !== 'geo_dat') {
				if (cs.present === false) statusParts.push('не скачан');
				else if (cs.size) statusParts.push(fmtBytes(cs.size));
				if (updatedStr) statusParts.push('обновлено ' + updatedStr);
			}
			var editBtn = E('button', {
				'type': 'button',
				'class': 'xui-icon-btn',
				'title': 'Редактировать ' + name,
				'aria-label': 'Редактировать ' + name,
				'click': function() { openCustomRulesetModal(ctx, h, cs); }
			}, icons.svg('edit', { size: 14 }));
			var refreshBtn = isRemote ? E('button', {
				'type': 'button',
				'class': 'xui-icon-btn',
				'title': 'Обновить ' + name,
				'aria-label': 'Обновить ' + name,
				'click': function() {
					if (refreshBtn.disabled) return;
					refreshBtn.disabled = true;
					refreshBtn.replaceChildren(icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }));
					var promise = typeof truba_api.updateRulesets === 'function'
						? truba_api.updateRulesets(cid)
						: Promise.reject(new Error('Метод updateRulesets недоступен'));
					promise.then(function(res) {
						if (!res || res.ok === false) throw new Error(errorText(res, 'Не удалось обновить список'));
						ui.addNotification(null, E('p', {}, 'Список «' + name + '» обновлён'), 'info');
						return refreshConfig(h);
					}).catch(function(err) {
						notifyError('Ошибка обновления списка «' + name + '»', err, h);
					}).then(function() {
						if (refreshBtn.isConnected) {
							refreshBtn.disabled = false;
							refreshBtn.replaceChildren(icons.svg('refresh', { size: 14 }));
						}
					});
				}
			}, icons.svg('refresh', { size: 14 })) : null;
			var delBtn = E('button', {
				'type': 'button',
				'class': 'xui-icon-btn danger',
				'title': 'Удалить ' + name,
				'aria-label': 'Удалить ' + name,
				'click': function() {
					if (typeof window.confirm === 'function' && !window.confirm('Удалить список «' + name + '»?')) return;
					truba_api.deleteCustomRuleset(cid).then(function(res) {
						if (!res || res.ok === false) throw new Error(errorText(res, 'Не удалось удалить список'));
						ui.addNotification(null, E('p', {}, 'Список «' + name + '» удалён'), 'info');
						return refreshConfig(h);
					}).catch(function(err) { notifyError('Ошибка удаления списка', err); });
				}
			}, icons.svg('trash', { size: 15 }));
			listCard.appendChild(E('div', { 'class': 'xui-geo-row' }, [
				E('div', { 'style': 'min-width:0;flex:1 1 auto;' }, utils.notNull([
					E('div', { 'class': 'xui-toolbar-left', 'style': 'gap:6px;flex-wrap:wrap;' }, utils.notNull([
						E('strong', { 'style': 'font-size:var(--xui-text-sm);font-weight:600;overflow-wrap:anywhere;' }, name),
						E('span', { 'class': 'xui-tag ' + meta.cls }, meta.label),
						intervalH ? E('span', { 'class': 'xui-tag count' }, 'каждые ' + intervalH + ' ч') : null,
						hasMirror ? E('span', { 'class': 'xui-tag net', 'title': 'Зеркало: ' + cs.mirror_url }, '+ зеркало') : null
					])),
					E('div', { 'class': 'xui-geo-desc obs-mono', 'title': source }, source),
					statusParts.length ? E('div', { 'class': 'xui-geo-desc' }, statusParts.join(' · ')) : null
				])),
				E('div', { 'class': 'xui-cell-inline' }, utils.notNull([refreshBtn, editBtn, delBtn]))
			]));
		});
	}

	var addBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn sm',
		'click': function() { openCustomRulesetModal(ctx, h, null); }
	}, [icons.svg('plus', { size: 14 }), 'Добавить список']);

	var body = E('div', { 'class': 'xui-card-body' }, [
		listCard,
		E('div', { 'class': 'xui-toolbar', 'style': 'margin-top:10px;' }, [
			E('div', { 'class': 'xui-toolbar-left' }, [addBtn]),
			E('span', { 'class': 'xui-tag muted' }, 'Подключаются к маршрутам через «Готовые и свои списки»')
		])
	]);
	return collapseCard('custom-rulesets', 'Пользовательские списки (.srs / .lst / URL)', list.length, body, state.proxyCustomRulesetsOpen !== false);
}

function buildProxyGeoPanel(ctx, helpers) {
	var h = helpers || {};
	var state = (ctx && ctx.state) || {};
	if (!state.trubaConfig && !state.trubaConfigLoading && typeof h.fetchTrubaConfig === 'function')
		h.fetchTrubaConfig(false);
	return E('div', { 'id': 'sm-proxy-geo-panel', 'class': 'xui-wrap', 'style': 'display:flex;flex-direction:column;gap:12px;' }, [
		buildGeofilesCard(ctx, h),
		buildCustomRulesetsCard(ctx, h),
		buildGeoAutoUpdateCard(ctx, h)
	]);
}

return baseclass.extend({
	openGeoCategoryModal: openGeoCategoryModal,
	openCatalogModal: openCatalogModal,
	openCustomRulesetModal: openCustomRulesetModal,
	buildGeofilesCard: buildGeofilesCard,
	buildCustomRulesetsCard: buildCustomRulesetsCard,
	buildGeoAutoUpdateCard: buildGeoAutoUpdateCard,
	buildProxyGeoPanel: buildProxyGeoPanel
});
