# Lazuli Client

[lazuli-provision](https://github.com/Sble0915/lazuli-provision) Ubuntu 서버와 연동되는 **Tauri v2 기반 SSH · SFTP · RDP 통합 올인원 클라이언트**입니다.  
Windows / macOS 데스크톱을 1차 지원하며, `crates/lazuli-core` + `#[tauri::mobile_entry_point]` 구조로 향후 Android 확장을 고려해 설계되었습니다.

## 주요 기능 (Phase 1 MVP)

* **내장 SSH 터미널 (`xterm.js` + `russh`)**: 비밀번호 및 SSH 개인키 인증, PTY 리사이즈, Keepalive 지원
* **자동 백그라운드 RDP 터널링**: SSH 연결 시 `127.0.0.1:<임시포트> → 원격 127.0.0.1:3389` 터널 자동 생성
* **`lazuli-app` 자동 감지 (OSC 777)**: CLI에서 `lazuli-app <명령어>` 실행 시 시그널을 즉시 감지해 **CLI 창을 덮지 않고** 별도 RDP 창을 자동 실행
* **원클릭 `[Desktop RDP]`**: 클릭 한 번으로 동적 해상도(`dynamic resolution:i:1`), 클립보드, 오디오가 적용된 XFCE 데스크톱 실행
* **SFTP 파일 탐색기 (`russh-sftp`)**: 기존 SSH 연결을 재사용해 디렉터리 탐색, 업로드/다운로드(진행률 표시), 폴더 생성/삭제 및 원격 GUI(`lazuli-app xdg-open`) 바로 열기 지원
* **비파괴적 멀티탭 & 데스크톱 분할 뷰**: 탭 전환 시에도 CLI 버퍼와 로그 스트림이 유지되며, 데스크톱에서는 좌우 분할 뷰(CLI + SFTP) 지원

## 로컬 개발 및 빌드

```bash
# 의존성 설치
npm install

# Rust 코어 테스트
cargo test -p lazuli-core

# 프론트엔드 빌드 검증
npm run build

# Tauri 데스크톱 개발 모드 실행 (Windows / macOS)
npm run tauri dev

# 설치 파일 빌드 (.msi/.exe on Windows, .dmg on macOS)
npm run tauri build
```
