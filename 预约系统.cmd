@echo off
chcp 65001 >nul
title FDLIB OS - yoki
cd /d "%~dp0"
node ".\src\cli.mjs"
if errorlevel 1 pause
