#include "alerts.hpp"

#include <arpa/inet.h>
#include <netdb.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <syslog.h>
#include <unistd.h>

#include <algorithm>
#include <cctype>
#include <cerrno>
#include <cstdio>
#include <cstring>

namespace sm {

namespace {

bool is_carrier_down_state(std::string_view st) noexcept {
    return st == "down" || st == "lowerlayerdown" || st == "notpresent";
}

struct ParsedHttpUrl {
    bool is_https{false};
    std::string host;
    uint16_t port{80};
    std::string path{"/"};
};

bool parse_http_url(std::string_view url, ParsedHttpUrl& out) {
    if (url.empty() || url.size() > 512) return false;
    for (unsigned char c : url) {
        if (c <= 0x20 || c == 0x7F || c == '"' || c == '\'' || c == '`' || c == '\\') {
            return false;
        }
    }
    if (url.rfind("http://", 0) == 0) {
        out.is_https = false;
        out.port = 80;
        url.remove_prefix(7);
    } else if (url.rfind("https://", 0) == 0) {
        out.is_https = true;
        out.port = 443;
        url.remove_prefix(8);
    } else {
        return false;
    }

    size_t slash = url.find('/');
    std::string_view authority = (slash == std::string_view::npos) ? url : url.substr(0, slash);
    out.path = (slash == std::string_view::npos) ? "/" : std::string(url.substr(slash));
    if (authority.empty()) return false;
    if (authority.find('@') != std::string_view::npos) return false;

    if (authority.front() == '[') {
        size_t rb = authority.find(']');
        if (rb == std::string_view::npos || rb == 1) return false;
        out.host = std::string(authority.substr(1, rb - 1));
        if (rb + 1 < authority.size()) {
            if (authority[rb + 1] != ':') return false;
            auto pv = parse_u64(authority.substr(rb + 2));
            if (!pv || *pv == 0 || *pv > 65535) return false;
            out.port = static_cast<uint16_t>(*pv);
        }
    } else {
        size_t colon = authority.rfind(':');
        if (colon != std::string_view::npos) {
            out.host = std::string(authority.substr(0, colon));
            auto pv = parse_u64(authority.substr(colon + 1));
            if (!pv || *pv == 0 || *pv > 65535) return false;
            out.port = static_cast<uint16_t>(*pv);
        } else {
            out.host = std::string(authority);
        }
    }
    return !out.host.empty();
}

std::string build_webhook_payload(const AlertItem& item) {
    JsonWriter w(512);
    w.begin_object();
    w.kv_int("schema_version", 2);
    w.kv_uint("id", item.id);
    w.kv_int("ts_ms", item.ts_ms);
    w.kv_string("rule", item.rule);
    w.kv_string("severity", item.severity);
    w.kv_string("title", item.title);
    w.kv_string("detail", item.detail);
    w.kv_string("entity_key", item.entity_key);
    w.end_object();
    return w.take();
}

bool send_http_post_socket(const ParsedHttpUrl& pu, const std::string& payload) {
    // Try direct numeric IP first (avoids getaddrinfo on static builds)
    struct in_addr in4{};
    struct in6_addr in6{};
    sockaddr_storage ss{};
    socklen_t slen = 0;
    int family = 0;

    if (::inet_pton(AF_INET, pu.host.c_str(), &in4) == 1) {
        family = AF_INET;
        auto* s4 = reinterpret_cast<sockaddr_in*>(&ss);
        s4->sin_family = AF_INET;
        s4->sin_port = htons(pu.port);
        s4->sin_addr = in4;
        slen = sizeof(sockaddr_in);
    } else if (::inet_pton(AF_INET6, pu.host.c_str(), &in6) == 1) {
        family = AF_INET6;
        auto* s6 = reinterpret_cast<sockaddr_in6*>(&ss);
        s6->sin6_family = AF_INET6;
        s6->sin6_port = htons(pu.port);
        s6->sin6_addr = in6;
        slen = sizeof(sockaddr_in6);
    } else {
        struct addrinfo hints{};
        hints.ai_family = AF_UNSPEC;
        hints.ai_socktype = SOCK_STREAM;
        struct addrinfo* res = nullptr;
        std::string port_s = std::to_string(pu.port);
        if (::getaddrinfo(pu.host.c_str(), port_s.c_str(), &hints, &res) != 0 || !res) {
            return false;
        }
        family = res->ai_family;
        slen = res->ai_addrlen;
        if (slen <= sizeof(ss)) {
            std::memcpy(&ss, res->ai_addr, slen);
        } else {
            ::freeaddrinfo(res);
            return false;
        }
        ::freeaddrinfo(res);
    }

    UniqueFd fd(::socket(family, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0));
    if (!fd) return false;

    const int64_t deadline = now_steady_ms() + 3000;
    int rc = ::connect(fd.get(), reinterpret_cast<const sockaddr*>(&ss), slen);
    if (rc < 0) {
        if (errno != EINPROGRESS) return false;
        int rem = static_cast<int>(deadline - now_steady_ms());
        if (rem <= 0) return false;
        if (poll_fd_eintr(fd.get(), POLLOUT, rem) <= 0) return false;
        int so_err = 0;
        socklen_t elen = sizeof(so_err);
        if (::getsockopt(fd.get(), SOL_SOCKET, SO_ERROR, &so_err, &elen) < 0 || so_err != 0) {
            return false;
        }
    }

    std::string host_hdr = (pu.host.find(':') != std::string::npos) ? ("[" + pu.host + "]") : pu.host;
    if (pu.port != 80) host_hdr += ":" + std::to_string(pu.port);

    std::string req;
    req.reserve(256 + payload.size());
    req.append("POST ");
    req.append(pu.path);
    req.append(" HTTP/1.1\r\nHost: ");
    req.append(host_hdr);
    req.append("\r\nUser-Agent: observatory_d/2.0\r\nContent-Type: application/json\r\nContent-Length: ");
    req.append(std::to_string(payload.size()));
    req.append("\r\nConnection: close\r\n\r\n");
    req.append(payload);

    size_t sent = 0;
    while (sent < req.size()) {
        int rem = static_cast<int>(deadline - now_steady_ms());
        if (rem <= 0) return false;
        if (poll_fd_eintr(fd.get(), POLLOUT, rem) <= 0) return false;
        ssize_t n = ::send(fd.get(), req.data() + sent, req.size() - sent, MSG_NOSIGNAL);
        if (n > 0) sent += static_cast<size_t>(n);
        else if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR)) continue;
        else return false;
    }

    char rbuf[512];
    int rem = static_cast<int>(deadline - now_steady_ms());
    if (rem > 0) {
        if (poll_fd_eintr(fd.get(), POLLIN, std::min(rem, 1500)) > 0) {
            ssize_t r = ::recv(fd.get(), rbuf, sizeof(rbuf), 0);
            (void)r;
        }
    }
    return true;
}

}  // namespace

AlertEngine::~AlertEngine() {
    stop();
}

bool AlertEngine::is_valid_webhook_url(std::string_view url) noexcept {
    if (url.empty()) return false;
    ParsedHttpUrl pu;
    if (!parse_http_url(url, pu)) return false;

    std::string h = to_lower_ascii(pu.host);
    if (h == "localhost" || h.ends_with(".localhost")) return false;

    if (is_valid_ipv4(h)) {
        struct in_addr a{};
        if (::inet_pton(AF_INET, h.c_str(), &a) != 1) return false;
        uint32_t v = ntohl(a.s_addr);
        if ((v >> 24) == 127) return false;    // 127.0.0.0/8 loopback
        if ((v >> 24) == 0) return false;      // 0.0.0.0/8 unspecified
        if ((v >> 16) == 0xA9FE) return false; // 169.254.0.0/16 link-local
    } else if (is_valid_ipv6(h)) {
        std::string norm = normalize_ip(h);
        if (norm == "::1" || norm == "::") return false;
        if (norm.rfind("fe80:", 0) == 0) return false;
        if (norm.rfind("::ffff:127.", 0) == 0 || norm.rfind("::ffff:0.", 0) == 0 ||
            norm.rfind("::ffff:169.254.", 0) == 0) {
            return false;
        }
    }
    return true;
}

void AlertEngine::configure(const AlertConfig& cfg) {
    std::lock_guard<std::mutex> lk(mu_);
    cfg_ = cfg;
    cfg_.webhook_url = std::string(trim_sv(cfg_.webhook_url));
    if (!cfg_.webhook_url.empty() && !is_valid_webhook_url(cfg_.webhook_url)) {
        cfg_.webhook_url.clear();
    }
    if (cfg_.doh_threshold < 1) cfg_.doh_threshold = 1;
    if (cfg_.rtt_threshold_ms < 10) cfg_.rtt_threshold_ms = 10;
    if (cfg_.ct_pct_threshold < 10) cfg_.ct_pct_threshold = 10;
    if (cfg_.ct_pct_threshold > 100) cfg_.ct_pct_threshold = 100;
    if (cfg_.cooldown_sec < 1) cfg_.cooldown_sec = 1;
}

AlertConfig AlertEngine::config() const {
    std::lock_guard<std::mutex> lk(mu_);
    return cfg_;
}

void AlertEngine::start() {
    if (running_.exchange(true, std::memory_order_acq_rel)) return;
    ::openlog("observatory_d", LOG_PID, LOG_DAEMON);
    wh_thread_ = std::jthread([this](std::stop_token st) { webhook_worker(st); });
}

void AlertEngine::stop() {
    if (!running_.exchange(false, std::memory_order_acq_rel)) return;
    {
        std::lock_guard<std::mutex> lk(wh_mu_);
        wh_queue_.clear();
    }
    if (wh_thread_.joinable()) {
        wh_thread_.request_stop();
        wh_cv_.notify_all();
        wh_thread_.join();
    }
}

void AlertEngine::deliver_webhook(const std::string& url, const std::string& json_payload) {
    ParsedHttpUrl pu;
    if (!parse_http_url(url, pu)) return;
    if (!pu.is_https) {
        (void)send_http_post_socket(pu, json_payload);
        return;
    }
    (void)run_exec_capture(
        {"curl", "-sS", "-m", "3", "-X", "POST", "-H", "Content-Type: application/json",
         "-d", json_payload, url},
        3500, 16384);
}

void AlertEngine::webhook_worker(std::stop_token st) {
    while (!st.stop_requested() && running_.load(std::memory_order_acquire)) {
        WebhookTask task;
        {
            std::unique_lock<std::mutex> lk(wh_mu_);
            wh_cv_.wait(lk, st, [this]() {
                return !running_.load(std::memory_order_acquire) || !wh_queue_.empty();
            });
            if (st.stop_requested() || !running_.load(std::memory_order_acquire)) break;
            if (wh_queue_.empty()) continue;
            task = std::move(wh_queue_.front());
            wh_queue_.pop_front();
        }
        deliver_webhook(task.url, task.json_payload);
    }
}

std::vector<AlertItem> AlertEngine::evaluate(int64_t now_ms,
                                             const FastSnapshot& fast,
                                             const ConntrackSnapshot& ct,
                                             double wan_rtt_ms,
                                             int64_t wan_rtt_sample_ms) {
    if (now_ms <= 0) now_ms = now_wall_ms();

    std::vector<AlertItem> emitted;
    bool syslog_on = false;
    std::string webhook_url;

    {
        std::lock_guard<std::mutex> lk(mu_);
        if (!cfg_.enabled) return emitted;

        syslog_on = cfg_.syslog_enabled;
        webhook_url = cfg_.webhook_url;
        const int64_t cooldown_ms = static_cast<int64_t>(cfg_.cooldown_sec) * 1000;

        for (auto lit = last_fired_ms_.begin(); lit != last_fired_ms_.end(); ) {
            if (now_ms < lit->second || (now_ms - lit->second) >= cooldown_ms) {
                lit = last_fired_ms_.erase(lit);
            } else {
                ++lit;
            }
        }
        while (last_fired_ms_.size() >= 2048) {
            last_fired_ms_.erase(last_fired_ms_.begin());
        }

        auto maybe_emit = [&](std::string rule,
                              std::string severity,
                              std::string title,
                              std::string detail,
                              std::string entity_key) {
            std::string ck = rule + "|" + entity_key;
            auto lit = last_fired_ms_.find(ck);
            if (lit != last_fired_ms_.end() && now_ms >= lit->second && (now_ms - lit->second) < cooldown_ms) {
                return;
            }
            last_fired_ms_[ck] = now_ms;

            AlertItem item;
            item.id = next_id_++;
            item.ts_ms = now_ms;
            item.rule = std::move(rule);
            item.severity = std::move(severity);
            item.title = std::move(title);
            item.detail = std::move(detail);
            item.entity_key = std::move(entity_key);
            item.acked = false;

            alerts_.push_back(item);
            while (alerts_.size() > kMaxAlertHistory) {
                alerts_.pop_front();
            }
            emitted.push_back(std::move(item));
        };

        // 1) WAN / VPN carrier down (with warm-up / up->down transition)
        if (cfg_.wan_down) {
            for (const auto& iface : fast.interfaces) {
                if (iface.name.empty() || iface.is_dsa_conduit) continue;
                bool is_uplink = (iface.role == "wan" || iface.name == fast.wan_iface || iface.role == "vpn_uplink");
                if (!is_uplink) continue;

                std::string ck = "wan_down|" + iface.name;
                if (iface.state == "up") {
                    iface_was_up_[iface.name] = true;
                    iface_down_streak_[iface.name] = 0;
                    active_conditions_.erase(ck);
                } else if (is_carrier_down_state(iface.state)) {
                    int streak = ++iface_down_streak_[iface.name];
                    bool transitioned = iface_was_up_[iface.name];
                    if ((transitioned || streak >= 2) && !active_conditions_.contains(ck)) {
                        active_conditions_.insert(ck);
                        maybe_emit(
                            "wan_down",
                            "error",
                            "Аплинк недоступен: " + iface.name,
                            "Интерфейс " + iface.name + " (" + iface.role + ") в состоянии " + iface.state,
                            iface.name);
                    }
                }
            }
        }

        // 2) High WAN/DNS RTT with sustained-sample confirmation and 15% hysteresis.
        // Evaluate() is also called on fast/slow UI ticks with a cached probe value,
        // so only fresh probe samples update the streak. Requiring two consecutive
        // over-threshold probes suppresses single-sample spikes during heavy WAN load.
        {
            const std::string ck = "high_rtt|wan";
            const int64_t sample_ms = (wan_rtt_sample_ms >= 0) ? wan_rtt_sample_ms : now_ms;
            if (wan_rtt_ms >= 0.0 && sample_ms != last_rtt_sample_ms_) {
                last_rtt_sample_ms_ = sample_ms;
                double thresh = static_cast<double>(cfg_.rtt_threshold_ms);
                if (wan_rtt_ms > thresh) {
                    if (rtt_high_streak_ < 2) ++rtt_high_streak_;
                    if (rtt_high_streak_ >= 2 && !active_conditions_.contains(ck)) {
                        active_conditions_.insert(ck);
                        char buf[96]{};
                        std::snprintf(buf, sizeof(buf), "RTT %.1f мс > порога %d мс", wan_rtt_ms, cfg_.rtt_threshold_ms);
                        maybe_emit(
                            "high_rtt",
                            (wan_rtt_ms > thresh * 2.0) ? "error" : "warning",
                            "Высокая задержка WAN/DNS",
                            buf,
                            "wan");
                    }
                } else if (wan_rtt_ms < thresh * 0.85) {
                    rtt_high_streak_ = 0;
                    active_conditions_.erase(ck);
                } else {
                    rtt_high_streak_ = 0;
                }
            }
        }

        // 3) New LAN client MAC detection (after baseline tick)
        if (cfg_.new_client) {
            if (!mac_baseline_done_) {
                for (const auto& c : ct.clients) {
                    if (!c.is_router && !c.mac.empty()) {
                        if (known_macs_.size() >= kMaxKnownMacs) break;
                        known_macs_.insert(to_lower_ascii(c.mac));
                    }
                }
                mac_baseline_done_ = true;
            } else {
                for (const auto& c : ct.clients) {
                    if (c.is_router || c.mac.empty()) continue;
                    std::string mac = to_lower_ascii(c.mac);
                    if (known_macs_.contains(mac)) continue;
                    if (known_macs_.size() >= kMaxKnownMacs) {
                        std::unordered_set<std::string> active_macs;
                        active_macs.reserve(ct.clients.size());
                        for (const auto& ac : ct.clients) {
                            if (!ac.is_router && !ac.mac.empty()) {
                                active_macs.insert(to_lower_ascii(ac.mac));
                            }
                        }
                        for (auto kit = known_macs_.begin(); kit != known_macs_.end(); ) {
                            if (!active_macs.contains(*kit)) {
                                kit = known_macs_.erase(kit);
                            } else {
                                ++kit;
                            }
                        }
                    }
                    if (known_macs_.size() >= kMaxKnownMacs) continue;
                    if (known_macs_.insert(mac).second) {
                        std::string label = !c.name.empty() ? c.name : c.ip;
                        maybe_emit(
                            "new_client",
                            "info",
                            "Новое устройство в сети: " + label,
                            "IP: " + c.ip + ", MAC: " + mac + (!c.dev.empty() ? (", dev: " + c.dev) : ""),
                            mac);
                    }
                }
            }
        }

        // 4) DoH / unencrypted external DNS spike with hysteresis
        {
            const std::string ck = "doh_spike|dns_bypass";
            uint64_t bypass_total = ct.summary.dot_doh_flows + ct.summary.ext_dns53_flows;
            uint64_t thresh = static_cast<uint64_t>(cfg_.doh_threshold);
            if (bypass_total >= thresh) {
                if (!active_conditions_.contains(ck)) {
                    active_conditions_.insert(ck);
                    char buf[128]{};
                    std::snprintf(buf, sizeof(buf),
                                  "Обнаружено %llu DoT/DoH и %llu внешних DNS:53 потоков (порог %llu)",
                                  static_cast<unsigned long long>(ct.summary.dot_doh_flows),
                                  static_cast<unsigned long long>(ct.summary.ext_dns53_flows),
                                  static_cast<unsigned long long>(thresh));
                    maybe_emit("doh_spike", "warning", "Всплеск обходных DNS/DoH потоков", buf, "dns_bypass");
                }
            } else if (bypass_total * 10 < thresh * 7) {
                active_conditions_.erase(ck);
            }
        }

        // 5) Conntrack table utilization threshold with 10% hysteresis
        if (fast.router.conntrack_max > 0) {
            const std::string ck = "conntrack_high|conntrack";
            int pct = static_cast<int>((fast.router.conntrack_count * 100) / fast.router.conntrack_max);
            if (pct >= cfg_.ct_pct_threshold) {
                if (!active_conditions_.contains(ck)) {
                    active_conditions_.insert(ck);
                    char buf[128]{};
                    std::snprintf(buf, sizeof(buf),
                                  "Таблица conntrack заполнена на %d%% (%llu / %llu)",
                                  pct,
                                  static_cast<unsigned long long>(fast.router.conntrack_count),
                                  static_cast<unsigned long long>(fast.router.conntrack_max));
                    maybe_emit("conntrack_high",
                               (pct >= 95) ? "error" : "warning",
                               "Высокое заполнение conntrack",
                               buf,
                               "conntrack");
                }
            } else if (pct < std::max(0, cfg_.ct_pct_threshold - 10)) {
                active_conditions_.erase(ck);
            }
        }
    }

    if (!emitted.empty()) {
        if (syslog_on) {
            for (const auto& item : emitted) {
                int prio = LOG_NOTICE;
                if (item.severity == "error") prio = LOG_ERR;
                else if (item.severity == "warning") prio = LOG_WARNING;
                ::syslog(LOG_DAEMON | prio, "observatory[%s]: %s - %s",
                         item.rule.c_str(), item.title.c_str(), item.detail.c_str());
            }
        }
        if (!webhook_url.empty() && running_.load(std::memory_order_acquire)) {
            std::lock_guard<std::mutex> wlk(wh_mu_);
            for (const auto& item : emitted) {
                if (wh_queue_.size() >= kMaxWebhookQueue) {
                    wh_queue_.pop_front();
                }
                wh_queue_.push_back(WebhookTask{webhook_url, build_webhook_payload(item)});
            }
            wh_cv_.notify_one();
        }
    }

    return emitted;
}

std::optional<AlertItem> AlertEngine::emit_external(int64_t now_ms,
                                                    std::string rule,
                                                    std::string severity,
                                                    std::string title,
                                                    std::string detail,
                                                    std::string entity_key,
                                                    bool bypass_cooldown) {
    if (now_ms <= 0) now_ms = now_wall_ms();

    AlertItem item;
    bool syslog_on = false;
    std::string webhook_url;

    {
        std::lock_guard<std::mutex> lk(mu_);
        if (!cfg_.enabled) return std::nullopt;

        const int64_t cooldown_ms = static_cast<int64_t>(cfg_.cooldown_sec) * 1000;
        const std::string ck = rule + "|" + entity_key;
        if (!bypass_cooldown) {
            auto lit = last_fired_ms_.find(ck);
            if (lit != last_fired_ms_.end() && now_ms >= lit->second && (now_ms - lit->second) < cooldown_ms) {
                return std::nullopt;
            }
        }
        last_fired_ms_[ck] = now_ms;
        while (last_fired_ms_.size() >= 2048) {
            last_fired_ms_.erase(last_fired_ms_.begin());
        }

        item.id = next_id_++;
        item.ts_ms = now_ms;
        item.rule = std::move(rule);
        item.severity = std::move(severity);
        item.title = std::move(title);
        item.detail = std::move(detail);
        item.entity_key = std::move(entity_key);
        item.acked = false;

        alerts_.push_back(item);
        while (alerts_.size() > kMaxAlertHistory) {
            alerts_.pop_front();
        }
        syslog_on = cfg_.syslog_enabled;
        webhook_url = cfg_.webhook_url;
    }

    if (syslog_on) {
        int prio = LOG_NOTICE;
        if (item.severity == "error") prio = LOG_ERR;
        else if (item.severity == "warning") prio = LOG_WARNING;
        ::syslog(LOG_DAEMON | prio, "observatory[%s]: %s - %s",
                 item.rule.c_str(), item.title.c_str(), item.detail.c_str());
    }
    if (!webhook_url.empty() && running_.load(std::memory_order_acquire)) {
        std::lock_guard<std::mutex> wlk(wh_mu_);
        if (wh_queue_.size() >= kMaxWebhookQueue) {
            wh_queue_.pop_front();
        }
        wh_queue_.push_back(WebhookTask{webhook_url, build_webhook_payload(item)});
        wh_cv_.notify_one();
    }

    return item;
}

bool AlertEngine::ack(uint64_t id) {
    std::lock_guard<std::mutex> lk(mu_);
    for (auto& a : alerts_) {
        if (a.id == id) {
            a.acked = true;
            return true;
        }
    }
    return false;
}

void AlertEngine::clear() {
    std::lock_guard<std::mutex> lk(mu_);
    alerts_.clear();
    active_conditions_.clear();
    last_fired_ms_.clear();
    rtt_high_streak_ = 0;
}

size_t AlertEngine::active_unacked_count() const {
    std::lock_guard<std::mutex> lk(mu_);
    size_t n = 0;
    for (const auto& a : alerts_) {
        if (!a.acked) ++n;
    }
    return n;
}

std::string AlertEngine::build_alerts_json() const {
    std::lock_guard<std::mutex> lk(mu_);
    size_t unacked = 0;
    for (const auto& a : alerts_) {
        if (!a.acked) ++unacked;
    }

    JsonWriter w(2048);
    w.begin_object();
    w.kv_bool("ok", true);
    w.kv_int("schema_version", 2);
    w.kv_bool("enabled", cfg_.enabled);
    w.kv_uint("unacked", unacked);
    w.key("alerts");
    w.begin_array();
    for (auto rit = alerts_.rbegin(); rit != alerts_.rend(); ++rit) {
        const auto& a = *rit;
        w.begin_object();
        w.kv_uint("id", a.id);
        w.kv_int("ts_ms", a.ts_ms);
        w.kv_string("rule", a.rule);
        w.kv_string("severity", a.severity);
        w.kv_string("title", a.title);
        w.kv_string("detail", a.detail);
        w.kv_string("entity_key", a.entity_key);
        w.kv_bool("acked", a.acked);
        w.end_object();
    }
    w.end_array();
    w.end_object();
    return w.take();
}

}  // namespace sm
