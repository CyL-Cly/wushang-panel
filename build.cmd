@echo off
setlocal
cd /d "%~dp0"
for %%f in (admin user) do (
  pushd %%f-frontend
  if "%%f"=="admin" (call npm ci --no-audit --no-fund) else (call pnpm install --frozen-lockfile)
  if errorlevel 1 exit /b 1
  call npm run build || exit /b 1
  if not exist dist\index.html exit /b 1
  if not exist dist\assets exit /b 1
  robocopy dist ..\cmd\dashboard\%%f-dist /MIR /XF .gitkeep /NFL /NDL /NJH /NJS
  if errorlevel 8 exit /b 1
  popd
)
go build -trimpath -o dist\wushang-dashboard.exe ./cmd/dashboard || exit /b 1
powershell -NoProfile -Command "Get-FileHash dist\wushang-dashboard.exe | ForEach-Object { $_.Hash + '  wushang-dashboard.exe' } | Set-Content -Encoding ascii dist\SHA256SUMS" || exit /b 1
tar.exe -a -cf dist\wushang-dashboard-windows-amd64.zip README.md SECURITY.md NOTICE LICENSE docs -C dist wushang-dashboard.exe SHA256SUMS || exit /b 1
exit /b 0
