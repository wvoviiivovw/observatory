# SPDX-License-Identifier: Apache-2.0
include $(TOPDIR)/rules.mk

LUCI_TITLE:=LuCI Observatory - Dashboard, Topology, Proxy, DNS & Firewall
LUCI_DEPENDS:=+luci-base +rpcd-mod-ucode +ucode +ucode-mod-fs +ucode-mod-uci
LUCI_PKGARCH:=all
# Disable legacy csstidy: it corrupts CSS3 calc(var(...)) / color-mix() and breaks modern rules
LUCI_MINIFY_CSS:=0

# Companion native daemon package (multi-arch, dynamic musl + libubus):
#   ../observatory-daemon/Makefile (PKG_NAME:=observatory-daemon)
# LuCI frontend works standalone with rpcd/ucode and auto-accelerates when
# observatory-daemon (/usr/sbin/observatory_d) is installed.

PKG_NAME:=luci-app-observatory
PKG_VERSION:=2.0.0
PKG_RELEASE:=1
PKG_LICENSE:=Apache-2.0

define Package/luci-app-observatory/conffiles
/etc/config/observatory
endef

define Package/luci-app-observatory/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0

# A3 one-time safe upgrade migration from legacy QoS/Limits
if command -v nft >/dev/null 2>&1; then
	nft delete table inet observatory_qos >/dev/null 2>&1 || true
fi

ifb_present=0
if command -v ip >/dev/null 2>&1 && ip link show dev ifb_sm0 >/dev/null 2>&1; then
	ifb_present=1
fi

if command -v tc >/dev/null 2>&1; then
	obs_devs="ifb_sm0"
	for p in /sys/class/net/*; do
		[ -e "$$p" ] || continue
		d="$${p##*/}"
		[ "$$d" = "lo" ] && continue
		case " $$obs_devs " in *" $$d "*) ;; *) obs_devs="$$obs_devs $$d" ;; esac
	done
	if command -v uci >/dev/null 2>&1; then
		for d in $$(uci -q show network 2>/dev/null | sed -n "s/.*\.\(device\|ifname\)=['\"]\([^'\"]*\)['\"].*/\2/p" | tr ' ' '\n'); do
			[ -n "$$d" ] && [ "$$d" != "lo" ] || continue
			case " $$obs_devs " in *" $$d "*) ;; *) obs_devs="$$obs_devs $$d" ;; esac
		done
	fi
	if [ -f /tmp/observatory_tc_devs.json ]; then
		for d in $$(sed -n 's/.*"devs"[[:space:]]*:[[:space:]]*\[\([^]]*\)\].*/\1/p; s/.*"ifb_wan_devs"[[:space:]]*:[[:space:]]*\[\([^]]*\)\].*/\1/p' /tmp/observatory_tc_devs.json 2>/dev/null | tr ',"' '  '); do
			[ -n "$$d" ] && [ "$$d" != "lo" ] || continue
			case " $$obs_devs " in *" $$d "*) ;; *) obs_devs="$$obs_devs $$d" ;; esac
		done
	fi

	for dev in $$obs_devs; do
		[ -n "$$dev" ] || continue
		q="$$(tc qdisc show dev "$$dev" 2>/dev/null || true)"
		case "$$q" in
			*"qdisc htb 1: root"*)
				case "$$q" in
					*"default 999"*|*"default 0x999"*)
						tc qdisc del dev "$$dev" root >/dev/null 2>&1 || true
						;;
				esac
				;;
		esac
		if [ "$$ifb_present" -eq 1 ] && [ "$$dev" != "ifb_sm0" ]; then
			flt="$$(tc filter show dev "$$dev" parent ffff: 2>/dev/null || true)"
			case "$$flt" in
				*mirred*ifb_sm0*|*ifb_sm0*mirred*)
					tc qdisc del dev "$$dev" ingress >/dev/null 2>&1 || true
					;;
			esac
		fi
	done

	if [ "$$ifb_present" -eq 1 ]; then
		tc qdisc del dev ifb_sm0 root >/dev/null 2>&1 || true
	fi
fi

if [ "$$ifb_present" -eq 1 ]; then
	ip link set dev ifb_sm0 down >/dev/null 2>&1 || true
	ip link del dev ifb_sm0 >/dev/null 2>&1 || true
fi

rm -rf \
	/tmp/observatory_qos.nft \
	/tmp/observatory_qos_state.json \
	/tmp/observatory_qos_tc_* \
	/tmp/observatory_qos* \
	/tmp/observatory_tc* \
	/tmp/observatory_dom_* >/dev/null 2>&1 || true

if [ -f /etc/crontabs/root ] && grep -qs 'observatory_qos\.uc' /etc/crontabs/root; then
	sed -i '/observatory_qos\.uc/d' /etc/crontabs/root 2>/dev/null || true
	/etc/init.d/cron reload >/dev/null 2>&1 || true
fi

dnsmasq_dirty=0
for f in /tmp/dnsmasq*.d/observatory_block.conf /etc/dnsmasq.d/observatory_block.conf; do
	if [ -e "$$f" ]; then
		rm -f "$$f" >/dev/null 2>&1 || true
		dnsmasq_dirty=1
	fi
done
if [ "$$dnsmasq_dirty" -eq 1 ]; then
	/etc/init.d/dnsmasq restart >/dev/null 2>&1 || true
fi

if command -v uci >/dev/null 2>&1 && [ -f /etc/config/observatory ]; then
	uci_dirty=0
	if [ -n "$$(uci -q get observatory.settings.qos_engine 2>/dev/null)" ]; then
		uci -q delete observatory.settings.qos_engine 2>/dev/null || true
		uci_dirty=1
	fi
	while uci -q get observatory.@limit_rule[0] >/dev/null 2>&1; do
		uci -q delete observatory.@limit_rule[0] 2>/dev/null || true
		uci_dirty=1
	done
	if [ "$$uci_dirty" -eq 1 ]; then
		uci -q commit observatory 2>/dev/null || true
	fi
fi

if [ -w /proc/sys/net/netfilter/nf_conntrack_acct ]; then
	echo 1 > /proc/sys/net/netfilter/nf_conntrack_acct 2>/dev/null || true
fi
rm -f /tmp/luci-indexcache* /tmp/luci-modulecache/* 2>/dev/null || true
touch /tmp/.observatory_qos_clean >/dev/null 2>&1 || true
/etc/init.d/rpcd reload >/dev/null 2>&1 || /etc/init.d/rpcd restart >/dev/null 2>&1 || true
/etc/init.d/uhttpd restart >/dev/null 2>&1 || true
exit 0
endef

define Package/luci-app-observatory/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
if command -v nft >/dev/null 2>&1; then
	nft delete table inet observatory_qos >/dev/null 2>&1 || true
fi
if [ -f /etc/crontabs/root ] && grep -qs 'observatory_qos\.uc' /etc/crontabs/root; then
	sed -i '/observatory_qos\.uc/d' /etc/crontabs/root
	/etc/init.d/cron reload >/dev/null 2>&1 || true
fi
exit 0
endef

define Package/luci-app-observatory/postrm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
rm -rf \
	/tmp/observatory_state.json \
	/tmp/observatory_proxy_meta.json \
	/tmp/observatory_ping_cache.json \
	/tmp/observatory_qos* \
	/tmp/observatory_tc* \
	/tmp/observatory_dom_* \
	/tmp/.observatory_qos_clean \
	/tmp/dnsmasq*.d/observatory_dns.conf \
	/tmp/dnsmasq*.d/observatory_block.conf \
	/etc/dnsmasq.d/observatory_dns.conf \
	/etc/dnsmasq.d/observatory_block.conf \
	/tmp/luci-indexcache* \
	/tmp/luci-modulecache/* 2>/dev/null || true
/etc/init.d/rpcd reload >/dev/null 2>&1 || /etc/init.d/rpcd restart >/dev/null 2>&1 || true
/etc/init.d/uhttpd restart >/dev/null 2>&1 || true
/etc/init.d/dnsmasq restart >/dev/null 2>&1 || true
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
