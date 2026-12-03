# SPDX-License-Identifier: Apache-2.0
include $(TOPDIR)/rules.mk

PKG_NAME:=truba-proxy
PKG_VERSION:=1.0.0
PKG_RELEASE:=1
PKG_LICENSE:=Apache-2.0

include $(INCLUDE_DIR)/package.mk

define Package/truba-proxy
  SECTION:=net
  CATEGORY:=Network
  SUBMENU:=Routing and Redirection
  TITLE:=Router proxy orchestrator (sing-box TUN/TPROXY & routing manager)
  PKGARCH:=all
  DEPENDS:=+ucode +ucode-mod-fs +ucode-mod-uci +rpcd-mod-ucode +kmod-nft-tproxy +kmod-nft-socket
endef

define Package/truba-proxy/description
  Router proxy orchestrator for OpenWrt providing managed sing-box lifecycle,
  TUN and TPROXY interception, DNS hijacking, rule-set catalog management,
  and seamless integration with LuCI Observatory.
endef

define Package/truba-proxy/conffiles
/etc/config/truba_proxy
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
endef

define Build/Compile
endef

define Package/truba-proxy/install
	$(INSTALL_DIR) $(1)
	$(CP) $(CURDIR)/root/* $(1)/
	chmod 0755 $(1)/usr/share/ucode/truba_proxy $(1)/usr/share/truba-proxy
	chmod 0644 \
		$(1)/etc/config/truba_proxy \
		$(1)/usr/share/rpcd/acl.d/truba-proxy.json \
		$(1)/usr/share/rpcd/ucode/truba_proxy.uc \
		$(1)/usr/share/truba-proxy/rulesets_catalog.json \
		$(1)/usr/share/ucode/truba_proxy/*.uc
	if [ -f $(1)/etc/init.d/truba_proxy ]; then \
		chmod 0755 $(1)/etc/init.d/truba_proxy; \
	fi
	if [ -f $(1)/etc/hotplug.d/iface/95-truba-proxy ]; then \
		chmod 0755 $(1)/etc/hotplug.d/iface/95-truba-proxy; \
	fi
	if [ -f $(1)/usr/libexec/truba_proxy.uc ]; then \
		chmod 0755 $(1)/usr/libexec/truba_proxy.uc; \
	fi
endef

define Package/truba-proxy/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
rm -f /tmp/luci-indexcache* /tmp/luci-modulecache/* 2>/dev/null || true
/etc/init.d/rpcd restart >/dev/null 2>&1 || true
exit 0
endef

define Package/truba-proxy/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
if [ -x /usr/libexec/truba_proxy.uc ] && command -v ucode >/dev/null 2>&1; then
	ucode /usr/libexec/truba_proxy.uc restore >/dev/null 2>&1 || true
fi
if [ -x /etc/init.d/truba_proxy ]; then
	/etc/init.d/truba_proxy stop >/dev/null 2>&1 || true
	/etc/init.d/truba_proxy disable >/dev/null 2>&1 || true
fi
if command -v nft >/dev/null 2>&1; then
	nft delete table inet truba_proxy >/dev/null 2>&1 || true
fi
if [ -f /etc/crontabs/root ] && grep -qs 'truba_proxy\.uc' /etc/crontabs/root; then
	sed -i '/truba_proxy\.uc/d' /etc/crontabs/root
	/etc/init.d/cron reload >/dev/null 2>&1 || true
fi
exit 0
endef

define Package/truba-proxy/postrm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
rm -rf /tmp/truba_proxy* \
	/tmp/dnsmasq*.d/truba_proxy_dns.conf \
	/etc/dnsmasq.d/truba_proxy_dns.conf \
	/tmp/luci-indexcache* \
	/tmp/luci-modulecache/* 2>/dev/null || true
/etc/init.d/rpcd restart >/dev/null 2>&1 || true
/etc/init.d/dnsmasq restart >/dev/null 2>&1 || true
exit 0
endef

$(eval $(call BuildPackage,truba-proxy))
