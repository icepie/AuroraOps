import type { AvatarDNA, AvatarOptions } from './types.js'
import { generateAvatar } from './avatar.js'
import { dnaFromSeed } from './random.js'

export type { AvatarDNA, AvatarOptions, LockKey, Locks, Mask } from './types.js'
export { generateAvatar } from './avatar.js'
export { dnaFromSeed, mutateDNA, randomSeed } from './random.js'
export { decodeDNA, encodeDNA } from './dna.js'
export { isAvatarDNA } from './validation.js'
export { accentColors, backgroundColors, bodyColors, colorNames, counts } from './palettes.js'

/** Create a deterministic SVG without a DOM, framework, network or browser storage. */
export function createAvatar(seed: string, options?: AvatarOptions): string {
  return generateAvatar(dnaFromSeed(seed), options)
}

/** Suitable for an img src in React, Vue, plain HTML and server-rendered pages. */
export function avatarDataUri(avatar: string | AvatarDNA, options?: AvatarOptions): string {
  const svg = typeof avatar === 'string' ? createAvatar(avatar, options) : generateAvatar(avatar, options)
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}
