#include "history_store.hpp"

#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <array>
#include <cerrno>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <ctime>

namespace sm {

namespace {

constexpr char kMagic[4] = {'S', 'M', 'H', '2'};
constexpr uint32_t kFormatVersion = 2;
constexpr size_t kHeaderSize = 16;
constexpr size_t kMaxFileSize = 16 * 1024 * 1024;
constexpr size_t kMaxStringLen = 512;

uint32_t compute_crc32(const uint8_t* data, size_t len) noexcept {
    uint32_t crc = 0xFFFFFFFFu;
    for (size_t i = 0; i < len; ++i) {
        crc ^= data[i];
        for (int b = 0; b < 8; ++b) {
            uint32_t mask = -(crc & 1u);
            crc = (crc >> 1) ^ (0xEDB88320u & mask);
        }
    }
    return ~crc;
}

void write_u16(std::string& out, uint16_t v) {
    uint8_t b[2]{
        static_cast<uint8_t>(v & 0xFFu),
        static_cast<uint8_t>((v >> 8) & 0xFFu),
    };
    out.append(reinterpret_cast<const char*>(b), sizeof(b));
}

void write_u32(std::string& out, uint32_t v) {
    uint8_t b[4]{
        static_cast<uint8_t>(v & 0xFFu),
        static_cast<uint8_t>((v >> 8) & 0xFFu),
        static_cast<uint8_t>((v >> 16) & 0xFFu),
        static_cast<uint8_t>((v >> 24) & 0xFFu),
    };
    out.append(reinterpret_cast<const char*>(b), sizeof(b));
}

void write_u64(std::string& out, uint64_t v) {
    uint8_t b[8]{};
    for (int i = 0; i < 8; ++i) {
        b[i] = static_cast<uint8_t>((v >> (i * 8)) & 0xFFu);
    }
    out.append(reinterpret_cast<const char*>(b), sizeof(b));
}

void write_i64(std::string& out, int64_t v) {
    uint64_t u = 0;
    std::memcpy(&u, &v, sizeof(u));
    write_u64(out, u);
}

void write_str(std::string& out, std::string_view sv) {
    uint16_t len = static_cast<uint16_t>(std::min(sv.size(), kMaxStringLen));
    write_u16(out, len);
    if (len > 0) out.append(sv.data(), len);
}

class BinReader {
public:
    BinReader(const uint8_t* data, size_t len) noexcept : data_(data), len_(len) {}

    bool read_u16(uint16_t& out) noexcept {
        if (pos_ + 2 > len_) return false;
        out = static_cast<uint16_t>(data_[pos_]) |
              (static_cast<uint16_t>(data_[pos_ + 1]) << 8);
        pos_ += 2;
        return true;
    }

    bool read_u32(uint32_t& out) noexcept {
        if (pos_ + 4 > len_) return false;
        out = static_cast<uint32_t>(data_[pos_]) |
              (static_cast<uint32_t>(data_[pos_ + 1]) << 8) |
              (static_cast<uint32_t>(data_[pos_ + 2]) << 16) |
              (static_cast<uint32_t>(data_[pos_ + 3]) << 24);
        pos_ += 4;
        return true;
    }

    bool read_u64(uint64_t& out) noexcept {
        if (pos_ + 8 > len_) return false;
        uint64_t v = 0;
        for (int i = 0; i < 8; ++i) {
            v |= static_cast<uint64_t>(data_[pos_ + i]) << (i * 8);
        }
        pos_ += 8;
        out = v;
        return true;
    }

    bool read_i64(int64_t& out) noexcept {
        uint64_t u = 0;
        if (!read_u64(u)) return false;
        std::memcpy(&out, &u, sizeof(out));
        return true;
    }

    bool read_str(std::string& out) {
        uint16_t len = 0;
        if (!read_u16(len)) return false;
        if (len > kMaxStringLen || pos_ + len > len_) return false;
        out.assign(reinterpret_cast<const char*>(data_ + pos_), len);
        pos_ += len;
        return true;
    }

    size_t remaining() const noexcept { return len_ - pos_; }

private:
    const uint8_t* data_;
    size_t len_;
    size_t pos_{0};
};

std::string infer_uplink_kind(std::string_view dev, bool is_clash_proxied) {
    if (is_clash_proxied) return "vpn";
    std::string low = to_lower_ascii(dev);
    if (low.rfind("wg", 0) == 0 || low.rfind("awg", 0) == 0 || low.rfind("tun", 0) == 0 ||
        low.rfind("tap", 0) == 0 || low.rfind("ovpn", 0) == 0 || low.rfind("warp", 0) == 0 ||
        low.rfind("sing", 0) == 0 || low.rfind("xray", 0) == 0 || low.rfind("tailscale", 0) == 0) {
        return "vpn";
    }
    return "wan";
}

template <typename MapT>
void prune_map_by_bytes(MapT& m, size_t max_items) {
    if (m.size() <= max_items) return;
    std::vector<std::pair<uint64_t, std::string>> items;
    items.reserve(m.size());
    for (const auto& [k, v] : m) {
        items.emplace_back(v.rx + v.tx, k);
    }
    std::nth_element(items.begin(), items.begin() + static_cast<ptrdiff_t>(max_items), items.end(),
                     [](const auto& a, const auto& b) { return a.first > b.first; });
    for (size_t i = max_items; i < items.size(); ++i) {
        m.erase(items[i].second);
    }
}

void ensure_parent_dir(const std::string& path) {
    size_t sl = path.rfind('/');
    if (sl == std::string::npos || sl == 0) return;
    std::string dir = path.substr(0, sl);
    struct stat st{};
    if (::stat(dir.c_str(), &st) != 0) {
        ::mkdir(dir.c_str(), 0755);
    }
}

std::string format_bucket_label(int64_t ts, bool month_day) {
    std::time_t tt = static_cast<std::time_t>(ts);
    struct tm lt{};
    if (!::localtime_r(&tt, &lt)) return std::to_string(ts);
    char buf[16]{};
    if (month_day) {
        std::snprintf(buf, sizeof(buf), "%02d.%02d", lt.tm_mday, lt.tm_mon + 1);
    } else {
        std::snprintf(buf, sizeof(buf), "%02d:%02d", lt.tm_hour, lt.tm_min);
    }
    return std::string(buf);
}

}  // namespace

HistoryStore::HistoryStore(std::string path) : path_(std::move(path)) {}

void HistoryStore::set_path(std::string path) {
    std::lock_guard<std::mutex> lk(mu_);
    if (!path.empty()) path_ = std::move(path);
}

std::string HistoryStore::path() const {
    std::lock_guard<std::mutex> lk(mu_);
    return path_;
}

bool HistoryStore::load() {
    std::lock_guard<std::mutex> lk(mu_);
    series_5m_.clear();
    series_1h_.clear();
    series_1d_.clear();
    dirty_ = false;

    std::string raw;
    if (!read_file_to_string(path_.c_str(), raw, kMaxFileSize)) {
        return false;
    }
    if (raw.size() < kHeaderSize) {
        return false;
    }
    if (std::memcmp(raw.data(), kMagic, sizeof(kMagic)) != 0) {
        return false;
    }

    const uint8_t* hdr_bytes = reinterpret_cast<const uint8_t*>(raw.data());
    BinReader hdr_reader(hdr_bytes + 4, kHeaderSize - 4);
    uint32_t version = 0;
    uint32_t expected_crc = 0;
    uint32_t payload_len = 0;
    if (!hdr_reader.read_u32(version) || !hdr_reader.read_u32(expected_crc) || !hdr_reader.read_u32(payload_len)) {
        return false;
    }
    if (version != kFormatVersion || payload_len != raw.size() - kHeaderSize) {
        return false;
    }

    const uint8_t* payload = hdr_bytes + kHeaderSize;
    if (compute_crc32(payload, payload_len) != expected_crc) {
        return false;
    }

    BinReader r(payload, payload_len);
    auto read_series = [&](std::vector<HistoryBucket>& dst, size_t max_cap) -> bool {
        uint32_t cnt = 0;
        if (!r.read_u32(cnt) || cnt > max_cap) return false;
        dst.clear();
        dst.reserve(cnt);
        for (uint32_t i = 0; i < cnt; ++i) {
            HistoryBucket b;
            if (!r.read_i64(b.ts) || !r.read_u64(b.rx_bytes) || !r.read_u64(b.tx_bytes)) return false;

            uint16_t nc = 0;
            if (!r.read_u16(nc) || nc > kMaxBucketClients) return false;
            for (uint16_t j = 0; j < nc; ++j) {
                std::string ip;
                BucketClient bc;
                if (!r.read_str(ip) || !r.read_str(bc.name) || !r.read_u64(bc.rx) || !r.read_u64(bc.tx)) {
                    return false;
                }
                if (!ip.empty()) b.clients.emplace(std::move(ip), std::move(bc));
            }

            uint16_t nu = 0;
            if (!r.read_u16(nu) || nu > kMaxBucketUplinks) return false;
            for (uint16_t j = 0; j < nu; ++j) {
                std::string dev;
                BucketUplink bu;
                if (!r.read_str(dev) || !r.read_str(bu.kind) || !r.read_u64(bu.rx) || !r.read_u64(bu.tx)) {
                    return false;
                }
                if (!dev.empty()) b.uplinks.emplace(std::move(dev), std::move(bu));
            }

            uint16_t nd = 0;
            if (!r.read_u16(nd) || nd > kMaxBucketDomains) return false;
            for (uint16_t j = 0; j < nd; ++j) {
                std::string dom;
                BucketTraffic bt;
                if (!r.read_str(dom) || !r.read_u64(bt.rx) || !r.read_u64(bt.tx)) {
                    return false;
                }
                if (!dom.empty()) b.domains.emplace(std::move(dom), std::move(bt));
            }
            dst.push_back(std::move(b));
        }
        return true;
    };

    if (!read_series(series_5m_, kMaxBuckets5m) ||
        !read_series(series_1h_, kMaxBuckets1h) ||
        !read_series(series_1d_, kMaxBuckets1d) ||
        r.remaining() != 0) {
        series_5m_.clear();
        series_1h_.clear();
        series_1d_.clear();
        return false;
    }

    return true;
}

bool HistoryStore::upsert_bucket_locked(
    std::vector<HistoryBucket>& series,
    int64_t width_sec,
    size_t max_buckets,
    int64_t now_sec,
    uint64_t rx_d,
    uint64_t tx_d,
    const std::unordered_map<std::string, BucketClient>& h_clients,
    const std::unordered_map<std::string, BucketUplink>& h_uplinks,
    const std::unordered_map<std::string, BucketTraffic>& h_domains) {
    int64_t bts = (now_sec / width_sec) * width_sec;
    HistoryBucket* b = nullptr;
    bool created = false;
    for (auto it = series.rbegin(); it != series.rend(); ++it) {
        if (it->ts == bts) {
            b = &(*it);
            break;
        }
    }
    if (!b) {
        HistoryBucket nb;
        nb.ts = bts;
        series.push_back(std::move(nb));
        std::sort(series.begin(), series.end(), [](const HistoryBucket& a, const HistoryBucket& c) {
            return a.ts < c.ts;
        });
        if (series.size() > max_buckets) {
            series.erase(series.begin(), series.begin() + static_cast<ptrdiff_t>(series.size() - max_buckets));
        }
        for (auto it = series.rbegin(); it != series.rend(); ++it) {
            if (it->ts == bts) {
                b = &(*it);
                break;
            }
        }
        created = true;
    }
    if (!b) return created;

    b->rx_bytes += rx_d;
    b->tx_bytes += tx_d;

    for (const auto& [ip, src] : h_clients) {
        if (src.rx == 0 && src.tx == 0) continue;
        auto& dst = b->clients[ip];
        if (!src.name.empty() && src.name != ip) dst.name = src.name;
        else if (dst.name.empty()) dst.name = ip;
        dst.rx += src.rx;
        dst.tx += src.tx;
    }
    prune_map_by_bytes(b->clients, kMaxBucketClients);

    for (const auto& [dev, src] : h_uplinks) {
        if (src.rx == 0 && src.tx == 0) continue;
        auto& dst = b->uplinks[dev];
        if (!src.kind.empty()) dst.kind = src.kind;
        dst.rx += src.rx;
        dst.tx += src.tx;
    }
    prune_map_by_bytes(b->uplinks, kMaxBucketUplinks);

    for (const auto& [dom, src] : h_domains) {
        if (src.rx == 0 && src.tx == 0) continue;
        auto& dst = b->domains[dom];
        dst.rx += src.rx;
        dst.tx += src.tx;
    }
    prune_map_by_bytes(b->domains, kMaxBucketDomains);

    return created;
}

void HistoryStore::record_sample(int64_t now_sec,
                                 uint64_t wan_rx_delta,
                                 uint64_t wan_tx_delta,
                                 const std::vector<ClientEntry>& clients,
                                 const std::vector<ConntrackFlow>& flows) {
    std::lock_guard<std::mutex> lk(mu_);
    if (now_sec <= 0) now_sec = static_cast<int64_t>(std::time(nullptr));
    if (last_flush_sec_ == 0) last_flush_sec_ = now_sec;
    last_sample_sec_ = now_sec;
    last_sample_mono_ms_ = now_steady_ms();

    std::unordered_map<std::string, std::string> client_names;
    client_names.reserve(clients.size());
    for (const auto& c : clients) {
        if (!c.ip.empty() && !c.name.empty()) {
            client_names[c.ip] = c.name;
        }
    }

    std::unordered_map<std::string, BucketClient> h_clients;
    std::unordered_map<std::string, BucketUplink> h_uplinks;
    std::unordered_map<std::string, BucketTraffic> h_domains;

    if (!flows.empty()) {
        for (const auto& f : flows) {
            if (f.id.empty() || f.is_management || f.is_local_service) continue;
            uint64_t drx = f.down_bytes;
            uint64_t dtx = f.up_bytes;
            auto pit = prev_flow_bytes_.find(f.id);
            if (pit != prev_flow_bytes_.end()) {
                drx = (f.down_bytes >= pit->second.down) ? (f.down_bytes - pit->second.down) : f.down_bytes;
                dtx = (f.up_bytes >= pit->second.up) ? (f.up_bytes - pit->second.up) : f.up_bytes;
                pit->second.down = f.down_bytes;
                pit->second.up = f.up_bytes;
                pit->second.last_seen_sec = now_sec;
            } else {
                prev_flow_bytes_[f.id] = PrevBytePair{f.up_bytes, f.down_bytes, now_sec};
            }
            if (drx == 0 && dtx == 0) continue;

            if (!f.client_ip.empty()) {
                auto& hc = h_clients[f.client_ip];
                if (hc.name.empty()) {
                    auto nit = client_names.find(f.client_ip);
                    hc.name = (nit != client_names.end()) ? nit->second : (!f.client_name.empty() ? f.client_name : f.client_ip);
                }
                hc.rx += drx;
                hc.tx += dtx;
            }
            if (!f.egress_dev.empty() && f.egress_dev != "local") {
                auto& hu = h_uplinks[f.egress_dev];
                hu.kind = infer_uplink_kind(f.egress_dev, f.is_clash_proxied);
                hu.rx += drx;
                hu.tx += dtx;
            }
            if (!f.domain.empty()) {
                auto& hd = h_domains[f.domain];
                hd.rx += drx;
                hd.tx += dtx;
            }
        }
        if (prev_flow_bytes_.size() > 4096) {
            for (auto it = prev_flow_bytes_.begin(); it != prev_flow_bytes_.end(); ) {
                if (now_sec - it->second.last_seen_sec > 600) it = prev_flow_bytes_.erase(it);
                else ++it;
            }
        }
    } else if (!clients.empty()) {
        for (const auto& c : clients) {
            if (c.ip.empty() || c.is_router) continue;
            uint64_t drx = c.down_bytes;
            uint64_t dtx = c.up_bytes;
            auto pit = prev_client_bytes_.find(c.ip);
            if (pit != prev_client_bytes_.end()) {
                drx = (c.down_bytes >= pit->second.down) ? (c.down_bytes - pit->second.down) : c.down_bytes;
                dtx = (c.up_bytes >= pit->second.up) ? (c.up_bytes - pit->second.up) : c.up_bytes;
                pit->second.down = c.down_bytes;
                pit->second.up = c.up_bytes;
                pit->second.last_seen_sec = now_sec;
            } else {
                prev_client_bytes_[c.ip] = PrevBytePair{c.up_bytes, c.down_bytes, now_sec};
            }
            if (drx == 0 && dtx == 0) continue;
            auto& hc = h_clients[c.ip];
            hc.name = c.name.empty() ? c.ip : c.name;
            hc.rx += drx;
            hc.tx += dtx;
        }
    }

    bool has_data = (wan_rx_delta > 0 || wan_tx_delta > 0 ||
                     !h_clients.empty() || !h_uplinks.empty() || !h_domains.empty());

    bool c1 = upsert_bucket_locked(series_5m_, 300, kMaxBuckets5m, now_sec, wan_rx_delta, wan_tx_delta, h_clients, h_uplinks, h_domains);
    bool c2 = upsert_bucket_locked(series_1h_, 3600, kMaxBuckets1h, now_sec, wan_rx_delta, wan_tx_delta, h_clients, h_uplinks, h_domains);
    bool c3 = upsert_bucket_locked(series_1d_, 86400, kMaxBuckets1d, now_sec, wan_rx_delta, wan_tx_delta, h_clients, h_uplinks, h_domains);

    if (has_data || c1 || c2 || c3) {
        dirty_ = true;
    }
}

bool HistoryStore::flush_unlocked(int64_t now_sec, bool force) {
    if (!dirty_ && !force) return false;
    if (!force && (last_flush_sec_ == 0 || (now_sec - last_flush_sec_) < kFlushIntervalSec)) {
        return false;
    }

    std::string payload;
    payload.reserve(8192);
    auto write_series = [&](const std::vector<HistoryBucket>& series) {
        write_u32(payload, static_cast<uint32_t>(series.size()));
        for (const auto& b : series) {
            write_i64(payload, b.ts);
            write_u64(payload, b.rx_bytes);
            write_u64(payload, b.tx_bytes);

            uint16_t nc = static_cast<uint16_t>(std::min(b.clients.size(), kMaxBucketClients));
            write_u16(payload, nc);
            uint16_t cnt = 0;
            for (const auto& [ip, bc] : b.clients) {
                if (cnt++ >= nc) break;
                write_str(payload, ip);
                write_str(payload, bc.name);
                write_u64(payload, bc.rx);
                write_u64(payload, bc.tx);
            }

            uint16_t nu = static_cast<uint16_t>(std::min(b.uplinks.size(), kMaxBucketUplinks));
            write_u16(payload, nu);
            cnt = 0;
            for (const auto& [dev, bu] : b.uplinks) {
                if (cnt++ >= nu) break;
                write_str(payload, dev);
                write_str(payload, bu.kind);
                write_u64(payload, bu.rx);
                write_u64(payload, bu.tx);
            }

            uint16_t nd = static_cast<uint16_t>(std::min(b.domains.size(), kMaxBucketDomains));
            write_u16(payload, nd);
            cnt = 0;
            for (const auto& [dom, bt] : b.domains) {
                if (cnt++ >= nd) break;
                write_str(payload, dom);
                write_u64(payload, bt.rx);
                write_u64(payload, bt.tx);
            }
        }
    };

    write_series(series_5m_);
    write_series(series_1h_);
    write_series(series_1d_);

    std::string file_buf;
    file_buf.reserve(kHeaderSize + payload.size());
    file_buf.append(kMagic, sizeof(kMagic));
    write_u32(file_buf, kFormatVersion);
    write_u32(file_buf, compute_crc32(reinterpret_cast<const uint8_t*>(payload.data()), payload.size()));
    write_u32(file_buf, static_cast<uint32_t>(payload.size()));
    file_buf.append(payload);

    ensure_parent_dir(path_);
    std::string tmp_path = path_ + ".tmp";
    UniqueFd fd(::open(tmp_path.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644));
    if (!fd) return false;

    size_t written = 0;
    while (written < file_buf.size()) {
        ssize_t n = ::write(fd.get(), file_buf.data() + written, file_buf.size() - written);
        if (n > 0) {
            written += static_cast<size_t>(n);
        } else if (n < 0 && errno == EINTR) {
            continue;
        } else {
            fd.reset();
            ::unlink(tmp_path.c_str());
            return false;
        }
    }

    if (::fsync(fd.get()) != 0) {
        fd.reset();
        ::unlink(tmp_path.c_str());
        return false;
    }
    fd.reset();

    if (::rename(tmp_path.c_str(), path_.c_str()) != 0) {
        ::unlink(tmp_path.c_str());
        return false;
    }

    last_flush_sec_ = now_sec;
    dirty_ = false;
    return true;
}

bool HistoryStore::flush_if_due(int64_t now_sec, bool force) {
    std::lock_guard<std::mutex> lk(mu_);
    if (now_sec <= 0) now_sec = static_cast<int64_t>(std::time(nullptr));
    return flush_unlocked(now_sec, force);
}

void HistoryStore::clear() {
    std::lock_guard<std::mutex> lk(mu_);
    series_5m_.clear();
    series_1h_.clear();
    series_1d_.clear();
    prev_flow_bytes_.clear();
    prev_client_bytes_.clear();
    last_sample_sec_ = 0;
    last_sample_mono_ms_ = 0;
    dirty_ = true;
    flush_unlocked(static_cast<int64_t>(std::time(nullptr)), true);
}

std::string HistoryStore::build_history_json(std::string_view range, int64_t now_sec_override) const {
    std::lock_guard<std::mutex> lk(mu_);

    std::string r = to_lower_ascii(trim_sv(range));
    if (r != "1h" && r != "24h" && r != "7d" && r != "30d") {
        r = "1h";
    }

    int64_t now_s = now_sec_override;
    if (now_s <= 0) {
        now_s = static_cast<int64_t>(std::time(nullptr));
        if (last_sample_sec_ > 0 && last_sample_mono_ms_ > 0 &&
            (now_steady_ms() - last_sample_mono_ms_) < 3600000 &&
            std::abs(now_s - last_sample_sec_) > 86400) {
            now_s = last_sample_sec_;
        }
    }

    const std::vector<HistoryBucket>* src = &series_5m_;
    int64_t bucket_sec = 300;
    int64_t cutoff = (now_s / 300) * 300 - (11 * 300);
    bool month_day = false;

    if (r == "24h") {
        src = &series_1h_;
        bucket_sec = 3600;
        cutoff = (now_s / 3600) * 3600 - (23 * 3600);
    } else if (r == "7d") {
        src = &series_1d_;
        bucket_sec = 86400;
        cutoff = (now_s / 86400) * 86400 - (6 * 86400);
        month_day = true;
    } else if (r == "30d") {
        src = &series_1d_;
        bucket_sec = 86400;
        cutoff = (now_s / 86400) * 86400 - (29 * 86400);
        month_day = true;
    }

    uint64_t total_rx = 0;
    uint64_t total_tx = 0;
    std::unordered_map<std::string, BucketClient> agg_clients;
    std::unordered_map<std::string, BucketUplink> agg_uplinks;
    std::unordered_map<std::string, BucketTraffic> agg_domains;

    struct SeriesRow {
        int64_t ts{0};
        std::string label;
        uint64_t rx{0};
        uint64_t tx{0};
    };
    std::vector<SeriesRow> out_series;
    out_series.reserve(src->size());

    for (const auto& b : *src) {
        if (b.ts < cutoff) continue;
        total_rx += b.rx_bytes;
        total_tx += b.tx_bytes;
        out_series.push_back(SeriesRow{b.ts, format_bucket_label(b.ts, month_day), b.rx_bytes, b.tx_bytes});

        for (const auto& [ip, cs] : b.clients) {
            auto& ac = agg_clients[ip];
            if (!cs.name.empty() && cs.name != ip) ac.name = cs.name;
            else if (ac.name.empty()) ac.name = ip;
            ac.rx += cs.rx;
            ac.tx += cs.tx;
        }
        for (const auto& [dev, us] : b.uplinks) {
            auto& au = agg_uplinks[dev];
            if (!us.kind.empty()) au.kind = us.kind;
            au.rx += us.rx;
            au.tx += us.tx;
        }
        for (const auto& [dom, ds] : b.domains) {
            auto& ad = agg_domains[dom];
            ad.rx += ds.rx;
            ad.tx += ds.tx;
        }
    }

    struct ClientAgg { std::string ip, name; uint64_t rx, tx; };
    std::vector<ClientAgg> top_clients;
    top_clients.reserve(agg_clients.size());
    for (const auto& [ip, ac] : agg_clients) {
        top_clients.push_back(ClientAgg{ip, ac.name, ac.rx, ac.tx});
    }
    std::sort(top_clients.begin(), top_clients.end(), [](const auto& a, const auto& b) {
        return (a.rx + a.tx) > (b.rx + b.tx);
    });
    if (top_clients.size() > 15) top_clients.resize(15);

    struct UplinkAgg { std::string dev, kind; uint64_t rx, tx; };
    std::vector<UplinkAgg> top_uplinks;
    top_uplinks.reserve(agg_uplinks.size());
    for (const auto& [dev, au] : agg_uplinks) {
        top_uplinks.push_back(UplinkAgg{dev, au.kind, au.rx, au.tx});
    }
    std::sort(top_uplinks.begin(), top_uplinks.end(), [](const auto& a, const auto& b) {
        return (a.rx + a.tx) > (b.rx + b.tx);
    });
    if (top_uplinks.size() > 10) top_uplinks.resize(10);

    struct DomAgg { std::string domain; uint64_t rx, tx; };
    std::vector<DomAgg> top_domains;
    top_domains.reserve(agg_domains.size());
    for (const auto& [dom, ad] : agg_domains) {
        top_domains.push_back(DomAgg{dom, ad.rx, ad.tx});
    }
    std::sort(top_domains.begin(), top_domains.end(), [](const auto& a, const auto& b) {
        return (a.rx + a.tx) > (b.rx + b.tx);
    });
    if (top_domains.size() > 15) top_domains.resize(15);

    uint64_t storage_bytes = 0;
    struct stat st{};
    if (::stat(path_.c_str(), &st) == 0 && st.st_size > 0) {
        storage_bytes = static_cast<uint64_t>(st.st_size);
    }

    JsonWriter w(4096);
    w.begin_object();
    w.kv_bool("ok", true);
    w.kv_int("schema_version", 2);
    w.kv_string("storage", "daemon_bin_ring");
    w.kv_string("range", r);
    w.kv_int("bucket_sec", bucket_sec);
    w.kv_string("history_path", path_);
    w.kv_uint("storage_bytes", storage_bytes);
    w.kv_uint("total_rx_bytes", total_rx);
    w.kv_uint("total_tx_bytes", total_tx);

    w.key("totals");
    w.begin_object();
    w.kv_uint("rx_bytes", total_rx);
    w.kv_uint("tx_bytes", total_tx);
    w.kv_uint("total_bytes", total_rx + total_tx);
    w.end_object();

    w.key("series");
    w.begin_array();
    for (const auto& s : out_series) {
        w.begin_object();
        w.kv_int("ts", s.ts);
        w.kv_string("label", s.label);
        w.kv_uint("rx_bytes", s.rx);
        w.kv_uint("tx_bytes", s.tx);
        w.end_object();
    }
    w.end_array();

    w.key("top_clients");
    w.begin_array();
    for (const auto& c : top_clients) {
        w.begin_object();
        w.kv_string("ip", c.ip);
        w.kv_string("name", c.name);
        w.kv_uint("rx_bytes", c.rx);
        w.kv_uint("tx_bytes", c.tx);
        w.kv_uint("total_bytes", c.rx + c.tx);
        w.end_object();
    }
    w.end_array();

    w.key("top_uplinks");
    w.begin_array();
    for (const auto& u : top_uplinks) {
        w.begin_object();
        w.kv_string("dev", u.dev);
        w.kv_string("kind", u.kind);
        w.kv_uint("rx_bytes", u.rx);
        w.kv_uint("tx_bytes", u.tx);
        w.kv_uint("total_bytes", u.rx + u.tx);
        w.end_object();
    }
    w.end_array();

    w.key("top_domains");
    w.begin_array();
    for (const auto& d : top_domains) {
        w.begin_object();
        w.kv_string("domain", d.domain);
        w.kv_uint("rx_bytes", d.rx);
        w.kv_uint("tx_bytes", d.tx);
        w.kv_uint("bytes", d.rx + d.tx);
        w.end_object();
    }
    w.end_array();

    w.end_object();
    return w.take();
}

}  // namespace sm
