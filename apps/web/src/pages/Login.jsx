/**
 * 内置本地认证页面（AUTH_MODE=local 时启用）
 *
 * 支持三种视图：
 * - setup: 首次启动初始化管理员账号（id=1）
 * - login: 本地账号密码登录
 * - register: 申请注册普通账号（需管理员在「用户管理」中批准）
 */
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, buildSsoLoginUrl } from '../lib/api';
import { useAuth } from '../lib/useAuth';
import { Button } from '../components/Button';
import { Spinner } from '../components/Spinner';
import styles from './Login.module.css';

function safeRedirect(raw) {
  if (!raw || typeof raw !== 'string') return '/';
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return '/';
  if (raw.startsWith('/login')) return '/';
  return raw;
}

const FEISHU_ERROR_MESSAGES = {
  feishu_unbound: '当前飞书账号尚未绑定邮局账号。请先登录邮局，再前往「设置 → 飞书」完成绑定。',
  feishu_forbidden: '该邮局账号当前不可登录（待审批或已禁用），请联系管理员。',
  feishu_disabled: '飞书工作台免登尚未启用，请联系管理员配置。',
  feishu_state: '飞书登录校验已过期，请重新从工作台打开。',
  feishu_failed: '飞书免登失败，请稍后重试或使用原方式登录。',
};

export default function LoginPage() {
  const { isLoggedIn, authMode, hasAdmin, allowRegister, loading, refresh } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirectTo = safeRedirect(searchParams.get('redirect'));
  const feishuErrorCode = searchParams.get('error');
  const feishuErrorMsg = FEISHU_ERROR_MESSAGES[feishuErrorCode] || '';

  const [mode, setMode] = useState('login'); // 'login' | 'register'
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [nickname, setNickname] = useState('');
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(feishuErrorMsg);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (feishuErrorMsg) setError(feishuErrorMsg);
  }, [feishuErrorMsg]);

  useEffect(() => {
    if (loading) return;
    if (isLoggedIn) {
      navigate(redirectTo, { replace: true });
      return;
    }
    if (authMode === 'oidc' && !feishuErrorMsg) {
      window.location.href = buildSsoLoginUrl(redirectTo);
    }
  }, [loading, isLoggedIn, authMode, navigate, redirectTo, feishuErrorMsg]);

  if (loading || isLoggedIn) {
    return (
      <div className={styles.page}>
        <div className={styles.loadingWrap}>
          <img src="/favicon.svg" width="56" height="56" alt="" />
          <Spinner size="lg" />
        </div>
      </div>
    );
  }

  if (authMode === 'oidc') {
    if (!feishuErrorMsg) {
      return (
        <div className={styles.page}>
          <div className={styles.loadingWrap}>
            <img src="/favicon.svg" width="56" height="56" alt="" />
            <Spinner size="lg" />
          </div>
        </div>
      );
    }
    return (
      <div className={styles.page}>
        <div className={styles.card}>
          <div className={styles.brand}>
            <img src="/favicon.svg" width="48" height="48" alt="" />
            <h1>飞书免登提示</h1>
          </div>
          <div className={styles.error}>{feishuErrorMsg}</div>
          <Button
            variant="primary"
            onClick={() => { window.location.href = buildSsoLoginUrl('/settings?tab=feishu'); }}
          >
            前往登录并绑定
          </Button>
        </div>
      </div>
    );
  }

  const isSetup = !hasAdmin;
  const activeMode = isSetup ? 'setup' : mode;

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setNotice('');

    if (!username.trim() || !password) {
      setError('请填写用户名和密码');
      return;
    }
    if ((activeMode === 'setup' || activeMode === 'register') && password !== confirmPassword) {
      setError('两次输入的密码不一致');
      return;
    }

    setSubmitting(true);
    try {
      if (activeMode === 'setup') {
        await api('/api/auth/local/setup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: username.trim(), password, nickname: nickname.trim(), email: email.trim() }),
        });
        await refresh();
        navigate(redirectTo, { replace: true });
      } else if (activeMode === 'register') {
        const res = await api('/api/auth/local/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: username.trim(), password, nickname: nickname.trim(), email: email.trim() }),
        });
        setNotice(res.message || '注册申请已提交，请等待管理员审批');
        setPassword('');
        setConfirmPassword('');
        setMode('login');
      } else {
        await api('/api/auth/local/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: username.trim(), password }),
        });
        await refresh();
        navigate(redirectTo, { replace: true });
      }
    } catch (err) {
      setError(err.message || '操作失败，请重试');
    } finally {
      setSubmitting(false);
    }
  }

  const titleMap = {
    setup: '初始化管理员账号',
    login: '登录 PostPilot',
    register: '申请注册账号',
  };
  const subtitleMap = {
    setup: '首次启动请创建系统管理员账号，完成后即可配置邮箱与 AI 助手',
    login: '使用本地账号密码进入你的自托管邮局',
    register: '提交后需由管理员在「用户管理」中审批通过方可登录',
  };

  return (
    <div className={styles.page}>
      <div className={styles.card}>
        <div className={styles.brand}>
          <img src="/favicon.svg" width="48" height="48" alt="PostPilot" />
          <h1>{titleMap[activeMode]}</h1>
          <p>{subtitleMap[activeMode]}</p>
        </div>

        {notice && <div className={styles.notice}>{notice}</div>}
        {error && <div className={styles.error}>{error}</div>}

        <form className={styles.form} onSubmit={handleSubmit}>
          <label className={styles.field}>
            <span>用户名</span>
            <input
              type="text"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="3-32 位字母、数字、下划线或点"
              required
            />
          </label>

          {(activeMode === 'setup' || activeMode === 'register') && (
            <>
              <label className={styles.field}>
                <span>显示名称（可选）</span>
                <input
                  type="text"
                  value={nickname}
                  onChange={(e) => setNickname(e.target.value)}
                  placeholder="界面中展示的名称"
                />
              </label>
              <label className={styles.field}>
                <span>联系邮箱（可选）</span>
                <input
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                />
              </label>
            </>
          )}

          <label className={styles.field}>
            <span>密码</span>
            <input
              type="password"
              autoComplete={activeMode === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={activeMode === 'login' ? '请输入密码' : '至少 8 位字符'}
              required
            />
          </label>

          {(activeMode === 'setup' || activeMode === 'register') && (
            <label className={styles.field}>
              <span>确认密码</span>
              <input
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="再次输入密码"
                required
              />
            </label>
          )}

          <Button type="submit" variant="primary" loading={submitting} className={styles.submitBtn}>
            {activeMode === 'setup' ? '创建管理员并进入' : activeMode === 'register' ? '提交注册申请' : '登录'}
          </Button>
        </form>

        {!isSetup && allowRegister && (
          <div className={styles.footer}>
            {activeMode === 'login' ? (
              <button
                type="button"
                className={styles.switchBtn}
                onClick={() => { setError(''); setNotice(''); setMode('register'); }}
              >
                没有账号？申请注册
              </button>
            ) : (
              <button
                type="button"
                className={styles.switchBtn}
                onClick={() => { setError(''); setMode('login'); }}
              >
                已有账号？返回登录
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
