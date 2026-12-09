# Yala Wildlife Command - collar monitoring dashboard

A dashboard for wildlife authorities to monitor collared rare animals (Sri Lankan elephant, leopard and sloth bear) in real time.
Each collar classifies its animal's behaviour (**sleeping, resting, walking, running, fight/distress**) and the dashboard raises alerts
for **possible poaching (gunshot), fights, no movement (injury/death), leaving the protected area (village conflict), abnormal temperature,
low battery and offline collars**.

**COL-01 is real hardware:** the Nexys A7 FPGA board (accelerometer, microphone, temperature sensor, optional GPS), read over USB. The FPGA design is in **`fpga/`**, the WiFi bridge firmware in **`esp32/`**, and the shopping list and wiring in **`HARDWARE.md`**. The other 11 collars are simulated so the demo has a whole park to show.

## Run it

1. Install **Node.js 18 or newer** (https://nodejs.org).
2. In this folder:
   ```
   npm install
   npm start
   ```
3. Open **http://localhost:3456** (or the address shown in the server window) in **Chrome or Edge** (needed for the USB board connection).

| Login | Password | Role |
|---|---|---|
| `admin` | `admin123` | Park warden: everything, plus register collars/animals and demo scenarios |
| `ranger1` / `ranger2` / `ranger3` | `ranger123` | Ranger: monitor, acknowledge, assign and resolve alerts |

`npm run reset-db` wipes the database and re-creates the demo data.

## Pages

- **Overview**: live map of the park (satellite/map, protected-area boundary, villages, ranger stations), the animal list and active alerts.
- **Animal page**: live behaviour, 24-hour behaviour timeline, time spent per state, live motion/sound/temperature graphs, location, collar health, field notes and alert history.
- **Alerts**: full log with filters; acknowledge, assign a ranger and resolve with notes. New critical/high alerts pop up with a sound on every logged-in screen.
- **Collars**: connect the real board, collar health table, assign collars to animals, register collars/animals, and fire demo scenarios (admin).

## Connect the real collar (Nexys A7)

1. Build and program the collar bitstream: see **`fpga/README.md`** (two commands in Vivado's Tcl console).
2. Optional: plug a GPS module into Pmod JA (TX → pin 3). Without one, the collar works and shows "GPS searching".
3. Close anything else using the COM port (e.g. the old SmartDesk `dashboard.html`).
4. **Collars** page → **Connect board** → choose the *USB Serial Port*.
5. Shake the board: Raja (COL-01) changes behaviour on the map, and his page shows live motion, sound and temperature graphs.

The PC acts as the base station: the browser reads the UART and forwards every frame to the server (`POST /api/ingest`).

**Wireless:** an ESP32 wired to Pmod JA pin 7 posts the same frames over WiFi to `POST /api/collar/ingest`, using the
collar key shown on the Collars page. Setup is in `esp32/README.md`. USB and WiFi can run at the same time.

### Collar protocol (115200 8N1)

| Format | Bytes | Meaning |
|---|---|---|
| **Collar frame** (`fpga/` bitstream) | `A6 id state eHi eLo sound temp flags latDeg latMin(3) lonDeg lonMin(3) chk` | state 0 rest, 1 walk, 2 sleep, 3 run, 4 fight · energy 16-bit · sound 0-255 · temp = byte/4 + 10 °C · flags b0 gunshot, b1 distress call, b2 GPS fix, b3 south, b4 west, b5 temp valid · position = deg + min/600000 · chk = XOR of bytes 1-15 |
| Short frame | `A5 id state eHi eLo sound temp flags chk` | same fields without GPS · chk = XOR of bytes 1-7 |
| Legacy (old SmartDesk bitstream) | 1 ASCII letter | `I` rest · `W` walk · `S` sleep · `F` run |

## Settings (environment variables)

| Variable | Default | |
|---|---|---|
| `PORT` | 3456 | web port (moves to the next free port if busy) |
| `OFFLINE_SEC` | 90 | collar counted offline after this many seconds without a report |
| `NO_MOVEMENT_MIN` | 3 | "no movement" alert after this many minutes of zero motion (demo value; ~6 h in real use) |
| `SIM_EVENTS` | 1 | set to `0` to stop automatic demo scenarios (fights, gunshots, incursions) every 2.5-5 min |

## How it's built

- **Server:** Node.js + Express, SQLite database (`data/wildlife.db`, via sql.js so nothing needs compiling on Windows), JWT logins with roles, live updates with Server-Sent Events.
- **Alert rules:** `server/telemetry.js`. **Simulated collars:** `server/simulator.js` (species day/night rhythms, time-compressed). **Demo data:** `server/seed.js`.
- **Front end:** plain HTML/CSS/JS modules (no build step), Leaflet maps, Web Serial for the USB board.

## Limitations (prototype)

- 11 of the 12 collars are simulated, and the park boundary is a simplified outline. The real board's location comes from the plug-in GPS module; without one it stays at Raja's home position.
- Map tiles need an internet connection; everything else runs offline.
- Real deployment would replace USB with long-range radio (LoRa / satellite), add GPS and a battery-powered low-power collar.
