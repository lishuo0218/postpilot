const express = require('express');
const crypto = require('crypto');
const { pool } = require('../config/database');

const { unifiedAuth } = require('../middleware/unifiedAuth');
const { createSmtpTransport, buildFromAddress, sanitizeDisplayName } = require('../utils/smtpTransport');
const { isValidEmail } = require('../utils/recipientHelper');
const { parseServiceAttachments } = require('../utils/serviceAttachments');

const router = express.Router();

// 统一认证中间件：支持 mTLS、JWT Bearer、API Token（兼容）
// 服务间调用优先使用 mTLS 或 JWT，兼容旧版 API Token
router.use(unifiedAuth({ requireAuth: true, allowService: true }));

/**
 * POST /api/service/send
 *
 * 服务间调用：发送邮件
 *
 * 请求体：
 * - to: string | string[] 收件人（必填）
 * - subject: string 邮件主题（必填）
 * - html: string HTML内容（html和text至少填一个）
 * - text: string 纯文本内容
 * - cc: string | string[] 抄送（可选）
 * - bcc: string | string[] 密送（可选）
 * - smtpConfigId: number 指定SMTP配置ID（可选，不指定则用默认配置）
 * - fromName: string 发件人名称（可选，不指定则使用SMTP配置中的sender_name）
 * - replyTo: string 回复地址（可选，收件人回复邮件时会发送到此地址）
 * - attachments: array 附件列表（可选，最多 5 个、解码后总计不超过 5MB；元素含 filename / content(base64) / contentType；不写入 email_logs）
 *
 * 响应：
 * - success: boolean
 * - message: string
 * - data: { sent: number, failed: number, errors: array }
 */
router.post('/send', async (req, res) => {
  try {
    const { to, subject, html, text, cc, bcc, smtpConfigId, fromName, replyTo, templateId, variables, attachments } = req.body;

    const parsedAttachments = parseServiceAttachments(attachments);
    if (!parsedAttachments.ok) {
      return res.status(400).json({ success: false, error: parsedAttachments.error });
    }

    // 模板渲染：templateId 指向 email_templates，{{key}} 占位用 variables 替换
    // （变量值原样注入，HTML 片段不转义；未提供的变量保留占位符原样）
    let finalSubject = subject;
    let finalHtml = html;
    let finalText = text;
    if (templateId) {
      const [tpls] = await pool.query(
        'SELECT subject, html_content FROM email_templates WHERE id = ? AND user_id = ?',
        [templateId, req.apiToken.userId]
      );
      if (tpls.length === 0) {
        return res.status(404).json({ success: false, error: '模板不存在' });
      }
      const render = (tpl) => String(tpl || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (m, key) =>
        variables && Object.prototype.hasOwnProperty.call(variables, key) ? String(variables[key]) : m
      );
      finalSubject = render(subject || tpls[0].subject);
      finalHtml = render(tpls[0].html_content);
    }

    // 参数校验
    if (!to) {
      return res.status(400).json({ success: false, error: '收件人不能为空' });
    }
    if (!finalSubject) {
      return res.status(400).json({ success: false, error: '邮件主题不能为空' });
    }
    if (!finalHtml && !finalText) {
      return res.status(400).json({ success: false, error: '邮件内容不能为空' });
    }

    // 获取 SMTP 配置
    let config;
    if (smtpConfigId) {
      const [configs] = await pool.query(
        'SELECT * FROM smtp_configs WHERE id = ? AND user_id = ?',
        [smtpConfigId, req.apiToken.userId]
      );
      if (configs.length === 0) {
        return res.status(404).json({ success: false, error: 'SMTP配置不存在' });
      }
      config = configs[0];
    } else {
      // 使用默认SMTP配置
      const [configs] = await pool.query(
        'SELECT * FROM smtp_configs WHERE user_id = ? AND is_default = 1 LIMIT 1',
        [req.apiToken.userId]
      );
      if (configs.length === 0) {
        return res.status(400).json({ success: false, error: '未找到默认SMTP配置，请在邮局中配置SMTP' });
      }
      config = configs[0];
    }

    // 创建 transporter（工厂内含 SSRF 校验与超时，host 指向内网时直接拒绝）
    let transporter;
    try {
      transporter = await createSmtpTransport(config);
    } catch (transportErr) {
      return res.status(400).json({ success: false, error: 'SMTP 连接不可用: ' + transportErr.message });
    }

    // 构建发件人：fromName 同样可能被用于邮件头，统一净化
    const fromEmail = buildFromAddress({ sender_name: sanitizeDisplayName(fromName || config.sender_name), username: config.username });

    // 校验收件人格式并限制数量（防误发与 header 注入）
    const recipientLists = { to: Array.isArray(to) ? to : [to], cc: cc ? (Array.isArray(cc) ? cc : [cc]) : [], bcc: bcc ? (Array.isArray(bcc) ? bcc : [bcc]) : [] };
    const totalCount = recipientLists.to.length + recipientLists.cc.length + recipientLists.bcc.length;
    if (totalCount === 0 || totalCount > 200) {
      return res.status(400).json({ success: false, error: '收件人数量需在 1-200 之间' });
    }
    for (const [fieldName, list] of Object.entries(recipientLists)) {
      for (const addr of list) {
        if (!isValidEmail(addr)) {
          return res.status(400).json({ success: false, error: fieldName + ' 地址格式不正确: ' + String(addr).substring(0, 100) });
        }
      }
    }

    // 标准化收件人列表
    const toList = recipientLists.to;
    const ccList = recipientLists.cc;
    const bccList = recipientLists.bcc;

    const batchId = crypto.randomUUID();
    let sent = 0;
    let failed = 0;
    const errors = [];

    // 逐个发送（便于追踪每个收件人的状态）
    for (const recipient of toList) {
      try {
        const mailOptions = {
          from: fromEmail,
          to: recipient,
          cc: ccList.length > 0 ? ccList.join(', ') : undefined,
          bcc: bccList.length > 0 ? bccList.join(', ') : undefined,
          replyTo: replyTo || undefined,
          subject: finalSubject,
          html: finalHtml || undefined,
          text: finalText || undefined,
          attachments: parsedAttachments.attachments.length > 0 ? parsedAttachments.attachments : undefined
        };

        const info = await transporter.sendMail(mailOptions);

        // 记录发送日志
        await pool.query(
          'INSERT INTO email_logs (user_id, smtp_config_id, from_email, to_email, cc_email, bcc_email, subject, body_text, body_html, status, batch_id, message_id, source, trackable) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [
            req.apiToken.userId,
            config.id,
            config.username,
            recipient,
            ccList.length > 0 ? ccList.join(', ') : null,
            bccList.length > 0 ? bccList.join(', ') : null,
            finalSubject,
            finalText || null,
            finalHtml || null,
            'success',
            batchId,
            info.messageId || null,
            'api',
            // API 发送未嵌入追踪像素（无 tracking_id），标记为不可追踪，
            // 否则会被统计成「可追踪但永远未读」。
            0
          ]
        );

        sent++;
      } catch (err) {
        console.error('发送邮件给 ' + recipient + ' 失败:', err.message);

        await pool.query(
          'INSERT INTO email_logs (user_id, smtp_config_id, from_email, to_email, subject, body_text, body_html, status, error_message, batch_id, source, trackable) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [
            req.apiToken.userId,
            config.id,
            config.username,
            recipient,
            finalSubject,
            finalText || null,
            finalHtml || null,
            'failed',
            err.message,
            batchId,
            'api',
            0
          ]
        );

        failed++;
        errors.push({ email: recipient, error: err.message });
      }
    }

    transporter.close();

    // 更新 Token 最后使用时间（仅 API Token 有数据库记录）
    if (req.apiToken.authMethod === 'api_token' && typeof req.apiToken.id === 'number') {
      try {
        await pool.query(
          'UPDATE api_tokens SET last_used_at = NOW() WHERE id = ?',
          [req.apiToken.id]
        );
      } catch (e) {
        // 忽略更新失败
      }
    }

    res.json({
      success: true,
      message: '邮件发送完成',
      data: {
        batchId: batchId,
        sent: sent,
        failed: failed,
        errors: errors.length > 0 ? errors : undefined
      }
    });
  } catch (err) {
    console.error('服务间邮件发送失败:', err);
    res.status(500).json({ success: false, error: '邮件发送失败: ' + err.message });
  }
});

/**
 * GET /api/service/smtp-configs
 *
 * 服务间调用：获取SMTP配置列表（不含密码）
 */
router.get('/smtp-configs', async (req, res) => {
  try {
    const [configs] = await pool.query(
      'SELECT id, name, host, port, username, sender_name, secure, is_default FROM smtp_configs WHERE user_id = ? ORDER BY is_default DESC, created_at DESC',
      [req.apiToken.userId]
    );
    res.json({ success: true, data: configs });
  } catch (err) {
    console.error('获取SMTP配置失败:', err);
    res.status(500).json({ success: false, error: '获取SMTP配置失败' });
  }
});

/**
 * GET /api/service/templates
 *
 * 服务间调用：获取邮件模板列表
 */
router.get('/templates', async (req, res) => {
  try {
    const [templates] = await pool.query(
      'SELECT id, name, subject, html_content FROM email_templates WHERE user_id = ? ORDER BY updated_at DESC',
      [req.apiToken.userId]
    );
    res.json({ success: true, data: templates });
  } catch (err) {
    console.error('获取模板列表失败:', err);
    res.status(500).json({ success: false, error: '获取模板列表失败' });
  }
});

/**
 * POST /api/service/templates
 *
 * 服务间调用：创建邮件模板
 */
router.post('/templates', async (req, res) => {
  try {
    const { name, subject, htmlContent } = req.body;

    if (!name || !htmlContent) {
      return res.status(400).json({ success: false, error: '模板名称和内容不能为空' });
    }

    const [result] = await pool.query(
      'INSERT INTO email_templates (user_id, name, subject, html_content) VALUES (?, ?, ?, ?)',
      [req.apiToken.userId, name, subject || null, htmlContent]
    );

    res.json({ success: true, message: '模板创建成功', data: { id: result.insertId } });
  } catch (err) {
    console.error('创建模板失败:', err);
    res.status(500).json({ success: false, error: '创建模板失败' });
  }
});

module.exports = router;
