import { lazy, Suspense } from 'react'
import { Spinner } from './Spinner'

const Editor = lazy(() => import('./HtmlEditor').then(module => ({ default: module.HtmlEditor })))

export function HtmlEditor(props) {
  return <Suspense fallback={<Spinner/>}><Editor {...props}/></Suspense>
}
