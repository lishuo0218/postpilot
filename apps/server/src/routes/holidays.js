const { isUserAllowed } = require('../services/userAccess');
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Solar, Lunar } = require('lunar-javascript');
const { pool } = require('../config/database');
const { HOLIDAY_TEMPLATES_DIR } = require('../config/paths');

const { createSmtpTransport, buildFromAddress } = require('../utils/smtpTransport');
const { authMiddleware } = require('../middleware/auth');
const { getRecipientName } = require('../utils/recipientHelper');
const { embedTrackingPixel } = require('../utils/tracking');

const router = express.Router();

router.use(authMiddleware);

// 格式化日期为本地时间字符串（避免 toISOString 的 UTC 偏移问题）
function formatDateLocal(date) {
  var year = date.getFullYear();
  var month = String(date.getMonth() + 1).padStart(2, '0');
  var day = String(date.getDate()).padStart(2, '0');
  return year + '-' + month + '-' + day;
}

// 所有预定义的节日/节气列表
const HOLIDAY_DEFINITIONS = [
  // 公历节日
  { key: 'new_year', name: '元旦', type: 'solar', month: 1, day: 1, template: 'new_year.html', greeting: '新年新气象' },
  { key: 'valentines', name: '情人节', type: 'solar', month: 2, day: 14, template: 'valentines.html', greeting: '甜蜜美满' },
  { key: 'womens_day', name: '妇女节', type: 'solar', month: 3, day: 8, template: 'womens_day.html', greeting: '芳华永驻' },
  { key: 'labor_day', name: '劳动节', type: 'solar', month: 5, day: 1, template: 'labor_day.html', greeting: '劳动光荣' },
  { key: 'childrens_day', name: '儿童节', type: 'solar', month: 6, day: 1, template: 'childrens_day.html', greeting: '童心永驻' },
  { key: 'mothers_day', name: '母亲节', type: 'solar', month: 5, day: 0, weekOfMonth: 2, template: 'mothers_day.html', greeting: '感恩母爱' },
  { key: 'fathers_day', name: '父亲节', type: 'solar', month: 6, day: 0, weekOfMonth: 3, template: 'fathers_day.html', greeting: '父爱如山' },
  { key: 'teachers_day', name: '教师节', type: 'solar', month: 9, day: 10, template: 'teachers_day.html', greeting: '师恩难忘' },
  { key: 'national_day', name: '国庆节', type: 'solar', month: 10, day: 1, template: 'national_day.html', greeting: '国泰民安' },
  { key: 'halloween', name: '万圣节', type: 'solar', month: 10, day: 31, template: 'halloween.html', greeting: '欢乐惊喜' },
  { key: 'thanksgiving', name: '感恩节', type: 'solar', month: 11, day: 0, weekOfMonth: 4, template: 'thanksgiving.html', greeting: '感恩有你' },
  { key: 'christmas', name: '圣诞节', type: 'solar', month: 12, day: 25, template: 'christmas.html', greeting: '平安喜乐' },
  // 农历节日
  { key: 'spring_festival', name: '春节', type: 'lunar', lunarMonth: 1, lunarDay: 1, template: 'spring_festival.html', greeting: '阖家团圆新春大吉' },
  { key: 'lantern', name: '元宵节', type: 'lunar', lunarMonth: 1, lunarDay: 15, template: 'lantern.html', greeting: '阖家团圆' },
  { key: 'longtaitou', name: '龙抬头', type: 'lunar', lunarMonth: 2, lunarDay: 2, template: 'longtaitou.html', greeting: '鸿运当头' },
  { key: 'dragon_boat', name: '端午节', type: 'lunar', lunarMonth: 5, lunarDay: 5, template: 'dragon_boat.html', greeting: '安康' },
  { key: 'qixi', name: '七夕节', type: 'lunar', lunarMonth: 7, lunarDay: 7, template: 'qixi.html', greeting: '爱情美满' },
  { key: 'mid_autumn', name: '中秋节', type: 'lunar', lunarMonth: 8, lunarDay: 15, template: 'mid_autumn.html', greeting: '阖家团圆月圆人圆' },
  { key: 'double_ninth', name: '重阳节', type: 'lunar', lunarMonth: 9, lunarDay: 9, template: 'double_ninth.html', greeting: '福寿安康' },
  { key: 'laba', name: '腊八节', type: 'lunar', lunarMonth: 12, lunarDay: 8, template: 'laba.html', greeting: '万事粥全' },
  { key: 'xiao_nian', name: '小年', type: 'lunar', lunarMonth: 12, lunarDay: 23, template: 'xiao_nian.html', greeting: '纳福迎祥' },
  // 24节气（termIndex 按天文年顺序：小寒=0, 大寒=1, 立春=2, ...）
  { key: 'lichun', name: '立春', type: 'solar_term', termIndex: 2, template: 'lichun.html', greeting: '万物复苏' },
  { key: 'yushui', name: '雨水', type: 'solar_term', termIndex: 3, template: 'yushui.html', greeting: '雨润万物' },
  { key: 'jingzhe', name: '惊蛰', type: 'solar_term', termIndex: 4, template: 'jingzhe.html', greeting: '春意盎然' },
  { key: 'chunfen', name: '春分', type: 'solar_term', termIndex: 5, template: 'chunfen.html', greeting: '春和景明' },
  { key: 'qingming', name: '清明', type: 'solar_term', termIndex: 6, template: 'qingming.html', greeting: '慎终追远' },
  { key: 'guyu', name: '谷雨', type: 'solar_term', termIndex: 7, template: 'guyu.html', greeting: '雨生百谷' },
  { key: 'lixia', name: '立夏', type: 'solar_term', termIndex: 8, template: 'lixia.html', greeting: '夏日清和' },
  { key: 'xiaoman', name: '小满', type: 'solar_term', termIndex: 9, template: 'xiaoman.html', greeting: '盈而未满' },
  { key: 'mangzhong', name: '芒种', type: 'solar_term', termIndex: 10, template: 'mangzhong.html', greeting: '忙有所得' },
  { key: 'xiazhi', name: '夏至', type: 'solar_term', termIndex: 11, template: 'xiazhi.html', greeting: '清凉一夏' },
  { key: 'xiaoshu', name: '小暑', type: 'solar_term', termIndex: 12, template: 'xiaoshu.html', greeting: '清凉消夏' },
  { key: 'dashu', name: '大暑', type: 'solar_term', termIndex: 13, template: 'dashu.html', greeting: '清凉度夏' },
  { key: 'liqiu', name: '立秋', type: 'solar_term', termIndex: 14, template: 'liqiu.html', greeting: '秋高气爽' },
  { key: 'chushu', name: '处暑', type: 'solar_term', termIndex: 15, template: 'chushu.html', greeting: '暑去凉来' },
  { key: 'bailu', name: '白露', type: 'solar_term', termIndex: 16, template: 'bailu.html', greeting: '秋意渐浓' },
  { key: 'qiufen', name: '秋分', type: 'solar_term', termIndex: 17, template: 'qiufen.html', greeting: '昼夜均分' },
  { key: 'hanlu', name: '寒露', type: 'solar_term', termIndex: 18, template: 'hanlu.html', greeting: '添衣保暖' },
  { key: 'shuangjiang', name: '霜降', type: 'solar_term', termIndex: 19, template: 'shuangjiang.html', greeting: '注意保暖' },
  { key: 'lidong', name: '立冬', type: 'solar_term', termIndex: 20, template: 'lidong.html', greeting: '温暖过冬' },
  { key: 'xiaoxue', name: '小雪', type: 'solar_term', termIndex: 21, template: 'xiaoxue.html', greeting: '瑞雪兆丰' },
  { key: 'daxue', name: '大雪', type: 'solar_term', termIndex: 22, template: 'daxue.html', greeting: '瑞雪丰年' },
  { key: 'dongzhi', name: '冬至', type: 'solar_term', termIndex: 23, template: 'winter_solstice.html', greeting: '阖家温暖' },
  { key: 'xiaohan', name: '小寒', type: 'solar_term', termIndex: 0, template: 'xiaohan.html', greeting: '注意保暖' },
  { key: 'dahan', name: '大寒', type: 'solar_term', termIndex: 1, template: 'dahan.html', greeting: '辞旧迎新' }
];

// 计算某个节日在指定年份的公历日期
function getHolidayDate(holiday, year) {
  if (holiday.type === 'solar') {
    // 母亲节（5月第2个周日）、父亲节（6月第3个周日）、感恩节（11月第4个周四）
    if (holiday.weekOfMonth) {
      return getNthWeekdayOfMonth(year, holiday.month, holiday.day, holiday.weekOfMonth);
    }
    return new Date(year, holiday.month - 1, holiday.day);
  }

  if (holiday.type === 'lunar') {
    try {
      var lunar = Lunar.fromYmd(year, holiday.lunarMonth, holiday.lunarDay);
      var solar = lunar.getSolar();
      return new Date(solar.getYear(), solar.getMonth() - 1, solar.getDay());
    } catch (e) {
      console.error('农历转换失败:', holiday.name, year, e.message);
      return null;
    }
  }

  if (holiday.type === 'solar_term') {
    try {
      // 使用 lunar-javascript 获取指定年份的节气日期
      var solarTerms = getSolarTermDates(year);
      if (solarTerms[holiday.termIndex]) {
        return solarTerms[holiday.termIndex];
      }
      return null;
    } catch (e) {
      console.error('节气计算失败:', holiday.name, year, e.message);
      return null;
    }
  }

  return null;
}

// 获取指定年份第N个星期X的日期
function getNthWeekdayOfMonth(year, month, dayOfWeek, n) {
  // dayOfWeek: 0=周日, 1=周一, ..., 6=周六
  var date = new Date(year, month - 1, 1);
  var firstDay = date.getDay();
  var diff = dayOfWeek - firstDay;
  if (diff < 0) diff += 7;
  var targetDay = 1 + diff + (n - 1) * 7;
  return new Date(year, month - 1, targetDay);
}

// 节气日期按年份缓存：同一年的 24 节气日期是固定值，但单次计算需 12 个月 × 28 天 ≈ 336 次农历运算（~70ms），
// /list 接口对 24 个节气节日各算一遍，此前每次请求重复计算 ~8000 次（~650ms）。
var solarTermDatesCache = new Map();

// 获取指定年份所有节气的公历日期（带缓存，返回副本防止调用方修改缓存）
function getSolarTermDates(year) {
  if (!solarTermDatesCache.has(year)) {
    solarTermDatesCache.set(year, computeSolarTermDates(year));
  }
  return solarTermDatesCache.get(year).slice();
}

function computeSolarTermDates(year) {
  var dates = [];
  // 24节气名称（按顺序）
  var termNames = [
    '小寒', '大寒', '立春', '雨水', '惊蛰', '春分',
    '清明', '谷雨', '立夏', '小满', '芒种', '夏至',
    '小暑', '大暑', '立秋', '处暑', '白露', '秋分',
    '寒露', '霜降', '立冬', '小雪', '大雪', '冬至'
  ];

  // lunar-javascript 中节气索引从当月1号开始计算
  // 每月有两个节气，遍历12个月
  for (var m = 1; m <= 12; m++) {
    try {
      var solar = Solar.fromYmd(year, m, 1);
      var lunar = solar.getLunar();
      var jieQi = lunar.getJieQi();
      if (jieQi) {
        var idx = termNames.indexOf(jieQi);
        if (idx !== -1 && !dates[idx]) {
          dates[idx] = new Date(year, m - 1, 1);
        }
      }
      // 检查当月后续日期找到节气
      for (var d = 2; d <= 28; d++) {
        try {
          var s = Solar.fromYmd(year, m, d);
          var l = s.getLunar();
          var jq = l.getJieQi();
          if (jq) {
            var i = termNames.indexOf(jq);
            if (i !== -1 && !dates[i]) {
              dates[i] = new Date(year, m - 1, d);
            }
          }
        } catch (e) {
          // 忽略无效日期
        }
      }
    } catch (e) {
      // 忽略
    }
  }
  return dates;
}

// 构建通用内置节日祝福模板（当本地未放置自定义 HTML 模板文件时兜底使用）
function buildBuiltinHolidayTemplate(def) {
  var title = def ? def.name : '节日祝福';
  var greeting = (def && def.greeting) ? def.greeting : '顺遂安康';
  return [
    '<!DOCTYPE html>',
    '<html lang="zh-CN">',
    '<head>',
    '  <meta charset="UTF-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1.0">',
    '  <title>' + title + '祝福</title>',
    '</head>',
    '<body style="margin:0;padding:24px 12px;background:#f4f6fb;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,\'PingFang SC\',\'Microsoft YaHei\',sans-serif;color:#1f2937;">',
    '  <div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:14px;overflow:hidden;box-shadow:0 8px 30px rgba(15,23,42,0.08);">',
    '    <div style="background:linear-gradient(135deg,#4f46e5,#6366f1);padding:32px 24px;text-align:center;color:#ffffff;">',
    '      <div style="font-size:13px;opacity:0.85;letter-spacing:2px;">POSTPILOT GREETING</div>',
    '      <h1 style="margin:10px 0 0;font-size:26px;font-weight:700;">' + title + '快乐</h1>',
    '    </div>',
    '    <div style="padding:32px 28px;line-height:1.8;font-size:15px;">',
    '      <p style="margin:0 0 16px;">亲爱的 {{recipient_name}}：</p>',
    '      <p style="margin:0 0 16px;">值此<strong>' + title + '</strong>来临之际，谨致以最诚挚的问候，祝您与家人<strong>' + greeting + '</strong>，万事胜意！</p>',
    '      <p style="margin:24px 0 0;color:#6b7280;font-size:13px;">此致<br>敬祝安好</p>',
    '    </div>',
    '  </div>',
    '</body>',
    '</html>'
  ].join('\n');
}

// 获取祝福邮件模板内容（优先读取磁盘私有模板；缺失时使用内置通用模板兜底）
function getTemplateContent(templateFile) {
  var safeFile = path.basename(String(templateFile || ''));
  if (!safeFile || !safeFile.endsWith('.html')) return null;

  var templatePath = path.join(HOLIDAY_TEMPLATES_DIR, safeFile);
  try {
    if (fs.existsSync(templatePath)) {
      return fs.readFileSync(templatePath, 'utf-8');
    }
  } catch (e) {
    console.error('读取模板文件失败:', safeFile, e.message);
  }

  var def = HOLIDAY_DEFINITIONS.find(function (d) { return d.template === safeFile; });
  if (def || safeFile === 'email_template.html') {
    return buildBuiltinHolidayTemplate(def);
  }
  return null;
}

// ====== API 接口 ======

// 获取所有节日列表（含用户配置）
router.get('/list', async (req, res) => {
  try {
    var userId = req.user.id;

    // 获取用户已有的配置
    var [userConfigs] = await pool.query(
      'SELECT * FROM holiday_greetings WHERE user_id = ?',
      [userId]
    );

    var configMap = {};
    userConfigs.forEach(function (c) {
      configMap[c.holiday_key] = c;
    });

    // 获取用户的默认SMTP
    var [defaultSmtp] = await pool.query(
      'SELECT id FROM smtp_configs WHERE user_id = ? AND is_default = 1 LIMIT 1',
      [userId]
    );
    var defaultSmtpId = defaultSmtp.length > 0 ? defaultSmtp[0].id : null;

    // 合并预定义节日和用户配置
    var holidays = HOLIDAY_DEFINITIONS.map(function (def) {
      var config = configMap[def.key];
      var currentYear = new Date().getFullYear();
      var date = getHolidayDate(def, currentYear);

      return {
        key: def.key,
        name: def.name,
        type: def.type,
        date: date ? formatDateLocal(date) : null,
        enabled: config ? config.enabled === 1 : true,
        smtpConfigId: config ? config.smtp_config_id : defaultSmtpId,
        sendTime: config ? (config.send_time instanceof Date ? config.send_time.toTimeString().slice(0, 5) : (typeof config.send_time === 'string' ? config.send_time.slice(0, 5) : '08:00')) : '08:00',
        templateFile: def.template,
        lastSentYear: config ? config.last_sent_year : null,
        id: config ? config.id : null
      };
    });

    res.json({ holidays: holidays });
  } catch (err) {
    console.error('获取节日列表失败:', err);
    res.status(500).json({ error: '获取节日列表失败' });
  }
});

// 更新节日配置（启用/禁用、SMTP、发送时间）
router.put('/update/:key', async (req, res) => {
  try {
    var userId = req.user.id;
    var holidayKey = req.params.key;
    var { enabled, smtpConfigId, sendTime } = req.body;

    // 查找预定义节日
    var def = HOLIDAY_DEFINITIONS.find(function (d) { return d.key === holidayKey; });
    if (!def) {
      return res.status(404).json({ error: '节日不存在' });
    }

    // 验证SMTP配置
    if (smtpConfigId) {
      var [smtpCheck] = await pool.query(
        'SELECT id FROM smtp_configs WHERE id = ? AND user_id = ?',
        [smtpConfigId, userId]
      );
      if (smtpCheck.length === 0) {
        return res.status(400).json({ error: 'SMTP配置不存在' });
      }
    }

    // 使用 INSERT ... ON DUPLICATE KEY UPDATE
    await pool.query(
      `INSERT INTO holiday_greetings (user_id, holiday_key, holiday_name, holiday_type, solar_month, solar_day, lunar_month, lunar_day, solar_term_index, enabled, smtp_config_id, send_time, template_file)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE enabled = VALUES(enabled), smtp_config_id = VALUES(smtp_config_id), send_time = VALUES(send_time)`,
      [
        userId,
        holidayKey,
        def.name,
        def.type,
        def.month || null,
        def.day || null,
        def.lunarMonth || null,
        def.lunarDay || null,
        def.termIndex !== undefined ? def.termIndex : null,
        enabled !== undefined ? enabled : 1,
        smtpConfigId || null,
        sendTime || '08:00',
        def.template
      ]
    );

    res.json({ message: '配置更新成功' });
  } catch (err) {
    console.error('更新节日配置失败:', err);
    res.status(500).json({ error: '更新节日配置失败' });
  }
});

// 获取节日的排除列表
router.get('/exclusions/:key', async (req, res) => {
  try {
    var userId = req.user.id;
    var holidayKey = req.params.key;

    var [holidayRows] = await pool.query(
      'SELECT id FROM holiday_greetings WHERE user_id = ? AND holiday_key = ?',
      [userId, holidayKey]
    );

    if (holidayRows.length === 0) {
      return res.json({ contacts: [], groups: [] });
    }

    var holidayId = holidayRows[0].id;

    var [contactExclusions] = await pool.query(
      'SELECT he.contact_id, c.name, c.email FROM holiday_exclusions he JOIN contacts c ON he.contact_id = c.id AND he.user_id = c.user_id WHERE he.holiday_id = ? AND he.user_id = ? AND he.contact_id IS NOT NULL',
      [holidayId, userId]
    );

    var [groupExclusions] = await pool.query(
      'SELECT he.group_id, g.name FROM holiday_exclusions he JOIN contact_groups g ON he.group_id = g.id AND he.user_id = g.user_id WHERE he.holiday_id = ? AND he.user_id = ? AND he.group_id IS NOT NULL',
      [holidayId, userId]
    );

    res.json({ contacts: contactExclusions, groups: groupExclusions });
  } catch (err) {
    console.error('获取排除列表失败:', err);
    res.status(500).json({ error: '获取排除列表失败' });
  }
});

// 更新节日的排除列表
router.put('/exclusions/:key', async (req, res) => {
  try {
    var userId = req.user.id;
    var holidayKey = req.params.key;
    var { contactIds, groupIds } = req.body;

    // 确保节日配置存在
    var def = HOLIDAY_DEFINITIONS.find(function (d) { return d.key === holidayKey; });
    if (!def) {
      return res.status(404).json({ error: '节日不存在' });
    }

    for (const [table, ids] of [['contacts', contactIds], ['contact_groups', groupIds]]) {
      if (ids == null) continue;
      if (!Array.isArray(ids) || ids.some(id => !Number.isSafeInteger(id) || id < 1)) {
        return res.status(400).json({ error: '联系人或分组编号无效' });
      }
      if (!ids.length) continue;
      const [[row]] = await pool.query('SELECT COUNT(*) AS total FROM ' + table + ' WHERE user_id = ? AND id IN (?)', [userId, ids]);
      if (Number(row.total) !== ids.length) return res.status(400).json({ error: '联系人或分组不可用' });
    }

    // 先创建或获取节日记录
    await pool.query(
      `INSERT INTO holiday_greetings (user_id, holiday_key, holiday_name, holiday_type, solar_month, solar_day, lunar_month, lunar_day, solar_term_index, enabled, template_file)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
       ON DUPLICATE KEY UPDATE holiday_key = holiday_key`,
      [userId, holidayKey, def.name, def.type, def.month || null, def.day || null, def.lunarMonth || null, def.lunarDay || null, def.termIndex !== undefined ? def.termIndex : null, def.template]
    );

    var [holidayRows] = await pool.query(
      'SELECT id FROM holiday_greetings WHERE user_id = ? AND holiday_key = ?',
      [userId, holidayKey]
    );
    var holidayId = holidayRows[0].id;

    // 删除旧的排除记录
    await pool.query('DELETE FROM holiday_exclusions WHERE holiday_id = ? AND user_id = ?', [holidayId, userId]);

    // 插入新的联系人排除
    if (contactIds && contactIds.length > 0) {
      var contactValues = contactIds.map(function (cid) {
        return [userId, holidayId, cid, null];
      });
      await pool.query(
        'INSERT INTO holiday_exclusions (user_id, holiday_id, contact_id, group_id) VALUES ' +
        contactValues.map(function () { return '(?, ?, ?, ?)'; }).join(', '),
        contactValues.flat()
      );
    }

    // 插入新的分组排除
    if (groupIds && groupIds.length > 0) {
      var groupValues = groupIds.map(function (gid) {
        return [userId, holidayId, null, gid];
      });
      await pool.query(
        'INSERT INTO holiday_exclusions (user_id, holiday_id, contact_id, group_id) VALUES ' +
        groupValues.map(function () { return '(?, ?, ?, ?)'; }).join(', '),
        groupValues.flat()
      );
    }

    res.json({ message: '排除列表更新成功' });
  } catch (err) {
    console.error('更新排除列表失败:', err);
    res.status(500).json({ error: '更新排除列表失败' });
  }
});

// 手动触发发送节日祝福（测试用）
router.post('/send/:key', async (req, res) => {
  try {
    var userId = req.user.id;
    var holidayKey = req.params.key;

    var def = HOLIDAY_DEFINITIONS.find(function (d) { return d.key === holidayKey; });
    if (!def) {
      return res.status(404).json({ error: '节日不存在' });
    }

    var result = await sendHolidayGreeting(userId, holidayKey, def);
    res.json(result);
  } catch (err) {
    console.error('手动发送节日祝福失败:', err);
    res.status(500).json({ error: '发送失败: ' + err.message });
  }
});

// 获取节日模板内容（供前端预览）
router.get('/template/:file', async (req, res) => {
  var templateFile = req.params.file;
  // 只允许 .html 文件，防止路径遍历
  if (!templateFile.endsWith('.html') || templateFile.includes('..')) {
    return res.status(400).json({ error: '无效的模板文件名' });
  }
  var content = getTemplateContent(templateFile);
  if (!content) {
    return res.status(404).json({ error: '模板文件不存在' });
  }
  res.type('html').send(content);
});

// 获取节日祝福发送记录
router.get('/logs', async (req, res) => {
  try {
    var userId = req.user.id;
    var page = parseInt(req.query.page) || 1;
    var pageSize = parseInt(req.query.pageSize) || 20;
    var offset = (page - 1) * pageSize;

    var [logs] = await pool.query(
      "SELECT * FROM email_logs WHERE user_id = ? AND subject LIKE '【节日祝福】%' ORDER BY COALESCE(scheduled_at, sent_at) DESC LIMIT ? OFFSET ?",
      [userId, pageSize, offset]
    );

    var [countResult] = await pool.query(
      "SELECT COUNT(*) as total FROM email_logs WHERE user_id = ? AND subject LIKE '【节日祝福】%'",
      [userId]
    );

    // 按 batch_id 分组
    var groupedLogs = [];
    var batchMap = {};

    logs.forEach(function (log) {
      var groupKey = log.batch_id || ('single_' + log.id);
      if (batchMap[groupKey]) {
        batchMap[groupKey].recipients.push(log);
      } else {
        var group = {
          batchId: log.batch_id || null,
          subject: log.subject,
          fromEmail: log.from_email,
          status: log.status,
          errorMessage: log.error_message,
          scheduledAt: log.scheduled_at,
          sentAt: log.sent_at,
          trackable: log.trackable,
          recipients: [log]
        };
        batchMap[groupKey] = group;
        groupedLogs.push(group);
      }
    });

    groupedLogs.forEach(function (group) {
      group.totalRecipients = group.recipients.length;
      var readCount = 0;
      var trackableCount = 0;
      group.recipients.forEach(function (r) {
        if (r.trackable === 1) trackableCount++;
        if (r.is_read === 1) readCount++;
      });
      group.readCount = readCount;
      group.trackableCount = trackableCount;
      group.toEmails = group.recipients.map(function (r) { return r.to_email; }).join(', ');
    });

    res.json({
      logs: groupedLogs,
      pagination: {
        page: page,
        pageSize: pageSize,
        total: countResult[0].total
      }
    });
  } catch (err) {
    console.error('获取节日祝福记录失败:', err);
    res.status(500).json({ error: '获取节日祝福记录失败' });
  }
});

// ====== 核心发送逻辑 ======

async function sendHolidayGreeting(userId, holidayKey, def) {
  if (!await isUserAllowed(userId)) return { sent: false, message: '账号未获准访问' };
  // 获取节日配置
  var [configRows] = await pool.query(
    'SELECT * FROM holiday_greetings WHERE user_id = ? AND holiday_key = ?',
    [userId, holidayKey]
  );

  var config = configRows.length > 0 ? configRows[0] : null;
  var enabled = config ? config.enabled === 1 : true;

  if (!enabled) {
    return { message: '该节日祝福已禁用', sent: false };
  }

  // 检查今年是否已发送
  var currentYear = new Date().getFullYear();
  if (config && config.last_sent_year === currentYear) {
    return { message: '今年已发送过该节日祝福', sent: false };
  }

  // 获取SMTP配置
  var smtpConfigId = null;
  if (config && config.smtp_config_id) {
    smtpConfigId = config.smtp_config_id;
  } else {
    var [defaultSmtp] = await pool.query(
      'SELECT id FROM smtp_configs WHERE user_id = ? AND is_default = 1 LIMIT 1',
      [userId]
    );
    if (defaultSmtp.length === 0) {
      return { message: '未配置SMTP，无法发送', sent: false };
    }
    smtpConfigId = defaultSmtp[0].id;
  }

  var [smtpConfigs] = await pool.query(
    'SELECT * FROM smtp_configs WHERE id = ? AND user_id = ?',
    [smtpConfigId, userId]
  );
  if (smtpConfigs.length === 0) {
    return { message: 'SMTP配置不存在', sent: false };
  }

  var smtpConfig = smtpConfigs[0];

  // 获取排除的联系人ID和分组ID
  var excludedContactIds = [];
  var excludedGroupIds = [];
  if (config) {
    var [exContactRows] = await pool.query(
      'SELECT contact_id FROM holiday_exclusions WHERE holiday_id = ? AND user_id = ? AND contact_id IS NOT NULL',
      [config.id, userId]
    );
    excludedContactIds = exContactRows.map(function (r) { return r.contact_id; });

    var [exGroupRows] = await pool.query(
      'SELECT group_id FROM holiday_exclusions WHERE holiday_id = ? AND user_id = ? AND group_id IS NOT NULL',
      [config.id, userId]
    );
    excludedGroupIds = exGroupRows.map(function (r) { return r.group_id; });
  }

  // 获取排除分组中的联系人ID
  var excludedGroupContactIds = [];
  if (excludedGroupIds.length > 0) {
    var placeholders = excludedGroupIds.map(function () { return '?'; }).join(',');
    var [groupContacts] = await pool.query(
      'SELECT id FROM contacts WHERE group_id IN (' + placeholders + ') AND user_id = ?',
      excludedGroupIds.concat([userId])
    );
    excludedGroupContactIds = groupContacts.map(function (r) { return r.id; });
  }

  // 合并排除的联系人ID
  var allExcludedIds = excludedContactIds.concat(excludedGroupContactIds);
  var uniqueExcludedIds = allExcludedIds.filter(function (v, i, a) { return a.indexOf(v) === i; });

  // 获取所有联系人（排除指定联系人）
  var contacts = [];
  if (uniqueExcludedIds.length > 0) {
    var exPlaceholders = uniqueExcludedIds.map(function () { return '?'; }).join(',');
    var [allContacts] = await pool.query(
      'SELECT id, name, email FROM contacts WHERE user_id = ? AND id NOT IN (' + exPlaceholders + ')',
      [userId].concat(uniqueExcludedIds)
    );
    contacts = allContacts;
  } else {
    var [allContacts] = await pool.query(
      'SELECT id, name, email FROM contacts WHERE user_id = ?',
      [userId]
    );
    contacts = allContacts;
  }

  if (contacts.length === 0) {
    return { message: '没有可发送的联系人', sent: false };
  }

  // 获取模板内容
  var templateFile = def.template;
  var htmlContent = getTemplateContent(templateFile);
  if (!htmlContent) {
    return { message: '模板文件不存在: ' + templateFile, sent: false };
  }

  // 构建邮件主题
  var greeting = def.greeting || '快乐';
  var subject = '【节日祝福】' + def.name + greeting;

  // 创建SMTP传输（工厂内含 SSRF 校验与超时；host 指向内网时直接返回失败）
  var transporter;
  try {
    transporter = await createSmtpTransport(smtpConfig);
  } catch (transportErr) {
    console.error('节日祝福 SMTP 连接不可用:', transportErr.message);
    return { message: 'SMTP连接不可用: ' + transportErr.message, sent: false };
  }

  var fromEmail = buildFromAddress(smtpConfig);
  var batchId = crypto.randomUUID();
  var logIds = [];
  var successCount = 0;
  var failCount = 0;

  for (var i = 0; i < contacts.length; i++) {
    var contact = contacts[i];
    var trackingId = crypto.randomUUID();

    // 替换 {{recipient_name}}
    var personalizedHtml = htmlContent.replace(/\{\{recipient_name\}\}/g, contact.name || contact.email.split('@')[0]);

    // 嵌入追踪像素（幂等：会先清除正文里已存在的旧像素，避免重复计数）
    personalizedHtml = embedTrackingPixel(personalizedHtml, trackingId);

    var mailOptions = {
      from: fromEmail,
      to: contact.email,
      subject: subject,
      html: personalizedHtml
    };

    try {
      await transporter.sendMail(mailOptions);
      successCount++;

      await pool.query(
        'INSERT INTO email_logs (user_id, smtp_config_id, from_email, to_email, subject, body_html, status, tracking_id, trackable, batch_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [userId, smtpConfigId, smtpConfig.username, contact.email, subject, personalizedHtml, 'success', trackingId, 1, batchId]
      );
    } catch (sendErr) {
      failCount++;
      console.error('发送节日祝福失败:', contact.email, sendErr.message);

      await pool.query(
        'INSERT INTO email_logs (user_id, smtp_config_id, from_email, to_email, subject, body_html, status, error_message, tracking_id, trackable, batch_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [userId, smtpConfigId, smtpConfig.username, contact.email, subject, personalizedHtml, 'failed', sendErr.message, null, 0, batchId]
      );
    }
  }

  transporter.close();

  // 更新 last_sent_year
  if (config) {
    await pool.query(
      'UPDATE holiday_greetings SET last_sent_year = ? WHERE id = ?',
      [currentYear, config.id]
    );
  } else {
    // 如果没有配置记录，创建一条
    await pool.query(
      `INSERT INTO holiday_greetings (user_id, holiday_key, holiday_name, holiday_type, solar_month, solar_day, lunar_month, lunar_day, solar_term_index, enabled, smtp_config_id, template_file, last_sent_year)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
       ON DUPLICATE KEY UPDATE last_sent_year = VALUES(last_sent_year)`,
      [userId, holidayKey, def.name, def.type, def.month || null, def.day || null, def.lunarMonth || null, def.lunarDay || null, def.termIndex !== undefined ? def.termIndex : null, smtpConfigId, def.template, currentYear]
    );
  }

  return {
    message: '节日祝福发送完成',
    sent: true,
    successCount: successCount,
    failCount: failCount,
    totalContacts: contacts.length
  };
}

// 导出供 scheduler / app 静态兜底 / 测试使用
module.exports = {
  router: router,
  HOLIDAY_DEFINITIONS: HOLIDAY_DEFINITIONS,
  getHolidayDate: getHolidayDate,
  getTemplateContent: getTemplateContent,
  buildBuiltinHolidayTemplate: buildBuiltinHolidayTemplate,
  sendHolidayGreeting: sendHolidayGreeting
};
