# Build the collar bitstream, load it into the board, and save it to the board's flash.
# Used by build_and_program.bat (vivado -mode batch). Stops before programming if timing fails.
set here [file normalize [file dirname [info script]]]
puts "\n==== 1/3  BUILD (about 10 minutes) ===="
source $here/build.tcl
set wns [get_property SLACK [get_timing_paths -max_paths 1 -nworst 1 -setup]]
if {$wns < 0} { puts "\nTIMING FAILED (WNS $wns ns) - not programming the board."; exit 1 }
puts "\n==== 2/3  LOAD INTO THE BOARD ===="
source $here/program.tcl
puts "\n==== 3/3  SAVE TO THE BOARD'S FLASH (1-2 minutes) ===="
source $here/program_flash.tcl
puts "\n========================================================"
puts " DONE. Timing OK (WNS $wns ns). The collar design is running"
puts " and saved in flash. Set jumper JP1 (MODE) to QSPI so it"
puts " loads by itself at every power-up."
puts "========================================================"
