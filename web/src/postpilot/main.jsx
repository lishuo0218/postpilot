import { createRoot } from 'react-dom/client'
import App from './App'
import { TooltipLayer } from '../components/TooltipLayer'
import './pilot.css'

createRoot(document.getElementById('root')).render(<><App/><TooltipLayer/></>)
