# ADR-007: Compiled journey format v1 and replay rules

- **Status:** Accepted
- **Date:** 2026-12-29
- **Deciders:** Brennan Romance

## Context

[ADR-003](./0003-ai-at-authoring-deterministic-replay.md) splits GhostRider into an AI recording path and a replay path with no AI. [ADR-006](./0006-trace-format-v1.md) locked the trace, the agent's record of what it did. M2 built the other half: the compiler that turns a trace into something a runner can replay every few minutes, the replay engine, and a readable Playwright script.

The compiled journey is stored as `journey_versions.steps`, rows that are never updated, and every scheduled run reads it. Like the trace, it should now stop moving. M2 also made decisions that differ from the v1 spec, recorded here.

## Decision

The compiled journey format is **locked as v1**, defined as Zod schemas in [`packages/shared/src/compiled.ts`](../../packages/shared/src/compiled.ts). `compileTrace()` in `packages/compiler` is the only thing that writes it.

### What's in it

A journey is its goal, the trace it came from, the secrets it needs (so a run with a missing secret is GhostRider's fault, found before opening a browser), and its steps. Each step has:

- **`intent`**: the English line from the recording, shown in alerts.
- **`action`**: the same six actions and four assertions as the trace, minus `done`, which a replay doesn't need.
- **`changesUrl`**: this step led to another URL in the recording, so a replay requires it again before moving on. Without it, a replay could act on, or pass an assert against, the old page.
- **`responses`**: requests the step must make and get a success for (status below 400). The compiler infers them from the requests recorded during the step: only changes (not GET/HEAD/OPTIONS), on the same site, that succeeded. IDs in paths become `*`.
- **`traceStep`**: the trace step it came from, or null for the step that opens the start URL, which the compiler adds so a site that's down fails at step 0.

### Compiler rules

- Only a `succeeded` trace with at least one passing assert compiles. Failed steps are dropped: they're the agent finding its way.
- Asserts in a row look at the same page, so one covered by its neighbor is dropped ("item left" next to "1 item left").
- A target picked by position (`nth`) becomes **`near`** when text in the same card identifies it and the user wrote that text in the goal: "the Add to cart near Sauce Labs Backpack". The recorder finds the text before acting, so it's in the trace.
- Compiling is pure: the same trace always gives the same journey.

### Replay rules

- Runs the compiled steps directly. The generated Playwright script is for people; a worker never runs generated code.
- Before each step, waits for the page to settle the way the recorder did.
- Stops at the first failing step. A run is **passed**, **failed** (the site didn't do what it did in the recording: alerted) or **errored** (GhostRider's problem, such as a missing secret or a crashed browser: never alerted as a site failure).
- `{{run.id}}` is a new value on every run, for things a journey must create fresh, such as a signup email. The run reports the value it used.
- `packages/replay` can't import an LLM client: a test pins everything it depends on.

### Versioning

`compiledFormatVersion` is the literal `1`. Adding an optional field doesn't change it; a breaking change bumps it, and a stored journey is recompiled from its trace (traces are kept as long as their versions, per the data model). Version 0 only existed during M2 and isn't supported.

## Differences from the v1 spec

- **No fallback selectors.** The spec has each step record "its chosen selector and fallbacks". Using a fallback when the main selector fails is a silent self-heal: the run passes against an element the recording never touched. Healing belongs to M6, where it's always disclosed. Until then a changed element fails the run.
- **Network assertions are inferred, not authored.** The agent has no network assert; the compiler derives them from recorded requests. Reads are left out because pages poll and prefetch, and other sites (analytics, payments) because they aren't the journey's.
- **Value chaining is `{{run.id}}` only.** Reading a value from the page and reusing it later (an order number) needs a new agent action. It waits until a real journey needs it.

## Consequences

**Positive**

- A run needs nothing but the compiled journey and the secrets: no LLM, no trace.
- Old traces can be recompiled with a better compiler, without paying to record again, as long as they recorded what the compiler needs.
- The generated script is checked against the replay: tests run both on working and deliberately broken pages and require the same result at the same step.
- Acceptance: the eval set's recordings replay 10× each with no LLM, by `pnpm --filter @ghostrider/agent eval:replay` (reports in `packages/agent/eval-results/replay-*.md`).

**Negative**

- Exact names and inferred network checks make a journey sensitive to change: renaming a button, or moving an endpoint, fails it. That's deliberate until M6.
- A site's own analytics calls, if sampled or batched, could become network checks that sometimes don't happen. Watch the false-alert rate.
- The script relies on Playwright's auto-waiting, not the replay's settle wait, so it can be flakier than the replay on slow sites.

## Alternatives considered

- **Run the generated script in the worker.** Simpler to explain, but it means executing generated code, and per-step results would have to be parsed out of a test runner's report.
- **Replay the trace directly.** It works for a clean recording, but fallbacks to fix, network checks and run ids would then live in the trace, which records what happened and shouldn't change.
- **Ask the agent to write network asserts.** It doesn't see the network, and a check it can't observe would be a guess.
