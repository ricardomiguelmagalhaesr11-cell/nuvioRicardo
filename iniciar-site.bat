@echo off
setlocal
cd /d "%~dp0"
title Nuvio Connect
set "PATH=%ProgramFiles%\nodejs;%ProgramFiles%\Tailscale;%PATH%"
set "NEXT_TELEMETRY_DISABLED=1"
set "LOCAL_PANEL=1"
set "ADDON_PUBLIC_URL="
echo Nuvio Connect - a preparar o servidor local...
where node >nul 2>nul || (
 echo A instalar Node.js LTS...
 winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
)
node -e "process.exit(Number(process.versions.node.split('.')[0])>=22?0:1)" || (
 echo Instala Node.js LTS 22 ou superior em https://nodejs.org e tenta novamente.
 goto fim
)
if not exist node_modules\.bin\next.cmd goto instalar
if not exist node_modules\.nuvio-lock goto instalar
fc /b package-lock.json node_modules\.nuvio-lock >nul && goto verificar
:instalar
echo A instalar dependencias...
call npm ci --include=dev --no-fund --no-audit
if errorlevel 1 goto falha
copy /Y package-lock.json node_modules\.nuvio-lock >nul
if exist .next\BUILD_ID del .next\BUILD_ID
:verificar
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" goto build
if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" goto build
if exist "%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe" goto build
call npx playwright-core install chromium
if errorlevel 1 echo Nao foi possivel instalar Chromium. Instala o Chrome para usar as fontes de navegador.
:build
if not exist .next\BUILD_ID goto compilar
powershell -NoProfile -Command "$b=(Get-Item .next/BUILD_ID).LastWriteTime; if(Get-ChildItem src,public,next.config.ts,tsconfig.json -Recurse -File | Where-Object {$_.LastWriteTime -gt $b}){exit 1}"
if not errorlevel 1 goto tunnel
:compilar
echo A compilar o addon...
call npm run build
if errorlevel 1 goto falha
:tunnel
powershell -NoProfile -Command "if(Get-NetTCPConnection -State Listen -LocalPort 3000 -ErrorAction SilentlyContinue){exit 1};exit 0"
if errorlevel 1 (
 echo A porta 3000 ja esta ocupada. Fecha o servidor anterior.
 goto fim
)
where tailscale >nul 2>nul || winget install -e --id Tailscale.Tailscale --accept-source-agreements --accept-package-agreements
where tailscale >nul 2>nul || goto local
tailscale status >nul 2>nul || tailscale up
if errorlevel 1 goto local
echo A ativar o Tailscale Funnel na porta 3000. Confirma no browser se for pedido.
tailscale funnel --bg 3000
if errorlevel 1 goto local
for /f "delims=" %%D in ('powershell -NoProfile -Command "$n=(tailscale status --json | ConvertFrom-Json).Self.DNSName.TrimEnd('.'); if($n -match '^[a-z0-9.-]+\.ts\.net$'){Write-Output $n}"') do set "ADDON_PUBLIC_URL=https://%%D"
:local
if not defined ADDON_PUBLIC_URL echo Apenas acesso local. Verifica o Tailscale e as permissoes do Funnel.
if defined ADDON_PUBLIC_URL echo Endereco Tailscale: %ADDON_PUBLIC_URL%
echo Mantem esta janela aberta enquanto usas o Nuvio.
start "" /b powershell -NoProfile -Command "for($i=0;$i -lt 60;$i++){try{if((Invoke-RestMethod http://127.0.0.1:3000/api/health -TimeoutSec 2).ok){Start-Process 'http://127.0.0.1:3000';break}}catch{};Start-Sleep 1}"
call npm run start -- -H 127.0.0.1 -p 3000
goto fim
:falha
echo Nao foi possivel preparar o addon. Verifica a ligacao e as mensagens acima.
:fim
pause
