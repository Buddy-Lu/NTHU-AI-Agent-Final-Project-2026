import json
import pathlib
import tempfile
import unittest
from policy import gpu_preflight, lease_deadline, open_lease, select_idle_gpu, should_exit


class PolicyTests(unittest.TestCase):
    def test_lease_cannot_exceed_three_days(self):
        self.assertEqual(lease_deadline(100, 72), 259300)
        for hours in [0, -1, 72.01]:
            with self.assertRaises(ValueError):
                lease_deadline(100, hours)

    def test_expiry_applies_even_during_synthesis(self):
        self.assertIsNotNone(should_exit(200, 200, 199, True))

    def test_idle_exit_waits_for_current_request(self):
        self.assertIsNone(should_exit(1000, 2000, 0, True))
        self.assertIsNotNone(should_exit(1000, 2000, 0, False))
        self.assertIsNone(should_exit(100, 2000, 0, False))

    def test_restart_does_not_extend_existing_lease(self):
        with tempfile.TemporaryDirectory() as folder:
            path = pathlib.Path(folder) / "lease.json"
            original = open_lease(path, 1, now=100)
            self.assertEqual(open_lease(path, 72, now=200), original)
            with self.assertRaises(RuntimeError):
                open_lease(path, 72, now=original)

    def test_refuses_occupied_or_inaccessible_gpu(self):
        with tempfile.TemporaryDirectory() as folder:
            root = pathlib.Path(folder)
            device = root / "card4/device"
            (device / "drm/renderD131").mkdir(parents=True)
            for name, value in {"unique_id": "0123456789abcdef", "mem_info_vram_used": "60000000", "gpu_busy_percent": "0"}.items():
                (device / name).write_text(value)
            clean = gpu_preflight("GPU-0123456789abcdef", sys_root=folder, access=lambda *_: True)
            self.assertTrue(clean["allowed"])
            denied = gpu_preflight("GPU-0123456789abcdef", sys_root=folder, access=lambda *_: False)
            self.assertFalse(denied["allowed"])
            (device / "mem_info_vram_used").write_text(str(28 * 1024**3))
            busy = gpu_preflight("GPU-0123456789abcdef", sys_root=folder, access=lambda *_: True)
            self.assertFalse(busy["allowed"])
            with self.assertRaises(ValueError):
                gpu_preflight("0,1", sys_root=folder)

    def test_shortened_lease_stays_shortened_after_restart(self):
        with tempfile.TemporaryDirectory() as folder:
            path = pathlib.Path(folder) / "lease.json"
            open_lease(path, 72, now=100)
            short = open_lease(path, 3, now=200)
            self.assertEqual(open_lease(path, 72, now=300), short)

    def test_selector_chooses_one_idle_gpu_and_refuses_when_all_busy(self):
        with tempfile.TemporaryDirectory() as folder:
            root = pathlib.Path(folder)
            for index, busy in [(0, 40), (1, 0)]:
                device = root / f"card{index}/device"
                (device / f"drm/renderD{128+index}").mkdir(parents=True)
                for name, value in {"unique_id": f"0123456789abcde{index}", "mem_info_vram_used": "60000000", "gpu_busy_percent": str(busy)}.items():
                    (device / name).write_text(value)
            self.assertEqual(select_idle_gpu(folder, access=lambda *_: True), "GPU-0123456789abcde1")
            (root / "card1/device/gpu_busy_percent").write_text("40")
            with self.assertRaises(RuntimeError):
                select_idle_gpu(folder, access=lambda *_: True)


if __name__ == "__main__":
    unittest.main()
