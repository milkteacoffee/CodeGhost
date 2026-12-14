@echo off
setlocal
node.exe "%~dp0csv-columns-window.mjs"
if errorlevel 1 pause
