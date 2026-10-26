/**
 * 发送日志 API 封装
 *
 * 对接后端 /api/email/logs 系列接口：
 * - 列表（按 batch_id 分组，支持 all/normal/forward 筛选与分页）
 * - 批次追踪详情 / 单条追踪详情
 * - 删除发送记录
 */
import { api } from './api';

export async function fetchEmailLogs(opts = {}) {
  const params = new URLSearchParams();
  if (opts.page) params.set('page', opts.page);
  if (opts.pageSize) params.set('pageSize', opts.pageSize);
  if (opts.filter) params.set('filter', opts.filter);
  const data = await api('/api/email/logs?' + params.toString());
  return {
    logs: data.logs || [],
    pagination: data.pagination || { page: 1, pageSize: 20, total: 0 },
  };
}

export async function fetchTrackingDetail(batchId) {
  return api(`/api/email/logs/tracking/${batchId}`);
}

export async function fetchSingleTracking(id) {
  return api(`/api/email/logs/tracking-single/${id}`);
}

export async function deleteEmailLogs(ids, forceLocal = false) {
  return api('/api/email/logs/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids, forceLocal }),
  });
}
