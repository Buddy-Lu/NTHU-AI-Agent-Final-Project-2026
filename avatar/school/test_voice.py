import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest

from voice import MODEL_ID, MODEL_REVISION, delivery_instruction, voice_manifest, move_packed


class SavedVoiceTests(unittest.TestCase):
    @unittest.skipUnless(os.environ.get('SHIORI_TEST_TORCH') == '1', 'Opt-in CPU tensor check requires the prepared Torch environment')
    def test_packed_transfer_preserves_shared_weights_and_buffers_without_a_gpu(self):
        import torch
        torch.set_num_threads(4)
        model = torch.nn.Module()
        model.a = torch.nn.Linear(4, 3, dtype=torch.float16)
        model.b = torch.nn.Linear(4, 3, dtype=torch.float16)
        model.b.weight = model.a.weight
        buffer = torch.arange(4, dtype=torch.int64)
        model.register_buffer('first', buffer)
        model.register_buffer('second', buffer)
        expected = {name:t.detach().clone() for name,t in model.state_dict().items()}
        self.assertFalse(torch.cuda.is_initialized())
        move_packed(model, 'cpu', torch)
        self.assertIs(model.a.weight, model.b.weight)
        self.assertIs(model.first, model.second)
        self.assertTrue(all(torch.equal(value, expected[name]) for name,value in model.state_dict().items()))
        self.assertFalse(torch.cuda.is_initialized())

    def test_project_voice_is_persistent_and_bound_to_reference(self):
        root = Path(__file__).resolve().parents[1] / 'voice'
        if not root.exists():
            self.skipTest('Project reference is not deployed with server-only checks')
        manifest = voice_manifest(root/'shiori.safetensors')
        self.assertEqual(manifest['reference_sha256'], hashlib.sha256((root/'shiori_ref.ogg').read_bytes()).hexdigest())
        self.assertEqual(manifest['extraction_device'], 'cpu')

    def test_corrupted_or_incompatible_voice_fails_before_model_loading(self):
        with tempfile.TemporaryDirectory() as directory:
            tensor = Path(directory)/'speaker.safetensors'
            tensor.write_bytes(b'original')
            manifest = dict(schema=1, voice='shiori', dimensions=2048, dtype='float32',
                tensor_key='ref_spk_embedding', custom_model=MODEL_ID, custom_revision=MODEL_REVISION,
                tensor_sha256=hashlib.sha256(tensor.read_bytes()).hexdigest())
            tensor.with_suffix('.json').write_text(json.dumps(manifest))
            self.assertEqual(voice_manifest(tensor)['dimensions'], 2048)
            tensor.write_bytes(b'corrupted')
            with self.assertRaisesRegex(ValueError, 'checksum'):
                voice_manifest(tensor)
            manifest['dimensions'] = 1024
            tensor.with_suffix('.json').write_text(json.dumps(manifest))
            with self.assertRaisesRegex(ValueError, 'incompatible'):
                voice_manifest(tensor)

    def test_empty_style_uses_neutral_delivery(self):
        self.assertEqual(delivery_instruction('  '), '')
        self.assertIn('angry and sharp', delivery_instruction(' angry\n and  sharp '))


if __name__ == '__main__':
    unittest.main()
