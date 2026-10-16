@echo off
REM ============================================================
REM  Open Windows Firewall TCP 17600 so Home Assistant (Proxmox
REM  VM 102) can reach the Voicebox JARVIS TTS container.
REM
REM  Double-click this file. It self-elevates — click "Yes" on the
REM  UAC prompt. (The prompt is what the interactive attempts kept
REM  missing; running from a file makes it surface reliably.)
REM ============================================================

net session >nul 2>&1
if %errorlevel% == 0 goto :run

REM Not elevated yet — relaunch self as admin.
powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
exit /b

:run
netsh advfirewall firewall delete rule name="Voicebox TTS 17600" >nul 2>&1
netsh advfirewall firewall add rule name="Voicebox TTS 17600" ^
  dir=in action=allow protocol=TCP localport=17600 ^
  profile=private,domain remoteip=192.168.68.0/24 ^
  description="HA (Proxmox VM 102) -> Voicebox JARVIS TTS"
echo.
echo Firewall rule created. You can close this window.
pause
