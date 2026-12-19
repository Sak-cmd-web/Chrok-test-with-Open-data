/** SVG path data for every icon. Static trusted strings, not user input. */
export const ICONS = {
 search:'<path fill="currentColor" stroke="none" d="M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/>',
 back:'<path d="M15 5l-7 7 7 7"/>',
 close:'<path d="M6 6l12 12M18 6L6 18"/>',
 layers:'<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/>',
 locate:'<path fill="currentColor" stroke="none" d="M12 8c-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4-1.79-4-4-4zm8.94 3A8.994 8.994 0 0 0 13 3.06V1h-2v2.06A8.994 8.994 0 0 0 3.06 11H1v2h2.06A8.994 8.994 0 0 0 11 20.94V23h2v-2.06A8.994 8.994 0 0 0 20.94 13H23v-2h-2.06zM12 19c-3.87 0-7-3.13-7-7s3.13-7 7-7 7 3.13 7 7-3.13 7-7 7z"/>',
 dir:'<path d="M12 2.5l9.5 9.5-9.5 9.5L2.5 12z" fill="currentColor" stroke="none"/><path d="M9 15.5v-3.5h6M13 9.5l2.5 2.5-2.5 2.5" stroke="var(--brand)"/>',
 moto:'<g fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M2 16c0-3.182 2.239-5 5-5s5 1.818 5 5z"/><path d="M5 8h4"/><path d="M10 16a3 3 0 1 1-6 0"/><circle cx="20" cy="17" r="2"/><path d="M16 8c1.333.638 4 3.174 4 7M15.99 5h.547c.984 0 1.888.58 2.344 1.503c.315.64 0 1.497-.896 1.497H15.99m0-3v3m0-3h-3.046m3.046 3c0 1.913-.212 8-3.99 8h5.666"/></g>',
 car:'<path fill="currentColor" stroke="none" d="m16 6l3 4h2c1.11 0 2 .89 2 2v3h-2a3 3 0 0 1-3 3a3 3 0 0 1-3-3H9a3 3 0 0 1-3 3a3 3 0 0 1-3-3H1v-3c0-1.11.89-2 2-2l3-4zm-5.5 1.5H6.75L4.86 10h5.64zm1.5 0V10h5.14l-1.89-2.5zm-6 6A1.5 1.5 0 0 0 4.5 15A1.5 1.5 0 0 0 6 16.5A1.5 1.5 0 0 0 7.5 15A1.5 1.5 0 0 0 6 13.5m12 0a1.5 1.5 0 0 0-1.5 1.5a1.5 1.5 0 0 0 1.5 1.5a1.5 1.5 0 0 0 1.5-1.5a1.5 1.5 0 0 0-1.5-1.5"/>',
 tuk:'<path fill="currentColor" stroke="none" d="M20 14.05v-1.32c0-.47-.16-.93-.46-1.29L15.6 6.72c-.38-.46-.94-.72-1.54-.72H4c-1.1 0-2 .9-2 2v7c0 1.1.9 2 2 2h.05a2.5 2.5 0 0 0 4.9 0h8.1A2.5 2.5 0 1 0 20 14.05M3.5 8c0-.27.23-.5.5-.5h3V12H3.5zm3 9.5c-.55 0-1-.45-1-1s.45-1 1-1s1 .45 1 1s-.45 1-1 1m6.5-2H9V14h2v-2H9V7.5h4zm2-7.16L18.05 12H15zm4.5 9.16c-.55 0-1-.45-1-1s.45-1 1-1s1 .45 1 1s-.45 1-1 1"/>',
 walk:'<path fill="currentColor" stroke="none" d="M14.12 10H19V8.2h-3.62l-2-3.33c-.3-.5-.84-.84-1.46-.84c-.18 0-.34.03-.5.08L6 5.8V11h1.8V7.33l2.11-.66L6 22h1.8l2.87-8.11L13 17v5h1.8v-6.41l-2.49-4.54l.73-2.87M14 3.8c1 0 1.8-.8 1.8-1.8S15 .2 14 .2S12.2 1 12.2 2S13 3.8 14 3.8"/>',
 swap:'<path d="M7 4v16M7 4L4 7M7 4l3 3M17 20V4M17 20l-3-3M17 20l3-3"/>',
 star:'<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>',
 share:'<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M8.2 10.8l7.6-4.4M8.2 13.2l7.6 4.4"/>',
 nav:'<path d="M12 2l7 19-7-4-7 4z" fill="currentColor"/>',
 shelter:'<path d="M3 11l9-7 9 7M5 10v10h14V10"/>',
 fuel:'<path d="M5 21V5a2 2 0 012-2h6a2 2 0 012 2v16M4 21h12M7 8h6M15 9h2a2 2 0 012 2v6a1.5 1.5 0 003 0V8l-3-3"/>',
 market:'<path d="M4 9h16l-1-5H5zM5 9v11h14V9M9 20v-6h6v6"/>',
 mall:'<path d="M6 7h12l1 14H5zM9 7a3 3 0 016 0"/>',
 drop:'<path d="M12 3s6 7 6 11a6 6 0 01-12 0c0-4 6-11 6-11z"/>',
 pin:'<path d="M12 21s7-6 7-12a7 7 0 00-14 0c0 6 7 12 7 12z"/><circle cx="12" cy="9" r="2.5"/>',
 cloud:'<path d="M7 18a4 4 0 01-.5-8 6 6 0 0111.5 2 3 3 0 01-.5 6z"/><path d="M8 21l1-2M12 21l1-2M16 21l1-2"/>',
 cube:'<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5"/>',
 up:'<path d="M12 20V5M6 10l6-6 6 6"/>',
 right:'<path d="M6 20v-8a4 4 0 014-4h8M14 4l4 4-4 4"/>',
 left:'<path d="M18 20v-8a4 4 0 00-4-4H6M10 4L6 8l4 4"/>',
 slleft:'<path d="M15 20v-7L8 6M8 12V6h6"/>',
 slright:'<path d="M9 20v-7l7-7M16 12V6h-6"/>',
 uturn:'<path d="M17 20V10a5 5 0 00-10 0v6M3 12l4 4 4-4"/>',
 flag:'<path d="M5 21V4M5 4h12l-2 4 2 4H5"/>',
 clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
 bell:'<path d="M6 16V11a6 6 0 0112 0v5l2 2H4zM10 21h4"/>',
 home:'<path d="M3 11l9-7 9 7v9a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1z"/>',
 download:'<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
 sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
 moon:'<path d="M20.5 14.3A8.5 8.5 0 019.7 3.5a8.5 8.5 0 1010.8 10.8z"/>',
} as const;

export type IconName = keyof typeof ICONS;

/** An icon as an SVG string, for DOM markers that are built outside React. */
export const iconSvg = (name: IconName, extra = ''): string =>
  `<svg class="i" viewBox="0 0 24 24" ${extra} aria-hidden="true">${ICONS[name]}</svg>`;

/** The compass needle; rotated by the map controller through #cmpS. */
export const COMPASS_SVG =
  '<svg class="i" viewBox="0 0 24 24" id="cmpS" style="stroke:none;width:26px;height:26px"><path d="M12 2.5l3.6 9.5H8.4z" fill="#EA4335"/><path d="M12 21.5L8.4 12h7.2z" fill="currentColor" opacity=".45"/></svg>';
