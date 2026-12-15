import type { ButtonHTMLAttributes, ReactNode } from 'react'

type PillButtonVariant = 'primary' | 'navy' | 'white' | 'outline-light' | 'outline-navy' | 'ghost'

interface PillButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: PillButtonVariant
  children: ReactNode
}

export default function PillButton({
  children,
  variant = 'primary',
  className,
  ...props
}: PillButtonProps) {
  return (
    <button
      type="button"
      className={`btn btn-${variant}${className ? ` ${className}` : ''}`}
      {...props}
    >
      {children}
    </button>
  )
}
