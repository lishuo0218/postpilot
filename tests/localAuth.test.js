const test = require('node:test');
const assert = require('node:assert/strict');
const {
  hashPassword,
  verifyPassword,
  validateUsername,
  validatePasswordStrength
} = require('../apps/server/src/utils/localAuth');

test('hashPassword 与 verifyPassword 正常匹配与拒绝错误密码', async () => {
  const hash = await hashPassword('SuperSecret#2026');
  assert.ok(hash.startsWith('scrypt$'));
  assert.equal(await verifyPassword('SuperSecret#2026', hash), true);
  assert.equal(await verifyPassword('WrongPassword', hash), false);
});

test('verifyPassword 拒绝异常格式或空值', async () => {
  assert.equal(await verifyPassword('', 'scrypt$abc$def'), false);
  assert.equal(await verifyPassword('password123', ''), false);
  assert.equal(await verifyPassword('password123', 'bcrypt$abc$def'), false);
  assert.equal(await verifyPassword('password123', 'scrypt$onlytwo'), false);
});

test('validateUsername 规则校验', () => {
  assert.equal(validateUsername('admin'), true);
  assert.equal(validateUsername('user_01.test-a'), true);
  assert.equal(validateUsername('ab'), false);
  assert.equal(validateUsername('bad user'), false);
  assert.equal(validateUsername('中文用户名'), false);
});

test('validatePasswordStrength 长度校验', () => {
  assert.equal(validatePasswordStrength('1234567').valid, false);
  assert.equal(validatePasswordStrength('12345678').valid, true);
  assert.equal(validatePasswordStrength('x'.repeat(129)).valid, false);
});
