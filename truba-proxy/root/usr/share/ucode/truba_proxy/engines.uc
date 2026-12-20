'use strict';

export const BETA_ENGINE = 'sing-box-beta';

const ENGINE_ALLOWLIST = [
	'sing-box',
	'sing-box-tiny',
	BETA_ENGINE,
	'sing-box-extended',
	'sing-box-extended-lite',
	'sing-box-extended-lite-upx',
	'sing-box-lx',
	'sing-box-lx-upx',
	'podkop-engine',
	'podkop-engine-slim',
	'podkop-engine-full'
];

// Engine variants that are installed directly from the OpenWrt feeds.
const ENGINE_REPO_VARIANTS = {
	'sing-box': { pkg: 'sing-box', need_kb: 49152 },
	'sing-box-tiny': { pkg: 'sing-box-tiny', need_kb: 36864 }
};

// Engine variants distributed as a single static binary inside tar.gz.
// extended-lite and lx intentionally reuse the established binary paths so
// service startup, package detection and external integrations stay compatible.
const ENGINE_RAW_VARIANTS = {
	[BETA_ENGINE]: {
		family: 'upstream-beta',
		repo: 'SagerNet/sing-box',
		prefix: 'sing-box-',
		bin: '/usr/bin/sing-box-beta',
		upx: false
	},
	'sing-box-extended-lite': {
		family: 'extended-lite',
		repo: 'MANCrimSon/sing-box-extended-lite',
		prefix: 'sing-box-extended-lite-',
		bin: '/usr/bin/sing-box-extended',
		upx: false
	},
	'sing-box-extended-lite-upx': {
		family: 'extended-lite',
		repo: 'MANCrimSon/sing-box-extended-lite',
		prefix: 'sing-box-extended-lite-',
		bin: '/usr/bin/sing-box-extended',
		upx: true
	},
	'sing-box-lx': {
		family: 'lx',
		repo: 'Leadaxe/sing-box-lx',
		prefix: 'sing-box-',
		bin: '/usr/bin/sing-box',
		upx: false
	},
	'sing-box-lx-upx': {
		family: 'lx',
		repo: 'Leadaxe/sing-box-lx',
		prefix: 'sing-box-',
		bin: '/usr/bin/sing-box',
		upx: true
	}
};

const ARMV7_KEYS = [
	'arm_cortex-a5_vfpv4',
	'arm_cortex-a7',
	'arm_cortex-a7_neon-vfpv4',
	'arm_cortex-a7_vfpv4',
	'arm_cortex-a8_vfpv3',
	'arm_cortex-a9',
	'arm_cortex-a9_neon',
	'arm_cortex-a9_vfpv3-d16',
	'arm_cortex-a15_neon-vfpv4'
];
const MIPSEL_KEYS = ['mipsel_24kc', 'mipsel_24kc_24kf', 'mipsel_74kc', 'mipsel_mips32'];
const MIPS_KEYS = ['mips_24kc', 'mips_4kec', 'mips_mips32'];

function in_list(list, value) {
	for (let i = 0; i < length(list); i++) {
		if (list[i] == value)
			return true;
	}
	return false;
}

function raw_arch_key(variant, arch) {
	let spec = exists(ENGINE_RAW_VARIANTS, variant) ? ENGINE_RAW_VARIANTS[variant] : null;
	if (!spec || type(arch) != 'string' || arch == '')
		return null;

	let key = null;
	if (substr(arch, 0, 8) == 'aarch64_')
		key = 'arm64';
	else if (arch == 'x86_64')
		key = 'amd64';
	else if (in_list(ARMV7_KEYS, arch))
		key = 'armv7';
	else if (in_list(MIPSEL_KEYS, arch))
		key = 'mipsle-softfloat';
	else if (in_list(MIPS_KEYS, arch))
		key = 'mips-softfloat';
	else if ((spec.family == 'lx' || variant == BETA_ENGINE) && arch == 'i386_pentium4')
		key = '386';
	else if ((spec.family == 'lx' || variant == BETA_ENGINE) && (arch == 'riscv64_generic' || arch == 'riscv64_riscv64'))
		key = 'riscv64';

	if (variant == BETA_ENGINE && key == 'mips-softfloat')
		return null;
	if (spec.family == 'lx' && spec.upx && key != 'arm64' && key != 'mipsle-softfloat')
		return null;
	return key;
}

function raw_asset_suffix(variant, key) {
	let spec = exists(ENGINE_RAW_VARIANTS, variant) ? ENGINE_RAW_VARIANTS[variant] : null;
	if (!spec || !key)
		return null;
	if (variant == BETA_ENGINE)
		return '-linux-' + key + '-musl.tar.gz';
	if (spec.family == 'extended-lite')
		return '-linux-' + key + (spec.upx ? '-compressed' : '') + '.tar.gz';
	return '-linux-' + key + (spec.upx ? '.upx' : '') + '.tar.gz';
}

function find_release_checksum_assets(rel, asset_name) {
	let out = [];
	if (type(rel) != 'object' || type(rel.assets) != 'array' || type(asset_name) != 'string' || asset_name == '')
		return out;
	let exact_1 = lc(asset_name + '.sha256');
	let exact_2 = lc(asset_name + '.sha256sum');
	let exact = [];
	let sums = [];
	for (let i = 0; i < length(rel.assets); i++) {
		let a = rel.assets[i];
		if (type(a) != 'object' || type(a.name) != 'string' || a.name == '' ||
			type(a.browser_download_url) != 'string' || a.browser_download_url == '')
			continue;
		let nm = lc(a.name);
		if (nm == exact_1 || nm == exact_2) {
			push(exact, { name: a.name, url: a.browser_download_url });
		} else if (nm == 'sha256sums' || nm == 'sha256sums.txt' || nm == 'checksums.txt' ||
			nm == 'sha256.txt' || nm == 'sha256sum' || nm == 'sha256sum.txt') {
			push(sums, { name: a.name, url: a.browser_download_url });
		}
	}
	for (let i = 0; i < length(exact); i++)
		push(out, exact[i]);
	for (let i = 0; i < length(sums); i++)
		push(out, sums[i]);
	return out;
}

function asset_record(rel, asset) {
	let nm = (type(asset) == 'object' && type(asset.name) == 'string') ? asset.name : '';
	return {
		ok: true,
		tag: (type(rel) == 'object' && type(rel.tag_name) == 'string') ? rel.tag_name : '',
		name: nm,
		url: (type(asset) == 'object' && type(asset.browser_download_url) == 'string') ? asset.browser_download_url : '',
		size: (type(asset) == 'object' && asset.size != null) ? int(asset.size) : 0,
		digest: (type(asset) == 'object' && type(asset.digest) == 'string') ? asset.digest : '',
		checksum_assets: find_release_checksum_assets(rel, nm)
	};
}

function select_release_asset(releases, prefix, suffix) {
	if (type(releases) != 'array')
		return { ok: false, error: 'github_bad_json', detail: 'Некорректный ответ GitHub API' };
	let plen = length(prefix);
	let slen = length(suffix);
	for (let r = 0; r < length(releases); r++) {
		let rel = releases[r];
		if (type(rel) != 'object' || rel.draft == true || rel.prerelease == true || type(rel.assets) != 'array')
			continue;
		for (let i = 0; i < length(rel.assets); i++) {
			let a = rel.assets[i];
			if (type(a) != 'object' || type(a.name) != 'string' ||
				type(a.browser_download_url) != 'string' || a.browser_download_url == '')
				continue;
			let nm = a.name;
			if (length(nm) < plen + slen)
				continue;
			if (substr(nm, 0, plen) == prefix && substr(nm, length(nm) - slen) == suffix)
				return asset_record(rel, a);
		}
	}
	return { ok: false, error: 'asset_not_found', detail: 'Файл ' + prefix + '*' + suffix + ' не найден в последних релизах' };
}

function beta_tag(ver) {
	if (type(ver) != 'string')
		return null;
	let m = match(ver, /^v?([0-9]+)\.([0-9]+)\.([0-9]+)-beta\.([0-9]+)$/);
	return m && (int(m[1]) > 1 || (int(m[1]) == 1 && int(m[2]) >= 15)) ? m : null;
}

function select_openwrt_asset(releases, prefix, arch, ext) {
	if (type(releases) != 'array')
		return { ok: false, error: 'github_bad_json', detail: 'Некорректный ответ GitHub API' };
	let candidates = [arch];
	if (arch == 'riscv64_riscv64')
		push(candidates, 'riscv64_generic');
	let plen = length(prefix);

	for (let r = 0; r < length(releases); r++) {
		let rel = releases[r];
		if (type(rel) != 'object' || rel.draft == true || rel.prerelease == true || type(rel.assets) != 'array')
			continue;
		for (let c = 0; c < length(candidates); c++) {
			let want_suffix = '_openwrt_' + candidates[c] + '.' + ext;
			let slen = length(want_suffix);
			for (let i = 0; i < length(rel.assets); i++) {
				let a = rel.assets[i];
				if (type(a) != 'object' || type(a.name) != 'string' ||
					type(a.browser_download_url) != 'string' || a.browser_download_url == '')
					continue;
				let nm = a.name;
				if (length(nm) < plen + slen)
					continue;
				if (substr(nm, 0, plen) == prefix && substr(nm, length(nm) - slen) == want_suffix)
					return asset_record(rel, a);
			}
		}
	}
	return { ok: false, error: 'asset_not_found', detail: 'Пакет для архитектуры ' + arch + ' (' + ext + ') не найден в последних релизах' };
}

const ENGINE_CATALOG = [
	{
		id: BETA_ENGINE,
		name: 'sing-box (Beta)',
		family: 'upstream-beta',
		tier: 'stock',
		source_kind: 'github_raw',
		source_label: 'GitHub · SagerNet/sing-box',
		repo: 'SagerNet/sing-box',
		flash_mb: '~75–85 МБ',
		ram_note: 'Стандарт',
		protocols: ['Нативный sing-tun', 'multi_queue', 'WireGuard'],
		summary: 'Последняя официальная бета с нативным стеком TUN',
		recommended_for: 'Предварительный выпуск'
	},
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

function normalize_engine_version(raw) {
	if (type(raw) != 'string')
		return null;
	let orig = raw;
	let s = trim(raw);
	if (s == '')
		return null;
	if (substr(s, 0, 1) == 'v' || substr(s, 0, 1) == 'V')
		s = substr(s, 1);
	let low = lc(s);
	let pre = match(low, /(alpha|beta|rc)/) ? true : false;
	let m = match(low, /^([0-9]+)\.([0-9]+)(\.([0-9]+))?/);
	if (!m)
		return null;
	let major = int(m[1]);
	let minor = int(m[2]);
	let patch = m[4] != null ? int(m[4]) : 0;
	let core = m[0];
	let tail = substr(low, length(m[0]));
	let rev = 0;
	let rm = match(tail, /^[-._](lx[.-]|extended[-.]|pdk-r|r)?([0-9]+)/);
	if (rm)
		rev = int(rm[2]);
	return {
		raw: orig,
		core: core,
		major: major,
		minor: minor,
		patch: patch,
		rev: rev,
		pre: pre,
		clean: core + (rev > 0 ? '-' + rev : '')
	};
}

function compare_engine_versions(cur_ver, latest_tag) {
	let a = normalize_engine_version(cur_ver);
	let b = normalize_engine_version(latest_tag);
	if (!a || !b)
		return null;
	if (a.major != b.major)
		return a.major > b.major ? 1 : -1;
	if (a.minor != b.minor)
		return a.minor > b.minor ? 1 : -1;
	if (a.patch != b.patch)
		return a.patch > b.patch ? 1 : -1;
	if (a.pre != b.pre)
		return a.pre ? -1 : 1;
	let a_beta = beta_tag(cur_ver);
	let b_beta = beta_tag(latest_tag);
	if (a_beta && b_beta)
		return int(a_beta[4]) == int(b_beta[4]) ? 0 : (int(a_beta[4]) > int(b_beta[4]) ? 1 : -1);
	if (a.rev != b.rev)
		return a.rev > b.rev ? 1 : -1;
	return 0;
}

function select_beta_asset(releases, key) {
	if (type(releases) != 'array' || !key)
		return { ok: false, error: 'github_bad_json', detail: 'Некорректный ответ GitHub API' };
	let best = null;
	for (let rel in releases) {
		if (type(rel) != 'object' || rel.draft == true || rel.prerelease != true ||
			!beta_tag(rel.tag_name) || type(rel.assets) != 'array')
			continue;
		let name = 'sing-box-' + replace(rel.tag_name, /^v/, '') + raw_asset_suffix(BETA_ENGINE, key);
		let url = 'https://github.com/SagerNet/sing-box/releases/download/' + rel.tag_name + '/' + name;
		for (let asset in rel.assets) {
			if (type(asset) != 'object' || asset.name != name || asset.browser_download_url != url)
				continue;
			if (!best || compare_engine_versions(rel.tag_name, best.tag) > 0)
				best = asset_record(rel, asset);
		}
	}
	if (!best)
		return { ok: false, error: 'asset_not_found', detail: 'Бета-архив для ' + key + ' не найден' };
	if (!match(best.digest, /^sha256:[a-f0-9]{64}$/i))
		return { ok: false, error: 'checksum_missing', detail: 'GitHub не опубликовал SHA256 для ' + best.name };
	return best;
}

export { ENGINE_ALLOWLIST, ENGINE_REPO_VARIANTS, ENGINE_RAW_VARIANTS, ENGINE_CATALOG, normalize_engine_version, compare_engine_versions, raw_arch_key, raw_asset_suffix, select_beta_asset, select_release_asset, select_openwrt_asset };
