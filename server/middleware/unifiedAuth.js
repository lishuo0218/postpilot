/**
 * 统一认证中间件
 * 
 * 支持多种认证方式（按优先级）：
 * 1. mTLS 客户端证书认证（服务间调用）
 * 2. JWT Bearer Token（用户会话）
 * 3. X-API-Token（旧版兼容）
 * 
 * 认证成功后，req.user 包含用户信息
 */

const { verifyToken } = require('../utils/jwtUtils');
const { pool } = require('../config/database');
const axios = require('axios');
const { hashToken, validateTokenUser } = require('./apiToken');
const { SecurityLogger } = require('../utils/securityLogger');

const AUTH_SERVICE_URL = process.env.AUTH_SERVICE_URL || 'https://auth.ubte.cn';
const SSO_API_KEY = process.env.SSO_API_KEY;

// 单用户模式（见 .env SINGLE_USER_ID）：本系统仅一人使用。
// JWT Bearer 与 X-API-Token 通道均只放行该用户；mTLS 证书映射本就固定为该用户。
const SINGLE_USER_ID = parseInt(process.env.SINGLE_USER_ID || '1', 10);

/**
 * 安全获取客户端证书（仅 TLS 连接可用）
 * 纯 HTTP 连接（如经 nginx 反代进入 2269 端口）的 net.Socket 上
 * 不存在 getPeerCertificate 方法，直接调用会抛 TypeError，
 * 导致 async 中间件的 Promise 被拒且 Express 4 不会捕获，请求永久挂起。
 */
function safeGetPeerCertificate(req) {
  const socket = req.socket;
  if (socket && typeof socket.getPeerCertificate === 'function') {
    try {
      return socket.getPeerCertificate();
    } catch (err) {
      return null;
    }
  }
  return null;
}

/**
 * 校验 X-API-Token（旧版兼容）
 * 查询 api_tokens 表、检查过期、校验所属用户状态
 * @returns {Object} { tokenInfo } 成功 或 { error, code } 失败
 */
async function validateApiToken(token) {
  const [rows] = await pool.query(
    'SELECT * FROM api_tokens WHERE token_hash = ? AND is_active = 1',
    [hashToken(token)]
  );

  if (rows.length === 0) {
    return { error: '无效的API Token', code: 'INVALID_API_TOKEN' };
  }

  const apiToken = rows[0];

  // 单用户模式：仅接受唯一用户名下的 API Token
  if (apiToken.user_id !== SINGLE_USER_ID) {
    return { error: '本系统仅限管理员单人使用', code: 'TOKEN_USER_NOT_ALLOWED' };
  }

  // 检查是否过期（存量无过期时间的旧 Token 不受影响）
  if (apiToken.expires_at && new Date(apiToken.expires_at) < new Date()) {
    return { error: 'API Token 已过期', code: 'TOKEN_EXPIRED' };
  }

  // 校验所属用户状态：账户被禁用/锁定后，其 API Token 一并失效
  const userValid = await validateTokenUser(apiToken.user_id);
  if (!userValid) {
    return { error: 'API Token 所属账户不可用', code: 'TOKEN_USER_INVALID' };
  }

  return {
    tokenInfo: {
      id: apiToken.id,
      name: apiToken.name,
      appId: apiToken.app_id,
      userId: apiToken.user_id,
      authMethod: 'api_token'
    }
  };
}

/**
 * 统一认证中间件
 *
 * 选项：
 * - requireAuth: 是否要求认证（默认 true）
 * - roles: 允许的角色数组（默认不限制）
 * - allowService: 是否允许服务间调用（mTLS，默认 true）
 */
function unifiedAuth(options = {}) {
  const {
    requireAuth = true,
    roles = null,
    allowService = true
  } = options;
  
  return async (req, res, next) => {
    // ====== 方式1: mTLS 客户端证书认证 ======
    if (allowService) {
      const clientCert = safeGetPeerCertificate(req);
      // 安全要求：必须通过 CA 链校验（socket.authorized）才允许 mTLS 认证。
      // app.js 中 rejectUnauthorized:false 仅为放行无证书的健康检查，
      // 若不在此处补验 authorized，任意自签证书只要 CN 匹配映射表即可伪造身份。
      // 纯 HTTP 连接（net.Socket）无 authorized 字段，自然跳过 mTLS 分支。
      if (clientCert && clientCert.subject && clientCert.subject.CN &&
          req.socket && req.socket.authorized === true) {
        const certCn = clientCert.subject.CN;
        
        try {
          const userId = await getUserIdFromCertCn(certCn);
          if (userId) {
            req.user = {
              id: userId,
              authMethod: 'mtls',
              certCn: certCn
            };
            req.apiToken = {
              id: 'mtls_' + certCn,
              userId: userId,
              authMethod: 'mtls'
            };
            return next();
          }
        } catch (err) {
          console.error('[Auth] mTLS 认证失败:', err);
        }
      }
    }
    
    // ====== 方式2: JWT Bearer Token ======
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.substring(7);
      const result = verifyToken(token);

      if (result.valid) {
        // M-5：refresh token 不得作为 Bearer 调用 API，
        // 防止 7 天长效令牌泄露后获得与 15 分钟 access token 同等的完整 API 能力
        if (result.decoded.type === 'refresh') {
          return res.status(401).json({
            error: '刷新令牌不能用于API调用',
            code: 'REFRESH_TOKEN_NOT_ALLOWED'
          });
        }

        // 单用户模式：拒绝其他用户（含跨系统签发的非管理员 Token）
        if (result.decoded.id !== SINGLE_USER_ID) {
          return res.status(403).json({
            error: '本系统仅限管理员单人使用',
            code: 'USER_NOT_ALLOWED'
          });
        }

        // 校验用户在认证中心的会话/状态（审计 H-2 收敛）：账户被禁用/锁定
        // 或 IdP 会话已撤销时，API 通道同步失效，与 Web 端 auth.js 语义一致。
        // 复用 apiToken 的 validateTokenUser（60s 缓存、只缓存有效结果、fail-closed）
        const userValid = await validateTokenUser(result.decoded.id);
        if (!userValid) {
          return res.status(401).json({
            error: '账户不可用或会话已失效，请重新登录',
            code: 'USER_INVALID'
          });
        }

        req.user = {
          ...result.decoded,
          authMethod: 'jwt',
          tokenSystem: result.system
        };
        
        // 向后兼容：同时设置 req.apiToken
        req.apiToken = {
          id: 'jwt_' + result.decoded.id,
          name: 'JWT: ' + (result.decoded.username || result.decoded.id),
          appId: result.system,
          userId: result.decoded.id,
          authMethod: 'jwt'
        };
        
        // 检查角色权限
        if (roles && roles.length > 0) {
          const userRole = result.decoded.role;
          if (!roles.includes(userRole)) {
            return res.status(403).json({
              error: '权限不足',
              code: 'FORBIDDEN',
              message: `需要角色: ${roles.join(' 或 ')}`
            });
          }
        }
        
        return next();
      } else {
        // H-1：Bearer 验签失败记录安全事件（供 /api/security/logs 审计与爆破检测）
        SecurityLogger.log({
          userId: null,
          eventType: 'api_auth_failed',
          req,
          details: { method: 'jwt_bearer', reason: result.error || 'verify_failed' },
          success: false
        }).catch(function () {});
      }
    }
    
    // ====== 方式3: X-API-Token（旧版兼容） ======
    const apiTokenHeader = req.headers['x-api-token'];
    if (apiTokenHeader) {
      const result = await validateApiToken(apiTokenHeader);
      if (result.tokenInfo) {
        req.apiToken = result.tokenInfo;
        req.user = {
          id: result.tokenInfo.userId,
          authMethod: 'api_token'
        };
        return next();
      }
      // H-1：API Token 校验失败记录安全事件
      SecurityLogger.log({
        userId: null,
        eventType: 'api_auth_failed',
        req,
        details: { method: 'api_token', reason: result.code || 'invalid' },
        success: false
      }).catch(function () {});
      return res.status(401).json({
        error: result.error,
        code: result.code
      });
    }
    
    // ====== 认证失败 ======
    if (requireAuth) {
      return res.status(401).json({
        error: '未认证',
        code: 'UNAUTHORIZED',
        message: '请提供有效的认证信息（mTLS 证书或 JWT Token）'
      });
    }
    
    // 不需要认证，继续
    next();
  };
}

/**
 * 根据证书 CN 获取用户 ID
 */
const certCnToUserIdCache = new Map();
const CERT_CN_CACHE_TTL = 5 * 60 * 1000; // 5分钟

async function getUserIdFromCertCn(certCn) {
  // 检查缓存
  const cached = certCnToUserIdCache.get(certCn);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.userId;
  }
  
  // 默认映射
  const defaultMapping = {
    'lishuo.top': 1,  // 主站管理员
    'post.lishuo.top': 1,  // 邮局自身
    'kebiao.lishuo.top': 1,  // 课表系统
    'auth.ubte.cn': 1  // 统一认证中心（邮箱验证码发信通道，2026-09-06）
  };
  
  if (defaultMapping[certCn]) {
    const userId = defaultMapping[certCn];
    certCnToUserIdCache.set(certCn, { userId, expiresAt: Date.now() + CERT_CN_CACHE_TTL });
    return userId;
  }
  
  return null;
}

/**
 * 仅 mTLS 认证（用于服务间调用）
 */
function mtlsOnly(req, res, next) {
  const clientCert = safeGetPeerCertificate(req);
  
  if (clientCert && clientCert.subject && clientCert.subject.CN) {
    return unifiedAuth({ requireAuth: true, allowService: true, roles: null })(req, res, next);
  }
  
  return res.status(401).json({
    error: '需要 mTLS 客户端证书',
    code: 'MTLS_REQUIRED'
  });
}

/**
 * 仅 JWT 认证（用于用户会话）
 */
function jwtOnly(options = {}) {
  return unifiedAuth({ ...options, requireAuth: true, allowService: false });
}

/**
 * 可选认证（不强制要求）
 */
function optionalAuth(options = {}) {
  return unifiedAuth({ ...options, requireAuth: false, allowService: true });
}

module.exports = {
  unifiedAuth,
  mtlsOnly,
  jwtOnly,
  optionalAuth
};
