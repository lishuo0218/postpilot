const express = require('express');
const { pool } = require('../config/database');
const { authMiddleware } = require('../middleware/auth');
const { syncUserInbox, syncReadStatusToServer, batchSyncReadStatusToServer, deleteEmailsFromServer } = require('../utils/inboxSync');
const { startIdleForUser, stopIdleForUser } = require('../utils/inboxIdle');
const { getForwardSettings, forwardInboxEmail } = require('../utils/autoForward');

const router = express.Router();

router.use(authMiddleware);

// 获取收件箱邮件列表（分页 + 筛选）
router.get('/emails', async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(req.query.pageSize) || 20));
    const offset = (page - 1) * pageSize;
    const filter = req.query.filter === 'unread' ? 'unread' : 'all';
    const accountId = req.query.accountId ? parseInt(req.query.accountId) : null;
    const keyword = req.query.keyword ? String(req.query.keyword).substring(0, 100) : null;

    let whereSql = 'WHERE e.user_id = ?';
    const params = [req.user.id];

    if (filter === 'unread') {
      whereSql += ' AND e.is_read = 0';
    }

    if (accountId) {
      whereSql += ' AND e.smtp_config_id = ?';
      params.push(accountId);
    }

    if (keyword) {
      whereSql += ' AND (e.subject LIKE ? OR e.from_email LIKE ? OR e.from_name LIKE ?)';
      const kw = '%' + keyword + '%';
      params.push(kw, kw, kw);
    }

    // 获取总数
    const [countResult] = await pool.query(
      'SELECT COUNT(*) as total FROM inbox_emails e ' + whereSql,
      params
    );

    // 获取列表（关联 smtp_configs 获取账号名）
    const [emails] = await pool.query(
      'SELECT e.id, e.smtp_config_id, e.message_id, e.from_email, e.from_name, e.to_email, e.cc_email, e.subject, e.is_read, e.received_at, e.attachments, s.name as account_name, s.username as account_email FROM inbox_emails e LEFT JOIN smtp_configs s ON e.smtp_config_id = s.id ' +
      whereSql + ' ORDER BY e.received_at DESC LIMIT ? OFFSET ?',
      params.concat([pageSize, offset])
    );

    // 处理附件字段
    emails.forEach(function (e) {
      if (e.attachments && typeof e.attachments === 'string') {
        try {
          e.attachments = JSON.parse(e.attachments);
        } catch (err) {
          e.attachments = null;
        }
      }
      e.hasAttachments = Array.isArray(e.attachments) && e.attachments.length > 0;
    });

    res.json({
      emails: emails,
      pagination: {
        page: page,
        pageSize: pageSize,
        total: countResult[0].total
      }
    });
  } catch (err) {
    console.error('获取收件箱列表失败:', err);
    res.status(500).json({ error: '获取收件箱列表失败' });
  }
});

// 获取邮件详情
router.get('/emails/:id', async (req, res) => {
  try {
    const [emails] = await pool.query(
      'SELECT e.*, s.name as account_name, s.username as account_email FROM inbox_emails e LEFT JOIN smtp_configs s ON e.smtp_config_id = s.id WHERE e.id = ? AND e.user_id = ?',
      [req.params.id, req.user.id]
    );

    if (emails.length === 0) {
      return res.status(404).json({ error: '邮件不存在' });
    }

    const email = emails[0];

    // 处理附件字段
    if (email.attachments && typeof email.attachments === 'string') {
      try {
        email.attachments = JSON.parse(email.attachments);
      } catch (err) {
        email.attachments = null;
      }
    }

    res.json({ email: email });
  } catch (err) {
    console.error('获取邮件详情失败:', err);
    res.status(500).json({ error: '获取邮件详情失败' });
  }
});

// 标记已读/未读（同步到 IMAP 服务器）
router.post('/emails/:id/read', async (req, res) => {
  try {
    const { isRead } = req.body;
    const emailId = parseInt(req.params.id);

    if (isRead === undefined || isRead === null) {
      return res.status(400).json({ error: '请指定 isRead 参数' });
    }

    await syncReadStatusToServer(req.user.id, emailId, isRead ? true : false);

    res.json({ message: isRead ? '已标记为已读' : '已标记为未读' });
  } catch (err) {
    console.error('标记已读/未读失败:', err);
    res.status(500).json({ error: '操作失败: ' + err.message });
  }
});

// 批量标记已读/未读（本地更新 + 按账号批量同步 IMAP 服务器）
router.post('/emails/batch-read', async (req, res) => {
  try {
    const { ids, isRead } = req.body;

    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: '请选择邮件' });
    }

    if (ids.length > 200) {
      return res.status(400).json({ error: '单次操作最多200封邮件' });
    }

    // 验证所有ID都是正整数
    var validIds = ids.filter(function (id) { return Number.isInteger(id) && id > 0; });
    if (validIds.length !== ids.length) {
      return res.status(400).json({ error: '邮件ID格式不正确' });
    }

    if (isRead === undefined || isRead === null) {
      return res.status(400).json({ error: '请指定 isRead 参数' });
    }

    const placeholders = ids.map(function () { return '?'; }).join(',');
    await pool.query(
      'UPDATE inbox_emails SET is_read = ? WHERE id IN (' + placeholders + ') AND user_id = ?',
      [isRead ? 1 : 0].concat(ids).concat([req.user.id])
    );

    // 同步到 IMAP 服务器：若不同步，下次拉取时服务器上的已读状态会把本地"标记未读"回滚
    let warnings = [];
    try {
      const syncResult = await batchSyncReadStatusToServer(req.user.id, ids, isRead ? true : false);
      warnings = syncResult.errors;
    } catch (syncErr) {
      console.error('批量同步服务器已读状态失败:', syncErr);
      warnings = ['IMAP服务器同步失败: ' + syncErr.message];
    }

    res.json({ message: '批量标记成功', warnings: warnings });
  } catch (err) {
    console.error('批量标记失败:', err);
    res.status(500).json({ error: '批量标记失败' });
  }
});

// 删除邮件（本地 + 服务器）
router.post('/emails/delete', async (req, res) => {
  try {
    const { ids } = req.body;

    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: '请选择要删除的邮件' });
    }

    if (ids.length > 200) {
      return res.status(400).json({ error: '单次操作最多200封邮件' });
    }

    // 验证所有ID都是正整数
    var validIds = ids.filter(function (id) { return Number.isInteger(id) && id > 0; });
    if (validIds.length !== ids.length) {
      return res.status(400).json({ error: '邮件ID格式不正确' });
    }

    const result = await deleteEmailsFromServer(req.user.id, ids);

    res.json({ message: '邮件已删除', deletedCount: result.deletedCount });
  } catch (err) {
    console.error('删除邮件失败:', err);
    res.status(500).json({ error: '删除邮件失败: ' + err.message });
  }
});

// 手动触发同步
router.post('/sync', async (req, res) => {
  try {
    const result = await syncUserInbox(req.user.id);
    res.json({ message: '同步完成', result: result });
  } catch (err) {
    console.error('手动同步失败:', err);
    res.status(500).json({ error: '同步失败: ' + err.message });
  }
});

// 获取未读数量
router.get('/unread-count', async (req, res) => {
  try {
    const [result] = await pool.query(
      'SELECT COUNT(*) as count FROM inbox_emails WHERE user_id = ? AND is_read = 0',
      [req.user.id]
    );
    res.json({ count: result[0].count });
  } catch (err) {
    console.error('获取未读数量失败:', err);
    res.status(500).json({ error: '获取未读数量失败' });
  }
});

// 获取同步设置
router.get('/settings', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT * FROM inbox_settings WHERE user_id = ?',
      [req.user.id]
    );

    let settings;
    if (rows.length === 0) {
      // 返回默认设置
      settings = {
        sync_interval: 10,
        auto_sync: 1,
        use_idle: 1,
        sync_range_days: 30,
        last_sync_at: null,
        last_sync_status: null,
        last_sync_error: null
      };
    } else {
      settings = rows[0];
      // 兼容旧记录：若 sync_range_days 为空则使用默认值
      if (settings.sync_range_days === null || settings.sync_range_days === undefined) {
        settings.sync_range_days = 30;
      }
      // 兼容旧记录：若 use_idle 为空则默认开启
      if (settings.use_idle === null || settings.use_idle === undefined) {
        settings.use_idle = 1;
      }
    }

    // 获取配置了 IMAP 的账号列表
    const [accounts] = await pool.query(
      'SELECT id, name, username, imap_host FROM smtp_configs WHERE user_id = ? AND imap_host IS NOT NULL ORDER BY is_default DESC, created_at DESC',
      [req.user.id]
    );

    res.json({ settings: settings, accounts: accounts });
  } catch (err) {
    console.error('获取同步设置失败:', err);
    res.status(500).json({ error: '获取同步设置失败' });
  }
});

// 更新同步设置
router.post('/settings', async (req, res) => {
  try {
    const { sync_interval, auto_sync, sync_range_days, use_idle } = req.body;

    if (sync_interval === undefined || sync_interval === null) {
      return res.status(400).json({ error: '请指定同步间隔' });
    }

    const interval = parseInt(sync_interval);
    if (isNaN(interval) || interval < 1) {
      return res.status(400).json({ error: '同步间隔必须大于0' });
    }

    // 校验拉取时间范围：0 表示全部，1-3650 表示天数
    let rangeDays = 30;
    if (sync_range_days !== undefined && sync_range_days !== null) {
      rangeDays = parseInt(sync_range_days);
      if (isNaN(rangeDays) || rangeDays < 0 || rangeDays > 3650) {
        return res.status(400).json({ error: '拉取时间范围必须为 0-3650 之间的整数（0表示全部）' });
      }
    }

    const autoSyncVal = auto_sync ? 1 : 0;
    const useIdleVal = use_idle ? 1 : 0;

    // 读取旧开关值（无记录/为空时默认开启，与 schema DEFAULT 1 一致），
    // 仅在开关变化时启停监听，避免每次保存设置都重建全部 IDLE 连接
    const [oldRows] = await pool.query(
      'SELECT use_idle FROM inbox_settings WHERE user_id = ?',
      [req.user.id]
    );
    const oldIdleVal = oldRows.length === 0 || oldRows[0].use_idle === null || oldRows[0].use_idle === undefined
      ? 1
      : Number(oldRows[0].use_idle);

    await pool.query(
      'INSERT INTO inbox_settings (user_id, sync_interval, auto_sync, sync_range_days, use_idle) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE sync_interval = ?, auto_sync = ?, sync_range_days = ?, use_idle = ?',
      [req.user.id, interval, autoSyncVal, rangeDays, useIdleVal, interval, autoSyncVal, rangeDays, useIdleVal]
    );

    // 根据 IDLE 开关启停实时推送监听
    if (useIdleVal !== oldIdleVal) {
      if (useIdleVal === 1) {
        startIdleForUser(req.user.id);
      } else {
        stopIdleForUser(req.user.id);
      }
    }

    res.json({ message: '设置已保存' });
  } catch (err) {
    console.error('更新同步设置失败:', err);
    res.status(500).json({ error: '更新同步设置失败' });
  }
});

// ====== 自动转发配置 ======

// 获取自动转发配置
router.get('/forward/settings', async (req, res) => {
  try {
    const settings = await getForwardSettings(req.user.id);
    res.json({ settings: settings });
  } catch (err) {
    console.error('获取自动转发配置失败:', err);
    res.status(500).json({ error: '获取自动转发配置失败' });
  }
});

// 保存自动转发配置
router.post('/forward/settings', async (req, res) => {
  try {
    const { auto_forward_enabled, forward_to_email } = req.body;

    // 开启自动转发时，目标邮箱必填且格式校验
    if (auto_forward_enabled) {
      if (!forward_to_email || !forward_to_email.trim()) {
        return res.status(400).json({ error: '开启自动转发时必须填写目标邮箱' });
      }
      const email = forward_to_email.trim();
      // 简单邮箱格式校验
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: '目标邮箱格式不正确' });
      }
    }

    const enabledVal = auto_forward_enabled ? 1 : 0;
    const emailVal = (forward_to_email || '').trim() || null;

    await pool.query(
      'INSERT INTO inbox_settings (user_id, auto_forward_enabled, forward_to_email) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE auto_forward_enabled = ?, forward_to_email = ?',
      [req.user.id, enabledVal, emailVal, enabledVal, emailVal]
    );

    res.json({ message: '自动转发配置已保存' });
  } catch (err) {
    console.error('保存自动转发配置失败:', err);
    res.status(500).json({ error: '保存自动转发配置失败' });
  }
});

// 手动转发单封邮件
router.post('/forward/:id', async (req, res) => {
  try {
    const { forward_to_email } = req.body;
    if (!forward_to_email || !forward_to_email.trim()) {
      return res.status(400).json({ error: '请填写目标邮箱' });
    }
    const email = forward_to_email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: '目标邮箱格式不正确' });
    }

    const result = await forwardInboxEmail(req.user.id, parseInt(req.params.id), email);
    if (result.success) {
      res.json({ message: '邮件已转发' });
    } else {
      res.status(500).json({ error: result.error || '转发失败' });
    }
  } catch (err) {
    console.error('手动转发失败:', err);
    res.status(500).json({ error: '转发失败: ' + err.message });
  }
});

module.exports = router;
