# AI投研助手

A 股盘面监测与投研工作台：自选股、K 线与分时、资金流、龙虎榜与游资席位、盘前情报、情绪复盘、AI 自动研判、个股精选、买入时机监控、交易收益记录。

> 本项目基于公开行情接口与 WorkBuddy Cloud 云服务。所有内容仅供研究参考，不构成投资建议。

---

## 目录结构

```text
.
├── index.html              # 页面入口
├── app.js                  # 应用逻辑
├── styles.css              # 样式
├── echarts.min.js          # 本地 ECharts
├── sectors_snapshot.json   # 板块快照（接口失败时回退）
├── constituents_snapshot.json # 成分股快照（接口失败时回退）
├── config.example.js       # 云配置模板（提交到 GitHub）
├── config.js               # 本地真实配置（不提交）
├── schema.sql              # 云数据库建表与 RLS 脚本
├── start-local.bat         # Windows 一键启动
├── start-local.sh          # macOS / Linux 一键启动
└── .gitignore
```

---

## 朋友如何一键部署到本地

### 1. 克隆仓库

```bash
git clone https://github.com/<你的用户名>/<仓库名>.git
cd <仓库名>
```

### 2. 首次运行（会自动创建 config.js）

Windows 双击：

```text
start-local.bat
```

macOS / Linux：

```bash
bash start-local.sh
```

首次运行会复制 `config.example.js` 为 `config.js` 并打开编辑器。填写完成后再次运行脚本即可。

### 3. 填写自己的云配置

打开 `config.js`：

```js
window.APP_CONFIG = {
  endpoint: 'https://<你的应用域名>.app.workbuddy.host',
  oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
  publishableKey: 'wbpk_<替换为你的Key>'
};
```

获取方式：

1. 在 WorkBuddy Cloud 创建一个 Web 应用。
2. 复制应用的 `endpoint` 和 `publishableKey`。
3. 在应用的 OAuth Origin 白名单中加入：
   - `http://localhost:8080`
   - `http://localhost:3000`
4. 在应用的 SQL 编辑器中执行 `schema.sql`。

> 不能直接复用仓库作者的配置。云服务按应用和域名校验 Origin，localhost 不在白名单时登录、数据库和 AI 调用会失败。

### 4. 访问

- Python 启动：<http://localhost:8080>
- Node 启动：<http://localhost:3000>

---

## 作者如何发布到 GitHub

在 `ashare-desk` 目录执行：

```bash
git init -b main
git config user.name "你的GitHub用户名"
git config user.email "你的GitHub邮箱"

git add .
git commit -m "Initial commit: AI投研助手"

git remote add origin https://github.com/<你的用户名>/<仓库名>.git
git push -u origin main
```

GitHub 网页新建仓库时建议：

- 仓库名例如 `ai-research-assistant`
- 可设为 Private 或 Public
- 不要勾选 README / license，避免首次推送冲突

HTTPS 推送需要 Personal Access Token；也可以改用 SSH：

```bash
git remote set-url origin git@github.com:<你的用户名>/<仓库名>.git
git push -u origin main
```

---

## 数据与安全说明

- 行情来自腾讯 / 东方财富公开接口，接口不稳定时会自动回退到本地快照。
- `config.js` 含 `publishableKey`，已被 `.gitignore` 忽略，不会上传。
- `publishableKey` 是前端可发布 Key，不是数据库服务密钥；但仍建议每个使用者创建自己的云应用。
- `schema.sql` 中所有业务表均启用 RLS，用户只能访问 `owner_id` 属于自己的数据。
- 本项目不提供任何收益保证，不给出确定性涨跌预测。市场有风险，决策请独立判断。

---

## 常见问题

**Q：双击 `start-local.bat` 后提示填写配置？**  
A：这是首次运行引导。填写 `config.js` 后再次双击即可。

**Q：登录失败 / 数据库为空？**  
A：确认 `endpoint`、`publishableKey` 正确，且已在云端执行 `schema.sql`，并把 `http://localhost:8080` 加入 OAuth Origin。

**Q：行情加载失败？**  
A：项目内置了板块和成分股快照作为回退；实时行情依赖外部公开接口，网络受限时部分数据不可用。
