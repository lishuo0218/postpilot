/**
 * AI 助手页面
 *
 * 与「写信助手」不同：这里走 Agent 的 ReAct 循环，模型会真实调用 21 个工具
 * （查邮件、搜索、分析、回复、转发、提醒等），并把每一步执行过程实时展示出来。
 */

import { useState, useRef, useEffect, useCallback } from 'react';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { useToast } from '../components/Toast';
import { agentChatStream } from '../lib/agentApi';
import styles from './Assistant.module.css';

const EXAMPLES = [
  '帮我看看最新 5 封邮件，按紧急程度排序',
  '搜索有关「会议」的邮件，并总结要点',
  '现在有多少封未读邮件？挑一封最紧急的帮我分析',
  '把最新一封邮件转发给李四',
];

function formatJson(value) {
  if (value === null || value === undefined) return '';
  try {
    return JSON.stringify(value);
  } catch (e) {
    return String(value);
  }
}

function StepStatus({ status }) {
  if (status === 'running') {
    return <span className={styles.statusRunning}>执行中</span>;
  }
  if (status === 'confirm') {
    return <span className={styles.statusConfirm}>待确认</span>;
  }
  if (status === 'failed') {
    return <span className={styles.statusFailed}>失败</span>;
  }
  return <span className={styles.statusDone}>完成</span>;
}

function ToolSteps({ steps }) {
  if (!steps || steps.length === 0) return null;

  return (
    <div className={styles.steps}>
      <div className={styles.stepsTitle}>
        <Icon name="sparkles" size={14} />
        执行过程
      </div>
      {steps.map((step, index) => (
        <details
          key={step.id || step.name + index}
          className={styles.step}
          defaultOpen
        >
          <summary className={styles.stepSummary}>
            <span className={styles.stepIndex}>{index + 1}</span>
            <span className={styles.stepLabel}>{step.label || step.name}</span>
            <StepStatus status={step.status} />
          </summary>
          <div className={styles.stepBody}>
            <div className={styles.stepRow}>
              <span className={styles.stepRowKey}>工具</span>
              <code className={styles.stepCode}>{step.name}</code>
            </div>
            <div className={styles.stepRow}>
              <span className={styles.stepRowKey}>参数</span>
              <code className={styles.stepCode}>{formatJson(step.arguments) || '—'}</code>
            </div>
            {step.summary && (
              <div className={styles.stepRow}>
                <span className={styles.stepRowKey}>结果</span>
                <code className={styles.stepCode}>{step.summary}</code>
              </div>
            )}
          </div>
        </details>
      ))}
    </div>
  );
}

export default function AssistantPage() {
  const toast = useToast();
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const abortRef = useRef(null);
  const listRef = useRef(null);

  // 自动滚动到底部
  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [messages]);

  // 只更新最后一条助手消息
  const updateLast = useCallback((updater) => {
    setMessages((prev) => {
      if (prev.length === 0) return prev;
      const next = prev.slice();
      const last = next[next.length - 1];
      if (!last || last.role !== 'assistant') return prev;
      next[next.length - 1] = updater(last);
      return next;
    });
  }, []);

  const handleSend = useCallback(
    async (overrideText) => {
      const content = (overrideText === undefined ? input : overrideText).trim();
      if (!content || streaming) return;

      setInput('');

      const userMsg = { role: 'user', content };
      const history = messages
        .filter((m) => m.role === 'user' || (m.role === 'assistant' && m.content))
        .map((m) => ({ role: m.role, content: m.content }));

      setMessages((prev) => [
        ...prev,
        userMsg,
        { role: 'assistant', content: '', steps: [], progress: '', pending: true },
      ]);
      setStreaming(true);

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        await agentChatStream([...history, userMsg], {
          signal: controller.signal,
          onProgress: (message) => {
            updateLast((last) => ({ ...last, progress: message }));
          },
          onToolStart: (payload) => {
            updateLast((last) => ({
              ...last,
              progress: '',
              steps: [
                ...(last.steps || []),
                {
                  id: payload.id,
                  name: payload.name,
                  label: payload.label,
                  arguments: payload.arguments,
                  status: 'running',
                },
              ],
            }));
          },
          onToolResult: (payload) => {
            updateLast((last) => ({
              ...last,
              steps: (last.steps || []).map((step) =>
                step.id === payload.id
                  ? {
                      ...step,
                      status: payload.needsConfirmation
                        ? 'confirm'
                        : payload.success
                          ? 'success'
                          : 'failed',
                      summary: payload.summary,
                    }
                  : step
              ),
            }));
          },
          onFinal: (data) => {
            updateLast((last) => ({
              ...last,
              content: data.content || '',
              pending: false,
              progress: '',
            }));
          },
        });
      } catch (err) {
        if (err.name === 'AbortError') {
          updateLast((last) => ({ ...last, pending: false, progress: '' }));
        } else {
          const message = err.message || '执行失败';
          updateLast((last) => ({ ...last, pending: false, progress: '', error: message }));
          toast.error(message);
        }
      } finally {
        abortRef.current = null;
        setStreaming(false);
        updateLast((last) => (last.pending ? { ...last, pending: false } : last));
      }
    },
    [input, messages, streaming, toast, updateLast]
  );

  const handleStop = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setStreaming(false);
  }, []);

  const handleClear = useCallback(() => {
    handleStop();
    setMessages([]);
    setInput('');
  }, [handleStop]);

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <div className={styles.page}>
      <PageHeader
        title="AI 助手"
        description="自然语言驱动，模型会真实调用工具完成查邮件、分析、回复、转发等任务"
        actions={
          <Button
            variant="ghost"
            size="sm"
            icon="trash"
            onClick={handleClear}
            disabled={messages.length === 0 && !streaming}
          >
            清空对话
          </Button>
        }
      />

      <div className={styles.chat}>
        <div className={styles.list} ref={listRef}>
          {messages.length === 0 ? (
            <div className={styles.empty}>
              <div className={styles.emptyIcon}>
                <Icon name="sparkles" size={36} strokeWidth={1.5} />
              </div>
              <h3 className={styles.emptyTitle}>试试这样问</h3>
              <p className={styles.emptyDesc}>
                每次回答都会展示工具名、参数和结果，工具调用过程完全可见。
              </p>
              <div className={styles.examples}>
                {EXAMPLES.map((example) => (
                  <button
                    key={example}
                    type="button"
                    className={styles.example}
                    onClick={() => handleSend(example)}
                  >
                    <Icon name="arrowRight" size={14} />
                    <span>{example}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg, index) =>
              msg.role === 'user' ? (
                <div key={index} className={styles.userRow}>
                  <div className={styles.userBubble}>{msg.content}</div>
                  <div className={styles.avatar}>
                    <Icon name="user" size={16} />
                  </div>
                </div>
              ) : (
                <div key={index} className={styles.agentRow}>
                  <div className={styles.agentAvatar}>
                    <Icon name="sparkles" size={16} />
                  </div>
                  <div className={styles.agentBody}>
                    <ToolSteps steps={msg.steps} />

                    {msg.progress && (
                      <div className={styles.progress}>
                        <span className={styles.progressDot} />
                        {msg.progress}
                      </div>
                    )}

                    {msg.content && <div className={styles.agentText}>{msg.content}</div>}

                    {msg.pending && !msg.content && !msg.progress && (
                      <div className={styles.progress}>
                        <span className={styles.progressDot} />
                        思考中…
                      </div>
                    )}

                    {msg.error && (
                      <div className={styles.errorBox}>
                        <Icon name="alertTriangle" size={15} />
                        {msg.error}
                      </div>
                    )}
                  </div>
                </div>
              )
            )
          )}
        </div>

        <div className={styles.composer}>
          <textarea
            className={styles.input}
            value={input}
            rows={2}
            placeholder="用一句话描述你的需求，例如：把最新一封邮件总结一下并转发给李四"
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={streaming}
          />
          <div className={styles.composerFooter}>
            <span className={styles.hint}>Enter 发送 · Shift + Enter 换行</span>
            {streaming ? (
              <Button variant="outline" size="sm" icon="stop" onClick={handleStop}>
                停止
              </Button>
            ) : (
              <Button
                size="sm"
                icon="send"
                onClick={() => handleSend()}
                disabled={!input.trim()}
              >
                发送
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
