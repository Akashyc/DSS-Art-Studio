import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DATA_ROOT, SETTINGS_ROOT } from '../config.js'
import { assertInsideRoot } from '../rules/validator.js'

// 相册界面允许损坏的索引回退为空列表。复用素材时无解锁权限，不能把读失败当作公开。
export function assertPublicArtwork(id: string) {
  let restricted: boolean
  try {
    const file = assertInsideRoot(path.join(SETTINGS_ROOT, 'albums.json'), DATA_ROOT)
    if (!fs.lstatSync(file, { throwIfNoEntry: false })) return
    const albums = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!Array.isArray(albums) || albums.some(a => typeof a?.id !== 'string' || !a.id.trim() ||
      typeof a.name !== 'string' || !Array.isArray(a.artworkIds) ||
      a.artworkIds.some((key: unknown) => typeof key !== 'string' || !key || key !== key.trim()) ||
      typeof a.hidden !== 'boolean' || typeof a.locked !== 'boolean')) throw new Error()
    restricted = albums.some(a => (a.hidden || a.locked) && a.artworkIds.includes(id))
  } catch {
    throw new Error('无法确认相册权限，请先核对相册记录。')
  }
  if (restricted) throw new Error('不能复用隐藏或锁定相册中的作品。')
}

export interface AlbumRecord {
  id: string
  name: string
  description?: string
  coverArtworkId?: string
  artworkIds: string[]
  hidden: boolean
  locked: boolean
  passwordSalt?: string
  passwordHash?: string
  createdAt: string
  updatedAt: string
}

export interface AlbumPublicSummary {
  id: string
  name: string
  description: string
  coverArtworkId?: string
  artworkIds: string[]
  artworkCount: number
  hidden: boolean
  locked: boolean
  unlocked: boolean
  createdAt: string
  updatedAt: string
}

export interface AlbumsListResponse {
  albums: AlbumPublicSummary[]
  /** 属于隐藏相册或未解锁加密相册的作品 ID 集合，主瀑布流默认将其隐身 */
  protectedArtworkIds: string[]
  hiddenCount: number
  unlockedCount: number
}

interface UnlockSession {
  albumId: string
  expiresAt: number
}

const UNLOCK_TTL_MS = 12 * 60 * 60 * 1000
const unlockTokens = new Map<string, UnlockSession>()

function getAlbumsFilePath(customPath?: string): string {
  return customPath || path.join(SETTINGS_ROOT, 'albums.json')
}

function hashPassword(password: string, salt?: string): { salt: string; hash: string } {
  const realSalt = salt || crypto.randomBytes(16).toString('hex')
  const derived = crypto.scryptSync(password, realSalt, 32).toString('hex')
  return { salt: realSalt, hash: derived }
}

function verifyPassword(password: string, record: AlbumRecord): boolean {
  if (!record.locked || !record.passwordHash || !record.passwordSalt) return true
  if (typeof password !== 'string' || !password) return false
  try {
    const candidate = crypto.scryptSync(password, record.passwordSalt, 32)
    const expected = Buffer.from(record.passwordHash, 'hex')
    if (candidate.length !== expected.length) return false
    return crypto.timingSafeEqual(candidate, expected)
  } catch {
    return false
  }
}

function pruneExpiredTokens(): void {
  const now = Date.now()
  for (const [tok, sess] of unlockTokens) {
    if (sess.expiresAt <= now) unlockTokens.delete(tok)
  }
}

function isAlbumUnlockedByTokens(albumId: string, tokens: string[]): boolean {
  pruneExpiredTokens()
  for (const raw of tokens) {
    const t = raw.trim()
    if (!t) continue
    const sess = unlockTokens.get(t)
    if (sess && sess.albumId === albumId && sess.expiresAt > Date.now()) {
      return true
    }
  }
  return false
}

export function loadAlbumRecords(customPath?: string): AlbumRecord[] {
  const file = getAlbumsFilePath(customPath)
  if (!fs.existsSync(file)) return []
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'))
    if (!Array.isArray(parsed)) return []
    return parsed.filter((x): x is AlbumRecord => Boolean(x && typeof x.id === 'string' && typeof x.name === 'string'))
  } catch {
    return []
  }
}

function saveAlbumRecords(records: AlbumRecord[], customPath?: string): void {
  const file = getAlbumsFilePath(customPath)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(records, null, 2), 'utf-8')
  fs.renameSync(tmp, file)
}

function toPublicSummary(record: AlbumRecord, unlocked: boolean): AlbumPublicSummary {
  const canExpose = !record.locked || unlocked
  const ids = canExpose ? [...record.artworkIds] : []
  const cover = canExpose ? record.coverArtworkId || record.artworkIds[0] : undefined
  return {
    id: record.id,
    name: record.name,
    description: record.description || '',
    coverArtworkId: cover,
    artworkIds: ids,
    artworkCount: record.artworkIds.length,
    hidden: Boolean(record.hidden),
    locked: Boolean(record.locked),
    unlocked: record.locked ? unlocked : true,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt
  }
}

export function listAlbumsForClient(tokens: string[] = [], customPath?: string): AlbumsListResponse {
  const records = loadAlbumRecords(customPath)
  const protectedSet = new Set<string>()
  let hiddenCount = 0
  let unlockedCount = 0

  const albums = records.map((rec) => {
    const unlocked = rec.locked ? isAlbumUnlockedByTokens(rec.id, tokens) : true
    if (rec.hidden) hiddenCount++
    if (rec.locked && unlocked) unlockedCount++
    if (rec.hidden || rec.locked) {
      for (const artId of rec.artworkIds) protectedSet.add(artId)
    }
    return toPublicSummary(rec, unlocked)
  })

  return {
    albums,
    protectedArtworkIds: Array.from(protectedSet),
    hiddenCount,
    unlockedCount
  }
}

export function createAlbum(
  input: { name: string; description?: string; hidden?: boolean; password?: string },
  customPath?: string
): AlbumPublicSummary {
  const name = (input.name || '').trim()
  if (!name) throw new Error('相册名称不能为空。')
  if (name.length > 48) throw new Error('相册名称不能超过 48 个字符。')

  const records = loadAlbumRecords(customPath)
  const now = new Date().toISOString()
  const pwd = (input.password || '').trim()
  const hashed = pwd ? hashPassword(pwd) : null

  const rec: AlbumRecord = {
    id: `alb_${crypto.randomBytes(4).toString('hex')}`,
    name,
    description: (input.description || '').trim().slice(0, 160),
    artworkIds: [],
    hidden: Boolean(input.hidden),
    locked: Boolean(hashed),
    passwordSalt: hashed?.salt,
    passwordHash: hashed?.hash,
    createdAt: now,
    updatedAt: now
  }

  records.unshift(rec)
  saveAlbumRecords(records, customPath)
  return toPublicSummary(rec, !rec.locked)
}

export function updateAlbum(
  id: string,
  patch: {
    name?: string
    description?: string
    hidden?: boolean
    coverArtworkId?: string | null
    password?: string
    currentPassword?: string
    removePassword?: boolean
  },
  tokens: string[] = [],
  customPath?: string
): AlbumPublicSummary {
  const records = loadAlbumRecords(customPath)
  const rec = records.find((r) => r.id === id)
  if (!rec) throw new Error('目标相册不存在。')

  const unlocked = !rec.locked || isAlbumUnlockedByTokens(rec.id, tokens)
  const verifiedPwd = patch.currentPassword ? verifyPassword(patch.currentPassword, rec) : false
  const hasPrivilege = unlocked || verifiedPwd

  if (rec.locked && !hasPrivilege) {
    throw new Error('该相册已加密，请先解锁或输入当前密码后再修改设置。')
  }

  if (patch.name !== undefined) {
    const nextName = patch.name.trim()
    if (!nextName) throw new Error('相册名称不能为空。')
    if (nextName.length > 48) throw new Error('相册名称不能超过 48 个字符。')
    rec.name = nextName
  }
  if (patch.description !== undefined) {
    rec.description = patch.description.trim().slice(0, 160)
  }
  if (typeof patch.hidden === 'boolean') {
    rec.hidden = patch.hidden
  }
  if (patch.coverArtworkId !== undefined) {
    rec.coverArtworkId = patch.coverArtworkId || undefined
  }
  if (patch.removePassword) {
    if (rec.locked && !verifiedPwd && !unlocked) {
      throw new Error('取消密码前请先验证当前密码。')
    }
    rec.locked = false
    delete rec.passwordSalt
    delete rec.passwordHash
    for (const [tok, sess] of unlockTokens) {
      if (sess.albumId === rec.id) unlockTokens.delete(tok)
    }
  } else if (typeof patch.password === 'string' && patch.password.trim()) {
    const hashed = hashPassword(patch.password.trim())
    rec.locked = true
    rec.passwordSalt = hashed.salt
    rec.passwordHash = hashed.hash
    for (const [tok, sess] of unlockTokens) {
      if (sess.albumId === rec.id) unlockTokens.delete(tok)
    }
  }

  rec.updatedAt = new Date().toISOString()
  saveAlbumRecords(records, customPath)
  return toPublicSummary(rec, !rec.locked || isAlbumUnlockedByTokens(rec.id, tokens))
}

export function deleteAlbum(id: string, tokens: string[] = [], password?: string, customPath?: string): boolean {
  const records = loadAlbumRecords(customPath)
  const idx = records.findIndex((r) => r.id === id)
  if (idx < 0) return false
  const rec = records[idx]
  if (rec.locked && !isAlbumUnlockedByTokens(rec.id, tokens) && !verifyPassword(password || '', rec)) {
    throw new Error('加密相册请先解锁后再删除。')
  }
  records.splice(idx, 1)
  saveAlbumRecords(records, customPath)
  for (const [tok, sess] of unlockTokens) {
    if (sess.albumId === id) unlockTokens.delete(tok)
  }
  return true
}

export function modifyAlbumItems(
  id: string,
  action: 'add' | 'remove',
  artworkIds: string[],
  tokens: string[] = [],
  customPath?: string
): AlbumPublicSummary {
  const records = loadAlbumRecords(customPath)
  const rec = records.find((r) => r.id === id)
  if (!rec) throw new Error('目标相册不存在。')

  const unlocked = !rec.locked || isAlbumUnlockedByTokens(rec.id, tokens)
  if (action === 'remove' && !unlocked) {
    throw new Error('请先解锁该加密相册再移出作品。')
  }

  const cleanIds = Array.from(new Set((artworkIds || []).map((x) => String(x || '').trim()).filter(Boolean)))
  if (action === 'add') {
    const existing = new Set(rec.artworkIds)
    const toPrepend = cleanIds.filter((x) => !existing.has(x))
    rec.artworkIds = [...toPrepend, ...rec.artworkIds]
  } else {
    const removeSet = new Set(cleanIds)
    rec.artworkIds = rec.artworkIds.filter((x) => !removeSet.has(x))
    if (rec.coverArtworkId && removeSet.has(rec.coverArtworkId)) {
      rec.coverArtworkId = undefined
    }
  }

  rec.updatedAt = new Date().toISOString()
  saveAlbumRecords(records, customPath)
  return toPublicSummary(rec, unlocked)
}

export function unlockAlbum(
  id: string,
  password: string,
  customPath?: string
): { ok: boolean; token?: string; album?: AlbumPublicSummary; error?: string } {
  const records = loadAlbumRecords(customPath)
  const rec = records.find((r) => r.id === id)
  if (!rec) return { ok: false, error: '相册不存在。' }
  if (!rec.locked) {
    return { ok: true, album: toPublicSummary(rec, true) }
  }
  if (!verifyPassword(password, rec)) {
    return { ok: false, error: '密码不正确，请重试。' }
  }
  pruneExpiredTokens()
  const token = crypto.randomBytes(24).toString('hex')
  unlockTokens.set(token, { albumId: rec.id, expiresAt: Date.now() + UNLOCK_TTL_MS })
  return { ok: true, token, album: toPublicSummary(rec, true) }
}

export function lockAllAlbums(tokens?: string[]): void {
  if (tokens && tokens.length > 0) {
    for (const raw of tokens) {
      unlockTokens.delete(raw.trim())
    }
    return
  }
  unlockTokens.clear()
}

export function pruneDeletedArtworkFromAlbums(artworkId: string, customPath?: string): void {
  const records = loadAlbumRecords(customPath)
  let changed = false
  for (const rec of records) {
    const before = rec.artworkIds.length
    rec.artworkIds = rec.artworkIds.filter((id) => id !== artworkId)
    if (rec.artworkIds.length !== before) {
      changed = true
      if (rec.coverArtworkId === artworkId) rec.coverArtworkId = undefined
      rec.updatedAt = new Date().toISOString()
    }
  }
  if (changed) saveAlbumRecords(records, customPath)
}
