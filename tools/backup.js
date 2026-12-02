#!/usr/bin/env node
// tools/backup.js — Export database tables from Postgres/Neon to a local JSON file.
// Usage:
//   node tools/backup.js
//   node tools/backup.js --restore backups/backup-2026-11-14T10-00-00.json
const fs = require('fs');
const path = require('path');
const db = require('../db.js');

async function runBackup() {
  const dir = path.join(__dirname, '..', 'backups');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = path.join(dir, `backup-${timestamp}.json`);

  console.log('[backup] Starting export from Postgres...');

  const tables = ['users', 'files', 'game_stats', 'messages', 'security_events'];
  const dump = {
    exported_at: new Date().toISOString(),
    tables: {},
  };

  for (const table of tables) {
    try {
      const res = await db.query(`SELECT * FROM ${table}`);
      dump.tables[table] = res.rows;
      console.log(`  ✓ ${table}: ${res.rows.length} rows`);
    } catch (err) {
      console.warn(`  - ${table}: skipped (${err.message})`);
    }
  }

  fs.writeFileSync(filename, JSON.stringify(dump, null, 2), 'utf8');
  console.log(`[backup] Backup successfully written to ${filename}`);
  process.exit(0);
}

async function runRestore(filepath) {
  if (!fs.existsSync(filepath)) {
    console.error(`[restore] File not found: ${filepath}`);
    process.exit(1);
  }

  const dump = JSON.parse(fs.readFileSync(filepath, 'utf8'));
  console.log(`[restore] Restoring backup from ${dump.exported_at}...`);

  await db.withTransaction(async (client) => {
    if (dump.tables.users) {
      for (const u of dump.tables.users) {
        await client.query(`
          INSERT INTO users (
            username, name, email, sub, tagline, role, bio, phone, location,
            skills, links, projects, education, experience, achievements,
            certifications, theme, resume_public, created, updated
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
          ON CONFLICT (username) DO UPDATE SET
            name = EXCLUDED.name, email = EXCLUDED.email, sub = EXCLUDED.sub,
            tagline = EXCLUDED.tagline, role = EXCLUDED.role, bio = EXCLUDED.bio,
            phone = EXCLUDED.phone, location = EXCLUDED.location, skills = EXCLUDED.skills,
            links = EXCLUDED.links, projects = EXCLUDED.projects, education = EXCLUDED.education,
            experience = EXCLUDED.experience, achievements = EXCLUDED.achievements,
            certifications = EXCLUDED.certifications, theme = EXCLUDED.theme,
            resume_public = EXCLUDED.resume_public, updated = EXCLUDED.updated
        `, [
          u.username, u.name, u.email, u.sub, u.tagline, u.role, u.bio, u.phone, u.location,
          JSON.stringify(u.skills || []), JSON.stringify(u.links || {}), JSON.stringify(u.projects || []),
          JSON.stringify(u.education || []), JSON.stringify(u.experience || []), JSON.stringify(u.achievements || []),
          JSON.stringify(u.certifications || []), u.theme || 0, Boolean(u.resume_public), u.created, u.updated
        ]);
      }
      console.log(`  ✓ Restored ${dump.tables.users.length} users`);
    }

    if (dump.tables.files) {
      for (const f of dump.tables.files) {
        await client.query(`
          INSERT INTO files (id, username, kind, bucket, storage_key, mime, size_bytes, created)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
          ON CONFLICT (id) DO NOTHING
        `, [f.id, f.username, f.kind, f.bucket, f.storage_key, f.mime, f.size_bytes, f.created]);
      }
      console.log(`  ✓ Restored ${dump.tables.files.length} files`);
    }
  });

  console.log('[restore] Database restoration completed.');
  process.exit(0);
}

const args = process.argv.slice(2);
if (args[0] === '--restore') {
  runRestore(args[1]).catch((e) => { console.error('[restore:error]', e); process.exit(1); });
} else {
  runBackup().catch((e) => { console.error('[backup:error]', e); process.exit(1); });
}
