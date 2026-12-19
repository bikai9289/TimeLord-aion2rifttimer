const ALLOWED_EVENTS = new Set([
  'region_switched',
  'zone_toggled',
  'clock_profile_compared',
  'matching_group_selected',
  'schedule_expanded',
  'alert_dialog_opened',
  'alert_enabled',
  'alert_disabled',
  'ics_exported',
  'reset_check_toggled',
  'reset_checklist_cleared',
  'boss_tab_viewed'
]);

const ALLOWED_REGIONS = new Set([
  'na-east', 'na-west', 'europe', 'latam', 'asia', 'korea', 'taiwan'
]);

const ALLOWED_ORIGINS = new Set([
  'https://aion2-rift-timer.com',
  'https://aion2-rift-timer.bikai9289.workers.dev'
]);

const SID_RE = /^[a-f0-9-]{8,36}$/i;
const MAX_BODY_BYTES = 1024;

async function readBoundedText(request, maxBytes) {
  const reader = request.body?.getReader();
  if (!reader) return '';
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 1. Canonical host 301 redirect: www -> apex
    if (url.hostname === 'www.aion2-rift-timer.com') {
      url.hostname = 'aion2-rift-timer.com';
      url.protocol = 'https:';
      return Response.redirect(url.toString(), 301);
    }

    // 2. First-party, zero-PII core completion funnel ingestion -> D1
    if (url.pathname === '/api/event') {
      if (request.method !== 'POST') {
        return new Response(null, { status: 405, headers: { Allow: 'POST' } });
      }
      const origin = request.headers.get('Origin');
      const fetchSite = request.headers.get('Sec-Fetch-Site');
      const originOk = origin ? ALLOWED_ORIGINS.has(origin) : fetchSite === 'same-origin';
      if (!originOk) {
        return new Response(null, { status: 403 });
      }

      const raw = await readBoundedText(request, MAX_BODY_BYTES);
      if (raw === null) {
        return new Response(null, { status: 413 });
      }

      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        return new Response(null, { status: 400 });
      }

      const event = typeof body?.event === 'string' ? body.event : '';
      const page = typeof body?.page === 'string' && body.page.startsWith('/') ? body.page.slice(0, 64) : '/';
      const region = typeof body?.region === 'string' && ALLOWED_REGIONS.has(body.region) ? body.region : 'unknown';
      const sid = typeof body?.sid === 'string' && SID_RE.test(body.sid) ? body.sid.toLowerCase() : '';

      if (!ALLOWED_EVENTS.has(event) || !sid) {
        return new Response(null, { status: 400 });
      }

      const day = new Date().toISOString().slice(0, 10);
      if (env.FUNNEL_DB) {
        try {
          await env.FUNNEL_DB
            .prepare('INSERT INTO funnel_events (day, event, page, region, sid) VALUES (?, ?, ?, ?, ?)')
            .bind(day, event, page, region, sid)
            .run();
        } catch (err) {
          console.error(JSON.stringify({ level: 'error', msg: 'd1_insert_failed', event, error: String(err) }));
        }
      }
      return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
    }

    // 3. Static Assets passthrough (preserves _headers, _redirects, and 404-page)
    return env.ASSETS.fetch(request);
  }
};
