import { createContext, useContext, useState, useEffect } from 'react'
import { useToast } from './useToast'

export const Workspace = createContext(null)
export const useWorkspace = () => useContext(Workspace)

export function useAccountList(id, field, session = false) {
  const key = 'postpilot:' + id + ':' + field
  const toast = useToast()
  const [items, setItems] = useState(() => {
    try {
      const data = JSON.parse((session ? sessionStorage : localStorage).getItem(key))
      if (Array.isArray(data)) return data
    } catch { /* Storage may be unavailable. */ }
    return []
  })
  useEffect(() => {
    try {
      const storage = session ? sessionStorage : localStorage
      storage.setItem(key, JSON.stringify(items, (name, value) => name === 'files' ? undefined : value))
    } catch {
      toast.warning('浏览器无法保存更改，请在关闭页面前备份内容')
    }
  }, [items, key, session, toast])
  return [items, setItems]
}

export function applyTheme(mode) {
  const dark = mode === 'dark' || (mode === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#1b1d22' : '#ffffff')
}
export function readTheme() {
  const mode = localStorage.getItem('theme_mode')
  return ['light', 'dark'].includes(mode) ? mode : 'system'
}
export function displayName(user) {
  return user?.nickname || user?.username || user?.email || '朋友'
}
export function mailTime(value) {
  const date = new Date(value)
  if (!value || Number.isNaN(+date)) return ''
  return date.toDateString() === new Date().toDateString()
    ? date.toTimeString().slice(0, 5)
    : date.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
}
