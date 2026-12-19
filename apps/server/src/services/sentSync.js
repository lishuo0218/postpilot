const { isUserAllowed } = require('./userAccess');
const { insertResource, fitSyncBatch } = require('./beta');
const { ImapFlow } = require('imapflow');
const { createImapClient, gracefulLogout } = require('../utils/imapClient');
const { simpleParser } = require('mailparser');
const { pool } = require('../config/database');
const { decrypt } = require('../utils/encryption');
const { assertPublicImapHost } = require('../utils/netGuard');
const { enqueueSentEmailLearning } = require('./knowledgeLearner');

// 拉取已发送邮件的时间范围（天）
const SENT_SYNC_RANGE_DAYS = 30;

// 单封已发送邮件全文拉取上限：超过则只存元信息，防止大附件全量读入内存导致 OOM
const MAX_SENT_EMAIL_BYTES = 20 * 1024 * 1024;
// 超大邮件入库时的正文占位文案
const SENT_OVERSIZE_PLACEHOLDER = '[该邮件超过同步大小限制，仅同步了收件人、主题等元信息]';

// 每个用户的同步定时器：userId -> timerId
const sentSyncTimers = new Map();

// 同步中标记，避免并发同步同一用户
const sentSyncingUsers = new Set();

/**
 * 启动已发送邮件同步调度器
 * 启动时为所有启用自动同步的用户调度定时任务
 */
async function startSentScheduler() {
  console.log('已发送邮件同步调度器已启动');
  try {
    const [settings] = await pool.query(
      'SELECT user_id, sync_interval, auto_sync FROM sent_sync_settings WHERE auto_sync = 1'
    );
    settings.forEach(function (s) {
      scheduleUserSentSync(s.user_id, s.sync_interval);
    });
  } catch (err) {
    console.error('启动已发送邮件同步调度失败:', err);
  }
}

/**
 * 停止已发送邮件同步调度器
 */
function stopSentScheduler() {
  for (const [userId, timerId] of sentSyncTimers) {
    clearTimeout(timerId);
  }
  sentSyncTimers.clear();
  console.log('已发送邮件同步调度器已停止');
}

/**
 * 停止指定用户的同步定时器
 */
function stopUserSentSync(userId) {
  if (sentSyncTimers.has(userId)) {
    clearTimeout(sentSyncTimers.get(userId));
    sentSyncTimers.delete(userId);
  }
}

/**
 * 为用户调度下一次已发送邮件同步
 */
function scheduleUserSentSync(userId, intervalMinutes) {
  // 取消已有定时器
  if (sentSyncTimers.has(userId)) {
    clearTimeout(sentSyncTimers.get(userId));
  }

  if (!intervalMinutes || intervalMinutes < 1) {
    intervalMinutes = 10;
  }

  const delay = intervalMinutes * 60 * 1000;
  const timerId = setTimeout(function () {
    syncUserSent(userId).catch(function (err) {
      console.error('用户 ' + userId + ' 已发送邮件同步失败:', err.message);
    }).finally(function () {
      // 同步完成后，重新调度下一次（读取最新设置）
      refreshAndScheduleSent(userId);
    });
  }, delay);

  sentSyncTimers.set(userId, timerId);
}

/**
 * 读取用户最新设置并重新调度
 */
async function refreshAndScheduleSent(userId) {
  try {
    const [rows] = await pool.query(
      'SELECT sync_interval, auto_sync FROM sent_sync_settings WHERE user_id = ?',
      [userId]
    );
    if (rows.length > 0 && rows[0].auto_sync === 1) {
      scheduleUserSentSync(userId, rows[0].sync_interval);
    } else {
      // 自动同步已关闭，清除定时器
      if (sentSyncTimers.has(userId)) {
        clearTimeout(sentSyncTimers.get(userId));
        sentSyncTimers.delete(userId);
      }
    }
  } catch (err) {
    console.error('重新调度用户 ' + userId + ' 已发送邮件同步失败:', err);
  }
}

/**
 * 同步指定用户的已发送邮件
 * 拉取所有配置了 IMAP 的 SMTP 账号的 Sent 文件夹
 */
async function syncUserSent(userId) {
  if (!await isUserAllowed(userId)) return { skipped: true };
  if (sentSyncingUsers.has(userId)) {
    console.log('用户 ' + userId + ' 已发送邮件正在同步中，跳过本次');
    return { skipped: true };
  }
  sentSyncingUsers.add(userId);

  // 标记同步状态为 running
  await updateSentSyncStatus(userId, 'running', null);

  try {
    // 获取所有配置了 IMAP 的 SMTP 账号
    const [configs] = await pool.query(
      'SELECT * FROM smtp_configs WHERE user_id = ? AND imap_host IS NOT NULL',
      [userId]
    );

    if (configs.length === 0) {
      await updateSentSyncStatus(userId, 'success', null);
      return { syncedAccounts: 0, newEmails: 0 };
    }

    // 读取用户的拉取时间范围设置（0 表示全部）
    let rangeDays = SENT_SYNC_RANGE_DAYS;
    try {
      const [settingsRows] = await pool.query(
        'SELECT sync_range_days FROM sent_sync_settings WHERE user_id = ?',
        [userId]
      );
      if (settingsRows.length > 0 && settingsRows[0].sync_range_days !== null && settingsRows[0].sync_range_days !== undefined) {
        rangeDays = settingsRows[0].sync_range_days;
      }
    } catch (settingsErr) {
      console.error('读取用户已发送邮件拉取范围设置失败，使用默认值:', settingsErr.message);
    }

    let totalNew = 0;
    const errors = [];
    const allNewSentIds = [];

    for (const config of configs) {
      try {
        const result = await syncOneAccountSent(userId, config, rangeDays);
        totalNew += result.newCount;
        if (result.newSentIds && result.newSentIds.length > 0) {
          allNewSentIds.push.apply(allNewSentIds, result.newSentIds);
        }
      } catch (err) {
        console.error('账号 ' + config.username + ' 已发送邮件同步失败:', err.message);
        errors.push(config.username + ': ' + err.message);
      }
    }

    await pool.query(
      'UPDATE sent_sync_settings SET last_sync_at = NOW(), last_sync_status = ?, last_sync_error = ? WHERE user_id = ?',
      [errors.length === configs.length ? 'failed' : 'success', errors.length > 0 ? errors.join('; ') : null, userId]
    );

    if (allNewSentIds.length > 0) {
      for (const sid of allNewSentIds.slice(-5)) {
        enqueueSentEmailLearning(userId, { logIds: [sid] });
      }
    }

    return { syncedAccounts: configs.length, newEmails: totalNew, errors: errors };
  } catch (err) {
    await updateSentSyncStatus(userId, 'failed', err.message);
    throw err;
  } finally {
    sentSyncingUsers.delete(userId);
  }
}

/**
 * 更新已发送邮件同步状态
 */
async function updateSentSyncStatus(userId, status, errorMsg) {
  try {
    await pool.query(
      'INSERT INTO sent_sync_settings (user_id, last_sync_at, last_sync_status, last_sync_error) VALUES (?, NOW(), ?, ?) ON DUPLICATE KEY UPDATE last_sync_at = NOW(), last_sync_status = ?, last_sync_error = ?',
      [userId, status, errorMsg, status, errorMsg]
    );
  } catch (err) {
    console.error('更新已发送邮件同步状态失败:', err);
  }
}

/**
 * 查找邮件服务器上的"已发送"文件夹
 * 不同服务商命名不同，通过 \Sent 特殊标记匹配
 * @param {object} client - ImapFlow 客户端
 * @returns {string|null} 文件夹路径
 */
async function findSentFolder(client) {
  const mailboxes = await client.list();
  // 优先查找带 \Sent 标记的文件夹
  for (const mb of mailboxes) {
    if (mb.flags && mb.flags.has('\\Sent')) {
      return mb.path;
    }
  }
  // 兜底：按常见名称匹配
  const commonNames = ['Sent', 'Sent Items', 'Sent Messages', '已发送', 'Sent Mail'];
  for (const mb of mailboxes) {
    if (commonNames.indexOf(mb.path) !== -1) {
      return mb.path;
    }
  }
  return null;
}

/**
 * 同步单个 IMAP 账号的已发送邮件
 * @param {number} userId - 用户ID
 * @param {object} config - SMTP/IMAP 配置
 * @param {number} rangeDays - 拉取时间范围（天），0 表示拉取全部历史邮件
 */
async function syncOneAccountSent(userId, config, rangeDays) {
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
  }, '[SENT-SYNC ' + config.username + ']');

  await client.connect();

  try {
    // 查找已发送文件夹
    const sentFolder = await findSentFolder(client);
    if (!sentFolder) {
      console.log('账号 ' + config.username + ' 未找到已发送文件夹，跳过');
      return { newCount: 0, folder: null };
    }

    const lock = await client.getMailboxLock(sentFolder);
    try {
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
        return { newCount: 0, folder: sentFolder };
      }

      // 计算需要拉取的 UID 列表
      let newUids;
      if (rangeDays && rangeDays > 0) {
        // 有限范围：沿用增量逻辑，只拉取 UID 大于本地最大 UID 的新邮件
        const [existing] = await pool.query(
          'SELECT MAX(uid) as max_uid FROM email_logs WHERE user_id = ? AND smtp_config_id = ? AND folder_name = ? AND source = ?',
          [userId, config.id, sentFolder, 'server']
        );
        const lastUid = (existing[0] && existing[0].max_uid) ? existing[0].max_uid : 0;
        newUids = uids.filter(function (u) { return u > lastUid; });
      } else {
        // 全部范围：查询本地已存的所有 UID 集合，按集合去重以补拉旧邮件
        const [existingRows] = await pool.query(
          'SELECT uid FROM email_logs WHERE user_id = ? AND smtp_config_id = ? AND folder_name = ? AND source = ? AND uid IS NOT NULL',
          [userId, config.id, sentFolder, 'server']
        );
        const existingUidSet = new Set(existingRows.map(function (r) { return r.uid; }));
        newUids = uids.filter(function (u) { return !existingUidSet.has(u); });
      }

      if (newUids.length === 0) {
        return { newCount: 0, folder: sentFolder };
      }

      newUids = await fitSyncBatch(userId, 'sent', newUids);
      let newCount = 0;
      const newSentIds = [];
      const batchSize = 20;

      for (let i = 0; i < newUids.length; i += batchSize) {
        const batch = newUids.slice(i, i + batchSize);
        // 逗号分隔 UID 集合，避免 range 写法把 UID 空洞里的已入库邮件也拉一遍

        // 第一阶段：只拉元信息（含 size），识别超大邮件，避免全文进内存
        const oversizedMsgs = [];
        const normalUids = [];
        const metas = client.fetch(batch.join(','), { uid: true, envelope: true, internalDate: true, flags: true, size: true }, { uid: true });
        for await (const meta of metas) {
          if (Number(meta.size || 0) > MAX_SENT_EMAIL_BYTES) {
            oversizedMsgs.push(meta);
          } else {
            normalUids.push(meta.uid);
          }
        }

        // 第二阶段：未超限的邮件拉取全文并解析入库
        if (normalUids.length > 0) {
          const messages = client.fetch(normalUids.join(','), { uid: true, envelope: true, source: true, internalDate: true, flags: true }, { uid: true });

          for await (const msg of messages) {
            try {
              const parsed = await simpleParser(msg.source);
              const stored = await storeSentEmail(userId, config.id, msg, parsed, sentFolder);
              if (stored) {
                newCount++;
                if (stored.id && !stored.updated) newSentIds.push(stored.id);
              }
            } catch (parseErr) {
              if (parseErr.code === 'QUOTA_FULL') return { newCount, folder: sentFolder, newSentIds };
              console.error('解析已发送邮件失败 (uid=' + msg.uid + '):', parseErr.message);
            }
          }
        }

        // 超限邮件：仅存元信息占位，推进本地 UID 游标，避免每次同步都重复搜索同一批邮件
        for (const meta of oversizedMsgs) {
          try {
            const env = meta.envelope || {};
            const stubParsed = {
              from: env.from || null,
              to: env.to || null,
              cc: env.cc || null,
              bcc: env.bcc || null,
              subject: env.subject || null,
              messageId: env.messageId || null,
              text: SENT_OVERSIZE_PLACEHOLDER,
              html: null,
              attachments: []
            };
            const stored = await storeSentEmail(userId, config.id, meta, stubParsed, sentFolder);
            if (stored) {
              newCount++;
            }
            console.warn('[SENT-SYNC ' + config.username + '] 邮件超过大小限制，仅存元信息 (uid=' + meta.uid + ', size=' + meta.size + ' 字节)');
          } catch (stubErr) {
            if (stubErr.code === 'QUOTA_FULL') return { newCount, folder: sentFolder, newSentIds };
            console.error('[SENT-SYNC ' + config.username + '] 存储超大邮件元信息失败 (uid=' + meta.uid + '):', stubErr.message);
          }
        }
      }

      return { newCount: newCount, folder: sentFolder, newSentIds: newSentIds };
    } finally {
      lock.release();
    }
  } finally {
    // logout 带超时兜底，防止死连接上的 logout 挂起阻塞同步流程
    await gracefulLogout(client);
  }
}

/**
 * 存储已发送邮件到 email_logs 表（智能去重）
 * 去重逻辑：
 *   1. 若邮件有 message_id，先按 message_id 查找本地 source='local' 的记录
 *      - 找到则更新该记录的 uid 和 folder_name（建立关联，不插入新记录）
 *   2. 否则按 (smtp_config_id, uid, folder_name) 检查是否已有 source='server' 记录
 *      - 已存在则跳过
 *   3. 都不存在则插入 source='server' 新记录
 * @param {number} userId - 用户ID
 * @param {number} smtpConfigId - SMTP 配置ID
 * @param {object} msg - ImapFlow 消息对象
 * @param {object} parsed - mailparser 解析结果
 * @param {string} folderName - 文件夹名
 */
async function storeSentEmail(userId, smtpConfigId, msg, parsed, folderName) {
  const uid = msg.uid;
  if (!uid) return false;

  const messageId = parsed.messageId || null;

  // 1. 若有 message_id，尝试匹配本地 source='local' 的记录
  if (messageId) {
    const [localRows] = await pool.query(
      "SELECT id FROM email_logs WHERE user_id = ? AND smtp_config_id = ? AND message_id = ? AND source = 'local'",
      [userId, smtpConfigId, messageId]
    );
    if (localRows.length > 0) {
      // 本地已有该邮件记录，更新 uid 和 folder_name 建立关联（不插入新记录）
      await pool.query(
        'UPDATE email_logs SET uid = ?, folder_name = ? WHERE id = ? AND user_id = ?',
        [uid, folderName, localRows[0].id, userId]
      );
      return { id: localRows[0].id, updated: true };
    }
  }

  // 2. 按 (smtp_config_id, uid, folder_name) 检查是否已有 source='server' 记录
  const [existing] = await pool.query(
    "SELECT id FROM email_logs WHERE user_id = ? AND smtp_config_id = ? AND uid = ? AND folder_name = ? AND source = 'server'",
    [userId, smtpConfigId, uid, folderName]
  );
  if (existing.length > 0) return false;

  const from = parsed.from && parsed.from.value && parsed.from.value.length > 0
    ? parsed.from.value[0]
    : { address: '', name: '' };

  const toEmails = parsed.to ? parsed.to.value.map(function (a) { return a.name ? a.name + ' <' + a.address + '>' : a.address; }).join(', ') : '';
  const ccEmails = parsed.cc ? parsed.cc.value.map(function (a) { return a.name ? a.name + ' <' + a.address + '>' : a.address; }).join(', ') : '';
  const bccEmails = parsed.bcc ? parsed.bcc.value.map(function (a) { return a.name ? a.name + ' <' + a.address + '>' : a.address; }).join(', ') : '';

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

  const sentAt = msg.internalDate || parsed.date || new Date();

  // 3. 插入 source='server' 新记录
  const [result] = await insertResource(userId, 'sent',
    "INSERT INTO email_logs (user_id, smtp_config_id, from_email, to_email, cc_email, bcc_email, subject, body_text, body_html, status, sent_at, attachments, trackable, source, uid, message_id, folder_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'success', ?, ?, 0, 'server', ?, ?, ?)",
    [
      userId,
      smtpConfigId,
      from.address || null,
      toEmails || null,
      ccEmails || null,
      bccEmails || null,
      parsed.subject || null,
      parsed.text || null,
      parsed.html || null,
      sentAt,
      attachmentsInfo,
      uid,
      messageId,
      folderName
    ]
  );

  return { id: result.insertId };
}

/**
 * 从邮件服务器永久删除已发送邮件
 * @param {number} userId - 用户ID
 * @param {Array<object>} records - 记录数组，每项需含 { id, smtp_config_id, uid, folder_name }
 * @returns {Promise<{successIds: number[], failedIds: number[], errors: object[]}>}
 */
async function deleteSentEmailsFromServer(userId, records) {
  const result = { successIds: [], failedIds: [], errors: [] };

  // 仅处理有 uid 和 folder_name 的记录
  const validRecords = records.filter(function (r) {
    return r.uid && r.folder_name && r.smtp_config_id;
  });

  if (validRecords.length === 0) {
    return result;
  }

  // 按 smtp_config_id 分组
  const groups = {};
  validRecords.forEach(function (r) {
    if (!groups[r.smtp_config_id]) groups[r.smtp_config_id] = [];
    groups[r.smtp_config_id].push(r);
  });

  // 逐个账号连接 IMAP 删除
  for (const configId of Object.keys(groups)) {
    const groupRecords = groups[configId];
    let config = null;
    try {
      const [configs] = await pool.query(
        'SELECT * FROM smtp_configs WHERE id = ? AND user_id = ?',
        [configId, userId]
      );
      if (configs.length === 0) {
        groupRecords.forEach(function (r) {
          result.failedIds.push(r.id);
          result.errors.push({ id: r.id, error: 'SMTP配置不存在' });
        });
        continue;
      }
      config = configs[0];
    } catch (err) {
      groupRecords.forEach(function (r) {
        result.failedIds.push(r.id);
        result.errors.push({ id: r.id, error: '查询SMTP配置失败' });
      });
      continue;
    }

    // SSRF 防护：拒绝连接内网/保留地址（失败按账号错误记录，不阻断其他账号）
    try {
      await assertPublicImapHost(config.imap_host);
    } catch (guardErr) {
      groupRecords.forEach(function (r) {
        result.failedIds.push(r.id);
        result.errors.push({ id: r.id, error: guardErr.message });
      });
      continue;
    }

    let client = null;
    try {
      const password = decrypt(config.password_encrypted, config.encryption_iv);
      client = createImapClient({
        host: config.imap_host,
        port: config.imap_port || 993,
        secure: config.imap_secure === 1,
        auth: { user: config.username, pass: password },
        logger: false
      }, '[SENT-SYNC ' + config.username + ']');
      await client.connect();
    } catch (err) {
      groupRecords.forEach(function (r) {
        result.failedIds.push(r.id);
        result.errors.push({ id: r.id, error: '连接邮件服务器失败' });
      });
      if (client) { await gracefulLogout(client); }
      continue;
    }

    // 按 folder_name 分组删除
    const folderGroups = {};
    groupRecords.forEach(function (r) {
      if (!folderGroups[r.folder_name]) folderGroups[r.folder_name] = [];
      folderGroups[r.folder_name].push(r);
    });

    for (const folderName of Object.keys(folderGroups)) {
      const folderRecords = folderGroups[folderName];
      const uidsToDelete = folderRecords.map(function (r) { return r.uid; });

      try {
        const lock = await client.getMailboxLock(folderName);
        try {
          // 先过滤掉服务器上已不存在的 UID（部分服务端批量命令含无效 UID 时会静默不生效）
          const existing = new Set();
          for (let i = 0; i < uidsToDelete.length; i += 50) {
            const batch = uidsToDelete.slice(i, i + 50);
            const found = await client.search({ uid: batch.join(',') }, { uid: true });
            (found || []).forEach(function (u) { existing.add(Number(u)); });
          }
          const toDelete = [];
          folderRecords.forEach(function (r) {
            if (existing.has(Number(r.uid))) toDelete.push(r.uid);
          });

          // 逐封删除：QQ 等部分服务端的 UID EXPUNGE 多 UID 列表只处理第一封
          for (let i = 0; i < toDelete.length; i++) {
            await client.messageDelete([toDelete[i]], { uid: true });
          }

          // 删除后回查确认，仅将服务器上确实已消失的记录标记为成功
          const remaining = new Set();
          if (toDelete.length > 0) {
            for (let i = 0; i < toDelete.length; i += 50) {
              const batch = toDelete.slice(i, i + 50);
              const left = await client.search({ uid: batch.join(',') }, { uid: true });
              (left || []).forEach(function (u) { remaining.add(Number(u)); });
            }
          }
          folderRecords.forEach(function (r) {
            if (!remaining.has(Number(r.uid))) {
              result.successIds.push(r.id);
            } else {
              result.failedIds.push(r.id);
              result.errors.push({ id: r.id, error: '服务器未确认删除' });
            }
          });
        } finally {
          lock.release();
        }
      } catch (err) {
        folderRecords.forEach(function (r) {
          result.failedIds.push(r.id);
          result.errors.push({ id: r.id, error: '删除邮件失败: ' + (err.message || err) });
        });
      }
    }

    await gracefulLogout(client);
  }

  return result;
}

module.exports = {
  startSentScheduler,
  stopSentScheduler,
  scheduleUserSentSync,
  stopUserSentSync,
  syncUserSent,
  deleteSentEmailsFromServer,
  SENT_SYNC_RANGE_DAYS
};
