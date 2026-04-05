# Speak&Note

Real-time, on-device voice transcription for Android. No internet required — audio never leaves your phone.

<p align="left">
  <a href="../../releases/latest/download/app-release.apk">
    <img src="https://img.shields.io/badge/Download%20APK-Latest-brightgreen?style=for-the-badge&logo=android" alt="Download APK" />
  </a>
  <a href="https://github.com/emergingsana123/Speak-Note/actions/workflows/release-apk.yml">
    <img src="https://github.com/emergingsana123/Speak-Note/actions/workflows/release-apk.yml/badge.svg" alt="APK Release Workflow" />
  </a>
</p>

---

## Features

- **Real-time transcription** — text streams as you speak
- **9 languages** — English, Spanish, French, German, Chinese, Japanese, Korean, Portuguese, Auto-detect
- **Fully offline** — no API keys, no network, no data sent anywhere
- **Persistent history** — transcriptions saved locally across sessions
- **Copy & Share** — one-tap clipboard copy or share to any app
- **Clean minimal UI** — focused on the content, not the chrome

---

## Built with

| | |
|---|---|
| [React Native](https://reactnative.dev) | Cross-platform mobile framework |
| [whisper.rn](https://github.com/mybigday/whisper.rn) | React Native bindings for whisper.cpp |
| [OpenAI Whisper](https://github.com/openai/whisper) (`ggml-tiny-q5_1`) | On-device speech recognition model (~30 MB) |
| AsyncStorage | Local persistence for transcription history |

---

## Install APK

1. Download **[Latest app-release.apk](../../releases/latest/download/app-release.apk)**
2. Open the file on your Android device
3. Tap **Install** (enable "Install from unknown sources" if prompted)

Requires Android 7.0+ (API 24)

---

## Build from source

### Prerequisites

- Node.js 18+
- Android Studio with NDK `24.0.8215888`+
- Android device or emulator (API 24+)

### Setup

```sh
git clone https://github.com/emergingsana123/Speak-Note
cd Speak-Note
npm install
```

Download the Whisper model into `assets/`:

```sh
curl -L "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny-q5_1.bin" \
  -o assets/ggml-tiny-q5_1.bin
```

### Run

```sh
# Terminal 1
npx react-native start

# Terminal 2
npx react-native run-android
```

---

## GitHub APK Releases

APK publishing is automated with GitHub Actions.

1. Push this project to the repository
2. Create a version tag and push it, for example:

```sh
git tag v1.0.0
git push origin v1.0.0
```

3. The workflow builds `app-release.apk` and attaches it to the GitHub Release

After the first release, the download button above always points to the latest APK.
