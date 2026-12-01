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

enum class GeoKind { Auto, GeoSite, GeoIP };

// Parses "auto" | "geosite" | "geoip" (case-insensitive). Returns false if unknown.
bool parse_geo_kind(std::string_view s, GeoKind& out);

// {"ok":true,"kind":..,"file_size":N,"tag_count":K,"tags":[{"tag":..,"count":N},..]}
// or {"ok":false,"error":".."}
std::string inspect_geo_file(std::string_view path, GeoKind kind = GeoKind::Auto);

// Exports requested tags (comma separated, geosite supports "tag@attr") to a
// sing-box rule-set source JSON file written atomically. Returns JSON summary.
std::string export_geo_to_singbox_json(std::string_view path, GeoKind kind,
                                       std::string_view tags_csv,
                                       std::string_view out_path);

}  // namespace sm::proxy_geo
