/**
 * 鉴权状态管理
 *
 * 通过 React Context 提供全局登录状态与当前用户信息。
 * 应用启动时调用 /api/auth/check 验证会话。
 */

import { useState, useEffect, useCallback } from 'react';
import { api, login } from './api';

import { AuthContext } from './useAuth'

/**
 * 鉴权 Provider：在应用根部调用 /api/auth/check 初始化登录状态
 */
export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [authMode, setAuthMode] = useState('oidc');
  const [hasAdmin, setHasAdmin] = useState(true);
  const [allowRegister, setAllowRegister] = useState(false);
  const [securityUrl, setSecurityUrl] = useState(null);
  const [loading, setLoading] = useState(true);

  const checkAuth = useCallback(async () => {
    try {
      const data = await api('/api/auth/check');
      setAuthMode(data.authMode === 'local' ? 'local' : 'oidc');
      setHasAdmin(data.hasAdmin !== false);
      setAllowRegister(!!data.allowRegister);
      setSecurityUrl(data.securityUrl || null);
      if (data.isLoggedIn) {
        setUser(data.user);
        setIsLoggedIn(true);
      } else {
        setUser(null);
        setIsLoggedIn(false);
      }
    } catch {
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
    authMode,
    hasAdmin,
    allowRegister,
    securityUrl,
    loading,
    refresh,
    login,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
