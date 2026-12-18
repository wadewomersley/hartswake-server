import { randomInt } from 'node:crypto'
import { t } from '../i18n.ts'
import {
  allowsRepeat,
  availableShownRoles,
  bagError,
  compositionCounts,
  eligibleCharacters,
  maxPlayers,
  minPlayers,
  requiredGrants,
  startingTeam,
  type Assignment,
  type Category,
  type Script,
} from '../shared/protocol.ts'
import { check, type Game } from './table.ts'

export function shuffle<T>(items: T[]) {
  for (let last = items.length - 1; last > 0; last--) {
    const index = randomInt(last + 1)
    const saved = items[last]
    items[last] = items[index]
    items[index] = saved
  }
}

export function character(script: Script, role: string) {
  const match = script.characters.find((item) => item.id === role)
  check(match, t('server.deal.unknownCharacter'))
  return match
}

function drawRandom(script: Script, size: number) {
  const unavailable = t('server.deal.unavailable')
  const counts = compositionCounts(script, size)
  check(counts, unavailable)

  const pool = eligibleCharacters(script, counts)
  shuffle(pool)

  const deck = requiredGrants(pool, counts)
  check(deck, unavailable)

  const remaining = { ...counts }
  for (const { category } of deck) {
    remaining[category] = (remaining[category] ?? 0) - 1
  }

  const availableCursed = pool.filter((role) => role.category === 'Cursed').length
  const spareCursed = Math.max(0, availableCursed - (counts.Cursed ?? 0))
  const maxExtraCursed = Math.min(remaining.Town ?? 0, spareCursed)
  let extraCursed = deck.reduce((total, role) => total + (role.extraCursed ?? 0), 0)
  check(extraCursed <= maxExtraCursed, unavailable)

  const draw = (category: Category, needed: number) => {
    const candidates = pool.filter((role) => role.category === category)

    for (let i = 0; i < needed; i++) {
      const eligible = candidates.filter((role) => extraCursed + (role.extraCursed ?? 0) <= maxExtraCursed)
      const unused = eligible.find((role) => !deck.includes(role))
      const selected = unused ?? eligible.find((role) => allowsRepeat(role, deck))
      check(selected, unavailable)

      deck.push(selected)
      extraCursed += selected.extraCursed ?? 0
    }
  }

  // Hellspawn can change the Town and Cursed counts.
  draw('Hellspawn', remaining.Hellspawn ?? 0)
  draw('Archfiend', remaining.Archfiend ?? 0)
  draw('Town', (remaining.Town ?? 0) - extraCursed)
  draw('Cursed', (remaining.Cursed ?? 0) + extraCursed)
  return deck
}

export function assignShownRoles(script: Script, assignments: Record<string, Assignment>) {
  const concealed = Object.entries(assignments).filter(([, assignment]) => {
    const role = character(script, assignment.role)
    check(role.appearsAs || !assignment.shownRole, t('server.deal.cannotDisguise'))
    return role.appearsAs
  })

  // Deal Town-only disguises first. Good can also use Cursed.
  for (const category of ['Town', 'Good']) {
    for (const [id, assignment] of concealed) {
      const role = character(script, assignment.role)
      if (role.appearsAs !== category) {
        continue
      }

      const choices = availableShownRoles(script, assignments, id, role)
      if (assignment.shownRole) {
        check(
          choices.some((item) => item.id === assignment.shownRole),
          t('server.deal.chooseUnused', { role: role.name }),
        )
      } else {
        check(choices.length, t('server.deal.noUnused', { role: role.name }))
        assignment.shownRole = choices[randomInt(choices.length)].id
      }
    }
  }
}

function prepareAssignments(game: Game, roles: string[] | undefined, random: boolean) {
  const size = game.seats.length
  check(game.phase === 'lobby', t('server.deal.alreadyDealt'))
  check(size >= minPlayers && size <= maxPlayers, t('server.deal.seatCount', { minPlayers, maxPlayers }))
  check(!roles || roles.length === size, t('server.deal.onePerSeat'))

  const deck = roles ? roles.map((id) => character(game.script, id)) : drawRandom(game.script, size)
  const error = bagError(deck)
  if (error) {
    throw new Error(error)
  }

  if (random) {
    shuffle(deck)
  }

  const assignments: Record<string, Assignment> = {}
  for (const [index, player] of game.seats.entries()) {
    const { id, category } = deck[index]
    assignments[player.id] = { role: id, team: startingTeam(category) }
  }

  assignShownRoles(game.script, assignments)
  return assignments
}

export function suggest(game: Game) {
  const assignments = prepareAssignments(game, undefined, true)
  game.suggestion = game.seats.map((seat) => assignments[seat.id].role)
}

export function deal(game: Game, roles: string[] | undefined, random: boolean) {
  game.assignments = prepareAssignments(game, roles, random)
  delete game.suggestion
  game.spoiled = [...game.keepers, ...game.informed]

  game.phase = 'night'
  game.round = 1
  game.timer = null
  game.events.push(t('server.events.dealt'))
}
