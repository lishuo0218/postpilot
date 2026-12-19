/**
 * AI 助手页面
 *
 * 与「写信助手」不同：这里走 Agent 的 ReAct 循环，模型会真实调用 21 个工具
 * （查邮件、搜索、分析、回复、转发、提醒等），并把每一步执行过程实时展示出来。
 */

import { useState, useRef, useEffect, useCallback, useImperativeHandle } from 'react';
import { useWorkspace, displayName } from '../lib/workspace'
import { useAuth } from '../lib/useAuth'
import { escapeHtml } from '../lib/utils'
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { useToast } from '../lib/useToast';
import { agentChatStream } from '../lib/agentApi';
import { subscribe } from '../lib/wsClient';
import styles from './Assistant.module.css';

const EXAMPLES = ['生成今日邮件简报', '查看未读邮件', '整理需要回复的邮件', '列出我的提醒'];

function formatJson(value) {
  if (value === null || value === undefined) return '';
  try {
    return JSON.stringify(value);
  } catch {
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

/**
 * Agent 提问卡片：展示问题与候选项，支持单选 / 多选 / 自由输入
 * 用户作答后作为新的用户消息发送，Agent 据此继续执行
 */
function AskUserCard({ askUser, disabled, onAnswer }) {
  const question = askUser.question || '';
  const options = Array.isArray(askUser.options) ? askUser.options : [];
  const multi = !!askUser.multi_select;
  const [selected, setSelected] = useState(() => new Set());
  const [custom, setCustom] = useState('');

  function toggle(index) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (multi) {
        if (next.has(index)) next.delete(index);
        else next.add(index);
      } else {
        if (next.has(index)) next.clear();
        else { next.clear(); next.add(index); }
      }
      return next;
    });
  }

  function submit(preset) {
    let answer = preset;
    if (answer === undefined) {
      if (options.length > 0 && !custom.trim()) {
        if (selected.size === 0) return;
        answer = Array.from(selected)
          .sort((a, b) => a - b)
          .map((i) => options[i])
          .join('；');
      } else {
        answer = custom.trim();
      }
    }
    if (!answer) return;
    onAnswer(answer);
  }

  return (
    <div className={styles.askCard}>
      <div className={styles.askTitle}>
        <Icon name="helpCircle" size={15} />
        需要你的补充
      </div>
      <div className={styles.askQuestion}>{question}</div>

      {options.length > 0 && (
        <div className={styles.askOptions}>
          {options.map((option, index) => {
            const active = selected.has(index);
            return (
              <button
                key={option}
                type="button"
                className={active ? `${styles.askOption} ${styles.askOptionActive}` : styles.askOption}
                onClick={() => {
                  if (multi) toggle(index);
                  else submit(option);
                }}
                disabled={disabled}
                data-disabled-reason="只能回答当前待处理的问题"
              >
                <span className={styles.askOptionIndex}>{multi ? (active ? '✓' : '') : index + 1}</span>
                {option}
              </button>
            );
          })}
        </div>
      )}

      <div className={styles.askFooter}>
        <input
          className={styles.askInput}
          value={custom}
          placeholder={options.length > 0 ? '也可以直接输入你的回答…' : '请输入你的回答…'}
          onChange={(e) => setCustom(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          disabled={disabled}
        />
        {(options.length === 0 || multi || custom.trim()) && (
          <Button size="sm" icon="send" onClick={() => submit()} disabled={disabled} data-disabled-reason="只能回答当前待处理的问题">
            回答
          </Button>
        )}
      </div>

      {multi && selected.size > 0 && (
        <Button size="sm" variant="outline" onClick={() => submit()} disabled={disabled} data-disabled-reason="只能回答当前待处理的问题">
          提交所选（{selected.size} 项）
        </Button>
      )}
    </div>
  );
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

export default function AssistantPage({ ref, visible }) {
  const { compose, refreshMail } = useWorkspace()
  const { user } = useAuth()
  const toast = useToast();
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [learnToastText, setLearnToastText] = useState('');
  const abortRef = useRef(null);
  const listRef = useRef(null);

  // 自动滚动到底部
  useEffect(() => {
    if (visible && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [messages, visible]);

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
    async (overrideText, reply) => {
      const content = (overrideText === undefined ? input : overrideText).trim();
      if (streaming || abortRef.current) { toast.info('请等待当前回答完成'); return }
      if (!content) return;

      setInput('');

      const userMsg = { role: 'user', content };
      const history = messages
        .filter((m) => m.role === 'user' || (m.role === 'assistant' && m.content))
        .map((m) => ({ role: m.role, content: m.content }));

      setMessages((prev) => [
        ...prev,
        userMsg,
        { role: 'assistant', content: '', steps: [], progress: '', pending: true, reply },
      ]);
      setStreaming(true);

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const result = await agentChatStream([...history, userMsg], {
          signal: controller.signal,
          onResponseStart: () => {
            updateLast((last) => ({ ...last, content: '', progress: '' }));
          },
          onDelta: (content) => {
            updateLast((last) => ({ ...last, content: last.content + content, progress: '' }));
          },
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
              askUser: data.askUser || null,
              references: Array.isArray(data.references) ? data.references : [],
              pending: false,
              progress: '',
            }));
          },
        });
        if (!result && !controller.signal.aborted) throw new Error('回答中断，请重试')
        refreshMail()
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
    [input, messages, streaming, toast, updateLast, refreshMail]
  );

  const handleStop = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
    }
  }, []);

  const handleClear = useCallback(() => {
    handleStop();
    setMessages([]);
    setInput('');
  }, [handleStop]);

  useImperativeHandle(ref, () => ({ send: handleSend, clear: handleClear }))
  useEffect(() => () => abortRef.current?.abort(), [])

  // 订阅 WebSocket 知识库更新反馈（全局对话沉淀新记忆时给出轻量提示）
  useEffect(() => {
    let timer = null;
    const unsub = subscribe('knowledge_updated', (data) => {
      if (!data || data.sourceType !== 'agent_chat') return;
      const total = (data.addedCount || 0) + (data.updatedCount || 0);
      if (total > 0) {
        setLearnToastText(`已自动记住 ${total} 条知识到个人知识库`);
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => setLearnToastText(''), 5000);
      }
    });
    return () => {
      unsub();
      if (timer) clearTimeout(timer);
    };
  }, []);

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <div className={styles.page}>
      <div className={styles.chat}>
        <div className={styles.list} ref={listRef}>
          {messages.length === 0 ? (
            <div className={styles.empty}>
              <div className={styles.emptyIcon}>
                <Icon name="sparkles" size={36} strokeWidth={1.5} />
              </div>
              <h3 className={styles.emptyTitle}>{displayName(user)}，需要我帮你做什么？</h3>
              <p className={styles.emptyDesc}>
                整理来信、查找邮件，或安排提醒。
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

                    {Array.isArray(msg.references) && msg.references.length > 0 && (
                      <details className={styles.referencesBox}>
                        <summary className={styles.referencesSummary}>
                          <Icon name="bookmark" size={13} />
                          已参考 {msg.references.length} 条知识库记忆
                        </summary>
                        <ul className={styles.referencesList}>
                          {msg.references.map((r, ri) => (
                            <li key={r.key || ri} className={styles.referenceItem}>
                              <span className={styles.referenceTag}>{r.moduleLabel}</span>
                              <span className={styles.referenceTitle}>{r.title}</span>
                              {r.snippet && (
                                <span className={styles.referenceSnippet}> — {r.snippet}</span>
                              )}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}

                    {msg.progress && (
                      <div className={styles.progress}>
                        <span className={styles.progressDot} />
                        {msg.progress}
                      </div>
                    )}

                    {msg.content && <div className={styles.agentText}>{msg.content}</div>}

                    {!msg.pending && msg.content && !msg.askUser && <button className="action tinted" onClick={() => compose({
                      ...msg.reply,
                      plain: true, plainText: msg.content,
                      body: escapeHtml(msg.content).replaceAll('\n', '<br>'),
                    })}>放入写信窗口</button>}

                    {!msg.pending && msg.askUser && (
                      <AskUserCard
                        askUser={msg.askUser}
                        disabled={streaming || index !== messages.length - 1}
                        onAnswer={handleSend}
                      />
                    )}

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
          {learnToastText && (
            <div className={styles.learnBanner}>
              <Icon name="check" size={13} />
              <span>{learnToastText}</span>
            </div>
          )}
          <textarea
            className={styles.input}
            value={input}
            rows={2}
            placeholder="问问 PostPilot…"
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
                data-tooltip="发送" data-shortcut="Enter" data-disabled-reason="请先输入消息"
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
