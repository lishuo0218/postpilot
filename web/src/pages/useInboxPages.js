import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchMailList } from '../lib/inboxApi'
import { useToast } from '../lib/useToast'

async function readPages(query, first, last, signal) {
  const emails = []
  let page = first - 1
  let result
  do {
    page++
    result = await fetchMailList({ ...query, page }, signal)
    signal.throwIfAborted()
    emails.push(...result.emails)
  } while (result.hasMore && page < last)
  return { ...result, emails, page }
}

// 当前筛选条件下，刷新保留已加载页数。旧请求不能覆盖新筛选或新邮件。
export function useInboxPages(query, revision, listRef) {
  const toast = useToast()
  const [data, setData] = useState(null)
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const request = useRef(null)
  const pages = useRef(0)
  const sentinel = useRef(null)

  const load = useCallback((append = false) => {
    if (append && request.current) return
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    const first = append ? pages.current + 1 : 1
    const last = append ? first : Math.max(1, pages.current)
    readPages(query, first, last, controller.signal).then(result => {
      if (controller.signal.aborted) return
      setError(false)
      pages.current = result.page
      setData(previous => {
        const emails = append ? previous.emails.concat(result.emails) : result.emails
        const unique = new Map(emails.map(mail => [mail.id, mail]))
        return { ...result, emails: Array.from(unique.values()) }
      })
    }).catch(err => {
      if (controller.signal.aborted) return
      setError(true)
      toast.error(err.message || '加载邮件失败')
    }).finally(() => {
      if (request.current === controller) {
        request.current = null
        setBusy(false)
      }
    })
  }, [query, toast])

  useEffect(() => {
    load()
    return () => request.current?.abort()
  }, [load, revision])

  useEffect(() => {
    if (!data?.hasMore || busy || error || !sentinel.current) return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setBusy(true)
        load(true)
      }
    }, { root: listRef.current, rootMargin: '180px 0px' })
    observer.observe(sentinel.current)
    return () => observer.disconnect()
  }, [busy, data, error, listRef, load])

  function markOpening(mail) {
    if (mail.is_read) return
    setData(prev => ({
      ...prev,
      emails: prev.emails.map(item => {
        const sameSender = mail.senderKey != null && item.senderKey === mail.senderKey
        if (item.id !== mail.id && !sameSender) return item
        return {
          ...item, is_read: item.id === mail.id ? 1 : item.is_read,
          senderUnread: sameSender ? Math.max(0, Number(item.senderUnread) - 1) : undefined,
        }
      }),
    }))
  }

  return { data, error, busy, load, sentinel, markOpening }
}
