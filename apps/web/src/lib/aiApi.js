/**
 * AI 配置相关 API
 *
 * 对应后端路由：/api/ai/config
 * 管理用户的大模型 API Key、API 地址、模型名等配置
 */

import { api } from './api';

/**
 * 获取 AI 配置
 * @returns {Promise<{configured: boolean, config?: {id, api_base_url, model, created_at, updated_at}}>}
 */
export async function fetchAiConfig() {
  return api('/api/ai/config');
}

/**
 * 保存 AI 配置（新增或更新）
 * @param {Object} data { api_key?, api_base_url, model }
 * @returns {Promise<Object>}
 */
export async function saveAiConfig(data) {
  return api('/api/ai/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

/**
 * 删除 AI 配置
 * @returns {Promise<Object>}
 */
export async function deleteAiConfig() {
  return api('/api/ai/config', { method: 'DELETE' });
}

/**
 * 测试 AI 连接
 * @param {Object} data { api_key?, api_base_url, model }
 * @returns {Promise<Object>} { success, message }
 */
export async function testAiConnection(data) {
  return api('/api/ai/config/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

/**
 * 预设服务商配置
 * 供前端快捷选择，点击后自动填入 base_url 和推荐模型
 */
export const AI_PRESETS = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    api_base_url: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    description: '深度求索，性价比高',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    api_base_url: 'https://api.openai.com',
    model: 'gpt-4o-mini',
    description: 'OpenAI 官方接口',
  },
  {
    id: 'qwen',
    name: '通义千问',
    api_base_url: 'https://dashscope.aliyuncs.com/compatible-mode',
    model: 'qwen-plus',
    description: '阿里云通义千问',
  },
  {
    id: 'zhipu',
    name: '智谱 AI',
    api_base_url: 'https://open.bigmodel.cn/api/paas',
    model: 'glm-4-flash',
    description: '智谱 GLM 系列',
  },
  {
    id: 'moonshot',
    name: '月之暗面',
    api_base_url: 'https://api.moonshot.cn',
    model: 'moonshot-v1-8k',
    description: 'Kimi 系列',
  },
  {
    id: 'custom',
    name: '自定义',
    api_base_url: '',
    model: '',
    description: '手动填写接口地址和模型',
  },
];
