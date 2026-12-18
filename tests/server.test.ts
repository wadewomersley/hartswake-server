import { randomUUID } from 'node:crypto'
import { on, once } from 'node:events'
import { expect, it, onTestFinished, vi } from 'vitest'
import { WebSocket } from 'ws'
import { closeCode, type GameCommand, type GameView } from '../src/shared/protocol.ts'
import { t } from '../src/i18n.ts'
import * as scripts from '../src/server/fetchScript.ts'
import { setupCode } from '../src/server/codes.mjs'
import { builtin } from '../src/game/scripts.ts'
import { createServer } from '../src/server/routes.ts'
import type { SavedTable } from '../src/storage/store.ts'
import { openSqlite } from '../src/storage/sqlite/index.ts'

async function setupServer(store = openSqlite(':memory:')) {
  const origin = 'https://game.example.com'
  const setup = setupCode()
  const app = await createServer({ origin, setup, store })
  onTestFinished(() => app.close())
  const post = (url: string, payload: object, cookie = '') =>
    app.inject({ method: 'POST', url, headers: { origin, cookie }, payload })
  const password = randomUUID()
  const register = (username: string, invite: string) =>
    post('/api/register', { username, name: username, password, invite })

  const owner = await register('keeper', setup)
  const keeper = 'hw_session=' + owner.cookies[0].value
  return { app, origin, setup, post, password, register, keeper, recovery: owner.json().recovery }
}

it('issues short codes and replaces the recovery code after each password reset or change', async () => {
  const { setup, post, recovery } = await setupServer()
  expect(setup).toMatch(/^[a-z0-9]{12}$/)
  expect(recovery).toMatch(/^[a-z0-9]{16}$/)

  const current = randomUUID()
  const reset = () => post('/api/recover', { username: 'keeper', password: current, recovery })
  const result = await reset()
  expect(result.statusCode).toBe(200)
  const replacement = result.json().recovery
  expect(replacement).toMatch(/^[a-z0-9]{16}$/)
  expect((await reset()).statusCode).toBe(400)

  const session = 'hw_session=' + result.cookies[0].value
  const changed = await post('/api/security', { action: 'password', current, password: randomUUID() }, session)
  expect(changed.json().recovery).toMatch(/^[a-z0-9]{16}$/)
  expect(changed.json().recovery).not.toBe(replacement)
})

it('restricts invites and Keeper actions, restores a private deal and records one result', async () => {
  const { app, origin, setup, post, password, register, keeper } = await setupServer()
  const address = await app.listen({ host: '127.0.0.1', port: 0 })
  const history = async (cookie: string) => (await app.inject({ url: '/api/history', headers: { cookie } })).json()
  const table = await post('/api/tables', { title: 'Test' }, keeper)
  const { id } = table.json()
  expect((await register('uninvited', setup)).statusCode).toBe(400)

  async function visit(cookie: string, ...commands: GameCommand[]) {
    const socket = new WebSocket(address + '/api/table/' + id, { origin, headers: { cookie } })
    async function readMessage() {
      const [message] = await once(socket, 'message')
      return JSON.parse(message.toString())
    }
    try {
      let state = await readMessage()
      for (const command of commands) {
        const { match, revision } = state
        socket.send(JSON.stringify({ kind: 'game', match, revision, command }))
        const response = await readMessage()
        if (response.kind === 'error') {
          throw new Error(response.error)
        }
        state = response
      }
      return state.game as GameView
    } finally {
      socket.close()
      await once(socket, 'close')
    }
  }

  const players: string[] = []
  for (let i = 0; i < 5; i++) {
    const invitation = await post('/api/invite', { table: id }, keeper)
    const { invite } = invitation.json()
    const member = await register('player' + i, invite)
    expect(member.json().table).toBe(id)
    if (i === 0) {
      expect((await register('replay', invite)).statusCode).toBe(400)
    }
    const cookie = 'hw_session=' + member.cookies[0].value
    players.push(cookie)
    await visit(cookie, { type: 'sit' })
  }

  const [player] = players
  expect((await post('/api/close', { id }, player)).statusCode).toBe(403)
  await expect(visit(player, { type: 'deal', random: false })).rejects.toThrow(/Keeper/)
  const preview = await visit(keeper, { type: 'suggest' })
  const roles = preview.keeper!.suggestion!
  expect(roles.map((id) => preview.script.characters.find((role) => role.id === id)!.category).sort()).toEqual([
    'Archfiend',
    'Hellspawn',
    'Town',
    'Town',
    'Town',
  ])
  expect((await visit(player)).keeper).toBeUndefined()
  const dealt = await visit(keeper, { type: 'deal', roles, random: false })
  expect(dealt.keeper?.suggestion).toBeUndefined()
  const restored = await visit(player)
  const firstSeat = dealt.seats[0]
  expect(restored.own).toEqual(dealt.keeper!.assignments[firstSeat.id])
  expect(restored.keeper).toBeUndefined()
  expect(restored.spoilers).toBeUndefined()

  const socket = new WebSocket(address + '/api/table/' + id, { origin, headers: { cookie: player } })
  try {
    const [initial] = await once(socket, 'message')
    const { match, revision } = JSON.parse(initial.toString())
    async function sendAtInitialRevision(command: GameCommand) {
      socket.send(JSON.stringify({ kind: 'game', match, revision, command }))
      const [reply] = await once(socket, 'message')
      return JSON.parse(reply.toString())
    }
    expect((await sendAtInitialRevision({ type: 'toggleHand' })).game.seats[0].hand).toBe(true)
    expect((await sendAtInitialRevision({ type: 'toggleHand' })).game.seats[0].hand).toBe(false)
    expect((await sendAtInitialRevision({ type: 'nominate', id: firstSeat.id })).error).toMatch(/changed/)
  } finally {
    socket.close()
    await once(socket, 'close')
  }

  await visit(keeper, { type: 'end' })
  expect((await history(player)).matches).toHaveLength(0)
  const finish = { type: 'finish', winner: 'Town' } as const
  await visit(keeper, finish)
  await expect(visit(keeper, finish)).rejects.toThrow(/reveal/)
  expect((await history(player)).matches).toMatchObject([{ winner: 'Town', players: 5, status: 'active' }])
  expect((await history(keeper)).matches).toMatchObject([{ status: 'keeper' }])

  const deleteAccount = () => post('/api/security', { action: 'delete', current: password }, player)
  expect((await deleteAccount()).statusCode).toBe(400)
  await visit(keeper, { type: 'rematch' }, { type: 'deal', random: true }, { type: 'end' }, finish)
  expect((await history(player)).matches).toHaveLength(2)
  expect((await post('/api/close', { id }, keeper)).statusCode).toBe(200)
  expect((await deleteAccount()).statusCode).toBe(200)
})

it('shows script link validation errors but hides unexpected failures', async () => {
  const { post, keeper } = await setupServer()
  const preview = (url: string) => post('/api/preview', { url }, keeper)

  const invalid = await preview('http://example.org/script.json')
  expect(invalid.statusCode).toBe(400)
  expect(invalid.json().error).toBe(t('server.scripts.publicLink'))

  using fetch = vi.spyOn(scripts, 'fetchScript').mockRejectedValueOnce(new Error('Internal network detail'))
  const failure = await preview('https://example.org/script.json')
  expect(fetch).toHaveBeenCalledOnce()
  expect(failure.statusCode).toBe(400)
  expect(failure.json().error).toBe(t('server.scripts.previewLink'))

  fetch.mockResolvedValueOnce([]).mockResolvedValueOnce(builtin)
  expect((await preview('https://example.org/list.json')).statusCode).toBe(400)
  expect((await preview('https://example.org/script.json')).json().input).toEqual(builtin)
})

it('keeps a player out if their session expires while the room loads', async () => {
  const store = openSqlite(':memory:')
  const { app, origin, keeper, post, register } = await setupServer(store)
  const address = await app.listen({ host: '127.0.0.1', port: 0 })
  const { id } = (await post('/api/tables', { title: 'Test' }, keeper)).json()
  const { invite } = (await post('/api/invite', { table: id }, keeper)).json()
  const player = await register('finn', invite)
  const cookie = 'hw_session=' + player.cookies[0].value
  const read = store.tables.read
  store.tables.read = async (roomId) => {
    const room = await read(roomId)
    await post('/api/logout', {}, cookie)
    return room
  }

  const ws = new WebSocket(address + '/api/table/' + id, { origin, headers: { cookie } })
  const received = vi.fn(() => ws.close())
  ws.on('message', received)
  const [code] = await once(ws, 'close')
  expect(code).toBe(closeCode.sessionExpired)
  expect(received).not.toHaveBeenCalled()
  expect((await read(id))?.revision).toBe(0)
})

it('waits for a room save before applying the next command and hides storage errors', async () => {
  const store = openSqlite(':memory:')
  let room: SavedTable
  let fail = true
  store.tables = {
    async create(table) {
      room = structuredClone(table)
    },
    async read() {
      return structuredClone(room)
    },
    async save(table) {
      await new Promise((resolve) => setImmediate(resolve))
      if (fail) {
        fail = false
        throw Error('Private database detail')
      }
      room = structuredClone(table)
      return true
    },
    list: vi.fn(),
    remove: vi.fn(),
  }

  const { app, origin, keeper, post } = await setupServer(store)
  const address = await app.listen({ host: '127.0.0.1', port: 0 })
  const { id } = (await post('/api/tables', { title: 'Delayed save' }, keeper)).json()
  const ws = new WebSocket(address + '/api/table/' + id, { origin, headers: { cookie: keeper } })
  const messages = on(ws, 'message')
  async function read() {
    const message = await messages.next()
    if (message.done) {
      throw Error('Connection closed')
    }
    return JSON.parse(message.value[0].toString())
  }
  try {
    const { match, revision } = await read()
    function lock(value: boolean) {
      ws.send(JSON.stringify({ kind: 'game', match, revision, command: { type: 'lock', value } }))
    }
    lock(true)
    expect(await read()).toEqual({ kind: 'error', error: t('server.request.unableToChange') })
    lock(true)
    lock(false)
    expect(await read()).toMatchObject({ kind: 'state', revision: revision + 1, game: { locked: true } })
    expect(await read()).toEqual({ kind: 'error', error: t('server.request.stale') })
    expect((await store.tables.read(id))?.game.locked).toBe(true)
  } finally {
    ws.close()
    await once(ws, 'close')
  }
})
