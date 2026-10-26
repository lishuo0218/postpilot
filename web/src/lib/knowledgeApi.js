/**
 * 知识库相关 API
 *
 * 对应后端路由：/api/knowledge
 * - 个人档案：获取 / 保存
 * - 笔记：增删改查
 */

import { api } from './api';

/* ---------- 个人档案 ---------- */

/**
 * 获取个人档案
 * @returns {Promise<Object>} profile
 */
export async function fetchProfile() {
  const data = await api('/api/knowledge/profile');
  return data.profile;
}

/**
 * 保存个人档案
 * @param {Object} data { name, title, company, department, signature_html, default_tone, default_language, use_honorific, other_info }
 */
export async function saveProfile(data) {
  return api('/api/knowledge/profile', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

/* ---------- 笔记 ---------- */

/**
 * 获取笔记列表
 * @param {Object} [opts]
 * @param {string} [opts.category] 分类筛选（'全部' 时不传）
 * @param {string} [opts.keyword] 搜索关键词
 * @returns {Promise<Array>}
 */
export async function fetchNotes(opts = {}) {
  const params = new URLSearchParams();
  if (opts.category && opts.category !== '全部') params.set('category', opts.category);
  if (opts.keyword) params.set('keyword', opts.keyword);
  const data = await api('/api/knowledge/notes?' + params.toString());
  return data.notes || [];
}

/**
 * 获取笔记分类计数（轻量 SQL 聚合，避免拉全量笔记统计）
 * @returns {Promise<{total: number, auto: number, byCategory: Object}>}
 */
export async function fetchNoteCounts() {
  const data = await api('/api/knowledge/counts');
  return data.counts || { total: 0, auto: 0, byCategory: {} };
}

/**
 * 创建笔记
 * @param {Object} data { title, content, category, tags }
 */
export async function createNote(data) {
  return api('/api/knowledge/notes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

/**
 * 更新笔记
 * @param {number} id 笔记 ID
 * @param {Object} data { title, content, category, tags }
 */
export async function updateNote(id, data) {
  return api(`/api/knowledge/notes/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

/**
 * 删除笔记
 * @param {number} id 笔记 ID
 */
export async function deleteNote(id) {
  return api(`/api/knowledge/notes/${id}`, { method: 'DELETE' });
}
