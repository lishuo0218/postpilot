const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const nodemailer = require('nodemailer');
const multer = require('multer');
const { pool } = require('../config/database');
const { decrypt } = require('../utils/encryption');
const { scheduleTask, cancelTimer, rescheduleTask } = require('../utils/scheduler');
const { authMiddleware } = require('../middleware/auth');

const router = express.Router();

// multer 配置：定时邮件附件上传
const uploadsDir = path.join(__dirname, '..', '..', 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, uploadsDir);
  },
  filename: function (req, file, cb) {
    // multer 默认以 latin1 解码 originalname，中文文件名会乱码，需转回 utf8
    file.originalname = Buffer.from(file.originalname, 'latin1').toString('utf8');
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    const ext = path.extname(file.originalname);
    const baseName = path.basename(file.originalname, ext);
    cb(null, baseName + '-' + uniqueSuffix + ext);
  }
});

const upload = multer({
  storage: storage,
  limits: {
    fileSize: 50 * 1024 * 1024
  }
});

// 构建附件信息（供数据库存储）
function buildAttachmentsInfo(files) {
  if (!files || files.length === 0) return null;
  return JSON.stringify(files.map(function (f) {
    return {
      originalName: f.originalname,
      filename: f.filename,
      size: f.size
    };
  }));
}

// 清理上传的临时文件
function cleanupFiles(files) {
  if (!files || files.length === 0) return;
  files.forEach(function (f) {
    try {
      if (fs.existsSync(f.path)) {
        fs.unlinkSync(f.path);
      }
    } catch (e) {
      console.error('清理附件文件失败:', e);
    }
  });
}

router.use(authMiddleware);

// 解析收件人列表
function parseRecipients(recipientsStr) {
  if (!recipientsStr) return [];
  return recipientsStr.split(',').map(function (r) { return r.trim(); }).filter(function (r) { return r.length > 0; });
}

// 创建定时邮件
router.post('/schedule', upload.array('attachments', 20), async (req, res) => {
  try {
    const { smtpConfigId, to, cc, bcc, subject, body, isHtml, scheduledAt, recipientNames } = req.body;

    if (!smtpConfigId) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: '请选择SMTP配置' });
    }
    if (!to) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: '收件人不能为空' });
    }
    if (!subject) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: '邮件主题不能为空' });
    }
    if (!scheduledAt) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: '请选择定时发送时间' });
    }

    // 校验定时时间必须在未来
    const scheduledTime = new Date(scheduledAt);
    if (scheduledTime.getTime() <= Date.now()) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: '定时发送时间必须在当前时间之后' });
    }

    // 检查附件总大小
    if (req.files && req.files.length > 0) {
      var totalSize = 0;
      req.files.forEach(function (f) { totalSize += f.size; });
      if (totalSize > 50 * 1024 * 1024) {
        cleanupFiles(req.files);
        return res.status(400).json({ error: '附件总大小不能超过50MB' });
      }
    }

    // 验证SMTP配置存在
    const [configs] = await pool.query(
      'SELECT * FROM smtp_configs WHERE id = ? AND user_id = ?',
      [smtpConfigId, req.user.id]
    );
    if (configs.length === 0) {
      cleanupFiles(req.files);
      return res.status(404).json({ error: 'SMTP配置不存在' });
    }

    const config = configs[0];
    const attachmentsInfo = buildAttachmentsInfo(req.files);

    if (isHtml === 'true' || isHtml === true) {
      // HTML邮件：拆分为每个收件人单独一条记录
      const allRecipients = parseRecipients(to);
      const ccRecipients = parseRecipients(cc);
      const bccRecipients = parseRecipients(bcc);
      const batchId = crypto.randomUUID();
      const logIds = [];

      const allTargets = []
        .concat(allRecipients.map(function (r) { return { email: r, type: 'to' }; }))
        .concat(ccRecipients.map(function (r) { return { email: r, type: 'cc' }; }))
        .concat(bccRecipients.map(function (r) { return { email: r, type: 'bcc' }; }));

      for (const target of allTargets) {
        const trackingId = crypto.randomUUID();

        // 为每个收件人构建对应的姓名映射
        var targetRecipientNames = null;
        if (recipientNames) {
          try {
            var namesMap = JSON.parse(recipientNames);
            var targetEmail = target.email.match(/<([^>]+)>/) ? target.email.match(/<([^>]+)>/)[1].trim().toLowerCase() : target.email.trim().toLowerCase();
            if (namesMap[targetEmail]) {
              targetRecipientNames = JSON.stringify({ [targetEmail]: namesMap[targetEmail] });
            }
          } catch (e) {
            targetRecipientNames = null;
          }
        }

        const [result] = await pool.query(
          'INSERT INTO email_logs (user_id, smtp_config_id, from_email, to_email, cc_email, bcc_email, subject, body_text, body_html, status, scheduled_at, tracking_id, trackable, batch_id, attachments, recipient_names) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [
            req.user.id,
            smtpConfigId,
            config.username,
            target.email,
            null,
            null,
            subject,
            null,
            body,
            'pending',
            scheduledAt,
            trackingId,
            1,
            batchId,
            attachmentsInfo,
            targetRecipientNames
          ]
        );

        const logId = result.insertId;
        logIds.push(logId);

        // 调度任务
        scheduleTask({ id: logId, scheduled_at: scheduledAt });
      }

      res.json({ message: '定时邮件已创建', logIds: logIds, batchId: batchId, scheduledAt: scheduledAt });
    } else {
      // 纯文本邮件：不拆分，不追踪
      const [result] = await pool.query(
        'INSERT INTO email_logs (user_id, smtp_config_id, from_email, to_email, cc_email, bcc_email, subject, body_text, body_html, status, scheduled_at, trackable, attachments, recipient_names) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [
          req.user.id,
          smtpConfigId,
          config.username,
          to,
          cc || null,
          bcc || null,
          subject,
          body,
          null,
          'pending',
          scheduledAt,
          0,
          attachmentsInfo,
          recipientNames || null
        ]
      );

      const logId = result.insertId;

      // 调度任务
      scheduleTask({ id: logId, scheduled_at: scheduledAt });

      res.json({ message: '定时邮件已创建', id: logId, scheduledAt: scheduledAt });
    }
  } catch (err) {
    console.error('创建定时邮件失败:', err);
    cleanupFiles(req.files);
    res.status(500).json({ error: '创建定时邮件失败: ' + err.message });
  }
});

// 获取定时邮件列表
router.get('/scheduled', async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const pageSize = parseInt(req.query.pageSize) || 20;
    const offset = (page - 1) * pageSize;

    const [logs] = await pool.query(
      "SELECT id, from_email, to_email, cc_email, bcc_email, subject, status, scheduled_at, sent_at, batch_id, trackable FROM email_logs WHERE user_id = ? AND status = 'pending' ORDER BY scheduled_at ASC LIMIT ? OFFSET ?",
      [req.user.id, pageSize, offset]
    );

    const [countResult] = await pool.query(
      "SELECT COUNT(*) as total FROM email_logs WHERE user_id = ? AND status = 'pending'",
      [req.user.id]
    );

    // 按 batch_id 分组
    var groupedLogs = [];
    var batchMap = {};

    logs.forEach(function (log) {
      var groupKey = log.batch_id || ('single_' + log.id);
      if (batchMap[groupKey]) {
        batchMap[groupKey].recipients.push(log);
      } else {
        var group = {
          batchId: log.batch_id || null,
          subject: log.subject,
          fromEmail: log.from_email,
          status: log.status,
          scheduledAt: log.scheduled_at,
          sentAt: log.sent_at,
          trackable: log.trackable,
          recipients: [log]
        };
        batchMap[groupKey] = group;
        groupedLogs.push(group);
      }
    });

    groupedLogs.forEach(function (group) {
      group.totalRecipients = group.recipients.length;
      group.toEmails = group.recipients.map(function (r) { return r.to_email; }).join(', ');
    });

    res.json({
      logs: groupedLogs,
      pagination: {
        page: page,
        pageSize: pageSize,
        total: countResult[0].total
      }
    });
  } catch (err) {
    console.error('获取定时邮件列表失败:', err);
    res.status(500).json({ error: '获取定时邮件列表失败' });
  }
});

// 取消定时邮件（支持批次取消）
router.put('/cancel/:id', async (req, res) => {
  try {
    const logId = req.params.id;

    const [rows] = await pool.query(
      'SELECT * FROM email_logs WHERE id = ? AND user_id = ? AND status = ?',
      [logId, req.user.id, 'pending']
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: '定时邮件不存在或已发送' });
    }

    const log = rows[0];

    // 如果有 batch_id，取消同批次所有邮件
    if (log.batch_id) {
      const [batchRows] = await pool.query(
        'SELECT id FROM email_logs WHERE batch_id = ? AND user_id = ? AND status = ?',
        [log.batch_id, req.user.id, 'pending']
      );

      for (const row of batchRows) {
        cancelTimer(parseInt(row.id));
        await pool.query(
          "UPDATE email_logs SET status = 'cancelled' WHERE id = ?",
          [row.id]
        );
      }
    } else {
      cancelTimer(parseInt(logId));
      await pool.query(
        "UPDATE email_logs SET status = 'cancelled' WHERE id = ?",
        [logId]
      );
    }

    res.json({ message: '定时邮件已取消' });
  } catch (err) {
    console.error('取消定时邮件失败:', err);
    res.status(500).json({ error: '取消定时邮件失败' });
  }
});

// 修改定时发送时间（支持批次修改）
router.put('/reschedule/:id', async (req, res) => {
  try {
    const logId = req.params.id;
    const { scheduledAt } = req.body;

    if (!scheduledAt) {
      return res.status(400).json({ error: '请选择新的发送时间' });
    }

    const scheduledTime = new Date(scheduledAt);
    if (scheduledTime.getTime() <= Date.now()) {
      return res.status(400).json({ error: '定时发送时间必须在当前时间之后' });
    }

    const [rows] = await pool.query(
      'SELECT * FROM email_logs WHERE id = ? AND user_id = ? AND status = ?',
      [logId, req.user.id, 'pending']
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: '定时邮件不存在或已发送' });
    }

    const log = rows[0];

    // 如果有 batch_id，修改同批次所有邮件
    if (log.batch_id) {
      const [batchRows] = await pool.query(
        'SELECT id FROM email_logs WHERE batch_id = ? AND user_id = ? AND status = ?',
        [log.batch_id, req.user.id, 'pending']
      );

      for (const row of batchRows) {
        await pool.query(
          'UPDATE email_logs SET scheduled_at = ? WHERE id = ?',
          [scheduledAt, row.id]
        );
        await rescheduleTask(parseInt(row.id));
      }
    } else {
      await pool.query(
        'UPDATE email_logs SET scheduled_at = ? WHERE id = ?',
        [scheduledAt, logId]
      );
      await rescheduleTask(parseInt(logId));
    }

    res.json({ message: '定时发送时间已修改', scheduledAt: scheduledAt });
  } catch (err) {
    console.error('修改定时发送时间失败:', err);
    res.status(500).json({ error: '修改定时发送时间失败' });
  }
});

module.exports = router;
