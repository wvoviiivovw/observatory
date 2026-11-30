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

function obsTintPill(text, tone, title) {
	var style = '';
	if (tone === 'violet') style = 'background:var(--sm-violet-bg);color:var(--obs-magenta);';
	else if (tone === 'info') style = 'background:var(--sm-info-bg);color:var(--obs-cyan);';
	var cls = 'obs-pill ' + (tone === 'ok' || tone === 'warn' || tone === 'crit' ? tone : 'dim');
	var attrs = { 'class': cls };
	if (style) attrs.style = style;
	if (title) attrs.title = title;
	return E('span', attrs, text);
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
		'class': 'obs-inp',
		'style': 'font-size:12px;',
		'title': 'Секция маршрутизации, куда добавлять пресеты в 1 клик'
	}, sections.map(function(s) {
		var sid = s.id || s['.name'];
		return E('option', {
			'value': sid,
			'selected': sid === targetSecId ? 'selected' : null
		}, 'В секцию: ' + (s.name || sid));
	}).concat([
		E('option', { 'value': '__new__', 'selected': targetSecId === '__new__' ? 'selected' : null }, '+ Создать новую секцию')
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
				if (res && res.ok === false) {
					ui.addNotification(null, E('p', 'Ошибка создания секции: ' + (res.error || '')), 'danger');
					return;
				}
				ui.addNotification(null, E('p', 'Создана секция «' + newSec.name + '» со списком ' + item.id), 'info');
				if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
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
			if (res && res.ok === false) {
				ui.addNotification(null, E('p', 'Ошибка обновления секции: ' + (res.error || '')), 'danger');
				return;
			}
			ui.addNotification(null, E('p', (exists ? 'Удалён список ' : 'Добавлен список ') + item.id + ' в секцию «' + (found.name || dest) + '»'), 'info');
			if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
		});
	}

	var gridStyle = 'display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:10px;padding:14px;max-height:460px;overflow-y:auto;';
	var cardStyle = 'border:1px solid var(--obs-line2);border-radius:var(--obs-r);background:var(--obs-bg2);padding:10px 12px;display:flex;flex-direction:column;gap:6px;';

	var cards = filtered.map(function(it) {
		var usedIn = [];
		sections.forEach(function(s) {
			if (toArray(s.rulesets).indexOf(it.id) >= 0)
				usedIn.push(s.name || s.id || s['.name']);
		});
		var actTone = it.default_action === 'direct' ? 'ok' : (it.default_action === 'reject' ? 'crit' : 'violet');
		var sugPorts = Array.isArray(it.suggested_ports) ? it.suggested_ports : [];

		return E('div', { 'style': cardStyle }, utils.notNull([
			E('div', { 'style': 'display:flex;justify-content:space-between;align-items:flex-start;gap:6px;' }, [
				E('strong', { 'style': 'font-size:12.5px;color:var(--obs-text);' }, it.title || it.id),
				obsTintPill(it.id, 'info')
			]),
			E('div', { 'style': 'font-size:11.5px;color:var(--obs-text2);line-height:1.35;' }, it.desc || ''),
			E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:4px;margin-top:2px;' }, utils.notNull([
				obsTintPill(CATEGORY_LABELS[it.category] || it.category || 'srs', 'dim'),
				obsTintPill('Default: ' + (it.default_action || 'route'), actTone),
				sugPorts.length ? obsTintPill('UDP: ' + sugPorts.join(','), 'violet') : null
			])),
			usedIn.length ? E('div', { 'style': 'font-size:11px;color:var(--obs-cyan);' }, 'Активен в: ' + usedIn.join(', ')) : null,
			E('div', { 'style': 'display:flex;justify-content:flex-end;margin-top:auto;padding-top:4px;' }, [
				E('button', {
					'type': 'button',
					'class': 'obs-chip',
					'click': function() { quickAssignPreset(it); }
				}, [icons.svg('plus', { class: 'obs-inline-icon' }), 'В выбранную секцию'])
			])
		]));
	});

	return E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:14px;' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('div', { 'style': 'display:flex;align-items:center;gap:8px;' }, [
				E('span', { 'class': 'obs-label' }, 'Каталог готовых списков правил (Forkozz Community Rule-Sets, .srs)'),
				E('span', { 'class': 'obs-pill dim' }, filtered.length + ' / ' + items.length)
			]),
			E('div', { 'class': 'right' }, [targetSel])
		]),
		E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid var(--obs-line);background:var(--obs-bg2);' }, [
			E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:4px;' }, catBtns),
			searchIn
		]),
		cards.length
			? E('div', { 'style': gridStyle }, cards)
			: E('div', { 'class': 'obs-panel-body', 'style': 'color:var(--obs-text3);font-size:12px;' }, 'Нет пресетов по выбранному фильтру.')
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

	var storageSel = E('select', { 'class': 'obs-inp' }, [
		E('option', { 'value': 'tmp', 'selected': storageVal === 'tmp' ? 'selected' : null }, 'RAM tmpfs (/tmp/truba_proxy/geo — защита NAND Flash)'),
		E('option', { 'value': 'flash', 'selected': storageVal === 'flash' ? 'selected' : null }, 'Flash память (/etc/truba_proxy/geo — персистентно)')
	]);
	storageSel.addEventListener('change', function() { state.trubaGeoUploadStorage = storageSel.value; });

	var kindSel = E('select', { 'class': 'obs-inp' }, [
		E('option', { 'value': 'auto', 'selected': kindVal === 'auto' ? 'selected' : null }, 'Авто (geosite / geoip)'),
		E('option', { 'value': 'geosite', 'selected': kindVal === 'geosite' ? 'selected' : null }, 'GeoSite (домены / категории)'),
		E('option', { 'value': 'geoip', 'selected': kindVal === 'geoip' ? 'selected' : null }, 'GeoIP (IP / CIDR подсети)')
	]);
	kindSel.addEventListener('change', function() { state.trubaGeoUploadKind = kindSel.value; });

	var fileInput = E('input', {
		'type': 'file',
		'accept': '.dat,.srs,.json,.txt,.lst',
		'class': 'obs-inp',
		'style': 'flex:1 1 220px;'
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
			var f = fileInput.files && fileInput.files[0];
			if (!f) {
				ui.addNotification(null, E('p', 'Выберите файл geoip.dat / geosite.dat / .srs / .txt на компьютере'), 'warning');
				return;
			}
			state.trubaGeoUploading = true;
			if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			truba_api.uploadGeoFile(f, state.trubaGeoUploadKind || 'auto', state.trubaGeoUploadStorage || 'tmp').then(function(res) {
				state.trubaGeoUploading = false;
				var uploadedPath = res.path || ('/tmp/truba_proxy/geo/' + f.name);
				var detectedKind = (res.inspect && res.inspect.kind) || (f.name.toLowerCase().indexOf('geoip') >= 0 ? 'geoip' : 'geosite');
				ui.addNotification(null, E('p', 'Файл «' + f.name + '» загружен (' + utils.fmtBytes(res.size || f.size) + ')'), 'info');
				return truba_api.saveGeoAsset({
					name: f.name,
					kind: detectedKind,
					source_type: 'upload',
					local_path: uploadedPath
				}).then(function(saved) {
					var aid = (saved && saved.id) || '';
					if (res.inspect && res.inspect.ok) {
						openInspectorForPath(uploadedPath, detectedKind, aid, f.name, res.inspect);
					}
					if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
				});
			}).catch(function(err) {
				state.trubaGeoUploading = false;
				ui.addNotification(null, E('p', 'Ошибка загрузки Geo-файла: ' + (err ? err.message : '')), 'danger');
				if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
			});
		}
	}, state.trubaGeoUploading
		? [icons.svg('spinner', { class: 'obs-inline-icon obs-icon-spin' }), 'Загрузка...']
		: [icons.svg('plus', { class: 'obs-inline-icon' }), 'Загрузить файл в роутер']);

	// Remote URL Geo Asset Downloader
	var urlNameIn = E('input', {
		'type': 'text',
		'class': 'obs-inp',
		'style': 'flex:1 1 160px;',
		'placeholder': 'Имя (напр. RunetFreedom GeoSite)',
		'value': state.trubaGeoUrlName || ''
	});
	urlNameIn.addEventListener('input', function() { state.trubaGeoUrlName = urlNameIn.value; });

	var urlIn = E('input', {
		'type': 'url',
		'class': 'obs-inp obs-mono',
		'style': 'flex:2 1 260px;',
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
				return;
			}
			var k = (state.trubaGeoUploadKind && state.trubaGeoUploadKind !== 'auto')
				? state.trubaGeoUploadKind
				: (u.toLowerCase().indexOf('geoip') >= 0 ? 'geoip' : 'geosite');
			var dir = (state.trubaGeoUploadStorage === 'flash') ? '/etc/truba_proxy/geo/' : '/tmp/truba_proxy/geo/';
			var fname = nm.toLowerCase().replace(/[^a-z0-9._-]+/g, '_') + '.dat';
			truba_api.saveGeoAsset({
				name: nm,
				kind: k,
				source_type: 'url',
				url: u,
				local_path: dir + fname,
				update_interval_h: '24'
			}).then(function(res) {
				if (res && res.ok === false) {
					ui.addNotification(null, E('p', 'Ошибка: ' + (res.error || '')), 'danger');
					return;
				}
				ui.addNotification(null, E('p', 'Geo-база «' + nm + '» добавлена'), 'info');
				state.trubaGeoUrlName = '';
				state.trubaGeoUrlVal = '';
				if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
			});
		}
	}, 'Добавить по URL');

	// Registered Geo Assets Table
	var assetRows = [];
	if (!geoAssets.length) {
		assetRows.push(E('tr', {}, E('td', { 'colspan': '5', 'style': 'padding:16px;text-align:center;color:var(--obs-text3);' },
			'Нет загруженных баз geoip.dat / geosite.dat. Загрузите файл выше или добавьте по URL, чтобы выбрать нужные категории через встроенный Protobuf-инспектор.')));
	} else {
		geoAssets.forEach(function(ga) {
			var gid = ga.id || ga['.name'] || '';
			var lpath = ga.local_path || '';
			var gkind = ga.kind || 'geosite';
			assetRows.push(E('tr', {}, [
				E('td', {}, E('strong', { 'style': 'color:var(--obs-text);' }, ga.name || gid)),
				E('td', {}, obsTintPill(gkind.toUpperCase(), gkind === 'geoip' ? 'info' : 'violet')),
				E('td', { 'class': 'obs-mono', 'style': 'font-size:11px;word-break:break-all;' }, lpath || ga.url || '—'),
				E('td', {}, obsTintPill(ga.source_type === 'url' ? 'URL' : 'Локальный файл', 'dim')),
				E('td', { 'style': 'white-space:nowrap;' }, [
					E('button', {
						'type': 'button',
						'class': 'obs-btn',
						'style': 'margin-right:6px;padding:3px 10px;font-size:11.5px;',
						'click': function() { openInspectorForPath(lpath, gkind, gid, ga.name || gid, null); }
					}, [icons.svg('search', { class: 'obs-inline-icon' }), 'Инспектор категорий (.dat)']),
					E('button', {
						'type': 'button',
						'class': 'obs-chip danger',
						'click': function() {
							truba_api.deleteGeoAsset(gid).then(function() {
								ui.addNotification(null, E('p', 'Geo-база удалена'), 'info');
								if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
							});
						}
					}, 'Удалить')
				])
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
				E('div', { 'class': 'obs-alert crit' }, [
					E('span', { 'class': 'sev' }, 'ERROR'),
					E('div', {}, 'Не удалось прочитать категории .dat: ' + ((inspData && inspData.error) || 'файл ещё не скачан или повреждён'))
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
				'type': 'search',
				'class': 'obs-inp',
				'style': 'width:240px;',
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
				'disabled': selectedTags.length === 0 ? 'disabled' : null,
				'click': function() {
					if (!selectedTags.length) return;
					var rName = String(state.trubaInspectorRulesetName || ('Geo ' + selectedTags.slice(0, 3).join(','))).trim();
					truba_api.saveCustomRuleset({
						name: rName,
						enabled: '1',
						type: 'geo_dat',
						geo_asset_ref: state.trubaInspectingAssetId || state.trubaInspectingPath,
						local_path: state.trubaInspectingPath,
						geo_tags: selectedTags
					}).then(function(res) {
						if (res && res.ok === false) {
							ui.addNotification(null, E('p', 'Ошибка создания набора geo_dat: ' + (res.error || '')), 'danger');
							return;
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
								truba_api.saveSection(Object.assign({}, targetSec, {
									id: targetSec.id || targetSec['.name'],
									custom_rulesets: crs
								}));
							}
						}
						if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
					});
				}
			}, [icons.svg('check', { class: 'obs-inline-icon' }), 'Создать набор .srs из выбранных тегов (' + selectedTags.length + ')']);

			inspBody = E('div', { 'class': 'obs-panel-body', 'style': 'display:flex;flex-direction:column;gap:10px;' }, [
				E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' }, [
						obsTintPill('Тип: ' + String(inspData.kind || 'dat').toUpperCase(), 'violet'),
						obsTintPill('Всего категорий: ' + (inspData.tag_count != null ? inspData.tag_count : allTags.length), 'info'),
						inspData.file_size ? obsTintPill('Размер .dat: ' + utils.fmtBytes(inspData.file_size), 'dim') : null
					]),
					tagSearchIn
				]),
				E('div', { 'style': 'max-height:280px;overflow-y:auto;border:1px solid var(--obs-line);border-radius:6px;' }, [
					E('table', { 'class': 'obs-tbl' }, [
						E('thead', {}, E('tr', {}, [
							E('th', { 'style': 'width:40px;' }, 'Выбор'),
							E('th', {}, 'Категория / Тег в .dat'),
							E('th', { 'class': 'num' }, 'Записей (доменов / подсетей)')
						])),
						E('tbody', {}, filteredTags.slice(0, 250).map(function(t) {
							var checked = !!selMap[t.tag];
							var chk = E('input', {
								'type': 'checkbox',
								'checked': checked ? 'checked' : null
							});
							chk.addEventListener('change', function() {
								if (chk.checked) selMap[t.tag] = true;
								else delete selMap[t.tag];
								state.trubaInspectorSelectedTags = selMap;
								if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
							});
							return E('tr', {
								'style': 'cursor:pointer;' + (checked ? 'background:var(--sm-accent-subtle);' : ''),
								'click': function(ev) {
									if (ev.target === chk) return;
									chk.checked = !chk.checked;
									if (chk.checked) selMap[t.tag] = true;
									else delete selMap[t.tag];
									state.trubaInspectorSelectedTags = selMap;
									if (typeof h.renderSubTabPanel === 'function') h.renderSubTabPanel();
								}
							}, [
								E('td', {}, chk),
								E('td', { 'class': 'obs-mono', 'style': 'font-weight:600;' }, String(t.tag)),
								E('td', { 'class': 'num obs-mono' }, String(t.count != null ? t.count : 0))
							]);
						}))
					])
				]),
				E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding-top:6px;border-top:1px solid var(--obs-line);' }, [
					rsNameIn,
					bindSecSel,
					createGeoRulesetBtn
				])
			]);
		}

		inspectorEl = E('div', { 'class': 'obs-panel', 'style': 'margin-top:12px;border:1px solid var(--obs-cyan);' }, [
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

	return E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:14px;' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('div', { 'style': 'display:flex;align-items:center;gap:8px;' }, [
				E('span', { 'class': 'obs-label' }, 'Свои базы GeoIP / GeoSite (.dat → выборочная компиляция в .srs)'),
				E('span', { 'class': 'obs-pill dim' }, String(geoAssets.length))
			]),
			E('div', { 'class': 'right' }, [
				obsTintPill('Zero-dependency Protobuf → .srs', 'ok')
			])
		]),
		E('div', { 'class': 'obs-panel-body', 'style': 'display:flex;flex-direction:column;gap:12px;' }, utils.notNull([
			E('div', { 'style': 'font-size:12px;color:var(--obs-text2);' },
				'Sing-box 1.12+ не загружает целиком тяжёлые 15 МБ файлы geoip.dat / geosite.dat в ОЗУ. Загрузите свой .dat файл ниже, выберите только нужные теги через Инспектор, и оркестратор автоматически скомпилирует их в компактный бинарный .srs!'),
			E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;' }, [
				fileInput,
				kindSel,
				storageSel,
				uploadBtn
			]),
			E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding-top:8px;border-top:1px dashed var(--obs-line2);' }, [
				urlNameIn,
				urlIn,
				addUrlAssetBtn
			]),
			E('div', { 'style': 'overflow-x:auto;' }, [
				E('table', { 'class': 'obs-tbl' }, [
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
			inspectorEl
		]))
	]);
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
			truba_api.saveCustomRuleset({
				name: nm,
				enabled: '1',
				type: tp,
				url: isRemote ? pu : '',
				local_path: isRemote ? '' : pu,
				format: 'auto'
			}).then(function(res) {
				if (res && res.ok === false) {
					ui.addNotification(null, E('p', 'Ошибка сохранения списка: ' + (res.error || '')), 'danger');
					return;
				}
				ui.addNotification(null, E('p', 'Пользовательский список «' + nm + '» добавлен'), 'info');
				state.trubaNewCrName = '';
				state.trubaNewCrPath = '';
				if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
			});
		}
	}, [icons.svg('plus', { class: 'obs-inline-icon' }), 'Добавить свой список']);

	var rows = [];
	if (!customRulesets.length) {
		rows.push(E('tr', {}, E('td', { 'colspan': '5', 'style': 'padding:16px;text-align:center;color:var(--obs-text3);' },
			'Нет пользовательских списков правил. Добавьте внешний .srs / .txt список выше или экспортируйте категории из geoip.dat / geosite.dat.')));
	} else {
		customRulesets.forEach(function(cr) {
			var cid = cr.id || cr['.name'] || '';
			var tags = toArray(cr.geo_tags);
			var detail = cr.type === 'geo_dat'
				? ('База: ' + (cr.geo_asset_ref || cr.local_path || '—') + ' · Теги: ' + tags.join(', '))
				: (cr.url || cr.local_path || '—');
			rows.push(E('tr', {}, [
				E('td', {}, E('strong', { 'style': 'color:var(--obs-text);' }, cr.name || cid)),
				E('td', {}, obsTintPill(String(cr.type || 'srs'), cr.type === 'geo_dat' ? 'violet' : 'info')),
				E('td', { 'class': 'obs-mono', 'style': 'font-size:11px;word-break:break-all;' }, detail),
				E('td', {}, obsTintPill(cr.enabled === '0' ? 'Выкл' : 'Активен', cr.enabled === '0' ? 'dim' : 'ok')),
				E('td', {}, E('button', {
					'type': 'button',
					'class': 'obs-chip danger',
					'click': function() {
						truba_api.deleteCustomRuleset(cid).then(function() {
							ui.addNotification(null, E('p', 'Пользовательский список удалён'), 'info');
							if (typeof h.fetchTrubaConfig === 'function') h.fetchTrubaConfig(true);
						});
					}
				}, 'Удалить'))
			]));
		});
	}

	return E('div', { 'class': 'obs-panel', 'style': 'margin-bottom:14px;' }, [
		E('div', { 'class': 'obs-panel-head' }, [
			E('div', { 'style': 'display:flex;align-items:center;gap:8px;' }, [
				E('span', { 'class': 'obs-label' }, 'Пользовательские наборы правил (Custom Rule-Sets: .srs / .txt / .dat теги)'),
				E('span', { 'class': 'obs-pill dim' }, String(customRulesets.length))
			])
		]),
		E('div', { 'class': 'obs-panel-body', 'style': 'display:flex;flex-direction:column;gap:10px;' }, [
			E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;' }, [
				nameIn,
				typeSel,
				pathOrUrlIn,
				addCrBtn
			]),
			E('div', { 'style': 'overflow-x:auto;' }, [
				E('table', { 'class': 'obs-tbl' }, [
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

	var container = E('div', { 'id': 'sm-proxy-geo-panel' });
	container.appendChild(buildCatalogBrowserEl(ctx, h));
	container.appendChild(buildGeoAssetsAndInspectorEl(ctx, h));
	container.appendChild(buildCustomRulesetsPanelEl(ctx, h));
	return container;
}

return baseclass.extend({
	buildProxyGeoPanel: buildProxyGeoPanel
});
