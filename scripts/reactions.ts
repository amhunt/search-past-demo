// Tapback ("reaction") folding helpers for chat.db `message.associated_message_type` / `associated_message_guid`.

const REACTION_ADD_MIN = 2000;
const REACTION_REMOVE_MIN = 3000;
const REACTION_MAX = 3999;

const BASE_KINDS: ReadonlyArray<string> = ['love', 'like', 'dislike', 'laugh', 'emphasize', 'question', 'emoji', 'sticker'];

/** True for tapback add (2000–2999) and tapback remove (3000–3999) rows. */
export function isReactionType(associatedMessageType: number): boolean {
  return associatedMessageType >= REACTION_ADD_MIN && associatedMessageType <= REACTION_MAX;
}

/**
 * `love|like|dislike|laugh|emphasize|question|emoji|sticker`, suffixed `-removed` for 3xxx rows.
 * Unknown offsets map to `unknown-<n>` so the row is still recognisably a reaction. Null for non-reactions.
 */
export function reactionKind(associatedMessageType: number): string | null {
  if (!isReactionType(associatedMessageType)) return null;
  const removed = associatedMessageType >= REACTION_REMOVE_MIN;
  const offset = associatedMessageType - (removed ? REACTION_REMOVE_MIN : REACTION_ADD_MIN);
  const base = BASE_KINDS[offset] ?? `unknown-${offset}`;
  return removed ? `${base}-removed` : base;
}

/** True only for the custom-emoji tapback kind, where `associated_message_emoji` carries the emoji. */
export function isEmojiReaction(associatedMessageType: number): boolean {
  return associatedMessageType === REACTION_ADD_MIN + 6 || associatedMessageType === REACTION_REMOVE_MIN + 6;
}

/**
 * `p:<part>/` or `bp:`. The part token is normally a small integer, but the source occasionally carries other
 * short tokens (and upper-case prefixes), so anything short and slash-free is accepted as the part.
 */
const GUID_PREFIX_RE = /^(?:p:[^/\s]{1,8}\/|bp:)/i;
/**
 * `re:<reply GUID>:<target GUID>`: a tapback placed from inside a reply thread. The first GUID is the reply the
 * tapback was made next to (it is the thread child of the second), the second is the message it applies to.
 */
const REPLY_FORM_RE = /^re:[^:/\s]+:([^:/\s]+)$/i;

/**
 * Reduce an associated GUID to the GUID of the message the reaction targets: strip the `p:<part>/` or `bp:`
 * prefix, or take the target half of the `re:<reply>:<target>` form. Unknown schemes are left alone; empty → null.
 */
export function stripAssociatedGuid(guid: string | null | undefined): string | null {
  if (!guid) return null;
  const reply = REPLY_FORM_RE.exec(guid.trim());
  if (reply?.[1]) return reply[1];
  const stripped = guid.replace(GUID_PREFIX_RE, '').trim();
  return stripped.length === 0 ? null : stripped;
}
