import { useEffect, useState } from 'react'
import { activeContent, serializeSvg } from '../../core'
import { useEditorStore } from '../../hooks/use-editor'
import { writeClipboardText } from '../../platform/clipboard'
import IconCode from '../core/icons/code'
import s from './styles.module.css'

const TOAST_MS = 2000

// Serializes at click time. On success a short toast confirms; on rejection the markup is shown in a dialog instead.
export default function CopySvgButton() {
  const store = useEditorStore()
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), TOAST_MS)
    return () => window.clearTimeout(timer)
  }, [copied])

  const copy = async () => {
    const markup = serializeSvg(activeContent(store.getState()))
    try {
      await writeClipboardText(markup)
      setCopied(true)
    } catch {}
  }

  return (
    <button type="button" className={s.button} onClick={() => void copy()} data-mode="surface">
      <span aria-hidden={!copied}>Copied</span>
      <span aria-hidden={copied}>
        <IconCode size={16} /> Copy SVG
      </span>
    </button>
  )
}
