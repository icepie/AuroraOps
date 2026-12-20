import type { AvatarDNA } from './types.js'
import { counts } from './palettes.js'

const indices = [
  ['body', counts.body],
  ['eyes', counts.eyes],
  ['mouth', counts.mouth],
  ['attachment', counts.attachment],
  ['primaryColor', counts.colors],
  ['secondaryColor', counts.colors],
  ['backgroundColor', counts.colors],
] as const

export function isAvatarDNA(value: unknown): value is AvatarDNA {
  if (!value || typeof value !== 'object') return false
  const dna = value as Record<string, unknown>
  if (typeof dna.seed !== 'string' || typeof dna.flip !== 'boolean') return false
  if (dna.mask !== 'square' && dna.mask !== 'rounded' && dna.mask !== 'circle') return false
  if (typeof dna.rotation !== 'number' || !Number.isFinite(dna.rotation) || Math.abs(dna.rotation) > 180) return false
  if (typeof dna.scale !== 'number' || !Number.isFinite(dna.scale) || dna.scale <= 0 || dna.scale > 200) return false
  return indices.every(([key, limit]) => {
    const index = dna[key]
    return typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < limit
  })
}

export function assertAvatarDNA(value: unknown): asserts value is AvatarDNA {
  if (!isAvatarDNA(value)) throw new TypeError('Invalid monster avatar DNA')
}
