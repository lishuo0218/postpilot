/**
 * 通讯录相关 API
 *
 * 对应后端路由：/api/contacts
 */

import { api } from './api';

/* ---------- 分组 ---------- */

/**
 * 获取分组列表
 * @returns {Promise<Array>} 分组数组（含 contact_count）
 */
export async function fetchContactGroups() {
  const data = await api('/api/contacts/groups');
  return data.groups || [];
}

/**
 * 创建分组
 * @param {string} name 分组名称
 * @returns {Promise<{id: number}>}
 */
export async function createContactGroup(name) {
  return api('/api/contacts/groups', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
}

/**
 * 更新分组
 * @param {number} id 分组 ID
 * @param {string} name 新名称
 */
export async function updateContactGroup(id, name) {
  return api(`/api/contacts/groups/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
}

/**
 * 删除分组
 * @param {number} id 分组 ID
 */
export async function deleteContactGroup(id) {
  return api(`/api/contacts/groups/${id}`, { method: 'DELETE' });
}

/* ---------- 联系人 ---------- */

/**
 * 获取联系人列表
 * @param {Object} [opts]
 * @param {number} [opts.groupId] 分组筛选
 * @param {string} [opts.search] 搜索关键词
 * @returns {Promise<Array>}
 */
export async function fetchContacts(opts = {}) {
  const params = new URLSearchParams();
  if (opts.groupId) params.set('groupId', opts.groupId);
  if (opts.search) params.set('search', opts.search);
  const data = await api('/api/contacts?' + params.toString());
  return data.contacts || [];
}

/**
 * 获取所有联系人（写邮件页面用）
 * @param {number} [groupId] 分组 ID
 * @returns {Promise<Array>}
 */
export async function fetchAllContacts(groupId) {
  const params = new URLSearchParams();
  if (groupId) params.set('groupId', groupId);
  const data = await api('/api/contacts?' + params.toString());
  return data.contacts || [];
}

/**
 * 搜索联系人
 * @param {string} search 搜索关键词
 * @param {number} [groupId] 分组 ID
 * @returns {Promise<Array>}
 */
export async function searchContacts(search, groupId) {
  const params = new URLSearchParams();
  if (search) params.set('search', search);
  if (groupId) params.set('groupId', groupId);
  const data = await api('/api/contacts?' + params.toString());
  return data.contacts || [];
}

/**
 * 创建联系人
 * @param {Object} data { name, email, phone?, company?, notes?, groupId? }
 */
export async function createContact(data) {
  return api('/api/contacts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

/**
 * 更新联系人
 * @param {number} id 联系人 ID
 * @param {Object} data 同创建
 */
export async function updateContact(id, data) {
  return api(`/api/contacts/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

/**
 * 删除联系人
 * @param {number} id 联系人 ID
 */
export async function deleteContact(id) {
  return api(`/api/contacts/${id}`, { method: 'DELETE' });
}

/* ---------- 联系人画像 ---------- */

/**
 * 获取联系人画像（含 AI 分析）
 * @param {number} id 联系人 ID
 * @returns {Promise<Object>} { contact, stats, aiConfigured, topics, summary, aiError? }
 */
export async function fetchContactProfile(id) {
  const data = await api(`/api/contacts/${id}/profile`);
  return data.profile;
}
