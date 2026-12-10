# StageMind Remote (Android)

A small native Android shell around StageMind's own `/remote` page. The server
is still the single source of truth: pairing, the revision check, the STOP latch
and every button come from the web remote the server ships. The app adds only
what a browser tab can't do well.

| Feature | Notes |
| --- | --- |
| Volume keys = Next / Previous | Volume Down = Next, Volume Up = Previous (swappable). Holding a key does **not** repeat. STOP is never on a hardware key. Haptic confirm / reject. |
| Screen stays on | Only while the remote is showing. |
| Plain-HTTP LAN | Works over `npm run stage:lan` without the HTTPS a PWA install needs. |
| Remembered server | Type `192.168.1.20` once; port defaults to 3000. |
| Real "forget pairing" | Clears the HttpOnly `sm_remote` cookie, which the page's own Unpair button can't do. |
| Locked navigation | Only the StageMind host you entered can load; everything else is refused. |

Back opens the menu: **Reload · Change server · Forget pairing · Exit**.

## Build

Requires JDK 17+ and the Android SDK (platform 35).

```bash
cd android
echo "sdk.dir=$HOME/Android/Sdk" > local.properties   # or set ANDROID_HOME
./gradlew assembleDebug
# -> app/build/outputs/apk/debug/app-debug.apk
```

Install: `adb install -r app/build/outputs/apk/debug/app-debug.apk`, or copy the
APK to the phone and allow "Install unknown apps" for your file manager.

## Use

1. On the laptop: `DIRECTOR_TOKEN=$(openssl rand -hex 24) npm run stage:lan`, then `hostname -I`.
2. In the app: enter the laptop's IP and tap **Connect**.
3. In the director console: **Pair a phone**, then type the code into the app.

No dependencies beyond the platform WebView. minSdk 26 (Android 8.0), targetSdk 35.
Release signing is intentionally not configured; keep the keystore off the repo.
