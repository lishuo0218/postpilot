/**
 * 发送日志 API 封装
 *
 * 对接后端 /api/email/logs 系列接口：
 * - 列表（按 batch_id 分组，支持 personal/system/all 筛选与分页）
 * - 批次追踪详情 / 单条追踪详情
 * - 删除发送记录
 */
import { api } from './api';

export async function fetchEmailLogs(opts = {}, signal) {
  const params = new URLSearchParams();
  if (opts.page) params.set('page', opts.page);
  if (opts.pageSize) params.set('pageSize', opts.pageSize);
  if (opts.filter) params.set('filter', opts.filter);
  const data = await api('/api/email/logs?' + params.toString(), { signal });
  return {
    logs: data.logs || [],
    counts: data.counts,
    failed: data.failed || 0,
    pagination: data.pagination || { page: 1, pageSize: 20, total: 0 },
  };
}

export async function fetchTrackingDetail(batchId) {
  return api(`/api/email/logs/tracking/${batchId}`);
}

export async function fetchSingleTracking(id) {
  return api(`/api/email/logs/tracking-single/${id}`);
}

export async function fetchTrackingEvents(logId) {
  return api(`/api/email/logs/tracking-events/${logId}`);
}

/**
 * 删除发送记录
 * - batchIds: 批次 UUID，删除整批收件人
 * - ids: 行 id（仅用于没有 batch_id 的旧记录）
 */
export async function deleteEmailLogs({ ids = [], batchIds = [] } = {}, forceLocal = false) {
  return api('/api/email/logs/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids, batchIds, forceLocal }),
  });
}
