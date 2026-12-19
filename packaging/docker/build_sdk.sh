#!/usr/bin/env bash
set -euo pipefail

# Container-side worker script executed inside official openwrt/sdk images.
# Expects:
#   /src  - read-only repo root containing luci-app-observatory/ and observatory-daemon/
#   /out  - writable host output directory
# Environment:
#   ARCH_ID      - architecture identifier used for output subdirectory (optional; autodetected fallback)
#   BUILD_LUCI   - 1 to also compile luci-app-observatory (all-arch), 0 to compile daemon only
#   JOBS         - parallel make jobs (default: nproc)
#   UPDATE_FEEDS - 1 to force OpenWrt feeds update/reinstall even when cached

SRC_DIR="${SRC_DIR:-/src}"
OUT_DIR="${OUT_DIR:-/out}"
BUILD_LUCI="${BUILD_LUCI:-1}"
JOBS="${JOBS:-$(nproc 2>/dev/null || echo 2)}"
UPDATE_FEEDS="${UPDATE_FEEDS:-0}"

bootstrap_openwrt_sdk() {
	if [ -d keys ] && [ ! -d .observatory_keys ]; then
		cp -a keys .observatory_keys
	fi

	if grep -q 'DOWNLOAD_FILE' ./setup.sh && grep -q 'sha256sums' ./setup.sh; then
		local target="${TARGET:-x86/64}"
		local version_path="${VERSION_PATH:-snapshots}"
		local primary_host="${UPSTREAM_URL:-https://downloads.openwrt.org}"
		primary_host="${primary_host%/}"
		local fallback_host="${FILE_HOST:-https://mirror-03.infra.openwrt.org}"
		case "${fallback_host}" in
			http://*|https://*) ;;
			*) fallback_host="https://${fallback_host}" ;;
		esac
		fallback_host="${fallback_host%/}"
		local file_host="${primary_host}"
		local download_file="${DOWNLOAD_FILE:-sdk-.*.Linux-x86_64.tar.[xz|zst]}"
		local download_path="${version_path}/targets/${target}"

		if ls .observatory_keys/*.asc >/dev/null 2>&1; then
			gpg --import .observatory_keys/*.asc
		elif ls keys/*.asc >/dev/null 2>&1; then
			gpg --import keys/*.asc
		fi

		# During snapshot publication, a CDN may serve files from two builds.
		# Always fetch the pair together and keep the host that verified it.
		local attempt manifest_url query=""
		for attempt in 1 2 3; do
			case "${attempt}" in
				1) file_host="${primary_host}" ;;
				2) file_host="${fallback_host}" ;;
				3) file_host="${primary_host}"; query="?retry=$(date +%s)" ;;
			esac
			manifest_url="${file_host}/${download_path}/sha256sums"
			if wget -nv --no-cache --tries=3 --timeout=20 --read-timeout=30 "${manifest_url}${query}" -O sha256sums \
				&& wget -nv --no-cache --tries=3 --timeout=20 --read-timeout=30 "${manifest_url}.asc${query}" -O sha256sums.asc \
				&& gpg --with-fingerprint --verify sha256sums.asc sha256sums; then
				break
			fi
			if [ "${attempt}" -eq 3 ]; then
				echo "ERROR: Could not verify signed SDK checksums for ${download_path}" >&2
				return 1
			fi
			echo "WARN: Could not verify ${manifest_url}, retrying both files..." >&2
			sleep 3
		done

		local file_name
		file_name="$(grep "${download_file}" sha256sums | head -n 1 | cut -d "*" -f 2 || true)"
		if [ -z "${file_name}" ]; then
			echo "ERROR: No file matching '${download_file}' found in sha256sums" >&2
			exit 1
		fi

		grep -F "*${file_name}" sha256sums > sha256sums_min || grep "${file_name}" sha256sums > sha256sums_min
		cat sha256sums_min

		if [ -f "${file_name}" ] && sha256sum -c sha256sums_min >/dev/null 2>&1; then
			echo "==> Reusing verified cached SDK archive: ${file_name}"
		else
			echo "==> Downloading OpenWrt SDK archive: ${file_name} (resumable, live progress)..."
			if [ -f "${file_name}" ]; then
				echo "    Resuming partial download: ${file_name}"
			fi
			if ! wget --continue --progress=dot:mega --tries=5 --timeout=30 --read-timeout=60 \
				"${file_host}/${download_path}/${file_name}"; then
				if [ -f "${file_name}" ]; then
					echo "WARN: Resumed download failed; removing partial '${file_name}' and retrying clean download..." >&2
					rm -f "${file_name}"
					wget --progress=dot:mega --tries=5 --timeout=30 --read-timeout=60 \
						"${file_host}/${download_path}/${file_name}"
				else
					exit 1
				fi
			fi
			if ! sha256sum -c sha256sums_min; then
				echo "WARN: Checksum mismatch for '${file_name}' after download/resume; retrying clean download..." >&2
				rm -f "${file_name}"
				wget --progress=dot:mega --tries=5 --timeout=30 --read-timeout=60 \
					"${file_host}/${download_path}/${file_name}"
				sha256sum -c sha256sums_min
			fi
		fi

		echo "==> Extracting ${file_name}..."
		tar xf "${file_name}" --strip=1 --no-same-owner -C .
		rm -vrf sha256sums sha256sums_min sha256sums.asc "${file_name}" keys .observatory_keys
		printf '%s\n' "${file_name}" > ./.observatory_sdk_ready
	else
		echo "==> Bootstrapping OpenWrt SDK via ./setup.sh..."
		./setup.sh
		touch ./.observatory_sdk_ready
	fi
}

if [ -d /builder ]; then
	cd /builder
fi

# Modern openwrt/sdk Docker images start without rules.mk/scripts and bootstrap via ./setup.sh
if [ -f ./rules.mk ] && [ -x ./scripts/feeds ] && { [ ! -x ./setup.sh ] || [ -f ./.observatory_sdk_ready ]; }; then
	cached_sdk=""
	if [ -s ./.observatory_sdk_ready ]; then
		cached_sdk=" ($(cat ./.observatory_sdk_ready))"
	fi
	echo "==> Using cached OpenWrt SDK in ${PWD}${cached_sdk}"
elif [ -x ./setup.sh ]; then
	echo "==> Bootstrapping OpenWrt SDK..."
	bootstrap_openwrt_sdk
fi

if [ ! -f ./rules.mk ]; then
	FOUND_RULES="$(find . -maxdepth 2 -name rules.mk -print -quit 2>/dev/null || true)"
	if [ -n "${FOUND_RULES}" ]; then
		cd "$(dirname "${FOUND_RULES}")"
	else
		echo "ERROR: OpenWrt SDK directory (rules.mk) not found in ${PWD}" >&2
		ls -la "${PWD}" >&2 || true
		exit 1
	fi
fi
SDK_DIR="${PWD}"

if [ ! -x ./scripts/feeds ]; then
	echo "ERROR: ./scripts/feeds not found in ${SDK_DIR}" >&2
	exit 1
fi

echo "==> Staging Observatory package sources into ${SDK_DIR}/package/observatory (BUILD_LUCI=${BUILD_LUCI})..."
rm -rf package/observatory
mkdir -p package/observatory
cp -a "${SRC_DIR}/observatory-daemon" package/observatory/observatory-daemon
if [ "${BUILD_LUCI}" = "1" ]; then
	cp -a "${SRC_DIR}/luci-app-observatory" package/observatory/luci-app-observatory
	if [ -d "${SRC_DIR}/truba-proxy" ]; then
		cp -a "${SRC_DIR}/truba-proxy" package/observatory/truba-proxy
	fi
else
	# observatory-daemon Makefile copies ../luci-app-observatory/daemon during Build/Prepare
	mkdir -p package/observatory/luci-app-observatory
	cp -a "${SRC_DIR}/luci-app-observatory/daemon" package/observatory/luci-app-observatory/daemon
fi
rm -rf package/observatory/luci-app-observatory/daemon/build

# Clear only Observatory build/package outputs so cached SDKs always compile fresh /src sources
rm -rf build_dir/target-*/observatory-daemon* \
       build_dir/target-*/luci-app-observatory* \
       build_dir/target-*/truba-proxy* \
       tmp/info/.packageinfo-*observatory* \
       tmp/info/.packageinfo-*truba-proxy* \
       tmp/info/.files-packageinfo.mk \
       tmp/.packageinfo 2>/dev/null || true
if [ -d bin/packages ]; then
	find bin/packages -type f \( \
		-name 'observatory-daemon*.apk' -o -name 'observatory-daemon*.ipk' -o \
		-name 'luci-app-observatory*.apk' -o -name 'luci-app-observatory*.ipk' -o \
		-name 'truba-proxy*.apk' -o -name 'truba-proxy*.ipk' \
	\) -delete 2>/dev/null || true
fi

# Prefer fast GitHub mirrors over git.openwrt.org (which frequently throttles CI runners),
# keeping a backup to fall back cleanly if needed.
rewrite_feeds_to_github() {
	[ -f feeds.conf.default ] || return 0
	[ -f .feeds.conf.default.orig ] || cp feeds.conf.default .feeds.conf.default.orig
	sed -i \
		-e 's|https://git\.openwrt\.org/openwrt/openwrt\.git|https://github.com/openwrt/openwrt.git|g' \
		-e 's|https://git\.openwrt\.org/project/luci\.git|https://github.com/openwrt/luci.git|g' \
		-e 's|https://git\.openwrt\.org/feed/packages\.git|https://github.com/openwrt/packages.git|g' \
		-e 's|https://git\.openwrt\.org/feed/routing\.git|https://github.com/openwrt/routing.git|g' \
		-e 's|https://git\.openwrt\.org/feed/telephony\.git|https://github.com/openwrt/telephony.git|g' \
		feeds.conf.default
}

NEED_FEEDS_UPDATE=0
if [ "${UPDATE_FEEDS}" = "1" ] || [ ! -f ./feeds/base.index ]; then
	NEED_FEEDS_UPDATE=1
elif [ "${BUILD_LUCI}" = "1" ] && { [ ! -f ./feeds/luci.index ] || [ ! -d ./package/feeds/luci ] || [ ! -f ./.observatory_luci_feeds_ready ]; }; then
	NEED_FEEDS_UPDATE=1
elif [ ! -f ./.observatory_feeds_ready ]; then
	NEED_FEEDS_UPDATE=1
fi

if [ "${NEED_FEEDS_UPDATE}" = "1" ]; then
	rewrite_feeds_to_github
	FEEDS_TO_UPDATE=(base)
	FEED_PKGS=(ubus libubus libubox libblobmsg-json)
	if [ "${BUILD_LUCI}" = "1" ]; then
		FEEDS_TO_UPDATE+=(luci)
		FEED_PKGS+=(ucode ucode-mod-fs ucode-mod-uci rpcd rpcd-mod-ucode luci-base)
	fi

	echo "==> Updating OpenWrt feeds (${FEEDS_TO_UPDATE[*]})..."
	if ! ./scripts/feeds update "${FEEDS_TO_UPDATE[@]}"; then
		echo "WARN: GitHub feed mirror update failed; restoring feeds.conf.default and retrying upstream..." >&2
		[ -f .feeds.conf.default.orig ] && cp .feeds.conf.default.orig feeds.conf.default
		./scripts/feeds update "${FEEDS_TO_UPDATE[@]}"
	fi

	echo "==> Installing feed dependencies..."
	for p in "${FEED_PKGS[@]}"; do
		./scripts/feeds install "${p}" >/dev/null 2>&1 || ./scripts/feeds install "${p}" || true
	done
	touch ./.observatory_feeds_ready
	[ "${BUILD_LUCI}" = "1" ] && touch ./.observatory_luci_feeds_ready || true
else
	echo "==> Using cached OpenWrt feeds (${BUILD_LUCI}) — pass --update-feeds to refresh."
fi

echo "==> Running make defconfig..."
make defconfig >/dev/null

# Ensure packages are enabled (=m) in .config so dependencies and packaging rules resolve cleanly
CFG_PKGS=(CONFIG_PACKAGE_observatory-daemon)
if [ "${BUILD_LUCI}" = "1" ]; then
	CFG_PKGS+=(CONFIG_PACKAGE_luci-app-observatory CONFIG_PACKAGE_truba-proxy)
fi
for pkg in "${CFG_PKGS[@]}"; do
	if grep -q "^# ${pkg} is not set" .config 2>/dev/null; then
		sed -i "s/^# ${pkg} is not set/${pkg}=m/" .config
	elif ! grep -q "^${pkg}=" .config 2>/dev/null; then
		echo "${pkg}=m" >> .config
	fi
done
make defconfig >/dev/null

echo "==> Compiling observatory-daemon (-j${JOBS})..."
if ! make package/observatory/observatory-daemon/compile -j"${JOBS}"; then
	echo "WARN: parallel compile failed; retrying single-threaded with V=sc..."
	make package/observatory/observatory-daemon/compile -j1 V=sc
fi

if [ "${BUILD_LUCI}" = "1" ]; then
	echo "==> Compiling luci-app-observatory (-j${JOBS})..."
	if ! make package/observatory/luci-app-observatory/compile -j"${JOBS}"; then
		echo "WARN: parallel luci compile failed; retrying single-threaded with V=sc..."
		make package/observatory/luci-app-observatory/compile -j1 V=sc
	fi

	if [ -d package/observatory/truba-proxy ]; then
		echo "==> Compiling truba-proxy (-j${JOBS})..."
		if ! make package/observatory/truba-proxy/compile -j"${JOBS}"; then
			echo "WARN: parallel truba-proxy compile failed; retrying single-threaded with V=sc..."
			make package/observatory/truba-proxy/compile -j1 V=sc
		fi
	fi
fi

# Collect built .apk (OpenWrt 25.12+ / main) or .ipk (OpenWrt <= 24.10) artifacts
DAEMON_PKGS=()
while IFS= read -r -d '' f; do
	DAEMON_PKGS+=("$f")
done < <(find bin/packages -type f \( -name 'observatory-daemon*.apk' -o -name 'observatory-daemon*.ipk' \) -print0 2>/dev/null)

if [ "${#DAEMON_PKGS[@]}" -eq 0 ]; then
	echo "ERROR: observatory-daemon package (.apk/.ipk) was not produced under bin/packages/" >&2
	find bin -maxdepth 5 -type f 2>/dev/null || true
	exit 1
fi

RESOLVED_ARCH="${ARCH_ID:-}"
if [ -z "${RESOLVED_ARCH}" ]; then
	# Extract arch directory from bin/packages/<arch>/...
	RESOLVED_ARCH="$(printf '%s\n' "${DAEMON_PKGS[0]}" | awk -F/ '{for (i=1;i<=NF;i++) if ($i=="packages" && i+1<=NF) {print $(i+1); exit}}')"
	RESOLVED_ARCH="${RESOLVED_ARCH:-target}"
fi

mkdir -p "${OUT_DIR}/${RESOLVED_ARCH}"
for f in "${DAEMON_PKGS[@]}"; do
	cp -f "${f}" "${OUT_DIR}/${RESOLVED_ARCH}/"
	echo "    BUILT [${RESOLVED_ARCH}]: $(basename "${f}") ($(wc -c < "${f}" | awk '{print $1}') bytes)"
done

if [ "${BUILD_LUCI}" = "1" ]; then
	LUCI_PKGS=()
	while IFS= read -r -d '' f; do
		LUCI_PKGS+=("$f")
	done < <(find bin/packages -type f \( -name 'luci-app-observatory*.apk' -o -name 'luci-app-observatory*.ipk' \) -print0 2>/dev/null)

	if [ "${#LUCI_PKGS[@]}" -eq 0 ]; then
		echo "ERROR: luci-app-observatory package (.apk/.ipk) was not produced under bin/packages/" >&2
		exit 1
	fi

	mkdir -p "${OUT_DIR}/all"
	for f in "${LUCI_PKGS[@]}"; do
		cp -f "${f}" "${OUT_DIR}/all/"
		echo "    BUILT [all]: $(basename "${f}") ($(wc -c < "${f}" | awk '{print $1}') bytes)"
	done

	if [ -d package/observatory/truba-proxy ]; then
		TRUBA_PKGS=()
		while IFS= read -r -d '' f; do
			TRUBA_PKGS+=("$f")
		done < <(find bin/packages -type f \( -name 'truba-proxy*.apk' -o -name 'truba-proxy*.ipk' \) -print0 2>/dev/null)

		for f in "${TRUBA_PKGS[@]}"; do
			cp -f "${f}" "${OUT_DIR}/all/"
			echo "    BUILT [all]: $(basename "${f}") ($(wc -c < "${f}" | awk '{print $1}') bytes)"
		done
	fi
fi

echo "==> SDK build complete for ${RESOLVED_ARCH}."
