@echo off
chcp 65001 >nul
title Fudan Library Booking - yoki
cd /d "%~dp0"
node ".\src\cli.mjs"
if errorlevel 1 pause
