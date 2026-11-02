/**
 * 应用根组件
 *
 * 职责：
 * - 包裹 AuthProvider + ToastProvider
 * - 配置路由
 *   - /full-message：公开路由（签名链接访问，不需要登录）
 *   - /：受保护路由（RequireAuth + AppShell + 子路由）
 */

import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AuthProvider } from './lib/auth';
import { ToastProvider } from './components/Toast';
import { RequireAuth } from './routes/RequireAuth';
import { AppShell } from './components/AppShell';

import ComposePage from './pages/Compose';
import AssistantPage from './pages/Assistant';
import InboxPage from './pages/Inbox';
import ContactsPage from './pages/Contacts';
import LogsPage from './pages/Logs';
import TemplatesPage from './pages/Templates';
import HolidaysPage from './pages/Holidays';
import SettingsPage from './pages/Settings';
import KnowledgePage from './pages/Knowledge';
import ApiTokensPage from './pages/ApiTokens';
import UsersPage from './pages/Users';
import EmailViewPage from './pages/EmailView';
import FullMessagePage from './pages/FullMessage';

/**
 * 兼容旧版带 .html 后缀的企业微信推送链接
 * 旧链接 /email-view.html?id=&sign= → /email-view?id=&sign=
 * 旧链接 /full-message.html?id=&uid=&sign= → /full-message?id=&uid=&sign=
 */
function LegacyRedirect({ to }) {
  const location = useLocation();
  return <Navigate to={{ pathname: to, search: location.search }} replace />;
}

export default function App() {
  return (
    <AuthProvider>
      <ToastProvider>
        <Routes>
          {/* 公开路由：完整消息（签名链接访问，不需要登录） */}
          <Route path="/full-message" element={<FullMessagePage />} />
          {/* 兼容旧版 /full-message.html 链接，保留 query 参数 */}
          <Route path="/full-message.html" element={<LegacyRedirect to="/full-message" />} />

          {/* 受保护路由：需要登录 */}
          <Route
            path="/"
            element={
              <RequireAuth>
                <AppShell />
              </RequireAuth>
            }
          >
            <Route index element={<Navigate to="/compose" replace />} />
            <Route path="compose" element={<ComposePage />} />
            <Route path="assistant" element={<AssistantPage />} />
            <Route path="inbox" element={<InboxPage />} />
            <Route path="contacts" element={<ContactsPage />} />
            <Route path="logs" element={<LogsPage />} />
            <Route path="templates" element={<TemplatesPage />} />
            <Route path="holidays" element={<HolidaysPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="smtp" element={<Navigate to="/settings" replace />} />
            <Route path="knowledge" element={<KnowledgePage />} />
            <Route path="api-tokens" element={<ApiTokensPage />} />
            <Route path="users" element={<UsersPage />} />
            <Route path="email-view" element={<EmailViewPage />} />
            {/* 兼容旧版 /email-view.html 链接，保留 query 参数 */}
            <Route path="email-view.html" element={<LegacyRedirect to="/email-view" />} />
          </Route>

          {/* 兜底：未匹配路由重定向到写邮件 */}
          <Route path="*" element={<Navigate to="/compose" replace />} />
        </Routes>
      </ToastProvider>
    </AuthProvider>
  );
}
