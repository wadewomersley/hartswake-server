import type { Special } from './script.ts'
import { bytesPerKiB, secondsPerDay } from './units.ts'
import { t } from '../i18n.ts'
import english from '../locales/en/common.json' with { type: 'json' }

export const protocolVersion = 3

export type Person = { id: string; name: string; avatar: string; pronouns: string }
export type Phase = 'lobby' | 'night' | 'day' | 'council' | 'reveal' | 'finished'
export type Team = 'Town' | 'Hunt'
export const categories = ['Town', 'Cursed', 'Hellspawn', 'Archfiend'] as const
export type Category = (typeof categories)[number]

export function startingTeam(category: Category): Team {
  return category === 'Archfiend' || category === 'Hellspawn' ? 'Hunt' : 'Town'
}

export const minPlayers = 5
export const maxPlayers = 15
export const maxRoomNameLength = 60
export const scriptLimitKiB = 256
export const scriptLimit = scriptLimitKiB * bytesPerKiB
export const maxTimerSeconds = secondsPerDay
export const maxGameTextLength = 1000
export const maxNoteLength = 4000
export const maxCardChoices = 20
export const maxChoiceLength = 100
export const maxRemindersPerPlayer = 20
export const maxScriptTitleLength = 100
export const maxReminderLength = 100
export const reminderSeparator = ' · '

export const closeCode = {
  firstApplicationCode: 4000,
  sessionExpired: 4001,
  openedElsewhere: 4002,
  unavailable: 4003,
} as const

export interface Character {
  id: string
  name: string
  category: Category
  ability: string
  reminders: string[]
  remindersGlobal?: string[]
  special?: Special[]
  guidance: string
  symbol: string
  icon?: string
  requiresCategory?: Category
  appearsAs?: 'Town' | 'Good'
  extraCursed?: number
}
export const cardKinds = ['player', 'character', 'codex'] as const
export const codexAcknowledgement = 'acknowledge'
export type CardKind = (typeof cardKinds)[number]
export const defaultNightInstruction = english.validation.defaultInstruction
export type NightStep = {
  role?: string
  name: string
  description?: string
  instruction: string
  kind?: CardKind
}
export type Composition = Partial<Record<Category, number>>
export interface Script {
  schemaVersion: 1
  id: string
  name: string
  author: string
  description?: string
  background?: string
  nightBackground?: string
  characters: Character[]
  firstNight: NightStep[]
  otherNights: NightStep[]
  rules?: string[]
  interactions?: string[]
  compositions: Record<string, Composition | string[]>
}

const standardCompositions: Record<number, Composition> = {
  5: { Town: 3, Cursed: 0, Hellspawn: 1, Archfiend: 1 },
  6: { Town: 3, Cursed: 1, Hellspawn: 1, Archfiend: 1 },
  7: { Town: 5, Cursed: 0, Hellspawn: 1, Archfiend: 1 },
  8: { Town: 5, Cursed: 1, Hellspawn: 1, Archfiend: 1 },
  9: { Town: 5, Cursed: 2, Hellspawn: 1, Archfiend: 1 },
  10: { Town: 7, Cursed: 0, Hellspawn: 2, Archfiend: 1 },
  11: { Town: 7, Cursed: 1, Hellspawn: 2, Archfiend: 1 },
  12: { Town: 7, Cursed: 2, Hellspawn: 2, Archfiend: 1 },
  13: { Town: 9, Cursed: 0, Hellspawn: 3, Archfiend: 1 },
  14: { Town: 9, Cursed: 1, Hellspawn: 3, Archfiend: 1 },
  15: { Town: 9, Cursed: 2, Hellspawn: 3, Archfiend: 1 },
}

function selectionRule(role: Character, name: Extract<Special, { type: 'selection' }>['name']) {
  return role.special?.some((effect) => effect.type === 'selection' && effect.name === name)
}

export function bagDisabled(role: Character) {
  return selectionRule(role, 'bag-disabled')
}

export function allowsRepeat(role: Character, selected: Character[]) {
  const grant = startingTeam(role.category) === 'Town' ? 'good-duplicate' : 'evil-duplicate'
  return selectionRule(role, 'bag-duplicate') || selected.some((item) => selectionRule(item, grant))
}

export function bagError(selected: Character[]) {
  const seen = new Set<string>()
  for (const role of selected) {
    if (bagDisabled(role)) {
      return t('common.validation.assignAfterDeal', { role: role.name })
    }
    if (seen.has(role.id) && !allowsRepeat(role, selected)) {
      return t('common.validation.chooseOnce', { role: role.name })
    }
    seen.add(role.id)
  }
}

export function eligibleCharacters(script: Script, counts: Composition) {
  return script.characters.filter(
    (role) => !bagDisabled(role) && (!role.requiresCategory || counts[role.requiresCategory]),
  )
}

// Reserve a seat for any character needed to allow duplicates.
export function requiredGrants(
  pool: Character[],
  counts: Composition,
  reserved: Character[] = [],
): Character[] | undefined {
  for (const category of categories) {
    const available = pool.filter((role) => role.category === category)
    const required = counts[category] ?? 0
    if (available.length >= required) {
      continue
    }
    if (!available.length) {
      return undefined
    }
    if (available.some((role) => allowsRepeat(role, reserved))) {
      continue
    }

    for (const candidate of pool) {
      if (!allowsRepeat(available[0], [candidate])) {
        continue
      }

      const reservedCount = reserved.filter((role) => role.category === candidate.category).length
      if (reservedCount >= (counts[candidate.category] ?? 0)) {
        continue
      }

      const grants = requiredGrants(pool, counts, [...reserved, candidate])
      if (grants) {
        return grants
      }
    }
    return undefined
  }
  return reserved
}

export function compositionCounts(script: Script, size: number): Composition | undefined {
  const composition = script.compositions[size] ?? standardCompositions[size]
  if (!composition) {
    return undefined
  }

  let counts: Composition
  // Older scripts listed character IDs instead of counts.
  if (Array.isArray(composition)) {
    counts = {}
    for (const id of composition) {
      const role = script.characters.find((character) => character.id === id)
      if (!role) {
        throw new Error(t('common.validation.unknownCompositionRole', { id }))
      }
      counts[role.category] = (counts[role.category] ?? 0) + 1
    }
  } else {
    counts = composition
  }

  const pool = eligibleCharacters(script, counts)
  return requiredGrants(pool, counts) ? counts : undefined
}

export type Status = 'active' | 'dead' | 'executed'
export type Seat = { id: string; status: Status; finalVote: boolean; hand: boolean }
export type Assignment = { role: string; team: Team; shownRole?: string }

export function availableShownRoles(
  script: Script,
  assignments: Record<string, Assignment>,
  id: string,
  role: Character,
): Character[] {
  if (!role.appearsAs) {
    return []
  }

  const inPlay = new Set([role.id])
  const shown = new Set<string>()
  for (const [player, assignment] of Object.entries(assignments)) {
    if (player === id) {
      continue
    }
    inPlay.add(assignment.role)
    if (assignment.shownRole) {
      shown.add(assignment.shownRole)
    }
  }

  const categoriesInPlay = new Set(script.characters.filter((item) => inPlay.has(item.id)).map((item) => item.category))
  return script.characters.filter((item) => {
    if (inPlay.has(item.id) || shown.has(item.id) || item.appearsAs || bagDisabled(item)) {
      return false
    }
    if (item.requiresCategory && !categoriesInPlay.has(item.requiresCategory)) {
      return false
    }
    return item.category === 'Town' || (role.appearsAs === 'Good' && item.category === 'Cursed')
  })
}

export type Vote = { voter: string; yes: boolean; finalVote: boolean; weight?: number }

export function tally(ballot: Ballot): number {
  return ballot.votes.reduce((total, vote) => total + (vote.yes ? (vote.weight ?? 1) : 0), 0)
}

export type Pointing = { voters: string[]; choices: Record<string, string> }
export interface Ballot {
  turnSeconds?: number
  deadline?: number
  hidden?: boolean
  accuser: string
  accused: string
  stage: 'accusation' | 'defence' | 'voting' | 'closed'
  threshold: number
  order: string[]
  votes: Vote[]
}
export interface Timer {
  duration: number
  remaining: number
  deadline: number | null
}
export interface Card {
  id: string
  from: string
  to: string
  text: string
  time: number
  choices: string[]
  kind?: CardKind
  codex?: Pick<KeeperView, 'assignments' | 'reminders'>
  answer?: string
}
export interface KeeperView {
  cards: Card[]
  firstActiveCard?: number
  suggestion?: string[]
  events: string[]
  ballots: Ballot[]
  assignments: Record<string, Assignment>
  reminders: Record<string, string[]>
  notes: string
  privateNote: string
  step: number
  completed: number[]
  canUndo: boolean
  history: string[]
}
export interface GameView {
  publicReminders?: Record<string, string[]>
  quickReplies?: string[]
  pointing?: Pointing
  members: Record<string, Person>
  keepers: string[]
  seats: Seat[]
  informed: string[]
  kicked: string[]
  spoiled: string[]
  locked: boolean
  script: Script
  phase: Phase
  round: number
  timer: Timer | null
  ballot: Ballot | null
  eligibleNominees?: string[]
  proposed: string | null
  executionVotes?: number
  revealed: Record<string, Assignment>
  winner: Team | null
  own?: Assignment
  keeper?: KeeperView
  spoilers?: Record<string, Assignment>
  card?: Card
}

export type { GameCommand } from './commands.ts'
