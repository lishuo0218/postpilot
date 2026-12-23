import { useId, useState } from 'react';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import styles from './Assistant.module.css';

const STEP_STATUS = {
  running: { text: '执行中', icon: 'clock' },
  success: { text: '已完成', icon: 'check' },
  confirm: { text: '请求确认', icon: 'shield' },
  failed: { text: '失败', icon: 'alert' },
  interrupted: { text: '结果未返回', icon: 'minus' },
};

function ToolDetails({ step }) {
  return (
    <details className={styles.toolDetails}>
      <summary>调用详情 <Icon name="chevronDown" size={12} /></summary>
      <dl className={styles.toolData}>
        <dt>工具</dt>
        <dd><code>{step.name}</code></dd>
        {step.arguments && Object.keys(step.arguments).length > 0 && <>
          <dt>参数</dt>
          <dd><pre>{JSON.stringify(step.arguments, null, 2)}</pre></dd>
        </>}
        {step.summary && <>
          <dt>结果预览</dt>
          <dd><pre>{step.summary}</pre></dd>
        </>}
      </dl>
    </details>
  );
}

export function ToolSteps({ steps, pending, awaitingConfirmation }) {
  if (!steps?.length) return null;

  const running = pending && steps.find((step) => step.status === 'running');
  const failed = steps.filter((step) => step.status === 'failed').length;
  const confirmations = steps.filter((step) => step.status === 'confirm').length;
  const interrupted = !pending && steps.some((step) => step.status === 'running');
  const status = pending ? 'running' : failed ? 'failed' : confirmations ? 'confirm' : interrupted ? 'interrupted' : 'success';
  const highlights = [
    failed ? `${failed} 次失败` : '',
    confirmations ? `${confirmations} 项${awaitingConfirmation ? '待确认' : '请求确认'}` : '',
    interrupted ? '结果未完整返回' : '',
  ].filter(Boolean).join(' · ');

  return (
    <details className={styles.activity} data-status={status}>
      <summary className={styles.activitySummary}>
        <span className={styles.activityIcon}>
          {pending ? <span className={styles.activitySpinner} /> : <Icon name="logs" size={16} />}
        </span>
        <span className={styles.activityText} role="status">
          <span className={styles.activityTitle}>
            {running ? `正在${running.label || running.name}` : pending ? '正在整理回复' : `工具调用 · ${steps.length} 次`}
          </span>
          {pending ? <span className={styles.activityMeta}>已调用 {steps.length} 次</span> :
            highlights && <span className={styles.activityMeta}>{highlights}</span>}
        </span>
        <Icon name="chevronDown" size={15} className={styles.activityChevron} />
      </summary>
      <ol className={styles.timeline} aria-label="工具调用记录">
        {steps.map((step, index) => {
          const state = step.status === 'running' && !pending ? 'interrupted' : step.status;
          const statusInfo = STEP_STATUS[state];
          return (
            <li key={`${step.id || step.name}-${index}`} className={styles.timelineStep} data-status={state}>
              <span className={styles.stepMark}>
                {state === 'running' ? <span className={styles.activitySpinner} /> : <Icon name={statusInfo.icon} size={13} />}
              </span>
              <div className={styles.stepContent}>
                <div className={styles.stepHeading}>
                  <span className={styles.stepLabel}>{step.label || step.name}</span>
                  <span className={styles.stepStatus}>{statusInfo.text}</span>
                </div>
                {step.description && <p className={styles.stepDescription}>{step.description}</p>}
                <ToolDetails step={step} />
              </div>
            </li>
          );
        })}
      </ol>
    </details>
  );
}

export function ConfirmationCard({ steps, active, response, onDecision }) {
  const headingId = useId();
  if (!steps.length) return null;

  const heading = active ? '请确认以下操作' : {
    confirmed: '已提交确认',
    cancelled: '已提交取消',
  }[response] || '操作确认已关闭';
  const action = steps.length > 1 ? '确认全部' : '确认操作';

  return (
    <section className={styles.requestCard} data-kind="confirmation" aria-labelledby={headingId}>
      <div className={styles.requestHeader}>
        <span className={styles.requestIcon}><Icon name="shield" size={17} /></span>
        <h3 id={headingId}>{heading}</h3>
      </div>
      {active && <>
        <ul className={styles.confirmList}>
          {steps.map((step, index) => (
            <li key={`${step.id || step.name}-${index}`}>
              <strong>{step.label || step.name}</strong>
              {step.description && <p>{step.description}</p>}
              {step.name === 'send_email' && typeof step.arguments?.body === 'string' && (
                <details className={styles.toolDetails}>
                  <summary>查看邮件正文 <Icon name="chevronDown" size={12} /></summary>
                  <pre className={styles.confirmBody}>{step.arguments.body}</pre>
                </details>
              )}
            </li>
          ))}
        </ul>
        <div className={styles.confirmActions}>
          <Button size="sm" variant="outline" onClick={() => onDecision(false)}>取消</Button>
          <Button size="sm" onClick={() => onDecision(true)}>{action}</Button>
        </div>
      </>}
    </section>
  );
}

export function AskUserCard({ askUser, active, response, onAnswer }) {
  const headingId = useId();
  const questionId = useId();
  const options = Array.isArray(askUser.options) ? askUser.options : [];
  const multi = !!askUser.multi_select && options.length > 0;
  const [selected, setSelected] = useState([]);
  const [custom, setCustom] = useState('');
  const answer = custom.trim() || selected.map((index) => options[index]).join('；');

  function toggle(index) {
    setCustom('');
    setSelected((prev) => prev.includes(index)
      ? prev.filter((item) => item !== index)
      : [...prev, index].sort((a, b) => a - b));
  }

  return (
    <section className={styles.requestCard} aria-labelledby={headingId}>
      <div className={styles.requestHeader}>
        <span className={styles.requestIcon}><Icon name="info" size={17} /></span>
        <h3 id={headingId}>{active ? '需要你的补充' : response === 'answered' ? '已回答' : '提问已关闭'}</h3>
      </div>
      <p className={styles.askQuestion} id={questionId}>{askUser.question}</p>
      {active && (
        <form className={styles.askForm} onSubmit={(event) => {
          event.preventDefault();
          if (answer) onAnswer(answer);
        }}>
          {options.length > 0 && (
            <div className={styles.askOptions} role="group" aria-labelledby={questionId}>
              {multi && <span className={styles.askHint}>可选择多项</span>}
              {options.map((option, index) => multi ? (
                <label key={index} className={styles.askOption}>
                  <input type="checkbox" checked={selected.includes(index)} onChange={() => toggle(index)} />
                  <span>{option}</span>
                </label>
              ) : (
                <button key={index} type="button" className={styles.askOption} onClick={() => onAnswer(option)}>
                  <span>{option}</span>
                  <Icon name="arrowRight" size={15} />
                </button>
              ))}
            </div>
          )}
          <div className={styles.askFooter}>
            <input
              className={styles.askInput}
              aria-label="你的回答"
              value={custom}
              placeholder={options.length ? '或输入自己的答案' : '输入你的回答'}
              onChange={(event) => {
                setCustom(event.target.value);
                setSelected([]);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault();
              }}
            />
            <Button
              className={styles.askSubmit}
              type="submit"
              size="sm"
              disabled={!answer}
              data-disabled-reason="请先选择或输入回答"
            >
              {selected.length ? `提交 ${selected.length} 项` : '发送回答'}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
