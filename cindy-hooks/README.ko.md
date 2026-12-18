# Cindy Hooks · 전역 이벤트 알림

작업이 입력을 기다릴 때 표시등을 켜거나 데스크톱 알림을 보내고, 도구 사용 기록을 남길 수 있습니다. Cindy Hooks는 Windows, macOS, Linux에서 Cindy Desktop이 관찰한 작업 및 엔진 이벤트를 로컬 명령에 전달합니다. 전달 방식은 **async / observe-only**입니다. 스크립트가 느리거나 시간이 초과되거나 오류가 나도 에이전트는 계속 실행됩니다. 종료 코드는 전달 결과를 나타내며 명령 출력은 폐기됩니다. 승인과 요청 변경은 각 엔진의 네이티브 훅이나 호스트 정책에서 처리합니다.

## 시작하기

플러그인을 활성화하고 패널을 연 뒤 Cindy에서 대화를 한 번 전환하세요. 패널에서 현재 선택한 대화, 최근 이벤트와 전달 상태를 확인할 수 있습니다. 기본 위치에 `hooks.json`이 없으면 내장 수신기가 자동으로 작업 상태를 기록합니다.

직접 작성한 명령을 실행하려면 로컬 `hooks.json` 경로를 입력하거나 파일이 들어 있는 폴더를 선택한 뒤 설정을 저장하세요. 파일 검증에 성공해야 경로가 저장됩니다. 이후 파일을 수정하면 다음 이벤트부터 반영됩니다. 등록된 명령은 데스크톱 사용자의 권한으로 실행되므로 신뢰할 수 있는 설정 파일을 선택하세요.

| 운영 체제 | 기본 설정 파일 |
| --- | --- |
| Windows | `%USERPROFILE%\.cindy-hooks\hooks.json` |
| macOS / Linux | `~/.cindy-hooks/hooks.json` |

## 이벤트 기록하기

Node.js를 설치한 뒤, 쓰기 권한이 있는 로컬 폴더에 다음 내용을 `hooks.json`으로 저장하세요. Cindy에서 `node`를 찾지 못하면 `command`에 Node 실행 파일의 전체 경로를 입력하세요.

```json
{
  "hooks": {
    "HarnessEvent": [
      { "hooks": [{ "type": "command", "command": "node", "args": ["log.cjs"] }] }
    ]
  }
}
```

다음 스크립트를 같은 폴더에 `log.cjs`로 저장하세요. 패널에서 설정을 저장하고 다른 대화로 전환하면 같은 폴더의 `events.log`에서 `did-session-switched`를 확인할 수 있습니다.

```javascript
const fs = require('node:fs');
const event = JSON.parse(fs.readFileSync(0, 'utf8'));
fs.appendFileSync('events.log', event.hostEvent + '\n');
```

명령은 이벤트가 전달될 때마다 표준 입력으로 UTF-8 JSON 객체 하나를 받습니다. `HarnessEvent`를 구독하면 Cindy가 관찰한 Codex, Claude Code, Pi의 엔진 이벤트를 받습니다. `TaskStateChanged`는 작업 상태 변경을, `SelectedSessionChanged`는 Cindy에서 선택한 대화가 바뀌었음을 알립니다.

## 업그레이드 후 전달이 일시 중지된 경우

처음 업그레이드할 때 내장 수신기의 `state.json`이 손상되고 검증된 원장이 없어도 패널은 상태 수집을 계속합니다. 작업 및 선택 명령이 모두 원본 v1 수신기를 사용하고 해당 `receiver-state.json`에 유효한 기록과 양수인 작업 리비전 및 선택 순번이 있으면 전달을 재개합니다. 처음 복구할 때 저장된 각 턴은 세대 번호 또는 시작 시각으로 식별할 수 있어야 합니다. 둘 중 어느 쪽에도 대응하지 않는 ID만으로는 재전송과 새 턴을 구별할 수 없습니다. 데스크톱용 Cindy의 자동 복구는 Windows의 `Program Files\nodejs`, macOS의 Homebrew 또는 `/usr/local/bin/node`, Linux의 `/usr/bin/node` 또는 `/usr/local/bin/node`에 설치된 외부 Node.js를 확인합니다. 래퍼를 거치는 명령이나 설치 위치를 확인할 수 없는 경우에는 전달을 일시 중지합니다. 이 원장의 순번은 해당 수신기에만 적용됩니다. 사용자 지정 또는 혼합 등록으로 전환하면 모든 수신기를 포괄하는 기록이 필요합니다. 복구에 필요한 순번이나 기록이 없으면 명령 전달은 일시 중지됩니다. 이때 상태는 `observation-only`, 오류 코드는 `COUNTER_RECEIVER_CORRUPT`입니다. WebView의 순번은 수신기가 이미 처리한 순번보다 낮을 수 있어 그것만으로 전달을 재개하면 같은 동작이 반복될 수 있습니다. 손상된 파일의 원본 바이트는 `state.json.pre-ledger-corrupt`에 보존됩니다.

이 설치 환경에서 저장한 백업을 사용하세요. 사용자 지정 명령을 포함한 **모든 수신기**가 이미 받은 작업 리비전의 최댓값, 선택 순번 및 턴 기록이 백업에 포함되어 있는지 확인할 수 없으면 전달을 일시 중지한 상태로 두세요. 신뢰할 수 있는 `producer-counters.json`을 복원하면 `revisionHigh`와 `selectionSeq`가 모두 양수일 때 자동으로 전달을 재개합니다. `state.json`만 복원했다면 해당 기록을 확인한 뒤 **복원된 상태 확인 후 다시 읽기**를 선택하세요.

복원 후에는 현재 상태의 스냅샷부터 전달을 재개합니다. 일시 중지 중에 관찰한 이벤트는 명령으로 다시 전달하지 않습니다.

상태 디렉터리는 Windows에서 `%LOCALAPPDATA%\Cindy-Hooks`, macOS에서 `~/Library/Application Support/Cindy-Hooks`, Linux에서 `$XDG_STATE_HOME/cindy-hooks`(기본값 `~/.local/state/cindy-hooks`)입니다.
