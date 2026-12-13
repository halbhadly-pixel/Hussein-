/* Reset (or create) the admin account password.
 * Usage:  node reset-admin.js [newPassword] [email]
 * Without a password a random one is generated and printed. */
'use strict';
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');

const password = process.argv[2] || crypto.randomBytes(6).toString('base64url');
const email = (process.argv[3] || process.env.ADMIN_EMAIL || 'admin@dichoptic.local').toLowerCase();
if (password.length < 8) { console.error('Password must be at least 8 characters.'); process.exit(1); }

const db = new Database(process.env.DB_PATH || path.join(__dirname, 'dichoptic.db'));
const hash = bcrypt.hashSync(password, 10);
const u = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
if (u) {
  db.prepare("UPDATE users SET password_hash = ?, role = 'admin', status = 'active' WHERE id = ?").run(hash, u.id);
} else {
  db.prepare("INSERT INTO users (email, password_hash, name, role) VALUES (?, ?, 'مدير المنصة', 'admin')").run(email, hash);
}
console.log('\nAdmin password reset:');
console.log('  Email   : ' + email);
console.log('  Password: ' + password + '\n');
