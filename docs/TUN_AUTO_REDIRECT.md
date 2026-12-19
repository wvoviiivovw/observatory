# TUN Auto Redirect (`intercept_mode = 'tun_auto'`)

Документация архитектуры, совместимости, границ ответственности и методики тестирования третьего режима перехвата трафика в **Observatory** (`truba-proxy` + `luci-app-observatory`).

## 1. Три независимых режима перехвата

| Режим | Значение UCI | По умолчанию | Кто управляет перехватом | Таблицы nftables | Таблица / rule |
|---|---|---:|---|---|---|
| **TPROXY** | `tproxy` | Да (обратная совместимость сохранена) | Observatory | `inet truba_proxy` | `105`, `fwmark 0x1/0xff` |
| **TUN Manual** | `tun` | Нет | Observatory (`auto_route: false`) | `inet truba_proxy` | `106`, `fwmark 0x2/0xff` |
| **TUN Auto Redirect** | `tun_auto` | Нет | `sing-box` (`auto_route: true`, `auto_redirect: true`) | `inet sing-box` (перехват) + минимальная `inet truba_proxy` (DNS/DoH/Sched) | `107` (`tun_auto_table_index`), `rule 9000` (`tun_auto_rule_index`) |

После обновления существующие конфигурации **не переключаются** на `tun_auto` автоматически.

## 2. Границы ответственности (Observatory vs `sing-box`)

| Ресурс | `tproxy` / `tun` | `tun_auto` |
|---|---|---|
| `table inet sing-box` | не используется | **sing-box** (создаёт/обновляет/удаляет) |
| `/etc/nftables.d/0-sing-box-auto-redirect.nft` | не используется | **sing-box** (пишет + `fw4 reload`); Observatory удаляет только при наличии маркера `/tmp/truba_proxy/tun_auto_owned.json` после сбоя/`SIGKILL` или `prerm` |
| `table inet truba_proxy` | полный перехват, обходы, счётчики Fast Path | **Observatory** (минимум: `dns_hijack`, `doh_block`, опционально `sched_block` в selective) |
| `ip route` / `ip rule` | Observatory (таблицы `105`/`106`, `pref 200`) | **sing-box** (таблица `107`, `rule 9000..9002`, fallback `32768`, loopback `pref 1`); Observatory очищает только при аварийном восстановлении, если есть маркер владения |
| `fw4` `truba_proxy_offload` | Observatory (маска `0x000000ff`) | **Observatory** (маска `input_mark = 0x10`, чтобы прямой UDP/ICMP с меткой `output_mark = 0x40` сохранял право на Flow Offloading!) |
| `fw4` `truba_proxy_tun` | Observatory (только для `tun`) | **не создаётся** (исключает двойной перехват) |
| `route.default_mark` | `0x04` (антипетля) | **опускается** (жёсткий конфликт с `tun.auto_redirect` в `sing-box`) |
| `dnsmasq` `nftset=/.../` | да (в Real-IP) | **отключено** (не поддерживается без перехвата в `truba_proxy`) |
| Глобальные `sysctl`, IRQ, RPS, XPS | не меняются | **Observatory не меняет** (см. примечание ниже про внутренний `enableForwarding()` в `sing-tun`) |

## 3. Матрица меток `fwmark` / `ct mark`

- `observatory_qos`: биты `16..27` (`0x0fff0000`) — **неприкосновенно**.
- `truba-proxy`: биты `0..7` (`0x000000ff`):
  - `tproxy`: `0x01`
  - `tun` (manual): `0x02`
  - anti-loop (`default_mark` вне `tun_auto`): `0x04`
  - `tun_auto` `input_mark`: `0x10`
  - `tun_auto` `output_mark`: `0x40`
  - `tun_auto` `reset_mark` (`1.13+`): `0x80`

Выбранные однобитные метки `0x10`, `0x40`, `0x80` также не пересекаются с дефолтным `0x2025` старых версий `sing-tun` (биты `0, 2, 5, 13`), поэтому даже на `sing-box 1.10–1.12` маска `autoRedirectOutputMarkMask` вычисляется корректно как `0x40`.

> **Подтверждено вживую на OpenWrt 25.12.6 (`sing-box-extended 1.14.6-extended-2.7.4`, Linux `6.12.112`)**: в `prerouting_udp_icmp` прямой трафик получает `meta mark & 0xffffff6f | 0x00000040` и `ct mark & 0xffffff6f | 0x00000040` (биты QoS `0x0fff0000` сохраняются полностью). Для проксируемых пакетов `sing-tun` применяет `meta mark & 0x00000010 | 0x00000010` (особенность upstream `sing-tun`, очищающая прочие биты `meta mark` только для перехватываемых потоков).

## 4. Схемы прохождения пакетов

### A. TPROXY (`tproxy`)
```text
LAN клиент ──▶ PREROUTING (inet fw4: offload bypass 0x000000ff)
           ──▶ PREROUTING (inet truba_proxy, mangle)
               ├─ прямой трафик (Fast Path) ──▶ ACCEPT ──▶ FORWARD ──▶ WAN (SW/HW Offload возможен)
               └─ проксируемый трафик ──▶ fwmark 0x1/0xff ──▶ ip rule (table 105, local)
                                      ──▶ tproxy :10805 ──▶ sing-box (userspace)
                                      ──▶ OUTPUT (mark 0x04 anti-loop) ──▶ WAN
```

### B. TUN Manual (`tun`)
```text
LAN клиент ──▶ PREROUTING (inet truba_proxy, mangle)
               ├─ прямой трафик (Fast Path) ──▶ ACCEPT ──▶ FORWARD ──▶ WAN (SW/HW Offload возможен)
               └─ проксируемый трафик ──▶ fwmark 0x2/0xff ──▶ ip rule (table 106, default dev singtun0)
                                      ──▶ singtun0 ──▶ sing-box (userspace)
                                      ──▶ OUTPUT (mark 0x04 anti-loop) ──▶ WAN
```

### C. TUN Auto Redirect (`tun_auto`)
```text
LAN клиент ──▶ PREROUTING (inet truba_proxy: только DNS Hijack :5300 / sched_block)
           ──▶ PREROUTING (inet sing-box, создан sing-box через /etc/nftables.d/0-sing-box-auto-redirect.nft)
               ├─ не входит в route_address / route_address_set (или входит в route_exclude_address)
               │     └─ TCP: без метки 0x10 ──▶ FORWARD ──▶ WAN (SW/HW Offload возможен)
               │     └─ UDP/ICMP: ct mark |= output_mark (0x40), без input_mark (0x10)
               │           ──▶ inet fw4 offload bypass проверяет только (mark & 0x10) == 0x10
               │           ──▶ FORWARD ──▶ WAN (SW/HW Offload сохраняется!)
               └─ совпадает с route_address / route_address_set (FakeIP + прокси-подсети)
                     ├─ TCP ──▶ redirect на локальный порт sing-box (без лишнего входа в TUN)
                     └─ UDP/ICMP ──▶ input_mark 0x10 ──▶ table 107 ──▶ singtun0 ──▶ sing-box
           ──▶ исходящий сокет sing-box (сопоставляется по output_mark 0x40, без рекурсии) ──▶ WAN
```

## 5. Матрица параметров `sing-box` по версиям

Основано на исходном коде `SagerNet/sing-box` (`option/tun.go`) и `SagerNet/sing-tun`:

| Параметр | `1.10–1.11` | `1.12` | `1.13` | `1.14` | Использование в Observatory |
|---|:-:|:-:|:-:|:-:|---|
| `auto_route`, `auto_redirect` | да | да | да | да | всегда `true` |
| `stack` | да | да | да | да | `tun_auto_stack` (по умолчанию `system`) |
| `strict_route`, `mtu` | да | да | да | да | из настроек |
| `address` | `inet4/inet6_address` | `address` | `address` | `address` | авто по версии |
| `auto_redirect_input_mark`, `auto_redirect_output_mark` | да | да | да | да | `0x10`, `0x40` |
| `iproute2_table_index`, `iproute2_rule_index` | да | да | да | да | `107`, `9000` |
| `route_address` / `route_address_set` | да | да | да | да | **строго по отдельности** (см. ниже) |
| `auto_redirect_reset_mark` | нет | нет | да | да | `0x80` (только `1.13+`) |
| `auto_redirect_iproute2_fallback_rule_index` | нет | нет | да | да | `32768` (только `1.13+`) |
| `exclude_mptcp` | нет | нет | да | да | по переключателю (`1.13+`) |
| `dns_mode: "disabled"` | нет | нет | нет | да | предотвращает двойной DNS-перехват (`1.14+`) |
| `exclude_mac_address` | нет | нет | нет | да | для исключения клиентов по MAC (`1.14+`) |
| `endpoint_independent_nat` | для `gvisor` | для `gvisor` | для `gvisor` | deprecated | опускается на `1.14+` и non-`gvisor` |
| `auto_detect_interface` | в `route` | в `route` | в `route` | в `route` | ставится в `route`, **не** в `tun` |

## 6. Ключевые архитектурные ограничения и несовместимости

1. **Пересечение `route_address` ∩ `route_address_set` в `sing-tun`**: в `redirect_nftables_rules.go` оба правила генерируются последовательно как инвертированные `return`, что даёт пересечение вместо объединения. Observatory обходит это:
   - при `<= 64` CIDR — передаётся только `route_address`;
   - при `> 64` CIDR — все CIDR (FakeIP + подсети секций + IP из rule-set) объединяются в один локальный rule-set `rs_tun_auto_include` (`route_address_set`), а `route_address` опускается.
2. **Блокирующие проверки до применения** (скрытая подмена `selective` → `full` запрещена):
   - `low_ram_forced_tproxy`: профиль Low-RAM активен.
   - `realip_selective_nftset_unsupported`: `selective` + `dns_mode=realip`.
   - `unscoped_catchall_section`: глобальная прокси-секция без фильтра в `selective`.
   - `full_proxy_clients_in_selective`, `port_rules_in_selective`, `router_proxy_in_selective`.
   - `bypass_kernel_ports_unsupported`: ядро без возможности исключить порты из `prerouting` NAT.
   - `direct_client_ip_unsupported` и `direct_client_mac_requires_1_14` (для `sing-box < 1.14`).
   - `outbound_routing_mark_conflict`, `auto_redirect_marks_qos_conflict`, коллизии `table_index`/`rule_index`, `route_exclude_hides_fakeip`.
3. **Внутренний `enableForwarding()` в `sing-tun`**: сам `sing-box` при старте `auto_route` выставляет `ip_forward=1`, `rp_filter=0` и `ipv6.conf.all.forwarding=1` (`accept_ra=2`). Observatory со своей стороны **не** меняет глобальные `sysctl` (в т.ч. пропускает `tcp_fastopen` в `tun_auto`).
4. **Счётчики Fast Path**: в `tun_auto` прямой трафик обходит `table inet truba_proxy`, поэтому виджет Dashboard показывает режим `TUN Auto · sing-box`, а детальные таблицы/правила/счётчики доступны в `Proxy → Диагностика`.
5. **Отсутствие `nfqueue`**: если в ядре нет `nft_queue` + `nfnetlink_queue`, `sing-tun` отключает `pre-match`, и `prerouting` NAT перестаёт учитывать `output_mark`.

## 7. Надёжный конвейер применения и очистки

1. `detect_tun_auto_capabilities()` (проверка ядра, `/dev/net/tun`, `nft`, `inet nat`, `fw4`, модулей, Low-RAM, версии `sing-box`, коллизий `iproute2` и `fwmark`).
2. `check_tun_auto_compatibility()` (блокирующие ошибки и предупреждения).
3. Генерация `config.json` (+ локального `rs_tun_auto_include.srs` при `> 64` CIDR) и минимального `truba_proxy.nft`.
4. Валидация: `/dev/net/tun`, `sing-box check -c`, `nft -c -f` + non-destructive проба `inet nat prerouting`, `dnsmasq --test`.
5. Применение, запись маркера владения `/tmp/truba_proxy/tun_auto_owned.json`.
6. Проверка работоспособности (живой `tun_iface`, `table inet sing-box`, `ip rule`, `ip route show table`, Clash API).
7. Автоматический откат к `last_good` при любой ошибке.
8. Очистка при остановке, переключении режима, восстановлении после `SIGKILL` и удалении пакета (`prerm` трогает `inet sing-box` и `0-sing-box-auto-redirect.nft` **только** при наличии маркера владения).

## 8. Запуск сравнительного бенчмарка на реальном OpenWrt

```sh
sh /path/to/scripts/bench_intercept_modes.sh \
  --iperf-proxy <HOST_VIA_PROXY> \
  --iperf-direct <HOST_DIRECT> \
  --ping-target 1.1.1.1 \
  --pmtu-target 1.1.1.1 \
  --duration 15 \
  --udp-bw 100M \
  --with-chaos
```

Результаты сохраняются в CSV и Markdown (`/tmp/bench_observatory_<ts>/summary.md` и `results.csv`). Скрипт не изменяет `sysctl`, IRQ/RPS/XPS и не подменяет отсутствующие измерения расчётными значениями.

## 9. Рекомендации по дальнейшей оптимизации

- Провести серию замеров на целевых классах SoC OpenWrt (MIPS, ARMv7, ARM64) с включённым SW и HW Flow Offloading для сравнения CPU softirq и throughput `tproxy` vs `tun_auto`.
- На устройствах с `sing-box 1.14+` и поддержкой `nfqueue` (`kmod-nft-queue`) дополнительно оценить `pre-match` и сценарии исключений по MAC (`exclude_mac_address`).
- Для устройств с `sing-box 1.15+` подготовить поддержку `multi_queue` на многоядерных SoC после стабилизации upstream-релиза.
- При необходимости мониторинга трафика `tun_auto` на главном дашборде добавить опциональное чтение именованных счётчиков/статистики из `table inet sing-box` и `/sys/class/net/<tun_iface>/statistics/*`.
