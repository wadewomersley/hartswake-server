import type { FastifyInstance } from 'fastify'
import type { WebSocket } from 'ws'
import { z } from 'zod'
import { join } from '../game/table.ts'
import { t } from '../i18n.ts'
import { closeCode } from '../shared/protocol.ts'
import type { AccountStore } from '../storage/accounts.ts'
import { sessionHash } from './accounts.ts'
import { send, type openTables, type Peer, type Table } from './tables.ts'
import { prepareChange, type TableCommand } from './commands.ts'

const pingIntervalMs = 25_000
const pongTimeoutMs = 65_000
const maxCommandErrorLength = 200
const mediaPerMinute = 1200
const commandsPerMinute = 240

type Tables = ReturnType<typeof openTables>
type RateLimit = (key: string, limit: number) => void
type SocketMessage = TableCommand | { kind: 'media'; command: unknown }

function broadcastMedia(table: Table) {
  for (const [id, peer] of table.peers) {
    const media = table.media.view(id)
    const snapshot = JSON.stringify(media)
    if (peer.media !== snapshot) {
      send(peer.socket, { kind: 'media', media })
      peer.media = snapshot
    }
  }
}

function commandError(socket: WebSocket, error: unknown) {
  const safe = error instanceof Error && 'safe' in error && error.safe
  send(socket, {
    kind: 'error',
    error: safe ? error.message.slice(0, maxCommandErrorLength) : t('server.request.unableToChange'),
  })
}

export function connections(
  app: FastifyInstance,
  tables: Tables,
  accounts: Pick<AccountStore, 'session'>,
  rate: RateLimit,
) {
  async function currentUser(socket: WebSocket, hash: string) {
    const account = await accounts.session(hash)
    if (!account) {
      socket.close(closeCode.sessionExpired, t('server.connection.expired'))
    }
    return socket.readyState === socket.OPEN ? account : undefined
  }

  async function handle(table: Table, id: string, peer: Peer, message: SocketMessage) {
    if (tables.active.get(table.id) !== table || table.peers.get(id) !== peer) {
      return
    }
    if (!(await currentUser(peer.socket, peer.hash))) {
      return
    }

    if (message.kind === 'media') {
      const changed = await table.media.handle(id, message.command, (to, event) =>
        send(table.peers.get(to)?.socket, { kind: 'event', event }),
      )
      if (changed) {
        broadcastMedia(table)
      }
      return
    }

    const change = prepareChange(table, peer, id, message)
    await tables.persist(table, change.game)
    if (change.firstNewCard !== undefined) {
      table.media.watch.observe(change.firstNewCard)
    }
    tables.broadcast(table, change.handAction)

    if (change.announcement) {
      for (const [recipient, other] of table.peers) {
        if (!table.game.keepers.includes(recipient)) {
          send(other.socket, { kind: 'announcement', text: change.announcement })
        }
      }
    }
  }

  function listen(table: Table, id: string, peer: Peer) {
    const { socket } = peer
    const previous = table.peers.get(id)
    if (previous) {
      table.media.remove(id)
      previous.socket.close(closeCode.openedElsewhere, t('server.connection.elsewhere'))
    }

    tables.active.set(table.id, table)
    table.peers.set(id, peer)
    table.media.sync(table.game)

    socket.on('pong', () => (peer.seen = Date.now()))
    socket.on('close', () => {
      if (table.peers.get(id) !== peer || tables.active.get(table.id) !== table) {
        return
      }
      table.peers.delete(id)
      table.media.remove(id)
      if (table.peers.size) {
        tables.broadcast(table)
      } else {
        tables.active.delete(table.id)
      }
    })

    socket.on('message', async (raw) => {
      try {
        const message: SocketMessage = JSON.parse(raw.toString())
        if (message.kind === 'media') {
          rate('media:' + id, mediaPerMinute)
        } else {
          rate('commands:' + id, commandsPerMinute)
        }

        await tables.run(table.id, () => handle(table, id, peer, message))
      } catch (error) {
        commandError(socket, error)
      }
    })
    tables.broadcast(table)
  }

  app.get('/api/table/:id', { websocket: true }, async (socket, req) => {
    const hash = sessionHash(req)
    socket.pause()
    try {
      const { id } = z.object({ id: z.string().uuid() }).parse(req.params)
      await tables.run(id, async () => {
        if (!(await accounts.session(hash))) {
          socket.close(closeCode.sessionExpired, t('server.connection.signInAgain'))
          return
        }

        const table = await tables.readTable(id)
        // A ban or password reset can land while the room loads.
        const me = await currentUser(socket, hash)
        if (!me) {
          return
        }

        const game = structuredClone(table.game)
        const person = { id: me.id, name: me.name, avatar: me.avatar, pronouns: me.pronouns }
        join(game, person)
        if (JSON.stringify(person) !== JSON.stringify(table.game.members[me.id])) {
          await tables.persist(table, game)
          if (!(await currentUser(socket, hash))) {
            return
          }
        }

        listen(table, me.id, { socket, hash, seen: Date.now() })
      })
    } catch {
      socket.close(closeCode.unavailable, t('server.connection.cannotJoin'))
    } finally {
      socket.resume()
    }
  })

  async function ping({ socket, hash, seen }: Peer) {
    try {
      if (Date.now() - seen > pongTimeoutMs) {
        socket.terminate()
      } else if (await accounts.session(hash)) {
        socket.ping()
      } else {
        socket.close(closeCode.sessionExpired, t('server.connection.expired'))
      }
    } catch {
      socket.terminate()
    }
  }

  let checking: Promise<void[]> | undefined
  const timer = setInterval(async () => {
    if (checking) {
      return
    }
    const peers = Array.from(tables.active.values()).flatMap((table) => [...table.peers.values()])
    checking = Promise.all(peers.map(ping))
    await checking
    checking = undefined
  }, pingIntervalMs)

  app.addHook('preClose', async () => {
    clearInterval(timer)
    await checking
  })
}
