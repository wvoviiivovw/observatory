#!/bin/sh
# Observatory + truba-proxy one-line installer for OpenWrt (25.12+ .apk / 24.10 .ipk)
# Usage on router:
#   sh -c "$(curl -fsSL https://raw.githubusercontent.com/wvoviiivovw/observatory/main/install.sh)"
#   uclient-fetch -qO- https://raw.githubusercontent.com/wvoviiivovw/observatory/main/install.sh | sh
#   uclient-fetch -qO- https://raw.githubusercontent.com/wvoviiivovw/observatory/main/install.sh | sh -s -- --with-singbox

set -eu

REPO="${OBSERVATORY_REPO:-wvoviiivovw/observatory}"
VERSION="${OBSERVATORY_VERSION:-latest}"
WITH_TRUBA="${WITH_TRUBA:-1}"
WITH_SINGBOX="${WITH_SINGBOX:-0}"
SINGBOX_VARIANT="${SINGBOX_VARIANT:-full}"
KEEP_CONFIG="${KEEP_CONFIG:-1}"
ACTION="install"
ARCH_OVERRIDE="${OBSERVATORY_ARCH:-}"
BASE_URL_OVERRIDE="${OBSERVATORY_BASE_URL:-}"

log()  { printf '==> %s\n' "$*"; }
warn() { printf 'WARN: %s\n' "$*" >&2; }
err()  { printf 'ERROR: %s\n' "$*" >&2; }

usage() {
	cat <<'EOF'
Observatory + truba-proxy installer for OpenWrt

Usage:
  sh -c "$(curl -fsSL https://raw.githubusercontent.com/wvoviiivovw/observatory/main/install.sh)"
  uclient-fetch -qO- https://raw.githubusercontent.com/wvoviiivovw/observatory/main/install.sh | sh -s -- [options]

Options:
  --version <tag>     Install a specific GitHub Release tag (default: latest)
  --arch <arch>       Override detected OpenWrt architecture (e.g. aarch64_cortex-a53, x86_64)
  --with-truba        Install truba-proxy orchestrator (default)
  --no-truba          Install only Observatory (luci-app-observatory + observatory-daemon)
  --with-singbox      Also install sing-box from OpenWrt feeds if not present
  --singbox-variant <full|tiny>
                      sing-box package variant for --with-singbox (default: full).
                      'tiny' installs sing-box-tiny (~12 MB smaller, for routers
                      with low flash; no WireGuard-outbound/WARP, Tailscale, ACME).
                      Implies --with-singbox.
  --keep-config       Preserve existing configs and FakeIP cache.db (default)
  --clean             Wipe previous Observatory / truba-proxy configs before install
  --uninstall         Completely remove Observatory & truba-proxy
  -h, --help          Show this help
EOF
}

while [ $# -gt 0 ]; do
	case "$1" in
		--version)
			[ $# -ge 2 ] || { err "--version requires a value"; exit 1; }
			VERSION="$2"; shift ;;
		--arch)
			[ $# -ge 2 ] || { err "--arch requires a value"; exit 1; }
			ARCH_OVERRIDE="$2"; shift ;;
		--with-truba|--with-truba-proxy)
			WITH_TRUBA=1 ;;
		--no-truba|--no-truba-proxy)
			WITH_TRUBA=0 ;;
		--with-singbox)
			WITH_SINGBOX=1 ;;
		--singbox-variant)
			[ $# -ge 2 ] || { err "--singbox-variant requires a value (full|tiny)"; exit 1; }
			SINGBOX_VARIANT="$2"; WITH_SINGBOX=1; shift ;;
		--singbox-variant=*)
			SINGBOX_VARIANT="${1#*=}"; WITH_SINGBOX=1 ;;
		--keep-config)
			KEEP_CONFIG=1 ;;
		--clean|--purge-config)
			KEEP_CONFIG=0 ;;
		--uninstall|--remove|uninstall|remove)
			ACTION="uninstall" ;;
		-h|--help)
			usage; exit 0 ;;
		*)
			err "Unknown option: $1"
			usage >&2
			exit 1 ;;
	esac
	shift
done

if [ "$(id -u)" -ne 0 ]; then
	err "Please run as root on the OpenWrt router."
	exit 1
fi

case "$SINGBOX_VARIANT" in
	full|tiny) ;;
	*) err "Invalid --singbox-variant: $SINGBOX_VARIANT (expected: full or tiny)"; exit 1 ;;
esac

# Detect HTTP downloader available on BusyBox/OpenWrt
DL_TOOL=""
detect_dl_tool() {
	if command -v curl >/dev/null 2>&1; then
		DL_TOOL="curl"
	elif command -v uclient-fetch >/dev/null 2>&1; then
		DL_TOOL="uclient-fetch"
	elif command -v wget >/dev/null 2>&1; then
		DL_TOOL="wget"
	else
		DL_TOOL=""
	fi
}
detect_dl_tool
if [ -z "$DL_TOOL" ]; then
	err "No downloader found (need curl, uclient-fetch, or wget)."
	exit 1
fi

fetch_stdout() {
	url="$1"
	case "$DL_TOOL" in
		curl)          curl -fsSL --retry 2 --retry-delay 2 --connect-timeout 15 --max-time 60 "$url" ;;
		uclient-fetch) uclient-fetch -T 20 -qO- "$url" ;;
		wget)          wget -qO- "$url" ;;
	esac
}

fetch_file() {
	url="$1"
	dest="$2"
	case "$DL_TOOL" in
		curl)          curl -fsSL --retry 2 --retry-delay 2 --connect-timeout 15 --max-time 180 -o "$dest" "$url" ;;
		uclient-fetch) uclient-fetch -T 30 -qO "$dest" "$url" ;;
		wget)          wget -qO "$dest" "$url" ;;
	esac
}

# Detect package manager (.apk vs .ipk)
PKG_MGR=""
PKG_EXT=""
if command -v apk >/dev/null 2>&1; then
	PKG_MGR="apk"
	PKG_EXT="apk"
elif command -v opkg >/dev/null 2>&1; then
	PKG_MGR="opkg"
	PKG_EXT="ipk"
else
	err "Neither apk (OpenWrt 25.12+) nor opkg (OpenWrt 24.10) found."
	exit 1
fi

detect_arch() {
	if [ -n "$ARCH_OVERRIDE" ]; then
		printf '%s' "$ARCH_OVERRIDE"
		return 0
	fi
	if [ -r /etc/openwrt_release ]; then
		a="$(sed -n "s/^DISTRIB_ARCH=['\"]*\([^'\"]*\)['\"]*/\1/p" /etc/openwrt_release | head -n 1)"
		if [ -n "$a" ]; then
			printf '%s' "$a"
			return 0
		fi
	fi
	if [ -r /etc/apk/arch ]; then
		a="$(tr -d ' \r\n' < /etc/apk/arch)"
		if [ -n "$a" ]; then
			printf '%s' "$a"
			return 0
		fi
	fi
	if command -v opkg >/dev/null 2>&1; then
		a="$(opkg print-architecture 2>/dev/null | awk '$1=="arch" && $2!="all" && $2!="noarch" {best=$2} END{print best}')"
		if [ -n "$a" ]; then
			printf '%s' "$a"
			return 0
		fi
	fi
	uname -m
}

do_uninstall() {
	log "Stopping services and cleaning runtime state..."
	if [ -x /usr/libexec/truba_proxy.uc ] && command -v ucode >/dev/null 2>&1; then
		ucode /usr/libexec/truba_proxy.uc restore >/dev/null 2>&1 || true
	fi
	if [ -x /etc/init.d/truba_proxy ]; then
		/etc/init.d/truba_proxy stop >/dev/null 2>&1 || true
		/etc/init.d/truba_proxy disable >/dev/null 2>&1 || true
	fi
	if [ -x /usr/libexec/observatory_qos.uc ] && command -v ucode >/dev/null 2>&1; then
		ucode /usr/libexec/observatory_qos.uc clear >/dev/null 2>&1 || true
	fi
	if [ -x /etc/init.d/observatory_d ]; then
		/etc/init.d/observatory_d stop >/dev/null 2>&1 || true
		/etc/init.d/observatory_d disable >/dev/null 2>&1 || true
	fi
	killall observatory_d 2>/dev/null || true

	if [ "$PKG_MGR" = "apk" ]; then
		TO_DEL=""
		for p in truba-proxy luci-app-observatory observatory-daemon; do
			apk info -e "$p" >/dev/null 2>&1 && TO_DEL="$TO_DEL $p"
		done
		[ -n "$TO_DEL" ] && apk del --purge $TO_DEL || true
	else
		opkg remove truba-proxy luci-app-observatory observatory-daemon >/dev/null 2>&1 || true
	fi

	rm -rf /tmp/truba_proxy* /tmp/luci-indexcache* /tmp/luci-modulecache/* /www/observatory 2>/dev/null || true
	if [ "$KEEP_CONFIG" != "1" ]; then
		rm -rf /etc/config/observatory /etc/config/truba_proxy /etc/truba_proxy 2>/dev/null || true
	fi
	/etc/init.d/rpcd reload >/dev/null 2>&1 || /etc/init.d/rpcd restart >/dev/null 2>&1 || true
	/etc/init.d/uhttpd restart >/dev/null 2>&1 || true
	/etc/init.d/dnsmasq restart >/dev/null 2>&1 || true
	log "Observatory & truba-proxy uninstalled."
}

if [ "$ACTION" = "uninstall" ]; then
	do_uninstall
	exit 0
fi

ARCH="$(detect_arch)"
WORK_DIR="$(mktemp -d /tmp/observatory_install.XXXXXX)"
trap 'rm -rf "$WORK_DIR"' EXIT

log "OpenWrt Observatory Installer"
printf '    Repository : https://github.com/%s\n' "$REPO"
printf '    Release    : %s\n' "$VERSION"
printf '    Pkg format : .%s (%s)\n' "$PKG_EXT" "$PKG_MGR"
printf '    Arch       : %s\n' "$ARCH"
printf '    truba-proxy: %s\n' "$([ "$WITH_TRUBA" = "1" ] && echo yes || echo no)"
printf '    Keep config: %s\n' "$([ "$KEEP_CONFIG" = "1" ] && echo yes || echo no)"

# OpenWrt's BusyBox uclient-fetch (and its wget symlink) stalls on GitHub Releases
# long (~1 KB) 302 redirect Location headers. Install curl automatically when fetching
# from GitHub Releases on stock OpenWrt so downloads succeed reliably.
if [ "$DL_TOOL" != "curl" ] && [ -z "$BASE_URL_OVERRIDE" ]; then
	log "Installing curl for reliable GitHub Releases redirects..."
	if [ "$PKG_MGR" = "apk" ]; then
		apk update >/dev/null 2>&1 || true
		apk add --no-interactive curl >/dev/null 2>&1 || warn "Could not auto-install curl; falling back to ${DL_TOOL}."
	else
		opkg update >/dev/null 2>&1 || true
		opkg install curl >/dev/null 2>&1 || warn "Could not auto-install curl; falling back to ${DL_TOOL}."
	fi
	detect_dl_tool
fi

# Resolve release assets via GitHub Releases API (or custom mirror URL)
ASSETS_FILE="$WORK_DIR/assets.txt"
: > "$ASSETS_FILE"

if [ -n "$BASE_URL_OVERRIDE" ]; then
	log "Using custom package base URL: $BASE_URL_OVERRIDE"
	LUCI_URL="${BASE_URL_OVERRIDE%/}/all/luci-app-observatory-2.0.0-r1.${PKG_EXT}"
	DAEMON_URL="${BASE_URL_OVERRIDE%/}/${ARCH}/observatory-daemon-2.0.0-r1.${PKG_EXT}"
	TRUBA_URL="${BASE_URL_OVERRIDE%/}/all/truba-proxy-1.0.0-r1.${PKG_EXT}"
	SUMS_URL="${BASE_URL_OVERRIDE%/}/SHA256SUMS"
else
	if [ "$VERSION" = "latest" ]; then
		API_URL="https://api.github.com/repos/${REPO}/releases/latest"
	else
		API_URL="https://api.github.com/repos/${REPO}/releases/tags/${VERSION}"
	fi
	log "Fetching release metadata from ${API_URL}..."
	API_JSON="$WORK_DIR/release.json"
	if ! fetch_file "$API_URL" "$API_JSON"; then
		err "Failed to fetch GitHub Release metadata from ${API_URL}."
		err "Ensure the router has internet access and that a GitHub Release exists for ${REPO} (${VERSION})."
		exit 1
	fi

	# Extract all browser_download_url entries (POSIX awk/sed, no jq required)
	grep -o '"browser_download_url"[[:space:]]*:[[:space:]]*"[^"]*"' "$API_JSON" \
		| sed 's/^"browser_download_url"[[:space:]]*:[[:space:]]*"//; s/"$//' > "$ASSETS_FILE"

	if [ ! -s "$ASSETS_FILE" ]; then
		err "No release assets found in ${API_URL}."
		err "Publish packages via GitHub Actions (tag v*) or build locally with ./build_packages.sh --arch ${ARCH}."
		exit 1
	fi

	LUCI_URL="$(grep -E "/luci-app-observatory[^/]*\.${PKG_EXT}$" "$ASSETS_FILE" | head -n 1 || true)"
	TRUBA_URL="$(grep -E "/truba-proxy[^/]*\.${PKG_EXT}$" "$ASSETS_FILE" | head -n 1 || true)"
	DAEMON_URL="$(grep -E "/observatory-daemon[^/]*[-_]${ARCH}\.${PKG_EXT}$" "$ASSETS_FILE" | head -n 1 || true)"
	SUMS_URL="$(grep -E "/SHA256SUMS(-${PKG_EXT})?(\.txt)?$" "$ASSETS_FILE" | head -n 1 || true)"
fi

if [ -z "$LUCI_URL" ]; then
	err "Could not find luci-app-observatory *.${PKG_EXT} asset in release (${VERSION})."
	exit 1
fi

DL_DIR="$WORK_DIR/pkgs"
mkdir -p "$DL_DIR"
PKG_LIST=""

download_asset() {
	url="$1"
	bn="$(basename "$url")"
	log "Downloading ${bn}..."
	if fetch_file "$url" "${DL_DIR}/${bn}"; then
		PKG_LIST="${PKG_LIST} ${DL_DIR}/${bn}"
		return 0
	fi
	return 1
}

download_asset "$LUCI_URL" || { err "Failed to download ${LUCI_URL}"; exit 1; }

if [ -n "$DAEMON_URL" ]; then
	if ! download_asset "$DAEMON_URL"; then
		warn "Failed to download observatory-daemon for ${ARCH}; continuing with rpcd/ucode fallback."
	fi
else
	warn "No prebuilt observatory-daemon.${PKG_EXT} found for arch '${ARCH}'."
	warn "Continuing with luci-app-observatory in rpcd/ucode mode (you can build daemon via ./build_packages.sh --arch ${ARCH})."
fi

if [ "$WITH_TRUBA" = "1" ]; then
	if [ -n "$TRUBA_URL" ]; then
		download_asset "$TRUBA_URL" || { err "Failed to download ${TRUBA_URL}"; exit 1; }
	else
		warn "truba-proxy *.${PKG_EXT} not found in release; skipping truba-proxy."
	fi
fi

# Verify SHA256 checksums if SHA256SUMS asset is published and sha256sum is installed
if [ -n "$SUMS_URL" ] && command -v sha256sum >/dev/null 2>&1; then
	if fetch_file "$SUMS_URL" "$WORK_DIR/SHA256SUMS" 2>/dev/null; then
		log "Verifying SHA-256 checksums..."
		for f in $PKG_LIST; do
			bn="$(basename "$f")"
			expected="$(awk -v name="$bn" -v arch="$ARCH" '$2 == name || $2 == (arch "/" name) || $2 == ("all/" name) { print $1; exit }' "$WORK_DIR/SHA256SUMS")"
			if [ -n "$expected" ]; then
				actual="$(sha256sum "$f" | awk '{print $1}')"
				if [ "$actual" != "$expected" ]; then
					err "SHA-256 mismatch for ${bn} (expected ${expected}, got ${actual})"
					exit 1
				fi
				printf '    OK: %s\n' "$bn"
			fi
		done
	fi
fi

# Preserve configs & FakeIP cache.db across upgrade when --keep-config is set
SAVE_DIR="$WORK_DIR/keep"
mkdir -p "$SAVE_DIR"
if [ "$KEEP_CONFIG" = "1" ]; then
	[ -s /etc/config/observatory ] && cp /etc/config/observatory "$SAVE_DIR/observatory" 2>/dev/null || true
	[ -s /etc/config/truba_proxy ] && cp /etc/config/truba_proxy "$SAVE_DIR/truba_proxy" 2>/dev/null || true
	[ -s /tmp/truba_proxy/cache.db ] && cp /tmp/truba_proxy/cache.db "$SAVE_DIR/cache.db" 2>/dev/null || true
fi

# Stop active services cleanly before package upgrade
if [ -x /etc/init.d/observatory_d ]; then
	/etc/init.d/observatory_d stop >/dev/null 2>&1 || true
fi
if [ -x /usr/libexec/truba_proxy.uc ] && command -v ucode >/dev/null 2>&1; then
	ucode /usr/libexec/truba_proxy.uc restore >/dev/null 2>&1 || true
fi
if [ -x /etc/init.d/truba_proxy ]; then
	/etc/init.d/truba_proxy stop >/dev/null 2>&1 || true
fi

if [ "$KEEP_CONFIG" != "1" ]; then
	rm -rf /etc/config/observatory /etc/config/truba_proxy /etc/truba_proxy /tmp/truba_proxy* 2>/dev/null || true
fi

log "Installing packages via ${PKG_MGR}..."
SB_PKG="sing-box"
[ "$SINGBOX_VARIANT" = "tiny" ] && SB_PKG="sing-box-tiny"
if [ "$PKG_MGR" = "apk" ]; then
	apk update >/dev/null 2>&1 || true
	if [ "$WITH_SINGBOX" = "1" ] && ! command -v sing-box >/dev/null 2>&1 && ! command -v sing-box-extended >/dev/null 2>&1; then
		log "Installing ${SB_PKG} from OpenWrt feeds (--with-singbox, variant: ${SINGBOX_VARIANT})..."
		apk add --no-interactive "$SB_PKG" >/dev/null 2>&1 || warn "Could not install ${SB_PKG} from feeds (you can install it later from Proxy -> Настройки)."
	fi
	if ! apk add --allow-untrusted --force-overwrite --force-reinstall $PKG_LIST; then
		warn "Online apk add failed; retrying offline (--network=no)..."
		apk add --allow-untrusted --force-overwrite --force-reinstall --network=no $PKG_LIST
	fi
else
	opkg update >/dev/null 2>&1 || true
	if [ "$WITH_SINGBOX" = "1" ] && ! command -v sing-box >/dev/null 2>&1 && ! command -v sing-box-extended >/dev/null 2>&1; then
		log "Installing ${SB_PKG} from OpenWrt feeds (--with-singbox, variant: ${SINGBOX_VARIANT})..."
		opkg install "$SB_PKG" >/dev/null 2>&1 || warn "Could not install ${SB_PKG} from feeds."
	fi
	opkg install --force-reinstall --force-overwrite $PKG_LIST
fi

# Restore preserved configs & FakeIP cache.db
if [ "$KEEP_CONFIG" = "1" ]; then
	if [ -s "$SAVE_DIR/observatory" ]; then
		cp "$SAVE_DIR/observatory" /etc/config/observatory
		chmod 644 /etc/config/observatory 2>/dev/null || true
	fi
	if [ -s "$SAVE_DIR/truba_proxy" ]; then
		cp "$SAVE_DIR/truba_proxy" /etc/config/truba_proxy
		chmod 644 /etc/config/truba_proxy 2>/dev/null || true
	fi
	if [ -s "$SAVE_DIR/cache.db" ]; then
		mkdir -p /tmp/truba_proxy 2>/dev/null || true
		cp "$SAVE_DIR/cache.db" /tmp/truba_proxy/cache.db 2>/dev/null || true
	fi
fi
rm -f /etc/config/observatory.apk-new /etc/config/truba_proxy.apk-new 2>/dev/null || true

if [ -w /proc/sys/net/netfilter/nf_conntrack_acct ]; then
	echo 1 > /proc/sys/net/netfilter/nf_conntrack_acct
fi

rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache/* /www/observatory 2>/dev/null || true

log "Restarting services..."
/etc/init.d/rpcd reload >/dev/null 2>&1 || /etc/init.d/rpcd restart >/dev/null 2>&1 || true
# Existing LuCI sessions were created before the new RPC objects/ACL groups
# existed. Grant them access in place so no manual logout/login is required.
if command -v ubus >/dev/null 2>&1; then
	for OBS_SESSION_ID in $(ubus call session list 2>/dev/null | sed -n 's/.*"ubus_rpc_session"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | grep -v '^00000000000000000000000000000000$'); do
		if ubus -t 2 call session get "{\"ubus_rpc_session\":\"${OBS_SESSION_ID}\"}" 2>/dev/null | grep -q '"username"[[:space:]]*:[[:space:]]*"root"'; then
			ubus -t 2 call session grant "{\"ubus_rpc_session\":\"${OBS_SESSION_ID}\",\"scope\":\"ubus\",\"objects\":[[\"luci.observatory\",\"*\"],[\"luci.truba_proxy\",\"*\"]]}" >/dev/null 2>&1 || true
		fi
	done
fi
/etc/init.d/uhttpd restart >/dev/null 2>&1 || true
if [ -x /etc/init.d/observatory_d ]; then
	/etc/init.d/observatory_d enable >/dev/null 2>&1 || true
	/etc/init.d/observatory_d restart >/dev/null 2>&1 || true
fi
if [ -x /etc/init.d/truba_proxy ]; then
	/etc/init.d/truba_proxy enable >/dev/null 2>&1 || true
	TP_MODE="$(uci -q get truba_proxy.settings.mode 2>/dev/null || echo '')"
	TP_EN="$(uci -q get truba_proxy.settings.enabled 2>/dev/null || echo '0')"
	if [ "$TP_MODE" = "managed" ] && [ "$TP_EN" = "1" ] && [ -x /usr/libexec/truba_proxy.uc ]; then
		log "Restoring previously active truba-proxy service..."
		ucode /usr/libexec/truba_proxy.uc apply >/dev/null 2>&1 || warn "truba-proxy apply reported an issue — check Proxy -> Логи in LuCI."
	fi
fi

LAN_IP="$(uci -q get network.lan.ipaddr 2>/dev/null || echo '192.168.1.1')"
echo ""
log "Observatory installed successfully!"
printf '    LuCI Panel : http://%s/cgi-bin/luci/admin/observatory\n' "$LAN_IP"
printf '    Health API : http://%s:9095/api/health\n' "$LAN_IP"
printf '    Tip        : Hard-refresh LuCI (Ctrl+F5) after upgrade.\n'
