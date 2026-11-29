#!/usr/bin/env node
// Changes the dashboard access key: decrypts data/members.enc.json with the
// current key and re-encrypts it with a new one (fresh salt and IV).
//
// Usage (keys come from the environment, never the command line):
//   TAJNEED_KEY=<current key> TAJNEED_NEW_KEY=<new key> node tools/rekey.js
//
// No npm install needed. Afterwards commit data/members.enc.json and push.

const fs = require('fs');
const path = require('path');
const { webcrypto } = require('crypto');

const OUT = path.join(path.resolve(__dirname, '..'), 'data', 'members.enc.json');
const ITER = 310000;

// Same scheme as tools/update.js and index.html.
const b64 = buf => Buffer.from(buf).toString('base64');
const unb64 = s => new Uint8Array(Buffer.from(s, 'base64'));

async function deriveKey(pass, salt, iter) {
  const base = await webcrypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
  return webcrypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function encrypt(obj, pass) {
  const salt = webcrypto.getRandomValues(new Uint8Array(16));
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(pass, salt, ITER);
  const ct = await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(obj)));
  return { v: 1, alg: 'PBKDF2-SHA256/AES-256-GCM', iter: ITER, salt: b64(salt), iv: b64(iv), ct: b64(ct) };
}
async function decrypt(env, pass) {
  const key = await deriveKey(pass, unb64(env.salt), env.iter);
  const pt = await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(env.iv) }, key, unb64(env.ct));
  return JSON.parse(new TextDecoder().decode(pt));
}

(async () => {
  const oldKey = process.env.TAJNEED_KEY;
  const newKey = process.env.TAJNEED_NEW_KEY;
  if (!oldKey || !newKey) { console.error('Set TAJNEED_KEY (current key) and TAJNEED_NEW_KEY (new key).'); process.exit(1); }
  if (newKey.trim() !== newKey) { console.error('New key must not start or end with a space.'); process.exit(1); }
  if (newKey.length < 12) console.warn('Warning: short keys can be guessed offline against the public data file. 12+ characters is safer.');
  if (newKey === oldKey) { console.error('New key is the same as the current key.'); process.exit(1); }
  if (!fs.existsSync(OUT)) { console.error('No data/members.enc.json found.'); process.exit(1); }

  let data;
  try { data = await decrypt(JSON.parse(fs.readFileSync(OUT, 'utf8')), oldKey); }
  catch (e) { console.error('Could not decrypt data/members.enc.json with the current key. Nothing changed.'); process.exit(1); }

  const env = await encrypt(data, newKey);
  // Check the new file opens with the new key before replacing the old one.
  const check = await decrypt(env, newKey);
  if (JSON.stringify(check) !== JSON.stringify(data)) { console.error('Verification failed. Nothing changed.'); process.exit(1); }

  fs.writeFileSync(OUT, JSON.stringify(env) + '\n');
  console.log('Done: data/members.enc.json now opens with the new key (' + (data.members || []).length + ' members).');
  console.log('Commit and push it. Everyone will be asked for the new key on their next visit.');
})();
