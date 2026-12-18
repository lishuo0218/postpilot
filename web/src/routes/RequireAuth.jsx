/**
 * 路由守卫：未登录时根据 authMode 进入内置登录页或跳转 OIDC，加载中显示骨架
 */

import { useEffect } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../lib/useAuth';
import { Spinner } from '../components/Spinner';

export function RequireAuth({ children }) {
  const { isLoggedIn, authMode, loading, login } = useAuth();
  const location = useLocation();

  useEffect(() => {
    if (!loading && !isLoggedIn && authMode !== 'local') {
      login();
    }
  }, [loading, isLoggedIn, authMode, login]);

  if (!loading && !isLoggedIn && authMode === 'local') {
    const target = location.pathname + location.search + location.hash;
    const to = target && target !== '/' ? '/login?redirect=' + encodeURIComponent(target) : '/login';
    return <Navigate to={to} replace />;
  }

  if (loading || !isLoggedIn) {
    return (
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center', flexDirection: 'column', gap: 14,
        minHeight: '100vh',
        background: 'var(--bg)',
      }}>
        <img src="/favicon.svg" width="60" height="60" alt=""/><h1>PostPilot</h1>
        <Spinner size="lg" />
      </div>
    );
  }

  return children;
}
