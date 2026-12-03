# Quark Kbot 协议笔记（抓包结论）

本文记录实现本插件时从本机夸克浏览器 / Kbot 前端抓到的真实行为。Kbot 没有公开
API，下面的接口、字段和事件名都可能随夸克版本变化；`scripts/` 下的抓包脚本可以
重新校准。

## 主机与路由

| 用途 | 地址 |
| --- | --- |
| Kbot 页面 | `https://kbot.quark.cn/work` |
| 登录窗口 | `uccd://browser.quark/main/renderer/member.html`（夸克内置会员中心） |
| Kbot 聊天后端 | `https://chat-quark2.qianwen.com/api/v2/chat` |
| 聊天历史 | `https://chat-api-quark2.qianwen.com/api/v1/history/sync` |
| 会员/额度 | `https://agent-member.quark.cn/api/v1/member` |
| Agent / LLM 配置 | `https://browser-agent-api.quark.cn` |
| Workspace | `https://workspace-res.quark.cn` |

在普通标签页里登录后，`/work` 会被前端路由到
`/quarkchat?work_storage=1&env=prod`，而 `/quarkchat` 只在夸克的特殊侧边栏宿主里
才有内容；普通标签页会白屏。插件因此拦截 `/quarkchat` 导航，把页面留在 `/work`。

## 为什么不能直接 HTTP 调

`/api/v2/chat` 的请求由夸克前端加签：

- URL 上带 `kps_wg`、`sign_wg`、`vcode`、`ut`、`bi`、`fr`、`kp`、`mt`、`pf`、`pr`、
  `ve`、`xs`、`timestamp`、`nonce`、`sign_type`、`sign`、`biz_id`、`fe_version`。
- 请求头可能带 `x-u-content-encoding: wg`，请求/响应体是 `wg` 编码。
- `sign/nonce` 由夸克内核的安全桥生成，`kps_wg/sign_wg` 来自
  `chrome.account` / 夸克公共参数。

因此插件不重放 HTTP，而是驱动页面自己的聊天控制器，让页面完成加签、发送和
解码。

## 页面里的聊天控制器

```js
const api = window.__qianwenChatAPI.sharedValues.chatAPI
// api.state           当前会话、登录状态、userInfo
// api.controller       createSession / switchSession / sendQuery / cancelQuery
// api.controller.ctx.eventBus   真正发 transport.rawMessage 的事件总线
```

`api.eventEmitter` 也有同名事件，但 `transport.rawMessage` 是从
`controller.ctx.eventBus` 发出的；订阅错对象会一条都收不到。

### 发送

```js
await controller.createSession()          // 新会话；切会话用 switchSession(id)
controller.sendQuery({
  model: "qwen3.8-flash",
  reqId: "magpie-...",
  cards: [{ content: "你好，只回复 ok", mimeType: "text/plain" }],
  enableSearch: false,
})
```

`sendQuery` 会立即返回（`sendResolved`），真正的流式内容通过事件持续到达。

### 事件

| 事件 | 载荷 | 说明 |
| --- | --- | --- |
| `transport.rawMessage` | `{ sessionId, reqId, data }` | `data` 是一帧 JSON（字符串） |
| `query.complete` | `{ requestId, sessionId, ... }` | 本轮结束 |
| `query.error` | `{ requestId, failType, message, ... }` | 失败/审核/网络错误 |
| `query.cancel` | | 取消 |

## 帧格式

`data` 解析后：

```json
{
  "error_msg": "",
  "error_code": 0,
  "data": {
    "messages": [
      {
        "mime_type": "multi_load/iframe",
        "status": "processing|complete",
        "content": "ok",
        "meta_data": {}
      }
    ]
  }
}
```

已观察到的 `mime_type`：

| mime_type | 含义 | 是否答案 |
| --- | --- | --- |
| `signal/post` | 意图/路由信号 | 否 |
| `bar/progress` | 进度条 | 否 |
| `bar/iframe` | 进度 UI | 否 |
| `bar/workflow` | Agent 工作流进度（`content` 是 `{title,body,status}`） | 否 |
| `paa/iframe` | 追问建议 | 否 |
| `multi_load/iframe` | 正文卡片 | 是（`content` 字符串） |

普通聊天示例（“你好，只回复 ok”）：

```
frame 0 signal/post        intent_content=闲聊-日常对话
frame 1 bar/progress       processing
frame 2 bar/iframe         complete
frame 3 multi_load/iframe  content="ok"   processing
frame 4 multi_load/iframe  content="ok"   complete
frame 5 bar/progress       complete
frame 6 paa/iframe         content=（空）
frame 7 （空 messages）
```

Agent 示例（“打开 example.com 并告诉我标题”）：

```
frame 0 signal/post        intent_content=其他-网页操作
frame 1 bar/workflow       processing
...
frame 6 bar/workflow       complete
        multi_load/iframe  content="\n\nExample Domain"
```

答案可能是增量，也可能是完整快照；插件对累计文本做 diff，只把新增后缀发给
Magpie。

## 异步 Agent 的轮询

Agent 任务（`qwen3p8-27b-browser-agent`）不总是走 `transport.rawMessage`。页面会：

1. 向 `POST https://chat-quark2.qianwen.com/api/v1/chat/snap` 发送任务请求
   （`req_id`、`messages`、`model`、`session_id`、`biz_id=ai_chat_v2`、
   `protocol_version=v2`），返回 `text/event-stream`。
2. 任务执行期间每约 10 秒请求一次 `POST /api/v1/chat/snap`，并用
   `GET https://chat-api-quark2.qianwen.com/api/v1/session/req/detail?biz_id=ai_chat_v2`
   拉取完整结果。
3. `session/req/detail` 的 `data.response_messages` 里是最终卡片，例如：

```json
{
  "mime_type": "multi_load/iframe",
  "status": "complete",
  "content": "\n\nExample Domain",
  "meta_data": { "multi_load": [] }
}
```

页面把结果写进 `chatAPI.state.chatRounds[].questions[].answers[].content`，但它
是一个 observable proxy：在页面里 `JSON.stringify(ans.content)` 能看到
`{ cards: [ { mimeType, content, metaData } ] }`，而 CDP `returnByValue` 直接返回
它只会得到 `{}`。插件因此在页面内把 `content` 序列化成 `contentJson` 再取回，
并且只拼接 `mimeType` 以 `multi_load/` 或 `answer` 开头的卡片；`bar/workflow`
的“理解需求/思考已完成”等进度卡片会被丢弃。

Agent 任务的答案还依赖页面自己的轮询（`isAsyncCard` / `isPolling`）。窗口被
最小化或被完全遮挡时，Chromium 会节流页面计时器，答案会一直停在
`status: "generating"`。插件因此调用 `Emulation.setFocusEmulationEnabled`、
`Page.setWebLifecycleState(active)`；无头模式下页面默认就是 active，但仍保留
这两个调用作为保险。

## 登录与 Cookie

登录走夸克内置的会员中心二维码窗口。登录成功后页面里可以读到：

```js
await chrome.account.getUserInfo({})
// data: { uId, nickname, security_mobile, avatar_url, utdId, kps_wg, sign_wg, ... }
await window.__QIANWEN_CHAT_SDK__.checkLogin()   // true
```

Web 侧关键 Cookie：

- `.quark.cn`：`__kuus`、`__uus`（HttpOnly 会话，插件持久化的核心）
- `kbot.quark.cn`：`b-user-id`
- `chat-api-quark2.qianwen.com`：`XSRF-TOKEN`
- `access-open.quark.cn`：`_UP_RI_`

插件持久化 Cookie 后，下次启动会打开一个新的夸克窗口并注入这些 Cookie，页面
仍能通过 `checkLogin()`，聊天可用。

## 两种会话能力差异

| 登录方式 | 普通聊天模型 | Kbot Agent |
| --- | --- | --- |
| 浏览器扫码登录（原生账号） | 可用 | 可用 |
| 粘贴/复用 Cookie（只有 Web Cookie） | 可用 | 返回 `[(login_card_1)]`，需要原生登录 |

Agent 授权依赖夸克原生账号（`chrome.account` / Agent consent），仅有 Web
Cookie 时服务端返回登录卡片。插件会把 `[(login_card_1)]` 转成明确的错误提示。

## 模型清单

来自夸克 `%LOCALAPPDATA%\Quark\User Data\cms_config` 的 Kbot `fallbackModels`：

| id | 名称 | 上下文 | 输出 | 多模态 | 推理 |
| --- | --- | --- | --- | --- | --- |
| `qwen3.8-flash` | Qwen3.8-Flash（默认） | 1,000,000 | 128,000 | 是 | 是 |
| `qwen3.8-max` | Qwen3.8-Max | 1,000,000 | 128,000 | 是 | 是 |
| `deepseek-v4-pro` | DeepSeek-V4-Pro | 1,000,000 | 384,000 | 否 | 是 |
| `deepseek-v4.1-flash-1017` | DeepSeek-V4.1-Flash | 1,000,000 | 128,000 | 否 | 是 |
| `glm-5.3` | GLM-5.3 | 1,000,000 | 131,000 | 是 | 是 |
| `kimi-k2.7-code` | Kimi-K2.7-Code | 256,000 | 96,000 | 否 | 是 |
| `MiniMax-M2.5` | MiniMax-M2.5 | 204,800 | 32,000 | 否 | 是 |
| `qwen3p8-27b-browser-agent` | Agent 模型 | — | — | — | — |

插件把 `qwen3p8-27b-browser-agent` 暴露为 `kbot-agent`。

## 直接 HTTP 探测与无头模式

为了判断能否完全脱离浏览器，做过以下探测：

| 请求 | 结果 |
| --- | --- |
| 只带 Cookie 请求 `/api/v2/chat` | `403 EX015 签名错误` |
| Cookie + `kps_wg`/`ut`/`mt`/`xs`（来自 `chrome.publicParamsPrivate.ucParams`）+ 有效签名 | `200 text/event-stream`，能正常返回答案 |
| 关闭浏览器后立刻用同一组参数 | 仍能 200（实测约 2 分钟内有效），之后轮换失效 |

也就是说：`ucParams` + 请求签名 + 有效 session 可以脱离页面直接调通，参数在浏览器
关闭后还能用一小段时间。签名的两个来源：

- `chrome.publicParamsPrivate.ucParams`：返回 `kp`（即 `kps_wg`）、`ut`、`mt`、
  `xs`（可当 `sign_wg`）、`bi`、`fr`、`pf`、`ve`。
- `chrome.quarkWirelessSecurityGuardPrivate.sign(text, "quark")`：JS 签名模块
  `43420` 的底层实现；`text = METHOD + path + 排序后的原始 query + MD5(body)`。
  注意 query 用**原始百分号编码值**参与签名（`+` 写作 `%2B`）。

这两个都是夸克内核的私有安全模块，Node 无法复刻。插件因此在需要时让夸克以
`--headless=new` 短时启动，从原生 API 取到 `ucParams` 和 `sign`，缓存后由
`lib/direct.mjs` 自己发请求；缓存过期（约 2 分钟）或收到 `403 EX01x` 时再启动一次。
平时不保留浏览器进程。调试时可设置 `QUARK_HEADLESS=0` 恢复可见窗口。

### Agent 任务的直接 HTTP 流程

Agent 模型（`kbot-agent` → `qwen3p8-27b-browser-agent`）是异步卡片，不能只靠
`/api/v2/chat` 的 SSE 等答案：

1. `POST /api/v2/chat`（签名，`scene=chat`、`scene_param=first_turn`）创建任务；
2. 轮询 `POST /api/v1/chat/snap`（签名，body 里带递增的 `snap_index=1,2,...`），
   每次返回一段 SSE 快照；快照里的 `multi_load/*` 消息就是当前答案（先流式增量，
   后完整快照）；
3. 兜底：`GET /api/v1/session/req/detail?biz_id=ai_chat_v2&session_id=...&req_id=...`
   的 `data.response_messages` 里有最终卡片。

`bar/workflow`、`signal/post` 只是进度/意图，不算答案。插件以快照里的
`multi_load/*` 文本为答案，`status=complete` 或连续两次内容不再增长即结束。

## 生图 / 视频

### 生图（可用，纯 Node 可调）

入口：`https://pages.quark.cn/r/ai-img-pc/pc/template`（搜索栏「AI 生图」）。

生成接口是**同步**的，直接返回图片地址：

```
POST https://workspace-pc.quark.cn/1/ai/image/query/function
body: {"query":"...","scene":"txt_to_image",
       "params":{"template_id":"","features":["default"],"size":"1:1","clarity":"high","num":4}}
```

签名（页面 bundle `623` 的逻辑）：

```
p       = `${METHOD}:${pathname}:${ut}:${biz_id}:${req_id}:${body}`
ai_ts   = Date.now().toString()
ai_sign = chrome.quarkWirelessSecurityGuardPrivate.sign(p, ai_ts)
```

query 还要带 `kps_wg`、`sign_wg`、`vcode`、`ut`、`ai_ts`、`ai_sign`、`biz_id=ai_image`、
`req_id`；headers 带 `x-u-kps-wg`、`x-u-sign-wg`、`x-u-vcode`。响应
`data.messages[].meta_data.images[]` 里是 `cdn_url` / `big_pic_cache` / `thumbnail_url`。
实测用插件的 `WsgSigner` 在纯 Node 里可以直接生成 4 张图。

### 视频（需要单独登录千问）

入口：`https://zaodian.quark.cn/r/ai-studio-pc/main/gen-video`，会重定向到
`https://create.qianwen.com/r/ai-studio-pc/main/gen?tab=video`（千问创作 AI Studio）。

- 模型：Wan 3.0 Prime，默认 720P / 16:9 / 5s；
- 模型清单来自 `https://create.qianwen.com/api/getUserCms`（`gen_image` / `gen_video` 场景）；
- 但 `GET https://create.qianwen.com/api/account/qianwen/userInfo` 对夸克登录态返回
  `NOT_LOGIN`，页面显示「立即登录」。也就是说**视频要单独登录千问账号**，夸克账号的
  Cookie / 原生登录不能直接用；当前插件账号没有千问登录，暂时无法调用。

## 抓包脚本

- `scripts/capture-kbot.mjs`：启动临时夸克配置并记录 `/api/` 请求。
- `scripts/recapture-api.mjs`：用已登录的原生配置重抓普通聊天 + Agent 的请求、
  `chat/snap` 轮询和 `session/req/detail` 响应。
- `scripts/cdp-work-poll.mjs`：留在 `/work`、发送一条消息并轮询原始帧。
- `scripts/analyze-raw.mjs`：解析抓到的帧，打印 mime_type 与正文。
- `scripts/dump-cookies.mjs`：从调试页面导出 Cookie。
- `scripts/test-session.mjs` / `scripts/test-loader.mjs`：不走 Magpie 直接验证会话和
  OpenAI 兼容层。
- `scripts/test-image-gen.mjs`：用插件签名器直接调生图接口，打印返回的图片地址。
