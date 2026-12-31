<div align="center">
  <img src="assets/icon.png" width="80" alt="dalbearXterm">
  <h1>dalbearXterm</h1>
  <p>Serial, SSH, SFTP and PowerShell in one Windows terminal.<br>
  시리얼 장비와 SSH 서버, SFTP 파일, PowerShell을 한 창에서 다루는 Windows 터미널입니다.</p>
  <p><a href="#english">English</a> · <a href="#korean">한국어</a> · <a href="https://github.com/murse2000/dalbearXterm/releases/latest">Download / 다운로드</a></p>
</div>

![Two SSH sessions showing a device log and a firmware build side by side / 장비 로그와 펌웨어 빌드를 나란히 표시한 SSH 2분할 화면](docs/images/terminals-en.png)

*Captured in the Windows app with two local SSH test sessions. The device readings and build output are sample data.*<br>
*Windows 앱에서 로컬 SSH 테스트 세션 두 개를 연결해 캡처했습니다. 장비 측정값과 빌드 출력은 설명용 예시입니다.*

> [v0.9.9](https://github.com/murse2000/dalbearXterm/releases/tag/v0.9.9) restores window dragging in focus mode. Use the thin strip across the top of the window.<br>
> [v0.9.9](https://github.com/murse2000/dalbearXterm/releases/tag/v0.9.9)에서는 집중 모드에서도 창 맨 위의 얇은 영역을 드래그해 창을 옮길 수 있습니다.

<a id="english"></a>

## English

[Installation](#installation) · [Languages](#languages) · [Connections](#connections) · [Workspace](#workspace) · [AI and MCP](#ai-and-mcp) · [Build and test](#build-and-test)

### Installation

Use the [latest Windows release](https://github.com/murse2000/dalbearXterm/releases/latest) for Windows 10 or 11 x64. The native app uses .NET Framework 4.8, Microsoft Edge WebView2 Runtime and a bundled Rust backend.

| Package | Getting started |
| --- | --- |
| `DalbearXterm-win-Setup.exe` | Run the installer. It checks the required runtimes. |
| `DalbearXterm-win-Portable.zip` | Extract the entire archive and open `current\dalbearXterm.exe`. Keep its supporting files together. |

The v0.9.9 Windows binaries are unsigned. Check the release's `SHA256SUMS` before running a download. **Help → Check for updates** checks for newer versions. Download and installation each require consent. Installation closes connections and restarts the app, so finish any running commands first.

### Languages

On **Home**, choose **한국어**, **English**, **日本語** or **简体中文** in the upper left. Korean is the default. The choice is saved on this PC. Use the house icon to return to Home while sessions are open. Switching languages keeps their connections, terminal buffers, saved names and commands intact.

The application translates its own controls, menus and prompts. Shell output, remote filenames and user input keep their original text. Some backend diagnostics and MCP responses may still appear in Korean.

| Japanese · SSH connection | Simplified Chinese · Workbench |
| --- | --- |
| [![SSH setup in Japanese / 일본어 SSH 연결 설정](docs/images/ssh-ja.png)](docs/images/ssh-ja.png) | [![Handoff editor in Simplified Chinese / 중국어 간체 작업 인수인계](docs/images/workbench-zh.png)](docs/images/workbench-zh.png) |

### Connections

Select **+** to open a tab. **Tools** expands the connection bar, Windows menus and controls for the active session. Hide it again to give the terminal more space.

- **Serial** — Connect the device, refresh the port list and choose the COM port. Set the baud rate, data bits, parity, stop bits, flow control and line ending from the device manual. Opening a port can reset some boards. Apply DTR, RTS and BREAK explicitly after connecting. Automatic reconnect requires a USB device that can be identified by its serial number and product information.
- **SSH** — Enter the host, port and username. Choose a password or an OpenSSH/PEM private key. Verify the fingerprint with the server administrator on first use or after a host key change. Saved sessions retain connection settings and the key path. They omit passwords, key contents and passphrases.
- **SFTP** — Select a connected SSH tab and open **Files**. Browse to the remote folder, upload or download, and monitor progress. Check the destination before confirming a replacement. The Workbench editor handles UTF-8 files up to 256 KiB on servers supporting POSIX rename. Replacing a file may affect ownership and permissions.
- **Local PowerShell** — Open a local tab or save a profile with a start directory, environment variables and an optional `.ps1` script. The script runs when the session opens. On Windows, closing or disconnecting a local tab ends the child processes it started, including development servers. Keep the tab open while you need them.

### Workspace

For a firmware test, open a build shell and a device console. Choose **Tools → Split → 2 panes**. Start logging on the device tab, then run the build in the shell. Search for a boot message or select **Filter** to jump to errors, warnings or restarts. Use **HEX** to inspect raw bytes. Highlight rules change the display while preserving copied text and logs.

| Control | What it does |
| --- | --- |
| **Ctrl+Shift+T** / **Ctrl+Shift+N** | Open local PowerShell / set up a serial session |
| **Ctrl+Shift+F** | Search output with case-sensitive and regular-expression options |
| **Ctrl+Shift+P** | Search saved commands. Type `>` to find app actions. Enter sends the selected command to the active session. |
| **Ctrl+,** | Adjust font, line height, padding, scrollback, cursor and highlights |
| **Ctrl+Shift+K** | Open the Workbench for handoff notes, cross-tab search, processes, SSH and tab settings |
| **F2** / **Alt+← or →** | Rename a tab / move it along the tab strip |
| **F11** / **Esc** | Enter / leave focus mode. Drag anywhere along the thin strip at the top to move the window. |
| **↗** / **↙** | Detach a terminal to a separate window / bring the same session back |

Split up to four sessions. Drag a divider to resize, double-click to equalize, or swap panes by dragging their headers. **Sessions → Workspaces** saves tab layout, filters and AI assignments. Restoring a workspace can reopen ports and run local startup scripts. SSH asks for authentication. Commands running before the restore are never replayed.

The **Workbench** can import explicit entries from `~/.ssh/config`, forward ports and resume a tmux session. Review the selected servers before sending a command to multiple hosts. Its process view flags suspected orphan processes and sustained resource growth. Warnings alone do not terminate a process.

### AI and MCP

1. In the native Windows app, open **AI → Enable MCP → Copy config**. Add the copied JSON to your local MCP client. The client starts the bridge with `--mcp`. If an older configuration points to `current\dalbear-backend.exe`, replace it with the newly copied configuration.
2. Pick the intended tab by its `tabId` from `list_tabs`, or right-click a tab to pin it. An AI client can claim one tab with `claim_terminal` and return it with `release_terminal`. Temporary PowerShell tabs close when released or after 90 idle seconds following client disconnection. Manual input or **Keep** retains a tab.
3. Review the command and target on the approval card. Input, app actions and output sharing have separate permissions. Turn on only the permissions you need. Check selected output for secrets before sharing. The startup options are off by default.
4. Open **Monitor** to see clients, pending approvals, active requests and processes. **Automation** contains tool presets, event rules and saved workflows. Avoid credentials in saved steps and handoff notes.

**When a command takes a long time**

| Situation | Action |
| --- | --- |
| Eight ordinary approvals are already pending | Review or reject old cards. Status queries and cancellation have separate capacity. Cancelling a pending request removes its card. It does not automatically interrupt a running command. |
| A standalone `run_command` returns `state=running` | Read the `jobId` in the JSON inside `output`. Use `wait_for_job` or `get_job_output` with that ID. Do not resend the command. The default response wait is 45 seconds, configurable via `waitMs` from 1 to 85000 ms. |
| You need to stop a job | Use `cancel_job` or `cancel_command` from the owning client. The usual input approval checks still apply. Check job status to confirm termination. |
| A client loses its connection | Reconnect, inspect `list_jobs` and the tab, then decide whether any new action is needed. The app does not replay interrupted commands. |

### Build and test

Use Windows x64, Node.js 22.12 or later, .NET SDK 8, Rust stable with the MSVC target and the Visual Studio C++ build tools. From the repository root in PowerShell, run the following.

```powershell
npm ci --ignore-scripts
npm run typecheck
npm test
npm run package:native -- --qa
$env:DALBEAR_NATIVE_EXE = (Resolve-Path release/qa-win-x64/dalbearXterm.exe).Path
npm run test:native:languages
npm run test:mcp-queue
npm run test:native
```

The language test uses an isolated profile and a local SSH fixture. Screenshots go to `test-results/languages`. Set `$env:DALBEAR_DOCS = '1'` for that test to refresh the four images under `docs/images`. The label catalog is [src/ui-text.json](src/ui-text.json). Each Korean source string maps to English, Japanese and Simplified Chinese in that order.

---

<a id="korean"></a>

## 한국어

[다운로드](#다운로드) · [기능](#기능) · [AI 작업 영역](#ai-작업-영역) · [빌드와 검증](#빌드와-검증)

![한국어 홈 화면과 왼쪽 위 언어 선택 메뉴 / Korean home screen and language selector](docs/images/home-ko.png)

### 언어 변경과 첫 연결

1. 홈 화면 왼쪽 위의 **한국어**를 눌러 한국어, English, 日本語, 简体中文 중 하나를 선택합니다. 기본값은 한국어이며 다음 실행에도 마지막 선택을 유지합니다.
2. 이미 터미널을 사용 중이면 상단의 집 모양 버튼으로 홈에 돌아옵니다. 언어를 바꿔도 연결, 스크롤 기록, 세션 이름과 입력한 명령은 유지됩니다.
3. 장비를 확인하려면 **새 시리얼 연결**에서 COM 포트와 장비 설명서의 통신 조건을 지정합니다. 빌드용 **로컬 터미널**을 하나 더 열고 **도구 → 화면 분할 → 2분할**을 선택하면 장비 출력과 빌드 결과를 함께 볼 수 있습니다.
4. 앱 메뉴와 설정창은 선택한 언어로 표시됩니다. 터미널 원문과 원격 파일명은 그대로 유지되며, 일부 백엔드 진단 메시지와 MCP 응답은 한국어로 표시될 수 있습니다.

[일본어 SSH 설정 화면](docs/images/ssh-ja.png) · [중국어 간체 작업실 화면](docs/images/workbench-zh.png)

Windows용 시리얼·SSH 장비 개발 터미널입니다. 기본 화면은 한 줄의 탭 바와 터미널로 구성됩니다.

- **+**로 연결을 추가하고 왼쪽 **사이드바** 버튼으로 저장된 세션과 포트를 확인합니다.
- 오른쪽 **도구**를 누르면 Windows 메뉴와 연결 설정, 화면 분할, 출력 검색, 로그, HEX, 송신 등 세션별 도구가 펼쳐집니다. 펼침 상태는 다음 실행 때도 유지됩니다.
- **F11**을 누르면 탭 바까지 숨겨집니다. 집중 모드에서는 창 맨 위의 가느다란 영역을 좌우 어디서든 드래그해 창을 옮길 수 있습니다. **Esc**로 돌아옵니다.

## 작업실 (v0.9.7)

탭 줄의 **▦** 또는 **Ctrl+Shift+K**로 엽니다. Windows 네이티브 빌드 기준입니다.

- **인수인계**에서 목표, 완료한 일, 남은 일, 관련 파일을 입력하고 **초안 만들기**를 누릅니다. 선택하면 현재 폴더와 최근 AI 명령 최대 5개를 추가합니다. 민감한 내용은 직접 확인하세요. **복사**로 전달하거나 MCP를 켜고 **MCP 공유**를 선택합니다. 다른 대화에서 같은 앱에 연결한 후 `read_shared_output`을 요청하면 됩니다. 연결된 모든 MCP 클라이언트가 읽을 수 있으므로 전달 후 **공유 지우기**를 누르세요. 체크포인트는 2,000자까지이며 재시작 후 보관 여부는 AI 패널의 기록 설정을 따릅니다.
- **통합 검색**에서 탭 화면, 송신 기록, AI 명령을 검색합니다. 표준 PowerShell 프롬프트의 최근 2,000줄에서 명령별 출력을 접거나 복사할 수 있습니다. 사용자 지정 프롬프트와 여러 줄 명령은 일부만 구분될 수 있습니다. PowerShell과 송신줄의 회색 추천은 **→**로 입력합니다. 로컬 절대 경로는 **Ctrl+클릭**으로 탐색기에 표시합니다.
- **프로세스**에서 새로고침 후 자식 프로세스를 확인합니다. 종료는 해당 탭이 만든 로컬 자식에만 적용됩니다. 진단 복사에는 프로세스 이름과 자원 사용량이 포함됩니다. AI별 조회·테스트 역할은 현재 앱을 통해 처리하는 요청에만 적용됩니다. 테스트 역할은 임의 셸 명령을 실행할 수 있으며 역할 지정은 보안 격리를 제공하지 않습니다.
- **SSH**에서 선택한 서버에 명령을 보내거나 현재 탭에서 포트를 전달합니다. 양쪽 주소는 127.0.0.1로 요청합니다. 서버 설정에 따라 원격 수신 주소가 달라질 수 있습니다. 키 재접속은 전송 오류 시 1회이며 암호 입력이 필요 없는 키와 서버의 tmux가 필요합니다. 정상 로그아웃은 재연결하지 않습니다. 원격 편집은 UTF-8 일반 파일 256 KiB까지 지원하며 저장에는 서버의 POSIX rename 확장이 필요합니다. 소유자, ACL 등은 달라질 수 있습니다. SSH 설정 가져오기는 명시적 Host의 HostName, User, Port, IdentityFile만 읽습니다.
- **탭·환경**에서 그룹과 색, 미리보기, 사이드바, 빠른 창 전환, 로그 분할 및 AI 출력 분량을 조정합니다. 탭을 창 밖으로 끌어 분리하고 별도 창 상단 버튼으로 합칩니다. 로그는 원본 크기나 UTC 날짜로 나누며 보관 개수 0은 모두 보관합니다. 개수를 설정하고 확인하면 이후에 시작하는 로그마다 오래된 조각을 원본·텍스트 쌍으로 삭제합니다. 이 선택은 앱을 종료하면 초기화됩니다.

통신 프로세스가 예기치 않게 종료되면 기존 화면을 남기고 서비스를 다시 시작합니다. 세션과 실행 중 명령은 자동 재실행하지 않습니다. 30초 안에 반복 종료되면 자동 복구를 중단합니다.

## 다운로드

[최신 GitHub 릴리즈](https://github.com/murse2000/dalbearXterm/releases/latest)에서 선택합니다.

- **설치형:** `DalbearXterm-win-Setup.exe`
- **포터블:** `DalbearXterm-win-Portable.zip`을 전부 압축 해제한 뒤 `current/dalbearXterm.exe` 실행

Windows 10/11 x64, .NET Framework 4.8, Microsoft Edge WebView2 Runtime이 필요합니다. 통신과 설정 저장은 Rust 실행 파일이 담당합니다. 설치형은 필요한 런타임을 확인합니다. 현재 배포본은 인증서로 서명하지 않았습니다. 이전 0.1.0은 이번 설치형 또는 포터블로 한 번 전환해야 이후 앱 내 업데이트를 사용할 수 있습니다.

## 창과 메모리 설정

- Windows 네이티브 앱은 탭과 창 버튼을 한 줄에 표시합니다. 탭 바, 메뉴 또는 도구 모음의 빈 곳을 끌어 이동하고 더블클릭으로 최대화하거나 복원합니다.
- **터미널 설정**에서 여백을 0~32px로 바꾸고 줄 간격과 스크롤백 예산을 조정할 수 있습니다. 기본 예산은 탭당 32 MiB입니다. 열 수와 셀 크기를 이용해 보관할 줄 수를 제한합니다. 이 값에는 셸과 자식 프로세스, 앱 자체의 메모리가 포함되지 않습니다. 창을 넓히거나 예산을 줄이면 오래된 출력이 사라질 수 있습니다.
- **Ctrl+Shift+P**에서 `>`로 시작하면 새 연결과 작업 공간, 설정, 집중 모드 등을 검색할 수 있습니다. 일반 검색은 저장된 명령을 찾습니다.
- **시작 시 마지막 작업 복구**를 켜면 최근 두 배치를 보관합니다. 최신 배치를 읽을 수 없으면 직전 배치를 복원할지 묻습니다. 모든 일반 탭을 닫거나 복구 설정을 끄면 두 배치를 삭제합니다.

## 업데이트와 사용자 동의

공식 배포본은 화면 표시 후 GitHub Releases의 새 안정 버전을 자동 확인합니다. 도움말 → 업데이트 확인에서도 확인할 수 있습니다. 시작 화면을 네트워크 응답 때문에 기다리게 하지 않습니다.

1. 새 버전을 안내합니다. **‘동의하고 다운로드’ 이전에는 업데이트 패키지를 받지 않습니다.**
2. 승인한 패키지를 다운로드하고 무결성을 검사합니다. 다운로드 취소가 가능합니다.
3. **‘설치하고 재시작’과 설치 확인에 동의한 경우에만** 연결·로그·전송을 정리하고 업데이트한 뒤 재시작합니다.

‘나중에’, 창 닫기, 일반 앱 종료·재실행은 설치 동의가 아닙니다. 다운로드해 둔 패키지가 있어도 시작 시 자동 적용을 하지 않습니다. 손상된 패키지는 거부합니다. GitHub 인증 토큰을 앱에 포함하지 않습니다. 업데이트 엔진은 [Velopack](https://github.com/velopack/velopack) 1.2.0입니다.

## 기능

- 시리얼: COM 포트 목록, 전송 속도·데이터 비트·패리티·정지 비트·흐름 제어, CR/LF/CRLF, 로컬 에코, DTR/RTS·BREAK.
- Windows 네이티브 시리얼 설정에서 **같은 USB 장치 자동 재연결**을 선택하면 USB 일련번호와 제품 정보가 일치하는 장치를 다시 열어 기존 탭과 로그를 이어갑니다. 장치를 구분할 수 없으면 연결 창에서 포트를 선택합니다.
- SSH: 비밀번호·OpenSSH/PEM 개인키·키 암호, 호스트 키 지문 확인·변경 경고, 터미널 크기 변경. PuTTY `.ppk` 키는 OpenSSH 형식으로 내보낸 후 선택합니다.
- SFTP: 경로 이동, 업로드·다운로드, 진행률·취소, 기존 파일 교체 확인, 임시 파일을 통한 완료 처리.
- 로컬 PowerShell, 세션 저장·검색, 터미널 탭·분할·검색, TEXT/HEX 전송, HEX 수신 보기.
- Windows 네이티브 앱에서 로컬 PowerShell 탭의 연결을 끊거나 탭을 닫으면 해당 탭에서 시작한 하위 프로세스도 함께 종료됩니다. MCP로 실행한 작업과 백그라운드 서버도 포함되므로 계속 사용할 작업은 탭을 열어 두세요.
- 탭 드래그 정렬과 세션별 이름 변경(더블클릭·F2), Alt+←/→ 키보드 이동. 저장된 세션 이름은 바뀌지 않습니다.
- 터미널에서 텍스트를 드래그하면 Windows 클립보드에 복사됩니다. 선택 영역은 Ctrl+C, Ctrl+Shift+C, Ctrl+Insert로도 복사할 수 있습니다. 선택 영역이 없는 Ctrl+C는 터미널에 전달합니다.
- 터미널에서 우클릭, Ctrl+V, Ctrl+Shift+V, Shift+Insert로 붙여넣습니다. 여러 줄은 확인 후 전송합니다. **터미널 → 클립보드…**에서 현재 텍스트를 확인하고 편집할 수 있습니다.
- 출력 검색: 대소문자 구분·정규식·이전/다음 이동·결과 개수, 일치 항목 강조.
- 터미널 도구 모음의 **필터**는 최근 출력에서 오류·경고·부팅 줄을 찾아 별도 목록으로 표시합니다. 항목을 누르면 원래 줄로 이동합니다.
- **화면 분할**에서 열어 둔 세션을 2·3·4분할로 표시할 수 있습니다. 각 분할 창 상단의 손잡이를 다른 창으로 드래그하면 두 창의 위치가 바뀝니다.
- **↗**로 선택한 터미널을 별도 창으로 옮기고 창을 닫거나 **↙**를 누르면 같은 연결이 복귀합니다. 분할 경계를 드래그하거나 방향키로 조절하고 두 번 클릭하면 균등 분할됩니다.
- **알림**에서 실행 버전과 업데이트 단계, 최근 작업 종료와 장비 경고를 확인합니다. **AI → 작업**에서 담당 터미널로 이동하고 실행 중인 명령을 중단합니다. 진행률은 AI가 보고한 값입니다.
- 로컬 세션 설정에서 시작 폴더와 환경 변수(한 줄에 하나씩 `BOARD=esp32` 형식)를 지정합니다. 환경 변수는 네이티브에서 Windows DPAPI로, Electron에서 safeStorage로 보호합니다. 기존 프로필과 작업 공간은 불러올 때 변환합니다. 자동 복원 데이터도 새로 저장할 때 보호합니다. 같은 Windows 계정에서 복원하세요. 실행 중인 셸과 자식 프로세스는 값을 읽을 수 있으므로 비밀 키는 넣지 마세요.
- **세션 → 작업 공간… → 시작 시 마지막 작업 복구**를 켜면 다음 실행 때 탭과 분할 비율, 필터, 강조 규칙, 동일한 AI의 지정과 보고된 진행률을 복구합니다. 기본값은 꺼짐입니다. 기본 PowerShell 프롬프트에서 확인한 마지막 폴더를 사용합니다. 사용자 지정 프롬프트에서는 시작 폴더를 지정하세요.
- 복구 시 로컬 셸을 새로 열고 시작 스크립트를 다시 실행하며 시리얼 연결도 다시 엽니다. 이전 프로세스와 터미널 출력은 복구되지 않습니다. 완료를 확인하지 못한 명령은 다시 보내지 않으며 `list_tabs`에 `interruptedJobId`로 표시합니다. 새 AI 세션은 기존 담당자 이름만으로 연결하지 않습니다. 모니터에서 이전 지정을 해제하고 새 담당자를 선택하세요.
- **세션 → 작업 공간…**에서 열린 탭과 순서, 활성 탭, 분할 배치를 저장하고 다시 엽니다. 복원할 때 연결 중인 동일 탭은 재사용하며, 새 SSH 연결에는 기존 인증 창을 표시합니다.
- 송신 기록: 송신줄에서 ↑/↓로 이전 내용 재호출. 재연결 후 자동 재전송은 하지 않습니다.
- 터미널 설정(보기 → 터미널 설정, Ctrl+,): 글꼴·글자 크기·줄 간격·커서 모양·커서 깜박임·스크롤백 줄 수를 바꾸고 저장합니다. 설정 창에서 미리 보기를 제공합니다.
- 키워드 하이라이트: 키워드(텍스트 또는 정규식)와 색상을 등록하면 수신 화면의 해당 부분 글자색이 바뀝니다. 여러 키워드가 겹치면 먼저 등록한 규칙이 우선합니다.
- 명령 팔레트(Ctrl+Shift+P), ‘명령 라이브러리 관리’(이름·TEXT/HEX·줄 끝 저장, 활성 세션 즉시 실행).
- 고밀도 UI: 첫 터미널을 열면 왼쪽 패널을 접습니다. 세션 버튼으로 펼치거나 접고, SSH·로컬의 송신줄은 ‘송신’, 시리얼 제어 신호는 ‘신호’ 버튼으로 표시합니다. 터미널 글자 크기는 유지합니다.
- 수신 원본 `.bin`과 타임스탬프 포함 UTF-8 `.bin.txt` 로그. 하이라이트는 화면 표시에만 적용되고 원본 로그와 복사한 텍스트는 바뀌지 않습니다. 화면에 보이는 줄을 기준으로 적용하며, 스크롤하면 그 위치의 줄에도 적용됩니다.

설정은 설치형·포터블 모두 `%APPDATA%/dalbear-xterm/settings.json`에 저장합니다. 비밀번호·개인키 내용·키 암호는 저장하지 않습니다. 업데이트가 설정 파일을 교체하지 않습니다.

## 테마

상단 **테마** 선택 상자 또는 **보기 → 테마**에서 **일반 / 다크**를 선택합니다. 선택은 설정에 저장되며 재실행 시 복원합니다. 기존 설정은 일반 테마로 시작합니다.

패널·탭·SFTP·연결 설정·검색·송신줄·HEX·상태/오류 안내, Windows 메뉴와 앱의 업데이트·확인 창에 함께 적용합니다. 기존·분할·새 터미널의 기본 글자색·커서·선택 영역·ANSI 팔레트도 변경하며 연결과 출력 이력을 유지합니다. 일반 테마는 밝은 UI와 검은 터미널, 다크 테마는 어두운 UI와 남색 계열의 터미널을 사용합니다.

Windows 공용 파일 열기·저장 창과 일부 운영체제 장식은 Windows 테마·버전을 따릅니다. 원격 프로그램이 직접 지정한 RGB 색상은 해당 출력의 지정값을 유지합니다.

## 홈 화면 꾸미기

홈 화면 오른쪽 위 **홈 꾸미기**에서 배경색과 중앙 로고를 미리 보고 **저장**합니다. 취소하거나 창을 닫으면 적용하지 않습니다. 배경색에 맞춰 홈 안내 글자색을 자동 조정합니다.

로고는 PNG·JPG·WebP 파일(최대 5MB)을 선택합니다. 비율을 유지한 작은 PNG로 설정에 저장하므로 원본 이미지를 옮겨도 복원합니다. **테마 기본색**과 **기본 로고**로 되돌린 뒤 저장할 수 있습니다. 기본 배경색은 일반·다크 테마를 따르고, 직접 고른 배경색은 테마를 바꿔도 유지됩니다. 앱 아이콘·상단 로고와 터미널 색상에는 영향을 주지 않습니다.

DTR/RTS는 포트를 열 때 드라이버 기본값의 영향을 받습니다. 실제 장비에서 제어 신호와 장시간 수신을 검증해야 합니다. 수신 대기열 한도를 넘으면 연결 중단 사실을 표시합니다. 기존 원격 파일의 원자적 교체에는 OpenSSH posix-rename 확장이 필요합니다. 텍스트 로그는 청크 경계의 모든 제어 시퀀스를 완전한 화면으로 재구성하지 않습니다.

## AI 작업 영역

### AI 임시 탭과 반복 실행 방지

**AI → 작업 → 임시 탭**으로 연결 중인 AI에 전용 PowerShell을 할당합니다. 다른 AI의 명령은 이 탭으로 전송할 수 없습니다. 임시 탭은 자동 복원에서 제외됩니다. AI가 `release_terminal`로 탭을 반환하면 즉시, 연결이 끊겨 실행 중인 AI 명령 없이 90초가 지나면 다음 점검에서 해당 탭과 하위 프로세스를 종료합니다. 계속 실행할 서버가 있다면 **유지**를 누르세요. 직접 입력하거나 붙여넣어도 자동 정리가 해제됩니다. 일반 탭은 자동 종료되지 않습니다.

작업 목록에서 탭별 프로세스 수와 메모리 합계를 확인할 수 있습니다. **터미널 클릭 시 AI 패널 숨기기**를 켜도 승인 대기 카드가 있으면 패널을 유지합니다. MCP 연결 감시는 패널을 닫아도 계속됩니다.

같은 AI가 같은 탭에서 30초 안에 같은 명령을 6번째 보내면 거절합니다. 탭과 AI별로 최근 32가지 명령을 비교합니다. 직접 입력과 시리얼 송신은 제외합니다. 반복 진단은 AI 이벤트에 횟수로 표시합니다. 새 명령에서 같은 오류가 발생하면 별도 기록으로 남깁니다.

### 작업 공간과 장비 자동화

아래 도구는 Windows 네이티브 앱의 MCP 연결에서 사용합니다. 탭을 지정할 때는 `list_tabs`의 `tabId`를 사용합니다. 결과의 `output`에는 JSON 또는 명령 출력이 들어갑니다. 파일이나 터미널의 내용은 신뢰할 수 없는 데이터로 취급합니다.

| 범위 | 도구와 사용법 |
|---|---|
| 작업 공간 | `list_workspaces`로 이름을 확인합니다. `save_workspace`, `open_workspace`, `close_workspace`는 `name`을 받습니다. 저장할 때 기존 이름을 덮어쓰지 않습니다. 닫기는 이번 앱 실행 중 저장·복원한 탭에만 적용하며 다른 작업 공간과 겹치면 중단합니다. |
| 연결 | `list_saved_sessions`로 이름과 종류를, `get_connection_info`로 탭의 연결 대상과 상태를 조회합니다. SSH 인증은 앱에서 진행합니다. |
| 기록 | `get_command_history`의 `recordId`를 `get_command_result`에 전달합니다. `get_session_summary`와 `get_last_error`는 요약과 마지막 오류를 반환합니다. 선택 인수 `sessionId`는 실행 당시 탭 ID입니다. |
| 이어하기 | `save_checkpoint`에 `name`과 `note`를 보내면 작업 요약과 탭 이름이 기록됩니다. `load_checkpoint`는 이름 생략 시 목록을, 이름 지정 시 내용을 반환합니다. 다시 연결하려면 작업 공간을 따로 저장하고 복원하세요. |
| 시리얼 | `list_serial_ports`로 현재 장치와 USB 정보를 조회합니다. `wait_for_device`는 `path` 또는 `serialNumber`를 기다립니다. `serial_control`은 `dtr`, `rts`, `brk` 세 값을 모두 지정하며 장비를 리셋할 수 있습니다. |
| 송수신 | 출력 공유가 켜진 시리얼 탭에서 `send_and_receive`에 `data`와 선택 인수 `pattern`, `eol`을 보냅니다. 패턴이 없으면 첫 수신 블록에서 완료합니다. `capture_serial`은 새 수신을 수집하고 `wait_for_pattern`은 지정한 패턴을 기다립니다. `format`은 `text` 또는 `hex`입니다. |
| 패킷 | `analyze_packets`는 `delimiter`(기본 LF)로 패킷을 구분하고 빈도와 수신 관측 시각 기준 평균 간격을 계산합니다. 같은 블록에서 도착하면 간격이 0일 수 있습니다. 수집 상한은 64KiB이고 긴 결과는 잘림 표시가 붙습니다. |
| 진단 | `list_processes`, `get_process_tree`, `get_resource_usage`, `get_resource_alerts`, `detect_orphans`로 기존 모니터의 범위를 조회합니다. `monitor_process`는 `pid` 또는 `processName`의 생성·종료를 약 0.5초마다 확인하므로 짧은 프로세스를 놓칠 수 있습니다. |
| SSH | `run_ssh_command`에 `command`를 전달합니다. 기존 SSH 연결에서 독립적인 exec 채널을 사용하므로 대화형 셸의 작업 디렉터리는 이어지지 않습니다. 표준 출력과 오류를 합쳐 반환하며 종료 코드는 `exitCode`입니다. 대기 시간 초과가 원격 프로세스 종료를 보장하지 않습니다. |
| SFTP | `list_remote_files`에는 `remotePath`, `upload_file`, `download_file`, `compare_files`에는 `localPath`와 `remotePath`를 지정합니다. 로컬 드라이브와 원격의 절대 경로를 사용하며 기존 파일 교체는 `overwrite: true`로 허용합니다. |
| 동기화 | `sync_directory`는 기본적으로 변경 목록을 미리 보여 줍니다. `apply: true`로 로컬에서 원격으로 변경 파일과 하위 폴더를 복사합니다. 기존 파일 교체는 별도 `overwrite: true`가 필요합니다. 로컬 재분석 지점은 건너뛰며 원격 파일을 삭제하지 않습니다. |

**기록 관리** — AI 패널의 MCP 상태 줄을 펼치면 보관 설정과 삭제 버튼이 있습니다. AI가 실행한 PowerShell·SSH 명령 100개(명령 1024자, 출력 끝 2048자)와 체크포인트 20개를 보관합니다. 기본은 메모리 보관입니다. 저장을 켜면 WebView2 로컬 저장소에 평문으로 남습니다. 일부 인증 관련 표현을 가리지만 모든 비밀을 식별할 수는 없습니다. 민감한 작업에서는 보관을 끄고 기록을 삭제하세요. 기록을 AI에 공유할 때는 개별 승인이 필요합니다.

**시간과 승인** — 시리얼 수집은 기본 2초, 장치·프로세스 감시는 10초, SSH는 30초입니다. `timeoutMs`로 최대 60초까지 지정합니다. 시리얼 송수신과 SSH 명령은 전송 승인, 파일 전송과 작업 공간 조작은 앱 조작 승인을 따릅니다. 큰 전송은 MCP 응답 제한을 넘길 수 있으므로 재시도 전에 앱의 전송 상태를 확인하세요. 기존 원격 파일 교체는 서버가 `posix-rename@openssh.com` 확장을 제공할 때만 가능합니다. 동기화는 파일 단위로 진행하므로 오류 전에 복사한 파일은 유지됩니다.

`list_saved_sessions`와 `list_workspaces`는 작은 목록을 배열로 반환합니다. 큰 목록이거나 `offset: 0`부터 명시하면 `{ total, entries, nextOffset, more }` 형식으로 최대 100개씩 반환합니다. `more`가 참이면 `nextOffset`을 다음 요청의 `offset`으로 전달하세요.

### AI 작업 제어 도구

| MCP 도구 | 사용 방법 |
|---|---|
| `claim_terminal` / `release_terminal` | `list_tabs`에서 찾은 `tabId`를 선점하거나 반환합니다. 선점은 앱 조작 승인 대상입니다. 한 클라이언트가 한 탭을 맡으며 사용자의 수동 지정이 우선합니다. 실행 중에는 반환할 수 없습니다. |
| `set_task_status` | 지정된 탭의 `tabId`, 작업명 `task`, 정수 진행률 `progress`(0~100)를 보냅니다. AI 패널과 탭에서 확인합니다. |
| `get_terminal_state` | `tabId`로 연결 상태, 담당 AI, 작업명과 진행률, AI 명령 실행 여부 및 현재 순번, 중단 가능 여부를 확인합니다. 사용자가 셸에서 직접 실행한 명령은 추적하지 않습니다. |
| `cancel_command` | 전송 승인 후 해당 `tabId`에서 요청한 AI가 실행 중인 명령에 Ctrl+C를 보냅니다. 남은 묶음은 건너뜁니다. 프로그램이 신호를 무시할 수 있어 상태를 다시 확인하세요. |
| `search_output` | 공유 중인 탭의 최근 출력에서 `query`로 대소문자 구분 없이 검색합니다. 생략하면 전체를 대상으로 합니다. 같은 결과가 연속되면 `count`로 묶습니다. `deduplicate: false`로 해제할 수 있습니다. `more`가 참이면 `nextCursor`를 다음 요청의 `cursor`로 보냅니다. |
| `execute_batch` | 로컬 PowerShell에서 `commands` 배열을 한 번 승인받고 순서대로 실행합니다. 1~12개, 한 줄씩 합계 4096자 이내, 승인 포함 90초입니다. 개별 종료 코드가 0이 아니어도 계속 실행합니다. 응답 `output`의 JSON에 명령별 순번, 종료 코드, 출력, 잘림 여부와 건너뛴 개수를 반환합니다. |

AI 선점은 탭을 닫거나 MCP를 끄면 해제됩니다. 연결 신호가 60초 이상 끊어진 AI의 선점도 다음 상태 확인 때 해제됩니다. 선점은 탭 조작 충돌을 막는 기능이며 사용자가 허용한 출력 공유 범위는 변경하지 않습니다.

**AI → MCP 상태 줄**을 펼치면 클라이언트 이름과 PID, 요청 횟수, 최근 처리 시간(승인 대기 포함), 승인 대기 및 처리 중인 요청 수가 각각 표시됩니다. 클라이언트별로 서로 다른 전송 탭을 지정할 수 있습니다. 탭에는 지정 AI 또는 최근 사용 AI가 표시됩니다. 기존 전체 탭 고정은 먼저 해제하세요. 연결이 끊긴 클라이언트의 탭 지정은 직접 해제할 수 있습니다. 출력 공유 권한은 기존 탭별·전체 공유 설정을 따릅니다.

- `create_connection`에 `{"kind":"local","name":"Codex 빌드"}`를 보내면 임시 PowerShell 탭을 만들고 응답의 `output`에 탭 ID를 반환합니다. 시리얼은 `{"kind":"serial","name":"보드","path":"COM3","baudRate":115200}`처럼 지정합니다. 기본값은 115200, 8N1입니다.
- SSH는 `kind`를 `ssh`로 지정하고 `name`, `host`, `username`, 선택적으로 `port`와 로컬 개인키 경로 `privateKeyPath`를 보냅니다. 키 경로를 생략하면 앱에서 인증 정보를 입력합니다. 비밀번호나 키 암호를 MCP로 보내지 마세요. 저장한 프로필은 `connect_saved`를 사용하세요.
- `request_app_action`에 `{"action":"rename_tab","tabId":"탭 UUID","value":"Codex 빌드"}`를 보내면 현재 탭 이름만 변경됩니다. 새 연결과 이름 변경은 앱 조작 승인 설정을 따릅니다.
- MCP는 15초 간격으로 연결을 확인합니다. 앱이 다시 시작되면 파이프 주소를 다시 읽고 전송 전 연결만 재시도합니다. 이미 전송한 명령은 재실행하지 않습니다. 외부 AI 앱에서 표준 입출력 프로세스를 종료했다면 해당 앱에서 다시 연결해야 합니다.
- 약 10초마다 앱과 로컬 셸의 프로세스를 확인합니다. 추적 중인 프로세스와 주요 콘솔 프로세스에서 부모 부재가 30초 이상 이어지면 경고합니다. 7회 연속 표본에서 매번 증가하며 메모리 64MiB, 핸들 100개, 스레드 10개 중 하나 이상 늘면 누수 의심으로 표시합니다. 정상적인 작업도 경고가 발생할 수 있으며 자동 종료하지 않습니다.

Windows 네이티브 앱의 탭 줄 오른쪽 **AI** 버튼을 누르고 **MCP 켜기**를 선택합니다. **연결 설정 복사**를 누르면 로컬 MCP 클라이언트에 추가할 JSON이 복사됩니다. Codex가 연결할 때 브리지를 자동으로 실행하므로 직접 실행할 필요가 없습니다. 앱을 다시 열 때도 자동으로 연결하려면 AI 패널에서 MCP 자동 시작을 켜 두세요.

기존 설정이 `current\dalbear-backend.exe`를 가리킨다면 연결 설정을 한 번 갱신하세요. 명령은 `%LOCALAPPDATA%\dalbear-xterm\mcp\dalbear-mcp.exe`의 실제 절대 경로이며 인수는 `--mcp`입니다. 앱 업데이트 중에도 브리지는 유지됩니다. 앱이 꺼져 있을 때 실패한 요청이나 전송을 시작한 명령은 자동으로 다시 실행하지 않습니다.

- AI 작업 영역의 **시작 설정…**에서 다음 앱 실행 때 MCP, 모든 전송 승인, 모든 앱 조작 승인, 모든 탭의 새 출력 공유를 자동으로 켤지 저장합니다. 기본값은 모두 꺼짐입니다.
- `read_shared_output`은 터미널에서 선택하고 **터미널 선택 가져오기 → 출력 공유**를 누른 텍스트를 읽습니다. 공유 내용은 패널에서 미리 수정하거나 지울 수 있습니다.
- **이 탭의 새 출력 공유**를 켜면 `read_live_output`에서 공유한 탭 목록과 이후에 도착한 텍스트를 읽을 수 있습니다. 응답의 `nextCursor`를 다음 요청에 보내면 새 부분만 반환합니다. 같은 MCP 연결에서 앱 조작의 승인을 기다리는 동안에도 새 출력과 직접 공유한 선택 영역을 읽을 수 있습니다. 공유 중지, 탭 닫기, MCP 끄기에서 공유가 종료됩니다.
- **모든 탭의 새 출력 공유**를 켜면 현재 열린 탭과 이후에 여는 로컬·SSH·시리얼 탭의 새 출력이 공유됩니다. 다시 끄면 개별로 켜 둔 탭만 공유됩니다. MCP를 끄면 전체 및 개별 공유가 종료됩니다.
- `request_app_action`의 로컬 PowerShell 열기, 탭 이동, 검색, 화면 분할, 세션 패널·HEX 전환, 터미널 설정·명령 팔레트 열기는 MCP가 켜져 있으면 즉시 실행됩니다. `show_local_ipv4`는 추가 인수 없이 새 로컬 PowerShell 탭에 활성 기본 경로가 있는 인터페이스와 IPv4를 표시합니다. AI 작업 영역에서 즉시 실행 기록을 확인할 수 있습니다.
- `send_text`에는 대상 탭 이름, 보낼 한 줄, 줄 끝(`cr`, `lf`, `crlf`, `none`)을 지정합니다. 기본값은 **승인하고 전송**이며, **모든 전송 승인**을 켜면 이후 텍스트·키·HEX 요청을 바로 송신하고 패널에 실행 내역을 표시합니다. 버튼을 다시 누르거나 MCP를 끄면 개별 승인으로 돌아갑니다.
- `send_batch`에는 대상 탭과 짧은 한 줄 명령 목록 `commands`, 필요한 경우 줄 끝(`cr`, `lf`, `crlf`)을 지정합니다. 승인 화면에 전체 명령이 표시되고, 한 번 승인하면 입력 순서대로 묶어서 전송합니다. **모든 전송 승인**이 켜져 있으면 바로 전송합니다. 앞선 명령의 결과에 따라 다음 명령이 달라지는 작업은 개별 요청으로 보냅니다.
- **모든 앱 조작 승인**을 켜면 이후의 시리얼·SSH 설정 열기, 저장된 세션 연결, 연결 종료, 탭 닫기, 출력 지우기, 파일 선택창 열기 등 앱 조작을 즉시 실행합니다. 이미 대기 중인 요청은 개별 승인으로 남습니다. 버튼을 다시 누르거나 MCP를 끄면 전체 승인이 해제됩니다. 터미널 전송과 출력 공유는 별도이며, 업데이트 다운로드와 설치는 각각 사용자 동의가 필요합니다.
- **승인 내역 지우기**를 누르면 AI 작업 영역의 실행 내역이 지워집니다. 대기 중인 요청과 터미널 출력에는 계속 접근할 수 있습니다.
- 터미널 탭을 오른쪽 클릭해 **AI 작업 탭으로 지정**하면 이름이 같은 탭도 고유 ID로 구분하고, MCP 전송에서 대상을 생략할 수 있습니다. 고정한 탭이 닫히면 새 작업 탭을 지정할 때까지 AI 전송을 중지합니다. 승인 카드에는 전송·출력 공유·앱 조작 중 어떤 승인이 대기 중인지 표시합니다.
- 일반 승인 대기는 앱 전체에서 최대 8건입니다. 이미 승인된 실행은 이 수에 포함되지 않습니다. 대기열이 가득 차도 작업 조회와 중단 요청은 별도로 처리합니다. 중단에도 기존 전송 승인과 작업 소유자 규칙을 적용합니다. AI가 요청을 취소하거나 연결을 닫으면 해당 요청의 승인 카드가 사라집니다. 이미 실행한 명령에 Ctrl+C를 자동 전송하지 않습니다.
- 읽기 전용 MCP 도구 `list_tabs`는 고정 탭을 `aiPinned`로 표시합니다. 기존 앱 조작의 `list_tabs`는 열린 로컬·SSH·시리얼 탭의 고유 ID, 이름과 연결 상태를 반환합니다. 이름이 같은 탭은 `tabId`로 구분합니다. 고유한 이름은 `target`으로도 지정할 수 있습니다. `read_output`은 지정한 탭에서 최근 40줄 이내의 미리보기만 승인 후 공유합니다. `send_key`로 Enter·Tab·Esc·방향키·Backspace·Ctrl+C·Ctrl+D를, `send_hex`로 HEX 바이트를 보낼 수 있습니다. `reconnect`와 `clear_terminal`도 대상 탭을 지정해 요청합니다.
- `run_command`는 입력을 받을 준비가 된 로컬 PowerShell 탭에서 한 줄을 실행합니다. 대상과 전송 승인은 기존 규칙을 따릅니다. 보통 명령 출력과 종료 코드가 반환됩니다. 단독 호출은 기본 45초(`waitMs`로 1~85000ms 지정) 안에 완료되지 않거나 승인 대기로 응답 기한이 임박하면 `exitCode` 없이 `output`에 `state=running`과 `jobId`를 담은 JSON을 반환합니다. 같은 명령을 다시 보내지 말고 `wait_for_job`이나 `get_job_output`으로 결과를 확인하세요. 명령 시작 확인 후 최대 24시간 추적합니다. 일괄 실행과 워크플로우의 제한 시간은 유지됩니다.
- 응답이 끊기거나 완료 확인에 실패하면 `get_terminal_state` 또는 `list_jobs`로 먼저 확인하세요. `unknown`은 실행 결과를 확정할 수 없는 상태입니다. 탭의 실제 출력과 파일 변경 여부를 확인한 뒤 재시도를 결정하세요.
- `run_command_async`에 로컬 PowerShell의 `tabId`, 한 줄 `command`를 지정하면 전송 승인 후 `jobId`를 반환합니다. 작업이 보관된 동안 같은 AI가 동일한 `requestKey`로 재시도하면 기존 결과를 사용합니다. 다른 탭에서는 동시에 작업할 수 있습니다.
- `list_jobs`로 자신의 작업을 찾고 `get_job_output`에 `jobId`를 보냅니다. `more`가 참이면 `nextOffset`을 다음 요청의 `offset`에 넣습니다. `wait_for_job`은 기본 10초, 최대 60초 동안 기다립니다. `cancel_job`은 `tabId`와 `jobId`가 일치하는 실행 작업에 Ctrl+C를 보냅니다. 종료 여부는 작업 상태로 확인하세요.
- 작업별 최근 262,144 UTF-16 코드 단위를 메모리에 보관합니다. 오래된 출력은 `truncated`로 표시합니다. 최근 완료 작업 32건과 실행 작업을 유지하며 MCP를 끄면 조회 기록을 비웁니다. 비동기 작업의 종료 확인은 최대 24시간이며 제한 시간에 도달해도 프로세스를 강제 종료하지 않습니다.
- `wait_for_output`은 공유를 켠 탭에서 새 출력 또는 지정한 문자열을 기다립니다. 기본 15초, 최대 30초이며, 커서를 생략하면 요청 후의 출력만 확인합니다. `set_split_layout`은 탭 ID를 1~4개 받아 지정한 순서로 화면을 배치합니다.
- 저장된 개인키·시리얼 세션은 승인 후 바로 연결할 수 있습니다. 비밀번호 또는 키 암호가 필요하면 앱에서 입력합니다. **MCP 끄기**를 누르면 공유 내용과 대기 요청이 지워집니다.

## 개발 화면 맞춤

오른쪽 위 **화면 맞춤**에서 기본·펌웨어·서버·집중 배치를 선택합니다. 상단 도구별 표시와 아이콘 모드, AI 패널 너비는 이 PC에 자동 저장합니다. 패널 왼쪽 경계를 드래그하거나 포커스를 두고 좌우 방향키로 너비를 조절합니다. 경계를 두 번 클릭하면 기본 너비로 돌아갑니다. 좁은 분할 화면은 출력 검색창에 포커스를 두면 검색 옵션이 펼쳐집니다.

AI 패널에서 **작업**은 공유와 실행 기록, **모니터**는 AI별 탭 지정과 프로세스, **도구**는 MCP 프로필과 감지 조건, **자동화**는 워크플로우 편집과 실행 보고서를 표시합니다. 승인 요청은 어느 화면에서나 위에 표시합니다. 화면 맞춤은 MCP 권한을 변경하지 않습니다.

## AI 패널의 도구 · 이벤트 · 자동화

- **도구 프로필**에서 전체(기본값), 기본, 펌웨어, 서버, AI 협업을 고르거나 도구별로 체크한 뒤 **프로필 적용**을 누릅니다. 프로필은 앱 전체에 적용됩니다. 목록 변경 알림을 처리하지 않는 클라이언트는 다시 연결하세요. 목록이 갱신되기 전에도 꺼진 도구의 새 요청은 거부됩니다. 프로필은 도구 단위로 적용되며 `request_app_action`은 여러 앱 조작을 포함합니다.
- **출력 요약**은 새 출력 공유가 켜진 탭에서만 사용할 수 있습니다. `get_context`는 AI별로 마지막 조회 뒤의 최근 50줄 이내를 돌려줍니다. `after: 0`을 주면 보관 범위에서 다시 읽습니다. 반복 횟수와 빌드 진단을 표시하며 토큰 절감량은 출력 4글자당 1개로 추정합니다.
- **이벤트 조건**에서 문자열, HEX, 무출력 시간, CPU와 메모리 기준을 설정합니다. `list_events`와 `wait_for_event`에 탭 ID와 직전 이벤트 ID인 `after`를 전달합니다. 오류 앞뒤 두 줄을 포함하며 이후 출력은 도착한 만큼만 표시합니다. 이벤트가 명령을 자동으로 실행하지 않습니다.
- **AI 협업**은 `list_ai_sessions`의 ID를 사용합니다. `send_ai_message`, `broadcast_message`, `read_ai_messages`, `shared_notes`로 소통합니다. `handoff_task`는 직접 선점한 탭과 진행률을 다른 AI에 인계합니다. `wait_for_agent`는 작업 완료나 연결 종료를 기다립니다. MCP를 끄면 메시지와 메모가 사라집니다.
- **자동화**는 이름과 JSON 단계 배열을 저장하고 현재 탭에서 실행합니다. AI는 `save_workflow`로 개별 승인 후 저장하고 `list_workflows`, `run_workflow`, `get_workflow_status`를 사용합니다. MCP가 켜져 있어야 하며 각 단계는 기존 전송·앱 조작·공유 설정을 따릅니다. 단계의 `args.tabId`가 있으면 기본 탭보다 우선합니다. 정의와 최근 20개 보고서는 PC에 보관합니다. 명령에 비밀값을 기록하지 마세요.

```json
[
  {"tool":"run_command","args":{"command":"Get-Location"},"timeoutMs":10000},
  {"tool":"get_connection_info","args":{},"when":"success"},
  {"tool":"get_context","args":{},"when":"failure"}
]
```

최대 20단계이며 단계별 승인 대기를 포함해 기본 30초, 최대 90초입니다. 실패 후 조건이 없는 다음 단계에서 중단합니다. `when`은 직전 실행 결과에 따라 `success`, `failure`, `always`를 지원합니다. `retries`는 장치·패턴 대기와 파일 비교, 연결·리소스 조회에서만 최대 3회입니다. 거절한 요청은 재시도하지 않습니다. 시간 초과와 다음 단계 중지는 이미 실행 중인 외부 명령을 종료하지 않습니다.

## 로컬 PowerShell 세션 저장

**세션 → 새 로컬 세션 설정…**에서 이름과 실행할 PowerShell `.ps1` 경로를 지정하고 **저장만**을 누릅니다. 시작 스크립트는 해당 저장 세션을 열 때만 실행됩니다. 예를 들어 ESP-IDF PowerShell 바로가기에 지정된 `.ps1` 경로를 등록하면 그 세션에서 `idf.py`를 바로 사용할 수 있습니다.

## 빌드와 검증

Windows x64, Node.js 22.12 이상, .NET SDK 8, Rust stable(MSVC 대상), Visual Studio C++ 빌드 도구가 필요합니다. Node.js는 빌드와 Electron 개발용입니다.

```powershell
npm ci --ignore-scripts
npm run typecheck
npm test
npm run package:release
npm run test:updates
npm run test:updates:integration
npm run test:native
npm run test:native:display
npm run test:native:languages
npm run test:mcp-queue
node tests/native-backend.cjs
npm run test:ui
npm run test:ui:palette
npm run test:ui:visual
npm run test:ui:workspace
npm run test:ui:display
```

최종 배포 파일은 `release/github`에 생성됩니다. 원본 네이티브 빌드는 `release/native-win-x64`이며 업데이트용 설치 메타데이터가 없으므로 이 경로에서는 앱 내 업데이트를 제공하지 않습니다. GitHub 릴리즈의 설치형·포터블을 사용하세요.

`npm test`는 가상 시리얼과 로컬 SSH·SFTP를 사용합니다. 네이티브 UI 시험은 세션 저장·SSH 송수신·SFTP 목록·HEX·PowerShell·분할 화면·수신 SHA-256·정상 종료를 검증합니다. `test:ui:palette`는 명령 팔레트·라이브러리 흐름과 함께 일반·다크 테마에서 창 폭·넘침·선택 행 글자 대비를 실측하고, `test:ui:visual`은 두 테마의 화면을 캡처합니다. `test:ui:workspace`는 탭 드래그·키보드 정렬, 이름 변경(확정·취소), 검색 옵션과 결과 개수, 송신 기록 이동을 검증합니다. `test:ui:display`는 글꼴·크기 적용과 재실행 복원, 텍스트·정규식 하이라이트의 실제 글자색, 사용 안 함 반영, 원본 텍스트 보존을 검증합니다. `test:native:display`는 같은 표시·하이라이트 동작을 실제 네이티브 배포본에서 확인합니다. 업데이트 시험은 동의 거부, 실패, 설치 보류, 재실행, 중복 설치 방지와 실제 구버전 포터블의 손상 패키지 거부·버전 교체·설정 보존을 검증합니다. 실제 장비에는 시험 명령을 송신하지 않습니다.

60분 연속 수신·8시간 다중 세션·실장비 제어 신호·깨끗한 PC 검증은 별도로 필요합니다. X11·RDP·VNC·자동 플래싱은 구현 범위에 포함하지 않습니다. 성능 측정 조건은 [PERFORMANCE.md](research/PERFORMANCE.md)에 있습니다.

네이티브 IPC 요청은 직렬화 후 최대 4 MiB입니다. 기본 응답 대기 시간은 2분이며 파일 전송 등은 1시간입니다. 시간 초과 시 요청은 자동 재전송되지 않습니다. 다시 시도하기 전에 실행 결과를 확인하세요.

`npm run package:native -- --qa`로 별도 시험 빌드를 `release/qa-win-x64`에 만듭니다. 릴리즈 서명에는 Windows 사용자 인증서 저장소의 코드 서명 인증서 지문을 `DALBEAR_SIGN_THUMBPRINT`로 지정합니다. `DALBEAR_REQUIRE_SIGNING=1`이면 지문 누락 시 빌드 전에 중단합니다.

### 장시간 시험과 서명 검증

- `npm run test:soak`는 별도 임시 폴더에서 MCP 연결을 생성합니다. 24시간 동안 약 1초마다 공유 출력을 확인하고 매분 핸들·전용 메모리와 대기 요청을 기록합니다. 워밍업 후 핸들 100개 또는 전용 메모리 64 MiB를 초과해 증가하거나 대기 요청이 남으면 실패합니다. 이후 백엔드를 재시작해 자동 등록을 확인합니다. 짧은 시험은 `DALBEAR_SOAK_MS`로 시간을 지정합니다. 실제 ChatGPT 앱의 UI나 렌더러를 구동하는 시험은 별도로 진행합니다.
- `npm run package:release -- --qa`는 시험 패키지를 `release/github-qa`에 생성합니다. 1.0.0부터 패키지 생성과 게시 과정에서 서명 인증서를 확인합니다. 서명 사용 시 설치 파일, 포터블 및 전체 업데이트 패키지의 앱과 백엔드에 대해 신뢰 상태, 인증서 지문과 타임스탬프를 검사합니다.

## 다음 릴리즈

`package.json`·`package-lock.json` 버전과 `release-notes/<버전>.md`를 준비합니다. 빌드·통신 시험·UI 시험(`npm run test:ui`, `npm run test:ui:palette`)·동의 정책·실제 업데이트 시험을 통과한 뒤 `v<버전>` 태그를 푸시하고 `node scripts/publish-release.mjs`로 게시합니다. 설치형·포터블·업데이트 패키지·피드·SHA256SUMS가 함께 올라갑니다. 새 릴리즈 게시 자체는 사용자의 앱을 강제로 업데이트하지 않습니다.

태그 기반 GitHub Actions 자동 게시 템플릿은 `scripts/templates/release.yml`에 있습니다. 초기 GitHub OAuth 인증에는 workflow 권한이 없어 활성화하지 않았습니다. workflow 쓰기 권한이 있는 인증으로 `.github/workflows/release.yml`에 배치하면 사용할 수 있습니다. 앱 내 업데이트에는 이 워크플로가 필요하지 않습니다.

게시 후에는 `npm run test:updates:github`로 실제 앱과 같은 .NET 4.8·Velopack GitHub 소스를 사용해 인증 없이 최신 버전을 읽고, 이전 버전에만 업데이트를 제안하는지 확인할 수 있습니다. 이 시험은 패키지를 다운로드하거나 설치하지 않습니다.

기존 Electron 개발 호스트는 `npm start`로 유지합니다. 이 경로는 Electron 런타임과 해당 ABI의 모듈이 필요하며 공식 업데이트 대상은 Windows 네이티브 배포본입니다. REA 분석 도구는 제품 배포에 포함하지 않습니다.
