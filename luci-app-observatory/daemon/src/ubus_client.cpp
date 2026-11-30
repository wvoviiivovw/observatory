#include "ubus_client.hpp"
#include "common.hpp"

#include <algorithm>
#include <cctype>
#include <cstdlib>
#include <vector>

#ifdef SM_USE_LIBUBUS
extern "C" {
#include <libubox/blobmsg_json.h>
#include <libubus.h>
}
#endif

namespace sm {

namespace {

bool is_safe_ubus_ident(std::string_view sv) noexcept {
    if (sv.empty() || sv.size() > 128) return false;
    for (char c : sv) {
        unsigned char uc = static_cast<unsigned char>(c);
        if (!std::isalnum(uc) && c != '_' && c != '-' && c != '.') return false;
    }
    return true;
}

#ifdef SM_USE_LIBUBUS
void ubus_invoke_data_cb(struct ubus_request* req, int /*type*/, struct blob_attr* msg) {
    if (!req || !req->priv || !msg) return;
    auto* out = static_cast<std::string*>(req->priv);
    char* json_str = ::blobmsg_format_json(msg, true);
    if (json_str) {
        *out = json_str;
        std::free(json_str);
    }
}
#endif

}  // namespace

UbusCallResult UbusClient::call_detailed(std::string_view object,
                                         std::string_view method,
                                         std::string_view json_args,
                                         int timeout_ms) const {
    UbusCallResult out;
    if (!is_safe_ubus_ident(object) || !is_safe_ubus_ident(method)) {
        out.error = "invalid_ubus_identifier";
        return out;
    }
    if (timeout_ms < 100) timeout_ms = 100;

#ifdef SM_USE_LIBUBUS
    struct ubus_context* ctx = ::ubus_connect(nullptr);
    if (!ctx) {
        out.error = "ubus_connect_failed";
        return out;
    }

    std::string obj_s(object);
    std::string method_s(method);
    uint32_t obj_id = 0;
    int lrc = ::ubus_lookup_id(ctx, obj_s.c_str(), &obj_id);
    if (lrc != UBUS_STATUS_OK) {
        out.status_code = lrc;
        out.not_found = (lrc == UBUS_STATUS_NOT_FOUND || lrc == UBUS_STATUS_METHOD_NOT_FOUND);
        out.error = ::ubus_strerror(lrc);
        ::ubus_free(ctx);
        return out;
    }

    struct blob_buf b {};
    ::blob_buf_init(&b, 0);
    std::string_view trimmed_args = trim_sv(json_args);
    if (!trimmed_args.empty() && trimmed_args != "{}") {
        std::string args_s(trimmed_args);
        if (!::blobmsg_add_json_from_string(&b, args_s.c_str())) {
            ::blob_buf_free(&b);
            ::ubus_free(ctx);
            out.error = "invalid_json_args";
            return out;
        }
    }

    std::string body;
    int irc = ::ubus_invoke(ctx, obj_id, method_s.c_str(), b.head, ubus_invoke_data_cb, &body, timeout_ms);
    ::blob_buf_free(&b);
    ::ubus_free(ctx);

    out.status_code = irc;
    if (irc == UBUS_STATUS_OK) {
        out.ok = true;
        out.json_body = trim_sv(body).empty() ? std::string("{}") : std::move(body);
        return out;
    }
    out.timed_out = (irc == UBUS_STATUS_TIMEOUT);
    out.not_found = (irc == UBUS_STATUS_NOT_FOUND || irc == UBUS_STATUS_METHOD_NOT_FOUND);
    out.error = ::ubus_strerror(irc);
    return out;
#else
    int t_sec = std::max(1, (timeout_ms + 999) / 1000);
    std::vector<std::string> argv{
        "ubus", "-t", std::to_string(t_sec), "call", std::string(object), std::string(method)
    };
    std::string_view trimmed_args = trim_sv(json_args);
    if (!trimmed_args.empty() && trimmed_args != "{}") {
        argv.emplace_back(trimmed_args);
    }

    auto res = run_exec_capture(argv, timeout_ms + 500, 1024 * 1024);
    out.status_code = res.exit_code;
    out.timed_out = res.timed_out;
    out.not_found = !res.timed_out &&
        (res.exit_code == 3 || res.exit_code == 4 ||
         res.stdout_data.find("Method not found") != std::string::npos ||
         res.stdout_data.find("Not found") != std::string::npos ||
         res.stdout_data.find("unknown") != std::string::npos);

    if (res.exit_code == 0 && !res.timed_out) {
        out.ok = true;
        std::string_view trimmed = trim_sv(res.stdout_data);
        out.json_body = trimmed.empty() ? std::string("{}") : std::string(trimmed);
        return out;
    }
    out.json_body = std::move(res.stdout_data);
    out.error = res.timed_out ? "ubus_timeout" : "ubus_call_failed";
    return out;
#endif
}

std::optional<std::string> UbusClient::call(std::string_view object,
                                            std::string_view method,
                                            std::string_view json_args,
                                            int timeout_ms) const {
    auto res = call_detailed(object, method, json_args, timeout_ms);
    if (!res.ok) return std::nullopt;
    return res.json_body;
}

}  // namespace sm
