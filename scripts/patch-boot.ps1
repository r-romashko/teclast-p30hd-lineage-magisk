# Patches the stock boot image with Magisk's own script, on the tablet, in /data/local/tmp. Flashes nothing, needs no root.
param(
    [Parameter(Mandatory)][string]$MagiskApk,
    [Parameter(Mandatory)][string]$StockBoot,
    [string]$Out = 'magisk_patched.img'
)
$ErrorActionPreference = 'Stop'
if (-not (Get-Command adb -ErrorAction SilentlyContinue)) { throw 'adb is not in PATH' }
$dev = @((adb devices) | Where-Object { $_ -match '\sdevice$' })
if ($dev.Count -ne 1) { throw "exactly one authorized device must be connected, found $($dev.Count)" }
if ((adb shell getprop ro.product.cpu.abi) -ne 'arm64-v8a') { throw 'the device is not arm64' }

$tmp = Join-Path ([IO.Path]::GetTempPath()) ('mgk-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory $tmp | Out-Null
$r = '/data/local/tmp/mgk'
try {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $map = @{
        'assets/boot_patch.sh' = 'boot_patch.sh'; 'assets/util_functions.sh' = 'util_functions.sh'
        'lib/arm64-v8a/libmagiskinit.so' = 'magiskinit'; 'lib/arm64-v8a/libmagisk.so' = 'magisk'
        'lib/arm64-v8a/libmagiskboot.so' = 'magiskboot'; 'lib/arm64-v8a/libinit-ld.so' = 'init-ld'
    }
    $zip = [IO.Compression.ZipFile]::OpenRead((Resolve-Path $MagiskApk).Path)
    try {
        foreach ($k in $map.Keys) {
            $e = $zip.GetEntry($k); if (-not $e) { throw "$k is missing in the APK (tested with Magisk 31.1)" }
            [IO.Compression.ZipFileExtensions]::ExtractToFile($e, (Join-Path $tmp $map[$k]))
        }
    } finally { $zip.Dispose() }
    Copy-Item $StockBoot (Join-Path $tmp 'boot.img')

    adb shell "rm -rf $r; mkdir -p $r"
    foreach ($f in Get-ChildItem $tmp -File) {
        adb push $f.FullName "$r/$($f.Name)" | Out-Null
        if ($LASTEXITCODE) { throw "push failed: $($f.Name)" }
    }
    adb shell "cd $r && chmod 755 * && KEEPVERITY=true KEEPFORCEENCRYPT=true PATCHVBMETAFLAG=false RECOVERYMODE=false LEGACYSAR=false sh ./boot_patch.sh boot.img"
    if ($LASTEXITCODE) { throw 'boot_patch.sh failed' }
    adb pull "$r/new-boot.img" $Out | Out-Null
    if ($LASTEXITCODE) { throw 'pull failed' }
    $there = ((adb shell "sha256sum $r/new-boot.img") -split '\s+')[0]
    if ((Get-FileHash $Out -Algorithm SHA256).Hash -ne $there) { throw 'the pulled file is damaged' }
    Write-Host "OK: $Out (not signed yet, do not flash it directly)"
} finally {
    adb shell "rm -rf $r"
    Remove-Item $tmp -Recurse -Force
}
