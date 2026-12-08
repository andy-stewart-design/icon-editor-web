import {
  Select as BaseSelect,
  type SelectRootChangeEventDetails,
  type SelectRootProps,
  type SelectValueProps,
} from '@base-ui/react/select'
import s from './styles.module.css'
import IconChevronDown from '../icons/chevron-down'
import IconUndo from '../icons/undo'

interface Props<Value extends string | number> extends Omit<
  SelectRootProps<NoInfer<Value>>,
  'children' | 'items' | 'multiple' | 'onValueChange'
> {
  items: readonly { label: string | number; value: Value }[]
  label: string
  placeholder?: SelectValueProps['placeholder']
  // No selection is represented by null, but only item selections are committed.
  onValueChange?: (value: NoInfer<Value>, details: SelectRootChangeEventDetails) => void
  overridden?: boolean
  onReset?: () => void
}

export default function Select<Value extends string | number>({
  overridden,
  onReset,
  label,
  placeholder,
  onValueChange,
  ...props
}: Props<Value>) {
  return (
    <BaseSelect.Root<Value>
      {...props}
      multiple={false}
      onValueChange={(value, details) => {
        if (value !== null) onValueChange?.(value, details)
      }}
    >
      <div className={s.row}>
        <div className={s.labelGroup}>
          <BaseSelect.Label className={s.label}>{label}</BaseSelect.Label>
          {overridden && onReset && (
            <button
              type="button"
              className={s.reset}
              aria-label={`Reset ${label}`}
              onClick={onReset}
            >
              <IconUndo size={12} strokeWidth={1.5} />
            </button>
          )}
        </div>
        <BaseSelect.Trigger className={s.trigger}>
          <BaseSelect.Value placeholder={placeholder} />
          <IconChevronDown size={10} strokeWidth={1.1} />
        </BaseSelect.Trigger>
      </div>
      <BaseSelect.Portal>
        <BaseSelect.Positioner data-editor-portal>
          <BaseSelect.Popup className={s.popover} data-mode="overlay">
            <BaseSelect.List>
              {props.items.map((item) => (
                <BaseSelect.Item key={item.value} value={item.value} className={s.option}>
                  <BaseSelect.ItemText>{item.label}</BaseSelect.ItemText>
                </BaseSelect.Item>
              ))}
            </BaseSelect.List>
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  )
}
