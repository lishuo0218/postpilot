const { setTimeout: delay } = require('node:timers/promises');
const { convert: htmlToText } = require('html-to-text');
const { getAppConfig } = require('../config/appConfig');
const { pool } = require('../config/database');
const { decrypt } = require('../utils/encryption');
const { isUserAllowed } = require('./userAccess');
const { getFeishuEmailSummary } = require('./feishuEmailSummary');

const TENANT_TOKEN_URL = 'https://accounts.feishu.cn/oauth/v3/token';
const MESSAGE_URL = 'https://open.feishu.cn/open-apis/im/v1/messages';
const CARDKIT_URL = 'https://open.feishu.cn/open-apis/cardkit/v1/cards';
const INVALID_TOKEN = 99991663;
const MISSING_SCOPE = 99991672;
const INVALID_CARD = 230099;
const SEND_INTERVAL_MS = 250;
const STREAM_INTERVAL_MS = 250;
const SUMMARY_ELEMENT_ID = 'summary_md';
const MAX_ATTACHMENTS_DISPLAY = 10;
const SUMMARY_PREVIEW_LIMIT = 100;
const SENDER_PREVIEW_LIMIT = 24;
const UNSAFE_PREVIEW_CHARS_RE = /[\x00-\x08\x0e-\x1f\x7f-\x84\x86-\x9f\u061c\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;
const graphemeSegmenter = typeof Intl?.Segmenter === 'function'
  ? new Intl.Segmenter('zh-CN', { granularity: 'grapheme' })
  : null;
const sendQueues = new Map();
const tokenCache = new Map();
const receivedAtFormatter = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});

function getFeishuReceiveIdType(receiveId) {
  if (/^ou_[a-zA-Z0-9_-]{1,125}$/.test(receiveId)) return 'open_id';
  if (/^oc_[a-zA-Z0-9_-]{1,125}$/.test(receiveId)) return 'chat_id';
  return null;
}

async function getFeishuPushConfig(userId) {
  const [rows] = await pool.query(
    `SELECT feishu_push_enabled, feishu_app_id, feishu_app_secret_encrypted, feishu_receive_id, feishu_summary_enabled
     FROM inbox_settings WHERE user_id = ?`,
    [userId]
  );
  return rows[0];
}

function getAppSecret(encrypted) {
  try {
    return decrypt(encrypted, 'gcm');
  } catch {
    throw new Error('无法读取飞书 App Secret，请重新保存');
  }
}

function parseAttachments(raw) {
  if (!raw) return [];
  let list = raw;
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  return list
    .filter(item => item && typeof item === 'object')
    .map(item => ({
      filename: typeof item.filename === 'string' && item.filename.trim() ? item.filename.trim() : '未命名附件',
      contentType: typeof item.contentType === 'string' ? item.contentType : '',
      size: Number.isFinite(Number(item.size)) && Number(item.size) >= 0 ? Number(item.size) : null
    }));
}

function formatFileSize(bytes) {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

function escapeLarkMd(text) {
  return String(text || '').replace(/([\\*_~`<>\[\]()])/g, '\\$1');
}

function sanitizeSingleLine(text) {
  if (typeof text !== 'string') return '';
  return text.replace(UNSAFE_PREVIEW_CHARS_RE, '').replace(/\s+/g, ' ').trim();
}

function splitGraphemes(text) {
  if (graphemeSegmenter) {
    return Array.from(graphemeSegmenter.segment(text), part => part.segment);
  }
  return Array.from(text);
}

function truncatePreview(text, maxLength = SUMMARY_PREVIEW_LIMIT) {
  const clean = sanitizeSingleLine(text);
  if (!clean || maxLength <= 0) return '';
  const graphemes = splitGraphemes(clean);
  if (graphemes.length <= maxLength) return clean;
  if (maxLength === 1) return '…';
  return graphemes.slice(0, maxLength - 1).join('').trimEnd() + '…';
}

function filterSummaryItems(items) {
  if (!Array.isArray(items)) return [];
  return items.filter(item => item && typeof item.text === 'string' && item.text.trim());
}

function getSummaryStatusTags(summary) {
  if (!summary) return [];
  const tags = [];
  if (summary.reply) tags.push({ label: '待回复', color: 'red' });
  if (summary.deadlines.length > 0) tags.push({ label: '有截止', color: 'orange' });
  if (summary.actions.length > 0) tags.push({ label: '有待办', color: 'blue' });
  return tags;
}

function buildCardSummary(fromLabel, subject, summary) {
  const topStatus = getSummaryStatusTags(summary)[0];
  const prefix = topStatus ? `[${topStatus.label}] ` : '';
  const shortFrom = truncatePreview(fromLabel, SENDER_PREVIEW_LIMIT);

  if (!summary?.overview) {
    return truncatePreview(`${prefix}${shortFrom}：${subject}`);
  }
  const hasSubject = subject && subject !== '（无主题）';
  const tail = hasSubject ? ` — ${subject}` : '';
  return truncatePreview(`${prefix}${shortFrom}：${summary.overview}${tail}`);
}

function normalizeSummary(summary) {
  if (!summary) return null;
  if (typeof summary === 'string') {
    const overview = summary.trim();
    return overview ? { overview, keyPoints: [], actions: [], deadlines: [], reply: null } : null;
  }
  if (typeof summary === 'object' && typeof summary.overview === 'string' && summary.overview.trim()) {
    return {
      overview: summary.overview.trim(),
      keyPoints: filterSummaryItems(summary.keyPoints),
      actions: filterSummaryItems(summary.actions),
      deadlines: filterSummaryItems(summary.deadlines),
      reply: summary.reply && typeof summary.reply.text === 'string' && summary.reply.text.trim()
        ? summary.reply
        : null
    };
  }
  return null;
}

const OTP_KEYWORD_RE = /(?:验证码|校验码|动态码|登录码|安全码|一次性密码|one[- ]time\s+(?:password|passcode|code)|verification\s+code|security\s+code|login\s+code|\bOTP\b)/i;
const OTP_AFTER_KEYWORD_RE = /(?:验证码|校验码|动态码|登录码|安全码|一次性密码|one[- ]time\s+(?:password|passcode|code)|verification\s+code|security\s+code|login\s+code|\bOTP\b)[^\d]{0,30}?(\d{4,8})(?!\d|[-/年])/i;
const OTP_BEFORE_KEYWORD_RE = /(?<!\d)(\d{4,8})(?!\d|[-/年])[^\d]{0,18}?(?:为您的|是你的|是您的|为|is\s+your\s+|is\s+the\s+)(?:验证码|校验码|动态码|登录码|安全码|verification\s+code|security\s+code|one[- ]time\s+(?:password|passcode|code)|\bOTP\b)/i;
const OTP_STANDALONE_RE = /(?<!\d)(\d{4,8})(?!\d|[-/年])/g;
const OTP_EXPIRES_ZH_RE = /(\d+\s*(?:秒|分钟|小时|天))\s*(?:内有效|后失效|有效)/;
const OTP_EXPIRES_ZH_ALT_RE = /有效期(?:为|是)?\s*[:：]?\s*(\d+\s*(?:秒|分钟|小时|天))/;
const OTP_EXPIRES_EN_RE = /(?:valid|expires?)\s+(?:for|in)\s+(\d+)\s*(seconds?|minutes?|hours?|days?)/i;

function normalizeExpiryUnit(unit) {
  const lower = String(unit || '').toLowerCase();
  if (lower.startsWith('sec')) return '秒';
  if (lower.startsWith('min')) return '分钟';
  if (lower.startsWith('hour')) return '小时';
  if (lower.startsWith('day')) return '天';
  return lower;
}

function extractOtpExpiresIn(text) {
  const zh = text.match(OTP_EXPIRES_ZH_RE) || text.match(OTP_EXPIRES_ZH_ALT_RE);
  if (zh) return `${zh[1].replace(/\s+/g, ' ')}内有效`;
  const en = text.match(OTP_EXPIRES_EN_RE);
  if (en) return `${en[1]} ${normalizeExpiryUnit(en[2])}内有效`;
  return null;
}

function extractVerificationCode(email) {
  const subject = String(email?.subject || '').trim();
  let body = String(email?.body_text || '').trim();
  if (!body && email?.body_html) {
    body = htmlToText(String(email.body_html).slice(0, 20000), {
      wordwrap: false,
      selectors: [
        { selector: 'a', options: { ignoreHref: true } },
        { selector: 'img', format: 'skip' }
      ]
    }).trim();
  }
  const combined = `${subject}\n${body}`.slice(0, 4000);
  if (!OTP_KEYWORD_RE.test(combined)) return null;

  const afterMatch = combined.match(OTP_AFTER_KEYWORD_RE);
  let code = afterMatch?.[1] || null;

  if (!code) {
    const beforeMatch = combined.match(OTP_BEFORE_KEYWORD_RE);
    code = beforeMatch?.[1] || null;
  }

  if (!code && OTP_KEYWORD_RE.test(subject)) {
    const matches = combined.matchAll(OTP_STANDALONE_RE);
    for (const m of matches) {
      const candidate = m[1];
      // 跳过明显像年份或长编号之外的噪音（4 位 19xx/20xx 若正文中有其他数字则优先跳过）。
      if (/^(?:19|20)\d{2}$/.test(candidate)) continue;
      code = candidate;
      break;
    }
  }

  if (!code) return null;
  return {
    code,
    expiresIn: extractOtpExpiresIn(combined)
  };
}

function buildHeaderTags({ summarizing, attachments, summary, otp }) {
  const tags = [];
  if (otp) {
    tags.push({ tag: 'text_tag', text: { tag: 'plain_text', content: '验证码' }, color: 'wathet' });
    if (attachments.length > 0) {
      tags.push({
        tag: 'text_tag',
        text: { tag: 'plain_text', content: `${attachments.length} 个附件` },
        color: 'neutral'
      });
    }
    return tags.slice(0, 3);
  }
  if (summarizing) {
    tags.push({ tag: 'text_tag', text: { tag: 'plain_text', content: '摘要中' }, color: 'wathet' });
  }
  if (attachments.length > 0) {
    tags.push({
      tag: 'text_tag',
      text: { tag: 'plain_text', content: `${attachments.length} 个附件` },
      color: 'neutral'
    });
  }
  for (const status of getSummaryStatusTags(summary)) {
    tags.push({ tag: 'text_tag', text: { tag: 'plain_text', content: status.label }, color: status.color });
  }
  return tags.slice(0, 3);
}

function formatSummaryMarkdown(overview, summarizing) {
  if (overview) return '📝 **摘要**：' + escapeLarkMd(overview);
  if (summarizing) return '📝 摘要生成中…';
  return '';
}

function buildAttentionHighlight(summary) {
  if (!summary) return null;
  const parts = [];
  if (summary.deadlines.length > 0) {
    const first = summary.deadlines[0];
    const when = first.when ? `${escapeLarkMd(first.when)} · ` : '';
    const extra = summary.deadlines.length > 1 ? ` 等 ${summary.deadlines.length} 项` : '';
    parts.push(`⏰ **截止**：${when}${escapeLarkMd(first.text)}${extra}`);
  }
  if (summary.reply?.text) {
    parts.push(`↩️ **待回复**：${escapeLarkMd(summary.reply.text)}`);
  }
  if (parts.length === 0) return null;
  return {
    tag: 'markdown',
    content: parts.join('\n')
  };
}

function buildAiDetailsPanel(summary) {
  if (!summary) return null;
  const lines = [];
  const counts = [];
  if (summary.actions.length > 0) {
    counts.push(`待办 ${summary.actions.length}`);
    lines.push('**待办事项**');
    for (const item of summary.actions) {
      lines.push(`• ${escapeLarkMd(item.text)}`);
    }
  }
  if (summary.deadlines.length > 1) {
    counts.push(`截止 ${summary.deadlines.length}`);
    lines.push('**全部截止时间**');
    for (const item of summary.deadlines) {
      const when = item.when ? `（${escapeLarkMd(item.when)}）` : '';
      lines.push(`• ${escapeLarkMd(item.text)}${when}`);
    }
  }
  if (summary.keyPoints.length > 0) {
    counts.push(`要点 ${summary.keyPoints.length}`);
    lines.push('**关键要点**');
    for (const item of summary.keyPoints) {
      lines.push(`• ${escapeLarkMd(item.text)}`);
    }
  }
  if (lines.length === 0) return null;

  return {
    tag: 'collapsible_panel',
    expanded: false,
    background_color: 'grey',
    header: {
      title: {
        tag: 'markdown',
        content: `**AI 详情**（${counts.join(' · ')}）`
      }
    },
    elements: [
      { tag: 'markdown', content: lines.join('\n') }
    ]
  };
}

function buildAttachmentsPanel(attachments) {
  if (attachments.length === 0) return null;
  const displayed = attachments.slice(0, MAX_ATTACHMENTS_DISPLAY);
  const lines = displayed.map(att => {
    const size = formatFileSize(att.size);
    return `• ${escapeLarkMd(att.filename)}${size ? ` (${size})` : ''}`;
  });
  if (attachments.length > MAX_ATTACHMENTS_DISPLAY) {
    lines.push(`• … 还有 ${attachments.length - MAX_ATTACHMENTS_DISPLAY} 个附件`);
  }

  return {
    tag: 'collapsible_panel',
    expanded: false,
    background_color: 'grey',
    header: {
      title: {
        tag: 'markdown',
        content: `**附件列表**（${attachments.length} 个）`
      }
    },
    elements: [
      { tag: 'markdown', content: lines.join('\n') }
    ]
  };
}

function buildFeishuCard(email, summaryInput, options = {}) {
  // 测试卡片打开收件箱，真实通知定位到对应邮件。
  const isTest = email.id == null;
  const appConfig = getAppConfig();
  let url;
  try {
    url = new URL(appConfig.publicBaseUrl);
  } catch {
    throw new Error('请配置有效的邮局外部访问地址 PUBLIC_BASE_URL');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('请配置有效的邮局外部访问地址 PUBLIC_BASE_URL');
  }
  const basePath = url.pathname.replace(/\/+$/, '');
  const targetPath = basePath + '/inbox' + (isTest ? '' : `?id=${encodeURIComponent(email.id)}`);
  if (appConfig.feishuSsoEnabled) {
    // 启用飞书免登时，按钮先走 SSO 入口（已登录会直接透传跳转）。
    url.pathname = basePath + '/api/auth/feishu/start';
    url.search = '';
    url.searchParams.set('next', targetPath);
  } else {
    url.pathname = basePath + '/inbox';
    url.search = '';
    if (!isTest) url.searchParams.set('id', email.id);
  }
  url.hash = '';

  const summarizing = Boolean(options.summarizing);
  const streaming = Boolean(options.streaming);
  const otp = options.otp || null;
  const summary = otp ? null : normalizeSummary(summaryInput);
  const attachments = parseAttachments(email.attachments);

  const subject = sanitizeSingleLine(email.subject) || '（无主题）';
  const cleanFromName = sanitizeSingleLine(email.from_name);
  const cleanFromEmail = sanitizeSingleLine(email.from_email);
  const fromLabel = cleanFromName || cleanFromEmail || '未知';
  const sender = cleanFromName && cleanFromEmail
    ? `${cleanFromName} <${cleanFromEmail}>`
    : fromLabel;
  const receivedAt = email.received_at ? new Date(email.received_at) : null;
  const time = receivedAt && Number.isFinite(receivedAt.getTime())
    ? receivedAtFormatter.format(receivedAt)
    : '未知';

  const needsAttention = !otp && Boolean(summary && (summary.reply || summary.deadlines.length > 0));
  const textTagList = buildHeaderTags({ summarizing: otp ? false : summarizing, attachments, summary, otp });

  const elements = [];
  if (otp) {
    const expiry = otp.expiresIn ? `（${escapeLarkMd(otp.expiresIn)}）` : '';
    elements.push({
      tag: 'markdown',
      content: `🔐 验证码：\`${otp.code}\`${expiry}`
    });
  } else {
    const summaryContent = formatSummaryMarkdown(summary?.overview, summarizing);
    if (summaryContent || streaming) {
      elements.push({
        tag: 'markdown',
        element_id: SUMMARY_ELEMENT_ID,
        content: summaryContent || '📝 摘要生成中…'
      });
    }

    const attentionHighlight = buildAttentionHighlight(summary);
    if (attentionHighlight) elements.push(attentionHighlight);

    const aiPanel = buildAiDetailsPanel(summary);
    if (aiPanel) elements.push(aiPanel);
  }

  const attachmentsPanel = buildAttachmentsPanel(attachments);
  if (attachmentsPanel) elements.push(attachmentsPanel);

  elements.push(
    { tag: 'hr', margin: '4px 0 4px 0' },
    {
      tag: 'column_set',
      flex_mode: 'none',
      horizontal_spacing: 'small',
      horizontal_align: 'left',
      columns: [
        {
          tag: 'column',
          width: 'weighted',
          weight: 1,
          vertical_align: 'center',
          elements: [
            {
              tag: 'div',
              text: { tag: 'plain_text', content: time, text_size: 'notation', text_color: 'grey-600' }
            }
          ]
        },
        {
          tag: 'column',
          width: 'auto',
          vertical_align: 'center',
          elements: [
            {
              tag: 'button',
              type: 'primary_filled',
              size: 'small',
              width: 'default',
              text: { tag: 'plain_text', content: '查看邮件' },
              behaviors: [{
                type: 'open_url',
                default_url: url.href,
                pc_url: '',
                ios_url: '',
                android_url: ''
              }]
            }
          ]
        }
      ]
    }
  );

  const headerPrefix = otp ? '🔐 ' : (needsAttention ? '⏰ ' : '✉️ ');
  const header = {
    template: otp ? 'wathet' : (needsAttention ? 'orange' : 'blue'),
    padding: '10px 12px 10px 12px',
    title: { tag: 'plain_text', content: headerPrefix + subject },
    subtitle: { tag: 'plain_text', content: sender }
  };
  if (textTagList.length > 0) header.text_tag_list = textTagList;

  const config = {
    width_mode: 'compact',
    update_multi: true,
    summary: { content: buildCardSummary(fromLabel, subject, summary) }
  };
  if (streaming) config.streaming_mode = true;

  return {
    schema: '2.0',
    config,
    header,
    body: {
      direction: 'vertical',
      padding: '10px 12px 10px 12px',
      vertical_spacing: '6px',
      elements
    }
  };
}

async function requestFeishu(url, payload, token, method = 'POST') {
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  if (token) headers.Authorization = 'Bearer ' + token;
  let response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000)
    });
  } catch {
    throw new Error('无法连接飞书开放平台，请检查服务端网络');
  }
  const result = await response.json().catch(() => null);
  if (Number.isInteger(result?.code) && (response.ok || result.code !== 0)) return result;
  throw new Error(`飞书开放平台返回异常响应（HTTP ${response.status}）`);
}

async function getTenantToken(userId, config) {
  const { feishu_app_id: appId, feishu_app_secret_encrypted: encrypted } = config;
  const cached = tokenCache.get(userId);
  if (cached?.appId === appId && cached.encrypted === encrypted && cached.expiresAt > Date.now()) {
    return cached.token;
  }

  const result = await requestFeishu(TENANT_TOKEN_URL, {
    grant_type: 'client_credentials',
    client_id: appId,
    client_secret: getAppSecret(encrypted)
  });
  if (result.code !== 0 || typeof result.access_token !== 'string' || !result.access_token) {
    throw new Error(`获取飞书应用凭证失败（错误码 ${result.code}），请检查 App ID、App Secret 和应用状态`);
  }
  const expiresAt = Date.now() + Math.max(0, (result.expires_in - 60) * 1000);
  tokenCache.set(userId, { appId, encrypted, expiresAt, token: result.access_token });
  return result.access_token;
}

async function requestFeishuAsApp(userId, config, url, payload, method) {
  const cached = tokenCache.get(userId);
  const token = await getTenantToken(userId, config);
  let result = await requestFeishu(url, payload, token, method);
  // 已缓存的凭证可能早于应用权限的发布。
  if (result.code === INVALID_TOKEN || (result.code === MISSING_SCOPE && cached?.token === token)) {
    if (tokenCache.get(userId)?.token === token) tokenCache.delete(userId);
    result = await requestFeishu(url, payload, await getTenantToken(userId, config), method);
  }
  if (result.code === MISSING_SCOPE) {
    const violations = result.error?.permission_violations;
    const scopes = Array.isArray(violations)
      ? [...new Set(violations
        .map(item => item?.subject)
        .filter(scope => typeof scope === 'string' && /^[a-z][a-z0-9_.-]*(?::[a-z0-9_.-]+){1,4}$/.test(scope) && scope.length <= 100))]
        .slice(0, 4)
      : [];
    const required = scopes.join('、') || 'im:message:send_as_bot';
    const err = new Error(`飞书应用缺少接口权限（错误码 ${MISSING_SCOPE}）。请在飞书开放平台的「权限管理」检查 ${required}，发布新版本后再测试。`);
    err.code = MISSING_SCOPE;
    throw err;
  }
  if (result.code === 230006) {
    throw new Error('飞书应用的机器人能力未启用（错误码 230006）。请在飞书开发者后台添加机器人能力，发布新版本后再测试。');
  }
  if (result.code === INVALID_CARD) {
    // 飞书的错误详情可能回显卡片内容，只记录数字子错误码。
    const subcode = typeof result.msg === 'string' && result.msg.match(/\bErrCode:\s*(\d{1,9})\b/i)?.[1];
    throw new Error(`飞书创建推送卡片失败（错误码 ${INVALID_CARD}${subcode ? '，子错误码 ' + subcode : ''}）`);
  }
  if (result.code !== 0) {
    throw new Error(`飞书推送失败（错误码 ${result.code}），请检查应用发消息权限和接收目标`);
  }
  return result;
}

function enqueueSend(receiveId, task) {
  // 发给同一接收目标的通知和测试共享发送间隔。
  const previous = sendQueues.get(receiveId) || Promise.resolve();
  const sending = previous.then(task);
  const cooldown = sending.catch(() => {}).then(() => delay(SEND_INTERVAL_MS));
  sendQueues.set(receiveId, cooldown);
  cooldown.then(() => {
    if (sendQueues.get(receiveId) === cooldown) sendQueues.delete(receiveId);
  });
  return sending;
}

async function postMessage(userId, config, content, receiveIdType) {
  const result = await requestFeishuAsApp(userId, config, MESSAGE_URL + '?receive_id_type=' + receiveIdType, {
    receive_id: config.feishu_receive_id,
    msg_type: 'interactive',
    content: JSON.stringify(content)
  }, 'POST');
  return result.data?.message_id;
}

function sendCard(userId, config, card) {
  const receiveIdType = getFeishuReceiveIdType(config?.feishu_receive_id);
  if (!config?.feishu_app_id || !config.feishu_app_secret_encrypted || !receiveIdType) {
    throw new Error('请先保存飞书 App ID、App Secret 和接收目标');
  }
  return enqueueSend(config.feishu_receive_id, () => postMessage(userId, config, card, receiveIdType));
}

async function createStreamingCard(userId, config, card) {
  const receiveIdType = getFeishuReceiveIdType(config?.feishu_receive_id);
  if (!config?.feishu_app_id || !config.feishu_app_secret_encrypted || !receiveIdType) {
    throw new Error('请先保存飞书 App ID、App Secret 和接收目标');
  }
  const created = await requestFeishuAsApp(userId, config, CARDKIT_URL, {
    type: 'card_json',
    data: JSON.stringify(card)
  }, 'POST');
  const cardId = created.data?.card_id;
  if (typeof cardId !== 'string' || !cardId) {
    throw new Error('飞书创建流式卡片实体未返回 card_id');
  }
  const messageId = await enqueueSend(
    config.feishu_receive_id,
    () => postMessage(userId, config, { type: 'card', data: { card_id: cardId } }, receiveIdType)
  );
  return { cardId, messageId };
}

async function isFeishuSummaryConfigStillValid(userId, config) {
  const current = await getFeishuPushConfig(userId);
  return Boolean(
    current?.feishu_push_enabled &&
    current.feishu_summary_enabled &&
    current.feishu_app_id === config.feishu_app_id &&
    current.feishu_app_secret_encrypted === config.feishu_app_secret_encrypted &&
    current.feishu_receive_id === config.feishu_receive_id &&
    await isUserAllowed(userId)
  );
}

async function fetchEmailBodyForSummary(userId, config, emailId) {
  const [[body]] = await pool.query(
    `SELECT e.body_text, e.body_html
     FROM inbox_emails e JOIN inbox_settings s ON s.user_id = e.user_id
     WHERE e.user_id = ? AND e.id = ? AND s.feishu_push_enabled = 1 AND s.feishu_summary_enabled = 1
       AND s.feishu_app_id = ? AND s.feishu_app_secret_encrypted = ? AND s.feishu_receive_id = ?`,
    [userId, emailId, config.feishu_app_id, config.feishu_app_secret_encrypted, config.feishu_receive_id]
  );
  if (!body || !await isUserAllowed(userId)) return null;
  return body;
}

async function addCardSummary(userId, config, email, messageId, cardId) {
  const body = await fetchEmailBodyForSummary(userId, config, email.id);
  if (!body) {
    if (cardId) {
      await requestFeishuAsApp(userId, config, CARDKIT_URL + '/' + encodeURIComponent(cardId), {
        sequence: 1,
        card: { type: 'card_json', data: JSON.stringify(buildFeishuCard(email, null, { summarizing: false, streaming: false })) }
      }, 'PUT');
    }
    return;
  }

  let sequence = 0;
  let lastPushAt = 0;
  let streamChain = Promise.resolve();

  const onOverview = cardId ? text => {
    const now = Date.now();
    if (now - lastPushAt < STREAM_INTERVAL_MS) return;
    lastPushAt = now;
    const seq = ++sequence;
    streamChain = streamChain.then(() =>
      requestFeishuAsApp(
        userId,
        config,
        `${CARDKIT_URL}/${encodeURIComponent(cardId)}/elements/${SUMMARY_ELEMENT_ID}/content`,
        {
          content: formatSummaryMarkdown(text, true),
          sequence: seq
        },
        'PUT'
      )
    ).catch(() => {});
  } : undefined;

  let summary = null;
  try {
    summary = await getFeishuEmailSummary(userId, { subject: email.subject, ...body }, { onOverview });
  } finally {
    await streamChain;
  }

  if (!await isFeishuSummaryConfigStillValid(userId, config)) {
    if (cardId) {
      await requestFeishuAsApp(userId, config, CARDKIT_URL + '/' + encodeURIComponent(cardId) + '/settings', {
        settings: JSON.stringify({ config: { streaming_mode: false } }),
        sequence: ++sequence
      }, 'PATCH').catch(() => {});
    }
    return;
  }

  const finalCard = buildFeishuCard(email, summary, { summarizing: false, streaming: false });
  if (cardId) {
    await requestFeishuAsApp(userId, config, CARDKIT_URL + '/' + encodeURIComponent(cardId), {
      sequence: ++sequence,
      card: { type: 'card_json', data: JSON.stringify(finalCard) }
    }, 'PUT');
    if (!summary) {
      console.error(`飞书邮件摘要为空，已关闭流式卡片 (emailId=${email.id})`);
    }
    return;
  }

  if (!summary) {
    console.error(`飞书邮件摘要为空，跳过 PATCH 更新 (emailId=${email.id})`);
    return;
  }
  await requestFeishuAsApp(userId, config, MESSAGE_URL + '/' + encodeURIComponent(messageId), {
    content: JSON.stringify(finalCard)
  }, 'PATCH');
}

async function handleNewEmailsFeishuPush(userId, emailIds) {
  const config = await getFeishuPushConfig(userId);
  if (!config?.feishu_push_enabled || !config.feishu_app_secret_encrypted ||
      !config.feishu_app_id || !getFeishuReceiveIdType(config.feishu_receive_id) ||
      !await isUserAllowed(userId)) return;

  let canUseCardKit = true;
  for (const emailId of emailIds) {
    // 批量推送期间允许停用或更换配置。
    const [rows] = await pool.query(
      `SELECT e.id, e.subject, e.from_email, e.from_name, e.received_at, e.attachments,
              e.body_text, e.body_html, s.feishu_summary_enabled
       FROM inbox_emails e JOIN inbox_settings s ON s.user_id = e.user_id
       WHERE e.user_id = ? AND e.id = ? AND s.feishu_push_enabled = 1
         AND s.feishu_app_id = ? AND s.feishu_app_secret_encrypted = ? AND s.feishu_receive_id = ?`,
      [userId, emailId, config.feishu_app_id, config.feishu_app_secret_encrypted, config.feishu_receive_id]
    );
    const email = rows[0];
    if (!email) continue;
    try {
      const otp = extractVerificationCode(email);
      if (otp) {
        // 验证码邮件直接突出显示验证码与有效期，跳过 AI 摘要。
        await sendCard(userId, config, buildFeishuCard(email, null, { otp }));
        continue;
      }
      const wantSummary = Boolean(email.feishu_summary_enabled);
      let messageId;
      let cardId = null;

      if (wantSummary && canUseCardKit) {
        try {
          const initialCard = buildFeishuCard(email, null, { summarizing: true, streaming: true });
          const created = await createStreamingCard(userId, config, initialCard);
          cardId = created.cardId;
          messageId = created.messageId;
        } catch (err) {
          if (err.code === MISSING_SCOPE) {
            // 未开通 cardkit:card:write 时自动降级为普通消息 + PATCH 更新。
            canUseCardKit = false;
            messageId = await sendCard(userId, config, buildFeishuCard(email, null, { summarizing: true }));
          } else {
            throw err;
          }
        }
      } else {
        messageId = await sendCard(userId, config, buildFeishuCard(email, null, { summarizing: wantSummary }));
      }

      if (wantSummary && ((typeof cardId === 'string' && cardId) || (typeof messageId === 'string' && messageId))) {
        addCardSummary(userId, config, email, messageId, cardId).catch(err => {
          console.error('飞书邮件摘要更新失败 (emailId=' + emailId + '):', err.message);
        });
      }
    } catch (err) {
      console.error('飞书新邮件推送失败 (emailId=' + emailId + '):', err.message);
    }
  }
}

async function sendFeishuTestPush(userId, config) {
  try {
    const email = {
      subject: '【测试】项目例会调整为线上会议',
      from_name: '项目组',
      from_email: 'project@example.com',
      received_at: new Date(),
      attachments: [
        { filename: '会议议程_Q4.pdf', contentType: 'application/pdf', size: 245760 },
        { filename: '预算明细.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size: 51200 }
      ]
    };
    const summary = config?.feishu_summary_enabled
      ? {
        overview: '项目例会改为线上进行，时间为周二上午十点，请提前确认参会。',
        keyPoints: [
          { text: '会后将同步会议录屏与纪要' },
          { text: '仅项目组核心成员需参会' }
        ],
        actions: [
          { text: '在会议日程中确认是否参会' }
        ],
        deadlines: [
          { text: '提交本季度进度说明', when: '周一 18:00 前' }
        ],
        reply: { text: '收到后请回复确认是否参加线上会议' }
      }
      : null;
    await sendCard(userId, config, buildFeishuCard(email, summary));
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

module.exports = {
  buildFeishuCard,
  extractVerificationCode,
  parseAttachments,
  formatFileSize,
  truncatePreview,
  getFeishuPushConfig,
  getFeishuReceiveIdType,
  handleNewEmailsFeishuPush,
  sendFeishuTestPush
};
