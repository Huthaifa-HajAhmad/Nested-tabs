import type { DensityPreset } from '../core/types';

export interface DensityMetrics {
  label: string;
  rowH: number;
  indent: number;
  fontSize: string;
}

export const DENSITY_CONFIG: Record<DensityPreset, DensityMetrics> = {
  ultra: { label: '26px', rowH: 26, indent: 12, fontSize: '11.5px' },
  compact: { label: '28px', rowH: 28, indent: 14, fontSize: '12px' },
  native: { label: '30px', rowH: 30, indent: 16, fontSize: '12.5px' },
  comfortable: { label: '32px', rowH: 32, indent: 18, fontSize: '12.5px' },
};

export const DENSITY_OPTIONS: Array<{ value: DensityPreset } & DensityMetrics> = [
  { value: 'ultra', ...DENSITY_CONFIG.ultra },
  { value: 'compact', ...DENSITY_CONFIG.compact },
  { value: 'native', ...DENSITY_CONFIG.native },
  { value: 'comfortable', ...DENSITY_CONFIG.comfortable },
];
