// A place's icon (lib/nav-icons.ts): the side nav, the phone tabs and the
// More sheet all draw it here, so a place looks the same wherever it is listed.
'use client';

import React from 'react';
import { BriefcaseIcon } from '@phosphor-icons/react/dist/ssr/Briefcase';
import { CalendarBlankIcon } from '@phosphor-icons/react/dist/ssr/CalendarBlank';
import { ChartBarIcon } from '@phosphor-icons/react/dist/ssr/ChartBar';
import { CheckSquareIcon } from '@phosphor-icons/react/dist/ssr/CheckSquare';
import { DatabaseIcon } from '@phosphor-icons/react/dist/ssr/Database';
import { GearIcon } from '@phosphor-icons/react/dist/ssr/Gear';
import { HouseIcon } from '@phosphor-icons/react/dist/ssr/House';
import { KanbanIcon } from '@phosphor-icons/react/dist/ssr/Kanban';
import { LightningIcon } from '@phosphor-icons/react/dist/ssr/Lightning';
import { ListChecksIcon } from '@phosphor-icons/react/dist/ssr/ListChecks';
import { MapTrifoldIcon } from '@phosphor-icons/react/dist/ssr/MapTrifold';
import { PaperPlaneTiltIcon } from '@phosphor-icons/react/dist/ssr/PaperPlaneTilt';
import { PhoneIcon } from '@phosphor-icons/react/dist/ssr/Phone';
import { SparkleIcon } from '@phosphor-icons/react/dist/ssr/Sparkle';
import { SunIcon } from '@phosphor-icons/react/dist/ssr/Sun';
import { TargetIcon } from '@phosphor-icons/react/dist/ssr/Target';
import { TrayIcon } from '@phosphor-icons/react/dist/ssr/Tray';
import { TrophyIcon } from '@phosphor-icons/react/dist/ssr/Trophy';
import { UploadSimpleIcon } from '@phosphor-icons/react/dist/ssr/UploadSimple';
import { UserCircleIcon } from '@phosphor-icons/react/dist/ssr/UserCircle';
import { UsersIcon } from '@phosphor-icons/react/dist/ssr/Users';
import type { PhIcon } from '@/lib/icons';
import { NAV_ICONS, type NavGlyph, type NavIconDef } from '@/lib/nav-icons';
import { ComprIcon } from '@/components/ds/ComprIcon';
import { SignrIcon } from '@/components/ds/SignrIcon';
import { Mark } from '@/components/ds/mark';

const GLYPHS: Record<NavGlyph, PhIcon> = {
  House: HouseIcon, Sun: SunIcon, Users: UsersIcon, Tray: TrayIcon, Phone: PhoneIcon, CheckSquare: CheckSquareIcon,
  CalendarBlank: CalendarBlankIcon, Kanban: KanbanIcon, PaperPlaneTilt: PaperPlaneTiltIcon,
  Briefcase: BriefcaseIcon, ListChecks: ListChecksIcon, ChartBar: ChartBarIcon, Target: TargetIcon, Trophy: TrophyIcon,
  Database: DatabaseIcon, UploadSimple: UploadSimpleIcon, Lightning: LightningIcon, Gear: GearIcon, UserCircle: UserCircleIcon,
  Sparkle: SparkleIcon, MapTrifold: MapTrifoldIcon,
};

/**
 * `name` is a place's icon key; an unknown one draws Today's, as the menus always have.
 * `active` is the place the rep is on: the same glyph, filled. `stroke` is kept for old callers and unused.
 */
export function NavIcon({ name, size = 16, active = false }: { name: string; size?: number; stroke?: number; active?: boolean }) {
  const def: NavIconDef = (NAV_ICONS as Record<string, NavIconDef>)[name] ?? NAV_ICONS.today;
  if ('brand' in def) return def.brand === 'compr' ? <ComprIcon size={size} /> : <SignrIcon size={size} />;
  if ('mark' in def) return <Mark label={def.mark} size={size} />;
  const G = GLYPHS[def.ph];
  return <G aria-hidden size={size} weight={active ? 'fill' : 'bold'} style={{ flex: 'none' }} />;
}
