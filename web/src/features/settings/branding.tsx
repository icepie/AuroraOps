import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { allowsCredentials, ApiError, createApiClient } from '../../api/client';

export type Branding = { name: string; logoUrl: string; iconUrl: string; version: string };
export type BrandingDraft = { name: string; logo?: File; icon?: File; resetLogo?: boolean; resetIcon?: boolean };
export type AssetKind = 'logo' | 'icon';

export const brandDefaults: Branding = {
  name: 'AuroraOps',
  logoUrl: '/assets/auroraops-mark.svg',
  iconUrl: '/favicon.ico',
  version: 'default',
};
export const brandingKey = ['site-branding'] as const;
export const maxAssetBytes = 2 * 1024 * 1024;
export const maxAssetDimension = { logo: 1024, icon: 512 } as const;
export const assetMimeTypes = ['image/png', 'image/jpeg'];

function safeAssetURL(value: unknown, kind: AssetKind) {
  const fallback = kind === 'logo' ? brandDefaults.logoUrl : brandDefaults.iconUrl;
  return typeof value === 'string' &&
    (value === fallback || new RegExp('^/admin/site/branding/' + kind + '\\?v=[a-zA-Z0-9_-]{1,128}$').test(value))
    ? value : fallback;
}

export function validBrandName(value: string): boolean {
  const name = value.trim();
  return !!name && [...name].length <= 80 && ![...name].some((char) => {
    const code = char.charCodeAt(0);
    return code < 32 || (code >= 127 && code <= 159);
  });
}

export function parseBranding(value: unknown): Branding {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiError(0, '品牌配置异常，请刷新重试。');
  }
  const source = value as Record<string, unknown>;
  const name = typeof source.name === 'string' ? source.name.trim() : '';
  return {
    name: validBrandName(name) ? name : brandDefaults.name,
    logoUrl: safeAssetURL(source.logoUrl, 'logo'),
    iconUrl: safeAssetURL(source.iconUrl, 'icon'),
    version: typeof source.version === 'string' ? source.version : brandDefaults.version,
  };
}

export function useBrandingQuery() {
  return useQuery({
    queryKey: brandingKey,
    queryFn: async ({ signal }) => parseBranding(await createApiClient(window.location.href)('/site/branding', { signal })),
    staleTime: 60_000,
    retry: false,
  });
}

export function useBranding(): Branding {
  return useBrandingQuery().data ?? brandDefaults;
}

export function BrandingDocument() {
  const { name, iconUrl } = useBranding();
  useEffect(() => {
    document.title = `${name} · 运维控制台`;
    const icons = [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')];
    if (!icons.length) {
      const icon = document.createElement('link');
      icon.rel = 'icon';
      icon.href = iconUrl;
      document.head.appendChild(icon);
      return;
    }
    /* Without an uploaded brand icon, keep the document's own (cache-busted)
     * links: favicon.ico?v=... plus the SVG mark with its type intact. Only a
     * custom uploaded icon overrides every link. */
    if (iconUrl === brandDefaults.iconUrl) return;
    for (const icon of icons) {
      icon.removeAttribute('type');
      icon.href = iconUrl;
    }
  }, [name, iconUrl]);
  return null;
}

export function clientFileError(file: Pick<File, 'size' | 'type'>, kind: AssetKind, size?: { width: number; height: number }) {
  if (!assetMimeTypes.includes(file.type)) return '请选择 PNG 或 JPEG 图片。';
  if (file.size === 0 || file.size > maxAssetBytes) return '图片不能为空，且大小不能超过 2 MB。';
  const bound = maxAssetDimension[kind];
  if (size && (size.width < 1 || size.height < 1 || size.width > bound || size.height > bound)) {
    return `图片尺寸不能超过 ${bound}×${bound} 像素。`;
  }
  return '';
}

export async function checkImage(file: File, kind: AssetKind) {
  const basicError = clientFileError(file, kind);
  if (basicError) return basicError;
  const url = URL.createObjectURL(file);
  try {
    const dimensions = await new Promise<{ width: number; height: number }>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = reject;
      image.src = url;
    });
    return clientFileError(file, kind, dimensions);
  } catch {
    return '图片无法读取，请更换其他图片。';
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function brandingFormData(draft: BrandingDraft): FormData {
  const name = draft.name.trim();
  if (!validBrandName(name)) throw new ApiError(0, '请输入 1–80 个字符的软件名称，不要包含不可见字符。');
  const body = new FormData();
  body.set('name', name);
  for (const [key, file, reset] of [
    ['logo', draft.logo, draft.resetLogo],
    ['icon', draft.icon, draft.resetIcon],
  ] as const) {
    if (file && reset) throw new ApiError(0, '请先撤销恢复默认，再上传新图片。');
    if (file) {
      const error = clientFileError(file, key);
      if (error) throw new ApiError(0, error);
      body.set(key, file);
    }
    if (reset) body.set(key === 'logo' ? 'resetLogo' : 'resetIcon', 'true');
  }
  return body;
}

export async function saveBranding(token: string, draft: BrandingDraft): Promise<Branding> {
  const page = new URL(window.location.href);
  if (!allowsCredentials(page)) throw new ApiError(0, '请通过 HTTPS 或本机地址访问后再保存。');
  const body = brandingFormData(draft);
  let response: Response;
  try {
    response = await fetch(new URL('/admin/settings/branding', page), {
      method: 'POST',
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      body,
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
    });
  } catch {
    throw new ApiError(0, '网络连接失败，未保存更改，请重试。');
  }
  if (response.status === 401) throw new ApiError(401, '登录已过期，请重新登录。');
  if (response.status === 403) throw new ApiError(403, '仅超级管理员可修改品牌设置。');
  let payload: { code?: number; message?: string; data?: unknown };
  try {
    payload = await response.json();
  } catch {
    throw new ApiError(response.status, '保存结果无法确认，请刷新页面查看。');
  }
  if (!response.ok || payload?.code !== 0) {
    throw new ApiError(payload?.code || response.status, typeof payload?.message === 'string' ? payload.message : '保存失败，请稍后重试。');
  }
  return parseBranding(payload.data);
}
