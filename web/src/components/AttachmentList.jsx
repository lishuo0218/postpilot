/**
 * 附件管理
 *
 * 功能：
 * - 拖拽上传文件
 * - 点击按钮选择文件
 * - 附件列表展示（文件名、大小、类型图标）
 * - 单个附件删除
 * - 附件预览（图片/PDF 在新窗口打开）
 * - 大小限制提示（单文件 25MB、总 50MB）
 *
 * @param {Object} props
 * @param {Array} props.files File 对象数组
 * @param {Function} props.onChange 文件列表变化回调 (files) => void
 * @param {number} [props.maxSingleSize=25*1024*1024] 单文件大小限制（字节）
 * @param {number} [props.maxTotalSize=50*1024*1024] 总大小限制（字节）
 * @param {number} [props.maxCount=20] 最大文件数
 */
import { useState, useRef, useCallback, useMemo } from 'react';
import { Icon } from './Icon';
import { formatFileSize } from '../lib/utils';
import styles from './AttachmentList.module.css';

const MAX_SINGLE_SIZE = 25 * 1024 * 1024; // 25MB
const MAX_TOTAL_SIZE = 50 * 1024 * 1024; // 50MB
const MAX_COUNT = 20;

// 根据文件扩展名判断图标
function getFileIcon(file) {
  const name = (file.name || '').toLowerCase();
  const type = file.type || '';
  if (type.startsWith('image/') || /\.(jpg|jpeg|png|gif|webp|bmp|svg)$/.test(name)) return 'image';
  if (type.startsWith('video/') || /\.(mp4|mov|avi|mkv|webm)$/.test(name)) return 'file';
  if (type.includes('pdf') || name.endsWith('.pdf')) return 'file';
  if (/\.(doc|docx)$/.test(name)) return 'file';
  if (/\.(xls|xlsx|csv)$/.test(name)) return 'file';
  if (/\.(ppt|pptx)$/.test(name)) return 'file';
  if (/\.(zip|rar|7z|tar|gz)$/.test(name)) return 'archive';
  return 'file';
}

// 判断是否可预览
function isPreviewable(file) {
  const type = file.type || '';
  const name = (file.name || '').toLowerCase();
  return type.startsWith('image/') || type.includes('pdf') || /\.(jpg|jpeg|png|gif|webp|pdf)$/.test(name);
}

export function AttachmentList({
  files = [],
  onChange,
  maxSingleSize = MAX_SINGLE_SIZE,
  maxTotalSize = MAX_TOTAL_SIZE,
  maxCount = MAX_COUNT,
}) {
  const [isDragging, setIsDragging] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef(null);

  const totalSize = useMemo(
    () => files.reduce((sum, f) => sum + (f.size || 0), 0),
    [files]
  );

  // 校验并添加文件
  const addFiles = useCallback(
    (newFiles) => {
      setError('');
      const fileArr = Array.from(newFiles);
      const errors = [];
      const valid = [];

      // 检查数量
      if (files.length + fileArr.length > maxCount) {
        errors.push(`附件总数不能超过 ${maxCount} 个`);
      }

      fileArr.forEach((f) => {
        if (f.size > maxSingleSize) {
          errors.push(`${f.name} 超过单文件限制 ${formatFileSize(maxSingleSize)}`);
        } else {
          valid.push(f);
        }
      });

      // 检查总大小
      const newTotal = totalSize + valid.reduce((s, f) => s + f.size, 0);
      if (newTotal > maxTotalSize) {
        errors.push(`附件总大小不能超过 ${formatFileSize(maxTotalSize)}`);
      }

      if (errors.length > 0) {
        setError(errors[0]);
      }

      if (valid.length > 0 && files.length + valid.length <= maxCount) {
        // 去重（按 name+size+lastModified）
        const existingKeys = new Set(files.map((f) => `${f.name}_${f.size}_${f.lastModified}`));
        const deduped = valid.filter((f) => {
          const key = `${f.name}_${f.size}_${f.lastModified}`;
          if (existingKeys.has(key)) return false;
          existingKeys.add(key);
          return true;
        });
        onChange([...files, ...deduped]);
      }
    },
    [files, totalSize, maxSingleSize, maxTotalSize, maxCount, onChange]
  );

  // 移除文件
  const removeFile = useCallback(
    (index) => {
      onChange(files.filter((_, i) => i !== index));
      setError('');
    },
    [files, onChange]
  );

  // 预览文件
  const previewFile = useCallback((file) => {
    if (!isPreviewable(file)) return;
    const url = URL.createObjectURL(file);
    window.open(url, '_blank');
    // 延迟释放，避免新窗口还没加载完
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }, []);

  // 拖拽事件
  const handleDragEnter = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const handleDragLeave = (e) => {
    e.preventDefault();
    e.stopPropagation();
    // 只有真正离开容器才关闭拖拽态
    if (e.currentTarget.contains(e.relatedTarget)) return;
    setIsDragging(false);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const droppedFiles = e.dataTransfer.files;
    if (droppedFiles && droppedFiles.length > 0) {
      addFiles(droppedFiles);
    }
  };

  const handleInputChange = (e) => {
    const selected = e.target.files;
    if (selected && selected.length > 0) {
      addFiles(selected);
    }
    // 清空 input，允许再次选择同一文件
    e.target.value = '';
  };

  return (
    <div className={styles.wrapper}>
      <div
        className={`${styles.dropZone} ${isDragging ? styles.dropZoneActive : ''}`}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onClick={() => inputRef.current?.click()}
        role="button"
        tabIndex={0}
      >
        <input
          ref={inputRef}
          type="file"
          multiple
          className={styles.fileInput}
          onChange={handleInputChange}
        />
        <div className={styles.dropIcon}>
          <Icon name="upload" size={22} />
        </div>
        <div className={styles.dropText}>
          <span className={styles.dropTitle}>拖拽文件到此处，或点击选择</span>
          <span className={styles.dropHint}>
            单文件 ≤ {formatFileSize(maxSingleSize)} · 总计 ≤ {formatFileSize(maxTotalSize)} · 最多 {maxCount} 个
          </span>
        </div>
      </div>

      {error && (
        <div className={styles.error}>
          <Icon name="alertTriangle" size={14} />
          <span>{error}</span>
        </div>
      )}

      {files.length > 0 && (
        <div className={styles.fileList}>
          <div className={styles.fileListHeader}>
            <span>{files.length} 个附件 · {formatFileSize(totalSize)}</span>
            <button
              type="button"
              className={styles.clearBtn}
              onClick={() => onChange([])}
            >
              全部清除
            </button>
          </div>
          <ul className={styles.fileItems}>
            {files.map((file, index) => (
              <li key={index} className={styles.fileItem}>
                <span className={styles.fileIcon}>
                  <Icon name={getFileIcon(file)} size={16} />
                </span>
                <div className={styles.fileInfo}>
                  <span className={styles.fileName} title={file.name}>
                    {file.name}
                  </span>
                  <span className={styles.fileMeta}>
                    {formatFileSize(file.size)}
                    {file.type && <span className={styles.fileType}>{file.type}</span>}
                  </span>
                </div>
                <div className={styles.fileActions}>
                  {isPreviewable(file) && (
                    <button
                      type="button"
                      className={styles.fileActionBtn}
                      onClick={(e) => {
                        e.stopPropagation();
                        previewFile(file);
                      }}
                      title="预览"
                    >
                      <Icon name="eye" size={14} />
                    </button>
                  )}
                  <button
                    type="button"
                    className={`${styles.fileActionBtn} ${styles.fileActionDanger}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      removeFile(index);
                    }}
                    title="移除"
                  >
                    <Icon name="trash" size={14} />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
