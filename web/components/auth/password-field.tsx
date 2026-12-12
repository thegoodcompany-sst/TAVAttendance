'use client'

import { Eye, EyeOff } from 'lucide-react'
import { useState, type ComponentProps } from 'react'

type Props = Omit<ComponentProps<'input'>, 'type' | 'id' | 'name'> & { id: string; label: string }

export function PasswordField({ id, label, ...props }: Props) {
  const [visible, setVisible] = useState(false)
  const Icon = visible ? EyeOff : Eye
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
          onClick={() => setVisible(value => !value)}
        >
          <Icon size={19} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}
