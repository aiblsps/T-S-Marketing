export const LOGIN_ID_REGEX = /^[a-z0-9_.-]{2,64}$/;

export function normalizeLoginId(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidLoginId(normalizedId: string): boolean {
  return LOGIN_ID_REGEX.test(normalizedId);
}
