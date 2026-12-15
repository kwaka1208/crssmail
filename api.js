// 画面から google.script.run で呼ばれる公開関数
// 戻り値は { ok: true, data } / { ok: false, error } に統一する

// 初期表示に必要なデータをまとめて返す
// 旧形式のセットがあれば、ここで今の形式に移す（移すときだけロックを取る）
function getInitialData() {
  return respond_(() => {
    const ss = getStore_();
    if (findLegacySets_(ss).length) withStoreLock_(locked => findLegacySets_(locked).forEach(migrateSetLayout_));
    return {
      user: Session.getActiveUser().getEmail(),
      storeUrl: ss.getUrl(),
      shortUrl: PropertiesService.getScriptProperties().getProperty('SHORT_URL') || '',
      sets: listSetNames_(ss),
      senders: listSenders_(),
      passwordTemplate: isPasswordMailEnabled_() ? readPasswordTemplate_(ss) : null,
    };
  });
}

// パスワード通知のテンプレート（アプリ全体で1つ）を保存する。後から保存したほうが残る
function savePasswordTemplate(template) {
  return respond_(() => {
    if (!isPasswordMailEnabled_()) throw new UserError('パスワード通知は使えません。');
    const t = validatePasswordTemplate_(template);
    return withStoreLock_(ss => {
      writePasswordTemplate_(ss, t);
      return t;
    });
  });
}

// セットの中身（送信元・件名・本文・送信先リスト）を返す
function getSet(name) {
  return respond_(() => {
    const sheet = getSetSheet_(getStore_(), name);
    return Object.assign(readSet_(sheet), { revision: getSetRevision_(sheet) });
  });
}

// セット（送信元・件名・本文と送信先リスト）を保存する
function saveSet(name, payload) {
  return respond_(() => withStoreLock_(ss => {
    const sheet = getSetSheet_(ss, name);
    assertSetRevision_(sheet, payload && payload.revision);
    const settings = validateSettings_(payload && payload.settings);
    const list = validateList_(payload && payload.columns, payload && payload.rows);
    writeSetSettings_(sheet, settings);
    writeSetList_(sheet, list.columns, list.rows);
    return { revision: bumpSetRevision_(sheet) };
  }));
}

// 新しいセットを作る
function createSet(name) {
  return respond_(() => withStoreLock_(ss => {
    name = validateSetName_(ss, name);
    initSetSheet_(ss.insertSheet(name, ss.getSheets().length));
    return { sets: listSetNames_(ss), current: name };
  }));
}

// セットを複製する
function duplicateSet(sourceName, name) {
  return respond_(() => withStoreLock_(ss => {
    const source = getSetSheet_(ss, sourceName);
    name = validateSetName_(ss, name);
    const copy = source.copyTo(ss).setName(name);
    ss.setActiveSheet(copy);
    ss.moveActiveSheet(source.getIndex() + 1);
    return { sets: listSetNames_(ss), current: name };
  }));
}

// セットの名前を変える
function renameSet(oldName, name) {
  return respond_(() => withStoreLock_(ss => {
    const sheet = getSetSheet_(ss, oldName);
    name = validateSetName_(ss, name);
    sheet.setName(name);
    return { sets: listSetNames_(ss), current: name };
  }));
}

// セットを削除する。最後の1つは削除できない
// 削除のあとは右隣のセットを選ぶ（右端だったときは左隣）
function deleteSet(name) {
  return respond_(() => withStoreLock_(ss => {
    const sheet = getSetSheet_(ss, name);
    const before = listSetNames_(ss);
    if (before.length <= 1) throw new UserError('最後のセットは削除できません。');
    const index = before.indexOf(sheet.getName());
    ss.deleteSheet(sheet);
    const sets = listSetNames_(ss);
    return { sets: sets, current: sets[Math.min(index, sets.length - 1)] };
  }));
}

// 添付ファイルの情報（名前・サイズ・形式）を返す
function getAttachmentInfo(urls) {
  return respond_(() => {
    if (!Array.isArray(urls) || urls.length > 50) throw new UserError('添付ファイルの指定が正しくありません。');
    return lookupAttachments_(urls);
  });
}

// Drive から添付できるファイルを探す
function searchAttachableFiles(keyword) {
  return respond_(() => searchAttachableFiles_(keyword));
}

// 送信前のチェック。送信対象・宛先数・残り送信数・問題の一覧と、版番号を返す
function prepareSend(name) {
  return respond_(() => {
    const sheet = getSetSheet_(getStore_(), name);
    return Object.assign(prepareSend_(sheet), { revision: getSetRevision_(sheet) });
  });
}

// パスワード通知だけを送る前のチェック。返す形は prepareSend と同じ（対象は通知待ちの行）
function preparePasswordSend(name) {
  return respond_(() => {
    const sheet = getSetSheet_(getStore_(), name);
    return Object.assign(preparePasswordSend_(sheet), { revision: getSetRevision_(sheet) });
  });
}

// 送信先リストの position 番目（0始まり）の内容を、自分宛てに1通送る
function sendTest(name, position, to) {
  return respond_(() => sendTest_(getSetSheet_(getStore_(), name), position, to));
}

// targets（prepareSend が返した { rowNumber, to } の一部、最大10件）を送る
// 送信中はロックを持ち、終わったら版番号を上げる（古い画面から送信済みの記録を上書きさせない）
// progress（{ token, seq }）を渡すと、送信中の進み具合を getSendProgress で読める
function sendBatch(name, revision, targets, progress) {
  return respond_(() => withStoreLock_(ss => {
    const sheet = getSetSheet_(ss, name);
    assertSetRevision_(sheet, revision);
    if (!Array.isArray(targets) || !targets.length || targets.length > SEND.batchSize) {
      throw new UserError('送信先の指定が正しくありません。');
    }
    const results = sendRows_(sheet, targets, progress);
    return { results: results, revision: bumpSetRevision_(sheet) };
  }));
}

// targets（{ rowNumber, to }、最大10件）にパスワード通知メールを送る。ロックと版番号の扱いは sendBatch と同じ
function sendPasswordBatch(name, revision, targets, progress) {
  return respond_(() => withStoreLock_(ss => {
    const sheet = getSetSheet_(ss, name);
    assertSetRevision_(sheet, revision);
    if (!Array.isArray(targets) || !targets.length || targets.length > SEND.batchSize) {
      throw new UserError('送信先の指定が正しくありません。');
    }
    const results = sendPasswordRows_(sheet, targets, progress);
    return { results: results, revision: bumpSetRevision_(sheet) };
  }));
}

// sendBatch・sendPasswordBatch の送信中の進み具合 { seq, processed, sent, failed }（ロックは取らない）
function getSendProgress(token) {
  return respond_(() => readSendProgress_(token));
}

// 送信中の sendBatch に中断を頼む（ロックは取らない）。送っている1通が終わったら止まる
function requestSendStop(token) {
  return respond_(() => writeSendStop_(token));
}

// 処理を実行し、結果を画面向けの形式に包む
function respond_(fn) {
  try {
    return { ok: true, data: fn() };
  } catch (e) {
    console.error(e.stack || e);
    return { ok: false, error: e instanceof UserError ? e.message : '処理中にエラーが発生しました。時間をおいて再度お試しください。' };
  }
}

// 保存先をロックして処理する（getStore_ も作成時にロックするので、先に取得しておく）
function withStoreLock_(fn) {
  const ss = getStore_();
  const lock = LockService.getUserLock();
  // 送信は1回分（最大10件）が終わるまでロックを持つので、それより長く待つ
  if (!lock.tryLock(90 * 1000)) throw new UserError('ほかの処理（送信など）が実行中です。しばらく待ってから、もう一度操作してください。');
  try {
    return fn(ss);
  } finally {
    lock.releaseLock();
  }
}