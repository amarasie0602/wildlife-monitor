// Collar frame parser - plain C++ so it runs on the ESP32 and can be unit-tested on a PC.
//   collar frame : A6 + 16 bytes (17 total), byte 16 = XOR of bytes 1..15
//   short frame  : A5 + 8 bytes  (9 total),  byte 8  = XOR of bytes 1..7
// Feed it one byte at a time. After a bad byte or checksum it re-synchronises on the next start byte.
#pragma once
#include <stdint.h>
#include <string.h>

class FrameParser {
public:
  static const int MAX_LEN = 17;
  uint32_t good = 0, bad = 0;

  // Returns the frame length (17 or 9) and copies the frame to out when one is complete, else 0.
  int push(uint8_t b, uint8_t* out) {
    if (n == 0) {
      if (b == 0xA6) need = 17; else if (b == 0xA5) need = 9; else return 0;   // wait for a start byte
    }
    buf[n++] = b;
    while (n > 0 && n >= need) {
      if (checksumOk()) {
        memcpy(out, buf, need); int len = need; n = 0; need = 0; good++;
        return len;
      }
      bad++;                                                    // drop the start byte, look for the next one
      int k = 1;
      while (k < n && buf[k] != 0xA6 && buf[k] != 0xA5) k++;
      memmove(buf, buf + k, n - k); n -= k;
      need = (n == 0) ? 0 : (buf[0] == 0xA6 ? 17 : 9);
    }
    return 0;
  }

  static void toHex(const uint8_t* f, int len, char* hex) {    // hex must hold 2*len+1 chars
    static const char* d = "0123456789abcdef";
    for (int i = 0; i < len; i++) { hex[2 * i] = d[f[i] >> 4]; hex[2 * i + 1] = d[f[i] & 15]; }
    hex[2 * len] = 0;
  }

private:
  uint8_t buf[MAX_LEN];
  int n = 0, need = 0;
  bool checksumOk() const {
    uint8_t x = 0;
    for (int i = 1; i < need - 1; i++) x ^= buf[i];
    return x == buf[need - 1];
  }
};
