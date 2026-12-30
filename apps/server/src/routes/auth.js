const { createInvite, redeemInvite } = require('../services/beta');
const express = require('express');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const axios = require('axios');
const { pool } = require('../config/database');
const { authMiddleware, validateUserStatus, invalidateOidcSid, oidcSidRevoked } = require('../middleware/auth');
const { getUserAccessStatus, ensureWhitelistEntry, invalidateUserAccess } = require('../services/userAccess');
const { SecurityLogger, SecurityEvents } = require('../services/securityLogger');
const { verifyToken } = require('../utils/jwtUtils');
const { getAppConfig } = require('../config/appConfig');
const { hashPassword, verifyPassword, validateUsername, validatePasswordStrength } = require('../utils/localAuth');
const { localAuthLimiter } = require('../middleware/rateLimit');
const {
  STATE_COOKIE_NAME: FEISHU_STATE_COOKIE,
  STATE_TTL_MS: FEISHU_STATE_TTL_MS,
  createStateToken: createFeishuStateToken,
  verifyStateCookie: verifyFeishuStateCookie,
  buildAuthorizeUrl: buildFeishuAuthorizeUrl,
  exchangeCodeForUserInfo: exchangeFeishuCodeForUserInfo,
  getFeishuBindingByUser,
  findUserByFeishuIdentity,
  bindFeishuIdentity,
  unbindFeishuIdentity
} = require('../services/feishuSso');

const router = express.Router();

// 多用户模式（白名单审批制）：登录准入见下方 OIDC/本地登录三态判定；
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

// 本地会话时长：access 24h（到期由 refresh 静默续签），refresh 30 天（滑动续期）
const ACCESS_TOKEN_EXPIRES_IN = '24h';
const REFRESH_TOKEN_EXPIRES_IN = '30d';
const ACCESS_COOKIE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const REFRESH_COOKIE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * 签发本地 access + refresh JWT 并写入 Cookie
 * @param {Object} res - Express 响应对象
 * @param {Object} user - { id, username, nickname, email, role }
 * @param {string} [sid] - OIDC OP 会话 id，用于 Back-Channel Logout 撤销
 */
function issueSessionCookies(res, user, sid) {
  const { jwtIssuer } = getAppConfig();
  const payload = {
    id: user.id,
    username: user.username,
    nickname: user.nickname || null,
    email: user.email || null,
    role: user.role || 'user',
    sid: sid
  };
  const accessToken = jwt.sign(
    Object.assign({}, payload, { type: 'access' }),
    process.env.JWT_SECRET,
    { expiresIn: ACCESS_TOKEN_EXPIRES_IN, issuer: jwtIssuer }
  );
  const refreshToken = jwt.sign(
    Object.assign({}, payload, { type: 'refresh' }),
    process.env.JWT_SECRET,
    { expiresIn: REFRESH_TOKEN_EXPIRES_IN, issuer: jwtIssuer }
  );
  res.cookie('token', accessToken, { ...cookieOptions, maxAge: ACCESS_COOKIE_MAX_AGE_MS });
  res.cookie('refresh_token', refreshToken, { ...cookieOptions, maxAge: REFRESH_COOKIE_MAX_AGE_MS });
  return { accessToken: accessToken, refreshToken: refreshToken };
}

// ====== OIDC 授权码登录 ======
// JWKS 缓存：1 小时 TTL；验签遇未知 kid 时强刷一次
let oidcJwksCache = { keys: null, fetchedAt: 0 };
const OIDC_JWKS_TTL_MS = 60 * 60 * 1000;
async function refreshOidcJwks() {
  const { oidcIssuer } = getAppConfig();
  if (!oidcIssuer) throw new Error('OIDC_ISSUER 未配置');
  const resp = await axios.get(oidcIssuer + '/jwks', { timeout: 5000 });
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
    const baseOrigin = getAppConfig().publicOrigin;
    const parsed = new URL(raw, baseOrigin);
    if (parsed.origin !== baseOrigin) return '/';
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

const authPageStyle = `
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <link rel="icon" href="/favicon.svg?v=pp">
  <style>
    :root{color-scheme:light dark}
    body{font:15px/1.7 system-ui,sans-serif;display:grid;place-items:center;min-height:100dvh;margin:0;background:light-dark(#f4f6fa,#14161b);color:light-dark(#1b2433,#edf2fa)}
    .card{box-sizing:border-box;width:min(440px,92vw);padding:36px;text-align:center;background:light-dark(white,#1b1d22);border-radius:18px;box-shadow:0 10px 42px #132c5112;overflow-wrap:anywhere}
    .card:before{display:block;content:"PostPilot";padding-top:52px;background:url(/favicon.svg) no-repeat top center/54px;font-size:21px;font-weight:650;letter-spacing:-.04em}
    h1{font-size:30px;margin:15px 0 0}h2{font-size:19px;margin:14px 0}
    p,.meta{color:light-dark(#59677a,#bdc6d5);margin:8px 0}
    .meta{font-size:13px;margin-top:20px}a{color:light-dark(#0768d8,#79b8ff)}
  </style>`;

function sendOidcError(res, status, title, message) {
  const { authServiceUrl } = getAppConfig();
  const homeUrl = authServiceUrl ? authServiceUrl + '/index.html' : '/';

  // message 可能来自查询参数（IdP 回传），必须转义，防止反射型 HTML 注入（<meta refresh> 跳转 / 钓鱼样式）
  const safeTitle = escapeHtml(title);
  const safeMessage = escapeHtml(message);
  res.status(status).send(`
    <!DOCTYPE html>
    <html lang="zh-CN"><head><meta charset="utf-8"><title>${safeTitle} · PostPilot</title>${authPageStyle}</head>
    <body><div class="card"><h1>${status}</h1><h2>${safeTitle}</h2>
    <p>${safeMessage}</p>
    <p><a href="${escapeHtml(homeUrl)}">返回首页</a></p></div></body></html>
  `);
}

function sendPendingPage(res, displayName, redirectPath, id, sid) {
  const retry = '/api/auth/oidc/login?redirect=' + encodeURIComponent(sanitizeRedirectPath(redirectPath));
  const ticket = jwt.sign({ sub: String(id), sid }, process.env.JWT_SECRET,
    { audience: 'postpilot-invite', expiresIn: '10m', issuer: getAppConfig().jwtIssuer });
  res.set('Cache-Control', 'no-store').status(403).send(`<!doctype html>
    <html lang="zh-CN"><head><meta charset="utf-8"><title>加入内测 · PostPilot</title>${authPageStyle}
    <style>
      .card{padding:32px;text-align:left;border:1px solid light-dark(#e3e7ee,#30333c)}
      .card:before{text-align:center;font-size:18px;padding-top:48px;background-size:44px}
      h2{text-align:center;font-size:22px;margin:18px 0 4px;letter-spacing:-.03em}
      .identity{text-align:center;font-size:13px;margin:0 0 24px}
      .identity b{color:light-dark(#108055,#55ce99);font-weight:600}
      label{font-size:13px;font-weight:600}
      input,button{display:block;width:100%;box-sizing:border-box;border-radius:10px;font:inherit;line-height:1.5;padding:11px 12px}
      input{border:1px solid light-dark(#d6dce5,#424652);background:transparent;color:inherit;margin:6px 0 16px;font-family:ui-monospace,monospace;font-size:16px}
      input::placeholder{font:14px system-ui,sans-serif}
      input:focus{outline:0;border-color:#0878ed;box-shadow:0 0 0 3px #288bff28}
      button{background:#0878ed;color:white;border:0;cursor:pointer;font-weight:600}
      button:hover{background:#0068d9}button:disabled{opacity:.65;cursor:wait}
      [role=status]{font-size:13px;color:light-dark(#bd2436,#ff8590);margin:8px 0 0}
      [role=status]:empty{display:none}
      footer{text-align:center;margin-top:22px;padding-top:16px;border-top:1px solid light-dark(#e3e7ee,#30333c);font-size:13px}
      footer p{margin:0 0 6px}a{text-decoration:none}a:hover{text-decoration:underline}
      @media(max-width:480px){.card{padding:24px 20px}h2{font-size:20px}}
    </style></head>
    <body><main class="card"><h2>加入 PostPilot 内测</h2>
    <p class="identity"><b>已通过统一登录</b> · ${escapeHtml(displayName)}</p>
    <form id="join" method="post"><label for="code">邀请码</label>
    <input id="code" aria-label="邀请码" placeholder="粘贴一次性邀请码" maxlength="40" required autocomplete="off" spellcheck="false">
    <button disabled>开通并进入</button></form><p role="status"></p>
    <footer><p>没有邀请码？申请已提交，管理员批准后即可进入。</p>
    <a href="${escapeHtml(retry)}">重新登录并检查审批结果</a></footer></main>
    <script nonce="${res.locals.cspNonce}">
    const form = document.querySelector('#join'), button = form.querySelector('button');
    button.disabled = false;
    form.onsubmit = async event => {
      event.preventDefault();
      button.disabled = true;
      try {
        const response = await fetch('/api/auth/invites/redeem', {
          method:'POST', headers:{'Content-Type':'application/json','X-Requested-With':'XMLHttpRequest'},
          body:JSON.stringify({ticket:'${ticket}', code:document.querySelector('#code').value})
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || '开通失败');
        location.replace(document.querySelector('a').href);
      } catch (err) {
        document.querySelector('[role=status]').textContent = err.message;
        button.disabled = false;
      }
    };
    </script></body></html>`);
}

router.post('/invites/redeem', localAuthLimiter, async (req, res) => {
  const config = getAppConfig();
  if (config.authMode !== 'oidc') return res.sendStatus(404);
  let claims;
  try {
    claims = jwt.verify(req.body?.ticket, process.env.JWT_SECRET, {
      algorithms: ['HS256'], issuer: config.jwtIssuer, audience: 'postpilot-invite'
    });
  } catch {
    return res.status(403).json({ error: '登录验证已失效，请重新登录' });
  }
  try {
    if (claims.sid && await oidcSidRevoked(claims.sid)) return res.status(403).json({ error: '请重新登录' });
    if (!await redeemInvite(Number(claims.sub), req.body.code)) {
      return res.status(409).json({ error: '邀请码无效、已使用或账号状态已变化，请检查后重试' });
    }
    require('../services/inboxIdle').startIdleForUser(Number(claims.sub));
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: '开通失败，请稍后重试' });
  }
});

router.get('/invites', authMiddleware, requireAdmin, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (getAppConfig().authMode !== 'oidc') return res.json({ enabled: false });
  try {
    const [items] = await pool.query(`SELECT id, suffix, expires_at, used_by, used_at, revoked_at,
      expires_at <= NOW() AS expired FROM beta_invites
      ORDER BY (used_by IS NULL AND revoked_at IS NULL AND expires_at > NOW()) DESC, id DESC`);
    res.json({ enabled: true, items });
  } catch {
    res.status(500).json({ error: '读取邀请码失败' });
  }
});

router.post('/invites', authMiddleware, requireAdmin, async (req, res) => {
  if (getAppConfig().authMode !== 'oidc') return res.sendStatus(404);
  try {
    res.set('Cache-Control', 'no-store').status(201).json({ code: await createInvite(req.user.id) });
  } catch {
    res.status(500).json({ error: '生成邀请码失败' });
  }
});

router.delete('/invites/:id', authMiddleware, requireAdmin, async (req, res) => {
  if (!/^[1-9]\d*$/.test(req.params.id)) return res.sendStatus(400);
  try {
    const [result] = await pool.execute('UPDATE beta_invites SET revoked_at = NOW() WHERE id = ? AND used_by IS NULL AND revoked_at IS NULL AND expires_at > NOW()', [req.params.id]);
    if (!result.affectedRows) return res.status(409).json({ error: '邀请码已失效' });
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: '撤销邀请码失败' });
  }
});

// 将 OIDC sub 解析为本地整型 user_id：
// - 纯正整数 sub 直接沿用原值（兼容内建认证中心数值 ID）
// - UUID/字符串 sub 自动映射并持久化到 oidc_subject_map（兼容 Keycloak/Authentik 等）
async function resolveOidcUserId(rawSub) {
  const subStr = String(rawSub == null ? '' : rawSub);
  if (subStr.length > 191 || subStr !== subStr.trim()) return null;
  if (!subStr) return null;
  if (/^[1-9]\d*$/.test(subStr)) {
    const parsed = parseInt(subStr, 10);
    if (parsed > 2147483647) return null;
    // Reserve numeric subjects too, so removal from allowed_users cannot recycle their IDs.
    await pool.execute('INSERT IGNORE INTO oidc_subject_map (sub, user_id) VALUES (?, ?)', [subStr, parsed]);
    const [[mapped]] = await pool.execute('SELECT sub FROM oidc_subject_map WHERE user_id = ?', [parsed]);
    return mapped?.sub === subStr ? parsed : null;
  }

  // Existing deployments may have case-insensitive sub columns. Never alias two identities.
  for (let attempt = 0; attempt < 5; attempt++) {
    const [[existing]] = await pool.execute('SELECT sub, user_id FROM oidc_subject_map WHERE sub = ?', [subStr]);
    if (existing) return existing.sub === subStr ? existing.user_id : null;
    // Never assign the pre-approved administrator or reuse a removed user's low ID.
    const nextId = crypto.randomInt(1500000000, 2147483647);
    try {
      const [result] = await pool.execute(
        'INSERT INTO oidc_subject_map (sub, user_id) SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM allowed_users WHERE user_id = ?)',
        [subStr, nextId, nextId]);
      if (result.affectedRows) return nextId;
    } catch (err) {
      if (err.code !== 'ER_DUP_ENTRY') throw err;
    }
  }
  return null;
}

// ====== OIDC 登录入口：生成 state/nonce/PKCE 并跳转认证中心授权端点 ======
router.get('/oidc/login', async (req, res) => {
  try {
    const { authMode, oidcIssuer, oidcClientId, oidcClientSecret, oidcRedirectUri } = getAppConfig();
    if (authMode !== 'oidc') {
      const redirectTarget = sanitizeRedirectPath(req.query.redirect);
      return res.redirect(redirectTarget !== '/' ? '/login?redirect=' + encodeURIComponent(redirectTarget) : '/login');
    }
    if (!oidcIssuer || !oidcClientId || !oidcClientSecret) {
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
      'client_id=' + encodeURIComponent(oidcClientId),
      'redirect_uri=' + encodeURIComponent(oidcRedirectUri),
      'scope=' + encodeURIComponent('openid profile email'),
      'state=' + state,
      'nonce=' + nonce,
      'code_challenge=' + codeChallenge,
      'code_challenge_method=S256'
    ];
    res.redirect(oidcIssuer + '/auth?' + params.join('&'));
  } catch (err) {
    console.error('OIDC login发起失败:', err.message);
    sendOidcError(res, 502, '认证服务异常', '登录发起失败，请稍后重试');
  }
});

// ====== OIDC 回调：code exchange → id_token 验签 → 签发本地 JWT ======
router.get('/oidc/callback', async (req, res) => {
  try {
    const { oidcIssuer, oidcClientId, oidcClientSecret, oidcRedirectUri } = getAppConfig();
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
        oidcIssuer + '/token',
        new URLSearchParams({
          grant_type: 'authorization_code',
          code: String(code),
          redirect_uri: oidcRedirectUri,
          code_verifier: req.cookies.oidc_verifier || ''
        }).toString(),
        {
          timeout: 5000,
          auth: { username: oidcClientId, password: oidcClientSecret },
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
        issuer: oidcIssuer,
        audience: oidcClientId,
        clockTolerance: 5
      });
      res.clearCookie('oidc_nonce', { path: '/' });
      if (!req.cookies.oidc_nonce || claims.nonce !== req.cookies.oidc_nonce) {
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

    // 多用户准入状态判定：
    // approved → 正常登录；none/pending → 登记并展示等待审批页；blocked → 拒绝
    const claimsSub = await resolveOidcUserId(claims.sub);
    if (!claimsSub) {
      return sendOidcError(res, 502, '认证服务异常', '身份标识缺失，无法完成登录');
    }
    const displayUsername = claims.preferred_username || claims.email || ('user_' + claimsSub);
    let accessStatus = await getUserAccessStatus(claimsSub);
    if (accessStatus === 'none') {
      // 首次登录：落一条 pending 申请记录（管理员在「用户管理」中审批）
      accessStatus = await ensureWhitelistEntry(claimsSub, {
        username: displayUsername,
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
      console.log('OIDC 登录待审批: sub=' + claimsSub + ' username=' + displayUsername);
      SecurityLogger.log({ userId: claimsSub, eventType: SecurityEvents.LOGIN_FAILED, req, details: { method: 'oidc', reason: 'pending_approval', sub: claimsSub }, success: false }).catch(function () {});
      return sendPendingPage(res, displayUsername, savedRedirect === '/' ? '/settings' : savedRedirect, claimsSub, claims.sid);
    }

    // 签发本地 JWT
    const ssoUser = {
      id: claimsSub,
      username: displayUsername,
      nickname: claims.name || null,
      email: claims.email || null,
      role: claimsSub === ADMIN_USER_ID ? 'admin' : 'user'
    };
    const oidcSid = claims.sid || undefined; // OP 会话 id：Back-Channel Logout 按 sid 撤销本地会话
    const ssoRole = ssoUser.role;
    issueSessionCookies(res, {
      id: ssoUser.id,
      username: ssoUser.username,
      nickname: ssoUser.nickname,
      email: ssoUser.email,
      role: ssoRole
    }, oidcSid);

    console.log('OIDC 登录成功: ' + ssoUser.username + ' (id=' + ssoUser.id + ' role=' + ssoUser.role + ')');
    SecurityLogger.log({ userId: ssoUser.id, eventType: SecurityEvents.LOGIN_SUCCESS, req, details: { method: 'oidc', username: ssoUser.username, role: ssoUser.role } }).catch(function () {});
    res.redirect(savedRedirect);
  } catch (err) {
    console.error('OIDC回调失败:', err.message);
    sendOidcError(res, 502, '认证服务异常', '登录回调处理失败，请稍后重试');
  }
});

// ====== SSO登录服务端发起入口：生成state/nonce后302到认证中心（或本地登录页） ======
router.get('/sso/login', async (req, res) => {
  const { authMode } = getAppConfig();
  const redirectTarget = sanitizeRedirectPath(req.query.redirect);
  if (authMode === 'local') {
    return res.redirect(redirectTarget !== '/' ? '/login?redirect=' + encodeURIComponent(redirectTarget) : '/login');
  }
  const targetUrl = redirectTarget !== '/'
    ? '/api/auth/oidc/login?redirect=' + encodeURIComponent(redirectTarget)
    : '/api/auth/oidc/login';
  res.redirect(targetUrl);
});

// ====== Back-Channel Logout：认证中心服务端登出通知 ======
router.post('/oidc/backchannel-logout', async (req, res) => {
  try {
    const { oidcIssuer, oidcClientId } = getAppConfig();
    if (!oidcIssuer || !oidcClientId) return res.status(400).end();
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
      issuer: oidcIssuer,
      audience: oidcClientId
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
          [sid, String(claims.sub || '').slice(0, 32)]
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

// ====== 内置本地账密认证（AUTH_MODE=local 时启用）======

function ensureLocalAuthEnabled(req, res, next) {
  if (getAppConfig().authMode !== 'local') {
    return res.status(403).json({
      error: '当前系统使用统一身份认证（OIDC），未启用本地密码登录',
      code: 'LOCAL_AUTH_DISABLED'
    });
  }
  next();
}

// 首次部署初始化管理员（仅当 local_users 表为空时允许）
router.post('/local/setup', localAuthLimiter, ensureLocalAuthEnabled, async (req, res) => {
  try {
    const { username, password, nickname, email } = req.body || {};
    const cleanUsername = String(username || '').trim();
    if (!validateUsername(cleanUsername)) {
      return res.status(400).json({ error: '用户名须为 3-32 位字母、数字、下划线、点或短横线' });
    }
    const pwdCheck = validatePasswordStrength(password);
    if (!pwdCheck.valid) {
      return res.status(400).json({ error: pwdCheck.error });
    }

    const [cntRows] = await pool.query('SELECT COUNT(*) AS cnt FROM local_users');
    if (Number(cntRows[0].cnt) > 0) {
      return res.status(403).json({ error: '系统已完成初始化，请直接登录' });
    }

    const passwordHash = await hashPassword(password);
    const cleanNick = nickname ? String(nickname).trim().slice(0, 64) : cleanUsername;
    const cleanEmail = email ? String(email).trim().slice(0, 255) : null;

    await pool.query(
      "INSERT INTO local_users (id, username, password_hash, nickname, email, role) VALUES (1, ?, ?, ?, ?, 'admin')",
      [cleanUsername, passwordHash, cleanNick, cleanEmail]
    );
    await pool.query(
      `INSERT INTO allowed_users (user_id, username, nickname, email, status, approved_by)
       VALUES (1, ?, ?, ?, 'approved', 1)
       ON DUPLICATE KEY UPDATE
         username = VALUES(username),
         nickname = VALUES(nickname),
         email = VALUES(email),
         status = 'approved',
         approved_by = 1`,
      [cleanUsername, cleanNick, cleanEmail]
    );
    invalidateUserAccess(ADMIN_USER_ID);

    const user = {
      id: ADMIN_USER_ID,
      username: cleanUsername,
      nickname: cleanNick,
      email: cleanEmail,
      role: 'admin'
    };
    issueSessionCookies(res, user);
    SecurityLogger.log({
      userId: ADMIN_USER_ID,
      eventType: SecurityEvents.LOGIN_SUCCESS,
      req,
      details: { method: 'local_setup', username: cleanUsername }
    }).catch(function () {});

    res.json({ message: '管理员账号创建成功', user });
  } catch (err) {
    if (err && err.code === 'ER_DUP_ENTRY') {
      return res.status(403).json({ error: '系统已完成初始化，请直接登录' });
    }
    console.error('本地初始化失败:', err.message);
    res.status(500).json({ error: '初始化管理员失败' });
  }
});

// 本地账号登录
router.post('/local/login', localAuthLimiter, ensureLocalAuthEnabled, async (req, res) => {
  try {
    const { username, password } = req.body || {};
    const cleanUsername = String(username || '').trim();
    if (!cleanUsername || typeof password !== 'string' || !password) {
      return res.status(400).json({ error: '请输入用户名和密码' });
    }

    const [rows] = await pool.query(
      'SELECT id, username, password_hash, nickname, email, role FROM local_users WHERE username = ? LIMIT 1',
      [cleanUsername]
    );
    if (rows.length === 0) {
      SecurityLogger.log({
        userId: null,
        eventType: SecurityEvents.LOGIN_FAILED,
        req,
        details: { method: 'local', username: cleanUsername, reason: 'user_not_found' },
        success: false
      }).catch(function () {});
      return res.status(401).json({ error: '用户名或密码错误' });
    }

    const account = rows[0];
    const ok = await verifyPassword(password, account.password_hash);
    if (!ok) {
      SecurityLogger.log({
        userId: account.id,
        eventType: SecurityEvents.LOGIN_FAILED,
        req,
        details: { method: 'local', username: cleanUsername, reason: 'wrong_password' },
        success: false
      }).catch(function () {});
      return res.status(401).json({ error: '用户名或密码错误' });
    }

    const accessStatus = await getUserAccessStatus(account.id);
    if (accessStatus === 'blocked') {
      return res.status(403).json({ error: '当前账号已被管理员限制访问' });
    }
    if (accessStatus !== 'approved') {
      return res.status(403).json({ error: '账号正在等待管理员审批，批准后即可登录' });
    }

    const user = {
      id: account.id,
      username: account.username,
      nickname: account.nickname || null,
      email: account.email || null,
      role: account.role || (account.id === ADMIN_USER_ID ? 'admin' : 'user')
    };
    issueSessionCookies(res, user);
    SecurityLogger.log({
      userId: user.id,
      eventType: SecurityEvents.LOGIN_SUCCESS,
      req,
      details: { method: 'local', username: user.username }
    }).catch(function () {});

    res.json({ message: '登录成功', user });
  } catch (err) {
    console.error('本地登录失败:', err.message);
    res.status(500).json({ error: '登录失败，请稍后重试' });
  }
});

// 本地账号注册（需管理员在「用户管理」中审批通过后才可登录）
router.post('/local/register', localAuthLimiter, ensureLocalAuthEnabled, async (req, res) => {
  try {
    const { localAllowRegister } = getAppConfig();
    if (!localAllowRegister) {
      return res.status(403).json({ error: '当前未开放自主注册，请联系管理员' });
    }

    const [cntRows] = await pool.query('SELECT COUNT(*) AS cnt FROM local_users');
    if (Number(cntRows[0].cnt) === 0) {
      return res.status(400).json({ error: '请先初始化管理员账号' });
    }

    const { username, password, nickname, email } = req.body || {};
    const cleanUsername = String(username || '').trim();
    if (!validateUsername(cleanUsername)) {
      return res.status(400).json({ error: '用户名须为 3-32 位字母、数字、下划线、点或短横线' });
    }
    const pwdCheck = validatePasswordStrength(password);
    if (!pwdCheck.valid) {
      return res.status(400).json({ error: pwdCheck.error });
    }

    const passwordHash = await hashPassword(password);
    const cleanNick = nickname ? String(nickname).trim().slice(0, 64) : cleanUsername;
    const cleanEmail = email ? String(email).trim().slice(0, 255) : null;

    const [ins] = await pool.query(
      "INSERT INTO local_users (username, password_hash, nickname, email, role) VALUES (?, ?, ?, ?, 'user')",
      [cleanUsername, passwordHash, cleanNick, cleanEmail]
    );

    await ensureWhitelistEntry(ins.insertId, {
      username: cleanUsername,
      nickname: cleanNick,
      email: cleanEmail
    });

    res.status(201).json({
      message: '注册申请已提交，请等待管理员在「用户管理」中审批',
      status: 'pending'
    });
  } catch (err) {
    if (err && err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: '该用户名已被占用' });
    }
    console.error('本地注册失败:', err.message);
    res.status(500).json({ error: '注册失败，请稍后重试' });
  }
});

// 修改本地密码
router.post('/local/password', authMiddleware, ensureLocalAuthEnabled, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword) {
      return res.status(400).json({ error: '请输入当前密码' });
    }
    const pwdCheck = validatePasswordStrength(newPassword);
    if (!pwdCheck.valid) {
      return res.status(400).json({ error: pwdCheck.error });
    }

    const [rows] = await pool.query(
      'SELECT id, password_hash FROM local_users WHERE id = ? LIMIT 1',
      [req.user.id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: '本地账号不存在' });
    }

    const ok = await verifyPassword(currentPassword, rows[0].password_hash);
    if (!ok) {
      return res.status(400).json({ error: '当前密码不正确' });
    }

    const newHash = await hashPassword(newPassword);
    await pool.query('UPDATE local_users SET password_hash = ? WHERE id = ?', [newHash, req.user.id]);
    res.json({ message: '密码修改成功' });
  } catch (err) {
    console.error('修改密码失败:', err.message);
    res.status(500).json({ error: '修改密码失败' });
  }
});

router.post('/wecom-send', async (req, res) => {
  try {
    // 服务间认证：校验 X-SSO-API-Key 头
    const crypto = require('crypto');
    const apiKey = req.headers['x-sso-api-key'];
    const ssoApiKey = process.env.SSO_API_KEY;
    if (!apiKey || !ssoApiKey) {
      return res.status(401).json({ success: false, error: '未授权' });
    }
    // 使用常量时间比较防止时序攻击
    const apiKeyBuf = Buffer.from(apiKey);
    const expectedBuf = Buffer.from(ssoApiKey);
    if (apiKeyBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(apiKeyBuf, expectedBuf)) {
      return res.status(401).json({ success: false, error: '未授权' });
    }

    const { userId, content } = req.body;
    if (!userId || !content) {
      return res.status(400).json({ success: false, error: '参数不完整' });
    }

    // 使用邮局系统的企业微信配置发送消息
    const { getWecomPushSettings, getDecryptedCorpSecret, sendWecomMessage } = require('../services/wecomPush');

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
  const { authMode, oidcClientId, oidcIssuer, oidcPostLogoutUri } = getAppConfig();
  if (authMode !== 'oidc' || !oidcClientId || !oidcIssuer) {
    return res.redirect('/login');
  }
  const endSession = oidcIssuer + '/api/auth/oidc/logout-all'
    + '?client_id=' + encodeURIComponent(oidcClientId)
    + '&post_logout_redirect_uri=' + encodeURIComponent(oidcPostLogoutUri);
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
    // 滑动续期：每次刷新同时重签 30 天 refresh Cookie
    issueSessionCookies(res, {
      id: decoded.id,
      username: decoded.username,
      nickname: decoded.nickname || null,
      email: decoded.email || null,
      role: decoded.role || 'user'
    }, decoded.sid);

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
    const { authMode, localAllowRegister, authServiceUrl } = getAppConfig();
    let hasAdmin = true;
    if (authMode === 'local') {
      try {
        const [cntRows] = await pool.query('SELECT COUNT(*) AS cnt FROM local_users');
        hasAdmin = Number(cntRows[0].cnt) > 0;
      } catch (e) {
        hasAdmin = false;
      }
    }
    const securityUrl = authMode === 'oidc' && authServiceUrl
      ? authServiceUrl + '/security.html'
      : null;
    const allowRegister = authMode === 'local' && localAllowRegister;

    const token = req.cookies.token;
    let isLoggedIn = false;
    let user = null;

    // 1) 先尝试 access token（存在且有效时直接通过）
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
            return res.json({ hasAdmin, isLoggedIn: false, user: null, authMode, allowRegister, securityUrl });
          }
          // 校验用户白名单状态
          const status = await validateUserStatus(decoded.id, decoded.username);
          if (!status.valid) {
            res.clearCookie('token', { path: '/' });
            res.clearCookie('refresh_token', { path: '/' });
            return res.json({ hasAdmin, isLoggedIn: false, user: null, authMode, allowRegister, securityUrl });
          }

          isLoggedIn = true;
          user = { id: decoded.id, username: decoded.username, nickname: decoded.nickname, email: decoded.email, role: decoded.role };
        }
      } catch (e) {
        // access token 过期/无效，走下方 refresh 续签
      }
    }

    // 2) access Cookie 不存在或已失效时，尝试用 refresh token 静默续签
    if (!isLoggedIn) {
      const refreshToken = req.cookies.refresh_token;
      if (refreshToken) {
        try {
          const refreshVerify = verifyToken(refreshToken);
          if (!refreshVerify.valid) throw new Error(refreshVerify.error || 'REFRESH_INVALID');
          const refreshDecoded = refreshVerify.decoded;
          if (refreshDecoded.type === 'refresh') {
            if (refreshDecoded.sid && await oidcSidRevoked(refreshDecoded.sid)) {
              res.clearCookie('token', { path: '/' });
              res.clearCookie('refresh_token', { path: '/' });
              return res.json({ hasAdmin, isLoggedIn: false, user: null, authMode, allowRegister, securityUrl });
            }
            const status = await validateUserStatus(refreshDecoded.id, refreshDecoded.username);
            if (!status.valid) {
              res.clearCookie('token', { path: '/' });
              res.clearCookie('refresh_token', { path: '/' });
              return res.json({ hasAdmin, isLoggedIn: false, user: null, authMode, allowRegister, securityUrl });
            }

            // refresh token 有效，重新签发 access + refresh（滑动续期 30 天）
            issueSessionCookies(res, {
              id: refreshDecoded.id,
              username: refreshDecoded.username,
              nickname: refreshDecoded.nickname || null,
              email: refreshDecoded.email || null,
              role: refreshDecoded.role || 'user'
            }, refreshDecoded.sid);
            isLoggedIn = true;
            user = { id: refreshDecoded.id, username: refreshDecoded.username, nickname: refreshDecoded.nickname, email: refreshDecoded.email, role: refreshDecoded.role };
          }
        } catch (e2) {
          // refresh token 也无效，保持未登录状态
        }
      }
    }

    res.json({ hasAdmin, isLoggedIn, user, authMode, allowRegister, securityUrl });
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
    require('../services/inboxIdle').startIdleForUser(id);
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
    require('../services/inboxIdle').stopIdleForUser(id);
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
    require('../services/inboxIdle').stopIdleForUser(id);
    SecurityLogger.log({ userId: id, eventType: 'user_access_changed', req, details: { action: 'remove', by: req.user.id }, success: true }).catch(function () {});
    res.json({ success: true });
  } catch (err) {
    console.error('移除用户失败:', err);
    res.status(500).json({ success: false, error: '移除用户失败' });
  }
});

// ====== 飞书工作台免登 & 身份绑定 ======
const feishuStateCookieOptions = {
  httpOnly: true,
  secure: isProduction,
  sameSite: 'lax',
  path: '/api/auth/feishu'
};

router.get('/feishu/status', authMiddleware, async (req, res) => {
  try {
    const config = getAppConfig();
    const binding = await getFeishuBindingByUser(req.user.id);
    res.json({
      enabled: config.feishuSsoEnabled,
      redirect_uri: config.feishuSsoRedirectUri,
      bound: Boolean(binding),
      binding: binding ? {
        feishu_name: binding.feishu_name || null,
        feishu_email: binding.feishu_email || null,
        tenant_key: binding.tenant_key,
        open_id_tail: binding.open_id.slice(-6),
        updated_at: binding.updated_at
      } : null
    });
  } catch (err) {
    console.error('获取飞书免登绑定状态失败:', err.message);
    res.status(500).json({ error: '获取飞书绑定状态失败' });
  }
});

router.post('/feishu/unbind', authMiddleware, async (req, res) => {
  try {
    await unbindFeishuIdentity(req.user.id);
    res.json({ success: true });
  } catch (err) {
    console.error('解除飞书绑定失败:', err.message);
    res.status(500).json({ error: '解除飞书绑定失败' });
  }
});

router.get('/feishu/start', async (req, res) => {
  const config = getAppConfig();
  const mode = req.query.mode === 'bind' ? 'bind' : 'login';
  if (!config.feishuSsoEnabled) {
    if (mode === 'bind') {
      return res.redirect('/settings?tab=feishu&feishu_bind=disabled');
    }
    return res.redirect('/login?error=feishu_disabled');
  }

  let bindUserId = null;
  if (mode === 'bind') {
    const token = req.cookies && req.cookies.token;
    const verified = token ? verifyToken(token) : null;
    const uid = verified && verified.decoded ? Number(verified.decoded.id) : 0;
    if (!uid || !Number.isInteger(uid) || await getUserAccessStatus(uid) !== 'approved') {
      return res.redirect('/login?redirect=' + encodeURIComponent('/settings?tab=feishu'));
    }
    bindUserId = uid;
  }

  const defaultNext = mode === 'bind' ? '/settings?tab=feishu' : '/inbox';
  const next = sanitizeRedirectPath(typeof req.query.next === 'string' ? req.query.next : defaultNext);
  const safeNext = next === '/' && mode === 'login' ? '/inbox' : next;

  // 若当前会话已登录且通过白名单校验，直接跳转目标页，免重复 OAuth。
  if (mode === 'login') {
    const token = req.cookies && req.cookies.token;
    const verified = token ? verifyToken(token) : null;
    const uid = verified && verified.decoded ? Number(verified.decoded.id) : 0;
    if (uid && Number.isInteger(uid) && await getUserAccessStatus(uid) === 'approved') {
      return res.redirect(safeNext);
    }
  }

  const { state, cookieValue } = createFeishuStateToken({ mode, userId: bindUserId, next: safeNext });
  res.cookie(FEISHU_STATE_COOKIE, cookieValue, { ...feishuStateCookieOptions, maxAge: FEISHU_STATE_TTL_MS });
  res.redirect(buildFeishuAuthorizeUrl({ state, config }));
});

router.get('/feishu/callback', async (req, res) => {
  const config = getAppConfig();
  const stateCookie = req.cookies && req.cookies[FEISHU_STATE_COOKIE];
  res.clearCookie(FEISHU_STATE_COOKIE, feishuStateCookieOptions);

  const stateData = verifyFeishuStateCookie(stateCookie, req.query.state);
  if (!stateData) {
    return res.redirect('/login?error=feishu_state');
  }
  const failRedirect = stateData.mode === 'bind'
    ? '/settings?tab=feishu&feishu_bind=error'
    : '/login?error=feishu_failed';

  if (!config.feishuSsoEnabled || typeof req.query.code !== 'string' || !req.query.code) {
    return res.redirect(failRedirect);
  }

  try {
    const identity = await exchangeFeishuCodeForUserInfo(req.query.code, config);

    if (stateData.mode === 'bind') {
      if (await getUserAccessStatus(stateData.userId) !== 'approved') {
        return res.redirect('/login?error=feishu_forbidden');
      }
      await bindFeishuIdentity(stateData.userId, identity);
      return res.redirect('/settings?tab=feishu&feishu_bind=success');
    }

    const userId = await findUserByFeishuIdentity(identity.tenant_key, identity.open_id);
    if (!userId) {
      return res.redirect('/login?error=feishu_unbound');
    }
    if (await getUserAccessStatus(userId) !== 'approved') {
      return res.redirect('/login?error=feishu_forbidden');
    }

    const [[allowedRow]] = await pool.query(
      'SELECT user_id, username, nickname, email FROM allowed_users WHERE user_id = ? LIMIT 1',
      [userId]
    );
    let role = Number(userId) === ADMIN_USER_ID ? 'admin' : 'user';
    if (config.authMode === 'local') {
      const [[localRow]] = await pool.query(
        'SELECT username, nickname, email, role FROM local_users WHERE id = ? LIMIT 1',
        [userId]
      );
      if (localRow?.role) role = localRow.role;
      issueSessionCookies(res, {
        id: userId,
        username: localRow?.username || allowedRow?.username || ('user_' + userId),
        nickname: localRow?.nickname || allowedRow?.nickname || identity.name || null,
        email: localRow?.email || allowedRow?.email || identity.email || null,
        role
      });
    } else {
      issueSessionCookies(res, {
        id: userId,
        username: allowedRow?.username || ('user_' + userId),
        nickname: allowedRow?.nickname || identity.name || null,
        email: allowedRow?.email || identity.email || null,
        role
      });
    }

    SecurityLogger.log({
      userId,
      eventType: SecurityEvents.LOGIN_SUCCESS,
      req,
      details: { method: 'feishu_sso', tenant_key: identity.tenant_key },
      success: true
    }).catch(function () {});

    return res.redirect(sanitizeRedirectPath(stateData.next || '/inbox'));
  } catch (err) {
    if (err.code === 'FEISHU_BIND_CONFLICT') {
      return res.redirect('/settings?tab=feishu&feishu_bind=conflict');
    }
    console.error('飞书免登回调失败:', err.message);
    return res.redirect(failRedirect);
  }
});

module.exports = router;
