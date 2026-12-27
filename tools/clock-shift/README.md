# clock-shift: run the unit suite with the wall clock moved

1. `FAKE_NOW=2027-01-15T12:00:00Z npx vitest run --config tools/clock-shift/vitest.config.ts [test/some.test.ts]`: the clock starts there and runs on; a test's own fixed clocks and fake timers stand, only defaults move (one suite at a time; ~5 min whole).
2. Try a day later, three weeks later and six months later (2026-12-24, 2027-01-15, 2027-07-01 on 23 December 2026) with the real clock as the baseline; a file that fails only when shifted keeps a default `new Date()` next to a fixed clock (23 December: `job-payments-p4`, `hand-over-counts-hc2`).
3. Three files fail under any shift and are not the tests' clocks: `restart-mark` (file mtime), `seat-images` and `linux-seats-p1` ("born after the click") compare `Date.now()` with a file's own time, which the file system keeps real.
4. It reaches about 190 days; a test that fixes its clock in the future of the wall clock is the other direction, not run.
