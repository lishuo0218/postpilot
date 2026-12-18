export const account = 'shuo@example.com'

export const inbox = [
  {
    id: 1, from: '林清远', email: 'qingyuan@example.com', time: '10:42', color: 'blue',
    subject: '关于新版首页设计方案的反馈', unread: true, star: true, file: '首页评审意见.pdf',
    summary: '林清远希望今天 15:00 前确认首页第二版方案，并补充移动端布局。',
    body: 'Shuo，你好！\n\n昨天评审的两版首页设计，团队更倾向于第二版。整体的信息层次更清晰，也给核心内容留出了更多空间。\n\n还有两个细节想请你帮忙确认：\n\n1. 保留第二版的导航，收起不常用的入口。\n2. 补一张移动端布局，方便前端同学评估。\n\n具体意见整理在附件里了。方便的话，请在今天 15:00 前回复，下午我们就可以敲定方案。\n\n谢谢！\n林清远',
    reply: '清远，你好！\n\n感谢整理评审意见。我同意采用第二版导航，会把不常用的入口收起来，并在今天 15:00 前补齐移动端布局，发给大家确认。\n\nShuo',
  },
  {
    id: 2, from: 'Figma', email: 'updates@example.com', time: '10:18', color: 'figma', unread: true,
    subject: '陈思雨在「移动端设计规范」中提到了你',
    summary: '陈思雨邀请你核对移动端组件的间距。',
    body: '陈思雨在「移动端设计规范」中提到了你。\n\n“@Shuo 这里的按钮间距已经更新为 12px，麻烦确认一下和开发侧的约定是否一致。”\n\n文件位置：设计系统 / 移动端 / 按钮',
  },
  {
    id: 3, from: '周予安', email: 'yuan@example.com', time: '09:35', color: 'orange', unread: true,
    subject: '周五产品例会 · 议程与会前准备', file: '产品例会议程.pdf',
    summary: '周予安请你今天下班前提交周五例会的产品进展。',
    body: '早上好，Shuo！\n\n周五 10:00 的产品例会将在三楼会议室举行，我们会讨论本次发布计划和下月的重点需求。\n\n麻烦今天下班前把你负责的产品进展发给我，我会统一汇总。详细议程见附件。\n\n周予安',
    reply: '予安，你好！\n\n周五的例会已记下，我会在今天下班前整理好产品进展发给你。\n\nShuo',
  },
  {
    id: 4, from: '许知夏', email: 'summer@example.com', time: '09:12', color: 'mint',
    subject: '分享给你一份十二月的阅读清单', star: true,
    summary: '许知夏分享了两本关于设计的书。',
    body: 'Shuo，最近读了两本很有意思的书，推荐给你。\n\n《设计中的设计》\n《写给大家看的设计书》\n\n周末有空的话，一起去书店逛逛吧。\n\n知夏',
  },
  {
    id: 5, from: 'Notion', email: 'team@example.com', color: 'notion', time: '08:47', unread: true,
    subject: '工作空间每周动态摘要',
    summary: '本周团队新增了 3 篇文档，更新了发布计划。',
    body: '本周你的工作空间有 5 位活跃成员。\n\n新增文档 3 篇，更新页面 12 个。产品发布计划已更新，请前往工作空间查看最新版本。',
  },
  {
    id: 6, from: '陈思雨', email: 'siyu@example.com', color: 'purple', time: '昨天',
    subject: '组件库更新记录与交付说明', file: '组件列表.xlsx',
    summary: '新版组件库已完成交付，包含筛选和搜索组件。',
    body: 'Hi Shuo，\n\n新版组件库已整理好，包含搜索、筛选和多选操作。更新记录见附件。\n\n思雨',
  },
  {
    id: 7, from: '苏文', email: 'wen@example.com', color: 'blue', time: '周一', unread: true,
    subject: '摄影展邀请函', summary: '周六下午有一场摄影展。',
    body: '这周六下午两点摄影展在艺术中心开幕，欢迎你来！',
  },
  {
    id: 8, from: '陆言', email: 'yan@example.com', color: 'mint', time: '周一',
    subject: '项目复盘笔记', summary: '已整理上周的项目复盘。',
    body: '上周的复盘已经整理好了，周会时可以一起讨论。'
  },
]

export const initialTasks = [
  { id: 1, name: '回复首页设计方案', time: '15:00', mail: 1 },
  { id: 2, name: '整理产品例会材料', time: '17:30', mail: 3 },
  { id: 3, name: '核对移动端设计规范', mail: 2 },
  { id: 4, name: '阅读项目复盘笔记', mail: 8, done: true },
]

export const templates = [
  { subject: '会议邀请', body: '大家好，\n\n想邀请大家一起讨论本周的项目进展。\n\n会议时间：\n会议地点：\n讨论议题：\n\n期待大家参加！\nShuo' },
  { subject: '项目进展周报', body: '大家好，\n\n以下是本周的项目进展。\n\n一、本周完成\n\n二、下周计划\n\n三、需要协助\n\nShuo' },
  { subject: '合作意向沟通', body: '您好！\n\n很高兴与您取得联系。我们希望找个方便的时间，进一步交流合作的可能性。\n\n期待您的回复。\nShuo' },
]

export function sampleAnswer(prompt, { mail, tasks, inbox }) {
  const pending = tasks.filter(t => !t.done)
  const unread = inbox.filter(m => m.unread)
  if (/简报|摘要|总结今天/.test(prompt)) {
    const lines = pending.map(t => (t.time || '今天') + '  ' + t.name)
    return {
      text: '今日简报\n\n收件箱还有 ' + unread.length + ' 封未读邮件。' +
        (lines.length ? '\n\n待办事项\n' + lines.join('\n') : '今天的待办都完成了。'),
      links: inbox.filter(m => pending.some(t => t.mail === m.id)),
    }
  }
  if (/未读/.test(prompt)) return { text: '共有 ' + unread.length + ' 封未读邮件。', links: unread }
  if (mail && /回复|回信/.test(prompt)) {
    const body = mail.reply || '你好！\n\n已收到关于「' + mail.subject + '」的邮件，感谢分享。我会仔细查看，如有问题再和你联系。\n\nShuo'
    return { text: body, draft: { body, to: mail.email, subject: '回复：' + mail.subject } }
  }
  if (mail && /总结|概括/.test(prompt)) return { text: mail.summary, links: [mail] }
  if (/起草|写|邀请|周报|合作/.test(prompt)) {
    const template = templates[/周报/.test(prompt) ? 1 : /合作/.test(prompt) ? 2 : 0]
    return { text: '草稿 · ' + template.subject + '\n\n' + template.body, draft: template }
  }
  const matches = inbox.filter(m => prompt.includes(m.from) || m.subject.includes(prompt))
  if (matches.length) return { text: '找到以下邮件', links: matches }
  return { text: '这是离线预览。可以试试“生成今日简报”“查看未读邮件”，或者输入发件人姓名来查找邮件。' }
}
