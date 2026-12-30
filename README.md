# LineageOS 19.1 + Magisk on Teclast P30HD (M5P1)

[Українською](README.uk.md)

How to get Android 12 (LineageOS 19.1 GSI) with working Magisk root on this Unisoc SC9863A tablet, where a normally patched boot image ends in a boot loop.

> **Read this first**
> - Tested on **one** tablet: P30HD (M5P1), stock firmware `RP1A.201005.001/7443` (Android 11), slot `a`. Another revision may not boot.
> - **All data on the tablet is erased.**
> - Have the stock PAC firmware and Unisoc's UpgradeDownload working on your PC **before** you start. That is the way back if nothing else boots.
> - You do this at your own risk.

This repository has scripts and instructions only. It contains no firmware, no keys and no apps: you download those yourself.

## Why plain Magisk fails here

The bootloader keeps checking the boot image even when it is unlocked.

| What was tried | Result |
|---|---|
| Magisk-patched boot + vbmeta with verification disabled (`flags=3`) | Reboots about every second |
| Patched boot re-signed, vbmeta updated, data **not** erased | Hangs on the second boot animation |
| The same images, then `userdata` **and** `metadata` erased | **Boots, root works, survives reboots** |

So three things are needed together:

1. The patched boot must have a valid AVB signature.
2. The main vbmeta must name that signing key for `boot` (and for `vbmeta_system`, because the system is replaced), with `flags=0`.
3. `userdata` and `metadata` must be erased. The likely reason is that the old encrypted data can no longer be opened; this is not proven.

This is possible because the key that signs the main vbmeta of this firmware is the public one shipped with the [unisoc-unlock](https://github.com/patrislav1/unisoc-unlock) tool (public key SHA-1 `2597c218aae470a130f61162feaae70afd97f011`). `build.js` stops if your firmware uses another key.

## What you need

- Windows 10/11 x64, [Node.js](https://nodejs.org) 16 or newer, [Android platform-tools](https://developer.android.com/tools/releases/platform-tools) (`adb` in PATH).
- An **unlocked bootloader**. unisoc-unlock does this. Unlocking erases the tablet too.
- The stock firmware for your exact revision, from Teclast.
- [Magisk 31.1](https://github.com/topjohnwu/Magisk/releases/tag/v31.1) APK.
- LineageOS 19.1 GSI by AndyYan, `lineage-19.1-20250606-UNOFFICIAL-arm64_bvN.img.gz`.
- `rsa4096_vbmeta.pem` from the unisoc-unlock package:
  `pip download unisoc-unlock --no-deps`, then open the `.whl` as a ZIP archive.
- The WinUSB driver for the tablet in fastbootd mode (`USB 1782:4EE0`), for example installed with [Zadig](https://zadig.akeo.ie). Google's `fastboot.exe` did not see the tablet in this mode, so a small client is included.

Checksums of the files used in the test:

| File | SHA-256 |
|---|---|
| Magisk-v31.1.apk | `89cefac0a318afa39fb3880c45c87b036c05bc1ebf02a7a715b7f8d7c26ac6e7` |
| lineage-19.1-20250606-UNOFFICIAL-arm64_bvN.img.gz | `c3d4e8c2034c9acd272c5551e30f2b0791d2c7121df56fcc2dbda720fc0ac997` |
| stock `boot.img` | `8471f731f0c15d36570e8b2f02b9f58c32b42a452a20ade16d8a689b29c89735` |
| stock `vbmeta-sign.img` | `2fd69d4271afc1d37818f1a8f3bc8f8614647cab6841ab0364cfafbcfba28c0b` |

## Steps

Run everything in PowerShell from the repository folder. If Windows blocks the `.ps1` files, start them as `powershell -ExecutionPolicy Bypass -File scripts\...`.

**1. Install the USB module**

```powershell
npm install
```

**2. Get the stock images.** Load the PAC in UpgradeDownload (do not start flashing). It unpacks the files to `Upgrade Tools\ImageFiles\PAC_...`. Copy `boot.img` and `vbmeta-sign.img` from there.

**3. Patch boot with Magisk.** The tablet must be running Android with USB debugging on. This step flashes nothing.

```powershell
.\scripts\patch-boot.ps1 -MagiskApk Magisk-v31.1.apk -StockBoot boot.img
```

A few `Failed to patch` lines after `Loading dtbs` were also there in the working build. What matters is `OK:` on the last line.

**4. Build the signed images**

```powershell
node scripts/build.js --vbmeta vbmeta-sign.img --stock-boot boot.img --magisk-boot magisk_patched.img --gsi lineage-19.1-20250606-UNOFFICIAL-arm64_bvN.img.gz --key rsa4096_vbmeta.pem
```

It must end with `BUILD OK`. The images are in `out`.

**5. Check, then flash**

```powershell
.\scripts\flash.ps1 -CheckOnly
```

```powershell
.\scripts\flash.ps1
```

The script deletes the `product_a` partition to make room, resizes `system_a` to 2 GiB, writes the four images and erases the data. Writing takes about two minutes.

**6. Finish on the tablet.** Set up Android, turn on USB debugging, then:

```powershell
adb install Magisk-v31.1.apk
```

Magisk 31.1 showed no root prompt on this tablet. Add each app by hand: **Magisk → Superuser → "+"**.

## Useful settings

```powershell
adb shell wm density 240
```

This gives the tablet layout on the 1200x1920 screen. To make every app follow auto-rotation:

```powershell
adb shell wm set-ignore-orientation-request true
```

microG works on this GSI without extra patches for signature spoofing. Its device certification was left off, so apps that require Play Integrity should not be expected to work.

## If it does not boot

**Recovery works.** Unplug the cable, turn the tablet off, hold Volume Up + Power (try Volume Down if that fails). On the "No command" screen hold Power and tap Volume Up. Choose **Enter fastboot**, plug the cable in and run `flash.ps1` again.

**Nothing works.** Flash the stock PAC with UpgradeDownload: start it, then connect the powered-off tablet while holding Volume Down. This also erases everything.

## Do not

- Do not use **Direct install** in Magisk. It rewrites boot without the signature. To update Magisk, repeat steps 3-5.
- Do not lock the bootloader.
- Do not run `adb disable-verity` or `adb remount`. On this tablet it ended in a boot loop that only the PAC fixed.
- Do not mix images from different builds. They only match each other.
- Android 13/14: an Android 14 GSI did not boot on this tablet's Android 11 vendor partition.

## What was verified

- `build.js` reproduces, byte for byte, the four images that run on the test tablet (with the same boot salt; normally the salt is random, so your `boot_a.img` hash will differ).
- The flashing commands and their order are the ones used on that tablet. `flash.ps1` itself was only run with `-CheckOnly`.

## License

The scripts are under the [MIT license](LICENSE). Magisk, LineageOS, microG and the Teclast firmware belong to their owners. This project is not affiliated with any of them.
