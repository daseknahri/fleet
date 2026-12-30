# Backup & restore runbook — Sauvegarde et restauration

GA Round 5 (P0). One command makes a backup **and proves it restores**
before anything is stamped as fresh. `BC_BACKUP_LAST_AT` is never set by
hand: a hand-stamped timestamp is exactly the fake this replaces.

---

## EN

### What a backup contains

`scripts/backup.mjs` writes one directory per run under `BC_BACKUP_DIR`:

```
ga-backup-2026-12-29_03-00-00-000Z/
  db.archive.gz     mongodump --archive --gzip of the app database
  manifest.json     counts, sha256, files manifest, env NAMES, drill result
  files/cdn/…       copy of the CDN/files dir, hash-verified after copy
```

- **Database**: `mongodump` archive. Tools come from a local
  `mongodump`/`mongosh` if present, else the `mongo:7.0.12` Docker image
  (`BC_BACKUP_MONGO_TOOLS=auto|local|docker`). The DB URI (password
  included) is passed via environment / a 0600 config file, never on a
  command line, and is redacted from logs and the manifest.
- **Files**: `BC_BACKUP_CDN_DIR` (prod: `/var/www/cdn/bookcars`, the `cdn`
  volume) plus optional `BC_BACKUP_FILES_DIRS` (comma list). Every file
  is listed in the manifest with size, mtime and sha256, copied, and the
  copy re-hashed. A configured-but-missing dir **fails the run**, and
  so does an **unset** `BC_BACKUP_CDN_DIR` (R27 gap-hunt #5: the old
  missing-default path stamped green with zero files backed up).
  `--allow-missing-files` is the only way past, as a deliberate ack
  recorded in the manifest - never the scheduled default.
- **Env**: names only (`BC_*`, `VITE_BC_*`, `SERVICE_*` + the names in
  `backend/.env.example`), so a restore knows what must exist again.
  Values are never written anywhere.

### The drill (why the stamp means something)

After the dump, the archive is restored into a **throwaway Docker
Mongo** (no ports, no volume, deleted afterwards) and every collection
count is compared exactly with the source counts captured before the
dump. Only on an exact match:

1. `manifest.json` becomes `status: "verified"` with the drill result;
2. `BC_BACKUP_LAST_AT` is stamped — value = the backup's **creation**
   time, not the drill time, so re-drilling an old backup
   (`--drill-only <dir>`) can never fake freshness;
3. retention pruning runs.

Any failure exits non-zero and leaves the previous stamp untouched. An
empty database refuses to stamp (`--allow-empty` only for a deliberate
empty provision). `--no-drill` exists for emergencies and **never**
stamps. `--drill-only` also re-hashes **every manifest file entry**
against `files/<label>/` before and after the restore drill: a file
deleted or tampered inside an existing backup dir fails the drill,
marks the manifest `failed`, and leaves the stamp untouched.

Writes during the dump can make counts differ and fail the drill
(fail-closed, by design): rerun in a quiet window, or set
`BC_BACKUP_OPLOG=true` on a replica set (prod `rs0`) for a
point-in-time archive + `--oplogReplay` drill.

### Stamp plumbing / health truth

`/health` reports `backup: { lastAt, ageHours, state }`:

| state | meaning |
|---|---|
| `missing` | no stamp — never backed up or not configured |
| `unknown` | stamp unparsable or >1h in the future (broken clock/job) |
| `stale` | older than `BC_BACKUP_MAX_AGE_HOURS` (default 36) |
| `ok` | fresh verified backup |

The stamp reaches the backend two ways: `BC_BACKUP_LAST_AT` env (compose
passes it through; updating it needs a backend restart/redeploy), or
`BC_BACKUP_STAMP_FILE` pointing at the file the backup job writes on a
shared volume (read by `/health` when the env stamp is empty — no
redeploy needed; preferred for scheduled jobs). Backup state does not
flip `/health` to 503 — a first deploy must still start — so **alert on
`state !== "ok"`**. The go-live pre-flight uses the same definition.
Since R33 the backend itself does that alerting: the health watchdog
on the 15-minute sweeper tick mails `BC_HEALTH_ALERT_EMAIL` (default:
the agency owner, then `BC_ADMIN_EMAIL`) when backup is stale /
missing (60-minute first-deploy grace), disk is low, or production
mail is catcher/missing — once per state per 24 h, after 2
consecutive ticks, with a recovery mail on fix and an in-app
notification + error log line (the mail-catcher alert cannot deliver
its own mail). `BC_HEALTH_WATCHDOG=off` disables it; production-only
by default. External monitoring on `state !== "ok"` stays welcome as
a second pair of eyes.

### Disk signal, lock takeover, free-space precheck (R28)

`/health` also reports `disk: { state, minFreePct, minFreeBytes,
volumes: [{ label, state, freeBytes, totalBytes, freePct }] }` for the
CDN, logs/backup-stamp and (when `BC_BACKUP_DIR` is set in the backend
env) backup volumes, via `statfs`. `low` = under 10% free or 1 GiB;
`unknown` = statfs failed. Like backup state it never flips HTTP to
503 — alert on `disk.state !== "ok"`, and `scripts/deploy-verify.mjs`
fails the deploy gate on `low` (and on `unknown` under `--deploy`).

A backup killed by reboot/OOM/`docker kill` no longer bricks the
schedule: `.backup.lock` carries pid + timestamp + hostname, and a
stale lock (older than `BC_BACKUP_LOCK_MAX_AGE_HOURS`, default 6h, or
same-host dead pid) is renamed aside and taken over with a loud log
line. A fresh/live lock still refuses. Before any dump/copy the job
runs a free-space precheck on `BC_BACKUP_DIR`: required free space is
the larger of `BC_BACKUP_MIN_FREE_BYTES` and (previous archive +
files-dirs bytes) x `BC_BACKUP_FREE_SPACE_FACTOR`; unknown free space
refuses too. Any refusal exits non-zero and leaves the stamp
untouched. `node scripts/backup.mjs --preflight` runs config + lock +
free-space checks only (no dump, no stamp) — wire it into monitoring
so a would-fail night is known before it happens.

### Configuration

| env | default | notes |
|---|---|---|
| `BC_BACKUP_DB_URI` / `BC_DB_URI` | — (required) | source; inside compose use the `mongo` host URI |
| `BC_BACKUP_DB_NAME` | from URI, else `bookcars` | |
| `BC_BACKUP_DIR` | `./backups` | put it on a volume that survives the app |
| `BC_BACKUP_CDN_DIR` | `/var/www/cdn/bookcars` | **required explicitly** (unset fails, R27); `--allow-missing-files` ack only |
| `BC_BACKUP_FILES_DIRS` | — | extra dirs, comma list |
| `BC_BACKUP_STAMP_FILE` | `<BC_BACKUP_DIR>/BC_BACKUP_LAST_AT.txt` | |
| `BC_BACKUP_ENV_FILE` | — | optional dotenv file whose `BC_BACKUP_LAST_AT=` line is updated |
| `BC_BACKUP_RETENTION_DAYS` | `14` | prune verified backups older than this… |
| `BC_BACKUP_RETENTION_MIN_KEEP` | `3` | …but always keep this many newest verified |
| `BC_BACKUP_MAX_AGE_HOURS` | `36` | health/pre-flight stale threshold |
| `BC_BACKUP_OPLOG` | `false` | `true` on replica set for point-in-time |
| `BC_BACKUP_DOCKER_NETWORK` | — | compose network so the tools container can reach `mongo` |
| `BC_BACKUP_MONGO_IMAGE` | `mongo:7.0.12` | match the server major version |
| `BC_BACKUP_LOCK_MAX_AGE_HOURS` | `6` | stale `.backup.lock` takeover threshold (R28) |
| `BC_BACKUP_MIN_FREE_BYTES` | `1073741824` (1 GiB) | free-space precheck floor (R28) |
| `BC_BACKUP_FREE_SPACE_FACTOR` | `2` | required free = max(floor, estimate x factor) (R28) |

Retention only ever deletes **verified** backups past both limits.
Unverified/partial dirs are kept and reported for manual review.
`--prune-only` and `--dry-run` preview without touching anything.

**Still an owner decision**: retention length and the off-host
destination. A backup that lives only on the VPS dies with the VPS —
copy `BC_BACKUP_DIR` off-host (object storage / another machine) after
each run; that copy step is deliberately not invented here.

### Scheduling (prod, Coolify host)

Run nightly from a Coolify scheduled task or host cron, on the compose
network, with the `cdn` volume and a backup volume mounted, e.g.:

```sh
docker run --rm --network <compose-network> \
  -v <cdn-volume>:/var/www/cdn/bookcars:ro \
  -v <backup-volume>:/backups \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -e BC_DB_URI -e BC_BACKUP_DIR=/backups \
  -e BC_BACKUP_CDN_DIR=/var/www/cdn/bookcars \
  -e BC_BACKUP_OPLOG=true -e BC_BACKUP_DOCKER_NETWORK=<compose-network> \
  node:26-alpine node /app/scripts/backup.mjs
```

(The drill needs Docker to start its throwaway Mongo — hence the socket
mount; restrict that task accordingly. On a plain host with Docker and
the repo checked out, `npm run backup` with the same env is enough.)

### Real restore (disaster)

`scripts/restore.mjs` (R29 gap-hunt #4) is the guarded restore path —
never improvise `mongorestore --drop` by hand on the prod host.

1. Stop the backend (no writes during restore).
2. Pick the newest `status: "verified"` backup and preflight it
   (read-only: manifest + archive sha256 + every files entry
   re-hashed + target identity printed; writes nothing):
   ```sh
   node scripts/restore.mjs <BC_BACKUP_DIR>/ga-backup-<timestamp> --preflight
   ```
   (`--dry-run` is the same read-only check. Config is the backup
   job's env: `BC_BACKUP_DB_URI`/`BC_DB_URI`, `BC_BACKUP_DB_NAME`,
   `BC_BACKUP_DIR`, `BC_BACKUP_CDN_DIR`, mongo tools/network vars.)
3. Execute with the explicit confirmation naming BOTH that exact
   backup and the target (R30 gap-hunt #5). Preflight prints the
   exact token (target URI redacted) - copy it verbatim:
   ```sh
   node scripts/restore.mjs <BC_BACKUP_DIR>/ga-backup-<timestamp> \
     --confirm 'ga-backup-<timestamp>@<targetDb>@<targetHost>+<cdnDir>'
   ```
   Without `--confirm` naming backup+target (the old backup-only
   form included), or with a token for a different target, the
   script refuses before writing or dropping anything - a stale
   `BC_BACKUP_DB_URI`/`BC_BACKUP_CDN_DIR` from another client's job
   can no longer silently receive this backup. It then, in
   order: re-runs the preflight; snapshots the **current** database
   + CDN/files into `<BC_BACKUP_DIR>/pre-restore-<timestamp>/`
   (archive + manifest + hash-verified files copy — if the snapshot
   cannot be taken, the restore does not start); `mongorestore
   --drop`s the backup archive (`--oplogReplay` when the manifest
   says so); mirrors `files/cdn/` (and any extra filesets) back
   over the target dirs; and verifies the result — collection
   counts exactly against the manifest and every restored file
   re-hashed in place. Any mismatch exits non-zero and names the
   pre-restore snapshot, which is itself restorable the same way
   (`--allow-unverified`, since a snapshot has no drill).
   `--allow-missing-files` / `--allow-unverified` exist only as
   deliberate disaster acks for a backup whose files half is absent
   or whose drill never verified it — never defaults.
4. Recreate env from the manifest `envNames` (values from your secret
   store — they are intentionally not in the backup).
5. Start the backend, check `/health` (`db: ok`, indexes `ok`), log in,
   spot-check cars/bookings counts against the manifest.
6. Run a fresh backup + drill; the stamp updates itself. Delete the
   `pre-restore-<timestamp>` snapshot by hand once the restore is
   trusted (retention never prunes it).

### Throwaway restore drill (per client, before go-live)

`scripts/restore-drill.mjs` (R30 gap-hunt #5) exercises the real
`restore.mjs` execute path - snapshot, `mongorestore --drop`, CDN
mirror, count/hash verification - into a throwaway Mongo + temp
CDN dir, so its first real execution is a drill, not a disaster.
Set `BC_RESTORE_DRILL_DB_URI` (throwaway instance, SAME db name as
the backup - the manifest gate refuses a renamed database; never
the live URI), `BC_RESTORE_DRILL_CDN_DIR` (temp dir, never the
live CDN), and optionally `BC_RESTORE_DRILL_SNAPSHOT_DIR`. The
default run is plan + preflight only (writes nothing) and refuses
if the drill target equals the live target named by
`BC_BACKUP_DB_URI`/`BC_DB_URI`/`BC_BACKUP_CDN_DIR` in the same
shell, or if the backup has copied non-CDN filesets (those mirror
into their recorded source dirs and cannot be redirected).
Execute with the printed token:
`node scripts/restore-drill.mjs <backupDir> --execute --confirm '<backup>@<targetDb>@<targetHost>+<cdnDir>'`.
Afterwards inspect the pre-restore snapshot dir, verify counts and
hashes passed, then delete the throwaway database, temp CDN dir,
and snapshot dir by hand.

---

## FR

### Contenu d'une sauvegarde

`scripts/backup.mjs` écrit un dossier par exécution sous `BC_BACKUP_DIR` :
`db.archive.gz` (mongodump `--archive --gzip`), `manifest.json`
(comptages, sha256, manifeste des fichiers, NOMS des variables d'env,
résultat du test de restauration) et `files/cdn/…` (copie du dossier
CDN/fichiers, hash vérifié après copie).

- **Base** : archive `mongodump`, outils locaux si présents sinon image
  Docker `mongo:7.0.12`. L'URI (mot de passe inclus) passe par
  l'environnement / un fichier de config 0600, jamais en ligne de
  commande, et est masquée dans les logs et le manifeste.
- **Fichiers** : `BC_BACKUP_CDN_DIR` (prod : `/var/www/cdn/bookcars`,
  volume `cdn`) + `BC_BACKUP_FILES_DIRS` optionnel. Chaque fichier est
  listé (taille, mtime, sha256), copié, puis re-hashé. Un dossier
  configuré mais absent **fait échouer** l'exécution, tout comme un
  `BC_BACKUP_CDN_DIR` **non défini** (R27 #5). `--allow-missing-files`
  est le seul contournement, en acquittement délibéré consigné dans le
  manifeste - jamais le défaut planifié.
- **Env** : noms uniquement, jamais les valeurs.

### Le test de restauration (pourquoi le tampon a un sens)

Après le dump, l'archive est restaurée dans un **Mongo Docker jetable**
(sans port, sans volume, supprimé ensuite) et chaque comptage de
collection est comparé exactement aux comptages source. Uniquement en
cas d'égalité parfaite : le manifeste passe `verified`,
`BC_BACKUP_LAST_AT` est tamponné (valeur = heure de **création** de la
sauvegarde, pas du test — re-tester une vieille sauvegarde avec
`--drill-only` ne peut pas simuler une sauvegarde fraîche), puis la
rétention s'applique. Tout échec sort en erreur et laisse l'ancien
tampon intact. Une base vide refuse le tampon (`--allow-empty`
uniquement pour un provisionnement vide délibéré). `--no-drill` ne
tamponne **jamais**. `--drill-only` re-hashe aussi **chaque entrée
fichier du manifeste** avant et après le test : un fichier supprimé ou
altéré dans un dossier de sauvegarde existant fait échouer le test,
marque le manifeste `failed` et laisse le tampon intact.

Des écritures pendant le dump peuvent faire différer les comptages et
échouer le test (fermé par défaut, volontaire) : relancer en période
calme, ou `BC_BACKUP_OPLOG=true` sur un replica set (prod `rs0`).

### Vérité /health

`/health` rapporte `backup: { lastAt, ageHours, state }` : `missing`
(aucun tampon), `unknown` (illisible ou futur >1h), `stale` (plus vieux
que `BC_BACKUP_MAX_AGE_HOURS`, défaut 36), `ok`. Le tampon arrive par
`BC_BACKUP_LAST_AT` (redémarrage requis) ou par `BC_BACKUP_STAMP_FILE`
sur volume partagé (lu par `/health`, sans redéploiement — recommandé
pour les tâches planifiées). L'état backup ne met pas `/health` en 503
(un premier déploiement doit démarrer) : **alerter sur
`state !== "ok"`**. Le pré-vol go-live utilise la même définition.

### Configuration et rétention

Voir le tableau EN ci-dessus (mêmes variables). Rétention : seules les
sauvegardes **vérifiées** plus vieilles que `BC_BACKUP_RETENTION_DAYS`
(défaut 14) sont supprimées, en gardant toujours les
`BC_BACKUP_RETENTION_MIN_KEEP` (défaut 3) plus récentes vérifiées. Les
dossiers non vérifiés sont conservés et signalés. `--prune-only` /
`--dry-run` pour prévisualiser.

**Décision propriétaire restante** : durée de rétention et destination
hors-hôte. Une sauvegarde qui ne vit que sur le VPS meurt avec lui —
copier `BC_BACKUP_DIR` hors du VPS après chaque exécution.

### Planification et restauration réelle

Planification : tâche Coolify planifiée ou cron hôte, chaque nuit, sur
le réseau compose, volumes `cdn` + backup montés (exemple EN ci-dessus ;
le test a besoin de Docker pour son Mongo jetable). Sur un hôte simple :
`npm run backup` avec les mêmes variables.

Restauration réelle : `scripts/restore.mjs` (R29) est le chemin gardé -
jamais de `mongorestore --drop` improvisé à la main. Arrêter le backend,
choisir la sauvegarde `verified` la plus récente, la vérifier en
lecture seule (`node scripts/restore.mjs <dossier> --preflight` :
manifeste + sha256 de l'archive + chaque fichier re-hashé + cible
affichée, rien n'est écrit), puis exécuter avec la confirmation
explicite nommant cette sauvegarde ET la cible (R30 ; le préflight
affiche le jeton exact, URI masquée, à copier tel quel :
`--confirm 'ga-backup-<timestamp>@<baseCible>@<hôteCible>+<dossierCdn>'` ;
sans elle, avec l'ancienne forme nom-seul, ou avec un jeton pour
une autre cible, refus avant toute écriture). Avant la mise en
production de chaque client, exercer ce chemin réel en exercice
jetable : `scripts/restore-drill.mjs` avec
`BC_RESTORE_DRILL_DB_URI` (instance jetable, MÊME nom de base,
jamais l'URI réelle) + `BC_RESTORE_DRILL_CDN_DIR` (dossier
temporaire), d'abord en plan/préflight, puis `--execute` avec le
jeton affiché ; inspecter l'instantané, vérifier comptages et
hashes, puis supprimer base jetable, CDN temporaire et instantané
à la main. Le script photographie d'abord la
base + les fichiers **actuels** dans
`<BC_BACKUP_DIR>/pre-restore-<timestamp>/` (si l'instantané échoue,
rien ne démarre), restaure (`mongorestore --drop`, `--oplogReplay`
si le manifeste le dit, fichiers recopiés en miroir), puis vérifie :
comptages exacts contre le manifeste et chaque fichier re-hashé sur
place ; tout écart sort en erreur en nommant l'instantané
pré-restauration, lui-même restaurable (`--allow-unverified`).
Recréer l'env depuis `envNames` (valeurs depuis votre coffre de
secrets), redémarrer, vérifier `/health` et les comptages, lancer une
sauvegarde fraîche, puis supprimer l'instantané à la main une fois la
restauration de confiance.
