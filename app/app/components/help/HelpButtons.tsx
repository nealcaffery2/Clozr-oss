'use client';

/**
 * Clozr AI and the bug button, beside the dialer button on every screen.
 *
 * A desk: a stack of round buttons at the bottom right, above the Talkr
 * button. A phone: two more squares in the top bar, next to the dialer's.
 * Clozr AI opens the Ask CLOZR drawer the side menu opens.
 */

import React, { useState } from 'react';
import type { ClozrView } from '@/app/clozr/view';
import { DialerFab } from '@/app/components/talkr/DialerPanel';
import { Bug, Sparkles, X } from '@/lib/icons';
import { BugReportDialog } from './BugReport';
import './help.css';

const AI_LABEL = 'Ask Clozr AI';
const BUG_LABEL = 'Report a bug';

/** The desk's floating stack, top to bottom: report a bug, Clozr AI, the Talkr dialer. */
export function HelpDock({ V, dialer }: { V: ClozrView; dialer: boolean }) {
  const [bug, setBug] = useState(false);
  return (
    <div className="mk-dock" data-screen-label="Floating buttons">
      <button type="button" className="mk-fab mk-fab--bug" onClick={() => setBug(true)} data-testid="bug-fab" title={BUG_LABEL} aria-label={BUG_LABEL}>
        <Bug size={22} aria-hidden />
      </button>
      {bug && <BugReportDialog screen={V.screen} onClose={() => setBug(false)} />}
      <button type="button" className="mk-fab mk-fab--ai" onClick={V.toggleAi} aria-expanded={V.aiOpen} data-testid="ai-fab"
        title={V.aiOpen ? 'Close Clozr AI' : AI_LABEL} aria-label={V.aiOpen ? 'Close Clozr AI' : AI_LABEL}>
        {V.aiOpen ? <X size={18} aria-hidden /> : <Sparkles size={24} aria-hidden />}
      </button>
      {dialer ? <DialerFab V={V} /> : null}
    </div>
  );
}

/** The phone's top bar: Clozr AI and the bug button, the same squares as the dialer button beside them. */
export function HelpBarButtons({ V }: { V: ClozrView }) {
  const [bug, setBug] = useState(false);
  return (
    <>
      <button type="button" className="dc6 mk-bar" onClick={() => setBug(true)} title={BUG_LABEL} aria-label={BUG_LABEL} data-testid="bug-bar">
        <Bug size={17} aria-hidden />
      </button>
      {bug && <BugReportDialog screen={V.screen} onClose={() => setBug(false)} />}
      <button type="button" className="dc6 mk-bar mk-bar--ai" onClick={V.toggleAi} aria-expanded={V.aiOpen} title={AI_LABEL} aria-label={AI_LABEL} data-testid="ai-bar">
        <Sparkles size={17} aria-hidden />
      </button>
    </>
  );
}
