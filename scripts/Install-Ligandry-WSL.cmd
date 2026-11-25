@echo off
setlocal EnableExtensions
title Ligandry Setup (WSL2)

echo.
echo  ====================================================================
echo   Ligandry  -  One-Click Windows WSL2 Setup
echo  ====================================================================
echo.

where wsl.exe >nul 2>&1
if errorlevel 1 (
    echo   [!!] Windows Subsystem for Linux ^(WSL2^) is not installed yet.
    echo.
    echo        Open PowerShell as Administrator and run:
    echo            wsl --install -d Ubuntu
    echo.
    echo        Restart Windows if asked, finish choosing your Ubuntu username,
    echo        and double-click Install-Ligandry-WSL.cmd again.
    echo.
    pause
    exit /b 4
)

wsl.exe -e sh -c "exit 0" >nul 2>&1
if errorlevel 1 (
    echo   [!!] WSL is installed, but no Linux distribution is set up yet.
    echo.
    echo        Run this once in PowerShell or Command Prompt:
    echo            wsl --install -d Ubuntu
    echo.
    echo        After setting your Ubuntu username, run this file again.
    echo.
    pause
    exit /b 4
)

set "HERE=%~dp0"
if exist "%HERE%ligandry-installer.sh" (
    set "INSTALL_SCRIPT=%HERE%ligandry-installer.sh"
    goto :local_install
)

if exist "%HERE%install.sh" (
    set "INSTALL_SCRIPT=%HERE%install.sh"
    goto :local_install
)

echo   [..] Downloading latest ligandry-installer.sh inside WSL2...
echo.
wsl.exe -- sh -c "if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then gh release download -R aleff-ferreira/Ligandry -p ligandry-installer.sh -D /tmp --clobber && sh /tmp/ligandry-installer.sh %*; else curl -fsSL https://github.com/aleff-ferreira/Ligandry/releases/latest/download/ligandry-installer.sh -o /tmp/ligandry-installer.sh && sh /tmp/ligandry-installer.sh %*; fi; rc=$?; rm -f /tmp/ligandry-installer.sh; exit $rc" %*
set "RC=%ERRORLEVEL%"
goto :finish

:local_install
echo   [ok] Found "%INSTALL_SCRIPT%"
echo        Starting setup inside WSL2 ^(files live in ~/.ligandry^)...
echo.
set "WSL_SCRIPT="
for /f "usebackq delims=" %%P in (`wsl.exe --exec wslpath -a "%INSTALL_SCRIPT%"`) do set "WSL_SCRIPT=%%P"
if not defined WSL_SCRIPT (
    echo   [!!] WSL could not find the installer file.
    set "RC=4"
    goto :finish
)
wsl.exe --exec sh "%WSL_SCRIPT%" %*
set "RC=%ERRORLEVEL%"

:finish
if not "%RC%"=="0" (
    echo.
    echo   [!!] Setup exited with code %RC%.
    echo        Tip: If the GitHub repository is private, download ligandry-installer.sh
    echo        from GitHub Releases into the same Downloads folder as this .cmd file
    echo        and double-click Install-Ligandry-WSL.cmd again.
    echo.
    pause
    exit /b %RC%
)
exit /b 0
