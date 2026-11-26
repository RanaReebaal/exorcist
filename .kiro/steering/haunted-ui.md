---
inclusion: fileMatch
fileMatchPattern: "packages/dashboard/**"
---

# Haunted UI rules

- Dark background (near-black with a faint purple tint), one accent colour for "spend glow" (spectral green), one for danger (blood red, used only for banished/over-budget).
- Each agent is a ghost card: a soft ghost shape (SVG), name, customer, model, spend so far, budget, and a glow whose intensity = spend / budget (0 to 1). At 80%+ the ghost flickers.
- Banished agents: candle-snuff animation (glow shrinks, ghost fades to 20% opacity, "BANISHED" stamp). A "Resurrect" button raises the budget and restores the ghost.
- A live spend ticker per customer at the top ("ACME has paid $0.84 to the spirits today").
- Every number shows real units (USD with 4 decimals for small amounts, tokens as integers). Theme words never replace units.
- Motion respects `prefers-reduced-motion`.
- Accessible: text contrast at least 4.5:1, every animation has a text equivalent (status label).
- No copyrighted fonts, images or sounds. Use system fonts or Google Fonts with open licenses, and hand-drawn SVG.
