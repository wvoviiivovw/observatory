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
  DEPENDS:=+ucode +ucode-mod-fs +ucode-mod-uci +rpcd-mod-ucode +kmod-nft-tproxy +kmod-nft-socket +kmod-tun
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
	if [ -f $(1)/etc/hotplug.d/firewall/95-truba-proxy ]; then \
		chmod 0755 $(1)/etc/hotplug.d/firewall/95-truba-proxy; \
	fi
	if [ -f $(1)/usr/libexec/truba_proxy.uc ]; then \
		chmod 0755 $(1)/usr/libexec/truba_proxy.uc; \
	fi
endef

define Package/truba-proxy/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
if [ -x /etc/init.d/truba_proxy ]; then
	/etc/init.d/truba_proxy enable >/dev/null 2>&1 || true
fi
# One-time migration from legacy default geo_storage='tmp' to persistent 'flash' (.dat read directly from flash; only .srs/subs staged to RAM)
if command -v uci >/dev/null 2>&1 && [ -f /etc/config/truba_proxy ]; then
	migrated="$$(uci -q get truba_proxy.settings.geo_storage_v2 || echo 0)"
	if [ "$$migrated" != "1" ]; then
		cur_stor="$$(uci -q get truba_proxy.settings.geo_storage || echo '')"
		if [ -z "$$cur_stor" ] || [ "$$cur_stor" = "tmp" ]; then
			uci set truba_proxy.settings.geo_storage='flash'
			mkdir -p /etc/truba_proxy/geo /etc/truba_proxy/rulesets /etc/truba_proxy/subs 2>/dev/null || true
			for f in /tmp/truba_proxy/geo/*.dat /tmp/truba_proxy/geo/*.srs /tmp/truba_proxy/geo/*.lst; do
				[ -f "$$f" ] || continue
				bn="$$(basename "$$f")"
				[ -f "/etc/truba_proxy/geo/$$bn" ] && continue
				sz_kb=$$(( ($$(wc -c < "$$f" 2>/dev/null || echo 0) + 1023) / 1024 ))
				avail_kb="$$(df -k /etc/truba_proxy/geo 2>/dev/null | awk 'NR==2{print $$4}')"
				if [ -n "$$avail_kb" ] && [ "$$avail_kb" -ge $$((sz_kb + 4096)) ] 2>/dev/null; then
					cp -f "$$f" "/etc/truba_proxy/geo/$$bn.tmp" 2>/dev/null && mv -f "/etc/truba_proxy/geo/$$bn.tmp" "/etc/truba_proxy/geo/$$bn" 2>/dev/null || rm -f "/etc/truba_proxy/geo/$$bn.tmp"
				fi
			done
			for f in /tmp/truba_proxy/rulesets/*.srs /tmp/truba_proxy/rulesets/*.list; do
				[ -f "$$f" ] || continue
				bn="$$(basename "$$f")"
				[ -f "/etc/truba_proxy/rulesets/$$bn" ] && continue
				sz_kb=$$(( ($$(wc -c < "$$f" 2>/dev/null || echo 0) + 1023) / 1024 ))
				avail_kb="$$(df -k /etc/truba_proxy/rulesets 2>/dev/null | awk 'NR==2{print $$4}')"
				if [ -n "$$avail_kb" ] && [ "$$avail_kb" -ge $$((sz_kb + 4096)) ] 2>/dev/null; then
					cp -f "$$f" "/etc/truba_proxy/rulesets/$$bn.tmp" 2>/dev/null && mv -f "/etc/truba_proxy/rulesets/$$bn.tmp" "/etc/truba_proxy/rulesets/$$bn" 2>/dev/null || rm -f "/etc/truba_proxy/rulesets/$$bn.tmp"
				fi
			done
			for f in /tmp/truba_proxy/subs/*.nodes.json /tmp/truba_proxy/subs/*.meta.json; do
				[ -f "$$f" ] || continue
				bn="$$(basename "$$f")"
				[ -f "/etc/truba_proxy/subs/$$bn" ] && continue
				cp -f "$$f" "/etc/truba_proxy/subs/$$bn.tmp" 2>/dev/null && mv -f "/etc/truba_proxy/subs/$$bn.tmp" "/etc/truba_proxy/subs/$$bn" 2>/dev/null || rm -f "/etc/truba_proxy/subs/$$bn.tmp"
			done
		fi
		uci set truba_proxy.settings.geo_storage_v2='1'
		uci commit truba_proxy >/dev/null 2>&1 || true
	fi
fi
rm -f /tmp/luci-indexcache* /tmp/luci-modulecache/* 2>/dev/null || true
for _p in /proc/[0-9]*/cmdline; do
	[ -r "$$_p" ] || continue
	_pid="$${_p#/proc/}"; _pid="$${_pid%%/*}"
	[ "$$_pid" = "$$$$" ] && continue
	_cmd="$$(tr '\000' ' ' < "$$_p" 2>/dev/null || true)"
	case "$$_cmd" in
		sh\ *|ash\ *|/bin/sh\ *|/bin/ash\ *) continue ;;
		*"truba_proxy.uc diagnostics"*|*"sing-box"*" rule-set decompile --output /dev/stdout "*)
			kill -9 "$$_pid" 2>/dev/null || true
			;;
	esac
done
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
	if [ -f /tmp/truba_proxy/tun_auto_owned.json ]; then
		nft delete table inet sing-box >/dev/null 2>&1 || true
		rm -f /etc/nftables.d/0-sing-box-auto-redirect.nft 2>/dev/null || true
		if [ -x /etc/init.d/firewall ]; then
			/etc/init.d/firewall reload >/dev/null 2>&1 || true
		fi
	fi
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
