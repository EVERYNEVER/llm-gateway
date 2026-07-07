# LLM Gateway

统一大模型 API 网关，部署在 Cloudflare Pages 上。

兼容 OpenAI API 格式，根据 `model` 字段自动路由到不同提供商（OpenAI / Anthropic / 自定义），支持流式和非流式响应。

---

## 目录

- [架构](#架构)
- [快速开始](#快速开始)
- [部署](#部署)
- [配置](#配置)
- [API 文档](#api-文档)
- [管理后台](#管理后台)
- [自定义模型](#自定义模型)
- [客户端使用](#客户端使用)
- [项目结构](#项目结构)
- [环境变量参考](#环境变量参考)
- [常见问题](#常见问题)

---

## 架构

```
客户端 (OpenAI SDK / cURL)
        │
        ▼
Cloudflare Pages (边缘节点)
  ├── Static Assets (public/)
  │     └── index.html  — 状态页
  │     └── admin/index.html — 管理后台
  │
  └── Functions (functions/)
        ├── _middleware.js    — CORS + 全局错误处理
        ├── _config.js        — 共享配置、模型路由、工具函数
        │
        ├── api/
        │     └── status.js   — GET /api/status 健康检查
        │
        └── v1/
              ├── models.js   — GET /v1/models 模型列表
              │
              └── chat/
                    └── completions.js — POST /v1/chat/completions
                              │
                              ├── OpenAI (api.openai.com)
                              └── Anthropic (api.anthropic.com)
                                    └── 自动格式转换，返回 OpenAI 兼容格式
```

所有函数入口调用 `loadMergedEnv()`，自动合并环境变量与 KV 运行时配置（KV 值优先），修改配置无需重新部署。

**流式转换：** 对于 Anthropic 模型的流式响应，网关实时将 Anthropic SSE 事件（`message_start`、`content_block_delta`、`message_delta` 等）转换为 OpenAI SSE 格式，客户端使用 OpenAI SDK 即可消费 Anthropic 流式结果。

---

## 快速开始

```bash
# 克隆项目
cd llm-gateway

# 安装依赖
npm install

# 本地开发（需要先有 API Key）
npx wrangler pages dev public \
  --binding OPENAI_API_KEY=sk-your-key \
  --binding ANTHROPIC_API_KEY=sk-ant-your-key \
  --binding GATEWAY_KEY=my-gateway-key \
  --binding ADMIN_PASSWORD=admin \
  --kv GATEWAY_CONFIG

# 测试
curl http://localhost:8788/v1/chat/completions \
  -H "Authorization: Bearer my-gateway-key" \
  -H "Content-Type: application/json" \
  -d '{"model":"gpt-4o-mini","messages":[{"role":"user","content":"你好"}]}'
```

---

## 部署

### 1. 初始化

```bash
# 登录 Cloudflare（首次需要浏览器授权）
npx wrangler login

# 创建 KV 命名空间（用于运行时配置持久化）
npx wrangler kv namespace create GATEWAY_CONFIG
# → 输出: 🌀  Created namespace with id "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
```

### 2. 部署到 Pages

```bash
npx wrangler pages deploy public
```

首次部署后输出：

```
✨ Deployment complete! Take a peek at: https://xxxx-xxxxx.pages.dev
```

### 3. 绑定 KV 命名空间

在 Cloudflare Dashboard → **Workers & Pages** → 选择刚部署的项目 → **Settings → Functions → KV namespace bindings**，点击 **Add binding**：

| 字段 | 值 |
|------|-----|
| Variable name | `GATEWAY_CONFIG` |
| KV namespace | 选择刚创建的命名空间 |

### 4. 设置环境变量 (Secret)

```bash
# 必填（至少一个）
npx wrangler pages secret put OPENAI_API_KEY
npx wrangler pages secret put ANTHROPIC_API_KEY

# 推荐
npx wrangler pages secret put GATEWAY_KEY      # 网关认证密钥
npx wrangler pages secret put ADMIN_PASSWORD   # 管理后台密码
```

### 5. 验证

```bash
# 健康检查
curl https://你的项目名.pages.dev/api/status

# 可用模型
curl https://你的项目名.pages.dev/v1/models

# 聊天（需替换 GATEWAY_KEY）
curl https://你的项目名.pages.dev/v1/chat/completions \
  -H "Authorization: Bearer 你的GATEWAY_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"gpt-4o-mini","messages":[{"role":"user","content":"你好"}]}'
```

---

## 手动上传部署（无 CLI 环境）

如果无法使用 `wrangler` CLI，可通过 Cloudflare Dashboard 手动上传部署。

### 1. 创建 Pages 项目

登录 Cloudflare Dashboard → **Workers & Pages** → **Create application** → **Pages** → **Upload assets**。

### 2. 上传静态文件

将 `public/` 目录下的文件直接上传：

| 本地文件 | 上传路径 |
|----------|----------|
| `public/index.html` | `/index.html` |
| `public/admin/index.html` | `/admin/index.html` |

### 3. 上传 Functions

在项目 **Settings → Functions** 中，确保 **Functions configuration** 已启用。然后将 `functions/` 目录下的文件逐一上传到 Pages Functions：

| 本地文件 | Functions 路径 |
|----------|----------------|
| `functions/_routes.json` | `/functions/_routes.json` |
| `functions/_config.js` | `/functions/_config.js` |
| `functions/_middleware.js` | `/functions/_middleware.js` |
| `functions/api/status.js` | `/functions/api/status.js` |
| `functions/v1/models.js` | `/functions/v1/models.js` |
| `functions/v1/chat/completions.js` | `/functions/v1/chat/completions.js` |
| `functions/admin/_middleware.js` | `/functions/admin/_middleware.js` |
| `functions/admin/config.js` | `/functions/admin/config.js` |

> **注意：** Cloudflare Dashboard 目前不支持批量上传 Functions 文件，每个文件需手动添加。首次上传可逐个创建。后续更新可通过 Dashboard 的 **Functions → File upload** 替换。

### 4. 绑定 KV 命名空间

进入项目 **Settings → Functions → KV namespace bindings** → **Add binding**：

| 字段 | 值 |
|------|-----|
| Variable name | `GATEWAY_CONFIG` |
| KV namespace | 选择或新建命名空间 |

如果还没有 KV 命名空间，先在 Dashboard 的 **Workers & Pages → KV** 创建一个。

### 5. 设置环境变量

进入项目 **Settings → Environment variables** → **Add variable**（敏感值勾选 **Encrypt**）：

| 变量名 | 说明 |
|--------|------|
| `OPENAI_API_KEY` | OpenAI API 密钥（二选一） |
| `ANTHROPIC_API_KEY` | Anthropic API 密钥（二选一） |
| `GATEWAY_KEY` | 网关认证密钥（推荐） |
| `ADMIN_PASSWORD` | 管理后台密码（推荐） |

### 6. 重新部署

每次修改代码后，在 **Deployments** 页面或通过 **Functions → File upload** 重新上传更新文件，Cloudflare 会自动触发部署。

## 配置

### 配置优先级

```
KV 运行时配置（最高优先级，管理后台写入）
        ↑ 覆盖
环境变量（Secret，Dashboard 或 CLI 设置）
        ↑ 覆盖
内置默认值（BUILTIN_MODELS）
```

两套配置方式：

**方式 A — 环境变量（静态）**：通过 `wrangler pages secret put` 或 Dashboard 设置，修改后需重新部署才能生效。

**方式 B — KV 运行时配置（动态）**：通过管理后台 Web 页面修改，保存后立即生效，无需重新部署。KV 值会覆盖同名的环境变量。

---

## API 文档

### `GET /v1/models`

列出可用模型（自动过滤未配置 API Key 的提供商）。

```json
{
  "object": "list",
  "data": [
    { "id": "gpt-4o-mini", "object": "model", "created": 1700000001, "owned_by": "openai" },
    { "id": "claude-3-5-sonnet", "object": "model", "created": 1700000007, "owned_by": "anthropic" }
  ]
}
```

### `POST /v1/chat/completions`

兼容 OpenAI Chat Completions API 格式。根据 `model` 字段自动路由。

**请求头：**

| 头 | 值 | 说明 |
|-----|-----|------|
| `Authorization` | `Bearer <GATEWAY_KEY>` | 网关认证（如已配置 `GATEWAY_KEY`） |
| `Content-Type` | `application/json` | |

**请求体：**

```json
{
  "model": "gpt-4o-mini",
  "messages": [{"role": "user", "content": "你好"}],
  "temperature": 0.7,
  "max_tokens": 1000,
  "stream": false
}
```

**响应（OpenAI 兼容格式）：**

```json
{
  "id": "chatcmpl-xxx",
  "object": "chat.completion",
  "created": 1700000000,
  "model": "gpt-4o-mini",
  "choices": [{
    "index": 0,
    "message": {
      "role": "assistant",
      "content": "你好！有什么可以帮助你的？"
    },
    "finish_reason": "stop"
  }],
  "usage": {
    "prompt_tokens": 10,
    "completion_tokens": 15,
    "total_tokens": 25
  }
}
```

**流式响应：** 设置 `"stream": true`，返回 `text/event-stream`（Server-Sent Events），格式与 OpenAI 完全一致。Anthropic 模型的流式响应也会实时转换为 OpenAI SSE 格式，客户端无需区分提供商。

**Anthropic 模型：** 网关自动将请求转换为 Anthropic 格式，并将响应转回 OpenAI 兼容格式。支持：
- `text`、`image`（URL/base64）和 `tool_use` 内容块
- 完整的 `tool_calls` ↔ `tool_use` 双向转换
- `tool` 角色消息 ↔ `tool_result` 内容块转换
- `tools` 和 `tool_choice` 参数
- 流式与非流式响应

### `GET /api/status`

```json
{
  "status": "ok",
  "providers": ["openai", "anthropic"],
  "modelCount": 11,
  "timestamp": "2026-07-08T03:00:00.000Z"
}
```

---

## 管理后台

访问 `https://你的项目名.pages.dev/admin/`

管理后台需输入 `ADMIN_PASSWORD` 登录（如配置了该环境变量）。登录后 24 小时内免登录。

**功能：**

- 在线修改 OpenAI / Anthropic API Key
- 设置网关认证密钥（`GATEWAY_KEY`）
- 修改管理员密码（`ADMIN_PASSWORD`）
- 添加/编辑自定义模型（`EXTRA_MODELS`）
- 查看当前环境变量配置（只读）
- 清除 KV 配置，恢复使用环境变量

---

## 自定义模型

通过 `EXTRA_MODELS` 环境变量或管理后台添加自定义大模型提供商（如 DeepSeek、通义千问、本地部署的模型等）。

### 格式

```
模型名=API基础地址=环境变量名,模型名2=API基础地址2=环境变量名2
```

每项三个字段，用 `=` 分隔：

| 字段 | 说明 | 示例 |
|------|------|------|
| 模型名 | 客户端 `model` 参数使用的名称 | `deepseek-chat` |
| API基础地址 | 提供商 API 的 base URL | `https://api.deepseek.com/v1` |
| 环境变量名 | 存放该 API Key 的变量名 | `DEEPSEEK_KEY` |

### 示例

添加 DeepSeek 和通义千问：

```
deepseek-chat=https://api.deepseek.com/v1=DEEPSEEK_KEY,qwen-max=https://dashscope.aliyuncs.com/compatible-mode/v1=QWEN_KEY
```

然后设置对应的环境变量：

```bash
npx wrangler pages secret put DEEPSEEK_KEY
npx wrangler pages secret put QWEN_KEY
```

或在管理后台中直接填写 `DEEPSEEK_KEY` 和 `QWEN_KEY` 的值。

客户端调用：

```python
from openai import OpenAI
client = OpenAI(base_url="https://你的项目名.pages.dev/v1", api_key="你的GATEWAY_KEY")
response = client.chat.completions.create(model="deepseek-chat", messages=[...])
```

---

## 客户端使用

### Python (openai 库)

```python
from openai import OpenAI

client = OpenAI(
    base_url="https://你的项目名.pages.dev/v1",
    api_key="你的GATEWAY_KEY"   # 没设 GATEWAY_KEY 可省略
)

# 非流式
resp = client.chat.completions.create(
    model="gpt-4o-mini",
    messages=[{"role": "user", "content": "你好"}]
)
print(resp.choices[0].message.content)

# 流式
stream = client.chat.completions.create(
    model="gpt-4o-mini",
    messages=[{"role": "user", "content": "数到5"}],
    stream=True
)
for chunk in stream:
    print(chunk.choices[0].delta.content or "", end="")

# 使用 Claude 模型（自动格式转换）
resp = client.chat.completions.create(
    model="claude-3-5-sonnet",
    messages=[{"role": "user", "content": "写一首诗"}]
)
```

### JavaScript

```js
const resp = await fetch("https://你的项目名.pages.dev/v1/chat/completions", {
  method: "POST",
  headers: {
    "Authorization": "Bearer 你的GATEWAY_KEY",
    "Content-Type": "application/json"
  },
  body: JSON.stringify({
    model: "claude-4-sonnet",
    messages: [{ role: "user", content: "Hello" }]
  })
});
const data = await resp.json();
console.log(data.choices[0].message.content);
```

### cURL

```bash
# 非流式
curl https://你的项目名.pages.dev/v1/chat/completions \
  -H "Authorization: Bearer 你的GATEWAY_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"gpt-4o-mini","messages":[{"role":"user","content":"你好"}]}'

# 流式
curl https://你的项目名.pages.dev/v1/chat/completions \
  -H "Authorization: Bearer 你的GATEWAY_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"claude-3-5-sonnet","messages":[{"role":"user","content":"Hello"}],"stream":true}'
```

---

## 项目结构

```
llm-gateway/
├── public/                          # 静态资源
│   ├── index.html                   # 首页（状态展示 + API 说明）
│   └── admin/
│       └── index.html               # 管理后台 SPA
│
├── functions/                       # Edge Functions
│   ├── _config.js                   # 共享模块：模型定义、KV 合并、工具函数（无模块级缓存）
│   ├── _middleware.js               # CORS + 全局错误处理
│   ├── _routes.json                 # 路由规则
│   │
│   ├── admin/
│   │   ├── _middleware.js           # 管理后台认证（ADMIN_PASSWORD，通过 loadMergedEnv 读取）
│   │   └── config.js                # GET/POST /admin/config 读写 KV 配置
│   │
│   ├── api/
│   │   └── status.js                # GET /api/status 健康检查
│   │
│   └── v1/
│       ├── models.js                # GET /v1/models 模型列表
│       └── chat/
│           └── completions.js       # POST /v1/chat/completions 核心代理
│
├── package.json
└── README.md
```

### 关键设计决策

| 决策 | 说明 |
|------|------|
| **ES Modules** | 所有函数使用 `export/import` 语法，共享 `_config.js` 模块 |
| **KV 优先配置** | `loadMergedEnv()` 在请求入口合并 KV 与环境变量，KV 值覆盖同名 env |
| **类型路由** | `provider.type` 字段（`openai` / `anthropic` / `custom`）决定路由，避免字符串匹配误判 |
| **Anthropic 格式转换** | 完整的请求/响应双向转换（OpenAI ↔ Anthropic）：消息/工具调用/图片/流式 SSE，客户端只需一套 API |
| **流式转换** | Anthropic 流式 SSE 实时转换为 OpenAI SSE 格式（`text_delta`/`input_json_delta`→OpenAI chunk），非简单透传 |
| **安全** | 请求体 1MB 限制、fetch 25s 超时、管理 API 密钥脱敏、密码认证 cookie（含 Secure 标志）、CORS 全覆盖 |
| **配置合并** | `loadMergedEnv()` 在每次请求时合并环境变量与 KV 运行时配置，无模块级跨请求缓存污染 |

---

## 环境变量参考

| 变量名 | 必填 | 说明 |
|--------|------|------|
| `OPENAI_API_KEY` | 二选一 | OpenAI API 密钥 |
| `ANTHROPIC_API_KEY` | 二选一 | Anthropic API 密钥 |
| `GATEWAY_KEY` | 推荐 | 客户端调用网关时的认证密钥。设 `off` 或留空关闭认证 |
| `ADMIN_PASSWORD` | 推荐 | 管理后台登录密码 |
| `EXTRA_MODELS` | 可选 | 自定义模型列表（格式见"自定义模型"章节） |
| `CUSTOM_API_KEY` | 可选 | 自定义模型默认 API Key（`EXTRA_MODELS` 中未指定环境变量名时使用） |

所有变量均可通过环境变量（静态）或管理后台（动态 KV）设置。

> **安全说明：** 管理后台 API 的 `env` 返回中对 API 密钥和密码字段做脱敏处理（显示前 4 位 + `••••` + 后 4 位），但 `runtime` 返回中保存完整的用户输入值（用于表单回填）。两者均需管理员认证后访问。

---

## 常见问题

### 调用返回 401

检查 `GATEWAY_KEY` 是否已设置，以及请求头 `Authorization: Bearer <值>` 是否正确。

### 调用返回 "不支持的模型"

检查 `model` 字段拼写是否正确。如使用自定义模型，检查 `EXTRA_MODELS` 格式和对应的 API Key 环境变量。

### Anthropic 模型调用失败

确认 `ANTHROPIC_API_KEY` 已设置且有效。网关自动完成 OpenAI ↔ Anthropic 格式转换（含 tool_calls、tool_result、图片等），如仍失败可检查上游 Anthropic API 返回的错误详情。

### 管理后台无法保存

确认已在 Cloudflare Dashboard 中绑定 `GATEWAY_CONFIG` KV 命名空间。健康检查 `/api/status` 不返回 `providers` 列表也可能表明 KV 未配置。

### 流式响应卡住或中断

上游 API 超时或网络问题。网关设置了 25s fetch 超时，长时间无响应的流会断开。检查上游服务状态。如使用 Anthropic 模型，确认新版网关已启用 SSE 格式转换（旧版直接透传 Anthropic 原始事件，新版会转换为 OpenAI 格式）。

### 如何更新代码后重新部署

```bash
npx wrangler pages deploy public
```

环境变量和 KV 配置不受影响。
