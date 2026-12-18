import { constants as http } from 'node:http2'
import { randomUUID } from 'node:crypto'
import type { WebSocket } from 'ws'
import { t } from '../i18n.ts'
import { check } from './check.ts'
import { loadStoredScript, view, type Game } from '../game/index.ts'
import { Media, type VoiceConfig } from './media.ts'
import type { SavedTable, TableStore, FinishedMatch } from '../storage/store.ts'
import { closeCode, protocolVersion } from '../shared/protocol.ts'
import { bytesPerMiB } from '../shared/units.ts'

const maxBufferedMiB = 4
const maxBufferedBytes = maxBufferedMiB * bytesPerMiB
const tryAgainLater = 1013

export interface Peer {
  socket: WebSocket
  hash: string
  seen: number
  revision?: number
  handRevision?: number
  state?: string
  media?: string
}

export interface Table extends SavedTable {
  peers: Map<string, Peer>
  media: Media
}

export function send(socket: WebSocket | undefined, message: unknown) {
  if (socket?.readyState !== 1) {
    return
  }
  if (socket.bufferedAmount > maxBufferedBytes) {
    return socket.close(tryAgainLater, t('server.connection.tooSlow'))
  }
  socket.send(JSON.stringify(message))
}

function matchResult(game: Game, started: number | null): FinishedMatch | undefined {
  if (!game.winner) {
    return
  }

  const players: FinishedMatch['players'] = []
  for (const { id, status } of game.seats) {
    if (game.kicked.includes(id)) {
      continue
    }
    const { role, team } = game.assignments[id]
    const name = game.script.characters.find((character) => character.id === role)?.name ?? role
    players.push({ id, role: name, team, status })
  }
  for (const id of game.keepers) {
    players.push({ id, role: t('common.keeper'), team: '', status: 'keeper' })
  }
  return { script: game.script.name, winner: game.winner, started: started ?? Date.now(), players }
}

export function openTables(store: TableStore, voice?: VoiceConfig) {
  const active = new Map<string, Table>()
  const pending = new Map<string, Promise<void>>()

  // Each room waits for its own writes.
  async function run(id: string, action: () => Promise<void>) {
    const previous = pending.get(id) ?? Promise.resolve()
    const work = previous.then(action)
    const tail = work.catch(() => {})
    pending.set(id, tail)
    try {
      await work
    } finally {
      if (pending.get(id) === tail) {
        pending.delete(id)
      }
    }
  }

  async function readTable(id: string): Promise<Table> {
    const table = active.get(id)
    if (table) {
      return table
    }

    const saved = await store.read(id)
    check(saved, t('server.room.unavailable'), http.HTTP_STATUS_NOT_FOUND)
    const { game } = saved
    game.script = loadStoredScript(game.script)
    for (const card of game.cards) {
      card.id ??= randomUUID()
    }
    return { ...saved, peers: new Map(), media: new Media(voice) }
  }

  async function close(id: string, user: string) {
    await run(id, async () => {
      const table = await readTable(id)
      check(table.game.keepers.includes(user), t('server.room.keeperOnly'), http.HTTP_STATUS_FORBIDDEN)
      check(await store.remove(id, table.revision), t('server.request.stale'))
      active.delete(id)
      for (const peer of table.peers.values()) {
        peer.socket.close(closeCode.unavailable, t('server.connection.closed'))
      }
    })
  }

  async function persist(table: Table, game: Game) {
    const previousPhase = table.game.phase
    const rematch = game.phase === 'lobby' && previousPhase !== 'lobby'
    const match = rematch ? randomUUID() : table.match

    let started = table.started
    if (rematch) {
      started = null
    } else if (previousPhase === 'lobby' && game.phase !== 'lobby') {
      started = Date.now()
    }

    const revision = table.revision + 1
    const justFinished = game.phase === 'finished' && previousPhase !== 'finished'
    const result = justFinished ? matchResult(game, started) : undefined
    const saved = await store.save({ id: table.id, title: table.title, game, match, started, revision }, result)
    check(saved, t('server.request.stale'))

    Object.assign(table, { game, match, started, revision })

    for (const id of game.kicked) {
      const peer = table.peers.get(id)
      if (peer) {
        table.peers.delete(id)
        table.media.remove(id)
        peer.socket.close(closeCode.unavailable, t('server.connection.removed'))
      }
    }
    table.media.sync(game)
  }

  function broadcast(table: Table, handAction = false) {
    const online = [...table.peers.keys()]

    for (const [id, peer] of table.peers) {
      const { title, revision, game, match } = table
      const current = { title, match, online, game: view(game, id) }
      const state = JSON.stringify(current)
      const media = table.media.view(id)
      const snapshot = JSON.stringify(media)

      if (peer.state === state && peer.media === snapshot) {
        continue
      }

      if (!handAction || peer.handRevision === undefined) {
        peer.handRevision = revision
      }
      peer.revision = revision
      peer.state = state
      peer.media = snapshot

      send(peer.socket, { kind: 'state', version: protocolVersion, revision, now: Date.now(), ...current, media })
    }
  }

  async function drain() {
    await Promise.all(pending.values())
  }

  return { active, run, readTable, persist, broadcast, close, drain }
}
