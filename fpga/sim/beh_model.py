#!/usr/bin/env python3
"""Reference model of rtl/behaviour_core.v and test-data generator.
python3 sim/beh_model.py  -> writes sim/build/beh_<set>.hex (+ .exp expected windows)."""
import math, os, random

T_STILL, T_WALK, T_RUN = 60, 250, 1200
REST, WALK, SLEEP, RUN, FIGHT = range(5)
NAMES = ['REST', 'WALK', 'SLEEP', 'RUN', 'FIGHT']
OUT = os.path.join(os.path.dirname(__file__), 'build')


def run_model(samples, sleep_windows):
    """samples: list of (loud, x, y, z). Returns [(energy, state, loud)] per window of 16 samples."""
    out, prev, acc, n, loud_w = [], None, 0, 0, 0
    state, last_cand, still = REST, REST, 0
    for loud, x, y, z in samples:
        if loud: loud_w = 1
        if prev is not None:
            acc += sum(abs(a - b) & 0xFF if abs(a - b) < 256 else 0 for a, b in zip((x, y, z), prev))
        acc &= 0x3FFF
        prev = (x, y, z); n += 1
        if n == 16:
            e = acc
            cand = REST if e < T_WALK else WALK if e < T_RUN else RUN
            still = min(still + 1, 0xFFFF) if e < T_STILL else 0
            fight = e >= T_RUN and loud_w
            if fight: state = FIGHT
            elif still >= sleep_windows: state = SLEEP
            elif cand == last_cand: state = cand
            last_cand = cand
            out.append((e, state, loud_w))
            acc, n, loud_w = 0, 0, 0
    return out


def clamp(v): return max(-128, min(127, v))


def gen(mode, t, rng):
    base = (0, 0, 64)
    amp = {'sleep': 0, 'rest': 3, 'walk': 22, 'run': 40, 'fight': 70, 'noise': 0}[mode]
    if mode == 'sleep':
        d = [rng.choice((0, 0, 0, 1, -1)) if rng.random() < 0.2 else 0 for _ in range(3)]
    elif mode == 'walk':       # rhythmic gait
        d = [round(amp * math.sin(2 * math.pi * t / 10)) + rng.randint(-2, 2), round(amp * 0.6 * math.cos(2 * math.pi * t / 10)), rng.randint(-2, 2)]
    elif mode == 'noise':
        return tuple(rng.randint(-128, 127) for _ in range(3))
    else:
        d = [rng.randint(-amp, amp) for _ in range(3)]
    return tuple(clamp(b + v) for b, v in zip(base, d))


def scenario(scn, seed):
    rng = random.Random(seed); out = []
    for mode, secs, loud_p in scn:
        for t in range(secs * 10):
            out.append((1 if rng.random() < loud_p else 0,) + gen(mode, t, rng))
    return out


SETS = {
    'day': [('rest', 20, 0), ('walk', 30, 0), ('run', 15, 0), ('fight', 10, 0.3), ('run', 10, 0.02),
            ('walk', 10, 0), ('rest', 10, 0.01), ('sleep', 80, 0), ('walk', 10, 0), ('fight', 5, 0.5), ('rest', 20, 0)],
    'edge': [('sleep', 60, 0), ('noise', 10, 0.5), ('sleep', 49, 0), ('rest', 2, 0), ('sleep', 60, 0), ('run', 3, 1.0), ('walk', 3, 0)],
}

if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    for i in range(1, 4):
        rng = random.Random(100 + i)
        SETS[f'rand{i}'] = [(rng.choice(['sleep', 'rest', 'walk', 'run', 'fight', 'noise']), rng.randint(2, 40), rng.choice([0, 0, 0.05, 0.5]))
                            for _ in range(60)]
    for name, scn in SETS.items():
        s = scenario(scn, sum(map(ord, name)))
        with open(os.path.join(OUT, f'beh_{name}.hex'), 'w') as f:
            for l, x, y, z in s: f.write('%02x%02x%02x%02x\n' % (l, x & 255, y & 255, z & 255))
        exp = run_model(s, 30)
        with open(os.path.join(OUT, f'beh_{name}.exp'), 'w') as f:
            for i, (e, st, lw) in enumerate(exp): f.write(f'{i} {e} {st} {lw}\n')
        print(f'{name:6s} {len(s):6d} samples {len(exp):5d} windows  states seen: ' +
              ','.join(sorted({NAMES[st] for _, st, _ in exp})))
