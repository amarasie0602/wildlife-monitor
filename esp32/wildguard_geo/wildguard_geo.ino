/* ============================================================================
   WildGuard: FPGA-Based Smart Collar for Rare Species Monitoring and Anti-Poaching
   ESP32 side: WiFi geolocation -> FPGA (UART) -> web dashboard

   What this sketch does
     1. Joins the phone hotspot.
     2. Finds its position WITHOUT GPS: scans nearby WiFi networks and asks the
        Unwired Labs LocationAPI where those networks are (every 60 s, or when
        BOOT is pressed). A simulated track can be used instead (hold BOOT 2 s).
     3. Every second sends the position to the FPGA:  0xAA, lat(int32 BE), lon(int32 BE)
        (lat/lon = degrees x 100000). The FPGA replies 0x55, status.
     4. Serves a live map page on http://<ESP32-IP>/  (and http://wildguard.local/).
     5. Sends the position + FPGA status to the WildGuard dashboard on the laptop (section 4).

   Board:   ESP32 Dev Module (ESP-WROOM-32), Arduino IDE + "esp32 by Espressif Systems"
   Library: none extra (the small JSON messages are built and read by hand below)
   Wiring:  ESP32 GPIO17 (TX2) -> Nexys A7 Pmod JA pin 1 (FPGA RX)
            ESP32 GPIO16 (RX2) <- Nexys A7 Pmod JA pin 2 (FPGA TX)
            ESP32 GND          -- Nexys A7 GND (JA pin 5 or 11).  No power wires.
   ============================================================================ */

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <WebServer.h>
#include <ESPmDNS.h>
#include <math.h>
#include <string.h>
#include <stdlib.h>

// ============================ 1. YOUR SETTINGS ===============================
const char* WIFI_SSID     = "your-hotspot-name";      // phone hotspot, 2.4 GHz, WPA2
const char* WIFI_PASS     = "your-hotspot-password";
const char* UNWIRED_TOKEN = "your-unwired-labs-token"; // from unwiredlabs.com dashboard
// Region endpoint: ap1 = Asia Pacific (Sri Lanka), us1 / us2 / eu1 also exist.
const char* UNWIRED_URL   = "https://ap1.unwiredlabs.com/v2/process.php";

// ======================= 2. GEOFENCE - MUST MATCH FPGA =======================
// !!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!
// !!  THESE FOUR NUMBERS MUST BE EXACTLY THE SAME AS THE CONSTANTS IN THE FPGA !!
// !!  Units: degrees x 100000   (6.41234 deg -> 641234)                       !!
// !!  The ESP32 only DRAWS this box; the FPGA decides "breach".               !!
// !!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!
const int32_t LAT_MIN = 607500;   // south edge   <- replace with your building's box
const int32_t LAT_MAX = 607900;   // north edge      (Google Maps: right-click -> copy
const int32_t LON_MIN = 8017500;  // west edge        the numbers, multiply by 100000)
const int32_t LON_MAX = 8018000;  // east edge

// ================================ 3. MODE ====================================
const bool START_IN_SIM_MODE = false;  // true = start with the simulated track
                                       // (holding BOOT for 2 s switches mode anytime)
const bool LOOPBACK_SELFTEST = false;  // true ONLY for test (b): wire GPIO16 to GPIO17 and the
                                       // ESP32 also sends fake FPGA replies to itself

// ===================== 4. LAPTOP DASHBOARD (WildGuard web app) =====================
// Also send the position + FPGA status to the dashboard running on the laptop (start.bat).
// Copy SERVER_URL and COLLAR_KEY from the dashboard: Collars page -> WiFi collar setup -> Copy settings.
const bool  SEND_TO_DASHBOARD = true;
const char* SERVER_URL = "http://10.86.2.31:3456";      // the LAPTOP's IP + port (not localhost)
const char* COLLAR_KEY = "M09pfqRCh7mD";
const char* DEVICE_ID  = "COL-01";                      // Raja's collar on the dashboard
const uint32_t DASH_PERIOD_MS = 2000;                    // one update every 2 s

// ============================ pins and timing ================================
const int      FPGA_RX_PIN       = 16;      // Serial2 RX <- FPGA TX (JA pin 2)
const int      FPGA_TX_PIN       = 17;      // Serial2 TX -> FPGA RX (JA pin 1)
const int      BOOT_PIN          = 0;       // the BOOT button on the dev board
const uint32_t SEND_PERIOD_MS    = 1000;    // position to FPGA every 1 s
const uint32_t LOCATE_PERIOD_MS  = 60000;   // API request every 60 s (free tier ~100/day)
const uint32_t MANUAL_MIN_GAP_MS = 10000;   // BOOT presses closer than this are ignored
const uint32_t FPGA_TIMEOUT_MS   = 3000;    // "FPGA online" = a reply in the last 3 s
const uint32_t SIM_STEP_MS       = 1000;    // simulated track: one point per second
const uint32_t LONG_PRESS_MS     = 2000;    // hold BOOT this long to switch mode
const int      MAX_APS           = 10;      // strongest networks sent to the API (API max 15)
const int      SIM_POINTS        = 20;

// ==== PURE LOGIC BEGIN (no Arduino calls here, so it is unit-tested on a PC) ====
#include <stdint.h>

// (types first: the Arduino IDE puts auto-generated prototypes before the first function)
// Reply decoder: waits for 0x55, the next byte is the status.
// Non-blocking: feed it one byte at a time. The status can never be 0x55
// (it only uses bits 0-4, max 0x1F), so 0x55 always means "start of reply".
struct FpgaReplyParser {
  bool gotHeader = false;
  bool push(uint8_t b, uint8_t& status) {      // true when a full reply arrived
    if (b == 0x55) { gotHeader = true; return false; }
    if (gotHeader) { gotHeader = false; status = b; return true; }
    return false;                              // stray byte: ignore
  }
};

struct FpgaStatus { bool breach, violent, still; uint8_t level; };

// degrees -> integer degrees x 100000, rounded (6.412345 -> 641235)
int32_t toE5(double deg) { return (int32_t)lround(deg * 100000.0); }

// The 9-byte frame the FPGA expects: 0xAA, lat (big-endian int32), lon (big-endian int32)
void buildFpgaFrame(int32_t lat, int32_t lon, uint8_t out[9]) {
  uint32_t a = (uint32_t)lat, b = (uint32_t)lon;      // two's complement for negative values
  out[0] = 0xAA;
  out[1] = a >> 24; out[2] = a >> 16; out[3] = a >> 8; out[4] = a;
  out[5] = b >> 24; out[6] = b >> 16; out[7] = b >> 8; out[8] = b;
}

FpgaStatus decodeStatus(uint8_t s) {
  FpgaStatus f;
  f.breach  = s & 0x01;            // bit0: outside the geofence
  f.violent = s & 0x02;            // bit1: violent motion (poaching / capture)
  f.still   = s & 0x04;            // bit2: no motion (dead / dropped collar)
  f.level   = (s >> 3) & 0x03;     // bits[4:3]: 0 NORMAL, 1 WARNING, 2 ALERT
  return f;
}

// Pick the indexes of the strongest networks (highest RSSI first), skipping excluded ones.
int pickStrongest(const int* rssi, const bool* excluded, int n, int* outIdx, int maxOut) {
  int count = 0;
  for (int i = 0; i < n; i++) {
    if (excluded[i]) continue;
    int pos = count;                                   // insertion sort, small n
    while (pos > 0 && rssi[outIdx[pos - 1]] < rssi[i]) {
      if (pos < maxOut) outIdx[pos] = outIdx[pos - 1];
      pos--;
    }
    if (pos < maxOut) { outIdx[pos] = i; if (count < maxOut) count++; }
  }
  return count;
}

// Simulated walk: starts in the middle of the geofence, walks out through the
// east side (about points 8-14 are outside -> breach), then comes back.
// Built from the geofence numbers so it always crosses YOUR box.
void buildSimTrack(int32_t latMin, int32_t latMax, int32_t lonMin, int32_t lonMax,
                   int32_t* lat, int32_t* lon, int n) {
  static const float FX[20] = {0, .2f, .4f, .5f, .6f, .7f, .8f, .9f, 1.2f, 1.5f,
                               1.8f, 2.0f, 1.8f, 1.5f, 1.2f, .9f, .6f, .3f, .1f, 0};
  static const float FY[20] = {0, .1f, .2f, .4f, .6f, .7f, .8f, .85f, .9f, .9f,
                               .8f, .6f, .3f, 0, -.2f, -.3f, -.4f, -.3f, -.2f, -.1f};
  double cLat = (latMin + latMax) / 2.0, cLon = (lonMin + lonMax) / 2.0;
  double hLat = (latMax - latMin) / 2.0, hLon = (lonMax - lonMin) / 2.0;   // 1.0 = at the edge
  for (int i = 0; i < n && i < 20; i++) {
    lat[i] = (int32_t)lround(cLat + FY[i] * hLat);
    lon[i] = (int32_t)lround(cLon + FX[i] * hLon);
  }
}
// --- tiny JSON readers for the flat API reply: {"status":"ok","lat":6.07,"lon":80.17,"accuracy":35,...}
// Returns a pointer to the value after  "key":  or nullptr.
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
bool jsonNumber(const char* js, const char* key, double& out) {       // also accepts "12.5" in quotes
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

// ================================ state ======================================
HardwareSerial& FPGA = Serial2;
WebServer server(80);
FpgaReplyParser replyParser;

bool     simMode     = START_IN_SIM_MODE || strncmp(UNWIRED_TOKEN, "your-", 5) == 0;  // no token yet -> simulate
// current position (degrees x 100000)
bool     hasFix      = false;          // do we have any position yet?
int32_t  curLat = 0, curLon = 0;
float    accuracyM   = 0;              // metres (API) / fixed for the simulation
bool     locOk       = false;          // last location request succeeded?
String   lastError   = "";
uint32_t lastFixMs   = 0;              // when the position last changed / was confirmed
// WiFi geolocation
bool     scanning    = false;
bool     manualReq   = false;
uint32_t lastLocateMs = 0;
bool     everRequested = false;
uint32_t requestsSinceBoot = 0;
// simulation
int32_t  simLat[SIM_POINTS], simLon[SIM_POINTS];
int      simIdx = 0;
uint32_t lastSimMs = 0;
// FPGA link
uint32_t lastSendMs = 0, lastReplyMs = 0;
bool     gotAnyReply = false;
uint8_t  lastStatus = 0;
// BOOT button
bool     btnDown = false, longDone = false;
uint32_t btnSinceMs = 0;
// WiFi housekeeping
uint32_t lastWifiRetryMs = 0;

void requestLocation(const String& body);   // defined below

// ============================ WiFi connection ================================
// Blocking only here (setup): nothing else can work until we have WiFi anyway.
void connectWifi() {
  Serial.printf("WiFi: connecting to \"%s\"", WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);                 // keeps the web page snappy
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  uint32_t t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < 20000) { delay(500); Serial.print('.'); }
  Serial.println();
  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("WiFi: connected. Dashboard: http://%s/  (or http://wildguard.local/)\n",
                  WiFi.localIP().toString().c_str());
    if (MDNS.begin("wildguard")) MDNS.addService("http", "tcp", 80);
  } else {
    Serial.println("WiFi: NOT connected (wrong name/password? 5 GHz-only hotspot?). Will keep retrying.");
  }
}

// Called from loop(): reconnect without blocking.
void maintainWifi() {
  if (WiFi.status() == WL_CONNECTED) return;
  if (millis() - lastWifiRetryMs < 10000) return;
  lastWifiRetryMs = millis();
  Serial.println("WiFi: lost - reconnecting...");
  WiFi.reconnect();
}

// ============================ WiFi geolocation ===============================
// Start an ASYNC scan so loop() keeps serving the web page and the UART meanwhile.
void scanWifi() {
  if (scanning || WiFi.status() != WL_CONNECTED) return;
  WiFi.scanNetworks(true /*async*/, false /*no hidden*/);
  scanning = true;
  lastLocateMs = millis();              // counts as an attempt (protects the daily quota)
  everRequested = true;
  Serial.println("Scan: started");
}

// Check if the async scan finished; if so, build the request and call the API.
void checkScan() {
  if (!scanning) return;
  int n = WiFi.scanComplete();
  if (n == WIFI_SCAN_RUNNING) return;   // still scanning
  scanning = false;
  if (n < 0) { locOk = false; lastError = "WiFi scan failed"; Serial.println("Scan: failed"); return; }

  // Our hotspot is a moving phone -> its position would be wrong: exclude it.
  String own = WiFi.BSSIDstr();
  int rssi[64]; bool excluded[64]; int m = n < 64 ? n : 64;
  for (int i = 0; i < m; i++) {
    rssi[i] = WiFi.RSSI(i);
    excluded[i] = WiFi.BSSIDstr(i).equalsIgnoreCase(own);
  }
  int idx[MAX_APS];
  int k = pickStrongest(rssi, excluded, m, idx, MAX_APS);
  Serial.printf("Scan: %d networks found, sending the %d strongest (own hotspot %s excluded)\n", n, k, own.c_str());

  // {"token":"...","wifi":[{"bssid":"aa:bb:..","signal":-60}, ...]}
  String body = String("{\"token\":\"") + UNWIRED_TOKEN + "\",\"wifi\":[";
  for (int j = 0; j < k; j++) {
    if (j) body += ',';
    body += "{\"bssid\":\"" + WiFi.BSSIDstr(idx[j]) + "\",\"signal\":" + String(rssi[idx[j]]) + "}";
    Serial.printf("   %-17s %4d dBm  %s\n", WiFi.BSSIDstr(idx[j]).c_str(), rssi[idx[j]], WiFi.SSID(idx[j]).c_str());
  }
  body += "]}";
  WiFi.scanDelete();                    // free the scan memory
  if (k == 0) { locOk = false; lastError = "no WiFi networks nearby"; Serial.println("Scan: nothing to send"); return; }
  requestLocation(body);
}

// HTTPS POST to Unwired Labs. Blocks ~1 s, which is fine for a demo.
void requestLocation(const String& body) {
  WiFiClientSecure tls;
  tls.setInsecure();   // DEMO-ONLY SHORTCUT: skips certificate checking. A real product
                       // must pin the server's root certificate (tls.setCACert(...)).
  HTTPClient http;
  http.setTimeout(8000);
  requestsSinceBoot++;
  if (!http.begin(tls, UNWIRED_URL)) { locOk = false; lastError = "bad API URL"; return; }
  http.addHeader("Content-Type", "application/json");
  int code = http.POST(body);
  String reply = code > 0 ? http.getString() : "";
  http.end();

  if (code != 200) {
    locOk = false;
    lastError = code > 0 ? "HTTP " + String(code) : "no internet / API unreachable (" + String(code) + ")";
    Serial.printf("API: %s\n", lastError.c_str());
    return;
  }
  char status[16] = "?", message[96] = "";
  jsonText(reply.c_str(), "status", status, sizeof status);
  jsonText(reply.c_str(), "message", message, sizeof message);
  double lat = 0, lon = 0, acc = 0, balance = -1;
  jsonNumber(reply.c_str(), "balance", balance);
  if (strcmp(status, "ok") != 0 || !jsonNumber(reply.c_str(), "lat", lat) || !jsonNumber(reply.c_str(), "lon", lon)) {
    locOk = false;                      // e.g. "No matches found", "Invalid token", quota used up
    lastError = String("API: ") + (message[0] ? message : "error");
    Serial.printf("API: status=%s message=%s balance=%.0f\n", status, message, balance);
    if (!message[0]) Serial.printf("API raw reply: %s\n", reply.c_str());
    return;                             // keep the last good position
  }
  jsonNumber(reply.c_str(), "accuracy", acc);
  accuracyM = acc;
  curLat = toE5(lat); curLon = toE5(lon);
  hasFix = true; locOk = true; lastError = ""; lastFixMs = millis();
  Serial.printf("API: ok  lat=%.6f lon=%.6f  accuracy=%.0f m  -> FPGA sends %ld, %ld  (requests since boot: %lu)\n",
                lat, lon, accuracyM, (long)curLat, (long)curLon, (unsigned long)requestsSinceBoot);
}

// ============================== simulation ===================================
void stepSimulation() {
  if (millis() - lastSimMs < SIM_STEP_MS) return;
  lastSimMs = millis();
  curLat = simLat[simIdx]; curLon = simLon[simIdx];
  accuracyM = 15; hasFix = true; locOk = true; lastError = ""; lastFixMs = millis();
  simIdx = (simIdx + 1) % SIM_POINTS;
}

// =============================== FPGA link ===================================
void sendToFpga() {
  if (millis() - lastSendMs < SEND_PERIOD_MS) return;
  lastSendMs = millis();
  if (!hasFix) return;                  // nothing sensible to send before the first position
  uint8_t f[9];
  buildFpgaFrame(curLat, curLon, f);
  FPGA.write(f, 9);
  if (LOOPBACK_SELFTEST) {              // pretend to be the FPGA: cycle NORMAL / WARNING / ALERT
    static const uint8_t FAKE[3] = {0x00, 0x0C, 0x13};
    static uint8_t n = 0;
    uint8_t r[2] = {0x55, FAKE[(n++ / 5) % 3]};
    FPGA.write(r, 2);
  }
}

uint32_t rxBytes = 0;                   // every byte received from the FPGA (debug)

void readFpga() {
  uint8_t s;
  while (FPGA.available()) {
    rxBytes++;
    if (replyParser.push((uint8_t)FPGA.read(), s)) {
      lastStatus = s; lastReplyMs = millis(); gotAnyReply = true;
      FpgaStatus f = decodeStatus(s);
      static const char* LV[] = {"NORMAL", "WARNING", "ALERT", "?"};
      Serial.printf("FPGA: status=0x%02X  breach=%d violent=%d still=%d level=%s\n",
                    s, f.breach, f.violent, f.still, LV[f.level]);
    }
  }
}

bool fpgaOnline() { return gotAnyReply && millis() - lastReplyMs <= FPGA_TIMEOUT_MS; }

// =========================== laptop dashboard ================================
// Plain HTTP on the hotspot network: fast (~50 ms). If the laptop is not reachable we back
// off for 10 s so the web page and the UART here stay responsive.
uint32_t nextDashMs = 0, dashOk = 0, dashFail = 0;

void sendToDashboard() {
  if (!SEND_TO_DASHBOARD || !hasFix || WiFi.status() != WL_CONNECTED || scanning) return;
  if ((int32_t)(millis() - nextDashMs) < 0) return;
  nextDashMs = millis() + DASH_PERIOD_MS;

  char body[400];                                         // same box as the FPGA, in degrees
  snprintf(body, sizeof body,
    "{\"device_id\":\"%s\",\"lat\":%.5f,\"lon\":%.5f,\"accuracy\":%.0f,\"source\":\"%s\",\"loc_ok\":%s,"
    "\"fence\":[%.5f,%.5f,%.5f,%.5f],\"fpga\":{\"online\":%s,\"status\":%u}}",
    DEVICE_ID, curLat / 100000.0, curLon / 100000.0, accuracyM, simMode ? "sim" : "wifi", locOk ? "true" : "false",
    LAT_MIN / 100000.0, LAT_MAX / 100000.0, LON_MIN / 100000.0, LON_MAX / 100000.0,
    fpgaOnline() ? "true" : "false", (unsigned)lastStatus);

  HTTPClient http;
  http.setTimeout(1500);
  if (!http.begin(String(SERVER_URL) + "/api/collar/position")) return;
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Collar-Key", COLLAR_KEY);
  int code = http.POST(body);
  http.end();
  if (code == 200) {
    if (dashOk++ == 0) Serial.printf("Dashboard: connected (%s), sending every %lu s\n", SERVER_URL, (unsigned long)(DASH_PERIOD_MS / 1000));
    dashFail = 0;
  } else {
    if (dashFail++ % 10 == 0)
      Serial.printf("Dashboard: HTTP %d%s\n", code,
                    code == 401 ? " - wrong COLLAR_KEY" : code == 404 ? " - unknown DEVICE_ID" :
                    code < 0 ? " - laptop not reachable (SERVER_URL? same hotspot? firewall?)" : "");
    nextDashMs = millis() + (code < 0 ? 10000 : DASH_PERIOD_MS);
  }
}

// ================================ button =====================================
// Short press: new location now (WiFi mode).  Hold 2 s: switch WiFi <-> simulation.
void handleButton() {
  bool down = digitalRead(BOOT_PIN) == LOW;
  if (down && !btnDown) { btnDown = true; btnSinceMs = millis(); longDone = false; }
  if (down && btnDown && !longDone && millis() - btnSinceMs >= LONG_PRESS_MS) {
    longDone = true;
    simMode = !simMode;
    simIdx = 0; lastSimMs = 0;
    if (!simMode) { hasFix = false; manualReq = true; }   // fresh real fix
    Serial.printf("Mode: %s\n", simMode ? "SIMULATED track" : "WiFi geolocation");
  }
  if (!down && btnDown) {
    btnDown = false;
    if (!longDone && millis() - btnSinceMs > 50) {       // >50 ms = real press, not bounce
      if (simMode) Serial.println("Button: (simulation mode - hold 2 s to switch to WiFi)");
      else { manualReq = true; Serial.println("Button: location request queued"); }
    }
  }
}

// ============================== web dashboard ================================
const char PAGE[] PROGMEM = R"rawliteral(<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>WildGuard collar</title>
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css">
<script src="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js"></script>
<style>
 body{margin:0;font:15px system-ui,sans-serif;background:#0f1a14;color:#e6efe9}
 header{padding:10px 14px;background:#132219;border-bottom:1px solid #24402e}
 h1{font-size:17px;margin:0} #map{height:calc(100vh - 150px)}
 #status{font-size:20px;font-weight:700;padding:8px 14px} #info{padding:0 14px 10px;color:#9fb5a8;font-size:13px}
 .NORMAL{color:#4ade80}.WARNING{color:#fb923c}.ALERT{color:#f87171}
 #err{display:none;background:#7f1d1d;color:#fff;padding:8px 14px;font-weight:700}
</style></head><body>
<header><h1>&#x1F418; WildGuard &mdash; smart collar</h1></header>
<div id="err">ESP32 unreachable &mdash; check that the laptop is on the same hotspot</div>
<div id="status">Waiting for data&hellip;</div><div id="info"></div><div id="map"></div>
<script>
const COLORS={NORMAL:'#22c55e',WARNING:'#f97316',ALERT:'#ef4444'}, LEVELS=['NORMAL','WARNING','ALERT','ALERT'];
const map=L.map('map').setView([0,0],2);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'&copy; OpenStreetMap'}).addTo(map);
let fence=null, marker=null, acc=null, trail=L.polyline([],{color:'#9ca3af',weight:3}).addTo(map), last='';
async function tick(){
  try{
    const r=await fetch('/data',{cache:'no-store'}); const d=await r.json();
    document.getElementById('err').style.display='none';
    if(!fence){ fence=L.rectangle([[d.fence[0],d.fence[2]],[d.fence[1],d.fence[3]]],{color:'#22c55e',weight:2,fillOpacity:.08}).addTo(map); map.fitBounds(fence.getBounds().pad(1.5)); }
    const lv=LEVELS[d.level]||'NORMAL', why=[];
    if(d.breach)why.push('left protected zone'); if(d.violent)why.push('violent motion'); if(d.still)why.push('no movement');
    const st=document.getElementById('status');
    st.className=d.fpga_online?lv:''; st.textContent=!d.has_fix?'Waiting for first location...':(d.fpga_online?lv+(why.length?' - '+why.join(', '):' - all good'):'FPGA status unknown (offline)');
    if(d.has_fix){
      const p=[d.lat,d.lon], c=d.fpga_online?COLORS[lv]:'#9ca3af';
      if(!marker){ marker=L.circleMarker(p,{radius:9,weight:2,color:'#fff',fillColor:c,fillOpacity:1}).addTo(map); acc=L.circle(p,{radius:d.accuracy,color:c,weight:1,fillOpacity:.12}).addTo(map); }
      marker.setLatLng(p).setStyle({fillColor:c}); acc.setLatLng(p).setRadius(Math.max(d.accuracy,1)).setStyle({color:c});
      const key=p.join(','); if(key!==last){ trail.addLatLng(p); last=key; }
    }
    const src=d.source==='sim'?'Simulated feed':'WiFi geolocation ±'+Math.round(d.accuracy)+' m';
    document.getElementById('info').textContent='Location source: '+src+(d.loc_ok||!d.last_error?'':' (last request failed: '+d.last_error+')')+
      '  |  FPGA: '+(d.fpga_online?'online':'OFFLINE')+'  |  location updated '+(d.has_fix?d.last_fix_age_s+' s ago':'never')+
      '  |  API requests since boot: '+d.api_requests;
  }catch(e){ document.getElementById('err').style.display='block'; }
}
setInterval(tick,1000); tick();
</script></body></html>)rawliteral";

void handleRoot() { server.send_P(200, "text/html", PAGE); }

void handleData() {
  FpgaStatus f = decodeStatus(lastStatus);
  bool on = fpgaOnline();
  String err = lastError; err.replace("\\", "/"); err.replace("\"", "'");     // keep the JSON valid
  char buf[600];
  snprintf(buf, sizeof buf,
    "{\"lat\":%.5f,\"lon\":%.5f,\"accuracy\":%.0f,\"source\":\"%s\",\"loc_ok\":%s,\"has_fix\":%s,"
    "\"breach\":%s,\"violent\":%s,\"still\":%s,\"level\":%d,\"fpga_online\":%s,\"last_fix_age_s\":%ld,"
    "\"last_error\":\"%s\",\"api_requests\":%lu,\"fence\":[%.5f,%.5f,%.5f,%.5f]}",
    curLat / 100000.0, curLon / 100000.0, accuracyM, simMode ? "sim" : "wifi",
    locOk ? "true" : "false", hasFix ? "true" : "false",
    on && f.breach ? "true" : "false", on && f.violent ? "true" : "false", on && f.still ? "true" : "false",
    on ? f.level : 0, on ? "true" : "false", hasFix ? (long)((millis() - lastFixMs) / 1000) : -1L,
    err.c_str(), (unsigned long)requestsSinceBoot,
    LAT_MIN / 100000.0, LAT_MAX / 100000.0, LON_MIN / 100000.0, LON_MAX / 100000.0);
  server.send(200, "application/json", buf);
}

// ============================== setup / loop =================================
void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println("\n=== WildGuard ESP32 ===");
  pinMode(BOOT_PIN, INPUT_PULLUP);
  FPGA.begin(115200, SERIAL_8N1, FPGA_RX_PIN, FPGA_TX_PIN);
  buildSimTrack(LAT_MIN, LAT_MAX, LON_MIN, LON_MAX, simLat, simLon, SIM_POINTS);
  Serial.printf("Geofence (MUST MATCH FPGA): lat %ld..%ld  lon %ld..%ld\n",
                (long)LAT_MIN, (long)LAT_MAX, (long)LON_MIN, (long)LON_MAX);
  Serial.printf("Mode: %s\n", simMode ? "SIMULATED track" : "WiFi geolocation");
  if (LOOPBACK_SELFTEST) Serial.println("*** LOOPBACK SELF-TEST: GPIO16 must be wired to GPIO17, FPGA disconnected ***");
  connectWifi();
  server.on("/", handleRoot);
  server.on("/data", handleData);
  server.begin();
}

void loop() {
  server.handleClient();     // web page
  handleButton();            // BOOT: short = locate now, long = switch mode
  readFpga();                // non-blocking UART reply decoder
  maintainWifi();

  if (simMode) {
    stepSimulation();
  } else {
    bool due    = !everRequested || millis() - lastLocateMs >= LOCATE_PERIOD_MS;
    bool manual = manualReq && millis() - lastLocateMs >= MANUAL_MIN_GAP_MS;
    if ((due || manual) && WiFi.status() == WL_CONNECTED && !scanning) { manualReq = false; scanWifi(); }
    checkScan();
  }
  sendToFpga();
  sendToDashboard();

  static uint32_t lastStatusPrint = 0;   // one summary line every 10 s
  if (millis() - lastStatusPrint >= 10000) {
    lastStatusPrint = millis();
    Serial.printf("[status] mode=%s fix=%s WiFi=%s FPGA=%s bytes_from_FPGA=%lu dashboard_ok=%lu\n",
                  simMode ? "sim" : "wifi", hasFix ? "yes" : "no",
                  WiFi.status() == WL_CONNECTED ? WiFi.localIP().toString().c_str() : "down",
                  fpgaOnline() ? "online" : "OFFLINE", (unsigned long)rxBytes, (unsigned long)dashOk);
  }
}
