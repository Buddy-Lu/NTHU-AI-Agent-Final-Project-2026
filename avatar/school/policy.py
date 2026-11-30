"""Resource policy checks run before torch is imported or any GPU is opened."""
import json
import os
import pathlib
import re
import time

MAX_LEASE_SECONDS = 72 * 3600
MAX_IDLE_SECONDS = 10 * 60


def lease_deadline(started, hours):
    if not 0 < hours <= 72:
        raise ValueError("Lease duration must be greater than zero and at most 72 hours")
    return started + hours * 3600


def should_exit(now, deadline, last_finished, active):
    if now >= deadline:
        return "72-hour/session lease limit reached"
    if not active and now - last_finished >= MAX_IDLE_SECONDS:
        return "idle for 10 minutes"
    return None


def gpu_preflight(uuid, sys_root="/sys/class/drm", device_root="/dev", access=os.access):
    if not re.fullmatch(r"GPU-[0-9a-fA-F]{16}", uuid):
        raise ValueError("Specify exactly one AMD GPU UUID, e.g. GPU-0123456789abcdef")
    wanted = uuid[4:].lower()
    matches = []
    for card in pathlib.Path(sys_root).glob("card[0-9]*"):
        if not re.fullmatch(r"card\d+", card.name):
            continue
        device = card / "device"
        try:
            actual = (device / "unique_id").read_text().strip().lower().removeprefix("0x")
            if actual != wanted:
                continue
            renders = list((device / "drm").glob("renderD*"))
            if not renders:
                raise RuntimeError("No render device found for selected GPU")
            needed = [pathlib.Path(device_root) / "kfd", pathlib.Path(device_root) / "dri" / renders[0].name]
            denied = [str(p) for p in needed if not access(str(p), os.R_OK | os.W_OK)]
            used = int((device / "mem_info_vram_used").read_text())
            busy = int((device / "gpu_busy_percent").read_text())
            matches.append({"uuid": uuid, "card": card.name, "pci": device.resolve().name,
                            "render": str(needed[1]), "used_mib": round(used / 1024**2, 1),
                            "busy_percent": busy, "denied_devices": denied})
        except FileNotFoundError:
            continue
    if len(matches) != 1:
        raise RuntimeError("Selected GPU UUID does not uniquely identify one installed GPU")
    result = matches[0]
    reasons = []
    if result["denied_devices"]:
        reasons.append("GPU access denied; ask course staff to configure the account")
    if result["used_mib"] > 256 or result["busy_percent"] > 2:
        reasons.append("GPU appears occupied; select an idle GPU or ask course staff for a timeslot")
    result.update(allowed=not reasons, reasons=reasons)
    return result


def open_lease(path, hours, now=None):
    now = time.time() if now is None else now
    path = pathlib.Path(path)
    if path.exists():
        data = json.loads(path.read_text())
        # Restarts may shorten an existing lease, never extend it.
        deadline = min(data["deadline"], lease_deadline(data["started"], hours))
        if now >= deadline:
            raise RuntimeError("Lease expired. Check the course usage schedule before starting a fresh session; the lease is not reset automatically.")
        if deadline != data["deadline"]:
            data["deadline"] = deadline
            path.write_text(json.dumps(data, indent=2))
        return deadline
    deadline = lease_deadline(now, hours)
    path.write_text(json.dumps({"started": now, "deadline": deadline}, indent=2))
    path.chmod(0o600)
    return deadline


def select_idle_gpu(sys_root="/sys/class/drm", access=os.access):
    reports = []
    for card in pathlib.Path(sys_root).glob("card[0-9]*"):
        if not re.fullmatch(r"card\d+", card.name):
            continue
        try:
            uuid = "GPU-" + (card / "device/unique_id").read_text().strip().removeprefix("0x")
            reports.append(gpu_preflight(uuid, sys_root=sys_root, access=access))
        except (OSError, ValueError, RuntimeError):
            continue
    ready = sorted((r for r in reports if r["allowed"]), key=lambda r: r["used_mib"])
    if not ready:
        raise RuntimeError("No idle, accessible GPU. Existing jobs were left untouched. " + json.dumps(reports))
    return ready[0]["uuid"]


if __name__ == "__main__":
    import sys
    try:
        print(select_idle_gpu())
    except RuntimeError as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(2)
