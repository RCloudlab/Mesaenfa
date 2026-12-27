@echo off
rem Arranca el punto de venta. Deja esta ventana abierta mientras el bar este trabajando.
cd /d "%~dp0"
node --disable-warning=ExperimentalWarning server\index.js
pause
