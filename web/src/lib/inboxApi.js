/**
 * 收件箱相关 API
 *
 * 对应后端路由：/api/inbox
 * 含同步设置、自动转发配置
 */

import { api } from './api';

/* ---------- 邮件列表 ---------- */

/**
 * 获取收件箱邮件列表（分页）
 * @param {Object} opts
 * @param {number} [opts.page=1]
 * @param {number} [opts.pageSize=20]
 * @param {string} [opts.filter] 'unread' | 'all'
 * @param {number} [opts.accountId] SMTP 账号筛选
 * @param {string} [opts.keyword] 搜索关键词
 * @returns {Promise<{emails: Array, pagination: {page, pageSize, total}}>}
 */
export async function fetchInboxEmails(opts = {}) {
  const params = new URLSearchParams();
  if (opts.page) params.set('page', opts.page);
  if (opts.pageSize) params.set('pageSize', opts.pageSize);
  if (opts.filter) params.set('filter', opts.filter);
  if (opts.accountId) params.set('accountId', opts.accountId);
  if (opts.keyword) params.set('keyword', opts.keyword);
  const data = await api('/api/inbox/emails?' + params.toString());
  return {
    emails: data.emails || [],
    pagination: data.pagination || { page: 1, pageSize: 20, total: 0 },
  };
}

/**
 * 获取邮件详情
 * @param {number} id 邮件 ID
 * @returns {Promise<Object>}
 */
export async function fetchInboxEmail(id) {
  const data = await api(`/api/inbox/emails/${id}`);
  return data.email;
}

/**
 * 标记已读/未读（同步到 IMAP）
 * @param {number} id 邮件 ID
 * @param {boolean} isRead
 */
export async function markEmailRead(id, isRead) {
  return api(`/api/inbox/emails/${id}/read`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ isRead }),
  });
}

/**
 * 批量标记已读/未读（仅本地）
 * @param {number[]} ids 邮件 ID 数组
 * @param {boolean} isRead
 */
export async function batchMarkRead(ids, isRead) {
  return api('/api/inbox/emails/batch-read', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids, isRead }),
  });
}

/**
 * 删除邮件（本地 + 服务器）
 * @param {number[]} ids 邮件 ID 数组
 */
export async function deleteInboxEmails(ids) {
  return api('/api/inbox/emails/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  });
}

/* ---------- 同步 ---------- */

/**
 * 手动触发 IMAP 同步
 * @returns {Promise<Object>} 同步结果
 */
export async function syncInbox() {
  return api('/api/inbox/sync', { method: 'POST' });
}

/**
 * 获取未读邮件数量
 * @returns {Promise<number>}
 */
export async function fetchUnreadCount() {
  const data = await api('/api/inbox/unread-count');
  return data.count || 0;
}

/* ---------- 同步设置 ---------- */

/**
 * 获取同步设置
 * @returns {Promise<{settings: Object, accounts: Array}>}
 */
export async function fetchInboxSettings() {
  return api('/api/inbox/settings');
}

/**
 * 保存同步设置
 * @param {Object} data { sync_interval, auto_sync?, sync_range_days?, use_idle? }
 */
export async function saveInboxSettings(data) {
  return api('/api/inbox/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

/* ---------- 自动转发 ---------- */

/**
 * 获取自动转发配置
 * @returns {Promise<{settings: Object}>}
 */
export async function fetchForwardSettings() {
  return api('/api/inbox/forward/settings');
}

/**
 * 保存自动转发配置
 * @param {Object} data { auto_forward_enabled, forward_to_email? }
 */
export async function saveForwardSettings(data) {
  return api('/api/inbox/forward/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

/**
 * 手动转发单封邮件
 * @param {number} id 邮件 ID
 * @param {string} forwardTo 转发目标邮箱
 */
export async function forwardEmail(id, forwardTo) {
  return api(`/api/inbox/forward/${id}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ forward_to_email: forwardTo }),
  });
}
