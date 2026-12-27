/**
 * The dialer's icons by name: Phosphor (MIT), Bold, currentColor. The same
 * family as the rest of the app (lib/icons.tsx); this file only keeps the
 * short names the dialer's screens were written with. Emoji is never
 * iconography.
 */

import type { CSSProperties } from 'react';
import { ArrowBendUpRightIcon } from '@phosphor-icons/react/dist/ssr/ArrowBendUpRight';
import { ArrowUpIcon } from '@phosphor-icons/react/dist/ssr/ArrowUp';
import { ArrowsLeftRightIcon } from '@phosphor-icons/react/dist/ssr/ArrowsLeftRight';
import { BackspaceIcon } from '@phosphor-icons/react/dist/ssr/Backspace';
import { CameraIcon } from '@phosphor-icons/react/dist/ssr/Camera';
import { CaretDownIcon } from '@phosphor-icons/react/dist/ssr/CaretDown';
import { CaretLeftIcon } from '@phosphor-icons/react/dist/ssr/CaretLeft';
import { CaretRightIcon } from '@phosphor-icons/react/dist/ssr/CaretRight';
import { ChatIcon } from '@phosphor-icons/react/dist/ssr/Chat';
import { CheckIcon } from '@phosphor-icons/react/dist/ssr/Check';
import { ClockIcon } from '@phosphor-icons/react/dist/ssr/Clock';
import { CopyIcon } from '@phosphor-icons/react/dist/ssr/Copy';
import { DotsNineIcon } from '@phosphor-icons/react/dist/ssr/DotsNine';
import { DotsThreeIcon } from '@phosphor-icons/react/dist/ssr/DotsThree';
import { EnvelopeIcon } from '@phosphor-icons/react/dist/ssr/Envelope';
import { FileTextIcon } from '@phosphor-icons/react/dist/ssr/FileText';
import { FunnelIcon } from '@phosphor-icons/react/dist/ssr/Funnel';
import { GlobeIcon } from '@phosphor-icons/react/dist/ssr/Globe';
import { ImageIcon } from '@phosphor-icons/react/dist/ssr/Image';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/dist/ssr/MagnifyingGlass';
import { MapPinIcon } from '@phosphor-icons/react/dist/ssr/MapPin';
import { MedalIcon } from '@phosphor-icons/react/dist/ssr/Medal';
import { MicrophoneIcon } from '@phosphor-icons/react/dist/ssr/Microphone';
import { MicrophoneSlashIcon } from '@phosphor-icons/react/dist/ssr/MicrophoneSlash';
import { MinusIcon } from '@phosphor-icons/react/dist/ssr/Minus';
import { PaperclipIcon } from '@phosphor-icons/react/dist/ssr/Paperclip';
import { PauseIcon } from '@phosphor-icons/react/dist/ssr/Pause';
import { PencilSimpleIcon } from '@phosphor-icons/react/dist/ssr/PencilSimple';
import { PhoneDisconnectIcon } from '@phosphor-icons/react/dist/ssr/PhoneDisconnect';
import { PhoneIcon } from '@phosphor-icons/react/dist/ssr/Phone';
import { PlayIcon } from '@phosphor-icons/react/dist/ssr/Play';
import { PlusIcon } from '@phosphor-icons/react/dist/ssr/Plus';
import { SlidersHorizontalIcon } from '@phosphor-icons/react/dist/ssr/SlidersHorizontal';
import { SmileyIcon } from '@phosphor-icons/react/dist/ssr/Smiley';
import { SparkleIcon } from '@phosphor-icons/react/dist/ssr/Sparkle';
import { SpeakerHighIcon } from '@phosphor-icons/react/dist/ssr/SpeakerHigh';
import { StarIcon } from '@phosphor-icons/react/dist/ssr/Star';
import { TrashIcon } from '@phosphor-icons/react/dist/ssr/Trash';
import { UserIcon } from '@phosphor-icons/react/dist/ssr/User';
import { UsersIcon } from '@phosphor-icons/react/dist/ssr/Users';
import { VoicemailIcon } from '@phosphor-icons/react/dist/ssr/Voicemail';
import { XIcon } from '@phosphor-icons/react/dist/ssr/X';
import type { PhIcon } from '@/lib/icons';

const GLYPHS = {
  phone: PhoneIcon,
  mic: MicrophoneIcon,
  'mic-off': MicrophoneSlashIcon,
  pause: PauseIcon,
  grid: DotsNineIcon,
  transfer: ArrowsLeftRightIcon,
  plus: PlusIcon,
  minus: MinusIcon,
  speaker: SpeakerHighIcon,
  msg: ChatIcon,
  x: XIcon,
  settings: SlidersHorizontalIcon,
  template: FileTextIcon,
  send: ArrowUpIcon,
  'chevron-down': CaretDownIcon,
  'chevron-right': CaretRightIcon,
  'chevron-left': CaretLeftIcon,
  backspace: BackspaceIcon,
  forward: ArrowBendUpRightIcon,
  more: DotsThreeIcon,
  check: CheckIcon,
  copy: CopyIcon,
  users: UsersIcon,
  user: UserIcon,
  clock: ClockIcon,
  voicemail: VoicemailIcon,
  search: MagnifyingGlassIcon,
  globe: GlobeIcon,
  camera: CameraIcon,
  pin: MapPinIcon,
  image: ImageIcon,
  play: PlayIcon,
  smile: SmileyIcon,
  edit: PencilSimpleIcon,
  trash: TrashIcon,
  filter: FunnelIcon,
  paperclip: PaperclipIcon,
  mail: EnvelopeIcon,
  award: MedalIcon,
  star: StarIcon,
  sparkle: SparkleIcon,
} satisfies Record<string, PhIcon>;

/** Drawn solid wherever they appear: a play button is a filled triangle. */
const FILLED: ReadonlySet<string> = new Set(['play']);

export type IconName = keyof typeof GLYPHS;
export const ICON_NAMES = Object.keys(GLYPHS) as IconName[];

export interface IconProps {
  name: IconName;
  size?: number;
  className?: string;
  /** Kept for callers written against the stroke icons; a Phosphor glyph has no stroke to set. */
  strokeWidth?: number;
  /** The same glyph in Phosphor's Fill weight: a selected tab, a control that is on. */
  filled?: boolean;
  style?: CSSProperties;
}

export function Icon({ name, size = 16, className, filled, style }: IconProps) {
  const G: PhIcon = GLYPHS[name];
  return <G aria-hidden size={size} weight={filled || FILLED.has(name) ? 'fill' : 'bold'} className={className} style={{ flex: 'none', ...style }} />;
}

/** Hanging up: the handset set down. */
export function HangupIcon({ size = 16 }: { size?: number }) {
  return <PhoneDisconnectIcon aria-hidden size={size} weight="fill" style={{ flex: 'none' }} />;
}
