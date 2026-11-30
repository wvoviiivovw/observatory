# План развития Observatory в полноценный роутерный прокси-оркестратор (`truba-proxy`)

> **Статус:** Архитектурный план (v2.0 — параметры зафиксированы)  
> **Цель:** Реализовать полноценный роутерный прокси-оркестратор уровня **Forkozz / Dushnilin/tachyon** в виде отдельного пакета **`truba-proxy`** с бесшовной интеграцией в **Observatory** (`luci-app-observatory` + `observatory-daemon`).

---

## Зафиксированные решения (Locked Decisions)

1. **Перехват трафика:** **TUN + TPROXY** одновременно в базовом объёме (Фаза 2).
2. **Упаковка:** Отдельный третий OpenWrt-пакет **`truba-proxy`** (`truba-proxy/Makefile`, `PKG_NAME:=truba-proxy`, `LUCI_PKGARCH:=all` / `PKGARCH:=all`), интегрированный в [build_packages.sh](file:///home/kali/projects/super_monitor/build_packages.sh) и [packaging/docker/build_sdk.sh](file:///home/kali/projects/super_monitor/packaging/docker/build_sdk.sh) наряду с `luci-app-observatory` и `observatory-daemon`.
3. **Прокси-ядро и Low-RAM стратегия (только семейство `sing-box`):**
   - **Основной стек:** **`sing-box-extended` / `podkop-engine`** (XHTTP, расширенный REALITY/uTLS, AmneziaWG/WARP) + фолбэк на стоковый `sing-box` из репозиториев OpenWrt 24.10/25.12+.
   - **Low-RAM профиль для роутеров с 64–128 МБ RAM (`sing-box` / `podkop-engine`):**
     - Автоматически активируется при `/proc/meminfo` `MemTotal <= 131072 kB` (или вручную в UI).
     - Принудительный `TPROXY` вместо `gvisor` TUN (экономия памяти и отсутствие userspace-стека), `procd_set_param env GOGC=20 GOMEMLIMIT=24MiB..32MiB`.
     - Компактные `.srs`-only правила (без тяжёлых полных `.dat`/баз в памяти), отключение избыточных трассировочных буферов и ограничение кэша DNS.
4. **Интеграция с `zapret` / `nfqws`:** **Исключена из скоупа** (не требуется).

---

## 1. Архитектура и развязка пакетов (`truba-proxy` ↔ `observatory`)

### 1.1. Текущее состояние и разделение ответственности
- Вкладка Proxy в `luci-app-observatory` ([tab_proxy.js](file:///home/kali/projects/super_monitor/luci-app-observatory/htdocs/luci-static/resources/observatory/tab_proxy.js), [proxy_panels.js](file:///home/kali/projects/super_monitor/luci-app-observatory/htdocs/luci-static/resources/observatory/proxy_panels.js), [proxy.uc](file:///home/kali/projects/super_monitor/luci-app-observatory/root/usr/share/ucode/observatory/proxy.uc)) и [proxy_api.cpp](file:///home/kali/projects/super_monitor/luci-app-observatory/daemon/src/proxy_api.cpp) работают как runtime-клиент Clash API для внешних ядер (`podkop`, `homeproxy`, `nikki`, `openclash`, `passwall`).
- Пакет **`truba-proxy`** поставляет независимый оркестратор (`ubus`-объект `luci.truba_proxy`, CLI `/usr/libexec/truba_proxy.uc`, `procd`-сервис `/etc/init.d/truba_proxy`, UCI `/etc/config/truba_proxy`).
- **Чистая развязка (Decoupling):**
  - `luci-app-observatory` проверяет наличие `ubus list luci.truba_proxy`.
  - Если `truba-proxy` **не установлен** — Observatory работает в классическом режиме `external` без лишнего кода и зависимостей.
  - Если `truba-proxy` **установлен** — в Observatory автоматически активируются подвкладки полного конфигурирования во вкладке Proxy и сквозные действия из Clients / Topology / DNS / Connections.

### 1.2. Режимы `external` vs `managed` и детектор конфликтов
- **`mode = 'external'` (по умолчанию при первой установке):** `truba-proxy` не трогает `nftables` и `dnsmasq`; Observatory продолжает наблюдать за внешним движком.
- **`mode = 'managed'`:** `truba-proxy` полностью управляет ядром (`sing-box-extended` / `podkop-engine` / сток `sing-box`), `nftables` и Split-DNS.
- **Pre-flight детектор конфликтов (`checkConflicts`):** перед переключением в `managed` проверяет активные сервисы `podkop`, `homeproxy`, `openclash`, `nikki`, `passwall`, `tachyon`; при обнаружении предупреждает оператора и предлагает остановить/отключить конкурирующий сервис.

### 1.3. Data Plane, Control Plane и Engine Adapter
- **Engine Adapter (`truba_proxy.uc`)**:
  - На старте инспектирует бинарник (`sing-box version`) и объём RAM (`MemTotal`).
  - Автоматически выбирает диалект JSON (`sing-box 1.11` vs `1.12+`, наличие `xhttp`, `wireguard`/`amneziawg`, `gvisor`) и при необходимости включает Low-RAM профиль (`TPROXY`, `GOMEMLIMIT=24MiB..32MiB`, `GOGC=20`).
  - Автоматически поднимает локальный Clash API (`127.0.0.1:9090`), чтобы текущая телеметрия Observatory (`tab_proxy.js`, `proxy_api.cpp`) работала «из коробки».
- **Control Plane (`ucode` + `procd` + `observatory_d`)**:
  - `/usr/libexec/truba_proxy.uc` — компиляция UCI → JSON + `nftables` + `ip rule` + `dnsmasq`, валидация, атомарный swap, `restore`.
  - `observatory_d` (C++20) — live-стрим `/traffic`, watchdog прокси-ядра, пуш инцидентов в `getIncidents` и zero-dependency Protobuf-декодер `.dat` файлов (`proxy_geo.cpp`).

### 1.4. Сосуществование с `observatory_qos.uc` (fwmark / ct mark)
В [observatory_qos.uc](file:///home/kali/projects/super_monitor/luci-app-observatory/root/usr/libexec/observatory_qos.uc#L20-L22) QoS-шейпер использует `ct mark` маску **`0x0fff0000`** (биты `16..27`).
- Таблица `inet truba_proxy` обязана использовать **непересекающуюся маску** **`0x000000ff`** (биты `0..7`: `0x1` = TPROXY, `0x2` = kernel direct bypass, `0x10..0x1f` = секционный PBR) и выделенные таблицы маршрутизации **`100..119`** (`105` — локальный TPROXY loopback).
- Лимиты скорости QoS и проксирование на одном клиенте работают одновременно без взаимного затирания меток.

### 1.5. Flow Offloading, защита NAND Flash и Zero-Brick гарантии
- **Flow Offloading:** при `managed`-режиме проверяется `firewall.@defaults[0].flow_offloading` / `flow_offloading_hw` с предупреждением и кнопкой отключения (для `TPROXY` и точного поклиентского перехвата).
- **Защита NAND Flash:** сгенерированный `config.json`, `truba_proxy.nft`, `dnsmasq` drop-in, кэш подписок и `.srs` пишутся в `tmpfs` (`/tmp/truba_proxy/`). Запись в `/etc/config/truba_proxy` — только при реальном diff (`content_unchanged`). Персистентный кэш крупных `.srs`/`.dat` на flash/USB включается явно после проверки свободного места `df`.
- **Zero-Brick (4 уровня защиты):**
  1. **Pre-flight валидация:** `sing-box check -c <stage.json>`, `nft -c -f <stage.nft>`, `dnsmasq --test` до касания рабочей сети.
  2. **Snapshot + Auto-Rollback:** рабочий комплект сохраняется в `/tmp/truba_proxy/last_good/`. Если после `apply` процесс падает в течение 15 секунд или не отвечает контроллер — автоматический откат.
  3. **Resilient Boot:** если при старте роутера нет интернета для скачивания подписок/списков, подставляется локальный кэш или пустые заглушки `.srs`, ядро стартует штатно, а обновления подтягиваются в фоне.
  4. **Panic Button (`restore`):** кнопка в UI и CLI `/usr/libexec/truba_proxy.uc restore` — сносит `inet truba_proxy`, чистит `ip rule`/`ip route` `100..119`, убирает `dnsmasq` drop-in, останавливает прокси-ядро за `< 2` сек.

---

## 2. Сохранность и приоритеты правил (Что происходит с настройками правил)

1. **Существующие правила QoS / Лимитов и Firewall не затрагиваются:**
   - `/etc/config/observatory` и таблица `inet observatory_qos` (лимиты скорости, расписание `cron`, блокировки доменов/портов/DoH) остаются полностью нетронутыми и работают параллельно за счёт разных масок `ct mark`.
   - `/etc/config/firewall` (зоны, форвардинги, правила во вкладке Firewall) не перезаписывается — `truba-proxy` изолирован в своей таблице `inet truba_proxy`.
2. **Правила внешних прокси-менеджеров (`podkop`, `homeproxy`, `nikki`, `openclash`, `tachyon`):**
   - Ничего не удаляется и не затирается. В режиме `external` они продолжают работать как раньше; при переключении в `managed` старый сервис лишь останавливается (с опциональным односторонним импортом ссылок/доменов).
3. **Сохранность правил `truba-proxy` при обновлениях и сбоях:**
   - Конфиг `/etc/config/truba_proxy` вносится в `conffiles` пакета — `apk upgrade` / `opkg upgrade` и `./install_to_router.sh` сохраняют все настроенные секции, порты, подписки и привязки устройств.
   - Плюс встроенный **экспорт/импорт всей конфигурации в JSON** (для бэкапа перед перепрошивкой) и **`last_good` откат** при неудачном изменении.
4. **Строгий порядок приоритета правил (сверху вниз):**
   1. **Safety Guards (неотключаемые исключения):** локальные IP/порты управления роутером (`:22`, `:80`, `:443`, `:53`, `:9095`, `:9090`), RFC1918/LAN/multicast/link-local, собственный исходящий трафик прокси-ядра (`routing_mark`).
   2. **Client Policy (`client_policy`):** персональные режимы устройств (`Direct` / `Block` / `Весь трафик → Секция X`).
   3. **Port Rules (`port_rule`):** правила отдельных портов и диапазонов (сортировка по `priority`), включая kernel-level `bypass_kernel` в `nftables`.
   4. **Routing Sections (`section`):** секционная маршрутизация (готовые `.srs` списки, кастомные `.dat`/`.srs`, домены, подсети, исключения) по `priority`.
   5. **Default / Fallback:** `ru_direct` (опционально) → остальной трафик в `Direct` (или выбранный дефолтный outbound).

---

## 3. Проксирование отдельных портов (Port-Based Routing)

Поддерживается на двух уровнях: выделенные глобальные правила `config port_rule` и локальные порты внутри любой `config section`.

- **Параметры `port_rule`:**
  - `name`, `enabled`, `priority`.
  - `proto`: `tcp | udp | both`.
  - `direction`: `dst` (порт назначения, по умолчанию) или `src` (порт источника).
  - `ports`: список портов и диапазонов (`22`, `443`, `25565`, `27015-27030`, `50000-50100`). Компилятор нормализует одиночные значения в `port`/`source_port` (`[int]`), а диапазоны `A-B` — в `port_range`/`source_port_range` (`["A:B"]`).
  - `clients`: опциональный фильтр устройств (`IP`/`MAC`/`CIDR`; пусто = вся LAN).
  - `dst_cidrs`: опциональный фильтр подсетей назначения.
  - `action`: `route` (в `outbound_ref` или `section_id`), `direct`, `reject`.
  - `bypass_kernel`: при `1` и `action='direct'` правило транслируется в `nftables` до попадания в `TUN`/`TPROXY` — высоконагруженный трафик (торренты, бэкапы) идёт напрямую через ядро Linux без нагрузки на userspace прокси.
- **Паритет `TUN` и `TPROXY`:**
  - В `TUN` весь TCP/UDP (кроме `bypass_kernel`) уходит в `singtun0` и маршрутизируется движком по полям `port` / `port_range`.
  - В `TPROXY` таблица `inet truba_proxy` перехватывает и TCP, и UDP (включая `socket transparent 1` fast-path и длинные игровые/голосовые UDP-сессии).

---

## 4. Готовые списки правил (как в Forkozz) и кастомные `geoip.dat` / `geosite.dat`

### 4.1. Встроенный каталог готовых списков (Community Rule-Sets, `.srs`)
Поставляется декларативный каталог `/usr/share/truba-proxy/rulesets_catalog.json` (основной URL + зеркало + хэш/проверка заголовка `SRS`):
- **РФ и обход:** `private`, `ru_direct`, `ru_blocked` (`itdoginfo/allow-domains`), `refilter`, `antifilter_ip`.
- **Видео и медиа:** `youtube`, `twitch`, `netflix`, `tiktok`, `spotify`, `soundcloud`.
- **Мессенджеры и соцсети:** `discord` (домены + voice IP + опция автодобавления UDP-портов), `telegram` (домены + DC CIDR), `instagram`, `facebook_meta`, `twitter_x`, `whatsapp`, `signal`, `reddit`, `linkedin`.
- **AI и Dev:** `openai`, `anthropic_claude`, `gemini_ai`, `github_copilot`, `cursor_ai`, `jetbrains`, `docker`, `huggingface`, `notion`, `figma`, `canva`.
- **Игры:** `steam`, `playstation`, `xbox`, `nintendo`, `roblox`, `epicgames`, `battlenet`, `riot`, `supercell`.
- **Фильтрация:** `ads_block` (`category-ads-all` → `reject`), `torrent_direct` (`category-bittorrent` → `direct`).

### 4.2. Свои `geoip.dat` и `geosite.dat` (а также `.srs`, `.json`, `.txt`/`.lst`)
**Техническое ограничение:** `sing-box 1.12+` удалил `geoip.db`/`geosite.db` и **напрямую не читает** Protobuf-формат V2Ray/Xray `.dat` — ему требуются бинарные `.srs` файлы.

**Решение в `truba-proxy` + `observatory_d`:**
1. **Zero-dependency Protobuf-декодер в `observatory_d` (`proxy_geo.hpp` / `proxy_geo.cpp`, ~200 строк C++):**
   - `observatory_d --geo-inspect <file.dat>` — за миллисекунды возвращает JSON со списком всех тегов/категорий и числом записей.
   - `observatory_d --geo-export <file.dat> <tag1,tag2> <out.json>` — выгружает **только выбранные теги** в `sing-box` JSON rule-set source (`version: 3`: `domain`, `domain_suffix`, `domain_regex`, `domain_keyword`, `ip_cidr`).
   - HTTP endpoint `/api/proxy/geo/upload` и `/api/proxy/geo/inspect` для прямой загрузки `.dat` из браузера (без лимитов размера ubus).
2. **Компиляция в `.srs`:** `truba_proxy.uc` прогоняет `out.json` через `sing-box rule-set compile` → в RAM роутера попадает только компактный бинарный `.srs` нужных категорий, а не весь 15 МБ `.dat`.
3. **Хранение и фолбэк:**
   - Выбор хранилища: `tmpfs` (`/tmp/truba_proxy/geo/`), flash (`/etc/truba_proxy/geo/`) или внешний носитель (`/mnt/...`) с проверкой свободного места `df`.
   - Поддержка импорта готовых `.srs`, `.json` (rule-set source) и текстовых `.txt`/`.lst` (построчные домены/CIDR → `.srs`). При отсутствии `observatory_d` — фолбэк на установленный `v2dat` (если есть) или прямые `.srs`/`.json`/`.txt`.

---

## 5. Полная UCI-схема (`/etc/config/truba_proxy`)

```uci
config main 'settings'
	option mode 'external'                  # external | managed
	option enabled '0'
	option engine 'auto'                    # auto | sing-box-extended | podkop-engine | sing-box
	option low_ram_mode 'auto'              # auto | 0 | 1 (auto при MemTotal <= 128 MiB)
	option gomemlimit '32MiB'               # 24MiB..32MiB для Low-RAM режима
	option intercept_mode 'tun'             # tun | tproxy
	option tun_iface 'singtun0'
	option tun_stack 'mixed'                # system | gvisor | mixed
	option tproxy_port '10805'
	option clash_api_listen '127.0.0.1:9090'
	option clash_api_secret ''
	option dns_mode 'fakeip'                # fakeip | realip
	option fakeip_range '198.18.0.0/15'
	option dns_hijack '1'
	option block_doh '1'
	option block_quic_on_proxy '0'
	option ipv6_mode 'prefer_v4'            # disable | prefer_v4 | dual
	option remote_dns 'https://1.1.1.1/dns-query'
	option local_dns 'udp://192.168.1.1'
	option bootstrap_dns '1.1.1.1'
	option exclude_ru_default '1'
	option geo_storage 'tmp'                # tmp | flash | custom_path
	option geo_custom_dir ''
	option auto_update_cron '0 4 * * *'
	option watchdog_enabled '1'
	option log_level 'warn'

config subscription 'sub_main'
	option name 'Main Sub'
	option enabled '1'
	option url 'https://...'
	option format 'auto'                    # auto | base64 | clash | singbox
	option update_interval_h '12'
	option filter_include ''
	option filter_exclude 'Traffic|Expire'
	option detour ''
	option last_updated ''
	option node_count '0'
	option sub_info ''

config outbound 'node_warp'
	option name 'WARP-Base'
	option enabled '1'
	option type 'wireguard'                 # vless|vmess|trojan|ss|hysteria2|tuic|wireguard|amneziawg|warp|socks|http|selector|urltest|direct|block
	option raw_uri ''
	option server ''
	option port '2408'
	option detour ''
	option group_mode 'urltest'
	list members ''

config section 'sec_ai_media'
	option name 'AI и Медиа'
	option enabled '1'
	option priority '10'
	option outbound_ref 'sub_main'
	list rulesets 'youtube'
	list rulesets 'openai'
	list rulesets 'discord'
	list custom_rulesets 'cr_my_geosite'
	list domains 'chatgpt.com'
	list subnets ''
	list ports ''
	option port_proto 'both'
	list exclude_domains ''
	list exclude_subnets ''
	list full_route_clients ''
	list exclude_clients ''

config port_rule 'pr_discord_voice'
	option name 'Discord Voice UDP'
	option enabled '1'
	option priority '5'
	option proto 'udp'                      # tcp | udp | both
	option direction 'dst'                  # dst | src
	list ports '50000-50100'
	list clients ''
	list dst_cidrs ''
	option action 'route'                   # route | direct | reject
	option outbound_ref 'sub_main'
	option bypass_kernel '0'

config geo_asset 'geo_custom_site'
	option name 'Custom GeoSite'
	option kind 'geosite'                   # geosite | geoip
	option source_type 'url'                # upload | url
	option url 'https://github.com/runetfreedom/russia-v2ray-rules-dat/releases/latest/download/geosite.dat'
	option local_path '/tmp/truba_proxy/geo/geosite_custom.dat'
	option update_interval_h '24'
	option last_updated ''

config custom_ruleset 'cr_my_geosite'
	option name 'My GeoSite Categories'
	option enabled '1'
	option type 'geo_dat'                   # geo_dat | remote_srs | local_srs | remote_list | local_list
	option geo_asset_ref 'geo_custom_site'
	list geo_tags 'youtube'
	list geo_tags 'openai'
	option url ''
	option local_path ''
	option format 'auto'

config client_policy 'cp_tv'
	option target '192.168.1.50'
	option mode 'section'                   # default | section | direct | block
	option section_id 'sec_ai_media'
	option comment 'Apple TV'
```

---

## 6. Структура файлов, RPC и UI

### 6.1. Новый пакет `truba-proxy`
- `truba-proxy/Makefile` (`PKG_NAME:=truba-proxy`, `PKGARCH:=all`, `DEPENDS:=+ucode +ucode-mod-fs +ucode-mod-uci +rpcd-mod-ucode`, `conffiles` `/etc/config/truba_proxy`, `prerm`/`postrm` очистка `inet truba_proxy`, `ip rule`, `cron`, `dnsmasq` drop-in, `/tmp/truba_proxy`).
- `truba-proxy/root/etc/config/truba_proxy`
- `truba-proxy/root/etc/init.d/truba_proxy` (`procd`, `respawn`, авто-`GOMEMLIMIT` в Low-RAM).
- `truba-proxy/root/usr/share/truba-proxy/rulesets_catalog.json`
- `truba-proxy/root/usr/libexec/truba_proxy.uc` (компилятор, парсеры URI/подписок, граф `detour`, TUN+TPROXY `nftables`, Split-DNS, `restore`, `last_good` rollback).
- `truba-proxy/root/usr/share/ucode/truba_proxy/config.uc` (UCI CRUD, diff/preview, quick-add).
- `truba-proxy/root/usr/share/rpcd/ucode/truba_proxy.uc` + `truba-proxy/root/usr/share/rpcd/acl.d/truba-proxy.json` (`ubus` объект `luci.truba_proxy`).
- Обновление [build_packages.sh](file:///home/kali/projects/super_monitor/build_packages.sh) и [packaging/docker/build_sdk.sh](file:///home/kali/projects/super_monitor/packaging/docker/build_sdk.sh) для сборки третьего `.apk`/`.ipk` пакета `truba-proxy`.

### 6.2. Обновления в `observatory-daemon` (`observatory_d`) и `luci-app-observatory`
- `luci-app-observatory/daemon/src/proxy_geo.hpp` + `proxy_geo.cpp`: Protobuf-декодер `.dat`, CLI `--geo-inspect`/`--geo-export`, HTTP `/api/proxy/geo/upload` и `/api/proxy/geo/inspect`.
- `luci-app-observatory/daemon/src/proxy_api.cpp` + `collector.cpp`: watchdog прокси-процесса (перезапуск/rollback + событие в `getIncidents` + Webhook/Syslog) и корреляция потоков с секциями/порт-правилами.
- `luci-app-observatory/root/usr/share/ucode/observatory/pkg_manager.uc`: группа `proxy_core` (`sing-box`, `podkop-engine` / `sing-box-extended` info, `kmod-tun`, `kmod-nft-tproxy`, `kmod-nft-socket`, `ca-bundle`, `curl`, `truba-proxy`).
- `luci-app-observatory/htdocs/luci-static/resources/observatory/`:
  - Новые модули: `proxy_sections_ui.js`, `proxy_nodes_ui.js`, `proxy_geo_ui.js`, `proxy_settings_ui.js`.
  - Обновлённый `tab_proxy.js` (8 подвкладок: **Обзор и сессии**, **Секции и порты**, **Узлы и подписки**, **Списки и Geo**, **Устройства**, **Ядро и DNS**, **Правила и тест**, **Логи**), скрывающий вкладки редактирования, если `truba-proxy` не установлен.
  - Сквозная интеграция: `tab_clients.js`, `drawer.js`, `topo_inspector.js` (1-click политика клиента), `tab_dns.js` / `tab_connections.js` (`+ В секцию` / `+ В Direct`), `health_triage.uc`, `htdocs/observatory/app.js`, `preview/`.

### 6.3. ubus RPC (`luci.truba_proxy`)
- **Read:** `getStatus`, `getConfig`, `previewConfig`, `parseUri`, `checkConflicts`, `getRulesetCatalog`, `inspectGeoAsset`, `exportBackup`.
- **Write:** `saveGlobal`, `saveSubscription`, `deleteSubscription`, `refreshSubscription`, `saveOutbound`, `deleteOutbound`, `saveSection`, `deleteSection`, `savePortRule`, `deletePortRule`, `saveClientPolicy`, `saveCustomRuleset`, `saveGeoAsset`, `deleteGeoAsset`, `quickAddDomain`, `importBackup`, `applyConfig`, `restoreNativeInternet`, `generateWarp`.

---

## 7. Распределение задач между Swarm-агентами (баланс интеллекта и стоимости)

Чтобы не жечь квоту топовых моделей на рутине и при этом не просадить критические места (безопасность сети, C++ парсеры, `nftables`), задачи делятся по сложности:

| Роль в Swarm | Модель (тариф/уровень) | Зона ответственности | Почему эта модель |
|---|---|---|---|
| **Coordinator** (мы) | `gemini-4-neon-high` | Архитектура, контракты UCI/ubus/JSON, ревью диффов, финальная сборка и склейка | Максимальный контекст и точность системной интеграции |
| **`truba-backend`** | `claude-sonnet-5-5-medium` | `truba_proxy.uc`, Engine Adapter (`sing-box-extended` / `podkop-engine` / сток `sing-box` + Low-RAM профиль), парсеры URI/подписок, TUN+TPROXY `nftables`, Split-DNS, rollback, `luci.truba_proxy` RPC | Высокая надёжность в сетевом/системном коде и сложной логике без цены Opus |
| **`cpp-daemon`** | `claude-sonnet-5-5-medium` | `proxy_geo.hpp/.cpp` (Protobuf `.dat` декодер, upload endpoint), watchdog в `proxy_api.cpp`/`collector.cpp`, unit-тесты в `test_daemon.cpp` (ASan+UBSan) | Строгий C++20 без UB, безопасный парсинг бинарного wire-format |
| **`proxy-ui`** | `gemini-4-argon-medium` | `proxy_sections_ui.js`, `proxy_nodes_ui.js`, `proxy_geo_ui.js`, `proxy_settings_ui.js`, интеграция в `tab_proxy.js`, `tab_clients.js`, `tab_dns.js`, `tab_connections.js`, `drawer.js`, `preview/` | Отлично справляется с объёмным JS UI по готовым контрактам RPC, экономный расход квоты |
| **`pkg-catalog-qa`** | `gemini-3.8-flash-medium` | `truba-proxy/Makefile`, `/etc/init.d/truba_proxy`, `rulesets_catalog.json`, обновление `build_packages.sh` / `build_sdk.sh` / `pkg_manager.uc`, прогоны `ucode -c` и валидация JSON | Быстрая и дешёвая модель для сборки пакетов, каталогов и проверок |

*Режим workspace для пишущих воркеров:* `workspace: "share"` (после инициализации git-репозитория), чтобы агенты не перезаписывали чужие изменения на лету.

---

## 8. Поэтапный Roadmap и верификация

- **Фаза 0 (Фундамент и сборка `truba-proxy`):** каркас пакета `truba-proxy/`, UCI-схема, `init.d` (включая Low-RAM `GOMEMLIMIT`), `Makefile`, обновление `build_packages.sh` / `build_sdk.sh`, `pkg_manager.uc` (`proxy_core`), CLI `restore` и `conflicts`.
- **Фаза 1 (Ядро компилятора и парсеры):** парсеры URI + подписок, `detour`-граф, Engine Adapter (`sing-box-extended` / `podkop-engine` / сток `sing-box` + Low-RAM профиль), секции, правила портов (`port_rule`), `sing-box check` и `last_good` rollback.
- **Фаза 2 (`geo.dat`, каталог списков, TUN+TPROXY, Split-DNS):** `proxy_geo.cpp` в `observatory_d`, `rulesets_catalog.json`, генератор `inet truba_proxy` (TUN + TPROXY TCP/UDP + `bypass_kernel` + маска `0x000000ff`), Split-DNS (`FakeIP`/`Real-IP`), `cron`.
- **Фаза 3 (RPC и UI Конфигуратор):** `luci.truba_proxy` RPC + ACL + `api.js`, 4 новых UI-модуля + подвкладки в `tab_proxy.js` + `preview/` моки + Wizard.
- **Фаза 4 (Сквозная интеграция и Watchdog):** интеграция в `Clients`/`Drawer`/`Topology`/`DNS`/`Connections`/`Outage Triage`/Standalone SPA + C++ watchdog в `observatory_d`.
- **Фаза 5 (Дополнительно):** встроенный генератор Cloudflare WARP-профиля + JSON-бэкап/восстановление конфига.

**Верификация:**
1. `ucode -c` на все `.uc` файлы в `truba-proxy` и `luci-app-observatory`.
2. Сборка `test_daemon` с `-fsanitize=address,undefined`: тесты Protobuf `.dat` декодера (валидные/битые/усечённые буферы) и watchdog.
3. `./build_packages.sh --dry-run` и контрольная сборка `aarch64_cortex-a53` (`truba-proxy` + `luci-app-observatory` + `observatory-daemon`).
4. Тестовый компил конфигов (`TUN`, `TPROXY`, Low-RAM профиль `TPROXY + GOGC=20 + GOMEMLIMIT=24MiB..32MiB`, `port_rule` + `bypass_kernel`, экспортированные `.srs` из `.dat`) через `sing-box check -c` и `nft -c -f`.
5. Живой тест на роутере: совместная работа `observatory_qos.uc` и `truba_proxy.uc`, падение/rollback и `restore`.
