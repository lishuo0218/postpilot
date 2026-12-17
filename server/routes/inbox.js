const express = require('express');
const { ImapFlow } = require('imapflow');
const { createImapClient, gracefulLogout } = require('../utils/imapClient');
const { simpleParser } = require('mailparser');
const { pool } = require('../config/database');
const { decrypt } = require('../utils/encryption');
const { assertPublicImapHost } = require('../utils/netGuard');
const { authMiddleware } = require('../middleware/auth');
const { syncUserInbox, syncReadStatusToServer, batchSyncReadStatusToServer, deleteEmailsFromServer } = require('../utils/inboxSync');
const { startIdleForUser, stopIdleForUser } = require('../utils/inboxIdle');
const { getForwardSettings, forwardInboxEmail } = require('../utils/autoForward');

const router = express.Router();

router.use(authMiddleware);

/* ---------- 发件人头像代理（服务端抓取 + 内存缓存） ---------- */

const AVATAR_CACHE_TTL = 7 * 24 * 60 * 60 * 1000;
const AVATAR_NEGATIVE_TTL = 12 * 60 * 60 * 1000;
const AVATAR_CACHE_MAX = 500;
const AVATAR_TIMEOUT_MS = 5000;
const AVATAR_MAX_BYTES = 200 * 1024;
const avatarCache = new Map();

// 仅接受常见位图格式，拒绝 SVG/HTML，避免把上游内容当作脚本执行
function sniffAvatarType(buf) {
  if (!buf || !buf.length) return null;
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
      buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 6) {
    const head = buf.slice(0, 6).toString('ascii');
    if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif';
  }
  if (buf.length >= 12 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buf.length >= 4 && buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00) return 'image/x-icon';
  return null;
}

function setAvatarCache(key, value) {
  if (avatarCache.has(key)) avatarCache.delete(key);
  avatarCache.set(key, value);
  while (avatarCache.size > AVATAR_CACHE_MAX) {
    avatarCache.delete(avatarCache.keys().next().value);
  }
}

async function fetchAvatarImage(url) {
  // 上游地址固定，且禁止跟随重定向，避免被引导访问内网地址
  const resp = await fetch(url, {
    signal: AbortSignal.timeout(AVATAR_TIMEOUT_MS),
    redirect: 'error',
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; PostPilotAvatar/1.0)' }
  });
  if (!resp.ok) return null;
  const contentType = String(resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!contentType.startsWith('image/')) return null;
  const contentLength = Number(resp.headers.get('content-length') || 0);
  if (contentLength > AVATAR_MAX_BYTES) return null;
  const buffer = Buffer.from(await resp.arrayBuffer());
  if (!buffer.length || buffer.length > AVATAR_MAX_BYTES) return null;
  const type = sniffAvatarType(buffer);
  if (!type) return null;
  return { type: type, buffer: buffer };
}

// 获取发件人头像：/api/inbox/avatar?email=xxx@example.com
router.get('/avatar', async (req, res) => {
  try {
    const email = String(req.query.email || '').trim().toLowerCase();
    const at = email.lastIndexOf('@');
    if (email.length > 254 || at <= 0 || at === email.length - 1) return res.status(404).end();
    const local = email.slice(0, at);
    const domain = email.slice(at + 1);
    const domainRe = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
    if (domain.length > 253 || !domainRe.test(domain)) return res.status(404).end();

    // QQ 数字邮箱直接取 QQ 头像；其余按域名取站点图标（同域共享缓存）
    const qqNumber = /^(?:qq|foxmail|vip\.qq)\.com$/.test(domain) && /^\d{5,12}$/.test(local) ? local : null;
    const cacheKey = qqNumber ? qqNumber + '@qq.com' : domain;
    const cached = avatarCache.get(cacheKey);
    if (cached && cached.expires > Date.now()) {
      if (!cached.image) return res.status(404).end();
      res.setHeader('Content-Type', cached.image.type);
      res.setHeader('Cache-Control', 'private, max-age=86400');
      return res.send(cached.image.buffer);
    }

    const urls = [];
    if (qqNumber) urls.push('https://q1.qlogo.cn/g?b=qq&nk=' + qqNumber + '%40qq.com&s=100');
    urls.push('https://t0.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=' + encodeURIComponent('https://' + domain) + '&size=64');
    urls.push('https://icons.duckduckgo.com/ip3/' + domain + '.ico');

    let image = null;
    for (let i = 0; i < urls.length; i++) {
      try {
        image = await fetchAvatarImage(urls[i]);
        if (image) break;
      } catch (err) {
        // 单个上游失败时尝试下一个
      }
    }
    setAvatarCache(cacheKey, { image: image, expires: Date.now() + (image ? AVATAR_CACHE_TTL : AVATAR_NEGATIVE_TTL) });
    if (!image) return res.status(404).end();
    res.setHeader('Content-Type', image.type);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.send(image.buffer);
  } catch (err) {
    console.error('获取发件人头像失败:', err.message);
    res.status(404).end();
  }
});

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

    // 星标保存在客户端，仅返回当前账户有权访问的这一页邮件。
    if (req.query.ids !== undefined) {
      const ids = String(req.query.ids).split(',');
      if (ids.length > 100 || ids.some(id => !/^[1-9]\d{0,18}$/.test(id))) {
        return res.status(400).json({ error: '无效的邮件编号' });
      }
      whereSql += ' AND e.id IN (' + ids.map(() => '?').join(',') + ')';
      params.push(...ids);
    }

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

// 下载附件（本地仅存元信息，内容按需从 IMAP 服务器实时拉取）
router.get('/emails/:id/attachments/:index', async (req, res) => {
  try {
    const emailId = parseInt(req.params.id);
    const attIndex = parseInt(req.params.index);

    if (!Number.isInteger(emailId) || emailId <= 0 || !Number.isInteger(attIndex) || attIndex < 0) {
      return res.status(400).json({ error: '参数格式不正确' });
    }

    // 取邮件及其所属 IMAP 账号配置
    const [emails] = await pool.query(
      'SELECT e.uid, e.message_id, e.attachments, s.imap_host, s.imap_port, s.imap_secure, s.username, s.password_encrypted, s.encryption_iv ' +
      'FROM inbox_emails e LEFT JOIN smtp_configs s ON e.smtp_config_id = s.id WHERE e.id = ? AND e.user_id = ?',
      [emailId, req.user.id]
    );
    if (emails.length === 0) {
      return res.status(404).json({ error: '邮件不存在' });
    }
    const email = emails[0];

    // 附件元信息（用于校验索引及回填文件名）；JSON 列 mysql2 可能已解析为数组
    let attachmentsMeta = email.attachments;
    if (typeof attachmentsMeta === 'string') {
      try { attachmentsMeta = JSON.parse(attachmentsMeta); } catch (err) { attachmentsMeta = null; }
    }
    if (!Array.isArray(attachmentsMeta) || attIndex >= attachmentsMeta.length) {
      return res.status(404).json({ error: '附件不存在' });
    }
    const meta = attachmentsMeta[attIndex] || {};

    if (!email.uid || !email.imap_host) {
      return res.status(400).json({ error: '该邮件无法获取附件（缺少 IMAP 信息）' });
    }

    // SSRF 防护
    await assertPublicImapHost(email.imap_host);

    const password = decrypt(email.password_encrypted, email.encryption_iv);
    const client = createImapClient({
      host: email.imap_host,
      port: email.imap_port || 993,
      secure: email.imap_secure === 1,
      auth: { user: email.username, pass: password },
      logger: false
    }, '[附件 ' + email.username + ']');

    await client.connect();

    let attachment = null;
    try {
      const lock = await client.getMailboxLock('INBOX');
      try {
        // 拉取原始邮件全文并解析，定位对应附件（解析顺序与同步入库时一致）
        // 注意：uid 标志需放在 options（第三个参数），否则会按序号取信
        const msg = await client.fetchOne(String(email.uid), { source: true }, { uid: true });
        if (!msg || !msg.source) {
          throw new Error('IMAP 服务器上未找到该邮件，可能已被删除');
        }
        const parsed = await simpleParser(msg.source);

        // 防止 UID 漂移（UIDVALIDITY 变更后旧 uid 可能指向别的邮件）：
        // 双方都有 message-id 时必须一致，否则拒绝下载
        if (parsed.messageId && email.message_id && parsed.messageId !== email.message_id) {
          throw new Error('MSGID_MISMATCH');
        }

        const list = parsed.attachments || [];
        attachment = list[attIndex] || null;

        // 索引对不上时按文件名兜底匹配
        if (!attachment && meta.filename) {
          attachment = list.find(function (a) { return a.filename === meta.filename; }) || null;
        }
      } finally {
        lock.release();
      }
    } finally {
      await gracefulLogout(client);
    }

    if (!attachment || !attachment.content) {
      return res.status(404).json({ error: '附件不存在或已被服务器删除' });
    }

    const filename = attachment.filename || meta.filename || 'attachment';
    const encoded = encodeURIComponent(filename).replace(/['()*]/g, function (c) {
      return '%' + c.charCodeAt(0).toString(16).toUpperCase();
    });

    res.setHeader('Content-Type', attachment.contentType || 'application/octet-stream');
    res.setHeader('Content-Length', attachment.content.length);
    res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + encoded);
    res.send(attachment.content);
  } catch (err) {
    console.error('下载附件失败:', err);
    if (!res.headersSent) {
      // 不透传内部错误细节（避免暴露 IMAP 服务器信息）
      const friendly = err.message === 'MSGID_MISMATCH'
        ? '邮件在服务器上已发生变化，请重新同步后再试'
        : err.message === 'IMAP 服务器上未找到该邮件，可能已被删除'
          ? err.message
          : '附件下载失败，请稍后重试或重新同步';
      res.status(err.message === 'MSGID_MISMATCH' ? 409 : 500).json({ error: friendly });
    }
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

    res.json({
      message: result.errors && result.errors.length > 0
        ? '部分邮件删除失败，其余已删除'
        : '邮件已删除',
      deletedCount: result.deletedCount,
      warnings: result.errors || []
    });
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
