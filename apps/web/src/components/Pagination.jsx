/**
 * 分页器
 *
 * @param {Object} props
 * @param {number} props.page - 当前页
 * @param {number} props.pageSize - 每页数量
 * @param {number} props.total - 总条数
 * @param {Function} props.onChange - 页码变更回调 (page) => void
 */
import { Icon } from './Icon';
import styles from './Pagination.module.css';

export function Pagination({ page, pageSize, total, onChange }) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  if (total === 0) return null;

  const from = (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);

  // 生成页码按钮（最多显示 7 个，当前页居中）
  const pages = getPageItems(page, totalPages);

  return (
    <div className={styles.wrap}>
      <span className={styles.info}>
        {from}-{to} / 共 {total} 条
      </span>
      <div className={styles.btns}>
        <button
          type="button"
          className={styles.navBtn}
          disabled={page <= 1}
          onClick={() => onChange(page - 1)}
          aria-label="上一页"
          data-disabled-reason="已经是第一页"
        >
          <Icon name="chevronLeft" size={15} />
        </button>
        {pages.map((p, i) =>
          p === '...' ? (
            <span key={`ellipsis-${i}`} className={styles.ellipsis}>…</span>
          ) : (
            <button
              key={p}
              type="button"
              className={`${styles.pageBtn} ${p === page ? styles.active : ''}`}
              onClick={() => onChange(p)}
            >
              {p}
            </button>
          )
        )}
        <button
          type="button"
          className={styles.navBtn}
          disabled={page >= totalPages}
          onClick={() => onChange(page + 1)}
          aria-label="下一页"
          data-disabled-reason="已经是最后一页"
        >
          <Icon name="chevronRight" size={15} />
        </button>
      </div>
    </div>
  );
}

function getPageItems(current, total) {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  if (current <= 4) {
    return [1, 2, 3, 4, 5, '...', total];
  }
  if (current >= total - 3) {
    return [1, '...', total - 4, total - 3, total - 2, total - 1, total];
  }
  return [1, '...', current - 1, current, current + 1, '...', total];
}
