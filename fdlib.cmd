@echo off
rem FDLIB OS one-shot launcher. Usage: fdlib [status|history|check|dry|book|login|doctor|logs|config|help]
chcp 65001 >nul
node "%~dp0src\cli.mjs" %*
