/**
 * 就是自己手写的两套排队排序工具：小顶堆（用来挑前 K 名）+ 归并排序（稳稳当当按顺序排好）。
 *
 * 在项目里用在哪：
 * 1. 知识库搜相关资料和文章片段时，只需要最相关的前 2 个片段或前 24 条候选，
 *    用小顶堆直接挑 Top-K，比把全部数据都排一遍更省事、更快（而且分数一样时保持原来先后顺序）；
 * 2. 给邮件会话里的信按时间排序、给撤销栈按时间排序、给图里的圈子按人数排序。
 */

function defaultCompare(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

class MinHeap {
  /**
   * @param {(a: any, b: any) => number} [compareFn] 返回负数表示 a < b（a 优先级更靠前，置于堆顶）
   */
  constructor(compareFn = defaultCompare) {
    this._data = [];
    this._compare = compareFn;
  }

  get size() {
    return this._data.length;
  }

  isEmpty() {
    return this._data.length === 0;
  }

  peek() {
    return this._data.length > 0 ? this._data[0] : undefined;
  }

  push(value) {
    this._data.push(value);
    this._siftUp(this._data.length - 1);
    return this._data.length;
  }

  pop() {
    if (this._data.length === 0) return undefined;
    const top = this._data[0];
    const last = this._data.pop();
    if (this._data.length > 0) {
      this._data[0] = last;
      this._siftDown(0);
    }
    return top;
  }

  _siftUp(idx) {
    let cur = idx;
    while (cur > 0) {
      const parent = (cur - 1) >> 1;
      if (this._compare(this._data[cur], this._data[parent]) >= 0) break;
      const tmp = this._data[cur];
      this._data[cur] = this._data[parent];
      this._data[parent] = tmp;
      cur = parent;
    }
  }

  _siftDown(idx) {
    const n = this._data.length;
    let cur = idx;
    while (true) {
      const left = cur * 2 + 1;
      const right = left + 1;
      let smallest = cur;

      if (left < n && this._compare(this._data[left], this._data[smallest]) < 0) {
        smallest = left;
      }
      if (right < n && this._compare(this._data[right], this._data[smallest]) < 0) {
        smallest = right;
      }
      if (smallest === cur) break;

      const tmp = this._data[cur];
      this._data[cur] = this._data[smallest];
      this._data[smallest] = tmp;
      cur = smallest;
    }
  }
}

/**
 * 稳定归并排序（不修改原数组，时间复杂度 O(n log n)，空间复杂度 O(n)）
 * @param {Array<T>} items
 * @param {(a: T, b: T) => number} [compareFn]
 * @returns {Array<T>}
 */
function mergeSort(items, compareFn = defaultCompare) {
  if (!Array.isArray(items) || items.length <= 1) {
    return Array.isArray(items) ? items.slice() : [];
  }

  const mid = items.length >> 1;
  const left = mergeSort(items.slice(0, mid), compareFn);
  const right = mergeSort(items.slice(mid), compareFn);

  const merged = new Array(left.length + right.length);
  let i = 0;
  let j = 0;
  let k = 0;

  while (i < left.length && j < right.length) {
    // 相等时优先取左半段，保证排序稳定性
    if (compareFn(left[i], right[j]) <= 0) {
      merged[k++] = left[i++];
    } else {
      merged[k++] = right[j++];
    }
  }
  while (i < left.length) merged[k++] = left[i++];
  while (j < right.length) merged[k++] = right[j++];
  return merged;
}

/**
 * 基于小顶堆的 Top-K 选择算法（时间复杂度 O(n log K)，空间复杂度 O(K)）
 * 传入升序 compareFn（a < b 返回负数），算法选出最大的 K 个元素，并按降序返回
 * @param {Array<T>} items
 * @param {number} k
 * @param {(a: T, b: T) => number} [compareFn]
 * @returns {Array<T>}
 */
function topK(items, k, compareFn = defaultCompare) {
  if (!Array.isArray(items) || items.length === 0 || !Number.isInteger(k) || k <= 0) {
    return [];
  }
  // 小顶堆中保留当前最大的 K 个元素，堆顶是其中最小者
  const heap = new MinHeap((a, b) => {
    const c = compareFn(a.item, b.item);
    // 分值相同时将原索引更大的视为“更小”，优先淘汰靠后元素以保证稳定
    return c !== 0 ? c : b.idx - a.idx;
  });

  for (let i = 0; i < items.length; i++) {
    const entry = { item: items[i], idx: i };
    if (heap.size < k) {
      heap.push(entry);
    } else {
      const top = heap.peek();
      const cmp = compareFn(entry.item, top.item);
      if (cmp > 0) {
        heap.pop();
        heap.push(entry);
      }
    }
  }

  // 从小顶堆依次弹出为升序，逆序后得到降序 Top-K
  const result = new Array(heap.size);
  for (let i = result.length - 1; i >= 0; i--) {
    result[i] = heap.pop().item;
  }
  return result;
}

module.exports = {
  MinHeap,
  mergeSort,
  topK,
};
