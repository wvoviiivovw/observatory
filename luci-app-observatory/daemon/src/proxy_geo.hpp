#pragma once
// Zero-dependency protobuf wire decoder for v2ray geoip.dat / geosite.dat,
// with inspection and sing-box rule-set (version 3) JSON export.

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>

namespace sm::proxy_geo {

constexpr std::size_t kMaxGeoFileBytes = 192u * 1024u * 1024u;
constexpr int kMaxGeoDepth = 8;
constexpr std::size_t kMaxGeoPreviewLimit = 1000;
constexpr std::size_t kMaxGeoSearchLimit = 500;
constexpr std::size_t kMaxGeoSearchQueryBytes = 256;

enum class GeoKind { Auto, GeoSite, GeoIP };
enum class SearchMode { Substring, Exact, Regex, Match };

// Parses "auto" | "geosite" | "geoip" (case-insensitive). Returns false if unknown.
bool parse_geo_kind(std::string_view s, GeoKind& out);

// Parses "substring" | "exact" | "regex" | "match" (case-insensitive). Returns false if unknown.
bool parse_search_mode(std::string_view s, SearchMode& out);

// {"ok":true,"kind":..,"file_size":N,"mtime":unix_s,"tag_count":K,
//  "tags":[{"tag":..,"count":N,"attrs":["ads","cn"]},..]}   (attrs sorted/unique, [] for geoip)
// or {"ok":false,"error":".."}
std::string inspect_geo_file(std::string_view path, GeoKind kind = GeoKind::Auto);

// Exports requested tags (comma separated, geosite supports "tag@attr") to a
// sing-box rule-set source JSON file written atomically. Returns JSON summary.
std::string export_geo_to_singbox_json(std::string_view path, GeoKind kind,
                                       std::string_view tags_csv,
                                       std::string_view out_path);

// Lists the items of one tag ("tag" or, for geosite, "tag@attr"); limit is clamped to 1..1000.
// {"ok":true,"kind":..,"tag":..,"total":N,"truncated":bool,"limit":L,
//  "items":[{"type":"domain"|"full"|"keyword"|"regex"|"cidr","value":..,"attrs":[..]},..]}
std::string preview_geo_tag(std::string_view path, GeoKind kind, std::string_view tag_spec,
                            std::size_t limit = 200);

// Tests a domain (geosite) or IPv4/IPv6 address (geoip) against the comma separated tags
// (geosite supports "tag@attr"). First match in request order wins.
// {"ok":true,"kind":..,"target":..,"matched":bool,"matched_tag":..,"matched_rule":"domain:x",
//  "missing_tags":[..]}
std::string match_geo_target(std::string_view path, GeoKind kind, std::string_view tags_csv,
                             std::string_view target);

// Globally searches all tags in a .dat file using streaming mmap scan.
// - Substring: case-insensitive (or case-sensitive) substring match; for GeoIP, a valid IP literal
//              performs bitwise CIDR containment matching across all tags.
// - Exact: exact domain/CIDR match.
// - Regex: ECMAScript regex match against domain/CIDR string.
// - Match: real routing-semantics match (domain against geosite rules, IP against geoip CIDRs).
// {"ok":true,"kind":..,"query":..,"mode":..,"case_sensitive":bool,"limit":L,
//  "total_matches":N,"matched_tags":T,"scanned_tags":ST,"scanned_items":SI,
//  "truncated":bool,"timed_out":bool,"elapsed_ms":M,
//  "tags":[{"tag":..,"count":N},..],
//  "items":[{"tag":..,"type":..,"value":..,"attrs":[..]},..]}
std::string search_geo_file(std::string_view path, GeoKind kind, std::string_view query,
                            SearchMode mode = SearchMode::Substring,
                            bool case_sensitive = false, std::size_t limit = 200,
                            std::size_t timeout_ms = 6000);

}  // namespace sm::proxy_geo
