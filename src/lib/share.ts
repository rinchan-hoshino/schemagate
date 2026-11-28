import type { FormatPreference, GeminiMode, OpenAIWrapperMode, TargetId } from './types';

export interface ShareState {
  c: string; // code
  f?: FormatPreference;
  t?: TargetId;
  om?: OpenAIWrapperMode;
  gm?: GeminiMode;
  n?: string; // tool name override
  d?: string; // tool description override
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function encodeShareState(state: ShareState): string {
  const json = JSON.stringify(state);
  const bytes = new TextEncoder().encode(json);
  return `#s=${toBase64Url(bytes)}`;
}

export function decodeShareState(hash: string): ShareState | null {
  if (!hash || !hash.includes('s=')) return null;
  const match = hash.match(/s=([A-Za-z0-9_-]+)/);
  if (!match) return null;
  try {
    const bytes = fromBase64Url(match[1]);
    const json = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(json) as ShareState;
    if (typeof parsed !== 'object' || parsed === null || typeof parsed.c !== 'string') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
