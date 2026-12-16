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
 * @param {boolean} [props.openWebLinks=false] 阅读收件时在新标签页打开网页链接
 * @param {number|string} [props.minHeight=200] iframe 最小高度
 * @param {string} [props.className] 外层附加类名
 * @param {string} [props.title] iframe 标题
 * @param {Function} [props.onLoad] iframe 加载完成回调
 */
import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { buildEmailDocument } from '../lib/emailDocument';
import styles from './HtmlPreview.module.css';

// 由父页面处理用户点击，邮件本身仍不能执行脚本、打开弹窗或导航到顶层。
function handleEmailLink(event) {
  if (event.type === 'auxclick' && event.button !== 1) return;
  const link = event.target.closest?.('a[href], area[href]');
  if (!link) return;
  event.preventDefault();
  if (!event.isTrusted) return;

  const href = link.getAttribute('href').trim();
  if (href.startsWith('#')) {
    const doc = link.ownerDocument;
    let id = href.slice(1);
    try { id = decodeURIComponent(id); } catch { /* 保留原始锚点 */ }
    const target = doc.getElementById(id) || doc.getElementsByName(id)[0];
    target?.scrollIntoView();
    return;
  }

  // srcDoc 的相对路径会指向邮箱自身，不能把它当成发件人的网址。
  let url;
  try {
    url = new URL(href.startsWith('//') ? 'https:' + href : href);
  } catch {
    return;
  }
  if (url.protocol === 'https:' || url.protocol === 'http:') {
    window.open(url.href, '_blank', 'noopener,noreferrer');
  }
}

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
  } catch {
    // 忽略
  }
  return maxRight;
}

/**
 * 找到距离 el 最近的可纵向滚动祖先（包括 document 滚动层）
 */
function findScrollParent(el) {
  let node = el ? el.parentElement : null;
  while (node) {
    const overflowY = getComputedStyle(node).overflowY;
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight + 1) {
      return node;
    }
    node = node.parentElement;
  }
  return document.scrollingElement || document.documentElement;
}

/**
 * 把滚轮位移依次交给外层滚动容器
 *
 * iframe 高度等于内容高度时，iframe 自身不产生滚动，滚轮事件会在 iframe
 * 文档内被吞掉，导致鼠标悬停在邮件正文上时侧栏/弹窗无法滚动。
 * 这里把位移递给外层可滚动元素，并在一个容器滚到底后继续交给下一个。
 *
 * @returns {boolean} 外层是否发生了滚动
 */
function scrollOuterContainers(startEl, deltaY) {
  let node = startEl;
  let left = deltaY;
  let moved = false;

  while (node && Math.abs(left) > 0.5) {
    const scroller = findScrollParent(node);
    if (!scroller) break;
    const before = scroller.scrollTop;
    scroller.scrollTop = Math.max(0, before + left);
    const step = scroller.scrollTop - before;
    if (step !== 0) {
      moved = true;
      left -= step;
    }
    // 已经到文档根节点就不再继续，避免死循环
    if (scroller === document.scrollingElement || scroller === document.documentElement) break;
    node = scroller;
    // 当前容器还能滚却滚不动（已到边界）时，继续找上层容器
  }

  return moved;
}

/**
 * 判断滚轮下方是否还有 iframe 内部可滚动元素（如邮件内嵌的固定高度容器）
 * 若有且还没滚到边界，就让 iframe 自己处理，避免内外两层同时滚动。
 */
function hasInnerScrollableTarget(target, doc, deltaY) {
  if (!target || !doc || !doc.defaultView) return false;
  let node = target;
  while (node && node !== doc.body && node !== doc.documentElement) {
    const overflowY = doc.defaultView.getComputedStyle(node).overflowY;
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight + 1) {
      const atTop = node.scrollTop <= 0;
      const atBottom = node.scrollTop + node.clientHeight >= node.scrollHeight - 1;
      if (!(deltaY < 0 && atTop) && !(deltaY > 0 && atBottom)) return true;
    }
    node = node.parentElement;
  }
  return false;
}

export function HtmlPreview({
  html = '',
  scale = 1,
  fitToWidth = false,
  highlightVars = false,
  openWebLinks = false,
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

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!openWebLinks || !iframe) return;
    const controller = new AbortController();
    const { signal } = controller;
    const bindLinks = () => {
      const doc = iframe.contentDocument;
      if (doc?.URL !== 'about:srcdoc') return;
      doc.addEventListener('click', handleEmailLink, { signal });
      doc.addEventListener('auxclick', handleEmailLink, { signal });
    };
    // 正文可能在远程图片加载完成前就可点击，先绑定一次，再于 load 时兜底。
    const frame = requestAnimationFrame(bindLinks);
    iframe.addEventListener('load', bindLinks, { signal });
    return () => {
      cancelAnimationFrame(frame);
      controller.abort();
    };
  }, [openWebLinks, srcDoc]);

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
    } catch {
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

      // iframe 高度等于内容高度（自身不滚动），滚轮事件会被 iframe 吞掉。
      // 把滚轮位移转发给外层滚动容器（侧栏 / 弹窗 / 页面）。
      const onWheel = (e) => {
        try {
          const delta =
            e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 100 : e.deltaY;
          if (hasInnerScrollableTarget(e.target, doc, delta)) return;
          if (scrollOuterContainers(iframe, delta)) e.preventDefault();
        } catch {
          // 忽略
        }
      };
      doc.addEventListener('wheel', onWheel, { passive: false });
      iframe._wheel = onWheel;
    } catch {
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

  // 清理 MutationObserver / 滚轮监听
  useEffect(() => {
    const iframe = iframeRef.current;
    return () => {
      if (iframe?._mo) {
        iframe._mo.disconnect();
        iframe._mo = null;
      }
      if (iframe?._wheel) {
        try {
          iframe.contentDocument?.removeEventListener('wheel', iframe._wheel);
        } catch {
          // iframe 文档已卸载，忽略
        }
        iframe._wheel = null;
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
          aria-label={title}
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
