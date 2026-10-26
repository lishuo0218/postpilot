/**
 * 邮件 HTML 文档构造（统一入口）
 *
 * 渲染策略：完全忠于浏览器直接打开的效果。
 * - 若 HTML 是完整文档（含 <!DOCTYPE> 或 <html>）：原样返回，不注入任何样式
 * - 若 HTML 是片段：用最小包装（仅基础排版，无 max-width / padding / 暗色背景）
 *
 * @param {string} bodyHtml 邮件 HTML
 * @param {Object} [options]
 * @param {boolean} [options.highlightVars=false] 是否高亮未替换的 {{var}}
 * @returns {string} 完整 HTML 文档字符串
 */
export function buildEmailDocument(bodyHtml, options = {}) {
  const { highlightVars = false } = options;

  if (!bodyHtml) {
    return '<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body></body></html>';
  }

  const html = highlightVars ? highlightVariables(bodyHtml) : bodyHtml;

  // 完整文档：原样返回，与浏览器直接打开一致
  if (isCompleteDocument(html)) {
    return html;
  }

  // 片段：最小包装，仅基础排版，无宽度限制、无额外 padding、无暗色背景
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
  html, body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: #1a1a1a;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
    font-size: 14px;
    line-height: 1.65;
    word-wrap: break-word;
    overflow-wrap: break-word;
  }
  img { max-width: 100%; height: auto; }
  table { max-width: 100%; border-collapse: collapse; }
</style>
</head>
<body>${html}</body>
</html>`;
}

/**
 * 判断 HTML 是否为完整文档（含 <!DOCTYPE> 或 <html> 开头）
 */
function isCompleteDocument(html) {
  const lower = html.trim().toLowerCase();
  // 容许开头有 BOM、空白、注释
  const stripped = lower.replace(/^<!--[\s\S]*?-->\s*/, '').trimStart();
  return stripped.startsWith('<!doctype') || stripped.startsWith('<html');
}

/**
 * 高亮模板中未替换的 {{var}}，便于在模板预览时识别变量位置
 */
function highlightVariables(html) {
  if (!html) return '';
  return html.replace(
    /\{\{\s*([^}]+?)\s*\}\}/g,
    (match, name) =>
      `<span style="display:inline-block;padding:1px 6px;margin:0 2px;border-radius:4px;background:#fce7d4;color:#b54a1f;font-weight:600;font-size:0.9em;border:1px dashed #d97a3f;">{{${name}}}</span>`
  );
}
