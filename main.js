// Webアプリのエントリポイント
// 一斉メール送信の画面を返す（旧版の ?tool=mail 付きの URL も、パラメータを見ないのでそのまま開ける）
function doGet() {
  // 同意画面で権限の一部だけが許可されていたら、画面を出す前にもう一度同意を求める
  ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);
  const template = HtmlService.createTemplateFromFile('index');
  template.appName = getAppName_();
  template.appVersion = getAppVersion_();
  return template.evaluate()
    .setTitle(template.appName)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}
