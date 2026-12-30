# Flashes the images made by build.js through fastbootd. ERASES ALL USER DATA.
param([string]$Images = 'out', [switch]$CheckOnly)
$repo = Split-Path $PSScriptRoot -Parent
$fb   = Join-Path $PSScriptRoot 'fastbootd.js'
$usb  = Join-Path $repo 'node_modules\usb'

function Stop-Flash($m) { Write-Host "`nSTOPPED: $m" -ForegroundColor Red; exit 1 }
function Invoke-Fb {
    node $fb $usb 1782 4ee0 @args | Where-Object { $_ -match '> |<-|ERR|NO_DEVICE|OKAY|FAIL|DONE' } | Out-Host
    return ($LASTEXITCODE -eq 0)
}
function Test-Fastbootd {
    return [bool](@(Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.InstanceId -match 'VID_1782&PID_4EE0' }).Count)
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Stop-Flash 'node is not in PATH' }
if (-not (Test-Path "$usb\index.js")) { Stop-Flash 'run "npm install" in the repository folder first' }
if (-not (Test-Path "$Images\SHA256SUMS.txt")) { Stop-Flash "no $Images\SHA256SUMS.txt, run build.js first" }
$img = (Resolve-Path $Images).Path
$sums = @{}
foreach ($l in Get-Content "$img\SHA256SUMS.txt") { if ($l -match '^([0-9a-f]{64})  (\S+)$') { $sums[$Matches[2]] = $Matches[1] } }
foreach ($f in 'boot_a.img', 'system_a.img', 'vbmeta_a.img', 'vbmeta_system_a.img') {
    if (-not $sums[$f] -or -not (Test-Path "$img\$f")) { Stop-Flash "$f is missing" }
    if ((Get-FileHash "$img\$f" -Algorithm SHA256).Hash -ne $sums[$f]) { Stop-Flash "$f is damaged" }
}
node "$PSScriptRoot\verify.js" "$img\vbmeta_a.img" "$img\boot_a.img" "$img\vbmeta_system_a.img" | Out-Host
if ($LASTEXITCODE) { Stop-Flash 'signature check failed' }
node $fb $usb 1782 4ee0 selftest | Out-Null
if ($LASTEXITCODE) { Stop-Flash 'the USB tool does not start' }
Write-Host 'Images and tools are fine.' -ForegroundColor Green
if ($CheckOnly) { Write-Host 'Check only: the tablet was not touched.'; exit 0 }

Write-Host "`nThis ERASES EVERYTHING on the tablet: apps, files, accounts." -ForegroundColor Yellow
Write-Host 'Battery must be at least 30%. Do not unplug the cable until the end.'
if ((Read-Host 'Type ERASE to continue') -cne 'ERASE') { Stop-Flash 'not confirmed, nothing was written' }

if (-not (Test-Fastbootd)) {
    $dev = @()
    if (Get-Command adb -ErrorAction SilentlyContinue) { $dev = @((adb devices) | Where-Object { $_ -match '\sdevice$' }) }
    if ($dev.Count -gt 1) { Stop-Flash 'more than one device is connected, leave only the tablet' }
    if ($dev.Count -eq 1) {
        $lvl = [int]((adb shell 'dumpsys battery | grep level') -replace '\D', '')
        if ($lvl -lt 30) { Stop-Flash "battery is at $lvl%" }
        adb reboot fastboot
    } else { Write-Host 'No adb. Enter Recovery -> Enter fastboot on the tablet, then plug in the cable.' }
    Write-Host 'Waiting for fastbootd (up to 10 min)...'
    $t = Get-Date
    while (-not (Test-Fastbootd)) {
        if (((Get-Date) - $t).TotalMinutes -gt 10) { Stop-Flash 'fastbootd did not appear, nothing was written' }
        Start-Sleep 2
    }
    Start-Sleep 2
}
$v = (node $fb $usb 1782 4ee0 getvars 'product,current-slot,unlocked,is-logical:system_a,is-logical:product_a') -join "`n"
Write-Host $v
if ($v -notmatch 'product -> P30HD' -or $v -notmatch 'current-slot -> a' -or $v -notmatch 'unlocked -> yes' -or $v -notmatch 'is-logical:system_a -> yes') {
    Stop-Flash 'not a P30HD on slot a with an unlocked bootloader, nothing was written'
}

$left = 'The tablet is still in fastbootd. Do NOT reboot it, run this script again.'
if ($v -match 'is-logical:product_a -> yes') { if (-not (Invoke-Fb raw 'delete-logical-partition:product_a')) { Stop-Flash "delete product_a. $left" } }
if (-not (Invoke-Fb raw 'resize-logical-partition:system_a:2147483648'))   { Stop-Flash "resize system_a. $left" }
if (-not (Invoke-Fb sparse "$img\system_a.img" system_a))                  { Stop-Flash "write system_a. $left" }
if (-not (Invoke-Fb flash "$img\vbmeta_system_a.img" vbmeta_system_a))     { Stop-Flash "write vbmeta_system_a. $left" }
if (-not (Invoke-Fb flash "$img\boot_a.img" boot_a))                       { Stop-Flash "write boot_a. $left" }
if (-not (Invoke-Fb flash "$img\vbmeta_a.img" vbmeta_a))                   { Stop-Flash "write vbmeta_a. $left" }
if (-not (Invoke-Fb raw 'erase:userdata'))                                 { Stop-Flash "erase userdata. $left" }
if (-not (Invoke-Fb raw 'erase:metadata'))                                 { Stop-Flash "erase metadata. $left" }
[void](Invoke-Fb reboot)
Write-Host "`nDONE. The first boot takes about 1-3 minutes." -ForegroundColor Green
