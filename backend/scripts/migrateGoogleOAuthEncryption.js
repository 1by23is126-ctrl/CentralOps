const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '../.env') });

const googleCalendarService = require('../services/googleCalendarService');

async function run() {
  const storePath = googleCalendarService.getTokenStorePath();
  if (!fs.existsSync(storePath)) {
    console.log(JSON.stringify({ status: 'skipped', reason: 'No googleOAuthStore.json found', storePath }));
    return;
  }

  const backupPath = `${storePath}.pre-encryption.bak`;
  if (!fs.existsSync(backupPath)) {
    fs.copyFileSync(storePath, backupPath);
  }

  const summary = await googleCalendarService.migratePlaintextTokens();
  console.log(JSON.stringify({ status: 'success', backupCreated: backupPath, ...summary }));
}

run().catch((err) => {
  console.error(JSON.stringify({ status: 'error', code: err.code || 'MIGRATION_FAILED', message: err.message }));
  process.exit(1);
});
