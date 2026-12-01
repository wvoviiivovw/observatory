'use strict';
'require baseclass';
'require ui';
'require observatory.truba_api as truba_api';
'require observatory.utils as utils';
'require observatory.icons as icons';

function toArray(val) {
	if (Array.isArray(val))
		return val.map(function(x) { return String(x || '').trim(); }).filter(Boolean);
	if (val == null || val === '')
		return [];
	return String(val).split(/[\n,;\s]+/).map(function(x) { return x.trim(); }).filter(Boolean);
}

function isValidRefId(val) {
	return typeof val === 'string' && /^[A-Za-z0-9_]{1,48}$/.test(val);
}

function setSwitchState(btn, checked, onLabel, offLabel) {
	if (!btn) return;
	var on = !!checked;
	btn._smChecked = on;
	btn.setAttribute('aria-pressed', on ? 'true' : 'false');
	var lblEl = btn.querySelector('.lbl');
	if (lblEl) {
		lblEl.textContent = on ? (onLabel || 'Вкл') : (offLabel || 'Выкл');
	}
}

function makeSwitchBtn(opts) {
	opts = opts || {};
	var onLabel = opts.onLabel || 'Вкл';
	var offLabel = opts.offLabel || 'Выкл';
	var lblEl = E('span', { 'class': 'lbl' }, opts.checked ? onLabel : offLabel);
	var attrs = {
		'type': 'button',
		'class': 'obs-set-switch',
		'aria-pressed': opts.checked ? 'true' : 'false'
	};
	if (opts.id) attrs.id = opts.id;
	if (opts.title) attrs.title = opts.title;
	if (opts.disabled) attrs.disabled = 'disabled';
	var btn = E('button', attrs, [
		E('span', { 'class': 'track', 'aria-hidden': 'true' }),
		lblEl
	]);
	btn._smChecked = !!opts.checked;
	btn._smOnLabel = onLabel;
	btn._smOffLabel = offLabel;
	btn.addEventListener('click', function(ev) {
		ev.stopPropagation();
		var next = !btn._smChecked;
		setSwitchState(btn, next, onLabel, offLabel);
		if (typeof opts.onChange === 'function') opts.onChange(next, btn);
	});
	return btn;
}

var CATEGORY_LABELS = {
	all: 'Все категории',
	base_ru: 'Базовые и РФ',
	video: 'Видео и стриминг',
	social: 'Соцсети и мессенджеры',
	ai_dev: 'AI и Разработка',
	gaming: 'Игровые платформы',
	filter: 'Фильтрация и торренты'
};

function buildCatalogBrowserEl(ctx, helpers) {
	var h = helpers || {};
	var state = ctx.state || {};
	var cfg = state.trubaConfig || {};
	var sections = Array.isArray(cfg.sections) ? cfg.sections : [];
	var cat = state.trubaCatalog || {};
	var items = Array.isArray(cat.items) ? cat.items : (Array.isArray(cat.rulesets) ? cat.rulesets : []);

	var curCat = state.trubaCatalogCat || 'all';
	var q = String(state.trubaCatalogSearch || '').trim().toLowerCase();

	var catKeys = ['all', 'base_ru', 'video', 'social', 'ai_dev', 'gaming', 'filter'];
	var catBtns = catKeys.map(function(ck) {
		var act = curCat === ck;
		return E('button', {
			'type': 'button',
			'id': 'sm-truba-catalog-cat-' + ck,
			'data-focus-key': 'truba-catalog-cat-' + ck,
			'class': 'obs-chip',
			'aria-pressed': act ? 'true' : 'false',
			'click': function() {
				state.trubaCatalogCat = ck;
				if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			}
		}, CATEGORY_LABELS[ck] || ck);
	});

	var searchIn = E('input', {
		'id': 'sm-truba-catalog-search',
		'type': 'search',
		'class': 'obs-inp',
		'style': 'flex:1 1 220px;min-width:170px;',
		'placeholder': 'Поиск в каталоге пресетов: YouTube, Discord, OpenAI, Steam...',
		'value': state.trubaCatalogSearch || ''
	});
	searchIn.addEventListener('input', function() {
		state.trubaCatalogSearch = searchIn.value;
		if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
	});

	var filtered = items.filter(function(it) {
		if (!it) return false;
		if (curCat !== 'all' && it.category !== curCat) return false;
		if (q) {
			var hay = [it.id, it.title, it.desc, it.category].join(' ').toLowerCase();
			if (hay.indexOf(q) < 0) return false;
		}
		return true;
	});

	var targetSecId = state.trubaCatalogTargetSec || (sections.length ? (sections[0].id || sections[0]['.name']) : '__new__');
	var targetSel = E('select', {
		'id': 'sm-truba-catalog-target-section',
		'data-focus-key': 'truba-catalog-target-section',
		'class': 'obs-inp obs-px-select',
		'title': 'Секция маршрутизации, куда добавлять пресеты в 1 клик'
	}, sections.map(function(s) {
		var sid = s.id || s['.name'];
		return E('option', {
			'value': sid,
			'selected': sid === targetSecId ? 'selected' : null
		}, 'В секцию: ' + (s.name || sid));
	}).concat([
		E('option', { 'value': '__new__', 'selected': targetSecId === '__new__' ? 'selected' : null }, 'Создать новую секцию')
	]));
	targetSel.addEventListener('change', function() {
		state.trubaCatalogTargetSec = targetSel.value;
	});

	function quickAssignPreset(item) {
		var dest = state.trubaCatalogTargetSec || (sections.length ? (sections[0].id || sections[0]['.name']) : '__new__');
		if (dest === '__new__' || !sections.length) {
			var outs = Array.isArray(cfg.outbounds) ? cfg.outbounds : [];
			var subs = Array.isArray(cfg.subscriptions) ? cfg.subscriptions : [];
			var defOut = subs.length ? (subs[0].id || subs[0]['.name']) : (outs.length ? (outs[0].id || outs[0]['.name']) : 'direct');
			if (item.default_action === 'direct') defOut = 'direct';
			else if (item.default_action === 'reject') defOut = 'block';
			var newSec = {
				name: item.title || item.id,
				enabled: '1',
				priority: '10',
				outbound_ref: defOut,
				rulesets: [item.id],
				ports: Array.isArray(item.suggested_ports) ? item.suggested_ports : [],
				port_proto: 'udp'
			};
			truba_api.saveSection(newSec).then(function(res) {
				if (!res || res.ok !== true) {
					ui.addNotification(null, E('p', 'Ошибка создания секции: ' + ((res && (res.error || res.message)) || 'некорректный ответ')), 'danger');
					return;
				}
				ui.addNotification(null, E('p', 'Создана секция «' + newSec.name + '» со списком ' + item.id), 'info');
				if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
			}).catch(function(err) {
				ui.addNotification(null, E('p', 'Ошибка RPC saveSection: ' + (err ? err.message : '')), 'danger');
			});
			return;
		}
		var found = null;
		for (var i = 0; i < sections.length; i++) {
			if ((sections[i].id || sections[i]['.name']) === dest) {
				found = sections[i];
				break;
			}
		}
		if (!found) return;
		var curList = toArray(found.rulesets);
		var exists = curList.indexOf(item.id) >= 0;
		if (exists) {
			curList = curList.filter(function(x) { return x !== item.id; });
		} else {
			curList.push(item.id);
		}
		var copy = Object.assign({}, found, {
			id: found.id || found['.name'],
			rulesets: curList
		});
		truba_api.saveSection(copy).then(function(res) {
			if (!res || res.ok !== true) {
				ui.addNotification(null, E('p', 'Ошибка обновления секции: ' + ((res && (res.error || res.message)) || 'некорректный ответ')), 'danger');
				return;
			}
			ui.addNotification(null, E('p', (exists ? 'Удалён список ' : 'Добавлен список ') + item.id + ' в секцию «' + (found.name || dest) + '»'), 'info');
			if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
		}).catch(function(err) {
			ui.addNotification(null, E('p', 'Ошибка RPC saveSection: ' + (err ? err.message : '')), 'danger');
		});
	}

	var cards = filtered.map(function(it) {
		var usedIn = [];
		sections.forEach(function(s) {
			if (toArray(s.rulesets).indexOf(it.id) >= 0)
				usedIn.push(s.name || s.id || s['.name']);
		});
		var actTone = it.default_action === 'direct' ? 'ok' : (it.default_action === 'reject' ? 'crit' : 'violet');
		var sugPorts = Array.isArray(it.suggested_ports) ? it.suggested_ports : [];

		return E('div', { 'class': 'obs-px-card' }, utils.notNull([
			E('div', { 'class': 'obs-px-card-head' }, [
				E('strong', { 'class': 'obs-set-title' }, it.title || it.id),
				E('span', { 'class': 'obs-pill info' }, it.id)
			]),
			it.desc ? E('div', { 'class': 'obs-set-desc' }, it.desc) : null,
			E('div', { 'class': 'obs-px-card-meta' }, utils.notNull([
				E('span', { 'class': 'obs-pill dim' }, CATEGORY_LABELS[it.category] || it.category || 'srs'),
				E('span', { 'class': 'obs-pill ' + actTone }, 'Default: ' + (it.default_action || 'route')),
				sugPorts.length ? E('span', { 'class': 'obs-pill violet' }, 'UDP: ' + sugPorts.join(',')) : null
			])),
			usedIn.length ? E('div', { 'class': 'obs-px-field-hint sm-text-info' }, 'Активен в: ' + usedIn.join(', ')) : null,
			E('div', { 'class': 'obs-px-card-foot' }, [
				E('span', { 'class': 'obs-px-field-hint' }, usedIn.length ? 'Подключён' : 'Не используется'),
				E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'click': function() { quickAssignPreset(it); }
				}, [icons.svg('plus', { size: 12, class: 'obs-inline-icon' }), 'В выбранную секцию'])
			])
		]));
	});

	return E('div', { 'class': 'obs-panel' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('span', { 'class': 'obs-label' }, 'Каталог готовых списков правил (Forkozz Community Rule-Sets, .srs)'),
			E('span', { 'class': 'obs-pill dim' }, filtered.length + ' / ' + items.length),
			E('div', { 'class': 'right' }, [targetSel])
		]),
		E('div', { 'class': 'obs-px-toolbar' }, [
			E('div', { 'class': 'obs-px-filter-chips' }, catBtns),
			searchIn
		]),
		cards.length
			? E('div', { 'class': 'obs-px-table-wrap' }, [E('div', { 'class': 'obs-px-cards-grid' }, cards)])
			: E('div', { 'class': 'obs-px-empty' }, 'Нет пресетов по выбранному фильтру.')
	]);
}

function buildGeoAssetsAndInspectorEl(ctx, helpers) {
	var h = helpers || {};
	var state = ctx.state || {};
	var cfg = state.trubaConfig || {};
	var geoAssets = Array.isArray(cfg.geo_assets) ? cfg.geo_assets : [];
	var sections = Array.isArray(cfg.sections) ? cfg.sections : [];

	var storageVal = state.trubaGeoUploadStorage || (cfg.global && cfg.global.geo_storage) || 'tmp';
	var kindVal = state.trubaGeoUploadKind || 'auto';

	var storageSel = E('select', {
		'id': 'sm-truba-geo-upload-storage',
		'data-focus-key': 'truba-geo-upload-storage',
		'class': 'obs-inp obs-px-select'
	}, [
		E('option', { 'value': 'tmp', 'selected': storageVal === 'tmp' ? 'selected' : null }, 'RAM tmpfs (/tmp/truba_proxy/geo — защита NAND Flash)'),
		E('option', { 'value': 'flash', 'selected': storageVal === 'flash' ? 'selected' : null }, 'Flash память (/etc/truba_proxy/geo — персистентно)')
	]);
	storageSel.addEventListener('change', function() { state.trubaGeoUploadStorage = storageSel.value; });

	var kindSel = E('select', {
		'id': 'sm-truba-geo-upload-kind',
		'data-focus-key': 'truba-geo-upload-kind',
		'class': 'obs-inp obs-px-select'
	}, [
		E('option', { 'value': 'auto', 'selected': kindVal === 'auto' ? 'selected' : null }, 'Авто (geosite / geoip)'),
		E('option', { 'value': 'geosite', 'selected': kindVal === 'geosite' ? 'selected' : null }, 'GeoSite (домены / категории)'),
		E('option', { 'value': 'geoip', 'selected': kindVal === 'geoip' ? 'selected' : null }, 'GeoIP (IP / CIDR подсети)')
	]);
	kindSel.addEventListener('change', function() { state.trubaGeoUploadKind = kindSel.value; });

	var droppedFile = null;
	var fileInput = E('input', {
		'type': 'file',
		'id': 'sm-truba-geo-file',
		'data-focus-key': 'truba-geo-file',
		'accept': '.dat,.srs,.json,.txt,.lst',
		'class': 'obs-px-file-input'
	});
	var fileNameEl = E('span', { 'class': 'obs-px-dropzone-name' }, 'Перетащите .dat, .srs, .json, .txt, .lst');
	var fileDropzone = E('div', { 'class': 'obs-px-dropzone' }, [
		fileInput,
		E('span', { 'class': 'obs-px-dropzone-btn', 'aria-hidden': 'true' }, 'Выбрать файл'),
		fileNameEl
	]);
	fileInput.addEventListener('change', function() {
		droppedFile = null;
		var f = fileInput.files && fileInput.files[0];
		if (f) {
			fileNameEl.textContent = f.name + ' · ' + utils.fmtBytes(f.size);
			fileDropzone.classList.add('has-file');
		} else {
			fileNameEl.textContent = 'Перетащите .dat, .srs, .json, .txt, .lst';
			fileDropzone.classList.remove('has-file');
		}
	});
	fileDropzone.addEventListener('dragover', function(ev) {
		ev.preventDefault();
		fileDropzone.classList.add('is-dragover');
	});
	fileDropzone.addEventListener('dragleave', function() { fileDropzone.classList.remove('is-dragover'); });
	fileDropzone.addEventListener('drop', function(ev) {
		ev.preventDefault();
		fileDropzone.classList.remove('is-dragover');
		droppedFile = (ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0]) || null;
		if (droppedFile) {
			fileNameEl.textContent = droppedFile.name + ' · ' + utils.fmtBytes(droppedFile.size);
			fileDropzone.classList.add('has-file');
		}
	});

	function openInspectorForPath(pathStr, kindStr, assetId, assetName, preloadedInspect) {
		state.trubaInspectingPath = pathStr;
		state.trubaInspectingKind = kindStr || 'auto';
		state.trubaInspectingAssetId = assetId || '';
		state.trubaInspectingAssetName = assetName || pathStr;
		state.trubaInspectorSelectedTags = {};
		state.trubaInspectorSearch = '';
		if (preloadedInspect && preloadedInspect.ok) {
			state.trubaInspectorData = preloadedInspect;
			state.trubaInspectorLoading = false;
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			return;
		}
		state.trubaInspectorLoading = true;
		if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
		truba_api.inspectGeoAsset(pathStr, kindStr || 'auto').then(function(res) {
			state.trubaInspectorLoading = false;
			state.trubaInspectorData = res || { ok: false, error: 'Пустой ответ inspectGeoAsset' };
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
		}).catch(function(err) {
			state.trubaInspectorLoading = false;
			state.trubaInspectorData = { ok: false, error: err ? err.message : 'Ошибка инспекции .dat' };
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
		});
	}

	var uploadBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn',
		'disabled': state.trubaGeoUploading ? 'disabled' : null,
		'click': function() {
			var f = (fileInput.files && fileInput.files[0]) || droppedFile;
			if (!f) {
				ui.addNotification(null, E('p', 'Выберите файл geoip.dat / geosite.dat / .srs / .json / .txt / .lst на компьютере'), 'warning');
				return;
			}
			var lowerName = String(f.name || '').toLowerCase();
			var isDat = /\.dat$/.test(lowerName);
			var isSrs = /\.srs$/.test(lowerName);
			var isRuleList = /\.(json|txt|lst)$/.test(lowerName);
			if (!isDat && !isSrs && !isRuleList) {
				ui.addNotification(null, E('p', 'Неподдерживаемое расширение файла. Поддерживаются .dat (Geo Asset) и .srs / .json / .txt / .lst (Custom Rule-Set).'), 'warning');
				return;
			}

			state.trubaGeoUploading = true;
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			truba_api.uploadGeoFile(f, state.trubaGeoUploadKind || 'auto', state.trubaGeoUploadStorage || 'tmp').then(function(res) {
				var uploadedPath = (res && res.path) || ('/tmp/truba_proxy/geo/' + f.name);
				ui.addNotification(null, E('p', 'Файл «' + f.name + '» загружен (' + utils.fmtBytes((res && res.size) || f.size) + ')'), 'info');

				if (isDat) {
					var detectedKind = (res && res.inspect && res.inspect.kind) || (lowerName.indexOf('geoip') >= 0 ? 'geoip' : 'geosite');
					return truba_api.saveGeoAsset({
						name: f.name,
						kind: detectedKind,
						source_type: 'upload',
						local_path: uploadedPath
					}).then(function(saved) {
						if (!saved || saved.ok !== true) {
							throw new Error((saved && (saved.error || saved.message)) || 'Не удалось сохранить Geo Asset');
						}
						var aid = (saved && saved.id) || '';
						if (res && res.inspect && res.inspect.ok) {
							openInspectorForPath(uploadedPath, detectedKind, aid, f.name, res.inspect);
						}
						if (typeof h.fetchTrubaConfig === 'function') return h.fetchTrubaConfig(true);
					});
				}

				var crType = isSrs ? 'local_srs' : 'local_list';
				var crFmt = isSrs ? 'binary' : (/\.json$/.test(lowerName) ? 'source' : 'auto');
				return truba_api.saveCustomRuleset({
					name: f.name,
					enabled: '1',
					type: crType,
					local_path: uploadedPath,
					format: crFmt
				}).then(function(savedCr) {
					if (!savedCr || savedCr.ok !== true) {
						throw new Error((savedCr && (savedCr.error || savedCr.message)) || 'Не удалось сохранить пользовательский набор правил');
					}
					ui.addNotification(null, E('p', 'Файл «' + f.name + '» добавлен в Пользовательские наборы правил (' + crType + ')'), 'info');
					if (typeof h.fetchTrubaConfig === 'function') return h.fetchTrubaConfig(true);
				});
			}).catch(function(err) {
				ui.addNotification(null, E('p', 'Ошибка загрузки файла: ' + (err ? err.message : '')), 'danger');
			}).then(function() {
				state.trubaGeoUploading = false;
				if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			});
		}
	}, state.trubaGeoUploading
		? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Загрузка...']
		: [icons.svg('upload', { class: 'obs-inline-icon' }), 'Загрузить файл в роутер']);

	// Remote URL Geo Asset Downloader
	var urlNameIn = E('input', {
		'type': 'text',
		'id': 'sm-truba-geo-url-name',
		'class': 'obs-inp obs-px-input',
		'placeholder': 'Имя (напр. RunetFreedom GeoSite)',
		'value': state.trubaGeoUrlName || ''
	});
	urlNameIn.addEventListener('input', function() { state.trubaGeoUrlName = urlNameIn.value; });

	var urlIn = E('input', {
		'type': 'url',
		'id': 'sm-truba-geo-url',
		'class': 'obs-inp obs-px-input obs-px-mono',
		'placeholder': 'https://github.com/runetfreedom/russia-v2ray-rules-dat/releases/latest/download/geosite.dat',
		'value': state.trubaGeoUrlVal || ''
	});
	urlIn.addEventListener('input', function() { state.trubaGeoUrlVal = urlIn.value; });

	var addUrlAssetBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn ghost',
		'click': function() {
			var u = String(state.trubaGeoUrlVal || '').trim();
			var nm = String(state.trubaGeoUrlName || '').trim() || 'Custom Geo Asset';
			if (!u) {
				ui.addNotification(null, E('p', 'Укажите URL файла .dat'), 'warning');
				urlIn.focus();
				return;
			}
			var k = (state.trubaGeoUploadKind && state.trubaGeoUploadKind !== 'auto')
				? state.trubaGeoUploadKind
				: (u.toLowerCase().indexOf('geoip') >= 0 ? 'geoip' : 'geosite');
			var dir = (state.trubaGeoUploadStorage === 'flash') ? '/etc/truba_proxy/geo/' : '/tmp/truba_proxy/geo/';
			var fname = nm.toLowerCase().replace(/[^a-z0-9._-]+/g, '_') + '.dat';
			addUrlAssetBtn.disabled = true;
			truba_api.saveGeoAsset({
				name: nm,
				kind: k,
				source_type: 'url',
				url: u,
				local_path: dir + fname,
				update_interval_h: '24'
			}).then(function(res) {
				addUrlAssetBtn.disabled = false;
				if (!res || res.ok !== true) {
					ui.addNotification(null, E('p', 'Ошибка добавления Geo-базы: ' + ((res && (res.error || res.message)) || 'некорректный ответ RPC')), 'danger');
					return;
				}
				var dl = res.download;
				var dlItem = (dl && Array.isArray(dl.results) && dl.results[0]) ? dl.results[0] : null;
				if (dl && dl.ok === false) {
					var dlErr = (dlItem && dlItem.error) || dl.error || 'download_failed';
					ui.addNotification(null, E('p', 'Geo-база «' + nm + '» сохранена, но скачать файл не удалось (' + dlErr + ')'), 'warning');
				} else if (dlItem && dlItem.size) {
					ui.addNotification(null, E('p', 'Geo-база «' + nm + '» добавлена и скачана (' + utils.fmtBytes(dlItem.size) + ')'), 'info');
				} else {
					ui.addNotification(null, E('p', 'Geo-база «' + nm + '» добавлена'), 'info');
				}
				state.trubaGeoUrlName = '';
				state.trubaGeoUrlVal = '';
				if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
			}).catch(function(err) {
				addUrlAssetBtn.disabled = false;
				ui.addNotification(null, E('p', 'Ошибка RPC saveGeoAsset: ' + (err ? err.message : '')), 'danger');
			});
		}
	}, [icons.svg('download', { class: 'obs-inline-icon' }), 'Добавить по URL']);

	// Registered Geo Assets Table
	var assetRows = [];
	if (!geoAssets.length) {
		assetRows.push(E('tr', {}, E('td', { 'colspan': '5' }, E('div', { 'class': 'obs-px-empty' },
			'Нет загруженных баз geoip.dat / geosite.dat. Загрузите файл выше или добавьте по URL, чтобы выбрать нужные категории через встроенный Protobuf-инспектор.'))));
	} else {
		geoAssets.forEach(function(ga) {
			var gid = ga.id || ga['.name'] || '';
			var lpath = ga.local_path || '';
			var gkind = ga.kind || 'geosite';

			function doDeleteAsset() {
				truba_api.deleteGeoAsset(gid).then(function(res) {
					if (!res || res.ok !== true) {
						ui.addNotification(null, E('p', 'Ошибка удаления Geo-базы: ' + ((res && (res.error || res.message)) || 'некорректный ответ')), 'danger');
						return;
					}
					ui.addNotification(null, E('p', 'Geo-база удалена'), 'info');
					if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
				}).catch(function(err) {
					ui.addNotification(null, E('p', 'Ошибка RPC deleteGeoAsset: ' + (err ? err.message : '')), 'danger');
				});
			}

			var delBtn = ctx.renderConfirmBtn ? ctx.renderConfirmBtn({
				key: 'del_ga_' + gid,
				label: 'Удалить',
				promptText: 'Удалить?',
				btnClass: 'obs-chip danger',
				onConfirm: doDeleteAsset
			}) : E('button', {
				'type': 'button',
				'class': 'obs-chip danger',
				'click': doDeleteAsset
			}, [icons.svg('trash', { size: 13, class: 'obs-inline-icon' }), 'Удалить']);

			assetRows.push(E('tr', {}, [
				E('td', { 'class': 'h', 'data-label': 'Название Geo-базы' }, E('strong', {}, ga.name || gid)),
				E('td', { 'data-label': 'Тип' }, E('span', { 'class': 'obs-pill ' + (gkind === 'geoip' ? 'info' : 'violet') }, gkind.toUpperCase())),
				E('td', { 'class': 'obs-mono', 'data-label': 'Путь / URL' }, lpath || ga.url || '—'),
				E('td', { 'data-label': 'Источник' }, E('span', { 'class': 'obs-pill dim' }, ga.source_type === 'url' ? 'URL' : 'Локальный файл')),
				E('td', { 'data-label': 'Действия' }, E('div', { 'class': 'obs-px-form-row' }, [
					E('button', {
						'type': 'button',
						'class': 'obs-btn',
						'click': function() { openInspectorForPath(lpath, gkind, gid, ga.name || gid, null); }
					}, [icons.svg('search', { class: 'obs-inline-icon' }), 'Инспектор категорий (.dat)']),
					delBtn
				]))
			]));
		});
	}

	// Protobuf Tag Inspector & Picker
	var inspectorEl = null;
	if (state.trubaInspectingPath) {
		var inspData = state.trubaInspectorData;
		var selMap = state.trubaInspectorSelectedTags || {};
		var selectedTags = Object.keys(selMap).filter(function(k) { return !!selMap[k]; });

		var inspBody;
		if (state.trubaInspectorLoading) {
			inspBody = E('div', { 'class': 'obs-panel-body' }, [
				E('span', { 'class': 'obs-mono' }, [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Декодирование Protobuf тегов из ' + state.trubaInspectingPath + '...'])
			]);
		} else if (!inspData || inspData.ok === false) {
			inspBody = E('div', { 'class': 'obs-panel-body' }, [
				E('div', { 'class': 'obs-px-banner crit' }, [
					E('span', { 'class': 'obs-pill crit' }, 'ERROR'),
					E('span', {}, 'Не удалось прочитать категории .dat: ' + ((inspData && inspData.error) || 'файл ещё не скачан или повреждён'))
				])
			]);
		} else {
			var allTags = Array.isArray(inspData.tags) ? inspData.tags : [];
			var tq = String(state.trubaInspectorSearch || '').trim().toLowerCase();
			var filteredTags = allTags.filter(function(t) {
				if (!t || !t.tag) return false;
				if (!tq) return true;
				return String(t.tag).toLowerCase().indexOf(tq) >= 0;
			});

			var tagSearchIn = E('input', {
				'id': 'sm-truba-geo-tag-search',
				'type': 'search',
				'class': 'obs-inp',
				'style': 'flex:0 1 240px;',
				'placeholder': 'Поиск тега внутри .dat...',
				'value': state.trubaInspectorSearch || ''
			});
			tagSearchIn.addEventListener('input', function() {
				state.trubaInspectorSearch = tagSearchIn.value;
				if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			});

			var rsNameIn = E('input', {
				'type': 'text',
				'class': 'obs-inp',
				'style': 'flex:1 1 180px;',
				'placeholder': 'Имя набора (напр. My GeoSite Selection)',
				'value': state.trubaInspectorRulesetName || ('Geo: ' + selectedTags.slice(0, 3).join(', '))
			});
			rsNameIn.addEventListener('input', function() {
				state.trubaInspectorRulesetName = rsNameIn.value;
			});

			var bindSecSel = E('select', { 'class': 'obs-inp' }, [
				E('option', { 'value': '' }, 'Только создать набор (без привязки к секции)')
			].concat(sections.map(function(s) {
				var sid = s.id || s['.name'];
				return E('option', {
					'value': sid,
					'selected': state.trubaInspectorBindSec === sid ? 'selected' : null
				}, 'И привязать к секции: ' + (s.name || sid));
			})));
			bindSecSel.addEventListener('change', function() {
				state.trubaInspectorBindSec = bindSecSel.value;
			});

			var createGeoRulesetBtn = E('button', {
				'type': 'button',
				'class': 'obs-btn',
				'disabled': (selectedTags.length === 0 || state.trubaGeoCreatingRuleset) ? 'disabled' : null,
				'click': function() {
					if (!selectedTags.length || state.trubaGeoCreatingRuleset) return;
					var resolvedAssetId = isValidRefId(state.trubaInspectingAssetId) ? state.trubaInspectingAssetId : '';
					if (!resolvedAssetId && state.trubaInspectingPath) {
						for (var ai = 0; ai < geoAssets.length; ai++) {
							var gaItem = geoAssets[ai];
							var gaId = gaItem && (gaItem.id || gaItem['.name']);
							if (gaItem && gaItem.local_path === state.trubaInspectingPath && isValidRefId(gaId)) {
								resolvedAssetId = gaId;
								break;
							}
						}
					}
					if (!resolvedAssetId) {
						ui.addNotification(null, E('p', 'Не удалось определить корректный ID Geo-базы. Сначала зарегистрируйте .dat файл в списке Geo-баз.'), 'warning');
						return;
					}
					var rName = String(state.trubaInspectorRulesetName || ('Geo ' + selectedTags.slice(0, 3).join(','))).trim();
					state.trubaGeoCreatingRuleset = true;
					createGeoRulesetBtn.disabled = true;

					truba_api.saveCustomRuleset({
						name: rName,
						enabled: '1',
						type: 'geo_dat',
						geo_asset_ref: resolvedAssetId,
						local_path: state.trubaInspectingPath,
						geo_tags: selectedTags
					}).then(function(res) {
						if (!res || res.ok !== true) {
							throw new Error((res && (res.error || res.message)) || 'RPC saveCustomRuleset вернул ошибку');
						}
						var createdId = (res && res.id) || '';
						ui.addNotification(null, E('p', 'Создан компактный набор «' + rName + '» из ' + selectedTags.length + ' категорий .dat (будет скомпилирован в .srs)'), 'info');
						if (state.trubaInspectorBindSec && createdId) {
							var targetSec = null;
							sections.forEach(function(s) {
								if ((s.id || s['.name']) === state.trubaInspectorBindSec) targetSec = s;
							});
							if (targetSec) {
								var crs = toArray(targetSec.custom_rulesets);
								if (crs.indexOf(createdId) < 0) crs.push(createdId);
								return truba_api.saveSection(Object.assign({}, targetSec, {
									id: targetSec.id || targetSec['.name'],
									custom_rulesets: crs
								})).then(function(secRes) {
									if (!secRes || secRes.ok !== true) {
										throw new Error('Набор создан, но привязка к секции не удалась: ' + ((secRes && (secRes.error || secRes.message)) || 'ошибка RPC'));
									}
									ui.addNotification(null, E('p', 'Набор привязан к секции «' + (targetSec.name || targetSec.id || state.trubaInspectorBindSec) + '»'), 'info');
								});
							}
						}
						return null;
					}).then(function() {
						if (typeof h.fetchTrubaConfig === 'function')
							return h.fetchTrubaConfig(true);
					}).catch(function(err) {
						ui.addNotification(null, E('p', 'Ошибка создания набора geo_dat: ' + (err ? err.message : '')), 'danger');
					}).then(function() {
						state.trubaGeoCreatingRuleset = false;
						createGeoRulesetBtn.disabled = selectedTags.length === 0;
						if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
					});
				}
			}, [icons.svg('check', { class: 'obs-inline-icon' }), 'Создать набор .srs из выбранных тегов (' + selectedTags.length + ')']);

			inspBody = E('div', {}, [
				E('div', { 'class': 'obs-px-toolbar' }, [
					E('div', { 'class': 'obs-px-topbar-main' }, utils.notNull([
						E('span', { 'class': 'obs-pill violet' }, 'Тип: ' + String(inspData.kind || 'dat').toUpperCase()),
						E('span', { 'class': 'obs-pill info' }, 'Всего категорий: ' + (inspData.tag_count != null ? inspData.tag_count : allTags.length)),
						inspData.file_size ? E('span', { 'class': 'obs-pill dim' }, 'Размер .dat: ' + utils.fmtBytes(inspData.file_size)) : null
					])),
					tagSearchIn
				]),
				E('div', { 'class': 'obs-px-table-wrap obs-px-tag-list', 'style': 'max-height:280px;' }, [
					E('table', { 'class': 'obs-tbl sm-table sm-table-responsive-cards' }, [
						E('thead', {}, E('tr', {}, [
							E('th', {}, 'Выбор'),
							E('th', {}, 'Категория / Тег в .dat'),
							E('th', { 'class': 'num' }, 'Записей (доменов / подсетей)')
						])),
						E('tbody', {}, filteredTags.slice(0, 250).map(function(t) {
							var checked = !!selMap[t.tag];
							var tagSw = makeSwitchBtn({
								checked: checked,
								onLabel: 'Выбран',
								offLabel: 'Выбрать',
								onChange: function(next) {
									if (next) selMap[t.tag] = true;
									else delete selMap[t.tag];
									state.trubaInspectorSelectedTags = selMap;
									if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
								}
							});
							return E('tr', {
								'class': checked ? 'sm-proxy-row expanded' : 'sm-proxy-row',
								'click': function() {
									var next = !selMap[t.tag];
									if (next) selMap[t.tag] = true;
									else delete selMap[t.tag];
									state.trubaInspectorSelectedTags = selMap;
									if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
								}
							}, [
								E('td', { 'data-label': 'Выбор' }, tagSw),
								E('td', { 'class': 'obs-mono h', 'data-label': 'Категория / Тег в .dat' }, String(t.tag)),
								E('td', { 'class': 'num obs-mono', 'data-label': 'Записей' }, String(t.count != null ? t.count : 0))
							]);
						}))
					])
				]),
				E('div', { 'class': 'obs-px-editor' }, [
					E('div', { 'class': 'obs-px-form-row' }, [
						rsNameIn,
						bindSecSel,
						createGeoRulesetBtn
					])
				])
			]);
		}

		inspectorEl = E('div', { 'class': 'obs-panel' }, [
			E('div', { 'class': 'obs-panel-head' }, [
				E('span', { 'class': 'obs-label' }, 'Инспектор категорий .dat: ' + (state.trubaInspectingAssetName || state.trubaInspectingPath)),
				E('div', { 'class': 'right' }, [
					E('button', {
						'type': 'button',
						'class': 'obs-chip',
						'click': function() {
							state.trubaInspectingPath = null;
							state.trubaInspectorData = null;
							if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
						}
					}, [icons.svg('close', { class: 'obs-inline-icon' }), 'Закрыть'])
				])
			]),
			inspBody
		]);
	}

	return E('div', { 'class': 'obs-panel' }, utils.notNull([
		E('div', { 'class': 'obs-panel-head' }, [
			E('span', { 'class': 'obs-label' }, 'Свои базы GeoIP / GeoSite (.dat → выборочная компиляция в .srs)'),
			E('span', { 'class': 'obs-pill dim' }, String(geoAssets.length)),
			E('div', { 'class': 'right' }, [
				E('span', { 'class': 'obs-pill ok' }, 'Protobuf → .srs')
			])
		]),
		E('div', { 'class': 'obs-px-editor' }, [
			E('div', { 'class': 'obs-px-field-hint' },
				'Sing-box 1.12+ не загружает тяжёлые .dat базы целиком в ОЗУ. Выберите только нужные категории через Protobuf-инспектор и скомпилируйте компактный .srs.'),
			E('div', { 'class': 'obs-px-upload-grid' }, [
				E('div', { 'class': 'obs-px-field' }, [
					E('label', { 'class': 'obs-px-field-label', 'for': 'sm-truba-geo-file' }, [icons.svg('upload', { size: 14 }), 'Файл Geo-базы или набора правил']),
					fileDropzone
				]),
				E('div', { 'class': 'obs-px-field' }, [
					E('label', { 'class': 'obs-px-field-label', 'for': 'sm-truba-geo-upload-kind' }, 'Тип содержимого'),
					kindSel
				]),
				E('div', { 'class': 'obs-px-field' }, [
					E('label', { 'class': 'obs-px-field-label', 'for': 'sm-truba-geo-upload-storage' }, 'Хранилище'),
					storageSel
				])
			]),
			E('div', { 'class': 'obs-px-editor-foot' }, [uploadBtn]),
			E('div', { 'class': 'obs-px-form-grid' }, [
				E('div', { 'class': 'obs-px-field' }, [
					E('label', { 'class': 'obs-px-field-label', 'for': 'sm-truba-geo-url-name' }, 'Имя удалённой Geo-базы'),
					urlNameIn
				]),
				E('div', { 'class': 'obs-px-field' }, [
					E('label', { 'class': 'obs-px-field-label', 'for': 'sm-truba-geo-url' }, 'URL файла .dat'),
					urlIn
				])
			]),
			E('div', { 'class': 'obs-px-editor-foot' }, [addUrlAssetBtn])
		]),
		E('div', { 'class': 'obs-px-table-wrap' }, [
			E('table', { 'class': 'obs-tbl sm-table sm-table-responsive-cards' }, [
				E('thead', {}, E('tr', {}, [
					E('th', {}, 'Название Geo-базы'),
					E('th', {}, 'Тип'),
					E('th', {}, 'Путь / URL'),
					E('th', {}, 'Источник'),
					E('th', {}, 'Действия')
				])),
				E('tbody', {}, assetRows)
			])
		]),
		inspectorEl ? E('div', { 'class': 'obs-panel-body' }, [inspectorEl]) : null
	]));
}

function buildCustomRulesetsPanelEl(ctx, helpers) {
	var h = helpers || {};
	var state = ctx.state || {};
	var cfg = state.trubaConfig || {};
	var customRulesets = Array.isArray(cfg.custom_rulesets) ? cfg.custom_rulesets : [];

	var nameIn = E('input', {
		'type': 'text',
		'class': 'obs-inp',
		'style': 'flex:1 1 160px;',
		'placeholder': 'Название списка',
		'value': state.trubaNewCrName || ''
	});
	nameIn.addEventListener('input', function() { state.trubaNewCrName = nameIn.value; });

	var typeSel = E('select', { 'class': 'obs-inp' }, [
		E('option', { 'value': 'remote_srs', 'selected': (state.trubaNewCrType || 'remote_srs') === 'remote_srs' ? 'selected' : null }, 'Удалённый .srs по URL (remote_srs)'),
		E('option', { 'value': 'local_srs', 'selected': state.trubaNewCrType === 'local_srs' ? 'selected' : null }, 'Локальный .srs файл (local_srs)'),
		E('option', { 'value': 'remote_list', 'selected': state.trubaNewCrType === 'remote_list' ? 'selected' : null }, 'Удалённый текстовый .txt/.lst по URL (remote_list)'),
		E('option', { 'value': 'local_list', 'selected': state.trubaNewCrType === 'local_list' ? 'selected' : null }, 'Локальный текстовый .txt/.lst или .json (local_list)')
	]);
	typeSel.addEventListener('change', function() { state.trubaNewCrType = typeSel.value; });

	var pathOrUrlIn = E('input', {
		'type': 'text',
		'class': 'obs-inp obs-mono',
		'style': 'flex:2 1 240px;',
		'placeholder': 'URL (https://.../list.srs) или путь (/etc/truba_proxy/geo/custom.txt)',
		'value': state.trubaNewCrPath || ''
	});
	pathOrUrlIn.addEventListener('input', function() { state.trubaNewCrPath = pathOrUrlIn.value; });

	var addCrBtn = E('button', {
		'type': 'button',
		'class': 'obs-btn',
		'click': function() {
			var nm = String(state.trubaNewCrName || '').trim();
			var tp = state.trubaNewCrType || 'remote_srs';
			var pu = String(state.trubaNewCrPath || '').trim();
			if (!nm || !pu) {
				ui.addNotification(null, E('p', 'Укажите название и URL/путь пользовательского списка'), 'warning');
				return;
			}
			var isRemote = (tp === 'remote_srs' || tp === 'remote_list');
			addCrBtn.disabled = true;
			truba_api.saveCustomRuleset({
				name: nm,
				enabled: '1',
				type: tp,
				url: isRemote ? pu : '',
				local_path: isRemote ? '' : pu,
				format: 'auto'
			}).then(function(res) {
				addCrBtn.disabled = false;
				if (!res || res.ok !== true) {
					ui.addNotification(null, E('p', 'Ошибка сохранения списка: ' + ((res && (res.error || res.message)) || 'некорректный ответ')), 'danger');
					return;
				}
				ui.addNotification(null, E('p', 'Пользовательский список «' + nm + '» добавлен'), 'info');
				state.trubaNewCrName = '';
				state.trubaNewCrPath = '';
				if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
			}).catch(function(err) {
				addCrBtn.disabled = false;
				ui.addNotification(null, E('p', 'Ошибка RPC saveCustomRuleset: ' + (err ? err.message : '')), 'danger');
			});
		}
	}, [icons.svg('plus', { class: 'obs-inline-icon' }), 'Добавить свой список']);

	var rows = [];
	if (!customRulesets.length) {
		rows.push(E('tr', {}, E('td', { 'colspan': '5' }, E('div', { 'class': 'obs-px-empty' },
			'Нет пользовательских списков правил. Добавьте внешний .srs / .txt список выше или экспортируйте категории из geoip.dat / geosite.dat.'))));
	} else {
		customRulesets.forEach(function(cr) {
			var cid = cr.id || cr['.name'] || '';
			var tags = toArray(cr.geo_tags);
			var detail = cr.type === 'geo_dat'
				? ('База: ' + (cr.geo_asset_ref || cr.local_path || '—') + ' · Теги: ' + tags.join(', '))
				: (cr.url || cr.local_path || '—');

			function doDeleteCr() {
				truba_api.deleteCustomRuleset(cid).then(function(res) {
					if (!res || res.ok !== true) {
						ui.addNotification(null, E('p', 'Ошибка удаления списка: ' + ((res && (res.error || res.message)) || 'некорректный ответ')), 'danger');
						return;
					}
					ui.addNotification(null, E('p', 'Пользовательский список удалён'), 'info');
					if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
				}).catch(function(err) {
					ui.addNotification(null, E('p', 'Ошибка RPC deleteCustomRuleset: ' + (err ? err.message : '')), 'danger');
				});
			}

			var delBtn = ctx.renderConfirmBtn ? ctx.renderConfirmBtn({
				key: 'del_cr_' + cid,
				label: 'Удалить',
				promptText: 'Удалить?',
				btnClass: 'obs-chip danger',
				onConfirm: doDeleteCr
			}) : E('button', {
				'type': 'button',
				'class': 'obs-chip danger',
				'click': doDeleteCr
			}, [icons.svg('trash', { size: 13, class: 'obs-inline-icon' }), 'Удалить']);

			rows.push(E('tr', { 'class': cr.enabled === '0' ? 'obs-rule-off' : '' }, [
				E('td', { 'class': 'h', 'data-label': 'Название набора' }, E('strong', {}, cr.name || cid)),
				E('td', { 'data-label': 'Тип' }, E('span', { 'class': 'obs-pill ' + (cr.type === 'geo_dat' ? 'violet' : 'info') }, String(cr.type || 'srs'))),
				E('td', { 'class': 'obs-mono', 'data-label': 'Источник / Теги' }, detail),
				E('td', { 'data-label': 'Статус' }, E('span', { 'class': 'obs-pill ' + (cr.enabled === '0' ? 'dim' : 'ok') }, cr.enabled === '0' ? 'Выкл' : 'Активен')),
				E('td', { 'data-label': 'Действие' }, delBtn)
			]));
		});
	}

	return E('div', { 'class': 'obs-panel' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('span', { 'class': 'obs-label' }, 'Пользовательские наборы правил (Custom Rule-Sets: .srs / .txt / .dat теги)'),
			E('span', { 'class': 'obs-pill dim' }, String(customRulesets.length))
		]),
		E('div', { 'class': 'obs-px-toolbar' }, [
			nameIn,
			typeSel,
			pathOrUrlIn,
			addCrBtn
		]),
		E('div', { 'class': 'obs-px-table-wrap' }, [
			E('table', { 'class': 'obs-tbl sm-table sm-table-responsive-cards' }, [
				E('thead', {}, E('tr', {}, [
					E('th', {}, 'Название набора'),
					E('th', {}, 'Тип'),
					E('th', {}, 'Источник / Выбранные теги .dat'),
					E('th', {}, 'Статус'),
					E('th', {}, 'Действие')
				])),
				E('tbody', {}, rows)
			])
		])
	]);
}

function buildProxyGeoPanel(ctx, helpers) {
	var h = helpers || {};
	var state = ctx.state || {};

	if (!state.trubaConfig && !state.trubaConfigLoading && typeof h.fetchTrubaConfig === 'function')
		h.fetchTrubaConfig(false);
	if (!state.trubaCatalog && !state.trubaCatalogLoading && typeof h.fetchTrubaCatalog === 'function')
		h.fetchTrubaCatalog(false);

	var container = E('div', {
		'id': 'sm-proxy-geo-panel',
		'style': 'display:flex;flex-direction:column;gap:12px;'
	});
	container.appendChild(buildCatalogBrowserEl(ctx, h));
	container.appendChild(buildGeoAssetsAndInspectorEl(ctx, h));
	container.appendChild(buildCustomRulesetsPanelEl(ctx, h));
	return container;
}

return baseclass.extend({
	buildProxyGeoPanel: buildProxyGeoPanel
});
