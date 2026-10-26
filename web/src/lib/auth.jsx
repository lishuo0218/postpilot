/**
 * 鉴权状态管理
 *
 * 通过 React Context 提供全局登录状态与当前用户信息。
 * 应用启动时调用 /api/auth/check 验证会话。
 */

import { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { api, login } from './api';

const AuthContext = createContext(null);

/**
 * 鉴权 Provider：在应用根部调用 /api/auth/check 初始化登录状态
 */
export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [loading, setLoading] = useState(true);

  const checkAuth = useCallback(async () => {
    try {
      const data = await api('/api/auth/check');
      if (data.isLoggedIn) {
        setUser(data.user);
        setIsLoggedIn(true);
      } else {
        setUser(null);
        setIsLoggedIn(false);
      }
    } catch (err) {
      // api.js 已处理 401 重定向，这里捕获其他错误
      setUser(null);
      setIsLoggedIn(false);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  const refresh = useCallback(() => {
    return checkAuth();
  }, [checkAuth]);

  const value = {
    user,
    isLoggedIn,
    loading,
    refresh,
    login,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/**
 * 获取鉴权状态
 */
export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth 必须在 AuthProvider 内使用');
  }
  return ctx;
}
