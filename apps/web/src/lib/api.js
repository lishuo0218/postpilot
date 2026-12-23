/**
 * API 请求封装
 *
 * 职责：
 * - 自动注入 X-Requested-With 头（CSRF 防护，后端要求状态变更请求携带）
 * - 统一处理 401 未授权：跳转 SSO 登录，带防重定向循环计数
 * - 返回解析后的 JSON，失败抛出带 message 的 Error
 */

const SSO_REDIRECT_KEY = 'sso_redirect_count';

/**
 * 构造带当前站内回跳地址的 SSO 登录入口 URL
 * @param {string} [redirectPath] - 可选的站内相对路径，默认取当前页面路径+查询+哈希
 * @returns {string}
 */
export function buildSsoLoginUrl(redirectPath) {
  const target =
    typeof redirectPath === 'string'
      ? redirectPath
      : window.location.pathname + window.location.search + window.location.hash;
  if (!target || target === '/') {
    return '/api/auth/sso/login';
  }
  return '/api/auth/sso/login?redirect=' + encodeURIComponent(target);
}

/**
 * 跳转到 SSO 登录页
 * 走本系统服务端入口 /api/auth/sso/login，由后端生成并下发 state/nonce cookie，
 * 回调时强制校验（前端直拼认证中心 URL 会导致 state 无法落 cookie）
 */
function redirectToSSO() {
  const count = parseInt(sessionStorage.getItem(SSO_REDIRECT_KEY) || '0', 10);
  if (count >= 2) {
    // 连续两次 401，判定为无权限或会话彻底失效，显示拒绝页面而非无限重定向
    sessionStorage.removeItem(SSO_REDIRECT_KEY);
    document.body.innerHTML =
      '<div style="display:flex;justify-content:center;align-items:center;min-height:100vh;margin:0;background:var(--bg);font-family:var(--font-sans)">' +
      '<div style="text-align:center;padding:40px;background:var(--bg-surface);border-radius:var(--radius-lg);box-shadow:var(--shadow-md);max-width:400px">' +
      '<h1 style="font-size:48px;margin:0;color:var(--danger);letter-spacing:-0.02em">403</h1>' +
      '<h2 style="font-size:18px;margin:12px 0;color:var(--text)">访问被拒绝</h2>' +
      '<p style="color:var(--text-secondary);font-size:14px;margin:8px 0">您可能没有访问该系统的权限，或登录已失效</p>' +
      '<p style="margin:16px 0 0"><a href="/api/auth/logout" style="color:var(--primary);text-decoration:none;font-weight:600">重新登录</a></p>' +
      '</div></div>';
    return;
  }
  sessionStorage.setItem(SSO_REDIRECT_KEY, String(count + 1));
  window.location.href = buildSsoLoginUrl();
}

// 并发请求同时遇到 401 时只发起一次 refresh
let refreshPromise = null;
function tryRefreshToken() {
  if (!refreshPromise) {
    refreshPromise = fetch('/api/auth/refresh', {
      method: 'POST',
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    })
      .then((res) => res.ok)
      .catch(() => false)
      .finally(() => { refreshPromise = null; });
  }
  return refreshPromise;
}

/**
 * 发起 API 请求
 * @param {string} url - 请求地址
 * @param {RequestInit} [options] - fetch 选项
 * @param {{raw?: boolean}} [responseOptions] 保留成功响应以读取流
 * @returns {Promise<Object|Response>} 解析后的数据或原始响应
 * @throws {Error} 带有 message 字段的错误
 */
export async function api(url, options = {}, responseOptions = {}) {
  const retried = options._retried === true;
  if (options._retried) delete options._retried;
  options.headers = options.headers || {};

  // 兼容 headers 为对象或 Headers 实例
  if (options.headers instanceof Headers) {
    if (!options.headers.has('X-Requested-With')) {
      options.headers.set('X-Requested-With', 'XMLHttpRequest');
    }
  } else {
    if (!options.headers['X-Requested-With']) {
      options.headers['X-Requested-With'] = 'XMLHttpRequest';
    }
  }

  let res;
  try {
    res = await fetch(url, options);
  } catch {
    throw new Error('网络请求失败，请检查连接');
  }

  if (res.status === 401) {
    // 本地认证接口或在登录页触发的 401 直接交给表单展示错误，不触发 SSO 跳转
    const isLocalAuth = typeof url === 'string' && url.startsWith('/api/auth/local/');
    if (!isLocalAuth && window.location.pathname !== '/login') {
      // access token 过期时先用 refresh token 静默续签并重试一次，避免直接跳统一认证
      const isAuthEndpoint = typeof url === 'string' && /^\/api\/auth\/(refresh|check|logout)/.test(url);
      if (!retried && !isAuthEndpoint && await tryRefreshToken()) {
        return api(url, { ...options, _retried: true }, responseOptions);
      }
      redirectToSSO();
      // 返回一个永不 resolve 的 Promise，阻止后续逻辑执行
      return new Promise(() => {});
    }
  }

  // 成功登录后清除重定向计数
  sessionStorage.removeItem(SSO_REDIRECT_KEY);
  if (res.ok && responseOptions.raw) return res;

  // 尝试解析 JSON
  let data;
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    data = await res.json();
  } else {
    data = await res.text();
  }

  if (!res.ok) {
    let message;
    if (data && typeof data === 'object' && data.error) {
      message = data.error;
    } else if (contentType.includes('application/json') && data) {
      message = typeof data === 'string' ? data : '请求失败';
    } else {
      // Nginx 504/502 等会返回 HTML 错误页，不能直接把整页 HTML 当作 toast 文案
      if (res.status === 504) message = '服务器处理超时，操作可能仍在后台进行，请稍后刷新确认结果';
      else if (res.status === 429) message = '请求过于频繁，请稍后再试';
      else if (res.status >= 500) message = '服务器错误，请稍后重试';
      else message = '请求失败 (' + res.status + ')';
    }
    const err = new Error(typeof message === 'string' ? message : '请求失败');
    err.status = res.status;
    err.data = data;
    throw err;
  }

  return data;
}

/**
 * SSO 登录入口：跳转统一认证服务（经本系统服务端发起，携带 state/nonce）
 * @param {string} [redirectPath] - 登录后回跳的站内相对路径
 */
export function login(redirectPath) {
  window.location.href = buildSsoLoginUrl(redirectPath);
}

/**
 * 退出登录
 */
export async function logout() {
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } catch {
    // 即使后端退出失败，前端也清除本地状态
  }
  sessionStorage.clear();
  // Preserve account-scoped local tasks and stars, but clear session data.
  for (const key of Object.keys(localStorage)) {
    if (!/^postpilot:\d+:(tasks|stars)$/.test(key) && key !== 'theme_mode') localStorage.removeItem(key);
  }
  // 顶层导航到 GET 登出端点：清 cookie 后 302 认证中心 end_session 销毁 OP 会话（单点登出）
  window.location.href = '/api/auth/logout';
}
