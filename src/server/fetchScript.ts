import { constants as http } from 'node:http2'
import { lookup } from 'node:dns/promises'
import { request } from 'node:https'
import ipaddr from 'ipaddr.js'
import { t } from '../i18n.ts'
import { scriptLimit } from '../shared/protocol.ts'

const fetchTimeoutMs = 6000

export class ScriptLinkError extends Error {}

export async function fetchScript(source: string): Promise<unknown> {
  const url = URL.parse(source)
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password) {
    throw new ScriptLinkError(t('server.scripts.publicLink'))
  }

  const host = url.hostname.replace(/^\[|\]$/g, '')
  const addresses = await lookup(host, { all: true })
  if (!addresses.length || addresses.some(({ address }) => ipaddr.parse(address).range() !== 'unicast')) {
    throw new ScriptLinkError(t('server.scripts.publicHost'))
  }

  const first = addresses[0]
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        agent: false,
        family: first.family,
        // Avoid DNS rebinding.
        lookup: (_name, _opts, done) => done(null, first.address, first.family),
        signal: AbortSignal.timeout(fetchTimeoutMs),
        headers: { accept: 'application/json' },
      },
      (response) => {
        response.on('error', reject)
        if (response.statusCode !== http.HTTP_STATUS_OK) {
          response.destroy()
          return reject(new ScriptLinkError(t('server.scripts.directLink')))
        }

        let size = 0
        const parts: Buffer[] = []
        response.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > scriptLimit) {
            response.destroy(new ScriptLinkError(t('server.scripts.tooLarge')))
          } else {
            parts.push(chunk)
          }
        })

        response.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(parts).toString()))
          } catch {
            reject(new ScriptLinkError(t('server.scripts.invalidJson')))
          }
        })
      },
    )
    req.on('error', reject)
    req.end()
  })
}
