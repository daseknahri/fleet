<#
.SYNOPSIS
  Bootstrap a fresh GA worktree's node_modules junctions (Windows).

.DESCRIPTION
  R21 reproducibility. Agent worktrees do not run a real npm install;
  they junction node_modules from a donor worktree. The failure mode
  this script kills: junctioning to another worktree whose own
  node_modules is itself a junction, forming a chain
  (r15 -> r13 -> r12 -> empty, count 0) that looks present and breaks
  tsc/Jest an hour later. The long-standing donor
  D:\Temp\ga-doors-v2-20261229 is itself a chain: backend/admin/
  frontend resolve through ga-lane-b -> ga-carpro-integrate ->
  ga-harden to the real install in the fleet bookcars checkout, and
  packages\reactjs-social-login resolves to ga-autopilot-r2-brand.

  This script always resolves the FULL chain to the final real
  directory, refuses an empty/missing final target, junctions
  directly to that final target (one hop, never a chain), and
  verifies the .bin tools the checks need actually exist.

  A real install is always the clean alternative:
    cd backend; npm ci   (same for admin, frontend, packages\*)
  Junctions are the fast lane only, and only while the donor's
  package-lock still matches this worktree's (warned below).

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\bootstrap-worktree.ps1
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\bootstrap-worktree.ps1 -DryRun
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\bootstrap-worktree.ps1 -VerifyOnly
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\bootstrap-worktree.ps1 -Repair

.NOTES
  -Repair removes a broken/empty junction LINK only (never the
  target's contents) and recreates it at the final real target.
  ASCII only on purpose: Windows PowerShell 5.1 reads a UTF-8 .ps1
  without BOM as ANSI.
#>
param(
  [string]$Worktree = (Get-Location).Path,
  [string]$Source = 'D:\Temp\ga-doors-v2-20261229',
  [switch]$DryRun,
  [switch]$VerifyOnly,
  [switch]$Repair
)
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'

function Resolve-FinalTarget([string]$Path) {
  $seen = @()
  $p = $Path
  while ($true) {
    if (-not (Test-Path $p)) { return $null }
    $item = Get-Item $p -Force
    if ($item.LinkType -and $item.Target) {
      $t = @($item.Target)[0]
      if ($seen -contains $t) { Write-Output "CYCLE detected at $p -> $t"; return $null }
      $seen += $p
      $p = $t
    } else {
      return $p
    }
  }
}

function Get-Chain([string]$Path) {
  $chain = @($Path)
  $p = $Path
  while ((Test-Path $p) -and (Get-Item $p -Force).LinkType) {
    $p = @((Get-Item $p -Force).Target)[0]
    $chain += $p
    if ($chain.Count -gt 12) { break }
  }
  return $chain
}

if (-not (Test-Path "$Worktree\backend\package.json")) {
  Write-Output "FAIL: $Worktree does not look like a GA worktree root (backend\package.json missing)"
  exit 2
}
Write-Output "worktree=$Worktree"
Write-Output "source=$Source dryRun=$DryRun verifyOnly=$VerifyOnly repair=$Repair"

$subs = @('backend\node_modules', 'admin\node_modules', 'frontend\node_modules')
foreach ($pkg in Get-ChildItem "$Worktree\packages" -Directory -ErrorAction SilentlyContinue) {
  $subs += "packages\$($pkg.Name)\node_modules"
}
$required = @('backend\node_modules', 'admin\node_modules', 'frontend\node_modules')
$failures = 0

foreach ($sub in $subs) {
  $dest = "$Worktree\$sub"
  $srcPath = "$Source\$sub"
  $final = Resolve-FinalTarget $srcPath
  $chain = Get-Chain $srcPath
  if ($chain.Count -gt 1) { Write-Output "CHAIN $sub : $($chain -join ' -> ')" }

  if (-not $final) {
    if ($required -contains $sub) {
      Write-Output "FAIL $sub : no usable source under $Source (missing or broken chain). Run npm ci in that folder instead."
      $failures++
    } else {
      Write-Output "SKIP $sub : donor has no node_modules for this package (known: disable-react-devtools). Run npm ci there only if you build that package."
    }
    continue
  }
  $finalCount = (Get-ChildItem $final -ErrorAction SilentlyContinue).Count
  if ($finalCount -eq 0) {
    Write-Output "FAIL $sub : final target $final is EMPTY (count 0) - the broken-chain failure. Refusing to junction to it."
    $failures++
    continue
  }

  # Lock drift warning: junctioned modules were installed from the
  # donor's lockfile, not this worktree's.
  $rel = Split-Path $sub -Parent
  $destLock = "$Worktree\$rel\package-lock.json"
  $finalLock = "$(Split-Path $final -Parent)\package-lock.json"
  if ((Test-Path $destLock) -and (Test-Path $finalLock)) {
    $a = (Get-FileHash $destLock -Algorithm SHA256).Hash
    $b = (Get-FileHash $finalLock -Algorithm SHA256).Hash
    if ($a -ne $b) { Write-Output "WARN $sub : package-lock.json differs from the install donor ($finalLock) - junctioned modules may not match this worktree's lock. Prefer npm ci if a check fails strangely." }
  }

  if (Test-Path $dest) {
    $destFinal = Resolve-FinalTarget $dest
    $destCount = if ($destFinal) { (Get-ChildItem $destFinal -ErrorAction SilentlyContinue).Count } else { 0 }
    $link = (Get-Item $dest -Force).LinkType
    if ($destCount -gt 0) {
      Write-Output "OK   $sub : present link=$link final=$destFinal count=$destCount"
      continue
    }
    Write-Output "BROKEN $sub : present but resolves empty (link=$link final=$destFinal)"
    if ($VerifyOnly -or $DryRun) { $failures++; continue }
    if (-not $Repair) {
      Write-Output "       rerun with -Repair to replace the junction link (target contents are never deleted)"
      $failures++; continue
    }
    if (-not $link) {
      Write-Output "FAIL $sub : broken path is a real directory, not a junction - refusing to delete it. Inspect by hand."
      $failures++; continue
    }
    [System.IO.Directory]::Delete($dest, $false)
    Write-Output "       removed broken junction link $dest"
  }

  if ($VerifyOnly) {
    Write-Output "MISSING $sub : not junctioned yet (final target would be $final count=$finalCount)"
    if ($required -contains $sub) { $failures++ }
    continue
  }
  if ($DryRun) {
    Write-Output "DRY  $sub : would junction -> $final count=$finalCount"
    continue
  }
  New-Item -ItemType Junction -Path $dest -Target $final | Out-Null
  $count = (Get-ChildItem $dest -ErrorAction SilentlyContinue).Count
  Write-Output "LINK $sub -> $final count=$count"
  if ($count -eq 0) { $failures++ }
}

foreach ($bin in @(
  'backend\node_modules\.bin\jest.cmd',
  'backend\node_modules\.bin\tsc.cmd',
  'backend\node_modules\.bin\eslint.cmd',
  'admin\node_modules\.bin\tsc.cmd',
  'frontend\node_modules\.bin\tsc.cmd'
)) {
  $exists = Test-Path "$Worktree\$bin"
  Write-Output "BIN $bin exists=$exists"
  if (-not $exists -and -not $DryRun) { $failures++ }
}

if ($failures -gt 0) {
  Write-Output "BOOTSTRAP-FAIL failures=$failures"
  exit 1
}
Write-Output "BOOTSTRAP-OK"
exit 0
