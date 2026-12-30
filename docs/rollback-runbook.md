# Rollback runbook — retained previous images (R33, gap-hunt #7)

One page. The mechanism: every deploy's three app images are
tagged with the deploy head and stay on the host, so undoing a
bad deploy is a retarget + restart, never a rebuild under
pressure. Execution still needs the owner's go naming the batch;
this page is the procedure once that go exists.

## Image naming (docker-compose.prod.yml)

```
${GA_IMAGE_PREFIX:-gestionauto}-backend:${GA_IMAGE_TAG:-latest}
${GA_IMAGE_PREFIX:-gestionauto}-admin:${GA_IMAGE_TAG:-latest}
${GA_IMAGE_PREFIX:-gestionauto}-frontend:${GA_IMAGE_TAG:-latest}
```

- `GA_IMAGE_PREFIX` is per stack (`ga-<slug>` from the provision
  pack) so copy-per-client stacks on one host never collide.
- `GA_IMAGE_TAG` is the deploy head. It moves together with
  `GIT_COMMIT` (the bake-only stamp, R29): set **both** to the
  same head in Coolify env before every redeploy. A deploy that
  leaves `GA_IMAGE_TAG` unset overwrites `latest` and retains
  nothing — that deploy has no rollback target.

## Every deploy (retain the previous head)

1. Before deploying head B over head A, prove A's images are
   retained and alias them `previous` (dry-run first):

   ```bash
   node scripts/rollback.mjs retain --tag <headA> --prefix ga-<slug>
   node scripts/rollback.mjs retain --tag <headA> --prefix ga-<slug> \
     --execute --confirm <headA>@ga-<slug>
   ```

   If an inspect step fails, A was never tagged: retention
   starts at B, and A cannot be rolled back to. Say so in the
   deploy record instead of discovering it during an incident.
2. Set `GA_IMAGE_TAG=<headB>` and `GIT_COMMIT=<headB>` in
   Coolify env, redeploy once, run deploy-verify with
   `--expect-commit <headB>`.
3. Keep A until B has soaked. Only then prune older tags by
   hand (`node scripts/rollback.mjs prune-plan --keep
   <headB>,<headA> --prefix ga-<slug>` prints what would go;
   the script never deletes).

## Rollback (bad batch passed verify, misbehaves in real use)

1. Dry-run the plan and read it:

   ```bash
   node scripts/rollback.mjs plan --to <headA> --prefix ga-<slug>
   ```
2. Execute it on the host (Coolify's UI alone cannot do this:
   a Coolify redeploy rebuilds from source at the current git
   head, which is the bad batch):

   ```bash
   node scripts/rollback.mjs plan --to <headA> --prefix ga-<slug> \
     --execute --confirm <headA>@ga-<slug>
   ```

   That inspects the three retained `<headA>` images, then
   `docker compose up -d --no-build bc-backend bc-admin
   bc-frontend` with `GA_IMAGE_TAG=<headA>`. Mongo, redis,
   mailpit and every volume are untouched; nothing is built.
3. Set `GA_IMAGE_TAG=<headA>` and `GIT_COMMIT=<headA>` in
   Coolify env as well, or the next Coolify redeploy rebuilds
   the bad head over the rollback.
4. Verify: `/health` commit and admin/frontend `/version.json`
   commits all equal `<headA>`, then deploy-verify
   `--expect-commit <headA>` exit 0, then the money-path smoke
   (search → booking → staff notification).

## When rollback is NOT safe

- **Data migrations are forward-only.** If the bad batch
  migrated schema/data, the previous code may not read the
  migrated data. That batch is not rollback-safe: restore from
  the pre-deploy backup instead
  (`docs/backup-restore-runbook.md`) and name the batch
  non-rollback-safe in its deploy record **before** deploying.
- Env changes shipped with the batch (brand, SMTP, flags) stay
  changed until reverted in Coolify env; image rollback does
  not revert env.
- A first deploy has no previous head. Retention starts at the
  second tagged deploy.

## Drill (prove it before the bad day)

On a seeded/throwaway stack, never production:

```bash
node scripts/rollback.mjs drill --from <headB> --to <headA> --prefix ga-<slug>
```

prints the full deploy-A → retain → deploy-B → rollback-to-A
sequence. Execute the rollback step there and prove
`/health` + `/version.json` report A and deploy-verify passes
with `--expect-commit <headA>`, with no image built during the
rollback half. Record the drill date/head in the round record.
