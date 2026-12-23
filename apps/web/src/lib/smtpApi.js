/**
 * SMTP 配置相关 API
 *
 * 对应后端路由：/api/smtp
 * 含企业微信推送配置（/api/smtp/wecom-push）
 */

import { api } from './api';

/* ---------- SMTP 配置 ---------- */

/**
 * 获取 SMTP 配置列表
 * @returns {Promise<Array>}
 */
export async function fetchSmtpConfigs() {
  const data = await api('/api/smtp');
  return data.configs || [];
}

/**
 * 创建 SMTP 配置
 * @param {Object} data { name, host, port, username, password, secure?, sender_name?, imap_host?, imap_port?, imap_secure? }
 */
export async function createSmtpConfig(data) {
  return api('/api/smtp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

/**
 * 更新 SMTP 配置
 * @param {number} id 配置 ID
 * @param {Object} data 同创建（password 可选，不传则保留原密码）
 */
export async function updateSmtpConfig(id, data) {
  return api(`/api/smtp/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

/**
 * 删除 SMTP 配置
 * @param {number} id 配置 ID
 */
export async function deleteSmtpConfig(id) {
  return api(`/api/smtp/${id}`, { method: 'DELETE' });
}

/**
 * 设为默认配置
 * @param {number} id 配置 ID
 */
export async function setDefaultSmtp(id) {
  return api(`/api/smtp/${id}/default`, { method: 'PUT' });
}

/**
 * 保存前测试收发连接（支持新建草稿或编辑中的配置）
 * @param {Object} data { config_id?, host, port, secure, username, password?, imap_host?, imap_port?, imap_secure? }
 * @returns {Promise<{ok: boolean, smtp: Object, imap: Object}>}
 */
export async function testDraftConnection(data) {
  return api('/api/smtp/test-draft', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

/**
 * 测试 SMTP 连接
 * @param {number} id 配置 ID
 */
export async function testSmtpConnection(id) {
  return api(`/api/smtp/test/${id}`, { method: 'POST' });
}

/**
 * 测试 IMAP 连接
 * @param {number} id 配置 ID
 */
export async function testImapConnection(id) {
  return api(`/api/smtp/test-imap/${id}`, { method: 'POST' });
}

/* ---------- 企业微信推送 ---------- */

/**
 * 获取企业微信推送配置
 * @returns {Promise<{settings: Object, wecom_ai_model: string|null}>}
 */
export async function fetchWecomPushSettings() {
  return api('/api/smtp/wecom-push/settings');
}

/**
 * 保存企业微信推送配置
 * @param {Object} data { wecom_push_enabled, wecom_corp_id?, wecom_agent_id?, wecom_corp_secret?, wecom_to_user?, wecom_ai_model?, wecom_message_mode? }
 */
export async function saveWecomPushSettings(data) {
  return api('/api/smtp/wecom-push/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

/**
 * 发送测试推送
 */
export async function testWecomPush() {
  return api('/api/smtp/wecom-push/test', { method: 'POST' });
}

export async function fetchFeishuPushSettings() {
  return api('/api/smtp/feishu-push/settings');
}

export async function saveFeishuPushSettings(data) {
  return api('/api/smtp/feishu-push/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

export async function testFeishuPush() {
  return api('/api/smtp/feishu-push/test', { method: 'POST' });
}

export async function fetchFeishuSsoStatus() {
  return api('/api/auth/feishu/status');
}

export async function unbindFeishuAccount() {
  return api('/api/auth/feishu/unbind', { method: 'POST' });
}
