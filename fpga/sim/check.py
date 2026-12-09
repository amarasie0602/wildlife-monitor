#!/usr/bin/env python3
"""python3 sim/check.py beh_<set> : compare RTL windows with the model."""
import os, sys
b = os.path.join(os.path.dirname(__file__), 'build'); n = sys.argv[1]
rd = lambda e: [tuple(map(int, l.split())) for l in open(os.path.join(b, n + e))]
exp, got = rd('.exp'), rd('.rtl')
bad = [(i, e, g) for i, (e, g) in enumerate(zip(exp, got)) if e != g]
ok = not bad and len(exp) == len(got) > 0
print('%-11s windows model=%d rtl=%d mismatches=%d  %s' % (n, len(exp), len(got), len(bad), 'PASS' if ok else 'FAIL'))
for i, e, g in bad[:5]: print('   window', i, 'model', e, 'rtl', g)
sys.exit(0 if ok else 1)
