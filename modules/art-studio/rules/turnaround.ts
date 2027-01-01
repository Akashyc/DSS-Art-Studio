import type { CutoutMethod } from './media-modes.js'

export const TURN_VIEWS = ['front', 'side', 'back'] as const
export type TurnView = typeof TURN_VIEWS[number]
export const TURN_LABELS = { front: '正面', side: '侧面', back: '背面' } as const

export interface TurnaroundTag {
  id: string
  view: TurnView | 'sheet'
  updatedAt: string
  inputs?: string[]
}

export interface TurnaroundSet<T> {
  id: string
  characterId: string
  characterName: string
  updatedAt: string
  views: Partial<Record<TurnView, T>>
  sheet?: T
}

export type TurnaroundRequest =
  | { action: 'start'; characterId: string; updatedAt: string; method: CutoutMethod }
  | { action: 'redo'; characterId: string; groupId: string; view: TurnView; taskId: string }
  | { action: 'confirm'; characterId: string; groupId: string; versionIds: string[] }
