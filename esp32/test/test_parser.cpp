// Host test for frame_parser.h: feeds the bytes produced by the FPGA simulation (with line noise).
//   g++ -std=c++11 -I../collar_wifi_bridge test_parser.cpp -o t && ./t ../../fpga/sim/build/collar_bytes.txt
#include <cstdio>
#include <vector>
#include "frame_parser.h"
int main(int argc, char** argv) {
  std::vector<uint8_t> in; int idx, v;
  FILE* fp = fopen(argv[1], "r"); while (fscanf(fp, "%d %d", &idx, &v) == 2) in.push_back((uint8_t)v); fclose(fp);
  std::vector<uint8_t> s = {0x00, 0x13, 0xA6, 0x01, 0x02, 0x49, 0xA5, 0x07};            // junk + fake start bytes
  s.insert(s.end(), in.begin(), in.begin() + 17 * 40);
  s.push_back(0xA6); s.push_back(0x55);                                                  // half a frame
  std::vector<uint8_t> broken(in.begin() + 17 * 40, in.begin() + 17 * 41); broken[5] ^= 0xFF;   // corrupted frame
  s.insert(s.end(), broken.begin(), broken.end());
  s.insert(s.end(), in.begin() + 17 * 41, in.end());
  FrameParser p; uint8_t f[17]; char hex[35]; int frames = 0, fights = 0, shots = 0, fixes = 0;
  for (uint8_t b : s) { int len = p.push(b, f); if (len == 17) { frames++; fights += f[2] == 4; shots += f[7] & 1; fixes += (f[7] & 4) != 0; if (frames == 1) { FrameParser::toHex(f, 17, hex); printf("first frame hex: %s\n", hex); } } }
  int expect = (int)in.size() / 17 - 1;                                                  // one frame corrupted on purpose
  printf("input frames %d, decoded %d, bad events %u, FIGHT frames %d, gunshot frames %d, GPS-fix frames %d\n", (int)in.size() / 17, frames, p.bad, fights, shots, fixes);
  bool ok = frames == expect && shots == 1 && fights >= 10 && fixes > 50;
  printf(ok ? "test_parser PASS\n" : "test_parser FAIL\n"); return ok ? 0 : 1;
}
