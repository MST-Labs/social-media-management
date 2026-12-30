@echo off
rem Same app, but phones and computers on the same Wi-Fi can also open the sign-in page.
rem The connection inside your Wi-Fi is not encrypted. Use this only on your own home network.
set SMM_HOST=0.0.0.0
call "%~dp0Start.cmd"
