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

- CodeRabbit gives one review per hour, and only on request: post `@coderabbitai full review`.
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

## Jetson Node version

`package.json` requires Node 22 or later. The official Node 22 Linux arm64 build needs glibc
2.28. The original Jetson Nano's JetPack 4 is Ubuntu 18.04 with glibc 2.27, so that build will
not run there. A Jetson Orin Nano on JetPack 5 or 6 (Ubuntu 20.04 or 22.04) runs it. Check with
`ldd --version` before installing.
