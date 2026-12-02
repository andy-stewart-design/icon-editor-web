// True when keyboard focus is in a field that takes text or a choice, so shortcuts must not fire.
const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT'])

export const isEditable = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || EDITABLE_TAGS.has(target.tagName))

// Enter is left alone on buttons, links and selects so a focused toolbar button still activates with Enter.
// Text fields are excluded earlier by isEditable.
const ACTIVATABLE_TAGS = new Set(['BUTTON', 'A', 'SELECT'])
export const isActivatable = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && ACTIVATABLE_TAGS.has(target.tagName)

export const isKeyboardWidget = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  !!target.closest(
    '[data-editor-portal], [role="combobox"], [role="listbox"], [role="menu"], [role="menubar"], [role="tree"], [role="grid"], [role="tablist"], [role="radiogroup"]',
  )

export const isArtboardLabel = (target: EventTarget | null) =>
  target instanceof HTMLElement && !!target.closest('button[data-artboard-label]')
