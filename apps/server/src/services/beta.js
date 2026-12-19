const crypto = require('node:crypto');
const { pool } = require('../config/database');
const { invalidateUserAccess } = require('./userAccess');
const { getAppConfig } = require('../config/appConfig');

const resources = {
  mailboxes: ['smtp_configs', '邮箱', 2],
  inbox: ['inbox_emails', '收件箱邮件', 5000],
  sent: ['email_logs', '已发送同步邮件', 5000],
  tokens: ['api_tokens', 'API 令牌', 10]
};

function limitFor(id, key) {
  if (key !== 'tokens' && (Number(id) === 1 || getAppConfig().authMode !== 'oidc')) return null;
  const value = Number(process.env['QUOTA_' + key.toUpperCase()]);
  return Number.isSafeInteger(value) && value > 0 ? value : resources[key][2];
}

async function usage(db, id, key) {
  const filter = key === 'sent' ? " AND source = 'server'" : '';
  const [[row]] = await db.execute('SELECT COUNT(*) AS used FROM ' + resources[key][0] + ' WHERE user_id = ?' + filter, [id]);
  return { used: Number(row.used), limit: limitFor(id, key) };
}

async function fitSyncBatch(id, key, uids) {
  if (limitFor(id, key) === null) return uids;
  const { limit, used } = await usage(pool, id, key);
  if (limit <= used) throw new Error(resources[key][1] + '已达上限，请联系管理员');
  return uids.slice(-(limit - used));
}

// Serialize admission and resource creation for this account across workers.
async function withAccount(id, work) {
  const db = await pool.getConnection();
  try {
    await db.beginTransaction();
    const [[account]] = await db.execute('SELECT status FROM allowed_users WHERE user_id = ? FOR UPDATE', [id]);
    const result = await work(db, account?.status);
    await db.commit();
    return result;
  } catch (err) {
    await db.rollback();
    throw err;
  } finally {
    db.release();
  }
}

async function insertResource(id, key, sql, params) {
  return withAccount(id, async (db, status) => {
    if (status !== 'approved' || params[0] !== id) throw new Error('账号未获准访问');
    if (key === 'inbox' || key === 'sent') {
      const [[owner]] = await db.execute('SELECT id FROM smtp_configs WHERE id = ? AND user_id = ? FOR SHARE', [params[1], id]);
      if (!owner) throw new Error('邮箱不存在或已解绑');
    }
    const limit = limitFor(id, key);
    if (limit !== null && (await usage(db, id, key)).used >= limit) {
      throw Object.assign(new Error(resources[key][1] + '已达上限（' + limit + '），请联系管理员'), { code: 'QUOTA_FULL' });
    }
    return db.execute(sql, params);
  });
}

function digest(code) {
  return crypto.createHash('sha256').update(code).digest('hex');
}

async function createInvite(admin) {
  const code = crypto.randomBytes(16).toString('hex').toUpperCase();
  await pool.execute('INSERT INTO beta_invites (code_hash, suffix, created_by, expires_at) VALUES (?, ?, ?, NOW() + INTERVAL 7 DAY)',
    [digest(code), code.slice(-6), admin]);
  return code;
}

async function redeemInvite(id, raw) {
  if (typeof raw !== 'string' || !/^[a-f0-9]{32}$/i.test(raw.trim()) || id === 1) return false;
  const redeemed = await withAccount(id, async (db, status) => {
    if (status !== 'pending') return false;
    const hash = digest(raw.trim().toUpperCase());
    const [claim] = await db.execute(
      'UPDATE beta_invites SET used_by = ?, used_at = NOW() WHERE code_hash = ? AND used_by IS NULL AND revoked_at IS NULL AND expires_at > NOW()', [id, hash]);
    if (!claim.affectedRows) return false;
    await db.execute("UPDATE allowed_users SET status = 'approved', approved_by = (SELECT created_by FROM beta_invites WHERE code_hash = ?) WHERE user_id = ?", [hash, id]);
    return true;
  });
  if (redeemed) invalidateUserAccess(id);
  return redeemed;
}

module.exports = { createInvite, redeemInvite, insertResource, usage, limitFor, fitSyncBatch };
