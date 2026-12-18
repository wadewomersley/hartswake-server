export const avatars = ['stag', 'owl', 'leaf', 'moon', 'bird', 'star', 'tree', 'sun'] as const

export const usernamePattern = /^[a-zA-Z0-9_\-]+$/
export const usernameLength = { min: 3, max: 30 }
export const passwordLength = { min: 12, max: 256 }
export const maxNameLength = 32
export const maxPronounsLength = 30
