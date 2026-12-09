# Collar WiFi bridge (ESP32)

Makes the Nexys A7 collar wireless. The ESP32 listens to the frames the FPGA sends on Pmod JA pin 7
and posts them over WiFi to the dashboard. The dashboard shows them exactly like the USB connection.

## 1. Wire it (3 connections)

| ESP32 | Nexys A7 |
|---|---|
| GPIO16 (RX2) | Pmod JA pin 7 |
| GND | Pmod JA pin 11 |
| USB port | power bank or PC (powers the ESP32 only) |

## 2. Get the settings
Start the dashboard on the PC (`start.bat`), log in as `admin`, then open **Collars** → **WiFi collar (ESP32) setup** → **Copy settings**.
This gives you the PC's network address and the collar key.

## 3. Flash the ESP32 (Arduino IDE)
1. *File → Preferences → Additional boards manager URLs*: `https://espressif.github.io/arduino-esp32/package_esp32_index.json`
2. *Tools → Board → Boards Manager*: install **esp32 by Espressif Systems**.
3. Open `collar_wifi_bridge/collar_wifi_bridge.ino`.
4. Paste the settings over the SETTINGS block, then type your WiFi name and password.
5. Board: **ESP32 Dev Module** (or your ESP32 board), pick its COM port, then click **Upload**.
   If the upload hangs on "Connecting...", hold the **BOOT** button on the ESP32 until it starts.
6. Open the **Serial Monitor** at 115200. Every 10 s it prints its WiFi status and how many frames it got and sent.

## 4. Network
- The PC and the ESP32 must be on the **same WiFi**. A phone hotspot works well for demos: connect both to it, then copy the settings again, because the PC's address changes.
- ESP32 only joins **2.4 GHz** WiFi (not 5 GHz).
- The first time, Windows may ask to allow **Node.js** through the firewall: allow it on **private networks**.
  If you missed it: *Windows Security → Firewall → Allow an app* → tick Node.js for Private.
- Set the hotspot / WiFi as a **Private** network in Windows, not Public.

## Troubleshooting (Serial Monitor messages)
| Message | Fix |
|---|---|
| `WiFi NOT connected` | wrong name/password, or a 5 GHz-only network |
| `no frames from the FPGA yet` | check JA pin 7 → GPIO16 and GND → GND, and that the board runs the collar bitstream |
| `HTTP -1 ... server not reachable` | wrong SERVER_URL (must be the PC's IP, not localhost), a different WiFi, or the firewall |
| `HTTP 401` | wrong COLLAR_KEY: copy it again from the dashboard |
| `HTTP 404` | DEVICE_ID not registered (use COL-01) |

## Test
`test/test_parser.cpp` checks the frame parser against bytes from the FPGA simulation:
`g++ -std=c++11 -Icollar_wifi_bridge test/test_parser.cpp -o t && ./t ../fpga/sim/build/collar_bytes.txt`
