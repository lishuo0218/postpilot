/**
 * 路由守卫：未登录时跳转 SSO，加载中显示骨架
 */

import { useEffect } from 'react';
import { useAuth } from '../lib/useAuth';
import { Spinner } from '../components/Spinner';

export function RequireAuth({ children }) {
  const { isLoggedIn, loading, login } = useAuth();

  useEffect(() => {
    if (!loading && !isLoggedIn) {
      login();
    }
  }, [loading, isLoggedIn, login]);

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
