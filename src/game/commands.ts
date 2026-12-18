import { t } from '../i18n.ts'
import { gameCommand, type GameCommand } from '../shared/commands.ts'

export function parseCommand(input: unknown): GameCommand {
  const result = gameCommand.safeParse(input)
  if (!result.success) {
    throw new Error(t('server.request.invalidAction'))
  }
  return result.data
}
