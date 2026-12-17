"""Runs every browser suite one after the other and fails if any check fails or any suite crashes.
Usage: python3 tests/react/run_all.py [part of a suite name]"""
import glob, os, subprocess, sys, time
here = os.path.dirname(os.path.abspath(__file__)); only = sys.argv[1] if len(sys.argv) > 1 else ''
bad = []
for f in sorted(glob.glob(os.path.join(here, 'test_*.py'))):
    name = os.path.basename(f)
    if only not in name: continue
    t = time.time(); r = subprocess.run([sys.executable, f], capture_output=True, text=True, timeout=600)
    out = r.stdout + r.stderr; ok = out.count('PASS '); fail = [l for l in out.splitlines() if l.startswith('FAIL ')]
    good = r.returncode == 0 and not fail and ok > 0
    print(f"{'ok    ' if good else 'NOT OK'} {name}  pass={ok} fail={len(fail)}  {time.time() - t:.0f}s", flush=True)
    if not good: bad.append(name); print('\n'.join(fail or out.splitlines()[-25:]), flush=True)
print('All browser suites passed' if not bad else 'FAILED: ' + ', '.join(bad)); sys.exit(1 if bad else 0)
