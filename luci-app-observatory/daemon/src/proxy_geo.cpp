#include "proxy_geo.hpp"

#include "common.hpp"

#include <arpa/inet.h>
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <map>
#include <optional>
#include <regex>
#include <set>
#include <span>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace sm::proxy_geo {
namespace {

using Bytes = std::span<const uint8_t>;

struct ParseError {
    std::string msg;
};

// ---- wire reader ----------------------------------------------------------

class Reader {
public:
    explicit Reader(Bytes d) : d_(d) {}
    bool eof() const { return pos_ >= d_.size(); }

    uint64_t varint() {
        uint64_t v = 0;
        for (int i = 0; i < 10; ++i) {
            if (pos_ >= d_.size()) throw ParseError{"truncated varint"};
            const uint8_t b = d_[pos_++];
            if (i == 9 && b > 1) throw ParseError{"varint overflow"};
            v |= static_cast<uint64_t>(b & 0x7f) << (7 * i);
            if (!(b & 0x80)) return v;
        }
        throw ParseError{"varint overflow"};
    }

    Bytes len_delimited() {
        const uint64_t n = varint();
        if (n > d_.size() - pos_) throw ParseError{"length-delimited field exceeds buffer"};
        Bytes r = d_.subspan(pos_, static_cast<size_t>(n));
        pos_ += static_cast<size_t>(n);
        return r;
    }

    void skip(uint32_t wire) {
        switch (wire) {
            case 0: (void)varint(); break;
            case 1: skip_fixed(8); break;
            case 2: (void)len_delimited(); break;
            case 5: skip_fixed(4); break;
            default: throw ParseError{"unsupported wire type " + std::to_string(wire)};
        }
    }

    // Reads a tag; returns field number, sets wire.
    uint32_t tag(uint32_t& wire) {
        const uint64_t t = varint();
        wire = static_cast<uint32_t>(t & 7);
        const uint64_t f = t >> 3;
        if (f == 0 || f > 0x1fffffffu) throw ParseError{"invalid field number"};
        if (wire == 3 || wire == 4 || wire > 5 || wire == 6)
            throw ParseError{"unsupported wire type " + std::to_string(wire)};
        return static_cast<uint32_t>(f);
    }

private:
    void skip_fixed(size_t n) {
        if (n > d_.size() - pos_) throw ParseError{"truncated fixed field"};
        pos_ += n;
    }
    Bytes d_;
    size_t pos_ = 0;
};

void expect_wire(uint32_t got, uint32_t want, const char* what) {
    if (got != want) throw ParseError{std::string("unexpected wire type for ") + what};
}

std::string to_str(Bytes b) {
    return std::string(reinterpret_cast<const char*>(b.data()), b.size());
}

std::string lower(std::string_view s) {
    std::string r(s);
    for (char& c : r)
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    return r;
}

// ---- model ----------------------------------------------------------------

struct DomainRec {
    uint32_t type = 0;
    std::string value;
    std::vector<std::string> attrs;  // lowercase keys
};

struct Entry {
    std::string tag;
    size_t count = 0;
    std::vector<DomainRec> domains;   // only when wanted
    std::vector<std::string> cidrs;   // only when wanted
    std::set<std::string> attr_set;   // unique lowercase attribute keys (geosite, when collected)
};

struct Want {
    const std::set<std::string>* tags = nullptr;  // lowercase; null = none retained
    bool collect_attrs = false;                   // gather per-tag attribute names (cheap)
    bool keep(const std::string& tag) const { return tags && tags->count(lower(tag)); }
};

// ---- geosite ----------------------------------------------------------------

void parse_attribute(Bytes b, std::vector<std::string>& attrs, int depth) {
    if (depth > kMaxGeoDepth) throw ParseError{"nesting too deep"};
    Reader r(b);
    std::string key;
    while (!r.eof()) {
        uint32_t w;
        const uint32_t f = r.tag(w);
        if (f == 1) {
            expect_wire(w, 2, "Attribute.key");
            key = to_str(r.len_delimited());
        } else {
            r.skip(w);
        }
    }
    if (!key.empty()) attrs.push_back(lower(key));
}

void parse_domain(Bytes b, DomainRec& d, bool keep, int depth) {
    if (depth > kMaxGeoDepth) throw ParseError{"nesting too deep"};
    Reader r(b);
    while (!r.eof()) {
        uint32_t w;
        const uint32_t f = r.tag(w);
        if (f == 1) {
            expect_wire(w, 0, "Domain.type");
            const uint64_t t = r.varint();
            if (t > 3) throw ParseError{"invalid domain type"};
            d.type = static_cast<uint32_t>(t);
        } else if (f == 2) {
            expect_wire(w, 2, "Domain.value");
            Bytes vb = r.len_delimited();
            if (keep) d.value = to_str(vb);
        } else if (f == 3) {
            expect_wire(w, 2, "Domain.attribute");
            Bytes ab = r.len_delimited();
            parse_attribute(ab, d.attrs, depth + 1);
        } else {
            r.skip(w);
        }
    }
}

void parse_geosite(Bytes b, Entry& e, bool keep, bool collect_attrs, int depth) {
    if (depth > kMaxGeoDepth) throw ParseError{"nesting too deep"};
    Reader r(b);
    while (!r.eof()) {
        uint32_t w;
        const uint32_t f = r.tag(w);
        if (f == 1) {
            expect_wire(w, 2, "GeoSite.country_code");
            e.tag = to_str(r.len_delimited());
        } else if (f == 2) {
            expect_wire(w, 2, "GeoSite.domain");
            Bytes db = r.len_delimited();
            DomainRec d;
            parse_domain(db, d, keep, depth + 1);
            ++e.count;
            if (collect_attrs)
                for (const auto& a : d.attrs) e.attr_set.insert(a);
            if (keep) e.domains.push_back(std::move(d));
        } else {
            r.skip(w);
        }
    }
}

// ---- geoip ------------------------------------------------------------------

std::string format_cidr(Bytes ip, uint64_t prefix) {
    char buf[INET6_ADDRSTRLEN] = {};
    if (ip.size() == 4) {
        if (prefix > 32) throw ParseError{"IPv4 prefix > 32"};
        if (!::inet_ntop(AF_INET, ip.data(), buf, sizeof(buf))) throw ParseError{"inet_ntop failed"};
    } else if (ip.size() == 16) {
        if (prefix > 128) throw ParseError{"IPv6 prefix > 128"};
        if (!::inet_ntop(AF_INET6, ip.data(), buf, sizeof(buf))) throw ParseError{"inet_ntop failed"};
    } else {
        throw ParseError{"invalid CIDR ip length " + std::to_string(ip.size())};
    }
    return std::string(buf) + "/" + std::to_string(prefix);
}

std::string parse_cidr(Bytes b, int depth) {
    if (depth > kMaxGeoDepth) throw ParseError{"nesting too deep"};
    Reader r(b);
    Bytes ip;
    uint64_t prefix = 0;
    bool have_ip = false;
    while (!r.eof()) {
        uint32_t w;
        const uint32_t f = r.tag(w);
        if (f == 1) {
            expect_wire(w, 2, "CIDR.ip");
            ip = r.len_delimited();
            have_ip = true;
        } else if (f == 2) {
            expect_wire(w, 0, "CIDR.prefix");
            prefix = r.varint();
        } else {
            r.skip(w);
        }
    }
    if (!have_ip) throw ParseError{"CIDR without ip"};
    return format_cidr(ip, prefix);
}

void parse_geoip(Bytes b, Entry& e, bool keep, int depth) {
    if (depth > kMaxGeoDepth) throw ParseError{"nesting too deep"};
    Reader r(b);
    while (!r.eof()) {
        uint32_t w;
        const uint32_t f = r.tag(w);
        if (f == 1) {
            expect_wire(w, 2, "GeoIP.country_code");
            e.tag = to_str(r.len_delimited());
        } else if (f == 2) {
            expect_wire(w, 2, "GeoIP.cidr");
            Bytes cb = r.len_delimited();
            std::string c = parse_cidr(cb, depth + 1);
            ++e.count;
            if (keep) e.cidrs.push_back(std::move(c));
        } else if (f == 3) {
            expect_wire(w, 0, "GeoIP.reverse_match");
            (void)r.varint();
        } else {
            r.skip(w);
        }
    }
}

// ---- top level --------------------------------------------------------------

std::vector<Entry> parse_list(Bytes data, GeoKind kind, const Want& want) {
    std::vector<Entry> out;
    Reader r(data);
    while (!r.eof()) {
        uint32_t w;
        const uint32_t f = r.tag(w);
        if (f == 1) {
            expect_wire(w, 2, "List.entry");
            Bytes eb = r.len_delimited();
            Entry e;
            // Retention decision needs the tag, which may come after domains;
            // pre-scan is avoided by retaining then discarding.
            const bool keep = want.tags != nullptr;
            if (kind == GeoKind::GeoSite) parse_geosite(eb, e, keep, want.collect_attrs, 1);
            else parse_geoip(eb, e, keep, 1);
            if (keep && !want.keep(e.tag)) {
                e.domains.clear();
                e.domains.shrink_to_fit();
                e.cidrs.clear();
                e.cidrs.shrink_to_fit();
            }
            out.push_back(std::move(e));
        } else {
            r.skip(w);
        }
    }
    return out;
}

const char* kind_name(GeoKind k) { return k == GeoKind::GeoSite ? "geosite" : "geoip"; }

std::string err_json(std::string_view msg) {
    return "{\"ok\":false,\"error\":" + json_escape_string(msg) + "}";
}

class MappedFile {
public:
    MappedFile() = default;
    MappedFile(const MappedFile&) = delete;
    MappedFile& operator=(const MappedFile&) = delete;
    ~MappedFile() { close(); }

    std::optional<std::string> open(std::string_view path, int64_t* mtime_out = nullptr) {
        close();
        const std::string p(path);
        if (p.empty()) return "cannot open file";
        const int fd = ::open(p.c_str(), O_RDONLY | O_CLOEXEC);
        if (fd < 0) return "cannot open file";
        struct stat st{};
        if (::fstat(fd, &st) != 0) {
            ::close(fd);
            return "cannot open file";
        }
        if (!S_ISREG(st.st_mode)) {
            ::close(fd);
            return "not a regular file";
        }
        if (st.st_size < 0 || static_cast<uint64_t>(st.st_size) > kMaxGeoFileBytes) {
            ::close(fd);
            return "file exceeds maximum size";
        }
        if (st.st_size == 0) {
            ::close(fd);
            return "file is empty";
        }
        if (mtime_out) *mtime_out = static_cast<int64_t>(st.st_mtime);
        const size_t sz = static_cast<size_t>(st.st_size);
        void* pmap = ::mmap(nullptr, sz, PROT_READ, MAP_PRIVATE, fd, 0);
        ::close(fd);
        if (pmap == MAP_FAILED) return "cannot map file";
        ::madvise(pmap, sz, MADV_SEQUENTIAL);
        data_ = static_cast<const uint8_t*>(pmap);
        size_ = sz;
        return std::nullopt;
    }

    void close() {
        if (data_) {
            ::munmap(const_cast<uint8_t*>(data_), size_);
            data_ = nullptr;
            size_ = 0;
        }
    }

    Bytes bytes() const { return Bytes(data_, size_); }
    size_t size() const { return size_; }

private:
    const uint8_t* data_ = nullptr;
    size_t size_ = 0;
};

GeoKind hint_from_name(std::string_view path) {
    const std::string l = lower(path);
    const size_t sl = l.rfind('/');
    const std::string base = sl == std::string::npos ? l : l.substr(sl + 1);
    if (base.find("geosite") != std::string::npos) return GeoKind::GeoSite;
    if (base.find("geoip") != std::string::npos) return GeoKind::GeoIP;
    return GeoKind::Auto;
}

// Parses with resolved kind. In Auto mode tries filename hint first, then the other.
GeoKind parse_auto(Bytes data, GeoKind kind, std::string_view path, const Want& want,
                   std::vector<Entry>& out) {
    if (kind != GeoKind::Auto) {
        out = parse_list(data, kind, want);
        return kind;
    }
    GeoKind first = hint_from_name(path);
    if (first == GeoKind::Auto) first = GeoKind::GeoSite;
    const GeoKind second = first == GeoKind::GeoSite ? GeoKind::GeoIP : GeoKind::GeoSite;
    std::string first_err;
    try {
        out = parse_list(data, first, want);
        bool ok = !out.empty();
        for (const auto& e : out) if (e.tag.empty()) ok = false;
        if (ok) return first;
        first_err = "no valid entries";
    } catch (const ParseError& e) {
        first_err = e.msg;
    }
    try {
        auto alt = parse_list(data, second, want);
        bool ok = !alt.empty();
        for (const auto& e : alt) if (e.tag.empty()) ok = false;
        if (ok) {
            out = std::move(alt);
            return second;
        }
    } catch (const ParseError&) {
    }
    throw ParseError{"cannot detect geo file kind (" + first_err + ")"};
}

}  // namespace

bool parse_geo_kind(std::string_view s, GeoKind& out) {
    const std::string l = lower(s);
    if (l == "auto") out = GeoKind::Auto;
    else if (l == "geosite") out = GeoKind::GeoSite;
    else if (l == "geoip") out = GeoKind::GeoIP;
    else return false;
    return true;
}

bool parse_search_mode(std::string_view s, SearchMode& out) {
    const std::string l = lower(s);
    if (l.empty() || l == "substring" || l == "contains") out = SearchMode::Substring;
    else if (l == "exact") out = SearchMode::Exact;
    else if (l == "regex") out = SearchMode::Regex;
    else if (l == "match") out = SearchMode::Match;
    else return false;
    return true;
}

std::string inspect_geo_file(std::string_view path, GeoKind kind) {
    try {
        MappedFile mf;
        int64_t mtime = 0;
        if (auto e = mf.open(path, &mtime)) return err_json(*e);
        std::vector<Entry> entries;
        Want want;
        want.collect_attrs = true;
        const GeoKind k = parse_auto(mf.bytes(), kind, path, want, entries);
        std::stable_sort(entries.begin(), entries.end(), [](const Entry& a, const Entry& b) {
            return lower(a.tag) < lower(b.tag);
        });
        std::string o = "{\"ok\":true,\"kind\":\"";
        o += kind_name(k);
        o += "\",\"file_size\":" + std::to_string(mf.size());
        o += ",\"mtime\":" + std::to_string(mtime);
        o += ",\"tag_count\":" + std::to_string(entries.size()) + ",\"tags\":[";
        bool first = true;
        for (const auto& e : entries) {
            if (!first) o += ',';
            first = false;
            o += "{\"tag\":" + json_escape_string(e.tag) + ",\"count\":" + std::to_string(e.count) + ",\"attrs\":[";
            bool af = true;
            for (const auto& a : e.attr_set) {  // std::set => sorted, unique
                if (!af) o += ',';
                af = false;
                o += json_escape_string(a);
            }
            o += "]}";
        }
        o += "]}";
        return o;
    } catch (const ParseError& e) {
        return err_json(e.msg);
    } catch (const std::exception& e) {
        return err_json(e.what());
    }
}

namespace {

struct Spec {
    std::string raw;   // as requested
    std::string tag;   // lowercase
    std::string attr;  // lowercase, may be empty
};

std::vector<Spec> split_specs(std::string_view csv) {
    std::vector<Spec> v;
    std::set<std::string> seen;
    size_t pos = 0;
    while (pos <= csv.size()) {
        size_t c = csv.find(',', pos);
        if (c == std::string_view::npos) c = csv.size();
        std::string_view tok = csv.substr(pos, c - pos);
        pos = c + 1;
        while (!tok.empty() && (tok.front() == ' ' || tok.front() == '\t')) tok.remove_prefix(1);
        while (!tok.empty() && (tok.back() == ' ' || tok.back() == '\t')) tok.remove_suffix(1);
        if (tok.empty()) continue;
        Spec s;
        s.raw = std::string(tok);
        const size_t at = tok.find('@');
        s.tag = lower(tok.substr(0, at));
        if (at != std::string_view::npos) s.attr = lower(tok.substr(at + 1));
        if (s.tag.empty()) continue;
        if (seen.insert(s.raw).second) v.push_back(std::move(s));
    }
    return v;
}

struct Dedup {
    std::vector<std::string> items;
    std::unordered_set<std::string> seen;
    void add(const std::string& s) {
        if (seen.insert(s).second) items.push_back(s);
    }
};

void emit_array(std::string& o, bool& first, const char* name, const Dedup& d) {
    if (d.items.empty()) return;
    if (!first) o += ',';
    first = false;
    o += "\"";
    o += name;
    o += "\":[";
    for (size_t i = 0; i < d.items.size(); ++i) {
        if (i) o += ',';
        o += json_escape_string(d.items[i]);
    }
    o += "]";
}

std::string str_array(const std::vector<std::string>& v) {
    std::string o = "[";
    for (size_t i = 0; i < v.size(); ++i) {
        if (i) o += ',';
        o += json_escape_string(v[i]);
    }
    return o + "]";
}

}  // namespace

std::string export_geo_to_singbox_json(std::string_view path, GeoKind kind,
                                       std::string_view tags_csv, std::string_view out_path) {
    try {
        const std::vector<Spec> specs = split_specs(tags_csv);
        if (specs.empty()) return err_json("no tags requested");
        if (out_path.empty()) return err_json("empty output path");
        MappedFile mf;
        if (auto e = mf.open(path)) return err_json(*e);

        std::set<std::string> wanted;
        for (const auto& s : specs) wanted.insert(s.tag);
        Want want;
        want.tags = &wanted;
        std::vector<Entry> entries;
        const GeoKind k = parse_auto(mf.bytes(), kind, path, want, entries);

        Dedup domain, suffix, keyword, regex, cidr;
        std::vector<std::string> exported, missing;
        for (const auto& s : specs) {
            bool found = false;
            for (const auto& e : entries) {
                if (lower(e.tag) != s.tag) continue;
                if (k == GeoKind::GeoIP) {
                    if (!s.attr.empty()) continue;
                    found = true;
                    for (const auto& c : e.cidrs) cidr.add(c);
                    continue;
                }
                for (const auto& d : e.domains) {
                    if (!s.attr.empty() &&
                        std::find(d.attrs.begin(), d.attrs.end(), s.attr) == d.attrs.end())
                        continue;
                    found = true;
                    switch (d.type) {
                        case 0: keyword.add(d.value); break;
                        case 1: regex.add(d.value); break;
                        case 2: suffix.add(d.value); break;
                        default: domain.add(d.value); break;
                    }
                }
                if (s.attr.empty()) found = true;
            }
            (found ? exported : missing).push_back(s.raw);
        }
        if (exported.empty()) return err_json("none of the requested tags were found");

        std::string rule;
        bool first = true;
        emit_array(rule, first, "domain", domain);
        emit_array(rule, first, "domain_suffix", suffix);
        emit_array(rule, first, "domain_keyword", keyword);
        emit_array(rule, first, "domain_regex", regex);
        emit_array(rule, first, "ip_cidr", cidr);
        std::string doc = "{\"version\":3,\"rules\":[";
        if (!rule.empty()) doc += "{" + rule + "}";
        doc += "]}\n";

        const std::string outp(out_path);
        const std::string tmp = outp + ".tmp";
        FILE* f = std::fopen(tmp.c_str(), "wb");
        if (!f) return err_json("cannot write output file");
        const bool wr = std::fwrite(doc.data(), 1, doc.size(), f) == doc.size();
        const bool cl = std::fclose(f) == 0;
        if (!wr || !cl) {
            ::remove(tmp.c_str());
            return err_json("write failed");
        }
        if (std::rename(tmp.c_str(), outp.c_str()) != 0) {
            ::remove(tmp.c_str());
            return err_json("rename failed");
        }

        std::string o = "{\"ok\":true,\"kind\":\"";
        o += kind_name(k);
        o += "\",\"exported_tags\":" + str_array(exported);
        o += ",\"missing_tags\":" + str_array(missing);
        o += ",\"counts\":{\"domain\":" + std::to_string(domain.items.size());
        o += ",\"domain_suffix\":" + std::to_string(suffix.items.size());
        o += ",\"domain_keyword\":" + std::to_string(keyword.items.size());
        o += ",\"domain_regex\":" + std::to_string(regex.items.size());
        o += ",\"ip_cidr\":" + std::to_string(cidr.items.size()) + "}";
        o += ",\"out_path\":" + json_escape_string(outp) + "}";
        return o;
    } catch (const ParseError& e) {
        return err_json(e.msg);
    } catch (const std::exception& e) {
        return err_json(e.what());
    }
}

namespace {

const char* domain_type_name(uint32_t t) {
    switch (t) {
        case 0: return "keyword";
        case 1: return "regex";
        case 2: return "domain";
        default: return "full";
    }
}

std::vector<std::string> sorted_unique(std::vector<std::string> v) {
    std::sort(v.begin(), v.end());
    v.erase(std::unique(v.begin(), v.end()), v.end());
    return v;
}

bool has_attr(const DomainRec& d, const std::string& attr) {
    return attr.empty() || std::find(d.attrs.begin(), d.attrs.end(), attr) != d.attrs.end();
}

// Loads the file and retains only entries whose (lowercase) tag is in `specs`.
GeoKind load_wanted(std::string_view path, GeoKind kind, const std::vector<Spec>& specs,
                    std::vector<Entry>& entries, std::string& err) {
    MappedFile mf;
    if (auto e = mf.open(path)) {
        err = *e;
        return GeoKind::Auto;
    }
    std::set<std::string> wanted;
    for (const auto& s : specs) wanted.insert(s.tag);
    Want want;
    want.tags = &wanted;
    return parse_auto(mf.bytes(), kind, path, want, entries);
}

// Parses "addr/prefix" into network bytes. Returns family (AF_INET/AF_INET6) or 0.
int parse_cidr_str(const std::string& c, uint8_t (&addr)[16], unsigned& prefix) {
    const size_t sl = c.find('/');
    const std::string ip = c.substr(0, sl);
    int fam = ip.find(':') != std::string::npos ? AF_INET6 : AF_INET;
    if (::inet_pton(fam, ip.c_str(), addr) != 1) return 0;
    const unsigned maxp = fam == AF_INET ? 32u : 128u;
    prefix = maxp;
    if (sl != std::string::npos) {
        const std::string ps = c.substr(sl + 1);
        if (ps.empty() || ps.size() > 3) return 0;
        unsigned v = 0;
        for (char ch : ps) {
            if (ch < '0' || ch > '9') return 0;
            v = v * 10u + static_cast<unsigned>(ch - '0');
        }
        if (v > maxp) return 0;
        prefix = v;
    }
    return fam;
}

bool prefix_equal(const uint8_t* a, const uint8_t* b, unsigned prefix) {
    const unsigned full = prefix / 8u;
    if (full && std::memcmp(a, b, full) != 0) return false;
    const unsigned rem = prefix % 8u;
    if (rem == 0) return true;
    const uint8_t mask = static_cast<uint8_t>(0xffu << (8u - rem));
    return (a[full] & mask) == (b[full] & mask);
}

// Parses an IP literal (optionally [bracketed]); IPv4-mapped IPv6 is folded to IPv4.
int parse_target_ip(std::string_view raw, uint8_t (&addr)[16]) {
    std::string t(raw);
    while (!t.empty() && (t.front() == ' ' || t.front() == '\t')) t.erase(t.begin());
    while (!t.empty() && (t.back() == ' ' || t.back() == '\t')) t.pop_back();
    if (t.size() >= 2 && t.front() == '[' && t.back() == ']') t = t.substr(1, t.size() - 2);
    if (t.empty() || t.size() > 64) return 0;
    if (::inet_pton(AF_INET, t.c_str(), addr) == 1) return AF_INET;
    if (::inet_pton(AF_INET6, t.c_str(), addr) == 1) {
        static const uint8_t kMapped[12] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff};
        if (std::memcmp(addr, kMapped, 12) == 0) {
            std::memmove(addr, addr + 12, 4);
            return AF_INET;
        }
        return AF_INET6;
    }
    return 0;
}

bool normalize_domain(std::string_view raw, std::string& out) {
    out = lower(raw);
    while (!out.empty() && (out.front() == ' ' || out.front() == '\t')) out.erase(out.begin());
    while (!out.empty() && (out.back() == ' ' || out.back() == '\t' || out.back() == '.')) out.pop_back();
    if (out.empty() || out.size() > 253) return false;
    for (char c : out) {
        const unsigned char uc = static_cast<unsigned char>(c);
        if (uc <= 0x20 || uc == 0x7f || c == '/' || c == '\\' || c == '"') return false;
    }
    return true;
}

bool domain_matches(const DomainRec& d, const std::string& t) {
    switch (d.type) {
        case 0: {  // Plain: substring
            const std::string v = lower(d.value);
            return !v.empty() && t.find(v) != std::string::npos;
        }
        case 1: {  // Regex
            if (d.value.empty() || d.value.size() > 4096) return false;
            try {
                const std::regex re(d.value, std::regex::ECMAScript);
                return std::regex_search(t, re);
            } catch (const std::exception&) {
                return false;
            }
        }
        case 2: {  // RootDomain: exact or dot-suffix
            std::string v = lower(d.value);
            while (!v.empty() && v.front() == '.') v.erase(v.begin());
            if (v.empty()) return false;
            if (t == v) return true;
            return t.size() > v.size() && t.compare(t.size() - v.size(), v.size(), v) == 0 &&
                   t[t.size() - v.size() - 1] == '.';
        }
        default:  // Full
            return t == lower(d.value);
    }
}

}  // namespace

std::string preview_geo_tag(std::string_view path, GeoKind kind, std::string_view tag_spec,
                            std::size_t limit) {
    try {
        if (tag_spec.find(',') != std::string_view::npos) return err_json("exactly one tag expected");
        const std::vector<Spec> specs = split_specs(tag_spec);
        if (specs.empty()) return err_json("no tag requested");
        const Spec& spec = specs.front();
        if (limit < 1) limit = 1;
        if (limit > kMaxGeoPreviewLimit) limit = kMaxGeoPreviewLimit;

        std::vector<Entry> entries;
        std::string err;
        const GeoKind k = load_wanted(path, kind, specs, entries, err);
        if (!err.empty()) return err_json(err);
        if (k == GeoKind::GeoIP && !spec.attr.empty())
            return err_json("attributes are only supported for geosite");

        bool found = false;
        std::size_t total = 0;
        std::string items;
        for (const auto& e : entries) {
            if (lower(e.tag) != spec.tag) continue;
            found = true;
            if (k == GeoKind::GeoIP) {
                for (const auto& c : e.cidrs) {
                    if (total < limit) {
                        if (total) items += ',';
                        items += "{\"type\":\"cidr\",\"value\":" + json_escape_string(c) + ",\"attrs\":[]}";
                    }
                    ++total;
                }
                continue;
            }
            for (const auto& d : e.domains) {
                if (!has_attr(d, spec.attr)) continue;
                if (total < limit) {
                    if (total) items += ',';
                    items += "{\"type\":\"";
                    items += domain_type_name(d.type);
                    items += "\",\"value\":" + json_escape_string(d.value);
                    items += ",\"attrs\":" + str_array(sorted_unique(d.attrs)) + "}";
                }
                ++total;
            }
        }
        if (!found) return err_json("tag not found");

        std::string o = "{\"ok\":true,\"kind\":\"";
        o += kind_name(k);
        o += "\",\"tag\":" + json_escape_string(spec.raw);
        o += ",\"total\":" + std::to_string(total);
        o += ",\"truncated\":";
        o += total > limit ? "true" : "false";
        o += ",\"limit\":" + std::to_string(limit);
        o += ",\"items\":[" + items + "]}";
        return o;
    } catch (const ParseError& e) {
        return err_json(e.msg);
    } catch (const std::exception& e) {
        return err_json(e.what());
    }
}

std::string match_geo_target(std::string_view path, GeoKind kind, std::string_view tags_csv,
                             std::string_view target) {
    try {
        const std::vector<Spec> specs = split_specs(tags_csv);
        if (specs.empty()) return err_json("no tags requested");
        if (target.empty()) return err_json("empty target");

        std::vector<Entry> entries;
        std::string err;
        const GeoKind k = load_wanted(path, kind, specs, entries, err);
        if (!err.empty()) return err_json(err);

        std::string norm;
        uint8_t taddr[16] = {};
        int tfam = 0;
        if (k == GeoKind::GeoIP) {
            tfam = parse_target_ip(target, taddr);
            if (!tfam) return err_json("invalid ip address");
        } else if (!normalize_domain(target, norm)) {
            return err_json("invalid domain");
        }

        bool matched = false;
        std::string matched_tag, matched_rule;
        std::vector<std::string> missing;
        for (const auto& s : specs) {
            bool present = false;
            for (const auto& e : entries) {
                if (matched) break;
                if (lower(e.tag) != s.tag) continue;
                if (k == GeoKind::GeoIP) {
                    if (!s.attr.empty()) continue;
                    present = true;
                    for (const auto& c : e.cidrs) {
                        uint8_t caddr[16] = {};
                        unsigned prefix = 0;
                        const int cfam = parse_cidr_str(c, caddr, prefix);
                        if (cfam != tfam) continue;
                        if (prefix_equal(caddr, taddr, prefix)) {
                            matched = true;
                            matched_tag = s.raw;
                            matched_rule = "cidr:" + c;
                            break;
                        }
                    }
                    continue;
                }
                for (const auto& d : e.domains) {
                    if (!has_attr(d, s.attr)) continue;
                    present = true;
                    if (domain_matches(d, norm)) {
                        matched = true;
                        matched_tag = s.raw;
                        matched_rule = std::string(domain_type_name(d.type)) + ":" + d.value;
                        break;
                    }
                }
                if (s.attr.empty()) present = true;
            }
            if (matched) break;
            if (!present) missing.push_back(s.raw);
        }

        std::string o = "{\"ok\":true,\"kind\":\"";
        o += kind_name(k);
        o += "\",\"target\":" + json_escape_string(k == GeoKind::GeoIP ? std::string(target) : norm);
        o += ",\"matched\":";
        o += matched ? "true" : "false";
        o += ",\"matched_tag\":" + json_escape_string(matched_tag);
        o += ",\"matched_rule\":" + json_escape_string(matched_rule);
        o += ",\"missing_tags\":" + str_array(missing) + "}";
        return o;
    } catch (const ParseError& e) {
        return err_json(e.msg);
    } catch (const std::exception& e) {
        return err_json(e.what());
    }
}

namespace {

inline char ascii_lc(char c) {
    return (c >= 'A' && c <= 'Z') ? static_cast<char>(c - 'A' + 'a') : c;
}

inline std::string_view to_sv(Bytes b) {
    return std::string_view(reinterpret_cast<const char*>(b.data()), b.size());
}

bool contains_icase(std::string_view hay, std::string_view needle_lc) {
    if (needle_lc.empty()) return true;
    if (needle_lc.size() > hay.size()) return false;
    const size_t n = needle_lc.size();
    const size_t last = hay.size() - n;
    const char first = needle_lc[0];
    for (size_t i = 0; i <= last; ++i) {
        if (ascii_lc(hay[i]) != first) continue;
        size_t j = 1;
        while (j < n && ascii_lc(hay[i + j]) == needle_lc[j]) ++j;
        if (j == n) return true;
    }
    return false;
}

bool contains_icase_raw(std::string_view hay_lc, std::string_view needle_raw) {
    if (needle_raw.empty()) return false;
    if (needle_raw.size() > hay_lc.size()) return false;
    const size_t n = needle_raw.size();
    const size_t last = hay_lc.size() - n;
    const char first = ascii_lc(needle_raw[0]);
    for (size_t i = 0; i <= last; ++i) {
        if (hay_lc[i] != first) continue;
        size_t j = 1;
        while (j < n && hay_lc[i + j] == ascii_lc(needle_raw[j])) ++j;
        if (j == n) return true;
    }
    return false;
}

bool equals_icase(std::string_view a, std::string_view b_lc) {
    if (a.size() != b_lc.size()) return false;
    for (size_t i = 0; i < a.size(); ++i) {
        if (ascii_lc(a[i]) != b_lc[i]) return false;
    }
    return true;
}

bool domain_matches_sv(uint32_t dtype, std::string_view val, const std::string& norm_target,
                       bool& used_regex) {
    switch (dtype) {
        case 0:  // Plain: substring
            return contains_icase_raw(norm_target, val);
        case 1: {  // Regex
            used_regex = true;
            if (val.empty() || val.size() > 4096) return false;
            try {
                const std::regex re(val.begin(), val.end(), std::regex::ECMAScript);
                return std::regex_search(norm_target, re);
            } catch (const std::exception&) {
                return false;
            }
        }
        case 2: {  // RootDomain: exact or dot-suffix
            while (!val.empty() && val.front() == '.') val.remove_prefix(1);
            if (val.empty() || val.size() > norm_target.size()) return false;
            const size_t off = norm_target.size() - val.size();
            if (off > 0 && norm_target[off - 1] != '.') return false;
            for (size_t i = 0; i < val.size(); ++i) {
                if (norm_target[off + i] != ascii_lc(val[i])) return false;
            }
            return true;
        }
        default:  // Full
            return equals_icase(val, norm_target);
    }
}

void parse_cidr_raw(Bytes b, Bytes& ip_out, uint64_t& prefix_out, int depth) {
    if (depth > kMaxGeoDepth) throw ParseError{"nesting too deep"};
    Reader r(b);
    ip_out = Bytes{};
    prefix_out = 0;
    bool have_ip = false;
    while (!r.eof()) {
        uint32_t w;
        const uint32_t f = r.tag(w);
        if (f == 1) {
            expect_wire(w, 2, "CIDR.ip");
            ip_out = r.len_delimited();
            have_ip = true;
        } else if (f == 2) {
            expect_wire(w, 0, "CIDR.prefix");
            prefix_out = r.varint();
        } else {
            r.skip(w);
        }
    }
    if (!have_ip) throw ParseError{"CIDR without ip"};
    if (ip_out.size() == 4) {
        if (prefix_out > 32) throw ParseError{"IPv4 prefix > 32"};
    } else if (ip_out.size() == 16) {
        if (prefix_out > 128) throw ParseError{"IPv6 prefix > 128"};
    } else {
        throw ParseError{"invalid CIDR ip length " + std::to_string(ip_out.size())};
    }
}

void parse_domain_light(Bytes b, uint32_t& type_out, Bytes& value_out, bool& has_attrs_out,
                        int depth) {
    if (depth > kMaxGeoDepth) throw ParseError{"nesting too deep"};
    Reader r(b);
    type_out = 0;
    value_out = Bytes{};
    has_attrs_out = false;
    while (!r.eof()) {
        uint32_t w;
        const uint32_t f = r.tag(w);
        if (f == 1) {
            expect_wire(w, 0, "Domain.type");
            const uint64_t t = r.varint();
            if (t > 3) throw ParseError{"invalid domain type"};
            type_out = static_cast<uint32_t>(t);
        } else if (f == 2) {
            expect_wire(w, 2, "Domain.value");
            value_out = r.len_delimited();
        } else if (f == 3) {
            expect_wire(w, 2, "Domain.attribute");
            (void)r.len_delimited();
            has_attrs_out = true;
        } else {
            r.skip(w);
        }
    }
}

std::vector<std::string> parse_domain_attrs(Bytes b, int depth) {
    if (depth > kMaxGeoDepth) throw ParseError{"nesting too deep"};
    Reader r(b);
    std::vector<std::string> attrs;
    while (!r.eof()) {
        uint32_t w;
        const uint32_t f = r.tag(w);
        if (f == 3) {
            expect_wire(w, 2, "Domain.attribute");
            parse_attribute(r.len_delimited(), attrs, depth + 1);
        } else {
            r.skip(w);
        }
    }
    return sorted_unique(std::move(attrs));
}

bool probe_geo_kind(Bytes data, GeoKind cand, std::string& err_out) {
    try {
        Reader r(data);
        size_t entries = 0;
        size_t validated_items = 0;
        while (!r.eof()) {
            uint32_t w;
            const uint32_t f = r.tag(w);
            if (f == 1) {
                expect_wire(w, 2, "List.entry");
                Bytes eb = r.len_delimited();
                Reader er(eb);
                bool has_tag = false;
                while (!er.eof()) {
                    uint32_t ew;
                    const uint32_t ef = er.tag(ew);
                    if (ef == 1) {
                        expect_wire(ew, 2, "Entry.country_code");
                        if (!er.len_delimited().empty()) has_tag = true;
                    } else if (ef == 2) {
                        expect_wire(ew, 2, "Entry.item");
                        Bytes ib = er.len_delimited();
                        if (cand == GeoKind::GeoSite) {
                            uint32_t dt = 0;
                            Bytes vb;
                            bool ha = false;
                            parse_domain_light(ib, dt, vb, ha, 2);
                        } else {
                            Bytes ipb;
                            uint64_t pref = 0;
                            parse_cidr_raw(ib, ipb, pref, 2);
                        }
                        ++validated_items;
                    } else if (cand == GeoKind::GeoIP && ef == 3) {
                        expect_wire(ew, 0, "GeoIP.reverse_match");
                        (void)er.varint();
                    } else {
                        er.skip(ew);
                    }
                }
                if (!has_tag) {
                    err_out = "entry without tag";
                    return false;
                }
                ++entries;
                if (validated_items > 0 && entries >= 1) return true;
                if (entries >= 32) return true;
            } else {
                r.skip(w);
            }
        }
        if (entries == 0) {
            err_out = "no valid entries";
            return false;
        }
        return true;
    } catch (const ParseError& e) {
        err_out = e.msg;
        return false;
    }
}

GeoKind detect_kind_fast(Bytes data, GeoKind kind, std::string_view path) {
    if (kind != GeoKind::Auto) return kind;
    GeoKind first = hint_from_name(path);
    if (first == GeoKind::Auto) first = GeoKind::GeoSite;
    const GeoKind second = (first == GeoKind::GeoSite) ? GeoKind::GeoIP : GeoKind::GeoSite;
    std::string err1, err2;
    if (probe_geo_kind(data, first, err1)) return first;
    if (probe_geo_kind(data, second, err2)) return second;
    throw ParseError{"cannot detect geo file kind (" + err1 + ")"};
}

std::string_view peek_entry_tag(Bytes eb) {
    Reader r(eb);
    while (!r.eof()) {
        uint32_t w;
        const uint32_t f = r.tag(w);
        if (f == 1) {
            expect_wire(w, 2, "Entry.country_code");
            return to_sv(r.len_delimited());
        }
        r.skip(w);
    }
    return {};
}

const char* search_mode_name(SearchMode m) {
    switch (m) {
        case SearchMode::Substring: return "substring";
        case SearchMode::Exact: return "exact";
        case SearchMode::Regex: return "regex";
        case SearchMode::Match: return "match";
    }
    return "substring";
}

}  // namespace

std::string search_geo_file(std::string_view path, GeoKind kind, std::string_view query,
                            SearchMode mode, bool case_sensitive, std::size_t limit,
                            std::size_t timeout_ms) {
    try {
        while (!query.empty() && (query.front() == ' ' || query.front() == '\t')) query.remove_prefix(1);
        while (!query.empty() && (query.back() == ' ' || query.back() == '\t')) query.remove_suffix(1);
        if (query.empty()) return err_json("empty query");
        if (query.size() > kMaxGeoSearchQueryBytes) return err_json("query too long");

        if (limit < 1) limit = 1;
        if (limit > kMaxGeoSearchLimit) limit = kMaxGeoSearchLimit;
        if (timeout_ms < 500) timeout_ms = 500;
        if (timeout_ms > 15000) timeout_ms = 15000;

        const auto t_start = std::chrono::steady_clock::now();
        const auto deadline = t_start + std::chrono::milliseconds(timeout_ms);

        MappedFile mf;
        if (auto e = mf.open(path)) return err_json(*e);

        const GeoKind k = detect_kind_fast(mf.bytes(), kind, path);

        std::string q_str(query);
        std::string q_lc = lower(query);
        std::optional<std::regex> re;
        std::string norm_domain;
        uint8_t q_ip_addr[16] = {};
        int q_ip_fam = 0;
        uint8_t q_cidr_addr[16] = {};
        unsigned q_cidr_prefix = 0;
        int q_cidr_fam = 0;

        if (mode == SearchMode::Regex) {
            try {
                auto flags = std::regex::ECMAScript;
                if (!case_sensitive) flags |= std::regex::icase;
                re.emplace(q_str, flags);
            } catch (const std::exception& e) {
                return err_json(std::string("invalid regex: ") + e.what());
            }
        } else if (mode == SearchMode::Match) {
            if (k == GeoKind::GeoIP) {
                q_ip_fam = parse_target_ip(query, q_ip_addr);
                if (!q_ip_fam) return err_json("invalid ip address");
            } else {
                if (!normalize_domain(query, norm_domain)) return err_json("invalid domain");
            }
        } else if (k == GeoKind::GeoIP) {
            if (mode == SearchMode::Substring) {
                q_ip_fam = parse_target_ip(query, q_ip_addr);
            } else if (mode == SearchMode::Exact && query.find('/') != std::string_view::npos) {
                q_cidr_fam = parse_cidr_str(q_str, q_cidr_addr, q_cidr_prefix);
            }
        }

        struct HitItem {
            std::string tag;
            const char* type;
            std::string value;
            std::vector<std::string> attrs;
        };
        struct TagHit {
            std::string tag;
            size_t count = 0;
            std::vector<std::string> samples;
        };
        constexpr std::size_t kMaxSamplesPerTag = 5;

        std::vector<HitItem> items;
        items.reserve(std::min<std::size_t>(limit, 256));
        std::unordered_map<std::string, TagHit> tag_hits;
        size_t total_matches = 0;
        size_t scanned_tags = 0;
        size_t scanned_items = 0;
        bool timed_out = false;
        uint64_t budget_ticks = 0;
        uint64_t next_check = 4096;

        auto check_timeout = [&](uint64_t cost) -> bool {
            budget_ticks += cost;
            if (budget_ticks >= next_check) {
                next_check = budget_ticks + 4096;
                if (std::chrono::steady_clock::now() >= deadline) {
                    timed_out = true;
                    return true;
                }
            }
            return false;
        };

        Reader top(mf.bytes());
        while (!top.eof() && !timed_out) {
            uint32_t w;
            const uint32_t f = top.tag(w);
            if (f != 1) {
                top.skip(w);
                continue;
            }
            expect_wire(w, 2, "List.entry");
            Bytes eb = top.len_delimited();
            ++scanned_tags;

            std::string_view tag_sv;
            bool tag_known = false;
            std::string tag_lc;
            size_t entry_hits = 0;
            std::vector<std::string> entry_samples;

            Reader er(eb);
            while (!er.eof() && !timed_out) {
                uint32_t ew;
                const uint32_t ef = er.tag(ew);
                if (ef == 1) {
                    expect_wire(ew, 2, "Entry.country_code");
                    tag_sv = to_sv(er.len_delimited());
                    tag_known = true;
                } else if (ef == 2) {
                    expect_wire(ew, 2, "Entry.item");
                    Bytes ib = er.len_delimited();
                    if (!tag_known) {
                        tag_sv = peek_entry_tag(eb);
                        tag_known = true;
                    }
                    ++scanned_items;

                    if (k == GeoKind::GeoSite) {
                        uint32_t dtype = 0;
                        Bytes vb;
                        bool has_attrs = false;
                        parse_domain_light(ib, dtype, vb, has_attrs, 2);
                        const std::string_view vsv = to_sv(vb);
                        bool hit = false;
                        bool used_regex = false;

                        switch (mode) {
                            case SearchMode::Substring:
                                hit = case_sensitive ? (vsv.find(q_str) != std::string_view::npos)
                                                     : contains_icase(vsv, q_lc);
                                break;
                            case SearchMode::Exact:
                                hit = case_sensitive ? (vsv == q_str) : equals_icase(vsv, q_lc);
                                break;
                            case SearchMode::Regex:
                                used_regex = true;
                                hit = std::regex_search(vsv.begin(), vsv.end(), *re);
                                break;
                            case SearchMode::Match:
                                hit = domain_matches_sv(dtype, vsv, norm_domain, used_regex);
                                break;
                        }

                        if (hit) {
                            ++total_matches;
                            ++entry_hits;
                            if (entry_samples.size() < kMaxSamplesPerTag) {
                                std::string sv(vsv);
                                if (std::find(entry_samples.begin(), entry_samples.end(), sv) ==
                                    entry_samples.end()) {
                                    entry_samples.push_back(std::move(sv));
                                }
                            }
                            if (items.size() < limit) {
                                HitItem hi;
                                hi.tag = std::string(tag_sv);
                                hi.type = domain_type_name(dtype);
                                hi.value = std::string(vsv);
                                if (has_attrs) hi.attrs = parse_domain_attrs(ib, 2);
                                items.push_back(std::move(hi));
                            }
                        }
                        if (check_timeout(used_regex ? 64u : 1u)) break;
                    } else {
                        Bytes ipb;
                        uint64_t prefix = 0;
                        parse_cidr_raw(ib, ipb, prefix, 2);
                        const int ip_fam = (ipb.size() == 4) ? AF_INET : AF_INET6;
                        bool hit = false;
                        bool used_regex = false;
                        std::string formatted;

                        switch (mode) {
                            case SearchMode::Match:
                                hit = (ip_fam == q_ip_fam) &&
                                      prefix_equal(ipb.data(), q_ip_addr, static_cast<unsigned>(prefix));
                                break;
                            case SearchMode::Substring:
                                if (q_ip_fam != 0) {
                                    hit = (ip_fam == q_ip_fam) &&
                                          prefix_equal(ipb.data(), q_ip_addr, static_cast<unsigned>(prefix));
                                } else {
                                    formatted = format_cidr(ipb, prefix);
                                    hit = case_sensitive
                                              ? (formatted.find(q_str) != std::string::npos)
                                              : contains_icase(formatted, q_lc);
                                }
                                break;
                            case SearchMode::Exact:
                                if (q_cidr_fam != 0) {
                                    hit = (ip_fam == q_cidr_fam) &&
                                          (prefix == q_cidr_prefix) &&
                                          prefix_equal(ipb.data(), q_cidr_addr, q_cidr_prefix);
                                } else {
                                    formatted = format_cidr(ipb, prefix);
                                    hit = case_sensitive ? (formatted == q_str)
                                                         : equals_icase(formatted, q_lc);
                                }
                                break;
                            case SearchMode::Regex:
                                used_regex = true;
                                formatted = format_cidr(ipb, prefix);
                                hit = std::regex_search(formatted, *re);
                                break;
                        }

                        if (hit) {
                            ++total_matches;
                            ++entry_hits;
                            if (formatted.empty() &&
                                (entry_samples.size() < kMaxSamplesPerTag || items.size() < limit)) {
                                formatted = format_cidr(ipb, prefix);
                            }
                            if (entry_samples.size() < kMaxSamplesPerTag && !formatted.empty()) {
                                if (std::find(entry_samples.begin(), entry_samples.end(), formatted) ==
                                    entry_samples.end()) {
                                    entry_samples.push_back(formatted);
                                }
                            }
                            if (items.size() < limit) {
                                HitItem hi;
                                hi.tag = std::string(tag_sv);
                                hi.type = "cidr";
                                hi.value = std::move(formatted);
                                items.push_back(std::move(hi));
                            }
                        }
                        if (check_timeout(used_regex ? 64u : 1u)) break;
                    }
                } else if (k == GeoKind::GeoIP && ef == 3) {
                    expect_wire(ew, 0, "GeoIP.reverse_match");
                    (void)er.varint();
                } else {
                    er.skip(ew);
                }
            }

            if (entry_hits > 0 && !tag_sv.empty()) {
                tag_lc = lower(tag_sv);
                auto it = tag_hits.find(tag_lc);
                if (it == tag_hits.end()) {
                    tag_hits.emplace(std::move(tag_lc),
                                     TagHit{std::string(tag_sv), entry_hits, std::move(entry_samples)});
                } else {
                    it->second.count += entry_hits;
                    for (auto& s : entry_samples) {
                        if (it->second.samples.size() >= kMaxSamplesPerTag) break;
                        if (std::find(it->second.samples.begin(), it->second.samples.end(), s) ==
                            it->second.samples.end()) {
                            it->second.samples.push_back(std::move(s));
                        }
                    }
                }
            }
        }

        std::vector<TagHit> sorted_tags;
        sorted_tags.reserve(tag_hits.size());
        for (auto& kv : tag_hits) sorted_tags.push_back(std::move(kv.second));
        std::sort(sorted_tags.begin(), sorted_tags.end(), [](const TagHit& a, const TagHit& b) {
            if (a.count != b.count) return a.count > b.count;
            return lower(a.tag) < lower(b.tag);
        });
        constexpr std::size_t kMaxTagsOut = 250;
        const size_t matched_tags_total = sorted_tags.size();
        if (sorted_tags.size() > kMaxTagsOut) sorted_tags.resize(kMaxTagsOut);

        const auto elapsed_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                                    std::chrono::steady_clock::now() - t_start)
                                    .count();

        std::string o = "{\"ok\":true,\"kind\":\"";
        o += kind_name(k);
        o += "\",\"query\":" + json_escape_string(q_str);
        o += ",\"mode\":\"";
        o += search_mode_name(mode);
        o += "\",\"case_sensitive\":";
        o += case_sensitive ? "true" : "false";
        o += ",\"limit\":" + std::to_string(limit);
        o += ",\"total_matches\":" + std::to_string(total_matches);
        o += ",\"matched_tags\":" + std::to_string(matched_tags_total);
        o += ",\"scanned_tags\":" + std::to_string(scanned_tags);
        o += ",\"scanned_items\":" + std::to_string(scanned_items);
        o += ",\"truncated\":";
        o += (total_matches > items.size()) ? "true" : "false";
        o += ",\"timed_out\":";
        o += timed_out ? "true" : "false";
        o += ",\"elapsed_ms\":" + std::to_string(elapsed_ms);
        o += ",\"tags\":[";
        for (size_t i = 0; i < sorted_tags.size(); ++i) {
            if (i) o += ',';
            o += "{\"tag\":" + json_escape_string(sorted_tags[i].tag) +
                 ",\"count\":" + std::to_string(sorted_tags[i].count) +
                 ",\"samples\":" + str_array(sorted_tags[i].samples) + "}";
        }
        o += "],\"items\":[";
        for (size_t i = 0; i < items.size(); ++i) {
            if (i) o += ',';
            o += "{\"tag\":" + json_escape_string(items[i].tag);
            o += ",\"type\":\"";
            o += items[i].type;
            o += "\",\"value\":" + json_escape_string(items[i].value);
            o += ",\"attrs\":" + str_array(items[i].attrs) + "}";
        }
        o += "]}";
        return o;
    } catch (const ParseError& e) {
        return err_json(e.msg);
    } catch (const std::exception& e) {
        return err_json(e.what());
    }
}

}  // namespace sm::proxy_geo
