/**
 * 就是“叠盘子”的栈（后放上去的最先拿走，LIFO）。
 *
 * 在项目里干了 4 件实在事：
 * 1. 检查邮件 HTML 模板的标签有没有少写闭合、写反或多余（只给警告提示，不拦着你保存）；
 * 2. 把 AI 改过的知识库记录叠起来，最新改的那条永远在最上面，方便按顺序往回撤销；
 * 3. 帮文档大纲树找每个标题的“上一级父标题”；
 * 4. 帮知识图谱做不靠递归的深度搜索（不怕层级太深爆栈）。
 */

const { mergeSort } = require('./sort');

class Stack {
  constructor() {
    this._items = [];
  }

  get size() {
    return this._items.length;
  }

  isEmpty() {
    return this._items.length === 0;
  }

  push(value) {
    this._items.push(value);
    return this._items.length;
  }

  pop() {
    if (this._items.length === 0) return undefined;
    return this._items.pop();
  }

  peek() {
    if (this._items.length === 0) return undefined;
    return this._items[this._items.length - 1];
  }

  /**
   * 返回从栈底到栈顶的浅拷贝
   */
  toArray() {
    return this._items.slice();
  }

  clear() {
    this._items.length = 0;
  }
}

// HTML 空元素（无需闭合标签）
const VOID_HTML_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

// 原始内容标签（内部文本不作为子 HTML 标签解析）
const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title']);

/**
 * 基于显式栈校验 HTML 标签配对情况（提示型校验，不阻塞保存）
 * @param {string} html
 * @returns {{ valid: boolean, warnings: Array<{ type: string, tag: string, expected?: string, position: number, message: string }> }}
 */
function validateHtmlTags(html) {
  const warnings = [];
  if (!html || typeof html !== 'string') {
    return { valid: true, warnings };
  }

  const stack = new Stack();
  const len = html.length;
  let i = 0;

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;

    // 跳过 HTML 注释 <!-- ... -->
    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4);
      i = endComment === -1 ? len : endComment + 3;
      continue;
    }

    // 跳过 <!DOCTYPE ...> 或声明 / 处理指令 <? ... ?>
    const nextChar = html[lt + 1];
    if (nextChar === '!' || nextChar === '?') {
      const gtDecl = html.indexOf('>', lt + 2);
      i = gtDecl === -1 ? len : gtDecl + 1;
      continue;
    }

    // 解析标签（考虑引号内可能包含 '>'）
    const tagMatch = html.slice(lt).match(/^<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)(?:\s+(?:"[^"]*"|'[^']*'|[^'">])*)?(\/?)\s*>/);
    if (!tagMatch) {
      i = lt + 1;
      continue;
    }

    const [full, slash, rawTagName, selfClose] = tagMatch;
    const tag = rawTagName.toLowerCase();
    const isClosing = slash === '/';
    const isSelfClosing = selfClose === '/' || VOID_HTML_TAGS.has(tag);
    i = lt + full.length;

    if (isClosing) {
      if (VOID_HTML_TAGS.has(tag)) {
        continue;
      }
      if (stack.isEmpty()) {
        warnings.push({
          type: 'unmatched_close',
          tag,
          position: lt,
          message: `存在多余的闭合标签 </${tag}>`,
        });
        continue;
      }

      const top = stack.peek();
      if (top.tag === tag) {
        stack.pop();
      } else {
        // 向下查找是否存在匹配的开标签，定位漏闭的中间标签
        const snapshot = stack.toArray();
        let foundIdx = -1;
        for (let idx = snapshot.length - 1; idx >= 0; idx--) {
          if (snapshot[idx].tag === tag) {
            foundIdx = idx;
            break;
          }
        }
        if (foundIdx !== -1) {
          while (stack.size > foundIdx + 1) {
            const unclosed = stack.pop();
            warnings.push({
              type: 'unclosed',
              tag: unclosed.tag,
              expected: `</${unclosed.tag}>`,
              position: unclosed.position,
              message: `标签 <${unclosed.tag}> 未正确闭合（在 </${tag}> 前缺失）`,
            });
          }
          stack.pop();
        } else {
          warnings.push({
            type: 'mismatched',
            tag,
            expected: top.tag,
            position: lt,
            message: `闭合标签 </${tag}> 与当前打开的 <${top.tag}> 不匹配`,
          });
        }
      }
      continue;
    }

    if (isSelfClosing) {
      continue;
    }

    // 原始内容标签直接跳到对应闭合标签
    if (RAW_TEXT_TAGS.has(tag)) {
      const closeRe = new RegExp(`</${tag}\\s*>`, 'i');
      const rest = html.slice(i);
      const closeMatch = closeRe.exec(rest);
      if (closeMatch) {
        i += closeMatch.index + closeMatch[0].length;
        continue;
      }
      // 未找到闭合标签时压栈，由结尾统一报告 unclosed
      stack.push({ tag, position: lt });
      i = len;
      break;
    }

    stack.push({ tag, position: lt });
  }

  while (!stack.isEmpty()) {
    const unclosed = stack.pop();
    warnings.push({
      type: 'unclosed',
      tag: unclosed.tag,
      expected: `</${unclosed.tag}>`,
      position: unclosed.position,
      message: `标签 <${unclosed.tag}> 未闭合`,
    });
  }

  return {
    valid: warnings.length === 0,
    warnings,
  };
}

/**
 * 将未撤销的变更日志构建为 LIFO 撤销栈（最新变更位于栈顶）
 * @param {Array<object>} logs
 * @returns {Stack}
 */
function buildUndoStack(logs) {
  const stack = new Stack();
  if (!Array.isArray(logs) || logs.length === 0) return stack;

  const revertible = mergeSort(
    logs.filter((log) => log && !log.reverted),
    (a, b) => {
      const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
      const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
      if (ta !== tb) return ta - tb; // 从旧到新压栈，最新位于栈顶
      return (Number(a.id) || 0) - (Number(b.id) || 0);
    }
  );

  for (const item of revertible) {
    stack.push(item);
  }
  return stack;
}

module.exports = {
  Stack,
  VOID_HTML_TAGS,
  validateHtmlTags,
  buildUndoStack,
};
