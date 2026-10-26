/**
 * 路由守卫：未登录时跳转 SSO，加载中显示骨架
 */

import { useEffect } from 'react';
import { useAuth } from '../lib/auth';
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
        justifyContent: 'center',
        minHeight: '100vh',
        background: 'var(--bg)',
      }}>
        <Spinner size="lg" />
      </div>
    );
  }

  return children;
}
