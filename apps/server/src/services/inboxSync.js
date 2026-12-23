const { isUserAllowed } = require('./userAccess');
const { insertResource, fitSyncBatch } = require('./beta');
const { ImapFlow } = require('imapflow');
const { createImapClient, gracefulLogout } = require('../utils/imapClient');
const { simpleParser } = require('mailparser');
const { pool } = require('../config/database');
const { decrypt } = require('../utils/encryption');
const { assertPublicImapHost } = require('../utils/netGuard');
const { handleNewEmailsForward } = require('./autoForward');
const { handleNewEmailsPush } = require('./wecomPush');
const { handleNewEmailsFeishuPush } = require('./feishuPush');
const { enqueueInboxEmailsLearning } = require('./knowledgeLearner');

// 拉取邮件的时间范围（天）
const SYNC_RANGE_DAYS = 30;

// 同步中标记，避免并发同步同一用户
const syncingUsers = new Set();

/**
 * 同步指定用户的收件箱
 * 拉取所有配置了 IMAP 的 SMTP 账号
 */
async function syncUserInbox(userId) {
  if (!await isUserAllowed(userId)) return { skipped: true };
  if (syncingUsers.has(userId)) {
    console.log('用户 ' + userId + ' 正在同步中，跳过本次');
    return { skipped: true };
  }
  syncingUsers.add(userId);

  // 标记同步状态为 running
  await updateSyncStatus(userId, 'running', null);

  try {
    // 获取所有配置了 IMAP 的 SMTP 账号
    const [configs] = await pool.query(
      'SELECT * FROM smtp_configs WHERE user_id = ? AND imap_host IS NOT NULL',
      [userId]
    );

    if (configs.length === 0) {
      await updateSyncStatus(userId, 'success', null);
      return { syncedAccounts: 0, newEmails: 0 };
    }

    // 读取用户的拉取时间范围设置（0 表示全部）
    let rangeDays = SYNC_RANGE_DAYS;
    try {
      const [settingsRows] = await pool.query(
        'SELECT sync_range_days FROM inbox_settings WHERE user_id = ?',
        [userId]
      );
      if (settingsRows.length > 0 && settingsRows[0].sync_range_days !== null && settingsRows[0].sync_range_days !== undefined) {
        rangeDays = settingsRows[0].sync_range_days;
      }
    } catch (settingsErr) {
      console.error('读取用户拉取范围设置失败，使用默认值:', settingsErr.message);
    }

    let totalNew = 0;
    const errors = [];
    const allNewEmailIds = [];

    for (const config of configs) {
      try {
        const result = await syncOneAccount(userId, config, rangeDays);
        totalNew += result.newCount;
        if (result.newEmailIds && result.newEmailIds.length > 0) {
          allNewEmailIds.push.apply(allNewEmailIds, result.newEmailIds);
        }
      } catch (err) {
        console.error('账号 ' + config.username + ' 同步失败:', err.message);
        errors.push(config.username + ': ' + err.message);
      }
    }

    await pool.query(
      'UPDATE inbox_settings SET last_sync_at = NOW(), last_sync_status = ?, last_sync_error = ? WHERE user_id = ?',
      [errors.length === configs.length ? 'failed' : 'success', errors.length > 0 ? errors.join('; ') : null, userId]
    );

    // 同步完成后，对新邮件触发自动转发（异步执行，不阻塞同步流程）
    if (allNewEmailIds.length > 0) {
      handleNewEmailsForward(userId, allNewEmailIds).catch(function (err) {
        console.error('用户 ' + userId + ' 自动转发触发失败:', err.message);
      });
      // 触发企业微信推送
      handleNewEmailsPush(userId, allNewEmailIds).catch(function (err) {
        console.error('用户 ' + userId + ' 企业微信推送触发失败:', err.message);
      });
      handleNewEmailsFeishuPush(userId, allNewEmailIds).catch(function (err) {
        console.error('用户 ' + userId + ' 飞书推送触发失败:', err.message);
      });
      // 触发知识库异步增量学习
      enqueueInboxEmailsLearning(userId, allNewEmailIds);
    }

    return { syncedAccounts: configs.length, newEmails: totalNew, errors: errors };
  } catch (err) {
    await updateSyncStatus(userId, 'failed', err.message);
    throw err;
  } finally {
    syncingUsers.delete(userId);
  }
}

/**
 * 更新同步状态
 */
async function updateSyncStatus(userId, status, errorMsg) {
  try {
    await pool.query(
      'INSERT INTO inbox_settings (user_id, last_sync_at, last_sync_status, last_sync_error) VALUES (?, NOW(), ?, ?) ON DUPLICATE KEY UPDATE last_sync_at = NOW(), last_sync_status = ?, last_sync_error = ?',
      [userId, status, errorMsg, status, errorMsg]
    );
  } catch (err) {
    console.error('更新同步状态失败:', err);
  }
}

/**
 * 校验邮箱 UIDVALIDITY（IMAP UID 仅在同一 UIDVALIDITY 下有效）
 * - 首次同步（库中无记录）：记录当前值
 * - 一致：正常增量同步
 * - 不一致：本地 UID 已全部失效，清空该账号本地邮件并更新记录值，
 *   调用方后续的 MAX(uid) 查询会得到 0，从而自然触发全量重拉
 * @param {object} client - 已打开邮箱的 ImapFlow 客户端
 * @param {number} smtpConfigId
 * @returns {Promise<{cleared: boolean}>} cleared=true 表示检测到 UIDVALIDITY 变更并已清空本地数据
 */
async function ensureUidValidity(client, smtpConfigId, userId) {
  let serverUidValidity = null;
  if (client.mailbox && client.mailbox.uidValidity !== undefined && client.mailbox.uidValidity !== null) {
    // imapflow 返回 BigInt；UIDVALIDITY 按 RFC 是 32 位值，Number 安全
    serverUidValidity = Number(client.mailbox.uidValidity);
  }

  const [rows] = await pool.query(
    'SELECT imap_uidvalidity FROM smtp_configs WHERE id = ? AND user_id = ?',
    [smtpConfigId, userId]
  );
  if (!rows.length) throw new Error('邮箱不可用');
  const stored = rows[0].imap_uidvalidity;

  if (stored !== null && stored !== undefined && serverUidValidity !== null && stored !== serverUidValidity) {
    console.error('检测到 UIDVALIDITY 变更 (configId=' + smtpConfigId + '，旧=' + stored + '，新=' + serverUidValidity + ')，清空本地邮件待全量重拉');
    await pool.query('DELETE FROM inbox_emails WHERE smtp_config_id = ? AND user_id = ?', [smtpConfigId, userId]);
    await pool.query('UPDATE smtp_configs SET imap_uidvalidity = ? WHERE id = ? AND user_id = ?', [serverUidValidity, smtpConfigId, userId]);
    return { cleared: true };
  }

  if (stored === null || stored === undefined) {
    if (serverUidValidity !== null) {
      await pool.query('UPDATE smtp_configs SET imap_uidvalidity = ? WHERE id = ? AND user_id = ?', [serverUidValidity, smtpConfigId, userId]);
    }
  }

  return { cleared: false };
}

/**
 * 同步单个 IMAP 账号
 * @param {number} userId - 用户ID
 * @param {object} config - SMTP/IMAP 配置
 * @param {number} rangeDays - 拉取时间范围（天），0 表示拉取全部历史邮件
 */
async function syncOneAccount(userId, config, rangeDays) {
  // SSRF 防护：拒绝连接内网/保留地址（异常由调用方按账号记录）
  await assertPublicImapHost(config.imap_host);

  const password = decrypt(config.password_encrypted, config.encryption_iv);

  const client = createImapClient({
    host: config.imap_host,
    port: config.imap_port || 993,
    secure: config.imap_secure === 1,
    auth: {
      user: config.username,
      pass: password
    },
    logger: false
  }, '[SYNC ' + config.username + ']');

  await client.connect();

  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      // 校验 UIDVALIDITY，变更时清空本地数据触发全量重拉
      await ensureUidValidity(client, config.id, userId);

      // 构造搜索条件：rangeDays 为 0 时拉取全部，否则按天数限制
      let searchCriteria;
      if (rangeDays && rangeDays > 0) {
        const sinceDate = new Date();
        sinceDate.setDate(sinceDate.getDate() - rangeDays);
        searchCriteria = { since: sinceDate };
      } else {
        // 0 表示拉取全部历史邮件
        searchCriteria = { all: true };
      }

      // 搜索范围内的邮件
      let uids = await client.search(searchCriteria, { uid: true });

      if (!uids || uids.length === 0) {
        return { newCount: 0, newEmailIds: [] };
      }

      // 计算需要拉取的 UID 列表：始终与本地已存 UID 集合做差集。
      // 不能只看 MAX(uid)：本地删除最新邮件或某次拉取失败后，MAX(uid) 会回退/断档，
      // 导致已入库邮件被重复下载，或失败批次里的缺口 UID 被永久跳过。
      const [existingRows] = await pool.query(
        'SELECT uid FROM inbox_emails WHERE smtp_config_id = ? AND uid IS NOT NULL AND user_id = ?',
        [config.id, userId]
      );
      const existingUidSet = new Set(existingRows.map(function (r) { return Number(r.uid); }));
      let newUids = uids.filter(function (u) { return !existingUidSet.has(Number(u)); });

      if (newUids.length === 0) {
        // 没有新邮件，但仍需同步已读状态
        await syncReadStatusFromServer(client, userId, config.id, uids);
        return { newCount: 0, newEmailIds: [] };
      }

      // 批量拉取并入库（两阶段：先元信息后全文，超大邮件只存元信息防 OOM）
      const result = await fetchAndStoreMessages(client, userId, config.id, newUids, '[SYNC ' + config.username + ']', null);

      // 同步已读状态
      await syncReadStatusFromServer(client, userId, config.id, uids);

      return { newCount: result.newCount, newEmailIds: result.newEmailIds };
    } finally {
      lock.release();
    }
  } finally {
    // 连接可能已断开，logout 带超时兑底，避免挂起阻塞同步流程
    await gracefulLogout(client);
  }
}

/**
 * 存储邮件到数据库
 */
async function storeEmail(userId, smtpConfigId, msg, parsed) {
  const uid = msg.uid;
  if (!uid) return false;

  // 检查是否已存在
  const [existing] = await pool.query(
    'SELECT id FROM inbox_emails WHERE smtp_config_id = ? AND uid = ? AND user_id = ?',
    [smtpConfigId, uid, userId]
  );
  if (existing.length > 0) return false;

  const from = parsed.from && parsed.from.value && parsed.from.value.length > 0
    ? parsed.from.value[0]
    : { address: '', name: '' };

  const toEmails = parsed.to ? parsed.to.value.map(function (a) { return a.name ? a.name + ' <' + a.address + '>' : a.address; }).join(', ') : '';
  const ccEmails = parsed.cc ? parsed.cc.value.map(function (a) { return a.name ? a.name + ' <' + a.address + '>' : a.address; }).join(', ') : '';

  // 附件元信息
  let attachmentsInfo = null;
  if (parsed.attachments && parsed.attachments.length > 0) {
    attachmentsInfo = JSON.stringify(parsed.attachments.map(function (att) {
      return {
        filename: att.filename,
        contentType: att.contentType,
        size: att.size
      };
    }));
  }

  const isRead = msg.flags && msg.flags.has('\\Seen') ? 1 : 0;
  const receivedAt = msg.internalDate || parsed.date || new Date();

  try {
    const [result] = await insertResource(userId, 'inbox',
      'INSERT INTO inbox_emails (user_id, smtp_config_id, message_id, uid, from_email, from_name, to_email, cc_email, subject, body_text, body_html, attachments, is_read, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        userId,
        smtpConfigId,
        parsed.messageId || null,
        uid,
        from.address || null,
        from.name || null,
        toEmails || null,
        ccEmails || null,
        parsed.subject || null,
        parsed.text || null,
        parsed.html || null,
        attachmentsInfo,
        isRead,
        receivedAt
      ]
    );

    return { id: result.insertId };
  } catch (err) {
    // 手动同步与 IDLE 实时拉取可能并发处理同一封邮件，
    // 唯一索引 uk_config_uid 冲突说明已入库，静默跳过即可
    if (err && err.code === 'ER_DUP_ENTRY') {
      return false;
    }
    throw err;
  }
}

// 单封邮件正文拉取上限：超过则只存元信息，防止大附件全量读入内存导致 OOM
const MAX_EMAIL_BYTES = 20 * 1024 * 1024;
// 超大邮件入库时的正文占位文案
const OVERSIZE_PLACEHOLDER = '[该邮件超过同步大小限制，仅同步了发件人、主题等元信息]';

/**
 * 批量拉取并存储新邮件（两阶段拉取防 OOM）：
 * 1. 先拉元信息（含 RFC822.SIZE），按大小阈值分流
 * 2. 未超限的邮件再拉全文解析入库；超限邮件仅存元信息占位，
 *    同时推进 MAX(uid) 游标，避免每次通知都重复搜索同一批邮件
 * 供 IDLE 实时拉取（inboxIdle）与手动同步共用
 *
 * @param {object} client - 已打开 INBOX 的 ImapFlow 客户端
 * @param {number} userId
 * @param {number} smtpConfigId
 * @param {number[]} newUids - 待拉取的 UID 列表
 * @param {string} tag - 日志前缀
 * @param {function|null} isRunning - 返回 false 时中止后续批次（IDLE 路径传 () => entry.running && entry.client === client）
 * @returns {Promise<{newCount: number, newEmailIds: number[]}>}
 */
async function fetchAndStoreMessages(client, userId, smtpConfigId, newUids, tag, isRunning) {
  newUids = await fitSyncBatch(userId, 'inbox', newUids);
  const logTag = tag || '[IMAP]';
  let newCount = 0;
  const newEmailIds = [];
  const batchSize = 20;

  for (let i = 0; i < newUids.length; i += batchSize) {
    if (isRunning && !isRunning()) return { newCount, newEmailIds };

    const batch = newUids.slice(i, i + batchSize);
    // 逗号分隔 UID 集合，避免 range 写法把 UID 空洞里的已入库邮件也拉一遍

    // 第一阶段：只拉元信息（含 size），识别超大邮件，避免全文进内存
    const oversizedMsgs = [];
    const normalUids = [];
    let stopped = false;
    const metas = client.fetch(batch.join(','), { uid: true, envelope: true, internalDate: true, flags: true, size: true }, { uid: true });
    for await (const meta of metas) {
      if (isRunning && !isRunning()) { stopped = true; break; }
      if (Number(meta.size || 0) > MAX_EMAIL_BYTES) {
        oversizedMsgs.push(meta);
      } else {
        normalUids.push(meta.uid);
      }
    }
    if (stopped) return { newCount, newEmailIds };

    // 第二阶段：未超限的邮件拉取全文并解析入库
    if (normalUids.length > 0) {
      stopped = false;
      const messages = client.fetch(normalUids.join(','), { uid: true, envelope: true, source: true, internalDate: true, flags: true }, { uid: true });
      for await (const msg of messages) {
        try {
          if (isRunning && !isRunning()) { stopped = true; break; }
          const parsed = await simpleParser(msg.source);
          const stored = await storeEmail(userId, smtpConfigId, msg, parsed);
          if (stored) {
            newCount++;
            if (stored.id) newEmailIds.push(stored.id);
          }
        } catch (parseErr) {
          if (parseErr.code === 'QUOTA_FULL') return { newCount, newEmailIds };
          console.error(logTag + ' 解析邮件失败 (uid=' + msg.uid + '):', parseErr.message);
        }
      }
      if (stopped) return { newCount, newEmailIds };
    }

    // 超限邮件：仅存元信息占位
    for (const meta of oversizedMsgs) {
      try {
        const env = meta.envelope || {};
        const stubParsed = {
          from: env.from || null,
          to: env.to || null,
          cc: env.cc || null,
          subject: env.subject || null,
          messageId: env.messageId || null,
          text: OVERSIZE_PLACEHOLDER,
          html: null,
          attachments: []
        };
        const stored = await storeEmail(userId, smtpConfigId, meta, stubParsed);
        if (stored) {
          newCount++;
          if (stored.id) newEmailIds.push(stored.id);
        }
        console.warn(logTag + ' 邮件超过大小限制，仅存元信息 (uid=' + meta.uid + ', size=' + meta.size + ' 字节)');
      } catch (stubErr) {
        if (stubErr.code === 'QUOTA_FULL') return { newCount, newEmailIds };
        console.error(logTag + ' 存储超大邮件元信息失败 (uid=' + meta.uid + '):', stubErr.message);
      }
    }
  }

  return { newCount, newEmailIds };
}

/**
 * 从服务器同步已读状态到本地
 * 将服务器上已读的邮件在本地也标记为已读
 */
async function syncReadStatusFromServer(client, userId, smtpConfigId, uids) {
  if (!uids || uids.length === 0) return;

  // 分批查询，避免单次查询过多
  const batchSize = 100;
  for (let i = 0; i < uids.length; i += batchSize) {
    const batch = uids.slice(i, i + batchSize);
    // 逗号分隔 UID 集合，避免 range 写法把空洞中的无关邮件也拉一遍
    const messages = client.fetch(batch.join(','), { uid: true, flags: true }, { uid: true });

    for await (const msg of messages) {
      const isRead = msg.flags && msg.flags.has('\\Seen') ? 1 : 0;
      // 只把服务器已读的同步到本地（不把本地未读反向覆盖服务器已读）
      if (isRead === 1) {
        await pool.query(
          'UPDATE inbox_emails SET is_read = 1 WHERE smtp_config_id = ? AND uid = ? AND is_read = 0 AND user_id = ?',
          [smtpConfigId, msg.uid, userId]
        );
      }
    }
  }
}

/**
 * 将本地的已读/未读状态同步到 IMAP 服务器
 * @param {number} userId - 用户ID
 * @param {number} emailId - inbox_emails 表的记录ID
 * @param {boolean} isRead - true=标记已读，false=标记未读
 */
async function syncReadStatusToServer(userId, emailId, isRead) {
  const [rows] = await pool.query(
    'SELECT e.*, s.imap_host, s.imap_port, s.imap_secure, s.username, s.password_encrypted, s.encryption_iv FROM inbox_emails e JOIN smtp_configs s ON e.smtp_config_id = s.id AND e.user_id = s.user_id WHERE e.id = ? AND e.user_id = ?',
    [emailId, userId]
  );

  if (rows.length === 0) {
    throw new Error('邮件不存在');
  }

  const email = rows[0];
  if (!email.imap_host) {
    throw new Error('该账号未配置IMAP服务器');
  }

  if (!email.uid) {
    throw new Error('邮件缺少UID，无法同步');
  }

  // SSRF 防护：拒绝连接内网/保留地址
  await assertPublicImapHost(email.imap_host);

  const password = decrypt(email.password_encrypted, email.encryption_iv);

  const client = createImapClient({
    host: email.imap_host,
    port: email.imap_port || 993,
    secure: email.imap_secure === 1,
    auth: {
      user: email.username,
      pass: password
    },
    logger: false
  }, '[SYNC ' + email.username + ']');

  await client.connect();

  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      if (isRead) {
        await client.messageFlagsAdd(email.uid, ['\\Seen'], { uid: true });
      } else {
        await client.messageFlagsRemove(email.uid, ['\\Seen'], { uid: true });
      }
    } finally {
      lock.release();
    }
  } finally {
    await gracefulLogout(client);
  }

  // 更新本地状态
  await pool.query(
    'UPDATE inbox_emails SET is_read = ? WHERE id = ? AND user_id = ?',
    [isRead ? 1 : 0, emailId, userId]
  );
}

/**
 * 批量将本地的已读/未读状态同步到 IMAP 服务器
 * 按账号分组，每个账号建立一次连接，批量更新 flags
 * 失败的账号不抛异常，以 errors 形式返回，保证本地状态已生效
 * @param {number} userId - 用户ID
 * @param {number[]} emailIds - inbox_emails 表的记录ID数组
 * @param {boolean} isRead - true=标记已读，false=标记未读
 * @returns {Promise<{syncedAccounts: number, errors: string[]}>}
 */
async function batchSyncReadStatusToServer(userId, emailIds, isRead) {
  if (!emailIds || emailIds.length === 0) return { syncedAccounts: 0, errors: [] };

  const placeholders = emailIds.map(function () { return '?'; }).join(',');
  const [rows] = await pool.query(
    'SELECT e.id, e.uid, e.smtp_config_id, s.imap_host, s.imap_port, s.imap_secure, s.username, s.password_encrypted, s.encryption_iv FROM inbox_emails e JOIN smtp_configs s ON e.smtp_config_id = s.id AND e.user_id = s.user_id WHERE e.id IN (' + placeholders + ') AND e.user_id = ?',
    emailIds.concat([userId])
  );

  if (rows.length === 0) return { syncedAccounts: 0, errors: [] };

  // 按账号分组 UID
  const byAccount = {};
  rows.forEach(function (r) {
    if (!r.uid) return;
    if (!byAccount[r.smtp_config_id]) {
      byAccount[r.smtp_config_id] = { config: r, uids: [] };
    }
    byAccount[r.smtp_config_id].uids.push(r.uid);
  });

  const errors = [];
  let syncedAccounts = 0;

  for (const configId in byAccount) {
    const group = byAccount[configId];
    const config = group.config;

    // 未配置 IMAP 的账号无需同步服务器
    if (!config.imap_host) continue;

    // SSRF 防护：拒绝连接内网/保留地址（失败按账号错误记录，不阻断其他账号）
    try {
      await assertPublicImapHost(config.imap_host);
    } catch (guardErr) {
      errors.push(config.username + ': ' + guardErr.message);
      continue;
    }

    const password = decrypt(config.password_encrypted, config.encryption_iv);

    const client = createImapClient({
      host: config.imap_host,
      port: config.imap_port || 993,
      secure: config.imap_secure === 1,
      auth: {
        user: config.username,
        pass: password
      },
      logger: false
    }, '[SYNC ' + config.username + ']');

    try {
      await client.connect();
      const lock = await client.getMailboxLock('INBOX');
      try {
        if (isRead) {
          await client.messageFlagsAdd(group.uids, ['\\Seen'], { uid: true });
        } else {
          await client.messageFlagsRemove(group.uids, ['\\Seen'], { uid: true });
        }
      } finally {
        lock.release();
      }
      syncedAccounts++;
    } catch (err) {
      console.error('批量同步已读状态失败 (账号=' + config.username + '):', err.message);
      errors.push(config.username + ': ' + err.message);
    } finally {
      await gracefulLogout(client);
    }
  }

  return { syncedAccounts: syncedAccounts, errors: errors };
}

/**
 * 从 IMAP 服务器删除邮件
 * @param {number} userId - 用户ID
 * @param {number[]} emailIds - inbox_emails 表的记录ID数组
 */
async function deleteEmailsFromServer(userId, emailIds) {
  if (!emailIds || emailIds.length === 0) return;

  const placeholders = emailIds.map(function () { return '?'; }).join(',');
  const [rows] = await pool.query(
    'SELECT e.id, e.uid, e.smtp_config_id, s.imap_host, s.imap_port, s.imap_secure, s.username, s.password_encrypted, s.encryption_iv FROM inbox_emails e JOIN smtp_configs s ON e.smtp_config_id = s.id AND e.user_id = s.user_id WHERE e.id IN (' + placeholders + ') AND e.user_id = ?',
    emailIds.concat([userId])
  );

  if (rows.length === 0) {
    throw new Error('邮件不存在');
  }

  // 按账号分组（保留 id 与 uid 的对应关系，避免无 uid 记录导致错位）
  const byAccount = {};
  rows.forEach(function (r) {
    if (!byAccount[r.smtp_config_id]) {
      byAccount[r.smtp_config_id] = {
        config: r,
        items: []
      };
    }
    byAccount[r.smtp_config_id].items.push({
      id: r.id,
      uid: r.uid ? Number(r.uid) : null
    });
  });

  const startedAt = Date.now();
  const errors = [];
  const successfulDeleteIds = [];

  // 每个账号并行处理：各账号使用独立 IMAP 连接，串行会让多账号删除耗时叠加。
  // 单账号内部仍串行执行 UID EXPUNGE（QQ 邮箱批量 UID EXPUNGE 只会删第一封）。
  await Promise.all(Object.keys(byAccount).map(async function (configId) {
    const group = byAccount[configId];
    const config = group.config;
    const deletedIds = [];
    const accountStartAt = Date.now();
    const uidItems = group.items.filter(function (it) { return it.uid; });
    const noUidItems = group.items.filter(function (it) { return !it.uid; });

    // 未配置 IMAP 或无 UID 的本地记录：只删本地
    if (!config.imap_host) {
      successfulDeleteIds.push.apply(successfulDeleteIds, group.items.map(function (it) { return it.id; }));
      return;
    }
    noUidItems.forEach(function (it) { successfulDeleteIds.push(it.id); });
    if (uidItems.length === 0) return;

    // SSRF 防护：拒绝连接内网/保留地址（失败按账号记录，不阻断其他账号）
    try {
      await assertPublicImapHost(config.imap_host);
    } catch (guardErr) {
      errors.push(config.username + ': ' + guardErr.message);
      return;
    }

    let client = null;
    try {
      const password = decrypt(config.password_encrypted, config.encryption_iv);
      client = createImapClient({
        host: config.imap_host,
        port: config.imap_port || 993,
        secure: config.imap_secure === 1,
        auth: {
          user: config.username,
          pass: password
        },
        logger: false,
        // 删除是 HTTP 请求内的交互操作，连接/无响应不能沿用 imapflow 默认 90s/300s，
        // 否则会超过 Nginx 反代超时，前端收到 504 而后端其实还在慢慢重试。
        connectionTimeout: 15000,
        greetingTimeout: 10000,
        socketTimeout: 45000
      }, '[SYNC ' + config.username + ']');

      await client.connect();

      const lock = await client.getMailboxLock('INBOX', { acquireTimeout: 15000 });
      try {
        const DELETE_BATCH_SIZE = 50;
        const idsByUid = new Map();
        uidItems.forEach(function (it) {
          if (!idsByUid.has(it.uid)) idsByUid.set(it.uid, []);
          idsByUid.get(it.uid).push(it.id);
        });
        const allUids = Array.from(idsByUid.keys());
        const markDeleted = function (uids) {
          uids.forEach(function (u) {
            const ids = idsByUid.get(u);
            if (ids) deletedIds.push.apply(deletedIds, ids);
          });
        };

        // 1) 先确认哪些 UID 仍真实存在于服务器。
        //    某些服务端（如 QQ 邮箱）面对包含不存在 UID 的批量 STORE 命令会返回 OK
        //    但整条命令静默不生效，导致本次删除全部落空。不存在的 UID 说明远端已删除，
        //    可直接清理本地记录。
        const existingUids = new Set();
        for (let i = 0; i < allUids.length; i += DELETE_BATCH_SIZE) {
          const batch = allUids.slice(i, i + DELETE_BATCH_SIZE);
          const found = await client.search({ uid: batch.join(',') }, { uid: true });
          (found || []).forEach(function (u) { existingUids.add(Number(u)); });
        }
        const alreadyGoneUids = allUids.filter(function (u) { return !existingUids.has(u); });
        markDeleted(alreadyGoneUids);

        const toDelete = allUids.filter(function (u) { return existingUids.has(u); });

        // 2) 逐封标记 \Deleted + EXPUNGE，全部完成后再回查确认。
        //    不能批量传多个 UID：实测 QQ 邮箱的 UID EXPUNGE a,b,c 只会删除第一封，
        //    其余邮件保留 \Deleted 标记但不会被移除。
        //    同时 imapflow 的 messageDelete 失败也可能只返回 false/true，不能凭返回值判定。
        for (let i = 0; i < toDelete.length; i++) {
          await client.messageDelete([toDelete[i]], { uid: true });
        }

        for (let i = 0; i < toDelete.length; i += DELETE_BATCH_SIZE) {
          const batch = toDelete.slice(i, i + DELETE_BATCH_SIZE);
          const remaining = await client.search({ uid: batch.join(',') }, { uid: true });
          const remainingSet = new Set((remaining || []).map(Number));
          const succeeded = batch.filter(function (u) { return !remainingSet.has(u); });
          const failed = batch.filter(function (u) { return remainingSet.has(u); });

          markDeleted(succeeded);
          if (failed.length > 0) {
            console.error('从服务器删除邮件未生效 (账号=' + config.username + ', uid=' + failed.join(',') + ')');
            errors.push(config.username + ': ' + failed.length + ' 封邮件未能从服务器删除');
          }
        }
      } finally {
        lock.release();
      }
      console.log('[INBOX DELETE] 账号=' + config.username + ' 请求=' + uidItems.length + ' 成功=' + deletedIds.length + ' 耗时=' + (Date.now() - accountStartAt) + 'ms');
    } catch (err) {
      // 单账号失败不阻断其他账号，与 batchSyncReadStatusToServer 行为保持一致
      console.error('从服务器删除邮件失败 (账号=' + config.username + '):', err.message);
      errors.push(config.username + ': ' + err.message);
    } finally {
      // logout 带超时兑底，防止死连接上的 logout 挂起阻塞请求
      if (client) await gracefulLogout(client);
    }

    // 仅保留该账号删除成功的本地记录
    if (deletedIds.length > 0) {
      successfulDeleteIds.push.apply(successfulDeleteIds, deletedIds);
    }
  }));

  // 删除本地记录（仅限服务器删除成功的账号）
  if (successfulDeleteIds.length > 0) {
    const delPlaceholders = successfulDeleteIds.map(function () { return '?'; }).join(',');
    await pool.query(
      'DELETE FROM inbox_emails WHERE id IN (' + delPlaceholders + ') AND user_id = ?',
      successfulDeleteIds.concat([userId])
    );
  }

  console.log('[INBOX DELETE] 完成 user=' + userId + ' 请求=' + rows.length + ' 删除=' + successfulDeleteIds.length + ' 警告=' + errors.length + ' 耗时=' + (Date.now() - startedAt) + 'ms');

  return { deletedCount: successfulDeleteIds.length, errors: errors };
}

module.exports = {
  syncUserInbox,
  syncOneAccount,
  storeEmail,
  fetchAndStoreMessages,
  syncReadStatusToServer,
  batchSyncReadStatusToServer,
  deleteEmailsFromServer,
  ensureUidValidity,
  SYNC_RANGE_DAYS
};
