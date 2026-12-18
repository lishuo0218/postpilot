const express = require('express');
const { pool } = require('../config/database');
const { authMiddleware } = require('../middleware/auth');
const { SecurityLogger } = require('../services/securityLogger');
const alertManager = require('../services/alertManager');
const { addToBlacklist, removeFromBlacklist } = require('../middleware/rateLimit');

const router = express.Router();

router.use(authMiddleware);

// 黑名单属全局管理面，多用户下仅管理员可操作（M-3）：
// 管理员判定固定为 user_id=1（与 auth.js 用户管理接口一致），不再采信 JWT 中的 role ——
// role 来自 IdP 的角色声明，且历史存在无 role 的 refresh 刷新后被回退为 admin 的路径
const ADMIN_USER_ID = 1;

function requireAdmin(req, res, next) {
  if (req.user && parseInt(req.user.id, 10) === ADMIN_USER_ID) {
    return next();
  }
  return res.status(403).json({ error: '需要管理员权限', code: 'FORBIDDEN' });
}

/**
 * 查询安全日志
 */
router.get('/logs', async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit) || 50, 200);
    const offset = Math.max(parseInt(req.query.offset) || 0, 0);
    const eventType = req.query.eventType || null;

    const logs = await SecurityLogger.query({
      userId: req.user.id,
      eventType,
      limit,
      offset
    });

    res.json({ logs });
  } catch (err) {
    console.error('查询安全日志失败:', err);
    res.status(500).json({ error: '查询安全日志失败' });
  }
});

/**
 * 安全日志统计
 */
router.get('/stats', async (req, res) => {
  try {
    const days = Math.min(parseInt(req.query.days) || 30, 365);
    const stats = await SecurityLogger.stats({
      userId: req.user.id,
      days
    });
    res.json({ stats });
  } catch (err) {
    console.error('查询安全统计失败:', err);
    res.status(500).json({ error: '查询安全统计失败' });
  }
});

/**
 * 查询安全告警列表
 */
router.get('/alerts', async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit) || 50, 200);
    const offset = Math.max(parseInt(req.query.offset) || 0, 0);
    const isRead = req.query.isRead !== undefined ? parseInt(req.query.isRead) === 1 : null;

    const alerts = await alertManager.queryAlerts({
      userId: req.user.id,
      isRead,
      limit,
      offset
    });

    res.json({ alerts });
  } catch (err) {
    console.error('查询安全告警失败:', err);
    res.status(500).json({ error: '查询安全告警失败' });
  }
});

/**
 * 获取未读告警数量
 */
router.get('/alerts/unread-count', async (req, res) => {
  try {
    const count = await alertManager.getUnreadCount(req.user.id);
    res.json({ count });
  } catch (err) {
    console.error('查询未读告警数量失败:', err);
    res.status(500).json({ error: '查询未读告警数量失败' });
  }
});

/**
 * 标记单个告警为已读
 */
router.post('/alerts/:id/read', async (req, res) => {
  try {
    const alertId = parseInt(req.params.id);
    if (!alertId) {
      return res.status(400).json({ error: '无效的告警ID' });
    }
    await alertManager.markAsRead(alertId, req.user.id);
    res.json({ success: true });
  } catch (err) {
    console.error('标记告警已读失败:', err);
    res.status(500).json({ error: '标记告警已读失败' });
  }
});

/**
 * 标记所有告警为已读
 */
router.post('/alerts/read-all', async (req, res) => {
  try {
    await alertManager.markAllAsRead(req.user.id);
    res.json({ success: true });
  } catch (err) {
    console.error('标记所有告警已读失败:', err);
    res.status(500).json({ error: '标记所有告警已读失败' });
  }
});

// ====== IP黑名单管理 ======

/**
 * 查询IP黑名单（仅管理员）
 */
router.get('/blacklist', requireAdmin, async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT id, ip_address, reason, created_at, expires_at FROM ip_blacklist ORDER BY created_at DESC LIMIT 200'
    );
    res.json({ blacklist: rows });
  } catch (err) {
    console.error('查询IP黑名单失败:', err);
    res.status(500).json({ error: '查询IP黑名单失败' });
  }
});

/**
 * 添加IP到黑名单（仅管理员）
 */
router.post('/blacklist', requireAdmin, async (req, res) => {
  try {
    var ip = String(req.body.ip || '').trim();
    var reason = String(req.body.reason || '').trim();
    var expiresHours = req.body.expiresHours ? parseInt(req.body.expiresHours) : null;

    // IP格式校验
    var ipv4Regex = /^(\d{1,3}\.){3}\d{1,3}$/;
    var ipv6Regex = /^([0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}$/;
    if (!ipv4Regex.test(ip) && !ipv6Regex.test(ip)) {
      return res.status(400).json({ error: 'IP地址格式不正确' });
    }
    if (!reason) {
      return res.status(400).json({ error: '请填写封禁原因' });
    }
    if (reason.length > 500) {
      return res.status(400).json({ error: '封禁原因过长' });
    }

    await addToBlacklist(ip, expiresHours, reason);
    res.json({ success: true, message: 'IP已添加到黑名单' });
  } catch (err) {
    console.error('添加IP黑名单失败:', err);
    res.status(500).json({ error: '添加IP黑名单失败' });
  }
});

/**
 * 从黑名单中移除IP（仅管理员）
 */
router.delete('/blacklist/:ip', requireAdmin, async (req, res) => {
  try {
    var ip = decodeURIComponent(req.params.ip || '').trim();
    await removeFromBlacklist(ip);
    res.json({ success: true, message: 'IP已从黑名单移除' });
  } catch (err) {
    console.error('移除IP黑名单失败:', err);
    res.status(500).json({ error: '移除IP黑名单失败' });
  }
});

module.exports = router;
