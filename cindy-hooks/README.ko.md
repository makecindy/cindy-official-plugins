# Cindy Hooks · 전역 이벤트 알림

작업이 입력을 기다릴 때 표시등을 켜거나 데스크톱 알림을 보내고, 도구 사용 기록을 남길 수 있습니다. Cindy Hooks는 Windows, macOS, Linux에서 Cindy Desktop이 관찰한 작업 및 엔진 이벤트를 로컬 명령에 전달합니다. 전달 방식은 **async / observe-only**입니다. 스크립트가 느리거나 시간이 초과되거나 오류가 나도 에이전트는 계속 실행됩니다. 종료 코드는 전달 결과를 나타내며 명령 출력은 폐기됩니다. 승인과 요청 변경은 각 엔진의 네이티브 훅이나 호스트 정책에서 처리합니다.

## 시작하기

플러그인을 활성화하고 패널을 연 뒤 Cindy에서 대화를 한 번 전환하세요. 패널에서 현재 선택한 대화, 최근 이벤트와 전달 상태를 확인할 수 있습니다. 기본 위치에 `hooks.json`이 없으면 내장 수신기가 자동으로 작업 상태를 기록합니다.

직접 작성한 명령을 실행하려면 로컬 `hooks.json` 경로를 입력하거나 파일이 들어 있는 폴더를 선택한 뒤 설정을 저장하세요. 파일 검증에 성공해야 경로가 저장됩니다. 이후 파일을 수정하면 다음 이벤트부터 반영됩니다. 등록된 명령은 데스크톱 사용자의 권한으로 실행되므로 신뢰할 수 있는 설정 파일을 선택하세요.

| 운영 체제 | 기본 설정 파일 |
| --- | --- |
| Windows | `%APPDATA%\Cindy-Hooks\hooks.json` |
| macOS | `~/Library/Application Support/Cindy-Hooks/hooks.json` |
| Linux | `$XDG_CONFIG_HOME/cindy-hooks/hooks.json` 또는 `~/.config/cindy-hooks/hooks.json` |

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
