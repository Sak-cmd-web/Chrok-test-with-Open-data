# Chrok frontend

React + TypeScript + Vite frontend for Chrok’s flood-aware Phnom Penh routing
prototype. This repository currently contains only the static frontend; its
forecast and route values are bundled demo data.

## Commands

Run these from `frontend/`:

```bash
pnpm install
pnpm dev
pnpm typecheck
pnpm build
pnpm preview
```

Vite writes the production static site to `frontend/dist/`.

## User flow

1. `App.tsx` reads the current tab session through `useSession`.
2. A signed-out visitor sees the complete login, registration, recovery,
   verification, reset, and Google prototype UI.
3. A valid email/phone plus any non-empty password starts a clearly labelled
   **demo session**. Values are validated, then discarded; no account is
   verified and no credentials are stored or compared.
4. The authenticated view lazy-loads the 3D flood map.
5. Logout from the profile menu or sheet/drawer clears only the session.
   Theme and language preferences remain.

The session is stored in `sessionStorage` under `chrok-session`, so a refresh in
the same tab stays signed in. Other temporary map state remains in memory.

## Source layout

| Path | Responsibility |
| --- | --- |
| `src/App.tsx`, `src/main.tsx` | Session gate, lazy map loading, React entry |
| `src/pages/LoginPage/` | Auth screens, validation, OTP, Google dialog, ambient UI |
| `src/pages/MapPage/` | Map UI, reducer, commands, panels, sheet/drawer, navigation HUD |
| `src/lib/map/` | MapLibre controller, camera, layers, markers and navigation simulation |
| `src/lib/` | Flood-risk, geometry and route-service logic |
| `src/hooks/` | Session, theme, toast, viewport and bottom-sheet hooks |
| `src/services/` | Backend seams for auth, session and flood data |
| `src/data/` | Bundled places, flood spots, traffic roads and fallback routes |
| `src/i18n/` | English/Khmer copy and formatting |
| `src/styles/` | Preserved auth and map styles |
| `public/` | Manifest, service worker and app icon |

The auth and dashboard styles both contain global selectors from their original
standalone pages. Each page therefore mounts its own inline style block, so the
two visual systems do not leak into one another.

## Backend seams

### Authentication

`src/services/authService.ts` selects an `AuthAdapter` through `src/config.ts`.
The current `demoAuth` adapter returns a session only for `signIn`; register,
recovery, reset and Google return `backend_required`.

A future adapter must implement the interface in `authTypes.ts`. Production
authentication should use secure, HTTP-only cookies; never place tokens or
credentials in `chrok-session`.

### Flood predictions and routes

`src/services/floodData.ts` currently exports bundled demo data. A future model
API can replace the flood depths at +0/+15/+30/+45 minutes and route paths
without changing the panels or MapLibre layer components. `routeService.ts`
owns route building, ETA and maximum-water calculations.

No rainfall/routing backend is connected in this frontend release.

## PWA and deployment

The production-only PWA registration loads `public/sw.js`. Its network-first
same-origin strategy avoids hiding new Vite bundles behind stale cached code,
while OpenFreeMap assets are runtime cached for previously viewed areas.

Figma Make lifecycle scripts install from `pnpm-lock.yaml`, serve the Vite app,
and deploy `frontend/dist/` with the static adapter.
