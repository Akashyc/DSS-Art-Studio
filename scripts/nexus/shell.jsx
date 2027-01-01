import { TerminalButton } from 'nexus/terminal-ui/button.tsx'
import { TerminalSelect } from 'nexus/terminal-ui/select.tsx'
import { TerminalTextInput } from 'nexus/terminal-ui/text-input.tsx'
import { TerminalAppearance, WindowDepth } from 'nexus/terminal/appearance/theme.tsx'
import { NexusSections } from 'nexus/terminal/settings/layout.tsx'
import { SectionTabs } from 'nexus/terminal/settings/section-tabs.tsx'
import { spaceStyles } from 'nexus/terminal/settings/space-styles.ts'
import { panelStyles } from 'nexus/terminal/terminal-styles.ts'
import React from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { whaleSwitchProps, renderWhaleSurfaces, renderWhaleButtonStyles } from 'whale/index.js'

import layout from './shell.css'

const base = '.dss-nexus'
const scopes = {
  base,
  light: `${base}[data-dss-scheme=light]`,
  dark: `${base}[data-dss-scheme=dark]`,
  lite: `${base}[data-dss-hud-lite]`,
  motion: `${base}:not([data-dss-hud-lite])`
}
const fileActions = 'a.btn,label.btn'
const surfaces =
  renderWhaleButtonStyles(scopes, {
    button: fileActions,
    compact: fileActions,
    primary: 'a.btn-primary,label.btn-primary'
  }) +
  renderWhaleSurfaces(
    {
      'progress.slider': 'input[type=range]:not(.seek input)',
      'progress.native': 'progress',
      'progress.native.track': 'progress::-webkit-progress-bar',
      'progress.native.fill.webkit': 'progress::-webkit-progress-value',
      'progress.native.fill.moz': 'progress::-moz-progress-bar',
      'field.surface': 'textarea',
      'field.focus': 'textarea:focus',
      'field.disabled': 'textarea:disabled',
      'dialog.surface': 'dialog:not(.modal-backdrop, .lightbox-backdrop), .modal-card, .picker-modal-card',
      'dialog.scrim': 'dialog::backdrop',
      'settings.panel.marks': '.whale-question::before',
      'settings.panel.ruler': '.whale-question::after',
      'parameter.choice': '.seg-btn, .seg-tab, .size-chip, .stk-pill, #examples button, #markers button',
      'parameter.choice.selected':
        ':is(.seg-btn,.seg-tab,.size-chip,.stk-pill):is(.active,[aria-pressed=true]), #examples [aria-pressed=true], #markers [aria-current=true]',
      'label.tag': '.badge,.pill',
      'label.tag.success': '.badge.ok',
      'label.tag.warning': '.badge.warn',
      'label.tag.danger': '.badge.danger',
      'label.tag.info': '.badge.accent,.badge.purple'
    },
    scopes
  )

const paths = {
  sun: 'M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1',
  moon: 'M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z',
  bell: 'M5 16h14l-2-3V9a5 5 0 0 0-10 0v4zM10 20h4M12 2v2',
  muted: 'M3 3l18 18M8 8l-1 5-2 3h11M10 4a5 5 0 0 1 7 5v4M10 20h4',
  up: 'M12 20V4m-7 7 7-7 7 7',
  down: 'M12 4v16m-7-7 7 7 7-7',
  add: 'M12 4v16M4 12h16',
  remove: 'M5 5l14 14M19 5 5 19',
  select: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
  checked: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12l3 3 5-6',
  star: 'M12 2l3 6.5 7 1-5 5 1.2 7L12 18l-6.2 3.5 1.2-7-5-5 7-1z',
  folder: 'M2 6a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z',
  album: 'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM3 17l6-6 5 5 3-3 4 4M15 8h.1',
  more: 'M5 12h.01M12 12h.01M19 12h.01'
}
export function ModuleIcon({ name }) {
  return (
    <svg
      aria-hidden="true"
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'more' ? 3.5 : 1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  )
}

function ThemeToggle({ dark, onChange }) {
  React.useLayoutEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  }, [dark])
  const label = dark ? '切换到亮色模式' : '切换到暗色模式'
  return (
    <button className="theme-toggle dss-icon-btn" type="button" title={label} aria-label={label} onClick={() => onChange(dark ? 'light' : 'dark')}>
      <ModuleIcon name={dark ? 'sun' : 'moon'} />
    </button>
  )
}

/** 独立窗口没有宿主首页或空间路径。保留真正的终端窗面、分区、标题和滚动面板。 */
export function ModuleWindow({ title, items, active, select, themeKey, toolbar, children, overlay, rail }) {
  const [theme, setTheme] = React.useState(() => {
    try {
      const value = localStorage.getItem(themeKey)
      if (value === 'dark' || value === 'light') return value
    } catch {
      /* 存储不可用时仍跟随系统。 */
    }
  })
  function changeTheme(value) {
    setTheme(value)
    try {
      localStorage.setItem(themeKey, value)
    } catch {
      /* 仅当前窗口生效。 */
    }
  }
  return (
    <TerminalAppearance values={{ scheme: theme }} overlay={overlay}>
      {(_, dark) => (
        <>
          <style>{panelStyles + spaceStyles + surfaces + layout}</style>
          <WindowDepth />
          <main className="dss-nexus-page">
            <header className="dss-nexus-top">
              <span className="module-path">DSS 操作终端　/</span>
              <b>{title}</b>
              <div className="module-tools">{toolbar}</div>
              <ThemeToggle dark={dark} onChange={changeTheme} />
            </header>
            <div className="dss-nexus-module">
              {rail ? (
                <NexusSections title={title} label={items[0].title} nav={rail}>
                  <div className="dss-nexus-panel">{children(active)}</div>
                </NexusSections>
              ) : (
                <SectionTabs title={title} items={items} active={active} select={select}>
                  {children}
                </SectionTabs>
              )}
            </div>
          </main>
        </>
      )}
    </TerminalAppearance>
  )
}

/** 已有 React 选项（包括动态分组）转换为终端菜单，不创建浏览器 select。 */
function optionsOf(children) {
  return React.Children.toArray(children).flatMap((child) => {
    if (!React.isValidElement(child)) return []
    if (child.type === React.Fragment) return optionsOf(child.props.children)
    const { value, disabled, children: text } = child.props
    const label = React.Children.toArray(text).join('').trim()
    return [{ value: String(value ?? label), disabled, label }]
  })
}
export function ModuleSelect({ value, onValueChange, title, style, children, className, ...props }) {
  const options = optionsOf(children)
  return (
    <span className={className ? `module-select ${className}` : 'module-select'} style={style} title={title}>
      <TerminalSelect
        {...props}
        aria-label={props['aria-label'] || title || options.find((o) => o.value === String(value))?.label || '选择'}
        disabled={props.disabled || !options.length}
        placeholder={options.length ? undefined : '暂无可用选项'}
        value={String(value)}
        options={options}
        onValueChange={onValueChange}
        autoFlip
        buttonSize="sm"
      />
    </span>
  )
}

/** 外部已有 label 时只渲染终端开关的控制部位，避免嵌套 label。 */
export function ModuleSwitch(props) {
  return (
    <span {...{ [whaleSwitchProps.frame]: '' }}>
      <input {...props} type="checkbox" role="switch" {...{ [whaleSwitchProps.control]: '' }} />
      <span {...{ [whaleSwitchProps.face]: '' }} aria-hidden="true" />
    </span>
  )
}
export const ModuleField = React.forwardRef(function ModuleField({ style, className, ...props }, ref) {
  return (
    <span className="module-field" style={style}>
      <TerminalTextInput {...props} className={className} ref={ref} />
    </span>
  )
})
export { TerminalButton, TerminalSelect }

/** 取消和 Esc 不提交，输入法选词时的回车也不提交。 */
export function confirmAction(message, mode = 'confirm', initial = '') {
  const title = mode === 'alert' ? '提示' : mode === 'prompt' ? '输入内容' : '确认操作'
  const dialog = document.createElement('dialog')
  dialog.className = 'dss-native-dialog whale-question'
  dialog.setAttribute('aria-label', title)
  dialog.addEventListener('keydown', (event) => event.stopPropagation())
  const root = createRoot(dialog)
  flushSync(() =>
    root.render(
      <>
        <header className="dss-toolbar">
          <h3>{title}</h3>
          <button type="button" className="dss-icon-btn" aria-label="关闭" onClick={() => dialog.close('cancel')}>
            <ModuleIcon name="remove" />
          </button>
        </header>
        <div className="dss-native-dialog-body">
          <p>{message}</p>
          {mode === 'prompt' && (
            <TerminalTextInput
              aria-label={message}
              defaultValue={initial}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  dialog.close('ok')
                }
              }}
            />
          )}
        </div>
        <form method="dialog" className="dss-native-dialog-actions">
          {mode !== 'alert' && (
            <TerminalButton small type="submit" value="cancel">
              取消
            </TerminalButton>
          )}
          <TerminalButton small primary type="submit" value="ok">
            确认
          </TerminalButton>
        </form>
      </>
    )
  )
  document.querySelector('.dss-nexus-module').append(dialog)
  return new Promise((resolve) => {
    dialog.onclose = () => {
      const ok = dialog.returnValue === 'ok'
      const result = mode === 'prompt' ? (ok ? dialog.querySelector('input').value : null) : ok
      root.unmount()
      dialog.remove()
      resolve(result)
    }
    dialog.showModal()
    dialog.querySelector('input')?.select()
  })
}

/** 播放和定位始终操作原媒体节点，换源、暂停和卸载时同步状态。 */
export function Transport({ media }) {
  const [state, set] = React.useState({ paused: true, duration: 0, time: 0, muted: false })
  React.useEffect(() => {
    if (!media) return
    const update = () =>
      set({
        paused: media.paused,
        duration: Number.isFinite(media.duration) ? media.duration : 0,
        time: media.currentTime,
        muted: media.muted
      })
    const events = ['timeupdate', 'durationchange', 'play', 'pause', 'volumechange', 'emptied']
    events.forEach((e) => media.addEventListener(e, update))
    update()
    return () => events.forEach((e) => media.removeEventListener(e, update))
  }, [media])
  const [error, setError] = React.useState('')
  if (!media) return null
  return (
    <div className="module-transport" onClick={(e) => e.stopPropagation()}>
      <TerminalButton
        small
        onClick={() => {
          setError('')
          if (media.paused) media.play().catch(() => setError('无法播放'))
          else media.pause()
        }}
      >
        {state.paused ? '播放' : '暂停'}
      </TerminalButton>
      <input
        type="range"
        aria-label="播放进度"
        min="0"
        step="0.01"
        max={state.duration}
        value={state.time}
        disabled={!state.duration}
        onChange={(e) => (media.currentTime = e.target.valueAsNumber)}
      />
      <span>
        {Math.floor(state.time)} / {Math.floor(state.duration)}s
      </span>
      <TerminalButton small onClick={() => (media.muted = !media.muted)}>
        {state.muted ? '开声' : '静音'}
      </TerminalButton>
      {media.tagName === 'VIDEO' && (
        <button
          type="button"
          className="dss-icon-btn"
          aria-label="全屏"
          onClick={() => media.parentElement.requestFullscreen?.().catch(() => setError('无法全屏'))}
        >
          ⛶
        </button>
      )}
      {error && <span role="alert">{error}</span>}
    </div>
  )
}
export const ModuleVideo = React.forwardRef(function ModuleVideo(props, ref) {
  const [media, setMedia] = React.useState(null)
  const attach = React.useCallback(
    (node) => {
      setMedia(node)
      if (typeof ref === 'function') ref(node)
      else if (ref) ref.current = node
    },
    [ref]
  )
  return (
    <div className="module-video">
      <video {...props} ref={attach} controls={false} />
      <Transport media={media} />
    </div>
  )
})
