import { useEffect, useRef } from 'react';
import type { PartyKey, PartySummary } from '@shared/api-types';
import { api } from '../api';

interface Args {
  partyKeys: PartyKey[];
  chatId: number | null;
  partyNameFor: (key: PartyKey) => string | undefined;
  chatTitleFor: (id: number) => string | undefined;
  onParties: (parties: PartySummary[]) => void;
  onChatTitle: (id: number, title: string) => void;
}

/**
 * Chips for keys restored from the URL (`party=c:12`, `chat=39`) need labels before any search response happens
 * to mention them. Each unknown key is looked up once per page load; a failed or empty lookup leaves the generic
 * fallback label ("Contact #12", "chat #39") in place rather than retrying.
 */
export function useUrlLabels({ partyKeys, chatId, partyNameFor, chatTitleFor, onParties, onChatTitle }: Args): void {
  const attempted = useRef(new Set<string>());

  useEffect(() => {
    const missing = partyKeys.filter((key) => partyNameFor(key) === undefined && !attempted.current.has(key));
    if (missing.length === 0) return;
    for (const key of missing) attempted.current.add(key);
    const controller = new AbortController();
    let settled = false;
    api
      .partiesByKeys(missing, controller.signal)
      .then((res) => onParties(res.parties))
      .catch(() => undefined)
      .finally(() => {
        settled = true;
      });
    return () => {
      // An in-flight lookup that is cancelled (StrictMode re-run, filter change) may be attempted again.
      if (!settled) for (const key of missing) attempted.current.delete(key);
      controller.abort();
    };
  }, [partyKeys, partyNameFor, onParties]);

  useEffect(() => {
    if (chatId === null) return;
    const key = `chat:${chatId}`;
    if (chatTitleFor(chatId) !== undefined || attempted.current.has(key)) return;
    attempted.current.add(key);
    const controller = new AbortController();
    let settled = false;
    api
      .chat(chatId, controller.signal)
      .then((chat) => onChatTitle(chatId, chat.title))
      .catch(() => undefined)
      .finally(() => {
        settled = true;
      });
    return () => {
      if (!settled) attempted.current.delete(key);
      controller.abort();
    };
  }, [chatId, chatTitleFor, onChatTitle]);
}
