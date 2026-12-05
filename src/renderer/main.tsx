import React from 'react'
import ReactDOM from 'react-dom/client'
import { initializePlatformBridge } from './platform/hub-bridge'
import App from './App'
import OverlayApp from './OverlayApp'
import './styles.css'

initializePlatformBridge()

const isOverlayMode = new URLSearchParams(window.location.search).get('overlay') === '1'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isOverlayMode ? <OverlayApp /> : <App />}
  </React.StrictMode>
)
