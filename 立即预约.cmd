@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 注意：这会立即提交真实预约，不等待周一08:00。
echo 如果本周已经预约/签到，请不要继续。只检查请运行“检查预约.cmd”。
choice /C YN /N /M "确认立即预约？ [Y/N] "
if errorlevel 2 exit /b
node ".\src\book.mjs" --submit --now
echo.
pause
