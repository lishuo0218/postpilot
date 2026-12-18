/**
 * 演示数据脚本（仅插入虚构数据，不触碰真实邮件）
 *
 * 用法：
 *   node server/scripts/seed-demo.js                 # 预演，只打印将插入的数据
 *   node server/scripts/seed-demo.js --apply         # 写入演示数据
 *   node server/scripts/seed-demo.js --clean --apply # 删除全部演示数据
 *
 * 可选参数：
 *   --user-id 1         指定用户（默认 1，单用户模式下通常就是 1）
 *   --smtp-id 4         指定关联的 SMTP 配置（默认取该用户第一个配置）
 *
 * 所有演示邮件的 message_id 以 demo-seed- 开头，便于识别与清理；
 * 发件人均为 example.com / example.edu.cn 等虚构地址，不含真实个人信息。
 */

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const { pool } = require('../apps/server/src/config/database');

function getArg(name, fallback) {
  const prefix = '--' + name + '=';
  const eqArg = process.argv.find((a) => a.startsWith(prefix));
  if (eqArg) return eqArg.slice(prefix.length);
  const idx = process.argv.indexOf('--' + name);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  return fallback;
}

const APPLY = process.argv.includes('--apply');
const CLEAN = process.argv.includes('--clean');
const USER_ID = parseInt(getArg('user-id', '1'), 10);

const now = Date.now();

const DEMO_EMAILS = [
  {
    key: 'demo-1',
    from_name: '王小明',
    from_email: 'xiaoming.wang@example.com',
    subject: '关于周三项目组会的安排',
    body: '你好！\n\n本周三下午 4 点在图书馆研讨室 302 开项目组会，主要讨论期中展示的分工和进度。\n\n请提前准备一下你负责部分的进展，会后我把纪要发到群里。\n\n王小明',
    is_read: 0,
    hoursAgo: 2
  },
  {
    key: 'demo-2',
    from_name: '校教务办公室',
    from_email: 'jwc@example.edu.cn',
    subject: '期中教学检查材料提交提醒',
    body: '各位同学：\n\n期中教学检查材料请于本周五 17:00 前提交至班级学委处，逾期不再受理。\n\n材料包括：课程作业清单、实践项目说明（各一份）。\n\n校教务办公室',
    is_read: 0,
    hoursAgo: 5
  },
  {
    key: 'demo-3',
    from_name: '李思琪',
    from_email: 'siqi.li@example.com',
    subject: '志愿服务时长统计确认',
    body: '嗨，\n\n上周六社区志愿活动的签到表我整理好了，你那边是 4 小时，麻烦确认一下有没有遗漏。\n\n确认后我就提交给协会汇总啦，谢谢！\n\n思琪',
    is_read: 0,
    hoursAgo: 26
  },
  {
    key: 'demo-4',
    from_name: '图书馆服务台',
    from_email: 'library@example.edu.cn',
    subject: '借阅图书到期提醒',
    body: '同学你好：\n\n你借阅的《人工智能导论》将于 3 天后到期，请及时归还或办理续借。\n\n图书馆服务台',
    is_read: 1,
    hoursAgo: 30
  },
  {
    key: 'demo-5',
    from_name: '绿色校园行动组',
    from_email: 'green@example.org',
    subject: '宿舍节能打卡活动报名',
    body: '你好！\n\n本月宿舍节能打卡活动开始报名，连续打卡 10 天可获得志愿时长与纪念品。\n\n报名截止到本周日，感兴趣的话回复“报名”即可。\n\n绿色校园行动组',
    is_read: 0,
    hoursAgo: 50
  },
  {
    key: 'demo-6',
    from_name: '张老师',
    from_email: 'zhang.teacher@example.edu.cn',
    subject: '暑期实习面试时间确认',
    body: '同学你好：\n\n你投递的暑期实习岗位已通过初筛，面试暂定下周二上午 10:00，形式为线上。\n\n收到请回复是否方便，如需调整请提前说明。\n\n张老师',
    is_read: 1,
    hoursAgo: 72
  }
];

const DEMO_CONTACTS = [
  { name: '王小明', email: 'xiaoming.wang@example.com', company: '示例大学', notes: 'DEMO_SEED 项目组同学' },
  { name: '李思琪', email: 'siqi.li@example.com', company: '示例大学', notes: 'DEMO_SEED 志愿服务搭档' },
  { name: '张老师', email: 'zhang.teacher@example.com', company: '示例大学', notes: 'DEMO_SEED 实习指导老师' }
];

function fmtDate(hoursAgo) {
  return new Date(now - hoursAgo * 3600 * 1000);
}

async function main() {
  const [userRows] = await pool.query('SELECT id FROM smtp_configs WHERE user_id = ? LIMIT 1', [USER_ID]);
  const smtpId = parseInt(getArg('smtp-id', userRows.length ? String(userRows[0].id) : '0'), 10);

  if (!CLEAN && !smtpId) {
    console.error('未找到该用户的 SMTP 配置，无法关联演示邮件。请先在系统中添加一个邮箱配置。');
    process.exit(1);
  }

  console.log('目标用户:', USER_ID, '| SMTP 配置:', smtpId || '-', '| 模式:', CLEAN ? '清理' : APPLY ? '写入' : '预演');

  if (CLEAN) {
    if (!APPLY) {
      console.log('将删除 message_id 以 demo-seed- 开头的邮件，以及备注含 DEMO_SEED 的联系人。加 --apply 执行。');
      return;
    }
    const [mailResult] = await pool.query(
      "DELETE FROM inbox_emails WHERE user_id = ? AND message_id LIKE 'demo-seed-%'",
      [USER_ID]
    );
    const [contactResult] = await pool.query(
      "DELETE FROM contacts WHERE user_id = ? AND notes LIKE 'DEMO_SEED%'",
      [USER_ID]
    );
    console.log('已删除演示邮件:', mailResult.affectedRows, '封；演示联系人:', contactResult.affectedRows, '个');
    return;
  }

  if (!APPLY) {
    console.log('\n将写入以下演示邮件：');
    DEMO_EMAILS.forEach((m, i) => {
      console.log('  ' + (i + 1) + '. [' + (m.is_read ? '已读' : '未读') + '] ' + m.subject + ' — ' + m.from_name + ' <' + m.from_email + '>');
    });
    console.log('\n将写入联系人：', DEMO_CONTACTS.map((c) => c.name).join('、'));
    console.log('\n加 --apply 执行写入；用 --clean --apply 可全部删除。');
    return;
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    // 先清理旧演示数据，保证可重复执行
    await conn.query("DELETE FROM inbox_emails WHERE user_id = ? AND message_id LIKE 'demo-seed-%'", [USER_ID]);
    await conn.query("DELETE FROM contacts WHERE user_id = ? AND notes LIKE 'DEMO_SEED%'", [USER_ID]);

    for (const mail of DEMO_EMAILS) {
      await conn.query(
        `INSERT INTO inbox_emails
          (user_id, smtp_config_id, message_id, uid, from_email, from_name, to_email, subject, body_text, body_html, is_read, received_at)
         VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          USER_ID,
          smtpId,
          'demo-seed-' + mail.key,
          mail.from_email,
          mail.from_name,
          'demo@example.com',
          mail.subject,
          mail.body,
          '<p>' + mail.body.replace(/\n/g, '<br>') + '</p>',
          mail.is_read,
          fmtDate(mail.hoursAgo)
        ]
      );
    }

    for (const contact of DEMO_CONTACTS) {
      await conn.query(
        'INSERT INTO contacts (user_id, name, email, company, notes) VALUES (?, ?, ?, ?, ?)',
        [USER_ID, contact.name, contact.email, contact.company, contact.notes]
      );
    }

    await conn.commit();
    console.log('已写入演示邮件', DEMO_EMAILS.length, '封，演示联系人', DEMO_CONTACTS.length, '个。');
    console.log('清理命令：node server/scripts/seed-demo.js --clean --apply');
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

main()
  .catch((err) => {
    console.error('演示数据脚本失败:', err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
