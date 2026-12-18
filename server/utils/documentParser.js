/**
 * 文档解析与智能分块工具
 *
 * 支持：PDF / DOCX / XLSX / MD / TXT / CSV / JSON
 * 用于知识库上传文档及收件箱邮件附件的内容提取与切片检索
 */

const path = require('path');

const PARSEABLE_DOC_EXT_RE = /\.(pdf|docx|xlsx|md|txt|csv|json)$/i;
const MAX_EXTRACTED_CHARS = 60000;

/**
 * 判断文件名是否属于可解析文本/文档类型
 */
function isParseableAttachment(filename) {
  if (!filename) return false;
  return PARSEABLE_DOC_EXT_RE.test(String(filename).trim());
}

/**
 * 从二进制 Buffer 提取纯文本内容
 * @param {Buffer} buffer
 * @param {string} filename
 * @returns {Promise<{ text: string, ext: string }>}
 */
async function extractTextFromBuffer(buffer, filename) {
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('文件内容为空');
  }

  const ext = path.extname(String(filename || '')).toLowerCase();
  let text = '';

  if (ext === '.pdf') {
    const pdfParse = require('pdf-parse');
    const data = await pdfParse(buffer);
    text = (data && data.text) || '';
  } else if (ext === '.docx') {
    const mammoth = require('mammoth');
    const result = await mammoth.extractRawText({ buffer });
    text = (result && result.value) || '';
  } else if (ext === '.xlsx') {
    const XLSX = require('xlsx');
    const workbook = XLSX.read(buffer, { type: 'buffer' });
    const sheets = [];
    for (const sheetName of workbook.SheetNames || []) {
      const sheet = workbook.Sheets[sheetName];
      const csv = XLSX.utils.sheet_to_csv(sheet);
      if (csv && csv.trim()) {
        sheets.push(`[工作表: ${sheetName}]\n${csv.trim()}`);
      }
    }
    text = sheets.join('\n\n');
  } else if (['.md', '.txt', '.csv', '.json'].includes(ext) || !ext) {
    text = buffer.toString('utf8');
  } else {
    throw new Error(`暂不支持解析 ${ext} 格式文件，目前支持 PDF / DOCX / XLSX / MD / TXT / CSV / JSON`);
  }

  // 清理多余空行与控制字符
  text = String(text || '')
    .replace(/\u0000/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();

  if (!text) {
    throw new Error('未能从文档中提取到有效文本内容');
  }

  if (text.length > MAX_EXTRACTED_CHARS) {
    text = text.slice(0, MAX_EXTRACTED_CHARS) + '\n\n[...文档过长，已截断至前 60000 字]';
  }

  return { text, ext };
}

/**
 * 将长文本按段落/标题/句子边界智能切片，带前后重叠，便于精准片段检索
 * @param {string} text
 * @param {number} [maxChunkChars=800]
 * @param {number} [overlap=100]
 * @returns {Array<{ idx: number, heading: string, text: string }>}
 */
function chunkDocumentText(text, maxChunkChars = 800, overlap = 100) {
  const clean = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!clean) return [];

  if (clean.length <= maxChunkChars) {
    const firstLine = clean.split('\n')[0].trim();
    const heading = /^#{1,4}\s+/.test(firstLine) ? firstLine.replace(/^#{1,4}\s+/, '').slice(0, 60) : '';
    return [{ idx: 0, heading, text: clean }];
  }

  // 先按双换行切分段落
  const paragraphs = clean.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const chunks = [];
  let currentParts = [];
  let currentLen = 0;
  let currentHeading = '';

  const flushChunk = () => {
    if (currentParts.length === 0) return;
    const joined = currentParts.join('\n\n').trim();
    if (!joined) return;
    chunks.push({
      idx: chunks.length,
      heading: currentHeading,
      text: joined,
    });
  };

  for (const para of paragraphs) {
    const headingMatch = para.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch && headingMatch[2].length <= 80) {
      currentHeading = headingMatch[2].trim();
    }

    // 超长单段再按字符滑窗切分
    if (para.length > maxChunkChars) {
      if (currentParts.length > 0) {
        flushChunk();
        currentParts = [];
        currentLen = 0;
      }
      let offset = 0;
      while (offset < para.length) {
        let end = Math.min(para.length, offset + maxChunkChars);
        // 尽量在句号/换行处断开
        if (end < para.length) {
          const searchStart = Math.max(offset + Math.floor(maxChunkChars * 0.6), offset);
          const slice = para.slice(searchStart, end);
          const breakIdx = Math.max(slice.lastIndexOf('。'), slice.lastIndexOf('\n'), slice.lastIndexOf('. '));
          if (breakIdx !== -1) {
            end = searchStart + breakIdx + 1;
          }
        }
        const piece = para.slice(offset, end).trim();
        if (piece) {
          chunks.push({
            idx: chunks.length,
            heading: currentHeading,
            text: piece,
          });
        }
        if (end >= para.length) break;
        offset = Math.max(offset + 1, end - overlap);
      }
      continue;
    }

    if (currentLen + para.length + 2 > maxChunkChars && currentParts.length > 0) {
      flushChunk();
      // 保留最后一段作为轻微重叠上下文（若不超过 overlap * 2）
      const lastPara = currentParts[currentParts.length - 1];
      if (lastPara && lastPara.length <= overlap * 2) {
        currentParts = [lastPara, para];
        currentLen = lastPara.length + para.length + 2;
      } else {
        currentParts = [para];
        currentLen = para.length;
      }
    } else {
      currentParts.push(para);
      currentLen += para.length + 2;
    }
  }

  flushChunk();
  return chunks;
}

module.exports = {
  PARSEABLE_DOC_EXT_RE,
  MAX_EXTRACTED_CHARS,
  isParseableAttachment,
  extractTextFromBuffer,
  chunkDocumentText,
};
