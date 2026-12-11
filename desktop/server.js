// Talks to the MindSpark Laravel site using a normal signed-in session.

const TIMEOUT_MS = 20000;

class ServerError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code; // 'offline' | 'signed-out' | 'forbidden' | 'not-found' | 'rejected' | 'failed'
  }
}

function createServer(session, getUrl) {
  async function send(path, { method = 'GET', form, json, accept = 'application/json', csrf = false } = {}) {
    const headers = { Accept: accept };
    let body;

    if (form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(form).toString();
    }
    if (json) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(json);
    }
    if (csrf) {
      const [cookie] = await session.cookies.get({ url: getUrl(), name: 'XSRF-TOKEN' });
      if (cookie) headers['X-XSRF-TOKEN'] = decodeURIComponent(cookie.value);
    }

    try {
      return await session.fetch(new URL(path, getUrl()).href, {
        method,
        headers,
        body,
        credentials: 'include',
        cache: 'no-store',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new ServerError('offline', `Can't reach ${getUrl()}.`);
    }
  }

  // Asking for JSON makes Laravel answer 401 when signed out, instead of redirecting to the login page.
  async function get(path) {
    const res = await send(path);
    if (res.status === 401) {
      throw new ServerError('signed-out', 'Your session has ended. Sign in again.');
    }
    if (res.status === 403) {
      throw new ServerError('forbidden', "This account can't view salary sheets. Ask an admin for access.");
    }
    if (res.status === 404) {
      throw new ServerError('not-found', "The server doesn't have this. The sheet may have been deleted, or the server needs the latest update.");
    }
    if (!res.ok) {
      throw new ServerError('failed', `The server returned an error (${res.status}).`);
    }
    return res;
  }

  async function save(method, path, json) {
    const res = await send(path, { method, json, csrf: true });
    if (res.ok) return res.json();
    if (res.status === 401 || res.status === 419) { // 419: the sign-in's security token expired
      throw new ServerError('signed-out', 'Your session has ended. Sign in again to keep editing.');
    }
    if (res.status === 403) {
      throw new ServerError('rejected', "Your account doesn't have permission to save this.");
    }
    if (res.status === 409 || res.status === 422) {
      const reply = await res.json().catch(() => ({}));
      throw new ServerError('rejected', reply.message || "The server didn't accept these changes.");
    }
    throw new ServerError('failed', `The server returned an error (${res.status}). Nothing was saved.`);
  }

  async function getJson(path) {
    const res = await get(path);
    try {
      return await res.json();
    } catch {
      throw new ServerError('failed', `${getUrl()} isn't a MindSpark salary server.`);
    }
  }

  return {
    me: () => getJson('/desktop/me'),
    sheets: async () => (await getJson('/desktop/salary-sheets')).sheets,
    sheet: async (id) => (await getJson(`/desktop/salary-sheets/${id}`)).sheet,
    lookups: () => getJson('/desktop/lookups'),
    jobs: async (search) => (await getJson(`/desktop/jobs?${new URLSearchParams({ q: search })}`)).jobs,
    job: async (id) => (await getJson(`/desktop/jobs/${id}`)).job,

    async list(name) {
      try {
        return (await getJson(`/desktop/lists/${name}`)).rows;
      } catch (error) {
        if (error.code === 'forbidden') throw new ServerError('rejected', "Your account can't view this list.");
        throw error;
      }
    },

    saveSheet: (id, sheet) => (id ? save('PUT', `/desktop/salary-sheets/${id}`, sheet) : save('POST', '/desktop/salary-sheets', sheet)),

    async excel(id) {
      const res = await get(`/admin/salary-sheets/${id}/export`);
      return Buffer.from(await res.arrayBuffer());
    },

    async signIn(email, password) {
      await send('/login', { accept: 'text/html' }); // sets the CSRF cookie
      await send('/login', { method: 'POST', form: { email, password }, accept: 'text/html', csrf: true });
      try {
        return await this.me();
      } catch (error) {
        if (error.code === 'signed-out') {
          throw new ServerError('signed-out', "That email and password don't match an account.");
        }
        throw error;
      }
    },

    async signOut() {
      try {
        await send('/logout', { method: 'POST', accept: 'text/html', csrf: true });
      } finally {
        await session.clearStorageData({ storages: ['cookies'] });
      }
    },
  };
}

module.exports = { createServer, ServerError };
