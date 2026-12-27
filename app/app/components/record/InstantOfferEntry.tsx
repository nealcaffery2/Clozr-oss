'use client';

// The website's instant offer on the record's Activity feed, drawn like an
// email is: the number first, then who it was and how they came in, every
// answer they gave as a label and a value, the pages it left behind as
// buttons, and the conversation folded away until someone wants to read it.
// The row is an ordinary activity (kind instant_offer); its body is read back
// by readOfferBody (supabase/functions/_shared/instant-offer.ts).

import React, { useState } from 'react';
import { ButtonLink } from '@/components/ds/Button';
import { Check, ExternalLink } from '@/lib/icons';
import { Badge } from '@/components/ds/Text';
import { Mark } from '@/components/ds/mark';
import { offerBadge, offerMoney, offerTone, type OfferLog } from '../../../supabase/functions/_shared/instant-offer';

/** Answers shown before "Show all": enough for motivation, condition, timeline and price. */
const ANSWERS_SHOWN = 6;

const link: React.CSSProperties = { border: 0, background: 'none', padding: 0, minHeight: '24px', cursor: 'pointer', font: '600 12px/1 var(--font-sans, inherit)', color: 'var(--tx-mint, #0a8560)' };
const label: React.CSSProperties = { fontSize: '12px', fontWeight: 500, color: 'var(--meta, #71717a)', lineHeight: 1.45 };
const value: React.CSSProperties = { fontSize: '13px', fontWeight: 500, color: 'var(--ink-2, #27272a)', lineHeight: 1.45, overflowWrap: 'anywhere', minWidth: 0 };
const rule: React.CSSProperties = { borderTop: '1px solid var(--divider-2, #f0f0f1)', marginTop: '10px', paddingTop: '10px' };

/**
 * "They came through the instant offer", said once beside the person's name
 * (and under it on a phone). From the tags the website sets; nothing when
 * there are none.
 */
export function OfferBadge({ tags }: { tags: readonly string[] }) {
  const offer = offerBadge(tags);
  if (!offer) return null;
  return (
    <Badge tone={offer.tone} style={{ flex: 'none', whiteSpace: 'nowrap' }}>
      <span data-testid="instant-offer-badge" title="From the website's instant offer. Their answers are on the Activity feed." style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
        <Mark label="Instant offer" size={11} />{offer.label}
      </span>
    </Badge>
  );
}

/** The status as the row's title: the words, with a check when they said yes. */
export function OfferStatus({ log }: { log: OfferLog }) {
  const tone = offerTone(log.status);
  const color = tone === 'won' ? 'var(--ok-ink, #0b6045)' : tone === 'lost' ? 'var(--danger-ink, #a71d1d)' : 'var(--ink, #18181b)';
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontWeight: 700, fontSize: '13.5px', color }}>
      {tone === 'won' ? <Check size={14} strokeWidth={2.5} aria-hidden /> : null}
      {log.status}
    </span>
  );
}

export function InstantOfferEntry({ log }: { log: OfferLog }) {
  const [allAnswers, setAllAnswers] = useState(false);
  const [talk, setTalk] = useState(false);
  const answers = allAnswers ? log.answers : log.answers.slice(0, ANSWERS_SHOWN);
  const hidden = log.answers.length - ANSWERS_SHOWN;
  const range = log.low && log.high ? `${offerMoney(log.low)} – ${offerMoney(log.high)}` : '';
  const turns = log.conversation.length;

  return (
    <div data-testid="instant-offer-entry" style={{ marginTop: '8px', minWidth: 0 }}>
      {log.amount || range ? (
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px', flexWrap: 'wrap' }}>
          {log.amount ? (
            <span className="rec-money" style={{ fontSize: 'var(--fs-figure, 22px)', fontWeight: 650, letterSpacing: '-0.02em', lineHeight: 1.15, color: 'var(--ink, #18181b)', fontVariantNumeric: 'tabular-nums' }}>
              {offerMoney(log.amount)}
            </span>
          ) : null}
          {range ? (
            <span style={{ fontSize: '12px', fontWeight: 500, color: 'var(--meta, #71717a)', fontVariantNumeric: 'tabular-nums' }}>
              {log.amount ? 'Range shown ' : 'Range '}{range}
            </span>
          ) : null}
        </div>
      ) : null}

      {log.facts.length ? (
        <div style={{ marginTop: log.amount || range ? '4px' : 0, fontSize: '12.5px', fontWeight: 500, color: 'var(--muted, #52525b)', lineHeight: 1.45, overflowWrap: 'anywhere' }}>
          {log.facts.map(([k, v], i) => (
            <React.Fragment key={k}>
              {i ? ' · ' : ''}
              {k === 'Closing date' ? `Closing ${v}` : v}
            </React.Fragment>
          ))}
        </div>
      ) : null}

      {log.answers.length ? (
        <div style={rule}>
          <dl style={{ display: 'grid', gridTemplateColumns: 'minmax(84px, min(132px, 36%)) minmax(0, 1fr)', columnGap: '12px', rowGap: '5px', margin: 0 }}>
            {answers.map(([k, v]) => (
              <React.Fragment key={k}>
                <dt style={label}>{k}</dt>
                <dd style={{ ...value, margin: 0 }}>{v}</dd>
              </React.Fragment>
            ))}
          </dl>
          {hidden > 0 ? (
            <button type="button" aria-expanded={allAnswers} onClick={() => setAllAnswers(!allAnswers)} style={{ ...link, marginTop: '6px' }}>
              {allAnswers ? 'Show fewer answers' : `Show all ${log.answers.length} answers`}
            </button>
          ) : null}
        </div>
      ) : null}

      {log.notes ? (
        <div style={{ ...rule, ...value, fontWeight: 400, lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>{log.notes}</div>
      ) : null}

      {log.links.length || turns ? (
        <div style={{ marginTop: '12px', display: 'flex', alignItems: 'center', gap: '6px 8px', flexWrap: 'wrap' }}>
          {log.links.map(([k, url]) => (
            <ButtonLink key={k + url} size={28} href={url} target="_blank" rel="noopener noreferrer" iconRight={<ExternalLink size={12} aria-hidden />}>
              {k}
            </ButtonLink>
          ))}
          {turns ? (
            <button type="button" aria-expanded={talk} onClick={() => setTalk(!talk)} style={{ ...link, marginLeft: log.links.length ? '6px' : 0 }}>
              {talk ? 'Hide conversation' : `Show conversation · ${turns} ${turns === 1 ? 'message' : 'messages'}`}
            </button>
          ) : null}
        </div>
      ) : null}

      {talk ? (
        <div style={{ ...rule, display: 'grid', gridTemplateColumns: 'minmax(48px, max-content) minmax(0, 1fr)', columnGap: '12px', rowGap: '8px' }}>
          {log.conversation.map((t, i) => (
            <React.Fragment key={i}>
              <span style={{ ...label, fontWeight: 600, color: /seller|caller|user|them/i.test(t.who) ? 'var(--ink-2, #27272a)' : 'var(--meta, #71717a)' }}>{t.who}</span>
              <span style={{ ...value, fontWeight: 400, lineHeight: 1.5 }}>{t.text}</span>
            </React.Fragment>
          ))}
        </div>
      ) : null}
    </div>
  );
}
