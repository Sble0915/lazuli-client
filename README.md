<div align="center">

# Lazuli Client

**SSH CLI · SFTP · 내장 IronRDP · 멀티 홉 ProxyJump**를 하나의 앱에서 제공하는  
Tauri v2 기반 크로스플랫폼 올인원 원격 접속 클라이언트

[![License: MIT](https://img.shields.io/badge/License-MIT-cba6f7.svg?style=flat-square)](./LICENSE)
[![Release](https://img.shields.io/github/v/release/Sble0915/lazuli-client?style=flat-square&label=Release&color=89b4fa)](https://github.com/Sble0915/lazuli-client/releases/latest)
[![Platforms](https://img.shields.io/badge/Platforms-Windows%20%7C%20macOS%20%7C%20Android-a6e3a1.svg?style=flat-square)](#다운로드-및-설치)
[![Tech](https://img.shields.io/badge/Built%20with-Tauri%20v2%20%C2%B7%20Rust%20%C2%B7%20React-f9e2af.svg?style=flat-square)](#아키텍처)

[최신 버전 다운로드](https://github.com/Sble0915/lazuli-client/releases/latest) · [변경 이력](./CHANGELOG.md) · [주요 기능](#주요-기능) · [아키텍처](#아키텍처) · [로컬 개발 및 빌드](#로컬-개발-및-빌드) · [라이선스](#라이선스)

</div>

---

## 소개

**Lazuli Client**는 일반 리눅스 서버 및 [lazuli-provision](https://github.com/Sble0915/lazuli-provision) 기반 Ubuntu 원격 데스크톱 환경에 쾌적하게 접속할 수 있도록 만든 통합 클라이언트입니다.  
Windows, macOS(Apple Silicon), Android에서 별도의 외부 터미널·SFTP·RDP 앱을 오갈 필요 없이 **단일 SSH 세션 안에서 CLI, 파일 탐색기(SFTP), 그래픽 화면(RDP)을 비파괴적으로 즉시 전환**할 수 있습니다.

---

## 주요 기능

### 1. SSH CLI 터미널 (`xterm.js` + `russh`)
- **다양한 인증 및 저장**: 비밀번호(저장 토글 및 변경/실패 시 재입력 팝업)와 SSH 개인키(파일 경로 / Android용 PEM 본문 붙여넣기)를 모두 지원합니다.
- **비차단 다중 세션 연결**: 한 서버에 연결을 시도하는 동안에도 다른 서버에 즉시 접속할 수 있으며, 단계별 타임아웃(15초)·즉시 취소·백그라운드 전환을 지원합니다.
- **단축키 옵션 (`옵션` 모달)**:
  - `Ctrl+V` 기본 붙여넣기 모드 (`Ctrl+Shift+V`를 기존 `^V` 리터럴 입력으로 자동 스왑)
  - 텍스트 선택 시 `Ctrl+C` 스마트 복사 (미선택 시 기존 `SIGINT` 유지)
- **모바일 편의 기능**: 보조 특수키 바(`Esc`, `Tab`, `Ctrl`, `Alt`, 방향키) 및 Android 포커스 이탈 시에도 SSH/SFTP 세션을 유지하는 백그라운드 Keepalive 지원.

### 2. SFTP 파일 탐색기 (`russh-sftp`)
- **직접 경로 입력 주소 표시줄**: 절대 경로(`/var/log`), 홈 경로(`~`, `~/project`), 상대 경로(`subdir`, `../`)를 직접 입력해 바로 이동할 수 있으며, 홈(`~`) 바로가기 버튼을 제공합니다.
- **세션 내 위치 및 설정 유지**: 같은 세션에서 `CLI` / `RDP` / `SFTP` 화면이나 다른 탭으로 전환했다가 돌아와도 마지막 경로가 유지됩니다(재접속 시 홈 디렉터리로 초기화). 숨김 파일 표시 상태는 앱 재실행 후에도 기억합니다.
- **다중 파일 동시 전송 큐**: 여러 파일의 동시 업로드/다운로드를 통합 전송 패널에서 파일별 진행률·전체 진행률로 확인할 수 있습니다(데스크톱 체크박스 다중 선택 일괄 다운로드 및 파일 드래그&드롭 업로드 지원).

### 3. 내장 RDP 뷰어 (`IronRDP` + HTML5 Canvas) & `lazuli-app` 연동
- **자동 백그라운드 RDP 터널링**: SSH 연결 시 `127.0.0.1:<임시포트> → 원격 127.0.0.1:3389` 로컬 포트 포워딩을 자동으로 구성합니다.
- **인앱 RDP 렌더링**: 별도 외부 RDP 앱 없이 앱 내부 탭에서 `xrdp` 화면을 직접 표시합니다(데스크톱에서는 OS 외부 `mstsc`/Windows App 실행 옵션도 제공).
- **모바일 입력 및 화면 대응**: 동적 해상도 조절(`DisplayControl`), 터치 제스처(탭 클릭, 롱프레스/토글 우클릭, 2손가락 스크롤, 핀치 줌), 모바일 소프트 키보드 및 한글 IME 유니코드 입력 지원.
- **`lazuli-app` 자동 감지 (OSC 777)**: CLI에서 `lazuli-app <명령어>`를 실행하면 시그널을 감지해 **CLI 세션을 유지한 채** `RDP` 탭으로 자동 전환합니다.

### 4. 네이티브 멀티 홉 `ProxyJump`
- `russh` 기반으로 Windows·macOS·Android 전 플랫폼에서 SSH, SFTP, RDP 트래픽 전체가 경유(Bastion) 서버를 통과합니다.
  - **저장된 서버 선택**: 등록된 서버 프로필을 경유 서버로 지정 (다중 홉 체인 및 순환 참조 방지 지원)
  - **직접 입력**: 별도 프로필 없이 경유 서버의 호스트·포트·계정·인증 정보를 대상 서버에 직접 입력

### 5. 크로스플랫폼 런처 자동 업데이트
- 앱 실행 시 1회 자동 확인 및 사이드바/상단 바에서 언제든 수동 확인이 가능합니다.
- 모든 플랫폼에서 SHA-256 무결성 검증을 수행하며, **Windows 설치형**, **Windows 포터블(제자리 자동 교체)**, **macOS(자동 마운트·`xattr -cr`·재실행)**, **Android(고정 Release Keystore 서명 APK 덮어쓰기)** 업데이트를 지원합니다.

---

## 다운로드 및 설치

사전 빌드된 실행 파일은 GitHub Releases에서 바로 내려받을 수 있습니다.

> **[Lazuli Client Releases (최신 버전 다운로드)](https://github.com/Sble0915/lazuli-client/releases/latest)**

| 플랫폼 | 배포 파일 | 비고 |
| --- | --- | --- |
| **Windows (x64 설치형)** | `Lazuli.Client_<버전>_x64-setup.exe` | 권장, 런처 자동 업데이트 지원 |
| **Windows (x64 MSI)** | `Lazuli.Client_<버전>_x64_en-US.msi` | MSI 패키지 |
| **Windows (x64 포터블)** | `lazuli-client.exe` | 무설치 단일 실행 파일, 자동 교체 지원 |
| **macOS (Apple Silicon)** | `Lazuli.Client_<버전>_aarch64.dmg` | M1~M4 지원 (아래 Gatekeeper 안내 참고) |
| **Android (arm64-v8a)** | `lazuli-client-android-arm64.apk` | 스마트폰 · 태블릿 지원 |

> **macOS 최초 설치 안내**: Apple Developer 공증(Notarization)이 없는 오픈소스 빌드이므로 최초 1회 실행 시 `"손상되어 열 수 없음"` 경고가 뜰 수 있습니다. `Lazuli Client.app`을 `/Applications`로 복사한 뒤 터미널에서 `xattr -cr "/Applications/Lazuli Client.app"`을 한 번 실행해 주세요. *(이후 앱 내 자동 업데이트에서는 자동으로 처리됩니다.)*

---

## 아키텍처

```text
lazuli-client/
├── crates/
│   └── lazuli-core/      # 플랫폼 독립 Rust 코어 (SSH, ProxyJump, SFTP, 포트 포워딩, OSC 777, IronRDP, 업데이터)
├── src-tauri/            # Tauri v2 백엔드, 커맨드 바인딩, 설정/프로필 저장소, Android 네이티브 브리지
│   └── gen/android/      # Android Gradle 프로젝트 및 Foreground Service(SessionKeepAliveService)
└── src/                  # React 19 + TypeScript + Tailwind CSS v4 프론트엔드 (xterm.js, SFTP, IronRDP Canvas)
```

---

## 로컬 개발 및 빌드

### 사전 요구사항
- **공통**: Node.js 22+, Rust (stable)
- **Android 추가 요구사항**: JDK 21, Android SDK (`platforms;android-36`, `build-tools;35.0.0`), Android NDK (`27.2.12479018`), Rust 타깃 (`rustup target add aarch64-linux-android`)

### 데스크톱 (Windows / macOS)

```bash
# 1. 프론트엔드 의존성 설치
npm install

# 2. Rust 코어 단위 테스트
cargo test -p lazuli-core

# 3. 프론트엔드 타입 체크 및 번들 검증
npm run build

# 4. Tauri 데스크톱 개발 모드 실행
npm run tauri dev

# 5. 설치 파일 빌드 (.exe/.msi on Windows, .dmg on macOS)
npm run tauri build
```

### Android (`.apk`)

```bash
export ANDROID_HOME=/path/to/android-sdk
export NDK_HOME="$ANDROID_HOME/ndk/27.2.12479018"

# ARM64 APK 빌드
npx tauri android build --apk --target aarch64

# 출력 경로:
# src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk
```

> 정식 릴리즈 서명 시 `src-tauri/gen/android/keystore.properties` 또는 `LAZULI_KEYSTORE_PATH` / `LAZULI_KEYSTORE_PASSWORD` / `LAZULI_KEY_ALIAS` / `LAZULI_KEY_PASSWORD` 환경변수를 지정할 수 있으며, 미지정 시 테스트 설치가 가능하도록 디버그 키로 자동 서명됩니다.

---

## 라이선스

이 프로젝트는 **[MIT License](./LICENSE)** 하에 배포됩니다.  
Copyright © 2026 Sble0915.
