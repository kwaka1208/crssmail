// メールの組み立てと送信

// 送信前のチェック。送信対象・宛先数・残り送信数・問題の一覧を返す
function prepareSend_(sheet) {
  const set = readSetWithRowNumbers_(sheet);
  const user = Session.getActiveUser().getEmail();
  const checkAttachment = attachmentChecker_();
  const passwordTemplate = passwordTemplateFor_(sheet);
  const problems = [];
  const targets = [];
  let recipients = 0;

  if (set.fromAddress && !listSenders_().includes(set.fromAddress)) {
    problems.push({ level: 'error', message: `送信元アドレス ${set.fromAddress} は、このアカウントから送信できません。` });
  }
  if (!set.subject.trim()) problems.push({ level: 'error', message: '件名が空です。' });
  commonAddressProblems_(set).forEach(p => problems.push({ level: 'error', message: p }));

  set.rows.forEach((r, i) => {
    const row = toRowObject_(set, r);
    if (row['送信'] !== true) return;
    const label = rowLabel_(set.rowNumbers[i]);
    if (!row['宛先']) {
      problems.push({ level: 'warning', message: `${label}：宛先が空のため送信しません。` });
      return;
    }
    const mail = composeMail_(set, row, checkAttachment, passwordTemplate);
    mail.problems.forEach(p => problems.push({ level: 'error', message: `${label}：${p}` }));
    // 暗号化していない zip をあえて送ることもあるので、止めずに知らせるだけにする
    if (passwordTemplate && mail.hasZip && !row[PASSWORD_MAIL.column]) {
      problems.push({ level: 'warning', message: `${label}：zip を添付していますが、パスワードが空のため、パスワード通知を送りません。` });
    }
    targets.push({ rowNumber: set.rowNumbers[i], to: row['宛先'] });
    recipients += mail.recipients;
  });

  return {
    fromName: set.fromName,
    fromAddress: set.fromAddress || user,
    targets: targets,
    recipients: recipients,
    remaining: MailApp.getRemainingDailyQuota(),
    problems: problems.slice(0, SEND.maxProblems),
    problemCount: problems.length,
  };
}

// パスワード通知だけを送る前のチェック。通知待ちの行を集め、prepareSend_ と同じ形で返す
// 本体を送ったあとに添付が動かされても通知は送れるよう、添付は確かめない
function preparePasswordSend_(sheet) {
  if (!isPasswordMailEnabled_()) throw new UserError('パスワード通知メールは使えません。');
  const set = readSetWithRowNumbers_(sheet);
  const user = Session.getActiveUser().getEmail();
  const problems = [];
  const targets = [];
  let recipients = 0;

  if (set.fromAddress && !listSenders_().includes(set.fromAddress)) {
    problems.push({ level: 'error', message: `送信元アドレス ${set.fromAddress} は、このアカウントから送信できません。` });
  }
  commonAddressProblems_(set).forEach(p => problems.push({ level: 'error', message: p }));
  passwordTemplateProblems_(readPasswordTemplate_(sheet.getParent()))
    .forEach(p => problems.push({ level: 'error', message: p }));

  set.rows.forEach((r, i) => {
    const row = toRowObject_(set, r);
    if (!isPasswordPending_(row)) return;
    targets.push({ rowNumber: set.rowNumbers[i], to: row['宛先'] });
    recipients += mergeRecipients_(set, row).count;
  });

  return {
    fromName: set.fromName,
    fromAddress: set.fromAddress || user,
    targets: targets,
    recipients: recipients,
    remaining: MailApp.getRemainingDailyQuota(),
    problems: problems.slice(0, SEND.maxProblems),
    problemCount: problems.length,
  };
}

// 1行分を自分宛てに送る（CC・BCCは外し、件名に [テスト] を付ける）
// position は送信先リストでの位置（0始まり）、to はその行の宛先（保存前の画面と食い違っていないかの確認用）
function sendTest_(sheet, position, to) {
  const set = readSetWithRowNumbers_(sheet);
  const r = set.rows[Number(position)];
  const row = r && toRowObject_(set, r);
  if (!row || row['宛先'] !== String(to || '').trim()) {
    throw new UserError('送信先リストが保存されている内容と違います。保存してから、もう一度お試しください。');
  }
  const mail = composeMail_(set, row, attachmentChecker_(), passwordTemplateFor_(sheet));
  const blocking = mail.problems.filter(p => !p.startsWith('差し込み'));
  if (blocking.length) throw new UserError(blocking.join('\n'));

  const user = Session.getActiveUser().getEmail();
  const noCopies = { cc: '', bcc: '' };
  GmailApp.sendEmail(user, SEND.testSubjectPrefix + mail.subject, mail.body, mailOptions_(set, mail, user, noCopies));
  if (mail.passwordMail) {
    Utilities.sleep(SEND.passwordMailDelay); // 一斉送信と同じく、本体から間を置いて送る
    GmailApp.sendEmail(user, SEND.testSubjectPrefix + mail.passwordMail.subject, mail.passwordMail.body,
      mailOptions_(set, { fileIds: [] }, user, noCopies));
  }
  return { to: user, problems: mail.problems, passwordMail: !!mail.passwordMail };
}

// 指定された行の本体のメールを送る。targets は prepareSend_ が返した { rowNumber, to } の一部
// 成功した行は「送信」をオフにし、送信日時を記録し、通知日時を空にする。
// パスワード通知はここでは送らず、通知が要る行は結果に passwordPending を付ける（画面が全件送り終えてから sendPasswordRows_ で送る）
// progress（{ token, seq }）があれば、1通ごとの進み具合をキャッシュに書き（画面が getSendProgress で読む）、
// 1通ごとに中断の依頼（requestSendStop）がないか確かめる
function sendRows_(sheet, targets, progress) {
  const set = readSetWithRowNumbers_(sheet);
  assertCanSend_(set);
  const user = Session.getActiveUser().getEmail();
  const checkAttachment = attachmentChecker_();
  const passwordTemplate = passwordTemplateFor_(sheet);
  const sent = [];

  const results = eachTarget_(set, targets, progress, (row, rowNumber, fail) => {
    if (row['送信'] !== true) return fail('「送信」がオフのため、送信しませんでした。');
    const mail = composeMail_(set, row, checkAttachment, passwordTemplate);
    if (mail.problems.length) return fail(mail.problems.join(' / '));
    // 本体だけ送れてパスワード通知を送れない、ということがないよう、両方送れるだけ残っているか先に確かめる
    if (mail.passwordMail && MailApp.getRemainingDailyQuota() < mail.recipients) {
      return fail('1日に送信できる残りの数が、パスワード通知まで送るには足りません。', 'stop');
    }
    try {
      GmailApp.sendEmail(row['宛先'], mail.subject, mail.body, mailOptions_(set, mail, user, mail));
    } catch (e) {
      console.error(`送信に失敗しました（${rowLabel_(rowNumber)}）: ${e.stack || e}`);
      if (isQuotaError_(e)) return fail('1日に送信できる上限に達しました。', 'stop');
      return fail('送信できませんでした。');
    }
    sent.push(rowNumber);
    return { rowNumber: rowNumber, ok: true, passwordPending: !!mail.passwordMail };
  });

  const clear = isPasswordMailEnabled_() ? [[PASSWORD_MAIL.sentColumn, '']] : [];
  writeRowValues_(sheet, set.headers, sent, [['送信', false], ['送信日時', new Date()]].concat(clear));
  return results;
}

// 指定された行に、パスワード通知メールを送る。targets は { rowNumber, to } の配列
// 通知待ち（送信日時とパスワードがあり、通知日時が空）の行だけを送り、送れた行には通知日時を記録する
// 送ったあとに添付が動かされても通知は送れるよう、添付は確かめない
function sendPasswordRows_(sheet, targets, progress) {
  if (!isPasswordMailEnabled_()) throw new UserError('パスワード通知メールは使えません。');
  const set = readSetWithRowNumbers_(sheet);
  assertCanSend_(set);
  const template = readPasswordTemplate_(sheet.getParent());
  const templateProblems = passwordTemplateProblems_(template);
  if (templateProblems.length) throw new UserError(templateProblems.join('\n'));
  const user = Session.getActiveUser().getEmail();
  const notified = [];

  const results = eachTarget_(set, targets, progress, (row, rowNumber, fail) => {
    if (!isPasswordPending_(row)) return fail('パスワード通知を送る行ではありません（本体が未送信か、通知済みです）。');
    const mail = composePasswordMail_(set, row, template);
    try {
      GmailApp.sendEmail(row['宛先'], mail.subject, mail.body, mailOptions_(set, { fileIds: [] }, user, mail));
    } catch (e) {
      console.error(`パスワード通知の送信に失敗しました（${rowLabel_(rowNumber)}）: ${e.stack || e}`);
      if (isQuotaError_(e)) return fail('1日に送信できる上限に達しました。', 'stop');
      return fail('パスワード通知を送信できませんでした。');
    }
    notified.push(rowNumber);
    return { rowNumber: rowNumber, ok: true };
  });

  writeRowValues_(sheet, set.headers, notified, [[PASSWORD_MAIL.sentColumn, new Date()]]);
  return results;
}

// 送信元と共通CC・BCCを確かめる（シートを直接編集された場合に備え、送るたびに確かめる）
function assertCanSend_(set) {
  if (set.fromAddress && !listSenders_().includes(set.fromAddress)) {
    throw new UserError(`送信元アドレス ${set.fromAddress} は、このアカウントから送信できません。`);
  }
  const commonProblems = commonAddressProblems_(set);
  if (commonProblems.length) throw new UserError(commonProblems.join('\n'));
}

// targets を1行ずつ sendOne(row, rowNumber, fail) で送り、結果の配列を返す
// 中断の依頼・時間切れ・送信先リストの変更は、ここで確かめてから sendOne を呼ぶ
// fail(message, kind) は失敗の結果を作る。kind が 'retry' なら次の回に回し、'stop' ならこの回の残りもすべて次の回に回す
function eachTarget_(set, targets, progress, sendOne) {
  const started = Date.now();
  const report = progressReporter_(progress);
  const stopRequested = stopChecker_(progress);
  let stopReason = '';

  return targets.map(t => {
    const rowNumber = Number(t && t.rowNumber);
    const fail = (message, kind) => {
      if (kind === 'stop') stopReason = message;
      const result = { rowNumber: rowNumber, ok: false, error: message };
      return kind ? Object.assign(result, { retry: true }) : result;
    };
    const send = () => {
      if (stopReason) return fail(stopReason, 'retry');
      if (stopRequested()) return fail('中断したため、送信しませんでした。', 'stop');
      if (Date.now() - started > SEND.batchTimeLimit) return fail('時間切れのため、次の回に送ります。', 'retry');
      const i = set.rowNumbers.indexOf(rowNumber);
      const row = i >= 0 ? toRowObject_(set, set.rows[i]) : null;
      if (!row || row['宛先'] !== String(t.to || '').trim()) return fail('送信先リストが変更されたため、送信しませんでした。');
      return sendOne(row, rowNumber, fail);
    };
    const result = send();
    report(result);
    return result;
  });
}

// パスワード通知を待っている行か（本体を送信済みで、パスワードがあり、まだ通知していない）
function isPasswordPending_(row) {
  return Boolean(row['送信日時'] && row[PASSWORD_MAIL.column] && !row[PASSWORD_MAIL.sentColumn]);
}

// パスワード通知メールの件名・本文と、本体と同じ CC・BCC を組み立てる
function composePasswordMail_(set, row, template) {
  const inserts = set.columns.slice(fixedColumns_().length);
  const subject = renderTemplate_(set.subject, row, inserts, new Set()).replace(/\s*\n\s*/g, ' ').trim();
  const recipients = mergeRecipients_(set, row);
  return Object.assign(renderPasswordMail_(template, row[PASSWORD_MAIL.column], subject),
    { cc: recipients.cc, bcc: recipients.bcc });
}

// 1日の送信数の上限に達したことによる失敗か
function isQuotaError_(e) {
  return /too many times|quota|上限/i.test(String(e));
}

// 送信の進み具合をキャッシュに書く関数を返す。次の回に回した行（retry）は数えない
function progressReporter_(progress) {
  const key = sendCacheKey_('PROGRESS', progress && progress.token);
  if (!key) return () => {};
  const cache = CacheService.getUserCache();
  const value = { seq: Number(progress.seq), processed: 0, sent: 0, failed: 0 };
  return result => {
    if (result.retry) return;
    value.processed++;
    if (result.ok) value.sent++; else value.failed++;
    cache.put(key, JSON.stringify(value), 10 * 60);
  };
}

// sendRows_ が書いた進み具合を読む。まだなければ null
function readSendProgress_(token) {
  const key = sendCacheKey_('PROGRESS', token);
  const value = key && CacheService.getUserCache().get(key);
  return value ? JSON.parse(value) : null;
}

// 中断の依頼を記録する（sendRows_ が1通ごとに確かめる）
function writeSendStop_(token) {
  const key = sendCacheKey_('STOP', token);
  if (!key) throw new UserError('中断する送信の指定が正しくありません。');
  CacheService.getUserCache().put(key, '1', 10 * 60);
}

// 中断の依頼があるかを返す関数を返す
function stopChecker_(progress) {
  const key = sendCacheKey_('STOP', progress && progress.token);
  if (!key) return () => false;
  const cache = CacheService.getUserCache();
  return () => cache.get(key) !== null;
}

function sendCacheKey_(kind, token) {
  return /^[\w-]{8,64}$/.test(String(token || '')) ? `SEND_${kind}_${token}` : null;
}

// 件名・本文・添付を組み立て、送れない理由があれば problems に入れる
// passwordTemplate（passwordTemplateFor_ が返すもの）があり、行に「パスワード」があれば、パスワード通知メールも組み立てる
function composeMail_(set, row, checkAttachment, passwordTemplate) {
  const inserts = set.columns.slice(fixedColumns_().length);
  const missing = new Set();
  const subject = renderTemplate_(set.subject, row, inserts, missing).replace(/\s*\n\s*/g, ' ').trim();
  const body = renderTemplate_(dropEmptyInsertLines_(set.body, row, inserts), row, inserts, missing);

  const problems = [];
  if (missing.size) problems.push(`差し込み項目 ${[...missing].map(m => `{${m}}`).join(' ')} が送信先リストにありません。`);
  ['宛先', 'CC', 'BCC'].forEach(c => {
    if (!isValidAddressList_(row[c])) problems.push(`${c}「${row[c]}」はメールアドレスの形式ではありません。`);
  });

  const files = splitAttachments_(row['添付']).map(checkAttachment);
  files.forEach(f => {
    if (f.error) problems.push(`添付「${f.url}」：${f.error}`);
    else if (!f.allowed) problems.push(`添付「${f.name}」は送信できない形式です（${allowedTypesLabel_()}のみ）。`);
  });
  const totalSize = files.reduce((sum, f) => sum + (f.size || 0), 0);
  if (totalSize > SET_LAYOUT.maxAttachmentBytes) {
    problems.push(`添付の合計が${Math.round(SET_LAYOUT.maxAttachmentBytes / 1024 / 1024)}MBを超えています。`);
  }

  // パスワード通知メール（本体と同じ宛先・CC・BCCに送るので、宛先の数は2倍になる）
  const password = passwordTemplate ? String(row[PASSWORD_MAIL.column] || '') : '';
  let passwordMail = null;
  if (password) {
    if (!files.length) problems.push('パスワードがありますが、添付がありません。');
    const templateProblems = passwordTemplateProblems_(passwordTemplate);
    templateProblems.forEach(p => problems.push(p));
    if (!templateProblems.length) passwordMail = renderPasswordMail_(passwordTemplate, password, subject);
  }

  const recipients = mergeRecipients_(set, row);
  return {
    subject: subject,
    body: body,
    fileIds: files.filter(f => f.id).map(f => f.id),
    hasZip: files.some(f => ZIP_MIME_TYPES.includes(f.mimeType)),
    cc: recipients.cc,
    bcc: recipients.bcc,
    recipients: recipients.count * (password ? 2 : 1),
    passwordMail: passwordMail,
    problems: problems,
  };
}

// パスワード通知のテンプレート。使えない展開先では null（行に「パスワード」列があっても通知を送らない）
function passwordTemplateFor_(sheet) {
  return isPasswordMailEnabled_() ? readPasswordTemplate_(sheet.getParent()) : null;
}

// パスワード通知メールの件名・本文を組み立てる。{件名} は差し込み済みの本体の件名
function renderPasswordMail_(template, password, subject) {
  const values = { 'パスワード': password, '件名': subject };
  const render = text => text.replace(/\{([^{}\n]+)\}/g, (all, key) => Object.prototype.hasOwnProperty.call(values, key) ? values[key] : all);
  return {
    subject: render(template.subject).replace(/\s*\n\s*/g, ' ').trim(),
    body: render(template.body),
  };
}

// 行のCC・BCCに共通CC・BCCを合わせる。同じアドレスは宛先・CC・BCCを通して1回だけにする（先に出たほうを残す）
function mergeRecipients_(set, row) {
  const seen = new Set();
  const unique = list => list.filter(a => {
    const key = addressKey_(a);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const to = unique(splitAddresses_(row['宛先']));
  const cc = unique(splitAddresses_(row['CC']).concat(splitAddresses_(set.commonCc)));
  const bcc = unique(splitAddresses_(row['BCC']).concat(splitAddresses_(set.commonBcc)));
  return { cc: cc.join(', '), bcc: bcc.join(', '), count: to.length + cc.length + bcc.length };
}

// 重複を見分けるためのアドレス（「名前 <address>」なら address。大文字・小文字は区別しない）
function addressKey_(address) {
  const m = address.match(/<([^<>]+)>$/);
  return (m ? m[1] : address).trim().toLowerCase();
}

// GmailApp.sendEmail のオプション。送信元が自分のアドレスなら from は付けない
// recipients の cc・bcc は composeMail_ が共通CC・BCCと合わせたもの
function mailOptions_(set, mail, user, recipients) {
  const options = {};
  if (set.fromName) options.name = set.fromName;
  if (set.fromAddress && set.fromAddress !== user) options.from = set.fromAddress;
  if (recipients.cc) options.cc = recipients.cc;
  if (recipients.bcc) options.bcc = recipients.bcc;
  if (mail.fileIds.length) options.attachments = mail.fileIds.map(id => DriveApp.getFileById(id).getBlob());
  return options;
}

// 行の値をまとめて書き込む。pairs は [列名, 値] の配列（列ごとに1回ずつ読み書きする）
function writeRowValues_(sheet, headers, rowNumbers, pairs) {
  if (!rowNumbers.length) return;
  const top = Math.min(...rowNumbers);
  const height = Math.max(...rowNumbers) - top + 1;
  pairs.forEach(([name, value]) => {
    let col = headers.indexOf(name) + 1;
    // 日時の記録は失えないので、列がまだシートになければ（機能を有効にしてから未保存のセットなど）右端に足す。
    // 列の並びは、次に読むときに固定列の順に直る
    if (!col && value instanceof Date) {
      headers = headers.concat(name);
      col = headers.length;
      sheet.getRange(SET_LAYOUT.headerRow, col).setValue(name).setFontWeight('bold').setBackground('#eeeeee');
    }
    if (!col) return;
    const range = sheet.getRange(top, col, height, 1);
    const values = range.getValues();
    rowNumbers.forEach(n => values[n - top][0] = value);
    range.setValues(values);
    if (value instanceof Date) range.setNumberFormat('yyyy/MM/dd HH:mm');
  });
}

// {列名} を行の値で置き換える。列がない差し込みはそのまま残し、missing に入れる（画面の renderTemplate と同じ規則）
function renderTemplate_(text, row, inserts, missing) {
  return text.replace(/\{([^{}\n]+)\}/g, (all, key) => {
    if (!inserts.includes(key)) {
      missing.add(key);
      return all;
    }
    return row[key];
  });
}

// 差し込みだけでできた行で、差し込む値がすべて空なら、その行を削除する
// 列がない差し込みを含む行は残す（画面の dropEmptyInsertLines と同じ規則）
function dropEmptyInsertLines_(text, row, inserts) {
  return text.split('\n').filter(line => {
    if (!/^\s*(\{[^{}\n]+\}\s*)+$/.test(line)) return true;
    const keys = [...line.matchAll(/\{([^{}\n]+)\}/g)].map(m => m[1]);
    return keys.some(k => !inserts.includes(k) || String(row[k]).trim() !== '');
  }).join('\n');
}

// 添付ファイルを調べる関数を返す。同じファイルは1回だけ調べる
function attachmentChecker_() {
  const cache = {};
  return url => {
    const key = extractFileId_(url) || url;
    if (!(key in cache)) cache[key] = lookupAttachments_([url])[0];
    return cache[key];
  };
}

// 行の配列を { 列名: 値 } にする。前後の空白は除く
function toRowObject_(set, r) {
  return Object.fromEntries(set.columns.map((c, i) => [c, typeof r[i] === 'string' ? r[i].trim() : r[i]]));
}

// カンマ区切りのメールアドレスを配列にする
function splitAddresses_(value) {
  return String(value || '').split(',').map(a => a.trim()).filter(Boolean);
}

// シートの行番号を、画面の送信先リストでの行番号（1始まり）で表す
function rowLabel_(rowNumber) {
  return `${rowNumber - SET_LAYOUT.headerRow}行目`;
}
