#!/usr/bin/env python3
"""Make NMEA test sentences (sim/build/nmea.txt) + expected parser state after each (sim/build/nmea.exp)."""
import os
OUT = os.path.join(os.path.dirname(__file__), 'build')
def cs(body): x = 0
def nmea(body):
    c = 0
    for ch in body: c ^= ord(ch)
    return '$%s*%02X\r\n' % (body, c)

def parse_ll(s, degdigits):
    """expected (deg, minutes*10000 truncated to 4 decimals)"""
    deg = int(s[:degdigits]); mi = s[degdigits:]
    whole, frac = mi.split('.')
    return deg, int(whole) * 10000 + int((frac + '0000')[:4])

cases = []   # (sentence text, expected tuple or None = unchanged)
state = dict(fix=0, lat=(0, 0), s=0, lon=(0, 0), w=0)
def add(text, new):
    if new: state.update(new)
    cases.append((text, (state['fix'], *state['lat'], state['s'], *state['lon'], state['w'])))

add(nmea('GPGGA,123519,0623.40567,N,08125.21890,E,1,08,0.9,545.4,M,46.9,M,,'), None)          # not RMC: ignored
add(nmea('GPRMC,123519.00,V,,,,,,,081226,,,N'), dict(fix=0))                                      # no fix yet
add(nmea('GPRMC,123520.00,A,0623.40567,N,08125.21890,E,0.02,,081226,,,A'),
    dict(fix=1, lat=parse_ll('0623.40567', 2), s=0, lon=parse_ll('08125.21890', 3), w=0))
add(nmea('GNRMC,123521.00,A,0624.1,N,08126.25,E,1.2,45.0,081226,,,A'),
    dict(fix=1, lat=parse_ll('0624.1', 2), lon=parse_ll('08126.25', 3)))                          # GNRMC, short fractions
add(nmea('GPRMC,123522.00,A,3351.9876,S,15112.3456,E,0.0,,081226,,,A'),
    dict(lat=parse_ll('3351.9876', 2), s=1, lon=parse_ll('15112.3456', 3), w=0))                   # southern hemisphere
add(nmea('GPRMC,123523.00,A,5130.0000,N,00007.5000,W,0.0,,081226,,,A'),
    dict(lat=parse_ll('5130.0000', 2), s=0, lon=parse_ll('00007.5000', 3), w=1))                   # west
bad = nmea('GPRMC,123524.00,A,0623.40567,N,08125.21890,E,0.02,,081226,,,A').replace('*', '*0').replace('\r', '', 0)
bad = '$GPRMC,123524.00,A,0623.40567,N,08125.21890,E,0.02,,081226,,,A*00\r\n'                      # wrong checksum
add(bad, None)
add('$GPRMC,123525.00,A,0623.40567,N,08125.21890,E,0.02,,081226,,,A\r\n', None)                      # no checksum
add(nmea('GPRMC,123526.00,V,,,,,,,081226,,,N'), dict(fix=0))                                      # lost fix

os.makedirs(OUT, exist_ok=True)
with open(os.path.join(OUT, 'nmea.hex'), 'w') as f:
    for text, _ in cases:
        for ch in text: f.write('%02x\n' % ord(ch))
        f.write('100\n')                                                # marker: end of sentence -> log
with open(os.path.join(OUT, 'nmea.exp'), 'w') as f:
    for i, (_, e) in enumerate(cases): f.write('%d %s\n' % (i, ' '.join(map(str, e))))
print(len(cases), 'sentences')
