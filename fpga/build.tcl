# Build the wildlife collar bitstream (Nexys A7-100T).
#   In Vivado's Tcl console:   source C:/Users/User/source/wildlife-monitor/fpga/build.tcl
#   or from a terminal:        vivado -mode batch -source build.tcl
# For the Nexys A7-50T change PART to xc7a50tcsg324-1.
set here [file normalize [file dirname [info script]]]
set PART xc7a100tcsg324-1
create_project -force collar_vivado $here/vivado_build -part $PART
add_files [glob $here/rtl/*.v]
add_files -fileset constrs_1 $here/constraints/nexys_a7_collar.xdc
set_property top collar_top [current_fileset]
launch_runs impl_1 -to_step write_bitstream -jobs 4
wait_on_run impl_1
open_run impl_1
report_timing_summary -file $here/vivado_build/timing.txt
puts "BITSTREAM: $here/vivado_build/collar_vivado.runs/impl_1/collar_top.bit"
puts "WNS: [get_property SLACK [get_timing_paths -max_paths 1 -nworst 1 -setup]] ns"
