import { t } from '../i18n.ts'
import { maxPlayers, startingTeam } from '../shared/protocol.ts'
import { activeSpecials, isPublicReminder, reminderLabel, reminderOptions } from '../shared/special.ts'
import type {
  Assignment,
  Ballot,
  Card,
  GameCommand,
  GameView,
  KeeperView,
  Person,
  Phase,
  Script,
  Seat,
  Team,
  Timer,
} from '../shared/protocol.ts'
import { executionResult, publicBallot } from './council.ts'

type CorrectableState = Pick<KeeperView, 'assignments' | 'reminders' | 'step' | 'completed'> & {
  seats: Seat[]
  ballots: Ballot[]
  ballot: Ballot | null
  privateFinalVotes?: boolean
}

export interface Game extends CorrectableState {
  beforeReveal?: Record<string, Assignment>
  pointing?: GameView['pointing']
  members: Record<string, Person>
  keepers: string[]
  informed: string[]
  spoiled: string[]
  kicked: string[]
  locked: boolean
  phase: Phase
  script: Script
  suggestion?: string[]
  round: number
  events: string[]
  history: string[]
  cards: Card[]
  firstActiveCard?: number
  notes: string
  privateNotes: Record<string, string>
  timer: Timer | null
  revealed: Record<string, Assignment>
  winner: Team | null
  undo: { before: CorrectableState; log?: 'events' | 'history'; index?: number } | null
}

export function initialGame(keeper: Person, script: Script): Game {
  return {
    members: { [keeper.id]: keeper },
    keepers: [keeper.id],
    informed: [],
    spoiled: [],
    kicked: [],
    seats: [],
    locked: false,
    script,
    phase: 'lobby',
    round: 0,
    assignments: {},
    reminders: {},
    notes: '',
    privateNotes: {},
    history: [],
    events: [],
    cards: [],
    timer: null,
    ballot: null,
    ballots: [],
    step: 0,
    completed: [],
    revealed: {},
    winner: null,
    undo: null,
  }
}

export function check(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message)
  }
}

export function member(game: Game, id: string) {
  check(Object.hasOwn(game.members, id) && !game.kicked.includes(id), t('server.room.notMember'))
  return game.members[id]
}

export function seat(game: Game, id: string) {
  const player = game.seats.find((player) => player.id === id)
  check(player, t('server.room.chooseSeated'))
  return player
}

export function inPlay(game: Game) {
  return game.phase === 'night' || game.phase === 'day' || game.phase === 'council'
}

function setMembership(list: string[], id: string, value: boolean) {
  const index = list.indexOf(id)
  if (index >= 0 && !value) {
    list.splice(index, 1)
  }
  if (index < 0 && value) {
    list.push(id)
  }
}

export function join(game: Game, person: Person) {
  check(!game.kicked.includes(person.id), t('server.room.removed'))
  check(!game.locked || Object.hasOwn(game.members, person.id), t('server.room.locked'))
  game.members[person.id] = person
}

export function changeScript(game: Game, actorId: string, script: Script) {
  check(game.keepers.includes(actorId), t('server.room.keeperScript'))
  check(game.phase === 'lobby', t('server.room.scriptLocked'))

  delete game.pointing
  game.script = script
  delete game.suggestion
}

export function latestCard(game: Game, recipient: string) {
  const start = game.firstActiveCard
  if (start === undefined) {
    return
  }

  for (let index = game.cards.length - 1; index >= start; index--) {
    const card = game.cards[index]
    if (card.to === recipient) {
      return card
    }
  }
}

export function view(game: Game, viewerId: string): GameView {
  member(game, viewerId)
  const isKeeper = game.keepers.includes(viewerId)

  let seats = game.seats
  if (!isKeeper && (game.privateFinalVotes || game.ballot?.hidden)) {
    seats = game.seats.map((seat) => (seat.id === viewerId ? seat : { ...seat, finalVote: false }))
  }

  const result: GameView = {
    members: game.members,
    keepers: game.keepers,
    seats,
    locked: game.locked,
    informed: game.informed,
    kicked: game.kicked,
    spoiled: game.spoiled,
    script: game.script,
    phase: game.phase,
    round: game.round,
    timer: game.timer,
    ballot: game.ballot && !isKeeper ? publicBallot(game.ballot, viewerId, game.privateFinalVotes) : game.ballot,
    proposed: null,
    revealed: game.revealed,
    winner: game.winner,
  }

  const publicTokens = new Set(
    game.script.characters
      .filter(isPublicReminder)
      .flatMap((role) => reminderOptions(role).map((label) => reminderLabel(role, label))),
  )
  if (publicTokens.size) {
    for (const [id, tokens] of Object.entries(game.reminders)) {
      const shared = tokens.filter((token) => publicTokens.has(token))
      if (shared.length) {
        result.publicReminders ??= {}
        result.publicReminders[id] = shared
      }
    }
  }

  if (game.pointing) {
    if (isKeeper) {
      result.pointing = game.pointing
    } else if (game.pointing.voters.includes(viewerId)) {
      const choice = game.pointing.choices[viewerId]
      result.pointing = { voters: [viewerId], choices: choice ? { [viewerId]: choice } : {} }
    }
  }

  if (game.phase === 'council') {
    const secret = game.ballot?.hidden || game.ballots.some((ballot) => ballot.hidden)
    if (isKeeper || !secret) {
      Object.assign(result, executionResult(game))
    }
  }

  if (game.phase === 'council' && !game.ballot) {
    const active = game.seats.filter((player) => player.status === 'active')
    const canNominate = !game.informed.includes(viewerId) && active.some((player) => player.id === viewerId)

    if (isKeeper || canNominate) {
      const alreadyNominated = new Set(game.ballots.map((ballot) => ballot.accused))
      result.eligibleNominees = active
        .filter(({ id }) => (isKeeper || id !== viewerId) && !alreadyNominated.has(id))
        .map(({ id }) => id)
    }
  }

  if (isKeeper) {
    result.keeper = {
      cards: game.cards,
      firstActiveCard: game.firstActiveCard,
      events: game.events,
      ballots: game.ballots,
      suggestion: game.suggestion,
      assignments: game.assignments,
      reminders: game.reminders,
      notes: game.notes,
      privateNote: game.privateNotes[viewerId] ?? '',
      step: game.step,
      completed: game.completed,
      canUndo: game.undo !== null,
      history: game.history,
    }
  } else if (game.informed.includes(viewerId)) {
    result.spoilers = game.assignments
  } else if (game.seats.some((player) => player.id === viewerId)) {
    result.card = latestCard(game, viewerId)
    const assignment = game.revealed[viewerId] ?? game.beforeReveal?.[viewerId] ?? game.assignments[viewerId]

    const replies = activeSpecials(game, 'signal').flatMap(({ effect, ids }) =>
      effect.name === 'player' && ids.includes(viewerId) ? [String(effect.value)] : [],
    )
    if (replies.length) {
      result.quickReplies = [...new Set(replies)]
    }

    if (assignment?.shownRole) {
      const shown = game.script.characters.find((role) => role.id === assignment.shownRole)
      check(shown, t('server.room.unknownShownRole'))
      result.own = { role: shown.id, team: startingTeam(shown.category) }
    } else {
      result.own = assignment
    }
  }

  return result
}

export function setAccess(game: Game, actorId: string, command: Extract<GameCommand, { type: 'keeper' | 'inform' }>) {
  const { id, value } = command
  const principal = game.keepers[0]
  member(game, id)
  check(id !== principal && !game.seats.some((player) => player.id === id), t('server.room.chooseSpectator'))

  if (command.type === 'keeper') {
    check(actorId === principal, t('server.room.mainKeeper'))
    setMembership(game.informed, id, false)
    setMembership(game.keepers, id, value)
  } else {
    check(!game.keepers.includes(id), t('server.room.keeperHasAccess'))
    setMembership(game.informed, id, value)
  }

  if (game.phase !== 'lobby' && value) {
    setMembership(game.spoiled, id, true)
  }
}

export function takeSeat(game: Game, actorId: string) {
  check(game.phase === 'lobby' && game.seats.length < maxPlayers, t('server.room.noSeats'))
  check(!game.keepers.includes(actorId) && !game.informed.includes(actorId), t('server.room.cannotSit'))
  check(!game.seats.some((player) => player.id === actorId), t('server.room.alreadySeated'))

  delete game.suggestion
  delete game.pointing
  game.seats.push({ id: actorId, status: 'active', finalVote: false, hand: false })
}

export function moveSeat(game: Game, id: string, index: number) {
  check(game.phase === 'lobby' && index < game.seats.length, t('server.room.chooseSeat'))
  const player = seat(game, id)

  delete game.pointing
  game.seats.splice(game.seats.indexOf(player), 1)
  game.seats.splice(index, 0, player)
}

export function removeSeat(game: Game, id: string) {
  const index = game.seats.findIndex((seat) => seat.id === id)
  if (index < 0) {
    return
  }

  delete game.pointing
  game.seats.splice(index, 1)
  delete game.suggestion
}

export function kick(game: Game, actorId: string, id: string) {
  const target = member(game, id)
  const principal = game.keepers[0]
  const canRemove = id !== principal && (actorId === principal || !game.keepers.includes(id))
  check(canRemove, t('server.room.cannotRemoveKeeper'))

  game.undo = null
  game.kicked.push(id)
  setMembership(game.keepers, id, false)
  setMembership(game.informed, id, false)

  if (game.phase === 'lobby') {
    removeSeat(game, id)
    delete game.members[id]
  }
  game.events.push(t('server.events.removed', { player: target.name }))
}

export function replacePlayer(game: Game, id: string, replacement: string) {
  const player = seat(game, id)
  const successor = member(game, replacement)
  check(inPlay(game), t('server.room.replaceDuringPlay'))
  check(
    !game.spoiled.includes(replacement) && !game.seats.some((seat) => seat.id === replacement),
    t('server.room.chooseReplacement'),
  )

  game.undo = null
  game.events.push(t('server.events.replaced', { replacement: successor.name, player: game.members[id].name }))

  delete game.pointing
  player.id = replacement
  player.hand = false
  setMembership(game.spoiled, id, true)

  game.assignments[replacement] = game.assignments[id]
  delete game.assignments[id]

  if (game.reminders[id]) {
    game.reminders[replacement] = game.reminders[id]
    delete game.reminders[id]
  }

  for (const card of game.cards) {
    // Every snapshot still references the previous player.
    delete card.codex
    if (card.to === id) {
      card.to = replacement
    }
  }

  for (const ballot of [...game.ballots, game.ballot]) {
    if (!ballot) {
      continue
    }
    if (ballot.accused === id) {
      ballot.accused = replacement
    }
    if (ballot.accuser === id) {
      ballot.accuser = replacement
    }

    ballot.order = ballot.order.map((voter) => (voter === id ? replacement : voter))
    for (const vote of ballot.votes) {
      if (vote.voter === id) {
        vote.voter = replacement
      }
    }
  }
}

export function rematch(game: Game) {
  check(game.phase === 'finished', t('server.room.finishFirst'))
  const fresh = initialGame(game.members[game.keepers[0]], game.script)
  for (const person of Object.values(game.members)) {
    if (!game.kicked.includes(person.id)) {
      join(fresh, person)
    }
  }

  fresh.seats = game.seats
    .filter((player) => !game.kicked.includes(player.id))
    .map(({ id }) => ({ id, status: 'active', finalVote: false, hand: false }))
  fresh.locked = game.locked
  fresh.keepers = game.keepers
  fresh.kicked = game.kicked

  delete game.beforeReveal
  delete game.privateFinalVotes
  delete game.pointing

  Object.assign(game, fresh)
}
