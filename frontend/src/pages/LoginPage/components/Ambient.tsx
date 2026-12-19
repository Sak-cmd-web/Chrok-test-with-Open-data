import { useEffect, useRef } from 'react';

/** The animated storm / city-map backdrop, with a pointer parallax on desktop. */
export function Ambient() {
  const mapRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      if (!matchMedia('(pointer:fine) and (min-width:1024px) and (prefers-reduced-motion:no-preference)').matches) return;
      const x = (event.clientX / innerWidth - 0.5) * 10;
      const y = (event.clientY / innerHeight - 0.5) * 7;
      if (mapRef.current) {
        mapRef.current.style.transform = `perspective(900px) rotateX(${58 - y * 0.12}deg) rotateZ(${-12 + x * 0.08}deg) translate(${x}px,${y}px) scale(1.12)`;
      }
    };
    /* Pause the CSS animation while the tab is hidden. */
    const onVisibility = () => document.body.classList.toggle('paused', document.hidden);
    addEventListener('pointermove', onMove);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      removeEventListener('pointermove', onMove);
      document.removeEventListener('visibilitychange', onVisibility);
      document.body.classList.remove('paused');
    };
  }, []);

  return (
    <div className="ambient" aria-hidden="true">
      <div className="aurora aurora-a" />
      <div className="aurora aurora-b" />
      <div className="rain rain-a" />
      <div className="rain rain-b" />
      <svg className="city-map" ref={mapRef} viewBox="0 0 1200 900" preserveAspectRatio="xMidYMid slice">
        <defs>
          <linearGradient id="river" x1="0" y1="0" x2="1" y2="1">
            <stop stopColor="#3aa9ff" stopOpacity=".03" />
            <stop offset=".5" stopColor="#3aa9ff" stopOpacity=".25" />
            <stop offset="1" stopColor="#97d9ff" stopOpacity=".04" />
          </linearGradient>
          <filter id="routeGlow">
            <feGaussianBlur stdDeviation="6" result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          <pattern id="grid" width="64" height="64" patternUnits="userSpaceOnUse">
            <path d="M64 0H0v64" fill="none" stroke="#9bcfff" strokeOpacity=".07" strokeWidth="1" />
          </pattern>
        </defs>
        <rect width="1200" height="900" fill="url(#grid)" />
        <path
          className="water"
          d="M-90 510C150 410 250 570 430 465S760 280 940 388s218 23 350-34v280c-183 50-286 30-432-60s-272 16-430 88S117 690-90 765Z"
          fill="url(#river)"
        />
        <g className="roads">
          <path d="M55 773 261 602 420 552 623 383 787 352 980 136" />
          <path d="M-10 535 228 501 396 382 583 439 755 280 1077 236" />
          <path d="M150 82 285 276 330 521 484 708 726 852" />
          <path d="M515 45 492 249 583 439 662 657 909 804" />
          <path d="M862 24 787 352 838 552 1115 685" />
          <path d="M98 675 330 521 583 439 838 552 1132 496" />
          <path d="M285 276 492 249 755 280 980 136" />
        </g>
        <g className="nodes">
          <circle cx="285" cy="276" r="4" />
          <circle cx="330" cy="521" r="5" />
          <circle cx="492" cy="249" r="4" />
          <circle cx="583" cy="439" r="7" />
          <circle cx="755" cy="280" r="4" />
          <circle cx="787" cy="352" r="5" />
          <circle cx="838" cy="552" r="6" />
          <circle cx="662" cy="657" r="4" />
        </g>
        <path className="safe-route" filter="url(#routeGlow)" d="M98 675 330 521 396 382 492 249 755 280 980 136" />
        <g className="risk">
          <circle cx="583" cy="439" r="42" />
          <circle cx="838" cy="552" r="29" />
        </g>
      </svg>
      <div className="depth-plane" />
    </div>
  );
}
