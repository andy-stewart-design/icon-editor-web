import type { ComponentProps } from 'react'
import { HANDLE_SIZE_PX } from '../../../core'
import s from './styles.module.css'

// Receives the handle center in canvas pixels, independent of viewport zoom.
export function SquareHandle({
  x,
  y,
  ...props
}: { x: number; y: number } & Omit<ComponentProps<'rect'>, 'x' | 'y'>) {
  return (
    <rect
      {...props}
      className={s.handle}
      x={x - HANDLE_SIZE_PX / 2}
      y={y - HANDLE_SIZE_PX / 2}
      width={HANDLE_SIZE_PX}
      height={HANDLE_SIZE_PX}
    />
  )
}
