#!/usr/bin/env python3
"""Generate stimulus for tb_collar (gen) and check the captured UART frames (check)."""
import os, sys, random
sys.path.insert(0, os.path.dirname(__file__))
from beh_model import scenario, run_model, NAMES
B = os.path.join(os.path.dirname(__file__), 'build')
GPS = '$GPRMC,123520.00,A,0623.40567,N,08125.21890,E,0.02,,081226,,,A*'

def stimulus():
    a = scenario([('rest', 10, 0), ('walk', 20, 0), ('run', 10, 0), ('sleep', 60, 0), ('walk', 10, 0)], 11)
    b = scenario([('fight', 20, 0)], 12)
    c = scenario([('sleep', 25, 0)], 13)
    return a, b, c

if sys.argv[1] == 'gen':
    os.makedirs(B, exist_ok=True)
    a, b, c = stimulus()
    with open(os.path.join(B, 'collar_acc.hex'), 'w') as f:
        for _, x, y, z in a + b + c: f.write('%02x%02x%02x\n' % (x & 255, y & 255, z & 255))
    cs = 0
    for ch in GPS[1:-1]: cs ^= ord(ch)
    s = GPS + '%02X\r\n' % cs
    with open(os.path.join(B, 'gps.hex'), 'w') as f:
        for ch in s: f.write('%02x\n' % ord(ch))
    print(f'+NA={len(a)} +NB={len(a) + len(b)}')
    sys.exit(0)

# ---------------- check ----------------
a, b, c = stimulus(); NA, NB = len(a), len(a) + len(b)
data = [int(l.split()[1]) for l in open(os.path.join(B, 'collar_bytes.txt'))]
frames, i, bad = [], 0, 0
while i + 17 <= len(data):
    if data[i] != 0xA6: i += 1; continue
    f = data[i:i + 17]; chk = 0
    for v in f[1:16]: chk ^= v
    if chk != f[16]: bad += 1; i += 1; continue
    frames.append(f); i += 17
print(f'{len(frames)} frames decoded, {bad} checksum errors, {len(data) - 17 * len(frames)} stray bytes')
dec = []
for f in frames:
    dec.append(dict(id=f[1], state=f[2], energy=f[3] << 8 | f[4], sound=f[5], temp=f[6], flags=f[7],
                    lat=(f[8], f[9] << 16 | f[10] << 8 | f[11]), lon=(f[12], f[13] << 16 | f[14] << 8 | f[15])))
exp = run_model([(0,) + s[1:] for s in a] + [(1,) + s[1:] for s in b] + [(0,) + s[1:] for s in c], 30)
wa = NA // 16
ok = True
def chk(cond, msg):
    global ok
    print(('  ok   ' if cond else '  FAIL ') + msg); ok &= bool(cond)

chk(all(d['id'] == 1 for d in dec), 'collar id = 1 in every frame')
mm = [(k, (d['energy'], d['state']), exp[k][:2]) for k, d in enumerate(dec[:wa]) if (d['energy'], d['state']) != exp[k][:2]]
chk(not mm and len(dec) >= wa, f'phase A: {wa} windows of energy+state match the model exactly' + (f' (first mismatch {mm[0]})' if mm else ''))
chk({NAMES[d['state']] for d in dec[:wa]} >= {'REST', 'WALK', 'RUN', 'SLEEP'}, 'phase A covers REST, WALK, RUN, SLEEP: ' + ','.join(sorted({NAMES[d['state']] for d in dec[:wa]})))
chk(all(not d['flags'] & 3 for d in dec[:wa]), 'phase A quiet: no loud/gunshot flags')
fb = dec[wa + 1: NB // 16]
chk(sum(d['state'] == 4 for d in fb) >= len(fb) - 2, f'phase B (motion + roaring): FIGHT in {sum(d["state"] == 4 for d in fb)}/{len(fb)} frames')
chk(sum(bool(d['flags'] & 2) for d in fb) >= len(fb) - 2, 'phase B: distress-call flag set')
qa = max(d['sound'] for d in dec[:wa])
chk(all(d['sound'] > qa for d in fb), f'phase B: sound level far above quiet phase A ({min(d["sound"] for d in fb)}..{max(d["sound"] for d in fb)} vs max {qa}); test blocks are 16x shorter so values are 16x smaller')
fc = dec[NB // 16 + 1:]
shots = [k for k, d in enumerate(fc) if d['flags'] & 1]
chk(len(shots) == 1, f'phase C: exactly one frame with the gunshot flag ({len(shots)})')
chk(not any(d['flags'] & 1 for d in dec[:NB // 16]), 'no gunshot flag before the bang')
t = [d for d in dec if d['flags'] & 32]
chk(t and all(d['temp'] == 62 for d in t), 'temperature valid, code 62 = 25.5 degC')
fixed = [k for k, d in enumerate(dec) if d['flags'] & 4]
chk(fixed and fixed[0] > 2 and fixed == list(range(fixed[0], len(dec))), f'GPS fix from frame {fixed[0] if fixed else None} onward, none before')
chk(all(d['lat'] == (6, 234056) and d['lon'] == (81, 252189) and not d['flags'] & 0x18 for d in dec if d['flags'] & 4),
    'GPS position 6 deg 23.4056 N, 81 deg 25.2189 E in every fixed frame')
print('tb_collar PASS' if ok else 'tb_collar FAIL'); sys.exit(0 if ok else 1)
