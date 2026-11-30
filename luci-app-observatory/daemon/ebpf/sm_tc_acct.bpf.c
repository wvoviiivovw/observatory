// SPDX-License-Identifier: GPL-2.0
// Experimental tc classifier for OpenWrt 23.05+ (kmod-sched-bpf, BTF SEC(".maps")).
// Performs passive per-MAC RX/TX accounting, UDP/53 DNS accounting, and TLS ClientHello SNI capture.

#include <linux/bpf.h>
#include <linux/if_ether.h>
#include <linux/in.h>
#include <linux/ip.h>
#include <linux/ipv6.h>
#include <linux/pkt_cls.h>
#include <linux/tcp.h>
#include <linux/udp.h>

#ifndef ETH_P_8021AD
#define ETH_P_8021AD 0x88A8
#endif

#ifndef LIBBPF_PIN_BY_NAME
#define LIBBPF_PIN_BY_NAME 1
#endif

#ifndef __uint
#define __uint(name, val) int (*name)[val]
#endif
#ifndef __type
#define __type(name, val) typeof(val) *name
#endif

#define SEC(NAME) __attribute__((section(NAME), used))

static void *(*bpf_map_lookup_elem)(void *map, const void *key) = (void *)1;
static int (*bpf_map_update_elem)(void *map, const void *key, const void *value, __u64 flags) = (void *)2;
static __u64 (*bpf_ktime_get_ns)(void) = (void *)5;
static int (*bpf_skb_pull_data)(struct __sk_buff *skb, __u32 len) = (void *)39;

#if __BYTE_ORDER__ == __ORDER_LITTLE_ENDIAN__
#define bpf_htons(x) __builtin_bswap16(x)
#define bpf_ntohs(x) __builtin_bswap16(x)
#else
#define bpf_htons(x) (x)
#define bpf_ntohs(x) (x)
#endif

struct sm_mac_key {
    __u8 mac[6];
    __u8 pad[2];
};

struct sm_mac_val {
    __u64 rx_bytes;
    __u64 tx_bytes;
    __u64 rx_pkts;
    __u64 tx_pkts;
};

struct sm_flow_key {
    __u8 family;
    __u8 proto;
    __u16 src_port;
    __u16 dst_port;
    __u16 pad;
    __u8 src_ip[16];
    __u8 dst_ip[16];
};

struct sm_sni_val {
    char sni[64];
    __u64 ts_ns;
};

struct sm_dns_stat_val {
    __u64 queries;
    __u64 ext_dns53;
    __u64 rtt_ns_sum;
    __u64 rtt_count;
};

struct {
    __uint(type, BPF_MAP_TYPE_PERCPU_HASH);
    __type(key, struct sm_mac_key);
    __type(value, struct sm_mac_val);
    __uint(max_entries, 2048);
    __uint(pinning, LIBBPF_PIN_BY_NAME);
} mac_acct SEC(".maps");

struct {
    __uint(type, BPF_MAP_TYPE_PERCPU_HASH);
    __type(key, __u32);
    __type(value, struct sm_dns_stat_val);
    __uint(max_entries, 4);
    __uint(pinning, LIBBPF_PIN_BY_NAME);
} dns_stats SEC(".maps");

struct {
    __uint(type, BPF_MAP_TYPE_LRU_HASH);
    __type(key, struct sm_flow_key);
    __type(value, struct sm_sni_val);
    __uint(max_entries, 4096);
    __uint(pinning, LIBBPF_PIN_BY_NAME);
} sni_map SEC(".maps");

struct vlan_hdr_min {
    __be16 h_vlan_TCI;
    __be16 h_vlan_encapsulated_proto;
};

static __always_inline void update_mac_stats(const __u8 mac[6], __u64 bytes, int is_rx) {
    struct sm_mac_key key = {};
    __builtin_memcpy(key.mac, mac, 6);
    struct sm_mac_val *val = bpf_map_lookup_elem(&mac_acct, &key);
    if (val) {
        if (is_rx) {
            val->rx_bytes += bytes;
            val->rx_pkts += 1;
        } else {
            val->tx_bytes += bytes;
            val->tx_pkts += 1;
        }
    } else {
        struct sm_mac_val init = {};
        if (is_rx) {
            init.rx_bytes = bytes;
            init.rx_pkts = 1;
        } else {
            init.tx_bytes = bytes;
            init.tx_pkts = 1;
        }
        bpf_map_update_elem(&mac_acct, &key, &init, BPF_ANY);
    }
}

static __always_inline void parse_tls_sni(const __u8 *p, const __u8 *data_end, const struct sm_flow_key *fkey) {
    // TLS record header (5B) + Handshake header (4B) + Version (2B) + Random (32B) + SessionID len (1B)
    if (p + 44 > data_end) return;
    if (p[0] != 0x16 || p[1] != 0x03 || p[5] != 0x01) return;

    __u8 sid_len = p[43];
    const __u8 *cur = p + 44 + sid_len;
    if (cur + 2 > data_end) return;

    __u16 cs_len = ((__u16)cur[0] << 8) | cur[1];
    if (cs_len > 512) return;
    cur += 2 + cs_len;
    if (cur + 1 > data_end) return;

    __u8 comp_len = cur[0];
    cur += 1 + comp_len;
    if (cur + 2 > data_end) return;

    // Extensions length (2B)
    cur += 2;

    #pragma unroll
    for (int i = 0; i < 10; ++i) {
        if (cur + 4 > data_end) break;
        __u16 ext_type = ((__u16)cur[0] << 8) | cur[1];
        __u16 ext_len = ((__u16)cur[2] << 8) | cur[3];
        cur += 4;
        if (ext_len > 512) break;

        if (ext_type == 0x0000) {
            // server_name list: list_len (2B), name_type (1B == 0), sni_len (2B)
            if (cur + 5 > data_end) break;
            if (cur[2] != 0x00) break;
            __u16 sni_len = ((__u16)cur[3] << 8) | cur[4];
            if (sni_len == 0 || sni_len > 63) break;
            const __u8 *sni_ptr = cur + 5;
            if (sni_ptr + sni_len > data_end) break;

            struct sm_sni_val sval = {};
            sval.ts_ns = bpf_ktime_get_ns();
            #pragma unroll
            for (int k = 0; k < 63; ++k) {
                if (k >= sni_len) break;
                if (sni_ptr + k + 1 > data_end) break;
                sval.sni[k] = (char)sni_ptr[k];
            }
            bpf_map_update_elem(&sni_map, fkey, &sval, BPF_ANY);
            break;
        }
        cur += ext_len;
    }
}

static __always_inline int process_pkt(struct __sk_buff *skb, int is_ingress) {
    void *data = (void *)(long)skb->data;
    void *data_end = (void *)(long)skb->data_end;

    struct ethhdr *eth = data;
    if ((void *)(eth + 1) > data_end) return TC_ACT_OK;

    // Account per-MAC on LAN bridge: ingress from LAN = TX from h_source; egress to LAN = RX to h_dest
    if (is_ingress) {
        update_mac_stats(eth->h_source, skb->len, 0);
    } else {
        update_mac_stats(eth->h_dest, skb->len, 1);
    }

    __u16 h_proto = bpf_ntohs(eth->h_proto);
    __u8 *l3 = (__u8 *)(eth + 1);
    if (h_proto == ETH_P_8021Q || h_proto == ETH_P_8021AD) {
        struct vlan_hdr_min *vh = (struct vlan_hdr_min *)l3;
        if ((void *)(vh + 1) > data_end) return TC_ACT_OK;
        h_proto = bpf_ntohs(vh->h_vlan_encapsulated_proto);
        l3 += sizeof(*vh);
    }

    struct sm_flow_key fkey = {};
    __u8 *l4 = 0;

    if (h_proto == ETH_P_IP) {
        struct iphdr *iph = (struct iphdr *)l3;
        if ((void *)(iph + 1) > data_end) return TC_ACT_OK;
        if (iph->ihl < 5) return TC_ACT_OK;
        l4 = l3 + (iph->ihl * 4);
        if (l4 > (__u8 *)data_end) return TC_ACT_OK;
        fkey.family = 2;  // AF_INET
        fkey.proto = iph->protocol;
        __builtin_memcpy(fkey.src_ip, &iph->saddr, 4);
        __builtin_memcpy(fkey.dst_ip, &iph->daddr, 4);
    } else if (h_proto == ETH_P_IPV6) {
        struct ipv6hdr *ip6h = (struct ipv6hdr *)l3;
        if ((void *)(ip6h + 1) > data_end) return TC_ACT_OK;
        l4 = (__u8 *)(ip6h + 1);
        fkey.family = 10;  // AF_INET6
        fkey.proto = ip6h->nexthdr;
        __builtin_memcpy(fkey.src_ip, &ip6h->saddr, 16);
        __builtin_memcpy(fkey.dst_ip, &ip6h->daddr, 16);
    } else {
        return TC_ACT_OK;
    }

    if (fkey.proto == IPPROTO_UDP) {
        struct udphdr *uh = (struct udphdr *)l4;
        if ((void *)(uh + 1) > data_end) return TC_ACT_OK;
        __u16 dport = bpf_ntohs(uh->dest);
        if (dport == 53) {
            __u32 k0 = 0;
            struct sm_dns_stat_val *ds = bpf_map_lookup_elem(&dns_stats, &k0);
            if (ds) {
                ds->queries += 1;
                if (is_ingress) ds->ext_dns53 += 1;
            } else {
                struct sm_dns_stat_val init = { .queries = 1, .ext_dns53 = is_ingress ? 1 : 0 };
                bpf_map_update_elem(&dns_stats, &k0, &init, BPF_ANY);
            }
        }
    } else if (fkey.proto == IPPROTO_TCP && is_ingress) {
        struct tcphdr *th = (struct tcphdr *)l4;
        if ((void *)(th + 1) > data_end) return TC_ACT_OK;
        if (th->doff < 5) return TC_ACT_OK;
        fkey.src_port = bpf_ntohs(th->source);
        fkey.dst_port = bpf_ntohs(th->dest);
        if (fkey.dst_port == 443) {
            __u32 l4_off = (__u32)(l4 - (__u8 *)data);
            __u32 hdr_off = l4_off + ((__u32)th->doff * 4);
            if (hdr_off > 256) return TC_ACT_OK;
            __u32 want = hdr_off + 256;
            if (want > skb->len) want = skb->len;
            if (want > (__u32)((__u8 *)data_end - (__u8 *)data)) {
                if (bpf_skb_pull_data(skb, want) < 0) return TC_ACT_OK;
                data = (void *)(long)skb->data;
                data_end = (void *)(long)skb->data_end;
            }
            if ((__u8 *)data + hdr_off < (__u8 *)data_end) {
                const __u8 *payload = (__u8 *)data + hdr_off;
                parse_tls_sni(payload, (const __u8 *)data_end, &fkey);
            }
        }
    }

    return TC_ACT_OK;
}

SEC("classifier_ingress")
int sm_tc_ingress(struct __sk_buff *skb) {
    return process_pkt(skb, 1);
}

SEC("classifier_egress")
int sm_tc_egress(struct __sk_buff *skb) {
    return process_pkt(skb, 0);
}

char _license[] SEC("license") = "GPL";
