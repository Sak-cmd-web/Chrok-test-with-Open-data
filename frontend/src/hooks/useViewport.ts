import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type CSSProperties, type RefObject } from 'react';

/**
 * Tablet/desktop needs both width and usable height. A phone rotated to
 * landscape can exceed 768px wide, but should keep the compact mobile frame.
 */
const isWideNow = () => innerWidth >= 768 && innerHeight >= 600;

/** The CSS clamp for --drawerW resolved to pixels for MapLibre padding. */
export function drawerWidthNow(): number {
  if (!isWideNow()) return 0;
  const large = innerWidth >= 1024;
  return Math.round(Math.max(large ? 380 : 320, Math.min(large ? 400 : 360, innerWidth * (large ? 0.26 : 0.38))));
}

/**
 * Measures the visual viewport (Safari toolbars, on-screen keyboard), the wide
 * layout's drawer, and the top rail, and returns them as CSS custom properties.
 */
export function useViewport(appRef: RefObject<HTMLElement | null>, topRef: RefObject<HTMLElement | null>) {
  const [wide, setWide] = useState(isWideNow);
  const [appHeight, setAppHeight] = useState<number | null>(null);
  const [keyboard, setKeyboard] = useState(0);
  const [drawerW, setDrawerW] = useState(drawerWidthNow);
  const [railY, setRailY] = useState(130);

  const sync = useCallback(() => {
    const viewport = window.visualViewport;
    setWide(isWideNow());
    setDrawerW(drawerWidthNow());
    /* A pinch-zoomed page reports a smaller visual viewport; that is not a keyboard. */
    if (viewport && viewport.scale > 1.05) return;
    setAppHeight(Math.round(viewport?.height || innerHeight));
    setKeyboard(viewport ? Math.max(0, Math.round(innerHeight - viewport.height - (viewport.offsetTop || 0))) : 0);
  }, []);

  /** The drawer card starts below whatever the top rail actually measures. */
  const layoutRail = useCallback(() => {
    const app = appRef.current;
    const top = topRef.current;
    if (!app || !top) return;
    const offset = top.getBoundingClientRect().bottom - app.getBoundingClientRect().top;
    const next = Math.round(Math.max(0, offset));
    setRailY((current) => (current === next ? current : next));
  }, [appRef, topRef]);

  useEffect(() => {
    sync();
    const onResize = () => {
      sync();
      layoutRail();
    };
    addEventListener('resize', onResize);
    window.visualViewport?.addEventListener('resize', sync);
    window.visualViewport?.addEventListener('scroll', sync);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(layoutRail);
      if (topRef.current) ro.observe(topRef.current);
      if (appRef.current) ro.observe(appRef.current);
    }

    return () => {
      removeEventListener('resize', onResize);
      window.visualViewport?.removeEventListener('resize', sync);
      window.visualViewport?.removeEventListener('scroll', sync);
      ro?.disconnect();
    };
  }, [appRef, topRef, sync, layoutRail]);

  useLayoutEffect(layoutRail, [layoutRail]);

  const cssVars = useMemo<CSSProperties>(
    () =>
      ({
        ...(appHeight ? { '--appH': `${appHeight}px` } : {}),
        '--kb': `${keyboard}px`,
        ...(wide ? { '--drawerW': `${drawerW}px` } : {}),
        '--railY': `${railY}px`,
      }) as CSSProperties,
    [appHeight, keyboard, wide, drawerW, railY],
  );

  return useMemo(
    () => ({ wide, appHeight, cssVars, layoutRail, drawerWidth: drawerWidthNow, isWide: isWideNow }),
    [wide, appHeight, cssVars, layoutRail],
  );
}
