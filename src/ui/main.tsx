import { createRoot } from 'react-dom/client'
import { App, ErrorBoundary } from './App'
import './base.css'
import './workbench.css'
import './dialogs.css'

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
)
