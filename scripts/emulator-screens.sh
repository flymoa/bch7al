#!/usr/bin/env bash
# Only run on the disposable emulator built by play-screenshots.yml.
set -euo pipefail
test "$(adb shell getprop ro.kernel.qemu | tr -d '\r')" = 1
mkdir -p screenshots
adb shell wm size 1080x1920
adb shell wm density 420
adb shell cmd connectivity airplane-mode enable
adb shell input keyevent 82
adb install android/app/build/outputs/apk/release/app-release.apk
pkg=com.bch7al.app
adb shell am start -W -n "$pkg/.MainActivity"
sleep 10
capture() {
  adb shell dumpsys activity activities | grep -E 'mResumedActivity|topResumedActivity' | grep "$pkg" >/dev/null || {
    adb logcat -d -s AndroidRuntime:E ReactNativeJS:E | tail -60
    exit 1
  }
  adb exec-out screencap -p > "screenshots/$1.png"
}
capture 01-accueil
for route in products list month 'trip/new?scan=photo'; do
  adb shell am start -W -a android.intent.action.VIEW -d "bch7al:///$route" "$pkg"
  sleep 5
  case "$route" in
    products) capture 02-produits ;;
    list) capture 03-liste ;;
    month) capture 04-mois ;;
    *) capture 05-ticket ;;
  esac
done
adb shell uiautomator dump /sdcard/receipt.xml
adb exec-out cat /sdcard/receipt.xml > /tmp/receipt.xml
grep -qi 'lait' /tmp/receipt.xml
grep -qi 'sucre' /tmp/receipt.xml
