import { randomInt } from 'node:crypto'

const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
const setupLength = 12
const recoveryLength = 16

function randomCode(length) {
  return Array.from({ length }, () => alphabet[randomInt(alphabet.length)]).join('')
}

export const setupCode = () => randomCode(setupLength)
export const recoveryCode = () => randomCode(recoveryLength)
