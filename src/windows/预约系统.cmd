@echo off
chcp 65001 >nul
title Fudan Library Reservation System
cd /d "%~dp0..\.." || exit /b 1
node ".\src\cli.mjs"
if errorlevel 1 pause
