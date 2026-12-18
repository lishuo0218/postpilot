/**
 * 多用户白名单准入工具（审批制）
 *
 * 身份全部来自认证中心 OIDC（本地 users 表已删除），登录/调用时按
 * allowed_users 表三态校验：approved 放行 / pending 等待审批 / blocked 拒绝 / none 未登记。
 *
 * 各认证通道（Cookie JWT / Bearer / X-API-Token / WebSocket）统一调用本模块，
 * 拉黑或移除后 30s 内全通道生效；审批操作须调用 invalidateUserAccess 立即生效。
 */

const { pool } = require('../config/database');

// 白名单状态缓存（userId -> { status, expiresAt }）
const accessCache = new Map();
const CACHE_TTL = 30 * 1000; // 30秒

// 定期清理过期缓存（unref 避免阻塞测试进程退出）
setInterval(function () {
  const now = Date.now();
  for (const [key, data] of accessCache) {
    if (data.expiresAt < now) accessCache.delete(key);
  }
}, 5 * 60 * 1000).unref();

/**
 * 查询用户白名单状态（带 30s 缓存）
 * @param {number} userId
 * @returns {Promise<'approved'|'pending'|'blocked'|'none'>} none=不在白名单
 */
async function getUserAccessStatus(userId) {
  const id = parseInt(userId, 10);
  if (!Number.isFinite(id)) return 'none';

  const cached = accessCache.get(id);
  if (cached && cached.expiresAt > Date.now()) return cached.status;

  let status = 'none';
  try {
    const [rows] = await pool.query(
      'SELECT status FROM allowed_users WHERE user_id = ? LIMIT 1',
      [id]
    );
    status = rows.length > 0 ? rows[0].status : 'none';
  } catch (err) {
    // fail-closed：白名单查询失败时拒绝，避免 DB 故障期间放行未知用户
    console.error('[UserAccess] 白名单查询失败，fail-closed:', err.message);
    status = 'none';
  }

  accessCache.set(id, { status, expiresAt: Date.now() + CACHE_TTL });
  return status;
}

/**
 * 是否放行（approved）—— 供各认证通道统一调用
 */
async function isUserAllowed(userId) {
  return (await getUserAccessStatus(userId)) === 'approved';
}

/**
 * 审批/拉黑/移除后清除缓存，使变更立即生效（无需等 30s）
 * @param {number} [userId] 传入时仅清该用户，省略时清空全部
 */
function invalidateUserAccess(userId) {
  if (userId === undefined || userId === null) {
    accessCache.clear();
  } else {
    accessCache.delete(parseInt(userId, 10));
  }
}

/**
 * 登录时登记/刷新白名单申请记录
 * 不在表内 → 落一条 pending（等待管理员审批）；已在表内 → 仅刷新身份信息（状态不变）
 * @param {number} userId
 * @param {{username?: string, nickname?: string, email?: string}} profile
 * @returns {Promise<'approved'|'pending'|'blocked'|'none'>} 登记后的最新状态
 */
async function ensureWhitelistEntry(userId, profile) {
  const id = parseInt(userId, 10);
  await pool.query(
    `INSERT INTO allowed_users (user_id, username, nickname, email, status)
     VALUES (?, ?, ?, ?, 'pending')
     ON DUPLICATE KEY UPDATE
       username = VALUES(username),
       nickname = VALUES(nickname),
       email = VALUES(email)`,
    [id, profile.username || null, profile.nickname || null, profile.email || null]
  );
  invalidateUserAccess(id);
  return getUserAccessStatus(id);
}

module.exports = { getUserAccessStatus, isUserAllowed, invalidateUserAccess, ensureWhitelistEntry };
