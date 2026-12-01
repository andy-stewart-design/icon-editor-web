// Keep browser allocations bounded even for legacy documents with arbitrary sizes.
export const maxPreviewPixels = 512

export async function renderPreview(svg: string, pixels: number, signal: AbortSignal) {
  signal.throwIfAborted()
  const image = new Image()
  const canvas = document.createElement('canvas')
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
  const abort = () => image.removeAttribute('src')
  try {
    signal.addEventListener('abort', abort, { once: true })
    image.src = url
    await image.decode()
    signal.throwIfAborted()
    canvas.width = canvas.height = pixels
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas unavailable')
    context.drawImage(image, 0, 0, pixels, pixels)
    const prefix = 'data:image/png;base64,'
    const png = canvas.toDataURL('image/png')
    if (!png.startsWith(prefix)) throw new Error('PNG encoding failed')
    signal.throwIfAborted()
    return png.slice(prefix.length)
  } finally {
    signal.removeEventListener('abort', abort)
    abort()
    URL.revokeObjectURL(url)
    canvas.width = canvas.height = 0
  }
}
