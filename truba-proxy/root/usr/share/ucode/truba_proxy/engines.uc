'use strict';

const ENGINE_ALLOWLIST = [
	'sing-box',
	'sing-box-tiny',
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
	else if (spec.family == 'lx' && arch == 'i386_pentium4')
		key = '386';
	else if (spec.family == 'lx' && (arch == 'riscv64_generic' || arch == 'riscv64_riscv64'))
		key = 'riscv64';

	if (spec.family == 'lx' && spec.upx && key != 'arm64' && key != 'mipsle-softfloat')
		return null;
	return key;
}

function raw_asset_suffix(variant, key) {
	let spec = exists(ENGINE_RAW_VARIANTS, variant) ? ENGINE_RAW_VARIANTS[variant] : null;
	if (!spec || !key)
		return null;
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

export { ENGINE_ALLOWLIST, ENGINE_REPO_VARIANTS, ENGINE_RAW_VARIANTS, raw_arch_key, raw_asset_suffix, select_release_asset, select_openwrt_asset };
