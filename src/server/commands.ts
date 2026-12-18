import { apply, changeScript } from '../game/index.ts'
import { t } from '../i18n.ts'
import { check } from './check.ts'
import { parseScript } from './scripts.ts'
import type { Peer, Table } from './tables.ts'

export type TableCommand = {
  match: string
  revision: number
} & ({ kind: 'game'; command: { type: string } } | { kind: 'script'; script: unknown })

export function prepareChange(
  table: Pick<Table, 'game' | 'match'>,
  peer: Pick<Peer, 'revision' | 'handRevision'>,
  id: string,
  message: TableCommand,
) {
  check(message.match === table.match, t('server.request.differentGame'))
  const action = message.kind === 'game' ? message.command?.type : undefined
  const handAction = action === 'toggleHand' || action === 'countHand' || action === 'hand'
  const recentHandAction =
    handAction &&
    Number.isSafeInteger(message.revision) &&
    peer.handRevision !== undefined &&
    peer.revision !== undefined &&
    message.revision >= peer.handRevision &&
    message.revision <= peer.revision
  check(message.revision === peer.revision || recentHandAction, t('server.request.stale'))

  const game = structuredClone(table.game)
  try {
    if (message.kind === 'script') {
      changeScript(game, id, parseScript(message.script))
    } else if (message.kind === 'game') {
      apply(game, id, message.command)
    } else {
      check(false, t('server.request.unknownCommand'))
    }
  } catch (error) {
    if (error instanceof Error && error.constructor === Error && !('code' in error)) {
      check(false, error.message)
    }
    throw error
  }

  return {
    game,
    handAction,
    firstNewCard: action === 'card' ? table.game.cards.length : undefined,
    announcement: action === 'announce' || action === 'closePointing' ? game.events.at(-1) : undefined,
  }
}
