# Security policy

## Reporting a vulnerability

Report privately through
[GitHub Security Advisories](https://github.com/nacmonad/presidio-web/security/advisories/new).
Please do not open a public issue for anything exploitable. Expect an acknowledgement within a
week; this is a small project, and that estimate is honest rather than contractual.

Useful in a report: affected version, the runtime it reproduces on, a minimal reproduction, and
what an attacker gains. **Do not include real personal data** — synthetic PII reproduces the
behaviour just as well.

## Scope

In scope:

- Code execution, prototype pollution or supply-chain issues in the published package.
- Catastrophic regex backtracking reachable from `analyze()` on attacker-supplied text.
- Anything in the library that opens a network connection or writes data off-process. It should
  never do either.

Out of scope, and worth understanding before reporting:

- **Missed detections and false positives are not vulnerabilities here.** This is a port held to
  Presidio's behaviour; where it agrees with Presidio it is doing its job, and a detection gap
  inherited from the reference belongs in an issue or upstream, not in an advisory.
- Whatever the surrounding system does with text after analysis. This library detects; it does not
  control your pipeline.
- Model artifacts hosted elsewhere. Enabling GLiNER fetches weights from wherever *you* point it.

## What the library does not do

`presidio-web` performs analysis in the calling process and opens no network connections, writes no
storage and emits no telemetry. If you observe otherwise, that is a security report and this policy
covers it.
