const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { pool } = require('../config/database');
const { UPLOADS_DIR } = require('../config/paths');

const { scheduleTask, cancelTimer, rescheduleTask } = require('../services/scheduler');
const { deleteSentEmailsFromServer } = require('../services/sentSync');
const { getRecipientName, extractEmailAddress, isValidEmail } = require('../utils/recipientHelper');
const { createSmtpTransport, buildFromAddress } = require('../utils/smtpTransport');
const { authMiddleware } = require('../middleware/auth');
const { enqueueSentEmailLearning } = require('../services/knowledgeLearner');
const {
  embedTrackingPixel,
  stripTrackingPixels,
  isSelfPreviewRequest,
  getClientIp,
  parseTrackingUserAgent,
  isTrackableLogRow
} = require('../utils/tracking');
const { queryIpLocation, formatLocation } = require('../utils/ipLocation');

const router = express.Router();

// multer 配置：邮件附件上传
const uploadsDir = UPLOADS_DIR;
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

// 阻止可执行/脚本类型附件落盘（防御性措施；如需调整黑名单请修改此正则）
var BLOCKED_EXT = /\.(exe|msi|bat|cmd|com|scr|vbs|vbe|js|jse|wsf|wsh|ps1|psm1|sh|hta|cpl|jar|lnk)$/i;

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, uploadsDir);
  },
  filename: function (req, file, cb) {
    // multer 默认以 latin1 解码 originalname，中文文件名会乱码，需转回 utf8
    file.originalname = Buffer.from(file.originalname, 'latin1').toString('utf8');
    // L-4：文件名随机段改用密码学随机，避免可预测命名
    const uniqueSuffix = crypto.randomUUID() + '-' + Date.now();
    const ext = path.extname(file.originalname);
    const baseName = path.basename(file.originalname, ext);
    cb(null, baseName + '-' + uniqueSuffix + ext);
  }
});

const upload = multer({
  storage: storage,
  fileFilter: function (req, file, cb) {
    if (BLOCKED_EXT.test(path.extname(file.originalname))) {
      return cb(new Error('不允许上传可执行/脚本类型的附件'));
    }
    cb(null, true);
  },
  limits: {
    fileSize: 50 * 1024 * 1024
  }
});

// 1x1 透明 PNG 图片
const TRACKING_PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

// 追踪像素端点（无需认证，必须在 authMiddleware 之前）
router.get('/track/:trackingId', async (req, res) => {
  try {
    const { trackingId } = req.params;

    // 后台预览（发送详情等）也会渲染已发送正文：这类同源请求不能算作收件人阅读。
    // 前端已剥离像素，这里作为旧缓存前端 / 其他客户端的兜底。
    if (!isSelfPreviewRequest(req)) {
      const [rows] = await pool.query(
        'SELECT id FROM email_logs WHERE tracking_id = ? AND trackable = 1 LIMIT 1',
        [trackingId]
      );

      if (rows.length > 0) {
        const logId = rows[0].id;
        // 每次真实拉取像素都计一次阅读（不做时间窗口去重）：
        // read_count 表示收件人实际打开/加载邮件的次数。
        // 后台预览已由上面的同源判断过滤，不会污染计数。
        await pool.query(
          'UPDATE email_logs ' +
          'SET is_read = 1, ' +
          '    read_count = read_count + 1, ' +
          '    first_read_at = IFNULL(first_read_at, NOW()), ' +
          '    last_read_at = NOW() ' +
          'WHERE id = ?',
          [logId]
        );

        const clientIp = getClientIp(req);
        const rawUa = (req.get('user-agent') || '').slice(0, 512);
        const uaInfo = parseTrackingUserAgent(rawUa);

        const [insertRes] = await pool.query(
          'INSERT INTO email_tracking_events (email_log_id, tracking_id, ip_address, location, user_agent, client_name, device_type, os_name, is_proxy, proxy_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [
            logId,
            trackingId,
            clientIp,
            null,
            rawUa || null,
            uaInfo.clientName,
            uaInfo.deviceType,
            uaInfo.osName,
            uaInfo.isProxy ? 1 : 0,
            uaInfo.proxyName
          ]
        );

        const eventId = insertRes && insertRes.insertId;
        if (eventId && clientIp) {
          // 异步解析并回填 IP 归属地，避免阻塞 1x1 像素响应
          queryIpLocation(clientIp)
            .then(function (info) {
              const loc = formatLocation(info);
              if (!loc) return null;
              return pool.query(
                'UPDATE email_tracking_events SET location = ? WHERE id = ?',
                [loc.slice(0, 255), eventId]
              );
            })
            .catch(function (locErr) {
              console.error('回填阅读追踪 IP 归属地失败:', locErr.message);
            });
        }
      }
    }
  } catch (err) {
    console.error('追踪像素处理失败:', err);
  }

  res.set('Content-Type', 'image/png');
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');
  res.send(TRACKING_PIXEL);
});

// 以下路由需要认证
router.use(authMiddleware);

// 解析收件人列表（支持逗号分隔）
function parseRecipients(recipientsStr) {
  if (!recipientsStr) return [];
  return recipientsStr.split(',').map(function (r) { return r.trim(); }).filter(function (r) { return r.length > 0; });
}

// 替换模板中的 {{recipient_name}} 变量
function replaceRecipientName(html, name) {
  return html.replace(/\{\{recipient_name\}\}/g, name || '');
}

// 构建附件列表（供 nodemailer 使用）
function buildAttachments(files) {
  if (!files || files.length === 0) return [];
  return files.map(function (f) {
    return {
      filename: f.originalname,
      path: f.path
    };
  });
}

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

// 清理上传的临时文件（发送失败时调用）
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

// 上传大小预检：multer 是先落盘再校验，这里在进入 multer 前先拒绝超大请求，
// 避免磁盘被无效上传占满（multipart 开销很小，55MB 留了余量）
function checkUploadSize(req, res, next) {
  var cl = parseInt(req.headers['content-length'] || '0', 10);
  if (cl > 55 * 1024 * 1024) {
    return res.status(413).json({ error: '附件总大小不能超过50MB' });
  }
  next();
}

/**
 * 解析并校验收件人列表：逐个验证格式，非法地址直接拒绝（防 header 注入/误发）
 * @returns {string[]} 合法收件人列表
 * @throws {Error} 存在非法地址或超出数量上限时抛出
 */
function validateRecipients(recipientsStr, maxCount) {
  var list = parseRecipients(recipientsStr);
  if (list.length > maxCount) {
    throw new Error('收件人数量不能超过 ' + maxCount + ' 个');
  }
  for (var i = 0; i < list.length; i++) {
    if (!isValidEmail(list[i])) {
      throw new Error('收件人地址格式不正确: ' + list[i].substring(0, 100));
    }
  }
  return list;
}

// 发送邮件
router.post('/send', checkUploadSize, upload.array('attachments', 20), async (req, res) => {
  try {
    const { smtpConfigId, to, cc, bcc, subject, body, isHtml } = req.body;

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

    // 检查附件总大小
    if (req.files && req.files.length > 0) {
      var totalSize = 0;
      req.files.forEach(function (f) { totalSize += f.size; });
      if (totalSize > 50 * 1024 * 1024) {
        cleanupFiles(req.files);
        return res.status(400).json({ error: '附件总大小不能超过50MB' });
      }
    }

    const [configs] = await pool.query(
      'SELECT * FROM smtp_configs WHERE id = ? AND user_id = ?',
      [smtpConfigId, req.user.id]
    );

    if (configs.length === 0) {
      cleanupFiles(req.files);
      return res.status(404).json({ error: 'SMTP配置不存在' });
    }

    const config = configs[0];

    // 校验收件人（to/cc/bcc 合计上限 200，逐个验证格式）
    try {
      validateRecipients(to, 200);
      if (cc) validateRecipients(cc, 200);
      if (bcc) validateRecipients(bcc, 200);
    } catch (valErr) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: valErr.message });
    }

    let transporter;

    try {
      transporter = await createSmtpTransport(config);
    } catch (transportErr) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'SMTP 连接不可用: ' + transportErr.message });
    }

    const fromEmail = buildFromAddress(config);
    const attachments = buildAttachments(req.files);
    const attachmentsInfo = buildAttachmentsInfo(req.files);

    if (isHtml === 'true' || isHtml === true) {
      // HTML邮件：拆分发送，嵌入追踪像素
      const allRecipients = parseRecipients(to);
      const ccRecipients = parseRecipients(cc);
      const bccRecipients = parseRecipients(bcc);
      const batchId = crypto.randomUUID();
      const logIds = [];

      // 解析前端传来的收件人姓名映射
      var recipientNamesMap = {};
      if (req.body.recipientNames) {
        try {
          recipientNamesMap = JSON.parse(req.body.recipientNames);
        } catch (e) {
          recipientNamesMap = {};
        }
      }

      // 合并所有收件人（to + cc + bcc），每人单独发送
      const allTargets = []
        .concat(allRecipients.map(function (r) { return { email: r, type: 'to' }; }))
        .concat(ccRecipients.map(function (r) { return { email: r, type: 'cc' }; }))
        .concat(bccRecipients.map(function (r) { return { email: r, type: 'bcc' }; }));

      let sent = 0;
      let failed = 0;
      const sendErrors = [];

      for (const target of allTargets) {
        const trackingId = crypto.randomUUID();

        try {
          // 根据收件人邮箱获取姓名，替换 {{recipient_name}}
          const targetEmail = extractEmailAddress(target.email);
          const recipientName = await getRecipientName(targetEmail, req.user.id, recipientNamesMap);
          const personalizedHtml = replaceRecipientName(body, recipientName);
          const trackedHtml = embedTrackingPixel(personalizedHtml, trackingId, req);

          const mailOptions = {
            from: fromEmail,
            to: target.email,
            subject: subject,
            html: trackedHtml,
            attachments: attachments
          };

          const info = await transporter.sendMail(mailOptions);

          const [result] = await pool.query(
            'INSERT INTO email_logs (user_id, smtp_config_id, from_email, to_email, cc_email, bcc_email, subject, body_text, body_html, status, tracking_id, trackable, batch_id, attachments, message_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [
              req.user.id,
              smtpConfigId,
              config.username,
              target.email,
              null,
              null,
              subject,
              null,
              trackedHtml,
              'success',
              trackingId,
              1,
              batchId,
              attachmentsInfo,
              info.messageId || null
            ]
          );
          logIds.push(result.insertId);
          sent++;
        } catch (sendErr) {
          // 逐收件人容错：单个失败不中断批次，汇总返回
          failed++;
          sendErrors.push({ email: target.email, error: sendErr.message });
          console.error('发送邮件给 ' + target.email + ' 失败:', sendErr.message);
          try {
            await pool.query(
              'INSERT INTO email_logs (user_id, smtp_config_id, from_email, to_email, subject, body_html, status, error_message, trackable, batch_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
              [req.user.id, smtpConfigId, config.username, target.email, subject, null, 'failed', sendErr.message, 0, batchId]
            );
          } catch (logErr) {
            console.error('记录失败日志出错:', logErr.message);
          }
        }
      }

      cleanupFiles(req.files);

      if (sent > 0 && logIds.length > 0) {
        enqueueSentEmailLearning(req.user.id, { logIds, batchId });
      }

      if (failed === 0) {
        res.json({ message: '邮件发送成功', logIds: logIds, batchId: batchId, sent: sent });
      } else if (sent === 0) {
        res.status(500).json({ error: '邮件发送失败', batchId: batchId, sent: 0, failed: failed, errors: sendErrors });
      } else {
        res.json({
          message: '部分邮件发送失败，其余已成功',
          batchId: batchId,
          logIds: logIds,
          sent: sent,
          failed: failed,
          errors: sendErrors
        });
      }
    } else {
      // 纯文本邮件：不拆分，不追踪
      const mailOptions = {
        from: fromEmail,
        to: to,
        cc: cc || undefined,
        bcc: bcc || undefined,
        subject: subject,
        text: body,
        attachments: attachments
      };

      const info = await transporter.sendMail(mailOptions);
      transporter.close();

      // 发送成功，清理本地附件文件
      cleanupFiles(req.files);

      const [plainRes] = await pool.query(
        'INSERT INTO email_logs (user_id, smtp_config_id, from_email, to_email, cc_email, bcc_email, subject, body_text, body_html, status, trackable, attachments, message_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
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
          'success',
          0,
          attachmentsInfo,
          info.messageId || null
        ]
      );

      if (plainRes && plainRes.insertId) {
        enqueueSentEmailLearning(req.user.id, { logIds: [plainRes.insertId] });
      }

      res.json({ message: '邮件发送成功', messageId: info.messageId });
    }
  } catch (err) {
    console.error('邮件发送失败:', err);
    cleanupFiles(req.files);

    try {
      await pool.query(
        'INSERT INTO email_logs (user_id, smtp_config_id, from_email, to_email, subject, status, error_message, trackable) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [req.user.id, req.body.smtpConfigId || null, null, req.body.to || null, req.body.subject || null, 'failed', err.message, 0]
      );
    } catch (logErr) {
      console.error('记录发送日志失败:', logErr);
    }

    res.status(500).json({ error: '邮件发送失败: ' + err.message });
  }
});

// 来源与投递结果相互独立。外部同步邮件无法判定发起方式，仅在「全部」里展示。
const logCategorySql = `CASE
  WHEN is_forward = 1 OR source = 'api' THEN 'system'
  WHEN source = 'server' THEN 'synced'
  WHEN scheduled_at IS NOT NULL OR subject LIKE '【节日祝福】%' THEN 'system'
  ELSE 'personal'
END`;

// 获取发送记录（按批次分组）
router.get('/logs', async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const pageSize = parseInt(req.query.pageSize) || 20;
    const offset = (page - 1) * pageSize;
    const filter = req.query.filter;

    // 构造筛选条件
    let whereSql = 'WHERE user_id = ?';
    const params = [req.user.id];
    if (filter === 'personal' || filter === 'system') {
      whereSql += ' AND (' + logCategorySql + ') = ?';
      params.push(filter);
    } else if (filter === 'normal') {
      // 兼容旧版客户端的普通发送和自动转发筛选。
      whereSql += ' AND (is_forward = 0 OR is_forward IS NULL)';
    } else if (filter === 'forward') {
      whereSql += ' AND is_forward = 1';
    }

    // 先筛选再分页，时间相同时按 id 排序，避免翻页时出现重复记录。
    const [logs] = await pool.query(
      `SELECT id, user_id, from_email, to_email, cc_email, bcc_email, subject, body_text, body_html,
              status, error_message, scheduled_at, sent_at, tracking_id, is_read, read_count,
              first_read_at, last_read_at, trackable, batch_id, attachments, is_forward, source,
              folder_name, ${logCategorySql} AS category
       FROM email_logs ${whereSql} ORDER BY COALESCE(scheduled_at, sent_at) DESC, id DESC LIMIT ? OFFSET ?`,
      params.concat([pageSize, offset])
    );

    const [totals] = await pool.query(
      `SELECT ${logCategorySql} AS category, is_forward, COUNT(*) AS total,
              COUNT(CASE WHEN status = 'failed' THEN 1 END) AS failed
       FROM email_logs WHERE user_id = ? GROUP BY category, is_forward`,
      [req.user.id]
    );
    const counts = { personal: 0, system: 0, all: 0 };
    let total = 0;
    let failed = 0;
    for (const row of totals) {
      counts.all += row.total;
      if (row.category !== 'synced') counts[row.category] += row.total;
      if ((filter === 'personal' || filter === 'system') && filter !== row.category) continue;
      if (filter === 'normal' && row.is_forward === 1) continue;
      if (filter === 'forward' && row.is_forward !== 1) continue;
      total += row.total;
      failed += row.failed;
    }

    // 按 batch_id 分组
    var groupedLogs = [];
    var batchMap = {};

    logs.forEach(function (log) {
      var groupKey = log.batch_id || ('single_' + log.id);
      if (batchMap[groupKey]) {
        var existingGroup = batchMap[groupKey];
        existingGroup.recipients.push(log);
        // 失败的收件人记录没有正文，用批次中其他记录的正文补齐，
        // 否则第一条恰好发送失败时，详情抽屉会显示「无内容」。
        if (!existingGroup.bodyHtml && log.body_html) {
          existingGroup.bodyHtml = stripTrackingPixels(log.body_html);
        }
        if (!existingGroup.bodyText && log.body_text) {
          existingGroup.bodyText = log.body_text;
        }
      } else {
        var group = {
          batchId: log.batch_id || null,
          subject: log.subject,
          fromEmail: log.from_email,
          status: log.status,
          errorMessage: log.error_message,
          scheduledAt: log.scheduled_at,
          sentAt: log.sent_at,
          trackable: log.trackable,
          isForward: log.is_forward === 1,
          source: log.source || 'local',
          category: log.category,
          folderName: log.folder_name || null,
          // 后台预览不展示追踪像素：否则打开详情抽屉就会触发 /api/email/track，
          // 把「自己预览」误记成「收件人已读」。DB 中存储的仍是发送时的原始正文。
          bodyHtml: log.body_html ? stripTrackingPixels(log.body_html) : null,
          bodyText: log.body_text || null,
          attachments: log.attachments ? (typeof log.attachments === 'string' ? JSON.parse(log.attachments) : log.attachments) : null,
          recipients: [log]
        };
        batchMap[groupKey] = group;
        groupedLogs.push(group);
      }
    });

    // 为每个分组计算汇总信息
    groupedLogs.forEach(function (group) {
      var totalRecipients = group.recipients.length;
      var readCount = 0;
      var trackableCount = 0;

      group.recipients.forEach(function (r) {
        if (isTrackableLogRow(r)) {
          trackableCount++;
          if (r.is_read === 1) readCount++;
        }
      });

      group.totalRecipients = totalRecipients;
      group.readCount = readCount;
      group.trackableCount = trackableCount;

      // 汇总展示用的收件人列表
      group.toEmails = group.recipients.map(function (r) { return r.to_email; }).join(', ');
    });

    res.json({
      logs: groupedLogs,
      counts,
      failed,
      pagination: {
        page: page,
        pageSize: pageSize,
        total
      }
    });
  } catch (err) {
    console.error('获取发送记录失败:', err);
    res.status(500).json({ error: '获取发送记录失败', detail: err.message });
  }
});

/**
 * 批量为追踪收件人列表附带逐次阅读事件总数 event_count
 * @param {Array<object>} logs
 * @returns {Promise<Array<object>>}
 */
async function attachTrackingEventCounts(logs) {
  if (!Array.isArray(logs) || logs.length === 0) return logs;
  const ids = logs.map(function (r) { return r.id; }).filter(Boolean);
  if (ids.length === 0) return logs;

  const placeholders = ids.map(function () { return '?'; }).join(',');
  const [counts] = await pool.query(
    'SELECT email_log_id, COUNT(*) AS event_count FROM email_tracking_events WHERE email_log_id IN (' + placeholders + ') GROUP BY email_log_id',
    ids
  );

  const countMap = {};
  counts.forEach(function (row) {
    countMap[row.email_log_id] = Number(row.event_count) || 0;
  });

  return logs.map(function (r) {
    return Object.assign({}, r, { event_count: countMap[r.id] || 0 });
  });
}

// 获取批次追踪详情
router.get('/logs/tracking/:batchId', async (req, res) => {
  try {
    const { batchId } = req.params;

    const [logs] = await pool.query(
      'SELECT id, to_email, cc_email, bcc_email, status, error_message, is_read, read_count, first_read_at, last_read_at, trackable, tracking_id FROM email_logs WHERE batch_id = ? AND user_id = ?',
      [batchId, req.user.id]
    );

    if (logs.length === 0) {
      return res.status(404).json({ error: '记录不存在' });
    }

    const recipients = await attachTrackingEventCounts(logs);
    res.json({ recipients: recipients });
  } catch (err) {
    console.error('获取追踪详情失败:', err);
    res.status(500).json({ error: '获取追踪详情失败' });
  }
});

// 获取单条记录追踪详情
router.get('/logs/tracking-single/:id', async (req, res) => {
  try {
    const { id } = req.params;

    const [logs] = await pool.query(
      'SELECT id, to_email, cc_email, bcc_email, status, error_message, is_read, read_count, first_read_at, last_read_at, trackable, tracking_id FROM email_logs WHERE id = ? AND user_id = ?',
      [id, req.user.id]
    );

    if (logs.length === 0) {
      return res.status(404).json({ error: '记录不存在' });
    }

    const recipients = await attachTrackingEventCounts(logs);
    res.json({ recipients: recipients });
  } catch (err) {
    console.error('获取追踪详情失败:', err);
    res.status(500).json({ error: '获取追踪详情失败' });
  }
});

// 获取单条发送记录的逐次阅读追踪事件明细
router.get('/logs/tracking-events/:logId', async (req, res) => {
  try {
    const logId = parseInt(req.params.logId, 10);
    if (!Number.isInteger(logId) || logId <= 0) {
      return res.status(400).json({ error: '无效的记录 ID' });
    }

    const [logs] = await pool.query(
      'SELECT id, to_email, status, error_message, is_read, read_count, first_read_at, last_read_at, trackable, tracking_id FROM email_logs WHERE id = ? AND user_id = ?',
      [logId, req.user.id]
    );

    if (logs.length === 0) {
      return res.status(404).json({ error: '记录不存在' });
    }

    const [events] = await pool.query(
      'SELECT id, read_at, ip_address, location, user_agent, client_name, device_type, os_name, is_proxy, proxy_name FROM email_tracking_events WHERE email_log_id = ? ORDER BY read_at DESC, id DESC LIMIT 100',
      [logId]
    );

    const [countRows] = await pool.query(
      'SELECT COUNT(*) AS total FROM email_tracking_events WHERE email_log_id = ?',
      [logId]
    );

    res.json({
      recipient: logs[0],
      events: events,
      total: Number(countRows[0] && countRows[0].total) || 0
    });
  } catch (err) {
    console.error('获取追踪事件明细失败:', err);
    res.status(500).json({ error: '获取追踪事件明细失败' });
  }
});

// 删除发送记录（支持单条和批量，物理删除）
router.post('/logs/delete', async (req, res) => {
  try {
    const { ids, batchIds, forceLocal } = req.body;

    // 行 id 必须是正整数；批次 UUID 必须放在 batchIds 里。
    // 若把 UUID 传进 ids，MySQL 会把它弱转为前导数字（'5b9b-...' → 5），
    // 结果删掉完全无关的记录，所以这里严格校验、宁可直接报错。
    const rowIds = Array.isArray(ids)
      ? ids.filter(function (v) { return Number.isInteger(v) && v > 0; })
      : [];
    const batchList = Array.isArray(batchIds)
      ? batchIds.filter(function (v) { return typeof v === 'string' && v.length > 0; })
      : [];

    if (rowIds.length !== (Array.isArray(ids) ? ids.length : 0) ||
        batchList.length !== (Array.isArray(batchIds) ? batchIds.length : 0)) {
      return res.status(400).json({ error: '无效的记录 ID' });
    }

    if (rowIds.length === 0 && batchList.length === 0) {
      return res.status(400).json({ error: '请选择要删除的记录' });
    }

    var whereParts = [];
    var whereParams = [];
    if (rowIds.length > 0) {
      whereParts.push('id IN (' + rowIds.map(function () { return '?'; }).join(',') + ')');
      whereParams = whereParams.concat(rowIds);
    }
    if (batchList.length > 0) {
      whereParts.push('batch_id IN (' + batchList.map(function () { return '?'; }).join(',') + ')');
      whereParams = whereParams.concat(batchList);
    }

    // 验证所有记录都属于当前用户
    const [rows] = await pool.query(
      'SELECT id, status, batch_id, smtp_config_id, uid, folder_name, source FROM email_logs WHERE (' + whereParts.join(' OR ') + ') AND user_id = ?',
      whereParams.concat([req.user.id])
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: '记录不存在' });
    }

    // 收集需要取消定时器的记录ID
    const pendingIds = rows.filter(function (r) { return r.status === 'pending'; }).map(function (r) { return r.id; });
    pendingIds.forEach(function (id) {
      cancelTimer(id);
    });

    const deleteIds = rows.map(function (r) { return r.id; });

    // 除非用户强制只删本地，否则先尝试从邮件服务器删除
    let serverResult = { successIds: [], failedIds: [], errors: [] };
    if (!forceLocal) {
      const recordsWithUid = rows.filter(function (r) {
        return r.uid && r.folder_name && r.smtp_config_id;
      });
      if (recordsWithUid.length > 0) {
        try {
          serverResult = await deleteSentEmailsFromServer(req.user.id, recordsWithUid);
        } catch (err) {
          console.error('从邮件服务器删除失败:', err);
          serverResult.failedIds = recordsWithUid.map(function (r) { return r.id; });
          serverResult.errors = recordsWithUid.map(function (r) {
            return { id: r.id, error: '服务器删除异常' };
          });
        }
      }
    }

    // 如果有服务器删除失败且未强制删除本地，返回失败信息让用户决定
    if (!forceLocal && serverResult.failedIds.length > 0) {
      return res.status(409).json({
        error: '部分邮件从服务器删除失败',
        serverFailedIds: serverResult.failedIds,
        serverErrors: serverResult.errors,
        serverSuccessIds: serverResult.successIds,
        totalIds: deleteIds
      });
    }

    // 物理删除本地记录
    const deletePlaceholders = deleteIds.map(function () { return '?'; }).join(',');
    await pool.query(
      'DELETE FROM email_logs WHERE id IN (' + deletePlaceholders + ') AND user_id = ?',
      deleteIds.concat([req.user.id])
    );

    res.json({
      message: '记录已删除',
      deletedCount: rows.length,
      serverDeletedCount: serverResult.successIds.length
    });
  } catch (err) {
    console.error('删除发送记录失败:', err);
    res.status(500).json({ error: '删除发送记录失败' });
  }
});

module.exports = router;
