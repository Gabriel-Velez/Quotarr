const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

function respond(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(value));
}

function requestJson(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { headers }, (response) => {
      let raw = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { raw += chunk; });
      response.on('end', () => {
        try {
          resolve({ status: response.statusCode, body: JSON.parse(raw) });
        } catch (error) {
          reject(error);
        }
      });
    });
    request.on('error', reject);
  });
}

async function waitForNotificationCount(deliveries, expectedCount) {
  const deadline = Date.now() + 2000;
  while (deliveries.length < expectedCount && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function waitForNotificationAlertState(dataDir, profileId, expectedState) {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const saved = JSON.parse(await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8'));
    if (Number(saved.notifications.alertState?.[profileId] || 0) === expectedState) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Notification state for profile ${profileId} did not reach ${expectedState}.`);
}

async function waitForSeerrPermissions(users, userId, expectedPermissions) {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const user = users.find(({ id }) => String(id) === String(userId));
    if (user?.permissions === expectedPermissions) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Seerr permissions for user ${userId} did not reach ${expectedPermissions}.`);
}

async function localUpdateTree() {
  const root = path.resolve(__dirname, '..');
  const files = [
    'package.json',
    'package-lock.json',
    'server.js',
    'lib.js',
    'notifications.js',
  ];
  const collectFiles = async (directory) => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) await collectFiles(fullPath);
      else if (entry.isFile()) files.push(path.relative(root, fullPath).split(path.sep).join('/'));
    }
  };
  await collectFiles(path.join(root, 'public'));
  return Promise.all(files.map(async (file) => {
    const content = await fs.readFile(path.join(root, ...file.split('/')));
    const sha = gitBlobSha(file, content);
    return { path: file, type: 'blob', sha };
  }));
}

function gitBlobSha(file, content) {
  const hashContent = file.endsWith('.png')
    ? content
    : Buffer.from(content.toString('utf8').replace(/\r\n/g, '\n'));
  return crypto.createHash('sha1')
    .update(`blob ${hashContent.length}\0`)
    .update(hashContent)
    .digest('hex');
}

test('Jellyfin sessions grant overview access and enforce Seerr admin permissions', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'storage-tally-test-'));
  const mockServers = [];
  let app;
  let appModule;
  const previousEnvironment = {
    dataDir: process.env.STORAGE_TALLY_DATA_DIR,
    allowedHosts: process.env.ALLOWED_HOSTS,
    deployment: process.env.QUOTARR_DEPLOYMENT,
  };
  const seerrSessions = new Map();
  let seerrApiUnavailable = false;
  const seerrRequests = [{
    id: 11,
    type: 'movie',
    createdAt: '2024-01-02T00:00:00.000Z',
    media: { tmdbId: 99, posterPath: '/movie.jpg' },
    requestedBy: { id: 1 },
  }];
  const radarrMovies = [
    { id: 5, tmdbId: 99, title: 'Test Movie', sizeOnDisk: 4096, releaseDate: '2023-12-01' },
  ];
  const sonarrSeries = [];
  const arrHistory = new Map();
  const arrHistoryLookups = [];
  const radarrDeletes = [];
  const sonarrDeletes = [];
  const notificationDeliveries = [];
  const failedDeleteIds = new Set([9]);
  const permissionBits = {
    requests: 32 | 262144 | 524288 | 1024 | 2048 | 4096,
    autoApprove: 128 | 256 | 512 | 32768 | 65536 | 131072,
    request4k: 1024 | 2048 | 4096,
    unrelated: 8,
  };
  const originalRegularPermissions = permissionBits.requests
    | permissionBits.autoApprove
    | permissionBits.unrelated;
  const seerrUsers = [
    { id: 1, username: 'admin', permissions: 2 },
    { id: 2, username: 'regular', permissions: originalRegularPermissions },
  ];
  const permissionUpdates = [];

  const seerrServer = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/api/v1/auth/jellyfin' && request.method === 'POST') {
      let raw = '';
      for await (const chunk of request) raw += chunk;
      const { username, password } = JSON.parse(raw);
      if (password !== 'valid-test-password') return respond(response, 401, { error: 'invalid' });
      const token = `session-${username}`;
      const user = seerrUsers.find((entry) => entry.username === username);
      seerrSessions.set(token, {
        ...user,
        jellyfinUsername: username,
        email: `${username}@example.test`,
      });
      response.setHeader('Set-Cookie', `connect.sid=${token}; Path=/; HttpOnly`);
      return respond(response, 200, { ok: true });
    }
    if (url.pathname === '/api/v1/auth/me') {
      const cookie = request.headers.cookie || '';
      const session = [...seerrSessions.entries()].find(([token]) => cookie.includes(`connect.sid=${token}`))?.[1];
      return session ? respond(response, 200, session) : respond(response, 401, { error: 'unauthenticated' });
    }
    if (url.pathname === '/api/v1/user') {
      if (seerrApiUnavailable) return respond(response, 503, { error: 'unavailable' });
      if (request.headers['x-api-key'] !== 'test-seerr-key') {
        return respond(response, 401, { error: 'invalid api key' });
      }
      return respond(response, 200, { pageInfo: { results: seerrUsers.length }, results: seerrUsers });
    }
    if (/^\/api\/v1\/user\/\d+$/.test(url.pathname) && request.method === 'PUT') {
      let raw = '';
      for await (const chunk of request) raw += chunk;
      const user = seerrUsers.find(({ id }) => String(id) === url.pathname.split('/').pop());
      if (!user) return respond(response, 404, { error: 'not found' });
      const body = JSON.parse(raw);
      user.permissions = body.permissions;
      permissionUpdates.push({
        id: user.id,
        permissions: body.permissions,
        apiKey: request.headers['x-api-key'],
      });
      return respond(response, 200, user);
    }
    if (url.pathname === '/api/v1/request') {
      const requests = [...seerrRequests].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return respond(response, 200, { pageInfo: { results: requests.length }, results: requests });
    }
    return respond(response, 404, { error: 'not found' });
  });
  const createArrServer = (items, deletes, apiKey) => http.createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/api/v3/system/status') {
      if (request.headers['x-api-key'] !== apiKey) {
        return respond(response, 401, { error: 'invalid api key' });
      }
      return respond(response, 200, { version: 'test' });
    }
    if (url.pathname === '/api/v3/history/movie' || url.pathname === '/api/v3/history/series') {
      const resource = url.pathname.endsWith('/movie') ? 'movie' : 'series';
      const key = `${resource}:${Number(url.searchParams.get(`${resource}Id`))}`;
      arrHistoryLookups.push(key);
      return respond(response, 200, arrHistory.get(key) || []);
    }
    if (request.method === 'DELETE') {
      const id = Number(url.pathname.split('/').pop());
      deletes.push({ id, deleteFiles: url.searchParams.get('deleteFiles') });
      if (failedDeleteIds.has(id)) return respond(response, 500, { error: 'delete failed' });
      const index = items.findIndex((item) => item.id === id);
      if (index < 0) return respond(response, 404, { error: 'not found' });
      items.splice(index, 1);
      response.writeHead(200);
      return response.end();
    }
    return respond(response, 200, items);
  });
  const radarrServer = createArrServer(radarrMovies, radarrDeletes, 'test-radarr-key');
  const sonarrServer = createArrServer(sonarrSeries, sonarrDeletes, 'test-sonarr-key');
  const notificationServer = http.createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    notificationDeliveries.push({
      body: JSON.parse(raw),
      authorization: request.headers.authorization,
    });
    response.writeHead(204);
    response.end();
  });
  mockServers.push(seerrServer, radarrServer, sonarrServer, notificationServer);

  try {
    const seerrUrl = await listen(seerrServer);
    const radarrUrl = await listen(radarrServer);
    const sonarrUrl = await listen(sonarrServer);
    const notificationUrl = await listen(notificationServer);
    await fs.writeFile(path.join(dataDir, 'settings.json'), JSON.stringify({
      services: {
        seerr: { url: '', apiKey: '' },
        radarr: { url: radarrUrl, apiKey: 'test-radarr-key' },
        sonarr: { url: sonarrUrl, apiKey: 'test-sonarr-key' },
      },
      defaultCategory: 'Unrequested',
      caps: {},
      assignments: {},
      pageSize: 25,
    }));
    process.env.STORAGE_TALLY_DATA_DIR = dataDir;
    process.env.ALLOWED_HOSTS = 'localhost,127.0.0.1';
    appModule = require('../server');
    app = appModule.server;
    await appModule.loadSettings();
    const baseUrl = await listen(app);
    const call = (route, options = {}) => fetch(`${baseUrl}${route}`, options);
    assert.match(await (await call('/')).text(), /Notification services/);
    assert.match(await (await call('/')).text(), /id="cap-action-default"/);
    assert.match(await (await call('/')).text(), /data-settings-section="updates"/);
    assert.match(await (await call('/')).text(), /id="settings-updates"/);
    assert.match(await (await call('/')).text(), /id="setup-form"/);
    assert.match(await (await call('/')).text(), /id="onboarding-dialog"/);
    const loginHtml = await (await call('/')).text();
    assert.match(loginHtml, /id="seerr-recovery-panel"/);
    assert.match(loginHtml, /id="seerr-recovery-acknowledge"/);
    assert.doesNotMatch(loginHtml, /Can't reach Seerr\? Repair the connection/);
    assert.match(await (await call('/')).text(), /data-test-setup-service="seerr"/);
    assert.match(await (await call('/')).text(), /data-test-setup-service="radarr"/);
    assert.match(await (await call('/')).text(), /data-test-setup-service="sonarr"/);
    assert.match(await (await call('/')).text(), /data-test-service="seerr"/);
    assert.match(await (await call('/')).text(), /data-test-service="radarr"/);
    assert.match(await (await call('/')).text(), /data-test-service="sonarr"/);
    assert.match(await (await call('/service-worker.js')).text(), /showNotification/);
    assert.deepEqual(await (await call('/api/setup-status')).json(), {
      configured: false,
      recoveryPasswordConfigured: false,
      setupFlowAvailable: false,
    });
    const setupServices = {
      seerr: { url: seerrUrl, apiKey: 'test-seerr-key' },
      radarr: { url: radarrUrl, apiKey: 'test-radarr-key' },
      sonarr: { url: sonarrUrl, apiKey: 'test-sonarr-key' },
    };
    for (const [service, config] of Object.entries(setupServices)) {
      const testConnection = await call('/api/setup-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ service, ...config }),
      });
      assert.equal(testConnection.status, 200);
      assert.deepEqual(await testConnection.json(), { ok: true });
    }
    assert.deepEqual(await (await call('/api/setup-status')).json(), {
      configured: false,
      recoveryPasswordConfigured: false,
      setupFlowAvailable: false,
    });
    const invalidConnectionTest = await call('/api/setup-test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service: 'radarr',
        url: radarrUrl,
        apiKey: 'invalid-test-key',
      }),
    });
    assert.equal(invalidConnectionTest.status, 400);
    const invalidSetup = await call('/api/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        services: {
          seerr: { url: seerrUrl, apiKey: 'invalid-test-key' },
          radarr: { url: radarrUrl, apiKey: 'test-radarr-key' },
          sonarr: { url: sonarrUrl, apiKey: 'test-sonarr-key' },
        },
      }),
    });
    assert.equal(invalidSetup.status, 400);
    assert.deepEqual(await (await call('/api/setup-status')).json(), {
      configured: false,
      recoveryPasswordConfigured: false,
      setupFlowAvailable: false,
    });
    const invalidArrSetup = await call('/api/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        services: {
          seerr: { url: seerrUrl, apiKey: 'test-seerr-key' },
          radarr: { url: radarrUrl, apiKey: 'invalid-test-key' },
          sonarr: { url: sonarrUrl, apiKey: 'test-sonarr-key' },
        },
      }),
    });
    assert.equal(invalidArrSetup.status, 400);
    assert.deepEqual(await (await call('/api/setup-status')).json(), {
      configured: false,
      recoveryPasswordConfigured: false,
      setupFlowAvailable: false,
    });
    const setup = await call('/api/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        services: {
          seerr: { url: seerrUrl, apiKey: 'test-seerr-key' },
          radarr: { url: radarrUrl, apiKey: 'test-radarr-key' },
          sonarr: { url: sonarrUrl, apiKey: 'test-sonarr-key' },
        },
      }),
    });
    const setupResult = await setup.json();
    assert.equal(setup.status, 200, JSON.stringify(setupResult));
    assert.deepEqual(setupResult, { configured: true });
    assert.deepEqual(await (await call('/api/seerr-repair-availability')).json(), {
      repairAvailable: false,
    });
    const setupFlow = setup.headers.getSetCookie().find((cookie) => cookie.startsWith('quotarr_setup_flow='));
    assert.ok(setupFlow, 'initial setup creates a first-run setup cookie');
    const setupHeaders = { Cookie: setupFlow.split(';', 1)[0] };
    await appModule.loadSettings();
    assert.deepEqual(await (await call('/api/setup-status', { headers: setupHeaders })).json(), {
      configured: true,
      recoveryPasswordConfigured: false,
      setupFlowAvailable: true,
    });
    assert.equal((await call('/api/setup-onboarding')).status, 401);
    const setupOnboarding = await call('/api/setup-onboarding', { headers: setupHeaders });
    assert.equal(setupOnboarding.status, 200);
    const setupOnboardingData = await setupOnboarding.json();
    assert.deepEqual(setupOnboardingData.profiles, [
      { id: '1', name: 'admin' },
      { id: '2', name: 'regular' },
    ]);
    assert.equal((await call('/api/settings')).status, 401);
    const setupSettings = {
      services: Object.fromEntries(Object.entries(setupServices).map(([name, service]) => [
        name,
        { url: service.url, apiKey: '' },
      ])),
      defaultCategory: 'Pre-login setup',
      caps: {},
      capActionDefault: 'none',
      capActions: {},
      pageSize: 25,
      seerrPollingIntervalMinutes: 1,
    };
    const setupSettingsResponse = await call('/api/setup-onboarding', {
      method: 'POST',
      headers: { ...setupHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify(setupSettings),
    });
    assert.equal(setupSettingsResponse.status, 200);
    assert.equal((await setupSettingsResponse.json()).defaultCategory, 'Pre-login setup');
    const incompleteSetup = await call('/api/setup-onboarding/complete', {
      method: 'POST',
      headers: setupHeaders,
    });
    assert.equal(incompleteSetup.status, 400);
    const loginBeforeRecovery = await call('/api/login', {
      method: 'POST',
      headers: { ...setupHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'valid-test-password' }),
    });
    assert.equal(loginBeforeRecovery.status, 400);
    const recoveryPassword = 'weak!';
    assert.equal((await call('/api/setup-onboarding/recovery-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: recoveryPassword }),
    })).status, 401);
    const setupRecovery = await call('/api/setup-onboarding/recovery-password', {
      method: 'POST',
      headers: { ...setupHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: recoveryPassword }),
    });
    assert.equal(setupRecovery.status, 200);
    const setupRecoverySettings = await setupRecovery.json();
    assert.equal(setupRecoverySettings.recoveryPasswordConfigured, true);
    assert.equal(JSON.stringify(setupRecoverySettings).includes(recoveryPassword), false);
    assert.equal(JSON.stringify(setupRecoverySettings).includes('"hash"'), false);
    const savedRecovery = JSON.parse(await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8'));
    assert.equal(savedRecovery.recoveryPassword.algorithm, 'scrypt');
    assert.notEqual(savedRecovery.recoveryPassword.hash, recoveryPassword);
    assert.deepEqual(await (await call('/api/seerr-repair-availability')).json(), {
      repairAvailable: false,
    });
    seerrApiUnavailable = true;
    assert.deepEqual(await (await call('/api/seerr-repair-availability')).json(), {
      repairAvailable: true,
    });
    seerrApiUnavailable = false;
    const rejectedRecoveryVerification = await call('/api/recover-seerr/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'wrong-password' }),
    });
    assert.equal(rejectedRecoveryVerification.status, 401);
    const acceptedRecoveryVerification = await call('/api/recover-seerr/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: recoveryPassword }),
    });
    assert.deepEqual(await acceptedRecoveryVerification.json(), { ok: true });
    await call('/api/setup-onboarding', {
      method: 'POST',
      headers: { ...setupHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...setupSettings, defaultCategory: 'Unrequested' }),
    });
    const repeatedSetup = await call('/api/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        services: {
          seerr: { url: seerrUrl, apiKey: 'test-seerr-key' },
          radarr: { url: radarrUrl, apiKey: 'test-radarr-key' },
          sonarr: { url: sonarrUrl, apiKey: 'test-sonarr-key' },
        },
      }),
    });
    assert.equal(repeatedSetup.status, 409);
    const testAfterSetup = await call('/api/setup-test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ service: 'seerr', ...setupServices.seerr }),
    });
    assert.equal(testAfterSetup.status, 409);
    const setupComplete = await call('/api/setup-onboarding/complete', {
      method: 'POST',
      headers: setupHeaders,
    });
    assert.equal(setupComplete.status, 200);
    assert.equal((await call('/api/setup-onboarding', { headers: setupHeaders })).status, 401);
    assert.deepEqual(await (await call('/api/setup-status')).json(), {
      configured: true,
      recoveryPasswordConfigured: true,
      setupFlowAvailable: false,
    });
    const wrongRecoveryPassword = await call('/api/recover-seerr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        password: 'incorrect-recovery-passphrase',
        url: seerrUrl,
        apiKey: 'test-seerr-key',
      }),
    });
    assert.equal(wrongRecoveryPassword.status, 401);
    const invalidRecoveredSeerr = await call('/api/recover-seerr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        password: recoveryPassword,
        url: seerrUrl,
        apiKey: 'invalid-test-key',
      }),
    });
    assert.equal(invalidRecoveredSeerr.status, 400);
    const unchangedAfterFailedRecovery = JSON.parse(await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8'));
    assert.deepEqual(unchangedAfterFailedRecovery.services.seerr, {
      url: seerrUrl,
      apiKey: 'test-seerr-key',
    });
    const recoveredSeerr = await call('/api/recover-seerr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        password: recoveryPassword,
        url: seerrUrl,
        apiKey: 'test-seerr-key',
      }),
    });
    assert.equal(recoveredSeerr.status, 200);
    assert.deepEqual(await recoveredSeerr.json(), { ok: true });
    const recoveryCall = (route, body) => call(route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: recoveryPassword, ...body }),
    });
    for (let attempt = 0; attempt < 12; attempt += 1) {
      assert.equal((await recoveryCall('/api/recover-seerr', { url: '', apiKey: '' })).status, 200);
    }
    assert.equal((await recoveryCall('/api/recover-seerr', { url: seerrUrl, apiKey: 'invalid-test-key' })).status, 400);
    assert.equal((await recoveryCall('/api/recover-seerr', { url: seerrUrl, apiKey: '' })).status, 200);
    const blankRepair = await recoveryCall('/api/recover-seerr', { url: '', apiKey: '' });
    assert.equal(blankRepair.status, 200);
    assert.deepEqual(
      JSON.parse(await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8')).services.seerr,
      { url: seerrUrl, apiKey: 'test-seerr-key' },
    );
    for (let attempt = 0; attempt < 8; attempt += 1) {
      assert.equal((await recoveryCall('/api/recover-seerr/verify', { password: 'wrong' })).status, 401);
    }
    assert.equal((await recoveryCall('/api/recover-seerr/verify', { password: 'wrong' })).status, 429);
    assert.equal((await recoveryCall('/api/recover-seerr/verify', {})).status, 429);
    appModule.clearLoginAttempts();
    const recoveredSettings = JSON.parse(await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8'));
    assert.deepEqual(recoveredSettings.services, {
      seerr: { url: seerrUrl, apiKey: 'test-seerr-key' },
      radarr: { url: radarrUrl, apiKey: 'test-radarr-key' },
      sonarr: { url: sonarrUrl, apiKey: 'test-sonarr-key' },
    });
    const login = async (username) => {
      const response = await call('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password: 'valid-test-password' }),
      });
      return {
        response,
        cookie: response.headers.getSetCookie()[0].split(';', 1)[0],
        body: await response.json(),
      };
    };

    assert.equal((await call('/api/dashboard')).status, 401);
    const regular = await login('regular');
    assert.equal(regular.response.status, 200);
    assert.equal(regular.body.user.isAdmin, false);
    assert.match(regular.response.headers.getSetCookie()[0], /HttpOnly/);
    let regularHeaders = { Cookie: regular.cookie };
    assert.equal((await call('/api/dashboard', { headers: regularHeaders })).status, 200);
    assert.equal((await call('/api/settings', { headers: regularHeaders })).status, 403);
    assert.equal((await call('/api/update', { headers: regularHeaders })).status, 403);
    assert.equal((await call('/api/settings/recovery-password', {
      method: 'POST',
      headers: { ...regularHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'unauthorized-recovery-passphrase' }),
    })).status, 403);
    assert.equal((await call('/api/services/test', {
      method: 'POST',
      headers: { ...regularHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ service: 'seerr', url: seerrUrl }),
    })).status, 403);
    assert.equal((await call('/api/notifications/test', {
      method: 'POST',
      headers: { ...regularHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'webhook' }),
    })).status, 403);
    assert.equal((await call('/api/settings', {
      method: 'POST',
      headers: { ...regularHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ defaultCategory: 'Changed' }),
    })).status, 403);
    assert.equal((await call('/api/assign', {
      method: 'POST',
      headers: { ...regularHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'movie:99', profileId: '1' }),
    })).status, 403);
    assert.equal((await call('/api/assign-bulk', {
      method: 'POST',
      headers: { ...regularHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ keys: ['movie:99'], profileId: '1' }),
    })).status, 403);
    assert.equal((await call('/api/delete-bulk', {
      method: 'POST',
      headers: { ...regularHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ keys: ['movie:99'], confirmed: true }),
    })).status, 403);
    assert.equal((await call('/api/profile-order', {
      method: 'POST',
      headers: { ...regularHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ order: ['2', '1'] }),
    })).status, 403);

    const admin = await login('admin');
    assert.equal(admin.response.status, 200);
    assert.equal(admin.body.user.isAdmin, true);
    let adminHeaders = { Cookie: admin.cookie };
    const rotatedRecoveryPassword = 'x'.repeat(1025);
    const rotateRecoveryPassword = await call('/api/settings/recovery-password', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: rotatedRecoveryPassword }),
    });
    assert.equal(rotateRecoveryPassword.status, 200);
    assert.equal((await rotateRecoveryPassword.json()).recoveryPasswordConfigured, true);
    const invalidatedRecoveryPassword = await call('/api/recover-seerr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        password: recoveryPassword,
        url: seerrUrl,
        apiKey: 'test-seerr-key',
      }),
    });
    assert.equal(invalidatedRecoveryPassword.status, 401);
    const rotatedRecoveryWorks = await call('/api/recover-seerr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        password: rotatedRecoveryPassword,
        url: seerrUrl,
        apiKey: 'test-seerr-key',
      }),
    });
    assert.equal(rotatedRecoveryWorks.status, 200, await rotatedRecoveryWorks.clone().text());
    const adminAfterRecovery = await login('admin');
    assert.equal(adminAfterRecovery.response.status, 200);
    adminHeaders = { Cookie: adminAfterRecovery.cookie };
    const regularAfterRecovery = await login('regular');
    assert.equal(regularAfterRecovery.response.status, 200);
    regularHeaders = { Cookie: regularAfterRecovery.cookie };
    for (const [service, config] of Object.entries({
      seerr: { url: seerrUrl },
      radarr: { url: radarrUrl },
      sonarr: { url: sonarrUrl },
    })) {
      const response = await call('/api/services/test', {
        method: 'POST',
        headers: { ...adminHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ service, ...config }),
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { ok: true });
    }
    const invalidSavedServiceTest = await call('/api/services/test', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ service: 'radarr', url: radarrUrl, apiKey: 'invalid-test-key' }),
    });
    assert.equal(invalidSavedServiceTest.status, 400);
    const originalFetch = global.fetch;
    const githubUrl = 'https://api.github.com/repos/Gabriel-Velez/Quotarr/commits?per_page=1';
    const latestSha = 'a'.repeat(40);
    const localTree = await localUpdateTree();
    const localPackage = await fs.readFile(path.resolve(__dirname, '..', 'package.json'));
    const packageJson = JSON.parse(localPackage);
    let updateAvailable = false;
    global.fetch = async (input, options) => {
      if (String(input) === githubUrl) {
        return new Response(JSON.stringify([{
          sha: latestSha,
          commit: {
            message: 'Test update\nDetails',
            committer: { date: '2026-11-26T18:04:21Z' },
          },
        }]), { headers: { 'Content-Type': 'application/json' } });
      }
      if (String(input) === `https://api.github.com/repos/Gabriel-Velez/Quotarr/git/trees/${latestSha}?recursive=1`) {
        const remotePackage = updateAvailable
          ? Buffer.from(localPackage.toString().replace(
            `"version": "${packageJson.version}"`,
            '"version": "1.0.1"',
          ))
          : localPackage;
        const tree = updateAvailable
          ? localTree.map((entry) => {
            if (entry.path === 'server.js') return { ...entry, sha: 'f'.repeat(40) };
            if (entry.path === 'package.json') return { ...entry, sha: gitBlobSha(entry.path, remotePackage) };
            return entry;
          })
          : localTree;
        return new Response(JSON.stringify({ truncated: false, tree }), {
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (String(input) === `https://api.github.com/repos/Gabriel-Velez/Quotarr/contents/package.json?ref=${latestSha}`) {
        const remotePackage = updateAvailable
          ? localPackage.toString().replace(`"version": "${packageJson.version}"`, '"version": "1.0.1"')
          : localPackage.toString();
        return new Response(JSON.stringify({
          encoding: 'base64',
          content: Buffer.from(remotePackage).toString('base64'),
        }), { headers: { 'Content-Type': 'application/json' } });
      }
      return originalFetch(input, options);
    };
    try {
      const npmCurrent = await requestJson(`${baseUrl}/api/update`, adminHeaders);
      assert.equal(npmCurrent.status, 200);
      assert.equal(npmCurrent.body.isUpToDate, true);
      assert.equal(npmCurrent.body.deploymentType, 'npm');
      assert.equal(npmCurrent.body.currentVersion, packageJson.version);
      assert.equal(npmCurrent.body.latestVersion, packageJson.version);

      updateAvailable = true;
      const npmUpdate = await requestJson(`${baseUrl}/api/update`, adminHeaders);
      assert.equal(npmUpdate.status, 200);
      assert.equal(npmUpdate.body.isUpToDate, false);
      assert.equal(npmUpdate.body.latestVersion, '1.0.1');
      assert.equal(npmUpdate.body.updateCommand, 'git pull && npm install && npm start');
      assert.equal(npmUpdate.body.commit.message, 'Test update');

      process.env.QUOTARR_DEPLOYMENT = 'docker';
      const dockerUpdate = await requestJson(`${baseUrl}/api/update`, adminHeaders);
      assert.equal(dockerUpdate.status, 200);
      assert.equal(dockerUpdate.body.isUpToDate, false);
      assert.equal(dockerUpdate.body.deploymentType, 'docker');
      assert.equal(dockerUpdate.body.updateCommand, 'git pull && docker compose up -d --build');
    } finally {
      global.fetch = originalFetch;
      if (previousEnvironment.deployment === undefined) delete process.env.QUOTARR_DEPLOYMENT;
      else process.env.QUOTARR_DEPLOYMENT = previousEnvironment.deployment;
    }
    const settingsResponse = await call('/api/settings', { headers: adminHeaders });
    assert.equal(settingsResponse.status, 200);
    const safeSettings = await settingsResponse.json();
    assert.equal(JSON.stringify(safeSettings).includes('test-seerr-key'), false);
    assert.equal(safeSettings.pageSize, 25);
    assert.equal(safeSettings.capActionDefault, 'none');
    assert.equal(Object.hasOwn(safeSettings, 'capPermissionStates'), false);
    assert.equal(safeSettings.seerrPollingIntervalMinutes, 1);
    assert.equal(safeSettings.progressBarThresholdPercent, 80);
    assert.equal(safeSettings.notifications.thresholdPercent, 80);
    assert.equal(safeSettings.notifications.enabled, true);
    assert.equal(safeSettings.notifications.providers.discord.length, 0);
    assert.deepEqual(
      Object.values(safeSettings.notifications.providers).map((providers) => providers.length),
      Array(10).fill(0),
    );
    assert.equal(JSON.stringify(safeSettings).includes('vapidPrivateKey'), false);
    const saveProgressBarThreshold = async (threshold) => call('/api/settings', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        services: {
          seerr: { url: seerrUrl, apiKey: '' },
          radarr: { url: radarrUrl, apiKey: '' },
          sonarr: { url: sonarrUrl, apiKey: '' },
        },
        defaultCategory: 'Unrequested',
        progressBarThresholdPercent: threshold,
      }),
    });
    const updatedProgressBarThreshold = await saveProgressBarThreshold(65);
    assert.equal(updatedProgressBarThreshold.status, 200);
    const updatedProgressBarSettings = await updatedProgressBarThreshold.json();
    assert.equal(updatedProgressBarSettings.progressBarThresholdPercent, 65);
    assert.equal(updatedProgressBarSettings.notifications.thresholdPercent, 80);
    const savedProgressBarSettings = JSON.parse(
      await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8'),
    );
    assert.equal(savedProgressBarSettings.progressBarThresholdPercent, 65);
    for (const invalidThreshold of [0, 101]) {
      const invalidProgressBarThreshold = await saveProgressBarThreshold(invalidThreshold);
      assert.equal(invalidProgressBarThreshold.status, 400);
    }
    const thresholdDashboard = await (await call('/api/dashboard', { headers: regularHeaders })).json();
    assert.equal(thresholdDashboard.progressBarThresholdPercent, 65);
    assert.equal((await saveProgressBarThreshold(80)).status, 200);
    const invalidPollingInterval = await call('/api/settings', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        services: {
          seerr: { url: seerrUrl, apiKey: '' },
          radarr: { url: radarrUrl, apiKey: '' },
          sonarr: { url: sonarrUrl, apiKey: '' },
        },
        defaultCategory: 'Unrequested',
        seerrPollingIntervalMinutes: 0,
      }),
    });
    assert.equal(invalidPollingInterval.status, 400);
    const assignment = await call('/api/assign', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'movie:99', profileId: '1' }),
    });
    assert.equal(assignment.status, 200);
    const singleDashboard = await (await call('/api/dashboard', { headers: adminHeaders })).json();
    assert.equal(singleDashboard.items[0].profileId, '1');
    assert.equal(singleDashboard.requests[0].profileId, '1');
    const adminCapAction = await call('/api/settings', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        services: {
          seerr: { url: seerrUrl, apiKey: '' },
          radarr: { url: radarrUrl, apiKey: '' },
          sonarr: { url: sonarrUrl, apiKey: '' },
        },
        defaultCategory: 'Unrequested',
        caps: { '1': 0.000001 },
        capActionDefault: 'remove-request-access',
        capActions: {},
      }),
    });
    assert.equal(adminCapAction.status, 200);
    await appModule.checkStorageCapPolicies(true);
    assert.equal(seerrUsers[0].permissions, 2);
    assert.deepEqual(permissionUpdates, []);

    const bulkAssignment = await call('/api/assign-bulk', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ keys: ['movie:99', 'show:123', 'movie:99'], profileId: '2' }),
    });
    assert.equal(bulkAssignment.status, 200);
    assert.deepEqual(await bulkAssignment.json(), { assigned: 2 });
    const saveCapPolicy = async (defaultAction, capActions = {}, capGb = 0.000001) => {
      const response = await call('/api/settings', {
        method: 'POST',
        headers: { ...adminHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          services: {
            seerr: { url: seerrUrl, apiKey: '' },
            radarr: { url: radarrUrl, apiKey: '' },
            sonarr: { url: sonarrUrl, apiKey: '' },
          },
          defaultCategory: 'Unrequested',
          caps: { '2': capGb },
          capActionDefault: defaultAction,
          capActions,
        }),
      });
      assert.equal(response.status, 200);
    };
    await saveCapPolicy('remove-request-access');
    await waitForSeerrPermissions(
      seerrUsers,
      2,
      originalRegularPermissions & ~permissionBits.requests,
    );
    assert.equal(seerrUsers[0].permissions, 2);
    const activeCapSettings = await (await call('/api/settings', { headers: adminHeaders })).json();
    assert.equal(activeCapSettings.capActionDefault, 'remove-request-access');
    assert.equal(Object.hasOwn(activeCapSettings, 'capPermissionStates'), false);

    await saveCapPolicy('remove-request-access', { '2': 'disable-auto-approve' });
    await waitForSeerrPermissions(
      seerrUsers,
      2,
      originalRegularPermissions & ~permissionBits.autoApprove,
    );
    await saveCapPolicy('remove-request-access', { '2': 'none' });
    await waitForSeerrPermissions(seerrUsers, 2, originalRegularPermissions);
    const savedCapActions = JSON.parse(await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8')).capActions;
    assert.deepEqual(savedCapActions, { '2': 'none' });
    await appModule.loadSettings();
    const inheritedCapActions = await (await call('/api/settings', { headers: adminHeaders })).json();
    assert.deepEqual(inheritedCapActions.capActions, { '2': 'none' });

    await saveCapPolicy('remove-4k-request-access');
    await waitForSeerrPermissions(
      seerrUsers,
      2,
      originalRegularPermissions & ~permissionBits.request4k,
    );
    await saveCapPolicy('remove-4k-request-access', {}, 0.01);
    await waitForSeerrPermissions(seerrUsers, 2, originalRegularPermissions);
    assert.ok(permissionUpdates.every(({ id, apiKey }) => id === 2 && apiKey === 'test-seerr-key'));

    const invalidBulkAssignment = await call('/api/assign-bulk', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ keys: [], profileId: '2' }),
    });
    assert.equal(invalidBulkAssignment.status, 400);
    const unconfirmedDelete = await call('/api/delete-bulk', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ keys: ['movie:99'], deleteFromArr: false, deleteFiles: false }),
    });
    assert.equal(unconfirmedDelete.status, 400);
    const invalidFileDelete = await call('/api/delete-bulk', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ keys: ['movie:99'], confirmed: true, deleteFromArr: false, deleteFiles: true }),
    });
    assert.equal(invalidFileDelete.status, 400);
    const deletion = await call('/api/delete-bulk', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ keys: ['movie:99'], confirmed: true, deleteFromArr: false, deleteFiles: false }),
    });
    assert.equal(deletion.status, 200);
    assert.deepEqual(await deletion.json(), { deleted: 1, failed: [] });
    assert.deepEqual(radarrDeletes, []);
    const deletedDashboard = await (await call('/api/dashboard', { headers: adminHeaders })).json();
    assert.equal(deletedDashboard.items.length, 0);
    assert.equal(deletedDashboard.requests.length, 0);
    assert.equal(deletedDashboard.deletedItems[0].key, 'movie:99');
    assert.ok(Number.isFinite(Date.parse(deletedDashboard.deletedItems[0].deletedAt)));
    assert.ok(JSON.parse(await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8')).deletedMedia['movie:99']);
    const regularDashboard = await (await call('/api/dashboard', { headers: regularHeaders })).json();
    assert.equal(Object.hasOwn(regularDashboard, 'deletedItems'), false);
    assert.equal(regularDashboard.items.length, 0);
    const restore = await call('/api/restore-media', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'movie:99' }),
    });
    assert.equal(restore.status, 200);
    const restoredDashboard = await (await call('/api/dashboard', { headers: adminHeaders })).json();
    assert.equal(restoredDashboard.items[0].key, 'movie:99');
    assert.deepEqual(restoredDashboard.deletedItems, []);
    const profileOrder = await call('/api/profile-order', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ order: ['2', '1'] }),
    });
    assert.equal(profileOrder.status, 200);
    const dashboard = await (await call('/api/dashboard', { headers: adminHeaders })).json();
    assert.equal(dashboard.items[0].profileId, '2');
    assert.equal(dashboard.requests[0].profileId, '2');
    assert.equal(dashboard.requests[0].size, 4096);
    assert.equal(dashboard.requests[0].dateRequested, '2024-01-02T00:00:00.000Z');
    assert.deepEqual(dashboard.profiles.map(({ id }) => id), ['2', '1', 'default']);

    radarrMovies.push(
      { id: 50, tmdbId: 500, title: 'Imported Movie', movieFile: { dateAdded: '2024-04-02T00:00:00Z' } },
      { id: 53, tmdbId: 503, title: 'No History', movieFile: { dateAdded: '2024-04-02T00:00:00Z' } },
    );
    sonarrSeries.push(
      { id: 51, tvdbId: 501, title: 'Imported Show' },
      { id: 52, tvdbId: 502, title: 'Requested Show' },
    );
    arrHistory.set('movie:50', [
      { eventType: 'downloadFolderImported', date: '2024-04-02T00:00:00Z' },
      { eventType: 'grabbed', date: '2020-01-01T00:00:00Z' },
      { eventType: 'downloadFolderImported', date: '2023-02-01T00:00:00Z' },
    ]);
    arrHistory.set('series:51', [
      { eventType: 'downloadFolderImported', date: '2024-05-04T00:00:00Z' },
      { eventType: 'downloadFolderImported', date: 'invalid' },
      { eventType: 2, date: '2024-03-04T00:00:00Z' },
    ]);
    seerrRequests.push({
      id: 52, type: 'tv', createdAt: '2024-01-01T00:00:00Z',
      media: { tvdbId: 502 }, requestedBy: { id: 1 },
    });
    arrHistoryLookups.length = 0;
    const datedDashboard = await (await call('/api/dashboard', { headers: adminHeaders })).json();
    const datedItems = new Map(datedDashboard.items.map((item) => [item.key, item]));
    assert.equal(datedItems.get('movie:500').dateRequested, '2023-02-01T00:00:00Z');
    assert.equal(datedItems.get('show:501').dateRequested, '2024-03-04T00:00:00Z');
    assert.equal(datedItems.get('show:501').dateSource, 'imported');
    assert.equal(datedItems.get('show:502').dateRequested, '2024-01-01T00:00:00Z');
    assert.equal(datedItems.get('movie:503').dateRequested, '');
    assert.deepEqual(arrHistoryLookups.sort(), ['movie:50', 'movie:53', 'series:51']);
    radarrMovies.splice(-2);
    sonarrSeries.splice(-2);
    seerrRequests.pop();

    const crossOrigin = await call('/api/assign', {
      method: 'POST',
      headers: { ...adminHeaders, Origin: 'http://attacker.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'movie:99', profileId: '2' }),
    });
    assert.equal(crossOrigin.status, 403);
    const savedSettings = await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8');
    assert.equal(savedSettings.includes('valid-test-password'), false);
    assert.deepEqual(JSON.parse(savedSettings).profileOrder, ['2', '1']);
    assert.equal(JSON.parse(savedSettings).assignments['movie:99'], '2');
    assert.equal(JSON.parse(savedSettings).assignments['show:123'], '2');
    assert.deepEqual(JSON.parse(savedSettings).profileNames, { '1': 'admin', '2': 'regular' });
    assert.deepEqual(JSON.parse(savedSettings).deletedMedia, {});
    assert.deepEqual(JSON.parse(savedSettings).reassignments['movie:99'], {
      seerrProfileId: '1',
      adminProfileId: '2',
    });
    assert.deepEqual(JSON.parse(savedSettings).reassignments['show:123'], {
      seerrProfileId: null,
      adminProfileId: '2',
    });

    radarrMovies.push(
      { id: 6, tmdbId: 100, title: 'External Delete Movie', sizeOnDisk: 8192 },
      { id: 7, tmdbId: 101, title: 'File Delete Movie', sizeOnDisk: 1024 },
    );
    sonarrSeries.push({ id: 8, tvdbId: 200, title: 'External Delete Show', statistics: { sizeOnDisk: 4096 } });
    const externalDeletion = await call('/api/delete-bulk', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ keys: ['movie:100', 'show:200'], confirmed: true, deleteFromArr: true, deleteFiles: false }),
    });
    assert.equal(externalDeletion.status, 200);
    assert.deepEqual(await externalDeletion.json(), { deleted: 2, failed: [] });
    assert.deepEqual(radarrDeletes, [{ id: 6, deleteFiles: 'false' }]);
    assert.deepEqual(sonarrDeletes, [{ id: 8, deleteFiles: 'false' }]);
    const fileDeletion = await call('/api/delete-bulk', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ keys: ['movie:101'], confirmed: true, deleteFromArr: true, deleteFiles: true }),
    });
    assert.equal(fileDeletion.status, 200);
    assert.deepEqual(await fileDeletion.json(), { deleted: 1, failed: [] });
    assert.deepEqual(radarrDeletes[1], { id: 7, deleteFiles: 'true' });
    const externalDashboard = await (await call('/api/dashboard', { headers: adminHeaders })).json();
    assert.deepEqual(externalDashboard.deletedItems, []);
    assert.equal(externalDashboard.items.some(({ key }) => ['movie:100', 'show:200', 'movie:101'].includes(key)), false);
    const externalRestore = await call('/api/restore-media', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'movie:100' }),
    });
    assert.equal(externalRestore.status, 404);
    radarrMovies.push({ id: 9, tmdbId: 102, title: 'Failed Delete Movie', sizeOnDisk: 2048 });
    const failedExternalDeletion = await call('/api/delete-bulk', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ keys: ['movie:102'], confirmed: true, deleteFromArr: true, deleteFiles: false }),
    });
    assert.equal(failedExternalDeletion.status, 200);
    assert.deepEqual(await failedExternalDeletion.json(), {
      deleted: 1,
      failed: [{ title: 'Failed Delete Movie', message: 'Radarr returned HTTP 500.' }],
    });
    const failedDashboard = await (await call('/api/dashboard', { headers: adminHeaders })).json();
    assert.deepEqual(failedDashboard.deletedItems.map(({ key, externalRemovalStatus }) => [key, externalRemovalStatus]), [
      ['movie:102', 'failed'],
    ]);
    const restoreFailed = await call('/api/restore-media', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'movie:102' }),
    });
    assert.equal(restoreFailed.status, 200);
    assert.equal((await (await call('/api/dashboard', { headers: adminHeaders })).json()).items.some(({ key }) => key === 'movie:102'), true);

    const savedWithLegacyExternalDeletion = JSON.parse(await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8'));
    savedWithLegacyExternalDeletion.deletedMedia['movie:100'] = {
      deletedAt: new Date().toISOString(),
      item: { key: 'movie:100', title: 'Previously removed movie' },
      externalRemovalStatus: 'removed',
    };
    await fs.writeFile(path.join(dataDir, 'settings.json'), JSON.stringify(savedWithLegacyExternalDeletion));
    await appModule.loadSettings();
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8')).deletedMedia, {});
    assert.deepEqual((await (await call('/api/dashboard', { headers: adminHeaders })).json()).deletedItems, []);

    const notificationSettings = await call('/api/settings', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        services: {
          seerr: { url: seerrUrl, apiKey: '' },
          radarr: { url: radarrUrl, apiKey: '' },
          sonarr: { url: sonarrUrl, apiKey: '' },
        },
        defaultCategory: 'Unrequested',
        caps: { '1': 0.000001, '2': 0.00001 },
        pageSize: 25,
        seerrPollingIntervalMinutes: 5,
        notifications: {
          enabled: true,
          thresholdPercent: 80,
          notifyFull: true,
          providers: {
            webhook: [{
              instanceId: 'alert-hook',
              enabled: true,
              url: notificationUrl,
              secret: 'webhook-secret',
            }, {
              instanceId: 'alert-hook-secondary',
              enabled: true,
              url: notificationUrl,
              secret: 'second-webhook-secret',
            }],
          },
        },
      }),
    });
    assert.equal(notificationSettings.status, 200);
    const safeNotificationSettings = await notificationSettings.json();
    assert.equal(safeNotificationSettings.seerrPollingIntervalMinutes, 5);
    assert.equal(safeNotificationSettings.notifications.providers.webhook.length, 2);
    assert.equal(safeNotificationSettings.notifications.providers.webhook[0].configured, true);
    assert.equal(Object.hasOwn(safeNotificationSettings.notifications.providers.webhook[0], 'url'), false);
    assert.equal(JSON.stringify(safeNotificationSettings).includes(notificationUrl), false);
    assert.equal(JSON.stringify(safeNotificationSettings).includes('webhook-secret'), false);
    const reassignment = await call('/api/assign', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'movie:99', profileId: '1' }),
    });
    const reassignmentResult = await reassignment.json();
    assert.equal(reassignment.status, 200, reassignmentResult.error);
    await call('/api/dashboard', { headers: adminHeaders });
    await waitForNotificationCount(notificationDeliveries, 2);
    assert.equal(notificationDeliveries[0].body.event, 'storage_full');
    assert.equal(notificationDeliveries[0].body.profileId, '1');
    const reassignmentBack = await call('/api/assign', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'movie:99', profileId: '2' }),
    });
    assert.equal(reassignmentBack.status, 200);
    await call('/api/dashboard', { headers: adminHeaders });
    await waitForNotificationAlertState(dataDir, '1', 0);
    const testNotice = await call('/api/notifications/test', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'webhook', instanceId: 'alert-hook' }),
    });
    assert.equal(testNotice.status, 200);
    assert.equal(notificationDeliveries[2].body.event, 'test');
    assert.equal(notificationDeliveries[2].authorization, 'Bearer webhook-secret');
    await appModule.checkStorageNotifications();
    assert.equal(notificationDeliveries.length, 3);
    const thresholdCapUpdate = await call('/api/settings', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        services: {
          seerr: { url: seerrUrl, apiKey: '' },
          radarr: { url: radarrUrl, apiKey: '' },
          sonarr: { url: sonarrUrl, apiKey: '' },
        },
        defaultCategory: 'Unrequested',
        caps: { '1': 0.000001, '2': 0.0000045 },
        pageSize: 25,
      }),
    });
    assert.equal(thresholdCapUpdate.status, 200);
    await waitForNotificationCount(notificationDeliveries, 5);
    assert.equal(notificationDeliveries[3].body.event, 'storage_threshold');
    assert.equal(notificationDeliveries[3].body.profileId, '2');
    assert.ok(notificationDeliveries[3].body.percent >= 80 && notificationDeliveries[3].body.percent < 100);
    assert.equal(notificationDeliveries[4].body.event, 'storage_threshold');
    assert.equal(notificationDeliveries[4].authorization, 'Bearer second-webhook-secret');
    await appModule.checkStorageNotifications();
    assert.equal(notificationDeliveries.length, 5);
    const fullCapUpdate = await call('/api/settings', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        services: {
          seerr: { url: seerrUrl, apiKey: '' },
          radarr: { url: radarrUrl, apiKey: '' },
          sonarr: { url: sonarrUrl, apiKey: '' },
        },
        defaultCategory: 'Unrequested',
        caps: { '1': 0.000001, '2': 0.000003 },
        pageSize: 25,
      }),
    });
    assert.equal(fullCapUpdate.status, 200);
    await waitForNotificationCount(notificationDeliveries, 7);
    assert.equal(notificationDeliveries[5].body.event, 'storage_full');
    assert.equal(notificationDeliveries[6].body.event, 'storage_full');
    await appModule.checkStorageNotifications();
    assert.equal(notificationDeliveries.length, 7);

    const requestAlertState = JSON.parse(await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8'));
    requestAlertState.notifications.alertState['2'] = 0;
    await fs.writeFile(path.join(dataDir, 'settings.json'), JSON.stringify(requestAlertState));
    await appModule.loadSettings();
    await appModule.checkForNewSeerrRequests();
    assert.equal(notificationDeliveries.length, 7);
    seerrRequests.push({
      id: 12,
      type: 'movie',
      createdAt: '2026-11-28T00:00:00.000Z',
      media: { tmdbId: 100, title: 'New Request' },
      requestedBy: { id: 2 },
    });
    await appModule.checkForNewSeerrRequests();
    await waitForNotificationCount(notificationDeliveries, 9);
    assert.equal(notificationDeliveries[7].body.event, 'storage_full');
    assert.equal(notificationDeliveries[8].body.event, 'storage_full');

    const notificationDeletion = await call('/api/delete-bulk', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ keys: ['movie:99'], confirmed: true, deleteFromArr: false, deleteFiles: false }),
    });
    assert.equal(notificationDeletion.status, 200);
    await call('/api/dashboard', { headers: adminHeaders });
    await waitForNotificationAlertState(dataDir, '2', 0);
    const restoration = await call('/api/restore-media', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'movie:99' }),
    });
    assert.equal(restoration.status, 200);
    await call('/api/dashboard', { headers: adminHeaders });
    await waitForNotificationCount(notificationDeliveries, 11);
    assert.equal(notificationDeliveries[9].body.event, 'storage_full');
    assert.equal(notificationDeliveries[10].body.event, 'storage_full');

    await call('/api/settings', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        services: {
          seerr: { url: seerrUrl, apiKey: '' },
          radarr: { url: radarrUrl, apiKey: '' },
          sonarr: { url: sonarrUrl, apiKey: '' },
        },
        defaultCategory: 'Unrequested',
        caps: { '2': 0.000003 },
        pageSize: 25,
        notifications: {
          enabled: true,
          thresholdPercent: 80,
          notifyFull: true,
          providers: {
            webhook: [{
              instanceId: 'alert-hook',
              enabled: true,
              url: notificationUrl,
              secret: 'webhook-secret',
            }],
            webPush: [],
          },
        },
      }),
    });
    await appModule.loadSettings();
    const persistedProviders = await (await call('/api/settings', { headers: adminHeaders })).json();
    assert.equal(persistedProviders.notifications.providers.webhook.length, 1);
    assert.equal(persistedProviders.notifications.providers.webPush.length, 0);

    const personalNotificationCount = notificationDeliveries.length;
    const personalSettingsResponse = await call('/api/personal-settings', {
      method: 'POST',
      headers: { ...regularHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: '1',
        pageSize: 10,
        notifications: {
          enabled: true,
          thresholdPercent: 80,
          notifyFull: true,
          providers: {
            webhook: [{
              instanceId: 'regular-alert-hook',
              enabled: true,
              url: notificationUrl,
              secret: 'regular-webhook-secret',
            }],
          },
        },
      }),
    });
    assert.equal(personalSettingsResponse.status, 200);
    const personalSettings = await personalSettingsResponse.json();
    assert.equal(personalSettings.pageSize, 10);
    assert.equal(personalSettings.notifications.providers.webhook[0].configured, true);
    assert.equal(JSON.stringify(personalSettings).includes('regular-webhook-secret'), false);
    const adminPersonalSettings = await (await call('/api/personal-settings', {
      headers: adminHeaders,
    })).json();
    assert.equal(adminPersonalSettings.notifications.providers.webhook.length, 0);
    const unchangedGlobalNotifications = await (await call('/api/settings', {
      headers: adminHeaders,
    })).json();
    assert.equal(unchangedGlobalNotifications.notifications.providers.webhook.length, 1);
    await appModule.loadSettings();
    const reloadedPersonalSettings = await (await call('/api/personal-settings', {
      headers: regularHeaders,
    })).json();
    assert.equal(reloadedPersonalSettings.pageSize, 10);
    assert.equal(reloadedPersonalSettings.notifications.providers.webhook[0].configured, true);
    assert.equal((await (await call('/api/dashboard', { headers: regularHeaders })).json()).pageSize, 10);
    assert.equal((await (await call('/api/dashboard', { headers: adminHeaders })).json()).pageSize, 25);
    await appModule.checkStorageNotifications();
    await waitForNotificationCount(notificationDeliveries, personalNotificationCount + 1);
    const personalDeliveries = notificationDeliveries.slice(personalNotificationCount)
      .filter(({ authorization }) => authorization === 'Bearer regular-webhook-secret');
    assert.ok(personalDeliveries.length > 0);
    assert.ok(personalDeliveries.every(({ body }) => body.profileId === '2'));
    const personalTest = await call('/api/personal-notifications/test', {
      method: 'POST',
      headers: { ...regularHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'webhook', instanceId: 'regular-alert-hook' }),
    });
    assert.equal(personalTest.status, 200);
    assert.equal(notificationDeliveries.at(-1).authorization, 'Bearer regular-webhook-secret');
    await call('/api/personal-settings', {
      method: 'POST',
      headers: { ...regularHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pageSize: 10,
        notifications: {
          enabled: false,
          thresholdPercent: 80,
          notifyFull: true,
          providers: {},
        },
      }),
    });
    await appModule.checkStorageNotifications();

    const resetAlertState = JSON.parse(await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8'));
    resetAlertState.notifications.alertState['2'] = 0;
    await fs.writeFile(path.join(dataDir, 'settings.json'), JSON.stringify(resetAlertState));
    await appModule.loadSettings();
    await call('/api/settings', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        services: {
          seerr: { url: seerrUrl, apiKey: '' },
          radarr: { url: radarrUrl, apiKey: '' },
          sonarr: { url: sonarrUrl, apiKey: '' },
        },
        defaultCategory: 'Unrequested',
        caps: { '2': 0.000003 },
        pageSize: 25,
        notifications: {
          enabled: false,
          thresholdPercent: 80,
          notifyFull: true,
          providers: {
            webhook: [{ instanceId: 'alert-hook', enabled: true, url: '', secret: '' }],
          },
        },
      }),
    });
    const deliveryCountWithNotificationsDisabled = notificationDeliveries.length;
    await appModule.checkStorageNotifications();
    assert.equal(notificationDeliveries.length, deliveryCountWithNotificationsDisabled);
    const disabledTest = await call('/api/notifications/test', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'webhook', instanceId: 'alert-hook' }),
    });
    assert.equal(disabledTest.status, 409);

    const legacyNotificationSettings = JSON.parse(await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8'));
    legacyNotificationSettings.notifications.providers = {
      discord: { enabled: false, webhookUrl: 'https://discord.test/legacy' },
      webPush: { enabled: false, subscriptions: [] },
      webhook: { enabled: true, url: notificationUrl, secret: 'legacy-secret' },
    };
    await fs.writeFile(path.join(dataDir, 'settings.json'), JSON.stringify(legacyNotificationSettings));
    await appModule.loadSettings();
    const migratedSettings = await (await call('/api/settings', { headers: adminHeaders })).json();
    assert.equal(migratedSettings.notifications.enabled, false);
    assert.equal(migratedSettings.notifications.providers.webhook.length, 1);
    assert.equal(migratedSettings.notifications.providers.webhook[0].configured, true);
    assert.equal(migratedSettings.notifications.providers.discord.length, 1);
    assert.equal(migratedSettings.notifications.providers.discord[0].configured, true);
    assert.equal(migratedSettings.notifications.providers.webPush.length, 0);
    assert.equal(JSON.stringify(migratedSettings).includes('legacy-secret'), false);
  } finally {
    if (appModule) await appModule.checkStorageNotifications();
    if (app?.listening) await new Promise((resolve) => app.close(resolve));
    await Promise.all(mockServers.map((server) => server.listening
      ? new Promise((resolve) => server.close(resolve))
      : Promise.resolve()));
    await fs.rm(dataDir, { recursive: true, force: true });
    if (previousEnvironment.dataDir === undefined) delete process.env.STORAGE_TALLY_DATA_DIR;
    else process.env.STORAGE_TALLY_DATA_DIR = previousEnvironment.dataDir;
    if (previousEnvironment.allowedHosts === undefined) delete process.env.ALLOWED_HOSTS;
    else process.env.ALLOWED_HOSTS = previousEnvironment.allowedHosts;
    if (previousEnvironment.deployment === undefined) delete process.env.QUOTARR_DEPLOYMENT;
    else process.env.QUOTARR_DEPLOYMENT = previousEnvironment.deployment;
  }
});
