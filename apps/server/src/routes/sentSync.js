const express = require('express');
const { pool } = require('../config/database');
const { authMiddleware } = require('../middleware/auth');
const { syncUserSent, scheduleUserSentSync, stopUserSentSync } = require('../services/sentSync');

const router = express.Router();

router.use(authMiddleware);

// 手动触发已发送邮件同步
router.post('/sync', async (req, res) => {
  try {
    const result = await syncUserSent(req.user.id);
    res.json({ message: '同步完成', result: result });
  } catch (err) {
    console.error('手动同步已发送邮件失败:', err);
    res.status(500).json({ error: '同步失败: ' + err.message });
  }
});

// 获取同步状态
router.get('/status', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT last_sync_at, last_sync_status, last_sync_error FROM sent_sync_settings WHERE user_id = ?',
      [req.user.id]
    );
    if (rows.length === 0) {
      res.json({ last_sync_at: null, last_sync_status: null, last_sync_error: null });
    } else {
      res.json(rows[0]);
    }
  } catch (err) {
    console.error('获取已发送邮件同步状态失败:', err);
    res.status(500).json({ error: '获取同步状态失败' });
  }
});

// 获取同步设置
router.get('/settings', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT * FROM sent_sync_settings WHERE user_id = ?',
      [req.user.id]
    );

    let settings;
    if (rows.length === 0) {
      // 返回默认设置
      settings = {
        sync_interval: 10,
        auto_sync: 1,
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
    }

    // 获取配置了 IMAP 的账号列表
    const [accounts] = await pool.query(
      'SELECT id, name, username, imap_host FROM smtp_configs WHERE user_id = ? AND imap_host IS NOT NULL ORDER BY is_default DESC, created_at DESC',
      [req.user.id]
    );

    res.json({ settings: settings, accounts: accounts });
  } catch (err) {
    console.error('获取已发送邮件同步设置失败:', err);
    res.status(500).json({ error: '获取同步设置失败' });
  }
});

// 更新同步设置
router.post('/settings', async (req, res) => {
  try {
    const { sync_interval, auto_sync, sync_range_days } = req.body;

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

    await pool.query(
      'INSERT INTO sent_sync_settings (user_id, sync_interval, auto_sync, sync_range_days) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE sync_interval = ?, auto_sync = ?, sync_range_days = ?',
      [req.user.id, interval, autoSyncVal, rangeDays, interval, autoSyncVal, rangeDays]
    );

    // 重新调度定时任务
    if (autoSyncVal === 1) {
      scheduleUserSentSync(req.user.id, interval);
    } else {
      // 关闭自动同步，清除定时器
      stopUserSentSync(req.user.id);
    }

    res.json({ message: '设置已保存' });
  } catch (err) {
    console.error('更新已发送邮件同步设置失败:', err);
    res.status(500).json({ error: '更新同步设置失败' });
  }
});

module.exports = router;
