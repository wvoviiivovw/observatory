#pragma once

#include <optional>
#include <string>
#include <string_view>

namespace sm {

struct UbusCallResult {
    bool ok{false};
    bool timed_out{false};
    bool not_found{false};
    int status_code{-1};
    std::string json_body;
    std::string error;
};

/// C++20 ubus IPC client.
/// Uses native libubus + libubox when compiled with -DSM_USE_LIBUBUS (OpenWrt SDK),
/// or delegates to run_exec_capture("ubus", ...) when compiled standalone.
class UbusClient {
public:
    UbusClient() = default;

    static constexpr const char* backend_name() noexcept {
#ifdef SM_USE_LIBUBUS
        return "libubus";
#else
        return "cli";
#endif
    }

    UbusCallResult call_detailed(std::string_view object,
                                 std::string_view method,
                                 std::string_view json_args = "{}",
                                 int timeout_ms = 2500) const;

    std::optional<std::string> call(std::string_view object,
                                    std::string_view method,
                                    std::string_view json_args = "{}",
                                    int timeout_ms = 2500) const;
};

}  // namespace sm
