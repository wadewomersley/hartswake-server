import { constants as http } from 'node:http2'

export function check(
  condition: unknown,
  message: string,
  statusCode = http.HTTP_STATUS_BAD_REQUEST,
): asserts condition {
  if (!condition) {
    throw Object.assign(new Error(message), { statusCode, safe: true })
  }
}
