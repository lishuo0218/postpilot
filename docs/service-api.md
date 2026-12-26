# 个人邮局 Service API 文档

本文档描述个人邮局提供的服务间调用 API，供外部应用（如朔光与墨）通过 API Token 调用邮局功能。

## 认证方式

所有 Service API 请求均需在请求头中携带 API Token：

```
X-API-Token: 你的Token
```

Token 在邮局「API Token 管理」页面创建，仅在创建时显示一次明文，请妥善保存。

### 认证错误码

| HTTP 状态码 | 错误码 | 说明 |
|------------|--------|------|
| 401 | `NO_API_TOKEN` | 请求头中未携带 Token |
| 401 | `INVALID_API_TOKEN` | Token 无效、已禁用或已过期 |

---

## 接口列表

- [POST /api/service/send](#post-apiservicesend) — 发送邮件
- [GET /api/service/smtp-configs](#get-apiservicesmtp-configs) — 获取 SMTP 配置列表
- [GET /api/service/templates](#get-apiservicetemplates) — 获取邮件模板列表
- [POST /api/service/templates](#post-apiservicetemplates) — 创建邮件模板

---

## POST /api/service/send

发送邮件。支持 HTML 和纯文本两种格式，可指定发件人名称和回复地址。

### 请求参数

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `to` | `string` \| `string[]` | 是 | 收件人邮箱地址 |
| `subject` | `string` | 是 | 邮件主题 |
| `html` | `string` | 否* | HTML 邮件内容（`html` 和 `text` 至少填一个） |
| `text` | `string` | 否* | 纯文本邮件内容 |
| `cc` | `string` \| `string[]` | 否 | 抄送 |
| `bcc` | `string` \| `string[]` | 否 | 密送 |
| `smtpConfigId` | `number` | 否 | 指定 SMTP 配置 ID，不指定则使用默认配置 |
| `fromName` | `string` | 否 | 发件人名称，不指定则使用 SMTP 配置中的 `sender_name` |
| `replyTo` | `string` | 否 | 回复地址，收件人回复邮件时会发送到此地址 |
| `attachments` | `array` | 否 | 附件列表（最多 5 个，Base64 解码后总大小不超过 5MB），每项包含 `filename`（必填）、`content`（必填，Base64）、`contentType`（可选）、`encoding`（可选，默认 `base64`）。附件不会写入 `email_logs` 发送记录表 |

### 请求示例

```bash
curl -X POST https://your-domain/api/service/send \
  -H "Content-Type: application/json" \
  -H "X-API-Token: pt_your_token_here" \
  -d '{
    "to": ["user1@example.com", "user2@example.com"],
    "subject": "会议通知",
    "html": "<h1>会议通知</h1><p>明天下午3点开会</p>",
    "cc": "boss@example.com",
    "fromName": "朔光与墨",
    "replyTo": "reply@example.com"
  }'
```

### 成功响应

```json
{
  "success": true,
  "message": "邮件发送完成",
  "data": {
    "batchId": "550e8400-e29b-41d4-a716-446655440000",
    "sent": 2,
    "failed": 0
  }
}
```

### 部分失败响应

当部分收件人发送失败时，仍返回 HTTP 200，通过 `failed` 和 `errors` 字段指示失败详情：

```json
{
  "success": true,
  "message": "邮件发送完成",
  "data": {
    "batchId": "550e8400-e29b-41d4-a716-446655440000",
    "sent": 1,
    "failed": 1,
    "errors": [
      {
        "email": "invalid@example.com",
        "error": "Connection timeout"
      }
    ]
  }
}
```

### 错误响应

| HTTP 状态码 | 错误信息 | 说明 |
|------------|---------|------|
| 400 | 收件人不能为空 | 未传 `to` 参数 |
| 400 | 邮件主题不能为空 | 未传 `subject` 参数 |
| 400 | 邮件内容不能为空 | `html` 和 `text` 均未传 |
| 400 | 未找到默认SMTP配置 | 未指定 `smtpConfigId` 且用户没有默认 SMTP 配置 |
| 404 | SMTP配置不存在 | 指定的 `smtpConfigId` 不存在或不属于当前用户 |
| 500 | 邮件发送失败: ... | 服务器内部错误 |

---

## GET /api/service/smtp-configs

获取当前用户可用的 SMTP 配置列表（不含密码），用于在调用发送接口前选择 SMTP 配置。

### 请求示例

```bash
curl https://your-domain/api/service/smtp-configs \
  -H "X-API-Token: pt_your_token_here"
```

### 成功响应

```json
{
  "success": true,
  "data": [
    {
      "id": 1,
      "name": "主邮箱",
      "host": "smtp.example.com",
      "port": 465,
      "username": "me@example.com",
      "sender_name": "朔光与墨",
      "secure": 1,
      "is_default": 1
    }
  ]
}
```

### 响应字段说明

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | `number` | SMTP 配置 ID，可作为 `smtpConfigId` 传给发送接口 |
| `name` | `string` | 配置名称 |
| `host` | `string` | SMTP 服务器地址 |
| `port` | `number` | SMTP 服务器端口 |
| `username` | `string` | 登录邮箱地址 |
| `sender_name` | `string` \| `null` | 默认发件人名称 |
| `secure` | `number` | 是否使用 SSL（1=是，0=否） |
| `is_default` | `number` | 是否为默认配置（1=是，0=否） |

---

## GET /api/service/templates

获取当前用户的邮件模板列表。

### 请求示例

```bash
curl https://your-domain/api/service/templates \
  -H "X-API-Token: pt_your_token_here"
```

### 成功响应

```json
{
  "success": true,
  "data": [
    {
      "id": 1,
      "name": "欢迎邮件",
      "subject": "欢迎加入",
      "html_content": "<h1>欢迎</h1><p>你好，{{recipient_name}}</p>"
    }
  ]
}
```

### 响应字段说明

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | `number` | 模板 ID |
| `name` | `string` | 模板名称 |
| `subject` | `string` \| `null` | 默认邮件主题 |
| `html_content` | `string` | 模板 HTML 内容，支持 `{{recipient_name}}` 变量 |

---

## POST /api/service/templates

创建邮件模板。

### 请求参数

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `name` | `string` | 是 | 模板名称 |
| `htmlContent` | `string` | 是 | 模板 HTML 内容，支持 `{{recipient_name}}` 变量 |
| `subject` | `string` | 否 | 默认邮件主题 |

### 请求示例

```bash
curl -X POST https://your-domain/api/service/templates \
  -H "Content-Type: application/json" \
  -H "X-API-Token: pt_your_token_here" \
  -d '{
    "name": "通知模板",
    "subject": "系统通知",
    "htmlContent": "<p>你好，{{recipient_name}}</p><p>这是一条通知</p>"
  }'
```

### 成功响应

```json
{
  "success": true,
  "message": "模板创建成功",
  "data": {
    "id": 2
  }
}
```

### 错误响应

| HTTP 状态码 | 错误信息 | 说明 |
|------------|---------|------|
| 400 | 模板名称和内容不能为空 | `name` 或 `htmlContent` 未传 |

---

## 通用说明

### fromName 优先级

发送邮件时，发件人名称的确定逻辑如下：

1. 如果请求中传了 `fromName`，使用 `fromName`
2. 否则使用 SMTP 配置中的 `sender_name`
3. 如果都没有，使用 SMTP 登录邮箱地址

最终发件人格式为：`"发件人名称" <邮箱地址>`

### replyTo 说明

- 设置 `replyTo` 后，收件人点击「回复」时，邮件会发送到 `replyTo` 指定的地址，而非发件人邮箱
- 未设置 `replyTo` 时，收件人回复邮件会发送到 SMTP 配置的登录邮箱

### 收件人格式

`to`、`cc`、`bcc` 参数均支持以下两种格式：

```json
"to": "single@example.com"
```

```json
"to": ["user1@example.com", "user2@example.com"]
```

### 发送日志

通过 Service API 发送的邮件，在邮局的发送记录中来源标记为 `api`，可在「发送记录」页面查看。
