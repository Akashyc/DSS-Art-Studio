import React, { useLayoutEffect, useRef } from 'react'

/** 顶层对话框脱离面板裁切，保留所属终端的样式和关闭后的焦点。 */
export function PanelOverlay({ onDismiss, ...props }: React.ComponentPropsWithoutRef<'dialog'> & { onDismiss: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      {...props}
      ref={ref}
      onCancel={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onDismiss()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onDismiss()
      }}
    />
  )
}
