// ============================================================================
// Collar WiFi bridge - ESP32 (DevKit V1 / WROOM-32, also ESP32-C3 / S3)
//
// Reads the 17-byte telemetry frames that the Nexys A7 collar sends every 1.6 s
// and posts them over WiFi to the Wildlife Authority Dashboard (POST /api/collar/ingest).
// If WiFi or the server is down, up to 60 frames (~1.5 min) are kept and sent later.
//
// Wiring:  Nexys A7 Pmod JA pin 7  ->  ESP32 GPIO16   (FPGA TX -> ESP32 RX)
//          Nexys A7 Pmod JA pin 11 ->  ESP32 GND      (common ground - required)
//          Power the ESP32 from its own USB port (power bank or PC).
//
// Arduino IDE: Boards Manager -> install "esp32 by Espressif Systems",
//              board "ESP32 Dev Module" (or your ESP32 board), then Upload.
//              Open Serial Monitor at 115200 to see what it is doing.
// ============================================================================
#include <WiFi.h>
#include <HTTPClient.h>
#include "frame_parser.h"

// ======== SETTINGS: copy these from the dashboard (Collars page -> WiFi collar setup) ========
const char* WIFI_SSID  = "your-wifi-name";
const char* WIFI_PASS  = "your-wifi-password";
const char* SERVER_URL = "http://10.86.2.31:3456";   // laptop's Wi-Fi address (not 192.168.56.1)
const char* COLLAR_KEY = "M09pfqRCh7mD";
const char* DEVICE_ID  = "COL-01";
// ============================================================================================

const int FPGA_RX_PIN = 16;          // GPIO the FPGA's ESP_TXD (JA pin 7) is wired to
const int LED_PIN     = 2;           // on-board LED on most ESP32 DevKit boards (-1 = none)
const int QMAX        = 60;          // frames kept while offline
const int BATCH       = 20;          // frames per HTTP request

HardwareSerial FpgaSerial(1);
FrameParser parser;
char queue[QMAX][2 * FrameParser::MAX_LEN + 1];
int qHead = 0, qCount = 0;
unsigned long lastWifiTry = 0, lastSend = 0, lastStatus = 0;
uint32_t sentOk = 0, dropped = 0;

void led(bool on) { if (LED_PIN >= 0) digitalWrite(LED_PIN, on ? HIGH : LOW); }

void enqueue(const uint8_t* f, int len) {
  if (qCount == QMAX) { qHead = (qHead + 1) % QMAX; qCount--; dropped++; }   // drop the oldest
  FrameParser::toHex(f, len, queue[(qHead + qCount) % QMAX]);
  qCount++;
}

void connectWifi() {
  Serial.printf("WiFi: connecting to \"%s\"...\n", WIFI_SSID);
  WiFi.disconnect();
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  lastWifiTry = millis();
}

// POST up to BATCH queued frames. Returns true if the server accepted them.
bool sendBatch() {
  int n = qCount < BATCH ? qCount : BATCH;
  String body; body.reserve(64 + n * 40);
  body += "{\"device_id\":\""; body += DEVICE_ID; body += "\",\"frames\":[";
  for (int i = 0; i < n; i++) {
    if (i) body += ',';
    body += '"'; body += queue[(qHead + i) % QMAX]; body += '"';
  }
  body += "]}";

  HTTPClient http;
  http.setTimeout(4000);
  if (!http.begin(String(SERVER_URL) + "/api/collar/ingest")) { Serial.println("HTTP: bad SERVER_URL"); return false; }
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Collar-Key", COLLAR_KEY);
  int code = http.POST(body);
  String reply = code > 0 ? http.getString() : String(http.errorToString(code));
  http.end();

  if (code == 200) {
    qHead = (qHead + n) % QMAX; qCount -= n; sentOk += n;
    Serial.printf("sent %d frame(s) -> %s\n", n, reply.c_str());
    return true;
  }
  Serial.printf("HTTP %d: %s\n", code, reply.c_str());
  if (code == 401) Serial.println("  -> wrong COLLAR_KEY: copy it again from the dashboard");
  if (code == 404) Serial.println("  -> wrong DEVICE_ID, or the server is too old");
  if (code < 0)    Serial.println("  -> server not reachable: check SERVER_URL, same WiFi, Windows firewall");
  if (code == 400 || code == 404) { qHead = (qHead + n) % QMAX; qCount -= n; dropped += n; }   // will never succeed
  return false;
}

void setup() {
  Serial.begin(115200);
  delay(300);
  Serial.println("\n=== Collar WiFi bridge ===");
  if (LED_PIN >= 0) pinMode(LED_PIN, OUTPUT);
  FpgaSerial.setRxBufferSize(1024);
  FpgaSerial.begin(115200, SERIAL_8N1, FPGA_RX_PIN, -1);        // receive only
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  connectWifi();
}

void loop() {
  // 1. read frames from the FPGA
  uint8_t f[FrameParser::MAX_LEN];
  while (FpgaSerial.available()) {
    int len = parser.push((uint8_t)FpgaSerial.read(), f);
    if (len) enqueue(f, len);
  }

  bool online = WiFi.status() == WL_CONNECTED;

  // 2. keep WiFi up
  if (!online && millis() - lastWifiTry > 10000) connectWifi();

  // 3. send queued frames (at most ~3 requests per second)
  if (online && qCount > 0 && millis() - lastSend > 300) {
    lastSend = millis();
    bool ok = sendBatch();
    if (ok) { led(false); delay(30); }
  }

  // 4. LED: on = WiFi connected, slow blink = connecting
  led(online || ((millis() / 500) % 2));

  // 5. status every 10 s
  if (millis() - lastStatus > 10000) {
    lastStatus = millis();
    Serial.printf("[status] WiFi %s%s | frames from FPGA ok=%lu bad=%lu | sent=%lu queued=%d dropped=%lu\n",
                  online ? "connected, IP " : "NOT connected",
                  online ? WiFi.localIP().toString().c_str() : "",
                  (unsigned long)parser.good, (unsigned long)parser.bad, (unsigned long)sentOk, qCount, (unsigned long)dropped);
    if (parser.good == 0) Serial.println("  no frames from the FPGA yet: check JA pin 7 -> GPIO16, GND, and that the board runs the collar bitstream");
  }
}
