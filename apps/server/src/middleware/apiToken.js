const crypto = require('crypto');
const { isUserAllowed } = require('../services/userAccess');

/**
 * 校验 Token 所属用户状态（M-5 语义保留）
 * 多用户白名单准入：仅 allowed_users 中 status=approved 的用户 Token 有效
 * （userAccess 内置 30s 缓存，审批/拉黑后 invalidateUserAccess 立即生效）
 */
async function validateTokenUser(userId) {
  return isUserAllowed(userId);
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
