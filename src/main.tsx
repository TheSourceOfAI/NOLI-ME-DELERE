import { createRoot } from 'react-dom/client'
import { App } from './App'
import './base.css'
import './app.css'
if (!location.hash && new URLSearchParams(location.search).get('replay') === '1') {
  history.replaceState(history.state, '', location.pathname + '#playground/replay')
}
createRoot(document.getElementById('root')!).render(<App />)
