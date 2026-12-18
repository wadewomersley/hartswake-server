import type { Game } from '../game/table.ts'
import type { RoomSummary } from '../shared/api.ts'
import type { Script, Status, Team } from '../shared/protocol.ts'
import type { AccountStore } from './accounts.ts'

export interface SavedTable {
  id: string
  title: string
  game: Game
  revision: number
  match: string
  started: number | null
}

export interface FinishedMatch {
  script: string
  winner: Team
  started: number
  players: { id: string; role: string; team: Team | ''; status: Status | 'keeper' }[]
}

export interface TableStore {
  list(user: string): Promise<RoomSummary[]>
  create(table: SavedTable): Promise<void>
  read(id: string): Promise<SavedTable | undefined>
  // Save the result and table together. A stale revision must leave both untouched.
  save(table: SavedTable, result?: FinishedMatch): Promise<boolean>
  remove(id: string, revision: number): Promise<boolean>
}

export interface ScriptStore {
  list(): Promise<Script[]>
  save(script: Script): Promise<void>
  remove(id: string): Promise<void>
}

export interface Store {
  accounts: AccountStore
  tables: TableStore
  scripts: ScriptStore
  close(): Promise<void>
}
