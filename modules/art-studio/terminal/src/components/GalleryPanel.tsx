import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../api'
import type { ArtworkVersion, EngineId, GalleryAlbum } from '../types'
import { exportComparisonCollage } from '../utils/collage'
import type { LightboxImage } from './ImageLightbox'
import type { ChainedInput } from './StudioPanel'
import { VideoCompare } from './VideoCompare'
import { ReviewSummary } from './DrawingOptions'
import { artworkLabel, mediaTitle } from '../../../rules/media-modes'

interface GalleryPanelProps {
  items: ArtworkVersion[]
  onChain: (input: ChainedInput) => void
  onReplay: (version: ArtworkVersion) => void
  onRefresh: () => Promise<void>
  onToast: (msg: string) => void
  onPreviewImage: (img: LightboxImage, scope?: ArtworkVersion[]) => void
}

type ActiveView = 'all' | 'favorites' | 'uncategorized' | `album:${string}`
type DensityMode = 'auto' | 3 | 4 | 5

const FAV_STORAGE_KEY = 'dss-art-studio-fav-artworks'
const DENSITY_STORAGE_KEY = 'dss-art-studio-gallery-density'
const ALBUM_TOKENS_SESSION_KEY = 'dss-art-studio-album-tokens'

function estimateAspectWeight(item: ArtworkVersion): number {
  const w = Number(item.output?.width || item.params?.width || 0)
  const h = Number(item.output?.height || item.params?.height || 0)
  if (w > 0 && h > 0) return Math.min(2.2, Math.max(0.45, h / w))
  return item.mediaType === 'video' ? 0.65 : 1.0
}

export const GalleryPanel: React.FC<GalleryPanelProps> = ({
  items,
  onChain,
  onReplay,
  onRefresh,
  onToast,
  onPreviewImage
}) => {
  const [outputDir, setOutputDir] = useState('')
  const [defaultDir, setDefaultDir] = useState('')
  const [savingDir, setSavingDir] = useState(false)
  const [dirModalOpen, setDirModalOpen] = useState(false)

  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [exportingCollage, setExportingCollage] = useState(false)
  const [comparison, setComparison] = useState<{ ids: string[]; view: ActiveView } | null>(null)
  const [splitPos, setSplitPos] = useState(50)

  const [engineFilter, setEngineFilter] = useState<'all' | EngineId>('all')
  const [mediaFilter, setMediaFilter] = useState<'all' | 'image' | 'video'>('all')
  const [search, setSearch] = useState('')
  const [density, setDensity] = useState<DensityMode>(() => {
    try {
      const saved = window.localStorage.getItem(DENSITY_STORAGE_KEY)
      if (saved === '3' || saved === '4' || saved === '5') return Number(saved) as 3 | 4 | 5
    } catch {
      // ignore
    }
    return 'auto'
  })
  const [viewportWidth, setViewportWidth] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1440))

  const [favIds, setFavIds] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem(FAV_STORAGE_KEY)
      return raw ? (JSON.parse(raw) as string[]) : []
    } catch {
      return []
    }
  })

  // 相册与私密加密状态
  const [albums, setAlbums] = useState<GalleryAlbum[]>([])
  const [protectedArtworkIds, setProtectedArtworkIds] = useState<string[]>([])
  const [hiddenCount, setHiddenCount] = useState(0)
  const [unlockedCount, setUnlockedCount] = useState(0)
  const [showHiddenAlbums, setShowHiddenAlbums] = useState(false)
  const [activeView, setActiveView] = useState<ActiveView>('all')
  const [albumTokens, setAlbumTokens] = useState<string[]>(() => {
    try {
      const raw = window.sessionStorage.getItem(ALBUM_TOKENS_SESSION_KEY)
      return raw ? (JSON.parse(raw) as string[]) : []
    } catch {
      return []
    }
  })

  // 浮层与弹窗状态
  const [openMenuId, setOpenMenuId] = useState<string | null>(null)
  const menuButton = useRef<HTMLButtonElement>(null)
  const menuPanel = useRef<HTMLDivElement>(null)
  const [albumPickerTargets, setAlbumPickerTargets] = useState<string[] | null>(null)
  const [albumModalMode, setAlbumModalMode] = useState<'create' | 'edit' | null>(null)
  const [editingAlbum, setEditingAlbum] = useState<GalleryAlbum | null>(null)
  const [albName, setAlbName] = useState('')
  const [albDesc, setAlbDesc] = useState('')
  const [albHidden, setAlbHidden] = useState(false)
  const [albUsePassword, setAlbUsePassword] = useState(false)
  const [albPassword, setAlbPassword] = useState('')
  const [albCurrentPassword, setAlbCurrentPassword] = useState('')
  const [albSaving, setAlbSaving] = useState(false)

  // 解锁输入框
  const [unlockPassword, setUnlockPassword] = useState('')
  const [unlocking, setUnlocking] = useState(false)
  const [unlockError, setUnlockError] = useState('')

  const saveTokens = useCallback((next: string[]) => {
    const clean = Array.from(new Set(next.filter(Boolean)))
    setAlbumTokens(clean)
    try {
      window.sessionStorage.setItem(ALBUM_TOKENS_SESSION_KEY, JSON.stringify(clean))
    } catch {
      // ignore
    }
    return clean
  }, [])

  const applyAlbumResponse = useCallback(
    (res: { albums: GalleryAlbum[]; protectedArtworkIds: string[]; hiddenCount: number; unlockedCount: number }) => {
      setAlbums(res.albums || [])
      setProtectedArtworkIds(res.protectedArtworkIds || [])
      setHiddenCount(res.hiddenCount || 0)
      setUnlockedCount(res.unlockedCount || 0)
    },
    []
  )

  const refreshAlbums = useCallback(
    async (tokensOverride?: string[]) => {
      try {
        const res = await api.listAlbums(tokensOverride ?? albumTokens)
        applyAlbumResponse(res)
      } catch {
        // ignore
      }
    },
    [albumTokens, applyAlbumResponse]
  )

  useEffect(() => {
    void refreshAlbums()
  }, [refreshAlbums])

  useEffect(() => {
    void api
      .getOutputDir()
      .then((res) => {
        setOutputDir(res.outputDir)
        setDefaultDir(res.defaultOutputDir)
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useLayoutEffect(() => {
    const button = menuButton.current
    const menu = menuPanel.current
    if (!button || !menu) return

    // 上下都放不下时，移到按钮侧面，尽量展示全部操作。
    const rect = button.getBoundingClientRect()
    const { clientWidth, clientHeight } = document.documentElement
    const { offsetWidth: width, offsetHeight: height } = menu
    const inset = 8
    const gap = 6
    let x = rect.right - width
    let y = rect.bottom + gap
    if (y + height > clientHeight - inset) {
      y = rect.top - gap - height
      if (y < inset) {
        x = rect.left >= width + inset + gap ? rect.left - gap - width : rect.right + gap
        y = rect.top - height / 2
      }
    }
    menu.style.left = Math.max(inset, Math.min(x, clientWidth - width - inset)) + 'px'
    menu.style.top = Math.max(inset, Math.min(y, clientHeight - height - inset)) + 'px'
    if (button.matches(':focus-visible')) menu.querySelector('button')?.focus({ preventScroll: true })

    const close = () => setOpenMenuId(null)
    const dismissOutside = (event: MouseEvent) => {
      if (event.target instanceof Node && !menu.contains(event.target) && !button.contains(event.target)) close()
    }
    window.addEventListener('click', dismissOutside, true)
    window.addEventListener('scroll', close)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('click', dismissOutside, true)
      window.removeEventListener('scroll', close)
      window.removeEventListener('resize', close)
    }
  }, [openMenuId])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setComparison(null)
        setDirModalOpen(false)
        setAlbumModalMode(null)
        setAlbumPickerTargets(null)
        menuButton.current?.focus({ preventScroll: true })
        setOpenMenuId(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const updateDensity = (next: DensityMode) => {
    setDensity(next)
    try {
      window.localStorage.setItem(DENSITY_STORAGE_KEY, String(next))
    } catch {
      // ignore
    }
  }

  const toggleFav = (id: string) => {
    setFavIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
      window.localStorage.setItem(FAV_STORAGE_KEY, JSON.stringify(next))
      return next
    })
  }

  const handleSaveDir = async (target: string) => {
    setSavingDir(true)
    try {
      const res = await api.saveOutputDir(target)
      setOutputDir(res.outputDir)
      await onRefresh()
      setDirModalOpen(false)
      onToast(`作品输出目录已更新：${res.outputDir}`)
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e))
    } finally {
      setSavingDir(false)
    }
  }

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const handleExportCollage = async () => {
    const picked = items.filter((i) => selectedIds.includes(i.id) && i.mediaType === 'image').slice(0, 4)
    if (picked.length < 2) {
      onToast('请至少勾选 2 张图片后再导出拼图。')
      return
    }
    setExportingCollage(true)
    try {
      await exportComparisonCollage(picked)
      onToast(`已导出 ${picked.length} 图对比拼图 PNG！`)
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e))
    } finally {
      setExportingCollage(false)
    }
  }

  const itemsById = useMemo(() => new Map(items.map((it) => [it.id, it])), [items])
  const protectedSet = useMemo(() => new Set(protectedArtworkIds), [protectedArtworkIds])
  const favSet = useMemo(() => new Set(favIds), [favIds])

  const allAssignedPublicIds = useMemo(() => {
    const s = new Set<string>()
    for (const alb of albums) {
      for (const id of alb.artworkIds) s.add(id)
    }
    for (const id of protectedArtworkIds) s.add(id)
    return s
  }, [albums, protectedArtworkIds])

  const activeAlbum = useMemo(() => {
    if (!activeView.startsWith('album:')) return null
    const id = activeView.slice('album:'.length)
    return albums.find((a) => a.id === id) || null
  }, [activeView, albums])

  const visibleAlbumsInShelf = useMemo(
    () => albums.filter((a) => showHiddenAlbums || !a.hidden),
    [albums, showHiddenAlbums]
  )

  const publicAllCount = useMemo(
    () => items.filter((it) => !protectedSet.has(it.id)).length,
    [items, protectedSet]
  )

  const publicFavCount = useMemo(
    () => items.filter((it) => !protectedSet.has(it.id) && favSet.has(it.id)).length,
    [items, protectedSet, favSet]
  )

  const uncategorizedCount = useMemo(
    () => items.filter((it) => !allAssignedPublicIds.has(it.id)).length,
    [items, allAssignedPublicIds]
  )

  const isLockedView = Boolean(activeAlbum && activeAlbum.locked && !activeAlbum.unlocked)

  const filteredItems = useMemo(() => {
    if (isLockedView) return []
    const q = search.trim().toLowerCase()
    let base: ArtworkVersion[] = []
    if (activeAlbum) {
      const idSet = new Set(activeAlbum.artworkIds)
      base = items.filter((it) => idSet.has(it.id))
    } else if (activeView === 'favorites') {
      base = items.filter((it) => !protectedSet.has(it.id) && favSet.has(it.id))
    } else if (activeView === 'uncategorized') {
      base = items.filter((it) => !allAssignedPublicIds.has(it.id))
    } else {
      // 「全部作品」自动隐身所有隐藏相册与加密相册里的作品，防止外露
      base = items.filter((it) => !protectedSet.has(it.id))
    }

    return base
      .filter((item) => {
        if (engineFilter !== 'all' && (item.portrait || item.engine !== engineFilter)) return false
        if (mediaFilter !== 'all' && item.mediaType !== mediaFilter) return false
        if (!q) return true
        return (
          (item.prompt || '').toLowerCase().includes(q) ||
          item.id.toLowerCase().includes(q) ||
          item.mode.toLowerCase().includes(q)
        )
      })
      .sort((a, b) => {
        if (activeView === 'all') {
          const fa = favSet.has(a.id) ? 0 : 1
          const fb = favSet.has(b.id) ? 0 : 1
          if (fa !== fb) return fa - fb
        }
        return b.createdAt.localeCompare(a.createdAt)
      })
  }, [
    isLockedView,
    search,
    activeAlbum,
    activeView,
    items,
    protectedSet,
    favSet,
    allAssignedPublicIds,
    engineFilter,
    mediaFilter
  ])

  const columnCount = useMemo(() => {
    if (viewportWidth < 680) return 2
    if (viewportWidth < 1020) return Math.min(3, density === 'auto' ? 3 : density)
    if (density !== 'auto') return density
    if (viewportWidth >= 1660) return 5
    if (viewportWidth >= 1260) return 4
    return 3
  }, [viewportWidth, density])

  // 按估计高宽比动态把作品分配到当前最短列，保证瀑布流自然平整且按最新顺序从左到右阅读
  const masonryColumns = useMemo(() => {
    const cols: ArtworkVersion[][] = Array.from({ length: columnCount }, () => [])
    const heights = new Array<number>(columnCount).fill(0)
    for (const item of filteredItems) {
      let minIdx = 0
      for (let i = 1; i < columnCount; i++) {
        if (heights[i] < heights[minIdx]) minIdx = i
      }
      cols[minIdx].push(item)
      heights[minIdx] += estimateAspectWeight(item) + 0.14
    }
    return cols
  }, [filteredItems, columnCount])

  const selectedImages = useMemo(
    () => items.filter((i) => selectedIds.includes(i.id) && i.mediaType === 'image'),
    [items, selectedIds]
  )
  const selectedVideos = selectedIds.length === 2
    ? selectedIds.map((id) => filteredItems.find((item) => item.id === id && item.mediaType === 'video'))
      .filter((item): item is ArtworkVersion => !!item)
    : []
  const videoPair = selectedVideos.length === 2
  const pair = videoPair ? selectedVideos : selectedImages
  const openCompare = async () => {
    if (videoPair) {
      try {
        const access = await api.listAlbums(albumTokens)
        const album = access.albums.find((item) => activeView === `album:${item.id}`)
        const visible = selectedIds.every((id) =>
          (!activeView.startsWith('album:') || (album?.unlocked && album.artworkIds.includes(id))) &&
          (!access.protectedArtworkIds.includes(id) || album?.locked || (album?.hidden && showHiddenAlbums)))
        if (!visible) return onToast('视频已不可见，请重新选择或解锁相册。')
      } catch {
        return onToast('未能核实相册权限，请稍后重试。')
      }
    }
    setSplitPos(50)
    setComparison({ ids: selectedIds, view: activeView })
  }

  const openCreateAlbumModal = () => {
    setEditingAlbum(null)
    setAlbName('')
    setAlbDesc('')
    setAlbHidden(false)
    setAlbUsePassword(false)
    setAlbPassword('')
    setAlbCurrentPassword('')
    setAlbumModalMode('create')
  }

  const openEditAlbumModal = (alb: GalleryAlbum) => {
    setEditingAlbum(alb)
    setAlbName(alb.name)
    setAlbDesc(alb.description || '')
    setAlbHidden(alb.hidden)
    setAlbUsePassword(alb.locked)
    setAlbPassword('')
    setAlbCurrentPassword('')
    setAlbumModalMode('edit')
  }

  const handleSubmitAlbumModal = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!albName.trim()) {
      onToast('请填写相册名称。')
      return
    }
    if (albumModalMode === 'create' && albUsePassword && !albPassword.trim()) {
      onToast('已开启密码加密，请设置访问密码。')
      return
    }
    setAlbSaving(true)
    try {
      if (albumModalMode === 'create') {
        const res = await api.createAlbum(
          {
            name: albName.trim(),
            description: albDesc.trim(),
            hidden: albHidden,
            password: albUsePassword ? albPassword.trim() : undefined
          },
          albumTokens
        )
        applyAlbumResponse(res)
        if (albHidden) setShowHiddenAlbums(true)
        setActiveView(`album:${res.album.id}`)
        onToast(`已新建相册「${res.album.name}」`)
      } else if (editingAlbum) {
        const removePassword = editingAlbum.locked && !albUsePassword
        const res = await api.updateAlbum(
          editingAlbum.id,
          {
            name: albName.trim(),
            description: albDesc.trim(),
            hidden: albHidden,
            ...(removePassword ? { removePassword: true } : {}),
            ...(albUsePassword && albPassword.trim() ? { password: albPassword.trim() } : {}),
            ...(albCurrentPassword.trim() ? { currentPassword: albCurrentPassword.trim() } : {})
          },
          albumTokens
        )
        applyAlbumResponse(res)
        if (albHidden) setShowHiddenAlbums(true)
        onToast(`已更新相册「${res.album.name}」`)
      }
      setAlbumModalMode(null)
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err))
    } finally {
      setAlbSaving(false)
    }
  }

  const handleDeleteAlbum = async (alb: GalleryAlbum) => {
    if (!window.confirm(`确定删除相册「${alb.name}」？\n（放心：仅删除相册分组，硬盘里的图片与视频原文件不会删除。）`)) {
      return
    }
    try {
      const res = await api.deleteAlbum(alb.id, albumTokens)
      applyAlbumResponse(res)
      if (activeView === `album:${alb.id}`) setActiveView('all')
      setAlbumModalMode(null)
      onToast(`已删除相册「${alb.name}」`)
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err))
    }
  }

  const handleUnlockActiveAlbum = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!activeAlbum || !unlockPassword.trim()) return
    setUnlocking(true)
    setUnlockError('')
    try {
      const res = await api.unlockAlbum(activeAlbum.id, unlockPassword.trim(), albumTokens)
      if (res.token) {
        saveTokens([...albumTokens, res.token])
      }
      applyAlbumResponse(res)
      setUnlockPassword('')
      onToast(`已解锁相册「${activeAlbum.name}」`)
    } catch (err) {
      setUnlockError(err instanceof Error ? err.message : '密码不正确')
    } finally {
      setUnlocking(false)
    }
  }

  const handleLockAllVault = async () => {
    try {
      const res = await api.lockAllAlbums(albumTokens)
      saveTokens([])
      applyAlbumResponse(res)
      setShowHiddenAlbums(false)
      if (activeAlbum && (activeAlbum.hidden || activeAlbum.locked)) {
        setActiveView('all')
      }
      setSelectedIds([])
      onToast('已一键锁定并隐藏所有私密相册。')
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err))
    }
  }

  const handleAssignToAlbum = async (albumId: string, targetIds: string[], action: 'add' | 'remove' = 'add') => {
    try {
      const res = await api.modifyAlbumItems(albumId, action, targetIds, albumTokens)
      applyAlbumResponse(res)
      const alb = res.album
      onToast(
        action === 'add'
          ? `已将 ${targetIds.length} 件作品收入相册「${alb.name}」${alb.hidden || alb.locked ? '（已自动从公开瀑布流隐身）' : ''}`
          : `已从相册「${alb.name}」移出 ${targetIds.length} 件作品`
      )
      setAlbumPickerTargets(null)
      if (action === 'add' && (alb.hidden || alb.locked)) {
        setSelectedIds((prev) => prev.filter((id) => !targetIds.includes(id)))
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err))
    }
  }

  const handleSetAlbumCover = async (albumId: string, artworkId: string) => {
    try {
      const res = await api.updateAlbum(albumId, { coverArtworkId: artworkId }, albumTokens)
      applyAlbumResponse(res)
      onToast('已设为当前相册封面！')
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err))
    }
  }

  const handleDeleteArtwork = async (item: ArtworkVersion) => {
    if (!window.confirm(`确认永久删除作品 ${item.id}？该操作不可撤销。`)) return
    try {
      await api.deleteGalleryItem(item.id)
      setSelectedIds((prev) => prev.filter((x) => x !== item.id))
      await Promise.all([onRefresh(), refreshAlbums()])
      onToast(`已删除作品 ${item.id}`)
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e))
    }
  }

  const handleBatchDelete = async () => {
    if (selectedIds.length === 0) return
    if (!window.confirm(`确认永久删除选中的 ${selectedIds.length} 件作品？该操作不可撤销。`)) return
    let deleted = 0
    for (const id of [...selectedIds]) {
      try {
        await api.deleteGalleryItem(id)
        deleted++
      } catch {
        // ignore single failure
      }
    }
    setSelectedIds([])
    await Promise.all([onRefresh(), refreshAlbums()])
    onToast(`已批量删除 ${deleted} 件作品`)
  }

  const getCoverThumbUrl = (artworkId?: string): string | null => {
    if (!artworkId) return null
    const art = itemsById.get(artworkId)
    if (!art || art.mediaType !== 'image') return null
    return `/files/thumbs/${art.id}.webp`
  }

  const getCoverFallbackUrl = (artworkId?: string): string | null => {
    if (!artworkId) return null
    const art = itemsById.get(artworkId)
    if (!art || art.mediaType !== 'image') return null
    return `/files/outputs/${art.relativePath}`
  }

  const firstPublicImage = useMemo(() => items.find((i) => !protectedSet.has(i.id) && i.mediaType === 'image'), [items, protectedSet])
  const firstFavImage = useMemo(
    () => items.find((i) => !protectedSet.has(i.id) && favSet.has(i.id) && i.mediaType === 'image'),
    [items, protectedSet, favSet]
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* 顶部相册画廊头 + 相册封面横栏 */}
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className="card-header" style={{ marginBottom: 0 }}>
          <div>
            <h2 className="card-title">
              {activeAlbum ? `📁 ${activeAlbum.name}` : activeView === 'favorites' ? '★ 我的收藏' : activeView === 'uncategorized' ? '🗂️ 未归类作品' : '🖼️ 作品画廊'}
              <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-dim)', marginLeft: 8 }}>
                {isLockedView ? `${activeAlbum?.artworkCount || 0} 件已加密` : `${filteredItems.length} 件`}
              </span>
            </h2>
            <p className="card-sub">
              {activeAlbum?.description
                ? activeAlbum.description
                : '流式瀑布相册排版：点击大图全屏沉浸浏览（←/→ 键翻图），悬停卡片随时收藏、归入相册或复现配方。'}
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            {activeAlbum && (!activeAlbum.locked || activeAlbum.unlocked) && (
              <button type="button" className="btn btn-sm" onClick={() => openEditAlbumModal(activeAlbum)}>
                ✎ 管理本相册
              </button>
            )}
            {(hiddenCount > 0 || showHiddenAlbums) && (
              <button
                type="button"
                className={`btn btn-sm ${showHiddenAlbums ? 'btn-primary' : ''}`}
                onClick={() => {
                  const next = !showHiddenAlbums
                  setShowHiddenAlbums(next)
                  if (!next && activeAlbum?.hidden) setActiveView('all')
                }}
                title="切换显示或隐藏私密相册入口"
              >
                {showHiddenAlbums ? '🙈 隐藏私密相册' : `👁️ 显示隐藏相册 (${hiddenCount})`}
              </button>
            )}
            {(unlockedCount > 0 || showHiddenAlbums) && (
              <button type="button" className="btn btn-sm" onClick={handleLockAllVault} title="立即锁定所有已解锁相册并收起隐藏相册">
                🔒 一键上锁
              </button>
            )}
            <button type="button" className="btn btn-sm btn-primary" onClick={openCreateAlbumModal}>
              + 新建相册
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={async () => {
                try {
                  await api.openOutputDir()
                } catch (e) {
                  onToast(e instanceof Error ? e.message : String(e))
                }
              }}
            >
              📂 打开目录
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setDirModalOpen(true)}>
              ⚙ 输出目录
            </button>
          </div>
        </div>

        {/* 可视化相册封面横栏 */}
        <div className="album-shelf">
          <button
            type="button"
            className={`album-tile ${activeView === 'all' ? 'active' : ''}`}
            onClick={() => {
              setActiveView('all')
              setSelectedIds([])
            }}
          >
            <div className="album-tile-cover">
              {firstPublicImage ? (
                <img
                  src={`/files/thumbs/${firstPublicImage.id}.webp`}
                  onError={(e) => {
                    const el = e.currentTarget
                    if (!el.dataset.fb) {
                      el.dataset.fb = '1'
                      el.src = `/files/outputs/${firstPublicImage.relativePath}`
                    }
                  }}
                  alt="全部作品"
                />
              ) : (
                <span className="cover-icon">🖼️</span>
              )}
            </div>
            <div className="album-tile-meta">
              <span className="album-tile-name">全部作品</span>
              <span className="album-tile-count">{publicAllCount}</span>
            </div>
          </button>

          <button
            type="button"
            className={`album-tile ${activeView === 'favorites' ? 'active' : ''}`}
            onClick={() => {
              setActiveView('favorites')
              setSelectedIds([])
            }}
          >
            <div className="album-tile-cover">
              {firstFavImage ? (
                <img
                  src={`/files/thumbs/${firstFavImage.id}.webp`}
                  onError={(e) => {
                    const el = e.currentTarget
                    if (!el.dataset.fb) {
                      el.dataset.fb = '1'
                      el.src = `/files/outputs/${firstFavImage.relativePath}`
                    }
                  }}
                  alt="我的收藏"
                />
              ) : (
                <span className="cover-icon">★</span>
              )}
            </div>
            <div className="album-tile-meta">
              <span className="album-tile-name">我的收藏</span>
              <span className="album-tile-count">{publicFavCount}</span>
            </div>
          </button>

          {albums.length > 0 && (
            <button
              type="button"
              className={`album-tile ${activeView === 'uncategorized' ? 'active' : ''}`}
              onClick={() => {
                setActiveView('uncategorized')
                setSelectedIds([])
              }}
            >
              <div className="album-tile-cover">
                <span className="cover-icon">🗂️</span>
              </div>
              <div className="album-tile-meta">
                <span className="album-tile-name">未归类</span>
                <span className="album-tile-count">{uncategorizedCount}</span>
              </div>
            </button>
          )}

          {visibleAlbumsInShelf.map((alb) => {
            const isLockedClosed = alb.locked && !alb.unlocked
            const coverThumb = !isLockedClosed ? getCoverThumbUrl(alb.coverArtworkId) : null
            const coverFallback = !isLockedClosed ? getCoverFallbackUrl(alb.coverArtworkId) : null
            const isAct = activeView === `album:${alb.id}`
            return (
              <button
                key={alb.id}
                type="button"
                className={`album-tile ${isAct ? 'active' : ''} ${alb.hidden ? 'is-hidden' : ''}`}
                onClick={() => {
                  setActiveView(`album:${alb.id}`)
                  setUnlockError('')
                  setUnlockPassword('')
                  setSelectedIds([])
                }}
              >
                <div className={`album-tile-cover ${isLockedClosed ? 'locked-cover' : ''}`}>
                  {isLockedClosed ? (
                    <span className="cover-icon">🔒</span>
                  ) : coverThumb ? (
                    <img
                      src={coverThumb}
                      onError={(e) => {
                        const el = e.currentTarget
                        if (!el.dataset.fb && coverFallback) {
                          el.dataset.fb = '1'
                          el.src = coverFallback
                        }
                      }}
                      alt={alb.name}
                    />
                  ) : (
                    <span className="cover-icon">📁</span>
                  )}
                  {(alb.locked || alb.hidden) && (
                    <div className="album-tile-badges">
                      {alb.hidden && <span className="album-mini-badge">🙈 隐藏</span>}
                      {alb.locked && <span className="album-mini-badge">{alb.unlocked ? '🔓' : '🔒'}</span>}
                    </div>
                  )}
                </div>
                <div className="album-tile-meta">
                  <span className="album-tile-name" title={alb.name}>
                    {alb.name}
                  </span>
                  <span className="album-tile-count">{alb.artworkCount}</span>
                </div>
              </button>
            )
          })}

          <button type="button" className="album-tile album-tile-new" onClick={openCreateAlbumModal}>
            <span style={{ fontSize: 22, lineHeight: 1 }}>＋</span>
            <span style={{ fontSize: 12.5, fontWeight: 600 }}>新建相册</span>
          </button>
        </div>

        {/* 轻量筛选与瀑布列数控制 */}
        {!isLockedView && (
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', flex: 1 }}>
              <div className="seg-control">
                {(['all', 'tela', 'krea2', 'moss'] as const).map((eng) => (
                  <button
                    key={eng}
                    type="button"
                    className={`seg-btn ${engineFilter === eng ? 'active' : ''}`}
                    onClick={() => setEngineFilter(eng)}
                  >
                    {eng === 'all' ? '全部引擎' : eng.toUpperCase()}
                  </button>
                ))}
              </div>
              <div className="seg-control">
                {([
                  ['all', '全部'],
                  ['image', '图片'],
                  ['video', '视频']
                ] as const).map(([m, label]) => (
                  <button
                    key={m}
                    type="button"
                    className={`seg-btn ${mediaFilter === m ? 'active' : ''}`}
                    onClick={() => setMediaFilter(m)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <input
                className="input"
                style={{ flex: 1, minWidth: 180, maxWidth: 320, padding: '7px 11px' }}
                placeholder="🔍 搜索提示词、模式或版本号..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>

            <div className="seg-control" title="切换瀑布流列数密度">
              {([
                ['auto', '自适应'],
                [3, '3 列'],
                [4, '4 列'],
                [5, '5 列']
              ] as const).map(([val, label]) => (
                <button
                  key={String(val)}
                  type="button"
                  className={`seg-btn ${density === val ? 'active' : ''}`}
                  onClick={() => updateDensity(val)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* 多选操作浮动条 */}
      {selectedIds.length > 0 && !isLockedView && (
        <div className="gallery-batch-bar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <strong style={{ fontSize: 13.5 }}>已选 {selectedIds.length} 件作品</strong>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setSelectedIds(filteredItems.map((i) => i.id))}
            >
              全选当前 ({filteredItems.length})
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setSelectedIds([])}>
              取消选择
            </button>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => setAlbumPickerTargets([...selectedIds])}>
              📁 收入相册
            </button>
            {activeAlbum && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => handleAssignToAlbum(activeAlbum.id, [...selectedIds], 'remove')}
              >
                移出「{activeAlbum.name}」
              </button>
            )}
            {pair.length === 2 && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={openCompare}
              >
                ↔ A/B 对比
              </button>
            )}
            {selectedImages.length >= 2 && selectedImages.length <= 4 && (
              <button type="button" className="btn btn-sm" disabled={exportingCollage} onClick={handleExportCollage}>
                {exportingCollage ? '拼图中...' : `拼图 (${selectedImages.length})`}
              </button>
            )}
            <button type="button" className="btn btn-sm btn-danger" onClick={handleBatchDelete}>
              🗑️ 批量删除
            </button>
          </div>
        </div>
      )}

      {/* 加密相册锁屏解锁卡片 */}
      {isLockedView && activeAlbum ? (
        <div className="vault-lock-card">
          <div className="vault-lock-icon">🔒</div>
          <div>
            <h3 className="card-title" style={{ marginBottom: 6 }}>
              「{activeAlbum.name}」已加密保护
            </h3>
            <p className="card-sub">
              内含 {activeAlbum.artworkCount} 件作品{activeAlbum.hidden ? ' · 已从公开画廊隐藏' : ''}。输入密码后即可在本次会话中解锁浏览。
            </p>
          </div>
          <form
            onSubmit={handleUnlockActiveAlbum}
            style={{ display: 'flex', flexDirection: 'column', gap: 10, width: '100%' }}
          >
            <input
              type="password"
              className="input"
              placeholder="输入相册访问密码..."
              value={unlockPassword}
              onChange={(e) => {
                setUnlockPassword(e.target.value)
                setUnlockError('')
              }}
              autoFocus
            />
            {unlockError && <div style={{ fontSize: 12.5, color: '#ef4444' }}>{unlockError}</div>}
            <button type="submit" className="btn btn-primary" disabled={unlocking || !unlockPassword.trim()}>
              {unlocking ? '正在验证...' : '🔓 解锁查看相册'}
            </button>
          </form>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="card" style={{ textAlign: 'center', padding: 56 }}>
          <h3 className="card-title">
            {activeAlbum
              ? `相册「${activeAlbum.name}」还没有作品`
              : items.length === 0
                ? '作品画廊还是空的'
                : '没有匹配当前筛选的作品'}
          </h3>
          <p className="card-sub" style={{ marginTop: 8 }}>
            {activeAlbum
              ? '可以在「全部作品」里勾选任意作品，点「📁 收入相册」归类进来。'
              : items.length === 0
                ? '在「创作台」生成图片或视频后，成品会以瀑布流相册形式呈现在这里。'
                : '可以清空搜索关键词或切换到其他相册查看。'}
          </p>
        </div>
      ) : (
        /* 真正的流式瀑布流画廊（按原图宽高比自然铺满，零黑边零裁切） */
        <div className="masonry-waterfall">
          {masonryColumns.map((col, colIdx) => (
            <div key={colIdx} className="masonry-col">
              {col.map((item) => {
                const mediaUrl = `/files/outputs/${item.relativePath}`
                const thumbUrl = `/files/thumbs/${item.id}.webp`
                const isSelected = selectedIds.includes(item.id)
                const isFav = favSet.has(item.id)
                const isMenuOpen = openMenuId === item.id
                return (
                  <div
                    key={item.id}
                    className={`masonry-tile ${isSelected ? 'selected' : ''} ${isMenuOpen ? 'menu-open' : ''}`}
                  >
                    <div className="masonry-tile-media">
                      {item.mediaType === 'image' ? (
                        <img
                          src={thumbUrl}
                          loading="lazy"
                          decoding="async"
                          alt={item.id}
                          onError={(e) => {
                            const img = e.currentTarget
                            if (!img.dataset.fallback) {
                              img.dataset.fallback = '1'
                              img.src = mediaUrl
                            }
                          }}
                          onClick={() =>
                            onPreviewImage(
                              {
                                url: mediaUrl,
                                title: `${artworkLabel(item, true)} · ${item.id}`,
                                prompt: item.prompt,
                                downloadName: item.filename
                              },
                              filteredItems
                            )
                          }
                        />
                      ) : (
                        <video src={mediaUrl} controls playsInline preload="metadata" />
                      )}

                      {/* 悬停顶部快捷控制栏 */}
                      <div className="masonry-overlay-top">
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            type="button"
                            className={`tile-icon-btn ${isSelected ? 'active' : ''}`}
                            title={isSelected ? '取消勾选' : '勾选（批量归入相册 / A/B 对比 / 拼图）'}
                            onClick={(e) => {
                              e.stopPropagation()
                              toggleSelect(item.id)
                            }}
                          >
                            {isSelected ? '✓' : '+'}
                          </button>
                          <button
                            type="button"
                            className={`tile-icon-btn ${isFav ? 'active' : ''}`}
                            title={isFav ? '取消收藏' : '收藏'}
                            onClick={(e) => {
                              e.stopPropagation()
                              toggleFav(item.id)
                            }}
                          >
                            {isFav ? '★' : '☆'}
                          </button>
                        </div>

                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            type="button"
                            className="tile-icon-btn"
                            title="收入相册"
                            onClick={(e) => {
                              e.stopPropagation()
                              setAlbumPickerTargets([item.id])
                            }}
                          >
                            📁
                          </button>
                          <button
                            type="button"
                            className="tile-icon-btn"
                            title="更多操作"
                            aria-label="更多操作"
                            aria-expanded={isMenuOpen}
                            ref={isMenuOpen ? menuButton : null}
                            onClick={(e) => {
                              e.stopPropagation()
                              setOpenMenuId((cur) => (cur === item.id ? null : item.id))
                            }}
                          >
                            ⋯
                          </button>
                        </div>
                      </div>

                      {/* 悬停底部渐变画作信息 */}
                      {item.mediaType === 'image' && (
                        <div className="masonry-overlay-bottom">
                          {item.prompt && <div className="tile-caption">{item.prompt}</div>}
                          <div className="tile-meta-row">
                            <span className="tile-chip">{mediaTitle(item.mode, item.params.controlType) || item.engine.toUpperCase()}{item.params.accelerate8Gb === true && ' · 8 GB 加速'}</span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span>{(item.sizeBytes / 1024 / 1024).toFixed(1)} MB</span>
                              <button
                                type="button"
                                className="tile-quick-btn"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  onReplay(item)
                                }}
                              >
                                {item.portrait ? '查看立绘' : item.replay === 'resolved' ? '复现配方' : '仅复用配置'}
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>

                    {item.memoryDecision && <p className="card-sub">动态显存 · {item.memoryDecision.reason}</p>}
                    {item.review && <ReviewSummary review={item.review} />}
                    {/* 更多操作下拉菜单 */}
                    {isMenuOpen && createPortal(
                      <div className="tile-popover" ref={menuPanel}>
                        <button
                          type="button"
                          className="tile-popover-item"
                          onClick={() => {
                            setOpenMenuId(null)
                            onReplay(item)
                          }}
                        >
                          <span>🧪 {item.portrait ? '查看立绘' : item.replay === 'resolved' ? '复现配方' : '仅复用配置'}</span>
                        </button>
                        <button
                          type="button"
                          className="tile-popover-item"
                          onClick={() => {
                            setOpenMenuId(null)
                            setAlbumPickerTargets([item.id])
                          }}
                        >
                          <span>📁 收入相册...</span>
                        </button>
                        {activeAlbum && (
                          <>
                            {item.mediaType === 'image' && (
                              <button
                                type="button"
                                className="tile-popover-item"
                                onClick={() => {
                                  setOpenMenuId(null)
                                  void handleSetAlbumCover(activeAlbum.id, item.id)
                                }}
                              >
                                <span>🖼️ 设为相册封面</span>
                              </button>
                            )}
                            <button
                              type="button"
                              className="tile-popover-item"
                              onClick={() => {
                                setOpenMenuId(null)
                                void handleAssignToAlbum(activeAlbum.id, [item.id], 'remove')
                              }}
                            >
                              <span>↩ 移出「{activeAlbum.name}」</span>
                            </button>
                          </>
                        )}
                        <div className="tile-popover-sep" />
                        {item.mediaType === 'image' && (
                          <>
                            {!item.portrait && !protectedSet.has(item.id) && (
                              <button type="button" className="tile-popover-item" onClick={() => {
                                setOpenMenuId(null)
                                onChain({ engine: 'krea2', mode: 'krea2-cutout', filePath: item.fullPath,
                                  previewUrl: mediaUrl, sourceVersionId: item.id })
                              }}>制作透明立绘</button>
                            )}
                            <button
                              type="button"
                              className="tile-popover-item"
                              onClick={() => {
                                setOpenMenuId(null)
                                onChain({
                                  engine: 'moss',
                                  mode: 'moss-inpaint',
                                  filePath: item.fullPath,
                                  previewUrl: mediaUrl,
                                  sourceVersionId: item.id,
                                  promptHint: item.prompt
                                })
                              }}
                            >
                              <span>🎨 送入 MOSS 改图</span>
                            </button>
                            <button
                              type="button"
                              className="tile-popover-item"
                              onClick={() => {
                                setOpenMenuId(null)
                                onChain({
                                  engine: 'tela',
                                  mode: 'tela-video',
                                  filePath: item.fullPath,
                                  previewUrl: mediaUrl,
                                  sourceVersionId: item.id,
                                  promptHint: item.prompt
                                })
                              }}
                            >
                              <span>🎬 转为 H3 视频</span>
                            </button>
                            <button
                              type="button"
                              className="tile-popover-item"
                              onClick={() => {
                                setOpenMenuId(null)
                                onChain({
                                  engine: 'krea2',
                                  mode: 'krea2-upscale',
                                  filePath: item.fullPath,
                                  previewUrl: mediaUrl,
                                  sourceVersionId: item.id
                                })
                              }}
                            >
                              <span>✨ 动漫 4× 超分</span>
                            </button>
                          </>
                        )}
                        {(['krea2-control', 'tela-video-edit', 'tela-video', 'tela-dub', 'tela-interpolate', 'tela-seedvr2', 'tela-upscale'] as const)
                          .filter((mode) => mode === 'krea2-control' ? item.mediaType === 'image' :
                            mode === 'tela-upscale' || mode === 'tela-seedvr2' || item.mediaType === 'video')
                          .map((mode) => (
                            <button type="button" className="tile-popover-item" key={mode} onClick={() => {
                              setOpenMenuId(null)
                              onChain({ engine: mode === 'krea2-control' ? 'krea2' : 'tela', mode, filePath: item.fullPath,
                                previewUrl: mediaUrl, sourceVersionId: item.id, extend: mode === 'tela-video' || undefined })
                            }}>
                              <span>{mode === 'tela-video' ? '原片续写' : mediaTitle(mode)}</span>
                            </button>
                          ))}
                        <div className="tile-popover-sep" />
                        <button
                          type="button"
                          className="tile-popover-item danger"
                          onClick={() => {
                            setOpenMenuId(null)
                            void handleDeleteArtwork(item)
                          }}
                        >
                          <span>🗑️ 永久删除作品</span>
                        </button>
                      </div>,
                      document.body
                    )}
                  </div>
                )
              })}
            </div>
          ))}
        </div>
      )}

      {/* 新建 / 管理相册弹窗（支持隐藏与密码加密） */}
      {albumModalMode && (
        <div className="modal-backdrop" onClick={() => setAlbumModalMode(null)}>
          <div className="modal-card" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
            <div className="card-header" style={{ marginBottom: 12 }}>
              <div>
                <h3 className="card-title">{albumModalMode === 'create' ? '新建作品相册' : `管理相册 · ${editingAlbum?.name}`}</h3>
                <p className="card-sub">支持按题材自由归类，也可设为隐藏相册或开启独立密码加密保护。</p>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => setAlbumModalMode(null)}>
                关闭
              </button>
            </div>
            <form onSubmit={handleSubmitAlbumModal} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="field">
                <div className="field-label">相册名称</div>
                <input
                  className="input"
                  value={albName}
                  onChange={(e) => setAlbName(e.target.value)}
                  placeholder="例如：角色立绘 / 圣诞企划 / 私密收藏"
                  maxLength={48}
                  autoFocus
                />
              </div>
              <div className="field">
                <div className="field-label">相册简介（可选）</div>
                <input
                  className="input"
                  value={albDesc}
                  onChange={(e) => setAlbDesc(e.target.value)}
                  placeholder="一句话备注这个相册的内容..."
                  maxLength={160}
                />
              </div>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 10,
                  padding: '10px 12px',
                  borderRadius: 12,
                  border: '1px solid var(--border)',
                  cursor: 'pointer'
                }}
              >
                <input
                  type="checkbox"
                  checked={albHidden}
                  onChange={(e) => setAlbHidden(e.target.checked)}
                  style={{ marginTop: 3 }}
                />
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>🙈 设为隐藏相册</div>
                  <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 2 }}>
                    开启后，本相册及里面的作品都会从「全部作品」与常规相册栏隐身，仅点击「显示隐藏相册」后才出现。
                  </div>
                </div>
              </label>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 10,
                  padding: '10px 12px',
                  borderRadius: 12,
                  border: '1px solid var(--border)',
                  cursor: 'pointer'
                }}
              >
                <input
                  type="checkbox"
                  checked={albUsePassword}
                  onChange={(e) => setAlbUsePassword(e.target.checked)}
                  style={{ marginTop: 3 }}
                />
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>🔒 启用密码加密保护</div>
                  <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 2 }}>
                    使用 scrypt 不可逆加盐哈希保存，未解锁时封面与作品均隐藏；里面的作品也不会出现在「全部作品」主画廊。
                  </div>
                </div>
              </label>

              {albUsePassword && (
                <div className="field">
                  <div className="field-label">
                    {albumModalMode === 'edit' && editingAlbum?.locked ? '设置新密码（留空表示保留原密码）' : '设置访问密码'}
                  </div>
                  <input
                    type="password"
                    className="input"
                    value={albPassword}
                    onChange={(e) => setAlbPassword(e.target.value)}
                    placeholder="输入相册访问密码..."
                  />
                </div>
              )}

              {albumModalMode === 'edit' && editingAlbum?.locked && !editingAlbum.unlocked && (
                <div className="field">
                  <div className="field-label">验证当前密码</div>
                  <input
                    type="password"
                    className="input"
                    value={albCurrentPassword}
                    onChange={(e) => setAlbCurrentPassword(e.target.value)}
                    placeholder="输入当前密码以确认修改..."
                  />
                </div>
              )}

              <div className="actions-bar" style={{ justifyContent: 'space-between', marginTop: 4 }}>
                <div>
                  {albumModalMode === 'edit' && editingAlbum && (
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={() => handleDeleteAlbum(editingAlbum)}
                    >
                      删除相册
                    </button>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="btn btn-sm" onClick={() => setAlbumModalMode(null)}>
                    取消
                  </button>
                  <button type="submit" className="btn btn-sm btn-primary" disabled={albSaving}>
                    {albSaving ? '保存中...' : albumModalMode === 'create' ? '创建相册' : '保存修改'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 收入相册选择器弹窗 */}
      {albumPickerTargets && (
        <div className="modal-backdrop" onClick={() => setAlbumPickerTargets(null)}>
          <div className="modal-card" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
            <div className="card-header" style={{ marginBottom: 12 }}>
              <div>
                <h3 className="card-title">收入相册（已选 {albumPickerTargets.length} 件）</h3>
                <p className="card-sub">选择一个目标相册归类；归入隐藏或加密相册的作品会自动从公开画廊隐身。</p>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => setAlbumPickerTargets(null)}>
                关闭
              </button>
            </div>
            {albums.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '20px 10px', display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div className="card-sub">还没有创建任何相册，先新建一个吧。</div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    setAlbumPickerTargets(null)
                    openCreateAlbumModal()
                  }}
                >
                  + 立即新建相册
                </button>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 340, overflowY: 'auto' }}>
                {albums.map((alb) => (
                  <button
                    key={alb.id}
                    type="button"
                    className="btn"
                    style={{ justifyContent: 'space-between', padding: '10px 14px' }}
                    onClick={() => handleAssignToAlbum(alb.id, albumPickerTargets, 'add')}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span>{alb.locked ? '🔒' : alb.hidden ? '🙈' : '📁'}</span>
                      <strong>{alb.name}</strong>
                      {alb.hidden && <span className="badge">隐藏</span>}
                      {alb.locked && <span className="badge badge-info">加密</span>}
                    </span>
                    <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>{alb.artworkCount} 件</span>
                  </button>
                ))}
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ marginTop: 4 }}
                  onClick={() => {
                    setAlbumPickerTargets(null)
                    openCreateAlbumModal()
                  }}
                >
                  + 新建其他相册
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 输出目录设置弹窗 */}
      {dirModalOpen && (
        <div className="modal-backdrop" onClick={() => setDirModalOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="card-header" style={{ marginBottom: 12 }}>
              <div>
                <h3 className="card-title">作品输出目录设置</h3>
                <p className="card-sub">自定义生成成品的本机保存路径，切换后会自动扫描该目录已有作品。</p>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => setDirModalOpen(false)}>
                关闭
              </button>
            </div>
            <div className="field">
              <div className="field-label">输出文件夹绝对路径</div>
              <input
                className="input mono"
                value={outputDir}
                onChange={(e) => setOutputDir(e.target.value)}
                placeholder="例如 D:\ArtOutputs"
              />
            </div>
            <div className="actions-bar">
              <button type="button" className="btn btn-sm btn-primary" disabled={savingDir} onClick={() => handleSaveDir(outputDir)}>
                {savingDir ? '保存中...' : '保存目录'}
              </button>
              {defaultDir && outputDir !== defaultDir && (
                <button type="button" className="btn btn-sm" disabled={savingDir} onClick={() => handleSaveDir('')}>
                  恢复默认目录
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* A/B 对比弹窗 */}
      {comparison?.ids === selectedIds && comparison.view === activeView && pair.length === 2 && (
        <div className="modal-backdrop" onClick={() => setComparison(null)}>
          <div className="picker-modal-card" role="dialog" aria-modal="true" aria-label="A/B 对比"
            style={{ maxWidth: 960 }} onClick={(e) => e.stopPropagation()}>
            <div className="card-header" style={{ marginBottom: 12 }}>
              <div>
                <h3 className="card-title">{videoPair ? 'A / B 视频片段对比' : 'A / B 细节滑动对比'}</h3>
                <p className="card-sub">
                  A · {pair[0].engine.toUpperCase()} · {pair[0].id} ｜ B · {pair[1].engine.toUpperCase()} · {pair[1].id}
                </p>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => setComparison(null)}>
                关闭 (ESC)
              </button>
            </div>
            {videoPair ? <VideoCompare a={pair[0]} b={pair[1]} /> : <>
            <div
              style={{
                position: 'relative',
                width: '100%',
                maxHeight: '68vh',
                aspectRatio: '4 / 3',
                borderRadius: 12,
                overflow: 'hidden',
                background: '#05070d',
                border: '1px solid var(--border-strong)',
                userSelect: 'none'
              }}
            >
              <img
                src={`/files/outputs/${selectedImages[1].relativePath}`}
                alt="B"
                style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain' }}
              />
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  clipPath: `inset(0 ${100 - splitPos}% 0 0)`
                }}
              >
                <img
                  src={`/files/outputs/${selectedImages[0].relativePath}`}
                  alt="A"
                  style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                />
              </div>
              <div
                style={{
                  position: 'absolute',
                  top: 0,
                  bottom: 0,
                  left: `${splitPos}%`,
                  width: 2,
                  background: '#38bdf8',
                  boxShadow: '0 0 10px rgba(56,189,248,0.8)',
                  pointerEvents: 'none'
                }}
              />
              <span className="poster-chip" style={{ position: 'absolute', top: 10, left: 10 }}>
                A · {artworkLabel(selectedImages[0])}
              </span>
              <span className="poster-chip" style={{ position: 'absolute', top: 10, right: 10 }}>
                B · {artworkLabel(selectedImages[1])}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 12 }}>
              <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>拖动滑块对比细节</span>
              <input
                type="range"
                min={0}
                max={100}
                value={splitPos}
                onChange={(e) => setSplitPos(Number(e.target.value))}
                style={{ flex: 1 }}
              />
              <span className="mono" style={{ fontSize: 12, minWidth: 38 }}>
                {splitPos}%
              </span>
            </div>
            </>}
          </div>
        </div>
      )}
    </div>
  )
}
