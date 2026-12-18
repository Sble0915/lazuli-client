# Lazuli Client

[lazuli-provision](https://github.com/Sble0915/lazuli-provision) Ubuntu 서버와 연동되는 **Tauri v2 기반 SSH · SFTP · 내장 RDP 통합 올인원 클라이언트**입니다.  
Windows / macOS 데스크톱과 **Android (.apk)** 를 모두 지원합니다.

## 주요 기능 (Phase 1 + Phase 2)

* **내장 SSH 터미널 (`xterm.js` + `russh`)**: 비밀번호(자동 저장 및 실패 시 재입력 팝업 지원) 및 SSH 개인키(파일 경로 / Android용 PEM 직접 붙여넣기) 인증, PTY 리사이즈, Keepalive, 모바일 보조 키 바(`Esc`, `Tab`, `Ctrl`, `Alt`, 방향키) 지원
* **네이티브 `ProxyJump` (경유 서버) 지원**: 배스천/점프 서버를 **저장된 서버 목록 선택(다중 홉 지원)** 또는 **직접 입력** 중 원하는 방식으로 설정해 내부 망 서버의 SSH·SFTP·RDP를 모두 경유 접속
* **인앱 내장 RDP 뷰어 (`IronRDP` + HTML5 Canvas)**: 별도 외부 RDP 앱 없이 앱 내부 `RDP` 탭에서 `xrdp` 화면을 직접 렌더링 (데스크톱에서는 외부 `mstsc`/Windows App 실행 옵션도 유지)
  * 동적 해상도 조절 (`DisplayControl`), 터치 제스처(탭 클릭, 롱프레스/토글 우클릭, 2손가락 스크롤, 핀치 줌), 모바일 소프트 키보드 및 한글 IME 유니코드 입력 지원
* **자동 백그라운드 RDP 터널링**: SSH 연결 시 `127.0.0.1:<임시포트> → 원격 127.0.0.1:3389` 터널 자동 생성
* **`lazuli-app` 자동 감지 (OSC 777)**: CLI에서 `lazuli-app <명령어>` 실행 시 시그널을 즉시 감지해 **CLI 세션을 유지한 채** `RDP` 탭으로 자동 전환
* **SFTP 파일 탐색기 (`russh-sftp`)**: 기존 SSH 연결을 재사용해 디렉터리 탐색, 업로드/다운로드(진행률 표시), 데스크톱(Windows/macOS) 파일 드래그&드랍 업로드, 폴더 생성/삭제(인앱 확인 모달) 지원
* **반응형 멀티탭 & 분할 뷰**: 모바일에서는 드로어 사이드바 + 비파괴적 `CLI` / `RDP` / `SFTP` 탭 전환, 데스크톱에서는 좌우 분할 뷰(CLI + RDP / CLI + SFTP) 지원

## 로컬 개발 및 빌드

### 데스크톱 (Windows / macOS)

```bash
# 의존성 설치
npm install

# Rust 코어 테스트
cargo test -p lazuli-core

# 프론트엔드 빌드 검증
npm run build

# Tauri 데스크톱 개발 모드 실행
npm run tauri dev

# 설치 파일 빌드 (.msi/.exe on Windows, .dmg on macOS)
npm run tauri build
```

### Android (.apk)

사전 요구사항: JDK 21, Android SDK (`platforms;android-36`, `build-tools;35.0.0`), Android NDK (`27.2.12479018`), Rust Android 타겟(`rustup target add aarch64-linux-android`).

```bash
export ANDROID_HOME=/path/to/android-sdk
export NDK_HOME="$ANDROID_HOME/ndk/27.2.12479018"

# ARM64 (대부분의 최신 Android 기기) APK 빌드
npx tauri android build --apk --target aarch64

# 생성된 APK 위치:
# src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk
```

> 정식 릴리즈 서명 시 `src-tauri/gen/android/keystore.properties` 또는 `LAZULI_KEYSTORE_PATH` / `LAZULI_KEYSTORE_PASSWORD` / `LAZULI_KEY_ALIAS` / `LAZULI_KEY_PASSWORD` 환경변수를 지정할 수 있으며, 미지정 시 테스트 설치가 가능하도록 디버그 키로 자동 서명됩니다.
