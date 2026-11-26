---
inclusion: always
---

# Product: Exorcist

Exorcist is a ghost hunter for runaway AI agents.

## Problem
Teams run many AI agents. Each agent calls LLMs (OpenAI, Anthropic, Gemini, local models) on behalf of a customer. Nobody can see which agent or customer is spending money, and one looping agent can burn a month's budget overnight. Existing tools show the bill after the money is gone.

## What Exorcist does
1. Sits between agents and LLM providers as a small proxy.
2. Prices every call from real token usage and records it in a ledger, tagged with `agent_id` and `customer_id`.
3. Checks the budget **before** forwarding a call. If the call would break the budget, it refuses with HTTP 402 and marks the agent as **banished**.
4. Shows a live "séance" dashboard: each agent is a ghost whose glow grows with its spend. Banished ghosts fade out.
5. Exposes an MCP server so an AI assistant can ask "who is haunting customer X?" and banish or resurrect agents.

## Who it's for
Small teams and solo developers shipping AI agents who need hard budgets per agent and per customer, without sending prompts to a third-party SaaS. It runs locally or self-hosted.

## Hackathon context
- Kiroween 2026, category **Frankenstein**: it stitches four LLM providers, an MCP server, a pricing ledger and a live WebSocket UI into one app.
- Also entered for **Best Startup Project** (the founder builds Silvanexum, spend control for AI agents) and **Best Demo**.
- Judges must be able to run it **without API keys**: mock-provider mode is a first-class feature, not an afterthought.

## Tone
Spooky theme in names and UI copy (ghosts, séance, banish, resurrect, haunting), but the numbers and logic are serious and exact. Never let the theme hide what a number means.
