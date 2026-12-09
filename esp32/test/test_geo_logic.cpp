// Host test for the pure-logic block of wildguard_geo.ino (extracted between the PURE LOGIC markers).
//   sed -n '/PURE LOGIC BEGIN/,/PURE LOGIC END/p' wildguard_geo/wildguard_geo.ino > test/pure_logic.inc
//   g++ -std=c++11 -Wall test/test_geo_logic.cpp -o t && ./t
#include <cmath>
#include <cstdio>
#include <cstring>
using std::lround;
#include "pure_logic.inc"
static int fails = 0;
#define CHECK(c, ...) do { if (c) printf("  ok   "); else { printf("  FAIL "); fails++; } printf(__VA_ARGS__); printf("\n"); } while (0)
int main() {
  // rounding
  CHECK(toE5(6.41234) == 641234, "6.41234 -> %d", toE5(6.41234));
  CHECK(toE5(6.412345) == 641235, "6.412345 rounds up -> %d", toE5(6.412345));
  CHECK(toE5(80.17765) == 8017765, "80.17765 -> %d", toE5(80.17765));
  CHECK(toE5(-33.86882) == -3386882, "negative -33.86882 -> %d", toE5(-33.86882));
  // frame
  uint8_t f[9]; buildFpgaFrame(641234, 8017765, f);
  const uint8_t want[9] = {0xAA, 0x00, 0x09, 0xC8, 0xD2, 0x00, 0x7A, 0x57, 0x65};
  CHECK(!memcmp(f, want, 9), "frame AA 00 09 C8 D2 00 7A 57 65 (641234=0x0009C8D2, 8017765=0x007A5765): got %02X %02X %02X %02X %02X %02X %02X %02X %02X", f[0],f[1],f[2],f[3],f[4],f[5],f[6],f[7],f[8]);
  buildFpgaFrame(-3386882, -1, f);
  CHECK(f[1]==0xFF && f[2]==0xCC && f[3]==0x51 && f[4]==0xFE && f[5]==0xFF && f[8]==0xFF, "negative values are two's complement");
  // reply parser with junk
  FpgaReplyParser p; uint8_t st; int got = 0; uint8_t seen[8];
  const uint8_t in[] = {0x13, 0x00, 0x55, 0x00, 0x42, 0x55, 0x09, 0x55, 0x55, 0x13};
  for (uint8_t b : in) if (p.push(b, st)) seen[got++] = st;
  CHECK(got == 3 && seen[0] == 0x00 && seen[1] == 0x09 && seen[2] == 0x13, "parser: junk ignored, replies 00 09 13 decoded (%d replies)", got);
  // status bits
  FpgaStatus s = decodeStatus(0x13);      // 1 0011 -> level 2, violent, breach
  CHECK(s.breach && s.violent && !s.still && s.level == 2, "0x13 -> breach+violent, ALERT");
  s = decodeStatus(0x0C);                 // 0 1100 -> level 1, still
  CHECK(!s.breach && !s.violent && s.still && s.level == 1, "0x0C -> still, WARNING");
  // strongest networks, own hotspot excluded
  int rssi[12] = {-80, -45, -70, -90, -30, -60, -55, -85, -65, -75, -50, -40};
  bool ex[12] = {0}; ex[4] = true;                       // -30 is our hotspot
  int idx[10]; int k = pickStrongest(rssi, ex, 12, idx, 10);
  bool sorted = true; for (int i = 1; i < k; i++) sorted &= rssi[idx[i - 1]] >= rssi[idx[i]];
  bool noOwn = true; for (int i = 0; i < k; i++) noOwn &= idx[i] != 4;
  CHECK(k == 10 && sorted && noOwn && rssi[idx[0]] == -40 && rssi[idx[9]] == -85, "10 strongest, sorted, hotspot excluded (first %d dBm, last %d dBm)", rssi[idx[0]], rssi[idx[9]]);
  k = pickStrongest(rssi, ex, 3, idx, 10);
  CHECK(k == 3 && rssi[idx[0]] == -45, "fewer networks than the limit -> %d sent", k);
  // simulated track vs geofence (what the FPGA would answer)
  const int32_t LA0 = 607500, LA1 = 607900, LO0 = 8017500, LO1 = 8018000;
  int32_t la[20], lo[20]; buildSimTrack(LA0, LA1, LO0, LO1, la, lo, 20);
  printf("  sim track (I = inside, O = outside): ");
  int outside = 0; bool firstIn = true, lastIn = true;
  for (int i = 0; i < 20; i++) {
    bool in = la[i] >= LA0 && la[i] <= LA1 && lo[i] >= LO0 && lo[i] <= LO1;
    printf("%c", in ? 'I' : 'O'); outside += !in; if (i == 0) firstIn = in; if (i == 19) lastIn = in;
  }
  printf("\n");
  CHECK(firstIn && lastIn && outside >= 5 && outside <= 8, "track starts and ends inside, %d points outside", outside);
  // JSON readers on Unwired Labs style replies
  const char* ok = "{\"status\":\"ok\",\"balance\":97,\"lat\":6.077312,\"lon\":80.177654,\"accuracy\":35,\"address\":\"Galle, \\\"Sri\\\" Lanka\"}";
  double jla = 0, jlo = 0, ac = 0, bal = 0; char jst[16] = "", msg[64] = "";
  CHECK(jsonText(ok, "status", jst, sizeof jst) && !strcmp(jst, "ok"), "status ok");
  CHECK(jsonNumber(ok, "lat", jla) && jsonNumber(ok, "lon", jlo) && jsonNumber(ok, "accuracy", ac) && fabs(jla - 6.077312) < 1e-9 && fabs(jlo - 80.177654) < 1e-9 && ac == 35,
        "lat/lon/accuracy = %.6f %.6f %.0f", jla, jlo, ac);
  CHECK(jsonNumber(ok, "balance", bal) && bal == 97, "balance 97");
  CHECK(jsonText(ok, "address", msg, sizeof msg) && !strcmp(msg, "Galle, \"Sri\" Lanka"), "escaped quotes in text: %s", msg);
  const char* err = "{\"status\": \"error\", \"message\": \"No matches found\", \"balance\": \"96\"}";
  CHECK(jsonText(err, "status", jst, sizeof jst) && !strcmp(jst, "error") && jsonText(err, "message", msg, sizeof msg) && !strcmp(msg, "No matches found"),
        "error reply: %s / %s", jst, msg);
  CHECK(jsonNumber(err, "balance", bal) && bal == 96 && !jsonNumber(err, "lat", jla), "number in quotes read; missing lat detected");
  char small[4]; CHECK(jsonText(err, "message", small, sizeof small) && !strcmp(small, "No "), "long text truncated safely");
  printf(fails ? "test_geo_logic FAIL (%d)\n" : "test_geo_logic PASS\n", fails);
  return fails != 0;
}
