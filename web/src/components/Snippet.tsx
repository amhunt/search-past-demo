import { Fragment, useMemo } from 'react';
import { snippetParts } from '../lib/snippet';

export function Snippet({ text, terms = [] }: { text: string; terms?: readonly string[] }) {
  const parts = useMemo(() => snippetParts(text, terms), [text, terms]);

  return (
    <>
      {parts.map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <Fragment key={i}>{p.text}</Fragment>))}
    </>
  );
}
