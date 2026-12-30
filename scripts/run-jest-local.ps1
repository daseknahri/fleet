<#
.SYNOPSIS
  Run the backend Jest suite locally in the one shape that is green
  on this laptop: ONE lane, sequential shards, local Mailpit.

.DESCRIPTION
  R21 reproducibility. Why not 2 parallel lanes (the R17/R20 shape)?
  Two full runs at two heads each lost suites to harness flakes, not
  assertions: connect ENOBUFS 127.0.0.1:<ephemeral> (socket/buffer
  exhaustion) and the user.test mailer 500/503 cascade. Root causes
  found in R21, in order:

  1. Mailer: the harness set BC_CI=true, and mailHelper treated CI as
     "create an external Ethereal test account", ignoring the
     configured local Mailpit (127.0.0.1:1025). Every suite module
     registry paid an external HTTPS account creation + SMTP verify.
     Fixed in mailHelper (loopback catcher wins over CI); this script
     also fails fast if the catcher is not listening, instead of
     silently falling back to Ethereal.
  2. Socket budget: 2,130 plain supertest call sites each opened an
     ephemeral server + client socket per request; every suite file
     gets a fresh module registry in the shard worker, so Redis/mail
     pools and mongoose connections are per-suite. The teardown now
     closes Redis, the mail pool AND the shared app-request servers
     (setupTests), and R23 migrated every call site to the shared
     keep-alive helper (backend/__tests__/appRequest.ts: one server
     per app identity + one pooled http.Agent, no cookie jar), so
     sequential requests reuse one socket instead of churning the
     Windows ephemeral range (49152 + 16384 ports). This script
     still runs shards sequentially in one lane, and the between-
     shard cooldown is now adaptive: at least -CooldownSeconds,
     then extended in 5 s steps (capped at -MaxCooldownSeconds)
     while system TimeWait stays above -TimeWaitThreshold
     (0 = auto: pre-run baseline + 100), so residual churn from
     shard N drains before shard N+1 starts. Parallel lanes would
     still double the churn rate into the same range and the same
     Mailpit/Mongo - do not go back to 2 lanes.
  3. Plain SSH "npx jest" can resolve a cached Jest outside the
     worktree and die in globalSetup; junctioned node_modules are an
     untrusted mount point from some SSH contexts. Run this script
     from an interactive/scheduled-task PowerShell in the worktree
     (the shape every green round used), never ad-hoc over SSH.

  The script starts throwaway Mongo (replica set, transactions need
  it) + Redis containers on loopback ports, points every shard at
  its own test database name, and removes the containers at the end
  unless -KeepDocker. It never touches the eye stack (3301/4402),
  prod, or any existing container.

.EXAMPLE
  # full suite, 8 sequential shards
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\run-jest-local.ps1 -Build
  # one suite
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\run-jest-local.ps1 -Suite mail.test.ts

.NOTES
  ASCII only (PowerShell 5.1 + UTF-8 without BOM = ANSI mojibake).
  globalSetup drops the test database per shard run; the database
  name therefore always contains "test" (globalSetup refuses else).
#>
param(
  [string]$Worktree = (Get-Location).Path,
  [string]$Suite = '',
  [int]$Shards = 8,
  [int]$MongoPort = 27721,
  [int]$RedisPort = 27821,
  [int]$SmtpPort = 1025,
  [int]$CooldownSeconds = 10,
  [int]$MaxCooldownSeconds = 60,
  [int]$TimeWaitThreshold = 0,
  [string]$RunDir = 'D:\Temp\ga-jest-run',
  [switch]$Build,
  [switch]$KeepDocker,
  [switch]$AllowEthereal
)
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'

# Throwaway container names are port-scoped (R23): parallel lanes
# with distinct -MongoPort/-RedisPort must not remove each other's
# containers; fixed names cross-killed a suite mid-run.
$mongoName = "ga-jest-mongo-$MongoPort"
$redisName = "ga-jest-redis-$RedisPort"

function Test-Listen([int]$Port) {
  return [bool](Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
}
function Get-TimeWaitCount {
  $states = Get-NetTCPConnection -ErrorAction SilentlyContinue | Group-Object State
  return [int]($states | Where-Object { $_.Name -eq 'TimeWait' }).Count
}
function Socket-Snapshot([string]$Label) {
  $states = Get-NetTCPConnection -ErrorAction SilentlyContinue | Group-Object State
  $tw = ($states | Where-Object { $_.Name -eq 'TimeWait' }).Count
  $est = ($states | Where-Object { $_.Name -eq 'Established' }).Count
  Write-Output "sockets $Label timeWait=$tw established=$est $(Get-Date -Format o)"
}

if (-not (Test-Path "$Worktree\backend\jest.config.json")) {
  Write-Output "FAIL: $Worktree is not a GA worktree root"
  exit 2
}
New-Item -ItemType Directory -Force $RunDir | Out-Null
Write-Output "worktree=$Worktree head=$(git -C $Worktree rev-parse --short HEAD) suite=$Suite shards=$Shards"

# --- mail catcher must be the local one, fail fast (root cause 1) ---
if (-not (Test-Listen $SmtpPort)) {
  if ($AllowEthereal) {
    Write-Output "WARN: nothing listening on SMTP $SmtpPort - mail will use the external Ethereal fallback (slow, flaky under load). Start Mailpit instead."
  } else {
    Write-Output "FAIL: no mail catcher listening on 127.0.0.1:$SmtpPort. Start Mailpit (docker compose mailpit) or pass -AllowEthereal knowingly."
    exit 2
  }
} else {
  Write-Output "mail catcher listening on 127.0.0.1:$SmtpPort"
}

# --- build (packages + backend dist for the real globalSetup) ---
if ($Build) {
  foreach ($p in @('bookcars-types', 'currency-converter', 'bookcars-helper')) {
    Set-Location "$Worktree\packages\$p"
    cmd /c "npm run build > $RunDir\build-$p.log 2>&1"
    Write-Output "build $p exit=$LASTEXITCODE"
    if ($LASTEXITCODE -ne 0) { exit 1 }
  }
  Set-Location "$Worktree\backend"
  cmd /c "npx rimraf dist > $RunDir\rimraf.log 2>&1"
  $env:NODE_OPTIONS = '--max-old-space-size=4096'
  cmd /c "npx tsc --build > $RunDir\backend-tsc-build.log 2>&1"
  Write-Output "backend tsc-build exit=$LASTEXITCODE"
  if ($LASTEXITCODE -ne 0) { exit 1 }
  cmd /c "npx babel dist -d dist > $RunDir\backend-babel.log 2>&1"
  Write-Output "backend babel exit=$LASTEXITCODE"
  if ($LASTEXITCODE -ne 0) { exit 1 }
}
if (-not (Test-Path "$Worktree\backend\dist\__tests__\globalSetup.js")) {
  Write-Output "FAIL: backend\dist\__tests__\globalSetup.js missing - rerun with -Build (Jest globalSetup is the compiled file)"
  exit 2
}

# --- throwaway Mongo + Redis ---
foreach ($port in @($MongoPort, $RedisPort)) {
  if (Test-Listen $port) { Write-Output "FAIL: port $port already in use - pick other -MongoPort/-RedisPort"; exit 2 }
}
docker rm -f $mongoName $redisName 2>$null | Out-Null
docker run -d --name $mongoName -p "127.0.0.1:${MongoPort}:27017" mongo:7.0.12 --replSet rs0 --bind_ip_all | Out-Null
if ($LASTEXITCODE -ne 0) { Write-Output 'FAIL: mongo container did not start'; exit 1 }
docker run -d --name $redisName -p "127.0.0.1:${RedisPort}:6379" redis:7-alpine | Out-Null
if ($LASTEXITCODE -ne 0) { docker rm -f $mongoName | Out-Null; Write-Output 'FAIL: redis container did not start'; exit 1 }
# R36 integrator: fixed sleeps lose under parallel laptop load (mongod
# not yet accepting -> rs.initiate ECONNREFUSED -> every DB suite fails
# 'not primary'). Poll for readiness instead, bounded.
$mongoReady = $false
foreach ($attempt in 1..60) {
  $ping = docker exec $mongoName mongosh --quiet --eval 'db.runCommand({ping:1}).ok' 2>$null
  if ("$ping" -match '1') { $mongoReady = $true; break }
  Start-Sleep -Seconds 2
}
if (-not $mongoReady) { docker rm -f $mongoName $redisName 2>$null | Out-Null; Write-Output 'FAIL: mongo did not become ready in 120s'; exit 1 }
docker exec $mongoName mongosh --quiet --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'127.0.0.1:27017'}]})" | Out-Null
$rsReady = $false
foreach ($attempt in 1..60) {
  $primary = docker exec $mongoName mongosh --quiet --eval 'db.hello().isWritablePrimary' 2>$null
  if ("$primary" -match 'true') { $rsReady = $true; break }
  Start-Sleep -Seconds 2
}
if (-not $rsReady) { docker rm -f $mongoName $redisName 2>$null | Out-Null; Write-Output 'FAIL: mongo replica set did not elect a primary in 120s'; exit 1 }
Write-Output "mongo rs ok=$(docker exec $mongoName mongosh --quiet --eval 'rs.status().ok') redis=$(docker exec $redisName redis-cli ping)"

try {
  # --- env: .env.example shape, dummy-filled, then harness overrides ---
  Set-Location "$Worktree\backend"
  foreach ($line in Get-Content .env.example) {
    if ($line -match '^([A-Z_0-9]+)=(.*)$') {
      $v = $matches[2].Trim('"')
      if (-not $v) { $v = 'dummy' }
      Set-Item "env:$($matches[1])" $v
    }
  }
  $env:NODE_ENV = 'test'
  $env:CI = 'true'
  $env:BC_CI = 'true'
  $env:FORCE_COLOR = '0'
  $env:BC_ADMIN_EMAIL = 'admin@ga-jest.test'
  $env:BC_ADMIN_HOST = 'http://127.0.0.1:3399'
  $env:BC_FRONTEND_HOST = 'http://127.0.0.1:8399'
  $env:BC_API_HOST = 'http://127.0.0.1:4499'
  $env:BC_TIMEZONE = 'Africa/Casablanca'
  $env:BC_HTTPS = 'false'
  # Loopback catcher wins over CI in mailHelper (R21). Never point a
  # test run at a real SMTP host.
  $env:BC_SMTP_HOST = '127.0.0.1'
  $env:BC_SMTP_PORT = "$SmtpPort"
  foreach ($v in @('BC_CDN_ROOT','BC_CDN_USERS','BC_CDN_TEMP_USERS','BC_CDN_CARS','BC_CDN_TEMP_CARS','BC_CDN_LOCATIONS','BC_CDN_TEMP_LOCATIONS','BC_CDN_CONTRACTS','BC_CDN_TEMP_CONTRACTS','BC_CDN_LICENSES','BC_CDN_TEMP_LICENSES','BC_CDN_MAINTENANCE','BC_CDN_TEMP_MAINTENANCE')) {
    $d = "$RunDir\cdn\$v"
    New-Item -ItemType Directory -Force $d | Out-Null
    Set-Item "env:$v" $d
  }
  $env:NODE_OPTIONS = '--experimental-vm-modules --max-old-space-size=3072'

  $tests = Get-ChildItem __tests__ -File |
    Where-Object { $_.Name -match '\.test\.ts$' } |
    Sort-Object Name |
    ForEach-Object { "__tests__/$($_.Name)" }
  if ($Suite) {
    $tests = @("__tests__/$Suite")
    $Shards = 1
  }
  Write-Output "total suites=$($tests.Count) shards=$Shards (ONE lane, sequential)"
  $chunk = [math]::Ceiling($tests.Count / $Shards)
  $failed = 0
  if ($MaxCooldownSeconds -lt $CooldownSeconds) { $MaxCooldownSeconds = $CooldownSeconds }
  $baselineTw = Get-TimeWaitCount
  $twThreshold = $TimeWaitThreshold
  if ($twThreshold -le 0) { $twThreshold = $baselineTw + 100 }
  Write-Output "cooldown min=${CooldownSeconds}s max=${MaxCooldownSeconds}s timeWaitThreshold=$twThreshold (baseline timeWait=$baselineTw)"
  Socket-Snapshot 'before'

  for ($n = 1; $n -le $Shards; $n++) {
    $start = ($n - 1) * $chunk
    if ($start -ge $tests.Count) { break }
    $slice = $tests[$start..([math]::Min($n * $chunk - 1, $tests.Count - 1))]
    # Own DB + Redis DB per shard: globalSetup drops the DB per run.
    $env:BC_DB_URI = "mongodb://127.0.0.1:${MongoPort}/bookcars-jest-test-shard$n`?replicaSet=rs0&directConnection=true"
    $env:BC_REDIS_URL = "redis://127.0.0.1:${RedisPort}/$n"
    docker exec $redisName redis-cli -n $n FLUSHDB | Out-Null
    Write-Output "SHARD $n start suites=$($slice.Count) first=$($slice[0]) last=$($slice[-1]) $(Get-Date -Format o)"
    $argsLine = $slice -join ' '
    cmd /c "npx jest --config jest.config.json --no-coverage --no-cache --forceExit --colors=false --json --outputFile=$RunDir\shard-$n.json --runTestsByPath $argsLine > $RunDir\shard-$n.log 2>&1"
    $code = $LASTEXITCODE
    Write-Output "SHARD $n done exit=$code $(Get-Date -Format o)"
    if ($code -ne 0) { $failed++ }
    Socket-Snapshot "after-shard-$n"
    if ($n -lt $Shards) {
      $waited = 0
      if ($CooldownSeconds -gt 0) {
        Write-Output "cooldown ${CooldownSeconds}s (socket drain between shards)"
        Start-Sleep -Seconds $CooldownSeconds
        $waited = $CooldownSeconds
      }
      while ($waited -lt $MaxCooldownSeconds) {
        $twNow = Get-TimeWaitCount
        if ($twNow -le $twThreshold) { break }
        $step = [math]::Min(5, $MaxCooldownSeconds - $waited)
        Write-Output "cooldown extended +${step}s timeWait=$twNow threshold=$twThreshold waited=${waited}s max=${MaxCooldownSeconds}s"
        Start-Sleep -Seconds $step
        $waited += $step
      }
      Write-Output "cooldown done waited=${waited}s timeWait=$(Get-TimeWaitCount) threshold=$twThreshold"
      Socket-Snapshot "after-cooldown-$n"
    }
  }
  Socket-Snapshot 'after'
  if ($failed -gt 0) {
    Write-Output "JEST-FAIL failedShards=$failed logs in $RunDir"
    exit 1
  }
  Write-Output "JEST-OK suites=$($tests.Count) shards=$Shards logs in $RunDir"
  exit 0
} finally {
  if (-not $KeepDocker) {
    docker rm -f $mongoName $redisName 2>$null | Out-Null
    Write-Output 'throwaway mongo/redis removed'
  }
}
