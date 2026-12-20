import { useMemo, useState } from 'react';
import { avatarDataUri } from './monster-avatar/index';

export function accountAvatarSeed(memberID: number) {
  const normalized = Number.isFinite(memberID) ? Math.trunc(memberID) : 0;
  return `auroraops:member:${normalized}`;
}

export function generatedAvatarDataUri(memberID: number) {
  return avatarDataUri(accountAvatarSeed(memberID));
}

function FallbackAvatar({ memberID }: { memberID: number }) {
  const src = useMemo(() => generatedAvatarDataUri(memberID), [memberID]);
  return (
    <img
      src={src}
      alt=""
      decoding="async"
      data-generated-avatar="monster-avatar"
    />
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
