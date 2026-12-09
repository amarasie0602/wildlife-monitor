// Host test for the pure-logic block of wildguard_collar.ino
//   sed -n '/PURE LOGIC BEGIN/,/PURE LOGIC END/p' wildguard_collar/wildguard_collar.ino > test/collar_logic.inc
//   g++ -std=c++11 -Wall test/test_collar_logic.cpp -o t && ./t
#include <cmath>
#include <cstdio>
#include <cstring>
#include <cstdlib>
using std::lround; using std::cos;
#include "collar_logic.inc"
static int fails = 0;
#define CHECK(c, ...) do { if (c) printf("  ok   "); else { printf("  FAIL "); fails++; } printf(__VA_ARGS__); printf("\n"); } while (0)

static void makeFrame(uint8_t* f, uint8_t state, uint8_t sound, uint8_t temp, uint8_t flags) {
  uint8_t b[17] = {0xA6, 1, state, 0x01, 0x20, sound, temp, flags, 0, 0, 0, 0, 0, 0, 0, 0, 0};
  uint8_t x = 0; for (int i = 1; i < 16; i++) x ^= b[i]; b[16] = x; memcpy(f, b, 17);
}
int main() {
  uint8_t a[17], b[17], out[17]; makeFrame(a, 3, 200, 60, 1 | 32); makeFrame(b, 1, 10, 62, 32);
  FrameParser p; int got = 0, len = 0;
  const uint8_t junk[] = {0x00, 0x13, 0xA6, 0x55};                 // junk + a false start
  for (uint8_t x : junk) if (p.push(x, out)) got++;
  for (int i = 0; i < 17; i++) if ((len = p.push(a[i], out))) { got++; }
  CHECK(got == 1 && len == 17 && !memcmp(out, a, 17), "packet after junk / false start decoded (%d)", got);
  uint8_t bad[17]; memcpy(bad, b, 17); bad[16] ^= 0xFF;            // corrupt checksum
  got = 0; for (int i = 0; i < 17; i++) if (p.push(bad[i], out)) got++;
  for (int i = 0; i < 17; i++) if (p.push(b[i], out)) got++;
  CHECK(got == 1 && !memcmp(out, b, 17) && p.bad >= 1, "bad checksum rejected, next packet ok (bad=%u)", p.bad);
  CollarReading r = decodeReading(a, 17);
  CHECK(r.state == 3 && !strcmp(stateName(r.state), "RUN") && r.sound == 200 && r.gunshot && r.tempOk && fabs(r.temp - 25.0f) < .01, "decode: RUN, sound 200, gunshot, 25.0 C");
  char hex[35]; toHex(a, 17, hex);
  CHECK(strlen(hex) == 34 && !strncmp(hex, "a60103", 6), "hex %s", hex);
  // zone of +-150 m around Galle (6.0775, 80.1775)
  int32_t z[4]; zoneAround(607750, 8017750, 150, z);
  CHECK(abs((z[1] - z[0]) - 270) <= 1, "zone height 300 m = %d e-5 deg (want ~270)", z[1] - z[0]);
  CHECK(abs((z[3] - z[2]) - 271) <= 2, "zone width corrected for latitude = %d e-5 deg", z[3] - z[2]);
  CHECK(insideZone(607750, 8017750, z) && !insideZone(607750, 8017750 + 200, z), "centre inside, 220 m east outside");
  // simulated route leaves the box and comes back
  int32_t box[4] = {607500, 607900, 8017500, 8018000}, lat[20], lon[20]; buildSimTrack(box, lat, lon, 20);
  int outside = 0; for (int i = 0; i < 20; i++) outside += !insideZone(lat[i], lon[i], box);
  CHECK(insideZone(lat[0], lon[0], box) && insideZone(lat[19], lon[19], box) && outside >= 4 && outside <= 8, "sim route starts/ends inside, %d of 20 points outside", outside);
  // API reply
  const char* js = "{\"status\":\"ok\",\"balance\":99,\"lat\":6.07801,\"lon\": 80.17712,\"accuracy\":35}";
  double la, lo, ac; char st[8];
  CHECK(jsonText(js, "status", st, 8) && !strcmp(st, "ok") && jsonNumber(js, "lat", la) && jsonNumber(js, "lon", lo) && jsonNumber(js, "accuracy", ac) && toE5(la) == 607801 && toE5(lo) == 8017712 && ac == 35, "API reply parsed");
  int rssi[5] = {-80, -40, -60, -30, -70}; bool ex[5] = {0, 0, 0, 1, 0}; int idx[3];
  int k = pickStrongest(rssi, ex, 5, idx, 3);
  CHECK(k == 3 && idx[0] == 1 && idx[1] == 2 && idx[2] == 4, "3 strongest, own network excluded");
  printf(fails ? "\n%d FAILED\n" : "\nALL PASS\n", fails);
  return fails != 0;
}
