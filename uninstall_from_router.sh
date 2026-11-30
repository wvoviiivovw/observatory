#!/usr/bin/env bash
set -euo pipefail

TARGET="root@192.168.1.1"
KEEP_CONFIG=0
PURGE_CONFIG=0
DISABLE_DNS_LOG=0
PURGE_LEGACY=0
ASSUME_YES=0

usage() {
	cat <<'EOF'
Usage: ./uninstall_from_router.sh [root@<ROUTER_IP>] [options]

Completely removes luci-app-observatory, observatory_d, and truba-proxy from an OpenWrt router.

Options:
  --keep-config       Preserve /etc/config/observatory, /etc/config/truba_proxy and history files
  --purge-config      Purge /etc/config/truba_proxy (by default truba_proxy config is preserved unless purged)
  --disable-dns-log   Also remove dhcp.@dnsmasq[0].logqueries from UCI
  --purge-legacy      Also clean up any legacy super_monitor files/packages/config
  -y, --yes           Skip interactive confirmation prompt
  -h, --help          Show this help message

Examples:
  ./uninstall_from_router.sh root@192.168.1.1
  ./uninstall_from_router.sh root@192.168.1.1 --purge-config --disable-dns-log -y
EOF
}

while [ $# -gt 0 ]; do
	case "$1" in
		--keep-config)
			KEEP_CONFIG=1
			PURGE_CONFIG=0
			;;
		--purge-config)
			PURGE_CONFIG=1
			KEEP_CONFIG=0
			;;
		--disable-dns-log)
			DISABLE_DNS_LOG=1
			;;
		--purge-legacy)
			PURGE_LEGACY=1
			;;
		-y|--yes)
			ASSUME_YES=1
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

if [ "${ASSUME_YES}" -ne 1 ]; then
	echo "Target router : ${TARGET}"
	echo "Keep config   : $([ "${KEEP_CONFIG}" -eq 1 ] && echo yes || echo no)"
	echo "Disable DNS log in UCI: $([ "${DISABLE_DNS_LOG}" -eq 1 ] && echo yes || echo no)"
	echo "Purge legacy super_monitor: $([ "${PURGE_LEGACY}" -eq 1 ] && echo yes || echo no)"
	printf "Proceed with uninstalling Observatory from %s? [y/N]: " "${TARGET}"
	read -r ans
	case "${ans}" in
		y|Y|yes|YES) ;;
		*)
			echo "Cancelled."
			exit 0
			;;
	esac
fi

echo "==> Removing Observatory from ${TARGET} (single SSH session)..."

ssh "${TARGET}" "KEEP_CONFIG=${KEEP_CONFIG} PURGE_CONFIG=${PURGE_CONFIG} DISABLE_DNS_LOG=${DISABLE_DNS_LOG} PURGE_LEGACY=${PURGE_LEGACY} sh -s" <<'REMOTE_EOF'
set -e

echo "==> 1/6 Stopping daemons, proxy orchestrator, and clearing active rules..."
if [ -x /etc/init.d/observatory_d ]; then
	/etc/init.d/observatory_d stop </dev/null >/dev/null 2>&1 || true
	/etc/init.d/observatory_d disable </dev/null >/dev/null 2>&1 || true
fi
killall observatory_d 2>/dev/null || true

if [ -x /usr/libexec/observatory_qos.uc ] && command -v ucode >/dev/null 2>&1; then
	ucode /usr/libexec/observatory_qos.uc clear </dev/null >/dev/null 2>&1 || true
fi
if command -v nft >/dev/null 2>&1; then
	nft delete table inet observatory_qos 2>/dev/null || true
fi

# Cleanly run truba_proxy restore and stop service
if [ -x /usr/libexec/truba_proxy.uc ] && command -v ucode >/dev/null 2>&1; then
	ucode /usr/libexec/truba_proxy.uc restore </dev/null >/dev/null 2>&1 || true
fi
if [ -x /etc/init.d/truba_proxy ]; then
	/etc/init.d/truba_proxy stop </dev/null >/dev/null 2>&1 || true
	/etc/init.d/truba_proxy disable </dev/null >/dev/null 2>&1 || true
fi
if command -v nft >/dev/null 2>&1; then
	nft delete table inet truba_proxy 2>/dev/null || true
fi

if [ "${PURGE_LEGACY}" = "1" ]; then
	if [ -x /etc/init.d/super_monitor_d ]; then
		/etc/init.d/super_monitor_d stop </dev/null >/dev/null 2>&1 || true
		/etc/init.d/super_monitor_d disable </dev/null >/dev/null 2>&1 || true
	fi
	killall super_monitor_d 2>/dev/null || true
	if [ -x /usr/libexec/super_monitor_qos.uc ] && command -v ucode >/dev/null 2>&1; then
		ucode /usr/libexec/super_monitor_qos.uc clear </dev/null >/dev/null 2>&1 || true
	fi
	command -v nft >/dev/null 2>&1 && nft delete table inet super_monitor_qos 2>/dev/null || true
fi

echo "==> 2/6 Removing cron schedule entries..."
if [ -f /etc/crontabs/root ] && grep -qs 'observatory_qos\.uc' /etc/crontabs/root; then
	sed -i '/observatory_qos\.uc/d' /etc/crontabs/root
	/etc/init.d/cron reload </dev/null >/dev/null 2>&1 || true
fi
if [ -f /etc/crontabs/root ] && grep -qs 'truba_proxy\.uc' /etc/crontabs/root; then
	sed -i '/truba_proxy\.uc/d' /etc/crontabs/root
	/etc/init.d/cron reload </dev/null >/dev/null 2>&1 || true
fi
if [ "${PURGE_LEGACY}" = "1" ] && [ -f /etc/crontabs/root ] && grep -qs 'super_monitor_qos\.uc' /etc/crontabs/root; then
	sed -i '/super_monitor_qos\.uc/d' /etc/crontabs/root
	/etc/init.d/cron reload </dev/null >/dev/null 2>&1 || true
fi

echo "==> 3/6 Removing Observatory and truba-proxy binaries, views, ucode, ACL, and configs..."
rm -rf \
	/etc/init.d/observatory_d \
	/usr/sbin/observatory_d \
	/usr/libexec/observatory_qos.uc \
	/usr/share/rpcd/ucode/observatory.uc \
	/usr/share/ucode/observatory \
	/usr/share/luci/menu.d/luci-app-observatory.json \
	/usr/share/rpcd/acl.d/luci-app-observatory.json \
	/www/luci-static/resources/view/observatory \
	/www/luci-static/resources/observatory \
	/www/observatory \
	/www/cgi-bin/observatory_api \
	/etc/sysctl.d/99-observatory.conf \
	/etc/init.d/truba_proxy \
	/usr/libexec/truba_proxy.uc \
	/usr/share/ucode/truba_proxy \
	/usr/share/rpcd/ucode/truba_proxy.uc \
	/usr/share/rpcd/acl.d/truba-proxy.json \
	/usr/share/truba-proxy

if [ "${KEEP_CONFIG}" != "1" ]; then
	HIST_PATH="$(uci -q get observatory.settings.history_path 2>/dev/null || true)"
	rm -f /etc/config/observatory /etc/config/observatory.bak.* 2>/dev/null || true
	case "${HIST_PATH}" in
		/tmp/*|/etc/*|/mnt/*|/overlay/*)
			rm -f "${HIST_PATH}" "${HIST_PATH%.json}.bin" 2>/dev/null || true
			;;
	esac
	rm -f /tmp/observatory_history.json /tmp/observatory_history.bin 2>/dev/null || true
else
	echo "    Preserved /etc/config/observatory and history files (--keep-config)."
fi

if [ "${PURGE_CONFIG:-0}" = "1" ]; then
	rm -f /etc/config/truba_proxy /etc/config/truba_proxy.bak.* 2>/dev/null || true
	echo "    Purged /etc/config/truba_proxy (--purge-config)."
else
	echo "    Preserved /etc/config/truba_proxy (use --purge-config to remove)."
fi

if [ "${PURGE_LEGACY}" = "1" ]; then
	rm -rf \
		/etc/init.d/super_monitor_d \
		/usr/sbin/super_monitor_d \
		/usr/libexec/super_monitor_qos.uc \
		/usr/share/rpcd/ucode/super_monitor.uc \
		/usr/share/ucode/super_monitor \
		/usr/share/luci/menu.d/luci-app-super-monitor.json \
		/usr/share/rpcd/acl.d/luci-app-super-monitor.json \
		/www/luci-static/resources/view/super_monitor \
		/www/luci-static/resources/super_monitor \
		/www/super_monitor \
		/www/cgi-bin/sm_api \
		/etc/sysctl.d/99-super-monitor.conf \
		/tmp/super_monitor_* \
		/tmp/dnsmasq*.d/super_monitor_*.conf \
		/etc/dnsmasq.d/super_monitor_*.conf 2>/dev/null || true
	if [ "${KEEP_CONFIG}" != "1" ]; then
		rm -f /etc/config/super_monitor /etc/config/super_monitor.bak.* 2>/dev/null || true
	fi
fi

echo "==> 4/6 Cleaning runtime caches and dnsmasq drop-in files..."
rm -rf \
	/tmp/observatory_state.json \
	/tmp/observatory_proxy_meta.json \
	/tmp/observatory_ping_cache.json \
	/tmp/observatory_qos* \
	/tmp/observatory_tc* \
	/tmp/observatory_dom_* \
	/tmp/dnsmasq*.d/observatory_dns.conf \
	/tmp/dnsmasq*.d/observatory_block.conf \
	/etc/dnsmasq.d/observatory_dns.conf \
	/etc/dnsmasq.d/observatory_block.conf \
	/tmp/truba_proxy* \
	/tmp/dnsmasq*.d/truba_proxy_dns.conf \
	/etc/dnsmasq.d/truba_proxy_dns.conf \
	/tmp/luci-indexcache* \
	/tmp/luci-modulecache/* 2>/dev/null || true

if [ "${DISABLE_DNS_LOG}" = "1" ] && command -v uci >/dev/null 2>&1; then
	echo "    Disabling dhcp.@dnsmasq[0].logqueries in UCI..."
	uci -q delete dhcp.@dnsmasq[0].logqueries 2>/dev/null || true
	uci commit dhcp 2>/dev/null || true
fi

echo "==> 5/6 Removing apk/opkg packages if installed..."
if command -v apk >/dev/null 2>&1; then
	apk del luci-app-observatory observatory-daemon truba-proxy </dev/null >/dev/null 2>&1 || true
	[ "${PURGE_LEGACY}" = "1" ] && apk del luci-app-super-monitor super-monitor-daemon </dev/null >/dev/null 2>&1 || true
fi
if command -v opkg >/dev/null 2>&1; then
	opkg remove luci-app-observatory observatory-daemon truba-proxy </dev/null >/dev/null 2>&1 || true
	[ "${PURGE_LEGACY}" = "1" ] && opkg remove luci-app-super-monitor super-monitor-daemon </dev/null >/dev/null 2>&1 || true
fi

echo "==> 6/6 Restarting rpcd, uhttpd, and dnsmasq..."
/etc/init.d/rpcd restart </dev/null
/etc/init.d/uhttpd restart </dev/null 2>/dev/null || true
/etc/init.d/dnsmasq restart </dev/null 2>/dev/null || true

sleep 1
if ubus list 2>/dev/null | grep -qx 'luci.observatory'; then
	echo "WARN: luci.observatory is still listed in ubus" >&2
else
	echo "OK: luci.observatory removed from ubus"
fi
if ubus list 2>/dev/null | grep -qx 'luci.truba_proxy'; then
	echo "WARN: luci.truba_proxy is still listed in ubus" >&2
else
	echo "OK: luci.truba_proxy removed from ubus"
fi
if pidof observatory_d >/dev/null 2>&1 || pgrep observatory_d >/dev/null 2>&1; then
	echo "WARN: observatory_d process is still running" >&2
else
	echo "OK: observatory_d stopped and removed"
fi
REMOTE_EOF

echo ""
echo "✅ Observatory has been uninstalled from ${TARGET}."
echo "💡 Refresh LuCI in your browser with Ctrl+F5 to clear cached UI assets."
