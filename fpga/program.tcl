# Program the Nexys A7 with the collar bitstream (board connected by USB).
set here [file normalize [file dirname [info script]]]
open_hw_manager
catch {close_hw_target}                          ;# reuse-safe: drop any old connection first
catch {disconnect_hw_server}
connect_hw_server -allow_non_jtag
open_hw_target
set d [lindex [get_hw_devices xc7a*] 0]
current_hw_device $d
set_property PROGRAM.FILE $here/vivado_build/collar_vivado.runs/impl_1/collar_top.bit $d
program_hw_devices $d
puts "Programmed $d"
