# Builds the SLUH Android APK locally (Windows, no Android Studio needed).
#
#   powershell -ExecutionPolicy Bypass -File scripts\build-android-apk.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\build-android-apk.ps1 -ApiUrl http://192.168.1.50:8000 -Abis arm64-v8a,x86_64
#
# Needs: Node.js 20+, JDK 17 and the Android SDK (platform 36, build-tools 36). By default they are looked
# up in JAVA_HOME / ANDROID_HOME, then in %LOCALAPPDATA%\Programs\jdk-17 and %LOCALAPPDATA%\Android\Sdk.
# Result: SLUH-<version>-<abi>.apk in the repository root (git-ignored) and its SHA-256.
# The release build is signed with the Expo template debug key, the same as earlier APKs, so it installs
# over a previous SLUH APK. For Google Play a separate upload key is required.
param(
  [string]$ApiUrl = "",
  [string]$Abis = "arm64-v8a",
  [switch]$KeepNative
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$mobile = Join-Path $root "mobile"

if (-not $env:JAVA_HOME -or -not (Test-Path "$env:JAVA_HOME\bin\java.exe")) { $env:JAVA_HOME = "$env:LOCALAPPDATA\Programs\jdk-17" }
if (-not $env:ANDROID_HOME -or -not (Test-Path $env:ANDROID_HOME)) { $env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk" }
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
foreach ($p in @("$env:JAVA_HOME\bin\java.exe", "$env:ANDROID_HOME\platforms")) {
  if (-not (Test-Path $p)) { throw "Не найдено: $p. Установите JDK 17 и Android SDK (см. ANDROID_INSTALLATION_RU.md, раздел для разработчика)." }
}
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
if ($ApiUrl) { $env:EXPO_PUBLIC_API_URL = $ApiUrl }

Push-Location $mobile
try {
  if (-not (Test-Path "node_modules")) { npm ci; if ($LASTEXITCODE) { throw "npm ci failed" } }
  npx expo prebuild -p android --clean --no-install
  if ($LASTEXITCODE) { throw "expo prebuild failed" }

  # Gradle wants forward slashes (or escaped backslashes) in local.properties.
  $sdk = $env:ANDROID_HOME -replace '\\', '/'
  Set-Content -Path "android\local.properties" -Value "sdk.dir=$sdk" -Encoding ascii
  $props = Get-Content "android\gradle.properties"
  $props = $props | Where-Object { $_ -notmatch '^reactNativeArchitectures=' }
  $props += "reactNativeArchitectures=$Abis"
  Set-Content -Path "android\gradle.properties" -Value $props -Encoding ascii

  $sw = [Diagnostics.Stopwatch]::StartNew()
  Push-Location android
  try {
    .\gradlew.bat assembleRelease --console=plain
    if ($LASTEXITCODE) { throw "gradle assembleRelease failed" }
  } finally {
    # The Gradle daemon keeps build files open; stop it so the android folder can be removed.
    .\gradlew.bat --stop | Out-Null
    Pop-Location
  }
  $sw.Stop()

  $version = (Get-Content "app.json" -Raw | ConvertFrom-Json).expo.version
  $suffix = (($Abis -split ',')[0]) -replace '-v8a$', ''
  if (($Abis -split ',').Count -gt 1) { $suffix = "multi" }
  $out = Join-Path $root "SLUH-$version-$suffix.apk"
  Copy-Item "android\app\build\outputs\apk\release\app-release.apk" $out -Force
  $hash = (Get-FileHash $out -Algorithm SHA256).Hash
  $size = (Get-Item $out).Length
  Write-Host ""
  Write-Host "APK: $out"
  Write-Host "Размер: $size байт; SHA-256: $hash; сборка: $([math]::Round($sw.Elapsed.TotalMinutes, 1)) мин"
} finally {
  Pop-Location
  if (-not $KeepNative -and (Test-Path "$mobile\android")) {
    # Gradle and Kotlin compile daemons may still hold files in android\ even after "gradlew --stop".
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -like '*GradleDaemon*' -or $_.CommandLine -like '*KotlinCompileDaemon*' } |
      ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 2
    Remove-Item -Recurse -Force "$mobile\android" -ErrorAction SilentlyContinue
    if (Test-Path "$mobile\android") { Write-Warning "Папку mobile\android удалить не удалось (файлы заняты) — удалите её вручную." }
  }
}
