@echo off
REM ============================================================
REM  Open Windows Firewall TCP 17601 so Home Assistant (Proxmox
REM  VM 102) can reach the Voicebox "next" TEST container.
REM
REM  WHY THIS IS NEEDED: production :17600 works only because an
REM  explicit "Voicebox TTS 17600" inbound rule exists (created by
REM  ../setup-firewall.cmd). The "Docker Desktop Backend" app rule
REM  is scoped to a profile that does NOT cover the LAN, so every
REM  published port needs its own explicit rule. Verified 2026-07-21:
REM  with no 17601 rule, HA's rest_command to :17601 fails with 500
REM  and the request never reaches the container.
REM
REM  Double-click this file. It self-elevates - click "Yes" on the
REM  UAC prompt.
REM ============================================================

net session >nul 2>&1
if %errorlevel% == 0 goto :run

REM Not elevated yet - relaunch self as admin.
powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
exit /b

:run
netsh advfirewall firewall delete rule name="Voicebox TTS 17601" >nul 2>&1
netsh advfirewall firewall add rule name="Voicebox TTS 17601" ^
  dir=in action=allow protocol=TCP localport=17601 ^
  profile=private,domain remoteip=192.168.68.0/24 ^
  description="HA (Proxmox VM 102) -> Voicebox NEXT test :17601"
echo.
echo Firewall rule created for TCP 17601. You can close this window.
echo Then re-run the HA test - script.voicebox_next_test should now reach the container.
pause
