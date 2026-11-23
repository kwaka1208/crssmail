// 添付ファイル（Drive上のファイル）の扱い

// URLからファイルIDを取り出す（/d/<id>、?id=<id>、ID単体に対応）
function extractFileId_(url) {
  url = String(url || '').trim();
  const m = url.match(/\/d\/([a-zA-Z0-9_-]{10,})/) || url.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
  if (m) return m[1];
  return /^[a-zA-Z0-9_-]{25,}$/.test(url) ? url : null;
}

// 添付セルの値をURLの配列にする
function splitAttachments_(value) {
  return String(value || '').split('\n').map(s => s.trim()).filter(Boolean);
}

// ファイルの情報を画面向けの形にする
function fileInfo_(file) {
  const mimeType = file.getMimeType();
  return {
    id: file.getId(),
    url: file.getUrl(),
    name: file.getName(),
    mimeType: mimeType,
    size: file.getSize(),
    updated: toText_(file.getLastUpdated()),
    allowed: allowedMimeTypes_().includes(mimeType),
  };
}

// URLの一覧からファイル情報を引く。開けないものは error を付けて返す
function lookupAttachments_(urls) {
  return (urls || []).map(url => {
    const id = extractFileId_(url);
    if (!id) return { url: url, error: 'URLの形式が正しくありません' };
    try {
      const file = DriveApp.getFileById(id);
      if (file.isTrashed()) return { url: url, error: 'ゴミ箱に入っています' };
      return fileInfo_(file);
    } catch (e) {
      console.warn(`添付ファイルを開けませんでした: ${url} ${e}`);
      return { url: url, error: 'ファイルが見つからないか、アクセス権がありません' };
    }
  });
}

// Drive から添付できるファイルを探す（名前で絞り込み、更新日の新しい順）
function searchAttachableFiles_(keyword) {
  const conditions = ['trashed = false', '(' + allowedMimeTypes_().map(t => `mimeType = '${t}'`).join(' or ') + ')'];
  keyword = String(keyword || '').trim();
  if (keyword) conditions.push(`title contains '${keyword.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`);

  // DriveApp は並べ替えができないので、上限まで集めてから並べ替える
  const files = DriveApp.searchFiles(conditions.join(' and '));
  const found = [];
  while (files.hasNext() && found.length < 200) found.push(files.next());
  return found
    .sort((a, b) => b.getLastUpdated() - a.getLastUpdated())
    .slice(0, 50)
    .map(fileInfo_);
}
