/**
 * 就是“最近看过的东西放最前面，放不下了就把最久没看过的踢掉”的缓存工具（双向链表 + 哈希表实现，存取和删除都飞快）。
 *
 * 在项目里用在哪：
 * 1. 存发件人头像缓存，省得每次都要重新去网上拉头像，满了自动清掉最久没用到的；
 * 2. 记你最近点开过的邮件，你点开哪封，哪封就立刻挪到最前面（对应接口 GET /api/inbox/recent）。
 */

class ListNode {
  constructor(key, value) {
    this.key = key;
    this.value = value;
    this.prev = null;
    this.next = null;
  }
}

class DoublyLinkedList {
  constructor() {
    // 哨兵头尾节点，避免空链表与首尾边界判空
    this.head = new ListNode(null, null);
    this.tail = new ListNode(null, null);
    this.head.next = this.tail;
    this.tail.prev = this.head;
    this.length = 0;
  }

  /**
   * 在链表头部插入节点（最新访问）
   * @param {ListNode} node
   */
  addToFront(node) {
    node.prev = this.head;
    node.next = this.head.next;
    this.head.next.prev = node;
    this.head.next = node;
    this.length += 1;
  }

  /**
   * 从链表中摘除指定节点
   * @param {ListNode} node
   */
  removeNode(node) {
    if (!node || node === this.head || node === this.tail) return;
    node.prev.next = node.next;
    node.next.prev = node.prev;
    node.prev = null;
    node.next = null;
    this.length -= 1;
  }

  /**
   * 将已有节点移动到链表头部
   * @param {ListNode} node
   */
  moveToFront(node) {
    this.removeNode(node);
    this.addToFront(node);
  }

  /**
   * 弹出链表尾部节点（最久未使用）
   * @returns {ListNode|null}
   */
  removeLast() {
    if (this.length === 0) return null;
    const node = this.tail.prev;
    this.removeNode(node);
    return node;
  }

  /**
   * 从头到尾遍历节点（由最近访问到最久未访问）
   * @param {number} [limit]
   * @returns {ListNode[]}
   */
  toArray(limit) {
    const out = [];
    const max = limit === undefined ? this.length : Math.max(0, limit);
    let cur = this.head.next;
    while (cur !== this.tail && out.length < max) {
      out.push(cur);
      cur = cur.next;
    }
    return out;
  }

  clear() {
    this.head.next = this.tail;
    this.tail.prev = this.head;
    this.length = 0;
  }
}

class LRUCache {
  /**
   * @param {number} capacity 最大缓存容量（正整数）
   */
  constructor(capacity) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new RangeError('LRUCache 容量必须是正整数');
    }
    this.capacity = capacity;
    this.map = new Map();
    this.list = new DoublyLinkedList();
  }

  get size() {
    return this.map.size;
  }

  has(key) {
    return this.map.has(key);
  }

  /**
   * 读取缓存并提升至链表头部（O(1)）
   */
  get(key) {
    const node = this.map.get(key);
    if (!node) return undefined;
    this.list.moveToFront(node);
    return node.value;
  }

  /**
   * 仅读取不改变访问顺序
   */
  peek(key) {
    const node = this.map.get(key);
    return node ? node.value : undefined;
  }

  /**
   * 写入缓存；超出容量时淘汰链表尾部最久未访问项（O(1)）
   * @returns {{ evicted: { key: any, value: any } | null }}
   */
  set(key, value) {
    let evicted = null;
    const existing = this.map.get(key);
    if (existing) {
      existing.value = value;
      this.list.moveToFront(existing);
      return { evicted };
    }

    const node = new ListNode(key, value);
    this.map.set(key, node);
    this.list.addToFront(node);

    if (this.map.size > this.capacity) {
      const oldest = this.list.removeLast();
      if (oldest) {
        this.map.delete(oldest.key);
        evicted = { key: oldest.key, value: oldest.value };
      }
    }
    return { evicted };
  }

  /**
   * 删除指定键（O(1)）
   */
  delete(key) {
    const node = this.map.get(key);
    if (!node) return false;
    this.list.removeNode(node);
    this.map.delete(key);
    return true;
  }

  /**
   * 按最近访问顺序返回缓存快照
   * @param {number} [limit]
   * @returns {Array<{ key: any, value: any }>}
   */
  entriesMostRecent(limit) {
    return this.list.toArray(limit).map((n) => ({ key: n.key, value: n.value }));
  }

  clear() {
    this.map.clear();
    this.list.clear();
  }
}

module.exports = {
  ListNode,
  DoublyLinkedList,
  LRUCache,
};
