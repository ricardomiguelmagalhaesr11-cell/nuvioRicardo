@echo off
setlocal EnableDelayedExpansion

echo ============================================
echo  Nuvio - Corrigir dependencias + build
echo ============================================
echo.

REM --- 0. Sanity check: estamos na raiz? ---
if not exist "package.json" (
    echo [ERRO] package.json nao encontrado.
    echo Executa este .bat na raiz do projeto.
    pause
    exit /b 1
)

REM --- 1. Fallback de DATABASE_URL (caso .env nao tenha) ---
if "%DATABASE_URL%"=="" (
    set "DATABASE_URL=postgresql://placeholder:placeholder@localhost:5432/placeholder"
)
echo [INFO] DATABASE_URL=%DATABASE_URL%
echo.

REM --- 2. Instalar dependencias em falta ---
echo [INFO] A instalar cheerio e playwright-core...
call npm install cheerio playwright-core
if errorlevel 1 (
    echo [ERRO] npm install falhou.
    pause
    exit /b 1
)
echo [OK] Dependencias instaladas.
echo.

REM --- 3. Instalar browser Chromium do Playwright (opcional) ---
echo [INFO] A tentar instalar Chromium do Playwright...
echo       (pode demorar na primeira vez; se falhar, o build continua)
call npx playwright-core install chromium 2>nul
if errorlevel 1 (
    echo [AVISO] playwright-core install falhou. A tentar via playwright...
    call npx --yes playwright install chromium 2>nul
)
echo.

REM --- 4. Limpar cache do Next.js ---
if exist ".next" (
    echo [INFO] A remover .next (build antigo)...
    rmdir /S /Q ".next"
)
echo.

REM --- 5. Build ---
echo [INFO] A executar build...
echo --------------------------------------------
call npm run build
set "BUILD_EXIT=%ERRORLEVEL%"
echo --------------------------------------------
echo.

REM --- 6. Resultado ---
if not "%BUILD_EXIT%"=="0" (
    echo [ERRO] Build falhou (codigo %BUILD_EXIT%).
    echo.
    echo DICA: se o erro for sobre 'playwright-core' ou 'cheerio'
    echo ainda nao resolvido no Turbopack, adiciona em next.config.ts:
    echo.
    echo   const nextConfig = {
    echo     serverExternalPackages: ["playwright-core", "cheerio"],
    echo   };
    echo.
    pause
    exit /b %BUILD_EXIT%
)

echo [OK] Build concluido com sucesso!
pause
exit /b 0