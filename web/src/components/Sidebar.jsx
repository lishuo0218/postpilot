/**
 * 侧边栏
 *
 * 功能：
 * - 品牌区（logo + 标题 + 折叠按钮）
 * - 导航项（NavLink active 状态 + 收件箱未读 badge）
 * - 外部链接（安全设置）
 * - 退出登录
 * - 折叠模式（仅图标）
 * - 移动端 overlay 模式
 */

import { useState, useEffect, useCallback } from 'react';
import { NavLink } from 'react-router-dom';
import { Icon } from './Icon';
import { useToast } from './Toast';
import { logout } from '../lib/api';
import { useAuth } from '../lib/auth';
import { navItems, externalLinks } from '../lib/navigation';
import styles from './Sidebar.module.css';

const THEME_KEY = 'theme_mode';

/** 读取初始主题：localStorage > 系统偏好 > light */
function getInitialTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === 'light' || saved === 'dark') return saved;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function Sidebar({
  collapsed = false,
  mobileOpen = false,
  onToggleCollapse,
  onMobileClose,
  inboxBadge = 0,
}) {
  const toast = useToast();
  const { user } = useAuth();
  // 用户管理仅管理员（user_id=1）可见，与后端 requireAdmin 判定一致
  const isAdmin = parseInt(user?.id, 10) === 1;
  const visibleNavItems = navItems.filter((item) => !item.adminOnly || isAdmin);
  const [theme, setTheme] = useState(getInitialTheme);

  // 应用主题到 <html data-theme>
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  async function handleLogout() {
    onMobileClose?.();
    toast.info('正在退出登录...');
    await logout();
  }

  return (
    <aside
      className={[
        styles.sidebar,
        collapsed ? styles.collapsed : '',
        mobileOpen ? styles.mobileOpen : '',
      ].filter(Boolean).join(' ')}
      id="sidebar"
    >
      {/* 品牌区 */}
      <div className={styles.header}>
        <div className={styles.brand}>
          <img src="/favicon.svg" alt="个人邮局" className={styles.logo} />
          <span className={styles.title}>个人邮局</span>
        </div>
        <button
          type="button"
          className={styles.toggleBtn}
          onClick={onToggleCollapse}
          aria-label={collapsed ? '展开侧边栏' : '折叠侧边栏'}
          title={collapsed ? '展开侧边栏' : '折叠侧边栏'}
        >
          <Icon name={collapsed ? 'chevronRight' : 'chevronLeft'} size={18} />
        </button>
      </div>

      {/* 导航区 */}
      <nav className={styles.nav}>
        {visibleNavItems.map((item) => (
          <NavLink
            key={item.path}
            to={item.path}
            className={({ isActive }) =>
              [styles.navItem, isActive ? styles.active : ''].filter(Boolean).join(' ')
            }
            onClick={onMobileClose}
            title={collapsed ? item.label : undefined}
          >
            <span className={styles.navIcon}>
              <Icon name={item.icon} size={20} />
            </span>
            <span className={styles.navLabel}>{item.label}</span>
            {item.badge && inboxBadge > 0 && (
              <span className={styles.badge}>{inboxBadge > 99 ? '99+' : inboxBadge}</span>
            )}
            {collapsed && <span className={styles.tooltip}>{item.label}</span>}
          </NavLink>
        ))}

        {externalLinks.map((link) => (
          <a
            key={link.href}
            href={link.href}
            target="_blank"
            rel="noopener noreferrer"
            className={styles.navItem}
            onClick={onMobileClose}
            title={collapsed ? link.label : undefined}
          >
            <span className={styles.navIcon}>
              <Icon name={link.icon} size={20} />
            </span>
            <span className={styles.navLabel}>{link.label}</span>
            {collapsed && <span className={styles.tooltip}>{link.label}</span>}
          </a>
        ))}
      </nav>

      {/* 底部 */}
      <div className={styles.footer}>
        <button
          type="button"
          className={styles.navItem}
          onClick={toggleTheme}
          title={collapsed ? (theme === 'dark' ? '切换到浅色' : '切换到深色') : undefined}
          aria-label="切换主题"
        >
          <span className={styles.navIcon}>
            <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={20} />
          </span>
          <span className={styles.navLabel}>{theme === 'dark' ? '浅色模式' : '深色模式'}</span>
          {collapsed && <span className={styles.tooltip}>{theme === 'dark' ? '浅色模式' : '深色模式'}</span>}
        </button>
        <button
          type="button"
          className={styles.navItem}
          onClick={handleLogout}
          title={collapsed ? '退出登录' : undefined}
        >
          <span className={styles.navIcon}>
            <Icon name="logout" size={20} />
          </span>
          <span className={styles.navLabel}>退出登录</span>
          {collapsed && <span className={styles.tooltip}>退出登录</span>}
        </button>
      </div>
    </aside>
  );
}
