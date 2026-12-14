import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import 'designer-ui/main.css'
import './index.css'
import { intakeAgentLaunch } from './agent/connection'
import App from './components/app'

const takeLaunchLink = intakeAgentLaunch()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App takeLaunchLink={takeLaunchLink} />
  </StrictMode>,
)
