#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OPENWRT_VER="${OPENWRT_VER:-25.12.6}"
LAB_DIR="${LAB_DIR:-${SCRIPT_DIR}/.lab/openwrt-${OPENWRT_VER}}"
IMG_NAME="openwrt-${OPENWRT_VER}-x86-64-generic-ext4-combined.img.gz"
IMG_BASE_URL="https://downloads.openwrt.org/releases/${OPENWRT_VER}/targets/x86/64"

SSH_PORT="${LAB_SSH_PORT:-2222}"
LUCI_PORT="${LAB_LUCI_PORT:-8080}"
DAEMON_PORT="${LAB_DAEMON_PORT:-9095}"
CLASH_PORT="${LAB_CLASH_PORT:-9090}"
VM_RAM="${LAB_VM_RAM:-1024}"
VM_CPUS="${LAB_VM_CPUS:-2}"
ROOT_PASS="${LAB_ROOT_PASS:-lab}"

BASE_QCOW="${LAB_DIR}/base.qcow2"
OVERLAY_QCOW="${LAB_DIR}/overlay.qcow2"
SSH_KEY="${LAB_DIR}/id_ed25519"
PID_FILE="${LAB_DIR}/vm.pid"
SERIAL_SOCK="${LAB_DIR}/serial.sock"
MON_SOCK="${LAB_DIR}/monitor.sock"
CONSOLE_LOG="${LAB_DIR}/console.log"

SSH_OPTS=(
	-i "${SSH_KEY}"
	-p "${SSH_PORT}"
	-o StrictHostKeyChecking=no
	-o UserKnownHostsFile=/dev/null
	-o LogLevel=ERROR
	-o ConnectTimeout=5
	-o BatchMode=yes
)

SCP_OPTS=(
	-O
	-i "${SSH_KEY}"
	-P "${SSH_PORT}"
	-o StrictHostKeyChecking=no
	-o UserKnownHostsFile=/dev/null
	-o LogLevel=ERROR
	-o ConnectTimeout=5
	-o BatchMode=yes
)

usage() {
	cat <<EOF
Usage: ./lab_openwrt.sh <command> [args...]

Local QEMU/KVM OpenWrt ${OPENWRT_VER} (x86/64) test lab for Observatory + truba-proxy.

Commands:
  init               Download & verify OpenWrt ${OPENWRT_VER} image, create base.qcow2 + overlay.qcow2 + SSH key
  up                 Start VM (KVM accelerated) and auto-provision LAN/SSH/LuCI (root / ${ROOT_PASS})
  down               Shut down VM cleanly
  reset              Stop VM and reset overlay.qcow2 to clean base.qcow2 (instant rollback)
  deploy [--with-singbox]
                     Install local x86_64 + all-arch .apk packages into the VM and restart services
  sync               Fast-sync local JS/CSS/ucode source files straight into the running VM (<1s)
  test               Run automated smoke tests against ubus, truba_proxy, observatory_d, and LuCI
  status             Show VM status, forwarded localhost URLs, and installed packages
  ssh [cmd...]       Open interactive SSH or run a command inside the VM
  console            Attach to VM serial console (detach with Ctrl+])

Environment overrides:
  OPENWRT_VER=${OPENWRT_VER}  LAB_SSH_PORT=${SSH_PORT}  LAB_LUCI_PORT=${LUCI_PORT}
  LAB_DAEMON_PORT=${DAEMON_PORT}  LAB_CLASH_PORT=${CLASH_PORT}  LAB_VM_RAM=${VM_RAM}  LAB_ROOT_PASS=${ROOT_PASS}
EOF
}

is_running() {
	[ -f "${PID_FILE}" ] || return 1
	local pid
	pid="$(cat "${PID_FILE}" 2>/dev/null || true)"
	[ -n "${pid}" ] && kill -0 "${pid}" 2>/dev/null
}

require_tools() {
	local missing=()
	for t in qemu-system-x86_64 qemu-img curl gunzip ssh scp ssh-keygen python3; do
		command -v "$t" >/dev/null 2>&1 || missing+=("$t")
	done
	if [ "${#missing[@]}" -gt 0 ]; then
		echo "ERROR: Missing required tools: ${missing[*]}" >&2
		echo "Install with: sudo apt-get install -y qemu-system-x86 qemu-utils socat" >&2
		exit 1
	fi
}

ssh_vm() {
	ssh "${SSH_OPTS[@]}" root@127.0.0.1 "$@"
}

ssh_ready() {
	ssh_vm 'true' >/dev/null 2>&1
}

ensure_key() {
	mkdir -p "${LAB_DIR}"
	if [ ! -f "${SSH_KEY}" ]; then
		ssh-keygen -t ed25519 -N "" -f "${SSH_KEY}" -C "observatory-openwrt-lab" >/dev/null
		chmod 600 "${SSH_KEY}"
	fi
}

cmd_init() {
	require_tools
	mkdir -p "${LAB_DIR}"
	ensure_key

	local img_gz="${LAB_DIR}/${IMG_NAME}"
	local sums_file="${LAB_DIR}/sha256sums"

	if [ ! -f "${BASE_QCOW}" ]; then
		echo "==> Downloading OpenWrt ${OPENWRT_VER} x86/64 checksums and image..."
		curl -fsSL "${IMG_BASE_URL}/sha256sums" -o "${sums_file}"
		local expected_sha
		expected_sha="$(awk -v f="${IMG_NAME}" '$2 == "*" f || $2 == f { print $1; exit }' "${sums_file}")"
		if [ -z "${expected_sha}" ]; then
			echo "ERROR: Could not find ${IMG_NAME} in ${IMG_BASE_URL}/sha256sums" >&2
			exit 1
		fi

		if [ ! -f "${img_gz}" ] || [ "$(sha256sum "${img_gz}" | awk '{print $1}')" != "${expected_sha}" ]; then
			curl -fL --progress-bar "${IMG_BASE_URL}/${IMG_NAME}" -o "${img_gz}.part"
			mv -f "${img_gz}.part" "${img_gz}"
		fi

		local actual_sha
		actual_sha="$(sha256sum "${img_gz}" | awk '{print $1}')"
		if [ "${actual_sha}" != "${expected_sha}" ]; then
			echo "ERROR: SHA256 mismatch for ${img_gz}" >&2
			exit 1
		fi
		echo "    SHA256 OK: ${actual_sha}"

		echo "==> Converting image to ${BASE_QCOW}..."
		local raw_img="${LAB_DIR}/base.img"
		gunzip -kc "${img_gz}" > "${raw_img}"
		qemu-img convert -f raw -O qcow2 "${raw_img}" "${BASE_QCOW}"
		rm -f "${raw_img}"
	else
		echo "==> Base image already exists: ${BASE_QCOW}"
	fi

	if [ ! -f "${OVERLAY_QCOW}" ]; then
		echo "==> Creating copy-on-write overlay: ${OVERLAY_QCOW}"
		qemu-img create -f qcow2 -F qcow2 -b "${BASE_QCOW}" "${OVERLAY_QCOW}" >/dev/null
	fi
	echo "✅ Lab initialized in ${LAB_DIR}"
}

provision_via_serial() {
	local pubkey
	pubkey="$(cat "${SSH_KEY}.pub")"
	python3 - "${SERIAL_SOCK}" "${pubkey}" "${ROOT_PASS}" "${CONSOLE_LOG}" <<'PYEOF'
import os, socket, sys, time

sock_path, pubkey, root_pass, log_path = sys.argv[1:5]

# Wait for serial socket to appear
deadline = time.time() + 15
while not os.path.exists(sock_path):
    if time.time() > deadline:
        raise SystemExit("ERROR: serial socket did not appear")
    time.sleep(0.2)

s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.connect(sock_path)
s.setblocking(False)

logf = open(log_path, "ab", buffering=0)
buf = b""

def pump(duration=0.3):
    global buf
    end = time.time() + duration
    while time.time() < end:
        try:
            data = s.recv(4096)
            if data:
                logf.write(data)
                buf += data
                if len(buf) > 65536:
                    buf = buf[-32768:]
            else:
                time.sleep(0.05)
        except BlockingIOError:
            time.sleep(0.05)

# Wait for OpenWrt boot & activate console
boot_deadline = time.time() + 60
activated = False
while time.time() < boot_deadline:
    pump(0.4)
    if b"root@OpenWrt:" in buf or b"/#" in buf:
        activated = True
        break
    if b"Please press Enter to activate this console" in buf or b"procd: - init complete -" in buf:
        s.sendall(b"\n")
        pump(0.6)
        if b"root@OpenWrt:" in buf or b"/#" in buf:
            activated = True
            break
    # Periodic Enter nudge after 6 seconds
    if time.time() > boot_deadline - 54:
        s.sendall(b"\n")

if not activated:
    raise SystemExit("ERROR: Timed out waiting for OpenWrt serial console prompt")

cmd = f"""
stty -echo 2>/dev/null || true
uci set network.lan.ipaddr='10.0.2.15'
uci set network.lan.netmask='255.255.255.0'
uci -q delete network.lan.gateway || true
uci -q delete network.lan.dns || true
uci set network.wan=interface
uci set network.wan.device='eth1'
uci set network.wan.proto='dhcp'
uci commit network
uci -q set uhttpd.main.redirect_https='0' && uci commit uhttpd && /etc/init.d/uhttpd restart >/dev/null 2>&1 || true
mkdir -p /etc/dropbear
grep -qxF '{pubkey}' /etc/dropbear/authorized_keys 2>/dev/null || echo '{pubkey}' >> /etc/dropbear/authorized_keys
chmod 700 /etc/dropbear
chmod 600 /etc/dropbear/authorized_keys
printf '%s\\n%s\\n' '{root_pass}' '{root_pass}' | passwd root >/dev/null 2>&1 || true
/etc/init.d/network reload >/dev/null 2>&1 || /etc/init.d/network restart >/dev/null 2>&1 || true
/etc/init.d/dropbear restart >/dev/null 2>&1 || true
echo "__LAB_PROVISION_DONE__"
"""

s.sendall(cmd.encode("utf-8") + b"\n")
done_deadline = time.time() + 25
while time.time() < done_deadline:
    pump(0.3)
    if b"__LAB_PROVISION_DONE__" in buf:
        break
else:
    raise SystemExit("ERROR: Timed out waiting for provisioning completion on serial console")

s.close()
logf.close()
PYEOF
}

cmd_up() {
	require_tools
	if [ ! -f "${OVERLAY_QCOW}" ]; then
		cmd_init
	fi
	ensure_key

	if is_running; then
		echo "==> VM is already running (PID $(cat "${PID_FILE}"))."
	else
		rm -f "${SERIAL_SOCK}" "${MON_SOCK}"
		local accel_args=()
		if [ -r /dev/kvm ] && [ -w /dev/kvm ]; then
			accel_args=(-enable-kvm -cpu host)
		else
			echo "WARN: /dev/kvm not writable; falling back to TCG software emulation." >&2
			accel_args=(-cpu max)
		fi

		echo "==> Starting OpenWrt ${OPENWRT_VER} VM (RAM=${VM_RAM}M, vCPU=${VM_CPUS})..."
		qemu-system-x86_64 \
			"${accel_args[@]}" \
			-smp "${VM_CPUS}" \
			-m "${VM_RAM}" \
			-display none \
			-daemonize \
			-pidfile "${PID_FILE}" \
			-drive "file=${OVERLAY_QCOW},if=virtio,format=qcow2,cache=writeback" \
			-netdev "user,id=lan,net=10.0.2.0/24,host=10.0.2.2,dhcpstart=10.0.2.15,hostfwd=tcp:127.0.0.1:${SSH_PORT}-10.0.2.15:22,hostfwd=tcp:127.0.0.1:${LUCI_PORT}-10.0.2.15:80,hostfwd=tcp:127.0.0.1:${DAEMON_PORT}-10.0.2.15:9095,hostfwd=tcp:127.0.0.1:${CLASH_PORT}-10.0.2.15:9090" \
			-device virtio-net-pci,netdev=lan \
			-netdev "user,id=wan,net=10.0.3.0/24,host=10.0.3.2,dns=10.0.3.3,dhcpstart=10.0.3.15" \
			-device virtio-net-pci,netdev=wan \
			-serial "unix:${SERIAL_SOCK},server=on,wait=off" \
			-monitor "unix:${MON_SOCK},server=on,wait=off"

		echo "==> Provisioning LAN (10.0.2.15), WAN (DHCP eth1), SSH key & LuCI password..."
		provision_via_serial
	fi

	echo "==> Waiting for SSH on 127.0.0.1:${SSH_PORT}..."
	local tries=0
	while ! ssh_ready; do
		tries=$((tries + 1))
		if [ "${tries}" -gt 30 ]; then
			echo "ERROR: SSH did not become ready. Check ${CONSOLE_LOG}" >&2
			exit 1
		fi
		sleep 1
	done

	echo "✅ OpenWrt ${OPENWRT_VER} lab VM is UP (PID $(cat "${PID_FILE}"))"
	echo "   SSH      : ./lab_openwrt.sh ssh   (or ssh -i ${SSH_KEY} -p ${SSH_PORT} root@127.0.0.1)"
	echo "   LuCI     : http://127.0.0.1:${LUCI_PORT}/  (user: root / pass: ${ROOT_PASS})"
	echo "   Daemon   : http://127.0.0.1:${DAEMON_PORT}/api/health"
	echo "   Clash UI : http://127.0.0.1:${CLASH_PORT}/ui/"
}

cmd_down() {
	if ! is_running; then
		echo "==> VM is not running."
		rm -f "${PID_FILE}" "${SERIAL_SOCK}" "${MON_SOCK}"
		return 0
	fi
	local pid
	pid="$(cat "${PID_FILE}")"
	echo "==> Shutting down VM (PID ${pid})..."
	ssh_vm 'poweroff' >/dev/null 2>&1 || true
	local i=0
	while kill -0 "${pid}" 2>/dev/null; do
		i=$((i + 1))
		if [ "$i" -ge 15 ]; then
			kill -TERM "${pid}" 2>/dev/null || true
			sleep 1
			kill -KILL "${pid}" 2>/dev/null || true
			break
		fi
		sleep 1
	done
	rm -f "${PID_FILE}" "${SERIAL_SOCK}" "${MON_SOCK}"
	echo "✅ VM stopped."
}

cmd_reset() {
	cmd_down
	if [ ! -f "${BASE_QCOW}" ]; then
		cmd_init
		return 0
	fi
	echo "==> Resetting overlay to clean base.qcow2..."
	rm -f "${OVERLAY_QCOW}" "${CONSOLE_LOG}"
	qemu-img create -f qcow2 -F qcow2 -b "${BASE_QCOW}" "${OVERLAY_QCOW}" >/dev/null
	echo "✅ Overlay reset. Run './lab_openwrt.sh up' for a fresh OpenWrt ${OPENWRT_VER} VM."
}

cmd_deploy() {
	local with_singbox=0
	while [ $# -gt 0 ]; do
		case "$1" in
			--with-singbox) with_singbox=1 ;;
			*) echo "ERROR: Unknown deploy flag: $1" >&2; exit 1 ;;
		esac
		shift
	done

	is_running || cmd_up

	local daemon_apk luci_apk truba_apk
	daemon_apk="$(ls -1 "${SCRIPT_DIR}"/dist/packages/x86_64/observatory-daemon-*.apk 2>/dev/null | head -n 1 || true)"
	luci_apk="$(ls -1 "${SCRIPT_DIR}"/dist/packages/all/luci-app-observatory-*.apk 2>/dev/null | head -n 1 || true)"
	truba_apk="$(ls -1 "${SCRIPT_DIR}"/dist/packages/all/truba-proxy-*.apk 2>/dev/null | head -n 1 || true)"

	if [ -z "${daemon_apk}" ] || [ -z "${luci_apk}" ]; then
		echo "ERROR: Missing built .apk packages. Run:" >&2
		echo "  ./build_packages.sh --arch x86_64 --tag openwrt-25.12" >&2
		exit 1
	fi

	echo "==> Uploading packages to VM..."
	local pkgs=("${daemon_apk}" "${luci_apk}")
	[ -n "${truba_apk}" ] && pkgs+=("${truba_apk}")
	scp "${SCP_OPTS[@]}" "${pkgs[@]}" root@127.0.0.1:/tmp/

	echo "==> Installing packages via apk inside VM..."
	ssh_vm "WITH_SINGBOX=${with_singbox} sh -s" <<'REMOTE_EOF'
set -e
apk update || true
# Install runtime packages if available
apk add --no-interactive ip-full ss conntrack curl ca-bundle kmod-nft-tproxy kmod-nft-socket 2>/dev/null || true
if [ "${WITH_SINGBOX}" = "1" ]; then
	apk add --no-interactive sing-box 2>/dev/null || true
fi
apk del luci-app-observatory observatory-daemon truba-proxy >/dev/null 2>&1 || true
apk add --allow-untrusted /tmp/observatory-daemon-*.apk /tmp/luci-app-observatory-*.apk /tmp/truba-proxy-*.apk
rm -f /tmp/observatory-daemon-*.apk /tmp/luci-app-observatory-*.apk /tmp/truba-proxy-*.apk
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache/* 2>/dev/null || true
/etc/init.d/rpcd restart
/etc/init.d/uhttpd restart 2>/dev/null || true
/etc/init.d/observatory_d enable 2>/dev/null || true
/etc/init.d/observatory_d restart
sleep 2
apk info -v | grep -E 'observatory|truba|sing-box' || true
REMOTE_EOF

	echo "✅ Deployed to local OpenWrt VM."
	echo "   LuCI    : http://127.0.0.1:${LUCI_PORT}/  (root / ${ROOT_PASS})"
	echo "   Daemon  : http://127.0.0.1:${DAEMON_PORT}/api/health"
}

cmd_sync() {
	is_running || { echo "ERROR: VM is not running. Run './lab_openwrt.sh up' first." >&2; exit 1; }
	echo "==> Fast-syncing local JS/CSS/ucode files into VM..."
	tar -C "${SCRIPT_DIR}" -cf - \
		luci-app-observatory/htdocs/luci-static/resources/observatory \
		luci-app-observatory/htdocs/luci-static/resources/view/observatory \
		luci-app-observatory/root/usr/share/rpcd/ucode/observatory.uc \
		luci-app-observatory/root/usr/share/rpcd/acl.d/luci-app-observatory.json \
		luci-app-observatory/root/usr/share/ucode/observatory \
		luci-app-observatory/root/usr/libexec/observatory_qos.uc \
		luci-app-observatory/root/usr/libexec/observatory_vpn_worker.uc \
		truba-proxy/root/usr/libexec/truba_proxy.uc \
		truba-proxy/root/usr/share/ucode/truba_proxy \
		truba-proxy/root/usr/share/rpcd/ucode/truba_proxy.uc \
		truba-proxy/root/usr/share/rpcd/acl.d/truba-proxy.json \
		truba-proxy/root/etc/hotplug.d/iface/95-truba-proxy \
		truba-proxy/root/etc/init.d/truba_proxy | ssh_vm 'sh -e -c "
			mkdir -p /tmp/_sync /etc/hotplug.d/iface
			tar -xf - -C /tmp/_sync
			cp -rf /tmp/_sync/luci-app-observatory/htdocs/luci-static/resources/observatory/* /www/luci-static/resources/observatory/
			cp -rf /tmp/_sync/luci-app-observatory/htdocs/luci-static/resources/view/observatory/* /www/luci-static/resources/view/observatory/
			cp -f /tmp/_sync/luci-app-observatory/root/usr/share/rpcd/ucode/observatory.uc /usr/share/rpcd/ucode/observatory.uc
			cp -f /tmp/_sync/luci-app-observatory/root/usr/share/rpcd/acl.d/luci-app-observatory.json /usr/share/rpcd/acl.d/luci-app-observatory.json
			cp -rf /tmp/_sync/luci-app-observatory/root/usr/share/ucode/observatory/* /usr/share/ucode/observatory/
			cp -f /tmp/_sync/luci-app-observatory/root/usr/libexec/observatory_qos.uc /usr/libexec/observatory_qos.uc
			cp -f /tmp/_sync/luci-app-observatory/root/usr/libexec/observatory_vpn_worker.uc /usr/libexec/observatory_vpn_worker.uc
			cp -f /tmp/_sync/truba-proxy/root/usr/libexec/truba_proxy.uc /usr/libexec/truba_proxy.uc
			cp -rf /tmp/_sync/truba-proxy/root/usr/share/ucode/truba_proxy/* /usr/share/ucode/truba_proxy/
			cp -f /tmp/_sync/truba-proxy/root/usr/share/rpcd/ucode/truba_proxy.uc /usr/share/rpcd/ucode/truba_proxy.uc
			cp -f /tmp/_sync/truba-proxy/root/usr/share/rpcd/acl.d/truba-proxy.json /usr/share/rpcd/acl.d/truba-proxy.json
			cp -f /tmp/_sync/truba-proxy/root/etc/hotplug.d/iface/95-truba-proxy /etc/hotplug.d/iface/95-truba-proxy
			cp -f /tmp/_sync/truba-proxy/root/etc/init.d/truba_proxy /etc/init.d/truba_proxy
			chmod +x /usr/libexec/observatory_qos.uc /usr/libexec/observatory_vpn_worker.uc /usr/libexec/truba_proxy.uc /etc/init.d/truba_proxy /etc/hotplug.d/iface/95-truba-proxy
			rm -rf /tmp/_sync /tmp/luci-indexcache* /tmp/luci-modulecache/*
			/etc/init.d/rpcd reload 2>/dev/null || /etc/init.d/rpcd restart
			sleep 1
		"'
	echo "✅ Fast sync complete (refresh LuCI with Ctrl+F5)."
}

cmd_test() {
	is_running || { echo "ERROR: VM is not running. Run './lab_openwrt.sh up' first." >&2; exit 1; }
	echo "==> Running Observatory + truba-proxy smoke tests inside VM..."
	ssh_vm 'sh -s' <<'REMOTE_EOF'
set -e
echo "--- 1. OpenWrt & Packages ---"
grep PRETTY_NAME /etc/os-release || cat /etc/openwrt_release
apk info -v | grep -E 'observatory|truba'

echo "--- 2. ubus objects ---"
ubus list | grep -E '^luci\.(observatory|truba_proxy)$'

echo "--- 3. luci.observatory getStatus ---"
ubus call luci.observatory getStatus | ucode -e 'import { stdin } from "fs"; let d = json(stdin.read("all")); print(sprintf("schema=%s hostname=%s conntrack=%s has_nft=%s\n", d.schema_version, d.hostname, d.conntrack_count, d.has_nft));'

echo "--- 3b. luci.observatory VPN, Packages & WARP Scout checks ---"
ucode -c -o /dev/null /usr/share/rpcd/ucode/observatory.uc
ucode -e 'import * as p from "observatory.pkg_manager";'
ucode -e 'import * as v from "observatory.vpn";'
ucode -c -o /dev/null /usr/libexec/observatory_vpn_worker.uc
ubus call luci.observatory getSystemPackages | ucode -e 'import { stdin } from "fs"; let d = json(stdin.read("all")); if (!d || !d.ok || type(d.components) != "array" || length(d.components) == 0) exit(1); let found_dnsmasq = false; for (let i = 0; i < length(d.components); i++) { let c = d.components[i]; if (type(c.removable) != "bool") exit(2); if (c.pkg == "dnsmasq-full") { found_dnsmasq = true; if (c.removable !== false) exit(3); } } if (!found_dnsmasq) exit(4); print(sprintf("pkgs ok=%s count=%d dnsmasq_removable=false\n", d.ok, length(d.components)));'
ubus call luci.observatory removeSystemPackages '{"packages":["dnsmasq-full"]}' | ucode -e 'import { stdin } from "fs"; let d = json(stdin.read("all")); if (!d || d.ok !== false || d.error != "protected_package") exit(1); print(sprintf("remove protected ok=%s error=%s\n", d.ok, d.error));'
ubus call luci.observatory getVpnData | ucode -e 'import { stdin } from "fs"; let d = json(stdin.read("all")); if (!d || !d.ok || type(d.capabilities) != "object" || type(d.interfaces) != "array" || type(d.wan_interfaces) != "array" || type(d.firewall_zones_detail) != "array") exit(1); for (let i = 0; i < length(d.interfaces); i++) { if (exists(d.interfaces[i], "private_key")) exit(2); } print(sprintf("vpn ok=%s ifaces=%d wan=%d zones=%d arch=%s warpscout=%s\n", d.ok, length(d.interfaces), length(d.wan_interfaces), length(d.firewall_zones_detail), d.capabilities.warpscout_arch, d.capabilities.has_warpscout));'
ubus call luci.observatory warpscoutStatus | ucode -e 'import { stdin } from "fs"; let d = json(stdin.read("all")); if (!d || !d.ok || type(d.account) != "object") exit(1); if (exists(d.account, "private_key") || exists(d.account, "access_token") || exists(d.account, "token")) exit(2); print(sprintf("warpscout ok=%s installed=%s acct=%s\n", d.ok, d.installed, d.account.exists));'
ubus call luci.observatory vpnParseConf '{"raw":"[Interface]\nPrivateKey = AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\nAddress = 172.16.0.2/32\nJc = 6\nJmin = 10\nJmax = 50\nI1 = <r 2>\nContentPaddingAddition = 16-128\n[Peer]\nPublicKey = BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=\nEndpoint = 162.159.192.1:2408\nAllowedIPs = 0.0.0.0/0\n"}' | ucode -e 'import { stdin } from "fs"; let d = json(stdin.read("all")); if (!d || !d.ok || d.proto != "amneziawg" || !d.is_awg31) exit(1); print(sprintf("parseConf ok=%s proto=%s awg31=%s peers=%d\n", d.ok, d.proto, d.is_awg31, length(d.peers || [])));'

echo "--- 4. luci.truba_proxy getStatus & checkConflicts ---"
TEST_ENGINE_FOUND=0
for b in /usr/bin/sing-box-extended /usr/bin/podkop-engine /usr/bin/sing-box /usr/sbin/sing-box /opt/bin/sing-box /opt/sing-box/sing-box; do
	[ -x "$b" ] || continue
	TEST_ENGINE_FOUND=1
	break
done
TEST_ENGINE_CREATED=0
if [ "$TEST_ENGINE_FOUND" = "0" ]; then
	mkdir -p /opt/bin
	printf '%s\n' '#!/bin/sh' 'if [ "${1:-}" = "version" ]; then printf "%s\n" "sing-box version 1.14.0" "Tags: with_gvisor,with_utls,with_wireguard"; else exit 1; fi' > /opt/bin/sing-box
	chmod 755 /opt/bin/sing-box
	TEST_ENGINE_CREATED=1
fi
cleanup_test_engine() {
	[ "$TEST_ENGINE_CREATED" = "1" ] || return 0
	rm -f /opt/bin/sing-box
	rmdir /opt/bin 2>/dev/null || true
}
trap cleanup_test_engine EXIT
ucode /usr/libexec/truba_proxy.uc status | ucode -e 'import { stdin } from "fs"; let d = json(stdin.read("all")); if (!d || !d.ok || type(d.engine) != "object" || type(d.conflicts) != "array") exit(1); print(sprintf("cli ok=%s mode=%s engine_found=%s conflicts=%d\n", d.ok, d.mode, d.engine.found, length(d.conflicts)));'
ubus call luci.truba_proxy getStatus | ucode -e 'import { stdin } from "fs"; let d = json(stdin.read("all")); if (!d || !d.ok || type(d.engine) != "object" || type(d.conflicts) != "array") exit(1); print(sprintf("rpc ok=%s mode=%s engine_found=%s conflicts=%d\n", d.ok, d.mode, d.engine.found, length(d.conflicts)));'
ubus call luci.truba_proxy checkConflicts

echo "--- 5. observatory_d :9095/api/health ---"
wget -qO- http://127.0.0.1:9095/api/health
echo ""

echo "--- 6. LuCI HTTP :80 ---"
curl -sS -D - -o /dev/null http://127.0.0.1:80/cgi-bin/luci/ | grep -qiE "x-luci-login-required|200 OK|302 Found" && echo "LuCI HTTP OK"
REMOTE_EOF

	echo "--- 7. Host-side port checks ---"
	curl -fsS "http://127.0.0.1:${DAEMON_PORT}/api/health" && echo ""
	curl -sS -D - -o /dev/null "http://127.0.0.1:${LUCI_PORT}/cgi-bin/luci/" | head -n 5
	echo "✅ All local OpenWrt VM smoke tests passed!"
}

cmd_status() {
	if is_running; then
		echo "Status   : RUNNING (PID $(cat "${PID_FILE}"))"
		echo "SSH      : 127.0.0.1:${SSH_PORT}"
		echo "LuCI     : http://127.0.0.1:${LUCI_PORT}/ (root / ${ROOT_PASS})"
		echo "Daemon   : http://127.0.0.1:${DAEMON_PORT}/api/health"
		echo "Clash UI : http://127.0.0.1:${CLASH_PORT}/ui/"
		if ssh_ready; then
			echo "Packages :"
			ssh_vm 'apk info -v | grep -E "observatory|truba|sing-box" || echo "  (none)"' | sed 's/^/  /'
		fi
	else
		echo "Status   : STOPPED"
		[ -f "${BASE_QCOW}" ] && echo "Base img : ${BASE_QCOW}" || echo "Base img : not initialized (run ./lab_openwrt.sh init)"
	fi
}

cmd_ssh() {
	is_running || { echo "ERROR: VM is not running." >&2; exit 1; }
	if [ $# -eq 0 ]; then
		exec ssh "${SSH_OPTS[@]}" root@127.0.0.1
	else
		exec ssh "${SSH_OPTS[@]}" root@127.0.0.1 "$@"
	fi
}

cmd_console() {
	is_running || { echo "ERROR: VM is not running." >&2; exit 1; }
	command -v socat >/dev/null 2>&1 || { echo "ERROR: socat not installed" >&2; exit 1; }
	echo "Attaching to ${SERIAL_SOCK} (press Ctrl+] to detach)..."
	exec socat -,raw,echo=0,escape=0x1d "UNIX-CONNECT:${SERIAL_SOCK}"
}

case "${1:-}" in
	init)    shift; cmd_init "$@" ;;
	up)      shift; cmd_up "$@" ;;
	down)    shift; cmd_down "$@" ;;
	reset)   shift; cmd_reset "$@" ;;
	deploy)  shift; cmd_deploy "$@" ;;
	sync)    shift; cmd_sync "$@" ;;
	test)    shift; cmd_test "$@" ;;
	status)  shift; cmd_status "$@" ;;
	ssh)     shift; cmd_ssh "$@" ;;
	console) shift; cmd_console "$@" ;;
	-h|--help|"") usage ;;
	*) echo "ERROR: Unknown command: $1" >&2; usage >&2; exit 1 ;;
esac
