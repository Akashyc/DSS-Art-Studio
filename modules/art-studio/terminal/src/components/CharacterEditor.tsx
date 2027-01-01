import React, { useCallback, useEffect, useRef, useState } from 'react'

import { isCharacterLora } from '../../../rules/character-lora.js'
import { api } from '../api'
import { ModuleField, TerminalButton, ModuleSelect } from '../nexus'
import type { AssetInventoryResponse, CharacterProfile } from '../types'
import { confirmAction } from '../utils/confirmAction'
import { RefCropModal } from './RefCropModal'

import './character-editor.css'

interface Props {
  profile?: CharacterProfile
  inventory: AssetInventoryResponse | null
  onClose: () => void
  onSaved: (profile: CharacterProfile) => void
  onDeleted: (id: string) => void
}

type Slot = 'sheetPath' | 'portraitPath'
type Draft = Omit<CharacterProfile, 'id' | 'updatedAt'>
const slots = { sheetPath: '人设图', portraitPath: '全身立绘' } as const
const engines = { krea2: 'Krea2', moss: 'MOSS' } as const

export function CharacterEditor(props: Props) {
  return <Editor key={props.profile?.id} {...props} />
}

function Editor({ profile, inventory, onClose, onSaved, onDeleted }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [draft, setDraft] = useState<Draft>(
    () =>
      profile || {
        name: '',
        engine: 'krea2',
        appearance: '',
        avoid: '',
        loras: [],
        triggerWords: ''
      }
  )
  const [broken, setBroken] = useState<Partial<Record<Slot, string>>>({})
  const [pending, setPending] = useState('')
  const [error, setError] = useState('')
  const [cropping, setCropping] = useState(false)
  const closeCrop = useCallback(() => setCropping(false), [])
  const nameInput = useRef<HTMLInputElement>(null)
  const locked = useRef(false)
  const { engine, sheetPath, portraitPath, loras, triggerWords } = draft

  useEffect(() => {
    const modal = dialog.current!
    modal.showModal()
    nameInput.current?.focus()
    return () => modal.close()
  }, [])

  const files = new Map(
    (inventory?.localModels[engine]?.loras || []).filter((f) => f.sizeBytes > 0 && isCharacterLora(f.filename, f.category, engine)).map((f) => [f.filename, f])
  )
  const choices = [...files.values()].filter((f) => !loras.some((l) => l.file === f.filename))
  const words = new Set(loras.flatMap((l) => files.get(l.file)?.triggerWords || []))
  const missing = loras.some((l) => !files.has(l.file))
  const invalidImage = (sheetPath && broken.sheetPath === sheetPath) || (portraitPath && broken.portraitPath === portraitPath)
  const canSave = draft.name.trim() && (sheetPath || portraitPath) && !invalidImage && !missing && !pending && !cropping

  function update(change: Partial<Draft>) {
    setDraft((prev) => ({ ...prev, ...change }))
    setError('')
  }

  async function run(label: string, action: () => Promise<void>) {
    if (locked.current || !dialog.current?.open) return
    locked.current = true
    setPending(label)
    setError('')
    try {
      await action()
    } catch (err) {
      if (cropping) throw err
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      locked.current = false
      setPending('')
    }
  }

  function upload(slot: Slot, file: File) {
    return run(`正在上传${slots[slot]}`, async () => {
      if (!/\.(png|jpe?g|webp|bmp)$/i.test(file.name)) throw new Error('请选择 PNG、JPEG、WebP 或 BMP 图片。')
      const { path } = await api.uploadCharacterImage(file)
      if (!dialog.current?.open) return
      setBroken((prev) => ({ ...prev, [slot]: undefined }))
      update({ [slot]: path })
    })
  }

  function save(event: React.FormEvent) {
    event.preventDefault()
    event.stopPropagation()
    if (!canSave) return
    void run('正在保存', async () => {
      const saved = await api.saveCharacter({
        ...draft,
        name: draft.name.trim(),
        ...(profile && { id: profile.id, updatedAt: profile.updatedAt })
      })
      if (dialog.current?.open) onSaved(saved)
    })
  }

  async function remove() {
    if (!profile || !(await confirmAction(`确认删除「${profile.name}」的角色档案？原始图片、LoRA 和作品都会保留。`))) return
    void run('正在删除', async () => {
      await api.deleteCharacter(profile.id)
      if (dialog.current?.open) onDeleted(profile.id)
    })
  }

  async function changeEngine(next: Draft['engine']) {
    if (next === engine) return
    if ((loras.length || triggerWords.trim()) && !(await confirmAction('切换重绘引擎会清空当前的 LoRA 和触发词，继续吗？'))) return
    update({ engine: next, loras: [], triggerWords: '' })
  }

  function imageSlot(slot: Slot) {
    const label = slots[slot]
    const path = draft[slot]
    const failed = path && broken[slot] === path
    return (
      <div>
        <div className="ce-heading">
          <strong>{label}</strong>
          {path && (
            <TerminalButton small aria-label={`清除${label}`} onClick={() => update({ [slot]: undefined })}>
              清除
            </TerminalButton>
          )}
        </div>
        <label className="ce-image">
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,image/bmp"
            aria-label={(path ? '替换' : '选择') + label}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0]
              e.currentTarget.value = ''
              if (file) void upload(slot, file)
            }}
          />
          {path && !failed && <img key={path} src={api.characterImage(path)} alt={label} onError={() => setBroken((prev) => ({ ...prev, [slot]: path }))} />}
          {failed && (
            <span role="alert" className="asset-error">
              图片失效，请替换或清除
            </span>
          )}
          <span className={path && !failed ? 'ce-replace' : ''}>{path ? '替换图片' : `＋ 选择${label}`}</span>
        </label>
      </div>
    )
  }

  return (
    <dialog
      className="character-editor"
      ref={dialog}
      aria-label="角色档案"
      onCancel={(e) => {
        e.preventDefault()
        if (!locked.current && !cropping) onClose()
      }}
      onPaste={(e) => e.stopPropagation()}
    >
      <form onSubmit={save}>
        <header className="ce-heading">
          <h2 className="card-title">{profile ? '编辑角色档案' : '新建角色档案'}</h2>
          <button type="button" className="icon-action" disabled={!!pending} onClick={onClose} aria-label="关闭">
            ✕
          </button>
        </header>
        <div className="ce-scroll" data-dss-select-port="">
          <fieldset className="ce-fields" disabled={!!pending}>
            <div className="ce-heading ce-name">
              <label>
                <span className="field-label">角色名称</span>
                <ModuleField
                  ref={nameInput}
                  required
                  maxLength={48}
                  placeholder="输入角色名称"
                  value={draft.name}
                  onChange={(e) => update({ name: e.currentTarget.value })}
                />
              </label>
              <div>
                <span className="field-label">重绘引擎</span>
                <div className="seg-control" role="group" aria-label="重绘引擎">
                  {(['krea2', 'moss'] as const).map((id) => (
                    <button key={id} type="button" className="seg-btn" aria-pressed={engine === id} onClick={() => changeEngine(id)}>
                      {engines[id]}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <section>
              <div className="ce-pair">
                {imageSlot('sheetPath')}
                {imageSlot('portraitPath')}
              </div>
              <div className="ce-heading ce-hint">
                <span>
                  {portraitPath
                    ? '重绘会以全身立绘为参考。'
                    : sheetPath
                      ? '可以先保存人设图，重绘前请补充单人全身立绘。'
                      : '请至少选择一张图片。重绘需要单人全身立绘。'}
                </span>
                {sheetPath && broken.sheetPath !== sheetPath && (
                  <TerminalButton small onClick={() => setCropping(true)}>
                    {portraitPath ? '从人设图重新裁取' : '从人设图裁出全身立绘'}
                  </TerminalButton>
                )}
              </div>
            </section>
            <div className="ce-pair ce-text">
              <label>
                <span className="field-label">外观特征</span>
                <textarea
                  className="textarea"
                  rows={2}
                  value={draft.appearance}
                  placeholder="如银白长发、紫色眼睛、白色龙角"
                  onChange={(e) => update({ appearance: e.currentTarget.value })}
                />
              </label>
              <label>
                <span className="field-label">禁止变化项</span>
                <textarea
                  className="textarea"
                  rows={2}
                  value={draft.avoid}
                  placeholder="如不要改变发色、不要增加项链"
                  onChange={(e) => update({ avoid: e.currentTarget.value })}
                />
              </label>
            </div>
            <div className="ce-loras">
              <label>
                <span className="field-label">角色与画风 LoRA · {engines[engine]}</span>
                <ModuleSelect
                  aria-label="角色与画风 LoRA"
                  value=""
                  disabled={!choices.length}
                  onValueChange={(value) => {
                    if (value) update({ loras: [...loras, { file: value, strength: 0.8 }] })
                  }}
                >
                  <option value="" disabled>
                    {choices.length ? '＋ 添加本机已安装的 LoRA' : !inventory ? '尚未读取本机清单' : files.size ? '已添加全部可用 LoRA' : '暂无可用 LoRA'}
                  </option>
                  {choices.map((f) => (
                    <option key={f.filename} value={f.filename} title={f.filename}>
                      {f.category && !f.displayName?.startsWith('[') ? `［${f.category}］` : ''}
                      {f.displayName || f.filename}
                    </option>
                  ))}
                </ModuleSelect>
              </label>
              {loras.map(({ file, strength }, i) => (
                <div className="ce-weight" key={file}>
                  <span title={file}>
                    {files.get(file)?.displayName || file}
                    {!files.has(file) && <strong className="asset-error"> · 无法使用，请检查安装或移除</strong>}
                  </span>
                  <label>
                    强度
                    <ModuleField
                      aria-label={`${file} 强度`}
                      type="number"
                      required
                      min={-2}
                      max={3}
                      step="any"
                      value={Number.isFinite(strength) ? strength : ''}
                      onChange={(e) => update({ loras: loras.map((l, index) => (index === i ? { file, strength: e.currentTarget.valueAsNumber } : l)) })}
                    />
                  </label>
                  <TerminalButton small aria-label={`移除 ${file}`} onClick={() => update({ loras: loras.filter((l) => l.file !== file) })}>
                    移除
                  </TerminalButton>
                </div>
              ))}
            </div>
            <div>
              <label>
                <span className="field-label">触发词</span>
                <ModuleField placeholder="多个词组用逗号分隔" value={triggerWords} onChange={(e) => update({ triggerWords: e.currentTarget.value })} />
              </label>
              {!!words.size && (
                <div className="ce-triggers">
                  {[...words].map((word) => (
                    <TerminalButton
                      small
                      key={word}
                      disabled={triggerWords.split(/[,，]/).some((w) => w.trim() === word)}
                      onClick={() => update({ triggerWords: [triggerWords.trim(), word].filter(Boolean).join(', ') })}
                    >
                      ＋ {word}
                    </TerminalButton>
                  ))}
                </div>
              )}
            </div>
          </fieldset>
        </div>
        <footer>
          {error && (
            <p role="alert" className="asset-error">
              {error}
            </p>
          )}
          <div className="ce-heading">
            {profile && (
              <TerminalButton small danger onClick={remove} disabled={!!pending}>
                删除档案
              </TerminalButton>
            )}
            <span role="status">{pending}</span>
            <TerminalButton small onClick={onClose} disabled={!!pending}>
              取消
            </TerminalButton>
            <TerminalButton small primary type="submit" disabled={!canSave}>
              保存档案
            </TerminalButton>
          </div>
        </footer>
      </form>
      {cropping && sheetPath && (
        <RefCropModal nativeSize imageUrl={api.characterImage(sheetPath)} onApply={(file) => upload('portraitPath', file)} onClose={closeCrop} />
      )}
    </dialog>
  )
}
