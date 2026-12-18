import { z } from 'zod'
import { t } from '../i18n.ts'
import { reminderLabel, reminderOptions } from './special.ts'
import {
  cardKinds,
  categories,
  defaultNightInstruction,
  maxPlayers,
  maxReminderLength,
  maxScriptTitleLength,
  scriptLimit,
  type Character,
  type Script,
} from './protocol.ts'

export const maxScriptIdLength = 64
export const maxScriptCharacters = 100
export const maxNightSteps = 200
const minScriptCharacters = 5
const maxDetailLength = 1600
const maxModifierLength = 100
const maxRoleReminders = 20
const maxRoleFeatures = 40
const maxRules = 60
const maxInteractions = 100

const identifier = z
  .string()
  .max(maxScriptIdLength)
  .regex(/^[a-z][a-z0-9-]*$/, t('common.validation.identifier'))
const title = z.string().trim().min(1).max(maxScriptTitleLength)
const reminder = z.string().trim().min(1).max(maxReminderLength)
const detail = z.string().trim().min(1).max(maxDetailLength)
export const artwork = z
  .string()
  .max(scriptLimit)
  .regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/, t('common.validation.artwork'))
const category = z.enum([...categories, 'Rider', 'Crown']).transform((value) => {
  if (value === 'Rider') {
    return 'Hellspawn'
  }
  if (value === 'Crown') {
    return 'Archfiend'
  }
  return value
})

const timing = z.enum(['pregame', 'day', 'night', 'firstNight', 'firstDay', 'otherNight', 'otherDay'])
const scope = z.enum([...categories, 'dead'])
const modifiers = {
  time: timing.optional(),
  global: scope.optional(),
  value: z.union([z.number(), z.string().trim().min(1).max(maxModifierLength)]).optional(),
}

export const special = z
  .discriminatedUnion('type', [
    z.strictObject({
      type: z.literal('selection'),
      name: z.enum(['bag-disabled', 'bag-duplicate', 'good-duplicate', 'evil-duplicate']),
      ...modifiers,
    }),
    z.strictObject({
      type: z.literal('ability'),
      name: z.enum(['pointing', 'ghost-votes', 'distribute-roles']),
      ...modifiers,
    }),
    z.strictObject({ type: z.literal('player'), name: z.literal('open-eyes'), ...modifiers }),
    z.strictObject({ type: z.literal('signal'), name: z.enum(['card', 'player', 'codex']), ...modifiers }),
    z.strictObject({ type: z.literal('vote'), name: z.enum(['hidden', 'multiplier']), ...modifiers }),
    z.strictObject({ type: z.literal('reveal'), name: z.literal('replace-character'), ...modifiers }),
    z.strictObject({ type: z.literal('reminder'), name: z.literal('public'), ...modifiers }),
  ])
  .refine((effect) => {
    if (effect.global && effect.type !== 'ability' && effect.type !== 'signal') {
      return false
    }
    if (effect.time && !['ability', 'signal', 'player'].includes(effect.type)) {
      return false
    }
    if (effect.type === 'player' && effect.time && !['night', 'firstNight', 'otherNight'].includes(effect.time)) {
      return false
    }
    if (effect.name === 'multiplier') {
      return typeof effect.value === 'number'
    }
    if (effect.name === 'card' || effect.name === 'player') {
      return typeof effect.value === 'string'
    }
    return effect.value === undefined
  }, t('common.validation.feature'))

export type Special = z.infer<typeof special>

const character = z.strictObject({
  id: identifier,
  name: title,
  category,
  ability: detail,
  reminders: z.array(reminder).max(maxRoleReminders).default([]),
  remindersGlobal: z.array(reminder).max(maxRoleReminders).optional(),
  special: z.array(special).max(maxRoleFeatures).optional(),
  guidance: detail.default(t('common.validation.guidance')),
  symbol: identifier.default('star'),
  icon: artwork.optional(),
  requiresCategory: category.optional(),
  appearsAs: z.enum(['Town', 'Good']).optional(),
  extraCursed: z.int().min(1).max(2).optional(),
})
const step = z.strictObject({
  role: identifier.optional(),
  kind: z.enum(cardKinds).optional(),
  name: title,
  description: detail.optional(),
  instruction: detail.default(defaultNightInstruction),
})
const composition = z.union([
  z.partialRecord(z.enum(categories), z.int().min(0).max(maxPlayers)),
  z.array(identifier).max(maxPlayers),
])
const inputSchema = z.strictObject({
  schemaVersion: z.literal(1),
  id: identifier,
  name: title,
  author: title,
  description: detail.optional(),
  background: artwork.optional(),
  nightBackground: artwork.optional(),
  characters: z
    .array(z.union([identifier, character]))
    .min(minScriptCharacters)
    .max(maxScriptCharacters),
  firstNight: z.array(step).max(maxNightSteps),
  otherNights: z.array(step).max(maxNightSteps),
  rules: z.array(detail).max(maxRules).optional(),
  interactions: z.array(detail).max(maxInteractions).optional(),
  compositions: z.record(z.string().regex(/^(?:[5-9]|1[0-5])$/), composition).default({}),
})

function lookupCharacter(id: string, library: Character[]) {
  const character = library.find((item) => item.id === id)
  if (character || (id !== 'crown' && id !== 'veyr')) {
    return character
  }

  const strigoi = library.find((item) => item.id === 'strigoi')
  if (strigoi) {
    return { ...strigoi, id }
  }
}

export function resolveScript(input: unknown, library: Character[] = []): Script {
  const parsed = inputSchema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const path = issue.path.join('.') || t('common.validation.root')
    throw new Error(t('common.validation.invalidScript', { path, message: issue.message }))
  }

  const script = parsed.data
  const ids = new Set<string>()
  const tokens = new Set<string>()

  const characters = script.characters.map((entry) => {
    const role = typeof entry === 'string' ? lookupCharacter(entry, library) : entry
    if (!role) {
      throw new Error(t('common.validation.unknownCharacter', { id: entry }))
    }
    if (ids.has(role.id)) {
      throw new Error(t('common.validation.duplicate', { id: role.id }))
    }
    if (role.appearsAs && role.category !== 'Cursed' && role.category !== 'Hellspawn') {
      throw new Error(t('common.validation.appearsAs', { id: role.id }))
    }
    if (role.extraCursed && role.category !== 'Hellspawn') {
      throw new Error(t('common.validation.extraCursed', { id: role.id }))
    }

    const labels = reminderOptions(role)
    for (const label of labels) {
      const token = reminderLabel(role, label)
      if (tokens.has(token)) {
        throw new Error(t('common.validation.ambiguous', { token }))
      }
      tokens.add(token)
    }

    for (const effect of role.special ?? []) {
      if (effect.name === 'replace-character' && !role.remindersGlobal?.length) {
        throw new Error(t('common.validation.revealReminder', { role: role.name }))
      }
      if (effect.name === 'multiplier' && !labels.length) {
        throw new Error(t('common.validation.voteReminder', { role: role.name }))
      }
    }

    ids.add(role.id)
    return role
  })

  for (const step of [...script.firstNight, ...script.otherNights]) {
    if (step.role && !ids.has(step.role)) {
      throw new Error(t('common.validation.nightRole', { id: step.role }))
    }
  }

  for (const [count, roles] of Object.entries(script.compositions)) {
    const playerCount = Number(count)
    const valid = Array.isArray(roles)
      ? roles.length === playerCount && roles.every((id) => ids.has(id))
      : Object.values(roles).reduce((sum, amount) => sum + amount, 0) === playerCount

    if (!valid) {
      throw new Error(t('common.validation.composition', { count: playerCount }))
    }
  }

  return { ...script, characters }
}
