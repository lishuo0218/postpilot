/**
 * AI 写作助手
 *
 * 功能：
 * - 停靠在页面最右侧的侧栏面板（由父级放置在布局列中，非遮罩抽屉；关闭时父级仅隐藏不卸载，对话状态保留）
 * - 聊天消息列表（用户/AI 区分）
 * - SSE 流式输出（思考过程 + 内容增量）
 * - AI 回复内容/思考过程支持 Markdown 渲染（GFM 扩展 + 代码块复制按钮）
 * - 文件上传（图片/PDF/Word/Excel 等）
 * - 追问问题表单（AI 返回 <question> 时动态渲染）
 * - 应用 AI 生成的邮件（一键填充到正文）
 * - 中断生成
 *
 * @param {Object} props
 * @param {boolean} props.open 是否展开（重新展开时自动滚动到最新消息）
 * @param {Function} props.onClose 关闭回调
 * @param {Function} props.onApplyLetter 应用 AI 生成的邮件 (letter) => void
 *   letter: { subject, body, recipients, cc, bcc }
 * @param {Object} [props.context] 邮件草稿上下文，传给后端供 AI 参考
 */
import { useState, useRef, useCallback, useEffect } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import { Icon } from './Icon';
import { Spinner } from './Spinner';
import { HtmlPreview } from './HtmlPreview';
import { aiChatStream, aiUploadFile, extractMemory } from '../lib/composeApi';
import { formatFileSize } from '../lib/utils';
import styles from './AiAssistant.module.css';

// 单条消息（用户/AI/系统）
// AI 消息字段：
//   { role: 'assistant', thinking, content, result, files }
// result.type: 'letter' | 'question' | 'raw'

/**
 * 创建流式内容过滤器（前端兜底，防止 <question>/<letter> 标签原文泄漏到 content）
 *
 * 后端已通过标签边界识别保证标签内容不进入 content 流，此过滤器作为双保险：
 * 一旦后端遗漏，前端状态机仍能拦截标签原文，确保用户永远看不到 JSON/标记符。
 *
 * 状态机逻辑：
 * - 不在标签内时：寻找 <question>/<letter> 开始标签；标签前的文本正常输出，
 *   末尾若出现可能是标签前缀的 '<' 片段则保留待下一个 chunk 确认
 * - 在标签内时：寻找闭合标签，标签内内容全部丢弃；保留末尾待确认的闭合标签前缀
 *
 * @returns {(chunk: string) => string} 过滤函数，返回应显示的干净文本增量
 */
function createStreamFilter() {
  let buffer = '';
  let inTag = false;
  let tagName = '';

  function isPrefix(str, tag) {
    const full = '<' + tag + '>';
    return str.length > 0 && str.length < full.length && full.startsWith(str);
  }

  return function filter(chunk) {
    buffer += chunk;
    let output = '';

    while (buffer) {
      if (inTag) {
        // 在标签内，寻找闭合标签
        const close = '</' + tagName + '>';
        const idx = buffer.indexOf(close);
        if (idx !== -1) {
          // 找到闭合标签，丢弃标签内容，继续处理剩余
          buffer = buffer.substring(idx + close.length);
          inTag = false;
          tagName = '';
        } else {
          // 还没闭合，保留末尾可能是闭合标签前缀的部分
          const safe = buffer.length - close.length;
          if (safe > 0) buffer = buffer.substring(safe);
          break;
        }
      } else {
        // 不在标签内，寻找开始标签
        const qIdx = buffer.indexOf('<question>');
        const lIdx = buffer.indexOf('<letter>');

        if (qIdx !== -1 && (lIdx === -1 || qIdx < lIdx)) {
          output += buffer.substring(0, qIdx);
          buffer = buffer.substring(qIdx + '<question>'.length);
          inTag = true;
          tagName = 'question';
        } else if (lIdx !== -1) {
          output += buffer.substring(0, lIdx);
          buffer = buffer.substring(lIdx + '<letter>'.length);
          inTag = true;
          tagName = 'letter';
        } else {
          // 检查末尾是否有未完成的标签前缀（如 '<qu'）
          const lastLt = buffer.lastIndexOf('<');
          if (lastLt !== -1) {
            const tail = buffer.substring(lastLt);
            if (isPrefix(tail, 'question') || isPrefix(tail, 'letter')) {
              output += buffer.substring(0, lastLt);
              buffer = tail;
              break;
            }
          }
          output += buffer;
          buffer = '';
        }
      }
    }

    return output;
  };
}

/**
 * 递归提取 React 节点中的纯文本（用于复制代码块内容）
 */
function extractText(node) {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (node.props && node.props.children !== undefined) {
    return extractText(node.props.children);
  }
  return '';
}

/**
 * 复制文本到剪贴板（优先 Clipboard API，非安全上下文降级 execCommand）
 */
async function copyTextToClipboard(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
  } finally {
    document.body.removeChild(ta);
  }
}

/**
 * 代码块（pre 覆盖渲染）：语言标签 + 一键复制
 */
function CodeBlock({ children }) {
  const [copied, setCopied] = useState(false);
  const codeEl = Array.isArray(children) ? children[0] : children;
  const langMatch = /language-([\w-]+)/.exec(
    (codeEl && codeEl.props && codeEl.props.className) || ''
  );
  const lang = langMatch ? langMatch[1] : '';
  const raw = extractText(codeEl && codeEl.props && codeEl.props.children).replace(/\n$/, '');

  const handleCopy = async () => {
    try {
      await copyTextToClipboard(raw);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // 复制失败静默忽略
    }
  };

  return (
    <div className={styles.codeBlock}>
      <div className={styles.codeBlockBar}>
        <span className={styles.codeBlockLang}>{lang || 'code'}</span>
        <button
          type="button"
          className={styles.codeBlockCopy}
          onClick={handleCopy}
          title="复制代码"
        >
          <Icon name={copied ? 'check' : 'copy'} size={12} />
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre className={styles.codeBlockPre}>{children}</pre>
    </div>
  );
}

/**
 * Markdown 渲染器（AI 回复内容 / 思考过程共用）
 *
 * - remark-gfm：表格、删除线、任务列表等扩展语法
 * - remark-breaks：段内单个换行渲染为换行（聊天场景更符合直觉）
 * - pre 覆盖为带复制按钮的代码块；链接新窗口打开
 */
const markdownComponents = {
  pre: ({ node, ...props }) => <CodeBlock {...props} />,
  a: ({ node, ...props }) => (
    <a {...props} target="_blank" rel="noopener noreferrer" />
  ),
};

function MarkdownContent({ content }) {
  return (
    <div className={styles.markdown}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkBreaks]}
        components={markdownComponents}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

export function AiAssistant({ open, onClose, onApplyLetter, context }) {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [pendingFiles, setPendingFiles] = useState([]); // 待发送的文件
  const [error, setError] = useState('');
  const abortRef = useRef(null);
  const sendingRef = useRef(false); // 同步发送锁，防双击/重复提交竞态
  // 知识库开关：开启时对话注入个人记忆，对话结束后自动提取记忆（localStorage 持久化，默认开启）
  const [useKnowledge, setUseKnowledge] = useState(() => {
    try {
      return localStorage.getItem('ai_use_knowledge') !== '0';
    } catch (e) {
      return true;
    }
  });

  const toggleKnowledge = () => {
    setUseKnowledge((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('ai_use_knowledge', next ? '1' : '0');
      } catch (e) {}
      return next;
    });
  };
  const listRef = useRef(null);
  const fileInputRef = useRef(null);
  const streamFilterRef = useRef(null); // 当前流式消息的内容过滤器（前端兜底）

  // 自动滚动到底部
  const scrollToBottom = () => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  // 隐藏期间（display:none）无法计算滚动位置，重新展开时补一次滚动到最新消息
  useEffect(() => {
    if (open) {
      // 等布局恢复后再滚动
      requestAnimationFrame(scrollToBottom);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // 中断当前请求
  const abort = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setStreaming(false);
  }, []);

  // 上传文件
  const handleFileSelect = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    // 单文件 5MB 限制（后端限制）
    if (file.size > 5 * 1024 * 1024) {
      setError(`文件 ${file.name} 超过 5MB 限制`);
      setTimeout(() => setError(''), 3000);
      return;
    }

    setUploading(true);
    try {
      const result = await aiUploadFile(file);
      setPendingFiles((prev) => [
        ...prev,
        {
          name: result.name || file.name,
          size: result.size || file.size,
          type: result.type || 'text',
          content: result.content || '',
          dataUrl: result.dataUrl || null,
        },
      ]);
    } catch (err) {
      setError(err.message || '文件上传失败');
      setTimeout(() => setError(''), 3000);
    } finally {
      setUploading(false);
    }
  };

  const removePendingFile = (index) => {
    setPendingFiles((prev) => prev.filter((_, i) => i !== index));
  };

  // 发送消息
  // overrideText：由提问表单提交时直接传入答案文本，跳过 input 读取
  const handleSend = async (overrideText) => {
    if (sendingRef.current) return; // 同步锁：React state 更新是异步的，双击窗口内靠它拦截
    const text = (overrideText !== undefined ? overrideText : input).trim();
    if ((!text && pendingFiles.length === 0) || streaming) return;
    sendingRef.current = true;

    setError('');

    // 构造用户消息
    const userMessage = {
      role: 'user',
      content: text,
      files: pendingFiles.length > 0 ? pendingFiles : undefined,
    };

    // 构造 AI 占位消息（流式更新）
    const aiPlaceholder = {
      role: 'assistant',
      thinking: '',
      content: '',
      result: null,
      streaming: true,
    };

    setMessages((prev) => [...prev, userMessage, aiPlaceholder]);
    if (overrideText === undefined) {
      setInput('');
    }
    const sentFiles = pendingFiles;
    setPendingFiles([]);
    setStreaming(true);

    // 初始化流式内容过滤器（前端兜底，防止标签原文泄漏）
    streamFilterRef.current = createStreamFilter();

    // 给后端的 messages：不包含占位
    // assistant 的结构化问题回传给 AI，避免多轮后模型遗忘已问过的问题与选项语义
    const apiMessages = [...messages, userMessage].map((m) => {
      let content = m.content || '';
      if (m.role === 'assistant' && m.result && m.result.type === 'question') {
        content +=
          '\n[已向用户提出的问题]\n' +
          JSON.stringify({ intro: m.result.intro, questions: m.result.questions });
      }
      return { role: m.role, content, files: m.files };
    });

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await aiChatStream(apiMessages, context || {}, {
        signal: controller.signal,
        useKnowledge,
        onThinking: (chunk) => {
          setMessages((prev) => {
            const next = [...prev];
            const last = next[next.length - 1];
            if (last && last.role === 'assistant') {
              next[next.length - 1] = { ...last, thinking: last.thinking + chunk };
            }
            return next;
          });
        },
        onContent: (chunk) => {
          setMessages((prev) => {
            const next = [...prev];
            const last = next[next.length - 1];
            if (last && last.role === 'assistant') {
              // 前端状态机兜底过滤（后端已保证标签内容不进入 content 流）
              const filtered = streamFilterRef.current
                ? streamFilterRef.current(chunk)
                : chunk;
              if (filtered) {
                next[next.length - 1] = {
                  ...last,
                  content: last.content + filtered,
                };
              }
            }
            return next;
          });
        },
        onResult: (result) => {
          setMessages((prev) => {
            const next = [...prev];
            const last = next[next.length - 1];
            if (last && last.role === 'assistant') {
              next[next.length - 1] = { ...last, result, streaming: false };
            }
            return next;
          });
        },
      });

      // 对话成功结束：知识库开启时自动提取记忆写入知识库
      // 后台执行不阻塞界面，失败静默（不影响对话结果展示）
      if (useKnowledge) {
        extractMemory(apiMessages).catch(() => {});
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        setMessages((prev) => {
          const next = [...prev];
          const last = next[next.length - 1];
          if (last && last.role === 'assistant') {
            next[next.length - 1] = {
              ...last,
              streaming: false,
              content: last.content + '\n\n[已中断]',
            };
          }
          return next;
        });
      } else {
        setError(err.message || 'AI 对话失败');
        setMessages((prev) => {
          const next = [...prev];
          const last = next[next.length - 1];
          if (last && last.role === 'assistant' && !last.content && !last.thinking) {
            // 占位消息没有内容，移除
            next.pop();
          } else if (last && last.role === 'assistant') {
            next[next.length - 1] = { ...last, streaming: false };
          }
          return next;
        });
      }
    } finally {
      sendingRef.current = false;
      setStreaming(false);
      abortRef.current = null;
    }
  };

  // 键盘：Enter 发送，Shift+Enter 换行
  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  // 应用 AI 生成的邮件
  const applyLetter = (letter) => {
    onApplyLetter?.(letter);
  };

  // 渲染 AI 消息中的"追问问题"表单（分步问答，一次一题）
  const renderQuestionForm = (msg) => {
    if (!msg.result || msg.result.type !== 'question') return null;
    const { intro, questions } = msg.result;

    return (
      <QuestionForm
        intro={intro}
        questions={questions}
        disabled={streaming}
        onSubmit={(answers) => {
          // 把答案拼成文本，直接作为用户消息发送给 AI
          const tzOffset = -new Date().getTimezoneOffset();
          const tzSign = tzOffset >= 0 ? '+' : '-';
          const tzH = String(Math.floor(Math.abs(tzOffset) / 60)).padStart(2, '0');
          const tzM = String(Math.abs(tzOffset) % 60).padStart(2, '0');
          const tzLabel = `（用户本地时间 UTC${tzSign}${tzH}:${tzM}）`;
          const answerText = Object.entries(answers)
            .map(([id, val]) => {
              const q = questions.find((x) => x.id === id);
              let valStr = Array.isArray(val) ? val.join('、') : String(val ?? '');
              // 日期/时间答案附上时区标注，避免 AI 误判时刻
              if (q && (q.inputType === 'date' || q.inputType === 'datetime') && valStr) {
                valStr += tzLabel;
              }
              return `${q?.title || id}: ${valStr}`;
            })
            .join('\n');
          handleSend(answerText);
        }}
      />
    );
  };

  // 渲染 AI 消息中的"邮件结果"
  const renderLetterResult = (msg) => {
    if (!msg.result || msg.result.type !== 'letter') return null;
    const { parsed } = msg.result;
    if (!parsed) return null;

    return (
      <div className={styles.letterCard}>
        <div className={styles.letterHeader}>
          <Icon name="mail" size={14} />
          <span>AI 生成的邮件</span>
        </div>
        <div className={styles.letterBody}>
          {parsed.subject && (
            <div className={styles.letterField}>
              <span className={styles.letterLabel}>主题</span>
              <span className={styles.letterValue}>{parsed.subject}</span>
            </div>
          )}
          {parsed.recipients && parsed.recipients.length > 0 && (
            <div className={styles.letterField}>
              <span className={styles.letterLabel}>收件人</span>
              <span className={styles.letterValue}>{parsed.recipients.join(', ')}</span>
            </div>
          )}
          {parsed.cc && parsed.cc.length > 0 && (
            <div className={styles.letterField}>
              <span className={styles.letterLabel}>抄送</span>
              <span className={styles.letterValue}>{parsed.cc.join(', ')}</span>
            </div>
          )}
          {parsed.body && (
            <div className={styles.letterPreview}>
              <HtmlPreview
                html={parsed.body}
                minHeight={80}
                title="AI 邮件预览"
              />
            </div>
          )}
        </div>
        <div className={styles.letterFooter}>
          <button
            type="button"
            className={styles.applyBtn}
            onClick={() => applyLetter(parsed)}
          >
            <Icon name="check" size={14} />
            应用到邮件
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className={styles.panel}>
      <aside className={styles.wrapper} aria-label="AI 写作助手">
      <header className={styles.header}>
        <div className={styles.headerTitle}>
          <Icon name="sparkles" size={16} />
          <span>AI 写作助手</span>
        </div>
        <button
          type="button"
          className={`${styles.knowledgeToggle} ${useKnowledge ? styles.knowledgeToggleOn : ''}`}
          onClick={toggleKnowledge}
          title={useKnowledge ? '知识库已开启：对话会注入你的个人记忆，对话结束后自动学习（点击关闭）' : '知识库已关闭：不注入个人记忆、不自动学习（点击开启）'}
        >
          <Icon name="bookmark" size={12} />
          知识库
        </button>
        <button
          type="button"
          className={styles.closeBtn}
          onClick={onClose}
          aria-label="关闭"
        >
          <Icon name="close" size={16} />
        </button>
      </header>

      <div className={styles.listArea} ref={listRef}>
        {messages.length === 0 ? (
          <div className={styles.empty}>
            <Icon name="sparkles" size={32} />
            <p className={styles.emptyTitle}>让 AI 帮你写邮件</p>
            <p className={styles.emptyHint}>
              告诉我你想写什么邮件，我会先了解清楚需求再动笔
            </p>
            <div className={styles.suggestions}>
              <button
                type="button"
                className={styles.suggestionBtn}
                onClick={() => setInput('帮我写一封感谢信')}
              >
                写一封感谢信
              </button>
              <button
                type="button"
                className={styles.suggestionBtn}
                onClick={() => setInput('帮我写一封工作汇报邮件')}
              >
                工作汇报邮件
              </button>
              <button
                type="button"
                className={styles.suggestionBtn}
                onClick={() => setInput('帮我写一封会议邀请')}
              >
                会议邀请
              </button>
            </div>
          </div>
        ) : (
          <ul className={styles.messages}>
            {messages.map((msg, index) => (
              <li
                key={index}
                className={`${styles.message} ${msg.role === 'user' ? styles.messageUser : styles.messageAi}`}
              >
                <div className={styles.messageAvatar}>
                  <Icon name={msg.role === 'user' ? 'user' : 'sparkles'} size={14} />
                </div>
                <div className={styles.messageBody}>
                  {/* 用户消息 */}
                  {msg.role === 'user' && (
                    <>
                      {msg.content && <p className={styles.messageText}>{msg.content}</p>}
                      {msg.files && msg.files.length > 0 && (
                        <div className={styles.messageFiles}>
                          {msg.files.map((f, i) => (
                            <span key={i} className={styles.messageFile}>
                              <Icon name={f.type === 'image' ? 'image' : 'file'} size={12} />
                              {f.name}
                              <span className={styles.messageFileSize}>
                                {formatFileSize(f.size)}
                              </span>
                            </span>
                          ))}
                        </div>
                      )}
                    </>
                  )}

                  {/* AI 消息 */}
                  {msg.role === 'assistant' && (
                    <>
                      {/* 思考过程（折叠） */}
                      {msg.thinking && (
                        <details className={styles.thinkingBox}>
                          <summary className={styles.thinkingSummary}>
                            <Icon name="info" size={12} />
                            思考过程
                          </summary>
                          <div className={styles.thinkingContent}>
                            <MarkdownContent content={msg.thinking} />
                          </div>
                        </details>
                      )}

                      {/* 内容增量（标签外的引导文本/普通文本，后端已保证不含标签原文） */}
                      {msg.content && (
                        <div className={styles.aiContent}>
                          <MarkdownContent content={msg.content} />
                        </div>
                      )}

                      {/* 流式加载 */}
                      {msg.streaming && !msg.content && !msg.thinking && (
                        <div className={styles.thinkingDots}>
                          <span></span>
                          <span></span>
                          <span></span>
                        </div>
                      )}

                      {/* 结构化结果解析失败兜底：展示标签原文，避免问题内容静默丢失 */}
                      {msg.result && msg.result.type === 'raw' && msg.result.rawText && (
                        <div className={styles.rawFallback}>
                          <div className={styles.rawFallbackHint}>
                            <Icon name="alertTriangle" size={12} />
                            AI 返回的结构化数据解析失败，原始内容如下，可直接复制要点继续对话：
                          </div>
                          <pre className={styles.rawFallbackText}>{msg.result.rawText}</pre>
                        </div>
                      )}

                      {/* 追问问题 */}
                      {msg.result && msg.result.type === 'question' && renderQuestionForm(msg)}

                      {/* 邮件结果 */}
                      {msg.result && msg.result.type === 'letter' && renderLetterResult(msg)}

                      {/* 流式中断提示 */}
                      {msg.streaming && msg.content && (
                        <div className={styles.streamingIndicator}>
                          <Spinner size="sm" />
                          <span>生成中...</span>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {error && (
        <div className={styles.error}>
          <Icon name="alertTriangle" size={14} />
          <span>{error}</span>
        </div>
      )}

      {/* 待上传文件 */}
      {pendingFiles.length > 0 && (
        <div className={styles.pendingFiles}>
          {pendingFiles.map((f, i) => (
            <span key={i} className={styles.pendingFile}>
              <Icon name={f.type === 'image' ? 'image' : 'file'} size={12} />
              {f.name}
              <button
                type="button"
                className={styles.pendingFileRemove}
                onClick={() => removePendingFile(i)}
                aria-label="移除"
              >
                <Icon name="close" size={10} />
              </button>
            </span>
          ))}
        </div>
      )}

      <footer className={styles.footer}>
        <div className={styles.inputWrap}>
          <button
            type="button"
            className={styles.attachBtn}
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading || streaming}
            title="上传文件（5MB 内）"
          >
            {uploading ? <Spinner size="sm" /> : <Icon name="attach" size={16} />}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            className={styles.fileInput}
            onChange={handleFileSelect}
            accept="image/*,.pdf,.txt,.csv,.md,.doc,.docx,.xls,.xlsx,.ppt,.pptx"
          />
          <textarea
            className={styles.textarea}
            placeholder="告诉 AI 你想写什么邮件..."
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            rows={1}
            disabled={streaming}
          />
          {streaming ? (
            <button
              type="button"
              className={styles.stopBtn}
              onClick={abort}
              title="中断生成"
            >
              <Icon name="stop" size={14} />
            </button>
          ) : (
            <button
              type="button"
              className={styles.sendBtn}
              onClick={handleSend}
              disabled={!input.trim() && pendingFiles.length === 0}
              title="发送"
            >
              <Icon name="send" size={14} />
            </button>
          )}
        </div>
        <p className={styles.footerHint}>
          Enter 发送 · Shift+Enter 换行 · AI 会先问清楚需求再写
        </p>
      </footer>
      </aside>
    </div>
  );
}

/**
 * 分步问答表单（一次只显示一个问题，回答后自动进入下一题，全部完成自动提交）
 *
 * @param {string} intro 引导语
 * @param {Array} questions 问题数组
 * @param {boolean} [disabled] 外部禁用（AI 回复流式期间锁定，防答案静默丢失）
 * @param {Function} onSubmit 全部回答完成时的回调 (answers) => void
 *   answers: { [questionId]: answer }
 */
function QuestionForm({ intro, questions, onSubmit, disabled }) {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [answers, setAnswers] = useState({});
  const [submitted, setSubmitted] = useState(false);
  const currentQ = questions[currentIndex];
  const isLast = currentIndex === questions.length - 1;
  const progress = ((currentIndex + 1) / questions.length) * 100;
  // 已提交或 AI 正在回复时锁定整个表单，防止重复提交
  const locked = disabled || submitted;

  const handleAnswer = (answer) => {
    const newAnswers = { ...answers, [currentQ.id]: answer };
    setAnswers(newAnswers);
    if (!isLast) {
      setCurrentIndex(currentIndex + 1);
    } else {
      setSubmitted(true);
      onSubmit(newAnswers);
    }
  };

  const handlePrev = () => {
    if (currentIndex > 0) setCurrentIndex(currentIndex - 1);
  };

  return (
    <div className={styles.questionCard}>
      {intro && <p className={styles.questionIntro}>{intro}</p>}

      <div className={styles.questionProgress}>
        <div className={styles.progressTrack}>
          <div
            className={styles.progressFill}
            style={{ width: progress + '%' }}
          />
        </div>
        <span className={styles.progressText}>
          {currentIndex + 1} / {questions.length}
        </span>
      </div>

      <QuestionField
        key={currentQ.id}
        question={currentQ}
        initialAnswer={answers[currentQ.id]}
        onAnswer={handleAnswer}
        onPrev={handlePrev}
        isFirst={currentIndex === 0}
        isLast={isLast}
        disabled={locked}
      />

      {submitted && (
        <div className={styles.submittedHint}>已完成回答，等待 AI 处理...</div>
      )}
    </div>
  );
}

/**
 * 单个问题字段组件（分步问答中的单题）
 *
 * @param {Object} question 问题定义
 * @param {*} initialAnswer 初始答案（返回上一题时恢复之前的选择）
 * @param {Function} onAnswer 回答回调 (answer) => void
 * @param {Function} onPrev 返回上一题回调
 * @param {boolean} isFirst 是否第一题（禁用"上一题"按钮）
 * @param {boolean} isLast 是否最后一题（按钮文字变为"提交"）
 * @param {boolean} [disabled] 是否禁用（已提交/AI 回复中时锁定）
 */
function QuestionField({ question, initialAnswer, onAnswer, onPrev, isFirst, isLast, disabled }) {
  const [value, setValue] = useState(
    initialAnswer !== undefined
      ? initialAnswer
      : question.inputType === 'multiple'
        ? []
        : ''
  );
  const [otherText, setOtherText] = useState('');

  // 必填校验："其他"选项要求必须填写文本，防止提交空答案
  const isEmpty = Array.isArray(value)
    ? value.length === 0
    : value === '__other__'
      ? !otherText.trim()
      : !value;
  const canSubmit = !disabled && (!question.required || !isEmpty);

  const handleSubmit = () => {
    if (!canSubmit) return;
    let answer = value;
    if (question.allowOther && value === '__other__') {
      answer = otherText.trim();
    }
    onAnswer(answer);
  };

  return (
    <div className={styles.questionField}>
      <div className={styles.questionTitle}>
        {question.title}
        {question.required && <span className={styles.required}>*</span>}
      </div>
      {question.description && (
        <p className={styles.questionDesc}>{question.description}</p>
      )}

      {(question.inputType === 'single' || question.inputType === 'multiple') && (
        <div className={styles.options}>
          {question.options.map((opt) => {
            const selected =
              question.inputType === 'single'
                ? value === opt
                : Array.isArray(value) && value.includes(opt);
            return (
              <button
                key={opt}
                type="button"
                className={`${styles.option} ${selected ? styles.optionSelected : ''}`}
                disabled={disabled}
                onClick={() => {
                  if (question.inputType === 'single') {
                    setValue(opt);
                  } else {
                    setValue((prev) =>
                      Array.isArray(prev) && prev.includes(opt)
                        ? prev.filter((v) => v !== opt)
                        : [...(prev || []), opt]
                    );
                  }
                }}
              >
                <span className={styles.optionIndicator}>
                  {selected && <Icon name="check" size={10} />}
                </span>
                {opt}
              </button>
            );
          })}
          {question.allowOther && (
            <button
              type="button"
              className={`${styles.option} ${value === '__other__' ? styles.optionSelected : ''}`}
              disabled={disabled}
              onClick={() => setValue('__other__')}
            >
              <span className={styles.optionIndicator}>
                {value === '__other__' && <Icon name="check" size={10} />}
              </span>
              其他
            </button>
          )}
        </div>
      )}

      {question.allowOther && value === '__other__' && (
        <input
          type="text"
          className={styles.otherInput}
          placeholder={question.placeholder || '请输入...'}
          value={otherText}
          disabled={disabled}
          onChange={(e) => setOtherText(e.target.value)}
        />
      )}

      {question.inputType === 'text' && (
        <input
          type="text"
          className={styles.textInput}
          placeholder={question.placeholder || '请输入...'}
          value={value}
          disabled={disabled}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && canSubmit) {
              e.preventDefault();
              handleSubmit();
            }
          }}
        />
      )}

      {(question.inputType === 'date' || question.inputType === 'datetime') && (
        <input
          type={question.inputType === 'datetime' ? 'datetime-local' : 'date'}
          className={styles.textInput}
          value={value}
          disabled={disabled}
          onChange={(e) => setValue(e.target.value)}
        />
      )}

      <div className={styles.questionActions}>
        <button
          type="button"
          className={styles.prevBtn}
          onClick={onPrev}
          disabled={disabled || isFirst}
        >
          <Icon name="arrowLeft" size={14} />
          上一题
        </button>
        <button
          type="button"
          className={styles.submitAnswerBtn}
          onClick={handleSubmit}
          disabled={!canSubmit}
        >
          {isLast ? '提交' : '下一题'}
          <Icon name={isLast ? 'check' : 'arrowRight'} size={14} />
        </button>
      </div>
    </div>
  );
}
