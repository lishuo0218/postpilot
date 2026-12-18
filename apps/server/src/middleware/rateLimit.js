const rateLimit = require('express-rate-limit');

/**
 * 获取客户端真实IP
 * Express 已通过 app.set('trust proxy', 'loopback') 解析 req.ip 为真实客户端 IP
 * 不再直接读取 X-Forwarded-For 头，防止伪造绕过 IP 黑名单
 */
function getClientIp(req) {
  const ip = req.ip ||
             (req.connection && req.connection.remoteAddress) ||
             'unknown';
  // 去除 IPv6 映射 IPv4 的前缀
  if (ip && ip.startsWith('::ffff:')) {
    return ip.substring(7);
  }
  return ip;
}

/**
 * 限流key生成器
 * 使用 express-rate-limit 提供的 ipKeyGenerator 帮助函数
 * 以正确处理 IPv6 地址（按 /56 子网聚合，避免IPv6用户绕过限流）
 */
function keyGenerator(req, res) {
  return rateLimit.ipKeyGenerator(req.ip);
}

// ====== IP 黑名单 ======

// 内存中的IP黑名单（定期从数据库刷新）
var ipBlacklist = new Set();
var blacklistRefreshInterval = null;

/**
 * 从数据库刷新IP黑名单
 */
async function refreshBlacklist() {
  try {
    const { pool } = require('../config/database');
    const [rows] = await pool.query('SELECT ip_address FROM ip_blacklist WHERE expires_at IS NULL OR expires_at > NOW()');
    var newBlacklist = new Set();
    for (var i = 0; i < rows.length; i++) {
      newBlacklist.add(rows[i].ip_address);
    }
    ipBlacklist = newBlacklist;
  } catch (err) {
    console.error('刷新IP黑名单失败:', err.message);
  }
}

/**
 * 启动IP黑名单定期刷新（每5分钟）
 */
function startBlacklistRefresh() {
  refreshBlacklist();
  blacklistRefreshInterval = setInterval(refreshBlacklist, 5 * 60 * 1000);
}

/**
 * IP黑名单检查中间件
 * 如果请求IP在黑名单中，直接返回403
 */
function ipBlacklistMiddleware(req, res, next) {
  var clientIp = getClientIp(req);
  if (ipBlacklist.has(clientIp)) {
    // H-1：黑名单命中记录安全事件（延迟 require 避免加载顺序问题）
    try {
      const { SecurityLogger } = require('../services/securityLogger');
      SecurityLogger.log({ userId: null, eventType: 'ip_blacklist_hit', req, details: { ip: clientIp }, success: false }).catch(function () {});
    } catch (e) { /* 日志组件异常不阻断主流程 */ }
    return res.status(403).json({ error: '访问被拒绝', code: 'IP_BLOCKED' });
  }
  next();
}

/**
 * 添加IP到黑名单
 * @param {string} ip - IP地址
 * @param {number|null} expiresHours - 过期时间（小时），null表示永久
 * @param {string} reason - 封禁原因
 */
async function addToBlacklist(ip, expiresHours, reason) {
  try {
    const { pool } = require('../config/database');
    if (expiresHours) {
      await pool.query(
        'INSERT INTO ip_blacklist (ip_address, reason, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ? HOUR)) ON DUPLICATE KEY UPDATE reason = VALUES(reason), expires_at = VALUES(expires_at)',
        [ip, reason, expiresHours]
      );
    } else {
      await pool.query(
        'INSERT INTO ip_blacklist (ip_address, reason) VALUES (?, ?) ON DUPLICATE KEY UPDATE reason = VALUES(reason), expires_at = NULL',
        [ip, reason]
      );
    }
    ipBlacklist.add(ip);
  } catch (err) {
    console.error('添加IP黑名单失败:', err.message);
  }
}

/**
 * 从黑名单中移除IP
 */
async function removeFromBlacklist(ip) {
  try {
    const { pool } = require('../config/database');
    await pool.query('DELETE FROM ip_blacklist WHERE ip_address = ?', [ip]);
    ipBlacklist.delete(ip);
  } catch (err) {
    console.error('移除IP黑名单失败:', err.message);
  }
}

// ====== 限流中间件 ======

/**
 * 全局限流中间件
 * 每个IP每分钟最多100次请求
 * L-9：原 loginLimiter / twoFactorLimiter / emailCodeLimiter / tokenRefreshLimiter / apiWriteLimiter
 * 为用户体系迁移到认证中心后遗留的死代码（全项目零引用），已删除。
 * OIDC 登录相关限流由认证中心侧的对应 limiter 承担。
 */
const globalLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator,
  message: { error: '请求过于频繁，请稍后再试' },
  skip: function (req) {
    // 静态资源不限流
    if (req.path.startsWith('/css') ||
        req.path.startsWith('/js') ||
        req.path.startsWith('/images') ||
        req.path.startsWith('/祝福邮件模板')) {
      return true;
    }
    // 发件人头像单独用宽松限流，不计入全局配额：
    // 收件箱每页会并发请求 20 个头像（大量域名无 favicon 返回 404），
    // 快速翻页会瞬间打满全局 100 次/分钟，误伤删除等正常接口（曾出现 429）。
    if (req.path === '/api/inbox/avatar') {
      return true;
    }
    // SSO 登录发起与回调不限流：登录链路本身有多轮 302，
    // 且认证中心侧已有独立限流，这里误伤会造成认证循环中断
    return req.path === '/api/auth/sso/login' || req.path === '/api/auth/sso/callback';
  }
});

// 头像接口独立限流：仍限制滥用上游抓取，但额度足够单页大量头像请求
const avatarLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator,
  message: { error: '请求过于频繁，请稍后再试' }
});

// 本地账密登录/注册限流：单 IP 每 15 分钟最多 20 次请求，防止暴力破解
const localAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator,
  message: { error: '登录或注册尝试过于频繁，请 15 分钟后再试' }
});

module.exports = {
  globalLimiter,
  avatarLimiter,
  localAuthLimiter,
  ipBlacklistMiddleware,
  startBlacklistRefresh,
  addToBlacklist,
  removeFromBlacklist,
  getClientIp
};
