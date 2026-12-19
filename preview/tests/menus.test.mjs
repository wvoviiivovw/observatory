import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

async function simulator(t, tab, fallback = false, { viewport = { width: 390, height: 850 }, hostCss, preset, luciArrayChildren, storage, theme = 'bootstrap-light' } = {}) {
	const page = await browser.newPage({ viewport });
	page.setDefaultTimeout(5000);
	const errors = [];
	page.on('pageerror', err => errors.push(err.message));
	t.after(async () => {
		await page.close();
		assert.deepEqual(errors, []);
	});
	// Serve the working tree in-process. No router or external requests.
	await page.route('**/*', async route => {
		const { pathname } = new URL(route.request().url());
		if (pathname !== '/preview/index.html' && !pathname.startsWith('/luci-app-observatory/htdocs/'))
			return route.abort();
		const path = fileURLToPath(new URL('../..' + pathname, import.meta.url));
		if (pathname === '/preview/index.html' && (hostCss || luciArrayChildren)) {
			let html = await readFile(path, 'utf8');
			if (hostCss) html = html.replace('</head>', () => '<style>' + hostCss + '</style></head>');
			// LuCI stringifies non-node items in child arrays, including null.
			if (luciArrayChildren) html = html.replace('child.forEach(append);',
				'child.forEach(function(item) { append(item instanceof Node ? item : String(item)); });');
			return route.fulfill({ body: html, contentType: 'text/html; charset=utf-8' });
		}
		if (pathname.endsWith('/view/observatory/overview.js')) {
			const source = await readFile(path, 'utf8');
			return route.fulfill({ body: source.replace(/ctx\.renderTab\s*=\s*renderTab;/, 'window.testRenderTab = ctx.renderTab = renderTab;') });
		}
		return route.fulfill({ path });
	});
	if (fallback) await page.addInitScript(() => {
		delete HTMLElement.prototype.showPopover;
		delete HTMLElement.prototype.hidePopover;
		delete HTMLElement.prototype.popover;
		delete HTMLDialogElement.prototype.showModal;
	});
	if (preset) await page.addInitScript(value => localStorage.setItem('sm_dash_preset_v1', value), preset);
	if (storage) await page.addInitScript(entries => {
		Object.entries(entries).forEach(([key, value]) => localStorage.setItem(key, value));
	}, storage);
	await page.goto('http://localhost/preview/index.html?' + new URLSearchParams({ tab, theme }));
	await page.locator('.sm-wrap').waitFor();
	return page;
}

test('LuCI theme reset preserves the Observatory layout and controls', async t => {
	// Bootstrap's unlayered reset applies even when Observatory loads after the theme.
	const hostCss = process.env.OBS_TEST_THEME_CSS
		? await readFile(process.env.OBS_TEST_THEME_CSS, 'utf8')
		: '*, *::before, *::after { margin: 0; padding: 0; border: 0; box-sizing: border-box; }';
	const page = await simulator(t, 'dashboard', false, { viewport: { width: 1280, height: 850 }, hostCss, preset: 'noc' });
	await page.locator('#sm-native-styles').evaluate(link => {
		if (link.sheet) return;
		return new Promise((resolve, reject) => {
			link.addEventListener('load', resolve, { once: true });
			link.addEventListener('error', reject, { once: true });
		});
	});

	async function style(selector, property) {
		const element = page.locator(selector).first();
		await element.waitFor();
		return element.evaluate((el, prop) => parseFloat(getComputedStyle(el)[prop]), property);
	}

	assert.ok(await style('.obs-kpi', 'paddingLeft') >= 8, 'dashboard cards have inner spacing');
	assert.ok(await style('.obs-kpi', 'borderLeftWidth') >= 1, 'dashboard cards have a border');
	assert.ok(await style('.obs-tab-count', 'marginLeft') >= 4, 'tab labels and counts are separated');
	await page.getByRole('tab', { name: 'Proxy', exact: true }).click();
	await page.getByRole('tab', { name: 'Параметры ядра', exact: true }).click();
	assert.ok(await style('.sm-engine-card', 'paddingLeft') >= 8, 'engine cards have inner spacing');
	assert.ok(await style('.sm-engine-card', 'borderLeftWidth') >= 1, 'engine cards have a border');
	assert.ok(await style('.sm-engine-card button.xui-btn', 'paddingLeft') >= 8, 'engine action buttons have inner spacing');
	assert.ok(await page.locator('.sm-engine-badges').evaluateAll(rows =>
		rows.every(row => row.scrollWidth <= row.clientWidth + 1)), 'engine source labels fit the card');
});

async function open(page, trigger) {
	await trigger.scrollIntoViewIfNeeded();
	await trigger.press('Enter');
	const panel = page.locator('.obs-floating-panel');
	await panel.waitFor();
	assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
	assert.equal(await trigger.getAttribute('aria-controls'), await panel.getAttribute('id'));
	assert.ok(await panel.evaluate(el => el.contains(document.activeElement)));
	await fits(panel);
	return panel;
}

async function fits(panel) {
	const result = await panel.evaluate(el => {
		const { top, left, right, bottom } = el.getBoundingClientRect();
		return { top, left, right: innerWidth - right, bottom: innerHeight - bottom,
			overflow: el.scrollWidth - el.clientWidth };
	});
	assert.ok(Math.min(result.top, result.left, result.right, result.bottom) >= 0 &&
		result.overflow <= 1, JSON.stringify(result));
}

async function escape(page, trigger) {
	await page.keyboard.press('Escape');
	assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
	assert.ok(await trigger.evaluate(el => el === document.activeElement));
	assert.equal(await page.locator('.obs-floating-panel').count(), 0);
}

test('network overview keeps a single WAN chart and the full NOC view is selectable', async t => {
	const page = await simulator(t, 'dashboard', false, { viewport: { width: 320, height: 850 } });
	const overview = page.locator('.obs-network-overview');
	await overview.waitFor();
	assert.deepEqual(await overview.locator('.sm-dash-sec').evaluateAll(nodes => nodes.map(node => node.dataset.secId)),
		['status', 'charts', 'uplinkTable', 'triage']);
	assert.equal(await overview.locator('canvas').count(), 1);
	const uplinks = page.getByRole('table', { name: 'Аплинки и VPN' });
	await uplinks.getByRole('row', { name: /eth1.*ICMP фильтруется/ }).waitFor();
	assert.ok(await overview.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	const range = page.locator('#obs-network-range-slot');
	const receive = page.locator('[data-network-rate="rx"]');
	await page.waitForFunction(() => document.querySelector('[data-network-rate="rx"]')?.textContent.includes('bit/s'));
	await range.getByRole('button', { name: '1ч', exact: true }).click();
	assert.equal(await range.getByRole('button', { name: '1ч', exact: true }).getAttribute('aria-pressed'), 'true');
	assert.equal(await receive.count(), 0);
	await range.getByRole('button', { name: 'live' }).click();
	await receive.waitFor();
	const view = page.locator('#sm-dash-preset-btn');
	let panel = await open(page, view);
	await panel.getByRole('button', { name: 'NOC / Всё сразу', exact: true }).click();
	await page.locator('.obs-kpi').first().waitFor();
	assert.equal(await page.locator('.obs-nav-strip > #obs-range-chips').count(), 1);
	await page.reload();
	await page.locator('.obs-kpi').first().waitFor();
	panel = await open(page, view);
	await panel.getByRole('button', { name: 'Обзор сети', exact: true }).click();
	await overview.waitFor();
	await range.getByRole('button', { name: 'live' }).waitFor();
	await page.getByRole('tab', { name: 'Proxy', exact: true }).click();
	assert.equal(await page.locator('#obs-range-chips').isVisible(), false);
	await page.getByRole('tab', { name: 'Обзор', exact: true }).click();
	await range.getByRole('button', { name: 'live' }).waitFor();
});

for (const theme of ['bootstrap-light', 'argon-dark', 'material-light']) {
	test(theme + ' – NOC interface status and Settings fit at narrow widths', async t => {
		const page = await simulator(t, 'dashboard', false, {
			theme, preset: 'noc', viewport: { width: 1280, height: 850 }
		});
		const statuses = page.locator('#sm-dash-ifaces-tbl .obs-iface-state .obs-status');
		await statuses.filter({ hasText: 'Нет линка' }).first().waitFor();
		assert.equal(await statuses.getByText('Выключен', { exact: true }).count(), 1);
		assert.equal(await statuses.filter({ hasText: 'Нет линка' }).first().getAttribute('title'), 'operstate: LOWERLAYERDOWN');
		for (const width of [1280, 390, 320]) {
			await page.setViewportSize({ width, height: 850 });
			assert.ok(await statuses.evaluateAll(badges => badges.every(badge => {
				const cell = badge.closest('td').getBoundingClientRect();
				const text = document.createRange();
				text.selectNodeContents(badge);
				return [...text.getClientRects()].every(rect => rect.left >= cell.left && rect.right <= cell.right);
			})), 'NOC status fits inside its cell at ' + width);
		}

		const detail = statuses.filter({ hasText: 'Нет линка' }).first().locator('xpath=ancestor::details');
		await detail.locator('summary').press('Enter');
		await detail.getByText('operstate: LOWERLAYERDOWN', { exact: true }).waitFor();
		await detail.locator('summary').press('Enter');

		await page.getByRole('tab', { name: 'Настройки', exact: true }).click();
		const content = page.locator('.obs-set-content');
		await content.waitFor();
		assert.equal(await content.getByText('Плотность интерфейса', { exact: true }).count(), 0);
		assert.equal(await content.getByText('Шрифт', { exact: true }).count(), 0);
		assert.equal(await content.getByText('Масштаб текста', { exact: true }).count(), 0);
		for (const width of [320, 390, 1280]) {
			await page.setViewportSize({ width, height: 850 });
			assert.ok(await content.evaluate(el => el.scrollWidth <= el.clientWidth + 1),
				'All Settings sections fit at ' + width);
		}
		await page.setViewportSize({ width: 320, height: 850 });
		await page.locator('#sm-set-proxy-badge .obs-status').evaluate(el => {
			el.textContent = 'Proxy: очень длинное имя транспортного движка · TPROXY · ожидание ответа';
		});
		assert.ok(await content.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	});
}

test('Proxy engine controls preserve saved Low-RAM, TUN MTU and TPROXY port', async t => {
	const page = await simulator(t, 'dashboard', false, { viewport: { width: 320, height: 850 } });
	const before = await page.evaluate(async () => {
		const api = await loadLuciModule('observatory.truba_api');
		await api.saveGlobal({ low_ram_mode: '1', intercept_mode: 'tproxy', tun_mtu: '1420', tproxy_port: '12005' });
		return (await api.getConfig()).global;
	});
	await page.getByRole('tab', { name: 'Proxy', exact: true }).click();
	await page.getByRole('tab', { name: 'Параметры ядра', exact: true }).click();
	const mode = page.locator('[data-setting-key="intercept_mode"] select');
	const lowRam = page.locator('[data-setting-key="low_ram_mode"] select');
	const port = page.locator('#sm-proxy-tproxy-port');
	const mtu = page.locator('[data-setting-key="tun_mtu"] input').last();
	await page.addStyleTag({ content: 'html {font-size: 20px !important}' });
	const core = page.locator('#sm-proxy-core-settings-panel');
	assert.ok(await core.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	assert.equal(await lowRam.inputValue(), '1');
	assert.equal(await mode.inputValue(), 'tproxy');
	await expectSelectTextFits(lowRam);
	await expectSelectTextFits(mode);
	assert.equal(await port.inputValue(), '12005');
	assert.equal(await mtu.isVisible(), false);
	await mode.selectOption('tun');
	await mtu.waitFor();
	assert.equal(await mtu.inputValue(), '1420');
	assert.equal(await port.isVisible(), false);
	await mode.selectOption('tproxy');
	assert.equal(await port.inputValue(), '12005');
	assert.deepEqual(await page.evaluate(async () =>
		(await (await loadLuciModule('observatory.truba_api')).getConfig()).global), before);
});

test('Client and connection rows keep keyboard focus on a narrow screen', async t => {
	const page = await simulator(t, 'clients');
	const client = page.locator('#sm-clients-tbody tr[tabindex="0"]').last();
	await client.focus();
	const clientId = await client.getAttribute('id');
	await page.keyboard.press('Enter');
	await page.locator('#obs-cd-close').waitFor();
	await page.keyboard.press('Escape');
	assert.equal(await page.locator(':focus').getAttribute('id'), clientId);

	await page.locator('[data-tab=connections] [role=tab]').click();
	const rows = page.locator('#conns-tbl tr[data-conn-key]');
	const row = rows.last();
	await row.focus();
	const connKey = await row.getAttribute('data-conn-key');
	await page.keyboard.press('Enter');
	assert.equal(await rows.and(page.locator(':focus')).getAttribute('data-conn-key'), connKey);
	assert.equal(await rows.and(page.locator(':focus')).getAttribute('aria-expanded'), 'true');
	await page.keyboard.press('Escape');
	assert.equal(await rows.and(page.locator(':focus')).getAttribute('aria-expanded'), 'false');
});

test('VPN markers open recorded observations and lead to uplink status and live diagnostics', async t => {
	const page = await simulator(t, 'dashboard', false, { viewport: { width: 390, height: 850 } });
	const list = page.getByRole('group', { name: 'Последние события VPN' });
	const marker = page.getByRole('button', { name: /Событие VPN awg0/ }).first();
	await marker.waitFor();
	await marker.press('Enter');
	const detail = page.locator('#obs-vpn-event-detail');
	await detail.waitFor();
	assert.equal(await marker.getAttribute('aria-expanded'), 'true');
	assert.match(await detail.innerText(), /eth1 · ICMP filtered/);
	assert.match(await detail.innerText(), /21 ms · 4 с до события/);
	await detail.getByRole('button', { name: 'Аплинк awg0' }).click();
	await page.locator('tr[data-uplink-dev="awg0"].obs-vpn-uplink-target').waitFor();
	await list.getByRole('button').last().press('Enter');
	assert.match(await detail.innerText(), /Нет замера рядом с событием/);
	await detail.getByRole('button', { name: 'Проверить сеть сейчас' }).click();
	const diagnostics = page.locator('#sm-dash-triage-panel');
	await diagnostics.waitFor();
	await diagnostics.getByText('Шлюз', { exact: false }).first().waitFor();
	assert.equal(await diagnostics.evaluate(el => el === document.activeElement), true);
});

for (const fallback of [false, true]) {
	const mode = fallback ? 'fallback' : 'native';
	test(mode + ' – Proxy at the viewport edge, scrolling and background refresh', async t => {
		const page = await simulator(t, 'proxy', fallback);
		const trigger = page.locator('#sm-proxy-maint-trigger');
		const panel = await open(page, trigger);
		assert.equal(await panel.evaluate(el => el.hasAttribute('popover')), !fallback);
		assert.ok((await panel.boundingBox()).y < (await trigger.boundingBox()).y);
		await page.setViewportSize({ width: 320, height: 320 });
		await page.waitForFunction(() => {
			const el = document.querySelector('.obs-floating-panel');
			return el && el.scrollHeight > el.clientHeight && el.getBoundingClientRect().bottom <= innerHeight;
		});
		await page.keyboard.press('End');
		await fits(panel);
		assert.ok(await panel.evaluate(el => {
			const r = document.activeElement.getBoundingClientRect();
			return el.scrollTop > 0 && document.activeElement.innerText.includes('Прямой WAN') &&
				document.activeElement.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
		}));
		await page.evaluate(() => window.testRenderTab({ background: true }));
		assert.ok(await panel.evaluate(el => el.contains(document.activeElement) && el.scrollTop > 0));
		await escape(page, trigger);
		await page.setViewportSize({ width: 390, height: 850 });
		await open(page, trigger);
		await page.mouse.click(2, 2);
		assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
		await page.getByText('Маршруты', { exact: true }).first().click();
		await page.locator('[aria-label="Редактировать"]').first().click();
		const lan = page.getByRole('button', { name: 'Добавить активного LAN клиента' });
		await open(page, lan);
		await escape(page, lan);
		assert.equal(await page.locator('dialog[open]').count(), 1);
		await page.keyboard.press('Escape');
		await page.locator('dialog[open]').waitFor({ state: 'detached' });
	});

	test(mode + ' – dashboard, columns, shell actions, topology and DNS', async t => {
		const page = await simulator(t, 'dashboard', fallback, { preset: 'noc' });
		const shell = page.locator('#obs-shell-actions-toggle');
		await open(page, shell);
		await escape(page, shell);
		const preset = page.locator('#sm-dash-preset-btn');
		const panel = await open(page, preset);
		const toggle = panel.getByRole('switch').first();
		const checked = await toggle.getAttribute('aria-checked');
		await toggle.press('Space');
		assert.notEqual(await toggle.getAttribute('aria-checked'), checked);
		assert.ok(await toggle.evaluate(el => el === document.activeElement));
		const down = panel.locator('[data-focus-key=down]').first();
		const action = await down.getAttribute('aria-label');
		await down.press('Enter');
		assert.equal(await panel.locator(':focus').getAttribute('aria-label'), action);
		await escape(page, preset);
		const cols = page.locator('#sm-dash-cols-btn');
		await open(page, cols);
		await escape(page, cols);
		await page.getByRole('tab', { name: 'Топология' }).click();
		const filters = page.locator('#sm-topo-popover-btn');
		await open(page, filters);
		await page.locator('#sm-topo-mgmt-btn').press('Enter');
		assert.ok(await page.locator('#sm-topo-mgmt-btn').evaluate(el => el === document.activeElement));
		await escape(page, filters);
		await page.getByRole('tab', { name: 'DNS', exact: true }).click();
		const dns = page.locator('button[aria-haspopup=dialog]:visible').filter({ hasText: '+ Прокси' }).first();
		await open(page, dns);
		await page.locator('.obs-dns-proxy-choice:focus').waitFor();
		await fits(panel);
		await escape(page, dns);
	});
}

test('DNS blocking summary keeps the domain, status, bar and count on one line', async t => {
	const page = await simulator(t, 'dns', false, { viewport: { width: 1280, height: 850 } });
	const card = page.locator('#obs-dns-blocked');
	const rows = card.locator('.obs-bar-row').filter({ has: page.locator('.obs-status') });
	await rows.first().waitFor();
	for (const width of [1280, 390, 320]) {
		await page.setViewportSize({ width, height: 850 });
		assert.ok(await rows.evaluateAll(items => items.every(row => {
			const boxes = Array.from(row.children, child => child.getBoundingClientRect());
			const rowBox = row.getBoundingClientRect();
			const center = (rowBox.top + rowBox.bottom) / 2;
			return boxes.length === 4 && boxes[2].width >= 24 &&
				boxes.every((box, i) => Math.abs((box.top + box.bottom) / 2 - center) <= 1 &&
					(i === 0 || box.left >= boxes[i - 1].right)) &&
				boxes[3].right <= rowBox.right;
		})), 'blocking rows fit at ' + width + 'px');
		assert.ok(await card.evaluate(el => el.scrollHeight <= el.clientHeight + 1), 'query types fit in the card');
	}
});

test('Proxy route actions render clean labels with LuCI child-array semantics', async t => {
	const page = await simulator(t, 'proxy', false, { luciArrayChildren: true });
	await page.getByRole('tab', { name: 'Маршруты', exact: true }).click();
	const trigger = page.getByRole('button', { name: 'Действия с маршрутом', exact: true }).first();
	const menu = await open(page, trigger);
	const items = menu.getByRole('button');
	assert.deepEqual(await items.allTextContents(), ['Редактировать', 'Дублировать', 'Поднять выше ↑', 'Опустить ниже ↓', 'Удалить']);
	assert.equal(await items.filter({ hasText: 'Поднять выше' }).isDisabled(), true);
	await menu.getByRole('button', { name: 'Редактировать', exact: true }).press('Enter');
	await page.getByRole('dialog', { name: 'Редактировать маршрут', exact: true }).waitFor();
});

test('Proxy route editor keeps shared control sizes with legacy browser preferences', async t => {
	const page = await simulator(t, 'proxy', false, {
		viewport: { width: 1100, height: 780 },
		storage: { sm_ui_density_v1: 'dense', sm_ui_font_v2: 'mono', sm_ui_font_size_v1: 'sm' }
	});
	const status = page.locator('.obs-px-topbar-meta > .obs-status').filter({ hasText: 'Работает' });
	await status.waitFor();
	await page.locator('.sm-wrap').evaluate(el => { el.style.width = '390px'; });
	assert.equal(await status.evaluate(el => {
		const text = document.createRange();
		text.selectNodeContents(el);
		return text.getClientRects().length;
	}), 1);
	await page.getByRole('tab', { name: 'Маршруты', exact: true }).click();
	await page.getByRole('button', { name: 'Маршрутизация', exact: false }).first().click();
	const dialog = page.getByRole('dialog', { name: 'Новый маршрут' });
	await dialog.waitFor();
	assert.ok(await dialog.evaluate(el =>
		el.closest('.sm-wrap').getAttributeNames().concat(el.getAttributeNames()).every(name =>
			!['data-sm-density', 'data-sm-font', 'data-sm-font-size'].includes(name))));
	assert.ok(await dialog.evaluate(el => el.offsetWidth <= 600));
	assert.ok(await dialog.getByRole('textbox', { name: 'Комментарий' }).evaluate(el =>
		el.offsetHeight === parseFloat(getComputedStyle(el).minHeight) && el.offsetHeight >= 32));
	await expectSelectTextFits(dialog.getByRole('combobox', { name: 'Тип совпадения домена' }));
	await page.setViewportSize({ width: 320, height: 720 });
	assert.ok(await dialog.locator('.obs-dialog-body').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	const source = dialog.getByRole('textbox', { name: 'Источник (LAN)', exact: true });
	const lan = dialog.getByRole('button', { name: 'Добавить активного LAN клиента' });
	const inputHeight = await source.evaluate(el => el.offsetHeight);
	assert.ok(inputHeight >= 40);
	assert.equal(inputHeight, await lan.evaluate(el => el.offsetHeight));
	const domainType = dialog.getByRole('combobox', { name: 'Тип совпадения домена' });
	await expectSelectTextFits(domainType);
	await domainType.selectOption('keyword');
	await expectSelectTextFits(domainType);
	const quickValue = dialog.getByRole('textbox', { name: 'Значение для добавления домена' });
	await quickValue.fill('example');
	await quickValue.press('Enter');
	assert.match(await dialog.getByRole('textbox', { name: 'Домен', exact: true }).inputValue(), /keyword:example/);
});

async function expectSelectTextFits(select) {
	assert.ok(await select.evaluate(el => {
		const style = getComputedStyle(el);
		const painter = document.createElement('canvas').getContext('2d');
		painter.font = `${style.fontSize} ${style.fontFamily}`;
		const textWidth = painter.measureText(el.selectedOptions[0].text).width;
		return textWidth <= el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) + 1;
	}), 'Selected option is fully readable');
}

test('Real-IP – diagnostic recommendation, built-in rule and DNS save', async t => {
	const page = await simulator(t, 'proxy');
	await page.locator('#sm-proxy-maint-trigger').waitFor();
	await page.evaluate(async () => {
		const api = await loadLuciModule('observatory.truba_api');
		await api.saveGlobal({ exclude_ru_default: '0', dns_mode: 'realip', dns_ru_mode: 'proxy' });
		const getStatus = api.getStatus.bind(api);
		api.getStatus = async () => {
			const status = await getStatus();
			const cfg = await api.getConfig();
			status.effective_scope = cfg.global.exclude_ru_default === '1' ? 'selective_realip_ru_bypass' : 'all_fallback';
			return status;
		};
		api.runDiagnostics = async () => ({
			ok: true, mode_decision: { dns_mode_active: 'realip', effective_scope: 'all_fallback',
				domain_budget: 8000, domains_counted: 8001, per_source: [{ tag: 'test', over_cap: true }] },
			solutions: [{ id: 'enable_exclude_ru', action_type: 'apply_settings',
				settings_patch: { exclude_ru_default: '1' }, action_label: 'Включить RU Direct и применить' }]
		});
	});
	const tab = name => page.getByText(name, { exact: true }).first().click();
	await tab('Диагностика');
	await tab('Включить RU Direct и применить');
	await page.waitForFunction(async () => (await (await loadLuciModule('observatory.truba_api')).getConfig()).global.exclude_ru_default === '1');
	await page.getByText('Настройки сохранены и применены!', { exact: true }).first().waitFor();
	await tab('Маршруты');
	const ru = page.locator('#sm-proxy-ru-direct');
	const builtIn = page.locator('.xui-routes-table tbody > tr.obs-ru-direct');
	assert.ok(await builtIn.evaluate(row => row === row.parentElement.lastElementChild && !row.draggable && !row.hasAttribute('data-route-id')));
	assert.equal(await builtIn.getByRole('button', { name: 'Действия с маршрутом' }).count(), 0);
	const filter = page.locator('#sm-proxy-route-search');
	await filter.fill('geo ru');
	assert.equal(await page.locator('.xui-routes-table tbody > tr').count(), 1);
	await builtIn.getByRole('button', { name: 'О маршруте Geo RU → Direct' }).click();
	const info = page.getByRole('dialog', { name: 'Geo RU → Direct' });
	await info.waitFor();
	await page.keyboard.press('Escape');
	await info.waitFor({ state: 'detached' });
	await filter.fill('');
	assert.equal(await ru.getAttribute('aria-checked'), 'true');
	await page.getByText('GeoIP RU активен в nftables').waitFor();
	await tab('Proxy DNS');
	await page.getByRole('button', { name: 'Сохранить', exact: true }).first().click();
	await page.getByText('Настройки DNS сохранены', { exact: true }).first().waitFor();
	await tab('Маршруты');
	assert.equal(await ru.getAttribute('aria-checked'), 'true');
	await page.evaluate(async () => {
		const api = await loadLuciModule('observatory.truba_api');
		const save = api.saveGlobal.bind(api);
		api.saveGlobal = async () => {
			api.saveGlobal = save;
			return { ok: false, error: 'test-save-failure' };
		};
	});
	await ru.click();
	await page.getByText(/test-save-failure/).first().waitFor();
	assert.equal(await ru.getAttribute('aria-checked'), 'true');
	await ru.click();
	await page.locator('#sm-proxy-ru-direct[aria-checked=false]:enabled').waitFor();
	await page.getByText('Full · без обхода GeoIP RU').waitFor();
	assert.equal(await page.evaluate(async () =>
		(await (await loadLuciModule('observatory.truba_api')).getConfig()).global.exclude_ru_default), '0');
});

for (const theme of ['argon-dark', 'material-light']) {
	test(theme + ' – narrow container, larger type and forced colors', async t => {
		const page = await simulator(t, 'proxy');
		await page.setViewportSize({ width: 1100, height: 680 });
		await page.selectOption('#openwrt-theme-select', theme);
		await page.emulateMedia({ forcedColors: 'active' });
		await page.addStyleTag({ content: 'html {font-size: 22px !important} .sm-wrap {width: 360px !important}' });
		const trigger = page.locator('#sm-proxy-maint-trigger');
		const panel = await open(page, trigger);
		assert.ok(await panel.evaluate(el => getComputedStyle(el).borderTopStyle !== 'none'));
		await escape(page, trigger);
		await page.getByText('Маршруты', { exact: true }).first().click();
		await page.locator('#sm-proxy-ru-direct').waitFor();
		assert.ok(await page.locator('.obs-ru-direct').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
		await page.locator('[aria-label="Редактировать"]').first().click();
		const lan = page.getByRole('button', { name: 'Добавить активного LAN клиента' });
		await open(page, lan);
		await escape(page, lan);
		assert.equal(await page.locator('dialog[open]').count(), 1);
	});
}

test('Client DNS details and connection endpoints use the shared styles', async t => {
	const page = await simulator(t, 'clients', false, { viewport: { width: 320, height: 850 } });
	await page.locator('#sm-clients-tbody [data-ip="192.168.1.107"]').press('Enter');
	const drawer = page.locator('.obs-drawer');
	for (const [label, tone] of [['RESOLVED', 'ok'], ['NXDOMAIN', 'warn']]) {
		const badge = drawer.locator('.obs-status', { hasText: label }).first();
		await badge.waitFor();
		assert.equal(await badge.getAttribute('data-status'), tone);
	}
	await page.keyboard.press('Escape');

	await page.locator('[data-tab=connections] [role=tab]').click();
	const endpoint = page.locator('#conns-tbl .obs-mono', { hasText: /^192\.168\.1\.107:51422$/ }).first();
	await endpoint.waitFor();
	assert.match(await endpoint.evaluate(el => getComputedStyle(el).fontFamily), /monospace/);
	await page.getByRole('button', { name: 'Сокеты (ss)', exact: true }).click();
	const socket = page.locator('td.obs-mono', { hasText: /^0\.0\.0\.0:80$/ }).first();
	await socket.waitFor();
	assert.match(await socket.evaluate(el => getComputedStyle(el).fontFamily), /monospace/);
});

test('Topology uses shared actions and puts its legend outside the canvas', async t => {
	const page = await simulator(t, 'topology', false, { viewport: { width: 320, height: 850 } });
	const legend = page.locator('.sm-legend');
	await legend.waitFor();
	async function unobscuredGraph() {
		return legend.evaluate(el => {
			const graph = el.previousElementSibling.getBoundingClientRect();
			return graph.height >= 120 && el.getBoundingClientRect().top >= graph.bottom;
		});
	}
	assert.ok(await unobscuredGraph());
	await page.getByRole('button', { name: 'На весь экран', exact: true }).click();
	await page.locator('.sm-expanded canvas').waitFor();
	assert.ok(await unobscuredGraph());
	await page.getByRole('button', { name: 'Свернуть (Esc)', exact: true }).click();
	const legacy = page.locator('.obs-main :is(.sm-btn, .sm-seg-btn, .sm-badge)');
	assert.equal(await legacy.count(), 0);
	await page.getByRole('button', { name: 'Здоровье', exact: true }).press('Enter');
	assert.equal(await page.getByRole('button', { name: 'Здоровье', exact: true }).getAttribute('aria-pressed'), 'true');
	await page.getByRole('button', { name: 'Sankey', exact: true }).press('Enter');
	assert.equal(await legend.count(), 0);
	await page.getByRole('button', { name: 'Пауза', exact: true }).press('Enter');
	await page.locator('#sm-topo-pause-badge[data-status=warn]').waitFor();
	assert.equal(await legacy.count(), 0);
});

test('Proxy logs fit and action controls use the responsive height', async t => {
	const page = await simulator(t, 'proxy', false, { viewport: { width: 1280, height: 850 } });
	const close = page.getByRole('button', { name: 'Закрыть proxy-соединение', exact: true }).first();
	await close.waitFor();
	async function atLeast(locator, size) {
		const height = await locator.evaluate(el => el.getBoundingClientRect().height);
		assert.ok(height >= size, 'Expected at least ' + size + ' px, got ' + height);
	}
	for (const width of [1280, 390, 320]) {
		await page.setViewportSize({ width, height: 850 });
		await atLeast(close, width === 1280 ? 32 : 40);
	}
	await page.getByRole('tab', { name: 'Журнал', exact: true }).click();
	const logs = page.locator('#sm-proxy-panel-logs');
	await logs.waitFor();
	assert.ok(await logs.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	assert.ok(await logs.locator('.xui-card-head .xui-tag.muted').evaluateAll(tags =>
		tags.length > 0 && tags.every(tag => tag.getBoundingClientRect().right <= tag.closest('.xui-card-head').getBoundingClientRect().right)));
	const segment = logs.getByRole('button', { name: 'Оба журнала', exact: true });
	await atLeast(segment, 40);
	await page.setViewportSize({ width: 1280, height: 850 });
	await atLeast(segment, 32);

	await page.locator('[data-tab=settings] [role=tab]').click();
	const swatch = page.locator('.obs-accent-swatch').first();
	await atLeast(swatch, 32);
	await page.setViewportSize({ width: 320, height: 850 });
	await atLeast(swatch, 40);
	for (const selector of ['.obs-tab-count', '.obs-set-section code']) {
		const fontSize = await page.locator(selector).first().evaluate(el => parseFloat(getComputedStyle(el).fontSize));
		assert.ok(fontSize >= 12);
	}

	await page.locator('[data-tab=dashboard] [role=tab]').click();
	const marker = page.getByRole('button', { name: /Событие VPN awg0/ }).first();
	await marker.waitFor();
	await atLeast(marker, 40);
	await page.setViewportSize({ width: 1280, height: 850 });
	await atLeast(marker, 32);
});
