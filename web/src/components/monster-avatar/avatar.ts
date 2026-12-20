import type { AvatarDNA, AvatarOptions } from './types.js'
import { accentColors, backgroundColors, bodyColors } from './palettes.js'
import { assertAvatarDNA } from './validation.js'

const attributeEntities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

const bodyPaths = [
  // Classic soft bean
  'M59 214C39 191 39 105 67 63C88 31 170 27 194 65C219 104 218 189 192 215C164 242 84 241 59 214Z',
  // Chunky rounded square
  'M62 51H198Q218 51 218 72V211Q218 231 197 231H62Q42 231 42 210V72Q42 51 62 51Z',
  // Big round orb
  'M132 42C187 42 224 80 224 139C224 198 190 232 132 232C74 232 40 198 40 139C40 80 77 42 132 42Z',
  // Pointy droplet / triangle
  'M132 34C148 67 211 126 221 171C231 216 189 233 132 233C75 233 33 216 43 171C53 126 116 67 132 34Z',
  // Wide, low pancake
  'M41 94C61 66 198 67 220 96C239 122 228 190 199 213C169 237 88 236 57 212C27 189 21 121 41 94Z',
  // Tall skinny capsule
  'M96 37C119 23 165 27 184 47C209 74 201 199 180 224C160 247 105 245 84 221C62 196 58 74 96 37Z',
  // Puffy cloud creature
  'M71 82C58 53 99 38 122 57C137 29 181 37 185 67C220 52 239 91 216 114C244 137 223 177 201 180C215 216 177 239 151 219C128 249 89 232 90 207C54 222 28 189 48 163C16 143 34 100 71 104C58 97 61 88 71 82Z',
  // Angular gem / diamond
  'M132 37L212 87L224 174L178 229H83L39 174L52 86L132 37Z',
  // Asymmetric leaning blob
  'M82 48C120 24 194 48 207 89C218 123 225 203 186 225C149 246 61 232 47 195C35 162 42 73 82 48Z',
  // Wavy-bottom ghost
  'M132 40C184 40 217 74 217 129V222L191 204L166 225L139 204L111 226L84 204L49 224V129C49 75 81 40 132 40Z'
]

function eyes(i: number, accent: string) {
  const variants = [
    `<g class="pupils"><circle cx="100" cy="122" r="20" fill="#fff"/><circle cx="164" cy="122" r="20" fill="#fff"/><circle cx="105" cy="126" r="9"/><circle cx="169" cy="126" r="9"/></g>`,
    `<g class="pupils"><ellipse cx="98" cy="122" rx="15" ry="25" fill="#fff"/><ellipse cx="166" cy="122" rx="15" ry="25" fill="#fff"/><circle cx="98" cy="128" r="7"/><circle cx="166" cy="128" r="7"/></g>`,
    `<g class="pupils"><circle cx="132" cy="120" r="34" fill="#fff"/><circle cx="138" cy="126" r="15"/><circle cx="144" cy="119" r="5" fill="#fff"/></g>`,
    `<path d="M78 125Q100 99 122 125M143 125Q164 99 187 125" fill="none" stroke="#241b32" stroke-width="11" stroke-linecap="round"/>`,
    `<g fill="#241b32"><circle cx="98" cy="122" r="8"/><circle cx="165" cy="122" r="8"/></g>`,
    `<g><path d="M78 114L118 130M118 114L78 130M145 114L185 130M185 114L145 130" stroke="#241b32" stroke-width="8" stroke-linecap="round"/></g>`,
    `<g><ellipse cx="99" cy="123" rx="24" ry="13" fill="#fff"/><ellipse cx="165" cy="123" rx="24" ry="13" fill="#fff"/><circle cx="106" cy="123" r="8"/><circle cx="172" cy="123" r="8"/></g>`,
    `<g><circle cx="100" cy="120" r="21" fill="${accent}" stroke="#241b32" stroke-width="6"/><circle cx="164" cy="120" r="21" fill="${accent}" stroke="#241b32" stroke-width="6"/><circle cx="100" cy="120" r="7"/><circle cx="164" cy="120" r="7"/></g>`,
    `<g fill="#fff" stroke="#241b32" stroke-width="5"><path d="M77 128Q98 84 120 128Z"/><path d="M143 128Q165 84 188 128Z"/></g><g fill="#241b32"><circle cx="100" cy="119" r="6"/><circle cx="166" cy="119" r="6"/></g>`,
    `<g class="pupils"><circle cx="99" cy="122" r="19" fill="#fff"/><circle cx="165" cy="122" r="19" fill="#fff"/><path d="M99 111L105 122L99 133L93 122Z"/><path d="M165 111L171 122L165 133L159 122Z"/></g>`,
    `<path d="M78 121Q99 139 121 121M143 121Q165 139 187 121" fill="none" stroke="#241b32" stroke-width="9" stroke-linecap="round"/>`,
    `<g><circle cx="98" cy="122" r="23" fill="#241b32"/><circle cx="166" cy="122" r="23" fill="#241b32"/><circle cx="92" cy="114" r="7" fill="#fff"/><circle cx="160" cy="114" r="7" fill="#fff"/></g>`
  ]
  return `<g class="eyes">${variants[i % variants.length]}</g>`
}

function mouth(i: number, accent: string) {
  const v = [
    `<path d="M108 170Q132 188 157 170" fill="none" stroke="#241b32" stroke-width="8" stroke-linecap="round"/>`,
    `<ellipse cx="132" cy="174" rx="22" ry="28" fill="#241b32"/><ellipse cx="132" cy="186" rx="12" ry="8" fill="#ff799d"/>`,
    `<path d="M101 169Q132 202 164 169Z" fill="#fff" stroke="#241b32" stroke-width="7"/><path d="M132 174V190" stroke="#241b32" stroke-width="5"/>`,
    `<path d="M104 178Q132 153 160 178Q132 197 104 178Z" fill="#241b32"/><path d="M120 183Q132 177 144 183" stroke="#ff799d" stroke-width="8" stroke-linecap="round"/>`,
    `<path d="M104 178H160" stroke="#241b32" stroke-width="9" stroke-linecap="round"/>`,
    `<path d="M104 169Q132 189 160 169" fill="${accent}" stroke="#241b32" stroke-width="7"/><path d="M114 173L119 184M132 176V188M150 173L145 184" stroke="#241b32" stroke-width="4"/>`,
    `<path d="M106 176Q120 160 133 176Q146 160 160 176Q133 198 106 176Z" fill="#ff799d" stroke="#241b32" stroke-width="6"/>`,
    `<circle cx="132" cy="175" r="7" fill="#241b32"/>`,
    `<path d="M109 176Q132 160 156 176" fill="none" stroke="#241b32" stroke-width="8" stroke-linecap="round"/><path d="M124 176L128 188L138 176" fill="#fff"/>`,
    `<path d="M110 169L121 181L132 169L143 181L155 169" fill="none" stroke="#241b32" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>`
  ]
  return `<g class="mouth">${v[i % v.length]}</g>`
}

function attachment(i: number, primary: string, accent: string) {
  const v = [
    `<path d="M91 62Q67 10 110 42M167 55Q193 9 191 67" fill="${accent}" stroke="#241b32" stroke-width="8" stroke-linecap="round"/>`,
    `<path d="M103 50L128 8L149 52Z" fill="${accent}" stroke="#241b32" stroke-width="8" stroke-linejoin="round"/>`,
    `<path d="M91 58Q58 41 53 9Q99 8 114 50M160 51Q181 12 219 17Q209 54 178 69" fill="${primary}" stroke="#241b32" stroke-width="8"/>`,
    `<path d="M95 54C69 31 68 5 84 7C102 8 110 29 112 49M160 49C164 17 182 1 194 12C206 23 190 47 175 60" fill="none" stroke="#241b32" stroke-width="9" stroke-linecap="round"/>`,
    `<path d="M84 59L67 21L106 42L130 9L151 43L193 24L177 66Z" fill="#ffd166" stroke="#241b32" stroke-width="8" stroke-linejoin="round"/>`,
    `<path d="M93 49Q73 10 105 24L132 51L158 23Q190 10 172 55" fill="${accent}" stroke="#241b32" stroke-width="8"/>`,
    `<path d="M80 66Q47 34 64 20Q83 6 108 52M169 54Q192 8 211 25Q225 43 185 72" fill="${accent}" stroke="#241b32" stroke-width="8"/>`,
    `<path d="M92 58Q74 14 97 10Q121 6 127 52M146 52Q153 8 176 14Q199 21 174 61" fill="${primary}" stroke="#241b32" stroke-width="8"/>`,
    `<path d="M74 64Q50 37 67 24Q84 11 108 53M175 57Q196 17 214 31Q230 47 190 72" fill="#fff" stroke="#241b32" stroke-width="8"/><circle cx="67" cy="24" r="8" fill="${accent}"/><circle cx="214" cy="31" r="8" fill="${accent}"/>`,
    `<path d="M103 53Q91 21 111 17Q132 13 133 50Q142 15 162 22Q182 30 163 57" fill="${accent}" stroke="#241b32" stroke-width="8"/>`,
    `<path d="M89 61Q53 57 58 35Q64 14 111 50M168 53Q204 22 216 44Q227 68 181 72" fill="${primary}" stroke="#241b32" stroke-width="8"/>`,
    `<path d="M94 56Q76 24 94 14Q114 3 127 49M147 50Q154 9 177 13Q200 17 174 60" fill="none" stroke="#241b32" stroke-width="10" stroke-linecap="round"/><circle cx="94" cy="14" r="10" fill="${accent}"/><circle cx="177" cy="13" r="10" fill="${accent}"/>`
  ]
  return `<g class="attachment">${v[i % v.length]}</g>`
}

export function generateAvatar(dna: AvatarDNA, options: AvatarOptions = {}): string {
  assertAvatarDNA(dna)
  const size = options.size ?? 256
  if (!Number.isInteger(size) || size < 1 || size > 4096) throw new RangeError('Avatar size must be an integer between 1 and 4096')
  const label = (options.label ?? 'Monster avatar').replace(/[&<>"']/g, char => attributeEntities[char])
  const primary = bodyColors[dna.primaryColor]
  const accent = accentColors[dna.secondaryColor]
  const background = backgroundColors[dna.backgroundColor]
  const radius = dna.mask === 'circle' ? 128 : dna.mask === 'rounded' ? 34 : 0
  const bg = options.transparent ? '' : `<rect width="256" height="256" rx="${radius}" fill="${background}"/>`
  const transform = `translate(128 132) rotate(${dna.rotation}) scale(${dna.flip ? -1 : 1} 1) scale(${dna.scale / 100}) translate(-128 -132)`
  const style = options.interactive ? '<style>.monster-avatar .attachment{transform-box:fill-box;transform-origin:center bottom}.monster-avatar .eyes{transform-box:fill-box;transform-origin:center}.monster-avatar .critter:hover .attachment{animation:monster-wiggle .45s ease-in-out}.monster-avatar .critter:hover{transform-origin:center;filter:brightness(1.04)}@keyframes monster-wiggle{25%{transform:rotate(-4deg)}75%{transform:rotate(4deg)}}.monster-avatar .pupils{transform:translate(var(--look-x,0px),var(--look-y,0px))}@media(prefers-reduced-motion:reduce){.monster-avatar .attachment{animation:none!important}.monster-avatar .pupils{transform:none}}</style>' : ''
  return `<svg xmlns="http://www.w3.org/2000/svg" class="monster-avatar" width="${size}" height="${size}" viewBox="0 0 256 256" role="img" aria-label="${label}">${style}${bg}<g class="critter" transform="${transform}">${attachment(dna.attachment, primary, accent)}<path d="${bodyPaths[dna.body]}" fill="${primary}" stroke="#241b32" stroke-width="9" stroke-linejoin="round"/>${eyes(dna.eyes, accent)}${mouth(dna.mouth, accent)}<g fill="${accent}" opacity=".7"><circle cx="77" cy="158" r="6"/><circle cx="187" cy="163" r="5"/></g></g></svg>`
}

