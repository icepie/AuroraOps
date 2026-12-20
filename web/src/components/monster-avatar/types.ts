export type Mask = 'square' | 'rounded' | 'circle'

export interface AvatarDNA {
  seed: string
  body: number
  eyes: number
  mouth: number
  attachment: number
  primaryColor: number
  secondaryColor: number
  backgroundColor: number
  flip: boolean
  rotation: number
  scale: number
  mask: Mask
}

export type LockKey = 'body' | 'eyes' | 'mouth' | 'attachment' | 'colors'
export type Locks = Record<LockKey, boolean>

export interface AvatarOptions {
  size?: number
  transparent?: boolean
  /** Opt in to hover and pointer effects; embedded avatars are static by default. */
  interactive?: boolean
  label?: string
}
