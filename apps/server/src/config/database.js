const mysql = require('mysql2/promise');
const { initKnowledgeTables, migrateLegacyKnowledgeData } = require('../services/knowledgeMigration');

const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'post_office',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  charset: 'utf8mb4'
});

async function initDatabase() {
  const connection = await pool.getConnection();
  try {
    // 用户体系已迁移到 auth-service，本地不再创建 users 表

    // ====== 安全日志表 ======
    await connection.query(`
      CREATE TABLE IF NOT EXISTS security_logs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT DEFAULT NULL,
        event_type VARCHAR(50) NOT NULL COMMENT "事件类型(login_success/login_failed/2fa_setup/2fa_verify/lockout/...)",
        ip_address VARCHAR(45) DEFAULT NULL,
        user_agent VARCHAR(500) DEFAULT NULL,
        details JSON DEFAULT NULL,
        success TINYINT(1) DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_user (user_id),
        INDEX idx_event_type (event_type),
        INDEX idx_created_at (created_at),
        INDEX idx_ip (ip_address)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // ====== 邮箱验证码表（用于邮箱2FA）======
    await connection.query(`
      CREATE TABLE IF NOT EXISTS email_verification_codes (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        code_hash VARCHAR(255) NOT NULL COMMENT "验证码哈希",
        purpose VARCHAR(50) NOT NULL DEFAULT '2fa' COMMENT "用途(2fa/password_reset/...)",
        expires_at DATETIME NOT NULL,
        attempts INT DEFAULT 0,
        used TINYINT(1) DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_user (user_id),
        INDEX idx_user_purpose (user_id, purpose),
        INDEX idx_expires (expires_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // ====== IP黑名单表（用于封禁恶意IP）======
    await connection.query(`
      CREATE TABLE IF NOT EXISTS ip_blacklist (
        id INT AUTO_INCREMENT PRIMARY KEY,
        ip_address VARCHAR(45) NOT NULL UNIQUE COMMENT "IP地址",
        reason VARCHAR(500) DEFAULT NULL COMMENT "封禁原因",
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        expires_at DATETIME DEFAULT NULL COMMENT "过期时间(NULL=永久封禁)",
        INDEX idx_ip (ip_address),
        INDEX idx_expires (expires_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS smtp_configs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        name VARCHAR(100) NOT NULL,
        host VARCHAR(255) NOT NULL,
        port INT NOT NULL DEFAULT 465,
        username VARCHAR(255) NOT NULL,
        sender_name VARCHAR(100) DEFAULT NULL,
        password_encrypted TEXT NOT NULL,
        encryption_iv VARCHAR(64) NOT NULL,
        secure TINYINT(1) DEFAULT 1,
        is_default TINYINT(1) DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_user_id (user_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS email_logs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        smtp_config_id INT,
        from_email VARCHAR(255),
        to_email TEXT NOT NULL,
        cc_email TEXT,
        bcc_email TEXT,
        subject VARCHAR(500),
        body_text LONGTEXT,
        body_html LONGTEXT,
        status ENUM('success', 'failed', 'pending', 'cancelled') NOT NULL,
        scheduled_at DATETIME DEFAULT NULL,
        error_message TEXT,
        sent_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_user_id (user_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // 兼容已有表：修改 status 枚举 + 添加 scheduled_at 列（兼容所有 MySQL 版本）
    try {
      await connection.query(`ALTER TABLE email_logs MODIFY COLUMN status ENUM('success', 'failed', 'pending', 'cancelled') NOT NULL`);
    } catch (modifyErr) {
      // 枚举值已包含则忽略
    }

    // 检查 scheduled_at 列是否存在
    const [checkCols] = await connection.query(`SHOW COLUMNS FROM email_logs LIKE 'scheduled_at'`);
    if (checkCols.length === 0) {
      try {
        await connection.query(`ALTER TABLE email_logs ADD COLUMN scheduled_at DATETIME DEFAULT NULL`);
        console.log('已添加列: scheduled_at');
      } catch (addErr) {
        console.error('添加列失败: scheduled_at', addErr.message);
      }
    }

    // 邮件追踪相关字段（兼容所有 MySQL 版本）
    const trackingColumns = [
      { name: 'tracking_id', def: 'VARCHAR(64) DEFAULT NULL' },
      { name: 'is_read', def: 'TINYINT(1) DEFAULT 0' },
      { name: 'read_count', def: 'INT DEFAULT 0' },
      { name: 'first_read_at', def: 'DATETIME DEFAULT NULL' },
      { name: 'last_read_at', def: 'DATETIME DEFAULT NULL' },
      { name: 'trackable', def: 'TINYINT(1) DEFAULT 1' },
      { name: 'batch_id', def: 'VARCHAR(64) DEFAULT NULL' }
    ];

    // 检查已有列
    const [existingCols] = await connection.query(`SHOW COLUMNS FROM email_logs`);
    const colNames = existingCols.map(function (c) { return c.Field; });

    for (const col of trackingColumns) {
      if (colNames.indexOf(col.name) === -1) {
        try {
          await connection.query(`ALTER TABLE email_logs ADD COLUMN ${col.name} ${col.def}`);
          console.log('已添加列: ' + col.name);
        } catch (addErr) {
          console.error('添加列失败: ' + col.name, addErr.message);
        }
      }
    }

    // 检查并添加索引
    const [existingIndexes] = await connection.query(`SHOW INDEX FROM email_logs`);
    const indexNames = existingIndexes.map(function (i) { return i.Key_name; });

    if (indexNames.indexOf('idx_tracking_id') === -1) {
      try {
        await connection.query(`ALTER TABLE email_logs ADD INDEX idx_tracking_id (tracking_id)`);
      } catch (idxErr) {
        console.error('添加索引失败: idx_tracking_id', idxErr.message);
      }
    }

    if (indexNames.indexOf('idx_batch_id') === -1) {
      try {
        await connection.query(`ALTER TABLE email_logs ADD INDEX idx_batch_id (batch_id)`);
      } catch (idxErr) {
        console.error('添加索引失败: idx_batch_id', idxErr.message);
      }
    }

    // 附件信息字段
    const attachmentColumns = [
      { name: 'attachments', def: 'JSON DEFAULT NULL' },
      { name: 'recipient_names', def: 'JSON DEFAULT NULL' }
    ];

    const [existingCols2] = await connection.query(`SHOW COLUMNS FROM email_logs`);
    const colNames2 = existingCols2.map(function (c) { return c.Field; });

    for (const col of attachmentColumns) {
      if (colNames2.indexOf(col.name) === -1) {
        try {
          await connection.query(`ALTER TABLE email_logs ADD COLUMN ${col.name} ${col.def}`);
          console.log('已添加列: ' + col.name);
        } catch (addErr) {
          console.error('添加列失败: ' + col.name, addErr.message);
        }
      }
    }

    // 将没有 tracking_id 的旧记录标记为不可追踪
    try {
      await connection.query(`UPDATE email_logs SET trackable = 0 WHERE tracking_id IS NULL AND status IN ('success', 'failed')`);
    } catch (updateErr) {
      console.error('更新旧记录失败:', updateErr.message);
    }

    // 邮件逐次阅读追踪事件表
    await connection.query(`
      CREATE TABLE IF NOT EXISTS email_tracking_events (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        email_log_id INT NOT NULL,
        tracking_id VARCHAR(64) NOT NULL,
        read_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        ip_address VARCHAR(64) DEFAULT NULL,
        location VARCHAR(255) DEFAULT NULL,
        user_agent VARCHAR(512) DEFAULT NULL,
        client_name VARCHAR(100) DEFAULT NULL,
        device_type VARCHAR(32) DEFAULT NULL,
        os_name VARCHAR(64) DEFAULT NULL,
        is_proxy TINYINT(1) NOT NULL DEFAULT 0,
        proxy_name VARCHAR(100) DEFAULT NULL,
        INDEX idx_email_log_id_read_at (email_log_id, read_at),
        INDEX idx_tracking_id (tracking_id),
        CONSTRAINT fk_tracking_events_log
          FOREIGN KEY (email_log_id) REFERENCES email_logs(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS email_templates (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        name VARCHAR(100) NOT NULL,
        subject VARCHAR(500) DEFAULT NULL,
        html_content LONGTEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_user_id (user_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS contact_groups (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        name VARCHAR(100) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_user_id (user_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS contacts (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        name VARCHAR(100) NOT NULL,
        email VARCHAR(255) NOT NULL,
        phone VARCHAR(50) DEFAULT NULL,
        company VARCHAR(200) DEFAULT NULL,
        notes TEXT DEFAULT NULL,
        group_id INT DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_user_id (user_id),
        FOREIGN KEY (group_id) REFERENCES contact_groups(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS holiday_greetings (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        holiday_key VARCHAR(100) NOT NULL,
        holiday_name VARCHAR(100) NOT NULL,
        holiday_type ENUM('solar', 'lunar', 'solar_term') NOT NULL DEFAULT 'solar',
        solar_month INT DEFAULT NULL,
        solar_day INT DEFAULT NULL,
        lunar_month INT DEFAULT NULL,
        lunar_day INT DEFAULT NULL,
        solar_term_index INT DEFAULT NULL,
        enabled TINYINT(1) DEFAULT 1,
        smtp_config_id INT DEFAULT NULL,
        send_time TIME DEFAULT '08:00:00',
        template_file VARCHAR(255) DEFAULT NULL,
        last_sent_year INT DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_user_id (user_id),
        UNIQUE KEY uk_user_holiday (user_id, holiday_key)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS holiday_exclusions (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        holiday_id INT NOT NULL,
        contact_id INT DEFAULT NULL,
        group_id INT DEFAULT NULL,
        INDEX idx_user_id (user_id),
        FOREIGN KEY (holiday_id) REFERENCES holiday_greetings(id) ON DELETE CASCADE,
        FOREIGN KEY (contact_id) REFERENCES contacts(id) ON DELETE CASCADE,
        FOREIGN KEY (group_id) REFERENCES contact_groups(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS ai_configs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        api_key_encrypted TEXT NOT NULL,
        encryption_iv VARCHAR(64) NOT NULL,
        api_base_url VARCHAR(500) DEFAULT 'https://api.deepseek.com',
        model VARCHAR(100) DEFAULT 'deepseek-v4-flash',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_user_id (user_id),
        UNIQUE KEY uk_user_ai (user_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // ====== 收件箱相关表 ======

    // smtp_configs 表增加 IMAP 字段（兼容已有表）
    const [smtpCols] = await connection.query(`SHOW COLUMNS FROM smtp_configs`);
    const smtpColNames = smtpCols.map(function (c) { return c.Field; });

    const imapColumns = [
      { name: 'imap_host', def: 'VARCHAR(255) DEFAULT NULL' },
      { name: 'imap_port', def: 'INT DEFAULT 993' },
      { name: 'imap_secure', def: 'TINYINT(1) DEFAULT 1' },
      // 邮箱 UIDVALIDITY：UID 仅在同一 UIDVALIDITY 下有效，变更时本地 UID 全部失效需全量重拉
      { name: 'imap_uidvalidity', def: 'INT UNSIGNED DEFAULT NULL' }
    ];

    for (const col of imapColumns) {
      if (smtpColNames.indexOf(col.name) === -1) {
        try {
          await connection.query(`ALTER TABLE smtp_configs ADD COLUMN ${col.name} ${col.def}`);
          console.log('已添加列: smtp_configs.' + col.name);
        } catch (addErr) {
          console.error('添加列失败: smtp_configs.' + col.name, addErr.message);
        }
      }
    }

    // 收件箱邮件表
    await connection.query(`
      CREATE TABLE IF NOT EXISTS inbox_emails (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        smtp_config_id INT NOT NULL,
        message_id VARCHAR(500) DEFAULT NULL,
        uid INT DEFAULT NULL,
        from_email VARCHAR(500) DEFAULT NULL,
        from_name VARCHAR(200) DEFAULT NULL,
        to_email TEXT,
        cc_email TEXT,
        subject VARCHAR(1000) DEFAULT NULL,
        body_text LONGTEXT,
        body_html LONGTEXT,
        attachments JSON DEFAULT NULL,
        is_read TINYINT(1) DEFAULT 0,
        received_at DATETIME DEFAULT NULL,
        synced_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_user_id (user_id),
        FOREIGN KEY (smtp_config_id) REFERENCES smtp_configs(id) ON DELETE CASCADE,
        UNIQUE KEY uk_config_uid (smtp_config_id, uid),
        INDEX idx_user_received (user_id, received_at),
        INDEX idx_user_unread (user_id, is_read)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // 收件箱同步设置表
    await connection.query(`
      CREATE TABLE IF NOT EXISTS inbox_settings (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        sync_interval INT DEFAULT 10,
        auto_sync TINYINT(1) DEFAULT 1,
        sync_range_days INT DEFAULT 30,
        last_sync_at DATETIME DEFAULT NULL,
        last_sync_status ENUM('success', 'failed', 'running') DEFAULT NULL,
        last_sync_error TEXT DEFAULT NULL,
        INDEX idx_user_id (user_id),
        UNIQUE KEY uk_user_inbox (user_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // 兼容已有表：为 inbox_settings 添加 sync_range_days 列
    const [inboxSettingsCols] = await connection.query(`SHOW COLUMNS FROM inbox_settings`);
    const inboxSettingsColNames = inboxSettingsCols.map(function (c) { return c.Field; });
    if (inboxSettingsColNames.indexOf('sync_range_days') === -1) {
      try {
        await connection.query(`ALTER TABLE inbox_settings ADD COLUMN sync_range_days INT DEFAULT 30`);
        console.log('已添加列: inbox_settings.sync_range_days');
      } catch (addErr) {
        console.error('添加列失败: inbox_settings.sync_range_days', addErr.message);
      }
    }

    // ====== 自动转发相关字段 ======
    // inbox_settings 增加自动转发开关和目标邮箱
    const forwardSettingsColumns = [
      { name: 'auto_forward_enabled', def: 'TINYINT(1) DEFAULT 0' },
      { name: 'forward_to_email', def: 'VARCHAR(255) DEFAULT NULL' }
    ];
    const [inboxSettingsCols2] = await connection.query(`SHOW COLUMNS FROM inbox_settings`);
    const inboxSettingsColNames2 = inboxSettingsCols2.map(function (c) { return c.Field; });
    for (const col of forwardSettingsColumns) {
      if (inboxSettingsColNames2.indexOf(col.name) === -1) {
        try {
          await connection.query(`ALTER TABLE inbox_settings ADD COLUMN ${col.name} ${col.def}`);
          console.log('已添加列: inbox_settings.' + col.name);
        } catch (addErr) {
          console.error('添加列失败: inbox_settings.' + col.name, addErr.message);
        }
      }
    }

    // IDLE 实时推送开关（独立于 auto_sync）
    if (inboxSettingsColNames2.indexOf('use_idle') === -1) {
      try {
        await connection.query(`ALTER TABLE inbox_settings ADD COLUMN use_idle TINYINT(1) DEFAULT 1`);
        console.log('已添加列: inbox_settings.use_idle');
      } catch (addErr) {
        console.error('添加列失败: inbox_settings.use_idle', addErr.message);
      }
    }

    // inbox_emails 增加转发状态标记（防重复转发）
    const [inboxEmailsCols] = await connection.query(`SHOW COLUMNS FROM inbox_emails`);
    const inboxEmailsColNames = inboxEmailsCols.map(function (c) { return c.Field; });
    if (inboxEmailsColNames.indexOf('forward_status') === -1) {
      try {
        await connection.query(`ALTER TABLE inbox_emails ADD COLUMN forward_status TINYINT(1) DEFAULT 0`);
        console.log('已添加列: inbox_emails.forward_status');
      } catch (addErr) {
        console.error('添加列失败: inbox_emails.forward_status', addErr.message);
      }
    }

    // email_logs 增加 is_forward 标记，区分自动转发记录
    const [emailLogsCols] = await connection.query(`SHOW COLUMNS FROM email_logs`);
    const emailLogsColNames = emailLogsCols.map(function (c) { return c.Field; });
    if (emailLogsColNames.indexOf('is_forward') === -1) {
      try {
        await connection.query(`ALTER TABLE email_logs ADD COLUMN is_forward TINYINT(1) DEFAULT 0`);
        console.log('已添加列: email_logs.is_forward');
      } catch (addErr) {
        console.error('添加列失败: email_logs.is_forward', addErr.message);
      }
    }

    // ====== 已发送邮件同步相关字段 ======
    // email_logs 增加 source（来源）、uid（IMAP UID）、message_id（邮件头Message-ID）、folder_name（文件夹名）
    const sentSyncColumns = [
      { name: 'source', def: "ENUM('local','server','api') DEFAULT 'local'" },
      { name: 'uid', def: 'INT DEFAULT NULL' },
      { name: 'message_id', def: 'VARCHAR(500) DEFAULT NULL' },
      { name: 'folder_name', def: 'VARCHAR(100) DEFAULT NULL' }
    ];
    const [emailLogsCols2] = await connection.query(`SHOW COLUMNS FROM email_logs`);
    const emailLogsColNames2 = emailLogsCols2.map(function (c) { return c.Field; });
    for (const col of sentSyncColumns) {
      if (emailLogsColNames2.indexOf(col.name) === -1) {
        try {
          await connection.query(`ALTER TABLE email_logs ADD COLUMN ${col.name} ${col.def}`);
          console.log('已添加列: email_logs.' + col.name);
        } catch (addErr) {
          console.error('添加列失败: email_logs.' + col.name, addErr.message);
        }
      }
    }

    // 修改 source 列的 ENUM 定义，加入 'api' 值
    try {
      const [sourceColInfo] = await connection.query(`SHOW COLUMNS FROM email_logs LIKE 'source'`);
      if (sourceColInfo.length > 0 && sourceColInfo[0].Type) {
        const currentType = sourceColInfo[0].Type;
        if (currentType.indexOf("'api'") === -1) {
          await connection.query(`ALTER TABLE email_logs MODIFY COLUMN source ENUM('local','server','api') DEFAULT 'local'`);
          console.log('已修改列: email_logs.source，新增 api 枚举值');
        }
      }
    } catch (modifyErr) {
      console.error('修改列失败: email_logs.source', modifyErr.message);
    }

    // 为已发送邮件同步添加去重索引（smtp_config_id + uid + folder_name）
    const [emailLogsIndexes] = await connection.query(`SHOW INDEX FROM email_logs`);
    const emailLogsIndexNames = emailLogsIndexes.map(function (i) { return i.Key_name; });
    if (emailLogsIndexNames.indexOf('idx_sent_config_uid_folder') === -1) {
      try {
        await connection.query(`ALTER TABLE email_logs ADD INDEX idx_sent_config_uid_folder (smtp_config_id, uid, folder_name)`);
        console.log('已添加索引: idx_sent_config_uid_folder');
      } catch (idxErr) {
        console.error('添加索引失败: idx_sent_config_uid_folder', idxErr.message);
      }
    }

    // 已发送邮件同步设置表
    await connection.query(`
      CREATE TABLE IF NOT EXISTS sent_sync_settings (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        sync_interval INT DEFAULT 10,
        auto_sync TINYINT(1) DEFAULT 1,
        sync_range_days INT DEFAULT 30,
        last_sync_at DATETIME DEFAULT NULL,
        last_sync_status ENUM('success', 'failed', 'running') DEFAULT NULL,
        last_sync_error TEXT DEFAULT NULL,
        INDEX idx_user_id (user_id),
        UNIQUE KEY uk_user_sent_sync (user_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // 转发重试队列表
    await connection.query(`
      CREATE TABLE IF NOT EXISTS forward_retry_queue (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        inbox_email_id INT NOT NULL,
        forward_to_email VARCHAR(255) NOT NULL,
        smtp_config_id INT NOT NULL,
        retry_count INT DEFAULT 0,
        max_retries INT DEFAULT 3,
        next_retry_at DATETIME NOT NULL,
        last_error TEXT DEFAULT NULL,
        status ENUM('pending', 'success', 'failed') DEFAULT 'pending',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_user_id (user_id),
        FOREIGN KEY (inbox_email_id) REFERENCES inbox_emails(id) ON DELETE CASCADE,
        FOREIGN KEY (smtp_config_id) REFERENCES smtp_configs(id) ON DELETE CASCADE,
        INDEX idx_retry_time (next_retry_at, status),
        INDEX idx_user_status (user_id, status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // ====== 收件箱推送配置 ======
    const inboxPushSettingsColumns = [
      { name: 'wecom_push_enabled', def: 'TINYINT(1) DEFAULT 0' },
      { name: 'wecom_corp_id', def: 'VARCHAR(255) DEFAULT NULL' },
      { name: 'wecom_agent_id', def: 'VARCHAR(50) DEFAULT NULL' },
      { name: 'wecom_corp_secret_encrypted', def: 'TEXT DEFAULT NULL' },
      { name: 'wecom_encryption_iv', def: 'VARCHAR(64) DEFAULT NULL' },
      { name: 'wecom_to_user', def: 'VARCHAR(255) DEFAULT NULL' },
      { name: 'wecom_message_mode', def: "ENUM('personal', 'enterprise') NOT NULL DEFAULT 'personal'" },
      { name: 'feishu_push_enabled', def: 'TINYINT(1) NOT NULL DEFAULT 0' },
      { name: 'feishu_summary_enabled', def: 'TINYINT(1) NOT NULL DEFAULT 0' },
      { name: 'feishu_app_id', def: 'VARCHAR(128) DEFAULT NULL' },
      { name: 'feishu_app_secret_encrypted', def: 'TEXT DEFAULT NULL' },
      { name: 'feishu_receive_id', def: 'VARCHAR(128) DEFAULT NULL' }
    ];
    const [inboxSettingsCols3] = await connection.query(`SHOW COLUMNS FROM inbox_settings`);
    const inboxSettingsColNames3 = inboxSettingsCols3.map(function (c) { return c.Field; });
    for (const col of inboxPushSettingsColumns) {
      if (inboxSettingsColNames3.indexOf(col.name) === -1) {
        try {
          await connection.query(`ALTER TABLE inbox_settings ADD COLUMN ${col.name} ${col.def}`);
          console.log('已添加列: inbox_settings.' + col.name);
        } catch (addErr) {
          console.error('添加列失败: inbox_settings.' + col.name, addErr.message);
        }
      }
    }

    // inbox_settings 增加企业微信AI模型配置字段
    const [inboxSettingsCols4] = await connection.query(`SHOW COLUMNS FROM inbox_settings`);
    const inboxSettingsColNames4 = inboxSettingsCols4.map(function (c) { return c.Field; });
    if (inboxSettingsColNames4.indexOf('wecom_ai_model') === -1) {
      try {
        await connection.query(`ALTER TABLE inbox_settings ADD COLUMN wecom_ai_model VARCHAR(100) DEFAULT NULL`);
        console.log('已添加列: inbox_settings.wecom_ai_model');
      } catch (addErr) {
        console.error('添加列失败: inbox_settings.wecom_ai_model', addErr.message);
      }
    }

    // inbox_emails 增加企业微信推送状态标记（防重复推送）
    const [inboxEmailsCols2] = await connection.query(`SHOW COLUMNS FROM inbox_emails`);
    const inboxEmailsColNames2 = inboxEmailsCols2.map(function (c) { return c.Field; });
    if (inboxEmailsColNames2.indexOf('wecom_push_status') === -1) {
      try {
        await connection.query(`ALTER TABLE inbox_emails ADD COLUMN wecom_push_status TINYINT(1) DEFAULT 0`);
        console.log('已添加列: inbox_emails.wecom_push_status');
      } catch (addErr) {
        console.error('添加列失败: inbox_emails.wecom_push_status', addErr.message);
      }
    }

    // 企业微信推送重试队列表
    await connection.query(`
      CREATE TABLE IF NOT EXISTS wecom_push_retry_queue (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        inbox_email_id INT NOT NULL,
        retry_count INT DEFAULT 0,
        max_retries INT DEFAULT 3,
        next_retry_at DATETIME NOT NULL,
        last_error TEXT DEFAULT NULL,
        status ENUM('pending', 'success', 'failed') DEFAULT 'pending',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_user_id (user_id),
        FOREIGN KEY (inbox_email_id) REFERENCES inbox_emails(id) ON DELETE CASCADE,
        INDEX idx_retry_time (next_retry_at, status),
        INDEX idx_user_status (user_id, status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // ====== AI 个人知识库相关表 ======

    // 个人档案表（结构化：身份/签名/写作偏好/其他常用信息）
    await connection.query(`
      CREATE TABLE IF NOT EXISTS ai_user_profile (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        name VARCHAR(100) DEFAULT NULL COMMENT '姓名',
        title VARCHAR(100) DEFAULT NULL COMMENT '职位',
        company VARCHAR(200) DEFAULT NULL COMMENT '公司',
        department VARCHAR(200) DEFAULT NULL COMMENT '部门',
        signature_html TEXT DEFAULT NULL COMMENT '邮件签名(HTML片段)',
        default_tone VARCHAR(50) DEFAULT NULL COMMENT '默认语气(正式/轻松/亲切/商务)',
        default_language VARCHAR(50) DEFAULT '中文' COMMENT '默认语言',
        use_honorific TINYINT(1) DEFAULT 1 COMMENT '是否使用尊称(您)',
        other_info TEXT DEFAULT NULL COMMENT '其他常用信息',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_user_id (user_id),
        UNIQUE KEY uk_user_profile (user_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // 知识库笔记表（自由条目：标题+内容+分类+标签）
    await connection.query(`
      CREATE TABLE IF NOT EXISTS ai_knowledge_notes (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        title VARCHAR(200) NOT NULL COMMENT '标题',
        content TEXT NOT NULL COMMENT '内容',
        category VARCHAR(50) DEFAULT '其他' COMMENT '分类(个人身份/收件人关系/写作偏好/常用语/其他)',
        tags JSON DEFAULT NULL COMMENT '标签数组',
        source ENUM('manual', 'auto') DEFAULT 'manual' COMMENT '来源(手动/自动学习)',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_user_id (user_id),
        INDEX idx_user_category (user_id, category)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // 自动提取记忆去重表（记录已提取的关键信息指纹，避免重复入库）
    await connection.query(`
      CREATE TABLE IF NOT EXISTS ai_memory_extractions (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        note_id INT DEFAULT NULL COMMENT '关联的笔记ID',
        fingerprint VARCHAR(64) NOT NULL COMMENT '信息指纹(md5去重用)',
        category VARCHAR(50) NOT NULL COMMENT '分类',
        summary VARCHAR(500) NOT NULL COMMENT '提取摘要',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_user_id (user_id),
        FOREIGN KEY (note_id) REFERENCES ai_knowledge_notes(id) ON DELETE SET NULL,
        UNIQUE KEY uk_user_fingerprint (user_id, fingerprint),
        INDEX idx_user_category (user_id, category)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // ====== 第四阶段：监控与告警相关表 ======

    // 安全告警记录表
    await connection.query(`
      CREATE TABLE IF NOT EXISTS security_alerts (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT DEFAULT NULL COMMENT '关联用户ID（未登录事件为NULL）',
        alert_type VARCHAR(50) NOT NULL COMMENT '告警类型(login_brute_force/new_device/anomaly_location/2fa_anomaly/sensitive_operation/new_login)',
        severity ENUM('low', 'medium', 'high') NOT NULL DEFAULT 'medium' COMMENT '告警级别',
        title VARCHAR(200) NOT NULL COMMENT '告警标题',
        description TEXT DEFAULT NULL COMMENT '告警描述',
        ip_address VARCHAR(45) DEFAULT NULL,
        location VARCHAR(200) DEFAULT NULL COMMENT 'IP地理位置',
        device_fingerprint VARCHAR(64) DEFAULT NULL COMMENT '设备指纹',
        user_agent VARCHAR(500) DEFAULT NULL,
        details JSON DEFAULT NULL COMMENT '附加详情',
        is_read TINYINT(1) DEFAULT 0 COMMENT '是否已读',
        notified_wecom TINYINT(1) DEFAULT 0 COMMENT '已推送企业微信',
        notified_email TINYINT(1) DEFAULT 0 COMMENT '已发送告警邮件',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_user (user_id),
        INDEX idx_type (alert_type),
        INDEX idx_severity (severity),
        INDEX idx_created_at (created_at),
        INDEX idx_unread (user_id, is_read)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // 登录历史表（用于新设备/异地登录检测）
    await connection.query(`
      CREATE TABLE IF NOT EXISTS login_history (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        ip_address VARCHAR(45) NOT NULL,
        location VARCHAR(200) DEFAULT NULL COMMENT 'IP地理位置',
        device_fingerprint VARCHAR(64) DEFAULT NULL COMMENT '设备指纹',
        user_agent VARCHAR(500) DEFAULT NULL,
        event_type VARCHAR(50) NOT NULL COMMENT '事件类型(login_success/login_failed/...)',
        success TINYINT(1) DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_user (user_id),
        INDEX idx_user_fingerprint (user_id, device_fingerprint),
        INDEX idx_user_ip (user_id, ip_address),
        INDEX idx_created_at (created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // 告警冷却记录表（用于30分钟去重）
    await connection.query(`
      CREATE TABLE IF NOT EXISTS alert_cooldowns (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT DEFAULT NULL,
        alert_type VARCHAR(50) NOT NULL,
        alert_key VARCHAR(200) NOT NULL COMMENT '去重键(userId:type:ip等)',
        last_alert_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uk_alert_key (alert_key),
        INDEX idx_user_type (user_id, alert_type)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // ====== API Token 表（服务间调用认证）======
    await connection.query(`
      CREATE TABLE IF NOT EXISTS api_tokens (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL COMMENT '所属用户ID',
        name VARCHAR(100) NOT NULL COMMENT 'Token名称',
        app_id VARCHAR(100) DEFAULT NULL COMMENT '应用标识(如aasgym)',
        token_hash VARCHAR(64) NOT NULL COMMENT 'Token哈希(sha256)',
        is_active TINYINT(1) DEFAULT 1 COMMENT '是否启用',
        expires_at DATETIME DEFAULT NULL COMMENT '过期时间(NULL=永不过期)',
        last_used_at DATETIME DEFAULT NULL COMMENT '最后使用时间',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_token_hash (token_hash),
        INDEX idx_user (user_id),
        INDEX idx_app_id (app_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // ====== OIDC Back-Channel Logout 会话撤销表 ======
    // 认证中心登出广播（logout_token）按 OP 会话 sid 写入；本地 JWT 内嵌同款 sid，命中即拒绝
    await connection.query(`
      CREATE TABLE IF NOT EXISTS oidc_revoked_sids (
        sid VARCHAR(64) PRIMARY KEY,
        sub VARCHAR(32) NOT NULL DEFAULT '',
        revoked_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        expires_at DATETIME NOT NULL,
        INDEX idx_expires (expires_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // ====== 多用户白名单表（审批制准入）======
    // 本地 users 表已随单用户化删除；多用户模式下身份全部来自认证中心 OIDC，
    // 登录时按 sub（认证中心用户ID）在本表三态校验：pending 等待审批 / approved 放行 / blocked 拒绝。
    // 拉黑/移除仅禁登录，业务数据保留（可随时恢复）。
    await connection.query(`
      CREATE TABLE IF NOT EXISTS allowed_users (
        user_id INT PRIMARY KEY COMMENT '认证中心用户ID(OIDC sub)',
        username VARCHAR(64) DEFAULT NULL,
        nickname VARCHAR(128) DEFAULT NULL,
        email VARCHAR(255) DEFAULT NULL,
        status ENUM('pending','approved','blocked') NOT NULL DEFAULT 'pending',
        approved_by INT DEFAULT NULL COMMENT '审批人user_id',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_status (status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS beta_invites (
        id INT AUTO_INCREMENT PRIMARY KEY,
        code_hash CHAR(64) NOT NULL UNIQUE,
        suffix CHAR(6) NOT NULL,
        created_by INT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        expires_at DATETIME NOT NULL,
        used_by INT DEFAULT NULL,
        used_at DATETIME DEFAULT NULL,
        revoked_at DATETIME DEFAULT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // 预置管理员（user 1，存量数据归属者）为已批准
    await connection.query(`
      INSERT IGNORE INTO allowed_users (user_id, status, approved_by)
      VALUES (1, 'approved', 1)
    `);

    // ====== 本地账密登录用户表（AUTH_MODE=local 时使用）======
    await connection.query(`
      CREATE TABLE IF NOT EXISTS local_users (
        id INT AUTO_INCREMENT PRIMARY KEY,
        username VARCHAR(64) NOT NULL UNIQUE,
        password_hash VARCHAR(255) NOT NULL,
        nickname VARCHAR(128) DEFAULT NULL,
        email VARCHAR(255) DEFAULT NULL,
        role VARCHAR(32) NOT NULL DEFAULT 'user',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // ====== OIDC 非数字 sub 映射表（兼容 Keycloak / Authentik 等 UUID sub）======
    await connection.query(`
      CREATE TABLE IF NOT EXISTS oidc_subject_map (
        sub VARCHAR(191) PRIMARY KEY,
        user_id INT NOT NULL UNIQUE,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // ====== 飞书工作台免登身份绑定表 ======
    await connection.query(`
      CREATE TABLE IF NOT EXISTS feishu_identity_map (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        tenant_key VARCHAR(128) NOT NULL,
        open_id VARCHAR(128) NOT NULL,
        union_id VARCHAR(128) DEFAULT NULL,
        feishu_name VARCHAR(255) DEFAULT NULL,
        feishu_email VARCHAR(255) DEFAULT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uk_feishu_tenant_open (tenant_key, open_id),
        UNIQUE KEY uk_feishu_user (user_id),
        INDEX idx_feishu_union (tenant_key, union_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // ====== 新版全能个人知识库表结构 & 旧版数据平滑迁移 ======
    await initKnowledgeTables(connection);
    await migrateLegacyKnowledgeData(connection);

    console.log('数据库表初始化完成');
  } finally {
    connection.release();
  }
}

module.exports = { pool, initDatabase };
