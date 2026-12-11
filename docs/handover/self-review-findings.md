# Self-review findings, 2026-12-10 (three independent reviewers; full reports are in the session transcript)

## A. publish / api / lifecycle (reviewer 1) — each verified by probe unless noted

A1 notifications.ts:82-85 (+relevance.ts:111, watch.ts:166-169): warning in force that loses its shape is ended as "no longer near the boat" while boat is inside. Inv 3,4. Fix: keep notice for in-force warning with no shape, or end with "position no longer known".
A2 distance.ts:185-190 `pieces` (relevance.ts:129): route legs measured as straight lon/lat lines, not great circle; warning on track at mid-leg missed (1.7 NM off on 168 NM leg, 207 NM on 2172 NM). Fix: cut legs along great circle; state in plan §7.2.
A3 vessel.ts:109-124 `activeRoute`: goto-point (activeRoute null, nextPoint set) not checked; approach leg to first waypoint not checked; non-object Course answer reads as "no route" instead of failed.
A4 service.ts:197-205, status.ts:39-49, watch.ts: nothing says boat/queried area is outside every read source's service area; reads as current with 0 warnings. Inv 3 (2).
A5 service.ts:203-204, index.ts:183-191: service/REST hand out live store objects; consumer mutation unlocates a stored warning. Fix: deep-freeze on entry or copy out.
A6 relevance.ts:110-132, distance.ts:253-270: 5000 warnings + 2000 NM route = 599 ms per evaluation, every second (budget 5 ms). Fix: pieces once per route, shape boxes, prefilter by route box.
A7 index.ts:264-274, 209-234: start() that throws inside startRuntime leaves timers/pollers/subscription running (forced throw only).
A8 watch.ts:146-174: evaluate() after stop() raises notifications again (latent; reached via A7).
A9 vessel.ts:31-38: vessel position with missing/unparseable/future timestamp is never stale.
A10 distance.ts:41-57,121-136: polygon round a pole or with edge >180° lon reads boat as outside (no current source can produce). Fix: refuse such shapes at read, mark unlocated.
A-minor resource-query.ts:92: listResources({limit: 0.5}) returns nothing.

## B. time / identifier / cancellation (reviewer 2) — verified by probe

B1 sjofartsverket.ts:214-221 issueTime + warning-text.ts:92: issue year from identifier yy alone; a /26 warning entered after 00:00 on 1 Jan 2027 (010030 UTC JAN, cancel 051200 UTC JAN) gets end 2026-01-05 → expired while listed. ENDS WRONGLY. Fix: do not use a yearless end more than a few days before the page stamp; place at/after stamp or leave open. (Do not move issue year: test "a /26 warning still listed a year later keeps its issue year".)
B2 warning-text.ts:90-91 + dtg.ts:17,28: issue time unreadable → any 2/4 digits after month kept as year ("DEC 09 DEC 0800-1400" → 2009; "DEC 0800-1400" → year 0800; "DEC 25." → 2025; 0026 → 1926). ENDS WRONGLY. Fix: written end year before id.year is not this warning's year → read as yearless or drop.
B3 identifier.ts:63: cancellation without authority takes own authority but drops own series: Danish LOCAL 020 "Cancel nav warn 012/26" cancels national 012. CANCELS WRONGLY. Fix: carry own series or do not cancel.
B4 identifier.ts:50-53 CANCEL_WARNINGS: "DOES NOT CANCEL", "DO NOT CANCEL", "WILL CANCEL ... WHEN", "CANCEL NAV WARN 516/26 ON 121200 UTC DEC" all cancel at once and permanently; "516/26 AND 10/26 NM OF CABLE" cancels 10 too. CANCEL_AT (:74-77): "NAV WARN 516/26 CANCEL 051300 UTC DEC", "MAY CANCEL 051300 UTC DEC" set own end; "091100 UTC DEC OR 121200 UTC DEC" gives the 9th. Fix: refuse with NOT/WILL/IF/MAY before, or ON/AT/WHEN/DTG after the list.
B5 identifier.ts:64 keys.includes: quadratic in cancel list (80 000 keys 13 s). Fix: Set + cap.
B6 sjofartsverket.ts:312 copies.some(sameCopy): quadratic in paragraphs of one identifier (20 000 → 12.6 s); completeness :179,:187 quadratic too. Fix: Set key identifier+dtg+text; Map by index.
B7 sjofartsverket.ts:362 kept ??= mapped: of two copies of one key with different text the first wins, also when its end is earlier → ENDS EARLY. Fix: latest end of the copies, or none when one states none.
B8 identifier.ts:21: "(T)" read as series: 074(T)/26 and 074/26 are two keys; cancellation misses. Decide from a recorded page.
B9 wordings not read (keeps too long / misses cancel): "120-125/26", "120, 121 AND 125/26", "CANCELLED NAV WARN", "CANCELS", "CANCEL NAVWARN", "CANCEL NAV WARN NO 516/26", "CANCEL 516/26", "CANCEL THE GERMAN NAV WARN" (key THEGERMANNAVWARN), "ST. PETERSBURG"; times "121200Z DEC 26", "12 DEC 1200 UTC", "121200 UTC DECEMBER", "122400 UTC DEC", thin space, line break before month, "CANCEL THIS MSG: ...". A number after the month reads as a later year with issue known ("DEC 30 NM SOUTH" → 2030, "DEC 2100-2300 UTC" → 2100).

## C. sources / store (reviewer 3) — verified by probe unless noted

C1 reduce.ts:44-46,188-199; niord.ts:290-329; traficom.ts:69-85: one empty answer (HTTP 200 "[]" / features:[] numberMatched:0) withdraws every warning of a source. Inv 1. Fix: withdraw only after absence from two consecutive complete reads, or at least when one read would withdraw all. Needs plan §6.1 decision.
C2 reduce.ts:62-84 (line 71): incomplete read keeps old text and old position when amended text has fewer shapes. Inv 4,5. Fix: keep previous shapes only when text unchanged, or when adapter marks observation partial.
C3 traficom.ts:200-222: new warning read while one layer fails shown by other layers' shapes with no label. Fix: when any layer failed, give every observation of that read an unlocatedReason naming the layer.
C4 sjofartsverket.ts:167-191, traficom.ts:58-86: no check the answer is the page/layer asked for (VHF page at NAVTEX address withdraws 23). Fix: require page's own h1 / feature id prefix `<layer>.`.
C5 sjofartsverket.ts:302-321,355-363: two paragraphs with one identifier and different texts: first kept, other dropped, read complete. Fix: differing copies make read incomplete, or keep shapes of every copy.
C6 quadratic work not covered by 973750f: sjofartsverket.ts:312, :179,:187 (40 000 paragraphs 31 s); niord.ts:69-72,90-132 (20 000 descs 8.2 s).
C7 sjofartsverket.ts:265,273; codec.ts:51-53,147,269-299; adapter.ts:36-46: warning "1/9999" + "CANCEL THIS MSG 010000 UTC JAN" → validUntil year 10000 → warnings.json unreadable at next start → all stored warnings dropped. Fix: safeRead refuses what codec would refuse; decode record by record.
C8 poller.ts:55,:30-34: an incomplete read (unmappedItems) counts as failed for backoff: up to 2 h between reads. Fix: back off only on timeout/network/httpStatus/tooLarge.
C9 project.ts:77-87: merged warning takes shapes from a report whose source has withdrawn it. Fix: scan live reports first.
C10 coverage.ts:36: clock behind last complete read → source reads "current". Fix: completeMs > nowMs is stale with reason.

## D. parser geometry (my own fuzzing): fixed on PR #12 by src/text/residue.ts (unread text next to a position breaks its list).

## Planned PR order after #12: (1) hostile-input rebase (973750f) + B5,B6,C6,C7; (2) ends/cancels wrongly: B1,B2,B3,B4,B7, C1,C2,C4,C5; (3) publish: A1-A10, C3,C8,C9,C10; (4) range filter feature (user request); B8,B9 as wording follow-ups.
