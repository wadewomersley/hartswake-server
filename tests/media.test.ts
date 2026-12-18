import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { Media } from '../src/server/media.ts'
import { builtin, initialGame } from '../src/game/index.ts'
import type { MediaCmd } from '../src/shared/media.ts'
import type { Phase, Seat } from '../src/shared/protocol.ts'

const keeper = randomUUID()
const spectator = randomUUID()
const alice = randomUUID()
const ben = randomUUID()
const ids = [keeper, spectator, alice, ben]
const keys = { type: 'keys', box: 'A'.repeat(1624), signing: 'A'.repeat(88) } as const

async function table() {
  const media = new Media({ url: 'wss://example.test', key: 'test', secret: randomUUID() })
  const members = Object.fromEntries(ids.map((id) => [id, { id, name: id, avatar: 'owl', pronouns: '' }]))
  const seats: Seat[] = [alice, ben].map((id) => ({ id, status: 'active', finalVote: false, hand: false }))
  const game = initialGame(members[keeper], builtin)
  const sync = (phase: Phase) => media.sync({ ...game, phase, members, seats })
  const send = vi.fn()
  const run = (id: string, command: MediaCmd) => media.handle(id, command, send)
  sync('day')
  for (const id of ids) {
    await run(id, keys)
  }
  return { media, sync, seats, send, run }
}

it('relays spectator text only between unseated members, including Keepers, throughout play', async () => {
  const { media, sync, seats, send, run } = await table()
  const room = media.view(keeper).spectators!.id
  const message = { type: 'spectator', room, to: keeper, data: 'ciphertext' } as const
  seats[0].status = 'dead'
  seats[1].status = 'executed'
  sync('night')
  expect(media.view(spectator).spectators).toEqual({ id: room, members: [keeper, spectator] })
  for (const player of [alice, ben]) {
    expect(media.view(player).spectators).toBeUndefined()
    await expect(run(player, message)).rejects.toThrow()
    await expect(run(keeper, { ...message, to: player })).rejects.toThrow()
  }
  await expect(run(keeper, { type: 'voice', room })).rejects.toThrow()
  await expect(run(spectator, { type: 'sealed', to: keeper, data: 'ciphertext' })).rejects.toThrow()
  expect(send).not.toHaveBeenCalled()
  await run(spectator, message)
  expect(send).toHaveBeenCalledWith(keeper, { type: 'spectator', room, from: spectator, data: 'ciphertext' })
  await run(keeper, { ...message, to: spectator })
  expect(send).toHaveBeenCalledWith(spectator, { type: 'spectator', room, from: keeper, data: 'ciphertext' })
})

it('rotates spectator keys on seating and reconnection even when lobby speaking permissions stay the same', async () => {
  const { media, sync, seats, run } = await table()
  sync('lobby')
  const room = media.view(keeper).spectators!.id
  media.remove(alice)
  await run(alice, keys)
  expect(media.view(keeper).spectators!.id).toBe(room)
  seats.push({ id: spectator, status: 'active', finalVote: false, hand: false })
  sync('lobby')
  expect(media.view(spectator).spectators).toBeUndefined()
  expect(media.view(keeper).spectators!.members).toEqual([keeper])
  seats.pop()
  sync('lobby')
  const next = media.view(spectator).spectators!.id
  expect(next).not.toBe(room)
  await expect(run(spectator, { type: 'spectator', room, to: keeper, data: 'stale' })).rejects.toThrow()
  media.remove(spectator)
  expect(media.view(spectator).spectators).toBeUndefined()
  await run(spectator, keys)
  expect(media.view(spectator).spectators!.id).not.toBe(next)
})

it('keeps open rooms named and rotates access when invitees join, switch or leave', async () => {
  const { media, run, send } = await table()
  const pub = { type: 'joinRoom', name: 'Pub' } as const
  await expect(run(spectator, pub)).rejects.toThrow()
  await expect(media.handle(alice, { type: 'joinRoom', name: 'Other' }, send)).rejects.toThrow()
  await run(alice, pub)
  const original = media.view(alice).group!
  expect(media.view(keeper).rooms[0]).toEqual({ name: 'Pub', members: [alice] })
  expect(media.view(keeper).group).toBeUndefined()
  await run(alice, { type: 'voice', room: original.id })
  expect(send).toHaveBeenCalledWith(alice, expect.objectContaining({ type: 'voice', room: original.id }))
  await expect(run(keeper, { type: 'voice', room: original.id })).rejects.toThrow()
  await run(alice, { type: 'invite', to: ben })
  await run(ben, { type: 'accept', to: alice })
  const shared = media.view(ben).group!
  expect(shared.openRoom).toBe('Pub')
  expect(shared.id).not.toBe(original.id)
  await run(alice, { type: 'joinRoom', name: 'Mill' })
  expect(media.view(ben).group).toMatchObject({ openRoom: 'Pub', members: [ben] })
  await expect(run(alice, { type: 'voice', room: shared.id })).rejects.toThrow()
  await run(alice, pub)
  expect(media.view(ben).group).toEqual(media.view(alice).group)
  await run(ben, { type: 'depart' })
  expect(media.view(alice).group).toMatchObject({ openRoom: 'Pub', members: [alice] })
  await run(keeper, { type: 'recall' })
  expect(media.view(alice).rooms.every((room) => !room.members.length)).toBe(true)
})

it('closes open rooms at night while preserving private Keeper invitations', async () => {
  const { media, sync, run } = await table()
  const orchard = { type: 'joinRoom', name: 'Orchard' } as const
  await run(alice, orchard)
  sync('night')
  expect(media.view(alice).group).toBeUndefined()
  expect(media.view(keeper).rooms).toEqual([])
  await expect(run(keeper, orchard)).rejects.toThrow()
  await run(keeper, { type: 'invite', to: alice })
  await run(alice, { type: 'accept', to: keeper })
  expect(media.view(alice).group?.members).toEqual([keeper, alice])
  expect(media.view(ben).groups).toEqual([])
  expect(media.view(ben).group).toBeUndefined()
})
