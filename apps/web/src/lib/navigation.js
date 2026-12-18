import {
  LayoutGrid, Sparkles, Inbox, Star, Send, FilePenLine, ContactRound,
  Files, CalendarDays, BookOpenText, Settings, KeyRound, Users,
} from 'lucide-react'

export const groups = [
  ['', [['/', '工作台', LayoutGrid], ['/assistant', 'AI 助手', Sparkles]]],
  ['邮箱', [['/inbox', '收件箱', Inbox], ['/starred', '星标邮件', Star], ['/logs', '已发送', Send], ['/drafts', '草稿箱', FilePenLine]]],
  ['工具', [['/contacts', '通讯录', ContactRound], ['/templates', '邮件模板', Files], ['/holidays', '节日祝福', CalendarDays], ['/knowledge', '知识库', BookOpenText]]],
  ['管理', [['/settings', '设置', Settings], ['/api-tokens', 'API 令牌', KeyRound], ['/users', '用户管理', Users]]],
]
