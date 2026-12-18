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

import { lazy, Suspense } from 'react';
import Home from './pages/Home';
import { Spinner } from './components/Spinner';

const InboxPage = lazy(() => import('./pages/Inbox'));
const ContactsPage = lazy(() => import('./pages/Contacts'));
const LogsPage = lazy(() => import('./pages/Logs'));
const TemplatesPage = lazy(() => import('./pages/Templates'));
const HolidaysPage = lazy(() => import('./pages/Holidays'));
const SettingsPage = lazy(() => import('./pages/Settings'));
const KnowledgePage = lazy(() => import('./pages/Knowledge'));
const ApiTokensPage = lazy(() => import('./pages/ApiTokens'));
const UsersPage = lazy(() => import('./pages/Users'));
const FullMessagePage = lazy(() => import('./pages/FullMessage'));
const DraftsPage = lazy(() => import('./pages/Drafts'));
const LoginPage = lazy(() => import('./pages/Login'));

/**
 * 兼容旧版带 .html 后缀的企业微信推送链接
 * 旧链接 /full-message.html?id=&uid=&sign= → /full-message?id=&uid=&sign=
 */
function LegacyRedirect({ to }) {
  const location = useLocation();
  return <Navigate to={{ pathname: to, search: location.search }} replace />;
}

function LegacyEmailRedirect() {
  const { search } = useLocation();
  const id = new URLSearchParams(search).get('id');
  const inboxSearch = id && /^\d+$/.test(id) ? '?id=' + id : '';
  return <Navigate to={{ pathname: '/inbox', search: inboxSearch }} replace />;
}

export default function App() {
  return (
    <AuthProvider>
      <ToastProvider>
        <Suspense fallback={<Spinner />}>
          <Routes>
            {/* 公开路由：完整消息（签名链接访问，不需要登录）与本地登录页 */}
            <Route path="/login" element={<LoginPage />} />
            <Route path="/full-message" element={<FullMessagePage />} />
            {/* 兼容旧版 /full-message.html 链接，保留 query 参数 */}
            <Route path="/full-message.html" element={<LegacyRedirect to="/full-message" />} />

            {/* 历史邮件通知链接统一进入受保护的收件箱。 */}
            <Route path="/email-view" element={<LegacyEmailRedirect />} />
            <Route path="/email-view.html" element={<LegacyEmailRedirect />} />

            {/* 受保护路由：需要登录 */}
            <Route
              path="/"
              element={
                <RequireAuth>
                  <AppShell />
                </RequireAuth>
              }
            >
              <Route index element={<Home />} />
              <Route path="drafts" element={<DraftsPage />} />
              <Route path="starred" element={<InboxPage key="starred" starred />} />
              {/* 写信窗口和共享对话由 AppShell 托管，缩小窗口或切换页面时保留状态。 */}
              <Route path="compose" element={<Home />} />
              <Route path="assistant" element={null} />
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
            </Route>

            {/* 兜底：未匹配路由返回工作台 */}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </ToastProvider>
    </AuthProvider>
  );
}
