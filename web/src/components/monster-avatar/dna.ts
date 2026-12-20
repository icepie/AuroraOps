import type { AvatarDNA } from './types.js'
import { assertAvatarDNA, isAvatarDNA } from './validation.js'

/** Versioned, complete configuration; unlike a seed it preserves edited poses. */
export function encodeDNA(dna: AvatarDNA): string {
  assertAvatarDNA(dna)
  return JSON.stringify({ version: 1, dna })
}

export function decodeDNA(code: string): AvatarDNA | null {
  try {
    const value: unknown = JSON.parse(code)
    if (!value || typeof value !== 'object' || !('version' in value) || value.version !== 1 || !('dna' in value) || !isAvatarDNA(value.dna)) return null
    return value.dna
  } catch {
    return null
  }
}
