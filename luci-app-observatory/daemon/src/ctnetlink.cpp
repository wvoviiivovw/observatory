#include "ctnetlink.hpp"

#include <arpa/inet.h>
#include <endian.h>
#include <linux/netfilter/nfnetlink.h>
#include <linux/netfilter/nfnetlink_conntrack.h>
#include <linux/netlink.h>
#include <poll.h>
#include <sys/eventfd.h>
#include <sys/socket.h>
#include <unistd.h>

#include <cerrno>
#include <cstring>

#ifndef SOL_NETLINK
#define SOL_NETLINK 270
#endif

#ifndef NETLINK_NO_ENOBUFS
#define NETLINK_NO_ENOBUFS 5
#endif

namespace sm {

namespace {

uint16_t read_be16(const uint8_t* p) noexcept {
    uint16_t v = 0;
    std::memcpy(&v, p, sizeof(v));
    return ntohs(v);
}

uint32_t read_be32(const uint8_t* p) noexcept {
    uint32_t v = 0;
    std::memcpy(&v, p, sizeof(v));
    return ntohl(v);
}

uint64_t read_be64(const uint8_t* p) noexcept {
    uint64_t v = 0;
    std::memcpy(&v, p, sizeof(v));
    return be64toh(v);
}

std::string proto_num_to_name(uint8_t p) {
    switch (p) {
        case 6: return "tcp";
        case 17: return "udp";
        case 1: return "icmp";
        case 58: return "icmpv6";
        case 47: return "gre";
        case 50: return "esp";
        case 132: return "sctp";
        default: return std::to_string(p);
    }
}

template <typename Fn>
void for_each_nlattr(const uint8_t* buf, size_t len, Fn&& fn) {
    size_t off = 0;
    while (off + sizeof(struct nlattr) <= len) {
        struct nlattr hdr{};
        std::memcpy(&hdr, buf + off, sizeof(hdr));
        if (hdr.nla_len < sizeof(struct nlattr) || hdr.nla_len > len - off) {
            break;
        }
        uint16_t type = hdr.nla_type & NLA_TYPE_MASK;
        const uint8_t* val = buf + off + NLA_HDRLEN;
        size_t vlen = static_cast<size_t>(hdr.nla_len) - NLA_HDRLEN;
        fn(type, val, vlen);

        size_t step = NLA_ALIGN(static_cast<size_t>(hdr.nla_len));
        if (step == 0 || step > len - off) break;
        off += step;
    }
}

void parse_tuple_ip(const uint8_t* buf, size_t len, std::string& src_out, std::string& dst_out) {
    for_each_nlattr(buf, len, [&](uint16_t type, const uint8_t* val, size_t vlen) {
        char addr_str[INET6_ADDRSTRLEN]{};
        if ((type == CTA_IP_V4_SRC || type == CTA_IP_V4_DST) && vlen == 4) {
            if (::inet_ntop(AF_INET, val, addr_str, sizeof(addr_str))) {
                if (type == CTA_IP_V4_SRC) src_out = addr_str;
                else dst_out = addr_str;
            }
        } else if ((type == CTA_IP_V6_SRC || type == CTA_IP_V6_DST) && vlen == 16) {
            if (::inet_ntop(AF_INET6, val, addr_str, sizeof(addr_str))) {
                if (type == CTA_IP_V6_SRC) src_out = addr_str;
                else dst_out = addr_str;
            }
        }
    });
}

void parse_tuple_proto(const uint8_t* buf, size_t len, std::string* proto_out,
                       uint16_t& sport_out, uint16_t& dport_out) {
    for_each_nlattr(buf, len, [&](uint16_t type, const uint8_t* val, size_t vlen) {
        if (type == CTA_PROTO_NUM && vlen >= 1 && proto_out) {
            *proto_out = proto_num_to_name(val[0]);
        } else if (type == CTA_PROTO_SRC_PORT && vlen == 2) {
            sport_out = read_be16(val);
        } else if (type == CTA_PROTO_DST_PORT && vlen == 2) {
            dport_out = read_be16(val);
        }
    });
}

void parse_tuple(const uint8_t* buf, size_t len, std::string& src_out, std::string& dst_out,
                 std::string* proto_out, uint16_t& sport_out, uint16_t& dport_out) {
    for_each_nlattr(buf, len, [&](uint16_t type, const uint8_t* val, size_t vlen) {
        if (type == CTA_TUPLE_IP) {
            parse_tuple_ip(val, vlen, src_out, dst_out);
        } else if (type == CTA_TUPLE_PROTO) {
            parse_tuple_proto(val, vlen, proto_out, sport_out, dport_out);
        }
    });
}

void parse_counters(const uint8_t* buf, size_t len, uint64_t& packets_out, uint64_t& bytes_out) {
    for_each_nlattr(buf, len, [&](uint16_t type, const uint8_t* val, size_t vlen) {
        if (type == CTA_COUNTERS_PACKETS && vlen == 8) {
            packets_out = read_be64(val);
        } else if (type == CTA_COUNTERS_BYTES && vlen == 8) {
            bytes_out = read_be64(val);
        } else if (type == CTA_COUNTERS32_PACKETS && vlen == 4) {
            packets_out = read_be32(val);
        } else if (type == CTA_COUNTERS32_BYTES && vlen == 4) {
            bytes_out = read_be32(val);
        }
    });
}

}  // namespace

CtNetlinkMonitor::~CtNetlinkMonitor() {
    stop();
}

bool CtNetlinkMonitor::start() {
    if (active_.load(std::memory_order_acquire)) return true;

    UniqueFd nl(::socket(AF_NETLINK, SOCK_RAW | SOCK_NONBLOCK | SOCK_CLOEXEC, NETLINK_NETFILTER));
    if (!nl) {
        return false;
    }

    int rcvbuf = 512 * 1024;
    ::setsockopt(nl.get(), SOL_SOCKET, SO_RCVBUF, &rcvbuf, sizeof(rcvbuf));
    int one = 1;
    ::setsockopt(nl.get(), SOL_NETLINK, NETLINK_NO_ENOBUFS, &one, sizeof(one));

    struct sockaddr_nl sa{};
    sa.nl_family = AF_NETLINK;
    sa.nl_pid = 0;
    sa.nl_groups = 0;
    if (::bind(nl.get(), reinterpret_cast<struct sockaddr*>(&sa), sizeof(sa)) != 0) {
        return false;
    }

    int grp_destroy = NFNLGRP_CONNTRACK_DESTROY;
    if (::setsockopt(nl.get(), SOL_NETLINK, NETLINK_ADD_MEMBERSHIP, &grp_destroy, sizeof(grp_destroy)) != 0) {
        return false;
    }

    UniqueFd wfd(::eventfd(0, EFD_NONBLOCK | EFD_CLOEXEC));
    if (!wfd) {
        return false;
    }

    nl_fd_ = std::move(nl);
    wake_fd_ = std::move(wfd);
    active_.store(true, std::memory_order_release);
    thread_ = std::jthread([this](std::stop_token st) { run_loop(st); });
    return true;
}

void CtNetlinkMonitor::wake() {
    if (wake_fd_) {
        uint64_t val = 1;
        ssize_t r = ::write(wake_fd_.get(), &val, sizeof(val));
        (void)r;
    }
}

void CtNetlinkMonitor::stop() {
    active_.store(false, std::memory_order_release);
    if (thread_.joinable()) {
        thread_.request_stop();
        wake();
        thread_.join();
    }
    nl_fd_.reset();
    wake_fd_.reset();
}

bool CtNetlinkMonitor::parse_ctnetlink_msg(const uint8_t* data, size_t len, ClosedFlowEvent& out) {
    if (!data || len < NLMSG_HDRLEN + sizeof(struct nfgenmsg)) return false;

    struct nlmsghdr nlh{};
    std::memcpy(&nlh, data, sizeof(nlh));
    if (nlh.nlmsg_len < NLMSG_HDRLEN + sizeof(struct nfgenmsg) || nlh.nlmsg_len > len) {
        return false;
    }

    uint8_t subsys = NFNL_SUBSYS_ID(nlh.nlmsg_type);
    if (subsys != NFNL_SUBSYS_CTNETLINK) {
        return false;
    }

    struct nfgenmsg nfmsg{};
    std::memcpy(&nfmsg, data + NLMSG_HDRLEN, sizeof(nfmsg));

    out = ClosedFlowEvent{};
    out.ts_ms = now_wall_ms();
    out.l3 = (nfmsg.nfgen_family == AF_INET6) ? "ipv6" : "ipv4";

    size_t attr_off = NLMSG_HDRLEN + NLMSG_ALIGN(sizeof(struct nfgenmsg));
    if (attr_off > nlh.nlmsg_len) return false;
    const uint8_t* attrs = data + attr_off;
    size_t attrs_len = static_cast<size_t>(nlh.nlmsg_len) - attr_off;

    for_each_nlattr(attrs, attrs_len, [&](uint16_t type, const uint8_t* val, size_t vlen) {
        if (type == CTA_TUPLE_ORIG) {
            parse_tuple(val, vlen, out.orig_src, out.orig_dst, &out.proto, out.orig_sport, out.orig_dport);
        } else if (type == CTA_TUPLE_REPLY) {
            parse_tuple(val, vlen, out.reply_src, out.reply_dst, nullptr, out.reply_sport, out.reply_dport);
        } else if (type == CTA_COUNTERS_ORIG) {
            parse_counters(val, vlen, out.orig_packets, out.orig_bytes);
        } else if (type == CTA_COUNTERS_REPLY) {
            parse_counters(val, vlen, out.reply_packets, out.reply_bytes);
        } else if (type == CTA_MARK && vlen == 4) {
            out.mark = read_be32(val);
        }
    });

    return !out.orig_src.empty() && !out.orig_dst.empty();
}

void CtNetlinkMonitor::run_loop(std::stop_token st) {
    uint8_t buf[32768];
    while (!st.stop_requested() && active_.load(std::memory_order_acquire)) {
        struct pollfd pfds[2]{
            {nl_fd_.get(), POLLIN, 0},
            {wake_fd_.get(), POLLIN, 0},
        };
        int pr = ::poll(pfds, 2, 500);
        if (pr < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (pfds[1].revents & POLLIN) {
            uint64_t tmp = 0;
            while (::read(wake_fd_.get(), &tmp, sizeof(tmp)) > 0) {}
        }
        if (st.stop_requested()) break;
        if (!(pfds[0].revents & POLLIN)) continue;

        for (;;) {
            ssize_t n = ::recv(nl_fd_.get(), buf, sizeof(buf), 0);
            if (n < 0) {
                if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) break;
                if (errno == ENOBUFS) continue;
                active_.store(false, std::memory_order_release);
                return;
            }
            if (n == 0) break;

            size_t total = static_cast<size_t>(n);
            size_t off = 0;
            std::vector<ClosedFlowEvent> batch_closed;
            uint64_t batch_events = 0;

            while (off + NLMSG_HDRLEN <= total) {
                struct nlmsghdr nlh{};
                std::memcpy(&nlh, buf + off, sizeof(nlh));
                if (nlh.nlmsg_len < NLMSG_HDRLEN || nlh.nlmsg_len > total - off) {
                    break;
                }
                if (NFNL_SUBSYS_ID(nlh.nlmsg_type) == NFNL_SUBSYS_CTNETLINK) {
                    ++batch_events;
                    if (NFNL_MSG_TYPE(nlh.nlmsg_type) == IPCTNL_MSG_CT_DELETE) {
                        ClosedFlowEvent ev;
                        if (parse_ctnetlink_msg(buf + off, nlh.nlmsg_len, ev)) {
                            batch_closed.push_back(std::move(ev));
                        }
                    }
                }
                size_t step = NLMSG_ALIGN(static_cast<size_t>(nlh.nlmsg_len));
                if (step == 0 || step > total - off) break;
                off += step;
            }

            if (batch_events > 0) {
                events_received_.fetch_add(batch_events, std::memory_order_relaxed);
            }
            if (!batch_closed.empty()) {
                std::lock_guard<std::mutex> lk(mu_);
                for (auto& ev : batch_closed) {
                    recent_closed_.push_back(std::move(ev));
                    while (recent_closed_.size() > kMaxClosedRing) {
                        recent_closed_.pop_front();
                    }
                }
            }
        }
    }
}

std::vector<ClosedFlowEvent> CtNetlinkMonitor::drain_recent_closed(int64_t now_ms) {
    std::lock_guard<std::mutex> lk(mu_);
    std::vector<ClosedFlowEvent> out;
    out.reserve(recent_closed_.size());
    for (auto& ev : recent_closed_) {
        if (now_ms > 0 && ev.ts_ms > 0 && now_ms > ev.ts_ms && (now_ms - ev.ts_ms) > kMaxEventAgeMs) {
            continue;
        }
        out.push_back(std::move(ev));
    }
    recent_closed_.clear();
    return out;
}

}  // namespace sm
