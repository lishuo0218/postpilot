const jwt = require('jsonwebtoken');
const { pool } = require('../config/database');

// 单用户模式（见 .env SINGLE_USER_ID）：本系统仅一人使用，
// 非 SINGLE_USER_ID 的账户一律拒绝（Cookie 认证总闸）
const SINGLE_USER_ID = parseInt(process.env.SINGLE_USER_ID || '1', 10);

// ====== OIDC Back-Channel Logout 会话撤销检查 ======
// 认证中心登出广播（logout_token 验签后）按 OP 会话 sid 写入 oidc_revoked_sids 表；
// 本地 JWT 内嵌同款 sid，命中即拒绝（存量无 sid 的 token 不查表，走自然过期）
const sidRevokedCache = new Map(); // sid -> { revoked, at }，30s 缓存降低 DB 压力
async function oidcSidRevoked(sid) {
  if (!sid) return false;
  const cached = sidRevokedCache.get(sid);
  if (cached && Date.now() - cached.at < 30000) return cached.revoked;
  let revoked = false;
  try {
    const [rows] = await pool.query(
      'SELECT 1 FROM oidc_revoked_sids WHERE sid = ? AND expires_at > NOW() LIMIT 1',
      [String(sid).slice(0, 64)]
    );
    revoked = rows.length > 0;
  } catch (err) {
    // 表缺失/库故障时放行：BCL 为增益能力，不阻断主链路
    revoked = false;
  }
  sidRevokedCache.set(sid, { revoked, at: Date.now() });
  return revoked;
}

// BCL 写表后调用：清除该 sid 的缓存，使撤销立即生效（无需等 30s 缓存过期）
function invalidateOidcSid(sid) {
  if (sid) sidRevokedCache.delete(sid);
}
const userStatusCache = new Map(); // userId -> { valid, expiresAt, reason }
const CACHE_TTL = 30 * 1000; // 30秒缓存

// 定期清理过期缓存（每5分钟）
setInterval(function () {
  const now = Date.now();
  for (const [key, data] of userStatusCache) {
    if (data.expiresAt < now) {
      userStatusCache.delete(key);
    }
  }
}, 5 * 60 * 1000);

/**
 * 校验用户状态（带缓存）
 * 旧 SSO /api/sso/validate 已随统一认证硬下线移除：本地 JWT 验签 + 单用户判定即有效，
 * 账户可用性由认证中心 OIDC 登录环节（角色配置/会话）前置保证
 * @param {number} userId
 * @returns {Promise<{ valid: boolean, reason?: string }>}
 */
async function validateUserStatus(userId, username) {
  const cacheKey = 'u:' + username;
  const now = Date.now();
  const cached = userStatusCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return { valid: cached.valid, reason: cached.reason };
  }

  const valid = parseInt(userId, 10) === SINGLE_USER_ID;
  userStatusCache.set(cacheKey, {
    valid: valid,
    reason: valid ? undefined : 'user_not_allowed',
    expiresAt: Date.now() + CACHE_TTL
  });
  return { valid: valid, reason: valid ? undefined : 'user_not_allowed' };
}

/**
 * 认证中间件
 * 本地验证JWT token有效性，同时向认证服务校验用户状态
 */
async function authMiddleware(req, res, next) {
  const token = req.cookies.token;

  if (!token) {
    return res.status(401).json({ error: '未登录，请先登录', code: 'NO_TOKEN' });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    if (decoded.type !== 'access') {
      return res.status(401).json({ error: '无效的令牌类型', code: 'INVALID_TOKEN_TYPE' });
    }

    // OIDC Back-Channel Logout 撤销检查：认证中心登出广播后命中撤销表即拒绝
    // （存量无 sid 的 token 不查表，走自然过期）
    if (decoded.sid && await oidcSidRevoked(decoded.sid)) {
      return res.status(401).json({ error: '登录会话已注销，请重新登录', code: 'TOKEN_REVOKED' });
    }

    // 单用户模式：仅允许唯一用户通过
    if (decoded.id !== SINGLE_USER_ID) {
      res.clearCookie('token', { path: '/' });
      res.clearCookie('refresh_token', { path: '/' });
      return res.status(401).json({ error: '本系统仅限管理员单人使用', code: 'USER_NOT_ALLOWED' });
    }

    // 向认证服务校验用户状态（带30秒缓存），替代本地users表查询
    const status = await validateUserStatus(decoded.id, decoded.username);
    if (!status.valid) {
      res.clearCookie('token', { path: '/' });
      res.clearCookie('refresh_token', { path: '/' });
      return res.status(401).json({
        error: status.reason === 'account_disabled' ? '账户已被禁用' :
               status.reason === 'session_invalid' ? '会话已失效，请重新登录' :
               status.reason === 'account_locked' ? '账户已被锁定' :
               '认证服务不可用，请稍后重试',
        code: status.reason === 'account_disabled' ? 'ACCOUNT_DISABLED' :
              status.reason === 'session_invalid' ? 'SESSION_INVALID' :
              status.reason === 'account_locked' ? 'ACCOUNT_LOCKED' :
              'AUTH_SERVICE_UNAVAILABLE'
      });
    }

    req.user = decoded;
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: '登录已过期，请重新登录', code: 'TOKEN_EXPIRED' });
    }
    return res.status(401).json({ error: '登录已过期，请重新登录', code: 'TOKEN_INVALID' });
  }
}

/**
 * 可选认证中间件
 */
function optionalAuth(req, res, next) {
  const token = req.cookies.token;

  if (!token) {
    return next();
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (decoded.type === 'access' && decoded.id === SINGLE_USER_ID) {
      req.user = decoded;
    }
  } catch (err) {
    // Token无效或过期，不设置req.user，但不阻止请求
  }
  next();
}

/**
 * 验证SSO token是否在认证服务中仍然有效
 * 【已废弃】旧 SSO 链路随统一认证硬下线移除，本函数不再被任何路由使用
 */
module.exports = { authMiddleware, optionalAuth, validateUserStatus, invalidateOidcSid, oidcSidRevoked };
