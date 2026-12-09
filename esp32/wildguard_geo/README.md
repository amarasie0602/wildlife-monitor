# WildGuard ESP32: WiFi geolocation → FPGA → web dashboard

`wildguard_geo.ino` finds the collar's position **without GPS**. It scans nearby WiFi networks and sends
their MAC addresses (BSSIDs) to the Unwired Labs LocationAPI. It sends the position to the Nexys A7
every second, receives the FPGA's verdict, and serves a live map at `http://<ESP32-IP>/`.

## 0. Unwired Labs API: what was checked (Dec 2026 docs)

| Item | Value used in the sketch |
|---|---|
| Endpoint | `https://ap1.unwiredlabs.com/v2/process.php` (Asia Pacific; also us1, us2, eu1). Note the **`.php`** |
| Request | `{"token": "...", "wifi": [{"bssid": "aa:bb:..", "signal": -60}, ...]}` (`signal` is optional, −51…−113 dBm, up to **15** networks; we send 10) |
| Success | `{"status": "ok", "lat": .., "lon": .., "accuracy": <metres>, "balance": ..}` |
| Failure | `{"status": "error", "message": "No matches found" / "Invalid token" / "Token balance over..."}`. Failed requests are not charged. |
| Free tier ~100 requests/day | **Not stated on the official page.** Check your token's limit in the Unwired Labs dashboard before demo day. |

**Please verify:**
1. Your token works on **ap1**. If you get "Invalid token", try the region your account was created in.
2. A WiFi-only request works without the `radio` / `mcc` / `cells` fields. The docs don't say they're required.
3. Your daily limit.

Quick check: run the sketch and read the `API:` lines in the Serial Monitor.

## 1. Arduino IDE setup

1. *File → Preferences → Additional boards manager URLs*:
   `https://espressif.github.io/arduino-esp32/package_esp32_index.json`
2. *Tools → Board → Boards Manager*: install **esp32 by Espressif Systems** (3.x).
3. No extra libraries are needed: the sketch builds and reads its small JSON messages itself.
4. Open `wildguard_geo/wildguard_geo.ino` (keep it in its folder of the same name).
5. *Tools*: Board **ESP32 Dev Module**, Upload Speed **921600** (use 115200 if uploads fail), and pick the right **Port**.
   If you can't see a port, install the USB driver your board needs. **CH340** boards need the CH34x driver; **CP2102** boards need the Silicon Labs driver.
6. Edit the top of the sketch:
   - **Section 1:** `WIFI_SSID`, `WIFI_PASS` (phone hotspot, **2.4 GHz**, WPA2) and `UNWIRED_TOKEN`.
   - **Section 2, the geofence (MUST MATCH FPGA):** in Google Maps, right-click the **south-west** corner of the building and click the numbers to copy them. Multiply by 100000 to get `LAT_MIN` and `LON_MIN`. Do the same for the **north-east** corner to get `LAT_MAX` and `LON_MAX`.
     Example: 6.07752, 80.17764 → `LAT_MIN = 607752`, `LON_MIN = 8017764`. **Give your FPGA team the same 4 numbers.**
   - **Section 3:** `START_IN_SIM_MODE`. Leave it `false`. While `UNWIRED_TOKEN` is still the placeholder, the sketch starts in the simulated walk automatically.
   - **Section 4 (laptop dashboard):** start the WildGuard dashboard on the laptop (`start.bat`), then go to **Collars → WiFi collar setup → Copy settings**.
     Paste its `SERVER_URL` and `COLLAR_KEY` here, and keep `DEVICE_ID = "COL-01"` (Raja).
     The ESP32 then also sends its position + the FPGA status to the dashboard every 2 s. Set `SEND_TO_DASHBOARD = false` to turn this off.
7. Click **Upload**. If it hangs on "Connecting....", hold **BOOT** until the upload starts.
8. Open the **Serial Monitor at 115200**. It prints the dashboard address, e.g. `http://192.168.43.57/`.
   `http://wildguard.local/` also works on most laptops.

## 2. Wiring (FPGA ↔ ESP32)

| ESP32 | Nexys A7 |
|---|---|
| GPIO17 (TX2) | Pmod **JA pin 1** (FPGA RX) |
| GPIO16 (RX2) | Pmod **JA pin 2** (FPGA TX) |
| GND | Pmod JA pin 5 or 11 (GND) |

There are no power wires: each board has its own USB or power bank. UART is 115200 8N1.

**Protocol (for the FPGA team):**
- The ESP32 sends `AA lat3 lat2 lat1 lat0 lon3 lon2 lon1 lon0` every 1 s. That's signed int32, big-endian, degrees × 100000.
- The FPGA replies `55 status`:
  - bit0 = breach
  - bit1 = violent motion
  - bit2 = no motion
  - bits[4:3] = level (0 NORMAL, 1 WARNING, 2 ALERT)
- The status byte must stay ≤ 0x1F, so it can never look like 0x55.
- The agreed motion source is the on-board accelerometer, with **SW0 = force violent** and **SW1 = force no-motion** for a reliable demo.

## 3. Test plan

**(a) ESP32 alone, FPGA unplugged**
- Serial Monitor shows `WiFi: connected`, then `Scan: N networks found, sending the 10 strongest`, then `API: ok lat=… accuracy=… m`.
- On the laptop (same hotspot), open the printed address. The map shows the green geofence box, a grey marker with an accuracy circle, and `Location source: WiFi geolocation ±XX m | FPGA: OFFLINE`.
- Press **BOOT** briefly: a new location request runs (at most one every 10 s).
- Hold **BOOT for 2 s**: switches to **Simulated feed**. The marker walks out of the box and back, one point per second, leaving a grey trail.

**(a2) Laptop dashboard**
- With `start.bat` running on the laptop (same hotspot), the Serial Monitor prints `Dashboard: connected (...)`.
- On the dashboard, **Raja** moves to the ESP32's position, and a dashed green box shows your geofence.
  The Location column says **In zone** / **OUTSIDE**, and Raja's page shows "WiFi location ±XX m".
- With the FPGA online, its verdicts become dashboard alerts:
  - breach → *Left protected area (FPGA geofence check)*
  - violent → *Fight / distress (possible capture / poaching)*
  - no motion → *No movement*
- If you see `Dashboard: HTTP -1`, the laptop isn't reachable. Use the laptop's hotspot IP in SERVER_URL, and allow Node.js through the Windows firewall on private networks.

**(b) Loopback, still no FPGA**
- Wire **GPIO16 to GPIO17** with one jumper. Set `LOOPBACK_SELFTEST = true` and upload.
- The ESP32 then receives its own data plus fake replies (`55 00`, `55 0C`, `55 13`, changing every 5 s).
- Expect:
  - Serial lines `FPGA: status=0x00 … NORMAL`, then `0x0C … still=1 WARNING`, then `0x13 … breach=1 violent=1 ALERT`.
  - The dashboard switches to **FPGA: online**, with the marker turning green → orange → red and the reasons listed.
  - `bytes_from_FPGA` in the `[status]` line counts up by 11 per second (9 + 2).
- If nothing arrives, the jumper is on the wrong pins.
- Rarely, a coordinate byte equals 0x55 and one odd status is decoded. That's harmless and only happens in this test.
- **Set `LOOPBACK_SELFTEST = false` again afterwards.**

**(c) With the FPGA connected**
- Make sure the FPGA has the same geofence and the 0xAA/0x55 design loaded. The current collar bitstream does not speak this protocol.
- Expect:
  - `FPGA: status=…` once per second, and the dashboard shows **FPGA: online** with a NORMAL green marker.
  - **SW0** → `violent motion`, **SW1** → `no movement`, with matching levels. Shaking the board → violent motion.
  - The FPGA LEDs show the same status.
- Simulated mode (hold BOOT 2 s) is the fastest breach test: the walk leaves the box, so after ~8 s you should see **breach** → ALERT red, and it clears when the walk returns.

**(d) Walk-out test**
- ESP32 and Nexys A7 on a power bank; the phone hotspot travels with you; the laptop stays on the same hotspot.
- Inside the building: NORMAL.
- Walk out past the geofence and press **BOOT** (or wait up to 60 s for the next request). After the next `API: ok`, the marker jumps outside and shows **breach**.
- WiFi geolocation is usually only accurate to **±20–100 m**. Make the geofence big enough, and walk well past it.

## 4. Troubleshooting

| Problem | Likely cause | Fix |
|---|---|---|
| No IP / `WiFi: NOT connected` | 5 GHz-only hotspot, wrong password, or the laptop is on a different network | Set the hotspot to **2.4 GHz** ("maximise compatibility" on iPhone) and re-check the SSID and password (case-sensitive) |
| Dashboard doesn't load | Laptop not on the same hotspot, wrong IP, or "client isolation" on the hotspot | Use the IP from the Serial Monitor, put both on the same hotspot, or try `http://wildguard.local/` |
| `API: … Invalid token` | Token or region mismatch | Copy the token again; try `eu1` / `us1` in `UNWIRED_URL` |
| `API: … No matches found` | The nearby networks aren't in their database (common indoors, in rural areas, or with few APs) | Go somewhere with more WiFi networks. Use **simulated mode** for the demo. |
| `API: … balance over` | Daily quota used up | Wait until tomorrow; don't spam BOOT; use simulated mode |
| `no internet / API unreachable` | Hotspot has no mobile data | Turn on mobile data on the phone |
| `Scan: 1 networks found, sending the 0 strongest` | Only your own hotspot is visible (it is excluded on purpose) | Move somewhere with other WiFi networks nearby |
| FPGA stays OFFLINE | TX/RX swapped, no common GND, wrong baud, or the FPGA design isn't loaded | ESP TX (17) → JA1, ESP RX (16) ← JA2, GND to GND, 115200 both sides. `bytes_from_FPGA` staying 0 means nothing arrives |
| Garbage or random statuses | Missing GND, baud mismatch, or a loose jumper | Add the GND wire, check 115200 8N1 on the FPGA (CLKS_PER_BIT = 868 at 100 MHz) |
| `Dashboard: HTTP 401` / `-1` | Wrong collar key / laptop not reachable | Copy the settings again from the Collars page; same hotspot; allow Node.js in the Windows firewall (private networks) |
| Map is grey / no tiles | The laptop needs internet for the OpenStreetMap tiles and the Leaflet script | Keep mobile data on; the marker and box still work without tiles |
| ESP32 reboots (`Brownout detector was triggered`) | WiFi current peaks + a weak USB cable or port | Short, good cable; power bank or a different USB port. Don't power the ESP32 from the FPGA's Pmod |
| Upload fails | BOOT not held, driver missing, Serial Monitor holding the port | Hold BOOT during "Connecting…", install the CH340/CP210x driver, close the Serial Monitor |

## 5. Test of the logic (PC)

`../test/test_geo_logic.cpp` unit-tests the frame encoding, rounding, reply parser, status bits,
network selection and that the simulated walk leaves and re-enters the geofence:
```
sed -n '/PURE LOGIC BEGIN/,/PURE LOGIC END/p' wildguard_geo/wildguard_geo.ino > test/pure_logic.inc
g++ -std=c++11 test/test_geo_logic.cpp -o t && ./t
```
