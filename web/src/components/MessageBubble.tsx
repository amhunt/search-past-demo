import { memo, type Ref } from 'react';
import type { MessageView, Reaction } from '@shared/api-types';
import { formatDateTime, formatTime, toIso } from '../lib/dates';
import { serviceBadge, truncate } from '../lib/format';
import { AttachmentPlaceholder } from './AttachmentChip';
import { BubbleImage, splitAttachments } from './AttachmentImage';
import { ReplyIcon } from './Icons';
import { Badge } from './ui';

const REACTION_EMOJI: Record<string, string> = {
  love: '❤️',
  like: '👍',
  dislike: '👎',
  laugh: '😂',
  emphasize: '‼️',
  question: '❓',
};

interface ReactionGroup {
  key: string;
  symbol: string;
  senders: string[];
}

/** Group live (non-removed) reactions by kind/emoji. */
export function groupReactions(reactions: readonly Reaction[] | undefined): ReactionGroup[] {
  if (!reactions?.length) return [];
  const groups = new Map<string, ReactionGroup>();
  for (const r of reactions) {
    if (r.kind.endsWith('-removed')) continue;
    const symbol = r.kind === 'emoji' ? (r.emoji ?? '✨') : (REACTION_EMOJI[r.kind] ?? r.kind);
    const key = `${r.kind}:${symbol}`;
    const group = groups.get(key) ?? { key, symbol, senders: [] };
    group.senders.push(r.sender.name);
    groups.set(key, group);
  }
  return Array.from(groups.values());
}

interface Props {
  message: MessageView;
  isGroup: boolean;
  showSender: boolean;
  /** Show the time under the bubble (first of a burst, after a gap, or the anchor); otherwise it is sr-only. */
  showTime: boolean;
  isAnchor: boolean;
  replyTo: MessageView | undefined;
  anchorRef: Ref<HTMLDivElement> | undefined;
}

export const MessageBubble = memo(function MessageBubble({
  message: m,
  isGroup,
  showSender,
  showTime,
  isAnchor,
  replyTo,
  anchorRef,
}: Props) {
  if (m.isSystem) {
    return (
      <div ref={anchorRef} className="my-2 px-6 text-center text-xs text-faint" data-message-id={m.id}>
        {m.text ?? 'System message'}
      </div>
    );
  }

  const mine = m.sender.isMe;
  const reactions = groupReactions(m.reactions);
  const service = serviceBadge(m.service);
  const { images, others } = splitAttachments(m.attachments);
  // Images sit outside the coloured bubble (as in Messages); the bubble remains for text and other files.
  const hasBubble = m.text !== null || others.length > 0 || images.length === 0;
  const anchorRing = isAnchor ? 'ring-2 ring-accent ring-offset-2 ring-offset-surface' : '';

  return (
    <div
      ref={anchorRef}
      data-message-id={m.id}
      className={`flex flex-col ${mine ? 'items-end' : 'items-start'} ${isAnchor ? 'my-1' : ''}`}
      aria-current={isAnchor ? 'true' : undefined}
    >
      {showSender && !mine && isGroup && <span className="mb-0.5 ml-3 text-[11px] text-muted">{m.sender.name}</span>}
      {replyTo && (
        <span className="mb-0.5 flex max-w-[85%] items-center gap-1 px-2 text-[11px] text-faint">
          <ReplyIcon size={11} />
          <span className="truncate">
            Replying to {replyTo.sender.isMe ? 'you' : replyTo.sender.name}
            {replyTo.text ? `: ${truncate(replyTo.text, 60)}` : ''}
          </span>
        </span>
      )}
      {images.length > 0 && (
        <div
          className={`flex max-w-[85%] flex-wrap gap-1 rounded-2xl ${mine ? 'justify-end' : ''} ${hasBubble ? 'mb-1' : anchorRing}`}
          title={formatDateTime(m.date)}
        >
          {images.map((a) => (
            <BubbleImage key={a.id} attachment={a} mine={mine} />
          ))}
        </div>
      )}
      {hasBubble && (
        <div
          className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3 py-1.5 text-sm leading-snug ${
            mine ? 'rounded-br-md bg-bubble-mine text-bubble-mine-fg' : 'rounded-bl-md bg-bubble text-ink'
          } ${anchorRing}`}
          title={formatDateTime(m.date)}
        >
          {others.map((a) => (
            <AttachmentPlaceholder key={a.id} attachment={a} mine={mine} />
          ))}
          {m.text ??
            (m.attachments.length === 0 ? (
              <span className={`italic ${mine ? 'text-bubble-mine-fg-muted' : 'text-muted'}`}>(no text)</span>
            ) : null)}
        </div>
      )}
      {/* The <time> is always in the DOM for assistive tech; inside a burst it is visually collapsed and the
          bubble's title tooltip carries the full date. Edited / service markers keep their row regardless. */}
      {showTime || m.isEdited || service !== null ? (
        <span className="mt-0.5 flex items-center gap-1 px-1 text-[11px] text-faint">
          <time dateTime={toIso(m.date)} className={showTime ? undefined : 'sr-only'}>
            {formatTime(m.date) || 'Unknown time'}
          </time>
          {m.isEdited && <span>{showTime ? '· ' : ''}Edited</span>}
          {service && <Badge>{service}</Badge>}
        </span>
      ) : (
        <time dateTime={toIso(m.date)} className="sr-only">
          {formatTime(m.date) || 'Unknown time'}
        </time>
      )}
      {reactions.length > 0 && (
        <ul className={`-mt-0.5 flex flex-wrap gap-1 ${mine ? 'justify-end' : ''}`} aria-label="Reactions">
          {reactions.map((g) => (
            <li
              key={g.key}
              title={g.senders.join(', ')}
              className="inline-flex items-center gap-0.5 rounded-full border border-line bg-surface px-1.5 py-0.5 text-[11px]"
            >
              <span aria-hidden="true">{g.symbol}</span>
              <span className="sr-only">{g.key.split(':')[0]} from {g.senders.join(', ')}</span>
              {g.senders.length > 1 && <span className="tabular-nums text-muted">{g.senders.length}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
});
