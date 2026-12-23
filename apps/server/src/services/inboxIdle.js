const { isUserAllowed } = require('./userAccess');
const { createImapClient, gracefulLogout } = require('../utils/imapClient');
const { pool } = require('../config/database');
const { decrypt } = require('../utils/encryption');
const { handleNewEmailsForward } = require('./autoForward');
const { handleNewEmailsPush } = require('./wecomPush');
const { handleNewEmailsFeishuPush } = require('./feishuPush');
const { assertPublicImapHost } = require('../utils/netGuard');
const { ensureUidValidity, fetchAndStoreMessages } = require('./inboxSync');
const { enqueueInboxEmailsLearning } = require('./knowledgeLearner');
const EventEmitter = require('events');

// 每个账号的 IDLE 连接：smtpConfigId -> entry
// entry = { client, running, reconnectTimer, reconnectResolve, reconnectAttempts, userId, config, fetchInProgress, idleRefreshTimer }
const idleConnections = new Map();

// IDLE 事件总线：供 WebSocket 模块订阅
const idleEmitter = new EventEmitter();
idleEmitter.setMaxListeners(50);

// 指数退避重连参数
const RECONNECT_BASE_MS = 1000;       // 初始 1 秒
const RECONNECT_MAX_MS = 5 * 60 * 1000; // 最大 5 分钟

// IDLE 心跳/补偿检查间隔（毫秒）
// 每 60 秒主动 noop() 打断 IDLE 再重新进入：一方面保持连接活跃，
// 另一方面即使服务端漏推 EXISTS（QQ 邮箱实测偶发：新邮件已入库但不推送通知），
// 也能在下一轮补偿检查中通过 SEARCH 及时发现并拉取，避免邮件长时间不到。
const IDLE_REFRESH_MS = 60 * 1000;

/**
 * 启动 IDLE 调度器
 * 启动时为所有开启 use_idle 的用户的所有 IMAP 账号建立 IDLE 长连接
 */
async function startIdleScheduler() {
  console.log('IDLE 实时推送调度器已启动');
  try {
    // 查询所有开启 IDLE 的用户
    const [settings] = await pool.query(
      'SELECT DISTINCT s.user_id FROM smtp_configs s JOIN allowed_users a ON a.user_id = s.user_id LEFT JOIN inbox_settings i ON i.user_id = s.user_id WHERE a.status = \'approved\' AND s.imap_host IS NOT NULL AND COALESCE(i.use_idle, 1) = 1'
    );
    for (const s of settings) {
      await startIdleForUser(s.user_id);
    }
  } catch (err) {
    console.error('启动 IDLE 调度器失败:', err);
  }
}

/**
 * 停止 IDLE 调度器，关闭所有长连接
 */
function stopIdleScheduler() {
  for (const [configId] of idleConnections) {
    stopIdleForAccount(configId);
  }
  idleConnections.clear();
  console.log('IDLE 实时推送调度器已停止');
}

/**
 * 为用户启动所有 IMAP 账号的 IDLE 监听
 * @param {number} userId - 用户ID
 */
async function startIdleForUser(userId) {
  if (!await isUserAllowed(userId)) return;
  try {
    const [configs] = await pool.query(
      `SELECT s.* FROM smtp_configs s LEFT JOIN inbox_settings i ON i.user_id = s.user_id
       WHERE s.user_id = ? AND s.imap_host IS NOT NULL AND COALESCE(i.use_idle, 1) = 1`,
      [userId]
    );
    for (const config of configs) {
      // SSRF 防护：拒绝指向内网/保留地址的 IMAP 配置
      try {
        await assertPublicImapHost(config.imap_host);
      } catch (guardErr) {
        console.error('账号 ' + config.username + ' 的 IMAP 地址被拦截，跳过 IDLE 监听:', guardErr.message);
        continue;
      }
      startIdleForAccount(userId, config);
    }
  } catch (err) {
    console.error('启动用户 ' + userId + ' 的 IDLE 失败:', err.message);
  }
}

/**
 * 停止用户的所有 IDLE 监听
 * @param {number} userId - 用户ID
 */
function stopIdleForUser(userId) {
  for (const [configId, entry] of idleConnections) {
    if (entry.userId === userId) {
      stopIdleForAccount(configId);
    }
  }
}

/**
 * 为单个 IMAP 账号启动 IDLE 长连接
 * @param {number} userId - 用户ID
 * @param {object} config - smtp_configs 行
 */
function startIdleForAccount(userId, config) {
  // 已存在则先停止
  if (idleConnections.has(config.id)) {
    stopIdleForAccount(config.id);
  }

  const entry = {
    client: null,
    running: true,
    reconnectTimer: null,
    reconnectResolve: null,
    reconnectAttempts: 0,
    userId: userId,
    config: config,
    fetchInProgress: false
  };
  idleConnections.set(config.id, entry);

  runIdleLoop(entry);
}

/**
 * 停止单个账号的 IDLE 监听
 * @param {number} configId - smtp_configs.id
 */
function stopIdleForAccount(configId) {
  const entry = idleConnections.get(configId);
  if (!entry) return;

  entry.running = false;
  if (entry.reconnectTimer) {
    clearTimeout(entry.reconnectTimer);
    entry.reconnectTimer = null;
  }
  // 唤醒可能挂起在重连退避等待上的旧循环，让其检查 running 后自行退出，
  // 避免旧循环因 promise 永不 resolve 而永久挂起（内存泄漏）
  if (entry.reconnectResolve) {
    const resolve = entry.reconnectResolve;
    entry.reconnectResolve = null;
    resolve();
  }
  if (entry.idleRefreshTimer) {
    clearTimeout(entry.idleRefreshTimer);
    entry.idleRefreshTimer = null;
  }
  if (entry.client) {
    const client = entry.client;
    entry.client = null;
    // 异步优雅断开：logout 带超时兜底，防止 socket 残留
    gracefulLogout(client);
  }
  idleConnections.delete(configId);
}

/**
 * IDLE 主循环：连接 → 监听 → 断线重连
 *
 * 实现说明：
 * imapflow 的 idle() 在收到 exists 事件后不会自动返回，需要主动调用 noop() 打断。
 * noop() 会触发 imapflow 内部的 preCheck 机制（发送 DONE），让 idle() 正常返回，连接保持存活。
 * 因此流程是：idle() 阻塞 → 收到 exists → noop() 打断 → idle() 返回 → 检查 pendingFetch → fetch → 重新 idle()
 * 关键：fetch 在 idle() 返回后执行，复用同一连接（连接未断开）。
 */
async function runIdleLoop(entry) {
  const config = entry.config;
  const tag = '[IDLE ' + config.username + ']';

  while (entry.running) {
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
        disableAutoIdle: true
      }, tag);

      await client.connect();

      // 连接建立期间可能已被停止（或已被新监听替代），
      // 此时必须立即放弃本次连接，避免"已停止"的账号短暂在线拉取
      if (!entry.running) {
        console.log(tag + ' 连接建立时监听已被停止，放弃本次连接');
        break;
      }

      entry.client = client;
      await client.mailboxOpen('INBOX');
      entry.reconnectAttempts = 0;
      console.log(tag + ' 已连接，开始实时监听');

      // 标志：exists 事件触发后置位，idle() 返回后检查
      let pendingFetch = false;

      // 监听新邮件到达事件
      // imapflow 的 idle() 在收到 exists 事件后不会自动返回，
      // 需要主动调用 noop() 来触发 preCheck 机制打断 IDLE，
      // 这样 idle() 才会返回，连接保持存活，随后 fetchNewEmails 可以复用该连接
      client.on('exists', function (info) {
        console.log(tag + ' 收到新邮件通知，邮箱共 ' + info.count + ' 封');
        pendingFetch = true;
        // 调用 noop() 打断 IDLE，连接不会断开
        client.noop().catch(function () {});
      });

      // 启动/重连后主动补拉一次增量：
      // exists 事件只在服务器推送"变化"时触发，mailboxOpen 的初始 EXISTS 不会触发事件，
      // 断线窗口内到达的邮件必须在这里补偿（补拉逻辑幂等，只会拉取本地最大 UID 之后的新邮件）
      try {
        await fetchNewEmails(entry);
      } catch (catchUpErr) {
        console.error(tag + ' 启动/重连后补拉失败:', catchUpErr.message);
      }

      // IDLE 循环：idle() 阻塞 → 返回后检查 pendingFetch → fetch → 重新 idle()
      while (entry.running) {
        // 设置心跳定时器，到期后主动调用 noop() 打断 IDLE 再重新进入，保持连接活跃
        // 防止服务端超时断开（例行操作，不打日志避免噪音）
        entry.idleRefreshTimer = setTimeout(function () {
          entry.idleRefreshTimer = null;
          if (client) {
            client.noop().catch(function () {});
          }
        }, IDLE_REFRESH_MS);

        let idleResult;
        try {
          idleResult = await client.idle();
        } catch (idleErr) {
          // idle 期间出错，清理心跳定时器，跳出内层循环走重连
          if (entry.idleRefreshTimer) {
            clearTimeout(entry.idleRefreshTimer);
            entry.idleRefreshTimer = null;
          }
          throw idleErr;
        }

        // idle() 已返回，清理心跳定时器
        if (entry.idleRefreshTimer) {
          clearTimeout(entry.idleRefreshTimer);
          entry.idleRefreshTimer = null;
        }

        if (!entry.running) break;

        // idle() 返回 false 表示服务端已断开连接，跳出内层循环重连
        if (idleResult === false) {
          console.log(tag + ' IDLE 返回 false，连接可能已断开，准备重连');
          break;
        }

        // idle() 正常返回（心跳补偿或 exists 触发）后总是做一次增量检查：
        // 不能只在 pendingFetch 时拉取，否则服务端漏发 EXISTS 时邮件要等到
        // 下一次新邮件通知或手动同步才会入库。心跳触发的例行检查静默无新邮件日志。
        const hadPending = pendingFetch;
        pendingFetch = false;
        await fetchNewEmails(entry, { quiet: !hadPending });

        // fetch 期间到达的新 exists 会再次置位 pendingFetch，立即补拉
        while (pendingFetch && entry.running) {
          pendingFetch = false;
          await fetchNewEmails(entry);
        }
      }
    } catch (err) {
      if (entry.running) {
        console.error(tag + ' 连接异常:', err.message);
      }
    } finally {
      // 清理心跳定时器
      if (entry.idleRefreshTimer) {
        clearTimeout(entry.idleRefreshTimer);
        entry.idleRefreshTimer = null;
      }
      // 清理连接：logout 带超时兜底，防止挂起阻塞重连流程
      if (client) {
        await gracefulLogout(client);
      }
      entry.client = null;
    }

    // 如果仍在运行，按指数退避重连
    if (entry.running) {
      entry.reconnectAttempts++;
      const delay = Math.min(
        RECONNECT_BASE_MS * Math.pow(2, entry.reconnectAttempts - 1),
        RECONNECT_MAX_MS
      );
      console.log(tag + ' 将在 ' + Math.round(delay / 1000) + ' 秒后重连（第 ' + entry.reconnectAttempts + ' 次）');

      // 可唤醒的退避等待：stopIdleForAccount 会 resolve 该 promise 并清除定时器，
      // 确保旧循环立即退出而不是永久挂起（内存泄漏）
      await new Promise(function (resolve) {
        entry.reconnectTimer = setTimeout(function () {
          entry.reconnectTimer = null;
          entry.reconnectResolve = null;
          resolve();
        }, delay);
        entry.reconnectResolve = resolve;
      });
    }
  }

  console.log(tag + ' IDLE 监听已停止');
}

/**
 * 收到 IDLE 推送后，用当前 IDLE 连接直接拉取新邮件并存储
 * 不建立新连接，避免与 IDLE 长连接冲突
 */
async function fetchNewEmails(entry, options) {
  if (entry.fetchInProgress) return;
  entry.fetchInProgress = true;

  const quiet = !!(options && options.quiet);
  const client = entry.client;
  const config = entry.config;
  const tag = '[IDLE ' + config.username + ']';

  try {
    // 如果连接已断开或监听已停止，跳过
    if (!client || !entry.running) {
      console.log(tag + ' 连接已断开，跳过本次拉取');
      return;
    }

    if (!await isUserAllowed(entry.userId)) {
      stopIdleForUser(entry.userId);
      return;
    }

    // UIDVALIDITY 校验：检测到变更时已清空本地数据，后续会全量重拉
    await ensureUidValidity(client, config.id, entry.userId);

    // 本地最大 UID（被清空后为 0）
    const [existing] = await pool.query(
      'SELECT MAX(uid) as max_uid FROM inbox_emails WHERE smtp_config_id = ? AND user_id = ?',
      [config.id, entry.userId]
    );
    const lastUid = (existing[0] && existing[0].max_uid) ? existing[0].max_uid : 0;

    let newUids;
    if (lastUid > 0) {
      // 增量：只搜索本地最大 UID 之后的邮件，避免每次收到通知都全量 SEARCH
      // 注意：UID 搜索 n:* 在没有更大 UID 时会匹配到最高 UID 的那封，必须再过滤一遍
      let uids = await client.search({ uid: (lastUid + 1) + ':*' }, { uid: true });
      newUids = (uids || []).filter(function (u) { return u > lastUid; });
    } else {
      // 首次同步/UIDVALIDITY 变更清空后：按用户设置的拉取范围搜索
      let rangeDays = 30;
      try {
        const [settingsRows] = await pool.query(
          'SELECT sync_range_days FROM inbox_settings WHERE user_id = ?',
          [entry.userId]
        );
        if (settingsRows.length > 0 && settingsRows[0].sync_range_days !== null && settingsRows[0].sync_range_days !== undefined) {
          rangeDays = settingsRows[0].sync_range_days;
        }
      } catch (e) {}

      let searchCriteria;
      if (rangeDays && rangeDays > 0) {
        const sinceDate = new Date();
        sinceDate.setDate(sinceDate.getDate() - rangeDays);
        searchCriteria = { since: sinceDate };
      } else {
        searchCriteria = { all: true };
      }

      let uids = await client.search(searchCriteria, { uid: true });
      newUids = (uids || []).filter(function (u) { return u > lastUid; });
    }

    if (newUids.length === 0) {
      if (!quiet) console.log(tag + ' 没有新邮件（本地最大UID=' + lastUid + '）');
      return;
    }

    if (quiet) {
      console.log(tag + ' 补偿检查发现 ' + newUids.length + ' 封新邮件（IDLE 未推送通知），开始拉取');
    } else {
      console.log(tag + ' 发现 ' + newUids.length + ' 封新邮件，开始拉取');
    }

    const result = await fetchAndStoreMessages(client, entry.userId, config.id, newUids, tag, function () {
      // 拉取过程中若监听被停止或连接被替换，立即中止后续批次
      return entry.running && entry.client === client;
    });

    if (result.newCount > 0) {
      console.log(tag + ' 拉取到 ' + result.newCount + ' 封新邮件');

      // 通知 WebSocket 模块向前端推送
      idleEmitter.emit('newEmail', {
        userId: entry.userId,
        smtpConfigId: config.id,
        accountName: config.name,
        accountEmail: config.username,
        newCount: result.newCount,
        emailIds: result.newEmailIds
      });

      // 触发自动转发
      if (result.newEmailIds.length > 0) {
        handleNewEmailsForward(entry.userId, result.newEmailIds).catch(function (err) {
          console.error(tag + ' 自动转发触发失败:', err.message);
        });
        // 触发企业微信推送
        handleNewEmailsPush(entry.userId, result.newEmailIds).catch(function (err) {
          console.error(tag + ' 企业微信推送触发失败:', err.message);
        });
        handleNewEmailsFeishuPush(entry.userId, result.newEmailIds).catch(function (err) {
          console.error(tag + ' 飞书推送触发失败:', err.message);
        });
        // 触发知识库异步增量学习
        enqueueInboxEmailsLearning(entry.userId, result.newEmailIds);
      }
    } else {
      console.log(tag + ' 拉取完成但无新邮件入库');
    }
  } catch (err) {
    console.error(tag + ' 拉取新邮件失败:', err.message);
  } finally {
    entry.fetchInProgress = false;
  }
}

module.exports = {
  startIdleScheduler,
  stopIdleScheduler,
  startIdleForUser,
  stopIdleForUser,
  startIdleForAccount,
  stopIdleForAccount,
  idleEmitter
};
