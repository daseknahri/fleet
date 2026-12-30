# Schema migrations (ledger runner, R35)

Copy-per-client means every schema/data change lands on N databases.
This folder is how a change proves it landed on each copy.

## Run

From the repo root, with `BC_DB_URI` pointing at the target copy:

```bash
node backend/migrations/run.mjs            # dry-run plan (default, writes nothing)
node backend/migrations/run.mjs --apply --confirm <database-name-as-printed>
```

- Dry-run is the default. `--apply` refuses unless `--confirm` names
  the database the URI actually points at (a typo'd URI must not
  migrate the wrong client).
- Applied migrations are recorded in the `SchemaMigration` ledger
  collection: `name` (unique), `hash` (sha256 of the definition),
  `appliedAt`, `baseline`. A re-run is a no-op.
- A hash mismatch (an applied migration was edited) or a ledger row
  this code does not know (copy ahead of the deployed head) refuses
  loud. Never edit an applied migration; add a new one.
- Run dry-run + apply after first deploy of a new copy and on every
  update batch that ships a migration, on every client copy. The
  provision checklist carries the step.

## Add a migration

Append to `MIGRATIONS` in `ledger.mjs` (order is array order, names
`NNNN-short-slug`, never reused):

```js
{
  name: '0003-example-backfill',
  description: 'What and why, one or two lines.',
  up: async (db) => {
    // Raw mongodb driver. MUST be idempotent (a re-run after a
    // mid-run failure resumes here) and non-destructive.
  },
}
```

Rules: additive/backfill-shaped only. Anything that deletes,
renames or rewrites money needs its own owner ruling, a verified
backup first, and usually a two-step (add new, backfill, switch
reads, drop old in a later batch) - not a single destructive `up()`.

## Baseline entries

The two 2026-12-04 one-off scripts predate the ledger:

- `0001-ps-w1-2026-12-04` - pilot-specific data surgery. Recorded
  as baseline, **never executed** by the runner (a fresh copy never
  had that TEST car; executing would abort). Its hash is the legacy
  script's bytes, so editing the script after baselining refuses.
- `0002-w11c-2026-12-04` - idempotent seed
  (`bookingReservationVersion: 0` on live cars missing it). Its
  `up()` performs the seed, so a copy that never ran the one-off
  gets the data and a copy that did sees a no-op.

The legacy scripts stay in this folder as the historical record;
new changes go through the registry, not new one-off scripts.
