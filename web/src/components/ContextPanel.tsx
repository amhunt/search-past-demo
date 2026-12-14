import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type SyntheticEvent,
} from 'react';
import type { ContextResponse, MessageView, PartySummary, SearchHit } from '@shared/api-types';
import { api, errorMessage, isAbortError } from '../api';
import { formatDayHeading, localDayKey } from '../lib/dates';
import { GroupIcon, XIcon } from './Icons';
import { MessageBubble } from './MessageBubble';
import { Button, ErrorBlock, Spinner } from './ui';

interface Props {
  hit: SearchHit;
  onClose: () => void;
  onSearchInChat: (chatId: number, title: string) => void;
  onPartiesSeen: (parties: PartySummary[]) => void;
}

interface Loaded {
  chat: ContextResponse['chat'];
  anchorId: number;
  messages: MessageView[];
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
}

function mergeMessages(existing: MessageView[], incoming: MessageView[], where: 'before' | 'after'): MessageView[] {
  const seen = new Set(existing.map((m) => m.id));
  const fresh = incoming.filter((m) => !seen.has(m.id));
  if (!fresh.length) return existing;
  const merged = where === 'before' ? [...fresh, ...existing] : [...existing, ...fresh];
  return merged.sort((a, b) => a.date - b.date || a.id - b.id);
}

interface DayGroup {
  key: string;
  heading: string;
  messages: MessageView[];
}

/** Bubbles further apart than this get their own visible timestamp; closer ones read as one burst (iMessage-style). */
const TIME_GAP_SECONDS = 15 * 60;

function groupByDay(messages: MessageView[], anchorId: number): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const m of messages) {
    // Reactions are folded onto their targets by the server. The exception is a reaction that is itself the
    // anchor (a hit found via the Reactions toggle whose target is not in the window): keep it, so the panel
    // still has a bubble to outline and scroll to.
    if (m.isReaction && m.id !== anchorId) continue;
    const key = localDayKey(m.date);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.messages.push(m);
    else groups.push({ key, heading: formatDayHeading(m.date), messages: [m] });
  }
  return groups;
}

/**
 * Conversation around a hit. A native modal <dialog> gives us the focus trap, Esc and inert background;
 * CSS turns it into a right-hand drawer at ≥1024px and a full-screen sheet below that.
 */
export function ContextPanel({ hit, onClose, onSearchInChat, onPartiesSeen }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [nonce, setNonce] = useState(0);
  const [loadingEdge, setLoadingEdge] = useState<'before' | 'after' | null>(null);
  const [edgeError, setEdgeError] = useState<string | null>(null);
  const pendingPrependRef = useRef<{ height: number; top: number } | null>(null);
  const didScrollToAnchorRef = useRef(false);

  // Open as modal on mount; focus the panel container so the dialog title is announced.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    panelRef.current?.focus({ preventScroll: true });
  }, []);

  // Fetch the context window for the anchor message.
  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    api
      .context(hit.id, controller.signal)
      .then((res) => {
        onPartiesSeen(res.chat.participants);
        setData({
          chat: res.chat,
          anchorId: res.anchorId,
          messages: res.messages,
          hasMoreBefore: res.hasMoreBefore,
          hasMoreAfter: res.hasMoreAfter,
        });
      })
      .catch((err: unknown) => {
        if (isAbortError(err)) return;
        setError(err);
      });
    return () => controller.abort();
  }, [hit.id, nonce, onPartiesSeen]);

  // Scroll the anchor into the middle of the panel once, when the first page arrives.
  useLayoutEffect(() => {
    if (!data || didScrollToAnchorRef.current) return;
    const scroller = scrollRef.current;
    const anchor = anchorRef.current;
    if (!scroller || !anchor) return;
    scroller.scrollTop = anchor.offsetTop - scroller.clientHeight / 2 + anchor.offsetHeight / 2;
    didScrollToAnchorRef.current = true;
  }, [data]);

  // Keep the viewport stable when earlier messages are prepended.
  useLayoutEffect(() => {
    const pending = pendingPrependRef.current;
    const scroller = scrollRef.current;
    if (!pending || !scroller) return;
    pendingPrependRef.current = null;
    scroller.scrollTop = pending.top + (scroller.scrollHeight - pending.height);
  }, [data?.messages]);

  const loadEdge = useCallback(
    async (where: 'before' | 'after') => {
      if (!data || data.chat.id === null || loadingEdge) return;
      const chatId = data.chat.id;
      const first = data.messages[0];
      const last = data.messages[data.messages.length - 1];
      if (!first || !last) return;
      setLoadingEdge(where);
      setEdgeError(null);
      try {
        // ±1 second and de-duplication by id make this robust to inclusive/exclusive bound semantics.
        const page =
          where === 'before'
            ? await api.chatMessages(chatId, { before: first.date + 1 })
            : await api.chatMessages(chatId, { after: last.date - 1 });
        const scroller = scrollRef.current;
        if (where === 'before' && scroller) {
          pendingPrependRef.current = { height: scroller.scrollHeight, top: scroller.scrollTop };
        }
        setData((cur) =>
          cur
            ? {
                ...cur,
                messages: mergeMessages(cur.messages, page.messages, where),
                hasMoreBefore: where === 'before' ? page.hasMoreBefore && page.messages.length > 0 : cur.hasMoreBefore,
                hasMoreAfter: where === 'after' ? page.hasMoreAfter && page.messages.length > 0 : cur.hasMoreAfter,
              }
            : cur,
        );
      } catch (err) {
        setEdgeError(errorMessage(err));
      } finally {
        setLoadingEdge(null);
      }
    },
    [data, loadingEdge],
  );

  const byGuid = useMemo(() => {
    const map = new Map<string, MessageView>();
    for (const m of data?.messages ?? []) map.set(m.guid, m);
    return map;
  }, [data?.messages]);

  const days = useMemo(
    () => groupByDay(data?.messages ?? [], data?.anchorId ?? -1),
    [data?.messages, data?.anchorId],
  );

  const handleCancel = (e: SyntheticEvent<HTMLDialogElement>) => {
    e.preventDefault();
    onClose();
  };

  const title = data?.chat.title ?? hit.chat.title;
  const isGroup = data?.chat.isGroup ?? hit.chat.isGroup;
  const chatId = data ? data.chat.id : hit.chat.id;
  const participants = data?.chat.participants.map((p) => p.name).join(', ');

  return (
    <dialog
      ref={dialogRef}
      className="context-panel"
      aria-labelledby={titleId}
      onCancel={handleCancel}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={panelRef} tabIndex={-1} className="flex h-full flex-col outline-none">
        <header className="flex items-start gap-2 border-b border-line px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="flex items-center gap-1.5 truncate text-base font-semibold" title={title}>
              {isGroup && <GroupIcon size={16} className="shrink-0 text-faint" />}
              <span className="truncate">{title}</span>
            </h2>
            {/* Untitled groups use the participant list as their title, so the line would only repeat the heading. */}
            {participants && participants !== title && (
              <p className="line-clamp-2 break-words text-xs text-muted" title={participants}>
                {participants}
              </p>
            )}
          </div>
          {chatId !== null && (
            <div className="hidden sm:block">
              <Button variant="secondary" className="text-xs" onClick={() => onSearchInChat(chatId, title)}>
                Search in this conversation
              </Button>
            </div>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-md p-1.5 text-muted hover:bg-surface-2 hover:text-ink pointer-coarse:p-2.5"
          >
            <XIcon size={18} />
          </button>
        </header>

        {chatId !== null && (
          <div className="border-b border-line px-4 py-2 sm:hidden">
            <Button
              variant="secondary"
              className="w-full text-xs pointer-coarse:py-2.5"
              onClick={() => onSearchInChat(chatId, title)}
            >
              Search in this conversation
            </Button>
          </div>
        )}

        {/* Vertical padding sits on the inner wrapper, not the scroller, so the sticky day strip is flush with the top edge. */}
        <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 scrollbar-thin">
          <div className="py-3">
            {!data && !error && (
              <p className="flex items-center justify-center gap-2 py-10 text-sm text-muted" role="status">
                <Spinner label="Loading conversation" /> Loading conversation…
              </p>
            )}
            {!!error && !data && (
              <ErrorBlock title="Could not load the conversation" detail={errorMessage(error)} onRetry={() => setNonce((n) => n + 1)} />
            )}

            {data && (
              <>
                {data.hasMoreBefore && data.chat.id !== null && (
                  <div className="mb-3 flex justify-center">
                    <Button variant="ghost" onClick={() => void loadEdge('before')} disabled={loadingEdge !== null} className="text-xs">
                      {loadingEdge === 'before' && <Spinner label="Loading earlier messages" />} Load earlier
                    </Button>
                  </div>
                )}

                <div className="flex flex-col gap-1.5">
                  {days.map((day) => (
                    <Fragment key={day.key || 'unknown'}>
                      {/* Opaque, full-bleed strip: the pill cannot blend into a bubble scrolling beneath it, and the
                          headings of earlier days (which stick at the same spot) are hidden behind it. */}
                      <div className="sticky top-0 z-10 -mx-4 flex justify-center bg-surface px-4 py-1.5">
                        <span className="rounded-full border border-line bg-surface-2 px-2.5 py-0.5 text-[11px] font-medium text-muted">
                          {day.heading}
                        </span>
                      </div>
                      {day.messages.map((m, i) => {
                        const prev = day.messages[i - 1];
                        const showSender = !prev || prev.sender.handleId !== m.sender.handleId || prev.sender.isMe !== m.sender.isMe;
                        const isAnchor = m.id === data.anchorId;
                        const showTime = isAnchor || !prev || m.date - prev.date > TIME_GAP_SECONDS;
                        return (
                          <MessageBubble
                            key={m.id}
                            message={m}
                            isGroup={isGroup}
                            showSender={showSender}
                            showTime={showTime}
                            isAnchor={isAnchor}
                            replyTo={m.replyToGuid ? byGuid.get(m.replyToGuid) : undefined}
                            anchorRef={isAnchor ? anchorRef : undefined}
                          />
                        );
                      })}
                    </Fragment>
                  ))}
                </div>

                {edgeError && (
                  <p role="alert" className="mt-3 text-center text-xs text-danger">
                    {edgeError}
                  </p>
                )}

                {data.hasMoreAfter && data.chat.id !== null && (
                  <div className="mt-3 flex justify-center">
                    <Button variant="ghost" onClick={() => void loadEdge('after')} disabled={loadingEdge !== null} className="text-xs">
                      {loadingEdge === 'after' && <Spinner label="Loading later messages" />} Load later
                    </Button>
                  </div>
                )}
                {data.chat.id === null && (
                  <p className="mt-4 text-center text-xs text-faint">
                    This message is not linked to a conversation; showing nearby messages from the same person.
                  </p>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}
