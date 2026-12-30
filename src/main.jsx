// Must stay the FIRST import: makes every time in the app server-correct Pakistan time.
import '@/lib/pktClock.js'
import React from 'react'
import ReactDOM from 'react-dom/client'
import App from '@/App.jsx'
import '@/index.css'

ReactDOM.createRoot(document.getElementById('root')).render(
  <App />
)
