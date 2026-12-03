#include "cgi_bridge.hpp"
#include "collector.hpp"
#include "http_ws.hpp"
#include "proxy_geo.hpp"

#include <atomic>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <string>
#include <string_view>
#include <thread>
#include <unistd.h>

namespace {

volatile sig_atomic_t g_stop_requested = 0;
int g_sig_wake_fd = -1;

void signal_handler(int /*sig*/) {
    g_stop_requested = 1;
    int fd = g_sig_wake_fd;
    if (fd >= 0) {
        char b = 's';
        ssize_t r = ::write(fd, &b, 1);
        (void)r;
    }
}

void write_pidfile(const std::string& path) {
    if (path.empty()) return;
    FILE* f = std::fopen(path.c_str(), "w");
    if (f) {
        std::fprintf(f, "%d\n", static_cast<int>(::getpid()));
        std::fclose(f);
    }
}

void print_usage(const char* prog) {
    std::fprintf(stderr,
                 "Usage: %s [options]\n"
                 "  --bind <ip>       Bind IP (default 0.0.0.0)\n"
                 "  --port <port>     Listen port (default 9095)\n"
                 "  --www <dir>       Static SPA root (default /www/observatory)\n"
                 "  --pidfile <path>  Write PID file\n"
                 "  --poll-ms <ms>    Fast collector interval ms (250..10000)\n"
                 "  --no-auth         Disable OpenWrt session auth check\n"
                 "  --geo-inspect <file.dat>                     Print tags of geoip/geosite .dat as JSON\n"
                 "  --geo-export <file.dat> <tags_csv> <out.json> Export tags as sing-box rule-set v3\n"
                 "  --geo-preview <file.dat> <tag[@attr]> [limit] List items of one tag (limit 1..1000, default 200)\n"
                 "  --geo-match <file.dat> <tags_csv> <target>    Test a domain/IP against tags\n"
                 "  --geo-kind auto|geosite|geoip                 Kind hint for --geo-* (default auto)\n"
                 "  --help            Show this help\n",
                 prog);
}

}  // namespace

int main(int argc, char** argv) {
    const char* cur_p = ::getenv("PATH");
    if (!cur_p || std::strlen(cur_p) == 0) {
        ::setenv("PATH", "/usr/sbin:/usr/bin:/sbin:/bin", 1);
    } else {
        std::string p = cur_p;
        if (p.find("/bin") == std::string::npos) {
            p += ":/usr/sbin:/usr/bin:/sbin:/bin";
            ::setenv("PATH", p.c_str(), 1);
        }
    }

    bool is_cgi = (std::getenv("GATEWAY_INTERFACE") != nullptr);
    if (!is_cgi && argc > 0 && argv[0]) {
        std::string_view av0(argv[0]);
        size_t sl = av0.rfind('/');
        std::string_view base = (sl == std::string_view::npos) ? av0 : av0.substr(sl + 1);
        if (base == "observatory_api") {
            is_cgi = true;
        }
    }
    if (is_cgi) {
        return sm::run_cgi_bridge();
    }
    {
        std::string geo_inspect, geo_file, geo_tags, geo_out, geo_kind_s = "auto";
        std::string geo_target;
        std::size_t geo_limit = 200;
        bool do_inspect = false, do_export = false, do_preview = false, do_match = false;
        bool bad_limit = false;
        for (int i = 1; i < argc; ++i) {
            std::string_view a(argv[i]);
            if (a == "--geo-inspect" && i + 1 < argc) {
                geo_inspect = argv[++i];
                do_inspect = true;
            } else if (a == "--geo-export" && i + 3 < argc) {
                geo_file = argv[++i];
                geo_tags = argv[++i];
                geo_out = argv[++i];
                do_export = true;
            } else if (a == "--geo-preview" && i + 2 < argc) {
                geo_file = argv[++i];
                geo_tags = argv[++i];
                do_preview = true;
                if (i + 1 < argc && argv[i + 1][0] != '-') {
                    char* end = nullptr;
                    const char* ls = argv[++i];
                    errno = 0;
                    const unsigned long long v = std::strtoull(ls, &end, 10);
                    if (errno != 0 || !end || *end != '\0' || end == ls) bad_limit = true;
                    else geo_limit = v > 1000ull ? 1000u : static_cast<std::size_t>(v);
                }
            } else if (a == "--geo-match" && i + 3 < argc) {
                geo_file = argv[++i];
                geo_tags = argv[++i];
                geo_target = argv[++i];
                do_match = true;
            } else if (a == "--geo-kind" && i + 1 < argc) {
                geo_kind_s = argv[++i];
            }
        }
        if (do_inspect || do_export || do_preview || do_match) {
            sm::proxy_geo::GeoKind gk = sm::proxy_geo::GeoKind::Auto;
            std::string res;
            if (!sm::proxy_geo::parse_geo_kind(geo_kind_s, gk)) {
                res = "{\"ok\":false,\"error\":\"invalid --geo-kind\"}";
            } else if (do_preview && bad_limit) {
                res = "{\"ok\":false,\"error\":\"invalid limit\"}";
            } else if (do_preview) {
                res = sm::proxy_geo::preview_geo_tag(geo_file, gk, geo_tags, geo_limit);
            } else if (do_match) {
                res = sm::proxy_geo::match_geo_target(geo_file, gk, geo_tags, geo_target);
            } else if (do_inspect) {
                res = sm::proxy_geo::inspect_geo_file(geo_inspect, gk);
            } else {
                res = sm::proxy_geo::export_geo_to_singbox_json(geo_file, gk, geo_tags, geo_out);
            }
            std::printf("%s\n", res.c_str());
            return res.rfind("{\"ok\":true", 0) == 0 ? 0 : 1;
        }
    }
    std::string bind_ip = "0.0.0.0";
    uint16_t port = 9095;
    std::string www_root = "/www/observatory";
    std::string pidfile;
    int cli_poll_ms = 0;
    bool no_auth = false;

    for (int i = 1; i < argc; ++i) {
        std::string arg = argv[i];
        if (arg == "--bind" && i + 1 < argc) {
            bind_ip = argv[++i];
        } else if (arg == "--port" && i + 1 < argc) {
            long p = std::strtol(argv[++i], nullptr, 10);
            if (p <= 0 || p > 65535) {
                std::fprintf(stderr, "Invalid port\n");
                return 2;
            }
            port = static_cast<uint16_t>(p);
        } else if (arg == "--www" && i + 1 < argc) {
            www_root = argv[++i];
        } else if (arg == "--pidfile" && i + 1 < argc) {
            pidfile = argv[++i];
        } else if (arg == "--poll-ms" && i + 1 < argc) {
            cli_poll_ms = static_cast<int>(std::strtol(argv[++i], nullptr, 10));
        } else if (arg == "--no-auth") {
            no_auth = true;
        } else if (arg == "--help" || arg == "-h") {
            print_usage(argv[0]);
            return 0;
        } else {
            std::fprintf(stderr, "Unknown option: %s\n", arg.c_str());
            print_usage(argv[0]);
            return 2;
        }
    }

    int sig_pipe[2] = {-1, -1};
    if (::pipe2(sig_pipe, O_CLOEXEC | O_NONBLOCK) == 0) {
        g_sig_wake_fd = sig_pipe[1];
    }

    std::signal(SIGPIPE, SIG_IGN);
    struct sigaction sa{};
    sa.sa_handler = signal_handler;
    sigemptyset(&sa.sa_mask);
    ::sigaction(SIGINT, &sa, nullptr);
    ::sigaction(SIGTERM, &sa, nullptr);

    sm::HttpWsServer server(bind_ip, port, www_root);
    if (!server.start()) {
        std::fprintf(stderr, "observatory_d: failed to bind %s:%u\n", bind_ip.c_str(), port);
        g_sig_wake_fd = -1;
        if (sig_pipe[0] >= 0) ::close(sig_pipe[0]);
        if (sig_pipe[1] >= 0) ::close(sig_pipe[1]);
        return 1;
    }

    sm::CollectorEngine engine(server);
    if (cli_poll_ms > 0) engine.set_poll_ms(cli_poll_ms);
    if (no_auth) engine.set_require_auth(false);
    engine.start();

    std::jthread sig_watcher;
    if (sig_pipe[0] >= 0) {
        sig_watcher = std::jthread([&](std::stop_token st) {
            while (!st.stop_requested()) {
                struct pollfd pfd{sig_pipe[0], POLLIN, 0};
                int pr = ::poll(&pfd, 1, 250);
                if (pr < 0) {
                    if (errno == EINTR) continue;
                    break;
                }
                if (pr > 0 && (pfd.revents & POLLIN)) {
                    char buf[32];
                    bool saw_sig = false;
                    bool saw_quit = false;
                    while (true) {
                        ssize_t n = ::read(sig_pipe[0], buf, sizeof(buf));
                        if (n > 0) {
                            for (ssize_t i = 0; i < n; ++i) {
                                if (buf[i] == 's') saw_sig = true;
                                else if (buf[i] == 'q') saw_quit = true;
                            }
                        } else {
                            break;
                        }
                    }
                    if (saw_sig) server.stop();
                    if (saw_sig || saw_quit) break;
                }
                if (g_stop_requested) {
                    server.stop();
                    break;
                }
            }
        });
    }

    write_pidfile(pidfile);
    std::fprintf(stderr, "observatory_d listening on %s:%u (www=%s)\n",
                 bind_ip.c_str(), server.bound_port(), www_root.c_str());

    if (!g_stop_requested) {
        server.run_loop();
    }

    server.stop();
    if (sig_pipe[1] >= 0) {
        char q = 'q';
        ssize_t r = ::write(sig_pipe[1], &q, 1);
        (void)r;
    }
    if (sig_watcher.joinable()) {
        sig_watcher.request_stop();
        sig_watcher.join();
    }
    g_sig_wake_fd = -1;
    if (sig_pipe[0] >= 0) ::close(sig_pipe[0]);
    if (sig_pipe[1] >= 0) ::close(sig_pipe[1]);

    engine.stop();
    if (!pidfile.empty()) ::unlink(pidfile.c_str());
    return 0;
}
