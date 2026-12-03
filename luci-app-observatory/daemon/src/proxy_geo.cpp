#include "proxy_geo.hpp"

#include "common.hpp"

#include <arpa/inet.h>
#include <sys/stat.h>

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <map>
#include <optional>
#include <regex>
#include <set>
#include <span>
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

std::optional<std::string> read_file(std::string_view path, std::vector<uint8_t>& out,
                                     int64_t* mtime_out = nullptr) {
    const std::string p(path);
    struct stat st{};
    if (p.empty() || ::stat(p.c_str(), &st) != 0) return "cannot open file";
    if (!S_ISREG(st.st_mode)) return "not a regular file";
    if (st.st_size < 0 || static_cast<uint64_t>(st.st_size) > kMaxGeoFileBytes)
        return "file exceeds maximum size";
    if (st.st_size == 0) return "file is empty";
    if (mtime_out) *mtime_out = static_cast<int64_t>(st.st_mtime);
    FILE* f = std::fopen(p.c_str(), "rb");
    if (!f) return "cannot open file";
    out.resize(static_cast<size_t>(st.st_size));
    const size_t n = std::fread(out.data(), 1, out.size(), f);
    std::fclose(f);
    if (n != out.size()) return "short read";
    return std::nullopt;
}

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

std::string inspect_geo_file(std::string_view path, GeoKind kind) {
    try {
        std::vector<uint8_t> data;
        int64_t mtime = 0;
        if (auto e = read_file(path, data, &mtime)) return err_json(*e);
        std::vector<Entry> entries;
        Want want;
        want.collect_attrs = true;
        const GeoKind k = parse_auto(Bytes(data), kind, path, want, entries);
        std::stable_sort(entries.begin(), entries.end(), [](const Entry& a, const Entry& b) {
            return lower(a.tag) < lower(b.tag);
        });
        std::string o = "{\"ok\":true,\"kind\":\"";
        o += kind_name(k);
        o += "\",\"file_size\":" + std::to_string(data.size());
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
        std::vector<uint8_t> data;
        if (auto e = read_file(path, data)) return err_json(*e);

        std::set<std::string> wanted;
        for (const auto& s : specs) wanted.insert(s.tag);
        Want want;
        want.tags = &wanted;
        std::vector<Entry> entries;
        const GeoKind k = parse_auto(Bytes(data), kind, path, want, entries);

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
    std::vector<uint8_t> data;
    if (auto e = read_file(path, data)) {
        err = *e;
        return GeoKind::Auto;
    }
    std::set<std::string> wanted;
    for (const auto& s : specs) wanted.insert(s.tag);
    Want want;
    want.tags = &wanted;
    return parse_auto(Bytes(data), kind, path, want, entries);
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

}  // namespace sm::proxy_geo
