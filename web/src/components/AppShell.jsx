/**
 * 应用主布局
 *
 * 职责：
 * - 管理侧边栏折叠状态（持久化到 localStorage）
 * - 管理移动端侧边栏开关
 * - 渲染侧边栏 + 主内容区 + 移动端顶栏 + 遮罩
 * - 路由切换时滚动到顶部
 */

import { useState, useEffect, useCallback } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { Icon } from './Icon';
import styles from './AppShell.module.css';

const COLLAPSE_KEY = 'sidebar_collapsed';

export function AppShell() {
  const [collapsed, setCollapsed] = useState(() => {
    return localStorage.getItem(COLLAPSE_KEY) === 'true';
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();
  // 仅 /compose 页面在视口右侧渲染 AI 写作助手侧栏（与左侧导航对称）
  const showComposeRail = location.pathname === '/compose';

  // 路由切换时关闭移动端侧边栏 + 滚动到顶部
  useEffect(() => {
    setMobileOpen(false);
    // 桌面端：滚动 mainContent；移动端：滚动 window
    const main = document.getElementById('mainContent');
    if (main) main.scrollTop = 0;
    window.scrollTo(0, 0);
  }, [location.pathname]);

  // 持久化折叠状态
  useEffect(() => {
    localStorage.setItem(COLLAPSE_KEY, String(collapsed));
  }, [collapsed]);

  const toggleCollapse = useCallback(() => {
    setCollapsed((prev) => !prev);
  }, []);

  const toggleMobile = useCallback(() => {
    setMobileOpen((prev) => !prev);
  }, []);

  const closeMobile = useCallback(() => {
    setMobileOpen(false);
  }, []);

  return (
    <div className={styles.layout}>
      <Sidebar
        collapsed={collapsed}
        mobileOpen={mobileOpen}
        onToggleCollapse={toggleCollapse}
        onMobileClose={closeMobile}
      />

      {/* 移动端遮罩 */}
      {mobileOpen && (
        <div
          className={styles.overlay}
          onClick={closeMobile}
          aria-hidden="true"
        />
      )}

      <div className={styles.mainWrapper}>
        {/* 移动端顶栏 */}
        <div className={styles.mobileTopbar}>
          <div className={styles.mobileBrand}>
            <img src="/favicon.svg" alt="个人邮局" className={styles.mobileLogo} />
            <span className={styles.mobileTitle}>个人邮局</span>
          </div>
          <button
            type="button"
            className={styles.mobileMenuBtn}
            onClick={toggleMobile}
            aria-label="打开菜单"
          >
            <Icon name="menu" size={22} />
          </button>
        </div>

        {/* 主内容区 */}
        <main className={styles.mainContent} id="mainContent">
          <div className={styles.contentInner}>
            <Outlet />
          </div>
        </main>
      </div>

      {/* /compose 专用：视口右侧全高侧栏插槽（内容由 Compose 页面通过 portal 渲染） */}
      {showComposeRail && <div id="compose-ai-rail" className={styles.composeRail} />}
    </div>
  );
}
