# SPDX-License-Identifier: Apache-2.0
include $(TOPDIR)/rules.mk

LUCI_TITLE:=LuCI Observatory - Dashboard, Topology, Proxy, DNS & QoS Scheduler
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
if [ -f /usr/libexec/observatory_vpn_worker.uc ]; then
	chmod 0755 /usr/libexec/observatory_vpn_worker.uc 2>/dev/null || true
fi
if [ -f /usr/libexec/observatory_qos.uc ]; then
	chmod 0755 /usr/libexec/observatory_qos.uc 2>/dev/null || true
fi
if [ -w /proc/sys/net/netfilter/nf_conntrack_acct ]; then
	echo 1 > /proc/sys/net/netfilter/nf_conntrack_acct 2>/dev/null || true
fi
rm -f /tmp/luci-indexcache* /tmp/luci-modulecache/* 2>/dev/null || true
/etc/init.d/rpcd reload >/dev/null 2>&1 || /etc/init.d/rpcd restart >/dev/null 2>&1 || true
/etc/init.d/uhttpd restart >/dev/null 2>&1 || true
exit 0
endef

define Package/luci-app-observatory/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
if [ -x /usr/libexec/observatory_qos.uc ] && command -v ucode >/dev/null 2>&1; then
	ucode /usr/libexec/observatory_qos.uc clear >/dev/null 2>&1 || true
fi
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
rm -f \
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
	/tmp/luci-indexcache* \
	/tmp/luci-modulecache/* 2>/dev/null || true
rm -rf /tmp/observatory_vpn* 2>/dev/null || true
/etc/init.d/rpcd reload >/dev/null 2>&1 || /etc/init.d/rpcd restart >/dev/null 2>&1 || true
/etc/init.d/uhttpd restart >/dev/null 2>&1 || true
/etc/init.d/dnsmasq restart >/dev/null 2>&1 || true
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
