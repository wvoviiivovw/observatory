# Observatory Optional eBPF TC Accounting (Experimental)

> **Experimental:** `sm_tc_acct.bpf.c` is an optional, experimental component and is not built or enabled by default in OpenWrt packages. Validate on non-production hardware before enabling.

`sm_tc_acct.bpf.c` provides zero-copy kernel-space per-MAC byte/packet accounting, UDP/53 DNS stats, and TLS ClientHello SNI extraction (via `BPF_MAP_TYPE_LRU_HASH` and `bpf_skb_pull_data`) even when hardware/software flow offloading bypasses `/proc/net/nf_conntrack`.

It uses modern BTF `SEC(".maps")` map definitions with `struct __sk_buff` `tc` hooks (compatible with OpenWrt 23.05+ `kmod-sched-bpf` and libbpf-enabled `iproute2`/`tc`).

## OpenWrt Kernel Requirements

- `CONFIG_BPF=y`
- `CONFIG_BPF_SYSCALL=y`
- `CONFIG_NET_CLS_BPF=m` (`kmod-sched-bpf`)
- `CONFIG_NET_CLS_ACT=y`
- Mounted bpffs at `/sys/fs/bpf` (`mount -t bpf bpffs /sys/fs/bpf`)

## Build

Requires `clang` (on OpenWrt SDK or build host):

```sh
make
```

This produces `sm_tc_acct.bpf.o`.

## Attach & Map Pinning

Attach to your LAN bridge (e.g., `br-lan`) using `tc` (`iproute2-full` / `tc-bpf`):

```sh
mount -t bpf bpffs /sys/fs/bpf 2>/dev/null || true
mkdir -p /sys/fs/bpf/tc/globals /sys/fs/bpf/observatory

tc qdisc replace dev br-lan clsact
tc filter replace dev br-lan ingress bpf da obj sm_tc_acct.bpf.o sec classifier_ingress
tc filter replace dev br-lan egress  bpf da obj sm_tc_acct.bpf.o sec classifier_egress

# Expose pinned maps at /sys/fs/bpf/observatory/{mac_acct,dns_stats,sni_map}
ln -sf /sys/fs/bpf/tc/globals/mac_acct  /sys/fs/bpf/observatory/mac_acct
ln -sf /sys/fs/bpf/tc/globals/dns_stats /sys/fs/bpf/observatory/dns_stats
ln -sf /sys/fs/bpf/tc/globals/sni_map   /sys/fs/bpf/observatory/sni_map
```

When `/sys/fs/bpf/observatory/{mac_acct,sni_map,dns_stats}` are pinned, `observatory_d` automatically detects them via `syscall(SYS_bpf, BPF_OBJ_GET, ...)` without any external `libbpf` dependency. If absent, the daemon gracefully falls back to `ctnetlink` + `/proc/net/nf_conntrack`.
