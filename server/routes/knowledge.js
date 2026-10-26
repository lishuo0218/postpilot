const express = require('express');
const crypto = require('crypto');
const { pool } = require('../config/database');
const { authMiddleware } = require('../middleware/auth');

const router = express.Router();

router.use(authMiddleware);

// 笔记分类白名单
const ALLOWED_CATEGORIES = ['个人身份', '收件人关系', '写作偏好', '常用语', '其他'];

// 规范化分类：不在白名单内则归为"其他"
function normalizeCategory(cat) {
  if (ALLOWED_CATEGORIES.indexOf(cat) === -1) return '其他';
  return cat;
}

// 规范化 tags：返回字符串数组
function normalizeTags(tags) {
  if (!tags) return [];
  if (Array.isArray(tags)) {
    return tags.map(function (t) { return String(t).trim(); }).filter(function (t) { return t; });
  }
  if (typeof tags === 'string') {
    try {
      var parsed = JSON.parse(tags);
      if (Array.isArray(parsed)) return parsed.map(function (t) { return String(t).trim(); }).filter(function (t) { return t; });
    } catch (e) {}
    // 按逗号分隔
    return tags.split(',').map(function (t) { return t.trim(); }).filter(function (t) { return t; });
  }
  return [];
}

// ====== 个人档案 ======

// 获取个人档案
router.get('/profile', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT name, title, company, department, signature_html, default_tone, default_language, use_honorific, other_info, updated_at FROM ai_user_profile WHERE user_id = ?',
      [req.user.id]
    );

    if (rows.length === 0) {
      return res.json({
        profile: {
          name: '', title: '', company: '', department: '',
          signature_html: '', default_tone: '', default_language: '中文',
          use_honorific: 1, other_info: ''
        }
      });
    }

    var profile = rows[0];
    profile.use_honorific = profile.use_honorific === 1;
    res.json({ profile: profile });
  } catch (err) {
    console.error('获取个人档案失败:', err);
    res.status(500).json({ error: '获取个人档案失败' });
  }
});

// 保存个人档案（新增或更新）
router.put('/profile', async (req, res) => {
  try {
    const { name, title, company, department, signature_html, default_tone, default_language, use_honorific, other_info } = req.body;

    // 服务端字段硬化：截断长度、规范类型，不依赖前端 maxLength（超长会导致 MySQL 报错 500）
    function clampStr(v, max) {
      if (v == null) return null;
      var s = String(v).trim();
      if (!s) return null;
      return s.length > max ? s.substring(0, max) : s;
    }

    const honorificVal = use_honorific ? 1 : 0;

    await pool.query(
      `INSERT INTO ai_user_profile (user_id, name, title, company, department, signature_html, default_tone, default_language, use_honorific, other_info)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
       name = VALUES(name), title = VALUES(title), company = VALUES(company), department = VALUES(department),
       signature_html = VALUES(signature_html), default_tone = VALUES(default_tone), default_language = VALUES(default_language),
       use_honorific = VALUES(use_honorific), other_info = VALUES(other_info)`,
      [
        req.user.id,
        clampStr(name, 50),
        clampStr(title, 100),
        clampStr(company, 100),
        clampStr(department, 100),
        clampStr(signature_html, 10000),
        clampStr(default_tone, 50),
        clampStr(default_language, 20) || '中文',
        honorificVal,
        clampStr(other_info, 2000)
      ]
    );

    res.json({ message: '个人档案已保存' });
  } catch (err) {
    console.error('保存个人档案失败:', err);
    res.status(500).json({ error: '保存个人档案失败' });
  }
});

// ====== 知识库笔记 CRUD ======

// 获取笔记列表（支持按分类/关键词筛选）
router.get('/notes', async (req, res) => {
  try {
    const category = req.query.category;
    const keyword = req.query.keyword ? String(req.query.keyword).substring(0, 100) : null;

    let sql = 'SELECT id, title, content, category, tags, source, created_at, updated_at FROM ai_knowledge_notes WHERE user_id = ?';
    const params = [req.user.id];

    if (category && category !== '全部') {
      sql += ' AND category = ?';
      params.push(normalizeCategory(category));
    }

    if (keyword) {
      // 转义 LIKE 通配符，避免用户输入 %/_ 改变匹配语义
      const safeKw = keyword.replace(/[\\%_]/g, function (m) { return '\\' + m; });
      sql += " AND (title LIKE ? OR content LIKE ?) ESCAPE '\\\\'";
      const kw = '%' + safeKw + '%';
      params.push(kw, kw);
    }

    sql += ' ORDER BY updated_at DESC';

    const [notes] = await pool.query(sql, params);

    // 解析 tags JSON
    notes.forEach(function (n) {
      if (n.tags && typeof n.tags === 'string') {
        try { n.tags = JSON.parse(n.tags); } catch (e) { n.tags = []; }
      } else if (n.tags === null) {
        n.tags = [];
      }
      n.source = n.source === 'auto' ? 'auto' : 'manual';
    });

    res.json({ notes: notes });
  } catch (err) {
    console.error('获取笔记列表失败:', err);
    res.status(500).json({ error: '获取笔记列表失败' });
  }
});

// 获取笔记分类计数（轻量 SQL 聚合，避免前端拉全量笔记统计）
router.get('/counts', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT category, source, COUNT(*) AS cnt FROM ai_knowledge_notes WHERE user_id = ? GROUP BY category, source',
      [req.user.id]
    );
    const counts = { total: 0, auto: 0, byCategory: {} };
    rows.forEach(function (r) {
      const c = Number(r.cnt) || 0;
      counts.total += c;
      if (r.source === 'auto') counts.auto += c;
      counts.byCategory[r.category] = (counts.byCategory[r.category] || 0) + c;
    });
    res.json({ counts: counts });
  } catch (err) {
    console.error('获取笔记计数失败:', err);
    res.status(500).json({ error: '获取笔记计数失败' });
  }
});

// 创建笔记
router.post('/notes', async (req, res) => {
  try {
    const { title, content, category, tags } = req.body;

    if (!title || !title.trim()) {
      return res.status(400).json({ error: '标题不能为空' });
    }
    if (title.trim().length > 200) {
      return res.status(400).json({ error: '标题过长（最多200字符）' });
    }
    if (!content || !content.trim()) {
      return res.status(400).json({ error: '内容不能为空' });
    }
    if (content.trim().length > 50000) {
      return res.status(400).json({ error: '内容过长（最多50000字符）' });
    }

    const tagsArr = normalizeTags(tags);
    const [result] = await pool.query(
      'INSERT INTO ai_knowledge_notes (user_id, title, content, category, tags, source) VALUES (?, ?, ?, ?, ?, ?)',
      [req.user.id, title.trim(), content.trim(), normalizeCategory(category), JSON.stringify(tagsArr), 'manual']
    );

    res.json({ message: '笔记已创建', id: result.insertId });
  } catch (err) {
    console.error('创建笔记失败:', err);
    res.status(500).json({ error: '创建笔记失败' });
  }
});

// 更新笔记
router.put('/notes/:id', async (req, res) => {
  try {
    const noteId = req.params.id;
    const { title, content, category, tags } = req.body;

    if (!title || !title.trim()) {
      return res.status(400).json({ error: '标题不能为空' });
    }
    if (title.trim().length > 200) {
      return res.status(400).json({ error: '标题过长（最多200字符）' });
    }
    if (!content || !content.trim()) {
      return res.status(400).json({ error: '内容不能为空' });
    }
    if (content.trim().length > 50000) {
      return res.status(400).json({ error: '内容过长（最多50000字符）' });
    }

    const tagsArr = normalizeTags(tags);
    const [result] = await pool.query(
      'UPDATE ai_knowledge_notes SET title = ?, content = ?, category = ?, tags = ? WHERE id = ? AND user_id = ?',
      [title.trim(), content.trim(), normalizeCategory(category), JSON.stringify(tagsArr), noteId, req.user.id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: '笔记不存在' });
    }

    res.json({ message: '笔记已更新' });
  } catch (err) {
    console.error('更新笔记失败:', err);
    res.status(500).json({ error: '更新笔记失败' });
  }
});

// 删除笔记
router.delete('/notes/:id', async (req, res) => {
  try {
    const noteId = req.params.id;

    // 先清理该笔记关联的提取指纹记录，避免残留孤儿指纹（表外键为 ON DELETE SET NULL）
    await pool.query(
      'DELETE FROM ai_memory_extractions WHERE note_id = ? AND user_id = ?',
      [noteId, req.user.id]
    );

    const [result] = await pool.query(
      'DELETE FROM ai_knowledge_notes WHERE id = ? AND user_id = ?',
      [noteId, req.user.id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: '笔记不存在' });
    }

    res.json({ message: '笔记已删除' });
  } catch (err) {
    console.error('删除笔记失败:', err);
    res.status(500).json({ error: '删除笔记失败' });
  }
});

// ====== 内部工具函数（供 ai.js 调用） ======

// 计算信息指纹（基于标准化key，用于精确去重）
function makeFingerprint(userId, category, key) {
  // key 统一转小写、去首尾空格后再哈希，提升匹配稳定性
  var normalizedKey = String(key || '').trim().toLowerCase();
  return crypto.createHash('md5').update(userId + '|' + category + '|' + normalizedKey).digest('hex');
}

/**
 * 中文文本分词（按字符 bigram + 单字，用于 Jaccard 相似度）
 * 中文不像英文有天然空格分词，用字符级 bigram 是简单有效的方案
 */
function tokenize(text) {
  if (!text) return [];
  var str = String(text).replace(/[\s，。、；：！？.,;:!?]/g, '').toLowerCase();
  var tokens = [];
  // bigram
  for (var i = 0; i < str.length - 1; i++) {
    tokens.push(str.substring(i, i + 2));
  }
  // 单字也加入（短文本时 bigram 可能过少）
  for (var j = 0; j < str.length; j++) {
    tokens.push(str.charAt(j));
  }
  return tokens;
}

/**
 * 计算 Jaccard 相似度（0~1）
 */
function jaccardSimilarity(textA, textB) {
  var tokensA = tokenize(textA);
  var tokensB = tokenize(textB);
  if (tokensA.length === 0 || tokensB.length === 0) return 0;

  var setA = {};
  tokensA.forEach(function (t) { setA[t] = (setA[t] || 0) + 1; });
  var setB = {};
  tokensB.forEach(function (t) { setB[t] = (setB[t] || 0) + 1; });

  var intersection = 0;
  Object.keys(setA).forEach(function (k) {
    if (setB[k]) intersection += Math.min(setA[k], setB[k]);
  });

  var union = tokensA.length + tokensB.length - intersection;
  if (union === 0) return 0;
  return intersection / union;
}

/**
 * 加载用户个人档案（供 ai.js 注入 systemPrompt）
 */
async function loadUserProfile(userId) {
  try {
    const [rows] = await pool.query(
      'SELECT name, title, company, department, signature_html, default_tone, default_language, use_honorific, other_info FROM ai_user_profile WHERE user_id = ?',
      [userId]
    );
    if (rows.length === 0) return null;
    var p = rows[0];
    p.use_honorific = p.use_honorific === 1;
    return p;
  } catch (err) {
    console.error('加载个人档案失败:', err);
    return null;
  }
}

/**
 * 调用 AI 合并新旧两条记忆内容，生成更完整的描述
 */
async function mergeMemoriesWithAI(oldContent, newContent, aiConfig) {
  try {
    var mergePrompt = '你是信息合并助手。下面有两条关于同一主题的用户记忆信息，请将它们合并成一条更完整、更准确的描述。\n\n' +
      '要求：\n' +
      '1. 保留两条信息的所有有效内容，不要丢失信息\n' +
      '2. 如果有冲突，以新信息为准\n' +
      '3. 合并后的描述要简洁通顺，不要有冗余重复\n' +
      '4. 只返回合并后的文本，不要加任何解释或前缀\n\n' +
      '【旧记忆】\n' + oldContent + '\n\n' +
      '【新记忆】\n' + newContent;

    var response = await fetch(aiConfig.baseUrl + '/v1/chat/completions', {
      method: 'POST',
      signal: AbortSignal.timeout(30000), // 防上游挂起阻塞记忆保存流程
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + aiConfig.apiKey
      },
      body: JSON.stringify({
        model: aiConfig.model,
        messages: [{ role: 'user', content: mergePrompt }],
        temperature: 0.1,
        max_tokens: 2000,
        stream: false
      })
    });

    // 合并失败时的兜底：拼接保留新旧内容，绝不能用新内容覆盖旧记忆（会丢失历史信息）
    var fallbackMerged = oldContent + '\n' + newContent;

    if (!response.ok) {
      console.error('合并记忆AI调用失败:', response.status);
      return fallbackMerged;
    }

    var data = await response.json();
    var msg = (data.choices && data.choices[0] && data.choices[0].message) || {};
    // 优先取 content，为空则从 reasoning_content 提取（推理模型兜底）
    var merged = (msg.content || '').trim();
    if (!merged && msg.reasoning_content) {
      // 推理模型可能把结果放在思考内容里，取最后一行非空文本
      var lines = msg.reasoning_content.split(/\n/).map(function (l) { return l.trim(); }).filter(function (l) { return l; });
      if (lines.length > 0) merged = lines[lines.length - 1];
    }
    // 去掉可能的引号包裹
    if ((merged.startsWith('"') && merged.endsWith('"')) || (merged.startsWith('「') && merged.endsWith('」'))) {
      merged = merged.substring(1, merged.length - 1);
    }
    // 合并结果为空时同样走拼接兜底
    return merged || fallbackMerged;
  } catch (err) {
    console.error('合并记忆失败:', err.message);
    // 异常（含超时）时拼接保留新旧内容，避免旧记忆被覆盖丢失
    return oldContent + '\n' + newContent;
  }
}

/**
 * 调用 AI 根据笔记内容生成6字以内的短标题（一个词或短语）
 * 用于知识库笔记的快速检索标题
 * @param {string} content - 笔记内容
 * @param {object} aiConfig - { apiKey, baseUrl, model }
 * @returns {Promise<string>} 6字以内的短标题
 */
async function generateShortTitle(content, aiConfig) {
  try {
    var titlePrompt = '请为以下信息生成一个简短的标题，要求：\n' +
      '1. 必须是6个字以内的中文词或短语\n' +
      '2. 概括信息的核心主题（如"姓名"、"职位"、"与老王关系"、"写作语气"）\n' +
      '3. 直接输出标题本身，不要加任何解释、标点、引号、思考过程\n\n' +
      '信息内容：\n' + String(content || '').substring(0, 300);

    var response = await fetch(aiConfig.baseUrl + '/v1/chat/completions', {
      method: 'POST',
      signal: AbortSignal.timeout(30000), // 防上游挂起阻塞记忆保存流程
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + aiConfig.apiKey
      },
      body: JSON.stringify({
        model: aiConfig.model,
        messages: [{ role: 'user', content: titlePrompt }],
        temperature: 0.1,
        max_tokens: 800,
        stream: false
      })
    });

    if (!response.ok) {
      console.error('[短标题] AI调用失败:', response.status);
      return null;
    }

    var data = await response.json();

    var msg = (data.choices && data.choices[0] && data.choices[0].message) || {};
    // 优先取 content，为空则从 reasoning_content 里提取（推理模型的思考内容）
    var title = (msg.content || '').trim();

    if (!title && msg.reasoning_content) {
      // 推理模型可能把答案放在思考内容里，尝试提取引号内的内容或最后一行
      var reasoning = msg.reasoning_content;
      // 尝试匹配引号内的标题
      var quoteMatch = reasoning.match(/["""'「]([^"""'」]{1,6})["""'」]/);
      if (quoteMatch) {
        title = quoteMatch[1];
      } else {
        // 取思考内容的最后一行非空文本
        var lines = reasoning.split(/\n/).map(function (l) { return l.trim(); }).filter(function (l) { return l; });
        if (lines.length > 0) {
          title = lines[lines.length - 1].substring(0, 6);
        }
      }
    }

    // 去除可能的引号、句号等
    title = title.replace(/[""''「」【】《》。，,.!！?？\s]+/g, '');
    // 截取前6个字
    if (title.length > 6) title = title.substring(0, 6);
    return title || null;
  } catch (err) {
    console.error('[短标题] 异常:', err.message);
    return null;
  }
}

/**
 * AI 判断相关性：把所有笔记标题列表 + 对话内容 + 草稿上下文 发给AI，
 * 让AI判断哪些笔记与当前对话相关，返回相关笔记的ID列表
 * @param {number} userId
 * @param {object} context - { dialogText, recipients, cc, subject, body }
 *   - dialogText: 对话内容文本（用户最新消息+历史）
 *   - recipients/cc: 收件人/抄送数组
 *   - subject: 邮件主题
 *   - body: 邮件正文
 * @param {object} aiConfig - { apiKey, baseUrl, model }
 * @returns {Promise<Array>} 相关笔记ID数组，如 [12, 35]
 */
async function selectRelevantNotes(userId, context, aiConfig) {
  try {
    // 加载该用户名下所有笔记（只取 id 和 title，标题短占用token少）
    const [allNotes] = await pool.query(
      'SELECT id, title FROM ai_knowledge_notes WHERE user_id = ? ORDER BY updated_at DESC',
      [userId]
    );

    if (allNotes.length === 0) return [];

    // 构建笔记标题列表文本（截断防 prompt 膨胀：最多 60 条）
    var notesListText = allNotes.slice(0, 60).map(function (n) {
      return 'ID:' + n.id + ' | ' + n.title;
    }).join('\n');

    // 构建检索依据文本（对话内容 + 草稿上下文）
    var queryParts = [];
    if (context.dialogText) {
      queryParts.push('【对话内容】\n' + context.dialogText);
    }
    if (context.recipients && context.recipients.length > 0) {
      queryParts.push('【收件人】' + context.recipients.join(', '));
    }
    if (context.cc && context.cc.length > 0) {
      queryParts.push('【抄送】' + context.cc.join(', '));
    }
    if (context.subject) {
      queryParts.push('【邮件主题】' + context.subject);
    }
    if (context.body) {
      var bodyPlain = String(context.body).replace(/<[^>]*>/g, '').trim();
      if (bodyPlain.length > 300) bodyPlain = bodyPlain.substring(0, 300) + '...';
      if (bodyPlain) queryParts.push('【邮件正文】' + bodyPlain);
    }

    if (queryParts.length === 0) return [];

    var queryText = queryParts.join('\n\n');
    if (queryText.length > 3000) queryText = queryText.substring(0, 3000) + '\n...';

    var selectPrompt = '你是知识库检索助手。下面是用户的知识库笔记标题列表，以及用户当前的对话内容和邮件草稿上下文。\n' +
      '请判断哪些笔记与当前内容相关（可能对写信/对话有帮助），返回相关笔记的ID列表。\n\n' +
      '判断原则：\n' +
      '1. 笔记内容能补充对话中提到的对象信息（如人物关系、公司、职位等）\n' +
      '2. 笔记内容能指导邮件写作（如语气偏好、常用语、写作习惯）\n' +
      '3. 笔记内容与对话主题直接相关\n' +
      '4. 宁可多选也不要漏选，但明显无关的不要选\n' +
      '5. 如果没有相关笔记，返回空数组\n\n' +
      '【知识库笔记标题列表】\n' + notesListText + '\n\n' +
      queryText + '\n\n' +
      '请用JSON格式返回，格式如下（不要用markdown代码块，直接返回JSON）：\n' +
      '{"relevant_ids": [12, 35, 8]}\n' +
      '如果没有相关笔记，返回：{"relevant_ids": []}';

    var response = await fetch(aiConfig.baseUrl + '/v1/chat/completions', {
      method: 'POST',
      signal: AbortSignal.timeout(30000), // 防上游挂起阻塞对话流
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + aiConfig.apiKey
      },
      body: JSON.stringify({
        model: aiConfig.model,
        messages: [{ role: 'user', content: selectPrompt }],
        temperature: 0.1,
        max_tokens: 2000,
        stream: false
      })
    });

    if (!response.ok) {
      console.error('检索相关笔记AI调用失败:', response.status);
      return [];
    }

    var data = await response.json();
    var msg = (data.choices && data.choices[0] && data.choices[0].message) || {};
    // 优先取 content，为空则从 reasoning_content 提取（推理模型兜底）
    var aiText = (msg.content || '').trim();
    if (!aiText && msg.reasoning_content) {
      // 从思考内容里提取 JSON
      var jsonMatchInReasoning = msg.reasoning_content.match(/\{[\s\S]*?"relevant_ids"[\s\S]*?\}/);
      if (jsonMatchInReasoning) aiText = jsonMatchInReasoning[0];
    }

    // 解析JSON（兼容markdown代码块包裹）
    var jsonStr = aiText;
    var codeMatch = jsonStr.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (codeMatch) jsonStr = codeMatch[1].trim();
    var jsonStart = jsonStr.indexOf('{');
    var jsonEnd = jsonStr.lastIndexOf('}');
    if (jsonStart !== -1 && jsonEnd !== -1) {
      jsonStr = jsonStr.substring(jsonStart, jsonEnd + 1);
    }

    var relevantIds = [];
    try {
      var parsed = JSON.parse(jsonStr);
      if (parsed && Array.isArray(parsed.relevant_ids)) {
        // 过滤掉不存在的ID，并转为数字
        var validIdSet = {};
        allNotes.forEach(function (n) { validIdSet[n.id] = true; });
        parsed.relevant_ids.forEach(function (id) {
          var numId = Number(id);
          if (!isNaN(numId) && validIdSet[numId]) {
            relevantIds.push(numId);
          }
        });
      }
    } catch (e) {
      console.error('解析相关笔记ID失败:', e.message);
    }

    // 上限 8 条：AI"宁可多选"时防止注入过多笔记撑爆 prompt
    return relevantIds.slice(0, 8);
  } catch (err) {
    console.error('检索相关笔记失败:', err.message);
    return [];
  }
}

// 同一用户的记忆提取串行化：防止并发提取请求在"指纹查询→插入"窗口内产生竞态，重复创建内容相同的笔记
const memoryLocks = new Map();
function withMemoryLock(userId, fn) {
  const prev = memoryLocks.get(userId) || Promise.resolve();
  const task = prev.catch(function () {}).then(fn);
  const release = function () {
    if (memoryLocks.get(userId) === task) memoryLocks.delete(userId);
  };
  task.then(release, release);
  memoryLocks.set(userId, task);
  return task;
}

/**
 * 保存自动提取的记忆（AI语义去重为主 + 算法兜底双保险 + 合并更新）
 * 对外入口：同一用户串行化执行（防并发竞态），内部逻辑见 doSaveAutoMemories
 */
async function saveAutoMemories(userId, extractions, aiConfig, existingNotes, onProgress) {
  return withMemoryLock(userId, function () {
    return doSaveAutoMemories(userId, extractions, aiConfig, existingNotes, onProgress);
  });
}

/**
 * 保存自动提取的记忆实现（AI语义去重为主 + 算法兜底双保险 + 合并更新）
 * @param {number} userId
 * @param {Array} extractions - [{ category, key, summary, content, duplicate_of }]
 * @param {object} aiConfig - { apiKey, baseUrl, model }
 * @param {Array} existingNotes - 用户已有的auto笔记列表 [{ id, title, category }]
 * @param {function} [onProgress] - 进度回调 (stage, detail) => void
 * @returns {Promise<object>} { added: [], updated: [] }
 */
async function doSaveAutoMemories(userId, extractions, aiConfig, existingNotes, onProgress) {
  var added = [];
  var updated = [];
  if (!extractions || extractions.length === 0) return { added: added, updated: updated };

  // 算法兜底的相似度阈值（0.45：兼顾召回率与误合并率，中文短文本上 0.3 误命中率高）
  var SIMILARITY_THRESHOLD = 0.45;
  var progressCb = typeof onProgress === 'function' ? onProgress : function () {};
  var existingList = Array.isArray(existingNotes) ? existingNotes : [];

  // 构建 id -> note 的映射，便于快速查找
  var existingMap = {};
  existingList.forEach(function (n) {
    existingMap[n.id] = n;
  });

  for (var i = 0; i < extractions.length; i++) {
    var item = extractions[i];
    if (!item.category || !item.summary) continue;

    var category = normalizeCategory(item.category);
    var summary = String(item.summary).trim().substring(0, 450);
    var content = (item.content || summary).trim();
    if (!content) continue;

    // 标准化key
    var stdKey = (item.key || summary).trim();
    if (!stdKey) continue;

    var fingerprint = makeFingerprint(userId, category, stdKey);

    try {
      var matchedNoteId = null;
      var matchedOldContent = null;

      // ====== 第一重：AI 语义判断（主） ======
      // AI 返回的 duplicate_of 字段直接指明重复的笔记ID
      if (item.duplicate_of && existingMap[item.duplicate_of]) {
        matchedNoteId = item.duplicate_of;
        // 读取旧笔记内容
        const [oldNoteRows] = await pool.query(
          'SELECT content FROM ai_knowledge_notes WHERE id = ? AND user_id = ?',
          [matchedNoteId, userId]
        );
        if (oldNoteRows.length > 0) {
          matchedOldContent = oldNoteRows[0].content;
        }
      }

      // ====== 第二重：key 指纹精确匹配 ======
      if (!matchedNoteId) {
        const [existingByFp] = await pool.query(
          'SELECT id, note_id FROM ai_memory_extractions WHERE user_id = ? AND fingerprint = ?',
          [userId, fingerprint]
        );
        if (existingByFp.length > 0) {
          matchedNoteId = existingByFp[0].note_id;
          const [oldNoteRows] = await pool.query(
            'SELECT content FROM ai_knowledge_notes WHERE id = ? AND user_id = ?',
            [matchedNoteId, userId]
          );
          if (oldNoteRows.length > 0) {
            matchedOldContent = oldNoteRows[0].content;
          }
        }
      }

      // ====== 第三重：Jaccard 相似度模糊匹配（兜底） ======
      if (!matchedNoteId) {
        // 只扫自动学习笔记：算法相似度存在误命中，绝不能把自动记忆合并进用户手写的笔记
        const [candidateNotes] = await pool.query(
          "SELECT id, title, content, category FROM ai_knowledge_notes WHERE user_id = ? AND source = 'auto'",
          [userId]
        );

        var bestMatch = null;
        var bestScore = 0;
        var newText = stdKey + ' ' + summary + ' ' + content;

        for (var j = 0; j < candidateNotes.length; j++) {
          var cand = candidateNotes[j];
          var candText = cand.title + ' ' + cand.content;
          var sim = jaccardSimilarity(newText, candText);
          if (sim > bestScore) {
            bestScore = sim;
            bestMatch = cand;
          }
        }

        if (bestMatch && bestScore >= SIMILARITY_THRESHOLD) {
          matchedNoteId = bestMatch.id;
          matchedOldContent = bestMatch.content;
          // 命中后沿用候选笔记的分类，避免跨分类更新时分类错乱
          category = bestMatch.category || category;
        }
      }

      if (matchedNoteId) {
        // ====== 命中已有记忆：AI 合并后更新 ======
        var mergedContent = content;
        if (matchedOldContent && matchedOldContent !== content) {
          progressCb('merging', { title: summary.substring(0, 30) });
          mergedContent = await mergeMemoriesWithAI(matchedOldContent, content, aiConfig);
        }

        // 用 AI 生成6字以内的短标题，失败则回退到 summary 截取
        var newTitle = await generateShortTitle(mergedContent, aiConfig);
        if (!newTitle) newTitle = summary.substring(0, 6);
        await pool.query(
          'UPDATE ai_knowledge_notes SET title = ?, content = ?, category = ? WHERE id = ? AND user_id = ?',
          [newTitle, mergedContent, category, matchedNoteId, userId]
        );

        // 更新/补记指纹（用 ON DUPLICATE KEY UPDATE 避免唯一键冲突报错）
        await pool.query(
          'INSERT INTO ai_memory_extractions (user_id, note_id, fingerprint, category, summary) VALUES (?, ?, ?, ?, ?) ' +
          'ON DUPLICATE KEY UPDATE note_id = VALUES(note_id), category = VALUES(category), summary = VALUES(summary)',
          [userId, matchedNoteId, fingerprint, category, summary]
        );

        updated.push({ id: matchedNoteId, title: newTitle, category: category, summary: summary });
      } else {
        // ====== 全新记忆：新增 ======
        // 用 AI 生成6字以内的短标题，失败则回退到 summary 截取
        var title = await generateShortTitle(content, aiConfig);
        if (!title) title = summary.substring(0, 6);
        const [noteResult] = await pool.query(
          'INSERT INTO ai_knowledge_notes (user_id, title, content, category, tags, source) VALUES (?, ?, ?, ?, ?, ?)',
          [userId, title, content, category, JSON.stringify(['自动学习']), 'auto']
        );

        await pool.query(
          'INSERT INTO ai_memory_extractions (user_id, note_id, fingerprint, category, summary) VALUES (?, ?, ?, ?, ?) ' +
          'ON DUPLICATE KEY UPDATE note_id = VALUES(note_id), category = VALUES(category), summary = VALUES(summary)',
          [userId, noteResult.insertId, fingerprint, category, summary]
        );

        added.push({ id: noteResult.insertId, title: title, category: category, summary: summary });
      }
    } catch (err) {
      console.error('保存自动记忆失败:', err.message);
    }
  }

  return { added: added, updated: updated };
}

module.exports = {
  router: router,
  loadUserProfile: loadUserProfile,
  saveAutoMemories: saveAutoMemories,
  selectRelevantNotes: selectRelevantNotes,
  generateShortTitle: generateShortTitle,
  ALLOWED_CATEGORIES: ALLOWED_CATEGORIES
};
