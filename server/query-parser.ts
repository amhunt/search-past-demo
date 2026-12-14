// Raw search string → ParsedQuery: a SAFE FTS5 MATCH expression plus structured filters.
//
// Grammar (Google-style; whitespace = implicit AND, OR binds tighter than AND; uppercase AND is a no-op
// connector and uppercase NOT is a synonym for the '-' prefix):
//   query   := andExpr
//   andExpr := orExpr*
//   orExpr  := unary ('OR' unary)*
//   unary   := ('-' | 'NOT')* primary
//   primary := '(' andExpr ')' | '"…"' ['*'] | word ['*'] | field ':' (word | '"…"')
//
// Every FTS term is emitted double-quoted with embedded quotes doubled, so no user input can ever be
// interpreted as FTS syntax. AND is always written explicitly (FTS5 does not allow an implicit AND next
// to a parenthesised group) and NOT is only ever emitted in binary position.

import type { HasKind, ParsedFilters, ParsedQuery } from '../shared/api-types.ts';
import { DEFAULT_TZ, addDays, civilInZone, daysInMonth, isValidTimeZone, zonedDateToEpoch } from './tz.ts';

export interface ParseOptions {
  /** IANA zone used to resolve before:/after:/on: values. Invalid zones fall back to America/New_York with a warning. */
  tz: string;
  /** "now" for relative dates (today / yesterday); defaults to the wall clock. */
  now?: Date;
}

// ---------------------------------------------------------------------------------------------------
// Tokenizer

type Token =
  | { kind: 'word'; text: string; prefix: boolean }
  | { kind: 'phrase'; text: string; prefix: boolean }
  | { kind: 'field'; name: string; value: string }
  | { kind: 'lparen' }
  | { kind: 'rparen' }
  | { kind: 'or' }
  | { kind: 'neg' };

const KNOWN_FIELDS = new Set(['from', 'with', 'contact', 'in', 'before', 'after', 'on', 'is', 'has', 'service']);

/** C0/C1 control characters except the whitespace ones (tab, LF, CR), which act as separators. */
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
/**
 * Typographic double quotes (iOS Smart Punctuation, macOS smart quotes, pasted text) act as plain `"`.
 * Single quotes are deliberately left alone: U+2019 is the apostrophe inside words (don’t).
 */
const SMART_DOUBLE_QUOTES = /[\u201C\u201D\u201E\u201F]/g;
/** Nesting depth beyond which further `(` are dropped, so pathological input cannot exhaust the stack. */
const MAX_NESTING = 64;
const WHITESPACE = /\s/;
/** Characters FTS5's unicode61 tokenizer keeps: letters, numbers, private-use. Everything else is a separator. */
const SEARCHABLE = /[\p{L}\p{N}\p{Co}]/u;
const URL_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;

function tokenize(raw: string, warnings: string[]): Token[] {
  const s = raw.replace(CONTROL_CHARS, '').replace(SMART_DOUBLE_QUOTES, '"');
  const tokens: Token[] = [];
  const n = s.length;
  let i = 0;

  const readQuoted = (start: number): { text: string; prefix: boolean; end: number } => {
    const close = s.indexOf('"', start + 1);
    let text: string;
    let end: number;
    if (close === -1) {
      text = s.slice(start + 1);
      end = n;
      warnings.push('unbalanced quote closed at end');
    } else {
      text = s.slice(start + 1, close);
      end = close + 1;
    }
    let prefix = false;
    while (end < n && s[end] === '*') {
      prefix = true;
      end++;
    }
    return { text, prefix, end };
  };

  while (i < n) {
    const ch = s[i] as string;
    if (WHITESPACE.test(ch)) {
      i++;
      continue;
    }
    if (ch === '(') {
      tokens.push({ kind: 'lparen' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen' });
      i++;
      continue;
    }
    if (ch === '"') {
      const q = readQuoted(i);
      tokens.push({ kind: 'phrase', text: q.text, prefix: q.prefix });
      i = q.end;
      continue;
    }
    if (ch === '-' && i + 1 < n && !WHITESPACE.test(s[i + 1] as string) && s[i + 1] !== ')') {
      tokens.push({ kind: 'neg' });
      i++;
      continue;
    }

    // Bare word: runs until whitespace, a parenthesis or a quote.
    let j = i;
    while (j < n && !WHITESPACE.test(s[j] as string) && s[j] !== '(' && s[j] !== ')' && s[j] !== '"') j++;
    let text = s.slice(i, j);
    i = j;

    const field = /^([A-Za-z]+):(.*)$/s.exec(text);
    if (field && !URL_SCHEME.test(text)) {
      const name = (field[1] as string).toLowerCase();
      let value = field[2] as string;
      let quoted = false;
      if (value === '' && i < n && s[i] === '"') {
        const q = readQuoted(i);
        value = q.text;
        quoted = true;
        i = q.end;
      }
      if (KNOWN_FIELDS.has(name)) {
        tokens.push({ kind: 'field', name, value: value.replace(/\*+$/, '').trim() });
        continue;
      }
      warnings.push(`ignored unknown field "${name}:" (searched as text)`);
      if (quoted) {
        tokens.push({ kind: 'phrase', text: `${name}: ${value}`, prefix: false });
        continue;
      }
      text = `${name}:${value}`;
    }
    if (text === 'OR') {
      tokens.push({ kind: 'or' });
      continue;
    }
    if (text === 'AND') continue; // explicit AND is the same as the implicit one
    if (text === 'NOT') {
      tokens.push({ kind: 'neg' }); // `a NOT b` is `a -b`
      continue;
    }
    let prefix = false;
    if (text.endsWith('*')) {
      text = text.replace(/\*+$/, '');
      prefix = true;
    }
    tokens.push({ kind: 'word', text, prefix });
  }
  return tokens;
}

// ---------------------------------------------------------------------------------------------------
// AST + parser

type TermNode = { type: 'term'; text: string; prefix: boolean; phrase: boolean };
type AndNode = { type: 'and'; children: Node[] };
type OrNode = { type: 'or'; children: Node[] };
type NotNode = { type: 'not'; child: Node };
type Node = TermNode | AndNode | OrNode | NotNode;

type Primary = Node | { type: 'field'; name: string; value: string } | null;

/** parseUnary's result: a text node, a marker that a field clause was consumed (and applied), or nothing. */
type AppliedField = { type: 'applied-field'; name: string; value: string };
type Unary = Node | AppliedField | null;

function isAppliedField(u: Unary): u is AppliedField {
  return u !== null && u.type === 'applied-field';
}

/** Fields whose repeated values are combined as "any of" in SQL, so `OR` between two of them changes nothing. */
const ANY_OF_FIELDS = new Set(['from', 'service']);

class Parser {
  private pos = 0;
  /** current `(` nesting depth */
  private depth = 0;
  /** `(` tokens dropped past MAX_NESTING; each swallows one `)` later so the real groups still balance */
  private ignoredOpens = 0;
  /** true inside an odd number of negated groups, so `-(from:me)` reaches the field as a negation */
  private groupNegated = false;
  /** how many field clauses have been applied so far (to tell `-()` from `-(from:me)`) */
  private fieldsApplied = 0;

  constructor(
    private readonly tokens: Token[],
    private readonly filters: FilterBuilder,
    private readonly warnings: string[],
  ) {}

  parse(): AndNode {
    const root = this.parseAnd(false);
    return root;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private next(): Token | undefined {
    return this.tokens[this.pos++];
  }

  private parseAnd(insideGroup: boolean): AndNode {
    const children: Node[] = [];
    for (;;) {
      const tok = this.peek();
      if (!tok) break;
      if (tok.kind === 'rparen') {
        if (this.ignoredOpens > 0) {
          // Closes a `(` that was dropped for nesting too deeply (those are always the innermost opens).
          this.next();
          this.ignoredOpens--;
          continue;
        }
        if (insideGroup) break;
        this.next();
        this.warnings.push('ignored unmatched ")"');
        continue;
      }
      if (tok.kind === 'or') {
        this.next();
        this.warnings.push('ignored "OR" with nothing before it');
        continue;
      }
      const item = this.parseOr();
      if (item) children.push(item);
    }
    return { type: 'and', children };
  }

  private parseOr(): Node | null {
    let left = this.parseUnary();
    while (this.peek()?.kind === 'or') {
      this.next();
      let repeated = false;
      while (this.peek()?.kind === 'or') {
        this.next();
        repeated = true;
      }
      if (repeated) this.warnings.push('ignored repeated "OR"');
      const right = this.parseUnary();
      if (right === null) {
        this.warnings.push('ignored "OR" with nothing after it');
        break;
      }
      if (isAppliedField(left) || isAppliedField(right)) {
        // Field clauses are structured filters, not operands: they apply whichever side of the OR they are
        // on. Say so (symmetrically) and keep the text operand so a later `OR word` still extends the chain.
        this.warnOrNextToField(left, right);
        if (isAppliedField(left)) left = right;
        continue;
      }
      if (!left) {
        left = right;
      } else if (left.type === 'or') {
        left.children.push(right);
      } else {
        left = { type: 'or', children: [left, right] };
      }
    }
    return isAppliedField(left) ? null : left;
  }

  private warnOrNextToField(left: Unary, right: Unary): void {
    const fields = [left, right].filter(isAppliedField);
    const field = fields[fields.length - 1] as AppliedField;
    if (fields.length === 2 && fields[0]?.name === field.name && ANY_OF_FIELDS.has(field.name)) return; // already "any of"
    let message = `field filters always apply; "OR" next to ${field.name}:${quoteIfNeeded(field.value)} was ignored`;
    if (fields.length === 2 && fields[0]?.name === field.name) message += ` (repeated ${field.name}: clauses must all match)`;
    this.warnings.push(message);
  }

  private parseUnary(): Unary {
    let negations = 0;
    while (this.peek()?.kind === 'neg') {
      this.next();
      negations++;
    }
    const negated = negations % 2 === 1;
    if (negations > 1) this.warnings.push(`"${'-'.repeat(negations)}" treated as ${negated ? 'an exclusion' : 'no exclusion'}`);
    const before = this.fieldsApplied;
    const prim = this.parsePrimary(negated);
    if (!prim) {
      // A group that held only field clauses applied them (with this negation folded in); only an
      // empty operand is "nothing to exclude".
      if (negations > 0 && this.fieldsApplied === before) this.warnings.push('ignored "-" with nothing to exclude');
      return null;
    }
    if (prim.type === 'field') {
      this.filters.apply(prim.name, prim.value, negated !== this.groupNegated);
      this.fieldsApplied++;
      return { type: 'applied-field', name: prim.name, value: prim.value };
    }
    return negated ? { type: 'not', child: prim } : prim;
  }

  /** `negated` is the polarity of the unary operator this primary belongs to (threaded into groups). */
  private parsePrimary(negated: boolean): Primary {
    let tok = this.peek();
    // Past MAX_NESTING, further `(` are dropped (their contents parse flat at this level; the matching `)` is
    // swallowed in parseAnd), so the recursion below is bounded whatever the input.
    while (tok?.kind === 'lparen' && this.depth >= MAX_NESTING) {
      this.next();
      this.ignoredOpens++;
      this.warnings.push('ignored parentheses nested too deeply');
      tok = this.peek();
    }
    if (!tok) return null;
    switch (tok.kind) {
      case 'lparen': {
        this.next();
        const savedNegated = this.groupNegated;
        this.groupNegated = savedNegated !== negated;
        this.depth++;
        const inner = this.parseAnd(true);
        this.depth--;
        this.groupNegated = savedNegated;
        if (this.peek()?.kind === 'rparen') this.next();
        else this.warnings.push('unbalanced "(" closed at end');
        return inner.children.length > 0 ? inner : null;
      }
      case 'word':
        this.next();
        return makeTerm(tok.text, tok.prefix, false, this.warnings);
      case 'phrase':
        this.next();
        return makeTerm(tok.text, tok.prefix, true, this.warnings);
      case 'field':
        this.next();
        return { type: 'field', name: tok.name, value: tok.value };
      default:
        // rparen / or / neg are handled by the callers.
        return null;
    }
  }
}

function makeTerm(text: string, prefix: boolean, phrase: boolean, warnings: string[]): TermNode | null {
  const cleaned = phrase ? text.trim().replace(/\s+/g, ' ') : text;
  if (cleaned === '') {
    warnings.push(phrase ? 'ignored empty quotes ""' : 'ignored empty term');
    return null;
  }
  if (!SEARCHABLE.test(cleaned)) {
    warnings.push(`ignored "${cleaned}": it has no letters or digits to search for`);
    return null;
  }
  return { type: 'term', text: cleaned, prefix, phrase };
}

// ---------------------------------------------------------------------------------------------------
// Filters (field:value clauses)

const HAS_ALIASES: Record<string, HasKind> = {
  attachment: 'attachment',
  attachments: 'attachment',
  file: 'attachment',
  files: 'attachment',
  image: 'image',
  images: 'image',
  photo: 'image',
  photos: 'image',
  picture: 'image',
  pictures: 'image',
  pic: 'image',
  pics: 'image',
  video: 'video',
  videos: 'video',
  movie: 'video',
  audio: 'audio',
  voice: 'audio',
  link: 'link',
  links: 'link',
  url: 'link',
  urls: 'link',
};

class FilterBuilder {
  readonly filters: ParsedFilters = {};

  constructor(
    private readonly tz: string,
    private readonly now: Date,
    private readonly warnings: string[],
  ) {}

  apply(name: string, value: string, negated: boolean): void {
    if (value === '') {
      this.warnings.push(`ignored "${name}:" with no value`);
      return;
    }
    switch (name) {
      case 'from':
        return this.applyFrom(value, negated);
      case 'with':
      case 'contact': {
        // `with:me` would otherwise be the name substring "me" (dozens of unrelated contacts on a real index).
        const pronoun = value.toLowerCase();
        if (pronoun === 'me' || pronoun === 'them' || pronoun === 'other' || pronoun === 'others') {
          this.warnings.push(
            pronoun === 'me'
              ? `ignored ${name}:me (every conversation already includes you; use from:me to filter by sender)`
              : `ignored ${name}:${pronoun} (use from:them to filter by sender)`,
          );
          return;
        }
        if (negated) return this.cannotNegate(name, value);
        this.push('withName', value);
        return;
      }
      case 'in':
        if (negated) return this.cannotNegate(name, value);
        this.push('inChat', value);
        return;
      case 'is':
        return this.applyIs(value, negated);
      case 'has':
        return this.applyHas(value, negated);
      case 'service':
        if (negated) return this.cannotNegate(name, value);
        this.push('service', value.toLowerCase());
        return;
      case 'before':
      case 'after':
      case 'on':
        if (negated) return this.cannotNegate(name, value);
        return this.applyDate(name, value);
      default:
        // Unreachable: the tokenizer only emits known fields.
        this.warnings.push(`ignored unknown field "${name}:"`);
    }
  }

  private cannotNegate(name: string, value: string): void {
    this.warnings.push(`ignored -${name}:${quoteIfNeeded(value)} (this filter cannot be negated)`);
  }

  private push(key: 'fromName' | 'withName' | 'inChat' | 'service', value: string): void {
    const list = this.filters[key] ?? [];
    if (!list.includes(value)) list.push(value);
    this.filters[key] = list;
  }

  private applyFrom(value: string, negated: boolean): void {
    const v = value.toLowerCase();
    if (v === 'me' || v === 'them' || v === 'other' || v === 'others') {
      let dir: 'me' | 'them' = v === 'me' ? 'me' : 'them';
      if (negated) dir = dir === 'me' ? 'them' : 'me';
      if (this.filters.from && this.filters.from !== dir) {
        this.warnings.push(`conflicting from:me / from:them filters; using from:${dir}`);
      }
      this.filters.from = dir;
      return;
    }
    if (negated) return this.cannotNegate('from', value);
    this.push('fromName', value);
  }

  private applyIs(value: string, negated: boolean): void {
    const v = value.toLowerCase();
    let kind: 'direct' | 'group';
    if (v === 'group' || v === 'groups') kind = 'group';
    else if (v === 'direct' || v === 'dm' || v === 'dms' || v === '1:1') kind = 'direct';
    else {
      this.warnings.push(`ignored is:${quoteIfNeeded(value)} (expected is:group or is:direct)`);
      return;
    }
    if (negated) kind = kind === 'group' ? 'direct' : 'group';
    if (this.filters.kind && this.filters.kind !== kind) {
      this.warnings.push(`conflicting is:group / is:direct filters; using is:${kind}`);
    }
    this.filters.kind = kind;
  }

  private applyHas(value: string, negated: boolean): void {
    const kind = HAS_ALIASES[value.toLowerCase()];
    if (!kind) {
      this.warnings.push(`ignored has:${quoteIfNeeded(value)} (expected attachment, image, video, audio or link)`);
      return;
    }
    if (negated) return this.cannotNegate('has', value);
    const list = this.filters.has ?? [];
    if (!list.includes(kind)) list.push(kind);
    this.filters.has = list;
  }

  private applyDate(name: 'before' | 'after' | 'on', value: string): void {
    const range = resolveDateValue(value, this.tz, this.now);
    if (!range) {
      this.warnings.push(`ignored ${name}:${quoteIfNeeded(value)} (expected YYYY, YYYY-MM or YYYY-MM-DD)`);
      return;
    }
    // Multiple date clauses intersect: after = max(starts), before = min(ends).
    if (name === 'after' || name === 'on') {
      this.filters.after = this.filters.after === undefined ? range.start : Math.max(this.filters.after, range.start);
    }
    if (name === 'before') {
      this.filters.before = this.filters.before === undefined ? range.start : Math.min(this.filters.before, range.start);
    }
    if (name === 'on') {
      this.filters.before = this.filters.before === undefined ? range.end : Math.min(this.filters.before, range.end);
    }
  }

  finish(): ParsedFilters {
    const { after, before } = this.filters;
    if (after !== undefined && before !== undefined && after >= before) {
      this.warnings.push('date filters exclude every date (after is not earlier than before)');
    }
    return this.filters;
  }
}

function quoteIfNeeded(value: string): string {
  return /\s/.test(value) ? `"${value}"` : value;
}

interface DateRange {
  /** unix seconds, inclusive */
  start: number;
  /** unix seconds, exclusive */
  end: number;
}

const DATE_PATTERN = /^(\d{4})(?:[-/.](\d{1,2})(?:[-/.](\d{1,2}))?)?$/;

/** Resolves YYYY / YYYY-MM / YYYY-MM-DD (or today / yesterday) to [start, end) in unix seconds in `tz`. */
export function resolveDateValue(value: string, tz: string, now: Date = new Date()): DateRange | null {
  const v = value.trim().toLowerCase();
  if (v === 'today' || v === 'yesterday') {
    const today = civilInZone(now.getTime(), tz);
    const d = v === 'today' ? today : addDays(today.year, today.month, today.day, -1);
    const next = addDays(d.year, d.month, d.day, 1);
    return {
      start: zonedDateToEpoch(d.year, d.month, d.day, tz),
      end: zonedDateToEpoch(next.year, next.month, next.day, tz),
    };
  }
  const m = DATE_PATTERN.exec(v);
  if (!m) return null;
  const year = Number(m[1]);
  if (year < 1900 || year > 2100) return null;
  if (m[2] === undefined) {
    return { start: zonedDateToEpoch(year, 1, 1, tz), end: zonedDateToEpoch(year + 1, 1, 1, tz) };
  }
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  if (m[3] === undefined) {
    const endYear = month === 12 ? year + 1 : year;
    const endMonth = month === 12 ? 1 : month + 1;
    return { start: zonedDateToEpoch(year, month, 1, tz), end: zonedDateToEpoch(endYear, endMonth, 1, tz) };
  }
  const day = Number(m[3]);
  if (day < 1 || day > daysInMonth(year, month)) return null;
  const next = addDays(year, month, day, 1);
  return { start: zonedDateToEpoch(year, month, day, tz), end: zonedDateToEpoch(next.year, next.month, next.day, tz) };
}

// ---------------------------------------------------------------------------------------------------
// FTS5 compilation

interface Compiled {
  /** AND-ed positive expression, or null when there is none */
  positive: string | null;
  /** positive expressions that must NOT match */
  negatives: string[];
}

class Compiler {
  readonly terms: string[] = [];

  constructor(private readonly warnings: string[]) {}

  quote(term: TermNode, collect: boolean): string {
    if (collect) this.terms.push(term.text);
    return `"${term.text.replace(/"/g, '""')}"${term.prefix ? '*' : ''}`;
  }

  compileAnd(node: AndNode, collect: boolean): Compiled {
    const positives: string[] = [];
    const negatives: string[] = [];
    for (const child of node.children) {
      switch (child.type) {
        case 'term':
          positives.push(this.quote(child, collect));
          break;
        case 'or': {
          const expr = this.compileOr(child, collect);
          if (expr) positives.push(expr);
          break;
        }
        case 'and': {
          const inner = this.compileAnd(child, collect);
          if (inner.positive) positives.push(joinNot(inner.positive, inner.negatives, true));
          else negatives.push(...inner.negatives); // exclusion-only group: hoist into this AND
          break;
        }
        case 'not': {
          const expr = this.compilePositive(child.child, false);
          if (expr) negatives.push(expr);
          break;
        }
      }
    }
    let positive: string | null = null;
    if (positives.length === 1) positive = positives[0] as string;
    else if (positives.length > 1) positive = `(${positives.join(' AND ')})`;
    return { positive, negatives };
  }

  compileOr(node: OrNode, collect: boolean): string | null {
    const operands: string[] = [];
    for (const child of node.children) {
      if (child.type === 'not') {
        this.warnings.push('ignored an exclusion inside OR (exclusions cannot be OR-ed)');
        continue;
      }
      const expr = this.compilePositive(child, collect);
      if (expr) operands.push(expr);
    }
    if (operands.length === 0) return null;
    if (operands.length === 1) return operands[0] as string;
    return `(${operands.join(' OR ')})`;
  }

  /** Compiles a node that must stand alone as a positive expression (an OR operand or a NOT operand). */
  compilePositive(node: Node, collect: boolean): string | null {
    switch (node.type) {
      case 'term':
        return this.quote(node, collect);
      case 'or':
        return this.compileOr(node, collect);
      case 'and': {
        const inner = this.compileAnd(node, collect);
        if (inner.positive) return joinNot(inner.positive, inner.negatives, true);
        if (inner.negatives.length > 0) this.warnings.push('ignored an exclusion-only group in a position where it cannot apply');
        return null;
      }
      case 'not':
        this.warnings.push('ignored a nested exclusion');
        return null;
    }
  }
}

/** `positive NOT (neg1 OR neg2 …)`; wrapped in parentheses unless `top` is false and there are no negatives. */
function joinNot(positive: string, negatives: string[], wrap: boolean): string {
  if (negatives.length === 0) return positive;
  const neg = negatives.length === 1 ? (negatives[0] as string) : `(${negatives.join(' OR ')})`;
  const expr = `${positive} NOT ${neg}`;
  return wrap ? `(${expr})` : expr;
}

// ---------------------------------------------------------------------------------------------------
// Public API

export function parseQuery(raw: string, opts: ParseOptions): ParsedQuery {
  const warnings: string[] = [];
  let tz = opts.tz;
  if (!isValidTimeZone(tz)) {
    warnings.push(`unknown time zone "${tz}"; dates interpreted in ${DEFAULT_TZ}`);
    tz = DEFAULT_TZ;
  }
  const filterBuilder = new FilterBuilder(tz, opts.now ?? new Date(), warnings);
  const tokens = tokenize(raw ?? '', warnings);
  const root = new Parser(tokens, filterBuilder, warnings).parse();
  const compiler = new Compiler(warnings);
  const compiled = compiler.compileAnd(root, true);

  let ftsMatch: string | null = null;
  let excludeMatch: string | null = null;
  if (compiled.positive) {
    ftsMatch = joinNot(compiled.positive, compiled.negatives, false);
  } else if (compiled.negatives.length > 0) {
    excludeMatch = compiled.negatives.join(' OR ');
  }

  return {
    ftsMatch,
    excludeMatch,
    terms: compiler.terms,
    filters: filterBuilder.finish(),
    warnings: dedupe(warnings),
  };
}

function dedupe(list: string[]): string[] {
  return Array.from(new Set(list));
}

// ---------------------------------------------------------------------------------------------------
// Human-readable chips

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

type Granularity = 'year' | 'month' | 'day' | 'instant';

function describeInstant(epoch: number, tz: string): { label: string; granularity: Granularity } {
  const c = civilInZone(epoch * 1000, tz);
  const month = MONTHS[c.month - 1] as string;
  if (c.hour !== 0 || c.minute !== 0 || c.second !== 0) {
    const h12 = c.hour % 12 === 0 ? 12 : c.hour % 12;
    const mm = String(c.minute).padStart(2, '0');
    return { label: `${month} ${c.day}, ${c.year}, ${h12}:${mm} ${c.hour < 12 ? 'AM' : 'PM'}`, granularity: 'instant' };
  }
  if (c.month === 1 && c.day === 1) return { label: String(c.year), granularity: 'year' };
  if (c.day === 1) return { label: `${month} ${c.year}`, granularity: 'month' };
  return { label: `${month} ${c.day}, ${c.year}`, granularity: 'day' };
}

/** When [after, before) is exactly one day/month/year in `tz`, returns the "on …" label. */
function describeOn(after: number, before: number, tz: string): string | null {
  const c = civilInZone(after * 1000, tz);
  if (c.hour !== 0 || c.minute !== 0 || c.second !== 0) return null;
  const nextDay = addDays(c.year, c.month, c.day, 1);
  if (zonedDateToEpoch(nextDay.year, nextDay.month, nextDay.day, tz) === before) {
    return `${MONTHS[c.month - 1]} ${c.day}, ${c.year}`;
  }
  if (c.day === 1) {
    const ny = c.month === 12 ? c.year + 1 : c.year;
    const nm = c.month === 12 ? 1 : c.month + 1;
    if (zonedDateToEpoch(ny, nm, 1, tz) === before) return `${MONTHS[c.month - 1]} ${c.year}`;
  }
  if (c.month === 1 && c.day === 1 && zonedDateToEpoch(c.year + 1, 1, 1, tz) === before) return String(c.year);
  return null;
}

/** Human-readable chips for a parsed query, e.g. 'phrase "see you"', 'from Alice', 'after Mar 1, 2024'. */
export function describeParsed(parsed: ParsedQuery, opts: { tz?: string } = {}): string[] {
  const tz = opts.tz && isValidTimeZone(opts.tz) ? opts.tz : DEFAULT_TZ;
  const chips: string[] = [];
  for (const term of parsed.terms) chips.push(/\s/.test(term) ? `phrase "${term}"` : term);
  const f = parsed.filters;
  if (f.from) chips.push(f.from === 'me' ? 'from me' : 'from them');
  for (const name of f.fromName ?? []) chips.push(`from ${name}`);
  for (const name of f.withName ?? []) chips.push(`with ${name}`);
  for (const title of f.inChat ?? []) chips.push(`in ${title}`);
  if (f.after !== undefined && f.before !== undefined) {
    const on = describeOn(f.after, f.before, tz);
    if (on) chips.push(`on ${on}`);
    else chips.push(`after ${describeInstant(f.after, tz).label}`, `before ${describeInstant(f.before, tz).label}`);
  } else {
    if (f.after !== undefined) chips.push(`after ${describeInstant(f.after, tz).label}`);
    if (f.before !== undefined) chips.push(`before ${describeInstant(f.before, tz).label}`);
  }
  if (f.kind) chips.push(f.kind === 'group' ? 'group chats' : 'direct chats');
  for (const has of f.has ?? []) chips.push(`has ${has}`);
  for (const service of f.service ?? []) chips.push(`via ${service}`);
  return chips;
}
