const path = require('path');

const MAX_ATTACHMENTS = 5;
const MAX_TOTAL_ATTACHMENT_BYTES = 5 * 1024 * 1024; // 5 MB（解码后）
const MAX_FILENAME_LENGTH = 180;
const CONTENT_TYPE_RE = /^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

function sanitizeFilename(raw) {
  if (typeof raw !== 'string') return '';
  const base = path.basename(raw.trim().replace(/\\/g, '/'));
  // 去掉控制字符、引号与路径分隔符，防止邮件头注入
  const cleaned = base.replace(/[\r\n\0-\x1f\x7f"\\/]/g, '').trim();
  if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.length > MAX_FILENAME_LENGTH) {
    return '';
  }
  return cleaned;
}

/**
 * 校验并规范化 Service API 传入的 attachments 数组（仅接受 Base64 内容）
 * 返回 { ok: true, attachments: Array<{ filename, content: Buffer, contentType }> } 或 { ok: false, error }
 */
function parseServiceAttachments(raw) {
  if (raw === undefined || raw === null) {
    return { ok: true, attachments: [] };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, error: 'attachments 必须为数组' };
  }
  if (raw.length > MAX_ATTACHMENTS) {
    return { ok: false, error: `附件数量不能超过 ${MAX_ATTACHMENTS} 个` };
  }

  let totalBytes = 0;
  const attachments = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: `第 ${i + 1} 个附件格式无效` };
    }
    const filename = sanitizeFilename(item.filename);
    if (!filename) {
      return { ok: false, error: `第 ${i + 1} 个附件文件名无效` };
    }
    const encoding = item.encoding === undefined ? 'base64' : String(item.encoding).toLowerCase();
    if (encoding !== 'base64') {
      return { ok: false, error: `第 ${i + 1} 个附件仅支持 base64 编码` };
    }
    if (typeof item.content !== 'string' || !item.content.trim()) {
      return { ok: false, error: `第 ${i + 1} 个附件内容不能为空` };
    }
    const compact = item.content.replace(/\s+/g, '');
    if (!compact || compact.length % 4 !== 0 || !BASE64_RE.test(compact)) {
      return { ok: false, error: `第 ${i + 1} 个附件不是有效的 Base64 内容` };
    }
    const buffer = Buffer.from(compact, 'base64');
    totalBytes += buffer.length;
    if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
      return { ok: false, error: '附件总大小不能超过 5MB' };
    }
    let contentType = 'application/octet-stream';
    if (item.contentType !== undefined && item.contentType !== null && item.contentType !== '') {
      const candidate = String(item.contentType).trim();
      if (candidate.length > 120 || !CONTENT_TYPE_RE.test(candidate)) {
        return { ok: false, error: `第 ${i + 1} 个附件 contentType 格式无效` };
      }
      contentType = candidate;
    }
    attachments.push({ filename, content: buffer, contentType });
  }

  return { ok: true, attachments };
}

module.exports = {
  MAX_ATTACHMENTS,
  MAX_TOTAL_ATTACHMENT_BYTES,
  sanitizeFilename,
  parseServiceAttachments
};
