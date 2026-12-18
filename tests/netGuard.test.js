const test = require('node:test');
const assert = require('node:assert/strict');
const { isForbiddenIp, assertPublicHttpUrl, assertPublicImapHost } = require('../apps/server/src/utils/netGuard');

test('isForbiddenIp 识别回环、私网、链路本地与 IPv6 ULA 地址', () => {
  assert.equal(isForbiddenIp('127.0.0.1'), true);
  assert.equal(isForbiddenIp('10.0.0.5'), true);
  assert.equal(isForbiddenIp('172.16.1.1'), true);
  assert.equal(isForbiddenIp('192.168.1.1'), true);
  assert.equal(isForbiddenIp('169.254.169.254'), true);
  assert.equal(isForbiddenIp('::1'), true);
  assert.equal(isForbiddenIp('::ffff:127.0.0.1'), true);
  assert.equal(isForbiddenIp('fc00::1'), true);
  assert.equal(isForbiddenIp('8.8.8.8'), false);
  assert.equal(isForbiddenIp('1.1.1.1'), false);
});

test('assertPublicHttpUrl 拦截内网 IP 与非 HTTP(S) 协议', async () => {
  await assert.rejects(() => assertPublicHttpUrl('http://127.0.0.1:8080'), /内网或保留地址/);
  await assert.rejects(() => assertPublicHttpUrl('http://192.168.0.1/v1'), /内网或保留地址/);
  await assert.rejects(() => assertPublicHttpUrl('http://localhost:3000'), /内网或保留地址|解析失败/);
  await assert.rejects(() => assertPublicHttpUrl('file:///etc/passwd'), /仅支持 http\/https/);
  await assert.doesNotReject(() => assertPublicHttpUrl('https://1.1.1.1/api'));
  await assert.doesNotReject(() => assertPublicImapHost('8.8.8.8'));
});
