# Design: Séance dashboard

## Stack
Vite, React and TypeScript, served by the Hono server as static files in production (`packages/dashboard/dist`). Dev mode proxies `/api` and `/ws` to the server.

## Components
- `App`: layout with the top ticker, the ghost grid and the events panel.
- `useSeance()` hook: initial fetch, WebSocket subscription, reconnect with exponential backoff (1s to 30s), and a reducer holding `agents`, `budgets`, `spend` and `events`.
- `GhostCard`: SVG ghost with CSS custom property `--glow: 0..1` driving the drop-shadow blur and opacity. A `restless` class (≥0.8) runs the flicker keyframes. A `banished` class runs the snuff keyframes, then the static faded state.
- `BudgetEditor`: a small modal for scope, id, limit (USD) and period.
- `EventsPanel`: the last 20 events.
- `CustomerTicker`: today's spend per customer.

## Visual tokens
- `--bg: #0b0910`, `--panel: #16121f`, `--text: #ece8f5`, `--muted: #a49cb8`, `--glow: #7CFFB2` (spectral green), `--danger: #ff4d5e`.
- Typeface: system UI for numbers and one open-license display font (e.g. "Creepster" from Google Fonts, used only in headings).

## Accessibility
- All animations are wrapped in `@media (prefers-reduced-motion: no-preference)`.
- The status label is always present as text (active / restless / banished).
- Buttons have visible focus rings.

## Testing
- Reducer unit tests: event sequences produce the correct state.
- Manual browser check at 375px and 1440px, with screenshots saved to `docs/screens/` for the README and video.
