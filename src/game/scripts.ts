import { readFileSync } from 'node:fs'
import { maxPlayers, type Script } from '../shared/protocol.ts'
import { resolveScript } from '../shared/script.ts'

const source = new URL('../../scripts/the-wild-hunt.json', import.meta.url)
export const builtin = resolveScript(JSON.parse(readFileSync(source, 'utf8')))

export function loadScript(input: unknown) {
  return resolveScript(input, builtin.characters)
}

export function loadStoredScript(script: Script) {
  const compositions = Object.fromEntries(
    Object.entries(script.compositions).filter(([count]) => Number(count) <= maxPlayers),
  )
  return loadScript({ ...script, compositions })
}
