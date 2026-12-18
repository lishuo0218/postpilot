/**
 * 迁移脚本：将本地用户ID映射到auth-service用户ID，删除外键约束，删除users表
 *
 * 映射规则：本地 users 表中的 username 对应 auth-service 中的同一 username
 * 需要先查询本地 users 表建立映射，然后更新所有业务表的 user_id
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { pool } = require('../apps/server/src/config/database');
const axios = require('axios');

const AUTH_SERVICE_URL = (process.env.AUTH_SERVICE_URL || '').replace(/\/+$/, '');
if (!AUTH_SERVICE_URL) {
  console.error('请先在环境变量中配置 AUTH_SERVICE_URL');
  process.exit(1);
}
const SSO_API_KEY = process.env.SSO_API_KEY;

// 所有包含 user_id 列的表
const TABLES_WITH_USER_ID = [
  'smtp_configs',
  'email_logs',
  'email_templates',
  'contact_groups',
  'contacts',
  'holiday_greetings',
  'holiday_exclusions',
  'ai_configs',
  'inbox_emails',
  'inbox_settings',
  'sent_sync_settings',
  'forward_retry_queue',
  'wecom_push_retry_queue',
  'ai_user_profile',
  'ai_knowledge_notes',
  'ai_memory_extractions',
  'email_verification_codes',
  'login_history',
  'api_tokens',
  'security_logs',
  'security_alerts',
  'alert_cooldowns'
];

async function getUserIdMapping() {
  // 查询本地 users 表，获取 username -> id 映射
  const [localUsers] = await pool.query('SELECT id, username FROM users');
  const mapping = {};

  for (const user of localUsers) {
    try {
      // 查询 auth-service 获取该 username 的 auth-service ID
      const response = await axios.post(
        AUTH_SERVICE_URL + '/api/sso/validate',
        { username: user.username },
        { timeout: 5000, headers: { 'X-SSO-API-Key': SSO_API_KEY } }
      );

      if (response.data && response.data.valid && response.data.user) {
        mapping[user.id] = response.data.user.id;
        console.log(`映射: 本地 ${user.username}(id=${user.id}) -> auth-service(id=${response.data.user.id})`);
      } else {
        console.warn(`警告: auth-service中找不到用户 ${user.username}，跳过`);
      }
    } catch (err) {
      console.error(`查询auth-service失败 (${user.username}):`, err.message);
    }
  }

  return mapping;
}

async function dropForeignKeys() {
  // 查询所有引用 users 表的外键约束
  const [constraints] = await pool.query(`
    SELECT TABLE_NAME, CONSTRAINT_NAME
    FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE
    WHERE TABLE_SCHEMA = DATABASE()
      AND REFERENCED_TABLE_NAME = 'users'
  `);

  console.log(`找到 ${constraints.length} 个外键约束需要删除`);

  for (const constraint of constraints) {
    try {
      await pool.query(`ALTER TABLE \`${constraint.TABLE_NAME}\` DROP FOREIGN KEY \`${constraint.CONSTRAINT_NAME}\``);
      console.log(`已删除外键: ${constraint.TABLE_NAME}.${constraint.CONSTRAINT_NAME}`);
    } catch (err) {
      console.error(`删除外键失败: ${constraint.TABLE_NAME}.${constraint.CONSTRAINT_NAME}:`, err.message);
    }
  }
}

async function updateUserIds(mapping) {
  for (const [localId, authServiceId] of Object.entries(mapping)) {
    if (localId == authServiceId) {
      console.log(`本地ID ${localId} 与 auth-service ID ${authServiceId} 相同，无需更新`);
      continue;
    }

    for (const table of TABLES_WITH_USER_ID) {
      try {
        // 检查表是否存在
        const [tables] = await pool.query(`SHOW TABLES LIKE '${table}'`);
        if (tables.length === 0) continue;

        // 检查表是否有 user_id 列
        const [cols] = await pool.query(`SHOW COLUMNS FROM \`${table}\` LIKE 'user_id'`);
        if (cols.length === 0) continue;

        const [result] = await pool.query(
          `UPDATE \`${table}\` SET user_id = ? WHERE user_id = ?`,
          [authServiceId, localId]
        );
        if (result.affectedRows > 0) {
          console.log(`更新 ${table}: ${result.affectedRows} 行 user_id ${localId} -> ${authServiceId}`);
        }
      } catch (err) {
        console.error(`更新 ${table} 失败:`, err.message);
      }
    }
  }
}

async function dropUsersTable() {
  try {
    const [tables] = await pool.query("SHOW TABLES LIKE 'users'");
    if (tables.length === 0) {
      console.log('users 表不存在，无需删除');
      return;
    }
    await pool.query('DROP TABLE users');
    console.log('users 表已删除');
  } catch (err) {
    console.error('删除 users 表失败:', err.message);
  }
}

async function migrate() {
  console.log('===== 开始迁移 =====');
  console.log('');

  // 步骤1: 获取用户ID映射
  console.log('步骤1: 获取用户ID映射...');
  const mapping = await getUserIdMapping();
  console.log('');

  if (Object.keys(mapping).length === 0) {
    console.log('没有找到需要映射的用户，跳过ID更新');
  } else {
    // 步骤2: 删除外键约束（必须先于更新ID，否则外键约束会阻止更新）
    console.log('步骤2: 删除外键约束...');
    await dropForeignKeys();
    console.log('');

    // 步骤3: 更新所有业务表的 user_id
    console.log('步骤3: 更新业务表 user_id...');
    await updateUserIds(mapping);
    console.log('');
  }

  // 步骤4: 删除 users 表
  console.log('步骤4: 删除 users 表...');
  await dropUsersTable();
  console.log('');

  console.log('===== 迁移完成 =====');
  process.exit(0);
}

migrate().catch(err => {
  console.error('迁移失败:', err);
  process.exit(1);
});
