'use client';

// Map Search: one surface for houses on a map, with an Off-market / On-market
// toggle. Off-market is Property Search (RealEstateAPI, owner/equity/distress);
// On-market is Listing Search (the listing feed, MLS filters, save to a list
// Offer Bot sends from). The two were the same shape built twice, split only by
// which market they look at; they already shared the PinMap component, so
// this folds the two Tools rows into one and leaves each screen's own data,
// filters and save-to-list flow untouched. The toggle sits where each screen's
// title was (passed down as `headerLead`).

import React, { useState } from 'react';
import type { ClozrView } from '@/app/clozr/view';
import { Button } from '@/components/ds/Button';
import { PropertySearch } from './PropertySearch';
import { ListingSearch } from './ListingSearch';

type Market = 'off' | 'on';

export function MapSearch({ V }: { V: ClozrView }) {
  const [market, setMarket] = useState<Market>('off');
  const toggle = (
    <div className="ms-switch" role="group" aria-label="Market" style={{ display: 'inline-flex', gap: 4 }}>
      <Button kind={market === 'off' ? 'solid' : 'ghost'} aria-pressed={market === 'off'} onClick={() => setMarket('off')}>Off-market</Button>
      <Button kind={market === 'on' ? 'solid' : 'ghost'} aria-pressed={market === 'on'} onClick={() => setMarket('on')}>On-market</Button>
    </div>
  );
  return market === 'off' ? <PropertySearch V={V} headerLead={toggle} /> : <ListingSearch V={V} headerLead={toggle} />;
}
