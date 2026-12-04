# SPDX-License-Identifier: Apache-2.0
include $(TOPDIR)/rules.mk

PKG_NAME:=observatory-daemon
PKG_VERSION:=2.0.0
PKG_RELEASE:=1
PKG_LICENSE:=Apache-2.0
PKG_BUILD_PARALLEL:=1

include $(INCLUDE_DIR)/package.mk

define Package/observatory-daemon
  SECTION:=net
  CATEGORY:=Network
  TITLE:=Native C++20 WebSocket & telemetry daemon for luci-app-observatory
  DEPENDS:=+libstdcpp +libubus +libubox +libblobmsg-json +(mips||mipsel):libatomic
endef

define Package/observatory-daemon/description
  High-performance multi-threaded C++20 companion daemon (observatory_d)
  for luci-app-observatory providing epoll HTTP/WebSocket streaming,
  native conntrack/proc/dnslog/ctnetlink telemetry, binary ring history,
  alerting (UI/Syslog/Webhook), optional eBPF reader, and CGI bridge mode.
  Multi-architecture dynamic build using libubus and musl/libstdcpp.
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) $(CURDIR)/../luci-app-observatory/daemon $(PKG_BUILD_DIR)/daemon
	rm -rf $(PKG_BUILD_DIR)/daemon/build
	$(CP) $(CURDIR)/files/observatory_d.init $(PKG_BUILD_DIR)/observatory_d.init
endef

define Build/Compile
	$(MAKE) -C $(PKG_BUILD_DIR)/daemon target \
		TARGET_CXX="$(TARGET_CXX)" \
		TARGET_STRIP="$(TARGET_CROSS)strip" \
		DYNAMIC=1 \
		USE_LIBUBUS=1 \
		NO_STRIP=1 \
		TARGET_CXXFLAGS="$(TARGET_CXXFLAGS) $(TARGET_CPPFLAGS)" \
		TARGET_LDFLAGS="$(TARGET_LDFLAGS) $(if $(CONFIG_mips)$(CONFIG_mipsel),-latomic)"
endef

define Package/observatory-daemon/install
	$(INSTALL_DIR) $(1)/usr/sbin $(1)/etc/init.d $(1)/www/cgi-bin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/daemon/build/target/observatory_d $(1)/usr/sbin/observatory_d
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/observatory_d.init $(1)/etc/init.d/observatory_d
	printf '#!/bin/sh\nexec /usr/sbin/observatory_d\n' > $(1)/www/cgi-bin/observatory_api
	chmod 0755 $(1)/www/cgi-bin/observatory_api
endef

define Package/observatory-daemon/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
if [ -x /etc/init.d/observatory_d ]; then
	/etc/init.d/observatory_d enable >/dev/null 2>&1 || true
	/etc/init.d/observatory_d restart >/dev/null 2>&1 || true
fi
exit 0
endef

define Package/observatory-daemon/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
if [ -x /etc/init.d/observatory_d ]; then
	/etc/init.d/observatory_d stop >/dev/null 2>&1 || true
	/etc/init.d/observatory_d disable >/dev/null 2>&1 || true
fi
killall observatory_d >/dev/null 2>&1 || true
exit 0
endef

define Package/observatory-daemon/postrm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
rm -f /tmp/observatory_state.json 2>/dev/null || true
exit 0
endef

$(eval $(call BuildPackage,observatory-daemon))
