const path = require('path');
const fs = require('fs');
const { pool } = require('../config/database');
const { getRecipientName } = require('./recipientHelper');
const { createSmtpTransport, buildFromAddress } = require('./smtpTransport');

// 内存中的定时器映射：logId -> timeoutId
const scheduledTimers = new Map();

// 检查间隔（毫秒），每30秒检查一次
const CHECK_INTERVAL = 30 * 1000;
let checkTimer = null;

// 获取追踪基础URL
function getTrackingBaseUrl() {
  if (process.env.TRACKING_BASE_URL) {
    return process.env.TRACKING_BASE_URL.replace(/\/+$/, '');
  }
  return 'http://localhost:' + (process.env.PORT || 2269);
}

// 在HTML邮件中嵌入追踪像素
function embedTrackingPixel(html, trackingId) {
  const baseUrl = getTrackingBaseUrl();
  const trackingUrl = baseUrl + '/api/email/track/' + trackingId;
  const pixelHtml = '<img src="' + trackingUrl + '" width="1" height="1" alt="" style="display:none;border:0;outline:none;text-decoration:none;opacity:0;">';
  if (html.toLowerCase().includes('</body>')) {
    return html.replace(/<\/body>/i, pixelHtml + '</body>');
  }
  return html + pixelHtml;
}

/**
 * 启动定时调度器
 */
function startScheduler() {
  console.log('定时邮件调度器已启动');
  // 立即加载一次
  loadPendingTasks();
  // 定期检查
  checkTimer = setInterval(loadPendingTasks, CHECK_INTERVAL);
  // 启动节日祝福检查
  startHolidayChecker();
}

/**
 * 停止定时调度器
 */
function stopScheduler() {
  if (checkTimer) {
    clearInterval(checkTimer);
    checkTimer = null;
  }
  // 清除所有内存中的定时器
  for (const [logId, timerId] of scheduledTimers) {
    clearTimeout(timerId);
  }
  scheduledTimers.clear();
  // 停止节日祝福检查
  stopHolidayChecker();
  console.log('定时邮件调度器已停止');
}

// 列就绪标志，避免反复重试
let columnReady = false;

/**
 * 加载所有待发送的定时任务
 */
async function loadPendingTasks() {
  try {
    const [rows] = await pool.query(
      "SELECT * FROM email_logs WHERE status = 'pending' AND scheduled_at IS NOT NULL"
    );
    columnReady = true;

    for (const row of rows) {
      if (!scheduledTimers.has(row.id)) {
        scheduleTask(row);
      }
    }
  } catch (err) {
    if (err.code === 'ER_BAD_FIELD_ERROR' && !columnReady) {
      // scheduled_at 列尚未就绪，等待下次定时检查时重试
      console.log('scheduled_at 列尚未就绪，等待下次检查重试');
    } else {
      console.error('加载定时任务失败:', err);
    }
  }
}

// setTimeout 上限为 2^31-1ms（约24.8天），超过会被 Node 钉为 1ms 立即触发。
// 超长 delay 采用分段调度：每次最多等一个上限时长，触发后由 executeTask
// 复查 scheduled_at，未到期则继续调度剩余时间，直到真正到期才发送。
const MAX_TIMER_DELAY = 2147483647;

/**
 * 调度单个任务
 */
function scheduleTask(logRow) {
  const scheduledTime = new Date(logRow.scheduled_at).getTime();
  const now = Date.now();
  let delay = scheduledTime - now;

  if (delay <= 0) {
    // 已过期的任务，立即执行
    executeTask(logRow.id);
    return;
  }

  // 超过 setTimeout 上限时钳到上限，到期后由 executeTask 复查并续调度
  if (delay > MAX_TIMER_DELAY) {
    delay = MAX_TIMER_DELAY;
  }

  // 设置定时器
  const timerId = setTimeout(() => {
    scheduledTimers.delete(logRow.id);
    executeTask(logRow.id);
  }, delay);

  scheduledTimers.set(logRow.id, timerId);
  console.log(`定时任务已调度: ID=${logRow.id}, 计划发送时间=${logRow.scheduled_at}${delay === MAX_TIMER_DELAY ? '（分段调度，到期前会自动续期）' : ''}`);
}

/**
 * 取消定时任务（仅移除内存定时器，数据库状态由路由层更新）
 */
function cancelTimer(logId) {
  if (scheduledTimers.has(logId)) {
    clearTimeout(scheduledTimers.get(logId));
    scheduledTimers.delete(logId);
  }
}

/**
 * 重新调度任务（修改时间后调用）
 */
async function rescheduleTask(logId) {
  cancelTimer(logId);
  try {
    const [rows] = await pool.query(
      'SELECT * FROM email_logs WHERE id = ? AND status = ?',
      [logId, 'pending']
    );
    if (rows.length > 0) {
      scheduleTask(rows[0]);
    }
  } catch (err) {
    console.error('重新调度任务失败:', err);
  }
}

/**
 * 执行定时发送任务
 */
async function executeTask(logId) {
  // 分段调度中间唤醒时会重新调度自身，此时 finally 中不能删除新定时器
  let rescheduled = false;
  try {
    const [rows] = await pool.query(
      'SELECT * FROM email_logs WHERE id = ? AND status = ?',
      [logId, 'pending']
    );

    if (rows.length === 0) {
      scheduledTimers.delete(logId);
      return;
    }

    const log = rows[0];

    // 到期复查：分段调度的中间唤醒、或异常提前触发时，
    // 若尚未到期则重新调度剩余时间，绝不提前发送
    const remainingMs = new Date(log.scheduled_at).getTime() - Date.now();
    if (remainingMs > 0) {
      console.log(`定时任务未到期，继续等待: ID=${logId}, 剩余 ${Math.round(remainingMs / 1000)} 秒`);
      scheduleTask(log);
      rescheduled = true;
      return;
    }

    // 获取SMTP配置
    const [configs] = await pool.query(
      'SELECT * FROM smtp_configs WHERE id = ? AND user_id = ?',
      [log.smtp_config_id, log.user_id]
    );

    if (configs.length === 0) {
      await pool.query(
        "UPDATE email_logs SET status = 'failed', error_message = 'SMTP配置不存在或已被删除' WHERE id = ?",
        [logId]
      );
      scheduledTimers.delete(logId);
      return;
    }

    const config = configs[0];

    const transporter = await createSmtpTransport(config);

    const fromEmail = buildFromAddress(config);

    const mailOptions = {
      from: fromEmail,
      to: log.to_email,
      subject: log.subject
    };

    // 处理附件
    if (log.attachments) {
      var attachmentsData = typeof log.attachments === 'string' ? JSON.parse(log.attachments) : log.attachments;
      var attachmentsDir = path.join(__dirname, '..', '..', 'uploads');
      mailOptions.attachments = attachmentsData.map(function (att) {
        return {
          filename: att.originalName,
          path: path.join(attachmentsDir, att.filename)
        };
      }).filter(function (att) {
        var exists = fs.existsSync(att.path);
        if (!exists) {
          // 附件文件丢失时不再静默降级，明确留痕便于排查
          console.warn(`定时邮件附件文件已丢失: ID=${logId}, file=${att.filename}`);
        }
        return exists;
      });
    }

    if (log.body_html) {
      // HTML邮件：替换 {{recipient_name}}，嵌入追踪像素
      let htmlContent = log.body_html;

      // 根据收件人邮箱获取姓名，替换 {{recipient_name}}
      if (htmlContent.includes('{{recipient_name}}')) {
        // 解析存储的收件人姓名映射
        var recipientNamesMap = {};
        if (log.recipient_names) {
          try {
            recipientNamesMap = JSON.parse(log.recipient_names);
          } catch (e) {
            recipientNamesMap = {};
          }
        }
        const recipientName = await getRecipientName(log.to_email, log.user_id, recipientNamesMap);
        htmlContent = htmlContent.replace(/\{\{recipient_name\}\}/g, recipientName || '');
      }

      if (log.tracking_id && log.trackable === 1) {
        htmlContent = embedTrackingPixel(htmlContent, log.tracking_id);
      }
      mailOptions.html = htmlContent;
    } else {
      mailOptions.text = log.body_text;
    }

    const info = await transporter.sendMail(mailOptions);
    transporter.close();

    // 发送成功，清理本地附件文件
    if (log.attachments) {
      try {
        var attachmentsData = typeof log.attachments === 'string' ? JSON.parse(log.attachments) : log.attachments;
        var cleanDir = path.join(__dirname, '..', '..', 'uploads');
        attachmentsData.forEach(function (att) {
          var filePath = path.join(cleanDir, att.filename);
          if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
          }
        });
      } catch (cleanErr) {
        console.error('清理附件文件失败:', cleanErr);
      }
    }

    await pool.query(
      "UPDATE email_logs SET status = 'success', sent_at = NOW(), error_message = NULL, body_html = ?, message_id = ? WHERE id = ?",
      [log.body_html && log.tracking_id && log.trackable === 1 ? embedTrackingPixel(log.body_html, log.tracking_id) : log.body_html, info.messageId || null, logId]
    );

    console.log(`定时邮件发送成功: ID=${logId}, messageId=${info.messageId}`);
  } catch (err) {
    console.error(`定时邮件发送失败: ID=${logId}`, err);
    try {
      await pool.query(
        "UPDATE email_logs SET status = 'failed', error_message = ? WHERE id = ?",
        [err.message, logId]
      );
    } catch (updateErr) {
      console.error('更新失败状态出错:', updateErr);
    }
  } finally {
    if (!rescheduled) {
      scheduledTimers.delete(logId);
    }
  }
}

module.exports = {
  startScheduler,
  stopScheduler,
  scheduleTask,
  cancelTimer,
  rescheduleTask
};

// ====== 节日祝福定时检查 ======

let holidayCheckTimer = null;
// 记录今天已检查过的节日，避免重复发送
let todayCheckedHolidays = {};
let lastCheckDate = null;

/**
 * 启动节日祝福检查器
 * 每分钟检查一次是否有节日需要发送祝福
 */
function startHolidayChecker() {
  console.log('节日祝福检查器已启动');
  // 立即检查一次
  checkHolidayGreetings();
  // 每分钟检查一次
  holidayCheckTimer = setInterval(checkHolidayGreetings, 60 * 1000);
}

/**
 * 停止节日祝福检查器
 */
function stopHolidayChecker() {
  if (holidayCheckTimer) {
    clearInterval(holidayCheckTimer);
    holidayCheckTimer = null;
  }
}

/**
 * 检查是否有节日需要发送祝福
 */
async function checkHolidayGreetings() {
  try {
    var now = new Date();
    // 使用本地时间格式化日期（避免 toISOString 的 UTC 偏移问题）
    var pad = function (n) { return n < 10 ? '0' + n : '' + n; };
    var todayStr = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());

    // 如果日期变了，重置已检查记录
    if (lastCheckDate !== todayStr) {
      todayCheckedHolidays = {};
      lastCheckDate = todayStr;
    }

    // 获取所有启用了节日祝福的用户配置
    var [userConfigs] = await pool.query(
      'SELECT DISTINCT user_id FROM holiday_greetings WHERE enabled = 1'
    );

    if (userConfigs.length === 0) return;

    // 延迟导入避免循环依赖
    var { HOLIDAY_DEFINITIONS, getHolidayDate, sendHolidayGreeting } = require('../routes/holidays');

    var currentYear = now.getFullYear();

    for (var u = 0; u < userConfigs.length; u++) {
      var userId = userConfigs[u].user_id;

      // 获取该用户的所有启用节日配置
      var [enabledHolidays] = await pool.query(
        'SELECT holiday_key, send_time, last_sent_year FROM holiday_greetings WHERE user_id = ? AND enabled = 1',
        [userId]
      );

      for (var h = 0; h < enabledHolidays.length; h++) {
        var holidayConfig = enabledHolidays[h];
        var holidayKey = holidayConfig.holiday_key;

        // 找到对应的节日定义
        var def = HOLIDAY_DEFINITIONS.find(function (d) { return d.key === holidayKey; });
        if (!def) continue;

        // 检查今年是否已发送
        if (holidayConfig.last_sent_year === currentYear) continue;

        // 计算今年该节日的公历日期
        var holidayDate = getHolidayDate(def, currentYear);
        if (!holidayDate) continue;

        // 检查今天是否是该节日（使用本地时间格式化）
        var holidayDateStr = holidayDate.getFullYear() + '-' + pad(holidayDate.getMonth() + 1) + '-' + pad(holidayDate.getDate());
        if (holidayDateStr !== todayStr) continue;

        // 检查是否已检查过该节日
        var checkKey = userId + '_' + holidayKey;
        if (todayCheckedHolidays[checkKey]) continue;

        // 检查发送时间是否已到
        var sendTime = holidayConfig.send_time;
        var sendHour = 8;
        var sendMinute = 0;
        if (sendTime) {
          if (sendTime instanceof Date) {
            sendHour = sendTime.getHours();
            sendMinute = sendTime.getMinutes();
          } else if (typeof sendTime === 'string') {
            var parts = sendTime.split(':');
            sendHour = parseInt(parts[0]) || 8;
            sendMinute = parseInt(parts[1]) || 0;
          }
        }

        var currentHour = now.getHours();
        var currentMinute = now.getMinutes();

        if (currentHour > sendHour || (currentHour === sendHour && currentMinute >= sendMinute)) {
          // 标记为已检查
          todayCheckedHolidays[checkKey] = true;

          console.log('节日祝福自动发送: 用户=' + userId + ', 节日=' + def.name);

          // 异步发送，不阻塞检查循环
          sendHolidayGreeting(userId, holidayKey, def).catch(function (err) {
            console.error('自动发送节日祝福失败: 用户=' + userId + ', 节日=' + def.name, err.message);
          });
        }
      }
    }
  } catch (err) {
    console.error('检查节日祝福失败:', err);
  }
}
