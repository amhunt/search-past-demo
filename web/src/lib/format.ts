import type { AttachmentSummary, PartyKey } from '@shared/api-types';

export function formatNumber(n: number): string {
  return n.toLocaleString();
}

export function pluralize(n: number, one: string, many = `${one}s`): string {
  return `${formatNumber(n)} ${n === 1 ? one : many}`;
}

export function formatBytes(bytes: number | null): string | null {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = units[0];
  for (let i = 1; i < units.length && value >= 1024; i++) {
    value /= 1024;
    unit = units[i];
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${unit}`;
}

export function truncate(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

export type AttachmentKind = 'image' | 'video' | 'audio' | 'sticker' | 'file';

/** Best-effort classification from mime type, then UTI, then file extension. */
export function attachmentKind(a: AttachmentSummary): AttachmentKind {
  if (a.isSticker) return 'sticker';
  const mime = a.mimeType?.toLowerCase() ?? '';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  const uti = a.uti?.toLowerCase() ?? '';
  if (uti.includes('image') || uti.includes('heic') || uti.includes('png') || uti.includes('jpeg')) return 'image';
  if (uti.includes('movie') || uti.includes('video') || uti.includes('quicktime') || uti.includes('mpeg-4')) return 'video';
  if (uti.includes('audio') || uti.includes('caf') || uti.includes('amr')) return 'audio';
  const ext = a.name?.split('.').pop()?.toLowerCase() ?? '';
  if (['jpg', 'jpeg', 'png', 'gif', 'heic', 'heif', 'webp', 'tiff'].includes(ext)) return 'image';
  if (['mov', 'mp4', 'm4v', 'avi', 'webm'].includes(ext)) return 'video';
  if (['m4a', 'caf', 'mp3', 'amr', 'wav', 'aac'].includes(ext)) return 'audio';
  return 'file';
}

export const ATTACHMENT_KIND_LABEL: Record<AttachmentKind, string> = {
  image: 'Image',
  video: 'Video',
  audio: 'Audio',
  sticker: 'Sticker',
  file: 'File',
};

/** Label for a service badge; null when it is iMessage (the default) or unknown. */
export function serviceBadge(service: string | null): string | null {
  if (!service) return null;
  const s = service.toLowerCase();
  if (s === 'imessage') return null;
  if (s === 'sms') return 'SMS';
  if (s === 'rcs') return 'RCS';
  if (s === 'imessagelite') return 'iMessage Lite';
  if (s === 'satellitesms') return 'Satellite';
  return service;
}

/** Fallback label for a party key whose name is not known yet. */
export function partyKeyFallback(key: PartyKey): string {
  return key.startsWith('c:') ? `Contact #${key.slice(2)}` : `Handle #${key.slice(2)}`;
}
