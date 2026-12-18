const test = require('node:test');
const assert = require('node:assert/strict');
const { getAppConfig, parseMtlsClientUserMap } = require('../apps/server/src/config/appConfig');

test('默认配置无个人域名硬编码且开箱使用 local + auto mTLS', () => {
  const cfg = getAppConfig({});
  assert.equal(cfg.port, 2269);
  assert.equal(cfg.httpsPort, 2270);
  assert.equal(cfg.publicBaseUrl, 'http://localhost:2269');
  assert.equal(cfg.publicOrigin, 'http://localhost:2269');
  assert.equal(cfg.jwtIssuer, 'localhost:2269');
  assert.deepEqual(cfg.jwtTrustedIssuers, ['localhost:2269']);
  assert.equal(cfg.authMode, 'local');
  assert.equal(cfg.mtlsMode, 'auto');
  assert.deepEqual(cfg.mtlsClientUserMap, { localhost: 1 });
});

test('配置了 OIDC_CLIENT_ID 未显式指定 AUTH_MODE 时自动推导为 oidc', () => {
  const cfg = getAppConfig({
    PUBLIC_BASE_URL: 'https://mail.example.com/',
    OIDC_ISSUER: 'https://auth.example.com/',
    OIDC_CLIENT_ID: 'client-123',
    OIDC_CLIENT_SECRET: 'secret-456',
    JWT_TRUSTED_ISSUERS: 'portal.example.com'
  });
  assert.equal(cfg.authMode, 'oidc');
  assert.equal(cfg.publicBaseUrl, 'https://mail.example.com');
  assert.equal(cfg.jwtIssuer, 'mail.example.com');
  assert.deepEqual(cfg.jwtTrustedIssuers, ['mail.example.com', 'portal.example.com']);
  assert.equal(cfg.oidcRedirectUri, 'https://mail.example.com/api/auth/oidc/callback');
  assert.equal(cfg.oidcPostLogoutUri, 'https://mail.example.com/');
});

test('parseMtlsClientUserMap 正确解析 CN 到 user_id 映射', () => {
  assert.deepEqual(
    parseMtlsClientUserMap('portal.example.com:1, worker.internal:2'),
    { 'portal.example.com': 1, 'worker.internal': 2 }
  );
  assert.deepEqual(parseMtlsClientUserMap(''), { localhost: 1 });
});
