# Handoff Snapshot: `truba-proxy` + Observatory (промежуточный результат)

> **Дата снимка:** 2026-11-30 15:38 (UTC+03)  
> **Назначение:** Полная фиксация текущего прогресса, архитектуры, инвариантов, состояния Git и оставшихся задач для бесшовной передачи работы другому агенту.  
> **Базовый архитектурный план:** [docs/plans/proxy_orchestrator_plan.md](docs/plans/proxy_orchestrator_plan.md)

---

## 1. Цель проекта и зафиксированные решения

Превратить **Observatory** (`luci-app-observatory` + `observatory-daemon`) в полноценный роутерный прокси-оркестратор уровня **Forkozz / Dushnilin/tachyon** со следующими жёстко зафиксированными параметрами:

1. **Перехват трафика:** **TUN + TPROXY** одновременно.
2. **Упаковка:** отдельный третий OpenWrt-пакет **`truba-proxy`** (`PKGARCH:=all`), собирается рядом с `luci-app-observatory` и `observatory-daemon` через [build_packages.sh](build_packages.sh) и [packaging/docker/build_sdk.sh](packaging/docker/build_sdk.sh).
   - **Развязка:** если `truba-proxy` не установлен на роутере, `luci-app-observatory` работает в режиме `external` (мониторинг стороннего Clash API) без ошибок и лишних зависимостей. При установке `truba-proxy` активируются полные вкладки конфигурации и сквозные действия.
3. **Прокси-ядро (только семейство `sing-box`):**
   - Основной стек: `sing-box-extended` / `podkop-engine` (XHTTP, REALITY/uTLS, AmneziaWG/WARP) + стоковый `sing-box` (OpenWrt 24.10 / 25.12+).
   - **Low-RAM профиль** (авто при `MemTotal <= 128 MiB` или вручную): принудительный `TPROXY` вместо `gvisor` TUN, `GOGC=20`, `GOMEMLIMIT=24MiB..32MiB`, только компактные `.srs`, без тяжёлых буферов трассировки.
   - `tachyon-core` **не используется** (исключён из плана).
4. **Интеграция с `zapret` / `nfqws`:** **не нужна** (исключена из скоупа).
5. **Дополнительные обязательные фичи (реализованы в коде Фаз 0–3):**
   - Проксирование отдельных портов и диапазонов (`config port_rule` + порты в секциях, `tcp`/`udp`/`both`, `dst`/`src`, фильтры по клиентам/подсетям, `bypass_kernel` в `nftables` до TUN/TPROXY).
   - Готовый каталог списков сервисов уровня Forkozz (`rulesets_catalog.json`, 42 пресета в 6 категориях).
   - Поддержка загрузки и использования своих `geoip.dat` и `geosite.dat` (а также `.srs`, `.json`, `.txt`/`.lst`) через встроенный zero-dependency Protobuf-декодер в C++ демоне `observatory_d` → JSON v3 → `sing-box rule-set compile` в `.srs`.

---

## 2. Критические инварианты (НЕ НАРУШАТЬ)

1. **Разделение `ct mark` / `fwmark` с QoS (`observatory_qos.uc`):**
   - `luci-app-observatory/root/usr/libexec/observatory_qos.uc` владеет битами **`0x0fff0000`** (биты `16..27`).
   - `truba-proxy` (`inet truba_proxy`) использует строго младшие биты **`0x000000ff`** (биты `0..7`) и выделенные таблицы маршрутизации **`100..119`** (`105` — TPROXY loopback). Пересечение запрещено.
2. **Синтаксис `ucode` (целевой OpenWrt `ucode`):**
   - **Запрещены** JS arrow-функции `=>` и деструктуризация (`let {a} = ...`, `let [a] = ...`). Использовать только `function(...) {}` и явный доступ к полям/индексам.
   - На текущем хосте бинарник `ucode` отсутствует — синтаксис `.uc` нужно проверять через SDK-контейнер или на роутере (`ucode -c`).
3. **Защита NAND Flash и Zero-Brick:**
   - Все генерируемые конфиги, `.nft`, drop-in `dnsmasq`, кэши подписок/`.srs` хранятся в `tmpfs` (`/tmp/truba_proxy/`). Запись в `/etc/config/truba_proxy` — только при реальном diff (`write_if_changed` / `content_unchanged`).
   - Pre-flight валидация (`sing-box check -c`, `nft -c -f`, `dnsmasq --test`) + снапшот `/tmp/truba_proxy/last_good/` с автооткатом + Panic Button `/usr/libexec/truba_proxy.uc restore`.
   - Исключение управляющих портов роутера (`:22`, `:80`, `:443`, `:53`, `:9095`, `:9090`) и RFC1918/LAN из перехвата.
4. **Сохранность правил:**
   - `/etc/config/truba_proxy` прописан в `conffiles` пакета `truba-proxy`.
   - Существующие `/etc/config/observatory` (`inet observatory_qos`) и `/etc/config/firewall` не затрагиваются.

---

## 3. Точное состояние Git / GitHub

- **Remote `origin`:** `https://github.com/wvoviiivovw/observatory` (на GitHub сейчас находится baseline `7a72373`).
- **Локальная ветка `main` (`HEAD` = `cec859b`):**
  1. `7a72373` (`tag: v2.0.0-baseline`, `origin/main`): `chore: baseline Observatory v2.0.0 + truba-proxy architecture plan`
  2. `b0a9221`: `feat(phase0): scaffold truba-proxy package, geo .dat decoder, and SDK build` (17 files, `+3002/-12`)
  3. `cec859b` (`HEAD -> main`): `feat(phase1-3): truba-proxy compiler, TUN/TPROXY, Split-DNS, daemon geo upload/watchdog, and LuCI UI` (19 files, `+8262/-45`)

- **Незакоммиченные изменения в рабочем дереве (незавершённая Фаза 4, 8 файлов, `+681/-16`):**
  - `install_to_router.sh` (`+61/-...` — деплой `truba-proxy` по SSH, нужно проверить до конца)
  - `luci-app-observatory/htdocs/luci-static/resources/observatory/drawer.js`
  - `luci-app-observatory/htdocs/luci-static/resources/observatory/tab_clients.js`
  - `luci-app-observatory/htdocs/luci-static/resources/observatory/tab_connections.js`
  - `luci-app-observatory/htdocs/luci-static/resources/observatory/tab_dns.js`
  - `luci-app-observatory/htdocs/luci-static/resources/observatory/topo_inspector.js`
  - `luci-app-observatory/root/usr/share/ucode/observatory/health_triage.uc`
  - `luci-app-observatory/root/usr/share/ucode/observatory/proxy.uc`

---

## 4. Реестр уже реализованных компонентов (Фазы 0–3)

### 4.1. Пакет `truba-proxy/` (11 файлов, закоммичено в `b0a9221` + `cec859b`)
- `truba-proxy/Makefile` — OpenWrt-пакет (`conffiles`, `postinst`, `prerm` с `restore`/`nft delete`/cron-очисткой, `postrm`).
- `truba-proxy/root/etc/config/truba_proxy` — UCI конфиг (`config main 'settings'`, `mode 'external'`).
- `truba-proxy/root/etc/init.d/truba_proxy` — `procd`-сервис (авто-`GOGC=20`/`GOMEMLIMIT` для Low-RAM, поиск `sing-box-extended`/`podkop-engine`/`sing-box`).
- `truba-proxy/root/usr/share/truba-proxy/rulesets_catalog.json` — каталог из 42 готовых пресетов (`base_ru`, `video`, `social`, `ai_dev`, `gaming`, `filter`).
- `truba-proxy/root/usr/share/ucode/truba_proxy/common.uc` — валидаторы, `normalize_ports_spec`, `write_if_changed`, `base64_decode`, `read_memtotal_kb`, `is_low_ram_effective`.
- `truba-proxy/root/usr/share/ucode/truba_proxy/uri_parser.uc` — парсеры `vless://`, `vmess://`, `trojan://`, `ss://`, `hysteria2://`/`hy2://`, `tuic://`, `socks://`/`http://`, WireGuard/AmneziaWG `.conf`, подписок (Base64 / plain / JSON + `Subscription-Userinfo`).
- `truba-proxy/root/usr/share/ucode/truba_proxy/compiler.uc` — компиляция `sing-box.json` (1.11 / 1.12+), `detour`-граф, секции, `port_rule`, генерация `inet truba_proxy` (`TUN` + `TPROXY` + `bypass_kernel`), Split-DNS (`FakeIP`/`Real-IP`), `last_good` snapshot/rollback.
- `truba-proxy/root/usr/share/ucode/truba_proxy/config.uc` — UCI CRUD, `quickAddDomain`, `exportBackup`/`importBackup`, diff/preview.
- `truba-proxy/root/usr/libexec/truba_proxy.uc` — CLI с 16 командами: `status`, `conflicts`, `parse-uri`, `compile`, `validate`, `preview`, `apply`/`reload`, `update-subs`, `update-rulesets`, `update-geo`, `inspect-geo`, `sync-cron`, `update-all`, `gen-warp`, `restore`, `stop-net`.
- `truba-proxy/root/usr/share/rpcd/ucode/truba_proxy.uc` и `truba-proxy/root/usr/share/rpcd/acl.d/truba-proxy.json` — ubus-объект `luci.truba_proxy` с **26 RPC-методами** (Read: `getStatus`, `getConfig`, `previewConfig`, `checkConflicts`, `parseUri`, `getRulesetCatalog`, `inspectGeoAsset`, `exportBackup`; Write: `saveGlobal`, `saveSubscription`, `deleteSubscription`, `refreshSubscription`, `saveOutbound`, `deleteOutbound`, `saveSection`, `deleteSection`, `savePortRule`, `deletePortRule`, `saveClientPolicy`, `deleteClientPolicy`, `saveCustomRuleset`, `deleteCustomRuleset`, `saveGeoAsset`, `deleteGeoAsset`, `quickAddDomain`, `importBackup`, `applyConfig`, `restoreNativeInternet`, `stopConflictingService`, `generateWarp`).

### 4.2. C++20 Демон `observatory_d` (`luci-app-observatory/daemon/src/`)
- `proxy_geo.hpp` / `proxy_geo.cpp` — zero-dependency Protobuf-декодер `.dat`, CLI `--geo-inspect` / `--geo-export` / `--geo-kind` в `main.cpp`.
- `http_ws.cpp` / `collector.cpp` / `cgi_bridge.cpp` — HTTP endpoint'ы `POST /api/proxy/geo/upload` и `/api/proxy/geo/inspect` для загрузки `.dat`/`.srs` из браузера (поддержка `/tmp/truba_proxy/geo/` и `/etc/truba_proxy/geo/` с проверкой свободного места).
- `collector.cpp` / `alerts.cpp` — `TrubaWatchdog` (тик каждые 20с, проверка `/etc/config/truba_proxy` `mode=managed && enabled=1 && watchdog_enabled=1`, проверка PID `sing-box`, авто-рестарт `/etc/init.d/truba_proxy restart` с backoff и алертом `truba_proxy_crash`).
- `tests/test_daemon.cpp` — unit-тесты `test_proxy_geo` и тесты для upload/watchdog.

### 4.3. Сборка и LuCI Frontend (`luci-app-observatory/`)
- `build_packages.sh`, `packaging/docker/build_sdk.sh`, `luci-app-observatory/root/usr/share/ucode/observatory/pkg_manager.uc` (группа `proxy_core`).
- `luci-app-observatory/root/usr/share/rpcd/acl.d/luci-app-observatory.json` (расширен доступом к `luci.truba_proxy`).
- `htdocs/luci-static/resources/observatory/`:
  - `truba_api.js` (RPC-обёртки для `luci.truba_proxy` + upload в `observatory_d`).
  - `proxy_sections_ui.js`, `proxy_nodes_ui.js`, `proxy_geo_ui.js`, `proxy_settings_ui.js`.
  - Обновлённый `tab_proxy.js` (подвкладки управления + скрытие при отсутствии `truba-proxy`).

---

## 5. Что осталось сделать (Checklist для следующего агента)

1. **Завершить и провалидировать Фазу 4 (текущий незакоммиченный diff + недостающие файлы):**
   - Проверить и довести 8 модифицированных файлов в working tree:
     - `install_to_router.sh` (проверить деплой `truba-proxy/` файлов и `chmod +x`).
     - `uninstall_from_router.sh` (добавить опциональное или чистое удаление/откат `truba-proxy`, если требуется).
     - `drawer.js`, `tab_clients.js`, `tab_connections.js`, `tab_dns.js`, `topo_inspector.js` (проверить согласованность вызовов `truba_api.js`, обработку случая без `truba-proxy`, и отсутствие JS-ошибок).
     - `health_triage.uc`, `proxy.uc` (проверить совместимость со старым `ucode` и корректность триажа).
   - **Standalone SPA и локальный Preview** (в `cec859b` и working tree пока **не обновлены**):
     - `luci-app-observatory/htdocs/observatory/app.js` — отображение статуса `truba-proxy` (`Managed`/`External`, активные секции, кнопка `restore`).
     - `preview/index.html` — добавить RPC-моки для `luci.truba_proxy` (`getStatus`, `getConfig`, `getRulesetCatalog`, и т.д.) и подгрузку новых `proxy_*_ui.js` / `truba_api.js` для локальной отладки интерфейса.
2. **Полный прогон верификации перед пушем и деплоем:**
   - C++ тесты (ASan + UBSan) и сборка:
     - `make -C luci-app-observatory/daemon test`
     - `make -C luci-app-observatory/daemon host`
     - `make -C luci-app-observatory/daemon aarch64` (если нужен статический бинарник для `install_to_router.sh`)
   - Синтаксис JS и shell/JSON:
     - `node --check` (если `node` есть) или проверка всех `.js` в `luci-app-observatory/htdocs/` и `preview/index.html`.
     - `sh -n truba-proxy/root/etc/init.d/truba_proxy install_to_router.sh uninstall_from_router.sh`
     - `python3 -m json.tool` по всем `.json` файлам.
   - **Синтаксис `.uc` (`ucode -c`)**: на хосте `ucode` не установлен — обязательно прогнать `ucode -c` внутри OpenWrt SDK контейнера или прямо на роутере по всем файлам `truba-proxy/**/*.uc` и `luci-app-observatory/**/*.uc`.
   - **Сборка пакетов:** `./build_packages.sh --dry-run` + контрольная сборка `aarch64_cortex-a53` (`./build_packages.sh --arch aarch64_cortex-a53`) — убедиться, что в `dist/packages/all/` собираются оба `all`-пакета (`luci-app-observatory` и `truba-proxy`), а в `dist/packages/aarch64_cortex-a53/` — `observatory-daemon`.
   - **Живой тест на OpenWrt-роутере:**
     - Совместная работа `observatory_qos.uc` (шейпинг клиента) + `truba_proxy.uc` (`TUN` и `TPROXY` на том же клиенте) — проверка `ct mark` `0x0fff0000` vs `0x000000ff`.
     - Тест `port_rule` (TCP/UDP, `bypass_kernel`), тест каталога `.srs`, тест загрузки `.dat` → `--geo-inspect`/`--geo-export` → `.srs`.
     - Тест `sing-box check -c`, автооткат `last_good`, срабатывание `TrubaWatchdog` и кнопка `restore`.
3. **Фиксация в Git / GitHub:**
   - После завершения и проверки Фазы 4 сделать коммит поверх `cec859b` и `git push origin main`.

---

## 6. Быстрый старт для нового агента

1. Прочитать этот файл (`HANDOFF_TRUBA_PROXY.md`) и [docs/plans/proxy_orchestrator_plan.md](docs/plans/proxy_orchestrator_plan.md).
2. Проверить текущее незакоммиченное состояние:
   ```bash
   git status -s
   git diff --stat
   ```
3. Запустить существующие C++ тесты:
   ```bash
   make -C luci-app-observatory/daemon test
   ```
4. Проверить незакоммиченный diff Фазы 4 (`git diff`) в `install_to_router.sh`, `drawer.js`, `tab_clients.js`, `tab_connections.js`, `tab_dns.js`, `topo_inspector.js`, `health_triage.uc`, `proxy.uc`, доделать `app.js` + `preview/index.html`, затем переходить к проверкам `ucode -c`, сборке пакетов и тестам на роутере.
