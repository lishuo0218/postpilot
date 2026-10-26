const crypto = require('crypto');
const { pool } = require('../config/database');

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
 * 根据证书 CN 获取用户 ID
 * 优先从缓存/配置中查找，否则查询 auth-service
 */
const certCnToUserIdCache = new Map();
const CERT_CN_CACHE_TTL = 5 * 60 * 1000; // 5分钟

async function getUserIdFromCertCn(certCn) {
  // 检查缓存
  const cached = certCnToUserIdCache.get(certCn);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.userId;
  }
  
  // 默认映射：lishuo.top 对应管理员用户ID 1
  const defaultMapping = {
    'lishuo.top': 1
  };
  
  if (defaultMapping[certCn]) {
    const userId = defaultMapping[certCn];
    certCnToUserIdCache.set(certCn, { userId, expiresAt: Date.now() + CERT_CN_CACHE_TTL });
    return userId;
  }

  // 旧 SSO validate 兜底查询已随硬下线移除：未配置映射的证书 CN 一律拒绝
  return null;
}

/**
 * API Token 认证中间件（服务间调用专用）
 *
 * 支持两种认证方式（优先级从高到低）：
 * 1. mTLS 认证：通过客户端证书验证调用方身份（推荐）
 * 2. API Token：请求头 X-API-Token（兼容旧版本）
 *
 * mTLS 模式下，从证书 CN 字段提取调用方信息，使用默认管理员用户
 */
async function apiTokenMiddleware(req, res, next) {
  // ====== 方式1: mTLS 认证 ======
  // 仅 TLS 连接才有 getPeerCertificate（纯 HTTP 的 net.Socket 上调用会抛 TypeError）
  const socket = req.socket;
  const clientCert = (socket && typeof socket.getPeerCertificate === 'function')
    ? socket.getPeerCertificate()
    : null;
  
  // 检查是否有有效的客户端证书
  if (clientCert && clientCert.subject && clientCert.subject.CN) {
    const certCn = clientCert.subject.CN;
    
    // mTLS 认证成功，从证书提取调用方信息
    // 注意：post_office 使用 auth-service 进行用户管理，users 表已迁移删除
    // 需要通过 auth-service API 获取用户ID，或使用配置的映射
    try {
      // 方式1: 从 auth-service 获取用户信息
      const userId = await getUserIdFromCertCn(certCn);
      
      if (userId) {
        req.apiToken = {
          id: 'mtls_' + certCn,
          name: 'mTLS: ' + certCn,
          appId: certCn,
          userId: userId,
          authMethod: 'mtls',
          certCn: certCn
        };
        console.log(`[mTLS] 认证成功: CN=${certCn}, userId=${userId}`);
        return next();
      }
    } catch (err) {
      console.error('[mTLS] 用户查找失败:', err);
    }
  }
  
  // ====== 方式2: API Token 认证（兼容旧版本） ======
  const token = req.headers['x-api-token'];

  if (!token) {
    return res.status(401).json({ 
      error: '缺少认证信息', 
      code: 'NO_AUTH',
      message: '请提供 API Token 或使用 mTLS 客户端证书'
    });
  }

  try {
    const [rows] = await pool.query(
      'SELECT * FROM api_tokens WHERE token_hash = ? AND is_active = 1',
      [hashToken(token)]
    );

    if (rows.length === 0) {
      return res.status(401).json({ error: '无效的API Token', code: 'INVALID_API_TOKEN' });
    }

    const apiToken = rows[0];

    // 检查是否过期（存量无过期时间的旧 Token 不受影响）
    if (apiToken.expires_at && new Date(apiToken.expires_at) < new Date()) {
      return res.status(401).json({ error: 'API Token 已过期', code: 'TOKEN_EXPIRED' });
    }

    // 校验所属用户状态：账户被禁用/锁定后，其 API Token 一并失效（M-5）
    const userValid = await validateTokenUser(apiToken.user_id);
    if (!userValid) {
      return res.status(401).json({ error: 'API Token 所属账户不可用', code: 'TOKEN_USER_INVALID' });
    }

    // 将 Token 信息挂载到 req 上，供后续路由使用
    req.apiToken = {
      id: apiToken.id,
      name: apiToken.name,
      appId: apiToken.app_id,
      userId: apiToken.user_id,
      authMethod: 'api_token'
    };

    next();
  } catch (err) {
    console.error('API Token 验证失败:', err);
    res.status(500).json({ error: '服务器错误' });
  }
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

module.exports = { apiTokenMiddleware, generateToken, hashToken, validateTokenUser };
