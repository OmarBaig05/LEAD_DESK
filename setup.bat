@echo off
cd /d "%~dp0"
where python >nul 2>nul || (echo Install Python 3.11 or newer and add it to PATH. & exit /b 1)
where npm.cmd >nul 2>nul || (echo Install Node.js 20 or newer and add it to PATH. & exit /b 1)
REM Reuse compatible locally installed packages when available, including offline setups.
python -m venv --system-site-packages .venv || exit /b 1
.venv\Scripts\python.exe -m pip install --disable-pip-version-check -r backend\requirements.txt || exit /b 1
pushd frontend
call npm.cmd install --prefer-offline --no-audit --no-fund || (popd & exit /b 1)
call npm.cmd run build || (popd & exit /b 1)
popd
echo Setup complete. Run start.bat.
