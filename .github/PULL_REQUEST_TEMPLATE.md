## What this changes

<!-- And why. Commit messages here read as short postmortems on purpose: the reasoning is the
     expensive part to reconstruct later. -->

## Evidence

<!-- The number that proved it. What disagreed, what you compared against, what it reads now. -->

```
paste gate output
```

## Checklist

- [ ] `pnpm verify` passes — build, unit tests, all six Python-free gates at 0 mismatches
- [ ] `make regex-diff type-drift` passes, or this change cannot affect them
- [ ] No hand-written fixture. Anything in `fixtures/` came from `make oracle`
- [ ] If a gate was touched, I broke the implementation on purpose and confirmed the gate notices
- [ ] Any deliberate divergence from Presidio is measured, documented, and pinned by a test
