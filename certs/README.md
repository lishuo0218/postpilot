# mTLS 证书说明

> ⚠️ 本目录下的 `*.pem` / `*.srl` 文件（含私钥）**不入 Git 仓库**，已在 `.gitignore` 中排除。
> 普通单机部署（`MTLS_ENABLED=false` 或未生成证书的 `auto` 模式）**无需配置本目录**即可正常启动。

## 证书文件清单

仅当启用本地 mTLS 服务间 HTTPS 接口（默认端口 `2270`）时，才需要准备以下文件：

| 文件 | 说明 | 建议权限 |
|------|------|------|
| `ca-cert.pem` | CA 根证书 | `644` |
| `server-fullchain.pem` | 服务端证书链（服务端证书 + CA 证书） | `644` |
| `server-key.pem` | 服务端私钥 | `600` |
| `client-cert.pem` | 客户端证书（供调用方使用） | `644` |
| `client-key.pem` | 客户端私钥（供调用方使用） | `600` |

## 快速生成测试/自签证书

仓库提供了基于 OpenSSL 的一键生成脚本（已存在 `server-key.pem` 时会拒绝覆盖，避免误伤）：

```bash
npm run gen:certs
# 如需强制覆盖已有证书：
node server/scripts/generate-certs.js --force
```

生成后请配合 `.env` 配置：

```dotenv
MTLS_ENABLED=true
MTLS_CLIENT_USER_MAP=localhost:1
```

## 手动轮换证书命令参考

如需使用已有私有 CA 轮换服务端/客户端证书：

```bash
cd certs
openssl req -newkey rsa:2048 -nodes -keyout server-key.pem -out server.csr \
  -subj "/CN=localhost/O=PostPilot/C=CN"
openssl x509 -req -in server.csr -CA ca-cert.pem -CAkey /path/to/private/ca-key.pem \
  -CAcreateserial -out server-cert.pem -days 365
cat server-cert.pem ca-cert.pem > server-fullchain.pem

openssl req -newkey rsa:2048 -nodes -keyout client-key.pem -out client.csr \
  -subj "/CN=localhost/O=PostPilot/C=CN"
openssl x509 -req -in client.csr -CA ca-cert.pem -CAkey /path/to/private/ca-key.pem \
  -CAcreateserial -out client-cert.pem -days 365
```

## 验证与安全注意

- 生产环境建议将 `ca-key.pem` 移出应用目录，保存在仅管理员可读的离线位置。
- `unifiedAuth` 会强制校验 `socket.authorized === true` 且检查证书 `CN` 是否在 `MTLS_CLIENT_USER_MAP` 中。
- 轮换证书并重启服务后，可运行以下命令验证：

```bash
node server/scripts/test_mtls.js
```
