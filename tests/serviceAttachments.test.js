const test = require('node:test');
const assert = require('node:assert/strict');
const { parseServiceAttachments, sanitizeFilename } = require('../apps/server/src/utils/serviceAttachments');

test('parseServiceAttachments: 缺省或空数组放行', () => {
  assert.deepEqual(parseServiceAttachments(undefined), { ok: true, attachments: [] });
  assert.deepEqual(parseServiceAttachments(null), { ok: true, attachments: [] });
  assert.deepEqual(parseServiceAttachments([]), { ok: true, attachments: [] });
});

test('parseServiceAttachments: 合法 base64 JSON 附件转换正确并清洗路径与控制字符', () => {
  const raw = JSON.stringify({ hello: 'world' });
  const res = parseServiceAttachments([{
    filename: '../dir/export\r\n.json',
    content: Buffer.from(raw, 'utf8').toString('base64'),
    contentType: 'application/json'
  }]);
  assert.equal(res.ok, true);
  assert.equal(res.attachments.length, 1);
  assert.equal(res.attachments[0].filename, 'export.json');
  assert.equal(res.attachments[0].contentType, 'application/json');
  assert.equal(res.attachments[0].content.toString('utf8'), raw);
});

test('parseServiceAttachments: 拒绝非数组、超数量、非 base64、非法 contentType 与超大小', () => {
  assert.equal(parseServiceAttachments('bad').ok, false);
  assert.equal(parseServiceAttachments(Array(6).fill({ filename: 'a.txt', content: 'YWJj' })).ok, false);
  assert.equal(parseServiceAttachments([{ filename: 'a.txt', content: 'not-base64!' }]).ok, false);
  assert.equal(parseServiceAttachments([{ filename: 'a.txt', content: 'YWJj', encoding: 'utf8' }]).ok, false);
  assert.equal(parseServiceAttachments([{ filename: 'a.txt', content: 'YWJj', contentType: 'bad\r\ntype' }]).ok, false);
  const tooBig = Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64');
  assert.equal(parseServiceAttachments([{ filename: 'big.bin', content: tooBig }]).ok, false);
  assert.equal(sanitizeFilename('..\\evil\\a"b.txt'), 'ab.txt');
  assert.equal(sanitizeFilename('..'), '');
});
