# Handover: work queued after PR #12

Written 2026-12-11 when development and verification move to the boat's NVIDIA Jetson computer.
This branch holds notes only; it is not meant to be merged.

## PR order

Open one PR at a time, each after the one before has merged. Each branch below is built on PR
#12's commits, so rebase it on `main` once #12 has merged.

| #   | Branch                            | Head      | What it does                                                                                      |
| --- | --------------------------------- | --------- | ------------------------------------------------------------------------------------------------- |
| 1   | `claude/chart-range-1796937027`   | `c628689` | Chart shows only warnings within a set range (100 NM default) of the boat or its route; plan §7.1 |
| 2   | `claude/ends-wrongly-1796937841`  | `1437735` | Self-review B1–B4, B7: cancellations that do not cancel now, misread end years                    |
| 3   | `claude/read-identity-1796938241` | `cfd74b9` | C1, C2, C4: one empty list held back, wrong page or layer refused, amended text taken; plan §6.1  |
| 4   | `claude/hostile-input-1797020620` | `973750f` | Size, time and memory limits for hostile sources; PR text in `hostile-input-pr-description.md`    |

After those: the findings in `self-review-findings.md` that no branch fixes yet: A1–A10 except
A5 and A6, which #4 covers; B5, B6, B8, B9; C3, C5–C10. Some were fixed on `main` after the notes
were written (A1 by `6b750e8`), so check each against `main` first.

## Review rules in force

- CodeRabbit gives one review per hour, and only on request. Post `@coderabbitai review` first;
  if nothing happens, post `@coderabbitai full review`.
- A finding about a parser wording that appears in no fixture under `fixtures/` and in no
  published warning, and is not a crash, super-linear cost or dropped warning or text, is
  hypothetical. Reply saying so, ask CodeRabbit to stop, and resolve it without a code change.
  `.coderabbit.yaml` states the rule.
- Fix every other finding. Merge when a full review of the head has no other findings, CI is
  green and no review thread is unresolved.

## Decisions waiting for the owner

- PRs in `signalk-underkeel` and `signalk-route-planner` to finish W5.
- A live Freeboard-SK trial to finish W1.
- Stryker mutation testing as a dev dependency.
- Drawing points instead of a guessed circle when a radius cannot be tied to one position.

## Node version on the boat

Signal K runs in a container with Node 26, so the host's glibc does not matter. `package.json`
allows it (Node 22 or later), but CI tests Node 22 and 24 only. Add 26 to the matrices in
`.github/workflows/ci.yml` and `plugin-test.yml` so CI covers what the boat runs.
