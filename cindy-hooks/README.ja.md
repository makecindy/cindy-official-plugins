# Cindy Hooks · グローバルイベント通知

タスクが入力待ちになったときにランプを点灯させたり、デスクトップ通知を送ったり、ツールの動作を記録したりできます。Cindy Hooks は Windows、macOS、Linux で Cindy Desktop が観測したタスクやエンジンのイベントをローカルコマンドに配信します。配信は **async / observe-only** です。スクリプトの遅延、タイムアウト、エラーがあってもエージェントは処理を続けます。終了コードは配信結果を示し、コマンドの出力は破棄されます。承認やリクエストの書き換えは、各エンジンのネイティブフックやホストのポリシーが扱います。

## 使い始める

プラグインを有効にしてパネルを開き、Cindy で別の会話に切り替えます。パネルには選択中の会話、最近のイベント、配信状況が表示されます。既定の場所に `hooks.json` がなければ、同梱のレシーバーが自動でタスクの状態を記録します。

独自のコマンドを使うには、ローカルの `hooks.json` のパスを入力するか、そのファイルがあるフォルダーを選んで設定を保存します。ファイルの検証に成功すると設定が保存されます。以後、ファイルの変更は次の配信から反映されます。登録したコマンドはデスクトップユーザーの権限で実行されるため、信頼できる設定ファイルを指定してください。

| OS | 既定の設定ファイル |
| --- | --- |
| Windows | `%APPDATA%\Cindy-Hooks\hooks.json` |
| macOS | `~/Library/Application Support/Cindy-Hooks/hooks.json` |
| Linux | `$XDG_CONFIG_HOME/cindy-hooks/hooks.json` または `~/.config/cindy-hooks/hooks.json` |

## イベントをログに記録する

Node.js をインストールし、書き込み可能なローカルフォルダーに次の内容を `hooks.json` として保存します。Cindy が `node` を見つけられない場合は、`command` に Node 実行ファイルのフルパスを指定してください。

```json
{
  "hooks": {
    "HarnessEvent": [
      { "hooks": [{ "type": "command", "command": "node", "args": ["log.cjs"] }] }
    ]
  }
}
```

同じフォルダーに次のスクリプトを `log.cjs` として保存します。パネルで設定を保存してから会話を切り替えると、同じフォルダーの `events.log` で `did-session-switched` を確認できます。

```javascript
const fs = require('node:fs');
const event = JSON.parse(fs.readFileSync(0, 'utf8'));
fs.appendFileSync('events.log', event.hostEvent + '\n');
```

コマンドは配信ごとに、標準入力から UTF-8 の JSON オブジェクトを 1 件読み取ります。`HarnessEvent` では Cindy が観測した Codex、Claude Code、Pi のエンジンイベントを、`TaskStateChanged` ではタスクの状態更新を受け取れます。`SelectedSessionChanged` は Cindy で選択中の会話が切り替わったことを知らせます。
