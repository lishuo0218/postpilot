# mTLS 证书说明

> ⚠️ 本目录下的 `*.pem` / `*.srl` 文件（含私钥）**不入 git 仓库**，已在 `.gitignore` 中排除。本目录仅提交本说明文档。新环境部署时请自行按下方「证书轮换」章节生成证书。

## 证书文件清单

| 文件 | 说明 | 权限 |
|------|------|------|
| `ca-cert.pem` | CA 根证书 | 644 (公开) |
| `ca-key.pem` | CA 私钥 | **已移出本目录**，见下方说明 |
| `server-cert.pem` | post.lishuo.top 服务端证书 | 644 (公开) |
| `server-key.pem` | post.lishuo.top 服务端私钥 | 600 (仅所有者) |
| `client-cert.pem` | lishuo.top 客户端证书 | 644 (公开) |
| `client-key.pem` | lishuo.top 客户端私钥 | 600 (仅所有者) |

## 证书信息

- **CA**: CN=lishuo.internal, O=lishuo.top
- **服务端**: CN=post.lishuo.top, O=lishuo.top
- **客户端**: CN=lishuo.top, O=lishuo.top
- **有效期**: 365 天
- **SAN**: DNS:localhost, IP:127.0.0.1

## 使用说明

### post.lishuo.top (服务端)

证书已自动加载，服务启动时会同时监听:
- HTTP 端口 (默认 2269): 原有 Web 服务
- HTTPS 端口 (默认 2270): mTLS 服务间调用 (仅 127.0.0.1)

### lishuo.top (客户端)

客户端证书已复制到 `/www/wwwroot/lishuo.top/certs/`

服务会自动检测证书并使用 mTLS 连接，如果证书不存在则回退到 API Token 模式。

## 证书轮换

证书到期前 30 天需要轮换:

```bash
# 重新生成服务端证书
# 注意：CA 私钥已移出 webroot（/root/ca-private/ca-key.pem，仅 root 可读）
cd /www/wwwroot/post.lishuo.top/certs
openssl req -newkey rsa:2048 -nodes -keyout server-key.pem -out server-csr.pem \
  -subj "/CN=post.lishuo.top/O=lishuo.top/C=CN"
openssl x509 -req -in server-csr.pem -CA ca-cert.pem -CAkey /root/ca-private/ca-key.pem \
  -CAcreateserial -out server-cert.pem -days 365

# 重新生成客户端证书
openssl req -newkey rsa:2048 -nodes -keyout client-key.pem -out client-csr.pem \
  -subj "/CN=lishuo.top/O=lishuo.top/C=CN"
openssl x509 -req -in client-csr.pem -CA ca-cert.pem -CAkey /root/ca-private/ca-key.pem \
  -CAcreateserial -out client-cert.pem -days 365

# 重启服务
pm2 restart all
```

## 安全注意事项

⚠️ **重要**: 
- CA 私钥 (`ca-key.pem`) **已移至 `/root/ca-private/`（目录 700，仅 root 可读），不随 webroot 部署/备份**；
  如需更高强度保障，建议额外拷贝至离线介质（加密 U 盘/密码管理器附件）并从服务器删除
- 客户端私钥 (`client-key.pem`) 不应外传
- 定期检查证书有效期
- 本项目认证链路依赖 CA 链校验（`unifiedAuth` 要求 `socket.authorized === true`），
  轮换 CA 或客户端证书后务必运行 `node server/scripts/test_mtls.js` 回归验证
