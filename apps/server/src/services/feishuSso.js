const crypto = require('crypto');
const { pool } = require('../config/database');
const { getAppConfig } = require('../config/appConfig');
const { getSignSecret } = require('../utils/signSecret');
const { timingSafeEqualStr } = require('../utils/safeCompare');

const AUTHORIZE_URL = 'https://passport.feishu.cn/suite/passport/oauth/authorize';
const TOKEN_URL = 'https://open.feishu.cn/open-apis/authen/v2/oauth/token';
const USERINFO_URL = 'https://passport.feishu.cn/suite/passport/oauth/userinfo';
const STATE_TTL_MS = 10 * 60 * 1000;
const STATE_COOKIE_NAME = 'feishu_oauth_state';

function signPayload(data) {
  const body = Buffer.from(JSON.stringify(data), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSignSecret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifyPayload(token) {
  if (typeof token !== 'string' || !token) return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [body, sig] = parts;
  const expected = crypto.createHmac('sha256', getSignSecret()).update(body).digest('base64url');
  if (!timingSafeEqualStr(sig, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!data || typeof data !== 'object') return null;
    if (!Number.isFinite(data.exp) || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

function createStateToken({ mode, userId, next }) {
  const state = crypto.randomBytes(24).toString('base64url');
  const payload = {
    state,
    mode: mode === 'bind' ? 'bind' : 'login',
    userId: mode === 'bind' ? Number(userId) : null,
    next: next || (mode === 'bind' ? '/settings?tab=feishu' : '/inbox'),
    exp: Date.now() + STATE_TTL_MS
  };
  return { state, cookieValue: signPayload(payload) };
}

function verifyStateCookie(cookieValue, returnedState) {
  if (typeof returnedState !== 'string' || !returnedState) return null;
  const data = verifyPayload(cookieValue);
  if (!data || typeof data.state !== 'string') return null;
  if (!timingSafeEqualStr(data.state, returnedState)) return null;
  if (data.mode === 'bind' && (!Number.isInteger(data.userId) || data.userId <= 0)) return null;
  return data;
}

function buildAuthorizeUrl({ state, config = getAppConfig() }) {
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set('client_id', config.feishuSsoAppId);
  url.searchParams.set('redirect_uri', config.feishuSsoRedirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('state', state);
  return url.toString();
}

async function exchangeCodeForUserInfo(code, config = getAppConfig()) {
  const tokenResp = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({
      grant_type: 'authorization_code',
      client_id: config.feishuSsoAppId,
      client_secret: config.feishuSsoAppSecret,
      code,
      redirect_uri: config.feishuSsoRedirectUri
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000)
  });
  const tokenData = await tokenResp.json().catch(() => null);
  const accessToken = tokenData?.access_token;
  if (!tokenResp.ok || typeof accessToken !== 'string' || !accessToken) {
    const codeHint = Number.isInteger(tokenData?.code) ? `（错误码 ${tokenData.code}）` : '';
    const errHint = typeof tokenData?.error === 'string' && tokenData.error ? `: ${tokenData.error}` : '';
    const descHint = typeof tokenData?.error_description === 'string' && tokenData.error_description
      ? ` - ${tokenData.error_description}`
      : '';
    throw new Error(`飞书授权凭证换取失败${codeHint}${errHint}${descHint}`);
  }

  const infoResp = await fetch(USERINFO_URL, {
    method: 'GET',
    headers: { Authorization: 'Bearer ' + accessToken },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000)
  });
  const info = await infoResp.json().catch(() => null);
  if (!infoResp.ok || typeof info?.open_id !== 'string' || !info.open_id ||
      typeof info?.tenant_key !== 'string' || !info.tenant_key) {
    throw new Error('获取飞书用户信息失败');
  }
  return {
    tenant_key: info.tenant_key,
    open_id: info.open_id,
    union_id: typeof info.union_id === 'string' && info.union_id ? info.union_id : null,
    name: typeof info.name === 'string' && info.name.trim() ? info.name.trim() : null,
    email: typeof info.email === 'string' && info.email.trim() ? info.email.trim() : null
  };
}

async function getFeishuBindingByUser(userId) {
  const [rows] = await pool.query(
    `SELECT user_id, tenant_key, open_id, union_id, feishu_name, feishu_email, updated_at
     FROM feishu_identity_map WHERE user_id = ? LIMIT 1`,
    [userId]
  );
  return rows[0] || null;
}

async function findUserByFeishuIdentity(tenantKey, openId) {
  const [rows] = await pool.query(
    'SELECT user_id FROM feishu_identity_map WHERE tenant_key = ? AND open_id = ? LIMIT 1',
    [tenantKey, openId]
  );
  return rows[0]?.user_id || null;
}

async function bindFeishuIdentity(userId, identity) {
  const [existing] = await pool.query(
    'SELECT user_id FROM feishu_identity_map WHERE tenant_key = ? AND open_id = ? LIMIT 1',
    [identity.tenant_key, identity.open_id]
  );
  if (existing[0] && Number(existing[0].user_id) !== Number(userId)) {
    const err = new Error('该飞书账号已绑定其他邮局账号');
    err.code = 'FEISHU_BIND_CONFLICT';
    throw err;
  }
  await pool.query(
    `INSERT INTO feishu_identity_map (user_id, tenant_key, open_id, union_id, feishu_name, feishu_email)
     VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       tenant_key = VALUES(tenant_key),
       open_id = VALUES(open_id),
       union_id = VALUES(union_id),
       feishu_name = VALUES(feishu_name),
       feishu_email = VALUES(feishu_email)`,
    [userId, identity.tenant_key, identity.open_id, identity.union_id, identity.name, identity.email]
  );
}

async function unbindFeishuIdentity(userId) {
  await pool.query('DELETE FROM feishu_identity_map WHERE user_id = ?', [userId]);
}

module.exports = {
  STATE_COOKIE_NAME,
  STATE_TTL_MS,
  createStateToken,
  verifyStateCookie,
  buildAuthorizeUrl,
  exchangeCodeForUserInfo,
  getFeishuBindingByUser,
  findUserByFeishuIdentity,
  bindFeishuIdentity,
  unbindFeishuIdentity
};
