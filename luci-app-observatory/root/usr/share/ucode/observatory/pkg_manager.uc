'use strict';

import * as fs from 'fs';
import { SCHEMA_VERSION } from 'observatory.state';
import { find_bin, read_trimmed, run_cmd, sh_quote } from 'observatory.common';
import { invoke_qos } from 'observatory.qos_bridge';

const PKG_GROUPS = [
	{
		id: 'qos_tc',
		title: 'QoS шейпинг (tc HTB / CAKE)'
	},
	{
		id: 'topo_l2',
		title: 'Топология и диагностика'
	},
	{
		id: 'dns_full',
		title: 'Расширенный DNS'
	},
	{
		id: 'proxy_core',
		title: 'Прокси-оркестратор (truba-proxy / sing-box)'
	},
	{
		id: 'vpn_core',
		title: 'VPN-туннели (WireGuard / AmneziaWG / OpenVPN)'
	}
];

const PKG_CATALOG = [
	{
		pkg: 'tc-tiny',
		alt_pkgs: ['tc-full', 'tc-bpf'],
		group: 'qos_tc',
		title: 'Утилита tc (iproute2)',
		desc: 'Нужна для плавного шейпинга скорости (tc HTB) вместо резкого nftables policing',
		one_click_safe: true,
		check_kind: 'bin',
		bins: ['/usr/sbin/tc', '/sbin/tc', '/usr/bin/tc', '/bin/tc', '/opt/sbin/tc', '/opt/bin/tc']
	},
	{
		pkg: 'kmod-sched-core',
		alt_pkgs: [],
		group: 'qos_tc',
		title: 'Модули ядра HTB / cls_fw',
		desc: 'Устраняет предупреждение Missing kernel/tc support: sch_htb, cls_fw',
		one_click_safe: true,
		check_kind: 'kmod_all',
		kmods: ['sch_htb', 'cls_fw']
	},
	{
		pkg: 'kmod-ifb',
		alt_pkgs: [],
		group: 'qos_tc',
		title: 'Модуль IFB (Download-шейпинг)',
		desc: 'Позволяет ограничивать входящий трафик (Download) через tc HTB',
		one_click_safe: true,
		check_kind: 'kmod_all',
		kmods: ['ifb']
	},
	{
		pkg: 'kmod-sched-cake',
		alt_pkgs: [],
		group: 'qos_tc',
		title: 'Очередь CAKE (анти-буферблоат)',
		desc: 'Современная AQM-очередь для снижения пинга под нагрузкой (опционально)',
		one_click_safe: true,
		check_kind: 'kmod_all',
		kmods: ['sch_cake']
	},
	{
		pkg: 'ip-bridge',
		alt_pkgs: [],
		group: 'topo_l2',
		title: 'Утилита bridge (FDB таблица)',
		desc: 'Определяет точные физические LAN-порты устройств в Топологии (lan1..lan4)',
		one_click_safe: true,
		check_kind: 'bin',
		bins: ['/sbin/bridge', '/usr/sbin/bridge', '/bin/bridge', '/usr/bin/bridge']
	},
	{
		pkg: 'ss',
		alt_pkgs: [],
		group: 'topo_l2',
		title: 'Утилита ss (сокеты)',
		desc: 'Быстрая диагностика локальных сокетов и процессов маршрутизатора',
		one_click_safe: true,
		check_kind: 'bin',
		bins: ['/usr/sbin/ss', '/sbin/ss', '/usr/bin/ss', '/bin/ss', '/opt/sbin/ss', '/opt/bin/ss']
	},
	{
		pkg: 'conntrack',
		alt_pkgs: [],
		group: 'topo_l2',
		title: 'Утилита conntrack CLI',
		desc: 'Позволяет принудительно разрывать активные соединения из таблицы',
		one_click_safe: true,
		check_kind: 'bin',
		bins: ['/usr/sbin/conntrack', '/sbin/conntrack', '/usr/bin/conntrack', '/bin/conntrack', '/opt/sbin/conntrack', '/opt/bin/conntrack']
	},
	{
		pkg: 'dnsmasq-full',
		alt_pkgs: [],
		group: 'dns_full',
		title: 'dnsmasq-full (nftset)',
		desc: 'Мгновенная блокировка поддоменов для отдельных устройств через nftset. Требует ручной замены пакета dnsmasq',
		one_click_safe: false,
		check_kind: 'dnsmasq_nftset',
		manual_cmd_opkg: 'opkg update && opkg remove dnsmasq && opkg install dnsmasq-full',
		manual_cmd_apk: 'apk update && apk del dnsmasq && apk add dnsmasq-full'
	},
	{
		pkg: 'sing-box',
		alt_pkgs: ['sing-box-tiny', 'podkop-engine', 'podkop-engine-slim', 'podkop-engine-full', 'sing-box-extended'],
		group: 'proxy_core',
		title: 'Прокси-ядро sing-box',
		desc: 'Ядро маршрутизации трафика (TUN/TPROXY, Clash API, Shadowsocks/VLESS/Hysteria/WARP)',
		one_click_safe: true,
		check_kind: 'bin',
		bins: ['/usr/bin/sing-box-extended', '/usr/bin/podkop-engine', '/usr/bin/sing-box', '/usr/sbin/sing-box', '/opt/bin/sing-box', '/opt/sing-box/sing-box'],
		variants: [
			{
				pkg: 'sing-box',
				label: 'full',
				title: 'Полная (full)',
				approx_kb: 40684,
				need_kb: 49152,
				note: 'Все протоколы: QUIC, uTLS, gVisor, WireGuard/WARP, Tailscale, ACME'
			},
			{
				pkg: 'sing-box-tiny',
				label: 'tiny',
				title: 'Компактная (tiny)',
				approx_kb: 29112,
				need_kb: 36864,
				note: 'Для роутеров с малым flash: TUN/TPROXY, QUIC, uTLS, Clash API; без WireGuard-outbound (WARP), Tailscale и ACME'
			}
		]
	},
	{
		pkg: 'kmod-tun',
		alt_pkgs: [],
		group: 'proxy_core',
		title: 'Модуль ядра TUN',
		desc: 'Виртуальный сетевой интерфейс для перехвата сетевого трафика',
		one_click_safe: true,
		check_kind: 'kmod_all',
		kmods: ['tun']
	},
	{
		pkg: 'kmod-nft-tproxy',
		alt_pkgs: [],
		group: 'proxy_core',
		title: 'Модуль nftables TPROXY',
		desc: 'Прозрачный прокси-перехват TCP/UDP без накладных расходов TUN/userspace',
		one_click_safe: true,
		check_kind: 'kmod_all',
		kmods: ['nft_tproxy']
	},
	{
		pkg: 'kmod-nft-socket',
		alt_pkgs: [],
		group: 'proxy_core',
		title: 'Модуль nftables socket',
		desc: 'Быстрое сопоставление существующих сокетов для TPROXY',
		one_click_safe: true,
		check_kind: 'kmod_all',
		kmods: ['nft_socket']
	},
	{
		pkg: 'ca-bundle',
		alt_pkgs: ['ca-certificates'],
		group: 'proxy_core',
		title: 'Системные SSL/TLS сертификаты',
		desc: 'Необходимы для защищённых соединений DoH, подписок и прокси узлов',
		one_click_safe: true,
		check_kind: 'file',
		path: '/etc/ssl/certs/ca-certificates.crt'
	},
	{
		pkg: 'curl',
		alt_pkgs: [],
		group: 'proxy_core',
		title: 'Утилита curl',
		desc: 'Загрузка подписок, правил гео-баз и проверка узлов',
		one_click_safe: true,
		check_kind: 'bin',
		bins: ['/usr/bin/curl', '/bin/curl', '/opt/bin/curl']
	},
	{
		pkg: 'truba-proxy',
		alt_pkgs: [],
		group: 'proxy_core',
		title: 'Оркестратор truba-proxy',
		desc: 'Управляющий сервис маршрутизации, правил, портов и DNS',
		one_click_safe: false,
		check_kind: 'file',
		path: '/usr/libexec/truba_proxy.uc',
		manual_cmd_opkg: 'opkg update && opkg install truba-proxy',
		manual_cmd_apk: 'apk update && apk add --allow-untrusted truba-proxy'
	},
	{
		pkg: 'kmod-wireguard',
		alt_pkgs: [],
		group: 'vpn_core',
		title: 'Модуль ядра WireGuard',
		desc: 'Ядерный драйвер WireGuard для высокопроизводительных VPN-туннелей',
		one_click_safe: true,
		check_kind: 'kmod_all',
		kmods: ['wireguard']
	},
	{
		pkg: 'wireguard-tools',
		alt_pkgs: [],
		group: 'vpn_core',
		title: 'Утилиты WireGuard (wg)',
		desc: 'CLI-утилита wg для генерации ключей и диагностики туннелей',
		one_click_safe: true,
		check_kind: 'bin',
		bins: ['/usr/bin/wg', '/sbin/wg', '/usr/sbin/wg', '/bin/wg']
	},
	{
		pkg: 'kmod-amneziawg',
		alt_pkgs: [],
		group: 'vpn_core',
		title: 'Модуль ядра AmneziaWG',
		desc: 'Ядерный драйвер AmneziaWG с обфускацией пакетов против DPI (AWG 1.0–3.1)',
		one_click_safe: true,
		check_kind: 'kmod_all',
		kmods: ['amneziawg']
	},
	{
		pkg: 'amneziawg-tools',
		alt_pkgs: [],
		group: 'vpn_core',
		title: 'Утилиты AmneziaWG (awg)',
		desc: 'CLI-утилита awg и netifd-протокол amneziawg для OpenWrt',
		one_click_safe: true,
		check_kind: 'bin',
		bins: ['/usr/bin/awg', '/sbin/awg', '/usr/sbin/awg', '/bin/awg']
	},
	{
		pkg: 'openvpn-openssl',
		alt_pkgs: ['openvpn-mbedtls', 'openvpn-wolfssl'],
		group: 'vpn_core',
		title: 'OpenVPN (OpenSSL)',
		desc: 'Клиент и сервер OpenVPN для классических TCP/UDP VPN-подключений',
		one_click_safe: true,
		check_kind: 'bin',
		bins: ['/usr/sbin/openvpn', '/usr/bin/openvpn', '/sbin/openvpn', '/bin/openvpn']
	}
];

const ALLOWLIST_BY_PKG = {};
const GROUP_TITLE_MAP = {};
const PROTECTED_PKGS = {
	'ca-bundle': true,
	'curl': true
};
for (let i = 0; i < length(PKG_GROUPS); i++)
	GROUP_TITLE_MAP[PKG_GROUPS[i].id] = PKG_GROUPS[i].title;
for (let i = 0; i < length(PKG_CATALOG); i++)
	ALLOWLIST_BY_PKG[PKG_CATALOG[i].pkg] = PKG_CATALOG[i];

function is_spec_removable(spec) {
	if (type(spec) != 'object')
		return false;
	if (!spec.one_click_safe)
		return false;
	if (exists(PROTECTED_PKGS, spec.pkg))
		return false;
	return true;
}

function find_catalog_spec(raw_p) {
	if (exists(ALLOWLIST_BY_PKG, raw_p))
		return ALLOWLIST_BY_PKG[raw_p];
	for (let j = 0; j < length(PKG_CATALOG); j++) {
		let spec = PKG_CATALOG[j];
		if (type(spec.alt_pkgs) == 'array' && index(spec.alt_pkgs, raw_p) >= 0)
			return spec;
		let variants = (type(spec.variants) == 'array') ? spec.variants : [];
		for (let k = 0; k < length(variants); k++) {
			if (variants[k].pkg == raw_p)
				return spec;
		}
	}
	return null;
}

function detect_pkg_manager() {
	let apk_bin = find_bin(['/usr/bin/apk', '/sbin/apk', '/bin/apk', '/usr/sbin/apk']);
	if (apk_bin)
		return { type: 'apk', bin: apk_bin };
	let opkg_bin = find_bin(['/bin/opkg', '/usr/bin/opkg', '/sbin/opkg', '/usr/sbin/opkg']);
	if (opkg_bin)
		return { type: 'opkg', bin: opkg_bin };
	return { type: 'none', bin: null };
}

function read_installed_packages(pm) {
	let installed = {};
	if (!pm || pm.type == 'none')
		return installed;

	if (pm.type == 'apk') {
		let raw = fs.readfile('/lib/apk/db/installed');
		if (raw && trim(raw) != '') {
			let lines = split(raw, '\n');
			for (let i = 0; i < length(lines); i++) {
				let l = trim(lines[i]);
				if (substr(l, 0, 2) == 'P:') {
					let pn = trim(substr(l, 2));
					if (pn != '')
						installed[pn] = true;
				}
			}
			if (length(keys(installed)) > 0)
				return installed;
		}
		if (pm.bin) {
			let out = run_cmd(pm.bin + ' info 2>/dev/null');
			if (out) {
				let lines = split(out, '\n');
				for (let i = 0; i < length(lines); i++) {
					let l = trim(lines[i]);
					if (l == '') continue;
					let sp = index(l, ' ');
					let pn = (sp > 0) ? substr(l, 0, sp) : l;
					if (pn != '')
						installed[pn] = true;
				}
			}
		}
		return installed;
	}

	if (pm.type == 'opkg') {
		let raw = fs.readfile('/usr/lib/opkg/status');
		if (raw && trim(raw) != '') {
			let lines = split(raw, '\n');
			let cur_pkg = '';
			let cur_inst = false;
			let commit = function() {
				if (cur_pkg != '' && cur_inst)
					installed[cur_pkg] = true;
				cur_pkg = '';
				cur_inst = false;
			};
			for (let i = 0; i < length(lines); i++) {
				let l = trim(lines[i]);
				if (l == '') {
					commit();
					continue;
				}
				if (substr(l, 0, 8) == 'Package:') {
					cur_pkg = trim(substr(l, 8));
				} else if (substr(l, 0, 7) == 'Status:') {
					let st = lc(trim(substr(l, 7)));
					cur_inst = (index(st, ' installed') >= 0 || substr(st, length(st) - 9) == 'installed') &&
						index(st, 'not-installed') < 0 && index(st, 'deinstall') < 0;
				}
			}
			commit();
			if (length(keys(installed)) > 0)
				return installed;
		}
		if (pm.bin) {
			let out = run_cmd(pm.bin + ' list-installed 2>/dev/null');
			if (out) {
				let lines = split(out, '\n');
				for (let i = 0; i < length(lines); i++) {
					let l = trim(lines[i]);
					if (l == '') continue;
					let parts = split(l, /[ \t]+/);
					if (length(parts) >= 1 && parts[0] != '')
						installed[parts[0]] = true;
				}
			}
		}
	}
	return installed;
}

function check_kmod_avail(mod_name, proc_mods, kver, modules_builtin, modules_dep, modprobe_bin) {
	if (fs.stat('/sys/module/' + mod_name) != null)
		return true;
	if (proc_mods) {
		let lines = split(proc_mods, '\n');
		let pfx = mod_name + ' ';
		let pfx_len = length(pfx);
		for (let i = 0; i < length(lines); i++) {
			if (substr(lines[i], 0, pfx_len) == pfx)
				return true;
		}
	}
	if (kver && kver != '') {
		let exts = ['.ko', '.ko.gz', '.ko.xz', '.ko.zst'];
		for (let i = 0; i < length(exts); i++) {
			if (fs.access('/lib/modules/' + kver + '/' + mod_name + exts[i], 'r'))
				return true;
		}
		let needle = '/' + mod_name + '.ko';
		if (modules_builtin && index(modules_builtin, needle) >= 0)
			return true;
		if (modules_dep && index(modules_dep, needle) >= 0)
			return true;
	}
	if (modprobe_bin && system([modprobe_bin, '-n', '-q', mod_name]) == 0)
		return true;
	return false;
}

function check_dnsmasq_nftset() {
	let bin = find_bin(['/usr/sbin/dnsmasq', '/sbin/dnsmasq', '/usr/bin/dnsmasq', '/bin/dnsmasq']);
	if (!bin)
		return { bin: null, supported: false };
	let out = run_cmd(bin + ' --version 2>/dev/null');
	if (!out)
		return { bin: bin, supported: false };
	let m = match(out, /(^|[^a-zA-Z0-9_-])nftset([^a-zA-Z0-9_-]|$)/);
	let no_m = match(out, /no-nftset/);
	return { bin: bin, supported: (m != null && no_m == null) };
}

function run_cmd_with_status(cmd) {
	let p = fs.popen(cmd + ' 2>&1', 'r');
	if (!p)
		return { rc: -1, out: 'popen failed: ' + cmd };
	let out = p.read('all') || '';
	let rc = p.close();
	return { rc: rc, out: out };
}

function flash_space_kb() {
	let probe = fs.access('/overlay', 'r') ? '/overlay' : '/';
	let out = run_cmd('df -k ' + sh_quote(probe) + ' 2>/dev/null') || '';
	let lines = split(trim(out), '\n');
	if (length(lines) < 2)
		return { total_kb: 0, free_kb: 0 };
	let cols = split(trim(lines[length(lines) - 1]), /[ \t]+/);
	if (length(cols) >= 4 && match(cols[1], /^[0-9]+$/) && match(cols[3], /^[0-9]+$/))
		return { total_kb: int(cols[1]), free_kb: int(cols[3]) };
	return { total_kb: 0, free_kb: 0 };
}

// Picks the recommended install variant for a catalog entry.
// Variants are ordered default-first, smallest-last: when the default does not
// fit into the free flash, the first fitting (smaller) variant wins; if nothing
// fits, the smallest one is still recommended as the only realistic option.
function pick_recommended_variant(spec, free_kb) {
	let vs = (type(spec) == 'object' && type(spec.variants) == 'array') ? spec.variants : [];
	if (length(vs) == 0)
		return null;
	if (free_kb > 0 && free_kb < int(vs[0].need_kb || 0)) {
		for (let i = 1; i < length(vs); i++) {
			if (free_kb >= int(vs[i].need_kb || 0))
				return vs[i];
		}
		return vs[length(vs) - 1];
	}
	return vs[0];
}

function build_variant_states(spec, installed_db, pm, free_kb) {
	let out = [];
	let vs = (type(spec) == 'object' && type(spec.variants) == 'array') ? spec.variants : [];
	if (length(vs) == 0)
		return out;
	let rec = pick_recommended_variant(spec, free_kb);
	for (let i = 0; i < length(vs); i++) {
		let v = vs[i];
		let need = int(v.need_kb || 0);
		push(out, {
			pkg: v.pkg,
			label: v.label || v.pkg,
			title: v.title || v.pkg,
			note: v.note || '',
			approx_kb: int(v.approx_kb || 0),
			need_kb: need,
			installed: exists(installed_db, v.pkg) ? true : false,
			fits: (free_kb > 0 && need > 0) ? (free_kb >= need) : null,
			recommended: (rec != null && rec.pkg == v.pkg) ? true : false,
			manual_cmd_opkg: 'opkg update && opkg install ' + v.pkg,
			manual_cmd_apk: 'apk update && apk add ' + v.pkg,
			manual_cmd: (pm.type == 'apk') ? ('apk update && apk add ' + v.pkg) : ('opkg update && opkg install ' + v.pkg)
		});
	}
	return out;
}

function get_system_packages() {
	let pm = detect_pkg_manager();
	let kver = read_trimmed('/proc/sys/kernel/osrelease') || '';
	if (kver == '') {
		let uname_out = run_cmd('uname -r 2>/dev/null');
		if (uname_out)
			kver = trim(uname_out);
	}
	let installed_db = read_installed_packages(pm);
	let proc_mods = fs.readfile('/proc/modules');
	let modules_builtin = (kver != '') ? fs.readfile('/lib/modules/' + kver + '/modules.builtin') : null;
	let modules_dep = (kver != '') ? fs.readfile('/lib/modules/' + kver + '/modules.dep') : null;
	let modprobe_bin = find_bin(['/sbin/modprobe', '/usr/sbin/modprobe', '/bin/modprobe', '/usr/bin/modprobe']);
	let dnsmasq_chk = check_dnsmasq_nftset();
	let qos_st = invoke_qos('status') || {};
	let flash = flash_space_kb();

	let components = [];
	let groups_map = {};
	for (let i = 0; i < length(PKG_GROUPS); i++) {
		groups_map[PKG_GROUPS[i].id] = {
			id: PKG_GROUPS[i].id,
			title: PKG_GROUPS[i].title,
			components: []
		};
	}

	let tc_ok = false;
	let sched_core_ok = false;

	for (let i = 0; i < length(PKG_CATALOG); i++) {
		let spec = PKG_CATALOG[i];
		let matched_pkg = null;
		if (exists(installed_db, spec.pkg)) {
			matched_pkg = spec.pkg;
		} else if (type(spec.alt_pkgs) == 'array') {
			for (let j = 0; j < length(spec.alt_pkgs); j++) {
				if (exists(installed_db, spec.alt_pkgs[j])) {
					matched_pkg = spec.alt_pkgs[j];
					break;
				}
			}
		}

		let runtime_ok = false;
		let runtime_detail = '';
		let missing_kmods = [];

		if (spec.check_kind == 'bin') {
			let b = find_bin(spec.bins);
			if (b) {
				runtime_ok = true;
				runtime_detail = 'Найден: ' + b;
			} else {
				runtime_ok = false;
				runtime_detail = 'Бинарный файл не найден';
			}
		} else if (spec.check_kind == 'kmod_all') {
			let avail = [];
			for (let k = 0; k < length(spec.kmods); k++) {
				let km = spec.kmods[k];
				if (check_kmod_avail(km, proc_mods, kver, modules_builtin, modules_dep, modprobe_bin))
					push(avail, km);
				else
					push(missing_kmods, km);
			}
			runtime_ok = (length(missing_kmods) == 0);
			if (runtime_ok)
				runtime_detail = (length(avail) > 1 ? 'Модули доступны: ' : 'Модуль доступен: ') + join(', ', avail);
			else
				runtime_detail = (length(missing_kmods) > 1 ? 'Отсутствуют модули: ' : 'Отсутствует модуль: ') + join(', ', missing_kmods);
		} else if (spec.check_kind == 'dnsmasq_nftset') {
			runtime_ok = dnsmasq_chk.supported ? true : false;
			if (runtime_ok)
				runtime_detail = 'dnsmasq поддерживает nftset';
			else if (dnsmasq_chk.bin)
				runtime_detail = 'Текущий dnsmasq собран без поддержки nftset';
			else
				runtime_detail = 'dnsmasq не найден';
		} else if (spec.check_kind == 'file') {
			let f_ok = (spec.path && (fs.stat(spec.path) != null || fs.access(spec.path, 'r')));
			runtime_ok = f_ok ? true : false;
			if (runtime_ok)
				runtime_detail = 'Файл найден: ' + spec.path;
			else
				runtime_detail = 'Файл не найден: ' + spec.path;
		}

		let installed = (pm.type != 'none') ? ((matched_pkg != null) || runtime_ok) : runtime_ok;

		if (spec.pkg == 'tc-tiny')
			tc_ok = runtime_ok;
		else if (spec.pkg == 'kmod-sched-core')
			sched_core_ok = runtime_ok;

		let manual_opkg = spec.manual_cmd_opkg || ('opkg update && opkg install ' + spec.pkg);
		let manual_apk = spec.manual_cmd_apk || ('apk update && apk add ' + spec.pkg);
		let manual_cmd = (pm.type == 'apk') ? manual_apk : manual_opkg;

		let entry = {
			pkg: spec.pkg,
			alt_pkgs: spec.alt_pkgs || [],
			group: spec.group,
			group_title: GROUP_TITLE_MAP[spec.group] || spec.group,
			title: spec.title,
			desc: spec.desc,
			installed: installed ? true : false,
			installed_pkg: matched_pkg,
			runtime_ok: runtime_ok ? true : false,
			runtime_detail: runtime_detail,
			missing_kmods: missing_kmods,
			one_click_safe: spec.one_click_safe ? true : false,
			removable: is_spec_removable(spec) ? true : false,
			manual_cmd: manual_cmd,
			manual_cmd_opkg: manual_opkg,
			manual_cmd_apk: manual_apk
		};

		let vstates = build_variant_states(spec, installed_db, pm, flash.free_kb);
		if (length(vstates) > 0)
			entry.variants = vstates;

		push(components, entry);
		if (exists(groups_map, spec.group))
			push(groups_map[spec.group].components, entry);
	}

	let groups = [];
	for (let i = 0; i < length(PKG_GROUPS); i++)
		push(groups, groups_map[PKG_GROUPS[i].id]);

	let qos_ready = (qos_st.qos_engine_active == 'tc_htb') || (tc_ok && sched_core_ok);

	return {
		ok: true,
		schema_version: SCHEMA_VERSION,
		pkg_manager: pm.type,
		pkg_bin: pm.bin,
		kver: kver,
		flash_free_kb: flash.free_kb,
		flash_total_kb: flash.total_kb,
		qos_ready: qos_ready ? true : false,
		qos_status: {
			qos_engine_configured: qos_st.qos_engine_configured || 'auto',
			qos_engine_active: qos_st.qos_engine_active || 'nft_police',
			qos_fallback_reason: exists(qos_st, 'qos_fallback_reason') ? qos_st.qos_fallback_reason : null,
			has_tc: qos_st.has_tc ? true : false,
			has_htb: qos_st.has_htb ? true : false,
			has_fq_codel: qos_st.has_fq_codel ? true : false,
			has_cake: qos_st.has_cake ? true : false,
			has_cls_fw: qos_st.has_cls_fw ? true : false
		},
		groups: groups,
		components: components
	};
}

function install_system_packages(packages_arg, group_arg, update_index) {
	let pm = detect_pkg_manager();
	if (pm.type == 'none' || !pm.bin) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			error: 'no_pkg_manager',
			message: 'Пакетный менеджер apk или opkg не найден на системе',
			pkg_manager: 'none',
			requested: [],
			installed_ok: [],
			failed: [],
			output_log: '',
			packages_state: get_system_packages()
		};
	}

	let target_pkgs = [];
	let target_base = {};
	let seen = {};
	let add_validated = function(pname) {
		let base_name = pname;
		let variant_name = null;
		let at_pos = index(pname, '@');
		if (at_pos > 0) {
			base_name = substr(pname, 0, at_pos);
			variant_name = substr(pname, at_pos + 1);
		}
		let spec = exists(ALLOWLIST_BY_PKG, base_name) ? ALLOWLIST_BY_PKG[base_name] : null;
		if (!spec && variant_name == null) {
			// Allow passing a variant package name directly (e.g. 'sing-box-tiny')
			for (let i = 0; i < length(PKG_CATALOG); i++) {
				let cvs = (type(PKG_CATALOG[i].variants) == 'array') ? PKG_CATALOG[i].variants : [];
				for (let j = 0; j < length(cvs); j++) {
					if (cvs[j].pkg == base_name) {
						spec = PKG_CATALOG[i];
						variant_name = base_name;
						break;
					}
				}
				if (spec)
					break;
			}
		}
		if (!spec)
			return { ok: false, error: 'disallowed_package', message: 'Пакет не входит в белый список: ' + pname };
		if (!spec.one_click_safe) {
			let hint = (pm.type == 'apk') ? spec.manual_cmd_apk : spec.manual_cmd_opkg;
			return {
				ok: false,
				error: 'disallowed_package',
				message: 'Пакет ' + spec.pkg + ' требует ручной установки в консоли: ' + hint
			};
		}
		let install_pkg = spec.pkg;
		if (variant_name != null && variant_name != '') {
			let cvs = (type(spec.variants) == 'array') ? spec.variants : [];
			let v_ok = false;
			for (let j = 0; j < length(cvs); j++) {
				if (cvs[j].pkg == variant_name) {
					v_ok = true;
					break;
				}
			}
			if (!v_ok)
				return { ok: false, error: 'disallowed_package', message: 'Неизвестный вариант пакета ' + spec.pkg + ': ' + variant_name };
			install_pkg = variant_name;
		}
		if (!exists(seen, spec.pkg)) {
			seen[spec.pkg] = true;
			push(target_pkgs, install_pkg);
			target_base[install_pkg] = spec.pkg;
		}
		return { ok: true };
	};

	let grp = (group_arg != null) ? trim('' + group_arg) : '';
	if (grp != '') {
		if (!exists(GROUP_TITLE_MAP, grp)) {
			return {
				ok: false,
				schema_version: SCHEMA_VERSION,
				error: 'disallowed_package',
				message: 'Неизвестная группа компонентов: ' + grp,
				pkg_manager: pm.type,
				requested: [],
				installed_ok: [],
				failed: [],
				output_log: '',
				packages_state: get_system_packages()
			};
		}
		for (let i = 0; i < length(PKG_CATALOG); i++) {
			let sp = PKG_CATALOG[i];
			if (sp.group == grp && sp.one_click_safe) {
				// For multi-variant components (e.g. sing-box) pick the variant
				// that fits the free flash instead of always the default one.
				let rec = pick_recommended_variant(sp, flash_space_kb().free_kb);
				add_validated(rec != null ? (sp.pkg + '@' + rec.pkg) : sp.pkg);
			}
		}
	}

	let req_list = [];
	if (type(packages_arg) == 'array') {
		req_list = packages_arg;
	} else if (type(packages_arg) == 'string' && trim(packages_arg) != '') {
		req_list = split(trim(packages_arg), /[, \t]+/);
	}

	for (let i = 0; i < length(req_list); i++) {
		let raw_p = trim('' + (req_list[i] || ''));
		if (raw_p == '')
			continue;
		let v = add_validated(raw_p);
		if (!v.ok) {
			return {
				ok: false,
				schema_version: SCHEMA_VERSION,
				error: v.error,
				message: v.message,
				pkg_manager: pm.type,
				requested: [],
				installed_ok: [],
				failed: [raw_p],
				output_log: '',
				packages_state: get_system_packages()
			};
		}
	}

	if (length(target_pkgs) == 0) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			error: 'no_packages',
			message: 'Не указаны пакеты для установки',
			pkg_manager: pm.type,
			requested: [],
			installed_ok: [],
			failed: [],
			output_log: '',
			packages_state: get_system_packages()
		};
	}

	let do_update = true;
	if (update_index === false || update_index === 0) {
		do_update = false;
	} else if (type(update_index) == 'string') {
		let ul = lc(trim(update_index));
		if (ul == '0' || ul == 'false' || ul == 'no' || ul == 'off')
			do_update = false;
	}

	let log_parts = [];
	if (do_update) {
		let ucmd = pm.bin + ' update';
		let ures = run_cmd_with_status(ucmd);
		push(log_parts, '$ ' + ucmd + ' (rc=' + ures.rc + ')\n' + trim(ures.out));
	}

	let qpkgs = [];
	for (let i = 0; i < length(target_pkgs); i++)
		push(qpkgs, sh_quote(target_pkgs[i]));

	let icmd = (pm.type == 'apk')
		? (pm.bin + ' add ' + join(' ', qpkgs))
		: (pm.bin + ' install ' + join(' ', qpkgs));
	let ires = run_cmd_with_status(icmd);
	push(log_parts, '$ ' + icmd + ' (rc=' + ires.rc + ')\n' + trim(ires.out));

	let modprobe_bin = find_bin(['/sbin/modprobe', '/usr/sbin/modprobe', '/bin/modprobe', '/usr/bin/modprobe']);
	if (modprobe_bin) {
		let mods = ['sch_htb', 'cls_fw', 'sch_fq_codel', 'ifb', 'sch_cake', 'tun', 'nft_tproxy', 'nft_socket', 'wireguard', 'amneziawg'];
		for (let i = 0; i < length(mods); i++)
			system([modprobe_bin, '-q', mods[i]]);
	}

	invoke_qos('apply');
	let pkg_state = get_system_packages();

	let by_pkg = {};
	for (let i = 0; i < length(pkg_state.components); i++)
		by_pkg[pkg_state.components[i].pkg] = pkg_state.components[i];

	let installed_ok = [];
	let failed = [];
	for (let i = 0; i < length(target_pkgs); i++) {
		let p = target_pkgs[i];
		let base = exists(target_base, p) ? target_base[p] : p;
		let st = exists(by_pkg, base) ? by_pkg[base] : null;
		if (st && (st.installed || st.runtime_ok))
			push(installed_ok, p);
		else
			push(failed, p);
	}

	let ok = (ires.rc == 0 && length(failed) == 0);
	let msg = ok
		? ('Установлено: ' + join(', ', installed_ok))
		: ('Установка завершилась с ошибкой' + (length(failed) > 0 ? (' (не удалось: ' + join(', ', failed) + ')') : ''));

	return {
		ok: ok,
		schema_version: SCHEMA_VERSION,
		pkg_manager: pm.type,
		requested: target_pkgs,
		installed_ok: installed_ok,
		failed: failed,
		exit_code: ires.rc,
		output_log: join('\n\n', log_parts),
		packages_state: pkg_state,
		message: msg
	};
}

function remove_system_packages(packages_arg) {
	let pm = detect_pkg_manager();
	if (pm.type == 'none' || !pm.bin) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			error: 'no_pkg_manager',
			message: 'Пакетный менеджер apk или opkg не найден на системе',
			pkg_manager: 'none',
			requested: [],
			removed_ok: [],
			failed: [],
			output_log: '',
			packages_state: get_system_packages()
		};
	}

	let req_list = [];
	if (type(packages_arg) == 'array') {
		req_list = packages_arg;
	} else if (type(packages_arg) == 'string' && trim(packages_arg) != '') {
		req_list = split(trim(packages_arg), /[, \t]+/);
	}

	let installed_before = read_installed_packages(pm);
	let target_pkgs = [];
	let seen = {};
	for (let i = 0; i < length(req_list); i++) {
		let raw_p = trim('' + (req_list[i] || ''));
		if (raw_p == '')
			continue;

		let spec = find_catalog_spec(raw_p);
		if (!spec) {
			return {
				ok: false,
				schema_version: SCHEMA_VERSION,
				error: 'disallowed_package',
				message: 'Пакет не входит в белый список: ' + raw_p,
				pkg_manager: pm.type,
				requested: [],
				removed_ok: [],
				failed: [raw_p],
				output_log: '',
				packages_state: get_system_packages()
			};
		}
		if (!is_spec_removable(spec)) {
			return {
				ok: false,
				schema_version: SCHEMA_VERSION,
				error: 'protected_package',
				message: 'Пакет защищён от удаления через панель: ' + raw_p,
				pkg_manager: pm.type,
				requested: [],
				removed_ok: [],
				failed: [raw_p],
				output_log: '',
				packages_state: get_system_packages()
			};
		}
		if (!exists(installed_before, raw_p)) {
			return {
				ok: false,
				schema_version: SCHEMA_VERSION,
				error: 'package_not_installed',
				message: 'Пакет не установлен: ' + raw_p,
				pkg_manager: pm.type,
				requested: [],
				removed_ok: [],
				failed: [raw_p],
				output_log: '',
				packages_state: get_system_packages()
			};
		}
		if (!exists(seen, raw_p)) {
			seen[raw_p] = true;
			push(target_pkgs, raw_p);
		}
	}

	if (length(target_pkgs) == 0) {
		return {
			ok: false,
			schema_version: SCHEMA_VERSION,
			error: 'no_packages',
			message: 'Не указаны пакеты для удаления',
			pkg_manager: pm.type,
			requested: [],
			removed_ok: [],
			failed: [],
			output_log: '',
			packages_state: get_system_packages()
		};
	}

	let qpkgs = [];
	for (let i = 0; i < length(target_pkgs); i++)
		push(qpkgs, sh_quote(target_pkgs[i]));
	let rcmd = (pm.type == 'apk')
		? (pm.bin + ' del --no-interactive ' + join(' ', qpkgs))
		: (pm.bin + ' remove ' + join(' ', qpkgs));
	let rres = run_cmd_with_status(rcmd);

	invoke_qos('apply');
	let pkg_state = get_system_packages();
	let installed_after = read_installed_packages(pm);
	let removed_ok = [];
	let failed = [];
	for (let i = 0; i < length(target_pkgs); i++) {
		let p = target_pkgs[i];
		if (!exists(installed_after, p))
			push(removed_ok, p);
		else
			push(failed, p);
	}

	let ok = (rres.rc == 0 && length(failed) == 0);
	return {
		ok: ok,
		schema_version: SCHEMA_VERSION,
		pkg_manager: pm.type,
		requested: target_pkgs,
		removed_ok: removed_ok,
		failed: failed,
		exit_code: rres.rc,
		output_log: '$ ' + rcmd + ' (rc=' + rres.rc + ')\n' + trim(rres.out),
		packages_state: pkg_state,
		message: ok
			? ('Удалено: ' + join(', ', removed_ok))
			: ('Удаление завершилось с ошибкой' + (length(failed) > 0 ? (' (не удалось: ' + join(', ', failed) + ')') : ''))
	};
}

export { get_system_packages, install_system_packages, remove_system_packages };
