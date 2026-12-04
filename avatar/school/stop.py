"""Stop only this folder's Qwen service (or --fixture); never kill by GPU or account."""
import argparse
import os
from pathlib import Path
import signal

parser = argparse.ArgumentParser()
parser.add_argument('--fixture', action='store_true')
args = parser.parse_args()
root = Path(__file__).resolve().parent
lock = root / ('fixture.lock' if args.fixture else 'service.lock')
if not lock.exists():
    raise SystemExit('No service lock; nothing to stop')
pid = int(lock.read_text().strip())
proc = Path('/proc') / str(pid)
if not proc.exists():
    raise SystemExit('Service already stopped')
if proc.stat().st_uid != os.getuid():
    raise SystemExit('Refusing to stop a process owned by another account')
cmd = (proc / 'cmdline').read_bytes().split(b'\0')
cwd = (proc / 'cwd').resolve()
scripts = [(cwd / os.fsdecode(arg)).resolve() for arg in cmd[1:] if arg and os.fsdecode(arg).endswith('serve.py')]
if (root / 'serve.py').resolve() not in scripts:
    raise SystemExit('PID no longer belongs to this deployment')
if ('--fixture' in [os.fsdecode(arg) for arg in cmd]) != args.fixture:
    raise SystemExit('PID belongs to a different service mode')
os.kill(pid, signal.SIGTERM)
print('Stopped this deployment service')
