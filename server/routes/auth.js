const express = require('express');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const axios = require('axios');
const { pool } = require('../config/database');
const { authMiddleware, validateUserStatus, invalidateOidcSid, oidcSidRevoked } = require('../middleware/auth');
const { getUserAccessStatus, ensureWhitelistEntry, invalidateUserAccess } = require('../utils/userAccess');
const { SecurityLogger, SecurityEvents } = require('../utils/securityLogger');
const { verifyToken } = require('../utils/jwtUtils');

const router = express.Router();

const AUTH_SERVICE_URL = process.env.AUTH_SERVICE_URL || 'https://auth.ubte.cn';
const SSO_API_KEY = process.env.SSO_API_KEY;

// 多用户模式（白名单审批制）：登录准入见下方 OIDC 回调三态判定；
// 白名单管理接口仅限管理员（固定 user_id=1）
const ADMIN_USER_ID = 1;

// 生产判定采用 fail-secure：默认按生产环境处理（Secure Cookie + 强制 CSP），
// 仅显式声明 NODE_ENV=development 时才降级，避免环境变量缺失导致防护静默关闭
const isProduction = process.env.NODE_ENV !== 'development';

const cookieOptions = {
  httpOnly: true,
  secure: isProduction,
  sameSite: 'strict',
  path: '/'
};

// ====== OIDC 授权码登录（认证中心统一认证，由 auth_mode 开关的 postoffice 键分流） ======
// 与旧 SSO 链路的关键区别：code exchange + id_token 验签（RS256/JWKS）代替 /api/sso/verify，
// 登录成功后仍签发与旧 SSO 完全一致的本地 JWT（access 24h + refresh 7d），前端/业务零改动。
const OIDC_ISSUER = process.env.OIDC_ISSUER || AUTH_SERVICE_URL;
const OIDC_CLIENT_ID = process.env.OIDC_CLIENT_ID;
const OIDC_CLIENT_SECRET = process.env.OIDC_CLIENT_SECRET;
// redirect_uri 固定常量：与 DB 注册值强绑定，禁止用 req.get('host') 动态拼接（Host 头可伪造）
const OIDC_REDIRECT_URI = 'https://post.lishuo.top/api/auth/oidc/callback';

// JWKS 缓存：1 小时 TTL；验签遇未知 kid 时强刷一次
let oidcJwksCache = { keys: null, fetchedAt: 0 };
const OIDC_JWKS_TTL_MS = 60 * 60 * 1000;
async function refreshOidcJwks() {
  const resp = await axios.get(OIDC_ISSUER + '/jwks', { timeout: 5000 });
  oidcJwksCache = { keys: (resp.data && resp.data.keys) || [], fetchedAt: Date.now() };
}
async function getOidcSigningKey(kid) {
  if (!oidcJwksCache.keys || Date.now() - oidcJwksCache.fetchedAt > OIDC_JWKS_TTL_MS) {
    await refreshOidcJwks();
  }
  let jwk = oidcJwksCache.keys.find(function (k) { return k.kid === kid; });
  if (!jwk) {
    await refreshOidcJwks();
    jwk = oidcJwksCache.keys.find(function (k) { return k.kid === kid; });
  }
  if (!jwk) throw new Error('JWKS 中无匹配 kid: ' + kid);
  return crypto.createPublicKey({ key: jwk, format: 'jwk' });
}

// （旧 SSO 链路已随统一认证硬下线移除，auth_mode 开关机制同步退役；登录固定走 OIDC 链路）

// OIDC 失败页（固定状态码不重定向，防登录回环）
// HTML 实体转义：所有拼入响应页面的动态字符串（IdP error_description、显示名等）必须经过此函数
function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// 仅允许站内相对路径回跳（防止开放重定向与 /api 登录循环）
function sanitizeRedirectPath(raw) {
  if (typeof raw !== 'string') return '/';
  if (!raw || raw.length > 2048) return '/';
  if (/[\u0000-\u001f\u007f]/.test(raw)) return '/';
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return '/';
  try {
    const parsed = new URL(raw, 'https://post.lishuo.top');
    if (parsed.origin !== 'https://post.lishuo.top') return '/';
    const normalizedPath = parsed.pathname;
    if (
      normalizedPath === '/api' ||
      normalizedPath.startsWith('/api/') ||
      normalizedPath === '/login.html'
    ) {
      return '/';
    }
    return normalizedPath + parsed.search + parsed.hash;
  } catch (e) {
    return '/';
  }
}

function sendOidcError(res, status, title, message) {
  const color = status === 429 ? '#f39c12' : '#e74c3c';
  // message 可能来自查询参数（IdP 回传），必须转义，防止反射型 HTML 注入（<meta refresh> 跳转 / 钓鱼样式）
  const safeTitle = escapeHtml(title);
  const safeMessage = escapeHtml(message);
  res.status(status).send(`
    <!DOCTYPE html>
    <html><head><meta charset="utf-8"><title>${safeTitle}</title>
    <style>body{font-family:system-ui;display:flex;justify-content:center;align-items:center;min-height:100vh;margin:0;background:#f5f5f5;color:#333}
    .card{text-align:center;padding:40px;background:#fff;border-radius:12px;box-shadow:0 2px 12px rgba(0,0,0,.08);max-width:400px}
    h1{font-size:48px;margin:0;color:${color}}h2{font-size:18px;margin:12px 0}
    p{color:#666;font-size:14px;margin:8px 0}a{color:#3498db;text-decoration:none}a:hover{text-decoration:underline}</style></head>
    <body><div class="card"><h1>${status}</h1><h2>${safeTitle}</h2>
    <p>${safeMessage}</p>
    <p><a href="${AUTH_SERVICE_URL}/index.html">返回首页</a></p></div></body></html>
  `);
}

// 等待审批页：自动轮询（meta refresh 重新走 OIDC 静默登录 → 回调复查白名单状态），
// 管理员批准后下一轮轮询即自动进入系统；不使用内联脚本，规避 CSP nonce 要求
function sendPendingPage(res, displayName, redirectPath) {
  const safeName = escapeHtml(displayName); // IdP 返回的显示名不可信
  const safeRedirect = sanitizeRedirectPath(redirectPath);
  const retryUrl = safeRedirect !== '/'
    ? '/api/auth/oidc/login?redirect=' + encodeURIComponent(safeRedirect)
    : '/api/auth/oidc/login';
  res.status(403).send(`
    <!DOCTYPE html>
    <html><head><meta charset="utf-8">
    <meta http-equiv="refresh" content="20;url=${escapeHtml(retryUrl)}">
    <title>等待管理员审批</title>
    <style>body{font-family:system-ui;display:flex;justify-content:center;align-items:center;min-height:100vh;margin:0;background:#f5f5f5;color:#333}
    .card{text-align:center;padding:40px;background:#fff;border-radius:12px;box-shadow:0 2px 12px rgba(0,0,0,.08);max-width:420px}
    .icon{font-size:48px}h2{font-size:18px;margin:12px 0}
    p{color:#666;font-size:14px;margin:8px 0}.meta{color:#999;font-size:12px;margin-top:16px}
    .spin{display:inline-block;width:14px;height:14px;border:2px solid #ddd;border-top-color:#3498db;border-radius:50%;animation:s 1s linear infinite;vertical-align:-2px;margin-right:6px}
    @keyframes s{to{transform:rotate(360deg)}}</style></head>
    <body><div class="card"><div class="icon">&#9203;</div><h2>等待管理员审批</h2>
    <p>账号 <b>${safeName}</b> 已提交访问申请，</p>
    <p>请通知管理员在「用户管理」中批准后即可进入系统。</p>
    <p class="meta"><span class="spin"></span>每 20 秒自动重试，批准后将自动进入</p></div></body></html>
  `);
}

// ====== OIDC 登录入口：生成 state/nonce/PKCE 并跳转认证中心授权端点 ======
router.get('/oidc/login', async (req, res) => {
  try {
    if (!OIDC_CLIENT_ID || !OIDC_CLIENT_SECRET) {
      return sendOidcError(res, 502, '认证配置错误', 'OIDC 客户端凭据未配置，请联系管理员');
    }
    const state = crypto.randomBytes(16).toString('hex');
    const nonce = crypto.randomBytes(16).toString('hex');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

    const cookieOpts = { httpOnly: true, secure: isProduction, sameSite: 'lax', path: '/', maxAge: 10 * 60 * 1000 };
    res.cookie('oidc_state', state, cookieOpts);
    res.cookie('oidc_nonce', nonce, cookieOpts);
    res.cookie('oidc_verifier', codeVerifier, cookieOpts);

    const redirectTarget = sanitizeRedirectPath(req.query.redirect);
    if (redirectTarget !== '/') {
      res.cookie('oidc_redirect', redirectTarget, cookieOpts);
    } else {
      res.clearCookie('oidc_redirect', { path: '/' });
    }

    const params = [
      'response_type=code',
      'client_id=' + encodeURIComponent(OIDC_CLIENT_ID),
      'redirect_uri=' + encodeURIComponent(OIDC_REDIRECT_URI),
      'scope=' + encodeURIComponent('openid profile email'),
      'state=' + state,
      'nonce=' + nonce,
      'code_challenge=' + codeChallenge,
      'code_challenge_method=S256'
    ];
    res.redirect(OIDC_ISSUER + '/auth?' + params.join('&'));
  } catch (err) {
    console.error('OIDC login发起失败:', err.message);
    sendOidcError(res, 502, '认证服务异常', '登录发起失败，请稍后重试');
  }
});

// ====== OIDC 回调：code exchange → id_token 验签 → 签发本地 JWT（与旧 SSO 同构） ======
router.get('/oidc/callback', async (req, res) => {
  try {
    const { code, state } = req.query;
    const savedState = req.cookies.oidc_state;
    const savedRedirect = sanitizeRedirectPath(req.cookies.oidc_redirect);
    res.clearCookie('oidc_state', { path: '/' });
    res.clearCookie('oidc_verifier', { path: '/' });
    res.clearCookie('oidc_redirect', { path: '/' });

    // 认证中心显式拒绝（角色配置不通过等）
    if (!code && req.query.error) {
      console.error('OIDC 授权被拒绝:', req.query.error, req.query.error_description || '');
      SecurityLogger.log({ userId: null, eventType: SecurityEvents.LOGIN_FAILED, req, details: { method: 'oidc', reason: req.query.error }, success: false }).catch(function () {});
      return sendOidcError(res, 403, '访问被拒绝', req.query.error_description || '您没有访问该系统的权限');
    }
    if (!code) {
      return sendOidcError(res, 400, '回调参数缺失', '授权回调缺少 code 参数');
    }

    // state 强校验防 CSRF（与旧 SSO 同策略：固定错误页不重定向）
    if (!savedState || state !== savedState) {
      console.error('OIDC state验证失败：cookie缺失或state不匹配');
      SecurityLogger.log({ userId: null, eventType: SecurityEvents.LOGIN_FAILED, req, details: { method: 'oidc', reason: 'state_mismatch' }, success: false }).catch(function () {});
      return sendOidcError(res, 400, '登录状态校验失败', '登录会话已过期或异常，请重新发起登录');
    }

    let tokenRes;
    try {
      tokenRes = await axios.post(
        OIDC_ISSUER + '/token',
        new URLSearchParams({
          grant_type: 'authorization_code',
          code: String(code),
          redirect_uri: OIDC_REDIRECT_URI,
          code_verifier: req.cookies.oidc_verifier || ''
        }).toString(),
        {
          timeout: 5000,
          auth: { username: OIDC_CLIENT_ID, password: OIDC_CLIENT_SECRET },
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          validateStatus: function () { return true; }
        }
      );
    } catch (axiosErr) {
      console.error('OIDC token请求失败:', axiosErr.message);
      return sendOidcError(res, 502, '认证服务不可达', '无法连接到认证服务，请稍后重试');
    }

    if (tokenRes.status !== 200 || !tokenRes.data || !tokenRes.data.id_token) {
      console.error('OIDC token响应异常:', tokenRes.status, JSON.stringify(tokenRes.data || {}));
      SecurityLogger.log({ userId: null, eventType: SecurityEvents.LOGIN_FAILED, req, details: { method: 'oidc', reason: 'token_exchange_failed', status: tokenRes.status }, success: false }).catch(function () {});
      return sendOidcError(res, 502, '认证服务异常', '令牌交换失败，请稍后重试');
    }

    // id_token 验签（RS256 / JWKS）+ issuer/audience/nonce 校验
    const idToken = tokenRes.data.id_token;
    let claims;
    try {
      const header = jwt.decode(idToken, { complete: true }).header;
      const publicKey = await getOidcSigningKey(header.kid);
      claims = jwt.verify(idToken, publicKey, {
        algorithms: ['RS256'],
        issuer: OIDC_ISSUER,
        audience: OIDC_CLIENT_ID,
        clockTolerance: 5
      });
      res.clearCookie('oidc_nonce', { path: '/' });
      if (claims.nonce !== req.cookies.oidc_nonce) {
        console.error('OIDC nonce校验失败');
        return sendOidcError(res, 400, '登录状态校验失败', '登录会话异常，请重新发起登录');
      }
    } catch (verifyErr) {
      res.clearCookie('oidc_nonce', { path: '/' });
      console.error('OIDC id_token验证失败:', verifyErr.message);
      SecurityLogger.log({ userId: null, eventType: SecurityEvents.LOGIN_FAILED, req, details: { method: 'oidc', reason: 'id_token_verify_failed' }, success: false }).catch(function () {});
      const isNonceErr = verifyErr.message && verifyErr.message.indexOf('nonce') !== -1;
      if (!isNonceErr) {
        return sendOidcError(res, 502, '认证服务异常', '身份凭证验证失败，请重新登录');
      }
      return sendOidcError(res, 400, '登录状态校验失败', '登录会话异常，请重新发起登录');
    }

    // 多用户白名单（审批制）三态判定：
    // approved → 正常登录；none/pending → 登记并展示等待审批页；blocked → 拒绝
    const claimsSub = parseInt(claims.sub, 10);
    let accessStatus = await getUserAccessStatus(claimsSub);
    if (accessStatus === 'none') {
      // 首次登录：落一条 pending 申请记录（管理员在「用户管理」中审批）
      accessStatus = await ensureWhitelistEntry(claimsSub, {
        username: claims.preferred_username,
        nickname: claims.name || null,
        email: claims.email || null
      });
    }
    if (accessStatus === 'blocked') {
      console.error('OIDC 登录被拒（已拉黑）: sub=' + claimsSub);
      SecurityLogger.log({ userId: claimsSub, eventType: SecurityEvents.LOGIN_FAILED, req, details: { method: 'oidc', reason: 'user_blocked', sub: claimsSub }, success: false }).catch(function () {});
      return sendOidcError(res, 403, '访问被拒绝',
        '当前账号已被管理员限制访问，如有疑问请联系管理员。');
    }
    if (accessStatus !== 'approved') {
      console.log('OIDC 登录待审批: sub=' + claimsSub + ' username=' + (claims.preferred_username || ''));
      SecurityLogger.log({ userId: claimsSub, eventType: SecurityEvents.LOGIN_FAILED, req, details: { method: 'oidc', reason: 'pending_approval', sub: claimsSub }, success: false }).catch(function () {});
      return sendPendingPage(res, claims.preferred_username || claims.name || ('id=' + claimsSub), savedRedirect);
    }

    // 签发本地 JWT —— payload 与旧 SSO /sso/callback 完全一致，业务层零感知
    const ssoUser = {
      id: parseInt(claims.sub, 10),
      username: claims.preferred_username,
      nickname: claims.name || null,
      email: claims.email || null,
      role: Array.isArray(claims.roles) && claims.roles.length ? claims.roles[0] : 'user'
    };
    const oidcSid = claims.sid || undefined; // OP 会话 id：Back-Channel Logout 按 sid 撤销本地会话
    const ssoRole = Array.isArray(claims.roles) && claims.roles.length ? claims.roles[0] : 'user';
    const accessToken = jwt.sign(
      { id: ssoUser.id, username: ssoUser.username, nickname: ssoUser.nickname, email: ssoUser.email, role: ssoRole, type: 'access', sid: oidcSid },
      process.env.JWT_SECRET,
      { expiresIn: '24h', issuer: 'post.lishuo.top' }
    );
    // 审计 C-1 修复：refresh 载荷补齐 role/nickname/email —— 刷新签发新 access token
    // 时不再依赖缺失字段（原实现刷新后 role=undefined，角色校验路径失效）
    const refreshToken = jwt.sign(
      { id: ssoUser.id, username: ssoUser.username, nickname: ssoUser.nickname, email: ssoUser.email, role: ssoRole, type: 'refresh', sid: oidcSid },
      process.env.JWT_SECRET,
      { expiresIn: '7d', issuer: 'post.lishuo.top' }
    );

    res.cookie('token', accessToken, { ...cookieOptions, maxAge: 24 * 60 * 60 * 1000 });
    res.cookie('refresh_token', refreshToken, { ...cookieOptions, maxAge: 7 * 24 * 60 * 60 * 1000 });

    console.log('OIDC 登录成功: ' + ssoUser.username + ' (id=' + ssoUser.id + ' role=' + ssoUser.role + ')');
    SecurityLogger.log({ userId: ssoUser.id, eventType: SecurityEvents.LOGIN_SUCCESS, req, details: { method: 'oidc', username: ssoUser.username, role: ssoUser.role } }).catch(function () {});
    res.redirect(savedRedirect);
  } catch (err) {
    console.error('OIDC回调失败:', err.message);
    sendOidcError(res, 502, '认证服务异常', '登录回调处理失败，请稍后重试');
  }
});

// ====== SSO登录服务端发起入口：生成state/nonce后302到认证中心 ======
// 登录必须经由此入口，禁止前端直接拼接认证中心URL（否则state无法落cookie、回调校验必然失败）
router.get('/sso/login', async (req, res) => {
  // 旧 SSO 链路已随统一认证硬下线移除：登录入口固定走 OIDC 授权码链路（端点名保留为前端兼容别名）
  const redirectTarget = sanitizeRedirectPath(req.query.redirect);
  const targetUrl = redirectTarget !== '/'
    ? '/api/auth/oidc/login?redirect=' + encodeURIComponent(redirectTarget)
    : '/api/auth/oidc/login';
  res.redirect(targetUrl);
});

// ====== Back-Channel Logout：认证中心服务端登出通知 ======
// logout_token 验签（复用 OIDC JWKS 机制）→ events/nonce 断言 → 按 OP 会话 sid 写撤销表
// （本地 JWT 内嵌同款 sid，middleware/auth.js 命中撤销表即 401）
router.post('/oidc/backchannel-logout', async (req, res) => {
  try {
    const logoutToken = (req.body && req.body.logout_token) || '';
    if (!logoutToken) return res.status(400).end();

    const [headerB64] = logoutToken.split('.');
    let kid;
    try {
      kid = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')).kid;
    } catch (e) {
      return res.status(400).end();
    }
    const signingKey = await getOidcSigningKey(kid);
    const claims = jwt.verify(logoutToken, signingKey, {
      algorithms: ['RS256'],
      issuer: OIDC_ISSUER,
      audience: OIDC_CLIENT_ID
    });
    // OIDC Back-Channel Logout 规范：events 必须声明 backchannel-logout 事件、不得含 nonce
    const events = claims.events || {};
    if (!events['http://schemas.openid.net/event/backchannel-logout'] || claims.nonce) {
      console.error('BCL logout_token 断言失败');
      return res.status(400).end();
    }
    const sid = claims.sid || '';
    if (sid) {
      try {
        await pool.query(
          'INSERT IGNORE INTO oidc_revoked_sids (sid, sub, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 604800 SECOND))',
          [sid, claims.sub || '']
        );
        await pool.query('DELETE FROM oidc_revoked_sids WHERE expires_at < NOW()');
        invalidateOidcSid(sid); // 清除撤销检查缓存，立即生效
        console.log('BCL: 已撤销会话 sid=' + sid + ' sub=' + (claims.sub || ''));
        SecurityLogger.log({ userId: parseInt(claims.sub, 10) || null, eventType: 'oidc_bcl_logout', req, details: { sid: sid } }).catch(function () {});
      } catch (dbErr) {
        console.error('BCL sid 撤销写入失败:', dbErr.message);
      }
    }
    res.status(200).set('Cache-Control', 'no-store').end();
  } catch (err) {
    console.error('BCL 处理失败:', err.message);
    res.status(400).end();
  }
});

router.post('/wecom-send', async (req, res) => {
  try {
    // 服务间认证：校验 X-SSO-API-Key 头
    const crypto = require('crypto');
    const apiKey = req.headers['x-sso-api-key'];
    if (!apiKey || !SSO_API_KEY) {
      return res.status(401).json({ success: false, error: '未授权' });
    }
    // 使用常量时间比较防止时序攻击
    const apiKeyBuf = Buffer.from(apiKey);
    const expectedBuf = Buffer.from(SSO_API_KEY);
    if (apiKeyBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(apiKeyBuf, expectedBuf)) {
      return res.status(401).json({ success: false, error: '未授权' });
    }

    const { userId, content } = req.body;
    if (!userId || !content) {
      return res.status(400).json({ success: false, error: '参数不完整' });
    }

    // 使用邮局系统的企业微信配置发送消息
    const { getWecomPushSettings, getDecryptedCorpSecret, sendWecomMessage } = require('../utils/wecomPush');

    const settings = await getWecomPushSettings(userId);
    if (!settings.wecom_push_enabled) {
      return res.json({ success: false, error: '未开启企业微信推送' });
    }
    if (!settings.wecom_corp_id || !settings.wecom_agent_id || !settings.has_secret) {
      return res.json({ success: false, error: '企业微信推送配置不完整' });
    }

    const corpSecret = await getDecryptedCorpSecret(userId);
    if (!corpSecret) {
      return res.json({ success: false, error: '企业微信凭证解密失败' });
    }

    const result = await sendWecomMessage({
      corpId: settings.wecom_corp_id,
      corpSecret: corpSecret,
      agentId: settings.wecom_agent_id,
      toUser: settings.wecom_to_user,
      content: content
    });

    if (!result.success) {
      return res.json({ success: false, error: result.error });
    }

    res.json({ success: true });
  } catch (err) {
    console.error('企业微信发送失败:', err.message);
    res.status(500).json({ success: false, error: '服务器错误' });
  }
});

/**
 * 退出登录（POST，API 兼容）：仅清本地 cookie 返回 JSON。
 * 浏览器顶层导航请走 GET /logout（联动认证中心销毁 OP 会话）。
 */
router.post('/logout', async (req, res) => {
  res.clearCookie('token', { path: '/' });
  res.clearCookie('refresh_token', { path: '/' });
  res.clearCookie('temp_2fa_token', { path: '/' });
  res.json({ message: '已退出登录' });
});

/**
 * 退出登录（GET，浏览器顶层导航）：清本地 cookie 后 302 认证中心 logout-all
 * （2026-10-18 全端单点登出）：v8 的 /session/end 不销毁 OP 会话、不向其他 RP
 * 广播，故改走受控 logout-all 端点：销毁 AS 会话 + 对全部已授权 client 广播
 * BCL + 撤销 grant，再跳回注册的 post_logout 地址。
 * 必须顶层导航：fetch 跟随重定向不会携带认证中心会话 cookie，无法销毁 OP 会话。
 */
router.get('/logout', async (req, res) => {
  res.clearCookie('token', { path: '/' });
  res.clearCookie('refresh_token', { path: '/' });
  res.clearCookie('temp_2fa_token', { path: '/' });
  if (!OIDC_CLIENT_ID) {
    return res.redirect('/');
  }
  const endSession = OIDC_ISSUER + '/api/auth/oidc/logout-all'
    + '?client_id=' + encodeURIComponent(OIDC_CLIENT_ID)
    + '&post_logout_redirect_uri=' + encodeURIComponent('https://post.lishuo.top/');
  res.redirect(endSession);
});

/**
 * 刷新Access Token
 */
router.post('/refresh', async (req, res) => {
  try {
    const refreshToken = req.cookies.refresh_token;
    if (!refreshToken) {
      return res.status(401).json({ error: '无刷新令牌，请重新登录', code: 'NO_REFRESH_TOKEN' });
    }

    // M-2：统一走 jwtUtils.verifyToken（issuer 白名单 + 跨系统断言），
    // 防止共享 JWT_SECRET 的其他系统签发的 token 直接换取本站会话
    const verifyResult = verifyToken(refreshToken);
    if (!verifyResult.valid) {
      res.clearCookie('token', { path: '/' });
      res.clearCookie('refresh_token', { path: '/' });
      SecurityLogger.log({ userId: null, eventType: SecurityEvents.TOKEN_REFRESH_FAILED, req, details: { reason: verifyResult.error || 'verify_failed' }, success: false }).catch(function () {});
      return res.status(401).json({ error: '刷新令牌无效，请重新登录', code: 'REFRESH_TOKEN_INVALID' });
    }
    const decoded = verifyResult.decoded;

    if (decoded.type !== 'refresh') {
      return res.status(401).json({ error: '无效的令牌类型', code: 'INVALID_TOKEN_TYPE' });
    }

    // M-1：Back-Channel Logout 撤销检查 —— sid 已被认证中心登出广播撤销时，
    // refresh 链路同步失效，避免撤销后的会话凭 refresh_token 续签最长 7 天
    if (decoded.sid && await oidcSidRevoked(decoded.sid)) {
      res.clearCookie('token', { path: '/' });
      res.clearCookie('refresh_token', { path: '/' });
      SecurityLogger.log({ userId: decoded.id, eventType: SecurityEvents.TOKEN_REFRESH_FAILED, req, details: { reason: 'sid_revoked' }, success: false }).catch(function () {});
      return res.status(401).json({ error: '登录会话已注销，请重新登录', code: 'TOKEN_REVOKED' });
    }

    // 多用户白名单：准入由下方 validateUserStatus（utils/userAccess）统一判定，
    // 非 approved 用户（待审批/被拉黑/未登记）的刷新令牌一并拒绝

    // 向认证服务校验用户状态，替代本地users表查询
    const status = await validateUserStatus(decoded.id, decoded.username);
    if (!status.valid) {
      res.clearCookie('token', { path: '/' });
      res.clearCookie('refresh_token', { path: '/' });
      return res.status(401).json({
        error: status.reason === 'account_disabled' ? '账户已被禁用' :
               status.reason === 'session_invalid' ? '会话已失效，请重新登录' :
               status.reason === 'account_locked' ? '账户已被锁定' :
               '认证服务不可用，请稍后重试',
        code: status.reason === 'account_disabled' ? 'ACCOUNT_DISABLED' :
              status.reason === 'session_invalid' ? 'SESSION_INVALID' :
              'AUTH_SERVICE_UNAVAILABLE'
      });
    }

    // 审计 C-1 修复：role/nickname/email 优先取 refresh 载荷（新签发的 refresh 已补齐），
    // 存量旧 refresh（无这些字段）回退 'user'（缺省按最低权限处理，不得默认为管理员）；
    // 管理员判定以 security.js 中固定 user_id=1 为准
    const newAccessToken = jwt.sign(
      { id: decoded.id, username: decoded.username, nickname: decoded.nickname || null, email: decoded.email || null, role: decoded.role || 'user', type: 'access', sid: decoded.sid },
      process.env.JWT_SECRET,
      { expiresIn: '24h', issuer: 'post.lishuo.top' }
    );
    const newRefreshToken = jwt.sign(
      { id: decoded.id, username: decoded.username, nickname: decoded.nickname || null, email: decoded.email || null, role: decoded.role || 'user', type: 'refresh', sid: decoded.sid },
      process.env.JWT_SECRET,
      { expiresIn: '7d', issuer: 'post.lishuo.top' }
    );

    res.cookie('token', newAccessToken, { ...cookieOptions, maxAge: 24 * 60 * 60 * 1000 });
    res.cookie('refresh_token', newRefreshToken, { ...cookieOptions, maxAge: 7 * 24 * 60 * 60 * 1000 });

    SecurityLogger.log({ userId: decoded.id, eventType: SecurityEvents.TOKEN_REFRESH, req, details: { username: decoded.username } }).catch(function () {});
    res.json({ message: '令牌已刷新' });
  } catch (err) {
    console.error('刷新令牌失败:', err);
    res.status(500).json({ error: '刷新令牌失败' });
  }
});

/**
 * 检查登录状态
 */
router.get('/check', async (req, res) => {
  try {
    // 用户体系已迁移到auth-service，hasAdmin始终为true
    const hasAdmin = true;

    const token = req.cookies.token;
    let isLoggedIn = false;
    let user = null;

    if (token) {
      try {
        // M-2：统一走 verifyToken（issuer 白名单），防止跨系统 token 冒充本站会话
        const accessVerify = verifyToken(token);
        if (!accessVerify.valid) throw new Error(accessVerify.error || 'TOKEN_INVALID');
        const decoded = accessVerify.decoded;
        if (decoded.type === 'access') {
          // M-1：BCL 撤销检查
          if (decoded.sid && await oidcSidRevoked(decoded.sid)) {
            res.clearCookie('token', { path: '/' });
            res.clearCookie('refresh_token', { path: '/' });
            return res.json({ hasAdmin, isLoggedIn: false, user: null });
          }
          // 向认证服务校验用户状态
          const status = await validateUserStatus(decoded.id, decoded.username);
          if (!status.valid) {
            res.clearCookie('token', { path: '/' });
            res.clearCookie('refresh_token', { path: '/' });
            return res.json({ hasAdmin, isLoggedIn: false, user: null });
          }

          isLoggedIn = true;
          user = { id: decoded.id, username: decoded.username, nickname: decoded.nickname, email: decoded.email, role: decoded.role };
        }
      } catch (e) {
        // token无效，尝试用refresh token刷新
        const refreshToken = req.cookies.refresh_token;
        if (refreshToken) {
          try {
            // M-2：refresh 验签同样走 issuer 白名单
            const refreshVerify = verifyToken(refreshToken);
            if (!refreshVerify.valid) throw new Error(refreshVerify.error || 'REFRESH_INVALID');
            const refreshDecoded = refreshVerify.decoded;
            if (refreshDecoded.type === 'refresh') {
              // M-1：refresh 兜底签发前同样校验 sid 撤销
              if (refreshDecoded.sid && await oidcSidRevoked(refreshDecoded.sid)) {
                res.clearCookie('token', { path: '/' });
                res.clearCookie('refresh_token', { path: '/' });
                return res.json({ hasAdmin, isLoggedIn: false, user: null });
              }
              // 先校验认证服务用户状态
              const status = await validateUserStatus(refreshDecoded.id, refreshDecoded.username);
              if (!status.valid) {
                res.clearCookie('token', { path: '/' });
                res.clearCookie('refresh_token', { path: '/' });
                return res.json({ hasAdmin, isLoggedIn: false, user: null });
              }

              // refresh token有效，生成新的access token
              // 审计 C-2 修复：补齐 role/nickname/email 回退与 sid —— 原实现丢 role
              // 且未带 sid，刷出的 token 脱离 Back-Channel Logout 撤销链路
              const newAccessToken = jwt.sign(
                { id: refreshDecoded.id, username: refreshDecoded.username, nickname: refreshDecoded.nickname || null, email: refreshDecoded.email || null, role: refreshDecoded.role || 'user', type: 'access', sid: refreshDecoded.sid },
                process.env.JWT_SECRET,
                { expiresIn: '24h', issuer: 'post.lishuo.top' }
              );
              res.cookie('token', newAccessToken, { ...cookieOptions, maxAge: 24 * 60 * 60 * 1000 });
              isLoggedIn = true;
              user = { id: refreshDecoded.id, username: refreshDecoded.username, nickname: refreshDecoded.nickname, email: refreshDecoded.email, role: refreshDecoded.role };
            }
          } catch (e2) {
            // refresh token也无效
          }
        }
      }
    }

    res.json({ hasAdmin, isLoggedIn, user });
  } catch (err) {
    console.error('检查状态失败:', err);
    res.status(500).json({ error: '检查状态失败' });
  }
});

// ====== 多用户白名单管理（审批制，仅管理员 user_id=1）======
// 审批权必须收敛在管理员，否则任意用户可自行批准，白名单形同虚设
function requireAdmin(req, res, next) {
  if (parseInt(req.user.id, 10) !== ADMIN_USER_ID) {
    return res.status(403).json({ error: '仅管理员可执行此操作', code: 'ADMIN_ONLY' });
  }
  next();
}

// 白名单列表（含待审批），按状态优先级排列：pending → approved → blocked
router.get('/allowed-users', authMiddleware, requireAdmin, async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT user_id, username, nickname, email, status, approved_by, created_at, updated_at
       FROM allowed_users
       ORDER BY FIELD(status, 'pending', 'approved', 'blocked'), updated_at DESC`
    );
    res.json({ success: true, data: rows });
  } catch (err) {
    console.error('获取白名单失败:', err);
    res.status(500).json({ success: false, error: '获取白名单失败' });
  }
});

// 批准用户
router.post('/allowed-users/:id/approve', authMiddleware, requireAdmin, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) {
      return res.status(400).json({ success: false, error: '无效的用户ID' });
    }
    await pool.query(
      `INSERT INTO allowed_users (user_id, status, approved_by) VALUES (?, 'approved', ?)
       ON DUPLICATE KEY UPDATE status = 'approved', approved_by = VALUES(approved_by)`,
      [id, req.user.id]
    );
    invalidateUserAccess(id);
    SecurityLogger.log({ userId: id, eventType: 'user_access_changed', req, details: { action: 'approve', by: req.user.id }, success: true }).catch(function () {});
    res.json({ success: true });
  } catch (err) {
    console.error('批准用户失败:', err);
    res.status(500).json({ success: false, error: '批准用户失败' });
  }
});

// 拉黑用户（禁止登录，数据保留，可恢复）
router.post('/allowed-users/:id/block', authMiddleware, requireAdmin, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) {
      return res.status(400).json({ success: false, error: '无效的用户ID' });
    }
    if (id === ADMIN_USER_ID) {
      return res.status(400).json({ success: false, error: '管理员账号不可拉黑' });
    }
    await pool.query("UPDATE allowed_users SET status = 'blocked', approved_by = ? WHERE user_id = ?", [req.user.id, id]);
    invalidateUserAccess(id);
    SecurityLogger.log({ userId: id, eventType: 'user_access_changed', req, details: { action: 'block', by: req.user.id }, success: true }).catch(function () {});
    res.json({ success: true });
  } catch (err) {
    console.error('拉黑用户失败:', err);
    res.status(500).json({ success: false, error: '拉黑用户失败' });
  }
});

// 移出白名单（仅禁登录，该用户全部业务数据保留；重新登录会再次落入 pending）
router.delete('/allowed-users/:id', authMiddleware, requireAdmin, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) {
      return res.status(400).json({ success: false, error: '无效的用户ID' });
    }
    if (id === ADMIN_USER_ID) {
      return res.status(400).json({ success: false, error: '管理员账号不可移除' });
    }
    await pool.query('DELETE FROM allowed_users WHERE user_id = ?', [id]);
    invalidateUserAccess(id);
    SecurityLogger.log({ userId: id, eventType: 'user_access_changed', req, details: { action: 'remove', by: req.user.id }, success: true }).catch(function () {});
    res.json({ success: true });
  } catch (err) {
    console.error('移除用户失败:', err);
    res.status(500).json({ success: false, error: '移除用户失败' });
  }
});

module.exports = router;
