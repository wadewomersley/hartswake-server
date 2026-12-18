import type { openRooms } from './commands.ts'
import type { Card } from './protocol.ts'

export type { MediaCmd } from './commands.ts'

export const maxChatMessageLength = 800

type OpenRoom = (typeof openRooms)[number]

export interface Channel {
  id: string
  members: string[]
  openRoom?: OpenRoom
}

export interface MediaState {
  eyes?: {
    mode: 'closed' | 'peek' | 'open'
    signals: { to: string; content?: Pick<Card, 'text' | 'choices' | 'codex'> }[]
  }
  spotted?: string[]
  nightContacts?: string[]
  keys: Record<string, { box: string; signing: string }>
  public: Channel
  spectators?: Channel
  rooms: { name: OpenRoom; members: string[] }[]
  group?: Channel
  groups: string[][]
  invitations: string[]
  knocks: string[]
  voice: boolean
}

export type MediaEvent =
  | { type: 'sealed' | 'direct'; from: string; data: string }
  | { type: 'spectator'; room: string; from: string; data: string }
  | { type: 'voice'; room: string; token: string; url: string }
