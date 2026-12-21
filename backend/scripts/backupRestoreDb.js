#!/usr/bin/env node
/**
 * CentralOps SQLite Backup & Restore Utility
 * Usage:
 *   node scripts/backupRestoreDb.js backup [outputPath]
 *   node scripts/backupRestoreDb.js restore <backupPath>
 */
const fs = require('fs');
const path = require('path');
const dbService = require('../utils/dbService');

const [, , cmd, targetPath] = process.argv;

async function main() {
  if (cmd === 'backup') {
    const defaultBackupDir = process.env.CENTRALOPS_BACKUP_DIR || path.join(path.dirname(dbService.dbPath), 'backups');
    if (!targetPath && !fs.existsSync(defaultBackupDir)) {
      fs.mkdirSync(defaultBackupDir, { recursive: true });
    }
    const outPath = targetPath
      ? path.resolve(targetPath)
      : path.join(defaultBackupDir, `centralops-backup-${Date.now()}.db`);
    dbService.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    fs.copyFileSync(dbService.dbPath, outPath);
    console.log(`✅ Backup created at ${outPath}`);
    return;
  }

  if (cmd === 'restore') {
    if (!targetPath || !fs.existsSync(path.resolve(targetPath))) {
      console.error('❌ Provide a valid backup file path to restore.');
      process.exit(1);
    }
    const src = path.resolve(targetPath);
    dbService.db.close();
    fs.copyFileSync(src, dbService.dbPath);
    dbService.initDatabase();
    console.log(`✅ Database restored from ${src}`);
    return;
  }

  console.log('Usage: node scripts/backupRestoreDb.js <backup|restore> [path]');
}

main().catch((err) => {
  console.error('Backup/restore error:', err.message);
  process.exit(1);
});
