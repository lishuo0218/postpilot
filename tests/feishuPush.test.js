const assert = require('node:assert/strict');
const { test } = require('node:test');

process.env.PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || 'https://mail.example.com';

const { buildFeishuCard, parseAttachments, formatFileSize } =
  require('../apps/server/src/services/feishuPush');

test('parseAttachments handles JSON strings, arrays, and invalid values', () => {
  assert.deepEqual(parseAttachments(null), []);
  assert.deepEqual(parseAttachments('not-json'), []);
  assert.deepEqual(
    parseAttachments(JSON.stringify([
      { filename: 'report.pdf', contentType: 'application/pdf', size: 2048 },
      { size: 512 }
    ])),
    [
      { filename: 'report.pdf', contentType: 'application/pdf', size: 2048 },
      { filename: '未命名附件', contentType: '', size: 512 }
    ]
  );
});

test('formatFileSize formats bytes, KB, and MB cleanly', () => {
  assert.equal(formatFileSize(null), '');
  assert.equal(formatFileSize(512), '512 B');
  assert.equal(formatFileSize(2048), '2.0 KB');
  assert.equal(formatFileSize(51200), '50 KB');
  assert.equal(formatFileSize(2 * 1024 * 1024), '2.0 MB');
});

test('buildFeishuCard builds compact blue card with streaming tag while summarizing', () => {
  const card = buildFeishuCard({
    id: 42,
    subject: '项目周报',
    from_name: '张三',
    from_email: 'zhangsan@example.com',
    received_at: '2026-12-23T08:00:00Z',
    attachments: [{ filename: '周报.pdf', size: 102400 }]
  }, null, { summarizing: true, streaming: true });

  assert.equal(card.schema, '2.0');
  assert.equal(card.config.width_mode, 'compact');
  assert.equal(card.config.streaming_mode, true);
  assert.equal(card.header.template, 'blue');
  assert.deepEqual(
    card.header.text_tag_list.map(t => t.text.content),
    ['摘要中', '1 个附件']
  );

  const summaryEl = card.body.elements.find(el => el.element_id === 'summary_md');
  assert.equal(summaryEl.tag, 'markdown');
  assert.equal(summaryEl.content, '摘要生成中…');

  const panels = card.body.elements.filter(el => el.tag === 'collapsible_panel');
  assert.equal(panels.length, 1);
  assert.equal(panels[0].expanded, false);
  assert.match(panels[0].header.title.content, /附件列表/);

  const button = card.body.elements.find(el => el.tag === 'button');
  assert.equal(button.behaviors[0].default_url, 'https://mail.example.com/inbox?id=42');
});

test('buildFeishuCard switches to orange header, caps tags at 3, and includes AI & attachment panels', () => {
  const card = buildFeishuCard({
    subject: '【重要】预算确认',
    from_email: 'finance@example.com',
    received_at: '2026-12-23T08:00:00Z',
    attachments: [
      { filename: 'budget_[2026].xlsx', size: 51200 },
      { filename: 'note.txt', size: 128 }
    ]
  }, {
    overview: '请核对附件预算并尽快答复。',
    keyPoints: [{ text: '总预算为 10 万元' }],
    actions: [{ text: '核对部门明细' }],
    deadlines: [{ text: '提交确认', when: '本周五前' }],
    reply: { text: '回复确认无误' }
  });

  assert.equal(card.config.streaming_mode, undefined);
  assert.equal(card.header.template, 'orange');
  assert.equal(card.header.text_tag_list.length, 3);
  assert.deepEqual(
    card.header.text_tag_list.map(t => t.text.content),
    ['2 个附件', '待回复', '有截止']
  );

  const panels = card.body.elements.filter(el => el.tag === 'collapsible_panel');
  assert.equal(panels.length, 2);
  assert.equal(panels[0].expanded, false);
  assert.match(panels[0].elements[0].content, /回复要求/);
  assert.match(panels[0].elements[0].content, /截止时间/);
  assert.match(panels[0].elements[0].content, /待办事项/);
  assert.match(panels[0].elements[0].content, /关键要点/);
  assert.match(panels[1].elements[0].content, /budget\\_\\\[2026\\\]\.xlsx/);

  const button = card.body.elements.find(el => el.tag === 'button');
  assert.equal(button.behaviors[0].default_url, 'https://mail.example.com/inbox');
});

test('buildFeishuCard supports legacy plain string summary with blue header', () => {
  const card = buildFeishuCard({
    id: 7,
    subject: '通知',
    from_email: 'notice@example.com'
  }, '例会改在周二上午十点。');

  assert.equal(card.header.template, 'blue');
  assert.equal(card.header.text_tag_list, undefined);
  const summaryEl = card.body.elements.find(el => el.element_id === 'summary_md');
  assert.equal(summaryEl.content, '**摘要**：例会改在周二上午十点。');
  assert.equal(card.body.elements.filter(el => el.tag === 'collapsible_panel').length, 0);
});
