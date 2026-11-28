import { useEffect, useState } from 'react';

/** Natural size of an image URL, or null until it has loaded (or when it fails).
 *
 * Loaded with `crossOrigin = 'anonymous'`, the same mode the Pixi map fetches with: a non-CORS
 * load of the same URL could leave a cached response without CORS headers that the canvas's
 * own fetch then trips over (Plan/phaseP-handoff.md, "Traps"). */
export function useImageSize(src: string | undefined): { width: number; height: number } | null {
  const [size, setSize] = useState<{ src: string; width: number; height: number } | null>(null);
  useEffect(() => {
    if (!src) return;
    let live = true;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (live) setSize({ src, width: img.naturalWidth, height: img.naturalHeight });
    };
    img.src = src;
    return () => {
      live = false;
      img.onload = null;
    };
  }, [src]);
  // The stored object itself (stable identity until the next load), not a fresh copy.
  return size && size.src === src ? size : null;
}
