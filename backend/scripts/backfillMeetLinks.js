const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });

const meetBackfillService = require('../services/meetBackfillService');

async function main() {
  const args = new Set(process.argv.slice(2));
  const dryRun = args.has('--dry-run');
  const includePast = args.has('--include-past');
  const asJson = args.has('--json');

  const summary = await meetBackfillService.backfillScheduledMeetings({
    dryRun,
    includePast,
    logger: asJson ? { log: () => {}, warn: () => {}, error: () => {} } : console
  });

  if (asJson) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log('\n=== Google Meet Backfill Summary ===');
    console.log(`Total checked:        ${summary.totalChecked}`);
    console.log(`Eligible:             ${summary.eligible}`);
    console.log(`Updated with Meet:    ${summary.updated}`);
    console.log(`Already linked:       ${summary.alreadyLinked}`);
    console.log(`Pending provisioning: ${summary.pending}`);
    console.log(`Skipped non-sched:    ${summary.skippedNonScheduled}`);
    console.log(`Skipped historical:   ${summary.skippedHistorical}`);
    console.log(`Failed:               ${summary.failed}`);
  }

  if (summary.failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('Backfill fatal error:', err);
  process.exit(1);
});
