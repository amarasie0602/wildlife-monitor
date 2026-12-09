/* ============================================================================
   WildGuard: FPGA-Based Smart Collar for Rare Species Monitoring and Anti-Poaching
   ESP32 "full collar" sketch = FPGA status + location, both over WiFi

   What this sketch does
     1. Reads the FPGA collar's status packets (behaviour, sound, temperature,
        gunshot flag) from Pmod JA pin 7 and forwards them to the dashboard
        -> live behaviour + gunshot / fight / temperature alerts.
     2. Finds the collar's position WITHOUT GPS: scans nearby WiFi networks and asks
        Unwired Labs where they are (every 60 s, or press BOOT). With no API token it
        walks a simulated route instead (hold BOOT 2 s to switch any time).
        -> Raja moves on the dashboard map, with an accuracy circle, a safe-zone box
           and a geofence alert when he leaves it.
     3. Serves its own small live page on http://wildguard.local/

   Works with the collar bitstream that is ALREADY on the Nexys A7 (no FPGA change).

   Board:   ESP32 Dev Module (ESP-WROOM-32), Arduino IDE + "esp32 by Espressif Systems"
   Library: none extra
   Wiring:  Nexys A7 Pmod JA pin 7  ->  ESP32 GPIO16      (FPGA TX -> ESP32 RX)
            Nexys A7 Pmod JA pin 11 --  ESP32 GND
            No power wires: each board is powered from its own USB cable.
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
const char* WIFI_SSID     = "your-wifi-name";         // 2.4 GHz network the LAPTOP is also on
const char* WIFI_PASS     = "your-wifi-password";
const char* UNWIRED_TOKEN = "your-unwired-labs-token"; // optional; leave as is = simulated route
const char* UNWIRED_URL   = "https://ap1.unwiredlabs.com/v2/process.php";   // ap1 = Asia Pacific

// ======================== 2. LAPTOP DASHBOARD ================================
// Dashboard -> Collars page -> WiFi collar setup shows the laptop address and the key.
const char* SERVER_URL = "http://10.86.2.31:3456";      // the LAPTOP's IP + port (not localhost)
const char* COLLAR_KEY = "M09pfqRCh7mD";
const char* DEVICE_ID  = "COL-01";                      // Raja's collar

// ============================ 3. SAFE ZONE ===================================
// AUTO_ZONE = true : the zone is a square of +-ZONE_HALF_M metres around the FIRST real
//                    WiFi fix (good for a demo anywhere: walk away from it to trigger an alert).
// AUTO_ZONE = false: the fixed box below (degrees x 100000).
// The simulated route always uses the fixed box and walks out of it and back.
const bool    AUTO_ZONE   = true;
const int     ZONE_HALF_M = 150;
const int32_t LAT_MIN = 607500, LAT_MAX = 607900;     // fixed box (also the simulated route)
const int32_t LON_MIN = 8017500, LON_MAX = 8018000;

// ============================ pins and timing ================================
const int      FPGA_RX_PIN      = 16;      // <- Pmod JA pin 7 (FPGA ESP_TXD), 115200 baud
const int      LED_PIN          = 2;       // on-board blue LED (-1 = none)
const int      BOOT_PIN         = 0;       // BOOT button: short = locate now, hold 2 s = sim/WiFi
const uint32_t LOCATE_PERIOD_MS = 60000;   // WiFi-location request every 60 s (free tier ~100/day)
const uint32_t MANUAL_GAP_MS    = 10000;
const uint32_t SIM_STEP_MS      = 3000;    // simulated route: one step every 3 s (~1 min loop)
const uint32_t POS_PERIOD_MS    = 2000;    // position to the dashboard every 2 s
const uint32_t FRAME_GAP_MS     = 300;     // frames to the dashboard at most ~3 times a second
const uint32_t FPGA_TIMEOUT_MS  = 3000;    // "FPGA online" = a valid packet in the last 3 s
const uint32_t LONG_PRESS_MS    = 2000;
const int      MAX_APS          = 10;      // strongest networks sent to the API (API max 15)
const int      SIM_POINTS       = 20;
const int      QMAX             = 60;      // FPGA packets kept while the laptop is unreachable
const int      BATCH            = 20;      // packets per HTTP request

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

// ================================ state ======================================
HardwareSerial& FPGA = Serial2;
WebServer server(80);
FrameParser parser;

bool simMode = strncmp(UNWIRED_TOKEN, "your-", 5) == 0;     // no token yet -> simulated route
int32_t zone[4] = {LAT_MIN, LAT_MAX, LON_MIN, LON_MAX};
bool    zoneFromFix = false;

// position (degrees x 100000)
bool     hasFix = false, locOk = false;
int32_t  curLat = 0, curLon = 0;
float    accuracyM = 0;
String   lastError = "";
uint32_t lastFixMs = 0, requestsSinceBoot = 0;
bool     scanning = false, manualReq = false, everRequested = false;
uint32_t lastLocateMs = 0;
int32_t  simLat[SIM_POINTS], simLon[SIM_POINTS];
int      simIdx = 0;
uint32_t lastSimMs = 0;

// FPGA packets
char     queue[QMAX][2 * FrameParser::MAX_LEN + 1];
int      qHead = 0, qCount = 0;
uint32_t lastPacketMs = 0, dropped = 0;
bool     gotPacket = false;
CollarReading reading = {0, 0, 0, false, false, false, false};
uint32_t lastGunshotMs = 0;

// dashboard
uint32_t nextPosMs = 0, nextFrameMs = 0, backoffUntil = 0;
uint32_t posOk = 0, framesSent = 0, dashFail = 0;
int      lastHttp = 0;

// button / WiFi
bool     btnDown = false, longDone = false;
uint32_t btnSinceMs = 0, lastWifiRetryMs = 0;

void requestLocation(const String& body);   // defined below

void led(bool on) { if (LED_PIN >= 0) digitalWrite(LED_PIN, on ? HIGH : LOW); }
bool fpgaOnline() { return gotPacket && millis() - lastPacketMs <= FPGA_TIMEOUT_MS; }

// ============================ WiFi connection ================================
void connectWifi() {
  Serial.printf("WiFi: connecting to \"%s\"", WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  uint32_t t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < 20000) {
    delay(250); Serial.print('.');
    while (FPGA.available()) FPGA.read();          // don't let old packets pile up
  }
  Serial.println();
  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("WiFi: connected, ESP32 page: http://%s/  (or http://wildguard.local/)\n",
                  WiFi.localIP().toString().c_str());
    if (MDNS.begin("wildguard")) MDNS.addService("http", "tcp", 80);
  } else {
    Serial.println("WiFi: NOT connected (wrong name/password? 5 GHz-only network?). Will keep retrying.");
  }
}

void maintainWifi() {
  if (WiFi.status() == WL_CONNECTED) return;
  if (millis() - lastWifiRetryMs < 10000) return;
  lastWifiRetryMs = millis();
  Serial.println("WiFi: lost - reconnecting...");
  WiFi.reconnect();
}

// =========================== FPGA packets in =================================
void readFpga() {
  uint8_t f[FrameParser::MAX_LEN];
  while (FPGA.available()) {
    int len = parser.push((uint8_t)FPGA.read(), f);
    if (!len) continue;
    gotPacket = true; lastPacketMs = millis();
    reading = decodeReading(f, len);
    if (reading.gunshot) { lastGunshotMs = millis(); Serial.println("FPGA: GUNSHOT flag!"); }
    if (qCount == QMAX) { qHead = (qHead + 1) % QMAX; qCount--; dropped++; }   // drop the oldest
    toHex(f, len, queue[(qHead + qCount) % QMAX]);
    qCount++;
  }
}

// ============================ WiFi geolocation ===============================
void scanWifi() {
  if (scanning || WiFi.status() != WL_CONNECTED) return;
  WiFi.scanNetworks(true /*async*/, false);
  scanning = true; lastLocateMs = millis(); everRequested = true;
  Serial.println("Scan: started");
}

void checkScan() {
  if (!scanning) return;
  int n = WiFi.scanComplete();
  if (n == WIFI_SCAN_RUNNING) return;
  scanning = false;
  if (n < 0) { locOk = false; lastError = "WiFi scan failed"; return; }
  String own = WiFi.BSSIDstr();                    // our own router / hotspot: exclude it
  int rssi[64]; bool excluded[64]; int m = n < 64 ? n : 64;
  for (int i = 0; i < m; i++) { rssi[i] = WiFi.RSSI(i); excluded[i] = WiFi.BSSIDstr(i).equalsIgnoreCase(own); }
  int idx[MAX_APS];
  int k = pickStrongest(rssi, excluded, m, idx, MAX_APS);
  Serial.printf("Scan: %d networks, sending the %d strongest\n", n, k);
  String body = String("{\"token\":\"") + UNWIRED_TOKEN + "\",\"wifi\":[";
  for (int j = 0; j < k; j++) {
    if (j) body += ',';
    body += "{\"bssid\":\"" + WiFi.BSSIDstr(idx[j]) + "\",\"signal\":" + String(rssi[idx[j]]) + "}";
  }
  body += "]}";
  WiFi.scanDelete();
  if (k == 0) { locOk = false; lastError = "no WiFi networks nearby"; return; }
  requestLocation(body);
}

void requestLocation(const String& body) {
  WiFiClientSecure tls;
  tls.setInsecure();   // DEMO-ONLY: skips certificate checking (a product must pin the root cert)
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
    lastError = code > 0 ? "HTTP " + String(code) : "no internet / API unreachable";
    Serial.printf("API: %s\n", lastError.c_str());
    return;
  }
  char status[16] = "?", message[96] = "";
  jsonText(reply.c_str(), "status", status, sizeof status);
  jsonText(reply.c_str(), "message", message, sizeof message);
  double lat = 0, lon = 0, acc = 0;
  if (strcmp(status, "ok") != 0 || !jsonNumber(reply.c_str(), "lat", lat) || !jsonNumber(reply.c_str(), "lon", lon)) {
    locOk = false;
    lastError = String("API: ") + (message[0] ? message : "error");
    Serial.printf("API: status=%s message=%s\n", status, message);
    return;                                         // keep the last good position
  }
  jsonNumber(reply.c_str(), "accuracy", acc);
  accuracyM = acc;
  curLat = toE5(lat); curLon = toE5(lon);
  hasFix = true; locOk = true; lastError = ""; lastFixMs = millis();
  if (AUTO_ZONE && !zoneFromFix) {
    zoneAround(curLat, curLon, ZONE_HALF_M, zone);
    zoneFromFix = true;
    Serial.printf("Zone: +-%d m around the first fix\n", ZONE_HALF_M);
  }
  Serial.printf("API: ok  lat=%.6f lon=%.6f  +-%.0f m  (%s zone)\n", lat, lon, accuracyM,
                insideZone(curLat, curLon, zone) ? "inside" : "OUTSIDE");
}

void startSim() {
  int32_t box[4] = {LAT_MIN, LAT_MAX, LON_MIN, LON_MAX};
  memcpy(zone, box, sizeof box); zoneFromFix = false;
  buildSimTrack(zone, simLat, simLon, SIM_POINTS);
  simIdx = 0; lastSimMs = 0;
}

void stepSimulation() {
  if (lastSimMs && millis() - lastSimMs < SIM_STEP_MS) return;
  lastSimMs = millis();
  curLat = simLat[simIdx]; curLon = simLon[simIdx];
  accuracyM = 15; hasFix = true; locOk = true; lastError = ""; lastFixMs = millis();
  simIdx = (simIdx + 1) % SIM_POINTS;
}

// ============================ to the dashboard ===============================
// Plain HTTP on the local network. If the laptop can't be reached, back off 10 s
// so the FPGA packets keep being read (they are queued meanwhile).
int post(const char* path, const String& body, String* reply) {
  HTTPClient http;
  http.setConnectTimeout(1500);
  http.setTimeout(2000);
  if (!http.begin(String(SERVER_URL) + path)) return -100;
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Collar-Key", COLLAR_KEY);
  int code = http.POST(body);
  if (reply) *reply = code > 0 ? http.getString() : "";
  http.end();
  lastHttp = code;
  if (code == 200) { dashFail = 0; return code; }
  if (dashFail++ % 10 == 0)
    Serial.printf("Dashboard %s: HTTP %d%s\n", path, code,
                  code == 401 ? " - wrong COLLAR_KEY (copy it again from the dashboard)" :
                  code == 404 ? " - unknown DEVICE_ID, or the OLD server is still running" :
                  code < 0    ? " - laptop not reachable (SERVER_URL? same WiFi? Windows firewall?)" : "");
  if (code < 0) backoffUntil = millis() + 10000;
  return code;
}

void sendFrames() {
  if (qCount == 0 || (int32_t)(millis() - nextFrameMs) < 0) return;
  nextFrameMs = millis() + FRAME_GAP_MS;
  int n = qCount < BATCH ? qCount : BATCH;
  String body; body.reserve(64 + n * 40);
  body += "{\"device_id\":\""; body += DEVICE_ID; body += "\",\"frames\":[";
  for (int i = 0; i < n; i++) {
    if (i) body += ',';
    body += '"'; body += queue[(qHead + i) % QMAX]; body += '"';
  }
  body += "]}";
  int code = post("/api/collar/ingest", body, nullptr);
  if (code == 200) {
    if (framesSent == 0) Serial.println("Dashboard: FPGA packets arriving at the dashboard");
    framesSent += n;
  }
  if (code == 200 || code == 400 || code == 404) { qHead = (qHead + n) % QMAX; qCount -= n; }  // done / never will work
}

void sendPosition() {
  if (!hasFix || (int32_t)(millis() - nextPosMs) < 0) return;
  nextPosMs = millis() + POS_PERIOD_MS;
  char body[300];
  snprintf(body, sizeof body,
    "{\"device_id\":\"%s\",\"lat\":%.5f,\"lon\":%.5f,\"accuracy\":%.0f,\"source\":\"%s\","
    "\"fence\":[%.5f,%.5f,%.5f,%.5f]}",
    DEVICE_ID, curLat / 100000.0, curLon / 100000.0, accuracyM, simMode ? "sim" : "wifi",
    zone[0] / 100000.0, zone[1] / 100000.0, zone[2] / 100000.0, zone[3] / 100000.0);
  if (post("/api/collar/position", String(body), nullptr) == 200 && posOk++ == 0)
    Serial.println("Dashboard: position arriving at the dashboard (Raja moves on the map)");
}

void sendToDashboard() {
  if (WiFi.status() != WL_CONNECTED || scanning) return;
  if ((int32_t)(millis() - backoffUntil) < 0) return;
  sendFrames();
  sendPosition();
}

// ================================ button =====================================
void handleButton() {
  bool down = digitalRead(BOOT_PIN) == LOW;
  if (down && !btnDown) { btnDown = true; btnSinceMs = millis(); longDone = false; }
  if (down && btnDown && !longDone && millis() - btnSinceMs >= LONG_PRESS_MS) {
    longDone = true;
    simMode = !simMode;
    if (simMode) startSim();
    else { hasFix = false; manualReq = true; zoneFromFix = false; }
    Serial.printf("Mode: %s\n", simMode ? "SIMULATED route" : "WiFi geolocation");
  }
  if (!down && btnDown) {
    btnDown = false;
    if (!longDone && millis() - btnSinceMs > 50 && !simMode) { manualReq = true; Serial.println("Button: locate now"); }
  }
}

// ============================== ESP32's own page =============================
const char PAGE[] PROGMEM = R"rawliteral(<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>WildGuard collar</title>
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css">
<script src="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js"></script>
<style>
 body{margin:0;font:15px system-ui,sans-serif;background:#0f1a14;color:#e6efe9}
 header{padding:10px 14px;background:#132219;border-bottom:1px solid #24402e} h1{font-size:17px;margin:0}
 #cards{display:flex;flex-wrap:wrap;gap:8px;padding:10px 14px}
 .c{background:#132219;border:1px solid #24402e;border-radius:8px;padding:6px 12px;min-width:90px}
 .c b{display:block;font-size:19px} .c span{font-size:12px;color:#9fb5a8}
 .bad{color:#f87171}.ok{color:#4ade80} #map{height:calc(100vh - 170px)}
 #info{padding:0 14px 8px;color:#9fb5a8;font-size:13px}
</style></head><body>
<header><h1>WildGuard &mdash; collar COL-01</h1></header>
<div id="cards"></div><div id="info">Waiting for data&hellip;</div><div id="map"></div>
<script>
const map=L.map('map').setView([0,0],2);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'&copy; OpenStreetMap'}).addTo(map);
let box=null,boxKey='',mk=null,acc=null,trail=L.polyline([],{color:'#9ca3af',weight:3}).addTo(map),last='';
const card=(k,v,cls)=>`<div class="c"><span>${k}</span><b class="${cls||''}">${v}</b></div>`;
async function tick(){
  try{
    const d=await (await fetch('/data',{cache:'no-store'})).json();
    const z=d.zone, zk=z.join(',');
    if(zk!==boxKey){ if(box)map.removeLayer(box); box=L.rectangle([[z[0],z[2]],[z[1],z[3]]],{color:'#22c55e',weight:2,fillOpacity:.08}).addTo(map); map.fitBounds(box.getBounds().pad(1.5)); boxKey=zk; }
    if(d.has_fix){
      const p=[d.lat,d.lon], c=d.inside?'#22c55e':'#ef4444';
      if(!mk){ mk=L.circleMarker(p,{radius:9,weight:2,color:'#fff',fillColor:c,fillOpacity:1}).addTo(map); acc=L.circle(p,{radius:d.accuracy,weight:1,fillOpacity:.12}).addTo(map); }
      mk.setLatLng(p).setStyle({fillColor:c}); acc.setLatLng(p).setRadius(Math.max(d.accuracy,1)).setStyle({color:c});
      const k=p.join(','); if(k!==last){trail.addLatLng(p);last=k;}
    }
    document.getElementById('cards').innerHTML=
      card('FPGA',d.fpga_online?'online':'OFFLINE',d.fpga_online?'ok':'bad')+
      card('Behaviour',d.fpga_online?d.state:'-')+
      card('Sound',d.fpga_online?d.sound:'-')+
      card('Temp',d.fpga_online&&d.temp_ok?d.temp.toFixed(1)+' &deg;C':'-')+
      card('Gunshot',d.gunshot_age_s>=0&&d.gunshot_age_s<30?d.gunshot_age_s+' s ago':'none',d.gunshot_age_s>=0&&d.gunshot_age_s<30?'bad':'')+
      card('Zone',!d.has_fix?'-':d.inside?'inside':'OUTSIDE',d.inside?'ok':'bad')+
      card('Dashboard',d.http===200?'sending':'HTTP '+d.http,d.http===200?'ok':'bad');
    document.getElementById('info').textContent='Location: '+(d.source==='sim'?'simulated route':'WiFi geolocation +-'+Math.round(d.accuracy)+' m')+
      (d.last_error?' (last request failed: '+d.last_error+')':'')+' | packets from FPGA ok='+d.good+' bad='+d.bad+' | sent to dashboard '+d.sent;
  }catch(e){ document.getElementById('info').textContent='ESP32 unreachable - is this device on the same WiFi?'; }
}
setInterval(tick,1000); tick();
</script></body></html>)rawliteral";

void handleRoot() { server.send_P(200, "text/html", PAGE); }

void handleData() {
  String err = lastError; err.replace("\\", "/"); err.replace("\"", "'");
  char buf[700];
  snprintf(buf, sizeof buf,
    "{\"lat\":%.5f,\"lon\":%.5f,\"accuracy\":%.0f,\"source\":\"%s\",\"has_fix\":%s,\"inside\":%s,"
    "\"zone\":[%.5f,%.5f,%.5f,%.5f],\"fpga_online\":%s,\"state\":\"%s\",\"sound\":%d,\"temp\":%.2f,"
    "\"temp_ok\":%s,\"gunshot_age_s\":%ld,\"good\":%lu,\"bad\":%lu,\"sent\":%lu,\"http\":%d,\"last_error\":\"%s\"}",
    curLat / 100000.0, curLon / 100000.0, accuracyM, simMode ? "sim" : "wifi",
    hasFix ? "true" : "false", hasFix && insideZone(curLat, curLon, zone) ? "true" : "false",
    zone[0] / 100000.0, zone[1] / 100000.0, zone[2] / 100000.0, zone[3] / 100000.0,
    fpgaOnline() ? "true" : "false", stateName(reading.state), reading.sound, reading.temp,
    reading.tempOk ? "true" : "false", lastGunshotMs ? (long)((millis() - lastGunshotMs) / 1000) : -1L,
    (unsigned long)parser.good, (unsigned long)parser.bad, (unsigned long)framesSent, lastHttp, err.c_str());
  server.send(200, "application/json", buf);
}

// ============================== setup / loop =================================
void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println("\n=== WildGuard collar (FPGA status + WiFi location) ===");
  if (LED_PIN >= 0) pinMode(LED_PIN, OUTPUT);
  pinMode(BOOT_PIN, INPUT_PULLUP);
  FPGA.setRxBufferSize(2048);
  FPGA.begin(115200, SERIAL_8N1, FPGA_RX_PIN, -1);           // receive only
  if (simMode) startSim();
  Serial.printf("Location: %s\n", simMode ? "SIMULATED route (no Unwired Labs token)" : "WiFi geolocation");
  connectWifi();
  server.on("/", handleRoot);
  server.on("/data", handleData);
  server.begin();
}

void loop() {
  readFpga();
  server.handleClient();
  handleButton();
  maintainWifi();

  if (simMode) stepSimulation();
  else {
    bool due    = !everRequested || millis() - lastLocateMs >= LOCATE_PERIOD_MS;
    bool manual = manualReq && millis() - lastLocateMs >= MANUAL_GAP_MS;
    if ((due || manual) && WiFi.status() == WL_CONNECTED && !scanning) { manualReq = false; scanWifi(); }
    checkScan();
  }
  readFpga();
  sendToDashboard();

  bool online = WiFi.status() == WL_CONNECTED;               // LED: on = WiFi ok, blink = connecting
  led(online || ((millis() / 500) % 2));

  static uint32_t lastPrint = 0;                             // one summary line every 10 s
  if (millis() - lastPrint >= 10000) {
    lastPrint = millis();
    Serial.printf("[status] WiFi %s | FPGA %s (ok=%lu bad=%lu) state=%s | location %s %s | dashboard: packets=%lu positions=%lu last HTTP %d\n",
                  online ? WiFi.localIP().toString().c_str() : "DOWN",
                  fpgaOnline() ? "online" : "OFFLINE", (unsigned long)parser.good, (unsigned long)parser.bad,
                  stateName(reading.state), simMode ? "sim" : "wifi",
                  !hasFix ? "(no fix yet)" : insideZone(curLat, curLon, zone) ? "inside zone" : "OUTSIDE zone",
                  (unsigned long)framesSent, (unsigned long)posOk, lastHttp);
    if (parser.good == 0) Serial.println("  no packets from the FPGA: check JA pin 7 -> GPIO16, GND -> JA pin 11, collar bitstream on the board");
  }
}
