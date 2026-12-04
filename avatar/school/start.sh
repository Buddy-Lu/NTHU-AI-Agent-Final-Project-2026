#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
export LD_LIBRARY_PATH="/opt/rocm/lib:/opt/rocm/lib64:${LD_LIBRARY_PATH:-}"
QWEN_PYTHON="${QWEN_PYTHON:-$HOME/.conda/envs/shiori-tts-20261130/bin/python}"
export PATH="$(dirname -- "$QWEN_PYTHON"):$PATH"
if [[ -z "${QWEN_GPU_UUID:-}" ]]; then
    QWEN_GPU_UUID="$("$QWEN_PYTHON" ./policy.py)"
fi
export QWEN_GPU_UUID
exec "$QWEN_PYTHON" ./serve.py --gpu-uuid "$QWEN_GPU_UUID" "$@"
