/**
 * 增量 AI 自动学习与溯源回滚引擎
 *
 * 覆盖四大核心职责：
 * 1. 全渠道异步增量学习队列（已发邮件、收件箱来信、写信/全局/企微对话、文档与附件）
 * 2. 零 Token 噪音邮件预筛（验证码、退信、系统通知、退订营销邮件直接跳过）
 * 3. 结构化提炼、三重去重合并、手写字段/锁定记录严格保护
 * 4. 完整变更溯源（kb_change_logs）、一键撤销回滚（revertChangeLog）与 WebSocket 实时通知
 *
 * 模块依赖严格单向：仅依赖 config/database、utils/encryption、utils/netGuard、utils/wsServer、utils/documentParser
 */

const crypto = require('crypto');
const { pool } = require('../config/database');
const { decrypt } = require('../utils/encryption');
const { assertPublicHttpUrl } = require('../utils/netGuard');
const { sendToUser } = require('./wsServer');
const { extractTextFromBuffer, chunkDocumentText } = require('../utils/documentParser');
const { FifoQueue, buildUndoStack } = require('../utils/ds');

// 单用户显式 FIFO 串行任务队列，避免同一用户并发任务在查重→写入窗口内产生竞态
const userQueues = new Map(); // userId -> { queue: FifoQueue, running: boolean }

function drainUserQueue(userId, state) {
  if (state.running) return;
  const next = state.queue.dequeue();
  if (!next) {
    userQueues.delete(userId);
    return;
  }

  state.running = true;
  Promise.resolve()
    .then(() => next.taskFn())
    .then(
      (res) => next.resolve(res),
      (err) => next.reject(err)
    )
    .finally(() => {
      state.running = false;
      drainUserQueue(userId, state);
    });
}

function enqueueUserTask(userId, taskFn, label = 'learn_task') {
  let state = userQueues.get(userId);
  if (!state) {
    state = { queue: new FifoQueue(), running: false };
    userQueues.set(userId, state);
  }

  return new Promise((resolve, reject) => {
    state.queue.enqueue({ label, taskFn, resolve, reject });
    drainUserQueue(userId, state);
  });
}

function getQueueStatus(userId) {
  const state = userQueues.get(userId);
  if (!state) return { running: false, pendingCount: 0, nextTasks: [] };
  return {
    running: !!state.running,
    pendingCount: state.queue.size + (state.running ? 1 : 0),
    nextTasks: state.queue.toArray(5).map((item) => item.label),
  };
}

function safeParseJson(val, fallback) {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'object') return val;
  if (typeof val === 'string') {
    try {
      return JSON.parse(val);
    } catch (e) {
      return fallback;
    }
  }
  return fallback;
}

function htmlToPlainText(html) {
  if (!html) return '';
  return String(html)
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function tokenizeBigram(text) {
  if (!text) return [];
  const str = String(text).replace(/[\s，。、；：！？.,;:!?()（）【】[\]]/g, '').toLowerCase();
  const tokens = [];
  for (let i = 0; i < str.length - 1; i++) {
    tokens.push(str.slice(i, i + 2));
  }
  for (let j = 0; j < str.length; j++) {
    tokens.push(str[j]);
  }
  return tokens;
}

function jaccardSimilarity(a, b) {
  const ta = tokenizeBigram(a);
  const tb = tokenizeBigram(b);
  if (ta.length === 0 || tb.length === 0) return 0;
  const mapA = {};
  const mapB = {};
  ta.forEach((t) => { mapA[t] = (mapA[t] || 0) + 1; });
  tb.forEach((t) => { mapB[t] = (mapB[t] || 0) + 1; });
  let inter = 0;
  Object.keys(mapA).forEach((k) => {
    if (mapB[k]) inter += Math.min(mapA[k], mapB[k]);
  });
  const union = ta.length + tb.length - inter;
  return union === 0 ? 0 : inter / union;
}

function uniqueStrArray(arr, limit = 20) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    const s = String(item == null ? '' : item).trim();
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
      if (out.length >= limit) break;
    }
  }
  return out;
}

function mergeStrArrays(oldArr, newArr, limit = 20) {
  return uniqueStrArray([...(Array.isArray(oldArr) ? oldArr : []), ...(Array.isArray(newArr) ? newArr : [])], limit);
}

function todayDateStr() {
  const d = new Date();
  const pad = (n) => (n < 10 ? '0' + n : '' + n);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * 读取用户知识库自动学习设置（默认全开启）
 */
async function getKnowledgeSettings(userId) {
  try {
    const [rows] = await pool.query(
      'SELECT auto_learn_enabled, learn_from_sent, learn_from_inbox, learn_from_chat FROM kb_settings WHERE user_id = ? LIMIT 1',
      [userId]
    );
    if (rows.length === 0) {
      return {
        auto_learn_enabled: true,
        learn_from_sent: true,
        learn_from_inbox: true,
        learn_from_chat: true,
      };
    }
    const r = rows[0];
    return {
      auto_learn_enabled: r.auto_learn_enabled === 1,
      learn_from_sent: r.learn_from_sent === 1,
      learn_from_inbox: r.learn_from_inbox === 1,
      learn_from_chat: r.learn_from_chat === 1,
    };
  } catch (err) {
    return {
      auto_learn_enabled: true,
      learn_from_sent: true,
      learn_from_inbox: true,
      learn_from_chat: true,
    };
  }
}

/**
 * 获取用户 AI 配置并做 SSRF 校验
 */
async function getUserAiConfig(userId) {
  try {
    const [configs] = await pool.query(
      'SELECT api_key_encrypted, encryption_iv, api_base_url, model FROM ai_configs WHERE user_id = ?',
      [userId]
    );
    if (configs.length === 0) return null;
    const cfg = configs[0];
    const baseUrl = cfg.api_base_url || 'https://api.deepseek.com';
    await assertPublicHttpUrl(baseUrl, 'AI API');
    return {
      apiKey: decrypt(cfg.api_key_encrypted, cfg.encryption_iv),
      baseUrl,
      model: cfg.model || 'deepseek-v4-flash',
    };
  } catch (err) {
    return null;
  }
}

/**
 * 通用非流式 AI JSON 调用（带 30s 超时 + reasoning_content 推理模型兜底）
 */
async function callAiJson(aiConfig, prompt, maxTokens = 2500) {
  if (!aiConfig) return null;
  await assertPublicHttpUrl(aiConfig.baseUrl, 'AI API');

  const response = await fetch(aiConfig.baseUrl + '/v1/chat/completions', {
    method: 'POST',
    signal: AbortSignal.timeout(30000),
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + aiConfig.apiKey,
    },
    body: JSON.stringify({
      model: aiConfig.model,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.1,
      max_tokens: maxTokens,
      stream: false,
    }),
  });

  if (!response.ok) {
    throw new Error('AI 调用失败: HTTP ' + response.status);
  }

  const data = await response.json();
  const msg = (data.choices && data.choices[0] && data.choices[0].message) || {};
  let aiText = (msg.content || '').trim();
  if (!aiText && msg.reasoning_content) {
    const match = msg.reasoning_content.match(/\{[\s\S]*\}/);
    if (match) aiText = match[0];
  }

  const codeMatch = aiText.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (codeMatch) aiText = codeMatch[1].trim();
  const start = aiText.indexOf('{');
  const end = aiText.lastIndexOf('}');
  if (start === -1 || end === -1) return null;

  return JSON.parse(aiText.slice(start, end + 1));
}

/**
 * 幂等标记已处理来源（防重复提取）
 * @returns {Promise<boolean>} true=首次标记成功；false=已处理过
 */
async function tryMarkSourceProcessed(userId, sourceKey) {
  if (!sourceKey) return true;
  const [res] = await pool.query(
    'INSERT IGNORE INTO kb_processed_sources (user_id, source_key) VALUES (?, ?)',
    [userId, String(sourceKey).slice(0, 190)]
  );
  return res.affectedRows > 0;
}

/**
 * 收件箱噪音邮件零 Token 预筛
 * @param {{from_email?: string, subject?: string, body_text?: string, body_html?: string}} email
 * @returns {boolean} true=应跳过，不消耗 AI Token
 */
function shouldSkipInboxEmail(email) {
  if (!email) return true;
  const from = String(email.from_email || '').toLowerCase();
  const subject = String(email.subject || '');
  const plainBody = (email.body_text ? String(email.body_text) : htmlToPlainText(email.body_html)).trim();

  // 空正文或同步占位符
  if (!plainBody || plainBody.length < 8) return true;
  if (plainBody.startsWith('[该邮件超过同步大小限制') || plainBody.startsWith('[该邮件超过')) return true;

  // 系统自动发件人
  if (/^(no-?reply|donotreply|do-not-reply|mailer-daemon|postmaster|bounce|notifications?|service|system)@/i.test(from) ||
      /\b(no-?reply|do-not-reply|mailer-daemon)\b/i.test(from)) {
    return true;
  }

  // 验证码 / 动态口令 / 密码重置类短邮件
  const combined = subject + '\n' + plainBody.slice(0, 600);
  if (/(验证码|动态码|校验码|安全码|verification code|one-time password|\botp\b|login code|reset your password|重置密码)/i.test(combined) &&
      plainBody.length < 900) {
    return true;
  }

  // 退订 / 营销推广群发邮件
  if (/(unsubscribe|点此退订|取消订阅|退订邮件|不再接收此类邮件|manage email preferences)/i.test(plainBody)) {
    return true;
  }

  return false;
}

function emitKnowledgeUpdated(userId, payload) {
  try {
    sendToUser(userId, {
      type: 'knowledge_updated',
      data: payload,
    });
  } catch (e) {
    // 推送失败不影响主流程
  }
}

async function insertChangeLog(userId, entry) {
  const [res] = await pool.query(
    `INSERT INTO kb_change_logs
     (user_id, target_type, target_id, target_title, action, summary, source_type, source_id, source_title, before_snapshot, after_snapshot)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      entry.targetType,
      entry.targetId || 0,
      String(entry.targetTitle || '').slice(0, 255),
      entry.action,
      String(entry.summary || '').slice(0, 500),
      entry.sourceType,
      entry.sourceId ? String(entry.sourceId).slice(0, 100) : null,
      entry.sourceTitle ? String(entry.sourceTitle).slice(0, 300) : null,
      entry.beforeSnapshot ? JSON.stringify(entry.beforeSnapshot) : null,
      entry.afterSnapshot ? JSON.stringify(entry.afterSnapshot) : null,
    ]
  );
  return res.insertId;
}

/**
 * 将 AI 提取的结构化记忆应用到五大模块（带手动锁定保护与变更溯源）
 */
async function applyExtractedKnowledge(userId, extracted, meta) {
  const added = [];
  const updated = [];
  if (!extracted || typeof extracted !== 'object') {
    return { added, updated };
  }

  const sourceType = meta.sourceType;
  const sourceId = meta.sourceId || null;
  const sourceTitle = meta.sourceTitle || '';
  const incrementInteraction = sourceType === 'sent_email' || sourceType === 'inbox_email';

  // 1. 个人档案 + 写作风格 + 常用语
  const profileUpd = extracted.profile_updates || {};
  const styleSig = extracted.style_signals || {};
  const newPhrases = Array.isArray(extracted.common_phrases) ? extracted.common_phrases : [];

  const hasProfileChange =
    Object.values(profileUpd).some((v) => v && String(v).trim()) ||
    (styleSig && (styleSig.tone || styleSig.greeting || styleSig.closing || (Array.isArray(styleSig.habits) && styleSig.habits.length > 0))) ||
    newPhrases.length > 0;

  if (hasProfileChange) {
    const [pRows] = await pool.query('SELECT * FROM kb_profiles WHERE user_id = ? LIMIT 1', [userId]);
    const existing = pRows.length > 0 ? pRows[0] : null;
    const beforeSnap = existing ? { ...existing } : null;

    const manualFields = safeParseJson(existing && existing.manual_fields, []);
    const manualSet = new Set(Array.isArray(manualFields) ? manualFields : []);

    const nextProfile = {
      name: existing ? existing.name : null,
      title: existing ? existing.title : null,
      company: existing ? existing.company : null,
      department: existing ? existing.department : null,
      contact_info: existing ? existing.contact_info : null,
      other_info: existing ? existing.other_info : null,
    };

    let changedFields = [];
    ['name', 'title', 'company', 'department', 'contact_info', 'other_info'].forEach((f) => {
      const val = profileUpd[f] ? String(profileUpd[f]).trim() : '';
      if (val && !manualSet.has(f) && !nextProfile[f]) {
        nextProfile[f] = val.slice(0, f === 'other_info' ? 2000 : f === 'contact_info' ? 300 : 150);
        changedFields.push(f);
      }
    });

    // 合并写作风格画像（仅从已发邮件或用户明确表达中学习）
    let learnedStyle = safeParseJson(existing && existing.learned_style, null) || {};
    let styleChanged = false;
    if (styleSig && typeof styleSig === 'object') {
      if (styleSig.tone && String(styleSig.tone).trim()) {
        learnedStyle.tone = String(styleSig.tone).trim().slice(0, 60);
        styleChanged = true;
      }
      if (styleSig.greeting && String(styleSig.greeting).trim()) {
        learnedStyle.greeting = String(styleSig.greeting).trim().slice(0, 80);
        styleChanged = true;
      }
      if (styleSig.closing && String(styleSig.closing).trim()) {
        learnedStyle.closing = String(styleSig.closing).trim().slice(0, 80);
        styleChanged = true;
      }
      if (Array.isArray(styleSig.habits) && styleSig.habits.length > 0) {
        learnedStyle.habits = mergeStrArrays(learnedStyle.habits, styleSig.habits, 10);
        styleChanged = true;
      }
      if (styleChanged) {
        learnedStyle.updated_at = new Date().toISOString();
      }
    }

    // 合并常用语
    const oldPhrases = safeParseJson(existing && existing.common_phrases, []);
    const mergedPhrases = Array.isArray(oldPhrases) ? [...oldPhrases] : [];
    let phrasesAdded = 0;
    for (const ph of newPhrases) {
      if (!ph || !ph.content) continue;
      const content = String(ph.content).trim();
      const title = String(ph.title || content.slice(0, 18)).trim().slice(0, 80);
      if (!content || content.length < 4) continue;
      const dup = mergedPhrases.some((o) => o.content === content || (o.title === title && jaccardSimilarity(o.content, content) > 0.7));
      if (!dup) {
        mergedPhrases.push({
          id: 'auto_' + crypto.randomUUID().slice(0, 8),
          title,
          content: content.slice(0, 800),
          scene: String(ph.scene || '通用').trim().slice(0, 40),
          source: 'auto',
        });
        phrasesAdded++;
      }
    }

    if (changedFields.length > 0 || styleChanged || phrasesAdded > 0) {
      if (existing) {
        await pool.query(
          `UPDATE kb_profiles
           SET name = ?, title = ?, company = ?, department = ?, contact_info = ?, other_info = ?, learned_style = ?, common_phrases = ?
           WHERE user_id = ?`,
          [
            nextProfile.name,
            nextProfile.title,
            nextProfile.company,
            nextProfile.department,
            nextProfile.contact_info,
            nextProfile.other_info,
            Object.keys(learnedStyle).length > 0 ? JSON.stringify(learnedStyle) : null,
            JSON.stringify(mergedPhrases.slice(0, 40)),
            userId,
          ]
        );
      } else {
        await pool.query(
          `INSERT INTO kb_profiles
           (user_id, name, title, company, department, contact_info, other_info, learned_style, common_phrases, manual_fields)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            userId,
            nextProfile.name,
            nextProfile.title,
            nextProfile.company,
            nextProfile.department,
            nextProfile.contact_info,
            nextProfile.other_info,
            Object.keys(learnedStyle).length > 0 ? JSON.stringify(learnedStyle) : null,
            JSON.stringify(mergedPhrases.slice(0, 40)),
            JSON.stringify([]),
          ]
        );
      }

      const [afterRows] = await pool.query('SELECT * FROM kb_profiles WHERE user_id = ? LIMIT 1', [userId]);
      const summaryParts = [];
      if (changedFields.length > 0) summaryParts.push('补全个人字段');
      if (styleChanged) summaryParts.push('更新写作风格画像');
      if (phrasesAdded > 0) summaryParts.push(`新增 ${phrasesAdded} 条常用语`);
      const summaryText = summaryParts.join('、');

      await insertChangeLog(userId, {
        targetType: 'profile',
        targetId: userId,
        targetTitle: '我的档案与风格',
        action: existing ? 'update' : 'create',
        summary: summaryText,
        sourceType,
        sourceId,
        sourceTitle,
        beforeSnapshot: beforeSnap,
        afterSnapshot: afterRows[0] || null,
      });

      const entryInfo = { module: 'profile', id: userId, title: '我的档案与风格', summary: summaryText };
      if (existing) updated.push(entryInfo);
      else added.push(entryInfo);
    }
  }

  // 2. 联系人画像
  const contacts = Array.isArray(extracted.contacts) ? extracted.contacts : [];
  for (const c of contacts) {
    if (!c) continue;
    const email = String(c.email || '').trim().toLowerCase();
    const name = String(c.name || '').trim().slice(0, 100);
    if (!email && !name) continue;

    let existing = null;
    if (email) {
      const [rows] = await pool.query(
        'SELECT * FROM kb_contacts WHERE user_id = ? AND LOWER(email) = ? LIMIT 1',
        [userId, email]
      );
      if (rows.length > 0) existing = rows[0];
    }
    if (!existing && name) {
      const [rows] = await pool.query(
        'SELECT * FROM kb_contacts WHERE user_id = ? AND name = ? LIMIT 1',
        [userId, name]
      );
      if (rows.length > 0) existing = rows[0];
    }

    const newSummary = String(c.summary || '').trim();
    if (!existing) {
      const [ins] = await pool.query(
        `INSERT INTO kb_contacts
         (user_id, email, name, company, title, relationship, preferred_address, communication_pref, ai_summary, tags, source, manual_locked, interaction_count, last_interacted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'auto', 0, ?, ?)`,
        [
          userId,
          email.slice(0, 255),
          name || (email ? email.split('@')[0] : ''),
          c.company ? String(c.company).trim().slice(0, 200) : null,
          c.title ? String(c.title).trim().slice(0, 150) : null,
          c.relationship ? String(c.relationship).trim().slice(0, 100) : null,
          c.preferred_address ? String(c.preferred_address).trim().slice(0, 100) : null,
          c.communication_pref ? String(c.communication_pref).trim().slice(0, 1000) : null,
          newSummary || null,
          JSON.stringify(uniqueStrArray(c.tags || [], 10)),
          incrementInteraction ? 1 : 0,
          incrementInteraction ? new Date() : null,
        ]
      );
      const [afterRows] = await pool.query('SELECT * FROM kb_contacts WHERE id = ?', [ins.insertId]);
      const displayTitle = (name || email) + (name && email ? ` (${email})` : '');
      await insertChangeLog(userId, {
        targetType: 'contact',
        targetId: ins.insertId,
        targetTitle: displayTitle,
        action: 'create',
        summary: '新增联系人画像：' + (newSummary || c.relationship || displayTitle).slice(0, 180),
        sourceType,
        sourceId,
        sourceTitle,
        beforeSnapshot: null,
        afterSnapshot: afterRows[0] || null,
      });
      added.push({ module: 'contact', id: ins.insertId, title: displayTitle, summary: newSummary });
    } else {
      const beforeSnap = { ...existing };
      const locked = existing.manual_locked === 1;

      const oldAiSummary = String(existing.ai_summary || '').trim();
      let mergedAiSummary = oldAiSummary;
      if (newSummary && newSummary !== oldAiSummary && !oldAiSummary.includes(newSummary)) {
        mergedAiSummary = oldAiSummary ? (oldAiSummary + '\n' + newSummary).slice(0, 3000) : newSummary;
      }

      const nextEmail = locked ? existing.email : (existing.email || email).slice(0, 255);
      const nextName = locked ? existing.name : (existing.name || name).slice(0, 100);
      const nextCompany = locked ? existing.company : (c.company ? String(c.company).trim().slice(0, 200) : existing.company);
      const nextTitle = locked ? existing.title : (c.title ? String(c.title).trim().slice(0, 150) : existing.title);
      const nextRel = locked ? existing.relationship : (c.relationship ? String(c.relationship).trim().slice(0, 100) : existing.relationship);
      const nextPrefAddr = locked ? existing.preferred_address : (c.preferred_address ? String(c.preferred_address).trim().slice(0, 100) : existing.preferred_address);
      const nextCommPref = locked ? existing.communication_pref : (c.communication_pref ? String(c.communication_pref).trim().slice(0, 1000) : existing.communication_pref);
      const nextTags = mergeStrArrays(safeParseJson(existing.tags, []), c.tags || [], 12);
      const nextSource = existing.source === 'manual' ? 'hybrid' : existing.source;
      const nextCount = incrementInteraction ? (existing.interaction_count || 0) + 1 : (existing.interaction_count || 0);
      const nextLastAt = incrementInteraction ? new Date() : existing.last_interacted_at;

      const hasSubstantiveUpdate =
        mergedAiSummary !== oldAiSummary ||
        nextCompany !== existing.company ||
        nextTitle !== existing.title ||
        nextRel !== existing.relationship ||
        nextPrefAddr !== existing.preferred_address ||
        nextCommPref !== existing.communication_pref;

      await pool.query(
        `UPDATE kb_contacts
         SET email = ?, name = ?, company = ?, title = ?, relationship = ?, preferred_address = ?,
             communication_pref = ?, ai_summary = ?, tags = ?, source = ?, interaction_count = ?, last_interacted_at = ?
         WHERE id = ? AND user_id = ?`,
        [
          nextEmail,
          nextName,
          nextCompany,
          nextTitle,
          nextRel,
          nextPrefAddr,
          nextCommPref,
          mergedAiSummary || null,
          JSON.stringify(nextTags),
          nextSource,
          nextCount,
          nextLastAt,
          existing.id,
          userId,
        ]
      );

      if (hasSubstantiveUpdate) {
        const [afterRows] = await pool.query('SELECT * FROM kb_contacts WHERE id = ?', [existing.id]);
        const displayTitle = (nextName || nextEmail) + (nextName && nextEmail ? ` (${nextEmail})` : '');
        await insertChangeLog(userId, {
          targetType: 'contact',
          targetId: existing.id,
          targetTitle: displayTitle,
          action: 'update',
          summary: '更新联系人画像：' + (newSummary || c.relationship || '补充往来信息').slice(0, 180),
          sourceType,
          sourceId,
          sourceTitle,
          beforeSnapshot: beforeSnap,
          afterSnapshot: afterRows[0] || null,
        });
        updated.push({ module: 'contact', id: existing.id, title: displayTitle, summary: newSummary });
      }
    }
  }

  // 3. 事项与主题脉络（三重去重：match_topic_id -> topic_key -> Jaccard >= 0.45）
  const topics = Array.isArray(extracted.topics) ? extracted.topics : [];
  if (topics.length > 0) {
    const [existingTopics] = await pool.query(
      'SELECT * FROM kb_topics WHERE user_id = ? ORDER BY last_activity_at DESC',
      [userId]
    );
    const topicById = new Map(existingTopics.map((t) => [t.id, t]));

    for (const tp of topics) {
      if (!tp || !tp.title || !tp.summary) continue;
      const title = String(tp.title).trim().slice(0, 200);
      const summary = String(tp.summary).trim();
      const topicKey = tp.topic_key ? String(tp.topic_key).trim().slice(0, 150) : null;
      const validStatus = ['active', 'pending', 'archived'].includes(tp.status) ? tp.status : 'active';
      const commitments = uniqueStrArray(tp.commitments || [], 12);
      const relatedEmails = uniqueStrArray((tp.related_emails || []).map((e) => String(e).toLowerCase()), 15);
      const tags = uniqueStrArray(tp.tags || [], 10);
      const timelineEvent = tp.timeline_event
        ? {
            date: todayDateStr(),
            event: String(tp.timeline_event).trim().slice(0, 300),
            source_type: sourceType,
          }
        : null;

      let matched = null;
      if (tp.match_topic_id && topicById.has(Number(tp.match_topic_id))) {
        matched = topicById.get(Number(tp.match_topic_id));
      }
      if (!matched && topicKey) {
        matched = existingTopics.find((t) => t.topic_key && t.topic_key.toLowerCase() === topicKey.toLowerCase()) || null;
      }
      if (!matched) {
        let bestScore = 0;
        for (const cand of existingTopics) {
          const sim = jaccardSimilarity(title + ' ' + summary, cand.title + ' ' + cand.summary);
          if (sim > bestScore) {
            bestScore = sim;
            matched = cand;
          }
        }
        if (bestScore < 0.45) matched = null;
      }

      if (!matched) {
        const timeline = timelineEvent ? [timelineEvent] : [];
        const [ins] = await pool.query(
          `INSERT INTO kb_topics
           (user_id, topic_key, title, status, summary, commitments, related_emails, timeline, tags, source, manual_locked, last_activity_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'auto', 0, NOW())`,
          [
            userId,
            topicKey,
            title,
            validStatus,
            summary,
            JSON.stringify(commitments),
            JSON.stringify(relatedEmails),
            JSON.stringify(timeline),
            JSON.stringify(tags),
          ]
        );
        const [afterRows] = await pool.query('SELECT * FROM kb_topics WHERE id = ?', [ins.insertId]);
        if (afterRows[0]) {
          existingTopics.unshift(afterRows[0]);
          topicById.set(ins.insertId, afterRows[0]);
        }
        await insertChangeLog(userId, {
          targetType: 'topic',
          targetId: ins.insertId,
          targetTitle: title,
          action: 'create',
          summary: '新建事项脉络：' + summary.slice(0, 180),
          sourceType,
          sourceId,
          sourceTitle,
          beforeSnapshot: null,
          afterSnapshot: afterRows[0] || null,
        });
        added.push({ module: 'topic', id: ins.insertId, title, summary });
      } else {
        const beforeSnap = { ...matched };
        const locked = matched.manual_locked === 1;
        const oldCommitments = safeParseJson(matched.commitments, []);
        const oldEmails = safeParseJson(matched.related_emails, []);
        const oldTimeline = safeParseJson(matched.timeline, []);
        const oldTags = safeParseJson(matched.tags, []);

        const nextCommitments = mergeStrArrays(oldCommitments, commitments, 15);
        const nextEmails = mergeStrArrays(oldEmails, relatedEmails, 20);
        const nextTags = mergeStrArrays(oldTags, tags, 12);
        const nextTimeline = Array.isArray(oldTimeline) ? [...oldTimeline] : [];
        if (timelineEvent && !nextTimeline.some((ev) => ev.event === timelineEvent.event && ev.date === timelineEvent.date)) {
          nextTimeline.push(timelineEvent);
        }
        const trimmedTimeline = nextTimeline.slice(-20);

        let nextSummary = matched.summary;
        if (!locked && summary && summary !== matched.summary && !matched.summary.includes(summary)) {
          nextSummary = (matched.summary + '\n[' + todayDateStr() + '] ' + summary).slice(0, 3500);
        }
        const nextStatus = locked ? matched.status : validStatus;
        const nextTitle = locked ? matched.title : (matched.title || title);
        const nextSource = matched.source === 'manual' ? 'hybrid' : matched.source;

        await pool.query(
          `UPDATE kb_topics
           SET title = ?, status = ?, summary = ?, commitments = ?, related_emails = ?, timeline = ?, tags = ?, source = ?, last_activity_at = NOW()
           WHERE id = ? AND user_id = ?`,
          [
            nextTitle,
            nextStatus,
            nextSummary,
            JSON.stringify(nextCommitments),
            JSON.stringify(nextEmails),
            JSON.stringify(trimmedTimeline),
            JSON.stringify(nextTags),
            nextSource,
            matched.id,
            userId,
          ]
        );

        const [afterRows] = await pool.query('SELECT * FROM kb_topics WHERE id = ?', [matched.id]);
        await insertChangeLog(userId, {
          targetType: 'topic',
          targetId: matched.id,
          targetTitle: nextTitle,
          action: 'update',
          summary: '推进事项进展：' + (timelineEvent ? timelineEvent.event : summary).slice(0, 180),
          sourceType,
          sourceId,
          sourceTitle,
          beforeSnapshot: beforeSnap,
          afterSnapshot: afterRows[0] || null,
        });
        updated.push({ module: 'topic', id: matched.id, title: nextTitle, summary });
      }
    }
  }

  if (added.length > 0 || updated.length > 0) {
    emitKnowledgeUpdated(userId, {
      sourceType,
      addedCount: added.length,
      updatedCount: updated.length,
      items: [...added, ...updated].slice(0, 6),
    });
  }

  return { added, updated };
}

/**
 * 加载用户现有联系人与活跃事项摘要（用于辅助 LLM 精准判重）
 */
async function loadExistingContextForExtraction(userId) {
  const [contacts] = await pool.query(
    'SELECT id, name, email, relationship FROM kb_contacts WHERE user_id = ? ORDER BY updated_at DESC LIMIT 40',
    [userId]
  );
  const [topics] = await pool.query(
    "SELECT id, topic_key, title, status, summary FROM kb_topics WHERE user_id = ? AND status != 'archived' ORDER BY last_activity_at DESC LIMIT 40",
    [userId]
  );

  const contactsText = contacts.length > 0
    ? contacts.map((c) => `ID:${c.id} | ${c.name || ''}${c.email ? ` <${c.email}>` : ''}${c.relationship ? ` | ${c.relationship}` : ''}`).join('\n')
    : '（暂无）';
  const topicsText = topics.length > 0
    ? topics.map((t) => `ID:${t.id} | [${t.status}] ${t.title} | ${String(t.summary || '').slice(0, 60)}`).join('\n')
    : '（暂无）';

  return { contactsText, topicsText };
}

function buildExtractionSchemaHint(contactsText, topicsText) {
  return `【已有联系人画像】
${contactsText}

【已有活跃事项脉络】
${topicsText}

请输出 JSON（不要用 markdown 代码块），所有数组没有内容时返回空数组：
{
  "profile_updates": { "name": "", "title": "", "company": "", "department": "", "contact_info": "", "other_info": "" },
  "style_signals": { "tone": "", "greeting": "", "closing": "", "habits": [] },
  "common_phrases": [{ "title": "短标题", "content": "可复用的好表达", "scene": "感谢/汇报/邀请/催办/通用" }],
  "contacts": [{ "email": "", "name": "", "company": "", "title": "", "relationship": "", "preferred_address": "", "communication_pref": "", "summary": "长期可复用的往来特征", "tags": [] }],
  "topics": [{ "match_topic_id": null, "topic_key": "简短英文或中文唯一主题标识", "title": "事项标题", "status": "active/pending/archived", "summary": "事项进展概要", "commitments": ["待办或约定"], "related_emails": ["相关人邮箱"], "timeline_event": "本次时间线事件一句话", "tags": [] }]
}`;
}

/**
 * 处理一批已发送邮件的增量学习
 */
async function processSentEmailsBatch(userId, { logIds = [], batchId = null }) {
  const settings = await getKnowledgeSettings(userId);
  if (!settings.auto_learn_enabled || !settings.learn_from_sent) return { skipped: true };

  let rows = [];
  if (batchId) {
    const [bRows] = await pool.query(
      'SELECT * FROM email_logs WHERE user_id = ? AND batch_id = ? AND status = ? ORDER BY id ASC LIMIT 20',
      [userId, batchId, 'success']
    );
    rows = bRows;
  } else if (Array.isArray(logIds) && logIds.length > 0) {
    const [lRows] = await pool.query(
      'SELECT * FROM email_logs WHERE user_id = ? AND id IN (?) AND status = ? ORDER BY id ASC',
      [userId, logIds, 'success']
    );
    rows = lRows;
  }

  if (rows.length === 0) return { skipped: true };

  // 跳过转发、API 自动发信、节日祝福
  const first = rows[0];
  if (first.is_forward === 1 || first.source === 'api' || String(first.subject || '').startsWith('【节日祝福】')) {
    return { skipped: true };
  }

  const sourceKey = batchId ? `sent_batch:${batchId}` : `sent_log:${first.id}`;
  const isNew = await tryMarkSourceProcessed(userId, sourceKey);
  if (!isNew) return { skipped: true };

  const aiConfig = await getUserAiConfig(userId);
  if (!aiConfig) return { skipped: true };

  const recipientList = uniqueStrArray(
    rows.flatMap((r) => [r.to_email, r.cc_email].filter(Boolean).join(',').split(',').map((s) => s.trim())),
    15
  );
  const plainBody = (first.body_text ? String(first.body_text) : htmlToPlainText(first.body_html)).trim();
  if (!plainBody || plainBody.startsWith('[该邮件超过')) return { skipped: true };

  const { contactsText, topicsText } = await loadExistingContextForExtraction(userId);
  const prompt = `你是个人邮件知识提炼助手。下面是用户【亲手发出】的一封邮件，请从中提炼值得长期记住的知识：
1. 发件人（用户本人）的个人身份信息、写作风格特征（语气、常用开头问候、落款、行文习惯）与可复用的好表达（common_phrases）；
2. 收件人画像（邮箱、姓名、公司、职位、关系、惯用称呼、沟通要点）；
3. 持续跟进的事项/项目脉络及承诺待办（如有明确 match_topic_id 请填写已有事项 ID）。
注意：不要提取毫无长期价值的寒暄，宁缺毋滥。

【已发邮件】
发件人：${first.from_email || ''}
收件人：${recipientList.join(', ')}
主题：${first.subject || '(无主题)'}
正文：
${plainBody.slice(0, 3500)}

${buildExtractionSchemaHint(contactsText, topicsText)}`;

  const extracted = await callAiJson(aiConfig, prompt);
  if (!extracted) return { skipped: false, added: [], updated: [] };

  return applyExtractedKnowledge(userId, extracted, {
    sourceType: 'sent_email',
    sourceId: String(first.id),
    sourceTitle: `已发邮件：${first.subject || '(无主题)'}`,
  });
}

/**
 * 处理直接发送（如 Agent send_email）的已发邮件学习
 */
async function processDirectSentEmail(userId, { to, subject, body }) {
  const settings = await getKnowledgeSettings(userId);
  if (!settings.auto_learn_enabled || !settings.learn_from_sent) return { skipped: true };

  const aiConfig = await getUserAiConfig(userId);
  if (!aiConfig) return { skipped: true };

  const plainBody = htmlToPlainText(body);
  if (!plainBody) return { skipped: true };

  const { contactsText, topicsText } = await loadExistingContextForExtraction(userId);
  const prompt = `你是个人邮件知识提炼助手。下面是用户通过私人助理发出的一封邮件，请从中提炼值得长期记住的联系人信息、事项进展与写作风格偏好（宁缺毋滥）：

【已发邮件】
收件人：${to || ''}
主题：${subject || '(无主题)'}
正文：
${plainBody.slice(0, 3000)}

${buildExtractionSchemaHint(contactsText, topicsText)}`;

  const extracted = await callAiJson(aiConfig, prompt);
  if (!extracted) return { skipped: false, added: [], updated: [] };

  return applyExtractedKnowledge(userId, extracted, {
    sourceType: 'sent_email',
    sourceId: 'agent_' + Date.now(),
    sourceTitle: `助理代发：${subject || '(无主题)'}`,
  });
}

/**
 * 处理收件箱新来信的增量学习（先过零 Token 噪音预筛）
 */
async function processInboxEmailsBatch(userId, emailIds) {
  const settings = await getKnowledgeSettings(userId);
  if (!settings.auto_learn_enabled || !settings.learn_from_inbox) return { skipped: true };

  const targetIds = Array.isArray(emailIds) ? emailIds.slice(-5) : [];
  if (targetIds.length === 0) return { skipped: true };

  const [emails] = await pool.query(
    'SELECT id, message_id, from_email, from_name, to_email, cc_email, subject, body_text, body_html FROM inbox_emails WHERE user_id = ? AND id IN (?) ORDER BY id ASC',
    [userId, targetIds]
  );

  if (emails.length === 0) return { skipped: true };
  const aiConfig = await getUserAiConfig(userId);
  if (!aiConfig) return { skipped: true };

  for (const email of emails) {
    if (shouldSkipInboxEmail(email)) continue;
    const sourceKey = `inbox_email:${email.id}`;
    const isNew = await tryMarkSourceProcessed(userId, sourceKey);
    if (!isNew) continue;

    const plainBody = (email.body_text ? String(email.body_text) : htmlToPlainText(email.body_html)).trim();
    const { contactsText, topicsText } = await loadExistingContextForExtraction(userId);

    const prompt = `你是个人邮件知识提炼助手。下面是用户【收到】的一封外部来信。
请从中提炼：
1. 发件人及关联人的联系人画像（邮箱、姓名、公司、职位、诉求或沟通特征）；
2. 涉及的项目/合作/审批/事务事项脉络与待办要求；
注意：外部来信**不要**写入用户的 profile_updates 或 style_signals（那只反映对方，不代表用户本人）。只提取事实性联系人与事项信息，宁缺毋滥。

【收件箱来信】
发件人：${email.from_name ? `${email.from_name} <${email.from_email || ''}>` : (email.from_email || '')}
收件人：${email.to_email || ''}
主题：${email.subject || '(无主题)'}
正文：
${plainBody.slice(0, 3500)}

${buildExtractionSchemaHint(contactsText, topicsText)}`;

    try {
      const extracted = await callAiJson(aiConfig, prompt);
      if (extracted) {
        // 严格屏蔽外部来信修改用户本人档案与风格
        extracted.profile_updates = {};
        extracted.style_signals = {};
        extracted.common_phrases = [];
        await applyExtractedKnowledge(userId, extracted, {
          sourceType: 'inbox_email',
          sourceId: String(email.id),
          sourceTitle: `来信：${email.subject || '(无主题)'}`,
        });
      }
    } catch (err) {
      console.error(`[Knowledge] 提取收件箱邮件 ${email.id} 失败:`, err.message);
    }
  }
}

/**
 * 从 AI 对话中提取长期知识记忆（写信助手 / 全局助手 / 企业微信助理共用）
 */
async function doLearnFromConversation(userId, messages, sourceType = 'compose_chat') {
  const settings = await getKnowledgeSettings(userId);
  if (!settings.auto_learn_enabled || !settings.learn_from_chat) {
    return { added: [], updated: [], summary: '', skipped: true };
  }

  if (!Array.isArray(messages) || messages.length < 2) {
    return { added: [], updated: [], summary: '', skipped: true };
  }

  const aiConfig = await getUserAiConfig(userId);
  if (!aiConfig) {
    return { added: [], updated: [], summary: '', skipped: true };
  }

  const dialogLines = [];
  for (const msg of messages.slice(-16)) {
    if (msg.role === 'user' || msg.role === 'assistant') {
      const text = htmlToPlainText(msg.content || '');
      if (text) {
        dialogLines.push((msg.role === 'user' ? '用户' : '助手') + '：' + text.slice(0, 800));
      }
    }
  }
  if (dialogLines.length < 2) {
    return { added: [], updated: [], summary: '', skipped: true };
  }

  const dialogText = dialogLines.join('\n\n').slice(0, 4500);
  const dialogHash = crypto.createHash('md5').update(sourceType + '|' + dialogText).digest('hex');
  const isNew = await tryMarkSourceProcessed(userId, `chat:${dialogHash}`);
  if (!isNew) {
    return { added: [], updated: [], summary: '', skipped: true };
  }

  const { contactsText, topicsText } = await loadExistingContextForExtraction(userId);
  const prompt = `你是个人邮件知识提炼助手。请分析下面用户与 AI 助手的对话，**只提取用户在对话中明确透露的长期有效事实、偏好、联系人关系或持续事项**。
不要提取助手自己编造的内容，也不要提取仅针对当前一封邮件的临时性一次性信息。如果没有值得长期记住的新信息，全部返回空数组/空字符串。

【对话内容】
${dialogText}

${buildExtractionSchemaHint(contactsText, topicsText)}`;

  const extracted = await callAiJson(aiConfig, prompt);
  if (!extracted) {
    return { added: [], updated: [], summary: '', skipped: false };
  }

  const res = await applyExtractedKnowledge(userId, extracted, {
    sourceType,
    sourceId: dialogHash.slice(0, 12),
    sourceTitle: sourceType === 'wecom_chat' ? '企业微信助理对话' : sourceType === 'agent_chat' ? '全局 AI 助手对话' : '写信助手对话',
  });

  const totalCount = res.added.length + res.updated.length;
  const summary = totalCount > 0 ? `已自动沉淀 ${totalCount} 项知识记忆` : '';
  return { added: res.added, updated: res.updated, summary, skipped: false };
}

/**
 * 解析文档/邮件附件 Buffer，可选调用 AI 提炼摘要和要点后存入 kb_documents
 */
async function ingestDocumentBuffer(userId, options) {
  const {
    buffer,
    filename,
    size,
    sourceType = 'upload',
    sourceEmailId = null,
    docType = 'upload',
    title: customTitle,
    tags: customTags,
  } = options;

  const { text } = await extractTextFromBuffer(buffer, filename);
  const chunks = chunkDocumentText(text);

  let docTitle = customTitle ? String(customTitle).trim() : String(filename || '未命名文档').replace(/\.[^.]+$/, '');
  let summary = text.slice(0, 240).replace(/\s+/g, ' ') + (text.length > 240 ? '...' : '');
  let keyPoints = [];
  let tags = Array.isArray(customTags) ? uniqueStrArray(customTags, 10) : [];

  const aiConfig = await getUserAiConfig(userId);
  if (aiConfig) {
    try {
      const prompt = `请阅读以下文档内容，为其提炼简明标题、200字以内核心摘要、3-6条关键要点和2-4个标签。
请直接输出 JSON（不要用 markdown 代码块）：
{"title": "简明文档标题", "summary": "核心摘要", "key_points": ["要点1", "要点2"], "tags": ["标签1", "标签2"]}

文件名：${filename || ''}
正文节选：
${text.slice(0, 5000)}`;

      const aiRes = await callAiJson(aiConfig, prompt, 1500);
      if (aiRes) {
        if (!customTitle && aiRes.title) docTitle = String(aiRes.title).trim().slice(0, 255);
        if (aiRes.summary) summary = String(aiRes.summary).trim().slice(0, 1000);
        if (Array.isArray(aiRes.key_points)) keyPoints = uniqueStrArray(aiRes.key_points, 8);
        if (Array.isArray(aiRes.tags)) tags = mergeStrArrays(tags, aiRes.tags, 10);
      }
    } catch (e) {
      // AI 摘要失败时使用基础文本摘要兜底，不影响文档入库
    }
  }

  return enqueueUserTask(userId, async () => {
    const [ins] = await pool.query(
      `INSERT INTO kb_documents
       (user_id, title, doc_type, file_name, file_size, summary, key_points, content, chunks, tags, source_email_id, source, manual_locked)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      [
        userId,
        docTitle.slice(0, 255),
        docType,
        filename ? String(filename).slice(0, 255) : null,
        Number(size) || buffer.length,
        summary,
        JSON.stringify(keyPoints),
        text,
        JSON.stringify(chunks),
        JSON.stringify(tags),
        sourceEmailId || null,
        sourceType === 'attachment' ? 'auto' : 'manual',
      ]
    );

    const [afterRows] = await pool.query('SELECT * FROM kb_documents WHERE id = ?', [ins.insertId]);
    await insertChangeLog(userId, {
      targetType: 'document',
      targetId: ins.insertId,
      targetTitle: docTitle,
      action: 'create',
      summary: `${sourceType === 'attachment' ? '解析邮件附件' : '上传文档'}入库：${docTitle}（共 ${chunks.length} 个片段）`,
      sourceType: sourceType === 'attachment' ? 'attachment' : 'upload',
      sourceId: sourceEmailId ? String(sourceEmailId) : String(ins.insertId),
      sourceTitle: filename || docTitle,
      beforeSnapshot: null,
      afterSnapshot: afterRows[0] || null,
    });

    emitKnowledgeUpdated(userId, {
      sourceType: sourceType === 'attachment' ? 'attachment' : 'upload',
      addedCount: 1,
      updatedCount: 0,
      items: [{ module: 'document', id: ins.insertId, title: docTitle, summary }],
    });

    return afterRows[0];
  });
}

/**
 * 供 Agent save_knowledge 工具直接按用户口头指令写入知识库
 */
async function saveExplicitKnowledgeFromAgent(userId, payload) {
  const targetType = payload && payload.target_type;
  return enqueueUserTask(userId, async () => {
    if (targetType === 'contact') {
      return applyExtractedKnowledge(userId, {
        contacts: [{
          email: payload.email || '',
          name: payload.name || payload.title || '',
          company: payload.company || '',
          title: payload.job_title || '',
          relationship: payload.relationship || '',
          preferred_address: payload.preferred_address || '',
          communication_pref: payload.communication_pref || payload.content || '',
          summary: payload.summary || payload.content || '',
          tags: payload.tags || [],
        }],
      }, {
        sourceType: 'agent_chat',
        sourceId: 'explicit_' + Date.now(),
        sourceTitle: '助理对话指令记录',
      });
    }

    if (targetType === 'topic') {
      return applyExtractedKnowledge(userId, {
        topics: [{
          topic_key: payload.topic_key || payload.title,
          title: payload.title || '未命名事项',
          status: payload.status || 'active',
          summary: payload.summary || payload.content || '',
          commitments: Array.isArray(payload.commitments) ? payload.commitments : [],
          related_emails: Array.isArray(payload.related_emails) ? payload.related_emails : (payload.email ? [payload.email] : []),
          timeline_event: payload.timeline_event || payload.content || payload.summary || '',
          tags: payload.tags || [],
        }],
      }, {
        sourceType: 'agent_chat',
        sourceId: 'explicit_' + Date.now(),
        sourceTitle: '助理对话指令记录',
      });
    }

    if (targetType === 'phrase') {
      return applyExtractedKnowledge(userId, {
        common_phrases: [{
          title: payload.title || '常用表达',
          content: payload.content || payload.summary || '',
          scene: payload.scene || '通用',
        }],
      }, {
        sourceType: 'agent_chat',
        sourceId: 'explicit_' + Date.now(),
        sourceTitle: '助理对话指令记录',
      });
    }

    // 默认存入参考资料 kb_documents
    const docTitle = String(payload.title || '对话记录资料').trim().slice(0, 255);
    const docContent = String(payload.content || payload.summary || '').trim();
    const chunks = chunkDocumentText(docContent);
    const [ins] = await pool.query(
      `INSERT INTO kb_documents
       (user_id, title, doc_type, summary, key_points, content, chunks, tags, source, manual_locked)
       VALUES (?, ?, 'note', ?, ?, ?, ?, ?, 'manual', 1)`,
      [
        userId,
        docTitle,
        docContent.slice(0, 240),
        JSON.stringify([]),
        docContent,
        JSON.stringify(chunks),
        JSON.stringify(uniqueStrArray(payload.tags || [], 10)),
      ]
    );
    const [afterRows] = await pool.query('SELECT * FROM kb_documents WHERE id = ?', [ins.insertId]);
    await insertChangeLog(userId, {
      targetType: 'document',
      targetId: ins.insertId,
      targetTitle: docTitle,
      action: 'create',
      summary: '通过 AI 助理指令创建参考资料：' + docTitle,
      sourceType: 'agent_chat',
      sourceId: String(ins.insertId),
      sourceTitle: '助理对话指令记录',
      beforeSnapshot: null,
      afterSnapshot: afterRows[0] || null,
    });
    emitKnowledgeUpdated(userId, {
      sourceType: 'agent_chat',
      addedCount: 1,
      updatedCount: 0,
      items: [{ module: 'document', id: ins.insertId, title: docTitle, summary: docContent.slice(0, 140) }],
    });
    return { added: [{ module: 'document', id: ins.insertId, title: docTitle }], updated: [] };
  });
}

/**
 * 一键撤销回滚指定 AI 学习变更记录
 */
async function revertChangeLog(userId, logId) {
  return enqueueUserTask(userId, async () => {
    const [rows] = await pool.query(
      'SELECT * FROM kb_change_logs WHERE id = ? AND user_id = ? LIMIT 1',
      [logId, userId]
    );
    if (rows.length === 0) {
      const err = new Error('变更记录不存在');
      err.statusCode = 404;
      throw err;
    }
    const log = rows[0];
    if (log.reverted === 1) {
      const err = new Error('该变更已撤销过');
      err.statusCode = 400;
      throw err;
    }
    if (log.source_type === 'legacy_migration') {
      const err = new Error('系统启动迁移记录不支持批量撤销，请直接在对应模块编辑或删除');
      err.statusCode = 400;
      throw err;
    }

    const before = safeParseJson(log.before_snapshot, null);
    const targetType = log.target_type;
    const targetId = log.target_id;

    if (targetType === 'profile') {
      if (log.action === 'create') {
        await pool.query('DELETE FROM kb_profiles WHERE user_id = ?', [userId]);
      } else if (before) {
        await pool.query(
          `UPDATE kb_profiles
           SET name = ?, title = ?, company = ?, department = ?, contact_info = ?,
               signature_html = ?, default_tone = ?, default_language = ?, use_honorific = ?,
               other_info = ?, learned_style = ?, common_phrases = ?, manual_fields = ?
           WHERE user_id = ?`,
          [
            before.name || null,
            before.title || null,
            before.company || null,
            before.department || null,
            before.contact_info || null,
            before.signature_html || null,
            before.default_tone || null,
            before.default_language || '中文',
            before.use_honorific === undefined || before.use_honorific === null ? 1 : before.use_honorific,
            before.other_info || null,
            before.learned_style ? JSON.stringify(safeParseJson(before.learned_style, before.learned_style)) : null,
            JSON.stringify(safeParseJson(before.common_phrases, [])),
            JSON.stringify(safeParseJson(before.manual_fields, [])),
            userId,
          ]
        );
      }
    } else if (targetType === 'contact') {
      if (log.action === 'create') {
        await pool.query('DELETE FROM kb_contacts WHERE id = ? AND user_id = ?', [targetId, userId]);
      } else if (before) {
        const [exist] = await pool.query('SELECT id FROM kb_contacts WHERE id = ? AND user_id = ?', [targetId, userId]);
        if (exist.length > 0) {
          await pool.query(
            `UPDATE kb_contacts
             SET email = ?, name = ?, company = ?, title = ?, relationship = ?, preferred_address = ?,
                 communication_pref = ?, manual_notes = ?, ai_summary = ?, tags = ?, source = ?,
                 manual_locked = ?, interaction_count = ?, last_interacted_at = ?
             WHERE id = ? AND user_id = ?`,
            [
              before.email || '',
              before.name || '',
              before.company || null,
              before.title || null,
              before.relationship || null,
              before.preferred_address || null,
              before.communication_pref || null,
              before.manual_notes || null,
              before.ai_summary || null,
              JSON.stringify(safeParseJson(before.tags, [])),
              before.source || 'manual',
              before.manual_locked ? 1 : 0,
              before.interaction_count || 0,
              before.last_interacted_at ? new Date(before.last_interacted_at) : null,
              targetId,
              userId,
            ]
          );
        } else {
          await pool.query(
            `INSERT INTO kb_contacts
             (id, user_id, email, name, company, title, relationship, preferred_address, communication_pref, manual_notes, ai_summary, tags, source, manual_locked, interaction_count, last_interacted_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              targetId,
              userId,
              before.email || '',
              before.name || '',
              before.company || null,
              before.title || null,
              before.relationship || null,
              before.preferred_address || null,
              before.communication_pref || null,
              before.manual_notes || null,
              before.ai_summary || null,
              JSON.stringify(safeParseJson(before.tags, [])),
              before.source || 'manual',
              before.manual_locked ? 1 : 0,
              before.interaction_count || 0,
              before.last_interacted_at ? new Date(before.last_interacted_at) : null,
            ]
          );
        }
      }
    } else if (targetType === 'topic') {
      if (log.action === 'create') {
        await pool.query('DELETE FROM kb_topics WHERE id = ? AND user_id = ?', [targetId, userId]);
      } else if (before) {
        const [exist] = await pool.query('SELECT id FROM kb_topics WHERE id = ? AND user_id = ?', [targetId, userId]);
        if (exist.length > 0) {
          await pool.query(
            `UPDATE kb_topics
             SET topic_key = ?, title = ?, status = ?, summary = ?, commitments = ?, related_emails = ?,
                 timeline = ?, tags = ?, source = ?, manual_locked = ?, last_activity_at = ?
             WHERE id = ? AND user_id = ?`,
            [
              before.topic_key || null,
              before.title || '',
              before.status || 'active',
              before.summary || '',
              JSON.stringify(safeParseJson(before.commitments, [])),
              JSON.stringify(safeParseJson(before.related_emails, [])),
              JSON.stringify(safeParseJson(before.timeline, [])),
              JSON.stringify(safeParseJson(before.tags, [])),
              before.source || 'manual',
              before.manual_locked ? 1 : 0,
              before.last_activity_at ? new Date(before.last_activity_at) : new Date(),
              targetId,
              userId,
            ]
          );
        } else {
          await pool.query(
            `INSERT INTO kb_topics
             (id, user_id, topic_key, title, status, summary, commitments, related_emails, timeline, tags, source, manual_locked, last_activity_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              targetId,
              userId,
              before.topic_key || null,
              before.title || '',
              before.status || 'active',
              before.summary || '',
              JSON.stringify(safeParseJson(before.commitments, [])),
              JSON.stringify(safeParseJson(before.related_emails, [])),
              JSON.stringify(safeParseJson(before.timeline, [])),
              JSON.stringify(safeParseJson(before.tags, [])),
              before.source || 'manual',
              before.manual_locked ? 1 : 0,
              before.last_activity_at ? new Date(before.last_activity_at) : new Date(),
            ]
          );
        }
      }
    } else if (targetType === 'document') {
      if (log.action === 'create') {
        await pool.query('DELETE FROM kb_documents WHERE id = ? AND user_id = ?', [targetId, userId]);
      } else if (before) {
        await pool.query(
          `UPDATE kb_documents
           SET title = ?, doc_type = ?, summary = ?, key_points = ?, content = ?, chunks = ?, tags = ?, manual_locked = ?
           WHERE id = ? AND user_id = ?`,
          [
            before.title || '',
            before.doc_type || 'note',
            before.summary || null,
            JSON.stringify(safeParseJson(before.key_points, [])),
            before.content || '',
            JSON.stringify(safeParseJson(before.chunks, [])),
            JSON.stringify(safeParseJson(before.tags, [])),
            before.manual_locked ? 1 : 0,
            targetId,
            userId,
          ]
        );
      }
    }

    await pool.query(
      'UPDATE kb_change_logs SET reverted = 1, reverted_at = NOW() WHERE id = ? AND user_id = ?',
      [logId, userId]
    );

    emitKnowledgeUpdated(userId, {
      sourceType: 'revert',
      addedCount: 0,
      updatedCount: 1,
      items: [{ module: targetType, id: targetId, title: log.target_title, summary: '已撤销变更' }],
    });

    return { success: true, logId };
  });
}

// ====== 异步入队对外接口 ======

function enqueueSentEmailLearning(userId, opts) {
  return enqueueUserTask(userId, () => processSentEmailsBatch(userId, opts), 'sent_email').catch((err) => {
    console.error(`[Knowledge] 用户 ${userId} 已发邮件学习失败:`, err.message);
  });
}

function enqueueDirectSentEmailLearning(userId, mailData) {
  return enqueueUserTask(userId, () => processDirectSentEmail(userId, mailData), 'direct_sent').catch((err) => {
    console.error(`[Knowledge] 用户 ${userId} 直发邮件学习失败:`, err.message);
  });
}

function enqueueInboxEmailsLearning(userId, emailIds) {
  return enqueueUserTask(userId, () => processInboxEmailsBatch(userId, emailIds), 'inbox_email').catch((err) => {
    console.error(`[Knowledge] 用户 ${userId} 收件箱学习失败:`, err.message);
  });
}

function learnFromConversation(userId, messages, sourceType = 'compose_chat') {
  return enqueueUserTask(userId, () => doLearnFromConversation(userId, messages, sourceType), sourceType);
}

/**
 * 构建当前用户可撤销变更记录的 LIFO 撤销栈（最新可撤销项位于栈顶）
 */
async function getUndoStack(userId, limit = 50) {
  const safeLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 50));
  const [rows] = await pool.query(
    `SELECT id, target_type, target_id, target_title, action, source_type, reverted, created_at
     FROM kb_change_logs
     WHERE user_id = ? AND reverted = 0 AND source_type <> 'legacy_migration'
     ORDER BY created_at DESC, id DESC
     LIMIT ?`,
    [userId, safeLimit]
  );
  const stack = buildUndoStack(rows);
  // 导出顺序：从栈顶（最新）到栈底（较早）
  const items = [];
  while (!stack.isEmpty()) {
    items.push(stack.pop());
  }
  return {
    total: items.length,
    top: items[0] || null,
    items,
  };
}

function enqueueConversationLearning(userId, messages, sourceType = 'agent_chat') {
  return learnFromConversation(userId, messages, sourceType).catch((err) => {
    console.error(`[Knowledge] 用户 ${userId} 对话学习失败 (${sourceType}):`, err.message);
  });
}

module.exports = {
  getQueueStatus,
  getKnowledgeSettings,
  shouldSkipInboxEmail,
  enqueueSentEmailLearning,
  enqueueDirectSentEmailLearning,
  enqueueInboxEmailsLearning,
  learnFromConversation,
  enqueueConversationLearning,
  ingestDocumentBuffer,
  saveExplicitKnowledgeFromAgent,
  revertChangeLog,
  getUndoStack,
};
