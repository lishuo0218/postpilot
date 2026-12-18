/**
 * 新版知识库 API 封装（五大模块 + 自动学习设置 + 溯源回滚）
 */

import { api } from './api';

/* ---------- 总览与设置 ---------- */

export async function fetchKnowledgeOverview() {
  return api('/api/knowledge/overview');
}

export async function saveKnowledgeSettings(data) {
  return api('/api/knowledge/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

/* ---------- 1. 我的档案与风格 ---------- */

export async function fetchProfile() {
  const data = await api('/api/knowledge/profile');
  return data.profile;
}

export async function saveProfile(data) {
  return api('/api/knowledge/profile', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

export async function addCommonPhrase(data) {
  return api('/api/knowledge/profile/phrases', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

export async function updateCommonPhrase(phraseId, data) {
  return api(`/api/knowledge/profile/phrases/${encodeURIComponent(phraseId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

export async function deleteCommonPhrase(phraseId) {
  return api(`/api/knowledge/profile/phrases/${encodeURIComponent(phraseId)}`, {
    method: 'DELETE',
  });
}

export async function resetLearnedStyle() {
  return api('/api/knowledge/profile/learned-style', {
    method: 'DELETE',
  });
}

/* ---------- 2. 联系人画像 ---------- */

export async function fetchKbContacts(opts = {}) {
  const params = new URLSearchParams();
  if (opts.keyword) params.set('keyword', opts.keyword);
  if (opts.source && opts.source !== 'all') params.set('source', opts.source);
  const data = await api('/api/knowledge/contacts?' + params.toString());
  return data.contacts || [];
}

export async function createKbContact(data) {
  return api('/api/knowledge/contacts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

export async function updateKbContact(id, data) {
  return api(`/api/knowledge/contacts/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

export async function toggleKbContactLock(id, locked) {
  return api(`/api/knowledge/contacts/${id}/lock`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ locked: !!locked }),
  });
}

export async function deleteKbContact(id) {
  return api(`/api/knowledge/contacts/${id}`, { method: 'DELETE' });
}

/* ---------- 3. 事项与主题脉络 ---------- */

export async function fetchKbTopics(opts = {}) {
  const params = new URLSearchParams();
  if (opts.status && opts.status !== 'all') params.set('status', opts.status);
  if (opts.keyword) params.set('keyword', opts.keyword);
  const data = await api('/api/knowledge/topics?' + params.toString());
  return data.topics || [];
}

export async function createKbTopic(data) {
  return api('/api/knowledge/topics', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

export async function updateKbTopic(id, data) {
  return api(`/api/knowledge/topics/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

export async function toggleKbTopicLock(id, locked) {
  return api(`/api/knowledge/topics/${id}/lock`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ locked: !!locked }),
  });
}

export async function deleteKbTopic(id) {
  return api(`/api/knowledge/topics/${id}`, { method: 'DELETE' });
}

/* ---------- 4. 参考资料与文档 ---------- */

export async function fetchKbDocuments(opts = {}) {
  const params = new URLSearchParams();
  if (opts.docType && opts.docType !== 'all') params.set('docType', opts.docType);
  if (opts.keyword) params.set('keyword', opts.keyword);
  const data = await api('/api/knowledge/documents?' + params.toString());
  return data.documents || [];
}

export async function fetchKbDocument(id) {
  const data = await api(`/api/knowledge/documents/${id}`);
  return data.document;
}

export async function createKbDocument(data) {
  return api('/api/knowledge/documents', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

export async function uploadKbDocument(file, extra = {}) {
  const formData = new FormData();
  formData.append('file', file);
  if (extra.title) formData.append('title', extra.title);
  if (extra.tags) formData.append('tags', extra.tags);
  return api('/api/knowledge/documents/upload', {
    method: 'POST',
    body: formData,
  });
}

export async function fetchParseableEmailAttachments(keyword = '') {
  const params = new URLSearchParams();
  if (keyword) params.set('keyword', keyword);
  const data = await api('/api/knowledge/email-attachments?' + params.toString());
  return data.attachments || [];
}

export async function ingestEmailAttachment(emailId, attIndex) {
  return api('/api/knowledge/documents/from-email-attachment', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ emailId, attIndex }),
  });
}

export async function updateKbDocument(id, data) {
  return api(`/api/knowledge/documents/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

export async function deleteKbDocument(id) {
  return api(`/api/knowledge/documents/${id}`, { method: 'DELETE' });
}

/* ---------- 5. AI 学习动态（溯源与回滚） ---------- */

export async function fetchKbActivity(opts = {}) {
  const params = new URLSearchParams();
  if (opts.page) params.set('page', String(opts.page));
  if (opts.pageSize) params.set('pageSize', String(opts.pageSize));
  if (opts.targetType && opts.targetType !== 'all') params.set('targetType', opts.targetType);
  if (opts.sourceType && opts.sourceType !== 'all') params.set('sourceType', opts.sourceType);
  if (opts.targetId) params.set('targetId', String(opts.targetId));
  return api('/api/knowledge/activity?' + params.toString());
}

export async function revertKbActivity(id) {
  return api(`/api/knowledge/activity/${id}/revert`, {
    method: 'POST',
  });
}
