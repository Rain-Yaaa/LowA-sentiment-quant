/* AI投研助手 · 本地配置示例
 *
 * 使用方法：
 *   1. 复制本文件为 config.js
 *   2. 在 WorkBuddy Cloud 创建自己的应用，取得 endpoint 与 publishableKey
 *   3. 把应用的 OAuth Origin 加入 http://localhost:8080 和 http://localhost:3000
 *   4. 执行 start-local.bat（Windows）或 bash start-local.sh（macOS / Linux）
 *
 * 注意：config.js 已被 .gitignore 忽略，不会上传到 GitHub。
 */
window.APP_CONFIG = {
  endpoint: 'https://<你的应用域名>.app.workbuddy.host',
  oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
  publishableKey: 'wbpk_<替换为你的Key>'
};
