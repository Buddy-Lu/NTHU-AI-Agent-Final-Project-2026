#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
export LD_LIBRARY_PATH="/opt/rocm/lib:/opt/rocm/lib64:${LD_LIBRARY_PATH:-}"
# This host's SDMA copies stall; use HIP's compute-copy path in this process.
export HSA_ENABLE_SDMA="${HSA_ENABLE_SDMA:-0}"
# Avoid per-length exhaustive convolution search in the audio decoder on RDNA4.
export MIOPEN_FIND_MODE="${MIOPEN_FIND_MODE:-FAST}"
default_python="$PWD/env/bin/python"
[[ -x "$default_python" ]] || default_python="$HOME/shiori-tts-20261130/env/bin/python"
QWEN_PYTHON="${QWEN_PYTHON:-$default_python}"
export PATH="$(dirname -- "$QWEN_PYTHON"):$PATH"
if [[ -z "${QWEN_GPU_UUID:-}" ]]; then
    QWEN_GPU_UUID="$("$QWEN_PYTHON" ./policy.py)"
fi
export QWEN_GPU_UUID
# ROCr/HIP settings must exist before the Python interpreter/runtime starts.
export ROCR_VISIBLE_DEVICES="$QWEN_GPU_UUID"
unset HIP_VISIBLE_DEVICES CUDA_VISIBLE_DEVICES GPU_DEVICE_ORDINAL
exec "$QWEN_PYTHON" ./serve.py --gpu-uuid "$QWEN_GPU_UUID" "$@"
