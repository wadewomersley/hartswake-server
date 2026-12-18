import { z } from 'zod'
import {
  cardKinds,
  maxCardChoices,
  maxChoiceLength,
  maxGameTextLength,
  maxNoteLength,
  maxPlayers,
  maxReminderLength,
  maxRemindersPerPlayer,
  maxScriptTitleLength,
  maxTimerSeconds,
  reminderSeparator,
} from './protocol.ts'

const maxIdLength = 128
const maxVoteTurnSeconds = 30
const id = z.string().min(1).max(maxIdLength)
const text = z.string().trim().min(1).max(maxGameTextLength)
const maxLabelledReminderLength = maxScriptTitleLength + reminderSeparator.length + maxReminderLength
const reminder = z
  .string()
  .trim()
  .min(1)
  .max(maxLabelledReminderLength)
  .refine((text) => text.length <= maxReminderLength || text.includes(reminderSeparator))
const option = z.string().trim().min(1).max(maxChoiceLength)
const index = z.int().nonnegative()
const team = z.enum(['Town', 'Hunt'])
const value = z.boolean()

const previewSeat = z.strictObject({
  id,
  role: id,
  team,
  shownRole: id.optional(),
  reminders: z.array(reminder).max(maxRemindersPerPlayer),
})

const actionsWithoutPayload = z.enum([
  'sit',
  'stand',
  'toggleHand',
  'shuffle',
  'suggest',
  'undo',
  'end',
  'rematch',
  'closeVote',
  'cancelVote',
  'defence',
  'cancelPointing',
  'closePointing',
])

export const gameCommand = z.discriminatedUnion('type', [
  z.object({ type: actionsWithoutPayload }),
  z.object({ type: z.literal('advance'), execute: id.optional() }),
  z.object({
    type: z.literal('ability'),
    role: id,
    index,
    voters: z.array(id).min(1).max(maxPlayers).optional(),
  }),
  z.object({ type: z.literal('point'), id }),
  z.object({ type: z.literal('startVote'), turnSeconds: z.int().min(0).max(maxVoteTurnSeconds).optional() }),
  z.object({ type: z.literal('secretVote'), value }),
  z.object({ type: z.literal('move'), id, index }),
  z.object({ type: z.literal('nominate'), id, nominator: id.optional() }),
  z.object({ type: z.enum(['kick', 'countHand']), id }),
  z.object({ type: z.enum(['lock', 'hand']), value }),
  z.object({ type: z.enum(['keeper', 'inform']), id, value }),
  z.object({ type: z.literal('replace'), id, replacement: id }),

  z.object({ type: z.literal('deal'), roles: z.array(id).max(maxPlayers).optional(), random: z.boolean() }),
  z.object({ type: z.literal('assign'), id, role: id, team, shownRole: id.optional() }),
  z.object({
    type: z.literal('status'),
    id,
    status: z.enum(['active', 'dead', 'executed']),
    finalVote: z.boolean(),
  }),
  z.object({ type: z.literal('reminders'), id, reminders: z.array(reminder).max(maxRemindersPerPlayer) }),
  z.object({ type: z.literal('note'), text: z.string().max(maxNoteLength), personal: z.boolean() }),

  z.object({ type: z.literal('nightStep'), index, completed: z.boolean().optional() }),
  z
    .strictObject({
      type: z.literal('card'),
      kind: z.enum(cardKinds).optional(),
      recipients: z.array(id).min(1).max(maxPlayers),
      text,
      choices: z.array(option).max(maxCardChoices),
      preview: z.array(previewSeat).min(1).max(maxPlayers).optional(),
    })
    .refine((card) => !card.kind || card.choices.length === 0)
    .refine((card) => !card.preview || card.kind === 'codex'),
  z.object({ type: z.literal('answer'), cardId: id, text }),
  z.object({ type: z.literal('announce'), text }),

  z.object({
    type: z.literal('timer'),
    action: z.enum(['start', 'adjust', 'pause', 'resume', 'reset', 'cancel']),
    seconds: z.int().min(-maxTimerSeconds).max(maxTimerSeconds).optional(),
  }),
  z.object({
    type: z.literal('vote'),
    yes: z.boolean(),
    id: id.optional(),
    currentOnly: z.boolean().optional(),
  }),
  z.object({ type: z.literal('reveal'), ids: z.array(id).min(1).max(maxPlayers) }),
  z.object({ type: z.literal('finish'), winner: team }),
])

export type GameCommand = z.infer<typeof gameCommand>

const uuid = z.string().uuid()
export const openRooms = ['Pub', 'Village Hall', 'Orchard', 'Mill'] as const
const maxCiphertextLength = 12_288
const encodedBoxKeyLength = 1624
const encodedSigningKeyLength = 88
const ciphertext = z.string().min(1).max(maxCiphertextLength)
export const mediaCommand = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('keys'),
    box: z.base64().length(encodedBoxKeyLength),
    signing: z.base64().length(encodedSigningKeyLength),
  }),
  z.object({ type: z.enum(['sealed', 'direct']), to: uuid, data: ciphertext }),
  z.object({ type: z.literal('eyes'), mode: z.enum(['closed', 'peek', 'open']) }),
  z.object({ type: z.literal('spectator'), room: uuid, to: uuid, data: ciphertext }),
  z.object({ type: z.literal('joinRoom'), name: z.enum(openRooms) }),
  z.object({ type: z.literal('voice'), room: uuid }),
  z.object({ type: z.enum(['depart', 'recall']) }),
  z.object({ type: z.enum(['knock', 'invite', 'accept', 'decline']), to: uuid }),
])

export type MediaCmd = z.infer<typeof mediaCommand>
