/**
 * 从邮件 HTML 中剥离本站阅读追踪像素
 *
 * 打开「发送详情」/ 收件箱里由自己发出的邮件时，正文里仍带着发送时嵌入的
 * /api/email/track/<id> 像素。若浏览器直接加载它，就会把「后台预览」误记成
 * 「收件人已读」。因此所有预览类渲染都必须先剥离该像素。
 *
 * @param {string} html
 * @returns {string}
 */
export function stripTrackingPixels(html) {
  if (!html || typeof html !== 'string') return html;

  // <img src=".../api/email/track/xxx">
  let cleaned = html.replace(/<img\b[^>]*>/gi, (tag) =>
    tag.includes('/api/email/track/') ? '' : tag
  );

  // CSS 背景图形式：url(".../api/email/track/xxx")
  cleaned = cleaned.replace(/url\(\s*(['"]?)[^)]*\/api\/email\/track\/[^)]*\)/gi, 'none');

  return cleaned;
}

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

  // 预览不加载追踪像素，避免误统计阅读
  const source = stripTrackingPixels(bodyHtml);
  const html = highlightVars ? highlightVariables(source) : source;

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
