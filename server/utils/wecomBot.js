const crypto = require('crypto');
const { pool } = require('../config/database');
const { getWecomPushSettings, getDecryptedCorpSecret, sendWecomMessage, generateEmailViewUrl } = require('./wecomPush');
const { decrypt } = require('./encryption');
const { createSmtpTransport, buildFromAddress } = require('./smtpTransport');
const { syncReadStatusToServer, deleteEmailsFromServer } = require('./inboxSync');
const { forwardInboxEmail } = require('./autoForward');
const { runAgentLoop, initReminderTable, startReminderChecker } = require('./agentEngine');
const { timingSafeEqualStr } = require('./safeCompare');

// 消息签名密钥：与 JWT 密钥分离（未配置 SIGN_SECRET 时回退 JWT_SECRET，兼容存量部署），
// 启动时强校验，禁止弱默认回退（env 缺失时拒绝启动而非静默降级）
const { getSignSecret } = require('./signSecret');
const SIGN_SECRET = getSignSecret();

// ====== 状态管理 ======

// 多轮对话会话（发信流程等）
const sessionStore = new Map();
const SESSION_TTL_MS = 10 * 60 * 1000;

// 确认操作等待
const confirmStore = new Map();
const CONFIRM_TTL_MS = 5 * 60 * 1000;

// 上下文：用户最近查看的邮件（用于快捷操作）
// 格式: { userId: { emailId, expireAt } }
const contextStore = new Map();
const CONTEXT_TTL_MS = 2 * 60 * 1000; // 2分钟有效

// 搜索翻页状态
// 格式: { userId: { keyword, page, total, expireAt } }
const searchPageStore = new Map();
const SEARCH_PAGE_SIZE = 5;
const SEARCH_PAGE_TTL_MS = 5 * 60 * 1000;

// 多轮对话记忆（AI对话上下文）
// 格式: { userId: [ {role, content, timestamp} ] }
const conversationStore = new Map();
const CONVERSATION_MAX_MESSAGES = 20;
const CONVERSATION_TTL_MS = 30 * 60 * 1000; // 30分钟不活跃则过期

// 完整消息存储（微信消息截断时保存完整内容，供网页查看）
// 格式: { msgId: { content, userId, expireAt } }
const fullMessageStore = new Map();
const FULL_MESSAGE_TTL_MS = 30 * 60 * 1000; // 30分钟有效
const WECOM_TEXT_BYTE_LIMIT = 2048; // 企业微信文本消息字节上限

// Agent 提问等待状态（ask_user 工具触发后，等待用户回答）
// 格式: { userId: { question, options, multiSelect, expireAt } }
const askUserStore = new Map();
const ASK_USER_TTL_MS = 5 * 60 * 1000; // 5分钟内有效

// ====== 指令定义 ======
const COMMANDS = {
  '/latest': { handler: 'handleLatest', desc: '查看最新邮件', risk: 'low' },
  '/email': { handler: 'handleEmailDetail', desc: '查看邮件详情，格式：/email 邮件ID', risk: 'low' },
  '/search': { handler: 'handleSearch', desc: '搜索邮件，格式：/search 关键词', risk: 'low' },
  '/read': { handler: 'handleMarkRead', desc: '标记已读，格式：/read 邮件ID', risk: 'low' },
  '/delete': { handler: 'handleDelete', desc: '删除邮件，格式：/delete 邮件ID', risk: 'high' },
  '/send': { handler: 'handleSendStart', desc: '开始发信流程', risk: 'medium' },
  '/forward': { handler: 'handleForward', desc: '转发邮件，格式：/forward 邮件ID 收件人邮箱', risk: 'medium' },
  '/help': { handler: 'handleHelp', desc: '查看帮助', risk: 'low' },
  '/status': { handler: 'handleStatus', desc: '查看系统状态', risk: 'low' },
  '/unread': { handler: 'handleUnreadCount', desc: '查看未读邮件数', risk: 'low' },
  '/summary': { handler: 'handleSummary', desc: '今日邮件摘要', risk: 'low' },
  '/reply': { handler: 'handleSmartReply', desc: 'AI智能回复邮件', risk: 'medium' },
  '/original': { handler: 'handleViewOriginal', desc: '查看邮件原文', risk: 'low' },
  '/analyze': { handler: 'handleAnalyze', desc: 'AI分析邮件', risk: 'low' }
};

// 中文指令别名映射
const ALIAS_MAP = {
  '最新邮件': '/latest',
  '邮件': '/email',
  '搜索': '/search',
  '已读': '/read',
  '删除': '/delete',
  '发信': '/send',
  '转发': '/forward',
  '帮助': '/help',
  '状态': '/status',
  '未读': '/unread',
  '摘要': '/summary',
  '回复': '/reply',
  '原文': '/original',
  '分析': '/analyze'
};

// 上下文快捷操作映射（查看邮件后可直接回复）
const CONTEXT_ACTIONS = {
  '已读': '/read',
  '删除': '/delete',
  '转发': '/forward',
  '回复': '/reply',
  '原文': '/original',
  '分析': '/analyze'
};

// ====== AI 辅助函数 ======

/**
 * 获取用户AI配置（微信聊天优先使用微信专用模型）
 * @param {number} userId
 * @returns {Promise<{apiKey: string, baseUrl: string, model: string}|null>}
 */
async function getAiConfig(userId) {
  try {
    const [configs] = await pool.query(
      'SELECT api_key_encrypted, encryption_iv, api_base_url, model FROM ai_configs WHERE user_id = ?',
      [userId]
    );

    if (configs.length === 0) {
      return null;
    }

    const config = configs[0];
    const apiKey = decrypt(config.api_key_encrypted, config.encryption_iv);
    const baseUrl = config.api_base_url || 'https://api.deepseek.com';

    // 优先使用微信专用模型，未配置则回退到通用模型
    let model = config.model || 'deepseek-v4-flash';
    try {
      const [wecomSettings] = await pool.query(
        'SELECT wecom_ai_model FROM inbox_settings WHERE user_id = ?',
        [userId]
      );
      if (wecomSettings.length > 0 && wecomSettings[0].wecom_ai_model) {
        model = wecomSettings[0].wecom_ai_model;
      }
    } catch (e) { /* 忽略，使用通用模型 */ }

    return { apiKey, baseUrl, model };
  } catch (err) {
    console.error('获取AI配置失败:', err.message);
    return null;
  }
}

/**
 * 调用AI API
 * @param {number} userId
 * @param {Array} messages - 消息数组 [{role, content}]
 * @param {object} options - { temperature, maxTokens }
 * @returns {Promise<string|null>}
 */
async function callAiApi(userId, messages, options) {
  const aiConfig = await getAiConfig(userId);
  if (!aiConfig) {
    return null;
  }

  const opts = options || {};
  const temperature = opts.temperature !== undefined ? opts.temperature : 0.3;
  const maxTokens = opts.maxTokens || 2000;

  try {
    const response = await fetch(aiConfig.baseUrl + '/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + aiConfig.apiKey
      },
      body: JSON.stringify({
        model: aiConfig.model,
        messages: messages,
        temperature: temperature,
        max_tokens: maxTokens,
        stream: false
      })
    });

    if (!response.ok) {
      console.error('AI API调用失败, status:', response.status);
      return null;
    }

    const data = await response.json();
    const content = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
    return content.trim();
  } catch (err) {
    console.error('调用AI API失败:', err.message);
    return null;
  }
}

// ====== 对话记忆管理 ======

/**
 * 添加消息到对话记忆
 * @param {number} userId
 * @param {string} role - 'user' 或 'assistant'
 * @param {string} content
 */
function addConversationMessage(userId, role, content) {
  if (!conversationStore.has(userId)) {
    conversationStore.set(userId, []);
  }
  const history = conversationStore.get(userId);
  history.push({ role: role, content: content, timestamp: Date.now() });

  // 超过最大条数时裁剪最旧的消息
  if (history.length > CONVERSATION_MAX_MESSAGES) {
    const excess = history.length - CONVERSATION_MAX_MESSAGES;
    history.splice(0, excess);
  }
}

/**
 * 获取对话记忆（排除过期的）
 * @param {number} userId
 * @returns {Array}
 */
function getConversationHistory(userId) {
  const history = conversationStore.get(userId);
  if (!history) return [];

  const now = Date.now();
  // 过滤掉超过30分钟的消息
  const valid = history.filter(function (msg) {
    return now - msg.timestamp < CONVERSATION_TTL_MS;
  });

  if (valid.length !== history.length) {
    conversationStore.set(userId, valid);
  }

  return valid;
}

/**
 * 清除用户对话记忆
 * @param {number} userId
 */
function clearConversation(userId) {
  conversationStore.delete(userId);
}

/**
 * 主入口：处理企业微信消息
 */
async function handleWecomMessage(msgData) {
  const { FromUserName, Content, MsgType } = msgData;

  if (MsgType !== 'text' || !Content) return;

  const wechatUserId = FromUserName;
  const content = Content.trim();

  const userId = await findUserByWechatId(wechatUserId);
  if (!userId) {
    console.log('企业微信消息来自未授权用户:', wechatUserId);
    return;
  }

  // 1. 检查待确认操作
  const pendingConfirm = confirmStore.get(userId);
  if (pendingConfirm && Date.now() < pendingConfirm.expireAt) {
    if (content === '确认' || content === '确定' || content === '是') {
      confirmStore.delete(userId);
      await executeConfirmedAction(userId, wechatUserId, pendingConfirm);
      return;
    } else if (content === '取消' || content === '否' || content === '放弃') {
      confirmStore.delete(userId);
      await replyToUser(userId, '操作已取消。');
      return;
    } else {
      await replyToUser(userId, '请回复「确认」执行操作，或回复「取消」放弃。');
      return;
    }
  }

  // 2. 检查进行中的会话（发信流程、回复确认等）
  const session = sessionStore.get(userId);
  if (session && Date.now() < session.expireAt) {
    await handleSessionInput(userId, wechatUserId, session, content);
    return;
  } else if (session) {
    sessionStore.delete(userId);
  }

  // 3. 检查上下文快捷操作（查看邮件后2分钟内回复「已读」「删除」「转发」等）
  const ctx = contextStore.get(userId);
  if (ctx && Date.now() < ctx.expireAt) {
    const contextAction = CONTEXT_ACTIONS[content];
    if (contextAction) {
      // 「原文」「全文」「original」特殊处理：查看原始邮件
      if (contextAction === '/original' || content === '全文' || content.toLowerCase() === 'original') {
        contextStore.delete(userId);
        await executeCommand(userId, wechatUserId, '/original', String(ctx.emailId), COMMANDS['/original']);
        return;
      }
      contextStore.delete(userId);
      // 对当前邮件执行操作
      await executeCommand(userId, wechatUserId, contextAction, String(ctx.emailId), COMMANDS[contextAction]);
      return;
    }
    // 「原文」「全文」「original」查看原始邮件
    if (content === '原文' || content === '全文' || content.toLowerCase() === 'original') {
      const emailId = ctx.emailId;
      contextStore.delete(userId);
      await executeCommand(userId, wechatUserId, '/original', String(emailId), COMMANDS['/original']);
      return;
    }
    // 转发 + 邮箱地址
    if (content.startsWith('转发 ') || content.startsWith('转发　')) {
      const forwardArg = ctx.emailId + ' ' + content.substring(3).trim();
      contextStore.delete(userId);
      await executeCommand(userId, wechatUserId, '/forward', forwardArg, COMMANDS['/forward']);
      return;
    }
  } else if (ctx) {
    contextStore.delete(userId);
  }

  // 4. 检查搜索翻页
  if (content === '下一页' || content === '翻页' || content === 'more') {
    const searchState = searchPageStore.get(userId);
    if (searchState && Date.now() < searchState.expireAt) {
      searchState.page++;
      await handleSearchPage(userId, searchState);
      return;
    }
  }

  // 5. 解析指令
  const parsed = parseCommand(content);
  if (parsed) {
    const cmdDef = COMMANDS[parsed.command];
    if (cmdDef) {
      await executeCommand(userId, wechatUserId, parsed.command, parsed.args, cmdDef);
      return;
    }
  }

  // 6. 尝试一行式发信：发信给xxx@xx.com 主题 正文
  const quickSend = parseQuickSend(content);
  if (quickSend) {
    await handleQuickSend(userId, wechatUserId, quickSend);
    return;
  }

  // 6.5 Agent 提问等待中：本条消息视为对问题的回答（编号转选项文本），直接回传 Agent
  const pendingAsk = askUserStore.get(userId);
  if (pendingAsk && Date.now() < pendingAsk.expireAt) {
    askUserStore.delete(userId);
    const answer = resolveAskUserAnswer(pendingAsk, content);
    await handleAgentMessage(userId, wechatUserId, answer);
    return;
  } else if (pendingAsk) {
    askUserStore.delete(userId);
  }

  // 7. Agent 智能助理
  await handleAgentMessage(userId, wechatUserId, content);
}

/**
 * 将用户对 Agent 提问的回复解析为明确答案
 * - 回复编号（如「2」或多选「1,3」）时映射为对应选项文本
 * - 回复其他内容则视为自由回答，原样返回（并在前缀标注，便于模型区分）
 */
function resolveAskUserAnswer(pendingAsk, content) {
  const trimmed = String(content || '').trim();
  const options = pendingAsk.options || [];
  if (options.length === 0 || !trimmed) {
    return '（针对提问的回答）' + trimmed;
  }

  // 提取消息中的所有数字，尝试映射为选项编号
  const nums = trimmed.match(/\d+/g);
  if (nums && nums.length > 0) {
    const indexes = [];
    nums.forEach(function (n) {
      const idx = parseInt(n, 10) - 1;
      if (idx >= 0 && idx < options.length && indexes.indexOf(idx) === -1) indexes.push(idx);
    });
    // 只有当消息里除数字和分隔符外没有其他实质内容时，才认定为编号选择
    const onlyNumbers = /^[\d\s,，、和及与]+?$/.test(trimmed);
    if (indexes.length > 0 && onlyNumbers) {
      const picked = indexes.map(function (i) { return options[i]; });
      return '（针对提问的回答）' + picked.join(pendingAsk.multiSelect ? '；' : '');
    }
  }

  return '（针对提问的回答）' + trimmed;
}

/**
 * 根据企业微信用户ID查找系统用户
 */
async function findUserByWechatId(wechatUserId) {
  try {
    const [rows] = await pool.query(
      'SELECT user_id FROM inbox_settings WHERE wecom_to_user = ? AND wecom_push_enabled = 1',
      [wechatUserId]
    );
    // wecom_to_user 由用户自行填写：若多个用户绑定同一企微账号，指令会落到错误用户的邮箱，
    // 此时拒绝处理并告警（保存配置时已做唯一性校验，此处兼覆历史数据）
    if (rows.length > 1) {
      console.error('[安全告警] 企业微信账号被多个用户绑定，已拒绝处理:', wechatUserId, 'user_ids=', rows.map(function (r) { return r.user_id; }).join(','));
      return null;
    }
    return rows.length > 0 ? rows[0].user_id : null;
  } catch (err) {
    console.error('查找企业微信用户失败:', err.message);
    return null;
  }
}

/**
 * 解析指令（斜杠命令 + 中文指令）
 */
function parseCommand(content) {
  if (!content) return null;

  // 斜杠命令
  const slashMatch = content.match(/^\/(\w+)(?:\s+(.*))?$/);
  if (slashMatch) {
    const cmd = '/' + slashMatch[1];
    if (COMMANDS[cmd]) {
      return { command: cmd, args: (slashMatch[2] || '').trim() };
    }
  }

  // 中文指令
  for (const [alias, cmd] of Object.entries(ALIAS_MAP)) {
    if (content === alias) {
      return { command: cmd, args: '' };
    }
    if (content.startsWith(alias + ' ') || content.startsWith(alias + '　')) {
      return { command: cmd, args: content.substring(alias.length).trim() };
    }
  }

  return null;
}

/**
 * 解析一行式快速发信
 * 支持格式：
 *   发信给 xxx@xx.com 主题 正文
 *   发信给 xxx@xx.com | 主题 | 正文
 *   发信给 张三 主题 正文（联系人名称匹配）
 */
function parseQuickSend(content) {
  // 匹配「发信给」开头的消息
  const match = content.match(/^发信给\s+(.+)$/);
  if (!match) return null;

  const rest = match[1].trim();

  // 尝试竖线分隔：发信给 xxx@xx.com | 主题 | 正文
  if (rest.indexOf('|') !== -1) {
    const parts = rest.split('|').map(function (s) { return s.trim(); });
    if (parts.length >= 2) {
      return {
        recipient: parts[0],
        subject: parts[1] || '',
        body: parts.slice(2).join('|').trim() || ''
      };
    }
  }

  // 尝试空格分隔：发信给 xxx@xx.com 主题 正文
  // 第一个token是收件人（邮箱或名称），后面是主题和正文
  const spaceParts = rest.split(/\s+/);
  if (spaceParts.length >= 2) {
    return {
      recipient: spaceParts[0],
      subject: spaceParts.slice(1).join(' '),
      body: ''
    };
  }

  // 只有收件人
  return {
    recipient: rest,
    subject: '',
    body: ''
  };
}

/**
 * 执行指令
 */
async function executeCommand(userId, wechatUserId, command, args, cmdDef) {
  try {
    const handler = module.exports[cmdDef.handler];
    if (!handler) {
      await replyToUser(userId, '指令处理函数未实现');
      return;
    }

    // 高风险操作需要确认
    if (cmdDef.risk === 'high') {
      confirmStore.set(userId, {
        action: command,
        args: args,
        expireAt: Date.now() + CONFIRM_TTL_MS
      });
      await replyToUser(userId, '⚠️ 此操作不可撤销，请回复「确认」执行，或回复「取消」放弃。');
      return;
    }

    // 中等风险（发信走多轮对话，转发走确认）
    if (cmdDef.risk === 'medium' && command === '/send') {
      await handler(userId, wechatUserId, args);
      return;
    }

    if (cmdDef.risk === 'medium') {
      confirmStore.set(userId, {
        action: command,
        args: args,
        expireAt: Date.now() + CONFIRM_TTL_MS
      });
      await replyToUser(userId, '⚠️ 请确认操作，回复「确认」执行，或回复「取消」放弃。');
      return;
    }

    await handler(userId, wechatUserId, args);
  } catch (err) {
    console.error('执行指令失败:', err.message);
    await replyToUser(userId, '操作失败：' + err.message);
  }
}

/**
 * 执行已确认的操作
 */
async function executeConfirmedAction(userId, wechatUserId, pendingConfirm) {
  const cmdDef = COMMANDS[pendingConfirm.action];
  if (!cmdDef) {
    await replyToUser(userId, '操作已过期，请重新发起。');
    return;
  }

  try {
    const handler = module.exports[cmdDef.handler];
    if (handler) {
      await handler(userId, wechatUserId, pendingConfirm.args, true);
    }
  } catch (err) {
    console.error('执行确认操作失败:', err.message);
    await replyToUser(userId, '操作失败：' + err.message);
  }
}

/**
 * 生成完整消息查看链接的签名
 * 签名内容：msgId|userId|expireTimestamp
 * 使用 HMAC-SHA256，密钥为 JWT_SECRET
 * @param {string} msgId - 消息ID
 * @param {number} userId - 用户ID
 * @param {number} expire - 过期时间戳
 * @returns {string} 签名串（格式：expire.hex）
 */
function generateFullMessageSign(msgId, userId, expire) {
  const payload = msgId + '|' + userId + '|' + expire;
  const secret = SIGN_SECRET;
  const hmac = crypto.createHmac('sha256', secret);
  hmac.update(payload);
  return expire + '.' + hmac.digest('hex');
}

/**
 * 存储完整消息并生成查看链接
 * @param {string} content - 完整消息内容
 * @param {number} userId - 用户ID
 * @returns {string|null} 查看链接，若未配置 TRACKING_BASE_URL 则返回 null
 */
function storeFullMessage(content, userId) {
  const msgId = crypto.randomUUID();
  const expire = Date.now() + FULL_MESSAGE_TTL_MS;

  fullMessageStore.set(msgId, {
    content: content,
    userId: userId,
    expireAt: expire
  });

  // 清理过期消息
  for (const [key, value] of fullMessageStore) {
    if (Date.now() > value.expireAt) {
      fullMessageStore.delete(key);
    }
  }

  const baseUrl = process.env.TRACKING_BASE_URL || '';
  if (!baseUrl) {
    console.error('未配置 TRACKING_BASE_URL 环境变量，无法生成完整消息查看链接');
    return null;
  }

  const sign = generateFullMessageSign(msgId, userId, expire);
  return baseUrl + '/full-message?id=' + msgId + '&uid=' + userId + '&sign=' + encodeURIComponent(sign);
}

/**
 * 获取完整消息内容（验证签名）
 * @param {string} msgId - 消息ID
 * @param {number} userId - 用户ID
 * @param {string} sign - 签名串
 * @returns {{valid: boolean, content?: string, error?: string}}
 */
function getFullMessage(msgId, userId, sign) {
  const msg = fullMessageStore.get(msgId);
  if (!msg) {
    return { valid: false, error: '消息不存在或已过期' };
  }
  if (Date.now() > msg.expireAt) {
    fullMessageStore.delete(msgId);
    return { valid: false, error: '消息已过期' };
  }
  if (msg.userId !== parseInt(userId, 10)) {
    return { valid: false, error: '无权访问' };
  }

  // 验证签名
  const parts = sign.split('.');
  if (parts.length !== 2) {
    return { valid: false, error: '签名格式错误' };
  }
  const expire = parseInt(parts[0], 10);
  const sigHex = parts[1];
  if (isNaN(expire) || Date.now() > expire) {
    return { valid: false, error: '链接已过期' };
  }

  const payload = msgId + '|' + userId + '|' + expire;
  const secret = SIGN_SECRET;
  const hmac = crypto.createHmac('sha256', secret);
  hmac.update(payload);
  const expectedSig = hmac.digest('hex');

  if (!timingSafeEqualStr(sigHex, expectedSig)) {
    return { valid: false, error: '签名无效' };
  }

  return { valid: true, content: msg.content };
}

/**
 * 回复用户消息
 */
async function replyToUser(userId, text) {
  try {
    const settings = await getWecomPushSettings(userId);
    if (!settings.wecom_push_enabled || !settings.wecom_corp_id || !settings.wecom_agent_id || !settings.has_secret) {
      console.error('无法回复用户：企业微信配置不完整, userId:', userId);
      return;
    }

    const corpSecret = await getDecryptedCorpSecret(userId);
    if (!corpSecret) {
      console.error('无法回复用户：解密corp_secret失败, userId:', userId);
      return;
    }

    // 内容过长时截断并生成查看链接（按字节数计算，确保不超企业微信限制）
    let sendContent = text;
    if (text) {
      const textBytes = Buffer.byteLength(text, 'utf8');
      if (textBytes > WECOM_TEXT_BYTE_LIMIT) {
        const viewUrl = storeFullMessage(text, userId);
        if (viewUrl) {
          // 截断提示 + 链接的固定部分
          const truncSuffix = '\n\n...(内容过长已截断)\n查看完整内容：' + viewUrl;
          const suffixBytes = Buffer.byteLength(truncSuffix, 'utf8');
          // 留出后缀的字节空间，按字符逐步截断
          const maxContentBytes = WECOM_TEXT_BYTE_LIMIT - suffixBytes;
          let truncated = '';
          let currentBytes = 0;
          for (let i = 0; i < text.length; i++) {
            const charBytes = Buffer.byteLength(text[i], 'utf8');
            if (currentBytes + charBytes > maxContentBytes) break;
            truncated += text[i];
            currentBytes += charBytes;
          }
          sendContent = truncated + truncSuffix;
        } else {
          // 无链接时，直接按字节截断
          let truncated = '';
          let currentBytes = 0;
          const truncNotice = '\n\n...(内容过长已截断)';
          const noticeBytes = Buffer.byteLength(truncNotice, 'utf8');
          const maxContentBytes = WECOM_TEXT_BYTE_LIMIT - noticeBytes;
          for (let i = 0; i < text.length; i++) {
            const charBytes = Buffer.byteLength(text[i], 'utf8');
            if (currentBytes + charBytes > maxContentBytes) break;
            truncated += text[i];
            currentBytes += charBytes;
          }
          sendContent = truncated + truncNotice;
        }
      }
    }

    await sendWecomMessage({
      corpId: settings.wecom_corp_id,
      corpSecret: corpSecret,
      agentId: settings.wecom_agent_id,
      toUser: settings.wecom_to_user,
      content: sendContent
    });
  } catch (err) {
    console.error('回复企业微信消息失败:', err.message);
  }
}

// ====== 联系人匹配 ======

/**
 * 根据名称匹配邮箱地址
 * 优先从通讯录匹配，其次从历史邮件匹配
 * @returns {string|null} 匹配到的邮箱地址
 */
async function resolveRecipient(userId, nameOrEmail) {
  // 如果本身就是邮箱格式，直接返回
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nameOrEmail)) {
    return nameOrEmail;
  }

  // 1. 从通讯录匹配
  try {
    const [contacts] = await pool.query(
      'SELECT email FROM contacts WHERE user_id = ? AND (name LIKE ? OR email LIKE ?) LIMIT 1',
      [userId, '%' + nameOrEmail + '%', '%' + nameOrEmail + '%']
    );
    if (contacts.length > 0) {
      return contacts[0].email;
    }
  } catch (err) {
    // contacts 表可能不存在，忽略
  }

  // 2. 从历史邮件匹配（发件人或收件人）
  try {
    const [fromEmails] = await pool.query(
      'SELECT from_email, from_name FROM inbox_emails WHERE user_id = ? AND (from_name LIKE ? OR from_email LIKE ?) ORDER BY received_at DESC LIMIT 1',
      [userId, '%' + nameOrEmail + '%', '%' + nameOrEmail + '%']
    );
    if (fromEmails.length > 0 && fromEmails[0].from_email) {
      return fromEmails[0].from_email;
    }
  } catch (err) {
    // 忽略
  }

  return null;
}

// ====== 邮件操作指令 ======

/**
 * /latest - 查看最新邮件
 */
async function handleLatest(userId, wechatUserId, args) {
  const limit = parseInt(args) || 5;
  const maxLimit = Math.min(limit, 10);

  const [emails] = await pool.query(
    'SELECT id, subject, from_name, from_email, received_at, is_read FROM inbox_emails WHERE user_id = ? ORDER BY received_at DESC LIMIT ?',
    [userId, maxLimit]
  );

  if (emails.length === 0) {
    await replyToUser(userId, '📭 收件箱为空，暂无邮件。');
    return;
  }

  let content = '📬 最新邮件：\n\n';
  emails.forEach(function (e, idx) {
    const readMark = e.is_read ? '' : '🔴';
    const from = e.from_name || e.from_email || '未知';
    const time = formatShortTime(new Date(e.received_at));
    content += (idx + 1) + '. ' + readMark + (e.subject || '(无主题)') + '\n';
    content += '   来自：' + from + ' | ' + time + '\n';
    content += '   ID：' + e.id + '\n\n';
  });

  content += '回复「邮件 ID」查看详情';

  await replyToUser(userId, content);
}

/**
 * /email - 查看邮件详情（AI增强版：优先显示AI摘要）
 */
async function handleEmailDetail(userId, wechatUserId, args) {
  const emailId = parseInt(args);
  if (!emailId) {
    await replyToUser(userId, '请指定邮件ID，格式：邮件 123 或 /email 123');
    return;
  }

  const [emails] = await pool.query(
    'SELECT * FROM inbox_emails WHERE id = ? AND user_id = ?',
    [emailId, userId]
  );

  if (emails.length === 0) {
    await replyToUser(userId, '邮件不存在（ID：' + emailId + '）');
    return;
  }

  const email = emails[0];
  const from = email.from_name
    ? email.from_name + ' <' + (email.from_email || '') + '>'
    : (email.from_email || '未知');
  const time = formatDateTime(new Date(email.received_at));

  // 尝试AI摘要
  const aiConfig = await getAiConfig(userId);
  let aiSummary = null;

  if (aiConfig) {
    let body = email.body_text;
    if (!body && email.body_html) {
      body = htmlToText(email.body_html);
    }
    if (!body) body = '(无正文)';

    const summaryPrompt = `你是一个智能邮件助手。请对以下邮件内容进行分析，提取关键信息。

邮件主题：${email.subject || '(无主题)'}
发件人：${from}
时间：${time}
正文内容：
${body.substring(0, 2000)}

请按以下格式输出（每项一行，如某项无内容则不显示该行）：
📌 核心内容：[1-2句核心要点总结]
⏰ 时间信息：[提取的日期/时间/截止日期，如无则不显示]
✅ 待办事项：[提取的待办/需要执行的操作，如无则不显示]
📞 联系方式：[提取的联系方式/链接/电话，如无则不显示]
⚡ 重要程度：[高/中/低，根据紧急性、是否需要回复、是否来自重要联系人判断]

注意：
- 核心内容和重要程度为必填项
- 其他项如无相关内容则不输出该行
- 保持简洁，每项不超过一句话`;

    aiSummary = await callAiApi(userId, [
      { role: 'system', content: '你是一个智能邮件分析助手，擅长提取邮件关键信息。请严格按照指定格式输出。' },
      { role: 'user', content: summaryPrompt }
    ], { temperature: 0.2, maxTokens: 500 });
  }

  let content = '📧 邮件详情（ID：' + emailId + '）\n\n';
  content += '主题：' + (email.subject || '(无主题)') + '\n';
  content += '发件人：' + from + '\n';
  content += '时间：' + time + '\n';
  if (email.to_email) content += '收件人：' + email.to_email + '\n';

  if (aiSummary) {
    content += '\n--- AI 摘要 ---\n' + aiSummary;
    content += '\n\n--- 快捷操作（2分钟内有效）---';
    content += '\n• 回复「原文」查看完整正文';
    content += '\n• 回复「回复」AI生成回复';
    content += '\n• 回复「分析」AI深度分析';
    content += '\n• 回复「已读」标记已读';
    content += '\n• 回复「删除」删除邮件';
    content += '\n• 回复「转发 邮箱」转发邮件';
  } else {
    // AI未配置或失败，显示原始正文（保持原有行为）
    let body = email.body_text;
    if (!body && email.body_html) {
      body = htmlToText(email.body_html);
    }
    if (!body) body = '(无正文)';
    if (body.length > 800) {
      body = body.substring(0, 800) + '\n\n...(正文过长已截断)';
    }
    content += '\n--- 正文 ---\n' + body;
    content += '\n\n--- 快捷操作（2分钟内有效）---';
    content += '\n• 回复「已读」标记已读';
    content += '\n• 回复「删除」删除邮件';
    content += '\n• 回复「转发 邮箱」转发邮件';
  }

  // 添加网页查看链接
  const viewUrl = generateEmailViewUrl(emailId, userId);
  if (viewUrl) {
    content += '\n\n🔗 在网页中查看：' + viewUrl;
  }

  // 设置上下文：记录当前查看的邮件
  contextStore.set(userId, {
    emailId: emailId,
    expireAt: Date.now() + CONTEXT_TTL_MS
  });

  // 自动标记为已读
  if (!email.is_read) {
    try {
      await pool.query(
        'UPDATE inbox_emails SET is_read = 1 WHERE id = ? AND user_id = ?',
        [emailId, userId]
      );
    } catch (e) { /* 忽略 */ }
  }

  await replyToUser(userId, content);
}

/**
 * /original - 查看邮件原文（不经过AI摘要）
 */
async function handleViewOriginal(userId, wechatUserId, args) {
  const emailId = parseInt(args);
  if (!emailId) {
    await replyToUser(userId, '请指定邮件ID，格式：原文 123 或 /original 123');
    return;
  }

  const [emails] = await pool.query(
    'SELECT * FROM inbox_emails WHERE id = ? AND user_id = ?',
    [emailId, userId]
  );

  if (emails.length === 0) {
    await replyToUser(userId, '邮件不存在（ID：' + emailId + '）');
    return;
  }

  const email = emails[0];
  const from = email.from_name
    ? email.from_name + ' <' + (email.from_email || '') + '>'
    : (email.from_email || '未知');
  const time = formatDateTime(new Date(email.received_at));

  let body = email.body_text;
  if (!body && email.body_html) {
    body = htmlToText(email.body_html);
  }
  if (!body) body = '(无正文)';
  if (body.length > 800) {
    body = body.substring(0, 800) + '\n\n...(正文过长已截断)';
  }

  let content = '📧 邮件原文（ID：' + emailId + '）\n\n';
  content += '主题：' + (email.subject || '(无主题)') + '\n';
  content += '发件人：' + from + '\n';
  content += '时间：' + time + '\n';
  if (email.to_email) content += '收件人：' + email.to_email + '\n';
  content += '\n--- 正文 ---\n' + body;
  content += '\n\n--- 快捷操作（2分钟内有效）---';
  content += '\n• 回复「回复」AI生成回复';
  content += '\n• 回复「分析」AI深度分析';
  content += '\n• 回复「已读」标记已读';
  content += '\n• 回复「删除」删除邮件';
  content += '\n• 回复「转发 邮箱」转发邮件';

  // 添加网页查看链接
  const viewUrl = generateEmailViewUrl(emailId, userId);
  if (viewUrl) {
    content += '\n\n🔗 在网页中查看：' + viewUrl;
  }

  // 刷新上下文
  contextStore.set(userId, {
    emailId: emailId,
    expireAt: Date.now() + CONTEXT_TTL_MS
  });

  await replyToUser(userId, content);
}

/**
 * /reply - AI智能回复邮件
 */
async function handleSmartReply(userId, wechatUserId, args) {
  const emailId = parseInt(args);
  if (!emailId) {
    await replyToUser(userId, '请指定邮件ID，格式：回复 123 或 /reply 123');
    return;
  }

  const aiConfig = await getAiConfig(userId);
  if (!aiConfig) {
    await replyToUser(userId, '未配置AI，无法使用智能回复功能。请在设置中配置AI。');
    return;
  }

  const [emails] = await pool.query(
    'SELECT * FROM inbox_emails WHERE id = ? AND user_id = ?',
    [emailId, userId]
  );

  if (emails.length === 0) {
    await replyToUser(userId, '邮件不存在（ID：' + emailId + '）');
    return;
  }

  const email = emails[0];
  const from = email.from_name
    ? email.from_name + ' <' + (email.from_email || '') + '>'
    : (email.from_email || '未知');

  let body = email.body_text;
  if (!body && email.body_html) {
    body = htmlToText(email.body_html);
  }
  if (!body) body = '(无正文)';

  await replyToUser(userId, '🤖 AI正在生成回复建议...');

  const replyPrompt = `你是一个专业的邮件回复助手。请根据以下邮件内容，生成一封得体的回复邮件。

原邮件信息：
主题：${email.subject || '(无主题)'}
发件人：${from}
正文：
${body.substring(0, 2000)}

要求：
1. 回复内容应针对原邮件的核心内容
2. 语气专业、礼貌
3. 如有待办事项，确认收到并说明处理计划
4. 回复内容简洁明了，适合商务沟通
5. 只输出回复正文，不要包含主题行`;

  const replyText = await callAiApi(userId, [
    { role: 'system', content: '你是一个专业的商务邮件回复助手。请生成得体、专业的邮件回复。只输出回复正文。' },
    { role: 'user', content: replyPrompt }
  ], { temperature: 0.5, maxTokens: 1000 });

  if (!replyText) {
    await replyToUser(userId, 'AI生成回复失败，请稍后再试或手动回复。');
    return;
  }

  // 进入回复确认会话
  sessionStore.set(userId, {
    state: 'reply_confirm',
    data: {
      emailId: emailId,
      recipient: email.from_email || email.reply_to_email,
      subject: email.subject ? 'Re: ' + email.subject : 'Re: (无主题)',
      replyText: replyText
    },
    expireAt: Date.now() + SESSION_TTL_MS
  });

  let preview = '🤖 AI回复建议\n\n';
  preview += '收件人：' + (email.from_email || email.reply_to_email || '未知') + '\n';
  preview += '主题：' + (email.subject ? 'Re: ' + email.subject : 'Re: (无主题)') + '\n';
  preview += '\n--- 回复内容 ---\n' + replyText;
  preview += '\n\n--- 操作 ---';
  preview += '\n• 回复「确认」直接发送此回复';
  preview += '\n• 回复「修改」+ 新内容替换回复内容';
  preview += '\n• 回复「取消」放弃回复';

  await replyToUser(userId, preview);
}

/**
 * /analyze - AI深度分析邮件
 */
async function handleAnalyze(userId, wechatUserId, args) {
  const emailId = parseInt(args);
  if (!emailId) {
    await replyToUser(userId, '请指定邮件ID，格式：分析 123 或 /analyze 123');
    return;
  }

  const aiConfig = await getAiConfig(userId);
  if (!aiConfig) {
    await replyToUser(userId, '未配置AI，无法使用分析功能。请在设置中配置AI。');
    return;
  }

  const [emails] = await pool.query(
    'SELECT * FROM inbox_emails WHERE id = ? AND user_id = ?',
    [emailId, userId]
  );

  if (emails.length === 0) {
    await replyToUser(userId, '邮件不存在（ID：' + emailId + '）');
    return;
  }

  const email = emails[0];
  const from = email.from_name
    ? email.from_name + ' <' + (email.from_email || '') + '>'
    : (email.from_email || '未知');
  const time = formatDateTime(new Date(email.received_at));

  let body = email.body_text;
  if (!body && email.body_html) {
    body = htmlToText(email.body_html);
  }
  if (!body) body = '(无正文)';

  await replyToUser(userId, '🤖 AI正在深度分析邮件...');

  const analyzePrompt = `你是一个智能邮件分析专家。请对以下邮件进行深度分析。

邮件信息：
主题：${email.subject || '(无主题)'}
发件人：${from}
时间：${time}
正文：
${body.substring(0, 2000)}

请从以下维度进行深度分析：

1. 📋 内容概述（2-3句话概括邮件核心内容）
2. 🎯 意图分析（发件人的目的和期望）
3. ⏰ 时间敏感性（是否有截止日期、紧急程度）
4. ✅ 行动项（需要收件人执行的具体操作）
5. ⚠️ 风险提示（可能的风险或需要注意的问题）
6. 💡 建议回复策略（建议如何回复，回复要点）
7. 🏷️ 分类标签（如：工作/个人/通知/邀请/审批等）

请确保分析全面、准确，每项用1-2句话说明。`;

  const analysisResult = await callAiApi(userId, [
    { role: 'system', content: '你是一个智能邮件分析专家，擅长深度分析邮件内容并提供专业建议。' },
    { role: 'user', content: analyzePrompt }
  ], { temperature: 0.3, maxTokens: 1500 });

  if (!analysisResult) {
    await replyToUser(userId, 'AI分析失败，请稍后再试。');
    return;
  }

  let content = '🤖 AI深度分析（邮件ID：' + emailId + '）\n\n';
  content += analysisResult;
  content += '\n\n--- 快捷操作（2分钟内有效）---';
  content += '\n• 回复「回复」AI生成回复';
  content += '\n• 回复「原文」查看完整正文';
  content += '\n• 回复「已读」标记已读';
  content += '\n• 回复「删除」删除邮件';

  // 添加网页查看链接
  const viewUrl = generateEmailViewUrl(emailId, userId);
  if (viewUrl) {
    content += '\n\n🔗 在网页中查看：' + viewUrl;
  }

  // 刷新上下文
  contextStore.set(userId, {
    emailId: emailId,
    expireAt: Date.now() + CONTEXT_TTL_MS
  });

  await replyToUser(userId, content);
}

/**
 * /search - 搜索邮件（支持翻页）
 */
async function handleSearch(userId, wechatUserId, args) {
  if (!args) {
    await replyToUser(userId, '请输入搜索关键词，格式：搜索 关键词 或 /search 关键词');
    return;
  }

  // 重置翻页状态
  const searchState = {
    keyword: args,
    page: 1,
    total: 0,
    expireAt: Date.now() + SEARCH_PAGE_TTL_MS
  };

  // 查询总数
  const keyword = '%' + args + '%';
  const [countResult] = await pool.query(
    'SELECT COUNT(*) as total FROM inbox_emails WHERE user_id = ? AND (subject LIKE ? OR from_email LIKE ? OR from_name LIKE ?)',
    [userId, keyword, keyword, keyword]
  );
  searchState.total = countResult[0].total;

  searchPageStore.set(userId, searchState);
  await handleSearchPage(userId, searchState);
}

/**
 * 搜索结果翻页渲染
 */
async function handleSearchPage(userId, searchState) {
  const keyword = '%' + searchState.keyword + '%';
  const offset = (searchState.page - 1) * SEARCH_PAGE_SIZE;

  const [emails] = await pool.query(
    'SELECT id, subject, from_name, from_email, received_at, is_read FROM inbox_emails WHERE user_id = ? AND (subject LIKE ? OR from_email LIKE ? OR from_name LIKE ?) ORDER BY received_at DESC LIMIT ? OFFSET ?',
    [userId, keyword, keyword, keyword, SEARCH_PAGE_SIZE, offset]
  );

  if (emails.length === 0 && searchState.page === 1) {
    await replyToUser(userId, '🔍 未找到包含「' + searchState.keyword + '」的邮件。');
    searchPageStore.delete(userId);
    return;
  }

  if (emails.length === 0) {
    await replyToUser(userId, '🔍 已无更多搜索结果。');
    searchPageStore.delete(userId);
    return;
  }

  const totalPages = Math.ceil(searchState.total / SEARCH_PAGE_SIZE);
  let content = '🔍 搜索「' + searchState.keyword + '」第' + searchState.page + '/' + totalPages + '页（共' + searchState.total + '封）：\n\n';

  emails.forEach(function (e, idx) {
    const readMark = e.is_read ? '' : '🔴';
    const from = e.from_name || e.from_email || '未知';
    const time = formatShortTime(new Date(e.received_at));
    content += (offset + idx + 1) + '. ' + readMark + (e.subject || '(无主题)') + '\n';
    content += '   来自：' + from + ' | ' + time + '\n';
    content += '   ID：' + e.id + '\n\n';
  });

  if (searchState.page < totalPages) {
    content += '回复「下一页」查看更多，回复「邮件 ID」查看详情';
  } else {
    content += '回复「邮件 ID」查看详情';
  }

  // 刷新过期时间
  searchState.expireAt = Date.now() + SEARCH_PAGE_TTL_MS;

  await replyToUser(userId, content);
}

/**
 * /read - 标记已读
 */
async function handleMarkRead(userId, wechatUserId, args, confirmed) {
  const emailId = parseInt(args);
  if (!emailId) {
    await replyToUser(userId, '请指定邮件ID，格式：已读 123 或 /read 123');
    return;
  }

  try {
    await syncReadStatusToServer(userId, emailId, true);
    await replyToUser(userId, '✅ 邮件（ID：' + emailId + '）已标记为已读。');
  } catch (err) {
    await replyToUser(userId, '标记已读失败：' + err.message);
  }
}

/**
 * /delete - 删除邮件（高风险，需确认）
 */
async function handleDelete(userId, wechatUserId, args, confirmed) {
  const emailId = parseInt(args);
  if (!emailId) {
    await replyToUser(userId, '请指定邮件ID，格式：删除 123 或 /delete 123');
    return;
  }

  if (!confirmed) {
    return;
  }

  try {
    await deleteEmailsFromServer(userId, [emailId]);
    await replyToUser(userId, '🗑️ 邮件（ID：' + emailId + '）已删除。');
  } catch (err) {
    await replyToUser(userId, '删除失败：' + err.message);
  }
}

/**
 * /unread - 查看未读邮件数
 */
async function handleUnreadCount(userId, wechatUserId, args) {
  const [result] = await pool.query(
    'SELECT COUNT(*) as count FROM inbox_emails WHERE user_id = ? AND is_read = 0',
    [userId]
  );
  await replyToUser(userId, '📬 当前未读邮件：' + result[0].count + ' 封');
}

/**
 * /status - 查看系统状态
 */
async function handleStatus(userId, wechatUserId, args) {
  const [unreadResult] = await pool.query(
    'SELECT COUNT(*) as count FROM inbox_emails WHERE user_id = ? AND is_read = 0',
    [userId]
  );
  const [totalResult] = await pool.query(
    'SELECT COUNT(*) as count FROM inbox_emails WHERE user_id = ?',
    [userId]
  );
  const [settings] = await pool.query(
    'SELECT last_sync_at, last_sync_status FROM inbox_settings WHERE user_id = ?',
    [userId]
  );

  let content = '📊 系统状态\n\n';
  content += '未读邮件：' + unreadResult[0].count + ' 封\n';
  content += '总邮件数：' + totalResult[0].count + ' 封\n';
  if (settings.length > 0 && settings[0].last_sync_at) {
    content += '上次同步：' + formatDateTime(new Date(settings[0].last_sync_at)) + '\n';
    content += '同步状态：' + (settings[0].last_sync_status || '未知') + '\n';
  }

  const aiConfig = await getAiConfig(userId);
  content += 'AI助手：' + (aiConfig ? '已配置' : '未配置') + '\n';

  await replyToUser(userId, content);
}

/**
 * /help - 查看帮助
 */
async function handleHelp(userId, wechatUserId, args) {
  let content = '📖 个人邮局 - 智能私人助理\n\n';
  content += '📧 邮件操作：\n';
  content += '• 最新邮件 / /latest\n';
  content += '• 邮件 ID / /email ID\n';
  content += '• 搜索 关键词 / /search 关键词\n';
  content += '• 已读 / 删除 / 转发（查看邮件后可直接回复）\n';
  content += '• 未读 / /unread\n\n';
  content += '🤖 AI智能功能：\n';
  content += '• 回复 ID / /reply ID - AI智能回复邮件\n';
  content += '• 原文 ID / /original ID - 查看邮件原文\n';
  content += '• 分析 ID / /analyze ID - AI深度分析邮件\n';
  content += '• 查看邮件详情时自动生成AI摘要\n';
  content += '• 发信正文前加「润色：」可AI润色\n\n';
  content += '✉️ 发信操作：\n';
  content += '• 发信 / /send - 多轮引导发信\n';
  content += '• 发信给 邮箱 主题 正文 - 一行式快速发信\n';
  content += '• 发信给 邮箱 | 主题 | 正文 - 竖线分隔\n';
  content += '• 发信给 张三 ... - 支持联系人名称\n';
  content += '• 转发 ID 邮箱 / /forward ID 邮箱\n\n';
  content += '⏰ 提醒功能：\n';
  content += '• 提醒我 5分钟后 开会\n';
  content += '• 提醒我 2025-01-15 09:00 提交报告\n';
  content += '• 查看提醒 / 删除提醒\n\n';
  content += '🔍 信息查询：\n';
  content += '• 天气 城市 - 查询天气\n';
  content += '• 搜索 关键词 - 网页搜索\n';
  content += '• 计算 表达式 - 数学计算\n';
  content += '• 现在几点 - 查询时间\n\n';
  content += '📊 其他：\n';
  content += '• 摘要 / /summary\n';
  content += '• 状态 / /status\n';
  content += '• 下一页 - 搜索结果翻页\n\n';
  content += '💡 也可以直接用自然语言描述需求，AI助理会理解并执行。\n';
  content += '支持多步任务，如「帮我看看今天的邮件，然后回复第一封」。';

  await replyToUser(userId, content);
}

// ====== 快速发信 ======

/**
 * 处理一行式快速发信
 */
async function handleQuickSend(userId, wechatUserId, quickSend) {
  // 解析收件人（可能是邮箱或联系人名称）
  const resolvedEmail = await resolveRecipient(userId, quickSend.recipient);
  if (!resolvedEmail) {
    // 无法解析，进入多轮引导流程
    sessionStore.set(userId, {
      state: 'send_recipient',
      data: { recipientHint: quickSend.recipient },
      expireAt: Date.now() + SESSION_TTL_MS
    });
    await replyToUser(userId, '⚠️ 未找到「' + quickSend.recipient + '」的邮箱地址。\n\n请输入正确的收件人邮箱：\n（回复「取消」可退出）');
    return;
  }

  // 如果缺少主题，进入多轮引导
  if (!quickSend.subject) {
    sessionStore.set(userId, {
      state: 'send_subject',
      data: { recipient: resolvedEmail },
      expireAt: Date.now() + SESSION_TTL_MS
    });
    await replyToUser(userId, '✅ 收件人：' + resolvedEmail + '\n\n请输入邮件主题：');
    return;
  }

  // 如果缺少正文，进入多轮引导
  if (!quickSend.body) {
    sessionStore.set(userId, {
      state: 'send_body',
      data: { recipient: resolvedEmail, subject: quickSend.subject },
      expireAt: Date.now() + SESSION_TTL_MS
    });
    await replyToUser(userId, '✅ 收件人：' + resolvedEmail + '\n✅ 主题：' + quickSend.subject + '\n\n请输入邮件正文：\n（如需AI润色，请在正文前加「润色：」）');
    return;
  }

  // 信息完整，直接确认发送
  let body = quickSend.body;
  if (body.startsWith('润色：') || body.startsWith('润色:')) {
    const rawBody = body.substring(3).trim();
    if (rawBody) {
      try {
        body = await aiPolish(userId, rawBody);
      } catch (err) {
        body = rawBody;
      }
    }
  }

  sessionStore.set(userId, {
    state: 'send_confirm',
    data: { recipient: resolvedEmail, subject: quickSend.subject, body: body },
    expireAt: Date.now() + SESSION_TTL_MS
  });

  let preview = '📧 发信预览\n\n';
  preview += '收件人：' + resolvedEmail + '\n';
  preview += '主题：' + quickSend.subject + '\n';
  preview += '正文：\n' + body + '\n\n';
  preview += '回复「确认」发送，回复「取消」放弃。';

  await replyToUser(userId, preview);
}

// ====== 多轮对话发信 ======

/**
 * /send - 开始发信流程
 */
async function handleSendStart(userId, wechatUserId, args) {
  sessionStore.set(userId, {
    state: 'send_recipient',
    data: {},
    expireAt: Date.now() + SESSION_TTL_MS
  });

  await replyToUser(userId, '✉️ 开始发信流程\n\n请输入收件人邮箱或联系人名称：\n（回复「取消」可随时退出）');
}

/**
 * 处理多轮对话输入
 */
async function handleSessionInput(userId, wechatUserId, session, content) {
  if (content === '取消' || content === '退出') {
    sessionStore.delete(userId);
    await replyToUser(userId, '已退出当前操作。');
    return;
  }

  switch (session.state) {
    case 'send_recipient':
      await handleSendRecipient(userId, wechatUserId, session, content);
      break;
    case 'send_subject':
      await handleSendSubject(userId, wechatUserId, session, content);
      break;
    case 'send_body':
      await handleSendBody(userId, wechatUserId, session, content);
      break;
    case 'send_confirm':
      await handleSendConfirm(userId, wechatUserId, session, content);
      break;
    case 'reply_confirm':
      await handleReplyConfirm(userId, wechatUserId, session, content);
      break;
    default:
      sessionStore.delete(userId);
      await replyToUser(userId, '会话状态异常，已退出。');
  }
}

/**
 * 发信 - 输入收件人（支持联系人名称）
 */
async function handleSendRecipient(userId, wechatUserId, session, content) {
  const input = content.trim();

  // 尝试匹配联系人
  const resolvedEmail = await resolveRecipient(userId, input);

  if (!resolvedEmail) {
    // 不是邮箱格式，也匹配不到联系人
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input)) {
      await replyToUser(userId, '未找到「' + input + '」的邮箱，请输入正确的邮箱地址或联系人名称：');
      return;
    }
    session.data.recipient = input;
  } else {
    session.data.recipient = resolvedEmail;
  }

  session.state = 'send_subject';
  session.expireAt = Date.now() + SESSION_TTL_MS;

  await replyToUser(userId, '✅ 收件人：' + session.data.recipient + '\n\n请输入邮件主题：');
}

/**
 * 发信 - 输入主题
 */
async function handleSendSubject(userId, wechatUserId, session, content) {
  const subject = content.trim();
  if (!subject) {
    await replyToUser(userId, '主题不能为空，请输入邮件主题：');
    return;
  }

  session.data.subject = subject;
  session.state = 'send_body';
  session.expireAt = Date.now() + SESSION_TTL_MS;

  await replyToUser(userId, '✅ 主题：' + subject + '\n\n请输入邮件正文：\n（如需AI润色，请在正文前加「润色：」）');
}

/**
 * 发信 - 输入正文
 */
async function handleSendBody(userId, wechatUserId, session, content) {
  let body = content.trim();
  if (!body) {
    await replyToUser(userId, '正文不能为空，请输入邮件正文：');
    return;
  }

  // AI润色
  if (body.startsWith('润色：') || body.startsWith('润色:')) {
    const rawBody = body.substring(3).trim();
    if (rawBody) {
      try {
        body = await aiPolish(userId, rawBody);
      } catch (err) {
        console.error('AI润色失败:', err.message);
        body = rawBody;
      }
    }
  }

  session.data.body = body;
  session.state = 'send_confirm';
  session.expireAt = Date.now() + SESSION_TTL_MS;

  let preview = '📧 发信预览\n\n';
  preview += '收件人：' + session.data.recipient + '\n';
  preview += '主题：' + session.data.subject + '\n';
  preview += '正文：\n' + body + '\n\n';
  preview += '回复「确认」发送，回复「取消」放弃，回复「修改」重新编辑。';

  await replyToUser(userId, preview);
}

/**
 * 发信 - 确认发送
 */
async function handleSendConfirm(userId, wechatUserId, session, content) {
  const answer = content.trim();

  if (answer === '确认' || answer === '确定' || answer === '发送') {
    try {
      const result = await sendEmailFromBot(userId, session.data);
      sessionStore.delete(userId);
      if (result.success) {
        await replyToUser(userId, '✅ 邮件已发送至 ' + session.data.recipient);
      } else {
        await replyToUser(userId, '❌ 发送失败：' + result.error);
      }
    } catch (err) {
      sessionStore.delete(userId);
      await replyToUser(userId, '❌ 发送失败：' + err.message);
    }
  } else if (answer === '取消' || answer === '放弃') {
    sessionStore.delete(userId);
    await replyToUser(userId, '已取消发信。');
  } else if (answer === '修改') {
    session.state = 'send_recipient';
    session.data = {};
    session.expireAt = Date.now() + SESSION_TTL_MS;
    await replyToUser(userId, '请重新输入收件人邮箱或联系人名称：');
  } else {
    await replyToUser(userId, '请回复「确认」发送，或「取消」放弃，或「修改」重新编辑。');
  }
}

/**
 * 回复确认 - AI智能回复的确认流程
 */
async function handleReplyConfirm(userId, wechatUserId, session, content) {
  const answer = content.trim();

  if (answer === '确认' || answer === '确定' || answer === '发送') {
    try {
      const result = await sendEmailFromBot(userId, {
        recipient: session.data.recipient,
        subject: session.data.subject,
        body: session.data.replyText
      });
      sessionStore.delete(userId);
      if (result.success) {
        await replyToUser(userId, '✅ 回复已发送至 ' + session.data.recipient);
      } else {
        await replyToUser(userId, '❌ 发送失败：' + result.error);
      }
    } catch (err) {
      sessionStore.delete(userId);
      await replyToUser(userId, '❌ 发送失败：' + err.message);
    }
  } else if (answer === '取消' || answer === '放弃') {
    sessionStore.delete(userId);
    await replyToUser(userId, '已取消回复。');
  } else if (answer.startsWith('修改 ') || answer.startsWith('修改:')) {
    // 修改回复内容
    const newReply = answer.substring(3).trim();
    if (newReply) {
      session.data.replyText = newReply;
      session.expireAt = Date.now() + SESSION_TTL_MS;

      let preview = '🤖 修改后的回复\n\n';
      preview += '收件人：' + session.data.recipient + '\n';
      preview += '主题：' + session.data.subject + '\n';
      preview += '\n--- 回复内容 ---\n' + newReply;
      preview += '\n\n回复「确认」发送，回复「取消」放弃。';

      await replyToUser(userId, preview);
    } else {
      await replyToUser(userId, '请输入修改后的回复内容，格式：修改 新内容');
    }
  } else {
    await replyToUser(userId, '请回复「确认」发送回复，回复「取消」放弃，或回复「修改 新内容」修改回复。');
  }
}

/**
 * 通过SMTP发送邮件
 */
async function sendEmailFromBot(userId, data) {
  const { recipient, subject, body } = data;

  const [configs] = await pool.query(
    'SELECT * FROM smtp_configs WHERE user_id = ? ORDER BY is_default DESC, created_at DESC LIMIT 1',
    [userId]
  );

  if (configs.length === 0) {
    return { success: false, error: '未配置SMTP发信账号' };
  }

  const smtpConfig = configs[0];

  let transporter;
  try {
    transporter = await createSmtpTransport(smtpConfig);
  } catch (transportErr) {
    return { success: false, error: 'SMTP 连接不可用: ' + transportErr.message };
  }

  const htmlBody = body.replace(/\n/g, '<br>');

  await transporter.sendMail({
    from: buildFromAddress(smtpConfig),
    to: recipient,
    subject: subject,
    html: htmlBody
  });

  return { success: true };
}

// ====== 转发邮件 ======

/**
 * /forward - 转发邮件
 */
async function handleForward(userId, wechatUserId, args, confirmed) {
  const parts = args.trim().split(/\s+/);
  if (parts.length < 2) {
    await replyToUser(userId, '格式：转发 邮件ID 收件人邮箱\n例如：转发 123 someone@example.com');
    return;
  }

  const emailId = parseInt(parts[0]);
  const forwardToInput = parts.slice(1).join(' ');

  if (!emailId) {
    await replyToUser(userId, '邮件ID无效');
    return;
  }

  // 支持联系人名称
  const forwardTo = await resolveRecipient(userId, forwardToInput);
  if (!forwardTo) {
    await replyToUser(userId, '未找到「' + forwardToInput + '」的邮箱地址，请输入正确的邮箱。');
    return;
  }

  if (!confirmed) {
    confirmStore.set(userId, {
      action: '/forward',
      args: args,
      expireAt: Date.now() + CONFIRM_TTL_MS
    });
    await replyToUser(userId, '⚠️ 确认转发邮件（ID：' + emailId + '）至 ' + forwardTo + '？\n回复「确认」执行，或「取消」放弃。');
    return;
  }

  try {
    const result = await forwardInboxEmail(userId, emailId, forwardTo);
    if (result.success) {
      await replyToUser(userId, '✅ 邮件已转发至 ' + forwardTo);
    } else {
      await replyToUser(userId, '❌ 转发失败：' + (result.error || '未知错误'));
    }
  } catch (err) {
    await replyToUser(userId, '❌ 转发失败：' + err.message);
  }
}

// ====== 邮件摘要 ======

/**
 * /summary - 今日邮件摘要
 */
async function handleSummary(userId, wechatUserId, args) {
  const today = new Date();
  const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate());

  const [emails] = await pool.query(
    'SELECT id, subject, from_name, from_email, received_at, is_read FROM inbox_emails WHERE user_id = ? AND received_at >= ? ORDER BY received_at DESC',
    [userId, todayStart]
  );

  if (emails.length === 0) {
    await replyToUser(userId, '📭 今日暂无新邮件。');
    return;
  }

  const unreadCount = emails.filter(function (e) { return !e.is_read; }).length;

  let content = '📋 今日邮件摘要（' + emails.length + '封，' + unreadCount + '封未读）\n\n';

  emails.forEach(function (e, idx) {
    const readMark = e.is_read ? '' : '🔴';
    const from = e.from_name || e.from_email || '未知';
    const time = formatShortTime(new Date(e.received_at));
    content += (idx + 1) + '. ' + readMark + (e.subject || '(无主题)') + '\n';
    content += '   来自：' + from + ' | ' + time + '\n\n';
  });

  content += '回复「邮件 ID」查看详情';

  await replyToUser(userId, content);
}

// ====== Agent 智能助理 ======

/**
 * Agent 消息处理入口
 * 收集上下文 → 调用 Agent 引擎 → 回复用户
 */
async function handleAgentMessage(userId, wechatUserId, content) {
  try {
    // 收集上下文信息
    const [recentEmails] = await pool.query(
      'SELECT id, subject, from_name, from_email, received_at, is_read FROM inbox_emails WHERE user_id = ? ORDER BY received_at DESC LIMIT 5',
      [userId]
    );

    const [unreadResult] = await pool.query(
      'SELECT COUNT(*) as count FROM inbox_emails WHERE user_id = ? AND is_read = 0',
      [userId]
    );

    // 获取当前上下文（用户正在查看的邮件）
    const ctx = contextStore.get(userId);
    let currentEmailId = null;
    if (ctx && Date.now() < ctx.expireAt) {
      currentEmailId = ctx.emailId;
    }

    // 获取对话历史
    const conversationHistory = getConversationHistory(userId);

    // 构建上下文
    const agentContext = {
      recentEmails: recentEmails,
      unreadCount: unreadResult[0].count,
      currentEmailId: currentEmailId,
      conversationHistory: conversationHistory.map(function (msg) {
        return { role: msg.role, content: msg.content };
      }),
      replyFn: async function (text) {
        await replyToUser(userId, text);
      }
    };

    // 调用 Agent 引擎
    const result = await runAgentLoop(userId, content, agentContext);

    if (result && result.type === 'ask_user' && result.askUser) {
      // Agent 向用户提问：保存待回答状态，用户下一条消息将作为答案直接回传给 Agent
      askUserStore.set(userId, {
        question: result.askUser.question,
        options: result.askUser.options || [],
        multiSelect: !!result.askUser.multiSelect,
        expireAt: Date.now() + ASK_USER_TTL_MS
      });
      addConversationMessage(userId, 'user', content);
      addConversationMessage(userId, 'assistant', result.content);
      await replyToUser(userId, result.content);
      return;
    }

    if (result && result.type === 'text' && result.content) {
      // 添加到对话记忆
      addConversationMessage(userId, 'user', content);
      addConversationMessage(userId, 'assistant', result.content);

      // 发送回复
      await replyToUser(userId, result.content);
    }
  } catch (err) {
    console.error('Agent处理失败:', err.message);
    // 回退到旧的AI处理
    await handleAiCommand(userId, wechatUserId, content);
  }
}

// ====== AI 自然语言理解（旧版回退） ======

async function handleAiCommand(userId, wechatUserId, content) {
  try {
    const aiConfig = await getAiConfig(userId);
    if (!aiConfig) {
      await replyToUser(userId, '未识别的指令。回复「帮助」查看可用指令，或配置AI后使用自然语言。');
      return;
    }

    const [recentEmails] = await pool.query(
      'SELECT id, subject, from_name, from_email, received_at, is_read FROM inbox_emails WHERE user_id = ? ORDER BY received_at DESC LIMIT 5',
      [userId]
    );

    const [unreadResult] = await pool.query(
      'SELECT COUNT(*) as count FROM inbox_emails WHERE user_id = ? AND is_read = 0',
      [userId]
    );

    let emailContext = '';
    if (recentEmails.length > 0) {
      emailContext = '\n\n[用户最近邮件列表]\n';
      recentEmails.forEach(function (e, idx) {
        emailContext += (idx + 1) + '. ID:' + e.id + ' | ' + (e.is_read ? '已读' : '未读') + ' | ' + (e.subject || '(无主题)') + ' | 来自：' + (e.from_name || e.from_email) + '\n';
      });
      emailContext += '[未读邮件数：' + unreadResult[0].count + ']';
    }

    // 获取当前上下文（用户正在查看的邮件）
    const ctx = contextStore.get(userId);
    let currentEmailContext = '';
    if (ctx && Date.now() < ctx.expireAt) {
      currentEmailContext = '\n[用户当前正在查看邮件ID：' + ctx.emailId + ']';
    }

    const systemPrompt = `你是「个人邮局」的智能邮件管家，用户通过企业微信与你交互。

你的核心能力：
1. 理解自然语言，执行邮件操作指令
2. 与用户进行对话，回答关于邮件的问题
3. 根据邮件内容主动建议操作
4. 记住对话上下文，提供连贯的服务

可用指令列表：
- /latest - 查看最新邮件
- /email ID - 查看指定邮件详情
- /search 关键词 - 搜索邮件
- /read ID - 标记邮件已读
- /delete ID - 删除邮件
- /send - 开始发信流程
- /forward ID 邮箱 - 转发邮件
- /summary - 今日邮件摘要
- /unread - 查看未读数量
- /status - 系统状态
- /help - 查看帮助
- /reply ID - AI智能回复邮件
- /original ID - 查看邮件原文
- /analyze ID - AI深度分析邮件

返回格式：
1. 操作意图：返回 {"action": "指令", "args": "参数"}
   例如：{"action": "/latest", "args": ""}
   例如：{"action": "/email", "args": "123"}
   例如：{"action": "/search", "args": "项目报告"}
   例如：{"action": "/send", "args": ""}
   例如：{"action": "/reply", "args": "123"}
   例如：{"action": "/analyze", "args": "123"}

2. 聊天/提问：直接返回自然语言回复文本（不要JSON）

注意：
- 如果用户说"帮我看看今天的邮件"，对应 /latest
- 如果用户说"邮件123"，对应 /email 123
- 如果用户提到某个发件人或主题但没给ID，用 /search 搜索
- 如果用户想发邮件但没给完整信息，用 /send 开始流程
- 如果用户说"帮我回复这封邮件"，对应 /reply ID（使用当前上下文中的邮件ID）
- 如果用户说"分析一下这封邮件"，对应 /analyze ID（使用当前上下文中的邮件ID）
- 如果用户说"看原文"，对应 /original ID（使用当前上下文中的邮件ID）
- 保持回复简洁，适合企业微信阅读
- 你可以主动建议用户使用AI功能，如智能回复、邮件分析等`;

    // 构建消息列表（含对话记忆）
    const conversationHistory = getConversationHistory(userId);
    const messages = [
      { role: 'system', content: systemPrompt + emailContext + currentEmailContext }
    ];

    // 添加对话历史
    for (const msg of conversationHistory) {
      messages.push({ role: msg.role, content: msg.content });
    }

    // 添加当前用户消息
    messages.push({ role: 'user', content: content });

    const response = await fetch(aiConfig.baseUrl + '/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + aiConfig.apiKey
      },
      body: JSON.stringify({
        model: aiConfig.model,
        messages: messages,
        temperature: 0.3,
        max_tokens: 500,
        stream: false
      })
    });

    if (!response.ok) {
      await replyToUser(userId, 'AI服务暂时不可用，请使用指令操作。回复「帮助」查看指令列表。');
      return;
    }

    const data = await response.json();
    const aiReply = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
    const trimmedReply = aiReply.trim();

    // 添加到对话记忆
    addConversationMessage(userId, 'user', content);
    addConversationMessage(userId, 'assistant', trimmedReply);

    // 尝试解析为JSON指令
    try {
      const jsonMatch = trimmedReply.match(/\{[\s\S]*?"action"[\s\S]*?\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        if (parsed.action && COMMANDS[parsed.action]) {
          const cmdDef = COMMANDS[parsed.action];
          const handler = module.exports[cmdDef.handler];
          if (handler) {
            await executeCommand(userId, wechatUserId, parsed.action, parsed.args || '', cmdDef);
            return;
          }
        }
      }
    } catch (e) {
      // 不是JSON，作为自然语言回复
    }

    await replyToUser(userId, trimmedReply);
  } catch (err) {
    console.error('AI处理指令失败:', err.message);
    await replyToUser(userId, '处理失败，请使用指令操作。回复「帮助」查看指令列表。');
  }
}

/**
 * AI润色邮件正文
 */
async function aiPolish(userId, rawText) {
  const aiConfig = await getAiConfig(userId);
  if (!aiConfig) {
    throw new Error('未配置AI');
  }

  const response = await fetch(aiConfig.baseUrl + '/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + aiConfig.apiKey
    },
    body: JSON.stringify({
      model: aiConfig.model,
      messages: [
        { role: 'system', content: '你是一个邮件润色助手。请将用户提供的邮件正文润色为更专业、更流畅的商务邮件，保持原意不变。只返回润色后的正文，不要添加额外说明。' },
        { role: 'user', content: rawText }
      ],
      temperature: 0.5,
      max_tokens: 2000,
      stream: false
    })
  });

  if (!response.ok) {
    throw new Error('AI服务调用失败');
  }

  const data = await response.json();
  return (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || rawText;
}

// ====== AI分级推送 ======

/**
 * AI分析新邮件重要性并分级推送
 * @param {number} userId - 用户ID
 * @param {object} emailData - 邮件数据（inbox_emails 行）
 * @returns {Promise<{success: boolean, error?: string}>}
 */
async function analyzeAndPushNewEmail(userId, emailData) {
  const aiConfig = await getAiConfig(userId);

  // 获取推送配置
  const settings = await getWecomPushSettings(userId);
  if (!settings.wecom_push_enabled) {
    return { success: false, error: '未开启企业微信推送' };
  }
  if (!settings.wecom_corp_id || !settings.wecom_agent_id || !settings.has_secret) {
    return { success: false, error: '企业微信配置不完整' };
  }

  const corpSecret = await getDecryptedCorpSecret(userId);
  if (!corpSecret) {
    return { success: false, error: '解密 corp_secret 失败' };
  }

  let pushContent = '';

  if (aiConfig) {
    // AI分析邮件重要性
    let body = emailData.body_text;
    if (!body && emailData.body_html) {
      body = htmlToText(emailData.body_html);
    }
    if (!body) body = '(无正文)';

    const analyzePrompt = `请分析以下邮件的重要性，并生成一句话摘要。

邮件主题：${emailData.subject || '(无主题)'}
发件人：${emailData.from_name || emailData.from_email || '未知'}
正文（前500字）：${(body || '').substring(0, 500)}

请严格按以下JSON格式返回（不要添加其他内容）：
{"importance": "high/medium/low", "summary": "一句话摘要"}

重要性判断标准：
- high：紧急事务、需立即处理、来自重要联系人、涉及截止日期
- medium：需要关注但不紧急、工作相关
- low：通知类、订阅邮件、广告、自动回复`;

    const aiResult = await callAiApi(userId, [
      { role: 'system', content: '你是一个邮件重要性分析助手。请严格按照JSON格式返回分析结果。' },
      { role: 'user', content: analyzePrompt }
    ], { temperature: 0.1, maxTokens: 200 });

    if (aiResult) {
      try {
        const jsonMatch = aiResult.match(/\{[\s\S]*?\}/);
        if (jsonMatch) {
          const analysis = JSON.parse(jsonMatch[0]);
          const importance = analysis.importance || 'medium';
          const summary = analysis.summary || '';

          const subject = emailData.subject || '(无主题)';
          const fromStr = emailData.from_name
            ? emailData.from_name + ' <' + (emailData.from_email || '') + '>'
            : (emailData.from_email || '未知');
          const dateStr = emailData.received_at ? formatDateTime(new Date(emailData.received_at)) : '';

          if (importance === 'high') {
            // 高重要性：推送AI摘要
            pushContent = '🔴【重要新邮件】\n\n';
            pushContent += '主题：' + subject + '\n';
            pushContent += '发件人：' + fromStr + '\n';
            if (dateStr) pushContent += '时间：' + dateStr + '\n';
            if (summary) pushContent += '\n🤖 AI摘要：' + summary + '\n';
            pushContent += '\n⚡ 重要程度：高\n';
            pushContent += '请及时处理！回复「邮件 ' + emailData.id + '」查看详情';
            // 添加网页查看链接
            const viewUrlHigh = generateEmailViewUrl(emailData.id, userId);
            if (viewUrlHigh) {
              pushContent += '\n\n🔗 在网页中查看：' + viewUrlHigh;
            }
          } else {
            // 中/低重要性：仅推送主题/发件人
            const importanceLabel = importance === 'medium' ? '中' : '低';
            pushContent = '📬【新邮件】\n\n';
            pushContent += '主题：' + subject + '\n';
            pushContent += '发件人：' + fromStr + '\n';
            if (dateStr) pushContent += '时间：' + dateStr + '\n';
            pushContent += '\n重要程度：' + importanceLabel + '\n';
            pushContent += '回复「邮件 ' + emailData.id + '」查看详情';
            // 添加网页查看链接
            const viewUrlMed = generateEmailViewUrl(emailData.id, userId);
            if (viewUrlMed) {
              pushContent += '\n\n🔗 在网页中查看：' + viewUrlMed;
            }
          }
        }
      } catch (e) {
        console.error('解析AI重要性分析结果失败:', e.message);
        // 解析失败，使用默认格式
      }
    }
  }

  // AI未配置或分析失败，使用默认推送格式
  if (!pushContent) {
    const subject = emailData.subject || '(无主题)';
    const fromStr = emailData.from_name
      ? emailData.from_name + ' <' + (emailData.from_email || '') + '>'
      : (emailData.from_email || '未知');
    const dateStr = emailData.received_at ? formatDateTime(new Date(emailData.received_at)) : '';

    let body = emailData.body_text;
    if (!body && emailData.body_html) {
      body = htmlToText(emailData.body_html);
    }
    if (!body) body = '(无正文)';
    if (body.length > 800) {
      body = body.substring(0, 800) + '\n\n...(正文过长已截断)';
    }

    pushContent = '【收到新邮件】\n\n';
    pushContent += '主题：' + subject + '\n';
    pushContent += '发件人：' + fromStr + '\n';
    if (dateStr) pushContent += '时间：' + dateStr + '\n';
    pushContent += '\n--- 正文 ---\n' + body;
    // 添加网页查看链接
    const viewUrlDefault = generateEmailViewUrl(emailData.id, userId);
    if (viewUrlDefault) {
      pushContent += '\n\n🔗 在网页中查看：' + viewUrlDefault;
    }
  }

  const result = await sendWecomMessage({
    corpId: settings.wecom_corp_id,
    corpSecret: corpSecret,
    agentId: settings.wecom_agent_id,
    toUser: settings.wecom_to_user,
    content: pushContent
  });

  if (result.success) {
    // 标记邮件为已推送
    try {
      await pool.query(
        'UPDATE inbox_emails SET wecom_push_status = 1 WHERE id = ? AND user_id = ?',
        [emailData.id, userId]
      );
    } catch (e) { /* 忽略 */ }
  }

  return result;
}

// ====== 工具函数 ======

function formatDateTime(date) {
  const pad = function (n) { return n < 10 ? '0' + n : '' + n; };
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
    ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
}

function formatShortTime(date) {
  const pad = function (n) { return n < 10 ? '0' + n : '' + n; };
  const now = new Date();
  const isToday = date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (isToday) {
    return pad(date.getHours()) + ':' + pad(date.getMinutes());
  }
  return pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
}

function htmlToText(html) {
  if (!html) return '';
  return String(html)
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// 定期清理过期状态
setInterval(function () {
  const now = Date.now();
  for (const [key, session] of sessionStore) {
    if (now >= session.expireAt) sessionStore.delete(key);
  }
  for (const [key, confirm] of confirmStore) {
    if (now >= confirm.expireAt) confirmStore.delete(key);
  }
  for (const [key, ctx] of contextStore) {
    if (now >= ctx.expireAt) contextStore.delete(key);
  }
  for (const [key, sp] of searchPageStore) {
    if (now >= sp.expireAt) searchPageStore.delete(key);
  }
  // 清理过期的对话记忆
  for (const [key, history] of conversationStore) {
    const validMessages = history.filter(function (msg) {
      return now - msg.timestamp < CONVERSATION_TTL_MS;
    });
    if (validMessages.length === 0) {
      conversationStore.delete(key);
    } else if (validMessages.length !== history.length) {
      conversationStore.set(key, validMessages);
    }
  }
}, 60 * 1000);

module.exports = {
  handleWecomMessage,
  handleLatest,
  handleEmailDetail,
  handleSearch,
  handleMarkRead,
  handleDelete,
  handleSendStart,
  handleForward,
  handleSummary,
  handleUnreadCount,
  handleStatus,
  handleHelp,
  handleAiCommand,
  handleAgentMessage,
  handleSmartReply,
  handleViewOriginal,
  handleAnalyze,
  analyzeAndPushNewEmail,
  replyToUser,
  getFullMessage,
  parseCommand,
  COMMANDS,
  ALIAS_MAP
};
