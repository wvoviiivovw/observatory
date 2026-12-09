#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SDK_WORKER="${SCRIPT_DIR}/packaging/docker/build_sdk.sh"

TAG="${OPENWRT_SDK_TAG:-openwrt-25.12}"
OUT_DIR="${SCRIPT_DIR}/dist/packages"
ARCH_FILTER="all"
JOBS="$(nproc 2>/dev/null || echo 4)"
PARALLEL=1
ENGINE="${CONTAINER_ENGINE:-}"
PULL_IMAGE=0
DRY_RUN=0
SKIP_EXISTING=0
CONTINUE_ON_ERROR=0
DAEMON_ONLY=0
CUSTOM_SDKS=()

if [ -n "${OBSERVATORY_SDK_CACHE:-}" ]; then
	USE_SDK_CACHE="${OBSERVATORY_SDK_CACHE}"
elif [ "${CI:-}" = "true" ]; then
	USE_SDK_CACHE=0
else
	USE_SDK_CACHE=1
fi
REFRESH_SDK=0
UPDATE_FEEDS=0

# All supported OpenWrt package architectures -> SDK image target-subtarget
# Format: ARCH_ID|SDK_TARGET|TIER|DESCRIPTION
PLATFORMS=(
	# ---- Core (10 mainstream OpenWrt router & server architectures) ----
	"aarch64_cortex-a53|mediatek-filogic|core|ARM64 Cortex-A53 (GL.iNet Flint 2, Xiaomi AX3000T/AX6000, Cudy WR3000, NanoPi R2S/R4S)"
	"aarch64_cortex-a72|bcm27xx-bcm2711|core|ARM64 Cortex-A72 (Raspberry Pi 4/CM4, NanoPi R5S/R6S)"
	"aarch64_cortex-a76|bcm27xx-bcm2712|core|ARM64 Cortex-A76 (Raspberry Pi 5 / CM5)"
	"aarch64_generic|armsr-armv8|core|Generic ARM64 (QEMU / KVM / Cloud VMs / SBBR)"
	"x86_64|x86-64|core|x86_64 Mini-PCs & VMs (Intel N100/J4125, AMD, Proxmox/KVM)"
	"arm_cortex-a7_neon-vfpv4|ipq40xx-generic|core|ARMv7 Cortex-A7 NEON (Qualcomm IPQ40xx / Linksys EA6350/MR8300)"
	"arm_cortex-a9_vfpv3-d16|mvebu-cortexa9|core|ARMv7 Cortex-A9 VFPv3 (Linksys WRT1900AC/WRT3200ACM, Turris Omnia)"
	"arm_cortex-a15_neon-vfpv4|ipq806x-generic|core|ARMv7 Cortex-A15 NEON (Qualcomm IPQ806x / Netgear R7800/XR500)"
	"mipsel_24kc|ramips-mt7621|core|MIPS LE 24Kc (MT7621: Xiaomi 3G/4A Gigabit, EdgeRouter X, Keenetic)"
	"mips_24kc|ath79-generic|core|MIPS BE 24Kc (Qualcomm Atheros ath79: TP-Link Archer C7)"

	# ---- Extended (12 additional OpenWrt x86, ARM, MIPS, RISC-V, PowerPC targets) ----
	"i386_pentium4|x86-generic|extended|x86 32-bit Pentium4 (legacy embedded x86 routers)"
	"i386_pentium-mmx|x86-geode|extended|x86 32-bit Geode / Pentium-MMX (ALIX / legacy boards)"
	"arm_cortex-a7_vfpv4|mediatek-mt7623|extended|ARMv7 Cortex-A7 VFPv4 (MediaTek MT7623 / Banana Pi R2)"
	"arm_cortex-a9|bcm53xx-generic|extended|ARMv7 Cortex-A9 (Broadcom BCM4708/BCM53xx: Asus RT-AC68U, Netgear R7000)"
	"arm_arm1176jzf-s_vfp|bcm27xx-bcm2708|extended|ARMv6 ARM11 (Raspberry Pi 1 / Zero / Zero W)"
	"arm_xscale|kirkwood-generic|extended|ARMv5TE Kirkwood (Marvell Kirkwood / Linksys E4200v2, NAS)"
	"mipsel_74kc|bcm47xx-mips74k|extended|MIPS LE 74Kc (Broadcom BCM47xx MIPS74k)"
	"mips_mips32|bmips-bcm6328|extended|MIPS BE generic mips32 (Broadcom BMIPS xDSL gateways)"
	"mips64_octeonplus|octeon-generic|extended|MIPS64 Octeon+ (Ubiquiti EdgeRouter Pro / Lite, Cavium Octeon)"
	"riscv64_riscv64|sifiveu-generic|extended|RISC-V 64-bit RV64GC (StarFive VisionFive / SiFive Unleashed / QEMU)"
	"powerpc_8548|mpc85xx-p1010|extended|PowerPC e500v2 (Freescale P1010/P1020 routers, TP-Link TL-WDR4900)"
	"powerpc_464fp|apm821xx-nand|extended|PowerPC 464FP (AppliedMicro APM82181 / WD MyBook Live / Netgear WNDR4700)"
)

usage() {
	cat <<'EOF'
Usage: ./build_packages.sh [options]

Builds OpenWrt packages for Observatory using official openwrt/sdk container images:
  - luci-app-observatory (all-arch frontend, ucode, rpcd, QoS, ACL)
  - observatory-daemon   (arch-specific native C++20 HTTP/WS telemetry daemon)
  - truba-proxy          (optional all-arch router proxy orchestrator & sing-box manager)

OpenWrt 25.12+ and 'main' produce native .apk packages; 'openwrt-24.10' produces .ipk.

Options:
  --list                    List supported architectures, tiers, and SDK image targets
  --arch <spec>             all (22 targets, default), core (10), extended (12),
                            or comma-separated list of ARCH_IDs
  --sdk <arch=target>       Override or add custom ARCH_ID=SDK_TARGET mapping (repeatable)
  --tag <branch>            OpenWrt SDK tag/branch (default: openwrt-25.12)
                            Examples: openwrt-25.12, main, openwrt-24.10
  --out <dir>               Output directory (default: ./dist/packages)
  --jobs <N>                Parallel make jobs inside each SDK container (default: nproc)
  --parallel <N>            Concurrent SDK container builds (default: 1)
  --engine <tool>           Container runtime: docker or podman (default: auto-detect)
  --pull                    Pull latest openwrt/sdk image before building each target
  --no-cache                Disable persistent Docker/Podman SDK volume cache (/builder)
  --refresh-sdk             Recreate cached SDK volume for selected targets (fresh download)
  --update-feeds            Force OpenWrt feeds (base, luci) update inside cached SDK
  --skip-existing           Skip target if observatory-daemon package already exists in --out
  --daemon-only             Build only arch-specific observatory-daemon (skip luci-app-observatory / truba-proxy)
  --continue-on-error       Keep building remaining targets if one SDK fails
  --dry-run                 Validate arguments and print commands without launching containers
  -h, --help                Show this help message

Examples:
  ./build_packages.sh --list
  ./build_packages.sh --arch all --parallel 4 --continue-on-error
  ./build_packages.sh --arch core --skip-existing
  ./build_packages.sh --arch aarch64_cortex-a53,x86_64,riscv64_riscv64
  ./build_packages.sh --sdk custom_arm=mvebu-cortexa53 --arch custom_arm
  ./build_packages.sh --dry-run
EOF
}

list_platforms() {
	printf '%-26s %-18s %-9s %s\n' "ARCH_ID" "SDK_IMAGE_TARGET" "TIER" "TYPICAL DEVICES"
	printf '%-26s %-18s %-9s %s\n' "--------------------------" "------------------" "---------" "---------------------------------------------------------------"
	for entry in "${PLATFORMS[@]}"; do
		IFS='|' read -r arch target tier desc <<< "${entry}"
		printf '%-26s %-18s %-9s %s\n' "${arch}" "${target}" "${tier}" "${desc}"
	done
}

trim_ws() {
	local s="$1"
	s="${s#"${s%%[![:space:]]*}"}"
	s="${s%"${s##*[![:space:]]}"}"
	printf '%s' "${s}"
}

while [ $# -gt 0 ]; do
	case "$1" in
		--list)
			list_platforms
			exit 0
			;;
		--arch)
			[ $# -ge 2 ] || { echo "ERROR: --arch requires a value" >&2; exit 1; }
			ARCH_FILTER="$2"
			shift
			;;
		--sdk)
			[ $# -ge 2 ] || { echo "ERROR: --sdk requires <arch=target>" >&2; exit 1; }
			CUSTOM_SDKS+=("$2")
			shift
			;;
		--tag)
			[ $# -ge 2 ] || { echo "ERROR: --tag requires a value" >&2; exit 1; }
			TAG="$2"
			shift
			;;
		--out)
			[ $# -ge 2 ] || { echo "ERROR: --out requires a value" >&2; exit 1; }
			OUT_DIR="$2"
			shift
			;;
		--jobs)
			[ $# -ge 2 ] || { echo "ERROR: --jobs requires a number" >&2; exit 1; }
			JOBS="$2"
			shift
			;;
		--parallel)
			[ $# -ge 2 ] || { echo "ERROR: --parallel requires a number" >&2; exit 1; }
			PARALLEL="$2"
			shift
			;;
		--engine)
			[ $# -ge 2 ] || { echo "ERROR: --engine requires docker or podman" >&2; exit 1; }
			ENGINE="$2"
			shift
			;;
		--pull)
			PULL_IMAGE=1
			;;
		--no-cache)
			USE_SDK_CACHE=0
			;;
		--refresh-sdk)
			REFRESH_SDK=1
			;;
		--update-feeds)
			UPDATE_FEEDS=1
			;;
		--skip-existing)
			SKIP_EXISTING=1
			;;
		--daemon-only)
			DAEMON_ONLY=1
			;;
		--continue-on-error)
			CONTINUE_ON_ERROR=1
			;;
		--dry-run)
			DRY_RUN=1
			;;
		-h|--help)
			usage
			exit 0
			;;
		*)
			echo "ERROR: Unknown option: $1" >&2
			usage >&2
			exit 1
			;;
	esac
	shift
done

if [ ! -f "${SDK_WORKER}" ]; then
	echo "ERROR: Missing SDK worker script: ${SDK_WORKER}" >&2
	exit 1
fi

if ! [[ "${JOBS}" =~ ^[1-9][0-9]*$ ]]; then
	echo "ERROR: --jobs must be a positive integer (got: ${JOBS})" >&2
	exit 1
fi

if ! [[ "${PARALLEL}" =~ ^[1-9][0-9]*$ ]]; then
	echo "ERROR: --parallel must be a positive integer (got: ${PARALLEL})" >&2
	exit 1
fi

# Apply any --sdk arch=target overrides or additions to PLATFORMS
if [ "${#CUSTOM_SDKS[@]}" -gt 0 ]; then
	for spec in "${CUSTOM_SDKS[@]}"; do
		if [[ "${spec}" != *=* ]]; then
			echo "ERROR: Invalid --sdk '${spec}', expected format <arch_id=target-subtarget>" >&2
			exit 1
		fi
		c_arch="$(trim_ws "${spec%%=*}")"
		c_target="$(trim_ws "${spec#*=}")"
		if [ -z "${c_arch}" ] || [ -z "${c_target}" ]; then
			echo "ERROR: Invalid --sdk '${spec}', arch and target must be non-empty" >&2
			exit 1
		fi
		replaced=0
		for i in "${!PLATFORMS[@]}"; do
			IFS='|' read -r p_arch _ p_tier p_desc <<< "${PLATFORMS[$i]}"
			if [ "${p_arch}" = "${c_arch}" ]; then
				PLATFORMS[$i]="${c_arch}|${c_target}|${p_tier}|${p_desc} [custom sdk]"
				replaced=1
				break
			fi
		done
		if [ "${replaced}" -eq 0 ]; then
			PLATFORMS+=("${c_arch}|${c_target}|custom|Custom OpenWrt target (${c_target})")
		fi
	done
fi

SELECTED=()
case "${ARCH_FILTER}" in
	all)
		SELECTED=("${PLATFORMS[@]}")
		;;
	core|extended)
		for entry in "${PLATFORMS[@]}"; do
			IFS='|' read -r _ _ tier _ <<< "${entry}"
			if [ "${tier}" = "${ARCH_FILTER}" ]; then
				SELECTED+=("${entry}")
			fi
		done
		;;
	*)
		IFS=',' read -ra req_arches <<< "${ARCH_FILTER}"
		for req in "${req_arches[@]}"; do
			req="$(trim_ws "${req}")"
			[ -n "${req}" ] || continue
			found=""
			for entry in "${PLATFORMS[@]}"; do
				IFS='|' read -r arch _ _ _ <<< "${entry}"
				if [ "${arch}" = "${req}" ]; then
					found="${entry}"
					break
				fi
			done
			if [ -z "${found}" ]; then
				echo "ERROR: Unknown architecture '${req}'. Run ./build_packages.sh --list or pass --sdk ${req}=<target-subtarget>." >&2
				exit 1
			fi
			SELECTED+=("${found}")
		done
		;;
esac

if [ "${#SELECTED[@]}" -eq 0 ]; then
	echo "ERROR: No architectures selected." >&2
	exit 1
fi

if [ -z "${ENGINE}" ]; then
	if command -v docker >/dev/null 2>&1; then
		ENGINE="docker"
	elif command -v podman >/dev/null 2>&1; then
		ENGINE="podman"
	else
		ENGINE="docker"
	fi
fi

case "${OUT_DIR}" in
	/*) OUT_DIR_ABS="${OUT_DIR}" ;;
	*)  OUT_DIR_ABS="$(pwd)/${OUT_DIR#./}" ;;
esac
OUT_DIR_ABS="${OUT_DIR_ABS%/}"

if [ "${DRY_RUN}" -ne 1 ]; then
	if ! command -v "${ENGINE}" >/dev/null 2>&1; then
		echo "ERROR: Container engine '${ENGINE}' not found in PATH. Install Docker or Podman first." >&2
		exit 1
	fi
	if ! "${ENGINE}" info >/dev/null 2>&1; then
		echo "ERROR: Container daemon (${ENGINE}) is not running or inaccessible." >&2
		exit 1
	fi
	mkdir -p "${OUT_DIR_ABS}" "${OUT_DIR_ABS}/logs"
	chmod 0777 "${OUT_DIR_ABS}" "${OUT_DIR_ABS}/logs" 2>/dev/null || true
fi

has_existing_daemon_pkg() {
	local arch="$1"
	local dir="${OUT_DIR_ABS}/${arch}"
	[ -d "${dir}" ] || return 1
	find "${dir}" -maxdepth 1 -type f \( -name 'observatory-daemon*.apk' -o -name 'observatory-daemon*.ipk' \) -print -quit 2>/dev/null | grep -q .
}

has_existing_luci_pkg() {
	local dir="${OUT_DIR_ABS}/all"
	[ -d "${dir}" ] || return 1
	find "${dir}" -maxdepth 1 -type f \( -name 'luci-app-observatory*.apk' -o -name 'luci-app-observatory*.ipk' \) -print -quit 2>/dev/null | grep -q .
}

has_existing_truba_pkg() {
	local dir="${OUT_DIR_ABS}/all"
	[ -d "${dir}" ] || return 1
	find "${dir}" -maxdepth 1 -type f \( -name 'truba-proxy*.apk' -o -name 'truba-proxy*.ipk' \) -print -quit 2>/dev/null | grep -q .
}

sdk_cache_volume_name() {
	local target="$1"
	local tag="$2"
	local clean
	clean="$(printf '%s-%s' "${target}" "${tag}" | tr -c 'a-zA-Z0-9_.-' '-')"
	clean="${clean%-}"
	printf 'observatory-sdk-%s' "${clean}"
}

run_single_target() {
	local entry="$1"
	local build_luci="$2"
	local log_file="${3:-}"
	local arch target tier desc image cache_vol
	local run_args=()
	IFS='|' read -r arch target tier desc <<< "${entry}"
	image="openwrt/sdk:${target}-${TAG}"

	if [ "${PULL_IMAGE}" -eq 1 ]; then
		if [ -n "${log_file}" ]; then
			"${ENGINE}" pull "${image}" >>"${log_file}" 2>&1 || return $?
		else
			"${ENGINE}" pull "${image}" || return $?
		fi
	fi

	run_args=(
		run --rm
		-e ARCH_ID="${arch}"
		-e BUILD_LUCI="${build_luci}"
		-e JOBS="${JOBS}"
		-e UPDATE_FEEDS="${UPDATE_FEEDS}"
		-v "${SCRIPT_DIR}:/src:ro"
		-v "${OUT_DIR_ABS}:/out"
		-v "${SDK_WORKER}:/build_sdk.sh:ro"
	)

	if [ "${USE_SDK_CACHE}" = "1" ]; then
		cache_vol="$(sdk_cache_volume_name "${target}" "${TAG}")"
		if [ "${REFRESH_SDK}" -eq 1 ]; then
			if [ -n "${log_file}" ]; then
				echo "    Refreshing SDK cache volume: ${cache_vol}" >>"${log_file}"
			else
				echo "    Refreshing SDK cache volume: ${cache_vol}"
			fi
			"${ENGINE}" volume rm "${cache_vol}" >/dev/null 2>&1 || true
		fi
		run_args+=(-v "${cache_vol}:/builder")
	fi

	run_args+=("${image}" bash /build_sdk.sh)

	if [ -n "${log_file}" ]; then
		"${ENGINE}" "${run_args[@]}" >>"${log_file}" 2>&1
	else
		"${ENGINE}" "${run_args[@]}"
	fi
}

if [ "${USE_SDK_CACHE}" = "1" ]; then
	cache_desc="enabled (named volume)"
	[ "${REFRESH_SDK}" -eq 1 ] && cache_desc="${cache_desc}, refresh"
	[ "${UPDATE_FEEDS}" -eq 1 ] && cache_desc="${cache_desc}, update-feeds"
else
	cache_desc="disabled"
fi

echo "==> Observatory Multi-Platform Package Build"
echo "    Engine          : ${ENGINE}"
echo "    SDK Tag         : ${TAG}"
echo "    Arch Filter     : ${ARCH_FILTER} (${#SELECTED[@]} target(s))"
echo "    Output          : ${OUT_DIR_ABS}"
echo "    Parallelism     : ${PARALLEL} container(s) × ${JOBS} job(s)"
echo "    SDK Cache       : ${cache_desc}"
[ "${SKIP_EXISTING}" -eq 1 ] && echo "    Skip existing   : yes"
[ "${CONTINUE_ON_ERROR}" -eq 1 ] && echo "    Continue on err : yes"

BUILT_ARCHES=()
SKIPPED_ARCHES=()
FAILED_ARCHES=()

if [ "${DRY_RUN}" -eq 1 ]; then
	idx=0
	for entry in "${SELECTED[@]}"; do
		IFS='|' read -r arch target tier desc <<< "${entry}"
		image="openwrt/sdk:${target}-${TAG}"
		build_luci=0
		[ "${DAEMON_ONLY}" -ne 1 ] && [ "${idx}" -eq 0 ] && build_luci=1
		vol_opt=""
		cache_vol=""
		if [ "${USE_SDK_CACHE}" = "1" ]; then
			cache_vol="$(sdk_cache_volume_name "${target}" "${TAG}")"
			vol_opt=" -v ${cache_vol}:/builder"
		fi
		echo ""
		echo "==> [$((idx + 1))/${#SELECTED[@]}] ${arch} (${target}, ${tier}) — ${desc}"
		if [ "${SKIP_EXISTING}" -eq 1 ] && has_existing_daemon_pkg "${arch}"; then
			echo "    [dry-run skip] existing daemon package found in ${OUT_DIR_ABS}/${arch}"
		else
			if [ "${USE_SDK_CACHE}" = "1" ] && [ "${REFRESH_SDK}" -eq 1 ]; then
				echo "    [dry-run] ${ENGINE} volume rm ${cache_vol}"
			fi
			echo "    [dry-run] ${ENGINE} run --rm -e ARCH_ID=${arch} -e BUILD_LUCI=${build_luci} -e JOBS=${JOBS} -e UPDATE_FEEDS=${UPDATE_FEEDS} -v ${SCRIPT_DIR}:/src:ro -v ${OUT_DIR_ABS}:/out -v ${SDK_WORKER}:/build_sdk.sh:ro${vol_opt} ${image} bash /build_sdk.sh"
		fi
		idx=$((idx + 1))
	done
	echo ""
	echo "✅ Dry run completed (${#SELECTED[@]} target(s) validated)."
	exit 0
fi

QUEUE=()
idx=0
for entry in "${SELECTED[@]}"; do
	IFS='|' read -r arch target tier desc <<< "${entry}"
	if [ "${SKIP_EXISTING}" -eq 1 ] && has_existing_daemon_pkg "${arch}"; then
		echo "==> [$((idx + 1))/${#SELECTED[@]}] SKIP ${arch} (existing package in ${OUT_DIR_ABS}/${arch})"
		SKIPPED_ARCHES+=("${arch}")
	else
		QUEUE+=("${entry}")
	fi
	idx=$((idx + 1))
done

if [ "${PARALLEL}" -le 1 ]; then
	idx=0
	for entry in "${QUEUE[@]}"; do
		IFS='|' read -r arch target tier desc <<< "${entry}"
		image="openwrt/sdk:${target}-${TAG}"
		build_luci=0
		if [ "${DAEMON_ONLY}" -ne 1 ]; then
			if [ "${idx}" -eq 0 ]; then
				if [ "${SKIP_EXISTING}" -ne 1 ] || ! has_existing_luci_pkg || { [ -d "${SCRIPT_DIR}/truba-proxy" ] && ! has_existing_truba_pkg; }; then
					build_luci=1
				fi
			elif ! has_existing_luci_pkg || { [ -d "${SCRIPT_DIR}/truba-proxy" ] && ! has_existing_truba_pkg; }; then
				build_luci=1
			fi
		fi
		log_file="${OUT_DIR_ABS}/logs/${arch}.log"
		: > "${log_file}"
		echo ""
		echo "==> [$((idx + 1))/${#QUEUE[@]}] ${arch} (${target}, ${tier}) — ${desc}"
		echo "    Image: ${image} (BUILD_LUCI=${build_luci})"
		if run_single_target "${entry}" "${build_luci}" "" 2>&1 | tee -a "${log_file}"; then
			BUILT_ARCHES+=("${arch}")
		else
			rc=${PIPESTATUS[0]}
			FAILED_ARCHES+=("${arch}")
			echo "ERROR: Build failed for ${arch} (${image}, rc=${rc}). See ${log_file}" >&2
			if [ "${CONTINUE_ON_ERROR}" -ne 1 ]; then
				exit "${rc}"
			fi
		fi
		idx=$((idx + 1))
	done
else
	# Parallel container execution with sliding worker pool
	declare -A PID_TO_ARCH=()
	declare -A PID_TO_ENTRY=()
	RUNNING_PIDS=()

	wait_one_slot() {
		local next_pids=()
		local done_pid=""
		# Poll until at least one active PID finishes (portable across Bash >= 4)
		while [ "${#RUNNING_PIDS[@]}" -gt 0 ]; do
			for pid in "${RUNNING_PIDS[@]}"; do
				if ! kill -0 "${pid}" 2>/dev/null; then
					done_pid="${pid}"
					break 2
				fi
			done
			sleep 0.25
		done
		local rc=0
		wait "${done_pid}" || rc=$?
		local finished_arch="${PID_TO_ARCH[$done_pid]}"
		for pid in "${RUNNING_PIDS[@]}"; do
			[ "${pid}" = "${done_pid}" ] || next_pids+=("${pid}")
		done
		RUNNING_PIDS=("${next_pids[@]+"${next_pids[@]}"}")
		if [ "${rc}" -eq 0 ]; then
			echo "    OK   [${finished_arch}]"
			BUILT_ARCHES+=("${finished_arch}")
		else
			FAILED_ARCHES+=("${finished_arch}")
			echo "    FAIL [${finished_arch}] (rc=${rc}) — see ${OUT_DIR_ABS}/logs/${finished_arch}.log" >&2
			if [ "${CONTINUE_ON_ERROR}" -ne 1 ]; then
				for pid in "${RUNNING_PIDS[@]}"; do
					kill "${pid}" 2>/dev/null || true
				done
				wait || true
				exit "${rc}"
			fi
		fi
	}

	idx=0
	for entry in "${QUEUE[@]}"; do
		while [ "${#RUNNING_PIDS[@]}" -ge "${PARALLEL}" ]; do
			wait_one_slot
		done
		IFS='|' read -r arch target tier desc <<< "${entry}"
		image="openwrt/sdk:${target}-${TAG}"
		build_luci=0
		if [ "${DAEMON_ONLY}" -ne 1 ] && [ "${idx}" -eq 0 ]; then
			if [ "${SKIP_EXISTING}" -ne 1 ] || ! has_existing_luci_pkg || { [ -d "${SCRIPT_DIR}/truba-proxy" ] && ! has_existing_truba_pkg; }; then
				build_luci=1
			fi
		fi
		log_file="${OUT_DIR_ABS}/logs/${arch}.log"
		: > "${log_file}"
		echo "==> [$((idx + 1))/${#QUEUE[@]}] START ${arch} (${target}, ${tier}, BUILD_LUCI=${build_luci}) -> ${log_file}"
		run_single_target "${entry}" "${build_luci}" "${log_file}" &
		pid=$!
		PID_TO_ARCH["${pid}"]="${arch}"
		PID_TO_ENTRY["${pid}"]="${entry}"
		RUNNING_PIDS+=("${pid}")
		idx=$((idx + 1))
	done

	while [ "${#RUNNING_PIDS[@]}" -gt 0 ]; do
		wait_one_slot
	done

	# Ensure all-arch luci-app-observatory and truba-proxy are built even if idx=0 failed under --continue-on-error
	if [ "${DAEMON_ONLY}" -ne 1 ] && { ! has_existing_luci_pkg || { [ -d "${SCRIPT_DIR}/truba-proxy" ] && ! has_existing_truba_pkg; }; } && [ "${#BUILT_ARCHES[@]}" -gt 0 ]; then
		fallback_arch="${BUILT_ARCHES[0]}"
		for entry in "${QUEUE[@]}"; do
			IFS='|' read -r arch _ _ _ <<< "${entry}"
			if [ "${arch}" = "${fallback_arch}" ]; then
				echo ""
				echo "==> Building all-arch packages via fallback target ${fallback_arch}..."
				run_single_target "${entry}" "1" "${OUT_DIR_ABS}/logs/${fallback_arch}_luci.log" || FAILED_ARCHES+=("${fallback_arch}:luci")
				break
			fi
		done
	fi
fi

# Generate SHA256SUMS across all built packages
if command -v sha256sum >/dev/null 2>&1; then
	(
		cd "${OUT_DIR_ABS}"
		: > SHA256SUMS
		find . -maxdepth 2 -type f \( -name '*.apk' -o -name '*.ipk' \) | LC_ALL=C sort | while IFS= read -r rel; do
			sha256sum "${rel#./}" >> SHA256SUMS
		done
	)
fi

cat > "${OUT_DIR_ABS}/README_INSTALL.txt" <<'EOF'
Observatory — OpenWrt Installation Guide
========================================

OpenWrt 25.12+ / snapshots (.apk):
----------------------------------
1. Copy packages to /tmp on the router:
     - all/luci-app-observatory-*.apk
     - <your_arch>/observatory-daemon-*.apk
     - all/truba-proxy-*.apk (optional router proxy orchestrator)

2. Install on the router:
     apk add --allow-untrusted /tmp/luci-app-observatory-*.apk /tmp/observatory-daemon-*.apk
     # Or including truba-proxy orchestrator:
     apk add --allow-untrusted /tmp/luci-app-observatory-*.apk /tmp/observatory-daemon-*.apk /tmp/truba-proxy-*.apk

   Note: Check your router architecture first with:
     apk --print-arch   (or: uname -m / ubus call system board)

3. Uninstall cleanly from the router:
     apk del luci-app-observatory observatory-daemon truba-proxy

OpenWrt 24.10 (.ipk fallback):
------------------------------
  opkg update
  opkg install /tmp/luci-app-observatory_*.ipk /tmp/observatory-daemon_*.ipk
  # Optional truba-proxy orchestrator:
  opkg install /tmp/truba-proxy_*.ipk
  # Remove:
  opkg remove luci-app-observatory observatory-daemon truba-proxy
EOF

echo ""
echo "==> Build Summary"
echo "    Built   (${#BUILT_ARCHES[@]}): ${BUILT_ARCHES[*]:-none}"
echo "    Skipped (${#SKIPPED_ARCHES[@]}): ${SKIPPED_ARCHES[*]:-none}"
echo "    Failed  (${#FAILED_ARCHES[@]}): ${FAILED_ARCHES[*]:-none}"
echo "    Checksums: ${OUT_DIR_ABS}/SHA256SUMS"
echo "    Guide    : ${OUT_DIR_ABS}/README_INSTALL.txt"

if [ "${#FAILED_ARCHES[@]}" -gt 0 ]; then
	exit 1
fi

echo "✅ All selected packages built successfully in: ${OUT_DIR_ABS}"
