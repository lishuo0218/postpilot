/**
 * 新版知识库数据库初始化与旧版数据平滑迁移
 *
 * 五大核心模块：
 * 1. kb_profiles      - 我的档案与风格（含个人写作风格画像 & 常用语）
 * 2. kb_contacts      - 联系人画像（按邮箱/姓名聚合，支持手动锁定）
 * 3. kb_topics        - 事项与主题脉络（状态、摘要、待办承诺、演进时间线）
 * 4. kb_documents     - 参考资料与文档（手动笔记、上传文档、邮件附件解析及切片）
 * 5. kb_change_logs   - AI 学习动态（完整溯源与一键回滚快照）
 * 辅助表：
 * 6. kb_settings          - 用户自动学习总开关与分渠道开关
 * 7. kb_processed_sources - 已处理来源去重记录（防止重复学习）
 */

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

function buildMigrationChunks(text, maxChunkChars = 800) {
  const str = String(text || '').trim();
  if (!str) return [];
  if (str.length <= maxChunkChars) {
    return [{ idx: 0, heading: '', text: str }];
  }
  const chunks = [];
  let offset = 0;
  let idx = 0;
  while (offset < str.length) {
    const slice = str.slice(offset, offset + maxChunkChars);
    chunks.push({ idx: idx++, heading: '', text: slice });
    if (offset + maxChunkChars >= str.length) break;
    offset += Math.max(200, maxChunkChars - 100);
  }
  return chunks;
}

function extractEmailFromText(text) {
  if (!text) return '';
  const match = String(text).match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  return match ? match[0].toLowerCase() : '';
}

function extractContactName(title, content) {
  let name = String(title || '').trim();
  name = name.replace(/^(与|给|关于|联系人|收件人)[:：\s]*/, '');
  name = name.replace(/(的)?(关系|沟通偏好|偏好|画像|信息|资料)$/, '').trim();
  if (name && name.length <= 50) return name;
  const email = extractEmailFromText(content);
  if (email) return email.split('@')[0];
  return String(title || '未命名联系人').slice(0, 50);
}

/**
 * 创建新版知识库所需的全部表结构
 */
async function initKnowledgeTables(connection) {
  await connection.query(`
    CREATE TABLE IF NOT EXISTS kb_settings (
      user_id INT PRIMARY KEY,
      auto_learn_enabled TINYINT(1) NOT NULL DEFAULT 1,
      learn_from_sent TINYINT(1) NOT NULL DEFAULT 1,
      learn_from_inbox TINYINT(1) NOT NULL DEFAULT 1,
      learn_from_chat TINYINT(1) NOT NULL DEFAULT 1,
      legacy_migrated TINYINT(1) NOT NULL DEFAULT 0,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS kb_profiles (
      user_id INT PRIMARY KEY,
      name VARCHAR(100) DEFAULT NULL,
      title VARCHAR(100) DEFAULT NULL,
      company VARCHAR(200) DEFAULT NULL,
      department VARCHAR(200) DEFAULT NULL,
      contact_info VARCHAR(300) DEFAULT NULL,
      signature_html TEXT DEFAULT NULL,
      default_tone VARCHAR(50) DEFAULT NULL,
      default_language VARCHAR(50) DEFAULT '中文',
      use_honorific TINYINT(1) DEFAULT 1,
      other_info TEXT DEFAULT NULL,
      learned_style JSON DEFAULT NULL,
      common_phrases JSON DEFAULT NULL,
      manual_fields JSON DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS kb_contacts (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      email VARCHAR(255) NOT NULL DEFAULT '',
      name VARCHAR(100) NOT NULL DEFAULT '',
      company VARCHAR(200) DEFAULT NULL,
      title VARCHAR(150) DEFAULT NULL,
      relationship VARCHAR(100) DEFAULT NULL,
      preferred_address VARCHAR(100) DEFAULT NULL,
      communication_pref TEXT DEFAULT NULL,
      manual_notes TEXT DEFAULT NULL,
      ai_summary TEXT DEFAULT NULL,
      tags JSON DEFAULT NULL,
      source ENUM('manual','auto','hybrid') NOT NULL DEFAULT 'manual',
      manual_locked TINYINT(1) NOT NULL DEFAULT 0,
      interaction_count INT NOT NULL DEFAULT 0,
      last_interacted_at DATETIME DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_user_email (user_id, email),
      INDEX idx_user_name (user_id, name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS kb_topics (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      topic_key VARCHAR(150) DEFAULT NULL,
      title VARCHAR(200) NOT NULL,
      status ENUM('active','pending','archived') NOT NULL DEFAULT 'active',
      summary TEXT NOT NULL,
      commitments JSON DEFAULT NULL,
      related_emails JSON DEFAULT NULL,
      timeline JSON DEFAULT NULL,
      tags JSON DEFAULT NULL,
      source ENUM('manual','auto','hybrid') NOT NULL DEFAULT 'manual',
      manual_locked TINYINT(1) NOT NULL DEFAULT 0,
      last_activity_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_user_status (user_id, status, updated_at),
      INDEX idx_user_key (user_id, topic_key)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS kb_documents (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      title VARCHAR(255) NOT NULL,
      doc_type ENUM('note','upload','attachment','faq') NOT NULL DEFAULT 'note',
      file_name VARCHAR(255) DEFAULT NULL,
      file_size INT DEFAULT NULL,
      summary TEXT DEFAULT NULL,
      key_points JSON DEFAULT NULL,
      content LONGTEXT NOT NULL,
      chunks JSON DEFAULT NULL,
      tags JSON DEFAULT NULL,
      source_email_id INT DEFAULT NULL,
      source ENUM('manual','auto') NOT NULL DEFAULT 'manual',
      manual_locked TINYINT(1) NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_user_type (user_id, doc_type, updated_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS kb_change_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      target_type ENUM('profile','contact','topic','document') NOT NULL,
      target_id INT NOT NULL DEFAULT 0,
      target_title VARCHAR(255) NOT NULL DEFAULT '',
      action ENUM('create','update') NOT NULL,
      summary VARCHAR(500) NOT NULL,
      source_type ENUM('sent_email','inbox_email','compose_chat','agent_chat','wecom_chat','attachment','upload','legacy_migration') NOT NULL,
      source_id VARCHAR(100) DEFAULT NULL,
      source_title VARCHAR(300) DEFAULT NULL,
      before_snapshot JSON DEFAULT NULL,
      after_snapshot JSON DEFAULT NULL,
      reverted TINYINT(1) NOT NULL DEFAULT 0,
      reverted_at DATETIME DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_user_created (user_id, created_at),
      INDEX idx_user_target (user_id, target_type, target_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS kb_processed_sources (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      source_key VARCHAR(191) NOT NULL,
      processed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uk_user_source (user_id, source_key)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
}

/**
 * 将旧版 ai_user_profile 与 ai_knowledge_notes 无损迁移到新版五大模块（按用户幂等执行一次）
 */
async function migrateLegacyKnowledgeData(connection) {
  let profileUsers = [];
  let noteUsers = [];

  try {
    const [pRows] = await connection.query('SELECT DISTINCT user_id FROM ai_user_profile');
    profileUsers = pRows.map((r) => r.user_id);
  } catch (e) {
    // 旧表不存在则跳过
  }

  try {
    const [nRows] = await connection.query('SELECT DISTINCT user_id FROM ai_knowledge_notes');
    noteUsers = nRows.map((r) => r.user_id);
  } catch (e) {
    // 旧表不存在则跳过
  }

  const allUserIds = Array.from(new Set([...profileUsers, ...noteUsers]));
  if (allUserIds.length === 0) return;

  for (const userId of allUserIds) {
    // 检查是否已迁移
    const [settingRows] = await connection.query(
      'SELECT legacy_migrated FROM kb_settings WHERE user_id = ?',
      [userId]
    );
    if (settingRows.length > 0 && settingRows[0].legacy_migrated === 1) {
      continue;
    }

    let migratedCount = 0;

    // 1. 迁移个人档案
    let legacyProfile = null;
    try {
      const [pRows] = await connection.query(
        'SELECT * FROM ai_user_profile WHERE user_id = ? LIMIT 1',
        [userId]
      );
      if (pRows.length > 0) legacyProfile = pRows[0];
    } catch (e) {}

    // 2. 读取旧版笔记
    let legacyNotes = [];
    try {
      const [nRows] = await connection.query(
        'SELECT * FROM ai_knowledge_notes WHERE user_id = ? ORDER BY created_at ASC',
        [userId]
      );
      legacyNotes = nRows;
    } catch (e) {}

    const commonPhrases = [];
    const learnedStyleNotes = [];

    // 迁移笔记：先收集常用语与写作偏好，同时插入联系人和文档
    for (const note of legacyNotes) {
      const category = note.category || '其他';
      const title = String(note.title || '').trim() || '未命名笔记';
      const content = String(note.content || '').trim();
      const tags = safeParseJson(note.tags, []);
      const isAuto = note.source === 'auto';
      const createdAt = note.created_at || new Date();
      const updatedAt = note.updated_at || createdAt;

      if (!content && !title) continue;

      if (category === '收件人关系') {
        const email = extractEmailFromText(title + ' ' + content);
        const contactName = extractContactName(title, content);
        const manualNotes = isAuto ? null : content;
        const aiSummary = isAuto ? content : null;
        await connection.query(
          `INSERT INTO kb_contacts
           (user_id, email, name, relationship, manual_notes, ai_summary, tags, source, manual_locked, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            userId,
            email,
            contactName,
            title.slice(0, 100),
            manualNotes,
            aiSummary,
            JSON.stringify(Array.isArray(tags) ? tags : []),
            isAuto ? 'auto' : 'manual',
            isAuto ? 0 : 1,
            createdAt,
            updatedAt,
          ]
        );
        migratedCount++;
      } else if (category === '常用语') {
        commonPhrases.push({
          id: 'migrated_' + note.id,
          title: title.slice(0, 80),
          content,
          scene: Array.isArray(tags) && tags.length > 0 ? String(tags[0]) : '通用',
          source: isAuto ? 'auto' : 'manual',
        });
        migratedCount++;
      } else {
        if (category === '写作偏好' && isAuto && content) {
          learnedStyleNotes.push(title + '：' + content);
        }
        const docTags = Array.isArray(tags) ? [...tags] : [];
        if (category && docTags.indexOf(category) === -1) {
          docTags.unshift(category);
        }
        const chunks = buildMigrationChunks(content);
        const summaryText = content.length > 180 ? content.slice(0, 180) + '...' : content;
        await connection.query(
          `INSERT INTO kb_documents
           (user_id, title, doc_type, summary, key_points, content, chunks, tags, source, manual_locked, created_at, updated_at)
           VALUES (?, ?, 'note', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            userId,
            title.slice(0, 255),
            summaryText,
            JSON.stringify([]),
            content,
            JSON.stringify(chunks),
            JSON.stringify(docTags),
            isAuto ? 'auto' : 'manual',
            isAuto ? 0 : 1,
            createdAt,
            updatedAt,
          ]
        );
        migratedCount++;
      }
    }

    // 写入 kb_profiles
    const [existingProfileRows] = await connection.query(
      'SELECT user_id FROM kb_profiles WHERE user_id = ?',
      [userId]
    );
    if (existingProfileRows.length === 0 && (legacyProfile || commonPhrases.length > 0 || learnedStyleNotes.length > 0)) {
      const p = legacyProfile || {};
      const manualFields = [];
      ['name', 'title', 'company', 'department', 'signature_html', 'default_tone', 'default_language', 'other_info'].forEach((k) => {
        if (p[k]) manualFields.push(k);
      });
      if (legacyProfile && p.use_honorific !== undefined && p.use_honorific !== null) {
        manualFields.push('use_honorific');
      }

      const learnedStyle = learnedStyleNotes.length > 0
        ? {
            habits: learnedStyleNotes.slice(0, 12),
            summary: '从旧版写作偏好记忆平滑迁移',
            updated_at: new Date().toISOString(),
          }
        : null;

      await connection.query(
        `INSERT INTO kb_profiles
         (user_id, name, title, company, department, signature_html, default_tone, default_language, use_honorific, other_info, learned_style, common_phrases, manual_fields)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          p.name || null,
          p.title || null,
          p.company || null,
          p.department || null,
          p.signature_html || null,
          p.default_tone || null,
          p.default_language || '中文',
          p.use_honorific === undefined || p.use_honorific === null ? 1 : p.use_honorific,
          p.other_info || null,
          learnedStyle ? JSON.stringify(learnedStyle) : null,
          JSON.stringify(commonPhrases),
          JSON.stringify(manualFields),
        ]
      );
      if (legacyProfile) migratedCount++;
    }

    // 标记已迁移
    await connection.query(
      `INSERT INTO kb_settings (user_id, legacy_migrated) VALUES (?, 1)
       ON DUPLICATE KEY UPDATE legacy_migrated = 1`,
      [userId]
    );

    // 写入迁移日志
    if (migratedCount > 0) {
      await connection.query(
        `INSERT INTO kb_change_logs
         (user_id, target_type, target_id, target_title, action, summary, source_type, source_id, source_title)
         VALUES (?, 'profile', ?, '旧版知识库迁移', 'create', ?, 'legacy_migration', 'legacy', '系统启动自动平滑迁移')`,
        [userId, userId, `已自动将旧版个人档案与笔记（共 ${migratedCount} 项）无损迁移至新版五大模块`]
      );
      console.log(`[Knowledge] 用户 ${userId} 旧版知识库数据平滑迁移完成，共迁移 ${migratedCount} 项`);
    }
  }
}

module.exports = {
  initKnowledgeTables,
  migrateLegacyKnowledgeData,
};
