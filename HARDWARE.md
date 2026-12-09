# Hardware shopping list and wiring

## Must have
| Item | Why | Notes |
|---|---|---|
| **GPS: u-blox NEO-6M module** (GY-NEO6MV2, with antenna) | animal location | 9600 baud NMEA (default). Runs on 3.3 V. |
| **WiFi: ESP32 DevKit V1** (ESP-WROOM-32, 30 or 38 pin) | wireless link to the dashboard | Get a micro-USB/USB-C **data** cable if you don't have one |
| **Jumper wires, female-to-female** (a set of 10-20) | Pmod ↔ modules | 5 wires are needed |

## Nice to have
| Item | Why |
|---|---|
| USB power bank (5 V, 2 A) + 2 cables | run the board and the ESP32 without a PC = a real wireless demo |
| Header pins + soldering | many GPS modules ship with the pins not soldered on |

## Alternatives (all work with this project)
| Instead of | You can use | Change needed |
|---|---|---|
| NEO-6M | **NEO-M8N** (faster, more accurate fix, GPS + GLONASS) | none |
| NEO-6M | **ATGM336H** (cheap, GPS + BeiDou) | none (sends `$GNRMC`) |
| NEO-6M | **Beitian BN-220 / BN-880** (drone GPS) | none if set to 9600 baud |
| NEO-6M | **Digilent Pmod GPS** | none, plugs straight into JA (pricier, mostly imported) |
| ESP32 DevKit | **ESP32-C3 SuperMini / ESP32-S3** | none (set FPGA_RX_PIN to a free GPIO) |
| ESP32 | **ESP8266 NodeMCU** | the firmware needs small changes (different WiFi library); ESP32 recommended |
| WiFi | **HC-05 Bluetooth** module | the dashboard's USB "Connect board" works over Bluetooth's COM port, but HC-05 must be set to 115200 baud with AT commands |
| WiFi | **LoRa (e.g. Reyax RYLR998 / Ai-Thinker Ra-02)**, two modules | km range like real collars; needs a receiver at the PC and new firmware. Good "future work" |

Avoid GPS modules with **5 V logic only**; the FPGA pins are 3.3 V. NEO-6M/M8N breakouts are fine.

## Wiring (Nexys A7 Pmod JA: top row pins 1-6, bottom row pins 7-12)
```
 GPS module            Nexys A7 Pmod JA           ESP32 DevKit
 ----------            ----------------           ------------
 VCC  ---------------- pin 6  (3.3 V)
 GND  ---------------- pin 5  (GND)
 TX   ---------------- pin 3  (FPGA E18)
 RX   (not connected)
                       pin 7  (FPGA D17) -------- GPIO16 (RX2)
                       pin 11 (GND) ------------- GND
                                                  USB  -> power bank / PC
```
Then: `fpga/README.md` (build, program, flash for battery use) and `esp32/README.md` (flash the ESP32).
