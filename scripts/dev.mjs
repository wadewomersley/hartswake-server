import { randomBytes } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { setupCode } from '../src/server/codes.mjs'
import messages from '../src/locales/en/server.json' with { type: 'json' }

const secretBytes = 32

if (!existsSync('.env.dev')) {
  const setup = setupCode()
  const secret = randomBytes(secretBytes).toString('hex')
  writeFileSync('.env.dev', `DEV_SETUP_CODE=${setup}\nDEV_LIVEKIT_SECRET=${secret}\n`, {
    flag: 'wx',
    mode: 0o600,
  })
}

console.log(messages.startup.firstRegistration)
