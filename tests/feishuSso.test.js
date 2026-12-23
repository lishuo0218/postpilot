const assert = require('node:assert/strict');
const { test } = require('node:test');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-feishu-sso';
process.env.SIGN_SECRET = process.env.SIGN_SECRET || 'test-sign-secret-for-feishu-sso';
process.env.PUBLIC_BASE_URL = 'https://mail.example.com';
process.env.FEISHU_SSO_APP_ID = 'cli_test_app';
process.env.FEISHU_SSO_APP_SECRET = 'test_secret';

const { getAppConfig } = require('../apps/server/src/config/appConfig');
const {
  createStateToken,
  verifyStateCookie,
  buildAuthorizeUrl
} = require('../apps/server/src/services/feishuSso');

test('appConfig derives Feishu SSO enabled flag and default redirect URI', () => {
  const cfg = getAppConfig({
    PUBLIC_BASE_URL: 'https://mail.example.com',
    FEISHU_SSO_APP_ID: 'cli_abc',
    FEISHU_SSO_APP_SECRET: 'sec_xyz'
  });
  assert.equal(cfg.feishuSsoEnabled, true);
  assert.equal(cfg.feishuSsoAppId, 'cli_abc');
  assert.equal(cfg.feishuSsoRedirectUri, 'https://mail.example.com/api/auth/feishu/callback');

  const disabled = getAppConfig({ PUBLIC_BASE_URL: 'https://mail.example.com', FEISHU_SSO_APP_ID: 'cli_abc' });
  assert.equal(disabled.feishuSsoEnabled, false);
});

test('createStateToken and verifyStateCookie support login and bind modes', () => {
  const login = createStateToken({ mode: 'login', next: '/inbox' });
  const verifiedLogin = verifyStateCookie(login.cookieValue, login.state);
  assert.equal(verifiedLogin.mode, 'login');
  assert.equal(verifiedLogin.next, '/inbox');
  assert.equal(verifiedLogin.userId, null);

  const bind = createStateToken({ mode: 'bind', userId: 7, next: '/settings?tab=feishu' });
  const verifiedBind = verifyStateCookie(bind.cookieValue, bind.state);
  assert.equal(verifiedBind.mode, 'bind');
  assert.equal(verifiedBind.userId, 7);
  assert.equal(verifiedBind.next, '/settings?tab=feishu');
});

test('verifyStateCookie rejects mismatched state or tampered signature', () => {
  const login = createStateToken({ mode: 'login', next: '/inbox' });
  assert.equal(verifyStateCookie(login.cookieValue, 'wrong-state'), null);
  assert.equal(verifyStateCookie(login.cookieValue + 'x', login.state), null);
  assert.equal(verifyStateCookie('invalid', login.state), null);
});

test('buildAuthorizeUrl creates valid Feishu OAuth2 authorize URL', () => {
  const url = new URL(buildAuthorizeUrl({ state: 'st_123' }));
  assert.equal(url.origin, 'https://passport.feishu.cn');
  assert.equal(url.pathname, '/suite/passport/oauth/authorize');
  assert.equal(url.searchParams.get('client_id'), 'cli_test_app');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://mail.example.com/api/auth/feishu/callback');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('state'), 'st_123');
});
