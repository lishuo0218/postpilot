const assert = require('node:assert/strict');
const { test } = require('node:test');
const { prepareInboxSummary, summaryMessages, readOverviewPreview, parseInboxSummary } =
  require('../apps/server/src/services/inboxSummary');

function input(body, subject = '项目邮件') {
  return prepareInboxSummary({ subject, body_text: body });
}

test('inbox summary renders an informational email without optional sections', () => {
  const email = input('周二上午十点举行例会。这是通知，无需回复。');
  assert.deepEqual(parseInboxSummary('{"overview":"例会安排在周二上午十点。"}', email), {
    overview: '例会安排在周二上午十点。',
    keyPoints: [],
    actions: [],
    deadlines: [],
    reply: null,
    truncated: false,
    subjectOnly: false,
  });
});

test('key points supplement the overview in order and require source evidence even in a notice', () => {
  const email = input('例会改为线上，周二上午十点开始。仅限项目组成员参加。会后会发送录屏。');
  const result = parseInboxSummary(JSON.stringify({
    overview: '例会改为线上。',
    keyPoints: [
      { text: '会议在周二上午十点开始', source: '周二上午十点开始。' },
      { text: '例会改为线上', source: '例会改为线上' },
      { text: '所有员工都可以参加', source: '面向全体员工。' },
      { text: '仅项目组成员参加', source: '仅限项目组成员参加。' },
      { text: '仅项目组成员参加。', source: '仅限项目组成员参加。' },
      { text: '会后发送录屏', source: '会后会发送录屏。' },
    ],
  }), email);
  assert.deepEqual(result.keyPoints, [
    { text: '会议在周二上午十点开始', source: '周二上午十点开始。' },
    { text: '仅项目组成员参加', source: '仅限项目组成员参加。' },
    { text: '会后发送录屏', source: '会后会发送录屏。' },
  ]);
  assert.deepEqual(result.actions, []);
  assert.deepEqual(result.deadlines, []);
});

test('streamed overview decodes only complete JSON characters and never exposes the action fields', () => {
  assert.equal(readOverviewPreview('{"over'), null);
  assert.equal(readOverviewPreview('{"actions":[{"text":"先批准"}]'), null);
  const heading = '```json\n{"overview":"请核对\\';
  assert.deepEqual(readOverviewPreview(heading), { text: '请核对', complete: false });
  assert.deepEqual(readOverviewPreview(heading + 'u680'), { text: '请核对', complete: false });
  assert.deepEqual(readOverviewPreview(heading + 'u6807\\uD83D'), { text: '请核对标', complete: false });
  assert.deepEqual(readOverviewPreview(heading + 'u6807\\uD83D\\uDE00\\"引号" ,"actions":['), {
    text: '请核对标😀"引号',
    complete: true,
  });
});

test('extraction keeps supported actions and preserves a relative deadline verbatim', () => {
  const original = '请下周五前在系统提交预算，提交后请回信确认。';
  const format = {
    overview: '发件人要求提交预算并回信确认。',
    actions: [{ text: '在系统提交预算', source: original }],
    deadlines: [{ text: '提交预算', when: '下周五前', source: original }],
    reply: { text: '提交后回信确认', source: '提交后请回信确认。' },
  };
  const formattedJson = '```json\n' + JSON.stringify(format) + '\n```';
  const result = parseInboxSummary(formattedJson, input(original));
  assert.deepEqual(result.actions, format.actions);
  assert.deepEqual(result.deadlines, format.deadlines);
  assert.deepEqual(result.reply, format.reply);
});

test('unsupported claims, inferred dates and urgency without a boundary are removed', () => {
  const email = input('请尽快核对订单并请回信确认。');
  const result = parseInboxSummary(JSON.stringify({
    overview: '发件人请收件人核对订单。',
    actions: [
      { text: '核对订单', source: '请尽快核对订单' },
      { text: '报销', source: '请填写报销单' },
    ],
    deadlines: [
      { text: '核对订单', when: '尽快', source: '请尽快核对订单' },
      { text: '核对订单', when: '2026-12-25', source: '请尽快核对订单' },
    ],
    reply: { text: '完成后回信', source: '完成后请回信确认' },
  }), email);
  assert.deepEqual(result.actions.map((action) => action.text), ['核对订单']);
  assert.deepEqual(result.deadlines, []);
  assert.equal(result.reply, null);
});

test('HTML-only email is converted to readable text and subject-only context is identified', () => {
  const email = prepareInboxSummary({
    subject: '确认报价',
    body_html: '<p>请在<b>月底前</b>回复是否同意 &amp; 附上意见</p><img src="https://example.test/pixel">',
  });
  assert.match(email.data.body, /请在月底前回复是否同意 & 附上意见/);
  assert.doesNotMatch(email.data.body, /pixel/);
  assert.equal(email.subjectOnly, false);
  assert.equal(prepareInboxSummary({ subject: '仅有主题' }).subjectOnly, true);
  assert.equal(input('字'.repeat(25000)).truncated, true);

  const messages = summaryMessages(email);
  assert.equal(messages[0].role, 'system');
  assert.deepEqual(JSON.parse(messages[1].content), email.data);
  assert.throws(() => parseInboxSummary('{"actions":[]}', email), /有效概述/);
});
