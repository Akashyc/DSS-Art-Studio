import type * as React from 'react'

type Section = { id: string; title: string; icon: string; count?: number }
export function ModuleWindow<T extends string>(props: {
  title: string
  items: (Section & { id: T })[]
  active: T
  select: (id: T) => void
  themeKey: string
  toolbar: React.ReactNode
  overlay: React.ReactNode
  children: (id: T) => React.ReactNode
}): React.ReactElement
export function ModuleIcon(props: {
  name: 'sun' | 'moon' | 'bell' | 'muted' | 'up' | 'down' | 'remove' | 'add' | 'select' | 'checked' | 'star' | 'folder' | 'album' | 'more'
}): React.ReactElement
export function ModuleSelect(
  props: Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'onChange'> & {
    onValueChange: (value: string) => void
  }
): React.ReactElement
export const ModuleVideo: React.ForwardRefExoticComponent<React.ComponentPropsWithRef<'video'>>
export const ModuleField: React.ForwardRefExoticComponent<React.ComponentPropsWithRef<'input'>>
export function ModuleSwitch(props: React.ComponentPropsWithoutRef<'input'>): React.ReactElement
export function TerminalButton(
  props: React.ComponentPropsWithoutRef<'button'> & {
    small?: boolean
    primary?: boolean
    danger?: boolean
  }
): React.ReactElement

export function confirmAction(message: string): Promise<boolean>
