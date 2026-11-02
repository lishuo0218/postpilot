const crypto = require('crypto');

// Token 所属用户状态缓存（userId -> { valid, expiresAt }），避免每次服务间调用都打认证中心
const tokenUserStatusCache = new Map();
const TOKEN_USER_CACHE_TTL = 60 * 1000; // 1分钟

setInterval(function () {
  const now = Date.now();
  for (const [key, data] of tokenUserStatusCache) {
    if (data.expiresAt < now) {
      tokenUserStatusCache.delete(key);
    }
  }
}, 5 * 60 * 1000);

/**
 * 校验 Token 所属用户状态（M-5 语义保留）
 * 旧 SSO /api/sso/validate 已随统一认证硬下线移除：本地 JWT 验签 + 单用户判定即有效，
 * 用户可用性由认证中心 OIDC 登录环节（角色配置/会话）前置保证
 */
async function validateTokenUser(userId) {
  const cached = tokenUserStatusCache.get(userId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.valid;
  }
  const singleUserId = parseInt(process.env.SINGLE_USER_ID || '1', 10);
  const valid = parseInt(userId, 10) === singleUserId;
  if (valid) {
    tokenUserStatusCache.set(userId, { valid: true, expiresAt: Date.now() + TOKEN_USER_CACHE_TTL });
  }
  return valid;
}

/**
 * 生成 Token 哈希值（用于存储比对）
 */
function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * 生成新的 API Token 明文（用于返回给创建者）
 */
function generateToken() {
  const bytes = crypto.randomBytes(32);
  return 'pt_' + bytes.toString('base64url').replace(/=/g, '');
}

// L-5：apiTokenMiddleware 已删除 —— 全仓库无挂载点（服务间认证统一走 unifiedAuth），
// 其 mTLS 分支缺少 socket.authorized 校验，保留会被未来复用重新引入伪造风险
module.exports = { generateToken, hashToken, validateTokenUser };
