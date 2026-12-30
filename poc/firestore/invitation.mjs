// Isolated family invitation helper; not yet connected to the live PWA.
const TOKEN = /^[0-9a-f]{64}$/;

export function generateInviteToken(cryptography = globalThis.crypto) {
  const bytes = new Uint8Array(32);
  cryptography.getRandomValues(bytes);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export function invitationUrl(appUrl, token) {
  if (typeof token !== 'string' || !TOKEN.test(token)) throw new TypeError('Invalid invitation token');
  const url = new URL(appUrl);
  if (url.protocol !== 'https:') throw new TypeError('Invitation requires HTTPS');
  url.search = '';
  url.hash = new URLSearchParams({ invite: token }).toString();
  return url.href;
}

export function invitationToken(url) {
  const parsed = new URL(url);
  const params = new URLSearchParams(parsed.hash.slice(1));
  const values = params.getAll('invite');
  return values.length === 1 && TOKEN.test(values[0]) ? values[0] : null;
}
