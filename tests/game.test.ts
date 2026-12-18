import { expect, it, vi } from 'vitest'
import {
  apply,
  builtin,
  changeScript,
  initialGame,
  join,
  loadScript,
  loadStoredScript,
  view,
} from '../src/game/index.ts'
import {
  compositionCounts,
  codexAcknowledgement,
  type Card,
  type GameCommand,
  type Person,
} from '../src/shared/protocol.ts'

function answer(card: Card, text: string) {
  return { type: 'answer', cardId: card.id, text } as const
}

function person(id: string): Person {
  return { id, name: id, avatar: 'stag', pronouns: '' }
}

function lobby(script = builtin) {
  const game = initialGame(person('keeper'), script)
  const run = (command: GameCommand, actor = 'keeper') => apply(game, actor, command)
  for (const id of ['alice', 'ben', 'cara', 'dan', 'eliza']) {
    join(game, person(id))
    run({ type: 'sit' }, id)
  }
  join(game, person('spectator'))
  join(game, person('substitute'))
  return { game, run }
}

function table(script = builtin, deal?: Extract<GameCommand, { type: 'deal' }>) {
  const { game, run } = lobby(script)
  const roles =
    script === builtin
      ? ['strigoi', 'jackdaw', 'postie', 'usher', 'reed']
      : script.characters.slice(0, 5).map((role) => role.id)
  run(deal ?? { type: 'deal', roles, random: false })
  return { game, run }
}

it('allows raised hands after the deal and clears them before returning to the lobby', () => {
  const { game, run } = table()
  const raise = () => run({ type: 'hand', value: true }, 'alice')
  raise()
  expect(view(game, 'keeper').seats[0].hand).toBe(true)
  run({ type: 'end' })
  run({ type: 'finish', winner: 'Town' })
  run({ type: 'rematch' })
  expect(view(game, 'keeper').seats[0].hand).toBe(false)
  expect(raise).toThrow()
})

it('maintains separate Keeper, spectator and player views across reconnect and a staged reveal', () => {
  const { game, run } = table()
  const publicState = JSON.stringify(view(game, 'spectator'))
  run({ type: 'note', text: 'dusk plans', personal: true })
  run({ type: 'card', text: 'The moon is red', recipients: ['alice', 'ben'], choices: [] })
  run(answer(game.cards[0], 'understood'), 'alice')
  run({ type: 'nightStep', index: 1, completed: true })
  run({ type: 'undo' })
  expect(JSON.stringify(view(game, 'spectator'))).toEqual(publicState)
  expect(view(game, 'ben').card!.answer).toBeUndefined()
  expect(view(game, 'keeper').keeper!.cards[0].answer).toBe('understood')
  expect(() => run({ type: 'end' }, 'alice')).toThrow()
  expect(() => run({ type: 'reveal', ids: ['alice'] })).toThrow()

  run({ type: 'end' })
  run({ type: 'reveal', ids: ['ben'] })
  const rejoined = view(JSON.parse(JSON.stringify(game)), 'spectator')
  expect(rejoined.revealed).toEqual({ ben: game.assignments.ben })
  expect(rejoined.winner).toBeNull()
  expect(rejoined.card).toBeUndefined()

  run({ type: 'finish', winner: 'Town' })
  run({ type: 'rematch' })
  expect(view(game, 'alice').own).toBeUndefined()
  expect(view(game, 'alice').card).toBeUndefined()
  expect(view(game, 'spectator').revealed).toEqual({})
})

it('keeps names and private replies literal when formatting Keeper history', () => {
  const { game, run } = table()
  const name = 'A&B <{{answer}}>'
  const text = "$t(common.yes) / {{player}} / O'Neil"
  game.members.alice.name = name
  run({ type: 'card', recipients: ['alice'], text: 'Any questions?', choices: [] })
  run(answer(game.cards[0], text), 'alice')
  const entry = view(game, 'keeper').keeper?.history.at(-1)
  expect(entry).toContain(name)
  expect(entry).toContain(text)
})

it('preserves a disconnected seat and private game cards while denying spoiled replacements', () => {
  const { game, run } = table()
  run({ type: 'lock', value: true })
  join(game, person('alice'))
  expect(() => join(game, person('new'))).toThrow()
  run({ type: 'inform', id: 'spectator', value: true })
  run({ type: 'inform', id: 'spectator', value: false })
  run({ type: 'card', recipients: ['alice'], text: 'red', choices: [] })
  run({ type: 'kick', id: 'alice' })
  expect(() => join(game, person('alice'))).toThrow()
  expect(() => run({ type: 'replace', id: 'alice', replacement: 'spectator' })).toThrow()
  run({ type: 'replace', id: 'alice', replacement: 'substitute' })
  const substitute = view(game, 'substitute')
  expect(substitute.own).toEqual({ role: 'strigoi', team: 'Hunt' })
  expect(substitute.card!.text).toBe('red')
  expect(substitute.keeper).toBeUndefined()
})

it('lets only the Keeper record a spoken nomination for another active player', () => {
  const { game, run } = table()
  run({ type: 'advance' })
  run({ type: 'status', id: 'dan', status: 'dead', finalVote: true })
  run({ type: 'advance' })
  const spoken = { type: 'nominate', nominator: 'alice', id: 'ben' } as const
  expect(view(game, 'keeper').eligibleNominees).toEqual(['alice', 'ben', 'cara', 'eliza'])
  expect(view(game, 'alice').eligibleNominees).toEqual(['ben', 'cara', 'eliza'])
  expect(() => run(spoken, 'cara')).toThrow(/Keeper/)
  expect(() => run({ ...spoken, nominator: 'dan' })).toThrow()
  expect(() => run({ ...spoken, nominator: 'ben' })).toThrow()
  run(spoken)
  expect(game.ballot).toMatchObject({ accuser: 'alice', accused: 'ben' })
  expect(() => run({ ...spoken, id: 'cara' })).toThrow()
  expect(() => run({ type: 'advance' })).toThrow()
  expect(view(game, 'keeper').eligibleNominees).toBeUndefined()
  run({ type: 'defence' })
  run({ type: 'startVote' })
  run({ type: 'closeVote' })
  expect(view(game, 'keeper').eligibleNominees).toEqual(['alice', 'cara', 'eliza'])
  expect(() => run(spoken)).toThrow()
})

it('lets the Keeper shuffle between nominations and undo it without reopening a vote', () => {
  const { game, run } = table()
  const shuffle = () => run({ type: 'shuffle' })
  expect(() => run({ type: 'shuffle' }, 'alice')).toThrow(/Keeper/)
  run({ type: 'advance' })
  run({ type: 'advance' })
  run({ type: 'nominate', id: 'ben' }, 'alice')
  expect(shuffle).toThrow(/nomination/)
  run({ type: 'defence' })
  run({ type: 'startVote' })
  run({ type: 'vote', yes: true }, 'cara')
  expect(shuffle).toThrow(/nomination/)
  run({ type: 'closeVote' })
  const before = structuredClone(game)
  shuffle()
  expect(game.assignments).toEqual(before.assignments)
  expect(game.ballots).toEqual(before.ballots)
  run({ type: 'undo' })
  expect(game.seats).toEqual(before.seats)
  expect(game.ballot).toBeNull()
  expect(game.ballots).toEqual(before.ballots)
})

it('times each new turn without extending it on toggles or corrections', ({ onTestFinished }) => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000)
  onTestFinished(() => now.mockRestore())
  const { game, run } = table()
  run({ type: 'advance' })
  run({ type: 'advance' })
  run({ type: 'nominate', id: 'ben' }, 'alice')
  run({ type: 'defence' })
  expect(() => run({ type: 'startVote', turnSeconds: 31 })).toThrow()
  run({ type: 'startVote', turnSeconds: 3 })
  expect(view(game, 'alice').ballot?.deadline).toBe(4000)
  now.mockReturnValue(2000)
  run({ type: 'toggleHand' }, 'cara')
  expect(game.ballot?.deadline).toBe(4000)
  run({ type: 'countHand', id: 'cara' })
  expect(game.ballot?.deadline).toBe(5000)
  now.mockReturnValue(3000)
  run({ type: 'vote', id: 'cara', yes: false })
  expect(game.ballot?.deadline).toBe(5000)
  run({ type: 'vote', yes: true }, 'dan')
  expect(game.ballot?.deadline).toBe(6000)
  now.mockReturnValue(4000)
  run({ type: 'undo' })
  expect(game.ballot?.deadline).toBe(7000)
  run({ type: 'closeVote' })
  expect(game.ballots[0].deadline).toBeUndefined()
})

it('counts the latest public hand in order and locks it without spending a final vote', () => {
  const { game, run } = table()
  const toggle = (id: string) => run({ type: 'toggleHand' }, id)
  const count = (id: string) => run({ type: 'countHand', id })
  run({ type: 'advance' })
  run({ type: 'status', id: 'dan', status: 'dead', finalVote: true })
  run({ type: 'advance' })
  toggle('ben')
  run({ type: 'nominate', id: 'ben' }, 'alice')
  expect(game.seats[1].hand).toBe(false)
  toggle('cara')
  run({ type: 'defence' })
  toggle('eliza')
  run({ type: 'startVote' })
  expect(() => toggle('dan')).toThrow()
  expect(() => run({ type: 'countHand', id: 'cara' }, 'cara')).toThrow()
  expect(() => count('dan')).toThrow()
  count('cara')
  expect(game.seats[2].hand).toBe(false)
  expect(() => toggle('cara')).toThrow()
  expect(() => run({ type: 'hand', value: true }, 'cara')).toThrow()
  expect(() => count('cara')).toThrow()
  count('dan')
  toggle('eliza')
  count('eliza')
  expect(game.ballot?.votes.map((vote) => vote.yes)).toEqual([true, false, false])
  toggle('alice')
  run({ type: 'closeVote' })
  expect(game.seats[3].finalVote).toBe(true)
  expect(game.seats[0].hand).toBe(false)
})

it('requires half the active players rounded up and keeps stored ballot thresholds', () => {
  const { game, run } = table()
  run({ type: 'advance' })
  run({ type: 'advance' })
  function twoVotes(id: string) {
    run({ type: 'nominate', id }, 'alice')
    run({ type: 'defence' })
    run({ type: 'startVote' })
    for (const voter of game.ballot!.order.slice(0, 2)) {
      run({ type: 'vote', yes: true }, voter)
    }
    run({ type: 'closeVote' })
  }
  twoVotes('ben')
  expect(game.ballots[0].threshold).toBe(3)
  expect(view(game, 'keeper').proposed).toBeNull()
  run({ type: 'status', id: 'dan', status: 'dead', finalVote: true })
  twoVotes('cara')
  expect(game.ballots[1].threshold).toBe(2)
  expect(view(game, 'keeper').proposed).toBe('cara')
})

it('consumes the final vote only on a confirmed yes, honors turn order, ties and corrections', () => {
  const { game, run } = table()
  run({ type: 'advance' })
  run({ type: 'status', id: 'dan', status: 'dead', finalVote: true })
  run({ type: 'advance' })
  function startRollCall(accused: string) {
    run({ type: 'nominate', id: accused }, 'alice')
    run({ type: 'defence' })
    run({ type: 'startVote' })
  }

  startRollCall('ben')
  expect(() => run({ type: 'vote', yes: true }, 'alice')).toThrow()
  run({ type: 'vote', yes: true }, 'cara')
  expect(() => run({ type: 'vote', yes: false, id: 'cara', currentOnly: true })).toThrow()
  run({ type: 'vote', yes: true }, 'dan')
  run({ type: 'vote', yes: true }, 'eliza')
  run({ type: 'closeVote' })
  expect(game.seats.find((seat) => seat.id === 'dan')?.finalVote).toBe(false)
  run({ type: 'undo' })
  expect(game.seats.find((seat) => seat.id === 'dan')?.finalVote).toBe(true)
  run({ type: 'closeVote' })
  expect(view(game, 'spectator').proposed).toBe('ben')

  startRollCall('cara')
  expect(game.ballot?.order).toEqual(['eliza', 'alice', 'ben', 'cara'])
  for (const voter of ['eliza', 'alice', 'ben']) {
    run({ type: 'vote', yes: true }, voter)
  }
  run({ type: 'closeVote' })
  expect(view(game, 'spectator')).toMatchObject({ proposed: null, executionVotes: 3 })
  expect(() => run({ type: 'advance', execute: 'ben' })).toThrow()
  run({ type: 'advance' })
  expect(game.seats[1].status).toBe('active')
})

it('requires confirmation of the current leader when closing nominations', () => {
  const { game, run } = table()
  const close = (execute?: string) => run({ type: 'advance', execute })
  const result = () => view(game, 'spectator')
  expect(() => close('ben')).toThrow()
  run({ type: 'advance' })
  run({ type: 'advance' })
  expect(result()).toMatchObject({ proposed: null, executionVotes: 0 })
  expect(() => close('ben')).toThrow()
  function vote(id: string, count: number) {
    run({ type: 'nominate', id }, 'alice')
    run({ type: 'defence' })
    run({ type: 'startVote' })
    for (const voter of game.ballot!.order.slice(0, count)) {
      run({ type: 'vote', yes: true }, voter)
    }
    run({ type: 'closeVote' })
  }
  vote('ben', 4)
  expect(result()).toMatchObject({ proposed: 'ben', executionVotes: 4 })
  vote('cara', 3)
  expect(result()).toMatchObject({ proposed: 'ben', executionVotes: 4 })
  vote('dan', 5)
  expect(result()).toMatchObject({ proposed: 'dan', executionVotes: 5 })
  expect(() => close()).toThrow()
  expect(() => close('ben')).toThrow()
  expect(game.seats.every((seat) => seat.status === 'active')).toBe(true)
  run({ type: 'status', id: 'dan', status: 'dead', finalVote: false })
  expect(result().proposed).toBeNull()
  expect(result()).not.toHaveProperty('executionVotes')
  expect(() => close('dan')).toThrow()
  run({ type: 'undo' })
  close('dan')
  expect(game.phase).toBe('night')
  expect(game.seats[3]).toMatchObject({ status: 'executed', finalVote: true })
  expect(result()).not.toHaveProperty('executionVotes')
  expect(() => close('dan')).toThrow()
})

it('keeps a yes vote and the new final vote when the Keeper executes an active voter', () => {
  const { game, run } = table()
  run({ type: 'advance' })
  run({ type: 'advance' })
  run({ type: 'nominate', id: 'ben' }, 'alice')
  run({ type: 'defence' })
  run({ type: 'startVote' })
  const execute = { type: 'status', id: 'cara', status: 'executed', finalVote: true } as const
  run({ type: 'vote', yes: false }, 'cara')
  expect(() => run(execute)).toThrow()
  run({ type: 'vote', id: 'cara', yes: true })
  expect(() => run(execute, 'alice')).toThrow()
  run(execute)
  const voter = game.seats.find((seat) => seat.id === 'cara')!
  expect(voter.status).toBe('executed')
  run({ type: 'vote', yes: true }, 'dan')
  run({ type: 'vote', yes: true }, 'eliza')
  run({ type: 'closeVote' })
  expect(view(game, 'spectator').proposed).toBe('ben')
  expect(voter.finalVote).toBe(true)
  const history = [...game.events]
  run({ ...execute, finalVote: false })
  expect(voter.finalVote).toBe(false)
  run(execute)
  expect(voter.finalVote).toBe(true)
  expect(game.events).toEqual(history)
  run({ ...execute, status: 'active' })
  expect(voter).toMatchObject({ status: 'active', finalVote: false })
})

it('keeps character requirements out of random deals missing that type, but allows a Keeper choice', () => {
  const game = initialGame(person('keeper'), builtin)
  for (let i = 1; i <= 6; i++) {
    const id = String(i)
    join(game, person(id))
    apply(game, id, { type: 'sit' })
  }
  const roles = ['strigoi', 'postie', 'usher', 'reed', 'bailiff', 'signal']
  const pool = [...roles, 'dealer', 'locksmith']
  const restricted = loadScript({
    ...builtin,
    characters: pool,
    firstNight: [],
    otherNights: [],
    compositions: { 6: roles.with(1, 'dealer') },
  })
  changeScript(game, 'keeper', restricted)
  const manual = structuredClone(game)
  expect(compositionCounts(restricted, 6)).toEqual({ Archfiend: 1, Town: 5 })
  apply(game, 'keeper', { type: 'deal', random: false })
  expect(
    Object.values(game.assignments)
      .map((a) => a.role)
      .sort(),
  ).toEqual([...roles].sort())
  apply(manual, 'keeper', { type: 'deal', random: false, roles: roles.with(1, 'dealer') })
  expect(manual.assignments['2'].role).toBe('dealer')
})

it('resolves mixed scripts, preserves repeated steps and prevents invalid or late changes', () => {
  const step = { role: 'witness', name: 'Ask again' }
  const source = {
    ...builtin,
    characters: [
      'postie',
      'reed',
      'strigoi',
      'mist',
      { id: 'witness', name: 'Witness', ability: 'Choose once.', category: 'Town' },
    ],
    firstNight: [step, step],
    otherNights: [],
    compositions: {},
  }
  const custom = loadScript(source)
  expect(custom.firstNight).toHaveLength(2)
  expect(() => loadScript({ ...source, otherNights: [{ ...step, role: 'unknown' }] })).toThrow()
  const { game } = table()
  expect(() => changeScript(game, 'keeper', custom)).toThrow()
})

it('keeps legacy night references and deals both evil categories to the Hunt', () => {
  const script = loadScript({
    ...builtin,
    characters: [
      'crown',
      { id: 'shade', name: 'Shade', ability: 'Count the shadows.', category: 'Rider' },
      'postie',
      'reed',
      'usher',
    ],
    firstNight: [],
    otherNights: [{ role: 'crown', name: 'Choose a target' }],
    compositions: { 5: ['crown', 'shade', 'postie', 'reed', 'usher'] },
  })
  const { game } = table(script)
  expect(game.assignments.alice).toEqual({ role: 'crown', team: 'Hunt' })
  expect(game.assignments.ben).toEqual({ role: 'shade', team: 'Hunt' })
  expect(script.characters[1].category).toBe('Hellspawn')
})

const hidden = { id: 'hidden', name: 'Hidden', category: 'Cursed', ability: 'Test', appearsAs: 'Town' }
const helper = { id: 'helper', name: 'Helper', category: 'Hellspawn', ability: 'Test', appearsAs: 'Good' }

function setupScript(characters: unknown[]) {
  return loadScript({ ...builtin, characters, firstNight: [], otherNights: [], compositions: {} })
}

it('reserves the only spare Town token for a concealed Cursed player and hides an evil alignment', () => {
  const script = setupScript(['strigoi', helper, hidden, 'postie', 'usher', 'reed', 'wanderer'])
  const { game, run } = table(script)
  const assignments = view(game, 'keeper').keeper!.assignments
  expect(assignments.ben).toEqual({ role: 'helper', team: 'Hunt', shownRole: 'wanderer' })
  expect(assignments.cara.shownRole).toBe('reed')
  expect(view(game, 'ben').own).toEqual({ role: 'wanderer', team: 'Town' })
  expect(view(game, 'cara').own).toEqual({ role: 'reed', team: 'Town' })
  expect(JSON.stringify(view(game, 'spectator'))).not.toContain('shownRole')
  run({ type: 'inform', id: 'spectator', value: true })
  expect(view(game, 'spectator').spoilers?.ben).toEqual(assignments.ben)
  run({ type: 'replace', id: 'ben', replacement: 'substitute' })
  expect(view(game, 'substitute').own).toEqual({ role: 'wanderer', team: 'Town' })
  run({ type: 'end' })
  run({ type: 'reveal', ids: ['substitute'] })
  expect(view(game, 'alice').revealed).toEqual({ substitute: { role: 'helper', team: 'Hunt' } })
})

it('checks shown roles on corrections and preserves a choice across alignment edits and undo', () => {
  const script = setupScript(['strigoi', 'postie', 'usher', 'reed', 'signal', hidden, 'locksmith', 'bailiff'])
  const { game, run } = table(script)
  const assign = { type: 'assign', id: 'ben', role: 'hidden', team: 'Town' } as const
  for (const shownRole of ['strigoi', 'usher', 'locksmith', 'unknown']) {
    expect(() => run({ ...assign, shownRole })).toThrow()
  }
  run(assign)
  const original = game.assignments.ben.shownRole
  expect(['postie', 'bailiff']).toContain(original)
  const shownRole = original === 'postie' ? 'bailiff' : 'postie'
  run({ ...assign, shownRole })
  expect(() => run({ ...assign, id: 'cara', role: shownRole })).toThrow()
  run({ ...assign, team: 'Hunt' })
  expect(game.assignments.ben.shownRole).toBe(shownRole)
  expect(view(game, 'ben').own).toEqual({ role: shownRole, team: 'Town' })
  run({ type: 'assign', id: 'ben', role: 'postie', team: 'Town' })
  expect(game.assignments.ben.shownRole).toBeUndefined()
  run({ type: 'undo' })
  expect(game.assignments.ben).toEqual({ role: 'hidden', team: 'Hunt', shownRole })
})

it('adds Cursed characters only for a fully random draw and keeps shuffled manual lists intact', () => {
  const modifier = { ...helper, appearsAs: undefined, extraCursed: 2 }
  const roles = ['strigoi', 'helper', 'postie', 'usher', 'reed']
  const script = setupScript(['strigoi', modifier, 'postie', 'usher', 'reed', hidden, 'wanderer'])
  const random = table(script, { type: 'deal', random: true }).game
  const assignments = Object.values(random.assignments)
  expect(assignments.map((seat) => seat.role)).toEqual(expect.arrayContaining(['hidden', 'wanderer']))
  expect(assignments.find((seat) => seat.role === 'hidden')?.shownRole).toBeDefined()
  const manual = table(script, { type: 'deal', random: true, roles }).game
  expect(
    Object.values(manual.assignments)
      .map((seat) => seat.role)
      .sort(),
  ).toEqual(roles.toSorted())
})

it('rejects invalid setup fields and a deal without a spare eligible token', () => {
  const others = ['strigoi', 'postie', 'usher', 'reed']
  expect(() => setupScript([...others, { ...hidden, category: 'Town' }])).toThrow()
  expect(() => setupScript([...others, { ...hidden, extraCursed: 1 }])).toThrow()
  expect(() => setupScript([...others, { ...helper, extraCursed: 3 }])).toThrow()
  expect(() => table(setupScript([...others, hidden, 'locksmith']))).toThrow()
})

const prompt = { type: 'card' as const, recipients: ['alice'], text: 'Choose one', choices: [] }
const codex = { ...prompt, kind: 'codex' as const, text: 'See the Codex' }

it('expires private cards at dawn, nightfall and reveal while preserving Keeper history', () => {
  const { game, run } = table()
  const advance = () => run({ type: 'advance' })
  const expectExpired = () => {
    expect(view(game, 'alice').card).toBeUndefined()
    expect(() => run(answer(game.cards.at(-1)!, 'Got it'), 'alice')).toThrow()
  }
  run(prompt)
  advance()
  expectExpired()
  run({ ...prompt, recipients: ['alice', 'ben'] })
  advance()
  expect(view(game, 'alice').card).toEqual(game.cards[1])
  run(answer(game.cards[2], 'Got it'), 'ben')
  advance()
  expectExpired()
  run(prompt)
  run({ type: 'end' })
  expectExpired()
  expect(view(game, 'keeper').keeper!.cards.map((card) => card.answer)).toEqual([
    undefined,
    undefined,
    'Got it',
    undefined,
  ])
})

it("replaces only the recipient's private card and closes the previous Codex", () => {
  const { game, run } = table()
  run(codex)
  run({ ...prompt, recipients: ['ben'] })
  run({ ...prompt, text: 'New question', choices: ['Yes', 'No'] })
  expect(view(game, 'alice').card).toEqual(game.cards[2])
  expect(view(game, 'ben').card).toEqual(game.cards[1])
  expect(game.cards[0].codex).toBeUndefined()
  expect(() => run(answer(game.cards[2], 'Got it'), 'alice')).toThrow()
  expect(() => run(answer(game.cards[0], 'Yes'), 'alice')).toThrow()
  run(answer(game.cards[2], 'Yes'), 'alice')
  expect(view(game, 'keeper').keeper!.cards.map((card) => card.answer)).toEqual([undefined, undefined, 'Yes'])
  run(codex)
  expect(view(game, 'alice').card!.codex).toBeDefined()
})

it('validates selections against the table or script and records readable private answers', () => {
  const { game, run } = table()
  const before = view(game, 'spectator')
  expect(() => run({ ...prompt, kind: 'character', choices: ['Yes'] })).toThrow()
  expect(() => run({ ...prompt, kind: 'player', recipients: ['alice', 'spectator'] })).toThrow()
  expect(view(game, 'alice').card).toBeUndefined()
  run({ ...prompt, kind: 'player' })
  expect(() => run(answer(game.cards[0], 'spectator'), 'alice')).toThrow()
  run(answer(game.cards[0], 'ben'), 'alice')
  run({ ...prompt, kind: 'character' })
  expect(() => run(answer(game.cards[1], 'unknown'), 'alice')).toThrow()
  run(answer(game.cards[1], 'postie'), 'alice')
  run(prompt)
  run(answer(game.cards[2], 'Got it'), 'alice')
  const keeper = view(game, 'keeper')
  const answers = keeper.keeper!.cards.map((card) => card.answer)
  expect(answers).toEqual(['Seat 2 (ben)', 'Postie', 'Got it'])
  expect(keeper.keeper?.history).toContain('alice answered: Seat 2 (ben)')
  expect(view(game, 'ben').card).toBeUndefined()
  expect(view(game, 'spectator')).toEqual(before)
})

it('restricts Codex grants to a single seated recipient at night and rejects forged snapshots', () => {
  const { game, run } = table()
  expect(() => run(codex, 'ben')).toThrow()
  expect(() => run({ ...codex, recipients: ['spectator'] })).toThrow()
  expect(() => run({ ...codex, recipients: ['alice', 'ben'] })).toThrow()
  expect(() => apply(game, 'keeper', { ...codex, codex: { assignments: {}, reminders: {} } })).toThrow()
  run(codex)
  expect(() => run(codex)).toThrow()
  expect(() => run(answer(game.cards[0], codexAcknowledgement), 'ben')).toThrow()
  expect(() => run(answer(game.cards[0], 'anything'), 'alice')).toThrow()
  expect(view(game, 'alice').card!.codex).toBeDefined()
  run(answer(game.cards[0], codexAcknowledgement), 'alice')
  expect(game.cards[0].codex).toBeUndefined()
  run(codex)
  run({ type: 'advance' })
  expect(game.cards[1].codex).toBeUndefined()
  expect(() => run(codex)).toThrow()
  run({ type: 'advance' })
  run({ type: 'advance' })
  expect(() => run(answer(game.cards[1], codexAcknowledgement), 'alice')).toThrow()
  run(codex)
  run({ type: 'end' })
  expect(game.cards[2].codex).toBeUndefined()
})

it('shares a frozen assignment and reminder snapshot without notes, history or inherited access', () => {
  const script = setupScript(['strigoi', hidden, 'postie', 'usher', 'reed', 'signal'])
  const { game, run } = table(script)
  run({ type: 'note', text: 'secret notes', personal: false })
  run({ type: 'note', text: 'private notes', personal: true })
  run({ type: 'reminders', id: 'ben', reminders: ['Protected'] })
  run({ type: 'inform', id: 'spectator', value: true })
  const expected = structuredClone({ assignments: game.assignments, reminders: game.reminders })
  run(codex)
  run({ type: 'assign', id: 'ben', role: 'signal', team: 'Town' })
  run({ type: 'reminders', id: 'ben', reminders: [] })
  expect(view(game, 'keeper').keeper!.cards[0].codex).toEqual(expected)
  const recipient = view(JSON.parse(JSON.stringify(game)), 'alice')
  expect(recipient.card!.codex).toEqual(expected)
  expect(recipient.card!.codex?.assignments.ben.shownRole).toBe('signal')
  expect(recipient.keeper).toBeUndefined()
  expect(view(game, 'spectator').card).toBeUndefined()
  expect(view(game, 'ben').card).toBeUndefined()
  run({ type: 'replace', id: 'alice', replacement: 'substitute' })
  expect(view(game, 'alice').card).toBeUndefined()
  expect(view(game, 'substitute').card!.codex).toBeUndefined()
  expect(() => run(answer(game.cards[0], codexAcknowledgement), 'substitute')).toThrow()
})

it("expires other players' Codices on replacement and allows a fresh copy immediately", () => {
  const { game, run } = table()
  run(codex)
  run({ type: 'replace', id: 'ben', replacement: 'substitute' })
  expect(view(game, 'alice').card!.codex).toBeUndefined()
  expect(() => run(answer(game.cards[0], codexAcknowledgement), 'alice')).toThrow()
  run(codex)
  const refreshed = view(game, 'alice').card!.codex
  expect(refreshed?.assignments).toEqual(game.assignments)
  expect(refreshed?.assignments.substitute).toBeDefined()
})

it('sends only a validated Keeper preview without changing assignments or giving ongoing spoiler access', () => {
  const { game, run } = table()
  run({ type: 'reminders', id: 'alice', reminders: ['Private reminder'] })
  const { assignments, reminders } = structuredClone(game)
  const preview = game.seats.map(({ id }) => ({ id, ...assignments[id], reminders: ['Preview'] }))
  preview[0] = { ...preview[0], role: 'postie', shownRole: 'reed', team: 'Town' }
  const edited = { ...codex, preview }
  expect(() => run(edited, 'alice')).toThrow()
  expect(() => run({ ...prompt, preview })).toThrow()
  expect(() => run({ ...edited, preview: preview.slice(1) })).toThrow()
  for (const invalid of [
    preview[1],
    { id: 'spectator' },
    { role: 'unknown' },
    { shownRole: 'unknown' },
    { notes: 'private' },
    { reminders: ['x'.repeat(101)] },
    { reminders: Array(21).fill('extra') },
  ]) {
    const changed = preview.with(0, { ...preview[0], ...invalid })
    expect(() => run({ ...edited, preview: changed })).toThrow()
  }
  run(edited)
  const recipient = view(game, 'alice')
  const card = recipient.card!
  expect(card.codex?.assignments.alice).toEqual({ role: 'postie', team: 'Town', shownRole: 'reed' })
  expect(card.codex?.reminders.alice).toEqual(['Preview'])
  expect(JSON.stringify(card)).not.toContain('Private reminder')
  expect(card).not.toHaveProperty('preview')
  expect(game.assignments).toEqual(assignments)
  expect(game.reminders).toEqual(reminders)
  expect(recipient.own).toEqual(assignments.alice)
  expect(recipient.spoilers).toBeUndefined()
  run(answer(game.cards[0], codexAcknowledgement), 'alice')
  expect(JSON.stringify(game.cards)).not.toContain('Preview')
})

it('keeps lobby suggestions private and clears them when the script, players or phase change', () => {
  const { game, run } = lobby()
  const suggest = { type: 'suggest' } as const
  expect(() => run(suggest, 'alice')).toThrow()
  const before = JSON.stringify(view(game, 'alice'))
  run(suggest)
  expect(JSON.stringify(view(game, 'alice'))).toEqual(before)
  expect(view(game, 'keeper').keeper?.suggestion).toHaveLength(5)
  expect(game.assignments).toEqual({})
  changeScript(game, 'keeper', builtin)
  expect(game.suggestion).toBeUndefined()
  run(suggest)
  run({ type: 'sit' }, 'spectator')
  expect(game.suggestion).toBeUndefined()
  run(suggest)
  run({ type: 'stand' }, 'spectator')
  expect(game.suggestion).toBeUndefined()
  run(suggest)
  const roles = view(game, 'keeper').keeper!.suggestion!
  run({ type: 'deal', roles, random: false })
  expect(game.seats.map(({ id }) => game.assignments[id].role)).toEqual(roles)
  expect(game.suggestion).toBeUndefined()
  expect(() => run(suggest)).toThrow()
})

it('applies the standard mix when supported and allows explicit custom counts or manual play', () => {
  const { game, run } = lobby()
  expect(compositionCounts(builtin, 5)).toEqual({ Town: 3, Cursed: 0, Hellspawn: 1, Archfiend: 1 })
  expect(compositionCounts(builtin, 15)).toEqual({ Town: 9, Cursed: 2, Hellspawn: 3, Archfiend: 1 })
  const manual = setupScript(['strigoi', 'postie', 'usher', 'reed', 'signal'])
  changeScript(game, 'keeper', manual)
  expect(compositionCounts(manual, 5)).toBeUndefined()
  expect(() => run({ type: 'suggest' })).toThrow()
  expect(() => run({ type: 'deal', random: true })).toThrow()
  const counts = { Town: 4, Archfiend: 1 }
  const custom = loadScript({ ...manual, compositions: { 5: counts } })
  changeScript(game, 'keeper', custom)
  run({ type: 'suggest' })
  expect(game.suggestion?.toSorted()).toEqual(custom.characters.map((role) => role.id).sort())
  expect(() => loadScript({ ...manual, compositions: { 5: { Town: 4 } } })).toThrow()
  expect(() => loadScript({ ...manual, compositions: { 5: { Unknown: 5 } } })).toThrow()
})

it('caps seating at 15 and ignores retired sizes only when reading stored scripts', () => {
  const stored = { ...builtin, compositions: { 16: Array(16).fill('postie'), 5: { Town: 4, Archfiend: 1 } } }
  expect(() => loadScript(stored)).toThrow()
  expect(loadStoredScript(stored).compositions).toEqual({ 5: stored.compositions[5] })
  const { game, run } = lobby()
  for (let i = 6; i <= 15; i++) {
    join(game, person(String(i)))
    run({ type: 'sit' }, String(i))
  }
  expect(() => run({ type: 'sit' }, 'spectator')).toThrow()
  run({ type: 'suggest' })
  expect(new Set(game.suggestion).size).toBe(15)
  run({ type: 'kick', id: 'ben' })
  expect(game.suggestion).toBeUndefined()
})

it("keeps private tokens private and applies only the first global reveal token at the Keeper's reveal", () => {
  const change = {
    id: 'changeling',
    name: 'Changeling',
    category: 'Cursed',
    ability: 'You see a Town character.',
    remindersGlobal: ['True role', 'Candidate'],
    special: [
      { type: 'selection', name: 'bag-disabled' },
      { type: 'reveal', name: 'replace-character' },
    ],
  }
  const visible = {
    id: 'warden',
    name: 'Warden',
    category: 'Town',
    ability: 'Mark a player.',
    reminders: ['Marked'],
    special: [{ type: 'reminder', name: 'public' }],
  }
  const roles = ['strigoi', 'jackdaw', 'postie', 'usher', 'reed']
  const { game, run } = table(setupScript([...roles, change, visible]), {
    type: 'deal',
    roles,
    random: false,
  })
  const command = {
    type: 'reminders' as const,
    id: 'cara',
    reminders: ['Private note', 'Warden · Marked', 'Changeling · True role'],
  }
  expect(() => run(command, 'alice')).toThrow()
  run(command)
  run({ ...command, id: 'dan', reminders: ['Changeling · Candidate'] })
  expect(view(game, 'spectator').publicReminders).toEqual({ cara: ['Warden · Marked'] })
  expect(JSON.stringify(view(game, 'alice'))).not.toContain('Private note')
  expect(view(game, 'keeper').keeper?.assignments.cara.role).toBe('postie')
  run({ type: 'end' })
  expect(view(game, 'keeper').keeper?.assignments.cara.role).toBe('changeling')
  expect(view(game, 'keeper').keeper?.assignments.dan.role).toBe('usher')
  expect(view(game, 'cara').own?.role).toBe('postie')
  expect(view(game, 'spectator').revealed).toEqual({})
  run({ type: 'reveal', ids: ['cara'] })
  expect(view(game, 'spectator').revealed.cara).toEqual({ role: 'changeling', team: 'Town' })
  run({ type: 'finish', winner: 'Town' })
  run({ type: 'rematch' })
  expect(view(game, 'cara').own).toBeUndefined()
  expect(view(game, 'cara').publicReminders).toBeUndefined()
})

it('scopes script replies to the shown token and day previews to the designated recipients', () => {
  const role = {
    id: 'the-reader',
    name: 'Reader',
    category: 'Town',
    ability: 'Read the board.',
    special: [
      { type: 'signal', name: 'player', time: 'firstNight', value: 'I understand' },
      { type: 'signal', name: 'codex', time: 'firstDay', global: 'Hellspawn' },
    ],
  }
  const hidden = {
    id: 'the-dreamer',
    name: 'Dreamer',
    category: 'Cursed',
    ability: 'You see a Town character.',
    appearsAs: 'Town',
    special: [{ type: 'signal', name: 'player', value: 'Dreaming' }],
  }
  const roles = ['strigoi', 'jackdaw', 'the-dreamer', 'usher', 'reed']
  const { game, run } = table(setupScript(['strigoi', 'jackdaw', hidden, 'usher', 'reed', role]), {
    type: 'deal',
    roles,
    random: false,
  })
  expect(view(game, 'cara').quickReplies).toEqual(['I understand'])
  expect(view(game, 'dan').quickReplies).toBeUndefined()
  run({ type: 'advance' })
  expect(view(game, 'cara').quickReplies).toBeUndefined()
  const show = {
    type: 'card' as const,
    kind: 'codex' as const,
    text: 'Look',
    choices: [],
    recipients: ['ben'],
  }
  expect(() => run({ ...show, recipients: ['cara'] })).toThrow()
  run(show)
  expect(view(game, 'ben').card!.codex).toBeDefined()
  run({ type: 'advance' })
  expect(view(game, 'ben').card!.codex).toBeUndefined()
  run({ type: 'advance' })
  expect(view(game, 'cara').quickReplies).toBeUndefined()
  run({ type: 'advance' })
  expect(() => run(show)).toThrow()
})
