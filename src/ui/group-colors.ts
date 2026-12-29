import type { TabGroupColor } from '../core/types';

export const GROUP_COLORS: TabGroupColor[] = [
  'grey',
  'blue',
  'red',
  'yellow',
  'green',
  'pink',
  'purple',
  'cyan',
  'orange',
];

export const GROUP_COLOR_VARS: Record<TabGroupColor, string> = {
  grey: 'var(--nt-grp-grey)',
  blue: 'var(--nt-grp-blue)',
  red: 'var(--nt-grp-red)',
  yellow: 'var(--nt-grp-yellow)',
  green: 'var(--nt-grp-green)',
  pink: 'var(--nt-grp-pink)',
  purple: 'var(--nt-grp-purple)',
  cyan: 'var(--nt-grp-cyan)',
  orange: 'var(--nt-grp-orange)',
};
