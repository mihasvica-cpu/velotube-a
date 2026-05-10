# Velotube Android APK

To je preprosta native Android aplikacija, ki kliče Velotube API:

- `GET /api/health`
- `GET /api/videos?public=1&limit=24`

Video kartice odprejo Vimeo link v brskalniku.

## Lokalni build

```bash
cd android-app
gradle :app:assembleDebug -PAPI_BASE_URL="https://your-domain.example"
```

APK bo tukaj:

```text
android-app/app/build/outputs/apk/debug/app-debug.apk
```

## GitHub Actions build

V GitHub repozitoriju nastavi repository variable:

```text
API_BASE_URL=https://your-domain.example
```

Nato zaženi workflow **Build Android APK**. APK se naloži kot artifact z imenom `velotube-debug-apk`.

Za produkcijo uporabi HTTPS backend. V manifestu je `usesCleartextTraffic="true"`, da deluje tudi s testnimi HTTP strežniki; za produkcijo ga lahko nastaviš na `false`.
