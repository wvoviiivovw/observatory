#include "ebpf_reader.hpp"

#include <arpa/inet.h>
#include <linux/bpf.h>
#include <sys/syscall.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <cstdio>
#include <cstring>

namespace sm {

namespace {

// Binary layouts matching daemon/ebpf/sm_tc_acct.bpf.c
struct BpfMacKey {
    uint8_t mac[6];
    uint8_t pad[2];
};

struct BpfMacVal {
    uint64_t rx_bytes;
    uint64_t tx_bytes;
    uint64_t rx_pkts;
    uint64_t tx_pkts;
};

struct BpfFlowKey {
    uint8_t family;
    uint8_t proto;
    uint16_t src_port;
    uint16_t dst_port;
    uint16_t pad;
    uint8_t src_ip[16];
    uint8_t dst_ip[16];
};

struct BpfSniVal {
    char sni[64];
    uint64_t ts_ns;
};

struct BpfDnsStatVal {
    uint64_t queries;
    uint64_t ext_dns53;
    uint64_t rtt_ns_sum;
    uint64_t rtt_count;
};

int sys_bpf(int cmd, union bpf_attr* attr) noexcept {
    return static_cast<int>(::syscall(SYS_bpf, cmd, attr, sizeof(*attr)));
}

int bpf_obj_get(const std::string& path) noexcept {
    union bpf_attr attr{};
    attr.pathname = static_cast<uint64_t>(reinterpret_cast<uintptr_t>(path.c_str()));
    attr.file_flags = BPF_F_RDONLY;
    int fd = sys_bpf(BPF_OBJ_GET, &attr);
    if (fd < 0 && errno == EINVAL) {
        std::memset(&attr, 0, sizeof(attr));
        attr.pathname = static_cast<uint64_t>(reinterpret_cast<uintptr_t>(path.c_str()));
        fd = sys_bpf(BPF_OBJ_GET, &attr);
    }
    return fd;
}

bool bpf_get_map_info(int fd, uint32_t& map_type_out, uint32_t& key_sz_out, uint32_t& val_sz_out) noexcept {
    struct bpf_map_info info{};
    union bpf_attr attr{};
    attr.info.bpf_fd = static_cast<uint32_t>(fd);
    attr.info.info_len = sizeof(info);
    attr.info.info = static_cast<uint64_t>(reinterpret_cast<uintptr_t>(&info));
    if (sys_bpf(BPF_OBJ_GET_INFO_BY_FD, &attr) != 0) return false;
    map_type_out = info.type;
    key_sz_out = info.key_size;
    val_sz_out = info.value_size;
    return true;
}

bool bpf_map_next_key(int fd, const void* prev_key, void* next_key) noexcept {
    union bpf_attr attr{};
    attr.map_fd = static_cast<uint32_t>(fd);
    attr.key = static_cast<uint64_t>(reinterpret_cast<uintptr_t>(prev_key));
    attr.next_key = static_cast<uint64_t>(reinterpret_cast<uintptr_t>(next_key));
    return sys_bpf(BPF_MAP_GET_NEXT_KEY, &attr) == 0;
}

bool bpf_map_lookup(int fd, const void* key, void* value) noexcept {
    union bpf_attr attr{};
    attr.map_fd = static_cast<uint32_t>(fd);
    attr.key = static_cast<uint64_t>(reinterpret_cast<uintptr_t>(key));
    attr.value = static_cast<uint64_t>(reinterpret_cast<uintptr_t>(value));
    return sys_bpf(BPF_MAP_LOOKUP_ELEM, &attr) == 0;
}

size_t detect_possible_cpus() {
    auto s = read_trimmed_file("/sys/devices/system/cpu/possible");
    if (!s.empty()) {
        // Formats: "0-3" or "0" or "0,2-3"
        size_t max_cpu = 0;
        size_t pos = 0;
        while (pos < s.size()) {
            size_t comma = s.find(',', pos);
            std::string_view part = std::string_view(s).substr(
                pos, (comma == std::string_view::npos) ? (s.size() - pos) : (comma - pos));
            size_t dash = part.find('-');
            std::string_view end_tok = (dash == std::string_view::npos) ? part : part.substr(dash + 1);
            if (auto v = parse_u64(end_tok)) {
                if (*v > max_cpu) max_cpu = static_cast<size_t>(*v);
            }
            if (comma == std::string_view::npos) break;
            pos = comma + 1;
        }
        return std::clamp<size_t>(max_cpu + 1, 1, 256);
    }
    long n = ::sysconf(_SC_NPROCESSORS_CONF);
    return std::clamp<size_t>(n > 0 ? static_cast<size_t>(n) : 1, 1, 256);
}

std::string format_mac_lower(const uint8_t mac[6]) {
    char buf[18]{};
    std::snprintf(buf, sizeof(buf), "%02x:%02x:%02x:%02x:%02x:%02x",
                  mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
    return std::string(buf);
}

std::string format_flow_ip(uint8_t family, const uint8_t ip[16]) {
    char buf[INET6_ADDRSTRLEN]{};
    if (family == AF_INET) {
        if (::inet_ntop(AF_INET, ip, buf, sizeof(buf))) return std::string(buf);
    } else if (family == AF_INET6) {
        if (::inet_ntop(AF_INET6, ip, buf, sizeof(buf))) return normalize_ip(buf);
    }
    return {};
}

}  // namespace

EbpfReader::EbpfReader(std::string base_dir)
    : base_dir_(std::move(base_dir)), ncpus_(detect_possible_cpus()) {}

bool EbpfReader::ensure_probed_locked() const {
    if (mock_mode_) return true;
    int64_t now = now_steady_ms();
    if (available_.load(std::memory_order_relaxed)) return true;
    if (last_probe_ms_ != 0 && (now - last_probe_ms_) < 60000) return false;
    last_probe_ms_ = now;

    auto open_checked = [&](const char* name, size_t want_k, size_t want_v, uint32_t& type_out) -> UniqueFd {
        int fd = bpf_obj_get(base_dir_ + "/" + name);
        if (fd < 0) return {};
        UniqueFd ufd(fd);
        uint32_t mt = 0, ks = 0, vs = 0;
        if (!bpf_get_map_info(ufd.get(), mt, ks, vs) || ks != want_k || vs != want_v) {
            return {};
        }
        type_out = mt;
        return ufd;
    };

    uint32_t dummy_type = 0;
    mac_fd_ = open_checked("mac_acct", sizeof(BpfMacKey), sizeof(BpfMacVal), mac_map_type_);
    sni_fd_ = open_checked("sni_map", sizeof(BpfFlowKey), sizeof(BpfSniVal), dummy_type);
    dns_fd_ = open_checked("dns_stats", sizeof(uint32_t), sizeof(BpfDnsStatVal), dns_map_type_);

    bool ok = static_cast<bool>(mac_fd_) || static_cast<bool>(sni_fd_) || static_cast<bool>(dns_fd_);
    available_.store(ok, std::memory_order_release);
    return ok;
}

bool EbpfReader::probe() {
    std::lock_guard<std::mutex> lk(mu_);
    last_probe_ms_ = 0;
    return ensure_probed_locked();
}

bool EbpfReader::maybe_probe() {
    if (available_.load(std::memory_order_acquire)) return true;
    std::lock_guard<std::mutex> lk(mu_);
    return ensure_probed_locked();
}

bool EbpfReader::available() const noexcept {
    return available_.load(std::memory_order_acquire);
}

void EbpfReader::inject_mock_for_test(std::vector<EbpfMacCounter> macs,
                                      std::vector<EbpfSniEntry> snis,
                                      std::optional<EbpfDnsStats> dns_stats) {
    std::lock_guard<std::mutex> lk(mu_);
    mock_mode_ = true;
    mock_macs_ = std::move(macs);
    mock_snis_ = std::move(snis);
    mock_dns_stats_ = std::move(dns_stats);
    available_.store(true, std::memory_order_release);
}

std::vector<EbpfMacCounter> EbpfReader::read_mac_counters() const {
    std::lock_guard<std::mutex> lk(mu_);
    if (mock_mode_) return mock_macs_;
    if (!ensure_probed_locked() || !mac_fd_) return {};

    const bool is_percpu = (mac_map_type_ == BPF_MAP_TYPE_PERCPU_HASH);
    const size_t ncpus = is_percpu ? ncpus_ : 1;
    std::vector<BpfMacVal> percpu_buf(ncpus);

    std::vector<EbpfMacCounter> out;
    BpfMacKey cur_key{};
    BpfMacKey next_key{};
    const void* prev_ptr = nullptr;

    for (size_t iter = 0; iter < 4096; ++iter) {
        if (!bpf_map_next_key(mac_fd_.get(), prev_ptr, &next_key)) break;
        std::memset(percpu_buf.data(), 0, percpu_buf.size() * sizeof(BpfMacVal));
        if (bpf_map_lookup(mac_fd_.get(), &next_key, percpu_buf.data())) {
            EbpfMacCounter c;
            c.mac = format_mac_lower(next_key.mac);
            for (size_t cpu = 0; cpu < ncpus; ++cpu) {
                c.rx_bytes += percpu_buf[cpu].rx_bytes;
                c.tx_bytes += percpu_buf[cpu].tx_bytes;
                c.rx_pkts += percpu_buf[cpu].rx_pkts;
                c.tx_pkts += percpu_buf[cpu].tx_pkts;
            }
            out.push_back(std::move(c));
        }
        cur_key = next_key;
        prev_ptr = &cur_key;
    }
    return out;
}

std::vector<EbpfSniEntry> EbpfReader::read_sni_entries() const {
    std::lock_guard<std::mutex> lk(mu_);
    if (mock_mode_) return mock_snis_;
    if (!ensure_probed_locked() || !sni_fd_) return {};

    std::vector<EbpfSniEntry> out;
    BpfFlowKey cur_key{};
    BpfFlowKey next_key{};
    const void* prev_ptr = nullptr;

    for (size_t iter = 0; iter < 4096; ++iter) {
        if (!bpf_map_next_key(sni_fd_.get(), prev_ptr, &next_key)) break;
        BpfSniVal val{};
        if (bpf_map_lookup(sni_fd_.get(), &next_key, &val)) {
            val.sni[sizeof(val.sni) - 1] = '\0';
            if (val.sni[0] != '\0') {
                EbpfSniEntry e;
                e.src_ip = format_flow_ip(next_key.family, next_key.src_ip);
                e.dst_ip = format_flow_ip(next_key.family, next_key.dst_ip);
                e.dst_port = next_key.dst_port;
                e.sni = val.sni;
                if (!e.src_ip.empty() && !e.dst_ip.empty()) {
                    out.push_back(std::move(e));
                }
            }
        }
        cur_key = next_key;
        prev_ptr = &cur_key;
    }
    return out;
}

std::optional<EbpfDnsStats> EbpfReader::read_dns_stats() const {
    std::lock_guard<std::mutex> lk(mu_);
    if (mock_mode_) return mock_dns_stats_;
    if (!ensure_probed_locked() || !dns_fd_) return std::nullopt;

    const bool is_percpu = (dns_map_type_ == BPF_MAP_TYPE_PERCPU_HASH ||
                            dns_map_type_ == BPF_MAP_TYPE_PERCPU_ARRAY);
    const size_t ncpus = is_percpu ? ncpus_ : 1;
    std::vector<BpfDnsStatVal> percpu_buf(ncpus);
    uint32_t key = 0;
    if (!bpf_map_lookup(dns_fd_.get(), &key, percpu_buf.data())) {
        return std::nullopt;
    }

    EbpfDnsStats res;
    for (size_t cpu = 0; cpu < ncpus; ++cpu) {
        res.queries += percpu_buf[cpu].queries;
        res.ext_dns53 += percpu_buf[cpu].ext_dns53;
        res.rtt_ns_sum += percpu_buf[cpu].rtt_ns_sum;
        res.rtt_count += percpu_buf[cpu].rtt_count;
    }
    return res;
}

}  // namespace sm
