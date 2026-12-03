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

enum class GeoKind { Auto, GeoSite, GeoIP };

// Parses "auto" | "geosite" | "geoip" (case-insensitive). Returns false if unknown.
bool parse_geo_kind(std::string_view s, GeoKind& out);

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

}  // namespace sm::proxy_geo
