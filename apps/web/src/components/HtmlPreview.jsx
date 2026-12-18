/**
 * HTML 预览组件（统一隔离渲染入口）
 *
 * 所有邮件/模板 HTML 预览场景共用此组件：
 * - iframe srcDoc 隔离渲染，避免被应用样式污染
 * - 自动高度自适应（无内部滚动）：监听 load + 内容变化 + 窗口 resize
 * - 收件阅读模式只为没有自定义配色的邮件提供深色样式
 * - 可选缩放（transform: scale）
 * - 可选 fitToWidth：内容自然宽度超过容器时自动等比缩小，避免横向滚动条
 *
 * @param {Object} props
 * @param {string} props.html 要渲染的 HTML 字符串
 * @param {number} [props.scale=1] 缩放比例（0.5 ~ 2）
 * @param {boolean} [props.fitToWidth=false] 内容超宽时自动等比缩小适应容器宽度
 * @param {boolean} [props.highlightVars=false] 是否高亮未替换的 {{var}}
 * @param {boolean} [props.mailReader=false] 使用收件箱阅读样式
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

// 发件人指定了配色时保留原稿，避免深色文字落在深色背景上。
function styleMessage(doc, html) {
  const styled = /<(?:style|link)\b|\b(?:bgcolor|color|background|text)\s*=|(?:background(?:-color)?|color)\s*:/i.test(html)
  const css = doc.createElement('style')
  css.textContent = `
    html { overflow: hidden; }
    :where(body) { overflow-wrap: anywhere; }
    ${styled ? '' : `
      html, body { background: var(--paper); color: var(--text); font-size: 15.5px; line-height: 1.8; }
      a { color: var(--blue); }
      body > :first-child { margin-top: 0; }
      body > :last-child { margin-bottom: 0; }
    `}
  `
  doc.head.append(css)
  // srcdoc 的系统配色可能与用户在邮箱内选择的外观不同。
  const root = document.documentElement
  function syncTheme() {
    const theme = getComputedStyle(root)
    doc.documentElement.style.colorScheme = theme.colorScheme
    for (const name of ['--paper', '--text', '--blue']) {
      doc.documentElement.style.setProperty(name, theme.getPropertyValue(name))
    }
  }
  const observer = new MutationObserver(syncTheme)
  if (!styled) {
    syncTheme()
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] })
  }
  return () => {
    observer.disconnect()
    css.remove()
  }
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
  mailReader = false,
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

  const srcDoc = useMemo(
    () => buildEmailDocument(html, { highlightVars }),
    [html, highlightVars]
  );

  // 每次都从可用宽度重新排版，再缩小仍然溢出的固定宽度模板。
  // 临时收起旧高度，否则 scrollHeight 至少等于旧视口，拉宽分栏后会留下空白。
  const syncHeight = useCallback(() => {
    const iframe = iframeRef.current
    const doc = iframe?.contentDocument
    const available = wrapRef.current?.getBoundingClientRect().width
    if (!available || !doc?.body || doc.URL !== 'about:srcdoc') return
    const previous = iframe.style.cssText
    try {
      iframe.style.height = '1px'
      if (fitToWidth) {
        iframe.style.width = available + 'px'
        const overflow = Math.max(doc.documentElement.scrollWidth, doc.body.scrollWidth)
        const needed = overflow > Math.round(available) ? overflow : available
        if (needed > available) iframe.style.width = needed + 'px'
        setFitScale(available / needed)
      }
      setFrameHeight(Math.max(doc.documentElement.scrollHeight, doc.body.scrollHeight,
        typeof minHeight === 'number' ? minHeight : 0))
    } finally {
      iframe.style.cssText = previous
    }
  }, [minHeight, fitToWidth])

  useEffect(() => {
    const iframe = iframeRef.current
    const wrap = wrapRef.current
    const controller = new AbortController()
    const { signal } = controller
    let current, frame, lastWidth, clearStyles
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(syncHeight)
    }
    const mutations = new MutationObserver(schedule)
    const resize = new ResizeObserver(entries => {
      for (const entry of entries) {
        if (entry.target === wrap) {
          if (entry.contentRect.width === lastWidth) continue
          lastWidth = entry.contentRect.width
        }
        schedule()
      }
    })
    resize.observe(wrap)

    // 不等待远程图片全部下载完成，先让正文和链接可用。
    function bindDocument() {
      const doc = iframe.contentDocument
      if (!doc?.body || doc.URL !== 'about:srcdoc') return
      schedule()
      if (current === doc) return
      current = doc
      clearStyles?.()
      if (mailReader) clearStyles = styleMessage(doc, html)
      if (openWebLinks) {
        doc.addEventListener('click', handleEmailLink, { signal })
        doc.addEventListener('auxclick', handleEmailLink, { signal })
      }
      mutations.observe(doc.body, { childList: true, subtree: true, attributes: true })
      resize.observe(doc.body)
      doc.addEventListener('load', schedule, { capture: true, signal })
      doc.addEventListener('error', schedule, { capture: true, signal })
      doc.fonts?.addEventListener('loadingdone', schedule, { signal })
      doc.addEventListener('wheel', e => {
        if (e.ctrlKey || !e.deltaY) return
        const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 100 : e.deltaY
        if (hasInnerScrollableTarget(e.target, doc, delta)) return
        if (scrollOuterContainers(iframe, delta)) e.preventDefault()
      }, { passive: false, signal })
    }

    // srcdoc 可能在首帧后才替换 about:blank，load 又可能被慢图片阻塞。
    let initial, attempts = 0
    function waitForDocument() {
      bindDocument()
      if (!current && ++attempts < 60) initial = requestAnimationFrame(waitForDocument)
    }
    initial = requestAnimationFrame(waitForDocument)
    iframe.addEventListener('load', bindDocument, { signal })
    return () => {
      cancelAnimationFrame(initial)
      cancelAnimationFrame(frame)
      controller.abort()
      clearStyles?.()
      mutations.disconnect()
      resize.disconnect()
    }
  }, [html, srcDoc, syncHeight, openWebLinks, mailReader])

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
          aria-label={title}
          scrolling={mailReader ? 'no' : undefined}
          srcDoc={srcDoc}
          className={styles.iframe}
          style={{ height: frameHeight, minHeight: typeof minHeight === 'number' ? minHeight : undefined }}
          sandbox="allow-same-origin"
          onLoad={() => onLoad?.()}
        />
      </div>
    </div>
  );
}
