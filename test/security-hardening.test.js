const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { newDb, DataType } = require('pg-mem');

process.env.NODE_ENV = 'test';
process.env.PORT = '0';
process.env.GOOGLE_CLIENT_ID = 'test-client-id';

const db = require('../db.js');
const storage = require('../storage.js');
const { isAuthorizedEmail } = require('../public/email-rule.js');

function createMockS3() {
  const store = new Map();
  return {
    store,
    getPresignedUploadUrl: async (bucket, key) => `https://mock-storage.neon.tech/${bucket}/${key}?signed=upload`,
    getPresignedDownloadUrl: async (bucket, key) => `https://mock-storage.neon.tech/${bucket}/${key}?signed=download`,
    send: async (command) => {
      const name = command.constructor.name;
      const input = command.input || {};
      const fullKey = `${input.Bucket}:${input.Key}`;

      if (name === 'HeadBucketCommand' || name === 'CreateBucketCommand') return {};
      if (name === 'PutObjectCommand') {
        const buf = Buffer.isBuffer(input.Body) ? input.Body : Buffer.from(input.Body || '');
        store.set(fullKey, { Body: buf, ContentLength: buf.length, ContentType: input.ContentType });
        return {};
      }
      if (name === 'HeadObjectCommand') {
        if (!store.has(fullKey)) {
          const err = new Error('NotFound');
          err.name = 'NotFound';
          err.$metadata = { httpStatusCode: 404 };
          throw err;
        }
        const item = store.get(fullKey);
        return { ContentLength: item.ContentLength, ContentType: item.ContentType };
      }
      if (name === 'GetObjectCommand') {
        if (!store.has(fullKey)) {
          const err = new Error('NoSuchKey');
          err.name = 'NoSuchKey';
          err.$metadata = { httpStatusCode: 404 };
          throw err;
        }
        return store.get(fullKey);
      }
      if (name === 'DeleteObjectCommand') {
        store.delete(fullKey);
        return {};
      }
      return {};
    },
  };
}

function request(server, pathStr, options = {}) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const url = new URL(pathStr, `http://127.0.0.1:${addr.port}`);
    const payload = options.body ? JSON.stringify(options.body) : null;
    const reqHeaders = Object.assign(
      {},
      options.headers || {},
      options.origin ? { Origin: options.origin } : {},
      payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
      options.cookie ? { Cookie: options.cookie } : {}
    );

    if (options.xReq !== false && !reqHeaders['X-Req'] && (options.method && options.method !== 'GET')) {
      reqHeaders['X-Req'] = '1';
    }

    const req = http.request(url, {
      method: options.method || 'GET',
      headers: reqHeaders,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const rawBuf = Buffer.concat(chunks);
        const data = rawBuf.toString('utf8');
        let json = null;
        try { json = JSON.parse(data); } catch {}
        resolve({
          status: res.statusCode,
          headers: res.headers,
          data: json !== null ? json : data,
          rawBuf,
        });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe('Comprehensive Security Hardening Tests', () => {
  let server;
  let mockS3;
  let testPool;
  let aliceCookie;
  let bobCookie;

  before(async () => {
    const mem = newDb();
    mem.public.registerFunction({
      name: 'lower',
      args: [DataType.text],
      returns: DataType.text,
      implementation: (x) => (x ? x.toLowerCase() : x),
    });
    const adapter = mem.adapters.createPg();
    testPool = new adapter.Pool();
    db.setPool(testPool);

    mockS3 = createMockS3();
    storage.setS3Client(mockS3);

    const { server: appServer, dbReady } = require('../server.js');
    server = appServer;
    await dbReady;

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

    // Seed test users: alice and bob
    const now = Date.now();
    await db.query(`
      INSERT INTO users (username, name, email, sub, tagline, role, bio, skills, links, projects, theme, resume_public, created, updated)
      VALUES 
        ('alice', 'Alice Student', 'alice.s.129@kalvium.community', NULL, '', '', '', '[]'::jsonb, '{}'::jsonb, '[]'::jsonb, 0, false, $1, $1),
        ('bob', 'Bob Student', 'bob.s.129@kalvium.community', NULL, '', '', '', '[]'::jsonb, '{}'::jsonb, '[]'::jsonb, 0, false, $1, $1)
      ON CONFLICT (username) DO NOTHING
    `, [now]);

    // Create sessions
    const aliceToken = 'a'.repeat(64);
    const bobToken = 'b'.repeat(64);
    const crypto = require('crypto');
    const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
    await db.query(`
      INSERT INTO sessions (token_hash, username, expires_at)
      VALUES 
        ($1, 'alice', NOW() + INTERVAL '30 days'),
        ($2, 'bob', NOW() + INTERVAL '30 days')
    `, [sha(aliceToken), sha(bobToken)]);

    aliceCookie = `sid=${aliceToken}`;
    bobCookie = `sid=${bobToken}`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    db.stopSessionCleanup();
  });

  describe('1. Security Headers & CSP', () => {
    it('sets strict security headers and CSP on API and static responses', async () => {
      const res = await request(server, '/api/me');
      assert.strictEqual(res.status, 200);

      // Verify Headers
      assert.strictEqual(res.headers['x-content-type-options'], 'nosniff');
      assert.strictEqual(res.headers['x-frame-options'], 'DENY');
      assert.strictEqual(res.headers['referrer-policy'], 'same-origin');
      assert.strictEqual(res.headers['permissions-policy'], 'camera=(), microphone=(), geolocation=(), payment=()');
      assert.strictEqual(res.headers['cross-origin-opener-policy'], 'same-origin-allow-popups');

      const csp = res.headers['content-security-policy'];
      assert.ok(csp, 'CSP header must be present');
      assert.ok(csp.includes("default-src 'self'"));
      assert.ok(csp.includes("script-src 'self' https://accounts.google.com/gsi/client"));
      assert.ok(csp.includes("style-src 'self' https://fonts.googleapis.com https://accounts.google.com/gsi/style 'unsafe-inline'"));
      assert.ok(csp.includes("font-src 'self' https://fonts.gstatic.com"));
      assert.ok(csp.includes("frame-src https://accounts.google.com/gsi/"));
      assert.ok(csp.includes("frame-ancestors 'none'"));
      assert.ok(csp.includes("connect-src 'self' https://accounts.google.com/gsi/"));
    });
  });

  describe('2. CSRF & Origin Validation', () => {
    it('rejects state-changing requests missing X-Req header', async () => {
      const res = await request(server, '/api/profile', {
        method: 'PUT',
        cookie: aliceCookie,
        xReq: false,
        body: { name: 'Alice New' },
      });
      assert.strictEqual(res.status, 403);
      assert.ok(res.data.error.includes('Blocked'));
    });

    it('rejects state-changing requests from a foreign Origin', async () => {
      const res = await request(server, '/api/profile', {
        method: 'PUT',
        cookie: aliceCookie,
        origin: 'https://evil-hacker.com',
        body: { name: 'Alice New' },
      });
      assert.strictEqual(res.status, 403);
      assert.ok(res.data.error.includes('Blocked'));
    });

    it('accepts state-changing requests with matching Origin and X-Req', async () => {
      const addr = server.address();
      const res = await request(server, '/api/profile', {
        method: 'PUT',
        cookie: aliceCookie,
        origin: `http://127.0.0.1:${addr.port}`,
        body: { name: 'Alice Hacked Name' },
      });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.data.me.name, 'Alice Hacked Name');
    });
  });

  describe('3. IDOR Protections', () => {
    it('Alice cannot modify Bob profile; acting user always comes from session', async () => {
      const res = await request(server, '/api/profile', {
        method: 'PUT',
        cookie: aliceCookie,
        body: { name: 'Alice Own Edit' },
      });
      assert.strictEqual(res.status, 200);

      const bobRes = await db.query('SELECT name FROM users WHERE username = $1', ['bob']);
      assert.strictEqual(bobRes.rows[0].name, 'Bob Student');
    });

    it('Alice cannot complete Bob storage key (IDOR rejected with 403)', async () => {
      const res = await request(server, '/api/files/complete', {
        method: 'POST',
        cookie: aliceCookie,
        body: { kind: 'avatar', storageKey: 'users/bob/avatar/photo.jpg' },
      });
      assert.strictEqual(res.status, 403);
    });

    it('Alice cannot delete Bob file (IDOR rejected with 404)', async () => {
      const bobKey = 'users/bob/avatar/bob-file.jpg';
      await db.query(`
        INSERT INTO files (id, username, kind, bucket, storage_key, mime, size_bytes, created)
        VALUES ('f-bob-sec', 'bob', 'avatar', 'public-media', $1, 'image/jpeg', 100, $2)
      `, [bobKey, Date.now()]);
      mockS3.store.set(`public-media:${bobKey}`, { Body: Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), ContentLength: 4, ContentType: 'image/jpeg' });

      const res = await request(server, '/api/files', {
        method: 'DELETE',
        cookie: aliceCookie,
        body: { storageKey: bobKey },
      });
      assert.strictEqual(res.status, 404);
    });

    it('Alice cannot view Bob private resume (403)', async () => {
      const res = await request(server, '/api/resume/bob', {
        cookie: aliceCookie,
      });
      assert.strictEqual(res.status, 403);
      assert.strictEqual(res.data.error, 'This resume is private');
    });
  });

  describe('4. Path Traversal & Dotfile Blocks', () => {
    it('blocks directory traversal attempts with 403', async () => {
      const paths = ['/..%2fpackage.json', '/%2e%2e%2fpackage.json', '/..%5cpackage.json', '/public/../package.json'];
      for (const p of paths) {
        const res = await request(server, p);
        assert.ok([403, 404].includes(res.status), `Expected 403 or 404 for ${p}, got ${res.status}`);
      }
    });

    it('blocks hidden and dotfiles with 403', async () => {
      const res1 = await request(server, '/.env');
      assert.strictEqual(res1.status, 403);

      const res2 = await request(server, '/.git/config');
      assert.strictEqual(res2.status, 403);
    });
  });

  describe('5. SQL Injection & LIKE Wildcard Abuse', () => {
    it('sanitizes SQL injection attempts harmlessly in student search', async () => {
      const sqlPayload = "'; DROP TABLE users; --";
      const res = await request(server, `/api/students?q=${encodeURIComponent(sqlPayload)}`);
      assert.strictEqual(res.status, 200);

      // Verify table is intact
      const checkRes = await db.query('SELECT count(*) FROM users');
      assert.ok(parseInt(checkRes.rows[0].count, 10) >= 2);
    });

    it('escapes LIKE wildcards (% and _) so they do not trigger expensive full matches', async () => {
      const wildcardRes = await request(server, '/api/students?q=%25%25%25');
      assert.strictEqual(wildcardRes.status, 200);
      assert.strictEqual(wildcardRes.data.students.length, 0);
    });
  });

  describe('6. Prototype Pollution Rejection', () => {
    it('rejects request bodies containing __proto__ or constructor keys', async () => {
      const res1 = await request(server, '/api/profile', {
        method: 'PUT',
        cookie: aliceCookie,
        body: JSON.parse('{"name":"Alice","__proto__":{"polluted":true}}'),
      });
      assert.strictEqual(res1.status, 400);
      assert.ok(res1.data.error.includes('prototype pollution'));

      const res2 = await request(server, '/api/profile', {
        method: 'PUT',
        cookie: aliceCookie,
        body: JSON.parse('{"name":"Alice","constructor":{"prototype":{"polluted":true}}}'),
      });
      assert.strictEqual(res2.status, 400);
      assert.ok(res2.data.error.includes('prototype pollution'));
    });
  });

  describe('7. File Upload Hardening & Magic Bytes Verification', () => {
    it('rejects direct uploads with fake content type and wrong magic bytes', async () => {
      // Fake JPEG with text HTML
      const fakeHtmlJpeg = Buffer.from('<html><script>alert(1)</script></html>').toString('base64');
      const res = await request(server, '/api/files/upload-direct', {
        method: 'POST',
        cookie: aliceCookie,
        body: { kind: 'avatar', contentType: 'image/jpeg', data: fakeHtmlJpeg },
      });
      assert.strictEqual(res.status, 400);
      assert.ok(res.data.error.includes('Invalid file content'));
    });

    it('rejects SVG uploads', async () => {
      const svgData = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><circle r="10"/></svg>').toString('base64');
      const res = await request(server, '/api/files/upload-direct', {
        method: 'POST',
        cookie: aliceCookie,
        body: { kind: 'avatar', contentType: 'image/svg+xml', data: svgData },
      });
      assert.strictEqual(res.status, 400);
    });

    it('accepts genuine JPEG and PNG uploads matching magic bytes', async () => {
      const genuineJpeg = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]), Buffer.from('data')]).toString('base64');
      const res = await request(server, '/api/files/upload-direct', {
        method: 'POST',
        cookie: aliceCookie,
        body: { kind: 'avatar', contentType: 'image/jpeg', data: genuineJpeg },
      });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.data.ok, true);
    });

    it('rejects oversized files exceeding strict limits', async () => {
      // 1.2 MB buffer
      const hugeBuf = Buffer.alloc(1.2 * 1024 * 1024);
      hugeBuf[0] = 0xFF; hugeBuf[1] = 0xD8; hugeBuf[2] = 0xFF; hugeBuf[3] = 0xE0;
      const res = await request(server, '/api/files/upload-direct', {
        method: 'POST',
        cookie: aliceCookie,
        body: { kind: 'avatar', contentType: 'image/jpeg', data: hugeBuf.toString('base64') },
      });
      assert.strictEqual(res.status, 400);
      assert.ok(res.data.error.includes('1 MB or smaller'));
    });
  });

  describe('8. Sessions and Cookie Attributes', () => {
    it('sets HttpOnly, SameSite=Lax, and Path=/ on session cookies', async () => {
      const res = await request(server, '/api/google', {
        method: 'POST',
        body: { credential: 'dev:alice.s.129@kalvium.community' },
      });
      assert.strictEqual(res.status, 200);
      const setCookie = res.headers['set-cookie']?.[0] || '';
      assert.ok(setCookie.includes('HttpOnly'));
      assert.ok(setCookie.includes('SameSite=Lax'));
      assert.ok(setCookie.includes('Path=/'));
    });

    it('caps active sessions at 5 per user, deleting oldest', async () => {
      const crypto = require('crypto');
      const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

      // Clear existing sessions for alice
      await db.query('DELETE FROM sessions WHERE username = $1', ['alice']);

      // Login 7 times
      for (let i = 0; i < 7; i++) {
        await request(server, '/api/google', {
          method: 'POST',
          body: { credential: 'dev:alice.s.129@kalvium.community' },
        });
      }

      const countRes = await db.query('SELECT count(*) FROM sessions WHERE username = $1', ['alice']);
      assert.strictEqual(parseInt(countRes.rows[0].count, 10), 5);
    });
  });

  describe('9. Production Fail-Closed Constraints', () => {
    it('prohibits dev login and password login when NODE_ENV=production', async () => {
      const origEnv = process.env.NODE_ENV;
      const origDev = process.env.ALLOW_DEV_LOGIN;
      try {
        process.env.NODE_ENV = 'production';
        process.env.ALLOW_DEV_LOGIN = '1';

        const addr = server.address();
        const validOrigin = `http://127.0.0.1:${addr.port}`;

        const devRes = await request(server, '/api/dev/login?as=testuser', {
          method: 'POST',
          origin: validOrigin,
        });
        assert.strictEqual(devRes.status, 404);

        const pwRes = await request(server, '/api/login', {
          method: 'POST',
          origin: validOrigin,
          body: { username: 'testuser', password: 'password123' },
        });
        assert.strictEqual(pwRes.status, 403);
      } finally {
        process.env.NODE_ENV = origEnv;
        if (origDev) process.env.ALLOW_DEV_LOGIN = origDev;
        else delete process.env.ALLOW_DEV_LOGIN;
      }
    });
  });

  describe('10. Email Access Control Contract', () => {
    it('accepts the 3 required student emails', () => {
      const good = [
        'pravin.kumar.s.129@kalvium.community',
        'lohith.m.s.129@kalvium.community',
        'rahul.s.129@kalvium.community',
      ];
      for (const em of good) {
        assert.strictEqual(isAuthorizedEmail(em), true, `Should accept ${em}`);
      }
    });

    it('rejects the 5 forbidden email variants', () => {
      const bad = [
        'pravin.kumar.s.128@kalvium.community',
        'pravin.kumar.s.130@kalvium.community',
        'pravin.s.129@gmail.com',
        'pravin.kumar@kalvium.community',
        'pravin123.s.129@kalvium.community',
      ];
      for (const em of bad) {
        assert.strictEqual(isAuthorizedEmail(em), false, `Should reject ${em}`);
      }
    });
  });

  describe('11. Mocked Google Flow Sign-in Verification', () => {
    it('signs in through the mocked Google flow with security headers present', async () => {
      const res = await request(server, '/api/google', {
        method: 'POST',
        body: { credential: 'dev:pravin.kumar.s.129@kalvium.community' },
      });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.data.me.username, 'pravin_kumar');
      assert.ok(res.headers['content-security-policy']);
      assert.ok(res.headers['set-cookie']?.[0].includes('HttpOnly'));
    });
  });

  describe('12. Avatar & Public Image Proxy Serving', () => {
    let mediaCookie;
    before(async () => {
      const loginRes = await request(server, '/api/google', {
        method: 'POST',
        body: { credential: 'dev:alice.s.129@kalvium.community' },
      });
      mediaCookie = loginRes.headers['set-cookie'][0].split(';')[0];
    });

    it('serves avatar bytes directly on /api/avatar/:username with ETag, 304, and no cross-origin redirect', async () => {
      const pngBytes = Buffer.from([
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
        0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
        0xDE,
      ]);
      const up = await request(server, '/api/files/upload-direct', {
        method: 'POST',
        cookie: mediaCookie,
        body: { kind: 'avatar', contentType: 'image/png', data: pngBytes.toString('base64') },
      });
      assert.strictEqual(up.status, 200);

      const getRes = await request(server, '/api/avatar/alice');
      assert.strictEqual(getRes.status, 200);
      assert.strictEqual(getRes.headers['content-type'], 'image/png');
      assert.strictEqual(getRes.headers['x-content-type-options'], 'nosniff');
      assert.ok(getRes.headers['etag']);
      assert.ok(getRes.headers['cache-control'].includes('max-age=86400'));
      assert.ok(getRes.rawBuf.equals(pngBytes));

      const notMod = await request(server, '/api/avatar/alice', {
        headers: { 'If-None-Match': getRes.headers['etag'] },
      });
      assert.strictEqual(notMod.status, 304);
    });

    it('serves project images via /api/files/public and blocks private resumes and traversal', async () => {
      const jpegBytes = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]), Buffer.from('JFIF')]);
      const upProj = await request(server, '/api/files/upload-direct', {
        method: 'POST',
        cookie: mediaCookie,
        body: { kind: 'project_image', contentType: 'image/jpeg', data: jpegBytes.toString('base64') },
      });
      assert.strictEqual(upProj.status, 200);
      assert.ok(upProj.data.file.url.startsWith('/api/files/public/users/alice/project_image/'));

      const projRes = await request(server, upProj.data.file.url);
      assert.strictEqual(projRes.status, 200);
      assert.strictEqual(projRes.headers['content-type'], 'image/jpeg');
      assert.ok(projRes.rawBuf.equals(jpegBytes));

      // Attempt to read a resume via /api/files/public must be forbidden
      const pdfBytes = Buffer.from('%PDF-1.4\n%test');
      const upResume = await request(server, '/api/files/upload-direct', {
        method: 'POST',
        cookie: mediaCookie,
        body: { kind: 'resume', contentType: 'application/pdf', data: pdfBytes.toString('base64') },
      });
      assert.strictEqual(upResume.status, 200);
      const pubResumeTry = await request(server, `/api/files/public/${upResume.data.file.storageKey}`);
      assert.strictEqual(pubResumeTry.status, 403);

      // Owner can stream uploaded PDF directly via /api/resume/:username without S3 redirect
      const ownResumeStream = await request(server, '/api/resume/alice', { cookie: mediaCookie });
      assert.strictEqual(ownResumeStream.status, 200);
      assert.strictEqual(ownResumeStream.headers['content-type'], 'application/pdf');
      assert.ok(ownResumeStream.rawBuf.equals(pdfBytes));

      // Attempt traversal
      const travTry = await request(server, '/api/files/public/users/alice/avatar/../../secret.txt');
      assert.strictEqual(travTry.status, 403);
    });

    it('deletes user avatar cleanly when prefix key users/<me>/avatar/ is passed and returns 404 thereafter', async () => {
      const delRes = await request(server, '/api/files', {
        method: 'DELETE',
        cookie: mediaCookie,
        body: { storageKey: 'users/alice/avatar/' },
      });
      assert.strictEqual(delRes.status, 200);

      const getAfter = await request(server, '/api/avatar/alice');
      assert.strictEqual(getAfter.status, 404);
    });
  });
});
