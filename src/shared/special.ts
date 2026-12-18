import {
  maxPlayers,
  reminderSeparator,
  type Assignment,
  type Character,
  type GameView,
  type Script,
} from './protocol.ts'
import type { Special } from './script.ts'

type SpecialGame = Pick<GameView, 'script' | 'seats' | 'phase' | 'round' | 'keeper'> & {
  assignments?: Record<string, Assignment>
  step?: number
  completed?: number[]
}

function matchesTime(game: SpecialGame, time?: Special['time']) {
  const { phase, round } = game

  if (time === 'pregame') {
    const state = game.keeper ?? game
    const beforeFirstStep = phase === 'night' && round === 1 && state.step === 0 && !state.completed?.length
    return phase === 'lobby' || beforeFirstStep
  }

  if (phase === 'lobby' || phase === 'reveal' || phase === 'finished') {
    return false
  }
  if (!time) {
    return true
  }

  const isNight = phase === 'night'
  if (time === 'night' || time === 'day') {
    return time === (isNight ? 'night' : 'day')
  }

  const roundType = round === 1 ? 'first' : 'other'
  return time === roundType + (isNight ? 'Night' : 'Day')
}

export function activeSpecials(game: SpecialGame, type: Special['type']) {
  const assignments = game.keeper?.assignments ?? game.assignments
  if (!assignments) {
    return []
  }

  const result: { role: Character; effect: Special; ids: string[] }[] = []
  // Global effects apply even if the character wasn't dealt.
  for (const role of game.script.characters) {
    for (const effect of role.special ?? []) {
      if (effect.type !== type || !matchesTime(game, effect.time)) {
        continue
      }

      const usesShownRole = type === 'signal' && effect.name === 'player'
      const ids = game.seats
        .filter(({ id, status }) => {
          if (effect.global === 'dead') {
            return status !== 'active'
          }

          const assigned = assignments[id]
          const visibleRole = assigned?.shownRole ?? assigned?.role
          if (effect.global) {
            const targetId = usesShownRole ? visibleRole : assigned?.role
            const target = game.script.characters.find((item) => item.id === targetId)
            return !!target && target.category === effect.global
          }

          if (game.phase === 'lobby') {
            return type === 'ability'
          }
          if (usesShownRole) {
            return role.id === visibleRole
          }

          return assigned?.role === role.id || (type === 'signal' && assigned?.shownRole === role.id)
        })
        .map(({ id }) => id)

      if (ids.length) {
        result.push({ role, effect, ids })
      }
    }
  }
  return result
}

export function canShareCodex(game: SpecialGame, recipient: string) {
  if (game.phase === 'night') {
    return true
  }
  if (game.phase !== 'day' && game.phase !== 'council') {
    return false
  }
  return activeSpecials(game, 'signal').some(
    ({ effect, ids }) => effect.name === 'codex' && !!effect.time && ids.includes(recipient),
  )
}

export function allowsNightVision(game: Pick<GameView, 'script' | 'phase'>) {
  return (
    game.phase === 'night' &&
    game.script.characters.some((role) => role.special?.some((effect) => effect.name === 'open-eyes'))
  )
}

export function reminderLabel(role: Character, label: string) {
  return role.name + reminderSeparator + label
}

export function reminderOptions(role: Character) {
  return [...new Set([...role.reminders, ...(role.remindersGlobal ?? [])])]
}

export function matchesReminder(role: Character, token: string) {
  return reminderOptions(role).some((label) => reminderLabel(role, label) === token)
}

export function isPublicReminder(role: Character) {
  return role.special?.some((effect) => effect.type === 'reminder')
}

export function revealToken(role: Character) {
  const first = role.remindersGlobal?.[0]
  if (first && role.special?.some((effect) => effect.type === 'reveal')) {
    return reminderLabel(role, first)
  }
}

export function voteWeight(script: Script, tokens: string[] = []) {
  if (!tokens.length) {
    return 1
  }

  let weight = 1
  for (const role of script.characters) {
    if (!role.special || !tokens.some((token) => matchesReminder(role, token))) {
      continue
    }

    for (const effect of role.special) {
      if (effect.name === 'multiplier' && typeof effect.value === 'number') {
        weight *= effect.value
      }
    }
  }

  const maxTotal = Math.abs(weight * maxPlayers)
  return maxTotal <= Number.MAX_SAFE_INTEGER ? weight : null
}
