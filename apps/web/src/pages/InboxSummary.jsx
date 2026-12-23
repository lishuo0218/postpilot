import { AlertCircle, CalendarClock, ChevronDown, List, ListChecks, Reply, RotateCcw, Sparkles } from 'lucide-react'
import { Button } from '../components/Button'
import { Spinner } from '../components/Spinner'
import styles from './InboxSummary.module.css'

function SummaryGroup({ title, icon: Icon, items }) {
  if (!items.length) return null

  return (
    <section className={styles.group}>
      <h3><Icon size={15} aria-hidden="true"/>{title}</h3>
      <ul className={styles.items}>
        {items.map(({ text, source, when }, index) => (
          <li key={index} className={styles.item}>
            <details className={styles.source}>
              <summary>
                <span className={styles.itemText}>
                  {when && <strong className={styles.deadline}>{when}</strong>}
                  <span>{text}</span>
                </span>
                <ChevronDown size={15} aria-hidden="true"/>
                <span className="sr-only">原文依据</span>
              </summary>
              <blockquote>{source}</blockquote>
            </details>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function InboxSummary({ id, state, onRetry }) {
  const { data, error, loading, open, preview, progress } = state
  const completed = preview ? null : data
  const overview = preview || completed?.overview
  const keyPoints = completed?.keyPoints || []
  const hasDetails = completed && (keyPoints.length > 0 || completed.actions.length > 0 || completed.deadlines.length > 0 || completed.reply)

  return (
    <section className={styles.card} id={id} hidden={!open} aria-labelledby={id + '-title'}>
      <header className={styles.header}>
        <h2 id={id + '-title'}><Sparkles size={16} aria-hidden="true"/>AI 摘要</h2>
        {data && (
          <Button size="sm" variant="ghost" className={styles.refresh} onClick={onRetry} loading={loading}>
            {!loading && <RotateCcw size={14} aria-hidden="true"/>}{loading ? '正在更新' : '重新生成'}
          </Button>
        )}
      </header>
      {loading && (
        <div className={overview ? styles.streaming : styles.loading}>
          <p className={styles.status} role="status">
            <span aria-hidden="true"><Spinner size="sm"/></span>{progress}
          </p>
          {!overview && <div className={styles.placeholder} aria-hidden="true"><span/><span/></div>}
        </div>
      )}
      {error && (
        <div className={styles.error}>
          <p role="alert"><AlertCircle size={16} aria-hidden="true"/>{error}</p>
          {!data && <Button size="sm" variant="outline" onClick={onRetry}>重试</Button>}
        </div>
      )}
      {overview && (
        <div aria-busy={loading}>
          <div className={styles.lead}>
            <p className={styles.overview}>{overview}</p>
            {completed?.subjectOnly && <p className={styles.coverage}>摘要仅依据邮件主题。</p>}
            {completed?.truncated && !completed.subjectOnly && <p className={styles.coverage}>正文较长，摘要覆盖邮件开头。</p>}
          </div>
          {hasDetails && (
            <div className={styles.groups}>
              <SummaryGroup title="关键信息" icon={List} items={keyPoints}/>
              <SummaryGroup title="待办" icon={ListChecks} items={completed.actions}/>
              <SummaryGroup title="截止时间" icon={CalendarClock} items={completed.deadlines}/>
              <SummaryGroup title="回复要求" icon={Reply} items={completed.reply ? [completed.reply] : []}/>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
