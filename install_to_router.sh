#!/usr/bin/env bash
set -euo pipefail

TARGET="root@192.168.1.1"
ACTION="install"
ARCH=""
KEEP_CONFIG=0
NO_BUILD=0
NO_CACHE=0
REFRESH_SDK=0
UPDATE_FEEDS=0
WITH_TRUBA_PROXY=""
DISABLE_DNS_LOG=0
ASSUME_YES=0
SSH_EXTRA_OPTS=()

if [ -n "${SSH_OPTS:-}" ]; then
	# shellcheck disable=SC2206
	SSH_EXTRA_OPTS=(${SSH_OPTS})
fi

usage() {
	cat <<'EOF'
Usage: ./install_to_router.sh [root@<ROUTER_IP>] [options]

Always installs Observatory (+ companion daemon & truba-proxy) on OpenWrt 25.12+
via native .apk packages (apk add --allow-untrusted), starting from a clean
zero-config state by default.

Also supports complete removal ("под чистую") via --uninstall / --remove.

Modes:
  (default)             Clean install from .apk packages (wipes prior config/lists)
  --uninstall, --remove Completely uninstall Observatory & truba-proxy via apk del --purge,
                        removing all configs, subscriptions, routes, geo assets, caches,
                        nftables tables, hotplug hooks, cron jobs, and drop-ins

Install options:
  --arch <ARCH>         Target OpenWrt APK arch (e.g. aarch64_cortex-a53, x86_64).
                        Default: auto-detected from /etc/openwrt_release & /etc/apk/arch
  --no-build            Use already built .apk packages in dist/packages/ without
                        running ./build_packages.sh
  --no-cache            Disable persistent SDK Docker volume cache during build
  --refresh-sdk         Recreate cached SDK volume (fresh OpenWrt SDK download)
  --update-feeds        Force OpenWrt feeds update inside cached SDK before build
  --keep-config         Preserve existing /etc/config/observatory and /etc/config/truba_proxy
                        (default is a clean 0-config fresh installation)
  --purge-config        Alias for default clean 0-config mode
  --with-truba-proxy    Include truba-proxy .apk package (default: auto if truba-proxy/ exists)
  --no-truba-proxy      Exclude truba-proxy .apk package

Uninstall options:
  --disable-dns-log     Also delete dhcp.@dnsmasq[*].logqueries in UCI during uninstall
  --keep-config         Keep /etc/config/observatory and /etc/config/truba_proxy on uninstall
  -y, --yes             Skip confirmation prompt on uninstall

SSH options:
  -p, --port <PORT>     Custom SSH port (also honors SSH_OPTS env var)
  -i, --identity <KEY>  SSH private key path
  -h, --help            Show this help message

Examples:
  ./install_to_router.sh root@192.168.1.1
  ./install_to_router.sh root@192.168.1.1 --no-build
  ./install_to_router.sh root@192.168.1.1 --arch aarch64_cortex-a53 --no-build
  ./install_to_router.sh root@192.168.1.1 --keep-config
  ./install_to_router.sh root@192.168.1.1 --uninstall
  ./install_to_router.sh root@192.168.1.1 --uninstall -y
EOF
}

while [ $# -gt 0 ]; do
	case "$1" in
		--uninstall|--remove|uninstall|remove)
			ACTION="uninstall"
			;;
		--arch)
			[ $# -ge 2 ] || { echo "ERROR: --arch requires a value" >&2; exit 1; }
			ARCH="$2"
			shift
			;;
		--keep-config)
			KEEP_CONFIG=1
			;;
		--purge-config)
			KEEP_CONFIG=0
			;;
		--with-truba-proxy)
			WITH_TRUBA_PROXY=1
			;;
		--no-truba-proxy)
			WITH_TRUBA_PROXY=0
			;;
		--no-build)
			NO_BUILD=1
			;;
		--no-cache)
			NO_CACHE=1
			;;
		--refresh-sdk)
			REFRESH_SDK=1
			;;
		--update-feeds)
			UPDATE_FEEDS=1
			;;
		--disable-dns-log)
			DISABLE_DNS_LOG=1
			;;
		-y|--yes)
			ASSUME_YES=1
			;;
		-p|--port)
			[ $# -ge 2 ] || { echo "ERROR: $1 requires a port number" >&2; exit 1; }
			SSH_EXTRA_OPTS+=(-p "$2")
			shift
			;;
		-i|--identity)
			[ $# -ge 2 ] || { echo "ERROR: $1 requires a key path" >&2; exit 1; }
			SSH_EXTRA_OPTS+=(-i "$2")
			shift
			;;
		-h|--help)
			usage
			exit 0
			;;
		-*)
			echo "ERROR: Unknown option: $1" >&2
			usage >&2
			exit 1
			;;
		*)
			TARGET="$1"
			;;
	esac
	shift
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DIST_DIR="${SCRIPT_DIR}/dist/packages"
TRUBA_DIR="${SCRIPT_DIR}/truba-proxy"

if [ -z "${WITH_TRUBA_PROXY}" ]; then
	if [ -d "${TRUBA_DIR}" ]; then
		WITH_TRUBA_PROXY=1
	else
		WITH_TRUBA_PROXY=0
	fi
fi

STAGE_DIR="$(mktemp -d /tmp/obs_deploy.XXXXXX)"
SSH_CTL="${STAGE_DIR}/ssh.ctl"

cleanup() {
	if [ -S "${SSH_CTL}" ]; then
		ssh -o ControlPath="${SSH_CTL}" -O exit "${SSH_EXTRA_OPTS[@]}" "${TARGET}" >/dev/null 2>&1 || true
	fi
	rm -rf "${STAGE_DIR}"
}
trap cleanup EXIT
chmod 700 "${STAGE_DIR}"

SSH_BASE=(ssh -o ControlMaster=auto -o "ControlPath=${SSH_CTL}" -o ControlPersist=600 "${SSH_EXTRA_OPTS[@]}")

# Shared remote cleanup routine (runs both on --uninstall and before clean APK install)
write_cleanup_snippet() {
	cat <<'CLEANUP_EOF'
reap_wedged_truba_helpers() {
	for _p in /proc/[0-9]*/cmdline; do
		[ -r "$_p" ] || continue
		_pid="${_p#/proc/}"; _pid="${_pid%%/*}"
		[ "$_pid" = "$$" ] && continue
		_cmd="$(tr '\000' ' ' < "$_p" 2>/dev/null || true)"
		case "$_cmd" in
			sh\ *|ash\ *|/bin/sh\ *|/bin/ash\ *) continue ;;
			*"truba_proxy.uc diagnostics"*|*"sing-box"*" rule-set decompile --output /dev/stdout "*)
				kill -9 "$_pid" 2>/dev/null || true
				;;
		esac
	done
}

restart_rpcd_cleanly() {
	reap_wedged_truba_helpers
	/etc/init.d/rpcd restart </dev/null
}

cleanup_observatory_stack() {
	local keep_cfg="${1:-0}"
	local disable_dns_log="${2:-0}"

	# 1. Stop services and clear active QoS / proxy nftables & policy routing
	if [ -x /etc/init.d/observatory_d ]; then
		/etc/init.d/observatory_d stop </dev/null >/dev/null 2>&1 || true
		/etc/init.d/observatory_d disable </dev/null >/dev/null 2>&1 || true
	fi
	killall observatory_d 2>/dev/null || true

	if [ -x /etc/init.d/super_monitor_d ]; then
		/etc/init.d/super_monitor_d stop </dev/null >/dev/null 2>&1 || true
		/etc/init.d/super_monitor_d disable </dev/null >/dev/null 2>&1 || true
	fi
	killall super_monitor_d 2>/dev/null || true

	if [ -x /usr/libexec/observatory_qos.uc ] && command -v ucode >/dev/null 2>&1; then
		ucode /usr/libexec/observatory_qos.uc clear </dev/null >/dev/null 2>&1 || true
	fi
	if [ -x /usr/libexec/super_monitor_qos.uc ] && command -v ucode >/dev/null 2>&1; then
		ucode /usr/libexec/super_monitor_qos.uc clear </dev/null >/dev/null 2>&1 || true
	fi

	if [ -x /usr/libexec/truba_proxy.uc ] && command -v ucode >/dev/null 2>&1; then
		ucode /usr/libexec/truba_proxy.uc restore </dev/null >/dev/null 2>&1 || true
	fi
	if [ -x /etc/init.d/truba_proxy ]; then
		/etc/init.d/truba_proxy stop </dev/null >/dev/null 2>&1 || true
		/etc/init.d/truba_proxy disable </dev/null >/dev/null 2>&1 || true
	fi

	# Fallback nftables & policy-routing cleanup if restore script was missing
	if command -v nft >/dev/null 2>&1; then
		nft delete table inet observatory_qos 2>/dev/null || true
		nft delete table inet super_monitor_qos 2>/dev/null || true
		nft delete table inet truba_proxy 2>/dev/null || true
		for ch in input forward; do
			nft -a list chain inet fw4 "$ch" 2>/dev/null | grep 'comment "truba_proxy_tun"' | while read -r line; do
				h="$(printf '%s\n' "$line" | sed -n 's/.* handle \([0-9][0-9]*\).*/\1/p')"
				[ -n "$h" ] && nft delete rule inet fw4 "$ch" handle "$h" 2>/dev/null || true
			done
		done
	fi
	if command -v ip >/dev/null 2>&1; then
		for fam in -4 -6; do
			ip "$fam" rule show 2>/dev/null | grep 'lookup 105' | while read -r line; do
				pref="$(printf '%s\n' "$line" | cut -d: -f1)"
				[ -n "$pref" ] && ip "$fam" rule del pref "$pref" 2>/dev/null || true
			done
			ip "$fam" route flush table 105 2>/dev/null || true
		done
	fi

	# 2. Remove cron jobs
	if [ -f /etc/crontabs/root ] && grep -qE 'observatory_qos\.uc|super_monitor_qos\.uc|truba_proxy\.uc' /etc/crontabs/root; then
		sed -i -E '/observatory_qos\.uc|super_monitor_qos\.uc|truba_proxy\.uc/d' /etc/crontabs/root
		/etc/init.d/cron reload </dev/null >/dev/null 2>&1 || true
	fi

	# 3. Preserve configs ONLY if --keep-config was explicitly requested
	rm -f /tmp/obs_saved_observatory.conf /tmp/obs_saved_truba_proxy.conf 2>/dev/null || true
	if [ "$keep_cfg" = "1" ]; then
		[ -s /etc/config/observatory ] && cp /etc/config/observatory /tmp/obs_saved_observatory.conf 2>/dev/null || true
		[ -s /etc/config/truba_proxy ] && cp /etc/config/truba_proxy /tmp/obs_saved_truba_proxy.conf 2>/dev/null || true
	fi

	# 4. Uninstall installed packages via apk del --purge (only currently installed ones!)
	if command -v apk >/dev/null 2>&1; then
		TO_DEL=""
		for pkg in truba-proxy luci-app-observatory observatory-daemon luci-app-super-monitor super-monitor-daemon; do
			if apk info -e "$pkg" >/dev/null 2>&1; then
				TO_DEL="${TO_DEL} ${pkg}"
			fi
		done
		if [ -n "$TO_DEL" ]; then
			echo "==> Removing installed apk packages:${TO_DEL}..."
			apk del --purge --network=no $TO_DEL </dev/null 2>/dev/null || apk del --purge $TO_DEL </dev/null || true
		fi
		# Scrub any orphaned world pins left by interrupted local-apk runs
		if [ -f /etc/apk/world ] && grep -qE '^(truba-proxy|luci-app-observatory|observatory-daemon|luci-app-super-monitor|super-monitor-daemon)([=<>~].*)?$' /etc/apk/world; then
			sed -i -E '/^(truba-proxy|luci-app-observatory|observatory-daemon|luci-app-super-monitor|super-monitor-daemon)([=<>~].*)?$/d' /etc/apk/world
		fi
	fi
	if command -v opkg >/dev/null 2>&1; then
		opkg remove truba-proxy luci-app-observatory observatory-daemon luci-app-super-monitor super-monitor-daemon </dev/null >/dev/null 2>&1 || true
	fi

	# 5. Wipe all files, drop-ins, runtime state, geo storage, caches, and legacy leftovers
	HIST_PATH="$(uci -q get observatory.settings.history_path 2>/dev/null || true)"
	rm -rf \
		/www/luci-static/resources/view/observatory \
		/www/luci-static/resources/observatory \
		/www/observatory \
		/www/cgi-bin/observatory_api \
		/usr/sbin/observatory_d \
		/etc/init.d/observatory_d \
		/etc/sysctl.d/99-observatory.conf \
		/usr/share/rpcd/ucode/observatory.uc \
		/usr/share/ucode/observatory \
		/usr/libexec/observatory_qos.uc \
		/usr/libexec/observatory_vpn_worker.uc \
		/usr/share/luci/menu.d/luci-app-observatory.json \
		/usr/share/rpcd/acl.d/luci-app-observatory.json \
		/etc/init.d/truba_proxy \
		/etc/hotplug.d/iface/95-truba-proxy \
		/etc/hotplug.d/firewall/95-truba-proxy \
		/usr/libexec/truba_proxy.uc \
		/usr/share/rpcd/acl.d/truba-proxy.json \
		/usr/share/rpcd/ucode/truba_proxy.uc \
		/usr/share/ucode/truba_proxy \
		/usr/share/truba-proxy \
		/tmp/observatory_state.json \
		/tmp/observatory_proxy_meta.json \
		/tmp/observatory_ping_cache.json \
		/tmp/observatory_qos* \
		/tmp/observatory_tc* \
		/tmp/observatory_dom_* \
		/tmp/observatory_vpn* \
		/tmp/dnsmasq*.d/observatory_dns.conf \
		/tmp/dnsmasq*.d/observatory_block.conf \
		/etc/dnsmasq.d/observatory_dns.conf \
		/etc/dnsmasq.d/observatory_block.conf \
		/tmp/truba_proxy* \
		/tmp/dnsmasq*.d/truba_proxy_dns.conf \
		/etc/dnsmasq.d/truba_proxy_dns.conf \
		/www/luci-static/resources/view/super_monitor \
		/www/luci-static/resources/super_monitor \
		/www/super_monitor \
		/www/cgi-bin/sm_api \
		/usr/sbin/super_monitor_d \
		/etc/init.d/super_monitor_d \
		/usr/share/rpcd/ucode/super_monitor.uc \
		/usr/share/ucode/super_monitor \
		/usr/libexec/super_monitor_qos.uc \
		/usr/share/luci/menu.d/luci-app-super-monitor.json \
		/usr/share/rpcd/acl.d/luci-app-super-monitor.json \
		/etc/sysctl.d/99-super-monitor.conf \
		/tmp/dnsmasq*.d/super_monitor_dns.conf \
		/tmp/dnsmasq*.d/super_monitor_block.conf \
		/etc/dnsmasq.d/super_monitor_dns.conf \
		/etc/dnsmasq.d/super_monitor_block.conf \
		/tmp/super_monitor_* \
		/tmp/luci-indexcache* \
		/tmp/luci-modulecache/* 2>/dev/null || true

	if [ "$keep_cfg" != "1" ]; then
		echo "==> Purging configs, history, subscriptions, routes, and geo/ruleset storage (clean 0-state)..."
		rm -rf \
			/etc/config/observatory /etc/config/observatory.bak.* /etc/config/observatory.apk-new \
			/etc/observatory \
			/etc/config/truba_proxy /etc/config/truba_proxy.bak.* /etc/config/truba_proxy.apk-new \
			/etc/config/super_monitor /etc/config/super_monitor.bak.* \
			/tmp/.uci/observatory /tmp/.uci/truba_proxy /tmp/.uci/super_monitor \
			/etc/truba_proxy /etc/truba-proxy \
			/tmp/observatory_history.json /tmp/observatory_history.bin \
			/tmp/super_monitor_history* 2>/dev/null || true
		case "${HIST_PATH}" in
			/tmp/*|/etc/*|/mnt/*|/overlay/*)
				rm -f "${HIST_PATH}" "${HIST_PATH%.json}.bin" 2>/dev/null || true
				;;
		esac
	else
		echo "==> Preserving existing /etc/config/observatory and /etc/config/truba_proxy (--keep-config)..."
		[ -s /tmp/obs_saved_observatory.conf ] && cp /tmp/obs_saved_observatory.conf /etc/config/observatory && chmod 644 /etc/config/observatory 2>/dev/null || true
		[ -s /tmp/obs_saved_truba_proxy.conf ] && cp /tmp/obs_saved_truba_proxy.conf /etc/config/truba_proxy && chmod 644 /etc/config/truba_proxy 2>/dev/null || true
	fi
	rm -f /tmp/obs_saved_observatory.conf /tmp/obs_saved_truba_proxy.conf 2>/dev/null || true

	if [ "$disable_dns_log" = "1" ] && command -v uci >/dev/null 2>&1; then
		echo "==> Disabling dhcp.@dnsmasq[0].logqueries in UCI (--disable-dns-log)..."
		uci -q delete dhcp.@dnsmasq[0].logqueries 2>/dev/null || true
		uci commit dhcp 2>/dev/null || true
	fi
}
CLEANUP_EOF
}

# ==============================================================================
# UNINSTALL MODE (--uninstall / --remove)
# ==============================================================================
if [ "${ACTION}" = "uninstall" ]; then
	if [ "${ASSUME_YES}" -ne 1 ] && [ -t 0 ]; then
		echo "Target router : ${TARGET}"
		echo "Keep config   : $([ "${KEEP_CONFIG}" -eq 1 ] && echo yes || echo 'no (full clean wipe)')"
		echo "Disable DNS log in UCI: $([ "${DISABLE_DNS_LOG}" -eq 1 ] && echo yes || echo no)"
		printf "Proceed with completely removing Observatory & truba-proxy from %s? [y/N]: " "${TARGET}"
		read -r ans
		case "${ans}" in
			y|Y|yes|YES) ;;
			*)
				echo "Cancelled."
				exit 0
				;;
		esac
	fi

	REMOTE_UNINSTALL="${STAGE_DIR}/remote_uninstall.sh"
	{
		echo '#!/bin/sh'
		echo 'set -e'
		write_cleanup_snippet
		cat <<'UNINST_EOF'
echo "==> Uninstalling Observatory & truba-proxy cleanly (apk del --purge + full cleanup)..."
cleanup_observatory_stack "${KEEP_CONFIG:-0}" "${DISABLE_DNS_LOG:-0}"

echo "==> Restarting rpcd, uhttpd, and dnsmasq..."
restart_rpcd_cleanly
/etc/init.d/uhttpd restart </dev/null 2>/dev/null || true
/etc/init.d/dnsmasq restart </dev/null 2>/dev/null || true

sleep 1
FAIL=0
if command -v apk >/dev/null 2>&1; then
	for pkg in truba-proxy luci-app-observatory observatory-daemon; do
		if apk info -e "$pkg" >/dev/null 2>&1; then
			echo "WARN: apk package still installed: $pkg" >&2
			FAIL=1
		fi
	done
	[ "$FAIL" = "0" ] && echo "OK: all Observatory/truba-proxy apk packages removed"
fi
if ubus list 2>/dev/null | grep -qx 'luci.observatory'; then
	echo "WARN: luci.observatory is still listed in ubus" >&2
	FAIL=1
else
	echo "OK: luci.observatory removed from ubus"
fi
if ubus list 2>/dev/null | grep -qx 'luci.truba_proxy'; then
	echo "WARN: luci.truba_proxy is still listed in ubus" >&2
	FAIL=1
else
	echo "OK: luci.truba_proxy removed from ubus"
fi
if pidof observatory_d >/dev/null 2>&1 || pgrep observatory_d >/dev/null 2>&1; then
	echo "WARN: observatory_d process is still running" >&2
	FAIL=1
else
	echo "OK: observatory_d stopped and removed"
fi
if [ "${KEEP_CONFIG:-0}" != "1" ]; then
	for p in /etc/config/observatory /etc/config/truba_proxy /etc/truba_proxy /etc/hotplug.d/iface/95-truba-proxy /etc/hotplug.d/firewall/95-truba-proxy /www/cgi-bin/observatory_api; do
		if [ -e "$p" ]; then
			echo "WARN: leftover path still exists: $p" >&2
			FAIL=1
		fi
	done
	[ "$FAIL" = "0" ] && echo "OK: zero leftover configs, geo assets, or hooks"
fi
exit "$FAIL"
UNINST_EOF
	} > "${REMOTE_UNINSTALL}"

	echo "==> Uninstalling Observatory & truba-proxy from ${TARGET}..."
	"${SSH_BASE[@]}" "${TARGET}" "KEEP_CONFIG=${KEEP_CONFIG} DISABLE_DNS_LOG=${DISABLE_DNS_LOG} sh -s" < "${REMOTE_UNINSTALL}"
	echo ""
	echo "✅ Clean uninstall completed on ${TARGET}."
	echo "💡 Refresh LuCI in your browser with Ctrl+F5 to clear cached UI assets."
	exit 0
fi

# ==============================================================================
# INSTALL MODE (mandatory APK installation + clean 0-config default)
# ==============================================================================
ROUTER_TARGET=""
if [ -z "${ARCH}" ]; then
	echo "==> Detecting target OpenWrt APK architecture on ${TARGET}..."
	DETECT_OUT="$("${SSH_BASE[@]}" "${TARGET}" '
		if ! command -v apk >/dev/null 2>&1; then
			echo "__NO_APK__"
			exit 0
		fi
		a=""
		t=""
		if [ -r /etc/openwrt_release ]; then
			a="$( ( . /etc/openwrt_release 2>/dev/null && printf "%s" "$DISTRIB_ARCH" ) )"
			t="$( ( . /etc/openwrt_release 2>/dev/null && printf "%s" "$DISTRIB_TARGET" ) )"
		fi
		if [ -z "$a" ] && [ -r /etc/apk/arch ]; then
			a="$(awk "NF {print \$1; exit}" /etc/apk/arch 2>/dev/null || true)"
		fi
		if [ -z "$a" ]; then
			a="$(apk --print-arch 2>/dev/null | head -n 1 || true)"
		fi
		printf "%s|%s\n" "$a" "$t"
	')"
	DETECT_OUT="$(printf '%s' "${DETECT_OUT}" | tr -d '\r\n ')"
	if [ "${DETECT_OUT}" = "__NO_APK__" ]; then
		echo "ERROR: 'apk' was not found on ${TARGET}. This installer requires OpenWrt 25.12+ with apk." >&2
		exit 1
	fi
	IFS='|' read -r ARCH ROUTER_TARGET <<< "${DETECT_OUT}"
	if [ -z "${ARCH}" ]; then
		echo "ERROR: Could not detect OpenWrt APK architecture on ${TARGET}. Pass --arch <ARCH> explicitly." >&2
		exit 1
	fi
	if [ -n "${ROUTER_TARGET}" ]; then
		echo "    Detected router arch: ${ARCH} (target: ${ROUTER_TARGET})"
	else
		echo "    Detected router arch: ${ARCH}"
	fi
fi

if [ "${NO_BUILD}" -ne 1 ]; then
	BUILD_ARGS=(--arch "${ARCH}")
	[ "${NO_CACHE}" -eq 1 ] && BUILD_ARGS+=(--no-cache)
	[ "${REFRESH_SDK}" -eq 1 ] && BUILD_ARGS+=(--refresh-sdk)
	[ "${UPDATE_FEEDS}" -eq 1 ] && BUILD_ARGS+=(--update-feeds)
	if ! "${SCRIPT_DIR}/build_packages.sh" --list | awk 'NR>2 {print $1}' | grep -qx "${ARCH}"; then
		if [ -n "${ROUTER_TARGET}" ]; then
			SDK_TARGET="${ROUTER_TARGET//\//-}"
			echo "==> Arch '${ARCH}' is not in built-in table; using SDK target '${SDK_TARGET}' from DISTRIB_TARGET..."
			BUILD_ARGS+=(--sdk "${ARCH}=${SDK_TARGET}")
		fi
	fi
	echo "==> Building fresh .apk packages for ${ARCH} via ./build_packages.sh..."
	"${SCRIPT_DIR}/build_packages.sh" "${BUILD_ARGS[@]}"
fi

find_latest_apk() {
	local dir="$1"
	local pattern="$2"
	[ -d "${dir}" ] || return 1
	find "${dir}" -maxdepth 1 -type f -name "${pattern}" -print | LC_ALL=C sort | tail -n 1
}

LUCI_APK="$(find_latest_apk "${DIST_DIR}/all" 'luci-app-observatory*.apk' || true)"
DAEMON_APK="$(find_latest_apk "${DIST_DIR}/${ARCH}" 'observatory-daemon*.apk' || true)"
TRUBA_APK=""
if [ "${WITH_TRUBA_PROXY}" -eq 1 ]; then
	TRUBA_APK="$(find_latest_apk "${DIST_DIR}/all" 'truba-proxy*.apk' || true)"
fi

MISSING=0
if [ -z "${LUCI_APK}" ] || [ ! -f "${LUCI_APK}" ]; then
	echo "ERROR: Missing luci-app-observatory .apk in ${DIST_DIR}/all/" >&2
	MISSING=1
fi
if [ -z "${DAEMON_APK}" ] || [ ! -f "${DAEMON_APK}" ]; then
	echo "ERROR: Missing observatory-daemon .apk for arch '${ARCH}' in ${DIST_DIR}/${ARCH}/" >&2
	MISSING=1
fi
if [ "${WITH_TRUBA_PROXY}" -eq 1 ] && { [ -z "${TRUBA_APK}" ] || [ ! -f "${TRUBA_APK}" ]; }; then
	echo "ERROR: Missing truba-proxy .apk in ${DIST_DIR}/all/" >&2
	MISSING=1
fi
if [ "${MISSING}" -ne 0 ]; then
	echo "HINT: Build fresh packages first with: ./build_packages.sh --arch ${ARCH}" >&2
	exit 1
fi

calc_sha256() {
	local file="$1"
	if command -v sha256sum >/dev/null 2>&1; then
		sha256sum "${file}" | awk '{print $1}'
	elif command -v shasum >/dev/null 2>&1; then
		shasum -a 256 "${file}" | awk '{print $1}'
	else
		echo "ERROR: sha256sum or shasum is required locally" >&2
		exit 1
	fi
}

PKG_STAGE="${STAGE_DIR}/pkgs"
mkdir -p "${PKG_STAGE}"
cp "${LUCI_APK}" "${PKG_STAGE}/"
cp "${DAEMON_APK}" "${PKG_STAGE}/"
[ -n "${TRUBA_APK}" ] && cp "${TRUBA_APK}" "${PKG_STAGE}/"

: > "${STAGE_DIR}/SHA256SUMS"
echo "==> Staging .apk packages for ${TARGET} (arch=${ARCH}, keep_config=${KEEP_CONFIG}):"
for f in "${PKG_STAGE}"/*.apk; do
	bn="$(basename "${f}")"
	sz="$(wc -c < "${f}" | awk '{print $1}')"
	sum="$(calc_sha256 "${f}")"
	printf '%s  pkgs/%s\n' "${sum}" "${bn}" >> "${STAGE_DIR}/SHA256SUMS"
	echo "    + ${bn} (${sz} bytes, sha256:${sum:0:12}...)"
done

REMOTE_APPLY="${STAGE_DIR}/apply_apk.sh"
{
	echo '#!/bin/sh'
	echo 'set -e'
	echo 'trap '\''rm -rf /tmp/obs_apk'\'' EXIT'
	write_cleanup_snippet
	cat <<'APPLY_EOF'

if ! command -v apk >/dev/null 2>&1; then
	echo "ERROR: 'apk' package manager not found on router (OpenWrt 25.12+ required)." >&2
	exit 1
fi

chmod 755 / /etc /etc/init.d /etc/sysctl.d /usr /usr/libexec /usr/sbin /usr/share /www /var /tmp/run /var/run /var/run/ubus 2>/dev/null || true
chmod 1777 /tmp 2>/dev/null || true

echo "==> [1/4] Verifying staged .apk SHA-256 checksums..."
if command -v sha256sum >/dev/null 2>&1; then
	(cd /tmp/obs_apk && sha256sum -c SHA256SUMS)
else
	echo "    WARN: sha256sum not available on router; skipping checksum verification"
fi

echo "==> [2/4] Cleaning previous installation (keep_config=${KEEP_CONFIG:-0})..."
# Save configs (and FakeIP cache.db so LAN clients do not hit missing fakeip record) before cleanup if --keep-config was requested
rm -f /tmp/obs_keep_observatory.conf /tmp/obs_keep_truba_proxy.conf /tmp/obs_keep_cache.db 2>/dev/null || true
if [ "${KEEP_CONFIG:-0}" = "1" ]; then
	[ -s /etc/config/observatory ] && cp /etc/config/observatory /tmp/obs_keep_observatory.conf 2>/dev/null || true
	[ -s /etc/config/truba_proxy ] && cp /etc/config/truba_proxy /tmp/obs_keep_truba_proxy.conf 2>/dev/null || true
	[ -s /tmp/truba_proxy/cache.db ] && cp /tmp/truba_proxy/cache.db /tmp/obs_keep_cache.db 2>/dev/null || true
fi
cleanup_observatory_stack "${KEEP_CONFIG:-0}" 0

echo "==> [3/4] Installing .apk packages via apk add --allow-untrusted..."
APK_FILES=""
for f in /tmp/obs_apk/pkgs/*.apk; do
	[ -f "$f" ] && APK_FILES="${APK_FILES} ${f}"
done
if [ -z "$APK_FILES" ]; then
	echo "ERROR: No .apk files staged in /tmp/obs_apk/pkgs/" >&2
	exit 1
fi

# Refresh repo index if WAN is up so dependencies (libstdcpp, kmod-nft-tproxy, kmod-nft-socket, rpcd-mod-ucode) resolve cleanly
apk update </dev/null >/dev/null 2>&1 || true
if ! apk add --allow-untrusted --force-overwrite --force-reinstall $APK_FILES </dev/null; then
	echo "==> Online apk add failed (no WAN or feed unavailable); retrying offline (--network=no)..."
	apk add --allow-untrusted --force-overwrite --force-reinstall --network=no $APK_FILES </dev/null
fi

if [ "${KEEP_CONFIG:-0}" = "1" ]; then
	if [ -s /tmp/obs_keep_observatory.conf ]; then
		echo "==> Restoring preserved /etc/config/observatory (--keep-config)..."
		cp /tmp/obs_keep_observatory.conf /etc/config/observatory
		chmod 644 /etc/config/observatory 2>/dev/null || true
	fi
	if [ -s /tmp/obs_keep_truba_proxy.conf ]; then
		echo "==> Restoring preserved /etc/config/truba_proxy (--keep-config)..."
		cp /tmp/obs_keep_truba_proxy.conf /etc/config/truba_proxy
		chmod 644 /etc/config/truba_proxy 2>/dev/null || true
	fi
	if [ -s /tmp/obs_keep_cache.db ]; then
		mkdir -p /tmp/truba_proxy 2>/dev/null || true
		cp /tmp/obs_keep_cache.db /tmp/truba_proxy/cache.db 2>/dev/null || true
	fi
fi
rm -f /etc/config/observatory.apk-new /etc/config/truba_proxy.apk-new 2>/dev/null || true
rm -f /tmp/obs_keep_observatory.conf /tmp/obs_keep_truba_proxy.conf /tmp/obs_keep_cache.db 2>/dev/null || true

if [ -f /usr/libexec/observatory_vpn_worker.uc ]; then
	chmod 755 /usr/libexec/observatory_vpn_worker.uc 2>/dev/null || true
fi

echo "==> [4/4] Verifying installed packages, syntax, services, and clean config..."
for pkg in luci-app-observatory observatory-daemon; do
	if apk info -e "$pkg" >/dev/null 2>&1; then
		echo "    OK: apk installed -> $(apk info -e "$pkg" 2>/dev/null)"
	else
		echo "ERROR: apk package missing after install: $pkg" >&2
		exit 1
	fi
done
if [ "${WITH_TRUBA_PROXY:-1}" = "1" ]; then
	if apk info -e truba-proxy >/dev/null 2>&1; then
		echo "    OK: apk installed -> $(apk info -e truba-proxy 2>/dev/null)"
	else
		echo "ERROR: apk package missing after install: truba-proxy" >&2
		exit 1
	fi
fi

# Validate ucode entrypoints (transitively compiles imported modules)
if command -v ucode >/dev/null 2>&1; then
	echo "==> Checking ucode syntax..."
	ucode -c -o /dev/null /usr/share/rpcd/ucode/observatory.uc </dev/null || { echo "ERROR: ucode syntax check failed for observatory.uc" >&2; exit 1; }
	if [ -f /usr/libexec/observatory_vpn_worker.uc ]; then
		ucode -c -o /dev/null /usr/libexec/observatory_vpn_worker.uc </dev/null || { echo "ERROR: ucode syntax check failed for observatory_vpn_worker.uc" >&2; exit 1; }
	fi
	if [ -f /usr/share/rpcd/ucode/truba_proxy.uc ]; then
		ucode -c -o /dev/null /usr/share/rpcd/ucode/truba_proxy.uc </dev/null || { echo "ERROR: ucode syntax check failed for truba_proxy.uc" >&2; exit 1; }
	fi
	if [ -f /usr/libexec/truba_proxy.uc ]; then
		ucode -c -o /dev/null /usr/libexec/truba_proxy.uc </dev/null || { echo "ERROR: ucode syntax check failed for /usr/libexec/truba_proxy.uc" >&2; exit 1; }
	fi
	echo "    OK: ucode syntax check passed"
fi

# Verify clean 0-config state on fresh install
if [ "${KEEP_CONFIG:-0}" != "1" ] && [ -f /etc/config/truba_proxy ] && command -v uci >/dev/null 2>&1; then
	EXTRA_SECS="$(uci -q show truba_proxy 2>/dev/null | grep -E '=subscription$|=outbound$|=section$|=custom_ruleset$|=port_rule$|=client_policy$' | wc -l | awk '{print $1}')"
	if [ "${EXTRA_SECS:-0}" -ne 0 ]; then
		echo "ERROR: Expected clean 0-config truba_proxy, found ${EXTRA_SECS} leftover sections!" >&2
		exit 1
	fi
	echo "    OK: clean 0-config truba_proxy verified (0 subscriptions, 0 routes, 0 custom lists)"
fi

if [ -w /proc/sys/net/netfilter/nf_conntrack_acct ]; then
	echo 1 > /proc/sys/net/netfilter/nf_conntrack_acct
fi

rm -f /tmp/luci-indexcache* /tmp/luci-modulecache/* 2>/dev/null || true
restart_rpcd_cleanly
# Refresh ACLs of existing LuCI sessions: sessions created before the new
# packages otherwise keep their old (missing) luci.truba_proxy permissions.
if command -v ubus >/dev/null 2>&1; then
	for OBS_SESSION_ID in $(ubus -t 3 call session list 2>/dev/null | sed -n 's/.*"ubus_rpc_session"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | grep -v '^00000000000000000000000000000000$'); do
		if ubus -t 2 call session get "{\"ubus_rpc_session\":\"${OBS_SESSION_ID}\"}" 2>/dev/null | grep -q '"username"[[:space:]]*:[[:space:]]*"root"'; then
			ubus -t 2 call session grant "{\"ubus_rpc_session\":\"${OBS_SESSION_ID}\",\"scope\":\"ubus\",\"objects\":[[\"luci.observatory\",\"*\"],[\"luci.truba_proxy\",\"*\"]]}" >/dev/null 2>&1 || true
		fi
	done
fi
/etc/init.d/uhttpd restart </dev/null 2>/dev/null || true
/etc/init.d/dnsmasq restart </dev/null 2>/dev/null || true

DAEMON_PORT="$(uci -q get observatory.settings.daemon_port 2>/dev/null || true)"
case "$DAEMON_PORT" in
	''|*[!0-9]*) DAEMON_PORT=9095 ;;
esac
if [ "$DAEMON_PORT" -lt 1 ] || [ "$DAEMON_PORT" -gt 65535 ]; then
	DAEMON_PORT=9095
fi

DAEMON_HEALTHY=0
if [ -x /usr/sbin/observatory_d ] && [ -x /etc/init.d/observatory_d ]; then
	/etc/init.d/observatory_d enable </dev/null 2>/dev/null || true
	/etc/init.d/observatory_d restart </dev/null
	sleep 1
	HEALTH_OUT=""
	if command -v uclient-fetch >/dev/null 2>&1; then
		HEALTH_OUT="$(uclient-fetch -qO- -T 3 "http://127.0.0.1:${DAEMON_PORT}/api/health" 2>/dev/null || true)"
	elif command -v wget >/dev/null 2>&1; then
		HEALTH_OUT="$(wget -qO- -T 3 "http://127.0.0.1:${DAEMON_PORT}/api/health" 2>/dev/null || true)"
	fi
	case "$HEALTH_OUT" in
		*\"ok\":true*)
			DAEMON_HEALTHY=1
			echo "    OK: observatory_d healthy on :${DAEMON_PORT} -> $HEALTH_OUT"
			;;
		*)
			echo "WARN: observatory_d health check failed on :${DAEMON_PORT}; recent logs:"
			logread | grep -i "observatory_d" | tail -n 15 || true
			;;
	esac
fi

if [ -x /etc/init.d/truba_proxy ]; then
	/etc/init.d/truba_proxy enable </dev/null 2>/dev/null || true
	if command -v uci >/dev/null 2>&1 && [ -f /etc/config/truba_proxy ]; then
		TP_MIG="$(uci -q get truba_proxy.settings.geo_storage_v2 2>/dev/null || echo 0)"
		if [ "$TP_MIG" != "1" ]; then
			TP_STOR="$(uci -q get truba_proxy.settings.geo_storage 2>/dev/null || echo '')"
			if [ -z "$TP_STOR" ] || [ "$TP_STOR" = "tmp" ]; then
				uci set truba_proxy.settings.geo_storage='flash'
				mkdir -p /etc/truba_proxy/geo /etc/truba_proxy/rulesets /etc/truba_proxy/subs 2>/dev/null || true
				for f in /tmp/truba_proxy/geo/*.dat /tmp/truba_proxy/geo/*.srs /tmp/truba_proxy/geo/*.lst; do
					[ -f "$f" ] || continue
					bn="$(basename "$f")"
					[ -f "/etc/truba_proxy/geo/$bn" ] && continue
					sz_kb=$(( ($(wc -c < "$f" 2>/dev/null || echo 0) + 1023) / 1024 ))
					avail_kb="$(df -k /etc/truba_proxy/geo 2>/dev/null | awk 'NR==2{print $4}')"
					if [ -n "$avail_kb" ] && [ "$avail_kb" -ge $((sz_kb + 4096)) ] 2>/dev/null; then
						cp -f "$f" "/etc/truba_proxy/geo/$bn.tmp" 2>/dev/null && mv -f "/etc/truba_proxy/geo/$bn.tmp" "/etc/truba_proxy/geo/$bn" 2>/dev/null || rm -f "/etc/truba_proxy/geo/$bn.tmp"
					fi
				done
				for f in /tmp/truba_proxy/rulesets/*.srs /tmp/truba_proxy/rulesets/*.list; do
					[ -f "$f" ] || continue
					bn="$(basename "$f")"
					[ -f "/etc/truba_proxy/rulesets/$bn" ] && continue
					sz_kb=$(( ($(wc -c < "$f" 2>/dev/null || echo 0) + 1023) / 1024 ))
					avail_kb="$(df -k /etc/truba_proxy/rulesets 2>/dev/null | awk 'NR==2{print $4}')"
					if [ -n "$avail_kb" ] && [ "$avail_kb" -ge $((sz_kb + 4096)) ] 2>/dev/null; then
						cp -f "$f" "/etc/truba_proxy/rulesets/$bn.tmp" 2>/dev/null && mv -f "/etc/truba_proxy/rulesets/$bn.tmp" "/etc/truba_proxy/rulesets/$bn" 2>/dev/null || rm -f "/etc/truba_proxy/rulesets/$bn.tmp"
					fi
				done
				for f in /tmp/truba_proxy/subs/*.nodes.json /tmp/truba_proxy/subs/*.meta.json; do
					[ -f "$f" ] || continue
					bn="$(basename "$f")"
					[ -f "/etc/truba_proxy/subs/$bn" ] && continue
					cp -f "$f" "/etc/truba_proxy/subs/$bn.tmp" 2>/dev/null && mv -f "/etc/truba_proxy/subs/$bn.tmp" "/etc/truba_proxy/subs/$bn" 2>/dev/null || rm -f "/etc/truba_proxy/subs/$bn.tmp"
				done
			fi
			uci set truba_proxy.settings.geo_storage_v2='1'
			uci commit truba_proxy >/dev/null 2>&1 || true
		fi
	fi
	TP_MODE="$(uci -q get truba_proxy.settings.mode 2>/dev/null || echo "managed")"
	TP_EN="$(uci -q get truba_proxy.settings.enabled 2>/dev/null || echo "0")"
	if [ "$TP_MODE" = "managed" ] && [ "$TP_EN" = "1" ] && [ -x /usr/libexec/truba_proxy.uc ]; then
		echo "==> Restoring previously active truba-proxy managed service (--keep-config)..."
		ucode /usr/libexec/truba_proxy.uc apply </dev/null || echo "WARN: truba-proxy apply returned non-zero (check Proxy tab)"
	fi
fi

sleep 1
echo "==> Checking ubus RPC endpoints..."
ubus -v list luci.observatory </dev/null >/dev/null && echo "    OK: luci.observatory registered" || { echo "ERROR: luci.observatory not registered" >&2; exit 1; }
if [ "${WITH_TRUBA_PROXY:-1}" = "1" ]; then
	ubus -v list luci.truba_proxy </dev/null >/dev/null && echo "    OK: luci.truba_proxy registered" || { echo "ERROR: luci.truba_proxy not registered" >&2; exit 1; }
	TRUBA_STATUS_OUT="$(ubus -t 10 call luci.truba_proxy getStatus </dev/null 2>&1 || true)"
	case "$TRUBA_STATUS_OUT" in
		*\"ok\":*true*)
			echo "    OK: luci.truba_proxy getStatus responded successfully"
			;;
		*)
			echo "ERROR: luci.truba_proxy getStatus failed: ${TRUBA_STATUS_OUT:-empty}" >&2
			exit 1
			;;
	esac
fi

SNAP_OUT="$(ubus -t 10 call luci.observatory getSnapshot </dev/null 2>&1 || true)"
case "$SNAP_OUT" in
	*\"router\"*)
		echo "    OK: luci.observatory getSnapshot responded"
		;;
	*)
		echo "ERROR: getSnapshot failed: ${SNAP_OUT:-empty}" >&2
		logread | grep -iE "rpcd|ucode|observatory" | tail -n 20 >&2 || true
		exit 1
		;;
esac

if [ "$DAEMON_HEALTHY" = "1" ] && command -v nc >/dev/null 2>&1; then
	TEST_SID="$(ubus -t 2 call session create '{"timeout":30}' 2>/dev/null | sed -n 's/.*"ubus_rpc_session"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
	if [ -n "$TEST_SID" ]; then
		ubus -t 2 call session set '{"ubus_rpc_session":"'"$TEST_SID"'","values":{"username":"root"}}' 2>/dev/null || true
		ubus -t 2 call session grant '{"ubus_rpc_session":"'"$TEST_SID"'","scope":"ubus","objects":[["luci.observatory","getSnapshot"],["luci.observatory","getFastStats"]]}' 2>/dev/null || true
		UNAUTH_FAST="$(printf 'GET /api/luci/fast HTTP/1.1\r\nHost: 127.0.0.1:%s\r\nConnection: close\r\n\r\n' "$DAEMON_PORT" | nc 127.0.0.1 "$DAEMON_PORT" 2>/dev/null | head -n 1 | tr -d '\r')"
		AUTH_FAST="$(printf 'GET /api/luci/fast HTTP/1.1\r\nHost: 127.0.0.1:%s\r\nX-Session-Id: %s\r\nConnection: close\r\n\r\n' "$DAEMON_PORT" "$TEST_SID" | nc 127.0.0.1 "$DAEMON_PORT" 2>/dev/null | head -n 1 | tr -d '\r')"
		WS_UPGRADE="$( (printf 'GET /ws?session=%s HTTP/1.1\r\nHost: 127.0.0.1:%s\r\nOrigin: http://127.0.0.1:%s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n' "$TEST_SID" "$DAEMON_PORT" "$DAEMON_PORT"; sleep 1) | nc 127.0.0.1 "$DAEMON_PORT" 2>/dev/null | head -n 1 | tr -d '\r' )"
		echo "    Auth check unauth (expect 401): ${UNAUTH_FAST:-no_response}"
		echo "    Auth check session (expect 200): ${AUTH_FAST:-no_response}"
		echo "    WebSocket upgrade (expect 101): ${WS_UPGRADE:-no_response}"
		ubus -t 2 call session destroy '{"ubus_rpc_session":"'"$TEST_SID"'"}' 2>/dev/null || true
	fi
fi
APPLY_EOF
} > "${REMOTE_APPLY}"
chmod 755 "${REMOTE_APPLY}"

BUNDLE_TGZ="${STAGE_DIR}/apk_bundle.tgz"
tar --owner=0 --group=0 -C "${STAGE_DIR}" -czf "${BUNDLE_TGZ}" SHA256SUMS apply_apk.sh pkgs
BUNDLE_SIZE="$(wc -c < "${BUNDLE_TGZ}" | awk '{print $1}')"

echo "==> Deploying .apk bundle to ${TARGET} (${BUNDLE_SIZE} bytes compressed)..."
"${SSH_BASE[@]}" "${TARGET}" \
	"rm -rf /tmp/obs_apk && mkdir -p /tmp/obs_apk && tar -C /tmp/obs_apk -xzf - && KEEP_CONFIG=${KEEP_CONFIG} WITH_TRUBA_PROXY=${WITH_TRUBA_PROXY} sh /tmp/obs_apk/apply_apk.sh" \
	< "${BUNDLE_TGZ}"

echo ""
echo "✅ Installed via apk on ${TARGET} (arch=${ARCH}, clean_0_config=$([ "${KEEP_CONFIG}" -eq 1 ] && echo no || echo yes))."
echo "🌐 Open LuCI -> Status -> Observatory (observatory_d API/WS on :9095)"
echo "🧹 To uninstall completely later: ./install_to_router.sh ${TARGET} --uninstall"
