const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

test('jwtUtils 严格校验证书 issuer 白名单与跨系统声明', () => {
  const prevSecret = process.env.JWT_SECRET;
  const prevIssuer = process.env.JWT_ISSUER;
  const prevTrusted = process.env.JWT_TRUSTED_ISSUERS;

  process.env.JWT_SECRET = 'test-unit-secret-for-postpilot-12345';
  process.env.JWT_ISSUER = 'mail.example.com';
  process.env.JWT_TRUSTED_ISSUERS = 'mail.example.com,portal.example.com';

  try {
    const { signAccessToken, signRefreshToken, verifyToken } = require('../apps/server/src/utils/jwtUtils');

    const access = signAccessToken({ id: 1, username: 'admin', role: 'admin', type: 'access' });
    const verified = verifyToken(access);
    assert.equal(verified.valid, true);
    assert.equal(verified.decoded.iss, 'mail.example.com');
    assert.equal(verified.decoded.id, 1);

    const refresh = signRefreshToken({ id: 1, username: 'admin', role: 'admin', sid: 'sid-1' });
    const verifiedRefresh = verifyToken(refresh);
    assert.equal(verifiedRefresh.valid, true);
    assert.equal(verifiedRefresh.decoded.type, 'refresh');
    assert.equal(verifiedRefresh.decoded.sid, 'sid-1');

    // 未在信任列表的 issuer 必须被拦截
    const untrusted = jwt.sign(
      { id: 1, type: 'access' },
      process.env.JWT_SECRET,
      { issuer: 'evil.example.com', expiresIn: '5m' }
    );
    assert.equal(verifyToken(untrusted).valid, false);

    // 跨系统 token 缺少 crossSystem 或 aud 时必须拦截
    const missingAud = jwt.sign(
      { id: 1, type: 'access' },
      process.env.JWT_SECRET,
      { issuer: 'portal.example.com', expiresIn: '5m' }
    );
    assert.equal(verifyToken(missingAud).valid, false);

    // 完整的跨系统 token 应放行
    const validCross = jwt.sign(
      { id: 1, type: 'access', crossSystem: true },
      process.env.JWT_SECRET,
      { issuer: 'portal.example.com', audience: 'mail.example.com', expiresIn: '5m' }
    );
    assert.equal(verifyToken(validCross).valid, true);
  } finally {
    if (prevSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = prevSecret;
    if (prevIssuer === undefined) delete process.env.JWT_ISSUER; else process.env.JWT_ISSUER = prevIssuer;
    if (prevTrusted === undefined) delete process.env.JWT_TRUSTED_ISSUERS; else process.env.JWT_TRUSTED_ISSUERS = prevTrusted;
  }
});
