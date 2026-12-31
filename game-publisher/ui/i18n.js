'use strict';
(() => {
  const SUPPORTED = ['zh-CN', 'en', 'ja', 'ko'];
  const normalizeLocale = (raw) => {
    const loc = String(raw || '').trim();
    if (!loc) return null;
    if (/^zh\b/i.test(loc)) return 'zh-CN';
    if (/^ja\b/i.test(loc)) return 'ja';
    if (/^ko\b/i.test(loc)) return 'ko';
    return 'en';
  };

  const EXACT = {
    "背景图": ["Background image","背景画像","배경 이미지"],
    "显示背景图": ["Show background image","背景画像を表示","배경 이미지 표시"],
    "游戏原图": ["Original artwork","元の画像","게임 원본 이미지"],
    "作品页封面": ["Listing cover","作品のカバー","작품 표지"],
    "渐变颜色": ["Gradient color","グラデーションの色","그라데이션 색"],
    "截图 1": ["Screenshot 1","スクリーンショット 1","스크린샷 1"],
    "截图 2": ["Screenshot 2","スクリーンショット 2","스크린샷 2"],
    "截图 3": ["Screenshot 3","スクリーンショット 3","스크린샷 3"],
    "使用相对路径和准确的文件名大小写。外部资源须支持 HTTPS 及跨域访问。": ["Use case-sensitive relative paths. External assets need HTTPS and cross-origin access.","相対パスとファイル名の大小文字を確認してください。外部リソースには HTTPS とクロスオリジン対応が必要です。","파일 이름의 대소문자와 상대 경로를 확인하세요. 외부 리소스는 HTTPS 및 교차 출처 접근을 지원해야 합니다."],
    "在手势后启用音频，测试存储不可用、切后台和窗口变化。全屏在设备窗口内模拟，跨域隔离和方向锁请用草稿实测。": ["Enable audio after input. Test blocked storage, resuming and resizing. Fullscreen is simulated within the device. Verify isolation and rotation lock in a draft.","入力後の音声、保存制限、復帰、リサイズを確認します。全画面は端末内の模擬表示です。分離と向きのロックは下書きで確認してください。","입력 후 소리, 저장 제한, 복귀와 크기 변경을 테스트하세요. 전체 화면은 기기 안에서 시뮬레이션합니다. 초안에서 격리와 방향 잠금을 확인하세요."],
    "官方嵌入与压缩规则 ↗": ["Embedding and compression ↗","埋め込みと圧縮 ↗","임베드 및 압축 ↗"],
    "选择 HTML 类型，先保存草稿。核对分类、最多 10 个相关标签、生成式 AI 使用情况和成人内容标记。": ["Choose HTML and save a draft. Review the category, up to 10 relevant tags, generative AI disclosure and adult content flags.","HTML で下書きを保存し、分類、関連タグ（10 件まで）、生成 AI の利用と成人向け表示を確認してください。","HTML로 초안을 저장하고 분류, 관련 태그 최대 10개, 생성형 AI 사용과 성인 콘텐츠 표시를 확인하세요."],
    "首发指南 ↗": ["Getting started ↗","公開ガイド ↗","시작 가이드 ↗"],
    "主题与截图 ↗": ["Themes and screenshots ↗","テーマと画面写真 ↗","테마 및 스크린샷 ↗"],
    "内容质量 ↗": ["Quality guidelines ↗","品質ガイドライン ↗","품질 지침 ↗"],
    "同一频道会更新原文件。上传、处理完成、公开和进入搜索是不同阶段。": ["Pushing to the same channel updates that file. Upload, processing, publishing and indexing are separate stages.","同じチャンネルへの送信はファイルを更新します。アップロード、処理、公開、検索への登録は別の段階です。","동일 채널에 올리면 기존 파일이 갱신됩니다. 업로드, 처리, 공개, 검색 등록은 별개 단계입니다."],
    "访问范围 ↗": ["Visibility ↗","公開範囲 ↗","공개 범위 ↗"],
    "搜索收录 ↗": ["Search indexing ↗","検索への登録 ↗","검색 등록 ↗"],
    "已验证桌面嵌入与全屏缩放": ["Desktop embed and fullscreen resize tested","PC の埋め込みと全画面を確認","PC 임베드 및 전체 화면 크기 확인"],
    "手机横竖屏可操作，声音在手势后播放": ["Mobile controls work in both orientations. Audio starts on input.","スマホの縦横操作と入力後の音声を確認","휴대폰 양방향 조작과 입력 후 소리 확인"],
    "存储受限时仍能打开和重试": ["Launch and retry work with storage blocked","保存制限時も起動と再試行が可能","저장 제한 시 시작 및 재시도 확인"],
    "封面、截图与实际玩法一致": ["Cover and screenshots reflect gameplay","カバーと画面写真は実際のプレイに一致","표지와 스크린샷이 실제 플레이와 일치함"],
    "HTML 类型和浏览器运行文件已选对": ["HTML type and browser file confirmed","HTML 形式とブラウザ用ファイルを確認","HTML 형식 및 브라우저 파일 확인"],
    "已核对内容声明和访问范围": ["Disclosures and visibility reviewed","内容の申告と公開範囲を確認","콘텐츠 표시 및 공개 범위 확인"],
    "最长路径": ["Longest path","最長パス","최장 경로"],
    "最大文件": ["Largest file","最大ファイル","가장 큰 파일"],
    "解压后": ["Extracted","展開後","압축 해제 후"],
    "已通过预检": ["Preflight passed","事前検査に合格","사전 검사 통과"],
    "未确认": ["Unconfirmed","未確認","미확인"],
    "按 UTF-8 和大小写检查路径。包内预检不代表已上传或公开。": ["Check UTF-8 paths and case. Preflight only checks the package locally.","UTF-8 パスの大小文字を確認します。事前検査ではアップロードや公開は行いません。","UTF-8 경로와 대소문자를 확인하세요. 사전 검사는 업로드 또는 공개를 하지 않습니다."],
    "请在 itch.io 草稿核对浏览器运行文件、手机方向和声音。": ["Check the browser file, phone orientation and sound in an itch.io draft.","itch.io の下書きでブラウザ用ファイル、端末の向き、音声を確認してください。","itch.io 초안에서 브라우저 파일, 휴대폰 방향 및 소리를 확인하세요."],
    "运行异常": ["Runtime error","実行エラー","실행 오류"],
    "核对平台专属功能": ["Review platform-specific features","プラットフォーム専用機能を確認","플랫폼 전용 기능 확인"],
    "检测到第一方 SDK。请核对排行榜、好友、成就和存档在独立运行时的替代行为。": ["First-party SDK detected. Check standalone behavior for leaderboards, friends, achievements and saves.","専用 SDK を検出しました。単独実行時のランキング、フレンド、実績、保存の動作を確認してください。","전용 SDK가 감지되었습니다. 독립 실행 시 순위표, 친구, 업적 및 저장 동작을 확인하세요."],
    "嵌入": ["Embed","埋め込み","임베드"],
    "页面": ["Page","ページ","페이지"],
    "作品页与素材": ["Page & media","作品と素材","페이지 및 자료"],
    "itch.io · HTML5 网页试玩": ["itch.io · HTML5 preview","itch.io · HTML5 試遊","itch.io · HTML5 미리보기"],
    "当前试玩": ["Preview","試遊","미리보기"],
    "等待点击": ["Click to play","クリック待ち","클릭 대기"],
    "正在读取或生成本机素材…": ["Preparing local media…","素材を準備中…","자료 준비 중…"],
    "尚未运行": ["Not started","未起動","시작 전"],
    "全屏": ["Fullscreen","全画面","전체 화면"],
    "结束试玩": ["End session","試遊を終了","플레이 종료"],
    "退出全屏": ["Exit fullscreen","全画面を終了","전체 화면 종료"],
    "嵌入设置": ["Embed settings","埋め込み設定","임베드 설정"],
    "移动端 · 点击全屏": ["Mobile · Tap for fullscreen","モバイル · タップで全画面","모바일 · 탭하여 전체 화면"],
    "桌面 · 全屏": ["Desktop · Fullscreen","PC · 全画面","PC · 전체 화면"],
    "页内嵌入 · 点击运行": ["In page · Click to play","ページ内 · クリックで開始","페이지 내 · 클릭 후 실행"],
    "页内嵌入 · 自动运行": ["In page · Auto-start","ページ内 · 自動開始","페이지 내 · 자동 실행"],
    "此游戏可能不适合移动设备，仍可尝试。": ["May not work on mobile. You can still try.","モバイル非対応の可能性があります。起動はできます。","모바일에서 작동하지 않을 수 있지만 실행할 수 있습니다."],
    "旋转设备": ["Rotate","回転","회전"],
    "启动全部": ["Run all","すべて開始","모두 실행"],
    "页面与素材": ["Page & media","ページと素材","페이지 및 자료"],
    "仅在本机模拟，发布时请在 itch.io 后台核对相同设置。": ["Local preview only. Match these options on itch.io.","ローカル試遊です。公開前に itch.io の設定も確認してください。","로컬 미리보기입니다. itch.io에서도 설정을 확인하세요."],
    "桌面嵌入": ["Desktop embed","PC の埋め込み","PC 임베드"],
    "页内嵌入": ["Embed in page","ページ内","페이지 내"],
    "点击全屏": ["Launch fullscreen","全画面で開始","전체 화면 시작"],
    "嵌入宽度": ["Embed width","表示幅","너비"],
    "嵌入高度": ["Embed height","表示高さ","높이"],
    "本机预览尺寸范围为 160–4096 px": ["Preview supports 160–4096 px.","プレビューは 160–4096 px です。","미리보기 범위는 160–4096 px입니다."],
    "点击后再加载": ["Click to play","クリック後に読み込む","클릭 후 로드"],
    "右下角全屏按钮": ["Fullscreen button at bottom right","右下に全画面ボタン","오른쪽 아래 전체 화면 버튼"],
    "自动运行时，浏览器可能在首次交互前静音。": ["Audio may be muted until the first input.","最初の操作まで消音される場合があります。","첫 입력까지 소리가 나지 않을 수 있습니다."],
    "显示滚动条": ["Show scrollbars","スクロールバーを表示","스크롤바 표시"],
    "切换启动方式或滚动条会重载游戏。": ["Launch and scroll changes reload the game.","起動方法かスクロール設定の変更で再読み込みします。","시작 방식 또는 스크롤 설정 변경 시 다시 로드합니다."],
    "手机与平板": ["Phones & tablets","スマホとタブレット","휴대폰 및 태블릿"],
    "已针对移动端优化": ["Mobile friendly","モバイル対応","모바일 지원"],
    "屏幕方向": ["Orientation","画面の向き","화면 방향"],
    "任意方向": ["Any orientation","指定なし","모든 방향"],
    "优先横屏": ["Landscape","横向き優先","가로 우선"],
    "优先竖屏": ["Portrait","縦向き優先","세로 우선"],
    "设备方向与首选方向不同，请旋转后再试。": ["Rotate to test the preferred orientation.","回転して希望の向きを確認してください。","기기를 돌려 원하는 방향에서 확인하세요."],
    "移动端始终点击后全屏。未勾选优化时会提醒玩家，仍可启动。": ["On mobile, tap to launch fullscreen. The compatibility warning allows play.","モバイルはタップで全画面になります。非対応の警告後も起動できます。","모바일은 탭 후 전체 화면으로 시작합니다. 경고가 있어도 실행 가능합니다."],
    "启动画面": ["Launch screen","起動画面","시작 화면"],
    "使用游戏封面作背景": ["Use cover as background","カバーを背景に使う","표지를 배경으로 사용"],
    "叠加渐变": ["Gradient overlay","グラデーション","그라데이션 추가"],
    "副本适配": ["Local changes","コピーへの変更","사본 변경 사항"],
    "检测到 TapTap 启动协议": ["TapTap startup detected","TapTap 起動信号を検出","TapTap 시작 신호 감지"],
    "有未解决的打包问题": ["Packaging issues remain","パッケージの問題があります","패키지 문제 있음"],
    "itch.io 不会发送启动消息，请确认能直接操作游戏。": ["itch.io sends no start signal. Verify direct input.","itch.io は起動信号を送りません。直接操作できるか確認してください。","itch.io는 시작 신호를 보내지 않습니다. 직접 조작을 확인하세요."],
    "让 Cindy 适配": ["Ask Cindy to adapt","Cindy に対応を依頼","Cindy에 요청"],
    "发现页卡片": ["Browse card","一覧カード","탐색 카드"],
    "封面示意": ["Sample cover","カバー例","표지 예시"],
    "查看封面": ["View cover","カバーを表示","표지 보기"],
    "建议封面 630 × 500 或等比例大图，另配 3–5 张不同的实机截图。": ["Use a 630 × 500 cover or larger in the same ratio, plus 3–5 gameplay screenshots.","推奨は 630 × 500 以上の同比率のカバーと 3～5 枚のプレイ画像です。","630 × 500 이상 같은 비율의 표지와 실제 화면 3–5장을 권장합니다."],
    "作品页预览": ["Project page preview","作品ページのプレビュー","작품 페이지 미리보기"],
    "在右栏展示截图": ["Show screenshots on the right","右の列に画像を表示","오른쪽에 스크린샷 표시"],
    "HTML5 默认单栏，截图仍可用于发现页。": ["HTML5 defaults to one column. Screenshots still appear in listings.","HTML5 は標準で 1 列です。一覧では画像も表示されます。","HTML5의 기본은 한 열이며 탐색 페이지에는 스크린샷이 표시됩니다."],
    "复制名称": ["Copy title","名前をコピー","제목 복사"],
    "复制后缀": ["Copy slug","URL 末尾をコピー","슬러그 복사"],
    "复制短简介": ["Copy summary","概要をコピー","요약 복사"],
    "复制详情": ["Copy description","説明をコピー","설명 복사"],
    "已复制": ["Copied","コピーしました","복사됨"],
    "封面与实机截图": ["Cover & screenshots","カバーとプレイ画像","표지 및 스크린샷"],
    "重新取景": ["Retake","再撮影","다시 촬영"],
    "生成封面与截图": ["Capture cover & screenshots","カバーと画像を作成","표지 및 스크린샷 생성"],
    "取景使用当前平台副本。对话发布卡片可复制原图、编辑文案和打开素材文件夹。": ["Captures the current build. Copy full images, edit text or open the folder in the chat card.","現在のビルドを撮影します。チャットで原寸画像のコピーや文章編集、フォルダの表示ができます。","현재 빌드를 촬영합니다. 채팅 카드에서 원본 복사, 글 편집 및 폴더 열기가 가능합니다."],
    "新建作品 ↗": ["Create project ↗","新しい作品 ↗","새 작품 ↗"],
    "查看作品 ↗": ["View project ↗","作品を見る ↗","작품 보기 ↗"],
    "创作后台 ↗": ["Dashboard ↗","管理画面 ↗","대시보드 ↗"],
    "上传后请等待构建处理，勾选浏览器运行文件，核对草稿、受限或公开状态。": ["Wait for processing, mark the browser build and check Draft, Restricted or Public visibility.","処理後にブラウザ用ファイルを選び、下書き、限定、公開を確認してください。","처리 후 브라우저용 파일을 선택하고 초안, 제한 또는 공개 상태를 확인하세요."],
    "游戏视口": ["Viewport","ゲーム表示領域","게임 뷰포트"],
    "启动方式": ["Launch mode","起動方法","시작 방식"],
    "运行中": ["Running","実行中","실행 중"],
    "需修复": ["Needs a fix","修正が必要","수정 필요"],
    "需适配": ["Needs adaptation","対応が必要","변경 필요"],
    "无异常": ["No errors","異常なし","문제 없음"],
    "itch.io 自检": ["itch.io checks","itch.io 診断","itch.io 검사"],
    "加载中": ["Loading","読み込み中","불러오는 중"],
    "检查中": ["Checking","検査中","검사 중"],
    "TapTap 协议": ["TapTap protocol","TapTap プロトコル","TapTap 프로토콜"],
    "itch.io 上传记录": ["itch.io uploads","itch.io アップロード履歴","itch.io 업로드 내역"],
    "HTML5 嵌入": ["HTML5 embedding","HTML5 埋め込み","HTML5 임베드"],
    "创建项目": ["Create a project","プロジェクト作成","프로젝트 생성"],
    "频道与可见性": ["Channels & visibility","チャンネルと公開範囲","채널 및 공개 범위"],
    "在五种屏幕上跑一遍": ["Test on five screens","5 画面でテスト","다섯 화면에서 테스트"],
    "正在五种屏幕上运行…": ["Testing five screens…","5 画面でテスト中…","다섯 화면에서 테스트 중…"],
    '游戏发行台': ['Game Publishing Studio', 'ゲーム配信スタジオ', '게임 퍼블리싱 스튜디오'],
    '正在打开…': ['Opening…', '開いています…', '여는 중…'],
    '试玩': ['Play', 'プレイ', '플레이'],
    '总览': ['Overview', '概要', '개요'],
    '检查': ['Check', 'チェック', '검사'],
    '发布': ['Publish', '公開', '배포'],
    '数据': ['Data', 'データ', '데이터'],
    '版本': ['Versions', 'バージョン', '버전'],
    '项目': ['Project', 'プロジェクト', '프로젝트'],
    '发布到': ['Publish', '公開先', '배포'],
    '打包发布': ['Package & Publish', 'パッケージして公開', '패키징 및 배포'],
    '查看发布': ['View Release', '公開状況を見る', '배포 보기'],
    '立即发布': ['Publish Now', '今すぐ公開', '지금 배포'],
    '开始发布': ['Start Publish', '公開を開始', '배포 시작'],
    '打包并检查': ['Package & Check', 'パッケージと検査', '패키징 및 검사'],
    '项目总览、检查、发布、数据和版本': ['Overview, Check, Publish, Data & Versions', '概要・検査・公開・データ・バージョン', '개요, 검사, 배포, 데이터 및 버전'],
    '返回试玩': ['Back to Play', 'プレイに戻る', '플레이로 돌아가기'],
    '项目菜单': ['Project Menu', 'プロジェクトメニュー', '프로젝트 메뉴'],
    '工作区视图': ['Workspace Views', 'ワークスペースビュー', '워크스페이스 보기'],
    '项目视图': ['Project Views', 'プロジェクトビュー', '프로젝트 보기'],
    '外观': ['Theme', '外観', '테마'],
    '语言': ['Language', '言語', '언어'],
    '浅色': ['Light', 'ライト', '라이트'],
    '深色': ['Dark', 'ダーク', '다크'],
    '跟随': ['Auto', '自動', '자동'],
    '自动': ['Auto', '自動', '자동'],
    '主题：浅色': ['Theme: Light', 'テーマ：ライト', '테마: 라이트'],
    '主题：深色': ['Theme: Dark', 'テーマ：ダーク', '테마: 다크'],
    '主题：跟随宿主': ['Theme: Follow Cindy', 'テーマ：Cindyに合わせる', '테마: Cindy 따름'],
    '切换明暗主题': ['Switch Light/Dark Theme', 'ライト/ダーク切替', '라이트/다크 테마 전환'],
    'B 站': ['Bilibili', 'Bilibili', 'Bilibili'],
    '小红书': ['Xiaohongshu', 'Xiaohongshu', '샤오홍슈'],
    '抖音小站': ['Douyin', 'Douyin', '더우인'],
    '抖音': ['Douyin', 'Douyin', '더우인'],
    '原版游戏': ['Original Game', 'オリジナル版', '원본 게임'],
    '原版': ['Original', 'オリジナル', '원본'],
    '四端对比': ['4-Platform Compare', '4プラットフォーム比較', '4개 플랫폼 비교'],
    '四平台对比': ['4-Platform Compare', '4プラットフォーム比較', '4개 플랫폼 비교'],
    '五端对比': ['5-Platform Compare', '5プラットフォーム比較', '5개 플랫폼 비교'],
    '五平台对比': ['5-Platform Compare', '5プラットフォーム比較', '5개 플랫폼 비교'],
    '已上传': ['Uploaded', 'アップロード済', '업로드됨'],
    '待连接': ['Connect', '未接続', '연결 필요'],
    '在对话中发布': ['Publish in Chat', 'チャットで公開', '채팅에서 배포'],
    '查看审核进度': ['Review Status', '審査状況を見る', '심사 상태 보기'],
    'HTML5 网页试玩 · butler 上传': ['HTML5 Browser Play · butler Upload', 'HTML5 ブラウザ試遊 · butler 送信', 'HTML5 브라우저 플레이 · butler 업로드'],
    '在 itch.io 创作后台查看访问与下载数据': ['View visits and downloads in the itch.io creator dashboard', 'itch.io クリエイターダッシュボードでアクセスとDL数を確認', 'itch.io 크리에이터 대시보드에서 방문 및 다운로드 지표 확인'],
    '打开创作后台 ↗': ['Open Dashboard ↗', 'ダッシュボードを開く ↗', '대시보드 열기 ↗'],
    '四端同屏对比': ['Side-by-Side 4 Platforms', '4プラットフォーム同時比較', '4개 플랫폼 나란히 비교'],
    '同屏查看四个平台': ['Compare all 4 platforms side by side', '4プラットフォームを同時表示', '4개 플랫폼을 한 화면에서 비교'],
    '五屏对比': ['5-Device Wall', '5画面比較', '5화면 기기 비교'],
    '评审五屏': ['5 Review Sizes', '審査5サイズ', '심사 5화면'],
    '手机、平板与电脑': ['Phone, Tablet & Desktop', 'スマホ・タブレット・PC', '폰·태블릿·데스크톱'],
    '对比设备': ['Compare Devices', '比較デバイス', '비교 기기'],
    '仅运行项目原件': ['Run original project files only', '元ファイルのみを実行', '원본 프로젝트 파일만 실행'],
    'TapTap Play · App 预览与 SDK': ['TapTap Play · App preview & SDK', 'TapTap Play · アプリプレビューとSDK', 'TapTap Play · 앱 미리보기 및 SDK'],
    '互动容器 · 沉浸与普通模式': ['Toy Container · Immersive & Normal', 'Toyコンテナ · 没入/通常モード', 'Toy 컨테이너 · 몰입 및 일반 모드'],
    '小工具 · 笔记预览与窗口适配': ['MiniTool · Note & Window Fit', 'ミニツール · ノート表示と画面適応', '미니툴 · 노트 미리보기 및 창 대응'],
    '互动内容 · Feed 与详情双场景': ['Interactive · Feed & Detail Scenes', 'インタラクティブ · Feedと詳細の2画面', '인터랙티브 · 피드 및 상세 2장면'],
    '选择游戏文件夹': ['Choose Game Folder', 'ゲームフォルダを選択', '게임 폴더 선택'],
    '打开内置示例': ['Open Built-in Sample', 'サンプルゲームを開く', '내장 샘플 열기'],
    '换一个游戏': ['Switch Game', '別のゲームに切替', '다른 게임으로 전환'],
    '最近打开': ['Recent Games', '最近開いたゲーム', '최근 게임'],
    '打开文件夹': ['Open Folder', 'フォルダを開く', '폴더 열기'],
    '刷新': ['Refresh', '更新', '새로고침'],
    '运行': ['Runtime', '実行', '실행'],
    '视口': ['Viewport', 'ビューポート', '뷰포트'],
    '视频': ['Video', '動画', '비디오'],
    '自检': ['Audit', '診断', '자가진단'],
    '存储': ['Storage', 'ストレージ', '저장소'],
    '关卡': ['Levels', 'ステージ', '스테이지'],
    '指南': ['Guide', 'ガイド', '가이드'],
    '素材': ['Assets', '素材', '에셋'],
    '查看自检': ['View Audit', '診断を見る', '진단 보기'],
    '复制诊断': ['Copy Report', '診断をコピー', '진단 복사'],
    '多屏实测': ['Multi-Screen Check', 'マルチ画面検証', '멀티 화면 검증'],
    '手机试玩': ['Play on Phone', 'スマホで試遊', '폰에서 테스트'],
    '停止手机试玩': ['Stop Phone Preview', 'スマホ試遊を停止', '폰 미리보기 중지'],
    '单独试玩': ['Solo View', '単体表示', '단독 보기'],
    '适配': ['Adapt', '適応', '적응'],
    '打包': ['Package', 'パッケージ', '패키징'],
    '登录': ['Sign in', 'ログイン', '로그인'],
    '公开': ['Publish', '公開', '공개'],
    '送审': ['Submit', '審査提出', '심사 제출'],
    '导出': ['Export', '書き出し', '내보내기'],
    '打包并检查': ['Package & Verify', 'パッケージと検証', '패키징 및 검증'],
    '公开发布': ['Publish Publicly', '公開リリース', '공개 배포'],
    '公开并送审': ['Publish & Submit Review', '公開して審査提出', '공개 및 심사 제출'],
    '上传并生成预览链接': ['Upload Preview', 'プレビューをアップロード', '미리보기 업로드'],
    '提交审核': ['Submit for Review', '審査に提出', '심사 제출'],
    '直接上传': ['Upload via CLI', 'CLIで直接アップロード', 'CLI 직접 업로드'],
    '导出 ZIP': ['Export ZIP', 'ZIPを書き出し', 'ZIP 내보내기'],
    '打开目录': ['Reveal File', 'フォルダを開く', '폴더 열기'],
    '作品设置': ['Release Settings', '作品設定', '작품 설정'],
    '发布后操作': ['After Publishing', '公開後のアクション', '배포 후 동작'],
    '仅公开发布到社区': ['Community release only', 'コミュニティ公開のみ', '커뮤니티 공개만'],
    '公开并提交推荐评审': ['Publish & submit for recommendation', '公開しておすすめ審査に提出', '공개 및 추천 심사 제출'],
    '作品名称': ['Title', '作品名', '작품명'],
    '谁能看到': ['Visibility', '公開範囲', '공개 범위'],
    '仅拿到链接的人可见': ['Link only', 'リンクを知っている人のみ', '링크 보유자만'],
    '所有人可见': ['Public', '全員に公開', '전체 공개'],
    '已有作品编号（更新旧作品时填）': ['Existing Work ID (for updates)', '既存作品ID（更新時）', '기존 작품 ID (업데이트 시)'],
    '已有任务编号（更新未投稿作品时填）': ['Existing Task ID (unsubmitted)', '既存タスクID（未投稿の更新時）', '기존 작업 ID (미투고 업데이트 시)'],
    '可以打包了': ['Ready to package', 'パッケージ可能', '패키징 준비됨'],
    '安装包已准备好': ['Package ready', 'パッケージ準備完了', '패키지 준비 완료'],
    '有新改动，需要重新打包': ['Updated — rebuild required', '変更あり・再パッケージが必要', '변경됨 — 재패키징 필요'],
    '官方工具已就绪，可重新打包直传': ['Official CLI ready — rebuild to upload', '公式CLI準備完了・再ビルドで直接送信可', '공식 CLI 준비됨 — 재빌드 후 업로드 가능'],
    '还没有登录': ['Not signed in', '未ログイン', '로그인되지 않음'],
    '需要安装官方工具': ['Official CLI required', '公式CLIのインストールが必要', '공식 CLI 설치 필요'],
    '正在查看登录状态': ['Checking sign-in…', 'ログイン状態を確認中…', '로그인 상태 확인 중…'],
    '正在打包并检查': ['Packaging & verifying…', 'パッケージと検証を実行中…', '패키징 및 검증 중…'],
    '上次没有成功': ['Last attempt failed', '前回の実行に失敗しました', '이전 시도 실패'],
    '上次上传结果未知': ['Last upload result unknown', '前回の結果が不明です', '이전 업로드 결과 알 수 없음'],
    '平台上有更新的版本': ['Newer version on platform', 'プラットフォームに新しい版があります', '플랫폼에 더 새로운 버전이 있음'],
    '新改动和平台版本有冲突': ['Merge conflicts detected', 'マージ競合があります', '병합 충돌이 감지됨'],
    'Cindy 的修改还没保存': ['Unsaved platform edits', '未保存の変更があります', '저장되지 않은 플랫폼 수정 사항'],
    '没有通过发布前检查': ['Pre-publish check failed', '公開前チェックに失敗', '배포 전 검사 실패'],
    '账号还没开通': ['Account access not enabled', 'アカウント権限が未有効', '계정 권한 미활성화'],
    '查不到登录状态': ['Could not check sign-in', 'ログイン状態を取得できません', '로그인 상태를 확인할 수 없음'],
    '平台正在检查': ['Platform checks running', 'プラットフォーム審査中', '플랫폼 검사 중'],
    '已公开发布': ['Published', '公開済み', '공개 완료'],
    '已提交审核': ['Submitted for review', '審査提出済み', '심사 제출 완료'],
    '预览已生成': ['Preview ready', 'プレビュー生成済み', '미리보기 생성됨'],
    '让 Cindy 修复': ['Ask Cindy to Fix', 'Cindyに修正を依頼', 'Cindy에게 수정 요청'],
    '让 Cindy 合并': ['Ask Cindy to Merge', 'Cindyにマージを依頼', 'Cindy에게 병합 요청'],
    '让 Cindy 继续': ['Ask Cindy to Continue', 'Cindyに続行を依頼', 'Cindy에게 계속 요청'],
    '让 Cindy 安装': ['Ask Cindy to Install', 'Cindyに導入を依頼', 'Cindy에게 설치 요청'],
    '一键安装官方工具': ['Install Official CLI', '公式CLIをインストール', '공식 CLI 설치'],
    '一键升级官方工具': ['Upgrade Official CLI', '公式CLIをアップデート', '공식 CLI 업그레이드'],
    '官方工具需要升级': ['Official CLI needs upgrade', '公式CLIの更新が必要', '공식 CLI 업그레이드 필요'],
    '重新检查': ['Re-check', '再チェック', '다시 검사'],
    '切换已实名账号': ['Switch Verified Account', '本人確認済みアカウントへ切替', '실명 인증 계정으로 전환'],
    '让 Cindy 打开登录页': ['Ask Cindy to Sign In', 'Cindyでログインを開く', 'Cindy로 로그인 열기'],
    '登录 B 站': ['Sign In to Bilibili', 'Bilibiliにログイン', 'Bilibili 로그인'],
    '登录 TapTap Play': ['Sign In to TapTap Play', 'TapTap Playにログイン', 'TapTap Play 로그인'],
    '登录抖音小站': ['Sign In to Douyin', 'Douyinにログイン', '더우인 로그인'],
    '打开官方登录页 ↗': ['Open Official Sign-In ↗', '公式ログインを開く ↗', '공식 로그인 열기 ↗'],
    '打开平台后台 ↗': ['Open Platform Console ↗', '公式管理画面を開く ↗', '플랫폼 콘솔 열기 ↗'],
    '打开平台后台上传 ↗': ['Open Upload Console ↗', '管理画面でアップロード ↗', '콘솔에서 업로드 ↗'],
    '安装抖音官方工具': ['Install Douyin CLI', 'Douyin公式CLIをインストール', '더우인 공식 CLI 설치'],
    '打开小红书创作后台 ↗': ['Open Xiaohongshu Console ↗', 'Xiaohongshu管理画面を開く ↗', '샤오홍슈 콘솔 열기 ↗'],
    '无法扫码？打开小红书授权页 ↗': ['Can’t scan? Open Auth Page ↗', 'スキャン不可？認証ページを開く ↗', '스캔 불가? 인증 페이지 열기 ↗'],
    '直接打开小红书授权页 ↗': ['Open Xiaohongshu Auth Page ↗', 'Xiaohongshu認証ページを開く ↗', '샤오홍슈 인증 페이지 열기 ↗'],
    '用小红书 App 扫码或直接打开授权页': ['Scan with Xiaohongshu or Open Auth Page', 'Xiaohongshuでスキャンまたは認証ページを開く', '샤오홍슈로 스캔하거나 인증 페이지 열기'],
    '复制授权码': ['Copy Code', 'コードをコピー', '코드 복사'],
    '安装抖音小站官方工具并登录后，可直接上传、生成抖音 App 真机码并打开投稿页；也可以先导出 ZIP 到抖音小站门户手动上传。': [
      'Install and sign in to the official Douyin CLI to upload directly, generate a Douyin App QR preview, and open the submission page; or export a ZIP to upload manually in the Douyin portal.',
      'Douyin公式CLIをインストールしてログインすると、直接送信・実機プレビューQR生成・投稿ページ表示が可能です。ZIPを書き出してポータルから手動アップロードもできます。',
      '더우인 공식 CLI를 설치하고 로그인하면 직접 업로드, 실기기 QR 미리보기, 투고 페이지 열기가 가능하며, ZIP을 내보내 포털에 수동 업로드할 수도 있습니다.',
    ],
    '另备 4∶3 封面与方形图标。本机保存后，B 站上传时会自动一并带上。': [
      'Prepare a 4:3 cover and square icon. Saved local assets are uploaded automatically with Bilibili CLI.',
      '4:3カバーと正方形アイコンを用意してください。保存した素材はBilibili送信時に自動で添付されます。',
      '4:3 커버와 정사각형 아이콘을 준비하세요. 로컬에 저장하면 Bilibili 업로드 시 자동으로 함께 전송됩니다.',
    ],
    '我已登录，刷新': ['Signed In · Refresh', 'ログイン完了・更新', '로그인 완료 · 새로고침'],
    '重新登录': ['Sign In Again', '再ログイン', '다시 로그인'],
    '切换账号重登': ['Switch Account', '別アカウントでログイン', '다른 계정으로 로그인'],
    '当前账号未开通官方 CLI 权限': ['Official CLI access not enabled', '公式CLI権限が未開放です', '공식 CLI 권한이 열려 있지 않습니다'],
    '正在导出 ZIP…': ['Exporting ZIP…', 'ZIPを書き出し中…', 'ZIP 내보내는 중…'],
    '还没有确认创作者条款': ['Creator terms not accepted', 'クリエイター規約に未同意', '크리에이터 약관 미동의'],
    '前往确认创作者条款': ['Accept Creator Terms', 'クリエイター規約を確認', '크리에이터 약관 확인'],
    '导出合规 ZIP': ['Export Compliant ZIP', '準拠ZIPを書き出す', '규격 ZIP 내보내기'],
    'Windows 下建议导出 ZIP 上传': ['Export ZIP recommended on Windows', 'Windows では ZIP 書き出しを推奨', 'Windows에서는 ZIP 내보내기 권장'],
    '正在获取官方授权链接…': ['Fetching official sign-in link…', '公式認証リンクを取得中…', '공식 인증 링크를 가져오는 중…'],
    '等待官方授权确认…': ['Waiting for sign-in approval…', '認証の完了を待機中…', '로그인 승인을 기다리는 중…'],
    '登录未完成': ['Sign-in did not complete', 'ログインが完了しませんでした', '로그인이 완료되지 않았습니다'],
    '核对码': ['Code', '確認コード', '확인 코드'],
    '已尝试在电脑默认浏览器打开授权页；也可以用手机直接扫码完成登录。确认后这里会自动继续。': [
      'Opened the official authorization page in your browser, or scan the QR code on your phone. This view will continue automatically once approved.',
      'ブラウザで公式認証ページを開きました。スマホでQRコードを読み取ることもできます。承認後に自動で続行します。',
      '브라우저에서 공식 인증 페이지를 열었으며, 휴대폰으로 QR 코드를 스캔할 수도 있습니다. 승인되면 자동으로 계속됩니다.',
    ],
    '点击直接打开官方授权页（支持浏览器直登或手机扫码），密码不会经过这个插件。': [
      'Opens the official authorization page directly in your browser (or scan QR on mobile). Passwords never pass through this plugin.',
      '公式認証ページを直接開きます（ブラウザ／スマホQR対応）。パスワードはプラグインを経由しません。',
      '공식 인증 페이지를 직접 엽니다(브라우저 및 모바일 QR 지원). 비밀번호는 플러그인을 거치지 않습니다.',
    ],
    '让 Cindy 同步合并': ['Ask Cindy to Sync', 'Cindyに同期を依頼', 'Cindy에게 동기화 요청'],
    '再查一次': ['Check Again', '再確認', '다시 확인'],
    '看看是否已公开': ['Check Live Status', '公開状況を確認', '공개 여부 확인'],
    '成功': ['Done', '完了', '완료'],
    '失败': ['Failed', '失敗', '실패'],
    '结果未知': ['Unknown', '不明', '알 수 없음'],
    '进行中': ['Running', '実行中', '진행 중'],
    '等待游戏发送 Ready 消息。': ['Waiting for game Ready signal.', 'ゲームのReady信号を待機中。', '게임 Ready 신호 대기 중.'],
    '等待窗口信息…': ['Waiting for viewport info…', 'ビューポート情報を待機中…', '뷰포트 정보 대기 중…'],
    '等待当前画面采样…': ['Waiting for frame sample…', 'フレーム取得を待機中…', '화면 샘플 대기 중…'],
    '实时数据': ['Live Telemetry', 'リアルタイム計測', '실시간 텔레메트리'],
    '安全边距 · 上 / 右 / 下 / 左': ['Safe Insets · Top / Right / Bottom / Left', 'セーフエリア · 上/右/下/左', '안전 여백 · 상 / 우 / 하 / 좌'],
    '帧间隔 P95': ['Frame Time P95', 'フレーム間隔 P95', '프레임 간격 P95'],
    '超过 33.5 ms': ['Over 33.5 ms', '33.5 ms 超', '33.5 ms 초과'],
    '本机模拟': ['Local Simulation', 'ローカル模擬', '로컬 시뮬레이션'],
    '触感': ['Haptics', '触覚', '햅틱'],
    '关卡分析': ['Level Analytics', 'ステージ分析', '스테이지 분석'],
    '版本历史': ['Version History', 'バージョン履歴', '버전 기록'],
    '保存快照': ['Save Snapshot', 'スナップショット保存', '스냅샷 저장'],
    '恢复': ['Restore', '復元', '복원'],
    '发布记录': ['Release History', '配信履歴', '배포 기록'],
    '最近 7 天': ['Last 7 days', '過去7日間', '최근 7일'],
    '最近 30 天': ['Last 30 days', '過去30日間', '최근 30일'],
    '昨天': ['Yesterday', '昨日', '어제'],
    '今天': ['Today', '今日', '오늘'],
    '7 天': ['7d', '7日', '7일'],
    '30 天': ['30d', '30日', '30일'],
    '打开 Play Studio': ['Open Play Studio', 'Play Studio を開く', 'Play Studio 열기'],
    '多屏对照': ['Compare screens', '複数画面で比較', '여러 화면 비교'],
    '保存 Play 版本': ['Save Play version', 'Play 版を保存', 'Play 버전 저장'],
    '继续编辑': ['Resume editing', '編集を再開', '계속 편집'],
    '正在编辑 Play 版本': ['Editing the Play version', 'Play 版を編集中', 'Play 버전 편집 중'],
    '保存后即可打包。原版和其他平台版本保持不变。': ['Save to package. The original and other platforms stay unchanged.', '保存後にパッケージ化できます。原版や他のプラットフォーム版は変わりません。', '저장 후 패키징할 수 있습니다. 원본과 다른 플랫폼 버전은 변경되지 않습니다.'],
    '正在编辑独立副本。完成后回到这里保存，再打包发布。': ['Editing a separate copy. Return here to save before packaging.', '個別のコピーを編集中です。ここで保存してからパッケージ化してください。', '별도 사본을 편집 중입니다. 패키징 전에 여기로 돌아와 저장하세요.'],
    '用独立副本多屏试玩、检查封面和查看自检报告。': ['Use a separate copy to compare screens, inspect covers and review reports.', '個別のコピーで複数画面、カバー、チェック結果を確認できます。', '별도 사본에서 기기별 플레이, 표지 및 자체 검사 결과를 확인하세요.'],
    '试玩这一版': ['Play This Build', 'このビルドを試遊', '이 빌드 플레이'],
    '继续试玩': ['Continue Play', '試遊を続ける', '계속 플레이'],
    '作品设置与记录': ['Settings & History', '作品設定と履歴', '작품 설정 및 기록'],
    '试玩主题': ['Preview', '試遊テーマ', '미리보기'],
    '上传预览': ['Upload Preview', 'プレビュー送信', '미리보기 업로드'],
    '上传到抖音小站': ['Upload to Douyin', 'Douyinへ送信', '더우인 업로드'],
    '编辑发布素材': ['Edit Assets', '素材を編集', '에셋 편집'],
    '投稿': ['Submit', '投稿', '투고'],
    '去发布': ['Go to Publish', '公開へ進む', '배포로 이동'],
    '查看全部': ['View All', 'すべて見る', '전체 보기'],
    '包体构成': ['Bundle Breakdown', 'パッケージ構成', '번들 구성'],
    '最近动态': ['Recent Activity', '最近のアクティビティ', '최근 활동'],
    '还没有发布过。每次上传都会记在这里。': ['No releases yet. Every upload will appear here.', 'まだ公開履歴はありません。アップロードごとに記録されます。', '아직 배포 기록이 없습니다. 업로드할 때마다 여기에 기록됩니다.'],
    '存档': ['Saves', 'セーブ', '저장'],
    '日志': ['Logs', 'ログ', '로그'],
    '动态': ['Feed', 'フィード', '피드'],
    '容器': ['Container', 'コンテナ', '컨테이너'],
    '云端': ['Cloud', 'クラウド', '클라우드'],
    '场景': ['Scene', 'シーン', '장면'],
    '窗口': ['Window', 'ウィンドウ', '창'],
    '环境': ['Env', '環境', '환경'],
    '能力': ['APIs', '機能', '기능'],
    '榜单': ['Ranks', 'ランキング', '랭킹'],
    '云档': ['Cloud', 'クラウド', '클라우드'],
    '小站': ['Site', 'サイト', '사이트'],
    '性能': ['Perf', '性能', '성능'],
    '开玩': ['Play', 'プレイ', '시작'],
    '看演示': ['Demo', 'デモ', '데모'],
    '重开': ['Restart', 'やり直す', '재시작'],
    '重载': ['Reload', '再読込', '새로고침'],
    '有声': ['Sound On', '音声あり', '소리 켜짐'],
    '静音': ['Muted', 'ミュート', '음소거'],
    '帧率': ['FPS', 'FPS', 'FPS'],
    '等待采样': ['Waiting for samples', 'サンプリング待機中', '샘플 대기 중'],
    '等待上报': ['Waiting', '報告待ち', '보고 대기'],
    '等待就绪': ['Waiting', '待機中', '대기 중'],
    '暂无': ['N/A', 'なし', '없음'],
    '游戏就绪': ['Game Ready', 'ゲーム準備', '게임 준비'],
    '首次绘制': ['First Paint', '初回描画', '첫 렌더링'],
    '最长帧间隔': ['Max Frame Gap', '最大フレーム間隔', '최대 프레임 간격'],
    '最大心跳间隔': ['Max Heartbeat', '最大心拍間隔', '최대 하트비트'],
    '当前模式': ['Mode', '現在のモード', '현재 모드'],
    '得分': ['Score', 'スコア', '점수'],
    'JS 堆内存': ['JS Heap', 'JSヒープ', 'JS 힙 메모리'],
    '异常': ['Errors', 'エラー', '오류'],
    '演示': ['Demo', 'デモ', '데모'],
    '查看日志': ['View Logs', 'ログを見る', '로그 보기'],
    '加载和触感': ['Loading & Haptics', '読込と触覚', '로딩 및 햅틱'],
    '本机版本': ['Local Snapshots', 'ローカル版', '로컬 버전'],
    '保存当前版本': ['Save Snapshot', '現在の版を保存', '현재 버전 저장'],
    '现在': ['Current', '現在', '현재'],
    '刚刚': ['Just now', 'たった今', '방금'],
    '开放发布': ['Open Release', 'オープン公開', '오픈 배포'],
    '第一方 SDK': ['First-Party SDK', '公式 SDK', '공식 SDK'],
    '账号': ['Account', 'アカウント', '계정'],
    '测试账号': ['Test Account', 'テストアカウント', '테스트 계정'],
    '平台版本': ['Platform Build', 'プラットフォーム版', '플랫폼 버전'],
    '安装包': ['Package', 'パッケージ', '패키지'],
    '还没打包': ['Not built yet', '未パッケージ', '아직 빌드 안 됨'],
    '必须改': ['Required', '必須', '필수'],
    '建议': ['Tip', '推奨', '권장'],
    '刷新登录和作品状态': ['Refresh Sign-in & Release Status', 'ログインと作品状態を更新', '로그인 및 작품 상태 새로고침'],
    '云端进度与真机预览': ['Cloud Status & Device Preview', 'クラウド進捗と実機プレビュー', '클라우드 진행 및 실기기 미리보기'],
    '生成抖音 App 真机预览码': ['Generate Douyin QR Preview', 'Douyin実機プレビューQRを作成', '더우인 실기기 미리보기 QR 생성'],
    '重新生成预览码': ['Regenerate QR', 'QRを再生成', 'QR 다시 생성'],
    '打开作品页 ↗': ['Open Work Page ↗', '作品ページを開く ↗', '작품 페이지 열기 ↗'],
    '当前任务': ['Current Task', '現在のタスク', '현재 작업'],
    '已投稿': ['Submitted', '投稿済み', '투고 완료'],
    '查看 ↗': ['View ↗', '開く ↗', '보기 ↗'],
    '绑定续传': ['Bind & Resume', '紐付けて続行', '연결 후 이어서 업로드'],
    '发布端型': ['Target Platform', '配信ターゲット', '배포 대상'],
    '移动端（竖屏）': ['Mobile (Portrait)', 'モバイル（縦画面）', '모바일 (세로)'],
    'PC 端（横屏）': ['PC (Landscape)', 'PC（横画面）', 'PC (가로)'],
    '移动 + PC 双端': ['Mobile + PC', 'モバイル + PC 両対応', '모바일 + PC 겸용'],
    '上传 PC 版到抖音小站': ['Upload PC Build to Douyin', 'DouyinへPC版をアップロード', '더우인에 PC 빌드 업로드'],
    '上传双端包到抖音小站': ['Upload Mobile+PC to Douyin', 'Douyinへ両対応版をアップロード', '더우인에 모바일+PC 빌드 업로드'],
    '首屏样式复检': ['Re-run Style Check', '初回画面スタイル再検査', '첫 화면 스타일 재검사'],
    '竖屏封面': ['Portrait Cover', '縦カバー', '세로 커버'],
    'PC 横版封面': ['PC Landscape Cover', 'PC横カバー', 'PC 가로 커버'],
    '刷新云端状态': ['Refresh Cloud Status', 'クラウド状態を更新', '클라우드 상태 새로고침'],
    '选择线上作品': ['Choose a project', '公開作品を選択', '온라인 작품 선택'],
    '作品网址或编号': ['Project URL or ID', '作品の URL または ID', '작품 URL 또는 ID'],
    '正在读取作品…': ['Loading projects…', '作品を読み込み中…', '작품을 불러오는 중…'],
    '请先登录。': ['Sign in first.', '先にログインしてください。', '먼저 로그인하세요.'],
    '暂时无法读取作品列表。': ['Could not load the project list.', '作品リストを取得できません。', '작품 목록을 불러올 수 없습니다.'],
    '没有可选作品，可直接输入编号。': ['No projects listed. You can enter an ID.', '候補がありません。ID を直接入力できます。', '목록에 작품이 없습니다. ID를 직접 입력하세요.'],
    '上一页': ['Previous', '前へ', '이전'],
    '下一页': ['Next', '次へ', '다음'],
    '仅查看数据，不会更改发布目标。': ['This choice only changes which statistics you see.', '統計の表示だけが変わります。公開先には影響しません。', '조회할 데이터만 바뀌고 배포 대상은 유지됩니다.'],
    '查询': ['Look up', '検索', '조회'],
    '列表显示开放作品，第一方游戏可直接输入编号。': ['This list shows open submissions. For first-party games, enter the ID.', '公開投稿作品の一覧です。公式作品は ID で検索できます。', '공개 출품작 목록입니다. 자사 게임은 ID를 입력하세요.'],
    '返回当前项目': ['Use current project', '現在のプロジェクトに戻る', '현재 프로젝트로 돌아가기'],
    '导入每日明细': ['Import daily data', '日別データを取り込む', '일별 데이터 가져오기'],
    '选择报表': ['Choose report', 'レポートを選択', '보고서 선택'],
    '日期,曝光量,浏览量,点赞,评论,分享': ['Date,Impressions,Views,Likes,Comments,Shares', 'Date,Impressions,Views,Likes,Comments,Shares', 'Date,Impressions,Views,Likes,Comments,Shares'],
    '粘贴表格': ['Paste table', '表を貼り付け', '표 붙여넣기'],
    '请使用不超过 512 KB 的 CSV 或 TSV 报表。': ['Use a CSV or TSV up to 512 KB.', '512 KB 以下の CSV または TSV を選択してください。', '512 KB 이하의 CSV 또는 TSV를 선택하세요.'],
    '无法读取文件。': ['Could not read the file.', 'ファイルを読み取れません。', '파일을 읽을 수 없습니다.'],
    '请选择文件或粘贴表格。': ['Select a file or paste a table.', 'ファイルを選ぶか表を貼り付けてください。', '파일을 선택하거나 표를 붙여넣으세요.'],
    '选择单款作品的 UTF-8 CSV、TSV 或粘贴表格。每日一行，日期格式为 YYYY-MM-DD。': ['Choose a UTF-8 CSV or TSV for one project, or paste a table. Use one row per day with dates in YYYY-MM-DD format.', '1 作品の UTF-8 CSV、TSV または表を使用します。日付は YYYY-MM-DD で 1 日 1 行です。', '작품 하나의 UTF-8 CSV, TSV를 선택하거나 표를 붙여넣으세요. YYYY-MM-DD 형식으로 하루 한 행씩 입력하세요.'],
    '支持曝光、浏览、播放、游玩、访客、玩家、点击、点赞、评论、收藏、分享和涨粉。': ['Supported columns include impressions, views, video plays, game starts, visitors, players, clicks, likes, comments, favorites, shares and new followers.', '表示、閲覧、再生、プレイ、訪問者、プレイヤー、クリック、いいね、コメント、保存、共有、新規フォロワーに対応。', '노출, 조회, 재생, 게임 시작, 방문자, 플레이어, 클릭, 좋아요, 댓글, 저장, 공유, 새 팔로워를 지원합니다.'],
    '只在本次任务的本机插件内存中保留日期和指标，重启后清除。导入将替换之前的报表。': ['Only dates and metrics are held in local plugin memory for this task. Restarting clears them. Importing replaces the previous report.', '日付と指標のみをこのタスクのローカルメモリに保持し、再起動で消去します。取り込むと前のレポートを置き換えます。', '이 작업의 로컬 플러그인 메모리에 날짜와 지표만 저장하며 재시작하면 지워집니다. 가져오면 이전 보고서를 대체합니다.'],
    '导入': ['Import', '取り込む', '가져오기'],
    '平台': ['Platform', 'プラットフォーム', '플랫폼'],
    '最后一天': ['Last day', '最終日', '마지막 날'],
    '90 天': ['90 days', '90 日', '90일'],
    '替换报表': ['Replace report', 'レポートを置き換え', '보고서 교체'],
    '累计数据': ['All-time totals', '累計', '누적 데이터'],
    '本地报表': ['Local report', 'ローカルレポート', '로컬 보고서'],
    '时间': ['Time', '期間', '기간'],
    '清除报表': ['Clear report', 'レポートを消去', '보고서 지우기'],
    '让 Cindy 分析': ['Analyze with Cindy', 'Cindy に分析を依頼', 'Cindy로 분석'],
    '刷新数据': ['Refresh data', 'データを更新', '데이터 새로고침'],
    '这是示例数据，用来看页面长什么样，不是真实玩家。': ['Sample data for preview only.', 'サンプルデータを表示しています。', '미리보기용 예시 데이터입니다.'],
    '曝光量': ['Impressions', '表示回数', '노출 수'],
    '浏览量': ['Views', '閲覧回数', '조회 수'],
    '播放量': ['Video plays', '再生回数', '동영상 재생'],
    '游玩次数': ['Game starts', 'プレイ回数', '게임 시작 횟수'],
    '访问人数': ['Visitors', '訪問者数', '방문자 수'],
    '玩家人数': ['Players', 'プレイヤー数', '플레이어 수'],
    '点击量': ['Clicks', 'クリック数', '클릭 수'],
    '点赞': ['Likes', 'いいね', '좋아요'],
    '评论': ['Comments', 'コメント', '댓글'],
    '收藏': ['Favorites', 'お気に入り', '즐겨찾기'],
    '分享': ['Shares', 'シェア', '공유'],
    '新增粉丝': ['New followers', '新規フォロワー', '새 팔로워'],
    '累计浏览': ['Total views', '累計閲覧回数', '누적 조회'],
    '累计下载': ['Total downloads', '累計ダウンロード', '누적 다운로드'],
    '累计购买': ['Total purchases', '累計購入回数', '누적 구매'],
    '日均访问人数': ['Avg. daily visitors', '1 日平均訪問者数', '일평균 방문자 수'],
    '日均玩家人数': ['Avg. daily players', '1 日平均プレイヤー数', '일평균 플레이어 수'],
    '天有记录': ['days with data', '日分の記録', '일간 기록'],
    'itch.io 提供累计数据，浏览量和下载量不代表实际游玩人数。': ['itch.io reports lifetime totals. Views and downloads do not measure unique players.', 'itch.io の累計値です。閲覧数とダウンロード数はプレイヤー数とは異なります。', 'itch.io 누적 통계입니다. 조회 및 다운로드 수와 실제 플레이어 수는 다릅니다.'],
    '累计收入': ['Total earnings', '累計収益', '누적 수익'],
    '币种': ['Currency', '通貨', '통화'],
    '收入': ['Earnings', '収益', '수익'],
    '暂无收入数据。': ['No earnings data available.', '収益データはありません。', '수익 데이터가 없습니다.'],
    '按报表最后一天向前统计。合计与日均只使用有记录的日期。': ['The range ends on the last date in the report. Totals and averages use only days with data.', '最終日までの期間です。合計と日平均は記録のある日のみで計算します。', '보고서 마지막 날 기준으로 기록이 있는 날만 합계와 일평균에 포함합니다.'],
    '趋势': ['Trend', '推移', '추이'],
    '指标': ['Metric', '指標', '지표'],
    '每日明细': ['Daily breakdown', '日別の詳細', '일별 세부 정보'],
    '日期': ['Date', '日付', '날짜'],
    '分享带来的玩家': ['Players from shares', 'シェア経由のプレイヤー', '공유 유입 플레이어'],
    '分享人数': ['People who shared', 'シェアした人数', '공유한 사람'],
    '邀请次数': ['Invites sent', '招待数', '초대 횟수'],
    '系统分享': ['System shares', 'システム共有', '시스템 공유'],
    '复制链接': ['Links copied', 'リンクのコピー', '링크 복사'],
    '打开分享链接': ['Opened a shared link', '共有リンクを開いた人数', '공유 링크 열기'],
    '游玩至少 8 秒': ['Played 8s or more', '8 秒以上プレイ', '8초 이상 플레이'],
    '游玩至少 2 分钟': ['Played 2 min or more', '2 分以上プレイ', '2분 이상 플레이'],
    '搜索与互动': ['Search and engagement', '検索と反応', '검색 및 상호작용'],
    '搜索点击': ['Search clicks', '検索からのクリック', '검색 클릭'],
    '搜索人数': ['Searchers', '検索した人数', '검색 사용자 수'],
    '打开评论': ['Comments opened', 'コメントを開いた回数', '댓글 열기'],
    '点击点赞': ['Like clicks', 'いいねのクリック', '좋아요 클릭'],
    '取消点赞': ['Likes removed', 'いいねの取り消し', '좋아요 취소'],
    '打开分享': ['Share menu opens', '共有メニューの表示', '공유 메뉴 열기'],
    '手机网页': ['Mobile web', 'モバイル Web', '모바일 웹'],
    '电脑网页': ['Desktop web', 'デスクトップ Web', 'PC 웹'],
    '手机应用': ['Mobile app', 'モバイルアプリ', '모바일 앱'],
    '前 3 个': ['First 3', '上位 3 件', '상위 3개'],
    '第 4–10 个': ['4–10', '4～10 件目', '4–10번째'],
    '第 11 个起': ['11 and later', '11 件目以降', '11번째 이후'],
    '各端表现': ['By client', 'クライアント別', '클라이언트별 성과'],
    '客户端': ['Client', 'クライアント', '클라이언트'],
    '看到后开始玩': ['Play rate', 'プレイ開始率', '플레이 전환율'],
    '时长中位数': ['Median play time', 'プレイ時間の中央値', '플레이 시간 중앙값'],
    '展示位置': ['Feed position', '表示位置', '노출 위치'],
    '位置': ['Position', '位置', '위치'],
    '请输入 itch.io 作品网址或从账号中选择作品。': ['Enter an itch.io project URL or choose a project from your account.', 'itch.io 作品の URL を入力するか、アカウントから選択してください。', 'itch.io 작품 URL을 입력하거나 계정에서 선택하세요.'],
    '当前账号未开通 B 站 Toy 查询权限。': ['This account lacks Bilibili Toy statistics access.', 'このアカウントに Bilibili Toy の統計閲覧権限はありません。', '현재 계정에 Bilibili Toy 조회 권한이 없습니다.'],
    '登录已失效，请重新登录后查询。': ['Session expired. Sign in again.', 'ログインが期限切れです。再度ログインしてください。', '로그인이 만료되었습니다. 다시 로그인하세요.'],
    '当前账号找不到此作品或没有查看权限，请核对作品编号和账号。': ['Project not found or access denied. Check the project ID and account.', '作品が見つからないか、閲覧権限がありません。ID とアカウントを確認してください。', '작품이 없거나 열람 권한이 없습니다. 작품 ID와 계정을 확인하세요.'],
    '当前账号无权查看游玩指标。': ['This account cannot view play metrics.', 'このアカウントはプレイ指標を閲覧できません。', '이 계정은 플레이 지표를 조회할 수 없습니다.'],
    '当前登录没有读取评论的权限。': ['This account cannot read comments.', 'コメントの閲覧権限がありません。', '댓글 조회 권한이 없습니다.'],
    '没有取到数据，请稍后再试。': ['Could not load data. Try again later.', 'データを取得できません。時間をおいて再試行してください。', '데이터를 불러오지 못했습니다. 나중에 다시 시도하세요.'],
    '无法读取作品列表，请直接输入编号。': ['Could not load projects. Enter an ID.', '作品を読み込めません。ID を入力してください。', '목록을 불러올 수 없습니다. ID를 입력하세요.'],
    '当前没有可用的玩家统计接口，可在数据页导入单款作品的每日 CSV 或 TSV。': ['No player statistics API is available. Import daily CSV or TSV data for one project.', 'プレイヤー統計 API は利用できません。1 作品の日別 CSV または TSV を取り込んでください。', '플레이어 통계 API가 없습니다. 작품 하나의 일별 CSV 또는 TSV를 가져오세요.'],
    '请使用有效的作品编号。': ['Enter a valid project ID.', '正しい作品 ID を入力してください。', '올바른 작품 ID를 입력하세요.'],
    '返回的作品编号与查询不符，请重新选择作品。': ['The project ID did not match. Select the project again.', '作品 ID が一致しません。もう一度選択してください。', '작품 ID가 다릅니다. 다시 선택하세요.'],
    '平台返回的数据格式和预期不同，暂时无法显示。': ['The service returned an unsupported data format.', 'データ形式が異なるため表示できません。', '데이터 형식이 달라 표시할 수 없습니다.'],
    '暂时没有数据。': ['No data yet.', 'まだデータがありません。', '아직 데이터가 없습니다.'],
    '可从创作后台整理日报，导入后在这里查看趋势和明细。': ['Import a daily report from your creator dashboard to see trends and details.', '管理画面の日別データを取り込むと推移や詳細を確認できます。', '창작자 센터의 일별 자료를 가져오면 추이와 세부 정보를 볼 수 있습니다.'],
    '查看发布进度': ['View publishing status', '公開状況を見る', '배포 진행 상황 보기'],
    '当前项目还没有关联线上作品': ['No online project linked', 'オンライン作品が未連携です', '연결된 온라인 작품 없음'],
    '已有作品可以直接选择，无需重新发布。': ['Choose an existing project without republishing.', '既存の作品を再公開せずに選択できます。', '재배포 없이 기존 작품을 선택할 수 있습니다.'],
    '正在读取数据…': ['Loading statistics…', '統計を読み込み中…', '통계를 불러오는 중…'],
    '没有取到数据': ['Could not load statistics', '統計を取得できません', '데이터를 가져오지 못했습니다'],
    '请在游戏发行台插件设置中配置 itch.io API 密钥。上传授权不能代替统计授权。': ['Add an itch.io API key in Game Publishing Studio settings. Upload access does not include statistics.', 'ゲーム配信スタジオの設定で itch.io API キーを登録してください。アップロード権限と統計権限は別です。', '게임 퍼블리싱 스튜디오 설정에서 itch.io API 키를 등록하세요. 업로드와 통계 권한은 별개입니다.'],
    '无法读取 itch.io 数据，请检查网络并稍后重试。': ['Could not load itch.io data. Check your network and try again.', 'itch.io データを取得できません。接続を確認してください。', 'itch.io 데이터를 읽을 수 없습니다. 연결을 확인하세요.'],
    'itch.io 请求过于频繁，请稍后刷新。': ['Too many itch.io requests. Refresh later.', 'itch.io へのリクエストが多すぎます。後でもう一度更新してください。', 'itch.io 요청이 많습니다. 잠시 후 새로고침하세요.'],
    '当前 itch.io 账号找不到此作品，请选择有管理权限的项目。': ['Choose a project you manage on this itch.io account.', '現在の itch.io アカウントで管理できる作品を選択してください。', '현재 itch.io 계정에서 관리하는 작품을 선택하세요.'],
    '看示例数据': ['View Sample Data', 'サンプルを見る', '샘플 데이터 보기'],
    '退出示例': ['Exit Sample', 'サンプル終了', '샘플 종료'],
    '开始检查': ['Run Check', '検査を開始', '검사 시작'],
    '重新检查': ['Re-run Check', '再検査', '다시 검사'],
    '在四种屏幕上跑一遍': ['Test Across 4 Screen Sizes', '4種類の画面サイズで検証', '4가지 화면 크기에서 테스트'],
    '各平台规则': ['Platform Rules', '各プラットフォーム規則', '플랫폼별 규칙'],
    '快速自检': ['Quick Check', 'クイック診断', '빠른 자가진단'],
    '完整自检': ['Full Check', 'フル診断', '전체 자가진단'],
    '看表格': ['View Table', '表を見る', '표 보기'],
    '展示': ['Impressions', '表示回数', '노출'],
    '玩家': ['Players', 'プレイヤー', '플레이어'],
    '开始玩': ['Plays', 'プレイ開始', '플레이 시작'],
    '网页和样式': ['HTML & CSS', 'HTML・CSS', 'HTML/CSS'],
    '脚本': ['Scripts', 'スクリプト', '스크립트'],
    '图片': ['Images', '画像', '이미지'],
    '音频': ['Audio', '音声', '오디오'],
    '其他': ['Other', 'その他', '기타'],
    '一个游戏，五个平台': ['One Game, Five Platforms', '1つのゲームを5つのプラットフォームへ', '하나의 게임, 다섯 플랫폼'],
    '先玩示例游戏': ['Try Sample Game', 'サンプルゲームを試遊', '샘플 게임 먼저 해보기'],
    '最近的游戏': ['Recent Games', '最近のゲーム', '최근 게임'],
    '示例游戏': ['Sample Game', 'サンプルゲーム', '샘플 게임'],
    '选择文件夹': ['Choose Folder', 'フォルダを選択', '폴더 선택'],
    '还没有别的游戏。': ['No other games yet.', '他のゲームはまだありません。', '아직 다른 게임이 없습니다.'],
    '选择要发布的平台': ['Choose a Platform to Publish', '公開するプラットフォームを選択', '배포할 플랫폼 선택'],
    '登录账号': ['Sign In', 'ログイン', '로그인'],
    '安装工具': ['Install CLI', 'CLIを導入', 'CLI 설치'],
    '已完成': ['Done', '完了', '완료'],
    '重试': ['Retry', '再試行', '다시 시도'],
    '关闭': ['Close', '閉じる', '닫기'],
    '取消': ['Cancel', 'キャンセル', '취소'],
    '退出登录': ['Sign Out', 'ログアウト', '로그아웃'],
    '打开抖音小站门户 ↗': ['Open Douyin Portal ↗', 'Douyinポータルを開く ↗', '더우인 포털 열기 ↗'],
    '申请抖音小站资格 ↗': ['Apply for Douyin Access ↗', 'Douyin権限を申請 ↗', '더우인 권한 신청 ↗'],
    '任务编号': ['Task ID', 'タスクID', '작업 ID'],
    '作品编号': ['Work ID', '作品ID', '작품 ID'],
    '处理进度': ['Build Stage', '処理状況', '처리 상태'],
    '投稿状态': ['Publish Status', '投稿状況', '투고 상태'],
    '当前版本': ['Current Version', '現在のバージョン', '현재 버전'],
    '处理成功': ['Processed', '処理完了', '처리 완료'],
    '未投稿': ['Not Submitted', '未投稿', '미투고'],
    '首次上传后生成': ['Generated after first upload', '初回アップロード後に生成', '첫 업로드 후 생성'],
    '未登录（可导出压缩包）': ['Signed out (ZIP export available)', '未ログイン（ZIP書き出し可）', '미로그인 (ZIP 내보내기 가능)'],
    '未安装工具（可导出压缩包）': ['CLI not installed (ZIP export available)', 'CLI未導入（ZIP書き出し可）', 'CLI 미설치 (ZIP 내보내기 가능)'],
    '已登录（未开通资格）': ['Signed in (access pending)', 'ログイン済み（権限未付与）', '로그인됨 (권한 미승인)'],
    'B 站云端作品与审核回执': ['Bilibili Cloud Works & Review Status', 'Bilibili クラウド作品・審査状況', 'Bilibili 클라우드 작품 및 심사 현황'],
    '审核结果': ['Review Result', '審査結果', '심사 결과'],
    '绑定视频': ['Linked Videos', '連携動画', '연결된 영상'],
    '当前作品': ['Current Work', '現在の作品', '현재 작품'],
    '刷新中…': ['Refreshing…', '更新中…', '새로고침 중…'],
    '静态检查无阻断': ['No static blockers', '静的検査のブロッカーなし', '정적 검사 차단 항목 없음'],
    '发现的问题': ['Findings', '検出された項目', '발견된 항목'],
    '通过': ['Passed', '合格', '통과'],
    '有问题': ['Issues Found', '問題あり', '문제 발견'],
    '没测到': ['Not Tested', '未検証', '미측정'],
    'TapTap 官方实测': ['TapTap Official Verification', 'TapTap 公式実機チェック', 'TapTap 공식 실기 검증'],
    '最多保存 40 个原版快照。恢复前会先备份当前文件，平台线上版本不会回退。': [
      'Saves up to 40 local snapshots. Current files are backed up before restoring; live releases are unaffected.',
      'ローカルスナップショットを最大40件保存します。復元前に現在のファイルを自動バックアップし、公開版は巻き戻りません。',
      '로컬 스냅샷을 최대 40개 저장합니다. 복원 전 현재 파일을 자동 백업하며 라이브 버전은 되돌아가지 않습니다.',
    ],
    '还没有保存过版本。': ['No snapshots saved yet.', '保存されたスナップショットはまだありません。', '저장된 스냅샷이 아직 없습니다.'],
    '发布到 TapTap Play 并登录后，这里会列出每个线上版本。': [
      'Sign in and publish to TapTap Play to see online versions here.',
      'TapTap Play にログインして公開すると、ここにオンライン版が一覧表示されます。',
      'TapTap Play에 로그인해 배포하면 이곳에 온라인 버전 목록이 표시됩니다.',
    ],
    '抖音小站暂不提供接口化玩家数据': ['Douyin does not expose analytics APIs yet', 'Douyin はプレイヤー統計 API に未対応です', '더우인은 플레이어 통계 API를 지원하지 않습니다'],
    '查看云端进度与真机码': ['View Cloud Status & QR', 'クラウド進捗とQRを見る', '클라우드 상태 및 QR 보기'],
    '上传或导出': ['Upload / Export', 'アップロード/書出', '업로드 / 내보내기'],
    '会检查白屏、报错、画面超出、缺少文件、联网、包体大小和平台规则。': [
      'Checks blank screen, runtime errors, overflow, missing files, network calls, package size, and platform rules.',
      '白画面、エラー、はみ出し、ファイル欠損、外部通信、容量、プラットフォーム規則を検査します。',
      '백지 화면, 런타임 오류, 화면 넘침, 누락 파일, 네트워크 호출, 용량 및 플랫폼 규칙을 점검합니다.',
    ],
    '申请资格': ['Apply for Access', '権限を申請', '권한 신청'],
    'ZIP 已导出到电脑': ['ZIP exported to computer', 'ZIPをPCに書き出しました', 'ZIP을 PC로 내보냈습니다'],
    '官方工具安装完成': ['Official CLI installed', '公式CLIをインストールしました', '공식 CLI 설치 완료'],
    '官方工具升级完成': ['Official CLI upgraded', '公式CLIをアップグレードしました', '공식 CLI 업그레이드 완료'],
    '首屏截图采集异常，可点「首屏样式复检」续跑审核（无需重传）。': [
      'First-screen capture failed. Click Re-run Style Check to resume without re-uploading.',
      '初回画面のキャプチャに失敗しました。再アップロード不要で「初回画面スタイル再検査」から続行できます。',
      '첫 화면 캡처에 실패했습니다. 재업로드 없이 「첫 화면 스타일 재검사」로 이어서 진행할 수 있습니다.',
    ],
    '首屏样式审核仍在等待中，可点「首屏样式复检」续跑。': [
      'First-screen style review is still pending. Click Re-run Style Check to resume.',
      '初回画面スタイル審査は待機中です。「初回画面スタイル再検査」で続行できます。',
      '첫 화면 스타일 심사가 대기 중입니다. 「첫 화면 스타일 재검사」로 이어서 확인하세요.',
    ],
    '还没有登录抖音小站工具。': ['Douyin CLI is not signed in yet.', 'Douyin CLI にまだログインしていません。', '더우인 CLI에 아직 로그인하지 않았습니다.'],
    '打开所在文件夹': ['Reveal in Folder', 'フォルダを開く', '폴더 열기'],
    '发布到小红书': ['Publish to Xiaohongshu', '小紅書へ公開', '샤오홍슈에 배포'],
  };

  const PATTERNS = [
    [/^已将共享语言脚本及许可放入 (.+)，无需访问游戏目录外的文件。$/, ([,d],i) => [
      'Bundled the language script and license in '+d+'.',
      '言語スクリプトとライセンスを '+d+' に同梱しました。',
      '언어 스크립트 및 라이선스를 '+d+'에 포함했습니다.'
    ][i]],
    [/^(.+) 已在 itch\.io 副本中切换到独立启动，嵌入网页时无需等待 TapTap 消息。$/, ([,file],i) => [
      file+' now starts independently in the itch.io build.',
      file+' は itch.io 用コピーで単独起動します。',
      'itch.io 사본에서 '+file+' 파일이 독립 실행됩니다.'
    ][i]],
    [/^有 (\d+) 个问题要先解决$/, ([, n], i) => [
      `${n} issue${n === '1' ? '' : 's'} to fix first`,
      `先に解決すべき問題が ${n} 件あります`,
      `먼저 해결해야 할 문제 ${n}건`,
    ][i]],
    [/^(\d+) 项待修$/, ([, n], i) => [
      `${n} to fix`,
      `${n} 件要修正`,
      `${n}건 수정 필요`,
    ][i]],
    [/^(\d+) 项需修复$/, ([, n], i) => [
      `Fix ${n} issue${n === '1' ? '' : 's'}`,
      `${n} 件の修正が必要`,
      `${n}건 수정 필요`,
    ][i]],
    [/^(\d+) 个文件$/, ([, n], i) => [
      `${n} file${n === '1' ? '' : 's'}`,
      `${n} ファイル`,
      `파일 ${n}개`,
    ][i]],
    [/^原版 (.+)$/, ([, s], i) => [
      `Original ${s}`,
      `オリジナル ${s}`,
      `원본 ${s}`,
    ][i]],
    [/^压缩后 (.+)$/, ([, s], i) => [
      `Zipped ${s}`,
      `圧縮後 ${s}`,
      `압축 후 ${s}`,
    ][i]],
    [/^玩家数据，(.+)$/, ([, p], i) => {
      const tp = translateString(p, SUPPORTED[i + 1]);
      return [`Player Data · ${tp}`, `プレイヤーデータ・${tp}`, `플레이어 데이터 · ${tp}`][i];
    }],
    [/^发布到 (.+) 后，这里会显示玩家数据$/, ([, p], i) => {
      const tp = translateString(p, SUPPORTED[i + 1]);
      return [
        `Publish to ${tp} to see player data here.`,
        `${tp} に公開すると、ここにプレイヤーデータが表示されます。`,
        `${tp}에 배포하면 이곳에 플레이어 데이터가 표시됩니다.`,
      ][i];
    }],
    [/^发布到\s*(.+)$/, ([, p], i) => {
      const tp = translateString(p, SUPPORTED[i + 1]);
      return [`Publish to ${tp}`, `${tp}へ公開`, `${tp}에 배포`][i];
    }],
    [/^让 Cindy 适配\s*(.+)$/, ([, p], i) => {
      const tp = translateString(p, SUPPORTED[i + 1]);
      return [`Adapt for ${tp} with Cindy`, `Cindy で ${tp} に最適化`, `Cindy로 ${tp} 적응하기`][i];
    }],
    [/^绑定草稿\s+(.+)$/, ([, id], i) => [
      `Bind Draft ${id}`,
      `下書き ${id} を紐付け`,
      `초안 ${id} 연결`,
    ][i]],
    [/^安装(.+)官方工具$/, ([, p], i) => {
      const tp = translateString(p, SUPPORTED[i + 1]);
      return [`Install ${tp} CLI`, `${tp} 公式CLIを導入`, `${tp} 공식 CLI 설치`][i];
    }],
    [/^正在(.+)$/, ([, act], i) => {
      const ta = translateString(act, SUPPORTED[i + 1]);
      return [`${ta}…`, `${ta}中…`, `${ta} 중…`][i];
    }],
    [/^已自动合并 (\d+) 个文件的新改动。$/, ([, n], i) => [
      `Auto-merged upstream changes in ${n} file${n === '1' ? '' : 's'}.`,
      `${n} 件のファイルの更新を自動マージしました。`,
      `${n}개 파일의 변경 사항을 자동 병합했습니다.`,
    ][i]],
    [/^(TapTap Play|B 站|小红书|抖音小站|抖音|itch\.io)版$/, ([, p], i) => {
      const tp = translateString(p, SUPPORTED[i + 1]);
      return [`${tp} Build`, `${tp}版`, `${tp} 빌드`][i];
    }],
  ];

  let pref = 'auto';
  try {
    const query = new URLSearchParams(location.search).get('lang');
    const saved = localStorage.getItem('gp-locale');
    if (query && normalizeLocale(query)) pref = normalizeLocale(query);
    else if (saved === 'auto' || SUPPORTED.includes(saved)) pref = saved;
  } catch {}
  let hostLocale = 'zh-CN';

  function getLocale() {
    if (pref !== 'auto' && SUPPORTED.includes(pref)) return pref;
    return SUPPORTED.includes(hostLocale) ? hostLocale : 'zh-CN';
  }

  function translateString(text, locale = getLocale()) {
    if (!text || locale === 'zh-CN') return text;
    const idx = SUPPORTED.indexOf(locale) - 1;
    if (idx < 0) return text;
    const trimmed = String(text).trim();
    if (!trimmed) return text;
    const direct = EXACT[trimmed];
    if (direct) return text.replace(trimmed, direct[idx]);
    for (const [re, fn] of PATTERNS) {
      const m = re.exec(trimmed);
      if (m) return text.replace(trimmed, fn(m, idx));
    }
    return text;
  }

  const origText = new WeakMap();
  const lastText = new WeakMap();
  const origAttrs = new WeakMap();
  const lastAttrs = new WeakMap();
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'CODE', 'PRE', 'IFRAME', 'TEXTAREA']);

  function translateDom(root = document?.body) {
    const locale = getLocale();
    if (typeof document !== 'undefined' && document?.documentElement) {
      document.documentElement.lang = locale;
      document.title = translateString('游戏发行台', locale);
    }
    if (!root || typeof document === 'undefined' || !document?.createTreeWalker) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent || SKIP_TAGS.has(parent.tagName) || parent.closest('[data-no-i18n]')) continue;
      const cur = node.nodeValue;
      if (!cur || !cur.trim()) continue;
      let src = origText.get(node);
      const prevOut = lastText.get(node);
      if (src === undefined || (cur !== prevOut && cur !== src)) {
        src = cur;
        origText.set(node, src);
      }
      const next = translateString(src, locale);
      lastText.set(node, next);
      if (next !== cur) node.nodeValue = next;
    }
    for (const el of root.querySelectorAll('[title],[aria-label],[placeholder]')) {
      if (el.closest('[data-no-i18n]')) continue;
      let map = origAttrs.get(el);
      if (!map) { map = {}; origAttrs.set(el, map); }
      let prev = lastAttrs.get(el);
      if (!prev) { prev = {}; lastAttrs.set(el, prev); }
      for (const attr of ['title', 'aria-label', 'placeholder']) {
        if (!el.hasAttribute(attr)) continue;
        const cur = el.getAttribute(attr);
        if (!cur) continue;
        if (map[attr] === undefined || (cur !== prev[attr] && cur !== map[attr])) {
          map[attr] = cur;
        }
        const next = translateString(map[attr], locale);
        prev[attr] = next;
        if (next !== cur) el.setAttribute(attr, next);
      }
    }
  }

  let scheduled = false;
  function scheduleTranslate() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      if (getLocale() !== 'zh-CN') translateDom(document.body);
    });
  }

  if (typeof MutationObserver === 'function') {
    const startObserver = () => {
      if (!document.body) return;
      const obs = new MutationObserver(() => {
        if (getLocale() !== 'zh-CN') scheduleTranslate();
      });
      obs.observe(document.body, { childList: true, subtree: true, characterData: true });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startObserver, { once: true });
    else startObserver();
  }

  window.GP_I18N = {
    SUPPORTED,
    normalizeLocale,
    getLocale,
    getPref: () => pref,
    setHostLocale(loc) {
      const next = normalizeLocale(loc);
      if (!next || next === hostLocale) return false;
      hostLocale = next;
      translateDom(document.body);
      return true;
    },
    setPref(next) {
      const val = next === 'auto' ? 'auto' : normalizeLocale(next);
      if (!val) return;
      pref = val;
      try { localStorage.setItem('gp-locale', pref); } catch {}
      translateDom(document.body);
    },
    t: translateString,
    translateDom,
  };
})();
