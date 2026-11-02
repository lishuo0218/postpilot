/**
 * 侧边栏导航配置
 *
 * 骨架阶段保持与现有侧边栏一致的扁平结构。
 * 后续阶段可按信息架构重组分组（需逐项确认）。
 */

export const navItems = [
  { path: '/compose', label: '写邮件', icon: 'compose' },
  { path: '/assistant', label: 'AI 助手', icon: 'sparkles' },
  { path: '/inbox', label: '收件箱', icon: 'inbox', badge: true },
  { path: '/contacts', label: '通讯录', icon: 'contacts' },
  { path: '/logs', label: '发送记录', icon: 'logs' },
  { path: '/templates', label: '邮件模板', icon: 'templates' },
  { path: '/holidays', label: '节日祝福', icon: 'holidays' },
  { path: '/settings', label: '系统配置', icon: 'settings' },
  { path: '/knowledge', label: '知识库', icon: 'knowledge' },
  { path: '/api-tokens', label: 'API Token', icon: 'key' },
  { path: '/users', label: '用户管理', icon: 'user', adminOnly: true },
];

export const externalLinks = [
  { href: 'https://auth.ubte.cn/security.html', label: '安全设置', icon: 'shield' },
];
