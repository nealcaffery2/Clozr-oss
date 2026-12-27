// The one icon map for the app's places: the side nav, the phone tabs, the
// More sheet. Each place names a Phosphor icon, drawn by app/clozr/NavIcon.tsx
// in Bold, or Fill for the place the rep is on. The product tools that have a
// mark of their own (COMPR, Signr, Lane, Campaigns) name it instead.
//
// Pure data, so tools/nav-model.test.ts can check every place has one.

/** The Phosphor icons the nav draws; NavIcon.tsx must have a component for each. */
export type NavGlyph =
  | 'House' | 'Sun' | 'Users' | 'Tray' | 'Phone' | 'CheckSquare' | 'CalendarBlank' | 'Kanban'
  | 'PaperPlaneTilt' | 'Briefcase' | 'ListChecks' | 'ChartBar' | 'Target' | 'Trophy' | 'Database'
  | 'UploadSimple' | 'Lightning' | 'Gear' | 'UserCircle' | 'Sparkle' | 'MapTrifold';

/** A drawn icon, or a product's own mark. */
export type NavIconDef = { ph: NavGlyph } | { brand: 'compr' | 'signr' } | { mark: string };

export const NAV_ICONS = {
  home: { ph: 'House' },
  today: { ph: 'Sun' },
  people: { ph: 'Users' },
  inbox: { ph: 'Tray' },
  dialer: { ph: 'Phone' },
  tasks: { ph: 'CheckSquare' },
  calendar: { ph: 'CalendarBlank' },
  // The pipeline's columns. Home keeps the house, so the two never share an icon.
  deals: { ph: 'Kanban' },
  contracts: { brand: 'signr' },
  dispo: { ph: 'PaperPlaneTilt' },
  buyers: { ph: 'Briefcase' },
  plans: { ph: 'ListChecks' },
  reporting: { ph: 'ChartBar' },
  coaching: { ph: 'Target' },
  leaderboard: { ph: 'Trophy' },
  compr: { brand: 'compr' },
  lane: { mark: 'Lane' },
  campaigns: { mark: 'Campaigns' },
  propertySearch: { ph: 'MapTrifold' },
  // The envelope: Mark picks its glyph from the word, and an offer here is an email.
  offerBot: { mark: 'Mail' },
  // The magnifier, by the same lookup.
  liveLists: { ph: 'Database' },
  import: { ph: 'UploadSimple' },
  automations: { ph: 'Lightning' },
  settings: { ph: 'Gear' },
  account: { ph: 'UserCircle' },
  askClozr: { ph: 'Sparkle' },
} satisfies Record<string, NavIconDef>;

export type NavIconKey = keyof typeof NAV_ICONS;
