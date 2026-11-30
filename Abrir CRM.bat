@echo off
title Gerenciador de Leads
cd /d "%~dp0app"
start "" http://localhost:3535
node server.js
pause
