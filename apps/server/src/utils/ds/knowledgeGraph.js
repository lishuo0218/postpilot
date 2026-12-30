/**
 * 邻接表实现的知识库关联图（可选加分项）
 *
 * 将联系人（contact）、事项脉络（topic）、参考资料（document）建模为无向关联图：
 * - contact:<email>  <-->  topic:<id>     （边：related_emails 包含该邮箱）
 * - contact:<email>  <-->  document:<id>  （边：文档标题/标签/正文提及该邮箱或来源邮件发件人）
 * - topic:<id>       <-->  document:<id>  （边：共享至少一个非空标签）
 *
 * 提供：
 * - BFS 多跳关联查询（复用 FifoQueue）
 * - BFS 最短关联路径（复用 FifoQueue）
 * - 非递归 DFS 连通分量划分（复用 Stack）
 */

const { FifoQueue } = require('./fifoQueue');
const { Stack } = require('./stack');
const { mergeSort } = require('./sort');

function safeParseArray(val) {
  if (Array.isArray(val)) return val;
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

class KnowledgeGraph {
  constructor() {
    this.nodes = new Map(); // nodeId -> { id, type, rawId, label, meta }
    this.adj = new Map();   // nodeId -> Array<{ to, relation }>
    this._edgeKeys = new Set();
    this.edges = [];        // { from, to, relation }
  }

  addNode(id, data) {
    if (!this.nodes.has(id)) {
      this.nodes.set(id, { id, ...data });
      this.adj.set(id, []);
    }
    return this.nodes.get(id);
  }

  addEdge(a, b, relation) {
    if (!a || !b || a === b) return;
    if (!this.nodes.has(a) || !this.nodes.has(b)) return;
    const key = a < b ? `${a}|${b}|${relation}` : `${b}|${a}|${relation}`;
    if (this._edgeKeys.has(key)) return;
    this._edgeKeys.add(key);

    this.adj.get(a).push({ to: b, relation });
    this.adj.get(b).push({ to: a, relation });
    this.edges.push({ from: a, to: b, relation });
  }

  /**
   * BFS 多跳关联查询（复用 FifoQueue）
   * @param {string} startId
   * @param {number} [maxDepth=2]
   */
  bfsNeighbors(startId, maxDepth = 2) {
    if (!this.nodes.has(startId)) {
      return { found: false, startId, nodes: [], layers: {} };
    }

    const visited = new Set([startId]);
    const queue = new FifoQueue();
    queue.enqueue({ id: startId, depth: 0 });

    const layers = {};
    const reached = [];

    while (!queue.isEmpty()) {
      const { id, depth } = queue.dequeue();
      if (depth > 0) {
        const node = this.nodes.get(id);
        reached.push({ ...node, depth });
        if (!layers[depth]) layers[depth] = [];
        layers[depth].push(id);
      }

      if (depth >= maxDepth) continue;
      const neighbors = this.adj.get(id) || [];
      for (const edge of neighbors) {
        if (!visited.has(edge.to)) {
          visited.add(edge.to);
          queue.enqueue({ id: edge.to, depth: depth + 1 });
        }
      }
    }

    return { found: true, startId, nodes: reached, layers };
  }

  /**
   * BFS 计算两个实体之间的最短关联路径（未连通返回 null）
   */
  shortestPath(fromId, toId) {
    if (!this.nodes.has(fromId) || !this.nodes.has(toId)) return null;
    if (fromId === toId) return [fromId];

    const visited = new Set([fromId]);
    const parent = new Map();
    const queue = new FifoQueue();
    queue.enqueue(fromId);

    while (!queue.isEmpty()) {
      const cur = queue.dequeue();
      for (const edge of this.adj.get(cur) || []) {
        if (visited.has(edge.to)) continue;
        visited.add(edge.to);
        parent.set(edge.to, cur);
        if (edge.to === toId) {
          const path = [toId];
          let step = toId;
          while (parent.has(step)) {
            step = parent.get(step);
            path.push(step);
          }
          path.reverse();
          return path;
        }
        queue.enqueue(edge.to);
      }
    }
    return null;
  }

  /**
   * 非递归 DFS 划分连通分量（复用 Stack）
   * @returns {Array<string[]>}
   */
  connectedComponents() {
    const visited = new Set();
    const components = [];

    for (const nodeId of this.nodes.keys()) {
      if (visited.has(nodeId)) continue;
      const stack = new Stack();
      const comp = [];
      stack.push(nodeId);
      visited.add(nodeId);

      while (!stack.isEmpty()) {
        const cur = stack.pop();
        comp.push(cur);
        for (const edge of this.adj.get(cur) || []) {
          if (!visited.has(edge.to)) {
            visited.add(edge.to);
            stack.push(edge.to);
          }
        }
      }
      components.push(comp);
    }

    return mergeSort(components, (a, b) => b.length - a.length);
  }

  toJSON() {
    const components = this.connectedComponents();
    return {
      nodes: Array.from(this.nodes.values()),
      edges: this.edges.slice(),
      components,
      stats: {
        nodeCount: this.nodes.size,
        edgeCount: this.edges.length,
        componentCount: components.length,
      },
    };
  }
}

/**
 * 由知识库表记录构建关联图
 * @param {{ contacts?: Array, topics?: Array, documents?: Array }} data
 * @returns {KnowledgeGraph}
 */
function buildKnowledgeGraph({ contacts = [], topics = [], documents = [] } = {}) {
  const graph = new KnowledgeGraph();
  const knownEmails = new Set();
  const tagToTopics = new Map();

  for (const c of contacts) {
    const email = String(c.email || '').trim().toLowerCase();
    if (!email) continue;
    knownEmails.add(email);
    graph.addNode(`contact:${email}`, {
      type: 'contact',
      rawId: c.id || null,
      label: c.name || email,
      email,
      company: c.company || null,
    });
  }

  for (const t of topics) {
    const topicNodeId = `topic:${t.id}`;
    const relatedEmails = safeParseArray(t.related_emails).map((e) => String(e).trim().toLowerCase()).filter(Boolean);
    const tags = safeParseArray(t.tags).map((x) => String(x).trim().toLowerCase()).filter(Boolean);

    graph.addNode(topicNodeId, {
      type: 'topic',
      rawId: t.id,
      label: t.title || `事项 #${t.id}`,
      status: t.status || 'active',
    });

    for (const email of relatedEmails) {
      if (!knownEmails.has(email)) {
        knownEmails.add(email);
        graph.addNode(`contact:${email}`, {
          type: 'contact',
          rawId: null,
          label: email,
          email,
        });
      }
      graph.addEdge(`contact:${email}`, topicNodeId, 'participates_in');
    }

    for (const tag of tags) {
      if (!tagToTopics.has(tag)) tagToTopics.set(tag, []);
      tagToTopics.get(tag).push(topicNodeId);
    }
  }

  for (const d of documents) {
    const docNodeId = `document:${d.id}`;
    const tags = safeParseArray(d.tags).map((x) => String(x).trim().toLowerCase()).filter(Boolean);

    graph.addNode(docNodeId, {
      type: 'document',
      rawId: d.id,
      label: d.title || `资料 #${d.id}`,
      docType: d.doc_type || 'note',
      sourceEmailId: d.source_email_id || null,
    });

    // 文档标签与事项标签重合则建边
    for (const tag of tags) {
      const matchedTopics = tagToTopics.get(tag);
      if (!matchedTopics) continue;
      for (const tId of matchedTopics) {
        graph.addEdge(tId, docNodeId, 'shared_tag');
      }
    }

    // 文档来源发件人邮箱或摘要/标题提及已知联系人邮箱则建边
    const haystack = [d.title || '', d.summary || '', d.source_from_email || '', tags.join(' ')].join(' ').toLowerCase();
    for (const email of knownEmails) {
      if (email && haystack.includes(email)) {
        graph.addEdge(`contact:${email}`, docNodeId, 'mentioned_in');
      }
    }
  }

  return graph;
}

module.exports = {
  KnowledgeGraph,
  buildKnowledgeGraph,
};
