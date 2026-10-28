// Webアプリのエントリポイント
// ?tool=<id> でツールの画面を、指定がない（または不明な）ときはツール一覧を返す
function doGet(e) {
  // 同意画面で権限の一部だけが許可されていたら、画面を出す前にもう一度同意を求める
  ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);
  const tool = TOOLS.find(t => t.id === (e && e.parameter.tool));
  const template = HtmlService.createTemplateFromFile(tool ? tool.template : 'index');
  // 画面は iframe の中で動くので、画面間のリンクにはデプロイの URL を使う
  template.baseUrl = ScriptApp.getService().getUrl();
  template.appName = getAppName_();
  template.appVersion = getAppVersion_();
  template.tool = tool || null;
  template.tools = TOOLS;
  template.user = Session.getActiveUser().getEmail();
  template.shortUrl = PropertiesService.getScriptProperties().getProperty('SHORT_URL') || '';
  return template.evaluate()
    .setTitle(tool ? `${tool.name} - ${template.appName}` : template.appName)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}
