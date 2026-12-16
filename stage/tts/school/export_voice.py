"""One-time, CPU-only extraction of the fixed Shiori speaker embedding."""
import argparse
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path

BASE_REVISION = 'fd4b254389122332181a7c3db7f27e918eec64e3'
CUSTOM_REVISION = '0c0e3051f131929182e2c023b9537f8b1c68adfe'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base-model', type=Path, required=True)
    parser.add_argument('--reference', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    # Extraction never opens a GPU, including on a machine with several cards.
    os.environ.update(CUDA_VISIBLE_DEVICES='', ROCR_VISIBLE_DEVICES='',
                      HIP_VISIBLE_DEVICES='', TOKENIZERS_PARALLELISM='false')
    import librosa
    import numpy as np
    import soundfile as sf
    import torch
    from qwen_tts import Qwen3TTSModel
    from safetensors.torch import save_file

    torch.set_num_threads(4)
    model = Qwen3TTSModel.from_pretrained(str(args.base_model), device_map='cpu',
                                        dtype=torch.float32, attn_implementation='sdpa')
    if model.model.tts_model_type != 'base':
        raise ValueError('Extraction requires the 1.7B Base model')
    waveform, rate = sf.read(args.reference, dtype='float32')
    if waveform.ndim == 2:
        waveform = waveform.mean(axis=1)
    target_rate = model.model.speaker_encoder_sample_rate
    if rate != target_rate:
        waveform = librosa.resample(waveform, orig_sr=rate, target_sr=target_rate)
    # Same speaker encoder as create_voice_clone_prompt(x_vector_only_mode=True),
    # without computing the unused reference speech codes.
    with torch.inference_mode():
        vector = model.model.extract_speaker_embedding(audio=waveform.astype(np.float32), sr=target_rate)
    vector = vector.detach().float().cpu().reshape(-1).contiguous()
    if vector.numel() != 2048 or not torch.isfinite(vector).all() or vector.norm() <= 0:
        raise ValueError('Invalid speaker embedding')
    args.output.parent.mkdir(parents=True, exist_ok=True)
    save_file({'ref_spk_embedding': vector}, str(args.output))
    manifest = dict(schema=1, voice='shiori', dimensions=2048, dtype='float32',
        tensor_key='ref_spk_embedding', tensor_sha256=hashlib.sha256(args.output.read_bytes()).hexdigest(),
        reference_file=args.reference.name,
        reference_sha256=hashlib.sha256(args.reference.read_bytes()).hexdigest(),
        base_model='Qwen/Qwen3-TTS-12Hz-1.7B-Base', base_revision=BASE_REVISION,
        custom_model='Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice', custom_revision=CUSTOM_REVISION,
        qwen_tts=importlib.metadata.version('qwen-tts'), extraction_device='cpu',
        extraction_dtype='float32', sample_rate=target_rate)
    args.output.with_suffix('.json').write_text(json.dumps(manifest, indent=2)+'\n', encoding='utf-8')
    print(json.dumps(dict(ok=True, output=str(args.output), dimensions=vector.numel(),
                          gpu_used=False, tensor_sha256=manifest['tensor_sha256'])), flush=True)


if __name__ == '__main__':
    main()
