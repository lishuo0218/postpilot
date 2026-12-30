/**
 * 基于单链表节点的 FIFO 先进先出队列（enqueue / dequeue 均为 O(1)）
 *
 * 用于：
 * 1. 知识库增量学习单用户串行任务调度（knowledgeLearner.js）
 * 2. 知识关联图 BFS 广度优先遍历（knowledgeGraph.js）
 */

class QueueNode {
  constructor(value) {
    this.value = value;
    this.next = null;
  }
}

class FifoQueue {
  constructor() {
    this.head = null;
    this.tail = null;
    this._size = 0;
  }

  get size() {
    return this._size;
  }

  isEmpty() {
    return this._size === 0;
  }

  /**
   * 入队到链表尾部（O(1)）
   */
  enqueue(value) {
    const node = new QueueNode(value);
    if (this.tail === null) {
      this.head = node;
      this.tail = node;
    } else {
      this.tail.next = node;
      this.tail = node;
    }
    this._size += 1;
    return this._size;
  }

  /**
   * 从链表头部出队（O(1)）；空队列返回 undefined
   */
  dequeue() {
    if (this.head === null) return undefined;
    const node = this.head;
    this.head = node.next;
    if (this.head === null) {
      this.tail = null;
    }
    node.next = null;
    this._size -= 1;
    return node.value;
  }

  /**
   * 查看队首元素（不出队）
   */
  peek() {
    return this.head ? this.head.value : undefined;
  }

  /**
   * 从队首到队尾导出快照
   * @param {number} [limit]
   */
  toArray(limit) {
    const out = [];
    const max = limit === undefined ? this._size : Math.max(0, limit);
    let cur = this.head;
    while (cur !== null && out.length < max) {
      out.push(cur.value);
      cur = cur.next;
    }
    return out;
  }

  clear() {
    this.head = null;
    this.tail = null;
    this._size = 0;
  }
}

module.exports = {
  QueueNode,
  FifoQueue,
};
