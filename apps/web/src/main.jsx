import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import { TooltipLayer } from './components/TooltipLayer';
import './styles/index.css';

import { applyTheme, readTheme } from './lib/workspace'
applyTheme(readTheme())

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <App />
      <TooltipLayer />
    </BrowserRouter>
  </StrictMode>
);
