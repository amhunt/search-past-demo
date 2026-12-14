import { useState } from 'react';
import type { AttachmentSummary } from '@shared/api-types';
import { attachmentKind } from '../lib/format';
import { AttachmentChip, AttachmentPlaceholder } from './AttachmentChip';

export type PreviewVariant = 'thumb' | 'full';

export function previewUrl(id: number, variant: PreviewVariant): string {
  return `/api/attachments/${id}/${variant}`;
}

/** Attachments shown as images (the server has a preview); everything else keeps its chip/placeholder. */
export function splitAttachments(attachments: readonly AttachmentSummary[]): {
  images: AttachmentSummary[];
  others: AttachmentSummary[];
} {
  const images: AttachmentSummary[] = [];
  const others: AttachmentSummary[] = [];
  for (const a of attachments) (a.preview ? images : others).push(a);
  return { images, others };
}

function altText(a: AttachmentSummary): string {
  return attachmentKind(a) === 'sticker' ? 'Sticker' : 'Photo';
}

/** Square thumbnail for a result row; falls back to the attachment chip if the image cannot be loaded. */
export function ResultThumb({ attachment }: { attachment: AttachmentSummary }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <AttachmentChip attachment={attachment} />;
  const sticker = attachmentKind(attachment) === 'sticker';
  return (
    <img
      src={previewUrl(attachment.id, 'thumb')}
      alt={altText(attachment)}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className={`size-16 shrink-0 rounded-md border border-line ${sticker ? 'object-contain' : 'bg-surface-2 object-cover'}`}
    />
  );
}

/**
 * Image inside the conversation view. Fixed-size tiles (so images loading above the anchored message never
 * shift it); a click opens the full-size image in a new tab. Falls back to the placeholder on error.
 */
export function BubbleImage({ attachment, mine }: { attachment: AttachmentSummary; mine: boolean }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <span className={`rounded-2xl px-3 py-1.5 ${mine ? 'bg-bubble-mine' : 'bg-bubble'}`}>
        <AttachmentPlaceholder attachment={attachment} mine={mine} />
      </span>
    );
  }
  const sticker = attachmentKind(attachment) === 'sticker';
  return (
    <a
      href={previewUrl(attachment.id, 'full')}
      target="_blank"
      rel="noopener noreferrer"
      title={attachment.name ? `Open ${attachment.name} full size` : 'Open full size'}
      className="block shrink-0 overflow-hidden rounded-2xl focus-visible:outline-offset-2"
    >
      <img
        src={previewUrl(attachment.id, 'thumb')}
        alt={altText(attachment)}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        className={sticker ? 'size-24 object-contain' : 'size-52 bg-surface-2 object-cover max-sm:size-44'}
      />
    </a>
  );
}
