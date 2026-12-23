/**
 * 应用统一配置解析（从环境变量派生，源码不含个人域名硬编码）
 */

function parsePositiveInt(val, fallback) {
  const n = parseInt(val, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function stripTrailingSlash(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function parseMtlsClientUserMap(raw) {
  const map = {};
  const input = String(raw || '').trim();
  if (!input) {
    return { localhost: 1 };
  }
  input.split(',').forEach(function (entry) {
    const item = entry.trim();
    if (!item) return;
    const sep = item.lastIndexOf(':');
    if (sep > 0) {
      const cn = item.slice(0, sep).trim();
      const uid = parsePositiveInt(item.slice(sep + 1).trim(), 0);
      if (cn && uid > 0) map[cn] = uid;
    } else {
      map[item] = 1;
    }
  });
  return Object.keys(map).length > 0 ? map : { localhost: 1 };
}

function getAppConfig(env = process.env) {
  const port = parsePositiveInt(env.PORT, 2269);
  const httpsPort = parsePositiveInt(env.HTTPS_PORT, 2270);

  const rawBaseUrl = stripTrailingSlash(env.PUBLIC_BASE_URL || env.TRACKING_BASE_URL || '');
  const publicBaseUrl = rawBaseUrl || ('http://localhost:' + port);

  let publicOrigin = 'http://localhost:' + port;
  let defaultHost = 'localhost';
  try {
    const u = new URL(publicBaseUrl);
    publicOrigin = u.origin;
    defaultHost = u.host || 'localhost';
  } catch (e) {
    // 忽略非法 URL，保留 localhost 回退
  }

  const jwtIssuer = String(env.JWT_ISSUER || '').trim() || defaultHost || 'postpilot.local';
  const trustedSet = new Set([jwtIssuer]);
  if (env.JWT_TRUSTED_ISSUERS) {
    String(env.JWT_TRUSTED_ISSUERS)
      .split(',')
      .map(function (s) { return s.trim(); })
      .filter(Boolean)
      .forEach(function (s) { trustedSet.add(s); });
  }
  const jwtTrustedIssuers = Array.from(trustedSet);

  const rawAuthMode = String(env.AUTH_MODE || '').trim().toLowerCase();
  const oidcClientId = String(env.OIDC_CLIENT_ID || '').trim();
  const oidcClientSecret = String(env.OIDC_CLIENT_SECRET || '').trim();
  const authMode = (rawAuthMode === 'local' || rawAuthMode === 'oidc')
    ? rawAuthMode
    : (oidcClientId ? 'oidc' : 'local');

  const localAllowRegister = String(env.LOCAL_ALLOW_REGISTER || 'true').trim().toLowerCase() !== 'false';

  const oidcIssuer = stripTrailingSlash(env.OIDC_ISSUER || env.AUTH_SERVICE_URL || '');
  const authServiceUrl = stripTrailingSlash(env.AUTH_SERVICE_URL || oidcIssuer || '');
  const oidcRedirectUri = String(env.OIDC_REDIRECT_URI || '').trim() || (publicBaseUrl + '/api/auth/oidc/callback');
  const oidcPostLogoutUri = String(env.OIDC_POST_LOGOUT_URI || '').trim() || (publicBaseUrl + '/');

  const rawMtls = String(env.MTLS_ENABLED || 'auto').trim().toLowerCase();
  const mtlsMode = (rawMtls === 'true' || rawMtls === 'false' || rawMtls === 'auto') ? rawMtls : 'auto';
  const mtlsClientUserMap = parseMtlsClientUserMap(env.MTLS_CLIENT_USER_MAP);

  const feishuSsoAppId = String(env.FEISHU_SSO_APP_ID || '').trim();
  const feishuSsoAppSecret = String(env.FEISHU_SSO_APP_SECRET || '').trim();
  const feishuSsoEnabled = Boolean(feishuSsoAppId && feishuSsoAppSecret);
  const feishuSsoRedirectUri = String(env.FEISHU_SSO_REDIRECT_URI || '').trim() || (publicBaseUrl + '/api/auth/feishu/callback');

  return {
    port,
    httpsPort,
    publicBaseUrl,
    publicOrigin,
    jwtIssuer,
    jwtTrustedIssuers,
    authMode,
    localAllowRegister,
    authServiceUrl,
    oidcIssuer,
    oidcClientId,
    oidcClientSecret,
    oidcRedirectUri,
    oidcPostLogoutUri,
    mtlsMode,
    mtlsClientUserMap,
    feishuSsoEnabled,
    feishuSsoAppId,
    feishuSsoAppSecret,
    feishuSsoRedirectUri
  };
}

module.exports = {
  getAppConfig,
  parseMtlsClientUserMap
};
