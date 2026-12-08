# SLUH on an iPhone without a Mac and without an Apple Developer account: the web app (PWA) over HTTPS.
#
#   powershell -ExecutionPolicy Bypass -File scripts\iphone-demo.ps1 -Build          # build web app + cabinet
#   powershell -ExecutionPolicy Bypass -File scripts\iphone-demo.ps1 -Tunnel         # start gateway + HTTPS tunnels
#
# What it does:
#   1. checks that the SLUH server answers (docker compose up -d, or the backend started by hand);
#   2. -Build: builds the web app with EXPO_PUBLIC_API_URL=/api and the helper cabinet (admin/dist);
#   3. starts scripts/demo-gateway.mjs: web app on :8787, cabinet on :8788, both with /api -> server;
#   4. -Tunnel: starts two Cloudflare quick tunnels (no account needed) and prints two https:// addresses:
#      the first one is opened on the iPhone in Safari, the second one by the helper.
# Stop with Ctrl+C. While the tunnels run, the addresses are reachable from the internet: use demo data,
# change DEMO_PASSWORD for a public demo, and stop the script after the demo.
param(
  [switch]$Build,
  [switch]$Tunnel,
  [string]$Api = "http://127.0.0.1:8000",
  [int]$AppPort = 8787,
  [int]$CabinetPort = 8788
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$scratch = Join-Path $env:TEMP "sluh-iphone-demo"
New-Item -ItemType Directory -Force $scratch | Out-Null

function Say($text) { Write-Host $text }

# 1. server
try {
  $h = Invoke-RestMethod -Uri "$Api/health" -TimeoutSec 5
  Say "Сервер SLUH отвечает: $Api (status: $($h.status))"
} catch {
  Say "Сервер SLUH по адресу $Api не отвечает."
  Say "Запустите его: 'docker compose up -d' в папке проекта (или backend вручную, см. README) и повторите."
  exit 1
}

# 2. builds
$appDist = Join-Path $root "mobile\dist-web"
$cabDist = Join-Path $root "admin\dist"
if ($Build -or -not (Test-Path "$appDist\index.html") -or -not (Test-Path "$cabDist\index.html")) {
  Say "Сборка веб-приложения SLUH (сервер = тот же адрес + /api)..."
  Push-Location (Join-Path $root "mobile")
  try {
    $env:EXPO_PUBLIC_API_URL = "/api"
    npx expo export -p web --output-dir dist-web --clear
    if ($LASTEXITCODE) { throw "expo export failed" }
  } finally { Remove-Item Env:EXPO_PUBLIC_API_URL -ErrorAction SilentlyContinue; Pop-Location }
  Say "Сборка кабинета помощника..."
  Push-Location (Join-Path $root "admin")
  try {
    if (-not (Test-Path "node_modules")) { npm ci; if ($LASTEXITCODE) { throw "npm ci failed" } }
    npm run build
    if ($LASTEXITCODE) { throw "admin build failed" }
  } finally { Pop-Location }
}

# 3. gateway
$procs = @()
$gw = Start-Process -FilePath "node" -ArgumentList @("`"$root\scripts\demo-gateway.mjs`"", "--api", $Api, "--app-port", $AppPort, "--cabinet-port", $CabinetPort) `
  -PassThru -NoNewWindow -RedirectStandardOutput "$scratch\gateway.out.log" -RedirectStandardError "$scratch\gateway.err.log"
$procs += $gw
Start-Sleep -Seconds 2
if ($gw.HasExited) { Get-Content "$scratch\gateway.err.log"; throw "Шлюз не запустился" }
Say "Шлюз: веб-приложение http://127.0.0.1:$AppPort , кабинет помощника http://127.0.0.1:$CabinetPort"

try {
  if ($Tunnel) {
    $cf = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source
    if (-not $cf -and (Test-Path "$root\tools\cloudflared.exe")) { $cf = "$root\tools\cloudflared.exe" }
    if (-not $cf) {
      Say ""
      Say "Не найден cloudflared (бесплатный HTTPS-туннель Cloudflare, аккаунт не нужен). Установите:"
      Say "  winget install --id Cloudflare.cloudflared"
      Say "и запустите скрипт ещё раз с -Tunnel. Без HTTPS iPhone не даст доступ к геолокации и микрофону."
    } else {
      $urls = @{}
      foreach ($pair in @(@("app", $AppPort), @("cabinet", $CabinetPort))) {
        $name = $pair[0]; $port = $pair[1]
        $log = "$scratch\cloudflared-$name.log"
        Remove-Item $log -ErrorAction SilentlyContinue
        $p = Start-Process -FilePath $cf -ArgumentList @("tunnel", "--no-autoupdate", "--url", "http://127.0.0.1:$port") `
          -PassThru -NoNewWindow -RedirectStandardError $log -RedirectStandardOutput "$scratch\cloudflared-$name.out.log"
        $procs += $p
        $deadline = (Get-Date).AddSeconds(40)
        while (-not $urls[$name] -and (Get-Date) -lt $deadline) {
          Start-Sleep -Seconds 1
          if (Test-Path $log) {
            $m = Select-String -Path $log -Pattern "https://[a-z0-9-]+\.trycloudflare\.com" | Select-Object -First 1
            if ($m) { $urls[$name] = $m.Matches[0].Value }
          }
        }
        if (-not $urls[$name]) { Say "Туннель для $name не поднялся за 40 с, журнал: $log" }
      }
      Say ""
      Say "================ SLUH для iPhone ================"
      Say "Открыть на iPhone в Safari:   $($urls['app'])"
      Say "Кабинет помощника:            $($urls['cabinet'])"
      Say "Safari -> «Поделиться» -> «На экран Домой». Подробно: IOS_INSTALLATION_RU.md"
      Say "Адреса меняются при каждом запуске. Пока окно открыто, они доступны из интернета."
      Say "================================================="
    }
  }
  Say ""
  Say "Работает. Остановить: Ctrl+C."
  while ($true) {
    Start-Sleep -Seconds 5
    if ($gw.HasExited) { Get-Content "$scratch\gateway.err.log"; throw "Шлюз остановился" }
  }
} finally {
  foreach ($p in $procs) { if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } }
  Say "Шлюз и туннели остановлены."
}
