import { HANDLE_SIZE_PX } from '../../../core'
import s from './styles.module.css'

// Receives the handle center in canvas pixels, independent of viewport zoom.
export function SquareHandle({ x, y }: { x: number; y: number }) {
  return (
    <rect
      className={s.handle}
      x={x - HANDLE_SIZE_PX / 2}
      y={y - HANDLE_SIZE_PX / 2}
      width={HANDLE_SIZE_PX}
      height={HANDLE_SIZE_PX}
    />
  )
}
