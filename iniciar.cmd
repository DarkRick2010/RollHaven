@echo off
rem FATE Roller - inicia o servidor local de desenvolvimento (Vite) com verificacoes.
rem Mensagens sem acentos de proposito: o console do Windows nem sempre usa UTF-8.
setlocal
title FATE Roller - servidor local
cd /d "%~dp0"
set "PORT=5173"
set "URL=http://localhost:%PORT%"

echo ==================================================
echo   FATE Roller - servidor local de desenvolvimento
echo ==================================================
echo.

rem --- 1. Node.js -------------------------------------------------------------
where node >nul 2>nul
if errorlevel 1 (
  echo [ERRO] Node.js nao encontrado.
  echo        Instale a versao LTS em https://nodejs.org e abra este arquivo de novo.
  goto :fim
)
for /f "delims=" %%v in ('node -v') do set "NODEV=%%v"
for /f "tokens=1,2 delims=v." %%a in ("%NODEV%") do (
  set "NODEMAJOR=%%a"
  set "NODEMINOR=%%b"
)
rem Vite 8 exige Node ^20.19 ou >=22.12
set "NODEOK=1"
if %NODEMAJOR% LSS 20 set "NODEOK=0"
if %NODEMAJOR% EQU 20 if %NODEMINOR% LSS 19 set "NODEOK=0"
if %NODEMAJOR% EQU 21 set "NODEOK=0"
if %NODEMAJOR% EQU 22 if %NODEMINOR% LSS 12 set "NODEOK=0"
if "%NODEOK%"=="0" (
  echo [ERRO] Node.js %NODEV% e antigo demais. O Vite precisa de 20.19+ ou 22.12+.
  echo        Atualize pela versao LTS em https://nodejs.org
  goto :fim
)
echo [ok]   Node.js %NODEV%

rem --- 2. Porta 5173 ----------------------------------------------------------
netstat -ano | findstr /r /c:":%PORT% .*LISTENING" >nul
if errorlevel 1 goto :porta_livre
curl -s --max-time 3 "%URL%/manifest.json" | findstr /c:"FATE Roller" >nul
if errorlevel 1 (
  echo [ERRO] A porta %PORT% esta ocupada por outro programa:
  netstat -ano | findstr /r /c:":%PORT% .*LISTENING"
  echo        O numero na ultima coluna e o PID. Feche esse programa e tente de novo.
) else (
  echo [ok]   O FATE Roller ja esta rodando em %URL%
  echo        Nao vou abrir outra instancia. Use a janela do servidor que ja esta aberta.
  echo        Manifesto para o Owlbear: %URL%/manifest.json
)
goto :fim
:porta_livre
echo [ok]   Porta %PORT% livre

rem --- 3. Dependencias --------------------------------------------------------
if exist "node_modules\.bin\vite.cmd" (
  echo [ok]   Dependencias instaladas
) else (
  echo [..]   Dependencias ausentes. Executando npm install, aguarde...
  call npm install
  if errorlevel 1 (
    echo [ERRO] npm install falhou. Veja as mensagens acima.
    goto :fim
  )
  echo [ok]   Dependencias instaladas
)

rem --- 4. Servidor ------------------------------------------------------------
echo.
echo Iniciando o servidor...
echo   Manifesto para o Owlbear: %URL%/manifest.json
echo   Para parar: Ctrl+C nesta janela.
echo.
call npm run dev
echo.
echo Servidor encerrado.

:fim
echo.
pause
