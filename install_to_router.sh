#!/usr/bin/env bash
set -euo pipefail

TARGET="root@192.168.1.1"
PURGE_CONFIG=0
NO_BUILD=0
WITH_TRUBA_PROXY=""

usage() {
	cat <<'EOF'
Usage: ./install_to_router.sh [root@<ROUTER_IP>] [options]

Completely uninstalls any previous Observatory / super_monitor installation on
the router first, then cleanly installs and verifies the new build in one SSH session.

Options:
  --purge-config     Also remove existing /etc/config/observatory, /etc/config/truba_proxy,
                     and history files before reinstalling (by default config is preserved)
  --with-truba-proxy Explicitly include truba-proxy orchestrator (default: auto if truba-proxy/ exists)
  --no-truba-proxy   Exclude truba-proxy orchestrator from deployment
  --no-build         Skip local static aarch64 C++ daemon rebuild even if toolchain is installed
  -h, --help         Show this help message

Examples:
  ./install_to_router.sh root@192.168.1.1
  ./install_to_router.sh root@192.168.1.1 --purge-config
EOF
}

while [ $# -gt 0 ]; do
	case "$1" in
		--purge-config)
			PURGE_CONFIG=1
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
APP_DIR="${SCRIPT_DIR}/luci-app-observatory"
DAEMON_PKG_DIR="${SCRIPT_DIR}/observatory-daemon"
DAEMON_ARM_BIN="${APP_DIR}/daemon/build/aarch64/observatory_d"
TRUBA_DIR="${SCRIPT_DIR}/truba-proxy"

if [ -z "${WITH_TRUBA_PROXY}" ]; then
	if [ -d "${TRUBA_DIR}" ]; then
		WITH_TRUBA_PROXY=1
	else
		WITH_TRUBA_PROXY=0
	fi
fi

if [ "${NO_BUILD}" -ne 1 ] && command -v aarch64-linux-gnu-g++ >/dev/null 2>&1 && [ -f "${APP_DIR}/daemon/Makefile" ]; then
	echo "==> Building static aarch64 C++ daemon (observatory_d)..."
	make -C "${APP_DIR}/daemon" aarch64
fi

STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "${STAGE_DIR}"' EXIT
chmod 755 "${STAGE_DIR}"

PAYLOAD_DIR="${STAGE_DIR}/payload"
mkdir -p \
	"${PAYLOAD_DIR}/etc/init.d" \
	"${PAYLOAD_DIR}/etc/sysctl.d" \
	"${PAYLOAD_DIR}/usr/libexec" \
	"${PAYLOAD_DIR}/usr/sbin" \
	"${PAYLOAD_DIR}/usr/share/luci/menu.d" \
	"${PAYLOAD_DIR}/usr/share/rpcd/acl.d" \
	"${PAYLOAD_DIR}/usr/share/rpcd/ucode" \
	"${PAYLOAD_DIR}/usr/share/ucode/observatory" \
	"${PAYLOAD_DIR}/www/observatory" \
	"${PAYLOAD_DIR}/www/luci-static/resources/observatory" \
	"${PAYLOAD_DIR}/www/luci-static/resources/observatory/fonts" \
	"${PAYLOAD_DIR}/www/luci-static/resources/view/observatory"

cp "${DAEMON_PKG_DIR}/files/observatory_d.init" \
   "${PAYLOAD_DIR}/etc/init.d/observatory_d"
if [ -x "${DAEMON_ARM_BIN}" ]; then
	cp "${DAEMON_ARM_BIN}" \
	   "${PAYLOAD_DIR}/usr/sbin/observatory_d"
fi
cp "${APP_DIR}/root/etc/sysctl.d/99-observatory.conf" \
   "${PAYLOAD_DIR}/etc/sysctl.d/99-observatory.conf"
cp "${APP_DIR}/root/usr/libexec/observatory_qos.uc" \
   "${PAYLOAD_DIR}/usr/libexec/observatory_qos.uc"
cp "${APP_DIR}/root/usr/share/luci/menu.d/luci-app-observatory.json" \
   "${PAYLOAD_DIR}/usr/share/luci/menu.d/luci-app-observatory.json"
cp "${APP_DIR}/root/usr/share/rpcd/acl.d/luci-app-observatory.json" \
   "${PAYLOAD_DIR}/usr/share/rpcd/acl.d/luci-app-observatory.json"
cp "${APP_DIR}/root/usr/share/rpcd/ucode/observatory.uc" \
   "${PAYLOAD_DIR}/usr/share/rpcd/ucode/observatory.uc"
cp "${APP_DIR}"/root/usr/share/ucode/observatory/*.uc \
   "${PAYLOAD_DIR}/usr/share/ucode/observatory/"
cp "${APP_DIR}"/htdocs/observatory/* \
   "${PAYLOAD_DIR}/www/observatory/"
cp "${APP_DIR}"/htdocs/luci-static/resources/observatory/*.js \
   "${PAYLOAD_DIR}/www/luci-static/resources/observatory/"
cp "${APP_DIR}"/htdocs/luci-static/resources/observatory/fonts/* \
   "${PAYLOAD_DIR}/www/luci-static/resources/observatory/fonts/"
cp "${APP_DIR}/htdocs/luci-static/resources/view/observatory/overview.js" \
   "${PAYLOAD_DIR}/www/luci-static/resources/view/observatory/overview.js"

if [ "${WITH_TRUBA_PROXY}" -eq 1 ] && [ -d "${TRUBA_DIR}/root" ]; then
	echo "==> Staging truba-proxy orchestrator into payload..."
	mkdir -p \
		"${PAYLOAD_DIR}/etc/config" \
		"${PAYLOAD_DIR}/etc/init.d" \
		"${PAYLOAD_DIR}/usr/libexec" \
		"${PAYLOAD_DIR}/usr/share/rpcd/acl.d" \
		"${PAYLOAD_DIR}/usr/share/rpcd/ucode" \
		"${PAYLOAD_DIR}/usr/share/ucode/truba_proxy" \
		"${PAYLOAD_DIR}/usr/share/truba-proxy"
	cp -a "${TRUBA_DIR}/root/"* "${PAYLOAD_DIR}/"
	chmod 755 \
		"${PAYLOAD_DIR}/usr/share/ucode/truba_proxy" \
		"${PAYLOAD_DIR}/usr/share/truba-proxy"
	chmod 644 \
		"${PAYLOAD_DIR}/etc/config/truba_proxy" \
		"${PAYLOAD_DIR}/usr/share/rpcd/acl.d/truba-proxy.json" \
		"${PAYLOAD_DIR}/usr/share/rpcd/ucode/truba_proxy.uc" \
		"${PAYLOAD_DIR}/usr/share/truba-proxy/rulesets_catalog.json" \
		"${PAYLOAD_DIR}"/usr/share/ucode/truba_proxy/*.uc
	[ -f "${PAYLOAD_DIR}/etc/init.d/truba_proxy" ] && chmod 755 "${PAYLOAD_DIR}/etc/init.d/truba_proxy"
	[ -f "${PAYLOAD_DIR}/usr/libexec/truba_proxy.uc" ] && chmod 755 "${PAYLOAD_DIR}/usr/libexec/truba_proxy.uc"
fi

chmod 755 \
	"${PAYLOAD_DIR}/etc" \
	"${PAYLOAD_DIR}/etc/init.d" \
	"${PAYLOAD_DIR}/etc/init.d/observatory_d" \
	"${PAYLOAD_DIR}/etc/sysctl.d" \
	"${PAYLOAD_DIR}/usr" \
	"${PAYLOAD_DIR}/usr/libexec" \
	"${PAYLOAD_DIR}/usr/sbin" \
	"${PAYLOAD_DIR}/usr/share" \
	"${PAYLOAD_DIR}/usr/share/luci" \
	"${PAYLOAD_DIR}/usr/share/luci/menu.d" \
	"${PAYLOAD_DIR}/usr/share/rpcd" \
	"${PAYLOAD_DIR}/usr/share/rpcd/acl.d" \
	"${PAYLOAD_DIR}/usr/share/rpcd/ucode" \
	"${PAYLOAD_DIR}/usr/share/ucode" \
	"${PAYLOAD_DIR}/usr/share/ucode/observatory" \
	"${PAYLOAD_DIR}/www" \
	"${PAYLOAD_DIR}/www/observatory" \
	"${PAYLOAD_DIR}/www/luci-static" \
	"${PAYLOAD_DIR}/www/luci-static/resources" \
	"${PAYLOAD_DIR}/www/luci-static/resources/observatory" \
	"${PAYLOAD_DIR}/www/luci-static/resources/observatory/fonts" \
	"${PAYLOAD_DIR}/www/luci-static/resources/view" \
	"${PAYLOAD_DIR}/www/luci-static/resources/view/observatory"

chmod 755 "${PAYLOAD_DIR}/usr/libexec/observatory_qos.uc"
[ -f "${PAYLOAD_DIR}/usr/sbin/observatory_d" ] && chmod 755 "${PAYLOAD_DIR}/usr/sbin/observatory_d"

chmod 644 \
	"${PAYLOAD_DIR}/etc/sysctl.d/99-observatory.conf" \
	"${PAYLOAD_DIR}/usr/share/luci/menu.d/luci-app-observatory.json" \
	"${PAYLOAD_DIR}/usr/share/rpcd/acl.d/luci-app-observatory.json" \
	"${PAYLOAD_DIR}/usr/share/rpcd/ucode/observatory.uc" \
	"${PAYLOAD_DIR}"/usr/share/ucode/observatory/*.uc \
	"${PAYLOAD_DIR}"/www/observatory/* \
	"${PAYLOAD_DIR}"/www/luci-static/resources/observatory/*.js \
	"${PAYLOAD_DIR}"/www/luci-static/resources/observatory/fonts/* \
	"${PAYLOAD_DIR}/www/luci-static/resources/view/observatory/overview.js"

calc_md5() {
	local file="$1"
	local sum=""
	if command -v md5sum >/dev/null 2>&1; then
		sum="$(md5sum "${file}" | awk '{print $1}')"
	elif command -v md5 >/dev/null 2>&1; then
		sum="$(md5 -q "${file}")"
	else
		echo "ERROR: md5sum (or md5) is required locally for integrity verification" >&2
		exit 1
	fi
	if [[ ! "${sum}" =~ ^[0-9a-fA-F]{32}$ ]]; then
		echo "ERROR: failed to compute md5sum for ${file}" >&2
		exit 1
	fi
	printf '%s' "${sum}"
}

: > "${STAGE_DIR}/MANIFEST"
while IFS= read -r -d '' f; do
	rel="${f#"${PAYLOAD_DIR}"}"
	sum="$(calc_md5 "${f}")"
	printf '%s %s\n' "${sum}" "${rel}" >> "${STAGE_DIR}/MANIFEST"
done < <(find "${PAYLOAD_DIR}/etc" "${PAYLOAD_DIR}/usr" "${PAYLOAD_DIR}/www" -type f -print0 | LC_ALL=C sort -z)

cat > "${STAGE_DIR}/apply.sh" << 'EOF'
#!/bin/sh
set -e

trap 'rm -rf /tmp/obs_inst' EXIT

# Ensure root and core directories have standard permissions (fixes any prior 0700 extraction of ".")
chmod 755 / /etc /etc/init.d /etc/sysctl.d /usr /usr/libexec /usr/sbin /usr/share /www /rom /overlay /var /tmp/run /var/run /var/run/ubus 2>/dev/null || true
chmod 1777 /tmp 2>/dev/null || true

if ! command -v md5sum >/dev/null 2>&1; then
	echo "ERROR: md5sum not found on router; cannot verify deployment integrity" >&2
	exit 1
fi

echo "==> Verifying staged payload integrity before installing..."
while IFS=" " read -r expected rel; do
	[ -n "$rel" ] || continue
	src="/tmp/obs_inst/payload$rel"
	if [ ! -f "$src" ]; then
		echo "ERROR: staged file missing: $src" >&2
		exit 1
	fi
	set -- $(md5sum "$src" 2>/dev/null)
	actual="${1:-}"
	if [ -z "$actual" ] || [ "$actual" != "$expected" ]; then
		echo "ERROR: staged md5sum mismatch for $rel (expected $expected, got ${actual:-none})" >&2
		exit 1
	fi
done < /tmp/obs_inst/MANIFEST

echo "==> [1/2] Removing any previous Observatory / super_monitor installation..."

# Stop active observatory_d or legacy super_monitor_d cleanly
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

# Clear active QoS (nftables / tc) from previous install before replacing files
if [ -x /usr/libexec/observatory_qos.uc ] && command -v ucode >/dev/null 2>&1; then
	ucode /usr/libexec/observatory_qos.uc clear </dev/null >/dev/null 2>&1 || true
fi
if [ -x /usr/libexec/super_monitor_qos.uc ] && command -v ucode >/dev/null 2>&1; then
	ucode /usr/libexec/super_monitor_qos.uc clear </dev/null >/dev/null 2>&1 || true
fi
if command -v nft >/dev/null 2>&1; then
	nft delete table inet observatory_qos 2>/dev/null || true
	nft delete table inet super_monitor_qos 2>/dev/null || true
fi

# Stop and restore truba-proxy if present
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
if [ -f /etc/crontabs/root ] && grep -qs 'truba_proxy\.uc' /etc/crontabs/root; then
	sed -i '/truba_proxy\.uc/d' /etc/crontabs/root
	/etc/init.d/cron reload </dev/null >/dev/null 2>&1 || true
fi

# Remove installed apk/opkg packages first so package DB doesn't conflict with direct deploy
if command -v apk >/dev/null 2>&1; then
	apk del luci-app-observatory observatory-daemon truba-proxy luci-app-super-monitor super-monitor-daemon </dev/null >/dev/null 2>&1 || true
fi
if command -v opkg >/dev/null 2>&1; then
	opkg remove luci-app-observatory observatory-daemon truba-proxy luci-app-super-monitor super-monitor-daemon </dev/null >/dev/null 2>&1 || true
fi

# Migrate legacy UCI config & QoS cron if upgrading from super_monitor (unless --purge-config)
if [ "${PURGE_CONFIG:-0}" = "1" ]; then
	echo "==> Purging old Observatory and truba-proxy config & history (--purge-config)..."
	HIST_PATH="$(uci -q get observatory.settings.history_path 2>/dev/null || true)"
	rm -f /etc/config/observatory /etc/config/observatory.bak.* /etc/config/super_monitor /etc/config/super_monitor.bak.* /etc/config/truba_proxy /etc/config/truba_proxy.bak.* 2>/dev/null || true
	case "${HIST_PATH}" in
		/tmp/*|/etc/*|/mnt/*|/overlay/*)
			rm -f "${HIST_PATH}" "${HIST_PATH%.json}.bin" 2>/dev/null || true
			;;
	esac
	rm -f /tmp/observatory_history.json /tmp/observatory_history.bin /tmp/super_monitor_history* 2>/dev/null || true
	rm -rf /tmp/truba_proxy* 2>/dev/null || true
	rm -f /tmp/observatory_truba_proxy_saved.conf 2>/dev/null || true
	if [ -f /etc/crontabs/root ] && grep -qE 'observatory_qos\.uc|super_monitor_qos\.uc' /etc/crontabs/root; then
		sed -i -E '/observatory_qos\.uc|super_monitor_qos\.uc/d' /etc/crontabs/root
		/etc/init.d/cron reload </dev/null >/dev/null 2>&1 || true
	fi
else
	if [ ! -s /etc/config/observatory ] && [ -s /etc/config/super_monitor ]; then
		echo "==> Migrating legacy /etc/config/super_monitor -> /etc/config/observatory..."
		cp /etc/config/super_monitor /etc/config/observatory
		sed -i 's|/tmp/super_monitor_history|/tmp/observatory_history|g' /etc/config/observatory 2>/dev/null || true
		chmod 644 /etc/config/observatory 2>/dev/null || true
	fi
	if [ -s /etc/config/truba_proxy ]; then
		echo "==> Preserving existing /etc/config/truba_proxy..."
		cp /etc/config/truba_proxy /tmp/observatory_truba_proxy_saved.conf 2>/dev/null || true
	fi
	if [ -f /etc/crontabs/root ] && grep -qs 'super_monitor_qos\.uc' /etc/crontabs/root; then
		sed -i 's|/usr/libexec/super_monitor_qos\.uc|/usr/libexec/observatory_qos.uc|g' /etc/crontabs/root
		/etc/init.d/cron reload </dev/null >/dev/null 2>&1 || true
	fi
fi

echo "==> Cleaning all previous observatory (and legacy super_monitor) files, drop-ins, and caches..."
rm -rf /www/luci-static/resources/view/observatory \
	/www/luci-static/resources/observatory \
	/www/observatory \
	/www/cgi-bin/observatory_api \
	/usr/sbin/observatory_d \
	/etc/init.d/observatory_d \
	/etc/sysctl.d/99-observatory.conf \
	/usr/share/rpcd/ucode/observatory.uc \
	/usr/share/ucode/observatory \
	/usr/libexec/observatory_qos.uc \
	/usr/share/luci/menu.d/luci-app-observatory.json \
	/usr/share/rpcd/acl.d/luci-app-observatory.json \
	/tmp/observatory_state.json /tmp/observatory_proxy_meta.json /tmp/observatory_ping_cache.json \
	/tmp/observatory_qos* /tmp/observatory_tc* /tmp/observatory_dom_* \
	/tmp/dnsmasq*.d/observatory_dns.conf /tmp/dnsmasq*.d/observatory_block.conf \
	/etc/dnsmasq.d/observatory_dns.conf /etc/dnsmasq.d/observatory_block.conf \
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
	/tmp/super_monitor_state.json /tmp/super_monitor_proxy_meta.json /tmp/super_monitor_ping_cache.json \
	/tmp/luci-indexcache* /tmp/luci-modulecache/* 2>/dev/null || true

echo "==> [2/2] Installing verified files to /..."
(cd /tmp/obs_inst/payload && tar -cf - etc usr www) | tar -C / -xf -
if [ "${PURGE_CONFIG:-0}" != "1" ] && [ -s /tmp/observatory_truba_proxy_saved.conf ]; then
	echo "==> Restoring preserved /etc/config/truba_proxy..."
	cp /tmp/observatory_truba_proxy_saved.conf /etc/config/truba_proxy
	rm -f /tmp/observatory_truba_proxy_saved.conf 2>/dev/null || true
fi
touch /www/luci-static/resources/view/observatory/overview.js /www/luci-static/resources/observatory/*.js 2>/dev/null || true
chmod 755 /usr/libexec/observatory_qos.uc /etc/init.d/observatory_d 2>/dev/null || true
[ -f /etc/init.d/truba_proxy ] && chmod 755 /etc/init.d/truba_proxy 2>/dev/null || true
[ -f /usr/libexec/truba_proxy.uc ] && chmod 755 /usr/libexec/truba_proxy.uc 2>/dev/null || true
if [ -f /usr/sbin/observatory_d ]; then
	chmod 755 /usr/sbin/observatory_d 2>/dev/null || true
	mkdir -p /www/cgi-bin
	chmod 755 /www/cgi-bin 2>/dev/null || true
	cat > /www/cgi-bin/observatory_api << 'OBS_API_EOF'
#!/bin/sh
exec /usr/sbin/observatory_d
OBS_API_EOF
	chmod 755 /www/cgi-bin/observatory_api 2>/dev/null || true
fi

echo "==> Verifying deployed file checksums (md5sum)..."
while IFS=" " read -r expected target; do
	[ -n "$target" ] || continue
	if [ ! -f "$target" ]; then
		echo "ERROR: deployed file missing: $target" >&2
		exit 1
	fi
	set -- $(md5sum "$target" 2>/dev/null)
	actual="${1:-}"
	if [ -z "$actual" ] || [ "$actual" != "$expected" ]; then
		echo "ERROR: md5sum mismatch for $target (expected $expected, got ${actual:-none})" >&2
		exit 1
	fi
	echo "    OK: $target ($actual)"
done < /tmp/obs_inst/MANIFEST

# Ensure clean /etc/config/observatory with global settings section
if [ ! -s /etc/config/observatory ]; then
	printf "config global \"settings\"\n\toption poll_ms \"2000\"\n\toption history_path \"/tmp/observatory_history.json\"\n\n" > /etc/config/observatory
	chmod 644 /etc/config/observatory 2>/dev/null || true
elif command -v uci >/dev/null 2>&1; then
	if ! uci -q show observatory </dev/null >/dev/null 2>&1; then
		echo "WARN: /etc/config/observatory has invalid UCI syntax; backing up and recreating clean config"
		cp /etc/config/observatory "/etc/config/observatory.bak.$(date +%s)" 2>/dev/null || true
		printf "config global \"settings\"\n\toption poll_ms \"2000\"\n\toption history_path \"/tmp/observatory_history.json\"\n\n" > /etc/config/observatory
		chmod 644 /etc/config/observatory 2>/dev/null || true
	else
		if ! uci -q get observatory.settings </dev/null >/dev/null 2>&1; then
			uci set observatory.settings=global </dev/null
			uci set observatory.settings.poll_ms="2000" </dev/null
			uci set observatory.settings.history_path="/tmp/observatory_history.json" </dev/null
			uci commit observatory </dev/null
		elif ! uci -q get observatory.settings.history_path </dev/null >/dev/null 2>&1; then
			uci set observatory.settings.history_path="/tmp/observatory_history.json" </dev/null
			uci commit observatory </dev/null
		fi
	fi
fi

if [ ! -f /usr/lib/rpcd/ucode.so ] && [ ! -f /usr/share/rpcd/ucode/luci.uc ]; then
	echo "==> Checking rpcd-mod-ucode..."
	if command -v apk >/dev/null 2>&1; then
		apk update </dev/null && apk add rpcd-mod-ucode </dev/null || true
	elif command -v opkg >/dev/null 2>&1; then
		opkg update </dev/null && opkg install rpcd-mod-ucode </dev/null || true
	fi
fi

# Validate ucode plugin (and all imported modules) and QoS script syntax if ucode CLI is available
if command -v ucode >/dev/null 2>&1; then
	echo "==> Checking observatory.uc (and imported modules) and observatory_qos.uc syntax..."
	ucode -c -o /dev/null /usr/share/rpcd/ucode/observatory.uc </dev/null || {
		echo "ERROR: ucode syntax check failed for observatory.uc" >&2
		exit 1
	}
	ucode -c -o /dev/null /usr/libexec/observatory_qos.uc </dev/null || {
		echo "ERROR: ucode syntax check failed for observatory_qos.uc" >&2
		exit 1
	}
	if [ -f /usr/share/rpcd/ucode/truba_proxy.uc ]; then
		echo "==> Checking truba_proxy.uc syntax..."
		ucode -c -o /dev/null /usr/share/rpcd/ucode/truba_proxy.uc </dev/null || {
			echo "ERROR: ucode syntax check failed for truba_proxy.uc" >&2
			exit 1
		}
	fi
	if [ -f /usr/libexec/truba_proxy.uc ]; then
		ucode -c -o /dev/null /usr/libexec/truba_proxy.uc </dev/null || {
			echo "ERROR: ucode syntax check failed for /usr/libexec/truba_proxy.uc" >&2
			exit 1
		}
	fi
fi

# Optional telemetry CLI checks (non-fatal)
echo "==> Optional telemetry utilities:"
for bin in ping wg awg conntrack bridge iwinfo; do
	bin_path="$(PATH="/usr/sbin:/usr/bin:/sbin:/bin:${PATH}" command -v "${bin}" 2>/dev/null || true)"
	if [ -n "${bin_path}" ]; then
		echo "    OK: ${bin} (${bin_path})"
	elif [ "${bin}" = "bridge" ]; then
		echo "    TIP: bridge (ip-bridge) not found (optional: apk add ip-bridge / opkg install ip-bridge; OpenWrt package bridge is bridge-utils/brctl)"
	else
		echo "    TIP: ${bin} not found (optional)"
	fi
done

# Ensure ubusd is responding; restart ubusd + core daemons if needed
if ! ubus list >/dev/null 2>&1; then
	echo "==> ubusd not responding, restoring /var/run/ubus and restarting ubusd..."
	mkdir -p /var/run/ubus
	chmod 755 /var/run/ubus
	killall ubusd 2>/dev/null || true
	/sbin/ubusd </dev/null >/dev/null 2>&1 &
	sleep 1
fi

# Enable byte/packet accounting in nf_conntrack immediately (persisted via /etc/sysctl.d/99-observatory.conf)
if [ -w /proc/sys/net/netfilter/nf_conntrack_acct ]; then
	echo 1 > /proc/sys/net/netfilter/nf_conntrack_acct
fi

rm -f /tmp/luci-indexcache* /tmp/luci-modulecache/* 2>/dev/null || true
/etc/init.d/rpcd restart </dev/null
/etc/init.d/uhttpd restart </dev/null 2>/dev/null || true
/etc/init.d/dnsmasq restart </dev/null 2>/dev/null || true
/etc/init.d/network reload </dev/null 2>/dev/null || true

DAEMON_PORT="$(uci -q get observatory.settings.daemon_port 2>/dev/null || true)"
case "$DAEMON_PORT" in
	''|*[!0-9]*) DAEMON_PORT=9095 ;;
esac
if [ "$DAEMON_PORT" -lt 1 ] || [ "$DAEMON_PORT" -gt 65535 ]; then
	DAEMON_PORT=9095
fi

ARCH="$(uname -m 2>/dev/null || echo unknown)"
if [ "$ARCH" = "aarch64" ] && [ -x /usr/sbin/observatory_d ] && [ -x /etc/init.d/observatory_d ]; then
	echo "==> Enabling and starting observatory_d (aarch64 standalone WebSocket/API daemon on :${DAEMON_PORT})..."
	/etc/init.d/observatory_d enable </dev/null 2>/dev/null || true
	/etc/init.d/observatory_d restart </dev/null
	sleep 1
	if command -v uclient-fetch >/dev/null 2>&1; then
		HEALTH_OUT="$(uclient-fetch -qO- "http://127.0.0.1:${DAEMON_PORT}/api/health" 2>/dev/null || true)"
	elif command -v wget >/dev/null 2>&1; then
		HEALTH_OUT="$(wget -qO- "http://127.0.0.1:${DAEMON_PORT}/api/health" 2>/dev/null || true)"
	else
		HEALTH_OUT=""
	fi
	case "$HEALTH_OUT" in
		*\"ok\":true*)
			echo "OK: observatory_d healthy on :${DAEMON_PORT} -> $HEALTH_OUT"
			;;
		*)
			echo "WARN: observatory_d health check failed on :${DAEMON_PORT}; recent logs:"
			logread | grep -i "observatory_d" | tail -n 15 || true
			;;
	esac
else
	echo "INFO: skipping observatory_d start (arch=$ARCH)"
fi

sleep 1
echo "==> Registered ubus methods:"
ubus -v list luci.observatory </dev/null || echo "WARNING: luci.observatory not listed; check logread -e rpcd"
if [ -f /usr/share/rpcd/ucode/truba_proxy.uc ]; then
	ubus -v list luci.truba_proxy </dev/null || echo "WARNING: luci.truba_proxy not listed; check logread -e rpcd"
	echo "==> Testing luci.truba_proxy RPC call:"
	ubus -t 5 call luci.truba_proxy getStatus </dev/null || true
fi
echo "==> Testing luci.observatory RPC calls:"
ubus -t 5 call luci.observatory getStatus </dev/null || true
ubus -t 5 call luci.observatory getLimits </dev/null >/dev/null && echo "OK: getLimits responded" || echo "WARN: getLimits failed"
ubus -t 5 call luci.observatory getFirewallData </dev/null >/dev/null && echo "OK: getFirewallData responded" || echo "WARN: getFirewallData failed"
ubus -t 5 call luci.observatory getHistory '{"range":"1h"}' </dev/null >/dev/null && echo "OK: getHistory responded" || echo "WARN: getHistory failed"
SNAP_OUT="$(ubus -t 10 call luci.observatory getSnapshot </dev/null 2>&1 || true)"
case "$SNAP_OUT" in
	*\"router\"*)
		echo "OK: getSnapshot responded with router payload"
		;;
	*)
		echo "ERROR: getSnapshot returned empty or invalid response: ${SNAP_OUT:-empty}" >&2
		echo "==> Recent rpcd/ucode logs:" >&2
		logread | grep -iE "rpcd|ucode|observatory" | tail -n 25 >&2 || true
		exit 1
		;;
esac

if [ -x /usr/sbin/observatory_d ]; then
	if pidof observatory_d >/dev/null 2>&1 || pgrep observatory_d >/dev/null 2>&1; then
		echo "OK: observatory_d process is running"
	else
		echo "WARN: observatory_d is not running! Recent daemon logs:" >&2
		logread | grep -iE "observatory" | tail -n 15 >&2 || true
	fi
	if command -v uclient-fetch >/dev/null 2>&1; then
		HEALTH_OUT="$(uclient-fetch -qO- -T 3 "http://127.0.0.1:${DAEMON_PORT}/api/health" 2>/dev/null || true)"
		echo "Daemon :${DAEMON_PORT} /api/health: ${HEALTH_OUT:-unreachable}"
		CGI_HEALTH_OUT="$(uclient-fetch -qO- -T 3 'http://127.0.0.1/cgi-bin/observatory_api?ep=health' 2>/dev/null || true)"
		echo "CGI /cgi-bin/observatory_api?ep=health: ${CGI_HEALTH_OUT:-unreachable}"
	elif command -v wget >/dev/null 2>&1; then
		HEALTH_OUT="$(wget -qO- -T 3 "http://127.0.0.1:${DAEMON_PORT}/api/health" 2>/dev/null || true)"
		echo "Daemon :${DAEMON_PORT} /api/health: ${HEALTH_OUT:-unreachable}"
		CGI_HEALTH_OUT="$(wget -qO- -T 3 'http://127.0.0.1/cgi-bin/observatory_api?ep=health' 2>/dev/null || true)"
		echo "CGI /cgi-bin/observatory_api?ep=health: ${CGI_HEALTH_OUT:-unreachable}"
	fi
	TEST_SID="$(ubus -t 2 call session create '{"timeout":30}' 2>/dev/null | sed -n 's/.*"ubus_rpc_session"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
	if [ -n "$TEST_SID" ]; then
		ubus -t 2 call session set '{"ubus_rpc_session":"'"$TEST_SID"'","values":{"username":"root"}}' 2>/dev/null || true
		ubus -t 2 call session grant '{"ubus_rpc_session":"'"$TEST_SID"'","scope":"ubus","objects":[["luci.observatory","getSnapshot"],["luci.observatory","getFastStats"]]}' 2>/dev/null || true
		if command -v nc >/dev/null 2>&1; then
			UNAUTH_FAST="$(printf 'GET /api/luci/fast HTTP/1.1\r\nHost: 127.0.0.1:%s\r\nConnection: close\r\n\r\n' "$DAEMON_PORT" | nc 127.0.0.1 "$DAEMON_PORT" 2>/dev/null | head -n 1 | tr -d '\r')"
			echo "Unauth check /api/luci/fast (expect 401): ${UNAUTH_FAST:-no_response}"
			AUTH_FAST="$(printf 'GET /api/luci/fast HTTP/1.1\r\nHost: 127.0.0.1:%s\r\nX-Session-Id: %s\r\nConnection: close\r\n\r\n' "$DAEMON_PORT" "$TEST_SID" | nc 127.0.0.1 "$DAEMON_PORT" 2>/dev/null | head -n 1 | tr -d '\r')"
			echo "Auth check /api/luci/fast (real ubus session): ${AUTH_FAST:-no_response}"
			AUTH_CGI="$(printf 'GET /cgi-bin/observatory_api?ep=fast HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Session-Id: %s\r\nConnection: close\r\n\r\n' "$TEST_SID" | nc 127.0.0.1 80 2>/dev/null | head -n 1 | tr -d '\r')"
			echo "Auth check /cgi-bin/observatory_api?ep=fast (real ubus session): ${AUTH_CGI:-no_response}"
			WS_UPGRADE="$(printf 'GET /ws?session=%s HTTP/1.1\r\nHost: 127.0.0.1:%s\r\nOrigin: http://127.0.0.1:%s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n' "$TEST_SID" "$DAEMON_PORT" "$DAEMON_PORT" | nc -w 2 127.0.0.1 "$DAEMON_PORT" 2>/dev/null | head -n 1 | tr -d '\r')"
			case "$WS_UPGRADE" in
				*"101 Switching Protocols"*)
					echo "OK: WebSocket Upgrade /ws?session=... -> ${WS_UPGRADE}"
					;;
				*)
					echo "WARN: WebSocket Upgrade /ws?session=... -> ${WS_UPGRADE:-no_response}"
					;;
			esac
		fi
		ubus -t 2 call session destroy '{"ubus_rpc_session":"'"$TEST_SID"'"}' 2>/dev/null || true
	fi
fi
EOF
chmod 755 "${STAGE_DIR}/apply.sh"

BUNDLE_TGZ="${STAGE_DIR}/bundle.tgz"
tar --owner=0 --group=0 -C "${STAGE_DIR}" -czf "${BUNDLE_TGZ}" MANIFEST apply.sh payload
BUNDLE_SIZE="$(wc -c < "${BUNDLE_TGZ}" | awk '{print $1}')"

echo "==> Installing luci-app-observatory to ${TARGET} (${BUNDLE_SIZE} bytes compressed, single SSH session)..."

ssh "${TARGET}" "rm -rf /tmp/obs_inst && mkdir -p /tmp/obs_inst && tar -C /tmp/obs_inst -xzf - && PURGE_CONFIG=${PURGE_CONFIG} sh /tmp/obs_inst/apply.sh" < "${BUNDLE_TGZ}"

echo ""
echo "✅ Done! Open Standalone Live UI: http://${TARGET#*@}:9095/  (or LuCI -> Status -> Observatory)."
echo "💡 Classic LuCI view stays available at: http://${TARGET#*@}/cgi-bin/luci/admin/status/observatory?classic=1"
echo "💡 Note: To enable DNS queries & answers monitoring, click 'Включить DNS Log' right inside the UI."
echo "💡 Optional: Install 'conntrack' on router (apk add conntrack / opkg install conntrack) to enable the 'Kill' button."
echo "💡 Optional: Install 'ip-bridge' on router (apk add ip-bridge / opkg install ip-bridge — note: OpenWrt package 'bridge' is bridge-utils/brctl) for FDB/VLAN bridge telemetry."
echo "💡 Optional: 'ping', 'wireguard-tools' (wg), or 'amneziawg-tools' (awg) enable uplink RTT/loss and VPN peer handshake telemetry."
