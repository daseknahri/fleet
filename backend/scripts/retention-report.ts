import 'dotenv/config'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import { collectRetentionReport } from '../src/utils/retentionReport'

/**
 * R34 gap-hunt #2 - operator retention report (REPORT ONLY).
 *
 * Usage (after npm run build):
 *   node dist/scripts/retention-report.js [supplierId]
 *
 * Without a supplierId it reports every agency; with one, just
 * that agency. Thresholds come from BC_RETENTION_*_DAYS (see
 * env.config). It deletes nothing: wouldBeEligible names what a
 * future, owner/legal-ruled retention policy would cover.
 */
const main = async () => {
  const supplierId = process.argv[2] || undefined
  const connected = await databaseHelper.connect(env.DB_URI, env.DB_SSL, env.DB_DEBUG)
  if (!connected) {
    console.error('Failed to connect to database')
    process.exit(1)
  }
  try {
    const report = await collectRetentionReport({ supplierId })
    console.log(JSON.stringify(report, null, 2))
  } finally {
    await databaseHelper.close()
  }
}

main().catch((err) => {
  console.error('[retention-report]', err)
  process.exit(1)
})
