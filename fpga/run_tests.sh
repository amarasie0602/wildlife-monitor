#!/bin/sh
# Run every simulation test (needs Icarus Verilog + Python 3).  sh run_tests.sh
set -e
cd "$(dirname "$0")"; mkdir -p sim/build build
python3 sim/beh_model.py >/dev/null
iverilog -g2005 -o build/beh.vvp tb/tb_behaviour.v rtl/behaviour_core.v
for s in day edge rand1 rand2 rand3; do vvp -n build/beh.vvp +hex=sim/build/beh_$s.hex +out=sim/build/beh_$s.rtl >/dev/null; python3 sim/check.py beh_$s; done
iverilog -g2005 -o build/pdm.vvp tb/tb_pdm.v rtl/pdm_audio.v && vvp -n build/pdm.vvp | grep -E "pulses|tb_pdm"
iverilog -g2005 -o build/i2c.vvp tb/tb_i2c.v rtl/adt7420_reader.v && vvp -n build/i2c.vvp | grep -E "^ok|FAIL|tb_i2c"
python3 sim/gen_nmea.py >/dev/null
iverilog -g2005 -o build/nmea.vvp tb/tb_nmea.v rtl/uart_rx.v rtl/nmea_rmc_parser.v && vvp -n build/nmea.vvp | grep timeout; python3 sim/check.py nmea
ARGS=$(python3 sim/check_collar.py gen)
iverilog -g2005 -o build/collar.vvp tb/tb_collar.v rtl/*.v && vvp -n build/collar.vvp $ARGS >/dev/null && python3 sim/check_collar.py check
