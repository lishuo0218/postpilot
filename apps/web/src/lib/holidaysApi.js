/**
 * 节日祝福相关 API
 *
 * 对应后端路由：/api/holidays
 */

import { api } from './api';

/**
 * 获取所有节日列表（含用户配置）
 * @returns {Promise<Array>} 节日数组
 */
export async function fetchHolidays() {
  const data = await api('/api/holidays/list');
  return data.holidays || [];
}

/**
 * 更新节日配置
 * @param {string} key 节日标识
 * @param {Object} data { enabled, smtpConfigId, sendTime }
 */
export async function updateHolidayConfig(key, data) {
  return api(`/api/holidays/update/${key}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

/**
 * 获取排除列表
 * @param {string} key 节日标识
 * @returns {Promise<{ contacts: Array, groups: Array }>}
 */
export async function fetchHolidayExclusions(key) {
  return api(`/api/holidays/exclusions/${key}`);
}

/**
 * 更新排除列表
 * @param {string} key 节日标识
 * @param {Object} data { contactIds: number[], groupIds: number[] }
 */
export async function updateHolidayExclusions(key, data) {
  return api(`/api/holidays/exclusions/${key}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

/**
 * 手动发送节日祝福
 * @param {string} key 节日标识
 * @returns {Promise<{ message, sent, successCount?, failCount?, totalContacts? }>}
 */
export async function sendHolidayGreeting(key) {
  return api(`/api/holidays/send/${key}`, { method: 'POST' });
}

/**
 * 获取模板内容（返回 HTML 字符串）
 * @param {string} file 模板文件名
 * @returns {Promise<string|Object>}
 */
export async function fetchHolidayTemplate(file) {
  return api(`/api/holidays/template/${file}`);
}

/**
 * 获取发送记录
 * @param {Object} [opts]
 * @param {number} [opts.page] 页码
 * @param {number} [opts.pageSize] 每页数量
 * @returns {Promise<{ logs: Array, pagination: Object }>}
 */
export async function fetchHolidayLogs(opts = {}) {
  const params = new URLSearchParams();
  if (opts.page) params.set('page', opts.page);
  if (opts.pageSize) params.set('pageSize', opts.pageSize);
  return api('/api/holidays/logs?' + params.toString());
}
