import { useQuery } from '@tanstack/react-query';
import { createApiClient } from '../../api/client';

export const loginLayouts = ['dual', 'single'] as const;
export type LoginLayout = (typeof loginLayouts)[number];
export type LoginAppearance = {
  layout: LoginLayout;
  copyright: string;
};

export const defaultLoginAppearance: LoginAppearance = {
  layout: 'dual',
  copyright: '© AuroraOps',
};
export const appearanceKey = ['login-appearance'] as const;

export function validCopyright(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    [...value].length <= 120 &&
    !/[\u0000-\u001f\u007f-\u009f]/.test(value)
  );
}

export function parseLoginAppearance(value: unknown): LoginAppearance {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ...defaultLoginAppearance };
  }
  const fields = value as Partial<Record<keyof LoginAppearance, unknown>>;
  const layout =
    loginLayouts.find((key) => key === fields.layout) ?? defaultLoginAppearance.layout;
  return {
    layout,
    copyright: validCopyright(fields.copyright)
      ? fields.copyright
      : defaultLoginAppearance.copyright,
  };
}

export function useLoginAppearanceQuery() {
  return useQuery({
    queryKey: appearanceKey,
    queryFn: async ({ signal }) =>
      parseLoginAppearance(
        await createApiClient(window.location.href)('/site/appearance', { signal }),
      ),
    staleTime: 60_000,
    retry: false,
  });
}

export async function saveLoginAppearance(token: string, value: LoginAppearance) {
  const request = createApiClient(window.location.href);
  const cleaned = parseLoginAppearance(value);
  return parseLoginAppearance(
    await request('/settings/appearance', {
      token,
      method: 'POST',
      body: {
        layout: cleaned.layout,
        background: 'neutral',
        backgroundColor: '',
        copyright: cleaned.copyright,
      },
    }),
  );
}
