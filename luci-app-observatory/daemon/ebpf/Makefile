CLANG ?= clang
ARCH ?= $(shell uname -m | sed 's/x86_64/x86/' | sed 's/aarch64/arm64/')
BPF_CFLAGS := -O2 -g -target bpf -D__TARGET_ARCH_$(ARCH) -Wall -Wextra

all: sm_tc_acct.bpf.o

sm_tc_acct.bpf.o: sm_tc_acct.bpf.c
	$(CLANG) $(BPF_CFLAGS) -c $< -o $@

clean:
	rm -f sm_tc_acct.bpf.o

.PHONY: all clean
