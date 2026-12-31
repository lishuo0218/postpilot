/**
 * 就是整个 ds/ 数据结构文件夹的“总前台”。
 * 把链表/LRU、队列、栈、二分查找、堆/归并排序、树、图这些文件统一打包导出，
 * 外面其他业务代码想用哪个，直接从这里 require 一下就行，不用到处找路径。
 */

const { ListNode, DoublyLinkedList, LRUCache } = require('./lruCache');
const { QueueNode, FifoQueue } = require('./fifoQueue');
const { Stack, VOID_HTML_TAGS, validateHtmlTags, buildUndoStack } = require('./stack');
const { binarySearch, lowerBound, upperBound, findRangeByTimestamp } = require('./search');
const { MinHeap, mergeSort, topK } = require('./sort');
const {
  TreeNode,
  buildMarkdownOutlineTree,
  flattenOutlineTree,
  normalizeEmailSubject,
  buildEmailThreadTree,
} = require('./tree');
const { KnowledgeGraph, buildKnowledgeGraph } = require('./knowledgeGraph');

module.exports = {
  // 链表 + LRU 缓存
  ListNode,
  DoublyLinkedList,
  LRUCache,
  // 链式 FIFO 队列
  QueueNode,
  FifoQueue,
  // 顺序栈 + HTML 校验 + 撤销栈
  Stack,
  VOID_HTML_TAGS,
  validateHtmlTags,
  buildUndoStack,
  // 二分查找
  binarySearch,
  lowerBound,
  upperBound,
  findRangeByTimestamp,
  // 堆与归并排序
  MinHeap,
  mergeSort,
  topK,
  // 多叉树（文档大纲树 + 邮件主题会话树）
  TreeNode,
  buildMarkdownOutlineTree,
  flattenOutlineTree,
  normalizeEmailSubject,
  buildEmailThreadTree,
  // 邻接表图（BFS 多跳/最短路径 + 非递归 DFS 连通分量）
  KnowledgeGraph,
  buildKnowledgeGraph,
};
