# Wildlife collar - FPGA design (Digilent Nexys A7-100T)

The Nexys A7 plays the role of the animal's collar. It uses the sensors that are already on the board, plus an optional GPS module:

| Sensor | On the board? | Module | What it gives |
|---|---|---|---|
| ADXL362 accelerometer | yes | `adxl362_reader.v` → `behaviour_core.v` | behaviour every 1.6 s: rest, walk, sleep, run, fight |
| PDM microphone | yes | `pdm_audio.v` | sound level, loud/distress calls, gunshot-like bangs |
| ADT7420 temperature | yes | `adt7420_reader.v` | collar temperature (0.0625 °C steps) |
| GPS (u-blox NEO-6M/M8N or Digilent Pmod GPS) | **plug-in, optional** | `uart_rx.v` (9600) → `nmea_rmc_parser.v` | latitude / longitude, fix status |

`frame_tx.v` sends everything to the PC as one 17-byte frame per window over the micro-USB UART (115200 8N1).
The same frames also go out on **Pmod JA pin 7** for a WiFi module (ESP32, see `../esp32/`).
`collar_top.v` connects it all. Without a GPS or WiFi module everything else works, and the frames say "no fix".

## Pmod JA pin map

Looking at the JA connector: the top row is pins 1-6 and the bottom row is pins 7-12 (pin 1 is marked on the board).

| JA pin | Use |
|---|---|
| 3 | ← GPS TX |
| 5 / 6 | GPS GND / GPS VCC (3.3 V) |
| 7 | → ESP32 GPIO16 (RX) |
| 11 | ESP32 GND |

## Connecting a GPS module (Pmod port JA, top row)

| GPS module pin | Nexys A7 Pmod JA pin |
|---|---|
| VCC (3.3 V) | pin 6 (VCC) |
| GND | pin 5 (GND) |
| **TX** | **pin 3** (FPGA pin E18) |
| RX | pin 2 (not used, optional) |

The **Digilent Pmod GPS** plugs straight into JA, top row, because its TX is already on pin 3.
For a NEO-6M breakout, use 4 jumper wires as above and check that the module runs on 3.3 V
(most breakouts have a regulator, so 3.3 V works).
The module must send NMEA at **9600 baud**, which is the factory default. It needs a view of the sky:
indoors it usually gets no fix. The first fix can take 30 s to a few minutes.
LD14 blinks while GPS data is arriving; LD15 and the green RGB LED light when it has a fix.

## Connecting the WiFi module (ESP32)

| ESP32 pin | Nexys A7 |
|---|---|
| GPIO16 (RX2) | Pmod JA **pin 7** |
| GND | Pmod JA **pin 11** (GND) |
| 5V / USB | its own USB cable (power bank or PC). Do not power it from the Pmod. |

Firmware and setup: `../esp32/README.md`. The ESP32 only listens, so nothing goes back into the FPGA.

## LEDs

| LED | Meaning |
|---|---|
| LD0 / LD1 / LD2 / LD3 / LD4 | rest / walk / sleep / run / fight |
| LD8 | loud sound (call, shout, clap) |
| LD9 | gunshot-like bang detected (held 3 s) |
| LD13 | temperature sensor answering |
| LD14 | GPS data arriving |
| LD15 | GPS fix |
| RGB LED16 | red = fight or gunshot, green = GPS fix, blue flash = frame sent |

CPU RESET is the reset button.

## Build and program (Vivado)

In Vivado's **Tcl Console**:
```
source C:/Users/User/source/wildlife-monitor/fpga/build.tcl
source C:/Users/User/source/wildlife-monitor/fpga/program.tcl
```
`build.tcl` creates the project in `fpga/vivado_build`, builds the bitstream and prints the timing slack (WNS must be ≥ 0).
`program.tcl` loads it into the board over USB. It's lost when the power goes off.

**Battery / wireless demo:** run `program_flash.tcl` once and set jumper **JP1 (MODE) to QSPI**. The board then loads the
collar design from its own flash at every power-up. Power it from a USB power bank on the micro-USB port, with the
JP3 (POWER) jumper on USB. Together with the ESP32 there is then no cable to the PC at all.

Then open the dashboard → **Collars** → **Connect board**.

## Try it

- **Behaviour:** board still → REST, then SLEEP after 10 min. Gentle swinging → WALK, hard shaking → RUN.
- **Fight:** shake hard **and** shout or clap loudly near the board (look for the small "MIC" label on the board to find the microphone) → FIGHT.
- **Gunshot:** in a quiet room, one sharp loud clap or bang right next to the mic → gunshot flag → POACHING alert.
- **No movement:** leave the board completely untouched for 3 min → NO_MOVEMENT alert (demo setting).

## Tuning

The thresholds are parameters. The dashboard's live motion, sound and temperature graphs show the real values to tune against.

| What | Where | Default |
|---|---|---|
| still / walk / run energy | `behaviour_core` `T_STILL` / `T_WALK` / `T_RUN` | 60 / 250 / 1200 |
| time to SLEEP | `collar_top` `SLEEP_WINDOWS` | 375 windows = 10 min |
| loud sound | `collar_top` `MIC_LOUD_TH` | 4000 (sound byte ≈ 31) |
| gunshot | `pdm_audio` `CLIP_TH`, `collar_top` `MIC_SHOT_MIN`, `MIC_BG_QUIET` | 40 (62 % of max), 12 samples (0.6 ms) in any 13 ms sliding window, 2000 |
| distress call | `collar_top` `DISTRESS_BLOCKS` | 30 loud blocks (~0.4 s) per window |
| collar ID | `collar_top` `COLLAR_ID` | 1 (→ COL-01) |

## Verification

`sh run_tests.sh` (Icarus Verilog + Python 3) runs every test:

- **behaviour_core:** bit-exact against a Python model on 5 data sets (2,587 windows, all 5 states, thresholds, sleep timeout, noise).
- **pdm_audio:** simulated sigma-delta microphone. A quiet forest gives no events. A gradual loud call gives loud but no gunshot. A 13 ms bang, a 2 ms bang and a 1.2 ms bang split across two blocks each give exactly one gunshot.
- **adt7420_reader:** behavioural ADT7420 I2C slave. Checks +25.5, −5.25, +75.0 and +28.5625 °C, and that an absent sensor gives valid = 0.
- **nmea_rmc_parser** through `uart_rx`:
  - GPRMC/GNRMC sentences, north/south/east/west, and short fractions.
  - Ignores GGA sentences, and rejects a bad or missing checksum.
  - Handles a lost fix and an unplugged GPS (timeout).
- **collar_top end to end:** fake accelerometer, mic, temperature sensor and GPS, with the UART output decoded.
  - 97 frames with 0 checksum errors.
  - Behaviour identical to the model.
  - FIGHT with distress flag, exactly one gunshot flag.
  - Temperature code 62 (25.5 °C), and GPS 6°23.4056'N 81°25.2189'E after the fix.

## Limits (be honest in the report)

- The thresholds come from simulation, not from real animal data, so tune them on the real board.
- The gunshot detector finds *sudden near-clipping bangs after quiet*. A loud clap counts too. Telling real gunshots apart needs a trained classifier.
- The sensors are on a desk board, not a sealed, battery-powered collar. A real collar would add long-range radio (LoRa/satellite) instead of USB.
