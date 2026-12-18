# Cindy Hooks · グローバルイベント通知

タスクが入力待ちになったときにランプを点灯させたり、デスクトップ通知を送ったり、ツールの動作を記録したりできます。Cindy Hooks は Windows、macOS、Linux で Cindy Desktop が観測したタスクやエンジンのイベントをローカルコマンドに配信します。配信は **async / observe-only** です。スクリプトの遅延、タイムアウト、エラーがあってもエージェントは処理を続けます。終了コードは配信結果を示し、コマンドの出力は破棄されます。承認やリクエストの書き換えは、各エンジンのネイティブフックやホストのポリシーが扱います。

## 使い始める

プラグインを有効にしてパネルを開き、Cindy で別の会話に切り替えます。パネルには選択中の会話、最近のイベント、配信状況が表示されます。既定の場所に `hooks.json` がなければ、同梱のレシーバーが自動でタスクの状態を記録します。

独自のコマンドを使うには、ローカルの `hooks.json` のパスを入力するか、そのファイルがあるフォルダーを選んで設定を保存します。ファイルの検証に成功すると設定が保存されます。以後、ファイルの変更は次の配信から反映されます。登録したコマンドはデスクトップユーザーの権限で実行されるため、信頼できる設定ファイルを指定してください。

| OS | 既定の設定ファイル |
| --- | --- |
| Windows | `%USERPROFILE%\.cindy-hooks\hooks.json` |
| macOS / Linux | `~/.cindy-hooks/hooks.json` |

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

## アップグレード後に配信が一時停止した場合

初回のアップグレード時に内蔵レシーバーの `state.json` が破損し、信頼できる台帳がまだない場合も、パネルは状態の取得を続けます。タスクと選択のコマンドがすべて公開当時の v1 レシーバーを使う場合、その `receiver-state.json` に有効な履歴と正のタスクリビジョン・選択シーケンス番号がそろっていれば配信を再開します。初回復元時は、保存された各ターンを世代番号または開始時刻で識別できる必要があります。どちらにも対応しない ID だけでは再送と新しいターンを区別できません。デスクトップ版 Cindy の自動復元は、Windows の `Program Files\nodejs`、macOS の Homebrew または `/usr/local/bin/node`、Linux の `/usr/bin/node` または `/usr/local/bin/node` にインストールされた外部 Node.js を確認します。ラッパー経由のコマンドや確認できないインストール先では、配信を停止したままにします。この台帳の適用範囲はそのレシーバーに限られます。カスタムコマンドや混在構成への切り替え時には、すべての受信側に有効な履歴が必要です。復元に必要なカウンターや履歴が不足している間、コマンドの配信は停止します。停止中の状態は `observation-only`、エラーコードは `COUNTER_RECEIVER_CORRUPT` です。WebView の番号は受信側の記録より古い場合があり、それだけで再開すると同じ処理が再実行されるおそれがあります。破損ファイルの元の内容は `state.json.pre-ledger-corrupt` に保存されます。

この環境で保存したバックアップを使用してください。カスタムコマンドを含む**すべての受信側**が受け取ったタスクの最大リビジョン、選択シーケンス番号、ターンの履歴をカバーしていることを確認できるまで、配信は一時停止したままにしてください。信頼できる `producer-counters.json` を復元すると、`revisionHigh` と `selectionSeq` がともに正の値であれば配信は自動で再開します。`state.json` だけを復元した場合は、内容を確認したうえで**復元した状態を確認して再読み込み**を選んでください。

復元後は現在の状態を表すスナップショットから配信を再開します。一時停止中に観測したイベントをコマンドとして再送することはありません。

状態ファイルの保存先は Windows では `%LOCALAPPDATA%\Cindy-Hooks`、macOS では `~/Library/Application Support/Cindy-Hooks`、Linux では `$XDG_STATE_HOME/cindy-hooks`（既定値 `~/.local/state/cindy-hooks`）です。
