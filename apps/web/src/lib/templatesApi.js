/**
 * 邮件模板相关 API
 *
 * 对应后端路由：/api/templates
 * 注意：后端用驼峰 htmlContent，与其他接口下划线风格不同。
 */

import { api } from './api';

/**
 * 获取模板列表
 * @returns {Promise<Array>}
 */
export async function fetchTemplates() {
  const data = await api('/api/templates');
  return data.templates || [];
}

/**
 * 获取单个模板
 * @param {number} id 模板 ID
 * @returns {Promise<Object>}
 */
export async function fetchTemplate(id) {
  const data = await api(`/api/templates/${id}`);
  return data.template;
}

/**
 * 创建模板
 * @param {Object} data { name, subject?, htmlContent }
 */
export async function createTemplate(data) {
  return api('/api/templates', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

/**
 * 更新模板
 * @param {number} id 模板 ID
 * @param {Object} data { name, subject?, htmlContent }
 */
export async function updateTemplate(id, data) {
  return api(`/api/templates/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

/**
 * 删除模板
 * @param {number} id 模板 ID
 */
export async function deleteTemplate(id) {
  return api(`/api/templates/${id}`, { method: 'DELETE' });
}
