import type { AttachmentSummary } from '@shared/api-types';
import { ATTACHMENT_KIND_LABEL, attachmentKind, formatBytes, type AttachmentKind } from '../lib/format';
import { FileIcon, FilmIcon, ImageIcon, MicIcon, StickerIcon } from './Icons';

const ICONS: Record<AttachmentKind, typeof FileIcon> = {
  image: ImageIcon,
  video: FilmIcon,
  audio: MicIcon,
  sticker: StickerIcon,
  file: FileIcon,
};

/** Compact inline chip for result rows. */
export function AttachmentChip({ attachment }: { attachment: AttachmentSummary }) {
  const kind = attachmentKind(attachment);
  const Icon = ICONS[kind];
  const size = formatBytes(attachment.totalBytes);
  return (
    <span
      className="inline-flex max-w-56 items-center gap-1 rounded border border-line px-1.5 py-0.5 text-[11px] text-muted"
      title={[attachment.name, ATTACHMENT_KIND_LABEL[kind], size].filter(Boolean).join(' · ')}
    >
      <Icon size={12} />
      <span className="truncate">{attachment.name ?? ATTACHMENT_KIND_LABEL[kind]}</span>
      {attachment.name && <span className="shrink-0 text-faint">{ATTACHMENT_KIND_LABEL[kind]}</span>}
    </span>
  );
}

/** Larger placeholder used inside a bubble for attachments without an image preview. */
export function AttachmentPlaceholder({ attachment, mine }: { attachment: AttachmentSummary; mine: boolean }) {
  const kind = attachmentKind(attachment);
  const Icon = ICONS[kind];
  const size = formatBytes(attachment.totalBytes);
  return (
    <span
      className={`mb-1 flex items-center gap-2 rounded-lg border border-dashed px-2 py-1.5 text-xs ${
        mine ? 'border-white/40 text-bubble-mine-fg' : 'border-line text-muted'
      }`}
    >
      <Icon size={16} />
      <span className="min-w-0">
        <span className="block truncate">{attachment.name ?? ATTACHMENT_KIND_LABEL[kind]}</span>
        {/* Solid colours rather than opacity: the dimmed line fell below 4.5:1 on both bubble tones. */}
        <span className={mine ? 'block text-bubble-mine-fg-muted' : 'block'}>
          {[ATTACHMENT_KIND_LABEL[kind], size].filter(Boolean).join(' · ')}
        </span>
      </span>
    </span>
  );
}
