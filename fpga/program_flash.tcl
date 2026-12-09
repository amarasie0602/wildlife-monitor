# Store the collar bitstream in the Nexys A7's QSPI flash, so the board loads it by itself at power-up
# (needed for a battery / power-bank demo without a PC). Run build.tcl first. Board connected by USB.
# On the board, set jumper JP1 (MODE) to QSPI. Takes about 1-2 minutes.
set here [file normalize [file dirname [info script]]]
set bit  $here/vivado_build/collar_vivado.runs/impl_1/collar_top.bit
set mcs  $here/vivado_build/collar_top.mcs
write_cfgmem -force -format mcs -size 16 -interface SPIx4 -loadbit "up 0x00000000 $bit" -file $mcs
open_hw_manager
catch {close_hw_target}
catch {disconnect_hw_server}
connect_hw_server -allow_non_jtag
open_hw_target
set d [lindex [get_hw_devices xc7a*] 0]
current_hw_device $d
refresh_hw_device -update_hw_probes false $d
create_hw_cfgmem -hw_device $d [lindex [get_cfgmem_parts {s25fl128sxxxxxx0-spi-x1_x2_x4}] 0]
set m [get_property PROGRAM.HW_CFGMEM $d]
set_property PROGRAM.ADDRESS_RANGE  {use_file} $m
set_property PROGRAM.FILES [list $mcs] $m
set_property PROGRAM.PRM_FILE {} $m
set_property PROGRAM.UNUSED_PIN_TERMINATION {pull-none} $m
set_property PROGRAM.BLANK_CHECK 0 $m
set_property PROGRAM.ERASE 1 $m
set_property PROGRAM.CFG_PROGRAM 1 $m
set_property PROGRAM.VERIFY 1 $m
set_property PROGRAM.CHECKSUM 0 $m
create_hw_bitstream -hw_device $d [get_property PROGRAM.HW_CFGMEM_BITFILE $d]
program_hw_devices $d
refresh_hw_device $d
program_hw_cfgmem -hw_cfgmem $m
boot_hw_device $d
puts "Flash programmed - the collar now starts by itself at power-up (JP1 on QSPI)."
