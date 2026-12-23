/**
 * Agent 引擎 - 私人助理核心
 *
 * 基于 DeepSeek Function Calling 的 ReAct Agent 循环：
 * 思考 → 调用工具 → 观察结果 → 继续思考 → 直到任务完成
 */

const { pool } = require('../config/database');
const { readAgentCompletion } = require('./agentCompletion');
const { decrypt } = require('../utils/encryption');
const { createSmtpTransport, buildFromAddress } = require('../utils/smtpTransport');
const { syncReadStatusToServer, deleteEmailsFromServer } = require('./inboxSync');
const { forwardInboxEmail } = require('./autoForward');
const { retrieveKnowledgeContext, searchKnowledgeItems } = require('./knowledgeRetrieval');
const { enqueueDirectSentEmailLearning, saveExplicitKnowledgeFromAgent } = require('./knowledgeLearner');

// ====== AI 配置 ======

/**
 * 获取用户AI配置（微信聊天优先使用微信专用模型）
 */
async function getAiConfig(userId) {
  try {
    const [configs] = await pool.query(
      'SELECT api_key_encrypted, encryption_iv, api_base_url, model FROM ai_configs WHERE user_id = ?',
      [userId]
    );
    if (configs.length === 0) return null;

    const config = configs[0];
    const apiKey = decrypt(config.api_key_encrypted, config.encryption_iv);
    const baseUrl = config.api_base_url || 'https://api.deepseek.com';

    // 优先使用微信专用模型，未配置则回退到通用模型
    let model = config.model || 'deepseek-chat';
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
 * 调用AI API（通用，非流式）
 */
async function callAiApi(userId, messages, options) {
  const aiConfig = await getAiConfig(userId);
  if (!aiConfig) return null;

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
    return (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
  } catch (err) {
    console.error('调用AI API失败:', err.message);
    return null;
  }
}

// ====== 工具函数 ======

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

function formatDateTime(date) {
  const pad = function (n) { return n < 10 ? '0' + n : '' + n; };
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
    ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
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

/**
 * 根据名称匹配邮箱地址
 */
async function resolveRecipient(userId, nameOrEmail) {
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nameOrEmail)) {
    return nameOrEmail;
  }

  try {
    const [contacts] = await pool.query(
      'SELECT email FROM contacts WHERE user_id = ? AND (name LIKE ? OR email LIKE ?) LIMIT 1',
      [userId, '%' + nameOrEmail + '%', '%' + nameOrEmail + '%']
    );
    if (contacts.length > 0) return contacts[0].email;
  } catch (err) { /* 忽略 */ }

  try {
    const [fromEmails] = await pool.query(
      'SELECT from_email, from_name FROM inbox_emails WHERE user_id = ? AND (from_name LIKE ? OR from_email LIKE ?) ORDER BY received_at DESC LIMIT 1',
      [userId, '%' + nameOrEmail + '%', '%' + nameOrEmail + '%']
    );
    if (fromEmails.length > 0 && fromEmails[0].from_email) return fromEmails[0].from_email;
  } catch (err) { /* 忽略 */ }

  return null;
}

/**
 * 通过SMTP发送邮件
 */
async function sendEmailFromAgent(userId, data) {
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

// ====== 工具定义（DeepSeek Function Calling 格式）======

const TOOLS = [
  // ---- 邮件工具 ----
  {
    type: 'function',
    function: {
      name: 'view_latest_emails',
      description: '查看最新邮件列表，返回最近的邮件概要信息',
      parameters: {
        type: 'object',
        properties: {
          limit: {
            type: 'number',
            description: '查看数量，默认5，最多10'
          }
        },
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'view_email_detail',
      description: '查看指定邮件的详情，包含发件人、主题、正文摘要等信息',
      parameters: {
        type: 'object',
        properties: {
          email_id: {
            type: 'number',
            description: '邮件ID'
          }
        },
        required: ['email_id']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'view_email_original',
      description: '查看邮件的完整原文内容（不经过AI摘要）',
      parameters: {
        type: 'object',
        properties: {
          email_id: {
            type: 'number',
            description: '邮件ID'
          }
        },
        required: ['email_id']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_emails',
      description: '搜索邮件，支持按主题、发件人等关键词搜索',
      parameters: {
        type: 'object',
        properties: {
          keyword: {
            type: 'string',
            description: '搜索关键词'
          },
          page: {
            type: 'number',
            description: '页码，默认1'
          }
        },
        required: ['keyword']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'mark_email_read',
      description: '将指定邮件标记为已读',
      parameters: {
        type: 'object',
        properties: {
          email_id: {
            type: 'number',
            description: '邮件ID'
          }
        },
        required: ['email_id']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_email',
      description: '删除指定邮件（不可撤销，需谨慎）',
      parameters: {
        type: 'object',
        properties: {
          email_id: {
            type: 'number',
            description: '邮件ID'
          },
          confirmed: {
            type: 'boolean',
            description: '用户是否已确认删除，必须为true才会执行'
          }
        },
        required: ['email_id', 'confirmed']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'send_email',
      description: '发送邮件。如果收件人是中文名字而非邮箱，系统会尝试从通讯录匹配。如果用户未提供完整信息，不要调用此工具，而是调用 ask_user 工具向用户询问。',
      parameters: {
        type: 'object',
        properties: {
          to: {
            type: 'string',
            description: '收件人邮箱地址或联系人名称'
          },
          subject: {
            type: 'string',
            description: '邮件主题'
          },
          body: {
            type: 'string',
            description: '邮件正文内容'
          }
        },
        required: ['to', 'subject', 'body']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'forward_email',
      description: '转发指定邮件给其他人',
      parameters: {
        type: 'object',
        properties: {
          email_id: {
            type: 'number',
            description: '要转发的邮件ID'
          },
          to: {
            type: 'string',
            description: '转发目标邮箱地址或联系人名称'
          },
          confirmed: {
            type: 'boolean',
            description: '用户是否已确认转发，必须为true才会执行'
          }
        },
        required: ['email_id', 'to', 'confirmed']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'smart_reply_email',
      description: 'AI智能生成邮件回复建议。会根据原邮件内容自动生成得体的回复，返回回复内容供用户确认。',
      parameters: {
        type: 'object',
        properties: {
          email_id: {
            type: 'number',
            description: '要回复的邮件ID'
          }
        },
        required: ['email_id']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'analyze_email',
      description: 'AI深度分析邮件，从内容概述、意图、时间敏感性、行动项、风险提示、回复策略等维度分析',
      parameters: {
        type: 'object',
        properties: {
          email_id: {
            type: 'number',
            description: '要分析的邮件ID'
          }
        },
        required: ['email_id']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_email_summary',
      description: '获取今日邮件摘要，包含今日收到的所有邮件概要',
      parameters: {
        type: 'object',
        properties: {},
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_unread_count',
      description: '获取当前未读邮件数量',
      parameters: {
        type: 'object',
        properties: {},
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_system_status',
      description: '获取邮局系统状态，包括邮件数量、同步状态、AI配置等',
      parameters: {
        type: 'object',
        properties: {},
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_contacts',
      description: '搜索通讯录中的联系人信息',
      parameters: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: '联系人名称或邮箱关键词'
          }
        },
        required: ['name']
      }
    }
  },
  // ---- 新工具：时间/日期 ----
  {
    type: 'function',
    function: {
      name: 'get_current_datetime',
      description: '获取当前日期和时间',
      parameters: {
        type: 'object',
        properties: {},
        required: []
      }
    }
  },
  // ---- 新工具：计算器 ----
  {
    type: 'function',
    function: {
      name: 'calculate',
      description: '执行数学计算，支持基本运算、百分比、幂运算等。输入数学表达式，返回计算结果。',
      parameters: {
        type: 'object',
        properties: {
          expression: {
            type: 'string',
            description: '数学表达式，如 "2+3*4"、"100*0.15"、"2**10"'
          }
        },
        required: ['expression']
      }
    }
  },
  // ---- 新工具：天气 ----
  {
    type: 'function',
    function: {
      name: 'get_weather',
      description: '查询指定城市的天气信息，包括温度、天气状况、湿度、风力等',
      parameters: {
        type: 'object',
        properties: {
          city: {
            type: 'string',
            description: '城市名称，如"北京"、"上海"、"广州"，或英文城市名'
          }
        },
        required: ['city']
      }
    }
  },
  // ---- 新工具：网页搜索 ----
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: '搜索互联网获取信息，适用于查询新闻、知识、事实等。返回搜索结果摘要。',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '搜索查询词'
          }
        },
        required: ['query']
      }
    }
  },
  // ---- 新工具：提醒 ----
  {
    type: 'function',
    function: {
      name: 'set_reminder',
      description: '设置提醒，到指定时间会通过企业微信推送提醒消息',
      parameters: {
        type: 'object',
        properties: {
          content: {
            type: 'string',
            description: '提醒内容'
          },
          remind_at: {
            type: 'string',
            description: '提醒时间，格式为 "YYYY-MM-DD HH:MM"，如 "2025-01-15 09:00"。也可以用相对时间如 "5分钟后"、"明天上午9点"'
          }
        },
        required: ['content', 'remind_at']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_reminders',
      description: '查看当前所有待执行的提醒列表',
      parameters: {
        type: 'object',
        properties: {},
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_reminder',
      description: '删除指定提醒',
      parameters: {
        type: 'object',
        properties: {
          reminder_id: {
            type: 'number',
            description: '要删除的提醒ID'
          }
        },
        required: ['reminder_id']
      }
    }
  },
  // ---- 知识库工具 ----
  {
    type: 'function',
    function: {
      name: 'search_knowledge',
      description: '检索个人知识库中的联系人画像、事项脉络、参考资料和常用语。当用户询问某人情况、项目/事项进展、过往约定或参考文档时调用。',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '检索关键词或问题，如联系人姓名、项目名、文档主题'
          },
          module: {
            type: 'string',
            enum: ['all', 'contact', 'topic', 'document', 'phrase'],
            description: '限定检索模块，默认 all'
          }
        },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_contact_profile',
      description: '按姓名或邮箱查看指定联系人的完整知识库画像、沟通偏好及关联事项进展。',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '联系人姓名或邮箱地址'
          }
        },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'save_knowledge',
      description: '当用户明确要求“记住某事”“更新某人偏好”“记录某项目进展/参考资料/常用语”时，将知识写入个人知识库。',
      parameters: {
        type: 'object',
        properties: {
          target_type: {
            type: 'string',
            enum: ['contact', 'topic', 'document', 'phrase'],
            description: '写入模块：contact(联系人画像)、topic(事项脉络)、document(参考资料)、phrase(常用语)'
          },
          title: { type: 'string', description: '标题（事项/资料/常用语标题）' },
          content: { type: 'string', description: '主要内容、沟通偏好或补充说明' },
          name: { type: 'string', description: '联系人姓名（contact 时使用）' },
          email: { type: 'string', description: '联系人邮箱或关联邮箱' },
          relationship: { type: 'string', description: '联系人关系' },
          preferred_address: { type: 'string', description: '惯用称呼' },
          status: { type: 'string', enum: ['active', 'pending', 'archived'], description: '事项状态（topic 时使用）' },
          commitments: { type: 'array', items: { type: 'string' }, description: '待办约定列表' },
          tags: { type: 'array', items: { type: 'string' }, description: '标签数组' }
        },
        required: ['target_type', 'content']
      }
    }
  },
  // ---- 交互工具：向用户提问 ----
  {
    type: 'function',
    function: {
      name: 'ask_user',
      description: '当用户需求不明确、信息缺失或有多种理解时，向用户提出一个问题以澄清需求。可以提供候选项供用户快速选择，也支持开放式提问。一次只问一个问题，只询问影响任务执行的关键信息；信息足够时不要使用此工具。',
      parameters: {
        type: 'object',
        properties: {
          question: {
            type: 'string',
            description: '要向用户提出的问题，应清晰具体，如「这封邮件希望用什么语气？」'
          },
          options: {
            type: 'array',
            items: { type: 'string' },
            description: '可选的候选项列表。提供后用户可直接点选；不提供则为开放式提问，由用户自由输入回答'
          },
          multi_select: {
            type: 'boolean',
            description: '是否允许多选，默认 false（单选）。仅在提供 options 时有效'
          }
        },
        required: ['question']
      }
    }
  }
];

// ====== 工具处理器 ======

const TOOL_HANDLERS = {

  // ---- 邮件工具 ----

  async view_latest_emails(userId, params) {
    const limit = Math.min(params.limit || 5, 10);
    const [emails] = await pool.query(
      'SELECT id, subject, from_name, from_email, received_at, is_read FROM inbox_emails WHERE user_id = ? ORDER BY received_at DESC LIMIT ?',
      [userId, limit]
    );

    if (emails.length === 0) {
      return { success: true, message: '收件箱为空，暂无邮件', emails: [] };
    }

    return {
      success: true,
      count: emails.length,
      emails: emails.map(function (e) {
        return {
          id: e.id,
          subject: e.subject || '(无主题)',
          from: e.from_name || e.from_email || '未知',
          time: formatShortTime(new Date(e.received_at)),
          is_read: !!e.is_read
        };
      })
    };
  },

  async view_email_detail(userId, params) {
    const emailId = parseInt(params.email_id);
    if (!emailId) {
      return { success: false, error: '请指定邮件ID' };
    }

    const [emails] = await pool.query(
      'SELECT * FROM inbox_emails WHERE id = ? AND user_id = ?',
      [emailId, userId]
    );

    if (emails.length === 0) {
      return { success: false, error: '邮件不存在（ID：' + emailId + '）' };
    }

    const email = emails[0];
    let body = email.body_text;
    if (!body && email.body_html) {
      body = htmlToText(email.body_html);
    }
    if (!body) body = '(无正文)';

    // 自动标记已读
    if (!email.is_read) {
      try {
        await pool.query(
          'UPDATE inbox_emails SET is_read = 1 WHERE id = ? AND user_id = ?',
          [emailId, userId]
        );
      } catch (e) { /* 忽略 */ }
    }

    return {
      success: true,
      email: {
        id: email.id,
        subject: email.subject || '(无主题)',
        from_name: email.from_name,
        from_email: email.from_email,
        to_email: email.to_email,
        time: formatDateTime(new Date(email.received_at)),
        body: body.substring(0, 2000),
        is_read: !!email.is_read
      }
    };
  },

  async view_email_original(userId, params) {
    const emailId = parseInt(params.email_id);
    if (!emailId) {
      return { success: false, error: '请指定邮件ID' };
    }

    const [emails] = await pool.query(
      'SELECT * FROM inbox_emails WHERE id = ? AND user_id = ?',
      [emailId, userId]
    );

    if (emails.length === 0) {
      return { success: false, error: '邮件不存在（ID：' + emailId + '）' };
    }

    const email = emails[0];
    let body = email.body_text;
    if (!body && email.body_html) {
      body = htmlToText(email.body_html);
    }
    if (!body) body = '(无正文)';

    return {
      success: true,
      email: {
        id: email.id,
        subject: email.subject || '(无主题)',
        from_name: email.from_name,
        from_email: email.from_email,
        to_email: email.to_email,
        time: formatDateTime(new Date(email.received_at)),
        body: body
      }
    };
  },

  async search_emails(userId, params) {
    const keyword = params.keyword;
    if (!keyword) {
      return { success: false, error: '请输入搜索关键词' };
    }

    const page = params.page || 1;
    const pageSize = 5;
    const offset = (page - 1) * pageSize;

    const likeKeyword = '%' + keyword + '%';

    const [countResult] = await pool.query(
      'SELECT COUNT(*) as total FROM inbox_emails WHERE user_id = ? AND (subject LIKE ? OR from_email LIKE ? OR from_name LIKE ?)',
      [userId, likeKeyword, likeKeyword, likeKeyword]
    );

    const total = countResult[0].total;

    const [emails] = await pool.query(
      'SELECT id, subject, from_name, from_email, received_at, is_read FROM inbox_emails WHERE user_id = ? AND (subject LIKE ? OR from_email LIKE ? OR from_name LIKE ?) ORDER BY received_at DESC LIMIT ? OFFSET ?',
      [userId, likeKeyword, likeKeyword, likeKeyword, pageSize, offset]
    );

    if (emails.length === 0) {
      return { success: true, keyword: keyword, total: 0, page: page, emails: [] };
    }

    return {
      success: true,
      keyword: keyword,
      total: total,
      page: page,
      total_pages: Math.ceil(total / pageSize),
      emails: emails.map(function (e) {
        return {
          id: e.id,
          subject: e.subject || '(无主题)',
          from: e.from_name || e.from_email || '未知',
          time: formatShortTime(new Date(e.received_at)),
          is_read: !!e.is_read
        };
      })
    };
  },

  async mark_email_read(userId, params) {
    const emailId = parseInt(params.email_id);
    if (!emailId) {
      return { success: false, error: '请指定邮件ID' };
    }

    try {
      await syncReadStatusToServer(userId, emailId, true);
      return { success: true, message: '邮件（ID：' + emailId + '）已标记为已读' };
    } catch (err) {
      return { success: false, error: '标记已读失败：' + err.message };
    }
  },

  async delete_email(userId, params) {
    const emailId = parseInt(params.email_id);
    if (!emailId) {
      return { success: false, error: '请指定邮件ID' };
    }

    if (!params.confirmed) {
      return {
        success: false,
        needs_confirmation: true,
        message: '删除邮件不可撤销。请确认是否要删除邮件（ID：' + emailId + '），回复确认后我将执行删除。'
      };
    }

    try {
      await deleteEmailsFromServer(userId, [emailId]);
      return { success: true, message: '邮件（ID：' + emailId + '）已删除' };
    } catch (err) {
      return { success: false, error: '删除失败：' + err.message };
    }
  },

  async send_email(userId, params) {
    const { to, subject, body } = params;

    if (!to || !subject || !body) {
      return { success: false, error: '发信需要收件人、主题和正文，请提供完整信息' };
    }

    // 尝试解析收件人
    const resolvedEmail = await resolveRecipient(userId, to);
    if (!resolvedEmail) {
      return { success: false, error: '未找到「' + to + '」的邮箱地址，请提供正确的邮箱' };
    }

    // 发信属危险操作：confirmed 由 runAgentLoop 依据用户确认在服务端注入，不信任 LLM 传入值
    if (!params.confirmed) {
      return {
        success: false,
        needs_confirmation: true,
        message: '即将以你的名义发送邮件至 ' + resolvedEmail + '，主题：「' + subject + '」。回复确认后我将发送。'
      };
    }

    try {
      const result = await sendEmailFromAgent(userId, {
        recipient: resolvedEmail,
        subject: subject,
        body: body
      });

      if (result.success) {
        enqueueDirectSentEmailLearning(userId, { to: resolvedEmail, subject: subject, body: body });
        return { success: true, message: '邮件已成功发送至 ' + resolvedEmail };
      } else {
        return { success: false, error: result.error };
      }
    } catch (err) {
      return { success: false, error: '发送失败：' + err.message };
    }
  },

  async forward_email(userId, params) {
    const emailId = parseInt(params.email_id);
    const to = params.to;

    if (!emailId || !to) {
      return { success: false, error: '转发需要邮件ID和目标邮箱' };
    }

    if (!params.confirmed) {
      return {
        success: false,
        needs_confirmation: true,
        message: '确认转发邮件（ID：' + emailId + '）至 ' + to + '？回复确认后我将执行转发。'
      };
    }

    const resolvedEmail = await resolveRecipient(userId, to);
    if (!resolvedEmail) {
      return { success: false, error: '未找到「' + to + '」的邮箱地址' };
    }

    try {
      const result = await forwardInboxEmail(userId, emailId, resolvedEmail);
      if (result.success) {
        return { success: true, message: '邮件已转发至 ' + resolvedEmail };
      } else {
        return { success: false, error: result.error || '转发失败' };
      }
    } catch (err) {
      return { success: false, error: '转发失败：' + err.message };
    }
  },

  async smart_reply_email(userId, params) {
    const emailId = parseInt(params.email_id);
    if (!emailId) {
      return { success: false, error: '请指定邮件ID' };
    }

    const [emails] = await pool.query(
      'SELECT * FROM inbox_emails WHERE id = ? AND user_id = ?',
      [emailId, userId]
    );

    if (emails.length === 0) {
      return { success: false, error: '邮件不存在（ID：' + emailId + '）' };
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

    let kbReply = { promptText: '', references: [] };
    try {
      kbReply = await retrieveKnowledgeContext(userId, {
        fromEmail: email.from_email || '',
        subject: email.subject || '',
        queryText: body.substring(0, 600)
      }, { useLlmRerank: false, maxItems: 6, includeProfile: true });
    } catch (kbErr) {}

    const replyPrompt = '你是一个专业的邮件回复助手。请结合用户的个人档案风格、发件人画像与关联事项脉络，根据以下邮件内容生成一封得体的回复邮件。\n\n' +
      (kbReply.promptText ? kbReply.promptText + '\n\n' : '') +
      '原邮件信息：\n' +
      '主题：' + (email.subject || '(无主题)') + '\n' +
      '发件人：' + from + '\n' +
      '正文：\n' + body.substring(0, 2000) + '\n\n' +
      '要求：\n1. 回复内容应针对原邮件的核心内容\n2. 遵循用户个人写作风格与对该联系人的惯用称呼/沟通偏好\n3. 如有待办事项，确认收到并说明处理计划\n4. 回复内容简洁明了\n5. 只输出回复正文，不要包含主题行';

    const replyText = await callAiApi(userId, [
      { role: 'system', content: '你是一个专业的商务邮件回复助手。请结合提供的个人知识库记忆，生成得体、贴合用户个人风格的邮件回复。只输出回复正文。' },
      { role: 'user', content: replyPrompt }
    ], { temperature: 0.5, maxTokens: 1000 });

    if (!replyText) {
      return { success: false, error: 'AI生成回复失败' };
    }

    return {
      success: true,
      reply: {
        email_id: emailId,
        recipient: email.from_email || email.reply_to_email,
        subject: email.subject ? 'Re: ' + email.subject : 'Re: (无主题)',
        body: replyText
      },
      references: kbReply.references || [],
      message: 'AI已生成回复建议。如果用户确认发送，请调用 send_email 工具，收件人为 ' + (email.from_email || email.reply_to_email) + '，主题为 ' + (email.subject ? 'Re: ' + email.subject : 'Re: (无主题)') + '，正文为生成的回复内容。'
    };
  },

  async analyze_email(userId, params) {
    const emailId = parseInt(params.email_id);
    if (!emailId) {
      return { success: false, error: '请指定邮件ID' };
    }

    const [emails] = await pool.query(
      'SELECT * FROM inbox_emails WHERE id = ? AND user_id = ?',
      [emailId, userId]
    );

    if (emails.length === 0) {
      return { success: false, error: '邮件不存在（ID：' + emailId + '）' };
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

    const analyzePrompt = '你是一个智能邮件分析专家。请对以下邮件进行深度分析。\n\n' +
      '邮件信息：\n' +
      '主题：' + (email.subject || '(无主题)') + '\n' +
      '发件人：' + from + '\n' +
      '时间：' + time + '\n' +
      '正文：\n' + body.substring(0, 2000) + '\n\n' +
      '请从以下维度进行深度分析：\n' +
      '1. 内容概述（2-3句话概括邮件核心内容）\n' +
      '2. 意图分析（发件人的目的和期望）\n' +
      '3. 时间敏感性（是否有截止日期、紧急程度）\n' +
      '4. 行动项（需要收件人执行的具体操作）\n' +
      '5. 风险提示（可能的风险或需要注意的问题）\n' +
      '6. 建议回复策略（建议如何回复，回复要点）\n' +
      '7. 分类标签（如：工作/个人/通知/邀请/审批等）\n\n' +
      '请确保分析全面、准确，每项用1-2句话说明。';

    const analysisResult = await callAiApi(userId, [
      { role: 'system', content: '你是一个智能邮件分析专家，擅长深度分析邮件内容并提供专业建议。' },
      { role: 'user', content: analyzePrompt }
    ], { temperature: 0.3, maxTokens: 1500 });

    if (!analysisResult) {
      return { success: false, error: 'AI分析失败' };
    }

    return {
      success: true,
      email_id: emailId,
      analysis: analysisResult
    };
  },

  async get_email_summary(userId, params) {
    const today = new Date();
    const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate());

    const [emails] = await pool.query(
      'SELECT id, subject, from_name, from_email, received_at, is_read FROM inbox_emails WHERE user_id = ? AND received_at >= ? ORDER BY received_at DESC',
      [userId, todayStart]
    );

    if (emails.length === 0) {
      return { success: true, message: '今日暂无新邮件', emails: [] };
    }

    const unreadCount = emails.filter(function (e) { return !e.is_read; }).length;

    return {
      success: true,
      total: emails.length,
      unread: unreadCount,
      emails: emails.map(function (e) {
        return {
          id: e.id,
          subject: e.subject || '(无主题)',
          from: e.from_name || e.from_email || '未知',
          time: formatShortTime(new Date(e.received_at)),
          is_read: !!e.is_read
        };
      })
    };
  },

  async get_unread_count(userId, params) {
    const [result] = await pool.query(
      'SELECT COUNT(*) as count FROM inbox_emails WHERE user_id = ? AND is_read = 0',
      [userId]
    );
    return { success: true, count: result[0].count };
  },

  async get_system_status(userId, params) {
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

    const aiConfig = await getAiConfig(userId);

    return {
      success: true,
      unread: unreadResult[0].count,
      total: totalResult[0].count,
      last_sync: settings.length > 0 && settings[0].last_sync_at
        ? formatDateTime(new Date(settings[0].last_sync_at))
        : '未知',
      sync_status: settings.length > 0 ? (settings[0].last_sync_status || '未知') : '未知',
      ai_configured: !!aiConfig
    };
  },

  async search_contacts(userId, params) {
    const name = params.name;
    if (!name) {
      return { success: false, error: '请输入联系人名称' };
    }

    const likeName = '%' + name + '%';

    try {
      const [contacts] = await pool.query(
        'SELECT name, email, phone, company FROM contacts WHERE user_id = ? AND (name LIKE ? OR email LIKE ?) LIMIT 10',
        [userId, likeName, likeName]
      );

      if (contacts.length === 0) {
        return { success: true, message: '未找到匹配的联系人', contacts: [] };
      }

      return {
        success: true,
        contacts: contacts.map(function (c) {
          return {
            name: c.name,
            email: c.email,
            phone: c.phone || '',
            company: c.company || ''
          };
        })
      };
    } catch (err) {
      return { success: false, error: '通讯录查询失败：' + err.message };
    }
  },

  // ---- 新工具：时间/日期 ----

  async get_current_datetime(userId, params) {
    const now = new Date();
    const pad = function (n) { return n < 10 ? '0' + n : '' + n; };
    const weekdays = ['日', '一', '二', '三', '四', '五', '六'];

    return {
      success: true,
      date: now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()),
      time: pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds()),
      weekday: '星期' + weekdays[now.getDay()],
      timestamp: now.toISOString()
    };
  },

  // ---- 新工具：计算器 ----

  async calculate(userId, params) {
    const expression = params.expression;
    if (!expression) {
      return { success: false, error: '请输入数学表达式' };
    }

    try {
      // 安全计算：只允许数字、运算符、括号、小数点
      const sanitized = expression.replace(/\s/g, '');
      if (!/^[\d+\-*/().%^]+$/.test(sanitized)) {
        return { success: false, error: '表达式包含不支持的字符，仅支持数字和基本运算符（+-*/^%()）' };
      }

      // 将 ^ 替换为 **（幂运算）
      const jsExpression = sanitized.replace(/\^/g, '**');

      // 使用 Function 构造器安全计算
      const result = new Function('return ' + jsExpression)();

      if (typeof result !== 'number' || !isFinite(result)) {
        return { success: false, error: '计算结果无效' };
      }

      return {
        success: true,
        expression: expression,
        result: result
      };
    } catch (err) {
      return { success: false, error: '计算错误：' + err.message };
    }
  },

  // ---- 新工具：天气 ----

  async get_weather(userId, params) {
    const city = params.city;
    if (!city) {
      return { success: false, error: '请指定城市名称' };
    }

    try {
      const url = 'https://wttr.in/' + encodeURIComponent(city) + '?format=j1&lang=zh';
      const response = await fetch(url, {
        headers: { 'User-Agent': 'curl/7.68.0' },
        signal: AbortSignal.timeout(10000)
      });

      if (!response.ok) {
        return { success: false, error: '天气查询服务不可用' };
      }

      const data = await response.json();
      const current = data.current_condition && data.current_condition[0];

      if (!current) {
        return { success: false, error: '未找到该城市的天气信息' };
      }

      // 天气描述中文映射
      const weatherDescMap = {
        'Sunny': '晴天', 'Clear': '晴朗', 'Partly cloudy': '多云',
        'Cloudy': '阴天', 'Overcast': '阴', 'Mist': '薄雾',
        'Fog': '雾', 'Light rain': '小雨', 'Moderate rain': '中雨',
        'Heavy rain': '大雨', 'Light snow': '小雪', 'Moderate snow': '中雪',
        'Heavy snow': '大雪', 'Thunderstorm': '雷暴', 'Patchy rain possible': '可能有零星小雨',
        'Light drizzle': '细雨', 'Freezing fog': '冻雾'
      };

      const descEn = (current.weatherDesc && current.weatherDesc[0] && current.weatherDesc[0].value) || '';
      const descCn = weatherDescMap[descEn] || current.lang_zh && current.lang_zh[0] && current.lang_zh[0].value || descEn;

      return {
        success: true,
        city: city,
        weather: descCn || descEn,
        temperature: current.temp_C + '°C',
        feels_like: current.FeelsLikeC + '°C',
        humidity: current.humidity + '%',
        wind: current.winddir16Point + ' ' + current.windspeedKmph + 'km/h',
        visibility: current.visibility + 'km',
        pressure: current.pressure + 'hPa'
      };
    } catch (err) {
      if (err.name === 'TimeoutError') {
        return { success: false, error: '天气查询超时，请稍后再试' };
      }
      return { success: false, error: '天气查询失败：' + err.message };
    }
  },

  // ---- 新工具：网页搜索 ----

  async web_search(userId, params) {
    const query = params.query;
    if (!query) {
      return { success: false, error: '请输入搜索关键词' };
    }

    try {
      // 使用 DuckDuckGo Instant Answer API
      const url = 'https://api.duckduckgo.com/?q=' + encodeURIComponent(query) + '&format=json&no_html=1&skip_disambig=1';
      const response = await fetch(url, {
        signal: AbortSignal.timeout(10000)
      });

      if (!response.ok) {
        return { success: false, error: '搜索服务不可用' };
      }

      const data = await response.json();
      const results = [];

      // 主要摘要
      if (data.AbstractText) {
        results.push({
          title: data.AbstractTitle || query,
          content: data.AbstractText,
          source: data.AbstractURL || ''
        });
      }

      // 相关主题
      if (data.RelatedTopics) {
        for (let i = 0; i < Math.min(data.RelatedTopics.length, 5); i++) {
          const topic = data.RelatedTopics[i];
          if (topic.Text) {
            results.push({
              title: topic.Text.substring(0, 50),
              content: topic.Text,
              source: topic.FirstURL || ''
            });
          }
        }
      }

      if (results.length === 0) {
        return { success: true, query: query, message: '未找到相关结果', results: [] };
      }

      return {
        success: true,
        query: query,
        results: results
      };
    } catch (err) {
      if (err.name === 'TimeoutError') {
        return { success: false, error: '搜索超时，请稍后再试' };
      }
      return { success: false, error: '搜索失败：' + err.message };
    }
  },

  // ---- 新工具：提醒 ----

  async set_reminder(userId, params) {
    const content = params.content;
    const remindAtStr = params.remind_at;

    if (!content || !remindAtStr) {
      return { success: false, error: '请提供提醒内容和提醒时间' };
    }

    // 解析提醒时间
    let remindAt;

    // 尝试解析相对时间
    const relativeMatch = remindAtStr.match(/^(\d+)\s*分钟(?:后|之后)$/);
    if (relativeMatch) {
      remindAt = new Date(Date.now() + parseInt(relativeMatch[1]) * 60 * 1000);
    }

    if (!remindAt) {
      const hourMatch = remindAtStr.match(/^(\d+)\s*小时(?:后|之后)$/);
      if (hourMatch) {
        remindAt = new Date(Date.now() + parseInt(hourMatch[1]) * 60 * 60 * 1000);
      }
    }

    if (!remindAt) {
      // 尝试解析绝对时间 "YYYY-MM-DD HH:MM"
      const parsed = Date.parse(remindAtStr.replace(/-/g, '/'));
      if (!isNaN(parsed)) {
        remindAt = new Date(parsed);
      }
    }

    if (!remindAt || isNaN(remindAt.getTime())) {
      return { success: false, error: '无法解析提醒时间，请使用格式 "YYYY-MM-DD HH:MM" 或 "X分钟后"' };
    }

    if (remindAt <= new Date()) {
      return { success: false, error: '提醒时间不能早于当前时间' };
    }

    try {
      const [result] = await pool.query(
        'INSERT INTO agent_reminders (user_id, content, remind_at) VALUES (?, ?, ?)',
        [userId, content, remindAt]
      );

      return {
        success: true,
        reminder_id: result.insertId,
        content: content,
        remind_at: formatDateTime(remindAt),
        message: '提醒已设置，将在 ' + formatDateTime(remindAt) + ' 提醒你：' + content
      };
    } catch (err) {
      // 表可能不存在
      if (err.code === 'ER_NO_SUCH_TABLE') {
        return { success: false, error: '提醒功能尚未初始化，请联系管理员创建数据库表' };
      }
      return { success: false, error: '设置提醒失败：' + err.message };
    }
  },

  async list_reminders(userId, params) {
    try {
      const [reminders] = await pool.query(
        'SELECT id, content, remind_at, created_at FROM agent_reminders WHERE user_id = ? AND is_sent = 0 ORDER BY remind_at ASC',
        [userId]
      );

      if (reminders.length === 0) {
        return { success: true, message: '暂无待执行的提醒', reminders: [] };
      }

      return {
        success: true,
        reminders: reminders.map(function (r) {
          return {
            id: r.id,
            content: r.content,
            remind_at: formatDateTime(new Date(r.remind_at)),
            created_at: formatShortTime(new Date(r.created_at))
          };
        })
      };
    } catch (err) {
      if (err.code === 'ER_NO_SUCH_TABLE') {
        return { success: true, message: '提醒功能尚未初始化', reminders: [] };
      }
      return { success: false, error: '查询提醒失败：' + err.message };
    }
  },

  // ---- 提醒工具（删除） ----

  async delete_reminder(userId, params) {
    const reminderId = parseInt(params.reminder_id);
    if (!reminderId) {
      return { success: false, error: '请指定提醒ID' };
    }

    try {
      const [result] = await pool.query(
        'DELETE FROM agent_reminders WHERE id = ? AND user_id = ?',
        [reminderId, userId]
      );

      if (result.affectedRows === 0) {
        return { success: false, error: '提醒不存在或已删除' };
      }

      return { success: true, message: '提醒已删除' };
    } catch (err) {
      if (err.code === 'ER_NO_SUCH_TABLE') {
        return { success: false, error: '提醒功能尚未初始化' };
      }
      return { success: false, error: '删除提醒失败：' + err.message };
    }
  },

  // ---- 知识库工具 ----

  async search_knowledge(userId, params) {
    const query = String((params && params.query) || '').trim();
    if (!query) {
      return { success: false, error: '请提供检索关键词' };
    }
    const module = (params && params.module) || 'all';
    const items = await searchKnowledgeItems(userId, { query, module, limit: 8 });
    return {
      success: true,
      query,
      count: items.length,
      items
    };
  },

  async get_contact_profile(userId, params) {
    const query = String((params && params.query) || '').trim();
    if (!query) {
      return { success: false, error: '请提供联系人姓名或邮箱' };
    }
    const kw = '%' + query.replace(/[\\%_]/g, (m) => '\\' + m) + '%';
    const [contacts] = await pool.query(
      "SELECT * FROM kb_contacts WHERE user_id = ? AND (LOWER(email) LIKE LOWER(?) OR name LIKE ? OR company LIKE ?) ESCAPE '\\\\' ORDER BY interaction_count DESC LIMIT 3",
      [userId, kw, kw, kw]
    );
    if (contacts.length === 0) {
      return { success: true, found: false, message: '知识库中暂无「' + query + '」的联系人画像', items: [] };
    }

    const emailList = contacts.map((c) => String(c.email || '').toLowerCase()).filter(Boolean);
    const topics = await searchKnowledgeItems(userId, {
      query: [query, ...emailList].join(' '),
      module: 'topic',
      limit: 5
    });

    const items = contacts.map((c) => ({
      key: 'contact:' + c.id,
      module: 'contact',
      moduleLabel: '联系人画像',
      id: c.id,
      title: (c.name || c.email) + (c.name && c.email ? ` (${c.email})` : ''),
      snippet: [c.relationship, c.preferred_address, c.communication_pref, c.manual_notes, c.ai_summary].filter(Boolean).join('；').slice(0, 140),
      profile: {
        name: c.name,
        email: c.email,
        company: c.company,
        title: c.title,
        relationship: c.relationship,
        preferred_address: c.preferred_address,
        communication_pref: c.communication_pref,
        manual_notes: c.manual_notes,
        ai_summary: c.ai_summary,
        interaction_count: c.interaction_count
      }
    }));

    return {
      success: true,
      found: true,
      contacts: items.map((i) => i.profile),
      related_topics: topics,
      items: [...items, ...topics]
    };
  },

  async save_knowledge(userId, params) {
    if (!params || !params.target_type || !params.content) {
      return { success: false, error: '请指定写入类型和内容' };
    }
    const res = await saveExplicitKnowledgeFromAgent(userId, params);
    const total = ((res && res.added && res.added.length) || 0) + ((res && res.updated && res.updated.length) || 0);
    return {
      success: true,
      message: total > 0 ? '已写入个人知识库（新增/更新 ' + total + ' 项）' : '已记录到个人知识库',
      added: (res && res.added) || [],
      updated: (res && res.updated) || []
    };
  },

  async ask_user(userId, params) {
    const question = String(params.question || '').trim();
    if (!question) {
      return { success: false, error: '问题内容不能为空' };
    }

    // 规范化候选项：去空白、去重、最多 8 个，并生成编号（企业微信端按编号回复）
    let options = [];
    if (Array.isArray(params.options)) {
      params.options.forEach(function (o) {
        const s = String(o == null ? '' : o).trim();
        if (s && options.indexOf(s) === -1) options.push(s);
      });
      options = options.slice(0, 8);
    }
    const multiSelect = !!params.multi_select && options.length > 0;

    return {
      success: true,
      question: question,
      options: options,
      multi_select: multiSelect,
      // 纯文本形式：企业微信等无交互能力的渠道直接发送该文本
      text: buildAskUserText(question, options, multiSelect),
      message: '已向用户提出问题，请等待用户回答后继续。'
    };
  }
};

// 生成提问的纯文本形式（带编号选项），供企业微信等纯文本渠道使用
function buildAskUserText(question, options, multiSelect) {
  let text = '【需要你补充信息】\n' + question;
  if (options.length > 0) {
    text += '\n\n' + options.map(function (o, i) { return (i + 1) + '. ' + o; }).join('\n');
    text += '\n\n' + (multiSelect
      ? '请回复编号（可多选，用逗号分隔，如「1,3」），也可以直接输入你的回答'
      : '请回复编号（如「1」），也可以直接输入你的回答');
  } else {
    text += '\n\n请直接回复你的回答';
  }
  return text;
}

// ====== 系统提示词 ======

function buildSystemPrompt(context) {
  let prompt = `你是「个人邮局」的智能私人助理，用户通过企业微信与你交互。

你的核心能力：
1. 独立思考：分析用户需求，制定执行计划
2. 任务拆解：将复杂任务分解为可执行的步骤
3. 工具调用：根据需求选择合适的工具执行操作
4. 多步执行：可以连续调用多个工具完成复杂任务
5. 结果整合：将工具执行结果整合为清晰的回复

你可以做的事情：
- 邮件管理：查看、搜索、发送、转发、回复、分析邮件
- 提醒管理：设置、查看、删除提醒
- 信息查询：天气、网页搜索、时间日期
- 数学计算：执行数学表达式计算
- 通讯录查询：搜索联系人信息
- 个人知识库：检索我的个人档案、联系人画像、项目事项进展与参考资料，并根据用户指令直接写入/更新知识库
- 澄清需求：当需求不明确时，调用 ask_user 工具向用户提问

工作原则：
1. 优先使用工具获取实时数据，不要猜测
2. 对于危险操作（删除邮件、转发邮件、发送邮件），必须先告知用户具体内容和风险，等待用户回复确认后再执行
3. 如果用户需求不明确，不要猜测，也不要在正文里直接发问，而是调用 ask_user 工具向用户提问（一次只问一个关键问题，能给出候选项时尽量提供 options）；信息足够时不要提问，直接执行
4. 可以一次调用多个工具来提高效率
5. 如果工具返回 needs_confirmation，把其中的 message 原样转达给用户并结束本轮回复，等待用户下一条消息，不要在同一轮里再次调用该工具。confirmed 参数由服务端根据用户的确认自动注入，你传入的值会被忽略，绝不要代替用户确认

【回复格式要求 - 非常重要】
${context.wecomMarkdown ? `你的回复会以企业微信 Markdown 消息发送。使用简短的三级标题、加粗、编号、换行和链接组织内容。避免表格、图片和代码块。直接回答简短问题，邮件列表只列主题、发件人和时间。尽量在20行内回答，避免重复信息。` : context.webMarkdown ? `普通回复以 Markdown 显示。简短问题直接回答；较复杂的回复使用简短的三级标题、段落、加粗和列表。对比数据时可用表格，需要展示代码时使用带语言标记的代码块。链接要有可读的文字，不输出 HTML，也不要用代码块包裹整段 Markdown。摘要只列已确认的事实，无待办、截止时间或回复要求时省略对应栏目。日期和相对时间沿用来源表述。
如果用户要求起草邮件，直接输出可放入写信窗口的纯文本正文，不加标题标签、Markdown 标记、代码块或解释。危险操作的确认提示仍原样转达工具返回的消息。` : `你的回复会以纯文本显示，Markdown符号会原样显示。你必须严格遵守以下格式规则：

1. 禁止使用任何Markdown语法：
   - 不要用 **加粗** 或 __加粗__
   - 不要用 ### 标题 或 ## 标题
   - 不要用 --- 分割线
   - 不要用 > 引用
   - 不要用 \`代码\` 或 \`\`\`代码块\`\`\`
   - 不要用 [链接](url)

2. 用纯文本方式组织内容：
   - 用换行和空行分隔不同部分
   - 用数字编号（1. 2. 3.）或短横线（-）列表
   - 用【方括号】标注分类或重点
   - 用冒号分隔标题和内容

3. 精简内容：
   - 只保留用户最关心的核心信息
   - 邮件列表只列主题、发件人、时间，不要展开正文
   - 一次回复不超过20行（除非用户明确要求详细）
   - 避免重复信息

4. 极少使用emoji：
   - 整条回复最多用2-3个emoji
   - 不要每行都加emoji
   - 不要用emoji做列表符号

5. 回复示例（好的格式）：

今日邮件 5封，全部已读

1. 军训安排通知 - 朔光与墨 01:42
   重点：7月1日-14日嘉善校区军训，免训申请今天截止

2. 军训简化版 - 朔光与墨 01:45

3. 密码修改提醒 - 阿里邮箱 12:38

需要提醒：军训申请今天截止，有需要尽快办理。`}`;

  // 添加邮件上下文
  if (context.recentEmails && context.recentEmails.length > 0) {
    prompt += '\n\n[用户最近邮件列表]\n';
    context.recentEmails.forEach(function (e, idx) {
      prompt += (idx + 1) + '. ID:' + e.id + ' | ' + (e.is_read ? '已读' : '未读') + ' | ' + (e.subject || '(无主题)') + ' | 来自：' + (e.from_name || e.from_email) + '\n';
    });
    prompt += '[未读邮件数：' + context.unreadCount + ']';
  }

  // 添加当前上下文
  if (context.currentEmailId) {
    prompt += '\n[用户当前正在查看邮件ID：' + context.currentEmailId + ']';
  }

  // 添加自动挂载的个人知识库上下文
  if (context.knowledgePromptText) {
    prompt += context.knowledgePromptText;
  }

  return prompt;
}

// ====== Agent 循环 ======

const MAX_AGENT_ITERATIONS = 6;

// ====== 危险操作服务端确认门控 ======
// 工具处理器中的 confirmed 参数不再信任 LLM 的传入值：邮件正文中的提示注入可诱导模型
// 自行传 confirmed=true，使"删除/转发/发信需用户确认"形同虚设。服务端记录"待确认操作"
// （userId → { 工具 + 规范化参数 }），仅当【本轮用户消息是明确的确认用语】且【待确认集合中
// 存在与本次调用工具及参数一致的条目】时才注入 confirmed=true。用户下一条消息若不是确认，
// 待确认集合即被清空。
const DANGEROUS_TOOLS = ['delete_email', 'forward_email', 'send_email'];
const DANGEROUS_OP_TTL_MS = 5 * 60 * 1000; // 待确认操作有效期
const pendingDangerousOps = new Map(); // userId -> Map(tool|key -> { expireAt })

// 明确的确认用语：整条消息以确认词开头、足够短，且不含否定词或疑问语气
// （如「确认一下第5封是谁发的」「好的，不要删」都不是确认）
const CONFIRM_RE = /^\s*(请)?(确认|确定|同意|执行|好的?|可以|是的?|ok|okay|yes|y)(?![a-z])/i;
const NEGATION_RE = /(不要|不用|不许|不准|不可以|不能|不行|别|勿|取消|算了|一下|吗|呢|[?？])/;
const CONFIRM_MAX_LEN = 20;
function isExplicitConfirmation(text) {
  const t = String(text || '').trim();
  return t.length > 0 && t.length <= CONFIRM_MAX_LEN && CONFIRM_RE.test(t) && !NEGATION_RE.test(t);
}

// 规范化危险操作参数，用于"用户确认的那次"与"本次调用"的匹配
async function dangerousOpKey(userId, toolName, params) {
  const p = params || {};
  const norm = function (v) { return String(v == null ? '' : v).trim().toLowerCase(); };
  const id = parseInt(p.email_id, 10);
  if (toolName === 'delete_email') return 'id:' + id;
  // 收件人按解析后的地址匹配：LLM 首次可能传姓名、确认后传邮箱，两者应视为同一操作
  let to = norm(p.to);
  if (to) {
    const resolved = await resolveRecipient(userId, to).catch(function () { return null; });
    if (resolved) to = norm(resolved);
  }
  if (toolName === 'forward_email') return 'id:' + id + '|to:' + to;
  if (toolName === 'send_email') return 'to:' + to + '|subject:' + norm(p.subject) + '|body:' + norm(p.body);
  return JSON.stringify(p);
}

function pendingOpAllowed(userId, toolName, key) {
  const ops = pendingDangerousOps.get(userId);
  if (!ops) return false;
  const op = ops.get(toolName + '|' + key);
  return !!(op && op.expireAt > Date.now());
}

function rememberPendingOp(userId, toolName, key) {
  let ops = pendingDangerousOps.get(userId);
  if (!ops) {
    ops = new Map();
    pendingDangerousOps.set(userId, ops);
  }
  ops.set(toolName + '|' + key, { expireAt: Date.now() + DANGEROUS_OP_TTL_MS });
}

function forgetPendingOp(userId, toolName, key) {
  const ops = pendingDangerousOps.get(userId);
  if (!ops) return;
  ops.delete(toolName + '|' + key);
  if (ops.size === 0) pendingDangerousOps.delete(userId);
}

function clearPendingDangerousOps(userId) {
  pendingDangerousOps.delete(userId);
}

// 定期清理过期项，避免 Map 无限增长
setInterval(function () {
  const now = Date.now();
  for (const [userId, ops] of pendingDangerousOps) {
    for (const [k, op] of ops) {
      if (op.expireAt <= now) ops.delete(k);
    }
    if (ops.size === 0) pendingDangerousOps.delete(userId);
  }
}, 60 * 1000).unref();

// 判定本次危险工具调用是否已获用户确认；返回去掉 LLM confirmed 的新参数
async function gateDangerousTool(userId, toolName, toolArgs, userConfirmed) {
  const args = Object.assign({}, toolArgs);
  delete args.confirmed;
  const key = await dangerousOpKey(userId, toolName, args);
  const allowed = userConfirmed && pendingOpAllowed(userId, toolName, key);
  args.confirmed = allowed; // 由服务端决定
  return { args: args, key: key };
}

/**
 * 运行 Agent 循环
 *
 * @param {number} userId - 用户ID
 * @param {string} userMessage - 用户消息
 * @param {object} context - 上下文信息
 * @param {Array} context.conversationHistory - 对话历史
 * @param {number|null} context.currentEmailId - 当前查看的邮件ID
 * @param {Array} context.recentEmails - 最近邮件列表
 * @param {number} context.unreadCount - 未读邮件数
 * @param {Function} context.replyFn - 回复函数（用于发送进度提示）
 * @returns {Promise<{type: string, content: string, askUser?: Object}>}
 *   type: 'text' 普通回复 | 'ask_user' 已向用户提问（content 为纯文本问题，askUser 为结构化数据）
 */
async function runAgentLoop(userId, userMessage, context) {
  const aiConfig = await getAiConfig(userId);
  if (!aiConfig) {
    return { type: 'text', content: '未配置AI，无法使用智能助理功能。请在设置中配置AI。', references: [] };
  }

  // 检索个人知识库记忆，自动注入档案、关联联系人、事项与资料
  let kbInit = { promptText: '', references: [] };
  try {
    const histText = (context.conversationHistory || [])
      .slice(-4)
      .map((m) => (m.role === 'user' ? '用户' : '助手') + '：' + String(m.content || '').slice(0, 200))
      .join('\n');
    kbInit = await retrieveKnowledgeContext(userId, {
      queryText: userMessage,
      dialogText: histText,
      currentEmailId: context.currentEmailId || null,
    }, {
      useLlmRerank: false,
      maxItems: 6,
      includeProfile: true,
    });
  } catch (kbErr) {
    console.error('Agent加载知识库失败:', kbErr.message);
  }

  const usedReferences = [];
  const refKeys = new Set();
  const pushReferences = (refs) => {
    if (!Array.isArray(refs)) return;
    for (const r of refs) {
      if (r && r.key && !refKeys.has(r.key)) {
        refKeys.add(r.key);
        usedReferences.push({
          key: r.key,
          module: r.module,
          moduleLabel: r.moduleLabel,
          id: r.id,
          title: r.title,
          snippet: r.snippet,
          sourceEmailId: r.sourceEmailId || null,
        });
      }
    }
  };
  pushReferences(kbInit.references);

  const systemPrompt = buildSystemPrompt({
    ...context,
    knowledgePromptText: kbInit.promptText || '',
  });

  // 危险操作确认门控：只有本轮用户消息本身是明确确认用语时，才允许执行上一轮待确认的操作；
  // 否则清空待确认集合（用户已转移话题或拒绝）
  const userConfirmed = isExplicitConfirmation(userMessage);
  if (!userConfirmed) {
    clearPendingDangerousOps(userId);
  }

  const messages = [
    { role: 'system', content: systemPrompt }
  ];

  // 添加对话历史
  if (context.conversationHistory && context.conversationHistory.length > 0) {
    for (const msg of context.conversationHistory) {
      messages.push({ role: msg.role, content: msg.content });
    }
  }

  // 添加当前用户消息
  messages.push({ role: 'user', content: userMessage });

  for (let iteration = 0; iteration < MAX_AGENT_ITERATIONS; iteration++) {
    context.signal?.throwIfAborted();
    if (context.onResponseStart) await context.onResponseStart();
    let response;
    try {
      response = await fetch(aiConfig.baseUrl + '/v1/chat/completions', {
        method: 'POST',
      signal: context.signal,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + aiConfig.apiKey
        },
        body: JSON.stringify({
          model: aiConfig.model,
          messages: messages,
          tools: TOOLS,
          temperature: 0.3,
          max_tokens: 2000,
          stream: !!context.onDelta
        })
      });
    } catch (err) {
      if (context.signal?.aborted || context.onDelta) throw err;
      console.error('Agent API调用失败:', err.message);
      return { type: 'text', content: 'AI服务暂时不可用，请稍后再试。' };
    }

    if (!response.ok) {
      const errorText = await response.text().catch(function () { return ''; });
      console.error('Agent API返回错误:', response.status, errorText);

      // 如果是 function calling 不支持的错误，回退到普通对话
      if (response.status === 400 && errorText.indexOf('function') !== -1) {
        return await runFallbackChat(aiConfig, messages, context);
      }

      return { type: 'text', content: 'AI服务暂时不可用，请稍后再试。' };
    }

    let assistantMessage;
    try {
      assistantMessage = await readAgentCompletion(response, context.onDelta);
    } catch (err) {
      if (context.signal?.aborted || context.onDelta) throw err;
      console.error('Agent API响应解析失败:', err.message);
      return { type: 'text', content: 'AI服务响应异常，请稍后再试。' };
    }

    if (!assistantMessage) {
      return { type: 'text', content: 'AI服务返回异常，请稍后再试。' };
    }

    // 将助手消息加入对话
    messages.push(assistantMessage);

    // 检查是否有工具调用
    if (assistantMessage.tool_calls && assistantMessage.tool_calls.length > 0) {
      for (const toolCall of assistantMessage.tool_calls) {
        context.signal?.throwIfAborted();
        const toolName = toolCall.function.name;
        let toolArgs;
        try {
          toolArgs = JSON.parse(toolCall.function.arguments);
        } catch (e) {
          toolArgs = {};
        }

        // 危险操作：confirmed 以服务端判定为准，覆盖 LLM 传入值（提示注入防护）
        let dangerousKey = null;
        if (DANGEROUS_TOOLS.indexOf(toolName) !== -1 && TOOL_HANDLERS[toolName]) {
          const gated = await gateDangerousTool(userId, toolName, toolArgs, userConfirmed);
          toolArgs = gated.args;
          dangerousKey = gated.key;
        }

        // 发送进度提示
        if (context.replyFn) {
          const toolDesc = getToolDescription(toolName);
          await context.replyFn('正在执行：' + toolDesc + '...').catch(function () {});
        }

        // 工具开始事件（Web 端用于展示执行过程）
        if (context.onToolStart) {
          try {
            await context.onToolStart({
              id: toolCall.id,
              name: toolName,
              label: getToolDescription(toolName),
              arguments: toolArgs
            });
          } catch (err) {}
        }

        context.signal?.throwIfAborted();
        // 执行工具
        const handler = TOOL_HANDLERS[toolName];
        let result;
        if (handler) {
          try {
            result = await handler(userId, toolArgs);
          } catch (err) {
            result = { success: false, error: '工具执行错误：' + err.message };
          }
          // 维护待确认集合：被要求确认则记录，执行成功则移除
          if (dangerousKey !== null) {
            if (result && result.needs_confirmation) {
              rememberPendingOp(userId, toolName, dangerousKey);
            } else if (result && result.success) {
              forgetPendingOp(userId, toolName, dangerousKey);
            }
          }
        } else {
          result = { success: false, error: '未知工具：' + toolName };
        }

        // 工具结束事件（Web 端用于展示执行结果）
        if (context.onToolResult) {
          try {
            await context.onToolResult({
              id: toolCall.id,
              name: toolName,
              label: getToolDescription(toolName),
              success: !(result && result.success === false),
              needsConfirmation: !!(result && result.needs_confirmation),
              summary: summarizeToolResult(result),
              description: describeToolResult(toolName, result),
              askUser: toolName === 'ask_user' && result && result.success ? result : null
            });
          } catch (err) {}
        }

        // 收集工具命中的知识库引用
        if (toolName === 'smart_reply_email' && result && Array.isArray(result.references)) {
          pushReferences(result.references);
          result = { ...result };
          delete result.references;
        } else if ((toolName === 'search_knowledge' || toolName === 'get_contact_profile') && result && Array.isArray(result.items)) {
          pushReferences(result.items);
        }

        // ask_user：问题已送达用户，本轮到此为止，等待用户下一条消息再继续
        if (toolName === 'ask_user' && result && result.success) {
          return { type: 'ask_user', content: result.text, askUser: result, references: usedReferences };
        }

        // 将工具结果喂回AI
        messages.push({
          role: 'tool',
          tool_call_id: toolCall.id,
          content: JSON.stringify(result)
        });
      }
      // 继续循环，让AI决定下一步
    } else {
      // 没有工具调用 - AI已完成回复
      const finalReply = assistantMessage.content || '';
      return { type: 'text', content: finalReply, references: usedReferences };
    }
  }

  // 达到最大迭代次数
  return { type: 'text', content: '任务较为复杂，已达到最大执行步数。如需继续，请提供更具体的指令。', references: usedReferences };
}

/**
 * 回退到普通对话（当 function calling 不可用时）
 */
async function runFallbackChat(aiConfig, messages, context = {}) {
  try {
    // 移除 tools 参数，使用普通对话
    const plainMessages = messages.map(function (m) {
      // 移除 tool_calls 和 tool_call_id 等字段
      return { role: m.role, content: m.content || '' };
    }).filter(function (m) {
      return m.role !== 'tool';
    });

    const response = await fetch(aiConfig.baseUrl + '/v1/chat/completions', {
      method: 'POST',
      signal: context.signal,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + aiConfig.apiKey
      },
      body: JSON.stringify({
        model: aiConfig.model,
        messages: plainMessages,
        temperature: 0.3,
        max_tokens: 2000,
        stream: !!context.onDelta
      })
    });

    if (!response.ok) {
      return { type: 'text', content: 'AI服务暂时不可用，请使用指令操作。回复「帮助」查看指令列表。' };
    }

    const message = await readAgentCompletion(response, context.onDelta);
    const content = message?.content || '';
    return { type: 'text', content: content.trim() || '抱歉，我暂时无法处理你的请求。' };
  } catch (err) {
    if (context.signal?.aborted || context.onDelta) throw err;
    return { type: 'text', content: 'AI服务暂时不可用，请使用指令操作。回复「帮助」查看指令列表。' };
  }
}

function describeToolResult(tool, result) {
  if (!result) return '';
  if (typeof result === 'string') return result.slice(0, 240);
  if (tool === 'smart_reply_email' && result.success) return '已生成回复建议';
  if (result.needs_confirmation) return result.message || '';
  if (result.error || result.message) {
    const message = String(result.error || result.message);
    return message.length > 240 ? message.slice(0, 240) + '…' : message;
  }
  if (result.success === false) return '工具未能完成操作';

  switch (tool) {
    case 'view_latest_emails': return `已读取 ${result.count} 封最新邮件`;
    case 'view_email_detail': return '已读取邮件详情';
    case 'view_email_original': return '已读取邮件原文';
    case 'search_emails': return `找到 ${result.total} 封匹配邮件`;
    case 'analyze_email': return '已生成邮件分析';
    case 'get_email_summary': return `已整理今日 ${result.total} 封邮件`;
    case 'get_unread_count': return `有 ${result.count} 封未读邮件`;
    case 'get_system_status': return `共有 ${result.total} 封邮件，其中 ${result.unread} 封未读`;
    case 'search_contacts': return `找到 ${result.contacts.length} 位联系人`;
    case 'get_current_datetime': return `${result.date} ${result.time} ${result.weekday}`;
    case 'calculate': return `计算结果为 ${result.result}`;
    case 'get_weather': return `${result.city} · ${result.weather} · ${result.temperature}`;
    case 'web_search': return `找到 ${result.results.length} 条搜索结果`;
    case 'list_reminders': return `有 ${result.reminders.length} 项待执行的提醒`;
    case 'search_knowledge': return `找到 ${result.count} 条知识库记录`;
    case 'get_contact_profile': return `找到 ${result.contacts.length} 位联系人画像`;
    default: return '已返回结果';
  }
}

// 保留原始结果的预览，供展开详情时查看。
function summarizeToolResult(result) {
  if (result === null || result === undefined) return '';
  try {
    var text = typeof result === 'string' ? result : JSON.stringify(result);
    return text.length > 800 ? text.slice(0, 800) + '…' : text;
  } catch (err) {
    return '';
  }
}

/**
 * 获取工具的中文描述（用于进度提示）
 */
function getToolDescription(toolName) {
  const descMap = {
    'view_latest_emails': '查看最新邮件',
    'view_email_detail': '查看邮件详情',
    'view_email_original': '查看邮件原文',
    'search_emails': '搜索邮件',
    'mark_email_read': '标记邮件已读',
    'delete_email': '删除邮件',
    'send_email': '发送邮件',
    'forward_email': '转发邮件',
    'smart_reply_email': '生成AI回复',
    'analyze_email': '分析邮件',
    'get_email_summary': '获取邮件摘要',
    'get_unread_count': '查询未读数量',
    'get_system_status': '查询系统状态',
    'search_contacts': '搜索联系人',
    'get_current_datetime': '查询时间',
    'calculate': '计算',
    'get_weather': '查询天气',
    'web_search': '搜索网页',
    'set_reminder': '设置提醒',
    'list_reminders': '查看提醒列表',
    'delete_reminder': '删除提醒',
    'search_knowledge': '检索个人知识库',
    'get_contact_profile': '查看联系人画像',
    'save_knowledge': '写入个人知识库',
    'ask_user': '向用户提问'
  };
  return descMap[toolName] || toolName;
}

// ====== 提醒检查器 ======

/**
 * 检查并发送到期的提醒
 * @param {Function} replyFn - 回复函数 (userId, text) => Promise
 */
async function checkAndSendReminders(replyFn) {
  try {
    const [reminders] = await pool.query(
      'SELECT r.id, r.user_id, r.content, r.remind_at FROM agent_reminders r WHERE r.is_sent = 0 AND r.remind_at <= NOW()'
    );

    for (const reminder of reminders) {
      try {
        // 发送提醒
        await replyFn(reminder.user_id, '⏰ 提醒：' + reminder.content);

        // 标记为已发送
        await pool.query(
          'UPDATE agent_reminders SET is_sent = 1 WHERE id = ?',
          [reminder.id]
        );
      } catch (err) {
        console.error('发送提醒失败, ID:', reminder.id, err.message);
      }
    }
  } catch (err) {
    if (err.code !== 'ER_NO_SUCH_TABLE') {
      console.error('检查提醒失败:', err.message);
    }
  }
}

// 定时检查提醒（每30秒）
let reminderCheckTimer = null;

function startReminderChecker(replyFn) {
  if (reminderCheckTimer) return;

  console.log('Agent提醒检查器已启动');
  // 立即检查一次
  checkAndSendReminders(replyFn).catch(function () {});
  // 每30秒检查一次
  reminderCheckTimer = setInterval(function () {
    checkAndSendReminders(replyFn).catch(function () {});
  }, 30 * 1000);
}

function stopReminderChecker() {
  if (reminderCheckTimer) {
    clearInterval(reminderCheckTimer);
    reminderCheckTimer = null;
  }
}

// ====== 数据库初始化 ======

/**
 * 初始化提醒表（如果不存在）
 */
async function initReminderTable() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS agent_reminders (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        content TEXT NOT NULL,
        remind_at DATETIME NOT NULL,
        is_sent TINYINT(1) DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_user_sent (user_id, is_sent),
        INDEX idx_remind_at (remind_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
    console.log('agent_reminders 表已就绪');
  } catch (err) {
    console.error('创建 agent_reminders 表失败:', err.message);
  }
}

module.exports = {
  runAgentLoop,
  getAiConfig,
  callAiApi,
  TOOLS,
  TOOL_HANDLERS,
  startReminderChecker,
  stopReminderChecker,
  initReminderTable,
  // 危险操作确认门控（供测试 / 企微机器人复用）
  isExplicitConfirmation,
  dangerousOpKey,
  gateDangerousTool,
  clearPendingDangerousOps
};
