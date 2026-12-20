import type { AvatarDNA, Locks } from './types.js'
import { adjectives, nouns } from './words.js'
import { counts } from './palettes.js'

export function hashSeed(seed: string) {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

export function rng(seed: number) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function randomSeed() {
  const bytes = new Uint32Array(3)
  crypto.getRandomValues(bytes)
  return `${adjectives[bytes[0] % adjectives.length]}-${nouns[bytes[1] % nouns.length]}-${100 + (bytes[2] % 900)}`
}

export function dnaFromSeed(seed: string): AvatarDNA {
  const next = rng(hashSeed(seed))
  return {
    seed, body: Math.floor(next() * counts.body), eyes: Math.floor(next() * counts.eyes),
    mouth: Math.floor(next() * counts.mouth), attachment: Math.floor(next() * counts.attachment),
    primaryColor: Math.floor(next() * counts.colors), secondaryColor: Math.floor(next() * counts.colors),
    backgroundColor: Math.floor(next() * counts.colors), flip: next() > .75,
    rotation: Math.round((next() - .5) * 14), scale: 100, mask: 'rounded'
  }
}

export function mutateDNA(dna: AvatarDNA, locks: Locks): AvatarDNA {
  const next = rng(hashSeed(`${dna.seed}-${Date.now()}-${Math.random()}`))
  const varied = (old: number, max: number) => {
    let value = Math.floor(next() * max)
    if (value === old) value = (value + 1) % max
    return value
  }
  return {
    ...dna,
    body: locks.body ? dna.body : varied(dna.body, counts.body),
    eyes: locks.eyes ? dna.eyes : varied(dna.eyes, counts.eyes),
    mouth: locks.mouth ? dna.mouth : varied(dna.mouth, counts.mouth),
    attachment: locks.attachment ? dna.attachment : varied(dna.attachment, counts.attachment),
    primaryColor: locks.colors ? dna.primaryColor : varied(dna.primaryColor, counts.colors),
    secondaryColor: locks.colors ? dna.secondaryColor : varied(dna.secondaryColor, counts.colors),
    backgroundColor: locks.colors ? dna.backgroundColor : varied(dna.backgroundColor, counts.colors)
  }
}
