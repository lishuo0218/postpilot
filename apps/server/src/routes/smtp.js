const { insertResource, usage } = require('../services/beta');
const express = require('express');
const { pool } = require('../config/database');
const { encrypt, decrypt } = require('../utils/encryption');
const { authMiddleware } = require('../middleware/auth');
const { getWecomPushSettings, sendTestPush, WECOM_MESSAGE_MODES } = require('../services/wecomPush');
const { getFeishuPushConfig, getFeishuReceiveIdType, sendFeishuTestPush } = require('../services/feishuPush');
const { startIdleForUser, stopIdleForAccount } = require('../services/inboxIdle');
const { createSmtpTransport } = require('../utils/smtpTransport');
const { assertPublicImapHost, assertPublicSmtpHost } = require('../utils/netGuard');
const { sanitizeDisplayName } = require('../utils/smtpTransport');
const { classifyMailError } = require('../utils/mailErrorHelper');

const router = express.Router();

/**
 * 校验 SMTP 出站参数：host SSRF、端口范围、sender_name 净化
 * @returns {{ host, port, sender_name }} 校验后的字段
 * @throws {Error} 校验失败时抛出，由调用方返回 400
 */
async function validateSmtpOutbound({ host, port, sender_name }) {
  // SSRF 防护：SMTP 服务器不允许指向回环/私网/链路本地/保留地址
  await assertPublicSmtpHost(host);

  const portNum = parseInt(port, 10);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    throw new Error('端口必须是 1-65535 之间的整数');
  }

  // sender_name 会进入 From 头，剥离可破坏邮件头结构的字符
  const cleanSender = sender_name ? sanitizeDisplayName(sender_name) : null;

  return { host, port: portNum, sender_name: cleanSender || null };
}

router.use(authMiddleware);

/**
 * 依据用户的 IDLE 开关（inbox_settings.use_idle）重建其所有 IMAP 账号的实时监听。
 * IDLE 连接持有配置的内存快照，增/改配置后必须重建才能生效：
 * - 新账号才会被监听
 * - 改密/改服务器后旧连接不会拿着旧凭据无限重连失败
 */
async function rebuildUserIdle(userId) {
  try {
    const [rows] = await pool.query(
      'SELECT use_idle FROM inbox_settings WHERE user_id = ?',
      [userId]
    );
    // 无设置记录时默认开启（与 schema DEFAULT 1 及前端默认一致）
    if (rows.length === 0 || rows[0].use_idle === 1) {
      await startIdleForUser(userId);
    }
  } catch (err) {
    console.error('重建用户IDLE监听失败:', err.message);
  }
}

router.get('/quota', async (req, res) => {
  try {
    const [mailboxes, inbox, sent, tokens] = await Promise.all(
      ['mailboxes', 'inbox', 'sent', 'tokens'].map(key => usage(pool, req.user.id, key))
    );
    res.json({ mailboxes, inbox, sent, tokens });
  } catch {
    res.status(500).json({ error: '读取配额失败' });
  }
});

router.get('/', async (req, res) => {
  try {
    const [configs] = await pool.query(
      'SELECT id, name, host, port, username, sender_name, secure, is_default, imap_host, imap_port, imap_secure, created_at, updated_at FROM smtp_configs WHERE user_id = ? ORDER BY is_default DESC, created_at DESC',
      [req.user.id]
    );
    res.json({ configs });
  } catch (err) {
    console.error('获取SMTP配置失败:', err);
    res.status(500).json({ error: '获取SMTP配置失败' });
  }
});

router.post('/', async (req, res) => {
  try {
    const { name, username, password, secure, imap_host, imap_port, imap_secure } = req.body;
    let { host, port, sender_name } = req.body;

    if (!name || !host || !port || !username || !password) {
      return res.status(400).json({ error: '所有字段均为必填' });
    }

    // SSRF 防护：IMAP 地址不允许指向内网/保留地址
    if (imap_host) {
      try {
        await assertPublicImapHost(imap_host);
      } catch (guardErr) {
        return res.status(400).json({ error: guardErr.message });
      }
    }

    // SMTP 出站校验：host SSRF、端口范围、sender_name 净化
    let outbound;
    try {
      outbound = await validateSmtpOutbound({ host, port, sender_name });
    } catch (guardErr) {
      return res.status(400).json({ error: guardErr.message });
    }
    host = outbound.host;
    port = outbound.port;
    sender_name = outbound.sender_name;

    const { encrypted, iv } = encrypt(password);

    const [result] = await insertResource(req.user.id, 'mailboxes',
      'INSERT INTO smtp_configs (user_id, name, host, port, username, sender_name, password_encrypted, encryption_iv, secure, imap_host, imap_port, imap_secure) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [req.user.id, name, host, port, username, sender_name || null, encrypted, iv, secure ? 1 : 0, imap_host || null, imap_port || 993, imap_secure === undefined ? 1 : (imap_secure ? 1 : 0)]
    );

    // 新增带 IMAP 的配置后重建 IDLE 监听，让新账号立即生效
    if (imap_host) {
      await rebuildUserIdle(req.user.id);
    }

    res.json({ message: 'SMTP配置添加成功', id: result.insertId });
  } catch (err) {
    if (err.code === 'QUOTA_FULL') return res.status(409).json({ error: err.message, code: err.code });
    console.error('添加SMTP配置失败:', err);
    res.status(500).json({ error: '添加SMTP配置失败' });
  }
});

router.put('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { name, username, password, secure, imap_host, imap_port, imap_secure } = req.body;
    let { host, port, sender_name } = req.body;

    const [existing] = await pool.query(
      'SELECT * FROM smtp_configs WHERE id = ? AND user_id = ?',
      [id, req.user.id]
    );

    if (existing.length === 0) {
      return res.status(404).json({ error: 'SMTP配置不存在' });
    }

    // 部分更新时回退到数据库中的旧值，避免未传字段被置 NULL
    const effHost = host || existing[0].host;
    const effPort = (port === undefined || port === null || port === '') ? existing[0].port : port;
    const effSender = sender_name === undefined ? existing[0].sender_name : sender_name;

    // SSRF 防护：IMAP 地址不允许指向内网/保留地址
    if (imap_host) {
      try {
        await assertPublicImapHost(imap_host);
      } catch (guardErr) {
        return res.status(400).json({ error: guardErr.message });
      }
    }

    // SMTP 出站校验：host SSRF、端口范围、sender_name 净化
    try {
      const outbound = await validateSmtpOutbound({ host: effHost, port: effPort, sender_name: effSender });
      host = outbound.host;
      port = outbound.port;
      sender_name = outbound.sender_name;
    } catch (guardErr) {
      return res.status(400).json({ error: guardErr.message });
    }

    if (password) {
      const { encrypted, iv } = encrypt(password);
      await pool.query(
        'UPDATE smtp_configs SET name=?, host=?, port=?, username=?, sender_name=?, password_encrypted=?, encryption_iv=?, secure=?, imap_host=?, imap_port=?, imap_secure=? WHERE id=? AND user_id=?',
        [name, host, port, username, sender_name || null, encrypted, iv, secure ? 1 : 0, imap_host || null, imap_port || 993, imap_secure === undefined ? 1 : (imap_secure ? 1 : 0), id, req.user.id]
      );
    } else {
      await pool.query(
        'UPDATE smtp_configs SET name=?, host=?, port=?, username=?, sender_name=?, secure=?, imap_host=?, imap_port=?, imap_secure=? WHERE id=? AND user_id=?',
        [name, host, port, username, sender_name || null, secure ? 1 : 0, imap_host || null, imap_port || 993, imap_secure === undefined ? 1 : (imap_secure ? 1 : 0), id, req.user.id]
      );
    }

    // 配置变更后重建 IDLE 监听：改密/改服务器用新凭据重连；
    // 移除了 IMAP 配置则停掉该账号的监听
    if (!imap_host) {
      stopIdleForAccount(parseInt(id, 10));
    } else {
      await rebuildUserIdle(req.user.id);
    }

    res.json({ message: 'SMTP配置更新成功' });
  } catch (err) {
    console.error('更新SMTP配置失败:', err);
    res.status(500).json({ error: '更新SMTP配置失败' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const [existing] = await pool.query(
      'SELECT id FROM smtp_configs WHERE id = ? AND user_id = ?',
      [req.params.id, req.user.id]
    );

    if (existing.length === 0) {
      return res.status(404).json({ error: 'SMTP配置不存在' });
    }

    await pool.query('DELETE FROM smtp_configs WHERE id = ? AND user_id = ?', [
      req.params.id,
      req.user.id
    ]);

    // 停掉该账号的 IDLE 监听，避免配置删除后连接残留、
    // 且拉取的新邮件因外键约束无法入库而持续报错
    stopIdleForAccount(parseInt(req.params.id, 10));

    res.json({ message: 'SMTP配置已删除' });
  } catch (err) {
    console.error('删除SMTP配置失败:', err);
    res.status(500).json({ error: '删除SMTP配置失败' });
  }
});

router.put('/:id/default', async (req, res) => {
  try {
    const { id } = req.params;

    const [existing] = await pool.query(
      'SELECT id FROM smtp_configs WHERE id = ? AND user_id = ?',
      [id, req.user.id]
    );

    if (existing.length === 0) {
      return res.status(404).json({ error: 'SMTP配置不存在' });
    }

    await pool.query('UPDATE smtp_configs SET is_default = 0 WHERE user_id = ?', [req.user.id]);
    await pool.query('UPDATE smtp_configs SET is_default = 1 WHERE id = ? AND user_id = ?', [
      id,
      req.user.id
    ]);

    res.json({ message: '默认SMTP配置已设置' });
  } catch (err) {
    console.error('设置默认SMTP配置失败:', err);
    res.status(500).json({ error: '设置默认SMTP配置失败' });
  }
});

// 保存前测试未保存（或编辑中）的邮箱收发连接
router.post('/test-draft', async (req, res) => {
  try {
    const { config_id, username, password, secure, imap_host, imap_port, imap_secure } = req.body;
    let { host, port } = req.body;

    if (!host || !port || !username) {
      return res.status(400).json({ error: '请先填写邮箱地址和服务器信息' });
    }

    let plainPassword = password || '';
    if (!plainPassword && config_id) {
      const [rows] = await pool.query(
        'SELECT password_encrypted, encryption_iv FROM smtp_configs WHERE id = ? AND user_id = ?',
        [config_id, req.user.id]
      );
      if (rows.length === 0) {
        return res.status(404).json({ error: '邮箱配置不存在' });
      }
      plainPassword = decrypt(rows[0].password_encrypted, rows[0].encryption_iv);
    }

    if (!plainPassword) {
      return res.status(400).json({ error: '请输入授权码或应用专用密码' });
    }

    // SMTP 参数与 SSRF 校验
    let outbound;
    try {
      outbound = await validateSmtpOutbound({ host, port });
    } catch (guardErr) {
      return res.status(400).json({ error: guardErr.message });
    }
    host = outbound.host;
    port = outbound.port;

    const hasImap = Boolean(imap_host && String(imap_host).trim());
    const cleanImapHost = hasImap ? String(imap_host).trim() : '';
    const cleanImapPort = imap_port ? parseInt(imap_port, 10) : 993;

    if (hasImap) {
      try {
        await assertPublicImapHost(cleanImapHost);
      } catch (guardErr) {
        return res.status(400).json({ error: guardErr.message });
      }
      if (!Number.isInteger(cleanImapPort) || cleanImapPort < 1 || cleanImapPort > 65535) {
        return res.status(400).json({ error: 'IMAP 端口必须是 1-65535 之间的整数' });
      }
    }

    const { encrypted, iv } = encrypt(plainPassword);

    const testSmtpTask = async () => {
      let transporter;
      try {
        transporter = await createSmtpTransport({
          host,
          port,
          secure: secure ? 1 : 0,
          username: String(username).trim(),
          password_encrypted: encrypted,
          encryption_iv: iv,
        }, { connectionTimeout: 12000, greetingTimeout: 12000, socketTimeout: 15000 });
        await transporter.verify();
        return { ok: true, error: null };
      } catch (err) {
        return { ok: false, error: classifyMailError(err, 'smtp') };
      } finally {
        if (transporter) {
          try { transporter.close(); } catch { /* ignore */ }
        }
      }
    };

    const testImapTask = async () => {
      if (!hasImap) return { ok: true, skipped: true, error: null };
      const { createImapClient, gracefulLogout } = require('../utils/imapClient');
      let client;
      try {
        client = createImapClient({
          host: cleanImapHost,
          port: cleanImapPort,
          secure: imap_secure === undefined ? true : Boolean(imap_secure),
          auth: {
            user: String(username).trim(),
            pass: plainPassword,
          },
          logger: false,
        }, '[IMAP预检 ' + String(username).trim() + ']');
        await client.connect();
        await client.mailboxOpen('INBOX');
        await client.mailboxClose();
        await gracefulLogout(client);
        return { ok: true, skipped: false, error: null };
      } catch (err) {
        if (client) {
          try { await gracefulLogout(client); } catch { /* ignore */ }
        }
        return { ok: false, skipped: false, error: classifyMailError(err, 'imap') };
      }
    };

    const [smtpResult, imapResult] = await Promise.all([testSmtpTask(), testImapTask()]);
    const ok = smtpResult.ok && imapResult.ok;

    res.json({
      ok,
      smtp: smtpResult,
      imap: imapResult,
    });
  } catch (err) {
    console.error('邮箱预检测试失败:', err);
    res.status(500).json({ error: '连接检测失败，请稍后重试' });
  }
});

router.post('/test/:id', async (req, res) => {
  try {
    const [configs] = await pool.query(
      'SELECT * FROM smtp_configs WHERE id = ? AND user_id = ?',
      [req.params.id, req.user.id]
    );

    if (configs.length === 0) {
      return res.status(404).json({ error: 'SMTP配置不存在' });
    }

    const config = configs[0];

    // SSRF 防护：历史遗留的内网配置也会在测试时被拦下
    let transporter;
    try {
      transporter = await createSmtpTransport(config);
    } catch (transportErr) {
      const info = classifyMailError(transportErr, 'smtp');
      return res.status(400).json({ error: info.summary, hint: info.hint, code: info.code, raw: info.raw });
    }

    await transporter.verify();
    transporter.close();

    res.json({ message: '发信 (SMTP) 连接正常' });
  } catch (err) {
    console.error('SMTP测试失败:', err);
    const info = classifyMailError(err, 'smtp');
    res.status(400).json({ error: info.summary, hint: info.hint, code: info.code, raw: info.raw });
  }
});

// IMAP 连接测试
router.post('/test-imap/:id', async (req, res) => {
  try {
    const [configs] = await pool.query(
      'SELECT * FROM smtp_configs WHERE id = ? AND user_id = ?',
      [req.params.id, req.user.id]
    );

    if (configs.length === 0) {
      return res.status(404).json({ error: 'SMTP配置不存在' });
    }

    const config = configs[0];

    if (!config.imap_host) {
      return res.status(400).json({ error: '未配置收信 (IMAP) 服务器地址' });
    }

    // SSRF 防护：拒绝连接内网/保留地址
    try {
      await assertPublicImapHost(config.imap_host);
    } catch (guardErr) {
      return res.status(400).json({ error: guardErr.message });
    }

    const password = decrypt(config.password_encrypted, config.encryption_iv);
    const { createImapClient, gracefulLogout } = require('../utils/imapClient');

    const client = createImapClient({
      host: config.imap_host,
      port: config.imap_port || 993,
      secure: config.imap_secure === 1,
      auth: {
        user: config.username,
        pass: password
      },
      logger: false
    }, '[IMAP测试 ' + config.username + ']');

    await client.connect();
    await client.mailboxOpen('INBOX');
    await client.mailboxClose();
    await gracefulLogout(client);

    res.json({ message: '收信 (IMAP) 连接正常' });
  } catch (err) {
    console.error('IMAP测试失败:', err);
    const info = classifyMailError(err, 'imap');
    res.status(400).json({ error: info.summary, hint: info.hint, code: info.code, raw: info.raw });
  }
});

// ====== 企业微信推送配置 ======

// 获取企业微信推送配置
router.get('/wecom-push/settings', async (req, res) => {
  try {
    const settings = await getWecomPushSettings(req.user.id);

    // 额外获取微信AI模型配置
    let wecomAiModel = null;
    try {
      const [rows] = await pool.query(
        'SELECT wecom_ai_model FROM inbox_settings WHERE user_id = ?',
        [req.user.id]
      );
      if (rows.length > 0) {
        wecomAiModel = rows[0].wecom_ai_model || null;
      }
    } catch (e) { /* 忽略 */ }

    res.json({ settings: settings, wecom_ai_model: wecomAiModel });
  } catch (err) {
    console.error('获取企业微信推送配置失败:', err);
    res.status(500).json({ error: '获取企业微信推送配置失败' });
  }
});

// 保存企业微信推送配置
router.post('/wecom-push/settings', async (req, res) => {
  try {
    const {
      wecom_push_enabled, wecom_corp_id, wecom_agent_id, wecom_corp_secret, wecom_to_user,
      wecom_ai_model, wecom_message_mode
    } = req.body;

    if (wecom_message_mode !== undefined && !Object.values(WECOM_MESSAGE_MODES).includes(wecom_message_mode)) {
      return res.status(400).json({ error: '无效的推送消息模式' });
    }

    // 开启推送时校验必填项
    if (wecom_push_enabled) {
      if (!wecom_corp_id || !wecom_corp_id.trim()) {
        return res.status(400).json({ error: '开启推送时必须填写企业ID' });
      }
      if (!wecom_agent_id || !wecom_agent_id.trim()) {
        return res.status(400).json({ error: '开启推送时必须填写应用Agent ID' });
      }
    }

    const enabledVal = wecom_push_enabled ? 1 : 0;
    const corpIdVal = (wecom_corp_id || '').trim() || null;
    const agentIdVal = (wecom_agent_id || '').trim() || null;
    const toUserVal = (wecom_to_user || '').trim() || null;
    const aiModelVal = (wecom_ai_model || '').trim() || null;
    const modeVal = wecom_message_mode ?? null;

    // wecom_to_user 是回调时反查用户的唯一键（findUserByWechatId），不允许跨用户重复绑定，
    // 否则一个企微账号发来的指令会操作另一个用户的邮箱
    if (toUserVal) {
      const [dup] = await pool.query(
        'SELECT user_id FROM inbox_settings WHERE wecom_to_user = ? AND user_id <> ? LIMIT 1',
        [toUserVal, req.user.id]
      );
      if (dup.length > 0) {
        return res.status(409).json({ error: '该企业微信账号已被其他用户绑定，如有疑问请联系管理员' });
      }
    }

    // 如果传了新的 corp_secret，则加密后保存
    if (wecom_corp_secret && wecom_corp_secret.trim()) {
      const { encrypted, iv } = encrypt(wecom_corp_secret.trim());
      await pool.query(
        `INSERT INTO inbox_settings
           (user_id, wecom_push_enabled, wecom_corp_id, wecom_agent_id, wecom_corp_secret_encrypted, wecom_encryption_iv, wecom_to_user, wecom_ai_model, wecom_message_mode)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, 'personal'))
         ON DUPLICATE KEY UPDATE wecom_push_enabled = ?, wecom_corp_id = ?, wecom_agent_id = ?,
           wecom_corp_secret_encrypted = ?, wecom_encryption_iv = ?, wecom_to_user = ?, wecom_ai_model = ?,
           wecom_message_mode = COALESCE(?, wecom_message_mode)`,
        [req.user.id, enabledVal, corpIdVal, agentIdVal, encrypted, iv, toUserVal, aiModelVal, modeVal,
          enabledVal, corpIdVal, agentIdVal, encrypted, iv, toUserVal, aiModelVal, modeVal]
      );
    } else {
      // 未传 corp_secret，保留原密码
      await pool.query(
        `INSERT INTO inbox_settings
           (user_id, wecom_push_enabled, wecom_corp_id, wecom_agent_id, wecom_to_user, wecom_ai_model, wecom_message_mode)
         VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, 'personal'))
         ON DUPLICATE KEY UPDATE wecom_push_enabled = ?, wecom_corp_id = ?, wecom_agent_id = ?,
           wecom_to_user = ?, wecom_ai_model = ?, wecom_message_mode = COALESCE(?, wecom_message_mode)`,
        [req.user.id, enabledVal, corpIdVal, agentIdVal, toUserVal, aiModelVal, modeVal,
          enabledVal, corpIdVal, agentIdVal, toUserVal, aiModelVal, modeVal]
      );
    }

    res.json({ message: '企业微信推送配置已保存' });
  } catch (err) {
    console.error('保存企业微信推送配置失败:', err);
    res.status(500).json({ error: '保存企业微信推送配置失败' });
  }
});

// 发送测试推送
router.post('/wecom-push/test', async (req, res) => {
  try {
    const result = await sendTestPush(req.user.id);
    if (result.success) {
      res.json({ message: '测试推送已发送，请到企业微信查看' });
    } else {
      res.status(400).json({ error: result.error || '测试推送失败' });
    }
  } catch (err) {
    console.error('发送测试推送失败:', err);
    res.status(500).json({ error: '发送测试推送失败: ' + err.message });
  }
});

function feishuSettingsResponse(config) {
  const appId = config?.feishu_app_id || '';
  const receiveId = config?.feishu_receive_id || '';
  const hasSecret = Boolean(config?.feishu_app_secret_encrypted);
  return {
    enabled: Boolean(config?.feishu_push_enabled && appId && receiveId && hasSecret),
    summary_enabled: Boolean(config?.feishu_summary_enabled),
    app_id: appId,
    receive_id: receiveId,
    has_secret: hasSecret
  };
}

router.get('/feishu-push/settings', async (req, res) => {
  try {
    res.json(feishuSettingsResponse(await getFeishuPushConfig(req.user.id)));
  } catch (err) {
    console.error('获取飞书推送配置失败:', err.code);
    res.status(500).json({ error: '获取飞书推送配置失败' });
  }
});

router.post('/feishu-push/settings', async (req, res) => {
  const { enabled, summary_enabled, app_id, app_secret = '', receive_id } = req.body || {};
  if (typeof enabled !== 'boolean' || (summary_enabled !== undefined && typeof summary_enabled !== 'boolean') ||
      [app_id, app_secret, receive_id].some(value => typeof value !== 'string')) {
    return res.status(400).json({ error: '无效的飞书推送配置' });
  }
  const appId = app_id.trim();
  const appSecret = app_secret.trim();
  const receiveId = receive_id.trim();
  if (appId && !/^cli_[a-zA-Z0-9_-]{1,124}$/.test(appId)) {
    return res.status(400).json({ error: '请输入以 cli_ 开头的飞书 App ID' });
  }
  if (receiveId && !getFeishuReceiveIdType(receiveId)) {
    return res.status(400).json({ error: '接收目标须为用户 Open ID（ou_）或群聊 Chat ID（oc_）' });
  }
  if (appSecret && (!appId || appSecret.length > 1024)) {
    return res.status(400).json({ error: '请填写有效的飞书 App ID 和 App Secret' });
  }
  if (enabled && (!appId || !receiveId)) {
    return res.status(400).json({ error: '开启飞书推送前请填写 App ID 和接收目标' });
  }

  try {
    if (enabled && !appSecret) {
      const config = await getFeishuPushConfig(req.user.id);
      if (config?.feishu_app_id !== appId || !config.feishu_app_secret_encrypted) {
        return res.status(400).json({ error: '请填写当前飞书应用的 App Secret' });
      }
    }

    const encrypted = appSecret ? encrypt(appSecret).encrypted : null;
    const summaryEnabled = summary_enabled === undefined ? null : Number(summary_enabled);
    await pool.query(
      `INSERT INTO inbox_settings
         (user_id, feishu_push_enabled, feishu_app_id, feishu_app_secret_encrypted, feishu_receive_id, feishu_summary_enabled)
       VALUES (?, ?, ?, ?, ?, COALESCE(?, 0))
       ON DUPLICATE KEY UPDATE
         feishu_app_secret_encrypted = COALESCE(VALUES(feishu_app_secret_encrypted),
           IF(feishu_app_id = VALUES(feishu_app_id), feishu_app_secret_encrypted, NULL)),
         feishu_app_id = VALUES(feishu_app_id),
         feishu_receive_id = VALUES(feishu_receive_id),
         feishu_summary_enabled = COALESCE(?, feishu_summary_enabled),
         feishu_push_enabled = VALUES(feishu_push_enabled) AND feishu_app_secret_encrypted IS NOT NULL`,
      [req.user.id, enabled ? 1 : 0, appId || null, encrypted, receiveId || null, summaryEnabled, summaryEnabled]
    );
    res.json(feishuSettingsResponse(await getFeishuPushConfig(req.user.id)));
  } catch (err) {
    console.error('保存飞书推送配置失败:', err.code);
    res.status(500).json({ error: '保存飞书推送配置失败' });
  }
});

router.post('/feishu-push/test', async (req, res) => {
  try {
    const config = await getFeishuPushConfig(req.user.id);
    const result = await sendFeishuTestPush(req.user.id, config);
    if (!result.success) return res.status(400).json({ error: result.error });
    res.json({ message: '测试卡片已发送，请查看飞书会话' });
  } catch (err) {
    console.error('发送飞书测试推送失败:', err.code);
    res.status(500).json({ error: '发送飞书测试推送失败' });
  }
});

module.exports = router;
