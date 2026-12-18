/**
 * AI 写作助手
 *
 * 功能：
 * - 停靠在页面最右侧的侧栏面板（由父级放置在布局列中，非遮罩抽屉；关闭时父级仅隐藏不卸载，对话状态保留）
 * - 聊天消息列表（用户/AI 区分）
 * - SSE 流式输出（思考过程 + 内容增量）
 * - AI 回复内容/思考过程支持 Markdown 渲染（GFM 扩展 + 代码块复制按钮）
 * - 文件上传（图片/PDF/Word/Excel 等）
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
// result.type: 'letter' | 'raw'

/**
 * 创建流式内容过滤器（前端兜底，防止结果标签原文泄漏到 content）
 *
 * 后端已通过标签边界识别保证标签内容不进入 content 流，此过滤器作为双保险：
 * 一旦后端遗漏，前端状态机仍能拦截标签原文，确保用户永远看不到标记符。
 *
 * 支持的结果标签：<letter>（信件）、<ask>（提问工具）
 *
 * 状态机逻辑：
 * - 不在标签内时：寻找任一结果标签的开始标签；标签前的文本正常输出，
 *   末尾若出现可能是标签前缀的 '<' 片段则保留待下一个 chunk 确认
 * - 在标签内时：寻找对应闭合标签，标签内内容全部丢弃；保留末尾待确认的闭合标签前缀
 *
 * @returns {(chunk: string) => string} 过滤函数，返回应显示的干净文本增量
 */
function createStreamFilter() {
  const tags = ['letter', 'ask'];
  let buffer = '';
  let openTag = null; // 'letter' | 'ask' | null

  function isPrefix(str, tag) {
    const full = '<' + tag + '>';
    return str.length > 0 && str.length < full.length && full.startsWith(str);
  }

  return function filter(chunk) {
    buffer += chunk;
    let output = '';

    while (buffer) {
      if (openTag) {
        // 在标签内，寻找对应的闭合标签
        const close = '</' + openTag + '>';
        const idx = buffer.indexOf(close);
        if (idx !== -1) {
          // 找到闭合标签，丢弃标签内容，继续处理剩余
          buffer = buffer.substring(idx + close.length);
          openTag = null;
        } else {
          // 还没闭合，保留末尾可能是闭合标签前缀的部分
          const safe = buffer.length - close.length;
          if (safe > 0) buffer = buffer.substring(safe);
          break;
        }
      } else {
        // 不在标签内，寻找最早出现的开始标签
        let bestIdx = -1;
        let bestTag = null;
        for (const tag of tags) {
          const i = buffer.indexOf('<' + tag + '>');
          if (i !== -1 && (bestIdx === -1 || i < bestIdx)) {
            bestIdx = i;
            bestTag = tag;
          }
        }

        if (bestIdx !== -1) {
          output += buffer.substring(0, bestIdx);
          buffer = buffer.substring(bestIdx + ('<' + bestTag + '>').length);
          openTag = bestTag;
        } else {
          // 检查末尾是否有未完成的标签前缀（如 '<le'、'<as'）
          const lastLt = buffer.lastIndexOf('<');
          if (lastLt !== -1) {
            const tail = buffer.substring(lastLt);
            const tailIsPrefix = tags.some((tag) => isPrefix(tail, tag));
            if (tailIsPrefix) {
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
          aria-label="复制代码"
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
  pre: ({ node: _node, ...props }) => <CodeBlock {...props} />,
  a: ({ node: _node, ...props }) => (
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

/**
 * 提问工具结果卡片（result.type === 'ask'）
 *
 * AI 需求未确认时通过提问工具向用户发起澄清，支持一轮多个问题、多轮追问：
 * - 每题带选项：单选点选即选中，多选（multiSelect）可点选多个
 * - 每题无选项（开放式）：文本输入框自由作答
 * - 全部题目作答后点"发送回答"，按编号合并为一条用户消息发送
 *
 * @param {Object} props
 * @param {Object} props.result msg.result（type: 'ask'，parsed: { questions: [{ question, options, multiSelect }] }）
 * @param {boolean} props.answered 用户是否已回答（提交后标记，防止重复提交）
 * @param {boolean} props.disabled 禁用交互（AI 正在流式回复时）
 * @param {Function} props.onAnswer (answerText) => void 回答回调
 */
function AskCard({ result, answered, disabled, onAnswer }) {
  const questions = (result.parsed && result.parsed.questions) || [];
  // answers: 题目下标 → 回答文本（选项题为所选文本、多选以"、"连接；开放题为输入内容）
  const [answers, setAnswers] = useState({});

  if (!questions.length) return null;
  const locked = answered || disabled;
  const answeredCount = questions.filter((q, i) => (answers[i] || '').trim()).length;
  const allAnswered = answeredCount === questions.length;

  const selectedOf = (qi) => (answers[qi] || '').split('、').filter(Boolean);

  const selectOption = (qi, opt) => {
    setAnswers((prev) => ({ ...prev, [qi]: opt }));
  };

  const toggleOption = (qi, opt) => {
    setAnswers((prev) => {
      const cur = (prev[qi] || '').split('、').filter(Boolean);
      const next = cur.includes(opt) ? cur.filter((o) => o !== opt) : [...cur, opt];
      return { ...prev, [qi]: next.join('、') };
    });
  };

  const setOpenAnswer = (qi, text) => {
    setAnswers((prev) => ({ ...prev, [qi]: text }));
  };

  const submit = () => {
    const text = questions
      .map((q, i) => `${i + 1}. ${(answers[i] || '').trim()}`)
      .join('\n');
    if (allAnswered) onAnswer(text);
  };

  return (
    <div className={styles.askCard}>
      <div className={styles.askHeader}>
        <Icon name="info" size={14} />
        <span>
          AI 想先和你确认需求（{questions.length} 个问题
          {answeredCount > 0 ? `，已答 ${answeredCount}/${questions.length}` : ''}）
        </span>
      </div>
      {questions.map((q, qi) => (
        <div className={styles.askItem} key={qi}>
          <p className={styles.askQuestion}>
            {qi + 1}. {q.question}
          </p>
          {(q.options || []).length > 0 && (
            <div className={styles.askOptions}>
              {q.options.map((opt, oi) => {
                const selected = selectedOf(qi).includes(opt);
                return (
                  <button
                    key={oi}
                    type="button"
                    className={`${styles.askOptionBtn} ${selected ? styles.askOptionBtnActive : ''}`}
                    disabled={locked}
                    data-disabled-reason={answered ? '已提交回答' : '请等待助手完成回复'}
                    onClick={() =>
                      q.multiSelect ? toggleOption(qi, opt) : selectOption(qi, opt)
                    }
                  >
                    {q.multiSelect && (
                      <Icon name={selected ? 'check' : 'close'} size={12} />
                    )}
                    {opt}
                  </button>
                );
              })}
            </div>
          )}
          {(q.options || []).length === 0 && (
            <textarea
              className={styles.askInput}
              value={answers[qi] || ''}
              onChange={(e) => setOpenAnswer(qi, e.target.value)}
              disabled={locked}
              rows={1}
              placeholder="请输入你的回答"
            />
          )}
        </div>
      ))}
      {!locked && (
        <button
          type="button"
          className={styles.askSubmitBtn}
          disabled={!allAnswered}
          onClick={submit}
          data-tooltip="发送全部回答" data-disabled-reason="请先回答所有问题"
        >
          发送回答（{answeredCount}/{questions.length}）
        </button>
      )}
      {locked && answered && (
        <p className={styles.askHint}>已回答，等待 AI 继续...</p>
      )}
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
  const [learnNotice, setLearnNotice] = useState(null); // { status: 'learning' | 'done', text: string }
  const learnTimerRef = useRef(null);
  const abortRef = useRef(null);
  const sendingRef = useRef(false); // 同步发送锁，防双击/重复提交竞态
  // 知识库开关：开启时对话注入个人记忆，对话结束后自动提取记忆（localStorage 持久化，默认开启）
  const [useKnowledge, setUseKnowledge] = useState(() => {
    try {
      return localStorage.getItem('ai_use_knowledge') !== '0';
    } catch {
      return true;
    }
  });

  const toggleKnowledge = () => {
    setUseKnowledge((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('ai_use_knowledge', next ? '1' : '0');
      } catch {}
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

  // 发送消息（overrideText 供提问卡片点选选项时直接指定发送内容）
  const handleSend = async (overrideText) => {
    if (sendingRef.current) return; // 同步锁：React state 更新是异步的，双击窗口内靠它拦截
    const text = (typeof overrideText === 'string' ? overrideText : input).trim();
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
      references: [],
      result: null,
      streaming: true,
    };

    setMessages((prev) => [...prev, userMessage, aiPlaceholder]);
    setInput('');
    setPendingFiles([]);
    setStreaming(true);

    // 初始化流式内容过滤器（前端兜底，防止标签原文泄漏）
    streamFilterRef.current = createStreamFilter();

    // 给后端的 messages：不包含占位
    const apiMessages = [...messages, userMessage].map((m) => ({
      role: m.role,
      content: m.content || '',
      files: m.files,
    }));

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await aiChatStream(apiMessages, context || {}, {
        signal: controller.signal,
        useKnowledge,
        onReferences: (references) => {
          setMessages((prev) => {
            const next = [...prev];
            const last = next[next.length - 1];
            if (last && last.role === 'assistant') {
              next[next.length - 1] = { ...last, references };
            }
            return next;
          });
        },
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
              const patch = { result, streaming: false };
              // 提问内容写入消息正文：后续轮次请求会带上对话历史，
              // 这样 AI 才能对照编号理解用户对每个问题的回答（界面渲染时会隐藏该正文，只显示提问卡片）
              if (
                result.type === 'ask' &&
                result.parsed &&
                Array.isArray(result.parsed.questions) &&
                result.parsed.questions.length > 0
              ) {
                const summary = result.parsed.questions
                  .map((q, i) => `${i + 1}. ${q.question}`)
                  .join('\n');
                patch.content =
                  (last.content ? last.content + '\n\n' : '') +
                  '【AI 需要你确认的问题】\n' + summary;
              }
              next[next.length - 1] = { ...last, ...patch };
            }
            return next;
          });
        },
      });

      // 对话成功结束：知识库开启时自动提取记忆写入知识库，并给出轻量状态反馈
      if (useKnowledge) {
        if (learnTimerRef.current) clearTimeout(learnTimerRef.current);
        setLearnNotice({ status: 'learning', text: '正在沉淀对话记忆…' });
        const memoryMessages = apiMessages.map(({ role, content }) => ({ role, content }));
        extractMemory(memoryMessages)
          .then((res) => {
            const total = (res?.added?.length || 0) + (res?.updated?.length || 0);
            if (total > 0) {
              setLearnNotice({
                status: 'done',
                text: res.summary || `已自动记住 ${total} 条知识`,
              });
              learnTimerRef.current = setTimeout(() => setLearnNotice(null), 5000);
            } else {
              setLearnNotice(null);
            }
          })
          .catch(() => {
            setLearnNotice(null);
          });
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

  // 提交提问卡片的全部回答：标记该条 AI 消息已回答，并把合并后的回答作为用户消息发送
  const handleAskAnswer = (msgIndex, answerText) => {
    setMessages((prev) => {
      const next = [...prev];
      const msg = next[msgIndex];
      if (msg && msg.role === 'assistant' && msg.result && msg.result.parsed) {
        next[msgIndex] = {
          ...msg,
          result: {
            ...msg.result,
            parsed: { ...msg.result.parsed, answered: true },
          },
        };
      }
      return next;
    });
    handleSend(answerText);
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
          aria-pressed={useKnowledge}
          data-tooltip={useKnowledge ? '关闭知识库' : '开启知识库'}
          data-tip-detail="开启后，助手会参考个人记忆，并在对话结束后学习新信息。"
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
              告诉我你想写什么邮件，我会先和你确认需求，再帮你写好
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
                      {/* 引用的知识库记忆（透明可展开） */}
                      {Array.isArray(msg.references) && msg.references.length > 0 && (
                        <details className={styles.referencesBox}>
                          <summary className={styles.referencesSummary}>
                            <Icon name="bookmark" size={12} />
                            已参考 {msg.references.length} 条知识库记忆
                          </summary>
                          <ul className={styles.referencesList}>
                            {msg.references.map((ref, ri) => (
                              <li key={ref.key || ri} className={styles.referenceItem}>
                                <span className={styles.referenceTag}>{ref.moduleLabel}</span>
                                <span className={styles.referenceTitle}>{ref.title}</span>
                                {ref.snippet && (
                                  <span className={styles.referenceSnippet}> — {ref.snippet}</span>
                                )}
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}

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

                      {/* 内容增量（标签外的引导文本/普通文本，后端已保证不含标签原文）
                          提问轮次的正文只用于对话历史携带问题列表，界面由提问卡片展示，此处不再重复渲染 */}
                      {msg.content && !(msg.result && msg.result.type === 'ask') && (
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

                      {/* 提问工具结果：AI 需求未确认时向用户发起澄清（支持一轮多问、多轮追问） */}
                      {msg.result && msg.result.type === 'ask' && (
                        <AskCard
                          result={msg.result}
                          answered={!!(msg.result.parsed && msg.result.parsed.answered)}
                          disabled={streaming}
                          onAnswer={(answerText) => handleAskAnswer(index, answerText)}
                        />
                      )}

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

      {learnNotice && (
        <div className={styles.learnNotice}>
          {learnNotice.status === 'learning' ? <Spinner size="sm" /> : <Icon name="check" size={13} />}
          <span>{learnNotice.text}</span>
        </div>
      )}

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
            aria-label="上传文件" data-tip-detail="每个文件最多 5 MB"
            data-disabled-reason={uploading ? '文件正在上传' : '请等待助手完成回复'}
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
              aria-label="中断生成"
            >
              <Icon name="stop" size={14} />
            </button>
          ) : (
            <button
              type="button"
              className={styles.sendBtn}
              onClick={handleSend}
              disabled={!input.trim() && pendingFiles.length === 0}
              aria-label="发送" data-shortcut="Enter" data-disabled-reason="请先输入消息或添加文件"
            >
              <Icon name="send" size={14} />
            </button>
          )}
        </div>
        <p className={styles.footerHint}>
          Enter 发送 · Shift+Enter 换行
        </p>
      </footer>
      </aside>
    </div>
  );
}
