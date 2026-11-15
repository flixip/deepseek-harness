---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-07-subagent-catalog-retirement

English | [中文](2026-11-07-subagent-catalog-retirement.zh.md)

## Summary

Adds the parent-owned `subagent/retirement` Session event: one last-wins toggle per direct child that hides or restores that child in catalog listings.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-07-subagent-catalog-retirement
baseline: false
changes:
  - root: "event:subagent/retirement"
    previous: null
    after: "69e823a088c2ab256c463daa6ce02f6b5424738dd97b5c8dd96308e2850e8d5f"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Readers that predate the event reject the log unless the envelope marks it ignorable, because `subagent/retirement` is a required known event in this build. Within this build the fact only changes listing visibility: catalog membership, the child Session, and every projection that does not fold it are unchanged, so an absent fact means the child stays listed.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/subagent/subagent/tests: 515 cases, retirement projection, setCatalogChildRetired, setChildRetired and listChildren filtering pass.

<a id="dev-note"></a>
## Dev Note

None.
