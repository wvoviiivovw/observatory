#include "../src/alerts.hpp"
#include "../src/collector.hpp"
#include "../src/common.hpp"
#include "../src/conntrack.hpp"
#include "../src/ctnetlink.hpp"
#include "../src/data_plane.hpp"
#include "../src/dns_log.hpp"
#include "../src/ebpf_reader.hpp"
#include "../src/history_store.hpp"
#include "../src/http_ws.hpp"
#include "../src/proc_net.hpp"
#include "../src/proxy_api.hpp"
#include "../src/proxy_geo.hpp"
#include "../src/ubus_client.hpp"

#include <arpa/inet.h>
#include <endian.h>
#include <linux/netfilter/nfnetlink.h>
#include <linux/netfilter/nfnetlink_conntrack.h>
#include <linux/netlink.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>

#include <atomic>
#include <cassert>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <cstdint>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

namespace {

std::string http_exchange_close(uint16_t port, std::string_view req) {
    sm::UniqueFd fd(::socket(AF_INET, SOCK_STREAM, 0));
    assert(static_cast<bool>(fd));
    sockaddr_in sa{};
    sa.sin_family = AF_INET;
    sa.sin_port = htons(port);
    ::inet_pton(AF_INET, "127.0.0.1", &sa.sin_addr);
    assert(::connect(fd.get(), reinterpret_cast<sockaddr*>(&sa), sizeof(sa)) == 0);
    size_t sent = 0;
    while (sent < req.size()) {
        ssize_t n = ::send(fd.get(), req.data() + sent, req.size() - sent, 0);
        assert(n > 0);
        sent += static_cast<size_t>(n);
    }
    std::string resp;
    char buf[4096];
    for (;;) {
        struct pollfd pfd{fd.get(), POLLIN, 0};
        int pr = ::poll(&pfd, 1, 3000);
        assert(pr > 0);
        ssize_t n = ::recv(fd.get(), buf, sizeof(buf), 0);
        if (n <= 0) break;
        resp.append(buf, static_cast<size_t>(n));
    }
    return resp;
}

void ws_send_masked_text(int fd, std::string_view payload) {
    std::string frame;
    frame.reserve(payload.size() + 14);
    frame.push_back(static_cast<char>(0x81));  // FIN + text
    size_t n = payload.size();
    if (n <= 125) {
        frame.push_back(static_cast<char>(0x80u | n));
    } else {
        frame.push_back(static_cast<char>(0x80u | 126u));
        frame.push_back(static_cast<char>((n >> 8) & 0xFF));
        frame.push_back(static_cast<char>(n & 0xFF));
    }
    const uint8_t mask[4] = {0x12, 0x34, 0x56, 0x78};
    frame.append(reinterpret_cast<const char*>(mask), 4);
    for (size_t i = 0; i < n; ++i) {
        frame.push_back(static_cast<char>(static_cast<uint8_t>(payload[i]) ^ mask[i % 4]));
    }
    size_t sent = 0;
    while (sent < frame.size()) {
        ssize_t w = ::send(fd, frame.data() + sent, frame.size() - sent, 0);
        assert(w > 0);
        sent += static_cast<size_t>(w);
    }
}

bool ws_read_next_text_frame(int fd, std::string& rx_buf, std::string& payload_out, int timeout_ms) {
    int64_t deadline = sm::now_steady_ms() + timeout_ms;
    while (true) {
        if (rx_buf.size() >= 2) {
            uint8_t b0 = static_cast<uint8_t>(rx_buf[0]);
            uint8_t b1 = static_cast<uint8_t>(rx_buf[1]);
            uint8_t opcode = b0 & 0x0Fu;
            uint64_t plen = b1 & 0x7Fu;
            size_t hdr = 2;
            if (plen == 126) {
                if (rx_buf.size() >= 4) {
                    plen = (static_cast<uint64_t>(static_cast<uint8_t>(rx_buf[2])) << 8) |
                           static_cast<uint64_t>(static_cast<uint8_t>(rx_buf[3]));
                    hdr = 4;
                } else {
                    hdr = SIZE_MAX;
                }
            } else if (plen == 127) {
                if (rx_buf.size() >= 10) {
                    plen = 0;
                    for (int i = 0; i < 8; ++i) {
                        plen = (plen << 8) | static_cast<uint8_t>(rx_buf[2 + i]);
                    }
                    hdr = 10;
                } else {
                    hdr = SIZE_MAX;
                }
            }
            if (hdr != SIZE_MAX && rx_buf.size() >= hdr + plen) {
                payload_out = rx_buf.substr(hdr, static_cast<size_t>(plen));
                rx_buf.erase(0, hdr + static_cast<size_t>(plen));
                if (opcode == 0x1 || opcode == 0x0) {
                    return true;
                }
                if (opcode == 0x8) {
                    return false;
                }
                continue;
            }
        }
        int rem = static_cast<int>(deadline - sm::now_steady_ms());
        if (rem <= 0) return false;
        struct pollfd pfd{fd, POLLIN, 0};
        int pr = ::poll(&pfd, 1, rem);
        if (pr <= 0) return false;
        char tmp[16384];
        ssize_t r = ::recv(fd, tmp, sizeof(tmp), 0);
        if (r <= 0) return false;
        rx_buf.append(tmp, static_cast<size_t>(r));
    }
}

class MockUbusPathGuard {
public:
    explicit MockUbusPathGuard(const std::string& allowed_sid, const std::string& readonly_sid = "") {
        const char* old_p = ::getenv("PATH");
        orig_path_ = old_p ? old_p : "";
        dir_ = "/tmp/sm_mock_ubus_" + std::to_string(::getpid());
        ::mkdir(dir_.c_str(), 0755);
        bin_ = dir_ + "/ubus";
        FILE* f = std::fopen(bin_.c_str(), "w");
        assert(f != nullptr);
        std::fprintf(f,
            "#!/bin/sh\n"
            "if [ \"$3\" = \"call\" ] && [ \"$4\" = \"session\" ] && [ \"$5\" = \"access\" ]; then\n"
            "  case \"$6\" in\n"
            "    *\"%s\"*) echo '{\"access\":true}'; exit 0 ;;\n",
            allowed_sid.c_str());
        if (!readonly_sid.empty()) {
            std::fprintf(f,
                "    *\"%s\"*)\n"
                "      case \"$6\" in\n"
                "        *\"\\\"function\\\":\\\"getSnapshot\\\"\"*) echo '{\"access\":true}'; exit 0 ;;\n"
                "        *) echo '{\"access\":false}'; exit 0 ;;\n"
                "      esac ;;\n",
                readonly_sid.c_str());
        }
        std::fprintf(f,
            "  esac\n"
            "  echo '{\"access\":false}'; exit 0\n"
            "fi\n"
            "if [ \"$3\" = \"call\" ] && [ \"$4\" = \"luci.observatory\" ]; then\n"
            "  echo '{}'; exit 0\n"
            "fi\n"
            "echo 'Not found' >&2\n"
            "exit 4\n");
        std::fclose(f);
        ::chmod(bin_.c_str(), 0755);
        std::string new_p = dir_ + ":" + orig_path_;
        ::setenv("PATH", new_p.c_str(), 1);
    }

    ~MockUbusPathGuard() {
        if (orig_path_.empty()) ::unsetenv("PATH");
        else ::setenv("PATH", orig_path_.c_str(), 1);
        ::unlink(bin_.c_str());
        ::rmdir(dir_.c_str());
    }

    MockUbusPathGuard(const MockUbusPathGuard&) = delete;
    MockUbusPathGuard& operator=(const MockUbusPathGuard&) = delete;

private:
    std::string orig_path_;
    std::string dir_;
    std::string bin_;
};

void test_common_and_json() {
    assert(sm::is_valid_ipv4("192.168.1.1"));
    assert(!sm::is_valid_ipv4("256.1.1.1"));
    assert(sm::is_valid_ipv6("fe80::1"));
    assert(sm::is_valid_ipv6("::1"));
    assert(sm::is_private_or_local_ip("192.168.1.50"));
    assert(sm::is_private_or_local_ip("10.0.0.1"));
    assert(sm::is_private_or_local_ip("172.16.5.2"));
    assert(!sm::is_private_or_local_ip("1.1.1.1"));
    assert(sm::is_fake_ip_cidr("198.18.0.42", "198.18.0.0/15"));
    assert(!sm::is_fake_ip_cidr("8.8.8.8", "198.18.0.0/15"));

    sm::JsonWriter w;
    w.begin_object();
    w.kv_string("hello", "world\n\"quoted\"");
    w.kv_int("n", -42);
    w.kv_double("rate", 123.456, 2);
    w.kv_bool("flag", true);
    w.end_object();
    std::string j = w.take();
    assert(sm::json_extract_string_field(j, "hello") == "world\n\"quoted\"");
    assert(sm::json_extract_int_field(j, "n") == -42);
    std::printf("[PASS] test_common_and_json\n");
}

void test_proc_parsers() {
    uint64_t tot = 0, idle = 0;
    bool ok = sm::ProcNetCollector::parse_proc_stat_cpu(
        "cpu  1000 10 200 5000 100 0 50 0 0 0\ncpu0 500 5 100 2500 50 0 25 0 0 0\n", tot, idle);
    assert(ok);
    assert(tot == 6360);
    assert(idle == 5100);

    uint64_t m_tot = 0, m_avail = 0;
    double m_pct = 0.0;
    sm::ProcNetCollector::parse_proc_meminfo(
        "MemTotal:       1000000 kB\nMemFree:         200000 kB\nMemAvailable:    600000 kB\n",
        m_tot, m_avail, m_pct);
    assert(m_tot == 1000000);
    assert(m_avail == 600000);
    assert(std::fabs(m_pct - 40.0) < 0.01);

    auto gws = sm::ProcNetCollector::parse_proc_net_route_gws(
        "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\n"
        "eth1\t00000000\t0100A8C0\t0003\t0\t0\t0\t00000000\t0\t0\t0\n"
        "br-lan\t0001A8C0\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0\n");
    assert(gws.count("eth1") == 1);
    assert(gws.count("br-lan") == 0);

    auto locs = sm::ProcNetCollector::parse_proc_fib_trie_local(
        "  |-- 192.168.1.1\n     /32 host LOCAL\n  |-- 10.0.0.0\n     /24 link UNICAST\n");
    assert(locs.count("192.168.1.1") == 1);
    assert(locs.count("10.0.0.0") == 0);

    // Subnet parsing & byte-order matching
    const char* route_txt =
        "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\n"
        "eth1\t00000000\t0100A8C0\t0003\t0\t0\t0\t00000000\t0\t0\t0\n"
        "br-lan\t0001A8C0\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0\n"
        "wg0\t0000080A\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0\n"
        "br-guest\t0001A8C0\t0101A8C0\t0003\t0\t0\t0\t00FFFFFF\t0\t0\t0\n";
    auto subs = sm::ProcNetCollector::parse_proc_net_route_subnets(route_txt);
    assert(subs.size() == 2);
    assert(sm::ProcNetCollector::match_subnet_iface("192.168.1.50", subs) == "br-lan");
    assert(sm::ProcNetCollector::match_subnet_iface("10.8.0.12", subs) == "wg0");
    assert(!sm::ProcNetCollector::match_subnet_iface("192.168.2.10", subs).has_value());
    assert(!sm::ProcNetCollector::match_subnet_iface("8.8.8.8", subs).has_value());

    // Idle mode fast collection should still populate router metrics (and ring if non-lo ifaces exist)
    sm::ProcNetCollector pcol(16);
    auto f1 = pcol.collect_fast(true, false);
    assert(!f1.local_ips.empty());
    assert(f1.router.mem_total_kb > 0);
    ::usleep(30000);
    auto f2 = pcol.collect_fast(false, true);
    assert(f2.local_ips.empty());
    assert(f2.dt_sec > 0.02);
    assert(f2.router.mem_total_kb > 0);
    if (!f1.interfaces.empty()) {
        assert(pcol.get_ring().size() == 1);
    }
    std::printf("[PASS] test_proc_parsers\n");
}

void test_conntrack_and_dns_parsers() {
    sm::ConntrackFlow f;
    bool ok = sm::ConntrackCollector::parse_nf_conntrack_line(
        "ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.1.50 dst=1.1.1.1 sport=51234 dport=443 "
        "packets=15 bytes=2400 src=1.1.1.1 dst=203.0.113.5 sport=443 dport=51234 packets=22 bytes=18900 "
        "[ASSURED] [OFFLOAD] mark=0 use=2",
        f);
    assert(ok);
    assert(f.proto == "tcp");
    assert(f.state == "ESTABLISHED");
    assert(f.orig_src == "192.168.1.50");
    assert(f.orig_dst == "1.1.1.1");
    assert(f.orig_sport == 51234);
    assert(f.orig_dport == 443);
    assert(f.up_bytes == 2400);
    assert(f.down_bytes == 18900);
    assert(f.assured);
    assert(f.offloaded);

    sm::DnsLogCollector dns;
    dns.ingest_lines_for_test(
        "Nov 15 12:00:01.100 dnsmasq[123]: 42 192.168.1.50/55123 query[A] api.github.com from 192.168.1.50\n"
        "Nov 15 12:00:01.105 dnsmasq[123]: 42 192.168.1.50/55123 forwarded api.github.com to 1.1.1.1\n"
        "Nov 15 12:00:01.125 dnsmasq[123]: 42 192.168.1.50/55123 reply api.github.com is 140.82.121.6\n"
        "Nov 15 12:00:02.000 dnsmasq[123]: query[A] ads.example.com from 192.168.1.50\n"
        "Nov 15 12:00:02.000 dnsmasq[123]: cached ads.example.com is 0.0.0.0\n",
        1700000000);

    auto rec = dns.lookup_ip_dns("140.82.121.6");
    assert(rec.has_value());
    assert(rec->domain == "api.github.com");

    auto dsnap = dns.poll_and_snapshot();
    assert(dsnap.total_queries == 2);
    assert(dsnap.blocked_queries == 1);
    assert(dsnap.forwarded_queries == 1);
    assert(dsnap.rtt_sample_count == 1);
    assert(std::fabs(dsnap.avg_log_rtt_ms - 25.0) < 0.01);
    assert(dsnap.has_subsec_timing);
    assert(!dsnap.queries.empty());
    assert(dsnap.queries.back().domain == "api.github.com");
    assert(dsnap.queries.back().status == "RESOLVED");
    assert(dsnap.queries.back().duration_ms == 25);
    assert(dsnap.queries.back().duration_precise);

    sm::JsonWriter djw;
    sm::DnsLogCollector::write_dns_json(djw, dsnap);
    assert(djw.view().find("\"time\":\"12:00:01\"") != std::string_view::npos);
    assert(djw.view().find("\"time_str\":\"12:00:01\"") != std::string_view::npos);

    // Stress serial_to_hist_idx_ pruning (>1200 entries) & std::lower_bound lookup
    sm::DnsLogCollector dns_many;
    std::string bulk;
    bulk.reserve(260000);
    for (int i = 1; i <= 1300; ++i) {
        char line[256];
        std::snprintf(line, sizeof(line),
            "Nov 15 12:00:05.100 dnsmasq[123]: %d 192.168.1.50/55123 query[A] host%d.example.net from 192.168.1.50\n"
            "Nov 15 12:00:05.115 dnsmasq[123]: %d 192.168.1.50/55123 reply host%d.example.net is 93.184.216.%d\n",
            i, i, i, i, (i % 200) + 1);
        bulk.append(line);
    }
    dns_many.ingest_lines_for_test(bulk, 1700000010);
    auto msnap = dns_many.poll_and_snapshot(10, 10);
    assert(!msnap.queries.empty());
    assert(msnap.queries.front().domain == "host1300.example.net");
    assert(msnap.queries.front().status == "RESOLVED");
    assert(msnap.queries.front().duration_ms == 15);
    std::printf("[PASS] test_conntrack_and_dns_parsers\n");
}

void test_flow_classification_and_underlay() {
    sm::FastSnapshot fast;
    fast.router.hostname = "OpenWrt";
    fast.local_ips = {"192.168.1.1", "203.0.113.5", "10.8.0.1", "127.0.0.1"};
    fast.wan_iface = "eth1";
    fast.wan_ifaces = {"eth1"};
    fast.vpn_ifaces = {"wg0", "awg0"};
    fast.lan_subnets = sm::ProcNetCollector::parse_proc_net_route_subnets(
        "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\n"
        "br-lan\t0001A8C0\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0\n");
    fast.vpn_subnets = sm::ProcNetCollector::parse_proc_net_route_subnets(
        "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\n"
        "wg0\t0000080A\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0\n");
    fast.wan_subnets = sm::ProcNetCollector::parse_proc_net_route_subnets(
        "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\n"
        "eth1\t007100CB\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0\n");

    auto eps = sm::ConntrackCollector::parse_uci_tunnel_endpoints(
        "config interface 'awg0'\n"
        "    option proto 'amneziawg'\n"
        "config amneziawg_awg0 'peer_warp'\n"
        "    option endpoint_host '162.159.192.1'\n"
        "    option endpoint_port '2408'\n");
    assert(eps.size() == 1);
    assert(eps[0].dev == "awg0");
    assert(eps[0].host == "162.159.192.1");
    assert(eps[0].port == 2408);

    std::unordered_map<std::string, sm::ConntrackCollector::HostIdentity> ids;
    ids["192.168.1.50"] = sm::ConntrackCollector::HostIdentity{"192.168.1.50", "aa:bb:cc:dd:ee:01", "laptop", "br-lan", true, true};
    ids["172.16.99.2"] = sm::ConntrackCollector::HostIdentity{"172.16.99.2", "", "awg-peer", "awg0", true, false};

    // 1) Ordinary router HTTPS flow (1.1.1.1:443) MUST NOT be marked underlay
    {
        sm::ConntrackFlow f;
        assert(sm::ConntrackCollector::parse_nf_conntrack_line(
            "ipv4     2 tcp      6 431999 ESTABLISHED src=203.0.113.5 dst=1.1.1.1 sport=44111 dport=443 "
            "packets=10 bytes=1200 src=1.1.1.1 dst=203.0.113.5 sport=443 dport=44111 packets=12 bytes=8400 [ASSURED]",
            f));
        sm::ConntrackCollector::classify_and_enrich_flow(f, fast, ids, eps, nullptr, nullptr);
        assert(!f.is_underlay);
        assert(f.underlay_for.empty());
        assert(f.egress_dev == "eth1");
    }

    // 2) Router UDP :51820 flow MUST be marked underlay
    {
        sm::ConntrackFlow f;
        assert(sm::ConntrackCollector::parse_nf_conntrack_line(
            "ipv4     2 udp      17 179 src=203.0.113.5 dst=198.51.100.2 sport=51820 dport=51820 "
            "packets=20 bytes=3000 src=198.51.100.2 dst=203.0.113.5 sport=51820 dport=51820 packets=20 bytes=3200 [ASSURED]",
            f));
        sm::ConntrackCollector::classify_and_enrich_flow(f, fast, ids, eps, nullptr, nullptr);
        assert(f.is_underlay);
        assert(f.egress_dev == "eth1");
    }

    // 3) Router UDP flow to configured tunnel endpoint MUST be underlay with underlay_for == "awg0"
    {
        sm::ConntrackFlow f;
        assert(sm::ConntrackCollector::parse_nf_conntrack_line(
            "ipv4     2 udp      17 179 src=203.0.113.5 dst=162.159.192.1 sport=39000 dport=2408 "
            "packets=30 bytes=4000 src=162.159.192.1 dst=203.0.113.5 sport=2408 dport=39000 packets=28 bytes=5000 [ASSURED]",
            f));
        sm::ConntrackCollector::classify_and_enrich_flow(f, fast, ids, eps, nullptr, nullptr);
        assert(f.is_underlay);
        assert(f.underlay_for == "awg0");
        assert(f.egress_dev == "eth1");
    }

    // 4) VPN peer subnet IP + proxied unknown egress + JSON emission via collect_with_inputs
    {
        sm::DnsLogCollector dns;
        std::vector<sm::ConntrackCollector::ClashConn> ccs;
        sm::ConntrackCollector::ClashConn cc;
        cc.id = "clash-1";
        cc.src_ip = "192.168.1.50";
        cc.dst_ip = "198.18.0.10";
        cc.src_port = 50001;
        cc.dst_port = 443;
        cc.host = "example.org";
        cc.chain = "Proxy-JP";
        cc.rule = "MATCH";
        ccs.push_back(cc);

        const char* ct_raw =
            "ipv4     2 tcp      6 431999 ESTABLISHED src=10.8.0.5 dst=8.8.8.8 sport=41234 dport=443 "
            "packets=10 bytes=1000 src=8.8.8.8 dst=203.0.113.5 sport=443 dport=41234 packets=12 bytes=5000 [ASSURED]\n"
            "ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.1.50 dst=198.18.0.10 sport=50001 dport=443 "
            "packets=15 bytes=2400 src=198.18.0.10 dst=192.168.1.50 sport=443 dport=50001 packets=22 bytes=18900 [ASSURED]\n";

        auto snap = sm::ConntrackCollector::collect_with_inputs(
            ct_raw, fast, dns, ids, eps, ccs, true, "127.0.0.1", 9090, 0.0, 0.0, 1000, 1000, 0.0);

        bool saw_vpn_peer = false;
        bool saw_awg_peer = false;
        bool saw_lan = false;
        for (const auto& c : snap.clients) {
            if (c.ip == "10.8.0.5") {
                saw_vpn_peer = true;
                assert(c.entity_type == "vpn_peer");
                assert(c.dev == "wg0");
            } else if (c.ip == "172.16.99.2") {
                saw_awg_peer = true;
                assert(c.entity_type == "vpn_peer");
                assert(c.dev == "awg0");
            } else if (c.ip == "192.168.1.50") {
                saw_lan = true;
                assert(c.entity_type == "lan");
                assert(c.dev == "br-lan");
            }
        }
        assert(saw_vpn_peer);
        assert(saw_awg_peer);
        assert(saw_lan);

        bool saw_proxied = false;
        for (const auto& fl : snap.flows) {
            if (fl.orig_src == "192.168.1.50" && fl.orig_dst == "198.18.0.10") {
                saw_proxied = true;
                assert(fl.is_clash_proxied);
                assert(fl.clash_chain == "Proxy-JP");
                assert(fl.proxy_chain == "Proxy-JP");
                assert(fl.egress_dev.empty());  // Must NOT fall back to eth1!
            }
        }
        assert(saw_proxied);

        sm::JsonWriter jw;
        sm::ConntrackCollector::write_conntrack_json(jw, snap);
        std::string js = jw.take();
        assert(js.find("\"proxy_chain\":\"Proxy-JP\"") != std::string::npos);
        assert(js.find("\"clash_chain\":\"Proxy-JP\"") != std::string::npos);
        assert(js.find("\"entity_type\":\"vpn_peer\"") != std::string::npos);
        assert(js.find("\"reply_dst\"") != std::string::npos);
        assert(js.find("\"egress_dev\"") != std::string::npos);

        // Verify partial_sort capping with max_flows = 1
        auto capped = sm::ConntrackCollector::collect_with_inputs(
            ct_raw, fast, dns, ids, eps, ccs, true, "127.0.0.1", 9090, 0.0, 0.0, 1000, 1000, 0.0, nullptr, 1);
        assert(capped.summary.total_flows == 2);
        assert(capped.flows.size() == 1);
        assert(capped.flows[0].orig_src == "192.168.1.50");
    }

    // 5) Proxied flow resolving directly to vpn interface or DIRECT
    {
        sm::ConntrackFlow f1;
        assert(sm::ConntrackCollector::parse_nf_conntrack_line(
            "ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.1.50 dst=198.18.0.11 sport=50002 dport=443 "
            "packets=5 bytes=500 src=198.18.0.11 dst=192.168.1.50 sport=443 dport=50002 packets=5 bytes=500 [ASSURED]",
            f1));
        sm::ConntrackCollector::ClashConn cc_vpn;
        cc_vpn.chain = "awg0";
        sm::ConntrackCollector::classify_and_enrich_flow(f1, fast, ids, eps, &cc_vpn, nullptr);
        assert(f1.egress_dev == "awg0");

        sm::ConntrackCollector::ClashConn cc_dir;
        cc_dir.chain = "DIRECT";
        sm::ConntrackCollector::classify_and_enrich_flow(f1, fast, ids, eps, &cc_dir, nullptr);
        assert(f1.egress_dev == "eth1");
    }

    std::printf("[PASS] test_flow_classification_and_underlay\n");
}

void test_http_and_ws_loopback() {
    sm::HttpWsServer srv("127.0.0.1", 0);
    sm::CollectorEngine eng(srv);
    eng.set_require_auth(false);
    eng.set_poll_ms(250);
    assert(srv.start());
    uint16_t port = srv.bound_port();
    assert(port != 0);
    eng.start();

    std::thread srv_thread([&]() { srv.run_loop(); });

    // 1) HTTP GET /api/health & /api/snapshot
    auto h = sm::http_local_request("127.0.0.1", port, "GET", "/api/health", "", "", 1500);
    assert(h.ok());
    assert(h.status == 200);
    assert(h.body.find("observatory_d") != std::string::npos);

    auto s = sm::http_local_request("127.0.0.1", port, "GET", "/api/snapshot", "", "", 1500);
    assert(s.ok());
    assert(s.status == 200);
    assert(s.body.find("\"fast\"") != std::string::npos);
    assert(s.body.find("\"perf\"") != std::string::npos);

    auto lf = sm::http_local_request("127.0.0.1", port, "GET", "/api/luci/fast?include_ring=1", "", "", 1500);
    assert(lf.ok());
    assert(lf.status == 200);
    assert(lf.body.find("\"interfaces\"") != std::string::npos);
    assert(lf.body.find("\"ring\"") != std::string::npos);

    auto ls = sm::http_local_request("127.0.0.1", port, "GET", "/api/luci/snapshot", "", "", 1500);
    assert(ls.ok());
    assert(ls.status == 200);
    assert(ls.body.find("\"fast\"") != std::string::npos);
    assert(ls.body.find("\"perf\"") != std::string::npos);
    assert(ls.body.find("\"dns_probe\"") != std::string::npos);
    assert(ls.body.find("\"local_rtt_ms\"") != std::string::npos);
    assert(ls.body.find("\"latency_samples\"") != std::string::npos);

    // 1b) Strict CORS preflight & API requests (same-origin allowed, cross-origin NOT reflected with credentials)
    {
        std::string opt_same = http_exchange_close(port,
            "OPTIONS /api/luci/fast HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\n"
            "Origin: http://localhost\r\n"
            "Access-Control-Request-Method: GET\r\n"
            "Access-Control-Request-Headers: X-Session-Id\r\n"
            "Connection: close\r\n\r\n");
        assert(opt_same.find("204 No Content") != std::string::npos);
        assert(opt_same.find("Access-Control-Allow-Origin: http://localhost") != std::string::npos);
        assert(opt_same.find("Access-Control-Allow-Credentials: true") != std::string::npos);

        std::string opt_cross = http_exchange_close(port,
            "OPTIONS /api/luci/fast HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\n"
            "Origin: http://evil.example\r\n"
            "Access-Control-Request-Method: GET\r\n"
            "Connection: close\r\n\r\n");
        assert(opt_cross.find("Access-Control-Allow-Origin") == std::string::npos);
        assert(opt_cross.find("Access-Control-Allow-Credentials") == std::string::npos);

        std::string api_cross = http_exchange_close(port,
            "GET /api/health HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\n"
            "Origin: http://evil.example\r\n"
            "Connection: close\r\n\r\n");
        assert(api_cross.find("200 OK") != std::string::npos);
        assert(api_cross.find("Access-Control-Allow-Origin") == std::string::npos);
        assert(api_cross.find("Access-Control-Allow-Credentials") == std::string::npos);
    }

    // 1c) WS cross-origin Origin: http://evil.example must be rejected with 403 Forbidden
    {
        std::string ws_evil = http_exchange_close(port,
            "GET /ws HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\n"
            "Origin: http://evil.example\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n");
        assert(ws_evil.find("403 Forbidden") != std::string::npos);
        assert(ws_evil.find("101 Switching Protocols") == std::string::npos);
    }

    // 2) WebSocket handshake & receive initial "hello" + live "fast" frame
    int fd = ::socket(AF_INET, SOCK_STREAM, 0);
    assert(fd >= 0);
    sockaddr_in sa{};
    sa.sin_family = AF_INET;
    sa.sin_port = htons(port);
    ::inet_pton(AF_INET, "127.0.0.1", &sa.sin_addr);
    assert(::connect(fd, reinterpret_cast<sockaddr*>(&sa), sizeof(sa)) == 0);

    const char* ws_req =
        "GET /ws HTTP/1.1\r\n"
        "Host: 127.0.0.1\r\n"
        "Upgrade: websocket\r\n"
        "Connection: Upgrade\r\n"
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
        "Sec-WebSocket-Version: 13\r\n\r\n";
    ssize_t wr = ::send(fd, ws_req, std::strlen(ws_req), 0);
    assert(wr > 0);

    char rbuf[65536];
    std::string recv_acc;
    for (int attempt = 0; attempt < 20; ++attempt) {
        struct pollfd pfd{fd, POLLIN, 0};
        if (::poll(&pfd, 1, 200) > 0) {
            ssize_t n = ::recv(fd, rbuf, sizeof(rbuf), 0);
            if (n > 0) recv_acc.append(rbuf, static_cast<size_t>(n));
            if (recv_acc.find("\"type\":\"hello\"") != std::string::npos) break;
        }
    }
    assert(recv_acc.find("101 Switching Protocols") != std::string::npos);
    assert(recv_acc.find("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=") != std::string::npos);
    assert(recv_acc.find("\"type\":\"hello\"") != std::string::npos);
    ::close(fd);

    eng.stop();
    srv.stop();
    srv_thread.join();
    std::printf("[PASS] test_http_and_ws_loopback\n");
}

void test_auth_and_session_flow() {
    sm::HttpWsServer srv("127.0.0.1", 0);
    sm::CollectorEngine eng(srv);
    eng.set_require_auth(true);
    eng.set_poll_ms(250);
    assert(srv.start());
    uint16_t port = srv.bound_port();
    assert(port != 0);
    eng.start();

    std::thread srv_thread([&]() { srv.run_loop(); });

    std::string test_sid = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
    std::string session_dir = "/tmp/luci-sessions";
    ::mkdir(session_dir.c_str(), 0755);
    std::string session_file = session_dir + "/" + test_sid;
    FILE* f = std::fopen(session_file.c_str(), "w");
    assert(f != nullptr);
    std::fclose(f);
    ::chmod(session_file.c_str(), 0600);

    // 1) Request without credentials must fail with 401
    auto r_no_auth = sm::http_local_request("127.0.0.1", port, "GET", "/api/luci/fast", "", "", 1500);
    assert(r_no_auth.status == 401);

    // 2) Request with invalid credentials must fail with 401
    {
        std::string resp = http_exchange_close(port,
            "GET /api/luci/fast HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\n"
            "X-Session-Id: deadbeefbadcafe00000000000000000\r\n"
            "Connection: close\r\n\r\n");
        assert(resp.find("401 Unauthorized") != std::string::npos);
    }

    // 3) Request with valid X-Session-Id must succeed with 200 OK
    {
        std::string ok_req =
            "GET /api/luci/fast HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\n"
            "X-Session-Id: " + test_sid + "\r\n"
            "Connection: close\r\n\r\n";
        std::string resp = http_exchange_close(port, ok_req);
        assert(resp.find("200 OK") != std::string::npos);
        assert(resp.find("\"router\"") != std::string::npos);
    }

    // 4) WebSocket handshake with valid session in query param must upgrade to 101
    {
        sm::UniqueFd fd(::socket(AF_INET, SOCK_STREAM, 0));
        assert(static_cast<bool>(fd));
        sockaddr_in sa{};
        sa.sin_family = AF_INET;
        sa.sin_port = htons(port);
        ::inet_pton(AF_INET, "127.0.0.1", &sa.sin_addr);
        assert(::connect(fd.get(), reinterpret_cast<sockaddr*>(&sa), sizeof(sa)) == 0);
        std::string ws_ok =
            "GET /ws?session=" + test_sid + " HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n";
        assert(::send(fd.get(), ws_ok.c_str(), ws_ok.size(), 0) > 0);
        char buf[4096]{};
        struct pollfd pfd{fd.get(), POLLIN, 0};
        assert(::poll(&pfd, 1, 2000) > 0);
        ssize_t n = ::recv(fd.get(), buf, sizeof(buf) - 1, 0);
        assert(n > 0);
        assert(std::string_view(buf).find("101 Switching Protocols") != std::string_view::npos);
    }

    // 5) WebSocket handshake with invalid session must be rejected with 401
    {
        std::string ws_bad = http_exchange_close(port,
            "GET /ws?session=bad00000000000000000000000000000 HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n");
        assert(ws_bad.find("401 Unauthorized") != std::string::npos);
    }

    // 6) POST /api/ws-ticket issuance & single-use WS upgrade
    {
        std::string t_unauth = http_exchange_close(port,
            "POST /api/ws-ticket HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\n"
            "Content-Length: 0\r\n"
            "Connection: close\r\n\r\n");
        assert(t_unauth.find("401 Unauthorized") != std::string::npos);

        std::string t_wrong_method = http_exchange_close(port,
            "GET /api/ws-ticket HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\n"
            "X-Session-Id: " + test_sid + "\r\n"
            "Connection: close\r\n\r\n");
        assert(t_wrong_method.find("405 Method Not Allowed") != std::string::npos);

        std::string t_ok = http_exchange_close(port,
            "POST /api/ws-ticket HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\n"
            "X-Session-Id: " + test_sid + "\r\n"
            "Content-Length: 0\r\n"
            "Connection: close\r\n\r\n");
        assert(t_ok.find("200 OK") != std::string::npos);
        size_t body_pos = t_ok.find("\r\n\r\n");
        assert(body_pos != std::string::npos);
        std::string t_body = t_ok.substr(body_pos + 4);
        auto ticket = sm::json_extract_string_field(t_body, "ticket");
        assert(ticket.has_value());
        assert(ticket->size() == 32);
        assert(sm::json_extract_int_field(t_body, "ttl_ms") == 30000);

        // Ticket must NOT grant access to HTTP API endpoints
        std::string http_with_ticket = http_exchange_close(port,
            "GET /api/luci/fast?ticket=" + *ticket + " HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\n"
            "Connection: close\r\n\r\n");
        assert(http_with_ticket.find("401 Unauthorized") != std::string::npos);

        // First WS upgrade with ticket succeeds
        {
            sm::UniqueFd fd(::socket(AF_INET, SOCK_STREAM, 0));
            assert(static_cast<bool>(fd));
            sockaddr_in sa{};
            sa.sin_family = AF_INET;
            sa.sin_port = htons(port);
            ::inet_pton(AF_INET, "127.0.0.1", &sa.sin_addr);
            assert(::connect(fd.get(), reinterpret_cast<sockaddr*>(&sa), sizeof(sa)) == 0);
            std::string ws_t1 =
                "GET /ws?ticket=" + *ticket + " HTTP/1.1\r\n"
                "Host: 127.0.0.1\r\n"
                "Upgrade: websocket\r\n"
                "Connection: Upgrade\r\n"
                "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
                "Sec-WebSocket-Version: 13\r\n\r\n";
            assert(::send(fd.get(), ws_t1.c_str(), ws_t1.size(), 0) > 0);
            std::string acc;
            char buf[8192];
            for (int i = 0; i < 20; ++i) {
                struct pollfd pfd{fd.get(), POLLIN, 0};
                if (::poll(&pfd, 1, 200) > 0) {
                    ssize_t n = ::recv(fd.get(), buf, sizeof(buf), 0);
                    if (n > 0) acc.append(buf, static_cast<size_t>(n));
                    if (acc.find("\"type\":\"hello\"") != std::string::npos) break;
                }
            }
            assert(acc.find("101 Switching Protocols") != std::string::npos);
            assert(acc.find("\"type\":\"hello\"") != std::string::npos);

            // Read-only WS ticket must NOT be able to mutate global poll_ms via set_poll_ms
            ws_send_masked_text(fd.get(), R"({"cmd":"set_poll_ms","poll_ms":900})");
            ::usleep(50000);
            assert(eng.poll_ms() == 250);
        }

        // Second WS upgrade with same ticket must fail with 401 (single-use)
        std::string ws_t2 = http_exchange_close(port,
            "GET /ws?ticket=" + *ticket + " HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n");
        assert(ws_t2.find("401 Unauthorized") != std::string::npos);
    }

    // 7) Filesystem /tmp/luci-sessions/<sid> must NEVER grant write ACL
    {
        std::string r_ack = http_exchange_close(port,
            "POST /api/alerts/ack HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\n"
            "X-Session-Id: " + test_sid + "\r\n"
            "Content-Type: application/json\r\nContent-Length: 8\r\nConnection: close\r\n\r\n{\"id\":1}");
        assert(r_ack.find("401 Unauthorized") != std::string::npos);

        std::string r_perf = http_exchange_close(port,
            "POST /api/perf/reset HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\n"
            "X-Session-Id: " + test_sid + "\r\n"
            "Content-Length: 0\r\nConnection: close\r\n\r\n");
        assert(r_perf.find("401 Unauthorized") != std::string::npos);
    }

    ::unlink(session_file.c_str());

    eng.stop();
    srv.stop();
    srv_thread.join();
    std::printf("[PASS] test_auth_and_session_flow\n");
}

void test_ws_subscribe_channels() {
    sm::HttpWsServer srv("127.0.0.1", 0);
    sm::CollectorEngine eng(srv);
    eng.set_require_auth(false);
    eng.set_poll_ms(250);
    assert(srv.start());
    uint16_t port = srv.bound_port();
    assert(port != 0);
    eng.start();
    std::thread srv_thread([&]() { srv.run_loop(); });

    sm::UniqueFd fd(::socket(AF_INET, SOCK_STREAM, 0));
    assert(static_cast<bool>(fd));
    sockaddr_in sa{};
    sa.sin_family = AF_INET;
    sa.sin_port = htons(port);
    ::inet_pton(AF_INET, "127.0.0.1", &sa.sin_addr);
    assert(::connect(fd.get(), reinterpret_cast<sockaddr*>(&sa), sizeof(sa)) == 0);

    const char* ws_req =
        "GET /ws HTTP/1.1\r\n"
        "Host: 127.0.0.1\r\n"
        "Upgrade: websocket\r\n"
        "Connection: Upgrade\r\n"
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
        "Sec-WebSocket-Version: 13\r\n\r\n";
    assert(::send(fd.get(), ws_req, std::strlen(ws_req), 0) > 0);

    std::string rx_buf;
    int64_t hs_deadline = sm::now_steady_ms() + 2000;
    size_t hdr_end = std::string::npos;
    while (sm::now_steady_ms() < hs_deadline) {
        hdr_end = rx_buf.find("\r\n\r\n");
        if (hdr_end != std::string::npos) break;
        struct pollfd pfd{fd.get(), POLLIN, 0};
        if (::poll(&pfd, 1, 200) > 0) {
            char buf[8192];
            ssize_t n = ::recv(fd.get(), buf, sizeof(buf), 0);
            assert(n > 0);
            rx_buf.append(buf, static_cast<size_t>(n));
        }
    }
    assert(hdr_end != std::string::npos);
    assert(rx_buf.substr(0, hdr_end).find("101 Switching Protocols") != std::string::npos);
    rx_buf.erase(0, hdr_end + 4);

    // Read initial hello frame
    std::string frame_payload;
    assert(ws_read_next_text_frame(fd.get(), rx_buf, frame_payload, 2000));
    assert(frame_payload.find("\"type\":\"hello\"") != std::string::npos);

    // Subscribe to ["dns"] only
    ws_send_masked_text(fd.get(), R"({"cmd":"subscribe","channels":["dns"]})");
    for (int i = 0; i < 40 && srv.active_ws_channels() != sm::WS_CH_DNS; ++i) {
        ::usleep(25000);
    }
    assert(srv.active_ws_channels() == sm::WS_CH_DNS);

    // Drain any fast/slow frames queued before subscribe took effect
    while (ws_read_next_text_frame(fd.get(), rx_buf, frame_payload, 40)) {}

    // Broadcast both WS_CH_FAST and WS_CH_DNS messages; only WS_CH_DNS must arrive
    srv.broadcast_channel(sm::WS_CH_FAST, R"({"type":"probe_fast_filtered"})");
    srv.broadcast_channel(sm::WS_CH_DNS, R"({"type":"probe_dns_allowed"})");

    bool saw_dns_probe = false;
    bool saw_fast_probe = false;
    bool saw_fast_tick = false;
    int64_t listen_until = sm::now_steady_ms() + 600;
    while (sm::now_steady_ms() < listen_until) {
        int rem = static_cast<int>(listen_until - sm::now_steady_ms());
        if (rem <= 0) break;
        if (!ws_read_next_text_frame(fd.get(), rx_buf, frame_payload, std::min(rem, 100))) {
            continue;
        }
        if (frame_payload.find("probe_dns_allowed") != std::string::npos) saw_dns_probe = true;
        if (frame_payload.find("probe_fast_filtered") != std::string::npos) saw_fast_probe = true;
        if (frame_payload.find("\"type\":\"fast\"") != std::string::npos) saw_fast_tick = true;
    }
    assert(saw_dns_probe);
    assert(!saw_fast_probe);
    assert(!saw_fast_tick);

    // Switch subscription to ["fast","conntrack"]
    ws_send_masked_text(fd.get(), R"({"cmd":"subscribe","channels":["fast","conntrack"]})");
    for (int i = 0; i < 40 && srv.active_ws_channels() != (sm::WS_CH_FAST | sm::WS_CH_CONNTRACK); ++i) {
        ::usleep(25000);
    }
    assert(srv.active_ws_channels() == (sm::WS_CH_FAST | sm::WS_CH_CONNTRACK));

    bool saw_fast_after_resub = false;
    int64_t fast_until = sm::now_steady_ms() + 1000;
    while (sm::now_steady_ms() < fast_until) {
        if (ws_read_next_text_frame(fd.get(), rx_buf, frame_payload, 200)) {
            if (frame_payload.find("\"type\":\"fast\"") != std::string::npos) {
                saw_fast_after_resub = true;
                break;
            }
        }
    }
    assert(saw_fast_after_resub);

    fd.reset();
    for (int i = 0; i < 40 && srv.active_ws_channels() != 0; ++i) {
        ::usleep(25000);
    }
    assert(srv.active_ws_channels() == 0);

    eng.stop();
    srv.stop();
    srv_thread.join();
    std::printf("[PASS] test_ws_subscribe_channels\n");
}

void test_multithreaded_run_exec_capture() {
    std::atomic<bool> stop_alloc{false};
    std::thread alloc_thr([&]() {
        while (!stop_alloc.load(std::memory_order_relaxed)) {
            std::vector<std::string> churn;
            churn.reserve(32);
            for (int i = 0; i < 32; ++i) {
                churn.emplace_back(64, static_cast<char>('a' + (i % 26)));
            }
        }
    });

    std::vector<std::thread> workers;
    workers.reserve(6);
    for (int t = 0; t < 6; ++t) {
        workers.emplace_back([t]() {
            for (int iter = 0; iter < 15; ++iter) {
                if ((iter + t) % 5 == 0) {
                    auto tr = sm::run_exec_capture({"/bin/sh", "-c", "sleep 0.2"}, 40, 1024);
                    assert(tr.timed_out);
                } else if ((iter + t) % 3 == 0) {
                    auto pr = sm::run_exec_capture({"echo", "path_ok"}, 1500, 1024);
                    assert(pr.exit_code == 0);
                    assert(!pr.timed_out);
                    assert(pr.stdout_data.find("path_ok") != std::string::npos);
                } else {
                    auto sr = sm::run_exec_capture({"/bin/sh", "-c", "echo mt_ok"}, 1500, 1024);
                    assert(sr.exit_code == 0);
                    assert(!sr.timed_out);
                    assert(sr.stdout_data.find("mt_ok") != std::string::npos);
                }
            }
        });
    }
    for (auto& w : workers) w.join();
    stop_alloc.store(true, std::memory_order_relaxed);
    alloc_thr.join();
    std::printf("[PASS] test_multithreaded_run_exec_capture\n");
}

void append_nla(std::vector<uint8_t>& dst, uint16_t type, const void* payload, size_t plen) {
    struct nlattr hdr{};
    hdr.nla_len = static_cast<uint16_t>(NLA_HDRLEN + plen);
    hdr.nla_type = type;
    size_t start = dst.size();
    dst.resize(start + NLA_ALIGN(hdr.nla_len), 0);
    std::memcpy(dst.data() + start, &hdr, sizeof(hdr));
    if (plen > 0 && payload) {
        std::memcpy(dst.data() + start + NLA_HDRLEN, payload, plen);
    }
}

std::vector<uint8_t> build_nl_ct_packet(uint8_t family, const std::vector<uint8_t>& attrs) {
    std::vector<uint8_t> pkt(NLMSG_HDRLEN + sizeof(struct nfgenmsg) + attrs.size(), 0);
    struct nlmsghdr nlh{};
    nlh.nlmsg_len = static_cast<uint32_t>(pkt.size());
    nlh.nlmsg_type = static_cast<uint16_t>((NFNL_SUBSYS_CTNETLINK << 8) | IPCTNL_MSG_CT_DELETE);
    struct nfgenmsg nf{};
    nf.nfgen_family = family;
    nf.version = NFNETLINK_V0;
    std::memcpy(pkt.data(), &nlh, sizeof(nlh));
    std::memcpy(pkt.data() + NLMSG_HDRLEN, &nf, sizeof(nf));
    if (!attrs.empty()) {
        std::memcpy(pkt.data() + NLMSG_HDRLEN + sizeof(struct nfgenmsg), attrs.data(), attrs.size());
    }
    return pkt;
}

void test_ctnetlink_parser() {
    sm::ClosedFlowEvent ev;
    uint8_t tiny[8]{};
    assert(!sm::CtNetlinkMonitor::parse_ctnetlink_msg(tiny, sizeof(tiny), ev));

    // 1) IPv4 TCP packet with orig/reply tuples, 64-bit counters, and CTA_MARK
    {
        std::vector<uint8_t> ip_attrs;
        struct in_addr src4{}, dst4{};
        ::inet_pton(AF_INET, "192.168.1.77", &src4);
        ::inet_pton(AF_INET, "1.1.1.1", &dst4);
        append_nla(ip_attrs, CTA_IP_V4_SRC, &src4, 4);
        append_nla(ip_attrs, CTA_IP_V4_DST, &dst4, 4);

        std::vector<uint8_t> proto_attrs;
        uint8_t pnum = 6;
        uint16_t sp_be = htons(54321);
        uint16_t dp_be = htons(443);
        append_nla(proto_attrs, CTA_PROTO_NUM, &pnum, 1);
        append_nla(proto_attrs, CTA_PROTO_SRC_PORT, &sp_be, 2);
        append_nla(proto_attrs, CTA_PROTO_DST_PORT, &dp_be, 2);

        std::vector<uint8_t> tuple_orig;
        append_nla(tuple_orig, CTA_TUPLE_IP | NLA_F_NESTED, ip_attrs.data(), ip_attrs.size());
        append_nla(tuple_orig, CTA_TUPLE_PROTO | NLA_F_NESTED, proto_attrs.data(), proto_attrs.size());

        std::vector<uint8_t> rip_attrs;
        struct in_addr rsrc4{}, rdst4{};
        ::inet_pton(AF_INET, "1.1.1.1", &rsrc4);
        ::inet_pton(AF_INET, "203.0.113.5", &rdst4);
        append_nla(rip_attrs, CTA_IP_V4_SRC, &rsrc4, 4);
        append_nla(rip_attrs, CTA_IP_V4_DST, &rdst4, 4);

        std::vector<uint8_t> rproto_attrs;
        uint16_t rsp_be = htons(443);
        uint16_t rdp_be = htons(54321);
        append_nla(rproto_attrs, CTA_PROTO_NUM, &pnum, 1);
        append_nla(rproto_attrs, CTA_PROTO_SRC_PORT, &rsp_be, 2);
        append_nla(rproto_attrs, CTA_PROTO_DST_PORT, &rdp_be, 2);

        std::vector<uint8_t> tuple_reply;
        append_nla(tuple_reply, CTA_TUPLE_IP | NLA_F_NESTED, rip_attrs.data(), rip_attrs.size());
        append_nla(tuple_reply, CTA_TUPLE_PROTO | NLA_F_NESTED, rproto_attrs.data(), rproto_attrs.size());

        std::vector<uint8_t> cnt_orig, cnt_reply;
        uint64_t opkts = htobe64(12), obytes = htobe64(2400);
        uint64_t rpkts = htobe64(18), rbytes = htobe64(19200);
        append_nla(cnt_orig, CTA_COUNTERS_PACKETS, &opkts, 8);
        append_nla(cnt_orig, CTA_COUNTERS_BYTES, &obytes, 8);
        append_nla(cnt_reply, CTA_COUNTERS_PACKETS, &rpkts, 8);
        append_nla(cnt_reply, CTA_COUNTERS_BYTES, &rbytes, 8);

        uint32_t mark_be = htonl(0x00030000u);

        std::vector<uint8_t> top;
        append_nla(top, CTA_TUPLE_ORIG | NLA_F_NESTED, tuple_orig.data(), tuple_orig.size());
        append_nla(top, CTA_TUPLE_REPLY | NLA_F_NESTED, tuple_reply.data(), tuple_reply.size());
        append_nla(top, CTA_COUNTERS_ORIG | NLA_F_NESTED, cnt_orig.data(), cnt_orig.size());
        append_nla(top, CTA_COUNTERS_REPLY | NLA_F_NESTED, cnt_reply.data(), cnt_reply.size());
        append_nla(top, CTA_MARK, &mark_be, 4);

        auto pkt = build_nl_ct_packet(AF_INET, top);
        assert(sm::CtNetlinkMonitor::parse_ctnetlink_msg(pkt.data(), pkt.size(), ev));
        assert(ev.l3 == "ipv4");
        assert(ev.proto == "tcp");
        assert(ev.orig_src == "192.168.1.77");
        assert(ev.orig_dst == "1.1.1.1");
        assert(ev.orig_sport == 54321);
        assert(ev.orig_dport == 443);
        assert(ev.reply_src == "1.1.1.1");
        assert(ev.reply_dst == "203.0.113.5");
        assert(ev.orig_packets == 12);
        assert(ev.orig_bytes == 2400);
        assert(ev.reply_packets == 18);
        assert(ev.reply_bytes == 19200);
        assert(ev.mark == 0x00030000u);
    }

    // 2) IPv6 UDP packet
    {
        std::vector<uint8_t> ip_attrs;
        struct in6_addr src6{}, dst6{};
        ::inet_pton(AF_INET6, "fd00::10", &src6);
        ::inet_pton(AF_INET6, "2606:4700:4700::1111", &dst6);
        append_nla(ip_attrs, CTA_IP_V6_SRC, &src6, 16);
        append_nla(ip_attrs, CTA_IP_V6_DST, &dst6, 16);

        std::vector<uint8_t> proto_attrs;
        uint8_t pnum = 17;
        uint16_t sp_be = htons(41111), dp_be = htons(53);
        append_nla(proto_attrs, CTA_PROTO_NUM, &pnum, 1);
        append_nla(proto_attrs, CTA_PROTO_SRC_PORT, &sp_be, 2);
        append_nla(proto_attrs, CTA_PROTO_DST_PORT, &dp_be, 2);

        std::vector<uint8_t> tuple_orig;
        append_nla(tuple_orig, CTA_TUPLE_IP | NLA_F_NESTED, ip_attrs.data(), ip_attrs.size());
        append_nla(tuple_orig, CTA_TUPLE_PROTO | NLA_F_NESTED, proto_attrs.data(), proto_attrs.size());

        std::vector<uint8_t> top;
        append_nla(top, CTA_TUPLE_ORIG | NLA_F_NESTED, tuple_orig.data(), tuple_orig.size());
        auto pkt = build_nl_ct_packet(AF_INET6, top);
        assert(sm::CtNetlinkMonitor::parse_ctnetlink_msg(pkt.data(), pkt.size(), ev));
        assert(ev.l3 == "ipv6");
        assert(ev.proto == "udp");
        assert(ev.orig_src == "fd00::10");
        assert(ev.orig_dst == "2606:4700:4700::1111");
        assert(ev.orig_sport == 41111);
        assert(ev.orig_dport == 53);
    }

    std::printf("[PASS] test_ctnetlink_parser\n");
}

void test_history_store() {
    assert(sm::CollectorEngine::map_history_bin_path("/tmp/observatory_history.json") == "/tmp/observatory_history.bin");
    assert(sm::CollectorEngine::map_history_bin_path("/etc/sm_hist.bin") == "/etc/sm_hist.bin");
    assert(sm::CollectorEngine::map_history_bin_path("/var/bad/../hist.json") == "/tmp/observatory_history.bin");

    std::string bin_path = "/tmp/sm_test_hist_" + std::to_string(::getpid()) + ".bin";
    ::unlink(bin_path.c_str());

    const int64_t base_sec = 1700000400;  // aligned to 300s
    {
        sm::HistoryStore hs(bin_path);
        sm::ClientEntry ce;
        ce.ip = "192.168.1.50";
        ce.name = "workstation";
        ce.down_bytes = 8000;
        ce.up_bytes = 2000;

        sm::ConntrackFlow fl;
        fl.id = "tcp:192.168.1.50:50001->1.1.1.1:443";
        fl.client_ip = "192.168.1.50";
        fl.client_name = "workstation";
        fl.egress_dev = "eth1";
        fl.domain = "example.com";
        fl.down_bytes = 8000;
        fl.up_bytes = 2000;

        hs.record_sample(base_sec, 10000, 2500, {ce}, {fl});
        assert(hs.flush_if_due(base_sec, true));
    }

    // Load back from binary file and verify JSON schema v2
    {
        sm::HistoryStore hs_load(bin_path);
        assert(hs_load.load());
        std::string j = hs_load.build_history_json("1h", base_sec + 10);
        assert(j.find("\"schema_version\":2") != std::string::npos);
        assert(j.find("\"storage\":\"daemon_bin_ring\"") != std::string::npos);
        assert(j.find("\"total_rx_bytes\":10000") != std::string::npos);
        assert(j.find("\"total_tx_bytes\":2500") != std::string::npos);
        assert(j.find("example.com") != std::string::npos);
        assert(j.find("workstation") != std::string::npos);
        assert(j.find("eth1") != std::string::npos);
    }

    // Wrap-around past kMaxBuckets5m (288) & range cutoffs (1h / 24h / 7d)
    {
        sm::HistoryStore hs_wrap(bin_path);
        for (int i = 0; i < 310; ++i) {
            hs_wrap.record_sample(base_sec + static_cast<int64_t>(i) * 300, 100, 50, {}, {});
        }
        assert(hs_wrap.flush_if_due(base_sec + 310 * 300, true));
        const int64_t last_ts = base_sec + 309 * 300;
        std::string j1h = hs_wrap.build_history_json("1h", last_ts);
        std::string j24 = hs_wrap.build_history_json("24h", last_ts);
        std::string j7d = hs_wrap.build_history_json("7d", last_ts);
        assert(j1h.find("\"total_rx_bytes\":1200") != std::string::npos);   // 12 x 5m buckets
        assert(j24.find("\"bucket_sec\":3600") != std::string::npos);
        assert(j7d.find("\"total_rx_bytes\":31000") != std::string::npos);  // all 310 samples in 1d ring
    }

    // CRC corruption fallback must recover gracefully
    {
        FILE* f = std::fopen(bin_path.c_str(), "r+b");
        assert(f != nullptr);
        assert(std::fseek(f, 20, SEEK_SET) == 0);
        int ch = std::fgetc(f);
        assert(ch != EOF);
        assert(std::fseek(f, 20, SEEK_SET) == 0);
        std::fputc(ch ^ 0xFF, f);
        std::fclose(f);

        sm::HistoryStore hs_bad(bin_path);
        assert(!hs_bad.load());
        std::string j_empty = hs_bad.build_history_json("1h", base_sec);
        assert(j_empty.find("\"total_rx_bytes\":0") != std::string::npos);
    }

    ::unlink(bin_path.c_str());
    std::printf("[PASS] test_history_store\n");
}

void test_alert_engine() {
    sm::AlertEngine ae;
    sm::AlertConfig cfg;
    cfg.enabled = true;
    cfg.syslog_enabled = false;
    cfg.webhook_url = "";
    cfg.wan_down = true;
    cfg.new_client = true;
    cfg.doh_threshold = 3;
    cfg.rtt_threshold_ms = 100;
    cfg.ct_pct_threshold = 80;
    cfg.cooldown_sec = 60;
    ae.configure(cfg);

    sm::FastSnapshot fast;
    fast.wan_iface = "eth1";
    sm::IfaceFastStats wan;
    wan.name = "eth1";
    wan.role = "wan";
    wan.state = "up";
    fast.interfaces.push_back(wan);
    fast.router.conntrack_count = 10;
    fast.router.conntrack_max = 100;

    sm::ConntrackSnapshot ct;
    sm::ClientEntry c1;
    c1.ip = "192.168.1.50";
    c1.mac = "aa:bb:cc:dd:ee:01";
    c1.name = "laptop";
    ct.clients.push_back(c1);

    // Tick 1: baseline (no alerts)
    auto e1 = ae.evaluate(1000000, fast, ct, 20.0);
    assert(e1.empty());

    // Tick 2: trigger 4 rules immediately; a single high-RTT probe sample must not alert
    fast.interfaces[0].state = "down";
    fast.router.conntrack_count = 85;
    ct.summary.dot_doh_flows = 2;
    ct.summary.ext_dns53_flows = 1;
    sm::ClientEntry c2;
    c2.ip = "192.168.1.51";
    c2.mac = "aa:bb:cc:dd:ee:02";
    c2.name = "phone";
    ct.clients.push_back(c2);

    auto e2 = ae.evaluate(1005000, fast, ct, 180.0, 1005000);
    assert(e2.size() == 4);
    for (const auto& a : e2) assert(a.rule != "high_rtt");
    assert(ae.active_unacked_count() == 4);

    // Re-evaluating the same cached probe sample must not confirm high RTT
    assert(ae.evaluate(1006000, fast, ct, 180.0, 1005000).empty());
    assert(ae.active_unacked_count() == 4);

    // A second fresh over-threshold probe confirms sustained high RTT
    auto e3 = ae.evaluate(1020000, fast, ct, 180.0, 1020000);
    assert(e3.size() == 1);
    assert(e3[0].rule == "high_rtt");
    assert(e3[0].severity == "warning");
    assert(ae.active_unacked_count() == 5);

    // Tick 3: recover and immediately re-trigger within cooldown -> must be suppressed
    fast.interfaces[0].state = "up";
    fast.router.conntrack_count = 10;
    ct.summary.dot_doh_flows = 0;
    ct.summary.ext_dns53_flows = 0;
    assert(ae.evaluate(1021000, fast, ct, 10.0, 1021000).empty());

    fast.interfaces[0].state = "down";
    fast.router.conntrack_count = 90;
    ct.summary.dot_doh_flows = 4;
    // Two fresh high samples rebuild the streak, but cooldown still suppresses emission
    assert(ae.evaluate(1022000, fast, ct, 200.0, 1022000).empty());
    assert(ae.evaluate(1023000, fast, ct, 200.0, 1023000).empty());

    // Ack one alert & check JSON (and verify zero Telegram)
    uint64_t first_id = e2.front().id;
    assert(ae.ack(first_id));
    assert(ae.active_unacked_count() == 4);
    std::string aj = ae.build_alerts_json();
    assert(aj.find("\"schema_version\":2") != std::string::npos);
    assert(aj.find("\"unacked\":4") != std::string::npos);
    std::string aj_low = sm::to_lower_ascii(aj);
    assert(aj_low.find("telegram") == std::string::npos);

    ae.clear();
    assert(ae.active_unacked_count() == 0);
    std::printf("[PASS] test_alert_engine\n");
}

void test_high_rtt_confirmation() {
    sm::AlertEngine ae;
    sm::AlertConfig cfg;
    cfg.enabled = true;
    cfg.syslog_enabled = false;
    cfg.webhook_url = "";
    cfg.wan_down = false;
    cfg.new_client = false;
    cfg.doh_threshold = 1000000;
    cfg.rtt_threshold_ms = 150;
    cfg.ct_pct_threshold = 100;
    cfg.cooldown_sec = 60;
    ae.configure(cfg);

    sm::FastSnapshot fast;
    fast.wan_iface = "eth1";
    sm::IfaceFastStats wan;
    wan.name = "eth1";
    wan.role = "wan";
    wan.state = "up";
    fast.interfaces.push_back(wan);
    fast.router.conntrack_count = 1;
    fast.router.conntrack_max = 100;
    sm::ConntrackSnapshot ct;

    // A single transient spike under heavy WAN load must not alert
    assert(ae.evaluate(2000000, fast, ct, 243.9, 2000000).empty());
    // Cached re-evaluations of the same probe sample do not confirm the spike
    assert(ae.evaluate(2001000, fast, ct, 243.9, 2000000).empty());
    assert(ae.evaluate(2002000, fast, ct, 243.9, 2000000).empty());
    // A below-threshold fresh sample resets the streak
    assert(ae.evaluate(2002500, fast, ct, 20.0, 2002500).empty());
    // Invalid probe samples neither advance nor consume their timestamp
    assert(ae.evaluate(2003000, fast, ct, -1.0, 2003000).empty());
    assert(ae.evaluate(2003000, fast, ct, 243.9, 2003000).empty());
    // Same timestamp again (cached value) does not advance the streak
    assert(ae.evaluate(2004000, fast, ct, 243.9, 2003000).empty());
    // Next fresh over-threshold probe confirms sustained elevation
    auto e = ae.evaluate(2010000, fast, ct, 243.9, 2010000);
    assert(e.size() == 1);
    assert(e[0].rule == "high_rtt");
    assert(e[0].severity == "warning");
    // 15% hysteresis band keeps the condition active without re-alerting
    assert(ae.evaluate(2015000, fast, ct, 130.0, 2015000).empty());
    assert(ae.active_unacked_count() == 1);

    // Extreme single spike still needs confirmation; then escalates to error
    ae.clear();
    assert(ae.evaluate(2020000, fast, ct, 310.0, 2020000).empty());
    auto e2 = ae.evaluate(2030000, fast, ct, 310.0, 2030000);
    assert(e2.size() == 1);
    assert(e2[0].rule == "high_rtt");
    assert(e2[0].severity == "error");
    std::printf("[PASS] test_high_rtt_confirmation\n");
}

void test_ebpf_and_netlink_enrichment() {
    sm::EbpfReader ebpf("/nonexistent/sm_bpf_test_dir");
    assert(!ebpf.probe());
    assert(!ebpf.available());

    ebpf.inject_mock_for_test(
        {sm::EbpfMacCounter{"aa:bb:cc:dd:ee:01", 50000, 12000, 50, 20}},
        {sm::EbpfSniEntry{"192.168.1.50", "93.184.216.34", 443, "sni.example.org"}},
        sm::EbpfDnsStats{10, 2, 5000000, 5});
    assert(ebpf.available());
    assert(ebpf.read_mac_counters().size() == 1);
    assert(ebpf.read_sni_entries().size() == 1);
    assert(ebpf.read_dns_stats().has_value());

    sm::FastSnapshot fast;
    fast.local_ips = {"192.168.1.1", "203.0.113.5", "127.0.0.1"};
    fast.wan_iface = "eth1";
    fast.wan_ifaces = {"eth1"};
    fast.lan_subnets = sm::ProcNetCollector::parse_proc_net_route_subnets(
        "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\n"
        "br-lan\t0001A8C0\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0\n");

    std::unordered_map<std::string, sm::ConntrackCollector::HostIdentity> ids;
    ids["192.168.1.50"] = sm::ConntrackCollector::HostIdentity{"192.168.1.50", "aa:bb:cc:dd:ee:01", "laptop", "br-lan", true, true};

    sm::DnsLogCollector dns;
    const char* ct_raw =
        "ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.1.50 dst=93.184.216.34 sport=55555 dport=443 "
        "packets=10 bytes=1000 src=93.184.216.34 dst=203.0.113.5 sport=443 dport=55555 packets=12 bytes=4000 [ASSURED]\n";

    auto snap = sm::ConntrackCollector::collect_with_inputs(
        ct_raw, fast, dns, ids, {}, {}, false, "", 0, 0.0, 0.0, 1000, 1000, 1.0);
    snap.summary.ctnetlink_active = true;
    snap.summary.ctnetlink_events = 7;
    snap.summary.ebpf_active = true;

    sm::ClosedFlowEvent closed;
    closed.ts_ms = 1000;
    closed.l3 = "ipv4";
    closed.proto = "udp";
    closed.orig_src = "192.168.1.50";
    closed.orig_dst = "1.1.1.1";
    closed.orig_sport = 55556;
    closed.orig_dport = 443;
    closed.orig_bytes = 1234;
    closed.reply_bytes = 5678;

    std::unordered_map<std::string, sm::ConntrackCollector::FlowPrev> prev_macs;
    sm::ConntrackCollector::merge_netlink_and_ebpf(
        snap, fast, dns, ids, {}, {closed},
        ebpf.read_mac_counters(), ebpf.read_sni_entries(),
        1.0, nullptr, &prev_macs, 250);

    bool saw_sni = false;
    bool saw_closed = false;
    for (const auto& f : snap.flows) {
        if (f.orig_dst == "93.184.216.34") {
            assert(f.domain == "sni.example.org");
            assert(f.attr_source == "ebpf_sni");
            saw_sni = true;
        }
        if (f.orig_dst == "1.1.1.1" && f.state == "CLOSED") {
            saw_closed = true;
        }
    }
    assert(saw_sni);
    assert(saw_closed);

    sm::JsonWriter jw;
    sm::ConntrackCollector::write_conntrack_json(jw, snap);
    std::string cj = jw.take();
    assert(cj.find("\"schema_version\":2") != std::string::npos);
    assert(cj.find("\"ctnetlink_active\":true") != std::string::npos);
    assert(cj.find("\"ebpf_active\":true") != std::string::npos);
    std::printf("[PASS] test_ebpf_and_netlink_enrichment\n");
}

void test_v2_http_and_ws_alerts() {
    assert(std::string_view(sm::UbusClient::backend_name()) == "cli");

    std::string test_sid = "b1b2c3d4e5f60718293a4b5c6d7e8f91";
    MockUbusPathGuard ubus_guard(test_sid);

    sm::HttpWsServer srv("127.0.0.1", 0);
    sm::CollectorEngine eng(srv);
    std::string hist_tmp = "/tmp/sm_test_v2_hist_" + std::to_string(::getpid()) + ".bin";
    ::unlink(hist_tmp.c_str());
    eng.history_store().set_path(hist_tmp);
    eng.set_require_auth(true);
    eng.set_poll_ms(250);
    assert(srv.start());
    uint16_t port = srv.bound_port();
    assert(port != 0);
    eng.start();
    std::thread srv_thread([&]() { srv.run_loop(); });

    // 1) /api/health reports schema_version 2 & engine capabilities
    auto h = sm::http_local_request("127.0.0.1", port, "GET", "/api/health", "", "", 1500);
    assert(h.status == 200);
    assert(h.body.find("\"schema_version\":2") != std::string::npos);
    assert(h.body.find("\"ubus_backend\":\"cli\"") != std::string::npos);
    assert(h.body.find("\"history_backend\":\"daemon_bin_ring\"") != std::string::npos);

    // 2) /api/history & /api/alerts require auth (401)
    assert(sm::http_local_request("127.0.0.1", port, "GET", "/api/history?range=1h", "", "", 1500).status == 401);
    assert(sm::http_local_request("127.0.0.1", port, "GET", "/api/alerts", "", "", 1500).status == 401);

    // 3) Authenticated /api/history, /api/alerts, /api/alerts/ack, /api/alerts/clear, /api/history/clear
    std::string hr = http_exchange_close(port,
        "GET /api/history?range=1h HTTP/1.1\r\n"
        "Host: 127.0.0.1\r\n"
        "X-Session-Id: " + test_sid + "\r\n"
        "Connection: close\r\n\r\n");
    assert(hr.find("200 OK") != std::string::npos);
    assert(hr.find("\"schema_version\":2") != std::string::npos);
    assert(hr.find("\"storage\":\"daemon_bin_ring\"") != std::string::npos);

    std::string ar = http_exchange_close(port,
        "GET /api/alerts HTTP/1.1\r\n"
        "Host: 127.0.0.1\r\n"
        "X-Session-Id: " + test_sid + "\r\n"
        "Connection: close\r\n\r\n");
    assert(ar.find("200 OK") != std::string::npos);
    assert(ar.find("\"schema_version\":2") != std::string::npos);
    assert(ar.find("\"alerts\":[") != std::string::npos);

    std::string ack_bad = http_exchange_close(port,
        "POST /api/alerts/ack HTTP/1.1\r\n"
        "Host: 127.0.0.1\r\n"
        "X-Session-Id: " + test_sid + "\r\n"
        "Content-Type: application/json\r\n"
        "Content-Length: 2\r\n"
        "Connection: close\r\n\r\n{}");
    assert(ack_bad.find("400 Bad Request") != std::string::npos);

    std::string ack_ok = http_exchange_close(port,
        "POST /api/alerts/ack HTTP/1.1\r\n"
        "Host: 127.0.0.1\r\n"
        "X-Session-Id: " + test_sid + "\r\n"
        "Content-Type: application/json\r\n"
        "Content-Length: 8\r\n"
        "Connection: close\r\n\r\n{\"id\":1}");
    assert(ack_ok.find("200 OK") != std::string::npos);
    assert(ack_ok.find("\"schema_version\":2") != std::string::npos);

    std::string a_clr = http_exchange_close(port,
        "POST /api/alerts/clear HTTP/1.1\r\n"
        "Host: 127.0.0.1\r\n"
        "X-Session-Id: " + test_sid + "\r\n"
        "Content-Length: 0\r\n"
        "Connection: close\r\n\r\n");
    assert(a_clr.find("200 OK") != std::string::npos);

    std::string h_clr = http_exchange_close(port,
        "POST /api/history/clear HTTP/1.1\r\n"
        "Host: 127.0.0.1\r\n"
        "X-Session-Id: " + test_sid + "\r\n"
        "Content-Length: 0\r\n"
        "Connection: close\r\n\r\n");
    assert(h_clr.find("200 OK") != std::string::npos);

    // 3b) /api/rpc whitelist & auth checks for firewall and package methods
    {
        auto rpc_post = [&](const std::string& body, bool with_auth) {
            std::string req = "POST /api/rpc HTTP/1.1\r\nHost: 127.0.0.1\r\n";
            if (with_auth) req += "X-Session-Id: " + test_sid + "\r\n";
            req += "Content-Type: application/json\r\nContent-Length: " + std::to_string(body.size()) +
                   "\r\nConnection: close\r\n\r\n" + body;
            return http_exchange_close(port, req);
        };

        std::string r_unauth_get = rpc_post(R"({"method":"getFirewallData","params":{}})", false);
        assert(r_unauth_get.find("401 Unauthorized") != std::string::npos);

        std::string r_unauth_toggle = rpc_post(R"({"method":"toggleFirewallRule","params":{"id":"cfg1","enabled":false}})", false);
        assert(r_unauth_toggle.find("401 Unauthorized") != std::string::npos);

        std::string r_disallowed = rpc_post(R"({"method":"nonExistentMethod","params":{}})", true);
        assert(r_disallowed.find("400 Bad Request") != std::string::npos);
        assert(r_disallowed.find("invalid_rpc_method") != std::string::npos);

        std::string r_fw_get = rpc_post(R"({"method":"getFirewallData","params":{}})", true);
        assert(r_fw_get.find("400 Bad Request") == std::string::npos);
        assert(r_fw_get.find("invalid_rpc_method") == std::string::npos);
        assert(r_fw_get.find("401 Unauthorized") == std::string::npos);

        std::string r_fw_toggle = rpc_post(R"({"method":"toggleFirewallRule","params":{"id":"cfg1","enabled":false}})", true);
        assert(r_fw_toggle.find("400 Bad Request") == std::string::npos);
        assert(r_fw_toggle.find("invalid_rpc_method") == std::string::npos);
        assert(r_fw_toggle.find("401 Unauthorized") == std::string::npos);

        std::string r_unauth_remove = rpc_post(R"({"method":"removeSystemPackages","params":{"packages":["tc-tiny"]}})", false);
        assert(r_unauth_remove.find("401 Unauthorized") != std::string::npos);

        std::string r_remove = rpc_post(R"({"method":"removeSystemPackages","params":{"packages":["tc-tiny"]}})", true);
        assert(r_remove.find("400 Bad Request") == std::string::npos);
        assert(r_remove.find("invalid_rpc_method") == std::string::npos);
        assert(r_remove.find("401 Unauthorized") == std::string::npos);
    }

    // 4) WS subscribe(["alerts"]) delivers WS_CH_ALERTS while filtering WS_CH_FAST
    {
        sm::UniqueFd fd(::socket(AF_INET, SOCK_STREAM, 0));
        assert(static_cast<bool>(fd));
        sockaddr_in sa{};
        sa.sin_family = AF_INET;
        sa.sin_port = htons(port);
        ::inet_pton(AF_INET, "127.0.0.1", &sa.sin_addr);
        assert(::connect(fd.get(), reinterpret_cast<sockaddr*>(&sa), sizeof(sa)) == 0);

        std::string ws_req =
            "GET /ws?session=" + test_sid + " HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n";
        assert(::send(fd.get(), ws_req.c_str(), ws_req.size(), 0) > 0);

        std::string rx_buf;
        size_t hdr_end = std::string::npos;
        int64_t dl = sm::now_steady_ms() + 2000;
        while (sm::now_steady_ms() < dl) {
            hdr_end = rx_buf.find("\r\n\r\n");
            if (hdr_end != std::string::npos) break;
            struct pollfd pfd{fd.get(), POLLIN, 0};
            if (::poll(&pfd, 1, 200) > 0) {
                char buf[8192];
                ssize_t n = ::recv(fd.get(), buf, sizeof(buf), 0);
                if (n > 0) rx_buf.append(buf, static_cast<size_t>(n));
            }
        }
        assert(hdr_end != std::string::npos);
        rx_buf.erase(0, hdr_end + 4);

        std::string payload;
        assert(ws_read_next_text_frame(fd.get(), rx_buf, payload, 2000));
        assert(payload.find("\"type\":\"hello\"") != std::string::npos);
        assert(payload.find("\"schema_version\":2") != std::string::npos);

        ws_send_masked_text(fd.get(), R"({"cmd":"subscribe","channels":["alerts"]})");
        for (int i = 0; i < 40 && srv.active_ws_channels() != sm::WS_CH_ALERTS; ++i) {
            ::usleep(25000);
        }
        assert(srv.active_ws_channels() == sm::WS_CH_ALERTS);

        while (ws_read_next_text_frame(fd.get(), rx_buf, payload, 40)) {}
        srv.broadcast_channel(sm::WS_CH_FAST, R"({"type":"fast_drop_me"})");
        srv.broadcast_channel(sm::WS_CH_ALERTS, R"({"type":"alerts","schema_version":2,"unacked":1,"alerts":[]})");

        bool saw_alert = false;
        bool saw_fast = false;
        int64_t wait_until = sm::now_steady_ms() + 500;
        while (sm::now_steady_ms() < wait_until) {
            if (!ws_read_next_text_frame(fd.get(), rx_buf, payload, 100)) continue;
            if (payload.find("\"type\":\"alerts\"") != std::string::npos) saw_alert = true;
            if (payload.find("fast_drop_me") != std::string::npos) saw_fast = true;
        }
        assert(saw_alert);
        assert(!saw_fast);
    }

    eng.stop();
    srv.stop();
    srv_thread.join();
    ::unlink(hist_tmp.c_str());
    std::printf("[PASS] test_v2_http_and_ws_alerts\n");
}

void test_proxy_api_and_ws_channel() {
    // Pure CIDR, URL-encode & WS_CH_PROXY mask checks
    assert(sm::WS_CH_PROXY == (1u << 5));
    assert(sm::WS_CH_ALL == 0x3Fu);
    assert(sm::parse_ws_channel_mask(R"(["proxy"])") == sm::WS_CH_PROXY);
    assert(sm::parse_ws_channel_mask(R"(["all"])") == sm::WS_CH_ALL);
    assert(sm::ProxyApiClient::match_cidr_v4("10.20.30.40", "10.20.0.0/16,no-resolve"));
    assert(!sm::ProxyApiClient::match_cidr_v4("10.21.0.1", "10.20.0.0/16"));
    assert(sm::ProxyApiClient::match_cidr_v4("1.2.3.4", "0.0.0.0/0"));
    assert(sm::ProxyApiClient::match_cidr_v6("2001:db8::1", "2001:db8::/32"));
    assert(!sm::ProxyApiClient::match_cidr_v6("2001:db9::1", "2001:db8::/32"));
    assert(sm::ProxyApiClient::url_encode("HK Group/1") == "HK%20Group%2F1");

    // Ephemeral loopback mock Clash HTTP server
    sm::UniqueFd lfd(::socket(AF_INET, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0));
    assert(static_cast<bool>(lfd));
    int one = 1;
    ::setsockopt(lfd.get(), SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
    sockaddr_in msa{};
    msa.sin_family = AF_INET;
    msa.sin_port = 0;
    ::inet_pton(AF_INET, "127.0.0.1", &msa.sin_addr);
    assert(::bind(lfd.get(), reinterpret_cast<sockaddr*>(&msa), sizeof(msa)) == 0);
    assert(::listen(lfd.get(), 32) == 0);
    socklen_t mlen = sizeof(msa);
    assert(::getsockname(lfd.get(), reinterpret_cast<sockaddr*>(&msa), &mlen) == 0);
    const uint16_t clash_port = ntohs(msa.sin_port);
    assert(clash_port != 0);

    std::atomic<bool> mock_stop{false};
    std::atomic<int> conn_polls{0};
    std::atomic<bool> providers_404_mode{false};
    std::atomic<bool> logs_404_mode{false};
    std::vector<std::string> seen_requests;
    std::mutex req_mu;

    std::thread mock_thr([&]() {
        std::vector<std::thread> conns;
        while (!mock_stop.load(std::memory_order_acquire)) {
            struct pollfd pfd{lfd.get(), POLLIN, 0};
            if (::poll(&pfd, 1, 50) <= 0) continue;
            int cfd = ::accept4(lfd.get(), nullptr, nullptr, SOCK_CLOEXEC);
            if (cfd < 0) continue;
            conns.emplace_back([&, cfd]() {
                sm::UniqueFd c(cfd);
                std::string raw;
                char buf[4096];
                int64_t dl = sm::now_steady_ms() + 1000;
                size_t hdr_end = std::string::npos;
                size_t clen = 0;
                while (sm::now_steady_ms() < dl) {
                    struct pollfd cp{c.get(), POLLIN, 0};
                    if (::poll(&cp, 1, 50) <= 0) continue;
                    ssize_t r = ::recv(c.get(), buf, sizeof(buf), 0);
                    if (r <= 0) break;
                    raw.append(buf, static_cast<size_t>(r));
                    if (hdr_end == std::string::npos) {
                        hdr_end = raw.find("\r\n\r\n");
                        if (hdr_end != std::string::npos) {
                            std::string low_h = sm::to_lower_ascii(std::string_view(raw.data(), hdr_end));
                            size_t cp_pos = low_h.find("content-length:");
                            if (cp_pos != std::string::npos) {
                                size_t eol = low_h.find("\r\n", cp_pos);
                                if (auto v = sm::parse_u64(low_h.substr(cp_pos + 15, eol - cp_pos - 15))) {
                                    clen = static_cast<size_t>(*v);
                                }
                            }
                        }
                    }
                    if (hdr_end != std::string::npos && raw.size() >= hdr_end + 4 + clen) break;
                }
                if (hdr_end == std::string::npos) return;
                std::string_view hdr(raw.data(), hdr_end);
                size_t le = hdr.find("\r\n");
                std::string_view rline = (le == std::string::npos) ? hdr : hdr.substr(0, le);
                size_t sp1 = rline.find(' ');
                size_t sp2 = (sp1 != std::string_view::npos) ? rline.find(' ', sp1 + 1) : std::string_view::npos;
                if (sp1 == std::string_view::npos || sp2 == std::string_view::npos) return;
                std::string method(rline.substr(0, sp1));
                std::string target(rline.substr(sp1 + 1, sp2 - sp1 - 1));
                std::string body = raw.substr(hdr_end + 4, clen);

                {
                    std::lock_guard<std::mutex> lk(req_mu);
                    seen_requests.push_back(method + " " + target + (body.empty() ? "" : (" " + body)));
                }

                auto send_all = [&](std::string_view s) {
                    size_t off = 0;
                    while (off < s.size()) {
                        ssize_t w = ::send(c.get(), s.data() + off, s.size() - off, MSG_NOSIGNAL);
                        if (w <= 0) break;
                        off += static_cast<size_t>(w);
                    }
                };
                auto reply = [&](int st, const char* reason, std::string_view rbody) {
                    std::string out = "HTTP/1.1 " + std::to_string(st) + " " + reason +
                        "\r\nContent-Type: application/json\r\nContent-Length: " +
                        std::to_string(rbody.size()) + "\r\nConnection: close\r\n\r\n";
                    out.append(rbody);
                    send_all(out);
                };

                if (hdr.find("Authorization: Bearer test_secret_123") == std::string_view::npos) {
                    reply(401, "Unauthorized", R"({"message":"unauthorized"})");
                    return;
                }

                if (method == "GET" && target == "/rules") {
                    reply(200, "OK",
                        R"({"rules":[)"
                        R"({"type":"DOMAIN","payload":"exact.example.com","proxy":"Proxy-Exact"},)"
                        R"({"type":"DOMAIN-SUFFIX","payload":"example.org","proxy":"Proxy-JP"},)"
                        R"({"type":"DOMAIN-KEYWORD","payload":"streaming","proxy":"Proxy-Stream"},)"
                        R"({"type":"RULE-SET","payload":"category-ads","proxy":"REJECT"},)"
                        R"({"type":"IP-CIDR","payload":"10.20.0.0/16,no-resolve","proxy":"DIRECT"},)"
                        R"({"type":"IP-CIDR6","payload":"2001:db8::/32","proxy":"Proxy-V6"},)"
                        R"({"type":"MATCH","payload":"","proxy":"Proxy-Default"})"
                        R"(]})");
                } else if (method == "GET" && target.starts_with("/dns/query")) {
                    if (target.find("name=sub.example.org") != std::string::npos) {
                        reply(200, "OK",
                            R"({"Status":0,"Answer":[{"name":"sub.example.org.","type":1,"TTL":60,"data":"198.18.0.42"}]})");
                    } else {
                        reply(200, "OK",
                            R"({"Status":0,"Answer":[{"name":"clean.test.","type":1,"TTL":60,"data":"93.184.216.34"}]})");
                    }
                } else if (method == "GET" && target == "/providers/proxies") {
                    if (providers_404_mode.load()) {
                        reply(404, "Not Found", R"({"message":"not supported"})");
                    } else {
                        reply(200, "OK",
                            R"({"providers":{"SubOne":{"name":"SubOne","vehicleType":"HTTP","proxies":[{"name":"JP-1"},{"name":"SG-1"}],"updatedAt":"2026-11-19T12:00:00Z","subscriptionInfo":{"Upload":1024,"Download":2048,"Total":10240,"Expire":1800000000}},"LocalFile":{"name":"LocalFile","vehicleType":"File","proxies":[{"name":"Direct"}],"updatedAt":"2026-11-19T11:00:00Z"}}})");
                    }
                } else if (method == "GET" && target == "/providers/rules") {
                    if (providers_404_mode.load()) {
                        reply(404, "Not Found", R"({"message":"not supported"})");
                    } else {
                        reply(200, "OK",
                            R"({"providers":{"ads":{"name":"ads","vehicleType":"HTTP","behavior":"domain","ruleCount":555,"updatedAt":"2026-11-19T12:00:00Z"}}})");
                    }
                } else if (method == "PUT" && target.starts_with("/providers/")) {
                    reply(204, "No Content", "");
                } else if (method == "POST" && (target == "/cache/fakeip/flush" || target == "/cache/dns/flush")) {
                    reply(204, "No Content", "");
                } else if (method == "PUT" && target == "/configs?force=true") {
                    reply(204, "No Content", "");
                } else if (method == "PATCH" && target == "/configs") {
                    reply(204, "No Content", "");
                } else if (method == "PUT" && target.starts_with("/proxies/")) {
                    reply(204, "No Content", "");
                } else if (method == "GET" && target.starts_with("/proxies/") && target.find("/delay") != std::string::npos) {
                    reply(200, "OK", R"({"delay":42})");
                } else if (method == "DELETE" && target.starts_with("/connections")) {
                    reply(204, "No Content", "");
                } else if (method == "GET" && target == "/connections") {
                    int n = conn_polls.fetch_add(1);
                    if (n == 0) {
                        reply(200, "OK", R"({"downloadTotal":10000,"uploadTotal":2000,"connections":[{"id":"c1"},{"id":"c2"}]})");
                    } else {
                        uint64_t dl = 10000 + static_cast<uint64_t>(n) * 100000;
                        uint64_t ul = 2000 + static_cast<uint64_t>(n) * 20000;
                        reply(200, "OK",
                            "{\"downloadTotal\":" + std::to_string(dl) +
                            ",\"uploadTotal\":" + std::to_string(ul) +
                            ",\"connections\":[{\"id\":\"c1\"}]}");
                    }
                } else if (method == "GET" && target.starts_with("/logs")) {
                    if (logs_404_mode.load()) {
                        reply(404, "Not Found", R"({"message":"not found"})");
                    } else {
                        std::string l1 = R"({"type":"info","payload":"[TCP] 192.168.1.50 -> example.org via Proxy-JP"})" "\n";
                        std::string l2 = R"({"type":"error","payload":"[DNS] upstream timeout"})" "\n";
                        auto chunk = [](std::string_view p) {
                            char hex[32];
                            std::snprintf(hex, sizeof(hex), "%zx\r\n", p.size());
                            std::string out(hex);
                            out.append(p);
                            out.append("\r\n");
                            return out;
                        };
                        std::string stream = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n";
                        stream += chunk(l1);
                        stream += chunk(l2);
                        send_all(stream);
                        // Hold stream open briefly to prove 250ms bounded peek never blocks indefinitely
                        for (int i = 0; i < 6 && !mock_stop.load(); ++i) ::usleep(40000);
                    }
                } else {
                    reply(404, "Not Found", R"({"message":"unknown"})");
                }
            });
        }
        for (auto& t : conns) {
            if (t.joinable()) t.join();
        }
    });

    std::string test_sid = "c1b2c3d4e5f60718293a4b5c6d7e8f92";
    MockUbusPathGuard ubus_guard(test_sid);

    sm::HttpWsServer srv("127.0.0.1", 0);
    sm::CollectorEngine eng(srv);
    std::string hist_tmp = "/tmp/sm_test_proxy_hist_" + std::to_string(::getpid()) + ".bin";
    ::unlink(hist_tmp.c_str());
    eng.history_store().set_path(hist_tmp);
    eng.proxy_api().configure("http://127.0.0.1:" + std::to_string(clash_port), "test_secret_123");
    eng.set_require_auth(true);
    eng.set_poll_ms(250);
    assert(srv.start());
    const uint16_t srv_port = srv.bound_port();
    assert(srv_port != 0);
    eng.start();
    std::thread srv_thread([&]() { srv.run_loop(); });

    auto http_auth_get = [&](const std::string& path) {
        return http_exchange_close(srv_port,
            "GET " + path + " HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Session-Id: " + test_sid + "\r\nConnection: close\r\n\r\n");
    };
    auto http_auth_post = [&](const std::string& path, const std::string& body) {
        return http_exchange_close(srv_port,
            "POST " + path + " HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Session-Id: " + test_sid +
            "\r\nContent-Type: application/json\r\nContent-Length: " + std::to_string(body.size()) +
            "\r\nConnection: close\r\n\r\n" + body);
    };

    // 1) Auth gate checks (unauthenticated must return 401)
    assert(sm::http_local_request("127.0.0.1", srv_port, "GET", "/api/proxy/rules", "", "", 1500).status == 401);
    assert(sm::http_local_request("127.0.0.1", srv_port, "POST", "/api/proxy/mode", "", R"({"mode":"rule"})", 1500).status == 401);

    // 2) GET /api/proxy/rules
    {
        std::string r = http_auth_get("/api/proxy/rules");
        assert(r.find("200 OK") != std::string::npos);
        assert(r.find("\"ok\":true") != std::string::npos);
        assert(r.find("\"total\":7") != std::string::npos);
        assert(r.find("Proxy-Exact") != std::string::npos);
    }

    // 3) POST /api/proxy/test-domain: DOMAIN-SUFFIX + FakeIP, IP-CIDR, IP-CIDR6, RULE-SET + MATCH
    {
        std::string r1 = http_auth_post("/api/proxy/test-domain", R"({"target":"sub.example.org","qtype":"A"})");
        assert(r1.find("200 OK") != std::string::npos);
        assert(r1.find("\"match_note\":\"exact\"") != std::string::npos);
        assert(r1.find("Proxy-JP") != std::string::npos);
        assert(r1.find("\"has_fake_ip\":true") != std::string::npos);
        assert(r1.find("198.18.0.42") != std::string::npos);

        std::string r2 = http_auth_post("/api/proxy/test-domain", R"({"target":"10.20.30.40","qtype":"A"})");
        assert(r2.find("\"match_note\":\"exact\"") != std::string::npos);
        assert(r2.find("\"type\":\"IP-CIDR\"") != std::string::npos);
        assert(r2.find("\"status\":\"skipped_ip\"") != std::string::npos);

        std::string r3 = http_auth_post("/api/proxy/test-domain", R"({"target":"2001:db8::99","qtype":"AAAA"})");
        assert(r3.find("\"type\":\"IP-CIDR6\"") != std::string::npos);
        assert(r3.find("Proxy-V6") != std::string::npos);

        std::string r4 = http_auth_post("/api/proxy/test-domain", R"({"target":"clean.test","qtype":"A"})");
        assert(r4.find("\"match_note\":\"ruleset_possible\"") != std::string::npos);
        assert(r4.find("\"possible_rulesets\":[\"category-ads\"]") != std::string::npos);
        assert(r4.find("\"type\":\"MATCH\"") != std::string::npos);
        assert(r4.find("\"has_fake_ip\":false") != std::string::npos);
        assert(r4.find("93.184.216.34") != std::string::npos);

        std::string r5 = http_auth_post("/api/proxy/test-domain", R"({"target":"exact.example.com","qtype":"A"})");
        assert(r5.find("\"type\":\"DOMAIN\"") != std::string::npos);
        assert(r5.find("Proxy-Exact") != std::string::npos);

        std::string r6 = http_auth_post("/api/proxy/test-domain", R"({"target":"my-streaming-app.net","qtype":"A"})");
        assert(r6.find("\"type\":\"DOMAIN-KEYWORD\"") != std::string::npos);
        assert(r6.find("Proxy-Stream") != std::string::npos);
    }

    // 4) GET /api/proxy/providers (+ 404 graceful support)
    {
        std::string r = http_auth_get("/api/proxy/providers");
        assert(r.find("200 OK") != std::string::npos);
        assert(r.find("\"proxy_providers_supported\":true") != std::string::npos);
        assert(r.find("\"rule_providers_supported\":true") != std::string::npos);
        assert(r.find("\"SubOne\"") != std::string::npos);
        assert(r.find("\"total\":10240") != std::string::npos);
        assert(r.find("\"rule_count\":555") != std::string::npos);

        providers_404_mode.store(true);
        std::string r404 = http_auth_get("/api/proxy/providers");
        assert(r404.find("\"ok\":true") != std::string::npos);
        assert(r404.find("\"proxy_providers_supported\":false") != std::string::npos);
        assert(r404.find("\"rule_providers_supported\":false") != std::string::npos);
        providers_404_mode.store(false);
    }

    // 5) POST /api/proxy/provider/update (all -> only HTTP providers updated, not File)
    {
        std::string r = http_auth_post("/api/proxy/provider/update", R"({"kind":"proxies","name":"all"})");
        assert(r.find("200 OK") != std::string::npos);
        assert(r.find("\"ok\":true") != std::string::npos);
        assert(r.find("\"updated\":1") != std::string::npos);
        std::lock_guard<std::mutex> lk(req_mu);
        bool saw_subone = false, saw_local = false;
        for (const auto& s : seen_requests) {
            if (s.find("PUT /providers/proxies/SubOne") != std::string::npos) saw_subone = true;
            if (s.find("PUT /providers/proxies/LocalFile") != std::string::npos) saw_local = true;
        }
        assert(saw_subone);
        assert(!saw_local);
    }

    // 6) POST /api/proxy/maintenance
    {
        std::string r1 = http_auth_post("/api/proxy/maintenance", R"({"action":"flush_fakeip"})");
        assert(r1.find("\"ok\":true") != std::string::npos);
        std::string r2 = http_auth_post("/api/proxy/maintenance", R"({"action":"flush_dns"})");
        assert(r2.find("\"ok\":true") != std::string::npos);
        std::string r3 = http_auth_post("/api/proxy/maintenance", R"({"action":"reload_config"})");
        assert(r3.find("\"ok\":true") != std::string::npos);
    }

    // 7) POST /api/proxy/close-batch + accelerated wrappers (mode/select/delay/close)
    {
        std::string rb = http_auth_post("/api/proxy/close-batch", R"({"ids":["c1","bad/id","c2"]})");
        assert(rb.find("\"ok\":true") != std::string::npos);
        assert(rb.find("\"closed\":2") != std::string::npos);
        assert(rb.find("\"failed\":1") != std::string::npos);
        assert(rb.find("\"total\":3") != std::string::npos);

        std::string rm = http_auth_post("/api/proxy/mode", R"({"mode":"global"})");
        assert(rm.find("\"status\":\"ok\"") != std::string::npos);
        std::string rs = http_auth_post("/api/proxy/select", R"({"group":"Proxy Group","node":"JP-1"})");
        assert(rs.find("\"status\":\"ok\"") != std::string::npos);
        std::string rd = http_auth_post("/api/proxy/delay", R"({"name":"JP-1","timeout":2000})");
        assert(rd.find("\"status\":\"ok\"") != std::string::npos);
        assert(rd.find("\"delay\":42") != std::string::npos);
        std::string rc = http_auth_post("/api/proxy/close", R"({"id":"c1"})");
        assert(rc.find("\"status\":\"ok\"") != std::string::npos);
    }

    // 8) GET /api/proxy/logs (bounded 250ms Clash stream + logread fallback)
    {
        int64_t t0 = sm::now_steady_ms();
        std::string rl = http_auth_get("/api/proxy/logs?level=info&limit=50");
        int64_t dt = sm::now_steady_ms() - t0;
        assert(dt < 1000);
        assert(rl.find("200 OK") != std::string::npos);
        assert(rl.find("\"source\":\"clash_api\"") != std::string::npos);
        assert(rl.find("example.org via Proxy-JP") != std::string::npos);

        logs_404_mode.store(true);
        std::string rfb = http_auth_get("/api/proxy/logs?level=warning&limit=50");
        assert(rfb.find("200 OK") != std::string::npos);
        assert(rfb.find("\"source\":\"logread\"") != std::string::npos);
        logs_404_mode.store(false);
    }

    // 9) GET /api/proxy/live & localhost configure path
    {
        conn_polls.store(0);
        std::string l1 = http_auth_get("/api/proxy/live");
        assert(l1.find("\"ok\":true") != std::string::npos);
        assert(l1.find("\"total_dl_bytes\":10000") != std::string::npos);
        ::usleep(60000);
        std::string l2 = http_auth_get("/api/proxy/live");
        assert(l2.find("\"ok\":true") != std::string::npos);
        assert(l2.find("\"total_dl_bytes\":110000") != std::string::npos);
        assert(l2.find("\"active_connections\":1") != std::string::npos);
        assert(l2.find("\"dl_bps\":0.0") == std::string::npos);

        ::usleep(60000);
        std::string l3 = http_auth_get("/api/proxy/live?include_ring=1");
        assert(l3.find("\"ok\":true") != std::string::npos);
        assert(l3.find("\"ring\":[") != std::string::npos);
        size_t ring_pos = l3.find("\"ring\":[");
        assert(l3.substr(0, ring_pos).find("\"dl_bps\":0.0") == std::string::npos);

        // Verify localhost works cleanly too
        sm::ProxyApiClient local_cli;
        local_cli.configure("http://localhost:" + std::to_string(clash_port), "test_secret_123");
        std::string lr = local_cli.get_rules_json();
        assert(lr.find("\"ok\":true") != std::string::npos);
    }

    // 10) WS_CH_PROXY subscription pushes live proxy_live frames quickly even when poll_ms = 2000
    eng.set_poll_ms(2000);
    {
        sm::UniqueFd fd(::socket(AF_INET, SOCK_STREAM, 0));
        assert(static_cast<bool>(fd));
        sockaddr_in sa{};
        sa.sin_family = AF_INET;
        sa.sin_port = htons(srv_port);
        ::inet_pton(AF_INET, "127.0.0.1", &sa.sin_addr);
        assert(::connect(fd.get(), reinterpret_cast<sockaddr*>(&sa), sizeof(sa)) == 0);

        std::string ws_req =
            "GET /ws?session=" + test_sid + " HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n";
        assert(::send(fd.get(), ws_req.c_str(), ws_req.size(), 0) > 0);

        std::string rx_buf;
        size_t hdr_end = std::string::npos;
        int64_t dl = sm::now_steady_ms() + 2000;
        while (sm::now_steady_ms() < dl) {
            hdr_end = rx_buf.find("\r\n\r\n");
            if (hdr_end != std::string::npos) break;
            struct pollfd pfd{fd.get(), POLLIN, 0};
            if (::poll(&pfd, 1, 100) > 0) {
                char buf[8192];
                ssize_t n = ::recv(fd.get(), buf, sizeof(buf), 0);
                if (n > 0) rx_buf.append(buf, static_cast<size_t>(n));
            }
        }
        assert(hdr_end != std::string::npos);
        rx_buf.erase(0, hdr_end + 4);

        std::string payload;
        assert(ws_read_next_text_frame(fd.get(), rx_buf, payload, 2000));
        assert(payload.find("\"type\":\"hello\"") != std::string::npos);

        ws_send_masked_text(fd.get(), R"({"cmd":"subscribe","channels":["proxy"]})");
        for (int i = 0; i < 40 && srv.active_ws_channels() != sm::WS_CH_PROXY; ++i) {
            ::usleep(25000);
        }
        assert(srv.active_ws_channels() == sm::WS_CH_PROXY);

        bool saw_proxy_live = false;
        int64_t sub_ms = sm::now_steady_ms();
        int64_t wait_until = sub_ms + 1200;
        while (sm::now_steady_ms() < wait_until) {
            if (!ws_read_next_text_frame(fd.get(), rx_buf, payload, 200)) continue;
            if (payload.find("\"type\":\"proxy_live\"") != std::string::npos &&
                payload.find("\"ok\":true") != std::string::npos) {
                saw_proxy_live = true;
                break;
            }
        }
        assert(saw_proxy_live);
    }

    // 11) clash_monitor_enabled: absent/default true, disabled means zero Clash requests,
    //     flag-only updates preserve credentials, and re-enable restores polling.
    {
        sm::ProxyApiClient default_cli;
        assert(default_cli.monitoring_enabled());
        default_cli.configure("http://127.0.0.1:" + std::to_string(clash_port), "test_secret_123");
        assert(default_cli.monitoring_enabled());

        const std::string saved_url = "http://127.0.0.1:" + std::to_string(clash_port);
        eng.apply_set_config_json(R"({"clash_monitor_enabled":false})");
        assert(!eng.proxy_api().monitoring_enabled());
        assert(eng.proxy_api().configured_url() == saved_url);
        assert(eng.proxy_api().configured_secret() == "test_secret_123");

        // Let any request that was already in flight before the toggle finish before sampling counters.
        ::usleep(150000);
        size_t disabled_req_count = 0;
        {
            std::lock_guard<std::mutex> lk(req_mu);
            disabled_req_count = seen_requests.size();
        }
        const int disabled_conn_polls = conn_polls.load();

        std::string disabled_rules = http_auth_get("/api/proxy/rules");
        assert(disabled_rules.find("\"ok\":false") != std::string::npos);
        assert(disabled_rules.find("\"monitoring_enabled\":false") != std::string::npos);
        assert(disabled_rules.find("\"status\":\"disabled\"") != std::string::npos);
        assert(disabled_rules.find("\"total\":0") != std::string::npos);

        std::string disabled_providers = http_auth_get("/api/proxy/providers");
        assert(disabled_providers.find("\"monitoring_enabled\":false") != std::string::npos);
        assert(disabled_providers.find("\"proxy_providers\":[]") != std::string::npos);

        std::string disabled_live = http_auth_get("/api/proxy/live?include_ring=1");
        assert(disabled_live.find("\"ok\":false") != std::string::npos);
        assert(disabled_live.find("\"monitoring_enabled\":false") != std::string::npos);
        assert(disabled_live.find("\"clash_monitor_enabled\":false") != std::string::npos);
        assert(disabled_live.find("\"status\":\"disabled\"") != std::string::npos);
        assert(disabled_live.find("\"total_dl_bytes\":0") != std::string::npos);
        assert(disabled_live.find("\"total_ul_bytes\":0") != std::string::npos);
        assert(disabled_live.find("\"active_connections\":0") != std::string::npos);
        assert(disabled_live.find("\"ring\":[]") != std::string::npos);
        assert(eng.proxy_api().build_live_ring_json().find("\"ring\":[]") != std::string::npos);

        size_t disabled_stream_frames = 0;
        std::stop_source disabled_stream_stop;
        auto disabled_stream_rc = eng.proxy_api().stream_traffic_live(
            disabled_stream_stop.get_token(), [&](std::string&&) { ++disabled_stream_frames; });
        assert(disabled_stream_rc == sm::ProxyApiClient::TrafficStreamStatus::Stopped);
        assert(disabled_stream_frames == 0);

        std::string disabled_proxy = http_auth_post(
            "/api/rpc", R"({"method":"getProxyData","params":{}})");
        assert(disabled_proxy.find("\"monitoring_enabled\":false") != std::string::npos);
        assert(disabled_proxy.find("\"status\":\"disabled\"") != std::string::npos);
        assert(disabled_proxy.find(saved_url) != std::string::npos);
        assert(disabled_proxy.find("\"has_secret\":true") != std::string::npos);

        sm::ConntrackCollector gated_ct;
        gated_ct.configure_clash(saved_url, "test_secret_123", false);
        sm::FastSnapshot empty_fast;
        sm::DnsLogCollector empty_dns;
        auto disabled_snap = gated_ct.collect(empty_fast, empty_dns);
        assert(!disabled_snap.summary.clash_monitor_enabled);
        assert(!disabled_snap.summary.clash_connected);
        assert(disabled_snap.summary.clash_api_host.empty());
        assert(disabled_snap.summary.clash_api_port == 0);
        assert(disabled_snap.summary.clash_up_bps == 0.0);
        assert(disabled_snap.summary.clash_down_bps == 0.0);
        assert(disabled_snap.summary.clash_conns_count == 0);
        sm::JsonWriter disabled_ct_json;
        sm::ConntrackCollector::write_conntrack_json(disabled_ct_json, disabled_snap);
        assert(disabled_ct_json.view().find("\"clash_monitor_enabled\":false") != std::string_view::npos);
        assert(disabled_ct_json.view().find("\"monitoring_enabled\":false") != std::string_view::npos);

        {
            std::lock_guard<std::mutex> lk(req_mu);
            assert(seen_requests.size() == disabled_req_count);
        }
        assert(conn_polls.load() == disabled_conn_polls);

        eng.apply_set_config_json(R"({"clash_monitor_enabled":"true"})");
        assert(eng.proxy_api().monitoring_enabled());
        assert(eng.proxy_api().configured_url() == saved_url);
        assert(eng.proxy_api().configured_secret() == "test_secret_123");
        std::string reenabled_rules = http_auth_get("/api/proxy/rules");
        assert(reenabled_rules.find("\"ok\":true") != std::string::npos);
        assert(reenabled_rules.find("\"total\":7") != std::string::npos);

        gated_ct.configure_clash(saved_url, "test_secret_123");
        auto reenabled_snap = gated_ct.collect(empty_fast, empty_dns);
        assert(reenabled_snap.summary.clash_monitor_enabled);
        assert(reenabled_snap.summary.clash_connected);
        assert(reenabled_snap.summary.clash_api_host == "127.0.0.1");
        assert(reenabled_snap.summary.clash_api_port == clash_port);
        assert(conn_polls.load() > disabled_conn_polls);
        {
            std::lock_guard<std::mutex> lk(req_mu);
            assert(seen_requests.size() > disabled_req_count);
        }
    }

    eng.stop();
    srv.stop();
    srv_thread.join();
    ::unlink(hist_tmp.c_str());
    mock_stop.store(true, std::memory_order_release);
    mock_thr.join();
    std::printf("[PASS] test_proxy_api_and_ws_channel\n");
}

void test_five_bug_fixes_regression() {
    // 1) Bug 2: ConntrackCollector excludes router self, WAN neighbors, multicast/FakeIP, and UNREPLIED phantom scans
    {
        sm::FastSnapshot fast;
        fast.wan_iface = "eth1";
        fast.wan_ifaces.insert("eth1");
        fast.local_ips.insert("192.168.1.1");
        fast.local_ips.insert("203.0.113.10");
        fast.lan_subnets.push_back(sm::Ipv4Subnet{htonl(0xC0A80100u), htonl(0xFFFFFF00u), "br-lan"});  // 192.168.1.0/24

        std::unordered_map<std::string, sm::ConntrackCollector::HostIdentity> ids;
        ids["192.168.1.50"] = sm::ConntrackCollector::HostIdentity{"192.168.1.50", "aa:bb:cc:dd:ee:50", "darya", "br-lan", true, true};
        ids["203.0.113.1"] = sm::ConntrackCollector::HostIdentity{"203.0.113.1", "11:22:33:44:55:66", "", "eth1", true, false};
        ids["192.168.1.1"] = sm::ConntrackCollector::HostIdentity{"192.168.1.1", "00:11:22:33:44:55", "router", "br-lan", true, false};

        std::string ct_raw =
            "ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.1.50 dst=1.1.1.1 sport=51000 dport=443 packets=10 bytes=1200 src=1.1.1.1 dst=203.0.113.10 sport=443 dport=51000 packets=15 bytes=9000 [ASSURED]\n"
            "ipv4     2 tcp      6 119 SYN_SENT src=192.168.1.222 dst=8.8.8.8 sport=42000 dport=443 packets=1 bytes=60 [UNREPLIED] src=8.8.8.8 dst=203.0.113.10 sport=443 dport=42000 packets=0 bytes=0\n"
            "ipv4     2 udp      17 30 src=192.168.1.50 dst=224.0.0.251 sport=5353 dport=5353 packets=2 bytes=200 [UNREPLIED] src=224.0.0.251 dst=192.168.1.50 sport=5353 dport=5353 packets=0 bytes=0\n"
            "ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.1.1 dst=1.1.1.1 sport=40000 dport=443 packets=5 bytes=500 src=1.1.1.1 dst=203.0.113.10 sport=443 dport=40000 packets=5 bytes=500 [ASSURED]\n";

        sm::DnsLogCollector dns;
        auto snap = sm::ConntrackCollector::collect_with_inputs(
            ct_raw, fast, dns, ids, {}, {}, false, "", 0, 0.0, 0.0, 1700000000000LL, 10000, 1.0, nullptr, 100);

        bool found_darya = false;
        for (const auto& c : snap.clients) {
            if (c.ip == "192.168.1.50") found_darya = true;
            assert(c.ip != "192.168.1.222");  // UNREPLIED phantom scan must NOT appear
            assert(c.ip != "203.0.113.1");    // WAN neighbor must NOT appear
            assert(c.ip != "224.0.0.251");    // Multicast must NOT appear
            assert(c.ip != "192.168.1.1");    // Router self must NOT appear as client
            assert(!c.is_router);
        }
        assert(found_darya);
    }

    // 2) Bug 4: DnsLogCollector emits queries_per_min, ip_map_size, noise_count, unique_clients, error_count, dnsmasq_log_precision
    {
        sm::DnsLogCollector dns;
        const int64_t now_s = static_cast<int64_t>(std::time(nullptr));
        struct tm lt{};
        std::time_t tt = static_cast<std::time_t>(now_s);
        ::localtime_r(&tt, &lt);
        char tbuf[16]{};
        std::snprintf(tbuf, sizeof(tbuf), "%02d:%02d:%02d", lt.tm_hour, lt.tm_min, lt.tm_sec);
        std::string ts(tbuf);
        std::string sample =
            "Mon Nov 25 " + ts + " 2026 daemon.info dnsmasq[1234]: 1 192.168.1.50/53001 query[A] example.com from 192.168.1.50\n"
            "Mon Nov 25 " + ts + " 2026 daemon.info dnsmasq[1234]: 1 192.168.1.50/53001 forwarded example.com to 1.1.1.1\n"
            "Mon Nov 25 " + ts + " 2026 daemon.info dnsmasq[1234]: 1 192.168.1.50/53001 reply example.com is 93.184.216.34\n"
            "Mon Nov 25 " + ts + " 2026 daemon.info dnsmasq[1234]: 2 192.168.1.51/53002 query[A] no-such.invalid from 192.168.1.51\n"
            "Mon Nov 25 " + ts + " 2026 daemon.info dnsmasq[1234]: 2 192.168.1.51/53002 reply no-such.invalid is NXDOMAIN\n"
            "Mon Nov 25 " + ts + " 2026 daemon.info dnsmasq[1234]: 3 192.168.1.50/53003 query[A] cached.example.com from 192.168.1.50\n"
            "Mon Nov 25 " + ts + " 2026 daemon.info dnsmasq[1234]: 3 192.168.1.50/53003 cached cached.example.com is 93.184.216.35\n"
            "Mon Nov 25 " + ts + " 2026 daemon.info dnsmasq[1234]: 4 127.0.0.1/53004 query[A] localhost from 127.0.0.1\n";
        dns.ingest_lines_for_test(sample, now_s);
        auto dsnap = dns.poll_and_snapshot();
        assert(dsnap.total_queries == 3);
        assert(dsnap.noise_count == 1);
        assert(dsnap.queries_per_min == 3);
        assert(dsnap.unique_clients == 2);
        assert(dsnap.ip_map_size >= 2);
        assert(dsnap.cached_queries == 1);
        assert(dsnap.nxdomain_queries == 1);
        assert(dsnap.error_count == 1);
        assert(dsnap.dnsmasq_log_precision == "1s");
        sm::JsonWriter jw;
        sm::DnsLogCollector::write_dns_json(jw, dsnap);
        std::string js = jw.take();
        assert(js.find("\"queries_per_min\":3") != std::string::npos);
        assert(js.find("\"error_count\":1") != std::string::npos);
        assert(js.find("\"ip_map_size\":2") != std::string::npos);
        assert(js.find("\"dnsmasq_log_precision\":\"1s\"") != std::string::npos);
    }

    // 3) Bug 3: ProxyApiClient::stream_traffic_live() parses chunked 1Hz /traffic stream and updates live_ring_
    {
        sm::UniqueFd listen_fd(::socket(AF_INET, SOCK_STREAM, 0));
        assert(static_cast<bool>(listen_fd));
        int yes = 1;
        ::setsockopt(listen_fd.get(), SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));
        sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        addr.sin_port = 0;
        assert(::bind(listen_fd.get(), reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0);
        assert(::listen(listen_fd.get(), 4) == 0);
        socklen_t alen = sizeof(addr);
        assert(::getsockname(listen_fd.get(), reinterpret_cast<sockaddr*>(&addr), &alen) == 0);
        uint16_t port = ntohs(addr.sin_port);

        std::atomic<bool> stop_srv{false};
        std::thread srv_thr([&]() {
            while (!stop_srv.load(std::memory_order_acquire)) {
                struct pollfd pfd{listen_fd.get(), POLLIN, 0};
                if (::poll(&pfd, 1, 50) <= 0) continue;
                int cfd = ::accept(listen_fd.get(), nullptr, nullptr);
                if (cfd < 0) continue;
                char rbuf[2048]{};
                ssize_t n = ::recv(cfd, rbuf, sizeof(rbuf) - 1, 0);
                std::string req(rbuf, n > 0 ? static_cast<size_t>(n) : 0);
                if (req.find("GET /traffic") != std::string::npos) {
                    const char* hdr =
                        "HTTP/1.1 200 OK\r\n"
                        "Content-Type: application/json\r\n"
                        "Transfer-Encoding: chunked\r\n\r\n";
                    (void)::send(cfd, hdr, std::strlen(hdr), MSG_NOSIGNAL);
                    std::string line1 = "{\"up\":125000,\"down\":2500000}\n";
                    char ch1[32]{};
                    std::snprintf(ch1, sizeof(ch1), "%zx\r\n", line1.size());
                    std::string f1 = std::string(ch1) + line1 + "\r\n";
                    (void)::send(cfd, f1.data(), f1.size(), MSG_NOSIGNAL);
                    ::usleep(60000);
                    std::string line2 = "{\"up\":250000,\"down\":5000000}\n";
                    char ch2[32]{};
                    std::snprintf(ch2, sizeof(ch2), "%zx\r\n", line2.size());
                    std::string f2 = std::string(ch2) + line2 + "\r\n0\r\n\r\n";
                    (void)::send(cfd, f2.data(), f2.size(), MSG_NOSIGNAL);
                } else if (req.find("GET /connections") != std::string::npos) {
                    std::string body = R"({"downloadTotal":9000000,"uploadTotal":1000000,"connections":[{"id":"c1"}]})";
                    std::string resp = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " +
                                       std::to_string(body.size()) + "\r\nConnection: close\r\n\r\n" + body;
                    (void)::send(cfd, resp.data(), resp.size(), MSG_NOSIGNAL);
                }
                ::close(cfd);
            }
        });

        sm::ProxyApiClient pcli;
        pcli.set_discovered_hint("http://127.0.0.1:" + std::to_string(port));
        std::vector<std::string> frames;
        std::stop_source ss;
        auto st_stream = pcli.stream_traffic_live(ss.get_token(), [&](std::string&& frame) {
            frames.push_back(std::move(frame));
            if (frames.size() >= 2) ss.request_stop();
        });
        stop_srv.store(true, std::memory_order_release);
        srv_thr.join();

        assert(st_stream == sm::ProxyApiClient::TrafficStreamStatus::Stopped ||
               st_stream == sm::ProxyApiClient::TrafficStreamStatus::StalledOrEnded);
        assert(frames.size() >= 2);
        assert(frames[0].find("\"dl_bps\":2500000.0") != std::string::npos);
        assert(frames[0].find("\"ul_bps\":125000.0") != std::string::npos);
        assert(frames[1].find("\"dl_bps\":5000000.0") != std::string::npos);

        // Fresh live_ring_ sample should be served directly by collect_live_json() without double-polling
        bool ok_live = false;
        std::string cached_live = pcli.collect_live_json(&ok_live, true);
        assert(ok_live);
        assert(cached_live.find("\"dl_bps\":5000000.0") != std::string::npos);
        assert(cached_live.find("\"ring\":[") != std::string::npos);
    }

    std::printf("[PASS] test_five_bug_fixes_regression\n");
}

void test_no_static_site_serving() {
    sm::HttpWsServer srv("127.0.0.1", 0);
    assert(srv.start());
    uint16_t port = srv.bound_port();
    assert(port != 0);
    std::thread srv_thread([&]() { srv.run_loop(); });

    const char* paths[] = {
        "/",
        "/index.html",
        "/app.js",
        "/app.css",
        "/luci-static/resources/observatory/fonts/InterVariable.woff2"
    };
    for (const char* p : paths) {
        std::string req = std::string("GET ") + p + " HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\n"
            "Connection: close\r\n\r\n";
        std::string resp = http_exchange_close(port, req);
        assert(resp.find("404 Not Found") != std::string::npos);
        assert(resp.find("{\"ok\":false,\"error\":\"not_found\"}") != std::string::npos);
    }

    srv.stop();
    srv_thread.join();

    std::printf("[PASS] test_no_static_site_serving\n");
}

void test_p0_security_and_bugfixes() {
    // 1) JsonWriter::val_f64(1e100) must not over-read stack buffer and must emit valid JSON
    {
        sm::JsonWriter w;
        w.begin_object();
        w.kv_double("big", 1e100, 2);
        w.kv_double("neg_big", -1e100, 2);
        w.kv_double("nan", std::nan(""), 2);
        w.kv_double("normal", 12.345, 2);
        w.end_object();
        std::string j = w.take();
        assert(j.find("\"big\":1e+100") != std::string::npos);
        assert(j.find("\"neg_big\":-1e+100") != std::string::npos);
        assert(j.find("\"nan\":null") != std::string::npos);
        assert(j.find("\"normal\":12.35") != std::string::npos);
    }

    // 2) is_valid_webhook_url SSRF blocking
    {
        assert(!sm::AlertEngine::is_valid_webhook_url("http://127.0.0.1:8080/hook"));
        assert(!sm::AlertEngine::is_valid_webhook_url("http://127.1.2.3/hook"));
        assert(!sm::AlertEngine::is_valid_webhook_url("http://localhost:9095/hook"));
        assert(!sm::AlertEngine::is_valid_webhook_url("http://[::1]:8080/hook"));
        assert(!sm::AlertEngine::is_valid_webhook_url("http://0.0.0.0/hook"));
        assert(!sm::AlertEngine::is_valid_webhook_url("http://169.254.169.254/latest/meta-data/"));
        assert(!sm::AlertEngine::is_valid_webhook_url("https://[fe80::1]/hook"));
        assert(sm::AlertEngine::is_valid_webhook_url("https://hooks.example.com/alert"));
        assert(sm::AlertEngine::is_valid_webhook_url("http://192.168.1.10:8080/hook"));
    }

    // 3) CRLF rejection in bearer token & https:// rejection in ProxyApiClient
    {
        auto r = sm::http_local_request("127.0.0.1", 1, "GET", "/", "bad\r\nX-Injected: yes", "", 200);
        assert(r.status == 0);

        sm::ProxyApiClient pcli;
        pcli.configure("http://127.0.0.1:9090", "good_secret");
        assert(pcli.has_endpoint());
        assert(pcli.configured_secret() == "good_secret");

        pcli.configure("http://127.0.0.1:9090", "evil\r\nX-Evil: 1");
        assert(pcli.configured_secret().empty());

        pcli.configure("https://127.0.0.1:9090", "sec");
        assert(!pcli.has_endpoint());
    }

    // 4) run_exec_capture enforces deadline when stdout hits max_bytes
    {
        int64_t t0 = sm::now_steady_ms();
        auto res = sm::run_exec_capture(
            {"/bin/sh", "-c", "trap '' PIPE; yes AAAA | head -c 4096; sleep 5"},
            180, 1024);
        int64_t elapsed = sm::now_steady_ms() - t0;
        assert(res.timed_out);
        assert(res.stdout_data.size() == 1024);
        assert(elapsed < 2000);
    }

    // 5) Write-ACL enforcement, handle_perf_reset GET rejection, ws set_poll_ms write-ACL,
    //    apply_set_config_json clash_secret preservation, and login rate-limiting
    {
        const std::string write_sid = "d1b2c3d4e5f60718293a4b5c6d7e8f93";
        const std::string ro_sid    = "e1b2c3d4e5f60718293a4b5c6d7e8f94";
        MockUbusPathGuard ubus_guard(write_sid, ro_sid);

        // Even if a /tmp/luci-sessions/<ro_sid> file exists, ubus access:false must deny writes
        ::mkdir("/tmp/luci-sessions", 0755);
        std::string ro_file = "/tmp/luci-sessions/" + ro_sid;
        if (FILE* f = std::fopen(ro_file.c_str(), "w")) {
            std::fclose(f);
            ::chmod(ro_file.c_str(), 0600);
        }

        sm::HttpWsServer srv("127.0.0.1", 0);
        sm::CollectorEngine eng(srv);
        eng.set_require_auth(true);
        eng.set_poll_ms(250);
        assert(srv.start());
        const uint16_t port = srv.bound_port();
        assert(port != 0);
        eng.start();
        std::thread srv_thread([&]() { srv.run_loop(); });

        // apply_set_config_json preserves clash_secret unless clear_clash_secret=true
        eng.apply_set_config_json(R"({"clash_api_url":"http://127.0.0.1:9090","clash_secret":"s3cr3t"})");
        assert(eng.proxy_api().configured_url() == "http://127.0.0.1:9090");
        assert(eng.proxy_api().configured_secret() == "s3cr3t");

        eng.apply_set_config_json(R"({"clash_api_url":"http://127.0.0.1:9091"})");
        assert(eng.proxy_api().configured_url() == "http://127.0.0.1:9091");
        assert(eng.proxy_api().configured_secret() == "s3cr3t");

        eng.apply_set_config_json(R"({"clash_api_url":"http://127.0.0.1:9092","clash_secret":""})");
        assert(eng.proxy_api().configured_url() == "http://127.0.0.1:9092");
        assert(eng.proxy_api().configured_secret() == "s3cr3t");

        eng.apply_set_config_json(R"({"clash_secret":"s3cr3t_2"})");
        assert(eng.proxy_api().configured_url() == "http://127.0.0.1:9092");
        assert(eng.proxy_api().configured_secret() == "s3cr3t_2");

        eng.apply_set_config_json(R"({"clear_clash_secret":true})");
        assert(eng.proxy_api().configured_url() == "http://127.0.0.1:9092");
        assert(eng.proxy_api().configured_secret().empty());

        // Read-only session can read /api/luci/fast, but CANNOT write /api/perf/reset or /api/alerts/ack
        std::string ro_fast = http_exchange_close(port,
            "GET /api/luci/fast HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Session-Id: " + ro_sid + "\r\nConnection: close\r\n\r\n");
        assert(ro_fast.find("200 OK") != std::string::npos);

        std::string ro_perf = http_exchange_close(port,
            "POST /api/perf/reset HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Session-Id: " + ro_sid + "\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        assert(ro_perf.find("401 Unauthorized") != std::string::npos);

        // handle_perf_reset rejects GET (405) with write session, accepts POST (200)
        std::string wr_perf_get = http_exchange_close(port,
            "GET /api/perf/reset HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Session-Id: " + write_sid + "\r\nConnection: close\r\n\r\n");
        assert(wr_perf_get.find("405 Method Not Allowed") != std::string::npos);

        std::string wr_perf_post = http_exchange_close(port,
            "POST /api/perf/reset HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Session-Id: " + write_sid + "\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        assert(wr_perf_post.find("200 OK") != std::string::npos);

        // WS with write_sid CAN mutate poll_ms via set_poll_ms
        {
            sm::UniqueFd fd(::socket(AF_INET, SOCK_STREAM, 0));
            assert(static_cast<bool>(fd));
            sockaddr_in sa{};
            sa.sin_family = AF_INET;
            sa.sin_port = htons(port);
            ::inet_pton(AF_INET, "127.0.0.1", &sa.sin_addr);
            assert(::connect(fd.get(), reinterpret_cast<sockaddr*>(&sa), sizeof(sa)) == 0);
            std::string ws_req =
                "GET /ws?session=" + write_sid + " HTTP/1.1\r\n"
                "Host: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n";
            assert(::send(fd.get(), ws_req.c_str(), ws_req.size(), 0) > 0);
            std::string rx_buf;
            char buf[8192];
            for (int i = 0; i < 20; ++i) {
                struct pollfd pfd{fd.get(), POLLIN, 0};
                if (::poll(&pfd, 1, 100) > 0) {
                    ssize_t n = ::recv(fd.get(), buf, sizeof(buf), 0);
                    if (n > 0) rx_buf.append(buf, static_cast<size_t>(n));
                    if (rx_buf.find("\"type\":\"hello\"") != std::string::npos) break;
                }
            }
            assert(rx_buf.find("101 Switching Protocols") != std::string::npos);
            ws_send_masked_text(fd.get(), R"({"cmd":"set_poll_ms","poll_ms":600})");
            for (int i = 0; i < 20 && eng.poll_ms() != 600; ++i) {
                ::usleep(20000);
            }
            assert(eng.poll_ms() == 600);
        }

        // Login brute-force rate limiter: 10 failed attempts -> 11th returns 429
        for (int i = 0; i < 10; ++i) {
            auto lr = sm::http_local_request("127.0.0.1", port, "POST", "/api/login", "",
                R"({"username":"root","password":"wrong"})", 1500);
            assert(lr.status == 401);
        }
        auto lr_429 = sm::http_local_request("127.0.0.1", port, "POST", "/api/login", "",
            R"({"username":"root","password":"wrong"})", 1500);
        assert(lr_429.status == 429);

        eng.stop();
        srv.stop();
        srv_thread.join();
        ::unlink(ro_file.c_str());
    }

    std::printf("[PASS] test_p0_security_and_bugfixes\n");
}


// ---- protobuf geo decoder tests ------------------------------------------
namespace geo_pb {
using Buf = std::string;
Buf varint(uint64_t v) {
    Buf o;
    while (v >= 0x80) { o.push_back(static_cast<char>((v & 0x7f) | 0x80)); v >>= 7; }
    o.push_back(static_cast<char>(v));
    return o;
}
Buf fld_varint(uint32_t f, uint64_t v) { return varint(f << 3) + varint(v); }
Buf fld_bytes(uint32_t f, const Buf& b) { return varint((f << 3) | 2) + varint(b.size()) + b; }
Buf domain(uint32_t type, const std::string& val, const std::vector<std::string>& attrs = {}) {
    Buf d = fld_varint(1, type) + fld_bytes(2, val);
    for (const auto& a : attrs) d += fld_bytes(3, fld_bytes(1, a) + fld_varint(2, 1));
    d += fld_varint(9, 7);  // unknown varint
    return d;
}
Buf geosite(const std::string& cc, const std::vector<Buf>& doms) {
    Buf g = fld_bytes(1, cc);
    for (const auto& d : doms) g += fld_bytes(2, d);
    g += fld_bytes(15, "junk");  // unknown len-delimited
    return g;
}
Buf cidr(const std::string& ip, uint32_t prefix) { return fld_bytes(1, ip) + fld_varint(2, prefix); }
Buf geoip(const std::string& cc, const std::vector<Buf>& cidrs) {
    Buf g = fld_bytes(1, cc);
    for (const auto& c : cidrs) g += fld_bytes(2, c);
    return g;
}
Buf list(const std::vector<Buf>& entries) {
    Buf o;
    for (const auto& e : entries) o += fld_bytes(1, e);
    o += varint((20u << 3) | 5) + std::string(4, 'x');   // unknown fixed32
    o += varint((21u << 3) | 1) + std::string(8, 'y');   // unknown fixed64
    return o;
}
std::string write_tmp(const std::string& name, const Buf& b) {
    std::string p = "/tmp/sm_geo_test_" + std::to_string(::getpid()) + "_" + name;
    FILE* f = std::fopen(p.c_str(), "wb");
    assert(f);
    std::fwrite(b.data(), 1, b.size(), f);
    std::fclose(f);
    return p;
}
std::string slurp(const std::string& p) {
    FILE* f = std::fopen(p.c_str(), "rb");
    if (!f) return "";
    std::string s; char buf[4096]; size_t n;
    while ((n = std::fread(buf, 1, sizeof buf, f)) > 0) s.append(buf, n);
    std::fclose(f);
    return s;
}
bool has(const std::string& s, const std::string& sub) { return s.find(sub) != std::string::npos; }
}  // namespace geo_pb

void test_proxy_geo() {
    using namespace geo_pb;
    using sm::proxy_geo::GeoKind;
    const Buf site = list({
        geosite("GOOGLE", {domain(2, "google.com"), domain(3, "www.google.cn", {"cn"}),
                           domain(0, "gstatic"), domain(1, "^g[0-9]\\.example$"),
                           domain(2, "google.com")}),
        geosite("cn", {domain(2, "baidu.com", {"ads", "cn"})}),
        geosite("Apple", {domain(3, "apple.com")}),
    });
    const std::string site_p = write_tmp("geosite.dat", site);
    const std::string noname_p = write_tmp("blob.bin", site);

    std::string r = sm::proxy_geo::inspect_geo_file(site_p);
    {
        struct stat st{};
        assert(::stat(site_p.c_str(), &st) == 0);
        assert(r == "{\"ok\":true,\"kind\":\"geosite\",\"file_size\":" + std::to_string(site.size()) +
                        ",\"mtime\":" + std::to_string(static_cast<long long>(st.st_mtime)) +
                        ",\"tag_count\":3,\"tags\":[{\"tag\":\"Apple\",\"count\":1,\"attrs\":[]},"
                        "{\"tag\":\"cn\",\"count\":1,\"attrs\":[\"ads\",\"cn\"]},"
                        "{\"tag\":\"GOOGLE\",\"count\":5,\"attrs\":[\"cn\"]}]}");
    }
    assert(has(sm::proxy_geo::inspect_geo_file(noname_p), "\"kind\":\"geosite\""));
    assert(has(sm::proxy_geo::inspect_geo_file(site_p, GeoKind::GeoSite), "\"ok\":true"));
    assert(has(sm::proxy_geo::inspect_geo_file(site_p, GeoKind::GeoIP), "\"ok\":false"));

    const std::string v4("\x01\x02\x03\x00", 4);
    std::string v6(16, '\0'); v6[0] = 0x20; v6[1] = 0x01; v6[2] = 0x0d; v6[3] = static_cast<char>(0xb8);
    const Buf ip = list({
        geoip("CN", {cidr(v4, 24), cidr(v6, 32), cidr(v4, 24)}),
        geoip("private", {cidr(std::string("\x0a\x00\x00\x00", 4), 8)}),
    });
    const std::string ip_p = write_tmp("geoip.dat", ip);
    const std::string ip_noname = write_tmp("data2.bin", ip);
    r = sm::proxy_geo::inspect_geo_file(ip_p);
    assert(has(r, "\"kind\":\"geoip\"") && has(r, "\"tag_count\":2"));
    assert(r.find("\"CN\"") < r.find("\"private\""));
    assert(has(r, "{\"tag\":\"CN\",\"count\":3,\"attrs\":[]}"));
    assert(has(r, "\"mtime\":"));
    assert(has(sm::proxy_geo::inspect_geo_file(ip_noname), "\"kind\":\"geoip\""));

    // export geosite
    const std::string out = "/tmp/sm_geo_test_" + std::to_string(::getpid()) + "_out.json";
    r = sm::proxy_geo::export_geo_to_singbox_json(site_p, GeoKind::Auto, "google,nothere", out);
    assert(r == "{\"ok\":true,\"kind\":\"geosite\",\"exported_tags\":[\"google\"],\"missing_tags\":[\"nothere\"],"
                "\"counts\":{\"domain\":1,\"domain_suffix\":1,\"domain_keyword\":1,\"domain_regex\":1,\"ip_cidr\":0},"
                "\"out_path\":\"" + out + "\"}");
    assert(slurp(out) == "{\"version\":3,\"rules\":[{\"domain\":[\"www.google.cn\"],\"domain_suffix\":[\"google.com\"],"
                         "\"domain_keyword\":[\"gstatic\"],\"domain_regex\":[\"^g[0-9]\\\\.example$\"]}]}\n");
    assert(::access((out + ".tmp").c_str(), F_OK) != 0);

    r = sm::proxy_geo::export_geo_to_singbox_json(site_p, GeoKind::GeoSite, "google@cn,cn@ads,apple@zzz", out);
    assert(has(r, "\"exported_tags\":[\"google@cn\",\"cn@ads\"]") && has(r, "\"missing_tags\":[\"apple@zzz\"]"));
    assert(has(r, "\"domain\":1,\"domain_suffix\":1,\"domain_keyword\":0,\"domain_regex\":0"));
    assert(slurp(out) == "{\"version\":3,\"rules\":[{\"domain\":[\"www.google.cn\"],\"domain_suffix\":[\"baidu.com\"]}]}\n");

    // export geoip
    r = sm::proxy_geo::export_geo_to_singbox_json(ip_p, GeoKind::Auto, "cn", out);
    assert(has(r, "\"kind\":\"geoip\"") && has(r, "\"ip_cidr\":2"));
    assert(slurp(out) == "{\"version\":3,\"rules\":[{\"ip_cidr\":[\"1.2.3.0/24\",\"2001:db8::/32\"]}]}\n");

    // all missing -> error
    assert(has(sm::proxy_geo::export_geo_to_singbox_json(site_p, GeoKind::Auto, "zzz", out), "\"ok\":false"));
    assert(has(sm::proxy_geo::export_geo_to_singbox_json(site_p, GeoKind::Auto, "", out), "\"ok\":false"));

    // negative cases
    auto bad = [&](const std::string& nm, const Buf& b, GeoKind k) {
        std::string p = write_tmp(nm, b);
        std::string res = sm::proxy_geo::inspect_geo_file(p, k);
        ::unlink(p.c_str());
        return res;
    };
    assert(has(bad("geosite_a.dat", std::string("\x0a\x80", 2), GeoKind::GeoSite), "\"ok\":false"));          // truncated varint
    assert(has(bad("geosite_b.dat", std::string("\x0a\xff\xff\xff\xff\x0f", 6), GeoKind::GeoSite), "\"ok\":false")); // oversized len
    assert(has(bad("geosite_c.dat", std::string(11, '\xff'), GeoKind::GeoSite), "\"ok\":false"));              // varint overflow
    assert(has(bad("geosite_d.dat", std::string("\x0b", 1), GeoKind::GeoSite), "\"ok\":false"));                // wire type 3
    assert(has(bad("geosite_e.dat", std::string("\x0f", 1), GeoKind::GeoSite), "\"ok\":false"));                // wire type 7
    assert(has(bad("geosite_f.dat", std::string("\x0d\x01\x02", 3), GeoKind::GeoSite), "\"ok\":false"));        // truncated fixed32
    assert(has(bad("geoip_g.dat", list({geoip("XX", {cidr("abc", 8)})}), GeoKind::GeoIP), "invalid CIDR ip length"));
    assert(has(bad("geoip_h.dat", list({geoip("XX", {cidr(v4, 33)})}), GeoKind::GeoIP), "prefix > 32"));
    assert(has(bad("geoip_i.dat", list({geoip("XX", {cidr(v6, 129)})}), GeoKind::GeoIP), "prefix > 128"));
    assert(has(bad("blob_j.bin", std::string("\x01\x02\x03", 3), GeoKind::Auto), "\"ok\":false"));
    // truncation fuzz: every prefix of a valid file must not crash (ASan/UBSan) 
    for (size_t n = 1; n < site.size(); ++n) {
        std::string p = write_tmp("geosite_fz.dat", site.substr(0, n));
        (void)sm::proxy_geo::inspect_geo_file(p, GeoKind::GeoSite);
        ::unlink(p.c_str());
    }
    // byte-flip fuzz
    for (size_t i = 0; i < ip.size(); ++i) {
        Buf m = ip; m[i] = static_cast<char>(m[i] ^ 0xa5);
        std::string p = write_tmp("geoip_fz.dat", m);
        (void)sm::proxy_geo::inspect_geo_file(p);
        ::unlink(p.c_str());
    }
    // empty and missing file
    assert(has(bad("geosite_empty.dat", "", GeoKind::Auto), "\"ok\":false"));
    assert(has(sm::proxy_geo::inspect_geo_file("/nonexistent/geosite.dat"), "\"ok\":false"));
    assert(has(sm::proxy_geo::export_geo_to_singbox_json("/nonexistent/geoip.dat", GeoKind::Auto, "cn", out), "\"ok\":false"));

    // ---- preview_geo_tag -------------------------------------------------
    r = sm::proxy_geo::preview_geo_tag(site_p, GeoKind::Auto, "google");
    assert(r == "{\"ok\":true,\"kind\":\"geosite\",\"tag\":\"google\",\"total\":5,\"truncated\":false,\"limit\":200,"
                "\"items\":[{\"type\":\"domain\",\"value\":\"google.com\",\"attrs\":[]},"
                "{\"type\":\"full\",\"value\":\"www.google.cn\",\"attrs\":[\"cn\"]},"
                "{\"type\":\"keyword\",\"value\":\"gstatic\",\"attrs\":[]},"
                "{\"type\":\"regex\",\"value\":\"^g[0-9]\\\\.example$\",\"attrs\":[]},"
                "{\"type\":\"domain\",\"value\":\"google.com\",\"attrs\":[]}]}");
    r = sm::proxy_geo::preview_geo_tag(site_p, GeoKind::GeoSite, "GOOGLE", 2);
    assert(has(r, "\"total\":5,\"truncated\":true,\"limit\":2"));
    assert(has(r, "\"value\":\"www.google.cn\"") && !has(r, "gstatic"));
    r = sm::proxy_geo::preview_geo_tag(site_p, GeoKind::GeoSite, "google@cn");
    assert(r == "{\"ok\":true,\"kind\":\"geosite\",\"tag\":\"google@cn\",\"total\":1,\"truncated\":false,\"limit\":200,"
                "\"items\":[{\"type\":\"full\",\"value\":\"www.google.cn\",\"attrs\":[\"cn\"]}]}");
    r = sm::proxy_geo::preview_geo_tag(site_p, GeoKind::GeoSite, "cn@ads");
    assert(has(r, "{\"type\":\"domain\",\"value\":\"baidu.com\",\"attrs\":[\"ads\",\"cn\"]}"));
    r = sm::proxy_geo::preview_geo_tag(site_p, GeoKind::GeoSite, "apple@zzz");
    assert(has(r, "\"ok\":true") && has(r, "\"total\":0,\"truncated\":false") && has(r, "\"items\":[]"));
    assert(has(sm::proxy_geo::preview_geo_tag(site_p, GeoKind::GeoSite, "zzz"), "tag not found"));
    assert(has(sm::proxy_geo::preview_geo_tag(site_p, GeoKind::GeoSite, ""), "\"ok\":false"));
    assert(has(sm::proxy_geo::preview_geo_tag(site_p, GeoKind::GeoSite, "a,b"), "\"ok\":false"));
    // limit clamping: 0 -> 1, huge -> 1000
    assert(has(sm::proxy_geo::preview_geo_tag(site_p, GeoKind::GeoSite, "google", 0), "\"limit\":1,"));
    assert(has(sm::proxy_geo::preview_geo_tag(site_p, GeoKind::GeoSite, "google", 999999), "\"limit\":1000,"));
    r = sm::proxy_geo::preview_geo_tag(ip_p, GeoKind::Auto, "cn", 2);
    assert(r == "{\"ok\":true,\"kind\":\"geoip\",\"tag\":\"cn\",\"total\":3,\"truncated\":true,\"limit\":2,"
                "\"items\":[{\"type\":\"cidr\",\"value\":\"1.2.3.0/24\",\"attrs\":[]},"
                "{\"type\":\"cidr\",\"value\":\"2001:db8::/32\",\"attrs\":[]}]}");
    assert(has(sm::proxy_geo::preview_geo_tag(ip_p, GeoKind::GeoIP, "cn@x"), "only supported for geosite"));
    assert(has(sm::proxy_geo::preview_geo_tag("/nonexistent/geoip.dat", GeoKind::Auto, "cn"), "\"ok\":false"));

    // ---- match_geo_target: geosite ----------------------------------------
    auto m = [&](const std::string& tags, const std::string& t) {
        return sm::proxy_geo::match_geo_target(site_p, GeoKind::GeoSite, tags, t);
    };
    r = m("google", "google.com");
    assert(r == "{\"ok\":true,\"kind\":\"geosite\",\"target\":\"google.com\",\"matched\":true,"
                "\"matched_tag\":\"google\",\"matched_rule\":\"domain:google.com\",\"missing_tags\":[]}");
    assert(has(m("google", "Mail.Google.COM."), "\"matched\":true") && has(m("google", "mail.google.com"), "domain:google.com"));
    assert(has(m("google", "notgoogle.com"), "\"matched\":false"));        // suffix must align on a dot
    assert(has(m("google", "www.google.cn"), "full:www.google.cn"));
    assert(has(m("google", "a.www.google.cn"), "\"matched\":false"));      // full is exact only
    assert(has(m("google", "cdn.gstatic.net"), "keyword:gstatic"));
    assert(has(m("google", "g7.example"), "regex:^g[0-9]\\\\.example$"));
    assert(has(m("google", "gx.example"), "\"matched\":false"));
    assert(has(m("google@cn", "google.com"), "\"matched\":false"));        // attr filter excludes root rule
    assert(has(m("google@cn", "www.google.cn"), "\"matched_tag\":\"google@cn\""));
    assert(has(m("cn@ads", "img.baidu.com"), "\"matched\":true"));
    r = m("nothere,apple@zzz,cn", "baidu.com");
    assert(has(r, "\"matched_tag\":\"cn\"") && has(r, "\"missing_tags\":[\"nothere\",\"apple@zzz\"]"));
    assert(has(m("google", "bad domain"), "invalid domain"));
    assert(has(m("", "google.com"), "\"ok\":false"));
    assert(has(m("google", ""), "\"ok\":false"));
    {   // invalid regex must not throw
        const Buf bad_re = list({geosite("x", {domain(1, "([a-z"), domain(3, "ok.example")})});
        const std::string bp = write_tmp("geosite_re.dat", bad_re);
        assert(has(sm::proxy_geo::match_geo_target(bp, GeoKind::GeoSite, "x", "abc.example"), "\"matched\":false"));
        assert(has(sm::proxy_geo::match_geo_target(bp, GeoKind::GeoSite, "x", "ok.example"), "full:ok.example"));
        ::unlink(bp.c_str());
    }

    // ---- match_geo_target: geoip ------------------------------------------
    auto mi = [&](const std::string& tags, const std::string& t) {
        return sm::proxy_geo::match_geo_target(ip_p, GeoKind::Auto, tags, t);
    };
    r = mi("cn", "1.2.3.77");
    assert(r == "{\"ok\":true,\"kind\":\"geoip\",\"target\":\"1.2.3.77\",\"matched\":true,"
                "\"matched_tag\":\"cn\",\"matched_rule\":\"cidr:1.2.3.0/24\",\"missing_tags\":[]}");
    assert(has(mi("cn", "1.2.4.1"), "\"matched\":false"));
    assert(has(mi("cn", "2001:db8:ffff::1"), "cidr:2001:db8::/32"));
    assert(has(mi("cn", "[2001:db8::5]"), "\"matched\":true"));
    assert(has(mi("cn", "2001:db9::1"), "\"matched\":false"));
    assert(has(mi("cn", "::ffff:1.2.3.4"), "cidr:1.2.3.0/24"));              // v4-mapped folds to v4
    assert(has(mi("CN,private", "10.20.30.40"), "\"matched_tag\":\"private\""));
    assert(has(mi("private", "11.0.0.1"), "\"matched\":false"));
    assert(has(mi("cn", "not-an-ip"), "invalid ip address"));
    assert(has(mi("cn@x", "1.2.3.4"), "\"matched\":false"));
    {   // /0 and odd prefix lengths
        const Buf edge = list({geoip("all4", {cidr(std::string("\x00\x00\x00\x00", 4), 0)}),
                               geoip("odd", {cidr(std::string("\xc0\xa8\x80\x00", 4), 17)})});
        const std::string ep = write_tmp("geoip_edge.dat", edge);
        assert(has(sm::proxy_geo::match_geo_target(ep, GeoKind::GeoIP, "all4", "8.8.8.8"), "\"matched\":true"));
        assert(has(sm::proxy_geo::match_geo_target(ep, GeoKind::GeoIP, "all4", "::1"), "\"matched\":false"));
        assert(has(sm::proxy_geo::match_geo_target(ep, GeoKind::GeoIP, "odd", "192.168.255.1"), "\"matched\":true"));
        assert(has(sm::proxy_geo::match_geo_target(ep, GeoKind::GeoIP, "odd", "192.168.127.1"), "\"matched\":false"));
        ::unlink(ep.c_str());
    }
    assert(has(sm::proxy_geo::match_geo_target("/nonexistent/geoip.dat", GeoKind::Auto, "cn", "1.1.1.1"), "\"ok\":false"));
    // fuzz: preview/match/search on every prefix must not crash
    for (size_t n = 1; n < site.size(); ++n) {
        std::string p = write_tmp("geosite_fz2.dat", site.substr(0, n));
        (void)sm::proxy_geo::preview_geo_tag(p, GeoKind::GeoSite, "google", 3);
        (void)sm::proxy_geo::match_geo_target(p, GeoKind::GeoSite, "google,cn@ads", "g1.example");
        (void)sm::proxy_geo::search_geo_file(p, GeoKind::GeoSite, "google", sm::proxy_geo::SearchMode::Substring, false, 10);
        ::unlink(p.c_str());
    }

    // ---- search_geo_file -------------------------------------------------
    using sm::proxy_geo::SearchMode;
    {
        // parse_search_mode
        SearchMode smode = SearchMode::Substring;
        assert(sm::proxy_geo::parse_search_mode("", smode) && smode == SearchMode::Substring);
        assert(sm::proxy_geo::parse_search_mode("substring", smode) && smode == SearchMode::Substring);
        assert(sm::proxy_geo::parse_search_mode("EXACT", smode) && smode == SearchMode::Exact);
        assert(sm::proxy_geo::parse_search_mode("Regex", smode) && smode == SearchMode::Regex);
        assert(sm::proxy_geo::parse_search_mode("match", smode) && smode == SearchMode::Match);
        assert(!sm::proxy_geo::parse_search_mode("bogus", smode));

        // GeoSite substring (case-insensitive)
        r = sm::proxy_geo::search_geo_file(site_p, GeoKind::Auto, "GOOGLE", SearchMode::Substring, false, 50);
        assert(has(r, "\"ok\":true,\"kind\":\"geosite\""));
        assert(has(r, "\"total_matches\":3,\"matched_tags\":1"));
        assert(has(r, "{\"tag\":\"GOOGLE\",\"count\":3,\"samples\":[\"google.com\",\"www.google.cn\"]}"));
        assert(has(r, "\"value\":\"www.google.cn\",\"attrs\":[\"cn\"]"));

        // GeoSite substring (case-sensitive)
        r = sm::proxy_geo::search_geo_file(site_p, GeoKind::GeoSite, "GOOGLE", SearchMode::Substring, true, 50);
        assert(has(r, "\"ok\":true") && has(r, "\"total_matches\":0,\"matched_tags\":0"));

        // GeoSite exact
        r = sm::proxy_geo::search_geo_file(site_p, GeoKind::GeoSite, "www.google.cn", SearchMode::Exact, false, 50);
        assert(has(r, "\"ok\":true") && has(r, "\"total_matches\":1") && has(r, "\"type\":\"full\""));

        // GeoSite regex & invalid regex
        r = sm::proxy_geo::search_geo_file(site_p, GeoKind::GeoSite, "baidu|gstatic", SearchMode::Regex, false, 50);
        assert(has(r, "\"ok\":true") && has(r, "\"total_matches\":2,\"matched_tags\":2"));
        assert(has(sm::proxy_geo::search_geo_file(site_p, GeoKind::GeoSite, "[unclosed", SearchMode::Regex, false, 50), "\"ok\":false"));

        // GeoSite routing match mode (suffix, full, keyword, regex)
        r = sm::proxy_geo::search_geo_file(site_p, GeoKind::GeoSite, "mail.google.com", SearchMode::Match, false, 50);
        assert(has(r, "\"ok\":true") && has(r, "\"mode\":\"match\"") && has(r, "\"matched_tags\":1"));
        assert(has(r, "\"tag\":\"GOOGLE\",\"type\":\"domain\",\"value\":\"google.com\""));
        r = sm::proxy_geo::search_geo_file(site_p, GeoKind::GeoSite, "g7.example", SearchMode::Match, false, 50);
        assert(has(r, "\"ok\":true") && has(r, "\"type\":\"regex\",\"value\":\"^g[0-9]\\\\.example$\""));
        assert(has(sm::proxy_geo::search_geo_file(site_p, GeoKind::GeoSite, "not/a/domain", SearchMode::Match, false, 50), "invalid domain"));

        // Truncation keeps accurate total_matches & matched_tags
        r = sm::proxy_geo::search_geo_file(site_p, GeoKind::GeoSite, "google", SearchMode::Substring, false, 1);
        assert(has(r, "\"limit\":1,\"total_matches\":3,\"matched_tags\":1") && has(r, "\"truncated\":true"));

        // GeoIP: valid IP in substring mode performs bitwise CIDR containment (CN has 2 duplicate 1.2.3.0/24)
        r = sm::proxy_geo::search_geo_file(ip_p, GeoKind::Auto, "1.2.3.42", SearchMode::Substring, false, 50);
        assert(has(r, "\"ok\":true,\"kind\":\"geoip\"") && has(r, "\"total_matches\":2,\"matched_tags\":1"));
        assert(has(r, "\"tag\":\"CN\",\"type\":\"cidr\",\"value\":\"1.2.3.0/24\""));

        // GeoIP: IPv6 containment in match mode
        r = sm::proxy_geo::search_geo_file(ip_p, GeoKind::GeoIP, "2001:db8::abcd", SearchMode::Match, false, 50);
        assert(has(r, "\"ok\":true") && has(r, "\"total_matches\":1") && has(r, "\"value\":\"2001:db8::/32\""));
        assert(has(sm::proxy_geo::search_geo_file(ip_p, GeoKind::GeoIP, "not-an-ip", SearchMode::Match, false, 50), "invalid ip address"));

        // GeoIP: partial string in substring mode
        r = sm::proxy_geo::search_geo_file(ip_p, GeoKind::GeoIP, "10.0.", SearchMode::Substring, false, 50);
        assert(has(r, "\"ok\":true") && has(r, "\"total_matches\":1") && has(r, "\"tag\":\"private\""));

        // GeoIP: exact CIDR canonical match
        r = sm::proxy_geo::search_geo_file(ip_p, GeoKind::GeoIP, "2001:0db8::/32", SearchMode::Exact, false, 50);
        assert(has(r, "\"ok\":true") && has(r, "\"total_matches\":1") && has(r, "\"value\":\"2001:db8::/32\""));

        // Errors: empty query, missing file
        assert(has(sm::proxy_geo::search_geo_file(site_p, GeoKind::Auto, "   "), "\"ok\":false"));
        assert(has(sm::proxy_geo::search_geo_file("/nonexistent/geo.dat", GeoKind::Auto, "google"), "\"ok\":false"));
    }

    for (const auto& p : {site_p, noname_p, ip_p, ip_noname, out}) ::unlink(p.c_str());
    std::printf("[PASS] test_proxy_geo\n");
}

void test_proxy_geo_http_and_watchdog() {
    using namespace geo_pb;

    // 1) HTTP endpoints: /api/proxy/geo/upload & /api/proxy/geo/inspect
    {
        const std::string write_sid = "f1b2c3d4e5f60718293a4b5c6d7e8f95";
        const std::string ro_sid    = "a2b2c3d4e5f60718293a4b5c6d7e8f96";
        MockUbusPathGuard ubus_guard(write_sid, ro_sid);

        sm::HttpWsServer srv("127.0.0.1", 0);
        sm::CollectorEngine eng(srv);
        eng.set_require_auth(true);
        eng.set_poll_ms(250);
        assert(srv.start());
        const uint16_t port = srv.bound_port();
        assert(port != 0);
        eng.start();
        std::thread srv_thread([&]() { srv.run_loop(); });

        const Buf site_dat = list({
            geosite("youtube", {domain(2, "youtube.com"), domain(2, "googlevideo.com")}),
            geosite("discord", {domain(2, "discord.gg")}),
        });
        const std::string fname = "test_upload_" + std::to_string(::getpid()) + ".dat";
        const std::string expected_path = "/tmp/truba_proxy/geo/" + fname;
        ::unlink(expected_path.c_str());

        // 401 when unauthenticated
        std::string r_unauth = http_exchange_close(port,
            "POST /api/proxy/geo/upload?name=" + fname + "&kind=geosite&storage=tmp HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nContent-Length: " + std::to_string(site_dat.size()) + "\r\nConnection: close\r\n\r\n" + site_dat);
        assert(r_unauth.find("401 Unauthorized") != std::string::npos);

        // 403 when authenticated read-only without write ACL
        std::string r_ro = http_exchange_close(port,
            "POST /api/proxy/geo/upload?name=" + fname + "&kind=geosite&storage=tmp HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + ro_sid + "\r\nContent-Length: " + std::to_string(site_dat.size()) + "\r\nConnection: close\r\n\r\n" + site_dat);
        assert(r_ro.find("403 Forbidden") != std::string::npos);

        // 400 on invalid filename / path traversal / disallowed extension / bad storage
        std::string r_trav = http_exchange_close(port,
            "POST /api/proxy/geo/upload?name=..%2Fevil.dat&storage=tmp HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + write_sid + "\r\nContent-Length: " + std::to_string(site_dat.size()) + "\r\nConnection: close\r\n\r\n" + site_dat);
        assert(r_trav.find("400 Bad Request") != std::string::npos);

        std::string r_ext = http_exchange_close(port,
            "POST /api/proxy/geo/upload?name=evil.sh&storage=tmp HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + write_sid + "\r\nContent-Length: 4\r\nConnection: close\r\n\r\ntest");
        assert(r_ext.find("400 Bad Request") != std::string::npos);

        std::string r_stor = http_exchange_close(port,
            "POST /api/proxy/geo/upload?name=" + fname + "&storage=etc HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + write_sid + "\r\nContent-Length: " + std::to_string(site_dat.size()) + "\r\nConnection: close\r\n\r\n" + site_dat);
        assert(r_stor.find("400 Bad Request") != std::string::npos);

        // 200 valid .dat upload to /tmp/truba_proxy/geo/<fname> with embedded inspect counts
        std::string r_ok = http_exchange_close(port,
            "POST /api/proxy/geo/upload?name=" + fname + "&kind=geosite&storage=tmp HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + write_sid + "\r\nContent-Length: " + std::to_string(site_dat.size()) + "\r\nConnection: close\r\n\r\n" + site_dat);
        assert(r_ok.find("200 OK") != std::string::npos);
        assert(r_ok.find("\"ok\":true") != std::string::npos);
        assert(r_ok.find("\"path\":\"" + expected_path + "\"") != std::string::npos);
        assert(r_ok.find("\"ram_path\":\"" + expected_path + "\"") != std::string::npos);
        assert(r_ok.find("\"ram_staged\":true") != std::string::npos);
        assert(r_ok.find("\"inspect\":{\"ok\":true,\"kind\":\"geosite\"") != std::string::npos);
        assert(r_ok.find("\"tag_count\":2") != std::string::npos);
        assert(r_ok.find("{\"tag\":\"youtube\",\"count\":2,\"attrs\":[]}") != std::string::npos);
        assert(::access((expected_path + ".tmp").c_str(), F_OK) != 0);

        // 400 on corrupt .dat upload (must not leave .tmp or overwrite file)
        const std::string bad_dat = "not-a-protobuf-geosite-payload";
        const std::string bad_fname = "test_bad_" + std::to_string(::getpid()) + ".dat";
        const std::string bad_path = "/tmp/truba_proxy/geo/" + bad_fname;
        ::unlink(bad_path.c_str());
        std::string r_bad_dat = http_exchange_close(port,
            "POST /api/proxy/geo/upload?name=" + bad_fname + "&kind=geosite&storage=tmp HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + write_sid + "\r\nContent-Length: " + std::to_string(bad_dat.size()) + "\r\nConnection: close\r\n\r\n" + bad_dat);
        assert(r_bad_dat.find("400 Bad Request") != std::string::npos);
        assert(r_bad_dat.find("invalid_geo_file") != std::string::npos);
        assert(::access(bad_path.c_str(), F_OK) != 0);
        assert(::access((bad_path + ".tmp").c_str(), F_OK) != 0);

        // 400 on invalid .srs magic & 200 on valid .srs magic
        const std::string srs_fname = "test_rs_" + std::to_string(::getpid()) + ".srs";
        const std::string srs_path = "/tmp/truba_proxy/geo/" + srs_fname;
        ::unlink(srs_path.c_str());
        std::string r_bad_srs = http_exchange_close(port,
            "POST /api/proxy/geo/upload?name=" + srs_fname + "&storage=tmp HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + write_sid + "\r\nContent-Length: 4\r\nConnection: close\r\n\r\nNOPE");
        assert(r_bad_srs.find("400 Bad Request") != std::string::npos);
        assert(r_bad_srs.find("invalid_srs_file") != std::string::npos);
        const std::string valid_srs("SRS\x01\x00\x00", 6);
        std::string r_ok_srs = http_exchange_close(port,
            "POST /api/proxy/geo/upload?name=" + srs_fname + "&storage=tmp HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + write_sid + "\r\nContent-Length: " + std::to_string(valid_srs.size()) + "\r\nConnection: close\r\n\r\n" + valid_srs);
        assert(r_ok_srs.find("200 OK") != std::string::npos);
        assert(r_ok_srs.find("\"ram_staged\":true") != std::string::npos);
        ::unlink(srs_path.c_str());

        // 400 on custom storage outside allowlist
        std::string r_bad_custom = http_exchange_close(port,
            "POST /api/proxy/geo/upload?name=" + fname + "&storage=custom&dir=%2Froot%2Fevil HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + write_sid + "\r\nContent-Length: " + std::to_string(site_dat.size()) + "\r\nConnection: close\r\n\r\n" + site_dat);
        assert(r_bad_custom.find("400 Bad Request") != std::string::npos);
        assert(r_bad_custom.find("invalid_custom_dir") != std::string::npos);

        // GET /api/proxy/geo/inspect: 401 unauth
        std::string i_unauth = http_exchange_close(port,
            "GET /api/proxy/geo/inspect?path=%2Ftmp%2Ftruba_proxy%2Fgeo%2F" + fname + "&kind=auto HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nConnection: close\r\n\r\n");
        assert(i_unauth.find("401 Unauthorized") != std::string::npos);

        // GET /api/proxy/geo/inspect: 200 with read-only session on allowlisted path
        std::string i_ok = http_exchange_close(port,
            "GET /api/proxy/geo/inspect?path=%2Ftmp%2Ftruba_proxy%2Fgeo%2F" + fname + "&kind=geosite HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + ro_sid + "\r\nConnection: close\r\n\r\n");
        assert(i_ok.find("200 OK") != std::string::npos);
        assert(i_ok.find("\"ok\":true") != std::string::npos);
        assert(i_ok.find("\"tag_count\":2") != std::string::npos);
        assert(i_ok.find("{\"tag\":\"discord\",\"count\":1,\"attrs\":[]}") != std::string::npos);

        // GET /api/proxy/geo/preview: same auth + path rules as inspect
        std::string p_unauth = http_exchange_close(port,
            "GET /api/proxy/geo/preview?path=%2Ftmp%2Ftruba_proxy%2Fgeo%2F" + fname + "&kind=geosite&tag=youtube HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nConnection: close\r\n\r\n");
        assert(p_unauth.find("401 Unauthorized") != std::string::npos);
        std::string p_ok = http_exchange_close(port,
            "GET /api/proxy/geo/preview?path=%2Ftmp%2Ftruba_proxy%2Fgeo%2F" + fname + "&kind=geosite&tag=youtube&limit=1 HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + ro_sid + "\r\nConnection: close\r\n\r\n");
        assert(p_ok.find("200 OK") != std::string::npos);
        assert(p_ok.find("\"ok\":true") != std::string::npos);
        assert(p_ok.find("\"total\":2,\"truncated\":true,\"limit\":1") != std::string::npos);
        assert(p_ok.find("{\"type\":\"domain\",\"value\":\"youtube.com\",\"attrs\":[]}") != std::string::npos);
        std::string p_trav = http_exchange_close(port,
            "GET /api/proxy/geo/preview?path=%2Ftmp%2Ftruba_proxy%2Fgeo%2F..%2F..%2Fetc%2Fpasswd&tag=x HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + ro_sid + "\r\nConnection: close\r\n\r\n");
        assert(p_trav.find("400 Bad Request") != std::string::npos);
        std::string p_etc = http_exchange_close(port,
            "GET /api/proxy/geo/preview?path=%2Fetc%2Fpasswd&tag=x HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + ro_sid + "\r\nConnection: close\r\n\r\n");
        assert(p_etc.find("400 Bad Request") != std::string::npos);
        std::string p_badtag = http_exchange_close(port,
            "GET /api/proxy/geo/preview?path=%2Ftmp%2Ftruba_proxy%2Fgeo%2F" + fname + "&tag=a%20b HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + ro_sid + "\r\nConnection: close\r\n\r\n");
        assert(p_badtag.find("400 Bad Request") != std::string::npos);
        std::string p_notag = http_exchange_close(port,
            "GET /api/proxy/geo/preview?path=%2Ftmp%2Ftruba_proxy%2Fgeo%2F" + fname + " HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + ro_sid + "\r\nConnection: close\r\n\r\n");
        assert(p_notag.find("400 Bad Request") != std::string::npos);
        std::string p_badlim = http_exchange_close(port,
            "GET /api/proxy/geo/preview?path=%2Ftmp%2Ftruba_proxy%2Fgeo%2F" + fname + "&tag=youtube&limit=0 HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + ro_sid + "\r\nConnection: close\r\n\r\n");
        assert(p_badlim.find("400 Bad Request") != std::string::npos);
        std::string p_post = http_exchange_close(port,
            "POST /api/proxy/geo/preview?path=%2Ftmp%2Ftruba_proxy%2Fgeo%2F" + fname + "&tag=youtube HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + ro_sid + "\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        assert(p_post.find("405") != std::string::npos);

        // GET /api/proxy/geo/search: global search endpoint
        std::string s_unauth = http_exchange_close(port,
            "GET /api/proxy/geo/search?path=%2Ftmp%2Ftruba_proxy%2Fgeo%2F" + fname + "&q=youtube HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nConnection: close\r\n\r\n");
        assert(s_unauth.find("401 Unauthorized") != std::string::npos);
        std::string s_ok = http_exchange_close(port,
            "GET /api/proxy/geo/search?path=%2Ftmp%2Ftruba_proxy%2Fgeo%2F" + fname + "&kind=geosite&q=youtube&mode=substring&limit=10 HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + ro_sid + "\r\nConnection: close\r\n\r\n");
        assert(s_ok.find("200 OK") != std::string::npos);
        assert(s_ok.find("\"ok\":true") != std::string::npos);
        assert(s_ok.find("\"total_matches\":1") != std::string::npos);
        assert(s_ok.find("\"tag\":\"youtube\"") != std::string::npos);
        std::string s_match = http_exchange_close(port,
            "GET /api/proxy/geo/search?path=%2Ftmp%2Ftruba_proxy%2Fgeo%2F" + fname + "&kind=geosite&q=sub.discord.gg&mode=match HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + ro_sid + "\r\nConnection: close\r\n\r\n");
        assert(s_match.find("200 OK") != std::string::npos);
        assert(s_match.find("\"total_matches\":1") != std::string::npos);
        assert(s_match.find("\"tag\":\"discord\"") != std::string::npos);
        std::string s_badmode = http_exchange_close(port,
            "GET /api/proxy/geo/search?path=%2Ftmp%2Ftruba_proxy%2Fgeo%2F" + fname + "&q=youtube&mode=nope HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + ro_sid + "\r\nConnection: close\r\n\r\n");
        assert(s_badmode.find("400 Bad Request") != std::string::npos);
        std::string s_noq = http_exchange_close(port,
            "GET /api/proxy/geo/search?path=%2Ftmp%2Ftruba_proxy%2Fgeo%2F" + fname + " HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + ro_sid + "\r\nConnection: close\r\n\r\n");
        assert(s_noq.find("400 Bad Request") != std::string::npos);
        std::string s_trav = http_exchange_close(port,
            "GET /api/proxy/geo/search?path=%2Fetc%2Fpasswd&q=root HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + ro_sid + "\r\nConnection: close\r\n\r\n");
        assert(s_trav.find("400 Bad Request") != std::string::npos);
        std::string s_post = http_exchange_close(port,
            "POST /api/proxy/geo/search?path=%2Ftmp%2Ftruba_proxy%2Fgeo%2F" + fname + "&q=youtube HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + ro_sid + "\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        assert(s_post.find("405") != std::string::npos);

        // GET /api/proxy/geo/inspect: 400 on traversal or non-allowlisted path
        std::string i_trav = http_exchange_close(port,
            "GET /api/proxy/geo/inspect?path=%2Ftmp%2Ftruba_proxy%2Fgeo%2F..%2F..%2Fetc%2Fpasswd HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + ro_sid + "\r\nConnection: close\r\n\r\n");
        assert(i_trav.find("400 Bad Request") != std::string::npos);

        std::string i_etc = http_exchange_close(port,
            "GET /api/proxy/geo/inspect?path=%2Fetc%2Fpasswd HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\nX-Session-Id: " + ro_sid + "\r\nConnection: close\r\n\r\n");
        assert(i_etc.find("400 Bad Request") != std::string::npos);

        eng.stop();
        srv.stop();
        srv_thread.join();
        ::unlink(expected_path.c_str());
    }

    // 2) TrubaWatchdog UCI parser + state machine + exponential backoff + AlertEngine::emit_external
    {
        const std::string uci_active =
            "config main 'settings'\n"
            "\toption mode 'managed'\n"
            "\toption enabled '1'\n"
            "\toption watchdog_enabled '1'\n";
        const std::string uci_ext =
            "config main 'settings'\n"
            "\toption mode 'external'\n"
            "\toption enabled '1'\n"
            "\toption watchdog_enabled '1'\n";
        const std::string uci_off =
            "config main 'settings'\n"
            "\toption mode 'managed'\n"
            "\toption enabled '1'\n"
            "\toption watchdog_enabled '0'\n";
        assert(sm::TrubaWatchdog::parse_uci_watchdog_active(uci_active));
        assert(!sm::TrubaWatchdog::parse_uci_watchdog_active(uci_ext));
        assert(!sm::TrubaWatchdog::parse_uci_watchdog_active(uci_off));
        assert(!sm::TrubaWatchdog::parse_uci_watchdog_active(""));

        // Self PID is alive; invalid PID is not
        assert(sm::TrubaWatchdog::is_pid_alive(::getpid()));
        assert(!sm::TrubaWatchdog::is_pid_alive(-1));

        sm::TrubaWatchdog wd;
        // 1st dead check: no restart yet
        auto d = wd.evaluate(10000, true, false);
        assert(!d.trigger_restart && d.consecutive_failures == 1);
        // 2nd consecutive dead check: restart #1, cooldown becomes 30s
        d = wd.evaluate(30000, true, false);
        assert(d.trigger_restart && d.consecutive_failures == 2 && d.next_backoff_ms == 30000);
        // 20s later: still within 30s cooldown -> no restart
        d = wd.evaluate(50000, true, false);
        assert(!d.trigger_restart);
        // 30s after restart #1: restart #2, cooldown advances to 60s
        d = wd.evaluate(60000, true, false);
        assert(d.trigger_restart && d.next_backoff_ms == 60000);
        // 50s later: within 60s cooldown -> no restart
        d = wd.evaluate(110000, true, false);
        assert(!d.trigger_restart);
        // 60s after restart #2: restart #3, cooldown advances to 120s
        d = wd.evaluate(120000, true, false);
        assert(d.trigger_restart && d.next_backoff_ms == 120000);
        // 120s after restart #3: restart #4, cooldown advances to 300s
        d = wd.evaluate(240000, true, false);
        assert(d.trigger_restart && d.next_backoff_ms == 300000);
        // 299s later: still in 300s cooldown
        d = wd.evaluate(539000, true, false);
        assert(!d.trigger_restart);
        // 300s after restart #4: restart #5, stays capped at 300s
        d = wd.evaluate(540000, true, false);
        assert(d.trigger_restart && d.next_backoff_ms == 300000);

        // Stays alive across 2 checks -> resets consecutive failures and backoff to 30s
        d = wd.evaluate(560000, true, true);
        assert(!d.trigger_restart && wd.consecutive_failures() == 0);
        d = wd.evaluate(580000, true, true);
        assert(!d.trigger_restart && wd.backoff_index() == 0 && wd.last_restart_ms() == 0);

        // AlertEngine::emit_external records alert
        sm::AlertEngine ae;
        sm::AlertConfig ac;
        ac.enabled = true;
        ac.syslog_enabled = false;
        ae.configure(ac);
        auto item = ae.emit_external(sm::now_wall_ms(), "truba_proxy_crash", "error",
                                     "truba-proxy crashed", "test detail", "truba_proxy", true);
        assert(item.has_value());
        assert(ae.active_unacked_count() == 1);
        assert(ae.build_alerts_json().find("truba_proxy_crash") != std::string::npos);
    }

    std::printf("[PASS] test_proxy_geo_http_and_watchdog\n");
}

void test_wave1_fixes() {
    // 1) ConntrackCollector JSON secret scoping & idle clash_connected + set_discovered_hint
    {
        std::string h, sec;
        uint16_t p = 0;
        const char* sb_no_clash_sec =
            R"({"outbounds":[{"type":"shadowsocks","secret":"wrong_outbound_sec"}],)"
            R"("experimental":{"clash_api":{"external_controller":"127.0.0.1:9090"}}})";
        assert(sm::ConntrackCollector::extract_clash_config_from_json(sb_no_clash_sec, h, p, sec));
        assert(h == "127.0.0.1" && p == 9090 && sec.empty());

        h.clear(); p = 0; sec.clear();
        const char* sb_with_clash_sec =
            R"({"outbounds":[{"type":"shadowsocks","secret":"wrong_outbound_sec"}],)"
            R"("experimental":{"clash_api":{"external_controller":"0.0.0.0:9091","secret":"right_clash_sec"}}})";
        assert(sm::ConntrackCollector::extract_clash_config_from_json(sb_with_clash_sec, h, p, sec));
        assert(h == "127.0.0.1" && p == 9091 && sec == "right_clash_sec");
    }

    // 2) Mock Clash/sing-box HTTP server for idle clash_connected, get_proxy_data_json,
    //    monitoring guards, SSRF checks, vehicleType=URL, sing-box default/logical rules,
    //    WS ticket write ACL, and per-method ACLs (updateProxyProvider / proxyMaintenance).
    sm::UniqueFd listen_fd(::socket(AF_INET, SOCK_STREAM, 0));
    assert(static_cast<bool>(listen_fd));
    int yes = 1;
    ::setsockopt(listen_fd.get(), SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = 0;
    assert(::bind(listen_fd.get(), reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0);
    assert(::listen(listen_fd.get(), 16) == 0);
    socklen_t alen = sizeof(addr);
    assert(::getsockname(listen_fd.get(), reinterpret_cast<sockaddr*>(&addr), &alen) == 0);
    const uint16_t clash_port = ntohs(addr.sin_port);

    std::atomic<bool> stop_mock{false};
    std::atomic<int> mock_hits{0};
    std::atomic<bool> idle_empty_conns{false};
    std::atomic<bool> use_mode_global{false};
    std::mutex req_mu;
    std::vector<std::string> seen_reqs;

    std::thread mock_thr([&]() {
        while (!stop_mock.load(std::memory_order_acquire)) {
            struct pollfd pfd{listen_fd.get(), POLLIN, 0};
            if (::poll(&pfd, 1, 40) <= 0) continue;
            sm::UniqueFd c(::accept(listen_fd.get(), nullptr, nullptr));
            if (!c) continue;
            char buf[4096];
            std::string raw;
            int64_t dl = sm::now_steady_ms() + 1000;
            while (sm::now_steady_ms() < dl) {
                struct pollfd cp{c.get(), POLLIN, 0};
                if (::poll(&cp, 1, 40) <= 0) break;
                ssize_t r = ::recv(c.get(), buf, sizeof(buf), 0);
                if (r <= 0) break;
                raw.append(buf, static_cast<size_t>(r));
                if (raw.find("\r\n\r\n") != std::string::npos) break;
            }
            size_t he = raw.find("\r\n\r\n");
            if (he == std::string::npos) continue;
            std::string_view hdr(raw.data(), he);
            size_t le = hdr.find("\r\n");
            std::string_view rline = (le == std::string::npos) ? hdr : hdr.substr(0, le);
            size_t sp1 = rline.find(' ');
            size_t sp2 = (sp1 != std::string_view::npos) ? rline.find(' ', sp1 + 1) : std::string_view::npos;
            if (sp1 == std::string_view::npos || sp2 == std::string_view::npos) continue;
            std::string method(rline.substr(0, sp1));
            std::string target(rline.substr(sp1 + 1, sp2 - sp1 - 1));
            mock_hits.fetch_add(1);
            {
                std::lock_guard<std::mutex> lk(req_mu);
                seen_reqs.push_back(method + " " + target);
            }
            auto reply = [&](int st, const char* reason, std::string_view body) {
                std::string out = "HTTP/1.1 " + std::to_string(st) + " " + reason +
                    "\r\nContent-Type: application/json\r\nContent-Length: " +
                    std::to_string(body.size()) + "\r\nConnection: close\r\n\r\n";
                out.append(body);
                (void)::send(c.get(), out.data(), out.size(), MSG_NOSIGNAL);
            };
            if (hdr.find("Authorization: Bearer wave1_sec") == std::string_view::npos) {
                reply(401, "Unauthorized", R"({"message":"unauthorized"})");
                continue;
            }
            if (method == "GET" && target == "/connections") {
                if (idle_empty_conns.load()) {
                    reply(200, "OK", R"({"connections":[]})");
                } else {
                    reply(200, "OK",
                        R"({"downloadTotal":50000,"uploadTotal":12000,"memory":4096,)"
                        R"("connections":[{"id":"c1","upload":1000,"download":5000,"rule":"MATCH","rulePayload":"",)"
                        R"("chains":["Node-A","Proxy"],"start":"2026-12-01T10:00:00Z",)"
                        R"("metadata":{"sourceIP":"192.168.1.50","sourcePort":"55555","destinationIP":"1.1.1.1",)"
                        R"("destinationPort":"443","host":"example.com","network":"tcp","type":"HTTP"}}]})");
                }
            } else if (method == "GET" && target == "/proxies") {
                reply(200, "OK",
                    R"({"proxies":{"Proxy":{"type":"Selector","now":"Node-A","all":["Node-A","DIRECT"]},)"
                    R"("Node-A":{"type":"VLESS","history":[{"delay":35}]}}})");
            } else if (method == "GET" && target == "/configs") {
                reply(200, "OK", use_mode_global.load() ? R"({"mode":"global"})" : R"({"mode":"rule"})");
            } else if (method == "GET" && target == "/version") {
                reply(200, "OK", R"({"version":"1.10.0","meta":true})");
            } else if (method == "GET" && target == "/rules") {
                reply(200, "OK",
                    R"({"rules":[)"
                    R"({"type":"default","payload":"rule_set=[geosite-youtube geoip-us]","proxy":"Proxy"},)"
                    R"({"type":"default","payload":"domain=exact.sb.test","proxy":"SB-Exact"},)"
                    R"({"type":"default","payload":"domain_suffix=[.sb-suf.org .alt.org]","proxy":"SB-Suffix"},)"
                    R"({"type":"default","payload":"domain_keyword=sbstream","proxy":"SB-Keyword"},)"
                    R"({"type":"default","payload":"ip_cidr=[10.99.0.0/16 2001:db8:1::/48]","proxy":"SB-CIDR"},)"
                    R"json({"type":"logical","payload":"(clash_mode=rule && domain_suffix=logic-and.net)","proxy":"SB-And"},)json"
                    R"json({"type":"logical","payload":"(domain=or1.net || domain_keyword=or2kw)","proxy":"SB-Or"},)json"
                    R"({"type":"final","payload":"","proxy":"DIRECT"})"
                    R"(]})");
            } else if (method == "GET" && target.starts_with("/dns/query")) {
                reply(404, "Not Found", R"({"message":"not found"})");
            } else if (method == "GET" && target == "/providers/proxies") {
                reply(200, "OK",
                    R"({"providers":{"SubUrl":{"name":"SubUrl","vehicleType":"URL","proxies":[{"name":"A"}]},)"
                    R"("SubHttp":{"name":"SubHttp","vehicleType":"HTTP","proxies":[{"name":"B"}]},)"
                    R"("LocalF":{"name":"LocalF","vehicleType":"File","proxies":[{"name":"C"}]}}})");
            } else if (method == "PUT" && target.starts_with("/providers/")) {
                reply(204, "No Content", "");
            } else if (method == "POST" && target == "/cache/fakeip/flush") {
                reply(204, "No Content", "");
            } else if (method == "GET" && target.starts_with("/proxies/") && target.find("/delay") != std::string::npos) {
                reply(200, "OK", R"({"delay":55})");
            } else {
                reply(404, "Not Found", R"({"message":"unknown"})");
            }
        }
    });

    const std::string clash_url = "http://127.0.0.1:" + std::to_string(clash_port);

    // 2a) ConntrackCollector set_discovered_hint + idle 0-connection clash_connected=true
    {
        idle_empty_conns.store(true);
        sm::ConntrackCollector ct;
        ct.set_discovered_hint(clash_url, "wave1_sec");
        sm::FastSnapshot empty_fast;
        sm::DnsLogCollector empty_dns;
        auto snap = ct.collect(empty_fast, empty_dns);
        assert(snap.summary.clash_monitor_enabled);
        assert(snap.summary.clash_connected);
        assert(snap.summary.clash_conns_count == 0);
        assert(snap.summary.clash_api_host == "127.0.0.1");
        assert(snap.summary.clash_api_port == clash_port);
        idle_empty_conns.store(false);
    }

    // 2b) ProxyApiClient: sing-box default/logical test_domain, vehicleType=URL, SSRF check, monitoring guards
    {
        sm::ProxyApiClient pcli;
        pcli.configure(clash_url, "wave1_sec", true);

        // Sing-box rules matching
        std::string r_ex = pcli.test_domain_json("exact.sb.test", "A");
        assert(r_ex.find("\"ok\":true") != std::string::npos);
        assert(r_ex.find("SB-Exact") != std::string::npos);
        assert(r_ex.find("geosite-youtube") != std::string::npos);

        std::string r_suf = pcli.test_domain_json("sub.sb-suf.org", "A");
        assert(r_suf.find("SB-Suffix") != std::string::npos);

        std::string r_kw = pcli.test_domain_json("cdn-sbstream-01.io", "A");
        assert(r_kw.find("SB-Keyword") != std::string::npos);

        std::string r_v4 = pcli.test_domain_json("10.99.5.6", "A");
        assert(r_v4.find("SB-CIDR") != std::string::npos);

        std::string r_v6 = pcli.test_domain_json("2001:db8:1::9", "AAAA");
        assert(r_v6.find("SB-CIDR") != std::string::npos);

        std::string r_and = pcli.test_domain_json("app.logic-and.net", "A");
        assert(r_and.find("SB-And") != std::string::npos);

        std::string r_or = pcli.test_domain_json("hello-or2kw.dev", "A");
        assert(r_or.find("SB-Or") != std::string::npos);

        std::string r_fb = pcli.test_domain_json("unmatched.example", "A");
        assert(r_fb.find("DIRECT") != std::string::npos);
        assert(r_fb.find("\"match_note\":\"ruleset_possible\"") != std::string::npos);
        assert(r_fb.find("geoip-us") != std::string::npos);

        // vehicleType == "URL" and "HTTP" both updated, File skipped
        std::string r_upd = pcli.update_provider_json("proxies", "all");
        assert(r_upd.find("\"ok\":true") != std::string::npos);
        assert(r_upd.find("\"updated\":2") != std::string::npos);
        {
            std::lock_guard<std::mutex> lk(req_mu);
            bool saw_url = false, saw_http = false, saw_file = false;
            for (const auto& s : seen_reqs) {
                if (s == "PUT /providers/proxies/SubUrl") saw_url = true;
                if (s == "PUT /providers/proxies/SubHttp") saw_http = true;
                if (s == "PUT /providers/proxies/LocalF") saw_file = true;
            }
            assert(saw_url && saw_http && !saw_file);
        }

        // SSRF validation in is_valid_delay_test_url and test_delay_json
        assert(!sm::ProxyApiClient::is_valid_delay_test_url("http://127.0.0.1:9090/"));
        assert(!sm::ProxyApiClient::is_valid_delay_test_url("http://localhost/test"));
        assert(!sm::ProxyApiClient::is_valid_delay_test_url("http://169.254.169.254/latest/meta-data/"));
        assert(!sm::ProxyApiClient::is_valid_delay_test_url("http://192.168.1.1/"));
        assert(!sm::ProxyApiClient::is_valid_delay_test_url("http://10.0.0.1/"));
        assert(!sm::ProxyApiClient::is_valid_delay_test_url("http://172.16.0.1/"));
        assert(!sm::ProxyApiClient::is_valid_delay_test_url("http://[::1]:9090/"));
        assert(!sm::ProxyApiClient::is_valid_delay_test_url("http://[fe80::1]/"));
        assert(!sm::ProxyApiClient::is_valid_delay_test_url("http://[fc00::1]/"));
        assert(!sm::ProxyApiClient::is_valid_delay_test_url("file:///etc/passwd"));
        assert(!sm::ProxyApiClient::is_valid_delay_test_url("http://router/x"));
        assert(sm::ProxyApiClient::is_valid_delay_test_url("https://www.gstatic.com/generate_204"));
        assert(sm::ProxyApiClient::is_valid_delay_test_url("http://1.1.1.1/"));

        int hits_before_ssrf = mock_hits.load();
        std::string r_ssrf = pcli.test_delay_json("Node-A", "http://127.0.0.1:9090/configs", 1000);
        assert(r_ssrf.find("\"ok\":false") != std::string::npos);
        assert(mock_hits.load() == hits_before_ssrf);

        std::string r_ok_delay = pcli.test_delay_json("Node-A", "https://www.gstatic.com/generate_204", 1000);
        assert(r_ok_delay.find("\"ok\":true") != std::string::npos);
        assert(r_ok_delay.find("\"delay\":55") != std::string::npos);

        // Monitoring disabled guard on ALL read/action methods (zero HTTP hits!)
        pcli.configure(clash_url, "wave1_sec", false);
        int hits_before_dis = mock_hits.load();
        auto check_dis = [](const std::string& resp) {
            assert(resp.find("\"ok\":false") != std::string::npos);
            assert(resp.find("\"monitoring_enabled\":false") != std::string::npos);
            assert(resp.find("Clash API monitoring is disabled") != std::string::npos);
        };
        check_dis(pcli.test_domain_json("example.com", "A"));
        check_dis(pcli.update_provider_json("proxies", "all"));
        check_dis(pcli.maintenance_json("flush_fakeip"));
        check_dis(pcli.close_batch_json({"c1"}));
        check_dis(pcli.set_mode_json("rule"));
        check_dis(pcli.select_node_json("Proxy", "Node-A"));
        check_dis(pcli.test_delay_json("Node-A", "https://www.gstatic.com/generate_204", 1000));
        check_dis(pcli.close_conn_json("c1"));
        check_dis(pcli.get_logs_json("info", 50));
        assert(mock_hits.load() == hits_before_dis);

        // Client hostname lookup (DHCP leases + static UCI hosts + odhcpd + /etc/hosts + ARP MAC fallback)
        {
            std::string dir = "/tmp/sm_cli_lookup_" + std::to_string(::getpid());
            ::mkdir(dir.c_str(), 0755);
            auto write_txt = [](const std::string& p, const std::string& body) {
                FILE* f = std::fopen(p.c_str(), "w");
                assert(f != nullptr);
                std::fwrite(body.data(), 1, body.size(), f);
                std::fclose(f);
            };
            sm::ProxyApiClient::ClientLookupPaths paths;
            paths.kernel_hostname = dir + "/hostname";
            paths.dhcp_config = dir + "/dhcp";
            paths.dhcp_leases = dir + "/dhcp.leases";
            paths.odhcpd_hosts = dir + "/odhcpd";
            paths.etc_hosts = dir + "/hosts";
            paths.proc_arp = dir + "/arp";

            write_txt(paths.kernel_hostname, "MyRouter\n");
            write_txt(paths.dhcp_config,
                      "config host\n"
                      "\toption name 'NasServer'\n"
                      "\toption mac 'aa:bb:cc:dd:ee:01'\n"
                      "\toption ip '192.168.1.107'\n"
                      "config host\n"
                      "\toption name 'TvBox'\n"
                      "\tlist mac 'aa:bb:cc:dd:ee:02'\n");
            write_txt(paths.dhcp_leases,
                      "1799999999 aa:bb:cc:dd:ee:03 192.168.1.161 MacBook-Pro *\n"
                      "1799999999 aa:bb:cc:dd:ee:04 192.168.1.128 * 01:aa:bb:cc:dd:ee:04\n");
            write_txt(paths.odhcpd_hosts,
                      "# odhcpd\n"
                      "fd00::128 PixelPhone\n");
            write_txt(paths.etc_hosts,
                      "127.0.0.1 localhost\n"
                      "192.168.1.144 StaticHost\n");
            write_txt(paths.proc_arp,
                      "IP address       HW type     Flags       HW address            Mask     Device\n"
                      "192.168.1.178    0x1         0x2         AA:BB:CC:DD:EE:02     *        br-lan\n");

            auto cmap = sm::ProxyApiClient::load_client_lookup(paths);
            assert(cmap["127.0.0.1"].name == "MyRouter (router)");
            assert(cmap["192.168.1.107"].name == "NasServer");
            assert(cmap["192.168.1.161"].name == "MacBook-Pro");
            assert(cmap["192.168.1.161"].mac == "aa:bb:cc:dd:ee:03");
            assert(cmap["fd00::128"].name == "PixelPhone");
            assert(cmap["192.168.1.144"].name == "StaticHost");
            assert(cmap["192.168.1.178"].name == "TvBox");

            ::unlink(paths.kernel_hostname.c_str());
            ::unlink(paths.dhcp_config.c_str());
            ::unlink(paths.dhcp_leases.c_str());
            ::unlink(paths.odhcpd_hosts.c_str());
            ::unlink(paths.etc_hosts.c_str());
            ::unlink(paths.proc_arp.c_str());
            ::rmdir(dir.c_str());
        }
    }

    // 3) CollectorEngine: slow_proxy_json_ updates (no 503 warming_up & refreshes on config change),
    //    WS ticket ws_can_write, and per-method ACLs (updateProxyProvider / proxyMaintenance)
    {
        const std::string write_sid = "11112222333344445555666677778888";
        const std::string ro_sid    = "22223333444455556666777788889999";
        const std::string prov_sid  = "3333444455556666777788889999aaaa";
        const std::string maint_sid = "444455556666777788889999aaaabbbb";

        // Custom mock ubus supporting fine-grained per-method ACLs
        const char* old_p = ::getenv("PATH");
        std::string orig_path = old_p ? old_p : "";
        std::string udir = "/tmp/sm_mock_ubus_w1_" + std::to_string(::getpid());
        ::mkdir(udir.c_str(), 0755);
        std::string ubin = udir + "/ubus";
        {
            FILE* f = std::fopen(ubin.c_str(), "w");
            assert(f != nullptr);
            std::fprintf(f,
                "#!/bin/sh\n"
                "if [ \"$3\" = \"call\" ] && [ \"$4\" = \"session\" ] && [ \"$5\" = \"access\" ]; then\n"
                "  case \"$6\" in\n"
                "    *\"%s\"*) echo '{\"access\":true}'; exit 0 ;;\n"
                "    *\"%s\"*)\n"
                "      case \"$6\" in\n"
                "        *\"\\\"function\\\":\\\"getSnapshot\\\"\"*) echo '{\"access\":true}'; exit 0 ;;\n"
                "        *) echo '{\"access\":false}'; exit 0 ;;\n"
                "      esac ;;\n"
                "    *\"%s\"*)\n"
                "      case \"$6\" in\n"
                "        *\"\\\"function\\\":\\\"updateProxyProvider\\\"\"*) echo '{\"access\":true}'; exit 0 ;;\n"
                "        *) echo '{\"access\":false}'; exit 0 ;;\n"
                "      esac ;;\n"
                "    *\"%s\"*)\n"
                "      case \"$6\" in\n"
                "        *\"\\\"function\\\":\\\"proxyMaintenance\\\"\"*) echo '{\"access\":true}'; exit 0 ;;\n"
                "        *) echo '{\"access\":false}'; exit 0 ;;\n"
                "      esac ;;\n"
                "  esac\n"
                "  echo '{\"access\":false}'; exit 0\n"
                "fi\n"
                "if [ \"$3\" = \"call\" ] && [ \"$4\" = \"luci.observatory\" ]; then\n"
                "  echo '{}'; exit 0\n"
                "fi\n"
                "exit 4\n",
                write_sid.c_str(), ro_sid.c_str(), prov_sid.c_str(), maint_sid.c_str());
            std::fclose(f);
            ::chmod(ubin.c_str(), 0755);
            std::string np = udir + ":" + orig_path;
            ::setenv("PATH", np.c_str(), 1);
        }

        sm::HttpWsServer srv("127.0.0.1", 0);
        sm::CollectorEngine eng(srv);
        eng.set_require_auth(true);
        eng.set_poll_ms(250);
        eng.proxy_api().configure(clash_url, "wave1_sec", true);
        assert(srv.start());
        const uint16_t port = srv.bound_port();
        assert(port != 0);
        eng.start();
        std::thread srv_thread([&]() { srv.run_loop(); });

        // Wait up to 3s for slow_loop tick 1 to populate /api/luci/proxy directly via proxy_api_
        std::string lp;
        for (int i = 0; i < 60; ++i) {
            lp = http_exchange_close(port,
                "GET /api/luci/proxy HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Session-Id: " + write_sid + "\r\nConnection: close\r\n\r\n");
            if (lp.find("200 OK") != std::string::npos) break;
            ::usleep(50000);
        }
        assert(lp.find("200 OK") != std::string::npos);
        assert(lp.find("\"reachable\":true") != std::string::npos);
        assert(lp.find("\"mode\":\"rule\"") != std::string::npos);
        assert(lp.find("Mihomo 1.10.0") != std::string::npos);

        // Changing clash_api_url without toggling clash_monitor_enabled triggers slow refresh & updates slow_proxy_json_
        use_mode_global.store(true);
        eng.apply_set_config_json("{\"clash_api_url\":\"" + clash_url + "\"}");
        std::string lp2;
        for (int i = 0; i < 60; ++i) {
            lp2 = http_exchange_close(port,
                "GET /api/luci/proxy HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Session-Id: " + write_sid + "\r\nConnection: close\r\n\r\n");
            if (lp2.find("\"mode\":\"global\"") != std::string::npos) break;
            ::usleep(50000);
        }
        assert(lp2.find("\"mode\":\"global\"") != std::string::npos);

        // Per-method ACL check: /api/proxy/provider/update checks updateProxyProvider; /api/proxy/maintenance checks proxyMaintenance
        {
            std::string p_ok = http_exchange_close(port,
                "POST /api/proxy/provider/update HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Session-Id: " + prov_sid +
                "\r\nContent-Type: application/json\r\nContent-Length: 31\r\nConnection: close\r\n\r\n"
                R"({"kind":"proxies","name":"all"})");
            assert(p_ok.find("200 OK") != std::string::npos);

            std::string p_deny = http_exchange_close(port,
                "POST /api/proxy/provider/update HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Session-Id: " + maint_sid +
                "\r\nContent-Type: application/json\r\nContent-Length: 31\r\nConnection: close\r\n\r\n"
                R"({"kind":"proxies","name":"all"})");
            assert(p_deny.find("401 Unauthorized") != std::string::npos);

            std::string m_ok = http_exchange_close(port,
                "POST /api/proxy/maintenance HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Session-Id: " + maint_sid +
                "\r\nContent-Type: application/json\r\nContent-Length: 25\r\nConnection: close\r\n\r\n"
                R"({"action":"flush_fakeip"})");
            assert(m_ok.find("200 OK") != std::string::npos);

            std::string m_deny = http_exchange_close(port,
                "POST /api/proxy/maintenance HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Session-Id: " + prov_sid +
                "\r\nContent-Type: application/json\r\nContent-Length: 25\r\nConnection: close\r\n\r\n"
                R"({"action":"flush_fakeip"})");
            assert(m_deny.find("401 Unauthorized") != std::string::npos);
        }

        // WS ticket issued to write_sid grants ws_can_write (set_poll_ms succeeds); ro_sid ticket denies it
        auto get_ticket = [&](const std::string& sid) {
            std::string tr = http_exchange_close(port,
                "POST /api/ws-ticket HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Session-Id: " + sid +
                "\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            assert(tr.find("200 OK") != std::string::npos);
            size_t bp = tr.find("\r\n\r\n");
            assert(bp != std::string::npos);
            auto tk = sm::json_extract_string_field(tr.substr(bp + 4), "ticket");
            assert(tk.has_value());
            return *tk;
        };

        auto ws_try_set_poll = [&](const std::string& ticket, int target_ms) {
            sm::UniqueFd fd(::socket(AF_INET, SOCK_STREAM, 0));
            assert(static_cast<bool>(fd));
            sockaddr_in sa{};
            sa.sin_family = AF_INET;
            sa.sin_port = htons(port);
            ::inet_pton(AF_INET, "127.0.0.1", &sa.sin_addr);
            assert(::connect(fd.get(), reinterpret_cast<sockaddr*>(&sa), sizeof(sa)) == 0);
            std::string wreq =
                "GET /ws?ticket=" + ticket + " HTTP/1.1\r\nHost: 127.0.0.1\r\n"
                "Upgrade: websocket\r\nConnection: Upgrade\r\n"
                "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n";
            assert(::send(fd.get(), wreq.c_str(), wreq.size(), 0) > 0);
            std::string rx;
            char b[8192];
            for (int i = 0; i < 20; ++i) {
                struct pollfd pfd{fd.get(), POLLIN, 0};
                if (::poll(&pfd, 1, 100) > 0) {
                    ssize_t n = ::recv(fd.get(), b, sizeof(b), 0);
                    if (n > 0) rx.append(b, static_cast<size_t>(n));
                    if (rx.find("\"type\":\"hello\"") != std::string::npos) break;
                }
            }
            assert(rx.find("101 Switching Protocols") != std::string::npos);
            ws_send_masked_text(fd.get(), "{\"cmd\":\"set_poll_ms\",\"poll_ms\":" + std::to_string(target_ms) + "}");
            for (int i = 0; i < 15 && eng.poll_ms() != target_ms; ++i) {
                ::usleep(20000);
            }
        };

        std::string wr_ticket = get_ticket(write_sid);
        ws_try_set_poll(wr_ticket, 750);
        assert(eng.poll_ms() == 750);

        std::string ro_ticket = get_ticket(ro_sid);
        ws_try_set_poll(ro_ticket, 950);
        assert(eng.poll_ms() == 750);

        eng.stop();
        srv.stop();
        srv_thread.join();

        if (orig_path.empty()) ::unsetenv("PATH");
        else ::setenv("PATH", orig_path.c_str(), 1);
        ::unlink(ubin.c_str());
        ::rmdir(udir.c_str());
    }

    stop_mock.store(true, std::memory_order_release);
    mock_thr.join();
    std::printf("[PASS] test_wave1_fixes\n");
}

void test_dns_timeline_buckets() {
    auto fmt_hms = [](int64_t sec) -> std::string {
        std::time_t tt = static_cast<std::time_t>(sec);
        struct tm lt{};
        ::localtime_r(&tt, &lt);
        char buf[16]{};
        std::snprintf(buf, sizeof(buf), "%02d:%02d:%02d", lt.tm_hour, lt.tm_min, lt.tm_sec);
        return std::string(buf);
    };

    const int64_t now_sec = 1700001000;
    const std::string t_old = fmt_hms(now_sec - 120);
    const std::string t_now = fmt_hms(now_sec);

    std::string chunk;
    chunk += "Nov 15 " + t_old + ".100 dnsmasq[1]: 1 192.168.1.10/1000 query[A] cached.example.com from 192.168.1.10\n";
    chunk += "Nov 15 " + t_old + ".101 dnsmasq[1]: 1 192.168.1.10/1000 cached cached.example.com is 1.2.3.4\n";
    chunk += "Nov 15 " + t_old + ".200 dnsmasq[1]: 2 192.168.1.10/1001 query[A] resolved.example.com from 192.168.1.10\n";
    chunk += "Nov 15 " + t_old + ".205 dnsmasq[1]: 2 192.168.1.10/1001 forwarded resolved.example.com to 127.0.0.1#5353\n";
    chunk += "Nov 15 " + t_old + ".220 dnsmasq[1]: 2 192.168.1.10/1001 reply resolved.example.com is 5.6.7.8\n";
    chunk += "Nov 15 " + t_now + ".100 dnsmasq[1]: 3 192.168.1.10/1002 query[A] fwd.example.com from 192.168.1.10\n";
    chunk += "Nov 15 " + t_now + ".105 dnsmasq[1]: 3 192.168.1.10/1002 forwarded fwd.example.com to 1.1.1.1\n";
    chunk += "Nov 15 " + t_now + ".200 dnsmasq[1]: 4 192.168.1.10/1003 query[A] ads.example.com from 192.168.1.10\n";
    chunk += "Nov 15 " + t_now + ".201 dnsmasq[1]: 4 192.168.1.10/1003 reply ads.example.com is 0.0.0.0\n";
    chunk += "Nov 15 " + t_now + ".300 dnsmasq[1]: 5 192.168.1.10/1004 query[AAAA] empty.example.com from 192.168.1.10\n";
    chunk += "Nov 15 " + t_now + ".310 dnsmasq[1]: 5 192.168.1.10/1004 reply empty.example.com is NODATA-IPv6\n";
    chunk += "Nov 15 " + t_now + ".400 dnsmasq[1]: 6 192.168.1.10/1005 query[A] missing.example.com from 192.168.1.10\n";
    chunk += "Nov 15 " + t_now + ".410 dnsmasq[1]: 6 192.168.1.10/1005 reply missing.example.com is NXDOMAIN\n";
    chunk += "Nov 15 " + t_now + ".500 dnsmasq[1]: 7 192.168.1.10/1006 query[A] err.example.com from 192.168.1.10\n";
    chunk += "Nov 15 " + t_now + ".510 dnsmasq[1]: 7 192.168.1.10/1006 reply err.example.com is SERVFAIL\n";
    chunk += "Nov 15 " + t_now + ".600 dnsmasq[1]: 8 127.0.0.1/1007 query[A] localhost from 127.0.0.1\n";
    chunk += "Nov 15 " + t_now + ".601 dnsmasq[1]: 8 127.0.0.1/1007 /etc/hosts localhost is 127.0.0.1\n";

    sm::DnsLogCollector dns;
    dns.ingest_lines_for_test(chunk, now_sec);
    auto snap = dns.poll_and_snapshot(150, 25, now_sec);

    assert(snap.total_queries == 7);
    assert(snap.noise_count == 1);
    assert(snap.timeline_buckets.size() == 24);

    uint64_t sum_cached = 0, sum_resolved = 0, sum_blocked = 0, sum_nodata = 0, sum_error = 0, sum_total = 0;
    for (const auto& b : snap.timeline_buckets) {
        assert(b.ts > 0);
        assert(b.time_str.size() == 8);  // bw=10s < 60 => HH:MM:SS
        sum_cached += b.cached;
        sum_resolved += b.resolved;
        sum_blocked += b.blocked;
        sum_nodata += b.nodata;
        sum_error += b.error;
        sum_total += b.total;
    }
    assert(sum_cached == 1);
    assert(sum_resolved == 2);  // RESOLVED + FORWARDED
    assert(sum_blocked == 1);
    assert(sum_nodata == 1);
    assert(sum_error == 2);     // NXDOMAIN + SERVFAIL
    assert(sum_total == 7);

    sm::JsonWriter w;
    sm::DnsLogCollector::write_dns_json(w, snap);
    std::string_view js = w.view();
    assert(js.find("\"timeline_buckets\":[") != std::string_view::npos);
    assert(js.find("\"nodata\":1") != std::string_view::npos);
    assert(js.find("\"error\":2") != std::string_view::npos);
    assert(js.find("\"blocked\":1") != std::string_view::npos);

    // Wider span (> 24*60s) should format bucket time_str as HH:MM
    auto snap_wide = dns.poll_and_snapshot(150, 25, now_sec + 2400);
    assert(snap_wide.timeline_buckets.size() == 24);
    assert(snap_wide.timeline_buckets[0].time_str.size() == 5);

    std::printf("[PASS] test_dns_timeline_buckets\n");
}

void test_data_plane_health() {
    // 1) parse_proc_stat_detailed() + compute_cpu_breakdown() (multi-core + sparse hotplug core IDs)
    const char* stat_t1 =
        "cpu  1000 100 500 5000 200 50 150 0 0 0\n"
        "cpu0 300 20 100 2000 50 10 20 0 0 0\n"
        "cpu2 500 50 250 1500 100 30 100 0 0 0\n"
        "cpu5 200 30 150 1500 50 10 30 0 0 0\n"
        "intr 123456\n";
    // Deltas:
    // total: user+150, nice+50 (usr=200), sys+100, idle+450, iowait+50, irq+20, softirq+180 => dt=1000
    // busy = (1000 - 500)/1000 = 50.0%, usr=20%, sys=10%, iowait=5%, irq=2%, softirq=18%
    // cpu0: user+20, sys+10, idle+70 => dt=100, busy=30%, softirq=0%
    // cpu2: user+20, sys+20, idle+10, softirq+50 => dt=100, busy=90%, softirq=50% (max core idx=2)
    // cpu5: user+10, idle+90 => dt=100, busy=10%, softirq=0%
    const char* stat_t2 =
        "cpu  1150 150 600 5450 250 70 330 0 0 0\n"
        "cpu0 320 20 110 2070 50 10 20 0 0 0\n"
        "cpu2 520 50 270 1510 100 30 150 0 0 0\n"
        "cpu5 210 30 150 1590 50 10 30 0 0 0\n";

    sm::CpuTickSnapshot tot1, tot2;
    std::vector<sm::CpuTickSnapshot> cores1, cores2;
    assert(sm::parse_proc_stat_detailed(stat_t1, tot1, cores1));
    assert(sm::parse_proc_stat_detailed(stat_t2, tot2, cores2));
    assert(cores1.size() == 3);
    assert(cores1[0].id == 0 && cores1[1].id == 2 && cores1[2].id == 5);

    sm::CpuBreakdown cbd = sm::compute_cpu_breakdown(tot1, cores1, tot2, cores2);
    assert(cbd.cores == 3);
    assert(std::fabs(cbd.busy_pct - 50.0) < 0.05);
    assert(std::fabs(cbd.usr_pct - 20.0) < 0.05);
    assert(std::fabs(cbd.sys_pct - 10.0) < 0.05);
    assert(std::fabs(cbd.iowait_pct - 5.0) < 0.05);
    assert(std::fabs(cbd.irq_pct - 2.0) < 0.05);
    assert(std::fabs(cbd.softirq_pct - 18.0) < 0.05);
    assert(cbd.per_core.size() == 3);
    assert(cbd.max_core_idx == 2);
    assert(std::fabs(cbd.max_core_busy_pct - 90.0) < 0.05);
    assert(cbd.per_core[1].id == 2);
    assert(std::fabs(cbd.per_core[1].softirq_pct - 50.0) < 0.05);

    // 2) parse_proc_pid_stat() (spaces & nested parens in comm), network process matcher, PID reuse guard
    sm::ProcPidSample ps;
    const char* stat_nested =
        "421 (napi/eth0 (1)) S 2 0 0 0 -1 69238880 0 0 0 0 120 80 0 0 20 0 1 0 987654 0 0 18446744073709551615\n";
    assert(sm::parse_proc_pid_stat(stat_nested, ps));
    assert(ps.pid == 421);
    assert(ps.comm == "napi/eth0 (1)");
    assert(ps.utime == 120);
    assert(ps.stime == 80);
    assert(ps.starttime == 987654);

    assert(sm::is_network_process_comm("sing-box"));
    assert(sm::is_network_process_comm("SING-BOX"));
    assert(sm::is_network_process_comm("sing-box-extend"));
    assert(sm::is_network_process_comm("sing-box-tiny"));
    assert(sm::is_network_process_comm("podkop-engine"));
    assert(sm::is_network_process_comm("xray"));
    assert(sm::is_network_process_comm("mihomo"));
    assert(sm::is_network_process_comm("clash-meta"));
    assert(sm::is_network_process_comm("hysteria"));
    assert(sm::is_network_process_comm("v2ray"));
    assert(sm::is_network_process_comm("ksoftirqd/0"));
    assert(sm::is_network_process_comm("napi/eth0 (1)"));
    assert(sm::is_network_process_comm("wg-crypt-wg0"));
    assert(sm::is_network_process_comm("awg-crypt-awg0"));
    assert(sm::is_network_process_comm("wg0"));
    assert(sm::is_network_process_comm("awg"));
    assert(sm::is_network_process_comm("openvpn"));
    assert(sm::is_network_process_comm("tailscaled"));
    assert(sm::is_network_process_comm("zerotier-one"));
    assert(sm::is_network_process_comm("pppd"));
    assert(sm::is_network_process_comm("tun0"));
    assert(sm::is_network_process_comm("dnsmasq"));
    assert(sm::is_network_process_comm("observatory_d"));
    assert(!sm::is_network_process_comm("wget"));
    assert(!sm::is_network_process_comm("bash"));
    assert(!sm::is_network_process_comm("uhttpd"));

    sm::NetProcTracker npt;
    // t = 1000ms (clk_tck = 100, 4 cores)
    std::vector<sm::ProcPidSample> batch1 = {
        {100, "sing-box", 500, 100, 1111},
        {101, "ksoftirqd/0", 100, 200, 2222},
        {102, "wg-crypt-wg0", 10, 10, 3333},
        {103, "bash", 1000, 1000, 4444},
    };
    auto r1 = npt.update(batch1, 1000, 4, 100);
    assert(r1.size() == 3);  // bash filtered out
    assert(r1[0].cpu_pct == 0.0);

    // t = 2000ms (dt = 1.0s => 100 ticks per 1 core):
    // sing-box: +80 ticks => 80% of 1 core, 20% of 4-core total
    // ksoftirqd/0: +40 ticks => 40% of 1 core, 10% total
    // pid 102 REUSED with different starttime (9999 != 3333) and huge utime => must NOT spike (0.0%)!
    std::vector<sm::ProcPidSample> batch2 = {
        {100, "sing-box", 560, 120, 1111},
        {101, "ksoftirqd/0", 110, 230, 2222},
        {102, "dnsmasq", 99999, 99999, 9999},
    };
    auto r2 = npt.update(batch2, 2000, 4, 100);
    assert(r2.size() == 3);
    assert(r2[0].name == "sing-box");
    assert(std::fabs(r2[0].cpu_pct - 80.0) < 0.05);
    assert(std::fabs(r2[0].cpu_total_pct - 20.0) < 0.05);
    assert(r2[1].name == "ksoftirqd/0");
    assert(std::fabs(r2[1].cpu_pct - 40.0) < 0.05);
    assert(std::fabs(r2[1].cpu_total_pct - 10.0) < 0.05);
    assert(r2[2].name == "dnsmasq");
    assert(r2[2].cpu_pct == 0.0);  // PID reuse guarded!

    // Verify top-8 cap
    std::vector<sm::ProcPidSample> batch_many;
    for (int i = 0; i < 12; ++i) {
        batch_many.push_back({200 + i, "ksoftirqd/" + std::to_string(i), 0, 0, 5000});
    }
    auto rm1 = npt.update(batch_many, 3000, 4, 100);
    assert(rm1.size() == 8);

    // 3) parse_proc_softnet_stat() + 32-bit wrap-around subtraction
    const char* sn1_txt =
        "fffffff0 00000002 fffffffe 00000000 00000000 00000000 00000000 00000000 00000000 00000000 00000000\n"
        "00000100 ffffffff 00000005 00000000 00000000 00000000 00000000 00000000 00000000 00000000 00000000\n";
    const char* sn2_txt =
        "00000010 00000005 00000002 00000000 00000000 00000000 00000000 00000000 00000000 00000000 00000000\n"
        "00000150 00000001 00000007 00000000 00000000 00000000 00000000 00000000 00000000 00000000 00000000\n";
    auto sn1 = sm::parse_proc_softnet_stat(sn1_txt);
    auto sn2 = sm::parse_proc_softnet_stat(sn2_txt);
    assert(sn1.size() == 2 && sn2.size() == 2);
    assert(sn1[0].processed == 0xfffffff0u);
    assert(sn2[0].processed == 0x00000010u);

    sm::SoftnetTracker snt;
    auto st1 = snt.update(sn1, 0.0);
    assert(st1.processed_delta == 0);
    assert(st1.processed_total == (0xfffffff0ull + 0x100ull));
    // Short dt (< 0.05s) must return cached without advancing baseline
    auto st_short = snt.update(sn2, 0.02);
    assert(st_short.processed_delta == 0);
    // Normal dt = 2.0s:
    // cpu0: processed 0xfffffff0->0x10 = +0x20 (32), dropped 2->5 = +3, squeeze 0xfffffffe->2 = +4
    // cpu1: processed 0x100->0x150 = +0x50 (80), dropped 0xffffffff->1 = +2, squeeze 5->7 = +2
    auto st2 = snt.update(sn2, 2.0);
    assert(st2.processed_delta == 112);
    assert(st2.dropped_delta == 5);
    assert(st2.time_squeeze_delta == 6);
    assert(st2.processed_total == (0xfffffff0ull + 0x100ull + 112ull));
    assert(std::fabs(st2.dropped_rate - 2.5) < 0.01);
    assert(std::fabs(st2.time_squeeze_rate - 3.0) < 0.01);

    // 4) parse_truba_nft_counters_json() + FastPathTracker (deltas, ratios, reset safety, missing table)
    const char* nft_j1 = R"({
        "nftables": [
            {"metainfo": {"version": "1.0.9", "json_schema_version": 1}},
            {"counter": {"family": "inet", "name": "cnt_proxy_new", "table": "truba_proxy", "packets": 100, "bytes": 6000}},
            {"counter": {"family": "inet", "name": "cnt_proxy_pkts", "table": "truba_proxy", "packets": 1000, "bytes": 1000000}},
            {"counter": {"family": "inet", "name": "cnt_proxy_output", "table": "truba_proxy", "packets": 200, "bytes": 200000}},
            {"counter": {"family": "inet", "name": "cnt_fastpath_new", "table": "truba_proxy", "packets": 500, "bytes": 30000}},
            {"counter": {"family": "inet", "name": "cnt_fastpath_pkts", "table": "truba_proxy", "packets": 5000, "bytes": 5000000}},
            {"counter": {"family": "inet", "name": "cnt_fastpath_bypass", "table": "truba_proxy", "packets": 1000, "bytes": 1000000}},
            {"counter": {"family": "inet", "name": "cnt_hit_fakeip", "table": "truba_proxy", "packets": 80, "bytes": 4800}},
            {"counter": {"family": "inet", "name": "cnt_hit_cidr", "table": "truba_proxy", "packets": 12, "bytes": 720}},
            {"counter": {"family": "inet", "name": "cnt_hit_dyn", "table": "truba_proxy", "packets": 5, "bytes": 300}},
            {"counter": {"family": "inet", "name": "cnt_hit_client", "table": "truba_proxy", "packets": 2, "bytes": 120}},
            {"counter": {"family": "inet", "name": "cnt_hit_port", "table": "truba_proxy", "packets": 1, "bytes": 60}},
            {"counter": {"family": "inet", "name": "cnt_sched_block", "table": "truba_proxy", "packets": 3, "bytes": 180}}
        ]
    })";
    const char* nft_j2 = R"({
        "nftables": [
            {"metainfo": {"version": "1.0.9", "json_schema_version": 1}},
            {"counter": {"family": "inet", "name": "cnt_proxy_new", "table": "truba_proxy", "packets": 125, "bytes": 7500}},
            {"counter": {"family": "inet", "name": "cnt_proxy_pkts", "table": "truba_proxy", "packets": 1400, "bytes": 1800000}},
            {"counter": {"family": "inet", "name": "cnt_proxy_output", "table": "truba_proxy", "packets": 300, "bytes": 400000}},
            {"counter": {"family": "inet", "name": "cnt_fastpath_new", "table": "truba_proxy", "packets": 620, "bytes": 37200}},
            {"counter": {"family": "inet", "name": "cnt_fastpath_pkts", "table": "truba_proxy", "packets": 8000, "bytes": 11000000}},
            {"counter": {"family": "inet", "name": "cnt_fastpath_bypass", "table": "truba_proxy", "packets": 1500, "bytes": 2000000}},
            {"counter": {"family": "inet", "name": "cnt_hit_fakeip", "table": "truba_proxy", "packets": 100, "bytes": 6000}},
            {"counter": {"family": "inet", "name": "cnt_hit_cidr", "table": "truba_proxy", "packets": 15, "bytes": 900}},
            {"counter": {"family": "inet", "name": "cnt_hit_dyn", "table": "truba_proxy", "packets": 9, "bytes": 540}},
            {"counter": {"family": "inet", "name": "cnt_hit_client", "table": "truba_proxy", "packets": 4, "bytes": 240}},
            {"counter": {"family": "inet", "name": "cnt_hit_port", "table": "truba_proxy", "packets": 2, "bytes": 120}},
            {"counter": {"family": "inet", "name": "cnt_sched_block", "table": "truba_proxy", "packets": 7, "bytes": 420}}
        ]
    })";
    // Simulate nft table reload (counters drop below previous values)
    const char* nft_j3_reload = R"({
        "nftables": [
            {"counter": {"family": "inet", "name": "cnt_proxy_new", "table": "truba_proxy", "packets": 10, "bytes": 600}},
            {"counter": {"family": "inet", "name": "cnt_proxy_pkts", "table": "truba_proxy", "packets": 50, "bytes": 25000}},
            {"counter": {"family": "inet", "name": "cnt_proxy_output", "table": "truba_proxy", "packets": 10, "bytes": 5000}},
            {"counter": {"family": "inet", "name": "cnt_fastpath_new", "table": "truba_proxy", "packets": 40, "bytes": 2400}},
            {"counter": {"family": "inet", "name": "cnt_fastpath_pkts", "table": "truba_proxy", "packets": 300, "bytes": 60000}},
            {"counter": {"family": "inet", "name": "cnt_fastpath_bypass", "table": "truba_proxy", "packets": 50, "bytes": 10000}}
        ]
    })";

    sm::TrubaNftCounters nc1, nc2, nc3, nc_empty;
    assert(sm::parse_truba_nft_counters_json(nft_j1, nc1));
    assert(sm::parse_truba_nft_counters_json(nft_j2, nc2));
    assert(sm::parse_truba_nft_counters_json(nft_j3_reload, nc3));
    assert(!sm::parse_truba_nft_counters_json(R"({"nftables":[{"metainfo":{"version":"1.0.9"}}]})", nc_empty));
    assert(!sm::parse_truba_nft_counters_json("", nc_empty));

    // 5) parse_uci_truba_dataplane_meta() + parse_truba_net_json()
    const char* uci_txt =
        "# truba config\n"
        "config main 'settings'\n"
        "\toption mode 'managed'\n"
        "\toption enabled '1'\n"
        "\toption intercept_mode 'tproxy'\n"
        "\toption intercept_scope 'selective' # fast path\n"
        "\toption dns_mode 'fakeip'\n"
        "config section 'other'\n"
        "\toption enabled '0'\n"
        "\toption intercept_scope 'all'\n";
    auto uci_meta = sm::parse_uci_truba_dataplane_meta(uci_txt);
    assert(uci_meta.mode == "managed");
    assert(uci_meta.enabled);
    assert(uci_meta.truba_active);
    assert(uci_meta.intercept_mode == "tproxy");
    assert(uci_meta.intercept_scope == "selective");
    assert(uci_meta.dns_mode == "fakeip");

    auto net_meta = sm::parse_truba_net_json(R"({"mode":"tproxy","effective_scope":"selective","dns_mode":"fakeip","fakeip":true})");
    assert(net_meta.present);
    assert(net_meta.effective_scope == "selective");
    assert(net_meta.dns_mode == "fakeip");

    sm::FastPathTracker fpt;
    auto fp1 = fpt.update(nc1, uci_meta, net_meta, 50000000ull);
    assert(fp1.available && fp1.truba_active);
    assert(fp1.tproxy_bytes_delta == 0 && fp1.fastpath_bytes_delta == 0);
    assert(fp1.hits.fakeip == 80 && fp1.hits.sched_block == 3);

    // Interval 2:
    // tproxy_bytes = (1800000-1000000) + (400000-200000) = 1,000,000
    // fastpath_bytes = (11000000-5000000) + (2000000-1000000) = 7,000,000
    // wan_bytes_delta = 10,000,000 => tproxy_vs_wan_pct = 10.0%
    // fastpath_pct = 7M / 8M * 100 = 87.5%, tproxy_pct = 12.5%
    auto fp2 = fpt.update(nc2, uci_meta, net_meta, 60000000ull);
    assert(fp2.available);
    assert(fp2.tproxy_bytes_delta == 1000000ull);
    assert(fp2.fastpath_bytes_delta == 7000000ull);
    assert(fp2.wan_bytes_delta == 10000000ull);
    assert(fp2.tproxy_pkts_delta == 500ull);
    assert(fp2.fastpath_pkts_delta == 3500ull);
    assert(fp2.proxy_new_delta == 25ull);
    assert(fp2.fastpath_new_delta == 120ull);
    assert(std::fabs(fp2.fastpath_pct - 87.5) < 0.05);
    assert(std::fabs(fp2.tproxy_pct - 12.5) < 0.05);
    assert(std::fabs(fp2.tproxy_vs_wan_pct - 10.0) < 0.05);
    assert(fp2.hits.fakeip == 100 && fp2.hits.cidr == 15 && fp2.hits.dyn == 9 &&
           fp2.hits.client == 4 && fp2.hits.port == 2 && fp2.hits.sched_block == 7);

    // Interval 3 (counter reset after nft reload — must NOT underflow):
    // tproxy_bytes = 25000 + 5000 = 30000, fastpath_bytes = 60000 + 10000 = 70000 => 70% / 30%
    auto fp3 = fpt.update(nc3, uci_meta, net_meta, 60200000ull);
    assert(fp3.available);
    assert(fp3.tproxy_bytes_delta == 30000ull);
    assert(fp3.fastpath_bytes_delta == 70000ull);
    assert(fp3.proxy_new_delta == 10ull);
    assert(fp3.fastpath_new_delta == 40ull);
    assert(std::fabs(fp3.fastpath_pct - 70.0) < 0.05);
    assert(std::fabs(fp3.tproxy_pct - 30.0) < 0.05);
    assert(std::fabs(fp3.tproxy_vs_wan_pct - 15.0) < 0.05);

    // Interval 4: zero nft byte deltas + non-zero WAN bytes => fallback to tproxy_vs_wan_pct (0% / 100%)
    auto fp4 = fpt.update(nc3, uci_meta, net_meta, 60300000ull);
    assert(fp4.available);
    assert(fp4.tproxy_bytes_delta == 0 && fp4.fastpath_bytes_delta == 0 && fp4.wan_bytes_delta == 100000ull);
    assert(std::fabs(fp4.tproxy_pct - 0.0) < 0.05);
    assert(std::fabs(fp4.fastpath_pct - 100.0) < 0.05);

    // Interval 5: all deltas zero => 0% / 0%
    auto fp5 = fpt.update(nc3, uci_meta, net_meta, 60300000ull);
    assert(fp5.available);
    assert(fp5.fastpath_pct == 0.0 && fp5.tproxy_pct == 0.0);

    // Missing table => available=false, zero ratios (WAN delta still tracked)
    auto fp_missing = fpt.update(std::nullopt, uci_meta, net_meta, 60400000ull);
    assert(!fp_missing.available);
    assert(fp_missing.wan_bytes_delta == 100000ull);
    assert(fp_missing.fastpath_pct == 0.0 && fp_missing.tproxy_pct == 0.0);

    // 6) Diagnostic hints generation
    sm::DataPlaneHealth dp_warn;
    dp_warn.cpu.cores = 4;
    dp_warn.cpu.max_core_busy_pct = 92.0;
    dp_warn.cpu.max_core_idx = 1;
    dp_warn.cpu.softirq_pct = 48.0;
    dp_warn.softnet.dropped_delta = 3;
    dp_warn.softnet.dropped_total = 15;
    dp_warn.softnet.time_squeeze_delta = 4;
    dp_warn.softnet.time_squeeze_rate = 4.0;
    dp_warn.top_net_procs = {{1420, "sing-box", 78.5, 19.6}};
    dp_warn.fastpath.truba_active = true;
    dp_warn.fastpath.intercept_scope = "all";
    dp_warn.fastpath.effective_scope = "all";
    auto hints = sm::compute_data_plane_hints(dp_warn);
    assert(hints.size() == 4);
    bool got_drop = false, got_squeeze = false, got_sb = false, got_sirq = false;
    for (const auto& h : hints) {
        if (h.id == "softnet_dropped") { got_drop = true; assert(h.severity == "err"); }
        if (h.id == "softnet_squeeze") { got_squeeze = true; assert(h.severity == "warn"); }
        if (h.id == "singbox_high_cpu_all") {
            got_sb = true;
            assert(h.detail.find("Selective (Fast Path)") != std::string::npos);
        }
        if (h.id == "softirq_saturation") { got_sirq = true; }
    }
    assert(got_drop && got_squeeze && got_sb && got_sirq);

    // all_fallback should recommend FakeIP as well
    dp_warn.fastpath.intercept_scope = "selective";
    dp_warn.fastpath.effective_scope = "all_fallback";
    auto hints_fb = sm::compute_data_plane_hints(dp_warn);
    bool got_fb_fakeip = false;
    for (const auto& h : hints_fb) {
        if (h.id == "singbox_high_cpu_all" &&
            h.detail.find("FakeIP") != std::string::npos &&
            h.detail.find("Selective (Fast Path)") != std::string::npos) {
            got_fb_fakeip = true;
        }
    }
    assert(got_fb_fakeip);

    // Healthy state produces zero hints
    sm::DataPlaneHealth dp_ok;
    dp_ok.cpu.cores = 4;
    dp_ok.cpu.max_core_busy_pct = 20.0;
    dp_ok.cpu.softirq_pct = 5.0;
    dp_ok.top_net_procs = {{1420, "sing-box", 85.0, 21.2}};
    dp_ok.fastpath.truba_active = true;
    dp_ok.fastpath.intercept_scope = "selective";
    dp_ok.fastpath.effective_scope = "selective";
    assert(sm::compute_data_plane_hints(dp_ok).empty());

    // 7) JSON serialization check in write_fast_json()
    sm::FastSnapshot fsnap;
    fsnap.ts_ms = 1700000000000LL;
    fsnap.data_plane.cpu = cbd;
    fsnap.data_plane.softnet = st2;
    fsnap.data_plane.top_net_procs = r2;
    fsnap.data_plane.fastpath = fp2;
    fsnap.data_plane.hints = hints;

    sm::JsonWriter w;
    sm::ProcNetCollector::write_fast_json(w, fsnap, false, nullptr);
    std::string_view js = w.view();
    assert(js.find("\"data_plane\":{") != std::string_view::npos);
    assert(js.find("\"per_core\":[") != std::string_view::npos);
    assert(js.find("\"max_core_idx\":2") != std::string_view::npos);
    assert(js.find("\"softnet\":{") != std::string_view::npos);
    assert(js.find("\"dropped_delta\":5") != std::string_view::npos);
    assert(js.find("\"top_net_procs\":[") != std::string_view::npos);
    assert(js.find("\"name\":\"sing-box\"") != std::string_view::npos);
    assert(js.find("\"fastpath\":{") != std::string_view::npos);
    assert(js.find("\"fastpath_pct\":87.5") != std::string_view::npos);
    assert(js.find("\"hits\":{\"fakeip\":100,\"cidr\":15,\"dyn\":9,\"client\":4,\"port\":2,\"sched_block\":7}") != std::string_view::npos);
    assert(js.find("\"hints\":[") != std::string_view::npos);
    assert(js.find("\"id\":\"singbox_high_cpu_all\"") != std::string_view::npos);

    // 8) Live HTTP verification: /api/luci/fast includes data_plane; QoS /api/luci/limits & RPCs are removed
    sm::HttpWsServer srv("127.0.0.1", 0);
    sm::CollectorEngine eng(srv);
    eng.set_require_auth(false);
    eng.set_poll_ms(250);
    assert(srv.start());
    uint16_t port = srv.bound_port();
    assert(port != 0);
    eng.start();
    std::thread srv_thread([&]() { srv.run_loop(); });

    auto lf = sm::http_local_request("127.0.0.1", port, "GET", "/api/luci/fast", "", "", 1500);
    assert(lf.status == 200);
    assert(lf.body.find("\"data_plane\":{") != std::string::npos);
    assert(lf.body.find("\"softnet\":{") != std::string::npos);
    assert(lf.body.find("\"fastpath\":{") != std::string::npos);
    assert(lf.body.find("\"hints\":[") != std::string::npos);

    auto r_lim = sm::http_local_request("127.0.0.1", port, "GET", "/api/luci/limits", "", "", 1500);
    assert(r_lim.status == 404);

    auto r_rpc_lim = sm::http_local_request("127.0.0.1", port, "POST", "/api/rpc", "",
                                            R"({"method":"getLimits","params":{}})", 1500);
    assert(r_rpc_lim.status == 400);
    auto r_rpc_save = sm::http_local_request("127.0.0.1", port, "POST", "/api/rpc", "",
                                             R"({"method":"saveLimitRule","params":{}})", 1500);
    assert(r_rpc_save.status == 400);

    eng.stop();
    srv.stop();
    srv_thread.join();

    std::printf("[PASS] test_data_plane_health\n");
}

void test_dns_router_upstream_and_self() {
    sm::DnsLogCollector dns;
    const int64_t now_sec = 1700001000;
    dns.ingest_lines_for_test(
        "Nov 15 12:10:01.100 dnsmasq[123]: 101 192.168.1.50/55100 query[A] example.org from 192.168.1.50\n"
        "Nov 15 12:10:01.105 dnsmasq[123]: 101 192.168.1.50/55100 forwarded example.org to 1.1.1.1\n"
        "Nov 15 12:10:01.108 dnsmasq[123]: 101 192.168.1.50/55100 forwarded example.org to 8.8.8.8\n"
        "Nov 15 12:10:01.125 dnsmasq[123]: 101 192.168.1.50/55100 reply example.org is 93.184.216.34\n"
        "Nov 15 12:10:02.000 dnsmasq[123]: 102 192.168.1.1/55101 query[AAAA] time.cloudflare.com from 192.168.1.1\n"
        "Nov 15 12:10:02.005 dnsmasq[123]: 102 192.168.1.1/55101 forwarded time.cloudflare.com to 127.0.0.1#5300\n"
        "Nov 15 12:10:02.020 dnsmasq[123]: 102 192.168.1.1/55101 reply time.cloudflare.com is 2606:4700:f1::1\n"
        "Nov 15 12:10:03.000 dnsmasq[123]: forwarded orphan.example.net to 9.9.9.9\n"
        "Nov 15 12:10:03.015 dnsmasq[123]: reply orphan.example.net is 198.51.100.7\n"
        "Nov 15 12:10:04.000 dnsmasq[123]: query[A] localhost from 127.0.0.1\n"
        "Nov 15 12:10:04.000 dnsmasq[123]: /etc/hosts localhost is 127.0.0.1\n",
        now_sec);

    std::unordered_set<std::string> local_ips = {"192.168.1.1", "127.0.0.1"};
    auto snap = dns.poll_and_snapshot(150, 25, now_sec + 1, local_ips);

    assert(snap.total_queries == 3);
    assert(snap.noise_count == 1);
    assert(snap.forwarded_count == 3);
    assert(snap.self_count == 2);  // 192.168.1.1 + orphan synthetic forward
    assert(snap.queries.size() == 4);  // includes localhost noise row for UI noise toggle

    bool saw_client = false, saw_router_lan = false, saw_orphan = false, saw_noise = false;
    for (const auto& q : snap.queries) {
        if (q.domain == "example.org") {
            saw_client = true;
            assert(!q.is_self_client);
            assert(q.was_forwarded);
            assert(!q.is_synthetic_forward);
            assert(q.upstreams.size() == 2);
            assert(q.upstreams[0] == "1.1.1.1");
            assert(q.upstreams[1] == "8.8.8.8");
        } else if (q.domain == "time.cloudflare.com") {
            saw_router_lan = true;
            assert(q.is_self_client);
            assert(q.was_forwarded);
            assert(q.upstream == "127.0.0.1#5300");
        } else if (q.domain == "orphan.example.net") {
            saw_orphan = true;
            assert(q.is_self_client);
            assert(q.was_forwarded);
            assert(q.is_synthetic_forward);
            assert(q.status == "RESOLVED");
            assert(q.upstream == "9.9.9.9");
        } else if (q.domain == "localhost") {
            saw_noise = true;
            assert(q.is_local_noise);
            assert(q.is_self_client);
        }
    }
    assert(saw_client && saw_router_lan && saw_orphan && saw_noise);

    sm::JsonWriter w;
    sm::DnsLogCollector::write_dns_json(w, snap);
    auto js = w.view();
    assert(js.find("\"forwarded_count\":3") != std::string_view::npos);
    assert(js.find("\"self_count\":2") != std::string_view::npos);
    assert(js.find("\"configured_upstreams\":[") != std::string_view::npos);
    assert(js.find("\"was_forwarded\":true") != std::string_view::npos);
    assert(js.find("\"is_self_client\":true") != std::string_view::npos);
    assert(js.find("\"is_local_noise\":true") != std::string_view::npos);
    assert(js.find("\"upstreams\":[\"1.1.1.1\",\"8.8.8.8\"]") != std::string_view::npos);
    std::printf("[PASS] test_dns_router_upstream_and_self\n");
}

}  // namespace

int main() {
    test_common_and_json();
    test_proc_parsers();
    test_conntrack_and_dns_parsers();
    test_flow_classification_and_underlay();
    test_http_and_ws_loopback();
    test_auth_and_session_flow();
    test_ws_subscribe_channels();
    test_multithreaded_run_exec_capture();
    test_ctnetlink_parser();
    test_history_store();
    test_alert_engine();
    test_high_rtt_confirmation();
    test_ebpf_and_netlink_enrichment();
    test_v2_http_and_ws_alerts();
    test_proxy_api_and_ws_channel();
    test_five_bug_fixes_regression();
    test_no_static_site_serving();
    test_p0_security_and_bugfixes();
    test_proxy_geo();
    test_proxy_geo_http_and_watchdog();
    test_wave1_fixes();
    test_dns_timeline_buckets();
    test_data_plane_health();
    test_dns_router_upstream_and_self();
    std::printf("ALL C++ DAEMON TESTS PASSED!\n");
    return 0;
}
