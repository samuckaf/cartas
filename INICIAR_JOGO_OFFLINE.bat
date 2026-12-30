@echo off
chcp 65001 >nul
title F.D.P. (+18) - Servidor Local Offline para Celulares
echo ============================================================
echo    F.D.P. - FOI DE PROPOSITO (+18) - MODO MULTI-CELULAR
echo    Funciona 100%% OFFLINE na mesma rede Wi-Fi ou Roteador!
echo ============================================================
echo.

where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [ERRO] Node.js nao encontrado no sistema!
    echo Abra public\index.html diretamente ou instale o Node.js.
    pause
    exit /b 1
)

node "%~dp0server.js" --open
pause
