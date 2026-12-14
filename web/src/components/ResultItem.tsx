import { memo, type MouseEvent } from 'react';
import type { SearchHit } from '@shared/api-types';
import { formatDateTime, toIso } from '../lib/dates';
import { serviceBadge } from '../lib/format';
import { AttachmentChip } from './AttachmentChip';
import { ResultThumb, splitAttachments } from './AttachmentImage';
import { GroupIcon } from './Icons';
import { Snippet } from './Snippet';
import { Badge } from './ui';

interface Props {
  hit: SearchHit;
  terms: readonly string[];
  selected: boolean;
  onSelect: (id: number) => void;
  onOpen: (hit: SearchHit, trigger: HTMLElement) => void;
  buttonRef: (el: HTMLButtonElement | null) => void;
  /** id of the shared "opens the conversation" description rendered once by Results. */
  hintId: string;
}

/** Thumbnails shown per result row; the rest are summarised as "+N". */
const MAX_THUMBS = 4;

export const ResultItem = memo(function ResultItem({ hit, terms, selected, onSelect, onOpen, buttonRef, hintId }: Props) {
  const service = serviceBadge(hit.service);
  const { images, others } = splitAttachments(hit.attachments);
  const extras = others.length > 0 || service !== null || hit.isEdited || hit.isReaction;

  const handleClick = (e: MouseEvent<HTMLButtonElement>) => onOpen(hit, e.currentTarget);

  return (
    <li>
      <button
        ref={buttonRef}
        type="button"
        data-result-id={hit.id}
        data-selected={selected || undefined}
        onFocus={() => onSelect(hit.id)}
        onClick={handleClick}
        // No aria-label: it would replace the content as the accessible name, hiding the snippet and date from
        // assistive tech. The name comes from the row's own text; the action is a description instead.
        aria-describedby={hintId}
        className="block w-full scroll-my-2 rounded-md px-2 py-2 text-left hover:bg-surface-2 focus-visible:outline-offset-[-2px] data-selected:bg-surface-2"
      >
        <span className="flex items-baseline justify-between gap-3 text-xs text-muted">
          <span className="flex min-w-0 items-center gap-1">
            {hit.chat.isGroup && <GroupIcon size={13} className="shrink-0 text-faint" />}
            <span className="truncate">{hit.chat.title}</span>
          </span>
          <time dateTime={toIso(hit.date)} className="shrink-0 tabular-nums">
            {formatDateTime(hit.date)}
          </time>
        </span>
        <span className="mt-0.5 line-clamp-3 text-sm leading-snug text-ink">
          <span className="font-medium">{hit.sender.name}</span>
          <span className="text-faint" aria-hidden="true">
            {' · '}
          </span>
          <span className="text-ink/90">
            {hit.snippet ? <Snippet text={hit.snippet} terms={terms} /> : <span className="italic text-faint">(no text)</span>}
          </span>
        </span>
        {images.length > 0 && (
          <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {images.slice(0, MAX_THUMBS).map((a) => (
              <ResultThumb key={a.id} attachment={a} />
            ))}
            {images.length > MAX_THUMBS && (
              <span className="flex size-16 items-center justify-center rounded-md border border-line bg-surface-2 text-xs text-muted">
                +{images.length - MAX_THUMBS}
              </span>
            )}
          </span>
        )}
        {extras && (
          <span className="mt-1 flex flex-wrap items-center gap-1">
            {others.map((a) => (
              <AttachmentChip key={a.id} attachment={a} />
            ))}
            {service && <Badge>{service}</Badge>}
            {hit.isReaction && <Badge>Reaction</Badge>}
            {hit.isEdited && <span className="text-[11px] italic text-faint">Edited</span>}
          </span>
        )}
      </button>
    </li>
  );
});
