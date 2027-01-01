import { TerminalSelectMotion } from 'nexus/terminal-ui/select.tsx'
import React from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { whaleButtonProps, whaleSwitchProps, whaleInputProps } from 'whale/index.js'

import { ModuleWindow, TerminalSelect, Transport } from './shell.jsx'

/** 静态页的原节点仍是表单数据源，选择菜单和键盘交互完全交给 TerminalSelect。 */
function selectControl(model) {
  const box = document.createElement('span')
  box.className = 'module-select'
  const slot = document.createElement('span')
  model.before(box)
  box.append(model, slot)
  const root = createRoot(slot)
  const label = model.labels?.[0]
  function sync() {
    if (!box.isConnected) return
    box.hidden = model.hidden || model.style.display === 'none'
    for (const key of ['width', 'minWidth', 'maxWidth', 'flex']) box.style[key] = model.style[key]
    const selected = model.selectedOptions[0]
    const options = Array.from(model.options)
      .filter((o) => !o.hidden)
      .map((o) => ({
        label: o.label,
        value: o.value,
        disabled: o.matches(':disabled')
      }))
    root.render(
      <TerminalSelectMotion.Provider value={true}>
        <TerminalSelect
          autoFlip
          buttonSize="sm"
          options={options}
          value={selected && !selected.hidden ? selected.value : null}
          placeholder={selected?.hidden ? selected.label : options.length ? undefined : '暂无可用选项'}
          disabled={model.matches(':disabled') || !options.length}
          aria-describedby={model.getAttribute('aria-describedby') || undefined}
          aria-label={
            model.getAttribute('aria-label') ||
            (label?.contains(box) ? label.firstChild?.textContent : label?.textContent)?.trim() ||
            model.title ||
            selected?.label ||
            '选择'
          }
          onValueChange={(value) => {
            if (model.value === value) return
            model.value = value
            model.dispatchEvent(new Event('input', { bubbles: true }))
            model.dispatchEvent(new Event('change', { bubbles: true }))
          }}
        />
      </TerminalSelectMotion.Provider>
    )
  }
  // value 和 selectedIndex 的脚本赋值不会触发 change 或属性变更。
  for (const key of ['value', 'selectedIndex']) {
    const prop = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, key)
    Object.defineProperty(model, key, {
      configurable: true,
      get: prop.get,
      set(value) {
        prop.set.call(this, value)
        sync()
      }
    })
  }
  model.focus = (options) => slot.querySelector('button')?.focus(options)
  const observer = new MutationObserver(sync)
  const fieldset = model.closest('fieldset')
  if (fieldset) observer.observe(fieldset, { attributes: true, attributeFilter: ['disabled'] })
  if (label && !label.contains(box)) observer.observe(label, { childList: true, subtree: true, characterData: true })
  observer.observe(model, {
    attributes: true,
    childList: true,
    characterData: true,
    subtree: true
  })
  model.addEventListener('change', sync)
  sync()
  return () => {
    observer.disconnect()
    model.removeEventListener('change', sync)
    delete model.value
    delete model.selectedIndex
    delete model.focus
    root.unmount()
    box.replaceWith(model)
  }
}

function audioControl(audio) {
  const box = document.createElement('div')
  box.className = 'audio-transport'
  audio.after(box)
  const root = createRoot(box)
  root.render(<Transport media={audio} />)
  return () => {
    root.unmount()
    box.remove()
  }
}

function frame(input, attr) {
  const wrapper = document.createElement('span')
  wrapper.setAttribute(attr, '')
  input.before(wrapper)
  // 原地迁移，保留动态表单已经设置的焦点与选区。
  if (wrapper.moveBefore) wrapper.moveBefore(input, null)
  else {
    const focused = input === document.activeElement
    wrapper.append(input)
    if (focused) input.focus({ preventScroll: true })
  }
  return wrapper
}

/** 对新增行使用与终端 JSX 相同的部位绑定。只处理业务节点，不扫描菜单内部。 */
function bindControls() {
  const mounts = new Map()
  const selector = 'select,input,button,audio[data-transport]'
  function bind(node) {
    if (node.closest('.dss-select-box, [role=tablist], .module-transport')) return
    if (node.tagName === 'SELECT' && !mounts.has(node)) mounts.set(node, selectControl(node))
    if (node.tagName === 'AUDIO' && !mounts.has(node)) mounts.set(node, audioControl(node))
    if (
      node.tagName === 'BUTTON' &&
      !node.matches('[data-dss-whale-button],.dss-icon-btn,.seg-tab,.stk-pill,#markers button,#examples button,#manageClients,.row,.step-link')
    ) {
      if (
        node.matches(
          '.close,.star-btn,.sticker-act-btn,.play,.tag-chip button,#volumeClose,#hideQ,.jobIcon,.destructive,.manual,.ghost,#helpBtn,#volumeOpen,#jobOpen,#pinTask,#openLibrary,#clearBtn,#clone,.lineDrop'
        )
      ) {
        node.classList.add('dss-icon-btn')
      } else {
        const variant = node.matches('.danger,.jobStop,#confirmAction') ? 'danger' : node.matches('.primary,[value=ok],#choose,#play') ? 'primary' : 'outline'
        for (const [key, value] of Object.entries(whaleButtonProps(variant, node.closest('#sources') ? 'md' : 'sm'))) node.setAttribute(key, value)
      }
    }
    if (node.tagName !== 'INPUT' || node.closest('[data-dss-whale-input-field],[data-dss-whale-switch-frame]')) return
    if (node.type === 'checkbox' && !node.matches('.sticker-check,.list-item input')) {
      const wrapper = frame(node, whaleSwitchProps.frame)
      node.setAttribute(whaleSwitchProps.control, '')
      node.setAttribute('role', 'switch')
      const face = document.createElement('span')
      face.setAttribute(whaleSwitchProps.face, '')
      face.setAttribute('aria-hidden', 'true')
      wrapper.append(face)
      face.onclick = () => {
        if (!node.closest('label')) node.click()
      }
    } else if (['text', 'url', 'number', 'password', 'search', 'email', 'tel'].includes(node.type)) {
      const wrapper = frame(node, whaleInputProps.field)
      node.setAttribute(whaleInputProps.input, '')
      for (const key of ['width', 'maxWidth', 'minWidth', 'flex']) {
        if (node.style[key]) {
          wrapper.style[key] = node.style[key]
          node.style[key] = ''
        }
      }
    }
  }
  function walk(element) {
    if (element.nodeType !== 1 || !element.isConnected) return
    if (element.matches(selector)) bind(element)
    element.querySelectorAll(selector).forEach(bind)
  }
  walk(document.body)
  const observer = new MutationObserver((records) => {
    let removed = false
    for (const record of records) {
      if (record.removedNodes.length) removed = true
      record.addedNodes.forEach(walk)
    }
    if (removed)
      for (const [node, dispose] of mounts)
        if (!node.isConnected) {
          mounts.delete(node)
          dispose()
        }
  })
  observer.observe(document.body, { childList: true, subtree: true })
}

/** Slot 只迁移现有业务节点一次；切页不重建表单、音频和画布。 */
function Slot({ nodes }) {
  const ref = React.useRef(null)
  React.useLayoutEffect(() => {
    ref.current.append(...nodes)
  }, [nodes])
  return <div className="module-slot" ref={ref} />
}
export function mount({ title, themeKey, tabs, toolbar, initial, onSelect, extras = [], rail }) {
  const host = document.createElement('div')
  host.id = 'nexus-window'
  document.body.prepend(host)
  const root = createRoot(host)
  let active = initial || tabs[0].id
  function select(id) {
    if (active === id || !tabs.some((item) => item.id === id && !item.hidden)) return
    active = id
    render()
    onSelect?.(id)
  }
  function render() {
    root.render(
      <ModuleWindow
        title={title}
        themeKey={themeKey}
        items={tabs.filter((item) => !item.hidden)}
        active={active}
        select={select}
        toolbar={<Slot nodes={toolbar} />}
        overlay={<Slot nodes={extras} />}
        rail={rail && <Slot nodes={rail} />}
      >
        {(id) => <Slot nodes={tabs.find((item) => item.id === id).nodes} />}
      </ModuleWindow>
    )
  }
  flushSync(render)
  bindControls()
  return {
    select,
    refresh: render,
    show(id) {
      tabs.find((t) => t.id === id).hidden = false
      flushSync(render)
    }
  }
}

export { confirmAction } from './shell.jsx'
