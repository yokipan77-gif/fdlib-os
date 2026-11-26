@echo off
chcp 65001 >nul
cd /d "%~dp0"
node ".\src\book.mjs" --check
echo.
pause
