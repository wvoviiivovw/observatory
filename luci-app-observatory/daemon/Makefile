HOST_CXX ?= g++
CROSS_CXX ?= aarch64-linux-gnu-g++
CROSS_STRIP ?= aarch64-linux-gnu-strip
TARGET_CXX ?= $(CROSS_CXX)
TARGET_STRIP ?= $(CROSS_STRIP)
DYNAMIC ?= 0
USE_LIBUBUS ?= 0
NO_STRIP ?= 0

CXXFLAGS_COMMON := -std=c++20 -Wall -Wextra -Werror=return-type -pthread -Isrc
ifeq ($(USE_LIBUBUS),1)
CXXFLAGS_COMMON += -DSM_USE_LIBUBUS
LIBUBUS_LIBS := -lubus -lubox -lblobmsg_json
else
LIBUBUS_LIBS :=
endif

CXXFLAGS_HOST := $(CXXFLAGS_COMMON) -O2 -g -fno-omit-frame-pointer -fsanitize=address,undefined
CXXFLAGS_AARCH64 := $(CXXFLAGS_COMMON) -O2 -static -ffunction-sections -fdata-sections -Wl,--gc-sections

ifeq ($(DYNAMIC),1)
CXXFLAGS_TARGET := $(CXXFLAGS_COMMON) -O2 -ffunction-sections -fdata-sections $(TARGET_CXXFLAGS)
LDFLAGS_TARGET := -Wl,--gc-sections $(TARGET_LDFLAGS) $(LIBUBUS_LIBS)
else
CXXFLAGS_TARGET := $(CXXFLAGS_COMMON) -O2 -static -ffunction-sections -fdata-sections $(TARGET_CXXFLAGS)
LDFLAGS_TARGET := -static -Wl,--gc-sections $(TARGET_LDFLAGS) $(LIBUBUS_LIBS)
endif

SRCS := src/common.cpp src/ubus_client.cpp src/http_ws.cpp src/data_plane.cpp src/proc_net.cpp src/dns_log.cpp src/ctnetlink.cpp src/ebpf_reader.cpp src/history_store.cpp src/alerts.cpp src/conntrack.cpp src/proxy_api.cpp src/proxy_geo.cpp src/collector.cpp src/cgi_bridge.cpp
HDRS := $(wildcard src/*.hpp)
LIB_OBJS_HOST := $(SRCS:src/%.cpp=build/host/%.o)
LIB_OBJS_ARM := $(SRCS:src/%.cpp=build/aarch64/%.o)
LIB_OBJS_TARGET := $(SRCS:src/%.cpp=build/target/%.o)

TARGET_ARM := build/aarch64/observatory_d
TARGET_HOST := build/host/observatory_d
TARGET_SDK := build/target/observatory_d
TEST_BIN := build/host/test_daemon

.PHONY: all host aarch64 target test clean

all: test aarch64

host: $(TARGET_HOST)

aarch64: $(TARGET_ARM)

target: $(TARGET_SDK)

$(LIB_OBJS_HOST) build/host/main.o: $(HDRS)
$(LIB_OBJS_ARM) build/aarch64/main.o: $(HDRS)
$(LIB_OBJS_TARGET) build/target/main.o: $(HDRS)

build/host/%.o: src/%.cpp
	@mkdir -p $(dir $@)
	$(HOST_CXX) $(CXXFLAGS_HOST) -c $< -o $@

build/aarch64/%.o: src/%.cpp
	@mkdir -p $(dir $@)
	$(CROSS_CXX) $(CXXFLAGS_AARCH64) -c $< -o $@

build/target/%.o: src/%.cpp
	@mkdir -p $(dir $@)
	$(TARGET_CXX) $(CXXFLAGS_TARGET) -c $< -o $@

$(TARGET_HOST): $(LIB_OBJS_HOST) build/host/main.o
	$(HOST_CXX) $(CXXFLAGS_HOST) $^ -o $@ $(LIBUBUS_LIBS)

$(TEST_BIN): $(LIB_OBJS_HOST) tests/test_daemon.cpp
	@mkdir -p $(dir $@)
	$(HOST_CXX) $(CXXFLAGS_HOST) $^ -o $@ $(LIBUBUS_LIBS)

$(TARGET_ARM): $(LIB_OBJS_ARM) build/aarch64/main.o
	@mkdir -p $(dir $@)
	$(CROSS_CXX) $(CXXFLAGS_AARCH64) $^ -o $@ $(LIBUBUS_LIBS)
	$(CROSS_STRIP) --strip-unneeded $@

$(TARGET_SDK): $(LIB_OBJS_TARGET) build/target/main.o
	@mkdir -p $(dir $@)
	$(TARGET_CXX) $(CXXFLAGS_TARGET) $^ -o $@ $(LDFLAGS_TARGET)
	@if [ "$(NO_STRIP)" != "1" ]; then $(TARGET_STRIP) --strip-unneeded $@; fi

test: $(TEST_BIN)
	./$(TEST_BIN)

clean:
	rm -rf build
