/** The New map previews' stage fit (PreviewPane, the city preview): the largest box of an aspect that
 * fits an element, following it with a ResizeObserver. */
import { useEffect, useRef, useState, type RefObject } from 'react';

/** The largest size of the given aspect (w / h) that fits the element's content box. */
export function useFit(aspect: number): [RefObject<HTMLDivElement | null>, { width: number; height: number }] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setBox({ width: e.contentRect.width, height: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const a = aspect > 0 ? aspect : 1;
  const width = Math.max(0, Math.min(box.width, box.height * a));
  return [ref, { width: Math.floor(width), height: Math.floor(width / a) }];
}
