import { t } from '../i18n.ts'
import { loadScript } from '../game/scripts.ts'
import { scriptLimit } from '../shared/protocol.ts'
import { check } from './check.ts'

const maxScriptErrorLength = 180

export function parseScript(input: unknown) {
  try {
    const script = loadScript(input)
    if (Buffer.byteLength(JSON.stringify(script)) > scriptLimit) {
      throw Error(t('server.scripts.sizeLimit'))
    }
    return script
  } catch (error) {
    check(
      false,
      error instanceof Error ? error.message.slice(0, maxScriptErrorLength) : t('server.scripts.invalidScript'),
    )
  }
}
