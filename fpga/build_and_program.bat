@echo off
title Wildlife collar - build, program and save to flash
cd /d "%~dp0"
set "VIVADO=D:\Vivado\2026.2\Vivado\bin\vivado.bat"
if not exist "%VIVADO%" for /f "delims=" %%v in ('where vivado.bat 2^>nul') do set "VIVADO=%%v"
if not exist "%VIVADO%" (echo Vivado not found. Edit the VIVADO line in this file. & pause & exit /b 1)
echo Using %VIVADO%
echo Keep the board plugged in by USB. This takes about 15 minutes.
call "%VIVADO%" -mode batch -nojournal -log build_and_program.log -source all.tcl
echo.
echo Finished - scroll up for DONE or ERROR. Full log: fpga\build_and_program.log
pause
