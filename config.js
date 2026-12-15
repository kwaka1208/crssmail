// アプリ全体の定義
// データの保存先は次のどちらか
//   標準：マイドライブ/<folderName>/<spreadsheetName>
//   Script Properties の DATA_ROOT_FOLDER_ID にフォルダIDがあるとき：<そのフォルダ>/<メールアドレス>/<spreadsheetName>
// アプリ名は Script Properties の APP_NAME で、バージョンは APP_VERSION で変えられる（なければ name / version を使う）
const APP = {
  name: 'crssmail',                           // アプリ名の既定値（APP_NAME がないときに使う）
  version: '2.1',                             // バージョン（x.x か x.xx。画面では先頭に v を付ける）。リリースするたびに上げる
  folderName: 'crssworks',                    // 標準の保存先としてマイドライブ直下に作るフォルダ（旧版と同じ場所を使うので変えない）
  spreadsheetName: '一斉メール送信',          // 保存先のスプレッドシートの名前
  storeKeyPrefix: 'STORE_mail_',              // 保存先のIDを記録する UserProperties のキーの接頭辞（旧版のデータを引き継ぐので変えない）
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

// パスワード通知メールを使えるか（展開先ごとに targets.mk で指定し、make が features.js に書き出す）
// make を通さずに push して features.js がないときは使えないものとする
function isPasswordMailEnabled_() {
  return typeof FEATURES !== 'undefined' && FEATURES.passwordMail === true;
}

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
  // パスワード通知メールを使えるときは列が増えるので、参照するときは fixedColumns_() を使う
  // 添付は Drive の URL を改行区切りで1セルに入れる
  fixedColumns: ['送信', '宛先', 'CC', 'BCC', '添付', '送信日時'],
  legacyAttachmentColumns: ['添付1', '添付2', '添付3'], // 旧形式。読み込み時に「添付」へまとめる
  maxRows: 2000,                       // 1セットの送信先の上限
  maxAttachmentBytes: 25 * 1024 * 1024, // 1通あたりの添付合計の上限（Gmailの上限）
};

// 送信先リストの固定列。パスワード通知メールを使えるときは「添付」の右に「パスワード」を、
// 「送信日時」の右に「通知日時」を入れる
function fixedColumns_() {
  const columns = SET_LAYOUT.fixedColumns.slice();
  if (!isPasswordMailEnabled_()) return columns;
  columns.splice(columns.indexOf('添付') + 1, 0, PASSWORD_MAIL.column);
  columns.splice(columns.indexOf('送信日時') + 1, 0, PASSWORD_MAIL.sentColumn);
  return columns;
}

// パスワード通知メールの定義
// 「パスワード」列に値がある行には、本体のメールを全件送り終えてから、パスワードを知らせるメールを同じ宛先に送る
// 送信日時とパスワードがあり、通知日時が空の行が通知待ち（画面を閉じるなどで送れなかったら、あとから送れる）
// 件名・本文のテンプレートは保存先のシステム用シートに置く（A列にラベル、B列に値）
const PASSWORD_MAIL = {
  column: 'パスワード',
  sentColumn: '通知日時',
  sheetName: '_パスワード通知',
  fields: [
    { key: 'subject', label: '件名', row: 1 },
    { key: 'body',    label: '本文', row: 2 },
  ],
  inserts: ['パスワード', '件名'], // テンプレートで使える差し込み（{件名} は本体のメールの件名）
  required: 'パスワード',          // 本文に必ず入れる差し込み
  template: {
    subject: '【パスワードのお知らせ】{件名}',
    body: '先ほどお送りしたメール「{件名}」の添付ファイルのパスワードをお知らせします。\n\nパスワード：{パスワード}\n',
  },
};

// 送信の設定
const SEND = {
  batchSize: 10,                // 1回の呼び出しで送る件数の上限
  batchTimeLimit: 60 * 1000,    // 1回の呼び出しで送信を始めてよい時間（超えた分は次の呼び出しに回す）
  passwordMailDelay: 5 * 1000,  // 本体を送り終えてから、パスワード通知を送り始めるまでの待ち時間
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

// 添付を許可するファイル形式（参照するときは allowedMimeTypes_() を使う）
const ALLOWED_MIME_TYPES = [
  MimeType.PDF,
  // MimeType.MICROSOFT_EXCEL,
  // MimeType.JPEG,
  // MimeType.PNG
];
const ALLOWED_TYPES_LABEL = 'PDF'; // メッセージに出す形式の名前（ALLOWED_MIME_TYPES を変えたら合わせる）

// パスワード通知メールを使えるときに添付を許可する zip の形式（アップロードした環境で2通りある）
const ZIP_MIME_TYPES = [MimeType.ZIP, 'application/x-zip-compressed'];

// 添付を許可するファイル形式
function allowedMimeTypes_() {
  return isPasswordMailEnabled_() ? ALLOWED_MIME_TYPES.concat(ZIP_MIME_TYPES) : ALLOWED_MIME_TYPES.slice();
}

// メッセージに出す、添付を許可するファイル形式の名前
function allowedTypesLabel_() {
  return isPasswordMailEnabled_() ? `${ALLOWED_TYPES_LABEL}・zip` : ALLOWED_TYPES_LABEL;
}
