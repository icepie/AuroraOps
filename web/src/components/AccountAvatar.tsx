import { useState } from 'react';

const palettes = [
  ['#dbeafe', '#1e40af', '#60a5fa'],
  ['#dcfce7', '#166534', '#4ade80'],
  ['#f3e8ff', '#6b21a8', '#c084fc'],
  ['#ffedd5', '#9a3412', '#fb923c'],
  ['#fce7f3', '#9d174d', '#f472b6'],
  ['#ccfbf1', '#115e59', '#2dd4bf'],
] as const;

// Exact WMS FNV-1a seed convention. It selects artwork, not an identity or credential.
export function wmsAvatarSeed(memberID: number) {
  const source = `yijiang-wms-avatar-v1:${memberID}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < source.length; i++) {
    hash = Math.imul(hash ^ source.charCodeAt(i), 0x01000193) >>> 0;
  }
  return (hash % 100000000) + 1;
}

function FallbackAvatar({ memberID }: { memberID: number }) {
  const seed = wmsAvatarSeed(memberID);
  const [base, ink, accent] = palettes[seed % palettes.length];
  const tilt = (Math.floor(seed / palettes.length) % 3 - 1) * 8;
  const round = 8 + (Math.floor(seed / 1000) % 7);
  const eyes = 4 + (Math.floor(seed / 100) % 4);
  return (
    <svg viewBox="0 0 40 40" focusable="false" data-generated-avatar="wms-v1">
      <path fill={base} d="M0 0h40v40H0z" />
      <g transform={`rotate(${tilt} 20 20)`}>
        <rect x="7" y="8" width="26" height="25" rx={round} fill={accent} />
        <circle cx={20 - eyes} cy="18" r="2" fill={ink} />
        <circle cx={20 + eyes} cy="18" r="2" fill={ink} />
        <path d="M15 24q5 6 10 0" fill="none" stroke={ink} strokeWidth="2" strokeLinecap="round" />
      </g>
    </svg>
  );
}

export function uploadedAvatarSource(avatar: string | undefined) {
  const value = avatar?.trim();
  if (!value || /[\\\s\x00-\x1f]/.test(value)) return undefined;
  if (value.startsWith('/') && !value.startsWith('//')) return value;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function UploadedAvatar({ src, memberID }: { src: string; memberID: number }) {
  const [failed, setFailed] = useState(false);
  return failed ? <FallbackAvatar memberID={memberID} /> : (
    <img src={src} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
  );
}

export function AccountAvatar({ memberID, avatar }: { memberID: number; avatar?: string }) {
  const src = uploadedAvatarSource(avatar);
  return (
    <span className="user-avatar" aria-hidden="true">
      {src ? <UploadedAvatar key={src} src={src} memberID={memberID} /> : <FallbackAvatar memberID={memberID} />}
    </span>
  );
}
