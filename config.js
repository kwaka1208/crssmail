// アプリ全体の定義
// データの保存先は次のどちらか
//   標準：マイドライブ/<folderName>/<ツールのスプレッドシート>
//   Script Properties の DATA_ROOT_FOLDER_ID にフォルダIDがあるとき：<そのフォルダ>/<メールアドレス>/<ツールのスプレッドシート>
// アプリ名は Script Properties の APP_NAME で、バージョンは APP_VERSION で変えられる（なければ name / version を使う）
const APP = {
  name: 'crssworks',                          // アプリ名の既定値（APP_NAME がないときに使う）
  version: '1.0',                             // crssworks 全体のバージョン（x.x か x.xx。画面では先頭に v を付ける）。共通部分を変えてリリースするたびに上げる
  folderName: 'crssworks',                    // 標準の保存先としてマイドライブ直下に作るフォルダ
  rootFolderProperty: 'DATA_ROOT_FOLDER_ID',  // 保存先のルートフォルダを指定する Script Properties のキー
  appNameProperty: 'APP_NAME',                // 画面に出すアプリ名を指定する Script Properties のキー
  versionProperty: 'APP_VERSION',             // 画面に出すバージョンを指定する Script Properties のキー
};

// 画面に出すアプリ名（Script Properties の APP_NAME。なければ APP.name）
function getAppName_() {
  return (PropertiesService.getScriptProperties().getProperty(APP.appNameProperty) || '').trim() || APP.name;
}

// 画面に出すバージョン（Script Properties の APP_VERSION。なければ APP.version）
// 画面で先頭に v を付けるので、値の先頭の v は取り除く
function getAppVersion_() {
  return (PropertiesService.getScriptProperties().getProperty(APP.versionProperty) || '').trim().replace(/^v/i, '') || APP.version;
}

// ツールの定義（一覧の表示順）
//   id：URL の ?tool= と UserProperties のキーに使うので、変えないこと
//   version：ツールのバージョン（x.x か x.xx）。そのツールを変えてリリースするたびに上げる
//   template：画面の HTML ファイル名（拡張子なし）
const TOOLS = [
  {
    id: 'mail',
    name: '一斉メール送信',
    version: '1.1',
    description: '宛先ごとに会社名や氏名を差し込んで、Gmail から一斉にメールを送ります。',
    template: 'tool_mail',
    spreadsheetName: '一斉メール送信',
  },
];

// 1タブ＝1セットのレイアウト定義
const SET_LAYOUT = {
  // 送信元・件名・本文・共通CC/BCC（A列にラベル、B列に値。行は連続させる）
  // 共通CC・BCCは、すべてのメールに各行のCC・BCCと合わせて付ける
  fields: [
    { key: 'fromName',    label: '送信者名',       row: 1 },
    { key: 'fromAddress', label: '送信元アドレス', row: 2 },
    { key: 'subject',     label: '件名',           row: 3 },
    { key: 'body',        label: '本文',           row: 4 },
    { key: 'commonCc',    label: '共通CC',         row: 5 },
    { key: 'commonBcc',   label: '共通BCC',        row: 6 },
  ],
  headerRow: 8, // 送信先リストの見出し行
  legacyHeaderRow: 6, // 旧形式（共通CC・BCCがない）の見出し行。開いたときに headerRow へ移す
  // 送信先リストの固定列（この右側の列は差し込み項目として自由に追加できる）
  // 添付は Drive の URL を改行区切りで1セルに入れる
  fixedColumns: ['送信', '宛先', 'CC', 'BCC', '添付', '送信日時'],
  legacyAttachmentColumns: ['添付1', '添付2', '添付3'], // 旧形式。読み込み時に「添付」へまとめる
  maxRows: 2000,                       // 1セットの送信先の上限
  maxAttachmentBytes: 25 * 1024 * 1024, // 1通あたりの添付合計の上限（Gmailの上限）
};

// 送信の設定
const SEND = {
  batchSize: 10,                // 1回の呼び出しで送る件数の上限
  batchTimeLimit: 60 * 1000,    // 1回の呼び出しで送信を始めてよい時間（超えた分は次の呼び出しに回す）
  testSubjectPrefix: '[テスト] ',
  maxProblems: 100,             // 送信前チェックで返す問題の件数の上限
};

// 新しいセットの初期値
const SET_TEMPLATE = {
  fromName: '',
  fromAddress: '',
  commonCc: '',
  commonBcc: '',
  subject: '{会社名} {氏名} 様へのご案内',
  body: '{会社名}\n{氏名} 様\n\nいつもお世話になっております。\n{挨拶文}\n\n',
  insertColumns: ['会社名', '氏名', '挨拶文'],
};

// 添付を許可するファイル形式
const ALLOWED_MIME_TYPES = [
  MimeType.PDF,
  // MimeType.MICROSOFT_EXCEL,
  // MimeType.JPEG,
  // MimeType.PNG
];
