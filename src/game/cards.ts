import { randomUUID } from 'node:crypto'
import { t } from '../i18n.ts'
import { codexAcknowledgement, type Card, type GameCommand, type Person } from '../shared/protocol.ts'
import { canShareCodex } from '../shared/special.ts'
import { character } from './deal.ts'
import { check, inPlay, latestCard, member, seat, type Game } from './table.ts'

type CardCommand = Extract<GameCommand, { type: 'card' }>

function codexSnapshot(game: Game, preview: CardCommand['preview']): NonNullable<Card['codex']> {
  if (!preview) {
    return structuredClone({ assignments: game.assignments, reminders: game.reminders })
  }

  // The Keeper can deliberately show the wrong characters.
  const remaining = new Set(game.seats.map((seat) => seat.id))
  const snapshot: NonNullable<Card['codex']> = { assignments: {}, reminders: {} }

  for (const { id, role, team, shownRole, reminders } of preview) {
    check(remaining.delete(id), t('server.cards.duplicatePreview'))
    character(game.script, role)
    if (shownRole) {
      character(game.script, shownRole)
    }

    snapshot.assignments[id] = shownRole ? { role, team, shownRole } : { role, team }
    snapshot.reminders[id] = reminders
  }

  check(remaining.size === 0, t('server.cards.incompletePreview'))
  return snapshot
}

export function deliverCard(game: Game, card: Omit<Card, 'id' | 'time'>) {
  const previous = latestCard(game, card.to)
  if (previous) {
    delete previous.codex
  }

  game.firstActiveCard ??= game.cards.length
  game.cards.push({ ...card, id: randomUUID(), time: Date.now() })
}

export function sendCards(game: Game, from: string, command: CardCommand) {
  check(inPlay(game), t('server.cards.duringPlay'))
  const { recipients, kind, text, choices } = command
  if (kind === 'codex') {
    check(recipients.length === 1, t('server.cards.oneRecipient'))
    check(canShareCodex(game, recipients[0]), t('server.cards.nightOnly'))
    const pending = latestCard(game, recipients[0])?.codex
    check(!pending, t('server.cards.alreadyOpen'))
  }

  const players = Array.from(new Set(recipients), (id) => {
    seat(game, id)
    return member(game, id)
  })

  for (const player of players) {
    deliverCard(game, {
      from,
      to: player.id,
      text,
      choices,
      kind,
      codex: kind === 'codex' ? codexSnapshot(game, command.preview) : undefined,
    })
    game.history.push(t('server.history.received', { round: game.round, player: player.name, text }))
  }
}

export function answerCard(game: Game, actor: Person, command: Extract<GameCommand, { type: 'answer' }>) {
  check(inPlay(game), t('server.cards.noQuestion'))

  const card = latestCard(game, actor.id)
  check(card && card.id === command.cardId && !card.answer, t('server.cards.unavailable'))

  const { text } = command
  switch (card.kind) {
    case 'player': {
      const selected = seat(game, text)
      const player = member(game, text)
      card.answer = t('server.cards.player', { seat: game.seats.indexOf(selected) + 1, player: player.name })
      break
    }
    case 'character':
      card.answer = character(game.script, text).name
      break
    case 'codex':
      check(card.codex, t('server.cards.closed'))
      check(text === codexAcknowledgement, t('server.cards.acknowledge', { action: t('common.gotIt') }))
      delete card.codex
      card.answer = t('common.gotIt')
      break
    default:
      check(!card.choices.length || card.choices.includes(text), t('server.cards.invalidAnswer'))
      card.answer = text
  }

  game.history.push(
    t('server.history.answered', {
      player: actor.name,
      answer: card.answer,
    }),
  )
}

export function closeCodices(game: Game) {
  for (const card of game.cards) {
    delete card.codex
  }
}
