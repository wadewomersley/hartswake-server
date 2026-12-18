import type { Person, Phase, Status, Team } from './protocol.ts'

export interface Account extends Person {
  username: string
  admin: number
  banned: number
}

export type MemberSummary = Pick<Account, 'id' | 'username' | 'name' | 'admin' | 'banned'>

export interface Session {
  account: Account | null
  setup: boolean
}

export interface RoomSummary {
  id: string
  title: string
  updated: number
  phase: Phase
  script: string
  keeper: number
}

export interface MatchResult {
  script: string
  role: string
  team: Team | ''
  winner: Team
  ended: number
  players: number
  duration: number
  status: Status | 'keeper'
}

export interface PlayerHistory {
  matches: MatchResult[]
  totals: { script: string; played: number; town: number }[]
}
