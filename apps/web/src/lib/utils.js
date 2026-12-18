/**
 * 通用工具函数
 */

/**
 * 验证邮箱格式
 * @param {string} email
 * @returns {boolean}
 */
export function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

/**
 * 格式化文件大小
 * @param {number} bytes
 * @returns {string}
 */
export function formatFileSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

/**
 * HTML 转义
 * @param {string} str
 * @returns {string}
 */
export function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 防抖
 * @param {Function} fn
 * @param {number} delay
 * @returns {Function}
 */
export function debounce(fn, delay = 300) {
  let timer = null;
  return function (...args) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), delay);
  };
}

/**
 * 替换模板变量
 * 将 {{varName}} 替换为对应的值
 * @param {string} template 模板 HTML
 * @param {Object} variables 变量键值对
 * @returns {string}
 */
export function replaceTemplateVariables(template, variables) {
  if (!template) return '';
  let result = template;
  for (const [key, value] of Object.entries(variables)) {
    // 替换 {{varName}} 和 {{ varName }} 两种格式
    const regex = new RegExp('\\{\\{\\s*' + key + '\\s*\\}\\}', 'g');
    result = result.replace(regex, value || '');
  }
  return result;
}

/**
 * 从可能包含名称的字符串中提取邮箱地址
 * @param {string} str
 * @returns {string}
 */
export function extractEmail(str) {
  const match = str.match(/<([^>]+)>/);
  return match ? match[1].trim() : str.trim();
}
