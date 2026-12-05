# OpenWrt `luci-app-observatory` (Observatory) + `truba-proxy`

Интерактивный сетевой монитор, L1→L7 диагностика, планировщик QoS и встроенный прокси-оркестратор (`sing-box` TUN + TPROXY) для **OpenWrt 24.10 / 25.12+** с гибридной архитектурой: `ucode` + `rpcd` + нативный клиентский LuCI JS + **C++20 демон `observatory_d`** (WebSocket/API на `:9095`, с автоматическим фолбэком на `rpcd`/`ubus`).

## Быстрый старт (одна команда на роутере)

Подключитесь к роутеру по SSH и выполните **одну команду** — скрипт [install.sh](install.sh) сам определит архитектуру роутера (`aarch64_cortex-a53`, `x86_64`, `mipsel_24kc` и др.), формат пакетов (`.apk` на OpenWrt 25.12+ или `.ipk` на 24.10), скачает нужные пакеты из последнего GitHub Release, проверит SHA-256, сохранит существующие конфиги (и FakeIP `cache.db`) и перезапустит сервисы:

```sh
sh -c "$(curl -fsSL https://raw.githubusercontent.com/wvoviiivovw/observatory/main/install.sh)"
```

Если на роутере нет `curl` (стоковый OpenWrt с `uclient-fetch`):

```sh
uclient-fetch -qO- https://raw.githubusercontent.com/wvoviiivovw/observatory/main/install.sh | sh
```

### Полезные флаги установщика

```sh
# Установить вместе с ядром sing-box из репозиториев OpenWrt:
uclient-fetch -qO- https://raw.githubusercontent.com/wvoviiivovw/observatory/main/install.sh | sh -s -- --with-singbox

# То же, но компактная сборка sing-box-tiny (~12 МБ экономии flash для слабых роутеров):
uclient-fetch -qO- https://raw.githubusercontent.com/wvoviiivovw/observatory/main/install.sh | sh -s -- --singbox-variant tiny

# Установить только Observatory (без прокси-оркестратора truba-proxy):
uclient-fetch -qO- https://raw.githubusercontent.com/wvoviiivovw/observatory/main/install.sh | sh -s -- --no-truba

# Чистая установка со сбросом предыдущих конфигов:
uclient-fetch -qO- https://raw.githubusercontent.com/wvoviiivovw/observatory/main/install.sh | sh -s -- --clean

# Полное удаление с роутера:
uclient-fetch -qO- https://raw.githubusercontent.com/wvoviiivovw/observatory/main/install.sh | sh -s -- --uninstall
```

После установки откройте в LuCI: **Observatory** (верхний уровень меню, слева от Status; `/cgi-bin/luci/admin/observatory`).

> **Для мейнтейнеров:** релизные `.apk`/`.ipk` для всех архитектур автоматически собираются и публикуются в GitHub Releases воркфлоу [.github/workflows/release.yml](.github/workflows/release.yml) при пуше тега `v*` (например, `git tag v2.1.0 && git push origin v2.1.0`) или ручном запуске `workflow_dispatch`.

## Вкладки и возможности

1. **Dashboard**:
   - **Двухконтурный опрос (`getFastStats` + `getSnapshot`)**: быстрый лёгкий поллинг (`/proc/net/dev`, CPU, RAM, `conntrack_count`, кольцевой буфер) для плавных графиков в реальном времени и полный снимок состояния (`getSnapshot`) для топологии, потоков, DNS, SLI и ядерной телеметрии.
   - Сводка по роутеру (`uptime`, `load`, `RAM`, `conntrack`, общая скорость RX/TX в `bit/s` (`bit/s`/`Kbit/s`/`Mbit/s`/`Gbit/s`) с исключением служебного HTTP-опроса `UI опрос`, `underlay`-инкапсуляции (`underlay_for`) и дублей локальных сокетов прокси; раздельное отображение транзита WAN, локального трафика роутера и underlay; суммарные дельты **аппаратных ошибок** `hw_err_delta_total` отдельно от системных дропов и счётчик `DoH/DoT`-клиентов).
   - **Мульти-графики сетевых интерфейсов** в реальном времени (`/proc/net/dev` + метаданные `network.interface`) с автоматическим исключением дублей **DSA conduit** (`eth0`) и моста из общей суммы трафика, возможностью добавлять несколько графиков (`+ Добавить график`), настраивать серии (`RX+TX` / `RX` / `TX` / `Сумма`), стиль (`Область` / `Линия` / `Ступеньки`), окно (`30/60/120`), масштаб оси Y и переключение раскладки (`1 в ряд` / `2 в ряд`), плюс синхронизированный hover-курсор (scrubbing) по всем графикам.
   - **Здоровье аплинков, VPN-пиров и SLI (`uplink_health`)**:
     - Скользящее окно **SLI** (`sli_samples`, `sli_loss_pct`, `sli_p50_ms`, `sli_p95_ms`, `sli_jitter_ms`) по пингам аплинков.
     - Для **WAN**: учитывается состояние L2-соседа шлюза (`ip neigh`: `REACHABLE`/`STALE`/`FAILED`), ICMP-пинг **за** шлюз (`1.1.1.1`/`8.8.8.8`) и статус **`ICMP filtered`**, если провайдер/шлюз фильтрует ICMP при активном трафике и живом ARP/NDP (без ложного красного `Offline`).
     - Для **WireGuard / AmneziaWG аплинков**: основной критерий здоровья — возраст **`Handshake`** (`≤ 180с` OK, `181–300с` предупреждение, `> 300с` Down), а при неудачном ICMP-пинге через туннель выводится `RTT: n/a` без ложного падения статуса; также отображается underlay-маршрут (`via eth1`).
     - Для **VPN-серверов** (`wg_role: server`, например `wg1` с `ListenPort` и узкими `/32`-пирами): исключается фиктивный пинг `1.1.1.1`, выводится статус `VPN Сервер` с активными пирами и возрастом handshake.
   - **L1 → L7 Outage Triage & Kernel Health (`runOutageTriage`, `getIncidents`, `kernel_net`)**:
     - Послойная диагностика по кнопке: **L1 Физика** (carrier/speed), **L2 Шлюз** (ARP + ping), **L3 Маршрут** (IPv4/IPv6 default + 3 первых хопа), **WAN Выход** (прямой выход 1.1.1.1), **MTU / DF** (проверка PMTUD blackhole 1472B/1280B), **DNS** (local/upstream задержка), **Proxy / VPN** (Clash API / активный узел / WG-туннель) и итоговый вердикт.
     - Телеметрия сетевого стека ядра (`/proc/net/snmp`, `/proc/net/netstat`, `file-nr`, `tc -s qdisc`): TCP ретрансмиты (`retrans_pct`), таймауты, `SYN-retx`, `ListenDrops`, `InErrs`, заполнение `nf_conntrack`, файловые дескрипторы и **SQM / Qdisc** (`cake`, `fq_codel`, `htb`, `hfsc`, `tbf` — `dropped_delta`, `overlimits_delta`, `backlog_bytes`).
     - **Лента инцидентов** (`getIncidents`): смены состояний аплинков/Clash/conntrack/TCP и отфильтрованные сетевые события `logread`.
   - Отдельная **компактная таблица интерфейсов** со статусами (`up`, `down`, `lowerlayerdown`), скоростью линка строго с физического порта (`1G`/`2.5G`), **нормализованными направлениями `↓ / ↑`**, скрытием **DSA conduit (`eth0`)** по умолчанию (переключатель **`DSA / CPU`**), **разделением аппаратных ошибок** и безвредных дропов, а также телеметрией Wi-Fi радиомодулей (`2.4 ГГц ch9 HE20`, `5 ГГц ch48 HE160`, загруженность эфира `channel_busy_pct` и шум `noise_dbm` из `iw survey dump`).
   - Топ активных клиентов и сервисов/протоколов с **разбивкой трафика каждого клиента по аплинкам** (WAN и VPN в `%` и `бит/с`), Wi-Fi метриками (`signal`, `rx_rate`/`tx_rate`, `retry_pct`, `tx_retries`, `tx_failed`), бейджем корреляции **`WG → wg1`**, **`VPN peer`**, **`DoH/DoT`** и кнопкой быстрого перехода к лимиту скорости.
   - **История трафика (`1ч | 24ч | 7д | 30д`)** через RPC `getHistory`: интерактивная столбчатая диаграмма RX/TX и топы клиентов, аплинков и доменов за период с кольцевым буфером и периодическим атомарным сохранением на диск.
2. **Топология и потоки**:
   - **Карта сети L2/L3 (шасси роутера в стиле Auvik / NetBox)**:
     - **Шасси роутера с динамической высотой**: верхние порты (`eth1`, `awg0`, `warp`), внутри `eth0 CPU (DSA)`, встроенный L3 SVI `br-lan` (`VLAN filtering`, `fdb_tool`), `wg1 Server` и плашка прокси (`sing-box` / `mihomo` / `podkop` / `homeproxy`).
     - **Прямые физические и overlay-связи**: `ISP GW` к WAN-порту, удалённые VPN endpoint-ы с ортогональной маршрутизацией проводов (без наложения линий и узлов) и пунктирной overlay-связью `via eth1`.
     - **Домен широковещания `br-lan`, проверка подсети и FDB-привязка**: члены моста и Wi-Fi AP (с `channel_busy_pct` и `noise_dbm`), строгая атрибуция Wi-Fi клиентов через `iwinfo`/`nl80211` (с различием `2.4 ГГц` и `5 ГГц`) и фильтр невалидных фантомных IP.
     - **Семантика цветов, Wi-Fi ёмкость и авто-вписывание**: цвет линии отражает утилизацию, `down` — серым пунктиром, `ICMP filtered` и `⚠ HW Err` — бейджами; автоматический `fit-to-content` и кнопка **`«Вписать»`**.
   - **Инспектор узла** (раздельный показ `WAN-транзита`, `локального трафика роутера` и `underlay`, детали прокси/Clash API/FakeIP) и быстрый переход **«Ограничить скорость»**.
   - **Удобный просмотр на ПК и мобильных**: полноэкранный режим, масштабирование (`− / 100% / +` и **`«Вписать»`**), перетаскивание узлов, **pinch-to-zoom** двумя пальцами.
   - **Потоки трафика и 4-колоночный Sankey** (`КЛИЕНТ → АПЛИНК → СЕРВИС → НАЗНАЧЕНИЕ`).
3. **Connections (`SS` + Conntrack)**:
   - Транзитные NAT-потоки (`/proc/net/nf_conntrack` через `nf_conntrack_acct=1`, обогащённые метаданными **Clash API**) и локальные сокеты роутера IPv4/IPv6; мгновенный разрыв соединения (`Kill`).
4. **Proxy / Тунелирование**:
   - Управление движком **Clash / Mihomo / Sing-box** напрямую через Clash API (`getProxyData`, `setProxyMode`, `selectProxyNode`, `testProxyDelay`, `closeProxyConn`, `getProxyRules`, `testProxyDomain`, `getProxyProviders`, `updateProxyProvider`, `getProxyLogs`) + **real-time поток `/traffic` 1 Гц** через WebSocket.
5. **DNS Монитор**:
   - Парсинг и корреляция логов `dnsmasq` (`log-queries=extra`) с точным временем до миллисекунд и резервной меткой из потока `syslog` / состояния кэша, KPI-карточки, график запросов по времени и RTT, топ-листы и фильтры.
6. **Ограничения и расписание (`tc` HTB + `fq_codel`/`cake` и `nftables` + `cron`)**:
   - Ограничение Download/Upload и блокировки (`block_internet`, `block_ports`, `block_domains`, `block_doh`), расписание по дням недели и часам через `/etc/crontabs/root`, кнопка быстрого перехода к установке недостающих модулей `tc`/`htb` в Настройках.
7. **Настройки, темы и менеджер компонентов**:
   - Темы оформления (**Классическая светлая**, **Тёмная**, **Midnight OLED**), настройка `dnsmasq` DNS-логов, `nf_conntrack_acct`, интервала опроса `poll_ms`, пути истории `history_path`, Clash API, алертов (`UI` / `Syslog` / `Webhook`) и **Менеджер компонентов роутера (`apk`/`opkg`)** для установки недостающих зависимостей (`tc`, `kmod-sched-core`, `ip-bridge`, `conntrack` и др.) прямо из UI.

## Установка и удаление через пакеты `.apk` / `.ipk`

Проект разделён на три независимых пакета без конфликта файлов:

1. **`luci-app-observatory`** ([luci-app-observatory/Makefile](luci-app-observatory/Makefile), `LUCI_PKGARCH:=all`): фронтенд LuCI, `ucode`, `rpcd`, QoS (`tc`/`nftables`), ACL и базовый `/etc/config/observatory` (`conffiles`).
2. **`observatory-daemon`** ([observatory-daemon/Makefile](observatory-daemon/Makefile)): нативный C++20 демон `/usr/sbin/observatory_d`, init-скрипт `/etc/init.d/observatory_d`, CGI-мост `/www/cgi-bin/observatory_api` и Protobuf geo-декодер.
3. **`truba-proxy`** ([truba-proxy/Makefile](truba-proxy/Makefile), `PKGARCH:=all`): опциональный прокси-оркестратор (управление sing-box, TUN/TPROXY, Split-DNS, портовые правила, каталог ruleset-ов).

### OpenWrt 25.12+ (`.apk`)

```sh
# Узнать архитектуру роутера (например aarch64_cortex-a53 или x86_64):
apk --print-arch

# Установить пакеты на роутере (с опциональным truba-proxy):
apk add --allow-untrusted /tmp/luci-app-observatory-*.apk /tmp/observatory-daemon-*.apk /tmp/truba-proxy-*.apk

# Полностью удалить через менеджер пакетов (с автоматической очисткой правил/cron/dnsmasq):
apk del luci-app-observatory observatory-daemon truba-proxy
```

### OpenWrt 24.10 (`.ipk`)

```sh
opkg update
opkg install /tmp/luci-app-observatory_*.ipk /tmp/observatory-daemon_*.ipk /tmp/truba-proxy_*.ipk

# Удаление:
opkg remove luci-app-observatory observatory-daemon truba-proxy
```

## Прокси-оркестратор `truba-proxy` (TUN + TPROXY)

Пакет **`truba-proxy`** интегрирует в Observatory управление роутерным проксированием уровня Forkozz:
- **Перехват трафика**: одновременная поддержка **TUN (`singtun0`)** и **TPROXY (`:10805`)** с чистой изоляцией в таблице `inet truba_proxy` (битовая маска `0x000000ff`, не пересекается с QoS маской `0x0fff0000`);
- **Трафик самого роутера (`OUTPUT`)**: настраиваемый режим (`По секциям` / `Direct с защитой FakeIP` / `Через выбранный Outbound`) с анти-петлевой меткой `default_mark = 0x04` — `github.com`, `apk` и обновления списков стабильно работают с самого роутера;
- **Поддерживаемые движки**: семейство `sing-box` 1.11–1.14+ (`sing-box-extended` full, `extended-lite` ELF/UPX, `sing-box-lx` full/UPX, `podkop-engine` slim/full, стоковые `sing-box` и `sing-box-tiny`), выбор под flash/RAM роутера, SHA256-проверка загрузок, gzip-backup с откатом и кэш версии для UPX, автоматический фолбэк `tun_stack` без `with_gvisor` и проверка `/dev/net/tun`;
- **Расширенный Split-DNS (`sing-box`)**: `DoH`, `DoH3 (HTTP/3)`, `DoT`, `DoQ`, `TCP`, `UDP`, резервный сервер, FakeIP IPv4/IPv6 с корректным `query_type: ["A", "AAAA"]`, кэш/LRU, `reverse_mapping`, EDNS0 Client Subnet, блокировка `HTTPS/SVCB` RR, статические `Hosts` и автофильтр IP-списков из `dns.rules`;
- **Политики клиентов по Outbound'ам**: выбор маршрутизации для конкретного устройства в парадигме `По секциям → любой Outbound → Direct → Блок`;
- **Журнал операций панели и live-прогресс**: вкладка **«Логи»** с пошаговым журналом компиляции, валидации (`sing-box check`, `nft`, `dnsmasq`), рестартов и очищенными логами ядра `sing-box`;
- **Low-RAM профиль (64–128 МБ RAM)**: автоматически активируется при `MemTotal <= 128 МБ` (или настраивается в UI), переключает на эффективный TPROXY без userspace gVisor стека, ограничивает память (`GOGC=20`, `GOMEMLIMIT=32MiB`), отключает тяжёлые буферы;
- **Port-Based Routing и `bypass_kernel`**: глобальные и секционные правила портов и диапазонов (например UDP `50000-50100` для Discord Voice), плюс аппаратный `bypass_kernel` в `nftables` для торрентов и прямого трафика в обход userspace прокси;
- **Каталог готовых правил (Community Rule-Sets, `.srs`)**: встроенный каталог наборов правил (включая Tachyon и базовые РФ-пресеты) с предпросмотром доменов;
- **Кастомные `geoip.dat` и `geosite.dat`**: zero-dependency Protobuf декодер в `observatory_d` (`--geo-inspect`, `--geo-export`) извлекает только нужные теги в компактный `.srs` через `sing-box rule-set compile` — flash и RAM роутера защищены от 15+ МБ баз;
- **Защита NAND Flash и отказоустойчивость**: все сгенерированные файлы (`config.json`, `truba_proxy.nft`, DNS drop-in) пишутся в `tmpfs` (`/tmp/truba_proxy/`); pre-flight валидация перед перезапуском; автоматический откат `last_good`;
- **Кнопка экстренного сброса (Panic Button)**: `/usr/libexec/truba_proxy.uc restore` моментально сносит таблицу `inet truba_proxy`, чистит `ip rule 100..119`, восстанавливает стандартный DNS и останавливает ядро (< 2 сек).

## Сборка `.apk` для всех популярных платформ через Docker / Podman

В репозитории есть готовый мультиплатформенный сборщик [build_packages.sh](build_packages.sh) на базе официальных контейнеров `openwrt/sdk`.

Поддерживаются 8 популярных архитектур:
- `aarch64_cortex-a53` (`mediatek-filogic` — Flint 2, Xiaomi AX3000T/AX6000, Cudy WR3000, NanoPi R2S/R4S)
- `aarch64_cortex-a72` (`bcm27xx-bcm2711` — Raspberry Pi 4/5, NanoPi R5S/R6S)
- `aarch64_generic` (`armsr-armv8` — Generic ARM64 / VM)
- `x86_64` (`x86-64` — Intel N100/J4125, Proxmox/KVM)
- `mipsel_24kc` (`ramips-mt7621` — MT7621 роутеры)
- `arm_cortex-a7_neon-vfpv4` (`ipq40xx-generic` — Qualcomm IPQ40xx)
- `arm_cortex-a9_vfpv3-d16` (`mvebu-cortexa9` — Linksys WRT1900/3200)
- `mips_24kc` (`ath79-generic` — Qualcomm Atheros ath79)

```bash
# Показать список всех поддерживаемых архитектур:
./build_packages.sh --list

# Собрать .apk под OpenWrt 25.12 для всех платформ (результат в ./dist/packages/):
./build_packages.sh

# Собрать только под конкретные архитектуры:
./build_packages.sh --arch aarch64_cortex-a53,x86_64

# Собрать для ветки snapshot (main) или OpenWrt 24.10 (.ipk):
./build_packages.sh --tag main --arch aarch64_cortex-a53
./build_packages.sh --tag openwrt-24.10 --arch aarch64_cortex-a53
```

Также доступен dev-образ [packaging/docker/Dockerfile.dev](packaging/docker/Dockerfile.dev) для локальных тестов C++20 (ASan+UBSan) и кросс-сборки `aarch64`.

## Быстрая установка и удаление по SSH (без сборки `.apk`)

### Установка / обновление на `aarch64` роутер

```bash
chmod +x install_to_router.sh
./install_to_router.sh root@192.168.1.1
```

Скрипт собирает статический `aarch64` бинарник (`make -C luci-app-observatory/daemon aarch64`), проверяет контрольные суммы `md5sum`, автоматически мигрирует конфиг со старого `super_monitor` (если присутствовал), проверяет `ucode -c`, включает `nf_conntrack_acct=1`, запускает `observatory_d` и проверяет `ubus call luci.observatory`.

### Полное удаление с роутера

```bash
./uninstall_from_router.sh root@192.168.1.1
# С удалением логов DNS из UCI и остатков старого super_monitor:
./uninstall_from_router.sh root@192.168.1.1 --disable-dns-log --purge-legacy -y
```

### Настройки демона в UCI (`/etc/config/observatory`, секция `settings`)

| Опция | По умолчанию | Описание |
| --- | --- | --- |
| `daemon_enabled` | `1` | Включить (`1`) или отключить (`0`) запуск `observatory_d` через `procd`. |
| `daemon_port` | `9095` | TCP-порт HTTP/WebSocket сервера демона (`1..65535`). |
| `daemon_bind` | `0.0.0.0` | Адрес прослушивания (`0.0.0.0` или `::`; для `/cgi-bin/observatory_api` нужен wildcard). |
| `daemon_auth` | `1` | Проверка авторизации LuCI (`1` — включена, `0` — `--no-auth`). |

### Диагностика (`observatory_d` и `luci.observatory`)

```sh
/etc/init.d/observatory_d status
logread -e observatory_d | tail -n 30
uclient-fetch -qO- http://127.0.0.1:9095/api/health
uclient-fetch -qO- 'http://127.0.0.1/cgi-bin/observatory_api?ep=health'
ubus -v list luci.observatory
```

Откройте после установки в LuCI: **Observatory** (верхний уровень меню, слева от Status; `/cgi-bin/luci/admin/observatory`). Порт `:9095` используется только как API/WebSocket бэкенд `observatory_d` для LuCI (`/api/*`, `/ws`).

## Локальный предпросмотр интерфейса (без роутера)

```bash
python3 -m http.server 8765
```

Откройте `http://localhost:8765/preview/index.html` — страница загружает `overview.js` с локальным RPC-shim, имитирующим методы `luci.observatory`.
