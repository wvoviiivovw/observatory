#!/bin/sh
# Reproducible comparative benchmark for Observatory / truba-proxy interception modes:
#   tproxy | tun | tun_auto
#
# Usage (on an OpenWrt router with truba-proxy + sing-box + iperf3):
#   sh bench_intercept_modes.sh [options]
#
# Options:
#   --iperf-proxy HOST     iperf3 server reachable via proxied route/domain
#   --iperf-direct HOST    iperf3 server reachable directly (bypassing proxy)
#   --ping-target HOST     ICMP target for latency/jitter/loss (default: 1.1.1.1)
#   --duration SEC         iperf3 duration per test (default: 15)
#   --modes LIST           Comma/space separated modes (default: "tproxy tun tun_auto")
#   --parallel N           iperf3 streams per test (default: 1)
#   --udp-bw RATE          iperf3 UDP target bitrate per stream (default: 100M)
#   --pmtu-target HOST     Optional target for DF ping PMTU probe
#   --with-chaos           Run mode-switch, fw4 restart, WAN bounce, SIGKILL recovery checks
#   --wan-iface IFACE      OpenWrt network interface for WAN bounce (default: wan)
#   --out-dir DIR          Output directory (default: /tmp/bench_observatory_<ts>)
#   --restore-mode MODE    Restore this mode at end (default: initial UCI mode)
#   -h, --help             Show this help
#
# Safety:
#   - Never modifies sysctl, IRQ affinity, RPS/XPS, or HW offloading.
#   - Restores the original UCI intercept_mode on exit (unless --restore-mode overrides).
#   - Leaves unavailable measurements empty / "N/A" — never fabricates data.

set -u

IPERF_PROXY=""
IPERF_DIRECT=""
PING_TARGET="1.1.1.1"
DURATION=15
MODES="tproxy tun tun_auto"
UDP_BW="100M"
PARALLEL=1
PMTU_TARGET=""
WITH_CHAOS=0
WAN_IFACE="wan"
TS="$(date +%Y%m%d_%H%M%S 2>/dev/null || echo 0)"
OUT_DIR="/tmp/bench_observatory_${TS}"
RESTORE_MODE=""

usage() {
	sed -n '2,27p' "$0" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
	case "$1" in
		--iperf-proxy) IPERF_PROXY="${2:-}"; shift 2 ;;
		--iperf-direct) IPERF_DIRECT="${2:-}"; shift 2 ;;
		--ping-target) PING_TARGET="${2:-}"; shift 2 ;;
		--duration) DURATION="${2:-15}"; shift 2 ;;
		--modes) MODES="$(printf '%s' "${2:-}" | tr ',' ' ')"; shift 2 ;;
		--udp-bw) UDP_BW="${2:-100M}"; shift 2 ;;
		--parallel)
			case "${2:-}" in
				''|*[!0-9]*) echo 'Expected a stream count from 1 to 128' >&2; exit 1 ;;
			esac
			if ! { [ "$2" -ge 1 ] && [ "$2" -le 128 ]; }; then
				echo 'Expected a stream count from 1 to 128' >&2
				exit 1
			fi
			PARALLEL="$2"
			shift 2
			;;
		--pmtu-target) PMTU_TARGET="${2:-}"; shift 2 ;;
		--with-chaos) WITH_CHAOS=1; shift ;;
		--wan-iface) WAN_IFACE="${2:-wan}"; shift 2 ;;
		--out-dir) OUT_DIR="${2:-}"; shift 2 ;;
		--restore-mode) RESTORE_MODE="${2:-}"; shift 2 ;;
		-h|--help) usage; exit 0 ;;
		*) echo "Unknown option: $1" >&2; usage; exit 1 ;;
	esac
done

mkdir -p "$OUT_DIR"
CSV_FILE="${OUT_DIR}/results.csv"
MD_FILE="${OUT_DIR}/summary.md"
CHAOS_FILE="${OUT_DIR}/chaos.log"

for cmd in uci ucode nft ip; do
	if ! command -v "$cmd" >/dev/null 2>&1; then
		echo "ERROR: required command '$cmd' not found" >&2
		exit 1
	fi
done

HAS_IPERF3=0
command -v iperf3 >/dev/null 2>&1 && HAS_IPERF3=1
HAS_PING=0
command -v ping >/dev/null 2>&1 && HAS_PING=1

ORIG_MODE="$(uci -q get truba_proxy.settings.intercept_mode || echo 'tproxy')"
[ -z "$RESTORE_MODE" ] && RESTORE_MODE="$ORIG_MODE"

restore_original() {
	if [ -n "$RESTORE_MODE" ]; then
		echo "[cleanup] Restoring intercept_mode=${RESTORE_MODE}"
		uci set "truba_proxy.settings.intercept_mode=${RESTORE_MODE}" >/dev/null 2>&1 || true
		uci commit truba_proxy >/dev/null 2>&1 || true
		ucode /usr/libexec/truba_proxy.uc apply >/dev/null 2>&1 || true
	fi
}
trap restore_original EXIT INT TERM

read_cpu_snapshot() {
	# Outputs: user nice sys idle iowait irq softirq steal
	awk '/^cpu / { print $2, $3, $4, $5, $6, $7, $8, $9; exit }' /proc/stat
}

calc_cpu_pct() {
	# Args: snap0 snap1
	awk -v a="$1" -v b="$2" '
	BEGIN {
		split(a, x, " "); split(b, y, " ");
		t = 0;
		for (i = 1; i <= 8; i++) { d[i] = y[i] - x[i]; if (d[i] < 0) d[i] = 0; t += d[i]; }
		if (t <= 0) { print "N/A N/A"; exit; }
		usr = ((d[1] + d[2]) * 100.0) / t;
		sirq = (d[7] * 100.0) / t;
		printf "%.2f %.2f", usr, sirq;
	}'
}

read_singbox_rss_mb() {
	pid="$(cat /var/run/truba_proxy.pid 2>/dev/null || pidof sing-box 2>/dev/null || pidof sing-box-extended 2>/dev/null | awk '{print $1}')"
	if [ -n "${pid:-}" ] && [ -r "/proc/${pid}/status" ]; then
		awk '/^VmRSS:/ { printf "%.2f", $2 / 1024.0; found=1; exit } END { if (!found) print "N/A" }' "/proc/${pid}/status"
	else
		echo "N/A"
	fi
}

count_offload_conns() {
	if [ -r /proc/net/nf_conntrack ]; then
		sw="$(grep -c '\[OFFLOAD\]' /proc/net/nf_conntrack 2>/dev/null || echo 0)"
		hw="$(grep -c '\[HW_OFFLOAD\]' /proc/net/nf_conntrack 2>/dev/null || echo 0)"
		printf "sw=%s/hw=%s" "$sw" "$hw"
	else
		echo "N/A"
	fi
}

parse_iperf_mbps() {
	# Prefer receiver sum/line in bps from iperf3 -J via awk (no jq/python required on OpenWrt)
	awk '
	/"sum_received"/ { in_sr = 1; next }
	in_sr && /"bits_per_second"/ {
		gsub(/[^0-9.eE+-]/, "", $2);
		if ($2 + 0 > 0) { printf "%.2f", ($2 + 0) / 1000000.0; found = 1; exit }
	}
	in_sr && /\}/ { in_sr = 0 }
	END { if (!found) print "N/A" }' "$1"
}

parse_iperf_udp() {
	# Prints: mbps jitter_ms loss_pct
	awk '
	/"sum"/ { in_sum = 1; next }
	in_sum && /"bits_per_second"/ { gsub(/[^0-9.eE+-]/, "", $2); bps = $2 + 0 }
	in_sum && /"jitter_ms"/ { gsub(/[^0-9.eE+-]/, "", $2); jit = $2 + 0 }
	in_sum && /"lost_percent"/ { gsub(/[^0-9.eE+-]/, "", $2); loss = $2 + 0; found = 1 }
	in_sum && /\}/ { in_sum = 0 }
	END {
		if (!found) print "N/A N/A N/A";
		else printf "%.2f %.3f %.2f", bps / 1000000.0, jit, loss;
	}' "$1"
}

parse_ping_stats() {
	# Prints: avg_ms mdev_or_jitter_ms loss_pct
	awk '
	/packet loss/ {
		for (i = 1; i <= NF; i++) {
			if ($i ~ /%/) { v = $i; gsub(/%/, "", v); loss = v + 0; break }
		}
	}
	/round-trip|rtt/ {
		split($4, parts, "/");
		avg = parts[2] + 0;
		jit = (parts[4] != "" ? parts[4] + 0 : -1);
		found = 1;
	}
	END {
		if (!found) print "N/A N/A " (loss != "" ? sprintf("%.1f", loss) : "N/A");
		else printf "%.2f %s %.1f", avg, (jit >= 0 ? sprintf("%.2f", jit) : "N/A"), loss + 0;
	}' "$1"
}

echo "mode,status,tcp_mbps,udp_mbps,direct_mbps,cpu_usr_pct,cpu_softirq_pct,ram_rss_mb,latency_ms,jitter_ms,packet_loss_pct,flow_offload,pmtu_ok" > "$CSV_FILE"
{
	echo "# Observatory Intercept Mode Benchmark"
	echo ""
	echo "- Date: $(date -Iseconds 2>/dev/null || date)"
	echo "- Kernel: $(uname -a)"
	echo "- Sing-box: $(sing-box version 2>/dev/null | head -n 1 || sing-box-extended version 2>/dev/null | head -n 1 || echo 'N/A')"
	echo "- nft: $(nft --version 2>/dev/null || echo 'N/A')"
	echo "- iperf3 proxy: ${IPERF_PROXY:-N/A} | direct: ${IPERF_DIRECT:-N/A} | duration: ${DURATION}s | streams: ${PARALLEL} | UDP rate per stream: ${UDP_BW}"
	for setting in tun_stack tun_auto_stack tun_multi_queue udp_nat_max tun_auto_nfqueue; do
		echo "- ${setting}: $(uci -q get "truba_proxy.settings.${setting}" || echo 'default')"
	done
	echo "- ping target: ${PING_TARGET} | pmtu target: ${PMTU_TARGET:-N/A}"
	echo ""
	echo "| Mode | Status | TCP (Mbps) | UDP (Mbps) | Direct (Mbps) | CPU usr (%) | CPU softirq (%) | RAM RSS (MB) | Latency (ms) | Jitter (ms) | Loss (%) | Flow Offloading | PMTU DF |"
	echo "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|"
} > "$MD_FILE"

for mode in $MODES; do
	echo "=== Testing mode: ${mode} ==="
	MODE_DIR="${OUT_DIR}/${mode}"
	mkdir -p "$MODE_DIR"

	uci set "truba_proxy.settings.intercept_mode=${mode}"
	uci commit truba_proxy
	ucode /usr/libexec/truba_proxy.uc apply > "${MODE_DIR}/apply.json" 2>&1
	APPLY_RC=$?
	STATUS="ok"
	if [ "$APPLY_RC" -ne 0 ] || ! grep -q '"ok": *true' "${MODE_DIR}/apply.json"; then
		STATUS="apply_failed"
		echo "[${mode}] apply failed (see ${MODE_DIR}/apply.json)"
		echo "${mode},${STATUS},N/A,N/A,N/A,N/A,N/A,N/A,N/A,N/A,N/A,N/A,N/A" >> "$CSV_FILE"
		echo "| ${mode} | ${STATUS} | N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A |" >> "$MD_FILE"
		continue
	fi
	sleep 3

	ucode /usr/libexec/truba_proxy.uc diagnostics --no-live > "${MODE_DIR}/diag.json" 2>&1 || true
	nft list tables > "${MODE_DIR}/nft_tables.txt" 2>&1 || true
	ip rule show > "${MODE_DIR}/ip_rule.txt" 2>&1 || true
	if [ "$mode" = "tun_auto" ] && [ -r /proc/net/netfilter/nfnetlink_queue ]; then
		cat /proc/net/netfilter/nfnetlink_queue > "${MODE_DIR}/nfqueue_before.txt"
	fi

	TCP_MBPS="N/A"
	UDP_MBPS="N/A"
	UDP_JIT="N/A"
	UDP_LOSS="N/A"
	DIRECT_MBPS="N/A"
	CPU_USR="N/A"
	CPU_SIRQ="N/A"
	LAT_MS="N/A"
	JIT_MS="N/A"
	LOSS_PCT="N/A"
	PMTU_OK="N/A"

	# TCP proxied throughput + CPU sampling
	if [ "$HAS_IPERF3" -eq 1 ] && [ -n "$IPERF_PROXY" ]; then
		S0="$(read_cpu_snapshot)"
		iperf3 -c "$IPERF_PROXY" -t "$DURATION" -P "$PARALLEL" -J > "${MODE_DIR}/iperf_tcp.json" 2>&1 || true
		S1="$(read_cpu_snapshot)"
		TCP_MBPS="$(parse_iperf_mbps "${MODE_DIR}/iperf_tcp.json")"
		CPU_PAIR="$(calc_cpu_pct "$S0" "$S1")"
		CPU_USR="$(printf '%s' "$CPU_PAIR" | awk '{print $1}')"
		CPU_SIRQ="$(printf '%s' "$CPU_PAIR" | awk '{print $2}')"
	fi

	# UDP proxied throughput + jitter + loss
	if [ "$HAS_IPERF3" -eq 1 ] && [ -n "$IPERF_PROXY" ]; then
		iperf3 -c "$IPERF_PROXY" -u -b "$UDP_BW" -t "$DURATION" -P "$PARALLEL" -J > "${MODE_DIR}/iperf_udp.json" 2>&1 || true
		UDP_TRIPLE="$(parse_iperf_udp "${MODE_DIR}/iperf_udp.json")"
		UDP_MBPS="$(printf '%s' "$UDP_TRIPLE" | awk '{print $1}')"
		UDP_JIT="$(printf '%s' "$UDP_TRIPLE" | awk '{print $2}')"
		UDP_LOSS="$(printf '%s' "$UDP_TRIPLE" | awk '{print $3}')"
	fi

	# Direct throughput + Flow Offloading counter
	if [ "$HAS_IPERF3" -eq 1 ] && [ -n "$IPERF_DIRECT" ]; then
		iperf3 -c "$IPERF_DIRECT" -t "$DURATION" -P "$PARALLEL" -J > "${MODE_DIR}/iperf_direct.json" 2>&1 || true
		DIRECT_MBPS="$(parse_iperf_mbps "${MODE_DIR}/iperf_direct.json")"
	fi
	OFFLOAD="$(count_offload_conns)"

	# RAM RSS of sing-box
	RSS_MB="$(read_singbox_rss_mb)"

	# ICMP latency / jitter / loss
	if [ "$HAS_PING" -eq 1 ] && [ -n "$PING_TARGET" ]; then
		ping -c 20 -i 0.2 -W 2 "$PING_TARGET" > "${MODE_DIR}/ping.txt" 2>&1 || true
		P_TRIPLE="$(parse_ping_stats "${MODE_DIR}/ping.txt")"
		LAT_MS="$(printf '%s' "$P_TRIPLE" | awk '{print $1}')"
		JIT_MS="$(printf '%s' "$P_TRIPLE" | awk '{print $2}')"
		LOSS_PCT="$(printf '%s' "$P_TRIPLE" | awk '{print $3}')"
	fi
	# Prefer UDP jitter/loss if ping mdev is unavailable on BusyBox ping
	[ "$JIT_MS" = "N/A" ] && [ "$UDP_JIT" != "N/A" ] && JIT_MS="$UDP_JIT"
	[ "$LOSS_PCT" = "N/A" ] && [ "$UDP_LOSS" != "N/A" ] && LOSS_PCT="$UDP_LOSS"
	if [ "$mode" = "tun_auto" ] && [ -r /proc/net/netfilter/nfnetlink_queue ]; then
		cat /proc/net/netfilter/nfnetlink_queue > "${MODE_DIR}/nfqueue_after.txt"
	fi

	# Optional PMTU DF probe (1472 payload + 28 IP/ICMP = 1500)
	if [ "$HAS_PING" -eq 1 ] && [ -n "$PMTU_TARGET" ]; then
		if ping -c 2 -W 2 -M do -s 1472 "$PMTU_TARGET" > "${MODE_DIR}/pmtu.txt" 2>&1; then
			PMTU_OK="ok_1500"
		else
			PMTU_OK="frag_or_fail"
		fi
	fi

	echo "${mode},${STATUS},${TCP_MBPS},${UDP_MBPS},${DIRECT_MBPS},${CPU_USR},${CPU_SIRQ},${RSS_MB},${LAT_MS},${JIT_MS},${LOSS_PCT},${OFFLOAD},${PMTU_OK}" >> "$CSV_FILE"
	echo "| ${mode} | ${STATUS} | ${TCP_MBPS} | ${UDP_MBPS} | ${DIRECT_MBPS} | ${CPU_USR} | ${CPU_SIRQ} | ${RSS_MB} | ${LAT_MS} | ${JIT_MS} | ${LOSS_PCT} | ${OFFLOAD} | ${PMTU_OK} |" >> "$MD_FILE"
done

if [ "$WITH_CHAOS" -eq 1 ]; then
	echo "=== Chaos tests ===" | tee "$CHAOS_FILE"
	# 1. firewall4 reload
	echo "[chaos] fw4 restart" | tee -a "$CHAOS_FILE"
	/etc/init.d/firewall restart >> "$CHAOS_FILE" 2>&1 || true
	sleep 3
	nft list tables >> "$CHAOS_FILE" 2>&1 || true
	ucode /usr/libexec/truba_proxy.uc diagnostics --no-live > "${OUT_DIR}/chaos_after_fw4.json" 2>&1 || true

	# 2. WAN reconnect
	if command -v ifup >/dev/null 2>&1; then
		echo "[chaos] ifup ${WAN_IFACE}" | tee -a "$CHAOS_FILE"
		ifup "$WAN_IFACE" >> "$CHAOS_FILE" 2>&1 || true
		sleep 5
		ucode /usr/libexec/truba_proxy.uc diagnostics --no-live > "${OUT_DIR}/chaos_after_wan.json" 2>&1 || true
	fi

	# 3. SIGKILL crash & recovery
	PID="$(cat /var/run/truba_proxy.pid 2>/dev/null || pidof sing-box 2>/dev/null || pidof sing-box-extended 2>/dev/null | awk '{print $1}')"
	if [ -n "${PID:-}" ]; then
		echo "[chaos] kill -9 ${PID}" | tee -a "$CHAOS_FILE"
		kill -9 "$PID" 2>/dev/null || true
		sleep 2
		ucode /usr/libexec/truba_proxy.uc apply > "${OUT_DIR}/chaos_after_sigkill_apply.json" 2>&1 || true
		echo "[chaos] recovery apply rc=$?" | tee -a "$CHAOS_FILE"
	fi
fi

echo ""
echo "Benchmark completed. Results saved to:"
echo "  ${MD_FILE}"
echo "  ${CSV_FILE}"
cat "$MD_FILE"
