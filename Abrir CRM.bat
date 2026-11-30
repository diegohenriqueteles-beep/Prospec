@echo off
title CRM de Prospeccao
cd /d "%~dp0app"
start "" http://localhost:3535
node server.js
pause
