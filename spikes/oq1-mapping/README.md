# OQ-1 mapping spike

Throwaway scripts that measure how much of the OVapi live feed maps to the archive's key
(operating day, train number, station code). Result: `docs/spikes/oq1-mapping-coverage.md`.
Outside the npm workspaces and outside `lint`, `typecheck`, `test` and `build`.

```
npm install                                   # root devDependencies: gtfs-realtime-bindings, csv-parse
export TRIPSIGHT_USER_AGENT='<name and contact URL of the project>'
node spikes/oq1-mapping/capture.mjs          # 24 h; stop and start again freely
node spikes/oq1-mapping/analyze.mjs > .cache/result.json
node --test "spikes/oq1-mapping/*.test.mjs"  # no network
```

- Downloads go to `.cache/` (ignored by git) and are never repeated. A feed request is never sent
  sooner than 600 s after the previous one, even across restarts.
- The operating day is the feed's `start_date`.
- Limit: the static GTFS file is downloaded once, so trips that exist only after the download are
  counted as unmapped. `analyze.mjs` reports the share per `start_date`.
- Needs the system `unzip` (marked `shortcut:` in `analyze.mjs`).
