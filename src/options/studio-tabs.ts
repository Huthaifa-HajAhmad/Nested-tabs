export type StudioTabId =
  'appearance' | 'tree' | 'focus' | 'rules' | 'control' | 'simulator' | 'snapshots';

export const STUDIO_TABS: Array<{ id: StudioTabId; label: string }> = [
  { id: 'appearance', label: 'Appearance' },
  { id: 'tree', label: 'Tree & Worker' },
  { id: 'focus', label: 'Focus Mode' },
  { id: 'rules', label: 'Grouping Rules' },
  { id: 'control', label: 'Decision Control' },
  { id: 'simulator', label: 'Simulator' },
  { id: 'snapshots', label: 'Snapshots' },
];
