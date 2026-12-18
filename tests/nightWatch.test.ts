import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { apply, builtin, initialGame, join } from '../src/game/index.ts'
import { codexAcknowledgement } from '../src/shared/protocol.ts'
import { Media } from '../src/server/media.ts'
import type { MediaCmd } from '../src/shared/media.ts'

vi.mock('node:crypto', async (original) => ({
  ...(await original<typeof import('node:crypto')>()),
  randomInt: () => 0,
}))

async function setup() {
  const person = (id: string) => ({ id, name: id, avatar: 'tree', pronouns: '' })
  const keeper = randomUUID()
  const script = structuredClone(builtin)
  const roles = script.characters.slice(0, 5)
  roles[0].special = [{ type: 'player', name: 'open-eyes', time: 'firstNight' }]
  const game = initialGame(person(keeper), script)
  const players = roles.map(() => randomUUID())
  for (const id of players) {
    join(game, person(id))
    apply(game, id, { type: 'sit' })
  }
  apply(game, keeper, { type: 'deal', random: false, roles: roles.map((role) => role.id) })
  const media = new Media()
  media.sync(game)
  const send = vi.fn()
  const run = (id: string, cmd: MediaCmd) => media.handle(id, cmd, send)
  for (const id of [keeper, ...players]) {
    await run(id, { type: 'keys', box: 'A'.repeat(1624), signing: 'A'.repeat(88) })
  }
  function card(text: string) {
    const index = game.cards.length
    apply(game, keeper, { type: 'card', recipients: [players[2]], text, choices: ['Yes', 'No'] })
    media.sync(game)
    media.watch.observe(index)
  }
  return { media, run, send, keeper, players, game, card }
}

it('reveals only new night signals, never replies, and checks role, mode and phase', async () => {
  const {
    media,
    run,
    players: [observer, other, target],
    game,
    card,
    keeper,
  } = await setup()
  card('Earlier')
  await expect(run(other, { type: 'eyes', mode: 'open' })).rejects.toThrow()
  await run(observer, { type: 'eyes', mode: 'peek' })
  card('Private')
  expect(media.view(target).spotted).toBeUndefined()
  await run(observer, { type: 'eyes', mode: 'open' })
  card('Visible')
  apply(game, target, { type: 'answer', cardId: game.cards.at(-1)!.id, text: 'Yes' })
  media.sync(game)
  expect(media.view(observer).eyes?.signals).toEqual([
    { to: target },
    { to: target, content: { text: 'Visible', choices: ['Yes', 'No'] } },
  ])
  expect(media.view(target).spotted).toEqual([observer])
  expect(media.view(other).eyes).toBeUndefined()
  expect(media.view(other).spotted).toBeUndefined()
  await run(observer, { type: 'eyes', mode: 'closed' })
  card('Later')
  expect(media.view(observer).eyes?.signals).toEqual([])
  for (let i = 0; i < 3; i++) {
    apply(game, keeper, { type: 'advance' })
    media.sync(game)
    expect(media.view(observer).eyes).toBeUndefined()
    expect(media.view(target).spotted).toBeUndefined()
    await expect(run(observer, { type: 'eyes', mode: 'peek' })).rejects.toThrow()
  }
})

it('shows only the edited Codex while the recipient has it open', async () => {
  const { media, run, players, game, keeper } = await setup()
  const [observer, other, target] = players
  await run(observer, { type: 'eyes', mode: 'open' })
  const preview = players.map((id) => ({ id, ...game.assignments[other], reminders: ['Edited'] }))
  apply(game, keeper, {
    type: 'card',
    kind: 'codex',
    recipients: [target],
    text: 'Copy',
    choices: [],
    preview,
  })
  media.sync(game)
  media.watch.observe(0)
  const copy = () => media.view(observer).eyes?.signals[0].content?.codex
  expect(copy()?.assignments[target]).toEqual(game.assignments[other])
  expect(copy()?.reminders[target]).toEqual(['Edited'])
  apply(game, target, { type: 'answer', cardId: game.cards[0].id, text: codexAcknowledgement })
  media.sync(game)
  expect(copy()).toBeUndefined()
})

it('allows replies only after contact and excludes both neighbours, including wraparound', async () => {
  const {
    media,
    run,
    send,
    players: [observer, left, target, other, right],
    game,
  } = await setup()
  const direct = (from: string, to: string) => run(from, { type: 'direct', to, data: 'encrypted' })
  await run(observer, { type: 'eyes', mode: 'peek' })
  expect(media.view(observer).nightContacts).toEqual([target, other])
  expect(media.view(target).nightContacts).toBeUndefined()
  for (const id of [left, right]) {
    await expect(direct(observer, id)).rejects.toThrow()
  }
  await expect(direct(target, observer)).rejects.toThrow()
  expect(send).not.toHaveBeenCalled()
  await direct(observer, target)
  expect(send).toHaveBeenCalledWith(target, { type: 'direct', from: observer, data: 'encrypted' })
  expect(media.view(target).nightContacts).toEqual([observer])
  await direct(target, observer)
  await run(observer, { type: 'eyes', mode: 'closed' })
  await expect(direct(target, observer)).rejects.toThrow()
  await run(observer, { type: 'eyes', mode: 'open' })
  await direct(observer, target)
  game.assignments[observer] = game.assignments[other]
  media.sync(game)
  await expect(direct(observer, target)).rejects.toThrow()
  await expect(direct(target, observer)).rejects.toThrow()
})
