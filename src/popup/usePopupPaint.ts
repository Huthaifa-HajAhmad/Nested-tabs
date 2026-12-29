import { useEffect, useRef } from 'react';
import type { WindowTreeSnapshot } from '../core/types';

export function usePopupPaint(activeWindow: WindowTreeSnapshot | null, rowCount: number): void {
  const paintMeasuredRef = useRef(false);

  useEffect(() => {
    if (
      !paintMeasuredRef.current &&
      activeWindow &&
      rowCount > 0 &&
      typeof performance !== 'undefined' &&
      typeof performance.mark === 'function' &&
      typeof performance.measure === 'function'
    ) {
      paintMeasuredRef.current = true;
      performance.mark('nt:popup-tree-painted');
      try {
        performance.measure('nt:popup-warm-first-paint', 'nt:popup-boot', 'nt:popup-tree-painted');
      } catch {
        // Ignore if nt:popup-boot mark is absent (e.g. unit tests)
      }
    }
  }, [activeWindow, rowCount]);
}
