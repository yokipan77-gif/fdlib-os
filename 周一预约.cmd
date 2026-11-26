@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 请在周一07:45至08:01:30之间运行，建议07:55启动。
echo 到08:00会真实预约；仅限203的039、037、038、040。
node ".\src\book.mjs" --submit
echo.
pause
