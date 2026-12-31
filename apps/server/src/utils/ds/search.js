/**
 * 就是“猜数字折半找东西”的二分查找工具。
 * 前提是数据得先按大小或时间排好队，每次砍一半，数据再多也能很快找到位置。
 *
 * 在项目里用在哪：
 * 你在 GET /api/inbox/recent 传 startTime 和 endTime 想看某段时间内浏览过的邮件时，
 * 就会用这里的 lowerBound / upperBound 快速卡出开头和结尾，不用从头到尾一条条翻。
 */

function defaultCompare(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * 标准二分查找：在升序数组中定位目标索引，未找到返回 -1
 * @param {Array<T>} sortedArr
 * @param {K} target
 * @param {(item: T, target: K) => number} [compareFn]
 * @returns {number}
 */
function binarySearch(sortedArr, target, compareFn = defaultCompare) {
  if (!Array.isArray(sortedArr) || sortedArr.length === 0) return -1;
  let lo = 0;
  let hi = sortedArr.length - 1;

  while (lo <= hi) {
    const mid = lo + ((hi - lo) >> 1);
    const cmp = compareFn(sortedArr[mid], target);
    if (cmp === 0) return mid;
    if (cmp < 0) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/**
 * 下界查找：返回首个满足 key(item) >= target 的下标
 */
function lowerBound(sortedArr, target, keyFn = (x) => x) {
  let lo = 0;
  let hi = sortedArr.length;
  while (lo < hi) {
    const mid = lo + ((hi - lo) >> 1);
    if (keyFn(sortedArr[mid]) < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * 上界查找：返回首个满足 key(item) > target 的下标
 */
function upperBound(sortedArr, target, keyFn = (x) => x) {
  let lo = 0;
  let hi = sortedArr.length;
  while (lo < hi) {
    const mid = lo + ((hi - lo) >> 1);
    if (keyFn(sortedArr[mid]) <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * 在按时间升序排列的记录中，利用两次二分查找提取闭区间 [startMs, endMs] 内的记录
 * @param {Array<T>} sortedItems
 * @param {number} startMs
 * @param {number} endMs
 * @param {(item: T) => number} getTimeMs
 * @returns {Array<T>}
 */
function findRangeByTimestamp(sortedItems, startMs, endMs, getTimeMs) {
  if (!Array.isArray(sortedItems) || sortedItems.length === 0 || startMs > endMs) {
    return [];
  }
  const fromIdx = lowerBound(sortedItems, startMs, getTimeMs);
  const toIdx = upperBound(sortedItems, endMs, getTimeMs);
  return sortedItems.slice(fromIdx, toIdx);
}

module.exports = {
  binarySearch,
  lowerBound,
  upperBound,
  findRangeByTimestamp,
};
