#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

ARGS=()
while [ $# -gt 0 ]; do
	case "$1" in
		--purge-legacy)
			# Always purged cleanly by install_to_router.sh --uninstall
			;;
		*)
			ARGS+=("$1")
			;;
	esac
	shift
done

exec "${SCRIPT_DIR}/install_to_router.sh" --uninstall "${ARGS[@]}"
