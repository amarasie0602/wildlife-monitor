// ==== PURE LOGIC BEGIN (no Arduino calls here, so it is unit-tested on a PC) ====
#include <stdint.h>

// (types first: the Arduino IDE puts auto-generated prototypes before the first function)
// FPGA collar packet parser. Feed one byte at a time; re-synchronises after bad bytes.
//   collar packet: A6 + 16 bytes (17), last byte = XOR of bytes 1..15
//   short packet : A5 + 8 bytes  (9),  last byte = XOR of bytes 1..7
struct FrameParser {
  static const int MAX_LEN = 17;
  uint32_t good = 0, bad = 0;
  uint8_t buf[17];
  int n = 0, need = 0;
  bool checksumOk() const {
    uint8_t x = 0;
    for (int i = 1; i < need - 1; i++) x ^= buf[i];
    return x == buf[need - 1];
  }
  int push(uint8_t b, uint8_t* out) {              // returns 17 / 9 when a packet is complete
    if (n == 0) { if (b == 0xA6) need = 17; else if (b == 0xA5) need = 9; else return 0; }
    buf[n++] = b;
    while (n > 0 && n >= need) {
      if (checksumOk()) { memcpy(out, buf, need); int len = need; n = 0; need = 0; good++; return len; }
      bad++;
      int k = 1;
      while (k < n && buf[k] != 0xA6 && buf[k] != 0xA5) k++;
      memmove(buf, buf + k, n - k); n -= k;
      need = (n == 0) ? 0 : (buf[0] == 0xA6 ? 17 : 9);
    }
    return 0;
  }
};

// What the local page shows from the newest packet
struct CollarReading { int state; int sound; float temp; bool tempOk, gunshot, distress, gpsFix; };

void toHex(const uint8_t* f, int len, char* hex) {           // hex holds 2*len+1 chars
  static const char* d = "0123456789abcdef";
  for (int i = 0; i < len; i++) { hex[2 * i] = d[f[i] >> 4]; hex[2 * i + 1] = d[f[i] & 15]; }
  hex[2 * len] = 0;
}

CollarReading decodeReading(const uint8_t* f, int len) {
  CollarReading r;
  r.state = f[2] <= 4 ? f[2] : 0;
  r.sound = f[5];
  uint8_t fl = f[7];
  r.gunshot = fl & 1; r.distress = fl & 2;
  r.gpsFix  = len == 17 && (fl & 4);
  r.tempOk  = len == 9 || (fl & 32);
  r.temp    = f[6] / 4.0f + 10.0f;
  return r;
}

const char* stateName(int s) {
  static const char* N[5] = {"REST", "WALK", "SLEEP", "RUN", "FIGHT"};
  return (s >= 0 && s <= 4) ? N[s] : "?";
}

// degrees -> integer degrees x 100000, rounded
int32_t toE5(double deg) { return (int32_t)lround(deg * 100000.0); }

// Square zone of +-halfM metres around (lat, lon), all in degrees x 100000
void zoneAround(int32_t lat, int32_t lon, int halfM, int32_t z[4]) {
  double dLat = halfM / 111320.0 * 100000.0;
  double c = cos(lat / 100000.0 * 3.14159265358979 / 180.0);
  double dLon = dLat / (c < 0.01 ? 0.01 : c);
  z[0] = (int32_t)lround(lat - dLat); z[1] = (int32_t)lround(lat + dLat);
  z[2] = (int32_t)lround(lon - dLon); z[3] = (int32_t)lround(lon + dLon);
}

bool insideZone(int32_t lat, int32_t lon, const int32_t z[4]) {
  return lat >= z[0] && lat <= z[1] && lon >= z[2] && lon <= z[3];
}

// Indexes of the strongest networks (highest RSSI first), skipping excluded ones
int pickStrongest(const int* rssi, const bool* excluded, int n, int* outIdx, int maxOut) {
  int count = 0;
  for (int i = 0; i < n; i++) {
    if (excluded[i]) continue;
    int pos = count;
    while (pos > 0 && rssi[outIdx[pos - 1]] < rssi[i]) {
      if (pos < maxOut) outIdx[pos] = outIdx[pos - 1];
      pos--;
    }
    if (pos < maxOut) { outIdx[pos] = i; if (count < maxOut) count++; }
  }
  return count;
}

// Simulated walk: starts in the middle of the zone, leaves through the east side
// (about points 8-14 are outside), then comes back.
void buildSimTrack(const int32_t z[4], int32_t* lat, int32_t* lon, int n) {
  static const float FX[20] = {0, .2f, .4f, .5f, .6f, .7f, .8f, .9f, 1.2f, 1.5f,
                               1.8f, 2.0f, 1.8f, 1.5f, 1.2f, .9f, .6f, .3f, .1f, 0};
  static const float FY[20] = {0, .1f, .2f, .4f, .6f, .7f, .8f, .85f, .9f, .9f,
                               .8f, .6f, .3f, 0, -.2f, -.3f, -.4f, -.3f, -.2f, -.1f};
  double cLat = (z[0] + z[1]) / 2.0, cLon = (z[2] + z[3]) / 2.0;
  double hLat = (z[1] - z[0]) / 2.0, hLon = (z[3] - z[2]) / 2.0;
  for (int i = 0; i < n && i < 20; i++) {
    lat[i] = (int32_t)lround(cLat + FY[i] * hLat);
    lon[i] = (int32_t)lround(cLon + FX[i] * hLon);
  }
}

// Tiny JSON readers for the flat API reply {"status":"ok","lat":6.07,"lon":80.17,"accuracy":35}
const char* jsonFind(const char* js, const char* key) {
  char pat[40];
  snprintf(pat, sizeof pat, "\"%s\"", key);
  const char* p = strstr(js, pat);
  if (!p) return nullptr;
  p += strlen(pat);
  while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n') p++;
  if (*p != ':') return nullptr;
  p++;
  while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n') p++;
  return p;
}
bool jsonNumber(const char* js, const char* key, double& out) {
  const char* p = jsonFind(js, key);
  if (!p) return false;
  if (*p == '"') p++;
  char* end;
  double v = strtod(p, &end);
  if (end == p) return false;
  out = v;
  return true;
}
bool jsonText(const char* js, const char* key, char* out, size_t n) {
  const char* p = jsonFind(js, key);
  if (!p || *p != '"' || n == 0) return false;
  p++;
  size_t i = 0;
  while (*p && *p != '"' && i + 1 < n) { if (*p == '\\' && p[1]) p++; out[i++] = *p++; }
  out[i] = 0;
  return true;
}
// ==== PURE LOGIC END ====
