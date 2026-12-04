/**
 * 统一 JWT 工具
 *
 * 验证顺序（2026-09-06 审计 H-1 收敛：移除跨系统 Secret 信任槽位，
 * 任一系统泄露 secret 不再波及其他系统的身份体系）：
 * 1. 本系统 JWT_SECRET
 * 2. auth-service JWT_SECRET（预留：方案 A 将改为 JWKS 公钥本地验签）
 */

const jwt = require('jsonwebtoken');

// 受信任的 issuer 白名单（2026-09-23 审计 P-06 收紧：verify 不再接受任意 issuer）
// - post.lishuo.top: 本系统签发
// - lishuo.top / yvweilai.lishuo.top: 跨系统接入方（共享 POSTOFFICE_JWT_SECRET 签发）
const TRUSTED_ISSUERS = (process.env.JWT_TRUSTED_ISSUERS || 'post.lishuo.top,lishuo.top,yvweilai.lishuo.top')
  .split(',').map(function (s) { return s.trim(); }).filter(Boolean);
const SELF_ISSUER = process.env.JWT_ISSUER || 'post.lishuo.top';

// 受信任的 JWT Secret 列表（按优先级排序）
function getTrustedSecrets() {
  const secrets = [];

  // 1. 本系统 Secret（最高优先级）
  if (process.env.JWT_SECRET) {
    secrets.push({
      secret: process.env.JWT_SECRET,
      system: 'self',
      priority: 1
    });
  }

  // 2. auth-service Secret（预留，当前未配置）
  if (process.env.AUTH_SERVICE_JWT_SECRET) {
    secrets.push({
      secret: process.env.AUTH_SERVICE_JWT_SECRET,
      system: 'auth-service',
      priority: 2
    });
  }

  return secrets;
}

/**
 * 签发 JWT Token
 * @param {Object} payload - Token 载荷
 * @param {Object} options - 选项
 * @returns {string} JWT Token
 */
function signToken(payload, options = {}) {
  const secret = options.secret || process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET 未配置');
  }
  
  const defaults = {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
    issuer: process.env.JWT_ISSUER || 'post.lishuo.top'
  };
  
  return jwt.sign(payload, secret, { ...defaults, ...options });
}

/**
 * 签发短期 Access Token（用于 API 调用）
 * @param {Object} payload - Token 载荷
 * @returns {string} JWT Token
 */
function signAccessToken(payload) {
  return signToken(payload, {
    expiresIn: process.env.JWT_ACCESS_EXPIRES_IN || '15m',
    issuer: 'post.lishuo.top'
  });
}

/**
 * 签发 Refresh Token（用于刷新 Access Token）
 * @param {Object} payload - Token 载荷
 * @returns {string} JWT Token
 */
function signRefreshToken(payload) {
  // 载荷需完整携带 role/sid 等：刷新时直接据此签发 access token，缺失 role 会被回退为最低权限，
  // 缺失 sid 则刷出的 token 脱离 Back-Channel Logout 撤销链路
  return signToken(
    {
      id: payload.id,
      username: payload.username,
      nickname: payload.nickname || null,
      email: payload.email || null,
      role: payload.role || 'user',
      sid: payload.sid,
      type: 'refresh'
    },
    {
      expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d',
      issuer: 'post.lishuo.top'
    }
  );
}

/**
 * 验证 JWT Token（尝试所有受信任的 Secret）
 * @param {string} token - JWT Token
 * @returns {Object} { valid: boolean, decoded?: Object, error?: string, system?: string }
 */
function verifyToken(token) {
  if (!token) {
    return { valid: false, error: 'Token 为空' };
  }
  
  const secrets = getTrustedSecrets();
  const errors = [];
  
  for (const { secret, system } of secrets) {
    try {
      const decoded = jwt.verify(token, secret);

      // P-06：issuer 必须存在且在白名单内（2026-10-17 收紧：移除"无 iss 视为旧格式"兼容，
      // 存量无 iss token 的 7d refresh TTL 早已自然过期）
      const iss = decoded.iss;
      if (!iss || !TRUSTED_ISSUERS.includes(iss)) {
        errors.push({ system, error: iss ? '不受信任的 issuer: ' + iss : '缺少 issuer 声明' });
        continue;
      }

      // P-06：跨系统 Token（非本系统签发）必须声明 aud=post.lishuo.top 且 crossSystem=true
      if (iss !== SELF_ISSUER) {
        const aud = Array.isArray(decoded.aud) ? decoded.aud : [decoded.aud];
        if (!aud.includes(SELF_ISSUER) || decoded.crossSystem !== true) {
          errors.push({ system, error: '跨系统 Token 缺少 aud/crossSystem 声明 (iss=' + iss + ')' });
          continue;
        }
      }

      return {
        valid: true,
        decoded,
        system
      };
    } catch (err) {
      errors.push({ system, error: err.message });
    }
  }
  
  // 所有 Secret 都验证失败
  return {
    valid: false,
    error: 'Token 验证失败',
    errors
  };
}

/**
 * 解码 Token（不验证签名，仅用于调试）
 * @param {string} token - JWT Token
 * @returns {Object|null} 解码后的载荷
 */
function decodeToken(token) {
  try {
    return jwt.decode(token);
  } catch {
    return null;
  }
}

/**
 * 检查 Token 是否即将过期
 * @param {string} token - JWT Token
 * @param {number} thresholdSeconds - 过期阈值（秒）
 * @returns {boolean}
 */
function isTokenExpiringSoon(token, thresholdSeconds = 300) {
  const decoded = decodeToken(token);
  if (!decoded || !decoded.exp) return false;
  
  const now = Math.floor(Date.now() / 1000);
  return decoded.exp - now < thresholdSeconds;
}

module.exports = {
  signToken,
  signAccessToken,
  signRefreshToken,
  verifyToken,
  decodeToken,
  isTokenExpiringSoon,
  getTrustedSecrets
};
