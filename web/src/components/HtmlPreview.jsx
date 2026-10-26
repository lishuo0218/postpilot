/**
 * HTML 预览组件（统一隔离渲染入口）
 *
 * 所有邮件/模板 HTML 预览场景共用此组件：
 * - iframe srcDoc 隔离渲染，避免被应用样式污染
 * - 自动高度自适应（无内部滚动）：监听 load + 内容变化 + 窗口 resize
 * - 完全忠于浏览器直接打开的效果（不注入暗色/宽度限制）
 * - 可选缩放（transform: scale）
 * - 可选 fitToWidth：内容自然宽度超过容器时自动等比缩小，避免横向滚动条
 *
 * @param {Object} props
 * @param {string} props.html 要渲染的 HTML 字符串
 * @param {number} [props.scale=1] 缩放比例（0.5 ~ 2）
 * @param {boolean} [props.fitToWidth=false] 内容超宽时自动等比缩小适应容器宽度
 * @param {boolean} [props.highlightVars=false] 是否高亮未替换的 {{var}}
 * @param {number|string} [props.minHeight=200] iframe 最小高度
 * @param {string} [props.className] 外层附加类名
 * @param {string} [props.title] iframe 标题
 * @param {Function} [props.onLoad] iframe 加载完成回调
 */
import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { buildEmailDocument } from '../lib/emailDocument';
import styles from './HtmlPreview.module.css';

/**
 * 测量 iframe 内容的自然宽度（不受 iframe 视口宽度影响）
 *
 * 不能用 scrollWidth：当 iframe 视口被撑大后，内容不再溢出，scrollWidth 会返回视口宽度，
 * 与 scaler/transform 形成死循环导致 scale 持续缩小。
 *
 * 本函数遍历所有元素，用 getBoundingClientRect + scrollX 得到元素在文档坐标系中的
 * 真实位置，取最大 right 值即为内容自然宽度。
 */
function measureNaturalWidth(doc) {
  if (!doc || !doc.body) return 0;
  let maxRight = 0;
  try {
    const scrollX = doc.defaultView?.scrollX || 0;
    const all = doc.body.getElementsByTagName('*');
    for (let i = 0; i < all.length; i++) {
      const rect = all[i].getBoundingClientRect();
      const right = rect.right + scrollX;
      if (right > maxRight) maxRight = right;
    }
    const bodyRect = doc.body.getBoundingClientRect();
    const bodyRight = bodyRect.right + scrollX;
    if (bodyRight > maxRight) maxRight = bodyRight;
  } catch (e) {
    // 忽略
  }
  return maxRight;
}

export function HtmlPreview({
  html = '',
  scale = 1,
  fitToWidth = false,
  highlightVars = false,
  minHeight = 200,
  className = '',
  title = 'HTML 预览',
  onLoad,
}) {
  const iframeRef = useRef(null);
  const wrapRef = useRef(null);
  const [frameHeight, setFrameHeight] = useState(typeof minHeight === 'number' ? minHeight : 200);
  // fitToWidth 模式下动态计算的缩放比例
  const [fitScale, setFitScale] = useState(1);

  // 实际生效的缩放：fitToWidth 模式用动态 fitScale，否则用传入的 scale
  const effectiveScale = fitToWidth ? fitScale : scale;

  // 构造 srcDoc（完全忠于浏览器，不注入暗色/宽度限制）
  const srcDoc = useMemo(
    () => buildEmailDocument(html, { highlightVars }),
    [html, highlightVars]
  );

  // 计算并设置 iframe 高度（fitToWidth 模式下同时计算宽度缩放）
  const syncHeight = useCallback(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    try {
      const doc = iframe.contentDocument;
      if (!doc) return;
      const h = Math.max(
        doc.documentElement.scrollHeight,
        doc.body.scrollHeight,
        typeof minHeight === 'number' ? minHeight : 0
      );
      setFrameHeight(h);

      // fitToWidth 模式：测量内容自然宽度并计算缩放比例
      if (fitToWidth) {
        // 使用外层容器宽度作为基准（wrap 不受 scaler/transform 影响）
        const containerWidth = wrapRef.current?.clientWidth || 0;
        if (containerWidth > 0) {
          // 用遍历元素方式测量真实自然宽度，避免 scrollWidth 受视口影响导致死循环
          const naturalWidth = measureNaturalWidth(doc);
          if (naturalWidth > containerWidth) {
            setFitScale(Math.min(1, containerWidth / naturalWidth));
          } else {
            setFitScale(1);
          }
        }
      }
    } catch (e) {
      // 跨域或尚未就绪，忽略
    }
  }, [minHeight, fitToWidth]);

  // iframe 加载完成：绑定内部 MutationObserver + 初次同步高度
  const handleLoad = useCallback(() => {
    syncHeight();
    onLoad?.();
    const iframe = iframeRef.current;
    if (!iframe) return;
    try {
      const doc = iframe.contentDocument;
      if (!doc) return;
      // 监听内容变化重新计算高度
      const mo = new MutationObserver(() => syncHeight());
      mo.observe(doc.body, { childList: true, subtree: true, attributes: true });
      // 监听内部图片加载（图片加载完成后高度可能变化）
      doc.querySelectorAll('img').forEach((img) => {
        if (!img.complete) {
          img.addEventListener('load', syncHeight);
          img.addEventListener('error', syncHeight);
        }
      });
      // 存储 observer 以便清理
      iframe._mo = mo;
    } catch (e) {
      // 忽略
    }
  }, [syncHeight, onLoad]);

  // 窗口 resize 时重新计算
  useEffect(() => {
    const onResize = () => syncHeight();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [syncHeight]);

  // html 变化后下一帧重新同步高度（srcDoc 已变，等 load 触发，但兜底）
  useEffect(() => {
    const id = requestAnimationFrame(syncHeight);
    return () => cancelAnimationFrame(id);
  }, [srcDoc, syncHeight]);

  // 清理 MutationObserver
  useEffect(() => {
    return () => {
      const iframe = iframeRef.current;
      if (iframe?._mo) {
        iframe._mo.disconnect();
        iframe._mo = null;
      }
    };
  }, []);

  // 缩放后的实际高度
  const scaledHeight = frameHeight * effectiveScale;

  return (
    <div
      ref={wrapRef}
      className={`${styles.wrap} ${className}`}
      style={{ height: scaledHeight, minHeight: typeof minHeight === 'number' ? minHeight : undefined }}
    >
      <div
        className={styles.scaler}
        style={{ transform: `scale(${effectiveScale})`, transformOrigin: 'top left', width: `${100 / effectiveScale}%` }}
      >
        <iframe
          ref={iframeRef}
          title={title}
          srcDoc={srcDoc}
          className={styles.iframe}
          style={{ height: frameHeight, minHeight: typeof minHeight === 'number' ? minHeight : undefined }}
          sandbox="allow-same-origin"
          onLoad={handleLoad}
        />
      </div>
    </div>
  );
}
