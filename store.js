// データ保存先の管理と、一斉メール送信のセットの読み書き

// エディタから実行して、認可と保存先の作成を確認する
function setup() {
  const ss = getStore_();
  console.log(`保存先: ${ss.getUrl()}`);
}

// 利用者にそのまま見せてよいエラー
class UserError extends Error {}

// セット名の一覧（_ で始まるシートはシステム用として除く）
function listSetNames_(ss) {
  return ss.getSheets().map(s => s.getName()).filter(n => !n.startsWith('_'));
}

// セット名からシートを返す
function getSetSheet_(ss, name) {
  const sheet = name && !String(name).startsWith('_') ? ss.getSheetByName(name) : null;
  if (!sheet) throw new UserError(`セット「${name}」が見つかりません。画面を再読み込みしてください。`);
  return sheet;
}

// 新しいセット名を検証し、前後の空白を除いて返す
function validateSetName_(ss, name) {
  name = String(name || '').trim();
  if (!name) throw new UserError('セット名を入力してください。');
  if (name.length > 50) throw new UserError('セット名は50文字以内にしてください。');
  if (name.startsWith('_')) throw new UserError('セット名の先頭に「_」は使えません。');
  if (/[\[\]*?:\/\\]/.test(name)) throw new UserError('セット名に [ ] * ? : / \\ は使えません。');
  if (ss.getSheetByName(name)) throw new UserError(`「${name}」はすでにあります。`);
  return name;
}

// セットの中身を読む（シートの読み込みは1回）
function readSet_(sheet) {
  const set = readSetWithRowNumbers_(sheet);
  delete set.headers;
  delete set.rowNumbers;
  return set;
}

// セットを読む。headers はシート上の見出しの並び、rowNumbers は rows の各行のシート上の行番号
function readSetWithRowNumbers_(sheet) {
  const values = sheet.getDataRange().getValues();
  const set = {};
  SET_LAYOUT.fields.forEach(f => set[f.key] = toText_((values[f.row - 1] || [])[1]));

  // 見出し行（末尾の空列は除く）と、その下の空でない行
  const headerIndex = SET_LAYOUT.headerRow - 1;
  const headers = (values[headerIndex] || []).map(toText_);
  while (headers.length && headers[headers.length - 1] === '') headers.pop();
  const rows = [];
  const rowNumbers = [];
  values.slice(headerIndex + 1).forEach((v, n) => {
    const r = headers.map((h, i) => h === '送信' ? v[i] === true : toText_(v[i]));
    if (!r.some(x => x !== '' && x !== false)) return;
    rows.push(r);
    rowNumbers.push(headerIndex + 2 + n);
  });
  return Object.assign(set, normalizeList_(headers, rows), { headers, rowNumbers });
}

// 列を「固定列（定義順）＋差し込み列」に並べ直す。
// 旧形式の添付1〜3は「添付」へ改行区切りでまとめる。シートを直接編集して固定列が欠けていても補う
function normalizeList_(headers, rows) {
  const fixed = fixedColumns_();
  const legacy = SET_LAYOUT.legacyAttachmentColumns;
  const inserts = headers.filter(h => h && !fixed.includes(h) && !legacy.includes(h));
  const columns = fixed.concat(inserts.filter((h, i) => inserts.indexOf(h) === i));
  const index = name => headers.indexOf(name);

  return {
    columns: columns,
    rows: rows.map(r => columns.map(c => {
      if (c === '添付') {
        return [index('添付')].concat(legacy.map(index))
          .filter(i => i >= 0).map(i => r[i]).join('\n').split('\n')
          .map(s => s.trim()).filter(Boolean).join('\n');
      }
      const i = index(c);
      if (i < 0) return c === '送信' ? false : '';
      return r[i];
    })),
  };
}

// セットの版番号（保存・送信のたびに上げる。古い画面からの上書きを防ぐ）
function getSetRevision_(sheet) {
  return Number(PropertiesService.getUserProperties().getProperty(revisionKey_(sheet))) || 0;
}

function bumpSetRevision_(sheet) {
  const revision = getSetRevision_(sheet) + 1;
  PropertiesService.getUserProperties().setProperty(revisionKey_(sheet), String(revision));
  return revision;
}

// 画面が読み込んだ版番号が最新でなければ止める
function assertSetRevision_(sheet, revision) {
  if (Number(revision) !== getSetRevision_(sheet)) {
    throw new UserError('ほかの画面で更新されています。画面を再読み込みしてから、もう一度操作してください。');
  }
}

// シート名は変えられるので、シートIDで区別する
function revisionKey_(sheet) {
  return `SET_REVISION_${sheet.getParent().getId()}_${sheet.getSheetId()}`;
}

// 送信元・件名・本文を書き込む
function writeSetSettings_(sheet, settings) {
  const fields = SET_LAYOUT.fields;
  sheet.getRange(fields[0].row, 2, fields.length, 1)
    .setValues(fields.map(f => [toCellValue_(settings[f.key])]));
}

// 送信元・件名・本文を検証し、保存する形に整える
function validateSettings_(settings) {
  const s = {};
  SET_LAYOUT.fields.forEach(f => s[f.key] = String((settings || {})[f.key] || ''));
  s.fromName = s.fromName.trim();
  s.fromAddress = s.fromAddress.trim();
  s.commonCc = s.commonCc.trim();
  s.commonBcc = s.commonBcc.trim();
  const commonProblems = commonAddressProblems_(s);
  if (commonProblems.length) throw new UserError(commonProblems.join('\n'));
  if (s.fromName.length > 100) throw new UserError('送信者名は100文字以内にしてください。');
  if (s.subject.length > 250) throw new UserError('件名は250文字以内にしてください。');
  if (s.body.length > 50000) throw new UserError('本文は50,000文字以内にしてください。');
  if (s.fromAddress && !listSenders_().includes(s.fromAddress)) {
    throw new UserError(`送信元アドレス ${s.fromAddress} は、このアカウントから送信できません。`);
  }
  return s;
}

// 送信先リストを書き込む（見出し行から下を置き換える）
function writeSetList_(sheet, columns, rows) {
  const top = SET_LAYOUT.headerRow;
  const lastRow = Math.max(sheet.getLastRow(), top);
  const lastCol = Math.max(sheet.getLastColumn(), columns.length);
  sheet.getRange(top, 1, lastRow - top + 1, lastCol).clearContent().clearDataValidations().setBackground(null).setFontWeight(null);

  sheet.getRange(top, 1, 1, columns.length).setValues([columns]).setFontWeight('bold').setBackground('#eeeeee');
  if (!rows.length) return;
  const checkCol = columns.indexOf('送信') + 1;
  sheet.getRange(top + 1, checkCol, rows.length, 1).insertCheckboxes();
  sheet.getRange(top + 1, 1, rows.length, columns.length)
    .setValues(rows.map(r => r.map(toCellValue_)));
}

// 送信先リストを検証し、保存する形に整える
function validateList_(columns, rows) {
  const fixed = fixedColumns_();
  if (!Array.isArray(columns) || !Array.isArray(rows)) throw new UserError('送信先リストの形式が正しくありません。');
  columns = columns.map(c => String(c).trim());
  if (fixed.some((c, i) => columns[i] !== c)) throw new UserError('送信先リストの固定の列が変更されています。画面を再読み込みしてください。');
  columns.slice(fixed.length).forEach(c => validateColumnName_(c));
  if (new Set(columns).size !== columns.length) throw new UserError('送信先リストに同じ名前の列があります。');
  if (rows.length > SET_LAYOUT.maxRows) throw new UserError(`送信先は1セット${SET_LAYOUT.maxRows}件までです。`);

  const checkIndex = columns.indexOf('送信');
  const mailIndexes = ['宛先', 'CC', 'BCC'].map(c => columns.indexOf(c));
  rows = rows.map(r => columns.map((c, i) =>
    i === checkIndex ? r[i] === true : String(r[i] === undefined || r[i] === null ? '' : r[i]).trim()));
  const attachIndex = columns.indexOf('添付');
  rows.forEach((r, n) => {
    mailIndexes.forEach(i => {
      if (!isValidAddressList_(r[i])) throw new UserError(`${n + 1}行目の${columns[i]}「${r[i]}」はメールアドレスの形式ではありません。`);
    });
    const urls = splitAttachments_(r[attachIndex]);
    const bad = urls.find(u => !extractFileId_(u));
    if (bad) throw new UserError(`${n + 1}行目の添付「${bad}」は Drive のファイルの URL ではありません。`);
    r[attachIndex] = urls.join('\n');
  });
  return { columns, rows: rows.filter(r => r.some(v => v !== '' && v !== false)) };
}

// 差し込み列の名前を検証する
function validateColumnName_(name) {
  if (!name) throw new UserError('列名が空の列があります。');
  if (name.length > 50) throw new UserError(`列名「${name}」は50文字以内にしてください。`);
  if (/[{}\n]/.test(name)) throw new UserError(`列名「${name}」に { } や改行は使えません。`);
}

// カンマ区切りのメールアドレス（「名前 <address>」形式も可）を検証する。空は可
function isValidAddressList_(value) {
  if (!value) return true;
  return value.split(',').filter(a => a.trim()).every(a => {
    const m = a.trim().match(/<([^<>]+)>$/);
    return /^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/.test(m ? m[1] : a.trim());
  });
}

// 共通CC・BCCの形式の問題を返す（シートを直接編集された場合にも使う）
function commonAddressProblems_(set) {
  return SET_LAYOUT.fields.filter(f => ['commonCc', 'commonBcc'].includes(f.key) && !isValidAddressList_(set[f.key]))
    .map(f => `${f.label}「${set[f.key]}」はメールアドレスの形式ではありません。`);
}

// パスワード通知のテンプレートを読む。シートがなければ既定の文面を返す
function readPasswordTemplate_(ss) {
  const sheet = ss.getSheetByName(PASSWORD_MAIL.sheetName);
  if (!sheet) return Object.assign({}, PASSWORD_MAIL.template);
  const fields = PASSWORD_MAIL.fields;
  const values = sheet.getRange(fields[0].row, 2, fields.length, 1).getValues();
  return Object.fromEntries(fields.map((f, i) => [f.key, toText_(values[i][0])]));
}

// パスワード通知のテンプレートを書き込む。シートがなければ作る（名前が _ で始まるので、セットの一覧には出ない）
function writePasswordTemplate_(ss, template) {
  const fields = PASSWORD_MAIL.fields;
  let sheet = ss.getSheetByName(PASSWORD_MAIL.sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(PASSWORD_MAIL.sheetName, ss.getSheets().length);
    sheet.getRange(fields[0].row, 1, fields.length, 1).setValues(fields.map(f => [f.label])).setFontWeight('bold');
    sheet.getRange(fields[0].row, 2, fields.length, 1).setWrap(true).setVerticalAlignment('top');
  }
  sheet.getRange(fields[0].row, 2, fields.length, 1).setValues(fields.map(f => [toCellValue_(template[f.key])]));
}

// パスワード通知のテンプレートを検証し、保存する形に整える
function validatePasswordTemplate_(template) {
  const t = {};
  PASSWORD_MAIL.fields.forEach(f => t[f.key] = String((template || {})[f.key] || ''));
  t.subject = t.subject.trim();
  const problems = passwordTemplateProblems_(t);
  if (problems.length) throw new UserError(problems.join('\n'));
  return t;
}

// パスワード通知のテンプレートの問題を返す（シートを直接編集された場合にも使う）
function passwordTemplateProblems_(t) {
  const problems = [];
  if (!t.subject.trim()) problems.push('パスワード通知の件名が空です。');
  if (t.subject.length > 250) problems.push('パスワード通知の件名は250文字以内にしてください。');
  if (t.body.length > 50000) problems.push('パスワード通知の本文は50,000文字以内にしてください。');
  if (!t.body.includes(`{${PASSWORD_MAIL.required}}`)) problems.push(`パスワード通知の本文に {${PASSWORD_MAIL.required}} を入れてください。`);
  const unknown = [...(t.subject + '\n' + t.body).matchAll(/\{([^{}\n]+)\}/g)]
    .map(m => m[1]).filter((k, i, all) => !PASSWORD_MAIL.inserts.includes(k) && all.indexOf(k) === i);
  if (unknown.length) {
    problems.push(`パスワード通知で使えない差し込みがあります：${unknown.map(k => `{${k}}`).join(' ')}` +
      `（使えるのは ${PASSWORD_MAIL.inserts.map(k => `{${k}}`).join(' ')}）`);
  }
  return problems;
}

// 送信元として使えるアドレス（自分のアドレス＋Gmailの「他のアドレスから送信」）
function listSenders_() {
  return [Session.getActiveUser().getEmail()].concat(GmailApp.getAliases());
}

// セルの値を画面に渡せる文字列にする（Date は google.script.run で渡せない）
function toText_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy/MM/dd HH:mm');
  return v === null || v === undefined ? '' : String(v);
}

// 文字列が数式として解釈されないようにする
function toCellValue_(v) {
  return typeof v === 'string' && /^[=+\-@]/.test(v) ? `'${v}` : v;
}

// 保存先スプレッドシートを返す。なければフォルダごと作成する。
// 保存した ID はルートフォルダごとに分けて持つので、ルートを変えると新しい場所に作られる
function getStore_() {
  const rootId = getDataRootId_();
  const key = `${APP.storeKeyPrefix}${rootId || 'mydrive'}`;
  const props = PropertiesService.getUserProperties();
  const saved = openIfAlive_(props.getProperty(key));
  if (saved) return saved;

  const lock = LockService.getUserLock();
  lock.waitLock(10000);
  try {
    const folder = getDataFolder_(rootId);
    const files = folder.getFilesByName(APP.spreadsheetName);
    let ss = null;
    while (!ss && files.hasNext()) {
      const file = files.next();
      if (file.getMimeType() === MimeType.GOOGLE_SHEETS) ss = SpreadsheetApp.openById(file.getId());
    }
    if (!ss) ss = createStore_(folder);
    props.setProperty(key, ss.getId());
    return ss;
  } finally {
    lock.releaseLock();
  }
}

// Script Properties で指定された保存先のルートフォルダID（なければ空文字）
function getDataRootId_() {
  return (PropertiesService.getScriptProperties().getProperty(APP.rootFolderProperty) || '').trim();
}

// 利用者のデータを置くフォルダを返す。なければ作成する
function getDataFolder_(rootId) {
  if (!rootId) return getOrCreateChildFolder_(DriveApp.getRootFolder(), APP.folderName);

  const email = Session.getActiveUser().getEmail();
  if (!email) {
    console.error('利用者のメールアドレスを取得できませんでした');
    throw new UserError('利用者のアカウントを確認できませんでした。再読み込みしてください。');
  }
  try {
    const root = DriveApp.getFolderById(rootId);
    if (root.isTrashed()) throw new Error('ルートフォルダがゴミ箱に入っています');
    return getOrCreateChildFolder_(root, email);
  } catch (e) {
    console.error(`保存先のルートフォルダを使えませんでした: ${rootId} ${email} ${e.stack || e}`);
    throw new UserError(`保存先フォルダにアクセスできません。管理者に連絡してください。（${e.message || e}）`);
  }
}

// フォルダ直下の、名前が一致するフォルダを返す。なければ作成する
function getOrCreateChildFolder_(parent, name) {
  const folders = parent.getFoldersByName(name);
  return folders.hasNext() ? folders.next() : parent.createFolder(name);
}

// IDのスプレッドシートが存在し、ゴミ箱に入っていなければ開く
function openIfAlive_(id) {
  if (!id) return null;
  try {
    if (DriveApp.getFileById(id).isTrashed()) return null;
    return SpreadsheetApp.openById(id);
  } catch (e) {
    console.warn(`保存先を開けませんでした: ${id} ${e}`);
    return null;
  }
}

// スプレッドシートを新規作成し、最初のセットを用意する
function createStore_(folder) {
  const ss = SpreadsheetApp.create(APP.spreadsheetName);
  DriveApp.getFileById(ss.getId()).moveTo(folder);
  const sheet = ss.getSheets()[0];
  sheet.setName('セット1');
  initSetSheet_(sheet);
  return ss;
}

// 旧形式（共通CC・BCCの行がなく、見出しが legacyHeaderRow にある）のセットを返す
// 旧形式では legacyHeaderRow の A列に見出しが入っている。今の形式ではそこは欄のラベルになる
function findLegacySets_(ss) {
  const row = SET_LAYOUT.legacyHeaderRow;
  const field = SET_LAYOUT.fields.find(f => f.row === row);
  return listSetNames_(ss).map(name => ss.getSheetByName(name)).filter(sheet => {
    const label = toText_(sheet.getRange(row, 1).getValue()).trim();
    return label !== '' && label !== field.label;
  });
}

// 旧形式のセットを今の形式に移す。送信先リストの上に行を挿入し、増えた欄のラベルを書く
// 行番号が変わるので版番号を上げ、移す前に開いた画面からの保存・送信を止める
function migrateSetLayout_(sheet) {
  const first = SET_LAYOUT.legacyHeaderRow - 1; // 旧形式で欄と見出しの間にあった空行
  const count = SET_LAYOUT.headerRow - SET_LAYOUT.legacyHeaderRow;
  sheet.insertRowsBefore(first, count);
  const added = SET_LAYOUT.fields.filter(f => f.row >= first && f.row < first + count);
  sheet.getRange(first, 1, added.length, 1).setValues(added.map(f => [f.label])).setFontWeight('bold');
  sheet.getRange(first, 2, added.length, 1).setWrap(true).setVerticalAlignment('top');
  bumpSetRevision_(sheet);
  console.log(`セット「${sheet.getName()}」を新しい形式に移しました`);
}

// シートをセットの初期状態にする
function initSetSheet_(sheet) {
  sheet.clear();
  const values = Object.assign({}, SET_TEMPLATE);

  // 送信元・件名・本文
  const fields = SET_LAYOUT.fields;
  sheet.getRange(fields[0].row, 1, fields.length, 2)
    .setValues(fields.map(f => [f.label, values[f.key]]));
  sheet.getRange(fields[0].row, 1, fields.length, 1).setFontWeight('bold');
  sheet.getRange(fields[0].row, 2, fields.length, 1).setWrap(true).setVerticalAlignment('top');

  // 送信先リストの見出し
  const headers = fixedColumns_().concat(values.insertColumns);
  sheet.getRange(SET_LAYOUT.headerRow, 1, 1, headers.length)
    .setValues([headers])
    .setFontWeight('bold')
    .setBackground('#eeeeee');
}
