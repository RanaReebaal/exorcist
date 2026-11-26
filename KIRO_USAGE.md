# How Kiro built Exorcist

Running notes, written during the build. They become the Devpost "how Kiro was used" write-up.

## Kiro surfaces used
- IDE:
- CLI:
- Web / Crew:

## Spec-driven development
Four specs in `.kiro/specs/`: `proxy-ledger`, `budget-guard`, `seance-dashboard`, `mcp-and-demo`.
- How the specs were structured:
- What changed when Kiro worked from specs instead of free prompts:

## Steering
- `product.md` (always), `tech.md` (always), `haunted-ui.md` (only for dashboard files).
- The change that made the biggest difference:

## Hooks
- `pbt-on-pricing-change`: runs property tests when money logic changes.
- `secret-scan`: catches keys before they reach git.
- `readme-sync`: keeps the README honest.
- What each one actually caught:

## Property-based testing
### Bugs caught by property-based tests
- (date) ...

## MCP
- MCP servers connected to Kiro during the build:
- What MCP made possible:

## Real-world checks (not mocks)
| Date | What was run | Result |
|---|---|---|
| | One real call each to OpenAI / Anthropic / Gemini / local; cost vs provider usage | |
| | MCP tools from MCP Inspector and from Kiro | |
| | Dashboard in browser at 375px and 1440px | |
| | Mock demo: loopy-agent banished within 60s, 3 runs | |

## Pre-existing code disclosure
- Open-source libraries only (listed in package.json). No code copied from earlier projects.
