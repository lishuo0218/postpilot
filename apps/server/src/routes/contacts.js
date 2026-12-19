const express = require('express');
const { pool } = require('../config/database');
const { authMiddleware } = require('../middleware/auth');
const { decrypt } = require('../utils/encryption');

const router = express.Router();

router.use(authMiddleware);

// ====== 分组接口 ======

// 获取分组列表
router.get('/groups', async (req, res) => {
  try {
    const [groups] = await pool.query(
      'SELECT g.id, g.name, g.created_at, (SELECT COUNT(*) FROM contacts WHERE group_id = g.id AND user_id = g.user_id) AS contact_count FROM contact_groups g WHERE g.user_id = ? ORDER BY g.created_at ASC',
      [req.user.id]
    );
    res.json({ groups });
  } catch (err) {
    console.error('获取分组列表失败:', err);
    res.status(500).json({ error: '获取分组列表失败' });
  }
});

// 创建分组
router.post('/groups', async (req, res) => {
  try {
    const { name } = req.body;
    if (!name) {
      return res.status(400).json({ error: '分组名称不能为空' });
    }

    const [result] = await pool.query(
      'INSERT INTO contact_groups (user_id, name) VALUES (?, ?)',
      [req.user.id, name]
    );
    res.json({ message: '分组创建成功', id: result.insertId });
  } catch (err) {
    console.error('创建分组失败:', err);
    res.status(500).json({ error: '创建分组失败' });
  }
});

// 更新分组
router.put('/groups/:id', async (req, res) => {
  try {
    const { name } = req.body;
    if (!name) {
      return res.status(400).json({ error: '分组名称不能为空' });
    }

    const [result] = await pool.query(
      'UPDATE contact_groups SET name = ? WHERE id = ? AND user_id = ?',
      [name, req.params.id, req.user.id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: '分组不存在' });
    }
    res.json({ message: '分组更新成功' });
  } catch (err) {
    console.error('更新分组失败:', err);
    res.status(500).json({ error: '更新分组失败' });
  }
});

// 删除分组
router.delete('/groups/:id', async (req, res) => {
  try {
    const [result] = await pool.query(
      'DELETE FROM contact_groups WHERE id = ? AND user_id = ?',
      [req.params.id, req.user.id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: '分组不存在' });
    }
    res.json({ message: '分组删除成功' });
  } catch (err) {
    console.error('删除分组失败:', err);
    res.status(500).json({ error: '删除分组失败' });
  }
});

// ====== 联系人接口 ======

// 获取联系人列表（支持按分组筛选和搜索）
router.get('/', async (req, res) => {
  try {
    const { groupId, search } = req.query;
    let sql = 'SELECT c.id, c.name, c.email, c.phone, c.company, c.notes, c.group_id, c.created_at, c.updated_at, g.name AS group_name FROM contacts c LEFT JOIN contact_groups g ON c.group_id = g.id AND c.user_id = g.user_id WHERE c.user_id = ?';
    const params = [req.user.id];

    if (groupId) {
      sql += ' AND c.group_id = ?';
      params.push(groupId);
    }

    if (search) {
      sql += ' AND (c.name LIKE ? OR c.email LIKE ? OR c.company LIKE ? OR c.phone LIKE ?)';
      const like = '%' + search + '%';
      params.push(like, like, like, like);
    }

    sql += ' ORDER BY c.name ASC';

    const [contacts] = await pool.query(sql, params);
    res.json({ contacts });
  } catch (err) {
    console.error('获取联系人列表失败:', err);
    res.status(500).json({ error: '获取联系人列表失败' });
  }
});

// 创建联系人
router.post('/', async (req, res) => {
  try {
    const { name, email, phone, company, notes, groupId } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ error: '联系人姓名不能为空' });
    }
    if (name.trim().length > 100) {
      return res.status(400).json({ error: '联系人姓名过长' });
    }
    if (!email) {
      return res.status(400).json({ error: '联系人邮箱不能为空' });
    }
    // 邮箱格式校验
    var emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
    if (!emailRegex.test(String(email).trim())) {
      return res.status(400).json({ error: '联系人邮箱格式不正确' });
    }
    if (String(email).trim().length > 255) {
      return res.status(400).json({ error: '联系人邮箱过长' });
    }
    // 电话号码长度限制
    if (phone && String(phone).length > 50) {
      return res.status(400).json({ error: '电话号码过长' });
    }
    // 公司名长度限制
    if (company && String(company).length > 200) {
      return res.status(400).json({ error: '公司名称过长' });
    }
    // 备注长度限制
    if (notes && String(notes).length > 2000) {
      return res.status(400).json({ error: '备注内容过长' });
    }

    // L-2：校验分组归属 —— 防止把联系人挂到其他用户的分组 id 上造成跨用户数据引用
    let groupIdValue = groupId || null;
    if (groupIdValue) {
      const [groupRows] = await pool.query(
        'SELECT id FROM contact_groups WHERE id = ? AND user_id = ?',
        [groupIdValue, req.user.id]
      );
      if (groupRows.length === 0) {
        return res.status(400).json({ error: '分组不存在或无权使用' });
      }
    }

    const [result] = await pool.query(
      'INSERT INTO contacts (user_id, name, email, phone, company, notes, group_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [req.user.id, name, email, phone || null, company || null, notes || null, groupIdValue]
    );
    res.json({ message: '联系人创建成功', id: result.insertId });
  } catch (err) {
    console.error('创建联系人失败:', err);
    res.status(500).json({ error: '创建联系人失败' });
  }
});

// 更新联系人
router.put('/:id', async (req, res) => {
  try {
    const { name, email, phone, company, notes, groupId } = req.body;

    if (!name) {
      return res.status(400).json({ error: '联系人姓名不能为空' });
    }
    if (!email) {
      return res.status(400).json({ error: '联系人邮箱不能为空' });
    }

    // L-2：校验分组归属（同创建逻辑）
    let groupIdValue = groupId || null;
    if (groupIdValue) {
      const [groupRows] = await pool.query(
        'SELECT id FROM contact_groups WHERE id = ? AND user_id = ?',
        [groupIdValue, req.user.id]
      );
      if (groupRows.length === 0) {
        return res.status(400).json({ error: '分组不存在或无权使用' });
      }
    }

    const [result] = await pool.query(
      'UPDATE contacts SET name = ?, email = ?, phone = ?, company = ?, notes = ?, group_id = ? WHERE id = ? AND user_id = ?',
      [name, email, phone || null, company || null, notes || null, groupIdValue, req.params.id, req.user.id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: '联系人不存在' });
    }
    res.json({ message: '联系人更新成功' });
  } catch (err) {
    console.error('更新联系人失败:', err);
    res.status(500).json({ error: '更新联系人失败' });
  }
});

// 删除联系人
router.delete('/:id', async (req, res) => {
  try {
    const [result] = await pool.query(
      'DELETE FROM contacts WHERE id = ? AND user_id = ?',
      [req.params.id, req.user.id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: '联系人不存在' });
    }
    res.json({ message: '联系人删除成功' });
  } catch (err) {
    console.error('删除联系人失败:', err);
    res.status(500).json({ error: '删除联系人失败' });
  }
});

// ====== 联系人画像 ======

// 获取联系人画像（统计数据 + AI分析）
router.get('/:id/profile', async (req, res) => {
  try {
    const contactId = parseInt(req.params.id);

    // 获取联系人信息
    const [contacts] = await pool.query(
      'SELECT id, user_id, name, email, phone, company, notes, group_id, created_at FROM contacts WHERE id = ? AND user_id = ?',
      [contactId, req.user.id]
    );
    if (contacts.length === 0) {
      return res.status(404).json({ error: '联系人不存在' });
    }
    const contact = contacts[0];
    const email = contact.email;

    // 1. 收件箱：对方发给我的邮件
    const [receivedEmails] = await pool.query(
      'SELECT id, subject, body_text, body_html, received_at FROM inbox_emails WHERE user_id = ? AND from_email = ? ORDER BY received_at ASC',
      [req.user.id, email]
    );

    // 2. 发送记录：我发给对方的邮件
    const [sentEmails] = await pool.query(
      "SELECT id, subject, body_text, body_html, sent_at FROM email_logs WHERE user_id = ? AND to_email LIKE ? AND status = 'success' ORDER BY sent_at ASC",
      [req.user.id, '%' + email + '%']
    );

    // 3. 计算统计数据
    const stats = computeContactStats(receivedEmails, sentEmails);

    // 4. 检查是否配置了 AI
    const [aiConfigs] = await pool.query(
      'SELECT api_key_encrypted, encryption_iv, api_base_url, model FROM ai_configs WHERE user_id = ?',
      [req.user.id]
    );

    const profile = {
      contact: {
        id: contact.id,
        name: contact.name,
        email: contact.email,
        phone: contact.phone,
        company: contact.company,
        notes: contact.notes,
        createdAt: contact.created_at
      },
      stats: stats,
      aiConfigured: aiConfigs.length > 0,
      topics: null,
      summary: null
    };

    // 5. 如果配置了 AI，调用 AI 生成话题偏好和画像总结
    if (aiConfigs.length > 0) {
      try {
        const aiResult = await generateAiProfile(aiConfigs[0], contact, receivedEmails, sentEmails);
        profile.topics = aiResult.topics;
        profile.summary = aiResult.summary;
      } catch (aiErr) {
        console.error('AI生成画像失败:', aiErr.message);
        profile.aiError = 'AI分析失败: ' + aiErr.message;
      }
    }

    res.json({ profile: profile });
  } catch (err) {
    console.error('获取联系人画像失败:', err);
    res.status(500).json({ error: '获取联系人画像失败: ' + err.message });
  }
});

/**
 * 计算联系人统计数据
 */
function computeContactStats(receivedEmails, sentEmails) {
  const receivedCount = receivedEmails.length;
  const sentCount = sentEmails.length;
  const totalCount = receivedCount + sentCount;

  // 最近联系时间
  let lastContactAt = null;
  const allDates = []
    .concat(receivedEmails.map(function (e) { return e.received_at ? new Date(e.received_at) : null; }))
    .concat(sentEmails.map(function (e) { return e.sent_at ? new Date(e.sent_at) : null; }))
    .filter(function (d) { return d !== null; });
  if (allDates.length > 0) {
    lastContactAt = new Date(Math.max.apply(null, allDates));
  }

  // 主动联系占比：我主动发起的邮件数 / 总邮件数
  const initiativeRate = totalCount > 0 ? Math.round((sentCount / totalCount) * 100) : 0;

  // 回复率：对方发给我的邮件中，我回复了的比例
  // 简化算法：对方发给我的每封邮件，如果在之后7天内我发给对方一封邮件，算作已回复
  let repliedCount = 0;
  for (const received of receivedEmails) {
    if (!received.received_at) continue;
    const receivedTime = new Date(received.received_at).getTime();
    const sevenDaysLater = receivedTime + 7 * 24 * 60 * 60 * 1000;
    for (const sent of sentEmails) {
      if (!sent.sent_at) continue;
      const sentTime = new Date(sent.sent_at).getTime();
      if (sentTime >= receivedTime && sentTime <= sevenDaysLater) {
        repliedCount++;
        break;
      }
    }
  }
  const replyRate = receivedCount > 0 ? Math.round((repliedCount / receivedCount) * 100) : 0;

  // 平均回复时长：我收到对方邮件后，到我回复的时间差的平均值
  const replyDurations = [];
  for (const received of receivedEmails) {
    if (!received.received_at) continue;
    const receivedTime = new Date(received.received_at).getTime();
    const sevenDaysLater = receivedTime + 7 * 24 * 60 * 60 * 1000;
    for (const sent of sentEmails) {
      if (!sent.sent_at) continue;
      const sentTime = new Date(sent.sent_at).getTime();
      if (sentTime >= receivedTime && sentTime <= sevenDaysLater) {
        replyDurations.push(sentTime - receivedTime);
        break;
      }
    }
  }
  let avgReplyHours = null;
  if (replyDurations.length > 0) {
    const avgMs = replyDurations.reduce(function (a, b) { return a + b; }, 0) / replyDurations.length;
    avgReplyHours = Math.round((avgMs / (60 * 60 * 1000)) * 10) / 10;
  }

  // 联系频率趋势：按月统计最近12个月的邮件数
  const monthlyTrend = [];
  const now = new Date();
  for (let i = 11; i >= 0; i--) {
    const monthStart = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const monthEnd = new Date(now.getFullYear(), now.getMonth() - i + 1, 1);
    const monthLabel = monthStart.getFullYear() + '-' + String(monthStart.getMonth() + 1).padStart(2, '0');

    let count = 0;
    receivedEmails.forEach(function (e) {
      if (!e.received_at) return;
      const t = new Date(e.received_at);
      if (t >= monthStart && t < monthEnd) count++;
    });
    sentEmails.forEach(function (e) {
      if (!e.sent_at) return;
      const t = new Date(e.sent_at);
      if (t >= monthStart && t < monthEnd) count++;
    });
    monthlyTrend.push({ month: monthLabel, count: count });
  }

  return {
    receivedCount: receivedCount,
    sentCount: sentCount,
    totalCount: totalCount,
    lastContactAt: lastContactAt,
    initiativeRate: initiativeRate,
    replyRate: replyRate,
    repliedCount: repliedCount,
    avgReplyHours: avgReplyHours,
    monthlyTrend: monthlyTrend
  };
}

/**
 * 调用 AI 生成话题偏好和画像总结
 */
async function generateAiProfile(aiConfig, contact, receivedEmails, sentEmails) {
  const apiKey = decrypt(aiConfig.api_key_encrypted, aiConfig.encryption_iv);
  const baseUrl = aiConfig.api_base_url || 'https://api.deepseek.com';
  const model = aiConfig.model || 'deepseek-v4-flash';

  // H-2：与 ai.js 一致 —— 出站前校验 baseUrl 不指向内网/保留地址
  const { assertPublicHttpUrl } = require('../utils/netGuard');
  await assertPublicHttpUrl(baseUrl, 'AI API');

  // 构建邮件摘要（限制数量和长度，避免 token 过多）
  const maxEmails = 30;
  const maxBodyLength = 500;

  function buildEmailDigest(emails, direction) {
    const list = emails.slice(-maxEmails); // 取最近的邮件
    return list.map(function (e, idx) {
      var body = e.body_text || '';
      if (!body && e.body_html) {
        body = e.body_html.replace(/<[^>]*>/g, '');
      }
      if (body.length > maxBodyLength) body = body.substring(0, maxBodyLength) + '...';
      var date = e.received_at || e.sent_at || '未知时间';
      return '[' + direction + ' #' + (idx + 1) + '] 时间:' + date + ' | 主题:' + (e.subject || '(无主题)') + ' | 正文:' + body;
    }).join('\n');
  }

  const receivedDigest = buildEmailDigest(receivedEmails, '对方发给我');
  const sentDigest = buildEmailDigest(sentEmails, '我发给对方');

  const systemPrompt = '你是一个专业的联系人关系分析助手。根据用户与某联系人的邮件往来记录，分析该联系人的话题偏好并生成画像总结。\n\n你必须严格按照以下JSON格式返回结果，不要添加任何其他内容、不要使用markdown代码块：\n\n{"topics": ["话题1", "话题2", "话题3", "话题4", "话题5"], "summary": "一段200-300字的联系人画像总结"}\n\n要求：\n1. topics：提取3-5个该联系人的高频话题或讨论主题，每个话题用简短的词组表示（如"项目进度"、"合同条款"、"日常问候"等）\n2. summary：基于邮件内容，概括该联系人与用户的关系、沟通风格、性格特点、关注重点等，语气客观专业，200-300字';

  const userPrompt = '联系人信息：\n姓名：' + contact.name + '\n邮箱：' + contact.email + (contact.company ? '\n公司：' + contact.company : '') + (contact.notes ? '\n备注：' + contact.notes : '') + '\n\n邮件往来记录（共' + (receivedEmails.length + sentEmails.length) + '封，对方发给我' + receivedEmails.length + '封，我发给对方' + sentEmails.length + '封）：\n\n' + receivedDigest + '\n\n' + sentDigest + '\n\n请分析该联系人的话题偏好并生成画像总结。';

  const response = await fetch(baseUrl + '/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + apiKey
    },
    body: JSON.stringify({
      model: model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ],
      temperature: 0.7,
      max_tokens: 1024
    })
  });

  if (!response.ok) {
    const errorData = await response.json().catch(function () { return {}; });
    throw new Error(errorData.error ? errorData.error.message : ('HTTP ' + response.status));
  }

  const data = await response.json();
  let content = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content ? data.choices[0].message.content : '';
  content = content.trim();

  // 清理可能的 markdown 代码块
  const codeMatch = content.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (codeMatch) content = codeMatch[1].trim();

  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch (e) {
    // JSON 解析失败，尝试提取 JSON 部分
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        parsed = JSON.parse(jsonMatch[0]);
      } catch (e2) {
        return { topics: [], summary: content };
      }
    } else {
      return { topics: [], summary: content };
    }
  }

  return {
    topics: Array.isArray(parsed.topics) ? parsed.topics.slice(0, 8) : [],
    summary: parsed.summary || ''
  };
}

module.exports = router;
