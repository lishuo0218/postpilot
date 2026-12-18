const test = require('node:test');
const assert = require('node:assert/strict');
const {
  HOLIDAY_DEFINITIONS,
  getHolidayDate,
  getTemplateContent,
  buildBuiltinHolidayTemplate
} = require('../apps/server/src/routes/holidays');

test('getHolidayDate 正确计算公历、农历与节气日期', () => {
  const newYear = HOLIDAY_DEFINITIONS.find((d) => d.key === 'new_year');
  const d1 = getHolidayDate(newYear, 2026);
  assert.equal(d1.getFullYear(), 2026);
  assert.equal(d1.getMonth(), 0);
  assert.equal(d1.getDate(), 1);

  const spring = HOLIDAY_DEFINITIONS.find((d) => d.key === 'spring_festival');
  const d2 = getHolidayDate(spring, 2026);
  assert.ok(d2 instanceof Date && !Number.isNaN(d2.getTime()));

  const lichun = HOLIDAY_DEFINITIONS.find((d) => d.key === 'lichun');
  const d3 = getHolidayDate(lichun, 2026);
  assert.equal(d3.getFullYear(), 2026);
  assert.equal(d3.getMonth(), 1); // 2月
});

test('getTemplateContent 与内置通用模板兜底校验', () => {
  const newYear = HOLIDAY_DEFINITIONS.find((d) => d.key === 'new_year');
  const builtinHtml = buildBuiltinHolidayTemplate(newYear);
  assert.ok(typeof builtinHtml === 'string' && builtinHtml.includes('{{recipient_name}}'));
  assert.ok(builtinHtml.includes('元旦'));

  const html = getTemplateContent('new_year.html');
  assert.ok(typeof html === 'string' && html.includes('<html'));
  assert.equal(getTemplateContent('../../etc/passwd'), null);
  assert.equal(getTemplateContent('unknown_nonexistent_file.html'), null);
});
