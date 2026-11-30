#pragma once

#include "common.hpp"

#include <atomic>
#include <cstdint>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace sm {

struct EbpfMacCounter {
    std::string mac;
    uint64_t rx_bytes{0};
    uint64_t tx_bytes{0};
    uint64_t rx_pkts{0};
    uint64_t tx_pkts{0};
};

struct EbpfSniEntry {
    std::string src_ip;
    std::string dst_ip;
    uint16_t dst_port{0};
    std::string sni;
};

struct EbpfDnsStats {
    uint64_t queries{0};
    uint64_t ext_dns53{0};
    uint64_t rtt_ns_sum{0};
    uint64_t rtt_count{0};
};

/// Userspace reader for optional pinned tc eBPF maps under /sys/fs/bpf/observatory/.
/// Uses raw syscall(SYS_bpf, ...) without external libbpf runtime dependency.
/// Gracefully auto-detects availability (available() == false when eBPF maps are absent).
class EbpfReader {
public:
    explicit EbpfReader(std::string base_dir = "/sys/fs/bpf/observatory");
    ~EbpfReader() = default;

    EbpfReader(const EbpfReader&) = delete;
    EbpfReader& operator=(const EbpfReader&) = delete;

    /// Probe pinned BPF maps under base_dir; returns true if at least one map is usable.
    bool probe();
    /// Probe with a 60s cooldown between failed attempts.
    bool maybe_probe();
    bool available() const noexcept;

    std::vector<EbpfMacCounter> read_mac_counters() const;
    std::vector<EbpfSniEntry> read_sni_entries() const;
    std::optional<EbpfDnsStats> read_dns_stats() const;

    /// Inject deterministic mock data for unit testing without root or BPF syscall.
    void inject_mock_for_test(std::vector<EbpfMacCounter> macs,
                              std::vector<EbpfSniEntry> snis,
                              std::optional<EbpfDnsStats> dns_stats = std::nullopt);

private:
    bool ensure_probed_locked() const;

    std::string base_dir_;
    mutable std::mutex mu_;
    mutable UniqueFd mac_fd_;
    mutable UniqueFd sni_fd_;
    mutable UniqueFd dns_fd_;
    mutable uint32_t mac_map_type_{0};
    mutable uint32_t dns_map_type_{0};
    size_t ncpus_{1};
    mutable int64_t last_probe_ms_{0};
    mutable std::atomic<bool> available_{false};

    bool mock_mode_{false};
    std::vector<EbpfMacCounter> mock_macs_;
    std::vector<EbpfSniEntry> mock_snis_;
    std::optional<EbpfDnsStats> mock_dns_stats_;
};

}  // namespace sm
