/**
 * 多用户白名单管理 API
 */

import { api } from './api';

/** 获取白名单列表（含待审批） */
export function fetchAllowedUsers() {
  return api('/api/auth/allowed-users').then((data) => data.data || []);
}

/** 批准用户 */
export function approveUser(userId) {
  return api(`/api/auth/allowed-users/${userId}/approve`, { method: 'POST' });
}

/** 拉黑用户（禁止登录，数据保留） */
export function blockUser(userId) {
  return api(`/api/auth/allowed-users/${userId}/block`, { method: 'POST' });
}

/** 移出白名单（仅禁登录，业务数据保留） */
export function removeUser(userId) {
  return api(`/api/auth/allowed-users/${userId}`, { method: 'DELETE' });
}
