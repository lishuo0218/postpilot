/**
 * 多叉树结构及其业务应用
 *
 * 1. Markdown 文档标题大纲树（复用 Stack 建树 + DFS 后序汇总子树节点数 + DFS 前序展平目录）
 * 2. 邮件主题归一化会话树（零改表方案，复用 mergeSort 按时间稳定排序后构建线程树；
 *    注：若后续在 inbox_emails 增加 In-Reply-To / References 头字段，可升级为精确引用链挂载）
 */

const { Stack } = require('./stack');
const { mergeSort } = require('./sort');

class TreeNode {
  constructor(data) {
    this.data = data;
    this.children = [];
  }
}

/**
 * 利用显式栈构建 Markdown 标题多叉树（支持 h1~h6，自动忽略代码块内 # 注释）
 * @param {string} text
 * @returns {Array<{ level: number, title: string, line: number, subtreeCount: number, children: Array }>}
 */
function buildMarkdownOutlineTree(text) {
  if (!text || typeof text !== 'string') return [];

  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const roots = [];
  const stack = new Stack();
  let inFence = false;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    const trimmed = line.trim();

    if (/^(`{3,}|~{3,})/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const match = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (!match) continue;

    const level = match[1].length;
    const title = match[2].trim();
    if (!title) continue;

    const node = {
      level,
      title,
      line: lineIdx + 1,
      subtreeCount: 0,
      children: [],
    };

    // 弹出所有层级 >= 当前标题的节点，栈顶即为最近的合法父标题
    while (!stack.isEmpty() && stack.peek().level >= level) {
      stack.pop();
    }

    if (stack.isEmpty()) {
      roots.push(node);
    } else {
      stack.peek().children.push(node);
    }
    stack.push(node);
  }

  // DFS 后序遍历汇总每个节点的后代标题总数
  function accumulateSubtree(node) {
    let count = 0;
    for (const child of node.children) {
      count += 1 + accumulateSubtree(child);
    }
    node.subtreeCount = count;
    return count;
  }
  roots.forEach(accumulateSubtree);

  return roots;
}

/**
 * DFS 前序遍历大纲树，展平为带深度的目录数组
 */
function flattenOutlineTree(roots) {
  const out = [];
  function dfs(nodes, depth) {
    for (const node of nodes) {
      out.push({
        level: node.level,
        depth,
        title: node.title,
        line: node.line,
        subtreeCount: node.subtreeCount,
      });
      if (node.children && node.children.length > 0) {
        dfs(node.children, depth + 1);
      }
    }
  }
  if (Array.isArray(roots)) dfs(roots, 0);
  return out;
}

/**
 * 归一化邮件主题：剥离重复的 Re: / Fwd: / 回复: / 转发: 等前缀
 */
function normalizeEmailSubject(subject) {
  let s = String(subject || '').trim();
  const prefixRe = /^(?:(?:re|fwd|fw|回复|答复|转发|转寄)\s*[:：]\s*)+/i;
  while (prefixRe.test(s)) {
    s = s.replace(prefixRe, '').trim();
  }
  return s || '(无主题)';
}

function isReplySubject(subject) {
  return /^(?:re|回复|答复)\s*[:：]/i.test(String(subject || '').trim());
}

function getEmailTimeMs(email) {
  if (!email || !email.received_at) return 0;
  const ms = new Date(email.received_at).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * 按归一化主题将邮件列表组织为会话多叉树
 * 返回按最新活动时间降序排列的会话数组
 * @param {Array<object>} emails
 * @returns {Array<{ threadKey: string, subject: string, count: number, unreadCount: number, latestAt: any, root: object }>}
 */
function buildEmailThreadTree(emails) {
  if (!Array.isArray(emails) || emails.length === 0) return [];

  const groups = new Map();
  for (const email of emails) {
    const rawSubject = String(email.subject || '').trim() || '(无主题)';
    const key = normalizeEmailSubject(rawSubject).toLowerCase();
    if (!groups.has(key)) {
      groups.set(key, { displaySubject: normalizeEmailSubject(rawSubject), items: [] });
    }
    groups.get(key).items.push(email);
  }

  const threads = [];
  for (const [threadKey, group] of groups) {
    // 复用稳定归并排序：组内按时间升序，时间相同时按 id 升序
    const sorted = mergeSort(group.items, (a, b) => {
      const diff = getEmailTimeMs(a) - getEmailTimeMs(b);
      if (diff !== 0) return diff;
      return (Number(a.id) || 0) - (Number(b.id) || 0);
    });

    const wrap = (e) => ({
      id: e.id,
      subject: e.subject || '(无主题)',
      from_email: e.from_email || '',
      from_name: e.from_name || '',
      received_at: e.received_at || null,
      is_read: e.is_read ? 1 : 0,
      hasAttachments: !!e.hasAttachments,
      children: [],
    });

    const rootNode = wrap(sorted[0]);
    let lastNode = rootNode;

    for (let i = 1; i < sorted.length; i++) {
      const cur = sorted[i];
      const curNode = wrap(cur);
      const isReply = isReplySubject(cur.subject);
      // 回复类邮件优先挂在上一封邮件下形成往来链路；非回复的同主题新邮件挂在根节点下
      if (isReply) {
        lastNode.children.push(curNode);
      } else {
        rootNode.children.push(curNode);
      }
      lastNode = curNode;
    }

    const unreadCount = sorted.reduce((acc, e) => acc + (e.is_read ? 0 : 1), 0);
    const latestEmail = sorted[sorted.length - 1];
    threads.push({
      threadKey,
      subject: group.displaySubject,
      count: sorted.length,
      unreadCount,
      latestAt: latestEmail.received_at || null,
      latestMs: getEmailTimeMs(latestEmail),
      root: rootNode,
    });
  }

  // 会话列表按最新活动时间降序排列
  return mergeSort(threads, (a, b) => b.latestMs - a.latestMs).map(({ latestMs, ...rest }) => rest);
}

module.exports = {
  TreeNode,
  buildMarkdownOutlineTree,
  flattenOutlineTree,
  normalizeEmailSubject,
  buildEmailThreadTree,
};
