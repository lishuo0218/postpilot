const assert = require('node:assert/strict');
const { test } = require('node:test');

process.env.PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || 'https://mail.example.com';

const { buildFeishuCard, extractVerificationCode, parseAttachments, formatFileSize, truncatePreview } =
  require('../apps/server/src/services/feishuPush');

function findButton(card) {
  for (const el of card.body.elements) {
    if (el.tag === 'button') return el;
    if (el.tag === 'column_set') {
      for (const col of el.columns) {
        const btn = col.elements.find(c => c.tag === 'button');
        if (btn) return btn;
      }
    }
  }
  return null;
}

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

test('buildFeishuCard builds compact blue card with streaming tag and two-column footer', () => {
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
  assert.equal(card.config.summary.content, '张三：项目周报');
  assert.equal(card.header.template, 'blue');
  assert.equal(card.header.title.content, '✉️ 项目周报');
  assert.deepEqual(
    card.header.text_tag_list.map(t => t.text.content),
    ['摘要中', '1 个附件']
  );

  const summaryEl = card.body.elements.find(el => el.element_id === 'summary_md');
  assert.equal(summaryEl.tag, 'markdown');
  assert.equal(summaryEl.content, '📝 摘要生成中…');

  const panels = card.body.elements.filter(el => el.tag === 'collapsible_panel');
  assert.equal(panels.length, 1);
  assert.equal(panels[0].expanded, false);
  assert.match(panels[0].header.title.content, /附件列表/);

  assert.ok(card.body.elements.some(el => el.tag === 'hr'));
  assert.ok(card.body.elements.some(el => el.tag === 'column_set'));
  const button = findButton(card);
  assert.equal(button.behaviors[0].default_url, 'https://mail.example.com/inbox?id=42');
});

test('buildFeishuCard highlights reply/deadline, shows counts in panel title, and uses orange header', () => {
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
  assert.equal(
    card.config.summary.content,
    '[待回复] finance@example.com：请核对附件预算并尽快答复。 — 【重要】预算确认'
  );
  assert.equal(card.header.template, 'orange');
  assert.equal(card.header.title.content, '⏰ 【重要】预算确认');
  assert.equal(card.header.text_tag_list.length, 3);
  assert.deepEqual(
    card.header.text_tag_list.map(t => t.text.content),
    ['2 个附件', '待回复', '有截止']
  );

  const highlight = card.body.elements.find(el => el.tag === 'markdown' && el.element_id !== 'summary_md');
  assert.match(highlight.content, /⏰ \*\*截止\*\*：本周五前 · 提交确认/);
  assert.match(highlight.content, /↩️ \*\*待回复\*\*：回复确认无误/);

  const panels = card.body.elements.filter(el => el.tag === 'collapsible_panel');
  assert.equal(panels.length, 2);
  assert.equal(panels[0].expanded, false);
  assert.equal(panels[0].header.title.content, '**AI 详情**（待办 1 · 要点 1）');
  assert.match(panels[0].elements[0].content, /待办事项/);
  assert.match(panels[0].elements[0].content, /关键要点/);
  assert.match(panels[1].elements[0].content, /budget\\_\\\[2026\\\]\.xlsx/);

  const button = findButton(card);
  assert.equal(button.behaviors[0].default_url, 'https://mail.example.com/inbox');
});

test('buildFeishuCard supports legacy plain string summary with blue header', () => {
  const card = buildFeishuCard({
    id: 7,
    subject: '通知',
    from_email: 'notice@example.com'
  }, '例会改在周二上午十点。');

  assert.equal(card.header.template, 'blue');
  assert.equal(card.config.summary.content, 'notice@example.com：例会改在周二上午十点。 — 通知');
  assert.equal(card.header.title.content, '✉️ 通知');
  assert.equal(card.header.text_tag_list, undefined);
  const summaryEl = card.body.elements.find(el => el.element_id === 'summary_md');
  assert.equal(summaryEl.content, '📝 **摘要**：例会改在周二上午十点。');
  assert.equal(card.body.elements.filter(el => el.tag === 'collapsible_panel').length, 0);
});

test('buildFeishuCard routes button through Feishu SSO start when enabled', () => {
  const prevId = process.env.FEISHU_SSO_APP_ID;
  const prevSecret = process.env.FEISHU_SSO_APP_SECRET;
  process.env.FEISHU_SSO_APP_ID = 'cli_sso_test';
  process.env.FEISHU_SSO_APP_SECRET = 'sec_sso_test';
  try {
    const card = buildFeishuCard({ id: 99, subject: '免登测试', from_email: 'a@example.com' });
    const button = findButton(card);
    assert.equal(
      button.behaviors[0].default_url,
      'https://mail.example.com/api/auth/feishu/start?next=%2Finbox%3Fid%3D99'
    );
  } finally {
    if (prevId === undefined) delete process.env.FEISHU_SSO_APP_ID;
    else process.env.FEISHU_SSO_APP_ID = prevId;
    if (prevSecret === undefined) delete process.env.FEISHU_SSO_APP_SECRET;
    else process.env.FEISHU_SSO_APP_SECRET = prevSecret;
  }
});

test('extractVerificationCode detects Chinese and English OTP emails and ignores normal emails', () => {
  assert.deepEqual(
    extractVerificationCode({
      subject: '登录验证码通知',
      body_text: '您的验证码是 482910，5 分钟内有效，请勿泄露。'
    }),
    { code: '482910', expiresIn: '5 分钟内有效' }
  );
  assert.deepEqual(
    extractVerificationCode({
      subject: 'Your verification code',
      body_html: '<p>Your verification code is <b>903124</b>. Valid for 10 minutes.</p>'
    }),
    { code: '903124', expiresIn: '10 分钟内有效' }
  );
  assert.deepEqual(
    extractVerificationCode({
      subject: '安全通知',
      body_text: '654321 是您的动态码，有效期为 3 分钟。'
    }),
    { code: '654321', expiresIn: '3 分钟内有效' }
  );
  assert.equal(
    extractVerificationCode({
      subject: '2026 年项目预算通知',
      body_text: '请在本周五前提交预算表。'
    }),
    null
  );
});

test('buildFeishuCard renders wathet OTP card without deadline tag or AI panel', () => {
  const card = buildFeishuCard({
    id: 123,
    subject: '登录验证码',
    from_email: 'noreply@example.com'
  }, {
    overview: '验证码 482910',
    deadlines: [{ text: '验证码失效', when: '5 分钟内' }],
    reply: { text: '无需回复' }
  }, { otp: { code: '482910', expiresIn: '5 分钟内有效' } });

  assert.equal(card.header.template, 'wathet');
  assert.equal(card.header.title.content, '🔐 登录验证码');
  assert.deepEqual(
    card.header.text_tag_list.map(t => t.text.content),
    ['验证码']
  );
  assert.equal(card.body.elements[0].content, '🔐 验证码：`482910`（5 分钟内有效）');
  assert.equal(card.body.elements.filter(el => el.tag === 'collapsible_panel').length, 0);
});

test('buildFeishuCard formats summary preview with overview first, priority prefixes, and plain text', () => {
  const deadlineCard = buildFeishuCard({
    id: 8,
    subject: '   合同_[2026]\n需要确认  ',
    from_name: '   ',
    from_email: 'legal@example.com'
  }, {
    overview: '请在截止前确认。',
    deadlines: [{ text: '确认合同', when: '周五前' }]
  });
  assert.equal(deadlineCard.header.subtitle.content, 'legal@example.com');
  assert.equal(
    deadlineCard.config.summary.content,
    '[有截止] legal@example.com：请在截止前确认。 — 合同_[2026] 需要确认'
  );

  const actionCard = buildFeishuCard({
    id: 9,
    subject: '周会',
    from_name: '助理'
  }, {
    overview: '请准备材料。',
    actions: [{ text: '准备 PPT' }]
  });
  assert.equal(actionCard.config.summary.content, '[有待办] 助理：请准备材料。 — 周会');

  const noSubjectCard = buildFeishuCard({
    id: 10,
    subject: '   ',
    from_name: '助理'
  }, {
    overview: '下午三点开会。'
  });
  assert.equal(noSubjectCard.config.summary.content, '助理：下午三点开会。');

  const longSenderCard = buildFeishuCard({
    id: 11,
    subject: '账户安全提醒',
    from_email: 'no-reply-notifications@long-subdomain.example.com'
  }, null);
  assert.equal(longSenderCard.config.summary.content, 'no-reply-notifications@…：账户安全提醒');
});

test('buildFeishuCard sanitizes controls/bidi chars, non-strings, and blank summary items', () => {
  const card = buildFeishuCard({
    id: 12,
    subject: '重要\x00\x07\x7f\u202E\u200B\uFEFF通知👨‍👩‍👧‍👦',
    from_name: { bad: true },
    from_email: 'alice\u202E@example.com'
  }, {
    overview: '请查看详情\u2066。',
    keyPoints: [null, { text: '   ' }],
    actions: [null, { text: '' }],
    deadlines: [{ text: '   ' }],
    reply: { text: '   ' }
  });

  assert.equal(card.header.template, 'blue');
  assert.equal(card.header.text_tag_list, undefined);
  assert.equal(card.header.subtitle.content, 'alice@example.com');
  assert.equal(card.header.title.content, '✉️ 重要通知👨‍👩‍👧‍👦');
  assert.equal(card.config.summary.content, 'alice@example.com：请查看详情。 — 重要通知👨‍👩‍👧‍👦');

  const fallbackCard = buildFeishuCard({ id: 13, subject: 12345, from_name: null, from_email: '' }, null);
  assert.equal(fallbackCard.header.subtitle.content, '未知');
  assert.equal(fallbackCard.config.summary.content, '未知：（无主题）');
});

test('truncatePreview preserves emoji and ZWJ grapheme clusters at boundary and handles small limits', () => {
  const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' });
  const countGraphemes = text => Array.from(segmenter.segment(text)).length;

  // 将代理对 emoji 精确放在第 99 个字形（截断边界）
  const rocketAtBoundary = 'a'.repeat(98) + '🚀' + 'b'.repeat(5);
  const rocketTruncated = truncatePreview(rocketAtBoundary, 100);
  assert.equal(countGraphemes(rocketTruncated), 100);
  assert.equal(rocketTruncated, 'a'.repeat(98) + '🚀…');

  // 将 ZWJ 组合 emoji 精确放在第 99 个字形（截断边界）
  const family = '👨‍👩‍👧‍👦';
  const zwjAtBoundary = 'a'.repeat(98) + family + 'end';
  const zwjTruncated = truncatePreview(zwjAtBoundary, 100);
  assert.equal(countGraphemes(zwjTruncated), 100);
  assert.equal(zwjTruncated, 'a'.repeat(98) + family + '…');

  assert.equal(truncatePreview('hello', 0), '');
  assert.equal(truncatePreview('hello', -3), '');
  assert.equal(truncatePreview('hello', 1), '…');
  assert.equal(truncatePreview('a', 1), 'a');
});
