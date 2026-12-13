#!/bin/bash
# Walk the installed APK on a USB-connected phone and keep screenshots.
# Usage: bash jarvis/scripts/device-walk.sh
set -u
A=/c/android-sdk/platform-tools/adb.exe
DIR=docs/phone
mkdir -p "$DIR"

shot() {
  $A exec-out screencap -p > "$DIR/$1.png"
  ffmpeg -y -loglevel error -i "$DIR/$1.png" -vf scale=460:-1 "$DIR/pv-$1.png"
}

focus() {
  if $A shell dumpsys window 2>/dev/null | grep -m1 mCurrentFocus | grep -q jarvis; then
    echo "focus: app"
  else
    echo "focus: OTHER -> abort"
    return 1
  fi
}

echo "== unlock"
$A shell am force-stop com.starkindustries.jarvis
sleep 1
$A shell am start -n com.starkindustries.jarvis/.MainActivity >/dev/null 2>&1
sleep 4
$A shell input tap 444 1362
sleep 2
$A shell input text 2468
sleep 1
$A shell input keyevent 66
sleep 4
focus || exit 1
shot s1-talk

echo "== talk"
$A shell input tap 540 2062
sleep 2
$A shell input text "How%smuch%sRAM%sam%sI%susing"
sleep 1
$A shell input keyevent 66
sleep 16
focus || exit 1
shot s2-talk-answer

echo "== touch"
$A shell input tap 324 2188
sleep 2
focus || exit 1
shot s3-touch

echo "== view"
$A shell input tap 540 2188
sleep 3
focus || exit 1
shot s4-view

echo "== sys"
$A shell input tap 756 2188
sleep 4
focus || exit 1
shot s5-sys

echo "== deck"
$A shell input tap 972 2188
sleep 2
focus || exit 1
shot s6-deck

echo "== ring"
curl -s -m 5 -X POST http://127.0.0.1:3311/api/ping -H "Host: 127.0.0.1:3311" >/dev/null
sleep 4
focus || exit 1
shot s7-ring

echo "done"
