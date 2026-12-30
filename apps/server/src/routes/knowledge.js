/**
 * 知识库 API 路由（五大模块 + 自动学习配置 + 溯源回滚）
 *
 * 对应路由：/api/knowledge
 * 1. 总览与设置：GET /overview, PUT /settings, GET /counts（兼容）
 * 2. 我的档案与风格：GET/PUT /profile, POST/PUT/DELETE /profile/phrases, DELETE /profile/learned-style
 * 3. 联系人画像：GET/POST/PUT/DELETE /contacts, PATCH /contacts/:id/lock
 * 4. 事项与主题脉络：GET/POST/PUT/DELETE /topics, PATCH /topics/:id/lock
 * 5. 参考资料与文档：GET/POST/PUT/DELETE /documents, POST /documents/upload, GET /email-attachments, POST /documents/from-email-attachment
 * 6. AI 学习动态与回滚：GET /activity, POST /activity/:id/revert
 */

const express = require('express');
const crypto = require('crypto');
const multer = require('multer');
const { pool } = require('../config/database');
const { authMiddleware } = require('../middleware/auth');
const { isParseableAttachment, chunkDocumentText } = require('../utils/documentParser');
const { fetchInboxAttachmentBuffer } = require('../services/inboxAttachment');
const {
  getQueueStatus,
  getKnowledgeSettings,
  ingestDocumentBuffer,
  revertChangeLog,
  getUndoStack,
} = require('../services/knowledgeLearner');
const {
  buildMarkdownOutlineTree,
  flattenOutlineTree,
  buildKnowledgeGraph,
} = require('../utils/ds');

const router = express.Router();
router.use(authMiddleware);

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

function clampStr(v, max) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s) return null;
  return s.length > max ? s.slice(0, max) : s;
}

function normalizeStrArray(val, maxItems = 15) {
  let list = [];
  if (Array.isArray(val)) {
    list = val;
  } else if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      if (Array.isArray(parsed)) list = parsed;
      else list = val.split(/[,，\n]/);
    } catch (e) {
      list = val.split(/[,，\n]/);
    }
  }
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const s = String(item == null ? '' : item).trim();
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
      if (out.length >= maxItems) break;
    }
  }
  return out;
}

function escapeLike(str) {
  return String(str || '').replace(/[\\%_]/g, (m) => '\\' + m);
}

// 文档上传配置（10MB）
const docUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: function (req, file, cb) {
    const name = Buffer.from(file.originalname || '', 'latin1').toString('utf8');
    if (isParseableAttachment(name)) {
      cb(null, true);
    } else {
      cb(new Error('不支持的文件格式，支持 PDF / DOCX / XLSX / MD / TXT / CSV / JSON'));
    }
  },
});

// ====== 1. 总览与自动学习设置 ======

router.get('/overview', async (req, res) => {
  try {
    const userId = req.user.id;
    const [
      settings,
      [profileRows],
      [contactCountRows],
      [topicCountRows],
      [docCountRows],
      [logCountRows],
    ] = await Promise.all([
      getKnowledgeSettings(userId),
      pool.query('SELECT name, common_phrases, learned_style FROM kb_profiles WHERE user_id = ? LIMIT 1', [userId]),
      pool.query('SELECT COUNT(*) AS cnt FROM kb_contacts WHERE user_id = ?', [userId]),
      pool.query("SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS activeCnt FROM kb_topics WHERE user_id = ?", [userId]),
      pool.query('SELECT COUNT(*) AS cnt FROM kb_documents WHERE user_id = ?', [userId]),
      pool.query('SELECT COUNT(*) AS cnt FROM kb_change_logs WHERE user_id = ? AND reverted = 0', [userId]),
    ]);

    const prof = profileRows[0] || null;
    const phrases = safeParseJson(prof && prof.common_phrases, []);

    res.json({
      settings,
      queue: getQueueStatus(userId),
      counts: {
        profileConfigured: !!(prof && (prof.name || prof.learned_style || (Array.isArray(phrases) && phrases.length > 0))),
        phrases: Array.isArray(phrases) ? phrases.length : 0,
        contacts: Number(contactCountRows[0]?.cnt || 0),
        topics: Number(topicCountRows[0]?.total || 0),
        activeTopics: Number(topicCountRows[0]?.activeCnt || 0),
        documents: Number(docCountRows[0]?.cnt || 0),
        activity: Number(logCountRows[0]?.cnt || 0),
      },
    });
  } catch (err) {
    console.error('获取知识库总览失败:', err);
    res.status(500).json({ error: '获取知识库总览失败' });
  }
});

// 兼容旧版 /counts 接口
router.get('/counts', async (req, res) => {
  try {
    const userId = req.user.id;
    const [[c1], [c2], [c3]] = await Promise.all([
      pool.query('SELECT COUNT(*) AS cnt FROM kb_contacts WHERE user_id = ?', [userId]),
      pool.query('SELECT COUNT(*) AS cnt FROM kb_topics WHERE user_id = ?', [userId]),
      pool.query('SELECT COUNT(*) AS cnt FROM kb_documents WHERE user_id = ?', [userId]),
    ]);
    const contacts = Number(c1[0]?.cnt || 0);
    const topics = Number(c2[0]?.cnt || 0);
    const documents = Number(c3[0]?.cnt || 0);
    res.json({
      counts: {
        total: contacts + topics + documents,
        auto: 0,
        byCategory: {
          contacts,
          topics,
          documents,
        },
      },
    });
  } catch (err) {
    res.status(500).json({ error: '获取计数失败' });
  }
});

router.put('/settings', async (req, res) => {
  try {
    const { auto_learn_enabled, learn_from_sent, learn_from_inbox, learn_from_chat } = req.body || {};
    const vAuto = auto_learn_enabled === false ? 0 : 1;
    const vSent = learn_from_sent === false ? 0 : 1;
    const vInbox = learn_from_inbox === false ? 0 : 1;
    const vChat = learn_from_chat === false ? 0 : 1;

    await pool.query(
      `INSERT INTO kb_settings (user_id, auto_learn_enabled, learn_from_sent, learn_from_inbox, learn_from_chat)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
       auto_learn_enabled = VALUES(auto_learn_enabled),
       learn_from_sent = VALUES(learn_from_sent),
       learn_from_inbox = VALUES(learn_from_inbox),
       learn_from_chat = VALUES(learn_from_chat)`,
      [req.user.id, vAuto, vSent, vInbox, vChat]
    );

    const settings = await getKnowledgeSettings(req.user.id);
    res.json({ message: '设置已保存', settings });
  } catch (err) {
    console.error('保存知识库设置失败:', err);
    res.status(500).json({ error: '保存知识库设置失败' });
  }
});

// ====== 2. 我的档案与风格 ======

router.get('/profile', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT * FROM kb_profiles WHERE user_id = ? LIMIT 1',
      [req.user.id]
    );
    if (rows.length === 0) {
      return res.json({
        profile: {
          name: '',
          title: '',
          company: '',
          department: '',
          contact_info: '',
          signature_html: '',
          default_tone: '',
          default_language: '中文',
          use_honorific: true,
          other_info: '',
          learned_style: null,
          common_phrases: [],
          manual_fields: [],
        },
      });
    }
    const p = rows[0];
    p.use_honorific = p.use_honorific === 1;
    p.learned_style = safeParseJson(p.learned_style, null);
    p.common_phrases = safeParseJson(p.common_phrases, []);
    p.manual_fields = safeParseJson(p.manual_fields, []);
    res.json({ profile: p });
  } catch (err) {
    console.error('获取个人档案失败:', err);
    res.status(500).json({ error: '获取个人档案失败' });
  }
});

router.put('/profile', async (req, res) => {
  try {
    const {
      name, title, company, department, contact_info,
      signature_html, default_tone, default_language, use_honorific, other_info,
    } = req.body || {};

    const [existingRows] = await pool.query('SELECT manual_fields FROM kb_profiles WHERE user_id = ? LIMIT 1', [req.user.id]);
    const prevManual = safeParseJson(existingRows[0]?.manual_fields, []);
    const manualSet = new Set(Array.isArray(prevManual) ? prevManual : []);

    const fields = {
      name: clampStr(name, 100),
      title: clampStr(title, 100),
      company: clampStr(company, 200),
      department: clampStr(department, 200),
      contact_info: clampStr(contact_info, 300),
      signature_html: clampStr(signature_html, 10000),
      default_tone: clampStr(default_tone, 50),
      default_language: clampStr(default_language, 50) || '中文',
      other_info: clampStr(other_info, 2000),
    };

    Object.entries(fields).forEach(([k, v]) => {
      if (v) manualSet.add(k);
      else manualSet.delete(k);
    });
    manualSet.add('use_honorific');

    const honorificVal = use_honorific === false ? 0 : 1;

    await pool.query(
      `INSERT INTO kb_profiles
       (user_id, name, title, company, department, contact_info, signature_html, default_tone, default_language, use_honorific, other_info, manual_fields, common_phrases)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
       name = VALUES(name), title = VALUES(title), company = VALUES(company), department = VALUES(department),
       contact_info = VALUES(contact_info), signature_html = VALUES(signature_html), default_tone = VALUES(default_tone),
       default_language = VALUES(default_language), use_honorific = VALUES(use_honorific), other_info = VALUES(other_info),
       manual_fields = VALUES(manual_fields)`,
      [
        req.user.id,
        fields.name,
        fields.title,
        fields.company,
        fields.department,
        fields.contact_info,
        fields.signature_html,
        fields.default_tone,
        fields.default_language,
        honorificVal,
        fields.other_info,
        JSON.stringify(Array.from(manualSet)),
        JSON.stringify([]),
      ]
    );

    res.json({ message: '个人档案已保存' });
  } catch (err) {
    console.error('保存个人档案失败:', err);
    res.status(500).json({ error: '保存个人档案失败' });
  }
});

router.post('/profile/phrases', async (req, res) => {
  try {
    const { title, content, scene } = req.body || {};
    if (!content || !String(content).trim()) {
      return res.status(400).json({ error: '话术内容不能为空' });
    }
    const cleanContent = String(content).trim().slice(0, 1500);
    const cleanTitle = String(title || cleanContent.slice(0, 20)).trim().slice(0, 80);
    const cleanScene = String(scene || '通用').trim().slice(0, 40);

    const [rows] = await pool.query('SELECT common_phrases FROM kb_profiles WHERE user_id = ? LIMIT 1', [req.user.id]);
    const list = safeParseJson(rows[0]?.common_phrases, []);
    const phrases = Array.isArray(list) ? [...list] : [];
    const newItem = {
      id: 'ph_' + crypto.randomUUID().slice(0, 8),
      title: cleanTitle,
      content: cleanContent,
      scene: cleanScene,
      source: 'manual',
    };
    phrases.unshift(newItem);

    if (rows.length === 0) {
      await pool.query(
        'INSERT INTO kb_profiles (user_id, common_phrases, manual_fields) VALUES (?, ?, ?)',
        [req.user.id, JSON.stringify(phrases), JSON.stringify([])]
      );
    } else {
      await pool.query(
        'UPDATE kb_profiles SET common_phrases = ? WHERE user_id = ?',
        [JSON.stringify(phrases), req.user.id]
      );
    }

    res.json({ message: '常用语已添加', phrase: newItem, phrases });
  } catch (err) {
    console.error('添加常用语失败:', err);
    res.status(500).json({ error: '添加常用语失败' });
  }
});

router.put('/profile/phrases/:phraseId', async (req, res) => {
  try {
    const { phraseId } = req.params;
    const { title, content, scene } = req.body || {};
    if (!content || !String(content).trim()) {
      return res.status(400).json({ error: '话术内容不能为空' });
    }

    const [rows] = await pool.query('SELECT common_phrases FROM kb_profiles WHERE user_id = ? LIMIT 1', [req.user.id]);
    const list = safeParseJson(rows[0]?.common_phrases, []);
    if (!Array.isArray(list)) return res.status(404).json({ error: '常用语不存在' });

    const idx = list.findIndex((p) => String(p.id) === String(phraseId));
    if (idx === -1) return res.status(404).json({ error: '常用语不存在' });

    const cleanContent = String(content).trim().slice(0, 1500);
    list[idx] = {
      ...list[idx],
      title: String(title || cleanContent.slice(0, 20)).trim().slice(0, 80),
      content: cleanContent,
      scene: String(scene || list[idx].scene || '通用').trim().slice(0, 40),
      source: 'manual',
    };

    await pool.query('UPDATE kb_profiles SET common_phrases = ? WHERE user_id = ?', [JSON.stringify(list), req.user.id]);
    res.json({ message: '常用语已更新', phrases: list });
  } catch (err) {
    console.error('更新常用语失败:', err);
    res.status(500).json({ error: '更新常用语失败' });
  }
});

router.delete('/profile/phrases/:phraseId', async (req, res) => {
  try {
    const { phraseId } = req.params;
    const [rows] = await pool.query('SELECT common_phrases FROM kb_profiles WHERE user_id = ? LIMIT 1', [req.user.id]);
    const list = safeParseJson(rows[0]?.common_phrases, []);
    if (!Array.isArray(list)) return res.status(404).json({ error: '常用语不存在' });

    const next = list.filter((p) => String(p.id) !== String(phraseId));
    if (next.length === list.length) return res.status(404).json({ error: '常用语不存在' });

    await pool.query('UPDATE kb_profiles SET common_phrases = ? WHERE user_id = ?', [JSON.stringify(next), req.user.id]);
    res.json({ message: '常用语已删除', phrases: next });
  } catch (err) {
    console.error('删除常用语失败:', err);
    res.status(500).json({ error: '删除常用语失败' });
  }
});

router.delete('/profile/learned-style', async (req, res) => {
  try {
    await pool.query('UPDATE kb_profiles SET learned_style = NULL WHERE user_id = ?', [req.user.id]);
    res.json({ message: '已重置 AI 风格画像' });
  } catch (err) {
    res.status(500).json({ error: '重置失败' });
  }
});

// ====== 3. 联系人画像 ======

router.get('/contacts', async (req, res) => {
  try {
    const keyword = req.query.keyword ? String(req.query.keyword).trim().slice(0, 100) : '';
    const source = req.query.source;

    let sql =
      'SELECT kc.*, c.id AS addressbook_id, c.phone AS addressbook_phone, c.company AS addressbook_company, c.notes AS addressbook_notes ' +
      'FROM kb_contacts kc ' +
      "LEFT JOIN contacts c ON c.user_id = kc.user_id AND kc.email != '' AND LOWER(c.email) = LOWER(kc.email) " +
      'WHERE kc.user_id = ?';
    const params = [req.user.id];

    if (source && ['manual', 'auto', 'hybrid'].includes(source)) {
      sql += ' AND kc.source = ?';
      params.push(source);
    }

    if (keyword) {
      const kw = '%' + escapeLike(keyword) + '%';
      sql += " AND (kc.name LIKE ? OR kc.email LIKE ? OR kc.company LIKE ? OR kc.relationship LIKE ? OR kc.manual_notes LIKE ? OR kc.ai_summary LIKE ?) ESCAPE '\\\\'";
      params.push(kw, kw, kw, kw, kw, kw);
    }

    sql += ' ORDER BY kc.interaction_count DESC, kc.updated_at DESC';
    const [rows] = await pool.query(sql, params);

    const contacts = rows.map((r) => ({
      ...r,
      tags: safeParseJson(r.tags, []),
      manual_locked: r.manual_locked === 1,
    }));

    res.json({ contacts });
  } catch (err) {
    console.error('获取联系人画像失败:', err);
    res.status(500).json({ error: '获取联系人画像失败' });
  }
});

router.post('/contacts', async (req, res) => {
  try {
    const {
      email, name, company, title, relationship,
      preferred_address, communication_pref, manual_notes, tags, manual_locked,
    } = req.body || {};

    const cleanEmail = String(email || '').trim().toLowerCase().slice(0, 255);
    const cleanName = String(name || '').trim().slice(0, 100);
    if (!cleanEmail && !cleanName) {
      return res.status(400).json({ error: '姓名或邮箱至少填写一项' });
    }

    const [ins] = await pool.query(
      `INSERT INTO kb_contacts
       (user_id, email, name, company, title, relationship, preferred_address, communication_pref, manual_notes, tags, source, manual_locked)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?)`,
      [
        req.user.id,
        cleanEmail,
        cleanName || cleanEmail.split('@')[0],
        clampStr(company, 200),
        clampStr(title, 150),
        clampStr(relationship, 100),
        clampStr(preferred_address, 100),
        clampStr(communication_pref, 1000),
        clampStr(manual_notes, 3000),
        JSON.stringify(normalizeStrArray(tags, 12)),
        manual_locked === false ? 0 : 1,
      ]
    );

    res.json({ message: '联系人画像已创建', id: ins.insertId });
  } catch (err) {
    console.error('创建联系人画像失败:', err);
    res.status(500).json({ error: '创建联系人画像失败' });
  }
});

router.put('/contacts/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: '无效的 ID' });

    const {
      email, name, company, title, relationship,
      preferred_address, communication_pref, manual_notes, ai_summary, tags, manual_locked,
    } = req.body || {};

    const cleanEmail = String(email || '').trim().toLowerCase().slice(0, 255);
    const cleanName = String(name || '').trim().slice(0, 100);
    if (!cleanEmail && !cleanName) {
      return res.status(400).json({ error: '姓名或邮箱至少填写一项' });
    }

    const [rows] = await pool.query('SELECT source FROM kb_contacts WHERE id = ? AND user_id = ?', [id, req.user.id]);
    if (rows.length === 0) return res.status(404).json({ error: '联系人画像不存在' });

    const nextSource = rows[0].source === 'auto' ? 'hybrid' : rows[0].source;
    await pool.query(
      `UPDATE kb_contacts
       SET email = ?, name = ?, company = ?, title = ?, relationship = ?, preferred_address = ?,
           communication_pref = ?, manual_notes = ?, ai_summary = ?, tags = ?, source = ?, manual_locked = ?
       WHERE id = ? AND user_id = ?`,
      [
        cleanEmail,
        cleanName || cleanEmail.split('@')[0],
        clampStr(company, 200),
        clampStr(title, 150),
        clampStr(relationship, 100),
        clampStr(preferred_address, 100),
        clampStr(communication_pref, 1000),
        clampStr(manual_notes, 3000),
        clampStr(ai_summary, 3000),
        JSON.stringify(normalizeStrArray(tags, 12)),
        nextSource,
        manual_locked ? 1 : 0,
        id,
        req.user.id,
      ]
    );

    res.json({ message: '联系人画像已更新' });
  } catch (err) {
    console.error('更新联系人画像失败:', err);
    res.status(500).json({ error: '更新联系人画像失败' });
  }
});

router.patch('/contacts/:id/lock', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const locked = req.body && req.body.locked ? 1 : 0;
    const [result] = await pool.query(
      'UPDATE kb_contacts SET manual_locked = ? WHERE id = ? AND user_id = ?',
      [locked, id, req.user.id]
    );
    if (result.affectedRows === 0) return res.status(404).json({ error: '联系人画像不存在' });
    res.json({ message: locked ? '已锁定手动字段，AI 不会覆盖' : '已解除锁定', manual_locked: locked === 1 });
  } catch (err) {
    res.status(500).json({ error: '操作失败' });
  }
});

router.delete('/contacts/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const [result] = await pool.query('DELETE FROM kb_contacts WHERE id = ? AND user_id = ?', [id, req.user.id]);
    if (result.affectedRows === 0) return res.status(404).json({ error: '联系人画像不存在' });
    res.json({ message: '联系人画像已删除' });
  } catch (err) {
    res.status(500).json({ error: '删除失败' });
  }
});

// ====== 4. 事项与主题脉络 ======

router.get('/topics', async (req, res) => {
  try {
    const status = req.query.status;
    const keyword = req.query.keyword ? String(req.query.keyword).trim().slice(0, 100) : '';

    let sql = 'SELECT * FROM kb_topics WHERE user_id = ?';
    const params = [req.user.id];

    if (status && ['active', 'pending', 'archived'].includes(status)) {
      sql += ' AND status = ?';
      params.push(status);
    }

    if (keyword) {
      const kw = '%' + escapeLike(keyword) + '%';
      sql += " AND (title LIKE ? OR summary LIKE ? OR topic_key LIKE ?) ESCAPE '\\\\'";
      params.push(kw, kw, kw);
    }

    sql += ' ORDER BY last_activity_at DESC, updated_at DESC';
    const [rows] = await pool.query(sql, params);

    const topics = rows.map((r) => ({
      ...r,
      commitments: safeParseJson(r.commitments, []),
      related_emails: safeParseJson(r.related_emails, []),
      timeline: safeParseJson(r.timeline, []),
      tags: safeParseJson(r.tags, []),
      manual_locked: r.manual_locked === 1,
    }));

    res.json({ topics });
  } catch (err) {
    console.error('获取事项脉络失败:', err);
    res.status(500).json({ error: '获取事项脉络失败' });
  }
});

router.post('/topics', async (req, res) => {
  try {
    const { title, status, summary, commitments, related_emails, timeline, tags, manual_locked } = req.body || {};
    if (!title || !String(title).trim()) return res.status(400).json({ error: '事项标题不能为空' });
    if (!summary || !String(summary).trim()) return res.status(400).json({ error: '事项摘要不能为空' });

    const validStatus = ['active', 'pending', 'archived'].includes(status) ? status : 'active';
    const [ins] = await pool.query(
      `INSERT INTO kb_topics
       (user_id, topic_key, title, status, summary, commitments, related_emails, timeline, tags, source, manual_locked, last_activity_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, NOW())`,
      [
        req.user.id,
        clampStr(req.body.topic_key, 150),
        String(title).trim().slice(0, 200),
        validStatus,
        String(summary).trim().slice(0, 5000),
        JSON.stringify(normalizeStrArray(commitments, 20)),
        JSON.stringify(normalizeStrArray(related_emails, 20).map((e) => e.toLowerCase())),
        JSON.stringify(Array.isArray(timeline) ? timeline : []),
        JSON.stringify(normalizeStrArray(tags, 12)),
        manual_locked === false ? 0 : 1,
      ]
    );

    res.json({ message: '事项脉络已创建', id: ins.insertId });
  } catch (err) {
    console.error('创建事项脉络失败:', err);
    res.status(500).json({ error: '创建事项脉络失败' });
  }
});

router.put('/topics/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const { title, status, summary, commitments, related_emails, timeline, tags, manual_locked } = req.body || {};
    if (!title || !String(title).trim()) return res.status(400).json({ error: '事项标题不能为空' });
    if (!summary || !String(summary).trim()) return res.status(400).json({ error: '事项摘要不能为空' });

    const [rows] = await pool.query('SELECT source, timeline FROM kb_topics WHERE id = ? AND user_id = ?', [id, req.user.id]);
    if (rows.length === 0) return res.status(404).json({ error: '事项脉络不存在' });

    const validStatus = ['active', 'pending', 'archived'].includes(status) ? status : 'active';
    const nextSource = rows[0].source === 'auto' ? 'hybrid' : rows[0].source;
    const nextTimeline = Array.isArray(timeline) ? timeline : safeParseJson(rows[0].timeline, []);

    await pool.query(
      `UPDATE kb_topics
       SET title = ?, status = ?, summary = ?, commitments = ?, related_emails = ?, timeline = ?, tags = ?, source = ?, manual_locked = ?
       WHERE id = ? AND user_id = ?`,
      [
        String(title).trim().slice(0, 200),
        validStatus,
        String(summary).trim().slice(0, 5000),
        JSON.stringify(normalizeStrArray(commitments, 20)),
        JSON.stringify(normalizeStrArray(related_emails, 20).map((e) => e.toLowerCase())),
        JSON.stringify(nextTimeline),
        JSON.stringify(normalizeStrArray(tags, 12)),
        nextSource,
        manual_locked ? 1 : 0,
        id,
        req.user.id,
      ]
    );

    res.json({ message: '事项脉络已更新' });
  } catch (err) {
    console.error('更新事项脉络失败:', err);
    res.status(500).json({ error: '更新事项脉络失败' });
  }
});

router.patch('/topics/:id/lock', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const locked = req.body && req.body.locked ? 1 : 0;
    const [result] = await pool.query(
      'UPDATE kb_topics SET manual_locked = ? WHERE id = ? AND user_id = ?',
      [locked, id, req.user.id]
    );
    if (result.affectedRows === 0) return res.status(404).json({ error: '事项脉络不存在' });
    res.json({ message: locked ? '已锁定' : '已解锁', manual_locked: locked === 1 });
  } catch (err) {
    res.status(500).json({ error: '操作失败' });
  }
});

router.delete('/topics/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const [result] = await pool.query('DELETE FROM kb_topics WHERE id = ? AND user_id = ?', [id, req.user.id]);
    if (result.affectedRows === 0) return res.status(404).json({ error: '事项脉络不存在' });
    res.json({ message: '事项脉络已删除' });
  } catch (err) {
    res.status(500).json({ error: '删除失败' });
  }
});

// ====== 5. 参考资料与文档 ======

router.get('/documents', async (req, res) => {
  try {
    const docType = req.query.docType;
    const keyword = req.query.keyword ? String(req.query.keyword).trim().slice(0, 100) : '';

    let sql =
      'SELECT id, title, doc_type, file_name, file_size, summary, key_points, tags, source_email_id, source, manual_locked, ' +
      'JSON_LENGTH(chunks) AS chunk_count, CHAR_LENGTH(content) AS content_length, created_at, updated_at ' +
      'FROM kb_documents WHERE user_id = ?';
    const params = [req.user.id];

    if (docType && ['note', 'upload', 'attachment', 'faq'].includes(docType)) {
      sql += ' AND doc_type = ?';
      params.push(docType);
    }

    if (keyword) {
      const kw = '%' + escapeLike(keyword) + '%';
      sql += " AND (title LIKE ? OR summary LIKE ? OR content LIKE ? OR file_name LIKE ?) ESCAPE '\\\\'";
      params.push(kw, kw, kw, kw);
    }

    sql += ' ORDER BY updated_at DESC';
    const [rows] = await pool.query(sql, params);

    const documents = rows.map((d) => ({
      ...d,
      key_points: safeParseJson(d.key_points, []),
      tags: safeParseJson(d.tags, []),
      manual_locked: d.manual_locked === 1,
      chunk_count: Number(d.chunk_count || 0),
    }));

    res.json({ documents });
  } catch (err) {
    console.error('获取参考资料列表失败:', err);
    res.status(500).json({ error: '获取参考资料列表失败' });
  }
});

// 列出带可解析附件的收件箱邮件，供知识库内选取导入
router.get('/email-attachments', async (req, res) => {
  try {
    const keyword = req.query.keyword ? String(req.query.keyword).trim().slice(0, 100) : '';
    let sql =
      'SELECT id, subject, from_name, from_email, received_at, attachments ' +
      'FROM inbox_emails WHERE user_id = ? AND attachments IS NOT NULL';
    const params = [req.user.id];

    if (keyword) {
      const kw = '%' + escapeLike(keyword) + '%';
      sql += " AND (subject LIKE ? OR from_name LIKE ? OR from_email LIKE ?) ESCAPE '\\\\'";
      params.push(kw, kw, kw);
    }

    sql += ' ORDER BY received_at DESC LIMIT 80';
    const [rows] = await pool.query(sql, params);

    const items = [];
    for (const row of rows) {
      const atts = safeParseJson(row.attachments, []);
      if (!Array.isArray(atts) || atts.length === 0) continue;
      atts.forEach((att, index) => {
        const filename = att.filename || att.name || '';
        if (isParseableAttachment(filename)) {
          items.push({
            emailId: row.id,
            attIndex: index,
            filename,
            size: att.size || 0,
            subject: row.subject || '(无主题)',
            fromName: row.from_name || '',
            fromEmail: row.from_email || '',
            receivedAt: row.received_at,
          });
        }
      });
    }

    res.json({ attachments: items.slice(0, 50) });
  } catch (err) {
    console.error('获取历史邮件附件失败:', err);
    res.status(500).json({ error: '获取历史邮件附件失败' });
  }
});

router.post('/documents/upload', (req, res) => {
  docUpload.single('file')(req, res, async (uploadErr) => {
    if (uploadErr) {
      return res.status(400).json({ error: uploadErr.message || '文件上传失败' });
    }
    try {
      if (!req.file) {
        return res.status(400).json({ error: '请选择要上传的文档' });
      }
      const filename = Buffer.from(req.file.originalname || 'document.txt', 'latin1').toString('utf8');
      const customTitle = req.body && req.body.title ? String(req.body.title).trim() : '';
      const customTags = req.body && req.body.tags ? normalizeStrArray(req.body.tags, 10) : [];

      const doc = await ingestDocumentBuffer(req.user.id, {
        buffer: req.file.buffer,
        filename,
        size: req.file.size,
        sourceType: 'upload',
        docType: 'upload',
        title: customTitle,
        tags: customTags,
      });

      res.json({
        message: '文档已解析并存入知识库',
        document: {
          ...doc,
          key_points: safeParseJson(doc.key_points, []),
          tags: safeParseJson(doc.tags, []),
          chunks: safeParseJson(doc.chunks, []),
        },
      });
    } catch (err) {
      console.error('解析上传文档失败:', err);
      res.status(400).json({ error: err.message || '解析上传文档失败' });
    }
  });
});

router.post('/documents/from-email-attachment', async (req, res) => {
  try {
    const emailId = parseInt(req.body?.emailId, 10);
    const attIndex = parseInt(req.body?.attIndex, 10);
    if (!Number.isInteger(emailId) || emailId <= 0 || !Number.isInteger(attIndex) || attIndex < 0) {
      return res.status(400).json({ error: '邮件 ID 或附件索引无效' });
    }

    const att = await fetchInboxAttachmentBuffer(req.user.id, emailId, attIndex);
    if (!isParseableAttachment(att.filename)) {
      return res.status(400).json({ error: '该附件格式暂不支持文本解析（支持 PDF/DOCX/XLSX/MD/TXT/CSV/JSON）' });
    }

    const doc = await ingestDocumentBuffer(req.user.id, {
      buffer: att.buffer,
      filename: att.filename,
      size: att.size,
      sourceType: 'attachment',
      sourceEmailId: emailId,
      docType: 'attachment',
      tags: att.fromName ? [att.fromName] : [],
    });

    res.json({
      message: `已将附件「${att.filename}」解析存入知识库`,
      document: {
        ...doc,
        key_points: safeParseJson(doc.key_points, []),
        tags: safeParseJson(doc.tags, []),
      },
    });
  } catch (err) {
    console.error('解析邮件附件失败:', err);
    if (err.statusCode) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    const status = err.message === 'MSGID_MISMATCH' ? 409 : 400;
    res.status(status).json({
      error: err.message === 'MSGID_MISMATCH'
        ? '邮件在服务器上已发生变化，请重新同步后再试'
        : (err.message || '解析邮件附件失败'),
    });
  }
});

router.get('/documents/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: '无效的 ID' });
    const [rows] = await pool.query('SELECT * FROM kb_documents WHERE id = ? AND user_id = ? LIMIT 1', [id, req.user.id]);
    if (rows.length === 0) return res.status(404).json({ error: '文档不存在' });
    const d = rows[0];
    d.key_points = safeParseJson(d.key_points, []);
    d.chunks = safeParseJson(d.chunks, []);
    d.tags = safeParseJson(d.tags, []);
    d.manual_locked = d.manual_locked === 1;
    // 基于栈构建 Markdown 标题大纲多叉树（DFS 后序汇总子树标题数 + 前序目录）
    d.outlineTree = buildMarkdownOutlineTree(d.content);
    d.outline = flattenOutlineTree(d.outlineTree);
    res.json({ document: d });
  } catch (err) {
    res.status(500).json({ error: '获取文档详情失败' });
  }
});

router.post('/documents', async (req, res) => {
  try {
    const { title, doc_type, summary, key_points, content, tags } = req.body || {};
    if (!title || !String(title).trim()) return res.status(400).json({ error: '标题不能为空' });
    if (!content || !String(content).trim()) return res.status(400).json({ error: '内容不能为空' });

    const cleanContent = String(content).trim().slice(0, 60000);
    const validType = ['note', 'upload', 'attachment', 'faq'].includes(doc_type) ? doc_type : 'note';
    const chunks = chunkDocumentText(cleanContent);
    const cleanSummary = clampStr(summary, 1000) || (cleanContent.slice(0, 200) + (cleanContent.length > 200 ? '...' : ''));

    const [ins] = await pool.query(
      `INSERT INTO kb_documents
       (user_id, title, doc_type, summary, key_points, content, chunks, tags, source, manual_locked)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manual', 1)`,
      [
        req.user.id,
        String(title).trim().slice(0, 255),
        validType,
        cleanSummary,
        JSON.stringify(normalizeStrArray(key_points, 12)),
        cleanContent,
        JSON.stringify(chunks),
        JSON.stringify(normalizeStrArray(tags, 12)),
      ]
    );

    res.json({ message: '资料已创建', id: ins.insertId });
  } catch (err) {
    console.error('创建资料失败:', err);
    res.status(500).json({ error: '创建资料失败' });
  }
});

router.put('/documents/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const { title, doc_type, summary, key_points, content, tags } = req.body || {};
    if (!title || !String(title).trim()) return res.status(400).json({ error: '标题不能为空' });
    if (!content || !String(content).trim()) return res.status(400).json({ error: '内容不能为空' });

    const cleanContent = String(content).trim().slice(0, 60000);
    const validType = ['note', 'upload', 'attachment', 'faq'].includes(doc_type) ? doc_type : 'note';
    const chunks = chunkDocumentText(cleanContent);
    const cleanSummary = clampStr(summary, 1000) || (cleanContent.slice(0, 200) + (cleanContent.length > 200 ? '...' : ''));

    const [result] = await pool.query(
      `UPDATE kb_documents
       SET title = ?, doc_type = ?, summary = ?, key_points = ?, content = ?, chunks = ?, tags = ?, manual_locked = 1
       WHERE id = ? AND user_id = ?`,
      [
        String(title).trim().slice(0, 255),
        validType,
        cleanSummary,
        JSON.stringify(normalizeStrArray(key_points, 12)),
        cleanContent,
        JSON.stringify(chunks),
        JSON.stringify(normalizeStrArray(tags, 12)),
        id,
        req.user.id,
      ]
    );

    if (result.affectedRows === 0) return res.status(404).json({ error: '资料不存在' });
    res.json({ message: '资料已更新' });
  } catch (err) {
    console.error('更新资料失败:', err);
    res.status(500).json({ error: '更新资料失败' });
  }
});

router.delete('/documents/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const [result] = await pool.query('DELETE FROM kb_documents WHERE id = ? AND user_id = ?', [id, req.user.id]);
    if (result.affectedRows === 0) return res.status(404).json({ error: '资料不存在' });
    res.json({ message: '资料已删除' });
  } catch (err) {
    res.status(500).json({ error: '删除资料失败' });
  }
});

// ====== 5.5 知识关联图谱（邻接表 + BFS 多跳/最短路径 + 非递归 DFS 连通分量） ======

router.get('/graph', async (req, res) => {
  try {
    const userId = req.user.id;
    const [[contacts], [topics], [documents]] = await Promise.all([
      pool.query('SELECT id, email, name, company FROM kb_contacts WHERE user_id = ?', [userId]),
      pool.query('SELECT id, title, status, related_emails, tags FROM kb_topics WHERE user_id = ?', [userId]),
      pool.query(
        `SELECT d.id, d.title, d.doc_type, d.summary, d.tags, d.source_email_id, e.from_email AS source_from_email
         FROM kb_documents d
         LEFT JOIN inbox_emails e ON d.source_email_id = e.id AND e.user_id = d.user_id
         WHERE d.user_id = ?`,
        [userId]
      ),
    ]);

    const graph = buildKnowledgeGraph({ contacts, topics, documents });
    const payload = graph.toJSON();

    const startId = req.query.start ? String(req.query.start).trim() : '';
    if (startId) {
      const depth = Math.min(5, Math.max(1, parseInt(req.query.depth, 10) || 2));
      payload.bfs = graph.bfsNeighbors(startId, depth);
    }

    const fromId = req.query.from ? String(req.query.from).trim() : '';
    const toId = req.query.to ? String(req.query.to).trim() : '';
    if (fromId && toId) {
      payload.shortestPath = graph.shortestPath(fromId, toId);
    }

    res.json(payload);
  } catch (err) {
    console.error('获取知识关联图谱失败:', err);
    res.status(500).json({ error: '获取知识关联图谱失败' });
  }
});

// ====== 6. AI 学习动态（溯源与回滚） ======

// 查看当前可撤销变更的 LIFO 撤销栈（最新项位于栈顶）
router.get('/activity/undo-stack', async (req, res) => {
  try {
    const result = await getUndoStack(req.user.id, req.query.limit);
    res.json(result);
  } catch (err) {
    console.error('获取撤销栈失败:', err);
    res.status(500).json({ error: '获取撤销栈失败' });
  }
});

router.get('/activity', async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const pageSize = Math.min(50, Math.max(1, parseInt(req.query.pageSize, 10) || 20));
    const offset = (page - 1) * pageSize;

    const targetType = req.query.targetType;
    const sourceType = req.query.sourceType;
    const targetId = req.query.targetId ? parseInt(req.query.targetId, 10) : null;

    let where = 'WHERE user_id = ?';
    const params = [req.user.id];

    if (targetType && ['profile', 'contact', 'topic', 'document'].includes(targetType)) {
      where += ' AND target_type = ?';
      params.push(targetType);
    }
    if (sourceType && ['sent_email', 'inbox_email', 'compose_chat', 'agent_chat', 'wecom_chat', 'attachment', 'upload', 'legacy_migration'].includes(sourceType)) {
      where += ' AND source_type = ?';
      params.push(sourceType);
    }
    if (targetId && Number.isInteger(targetId)) {
      where += ' AND target_id = ?';
      params.push(targetId);
    }

    const [[countRow]] = await pool.query('SELECT COUNT(*) AS total FROM kb_change_logs ' + where, params);
    const [rows] = await pool.query(
      'SELECT * FROM kb_change_logs ' + where + ' ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?',
      [...params, pageSize, offset]
    );

    const logs = rows.map((r) => ({
      ...r,
      before_snapshot: safeParseJson(r.before_snapshot, null),
      after_snapshot: safeParseJson(r.after_snapshot, null),
      reverted: r.reverted === 1,
    }));

    res.json({
      logs,
      pagination: {
        page,
        pageSize,
        total: Number(countRow?.total || 0),
      },
    });
  } catch (err) {
    console.error('获取 AI 学习动态失败:', err);
    res.status(500).json({ error: '获取 AI 学习动态失败' });
  }
});

router.post('/activity/:id/revert', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: '无效的记录 ID' });
    const result = await revertChangeLog(req.user.id, id);
    res.json({ message: '已撤销此次 AI 变更', result });
  } catch (err) {
    console.error('撤销 AI 变更失败:', err);
    res.status(err.statusCode || 500).json({ error: err.message || '撤销失败' });
  }
});

module.exports = {
  router,
};
