import { su } from './uiScale';

/** A light checkerboard behind art with transparency, so white and transparent stamps both show
 * (the asset browser's tiles, its anchor and delete dialogs). */
export const checkerboardSx = {
  backgroundImage:
    'linear-gradient(45deg, rgba(128,128,128,.15) 25%, transparent 25%, transparent 75%, rgba(128,128,128,.15) 75%), linear-gradient(45deg, rgba(128,128,128,.15) 25%, transparent 25%, transparent 75%, rgba(128,128,128,.15) 75%)',
  backgroundSize: `${su(16)}px ${su(16)}px`,
  backgroundPosition: `0 0, ${su(8)}px ${su(8)}px`,
} as const;
