import { expect, it } from 'vitest'
import { apply, builtin, initialGame, join, loadScript, view } from '../src/game/index.ts'
import { tally, type GameCommand } from '../src/shared/protocol.ts'
import { reminderLabel } from '../src/shared/special.ts'

function setup() {
  const input = structuredClone(builtin)
  const source = input.characters.find((role) => role.id === 'postie')!
  source.reminders = ['Marked', 'Marked twice']
  source.special = [
    { type: 'ability', name: 'pointing', time: 'firstDay' },
    { type: 'ability', name: 'distribute-roles', time: 'pregame' },
    { type: 'ability', name: 'ghost-votes', time: 'day' },
    { type: 'ability', name: 'pointing', global: 'dead' },
    { type: 'vote', name: 'multiplier', value: 2 },
    { type: 'vote', name: 'hidden' },
    { type: 'ability', name: 'pointing', time: 'pregame' },
  ]
  const person = (id: string) => ({ id, name: id, avatar: 'tree', pronouns: '' })
  const game = initialGame(person('keeper'), loadScript(input))
  const run = (command: GameCommand, id = 'keeper') => apply(game, id, command)
  for (const id of ['a', 'b', 'c', 'd', 'e', 'watcher']) {
    join(game, person(id))
    if (id !== 'watcher') {
      run({ type: 'sit' }, id)
    }
  }
  const archfiend = input.characters.find((role) => role.category === 'Archfiend')!.id
  run({ type: 'deal', random: false, roles: ['postie', 'sleepwalker', archfiend, 'jackdaw', 'reed'] })
  const ability = (index: number, voters?: string[], id = 'keeper') =>
    run({ type: 'ability', role: source.id, index, voters }, id)
  return { game, run, ability, source }
}

it('redacts secret votes, results and the final vote balance outside the Keeper view', () => {
  const { game, run, source } = setup()
  run({ type: 'advance' })
  run({ type: 'status', id: 'd', status: 'dead', finalVote: true })
  run({
    type: 'reminders',
    id: 'c',
    reminders: source.reminders.map((label) => reminderLabel(source, label)),
  })
  run({ type: 'advance' })
  run({ type: 'nominate', id: 'b' }, 'a')
  run({ type: 'defence' })
  run({ type: 'startVote' })
  expect(view(game, 'c').ballot?.order).toEqual(['c'])
  expect(view(game, 'watcher').ballot?.order).toEqual([])
  run({ type: 'vote', yes: true }, 'c')
  run({ type: 'vote', yes: true }, 'd')
  expect(view(game, 'e').ballot?.votes).toEqual([])
  run({ type: 'closeVote' })
  const keeper = view(game, 'keeper')
  expect(keeper.proposed).toBe('b')
  expect(keeper.executionVotes).toBe(3)
  expect(tally(keeper.keeper!.ballots[0])).toBe(3)
  expect(keeper.keeper!.events.at(-1)).toBe('a nominated b (Secret vote)')
  for (const viewer of ['watcher', 'a', 'e']) {
    const state = view(game, viewer)
    expect(state.proposed).toBeNull()
    expect(state).not.toHaveProperty('executionVotes')
    expect(state).not.toHaveProperty('ballots')
    expect(state).not.toHaveProperty('events')
    expect(state.keeper).toBeUndefined()
  }
  run({ type: 'undo' })
  run({ type: 'vote', id: 'd', yes: false })
  run({ type: 'closeVote' })
  expect(view(game, 'keeper').seats[3].finalVote).toBe(true)
  expect(view(game, 'a').seats[3].finalVote).toBe(false)
  run({ type: 'nominate', id: 'c' }, 'a')
  run({ type: 'secretVote', value: false })
  run({ type: 'defence' })
  run({ type: 'startVote' })
  expect(view(game, 'd').ballot?.order).toEqual(['d'])
  expect(view(game, 'a').ballot?.order).toEqual([])
  run({ type: 'vote', yes: false }, 'd')
  expect(view(game, 'e').ballot?.order).toEqual(['e'])
  run({ type: 'vote', yes: true }, 'e')
  expect(view(game, 'watcher').ballot?.order).not.toContain('d')
  expect(tally(view(game, 'watcher').ballot!)).toBe(1)
  run({ type: 'closeVote' })
  expect(view(game, 'keeper')).toMatchObject({ proposed: 'b', executionVotes: 2 })
  run({ type: 'advance', execute: 'b' })
  expect(view(game, 'watcher').seats[3].finalVote).toBe(false)
  const secret = view(game, 'keeper').keeper!.history.filter((event) => event.includes('Secret vote'))
  expect(secret).toHaveLength(1)
  expect(secret[0]).toContain('c Yes x 2, d No')
  expect(JSON.stringify(view(game, 'watcher'))).not.toContain('c Yes x 2')
})

it.each([false, true])('restores final vote visibility after undo with an earlier secret ballot: %s', (earlierVote) => {
  const { game, run } = setup()
  run({ type: 'advance' })
  run({ type: 'status', id: 'd', status: 'dead', finalVote: true })
  run({ type: 'advance' })

  function closeSecretVote(id: string) {
    run({ type: 'nominate', id }, 'a')
    run({ type: 'defence' })
    run({ type: 'startVote' })
    run({ type: 'closeVote' })
  }

  if (earlierVote) {
    closeSecretVote('b')
  }
  closeSecretVote('c')

  const restored = JSON.parse(JSON.stringify(game))
  apply(restored, 'keeper', { type: 'undo' })
  apply(restored, 'keeper', { type: 'cancelVote' })
  expect(view(restored, 'keeper').seats[3].finalVote).toBe(true)
  expect(view(restored, 'watcher').seats[3].finalVote).toBe(!earlierVote)
})

it('clears raised hands when switching to secret voting and defaults to a pass', () => {
  const { game, run } = setup()
  run({ type: 'advance' })
  run({ type: 'advance' })
  run({ type: 'nominate', id: 'b' }, 'a')
  run({ type: 'secretVote', value: false })
  run({ type: 'toggleHand' }, 'c')
  run({ type: 'secretVote', value: true })
  expect(view(game, 'watcher').seats[2].hand).toBe(false)
  run({ type: 'defence' })
  run({ type: 'startVote', turnSeconds: 5 })
  expect(view(game, 'c').ballot?.deadline).toBeDefined()
  expect(view(game, 'watcher').ballot?.deadline).toBeUndefined()
  expect(() => run({ type: 'toggleHand' }, 'c')).toThrow()
  run({ type: 'countHand', id: 'c' })
  expect(game.ballot?.votes[0].yes).toBe(false)
  expect(view(game, 'watcher').ballot?.votes).toEqual([])
})

it('keeps a public override and vote weights stable after reminders change', () => {
  const { game, run, source } = setup()
  run({ type: 'advance' })
  run({ type: 'advance' })
  run({ type: 'nominate', id: 'b' }, 'a')
  expect(() => run({ type: 'secretVote', value: false }, 'a')).toThrow()
  run({ type: 'secretVote', value: false })
  run({ type: 'defence' })
  run({ type: 'startVote' })
  expect(() => run({ type: 'secretVote', value: true })).toThrow()
  run({ type: 'reminders', id: 'c', reminders: [reminderLabel(source, 'Marked')] })
  run({ type: 'vote', yes: true }, 'c')
  run({ type: 'reminders', id: 'c', reminders: [] })
  run({ type: 'vote', yes: true }, 'd')
  run({ type: 'closeVote' })
  expect(view(game, 'watcher').proposed).toBe('b')
  expect(tally(view(game, 'keeper').keeper!.ballots[0])).toBe(3)
  const player = view(game, 'a')
  expect(player.eligibleNominees).toEqual(['c', 'd', 'e'])
  expect(player.ballot).toBeNull()
  expect(player).not.toHaveProperty('ballots')
  expect(player).not.toHaveProperty('events')
  expect(JSON.stringify(player)).not.toContain('a nominated b')
})

it('allows only eligible participants to point once and shares totals on Keeper request', () => {
  const { game, run, ability } = setup()
  expect(() => ability(0)).toThrow()
  run({ type: 'advance' })
  expect(() => ability(0, ['a'], 'a')).toThrow()
  ability(0, ['a', 'b'])
  expect(() => run({ type: 'point', id: 'e' }, 'c')).toThrow()
  run({ type: 'point', id: 'd' }, 'a')
  expect(() => run({ type: 'shuffle' })).toThrow(/group vote/)
  expect(() => run({ type: 'point', id: 'e' }, 'a')).toThrow()
  expect(view(game, 'c').pointing).toBeUndefined()
  expect(view(game, 'b').pointing?.choices).toEqual({})
  run({ type: 'point', id: 'd' }, 'b')
  expect(view(game, 'keeper').pointing?.choices).toEqual({ a: 'd', b: 'd' })
  run({ type: 'closePointing' })
  expect(game.events.at(-1)).toBe('Group vote - d x 2')
  run({ type: 'status', id: 'b', status: 'executed', finalVote: false })
  expect(() => ability(3, ['a'])).toThrow()
  ability(3)
  expect(game.pointing?.voters).toEqual(['b'])
  run({ type: 'cancelPointing' })
  ability(2)
  expect(game.seats.filter((s) => s.finalVote).map((s) => s.id)).toEqual(['b'])
})

it('sends only shown roles in private pregame distribution cards', () => {
  const { game, run, ability } = setup()
  ability(1)
  const role = view(game, 'b').own!.role
  expect(view(game, 'b').card!.text).toContain(game.script.characters.find((c) => c.id === role)!.name)
  expect(view(game, 'b').card!.text).not.toContain('Sleepwalker')
  expect(view(game, 'watcher').card).toBeUndefined()
  run({ type: 'advance' })
  expect(() => ability(1)).toThrow()
})

it('cancels pregame pointing when a player takes a seat', () => {
  const { game, run, ability } = setup()
  run({ type: 'end' })
  run({ type: 'finish', winner: 'Town' })
  run({ type: 'rematch' })
  ability(6)
  expect(game.pointing?.voters).toHaveLength(5)
  run({ type: 'sit' }, 'watcher')
  expect(game.pointing).toBeUndefined()
})

it('honours off-bag tokens and still permits passing when combined weights overflow', () => {
  const { game, run } = setup()
  const role = game.script.characters.find((role) => role.id === 'usher')!
  role.reminders = ['Boost']
  role.special = Array.from({ length: 15 }, () => ({ type: 'vote', name: 'multiplier', value: 15 }))
  const token = reminderLabel(role, 'Boost')
  run({ type: 'advance' })
  run({ type: 'advance' })
  run({ type: 'nominate', id: 'b' }, 'a')
  run({ type: 'defence' })
  run({ type: 'startVote' })
  run({ type: 'reminders', id: 'c', reminders: [token] })
  expect(() => run({ type: 'vote', yes: true }, 'c')).toThrow(/multiplier/)
  run({ type: 'vote', yes: false }, 'c')
  expect(() => run({ type: 'vote', id: 'c', yes: true })).toThrow(/multiplier/)
  role.special = role.special.slice(0, 1)
  run({ type: 'vote', id: 'c', yes: true })
  expect(tally(game.ballot!)).toBe(15)
})
