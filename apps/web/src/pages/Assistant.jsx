/**
 * AI 助手页面
 *
 * 通过流式事件展示 Agent 的工具调用、操作确认和提问。
 */

import { lazy, Suspense, useState, useRef, useEffect, useCallback, useImperativeHandle } from 'react';
import { useWorkspace, displayName } from '../lib/workspace'
import { useAuth } from '../lib/useAuth'
import { escapeHtml } from '../lib/utils'
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { useToast } from '../lib/useToast';
import { agentChatStream, toolResultDescription } from '../lib/agentApi';
import { subscribe } from '../lib/wsClient';
import { AskUserCard, ConfirmationCard, ToolSteps } from './AssistantActivity';
import styles from './Assistant.module.css';

const EXAMPLES = ['生成今日邮件简报', '查看未读邮件', '整理需要回复的邮件', '列出我的提醒'];
const MarkdownContent = lazy(() => import('../components/MarkdownContent'));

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
  const followLatest = useRef(true);

  // 自动滚动到底部
  useEffect(() => {
    if (visible && listRef.current && followLatest.current) {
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
    async (overrideText, reply, response) => {
      const content = (overrideText === undefined ? input : overrideText).trim();
      if (streaming || abortRef.current) { toast.info('请等待当前回答完成'); return }
      if (!content) return;

      setInput('');
      followLatest.current = true;

      const userMsg = { role: 'user', content };
      const history = messages
        .filter((m) => m.role === 'user' || (m.role === 'assistant' && m.content))
        .map((m) => ({ role: m.role, content: m.content }));

      setMessages((prev) => [
        ...(response ? prev.map((message, index) => (
          index === prev.length - 1 ? { ...message, response } : message
        )) : prev),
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
                step.id === payload.id && step.status === 'running'
                  ? {
                      ...step,
                      status: payload.needsConfirmation
                        ? 'confirm'
                        : payload.success
                          ? 'success'
                          : 'failed',
                      summary: payload.summary,
                      description: toolResultDescription(payload),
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
              completed: true,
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
    followLatest.current = true;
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
        <div className={styles.list} ref={listRef} onScroll={(event) => {
          const list = event.currentTarget;
          followLatest.current = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
        }}>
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
            messages.map((msg, index) => {
              if (msg.role === 'user') return (
                <div key={index} className={styles.userRow}>
                  <div className={styles.userBubble}>{msg.content}</div>
                  <div className={styles.avatar}>
                    <Icon name="user" size={16} />
                  </div>
                </div>
              );

              const confirmations = msg.steps?.filter((step) => step.status === 'confirm') || [];
              const actionActive = msg.completed && !msg.error && !streaming && index === messages.length - 1;
              const confirmationVisible = !msg.pending && confirmations.length > 0;
              const repeatsConfirmation = confirmationVisible
                && confirmations.some((step) => msg.content?.trim() === step.description?.trim());
              const showContent = msg.content && !msg.askUser && !repeatsConfirmation;

              return (
                <div key={index} className={styles.agentRow}>
                  <div className={styles.agentAvatar}>
                    <Icon name="sparkles" size={16} />
                  </div>
                  <div className={styles.agentBody}>
                    <ToolSteps steps={msg.steps} pending={msg.pending} awaitingConfirmation={actionActive} />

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

                    {msg.progress && !msg.steps?.length && (
                      <div className={styles.progress}>
                        <span className={styles.progressDot} />
                        {msg.progress}
                      </div>
                    )}

                    {showContent && (
                      <Suspense fallback={null}>
                        <MarkdownContent className={styles.agentText} content={msg.content} allowImages={false} skipHtml />
                      </Suspense>
                    )}

                    {!msg.pending && showContent && !confirmationVisible && <button className="action tinted" onClick={() => compose({
                      ...msg.reply,
                      plain: true, plainText: msg.content,
                      body: escapeHtml(msg.content).replaceAll('\n', '<br>'),
                    })}>放入写信窗口</button>}

                    {confirmationVisible && (
                      <ConfirmationCard
                        steps={confirmations}
                        active={actionActive}
                        response={msg.response}
                        onDecision={(confirm) => handleSend(
                          confirm ? '确认执行' : '取消这些操作，不要执行。',
                          undefined,
                          confirm ? 'confirmed' : 'cancelled',
                        )}
                      />
                    )}

                    {!msg.pending && msg.askUser && (
                      <AskUserCard
                        askUser={msg.askUser}
                        active={actionActive}
                        response={msg.response}
                        onAnswer={(answer) => handleSend(
                          confirmations.length ? `我的回答：${answer}` : answer,
                          undefined,
                          'answered',
                        )}
                      />
                    )}

                    {msg.pending && !msg.content && !msg.progress && !msg.steps?.length && (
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
              );
            })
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
