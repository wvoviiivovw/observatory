#pragma once

#include "common.hpp"

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace sm {

struct ClosedFlowEvent {
    int64_t ts_ms{0};
    std::string l3{"ipv4"};
    std::string proto{"tcp"};
    std::string orig_src;
    std::string orig_dst;
    std::string reply_src;
    std::string reply_dst;
    uint16_t orig_sport{0};
    uint16_t orig_dport{0};
    uint16_t reply_sport{0};
    uint16_t reply_dport{0};
    uint64_t orig_bytes{0};
    uint64_t orig_packets{0};
    uint64_t reply_bytes{0};
    uint64_t reply_packets{0};
    uint32_t mark{0};
};

/// Native non-blocking AF_NETLINK (NETLINK_NETFILTER) conntrack event monitor.
/// Gracefully disables itself (active() == false) if kernel/permissions disallow ctnetlink.
class CtNetlinkMonitor {
public:
    CtNetlinkMonitor() = default;
    ~CtNetlinkMonitor();

    CtNetlinkMonitor(const CtNetlinkMonitor&) = delete;
    CtNetlinkMonitor& operator=(const CtNetlinkMonitor&) = delete;

    bool start();
    void stop();

    bool active() const noexcept { return active_.load(std::memory_order_acquire); }
    uint64_t events_received() const noexcept { return events_received_.load(std::memory_order_relaxed); }

    /// Drain closed flow events, discarding stale entries older than 10s relative to now_ms.
    std::vector<ClosedFlowEvent> drain_recent_closed(int64_t now_ms);

    /// Pure parser for a single nfnetlink conntrack message (nlmsghdr + nfgenmsg + attributes).
    static bool parse_ctnetlink_msg(const uint8_t* data, size_t len, ClosedFlowEvent& out);

private:
    void run_loop(std::stop_token st);
    void wake();

    static constexpr size_t kMaxClosedRing = 256;
    static constexpr int64_t kMaxEventAgeMs = 10000;

    UniqueFd nl_fd_;
    UniqueFd wake_fd_;
    std::atomic<bool> active_{false};
    std::atomic<uint64_t> events_received_{0};

    mutable std::mutex mu_;
    std::deque<ClosedFlowEvent> recent_closed_;

    std::jthread thread_;
};

}  // namespace sm
