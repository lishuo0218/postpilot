/**
 * 就是专门给 utils/ds/ 那套数据结构写的“体检脚本”（纯内存跑，不用连数据库）。
 * 运行 node --test tests/ds.test.js 就能一键检查：链表淘汰、队列顺序、栈和 HTML 检查、
 * 撤销栈、二分查找、小顶堆/归并排序、两棵树、还有图的搜索和连通分组是不是全都写对了。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DoublyLinkedList,
  LRUCache,
  FifoQueue,
  Stack,
  validateHtmlTags,
  buildUndoStack,
  binarySearch,
  lowerBound,
  upperBound,
  findRangeByTimestamp,
  MinHeap,
  mergeSort,
  topK,
  buildMarkdownOutlineTree,
  flattenOutlineTree,
  normalizeEmailSubject,
  buildEmailThreadTree,
  buildKnowledgeGraph,
} = require('../apps/server/src/utils/ds');

// ====== 1. 双向链表 & LRU 缓存 ======

test('DoublyLinkedList 支持头插、移动至头部与尾淘汰', () => {
  const list = new DoublyLinkedList();
  const n1 = { key: 'a', value: 1, prev: null, next: null };
  const n2 = { key: 'b', value: 2, prev: null, next: null };
  const n3 = { key: 'c', value: 3, prev: null, next: null };
  list.addToFront(n1);
  list.addToFront(n2);
  list.addToFront(n3);
  assert.deepEqual(list.toArray().map((n) => n.key), ['c', 'b', 'a']);

  list.moveToFront(n1);
  assert.deepEqual(list.toArray().map((n) => n.key), ['a', 'c', 'b']);

  const last = list.removeLast();
  assert.equal(last.key, 'b');
  assert.equal(list.length, 2);
});

test('LRUCache 正确维护最近访问顺序并在超容量时淘汰最久未用项', () => {
  assert.throws(() => new LRUCache(0), RangeError);

  const cache = new LRUCache(3);
  cache.set('m1', '邮件1');
  cache.set('m2', '邮件2');
  cache.set('m3', '邮件3');

  // peek 不改变顺序
  assert.equal(cache.peek('m1'), '邮件1');
  assert.deepEqual(cache.entriesMostRecent().map((x) => x.key), ['m3', 'm2', 'm1']);

  // get 将 m1 提升至链表头
  assert.equal(cache.get('m1'), '邮件1');
  assert.deepEqual(cache.entriesMostRecent().map((x) => x.key), ['m1', 'm3', 'm2']);

  // 超容量淘汰尾部 m2
  const { evicted } = cache.set('m4', '邮件4');
  assert.equal(evicted.key, 'm2');
  assert.equal(cache.has('m2'), false);
  assert.equal(cache.size, 3);
  assert.deepEqual(cache.entriesMostRecent().map((x) => x.key), ['m4', 'm1', 'm3']);

  assert.equal(cache.delete('m1'), true);
  assert.equal(cache.delete('missing'), false);
  assert.equal(cache.size, 2);
});

// ====== 2. 链式 FIFO 队列 ======

test('FifoQueue 严格遵循先进先出且支持交替入队出队', () => {
  const q = new FifoQueue();
  assert.equal(q.isEmpty(), true);
  assert.equal(q.dequeue(), undefined);

  q.enqueue('t1');
  q.enqueue('t2');
  q.enqueue('t3');
  assert.equal(q.size, 3);
  assert.equal(q.peek(), 't1');
  assert.deepEqual(q.toArray(2), ['t1', 't2']);

  assert.equal(q.dequeue(), 't1');
  q.enqueue('t4');
  assert.deepEqual(q.toArray(), ['t2', 't3', 't4']);
  assert.equal(q.dequeue(), 't2');
  assert.equal(q.dequeue(), 't3');
  assert.equal(q.dequeue(), 't4');
  assert.equal(q.isEmpty(), true);
  assert.equal(q.tail, null);
});

// ====== 3. 栈 & HTML 标签校验 & 撤销栈 ======

test('Stack 满足 LIFO 语义', () => {
  const s = new Stack();
  assert.equal(s.pop(), undefined);
  s.push(10);
  s.push(20);
  assert.equal(s.peek(), 20);
  assert.equal(s.pop(), 20);
  assert.equal(s.pop(), 10);
  assert.equal(s.isEmpty(), true);
});

test('validateHtmlTags 正确放行合法邮件模板并报告未闭合/错配标签', () => {
  const ok = validateHtmlTags(
    '<!DOCTYPE html><!-- 注释 <div> --><html><body><div title="a > b"><p>你好<br><img src="x.png" /></p></div><style>.a > .b {}</style></body></html>'
  );
  assert.equal(ok.valid, true);
  assert.equal(ok.warnings.length, 0);

  const unclosed = validateHtmlTags('<div><p>正文</div>');
  assert.equal(unclosed.valid, false);
  assert.equal(unclosed.warnings[0].type, 'unclosed');
  assert.equal(unclosed.warnings[0].tag, 'p');

  const extra = validateHtmlTags('<p>ok</p></span>');
  assert.equal(extra.valid, false);
  assert.equal(extra.warnings[0].type, 'unmatched_close');
  assert.equal(extra.warnings[0].tag, 'span');

  const mismatch = validateHtmlTags('<div><span>test</div></span>');
  assert.equal(mismatch.valid, false);
  assert.equal(mismatch.warnings.some((w) => w.tag === 'span'), true);
});

test('buildUndoStack 过滤已撤销项并将最新可撤销变更放在栈顶', () => {
  const stack = buildUndoStack([
    { id: 1, created_at: '2026-12-01T08:00:00Z', reverted: false },
    { id: 2, created_at: '2026-12-02T08:00:00Z', reverted: true },
    { id: 3, created_at: '2026-12-03T08:00:00Z', reverted: false },
    { id: 4, created_at: '2026-12-03T08:00:00Z', reverted: false },
  ]);
  assert.equal(stack.size, 3);
  assert.equal(stack.pop().id, 4);
  assert.equal(stack.pop().id, 3);
  assert.equal(stack.pop().id, 1);
});

// ====== 4. 二分查找 ======

test('binarySearch / lowerBound / upperBound / findRangeByTimestamp 正确定位', () => {
  const arr = [1, 3, 5, 5, 5, 9, 12];
  assert.equal(binarySearch(arr, 9), 5);
  assert.equal(binarySearch(arr, 7), -1);
  assert.equal(lowerBound(arr, 5), 2);
  assert.equal(upperBound(arr, 5), 5);

  const logs = [
    { id: 1, ts: 100 },
    { id: 2, ts: 200 },
    { id: 3, ts: 200 },
    { id: 4, ts: 350 },
    { id: 5, ts: 500 },
  ];
  const ranged = findRangeByTimestamp(logs, 200, 350, (x) => x.ts);
  assert.deepEqual(ranged.map((x) => x.id), [2, 3, 4]);
  assert.deepEqual(findRangeByTimestamp(logs, 600, 700, (x) => x.ts), []);
  assert.deepEqual(findRangeByTimestamp(logs, 400, 100, (x) => x.ts), []);
});

// ====== 5. 小顶堆 / Top-K / 稳定归并排序 ======

test('MinHeap 维护最小堆顶性质', () => {
  const heap = new MinHeap();
  [42, 7, 19, 3, 25, 7].forEach((v) => heap.push(v));
  const out = [];
  while (!heap.isEmpty()) out.push(heap.pop());
  assert.deepEqual(out, [3, 7, 7, 19, 25, 42]);
});

test('mergeSort 保证稳定性且不修改原数组', () => {
  const src = [
    { id: 'a', score: 3 },
    { id: 'b', score: 1 },
    { id: 'c', score: 3 },
    { id: 'd', score: 2 },
    { id: 'e', score: 1 },
  ];
  const sorted = mergeSort(src, (x, y) => x.score - y.score);
  assert.deepEqual(sorted.map((x) => x.id), ['b', 'e', 'd', 'a', 'c']);
  assert.deepEqual(src.map((x) => x.id), ['a', 'b', 'c', 'd', 'e']);
});

test('topK 返回降序前 K 项并在等分时保持先出现者优先', () => {
  const items = [
    { id: 'a', score: 2.1 },
    { id: 'b', score: 5.0 },
    { id: 'c', score: 3.4 },
    { id: 'd', score: 5.0 },
    { id: 'e', score: 1.0 },
    { id: 'f', score: 4.2 },
  ];
  assert.deepEqual(topK(items, 3, (x, y) => x.score - y.score).map((x) => x.id), ['b', 'd', 'f']);
  assert.deepEqual(topK(items, 0, (x, y) => x.score - y.score), []);
  assert.equal(topK(items, 99, (x, y) => x.score - y.score).length, 6);
});

// ====== 6. 多叉树：Markdown 大纲树 & 邮件主题会话树 ======

test('buildMarkdownOutlineTree 跳过代码块并汇总子树标题数量', () => {
  const md = [
    '# 第一章',
    '## 1.1 背景',
    '```bash',
    '# 这不是标题',
    '```',
    '### 1.1.1 细节',
    '## 1.2 目标',
    '# 第二章',
    '### 跳级子节点',
  ].join('\n');

  const tree = buildMarkdownOutlineTree(md);
  assert.equal(tree.length, 2);
  assert.equal(tree[0].title, '第一章');
  assert.equal(tree[0].subtreeCount, 3);
  assert.equal(tree[0].children[0].children[0].title, '1.1.1 细节');
  assert.equal(tree[1].subtreeCount, 1);

  const flat = flattenOutlineTree(tree);
  assert.deepEqual(flat.map((n) => `${n.depth}:${n.title}`), [
    '0:第一章',
    '1:1.1 背景',
    '2:1.1.1 细节',
    '1:1.2 目标',
    '0:第二章',
    '1:跳级子节点',
  ]);
});

test('buildEmailThreadTree 按归一化主题聚合会话并按最新时间降序', () => {
  assert.equal(normalizeEmailSubject('Re: 回复：Fwd: 周五工作坊议程'), '周五工作坊议程');
  const threads = buildEmailThreadTree([
    { id: 1, subject: '工作坊议程', from_email: 'a@example.com', received_at: '2026-12-20T09:00:00Z', is_read: 1 },
    { id: 2, subject: 'Re: 工作坊议程', from_email: 'b@example.com', received_at: '2026-12-20T10:00:00Z', is_read: 0 },
    { id: 3, subject: '回复: Re: 工作坊议程', from_email: 'a@example.com', received_at: '2026-12-20T11:00:00Z', is_read: 0 },
    { id: 4, subject: '季度总结', from_email: 'c@example.com', received_at: '2026-12-21T08:00:00Z', is_read: 1 },
  ]);

  assert.equal(threads.length, 2);
  assert.equal(threads[0].subject, '季度总结');
  assert.equal(threads[1].subject, '工作坊议程');
  assert.equal(threads[1].count, 3);
  assert.equal(threads[1].unreadCount, 2);
  assert.equal(threads[1].root.id, 1);
  assert.equal(threads[1].root.children[0].id, 2);
  assert.equal(threads[1].root.children[0].children[0].id, 3);
});

// ====== 7. 邻接表图：BFS 多跳/最短路径 + 非递归 DFS 连通分量 ======

test('KnowledgeGraph 支持 BFS 多跳查询、最短路径与连通分量划分', () => {
  const graph = buildKnowledgeGraph({
    contacts: [
      { id: 1, email: 'alice@example.com', name: 'Alice' },
      { id: 2, email: 'bob@example.com', name: 'Bob' },
      { id: 3, email: 'carol@example.com', name: 'Carol' },
    ],
    topics: [
      { id: 10, title: '课程设计', status: 'active', related_emails: ['alice@example.com', 'bob@example.com'], tags: ['ds'] },
      { id: 11, title: '团建', status: 'pending', related_emails: ['carol@example.com'], tags: ['fun'] },
    ],
    documents: [
      { id: 20, title: '实验报告草稿', doc_type: 'note', tags: ['ds'], summary: '请抄送 alice@example.com' },
    ],
  });

  const json = graph.toJSON();
  assert.equal(json.stats.nodeCount, 6);
  assert.equal(json.stats.componentCount, 2);
  assert.equal(json.components[0].length, 4);
  assert.equal(json.components[1].length, 2);

  const path = graph.shortestPath('contact:bob@example.com', 'document:20');
  assert.deepEqual(path, ['contact:bob@example.com', 'topic:10', 'document:20']);
  assert.equal(graph.shortestPath('contact:bob@example.com', 'contact:carol@example.com'), null);

  const bfs = graph.bfsNeighbors('contact:bob@example.com', 2);
  assert.equal(bfs.found, true);
  assert.deepEqual(bfs.layers[1], ['topic:10']);
  assert.equal(bfs.layers[2].includes('contact:alice@example.com'), true);
  assert.equal(bfs.layers[2].includes('document:20'), true);
});
