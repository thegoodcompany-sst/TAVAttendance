'use client'

import { Eye, EyeOff } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react'

type Props = Omit<ComponentProps<'input'>, 'type' | 'id' | 'name'> & { id: string; label: string }

export function PasswordField({ id, label, ...props }: Props) {
  const [visible, setVisible] = useState(false)
  const Icon = visible ? EyeOff : Eye
  const selection = useRef<Parameters<HTMLInputElement['setSelectionRange']> | null>(null)

  useLayoutEffect(() => {
    const input = document.activeElement
    if (selection.current && input instanceof HTMLInputElement && input.id === id) {
      // Chromium resets the selection when it lays out the new input type.
      input.getBoundingClientRect()
      input.setSelectionRange(...selection.current)
    }
    selection.current = null
  }, [id, visible])

  return (
    <div>
      <label htmlFor={id} className="field-label">{label}</label>
      <div className="relative">
        <input
          id={id}
          name={id}
          type={visible ? 'text' : 'password'}
          className="field min-h-12 pr-12"
          spellCheck={false}
          autoCapitalize="none"
          {...props}
        />
        <button
          type="button"
          className="absolute inset-y-0 right-0 inline-flex w-12 items-center justify-center rounded-lg text-muted-foreground hover:text-brand"
          aria-label={`${visible ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
          aria-controls={id}
          onPointerDown={event => {
            const input = document.activeElement
            if (event.button !== 0 || !(input instanceof HTMLInputElement) || input.id !== id) return
            event.preventDefault()
            selection.current = [input.selectionStart, input.selectionEnd, input.selectionDirection ?? 'none']
          }}
          onClick={() => setVisible(value => !value)}
        >
          <Icon size={19} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}
